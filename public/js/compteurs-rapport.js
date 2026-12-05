// compteurs-rapport.js — « Rapport énergie & fluides » des compteurs, sur le
// modèle du Rapport d'activité des demandes : période (mois, de … à …, 3 mois,
// 12 mois, année scolaire, tout), filtre par structure (association), PDF direct.
//  - consommation par catégorie (électricité, gaz, eau, chauffage urbain,
//    géothermie) et COÛT ESTIMÉ en euros (tarifs moyens réglables) pour chaque
//    structure ;
//  - Blanche de Castille n'est jamais comptée ;
//  - un sous-compteur « déduit » n'est pas compté deux fois : le compteur
//    général ne garde que sa part propre (général − sous-compteurs déduits) ;
//    un sous-compteur « pour info » (eau chaude) n'est pas ajouté ;
//  - consommation d'un mois = index interpolés entre relevés ; après le dernier
//    relevé (62 jours au plus), estimée au rythme des ~30 derniers jours et
//    signalée comme estimée.
import { esc } from "./astreinte-logic.js";
import { db } from "./firebase-init.js";
import { doc, getDoc, setDoc } from "./firestore-compte.js";
import { clesIndex, uniteValeur } from "./compteurs-data.js";
import { ENERGIES, estDeduit, normaliserEauChaude } from "./compteurs-schema.js";
import { rangAssociation } from "./associations-data.js";
import { telechargerPdfRapport, attacherInfobulles } from "./rapport-pdf.js";

const JOUR = 86400000;
const MOIS_COURTS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const MOIS_LONGS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const EN = ["elec", "gaz", "eau", "chauffage", "geothermie"].map(id => ENERGIES.find(e => e.id === id)).filter(Boolean);
const ARTICLE = { elec: "l'électricité", gaz: "le gaz", eau: "l'eau", chauffage: "le chauffage urbain", geothermie: "la géothermie" };
// Tarifs moyens par défaut (HT, abonnement et taxes lissés) — à ajuster avec les factures.
const TARIFS_DEFAUT = { elec: 0.20, gaz: 1.10, eau: 4.50, chauffage: 0.11, geothermie: 0.05 };
const EXCLU = /blanche\s*de\s*castil/;

const st = { periode: "3m", association: "", moisChoisi: null, plageDe: null, plageA: null };
let tarifs = null, tarifsCharges = false, tarifsInfo = null, moteurCache = null;

const sa = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const nomCourt = (n) => String(n || "").replace(/\s*\([^)]*@[^)]*\)\s*/g, " ").replace(/\S+@\S+/g, "").replace(/\s{2,}/g, " ").trim();
const nf = (n, d = 0) => n == null || !Number.isFinite(n) ? "—" : new Intl.NumberFormat("fr-FR", { maximumFractionDigits: d }).format(n);
const eur = (n) => n == null ? "—" : `${nf(n)} €`;
const qte = (n, u) => n == null ? "—" : `${nf(n, Math.abs(n) < 100 ? 1 : 0)} ${u}`;
const pctDe = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
const cleMois = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const deCle = (c) => { const [y, m] = c.split("-").map(Number); return new Date(y, m - 1, 1); };
const ajMois = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const libMois = (c) => { const d = deCle(c); return `${MOIS_COURTS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`; };
const unite = (e) => uniteValeur({ type: e });
const couleurAs = (n) => { const s = sa(n); return s.includes("agropolis") ? "var(--dst-s1)" : s.includes("ecole") ? "var(--dst-s2)" : s.includes("armonia") ? "var(--dst-s3)" : "var(--dst-autre)"; };
const somme = (l, f = (r) => r.eur) => l.reduce((t, r) => t + f(r), 0);
const grouper = (l, cle) => { const m = new Map(); l.forEach(r => { const k = cle(r); (m.get(k) || m.set(k, []).get(k)).push(r); }); return m; };

function chargerTarifs(apres) {
  if (tarifsCharges) return;
  tarifsCharges = true;
  getDoc(doc(db, "config", "tarifs-energie")).then(s => {
    const d = s.exists() ? s.data() : {};
    tarifs = {}; EN.forEach(e => { const v = Number(d[e.id]); if (Number.isFinite(v) && v >= 0) tarifs[e.id] = v; });
    tarifsInfo = d.majLe ? { le: d.majLe, par: d.majPar || "" } : null;
    apres();
  }).catch(e => { console.warn("Tarifs énergie :", e); tarifs = {}; apres(); });
}

// ---------- calcul des consommations ----------
export function moteur(compteurs, releves) {
  if (moteurCache && moteurCache.c === compteurs && moteurCache.r === releves) return moteurCache.m;
  const MAINTENANT = Date.now();
  const parC = new Map();
  releves.forEach(r => { if (!r.createdAt || !r.compteurId) return; (parC.get(r.compteurId) || parC.set(r.compteurId, []).get(r.compteurId)).push(r); });
  parC.forEach(l => l.sort((a, b) => a.createdAt - b.createdAt));
  const cacheS = new Map(), cacheM = new Map();
  const series = (c) => {
    if (cacheS.has(c.id)) return cacheS.get(c.id);
    const l = parC.get(c.id) || [];
    let ecartes = 0;
    const s = clesIndex(c).map(k => {
      const brut = l.map(r => [r.createdAt, r.illisibles?.[k] ? NaN : parseFloat(String(r.valeurs?.[k] ?? "").replace(",", "."))]).filter(([, v]) => Number.isFinite(v));
      const ok = coherents(brut); ecartes += brut.length - ok.length; return ok;
    }).filter(p => p.length >= 2);
    s.ecartes = ecartes;
    cacheS.set(c.id, s); return s;
  };
  // Un index ne recule jamais. Un relevé qui casse la suite (faute de frappe, index HP/HC inversés,
  // chiffre en trop) gonflait un mois — la hausse était comptée, la baisse qui suit ignorée.
  // On garde la plus longue suite de relevés qui ne recule pas ; les autres sont écartés (et signalés).
  function coherents(pts) {
    const n = pts.length; if (n < 2) return pts;
    const L = new Array(n).fill(1), prec = new Array(n).fill(-1);
    for (let i = 1; i < n; i++) for (let j = 0; j < i; j++) if (pts[j][1] <= pts[i][1] && L[j] + 1 > L[i]) { L[i] = L[j] + 1; prec[i] = j; }
    let fin = 0; for (let i = 1; i < n; i++) if (L[i] >= L[fin]) fin = i;
    const garde = []; for (let i = fin; i >= 0; i = prec[i]) garde.push(pts[i]);
    return garde.reverse();
  }
  const interp = (pts, ms) => { for (let i = 1; i < pts.length; i++) if (ms <= pts[i][0]) { const [ta, va] = pts[i - 1], [tb, vb] = pts[i]; return tb === ta ? vb : va + (vb - va) * (ms - ta) / (tb - ta); } return pts[pts.length - 1][1]; };
  // Rythme récent (par ms) : du dernier relevé à celui d'au moins 28 jours avant.
  const rythme = (pts) => { const n = pts.length - 1, tn = pts[n][0]; let j = n - 1; while (j > 0 && tn - pts[j][0] < 28 * JOUR) j--; const dt = tn - pts[j][0], dv = pts[n][1] - pts[j][1]; return dt > 0 && dv >= 0 ? dv / dt : null; };
  const mesure = (c, a, b) => {
    const k = `${c.id}|${a}|${b}`; if (cacheM.has(k)) return cacheM.get(k);
    let tot = 0, est = 0, ok = false;
    series(c).forEach(pts => {
      const p0 = pts[0][0], p1 = pts[pts.length - 1][0];
      let v = 0, compte = false;
      const x = Math.max(a, p0), y = Math.min(b, p1);
      if (y > x) { const d = interp(pts, y) - interp(pts, x); if (d >= 0) { v = d; compte = true; } }
      // Après le dernier relevé : estimation au rythme récent (62 jours au plus).
      const deb = Math.max(a, p1), fin = Math.min(b, p1 + 62 * JOUR);
      if (fin - deb > JOUR / 2) { const r = rythme(pts); if (r !== null) { v += r * (fin - deb); est += r * (fin - deb); compte = true; } }
      if (compte) { tot += v; ok = true; }
    });
    const res = ok ? { v: tot, e: est } : null;
    cacheM.set(k, res); return res;
  };
  const parId = new Map(compteurs.map(c => [c.id, c]));
  const parentDe = (c) => { const p = parId.get(c.compteurParentId); return p && p.id !== c.id && p.type === c.type ? p : null; };
  const enfants = new Map();
  compteurs.forEach(c => { const p = parentDe(c); if (p) (enfants.get(p.id) || enfants.set(p.id, []).get(p.id)).push(c); });
  // Part propre : le compteur moins ses sous-compteurs déduits (jamais négative).
  const propre = (c, a, b) => {
    const m = mesure(c, a, b); if (!m) return null;
    let v = m.v, e = m.e;
    (enfants.get(c.id) || []).filter(estDeduit).forEach(x => { const mx = mesure(x, a, b); if (mx) { v -= mx.v; e -= mx.e; } });
    v = Math.max(0, v);
    return { v, e: Math.max(0, Math.min(v, e)) };
  };
  const comptes = compteurs.filter(c => !parentDe(c) || estDeduit(c));
  let premier = Infinity; releves.forEach(r => { if (r.createdAt && parId.has(r.compteurId) && r.createdAt < premier) premier = r.createdAt; });
  const ecartes = (c) => series(c).ecartes || 0;
  const m = { propre, comptes, ecartes, MAINTENANT, premierMois: Number.isFinite(premier) ? cleMois(new Date(premier)) : cleMois(new Date()) };
  moteurCache = { c: compteurs, r: releves, m };
  return m;
}

// ---------- période ----------
function moisDisponibles(premier) {
  const l = [], cur = cleMois(new Date());
  for (let d = deCle(premier); cleMois(d) <= cur; d = ajMois(d, 1)) l.push({ cle: cleMois(d), lib: `${MOIS_LONGS[d.getMonth()]} ${d.getFullYear()}` });
  return l;
}
function moisPeriode(premier) {
  const t = new Date(), cur = cleMois(t);
  if (!st.moisChoisi || st.moisChoisi > cur) st.moisChoisi = cur;
  if (st.moisChoisi < premier) st.moisChoisi = premier;
  let de, a = cur;
  if (st.periode === "mois") de = a = st.moisChoisi;
  else if (st.periode === "plage") {
    if (!st.plageA || st.plageA > cur) st.plageA = cur;
    if (!st.plageDe || st.plageDe < premier) st.plageDe = premier;
    if (st.plageDe > st.plageA) [st.plageDe, st.plageA] = [st.plageA, st.plageDe];
    de = st.plageDe; a = st.plageA;
  }
  else if (st.periode === "3m") de = cleMois(ajMois(t, -2));
  else if (st.periode === "12m") de = cleMois(ajMois(t, -11));
  else if (st.periode === "scolaire") de = cleMois(new Date(t.getMonth() >= 8 ? t.getFullYear() : t.getFullYear() - 1, 8, 1));
  else de = premier;
  if (de < premier) de = premier;
  const l = []; for (let d = deCle(de); cleMois(d) <= a; d = ajMois(d, 1)) l.push(cleMois(d));
  return l.length ? l : [a];
}
function libellePeriode(mois) {
  const d0 = deCle(mois[0]), d1 = deCle(mois[mois.length - 1]), cur = cleMois(new Date());
  if (st.periode === "mois") return mois[0] === cur ? "ce mois-ci" : `en ${MOIS_LONGS[d0.getMonth()].toLowerCase()} ${d0.getFullYear()}`;
  if (st.periode === "plage") return mois.length === 1 ? `en ${MOIS_LONGS[d0.getMonth()].toLowerCase()} ${d0.getFullYear()}` : `${/^[aeiou]/i.test(MOIS_LONGS[d0.getMonth()]) ? "d'" : "de "}${MOIS_LONGS[d0.getMonth()].toLowerCase()}${d0.getFullYear() !== d1.getFullYear() ? " " + d0.getFullYear() : ""} à ${MOIS_LONGS[d1.getMonth()].toLowerCase()} ${d1.getFullYear()}`;
  return { "3m": "sur 3 mois", "12m": "sur 12 mois", scolaire: "depuis la rentrée", tout: "depuis le premier relevé" }[st.periode];
}

// ---------- graphiques (SVG maison) ----------
// Colonnes empilées : cols = [{ lib, parts: [{ v, c, tip }], tot, totLib, hors }]
function colonnes(cols, { h = 200 } = {}) {
  const W = Math.max(360, cols.length * 58), H = h, pb = 26, pt = 20, haut = H - pb - pt;
  const max = Math.max(1, ...cols.map(c => c.tot)), pas = W / cols.length, bw = Math.min(36, pas * 0.58);
  const grille = [0.5, 1].map(f => `<line class="dst-grid" x1="0" x2="${W}" y1="${pt + haut * (1 - f)}" y2="${pt + haut * (1 - f)}"/>`).join("");
  const barres = cols.map((c, i) => {
    const x = i * pas + (pas - bw) / 2; let y = pt + haut;
    const segs = c.parts.filter(p => p.v > 0).map(p => { const hh = Math.max(1, (p.v / max) * haut); y -= hh; return `<rect x="${x}" y="${y}" width="${bw}" height="${hh}" rx="3" fill="${p.c}" class="dst-hit" data-tip="${p.tip}"/>`; }).join("");
    const etiquette = c.tot > 0 ? `<text x="${x + bw / 2}" y="${y - 6}" text-anchor="middle" class="dst-val">${esc(c.totLib)}</text>` : `<text x="${x + bw / 2}" y="${pt + haut - 6}" text-anchor="middle" class="dst-axe">—</text>`;
    return `<g ${c.hors ? 'opacity=".38"' : ""}>${segs}${etiquette}<text x="${x + bw / 2}" y="${H - 8}" text-anchor="middle" class="dst-axe">${esc(c.lib)}</text></g>`;
  }).join("");
  return `<svg class="dst-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" style="max-height:${h + 20}px">${grille}<line x1="0" x2="${W}" y1="${pt + haut}" y2="${pt + haut}" stroke="var(--border)"/>${barres}</svg>`;
}
function donutEur(data, total, centre, sous) {
  const size = 176, r = 64, sw = 22, cx = size / 2, circ = 2 * Math.PI * r; let off = 0;
  const segs = data.filter(d => d.v > 0).map(d => {
    const frac = d.v / total, len = Math.max(0, frac * circ - 2);
    const s = `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${d.c}" stroke-width="${sw}" stroke-dasharray="${len} ${circ - len}" stroke-dashoffset="${-off + circ / 4}" class="dst-hit" data-tip="<b>${esc(d.n)}</b><br>${eur(d.v)} · ${pctDe(d.v, total)} %"/>`;
    off += frac * circ; return s;
  }).join("");
  return `<div class="dst-donut">
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="var(--dst-track)" stroke-width="${sw}"/>${segs}
      <text x="50%" y="48%" text-anchor="middle" class="dst-donut-v cr-donut-v">${esc(centre)}</text><text x="50%" y="61%" text-anchor="middle" class="dst-donut-l">${esc(sous)}</text></svg>
    <ul class="dst-leg">${data.filter(d => d.v > 0).map(d => `<li><i style="background:${d.c}"></i><span>${esc(d.n)}</span><b>${eur(d.v)}</b><em>${pctDe(d.v, total)} %</em></li>`).join("")}</ul></div>`;
}
const evolTag = (a, b, { kpi = false } = {}) => {
  if (b == null || !(b > 0) || a == null) return "";
  const d = Math.round(((a - b) / b) * 100);
  if (!d) return `<small class="dst-ev">= période préc.</small>`;
  return `<small class="dst-ev ${d > 0 ? "mauvais" : "bon"}">${d > 0 ? "▲ +" : "▼ "}${d} %${kpi ? "" : " vs période préc."}</small>`;
};

// ---------- rendu ----------
export function renderRapportEnergie(container, opts) {
  const { compteurs, sites, releves, peutModifier = false, onRetour } = opts;
  const rerender = () => { if (document.contains(container)) renderRapportEnergie(container, opts); };
  chargerTarifs(rerender);
  const T = { ...TARIFS_DEFAUT, ...(tarifs || {}) };
  const siteDe = new Map(sites.map(s => [s.id, s]));
  const liste = normaliserEauChaude(compteurs.filter(c => !c.supprimeLe && EN.some(e => e.id === c.type)));
  const M = moteur(liste, releves);
  const asDe = (c) => siteDe.get(c.dossierId)?.association || "Autres sites";
  const exclu = (c) => EXCLU.test(sa(siteDe.get(c.dossierId)?.nom)) || EXCLU.test(sa(c.dossierNom));
  const perimetreTout = M.comptes.filter(c => !exclu(c));
  const structures = [...new Set(perimetreTout.map(asDe))].sort((a, b) => rangAssociation(a) - rangAssociation(b) || a.localeCompare(b, "fr"));
  if (st.association && !structures.includes(st.association)) st.association = "";
  const perimetre = perimetreTout.filter(c => !st.association || asDe(c) === st.association);
  const energies = EN.filter(e => perimetre.some(c => c.type === e.id));

  // Fenêtre d'un mois : jusqu'à aujourd'hui pour le mois en cours. « duree » : pour la période
  // précédente, même nombre de jours que le mois correspondant (mois en cours pas encore fini).
  const fenetre = (k, duree = Infinity) => { const d = deCle(k), a = d.getTime(); return { a, b: Math.min(ajMois(d, 1).getTime(), M.MAINTENANT, a + duree) }; };
  const lignesMois = (moisCles, durees = []) => {
    const out = [];
    perimetre.forEach(c => moisCles.forEach((k, i) => {
      const { a, b } = fenetre(k, durees[i]);
      if (b <= a) return;
      const p = M.propre(c, a, b); if (!p) return;
      const site = siteDe.get(c.dossierId);
      out.push({ c, e: c.type, as: asDe(c), siteId: c.dossierId, site: nomCourt(site?.nom || c.dossierNom) || "Site sans nom", mois: k, v: p.v, est: p.e, eur: p.v * (T[c.type] || 0) });
    }));
    return out;
  };
  const mois = moisPeriode(M.premierMois);
  const libPeriode = libellePeriode(mois);
  const R = lignesMois(mois);
  const moisPrec = mois.map(k => cleMois(ajMois(deCle(k), -mois.length))).filter(k => k >= M.premierMois);
  const P = moisPrec.length === mois.length ? lignesMois(moisPrec, mois.map(k => { const f = fenetre(k); return f.b - f.a; })) : null;
  const moisGraphe = mois.length >= 3 ? mois : Array.from({ length: 6 }, (_, i) => cleMois(ajMois(deCle(mois[mois.length - 1]), i - 5))).filter(k => k >= M.premierMois);
  const G = mois.length >= 3 ? R : lignesMois(moisGraphe);
  const dansPeriode = new Set(mois);
  const durees = mois.map(k => { const f = fenetre(k); return f.b - f.a; });
  const moisN1 = mois.map(k => cleMois(ajMois(deCle(k), -12)));
  const N1 = moisN1.every(k => k >= M.premierMois) ? lignesMois(moisN1, durees) : null;
  // Historique du site : 12 mois jusqu'à la fin de la période (la période en couleur).
  const moisHisto = Array.from({ length: 12 }, (_, i) => cleMois(ajMois(deCle(mois[mois.length - 1]), i - 11))).filter(k => k >= M.premierMois);
  const H = lignesMois(moisHisto);

  const total = somme(R), totalP = P ? somme(P) : null;
  const parE = grouper(R, r => r.e), parEP = P ? grouper(P, r => r.e) : new Map();
  const parAs = grouper(R, r => r.as), parAsP = P ? grouper(P, r => r.as) : new Map();
  const parSite = [...grouper(R, r => r.siteId).values()].map(l => ({ n: l[0].site, as: l[0].as, eur: somme(l), l })).sort((a, b) => b.eur - a.eur);
  const vE = (e, src = parE) => somme(src.get(e) || [], r => r.v);
  const eurE = (e, src = parE) => somme(src.get(e) || []);
  const estPart = total > 0 ? Math.round(somme(R, r => r.est * (T[r.e] || 0)) / total * 100) : 0;
  const nbEcartes = perimetre.reduce((t, c) => t + M.ecartes(c), 0);
  const mesures = new Set(R.map(r => r.c.id));
  const sansMesure = perimetre.filter(c => !mesures.has(c.id));
  const d0 = deCle(mois[0]), dFin = new Date(Math.min(ajMois(deCle(mois[mois.length - 1]), 1).getTime() - JOUR, M.MAINTENANT));
  const libDates = `du ${d0.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })} au ${dFin.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}`;
  const moisCourantSeul = st.periode === "mois" && mois[0] === cleMois(new Date());

  // Synthèse
  const eTri = energies.map(e => ({ e, eur: eurE(e.id), p: P ? eurE(e.id, parEP) : null })).sort((a, b) => b.eur - a.eur);
  const evols = eTri.filter(x => x.p > 0 && x.eur > 0).map(x => ({ ...x, d: Math.round((x.eur - x.p) / x.p * 100) })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  const asTri = structures.filter(n => parAs.has(n)).map(n => ({ n, eur: somme(parAs.get(n)) })).sort((a, b) => b.eur - a.eur);
  // Chaque site comparé à LUI-MÊME (taille, tout électrique… : comparer les sites entre eux ne veut rien dire).
  const parSitePrec = P ? grouper(P, r => r.siteId) : new Map();
  const evSites = parSite.map(x => { const lp = parSitePrec.get(x.l[0].siteId); const ep = lp ? somme(lp) : 0; return { n: x.n, d: ep > 50 && x.eur > 0 ? Math.round((x.eur - ep) / ep * 100) : null }; }).filter(x => x.d !== null);
  const hausses = evSites.filter(x => x.d >= 10).sort((a, b) => b.d - a.d), baisses = evSites.filter(x => x.d <= -10).sort((a, b) => a.d - b.d);
  const phrases = [
    total > 0 ? `Coût estimé de <b>${eur(total)}</b> ${libPeriode} pour ${energies.map(e => e.label.toLowerCase()).join(", ").replace(/, ([^,]*)$/, " et $1")}${totalP > 0 ? ` (${total >= totalP ? "+" : ""}${Math.round((total - totalP) / totalP * 100)} % par rapport à la période précédente, ${eur(totalP)})` : ""}.` : `Aucune consommation mesurable ${libPeriode} : il faut au moins deux relevés par compteur.`,
    asTri.length > 1 ? `Répartition par structure : ${asTri.map(x => `<b>${esc(x.n)}</b> ${eur(x.eur)} (${pctDe(x.eur, total)} %)`).join(", ")}.` : "",
    eTri[0]?.eur > 0 ? `Le premier poste de dépense est <b>${ARTICLE[eTri[0].e.id]}</b> : ${pctDe(eTri[0].eur, total)} % du coût.` : "",
    hausses.length ? `Sites en hausse par rapport à leur propre période précédente : ${hausses.slice(0, 4).map(x => `<b>${esc(x.n)}</b> <span class="mauvais">+${x.d} %</span>`).join(", ")}.` : "",
    baisses.length ? `Sites en baisse : ${baisses.slice(0, 4).map(x => `<b>${esc(x.n)}</b> <span class="bon">${x.d} %</span>`).join(", ")}.` : "",
    evols.length ? `Plus forte variation : <b>${evols[0].e.label.toLowerCase()}</b> <span class="${evols[0].d > 0 ? "mauvais" : "bon"}">${evols[0].d > 0 ? "+" : ""}${evols[0].d} %</span> par rapport à la période précédente.` : "",
    estPart > 0 ? `<b>${estPart} %</b> du coût est estimé au rythme des derniers relevés (relevés pas encore faits en fin de période).` : "",
    sansMesure.length ? `${sansMesure.length} compteur${sansMesure.length > 1 ? "s n'ont" : " n'a"} pas assez de relevés pour être compté${sansMesure.length > 1 ? "s" : ""} (liste en fin de rapport).` : "",
  ].filter(Boolean);

  // Par structure
  const blocStructure = (n) => {
    const l = parAs.get(n) || [], t = somme(l), tp = P ? somme(parAsP.get(n) || []) : null;
    const pe = energies.map(e => { const le = l.filter(r => r.e === e.id); return { e, v: somme(le, r => r.v), eur: somme(le) }; }).filter(x => x.eur > 0 || x.v > 0);
    return `<div class="cr-as">
      <div class="cr-as-tete"><i style="background:${couleurAs(n)}"></i><b>${esc(n)}</b>${evolTag(t, tp, { kpi: true })}<span>${eur(t)}</span><em>${pctDe(t, total)} %</em></div>
      <div class="cr-pile">${pe.filter(x => x.eur > 0).map(x => `<span style="width:${(x.eur / Math.max(t, 1)) * 100}%;background:${x.e.couleur}" class="dst-hit" data-tip="<b>${esc(n)} · ${x.e.label}</b><br>${qte(x.v, unite(x.e.id))} · ${eur(x.eur)}"></span>`).join("")}</div>
      <div class="cr-puces">${pe.map(x => `<span class="cr-puce"><span style="color:${x.e.couleur}">${x.e.icone}</span> ${qte(x.v, unite(x.e.id))} <small>· ${eur(x.eur)}</small></span>`).join("") || `<span class="cr-puce">Aucune mesure</span>`}</div>
    </div>`;
  };
  const tableau = () => {
    const ass = asTri.map(x => x.n);
    if (!ass.length) return "";
    const cell = (l) => { const v = somme(l, r => r.v); return l.length ? `${eur(somme(l))}<small class="cr-q">${qte(v, unite(l[0].e))}</small>` : `<span class="dst-muet">—</span>`; };
    return `<table class="dst-tab cr-tab"><thead><tr><th>Structure</th>${energies.map(e => `<th>${e.icone} ${e.label}</th>`).join("")}<th>Total</th></tr></thead><tbody>
      ${ass.map(n => `<tr><td><span class="dst-pt" style="background:${couleurAs(n)}"></span><b>${esc(n)}</b></td>${energies.map(e => `<td>${cell((parAs.get(n) || []).filter(r => r.e === e.id))}</td>`).join("")}<td><b>${eur(somme(parAs.get(n) || []))}</b></td></tr>`).join("")}
      ${ass.length > 1 ? `<tr class="dst-tot"><td>Total</td>${energies.map(e => `<td>${cell(parE.get(e.id) || [])}</td>`).join("")}<td>${eur(total)}</td></tr>` : ""}
    </tbody></table>`;
  };

  // Évolution mensuelle du coût (empilé par structure)
  const grapheMois = () => {
    const cols = moisGraphe.map(k => {
      const l = G.filter(r => r.mois === k), t = somme(l);
      return { lib: libMois(k), tot: t, totLib: t >= 10000 ? `${nf(t / 1000, 0)} k€` : t > 0 ? `${nf(t)} €` : "", hors: !dansPeriode.has(k),
        parts: structures.map(n => { const ln = l.filter(r => r.as === n), v = somme(ln); return { v, c: couleurAs(n), tip: `<b>${esc(n)} · ${libMois(k)}</b><br>${eur(v)}${ln.some(r => r.est > 0) ? "<br><i>en partie estimé</i>" : ""}` }; }) };
    });
    return colonnes(cols, { h: 210 });
  };

  // Analyse PAR SITE, une carte par structure : chaque site avec ses catégories,
  // son total, sa part dans la structure et son évolution.
  const parSiteP = P ? grouper(P, r => r.siteId) : new Map();
  const parSiteR = grouper(R, r => r.siteId);
  const analyseSites = (n) => {
    const ids = [...new Set(perimetre.filter(c => asDe(c) === n).map(c => c.dossierId))];
    const lignes = ids.map(id => {
      const l = parSiteR.get(id) || [], lp = parSiteP.get(id) || null;
      const c0 = perimetre.find(c => c.dossierId === id);
      return { id, n: nomCourt(siteDe.get(id)?.nom || c0?.dossierNom) || "Site sans nom", l, eur: somme(l), eurP: lp && lp.length ? somme(lp) : null, est: l.some(r => r.est > 0) };
    }).sort((a, b) => a.n.localeCompare(b.n, "fr", { numeric: true }));
    if (!lignes.length) return "";
    const tAs = somme(lignes, x => x.eur), tAsP = P ? somme(parAsP.get(n) || []) : null;
    const ens = energies.filter(e => perimetre.some(c => asDe(c) === n && c.type === e.id));
    const cell = (l, e) => { const le = l.filter(r => r.e === e.id); if (!le.length) return `<span class="dst-muet">—</span>`; return `${eur(somme(le))}<small class="cr-q">${qte(somme(le, r => r.v), unite(e.id))}</small>`; };
    return `<section class="dst-carte cr-sites" style="--cr-c:${couleurAs(n)}">
      <div class="dst-carte-tete"><div><h3>🏢 Récapitulatif des sites — ${esc(n)}</h3><p>${lignes.length} site${lignes.length > 1 ? "s" : ""} · ${eur(tAs)} estimés ${libPeriode}${tAsP > 0 ? ` · ${tAs >= tAsP ? "+" : ""}${Math.round((tAs - tAsP) / tAsP * 100)} % vs période préc.` : ""}</p></div></div>
      <table class="dst-tab cr-tab cr-tab-sites"><thead><tr><th>Site</th>${ens.map(e => `<th>${e.icone} ${e.label}</th>`).join("")}<th>Total</th><th>Évolution<small>vs période préc.</small></th></tr></thead><tbody>
        ${lignes.map(x => `<tr><td><b>${esc(x.n)}</b>${x.est ? ` <span class="cr-est" title="En partie estimé">*</span>` : ""}${!x.l.length ? `<small class="cr-q">pas de mesure</small>` : ""}</td>${ens.map(e => `<td>${cell(x.l, e)}</td>`).join("")}<td><b>${x.l.length ? eur(x.eur) : "—"}</b></td><td>${x.eurP > 0 && x.l.length ? evolTag(x.eur, x.eurP, { kpi: true }) : `<span class="dst-muet">—</span>`}</td></tr>`).join("")}
        ${lignes.length > 1 ? `<tr class="dst-tot"><td>Total ${esc(n)}</td>${ens.map(e => `<td>${cell(lignes.flatMap(x => x.l), e)}</td>`).join("")}<td>${eur(tAs)}</td><td>${tAsP > 0 ? evolTag(tAs, tAsP, { kpi: true }) : "—"}</td></tr>` : ""}
      </tbody></table>
    </section>`;
  };

  // FICHE PAR SITE (une demi-page dans le PDF) : le site comparé à lui-même —
  // période précédente, même période l'an dernier, ses 12 derniers mois, ses compteurs.
  const parSiteN1 = N1 ? grouper(N1, r => r.siteId) : new Map();
  const parSiteH = grouper(H, r => r.siteId);
  const ficheSite = (id) => {
    const l = parSiteR.get(id) || [], lp = parSiteP.get(id) || [], ln = parSiteN1.get(id) || [];
    const cs = perimetre.filter(c => c.dossierId === id), site = siteDe.get(id);
    const nom = nomCourt(site?.nom || cs[0]?.dossierNom) || "Site sans nom", as = asDe(cs[0]);
    const t = somme(l), nbJ = Math.max(1, Math.round((dFin - d0) / JOUR) + 1);
    const ens = energies.filter(e => cs.some(c => c.type === e.id));
    const comp = (a, lb, lib) => lb.length && somme(lb) > 0 && a != null ? (() => { const d = Math.round((a - somme(lb)) / somme(lb) * 100); return `<span class="cr-cmp ${d > 0 ? "mauvais" : d < 0 ? "bon" : ""}">${lib} ${d > 0 ? "▲ +" : d < 0 ? "▼ " : "= "}${d ? d + " %" : ""}</span>`; })() : `<span class="cr-cmp dst-muet">${lib} —</span>`;
    const compV = (e, lb, lib) => { const le = lb.filter(r => r.e === e.id), vb = somme(le, r => r.v), va = somme(l.filter(r => r.e === e.id), r => r.v);
      if (!le.length || !(vb > 0)) return `<span class="cr-cmp dst-muet">${lib} —</span>`; const d = Math.round((va - vb) / vb * 100);
      return `<span class="cr-cmp ${d > 0 ? "mauvais" : d < 0 ? "bon" : ""}">${lib} ${d > 0 ? "▲ +" : d < 0 ? "▼ " : "= "}${d ? d + " %" : ""}</span>`; };
    const hs = parSiteH.get(id) || [];
    const cols = moisHisto.map(k => { const lm = hs.filter(r => r.mois === k), tm = somme(lm);
      return { lib: libMois(k), tot: tm, totLib: tm >= 10000 ? `${nf(tm / 1000, 0)} k€` : tm > 0 ? `${nf(tm)} €` : "", hors: !dansPeriode.has(k),
        parts: ens.map(e => { const le = lm.filter(r => r.e === e.id); return { v: somme(le), c: e.couleur, tip: `<b>${esc(nom)} · ${libMois(k)}</b><br>${e.icone} ${qte(somme(le, r => r.v), unite(e.id))} · ${eur(somme(le))}${le.some(r => r.est > 0) ? "<br><i>en partie estimé</i>" : ""}` }; }) }; });
    const parC = grouper(l, r => r.c.id);
    const compteursL = cs.slice().sort((a, b) => EN.findIndex(e => e.id === a.type) - EN.findIndex(e => e.id === b.type) || String(a.nom || "").localeCompare(String(b.nom || ""), "fr", { numeric: true }))
      .map(c => { const lc = parC.get(c.id) || [], e = EN.find(x => x.id === c.type); return `<tr><td>${e?.icone || ""} ${esc(c.nom || e?.label || "")}${c.logement ? ` · Logt ${esc(c.logement)}` : ""}${lc.some(r => r.est > 0) ? ` <span class="cr-est">*</span>` : ""}${M.ecartes(c) ? `<small class="cr-ecart">⚠️ ${M.ecartes(c)} relevé${M.ecartes(c) > 1 ? "s" : ""} incohérent${M.ecartes(c) > 1 ? "s" : ""} écarté${M.ecartes(c) > 1 ? "s" : ""}</small>` : ""}</td><td>${lc.length ? qte(somme(lc, r => r.v), unite(c.type)) : `<span class="dst-muet">pas de mesure</span>`}</td><td>${lc.length ? eur(somme(lc)) : "—"}</td></tr>`; }).join("");
    return `<section class="dst-carte cr-fiche" style="--cr-c:${couleurAs(as)}">
      <div class="cr-fiche-tete">
        <div><span class="cr-fiche-as" style="background:${couleurAs(as)}">${esc(as)}</span><h3>🏢 ${esc(nom)}</h3><p>${cs.length} compteur${cs.length > 1 ? "s" : ""} · ${libPeriode} · ${libDates}</p></div>
        <div class="cr-fiche-tot"><b>${l.length ? eur(t) : "—"}</b><small>coût estimé · ${l.length ? eur(t / nbJ) + " / jour" : "pas de mesure"}</small><div>${comp(l.length ? t : null, lp, "vs période préc.")}${comp(l.length ? t : null, ln, "vs l'an dernier")}</div></div>
      </div>
      <div class="cr-fiche-e" style="--n:${Math.max(1, ens.length)}">${ens.map(e => { const le = l.filter(r => r.e === e.id), v = somme(le, r => r.v);
        return `<div style="--c:${e.couleur}"><span>${e.icone} ${e.label}</span><b>${le.length ? qte(v, unite(e.id)) : "—"}</b><small>${le.length ? `${eur(somme(le))} · ${qte(v / nbJ, unite(e.id))}/j` : "pas de mesure"}</small>${compV(e, lp, "préc.")}${compV(e, ln, "N-1")}</div>`; }).join("")}</div>
      <div class="cr-fiche-g">
        <div><div class="cr-sous">Coût mensuel du site — 12 derniers mois, période en couleur</div>${hs.length ? colonnes(cols, { h: 150 }) : `<div class="dst-vide">Pas encore d'historique</div>`}</div>
        <div><div class="cr-sous">Compteurs du site</div><table class="dst-tab cr-tab cr-tab-c"><tbody>${compteursL}</tbody></table></div>
      </div>
    </section>`;
  };
  const sitesFiches = (st.association ? [st.association] : structures).flatMap(n => [...new Set(perimetre.filter(c => asDe(c) === n).map(c => c.dossierId))]
    .map(id => ({ id, nom: nomCourt(siteDe.get(id)?.nom || perimetre.find(c => c.dossierId === id)?.dossierNom) }))
    .sort((a, b) => a.nom.localeCompare(b.nom, "fr", { numeric: true })));

  // Une carte par catégorie
  const carteEnergie = (e) => {
    const l = parE.get(e.id) || [], v = vE(e.id), t = eurE(e.id), vp = P ? vE(e.id, parEP) : null, u = unite(e.id);
    const nbJ = Math.max(1, Math.round((dFin - d0) / JOUR) + 1);
    const est = somme(l, r => r.est);
    const cols = moisGraphe.map(k => { const lm = G.filter(r => r.e === e.id && r.mois === k), vm = somme(lm, r => r.v);
      return { lib: libMois(k), tot: vm, totLib: vm > 0 ? nf(vm, vm < 100 ? 1 : 0) : "", hors: !dansPeriode.has(k), parts: [{ v: vm, c: e.couleur, tip: `<b>${e.label} · ${libMois(k)}</b><br>${qte(vm, u)} · ${eur(somme(lm))}${lm.some(r => r.est > 0) ? "<br><i>en partie estimé</i>" : ""}` }] }; });
    const asL = structures.map(n => { const ln = l.filter(r => r.as === n); return { n, v: somme(ln, r => r.v), eur: somme(ln) }; }).filter(x => x.v > 0);
    const maxAs = Math.max(1, ...asL.map(x => x.v));
    const sites = [...grouper(l, r => r.siteId).values()].map(ls => ({ n: ls[0].site, as: ls[0].as, v: somme(ls, r => r.v), eur: somme(ls), est: ls.some(r => r.est > 0) })).sort((a, b) => b.v - a.v);
    const maxS = Math.max(1, ...sites.map(x => x.v));
    return `<section class="dst-carte cr-e" style="--cr-c:${e.couleur}">
      <div class="dst-carte-tete"><div><h3><span class="cr-ic" style="background:color-mix(in srgb,${e.couleur} 18%,transparent)">${e.icone}</span> ${e.label}</h3><p>${T[e.id].toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3 })} € / ${u} · ${perimetre.filter(c => c.type === e.id).length} compteur(s) suivi(s)</p></div></div>
      <div class="cr-mini">
        <div><span>Consommation</span><b>${qte(v, u)}</b>${evolTag(v, vp)}</div>
        <div><span>Coût estimé</span><b>${eur(t)}</b><small>${pctDe(t, total)} % du total</small></div>
        <div><span>Par jour</span><b>${qte(v / nbJ, u)}</b><small>≈ ${eur(t / nbJ)} / jour</small></div>
      </div>
      ${l.length ? `<div class="cr-sous">Consommation mensuelle (${u})${mois.length < 3 ? " · 6 derniers mois, période en couleur" : ""}</div>${colonnes(cols, { h: 150 })}` : `<div class="dst-vide">Aucune mesure sur la période</div>`}
      ${asL.length > 1 ? `<div class="cr-sous">Par structure</div>${asL.map(x => `<div class="cr-ligne"><span class="n"><span class="dst-pt" style="background:${couleurAs(x.n)}"></span>${esc(x.n)}</span><span class="p"><i style="width:${Math.max(2, x.v / maxAs * 100)}%;background:${couleurAs(x.n)}"></i></span><b>${qte(x.v, u)}</b><small>${eur(x.eur)}</small></div>`).join("")}` : ""}
      ${est > 0 && v > 0 ? `<p class="cr-note-e"><span class="cr-est">*</span> ${pctDe(est, v)} % estimé au rythme des derniers relevés.</p>` : ""}
    </section>`;
  };

  const nbKpi = 1 + energies.length;
  const peutPdf = total > 0 || R.length;
  container.innerHTML = `<div class="stack">
  <button class="nav-btn cr-retour" data-cr-retour>← Retour aux compteurs</button>
  <div class="stack dst cr" id="dst-rapport">
    <section class="dst-hero">
      <div class="dst-hero-tete">
        <div><span class="dst-sur">Service Maintenance &amp; Ménage · Groupe Établières</span><h2>Rapport <em>énergie &amp; fluides</em></h2>
          <p>Période : <b>${libDates}</b>${st.association ? ` · structure <b>${esc(st.association)}</b>` : ""}. Hors Blanche de Castille. Coûts estimés d'après des tarifs moyens${moisCourantSeul ? " · mois en cours, arrêté à aujourd'hui" : ""}.</p></div>
        <div class="dst-filtres">
          <div class="dst-seg">${[["mois", "Mois"], ["plage", "De … à …"], ["3m", "3 mois"], ["12m", "12 mois"], ["scolaire", "Année scol."], ["tout", "Tout"]].map(([k, l]) => `<button data-cr-per="${k}" class="${st.periode === k ? "on" : ""}">${l}</button>`).join("")}</div>
          ${st.periode === "plage" ? (() => { const opts = (sel) => moisDisponibles(M.premierMois).map(m => `<option value="${m.cle}" ${m.cle === sel ? "selected" : ""}>${m.lib}</option>`).join("");
            return `<div class="dst-plage"><label>Du <select data-cr-plage="de">${opts(st.plageDe)}</select></label><label>au <select data-cr-plage="a">${opts(st.plageA)}</select></label></div>`; })() : ""}
          ${st.periode === "mois" ? `<div class="dst-mc"><button data-cr-mc="-1" title="Mois précédent" ${st.moisChoisi <= M.premierMois ? "disabled" : ""}>‹</button><b>${MOIS_LONGS[deCle(st.moisChoisi).getMonth()]} ${deCle(st.moisChoisi).getFullYear()}</b><button data-cr-mc="1" title="Mois suivant" ${st.moisChoisi >= cleMois(new Date()) ? "disabled" : ""}>›</button></div>` : ""}
          ${structures.length > 1 ? `<div class="dst-seg dst-seg-a">${[["", "Toutes"], ...structures.map(a => [a, a])].map(([k, l]) => `<button data-cr-asso="${esc(k)}" class="${st.association === k ? "on" : ""}">${esc(l)}</button>`).join("")}</div>` : ""}
          <div class="dst-boutons"><button class="dst-imprimer dst-pdf-btn" data-cr-pdf ${peutPdf ? "" : "disabled"}>📄 Télécharger le PDF</button><button class="dst-imprimer" data-cr-imprimer>🖨 Imprimer</button></div>
        </div>
      </div>
      <div class="dst-kpis cr-kpis" style="--cr-n:${Math.min(6, nbKpi)}">
        <div class="dst-kpi cr-kpi-cout"><span>💶 Coût estimé</span><b>${eur(total)}</b>${evolTag(total, totalP) || `<small>${R.length ? "toutes catégories" : "pas encore de mesure"}</small>`}</div>
        ${energies.map(e => `<div class="dst-kpi cr-kpi-e"><span>${e.icone} ${e.label}</span><b class="petit">${qte(vE(e.id), unite(e.id))}</b><small>≈ ${eur(eurE(e.id))}</small>${evolTag(eurE(e.id), P ? eurE(e.id, parEP) : null)}</div>`).join("")}
      </div>
    </section>

    <section class="dst-carte dst-synthese">
      <div class="dst-carte-tete"><div><h3>📝 Synthèse</h3><p>${P ? `Comparaison avec ${st.periode === "mois" ? "le mois précédent" : "la période précédente de même durée"} (${libMois(moisPrec[0])}${moisPrec.length > 1 ? ` → ${libMois(moisPrec[moisPrec.length - 1])}` : ""})` : "Pas de comparaison : pas de relevés sur la période précédente"}</p></div></div>
      <ul>${phrases.map(p => `<li>${p}</li>`).join("")}</ul>
    </section>

    ${(st.association ? [st.association] : structures).map(analyseSites).join("")}

    ${total > 0 ? `<section class="dst-carte">
      <div class="dst-carte-tete"><div><h3>🏛️ Coût estimé par structure</h3><p>Toutes catégories · ${libPeriode}</p></div></div>
      <div class="cr-struct">${asTri.length > 1 ? donutEur(asTri.map(x => ({ n: x.n, v: x.eur, c: couleurAs(x.n) })), total, nf(total) + " €", "estimé") : ""}<div class="cr-as-liste">${asTri.map(x => blocStructure(x.n)).join("")}</div></div>
      <div class="cr-sous">Détail par structure et catégorie</div>${tableau()}
    </section>` : ""}

    ${G.length ? `<section class="dst-carte">
      <div class="dst-carte-tete"><div><h3>📈 Coût mensuel</h3><p>${mois.length < 3 ? "6 derniers mois — la période choisie en couleur" : "Par mois de la période"} · empilé par structure</p></div>
        <ul class="dst-leg dst-leg-h">${structures.filter(n => G.some(r => r.as === n)).map(n => `<li><i style="background:${couleurAs(n)}"></i><span>${esc(n)}</span></li>`).join("")}</ul></div>
      ${grapheMois()}
    </section>` : ""}

    <div class="cr-energies">${energies.map(carteEnergie).join("")}</div>

    ${sitesFiches.length ? `<div class="cr-titre-fiches"><h3>🏢 Fiches par site</h3><p>Chaque site comparé à lui-même (période précédente, même période l'an dernier) — les sites n'ont ni la même taille ni les mêmes énergies.</p></div>` : ""}
    ${sitesFiches.map(x => ficheSite(x.id)).join("")}

    <section class="dst-carte cr-fiab">
      <div class="dst-carte-tete"><div><h3>🔎 Fiabilité et tarifs</h3><p>${perimetre.length} compteur(s) compté(s) · ${perimetre.length - sansMesure.length} mesuré(s) sur la période${estPart ? ` · ${estPart} % du coût estimé` : ""}${nbEcartes ? ` · ${nbEcartes} relevé(s) incohérent(s) écarté(s) (index qui recule : faute de frappe, index inversés) — voir les fiches des sites` : ""}</p></div></div>
      <div class="cr-tarifs-l">${energies.map(e => `<span class="cr-puce">${e.icone} ${e.label} : <b>${T[e.id].toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3 })} € / ${unite(e.id)}</b></span>`).join("")}</div>
      <p class="dst-note cr-n">Tarifs moyens HT (abonnement et taxes lissés) à ajuster avec les factures${tarifsInfo ? ` · mis à jour le ${new Date(tarifsInfo.le).toLocaleDateString("fr-FR")}${tarifsInfo.par ? ` par ${esc(nomCourt(tarifsInfo.par))}` : ""}` : " · valeurs par défaut"}. Gaz en m³ (≈ 11 kWh / m³). Sous-compteurs déduits du compteur général, eau chaude « pour info » non ajoutée.</p>
      ${peutModifier ? `<details class="eff-choix cr-edit"><summary>✏️ Modifier les tarifs</summary>
        <div class="cr-tarifs">${EN.map(e => `<label class="cr-tarif">${e.icone} ${e.label} (€ / ${unite(e.id)})<input type="number" step="0.001" min="0" inputmode="decimal" data-cr-tarif="${e.id}" value="${T[e.id]}"></label>`).join("")}</div>
        <button class="add-btn" data-cr-tarifs-ok>💾 Enregistrer les tarifs</button></details>` : ""}
      ${sansMesure.length ? `<div class="cr-sous">Compteurs sans mesure sur la période (moins de 2 relevés)</div><ul class="cr-manque">${sansMesure.slice(0, 24).map(c => `<li>${EN.find(e => e.id === c.type)?.icone || ""} ${esc(nomCourt(siteDe.get(c.dossierId)?.nom || c.dossierNom))} — ${esc(c.nom || "")}${c.logement ? ` · Logt ${esc(c.logement)}` : ""}</li>`).join("")}${sansMesure.length > 24 ? `<li>… et ${sansMesure.length - 24} autre(s)</li>` : ""}</ul>` : ""}
    </section>
    <p class="dst-note dst-print-only">Rapport édité le ${new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })} depuis l'application Service Maintenance &amp; Ménage — coûts estimés, hors Blanche de Castille.</p>
  </div></div>`;

  container.querySelector("[data-cr-retour]")?.addEventListener("click", () => onRetour?.());
  container.querySelectorAll("[data-cr-per]").forEach(b => b.addEventListener("click", () => { st.periode = b.dataset.crPer; rerender(); }));
  container.querySelectorAll("[data-cr-plage]").forEach(s => s.addEventListener("change", () => { if (s.dataset.crPlage === "de") st.plageDe = s.value; else st.plageA = s.value; rerender(); }));
  container.querySelectorAll("[data-cr-mc]").forEach(b => b.addEventListener("click", () => { const n = cleMois(ajMois(deCle(st.moisChoisi), Number(b.dataset.crMc))); if (n > cleMois(new Date()) || n < M.premierMois) return; st.moisChoisi = n; rerender(); }));
  container.querySelectorAll("[data-cr-asso]").forEach(b => b.addEventListener("click", () => { st.association = b.dataset.crAsso; rerender(); }));
  container.querySelector("[data-cr-pdf]")?.addEventListener("click", (e) => telechargerPdfRapport(container, e.currentTarget, libPeriode, { titre: "Rapport énergie & fluides", fichier: "Rapport energie et fluides" }));
  container.querySelector("[data-cr-imprimer]")?.addEventListener("click", () => {
    const r = container.querySelector("#dst-rapport"); if (!r) return;
    r.classList.add("print-fiche", "dst-impression");
    const fin = () => { r.classList.remove("print-fiche", "dst-impression"); window.removeEventListener("afterprint", fin); };
    window.addEventListener("afterprint", fin); setTimeout(() => window.print(), 50);
  });
  container.querySelector("[data-cr-tarifs-ok]")?.addEventListener("click", async (ev) => {
    const b = ev.currentTarget, val = {};
    for (const i of container.querySelectorAll("[data-cr-tarif]")) {
      const v = Number(String(i.value).replace(",", "."));
      if (!Number.isFinite(v) || v < 0) { window.toast?.("Tarif invalide : " + i.closest("label").textContent.trim()); return; }
      val[i.dataset.crTarif] = v;
    }
    b.disabled = true;
    try {
      const majLe = Date.now(), majPar = opts.utilisateur || "";
      await setDoc(doc(db, "config", "tarifs-energie"), { ...val, majLe, majPar }, { merge: true });
      tarifs = val; tarifsInfo = { le: majLe, par: majPar };
      window.toast?.("✅ Tarifs enregistrés"); rerender();
    } catch (e) { b.disabled = false; window.toast?.("❌ " + (e?.message || e)); }
  });
  attacherInfobulles(container);
}
