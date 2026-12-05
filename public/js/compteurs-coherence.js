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
function plusLongueSuite(vals, finForcee = false) {
  const n = vals.length, garde = new Set(); if (!n) return garde;
  const L = new Array(n).fill(1), prec = new Array(n).fill(-1);
  for (let i = 1; i < n; i++) for (let j = 0; j < i; j++) if (vals[j] <= vals[i] && L[j] + 1 > L[i]) { L[i] = L[j] + 1; prec[i] = j; }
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
const mediane = (l) => { if (!l.length) return null; const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Séries cohérentes pour calculer les consommations : [[ms, valeur], …] par index (un seul « total »
// pour l'électricité multi-index). rel = relevés du compteur (n'importe quel ordre).
export function seriesCoherentes(c, rel) {
  const l = rel.filter(r => r.createdAt && !estRefuse(r)).sort((a, b) => a.createdAt - b.createdAt);
  const lecteurs = multiElec(c) ? [(r) => totalReleve(c, r)] : clesIndex(c).map(k => (r) => valeurIndex(r, k));
  let ecartes = 0;
  const series = lecteurs.map(f => {
    const pts = avecRemplacements(l.map(r => ({ t: r.createdAt, v: f(r), r })).filter(p => p.v !== null));
    const garde = plusLongueSuite(pts.map(p => p.v));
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
  const decimales = pts.every(p => cles.every(k => { const v = valeurIndex(p.r, k); return v === null || Number.isInteger(v); })) ? 0 : 2;
  const arr = (x) => decimales ? Math.round(x * 100) / 100 : Math.round(x);
  const garde = plusLongueSuite(pts.map(p => p.v));
  const bons = pts.filter((_, i) => garde.has(i));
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
  // Chiffre trop haut mais qui ne recule pas (les relevés suivants l'ont dépassé) : pic puis presque rien.
  if (med > 0 && taux.length >= 3) {
    for (let i = 1; i < bons.length; i++) {
      const p = bons[i]; if (p.r.decision || deja.has(p.r)) continue;
      const avant = (p.v - bons[i - 1].v) / Math.max(1, p.t - bons[i - 1].t);
      const apres = bons[i + 1] ? (bons[i + 1].v - p.v) / Math.max(1, bons[i + 1].t - p.t) : null;
      if (avant > 3 * med && (apres === null || apres < 0.4 * med) && (p.v - bons[i - 1].v) - med * (p.t - bons[i - 1].t) > 5) {
        out.push({ r: p.r, type: "pic", total: p.v, totalPropose: attendu(p.t, p.r), facteur: Math.round(avant / med) }); deja.add(p.r);
      }
    }
  }
  // Électricité multi-index : total cohérent mais répartition qui ne suit pas → index Enedis.
  let bonsIdx = bons;
  const iv = (r, k) => valeurIndex(r, k) ?? 0;
  if (mElec) {
    const ok = new Set(bons.map((_, i) => i));
    cles.forEach(k => { const g = plusLongueSuite(bons.map(p => iv(p.r, k)), true); bons.forEach((_, i) => { if (!g.has(i)) ok.delete(i); }); });
    bonsIdx = bons.filter((_, i) => ok.has(i) && !deja.has(bons[i].r));
    bons.forEach((p, i) => { if (!ok.has(i) && !p.r.decision && !deja.has(p.r)) { out.push({ r: p.r, type: "enedis", total: p.v, totalPropose: p.v }); deja.add(p.r); } });
  }
  // Relevé validé malgré l'avertissement, sans incohérence trouvée : à confirmer.
  l.forEach(r => { if (r.anomalie?.length && !r.decision && !deja.has(r) && !r.corrige) out.push({ r, type: "signale", total: lire(r), totalPropose: null }); });

  // Index correcteur, index par index.
  const repartir = (t, T, sans) => {
    if (T === null || T === undefined) return null;
    if (!mElec) return { [cles[0]]: String(arr(T)) };
    const ref = bonsIdx.filter(p => p.r !== sans);
    const A = [...ref].reverse().find(p => p.t < t), B = ref.find(p => p.t > t);
    const parts = (x, y) => (y.v > x.v ? cles.map(k => (iv(y.r, k) - iv(x.r, k)) / (y.v - x.v)) : null);
    const partsDe = (x) => cles.map(k => (x.v ? iv(x.r, k) / x.v : 1 / cles.length));
    let base, p = null;
    if (A && B) { base = A; p = parts(A, B); }
    if (!p && A) { base = A; const A0 = [...ref].reverse().find(q => q.t < A.t); p = A0 ? parts(A0, A) : null; p ||= partsDe(A); }
    if (!p && B) { base = B; const B1 = ref.find(q => q.t > B.t); p = B1 ? parts(B, B1) : null; p ||= partsDe(B); }
    if (!p) return null;
    const d = T - base.v;
    const vals = cles.map((k, j) => Math.max(iv(base.r, k), arr(iv(base.r, k) + d * p[j])));
    const ecart = arr(T) - vals.reduce((a, b) => a + b, 0); // le total reste exactement celui voulu
    if (ecart) { let jm = 0; vals.forEach((v, j) => { if (p[j] > p[jm]) jm = j; }); vals[jm] = arr(vals[jm] + ecart); }
    const res = {};
    cles.forEach((k, j) => { res[k] = (valeurIndex(base.r, k) === null && !p[j] && !vals[j]) ? "" : String(vals[j]); });
    return res;
  };
  out.forEach(o => { o.propose = o.type === "signale" ? null : repartir(o.r.createdAt, o.totalPropose, o.r); });
  return out.sort((a, b) => a.r.createdAt - b.r.createdAt);
}

export function analyserTout(compteurs, releves) {
  const parC = new Map();
  releves.forEach(r => { if (r.compteurId) (parC.get(r.compteurId) || parC.set(r.compteurId, []).get(r.compteurId)).push(r); });
  return compteurs.filter(c => !c.supprimeLe).map(c => ({ c, douteux: analyserCompteur(c, parC.get(c.id) || []) })).filter(x => x.douteux.length);
}
