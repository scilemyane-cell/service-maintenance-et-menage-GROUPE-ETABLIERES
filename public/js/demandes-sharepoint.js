// demandes-sharepoint.js — Échange avec le fichier Excel des demandeurs
// (SG_Suivi_Demandes_GroupeEtablieres.xlsx) via le site SharePoint appsmm,
// grâce à deux flux Power Automate (le fichier original est sur un autre
// site, où l'appli n'a pas de droits) :
//
//  1) ORIGINAL → appsmm : un flux copie le fichier original dans
//     appsmm/Demandes/ à chaque modification. L'appli lit cette copie :
//     nouvelles demandes ajoutées, et demandes non encore traitées dans
//     l'appli mises à jour depuis le fichier.
//  2) appli → ORIGINAL : l'appli dépose appsmm/Demandes/
//     mises-a-jour-demandes.json (demandes modifiées dans l'appli) ; un
//     second flux reporte ces lignes dans le fichier original (par N°).
import { getGraphToken, getGraphTokenSilentOnly } from "./graph-auth.js";
import { uploadToDrive, telechargerFichierDrive, remplacerPetitFichier } from "./sharepoint-storage.js";
import { db } from "./firebase-init.js";
import { doc, getDoc, getDocs, query, where, setDoc, collection, writeBatch, serverTimestamp } from "./firestore-compte.js";

const DOSSIER = "Demandes";
const COPIE = "SG_Suivi_Demandes_GroupeEtablieres.xlsx";
const FICHIER_MAJ = "mises-a-jour-demandes.json";
// Colonne « ID appli » (tout à droite du tableau Excel) : identifiant interne
// et définitif de la demande dans l'appli. Écrit par le flux Power Automate
// n° 3 (fichier tatouage-demandes.json). Quand une ligne le porte, c'est LUI
// qui fait le lien appli ↔ fichier : le N° SG peut alors changer sans rien casser.
export const ENTETE_ID = "ID appli";
const FICHIER_TATOUAGE = "tatouage-demandes.json";
export const MAX_TATOUAGE = 300; // lignes par passage du flux (quota d'actions)
const indexColonneId = (entete) => (entete || []).findIndex(h => sa(h).replace(/[^a-z]/g, "") === "idappli");
// Accusé de traitement écrit par le flux Power Automate n° 2 à la fin de son
// passage (copie du fichier traité) : on n'envoie ensuite que ce qui a changé
// depuis → quelques lignes au lieu de centaines (quota d'actions du flux).
const FICHIER_TRAITE = "mises-a-jour-traitees.json";
const REF_SYNCHRO = doc(db, "config", "demandes-synchro");
// Empreinte de chaque ligne du fichier au dernier import : la synchro auto
// ne relit dans Firestore que les demandes dont la ligne a changé (quota).
const REF_EMPREINTES = doc(db, "config", "demandes-empreintes");
function hashCourt(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

// Tickets Camileia (version de test) : jamais concernés par la synchro Excel.
const horsCamileia = (l) => (Array.isArray(l) ? l.filter(d => d?.source !== "camileia") : l);
const sa = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const txt = (v) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
const MOIS = { janv: 1, fevr: 2, mars: 3, avr: 4, mai: 5, juin: 6, juil: 7, aout: 8, sept: 9, oct: 10, nov: 11, dec: 12 };
const iso = (y, m, d) => { const dt = new Date(Date.UTC(y, m - 1, d)); return isNaN(dt) || dt.getUTCMonth() !== m - 1 || y < 2020 || y > new Date().getFullYear() + 1 ? "" : dt.toISOString().slice(0, 10); };

// Dates du fichier : vraies dates Excel, "18082026", "210926", "21/09/2026", "MARDI 4 AOUT"…
// Année tapée de travers (« 52026 », « 20026 », « 206 ») : on ne l'invente pas,
// la date est laissée vide plutôt que de fausser l'ancienneté et les stats.
const anneeOk = (d) => { const y = +String(d).slice(0, 4), a = new Date().getFullYear(); return y >= 2020 && y <= a + 1 ? d : ""; };
function versIso(v, anneeRef) { const r = versIsoBrut(v, anneeRef); return r ? anneeOk(r) : r; }
function versIsoBrut(v, anneeRef) {
  if (v == null || v === "") return "";
  if (v instanceof Date) return iso(v.getFullYear(), v.getMonth() + 1, v.getDate());
  if (typeof v === "number") {
    if (v > 20000 && v < 80000) { const d = new Date(Math.round((v - 25569) * 86400000)); return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
    const s = String(Math.trunc(v));
    if (s.length === 7 || s.length === 8) { const p = s.padStart(8, "0"); return iso(+p.slice(4), +p.slice(2, 4), +p.slice(0, 2)); }
    if (s.length === 6) return iso(2000 + +s.slice(4), +s.slice(2, 4), +s.slice(0, 2));
    return "";
  }
  const t = sa(v);
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return iso(+m[1], +m[2], +m[3]);
  m = t.match(/(\d{1,2})[/.\-*](\d{1,2})[/.\-*]?(\d{2,})/); if (m) { if (m[3].length !== 2 && m[3].length !== 4) return ""; let y = +m[3]; if (y < 100) y += 2000; return iso(y, +m[2], +m[1]); }
  if (/^\d{6,8}$/.test(t)) return versIsoBrut(+t, anneeRef);
  m = t.match(/(\d{1,2})\D.*?(janv|fevr|mars|avr|mai|juin|juil|aout|sept|oct|nov|dec)/);
  if (m) return iso(anneeRef || new Date().getFullYear(), MOIS[m[2]], +m[1]);
  return "";
}
function statut(v) {
  const t = sa(v); if (!t) return "Non renseigné";
  if (t.startsWith("realis")) return "Réalisé";
  if (t.startsWith("annul")) return "Annulé";
  if (t.startsWith("arbitrage")) return "Arbitrage budgétaire"; // demande mise en pause
  if ((t.startsWith("attente") || t.startsWith("en attente")) && t.includes("date")) return "En attente de date d'intervention";
  return { "pris en compte": "Pris en compte", "demande de devis": "Demande de devis", "planifie": "Planifié", "intervenant sollicite": "Intervenant sollicité", "commande en cours": "Commande en cours", "autre": "Autre" }[t] || txt(v);
}
// Saisie libre dans l'Excel (menu déroulant perdu) : « urgent », « URGENT »,
// « Urgent ! », « très urgent », « urgente », « URGENCE », espaces… → on
// reconnaît le mot plutôt qu'exiger l'orthographe exacte.
const urgence = (v) => {
  const t = sa(v).replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return "Non renseignée";
  if (/\b(pas|non) urgen/.test(t)) return "Normal";
  if (/critique/.test(t)) return "Critique";
  if (/urgen/.test(t)) return "Urgent";
  if (/planif/.test(t)) return "À planifier";
  if (/normal/.test(t)) return "Normal";
  return "Non renseignée";
};
const association = (v) => { const t = sa(v); return t === "ecole" || t === "lycee" ? "École" : t === "agropolis" ? "Agropolis" : t === "armonia" ? "Armonia" : "Autres"; };
const ALIAS = { ronald: "Ronald", rnld: "Ronald", ecoleau: "Écol'eau", saisonnier: "Saisonnier", arnaudelec: "Arnaud Élec", vendeehabitat: "Vendée Habitat", vendeehabita: "Vendée Habitat",
  mickaelfouet: "Mickaël Fouet", mfouet: "Mickaël Fouet", yann: "Yann", bamenuiserie: "BA Menuiserie", fsb: "FSB", richards: "Richards", lionel: "Lionel", kevin: "Kevin",
  anthonytony: "Anthony / Tony", tonyouanthony: "Anthony / Tony", tke: "TKE", tkeharmonie: "TKE", sm: "SM", atemis: "Atemis", net: "Net 85", suny: "Suny", wendy: "Wendy",
  shubb: "Shubb", aba: "ABA", entgautier: "Ent. Gautier", servicemaintenance: "Service maintenance", mmegandon: "Mme Gandon" };
const contact = (v) => { const t = txt(v); return ALIAS[sa(t).replace(/[^a-z]/g, "")] || t; };

// Demande saisie sans N° : identifiant stable tiré de la date et du début du descriptif.
export const numeroSansNumero = (dateIso, descr) => `SN-${dateIso || "sansdate"}-${sa(descr).replace(/[^a-z0-9]/g, "").slice(0, 12)}`;

// Classeur SheetJS → demandes (même forme que l'import initial).
export async function demandesDepuisClasseur(wb, XLSX) {
  const nomFeuille = wb.SheetNames.find(n => sa(n).includes("suivi des demandes")) || wb.SheetNames[0];
  const lignes = XLSX.utils.sheet_to_json(wb.Sheets[nomFeuille], { header: 1, raw: true, defval: null });
  const iEntete = lignes.findIndex(r => /^n.{0,2}demande/.test(sa(r?.[0])));
  if (iEntete < 0) throw new Error("En-tête « N° demande » introuvable dans la copie du fichier.");
  const iId = indexColonneId(lignes[iEntete]);
  const feuilleListes = wb.Sheets[wb.SheetNames.find(n => sa(n) === "listes")];
  const typesRef = feuilleListes ? XLSX.utils.sheet_to_json(feuilleListes, { header: 1, defval: null }).slice(1).map(r => r[5]).filter(Boolean) : [];
  const typeNorm = (v) => { const t = sa(v); if (!t) return ""; return typesRef.find(x => sa(x) === t || sa(x).startsWith(t)) || txt(v); };
  const out = [];
  for (const r of lignes.slice(iEntete + 1)) {
    if (!r || !(r[0] || r[6])) continue;
    // Ligne vide portant seulement un N° (N° pré-rempli dans l'Excel) : ni
    // descriptif, ni site réel, ni date → ignorée (évite les « Non renseigné »).
    if (!txt(r[6]) && (!txt(r[3]) || sa(r[3]) === "non renseigne") && !txt(r[1])) continue;
    const dDem = versIso(r[1]);
    const annee = dDem ? +dDem.slice(0, 4) : undefined;
    const intervenantCat = txt(r[10]), cont = contact(r[11]);
    out.push({
      numero: txt(r[0]) || numeroSansNumero(dDem, r[6]),
      dateDemande: dDem, association: association(r[2]), site: txt(r[3]) || "Non renseigné",
      type: typeNorm(r[5]), descriptif: txt(r[6]), urgence: urgence(r[8]), statut: statut(r[13]),
      intervenant: cont, categorieIntervenant: intervenantCat, contact: cont,
      local: txt(r[7]), demandeur: txt(r[4]), logementOccupe: txt(r[9]),
      dateIntervention: versIso(r[12], annee), dateStatut: versIso(r[14], annee), commentaireTech: txt(r[15]),
      idAppli: iId >= 0 ? txt(r[iId]) : "",
    });
  }
  out.colonneId = iId >= 0;
  return out;
}

// Champs saisis par les demandeurs : toujours repris du fichier.
const CHAMPS_DEMANDEUR = ["dateDemande", "site", "association", "type", "descriptif", "urgence", "local", "demandeur", "logementOccupe"];
// Champs de traitement : repris du fichier seulement si la demande n'a pas
// encore été touchée dans l'appli (sinon c'est l'appli qui fait foi).
const CHAMPS_TRAITEMENT = ["statut", "intervenant", "contact", "categorieIntervenant", "dateIntervention", "dateStatut", "commentaireTech"];

// Lignes « nouvelles » dont la demande existe déjà dans l'appli (même site +
// début du descriptif + même local quand il est renseigné des deux côtés).
export function sansJumeaux(nouvelles, demandesApp) {
  const emp = (x) => sa(x.descriptif).replace(/[^a-z0-9]/g, "").slice(0, 25);
  const loc = (x) => sa(x.local).replace(/\s+/g, "");
  const idx = new Map();
  (demandesApp || []).forEach(d => { const e = emp(d); if (!e) return; const k = `${sa(d.site)}|${e}`; idx.set(k, [...(idx.get(k) || []), d]); });
  const gardees = [], ecartees = [];
  (nouvelles || []).forEach(f => {
    // Une demande identique CLOSE avant la date de cette ligne = vraie nouvelle demande (ça recasse) : on la garde.
    const close = (d) => /^(realis|annul)/.test(sa(d.statut));
    const fin = (d) => String(d.dateValidation || d.dateStatut || d.dateIntervention || "");
    const e = emp(f); const c = e ? (idx.get(`${sa(f.site)}|${e}`) || []).filter(d => !(loc(d) && loc(f) && loc(d) !== loc(f))
      && !(close(d) && f.dateDemande && fin(d) && String(f.dateDemande) > fin(d))) : [];
    (c.length ? ecartees : gardees).push(f);
  });
  return { gardees, ecartees };
}

// Lignes portant un « ID appli » : la demande correspondante prend le N° de
// la ligne (N° renuméroté dans l'Excel → suivi, pas un décalage). Renvoie une
// copie des demandes alignée + les renumérotations à enregistrer. Fonction pure.
export function appliquerIdsFichier(fichier, demandesApp) {
  const parId = new Map((demandesApp || []).map(d => [d.id, d]));
  const renum = new Map();
  (fichier || []).forEach(f => {
    const d = f.idAppli && parId.get(f.idAppli);
    if (d && f.numero && d.numero !== f.numero && !String(f.numero).startsWith("SN-")) renum.set(d.id, f.numero);
  });
  const app = renum.size ? (demandesApp || []).map(d => (renum.has(d.id) ? { ...d, numero: renum.get(d.id) } : d)) : (demandesApp || []);
  return { app, renum };
}

// Rapprochement lignes du fichier ↔ demandes de l'appli (fonction pure, testable).
export function rapprocherLignes(fichier, demandesApp) {
  const parNumero = new Map((demandesApp || []).map(d => [d.numero, d]));
  const vus = {}; fichier.forEach(f => { vus[f.numero] = (vus[f.numero] || 0) + 1; });
  const appVus = {}; (demandesApp || []).forEach(d => { appVus[d.numero] = (appVus[d.numero] || 0) + 1; });
  const nouvelles = [], majs = [];
  // N° en double (le même N° utilisé pour deux demandes différentes dans le
  // fichier) : on rapproche alors par N° + début du descriptif, sinon par
  // N° + date de demande.
  const empreinte = (x) => sa(x.descriptif).replace(/[^a-z0-9]/g, "").slice(0, 25);
  const parCle = new Map(), parNumDate = new Map();
  (demandesApp || []).forEach(d => { const c = `${d.numero}|${empreinte(d)}`; parCle.set(c, [...(parCle.get(c) || []), d]); const k = `${d.numero}|${d.dateDemande || ""}`; parNumDate.set(k, parNumDate.has(k) ? null : d); });
  // Une demande « travaillée » dans l'appli (commentaire, action, statut…) :
  // son descriptif ne doit JAMAIS être remplacé par celui d'une autre ligne
  // du fichier — sinon le suivi (commentaire, action) se retrouve sous une
  // autre intervention.
  const travaillee = (a) => !!(a.dateMaj || a.actionPour || a.actionFil?.length || a.commentaireTechPar || a.declarePar);
  // Ligne dont la demande existe DÉJÀ dans l'appli (même N°, même descriptif, ex. site écrit
  // autrement dans l'Excel) : jamais recréée. Avant, elle passait pour « nouvelle » et la synchro
  // se suspendait (« N° déjà pris par » la même demande — vu le 03/12 sur SG-1508 à SG-1511).
  const dejaDansApp = (f) => !!empreinte(f) && (demandesApp || []).some(d => d.numero === f.numero && empreinte(d) && descriptifProche(d.descriptif, f.descriptif));
  const ajouterNouvelle = (f) => { if (!dejaDansApp(f)) nouvelles.push(f); };
  const dejaPris = new Set();
  // Passe 1 : correspondances exactes (N° + début du descriptif) d'abord,
  // pour qu'une autre ligne au même N° ne « vole » pas la demande.
  const cibleDe = new Map();
  fichier.forEach(f => {
    const ambigu = vus[f.numero] > 1 || appVus[f.numero] > 1;
    if (!ambigu) return;
    const exactes = (parCle.get(`${f.numero}|${empreinte(f)}`) || []).filter(a => !dejaPris.has(a.id));
    if (exactes.length) { exactes.forEach(a => dejaPris.add(a.id)); cibleDe.set(f, exactes); }
  });
  for (const f of fichier) {
    const ambigu = vus[f.numero] > 1 || appVus[f.numero] > 1;
    let cibles = cibleDe.get(f);
    if (!cibles) {
      if (!ambigu) cibles = parNumero.get(f.numero) ? [parNumero.get(f.numero)] : [];
      else { const parDate = parNumDate.get(`${f.numero}|${f.dateDemande || ""}`); cibles = parDate && !dejaPris.has(parDate.id) ? [parDate] : []; }
      // Descriptif différent d'une demande déjà travaillée : c'est une AUTRE
      // demande (N° réutilisé / en double dans le fichier) → on la crée à part.
      if (cibles.length === 1 && travaillee(cibles[0]) && empreinte(cibles[0]) && empreinte(f) && empreinte(cibles[0]) !== empreinte(f)) {
        if (!(demandesApp || []).some(d => d.numero === f.numero && empreinte(d) === empreinte(f))) ajouterNouvelle(f);
        continue;
      }
      cibles.forEach(a => dejaPris.add(a.id));
    }
    if (!cibles.length) {
      // N° en double sans correspondance sûre : si une demande de l'appli a le même N° et la même date, on ne crée rien (prudence).
      if (ambigu && (demandesApp || []).some(d => d.numero === f.numero && (d.dateDemande || "") === (f.dateDemande || "") && empreinte(d) === empreinte(f))) continue;
      ajouterNouvelle(f); continue;
    }
    for (const a of cibles) {
      const diff = {};
      if (a.supprimeeLe) continue; // supprimée par un superviseur : l'Excel ne la modifie ni ne la recrée
      if (a.creeDansApp) { if (!a.vuDansFichier) majs.push([a.id, { vuDansFichier: true }]); continue; } // créée dans l'appli : l'appli fait foi
      // Même N° mais AUTRE SITE (ou ligne Excel sans descriptif face à une
      // demande qui en a un) : ce n'est pas la même demande — N° réutilisé ou
      // ligne écrasée dans l'Excel. On ne remplace JAMAIS l'existante : la
      // ligne du fichier est créée à part (vu sur SG-958 : Trois Portes
      // remplacée par une ligne « RS - Le Cap » vide).
      const autreSite = !a.siteCorrige && sa(f.site || "").replace(/[^a-z0-9]/g, "") && sa(a.site || "").replace(/[^a-z0-9]/g, "") && sa(f.site).replace(/[^a-z0-9]/g, "") !== sa(a.site).replace(/[^a-z0-9]/g, "");
      const videContrePlein = !empreinte(f) && !!empreinte(a);
      if (autreSite || videContrePlein) {
        if (!(demandesApp || []).some(d => d.id !== a.id && d.numero === f.numero && sa(d.site || "") === sa(f.site || "") && empreinte(d) === empreinte(f))) ajouterNouvelle(f);
        continue;
      }
      const champs = a.dateMaj ? CHAMPS_DEMANDEUR : [...CHAMPS_DEMANDEUR, ...CHAMPS_TRAITEMENT];
      champs.forEach(k => { if ((f[k] || "") !== (a[k] || "")) diff[k] = f[k] || ""; });
      if (a.siteCorrige) { delete diff.site; delete diff.association; } // site corrigé dans l'appli : il fait foi
      // Jamais vider un champ de la demande avec une case vide du fichier.
      ["descriptif", "local", "demandeur", "site"].forEach(k => { if (k in diff && !String(diff[k]).trim() && String(a[k] || "").trim()) delete diff[k]; });
      // Le descriptif / le lieu changent : on garde l'ancienne version (restaurable).
      if (["descriptif", "site", "local", "demandeur", "dateDemande"].some(k => k in diff)) {
        diff.versionPrecedente = { le: Date.now(), descriptif: a.descriptif || "", site: a.site || "", local: a.local || "", demandeur: a.demandeur || "", dateDemande: a.dateDemande || "", type: a.type || "", urgence: a.urgence || "" };
      }
      // Demande déjà suivie dans l'appli : un complément ajouté dans l'Excel
      // (ex. mail reçu) est repris s'il PROLONGE le commentaire de l'appli.
      if (a.dateMaj && !("commentaireTech" in diff)) {
        const fc = String(f.commentaireTech || "").trim(), ac = String(a.commentaireTech || "").trim();
        if (fc && fc !== ac && (!ac || fc.includes(ac))) diff.commentaireTech = fc;
      }
      if (diff.commentaireTech) { diff.commentaireMajMs = Date.now(); diff.commentaireMajPar = "Bureau (Excel)"; } // signalé « 💬 nouveau » aux techniciens
      if (Object.keys(diff).length) majs.push([a.id, diff]);
    }
  }
  return { nouvelles, majs };
}

// Contrôle de cohérence (lecture seule) : compare la copie du fichier Excel
// et les demandes de l'appli, sans rien modifier.
export async function comparerAvecFichier(demandesApp, { onProgress = () => {} } = {}) {
  demandesApp = horsCamileia(demandesApp);
  const token = await getGraphToken(); if (!token) return null;
  onProgress("Lecture de la copie SharePoint…");
  const buf = await telechargerFichierDrive(`${DOSSIER}/${COPIE}`, token);
  if (!buf) throw new Error(`Copie introuvable : appsmm › ${DOSSIER} › ${COPIE}.`);
  const XLSX = await window.chargerLib("XLSX");
  const fichier = await demandesDepuisClasseur(XLSX.read(buf, { type: "array" }), XLSX);
  const emp = (x) => sa(x.descriptif).replace(/[^a-z0-9]/g, "").slice(0, 25);
  const app = (demandesApp || []).filter(d => !d.lieeA);
  const parCle = new Map(), parNum = new Map();
  app.forEach(d => { parCle.set(`${d.numero}|${emp(d)}`, d); parNum.set(d.numero, [...(parNum.get(d.numero) || []), d]); });
  const parId = new Map(app.map(d => [d.id, d]));
  const vus = new Set();
  const stNorm = (v) => { const t = sa(v); return t.startsWith("realis") ? "realise" : t.startsWith("annul") ? "annule" : (!t || t === "non renseigne") ? "" : t; };
  const manquantes = [], statutDiff = [], siteDiff = [];
  fichier.forEach(f => {
    const d = (f.idAppli && parId.get(f.idAppli)) || parCle.get(`${f.numero}|${emp(f)}`) || ((parNum.get(f.numero) || []).length === 1 ? parNum.get(f.numero)[0] : null);
    if (!d) { manquantes.push(f); return; }
    vus.add(d.id);
    if (stNorm(f.statut) !== stNorm(d.statut)) statutDiff.push({ f, d });
    if (sa(f.site) !== sa(d.site)) siteDiff.push({ f, d });
  });
  const absentes = app.filter(d => !vus.has(d.id) && !(d.creeDansApp && !d.vuDansFichier));
  const nouvellesApp = app.filter(d => d.creeDansApp && !d.vuDansFichier);
  // N° présents plusieurs fois dans l'Excel : le flux Power Automate met à
  // jour la PREMIÈRE ligne trouvée → les mises à jour partent sur la mauvaise.
  const compte = {}; fichier.forEach(f => { (compte[f.numero] = compte[f.numero] || []).push(f); });
  // Doublon de N° dont TOUTES les lignes ont un ID appli distinct : le flux les retrouve par l'ID → plus bloquant.
  const doublonsFichier = Object.entries(compte).filter(([, l]) => l.length > 1 && !(l.every(f => f.idAppli) && new Set(l.map(f => f.idAppli)).size === l.length)).map(([numero, l]) => ({ numero, lignes: l }));
  const tatouees = fichier.filter(f => f.idAppli).length;
  return { total: fichier.length, totalApp: app.length, manquantes, statutDiff, siteDiff, absentes, nouvellesApp, doublonsFichier, tatouees, colonneId: !!fichier.colonneId };
}

// 1) Lecture de la copie dans appsmm → nouvelles demandes + mises à jour
// des demandes que personne n'a encore touchées dans l'appli.
// Frein de sécurité : le fichier Excel a déjà vu ses N° « glisser » d'une
// ligne à l'autre (ligne insérée/supprimée/triée → SG-685 porte soudain le
// descriptif de SG-622). L'import créait alors une demande par ligne décalée
// (+58 demandes le 07/10). On compte ces signes de décalage : nouvelle
// demande dont le N° existe déjà dans l'appli, ou descriptif d'une demande
// existante qui change.
export const SEUIL_DECALAGE = 3;
const motsDescr = (t) => sa(t).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(m => m.length > 2);
export function descriptifProche(avant, apres) {
  const a = sa(avant).replace(/[^a-z0-9]/g, ""), b = sa(apres).replace(/[^a-z0-9]/g, "");
  if (!a || !b || a === b) return true;                       // vide avant / après, ou ponctuation
  if (a.includes(b.slice(0, 20)) || b.includes(a.slice(0, 20))) return true; // complété, préfixé, raccourci
  const ma = new Set(motsDescr(avant)), mb = motsDescr(apres);
  if (!ma.size || !mb.length) return false;
  const communs = mb.filter(m => ma.has(m)).length;
  return communs / Math.min(ma.size, mb.length) >= 0.6;      // reformulé, mêmes mots
}
export function signesDecalage(nouvelles, majs, demandesApp) {
  const nums = new Set((demandesApp || []).map(d => d.numero));
  const conflits = nouvelles.filter(n => nums.has(n.numero) && !(demandesApp || []).some(d => d.numero === n.numero && String(d.descriptif || "").trim() && String(n.descriptif || "").trim() && descriptifProche(d.descriptif, n.descriptif)));
  const parId = new Map((demandesApp || []).map(d => [d.id, d]));
  // Un descriptif complété / précisé dans l'Excel (« plaque de cuisson… » →
  // « cuisine : plaque de cuisson… », ou descriptif vide qu'on remplit) n'est
  // PAS un décalage : seul un texte qui n'a plus rien à voir avec l'ancien compte.
  const descrChanges = majs.filter(([id, d]) => "descriptif" in d && !descriptifProche(parId.get(id)?.descriptif, d.descriptif));
  const exemples = [
    ...conflits.slice(0, 5).map(n => `${n.numero} : « ${String(n.descriptif || "").slice(0, 40)} » (N° déjà pris par « ${String((demandesApp.find(d => d.numero === n.numero) || {}).descriptif || "").slice(0, 40)} »)`),
    ...descrChanges.slice(0, 5).map(([id, d]) => `${parId.get(id)?.numero || id} : « ${String(parId.get(id)?.descriptif || "").slice(0, 40)} » → « ${String(d.descriptif || "").slice(0, 40)} »`),
  ];
  return { total: conflits.length + descrChanges.length, conflits: conflits.length, descrChanges: descrChanges.length, exemples };
}

const sansIdAppli = (o) => { const { idAppli, ...reste } = o; return reste; };
export async function recupererDepuisCopie(demandesApp, { interactif = true, onProgress = () => {}, simulation = false, forcer = false, reference = null } = {}) {
  demandesApp = horsCamileia(demandesApp);
  const token = interactif ? await getGraphToken() : await getGraphTokenSilentOnly();
  if (!token) return null;
  onProgress("Lecture de la copie SharePoint…");
  const buf = await telechargerFichierDrive(`${DOSSIER}/${COPIE}`, token);
  if (!buf) throw new Error(`Copie introuvable : appsmm › ${DOSSIER} › ${COPIE}. Vérifie le flux Power Automate n° 1.`);
  const XLSX = await window.chargerLib("XLSX");
  let fichier = await demandesDepuisClasseur(XLSX.read(buf, { type: "array" }), XLSX);
  // Empreintes des lignes (clé = N° + début du descriptif + rang en cas de doublon exact).
  const rangs = {}, cleLigne = (f) => { const c = `${f.numero}|${sa(f.descriptif).replace(/[^a-z0-9]/g, "").slice(0, 25)}`; rangs[c] = (rangs[c] || 0) + 1; return `${c}|${rangs[c]}`; };
  const empreintesNouvelles = {}, clesLignes = fichier.map(f => cleLigne(f).replace(/[.\/#$\[\]]/g, "_"));
  fichier.forEach((f, i) => { empreintesNouvelles[clesLignes[i]] = hashCourt(JSON.stringify(f)); });
  if (demandesApp === null) {
    // Mode économe : seules les lignes nouvelles / modifiées depuis le dernier import.
    const anciennes = (await getDoc(REF_EMPREINTES).catch(() => null))?.data()?.e || null;
    if (!anciennes) {
      const snap = await getDocs(collection(db, "demandes"));
      demandesApp = []; snap.forEach(d => demandesApp.push({ id: d.id, ...d.data() }));
    } else {
      const changees = new Set(fichier.filter((f, i) => anciennes[clesLignes[i]] !== empreintesNouvelles[clesLignes[i]]).map(f => f.numero));
      if (!changees.size) { await setDoc(REF_SYNCHRO, { derniereLecture: Date.now() }, { merge: true }); return { nouvelles: 0, misesAJour: 0, total: fichier.length }; }
      fichier = fichier.filter(f => changees.has(f.numero));
      demandesApp = [];
      const nums = [...changees];
      for (let i = 0; i < nums.length; i += 30) {
        const snap = await getDocs(query(collection(db, "demandes"), where("numero", "in", nums.slice(i, i + 30))));
        snap.forEach(d => demandesApp.push({ id: d.id, ...d.data() }));
      }
      // Lignes « ID appli » dont le N° a changé dans l'Excel : la demande est
      // retrouvée par son ID (au-delà de 200, relecture complète).
      const ids = [...new Set(fichier.map(f => f.idAppli).filter(Boolean))].filter(id => !demandesApp.some(d => d.id === id));
      if (ids.length > 200) {
        const snap = await getDocs(collection(db, "demandes"));
        demandesApp = []; snap.forEach(d => demandesApp.push({ id: d.id, ...d.data() }));
      } else {
        for (const id of ids) { try { const s = await getDoc(doc(db, "demandes", id)); if (s?.exists()) demandesApp.push({ id: s.id, ...s.data() }); } catch { /* */ } }
      }
    }
  }
  const { app: appAligne, renum } = appliquerIdsFichier(fichier, demandesApp);
  const r0 = rapprocherLignes(fichier, appAligne);
  // Ne JAMAIS recréer une demande qui existe déjà dans l'appli sous un autre N°
  // (même site + même descriptif + même local) : c'est ce qui faisait « revenir »
  // des interventions déjà validées quand un N° ou un texte bougeait dans l'Excel.
  const { gardees: nouvelles, ecartees } = sansJumeaux(r0.nouvelles, reference || appAligne);
  const majs = r0.majs;
  // N° changé dans l'Excel sur une ligne « ID appli » : la demande suit.
  renum.forEach((numero, id) => {
    const champs = { numero, ancienNumero: (demandesApp.find(d => d.id === id) || {}).numero || "", renumeroteParFichierLe: Date.now() };
    const e = majs.find(m => m[0] === id); if (e) Object.assign(e[1], champs); else majs.push([id, champs]);
  });
  if (ecartees.length) { try { await setDoc(REF_SYNCHRO, { dernieresEcartees: ecartees.slice(0, 30).map(f => `${f.numero} · ${f.site} · ${String(f.descriptif || "").slice(0, 40)}`), dernieresEcarteesLe: Date.now() }, { merge: true }); } catch { /* */ } }
  if (simulation) return { nouvelles, majs, total: fichier.length, renumerotees: renum.size }; // aperçu : rien n'est écrit
  // Décalage des N° détecté : on n'écrit RIEN et on suspend la synchro auto
  // (import ET envoi vers le fichier, qui écrirait sur les mauvaises lignes).
  const decalage = signesDecalage(nouvelles, majs, appAligne);
  if (!forcer && decalage.total >= SEUIL_DECALAGE) {
    await setDoc(REF_SYNCHRO, { suspendu: { le: Date.now(), ...decalage, nouvelles: nouvelles.length } }, { merge: true });
    return { suspendu: true, ...decalage, nouvelles: nouvelles.length, misesAJour: majs.length, total: fichier.length };
  }
  const ops = [...nouvelles.map(n => ["set", n]), ...majs.map(([id, d]) => ["update", id, d])];
  for (let i = 0; i < ops.length; i += 400) {
    onProgress(`Enregistrement ${Math.min(i + 400, ops.length)} / ${ops.length}…`);
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach(o => o[0] === "set"
      ? batch.set(doc(collection(db, "demandes")), { ...sansIdAppli(o[1]), importeLe: serverTimestamp(), importMajLe: serverTimestamp() })
      : batch.update(doc(db, "demandes", o[1]), { ...o[2], importMajLe: serverTimestamp() }));
    await batch.commit();
  }
  await setDoc(REF_SYNCHRO, { derniereLecture: Date.now() }, { merge: true });
  try { await setDoc(REF_EMPREINTES, { e: empreintesNouvelles, le: Date.now() }); } catch (e) { console.warn("Empreintes demandes :", e); }
  return { nouvelles: nouvelles.length, misesAJour: majs.length, total: fichier.length };
}

// 2) Dépôt du fichier des mises à jour (demandes modifiées dans l'appli)
// pour le flux Power Automate n° 2.
// Action (en cours ou traitée) + historique des échanges, pour la colonne
// commentaire : lisible dans Excel, du plus ancien au plus récent.
const nomPropre = (n) => String(n || "").trim().replace(/\S+/g, (m) => m.charAt(0).toUpperCase() + m.slice(1));
function texteAction(d) {
  if (!d.actionPour || !d.actionTexte) return "";
  const frd = (x) => (x ? String(x).slice(0, 10).split("-").reverse().join("/") : "");
  const jm = (x) => frd(x).slice(0, 5);
  const fil = (Array.isArray(d.actionFil) ? d.actionFil : []).filter(m => m.texte && !/^Action modifiée/.test(m.texte));
  // La ligne « Nouvelle action » de l'action en cours est déjà le titre : on ne la répète pas.
  const iCourante = fil.map(m => /^📌 Nouvelle action/.test(m.texte)).lastIndexOf(true);
  const histo = fil.filter((m, i) => i !== iCourante).map(m => {
    const t = m.fait ? `✓ ${m.texte === "Action faite" ? "action faite" : m.texte}`
      : /^📌 Nouvelle action pour /.test(m.texte) ? m.texte.replace(/^📌 Nouvelle action pour ([^:]+):/, (x, qui) => `action donnée à ${nomPropre(qui.trim())} :`)
      : m.texte;
    return `• ${jm(m.le)} ${nomPropre(m.de)} : ${t}`;
  }).slice(-5);
  const par = d.actionPar ? ` (donnée par ${nomPropre(d.actionPar)}${d.actionLe ? ` le ${jm(d.actionLe)}` : ""})` : "";
  const tete = d.actionFaiteLe
    ? `✓ ACTION FAITE — ${nomPropre(d.actionPourNom) || "?"}${par} : ${d.actionTexte} — faite le ${jm(d.actionFaiteLe)}${d.actionFaitePar && d.actionFaitePar !== d.actionPourNom ? ` par ${nomPropre(d.actionFaitePar)}` : ""}`
    : `${d.actionImmediate ? "🚨 ACTION IMMÉDIATE" : "📌 ACTION EN COURS"} — ${nomPropre(d.actionPourNom) || "?"}${par}${d.actionEcheance ? `, avant le ${jm(d.actionEcheance)}` : ""} : ${d.actionTexte}`;
  return tete + (histo.length ? `\nÉchanges :\n${histo.join("\n")}` : "");
}

// Demandes importées deux fois par le passé (même N° + même descriptif) :
// on garde la plus complète et on RELIE les autres comme doublons (masquées,
// non comptées, réversible avec « Délier »).
export async function regrouperDoublonsImport(demandesApp) {
  demandesApp = horsCamileia(demandesApp);
  const empreinte = (x) => sa(x.descriptif).replace(/[^a-z0-9]/g, "").slice(0, 25);
  const groupes = new Map();
  (demandesApp || []).filter(d => !d.lieeA && !d.creeDansApp).forEach(d => { const c = `${d.numero}|${empreinte(d)}`; groupes.set(c, [...(groupes.get(c) || []), d]); });
  const score = (d) => (d.dateMaj ? 100 : 0) + (d.actionPour ? 50 : 0) + ["local", "demandeur", "logementOccupe", "commentaireTech", "intervenant", "dateIntervention"].filter(k => d[k]).length;
  const ops = [];
  for (const liste of groupes.values()) {
    if (liste.length < 2) continue;
    const [garde, ...autres] = [...liste].sort((a, b) => score(b) - score(a));
    const complement = {};
    ["local", "demandeur", "logementOccupe", "type", "dateDemande"].forEach(k => { if (!garde[k]) { const v = autres.find(x => x[k])?.[k]; if (v) complement[k] = v; } });
    if (Object.keys(complement).length) ops.push([garde.id, complement]);
    autres.forEach(x => ops.push([x.id, { lieeA: garde.id, lieeANumero: garde.numero, doublonImport: true }]));
  }
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach(([id, d]) => batch.update(doc(db, "demandes", id), { ...d, importMajLe: serverTimestamp() }));
    await batch.commit();
  }
  return ops.filter(o => o[1].doublonImport).length;
}

// Contenu actuel de la copie du fichier Excel, ligne brute par N° (pour
// n'envoyer au flux que ce qui DIFFÈRE vraiment du fichier).
async function lignesCopieParNumero(token) {
  const buf = await telechargerFichierDrive(`${DOSSIER}/${COPIE}`, token);
  if (!buf) return null;
  const XLSX = await window.chargerLib("XLSX");
  const wb = XLSX.read(buf, { type: "array" });
  const nomFeuille = wb.SheetNames.find(n => sa(n).includes("suivi des demandes")) || wb.SheetNames[0];
  const lignes = XLSX.utils.sheet_to_json(wb.Sheets[nomFeuille], { header: 1, raw: true, defval: null });
  const iEntete = lignes.findIndex(r => /^n.{0,2}demande/.test(sa(r?.[0])));
  if (iEntete < 0) return null;
  const m = new Map(); const iId = indexColonneId(lignes[iEntete]); const parId = new Map();
  lignes.slice(iEntete + 1).forEach(r => {
    const n = String(r?.[0] ?? "").trim(); if (n) m.set(n, [...(m.get(n) || []), r]);
    const id = iId >= 0 ? String(r?.[iId] ?? "").trim() : ""; if (id) parId.set(id, [...(parId.get(id) || []), r]);
  });
  m.parId = parId; m.iId = iId; m.classeur = wb; m.XLSX = XLSX;
  return m;
}
// Fonction pure : demandes à marquer « hors Excel » ([id, champs]).
// Deux descriptifs « presque pareils » (faute corrigée, mots inversés ou
// complétés dans l'Excel) : la plupart des mots en commun.
export function textesProches(a, b) {
  const mots = (t) => new Set(sa(t).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(m => m.length > 2).map(m => m.replace(/s$/, "")));
  const A = mots(a), B = mots(b); if (!A.size || !B.size) return false;
  const Bl = [...B], pareil = (x, y) => x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)));
  let c = 0; A.forEach(m => { if (B.has(m) || Bl.some(y => pareil(m, y))) c++; });
  return c / Math.min(A.size, B.size) >= 0.75;
}
export function horsExcel(demandesApp, copie, compteNum) {
  demandesApp = horsCamileia(demandesApp);
  const emp = (v) => sa(v).replace(/[^a-z0-9]/g, "").slice(0, 25);
  const tousTextes = new Set(); copie.forEach(rows => rows.forEach(r => { const e = emp(r?.[6]); if (e) tousTextes.add(e); }));
  const ops = [];
  Object.entries(compteNum).filter(([n, c]) => c > 1 && n && !String(n).startsWith("SN-") && !String(n).startsWith("SMM-")).forEach(([n]) => {
    const rows = copie.get(n); if (!rows || rows.length !== 1) return;
    const r = rows[0], idLigne = copie.iId >= 0 ? String(r?.[copie.iId] ?? "").trim() : "";
    const cands = (demandesApp || []).filter(d => d.numero === n && !d.lieeA && !d.supprimeeLe);
    let memeTexte = cands.filter(d => emp(d.descriptif) === emp(r?.[6]));
    if (!memeTexte.length) memeTexte = cands.filter(d => textesProches(d.descriptif, r?.[6]));
    const msMaj = (d) => d.dateMaj?.toMillis ? d.dateMaj.toMillis() : (d.dateMaj?.seconds || 0) * 1000;
    // Plusieurs copies identiques sans propriétaire sûr : on garde celle qui a le suivi le plus récent.
    const proprio = cands.find(d => d.id === idLigne) || (memeTexte.length === 1 ? memeTexte[0] : (memeTexte.length > 1 ? [...memeTexte].sort((a, b) => msMaj(b) - msMaj(a))[0] : null));
    // (ID de la ligne porté par une demande supprimée ou reliée : on garde la copie la plus suivie.)
    if (!proprio) return;
    cands.filter(d => d.id !== proprio.id && !copie.parId?.has(d.id)).forEach(d => {
      // Même contenu que la demande de la ligne : c'est un doublon d'import → relié.
      if (!emp(d.descriptif) || emp(d.descriptif) === emp(proprio.descriptif) || (sa(d.site) === sa(proprio.site) && textesProches(d.descriptif, proprio.descriptif))) ops.push([d.id, { lieeA: proprio.id, lieeANumero: proprio.numero, doublonImport: true, relieAutoLe: Date.now() }]);
      else if (!tousTextes.has(emp(d.descriptif))) ops.push([d.id, { numero: `${n} (hors Excel)`, ancienNumero: n, horsExcel: true, horsExcelLe: Date.now() }]);
      // Sinon : contenu présent sur une autre ligne → traité plus bas (relié à la demande de cette ligne).
    });
  });
  // Restes d'anciens imports : demande sans ID dans l'Excel, dont le N° n'y
  // existe plus (ex. « SG-696 » après renumérotation en « SG-0440 »), mais dont
  // le contenu (site + descriptif) correspond à UNE ligne portant l'ID d'une
  // autre demande de l'appli → c'est un doublon : il est relié à celle-ci.
  if (copie.iId >= 0 && copie.parId?.size > 50) {
    const st = (v) => sa(v).replace(/[^a-z0-9]/g, "");
    const parContenu = new Map();
    copie.forEach(rows => rows.forEach(r => { const id = String(r?.[copie.iId] ?? "").trim(), e = emp(r?.[6]); if (!id || !e) return; const k = `${st(r?.[3])}|${e}`; parContenu.set(k, parContenu.has(k) && parContenu.get(k) !== id ? null : id); }));
    const parId = new Map((demandesApp || []).map(d => [d.id, d]));
    const dejaTraites = new Set(ops.map(o => o[0]));
    (demandesApp || []).filter(d => !d.lieeA && !d.supprimeeLe && !d.horsExcel && !dejaTraites.has(d.id) && !(d.creeDansApp && !d.vuDansFichier)
      && d.numero && !/^(SN|SMM)-/.test(d.numero) && !copie.parId.has(d.id) && emp(d.descriptif)
      && (!copie.has(String(d.numero).trim()) || (copie.get(String(d.numero).trim()) || []).every(r => emp(r?.[6]) !== emp(d.descriptif))))
      .forEach(d => {
        const idL = parContenu.get(`${st(d.site)}|${emp(d.descriptif)}`); const g = idL && parId.get(idL);
        if (g && g.id !== d.id && !g.lieeA && !g.supprimeeLe) ops.push([d.id, { lieeA: g.id, lieeANumero: g.numero, doublonImport: true, ancienNumero: d.numero, relieAutoLe: Date.now() }]);
        else if (!idL && !tousTextes.has(emp(d.descriptif)) && !copie.has(String(d.numero).trim())) ops.push([d.id, { numero: `${d.numero} (hors Excel)`, ancienNumero: d.numero, horsExcel: true, horsExcelLe: Date.now() }]);
      });
  }
  return ops;
}
async function marquerHorsExcel(demandesApp, copie, compteNum) {
  const ops = horsExcel(demandesApp, copie, compteNum).slice(0, 400);
  if (!ops.length) return 0;
  const batch = writeBatch(db);
  ops.forEach(([id, c]) => { batch.update(doc(db, "demandes", id), { ...c, importMajLe: serverTimestamp() }); const d = demandesApp.find(x => x.id === id); if (d) Object.assign(d, c); });
  await batch.commit();
  return ops.length;
}
// Même valeur côté appli et côté fichier ? (dates comparées en AAAA-MM-JJ, textes sans accents/espaces)
const txtBrut = (v) => (v == null ? "" : String(v));
const egalTexte = (a, b) => sa(a).replace(/\s+/g, " ") === sa(b).replace(/\s+/g, " ");
const egalDate = (a, b) => (versIso(a) || "") === (versIso(b) || "");
const egalStatut = (a, b) => { const n = (v) => { const t = sa(v); return t.startsWith("realis") ? "realise" : t.startsWith("annul") ? "annule" : t; }; return n(a) === n(b); };
// Liste des colonnes qui diffèrent (diagnostic affiché après le dépôt).
function champsDifferents(l, r) {
  const d = [];
  if (!egalStatut(l.statut, r[13])) d.push("statut"); if (!egalDate(l.dateIntervention, r[12])) d.push("date intervention");
  if (!egalDate(l.dateStatut, r[14])) d.push("date statut"); if (!egalTexte(l.categorieIntervenant, r[10])) d.push("intervenant");
  if (!egalTexte(l.intervenant, r[11])) d.push("contact"); if (!egalTexte(l.commentaire, r[15])) d.push("commentaire");
  if (!egalTexte(l.urgence, r[8])) d.push("urgence"); if (!egalTexte(l.validation, r[16])) d.push("validation");
  if (!egalDate(l.dateValidation, r[17])) d.push("date validation"); if (!egalTexte(l.validePar, r[18])) d.push("validé par");
  return d;
}
function dejaDansFichier(l, r) {
  // Colonnes : 8 urgence, 10 intervenant (catégorie), 11 contact, 12 date intervention,
  // 13 statut, 14 date statut, 15 commentaire, 16 validation, 17 date validation, 18 validé par.
  return egalStatut(l.statut, r[13]) && egalDate(l.dateIntervention, r[12]) && egalDate(l.dateStatut, r[14])
    && egalTexte(l.categorieIntervenant, r[10]) && egalTexte(l.intervenant, r[11]) && egalTexte(l.commentaire, r[15])
    && egalTexte(l.urgence, r[8]) && egalTexte(l.validation, r[16]) && egalDate(l.dateValidation, r[17]);
  // « Validé par » n'est pas comparé : si le flux ne remplit pas cette colonne,
  // la demande serait renvoyée à chaque fois pour rien (il part quand même avec les autres changements).
}

export async function deposerMisesAJour(demandesApp, { onProgress = () => {}, interactif = true } = {}) {
  demandesApp = horsCamileia(demandesApp);
  // N° décalés dans le fichier : un envoi écrirait les suivis sur les MAUVAISES lignes.
  const etatSynchro = (await getDoc(REF_SYNCHRO).catch(() => null))?.data();
  if (etatSynchro?.suspendu) throw new Error("Envoi bloqué : la synchro est suspendue (N° décalés dans le fichier Excel). Vérifie l'Excel puis « Reprendre la synchro ».");
  const token = interactif ? await getGraphToken() : await getGraphTokenSilentOnly();
  if (!token) return { envoyees: 0 };
  // Dates envoyées au format AAAA-MM-JJ : Excel les reconnaît comme de vraies
  // dates quelle que soit la langue du classeur (« 06/10/2026 » pouvait être
  // lu 10 juin, ou rester du texte, sur un classeur réglé en anglais).
  const fr = (isoDate) => (isoDate && /^\d{4}-\d{2}-\d{2}/.test(isoDate) ? isoDate.slice(0, 10) : "");
  // Seulement les demandes modifiées dans l'appli ces 7 derniers jours : le
  // flux Power Automate reste léger (quota d'actions quotidien) tout en
  // rattrapant largement un envoi manqué.
  // 10 jours : le fichier déposé est REMPLACÉ à chaque envoi et le flux
  // Power Automate ne tourne qu'à heure fixe — une modification du vendredi
  // doit encore y être le lundi (avant : 36 h seulement → mises à jour perdues).
  let depuis = Date.now() - 10 * 86400000, depuisTraite = 0;
  try {
    const buf = await telechargerFichierDrive(`${DOSSIER}/${FICHIER_TRAITE}`, token);
    const g = buf ? Date.parse(JSON.parse(new TextDecoder().decode(buf)).genereLe || "") : NaN;
    // 15 min de marge (horloges, modifications pendant le dépôt).
    if (g) { depuisTraite = g; depuis = Math.max(depuis, g - 15 * 60000); }
  } catch (e) { console.warn("Accusé du flux illisible :", e); }
  const ms = (d) => d.dateMaj?.toMillis ? d.dateMaj.toMillis() : (d.dateMaj?.seconds ? d.dateMaj.seconds * 1000 : 0);
  // N° porté par plusieurs demandes : le flux retrouve la ligne Excel par le
  // N° seul et écrirait les deux suivis sur la même ligne (le dernier gagne)
  // → on ne les envoie pas, ils sont signalés à part.
  const compteNum = {}; (demandesApp || []).filter(d => !d.lieeA && !d.supprimeeLe).forEach(d => { compteNum[d.numero] = (compteNum[d.numero] || 0) + 1; });
  const ignorees = [];
  // Toutes les demandes suivies dans l'appli sont candidates (pas seulement
  // les 10 derniers jours) : la comparaison avec la copie ci-dessous ne garde
  // que celles dont le fichier DIFFÈRE. Ainsi une clôture perdue côté Excel
  // (fichier restauré, envoi bloqué par un doublon…) est renvoyée d'office.
  // Sans copie lisible, on retombe sur la fenêtre récente (quota du flux).
  const recentes = new Set((demandesApp || []).filter(d => d.dateMaj && ms(d) >= depuis).map(d => d.id));
  const lignes = (demandesApp || []).filter(d => d.dateMaj && !String(d.numero).startsWith("SN-") && !(d.creeDansApp && !d.vuDansFichier))
    .filter(d => { if (d.lieeA || d.supprimeeLe) return false; /* doublon relié : la demande gardée porte le suivi pour ce N° */ if (compteNum[d.numero] > 1) { ignorees.push(d.numero); return false; } return true; }).map(d => ({
    numero: d.numero,
    // Clé de la ligne pour le flux n° 2 : « id » = chercher la ligne par la colonne ID appli, « numero » = par le N° (ligne pas encore tatouée).
    id: d.id, cle: "numero",
    statut: d.statut === "Réalisé – à valider" ? "RÉALISÉ" : d.statut && d.statut !== "Non renseigné" ? d.statut.toUpperCase() : "",
    validation: d.validation === "OUI" ? "OUI" : "", dateValidation: fr(d.dateValidation), validePar: d.validePar || "",
    // Urgence réelle (requalifiée dans l'appli si besoin), au format du fichier.
    urgence: ({ "Critique": "CRITIQUE", "Urgent": "URGENT", "Normal": "NORMAL", "À planifier": "A PLANIFIER" })[d.urgenceCorrigee || d.urgence] || "",
    categorieIntervenant: d.categorieIntervenant || "",
    intervenant: d.intervenant || d.contact || "",
    dateIntervention: fr(d.dateIntervention),
    dateStatut: fr(d.dateStatut),
    commentaire: [d.lieeANumero ? `🔗 Doublon de ${d.lieeANumero}` : "", d.urgenceCorrigee ? `⚠️ Urgence requalifiée : ${d.urgenceCorrigee}${d.urgenceCorrigeePar ? ` (${d.urgenceCorrigeePar})` : ""}` : "", d.commentaireTech ? `💬 ${d.commentaireTechPar ? `${nomPropre(d.commentaireTechPar)}${d.commentaireTechLe ? " (" + String(d.commentaireTechLe).slice(0, 10).split("-").reverse().join("/").slice(0, 5) + ")" : ""} : ` : ""}${d.commentaireTech}` : "", texteAction(d)].filter(Boolean).join("\n"),
  }));
  // Comparaison avec la copie du fichier : on retire ce qui y est déjà
  // (inutile de le réécrire) et les N° absents du fichier (le flux échouerait).
  let dejaAJour = 0, absentsFichier = []; const diffs = {}; let exemple = null; let copie = null;
  try {
    onProgress("Comparaison avec le fichier Excel…");
    copie = await lignesCopieParNumero(token);
    // N° en double dans l'appli dont l'un n'est PLUS dans l'Excel (ligne
    // supprimée → le N° « LIGNE()-4 » est repris par la ligne suivante) :
    // celle qui n'est plus dans le fichier est marquée « hors Excel » et
    // libère le N° (sinon aucune des deux n'est plus jamais synchronisée).
    if (copie) { try { await marquerHorsExcel(demandesApp, copie, compteNum); } catch (e) { console.warn("Hors Excel :", e); } }
    if (copie) {
      for (let i = lignes.length - 1; i >= 0; i--) {
        const parIdRows = copie.parId?.get(String(lignes[i].id));
        if (parIdRows) lignes[i].cle = "id";
        const rows = parIdRows || copie.get(String(lignes[i].numero).trim());
        if (!rows) { if (recentes.has(lignes[i].id)) absentsFichier.push(lignes[i].numero); lignes.splice(i, 1); }
        else if (rows.length === 1 && dejaDansFichier(lignes[i], rows[0])) { dejaAJour++; lignes.splice(i, 1); }
        else if (rows.length === 1 && !recentes.has(lignes[i].id) && !champsDifferents(lignes[i], rows[0]).some(k => k !== "commentaire" && k !== "validé par")) {
          // Ancienne demande dont seul le commentaire diffère : on ne touche pas l'Excel
          // (commentaire saisi à la main dans le fichier, mise en forme différente…).
          dejaAJour++; lignes.splice(i, 1);
        }
        else if (rows.length === 1) {
          // Ancienne demande (rattrapage d'un statut perdu) : on garde le commentaire du fichier tel quel.
          if (!recentes.has(lignes[i].id)) { lignes[i].commentaire = txtBrut(rows[0][15]); lignes[i].rattrapage = true; }
          const c = champsDifferents(lignes[i], rows[0]); c.forEach(k => { diffs[k] = (diffs[k] || 0) + 1; }); if (!exemple && c.length) exemple = { numero: lignes[i].numero, champ: c[0], app: String(({ "statut": lignes[i].statut, "date intervention": lignes[i].dateIntervention, "date statut": lignes[i].dateStatut, "intervenant": lignes[i].categorieIntervenant, "contact": lignes[i].intervenant, "commentaire": lignes[i].commentaire, "urgence": lignes[i].urgence, "validation": lignes[i].validation, "date validation": lignes[i].dateValidation, "validé par": lignes[i].validePar })[c[0]] ?? "").slice(0, 60), fichier: String(rows[0][({ "statut": 13, "date intervention": 12, "date statut": 14, "intervenant": 10, "contact": 11, "commentaire": 15, "urgence": 8, "validation": 16, "date validation": 17, "validé par": 18 })[c[0]]] ?? "").slice(0, 60) }; }
      }
    }
  } catch (e) { console.warn("Comparaison avec la copie impossible :", e); }
  if (!copie) { for (let i = lignes.length - 1; i >= 0; i--) if (!recentes.has(lignes[i].id)) lignes.splice(i, 1); }
  // Plafond par dépôt (quota d'actions du flux) : les plus récemment modifiées d'abord, la suite au dépôt suivant.
  const MAX_ENVOI = 250;
  if (lignes.length > MAX_ENVOI) {
    const quand = new Map((demandesApp || []).map(d => [d.id, ms(d)]));
    // Modifiées récemment d'abord, puis les rattrapages de statut.
    lignes.sort((a, b) => (a.rattrapage ? 1 : 0) - (b.rattrapage ? 1 : 0) || (quand.get(b.id) || 0) - (quand.get(a.id) || 0));
    lignes.length = MAX_ENVOI;
  }
  // Demandes créées dans l'appli, pas encore vues dans le fichier : lignes à AJOUTER.
  const nouvelles = (demandesApp || []).filter(d => d.creeDansApp && !d.vuDansFichier).map(d => ({
    numero: d.numero, id: d.id, dateDemande: fr(d.dateDemande), association: d.association === "École" ? "Ecole" : (d.association || ""), site: d.site || "",
    demandeur: d.demandeur || "", type: d.type || "", descriptif: d.descriptif || "", local: d.local || "", urgence: d.urgence || "",
    logementOccupe: d.logementOccupe || "", statut: (d.statut || "").toUpperCase(),
  }));
  onProgress(`Dépôt de ${lignes.length} demande(s) modifiée(s)${nouvelles.length ? ` et ${nouvelles.length} nouvelle(s)` : ""}…`);
  const fichier = new File([JSON.stringify({ genereLe: new Date().toISOString(), nouvelles, lignes }, null, 1)], FICHIER_MAJ, { type: "application/json" });
  await remplacerPetitFichier(fichier, token, DOSSIER, FICHIER_MAJ);
  await setDoc(REF_SYNCHRO, { dernierDepot: Date.now(), dernierDepotLignes: lignes.length, dernierDepotIgnores: [...new Set(ignorees)], dernierTraitementFlux: depuisTraite || null, dernierDepotDejaAJour: dejaAJour, dernierDepotAbsents: absentsFichier.slice(0, 50) }, { merge: true });
  // Tatouage au fil de l'eau (une fois le premier tatouage validé par un humain) :
  // les lignes sans ID appli reçoivent le leur au prochain passage du flux n° 3.
  let tatouees = 0;
  if (etatSynchro?.tatouageActif && copie?.classeur && copie.iId >= 0) {
    try {
      const f2 = await demandesDepuisClasseur(copie.classeur, copie.XLSX);
      const { paires } = pairesTatouage(f2, demandesApp);
      const sig = hashCourt(JSON.stringify(paires.slice(0, MAX_TATOUAGE).map(p => p.numero + "=" + p.id)));
      if (paires.length && sig !== etatSynchro.tatouageSig) tatouees = await deposerTatouage(paires, { token, sig });
    } catch (e) { console.warn("Tatouage ID appli :", e); }
  }
  return { envoyees: lignes.length, ignorees: [...new Set(ignorees)], dejaAJour, absentsFichier, diffs, exemple, tatouees };
}

export async function lireDerniereSynchro() {
  try { const s = await getDoc(REF_SYNCHRO); return s.exists() ? s.data() : null; } catch { return null; }
}

// Nettoyage après un import décalé : une demande importée depuis « depuisMs »
// dont le site + le descriptif (et le local s'il est rempli des deux côtés)
// sont ceux d'une demande PLUS ANCIENNE de l'appli est un doublon créé par le
// décalage des N° → on la RELIE à l'ancienne (masquée, non comptée,
// réversible avec « Délier »). Rien n'est supprimé.
export function doublonsDecalage(demandesApp, depuisMs) {
  const msT = (t) => (t?.toMillis ? t.toMillis() : (t?.seconds ? t.seconds * 1000 : 0));
  const emp = (x) => sa(x.descriptif).replace(/[^a-z0-9]/g, "").slice(0, 25);
  const actives = (demandesApp || []).filter(d => !d.lieeA);
  const anciennes = actives.filter(d => !(msT(d.importeLe) >= depuisMs));
  const recentes = actives.filter(d => msT(d.importeLe) >= depuisMs && !d.creeDansApp);
  const parCle = new Map();
  anciennes.forEach(d => { const e = emp(d); if (!e) return; const c = `${sa(d.site)}|${e}`; parCle.set(c, [...(parCle.get(c) || []), d]); });
  const liens = [], gardees = [];
  recentes.forEach(r => {
    const e = emp(r);
    const cands = e ? (parCle.get(`${sa(r.site)}|${e}`) || []).filter(a => !(sa(a.local) && sa(r.local) && sa(a.local) !== sa(r.local))) : [];
    if (!cands.length) { gardees.push(r); return; }
    const cible = [...cands].sort((a, b) => (b.dateMaj ? 1 : 0) - (a.dateMaj ? 1 : 0))[0];
    liens.push({ doublon: r, garde: cible });
  });
  return { liens, gardees };
}
export async function relierDoublonsDecalage(liens) {
  for (let i = 0; i < liens.length; i += 400) {
    const batch = writeBatch(db);
    liens.slice(i, i + 400).forEach(({ doublon, garde }) => batch.update(doc(db, "demandes", doublon.id), { lieeA: garde.id, lieeANumero: garde.numero, doublonImport: true, doublonDecalage: true, importMajLe: serverTimestamp() }));
    await batch.commit();
  }
  return liens.length;
}
export async function reprendreSynchro() {
  await setDoc(REF_SYNCHRO, { suspendu: null }, { merge: true });
}

// Recalage de l'appli sur le fichier Excel PAR LE CONTENU (site + descriptif
// + local), quand les N° ont été décalés / ressaisis dans l'Excel :
//  • la demande de l'appli qui correspond à une ligne prend le N° de la ligne ;
//  • les copies en trop (même contenu) sont RELIÉES comme doublons à celle
//    gardée (masquées, non comptées, réversible avec « Délier ») ;
//  • ce qui ne correspond à aucune ligne est seulement listé (à vérifier).
// Fonction pure (testable) : ne modifie rien.
export function recalerSurFichier(fichier, demandesApp) {
  const emp = (x) => sa(x.descriptif).replace(/[^a-z0-9]/g, "").slice(0, 25);
  const loc = (x) => sa(x.local).replace(/\s+/g, "");
  const cle = (x) => `${sa(x.site)}|${emp(x)}`;
  const score = (d) => (d.dateMaj ? 100 : 0) + (d.actionPour ? 50 : 0) + (d.commentaireTech ? 20 : 0) + (sa(d.statut) && sa(d.statut) !== "non renseigne" ? 5 : 0);
  const app = (demandesApp || []).filter(d => !d.lieeA && !(d.creeDansApp && !d.vuDansFichier));
  const lignes = fichier.filter(f => emp(f));
  const pris = new Set(), gardeDe = new Map(); // id app -> ligne
  const renumeros = [], liens = [];
  // Chaque ligne du fichier prend la demande de l'appli au même contenu qui a
  // le PLUS de suivi (commentaire, action, statut…) ; à égalité, celle qui a
  // déjà le bon N°, puis la même date. Lignes ayant déjà leur N° traitées d'abord.
  const parCle = new Map(); app.forEach(d => { const k = cle(d); parCle.set(k, [...(parCle.get(k) || []), d]); });
  const compatibles = (f) => (parCle.get(cle(f)) || []).filter(d => !pris.has(d.id) && (!loc(f) || !loc(d) || loc(d) === loc(f)));
  const aSonNumero = (f) => app.some(d => d.numero === f.numero && cle(d) === cle(f));
  const ordre = [...lignes.filter(aSonNumero), ...lignes.filter(f => !aSonNumero(f))];
  const ambigues = [], lignesFaites = new Set();
  ordre.forEach(f => {
    const c = compatibles(f);
    if (!c.length) return; // vraie nouvelle ligne pas encore importée
    const exacte = c.some(d => d.numero === f.numero);
    const memesLignes = lignes.filter(x => x !== f && cle(x) === cle(f) && (!loc(f) || !loc(x) || loc(x) === loc(f)) && !lignesFaites.has(x));
    if (!exacte && memesLignes.length && c.length > 1) { ambigues.push(f); return; }
    const g = [...c].sort((a, b) => score(b) - score(a) || (b.numero === f.numero) - (a.numero === f.numero) || (sa(b.dateDemande) === sa(f.dateDemande)) - (sa(a.dateDemande) === sa(f.dateDemande)))[0];
    pris.add(g.id); gardeDe.set(g.id, f); lignesFaites.add(f);
    if (g.numero !== f.numero) renumeros.push({ demande: g, ancien: g.numero, nouveau: f.numero, ligne: f });
  });
  // 3) Copies restantes d'une demande gardée (même contenu) → doublons.
  const gardees = app.filter(d => pris.has(d.id));
  const orphelines = [];
  app.filter(d => !pris.has(d.id)).forEach(d => {
    const g = gardees.find(x => cle(x) === cle(d) && (!loc(d) || !loc(x) || loc(x) === loc(d)));
    if (g && emp(d)) liens.push({ doublon: d, garde: g, numero: gardeDe.get(g.id)?.numero || g.numero });
    else orphelines.push(d);
  });
  // Demandes « revenues » : ouvertes, jamais travaillées, copie d'une demande
  // déjà réalisée/annulée (même site + descriptif + local) et plus anciennes
  // que sa clôture → reliées comme doublons de la demande close.
  const FINIS = ["réalisé", "annulé"];
  const fini = (d) => FINIS.includes(String(d.statut || "").toLowerCase());
  const ouverteNeuve = (d) => !fini(d) && d.statut !== "Réalisé – à valider" && !d.dateMaj && !d.actionPour && !d.commentaireTech;
  const dejaLie = new Set(liens.map(l => l.doublon.id));
  const revenantes = [];
  app.filter(d => ouverteNeuve(d) && !dejaLie.has(d.id) && emp(d)).forEach(d => {
    const close = app.find(x => x.id !== d.id && fini(x) && cle(x) === cle(d) && !(loc(x) && loc(d) && loc(x) !== loc(d))
      && (!d.dateDemande || String(d.dateDemande) <= String(x.dateValidation || x.dateStatut || x.dateIntervention || "9999")));
    if (close) { revenantes.push({ doublon: d, garde: close, numero: gardeDe.get(close.id)?.numero || close.numero }); dejaLie.add(d.id); }
  });
  liens.push(...revenantes);
  // Étiquettes « doublon de SG-… » périmées : la demande gardée a changé de N°.
  const nouveauNum = new Map((demandesApp || []).map(d => [d.id, d.numero]));
  renumeros.forEach(r => nouveauNum.set(r.demande.id, r.nouveau));
  const etiquettes = (demandesApp || []).filter(d => d.lieeA && nouveauNum.has(d.lieeA) && d.lieeANumero !== nouveauNum.get(d.lieeA))
    .map(d => ({ demande: d, ancien: d.lieeANumero, nouveau: nouveauNum.get(d.lieeA) }));
  return { renumeros, liens, orphelines: orphelines.filter(d => !dejaLie.has(d.id)), ambigues, etiquettes, revenantes };
}
export async function lireFichierDemandes() {
  const token = await getGraphToken(); if (!token) return null;
  const buf = await telechargerFichierDrive(`${DOSSIER}/${COPIE}`, token);
  if (!buf) throw new Error(`Copie introuvable : appsmm › ${DOSSIER} › ${COPIE}.`);
  const XLSX = await window.chargerLib("XLSX");
  return demandesDepuisClasseur(XLSX.read(buf, { type: "array" }), XLSX);
}
export async function appliquerRecalage({ renumeros, liens, etiquettes }) {
  const ops = [
    ...renumeros.map(r => [r.demande.id, { numero: r.nouveau, ancienNumero: r.ancien, recaleLe: Date.now() }]),
    ...liens.map(l => [l.doublon.id, { lieeA: l.garde.id, lieeANumero: l.numero, doublonImport: true, doublonDecalage: true }]),
    ...(etiquettes || []).map(e => [e.demande.id, { lieeANumero: e.nouveau }]),
  ];
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach(([id, d]) => batch.update(doc(db, "demandes", id), { ...d, importMajLe: serverTimestamp() }));
    await batch.commit();
  }
  // Empreintes effacées : la prochaine synchro relit tout proprement.
  try { await setDoc(REF_EMPREINTES, { e: null, le: Date.now() }); } catch { /* */ }
  return ops.length;
}

// ── Tatouage « ID appli » ────────────────────────────────────────────────
// Paires (N° de la ligne Excel → ID de la demande) pour les lignes SANS ID.
// Lien sûr uniquement : N° unique dans l'Excel ET une seule demande de l'appli
// avec ce N° et le même début de descriptif. Le reste est listé, jamais deviné.
// Fonction pure : ne modifie rien.
export function pairesTatouage(fichier, demandesApp) {
  const emp = (x) => sa(x.descriptif).replace(/[^a-z0-9]/g, "").slice(0, 25);
  const compte = {}; (fichier || []).forEach(f => { if (f.numero) compte[f.numero] = (compte[f.numero] || 0) + 1; });
  const actives = (demandesApp || []).filter(d => !d.lieeA && !d.supprimeeLe);
  const parNum = new Map(); actives.forEach(d => parNum.set(d.numero, [...(parNum.get(d.numero) || []), d]));
  const parNumLiees = new Map(); (demandesApp || []).filter(d => d.lieeA && !d.supprimeeLe).forEach(d => parNumLiees.set(d.numero, [...(parNumLiees.get(d.numero) || []), d]));
  const idsPris = new Set((fichier || []).map(f => f.idAppli).filter(Boolean));
  const paires = [], exclues = []; let dejaTatouees = 0;
  (fichier || []).forEach(f => {
    if (f.idAppli) { dejaTatouees++; return; }
    if (!emp(f) || !f.numero || String(f.numero).startsWith("SN-")) return;
    if (compte[f.numero] > 1) { exclues.push({ f, raison: "N° en double dans l'Excel" }); return; }
    let c = (parNum.get(f.numero) || []).filter(d => emp(d) === emp(f) && !idsPris.has(d.id));
    // Ligne du fichier qui est un doublon relié dans l'appli (« 🔗 Doublon de … ») : elle reçoit l'ID de sa propre fiche doublon.
    if (!c.length) c = (parNumLiees.get(f.numero) || []).filter(d => emp(d) === emp(f) && !idsPris.has(d.id));
    if (c.length === 1) { paires.push({ numero: f.numero, id: c[0].id, site: f.site, descriptif: f.descriptif }); idsPris.add(c[0].id); }
    else exclues.push({ f, raison: c.length ? "plusieurs demandes identiques dans l'appli" : "aucune demande de l'appli avec ce N° et ce descriptif" });
  });
  // 2e passe, par le CONTENU (site + descriptif) : ligne sans ID dont le N° ne
  // correspond à aucune demande de l'appli (doublon relié, N° différent dans
  // l'appli…). Appairage seulement si c'est UNIQUE des deux côtés : une seule
  // ligne du fichier et une seule demande de l'appli (sans ID déjà posé) avec
  // ce site et ce descriptif. L'appli prendra ensuite le N° du fichier.
  // Site non renseigné dans le fichier : on ne compare que le descriptif.
  const sansSite = (x) => { const t = sa(x.site); return !t || t === "non renseigne"; };
  const cle = (x) => (sansSite(x) ? "*" : sa(x.site).replace(/[^a-z0-9]/g, "")) + "|" + emp(x);
  const restantes = exclues.filter(x => x.raison.startsWith("aucune demande"));
  const nbFichier = {}; restantes.forEach(x => { const k = cle(x.f); nbFichier[k] = (nbFichier[k] || 0) + 1; });
  const libres = (demandesApp || []).filter(d => !d.supprimeeLe && !idsPris.has(d.id) && emp(d));
  const parCle = new Map(); libres.forEach(d => { for (const k of [cle(d), "*|" + emp(d)]) parCle.set(k, [...(parCle.get(k) || []), d]); });
  restantes.forEach(x => {
    const k = cle(x.f), c = (parCle.get(k) || []).filter(d => !idsPris.has(d.id));
    if (nbFichier[k] === 1 && c.length === 1) {
      paires.push({ numero: x.f.numero, id: c[0].id, site: x.f.site, descriptif: x.f.descriptif, parContenu: c[0].numero });
      idsPris.add(c[0].id); exclues.splice(exclues.indexOf(x), 1);
    }
  });
  return { paires, exclues, dejaTatouees };
}
// Dépôt de appsmm/Demandes/tatouage-demandes.json pour le flux n° 3 (au plus
// MAX_TATOUAGE lignes ; la suite part aux envois suivants, automatiquement).
export async function deposerTatouage(paires, { token = null, sig = null } = {}) {
  token = token || await getGraphToken(); if (!token) return 0;
  const lot = (paires || []).slice(0, MAX_TATOUAGE).map(p => ({ numero: p.numero, id: p.id }));
  const fichier = new File([JSON.stringify({ genereLe: new Date().toISOString(), colonne: ENTETE_ID, lignes: lot }, null, 1)], FICHIER_TATOUAGE, { type: "application/json" });
  await remplacerPetitFichier(fichier, token, DOSSIER, FICHIER_TATOUAGE);
  await setDoc(REF_SYNCHRO, { tatouageActif: true, dernierTatouage: Date.now(), dernierTatouageLignes: lot.length, tatouageRestant: Math.max(0, (paires || []).length - lot.length), tatouageSig: sig || hashCourt(JSON.stringify(lot.map(p => p.numero + "=" + p.id))) }, { merge: true });
  return lot.length;
}
