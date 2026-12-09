import { ecoutePartagee, partager } from "./ecoute-partagee.js";
import { ecouteDelta, majLocale, docLocal } from "./cache-delta.js";
import { db, auth } from "./firebase-init.js";
import {
  doc, getDoc, getDocs, setDoc, updateDoc,
  collection, addDoc, deleteDoc, onSnapshot, runTransaction, serverTimestamp, deleteField,
  writeBatch, Timestamp, query, where
} from "./firestore-compte.js";

const DEFAULT_PEOPLE = { n1: ["Valentin", "Lionel"], n2: ["Technicien 1", "Technicien 2", "Technicien 3"] };

// ---- Personnes (N1 / N2) ----
export const watchPeople = partager("people", watchPeopleBrut);
function watchPeopleBrut(callback) {
  const ref = doc(db, "config", "people");
  return onSnapshot(ref, (snap) => {
    callback(snap.exists() ? snap.data() : DEFAULT_PEOPLE);
  }, (err) => { console.error("watchPeople:", err); callback(DEFAULT_PEOPLE); });
}
export async function savePeople(people) {
  await setDoc(doc(db, "config", "people"), people);
}

// ---- Absences ----
export const watchAbsences = partager("absences", watchAbsencesBrut);
function watchAbsencesBrut(callback) {
  return onSnapshot(collection(db, "absences"), (snap) => {
    const list = [];
    snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    callback(list);
  }, (err) => { console.error("watchAbsences:", err); callback([]); });
}
export async function addAbsence(record) {
  await addDoc(collection(db, "absences"), record);
}
export async function updateAbsence(id, fields) {
  await updateDoc(doc(db, "absences", id), fields);
}
export async function deleteAbsence(id) {
  await deleteDoc(doc(db, "absences", id));
}

// ---- Récurrences (planning récurrent d'entretien, ex. espaces verts) ----
// Une récurrence décrit une règle ("tous les X, tel jour, sur tel site")
// à partir de laquelle de vraies interventions sont générées à l'avance
// (voir genererOccurrencesRecurrence dans planning.js) — la récurrence
// elle-même ne contient jamais d'heures travaillées.
export const watchRecurrences = partager("recurrences", watchRecurrencesBrut);
function watchRecurrencesBrut(callback) {
  return onSnapshot(collection(db, "recurrences"), (snap) => {
    const list = [];
    snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    callback(list);
  }, (err) => { console.error("watchRecurrences:", err); callback([]); });
}
export async function addRecurrence(record) {
  const ref = await addDoc(collection(db, "recurrences"), { ...record, createdBy: auth.currentUser?.uid || record.createdBy });
  return ref.id;
}
export async function updateRecurrence(id, fields) {
  await updateDoc(doc(db, "recurrences", id), fields);
}
export async function deleteRecurrence(id) {
  await deleteDoc(doc(db, "recurrences", id));
}

// ---- Interventions ----
export const watchInterventions = partager("interventions", watchInterventionsBrut);
function watchInterventionsBrut(callback) {
  return onSnapshot(collection(db, "interventions"), (snap) => {
    const list = [];
    snap.forEach((d) => { if (!d.data().supprimeLe) list.push({ id: d.id, ...d.data() }); });
    callback(list);
  }, (err) => { console.error("watchInterventions:", err); callback([]); });
}
// QUOTA : l'accueil n'a besoin que d'une petite partie des interventions
// (à compléter, à venir, mois à clôturer) — requêtes ciblées au lieu de
// relire tout l'historique à chaque ouverture.
export function watchInterventionsDepuis(dateIso, callback) {
  return ecoutePartagee(`interv-depuis:${dateIso}`, (emettre) => onSnapshot(query(collection(db, "interventions"), where("date", ">=", dateIso)), (snap) => {
    const l = []; snap.forEach(d => { if (!d.data().supprimeLe) l.push({ id: d.id, ...d.data() }); }); emettre(l);
  }, (err) => { console.error("watchInterventionsDepuis:", err); emettre([]); }), callback);
}
export function watchInterventionsACompleter(callback) {
  return ecoutePartagee("interv-a-completer", (emettre) => onSnapshot(query(collection(db, "interventions"), where("horairesACompleter", "==", true)), (snap) => {
    const l = []; snap.forEach(d => { if (!d.data().supprimeLe) l.push({ id: d.id, ...d.data() }); }); emettre(l);
  }, (err) => { console.error("watchInterventionsACompleter:", err); emettre([]); }), callback);
}
// Tournées et passages programmés du planning (récurrences, saisie depuis le planning) :
// numérotés à part (TRN-…) pour que les interventions d'astreinte (INT-…) se suivent.
export const estTournee = (r) => !!(r && (r.recurrenceId || r.origine === "planning"));
export async function addIntervention(record) {
  // Numéro d'intervention séquentiel (ex. "INT-00042"), attribué de
  // façon atomique via un compteur partagé — pour identifier chaque
  // intervention de façon lisible, notamment sur la note de frais
  // kilométrique qui y renvoie.
  const tournee = estTournee(record);
  // Un seul document compteur (déjà ouvert en écriture à tous les comptes) : champ « dernier »
  // pour l'astreinte (INT-…), champ « dernierTournees » pour les tournées (TRN-…).
  const compteurRef = doc(db, "config", "compteur-interventions");
  const champ = tournee ? "dernierTournees" : "dernier";
  const numero = await runTransaction(db, async (tx) => {
    const snap = await tx.get(compteurRef);
    const dernier = snap.exists() ? (snap.data()[champ] || 0) : 0;
    const suivant = dernier + 1;
    tx.set(compteurRef, { [champ]: suivant }, { merge: true });
    return suivant;
  });
  // createdBy = toujours le compte réellement connecté (règle Firestore),
  // y compris quand un responsable saisit depuis « Aperçu en tant que… ».
  const num = `${tournee ? "TRN" : "INT"}-${String(numero).padStart(5, "0")}`;
  const ref = await addDoc(collection(db, "interventions"), { ...record, createdBy: auth.currentUser?.uid || record.createdBy, numero: num });
  return { id: ref.id, numero: num };
}
export async function updateIntervention(id, fields) {
  await updateDoc(doc(db, "interventions", id), fields);
}
// Suppression récupérable (corbeille, 60 jours) — remplace l'ancienne
// suppression directe et définitive, à l'origine d'une perte de données
// accidentelle sans aucun moyen de rattrapage.
export async function envoyerInterventionCorbeille(id) {
  await updateDoc(doc(db, "interventions", id), { supprimeLe: Timestamp.now() });
}
export async function restaurerIntervention(id) {
  await updateDoc(doc(db, "interventions", id), { supprimeLe: deleteField() });
}
export async function purgerInterventionDefinitivement(id) {
  await deleteDoc(doc(db, "interventions", id));
}
export async function listerInterventionsCorbeille() {
  const snap = await getDocs(collection(db, "interventions"));
  const list = [];
  snap.forEach((d) => { if (d.data().supprimeLe) list.push({ id: d.id, ...d.data() }); });
  return list;
}

// ---- Demandes d'intervention (import du fichier Excel "SG_Suivi_Demandes")
// ----
// Contrairement au reste de l'appli, ces demandes proviennent au départ
// d'un fichier Excel externe (les demandeurs y saisissent leurs demandes,
// hors de l'appli). Une fois importées ici, ce sont ces documents
// Firestore qui font foi pour le suivi/traitement par les techniciens ;
// le champ `numero` (ex. "SG-001") sert de clé pour retrouver la ligne
// correspondante dans le fichier Excel au moment de la resynchronisation.
// ---- Écoutes partagées ----
// Quota gratuit Firestore (50 000 lectures / jour) : chaque nouvelle écoute
// relit TOUS les documents de la requête. On garde donc une seule écoute par
// requête pour toute la session (ouvrir / fermer une tuile ne relit rien) :
// seuls les documents modifiés sont ensuite facturés.
// Demandes : copie gardée sur l'appareil + seules les demandes modifiées
// depuis la dernière visite sont lues (voir cache-delta.js). Les champs
// date couvrent toutes les écritures : dateMaj (appli), importeLe (nouvelle
// demande importée), importMajLe (mise à jour venant du fichier Excel).
// Tickets Camileia (TEST) : collection à part « demandes-camileia », lue
// uniquement par la version de test et le Super Admin — la version validée
// ne la lit jamais, l'équipe ne les voit donc pas. Id « cam-<id Camileia> ».
const CANAL_TEST_DEM = typeof location !== "undefined" && location.pathname.startsWith("/beta/");
export const COL_CAMILEIA = "demandes-camileia";
export const estTicketCamileia = (id) => String(id || "").startsWith("cam-");
export function watchDemandesExcel(callback) {
  return ecoutePartagee("demandes:delta", ecouteDelta({ cle: "demandes", col: "demandes", champs: ["dateMaj", "importeLe", "importMajLe"] }), callback);
}
export function watchDemandes(callback) {
  if (!CANAL_TEST_DEM) return watchDemandesExcel(callback);
  // Version de test (Super Admin) : seulement les tickets Camileia, pour ne pas mélanger avec les
  // demandes de l'Excel (celles-ci restent dans la version validée). Ré-afficher l'Excel en test :
  // localStorage « test-avec-excel » = "1".
  const avecExcel = (() => { try { return localStorage.getItem("test-avec-excel") === "1"; } catch { return false; } })();
  return ecoutePartagee("demandes:fusion-camileia", (emettre) => {
    let excel = avecExcel ? null : [], cam = [], camRecu = false;
    const envoyer = () => { if (excel && (avecExcel || camRecu)) emettre(cam.length ? [...excel, ...cam] : excel); };
    if (avecExcel) watchDemandesExcel((l) => { excel = l; envoyer(); });
    {
      // Écoute coupée (réseau du téléphone, droits pas encore prêts) : Firestore ne la relance jamais seul → on la rouvre.
      let essais = 0;
      const ecouter = () => onSnapshot(collection(db, COL_CAMILEIA), (snap) => { essais = 0; cam = []; camRecu = true; snap.forEach(d => { if (!d.id.startsWith("_")) cam.push({ id: d.id, ...d.data() }); }); envoyer(); },
        (e) => {
          console.warn("Tickets Camileia (test) :", e?.message || e);
          if (++essais === 3) window.toast?.(`Tickets Camileia non reçus sur cet appareil : ${e?.code || e?.message || e}`, "error");
          setTimeout(ecouter, Math.min(60000, 3000 * essais));
        });
      ecouter();
    }
  }, callback);
}
// Lecture ponctuelle de toutes les demandes (outils manuels : récupérer, doublons).
export async function lireToutesDemandes() {
  const snap = await getDocs(collection(db, "demandes"));
  const l = []; snap.forEach(d => l.push({ id: d.id, ...d.data() })); return l;
}
export async function importerDemandes(lignes) {
  const existant = await getDocs(collection(db, "demandes"));
  const numerosConnus = new Set();
  existant.forEach((d) => numerosConnus.add(d.data().numero));
  const aAjouter = lignes.filter((l) => !numerosConnus.has(l.numero));
  for (let i = 0; i < aAjouter.length; i += 450) {
    const lot = aAjouter.slice(i, i + 450);
    const batch = writeBatch(db);
    lot.forEach((l) => batch.set(doc(collection(db, "demandes")), { ...l, importeLe: serverTimestamp(), importMajLe: serverTimestamp() }));
    await batch.commit();
  }
  return aAjouter.length;
}
// ---- Vues dérivées des demandes ----
// QUOTA : ces vues (bandeaux, badges) étaient chacune une requête Firestore
// relue à chaque ouverture de l'appli (toutes les urgences depuis toujours,
// etc.). Elles sont maintenant calculées à partir de la copie locale des
// demandes (watchDemandes, cache-delta) : zéro lecture supplémentaire.
const msDe = (t) => (t?.toMillis ? t.toMillis() : (t?.seconds ? t.seconds * 1000 : 0));
const resumeAction = (x) => (x.actionPour && x.actionTexte ? { pour: x.actionPourNom || "", fait: !!x.actionFaiteLe, imm: !!x.actionImmediate, texte: x.actionTexte } : null);
// « Arbitrage budgétaire » : demande mise en pause — hors compteurs, stats et
// listes (visible seulement dans l'onglet « En pause »).
// Demande réalisée / annulée (y compris « à valider ») : son action est close.
export const demandeClose = (d) => /^(realis|annul)/.test(String(d?.statut || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
// Demande supprimée par un superviseur (erreur de saisie) : gardée en base
// (sinon l'import Excel la recréerait), mais hors de toutes les listes,
// compteurs et statistiques — restaurable depuis l'onglet « 🗑 Supprimées ».
export const estSupprimee = (d) => !!d?.supprimeeLe;
export const estEnPause = (d) => String(d?.statut || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().startsWith("arbitrage");
function deriverDemandes(cle, calcul, callback) {
  return ecoutePartagee(`derive:${cle}`, (emettre) => { watchDemandes((liste) => emettre(calcul(liste.filter(d => !estEnPause(d) && !estSupprimee(d))))); }, callback);
}
// Demandes Urgentes / Critiques encore ouvertes (bandeau d'accueil).
export function watchUrgencesOuvertes(callback) {
  return deriverDemandes("urgences", (liste) => liste.filter(x => {
    const urg = x.urgenceCorrigee || x.urgence;
    return ["Urgent", "Critique"].includes(urg) && !x.lieeA && !["Réalisé", "Annulé", "Réalisé – à valider"].includes(x.statut);
  }).map(x => ({ id: x.id, numero: x.numero, site: x.site, local: x.local, descriptif: x.descriptif, urgence: x.urgenceCorrigee || x.urgence, dateDemande: x.dateDemande, importeMs: msDe(x.importeLe), attribueA: x.attribueA || "", action: resumeAction(x) })), callback);
}
// Nouvelles demandes (importées ou créées dans l'appli depuis 7 jours) — bandeau superviseur.
export function watchNouvellesDemandes(callback) {
  return deriverDemandes("nouvelles", (liste) => {
    const depuis = Date.now() - 7 * 86400000, limiteDate = Date.now() - 10 * 86400000;
    return liste.filter(x => msDe(x.importeLe) >= depuis && !x.lieeA && !["Réalisé", "Annulé"].includes(x.statut)
        && !(x.dateDemande && new Date(x.dateDemande + "T00:00:00").getTime() < limiteDate))
      .map(x => ({ id: x.id, numero: x.numero, site: x.site, local: x.local, descriptif: x.descriptif, urgence: x.urgenceCorrigee || x.urgence, statut: x.statut, importeMs: msDe(x.importeLe), creeDansApp: !!x.creeDansApp, attribueANom: x.attribueANom || "", action: resumeAction(x) }))
      .sort((a, b) => b.importeMs - a.importeMs);
  }, callback);
}
// Demandes déclarées réalisées par les techniciens, en attente de validation.
export function watchDemandesAValider(callback) {
  return deriverDemandes("a-valider", (liste) => liste.filter(x => x.statut === "Réalisé – à valider" && !x.lieeA).length, callback);
}
// Actions IMMÉDIATES attribuées à une personne, pas encore faites (bandeau rouge de l'accueil).
export function watchActionsImmediates(uid, callback) {
  return deriverDemandes(`immediates:${uid}`, (liste) => liste.filter(x => x.actionPour === uid && x.actionImmediate && !x.actionFaiteLe && !demandeClose(x) && !x.lieeA)
    .map(x => ({ id: x.id, numero: x.numero, site: x.site, local: x.local, actionTexte: x.actionTexte, actionPar: x.actionPar })), callback);
}
// Nouveaux messages de demandeurs (échanges Camileia) qui concernent cette personne :
// tout pour les superviseurs ; pour un technicien, ses demandes attribuées,
// ses actions et les demandes non attribuées de ses sites.
const cleSiteMsg = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
export function watchMessagesCamNonLus(uid, role, callback) {
  let liste = [], aff = {};
  const calc = () => {
    const sup = ["super_admin", "admin", "n1"].includes(role);
    const mesSites = new Set(Object.entries(aff || {}).filter(([, l]) => (l || []).includes(uid)).map(([n]) => cleSiteMsg(n)));
    callback(liste.filter(x => x.camileiaMsgNonLu && !x.lieeA && (sup || x.attribueA === uid || x.actionPour === uid || (!x.attribueA && mesSites.has(cleSiteMsg(x.site)))))
      .map(x => { const m = (x.camileiaMessages || []).slice(-1)[0] || {}; return { id: x.id, numero: x.numero, site: x.site, local: x.local, auteur: m.auteur || "", texte: String(m.texte || "").replace(/^\[Appli SMM\]\s*/, "") }; }));
  };
  const u1 = deriverDemandes("msgcam", (l) => l.filter(x => x.camileiaMsgNonLu), (l) => { liste = l; calc(); });
  let u2 = () => {};
  import("./affectations-sites-data.js").then(m => { u2 = m.watchAffectationsSites((a) => { aff = a; calc(); }); });
  return () => { try { u1?.(); } catch { /* */ } try { u2?.(); } catch { /* */ } };
}
// Actions à faire + retours non lus sur les actions que j'ai attribuées (badge de la tuile).
export function watchMesActionsDemandes(uid, callback) {
  return deriverDemandes(`mes-actions:${uid}`, (liste) => liste.filter(x => (x.actionPour === uid && !x.actionFaiteLe && !demandeClose(x)) || (x.actionParUid === uid && x.actionReponseNonLue)).length, callback);
}
// ---- Historique des demandes (qui a modifié quoi, quand, ancienne → nouvelle valeur) ----
// Une ligne par enregistrement dans la collection « demandes-historique » (jamais modifiable).
// L'écriture ne bloque jamais l'enregistrement de la demande (si elle échoue, tant pis pour la ligne).
const CHAMPS_HISTO = {
  statut: "Statut", commentaireTech: "Commentaire", intervenant: "Contact / entreprise", categorieIntervenant: "Intervenant",
  dateIntervention: "Date d'intervention", urgenceCorrigee: "Urgence", siteCorrige: "Site", descriptifCorrige: "Descriptif",
  localCorrige: "Local", attribueANom: "Attribuée à", validation: "Validation", refusMotif: "Motif du refus",
  supprimeeLe: "Suppression", supprimeeMotif: "Motif de suppression", actionTexte: "Action demandée", actionPourNom: "Action pour",
  actionFaitePar: "Action faite par", lieeANumero: "Reliée à", categoriePanne: "Catégorie",
};
const texteHisto = (v) => { if (v == null || v === "") return ""; if (typeof v === "object") { if (typeof v.toMillis === "function") return new Date(v.toMillis()).toLocaleDateString("fr-FR"); return ""; } return String(v).slice(0, 300); };
function journaliserDemande(id, avant, fields) {
  try {
    const changements = [];
    Object.keys(CHAMPS_HISTO).forEach(k => {
      if (!(k in fields)) return;
      const a = texteHisto(avant?.[k]), n = texteHisto(fields[k]);
      if (k === "supprimeeLe") { if (!!avant?.[k] !== !!fields[k]) changements.push({ champ: k, libelle: CHAMPS_HISTO[k], avant: avant?.[k] ? "supprimée" : "", apres: fields[k] ? "supprimée" : "restaurée" }); return; }
      if (a !== n) changements.push({ champ: k, libelle: CHAMPS_HISTO[k], avant: a, apres: n });
    });
    if (!changements.length || !auth.currentUser) return;
    addDoc(collection(db, "demandes-historique"), {
      demandeId: id, numero: avant?.numero || "", le: Date.now(), parUid: auth.currentUser.uid,
      par: window.__smmNom || auth.currentUser.email || "", changements,
    }).catch(e => console.warn("Historique demande non enregistré :", e?.message || e));
  } catch (e) { console.warn("Historique demande :", e); }
}
export async function lireHistoriqueDemande(id) {
  const snap = await getDocs(query(collection(db, "demandes-historique"), where("demandeId", "==", id)));
  const l = []; snap.forEach(d => l.push({ id: d.id, ...d.data() }));
  return l.sort((a, b) => (a.le || 0) - (b.le || 0));
}

export async function updateDemande(id, fields) {
  if (estTicketCamileia(id)) {
    // Ticket Camileia (test) : enregistré dans sa collection, puis renvoyé à Camileia.
    await updateDoc(doc(db, COL_CAMILEIA, id), { ...fields, dateMaj: serverTimestamp() });
    import("./camileia-retour.js").then(m => m.renvoyerVersCamileia(id, fields)).catch(e => { console.warn("Retour Camileia :", e); window.toast?.(`⚠️ Pas envoyé à Camileia : ${e?.message || e}`, "error"); });
    return;
  }
  const avantModif = docLocal("demandes", id);
  // Demande clôturée (réalisée / annulée, même en attente de validation) :
  // l'action qui y était attribuée est close en même temps.
  if (fields && fields.statut && demandeClose(fields) && !("actionFaiteLe" in fields)) {
    const d = docLocal("demandes", id);
    if (d && d.actionPour && !d.actionFaiteLe) { fields = { ...fields, actionFaiteLe: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), actionFaitePar: "Clôture de la demande" }; }
  }
  majLocale("demandes", id, { ...fields, dateMaj: Timestamp.now() }); // affichage immédiat, même hors ligne
  await updateDoc(doc(db, "demandes", id), { ...fields, dateMaj: serverTimestamp() });
  journaliserDemande(id, avantModif ? { ...avantModif } : null, fields);
  // Demande de l'appli envoyée dans Camileia (version de test) : statut / commentaire y repartent.
  // On ne se fie pas à la copie locale (elle peut ne pas avoir le lien Camileia) :
  // renvoyerVersCamileia relit la demande et ne fait rien si elle n'est pas liée.
  if (CANAL_TEST_DEM && window.__smmRole === "super_admin" && (fields.statut || fields.commentaireTech || "categoriePanne" in fields || "attribueA" in fields || fields.urgence || fields.urgenceCorrigee)) {
    import("./camileia-retour.js").then(m => m.renvoyerVersCamileia(id, fields, { collection: "demandes" })).catch(e => { console.warn("Retour Camileia :", e); window.toast?.(`⚠️ Pas envoyé à Camileia : ${e?.message || e}`, "error"); });
  }
}
export async function ajouterDemande(record) {
  await addDoc(collection(db, "demandes"), { ...record, dateMaj: serverTimestamp() });
}
export async function supprimerDemande(id) {
  await deleteDoc(doc(db, "demandes", id));
}

// ---- Renumérotation unique (déc. 2026, demandée par Valentin) ----
// Astreinte : INT-00001… dans l'ordre chronologique (date puis heure). Tournées / passages du
// planning : TRN-00001… Les fiches à la corbeille gardent leur ancien numéro préfixé « ANC- ».
// L'ancien numéro est gardé dans chaque fiche (ancienNumero) ; les liens « suite de… » et
// « appui de… » sont mis à jour. Ne peut être lancée qu'une fois.
export async function renumeroterInterventions() {
  const marque = doc(db, "config", "renumerotation-interventions");
  if ((await getDoc(marque)).exists()) throw new Error("La renumérotation a déjà été faite.");
  const snap = await getDocs(collection(db, "interventions"));
  const tous = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  const chiffres = (n) => parseInt(String(n || "").replace(/\D/g, ""), 10) || 0;
  const ordre = (a, b) => (a.date || "").localeCompare(b.date || "")
    || (a.heureAppel || a.heureDebut || "99:99").localeCompare(b.heureAppel || b.heureDebut || "99:99")
    || chiffres(a.numero) - chiffres(b.numero);
  const nouveau = new Map(); // id → numéro
  const actifs = tous.filter(i => !i.supprimeLe);
  const ast = actifs.filter(i => !estTournee(i)).sort(ordre);
  const trn = actifs.filter(estTournee).sort(ordre);
  ast.forEach((i, k) => nouveau.set(i.id, `INT-${String(k + 1).padStart(5, "0")}`));
  trn.forEach((i, k) => nouveau.set(i.id, `TRN-${String(k + 1).padStart(5, "0")}`));
  tous.filter(i => i.supprimeLe).forEach(i => nouveau.set(i.id, i.numero ? `ANC-${String(chiffres(i.numero)).padStart(5, "0")}` : ""));
  const parAncien = new Map(tous.filter(i => i.numero).map(i => [i.numero, nouveau.get(i.id)]));
  const ops = tous.map(i => {
    const maj = { numero: nouveau.get(i.id) || "", ancienNumero: i.numero || "" };
    if (i.appelOrigineNumero && parAncien.has(i.appelOrigineNumero)) maj.appelOrigineNumero = parAncien.get(i.appelOrigineNumero);
    if (i.appuiDeNumero && parAncien.has(i.appuiDeNumero)) maj.appuiDeNumero = parAncien.get(i.appuiDeNumero);
    if (typeof i.compteRendu === "string" && /intervention INT-\d{5}/.test(i.compteRendu)) maj.compteRendu = i.compteRendu.replace(/intervention (INT-\d{5})/g, (m, n) => `intervention ${parAncien.get(n) || n}`);
    return [i.id, maj];
  });
  for (let k = 0; k < ops.length; k += 400) {
    const b = writeBatch(db);
    ops.slice(k, k + 400).forEach(([id, maj]) => b.update(doc(db, "interventions", id), maj));
    await b.commit();
  }
  await setDoc(doc(db, "config", "compteur-interventions"), { dernier: ast.length, dernierTournees: trn.length }, { merge: true });
  await setDoc(marque, { fait: true, le: serverTimestamp(), par: auth.currentUser?.uid || "", astreinte: ast.length, tournees: trn.length, corbeille: tous.length - actifs.length });
  return { astreinte: ast.length, tournees: trn.length, corbeille: tous.length - actifs.length };
}
