// camileia-synchro.js — Synchro Camileia → tickets de l'appli (version de TEST,
// Super Admin), automatique toutes les minutes tant que l'appli est ouverte.
//
// Quota Firebase : AUCUNE relecture de la base à chaque passage. Les tickets
// existants viennent de la copie déjà chargée par l'appli (watchDemandes) ;
// on n'écrit que ce qui a vraiment changé. Les appels à Camileia passent par
// le relais Google (hors quota Firebase). Référentiels et noms de lieux sont
// gardés en mémoire / sur l'appareil.
import { db } from "./firebase-init.js";
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from "./firestore-compte.js";
import { watchDemandes } from "./firestore-data.js";
import * as cam from "./camileia.js";
import { diVersDemande } from "./camileia-demandes.js";

const PERIODE_MS = 60 * 1000;
const CLE_LIEUX = "camileia-libelles-lieux";
const sa = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export const etat = { derniere: 0, erreur: "", crees: 0, majs: 0, enCours: false, actif: false };
const abonnes = new Set();
export const surEtat = (cb) => { abonnes.add(cb); return () => abonnes.delete(cb); };
const signaler = () => abonnes.forEach(cb => { try { cb(etat); } catch { /* */ } });

// Copie locale des demandes (écoute partagée déjà ouverte par l'appli : 0 lecture en plus).
let demandes = null; const attentes = [];
watchDemandes((l) => { demandes = l || []; attentes.splice(0).forEach(f => f()); });
// Demandes de l'Excel (non affichées en test) : seulement pour deviner l'association d'un site.
let demandesExcel = null;
import("./firestore-data.js").then(m => m.watchDemandesExcel?.((l) => { demandesExcel = l || []; })).catch(() => { demandesExcel = []; });
// Attend la liste de l'Excel (20 s max) : sinon association « Autres » et risque de ticket en double.
const excelPret = async () => { for (let i = 0; i < 40 && !demandesExcel; i++) await new Promise(r => setTimeout(r, 500)); return demandesExcel || []; };
const demandesPretes = () => (demandes ? Promise.resolve() : new Promise(r => attentes.push(r)));

// Libellés : référentiels (6 h) + lieux (gardés sur l'appareil).
const libelles = new Map();
try { Object.entries(JSON.parse(localStorage.getItem(CLE_LIEUX) || "{}")).forEach(([k, v]) => { if (v) libelles.set(k, v); }); } catch { /* */ }
const sauverLieux = () => { try { const o = {}; libelles.forEach((v, k) => { if (v && !/d_i_/.test(k)) o[k] = v; }); localStorage.setItem(CLE_LIEUX, JSON.stringify(o)); } catch { /* */ } };
let refsLe = 0;
async function chargerReferentiels() {
  if (Date.now() - refsLe < 6 * 3600 * 1000) return;
  const refs = await cam.lireReferentiels();
  Object.values(refs).forEach(liste => liste.forEach(x => { const i = cam.iriDe(x); if (i) libelles.set(i, cam.libelleLisible(x.libelle || x.label || "")); }));
  refsLe = Date.now();
}
async function resoudreLieux(brutes) {
  const iris = new Set();
  brutes.forEach(di => ["site", "batiment", "local", "zone"].forEach(k => { const i = cam.iriDe(di[k]); if (i && !cam.libelleDe(di[k]) && !libelles.has(i)) iris.add(i); }));
  // En parallèle (6 appels max, cf. posterRelais) et gardés au fur et à mesure : sur téléphone, l'écran
  // s'éteignait avant la fin et tout était à relire la fois suivante.
  await Promise.all([...iris].slice(0, 50).map(async (iri) => {
    try { const r = await cam.appeler("GET", iri); libelles.set(iri, cam.libelleDe(r) || ""); sauverLieux(); }
    catch (e) { if (e?.statut >= 400 && e.statut < 500) libelles.set(iri, ""); }
  }));
}
// Demandeur : nom du contact qui a créé la DI (Camileia ne donne que son lien).
async function resoudreDemandeurs(brutes) {
  const iris = new Set();
  brutes.forEach(di => { if (!di.demandeur) (di.createurs || []).forEach(c => { const i = cam.iriDe(c); if (i && !libelles.has(i)) iris.add(i); }); });
  if (!iris.size) return;
  let contacts = []; try { contacts = (await (await import("./camileia-envoi.js")).referentiels()).contacts; } catch { /* */ }
  await Promise.all([...iris].map(async (iri) => {
    try {
      const c = contacts.find(x => String(x.id) === iri.split("/").pop()) || await cam.appeler("GET", iri);
      libelles.set(iri, `${c?.prenom || ""} ${c?.nom || ""}`.trim() || c?.email || "");
    } catch (e) { if (e?.statut >= 400 && e.statut < 500) libelles.set(iri, ""); }
  }));
  sauverLieux();
}
// Correspondance états → statuts enregistrée à l'écran (relue au plus 1 fois / heure).
let corresp = {}, correspLe = 0;
async function correspondances() {
  if (Date.now() - correspLe > 3600 * 1000) { try { corresp = (await getDoc(doc(db, "config", "camileia-correspondances")))?.data()?.etats || {}; } catch { /* */ } correspLe = Date.now(); }
  return corresp;
}
export const oublierCorrespondances = () => { correspLe = 0; };

const CHAMPS_CAMILEIA = ["dateDemande", "site", "association", "type", "descriptif", "local", "demandeur", "camileiaEtat", "camileiaEtatIri", "numero"];
const CHAMPS_TRAITEMENT = ["statut", "urgence", "dateIntervention", "dateStatut", "categoriePanne"];

// Lit les DI Camileia et crée / met à jour les tickets. Renvoie { crees, majs, dis }.
export async function synchroniser() {
  await demandesPretes();
  await chargerReferentiels();
  const c = await correspondances();
  let ctypes = {}; try { ctypes = await (await import("./camileia-envoi.js")).lireCorrespTypes(); } catch { /* */ }
  const brutes = cam.avecIri(await cam.lireTout(`${cam.RACINE}/d_is`, { maxPages: 10 }), `${cam.RACINE}/d_is`);
  try { await surveillerDI(brutes); } catch (e) { console.warn("Surveillance DI Camileia :", e); }
  await Promise.all([resoudreLieux(brutes), resoudreDemandeurs(brutes)]);
  const excel = await excelPret();
  const existants = new Map(demandes.filter(d => d.source === "camileia" && !String(d.id).startsWith("_")).map(d => [d.id, d]));
  const parSite = new Map();
  [...excel, ...demandes].forEach(d => { if (d.source !== "camileia" && d.site && d.association && d.association !== "Autres") parSite.set(sa(d.site), d.association); });
  const assoc = (site) => { const k = sa(site); if (parSite.has(k)) return parSite.get(k); for (const [s, a] of parSite) if (k && (s.startsWith(k) || k.startsWith(s))) return a; return "Autres"; };
  let crees = 0, majs = 0;
  const dis = brutes.map(di => diVersDemande(di, { libelles, correspondances: c }));
  // DI créées depuis l'appli : déjà une demande → pas de ticket en double.
  const dejaLiees = new Set([...excel, ...demandes].filter(d => d.source !== "camileia" && d.camileiaId != null && !d.supprimeeLe).map(d => String(d.camileiaId)));
  for (const d of dis) {
    if (dejaLiees.has(String(d.camileiaId))) continue;
    const id = `cam-${d.camileiaId}`;
    const { lieuxNonResolus, ...champs } = d;
    const base = { ...champs, association: assoc(d.site), source: "camileia", creeDansApp: true, vuDansFichier: false };
    const brut = brutes.find(b => String(b.id) === String(d.camileiaId));
    let typesCam = []; try { typesCam = (await (await import("./camileia-envoi.js")).referentiels()).types; } catch { /* */ }
    const typeIri = cam.iriDe(brut?.typepanne) || "";
    const catAppli = (await import("./camileia-envoi.js")).categorieAppliPourType(typeIri, ctypes, typesCam);
    if (catAppli) base.categoriePanne = catAppli;
    base.camileiaTypeIri = typeIri;
    const prioIri = cam.iriDe(brut?.priorite) || "";
    base.camileiaPrioIri = prioIri;
    const e = existants.get(id);
    // Urgence signalée par le demandeur (Camileia ne lui propose pas de priorité) : motif « URGENT – … »
    // ou mot « urgent » dans le libellé / la description → ticket Urgent + priorité « Très urgent » dans Camileia.
    if (!e) {
      const tCam = typesCam.find(t => String(cam.iriDe(t) || t["@id"] || t.id).split("/").pop() === String(typeIri).split("/").pop());
      const motifUrgent = /^urgent/.test(sa(cam.libelleLisible(tCam?.libelle || "")));
      const motUrgent = /(^|[^a-z])urgen(t|te|ce)s?([^a-z]|$)/.test(sa(`${brut?.libelle || ""} ${brut?.note || ""}`)) && !/(pas|non|moins) urgen/.test(sa(`${brut?.libelle || ""} ${brut?.note || ""}`));
      // « URGENT – Autre » : la catégorie vient de la description.
      if (motifUrgent && /\/d_i_categorie_type_pannes\/1$|^1$/.test(String(cam.iriDe(tCam?.categorie) || tCam?.categorie || ""))) {
        try { const { categorieAuto } = await import("./categories-pannes.js"); base.categoriePanne = categorieAuto(`${brut?.libelle || ""} ${brut?.note || ""}`); } catch { /* */ }
      }
      if ((motifUrgent || motUrgent) && !["Urgent", "Critique"].includes(base.urgence)) {
        base.urgence = "Urgent";
        try {
          const pr = await (await import("./camileia-envoi.js")).prioritePourUrgence("Urgent");
          if (pr) { await cam.changerEtat(cam.iriDe(brut) || `${cam.RACINE}/d_is/${brut.id}`, null, { priorite: pr }); base.camileiaPrioIri = cam.iriDe(pr) || pr; }
        } catch (er) { console.warn("Priorité urgente", id, er); }
        window.toast?.(`🔴 Demande URGENTE reçue de Camileia : ${base.numero || id} — ${String(base.descriptif || "").slice(0, 60)}`, "error");
      }
    }
    // Photos jointes à la création depuis l'appli (rangées sous « cam-<id> » avant l'arrivée du ticket).
    if (!e && !base.nbPhotos) { try { const n = (await (await import("./demandes-photos.js")).photosDemande(id)).length; if (n) base.nbPhotos = n; } catch { /* */ } }
    if (!e) { await setDoc(doc(db, "demandes-camileia", id), { ...base, importeLe: serverTimestamp(), importMajLe: serverTimestamp() }); crees++; continue; }
    const maj = {};
    CHAMPS_CAMILEIA.forEach(k => { if ((e[k] || "") !== (base[k] || "")) maj[k] = base[k]; });
    // Nom pas lu cette fois-ci (relais en échec) : on garde ce qui est déjà connu.
    if (!base.demandeur) delete maj.demandeur;
    if (base.site === "Non renseigné") { delete maj.site; delete maj.association; }
    // Ticket déjà traité dans l'appli : c'est l'appli qui fait foi pour le statut (comme avec l'Excel).
    if (!e.dateMaj) CHAMPS_TRAITEMENT.forEach(k => { if ((e[k] || "") !== (base[k] || "")) maj[k] = base[k]; });
    // Type de demande changé dans Camileia : la catégorie de l'appli suit, même si le ticket a déjà été traité.
    // Priorité changée dans Camileia : l'urgence de l'appli suit.
    if (e.camileiaPrioIri !== undefined && (e.camileiaPrioIri || "") !== prioIri) { maj.camileiaPrioIri = prioIri; if (base.urgence && base.urgence !== (e.urgenceCorrigee || e.urgence)) { maj.urgence = base.urgence; maj.urgenceCorrigee = ""; } }
    else if (e.camileiaPrioIri === undefined) maj.camileiaPrioIri = prioIri;
    // (catégorie Camileia « Autre » : on garde la catégorie de l'appli, plus précise)
    if ((e.camileiaTypeIri || "") !== typeIri) { maj.camileiaTypeIri = typeIri; if (catAppli && catAppli !== "autre" && e.categoriePanne !== catAppli) maj.categoriePanne = catAppli; }
    // DI clôturée dans Camileia : c'est définitif, le ticket de l'appli passe « Réalisé » (Clôturée).
    else if (/\/d_i_etats\/4$/.test(String(base.camileiaEtatIri || "")) && e.statut !== "Réalisé") { maj.statut = "Réalisé"; maj.dateStatut = base.dateStatut || e.dateStatut || ""; }
    // Valeur absente côté Camileia (undefined) ou identique : rien à écrire. Sinon le ticket était réécrit
    // à chaque passage (toutes les minutes) → l'écran du suivi se redessinait sans arrêt.
    Object.keys(maj).forEach(k => { if (maj[k] === undefined || String(maj[k] ?? "") === String(e[k] ?? "")) delete maj[k]; });
    if (Object.keys(maj).length) { await updateDoc(doc(db, "demandes-camileia", id), { ...maj, importMajLe: serverTimestamp() }); majs++; }
  }
  // Messages et photos APRÈS les tickets : longs à lire, ils retardaient l'arrivée des demandes (téléphone).
  try { await importerMessages(brutes); } catch (e) { console.warn("Messages Camileia :", e); }
  try { await importerPhotos(brutes); } catch (e) { console.warn("Photos Camileia :", e); }
  return { crees, majs, dis };
}

// ---- Surveillance : une DI sans état / type / libellé fait planter Camileia (erreur 500) ----
// On garde sur l'appareil les dernières valeurs saines de chaque DI ; si un champ
// essentiel disparaît, on le remet (sinon valeur par défaut) et on prévient.
const CLE_SAINES = "camileia-di-saines";
const ESSENTIELS = ["etat", "typepanne", "libelle", "site", "batiment", "priorite"];
const PAR_DEFAUT = { typepanne: null, libelle: "(sans libellé)" };
async function surveillerDI(brutes) {
  try { const ev = await import("./camileia-envoi.js"); PAR_DEFAUT.typepanne = ev.typeParDefaut(await ev.referentiels()); } catch { /* */ }
  let saines = {}; try { saines = JSON.parse(localStorage.getItem(CLE_SAINES) || "{}"); } catch { /* */ }
  const reparees = [];
  for (const di of brutes) {
    const k = String(di.id), connu = saines[k] || {};
    let actifs = null; try { const ev = await import("./camileia-envoi.js"); actifs = await ev.referentiels(); } catch { /* */ }
    if (di.typepanne && actifs && !(await import("./camileia-envoi.js")).typeActif(di.typepanne, actifs)) { di.typepanne = null; connu.typepanne = null; }
    const manquants = ESSENTIELS.filter(c => !di[c] && (connu[c] || PAR_DEFAUT[c] || c === "etat"));
    // priorité : seulement si elle existait avant (elle peut être vide à la création)
    if (manquants.length) {
      const corrige = {};
      manquants.forEach(c => { corrige[c] = connu[c] || (c === "etat" ? `${cam.RACINE}/d_i_etats/${di.datecloture ? 4 : 5}` : PAR_DEFAUT[c]); });
      const aRemettre = Object.fromEntries(Object.entries(corrige).filter(([, v]) => v));
      if (Object.keys(aRemettre).length) {
        try { await cam.changerEtat(cam.iriDe(di) || `${cam.RACINE}/d_is/${di.id}`, null, aRemettre); Object.assign(di, aRemettre); reparees.push(`${di.numero || di.id} (${Object.keys(aRemettre).join(", ")})`); }
        catch (e) { console.warn("Réparation DI", di.id, e); }
      }
    }
    saines[k] = Object.fromEntries(ESSENTIELS.filter(c => di[c]).map(c => [c, cam.iriDe(di[c]) || di[c]]));
  }
  try { localStorage.setItem(CLE_SAINES, JSON.stringify(saines)); } catch { /* */ }
  if (reparees.length) window.toast?.(`🛠️ Camileia : DI réparée${reparees.length > 1 ? "s" : ""} automatiquement — ${reparees.join(" · ")}`, "error");
}

// ---- Échanges (messages de la DI) : Camileia → fiche de l'appli ----
const CLE_MSG = "camileia-messages-cache";
async function importerMessages(brutes) {
  let cache = {}; try { cache = JSON.parse(localStorage.getItem(CLE_MSG) || "{}"); } catch { /* */ }
  let contacts = []; try { contacts = (await (await import("./camileia-envoi.js")).referentiels()).contacts; } catch { /* */ }
  const nomContact = (iri) => { const c = contacts.find(x => String(x.id) === String(cam.iriDe(iri) || iri || "").split("/").pop()); return c ? `${c.prenom || ""} ${c.nom || ""}`.trim() : ""; };
  // Demandes de l'appli reliées à une DI (tickets Camileia + demandes envoyées depuis l'appli)
  // Contacts Camileia de l'équipe (correspondance des personnes) : leurs messages ne sont pas « nouveaux ».
  let equipe = new Set();
  try { const { getDoc: gd } = await import("./firestore-compte.js"); const m = (await gd(doc(db, "config", "camileia-contacts")))?.data()?.map || {}; equipe = new Set(Object.values(m).filter(Boolean).map(String)); } catch { /* */ }
  const parDi = new Map();
  demandes.forEach(d => { if (d.supprimeeLe) return; const id = d.camileiaId ?? (String(d.camileiaIri || "").split("/").pop() || null); if (id != null && id !== "") parDi.set(String(id), d); });
  for (const di of brutes) {
    const d = parDi.get(String(di.id)); if (!d) continue;
    const iris = (di.messages || []).map(m => cam.iriDe(m) || m).filter(Boolean);
    const msgs = [];
    for (const iri of iris) {
      if (!cache[iri]) { try { const m = await cam.appeler("GET", iri); cache[iri] = { id: m.id, auteur: nomContact(m.contact) || "Camileia", contact: String(cam.iriDe(m.contact) || m.contact || ""), texte: String(m.message || ""), date: m.date || "" }; } catch { continue; } }
      msgs.push(cache[iri]);
    }
    msgs.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const avant = Array.isArray(d.camileiaMessages) ? d.camileiaMessages : [];
    if (msgs.length === avant.length && msgs.every((m, i) => String(m.id) === String(avant[i]?.id))) continue;
    // Nouveau message qui ne vient pas de l'appli → « non lu » (badge sur la fiche)
    const nouveaux = msgs.filter(m => !avant.some(a => a.id === m.id));
    const nonLu = nouveaux.some(m => !/^\[Appli SMM\]/.test(m.texte) && !equipe.has(String(m.contact).split("/").pop()) && !avant.some(a => a.depuisAppli && String(a.texte).trim() === String(m.texte).trim())) || !!d.camileiaMsgNonLu;
    const col = String(d.id).startsWith("cam-") ? "demandes-camileia" : "demandes";
    // dateMaj : les autres appareils ne relisent que les demandes marquées modifiées (cache-delta).
    try { await updateDoc(doc(db, col, d.id), { camileiaMessages: msgs, camileiaMsgNonLu: nonLu, ...(col === "demandes" ? { dateMaj: serverTimestamp() } : {}) }); } catch (e) { console.warn("Messages", d.id, e); }
    if (nonLu && !d.camileiaMsgNonLu) window.toast?.(`💬 Nouveau message du demandeur sur ${d.numero || "une demande"} (Camileia)`);
  }
  try { localStorage.setItem(CLE_MSG, JSON.stringify(cache)); } catch { /* */ }
}

// ---- Photos de la DI (photo 1-3, photos du compte rendu) : Camileia → fiche de l'appli ----
const CHAMPS_PHOTOS = ["photo_1", "photo_2", "photo_3", "photo_compterendu_1", "photo_compterendu_2", "photo_compterendu_3"];
async function importerPhotos(brutes) {
  const parDi = new Map();
  demandes.forEach(d => { if (d.supprimeeLe) return; const id = d.camileiaId ?? (String(d.camileiaIri || "").split("/").pop() || null); if (id != null && id !== "") parDi.set(String(id), d); });
  let jeton = null;
  for (const di of brutes) {
    const d = parDi.get(String(di.id)); if (!d) continue;
    const deja = new Set(Array.isArray(d.camileiaPhotos) ? d.camileiaPhotos : []);
    const nouvelles = CHAMPS_PHOTOS.map(k => di[k]).filter(v => typeof v === "string" && v.startsWith("/upload/") && !deja.has(v));
    if (!nouvelles.length) continue;
    if (!jeton) { const { auth } = await import("./firebase-init.js"); jeton = await auth.currentUser?.getIdToken?.(); }
    const { compresserImage, ajouterPhotoDemande } = await import("./demandes-photos.js");
    let ajoutees = 0;
    for (const chemin of nouvelles) {
      try { const blob = await cam.lireFichier(chemin, jeton); await ajouterPhotoDemande(d.id, await compresserImage(blob), "Camileia"); ajoutees++; }
      catch (e) { console.warn("Photo Camileia", chemin, e); continue; }
      deja.add(chemin);
    }
    if (!ajoutees) continue;
    const col = String(d.id).startsWith("cam-") ? "demandes-camileia" : "demandes";
    try { await updateDoc(doc(db, col, d.id), { camileiaPhotos: [...deja], nbPhotos: (d.nbPhotos || 0) + ajoutees, ...(col === "demandes" ? { dateMaj: serverTimestamp() } : {}) }); } catch (e) { console.warn("Photos", d.id, e); }
  }
}

// Un seul appareil synchronise à la fois (sinon deux appareils écrivent les mêmes tickets en même temps,
// doublent les appels au relais et l'écran saute) : « jeton » dans config/camileia-synchro, repris
// par un autre appareil si le premier ne donne plus signe de vie depuis 3 minutes.
const MON_APPAREIL = (() => { try { let v = localStorage.getItem("camileia-appareil"); if (!v) { v = Math.random().toString(36).slice(2); localStorage.setItem("camileia-appareil", v); } return v; } catch { return "x"; } })();
async function aLaMain() {
  try {
    const ref = doc(db, "config", "camileia-synchro"); // pas dans demandes-camileia : son écoute redessinerait le suivi
    const j = (await getDoc(ref))?.data() || {};
    if (j.par && j.par !== MON_APPAREIL && Date.now() - (j.le || 0) < 3 * 60 * 1000) return false;
    await setDoc(ref, { par: MON_APPAREIL, le: Date.now() });
    return true;
  } catch { return true; }
}
async function passage() {
  await cam.chargerRelaisPartage();
  if (etat.enCours || !cam.estConnecte()) return;
  if (!(await aLaMain())) return;
  etat.enCours = true; signaler();
  try { const r = await synchroniser(); etat.crees = r.crees; etat.majs = r.majs; etat.erreur = ""; }
  catch (e) { etat.erreur = e?.message || String(e); console.warn("Synchro Camileia :", etat.erreur); }
  etat.derniere = Date.now(); etat.enCours = false; signaler();
}
// Synchro immédiate (ex. juste après l'envoi d'une demande dans Camileia).
export function lancerMaintenant() { setTimeout(passage, 1500); }
let minuteur = null;
export function demarrer() {
  if (minuteur) return;
  etat.actif = true;
  setTimeout(passage, 4000); // laisse l'appli finir de charger
  minuteur = setInterval(passage, PERIODE_MS);
  // Téléphone : les minuteurs s'arrêtent écran éteint → vérification dès le retour sur l'appli.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && Date.now() - etat.derniere > 20000) passage(); });
}
