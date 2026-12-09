// compteurs-data.js
// Relevés de compteurs (eau, gaz, électricité) par site — nouvel onglet
// indépendant "Relevé compteur". Un compteur électrique porte 4 index
// tarifaires pour les bâtiments tertiaires en Tarif Vert/Contrat Flexible :
// HPSH (Heures Pleines Saison Haute), HCSH (Heures Creuses Saison Haute),
// HPSB (Heures Pleines Saison Basse), HCSB (Heures Creuses Saison Basse)
// — à relever ensemble à chaque passage, avec une seule photo du tableau.
// Un compteur eau/gaz n'a qu'un seul index.

import { partager, ecoutePartagee } from "./ecoute-partagee.js";
import { ecouteDelta, majLocale, retirerLocal } from "./cache-delta.js";
import { db } from "./firebase-init.js";
import {
  doc, addDoc, updateDoc, getDoc, getDocs, onSnapshot, deleteDoc, serverTimestamp, deleteField,
  collection, query, where, Timestamp
} from "./firestore-compte.js";
import { getDossierUnique, saveDossier, watchSitesDossiers } from "./site-dossier-data.js";

const COMPTEURS = "compteurs";
const RELEVES = "compteurs-releves";

// 4 index tarifaires pour l'électricité (Tarif Vert/Contrat Flexible,
// bâtiments tertiaires à forte puissance souscrite) — "120/121/122/123"
// sont les codes affichés directement sur l'écran du compteur, et
// correspondent aux 4 périodes tarifaires Saison Haute (nov-mars) /
// Saison Basse (avr-oct) x Heures Pleines / Heures Creuses :
// HPSH, HCSH, HPSB, HCSB (terminologie RTE/EDF officielle pour ce type
// de contrat — vérifiée le 15/09/2026, à ne pas confondre avec
// HPH/HCH/HPE/HCE qui est la terminologie d'un autre type de contrat).
export const INDEX_ELEC = ["120", "121", "122", "123"];
export const INDEX_LABELS = {
  "120": "HPSH — Heures Pleines Saison Haute", "121": "HCSH — Heures Creuses Saison Haute",
  "122": "HPSB — Heures Pleines Saison Basse", "123": "HCSB — Heures Creuses Saison Basse",
};
// Tarif Jaune / compteur à 4 index « été / hiver » (Linky C4…) : mêmes codes
// 120/121/122/123 à l'écran, mais périodes HPH / HCH / HPE / HCE.
export const INDEX_LABELS_JAUNE = {
  "120": "HPH — Heures Pleines Hiver", "121": "HCH — Heures Creuses Hiver",
  "122": "HPE — Heures Pleines Été", "123": "HCE — Heures Creuses Été",
};
// Nom court d'un index (ex. « HPH ») pour les tableaux et graphiques.
export function codeIndex(compteur, cle) { const l = libelleIndex(compteur, cle); return l ? l.split(" — ")[0] : cle; }
export const MOIS_LABELS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];

// Clés d'index à relever (et donc à photographier) selon le compteur —
// une seule pour eau/gaz/chauffage urbain ; pour l'électricité, 1 seule
// (compteur "base", mono-index) ou les 4 index tarifaires (multi-tarif),
// selon le champ nbIndex choisi à la création de CE compteur (certains
// sites n'ont qu'un simple compteur de base, d'autres un tarif Jaune/Vert
// à 4 index, d'autres encore des index qui ne suivent aucune convention
// standard connue — d'où l'option "custom", voir indexPersonnalises).
export function clesIndex(compteur) {
  if (compteur.type === "elec" && compteur.nbIndex === "custom") {
    const liste = compteur.indexPersonnalises || [];
    return liste.length > 0 ? liste.map(i => i.cle) : ["valeur"];
  }
  if (compteur.type === "elec" && (compteur.nbIndex || 4) === 1) return ["valeur"];
  if (compteur.type === "elec") return INDEX_ELEC;
  return ["valeur"];
}

// Intitulé à afficher pour un index donné — celui personnalisé par le
// site s'il y en a un (compteur à index "custom"), sinon la convention
// standard HPSH/HCSH/HPSB/HCSB, sinon rien (index sans nom particulier).
export function libelleIndex(compteur, cle) {
  if (compteur.nbIndex === "custom") {
    const trouve = (compteur.indexPersonnalises || []).find(i => i.cle === cle);
    return trouve?.label || "";
  }
  if (compteur.conventionIndex === "jaune") return INDEX_LABELS_JAUNE[cle] || "";
  return INDEX_LABELS[cle] || "";
}

// Unité affichée pour la valeur relevée — kWh pour l'électricité et le
// chauffage urbain (facturé à l'énergie livrée), m³ pour l'eau et le gaz.
export function uniteValeur(compteur) {
  if (compteur.type === "elec" || compteur.type === "chauffage" || compteur.type === "geothermie") return "kWh";
  return "m³";
}

export function nouveauCompteur(type) {
  const noms = {
    elec: "Tableau électrique", eau: "Compteur d'eau",
    gaz: "Compteur de gaz", chauffage: "Compteur de chauffage urbain", geothermie: "Compteur géothermie",
  };
  return {
    type, // "eau" | "gaz" | "chauffage" | "elec"
    nom: noms[type] || "Compteur",
    nbIndex: type === "elec" ? 4 : 1, // pour l'élec uniquement : 1 (base) ou 4 (multi-tarif) — sans effet pour les autres types
    emplacement: "",
    emplacementAuto: true, // voir synchroniserEmplacementsCompteurs() : tant que vrai, l'emplacement suit automatiquement l'équipement correspondant du dossier de site
    frequence: "mensuel", // "mensuel" | "annuel"
    echeanceJour: 1,      // pour "annuel" uniquement : jour/mois de l'échéance chaque année
    echeanceMois: 1,
    supprimeLe: null,
    dernierReleve: null, // { at, valeurs, releveParNom } — mis en cache pour affichage rapide
  };
}

// Cherche, parmi les équipements d'un dossier de site, celui qui
// correspond le mieux à un type de compteur — utilisé à la fois pour
// suggérer nom/emplacement à la création (voir compteurs.js) et pour les
// tenir à jour automatiquement par la suite (voir
// synchroniserEmplacementsCompteurs ci-dessous). Priorité à un intitulé
// contenant à la fois "compteur" et le mot du type ; à défaut, un
// intitulé contenant juste le mot du type.
export function trouverSectionPourType(sections, type) {
  const motsType = {
    eau: ["eau"], gaz: ["gaz"], elec: ["électri", "electri", "linky"],
    chauffage: ["chauffage", "urbain", "cpcu", "sous-station", "sous station"],
    geothermie: ["géotherm", "geotherm", "pompe à chaleur", "pac"],
  }[type] || [];
  const contientMotType = (titre) => motsType.some(m => titre.includes(m));
  let match = (sections || []).find(s => {
    const t = (s.titre || "").toLowerCase();
    return t.includes("compteur") && contientMotType(t);
  });
  if (!match) match = (sections || []).find(s => contientMotType((s.titre || "").toLowerCase()));
  return match || null;
}

// À appeler après l'enregistrement d'un dossier de site (voir
// site-dossier.js) : si un compteur a été créé avant que la fiche du
// dossier ne soit complétée (ou que son emplacement n'ait jamais été
// personnalisé manuellement), met à jour son emplacement pour qu'il
// reprenne celui — désormais renseigné ou modifié — de l'équipement
// correspondant. Ne touche jamais un compteur dont l'emplacement a été
// modifié à la main (emplacementAuto === false).
export async function synchroniserEmplacementsCompteurs(dossierId, sections) {
  const q = query(collection(db, COMPTEURS), where("dossierId", "==", dossierId));
  const snap = await getDocs(q);
  for (const d of snap.docs) {
    const c = d.data();
    if (c.supprimeLe || c.emplacementAuto === false) continue;
    const match = trouverSectionPourType(sections, c.type);
    const nouvelEmplacement = match?.emplacement || "";
    if (nouvelEmplacement && nouvelEmplacement !== c.emplacement) {
      await updateDoc(doc(db, COMPTEURS, d.id), { emplacement: nouvelEmplacement, majLe: serverTimestamp() });
    }
  }
}

const TITRE_SECTION_PAR_TYPE = {
  eau: "Compteur d'eau", gaz: "Compteur de gaz",
  elec: "Compteur électrique (Linky)", chauffage: "Compteur de chauffage urbain", geothermie: "Compteur géothermie",
};

// À appeler juste après la création d'un nouveau compteur (voir
// compteurs.js) : si le dossier de site de ce compteur n'a encore aucun
// équipement correspondant au type créé (eau/gaz/élec/chauffage), en
// ajoute un automatiquement — coché "Concerné" — à la liste des
// équipements & organes techniques du dossier, pour que le compteur
// apparaisse aussi là-bas sans ressaisie manuelle. Ne fait rien si une
// section correspondante existe déjà (pour ne jamais créer de doublon).
export async function creerSectionDossierPourCompteur(dossierId, type, nomCompteur) {
  if (!dossierId) return false;
  const dossier = await getDossierUnique(dossierId);
  if (!dossier) return false;
  const sections = dossier.sections || [];
  if (trouverSectionPourType(sections, type)) return false; // déjà couvert, rien à faire
  const nouvellesSections = [
    ...sections,
    { titre: nomCompteur || TITRE_SECTION_PAR_TYPE[type] || "Compteur", concerne: true, emplacement: "", procedure: "", photos: [] },
  ];
  await saveDossier(dossierId, { ...dossier, sections: nouvellesSections });
  return true;
}

const JOURS_TOLERANCE_MENSUEL = 32; // au-delà, un relevé mensuel est considéré "en retard"

// Date de la dernière échéance déjà passée pour un compteur "annuel" (le
// jour/mois configuré, cette année s'il est déjà passé, sinon l'an
// dernier). Sert de référence : si le dernier relevé est antérieur à
// cette date, l'échéance la plus récente n'a pas été honorée.
function derniereEcheanceAnnuelle(compteur) {
  const now = new Date();
  const jour = compteur.echeanceJour || 1;
  const mois = (compteur.echeanceMois || 1) - 1; // Date() : mois 0-indexé
  let echeance = new Date(now.getFullYear(), mois, jour);
  if (echeance > now) echeance = new Date(now.getFullYear() - 1, mois, jour);
  return echeance;
}

// Un compteur est "en retard" si :
// - fréquence mensuelle : aucun relevé depuis plus de ~32 jours ;
// - fréquence annuelle : l'échéance (jour/mois) la plus récente est
//   passée sans qu'un relevé n'ait été fait depuis.
export function estEnRetard(compteur) {
  // « Sur demande » : jamais de relance, sauf pendant un relevé en masse lancé par un admin
  // (à relever tant qu'il n'a pas été relevé depuis le lancement).
  if (compteur.frequence === "demande") {
    if (!compteur.campagneLe) return false;
    return !compteur.dernierReleve?.at || compteur.dernierReleve.at < compteur.campagneLe;
  }
  // Période de chauffe : relevé mensuel seulement pour les mois de la chauffe (+ relevé de départ le mois d'avant).
  if (compteur.frequence === "chauffe" && !enPeriodeChauffe(compteur)) return false;
  if (compteur.frequence === "annuel") {
    if (!compteur.dernierReleve?.at) return true;
    return compteur.dernierReleve.at < derniereEcheanceAnnuelle(compteur).getTime();
  }
  // Mensuel : le relevé doit être fait entre le 27 et le 3 du mois suivant.
  // Pendant la période : « à relever » tant qu'il n'est pas fait ; après
  // la période : « en retard » s'il n'a pas été fait depuis son ouverture.
  if (!compteur.dernierReleve?.at) return true;
  return compteur.dernierReleve.at < debutComptageReleve();
}

// À partir de quand un relevé compte pour le mois que la période en cours clôture : dès le 16 de ce mois
// (même règle que le rattachement des relevés à un mois). Un relevé fait le 26/11, juste avant l'ouverture
// de la période du 27, compte donc bien pour novembre et le compteur n'apparaît pas « à relever ».
export function debutComptageReleve(d = new Date()) {
  const deb = fenetreReleve(d).debut;
  return new Date(deb.getFullYear(), deb.getMonth(), JOUR_BASCULE).getTime();
}

// Période de relevé mensuelle : du 27 au 3 du mois suivant (inclus).
// Renvoie la période en cours si elle est ouverte, sinon la dernière.
export function fenetreReleve(d = new Date()) {
  const y = d.getFullYear(), m = d.getMonth();
  const debut = d.getDate() >= 27 ? new Date(y, m, 27) : new Date(y, m - 1, 27);
  const fin = new Date(debut.getFullYear(), debut.getMonth() + 1, 3, 23, 59, 59, 999);
  const ouverte = d >= debut && d <= fin;
  const prochaine = ouverte ? null : new Date(y, m, 27);
  const f = (x) => x.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
  return { debut, fin, ouverte, prochaine, libelle: `du ${f(debut)} au ${f(fin)}`, libelleProchaine: prochaine ? `du ${f(prochaine)} au ${f(new Date(y, m + 1, 3))}` : "" };
}
// Mot affiché pour un compteur non relevé : pendant la période « à relever », après « en retard ».
export const motRetard = () => (fenetreReleve().ouverte ? "à relever" : "en retard");

// Mois (1-12) que clôt la période de relevé en cours (période du 27/11 au 03/12 → novembre).
const moisClos = (d = new Date()) => fenetreReleve(d).debut.getMonth() + 1;
// Le compteur « période de chauffe » doit-il être relevé pour ce mois ? Mois de la chauffe, plus le mois
// d'avant (relevé de départ). Ex. octobre → mai : relevés fin septembre, fin octobre… fin mai.
export function enPeriodeChauffe(compteur, d = new Date()) {
  const deb = compteur.chauffeDebut || 10, fin = compteur.chauffeFin || 5;
  const depart = deb === 1 ? 12 : deb - 1, m = moisClos(d);
  return depart <= fin ? (m >= depart && m <= fin) : (m >= depart || m <= fin);
}

export function prochaineEcheanceLabel(compteur) {
  if (compteur.frequence === "chauffe") {
    const nom = (i) => MOIS_LABELS[(i || 1) - 1]?.toLowerCase();
    return `chaque mois du 27 au 3, pendant la chauffe (${nom(compteur.chauffeDebut || 10)} → ${nom(compteur.chauffeFin || 5)})${enPeriodeChauffe(compteur) ? "" : " — hors période"}`;
  }
  if (compteur.frequence === "demande") return compteur.campagneLe ? `relevé en masse demandé le ${new Date(compteur.campagneLe).toLocaleDateString("fr-FR")}` : "sur demande (pas de relevé mensuel)";
  if (compteur.frequence === "annuel") {
    return `chaque année le ${String(compteur.echeanceJour || 1).padStart(2, "0")}/${String(compteur.echeanceMois || 1).padStart(2, "0")}`;
  }
  return "chaque mois du 27 au 3";
}

// Liste ponctuelle des dossiers de site ayant les compteurs activés —
// utilisée par l'écran principal du nouvel onglet.
export async function listerSitesAvecCompteurs() {
  // QUOTA : depuis l'écoute partagée des fiches de site (déjà chargée par l'accueil).
  const dossiers = await premiereValeur(watchSitesDossiers);
  return dossiers.filter(d => d.compteursActifs === true && !d.supprimeLe)
    .map(d => ({ id: d.id, nom: d.nom, association: d.association || "", groupe: d.groupe || "" }))
    .sort((a, b) => (a.nom || "").localeCompare(b.nom || ""));
}

// Liste ponctuelle de tous les compteurs, tous sites confondus.
export async function listerTousLesCompteurs() {
  // QUOTA : depuis la copie locale des compteurs (cache-delta) au lieu de
  // relire toute la collection à chaque ouverture de la tuile / scan de QR.
  return (await premiereValeur(watchCompteursBruts)).filter(c => !c.supprimeLe);
}
// Liste des compteurs tenue à jour en direct (copie locale).
// Seulement les compteurs des sites dont les compteurs sont activés (comme la tuile Compteurs) : un site
// retiré des relevés (« compteurs activés » décoché) ne doit plus apparaître ni compter nulle part
// (écran atelier, badges, nouvel accueil, tableau de bord).
const watchCompteursActifsBrut = (emettre) => {
  let l = null, actifs = null;
  const envoyer = () => { if (!l) return; const ok = l.filter(c => !c.supprimeLe); emettre(actifs ? ok.filter(c => actifs.has(c.dossierId)) : ok); };
  watchCompteursBruts((v) => { l = v || []; envoyer(); });
  watchSitesDossiers((d) => { actifs = new Set((d || []).filter(x => x.compteursActifs === true && !x.supprimeLe).map(x => x.id)); envoyer(); });
};
const watchCompteursActifs = partager("compteurs-actifs", watchCompteursActifsBrut);
export function watchCompteursListe(callback) { return watchCompteursActifs((l) => callback(l || [])); }
const premiereValeur = (watch) => new Promise((ok) => { let u = null, fini = false; u = watch((v) => { if (fini) return; fini = true; setTimeout(() => u && u(), 0); ok(v); }); });
// Relevés de compteurs : copie locale (champ createdAt en ms).
export const watchRelevesCompteurs = (cb) => ecoutePartagee("releves-compteurs", ecouteDelta({ cle: RELEVES_CACHE, col: RELEVES, champs: ["createdAt", "majLeMs"], numerique: true }), cb);
// v2 : une relecture complète pour rattraper les relevés déjà corrigés ; ensuite
// une correction pose « majLeMs » et arrive sur tous les appareils.
const RELEVES_CACHE = "releves-compteurs-v3"; // v3 : relecture pour rattraper les relevés antidatés

export async function creerCompteur(dossierId, dossierNom, compteur) {
  const ref = await addDoc(collection(db, COMPTEURS), { dossierId, dossierNom, ...compteur, majLe: serverTimestamp() });
  majLocale("compteurs", ref.id, { dossierId, dossierNom, ...compteur, majLe: Timestamp.now() });
  return ref.id;
}

export async function modifierCompteur(id, fields) {
  majLocale("compteurs", id, { ...fields, majLe: Timestamp.now() });
  await updateDoc(doc(db, COMPTEURS, id), { ...fields, majLe: serverTimestamp() });
}

export async function envoyerCompteurCorbeille(id) {
  majLocale("compteurs", id, { supprimeLe: Timestamp.now(), majLe: Timestamp.now() });
  await updateDoc(doc(db, COMPTEURS, id), { supprimeLe: Timestamp.now(), majLe: serverTimestamp() });
}

// Liste ponctuelle des compteurs actuellement à la corbeille — utilisée
// par l'écran Administration > Corbeille.
export async function listerCompteursCorbeille() {
  const snap = await getDocs(collection(db, COMPTEURS));
  const list = [];
  snap.forEach((d) => { if (d.data().supprimeLe) list.push({ id: d.id, nom: d.data().nom, dossierNom: d.data().dossierNom, supprimeLe: d.data().supprimeLe }); });
  return list;
}

export async function restaurerCompteur(id) {
  majLocale("compteurs", id, { supprimeLe: null, majLe: Timestamp.now() });
  await updateDoc(doc(db, COMPTEURS, id), { supprimeLe: deleteField(), majLe: serverTimestamp() });
}

// Suppression définitive et irréversible : le compteur ET tout son
// historique de relevés associé (sinon des relevés orphelins, sans
// compteur correspondant, resteraient indéfiniment dans la base).
export async function purgerCompteurDefinitivement(id) {
  const q = query(collection(db, RELEVES), where("compteurId", "==", id));
  const snap = await getDocs(q);
  await Promise.all(snap.docs.map((d) => deleteDoc(doc(db, RELEVES, d.id))));
  await deleteDoc(doc(db, COMPTEURS, id));
}

// Un seul compteur, pour le lien direct par QR (ouvre l'écran de relevé
// sans avoir à charger toute la liste des sites).
export async function getCompteurUnique(id) {
  const snap = await getDoc(doc(db, COMPTEURS, id));
  if (!snap.exists() || snap.data().supprimeLe) return null;
  return { id: snap.id, ...snap.data() };
}

// Enregistre un relevé (historique) et met à jour le cache "dernier
// relevé" sur le compteur lui-même, pour un affichage rapide sans avoir
// à interroger l'historique à chaque fois. `photos` est un objet avec
// les mêmes clés que `valeurs` (HPSH/HCSH/HPSB/HCSB pour l'électricité,
// "valeur" pour eau/gaz) — une photo par index relevé, l'écran d'un
// compteur multi-tarif n'affichant souvent qu'un seul index à la fois.
// `dateAntidatee` (optionnel, en ms) permet à un superviseur/admin de
// saisir un relevé à une date passée (ex. oublié la semaine dernière) —
// réservé aux éditeurs côté interface ET côté règles Firestore, un
// technicien ne pouvant enregistrer qu'à la date/heure du moment.
export async function enregistrerReleve(compteur, valeurs, photos, user, dateAntidatee = null, illisibles = {}, anomalie = []) {
  const at = dateAntidatee || Date.now();
  // majLeMs : un relevé ANTIDATÉ (createdAt dans le passé) doit quand même
  // arriver dans la copie locale des autres appareils (stats, schéma).
  const ref = await addDoc(collection(db, RELEVES), {
    majLeMs: Date.now(),
    compteurId: compteur.id,
    dossierId: compteur.dossierId,
    dossierNom: compteur.dossierNom,
    type: compteur.type,
    nomCompteur: compteur.nom,
    valeurs,
    illisibles, // { [clé]: true } — index relevé comme illisible (buée, cadran cassé…) plutôt qu'une vraie valeur
    photos, // { [clé]: { itemId, name } }
    releveParUid: user?.uid || null,
    releveParNom: user?.nom || user?.email || "Inconnu",
    createdAt: at,
    saisiHorsDate: !!dateAntidatee,
    ...(anomalie && anomalie.length ? { anomalie } : {}), // validé malgré l'avertissement → « ⚠️ à vérifier »
  });
  majLocale(RELEVES_CACHE, ref.id, { compteurId: compteur.id, dossierId: compteur.dossierId, dossierNom: compteur.dossierNom, type: compteur.type, nomCompteur: compteur.nom, valeurs, illisibles, photos, releveParNom: user?.nom || user?.email || "Inconnu", createdAt: at, saisiHorsDate: !!dateAntidatee, ...(anomalie && anomalie.length ? { anomalie } : {}), majLeMs: Date.now() });
  // Relevé ANTIDATÉ plus ancien que le dernier relevé connu (ex. octobre saisi après novembre) : il rejoint
  // l'historique mais ne remplace PAS le « dernier relevé » du compteur (avant : le compteur affichait la vieille date).
  if (compteur.dernierReleve?.at && at < compteur.dernierReleve.at) return;
  majLocale("compteurs", compteur.id, { dernierReleve: { at, valeurs, photos, illisibles, releveParNom: user?.nom || user?.email || "Inconnu", majLe: Timestamp.now() } });
  await updateDoc(doc(db, COMPTEURS, compteur.id), {
    dernierReleve: {
      at, valeurs, photos, illisibles,
      releveParNom: user?.nom || user?.email || "Inconnu",
      majLe: serverTimestamp(), // repère pour la copie locale (cache-delta)
    },
  });
}

// Remet le « dernier relevé » d'un compteur en accord avec son historique (le relevé le plus récent).
// Répare les compteurs abîmés par l'ancien comportement des relevés antidatés. Renvoie true si corrigé.
export async function reparerDernierReleve(compteur, historique) {
  const dernier = historique?.[0];
  if (!dernier || (compteur.dernierReleve?.at || 0) === (dernier.createdAt || 0)) return false;
  const dr = { at: dernier.createdAt, valeurs: dernier.valeurs, photos: dernier.photos || null, illisibles: dernier.illisibles || {}, releveParNom: dernier.releveParNom };
  majLocale("compteurs", compteur.id, { dernierReleve: { ...dr, majLe: Timestamp.now() } });
  await updateDoc(doc(db, COMPTEURS, compteur.id), { dernierReleve: { ...dr, majLe: serverTimestamp() }, majLe: serverTimestamp() });
  return true;
}

// Historique complet d'un compteur, du plus récent au plus ancien.
export async function listerHistoriqueCompteur(compteurId) {
  const q = query(collection(db, RELEVES), where("compteurId", "==", compteurId));
  const snap = await getDocs(q);
  const list = [];
  snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
  return list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

// Supprime UN relevé individuel de l'historique (ex. essai/test) —
// réservé au Super Admin par les règles Firestore, l'historique n'étant
// normalement jamais modifiable (intégrité). Si le relevé supprimé était
// le plus récent, recalcule et remet à jour le cache "dernierReleve" du
// compteur à partir de ce qu'il reste, pour ne pas laisser un affichage
// périmé sur la liste/l'historique.
export async function supprimerReleve(compteurId, releveId) {
  await deleteDoc(doc(db, RELEVES, releveId));
  retirerLocal(RELEVES_CACHE, releveId);
  const restant = await listerHistoriqueCompteur(compteurId); // déjà trié du plus récent au plus ancien
  const dernier = restant[0];
  majLocale("compteurs", compteurId, { dernierReleve: dernier ? { at: dernier.createdAt, valeurs: dernier.valeurs, photos: dernier.photos || null, illisibles: dernier.illisibles || {}, releveParNom: dernier.releveParNom, majLe: Timestamp.now() } : null });
  await updateDoc(doc(db, COMPTEURS, compteurId), {
    dernierReleve: dernier ? { at: dernier.createdAt, valeurs: dernier.valeurs, photos: dernier.photos || null, illisibles: dernier.illisibles || {}, releveParNom: dernier.releveParNom, majLe: serverTimestamp() } : null,
    majLe: serverTimestamp(),
  });
}

// Corrige UN relevé (valeur(s) et/ou date) après une erreur de saisie —
// Super Admin uniquement (règles Firestore). Garde une trace : anciennes
// valeurs/date, qui a corrigé et quand. Remet à jour « dernierReleve ».
export async function modifierReleve(compteurId, releve, valeurs, at, user, illisibles = releve.illisibles || {}, extra = {}) {
  const maj = {
    ...extra, valeurs, illisibles, createdAt: at, majLeMs: Date.now(),
    corrige: { le: Date.now(), par: user?.nom || user?.email || "Inconnu", avant: { valeurs: releve.valeurs || {}, illisibles: releve.illisibles || {}, createdAt: releve.createdAt || null } },
  };
  if (at !== releve.createdAt) maj.saisiHorsDate = true;
  await updateDoc(doc(db, RELEVES, releve.id), maj);
  majLocale(RELEVES_CACHE, releve.id, maj);
  await majDernierReleve(compteurId);
}

// « Dernier relevé » du compteur = le plus récent qui n'est pas refusé.
async function majDernierReleve(compteurId) {
  const restant = (await listerHistoriqueCompteur(compteurId)).filter(r => r.decision?.statut !== "refuse");
  const dernier = restant[0];
  const dr = dernier ? { at: dernier.createdAt, valeurs: dernier.valeurs, photos: dernier.photos || null, illisibles: dernier.illisibles || {}, releveParNom: dernier.releveParNom } : null;
  majLocale("compteurs", compteurId, { dernierReleve: dr ? { ...dr, majLe: Timestamp.now() } : null });
  await updateDoc(doc(db, COMPTEURS, compteurId), { dernierReleve: dr ? { ...dr, majLe: serverTimestamp() } : null, majLe: serverTimestamp() });
}

// Décision du responsable sur un relevé douteux (Super Admin, règles Firestore) :
// « accepte » = le relevé est juste (compté, même s'il recule : compteur remplacé) ;
// « refuse » = erreur, ignoré dans tous les calculs (gardé barré dans l'historique).
export async function deciderReleve(compteurId, releve, statut, user) {
  const maj = { decision: { statut, le: Date.now(), par: user?.nom || user?.email || "Inconnu" }, majLeMs: Date.now() };
  await updateDoc(doc(db, RELEVES, releve.id), maj);
  majLocale(RELEVES_CACHE, releve.id, maj);
  await majDernierReleve(compteurId);
}

// Écart entre deux relevés, index par index (utilisé pour "+142 m³
// depuis le dernier relevé" et pour la détection d'anomalie). Renvoie
// null pour un index si l'une des deux valeurs est absente/invalide, ou
// si le résultat est négatif (compteur qui recule — traité séparément
// comme anomalie, pas comme une consommation).
export function calculerEcarts(valeursRecentes, valeursPrecedentes) {
  if (!valeursPrecedentes) return null;
  const ecarts = {};
  for (const cle of Object.keys(valeursRecentes)) {
    const recent = parseFloat(valeursRecentes[cle]);
    const precedent = parseFloat(valeursPrecedentes[cle]);
    if (isNaN(recent) || isNaN(precedent)) { ecarts[cle] = null; continue; }
    ecarts[cle] = recent - precedent;
  }
  return ecarts;
}

// Repère les anomalies avant l'enregistrement d'un relevé : valeur en
// baisse (impossible sur un compteur cumulatif, sauf remplacement du
// compteur) ou hausse anormalement plus forte que la moyenne récente
// (fuite, dérive...). `historiqueRecent` = quelques derniers relevés
// (du plus récent au plus ancien, voir listerHistoriqueCompteur), utilisé
// pour établir une moyenne de référence. Renvoie un tableau de messages
// (vide = rien d'anormal détecté).
export function detecterAnomalies(compteur, nouvellesValeurs, historiqueRecent = []) {
  const precedents = historiqueRecent.length ? historiqueRecent : (compteur.dernierReleve ? [{ valeurs: compteur.dernierReleve.valeurs, createdAt: compteur.dernierReleve.at }] : []);
  return anomaliesReleve(compteur, { valeurs: nouvellesValeurs, createdAt: Date.now() }, precedents);
}

// Anomalies d'un relevé par rapport aux relevés précédents (du plus récent au plus ancien) :
//  • index en baisse (impossible sauf remplacement du compteur) ;
//  • consommation PAR JOUR plus de 2,5 fois supérieure à l'habitude. Pour un compteur à plusieurs index, on
//    compare le TOTAL des index : le passage saison basse → saison haute déplace la consommation d'un index
//    à l'autre sans que ce soit une anomalie.
export function anomaliesReleve(compteur, releve, precedents = []) {
  const messages = [], cles = clesIndex(compteur), multi = cles.length > 1;
  const prec = precedents[0];
  if (!prec) return messages;
  const v = (r, k) => r.illisibles?.[k] ? null : nombre(r.valeurs?.[k]);
  cles.forEach(k => {
    const a = v(prec, k), b = v(releve, k);
    if (a !== null && b !== null && b < a) messages.push(`${multi ? k + " : " : ""}la nouvelle valeur (${b}) est inférieure au relevé précédent (${a}) — normalement impossible sauf remplacement du compteur.`);
  });
  if (messages.length) return messages;
  const rythme = (r2, r1) => { // consommation par jour entre deux relevés (index lisibles sur les deux)
    let tot = 0, ok = false;
    cles.forEach(k => { const a = v(r1, k), b = v(r2, k); if (a !== null && b !== null) { tot += b - a; ok = true; } });
    const jours = Math.max(1, ((r2.createdAt || 0) - (r1.createdAt || 0)) / JOUR_MS);
    return ok && tot >= 0 ? { parJour: tot / jours, tot, jours } : null;
  };
  const actuel = rythme(releve, prec);
  if (!actuel) return messages;
  const habit = [];
  for (let i = 0; i < Math.min(6, precedents.length - 1); i++) { const x = rythme(precedents[i], precedents[i + 1]); if (x && x.parJour > 0) habit.push(x.parJour); }
  if (habit.length < 2) return messages;
  const moy = habit.reduce((a, b) => a + b, 0) / habit.length;
  if (actuel.parJour > moy * 2.5 && actuel.tot - moy * actuel.jours > 5) {
    const u = uniteValeur(compteur);
    messages.push(`consommation de ${Math.round(actuel.parJour)} ${u}/jour${multi ? " (tous index)" : ""} depuis le relevé précédent, contre ${Math.round(moy)} ${u}/jour habituellement — vérifie une fuite ou une erreur de saisie.`);
  }
  return messages;
}

// QR encodant un lien direct vers l'écran de relevé de ce compteur —
// scanné avec l'appareil photo normal du téléphone (hors appli), ça
// ouvre directement le bon formulaire.
export function qrPayloadForCompteur(compteurId) {
  return `https://service-maintenance-et-menage.web.app/app.html?compteurrelever=${compteurId}`;
}

// Nombre de compteurs "en retard", tous sites confondus — flux temps
// réel utilisé pour le badge de la tuile "Relevé compteur" sur l'écran
// d'accueil, sans avoir à ouvrir l'onglet.
export const watchCompteursAlertCount = partager("compteurs-alertes", watchCompteursAlertCountBrut);
// Une seule écoute de la collection compteurs pour le total ET les alertes.
// Copie sur l'appareil + seuls les compteurs modifiés sont relus (cache-delta.js).
const watchCompteursBruts = partager("compteurs-bruts", ecouteDelta({ cle: "compteurs", col: COMPTEURS, champs: ["majLe", "dernierReleve.majLe"] }));
function watchCompteursAlertCountBrut(callback) {
  return watchCompteursActifs((l) => callback(l ? l.filter(c => estEnRetard(c)).length : 0));
}

// Consommation par mois calendaire sur les N derniers mois (12 par
// défaut), pour un index donné — utilisée pour le graphique en bâtons
// (préféré à une courbe brute des index). Pour chaque mois, on prend la
// dernière valeur connue avant la fin du mois moins la dernière valeur
// connue avant son début ; un mois sans donnée suffisante renvoie null
// plutôt que 0 (pour ne pas laisser croire à une consommation nulle).

// Mois de relevé : un relevé fait du 27 au 3 clôture le mois qui se termine (le relevé du 2 novembre est celui
// d'OCTOBRE) — et un relevé fait EN RETARD, jusqu'au 15, compte encore pour le mois précédent. Les mois de
// consommation vont donc du 16 au 16 (relevé du 16 au 31 → ce mois-ci ; du 1er au 15 → mois précédent).
export const JOUR_BASCULE = 16;
// La consommation d'un mois est calculée sur le mois CALENDAIRE (du 1er au 1er), à partir de la date réelle
// des relevés : l'index est interpolé au 1er du mois entre les deux relevés qui l'encadrent (ex. relevés du
// 02/11 et du 01/12 → novembre = 29 jours mesurés ramenés aux 30 jours de novembre).
export const debutMoisReleve = (y, m) => new Date(y, m, 1);
// Mois auquel un relevé est rattaché (relevé du 01/12 → novembre ; du 27/11 → novembre ; du 20/11 → novembre).
export const moisDuReleve = (ms) => moisReleveCourant(new Date(ms));
const JOUR_MS = 86400000;
// Au-delà du premier / dernier relevé, on prolonge au plus 16 jours : un relevé fait jusqu'au 15 compte encore pour le mois
// précédent (ex. relevé d'août fait le 12 septembre → la consommation de septembre démarre quand même au 1er).
const EXTRAPOLATION_MAX = 16 * JOUR_MS;
const nombre = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
// Points [date, valeur] d'un index, dans l'ordre chronologique (relevés illisibles exclus).
export function pointsIndex(releves, cle) {
  return [...releves].filter(r => !r.illisibles?.[cle]).map(r => [r.createdAt || 0, nombre(r.valeurs?.[cle])])
    .filter(([t, v]) => t && v !== null).sort((a, b) => a[0] - b[0]);
}
// Valeur de l'index à un instant donné : interpolée entre les deux relevés qui l'encadrent, ou prolongée
// (10 jours maximum) au rythme de l'intervalle voisin avant le premier / après le dernier relevé.
export function valeurIndexA(pts, ms) {
  if (pts.length < 2) return pts.length === 1 && pts[0][0] === ms ? pts[0][1] : null;
  const n = pts.length;
  const lin = ([ta, va], [tb, vb]) => tb === ta ? vb : va + (vb - va) * (ms - ta) / (tb - ta);
  if (ms <= pts[0][0]) return pts[0][0] - ms > EXTRAPOLATION_MAX ? null : lin(pts[0], pts[1]);
  if (ms >= pts[n - 1][0]) return ms - pts[n - 1][0] > EXTRAPOLATION_MAX ? null : lin(pts[n - 2], pts[n - 1]);
  for (let i = 1; i < n; i++) if (ms <= pts[i][0]) return lin(pts[i - 1], pts[i]);
  return null;
}
// Consommation d'un index entre deux instants (null si les relevés ne couvrent pas la période).
export function consoIndexPeriode(pts, t0, t1) {
  const a = valeurIndexA(pts, t0), b = valeurIndexA(pts, t1);
  return a === null || b === null || b < a ? null : b - a; // index en baisse = erreur de saisie : rien plutôt qu'un faux 0
}
// Consommation du mois calendaire auquel un relevé est rattaché, index par index (+ total).
// Consommation d'un mois = relevé du mois − relevé du mois d'avant (deux index identiques = 0, sans calcul sur les
// dates). Si le mois d'avant n'a pas été relevé, on revient au calcul sur les dates réelles (mois calendaire).
const indexOuNull = (r, k) => (r?.illisibles?.[k] ? null : nombre(r?.valeurs?.[k]));
const cleMoisMs = (ms) => { const m = moisDuReleve(ms); return m.getFullYear() * 12 + m.getMonth(); };
function releveDuMois(releves, cle) { // dernier relevé rattaché à ce mois
  let best = null;
  for (const r of releves) if (r.createdAt && cleMoisMs(r.createdAt) === cle && (!best || r.createdAt > best.createdAt)) best = r;
  return best;
}
function consoParDifference(cles, releves, cleM) {
  const r = releveDuMois(releves, cleM), p = releveDuMois(releves, cleM - 1);
  if (!r || !p) return null;
  const parCle = {}; let total = 0, ok = false;
  cles.forEach(k => { const a = indexOuNull(p, k), b = indexOuNull(r, k); const c = a === null || b === null || b < a ? null : b - a; parCle[k] = c; if (c !== null) { total += c; ok = true; } });
  return ok ? { parCle, total } : null;
}
export function consoMoisDuReleve(compteur, releves, releve) {
  const m = moisDuReleve(releve.createdAt), t0 = new Date(m.getFullYear(), m.getMonth(), 1).getTime(), t1 = new Date(m.getFullYear(), m.getMonth() + 1, 1).getTime();
  const jours = Math.round((t1 - t0) / JOUR_MS), cleM = m.getFullYear() * 12 + m.getMonth();
  // Le relevé affiché est bien celui du mois (le dernier rattaché à ce mois) : simple différence.
  if (releveDuMois(releves, cleM) === releve) { const d = consoParDifference(clesIndex(compteur), releves, cleM); if (d) return { mois: m, ...d, jours, difference: true }; }
  const parCle = {}; let total = 0, ok = false;
  clesIndex(compteur).forEach(k => { const c = consoIndexPeriode(pointsIndex(releves, k), t0, t1); parCle[k] = c; if (c !== null) { total += c; ok = true; } });
  return { mois: m, parCle, total: ok ? total : null, jours };
}
// Mois de relevé « en cours » (1er jour du mois) : jusqu'au 15 novembre, on est encore sur octobre.
export const moisReleveCourant = (d = new Date()) => d.getDate() < JOUR_BASCULE ? new Date(d.getFullYear(), d.getMonth() - 1, 1) : new Date(d.getFullYear(), d.getMonth(), 1);

export function consommationMensuelle(releves, cle, nbMois = 12) {
  const pts = pointsIndex(releves, cle);
  const maintenant = moisReleveCourant();
  const mois = [];
  for (let i = nbMois - 1; i >= 0; i--) {
    const debut = debutMoisReleve(maintenant.getFullYear(), maintenant.getMonth() - i);
    const fin = debutMoisReleve(maintenant.getFullYear(), maintenant.getMonth() - i + 1);
    const d = consoParDifference([cle], releves, debut.getFullYear() * 12 + debut.getMonth());
    const conso = d && d.parCle[cle] !== undefined ? d.parCle[cle] : consoIndexPeriode(pts, debut.getTime(), fin.getTime());
    mois.push({ label: debut.toLocaleDateString("fr-FR", { month: "short", year: "2-digit" }), valeur: conso === null ? null : Math.round(conso) });
  }
  return mois;
}

// Historique complet, tous compteurs confondus — pour le tableau de
// bord global (consommation agrégée par type, comparaison entre sites).
// Un seul aller-retour Firestore plutôt qu'une requête par compteur.
export async function listerTousLesReleves() {
  // QUOTA : copie locale des relevés (seuls les nouveaux sont relus).
  return [...(await premiereValeur(watchRelevesCompteurs))];
}

// Valeur totale d'un compteur (somme de tous ses index — utile pour un
// compteur électrique multi-tarif où la "consommation" globale est la
// somme des 4 index) à un instant donné, à partir de son historique
// trié chronologiquement. Renvoie null si aucun relevé chiffré avant
// cet instant (un relevé entièrement "illisible" ne compte pas).
function valeurTotaleAvant(relevesChrono, cles, ms) {
  let derniere = null;
  for (const r of relevesChrono) {
    if ((r.createdAt || 0) >= ms) break;
    let total = 0, ok = false;
    cles.forEach(k => { const v = parseFloat(r.valeurs?.[k]); if (!isNaN(v)) { total += v; ok = true; } });
    if (ok) derniere = total;
  }
  return derniere;
}

// Consommation mensuelle agrégée sur les N derniers mois, additionnée
// sur tous les compteurs d'un même type (ex. tous les compteurs d'eau
// du groupe) — même principe que consommationMensuelle() mais toutes
// installations confondues, pour une vue d'ensemble plutôt que
// compteur par compteur.
export function consommationMensuelleAgregee(compteurs, tousReleves, nbMois = 12) {
  const maintenant = moisReleveCourant();
  const mois = [];
  for (let i = nbMois - 1; i >= 0; i--) {
    mois.push({
      debut: debutMoisReleve(maintenant.getFullYear(), maintenant.getMonth() - i),
      fin: debutMoisReleve(maintenant.getFullYear(), maintenant.getMonth() - i + 1),
      label: new Date(maintenant.getFullYear(), maintenant.getMonth() - i, 1).toLocaleDateString("fr-FR", { month: "short", year: "2-digit" }),
    });
  }
  const totaux = mois.map(() => 0);
  const compteursAvecDonnees = mois.map(() => 0); // pour ne pas laisser croire à 0 si aucun compteur n'a de données ce mois-là
  compteurs.forEach(compteur => {
    const cles = clesIndex(compteur);
    const releves = tousReleves.filter(r => r.compteurId === compteur.id);
    if (releves.length === 0) return;
    const ptsCles = cles.map(k => pointsIndex(releves, k));
    mois.forEach((m, i) => {
      let tot = 0, ok = false;
      ptsCles.forEach(pts => { const c = consoIndexPeriode(pts, m.debut.getTime(), m.fin.getTime()); if (c !== null) { tot += c; ok = true; } });
      if (ok) { totaux[i] += tot; compteursAvecDonnees[i]++; }
    });
  });
  return { labels: mois.map(m => m.label), valeurs: totaux.map((v, i) => compteursAvecDonnees[i] > 0 ? v : null) };
}

// Consommation totale d'un compteur sur les derniers `jours` jours
// (ex. 30, 365) — pour classer les sites les plus consommateurs.
// Renvoie null si l'historique ne couvre pas assez loin pour comparer.
export function consommationRecente(compteur, tousReleves, jours) {
  const cles = clesIndex(compteur);
  const relevesChrono = tousReleves.filter(r => r.compteurId === compteur.id).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (relevesChrono.length === 0) return null;
  const maintenant = Date.now();
  const avant = valeurTotaleAvant(relevesChrono, cles, maintenant - jours * 24 * 3600 * 1000);
  const apres = valeurTotaleAvant(relevesChrono, cles, maintenant + 1);
  if (avant === null || apres === null) return null;
  return Math.max(0, apres - avant);
}

// Nombre total de compteurs actifs (hors corbeille) — pour le compteur
// "Compteurs" de l'écran d'accueil.
export const watchCompteursTotal = partager("compteurs-total", watchCompteursTotalBrut);
function watchCompteursTotalBrut(callback) {
  return watchCompteursActifs((l) => callback(l ? l.length : null));
}
