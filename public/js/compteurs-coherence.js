// compteurs-coherence.js — Cohérence des relevés de compteurs et INDEX CORRECTEUR.
// Utilisé par le Rapport énergie (calcul des consommations) et l'écran « Relevés à valider ».
//
// Principe :
//  - un index ne recule jamais ; un relevé qui casse la suite est une erreur de saisie ;
//  - compteur électrique à plusieurs index (Linky…) : les index Enedis (distributeur) et les
//    index fournisseur comptent la MÊME énergie — le TOTAL des index est le même, seule la
//    répartition change. Les consommations se calculent donc sur le total, et un relevé
//    « index Enedis au lieu des index fournisseur » se corrige en gardant son total et en le
//    répartissant comme les vrais relevés fournisseur d'avant et d'après ;
//  - relevé refusé par le responsable : ignoré partout ; relevé accepté qui recule
//    (compteur remplacé) : la suite repart de cette valeur, sans consommation négative.
import { clesIndex } from "./compteurs-data.js";

const JOUR = 86400000;
const num = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
export const estRefuse = (r) => r?.decision?.statut === "refuse";
export const multiElec = (c) => c?.type === "elec" && clesIndex(c).length > 1;
export const valeurIndex = (r, k) => (r.illisibles?.[k] ? null : num(r.valeurs?.[k]));
// Total d'un relevé : somme des index saisis (case vide = 0) ; null si un index est illisible ou si rien n'est saisi.
export function totalReleve(c, r) {
  let t = 0, n = 0;
  for (const k of clesIndex(c)) { if (r.illisibles?.[k]) return null; const v = num(r.valeurs?.[k]); if (v !== null) { t += v; n++; } }
  return n ? t : null;
}

// Plus longue suite de valeurs qui ne recule pas → indices gardés. finForcee : la suite se termine
// sur le dernier point (le relevé le plus récent fait foi).
function plusLongueSuite(vals, finForcee = false, temps = null) {
  const n = vals.length, garde = new Set(); if (!n) return garde;
  // À longueur égale, on garde la suite la plus régulière : celle dont le rythme est le plus proche
  // du rythme habituel du compteur (un relevé faux crée un bond ou un trou).
  const rythmes = [];
  if (temps) for (let i = 1; i < n; i++) { const dt = temps[i] - temps[i - 1], dv = vals[i] - vals[i - 1]; if (dt > 0 && dv >= 0) rythmes.push(dv / dt); }
  const med = rythmes.length ? [...rythmes].sort((a, b) => a - b)[rythmes.length >> 1] : null;
  const ecart = (j, i) => (temps && med !== null && temps[i] > temps[j] ? Math.abs((vals[i] - vals[j]) / (temps[i] - temps[j]) - med) : 0);
  const L = new Array(n).fill(1), prec = new Array(n).fill(-1);
  for (let i = 1; i < n; i++) for (let j = 0; j < i; j++) {
    if (vals[j] > vals[i]) continue;
    if (L[j] + 1 > L[i] || (L[j] + 1 === L[i] && prec[i] >= 0 && ecart(j, i) < ecart(prec[i], i))) { L[i] = L[j] + 1; prec[i] = j; }
  }
  let fin = n - 1;
  if (!finForcee) { fin = 0; for (let i = 1; i < n; i++) if (L[i] >= L[fin]) fin = i; }
  for (let i = fin; i >= 0; i = prec[i]) garde.add(i);
  return garde;
}
// Relevé ACCEPTÉ qui recule (compteur remplacé) : la suite continue à partir de lui.
function avecRemplacements(pts) {
  let decal = 0, prec = null;
  return pts.map(p => {
    let v = p.v + decal;
    if (p.r.decision?.statut === "accepte" && prec !== null && v < prec) { decal += prec - v; v = prec; }
    prec = v; return { ...p, v };
  });
}
// Le relevé le plus récent fait foi s'il date de la tournée en cours (moins de 45 jours) :
// les relevés de ce mois sont justes, ce sont les anciens qui sont corrigés vers lui.
const ancre = (pts) => pts.length > 1 && pts[pts.length - 1].t >= Date.now() - 45 * JOUR;
// Faute de frappe sur UN chiffre (chiffre changé, oublié, en trop, deux chiffres inversés) qui donne une
// valeur entre le relevé fiable d'avant et celui d'après → la plus proche de la valeur attendue.
export function fauteDeFrappe(e, lo, hi, cible) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return null;
  const s = String(Math.round(e)), c = new Set();
  for (let i = 0; i < s.length; i++) {
    for (let d = 0; d <= 9; d++) c.add(s.slice(0, i) + d + s.slice(i + 1));
    c.add(s.slice(0, i) + s.slice(i + 1));
    if (i < s.length - 1) c.add(s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2));
  }
  for (let i = 0; i <= s.length; i++) for (let d = 0; d <= 9; d++) c.add(s.slice(0, i) + d + s.slice(i));
  let best = null;
  for (const x of c) {
    if (!x || (x.length > 1 && x[0] === "0")) continue;
    const v = Number(x); if (v === Math.round(e) || v < lo || v > hi) continue;
    if (best === null || Math.abs(v - cible) < Math.abs(best - cible)) best = v;
  }
  // Retenue seulement si elle tombe près de la valeur attendue (sinon ce n'est qu'une coïncidence).
  return best !== null && Math.abs(best - cible) <= Math.max(2, 0.25 * (hi - lo)) ? best : null;
}
const mediane = (l) => { if (!l.length) return null; const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Séries cohérentes pour calculer les consommations : [[ms, valeur], …] par index (un seul « total »
// pour l'électricité multi-index). rel = relevés du compteur (n'importe quel ordre).
export function seriesCoherentes(c, rel) {
  const l = rel.filter(r => r.createdAt && !estRefuse(r)).sort((a, b) => a.createdAt - b.createdAt);
  const lecteurs = multiElec(c) ? [(r) => totalReleve(c, r)] : clesIndex(c).map(k => (r) => valeurIndex(r, k));
  let ecartes = 0;
  const series = lecteurs.map(f => {
    const pts = avecRemplacements(l.map(r => ({ t: r.createdAt, v: f(r), r })).filter(p => p.v !== null));
    const garde = plusLongueSuite(pts.map(p => p.v), ancre(pts), pts.map(p => p.t));
    ecartes += pts.length - garde.size;
    return pts.filter((_, i) => garde.has(i)).map(p => [p.t, p.v]);
  }).filter(s => s.length >= 2);
  return { series, ecartes };
}

// ---------- Relevés à valider ----------
// Renvoie les relevés douteux d'un compteur, chacun avec un INDEX CORRECTEUR proposé :
//  { r, type: "enedis" | "incoherent" | "pic" | "signale", total, totalPropose, propose: { cle: "valeur" } | null, facteur? }
export function analyserCompteur(c, rel) {
  const cles = clesIndex(c), mElec = multiElec(c);
  const l = rel.filter(r => r.createdAt && !estRefuse(r)).sort((a, b) => a.createdAt - b.createdAt);
  const lire = mElec ? (r) => totalReleve(c, r) : (r) => valeurIndex(r, cles[0]);
  const pts = avecRemplacements(l.map(r => ({ t: r.createdAt, v: lire(r), r })).filter(p => p.v !== null));
  const out = [];
  if (pts.length < 2) return out;
  // Index correcteur toujours en nombre entier (jamais de virgule), comme sur l'afficheur du compteur.
  const arr = (x) => Math.round(x);
  const garde = plusLongueSuite(pts.map(p => p.v), ancre(pts), pts.map(p => p.t));
  let bons = pts.filter((_, i) => garde.has(i));
  const taux = [];
  for (let i = 1; i < bons.length; i++) { const dt = bons[i].t - bons[i - 1].t; if (dt > 2 * JOUR) taux.push((bons[i].v - bons[i - 1].v) / dt); }
  const med = mediane(taux);
  // Total attendu à la date t, sans tenir compte du relevé « sans » : entre le relevé fiable d'avant et
  // celui d'après ; sinon au rythme habituel du compteur.
  const attendu = (t, sans) => {
    const ref = bons.filter(p => p.r !== sans);
    const a = [...ref].reverse().find(p => p.t < t), b = ref.find(p => p.t > t);
    if (a && b) return a.v + (b.v - a.v) * (t - a.t) / (b.t - a.t);
    if (a && med !== null) return a.v + med * (t - a.t);
    if (b && med !== null) return Math.max(0, b.v - med * (b.t - t));
    return null;
  };
  const deja = new Set();
  pts.forEach((p, i) => { if (!garde.has(i) && !p.r.decision) { out.push({ r: p.r, type: "incoherent", total: p.v, totalPropose: attendu(p.t, p.r) }); deja.add(p.r); } });
  // Valeur hors tendance (trop haute ou trop basse) sans reculer : comparée à la droite entre ses
  // deux voisins fiables ; on écarte la pire, puis on recommence (plusieurs relevés faux d'affilée).
  // Le dernier relevé (référence) n'est jamais remis en cause ici.
  const horsTendance = [];
  for (let tour = 0; tour < 24; tour++) {
    let pire = null, max = 0;
    for (let i = 1; i < bons.length - 1; i++) {
      const a = bons[i - 1], p = bons[i], b = bons[i + 1], D = b.v - a.v;
      if (p.r.decision || deja.has(p.r) || !(D > 0) || p.t - a.t < 10 * JOUR || b.t - p.t < 10 * JOUR) continue;
      const e = a.v + D * (p.t - a.t) / (b.t - a.t), ec = Math.abs(p.v - e) / D;
      if (ec > 0.35 && ec > max) { max = ec; pire = { i, e }; }
    }
    if (!pire) break;
    const p = bons[pire.i];
    horsTendance.push({ r: p.r, type: p.v > pire.e ? "pic" : "creux", total: p.v }); deja.add(p.r);
    bons = bons.filter((_, k) => k !== pire.i);
  }
  horsTendance.forEach(o => { o.totalPropose = attendu(o.r.createdAt, o.r); out.push(o); });
  // Électricité multi-index : total cohérent mais répartition qui ne suit pas → index Enedis.
  let bonsIdx = bons;
  const iv = (r, k) => valeurIndex(r, k) ?? 0;
  if (mElec) {
    const ok = new Set(bons.map((_, i) => i));
    cles.forEach(k => { const g = plusLongueSuite(bons.map(p => iv(p.r, k)), true, bons.map(p => p.t)); bons.forEach((_, i) => { if (!g.has(i)) ok.delete(i); }); });
    bonsIdx = bons.filter((_, i) => ok.has(i) && !deja.has(bons[i].r));
    bons.forEach((p, i) => { if (!ok.has(i) && !p.r.decision && !deja.has(p.r)) { out.push({ r: p.r, type: "enedis", total: p.v, totalPropose: p.v }); deja.add(p.r); } });
  }
  // (Un relevé validé malgré l'avertissement mais cohérent avec les autres n'est pas listé : rien à corriger.)

  // Index correcteur, index par index.
  const estimeDepuisSuivant = new Set();
  const repartir = (t, T, sans, garderJustes = false, o = {}) => {
    if (T === null || T === undefined) return null;
    const ref = (mElec ? bonsIdx : bons).filter(p => p.r !== sans);
    const A = [...ref].reverse().find(p => p.t < t), B = ref.find(p => p.t > t);
    o.avant = A?.r || null; o.apres = B?.r || null; o.frappes = [];
    if (!mElec) {
      const e = valeurIndex(sans, cles[0]), f = e !== null && A && B ? fauteDeFrappe(e, A.v, B.v, T) : null;
      if (f !== null) { o.frappes.push({ k: cles[0], de: e, vers: f }); return { [cles[0]]: String(f) }; }
      return { [cles[0]]: String(arr(T)) };
    }
    const parts = (x, y) => (y.v > x.v ? cles.map(k => (iv(y.r, k) - iv(x.r, k)) / (y.v - x.v)) : null);
    const partsDe = (x) => cles.map(k => (x.v ? iv(x.r, k) / x.v : 1 / cles.length));
    let base, p = null, vals;
    if (A && B) { base = A; p = parts(A, B); }
    if (!p && A) { base = A; const A0 = [...ref].reverse().find(q => q.t < A.t); p = A0 ? parts(A0, A) : null; p ||= partsDe(A); }
    if (p) vals = cles.map((k, j) => iv(base.r, k) + (T - base.v) * p[j]);
    else if (B && B.v > 0) {
      // Premier relevé du compteur (rien de fiable avant) : on remonte depuis le relevé suivant en
      // gardant la proportion de chaque index — jamais négatif, jamais au-dessus du relevé suivant.
      base = B; p = partsDe(B); vals = cles.map(k => iv(B.r, k) * T / B.v); estimeDepuisSuivant.add(sans);
    } else return null;
    // Bornes : chaque index entre le relevé fiable d'avant et celui d'après (et jamais négatif).
    const lo = cles.map(k => (A ? iv(A.r, k) : 0)), hi = cles.map(k => (B ? iv(B.r, k) : Infinity));
    vals = vals.map((v, j) => arr(Math.min(hi[j], Math.max(lo[j], v))));
    // Le total reste exactement celui voulu : l'écart d'arrondi va aux index qui ont de la marge.
    let ecart = arr(T - vals.reduce((a, b) => a + b, 0));
    const ordre = cles.map((_, j) => j).sort((a, b) => p[b] - p[a]);
    for (const j of ordre) { if (!ecart) break; const marge = ecart > 0 ? hi[j] - vals[j] : vals[j] - lo[j]; const m = Math.sign(ecart) * Math.min(Math.abs(ecart), marge); vals[j] = arr(vals[j] + m); ecart = arr(ecart - m); }
    // Index déjà justes (entre le relevé fiable d'avant et celui d'après) : gardés tels quels.
    if (garderJustes && A && B) cles.forEach((k, j) => {
      const e = valeurIndex(sans, k); if (e === null) return;
      if (e >= iv(A.r, k) && e <= iv(B.r, k) && (e > 0 || !iv(B.r, k))) { vals[j] = e; return; }
      const f = fauteDeFrappe(e, iv(A.r, k), iv(B.r, k), vals[j]); // un chiffre de travers ?
      if (f !== null) { vals[j] = f; o.frappes.push({ k, de: e, vers: f }); }
    });
    const res = {};
    cles.forEach((k, j) => { res[k] = (valeurIndex(base.r, k) === null && !p[j] && !vals[j]) ? "" : String(vals[j]); });
    return res;
  };
  out.forEach(o => {
    o.propose = repartir(o.r.createdAt, o.totalPropose, o.r, o.type !== "enedis", o);
    if (estimeDepuisSuivant.has(o.r)) o.premier = true;
    // « Index Enedis » seulement si la correction garde vraiment le total ; sinon c'est une erreur de saisie.
    if (o.type === "enedis" && o.propose && Math.round(cles.reduce((t, k) => t + (Number(o.propose[k]) || 0), 0)) !== Math.round(o.total)) o.type = "incoherent";
  });
  return out.sort((a, b) => a.r.createdAt - b.r.createdAt);
}

export function analyserTout(compteurs, releves) {
  const parC = new Map();
  releves.forEach(r => { if (r.compteurId) (parC.get(r.compteurId) || parC.set(r.compteurId, []).get(r.compteurId)).push(r); });
  return compteurs.filter(c => !c.supprimeLe).map(c => ({ c, douteux: analyserCompteur(c, parC.get(c.id) || []) })).filter(x => x.douteux.length);
}
