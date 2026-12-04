// suivi-demandes-stats.js — Tableau de bord « Statistiques » du Suivi des
// demandes, calculé EN DIRECT depuis les demandes Firestore (plus de photo
// figée). Graphiques en SVG maison (aucune librairie), avec infobulles.
import { esc } from "./astreinte-logic.js";
import { db } from "./firebase-init.js";
import { doc, getDoc, getDocs, collection } from "./firestore-compte.js";
import { watchAbsences, watchPeople } from "./firestore-data.js";
import { effectifEtClotures, effectifHTML, douzeMois, brancherEffectif } from "./effectif-stats.js";
import { CATEGORIES_PANNES, categorieDe } from "./categories-pannes.js";

// Techniciens (config/people) et absences : lus une fois, pour l'analyse
// « interventions clôturées / techniciens présents ».
let effData = null, effChargement = null, effRerender = null;
function chargerEffectif(rerender) {
  effRerender = rerender;
  if (effData || effChargement) return;
  effChargement = Promise.all([getDoc(doc(db, "config", "people")), getDoc(doc(db, "config", "stats-effectif")).catch(() => null), getDoc(doc(db, "config", "absences-eurecia")).catch(() => null)]).then(([pp, ch, eu]) => {
    const p = pp.exists() ? pp.data() : {};
    effData = { techniciensChoisis: ch?.exists?.() ? ch.data().techniciens || [] : [], aliasTechniciens: ch?.exists?.() ? ch.data().alias || {} : {}, arrivees: ch?.exists?.() ? ch.data().arrivees || {} : {}, n1: p.n1 || [], techniciens: p.n2 || [], astreinteActive: p.astreinteActive || {}, datesDebut: p.datesDebut || {}, datesFin: p.datesFin || {}, binomes: p.binomes || {}, absences: null, eurecia: eu?.exists?.() ? eu.data() : null };
    // Absences EN DIRECT (même écoute que « Équipe & absences ») : un arrêt saisi apparaît tout de suite.
    watchAbsences((a) => { if (!effData) return; effData.absences = a || []; effRerender?.(); });
    watchPeople((p2) => { if (!effData || !p2) return; Object.assign(effData, { n1: p2.n1 || [], techniciens: p2.n2 || [], astreinteActive: p2.astreinteActive || {}, datesDebut: p2.datesDebut || {}, datesFin: p2.datesFin || {}, binomes: p2.binomes || {} }); effRerender?.(); });
  }).catch(e => { console.error("Effectif techniciens :", e); effData = { techniciens: [], absences: [] }; });
}

const MOIS_COURTS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const MOIS_LONGS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const JOURS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const ORDRE_URG = ["Critique", "Urgent", "Normal", "À planifier", "Non renseignée"];
const ASSOS = ["Agropolis", "École", "Armonia"]; // ordre fixe = couleur fixe par association

const st = { periode: "12m", association: "", moisSel: null, moisChoisi: null, plageDe: null, plageA: null }; // moisChoisi / plageDe / plageA : "AAAA-MM"

const dateValide = (v) => {
  // Accepte "AAAA-MM-JJ", "JJ/MM/AAAA", un horodatage Firestore, un nombre ou une Date.
  if (!v) return null;
  let d = null;
  if (typeof v === "string") {
    const iso = v.match(/^(\d{4})-(\d{2})-(\d{2})/), fr = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (iso) d = new Date(+iso[1], +iso[2] - 1, +iso[3]);
    else if (fr) d = new Date(+fr[3], +fr[2] - 1, +fr[1]);
  } else if (typeof v === "number") d = new Date(v > 1e11 ? v : v > 20000 && v < 80000 ? Math.round((v - 25569) * 86400000) : v * 1000);
  else if (v.toDate) d = v.toDate();
  else if (v instanceof Date) d = v;
  else if (typeof v.seconds === "number") d = new Date(v.seconds * 1000);
  if (!d || isNaN(d)) return null;
  d = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const y = d.getFullYear(), maxY = new Date().getFullYear() + 1;
  return y < 2020 || y > maxY ? null : d;
};
const jours = (a, b) => Math.round((b - a) / 86400000);
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
const fmt = (n) => Number(n).toLocaleString("fr-FR");
const cleMois = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const estOuverte = (l) => l.statut !== "Réalisé" && l.statut !== "Annulé";
const sa2 = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const mediane = (arr) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };

// Mois choisi pour la période « Mois » (par défaut : le mois en cours).
function moisChoisi() {
  const t = new Date();
  if (!st.moisChoisi) st.moisChoisi = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}`;
  const [y, m] = st.moisChoisi.split("-").map(Number); return new Date(y, m - 1, 1);
}
// Période « De … à … » : du mois plageDe au mois plageA inclus (par défaut : septembre → mois en cours).
const deCle = (c) => { const [y, m] = c.split("-").map(Number); return new Date(y, m - 1, 1); };
function plage() {
  const t = new Date(), cur = cleMois(t);
  if (!st.plageA || st.plageA > cur) st.plageA = cur;
  if (!st.plageDe || st.plageDe < CLE_FIABLE) st.plageDe = CLE_FIABLE;
  if (st.plageDe > st.plageA) [st.plageDe, st.plageA] = [st.plageA, st.plageDe];
  return { de: deCle(st.plageDe), a: deCle(st.plageA) };
}
// Liste des mois proposés (septembre 2026 → mois en cours).
function moisDisponibles() {
  const l = [], t = new Date();
  for (let d = new Date(DEBUT_FIABLE); cleMois(d) <= cleMois(t); d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) l.push({ cle: cleMois(d), lib: `${MOIS_LONGS[d.getMonth()]} ${d.getFullYear()}` });
  return l;
}
// Fin de période : aujourd'hui, ou la fin du dernier mois choisi s'il est terminé.
function finPeriode() {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  if (st.periode !== "mois" && st.periode !== "plage") return t;
  const d = st.periode === "mois" ? moisChoisi() : plage().a, f = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return f < t ? f : t;
}
function debutPeriode() {
  const d = debutPeriodeBrut();
  return !d || d < DEBUT_FIABLE ? DEBUT_FIABLE : d;
}
function debutPeriodeBrut() {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  if (st.periode === "mois") return moisChoisi();
  if (st.periode === "plage") return plage().de;
  if (st.periode === "3m") return new Date(t.getFullYear(), t.getMonth() - 2, 1);
  if (st.periode === "12m") return new Date(t.getFullYear(), t.getMonth() - 11, 1);
  if (st.periode === "scolaire") return new Date(t.getMonth() >= 8 ? t.getFullYear() : t.getFullYear() - 1, 8, 1);
  return null;
}

// ---------- petits composants graphiques ----------
function anneau(valeur, taille = 92, ep = 9, couleur = "var(--dst-good)") {
  const r = (taille - ep) / 2, c = 2 * Math.PI * r, v = Math.max(0, Math.min(100, valeur));
  return `<svg width="${taille}" height="${taille}" viewBox="0 0 ${taille} ${taille}" class="dst-anneau" aria-hidden="true">
    <circle cx="${taille / 2}" cy="${taille / 2}" r="${r}" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="${ep}"/>
    <circle cx="${taille / 2}" cy="${taille / 2}" r="${r}" fill="none" stroke="${couleur}" stroke-width="${ep}" stroke-linecap="round"
      stroke-dasharray="${(v / 100) * c} ${c}" transform="rotate(-90 ${taille / 2} ${taille / 2})"/>
    <text x="50%" y="50%" dy=".35em" text-anchor="middle" class="dst-anneau-txt">${v}%</text></svg>`;
}

function donut(data, total, libelle) {
  const size = 168, r = 62, sw = 20, cx = size / 2, circ = 2 * Math.PI * r;
  let off = 0;
  const segs = data.filter(d => d.v > 0).map(d => {
    const frac = d.v / total, len = Math.max(0, frac * circ - 2);
    const s = `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${d.c}" stroke-width="${sw}" stroke-dasharray="${len} ${circ - len}"
      stroke-dashoffset="${-off + circ / 4}" data-tip="<b>${esc(d.n)}</b><br>${fmt(d.v)} demandes · ${pct(d.v, total)} %" class="dst-hit"/>`;
    off += frac * circ; return s;
  }).join("");
  return `<div class="dst-donut">
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="var(--dst-track)" stroke-width="${sw}"/>${segs}
      <text x="50%" y="47%" text-anchor="middle" class="dst-donut-v">${fmt(total)}</text><text x="50%" y="60%" text-anchor="middle" class="dst-donut-l">${esc(libelle)}</text></svg>
    <ul class="dst-leg">${data.filter(d => d.v > 0).map(d => `<li><i style="background:${d.c}"></i><span>${esc(d.n)}</span><b>${fmt(d.v)}</b><em>${pct(d.v, total)} %</em></li>`).join("")}</ul>
  </div>`;
}

// Barres horizontales classées (sites, types, intervenants…)
function barresH(rows, { max, couleur = "var(--dst-s1)", suffixe = "" } = {}) {
  const m = max || Math.max(1, ...rows.map(r => r.v));
  return `<div class="dst-bh">${rows.map((r, i) => `
    <div class="dst-bh-l" data-tip="<b>${esc(r.n)}</b><br>${fmt(r.v)}${suffixe}${r.tip ? "<br>" + r.tip : ""}">
      <span class="dst-bh-rang">${i + 1}</span>
      <span class="dst-bh-nom">${esc(r.n)}</span>
      <span class="dst-bh-piste"><span style="width:${Math.max(2, (r.v / m) * 100)}%;background:${r.c || couleur}"></span></span>
      <b class="dst-bh-v">${fmt(r.v)}</b>
    </div>`).join("")}</div>`;
}

// Histogramme mensuel empilé par statut (reçues chaque mois)
function histoMensuel(mois) {
  const W = 760, H = 250, pb = 30, pt = 24, pl = 34, pr = 8;
  const max = Math.max(4, ...mois.map(m => m.total));
  const pas = Math.pow(10, Math.floor(Math.log10(max))); const top = Math.ceil(max / pas) * pas;
  const y = (v) => H - pb - (v / top) * (H - pb - pt);
  const bw = (W - pl - pr) / mois.length, larg = Math.min(34, bw * 0.62);
  const grilles = [0, 0.5, 1].map(f => { const v = Math.round(top * f); return `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" class="dst-grid"/><text x="${pl - 6}" y="${y(v) + 4}" text-anchor="end" class="dst-axe">${v}</text>`; }).join("");
  const barres = mois.map((m, i) => {
    const x = pl + i * bw + (bw - larg) / 2;
    let base = 0;
    const couches = [["Réalisé", m.real, "var(--dst-good)"], ["En cours", m.ouv, "var(--dst-warn)"], ["Annulé", m.ann, "var(--dst-crit)"]].filter(c => c[1] > 0);
    const rects = couches.map(([n, v, c], k) => {
      const y1 = y(base + v), h = Math.max(0, y(base) - y1 - (k > 0 ? 2 : 0));
      base += v;
      const dernier = k === couches.length - 1;
      return `<rect x="${x}" y="${y1}" width="${larg}" height="${h}" fill="${c}" ${dernier ? `rx="4"` : ""}/>${dernier && h > 4 ? `<rect x="${x}" y="${y1 + 4}" width="${larg}" height="${Math.max(0, h - 4)}" fill="${c}"/>` : ""}`;
    }).join("");
    const tip = `<b>${esc(m.label)}</b><br>${fmt(m.total)} reçues<br><i class='dst-dot' style='background:var(--dst-good)'></i>${fmt(m.real)} réalisées (${pct(m.real, m.total)} %)<br><i class='dst-dot' style='background:var(--dst-warn)'></i>${fmt(m.ouv)} en cours<br><i class='dst-dot' style='background:var(--dst-crit)'></i>${fmt(m.ann)} annulées`;
    return `<g class="dst-col" data-tip="${tip}" data-mois="${m.cle}"><rect x="${pl + i * bw}" y="${pt - 16}" width="${bw}" height="${H - pt + 16}" fill="transparent"/>${rects}
      ${m.total ? `<text x="${x + larg / 2}" y="${y(m.total) - 6}" text-anchor="middle" class="dst-val">${m.total}</text>` : ""}
      <text x="${x + larg / 2}" y="${H - 10}" text-anchor="middle" class="dst-axe">${m.court}</text></g>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="dst-svg" preserveAspectRatio="xMidYMid meet">${grilles}${barres}</svg>`;
}

// ---------- flux mensuel : arrivées / traitées / stock ----------
// Date de traitement : réalisée → date d'intervention (sinon validation, statut,
// déclaration) ; annulée → date du statut. Sans date connue : considérée
// traitée le jour de la demande (elle ne gonfle pas le stock à tort).
const dateTraitement = (l) => l.statut === "Réalisé" ? (dateValide(l.dateIntervention) || dateValide(l.dateValidation) || dateValide(l.dateStatut) || dateValide(l.declareLe))
  : l.statut === "Annulé" ? (dateValide(l.dateStatut) || dateValide(l.dateValidation)) : null;
const finMois = (d) => new Date(d.getFullYear(), d.getMonth() + 1, 0);

// Données fiables à partir de septembre 2026 (avant : reprise de l'historique, valeurs incertaines — Valentin, 04/12/2026).
const DEBUT_FIABLE = new Date(2026, 8, 1);
const CLE_FIABLE = "2026-09";

function fluxMensuel(lignes, nb = 12, fin = new Date()) {
  const mois = [];
  for (let k = nb - 1; k >= 0; k--) {
    const d = new Date(fin.getFullYear(), fin.getMonth() - k, 1), f = finMois(d), cle = cleMois(d);
    if (cle < CLE_FIABLE) continue;
    const arrivees = lignes.filter(l => l.d && cleMois(l.d) === cle);
    const traitees = lignes.filter(l => l.dt && cleMois(l.dt) === cle);
    const stock = lignes.filter(l => l.d && l.d <= f && !(l.dt && l.dt <= f) && !(l.traite && !l.dt)).length;
    mois.push({ cle, court: MOIS_COURTS[d.getMonth()], label: `${MOIS_LONGS[d.getMonth()]} ${d.getFullYear()}`, arr: arrivees.length,
      real: traitees.filter(l => l.statut === "Réalisé").length, ann: traitees.filter(l => l.statut === "Annulé").length, trait: traitees.length, stock });
  }
  return mois;
}

// Barres groupées : arrivées (bleu) / traitées (vert) par mois
function histoFlux(mois, sel) {
  const W = 760, H = 250, pb = 30, pt = 24, pl = 34, pr = 8;
  const max = Math.max(4, ...mois.flatMap(m => [m.arr, m.trait]));
  const pas = Math.pow(10, Math.floor(Math.log10(max))); const top = Math.ceil(max / pas) * pas;
  const y = (v) => H - pb - (v / top) * (H - pb - pt);
  const bw = (W - pl - pr) / mois.length, larg = Math.min(16, bw * 0.3);
  const grilles = [0, 0.5, 1].map(f => { const v = Math.round(top * f); return `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" class="dst-grid"/><text x="${pl - 6}" y="${y(v) + 4}" text-anchor="end" class="dst-axe">${v}</text>`; }).join("");
  const barre = (x, v, c) => v ? `<rect x="${x}" y="${y(v)}" width="${larg}" height="${Math.max(0, y(0) - y(v))}" rx="3" fill="${c}"/>` : "";
  const cols = mois.map((m, i) => {
    const cx = pl + i * bw + bw / 2, x1 = cx - larg - 1, x2 = cx + 1;
    const solde = m.arr - m.trait;
    const tip = `<b>${esc(m.label)}</b><br><i class='dst-dot' style='background:var(--dst-s1)'></i>${fmt(m.arr)} arrivée${m.arr > 1 ? "s" : ""}<br><i class='dst-dot' style='background:var(--dst-s3)'></i>${fmt(m.trait)} traitée${m.trait > 1 ? "s" : ""} (${fmt(m.real)} réalisée${m.real > 1 ? "s" : ""}, ${fmt(m.ann)} annulée${m.ann > 1 ? "s" : ""})<br>Solde : ${solde > 0 ? "+" : ""}${solde} · stock fin de mois : ${fmt(m.stock)}`;
    return `<g class="dst-col ${m.cle === sel ? "sel" : ""}" data-tip="${tip}" data-dst-mois="${m.cle}" style="cursor:pointer">
      <rect x="${pl + i * bw}" y="${pt - 16}" width="${bw}" height="${H - pt + 16}" fill="${m.cle === sel ? "var(--dst-track)" : "transparent"}" rx="6"/>
      ${barre(x1, m.arr, "var(--dst-s1)")}${barre(x2, m.trait, "var(--dst-s3)")}
      ${m.arr ? `<text x="${x1 + larg / 2}" y="${y(m.arr) - 5}" text-anchor="middle" class="dst-val">${m.arr}</text>` : ""}
      ${m.trait ? `<text x="${x2 + larg / 2}" y="${y(m.trait) - 5}" text-anchor="middle" class="dst-val">${m.trait}</text>` : ""}
      <text x="${cx}" y="${H - 10}" text-anchor="middle" class="dst-axe">${m.court}</text></g>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="dst-svg" preserveAspectRatio="xMidYMid meet">${grilles}${cols}</svg>`;
}

// Courbe du stock en attente en fin de mois
function courbeStock(mois, sel) {
  const W = 760, H = 170, pb = 28, pt = 22, pl = 34, pr = 14;
  const max = Math.max(4, ...mois.map(m => m.stock));
  const pas = Math.pow(10, Math.floor(Math.log10(max))); const top = Math.ceil(max / pas) * pas;
  const y = (v) => H - pb - (v / top) * (H - pb - pt);
  const bw = (W - pl - pr) / mois.length, x = (i) => pl + i * bw + bw / 2;
  const pts = mois.map((m, i) => `${x(i)},${y(m.stock)}`).join(" ");
  const grilles = [0, 0.5, 1].map(f => { const v = Math.round(top * f); return `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" class="dst-grid"/><text x="${pl - 6}" y="${y(v) + 4}" text-anchor="end" class="dst-axe">${v}</text>`; }).join("");
  const aire = `${x(0)},${y(0)} ${pts} ${x(mois.length - 1)},${y(0)}`;
  return `<svg viewBox="0 0 ${W} ${H}" class="dst-svg" preserveAspectRatio="xMidYMid meet">${grilles}
    <polygon points="${aire}" fill="color-mix(in srgb,var(--dst-s2) 12%,transparent)"/>
    <polyline points="${pts}" fill="none" stroke="var(--dst-s2)" stroke-width="2.5" stroke-linejoin="round"/>
    ${mois.map((m, i) => `<g class="dst-col" data-tip="<b>${esc(m.label)}</b><br>${fmt(m.stock)} demande${m.stock > 1 ? "s" : ""} en attente en fin de mois" data-dst-mois="${m.cle}" style="cursor:pointer">
      <rect x="${pl + i * bw}" y="${pt - 12}" width="${bw}" height="${H - pt}" fill="transparent"/>
      <circle cx="${x(i)}" cy="${y(m.stock)}" r="${m.cle === sel ? 6 : 4}" fill="var(--dst-s2)" stroke="var(--dst-card)" stroke-width="2"/>
      ${i === mois.length - 1 || m.cle === sel ? `<text x="${x(i)}" y="${y(m.stock) - 10}" text-anchor="middle" class="dst-val">${m.stock}</text>` : ""}
      <text x="${x(i)}" y="${H - 8}" text-anchor="middle" class="dst-axe">${m.court}</text></g>`).join("")}</svg>`;
}

// ---------- calculs ----------
function calculer(toutes) {
  const debut = debutPeriode(), finP = finPeriode();
  const auj = new Date(); auj.setHours(0, 0, 0, 0);
  const avecAssoc = toutes.filter(l => !st.association || l.association === st.association);
  const lignes = avecAssoc.map(l => { const d = dateValide(l.date), traite = l.statut === "Réalisé" || l.statut === "Annulé"; let dt = dateTraitement(l); if (traite && !dt) dt = d; return { ...l, d, dt, traite, di: dateValide(l.dateIntervention) || (l.statut === "Réalisé" ? dateValide(l.dateStatut) : null) }; });
  const periode = lignes.filter(l => !debut || (l.d && l.d >= debut && l.d <= finP));
  const total = periode.length;
  const real = periode.filter(l => l.statut === "Réalisé").length;
  const ann = periode.filter(l => l.statut === "Annulé").length;
  // Stock « ouvert » : toutes les demandes encore à traiter (quelle que soit la période)
  const ouvertes = lignes.filter(estOuverte);
  const ages = ouvertes.filter(l => l.d).map(l => jours(l.d, auj));
  const delais = periode.filter(l => l.statut === "Réalisé" && l.d && l.di && l.di >= l.d).map(l => jours(l.d, l.di));
  const urgentesOuvertes = ouvertes.filter(l => l.urgence === "Urgent" || l.urgence === "Critique");
  const vieilles = ouvertes.filter(l => l.d && jours(l.d, auj) > 30);

  // 12 derniers mois (toujours 12 pour la tendance)
  const mois = [];
  for (let k = 11; k >= 0; k--) {
    const d = new Date(auj.getFullYear(), auj.getMonth() - k, 1);
    if (cleMois(d) < CLE_FIABLE && k > 1) continue;
    const cle = cleMois(d), l = lignes.filter(x => x.d && cleMois(x.d) === cle);
    mois.push({ cle, court: MOIS_COURTS[d.getMonth()], label: `${MOIS_LONGS[d.getMonth()]} ${d.getFullYear()}`, total: l.length,
      real: l.filter(x => x.statut === "Réalisé").length, ann: l.filter(x => x.statut === "Annulé").length, ouv: l.filter(estOuverte).length });
  }
  const moisCourant = mois[mois.length - 1], moisPrec = mois[mois.length - 2];

  const compte = (arr, cle) => { const o = {}; arr.forEach(l => { const k = l[cle] || "Non renseigné"; o[k] = (o[k] || 0) + 1; }); return Object.entries(o).sort((a, b) => b[1] - a[1]); };

  const sites = {};
  periode.forEach(l => { const s = sites[l.site] || (sites[l.site] = { n: l.site, v: 0, ouv: 0, real: 0 }); s.v++; if (estOuverte(l)) s.ouv++; if (l.statut === "Réalisé") s.real++; });
  const urg = ORDRE_URG.map(u => { const l = periode.filter(x => (x.urgence || "Non renseignée") === u); return { n: u, v: l.length, real: l.filter(x => x.statut === "Réalisé").length, ouv: l.filter(estOuverte).length }; }).filter(u => u.v);
  const tranches = [["Moins de 7 jours", 0, 7], ["7 à 30 jours", 7, 31], ["1 à 3 mois", 31, 91], ["Plus de 3 mois", 91, 1e9]]
    .map(([n, a, b]) => ({ n, v: ages.filter(x => x >= a && x < b).length }));
  const jourSem = [0, 0, 0, 0, 0, 0, 0]; periode.forEach(l => { if (l.d) jourSem[(l.d.getDay() + 6) % 7]++; });

  // Flux sur 12 mois + détail du mois choisi
  const flux = fluxMensuel(lignes, 12);
  // Le zoom suit le mois choisi en haut (période « Mois » ou fin de « De … à … ») dès qu'il change.
  const cleRef = st.periode === "mois" ? cleMois(moisChoisi()) : st.periode === "plage" ? cleMois(plage().a) : null;
  if (cleRef && cleRef !== st._moisSync) { st.moisSel = cleRef; st._moisSync = cleRef; }
  if (!cleRef) st._moisSync = null;
  if (!st.moisSel || !flux.some(m => m.cle === st.moisSel)) st.moisSel = flux[flux.length - 1].cle;
  const ms = flux.find(m => m.cle === st.moisSel), iMs = flux.indexOf(ms), msPrec = flux[iMs - 1] || null;
  const arrM = lignes.filter(l => l.d && cleMois(l.d) === ms.cle), traitM = lignes.filter(l => l.dt && cleMois(l.dt) === ms.cle && l.traite);
  const delaisM = traitM.filter(l => l.statut === "Réalisé" && l.d && l.dt >= l.d).map(l => jours(l.d, l.dt));
  const parSiteM = {}; arrM.forEach(l => { (parSiteM[l.site] ||= { n: l.site, arr: 0, trait: 0 }).arr++; }); traitM.forEach(l => { (parSiteM[l.site] ||= { n: l.site, arr: 0, trait: 0 }).trait++; });
  const quiTraite = (l) => l.attribueANom || l.declarePar || l.contact || l.intervenant || "Non renseigné";
  const parQuiM = {}; traitM.filter(l => l.statut === "Réalisé").forEach(l => { const k = String(quiTraite(l)).trim(); parQuiM[k] = (parQuiM[k] || 0) + 1; });
  const urgArrM = ORDRE_URG.map(u => ({ n: u, v: arrM.filter(x => (x.urgence || "Non renseignée") === u).length })).filter(u => u.v);
  // Catégories de pannes : demandes arrivées dans le mois choisi, et sur la période choisie.
  const parCat = (l) => CATEGORIES_PANNES.map(c => ({ ...c, v: l.filter(x => categorieDe(x) === c.id).length })).filter(c => c.v).sort((a, b) => b.v - a.v);
  const categoriesM = parCat(arrM), categoriesP = parCat(periode);
  const detail = { ms, msPrec, arrM, categoriesM, categoriesP, traitM, delaisM, sites: Object.values(parSiteM).sort((a, b) => (b.arr + b.trait) - (a.arr + a.trait)), qui: Object.entries(parQuiM).sort((a, b) => b[1] - a[1]), urgArr: urgArrM };
  // ---- Indicateurs « direction » : période choisie vs période précédente de même durée ----
  const fenetre = (a, b) => {
    const dans = (x) => x && (!a || x >= a) && x <= b;
    const recues = lignes.filter(l => dans(l.d));
    const traitees = lignes.filter(l => l.traite && dans(l.dt));
    const realisees = traitees.filter(l => l.statut === "Réalisé");
    const del = realisees.filter(l => l.d && l.dt >= l.d).map(l => jours(l.d, l.dt));
    const urg = realisees.filter(l => (l.urgence === "Urgent" || l.urgence === "Critique") && l.d && l.dt >= l.d).map(l => jours(l.d, l.dt));
    const stock = lignes.filter(l => l.d && l.d <= b && !(l.dt && l.dt <= b) && !(l.traite && !l.dt)).length;
    return { recues: recues.length, traitees: traitees.length, realisees: realisees.length, annulees: traitees.length - realisees.length,
      delai: mediane(del), nbDelai: del.length, rapides: del.filter(x => x <= 7).length, urgNb: urg.length, urg48: urg.filter(x => x <= 2).length, stock };
  };
  // Comparatif mensuel : ce mois (à date), mois dernier, moyenne des 3 mois précédents
  // Mois de référence : le mois choisi (période « Mois ») ou le mois en cours ; comparé aux mois d'avant.
  const ref = st.periode === "mois" ? moisChoisi() : st.periode === "plage" ? plage().a : new Date(auj.getFullYear(), auj.getMonth(), 1);
  const refEnCours = cleMois(ref) === cleMois(auj);
  const moisK = (k) => { const d0 = new Date(ref.getFullYear(), ref.getMonth() - k, 1); return { ...fenetre(d0, !k && refEnCours ? auj : finMois(d0)), label: MOIS_LONGS[d0.getMonth()], annee: d0.getFullYear(), enCours: !k && refEnCours }; };
  const comparatif = [0, 1, 2, 3].map(moisK);
  const cur = fenetre(debut, finP);
  let prec = null, libPrec = "";
  if (debut) {
    // Mois choisi : comparé au mois précédent (même nombre de jours s'il est en cours) ; sinon période de même durée juste avant.
    const duree = finP - debut;
    const pa = st.periode === "mois" ? new Date(debut.getFullYear(), debut.getMonth() - 1, 1) : new Date(debut.getTime() - duree - 86400000);
    // Mois terminé → tout le mois précédent ; mois en cours → le mois précédent jusqu'au même jour.
    const moisFini = finP.getDate() === new Date(finP.getFullYear(), finP.getMonth() + 1, 0).getDate();
    const pb = st.periode === "mois" ? (moisFini ? new Date(debut.getFullYear(), debut.getMonth(), 0) : new Date(Math.min(new Date(debut.getFullYear(), debut.getMonth(), 0).getTime(), pa.getTime() + duree))) : new Date(debut.getTime() - 86400000);
    // Pas de comparaison avec une période qui commence avant septembre 2026 (données non fiables).
    if (pa >= DEBUT_FIABLE) prec = fenetre(pa, pb);
    libPrec = `${pa.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })} – ${pb.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" })}`;
  }
  // Stock il y a 3 mois (tendance) : demandes arrivées avant cette date et pas encore traitées à cette date
  const il3m = new Date(auj.getFullYear(), auj.getMonth() - 3, auj.getDate());
  const stock3m = lignes.filter(l => l.d && l.d <= il3m && !(l.dt && l.dt <= il3m) && !(l.traite && !l.dt)).length;
  // Réactivité par niveau d'urgence (demandes traitées sur la période)
  const reactivite = ORDRE_URG.map(u => {
    const tr = lignes.filter(l => l.statut === "Réalisé" && l.dt && (!debut || l.dt >= debut) && l.dt <= finP && l.d && l.dt >= l.d && (l.urgence || "Non renseignée") === u).map(l => jours(l.d, l.dt));
    const att = ouvertes.filter(l => (l.urgence || "Non renseignée") === u);
    return { n: u, nb: tr.length, med: mediane(tr), j2: tr.filter(x => x <= 2).length, j7: tr.filter(x => x <= 7).length, att: att.length, attVieilles: att.filter(l => l.d && jours(l.d, auj) > 30).length };
  }).filter(r => r.nb || r.att);
  // Par association (période)
  const parAsso = [...ASSOS, "Autres"].map(a => {
    const rec = periode.filter(l => (ASSOS.includes(l.association) ? l.association : "Autres") === a);
    const re = rec.filter(l => l.statut === "Réalisé"), an = rec.filter(l => l.statut === "Annulé");
    const del = re.filter(l => l.d && l.dt && l.dt >= l.d).map(l => jours(l.d, l.dt));
    const att = ouvertes.filter(l => (ASSOS.includes(l.association) ? l.association : "Autres") === a).length;
    return { n: a, v: rec.length, real: re.length, taux: pct(re.length, rec.length - an.length), med: mediane(del), att };
  }).filter(a => a.v || a.att);
  // Qui réalise : interne / externe (réalisées sur la période)
  const famille = (l) => { const c = sa2(l.categorieIntervenant); return c.startsWith("interne") ? (c.includes("site") ? "Interne site" : "Interne SG") : c.startsWith("externe") ? (c.includes("site") ? "Externe site" : "Externe SG") : "Non renseigné"; };
  const realPeriode = periode.filter(l => l.statut === "Réalisé");
  const qui = ["Interne SG", "Interne site", "Externe SG", "Externe site", "Non renseigné"].map(n => ({ n, v: realPeriode.filter(l => famille(l) === n).length })).filter(x => x.v);
  const direction = { comparatif, cur, prec, libPrec, stock3m, reactivite, parAsso, qui, nbReal: realPeriode.length };
  return { direction, flux, detail, total, real, ann, ouv: total - real - ann, ouvertes, ages, delais, urgentesOuvertes, vieilles, mois, moisCourant, moisPrec,
    assos: compte(periode, "association"), statuts: compte(periode, "statut"), types: compte(periode.filter(l => l.type), "type"),
    intervenants: compte(periode.filter(l => (l.contact || l.intervenant) && l.statut === "Réalisé").map(l => ({ ...l, qui: l.contact || l.intervenant })), "qui"),
    sites: Object.values(sites).sort((a, b) => b.v - a.v), urg, tranches, jourSem, sansDate: avecAssoc.filter(l => !dateValide(l.date)).length };
}

// ---------- Charge de l'équipe : demandes reçues / traitées, seuils fixés par Valentin (déc. 2026) ----------
// Par MOIS, ramenés à la durée de la période (le mois en cours au prorata des jours écoulés).
// Seuils validés avec Valentin (04/12/2026) : calés sur ce que l'équipe absorbe réellement — novembre, gros
// mois, 345 demandes traitées avec 5,7 techniciens présents ≈ 60 par personne. On les exprime PAR
// TECHNICIEN PRÉSENT et PAR MOIS ; critique = il arrive plus de demandes que l'équipe ne peut en traiter.
const SEUILS_PAR_TECH = { vert: 45, orange: 55, rouge: 65 };      // au-delà de 65 / technicien présent / mois : critique
// Total des demandes reçues : mêmes seuils × présence MOYENNE réelle de l'équipe sur 12 mois.
// Équipe au complet → les deux jauges disent la même chose ; avec des absents, la charge par personne monte.
const SEUILS_RECUES_DEFAUT = { vert: 45 * 7, orange: 55 * 7, rouge: 65 * 7 }; // si la présence n'est pas encore chargée
const SEUILS_TRAITEES = { vert: 90, orange: 70, rouge: 50 };      // traitées / reçues, en %
const COUL_NIV = ["#1b9a4b", "#e08a00", "#c8102e", "#6b0f1f"];
function jaugeDst(titre, valeur, txt, t, inverse = false, sous = "") {
  const n = inverse ? (valeur >= t.vert ? 0 : valeur >= t.orange ? 1 : valeur >= t.rouge ? 2 : 3) : (valeur <= t.vert ? 0 : valeur <= t.orange ? 1 : valeur <= t.rouge ? 2 : 3);
  const lib = (inverse ? ["Bon", "À surveiller", "Retard", "Critique"] : ["Normal", "Chargé", "Surcharge", "Critique"])[n];
  const max = inverse ? 130 : t.rouge * 1.4, pos = Math.max(0, Math.min(100, (valeur / max) * 100));
  const zones = inverse ? [[0, t.rouge, 3], [t.rouge, t.orange, 2], [t.orange, t.vert, 1], [t.vert, max, 0]] : [[0, t.vert, 0], [t.vert, t.orange, 1], [t.orange, t.rouge, 2], [t.rouge, max, 3]];
  const f1 = (x) => Number.isInteger(x) ? x : x.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
  const leg = inverse ? [`vert ≥ ${t.vert} %`, `orange ≥ ${t.orange} %`, `rouge ≥ ${t.rouge} %`, `critique < ${t.rouge} %`] : [`vert ≤ ${f1(t.vert)}`, `orange ≤ ${f1(t.orange)}`, `rouge ≤ ${f1(t.rouge)}`, `critique > ${f1(t.rouge)}`];
  return `<div class="dst-jg"><div class="dst-jg-t"><span>${titre}</span><b style="color:${COUL_NIV[n]}">${txt} · ${lib}</b></div>
    <div class="dst-jg-b">${zones.map(([a, b, c]) => `<i style="width:${((b - a) / max) * 100}%;background:${COUL_NIV[c]}"></i>`).join("")}<em style="left:${pos}%"></em></div>
    <div class="dst-jg-l">${leg.map(x => `<span>${x}</span>`).join("")}${sous ? `<span>${sous}</span>` : ""}</div></div>`;
}
function chargeEquipeHTML(C, toutes) {
  const debut = debutPeriode(), fin = finPeriode();
  const premier = debut || toutes.map(l => dateValide(l.date)).filter(Boolean).sort((a, b) => a - b)[0] || fin;
  // Durée en mois : mois terminés = 1, mois en cours au prorata.
  let nbMois = 0;
  for (let d = new Date(premier.getFullYear(), premier.getMonth(), 1); d <= fin; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const nbJ = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(), finM = new Date(d.getFullYear(), d.getMonth(), nbJ);
    nbMois += finM <= fin ? 1 : fin.getDate() / nbJ;
  }
  nbMois = Math.max(0.1, nbMois);
  const k = (t) => ({ vert: Math.round(t.vert * nbMois), orange: Math.round(t.orange * nbMois), rouge: Math.round(t.rouge * nbMois) });
  const k1 = (t) => ({ vert: +(t.vert * nbMois).toFixed(1), orange: +(t.orange * nbMois).toFixed(1), rouge: +(t.rouge * nbMois).toFixed(1) });
  // Techniciens présents en moyenne sur la période (congés, arrêts, fériés déduits).
  let presents = null, habituels = null, techs = [];
  if (effData && effData.absences) {
    try {
      const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const moisP = douzeMois(new Date()).filter(m => m.cle >= cleMois(premier) && m.cle <= cleMois(fin));
      const demIv = toutes.map(l => ({ ...l, _dateInterv: l.statut === "Réalisé" ? iso(dateTraitement(l) || new Date(0)) : null }));
      const e = effectifEtClotures(effData, { mois: moisP, aujourdhui: iso(fin) }, demIv);
      presents = e?.moyenPeriode || null; techs = e?.techs || [];
      const e12 = effectifEtClotures(effData, { mois: douzeMois(new Date()).filter(m => m.cle >= CLE_FIABLE), aujourdhui: iso(new Date()) }, demIv);
      // Présence MOYENNE réelle sur 12 mois (congés, arrêts compris) : c'est l'effectif sur lequel on peut compter.
      const moy = (e12?.mois || []).map(m => m.moyen).filter(x => x > 0);
      habituels = moy.length ? Math.round((moy.reduce((a, b) => a + b, 0) / moy.length) * 10) / 10 : null;
    } catch (err) { console.warn("Présence des techniciens indisponible :", err); }
  }
  const duree = nbMois >= 0.95 ? `${nbMois.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} mois` : `${Math.round(nbMois * 30.4)} jours`;
  const pctT = C.recues ? Math.round((C.traitees / C.recues) * 100) : null;
  return `<section class="dst-carte">
    <div class="dst-carte-tete"><div><h3>🚦 Charge de l'équipe</h3><p>Demandes reçues et traitées sur la période (${duree}) · seuils selon le nombre de techniciens réellement présents</p></div></div>
    <div class="dst-jg-grille">
      ${(() => { const n = presents || habituels; // seuils = 45 / 55 / 65 demandes par mois × techniciens présents sur la période
        return n ? jaugeDst("Demandes reçues", C.recues, C.recues.toLocaleString("fr-FR"), k({ vert: SEUILS_PAR_TECH.vert * n, orange: SEUILS_PAR_TECH.orange * n, rouge: SEUILS_PAR_TECH.rouge * n }), false,
            `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} technicien(s) présent(s) en moyenne${presents ? "" : " (moyenne 12 mois)"}`)
          : jaugeDst("Demandes reçues", C.recues, C.recues.toLocaleString("fr-FR"), k(SEUILS_RECUES_DEFAUT), false, effData ? "présence indisponible : équipe de 7 supposée" : "⏳ chargement de la présence…"); })()}
      ${pctT === null ? "" : jaugeDst("Demandes traitées", pctT, `${C.traitees} pour ${C.recues} reçues · ${pctT} %`, SEUILS_TRAITEES, true)}
    </div>
    <p class="dst-note">Pas de calcul « par technicien » : les sites étant attribués, la charge n'est pas répartie également. La présence sert seulement à ajuster les seuils (moins de monde présent → la jauge passe plus vite au rouge).</p>
    <p class="dst-note">Traitées = réalisées ou annulées pendant la période, rapportées aux demandes reçues (au-dessus de 100 % : le stock en attente diminue).</p>
  </section>`;
}

// ---------- PDF direct (sans passer par l'impression ni Adobe) ----------
// html2canvas ne connaît pas les couleurs modernes (oklab, oklch, color-mix…) : il plante et aucun PDF
// ne sort. On remplace chaque couleur calculée par son équivalent rgba avant la capture.
function versRgba(couleur) {
  const c = document.createElement("canvas"); c.width = c.height = 1;
  const g = c.getContext("2d", { willReadFrequently: true }); g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = couleur; g.fillRect(0, 0, 1, 1);
  const [r, v, b, a] = g.getImageData(0, 0, 1, 1).data; return `rgba(${r}, ${v}, ${b}, ${Math.round((a / 255) * 1000) / 1000})`;
}
const RE_COUL_MODERNE = /(oklab|oklch|lab|lch|color)\([^()]*\)/g;
function couleursCompatiblesPdf(racine) {
  const props = ["color", "background-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "outline-color", "text-decoration-color", "fill", "stroke", "stop-color", "background-image", "box-shadow", "caret-color", "column-rule-color"];
  [racine, ...racine.querySelectorAll("*")].forEach(el => {
    const cs = getComputedStyle(el);
    // SVG : les couleurs écrites en var(--…) dans les attributs ne sont pas résolues quand html2canvas
    // redessine le SVG en image (barres noires, anneaux absents) → on fige la couleur calculée.
    // SVG à taille relative (width="100%") : html2canvas le redessine tronqué → taille réelle en pixels.
    if (el.tagName === "svg") { const r = el.getBoundingClientRect(); if (r.width && r.height) { el.setAttribute("width", Math.round(r.width)); el.setAttribute("height", Math.round(r.height)); el.style.width = `${Math.round(r.width)}px`; el.style.height = `${Math.round(r.height)}px`; } }
    if (el instanceof SVGElement && el.tagName !== "svg") {
      ["fill", "stroke"].forEach(pr => {
        const brut = el.getAttribute(pr) || "", v = cs.getPropertyValue(pr);
        if (!v || /^url\(/.test(v)) return;
        if (brut.includes("var(") || brut.includes("color-mix") || /(oklab|oklch|lab\(|lch\(|color\()/.test(v)) el.setAttribute(pr, v === "none" ? "none" : versRgba(v));
      });
    }
    props.forEach(pr => { const v = cs.getPropertyValue(pr); if (v && /(oklab|oklch|lab\(|lch\(|color\(|color-mix)/.test(v)) el.style.setProperty(pr, v.replace(RE_COUL_MODERNE, (m) => versRgba(m)), "important"); });
  });
}
// Copie du rapport mise en page à largeur fixe (A4), sans les boutons ni les filtres, puis html2pdf.
// Le rapport est capturé EN UNE FOIS (même mise en page qu'à l'écran), puis l'image est découpée
// entre les blocs : un bloc n'est jamais coupé, sauf s'il est plus haut qu'une page (coupé alors
// entre deux de ses sous-parties, jamais au milieu d'un tableau ou d'un graphique).
async function telechargerPdfRapport(container, bouton, libPeriode) {
  const src = container.querySelector("#dst-rapport"); if (!src) return;
  const txt = bouton.textContent; bouton.disabled = true; bouton.textContent = "⏳ Création du PDF…";
  const LARGEUR = 1000;
  const hote = document.createElement("div"); hote.id = "dst-pdf-hote";
  // Rendu hors écran mais « peint » par le navigateur ; l'opacité est remise à 1 dans la copie de html2canvas.
  hote.style.cssText = `position:fixed;left:0;top:0;width:${LARGEUR}px;opacity:0.01;pointer-events:none;z-index:-1;background:#fff`;
  const copie = src.cloneNode(true);
  copie.removeAttribute("id"); copie.classList.add("dst-pdf");
  // Tout ce qui sert à manipuler l'écran (boutons, filtres, réglages repliés, champs) n'a rien à faire dans un PDF.
  copie.querySelectorAll(".demandes-vue-toggle,.dst-filtres,.dst-alertes,[data-dst-nav],.dst-mois-nav,.dst-boutons,.dst-imprimer,.eff-eur,.eff-choix,details:not([open]),input,select,textarea,button:not(.dst-sites-l):not(.dst-ms-l)").forEach(n => n.remove());
  copie.querySelectorAll(".dst-print-only").forEach(n => { n.style.display = "block"; });
  copie.querySelectorAll(".dst-hero h2 em").forEach(n => n.setAttribute("style", "background:none;-webkit-text-fill-color:#f7a55c;color:#f7a55c"));
  copie.querySelectorAll(".dst-carte,.dst-hero").forEach(n => { n.style.boxShadow = "none"; });
  // Les petites notes de fin vont en pied de dernière page (sinon une page presque vide).
  const notes = [...copie.children].filter(el => el.matches("p.dst-note")).map(el => { const t = el.textContent.trim(); el.remove(); return t; });
  hote.appendChild(copie); document.body.appendChild(hote);
  try {
    const html2pdf = await window.chargerLib?.("html2pdf"); if (!html2pdf) throw new Error("Librairie PDF non chargée");
    await new Promise(r => setTimeout(r, 150));
    couleursCompatiblesPdf(copie);
    // Capture DIRECTE du rapport (html2canvas, sans le cadre intermédiaire de html2pdf qui décalait ou
    // coupait l'image selon l'écran), en mise en page « bureau » fixe quel que soit l'appareil.
    // Les positions des blocs sont mesurées dans la copie capturée elle-même.
    const html2canvas = await window.chargerLib?.("html2canvas"); if (!html2canvas) throw new Error("Librairie de capture non chargée");
    const FENETRE = 1280, Hh = copie.scrollHeight;
    let mes = null;
    const echelle = Math.max(1, Math.min(2, Math.sqrt(16e6 / (LARGEUR * Math.max(Hh, 3000))), 32000 / Math.max(Hh, 3000)));
    const canvas = await html2canvas(copie, { scale: echelle, useCORS: true, backgroundColor: "#ffffff", windowWidth: FENETRE, windowHeight: Math.max(900, Hh + 50), scrollX: 0, scrollY: 0, x: 0, y: 0, logging: false,
      onclone: (doc) => {
        const h = doc.getElementById("dst-pdf-hote"); if (!h) return;
        h.style.opacity = "1"; h.style.position = "absolute"; h.style.left = "0"; h.style.top = "0";
        doc.documentElement.style.overflow = "visible"; doc.body.style.overflow = "visible";
        const rap = h.firstElementChild, rr = rap.getBoundingClientRect();
        mes = { w: rr.width, h: rr.height, blocs: [...rap.children].filter(el => el.offsetHeight > 0).map(el => {
          const r = el.getBoundingClientRect();
          const sous = [...el.querySelectorAll(".eff > *, .dst-carte > *")].filter(x => x.offsetHeight > 0).map(x => Math.round(x.getBoundingClientRect().top - rr.top - 6)).filter(v => v > r.top - rr.top + 40 && v < r.bottom - rr.top - 40);
          return { y0: Math.max(0, Math.round(r.top - rr.top - 2)), y1: Math.round(r.bottom - rr.top + 2), sous };
        }) };
      } });
    if (!mes) throw new Error("mise en page introuvable");
    const k = canvas.height / mes.h; // pixels d'image par px de mise en page
    // Garde-fou : on retire les marges blanches éventuelles à gauche et à droite.
    let x0 = 0, x1 = canvas.width - 1;
    { const g = canvas.getContext("2d", { willReadFrequently: true }), W = canvas.width, Hc = Math.min(canvas.height, Math.round(1500 * k)), dd = g.getImageData(0, 0, W, Hc).data;
      const blanc = (x) => { for (let yy = 0; yy < Hc; yy += 4) { const i = (yy * W + x) * 4; if (dd[i] < 245 || dd[i + 1] < 245 || dd[i + 2] < 245) return false; } return true; };
      while (x0 < W - 1 && blanc(x0)) x0++; while (x1 > x0 && blanc(x1)) x1--; if (x1 - x0 < W * 0.5) { x0 = 0; x1 = W - 1; } }
    const LARG = (x1 - x0 + 1) / k;
    const pdf = await html2pdf().set({ jsPDF: { unit: "mm", format: "a4", orientation: "portrait" } }).from("<div></div>", "string").toPdf().get("pdf");
    const PW = 210, PH = 297, M = 9, LU = PW - 2 * M, HU = PH - 2 * M - 8, ECART = 4, mmPx = LU / LARG;
    const morceau = (y0, y1) => { const c = document.createElement("canvas"); c.width = x1 - x0 + 1; c.height = Math.max(1, Math.round((y1 - y0) * k));
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(canvas, x0, Math.round(y0 * k), c.width, c.height, 0, 0, c.width, c.height); return c; };
    let y = M;
    const poser = (y0, y1) => {
      const h = (y1 - y0) * mmPx;
      if (y + h > M + HU && y > M) { pdf.addPage(); y = M; }
      pdf.addImage(morceau(y0, y1).toDataURL("image/jpeg", 0.92), "JPEG", M, y, LU, h);
      y += h + ECART;
    };
    for (const b of mes.blocs) {
      if ((b.y1 - b.y0) * mmPx <= HU) { poser(b.y0, b.y1); continue; }
      // Bloc plus haut qu'une page : coupé entre deux sous-parties (jamais au milieu d'un tableau ou d'un graphique).
      let d = b.y0;
      while ((b.y1 - d) * mmPx > M + HU - y) {
        const place = (M + HU - y) / mmPx, coupe = b.sous.filter(c => c > d + 40 && c - d <= place).pop();
        if (coupe == null) { if (y > M) { pdf.addPage(); y = M; continue; } const c2 = d + Math.floor(HU / mmPx); poser(d, c2); d = c2; continue; }
        poser(d, coupe); pdf.addPage(); y = M; d = coupe;
      }
      poser(d, b.y1);
    }
    const n = pdf.internal.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      pdf.setPage(i); pdf.setFontSize(8); pdf.setTextColor(120);
      if (i === n && notes.length) { pdf.setFontSize(7.5); pdf.text(notes.join("  ·  "), PW / 2, PH - 9, { align: "center", maxWidth: LU }); pdf.setFontSize(8); }
      pdf.text(`Rapport d'activité maintenance — Groupe Établières · page ${i} / ${n}`, PW / 2, PH - 4.5, { align: "center" });
    }
    const nom = `Rapport activite maintenance - ${libPeriode.replace(/[^\p{L}\p{N} -]/gu, "").trim()} - ${new Date().toLocaleDateString("fr-FR").replace(/\//g, "-")}.pdf`;
    pdf.save(nom);
  } catch (err) { console.error(err); window.toast?.("❌ PDF impossible : " + (err?.message || err)); }
  finally { hote.remove(); bouton.disabled = false; bouton.textContent = txt; }
}

// ---------- rendu ----------
export function renderStatsDemandes(container, toutes, { toggleHTML, onToggle, ouvrirTableau, source = "direct", extrait = "", doublons = 0 }) {
  if (!toutes) { container.innerHTML = `<div class="stack">${toggleHTML}<div class="hint">Chargement des demandes…</div></div>`; onToggle(); return; }
  const s = calculer(toutes);
  const moisEnCours = st.periode === "mois" && cleMois(moisChoisi()) === cleMois(new Date());
  const libPeriode = st.periode === "mois" ? (moisEnCours ? "ce mois-ci" : `en ${MOIS_LONGS[moisChoisi().getMonth()].toLowerCase()} ${moisChoisi().getFullYear()}`)
    : st.periode === "plage" ? (st.plageDe === st.plageA ? `en ${MOIS_LONGS[plage().de.getMonth()].toLowerCase()} ${plage().de.getFullYear()}` : `${/^[aeiou]/i.test(MOIS_LONGS[plage().de.getMonth()]) ? "d'" : "de "}${MOIS_LONGS[plage().de.getMonth()].toLowerCase()} à ${MOIS_LONGS[plage().a.getMonth()].toLowerCase()} ${plage().a.getFullYear()}`)
    : { "3m": "sur 3 mois", "12m": "sur 12 mois", scolaire: "depuis la rentrée", tout: "depuis le début" }[st.periode];
  const delta = s.moisCourant.total - s.moisPrec.total;
  const med = mediane(s.delais), ageMed = mediane(s.ages);
  const couleurAssoc = (n) => { const i = ASSOS.indexOf(n); return i >= 0 ? `var(--dst-s${i + 1})` : "var(--dst-autre)"; };
  const couleurStatut = (n) => n === "Réalisé" ? "var(--dst-good)" : n === "Annulé" ? "var(--dst-crit)" : "var(--dst-warn)";
  const maxSite = Math.max(1, ...s.sites.slice(0, 10).map(x => x.v));
  const maxJour = Math.max(1, ...s.jourSem);

  const D0 = s.direction, C = D0.cur, P = D0.prec;
  const debutP = debutPeriode(), aujP = finPeriode();
  const libDates = debutP ? `du ${debutP.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })} au ${aujP.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}` : "depuis le début du suivi";
  // Évolution vs période précédente. sens : 1 = hausse souhaitable, -1 = baisse souhaitable, 0 = neutre
  const evol = (a, b, sens = 0, unite = "%") => {
    if (b == null || a == null) return "";
    if (unite === "%") { if (!b) return ""; const d = Math.round(((a - b) / b) * 100); if (!d) return `<small class="dst-ev">= période préc.</small>`;
      const bon = sens === 0 ? "" : (d > 0) === (sens > 0) ? "bon" : "mauvais"; return `<small class="dst-ev ${bon}">${d > 0 ? "▲ +" : "▼ "}${d} % vs période préc.</small>`; }
    const d = a - b; if (!d) return `<small class="dst-ev">= période préc.</small>`;
    const bon = sens === 0 ? "" : (d > 0) === (sens > 0) ? "bon" : "mauvais"; return `<small class="dst-ev ${bon}">${d > 0 ? "▲ +" : "▼ "}${d}${unite} vs période préc.</small>`;
  };
  const tauxReal = pct(s.real, s.total - s.ann);
  const top3 = s.sites.slice(0, 3), partTop3 = pct(top3.reduce((t, x) => t + x.v, 0), s.total);
  const interne = D0.qui.filter(q => q.n.startsWith("Interne")).reduce((t, q) => t + q.v, 0), externe = D0.qui.filter(q => q.n.startsWith("Externe")).reduce((t, q) => t + q.v, 0);
  const dStock = s.ouvertes.length - D0.stock3m;
  const urgR = D0.reactivite.filter(r => r.n === "Critique" || r.n === "Urgent"), urgNb = urgR.reduce((t, r) => t + r.nb, 0), urgJ2 = urgR.reduce((t, r) => t + r.j2, 0);
  const phrases = [
    `<b>${fmt(C.recues)} demande${C.recues > 1 ? "s" : ""} reçue${C.recues > 1 ? "s" : ""}</b> ${libPeriode}${P && P.recues ? ` (${C.recues >= P.recues ? "+" : ""}${pct(C.recues - P.recues, P.recues)} % par rapport à la période précédente)` : ""}, et <b>${fmt(C.traitees)} traitée${C.traitees > 1 ? "s" : ""}</b> dont ${fmt(C.realisees)} réalisée${C.realisees > 1 ? "s" : ""}.`,
    C.delai != null ? `Une demande réalisée l'est en <b>${C.delai} jour${C.delai > 1 ? "s" : ""}</b> (médiane) ; <b>${pct(C.rapides, C.nbDelai)} %</b> le sont en moins d'une semaine${urgNb ? `, et <b>${pct(urgJ2, urgNb)} %</b> des urgences en 48 h ou moins` : ""}.` : `Délai de traitement non mesurable : les dates d'intervention ne sont pas renseignées.`,
    `<b>${fmt(s.ouvertes.length)} demande${s.ouvertes.length > 1 ? "s" : ""} en attente</b> aujourd'hui${s.urgentesOuvertes.length ? `, dont <b>${fmt(s.urgentesOuvertes.length)} urgente${s.urgentesOuvertes.length > 1 ? "s" : ""}</b>` : ""}${s.vieilles.length ? ` et ${fmt(s.vieilles.length)} de plus de 30 jours` : ""} — ${dStock > 0 ? `<span class="mauvais">en hausse de ${dStock}</span>` : dStock < 0 ? `<span class="bon">en baisse de ${-dStock}</span>` : "stable"} par rapport à il y a 3 mois.`,
    top3.length ? `Les sites les plus demandeurs sont ${top3.map(x => `<b>${esc(x.n)}</b> (${fmt(x.v)})`).join(", ")}, soit ${partTop3} % des demandes.` : "",
    interne + externe ? `<b>${pct(interne, interne + externe)} %</b> des interventions réalisées l'ont été <b>en interne</b>, ${pct(externe, interne + externe)} % par des entreprises extérieures.` : "",
  ].filter(Boolean);

  container.innerHTML = `
  <div class="stack dst" id="dst-rapport">
    ${toggleHTML}
    <section class="dst-hero">
      <div class="dst-hero-tete">
        <div><span class="dst-sur">Service Maintenance &amp; Ménage · Groupe Établières</span><h2>Rapport d'activité <em>maintenance</em></h2>
          <p>Période : <b>${libDates}</b>${st.association ? ` · association <b>${esc(st.association)}</b>` : ""}. ${source === "fichier" ? `Calculé sur le fichier Excel extrait le ${esc(extrait || "—")}.` : `Données en direct (${fmt(toutes.length)} demandes)${doublons ? `, ${fmt(doublons)} doublon${doublons > 1 ? "s" : ""} non compté${doublons > 1 ? "s" : ""}` : ""}.`}</p></div>
        <div class="dst-filtres">
          <div class="dst-seg">${[["mois", "Mois"], ["plage", "De … à …"], ["3m", "3 mois"], ["12m", "12 mois"], ["scolaire", "Année scol."], ["tout", "Tout"]].map(([k, l]) => `<button data-dst-per="${k}" class="${st.periode === k ? "on" : ""}">${l}</button>`).join("")}</div>
          ${st.periode === "plage" ? (() => { plage(); const opts = (sel) => moisDisponibles().map(m => `<option value="${m.cle}" ${m.cle === sel ? "selected" : ""}>${m.lib}</option>`).join("");
            return `<div class="dst-plage"><label>Du <select data-dst-plage="de">${opts(st.plageDe)}</select></label><label>au <select data-dst-plage="a">${opts(st.plageA)}</select></label></div>`; })() : ""}
          ${st.periode === "mois" ? `<div class="dst-mc"><button data-dst-mc="-1" title="Mois précédent" ${cleMois(moisChoisi()) <= CLE_FIABLE ? "disabled" : ""}>‹</button><b>${MOIS_LONGS[moisChoisi().getMonth()]} ${moisChoisi().getFullYear()}</b><button data-dst-mc="1" title="Mois suivant" ${moisEnCours ? "disabled" : ""}>›</button></div>` : ""}
          <div class="dst-seg dst-seg-a">${[["", "Toutes"], ...ASSOS.map(a => [a, a])].map(([k, l]) => `<button data-dst-asso="${esc(k)}" class="${st.association === k ? "on" : ""}">${esc(l)}</button>`).join("")}</div>
          <div class="dst-boutons"><button class="dst-imprimer dst-pdf-btn" data-dst-pdf>📄 Télécharger le PDF</button><button class="dst-imprimer" data-dst-imprimer>🖨 Imprimer</button></div>
        </div>
      </div>
      <div class="dst-kpis">
        <div class="dst-kpi"><span>Demandes reçues</span><b>${fmt(C.recues)}</b>${evol(C.recues, P?.recues, 0)}</div>
        <div class="dst-kpi"><span>Demandes traitées</span><b>${fmt(C.traitees)}</b>${evol(C.traitees, P?.traitees, 1) || `<small>${fmt(C.realisees)} réalisées · ${fmt(C.annulees)} annulées</small>`}</div>
        <div class="dst-kpi dst-kpi-anneau">${anneau(tauxReal, 66, 7)}<div><span>Taux de réalisation</span><b class="petit">${fmt(s.real)} / ${fmt(s.total - s.ann)}</b><small>demandes reçues, hors annulées</small></div></div>
        <div class="dst-kpi"><span>Délai médian</span><b>${C.delai != null ? `${C.delai} j` : "—"}</b>${evol(C.delai, P?.delai, -1, " j") || `<small>${C.nbDelai ? `${pct(C.rapides, C.nbDelai)} % en moins de 7 j` : "dates d'intervention manquantes"}</small>`}</div>
        <div class="dst-kpi"><span>En attente aujourd'hui</span><b class="warn">${fmt(s.ouvertes.length)}</b><small class="dst-ev ${dStock > 0 ? "mauvais" : dStock < 0 ? "bon" : ""}">${dStock > 0 ? "▲ +" + dStock : dStock < 0 ? "▼ " + dStock : "="} vs il y a 3 mois</small></div>
      </div>
    </section>

    <section class="dst-carte dst-synthese">
      <div class="dst-carte-tete"><div><h3>📝 Synthèse</h3><p>${P ? `Comparaison avec ${st.periode === "mois" ? "le mois précédent" : "la période précédente de même durée"} (${esc(D0.libPrec)})` : (debutPeriode() > DEBUT_FIABLE ? "Pas de comparaison : la période précédente commence avant septembre 2026 (données non fiables)" : "Depuis septembre 2026 (données fiables)")}</p></div></div>
      <ul>${phrases.map(p => `<li>${p}</li>`).join("")}</ul>
    </section>

    ${chargeEquipeHTML(C, toutes)}

    ${(() => { const [m0, m1, m2, m3] = D0.comparatif, prev = [m1, m2, m3].filter(m => `${m.annee}-${String(MOIS_LONGS.indexOf(m.label) + 1).padStart(2, "0")}` >= CLE_FIABLE);
      const moy = (f) => { const v = prev.map(f).filter(x => x != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
      const lignesC = [
        ["Demandes reçues", (m) => m.recues, 0, ""],
        ["Demandes traitées", (m) => m.traitees, 1, ""],
        ["dont réalisées", (m) => m.realisees, 1, ""],
        ["Délai médian de réalisation", (m) => m.delai, -1, " j"],
        ["Réalisées en 7 jours ou moins", (m) => (m.nbDelai ? pct(m.rapides, m.nbDelai) : null), 1, " %"],
        ["Urgences traitées en 48 h ou moins", (m) => (m.urgNb ? pct(m.urg48, m.urgNb) : null), 1, " %"],
        ["En attente en fin de mois", (m) => m.stock, -1, ""],
      ];
      const cel = (v, u) => v == null ? "—" : `${fmt(v)}${u}`;
      const tend = (a, b, sens, u) => { if (a == null || b == null) return "—"; const d = a - b; if (!d) return `<span class="dst-ev">=</span>`;
        const cl = sens === 0 ? "" : (d > 0) === (sens > 0) ? "bon" : "mauvais"; return `<span class="dst-ev ${cl}">${d > 0 ? "▲ +" : "▼ "}${fmt(d)}${u.trim() === "%" ? " pts" : u}</span>`; };
      return `
    <section class="dst-carte">
      <div class="dst-carte-tete"><div><h3>📊 ${m0.enCours ? "Ce mois-ci" : esc(m0.label + " " + m0.annee)} comparé aux mois précédents</h3><p>${m0.enCours ? `${esc(m0.label)} au ${new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}` : `${esc(m0.label)} ${m0.annee} complet`} · ${st.association ? esc(st.association) : "toutes associations"} · vert = amélioration, rouge = dégradation</p></div></div>
      <table class="dst-tab dst-tab-l dst-comp"><thead><tr><th>Indicateur</th><th>${esc(m0.label)}${m0.enCours ? "<small>en cours</small>" : ""}</th><th>${esc(m1.label)}</th><th>Moyenne<small>${prev.length ? `${esc(prev[prev.length - 1].label.slice(0, 4))}. → ${esc(prev[0].label.slice(0, 4))}.` : "—"}</small></th><th>vs ${esc(m1.label.toLowerCase())}</th><th>vs moyenne ${prev.length} mois</th></tr></thead><tbody>
        ${lignesC.map(([n, f, sens, u]) => { const a = f(m0), b = f(m1), c = moy(f); return `<tr><td><b>${n}</b></td><td class="dst-c0">${cel(a, u)}</td><td>${cel(b, u)}</td><td>${cel(c, u)}</td><td>${tend(a, b, sens, u)}</td><td>${tend(a, c, sens, u)}</td></tr>`; }).join("")}
      </tbody></table>
      ${m0.enCours ? "" : "<!--"}<p class="dst-note" style="margin-top:10px">Le mois en cours n'est pas terminé : les volumes (reçues, traitées) sont naturellement plus bas qu'un mois complet. Les délais et pourcentages sont, eux, directement comparables.</p>${m0.enCours ? "" : "-->"}
    </section>`; })()}

    ${s.urgentesOuvertes.length || s.vieilles.length ? `
    <div class="dst-alertes">
      ${s.urgentesOuvertes.length ? `<button class="dst-alerte crit" data-dst-aller="urgent"><span class="dst-al-ico">!</span><div><b>${fmt(s.urgentesOuvertes.length)} demande${s.urgentesOuvertes.length > 1 ? "s" : ""} urgente${s.urgentesOuvertes.length > 1 ? "s" : ""} ou critique${s.urgentesOuvertes.length > 1 ? "s" : ""} en attente</b><small>Voir la liste →</small></div></button>` : ""}
      ${s.vieilles.length ? `<button class="dst-alerte warn" data-dst-aller="attente"><span class="dst-al-ico">⏳</span><div><b>${fmt(s.vieilles.length)} demande${s.vieilles.length > 1 ? "s" : ""} ouverte${s.vieilles.length > 1 ? "s" : ""} depuis plus de 30 jours</b><small>Voir les demandes à traiter →</small></div></button>` : ""}
    </div>` : ""}

    <section class="dst-carte">
      <div class="dst-carte-tete"><div><h3>Activité mensuelle</h3><p>Depuis septembre 2026 (données fiables) · une demande est « traitée » le mois de son intervention (ou de son annulation) · clique un mois pour le détail</p></div>
        <ul class="dst-leg dst-leg-h"><li><i style="background:var(--dst-s1)"></i><span>Reçues</span></li><li><i style="background:var(--dst-s3)"></i><span>Traitées</span></li></ul></div>
      ${histoFlux(s.flux, st.moisSel)}
    </section>

    <div class="dst-grille">
      <section class="dst-carte"><div class="dst-carte-tete"><div><h3>Réactivité selon l'urgence</h3><p>Demandes réalisées ${libPeriode} · délai entre la demande et l'intervention</p></div></div>
        ${D0.reactivite.length ? `<table class="dst-tab"><thead><tr><th>Urgence</th><th>Réalisées</th><th>Délai médian</th><th>≤&nbsp;48&nbsp;h</th><th>≤&nbsp;7&nbsp;j</th><th>En attente</th></tr></thead><tbody>
          ${D0.reactivite.map(r => `<tr><td><i class="dst-pt" style="background:${r.n === "Critique" ? "var(--dst-crit)" : r.n === "Urgent" ? "var(--dst-s2)" : r.n === "Normal" ? "var(--dst-s1)" : "var(--dst-autre)"}"></i>${esc(r.n)}</td><td>${fmt(r.nb)}</td><td><b>${r.med != null ? `${r.med} j` : "—"}</b></td><td>${r.nb ? `${pct(r.j2, r.nb)} %` : "—"}</td><td>${r.nb ? `${pct(r.j7, r.nb)} %` : "—"}</td><td class="${r.att ? "dst-att" : "dst-muet"}">${fmt(r.att)}${r.attVieilles ? ` <small class="mauvais">(${r.attVieilles} &gt; 30 j)</small>` : ""}</td></tr>`).join("")}
        </tbody></table>` : `<div class="dst-vide">Aucune demande réalisée datée sur la période</div>`}</section>
      <section class="dst-carte"><div class="dst-carte-tete"><div><h3>Qui réalise les interventions</h3><p>${fmt(D0.nbReal)} demandes réalisées ${libPeriode}</p></div></div>
        ${D0.qui.length ? donut(D0.qui.map((q, i) => ({ n: q.n, v: q.v, c: { "Interne SG": "var(--dst-q3)", "Interne site": "var(--dst-q1)", "Externe SG": "var(--dst-s2)", "Externe site": "color-mix(in srgb,var(--dst-s2) 55%,#fff)", "Non renseigné": "var(--dst-autre)" }[q.n] })), D0.nbReal, "réalisées") : `<div class="dst-vide">—</div>`}</section>
    </div>

    <section class="dst-carte">
      <div class="dst-carte-tete"><div><h3>Par association</h3><p>${libPeriode} · en attente = toutes périodes confondues</p></div></div>
      <table class="dst-tab dst-tab-l"><thead><tr><th>Association</th><th>Demandes reçues</th><th>Part</th><th>Réalisées</th><th>Taux de réalisation</th><th>Délai médian</th><th>En attente</th></tr></thead><tbody>
        ${D0.parAsso.map(a => `<tr><td><i class="dst-pt" style="background:${couleurAssoc(a.n)}"></i><b>${esc(a.n)}</b></td><td>${fmt(a.v)}</td><td><span class="dst-part"><i style="width:${pct(a.v, s.total)}%;background:${couleurAssoc(a.n)}"></i></span>${pct(a.v, s.total)} %</td><td>${fmt(a.real)}</td><td><em class="dst-pill ${a.taux >= 75 ? "ok" : a.taux >= 50 ? "moy" : "bas"}">${a.taux} %</em></td><td>${a.med != null ? `${a.med} j` : "—"}</td><td class="${a.att ? "dst-att" : "dst-muet"}">${fmt(a.att)}</td></tr>`).join("")}
        <tr class="dst-tot"><td>Total</td><td>${fmt(s.total)}</td><td>100 %</td><td>${fmt(s.real)}</td><td>${tauxReal} %</td><td>${C.delai != null ? `${C.delai} j` : "—"}</td><td>${fmt(s.ouvertes.length)}</td></tr>
      </tbody></table>
    </section>

    <section class="dst-carte">
      <div class="dst-carte-tete"><div><h3>Sites les plus demandeurs</h3><p>${libPeriode} · touche une ligne pour voir ses demandes</p></div></div>
      <div class="dst-sites">
        <div class="dst-sites-l dst-sites-t"><span>#</span><span>Site</span><span>Demandes</span><span>En attente</span><span>Réalisé</span></div>
        ${s.sites.slice(0, 10).map((x, i) => `
        <button class="dst-sites-l" data-dst-site="${esc(x.n)}">
          <span class="dst-rang">${i + 1}</span>
          <span class="dst-site-n">${esc(x.n)}</span>
          <span class="dst-site-b"><i style="width:${(x.v / maxSite) * 100}%"></i><b>${fmt(x.v)}</b></span>
          <span class="${x.ouv ? "dst-att" : "dst-muet"}">${fmt(x.ouv)}</span>
          <span><em class="dst-pill ${pct(x.real, x.v) >= 75 ? "ok" : pct(x.real, x.v) >= 50 ? "moy" : "bas"}">${pct(x.real, x.v)} %</em></span>
        </button>`).join("") || `<div class="dst-vide">—</div>`}
      </div>
    </section>

    <div class="dst-grille">
      <section class="dst-carte"><div class="dst-carte-tete"><div><h3>Demandes en attente en fin de mois</h3><p>Le stock monte quand il arrive plus de demandes qu'on n'en traite</p></div></div>
        ${courbeStock(s.flux, st.moisSel)}</section>
      <section class="dst-carte"><div class="dst-carte-tete"><div><h3>Ancienneté des demandes en attente</h3><p>${fmt(s.ouvertes.length)} demandes à traiter, toutes périodes</p></div></div>
        ${barresH(s.tranches.map((t, i) => ({ ...t, c: ["var(--dst-q1)", "var(--dst-q2)", "var(--dst-q3)", "var(--dst-q4)"][i] })), { suffixe: " demandes" }).replace(/dst-bh-rang">\d+/g, 'dst-bh-rang">•')}</section>
    </div>

    <div class="dst-grille">
      <section class="dst-carte"><div class="dst-carte-tete"><div><h3>Types de demande</h3><p>Top 8 · ${libPeriode}</p></div></div>
        ${s.types.length ? barresH(s.types.slice(0, 8).map(([n, v]) => ({ n, v }))) : `<div class="dst-vide">Type non renseigné</div>`}</section>
      <section class="dst-carte"><div class="dst-carte-tete"><div><h3>Statut des demandes reçues</h3><p>${libPeriode}</p></div></div>
        ${s.total ? donut(s.statuts.map(([n, v]) => ({ n, v, c: couleurStatut(n) })), s.total, "demandes") : `<div class="dst-vide">Aucune demande sur la période</div>`}</section>
    </div>

    ${(() => { const D = s.detail, m = D.ms, p = D.msPrec, solde = m.arr - m.trait, med = mediane(D.delaisM);
      const evo = (a, b) => b == null ? "" : a > b ? `<small class="up">▲ +${a - b} vs ${p.court}</small>` : a < b ? `<small class="down">▼ ${a - b} vs ${p.court}</small>` : `<small>= ${p.court}</small>`;
      const maxS = Math.max(1, ...D.sites.slice(0, 8).flatMap(x => [x.arr, x.trait]));
      return `
    <section class="dst-carte dst-mois">
      <div class="dst-carte-tete"><div><h3>📅 Zoom sur un mois</h3><p>Arrivées et demandes traitées dans le mois · clique un mois sur les graphiques pour le changer</p></div>
        <div class="dst-mois-nav"><button data-dst-nav="-1" ${D.ms === s.flux[0] ? "disabled" : ""} aria-label="Mois précédent">‹</button><b>${esc(m.label)}</b><button data-dst-nav="1" ${D.ms === s.flux[s.flux.length - 1] ? "disabled" : ""} aria-label="Mois suivant">›</button></div></div>
      <div class="dst-mkpis">
        <div class="arr"><span>📥 Arrivées</span><b>${fmt(m.arr)}</b>${evo(m.arr, p?.arr)}</div>
        <div class="trait"><span>✅ Traitées</span><b>${fmt(m.trait)}</b><small>${fmt(m.real)} réalisée${m.real > 1 ? "s" : ""} · ${fmt(m.ann)} annulée${m.ann > 1 ? "s" : ""}</small></div>
        <div class="${solde > 0 ? "neg" : "pos"}"><span>⚖️ Solde du mois</span><b>${solde > 0 ? "+" : ""}${fmt(solde)}</b><small>${solde > 0 ? "le stock augmente" : solde < 0 ? "le stock diminue" : "stable"}</small></div>
        <div><span>📦 En attente fin de mois</span><b>${fmt(m.stock)}</b>${evo(m.stock, p?.stock)}</div>
        <div><span>⏱ Délai médian</span><b>${med !== null ? `${med} j` : "—"}</b><small>${D.delaisM.length ? `sur ${fmt(D.delaisM.length)} réalisée${D.delaisM.length > 1 ? "s" : ""}` : "pas de date d'intervention"}</small></div>
      </div>
      <div class="dst-mgrille">
        <div><h4>Par site <small>arrivées / traitées</small></h4>
          ${D.sites.length ? `<div class="dst-ms">${D.sites.slice(0, 8).map(x => `<button class="dst-ms-l" data-dst-site="${esc(x.n)}" data-tip="<b>${esc(x.n)}</b><br>${x.arr} arrivée(s) · ${x.trait} traitée(s)"><span class="n">${esc(x.n)}</span><span class="b"><i class="a" style="width:${(x.arr / maxS) * 100}%"></i><i class="t" style="width:${(x.trait / maxS) * 100}%"></i></span><span class="v"><b>${x.arr}</b> / <b>${x.trait}</b></span></button>`).join("")}</div>` : `<div class="dst-vide">Aucun mouvement ce mois</div>`}</div>
        <div><h4>Réalisées par <small>technicien ou entreprise</small></h4>
          ${D.qui.length ? barresH(D.qui.slice(0, 8).map(([n, v]) => ({ n, v })), { couleur: "var(--dst-s3)", suffixe: " réalisées" }) : `<div class="dst-vide">Aucune réalisée ce mois</div>`}</div>
        <div><h4>Urgence des arrivées</h4>
          ${D.urgArr.length ? barresH(D.urgArr.map(u => ({ n: u.n, v: u.v, c: u.n === "Critique" ? "var(--dst-crit)" : u.n === "Urgent" ? "var(--dst-s2)" : "var(--dst-s1)" })), { suffixe: " arrivées" }).replace(/dst-bh-rang">\d+/g, 'dst-bh-rang">•') : `<div class="dst-vide">—</div>`}</div>
      </div>
    </section>`; })()}
    ${(() => { const D = s.detail, tot = (l) => l.reduce((t, c) => t + c.v, 0);
      const bloc = (l, lib) => l.length ? `${donut(l.map(c => ({ n: `${c.ic} ${c.lib}`, v: c.v, c: c.c })), tot(l), lib)}` : `<div class="dst-vide">Aucune demande</div>`;
      return `<section class="dst-carte dst-cat">
      <div class="dst-carte-tete"><div><h3>🧩 Catégories de pannes</h3><p>Demandes arrivées · classées d'après le descriptif (corrigeable sur la demande par un superviseur)</p></div>
        <div class="dst-mois-nav"><button data-dst-nav="-1" ${D.ms === s.flux[0] ? "disabled" : ""} aria-label="Mois précédent">‹</button><b>${esc(D.ms.label)}</b><button data-dst-nav="1" ${D.ms === s.flux[s.flux.length - 1] ? "disabled" : ""} aria-label="Mois suivant">›</button></div></div>
      ${JSON.stringify(D.categoriesM.map(c => [c.lib, c.v])) === JSON.stringify(D.categoriesP.map(c => [c.lib, c.v]))
        ? `<div class="dst-cat-g dst-cat-seul"><div><h4>${esc(D.ms.label)}</h4>${bloc(D.categoriesM, "demandes")}</div></div>`
        : `<div class="dst-cat-g"><div><h4>${esc(D.ms.label)}</h4>${bloc(D.categoriesM, "demandes")}</div><div><h4>${esc(libPeriode.replace(/^./, c => c.toUpperCase()))}</h4>${bloc(D.categoriesP, "demandes")}</div></div>`}
    </section>`; })()}

    ${(() => { if (!effData || !effData.absences) return `<section class="dst-carte"><p class="dst-note">⏳ Chargement de l'analyse « interventions clôturées / techniciens présents »…</p></section>`;
      const auj = new Date(), iso = (d) => d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : null;
      const dem = toutes.filter(l => !st.association || l.association === st.association).map(l => ({ ...l, _dateInterv: l.statut === "Réalisé" ? iso(dateTraitement(l)) : null }));
      const deb = debutPeriode(), finP = cleMois(finPeriode()), moisP = douzeMois(auj).filter(m => m.cle >= CLE_FIABLE && (!deb || m.cle >= cleMois(deb)) && m.cle <= finP);
      const fP = finPeriode(), e = effectifEtClotures(effData, { mois: moisP, aujourdhui: iso(fP < auj ? fP : auj) }, dem);
      return e ? `<section class="dst-carte">${effectifHTML(e)}</section>` : `<section class="dst-carte"><p class="dst-note">Analyse par technicien indisponible : aucun technicien (N2) dans la liste de l'astreinte.</p></section>`; })()}

    ${s.sansDate ? `<p class="dst-note">${fmt(s.sansDate)} demande${s.sansDate > 1 ? "s" : ""} sans date valide ne ${s.sansDate > 1 ? "sont" : "est"} pas comptée${s.sansDate > 1 ? "s" : ""} dans les périodes.</p>` : ""}
    <p class="dst-note dst-print-only">Rapport édité le ${new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })} depuis l'application Service Maintenance &amp; Ménage.</p>
  </div>`;

  onToggle();
  const rerender = () => renderStatsDemandes(container, toutes, { toggleHTML, onToggle, ouvrirTableau, source, extrait, doublons });
  chargerEffectif(() => { if (document.contains(container) && container.querySelector("#dst-rapport")) rerender(); });
  brancherEffectif(container, (liste, alias, arr, eur) => { if (effData) { if (eur) effData.eurecia = eur; if (arr) effData.arrivees = { ...(effData.arrivees || {}), ...arr }; if (liste) effData.techniciensChoisis = liste; if (alias) effData.aliasTechniciens = { ...(effData.aliasTechniciens || {}), ...alias }; } rerender(); });
  container.querySelectorAll("[data-dst-per]").forEach(b => b.addEventListener("click", () => { st.periode = b.dataset.dstPer; rerender(); }));
  container.querySelectorAll("[data-dst-plage]").forEach(sel => sel.addEventListener("change", () => { if (sel.dataset.dstPlage === "de") st.plageDe = sel.value; else st.plageA = sel.value; rerender(); }));
  container.querySelectorAll("[data-dst-mc]").forEach(b => b.addEventListener("click", () => { const d = moisChoisi(), n = new Date(d.getFullYear(), d.getMonth() + Number(b.dataset.dstMc), 1); if (n > new Date() || cleMois(n) < CLE_FIABLE) return; st.moisChoisi = cleMois(n); rerender(); }));
  container.querySelectorAll("[data-dst-asso]").forEach(b => b.addEventListener("click", () => { st.association = b.dataset.dstAsso; rerender(); }));
  container.querySelectorAll("[data-dst-mois]").forEach(g => g.addEventListener("click", () => { st.moisSel = g.dataset.dstMois; rerender(); }));
  container.querySelectorAll("[data-dst-nav]").forEach(b => b.addEventListener("click", () => { const i = s.flux.findIndex(m => m.cle === st.moisSel) + Number(b.dataset.dstNav); if (s.flux[i]) { st.moisSel = s.flux[i].cle; rerender(); } }));
  container.querySelectorAll("[data-dst-site]").forEach(b => b.addEventListener("click", () => ouvrirTableau({ site: b.dataset.dstSite, association: st.association })));
  container.querySelector("[data-dst-pdf]")?.addEventListener("click", (e) => telechargerPdfRapport(container, e.currentTarget, libPeriode));
  container.querySelector("[data-dst-imprimer]")?.addEventListener("click", () => {
    const r = container.querySelector("#dst-rapport"); if (!r) return;
    r.classList.add("print-fiche", "dst-impression");
    const fin = () => { r.classList.remove("print-fiche", "dst-impression"); window.removeEventListener("afterprint", fin); };
    window.addEventListener("afterprint", fin); setTimeout(() => window.print(), 50);
  });
  container.querySelectorAll("[data-dst-aller]").forEach(b => b.addEventListener("click", () => ouvrirTableau({ mode: b.dataset.dstAller, association: st.association })));
  attacherInfobulles(container);
}

// Infobulle unique qui suit le doigt / la souris sur tout élément [data-tip]
function attacherInfobulles(container) {
  let tip = document.getElementById("dst-tip");
  if (!tip) { tip = document.createElement("div"); tip.id = "dst-tip"; tip.className = "dst-tip"; document.body.appendChild(tip); }
  const montrer = (e) => {
    const cible = e.target.closest?.("[data-tip]"); if (!cible || !container.contains(cible)) { tip.style.opacity = 0; return; }
    tip.innerHTML = cible.dataset.tip;
    const p = e.touches ? e.touches[0] : e;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = p.clientX + 14, y = p.clientY - h - 12;
    if (x + w > window.innerWidth - 8) x = p.clientX - w - 14;
    if (x < 8) x = 8; if (y < 8) y = p.clientY + 18;
    tip.style.transform = `translate(${x}px,${y}px)`; tip.style.opacity = 1;
  };
  container.addEventListener("mousemove", montrer);
  container.addEventListener("touchstart", montrer, { passive: true });
  container.addEventListener("mouseleave", () => { tip.style.opacity = 0; });
}
