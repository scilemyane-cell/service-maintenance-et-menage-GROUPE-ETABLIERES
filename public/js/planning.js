import { compteCeJour, joursAbsence, LIB_MTT, COUL_MTT, JOURS_MTT, libJoursOff } from "./absences-util.js";
import { capturerAncre, restaurerAncre } from "./ancre-scroll.js";
import { differerSiSaisieDate } from "./saisie-dates.js";
import {
  addDays, dateKey, sameDay, fmtLong, fmtShort, HOLIDAYS,
  YEAR_START, YEAR_END, computeWeeklyTitulaires, resolveDayN1, resolveDayN2,
  isAbsentOnDate, esc, initials, colorForPerson, nextHandover, isPlausibleDate,
} from "./astreinte-logic.js";
import {
  watchPeople, savePeople, watchAbsences, addAbsence, updateAbsence, deleteAbsence,
  watchInterventions, addIntervention, updateIntervention, envoyerInterventionCorbeille, renumeroterInterventions,
  watchRecurrences, addRecurrence, updateRecurrence, deleteRecurrence,
} from "./firestore-data.js";
import { watchTransferts, annulerTransfert } from "./transfert-data.js";
import { watchCoordonnees, saveCoordonnee } from "./coordonnees-data.js";
import { watchUsers } from "./users-data.js";
import { watchAssociations } from "./associations-data.js";
import { watchSitesDossiers } from "./site-dossier-data.js";
import { mettreEnAttente, estErreurTemporaire, listerAttente, envoyerAttente } from "./interventions-attente.js";
import { watchReleves, createReleve, deleteReleve } from "./releves-data.js";
import { transfertBannerHTML, attachTransfertListeners } from "./transfert-ui.js";
import { getAccessToken, uploadToDrive, getImageDisplayUrl, deleteDriveItem, DOSSIERS_ROOT_FOLDER } from "./sharepoint-storage.js";
import { listerFeuillesCandidates, analyserPlanningPrtt } from "./prtt-import.js";
import { imprimerFicheIsolee } from "./print-fiche.js";
import { redigerCompteRendu, reformulerDecision, reformulerDemandeAppelant } from "./ia.js";
import { nomPropre } from "./sites-visuel.js";
import { correctionsEnAttente, appliquerCorrections } from "./corrections-astreinte.js";
import { genererOccurrencesRecurrence, sansAbsences, couleursSites, siteCourt, abregeSite } from "./recurrence-utils.js";
import { listeVive } from "./listes-config.js";
export { genererOccurrencesRecurrence };

const TYPE_SUGGESTIONS = listeVive("planning.types", ["Plomberie", "Électricité", "Chauffage / CVC", "Serrurerie / Accès", "Sécurité incendie", "Ascenseur", "Espaces verts", "Informatique / Réseau", "Autre"]);

// Seuil "heure de nuit" indicatif (21h-6h) — à valider avec la convention
// collective / le service RH, ce n'est pas un calcul juridiquement certifié.
const NUIT_DEBUT_MIN = 21 * 60, NUIT_FIN_MIN = 6 * 60;
const PRIME_DIMANCHE = 50;

function toMinutes(hhmm) {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
}

// Calcule le nombre d'heures d'une intervention tombant dans la plage de
// nuit (21h-6h), en gérant le passage à minuit.
function heuresDeNuit(heureDebut, heureFin) {
  const start = toMinutes(heureDebut);
  let end = toMinutes(heureFin);
  if (start === null || end === null) return 0;
  if (end <= start) end += 1440; // passe minuit
  const fenetres = [[0, NUIT_FIN_MIN], [NUIT_DEBUT_MIN, 1440 + NUIT_FIN_MIN], [1440 + NUIT_DEBUT_MIN, 2880]];
  let minutes = 0;
  for (const [ws, we] of fenetres) {
    minutes += Math.max(0, Math.min(end, we) - Math.max(start, ws));
  }
  return minutes / 60;
}

function estDimanche(dateStr) {
  return new Date(dateStr).getDay() === 0;
}

// Durée totale entre l'heure de départ et l'heure de retour, en gérant le
// passage à minuit (retour le lendemain).
function fmtDureeH(h) {
  if (!(h > 0)) return "0 h";
  const tot = Math.round(h * 60);
  return `${Math.floor(tot / 60)} h ${String(tot % 60).padStart(2, "0")}`;
}
function dureeHeures(depart, retour) {
  const start = toMinutes(depart);
  let end = toMinutes(retour);
  if (start === null || end === null) return null;
  if (end <= start) end += 1440;
  return Math.round(((end - start) / 60) * 100) / 100;
}
// Repos quotidien de 11h consécutives (art. L3121-10 du Code du travail) :
// sauf la durée de l'intervention elle-même, l'astreinte compte comme du
// repos ; mais dès qu'il y a intervention, les 11h de repos doivent être
// intégralement redonnées à partir de la FIN de l'intervention avant toute
// reprise de poste. Calculs indicatifs pour aider au suivi terrain — ne
// remplacent pas une analyse juridique/RH au cas par cas.
const REPOS_QUOTIDIEN_HEURES = 11;

// Date/heure de fin réelle d'une intervention, en gérant le passage à
// minuit (ex. départ 23h, retour 2h → la fin est le lendemain).
function finInterventionDateTime(i) {
  if (!i.date || !i.heureDebut || !i.heureFin) return null;
  const [hD, mD] = i.heureDebut.split(":").map(Number);
  const [hF, mF] = i.heureFin.split(":").map(Number);
  const debut = new Date(i.date + "T00:00:00"); debut.setHours(hD, mD, 0, 0);
  let fin = new Date(i.date + "T00:00:00"); fin.setHours(hF, mF, 0, 0);
  if (fin <= debut) fin = addDays(fin, 1);
  return fin;
}

// Heure à partir de laquelle la personne peut légalement reprendre le
// travail après cette intervention (fin + 11h consécutives).
function reposObligatoireJusqua(i) {
  const fin = finInterventionDateTime(i);
  if (!fin) return null;
  return new Date(fin.getTime() + REPOS_QUOTIDIEN_HEURES * 3600 * 1000);
}

function fmtHeureJour(d) {
  return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) + " le " + fmtShort(d);
}

// Prochaine prise de poste "normale" suivant la fin de l'intervention,
// selon l'heure de reprise habituelle configurée (par défaut 8h00).
function repriseNormaleApres(fin) {
  const [hR, mR] = (state.people.heureRepriseDefaut || "08:00").split(":").map(Number);
  let reprise = new Date(fin); reprise.setHours(hR, mR, 0, 0);
  if (fin >= reprise) reprise = addDays(reprise, 1);
  return reprise;
}

// Calcule, pour une intervention donnée, si le repos de 11h impose de
// décaler la reprise normale, et si une intervention ultérieure de la même
// personne a démarré avant la fin de ce repos obligatoire (violation).
function analyseReposIntervention(i, toutes) {
  const reposJusqua = reposObligatoireJusqua(i);
  if (!reposJusqua) return null;
  const repriseNormale = repriseNormaleApres(finInterventionDateTime(i));
  const decalageNecessaire = reposJusqua > repriseNormale;
  const violee = toutes.some(autre => {
    if (autre === i || autre.technicien !== i.technicien || !autre.date || !autre.heureDebut) return false;
    const [hD, mD] = autre.heureDebut.split(":").map(Number);
    const debutAutre = new Date(autre.date + "T00:00:00"); debutAutre.setHours(hD, mD, 0, 0);
    return debutAutre > finInterventionDateTime(i) && debutAutre < reposJusqua;
  });
  return { reposJusqua, decalageNecessaire, violee };
}

const PIE_COLORS = ["#D9B24C", "#3FB6AC", "#8B7CF0", "#E5533D", "#6FA8DC", "#B5C99A", "#D98BC9", "#C9A66B"];
let graphiquesSynthese = {}; // instances Chart.js actives — détruites avant chaque nouveau rendu

let state = { people: { n1: ["Valentin", "Lionel"], n2: ["Technicien 1", "Technicien 2", "Technicien 3"] }, absences: [], interventions: [], transferts: [], coordonnees: {}, associations: [], releves: [], recurrences: [] };
let ui = {
  subtab: "calendrier",
  calYear: new Date().getFullYear(), calMonth: new Date().getMonth(),
  selectedDate: null,
  filterTech: "Tous", filterSite: "Tous",
  form: { date: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), technicien: "", association: "", groupe: "", site: "", type: "", heures: "", heureDebut: "", heureFin: "", description: "", photos: [], appelN1: true, n1Contacte: "", motifAppelN1: "", decisionN1: "" },
  editingId: null,
  ficheOuverte: null, // nom de la personne dont la fiche technicien est dépliée
  noteFraisMois: new Date().toISOString().slice(0, 7),
  noteFraisPreview: null,
  noteFraisTech: null,
  absForm: { person: "", start: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), end: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), type: "conge", note: "" },
  absEditingId: null,
  absFiltrePersonne: "Tous",
  absFiltreOrigine: "tous", // "tous" | "prtt" | "manuel"
  prttImportOuvert: false, prttWorkbook: null, prttFeuilles: [], prttFeuilleChoisie: "", prttPersonne: "", prttPreview: null, prttNomFichier: "",
  docForm: { person: "Tous", start: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), end: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), generated: false },
  planningIndivPerson: null, planningIndivYear: null, // année scolaire de départ ; résolue à anneeScolaireCourante() au premier rendu
  planningVueMulti: false, planningMultiPersonnes: null, planningMultiMoisIdx: null,
  recurForm: { association: "", groupe: "", site: "", type: "Espaces verts", heureDebut: "", heureFin: "", description: "", frequenceSemaines: 2, jourSemaine: 1, dateDebut: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), dateFin: "" },
  recurEditingId: null,
  recurDetailsOpen: {}, // par personne : mémorise si le panneau "Planning récurrent" est déplié, pour ne pas le refermer à chaque saisie (voir renderRecurrencesPanel)
  planningQuickDate: null,
  planningQuickEditingId: null, // id de l'intervention en cours de modification depuis le planning individuel (null = ajout)
  planningQuickForm: { association: "", groupe: "", site: "", type: "Espaces verts", heureDebut: "", heureFin: "", description: "" },
};
let unsubs = [];
let clearCountdown = null;
let mountedContainer = null;
let mountedUser = null;

function cleanup() {
  unsubs.forEach(u => u());
  unsubs = [];
  document.getElementById("ast-maj-pastille")?.remove();
  if (clearCountdown) { clearCountdown(); clearCountdown = null; }
  if (renderAllTimer) { clearTimeout(renderAllTimer); renderAllTimer = null; }
}

const uidPose = new Set();
export function permissions(user) {
  const isEditor = user.role === "super_admin" || user.role === "admin" || user.role === "n1";
  // Membre du roulement d'astreinte (ex. agent d'entretien en N2) : traité comme technicien ici.
  const dansRoulement = !["super_admin", "admin", "n1"].includes(user.role) && (() => { try { const p = personneDuCompte(user); return !!p && [...(state.people.n1 || []), ...(state.people.n2 || [])].includes(p); } catch { return false; } })();
  const isTech = user.role === "technicien" || dansRoulement;
  // Niveau "Lecture" réglé au cas par cas (Paramètres > Utilisateurs >
  // Gérer l'accès, sur la tuile Astreinte) pour technicien/menage/
  // mi_temps/direction : voit la tuile mais ne peut rien y modifier —
  // voir app.html (categorySubtabsFor) pour la pose de user.lectureSeule.
  const lectureSeule = !!user.lectureSeule;
  return {
    isEditor,
    isTech,
    lectureSeule,
    canEditNames: isEditor,
    canManageAbsences: isEditor,
    // Saisie d'une intervention d'astreinte : cadres d'astreinte seulement (N1, admins). Les techniciens
    // consultent les interventions passées et complètent leurs horaires, sans en créer.
    canLogIntervention: isEditor && !lectureSeule,
    canSeeSynthese: isEditor || user.role === "direction",
    canSeeAbsencesTab: isEditor,
    canSeeInterventionsTab: isEditor || isTech,
    canSeeTransfertsTab: isEditor || user.role === "direction",
    canSeeCoordonnees: true,
    canSeeArchiveReleves: isEditor || user.role === "direction",
  };
}

function startListeners(container, user, tab) {
  cleanup();
  mountedContainer = container;
  mountedUser = user;
  ui.subtab = tab;
  if (user.role === "technicien") ui.form.technicien = user.nom || user.email;

  container.innerHTML = `<div class="hint">Chargement…</div>`;

  unsubs.push(watchPeople((p) => {
    state.people = p;
    if (!ui.absForm.person) ui.absForm.person = p.n1[0] || "";
    scheduleRenderAll();
  }));
  // Firestore renvoie souvent les mêmes données (cache puis serveur, écriture en attente puis confirmée) :
  // on ne redessine que si le contenu a vraiment changé.
  const sigs = {};
  const maj = (cle) => (v) => { let sig; try { sig = JSON.stringify(v); } catch { sig = Math.random(); } if (sig === sigs[cle]) return; sigs[cle] = sig; state[cle] = v; scheduleRenderAll(); };
  unsubs.push(watchAbsences(maj("absences")));
  unsubs.push(watchInterventions(maj("interventions")));
  unsubs.push(watchTransferts(maj("transferts")));
  unsubs.push(watchCoordonnees(maj("coordonnees")));
  if (tab === "coordonnees" || tab === "interventions") unsubs.push(watchUsers(maj("utilisateurs")));
  unsubs.push(watchAssociations(maj("associations")));
  unsubs.push(watchSitesDossiers(maj("dossiersSites")));
  unsubs.push(watchReleves(maj("releves")));
  unsubs.push(watchRecurrences(maj("recurrences")));
}

// Cet onglet écoute 8 flux Firestore indépendants (people, absences,
// interventions, transferts, coordonnées, associations, relevés,
// récurrences) — à l'ouverture, chacun arrive à un instant légèrement
// différent et redessinait l'écran à chaque fois, ce qui donnait
// l'impression que l'écran "sautait" plusieurs fois de suite avant de se
// stabiliser. On regroupe les mises à jour rapprochées (arrivées à moins
// de 60ms d'écart) en un seul rendu final, sans retarder les rendus
// déclenchés par une action de l'utilisateur (ceux-là restent immédiats,
// via renderAll() directement).
let renderAllTimer = null;
function scheduleRenderAll() {
  if (renderAllTimer) clearTimeout(renderAllTimer);
  renderAllTimer = setTimeout(() => { renderAllTimer = null; renderSiLibre(); }, 60);
}
// Pas de ré-affichage pendant une saisie (sur téléphone il fermait le
// clavier et faisait perdre la frappe) ni pendant une rédaction IA : on
// attend que l'utilisateur quitte le champ.
let renderEnAttente = false;
function saisieEnCoursPlanning() {
  if (window.__iaEnCours) return true;
  const a = document.activeElement;
  return !!(a && mountedContainer && mountedContainer.contains(a) && ["INPUT", "TEXTAREA", "SELECT"].includes(a.tagName) && a.type !== "checkbox");
}
// Pas de redessin pendant que la personne fait défiler l'écran : sur tablette,
// remplacer la page en plein défilement coupe l'élan et fait « sauter » l'écran
// (ex. un collègue qui modifie une intervention au même moment). On attend
// qu'elle ait arrêté de défiler depuis un instant.
let dernierDefilement = 0, attenteDefilement = null;
const noterDefilement = () => { dernierDefilement = Date.now(); };
["scroll", "wheel", "touchmove"].forEach(ev => window.addEventListener(ev, noterDefilement, { passive: true, capture: true }));
function renderSiLibre() {
  const depuis = Date.now() - dernierDefilement;
  if (depuis < 1200) {
    renderEnAttente = true;
    clearTimeout(attenteDefilement);
    attenteDefilement = setTimeout(renderSiLibre, 1200 - depuis + 50);
    return;
  }
  if (saisieEnCoursPlanning()) { renderEnAttente = true; return; }
  // Descendu dans la page : on ne redessine pas sous les yeux de la personne (l'écran sauterait).
  // Une pastille propose d'actualiser ; elle se fait seule en remontant en haut, ou à la prochaine action.
  if (window.scrollY > 250 && mountedContainer && document.contains(mountedContainer)) { renderEnAttente = true; afficherPastilleMaj(); return; }
  renderEnAttente = false;
  retirerPastilleMaj();
  renderAll();
}
function afficherPastilleMaj() {
  if (document.getElementById("ast-maj-pastille")) return;
  const b = document.createElement("button");
  b.id = "ast-maj-pastille"; b.type = "button";
  b.textContent = "🔄 Nouvelles mises à jour — actualiser";
  b.style.cssText = "position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:1200;border:0;border-radius:999px;padding:10px 18px;background:#1b2a41;color:#fff;font:700 13px system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.28);cursor:pointer";
  b.onclick = () => { renderEnAttente = false; retirerPastilleMaj(); renderAll(); };
  document.body.appendChild(b);
}
function retirerPastilleMaj() { document.getElementById("ast-maj-pastille")?.remove(); }
window.addEventListener("scroll", () => { if (renderEnAttente && window.scrollY <= 250) { clearTimeout(attenteDefilement); attenteDefilement = setTimeout(renderSiLibre, 300); } }, { passive: true });
document.addEventListener("focusout", () => {
  setTimeout(() => { if (renderEnAttente && !saisieEnCoursPlanning()) renderSiLibre(); }, 120);
});

export function mountCalendrier(container, user) { startListeners(container, user, "calendrier"); }
export function mountAbsencesTab(container, user) { startListeners(container, user, "absences"); }
export function mountInterventionsTab(container, user) { startListeners(container, user, "interventions"); }
export function mountSyntheseTab(container, user) { startListeners(container, user, "synthese"); }
export function mountTransfertsTab(container, user) { startListeners(container, user, "transferts"); }
export function mountCoordonneesTab(container, user) { startListeners(container, user, "coordonnees"); }
export function mountArchiveRelevesTab(container, user) { startListeners(container, user, "archive-releves"); }
export function mountClotureFraisTab(container, user) { startListeners(container, user, "cloture-frais"); }
// "Mon planning" : le planning individuel de la personne connectée
// uniquement (lecture seule), pour les agents hors gestion — ex. le
// technicien espaces verts qui n'est pas dans le roulement d'astreinte.
export function mountMonPlanningTab(container, user) { startListeners(container, user, "mon-planning"); }

const normNomPlanning = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
// Personne du planning reliée au compte : lien explicite (Coordonnées /
// Utilisateurs), sinon rapprochement par le nom.
// Une même personne peut être écrite de deux façons sur les interventions
// (« Ronald » dans le planning, « ronald chevalier » depuis son compte) :
// on ramène chaque nom à la personne du planning (nom complet, sinon prénom
// s'il n'y a qu'une seule personne avec ce prénom).
function intervenantCanonique(nom) {
  if (!nom) return nom;
  const toutes = [...new Set([...(state.people.n1 || []), ...(state.people.n2 || []), ...Object.keys(state.coordonnees || {})])];
  if (toutes.includes(nom)) return nom;
  const n = normNomPlanning(nom);
  const exact = toutes.find(p => normNomPlanning(p) === n); if (exact) return exact;
  const prenom = n.split(/\s+/)[0];
  const parPrenom = toutes.filter(p => normNomPlanning(p).split(/\s+/)[0] === prenom);
  if (parPrenom.length === 1) return parPrenom[0];
  // Plusieurs fiches pour ce prénom (« Ronald » et « Ronald Chevalier ») : la plus courte est celle du planning.
  const plan = parPrenom.filter(p => (state.people.n1 || []).includes(p) || (state.people.n2 || []).includes(p));
  return plan.length === 1 ? plan[0] : nom;
}
const estIntervenant = (i, nom) => intervenantCanonique(i.technicien) === nom;
// Numéros de téléphone d'une personne : liste typée (pro / perso / fixe),
// reprise des anciens champs « telephone » / « telephone2 » si besoin.
const TYPES_TEL = { pro: "Pro", perso: "Perso", fixe: "Fixe" };
function telsDe(c) {
  if (Array.isArray(c?.telephones)) return c.telephones.filter(t => t && t.numero);
  return [c?.telephone, c?.telephone2].filter(Boolean).map(v => {
    const m = String(v).trim().match(/^(pro|perso|fixe)\b[\s:.-]*/i);
    return { type: m ? m[1].toLowerCase() : "pro", numero: m ? String(v).trim().slice(m[0].length) : String(v).trim() };
  });
}
const telHref = (n) => String(n).replace(/[^\d+]/g, "");
function personneDuCompte(user) {
  const toutes = [...new Set([...state.people.n1, ...state.people.n2])];
  const lie = Object.entries(state.coordonnees || {}).find(([, c]) => c && c.uid && c.uid === user.uid);
  if (lie) return lie[0];
  const cibles = [user.nom, (user.email || "").split("@")[0]].filter(Boolean).map(normNomPlanning);
  const prenom = normNomPlanning(user.nom).split(/\s+/)[0];
  return toutes.find(p => cibles.includes(normNomPlanning(p)))
    || toutes.find(p => prenom && normNomPlanning(p).split(/\s+/)[0] === prenom) || null;
}

function prochainesInterventionsHTML(person) {
  const auj = dateKey(new Date());
  const fin = dateKey(addDays(new Date(), 30));
  const estMoi = n => normNomPlanning(n) === normNomPlanning(person);
  const reelles = state.interventions.filter(i => estMoi(i.technicien) && i.date >= auj && i.date <= fin);
  const dejaLa = new Set(reelles.filter(i => i.recurrenceId).map(i => i.recurrenceId + "|" + i.date));
  const prevues = (state.recurrences || []).filter(r => estMoi(r.person)).flatMap(r =>
    sansAbsences(genererOccurrencesRecurrence(r, addDays(new Date(), 30)), r.person, state.absences).filter(d => d >= auj && d <= fin && !dejaLa.has(r.id + "|" + d))
      .map(d => ({ date: d, heureDebut: r.heureDebut, heureFin: r.heureFin, site: r.site, type: r.type, recurrenceId: r.id })));
  const liste = [...reelles, ...prevues].sort((a, b) => (a.date + (a.heureDebut || "")).localeCompare(b.date + (b.heureDebut || "")));
  return `
    <div class="form-card">
      <p style="margin:0 0 8px;font-weight:700;font-size:13px">Mes interventions — 30 prochains jours</p>
      ${liste.length === 0 ? `<p class="hint" style="margin:0">Aucune intervention prévue sur les 30 prochains jours.</p>` : liste.map(i => `
        <div style="display:flex;gap:10px;padding:6px 0;border-bottom:1px solid var(--border);font-size:13px">
          <b style="min-width:120px">${new Date(i.date + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })}${i.heureDebut ? ` · ${esc(i.heureDebut)}${i.heureFin ? "–" + esc(i.heureFin) : ""}` : ""}</b>
          <span>${esc(i.site || "—")}${i.type ? ` · ${esc(i.type)}` : ""}${i.recurrenceId ? " 🔁" : ""}</span>
        </div>`).join("")}
    </div>`;
}

function renderMonPlanning(container) {
  const personne = personneDuCompte(mountedUser);
  if (!personne) {
    container.innerHTML = `<div class="placeholder-card"><b>Ton compte n'est relié à aucune personne du planning.</b><br><br>Demande à ton responsable de faire le lien (Administration → Utilisateurs → colonne « Dans le planning »).</div>`;
    return;
  }
  ui.planningIndivPerson = personne;
  ui.planningVueMulti = false;
  // Le technicien consulte seulement ; un responsable qui regarde sa vue
  // (« Aperçu en tant que… ») peut modifier son planning en cliquant sur un jour.
  return renderPlanningIndividuel(container, { canManageAbsences: !!mountedUser.apercu });
}
export function mountPlanningIndividuelTab(container, user) { ui.planningVueMulti = false; startListeners(container, user, "planning-individuel"); }
// Tuile « Équipe & absences » : vue d'ensemble de l'équipe (binômes) directement.
export function mountVueEquipeTab(container, user) { startListeners(container, user, "vue-equipe"); }

function renderAll() {
  if (!mountedContainer || !mountedUser) return;
  if (!document.contains(mountedContainer)) retirerPastilleMaj(); else { renderEnAttente = false; retirerPastilleMaj(); }
  if (differerSiSaisieDate(mountedContainer, renderAll)) return;
  if (!document.contains(mountedContainer)) { cleanup(); return; } // l'utilisateur a changé d'écran, on arrête d'écouter
  const perms = permissions(mountedUser);
  if (ui.subtab === "absences" && !perms.canSeeAbsencesTab) { mountedContainer.innerHTML = `<div class="placeholder-card">Accès non autorisé.</div>`; return; }
  if (ui.subtab === "interventions" && !perms.canSeeInterventionsTab) { mountedContainer.innerHTML = `<div class="placeholder-card">Accès non autorisé.</div>`; return; }
  if (ui.subtab === "synthese" && !perms.canSeeSynthese) { mountedContainer.innerHTML = `<div class="placeholder-card">Accès non autorisé.</div>`; return; }
  if (ui.subtab === "transferts" && !perms.canSeeTransfertsTab) { mountedContainer.innerHTML = `<div class="placeholder-card">Accès non autorisé.</div>`; return; }
  if (ui.subtab === "cloture-frais" && !perms.isEditor && !perms.canSeeArchiveReleves) { mountedContainer.innerHTML = `<div class="placeholder-card">Accès non autorisé.</div>`; return; }
  if (ui.subtab === "archive-releves" && !perms.canSeeArchiveReleves) { mountedContainer.innerHTML = `<div class="placeholder-card">Accès non autorisé.</div>`; return; }

  mountedContainer.classList.add("ast", "sdw");
  const ancre = capturerAncre(mountedContainer);
  try { renderOnglet(perms); } finally { restaurerAncre(mountedContainer, ancre); }
}
function renderOnglet(perms) {
  try { rafraichirParamAstreinte(); } catch (e) { console.error(e); }
  if (ui.subtab === "calendrier") renderCalendar(mountedContainer, perms);
  else if (ui.subtab === "absences") renderAbsences(mountedContainer, perms);
  else if (ui.subtab === "interventions") renderInterventions(mountedContainer, perms);
  else if (ui.subtab === "synthese") return renderSynthese(mountedContainer, perms); // a déjà son propre bandeau
  else if (ui.subtab === "transferts") renderTransferts(mountedContainer, mountedUser);
  else if (ui.subtab === "coordonnees") renderCoordonnees(mountedContainer, perms);
  else if (ui.subtab === "archive-releves") renderArchiveReleves(mountedContainer, mountedUser);
  else if (ui.subtab === "cloture-frais") renderClotureFrais(mountedContainer, perms);
  else if (ui.subtab === "planning-individuel") renderPlanningIndividuel(mountedContainer, perms);
  else if (ui.subtab === "vue-equipe") { ui.planningVueMulti = true; renderPlanningIndividuel(mountedContainer, perms); }
  else if (ui.subtab === "mon-planning") renderMonPlanning(mountedContainer);
  ajouterBandeauAstreinte();
}

// Bandeau commun à tous les onglets Astreinte (même style que Dossier de
// site / Relevé compteur / Synthèse) : titre + 3 chiffres clés de l'onglet.
function ajouterBandeauAstreinte() {
  if (!mountedContainer || mountedContainer.querySelector(":scope > .sdw-hero")) return;
  const auj = dateKey(new Date());
  const debutMois = auj.slice(0, 7);
  // Vraies interventions d'astreinte : sans les tournées du planning ni les jours à venir.
  const iv = state.interventions.filter(i => !i.supprimeLe && !i.recurrenceId && (i.date || "") <= auj);
  const absEnCours = state.absences.filter(a => a.start <= auj && a.end >= auj);
  const absAvenir = state.absences.filter(a => a.start > auj && a.start <= dateKey(addDays(new Date(), 30)));
  const personnes = [...new Set([...(state.people.n1 || []), ...(state.people.n2 || [])])];
  const k = (v, l) => `<div><b>${v}</b><small>${l}</small></div>`;
  const cfg = {
    calendrier: ["Calendrier d'", "astreinte", "Qui est d'astreinte, jour par jour", [k((state.people.n1 || []).length, "cadres (N1)"), k((state.people.n2 || []).length, "techniciens (N2)"), k(absEnCours.length, "absent(s) aujourd'hui")]],
    absences: ["", "Absences", "Congés, RTT et indisponibilités pris en compte dans le roulement", [k(absEnCours.length, "en cours"), k(absAvenir.length, "dans les 30 jours"), k(state.absences.length, "au total")]],
    interventions: ["", "Interventions", "Appels reçus par le cadre d'astreinte et déplacements", [k(iv.filter(i => (i.date || "").startsWith(debutMois)).length, "ce mois-ci"), k(iv.filter(i => i.sansDeplacement && (i.date || "").startsWith(debutMois)).length, "par téléphone"), k(iv.filter(i => i.horairesACompleter && !i.sansDeplacement).length, "horaires à compléter")]],
    transferts: ["Transferts de ", "ligne", "Historique des confirmations de transfert du téléphone d'astreinte", [k(state.transferts.length, "confirmations")]],
    coordonnees: ["", "Coordonnées", "Cadres et techniciens : téléphone, e-mail, compte de l'appli", [k(personnes.length, "personnes"), k(Object.values(state.coordonnees || {}).filter(c => c && c.uid).length, "reliées à un compte")]],
    "archive-releves": ["Archive des ", "relevés", "Relevés d'heures supplémentaires validés", [k((state.releves || []).length, "relevés archivés")]],
    "cloture-frais": ["Clôture & ", "frais", "Chaque mois : relevés d'heures, remboursements km, notes de frais", [k((state.releves || []).length, "relevés archivés")]],
    "planning-individuel": ["Planning ", "individuel", "Planning de chaque personne, interventions et récurrences", [k(personnes.length, "personnes"), k((state.recurrences || []).length, "récurrences")]],
    "mon-planning": ["Mon ", "planning", "Tes interventions et absences à venir", []],
  }[ui.subtab];
  if (!cfg) return;
  const [avant, accent, sous, kpis] = cfg;
  mountedContainer.insertAdjacentHTML("afterbegin", `
    <div class="sdw-hero ast-hero">
      <div><h2>${avant}<span>${accent}</span></h2><p>${sous}</p></div>
      ${kpis.length ? `<div class="sdw-kpis">${kpis.join("")}</div>` : ""}
    </div>`);
}

// =================================================================
// Calendrier
// =================================================================
function monthGrid(year, month) {
  const first = new Date(year, month, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const gridStart = addDays(first, -startOffset);
  const days = [];
  for (let i = 0; i < 42; i++) days.push(addDays(gridStart, i));
  return days;
}

// =================================================================
// Archive des relevés d'heures validés
// =================================================================
function renderArchiveReleves(container, user) {
  const sorted = [...state.releves].sort((a, b) => (a.validatedAt < b.validatedAt ? 1 : -1));
  const isSuperAdmin = user?.role === "super_admin";

  container.innerHTML = `
    <div class="stack">
      <p class="hint">Historique des relevés d'heures générés puis validés (transmis au manager pour paiement).${isSuperAdmin ? " En tant que Super Admin, tu peux supprimer un relevé en cas d'erreur — les interventions concernées repassent alors \"En attente\"." : ""}</p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Intervenant</th><th>Période</th><th>Interventions</th><th>Total</th><th>Dont nuit</th><th>Primes dim.</th><th>Validé par</th><th>Le</th>${isSuperAdmin ? "<th></th>" : ""}</tr></thead>
          <tbody>
            ${sorted.length === 0 ? `<tr><td colspan="${isSuperAdmin ? 9 : 8}" class="empty-row">Aucun relevé validé pour l'instant.</td></tr>` :
              sorted.map(r => `
                <tr>
                  <td>${esc(r.person)}</td>
                  <td>${fmtShort(new Date(r.start))} → ${fmtShort(new Date(r.end))}</td>
                  <td>${r.nbInterventions}</td>
                  <td>${(r.total || 0).toFixed(2)} h</td>
                  <td>${(r.totalNuit || 0).toFixed(2)} h</td>
                  <td>${r.totalPrimes > 0 ? r.totalPrimes + "€" : "—"}</td>
                  <td>${esc(r.validatedByNom)}</td>
                  <td>${r.validatedAt ? new Date(r.validatedAt).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"}</td>
                  ${isSuperAdmin ? `<td><button class="del-btn" data-del-releve="${r.id}" style="padding:4px 10px;font-size:11px">🗑️ Supprimer</button></td>` : ""}
                </tr>
              `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll("[data-del-releve]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const r = state.releves.find(x => x.id === btn.dataset.delReleve);
      if (!confirm(`Supprimer ce relevé (${r.person}, ${r.nbInterventions} intervention(s)) ? Les interventions concernées repasseront "En attente".`)) return;
      btn.disabled = true;
      try {
        await deleteReleve(r.id, r.interventionIds);
      } catch (e) {
        window.toast("Échec : " + (e.message || e));
        btn.disabled = false;
      }
    });
  });
}

// =================================================================
// Coordonnées (téléphone / email) des cadres et techniciens, fiche
// technicien détaillée (adresse, kilomètres par site) et génération de
// la note de frais de déplacements officielle (reproduit le formulaire
// papier CG01 du groupe Établières).
// =================================================================
const STATUTS_NOTE_FRAIS = {
  salarie_prive: "Salarié droit privé", salarie_public: "Salarié droit public",
  etudiant: "Étudiants", intervenant: "Intervenant facturation",
  intervenant_benevole: "Intervenant bénévole", sg_maintenance: "SG Maintenance",
};
// Sites à cocher du formulaire CG01 (mise à jour du 15/10/2026), colonne par colonne comme sur le papier.
const SITES_CG01 = [
  ["Centre équestre", "Rés. Valoria", "Accueil groupes", "EDP LRSY", "EDP FLC", "SG MAINTENANCE"],
  ["Agro RS", "CS", "La Yole", "Les Prêles", "Le Cap", "Le Mail"],
  ["Le Relais", "Le Bois blanc", "Les 3 Portes", "Chal/ Noirmoutier", "St Jean de Monts", "St Christophe"],
  ["Etablières", "DR", "SVDP", "Chal /St Gilles", "SG MAINTENANCE"],
];
// Sites proposés selon l'association, comme sur le papier : chaque association a sa colonne
// et sa propre case « SG MAINTENANCE » (ECOLE : 1re colonne, ARMONIA : 2e, AGROPOLIS : dernière).
const SITES_PAR_ASSO = {
  ECOLE: ["SG MAINTENANCE"],
  ARMONIA: SITES_CG01[0],
  AGROPOLIS: [...SITES_CG01[1], ...SITES_CG01[2], ...SITES_CG01[3]].filter((x, i, a) => a.indexOf(x) === i),
};
const selectSitePrincipal = (attr, nom, c) => {
  const asso = String(c.association || "ECOLE").toUpperCase();
  const liste = SITES_PAR_ASSO[asso] || [];
  const actuel = liste.find(x => normSiteCg(x) === normSiteCg(c.sitePrincipal)) || "";
  return `<select ${attr}="${esc(nom)}"><option value="">— Aucun —</option>${liste.map(x => `<option ${x === actuel ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`;
};
// « NOM Prénom » de la note de frais : nom de famille (fiche Coordonnées) + prénom du planning.
const nomPrenomNoteFrais = (nom, c) => c.nomFamille ? `${c.nomFamille.toUpperCase()} ${nom}` : (c.nomComplet || nom);
const normSiteCg = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/^(residence|res\.?)\s+/, "").replace(/[^a-z0-9]/g, "");
const TARIF_KM = 0.447; // taux officiel CG01 (0,447 €/km)
// Le technicien est remboursé pour le trajet domicile ↔ service
// technique (puis prend un véhicule de service pour se rendre sur le
// site d'intervention lui-même — ce dernier trajet n'est pas à ses
// frais). Une seule adresse de destination, fixe, pour tout le monde.
const SERVICE_TECHNIQUE_NOM = "Service technique";
const SERVICE_TECHNIQUE_ADRESSE = "Route de Nantes, 85000 La Roche-sur-Yon";

// Couleur de badge par rôle — Cadre astreinte (doré) et Technicien
// (turquoise) se distinguent d'un coup d'œil ; une personne qui cumule
// les deux (ex. Lionel, cadre ET technicien) affiche les deux badges sur
// une seule carte plutôt que deux cartes en double pour le même nom.
const ROLE_COULEUR = { "Cadre astreinte": "var(--gold)", "Technicien": "var(--teal)" };

function renderCoordonnees(container, perms) {
  const rolesParNom = new Map();
  state.people.n1.forEach(nom => { if (!rolesParNom.has(nom)) rolesParNom.set(nom, []); rolesParNom.get(nom).push("Cadre astreinte"); });
  state.people.n2.forEach(nom => { if (!rolesParNom.has(nom)) rolesParNom.set(nom, []); rolesParNom.get(nom).push("Technicien"); });
  const all = [...rolesParNom.entries()].map(([nom, roles]) => ({ nom, roles }));

  // Une personne est ouverte : on affiche sa fiche complète en pleine
  // largeur (page dédiée avec bouton retour), plus la grille en dessous —
  // plus simple et plus net qu'une carte qui s'étire au milieu des autres.
  const personneOuverte = perms.isEditor ? all.find(p => p.nom === ui.ficheOuverte) : null;
  if (personneOuverte) {
    const c = state.coordonnees[personneOuverte.nom] || {};
    container.innerHTML = `
      <div class="stack">
        <button class="back-btn" id="fiche-retour">← Retour aux coordonnées</button>
        ${renderFicheTechnicien(personneOuverte.nom, personneOuverte.roles, c)}
      </div>
    `;
    document.getElementById("fiche-retour").addEventListener("click", () => { ui.ficheOuverte = null; renderAll(); });
    attacherFicheTechnicienListeners();
    attacherApercuNoteFraisListeners();
    return;
  }

  container.innerHTML = `
    <div class="stack">
      <p class="hint">Coordonnées des cadres d'astreinte et techniciens.${perms.isEditor ? " Clique sur une carte pour ouvrir sa fiche complète." : ""}</p>
      ${perms.canEditNames ? renderNomsEditor() : ""}
      <div class="tech-grid">
        ${all.length === 0 ? `<p class="hint">Aucune personne configurée.</p>` :
          all.map(p => {
            const c = state.coordonnees[p.nom] || {};
            return `
              <div class="tech-card"${perms.isEditor ? ` data-open-fiche="${esc(p.nom)}" role="button" tabindex="0"` : ""}>
                <div class="tech-card-header">
                  <div class="fiche-tech-avatar">${esc(initiales(p.nom))}</div>
                  <div>
                    <div class="fiche-tech-name">${esc(p.nom)}</div>
                    <div class="fiche-tech-sub">${p.roles.map(r => `<span class="tag" style="background:${ROLE_COULEUR[r]}">${esc(r)}</span>`).join(" ")}</div>
                  </div>
                </div>
                <div class="tech-card-quick-contact">
                  ${telsDe(c).length ? telsDe(c).map(t => `<div class="fiche-tech-contact-item">📞 <span class="tel-type tel-${esc(t.type)}">${esc(TYPES_TEL[t.type] || t.type)}</span> <a href="tel:${esc(telHref(t.numero))}" onclick="event.stopPropagation()">${esc(t.numero)}</a></div>`).join("") : `<div class="fiche-tech-contact-item">📞 <span class="hint">non renseigné</span></div>`}
                  <div class="fiche-tech-contact-item">✉️ ${c.email ? `<a href="mailto:${esc(c.email)}" onclick="event.stopPropagation()">${esc(c.email)}</a>` : `<span class="hint">non renseigné</span>`}</div>
                </div>
              </div>`;
          }).join("")}
      </div>
    </div>
  `;

  if (perms.canEditNames) attacherNomsEditorListeners(container);
  if (!perms.isEditor) return;
  container.querySelectorAll("[data-open-fiche]").forEach(card => {
    const ouvrir = () => { ui.ficheOuverte = card.dataset.openFiche; renderAll(); };
    card.addEventListener("click", ouvrir);
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ouvrir(); } });
  });
}

// Initiales d'un nom (avatar de la fiche technicien) — ex. "Jean Dupont"
// → "JD", "Valentin" → "V". Gère les accents/espaces multiples sans se
// soucier de la casse d'origine.
function initiales(nom) {
  const mots = (nom || "").trim().split(/\s+/).filter(Boolean);
  if (mots.length === 0) return "?";
  return mots.slice(0, 2).map(m => m[0].toUpperCase()).join("");
}

// Fiche complète d'un technicien — page dédiée (avec bouton retour dans
// renderCoordonnees) : identité, coordonnées, domicile/trajet, statut
// administratif et note de frais. Données et logique inchangées (mêmes
// attributs data-fiche-*/data-coord-*), seule la présentation change.
function renderFicheTechnicien(nom, roles, c) {
  const statutLabel = STATUTS_NOTE_FRAIS[c.statut || "salarie_prive"] || "—";
  return `
    <div class="fiche-tech-card">
      <div class="fiche-tech-header">
        <div class="fiche-tech-avatar">${esc(initiales(nom))}</div>
        <div>
          <div class="fiche-tech-name">${esc(nom)}</div>
          <div class="fiche-tech-sub">
            ${roles.map(r => `<span class="tag" style="background:${ROLE_COULEUR[r]}">${esc(r)}</span>`).join(" ")}
            <span class="tag" style="background:#8F5FBF;color:#fff">${esc(statutLabel)}</span>
          </div>
        </div>
      </div>

      <div class="fiche-tech-section">
        <p class="fiche-tech-eyebrow">Compte de l'appli</p>
        <p class="hint" style="margin:0 0 8px">Relie cette personne du planning à son compte de connexion : c'est ce qui lui affiche « Mon planning » sur l'accueil (si elle n'est pas d'astreinte).</p>
        ${(() => {
          const users = state.utilisateurs || [];
          const lie = users.find(u => u.uid === c.uid);
          return `<select data-fiche-uid="${esc(nom)}" style="max-width:360px">
            <option value="">— Aucun compte lié —</option>
            ${users.map(u => `<option value="${esc(u.uid)}" ${u.uid === c.uid ? "selected" : ""}>${esc(u.nom || u.email)}${u.email ? ` (${esc(u.email)})` : ""}</option>`).join("")}
          </select>${c.uid && !lie && users.length ? ` <span class="hint" style="color:var(--red)">compte lié introuvable</span>` : ""}`;
        })()}
      </div>

      <div class="fiche-tech-section">
        <p class="fiche-tech-eyebrow">Coordonnées</p>
        <div class="form-grid">
          <label>Nom de famille (pour la note de frais)<input data-fiche-nomfamille="${esc(nom)}" value="${esc(c.nomFamille || '')}" placeholder="ex. CHEVALIER"></label>
          <div class="tel-liste" data-tels="${esc(nom)}"><span class="tel-titre">Téléphones</span>
            ${(telsDe(c).length ? telsDe(c) : [{ type: "pro", numero: "" }]).map((t, i) => `<div class="tel-ligne" data-tel-i="${i}">
              <select data-tel-type>${Object.entries(TYPES_TEL).map(([k, v]) => `<option value="${k}" ${t.type === k ? "selected" : ""}>${v}</option>`).join("")}</select>
              <input type="tel" data-tel-num value="${esc(t.numero)}" placeholder="06 12 34 56 78">
              <button type="button" class="nav-btn" data-tel-suppr title="Retirer ce numéro">✕</button></div>`).join("")}
            <button type="button" class="nav-btn" data-tel-ajout>➕ Ajouter un numéro</button>
          </div>
          <label>Email<input type="email" data-coord-email="${esc(nom)}" value="${esc(c.email || '')}" placeholder="email@etablieres.fr"></label>
        </div>
      </div>

      <div class="fiche-tech-section">
        <p class="fiche-tech-eyebrow">Domicile &amp; trajet</p>
        <p class="hint" style="margin:0 0 10px">Le trajet remboursé est domicile ↔ ${esc(SERVICE_TECHNIQUE_NOM)} (${esc(SERVICE_TECHNIQUE_ADRESSE)}) — le technicien prend ensuite un véhicule de service pour se rendre sur le site d'intervention, non remboursé séparément.</p>
        <div class="form-grid">
          <label>Adresse du domicile (lieu de départ)<input data-fiche-adresse="${esc(nom)}" value="${esc(c.adresseDomicile || '')}" placeholder="ex. 12 rue des Lilas, 85000 La Roche-sur-Yon"></label>
          <label>Km aller-retour domicile ↔ ${esc(SERVICE_TECHNIQUE_NOM)}<input type="number" min="0" step="0.1" data-fiche-km-service="${esc(nom)}" value="${c.kmDomicileService || ''}" placeholder="ex. 24"></label>
        </div>
      </div>

      <div class="fiche-tech-section">
        <p class="fiche-tech-eyebrow">Statut administratif</p>
        <div class="form-grid">
          <label>Association
            <select data-fiche-association="${esc(nom)}">
              <option value="ECOLE" ${(c.association || "ECOLE") === "ECOLE" ? "selected" : ""}>ECOLE</option>
              <option value="AGROPOLIS" ${c.association === "AGROPOLIS" ? "selected" : ""}>AGROPOLIS</option>
              <option value="ARMONIA" ${c.association === "ARMONIA" ? "selected" : ""}>ARMONIA</option>
            </select>
          </label>
          <label>Statut
            <select data-fiche-statut="${esc(nom)}">
              ${Object.entries(STATUTS_NOTE_FRAIS).map(([k, v]) => `<option value="${k}" ${(c.statut || "salarie_prive") === k ? "selected" : ""}>${v}</option>`).join("")}
            </select>
          </label>
          <label>Site principal (coché sur la note de frais, dans la colonne de l'association)${selectSitePrincipal("data-fiche-siteprincipal", nom, c)}</label>
        </div>
        <label class="fiche-opt"><input type="checkbox" data-fiche-forfait="${esc(nom)}" ${c.forfaitJours ? "checked" : ""}> <span><b>Forfait jours</b> — interventions d'astreinte payées une fois par an, en août (pas de relevé à valider chaque mois)</span></label>
        <label class="fiche-opt"><input type="checkbox" data-fiche-vehicule="${esc(nom)}" ${c.vehiculeService ? "checked" : ""}> <span><b>Véhicule de l'entreprise</b> — se déplace avec un véhicule de service : pas de remboursement km</span></label>
      </div>

      <div class="fiche-tech-section">
        <p class="fiche-tech-eyebrow">🖨️ Note de frais de déplacements</p>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input type="month" id="fiche-mois-${esc(nom)}" value="${ui.noteFraisMois}">
          <button class="add-btn" data-generer-note="${esc(nom)}" style="font-size:12px">🖨️ Générer la note de frais</button>
        </div>
        <div id="fiche-note-status-${esc(nom)}" style="font-size:12px;margin-top:6px"></div>
        ${ui.noteFraisPreview && ui.noteFraisPreview.nom === nom ? renderApercuNoteFrais() : ""}
      </div>
    </div>
  `;
}

function attacherFicheTechnicienListeners() {
  mountedContainer.querySelectorAll("[data-tels]").forEach(zone => {
    const nom = zone.dataset.tels;
    const lire = () => [...zone.querySelectorAll(".tel-ligne")].map(l => ({ type: l.querySelector("[data-tel-type]").value, numero: l.querySelector("[data-tel-num]").value.trim() }));
    const enregistrer = async (liste) => {
      const tels = liste.filter(t => t.numero);
      const c = { ...(state.coordonnees[nom] || {}), telephones: tels, telephone: tels[0]?.numero || "", telephone2: tels[1]?.numero || "" };
      state.coordonnees[nom] = c;
      await saveCoordonnee(nom, c);
    };
    zone.addEventListener("change", (e) => { if (e.target.matches("[data-tel-type],[data-tel-num]")) enregistrer(lire()); });
    zone.querySelectorAll("[data-tel-suppr]").forEach(b => b.addEventListener("click", async () => { const i = +b.closest(".tel-ligne").dataset.telI; const l = lire(); l.splice(i, 1); await enregistrer(l); renderAll(); }));
    zone.querySelector("[data-tel-ajout]").addEventListener("click", () => {
      const l = zone.querySelectorAll(".tel-ligne"), modele = l[l.length - 1], nv = modele.cloneNode(true);
      nv.dataset.telI = l.length; nv.querySelector("[data-tel-num]").value = ""; nv.querySelector("[data-tel-type]").value = "perso";
      nv.querySelector("[data-tel-suppr]").addEventListener("click", () => { nv.remove(); enregistrer(lire()); });
      modele.after(nv); nv.querySelector("[data-tel-num]").focus();
    });
  });
  mountedContainer.querySelectorAll("[data-coord-email]").forEach(inp => inp.addEventListener("change", async () => {
    const nom = inp.dataset.coordEmail;
    await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), email: inp.value.trim() });
  }));
  mountedContainer.querySelectorAll("[data-fiche-adresse]").forEach(inp => inp.addEventListener("change", async () => {
    const nom = inp.dataset.ficheAdresse;
    await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), adresseDomicile: inp.value.trim() });
  }));
  mountedContainer.querySelectorAll("[data-fiche-association]").forEach(sel => sel.addEventListener("change", async () => {
    const nom = sel.dataset.ficheAssociation;
    const co = state.coordonnees[nom] || {};
    const garde = (SITES_PAR_ASSO[sel.value] || []).some(x => normSiteCg(x) === normSiteCg(co.sitePrincipal));
    const n = { ...co, association: sel.value, sitePrincipal: garde ? co.sitePrincipal : "" };
    await saveCoordonnee(nom, n); state.coordonnees[nom] = n; renderAll();
  }));
  mountedContainer.querySelectorAll("[data-fiche-nomfamille]").forEach(inp => inp.addEventListener("change", async () => {
    const nom = inp.dataset.ficheNomfamille;
    await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), nomFamille: inp.value.trim() });
  }));
  mountedContainer.querySelectorAll("[data-fiche-uid]").forEach(sel => sel.addEventListener("change", async () => {
    const nom = sel.dataset.ficheUid;
    try {
      // Un compte ne peut être lié qu'à une seule personne du planning.
      for (const [autre, co] of Object.entries(state.coordonnees || {})) {
        if (autre !== nom && sel.value && co?.uid === sel.value) await saveCoordonnee(autre, { ...co, uid: "" });
      }
      await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), uid: sel.value });
      window.toast?.("✓ Compte lié enregistré");
    } catch (e) {
      console.error("lien compte:", e);
      alert("Échec de l'enregistrement du compte lié : " + (e.message || e));
    }
  }));
  mountedContainer.querySelectorAll("[data-fiche-statut]").forEach(sel => sel.addEventListener("change", async () => {
    const nom = sel.dataset.ficheStatut;
    await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), statut: sel.value });
  }));
  mountedContainer.querySelectorAll("[data-fiche-siteprincipal]").forEach(inp => inp.addEventListener("change", async () => {
    const nom = inp.dataset.ficheSiteprincipal;
    await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), sitePrincipal: inp.value.trim() });
  }));
  mountedContainer.querySelectorAll("[data-fiche-forfait]").forEach(cb => cb.addEventListener("change", async () => {
    const nom = cb.dataset.ficheForfait;
    await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), forfaitJours: cb.checked });
  }));
  mountedContainer.querySelectorAll("[data-fiche-vehicule]").forEach(cb => cb.addEventListener("change", async () => {
    const nom = cb.dataset.ficheVehicule;
    await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), vehiculeService: cb.checked });
  }));
  mountedContainer.querySelectorAll("[data-fiche-km-service]").forEach(inp => inp.addEventListener("change", async () => {
    const nom = inp.dataset.ficheKmService;
    await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), kmDomicileService: parseFloat(inp.value) || 0 });
  }));
  mountedContainer.querySelectorAll("[data-fiche-tel2]").forEach(inp => inp.addEventListener("change", async () => {
    const nom = inp.dataset.ficheTel2;
    await saveCoordonnee(nom, { ...(state.coordonnees[nom] || {}), telephone2: inp.value.trim() });
  }));
  mountedContainer.querySelectorAll("[data-generer-note]").forEach(btn => btn.addEventListener("click", async () => {
    const nom = btn.dataset.genererNote;
    const mois = document.getElementById(`fiche-mois-${nom}`).value;
    ui.noteFraisMois = mois;
    ouvrirApercuNoteFrais(nom, mois);
  }));
}

// Calcule les lignes de la note de frais (une par jour travaillé) sans
// rien afficher — réutilisé à la fois pour l'aperçu modifiable et pour
// l'impression finale, qui part des valeurs éventuellement corrigées
// dans l'aperçu plutôt que de tout recalculer depuis les interventions.
// reedition : refaire la note d'un mois dont le remboursement a déjà été demandé
// (jours déjà marqués inclus, mois seul) — rien n'est modifié dans les interventions.
function calculerLignesNoteFrais(nom, mois, touteLHistoire = false, { reedition = false } = {}) {
  const c = state.coordonnees[nom] || {};
  const kmAllerRetour = c.kmDomicileService || 0;
  const interventionsRetenues = state.interventions
    .filter(i => estIntervenant(i, nom) && i.date && !(i.recurrenceId || i.origine === "planning") && !i.supprimeLe && (reedition ? i.fraisRembourse : !i.fraisRembourse) && !i.vehiculeService && !c.vehiculeService && (reedition ? i.date.startsWith(mois) : (touteLHistoire || i.date.startsWith(mois))))
    .sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  const parJour = new Map();
  interventionsRetenues.forEach(i => {
    if (!parJour.has(i.date)) parJour.set(i.date, []);
    parJour.get(i.date).push(i);
  });
  // Nom du site sans son adresse mail (ex. « Etablieres (secretariat-lycee@…) » → « Etablieres »).
  const sansMail = (x) => String(x || "").replace(/\s*\([^()]*@[^()]*\)/g, "").replace(/\s*[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "").trim();
  return [...parJour.keys()].sort().map(jour => {
    const interventionsJour = parJour.get(jour).map(i => ({ ...i, site: sansMail(i.site) }));
    return {
      date: jour,
      lieuDepart: c.adresseDomicile || "—",
      villeDestination: `${SERVICE_TECHNIQUE_NOM} — ${SERVICE_TECHNIQUE_ADRESSE}`,
      numeros: interventionsJour.map(i => i.numero).filter(Boolean).join(", "),
      nature: interventionsJour.map(i => `${i.site}${i.type ? " (" + i.type + ")" : ""}`).join(" ; "),
      km: kmAllerRetour,
      fraisAnnexes: "",
      incluse: true,
      interventionIds: interventionsJour.map(i => i.id),
      sites: [...new Set(interventionsJour.map(i => i.site).filter(Boolean))].join(", "),
    };
  });
}

// Ouvre l'aperçu modifiable — avant impression, pour permettre de
// corriger le nombre de km d'un jour précis si le trajet habituel n'a
// pas été suivi ce jour-là (autre point de départ, déplacement
// exceptionnel...), plutôt que d'imprimer une valeur figée à l'aveugle.
function ouvrirApercuNoteFrais(nom, mois, declencheePar = null, touteLHistoire = false) {
  const statusEl = document.getElementById(`fiche-note-status-${nom}`);
  const c = state.coordonnees[nom] || {};
  let lignes = calculerLignesNoteFrais(nom, mois, touteLHistoire), reedition = false;
  if (!lignes.length && !touteLHistoire) { lignes = calculerLignesNoteFrais(nom, mois, false, { reedition: true }); reedition = lignes.length > 0; }
  if (lignes.length === 0) { const msg = touteLHistoire ? "Aucune intervention non remboursée pour l'instant." : "Aucune intervention pour ce mois."; if (statusEl) statusEl.innerHTML = `<span class="hint">${msg}</span>`; else window.toast(msg); return; }
  if (!c.kmDomicileService) {
    const msg = `⚠️ Kilomètres domicile ↔ ${SERVICE_TECHNIQUE_NOM} non renseignés pour ${nom}. Complète-les dans sa fiche (Coordonnées) avant de générer.`;
    if (statusEl) statusEl.innerHTML = `<span style="color:var(--red)">${esc(msg)}</span>`; else window.toast(msg, "error");
    return;
  }
  if (statusEl) statusEl.innerHTML = "";
  ui.noteFraisPreview = { nom, mois, lignes, declencheePar, touteLHistoire, reedition };
  renderAll();
}

function renderApercuNoteFrais() {
  const { lignes, nom, mois, declencheePar, touteLHistoire, reedition } = ui.noteFraisPreview;
  const totalKm = lignes.filter(l => l.incluse).reduce((s, l) => s + (parseFloat(l.km) || 0), 0);
  const nbIncluses = lignes.filter(l => l.incluse).length;
  return `
    <div class="form-card" style="margin-top:12px;background:var(--panel)">
      <h4 style="margin:0 0 8px;font-size:13px;color:var(--gold)">Aperçu — décoche les journées à ne pas inclure, modifie le trajet si besoin, avant d'imprimer</h4>
      ${reedition ? `<p class="hint" style="margin:0 0 10px;color:var(--teal)">↻ Réédition : le remboursement de ce mois a déjà été demandé. Corrige ce qu'il faut et refais le PDF — rien d'autre n'est modifié.</p>` : ""}
      <label ${reedition ? 'style="display:none"' : ""} style="display:flex;align-items:center;gap:6px;font-size:12px;margin:0 0 10px">
        <input type="checkbox" id="note-frais-tout-historique" ${touteLHistoire ? "checked" : ""} style="width:15px;height:15px;accent-color:var(--gold)">
        Inclure tout l'historique non remboursé (pas seulement ce mois)
      </label>
      <div class="table-wrap">
        <table style="font-size:12px">
          <thead><tr><th></th><th>Date</th><th>N° intervention</th><th>Nature</th><th>Ville de destination</th><th>Km A/R</th><th>Frais annexes</th></tr></thead>
          <tbody>
            ${lignes.map((l, i) => `
              <tr style="${l.incluse ? "" : "opacity:.45"}">
                <td><input type="checkbox" data-note-incluse="${i}" ${l.incluse ? "checked" : ""} style="width:16px;height:16px;accent-color:var(--gold)"></td>
                <td>${new Date(l.date).toLocaleDateString("fr-FR")}</td>
                <td style="font-family:ui-monospace,monospace;font-size:11px">${esc(l.numeros || "—")}</td>
                <td>${esc(l.nature)}</td>
                <td><input data-note-destination="${i}" value="${esc(l.villeDestination)}" style="width:200px" ${l.incluse ? "" : "disabled"}></td>
                <td><input type="number" min="0" step="0.1" data-note-km="${i}" value="${l.km}" style="width:80px" ${l.incluse ? "" : "disabled"}></td>
                <td><input data-note-frais="${i}" value="${esc(l.fraisAnnexes)}" placeholder="ex. repas x2" style="width:140px" ${l.incluse ? "" : "disabled"}></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <p class="hint" style="margin:8px 0 0">Total : ${totalKm.toFixed(1)} km sur ${nbIncluses} journée(s) sélectionnée(s) (sur ${lignes.length})</p>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button class="add-btn" id="note-frais-pdf" ${nbIncluses === 0 ? 'disabled style="opacity:.5"' : ''} style="font-size:12px">📄 Export PDF</button><button class="nav-btn" id="note-frais-imprimer" ${nbIncluses === 0 ? 'disabled style="opacity:.5"' : ''} style="font-size:12px" title="Imprimer">🖨 (${nbIncluses})</button>
        <button class="nav-btn" id="note-frais-marquer-rembourse" ${reedition ? "hidden" : ""} ${nbIncluses === 0 ? 'disabled style="opacity:.5"' : ''} style="font-size:12px;border-color:var(--teal);color:var(--teal)" title="À utiliser une fois le remboursement obtenu, pour ne plus faire réapparaître ces journées la prochaine fois">✓ Marquer remboursement demandé</button>
        <button class="nav-btn" id="note-frais-annuler" style="font-size:12px">Annuler</button>
      </div>
    </div>
  `;
}

function attacherApercuNoteFraisListeners() {
  if (!ui.noteFraisPreview) return;
  mountedContainer.querySelectorAll("[data-note-incluse]").forEach(cb => cb.addEventListener("change", () => {
    ui.noteFraisPreview.lignes[parseInt(cb.dataset.noteIncluse, 10)].incluse = cb.checked;
    renderAll();
  }));
  mountedContainer.querySelectorAll("[data-note-destination]").forEach(inp => inp.addEventListener("input", () => {
    ui.noteFraisPreview.lignes[parseInt(inp.dataset.noteDestination, 10)].villeDestination = inp.value;
  }));
  mountedContainer.querySelectorAll("[data-note-km]").forEach(inp => inp.addEventListener("input", () => {
    ui.noteFraisPreview.lignes[parseInt(inp.dataset.noteKm, 10)].km = parseFloat(inp.value) || 0;
  }));
  mountedContainer.querySelectorAll("[data-note-frais]").forEach(inp => inp.addEventListener("input", () => {
    ui.noteFraisPreview.lignes[parseInt(inp.dataset.noteFrais, 10)].fraisAnnexes = inp.value;
  }));
  document.getElementById("note-frais-tout-historique")?.addEventListener("change", (e) => {
    const { nom, declencheePar } = ui.noteFraisPreview;
    const mois = ui.noteFraisMois;
    ouvrirApercuNoteFrais(nom, mois, declencheePar, e.target.checked);
  });
  document.getElementById("note-frais-annuler")?.addEventListener("click", () => { ui.noteFraisPreview = null; renderAll(); });
  document.getElementById("note-frais-pdf")?.addEventListener("click", (e) => {
    const { nom, mois, lignes } = ui.noteFraisPreview;
    imprimerNoteDeFrais(nom, mois, lignes.filter(l => l.incluse), { pdf: e.currentTarget });
  });
  document.getElementById("note-frais-imprimer")?.addEventListener("click", () => {
    const { nom, mois, lignes } = ui.noteFraisPreview;
    imprimerNoteDeFrais(nom, mois, lignes.filter(l => l.incluse));
  });
  document.getElementById("note-frais-marquer-rembourse")?.addEventListener("click", async () => {
    const lignesIncluses = ui.noteFraisPreview.lignes.filter(l => l.incluse);
    const idsATraiter = lignesIncluses.flatMap(l => l.interventionIds || []);
    if (idsATraiter.length === 0) return;
    if (!(await window.confirmDialog(`Marquer ${lignesIncluses.length} journée(s) comme remboursement demandé ? Elles ne réapparaîtront plus dans les prochaines notes de frais.`, { texteValider: "Marquer" }))) return;
    try {
      await Promise.all(idsATraiter.map(id => updateIntervention(id, { fraisRembourse: true })));
      window.toast(`${lignesIncluses.length} journée(s) marquée(s) comme remboursement demandé.`, "success");
      ui.noteFraisPreview = null;
      renderAll();
    } catch (e) {
      window.toast("Erreur : " + (e.message || e), "error");
    }
  });
}

// Génère et imprime la note de frais de déplacements du mois pour un
// technicien, en reproduisant le formulaire officiel papier (CG01) du
// groupe Établières — imprimable/enregistrable en PDF via la boîte de
// dialogue d'impression du navigateur. Part des lignes de l'aperçu
// (éventuellement corrigées à la main) plutôt que de tout recalculer.
function imprimerNoteDeFrais(nom, mois, lignes, { pdf = null } = {}) {
  const c = state.coordonnees[nom] || {};
  const [annee, moisNum] = mois.split("-").map(Number);
  const totalKm = lignes.reduce((s, l) => s + (parseFloat(l.km) || 0), 0);
  const nomMois = new Date(annee, moisNum - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const coche = (condition) => condition ? "☒" : "☐";

  // Formulaire officiel CG01 (MAJ 15/10/2026) : la page imprimée est le document lui-même
  // (image du formulaire Word, mise en page inchangée) ; l'appli ne fait qu'écrire dessus,
  // aux emplacements prévus. Coordonnées en points (page A4 = 595,3 × 841,9 pt).
  const W = 595.3, H = 841.9;
  const pos = (x, y) => `left:${(x / W * 100).toFixed(3)}%;top:${(y / H * 100).toFixed(3)}%`;
  const croix = (x, y) => `<span class="cg-x" style="${pos(x + 1.3, y + 1.4)}">✕</span>`;
  const txt = (x, y, t, w, extra = "") => `<span class="cg-t" style="${pos(x, y)};width:${(w / W * 100).toFixed(3)}%;${extra}">${t}</span>`;
  const asso = String(c.association || "ECOLE").toUpperCase();
  const statut = c.statut || "salarie_prive";
  const nomComplet = c.nomFamille ? nomPrenomNoteFrais(nom, c) : c.nomComplet || (() => { const u = (state.utilisateurs || []).find(x => x.uid && x.uid === c.uid); return u?.nom ? u.nom.replace(/\b\p{L}/gu, m => m.toUpperCase()) : nom; })();
  // Cases à cocher : position (x, y) de chaque case sur le formulaire.
  const CASES_ASSO = { ECOLE: [93, 139], ARMONIA: [172, 139], AGROPOLIS: [379, 139] };
  const CASES_STATUT = { salarie_prive: 174, salarie_public: 190, etudiant: 206, intervenant: 222, intervenant_benevole: 238 };
  // Une case « SG MAINTENANCE » par association : celle de l'association du technicien.
  const CASE_SG = { ECOLE: [23, 254], ARMONIA: [164, 254], AGROPOLIS: [483, 254] }[asso] || [23, 254];
  const CASES_SITES = [
    [164, [["Centre équestre", 174], ["Rés. Valoria", 190], ["Accueil groupes", 206], ["EDP LRSY", 222], ["EDP FLC", 238], ["SG MAINTENANCE", 254]]],
    [306, [["Agro RS", 174], ["CS", 190], ["La Yole", 206], ["Les Prêles", 222], ["Le Cap", 238], ["Le Mail", 254]]],
    [377, [["Le Relais", 174], ["Le Bois blanc", 190], ["Les 3 Portes", 206], ["Chal/ Noirmoutier", 222], ["St Jean de Monts", 238], ["St Christophe", 254]]],
    [483, [["Etablières", 174], ["DR", 190], ["SVDP", 206], ["Chal /St Gilles", 222], ["SG MAINTENANCE", 254]]],
  ];
  const siteCoche = normSiteCg(c.sitePrincipal);
  let caseSite = null;
  if (siteCoche === normSiteCg("SG MAINTENANCE") || statut === "sg_maintenance") caseSite = CASE_SG;
  for (const [x, l] of CASES_SITES) for (const [n, y] of l) if (!caseSite && siteCoche && normSiteCg(n) === siteCoche) caseSite = [x, y];
  // Tableau : colonnes du formulaire, zone des lignes de 327 à 528 pt.
  const COLS = [21.6, 106.9, 218.2, 304.9, 414.7, 474.8, 567.7];
  // Texte complet (retour à la ligne dans la cellule, plus de « … ») : chaque ligne du tableau
  // prend la hauteur de sa cellule la plus longue ; on passe à la page suivante quand la zone est pleine.
  const HAUT = 329, BAS = 527, INTERL = 8.6, ECART = 3;
  const largeur = (ci) => COLS[ci + 1] - COLS[ci] - 5;
  const nbLignes = (t, ci) => Math.max(1, Math.ceil(String(t || "").length * 3.55 / largeur(ci)));
  const contenu = (l) => [new Date(l.date).toLocaleDateString("fr-FR"), l.lieuDepart, l.villeDestination, `${l.numeros ? l.numeros + " " : ""}${l.nature || ""}`, String(l.km), l.fraisAnnexes];
  const pages = [[]]; let yCour = HAUT;
  for (const l of lignes) {
    const h = Math.max(...contenu(l).map((t, ci) => nbLignes(t, ci))) * INTERL;
    if (yCour + h > BAS && pages[pages.length - 1].length) { pages.push([]); yCour = HAUT; }
    pages[pages.length - 1].push({ l, y: yCour }); yCour += h + ECART;
  }
  const cell = (ci, y, t, centre = false) => txt(COLS[ci] + 2.5, y, t, largeur(ci), (centre ? "text-align:center;" : "") + "white-space:normal;overflow-wrap:anywhere;text-overflow:clip;font-size:7.5pt;line-height:" + INTERL + "pt");
  const html = pages.map((pl, pi) => `
    <div class="print-fiche cg01-page">
      <img src="img/cg01-note-frais.jpg" alt="">
      ${txt(96, 118, esc(nomComplet), 182)}${txt(339, 118, esc(nomMois), 182)}
      ${CASES_ASSO[asso] ? croix(...CASES_ASSO[asso]) : ""}
      ${CASES_STATUT[statut] ? croix(23, CASES_STATUT[statut]) : ""}
      ${caseSite ? croix(...caseSite) : ""}
      ${pl.map(({ l, y }) => { return cell(0, y, new Date(l.date).toLocaleDateString("fr-FR"), true) + cell(1, y, esc(l.lieuDepart)) + cell(2, y, esc(l.villeDestination)) + cell(3, y, (l.numeros ? `<b>${esc(l.numeros)}</b> ` : "") + esc(l.nature)) + cell(4, y, esc(String(l.km)), true) + cell(5, y, esc(l.fraisAnnexes)); }).join("")}
      ${pi === pages.length - 1 ? cell(4, 533, `<b>${totalKm.toFixed(1).replace(".", ",")} km</b>`, true) : txt(305, 533, `<i>suite page ${pi + 2}</i>`, 108)}
    </div>`).join("");

  if (pdf) return telechargerNoteFraisPdf(html, pdf, `Note de frais - ${nomComplet} - ${nomMois}`);
  const printRoot = document.createElement("div");
  printRoot.id = "note-frais-print-root";
  printRoot.className = "print-only";
  printRoot.innerHTML = html;
  document.body.appendChild(printRoot);
  // Impression d'une seule page : le reste de l'appli est retiré de la mise en page (pas seulement
  // rendu invisible, sinon toute la hauteur de l'écran part en pages blanches), format A4 portrait.
  document.body.classList.add("impr-note-frais");
  const fin = () => { document.body.classList.remove("impr-note-frais"); printRoot.remove(); window.removeEventListener("afterprint", fin); };
  window.addEventListener("afterprint", fin);
  // Le formulaire officiel est une image : on attend qu'elle soit chargée avant d'imprimer,
  // sinon la page sort blanche (seules les croix et le texte apparaissent).
  const images = [...printRoot.querySelectorAll("img")];
  Promise.all(images.map(im => (im.complete && im.naturalWidth) ? null : new Promise(ok => { im.onload = im.onerror = ok; setTimeout(ok, 8000); })))
    .then(() => Promise.all(images.map(im => im.decode?.().catch(() => {}))))
    .then(() => {
      if (images.some(im => !im.naturalWidth)) { fin(); alert("Le formulaire officiel (image) n'a pas pu être chargé. Vérifie la connexion puis recommence."); return; }
      requestAnimationFrame(() => setTimeout(() => window.print(), 50));
    });
  setTimeout(() => { if (document.body.classList.contains("impr-note-frais")) fin(); }, 120000);
  ui.noteFraisPreview = null;
  renderAll();
}

// Export PDF direct de la note de frais (comme les rapports) : chaque page du formulaire
// est capturée telle qu'elle s'imprime, puis posée pleine page sur un A4.
async function telechargerNoteFraisPdf(html, bouton, fichier) {
  const lib = bouton?.textContent; if (bouton) { bouton.disabled = true; bouton.textContent = "⏳ Création du PDF…"; }
  const racine = document.createElement("div");
  racine.style.cssText = "position:fixed;left:0;top:0;width:210mm;opacity:0.01;pointer-events:none;z-index:-1;background:#fff";
  racine.innerHTML = html;
  document.body.appendChild(racine);
  try {
    const images = [...racine.querySelectorAll("img")];
    await Promise.all(images.map(im => (im.complete && im.naturalWidth) ? null : new Promise(ok => { im.onload = im.onerror = ok; setTimeout(ok, 8000); })));
    if (images.some(im => !im.naturalWidth)) throw new Error("formulaire officiel non chargé");
    await new Promise(r => setTimeout(r, 150));
    const html2pdf = await window.chargerLib?.("html2pdf"); if (!html2pdf) throw new Error("Librairie PDF non chargée");
    const html2canvas = await window.chargerLib?.("html2canvas"); if (!html2canvas) throw new Error("Librairie de capture non chargée");
    const doc = await html2pdf().set({ jsPDF: { unit: "mm", format: "a4", orientation: "portrait" } }).from("<div></div>", "string").toPdf().get("pdf");
    const pages = [...racine.querySelectorAll(".cg01-page")];
    for (let k = 0; k < pages.length; k++) {
      const canvas = await html2canvas(pages[k], { scale: 2, useCORS: true, backgroundColor: "#ffffff", logging: false, onclone: (d) => d.querySelectorAll("div").forEach(n => { if (n.style.opacity === "0.01") n.style.opacity = "1"; }) });
      if (k) doc.addPage();
      doc.addImage(canvas.toDataURL("image/jpeg", 0.92), "JPEG", 0, 0, 210, 296);
    }
    doc.save(`${fichier.replace(/[^\p{L}\p{N} -]/gu, "").replace(/\s+/g, " ").trim()}.pdf`);
  } catch (err) { console.error(err); window.toast?.("❌ PDF impossible : " + (err?.message || err)); }
  finally { racine.remove(); if (bouton) { bouton.disabled = false; bouton.textContent = lib; } }
}

// =================================================================
// Historique des transferts de ligne
// =================================================================
function nuitIndicatorHTML() {
  const nuit = heuresDeNuit(ui.form.heureDebut, ui.form.heureFin);
  const dimanche = ui.form.date && estDimanche(ui.form.date);
  // Aperçu en direct du repos quotidien de 11h obligatoire (art. L3121-10),
  // pendant la saisie du formulaire — avant même d'enregistrer, pour que
  // le technicien voie tout de suite à partir de quelle heure il peut
  // légalement reprendre le travail.
  const fauxIntervention = { date: ui.form.date, heureDebut: ui.form.heureDebut, heureFin: ui.form.heureFin, technicien: ui.form.technicien };
  const fin = finInterventionDateTime(fauxIntervention);
  const reposJusqua = fin ? reposObligatoireJusqua(fauxIntervention) : null;
  const decalageNecessaire = reposJusqua && reposJusqua > repriseNormaleApres(fin);
  if (!nuit && !dimanche && !decalageNecessaire) return "";
  return `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
    ${nuit > 0 ? `<span class="tag" style="background:#3A3160">🌙 ${nuit.toFixed(2)}h de nuit (21h-6h, indicatif)</span>` : ""}
    ${dimanche ? `<span class="tag" style="background:#8F5FBF">🌞 Dimanche — prime +${PRIME_DIMANCHE}€ si déplacement</span>` : ""}
    ${decalageNecessaire ? `<span class="tag" style="background:var(--gold);color:#1A1305" title="Repos quotidien de 11h consécutives (art. L3121-10 du Code du travail) — calcul indicatif">🛌 Repos 11h obligatoire : reprise possible seulement à partir du ${fmtHeureJour(reposJusqua)}</span>` : ""}
  </div>`;
}

function renderTransferts(container, user) {
  const sorted = [...state.transferts].sort((a, b) => (a.date < b.date ? 1 : -1));
  const isSuperAdmin = user?.role === "super_admin";

  container.innerHTML = `
    <div class="stack">
      <p class="hint">Historique des transferts de ligne confirmés — qui a validé, et quand.${isSuperAdmin ? " En tant que Super Admin, tu peux annuler une confirmation en cas d'erreur (le transfert redevient à faire)." : ""}</p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>De</th><th>Vers</th><th>Confirmé par</th><th>Le</th>${isSuperAdmin ? "<th></th>" : ""}</tr></thead>
          <tbody>
            ${sorted.length === 0 ? `<tr><td colspan="${isSuperAdmin ? 6 : 5}" class="empty-row">Aucun transfert confirmé pour l'instant.</td></tr>` :
              sorted.map(t => `
                <tr>
                  <td>${new Date(t.date).toLocaleDateString("fr-FR")}</td>
                  <td>${esc(t.fromPerson)}</td>
                  <td>${esc(t.toPerson)}</td>
                  <td>${esc(t.confirmedByNom)}</td>
                  <td>${t.confirmedAt ? new Date(t.confirmedAt).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—"}</td>
                  ${isSuperAdmin ? `<td><button class="del-btn" data-annuler="${esc(t.date)}" style="padding:4px 10px;font-size:11px">🔄 Annuler</button></td>` : ""}
                </tr>
              `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll("[data-annuler]").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm("Annuler cette confirmation de transfert ? Le bandeau redeviendra actif pour le refaire.")) return;
      btn.disabled = true;
      try {
        await annulerTransfert(btn.dataset.annuler);
      } catch (e) {
        window.toast("Échec de l'annulation : " + (e.message || e));
        btn.disabled = false;
      }
    });
  });
}

// Éditeur commun "Noms des personnes" (ajout/retrait/renommage des N1 et
// N2) — utilisé à la fois depuis Astreinte (Calendrier) et Coordonnées,
// pour ne pas avoir à naviguer entre les deux pour la même chose.
// Le mot à utiliser pour un jour à 0h dépend du régime de travail de la
// personne : "RTT" pour un forfait jours (ex. cadre), "Jour à 0" pour
// une modulation horaire (ex. technicien) — les deux visent la même
// case du fichier PRTT (RR/R ou case vide), seul le mot change à
// l'affichage. Par défaut (régime non précisé) : "Jour à 0".
function libelleRtt(nom) {
  return (state.people.regimes || {})[nom] === "forfait" ? "RTT" : "Jour à 0";
}

function renderNomsEditor() {
  return `
    <details class="names-editor" style="background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:11px 15px">
      <summary style="cursor:pointer;font-size:13px;font-weight:600;color:var(--text-dim)">Noms des personnes</summary>
      <p style="font-size:11px;color:var(--text-dim);margin:10px 0">Ajouter ou retirer une personne du niveau 1 (réception d'appel) ou du niveau 2 (intervention, techniciens) — le calendrier se réajuste automatiquement. En N1, la 1ʳᵉ personne de la liste assure l'astreinte en continu ; les suivantes ne prennent le relais qu'en cas d'absence de la précédente, dans l'ordre. Le régime de travail détermine juste le mot utilisé pour un jour à 0h (RTT pour un forfait jours, Jour à 0 pour une modulation horaire) — sans effet sur le calendrier. Décoche "Astreinte" pour une personne présente dans la liste (note de frais, planning individuel, interventions) mais qui ne doit jamais être tirée au sort dans le roulement — ex. un agent qui n'est pas d'astreinte. Pour un technicien qui rejoint le roulement à une date précise (ex. un nouveau recruté à partir du 1ᵉʳ janvier), renseigne sa "Date de début" : il reste dans la liste mais n'est considéré disponible qu'à partir de cette date — inutile de lui créer une absence pour la période avant son arrivée, et le rattrapage se fait automatiquement au prorata de son temps de présence.</p>
      <label style="display:flex;align-items:center;gap:8px;font-size:12px;margin:4px 0 12px;max-width:340px">
        <span style="flex:1">Heure de prise de poste habituelle (repos 11h)<br><span style="font-size:10px;color:var(--text-dim);font-weight:400">Sert à calculer l'heure de reprise autorisée après une intervention d'astreinte.</span></span>
        <input type="time" id="heure-reprise-defaut" value="${esc(state.people.heureRepriseDefaut || "08:00")}" style="width:90px">
      </label>
      <p style="font-size:12px;font-weight:700;margin:10px 0 6px">Niveau 1 — réception</p>
      <div class="form-grid">
        ${state.people.n1.map((name, i) => `
          <label style="display:flex;align-items:center;gap:6px">
            <span style="flex:1">N1 — ${i === 0 ? "Principal" : "Remplaçant" + (state.people.n1.length > 2 ? " " + i : "")}<input data-name-group="n1" data-name-idx="${i}" value="${esc(name)}"></span>
            <span style="margin-top:18px"><select data-name-regime="${esc(name)}"><option value="horaire" ${(state.people.regimes || {})[name] !== "forfait" ? "selected" : ""}>Modulation horaire</option><option value="forfait" ${(state.people.regimes || {})[name] === "forfait" ? "selected" : ""}>Forfait jours</option></select></span>
            <label style="display:flex;flex-direction:column;gap:2px;margin-top:8px;font-size:10px;white-space:nowrap">Date de début<input type="date" data-name-debut="${esc(name)}" value="${esc((state.people.datesDebut || {})[name] || "")}" style="width:130px"></label>
            <label style="display:flex;align-items:center;gap:3px;margin-top:18px;font-size:10px;white-space:nowrap"><input type="checkbox" data-name-astreinte="${esc(name)}" ${(state.people.astreinteActive || {})[name] !== false ? "checked" : ""} style="width:14px;height:14px">Astreinte</label>
            ${state.people.n1.length > 1 ? `<button type="button" class="del-btn" data-name-del="n1:${i}" title="Retirer" style="margin-top:18px">🗑️</button>` : ""}
          </label>
        `).join("")}
      </div>
      <button type="button" class="nav-btn" id="names-add-n1" style="margin-top:8px;font-size:12px">➕ Ajouter une personne en N1</button>
      <div id="names-add-n1-form" style="display:none;gap:8px;margin-top:8px">
        <input id="names-add-n1-input" placeholder="Nom" style="flex:1">
        <button type="button" class="add-btn" id="names-add-n1-valider" style="font-size:12px">Ajouter</button>
      </div>

      <p style="font-size:12px;font-weight:700;margin:16px 0 6px">Niveau 2 — intervention</p>
      <div class="form-grid">
        ${state.people.n2.map((name, i) => `
          <label style="display:flex;align-items:center;gap:6px">
            <span style="flex:1">N2 — Technicien ${i + 1}<input data-name-group="n2" data-name-idx="${i}" value="${esc(name)}"></span>
            <span style="margin-top:18px"><select data-name-regime="${esc(name)}"><option value="horaire" ${(state.people.regimes || {})[name] !== "forfait" ? "selected" : ""}>Modulation horaire</option><option value="forfait" ${(state.people.regimes || {})[name] === "forfait" ? "selected" : ""}>Forfait jours</option></select></span>
            <label style="display:flex;flex-direction:column;gap:2px;margin-top:8px;font-size:10px;white-space:nowrap">Date de début<input type="date" data-name-debut="${esc(name)}" value="${esc((state.people.datesDebut || {})[name] || "")}" style="width:130px"></label>
            <label style="display:flex;align-items:center;gap:3px;margin-top:18px;font-size:10px;white-space:nowrap"><input type="checkbox" data-name-astreinte="${esc(name)}" ${(state.people.astreinteActive || {})[name] !== false ? "checked" : ""} style="width:14px;height:14px">Astreinte</label>
            ${state.people.n2.length > 1 ? `<button type="button" class="del-btn" data-name-del="n2:${i}" title="Retirer" style="margin-top:18px">🗑️</button>` : ""}
          </label>
        `).join("")}
      </div>
      <button type="button" class="nav-btn" id="names-add-n2" style="margin-top:8px;font-size:12px">➕ Ajouter une personne en N2</button>
      <div id="names-add-n2-form" style="display:none;gap:8px;margin-top:8px">
        <input id="names-add-n2-input" placeholder="Nom" style="flex:1">
        <button type="button" class="add-btn" id="names-add-n2-valider" style="font-size:12px">Ajouter</button>
      </div>
    </details>
  `;
}

function attacherNomsEditorListeners(container, onSaved) {
  container.querySelector("#heure-reprise-defaut")?.addEventListener("change", async (e) => {
    await savePeople({ ...state.people, heureRepriseDefaut: e.target.value || "08:00" });
  });
  container.querySelectorAll("input[data-name-group]").forEach(inp => {
    inp.addEventListener("change", async () => {
      const grp = inp.dataset.nameGroup, idx = parseInt(inp.dataset.nameIdx, 10);
      const val = inp.value.trim(); if (!val) return;
      const next = { ...state.people, [grp]: [...state.people[grp]] };
      next[grp][idx] = val;
      await savePeople(next);
    });
  });
  container.querySelectorAll("[data-name-del]").forEach(btn => btn.addEventListener("click", async () => {
    const [grp, idxStr] = btn.dataset.nameDel.split(":");
    const idx = parseInt(idxStr, 10);
    const nomRetire = state.people[grp][idx];
    if (!(await window.confirmDialog(`Retirer "${nomRetire}" du roulement ${grp.toUpperCase()} ? L'historique des astreintes déjà passées n'est pas modifié.`, { danger: true, texteValider: "Retirer" }))) return;
    const next = { ...state.people, [grp]: state.people[grp].filter((_, i) => i !== idx) };
    await savePeople(next);
  }));
  container.querySelectorAll("[data-name-regime]").forEach(sel => sel.addEventListener("change", async () => {
    const nom = sel.dataset.nameRegime;
    const regimes = { ...(state.people.regimes || {}), [nom]: sel.value };
    await savePeople({ ...state.people, regimes });
  }));
  container.querySelectorAll("[data-name-astreinte]").forEach(chk => chk.addEventListener("change", async () => {
    const nom = chk.dataset.nameAstreinte;
    const astreinteActive = { ...(state.people.astreinteActive || {}), [nom]: chk.checked };
    await savePeople({ ...state.people, astreinteActive });
  }));
  container.querySelectorAll("[data-name-debut]").forEach(inp => inp.addEventListener("change", async () => {
    const nom = inp.dataset.nameDebut;
    const datesDebut = { ...(state.people.datesDebut || {}) };
    if (inp.value) datesDebut[nom] = inp.value; else delete datesDebut[nom];
    await savePeople({ ...state.people, datesDebut });
  }));
  document.getElementById("names-add-n1")?.addEventListener("click", () => {
    const form = document.getElementById("names-add-n1-form");
    form.style.display = "flex";
    document.getElementById("names-add-n1-input").focus();
  });
  document.getElementById("names-add-n1-valider")?.addEventListener("click", async () => {
    const nom = document.getElementById("names-add-n1-input").value.trim(); if (!nom) return;
    await savePeople({ ...state.people, n1: [...state.people.n1, nom] });
  });
  document.getElementById("names-add-n2")?.addEventListener("click", () => {
    const form = document.getElementById("names-add-n2-form");
    form.style.display = "flex";
    document.getElementById("names-add-n2-input").focus();
  });
  document.getElementById("names-add-n2-valider")?.addEventListener("click", async () => {
    const nom = document.getElementById("names-add-n2-input").value.trim(); if (!nom) return;
    await savePeople({ ...state.people, n2: [...state.people.n2, nom] });
  });
}

// =================================================================
// Planning individuel — calendrier annuel d'une personne (congés,
// RTT, arrêts de travail et interventions), y compris pour quelqu'un
// qui n'est pas dans le roulement d'astreinte (ex. un agent des
// espaces verts). Les absences importées depuis un fichier PRTT
// (voir prtt-import.js) alimentent automatiquement ce planning
// puisqu'elles sont enregistrées comme n'importe quelle absence.
// =================================================================
// Affiché en année scolaire (septembre → août), comme le reste du module
// astreinte (YEAR_START/YEAR_END) plutôt qu'en année civile — "année N"
// signifie ici "année scolaire N → N+1".
const PLANNING_MOIS_SCOLAIRE = [
  { label: "Septembre", mois: 8, decalage: 0 }, { label: "Octobre", mois: 9, decalage: 0 },
  { label: "Novembre", mois: 10, decalage: 0 }, { label: "Décembre", mois: 11, decalage: 0 },
  { label: "Janvier", mois: 0, decalage: 1 }, { label: "Février", mois: 1, decalage: 1 },
  { label: "Mars", mois: 2, decalage: 1 }, { label: "Avril", mois: 3, decalage: 1 },
  { label: "Mai", mois: 4, decalage: 1 }, { label: "Juin", mois: 5, decalage: 1 },
  { label: "Juillet", mois: 6, decalage: 1 }, { label: "Août", mois: 7, decalage: 1 },
];
function anneeScolaireCourante() {
  const d = new Date();
  return d.getMonth() >= 8 ? d.getFullYear() : d.getFullYear() - 1;
}
function moisScolaireIdxCourant() {
  const m = new Date().getMonth();
  const idx = PLANNING_MOIS_SCOLAIRE.findIndex(x => x.mois === m);
  return idx === -1 ? 0 : idx;
}
const JOURS_SEMAINE = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

function absenceDuJour(person, dateStr) {
  return state.absences.find(a => a.person === person && dateStr >= a.start && dateStr <= a.end && compteCeJour(a, dateStr)) || null;
}

// ---- Sélecteur association / sous-service / site, réutilisé par le
// formulaire de récurrence et l'ajout ponctuel du planning individuel
// (même logique en cascade que le formulaire d'intervention principal).
function assocInfo(assocNom) {
  const a = associationEffective(assocNom);
  if (!a) return { groupes: [], hasSansGroupe: false, sites: [] };
  const groupes = [...new Set(a.sites.filter(s => s.groupe).map(s => s.groupe))];
  return { groupes, hasSansGroupe: a.sites.some(s => !s.groupe), sites: a.sites };
}
function siteSelectorHTML(idPrefix, form) {
  const info = assocInfo(form.association);
  const sites = info.sites.filter(s => form.groupe ? s.groupe === form.groupe : !s.groupe);
  const siteDisabled = !form.association || (info.groupes.length > 0 && !form.groupe && !info.hasSansGroupe);
  return `
    <label>Association
      <select id="${idPrefix}-association">
        <option value="">— Choisir —</option>
        ${state.associations.map(a => `<option value="${esc(a.nom)}" ${form.association === a.nom ? "selected" : ""}>${esc(a.nom)}</option>`).join("")}
      </select>
    </label>
    ${info.groupes.length > 0 ? `
    <label>Sous-service
      <select id="${idPrefix}-groupe">
        ${info.hasSansGroupe ? `<option value="" ${!form.groupe ? "selected" : ""}>— Aucun —</option>` : `<option value="">— Choisir —</option>`}
        ${info.groupes.map(g => `<option value="${esc(g)}" ${form.groupe === g ? "selected" : ""}>${esc(g)}</option>`).join("")}
      </select>
    </label>` : ""}
    <label>Site
      <select id="${idPrefix}-site" ${siteDisabled ? "disabled" : ""}>
        <option value="">— Choisir —</option>
        ${sites.map(s => `<option value="${esc(s.nom)}" ${form.site === s.nom ? "selected" : ""}>${esc(s.nom)}</option>`).join("")}
      </select>
    </label>`;
}
function attacherSiteSelectorListeners(idPrefix, form) {
  document.getElementById(`${idPrefix}-association`)?.addEventListener("change", (e) => { form.association = e.target.value; form.groupe = ""; form.site = ""; renderAll(); });
  document.getElementById(`${idPrefix}-groupe`)?.addEventListener("change", (e) => { form.groupe = e.target.value; form.site = ""; renderAll(); });
  document.getElementById(`${idPrefix}-site`)?.addEventListener("change", (e) => { form.site = e.target.value; });
}

// Convertit le jour de récurrence (0=Lundi..6=Dimanche, ordre affiché à
// l'écran) vers la convention Date#getDay() (0=Dimanche..6=Samedi).
// Matérialise, pour une récurrence donnée, les vraies interventions
// manquantes sur les ~4 prochains mois glissants (dé-duplication sur
// recurrenceId + date) — à relancer périodiquement pour prolonger le
// planning au fur et à mesure. Chaque intervention générée reste un
// document "interventions" normal, éditable/supprimable individuellement
// sans affecter la règle de récurrence.
async function genererInterventionsRecurrence(rec, user) {
  const horizon = addDays(new Date(), 120);
  // Pas de passage pendant les congés / absences de la personne.
  const dates = sansAbsences(genererOccurrencesRecurrence(rec, horizon), rec.person, state.absences);
  // Passages déjà générés qui tombent maintenant pendant un congé / une absence
  // (saisie après coup) : on les retire s'ils ne sont pas encore faits.
  const auj = dateKey(new Date()), garder = new Set(dates);
  for (const i of state.interventions.filter(x => x.recurrenceId === rec.id && x.genereAuto && !x.supprimeLe && x.date >= auj && !garder.has(x.date) && !x.compteRendu && !x.transmis)) {
    if (sansAbsences([i.date], rec.person, state.absences).length === 0) { try { await envoyerInterventionCorbeille(i.id); } catch (e) { console.warn("Retrait passage pendant absence :", e); } }
  }
  const dejaGenerees = new Set(state.interventions.filter(i => i.recurrenceId === rec.id).map(i => i.date));
  const aCreer = dates.filter(d => !dejaGenerees.has(d));
  const duree = dureeHeures(rec.heureDebut, rec.heureFin);
  for (const date of aCreer) {
    await addIntervention({
      date, technicien: rec.person, association: rec.association || "", groupe: rec.groupe || "", site: rec.site || "",
      type: rec.type || "Espaces verts", heures: duree !== null ? duree : 0,
      heureDebut: rec.heureDebut || "", heureFin: rec.heureFin || "", description: rec.description || "",
      heuresNuit: 0, primeDimanche: estDimanche(date) ? PRIME_DIMANCHE : 0, photos: [],
      appelN1: false, n1Contacte: "", motifAppelN1: "", decisionN1: "",
      recurrenceId: rec.id, genereAuto: true,
      createdBy: user.uid, createdByName: user.nom || user.email,
    });
  }
  return aCreer.length;
}

// Tournées hebdomadaires sur site (planning « présence sur site » du 18/11/2026).
// Créées en un clic depuis le planning individuel ; jours = 0 lundi … 4 vendredi.
const TOURNEES_SITES = {
  yann: [[0, "bois blanc", 1, "2026-11-23"], [1, "relais", 1, "2026-11-24"], [2, "le mail", 1, "2026-11-25"], [3, "3 portes", 1, "2026-11-26"]],
  kevin: [[0, "preles", 2, "2026-11-23"], [0, "le cap", 2, "2026-11-30"], [1, "la yole", 1, "2026-11-24"], [3, "resagropolisrs", 1, "2026-11-26"], [4, "cecile sauvage", 1, "2026-11-27"]],
};
function tourneesPrevues(person) {
  const p = sansAccentSite(person), cle = Object.keys(TOURNEES_SITES).find(k => p.split(/\s+/).includes(k) || p.startsWith(k));
  if (!cle) return null;
  const dejaLa = state.recurrences.some(r => r.person === person && /tourn/i.test(r.type || ""));
  if (dejaLa) return null;
  return TOURNEES_SITES[cle].map(([jour, motCle, freq, debut]) => {
    let trouve = null;
    for (const a of state.associations) {
      // On préfère le site « RS - … » (résidences) si plusieurs correspondent.
      // Sites effectifs (association + fiches « Dossiers de site »), sous-service Résidence en priorité.
      const res = (x) => /^r(s|esidence)\b/.test(sansAccentSite(x.groupe));
      const cands = ((associationEffective(a.nom) || a).sites || []).filter(s => sansAccentSite(s.nom).includes(motCle));
      const s = cands.find(res) || cands[0];
      if (s && (!trouve || (res(s) && !res({ groupe: trouve.groupe })))) trouve = { association: a.nom, groupe: s.groupe || "", site: s.nom };
    }
    return { jour, motCle, freq, debut, ...(trouve || {}) };
  });
}
function renderRecurrencesPanel(person) {
  const recs = state.recurrences.filter(r => r.person === person);
  const f = ui.recurForm;
  // Une fois le panneau déplié une fois pour cette personne (manuellement, ou
  // parce qu'il y a déjà des récurrences / une édition en cours), on se
  // souvient de son état via `ui.recurDetailsOpen` : sans ça, chaque saisie
  // dans le formulaire (ex. choix de l'association) déclenche un renderAll()
  // qui recalculait "open" à partir de recs.length/recurEditingId et
  // refermait le panneau en pleine saisie.
  if (ui.recurDetailsOpen[person] === undefined) ui.recurDetailsOpen[person] = recs.length > 0 || !!ui.recurEditingId;
  const isOpen = ui.recurDetailsOpen[person];
  return `
    <details id="rf-details" class="names-editor" style="background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:11px 15px" ${isOpen ? "open" : ""}>
      <summary style="cursor:pointer;font-size:13px;font-weight:600;color:var(--text-dim)">🔁 Planning récurrent — entretiens réguliers de ${esc(person)}</summary>
      ${(() => { const t = tourneesPrevues(person); if (!t) return ""; const ko = t.filter(x => !x.site);
        return `<div style="margin:10px 0;padding:10px 12px;border-radius:10px;background:rgba(184,134,11,.12);border-left:4px solid var(--gold)">
          <b>🗓️ Tournées sur site de ${esc(person)}</b> (une journée par site et par semaine, sauf congés)<br>
          <span style="font-size:12px">${t.map(x => `${JOURS_SEMAINE[x.jour]}${x.freq > 1 ? " (1 sem./2)" : ""} : ${esc(x.site || "⚠️ site « " + x.motCle + " » introuvable")}`).join(" · ")}</span><br>
          <button type="button" class="add-btn" id="rf-tournees" style="margin-top:8px" ${ko.length ? "disabled" : ""}>➕ Créer ces tournées dans son planning</button>
        </div>`; })()}
      <p style="font-size:11px;color:var(--text-dim);margin:10px 0">Définis une règle (ex. "toutes les 2 semaines, le mardi, tonte de la Résidence Le Mail") puis clique "Générer" pour créer les interventions à venir (~4 mois) — elles apparaissent ensuite normalement dans l'onglet Interventions et ici (pastille violette). Reclique "Générer" de temps en temps pour prolonger le planning. Pour un entretien ponctuel hors récurrence, clique directement une date du calendrier ci-dessous.</p>
      ${recs.length ? `
      <div class="table-wrap" style="margin-bottom:12px">
        <table>
          <thead><tr><th>Fréquence</th><th>Jour</th><th>Site</th><th>Type</th><th>Période</th><th></th></tr></thead>
          <tbody>
            ${recs.map(r => `<tr>
              <td>${Number(r.frequenceSemaines) === 1 ? "Toutes les semaines" : `Toutes les ${esc(r.frequenceSemaines)} semaines`}</td>
              <td>${esc(JOURS_SEMAINE[r.jourSemaine] || "—")}</td>
              <td>${esc(r.site || "—")}</td>
              <td>${esc(r.type || "—")}</td>
              <td style="font-size:11px">${r.dateDebut ? new Date(r.dateDebut).toLocaleDateString("fr-FR") : "—"} → ${r.dateFin ? new Date(r.dateFin).toLocaleDateString("fr-FR") : "indéterminée"}</td>
              <td style="white-space:nowrap">
                <button type="button" class="nav-btn" data-recur-generer="${r.id}" style="padding:4px 8px;font-size:11px" title="Générer les prochaines interventions (jusqu'à 4 mois)">📅 Générer</button>
                <button type="button" class="nav-btn" data-recur-edit="${r.id}" style="padding:4px 8px;font-size:11px">✏️</button>
                <button type="button" class="del-btn" data-recur-del="${r.id}">🗑️</button>
              </td>
            </tr>`).join("")}
          </tbody>
        </table>
      </div>` : ""}
      <div class="form-grid">
        <label>Fréquence
          <select id="rf-freq">
            <option value="1" ${Number(f.frequenceSemaines) === 1 ? "selected" : ""}>Toutes les semaines</option>
            <option value="2" ${Number(f.frequenceSemaines) === 2 ? "selected" : ""}>Toutes les 2 semaines</option>
            <option value="3" ${Number(f.frequenceSemaines) === 3 ? "selected" : ""}>Toutes les 3 semaines</option>
            <option value="4" ${Number(f.frequenceSemaines) === 4 ? "selected" : ""}>Toutes les 4 semaines (≈ mensuel)</option>
            ${[5, 6, 8].map(n => `<option value="${n}" ${Number(f.frequenceSemaines) === n ? "selected" : ""}>Toutes les ${n} semaines</option>`).join("")}
          </select>
        </label>
        <label>Jour<select id="rf-jour">${JOURS_SEMAINE.map((j, i) => `<option value="${i}" ${Number(f.jourSemaine) === i ? "selected" : ""}>${j}</option>`).join("")}</select></label>
        ${siteSelectorHTML("rf", f)}
        <label>Type<input id="rf-type" list="types-rf" value="${esc(f.type)}"><datalist id="types-rf">${TYPE_SUGGESTIONS.map(t => `<option value="${esc(t)}">`).join("")}</datalist></label>
        <label>Heure de départ<input type="time" id="rf-heure-debut" value="${esc(f.heureDebut)}"></label>
        <label>Heure de retour<input type="time" id="rf-heure-fin" value="${esc(f.heureFin)}"></label>
        <label>Début de la récurrence<input type="date" id="rf-date-debut" value="${esc(f.dateDebut)}"></label>
        <label>Fin (optionnel)<input type="date" id="rf-date-fin" value="${esc(f.dateFin)}"></label>
        <label class="desc-field">Description<input id="rf-desc" value="${esc(f.description)}" placeholder="ex. tonte, taille de haies…"></label>
      </div>
      <button type="button" class="add-btn" id="rf-valider">${ui.recurEditingId ? "💾 Enregistrer les modifications" : "➕ Ajouter cette récurrence"}</button>
      ${ui.recurEditingId ? `<button type="button" class="nav-btn" id="rf-annuler" style="margin-left:8px">✕ Annuler</button>` : ""}
      <div id="rf-status" style="margin-top:8px;font-size:12px"></div>
    </details>
  `;
}

// Détail du jour cliqué dans le planning individuel : liste les
// interventions déjà présentes ce jour-là (avec Modifier/Supprimer —
// y compris celles générées par une récurrence) et propose le
// formulaire d'ajout/modification en dessous. Avant cet ajout, une fois
// une intervention posée sur un jour, il n'y avait aucun moyen de la
// reprendre depuis ce planning : il fallait la retrouver "à la main"
// dans la liste de l'onglet Interventions.
function renderJourDetail(person, interventionsJour) {
  if (!ui.planningQuickDate) return "";
  const f = ui.planningQuickForm;
  const dateLabel = new Date(ui.planningQuickDate).toLocaleDateString("fr-FR");
  const editing = ui.planningQuickEditingId;
  return `
    <div class="form-card" style="margin-top:10px">
      <h3 style="margin:0 0 10px;font-size:13px;color:var(--gold)">${dateLabel} — ${esc(person)}</h3>
      ${interventionsJour.length > 0 ? `
      <div class="table-wrap" style="margin-bottom:12px">
        <table style="font-size:12px">
          <thead><tr><th>Site</th><th>Type</th><th>Heures</th><th>Description</th><th></th></tr></thead>
          <tbody>
            ${interventionsJour.map(i => `<tr ${editing === i.id ? 'style="outline:2px solid var(--gold);outline-offset:-2px"' : ""}>
              <td>${esc(i.site)}</td><td>${esc(i.type)}${i.recurrenceId ? ` <span class="tag" style="font-size:9px">🔁 récurrence</span>` : ""}</td>
              <td>${i.heures} h</td><td>${esc(i.description || "—")}</td>
              <td style="white-space:nowrap"><button type="button" class="nav-btn" data-jour-edit-interv="${i.id}" style="padding:4px 8px;font-size:11px">✏️</button> <button type="button" class="del-btn" data-jour-del-interv="${i.id}" style="padding:4px 8px;font-size:11px">🗑️</button></td>
            </tr>`).join("")}
          </tbody>
        </table>
      </div>` : ""}
      <div class="form-grid">
        ${siteSelectorHTML("qf", f)}
        <label>Type<input id="qf-type" list="types-qf" value="${esc(f.type)}" placeholder="ex. Espaces verts"><datalist id="types-qf">${TYPE_SUGGESTIONS.map(t => `<option value="${esc(t)}">`).join("")}</datalist></label>
        <label>Heure de départ<input type="time" id="qf-heure-debut" value="${esc(f.heureDebut)}"></label>
        <label>Heure de retour<input type="time" id="qf-heure-fin" value="${esc(f.heureFin)}"></label>
        <label class="desc-field">Description<input id="qf-desc" value="${esc(f.description)}"></label>
      </div>
      <button type="button" class="add-btn" id="qf-valider">${editing ? "💾 Enregistrer les modifications" : "➕ Ajouter l'intervention"}</button>
      <button type="button" class="nav-btn" id="qf-annuler" style="margin-left:8px">✕ ${editing ? "Annuler la modification" : "Fermer"}</button>
      <div id="qf-status" style="margin-top:8px;font-size:12px"></div>
    </div>
  `;
}

// Vue combinée : plusieurs agendas ouverts en même temps, sur un même
// mois de l'année scolaire, pour voir d'un coup d'œil qui est présent,
// absent ou déjà en intervention ce jour-là (utile en réunion de
// planification, plutôt que d'ouvrir les plannings un par un).
// Vue « semaines » de l'équipe : 1 ou 2 semaines ouvrées, sites écrits en
// clair, absences en barres continues, 4 couleurs sobres.
const URGENCES_MATIN = { yann: 4, kevin: 2 }; // 0 = lundi … 4 = vendredi (planning du 18/11/2026)
// « LE CAP » → « Le Cap », « Blanche de castille BAT A RS » → « Blanche de Castille ».
const joliSite = (n) => siteCourt(n).replace(/\s+(BAT\b.*|RS)$/i, "").toLowerCase()
  .replace(/(^|[\s'’-])(\p{L})/gu, (m, a, c) => a + c.toUpperCase()).replace(/\b(De|Du|Des|Et)\b/g, (m) => m.toLowerCase());
function monterVueSemaines(container, personnes, couleurBinome, nbSem) {
  const lundiDe = (d) => { const x = new Date(d); x.setHours(12, 0, 0, 0); return addDays(x, -((x.getDay() + 6) % 7)); };
  if (!ui.planningMultiDebut) ui.planningMultiDebut = dateKey(lundiDe(new Date()));
  const debut = new Date(ui.planningMultiDebut + "T12:00:00");
  const jours = [];
  for (let w = 0; w < nbSem; w++) for (let i = 0; i < 5; i++) jours.push(addDays(debut, w * 7 + i));
  const auj = dateKey(new Date());
  const fin = jours[jours.length - 1];
  const fmt = (d, o) => d.toLocaleDateString("fr-FR", o);
  const STY = {
    tournee: "background:#E6F1FB;color:#0C447C;border-left:3px solid #185FA5",
    conge: "background:#FAEEDA;color:#633806", arret: "background:#FCEBEB;color:#791F1F",
    gris: "background:#F1EFE8;color:#444441", interv: "background:#EEEDFE;color:#3C3489",
  };
  const LIB = { conge: "Congé", rtt: "RTT", arret: "Arrêt de travail", enfant: "Enfant malade", mtt: "Mi-temps thérap." };
  const evtJour = (p, d) => {
    const k = dateKey(d), abs = absenceDuJour(p, k);
    if (abs) return { cle: "a" + abs.type, t: LIB[abs.type] || "Absent", sty: abs.type === "arret" ? STY.arret : STY.conge };
    const ferie = HOLIDAYS.get(k); if (ferie) return { cle: "f", t: `Férié · ${ferie}`, sty: STY.gris };
    const iv = state.interventions.filter(i => i.technicien === p && i.date === k && !i.supprimeLe);
    const t = iv.find(i => i.recurrenceId);
    if (t) return { cle: "t" + siteCourt(t.site), t: joliSite(t.site), sty: STY.tournee, titre: `${siteCourt(t.site)} — ${t.type || "Tournée"}${t.heureDebut ? ` · ${t.heureDebut}–${t.heureFin || ""}` : ""}` };
    if (iv.length) return { cle: "i" + k, t: iv.length > 1 ? `${iv.length} interventions` : `Interv. · ${siteCourt(iv[0].site) || iv[0].type || ""}`, sty: STY.interv };
    const u = URGENCES_MATIN[sansAccentSite(p).split(/\s+/)[0]];
    if (u !== undefined && (d.getDay() + 6) % 7 === u && k >= "2026-11-23") return { cle: "u" + k, t: "Urgences (matin)", sty: STY.gris };
    return null;
  };
  const cell = (i, extra = "") => `border-bottom:0.5px solid var(--border);${i % 5 === 0 && i ? "border-left:1px solid var(--border);" : ""}${extra}`;
  let h = `<div class="toolbar" style="align-items:center;margin-top:4px">
      <button type="button" class="nav-btn" id="ps-prec" aria-label="Semaine précédente">‹</button>
      <b style="font-size:15px">${fmt(debut, { day: "numeric", month: "short" })} → ${fmt(fin, { day: "numeric", month: "short", year: "numeric" })}</b>
      <button type="button" class="nav-btn" id="ps-suiv" aria-label="Semaine suivante">›</button>
      <button type="button" class="nav-btn" id="ps-auj">Aujourd'hui</button>
    </div>
    <div style="display:grid;grid-template-columns:110px repeat(${jours.length},minmax(0,1fr));font-size:12px;border:1px solid var(--border);border-radius:12px;overflow:hidden;background:var(--panel)">
      <div style="${cell(0, "background:var(--panel-2, rgba(127,127,127,.06))")}"></div>
      ${jours.map((d, i) => `<div style="${cell(i, `padding:6px 2px;text-align:center;background:${dateKey(d) === auj ? "rgba(37,99,235,.12)" : "var(--panel-2, rgba(127,127,127,.06))"}`)}"><div style="font-size:11px;color:var(--text-dim);text-transform:capitalize">${fmt(d, { weekday: "short" })}</div><div style="font-weight:700;font-size:14px">${d.getDate()}</div></div>`).join("")}`;
  personnes.forEach(p => {
    h += `<div style="${cell(0, `padding:0 10px;display:flex;align-items:center;font-weight:700;min-height:38px;${couleurBinome(p) ? `background:${couleurBinome(p)};color:#1A1305` : ""}`)}">${esc(p)}</div>`;
    const evs = jours.map(d => evtJour(p, d));
    for (let i = 0; i < jours.length;) {
      const e = evs[i];
      let n = 1;
      // Absences / fériés consécutifs (même semaine) fusionnés en une barre.
      if (e && /^[af]/.test(e.cle)) while (i + n < jours.length && (i + n) % 5 !== 0 && evs[i + n]?.cle === e.cle) n++;
      const ajd = jours.slice(i, i + n).some(d => dateKey(d) === auj);
      h += `<div style="${cell(i, `grid-column:span ${n};display:flex;align-items:center;padding:3px;${ajd ? "background:rgba(37,99,235,.06);" : ""}`)}">${e ? `<div title="${esc(e.titre || e.t)}" style="width:100%;padding:5px 8px;border-radius:${/border-left/.test(e.sty) ? "0" : "6px"};font-size:12px;font-weight:600;line-height:1.25;word-break:break-word;${e.sty}">${esc(e.t)}</div>` : ""}</div>`;
      i += n;
    }
  });
  h += `</div>
    <div style="display:flex;gap:16px;flex-wrap:wrap;font-size:12px;color:var(--text-dim);margin-top:8px">
      <span><i style="display:inline-block;width:11px;height:11px;vertical-align:-1px;${STY.tournee}"></i> Tournée sur site</span>
      <span><i style="display:inline-block;width:11px;height:11px;border-radius:3px;vertical-align:-1px;${STY.interv}"></i> Intervention</span>
      <span><i style="display:inline-block;width:11px;height:11px;border-radius:3px;vertical-align:-1px;${STY.conge}"></i> Congé / RTT</span>
      <span><i style="display:inline-block;width:11px;height:11px;border-radius:3px;vertical-align:-1px;${STY.arret}"></i> Arrêt</span>
      <span><i style="display:inline-block;width:11px;height:11px;border-radius:3px;vertical-align:-1px;${STY.gris}"></i> Urgences / férié</span>
    </div>`;
  container.querySelectorAll(".year-cal-legend, .table-wrap").forEach(e => e.remove());
  const zone = document.createElement("div"); zone.innerHTML = h;
  (container.querySelector(".stack") || container).appendChild(zone);
  const aller = (n) => { ui.planningMultiDebut = dateKey(addDays(debut, n)); renderAll(); };
  document.getElementById("ps-prec").addEventListener("click", () => aller(-7));
  document.getElementById("ps-suiv").addEventListener("click", () => aller(7));
  document.getElementById("ps-auj").addEventListener("click", () => { ui.planningMultiDebut = null; renderAll(); });
}
function renderVueMultiPersonnes(container, allPeople) {
  const year = ui.planningIndivYear;
  if (!ui.planningMultiPersonnes) ui.planningMultiPersonnes = [...allPeople];
  else ui.planningMultiPersonnes = ui.planningMultiPersonnes.filter(p => allPeople.includes(p));
  if (ui.planningMultiMoisIdx === null) ui.planningMultiMoisIdx = -2;
  // -2 = 2 semaines, -3 = 1 semaine (vue par défaut) ; -1 = année ; 0..11 = un mois.
  const vueSemaines = ui.planningMultiMoisIdx <= -2;
  const vueAnnee = ui.planningMultiMoisIdx === -1 || vueSemaines;

  // Liste des jours affichés, chacun rattaché à son mois (pour l'en-tête
  // groupé) — soit les jours d'un seul mois, soit ceux des 12 mois de
  // l'année scolaire complète (septembre → août) mis bout à bout.
  const moisAffiches = vueAnnee ? PLANNING_MOIS_SCOLAIRE : [PLANNING_MOIS_SCOLAIRE[ui.planningMultiMoisIdx]];
  const LETTRES_JOUR = ["L", "M", "M", "J", "V", "S", "D"];
  const jours = [];
  moisAffiches.forEach(m => {
    const anneeReelle = year + m.decalage;
    const nbJours = new Date(anneeReelle, m.mois + 1, 0).getDate();
    for (let i = 0; i < nbJours; i++) {
      const date = new Date(anneeReelle, m.mois, i + 1);
      jours.push({
        date, moisLabel: m.label, premierDuMois: i === 0,
        premierDeSemaine: date.getDay() === 1,
        lettreJour: LETTRES_JOUR[(date.getDay() + 6) % 7],
        ferie: HOLIDAYS.get(dateKey(date)) || null,
      });
    }
  });
  const groupesMois = [];
  jours.forEach(j => {
    const dernier = groupesMois[groupesMois.length - 1];
    if (dernier && dernier.label === j.moisLabel) dernier.count++; else groupesMois.push({ label: j.moisLabel, count: 1 });
  });
  const todayKey = dateKey(new Date());
  const largeurCol = vueAnnee ? 14 : 18;

  // Binômes : chaque personne choisit son binôme dans une liste (plutôt
  // qu'un libellé à taper des deux côtés, source d'erreur) — les deux
  // membres reçoivent alors la même couleur pastel et sont regroupés côte
  // à côte dans le tableau. state.people.binomes est un simple aller
  // {nom: nomDuPartenaire}, mais un seul sens suffit à former le groupe :
  // pas besoin que les deux se soient mutuellement choisis pour un rendu
  // correct (setBinome, plus bas, garde quand même les deux sens à jour).
  const PASTELS = ["#FCE8D6", "#DCEEE4", "#E3E6FB", "#FBE3EC", "#FFF3C4", "#DDF0F5", "#EEE1F7", "#E9F0DA"];
  const binomes = state.people.binomes || {};
  const groupeDe = {};
  let groupIdx = 0;
  allPeople.forEach(p => {
    if (groupeDe[p] !== undefined) return;
    const q = binomes[p];
    if (q && allPeople.includes(q) && q !== p) {
      const gid = groupIdx++;
      groupeDe[p] = gid;
      groupeDe[q] = gid;
    }
  });
  const couleurBinome = (p) => groupeDe[p] === undefined ? null : PASTELS[groupeDe[p] % PASTELS.length];
  const personnes = [...ui.planningMultiPersonnes].sort((a, b) => {
    const ia = groupeDe[a] ?? Infinity, ib = groupeDe[b] ?? Infinity;
    if (ia !== ib) return ia - ib;
    return ui.planningMultiPersonnes.indexOf(a) - ui.planningMultiPersonnes.indexOf(b);
  });

  const interventionsParPersonneDate = {};
  state.interventions.forEach(i => {
    if (!personnes.includes(i.technicien)) return;
    if (i.supprimeLe) return;
    const cle = `${i.technicien}|${i.date}`;
    // Une tournée / passage programmé l'emporte sur une intervention simple (pour la couleur du site).
    if (!interventionsParPersonneDate[cle] || interventionsParPersonneDate[cle] === true) interventionsParPersonneDate[cle] = i.recurrenceId ? i : true;
  });
  const couleurSiteMulti = couleursSites(state.recurrences);

  container.innerHTML = `
    <div class="stack">
      <p class="hint">Vue combinée de plusieurs agendas ${vueSemaines ? "semaine par semaine" : vueAnnee ? "sur l'année scolaire complète" : "sur un même mois"} — pour voir en un coup d'œil qui est présent, absent ou déjà en intervention ce jour-là.</p>
      <div class="toolbar">
        ${ui.subtab === "vue-equipe" ? "" : `<button type="button" class="nav-btn" id="pm-retour">← Planning d'une personne</button>`}
        <label>Année scolaire
          <select id="pm-annee">${[year - 1, year, year + 1].map(y => `<option value="${y}" ${y === year ? "selected" : ""}>${y}-${y + 1}</option>`).join("")}</select>
        </label>
        <label>Période
          <select id="pm-mois">
            <option value="-2" ${ui.planningMultiMoisIdx === -2 ? "selected" : ""}>2 semaines</option>
            <option value="-3" ${ui.planningMultiMoisIdx === -3 ? "selected" : ""}>1 semaine</option>
            <option value="-1" ${ui.planningMultiMoisIdx === -1 ? "selected" : ""}>Année scolaire complète</option>
            ${PLANNING_MOIS_SCOLAIRE.map((m, i) => `<option value="${i}" ${i === ui.planningMultiMoisIdx ? "selected" : ""}>${m.label}</option>`).join("")}
          </select>
        </label>
      </div>
      <div class="stat-row" style="gap:6px">
        ${allPeople.map(p => `<label style="display:flex;align-items:center;gap:4px;font-size:11px;background:var(--panel);border:1px solid var(--border);border-radius:20px;padding:3px 10px;cursor:pointer">
          <input type="checkbox" data-multi-personne="${esc(p)}" ${personnes.includes(p) ? "checked" : ""} style="width:13px;height:13px">${esc(p)}
        </label>`).join("")}
      </div>
      <details class="names-editor" style="background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:11px 15px">
        <summary style="cursor:pointer;font-size:13px;font-weight:600;color:var(--text-dim)">🎨 Binômes</summary>
        <p style="font-size:11px;color:var(--text-dim);margin:10px 0">Choisis le binôme de chaque personne : les deux reçoivent la même couleur pastel et sont regroupées côte à côte dans le tableau ci-dessous. "— Aucun —" retire la personne de son binôme.</p>
        <div class="form-grid">
          ${allPeople.map(p => `<label style="display:flex;align-items:center;gap:6px">
            <span style="flex:1;display:flex;align-items:center;gap:6px">${couleurBinome(p) ? `<i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${couleurBinome(p)};border:1px solid var(--border)"></i>` : ""}${esc(p)}</span>
            <select data-binome="${esc(p)}" style="width:140px">
              <option value="">— Aucun —</option>
              ${allPeople.filter(q => q !== p).map(q => `<option value="${esc(q)}" ${binomes[p] === q ? "selected" : ""}>${esc(q)}</option>`).join("")}
            </select>
          </label>`).join("")}
        </div>
      </details>
      <div class="year-cal-legend">
        <span><i class="year-cal-legend-dot" style="background:var(--gold)"></i> Congé</span>
        <span><i class="year-cal-legend-dot" style="background:var(--teal)"></i> RTT</span>
        <span><i class="year-cal-legend-dot" style="background:var(--red)"></i> Arrêt de travail</span>
        <span><i class="year-cal-legend-dot" style="background:var(--violet-abs, #8b5cf6)"></i> Enfant malade</span>
        <span><i class="year-cal-legend-dot year-cal-legend-dot-outline"></i> Intervention</span>
        <span><i class="year-cal-legend-dot" style="background:var(--violet, #8F5FBF)"></i> Jour férié</span>
      </div>
      ${(() => { const l = [...couleurSiteMulti].filter(([n]) => (state.recurrences || []).some(r => !r.supprimeLe && personnes.includes(r.person) && siteCourt(r.site) === n));
        return l.length ? `<div class="year-cal-legend" style="gap:6px 10px"><b style="font-size:12px">📍 Tournées :</b>${l.map(([n, c]) => `<span style="display:inline-flex;align-items:center;gap:5px"><i style="display:inline-block;min-width:22px;padding:1px 4px;border-radius:4px;background:${c};color:#fff;font-size:9px;font-weight:800;font-style:normal;text-align:center">${esc(abregeSite(n))}</i>${esc(n)}</span>`).join("")}</div>` : ""; })()}
      <div class="table-wrap">
        <table style="font-size:11px">
          <thead>
            <tr><th style="position:sticky;left:0;background:var(--panel);z-index:2"></th>${groupesMois.map(g => `<th colspan="${g.count}" style="text-align:center;border-left:1px solid var(--border);white-space:nowrap">${g.label}</th>`).join("")}</tr>
            <tr><th style="position:sticky;left:0;background:var(--panel);z-index:2"></th>${jours.map(j => `<th style="text-align:center;padding:0 1px;font-weight:400;color:var(--text-dim);${j.premierDuMois ? "border-left:1px solid var(--border)" : j.premierDeSemaine ? "border-left:1px dashed var(--border)" : ""}">${j.lettreJour}</th>`).join("")}</tr>
            <tr><th style="position:sticky;left:0;background:var(--panel);z-index:2">Personne</th>${jours.map(j => `<th title="${j.ferie ? esc(j.ferie) : ""}" style="text-align:center;padding:0 1px;${j.ferie ? "color:var(--violet, #8F5FBF);font-weight:700" : (j.date.getDay() === 0 || j.date.getDay() === 6) ? "color:var(--text-dim)" : ""}${j.premierDuMois ? "border-left:1px solid var(--border)" : j.premierDeSemaine ? "border-left:1px dashed var(--border)" : ""}">${j.date.getDate()}</th>`).join("")}</tr>
          </thead>
          <tbody>
            ${personnes.length === 0 ? `<tr><td colspan="${jours.length + 1}" class="empty-row">Sélectionne au moins une personne ci-dessus.</td></tr>` : personnes.map(p => `
              <tr>
                <td style="font-weight:700;white-space:nowrap;position:sticky;left:0;z-index:1;background:${couleurBinome(p) || "var(--panel)"};${couleurBinome(p) ? "color:#1A1305" : ""}">${esc(p)}</td>
                ${jours.map(j => {
                  const d = j.date;
                  const k = dateKey(d);
                  const abs = absenceDuJour(p, k);
                  const interv = interventionsParPersonneDate[`${p}|${k}`];
                  const prog = interv && interv !== true && !abs ? interv : null;
                  const nomSite = prog ? siteCourt(prog.site) : "", coulSite = nomSite ? couleurSiteMulti.get(nomSite) : "";
                  const weekend = d.getDay() === 0 || d.getDay() === 6;
                  let bg = "transparent", titre = "Présent";
                  if (abs) { bg = abs.type === "mtt" ? COUL_MTT : abs.type === "arret" ? "var(--red)" : abs.type === "enfant" ? "var(--violet-abs, #8b5cf6)" : abs.type === "rtt" ? "var(--teal)" : "var(--gold)"; titre = abs.type === "mtt" ? LIB_MTT : abs.type === "arret" ? "Arrêt de travail" : abs.type === "enfant" ? "Enfant malade" : abs.type === "rtt" ? libelleRtt(p) : "Congé"; }
                  else if (j.ferie) { titre = j.ferie; }
                  else if (weekend) { titre = "Week-end"; }
                  if (coulSite) { bg = coulSite; titre = `📍 ${nomSite}${prog.type ? ` — ${prog.type}` : ""}`; }
                  const bordureCol = j.premierDuMois ? "border-left:1px solid var(--border)" : j.premierDeSemaine ? "border-left:1px dashed var(--border)" : "";
                  return `<td style="text-align:center;padding:2px 1px;${bordureCol}${j.ferie && !abs ? "background:rgba(143,95,191,.12)" : ""}${k === todayKey ? "outline:2px solid var(--gold);outline-offset:-2px;" : ""}">
                    <div title="${esc(titre)} — ${d.toLocaleDateString("fr-FR")}" style="width:${largeurCol}px;height:${largeurCol}px;margin:0 auto;border-radius:4px;background:${bg};${(weekend || j.ferie) && !abs && !coulSite ? "opacity:.4" : ""};position:relative;${coulSite ? "color:#fff;font-size:8px;font-weight:800;line-height:" + largeurCol + "px;letter-spacing:-.4px;overflow:hidden;white-space:nowrap" : ""}">
                      ${coulSite ? esc(abregeSite(nomSite)) : ""}${interv && !coulSite ? `<span style="position:absolute;bottom:-1px;right:-1px;width:5px;height:5px;border-radius:50%;background:var(--violet);box-shadow:0 0 0 1px rgba(0,0,0,.3)" title="Intervention"></span>` : ""}
                    </div>
                  </td>`;
                }).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById("pm-retour")?.addEventListener("click", () => { ui.planningVueMulti = false; renderAll(); });
  document.getElementById("pm-annee").addEventListener("change", (e) => { ui.planningIndivYear = Number(e.target.value); renderAll(); });
  document.getElementById("pm-mois").addEventListener("change", (e) => { ui.planningMultiMoisIdx = Number(e.target.value); renderAll(); });
  if (vueSemaines) monterVueSemaines(container, personnes, couleurBinome, ui.planningMultiMoisIdx === -3 ? 1 : 2);
  container.querySelectorAll("[data-multi-personne]").forEach(chk => chk.addEventListener("change", () => {
    const nom = chk.dataset.multiPersonne;
    if (chk.checked) { if (!ui.planningMultiPersonnes.includes(nom)) ui.planningMultiPersonnes.push(nom); }
    else { ui.planningMultiPersonnes = ui.planningMultiPersonnes.filter(p => p !== nom); }
    renderAll();
  }));
  container.querySelectorAll("[data-binome]").forEach(sel => sel.addEventListener("change", async () => {
    const nom = sel.dataset.binome;
    const choisi = sel.value || null;
    const binomesNext = { ...(state.people.binomes || {}) };
    // Détache l'ancien binôme de `nom` (des deux côtés) avant d'appliquer
    // le nouveau, pour ne jamais laisser un lien à sens unique périmé.
    const ancien = binomesNext[nom];
    if (ancien && binomesNext[ancien] === nom) delete binomesNext[ancien];
    delete binomesNext[nom];
    if (choisi) {
      // Si la personne choisie avait elle-même déjà un autre binôme,
      // on le détache aussi : un binôme est toujours une paire exclusive.
      const anciennePartenaireDeChoisi = binomesNext[choisi];
      if (anciennePartenaireDeChoisi && binomesNext[anciennePartenaireDeChoisi] === choisi) delete binomesNext[anciennePartenaireDeChoisi];
      binomesNext[nom] = choisi;
      binomesNext[choisi] = nom;
    }
    await savePeople({ ...state.people, binomes: binomesNext });
  }));
}

function renderPlanningIndividuel(container, perms) {
  const allPeople = [...new Set([...state.people.n1, ...state.people.n2])];
  if (ui.planningIndivYear === null) ui.planningIndivYear = anneeScolaireCourante();
  if (ui.planningVueMulti) return renderVueMultiPersonnes(container, allPeople);
  if (!ui.planningIndivPerson || !allPeople.includes(ui.planningIndivPerson)) {
    ui.planningIndivPerson = allPeople[0] || null;
  }
  const person = ui.planningIndivPerson;
  const year = ui.planningIndivYear; // année scolaire de départ (year → year+1)
  const todayKey = dateKey(new Date());
  const peutProgrammer = perms.canManageAbsences; // même niveau que la gestion des absences
  const vuePerso = ui.subtab === "mon-planning";

  const debutAnneeScolaire = `${year}-09-01`, finAnneeScolaire = `${year + 1}-08-31`;
  const interventionsParDate = {};
  state.interventions.filter(i => estIntervenant(i, person) && i.date >= debutAnneeScolaire && i.date <= finAnneeScolaire).forEach(i => {
    if (!interventionsParDate[i.date]) interventionsParDate[i.date] = [];
    interventionsParDate[i.date].push(i);
  });

  // Code couleur par site pour les passages programmés (tournées, entretiens).
  const couleurSite = new Map([...couleursSites(state.recurrences)].filter(([n]) => (state.recurrences || []).some(r => r.person === person && !r.supprimeLe && siteCourt(r.site) === n)));
  const moisHTML = PLANNING_MOIS_SCOLAIRE.map(({ label, mois: mIdx, decalage }) => {
    const anneeReelle = year + decalage;
    const jours = monthGrid(anneeReelle, mIdx);
    const cells = jours.map(d => {
      const k = dateKey(d);
      const horsMois = d.getMonth() !== mIdx || d.getFullYear() !== anneeReelle;
      const weekend = d.getDay() === 0 || d.getDay() === 6;
      const abs = person ? absenceDuJour(person, k) : null;
      const interventionsJour = person ? (interventionsParDate[k] || []) : [];
      const infoInterv = interventionsJour.length > 0 ? { recurrente: interventionsJour.some(i => i.recurrenceId) } : null;
      const cliquable = person && peutProgrammer && !horsMois && !abs;
      const classes = ["year-cal-day"];
      if (horsMois) classes.push("hors-mois");
      else if (weekend) classes.push("weekend");
      if (abs) classes.push(abs.type === "mtt" ? "mtt" : abs.type === "arret" ? "arret" : abs.type === "enfant" ? "enfant" : abs.type === "rtt" ? "rtt" : "conge");
      if (k === todayKey) classes.push("today");
      if (cliquable) classes.push("clickable");
      const titre = abs ? (abs.type === "mtt" ? LIB_MTT : abs.type === "arret" ? "Arrêt de travail" : abs.type === "enfant" ? "Enfant malade" : abs.type === "rtt" ? libelleRtt(person) : "Congé") : (cliquable ? (infoInterv ? "Cliquer pour voir/modifier l'intervention" : "Cliquer pour ajouter une intervention ponctuelle") : "");
      const dotTitre = infoInterv ? (infoInterv.recurrente ? "Intervention programmée (récurrence)" : "Intervention") : "";
      const prog = !abs && !horsMois ? interventionsJour.find(i => i.recurrenceId && couleurSite.has(siteCourt(i.site))) : null;
      const coul = prog ? couleurSite.get(siteCourt(prog.site)) : "";
      const titreJour = prog ? `${siteCourt(prog.site)}${prog.type ? ` — ${prog.type}` : ""}${titre ? ` · ${titre}` : ""}` : titre;
      return `<div class="${classes.join(" ")}" title="${esc(titreJour)}" ${cliquable ? `data-date="${k}"` : ""} style="${cliquable ? "cursor:pointer;" : ""}${coul ? `background:${coul};color:#fff;font-weight:700;` : ""}">${d.getDate()}${infoInterv ? `<span class="year-cal-dot${infoInterv.recurrente ? " year-cal-dot-recur" : ""}" title="${esc(dotTitre)}"></span>` : ""}</div>`;
    }).join("");
    return `
      <div class="year-cal-month">
        <p class="year-cal-month-title">${label}</p>
        <div class="year-cal-grid year-cal-dow">${["L", "M", "M", "J", "V", "S", "D"].map(j => `<div>${j}</div>`).join("")}</div>
        <div class="year-cal-grid">${cells}</div>
      </div>`;
  }).join("");

  container.innerHTML = `
    <div class="stack">
      ${vuePerso ? `<h3 style="margin:0;font-size:16px;color:var(--gold)">🗓️ Planning de ${esc(person)}</h3>${prochainesInterventionsHTML(person)}` : `<p class="hint">Planning sur une année scolaire (septembre → août), comme l'astreinte : congés, ${libelleRtt(person || "")}, arrêts de travail et jours d'intervention — y compris pour un agent qui n'est pas dans le roulement d'astreinte (ex. l'agent des espaces verts). Les congés/RTT importés depuis un fichier PRTT apparaissent automatiquement ici.</p>`}
      <div class="toolbar">
        ${vuePerso ? "" : `<label>Personne
          <select id="pi-personne">${allPeople.length === 0 ? `<option value="">Aucune personne configurée</option>` : allPeople.map(p => `<option value="${esc(p)}" ${p === person ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>
        </label>`}
        <label>Année scolaire
          <select id="pi-annee">${[year - 1, year, year + 1].map(y => `<option value="${y}" ${y === year ? "selected" : ""}>${y}-${y + 1}</option>`).join("")}</select>
        </label>
        ${vuePerso ? "" : `<button type="button" class="nav-btn" id="pi-vue-multi" style="align-self:flex-end">👥 Voir plusieurs agendas</button>`}
      </div>
      <div class="year-cal-legend">
        <span><i class="year-cal-legend-dot" style="background:var(--gold)"></i> Congé</span>
        <span><i class="year-cal-legend-dot" style="background:var(--teal)"></i> ${esc(libelleRtt(person || ""))}</span>
        <span><i class="year-cal-legend-dot" style="background:var(--red)"></i> Arrêt de travail</span>
        <span><i class="year-cal-legend-dot" style="background:var(--violet-abs, #8b5cf6)"></i> Enfant malade</span>
        <span><i class="year-cal-legend-dot year-cal-legend-dot-outline"></i> Intervention ponctuelle</span>
        <span><i class="year-cal-legend-dot year-cal-legend-dot-outline year-cal-legend-dot-recur"></i> Intervention programmée (récurrence)</span>
      </div>
      ${couleurSite.size ? `<div class="year-cal-legend" style="margin-top:4px"><b style="font-size:12px">📍 Où ${esc(person)} va :</b>${[...couleurSite].map(([n, c]) => {
        const jours = [...new Set((state.recurrences || []).filter(r => r.person === person && !r.supprimeLe && siteCourt(r.site) === n).map(r => (JOURS_SEMAINE[r.jourSemaine] || "").slice(0, 3).toLowerCase() + (Number(r.frequenceSemaines) > 1 ? ` (1 sem./${r.frequenceSemaines})` : "")))].join(", ");
        return `<span><i class="year-cal-legend-dot" style="background:${c}"></i> ${esc(n)}${jours ? ` <small style="opacity:.7">${esc(jours)}</small>` : ""}</span>`; }).join("")}</div>` : ""}
      ${!person ? `<p class="hint">Ajoute une personne (N1 ou N2) dans les Coordonnées pour afficher un planning.</p>` : ""}
      ${person && peutProgrammer ? renderRecurrencesPanel(person) : ""}
      ${person ? renderJourDetail(person, ui.planningQuickDate ? (interventionsParDate[ui.planningQuickDate] || []) : []) : ""}
      ${person ? `<div class="year-cal">${moisHTML}</div>` : ""}
    </div>
  `;

  document.getElementById("pi-personne")?.addEventListener("change", (e) => { ui.planningIndivPerson = e.target.value; ui.planningQuickDate = null; ui.planningQuickEditingId = null; ui.recurEditingId = null; renderAll(); });
  document.getElementById("pi-annee")?.addEventListener("change", (e) => { ui.planningIndivYear = Number(e.target.value); renderAll(); });
  document.getElementById("pi-vue-multi")?.addEventListener("click", () => { ui.planningVueMulti = true; renderAll(); });

  if (person && peutProgrammer) {
    document.getElementById("rf-details")?.addEventListener("toggle", (e) => { ui.recurDetailsOpen[person] = e.target.open; });
    attacherSiteSelectorListeners("rf", ui.recurForm);
    document.getElementById("rf-freq")?.addEventListener("change", (e) => { ui.recurForm.frequenceSemaines = Number(e.target.value); });
    document.getElementById("rf-jour")?.addEventListener("change", (e) => { ui.recurForm.jourSemaine = Number(e.target.value); });
    document.getElementById("rf-type")?.addEventListener("input", (e) => { ui.recurForm.type = e.target.value; });
    document.getElementById("rf-heure-debut")?.addEventListener("input", (e) => { ui.recurForm.heureDebut = e.target.value; });
    document.getElementById("rf-heure-fin")?.addEventListener("input", (e) => { ui.recurForm.heureFin = e.target.value; });
    document.getElementById("rf-date-debut")?.addEventListener("change", (e) => { ui.recurForm.dateDebut = e.target.value; });
    document.getElementById("rf-date-fin")?.addEventListener("change", (e) => { ui.recurForm.dateFin = e.target.value; });
    document.getElementById("rf-desc")?.addEventListener("input", (e) => { ui.recurForm.description = e.target.value; });
    document.getElementById("rf-valider")?.addEventListener("click", async () => {
      const statusEl = document.getElementById("rf-status");
      const f = ui.recurForm;
      if (!f.association || !f.site) { statusEl.innerHTML = `<span style="color:var(--red)">Choisis une association et un site.</span>`; return; }
      if (!f.type) { statusEl.innerHTML = `<span style="color:var(--red)">Indique un type d'intervention.</span>`; return; }
      if (!f.dateDebut) { statusEl.innerHTML = `<span style="color:var(--red)">Indique une date de début.</span>`; return; }
      statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Enregistrement…</span>`;
      const payload = {
        person, association: f.association, groupe: f.groupe || "", site: f.site, type: f.type,
        heureDebut: f.heureDebut || "", heureFin: f.heureFin || "", description: f.description || "",
        frequenceSemaines: Number(f.frequenceSemaines) || 1, jourSemaine: Number(f.jourSemaine) || 0,
        dateDebut: f.dateDebut, dateFin: f.dateFin || "",
      };
      try {
        if (ui.recurEditingId) {
          await updateRecurrence(ui.recurEditingId, payload);
          ui.recurEditingId = null;
        } else {
          await addRecurrence({ ...payload, createdBy: mountedUser.uid, createdByName: mountedUser.nom || mountedUser.email });
        }
        ui.recurForm = { association: "", groupe: "", site: "", type: "Espaces verts", heureDebut: "", heureFin: "", description: "", frequenceSemaines: 2, jourSemaine: 1, dateDebut: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), dateFin: "" };
        renderAll();
      } catch (e) {
        statusEl.innerHTML = `<span style="color:var(--red)">❌ Échec : ${esc(e.message || String(e))}</span>`;
      }
    });
    document.getElementById("rf-annuler")?.addEventListener("click", () => { ui.recurEditingId = null; renderAll(); });
    container.querySelectorAll("[data-recur-edit]").forEach(btn => btn.addEventListener("click", () => {
      const rec = state.recurrences.find(r => r.id === btn.dataset.recurEdit); if (!rec) return;
      ui.recurEditingId = rec.id;
      ui.recurDetailsOpen[person] = true;
      ui.recurForm = {
        association: rec.association || "", groupe: rec.groupe || "", site: rec.site || "", type: rec.type || "Espaces verts",
        heureDebut: rec.heureDebut || "", heureFin: rec.heureFin || "", description: rec.description || "",
        frequenceSemaines: rec.frequenceSemaines || 1, jourSemaine: rec.jourSemaine || 0,
        dateDebut: rec.dateDebut || new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), dateFin: rec.dateFin || "",
      };
      renderAll();
    }));
    container.querySelectorAll("[data-recur-del]").forEach(btn => btn.addEventListener("click", async () => {
      if (!(await window.confirmDialog("Supprimer cette récurrence ? Les interventions déjà générées ne sont pas supprimées.", { danger: true, texteValider: "Supprimer" }))) return;
      await deleteRecurrence(btn.dataset.recurDel);
    }));
    document.getElementById("rf-tournees")?.addEventListener("click", async (e) => {
      const person = ui.planningIndivPerson || document.getElementById("pi-personne")?.value || "";
      const t = tourneesPrevues(person); if (!t || t.some(x => !x.site)) return;
      const b = e.currentTarget; b.disabled = true; b.textContent = "⏳ Création…";
      let n = 0;
      try {
        for (const x of t) {
          const rec = { person, association: x.association, groupe: x.groupe, site: x.site, type: "Tournée", heureDebut: "08:00", heureFin: "16:30",
            description: "Tournée hebdomadaire sur site", frequenceSemaines: x.freq, jourSemaine: x.jour, dateDebut: x.debut, dateFin: "" };
          const ref = await addRecurrence({ ...rec, createdBy: mountedUser.uid, createdByName: mountedUser.nom || mountedUser.email });
          n += await genererInterventionsRecurrence({ ...rec, id: ref?.id || ref }, mountedUser);
        }
        window.toast(`Tournées créées : ${t.length} sites, ${n} journées planifiées (congés exclus).`);
      } catch (err) { console.error(err); window.toast("Échec de la création des tournées : " + (err.message || err)); b.disabled = false; b.textContent = "➕ Créer ces tournées dans son planning"; }
    });
    container.querySelectorAll("[data-recur-generer]").forEach(btn => btn.addEventListener("click", async () => {
      const rec = state.recurrences.find(r => r.id === btn.dataset.recurGenerer); if (!rec) return;
      btn.disabled = true; const texteInitial = btn.textContent; btn.textContent = "⏳…";
      try {
        const n = await genererInterventionsRecurrence(rec, mountedUser);
        window.toast(n > 0 ? `${n} intervention${n > 1 ? "s" : ""} générée${n > 1 ? "s" : ""}.` : "Déjà à jour, rien à générer sur les 4 prochains mois.");
      } catch (e) {
        window.toast("Échec de la génération : " + (e.message || e));
      }
      btn.disabled = false; btn.textContent = texteInitial;
    }));
  }

  if (person && peutProgrammer) {
    container.querySelectorAll(".year-cal-day[data-date]").forEach(cell => {
      cell.addEventListener("click", () => {
        const k = cell.dataset.date;
        ui.planningQuickDate = ui.planningQuickDate === k ? null : k;
        ui.planningQuickEditingId = null;
        ui.planningQuickForm = { association: "", groupe: "", site: "", type: "Espaces verts", heureDebut: "", heureFin: "", description: "" };
        renderAll();
      });
    });
  }

  if (ui.planningQuickDate && peutProgrammer) {
    attacherSiteSelectorListeners("qf", ui.planningQuickForm);
    document.getElementById("qf-type")?.addEventListener("input", (e) => { ui.planningQuickForm.type = e.target.value; });
    document.getElementById("qf-heure-debut")?.addEventListener("input", (e) => { ui.planningQuickForm.heureDebut = e.target.value; });
    document.getElementById("qf-heure-fin")?.addEventListener("input", (e) => { ui.planningQuickForm.heureFin = e.target.value; });
    document.getElementById("qf-desc")?.addEventListener("input", (e) => { ui.planningQuickForm.description = e.target.value; });
    document.getElementById("qf-annuler")?.addEventListener("click", () => { ui.planningQuickDate = null; ui.planningQuickEditingId = null; renderAll(); });
    container.querySelectorAll("[data-jour-edit-interv]").forEach(btn => btn.addEventListener("click", () => {
      const i = state.interventions.find(x => x.id === btn.dataset.jourEditInterv); if (!i) return;
      ui.planningQuickEditingId = i.id;
      ui.planningQuickForm = {
        association: i.association || "", groupe: i.groupe || "", site: i.site || "", type: i.type || "Espaces verts",
        heureDebut: i.heureDebut || "", heureFin: i.heureFin || "", description: i.description || "",
      };
      renderAll();
    }));
    container.querySelectorAll("[data-jour-del-interv]").forEach(btn => btn.addEventListener("click", async () => {
      const id = btn.dataset.jourDelInterv;
      const interv = state.interventions.find(i => i.id === id);
      const libelle = interv ? `l'intervention du ${new Date(interv.date).toLocaleDateString("fr-FR")} chez ${interv.site}` : "cette intervention";
      if (!(await window.confirmDialog(`Mettre ${libelle} à la corbeille ? Récupérable pendant 60 jours dans Administration > Corbeille.`, { danger: true, texteValider: "Mettre à la corbeille" }))) return;
      if (ui.planningQuickEditingId === id) ui.planningQuickEditingId = null;
      state.interventions = state.interventions.filter(i => i.id !== id);
      renderAll();
      await envoyerInterventionCorbeille(id);
    }));
    document.getElementById("qf-valider")?.addEventListener("click", async () => {
      const statusEl = document.getElementById("qf-status");
      const f = ui.planningQuickForm;
      if (!f.association || !f.site) { statusEl.innerHTML = `<span style="color:var(--red)">Choisis une association et un site.</span>`; return; }
      if (!f.type) { statusEl.innerHTML = `<span style="color:var(--red)">Indique un type d'intervention.</span>`; return; }
      statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Enregistrement…</span>`;
      const duree = dureeHeures(f.heureDebut, f.heureFin);
      try {
        if (ui.planningQuickEditingId) {
          await updateIntervention(ui.planningQuickEditingId, {
            association: f.association, groupe: f.groupe || "", site: f.site, type: f.type,
            heures: duree !== null ? duree : 0, description: f.description || "",
            heureDebut: f.heureDebut || "", heureFin: f.heureFin || "",
            heuresNuit: heuresDeNuit(f.heureDebut, f.heureFin), primeDimanche: estDimanche(ui.planningQuickDate) ? PRIME_DIMANCHE : 0,
          });
          ui.planningQuickEditingId = null;
        } else {
          await addIntervention({
            date: ui.planningQuickDate, technicien: person, association: f.association, groupe: f.groupe || "", site: f.site,
            type: f.type, heures: duree !== null ? duree : 0, description: f.description || "",
            heureDebut: f.heureDebut || "", heureFin: f.heureFin || "",
            heuresNuit: heuresDeNuit(f.heureDebut, f.heureFin), primeDimanche: estDimanche(ui.planningQuickDate) ? PRIME_DIMANCHE : 0,
            photos: [], appelN1: false, n1Contacte: "", motifAppelN1: "", decisionN1: "",
            origine: "planning", // travail programmé depuis le planning individuel, pas une intervention d'astreinte
            createdBy: mountedUser.uid, createdByName: mountedUser.nom || mountedUser.email,
          });
        }
        ui.planningQuickDate = null;
        renderAll();
        window.toast?.("✓ Intervention enregistrée");
      } catch (e) {
        console.error("Intervention planning:", e);
        // Quota / réseau : ajout gardé sur l'appareil, envoyé automatiquement plus tard.
        if (estErreurTemporaire(e) && !ui.planningQuickEditingId) {
          mettreEnAttente({ type: "add", payload: {
            date: ui.planningQuickDate, technicien: person, association: f.association, groupe: f.groupe || "", site: f.site,
            type: f.type, heures: duree !== null ? duree : 0, description: f.description || "",
            heureDebut: f.heureDebut || "", heureFin: f.heureFin || "",
            heuresNuit: heuresDeNuit(f.heureDebut, f.heureFin), primeDimanche: estDimanche(ui.planningQuickDate) ? PRIME_DIMANCHE : 0,
            photos: [], appelN1: false, n1Contacte: "", motifAppelN1: "", decisionN1: "", origine: "planning",
            createdBy: mountedUser.uid, createdByName: mountedUser.nom || mountedUser.email,
          } });
          ui.planningQuickDate = null; renderAll();
          window.toast?.("💾 Intervention gardée sur cet appareil : elle sera envoyée automatiquement dès que possible.");
          return;
        }
        const msg = e.code === "permission-denied" ? "enregistrement refusé par les règles Firestore (droits du compte connecté)" : (e.message || String(e));
        statusEl.innerHTML = `<span style="color:var(--red)">❌ Échec : ${esc(msg)}</span>`;
        alert("L'intervention n'a PAS été enregistrée : " + msg);
      }
    });
  }
}

function renderCalendar(container, perms) {
  // Une personne peut figurer dans les listes N1/N2 (note de frais,
  // interventions, planning individuel...) sans jamais être tirée au
  // sort dans le roulement d'astreinte (ex. un agent non-astreinte,
  // décoché dans "Noms des personnes") : le calcul du roulement se base
  // sur une version filtrée des listes, jamais sur state.people brut.
  const astreinteActive = state.people.astreinteActive || {};
  const peopleAstreinte = {
    ...state.people,
    n1: state.people.n1.filter(nom => astreinteActive[nom] !== false),
    n2: state.people.n2.filter(nom => astreinteActive[nom] !== false),
  };

  const { titN1, titN2, chargeGlobale } = computeWeeklyTitulaires(peopleAstreinte, state.absences);
  const today = new Date();
  const todayInRange = today >= addDays(YEAR_START, -7) && today <= addDays(YEAR_END, 7);
  const refDate = todayInRange ? today : YEAR_START;
  const n1Today = resolveDayN1(refDate, peopleAstreinte, state.absences, titN1);
  const n2Today = resolveDayN2(refDate, peopleAstreinte, state.absences, titN2);
  const holidayToday = HOLIDAYS.get(dateKey(refDate));
  const next = todayInRange ? nextHandover(refDate, peopleAstreinte, state.absences, titN1, resolveDayN1, 3) : null;
  const confirmedRecord = next ? state.transferts.find(t => t.id === dateKey(next.date)) : null;

  let alertDays = [];
  for (let d = new Date(YEAR_START); d <= YEAR_END; d = addDays(d, 1)) {
    const a = resolveDayN1(d, peopleAstreinte, state.absences, titN1), b = resolveDayN2(d, peopleAstreinte, state.absences, titN2);
    if (a.assigned === "A DÉFINIR" || b.assigned === "A DÉFINIR") alertDays.push(new Date(d));
  }

  const compteurs = {};
  [...peopleAstreinte.n1, ...peopleAstreinte.n2].forEach(p => compteurs[p] = { n1: 0, n2: 0, score: 0 });
  for (let d = new Date(YEAR_START); d <= YEAR_END; d = addDays(d, 1)) {
    const a = resolveDayN1(d, peopleAstreinte, state.absences, titN1), b = resolveDayN2(d, peopleAstreinte, state.absences, titN2);
    if (compteurs[a.assigned]) compteurs[a.assigned].n1++;
    if (compteurs[b.assigned]) compteurs[b.assigned].n2++;
  }
  // "charge" = charge globale équilibrée (N1 + N2, sans double-compter une
  // semaine cumulée par la même personne) — voir computeWeeklyTitulaires.
  Object.entries(chargeGlobale).forEach(([p, s]) => { if (compteurs[p]) compteurs[p].score = s; });

  const monthLabel = new Date(ui.calYear, ui.calMonth, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const days = monthGrid(ui.calYear, ui.calMonth);
  const dow = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
  const selected = ui.selectedDate ? new Date(ui.selectedDate) : refDate;
  const selN1 = resolveDayN1(selected, peopleAstreinte, state.absences, titN1);
  const selN2 = resolveDayN2(selected, peopleAstreinte, state.absences, titN2);
  const selHoliday = HOLIDAYS.get(dateKey(selected));

  container.innerHTML = `
    <div class="stack">
      ${transfertBannerHTML(next, confirmedRecord)}
      <div class="hero">
        <div class="hero-label">${todayInRange ? "Astreinte du jour" : "Aperçu — année scolaire"}</div>
        <div class="hero-blocks">
          <div class="hero-block n1">
            <div class="avatar" style="background:${colorForPerson(n1Today.assigned, state.people)}"></div>
            <div><div class="hero-block-label">Niveau 1 · réception</div><div class="hero-block-value">${esc(n1Today.assigned)}</div></div>
          </div>
          <div class="hero-block n2">
            <div class="avatar" style="background:${colorForPerson(n2Today.assigned, state.people)}"></div>
            <div><div class="hero-block-label">Niveau 2 · intervention</div><div class="hero-block-value">${esc(n2Today.assigned)}</div></div>
          </div>
        </div>
        ${holidayToday ? `<div style="margin-top:10px;color:var(--violet);font-size:12px">☀️ ${esc(holidayToday)}</div>` : ""}
      </div>

      ${alertDays.length ? `<div class="alert-banner">⚠️ ${alertDays.length} jour${alertDays.length > 1 ? "s" : ""} à réaffecter manuellement sur l'année.</div>` : ""}

      <div class="stat-row">
        ${Object.entries(compteurs).map(([name, c]) => `<div class="stat-chip" title="Total pondéré : compte les jours de weekend 1,5x et les jours fériés 2x, pour répartir équitablement les astreintes plus difficiles (pas un simple compteur de jours)">${esc(name)} — N1 <b>${c.n1}</b>j · N2 <b>${c.n2}</b>j · total pondéré <b>${c.score.toFixed(1)} j</b></div>`).join("")}
      </div>
      <p style="font-size:11px;color:var(--text-dim);margin:-6px 0 0">ℹ️ N1/N2 = nombre réel de jours d'astreinte assurés. Le "total pondéré" sert à équilibrer le roulement : un jour de weekend compte pour 1,5 jour et un jour férié pour 2 jours (plus contraignants), donc deux personnes avec le même nombre de jours N1+N2 peuvent avoir un total pondéré différent selon qu'elles sont tombées sur plus ou moins de weekends/fériés.</p>

      ${perms.canEditNames ? `<p class="hint" style="margin:0">⚙️ Roulement N1 / N2, dates de début et heure de prise de poste : roue ⚙️ en haut à droite de la tuile.</p>` : ""}

      <div class="cal-card">
        <div class="cal-nav">
          <div class="cal-month-label">${monthLabel}</div>
          <div class="cal-nav-btns">
            <button class="nav-btn" id="cal-prev">‹</button>
            <button class="nav-btn" id="cal-today">Aujourd'hui</button>
            <button class="nav-btn" id="cal-next">›</button>
          </div>
        </div>
        <div class="cal-grid">
          ${dow.map(d => `<div class="cal-dow">${d}</div>`).join("")}
          ${days.map(d => {
            const inMonth = d.getMonth() === ui.calMonth;
            const isToday = sameDay(d, new Date());
            const isSel = sameDay(d, selected);
            const inRange = d >= addDays(YEAR_START, -7) && d <= addDays(YEAR_END, 7);
            const a = inRange ? resolveDayN1(d, peopleAstreinte, state.absences, titN1) : null;
            const b = inRange ? resolveDayN2(d, peopleAstreinte, state.absences, titN2) : null;
            const hol = HOLIDAYS.get(dateKey(d));
            const isAlert = a && b && (a.assigned === "A DÉFINIR" || b.assigned === "A DÉFINIR");
            return `<div class="cal-day ${inMonth ? '' : 'outside'} ${isToday && !isAlert ? 'today' : ''} ${isAlert ? 'alert-day' : ''} ${isSel ? 'selected' : ''}" data-date="${dateKey(d)}">
              ${hol ? '<span class="cal-holiday-dot"></span>' : ''}
              <span class="cal-daynum">${d.getDate()}</span>
              ${a ? `<div class="cal-chips">
                <span class="cal-chip ${a.assigned === 'A DÉFINIR' ? 'def' : ''}" style="${a.assigned !== 'A DÉFINIR' ? `--chip-color:${colorForPerson(a.assigned, state.people)}` : ''}">${a.assigned === 'A DÉFINIR' ? 'N1 à définir' : esc(a.assigned)}</span>
                <span class="cal-chip ${b.assigned === 'A DÉFINIR' ? 'def' : ''}" style="${b.assigned !== 'A DÉFINIR' ? `--chip-color:${colorForPerson(b.assigned, state.people)}` : ''}">${b.assigned === 'A DÉFINIR' ? 'N2 à définir' : esc(b.assigned)}</span>
              </div>` : ""}
            </div>`;
          }).join("")}
        </div>
      </div>

      <div class="day-detail">
        <div class="day-detail-title">${fmtLong(selected)}</div>
        <div class="day-detail-row"><div class="avatar" style="background:${colorForPerson(selN1.assigned, state.people)}"></div> Niveau 1 : <b>${esc(selN1.assigned)}</b>${selN1.manuel ? ` <span class="tag" style="font-size:9px">✋ forcé manuellement</span>` : ""}</div>
        <div class="day-detail-row"><div class="avatar" style="background:${colorForPerson(selN2.assigned, state.people)}"></div> Niveau 2 : <b>${esc(selN2.assigned)}</b>${selN2.manuel ? ` <span class="tag" style="font-size:9px">✋ forcé manuellement</span>` : ""}</div>
        ${selHoliday ? `<div style="color:var(--violet);font-size:12px;margin-top:6px">☀️ ${esc(selHoliday)}</div>` : ""}
        ${perms.isEditor ? `
        <div class="form-grid" style="margin-top:12px">
          <label>Forcer le niveau 1 ce jour<select id="ov-n1"><option value="">— Automatique —</option>${peopleAstreinte.n1.map(p => `<option value="${esc(p)}" ${selN1.manuel && selN1.assigned === p ? "selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
          <label>Forcer le niveau 2 ce jour<select id="ov-n2"><option value="">— Automatique —</option>${(() => {
            // Niveau 2 : les techniciens, mais aussi un cadre N1 (Lionel, Valentin…) qui assure exceptionnellement le déplacement.
            const opt = (p) => `<option value="${esc(p)}" ${selN2.manuel && selN2.assigned === p ? "selected" : ""}>${esc(p)}</option>`;
            const cadres = peopleAstreinte.n1.filter(p => !peopleAstreinte.n2.includes(p));
            return `<optgroup label="Techniciens (N2)">${peopleAstreinte.n2.map(opt).join("")}</optgroup>${cadres.length ? `<optgroup label="Cadres (N1)">${cadres.map(opt).join("")}</optgroup>` : ""}`; })()}</select></label>
        </div>
        <p class="hint" style="margin-top:6px">Utile pour un jour "à définir" (personne dispo automatiquement) ou n'importe quel remplacement ponctuel. Remets sur "— Automatique —" pour revenir au roulement normal. Le reste du roulement (les autres jours) n'est pas affecté.</p>
        ` : ""}
      </div>
    </div>
  `;

  if (perms.canEditNames) {
    /* éditeur des noms : dans la ⚙️ de la tuile */
  }
  document.getElementById("cal-prev").addEventListener("click", () => { ui.calMonth--; if (ui.calMonth < 0) { ui.calMonth = 11; ui.calYear--; } renderAll(); });
  document.getElementById("cal-next").addEventListener("click", () => { ui.calMonth++; if (ui.calMonth > 11) { ui.calMonth = 0; ui.calYear++; } renderAll(); });
  document.getElementById("cal-today").addEventListener("click", () => {
    const t = todayInRange ? today : YEAR_START;
    ui.calYear = t.getFullYear(); ui.calMonth = t.getMonth(); ui.selectedDate = dateKey(t); renderAll();
  });
  container.querySelectorAll(".cal-day[data-date]").forEach(cell => {
    cell.addEventListener("click", () => { ui.selectedDate = cell.dataset.date; renderAll(); });
  });

  if (perms.isEditor) {
    const appliquerOverride = async (niveau, valeur) => {
      const dk = dateKey(selected);
      const astreinteOverrides = { ...(state.people.astreinteOverrides || {}) };
      const cur = { ...(astreinteOverrides[dk] || {}) };
      if (valeur) cur[niveau] = valeur; else delete cur[niveau];
      if (Object.keys(cur).length > 0) astreinteOverrides[dk] = cur; else delete astreinteOverrides[dk];
      await savePeople({ ...state.people, astreinteOverrides });
    };
    document.getElementById("ov-n1")?.addEventListener("change", (e) => appliquerOverride("n1", e.target.value));
    document.getElementById("ov-n2")?.addEventListener("change", (e) => appliquerOverride("n2", e.target.value));
  }

  if (clearCountdown) { clearCountdown(); clearCountdown = null; }
  clearCountdown = attachTransfertListeners(container, next, mountedUser, () => renderAll());
}

// =================================================================
// Absences
// =================================================================
function moisDeLAnneeAstreinte() {
  const mois = [];
  let cur = new Date(YEAR_START.getFullYear(), YEAR_START.getMonth(), 1);
  while (cur <= YEAR_END) {
    mois.push({ cle: `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}`, label: cur.toLocaleDateString("fr-FR", { month: "short", year: "2-digit" }), debut: new Date(cur), fin: new Date(cur.getFullYear(), cur.getMonth() + 1, 0) });
    cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
  }
  return mois;
}

// Vue d'ensemble : une ligne par personne, une colonne par mois de
// l'année d'astreinte, jours d'absence de chaque type ce mois-là — pour
// voir en un coup d'œil qui est absent quand, sans dérouler tout le
// tableau détaillé en dessous.
// Planning des absences façon Eurécia : une ligne par personne, une colonne par jour (6 semaines),
// pour comparer d'un coup d'œil avec Eurécia et repérer les erreurs de saisie.
const TYPES_ABS_PLAN = {
  conge: { l: "Congé", c: "#f4e27a", t: "#7a5d00", i: "☀️" },
  rtt: { l: "RTT", c: "#99e2d6", t: "#0f5c52", i: "R" },
  arret: { l: "Arrêt", c: "#f8a5a5", t: "#8a1c1c", i: "A" },
  enfant: { l: "Enfant malade", c: "#cbb6fb", t: "#4c1d95", i: "E" },
  mtt: { l: "Mi-temps thérap.", c: "#fdc58f", t: "#7c2d12", i: "½" },
};
function renderPlanningAbsences(allPeople, perms) {
  const auj = new Date(); auj.setHours(12, 0, 0, 0);
  if (!ui.absPlanMois) ui.absPlanMois = dateKey(new Date(auj.getFullYear(), auj.getMonth(), 1));
  const debut = new Date(ui.absPlanMois + "T12:00");
  const jours = Array.from({ length: 42 }, (_, k) => addDays(debut, k));
  const k0 = dateKey(jours[0]), k1 = dateKey(jours[jours.length - 1]), kAuj = dateKey(auj);
  // Ordre de l'équipe (N1 puis N2), binômes côte à côte et encadrés ; les autres personnes ensuite.
  const binomes = state.people.binomes || {};
  const PASTELS_B = ["#FCE8D6", "#DCEEE4", "#E3E6FB", "#FBE3EC", "#FFF3C4", "#DDF0F5", "#EEE1F7", "#E9F0DA"];
  const groupes = []; const vu = new Set();
  allPeople.forEach(p => {
    if (vu.has(p)) return; vu.add(p);
    const q = binomes[p];
    if (q && q !== p && allPeople.includes(q) && !vu.has(q)) { vu.add(q); groupes.push([p, q]); } else groupes.push([p]);
  });
  const autres = [...new Set(state.absences.filter(a => a.end >= k0 && a.start <= k1).map(a => a.person).filter(Boolean))].filter(p => !vu.has(p)).sort((a, b) => a.localeCompare(b, "fr"));
  autres.forEach(p => groupes.push([p]));
  const absentCeJour = (p, d) => { const k = dateKey(d); return state.absences.some(x => x.person === p && x.start <= k && x.end >= k && compteCeJour(x, d)); };
  // Jours où les deux membres d'un binôme sont absents en même temps (interdit) : signalés.
  const conflits = [];
  groupes.filter(g => g.length === 2).forEach(([a, b]) => {
    const j = jours.filter(d => d.getDay() !== 0 && !HOLIDAYS.get?.(dateKey(d)) && absentCeJour(a, d) && absentCeJour(b, d));
    if (j.length) conflits.push({ a, b, jours: j.map(dateKey) });
  });
  const enConflit = (p, k) => conflits.some(c => (c.a === p || c.b === p) && c.jours.includes(k));
  const semIso = (d) => { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + 3 - ((d.getDay() + 6) % 7))); const j1 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4)); return 1 + Math.round(((t - j1) / 864e5 - 3 + ((j1.getUTCDay() + 6) % 7)) / 7); };
  const semaines = []; jours.forEach(d => { const s = semIso(d), g = semaines[semaines.length - 1]; if (g && g.s === s) g.n++; else semaines.push({ s, n: 1, d }); });
  const LETTRES = ["D", "L", "M", "M", "J", "V", "S"];
  const nomMois = debut.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const cellule = (p, d) => {
    // Samedi : jour ouvrable non travaillé, mais posable en congé (la convention impose 6 samedis de congé) :
    // une absence qui le couvre s'affiche. Dimanche et jours fériés restent masqués.
    const k = dateKey(d), we = d.getDay() === 0, samedi = d.getDay() === 6, ferie = HOLIDAYS.get?.(k);
    const a = state.absences.find(x => x.person === p && x.start <= k && x.end >= k && compteCeJour(x, d));
    const cls = ["pa-j", we || samedi ? "we" : "", ferie ? "ferie" : "", k === kAuj ? "auj" : ""].filter(Boolean).join(" ");
    // Case libre : cliquer (ou glisser sur plusieurs jours) pour créer une absence.
    const libre = perms.canManageAbsences ? ` data-pa-p="${esc(p)}" data-pa-k="${k}"` : "";
    if (!a || we || ferie) return `<td class="${cls}${perms.canManageAbsences && !a ? " pa-libre" : ""}" ${ferie ? `title="${esc(ferie)}"` : ""}${!a ? libre : ""}></td>`;
    const t = TYPES_ABS_PLAN[a.type] || TYPES_ABS_PLAN.arret;
    const titre = `${p} — ${a.type === "rtt" ? libelleRtt(p) : t.l} du ${fmtShort(new Date(a.start))} au ${fmtShort(new Date(a.end))}${a.note ? " · " + a.note : ""}`;
    return `<td class="${cls.replace(" we", "")} abs${enConflit(p, k) ? " pa-conflit" : ""}" style="background:${t.c};color:${t.t}" title="${esc(titre)}" ${perms.canManageAbsences ? `data-edit-abs="${a.id}" data-abs-jour="${k}"` : ""}>${t.i}</td>`;
  };
  return `
    <style>
      .pa-carte{padding:0;overflow:hidden}
      .pa-nav{display:flex;align-items:center;gap:14px;padding:12px 16px;flex-wrap:wrap}
      .pa-nav b{font-size:15px;min-width:150px;text-transform:capitalize}
      .pa-wrap{overflow-x:auto;border-top:1px solid var(--border)}
      .pa-t{border-collapse:separate;border-spacing:0;font-size:12px;min-width:100%}
      .pa-t th,.pa-t td{border-right:1px solid var(--border);border-bottom:1px solid var(--border);padding:0;text-align:center}
      .pa-t .pa-nom{position:sticky;left:0;z-index:2;background:var(--panel);text-align:left;padding:6px 10px;white-space:nowrap;font-weight:600;min-width:150px;text-transform:uppercase;font-size:12px}
      .pa-t thead .pa-nom{z-index:3}
      .pa-t .pa-sem{font-size:11px;font-weight:700;padding:6px 0;color:var(--text-dim)}
      .pa-t .pa-jt{width:30px;min-width:30px;padding:3px 0;font-size:11px;line-height:1.25}
      .pa-t .pa-jt b{display:block;font-size:13px}
      .pa-t .pa-jt.auj b{background:var(--gold);color:#1a1205;border-radius:6px;margin:0 3px}
      .pa-t .pa-j{height:30px}
      .pa-t .we,.pa-t .ferie{background:repeating-linear-gradient(0deg,var(--panel-alt),var(--panel-alt))!important;opacity:.85}
      .pa-t .ferie{background:repeating-linear-gradient(45deg,var(--panel-alt) 0 4px,transparent 4px 8px)!important}
      .pa-t .auj{box-shadow:inset 2px 0 0 var(--gold),inset -2px 0 0 var(--gold)}
      .pa-t .abs{font-weight:800;font-size:12px;${perms.canManageAbsences ? "cursor:pointer;" : ""}}
      .pa-t .pa-libre{cursor:cell;user-select:none}
      .pa-t tbody.pa-groupe tr:first-child td{border-top:3px solid var(--border)}
      .pa-t tbody.pa-binome tr:first-child td{border-top:3px solid #b9c2d3}
      .pa-t tbody.pa-binome .pa-nom{background:var(--pa-b);color:#1b2a41;box-shadow:inset 4px 0 0 #1b2a41}
      .pa-t tbody.pa-binome tr td.pa-j:not(.abs):not(.we):not(.ferie){background:color-mix(in srgb,var(--pa-b) 35%,transparent)}
      .pa-t .pa-btag{float:right;margin-left:8px;font-size:9px;font-weight:800;letter-spacing:.05em;color:#1b2a41;opacity:.6;text-transform:uppercase}
      .pa-t .pa-pt{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px;vertical-align:0}
      .pa-t .pa-conflit{box-shadow:inset 0 0 0 3px #c8102e!important}
      .pa-alerte{margin:0 16px 10px;padding:10px 12px;border-radius:10px;background:#fbebeb;color:#8a1c1c;font-size:12.5px;border-left:4px solid #c8102e}
      .pa-t .pa-libre:hover{background:rgba(217,178,76,.18)!important}
      .pa-t .pa-libre.pa-sel{background:rgba(217,178,76,.55)!important;box-shadow:inset 0 0 0 2px var(--gold)}
      .pa-leg{display:flex;flex-wrap:wrap;gap:8px 18px;padding:10px 16px;font-size:12px;color:var(--text-dim)}
      .pa-leg i{display:inline-block;width:16px;height:16px;border-radius:4px;vertical-align:-3px;margin-right:6px;font-style:normal;text-align:center;font-size:10px;line-height:16px;font-weight:800}
    </style>
    <div class="form-card pa-carte">
      <div class="pa-nav">
        <button class="nav-btn" data-pa-mois="auj">Aujourd'hui</button>
        <button class="nav-btn" data-pa-mois="-1">◀</button>
        <b>📅 ${esc(nomMois)}</b>
        <button class="nav-btn" data-pa-mois="1">▶</button>
        <span class="hint" style="margin-left:auto">Planning des absences (6 semaines) — à comparer avec Eurécia · samedis posables en congé${perms.canManageAbsences ? " · clic sur une case vide (ou glisser sur plusieurs jours) pour ajouter une absence · clic sur une absence pour la corriger" : ""}</span>
      </div>
      ${conflits.length ? `<div class="pa-alerte">⚠️ <b>Binôme absent en même temps</b> : ${conflits.map(c => `${esc(c.a)} et ${esc(c.b)} (${c.jours.map(k => k.slice(8, 10) + "/" + k.slice(5, 7)).join(", ")})`).join(" · ")}. Les deux membres d'un binôme ne peuvent pas être en congé sur la même période.</div>` : ""}
      <div class="pa-wrap"><table class="pa-t">
        <thead>
          <tr><th class="pa-nom" rowspan="2"></th>${semaines.map(g => `<th class="pa-sem" colspan="${g.n}">${esc(g.d.toLocaleDateString("fr-FR", { month: "short" }))} - s ${g.s}</th>`).join("")}</tr>
          <tr>${jours.map(d => `<th class="pa-jt ${d.getDay() === 0 || d.getDay() === 6 ? "we" : ""} ${dateKey(d) === kAuj ? "auj" : ""}">${LETTRES[d.getDay()]}<b>${d.getDate()}</b></th>`).join("")}</tr>
        </thead>
        ${groupes.map((g, gi) => `<tbody class="pa-groupe ${g.length === 2 ? "pa-binome" : ""}" style="--pa-b:${g.length === 2 ? PASTELS_B[gi % PASTELS_B.length] : "transparent"}">${g.map((p, i) => `<tr><td class="pa-nom">${g.length === 2 && i === 0 ? `<span class="pa-btag">binôme</span>` : ""}<i class="pa-pt" style="background:${colorForPerson(p, state.people)}"></i>${esc(p)}</td>${jours.map(d => cellule(p, d)).join("")}</tr>`).join("")}</tbody>`).join("")}
      </table></div>
      <div class="pa-leg">${Object.entries(TYPES_ABS_PLAN).map(([k, t]) => `<span><i style="background:${t.c};color:${t.t}">${t.i}</i>${k === "rtt" ? "RTT / repos" : t.l}</span>`).join("")}<span><i style="background:var(--panel-alt)"></i>Week-end / férié</span></div>
    </div>`;
}

function renderVueEnsembleAbsences(allPeople) {
  const mois = moisDeLAnneeAstreinte();
  return `
    <div class="form-card">
      <h3 style="margin:0 0 10px;font-size:14px;color:var(--gold)">Vue d'ensemble — jours d'absence par mois</h3>
      <div class="table-wrap">
        <table style="font-size:11px">
          <thead><tr><th>Personne</th>${mois.map(m => `<th>${esc(m.label)}</th>`).join("")}</tr></thead>
          <tbody>
            ${allPeople.map(p => `
              <tr>
                <td style="font-weight:700;white-space:nowrap">${esc(p)}</td>
                ${mois.map(m => {
                  const dans = state.absences.filter(a => a.person === p && new Date(a.start) <= m.fin && new Date(a.end) >= m.debut);
                  if (dans.length === 0) return `<td style="color:var(--text-dim)">—</td>`;
                  const parType = {};
                  dans.forEach(a => {
                    const debutEffectif = new Date(Math.max(new Date(a.start), m.debut));
                    const finEffective = new Date(Math.min(new Date(a.end), m.fin));
                    const j = joursAbsence(a, dateKey(debutEffectif), dateKey(finEffective));
                    if (!j) return;
                    parType[a.type] = (parType[a.type] || 0) + j;
                  });
                  const couleur = parType.arret ? "var(--red)" : parType.mtt ? COUL_MTT : parType.enfant ? "var(--violet-abs, #8b5cf6)" : parType.conge ? "var(--gold)" : "var(--teal)";
                  const detail = Object.entries(parType).map(([t, j]) => `${j} ${t === "mtt" ? "mi-temps thérap." : t === "conge" ? "congé" : t === "rtt" ? libelleRtt(p) : t === "enfant" ? "enfant malade" : "arrêt"}`).join(", ");
                  return `<td style="color:${couleur};font-weight:700" title="${esc(detail)}">${Object.values(parType).reduce((s, v) => s + v, 0)}j</td>`;
                }).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderImportPrtt(allPeople) {
  if (!ui.prttPersonne && allPeople.length > 0) ui.prttPersonne = allPeople[0]; // le menu affiche déjà le 1er nom par défaut (comportement natif du <select>) — sans ceci, la variable interne restait vide tant qu'on ne cliquait pas dessus, et cherchait le régime de "" plutôt que de la bonne personne
  return `
    <div class="form-card">
      <button type="button" class="nav-btn" id="prtt-toggle" style="width:fit-content">${ui.prttImportOuvert ? "▲ Fermer l'import PRTT" : "📥 Importer un planning PRTT (Excel)"}</button>
      ${ui.prttImportOuvert ? `
        <p class="hint" style="margin:10px 0">Lit directement le fichier PRTT (planning prévisionnel de modulation, format RH10) pour proposer les jours de congé/RTT à bloquer dans l'astreinte — évite de ressaisir à la main ce qui est déjà dans le planning RH. Les week-ends et jours fériés sont ignorés (une case vide un week-end n'est pas une absence).</p>
        <div class="form-grid">
          <label>Personne concernée<select id="prtt-personne">${allPeople.map(p => `<option value="${esc(p)}" ${ui.prttPersonne === p ? "selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
          <label>Fichier Excel PRTT<input type="file" id="prtt-fichier" accept=".xlsx,.xls"></label>
        </div>
        ${ui.prttNomFichier ? `<p class="hint" style="margin:6px 0 0">📄 ${esc(ui.prttNomFichier)}</p>` : ""}
        ${ui.prttFeuilles.length > 0 ? `
          <label style="display:block;margin-top:8px">Feuille du classeur<select id="prtt-feuille">${ui.prttFeuilles.map(f => `<option value="${esc(f)}" ${ui.prttFeuilleChoisie === f ? "selected" : ""}>${esc(f)}</option>`).join("")}</select></label>
        ` : ""}
        <div id="prtt-status" style="font-size:12px;margin-top:8px"></div>
        ${ui.prttPreview ? renderApercuPrtt() : ""}
      ` : ""}
    </div>
  `;
}

function renderApercuPrtt() {
  if (ui.prttPreview.length === 0) return `<p class="hint" style="margin-top:10px">Aucun jour de congé/RTT détecté sur cette feuille.</p>`;
  return `
    <div style="margin-top:12px">
      <p style="font-size:12px;font-weight:700;margin:0 0 8px">Aperçu — ${ui.prttPreview.length} période(s) proposée(s) pour ${esc(ui.prttPersonne)} (à corriger si besoin avant de valider)</p>
      <div class="table-wrap">
        <table style="font-size:12px">
          <thead><tr><th>Type</th><th>Du</th><th>Au</th><th>Jours</th><th></th></tr></thead>
          <tbody>
            ${ui.prttPreview.map((p, i) => `
              <tr>
                <td><select data-prtt-type="${i}"><option value="conge" ${p.type === "conge" ? "selected" : ""}>Congé</option><option value="rtt" ${p.type === "rtt" ? "selected" : ""}>${libelleRtt(ui.prttPersonne)}</option></select></td>
                <td>${fmtShort(p.start)}</td><td>${fmtShort(p.end)}</td>
                <td>${Math.round((p.end - p.start) / 86400000) + 1}</td>
                <td><button type="button" class="del-btn" data-prtt-retirer="${i}">🗑️</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <button type="button" class="add-btn" id="prtt-confirmer" style="margin-top:10px">✓ Valider l'import (${ui.prttPreview.length})</button>
    </div>
  `;
}

function renderAbsences(container, perms) {
  const allPeople = [...state.people.n1, ...state.people.n2];
  const totals = {}, totalsRtt = {};
  allPeople.forEach(p => {
    const joursAbs = state.absences.filter(a => a.person === p);
    totals[p] = joursAbs.reduce((s, a) => s + joursAbsence(a, a.start, a.end), 0);
    totalsRtt[p] = joursAbs.filter(a => a.type === "rtt").reduce((s, a) => s + ((new Date(a.end) - new Date(a.start)) / 86400000 + 1), 0);
  });
  // Origine "PRTT" : marquée par source:"prtt" sur les imports récents, ou
  // par la note historique pour les imports faits avant l'ajout de ce
  // champ — sert à isoler rapidement les congés importés du planning RH
  // (souvent ceux à corriger après coup) plutôt que de les chercher au
  // milieu des absences saisies à la main.
  const estPrtt = (a) => a.source === "prtt" || a.note === "Importé du planning PRTT";
  const sorted = [...state.absences]
    .filter(a => ui.absFiltrePersonne === "Tous" || a.person === ui.absFiltrePersonne)
    .filter(a => ui.absFiltreOrigine === "tous" || (ui.absFiltreOrigine === "prtt" ? estPrtt(a) : !estPrtt(a)))
    .sort((a, b) => (a.start < b.start ? 1 : -1));

  container.innerHTML = `
    <div class="stack">
      <p class="hint">Ajoute une plage de dates précise. Le planning se recalcule automatiquement.</p>
      <div class="stat-row">${allPeople.map(p => `<div class="stat-chip">${esc(p)} : <b>${totals[p]}</b> j${totalsRtt[p] > 0 ? ` (dont <b>${totalsRtt[p]}</b> ${libelleRtt(p)})` : ""}</div>`).join("")}</div>
      ${renderPlanningAbsences(allPeople, perms)}
      ${renderVueEnsembleAbsences(allPeople)}
      ${perms.canManageAbsences ? renderImportPrtt(allPeople) : ""}
      ${perms.canManageAbsences ? `
      <div class="form-card">
        <div class="form-grid">
          <label>Personne<select id="a-person">${allPeople.map(p => `<option value="${esc(p)}" ${ui.absForm.person === p ? 'selected' : ''}>${esc(p)}</option>`).join("")}</select></label>
          <label>Type<select id="a-type"><option value="conge" ${ui.absForm.type === 'conge' ? 'selected' : ''}>Congé</option><option value="rtt" ${ui.absForm.type === 'rtt' ? 'selected' : ''}>${libelleRtt(ui.absForm.person || allPeople[0])}</option><option value="arret" ${ui.absForm.type === 'arret' ? 'selected' : ''}>Arrêt de travail</option><option value="enfant" ${ui.absForm.type === 'enfant' ? 'selected' : ''}>Absence enfant malade</option><option value="mtt" ${ui.absForm.type === 'mtt' ? 'selected' : ''}>🩺 Mi-temps thérapeutique</option></select></label>
          <label>Du<input type="date" id="a-start" value="${esc(ui.absForm.start)}"></label>
          <label>Au<input type="date" id="a-end" value="${esc(ui.absForm.end)}"></label>
          <label class="desc-field">Note<input id="a-note" value="${esc(ui.absForm.note)}" placeholder="optionnel"></label>
          <div class="mtt-jours" ${ui.absForm.type === 'mtt' ? "" : "hidden"} style="grid-column:1/-1;font-size:12.5px"><div><b style="display:block;margin-bottom:6px">🩺 Jours NON travaillés <small style="font-weight:400;color:var(--text-dim)">(compté absent ces jours-là ; les autres jours il est présent à mi-temps — pas d'astreinte sur toute la période)</small></b><div style="display:flex;flex-wrap:wrap;gap:6px 14px">${JOURS_MTT.map(([n, l]) => `<label style="display:inline-flex;flex-direction:row;align-items:center;gap:5px;font-weight:600;margin:0"><input type="checkbox" style="width:auto;margin:0" data-mtt-j="${n}" ${(ui.absForm.joursOff || []).map(Number).includes(n) ? "checked" : ""}> ${l}</label>`).join("")}</div></div><div><b style="display:block;margin-bottom:6px">🕒 Heures de présence les jours travaillés</b><div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px">de <input type="time" style="width:auto" data-mtt-h="hDebut" value="${esc(ui.absForm.hDebut || "")}"> à <input type="time" style="width:auto" data-mtt-h="hFin" value="${esc(ui.absForm.hFin || "")}"> <span style="color:var(--text-dim)">+ (facultatif) de</span> <input type="time" style="width:auto" data-mtt-h="hDebut2" value="${esc(ui.absForm.hDebut2 || "")}"> à <input type="time" style="width:auto" data-mtt-h="hFin2" value="${esc(ui.absForm.hFin2 || "")}"></div></div></div>
        </div>
        <button class="add-btn" id="add-abs">${ui.absEditingId ? "💾 Enregistrer les modifications" : "➕ Ajouter l'absence"}</button>
        ${ui.absEditingId ? `<button type="button" class="nav-btn" id="cancel-abs-edit" style="margin-left:8px">✕ Annuler</button>` : ""}
      </div>` : ""}
      <div class="form-grid" style="margin-top:2px">
        <label>Filtrer par personne<select id="abs-filtre-personne"><option value="Tous">Toutes les personnes</option>${allPeople.map(p => `<option value="${esc(p)}" ${ui.absFiltrePersonne === p ? "selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
        <label>Filtrer par origine<select id="abs-filtre-origine">
          <option value="tous" ${ui.absFiltreOrigine === "tous" ? "selected" : ""}>Toutes origines</option>
          <option value="prtt" ${ui.absFiltreOrigine === "prtt" ? "selected" : ""}>📥 Importées du PRTT uniquement</option>
          <option value="manuel" ${ui.absFiltreOrigine === "manuel" ? "selected" : ""}>Ajoutées manuellement uniquement</option>
        </select></label>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Personne</th><th>Type</th><th>Du</th><th>Au</th><th>Jours</th><th>Note</th>${perms.canManageAbsences ? '<th></th>' : ''}</tr></thead>
          <tbody>
            ${sorted.length === 0 ? `<tr><td colspan="7" class="empty-row">Aucune absence ne correspond à ce filtre.</td></tr>` :
              sorted.map(a => {
                const days = (new Date(a.end) - new Date(a.start)) / 86400000 + 1;
                return `<tr ${ui.absEditingId === a.id ? 'style="outline:2px solid var(--gold);outline-offset:-2px"' : ""}>
                  <td>${esc(a.person)}</td>
                  <td><span class="tag" style="background:${a.type === 'mtt' ? COUL_MTT : a.type === 'conge' ? 'var(--gold)' : a.type === 'rtt' ? 'var(--teal)' : a.type === 'enfant' ? 'var(--violet-abs, #8b5cf6)' : 'var(--red)'};${a.type !== 'conge' ? 'color:#fff' : ''}">${a.type === 'mtt' ? '🩺 Mi-temps thérap.' : a.type === 'conge' ? 'Congé' : a.type === 'rtt' ? libelleRtt(a.person) : a.type === 'enfant' ? 'Enfant malade' : 'Arrêt'}</span>${a.type === 'mtt' ? `<div style="font-size:10px;color:var(--text-dim);margin-top:2px">${esc(libJoursOff(a))}</div>` : ''}</td>
                  <td>${fmtShort(new Date(a.start))}</td><td>${fmtShort(new Date(a.end))}</td><td>${a.type === 'mtt' ? joursAbsence(a, a.start, a.end) : days}</td>
                  <td>${esc(a.note || "")}${estPrtt(a) ? ` <span class="tag" style="font-size:9px">📥 PRTT</span>` : ""}</td>
                  ${perms.canManageAbsences ? `<td style="white-space:nowrap"><button class="nav-btn" data-edit-abs="${a.id}" style="padding:4px 8px;font-size:11px">✏️</button> <button class="del-btn" data-del="${a.id}">🗑️</button></td>` : ""}
                </tr>`;
              }).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll("[data-pa-mois]").forEach(b => b.addEventListener("click", () => {
    const v = b.dataset.paMois, d = new Date((ui.absPlanMois || dateKey(new Date())) + "T12:00");
    ui.absPlanMois = v === "auj" ? dateKey(new Date(new Date().getFullYear(), new Date().getMonth(), 1)) : dateKey(new Date(d.getFullYear(), d.getMonth() + Number(v), 1));
    renderAll();
  }));
  if (perms.canManageAbsences) {
    ["person", "type", "start", "end", "note"].forEach(f => {
      const el = document.getElementById("a-" + f);
      el.addEventListener("input", () => { ui.absForm[f] = el.value; });
      el.addEventListener("change", () => { ui.absForm[f] = el.value; if (f === "person" || f === "type") renderAll(); });
    });
    container.querySelectorAll("[data-mtt-h]").forEach(i => i.addEventListener("change", () => { ui.absForm[i.dataset.mttH] = i.value; }));
    container.querySelectorAll("[data-mtt-j]").forEach(cb => cb.addEventListener("change", () => { ui.absForm.joursOff = [...container.querySelectorAll("[data-mtt-j]:checked")].map(x => +x.dataset.mttJ); }));
    document.getElementById("abs-filtre-personne")?.addEventListener("change", (e) => { ui.absFiltrePersonne = e.target.value; renderAll(); });
    document.getElementById("abs-filtre-origine")?.addEventListener("change", (e) => { ui.absFiltreOrigine = e.target.value; renderAll(); });
    document.getElementById("add-abs").addEventListener("click", async () => {
      if (!ui.absForm.start || !ui.absForm.end) return;
      if (!isPlausibleDate(ui.absForm.start) || !isPlausibleDate(ui.absForm.end)) {
        window.toast("Une des dates saisies semble incorrecte (année incomplète) — vérifie et retape-la entièrement.");
        return;
      }
      if (ui.absForm.end < ui.absForm.start) { window.toast("La date de fin doit être après la date de début."); return; }
      if (ui.absEditingId) {
        await updateAbsence(ui.absEditingId, { person: ui.absForm.person, type: ui.absForm.type, start: ui.absForm.start, end: ui.absForm.end, note: ui.absForm.note, joursOff: ui.absForm.type === "mtt" ? (ui.absForm.joursOff || []) : [], ...(ui.absForm.type === "mtt" ? { hDebut: ui.absForm.hDebut || "", hFin: ui.absForm.hFin || "", hDebut2: ui.absForm.hDebut2 || "", hFin2: ui.absForm.hFin2 || "" } : {}) });
        ui.absEditingId = null;
      } else {
        await addAbsence({ person: ui.absForm.person, type: ui.absForm.type, start: ui.absForm.start, end: ui.absForm.end, note: ui.absForm.note, ...(ui.absForm.type === "mtt" ? { joursOff: ui.absForm.joursOff || [], hDebut: ui.absForm.hDebut || "", hFin: ui.absForm.hFin || "", hDebut2: ui.absForm.hDebut2 || "", hFin2: ui.absForm.hFin2 || "" } : {}), createdBy: mountedUser.uid });
      }
      ui.absForm.note = "";
      renderAll();
    });
    document.getElementById("cancel-abs-edit")?.addEventListener("click", () => {
      ui.absEditingId = null;
      ui.absForm = { person: ui.absForm.person, start: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), end: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), type: "conge", note: "" };
      renderAll();
    });
    // Création directe depuis le planning : clic sur une case vide, ou glisser sur plusieurs jours de la même ligne.
    let selPa = null; // { p, k0, k1 }
    const peindre = () => container.querySelectorAll(".pa-libre").forEach(td => {
      const k = td.dataset.paK;
      td.classList.toggle("pa-sel", !!selPa && td.dataset.paP === selPa.p && k >= (selPa.k0 < selPa.k1 ? selPa.k0 : selPa.k1) && k <= (selPa.k0 < selPa.k1 ? selPa.k1 : selPa.k0));
    });
    container.querySelector(".pa-t")?.addEventListener("pointerdown", (e) => {
      const td = e.target.closest(".pa-libre"); if (!td || e.button > 0) return;
      // Écran tactile : un simple appui ouvre la création sur ce jour (le glisser sert à faire défiler le planning).
      if (e.pointerType === "touch") {
        const x0 = e.clientX, y0 = e.clientY;
        const fin = (ev) => { td.removeEventListener("pointerup", fin); if (ev.type === "pointerup" && Math.abs(ev.clientX - x0) < 10 && Math.abs(ev.clientY - y0) < 10) ouvrirNouvelleAbsence(td.dataset.paP, td.dataset.paK, td.dataset.paK); };
        td.addEventListener("pointerup", fin); td.addEventListener("pointercancel", fin, { once: true });
        return;
      }
      e.preventDefault();
      selPa = { p: td.dataset.paP, k0: td.dataset.paK, k1: td.dataset.paK }; peindre();
      const bouger = (ev) => {
        const sous = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.("[data-pa-k]");
        if (sous && sous.dataset.paP === selPa.p && sous.dataset.paK !== selPa.k1) { selPa.k1 = sous.dataset.paK; peindre(); }
      };
      const lacher = () => {
        document.removeEventListener("pointermove", bouger); document.removeEventListener("pointerup", lacher); document.removeEventListener("pointercancel", lacher);
        const { p, k0, k1 } = selPa; selPa = null;
        ouvrirNouvelleAbsence(p, k0 < k1 ? k0 : k1, k0 < k1 ? k1 : k0, () => peindre());
      };
      document.addEventListener("pointermove", bouger); document.addEventListener("pointerup", lacher); document.addEventListener("pointercancel", lacher);
    });
    const ouvrirNouvelleAbsence = (personne, du, au, surFin) => {
      const fond = document.createElement("div"); fond.className = "cd-fond"; fond.style.zIndex = "1400";
      const lab = "display:flex;flex-direction:column;gap:4px;font-weight:700;font-size:13px";
      let type = "conge";
      fond.innerHTML = `<div class="cd-fenetre" style="max-width:460px"><div class="cd-fenetre-tete"><div><b>➕ Nouvelle absence</b><small>${esc(personne)}</small></div><button class="cd-x" data-x>✕</button></div>
        <div class="stack" style="gap:10px">
          <div style="display:flex;flex-wrap:wrap;gap:6px">${Object.entries(TYPES_ABS_PLAN).map(([k, t]) => `<button type="button" class="nav-btn" data-na-type="${k}" style="border-width:2px;${k === type ? `border-color:${t.t};background:${t.c};color:${t.t}` : ""}">${t.i} ${k === "rtt" ? esc(libelleRtt(personne)) : t.l}</button>`).join("")}</div>
          <div style="display:flex;gap:10px"><label style="flex:1;${lab}">Du<input type="date" data-f="start" value="${du}"></label><label style="flex:1;${lab}">Au<input type="date" data-f="end" value="${au}"></label></div>
          <label style="${lab}">Note<input data-f="note" placeholder="optionnel"></label>
          <p class="hint" data-na-mtt hidden style="margin:0">Mi-temps thérapeutique : précise les jours non travaillés dans le formulaire en bas de page, ou modifie l'absence après l'avoir créée.</p>
          <div style="display:flex;gap:8px;justify-content:flex-end"><button class="nav-btn" data-x>Annuler</button><button class="add-btn" data-ok>💾 Enregistrer</button></div>
        </div></div>`;
      document.body.append(fond);
      const fermer = () => { fond.remove(); surFin?.(); };
      fond.querySelectorAll("[data-x]").forEach(b => b.onclick = fermer);
      fond.addEventListener("click", e => { if (e.target === fond) fermer(); });
      fond.querySelectorAll("[data-na-type]").forEach(b => b.onclick = () => {
        type = b.dataset.naType;
        fond.querySelectorAll("[data-na-type]").forEach(x => { const t = TYPES_ABS_PLAN[x.dataset.naType]; const on = x === b; x.style.borderColor = on ? t.t : ""; x.style.background = on ? t.c : ""; x.style.color = on ? t.t : ""; });
        fond.querySelector("[data-na-mtt]").hidden = type !== "mtt";
      });
      fond.querySelector("[data-ok]").onclick = async (e) => {
        const v = (f) => fond.querySelector(`[data-f="${f}"]`).value;
        const start = v("start"), end = v("end");
        if (!isPlausibleDate(start) || !isPlausibleDate(end)) { window.toast("Une des dates semble incorrecte — vérifie-la."); return; }
        if (end < start) { window.toast("La date de fin doit être après la date de début."); return; }
        e.currentTarget.disabled = true;
        try {
          await addAbsence({ person: personne, type, start, end, note: v("note"), ...(type === "mtt" ? { joursOff: [] } : {}) });
          window.toast?.(`✓ Absence ajoutée pour ${personne}`, "success");
          fond.remove(); renderAll();
        } catch (err) { e.currentTarget.disabled = false; window.toast("❌ Absence non enregistrée : " + (err?.message || err)); }
      };
    };
    container.querySelectorAll("[data-edit-abs]").forEach(btn => {
      btn.addEventListener("click", () => {
        const a = state.absences.find(x => x.id === btn.dataset.editAbs);
        if (!a) return;
        const jourClic = btn.dataset.absJour || ""; // jour cliqué dans le planning (pour « Retirer ce jour »)
        // Fenêtre de modification (le formulaire du haut était hors de vue
        // depuis le bas de la liste : on avait l'impression que rien ne se passait).
        const fond = document.createElement("div"); fond.className = "cd-fond"; fond.style.zIndex = "1400";
        fond.innerHTML = `<div class="cd-fenetre" style="max-width:460px"><div class="cd-fenetre-tete"><div><b>✏️ Modifier l'absence</b><small>${esc(a.person)}</small></div><button class="cd-x" data-x>✕</button></div>
          <div class="stack" style="gap:10px">
            <label style="display:flex;flex-direction:column;gap:4px;font-weight:700;font-size:13px">Personne<select data-f="person">${[...new Set(allPeople)].map(p => `<option value="${esc(p)}" ${p === a.person ? "selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
            <label style="display:flex;flex-direction:column;gap:4px;font-weight:700;font-size:13px">Type<select data-f="type"><option value="conge" ${a.type === "conge" ? "selected" : ""}>Congé</option><option value="rtt" ${a.type === "rtt" ? "selected" : ""}>${esc(libelleRtt(a.person))}</option><option value="arret" ${a.type === "arret" ? "selected" : ""}>Arrêt</option><option value="enfant" ${a.type === "enfant" ? "selected" : ""}>Enfant malade</option><option value="mtt" ${a.type === "mtt" ? "selected" : ""}>Mi-temps thérapeutique</option></select></label>
            <div style="display:flex;gap:10px"><label style="flex:1;display:flex;flex-direction:column;gap:4px;font-weight:700;font-size:13px">Du<input type="date" data-f="start" value="${esc(a.start)}"></label><label style="flex:1;display:flex;flex-direction:column;gap:4px;font-weight:700;font-size:13px">Au<input type="date" data-f="end" value="${esc(a.end)}"></label></div>
            <label style="display:flex;flex-direction:column;gap:4px;font-weight:700;font-size:13px">Note<input data-f="note" value="${esc(a.note || "")}" placeholder="optionnel"></label>
            <div class="mtt-jours" ${a.type === "mtt" ? "" : "hidden"} style="grid-column:1/-1;font-size:12.5px"><div><b style="display:block;margin-bottom:6px">🩺 Jours NON travaillés <small style="font-weight:400;color:var(--text-dim)">(compté absent ces jours-là ; les autres jours il est présent à mi-temps — pas d'astreinte sur toute la période)</small></b><div style="display:flex;flex-wrap:wrap;gap:6px 14px">${JOURS_MTT.map(([n, l]) => `<label style="display:inline-flex;flex-direction:row;align-items:center;gap:5px;font-weight:600;margin:0"><input type="checkbox" style="width:auto;margin:0" data-mj="${n}" ${(a.joursOff || []).map(Number).includes(n) ? "checked" : ""}> ${l}</label>`).join("")}</div></div><div><b style="display:block;margin-bottom:6px">🕒 Heures de présence les jours travaillés</b><div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px">de <input type="time" style="width:auto" data-mh="hDebut" value="${esc(a.hDebut || "")}"> à <input type="time" style="width:auto" data-mh="hFin" value="${esc(a.hFin || "")}"> <span style="color:var(--text-dim)">+ (facultatif) de</span> <input type="time" style="width:auto" data-mh="hDebut2" value="${esc(a.hDebut2 || "")}"> à <input type="time" style="width:auto" data-mh="hFin2" value="${esc(a.hFin2 || "")}"></div></div></div>
            <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">${jourClic ? `<button class="nav-btn" data-retirer-jour style="border-color:#c8102e;color:#c8102e">✂️ Retirer le ${jourClic.slice(8, 10)}/${jourClic.slice(5, 7)} seulement</button>` : ""}<button class="nav-btn" data-suppr-abs style="color:#c8102e">🗑 Supprimer toute l'absence</button><span style="flex:1"></span><button class="nav-btn" data-x>Annuler</button><button class="add-btn" data-ok>💾 Enregistrer</button></div>
          </div></div>`;
        document.body.append(fond);
        const fermer = () => fond.remove();
        fond.querySelectorAll("[data-x]").forEach(b => b.onclick = fermer);
        fond.addEventListener("click", e => { if (e.target === fond) fermer(); });
        fond.querySelector('[data-f="type"]').onchange = (e) => { fond.querySelector(".mtt-jours").hidden = e.target.value !== "mtt"; };
        // Retirer un seul jour : raccourcit l'absence, ou la coupe en deux si le jour est au milieu.
        fond.querySelector("[data-retirer-jour]")?.addEventListener("click", async (ev) => {
          const b = ev.currentTarget; b.disabled = true;
          const jour = (k, n) => { const d = new Date(k + "T12:00"); d.setDate(d.getDate() + n); return dateKey(d); };
          try {
            if (a.start === jourClic && a.end === jourClic) await deleteAbsence(a.id);
            else if (a.start === jourClic) await updateAbsence(a.id, { start: jour(jourClic, 1) });
            else if (a.end === jourClic) await updateAbsence(a.id, { end: jour(jourClic, -1) });
            else {
              const { id, ...reste } = a;
              await updateAbsence(a.id, { end: jour(jourClic, -1) });
              await addAbsence({ ...reste, start: jour(jourClic, 1), end: a.end });
            }
            fermer(); window.toast?.(`✓ ${a.person} : ${jourClic.slice(8, 10)}/${jourClic.slice(5, 7)} retiré de l'absence`);
          } catch (err) { b.disabled = false; alert("Modification impossible : " + (err?.message || err)); }
        });
        fond.querySelector("[data-suppr-abs]")?.addEventListener("click", async (ev) => {
          if (!(await window.confirmDialog?.(`Supprimer toute l'absence de ${a.person} du ${fmtShort(new Date(a.start))} au ${fmtShort(new Date(a.end))} ?`) ?? confirm("Supprimer toute l'absence ?"))) return;
          ev.currentTarget.disabled = true;
          try { await deleteAbsence(a.id); fermer(); window.toast?.("✓ Absence supprimée"); }
          catch (err) { ev.currentTarget.disabled = false; alert("Suppression impossible : " + (err?.message || err)); }
        });
        fond.querySelector("[data-ok]").onclick = async (ev) => {
          const v = (k) => fond.querySelector(`[data-f="${k}"]`).value.trim();
          const maj = { person: v("person"), type: v("type"), start: v("start"), end: v("end"), note: v("note"), joursOff: v("type") === "mtt" ? [...fond.querySelectorAll("[data-mj]:checked")].map(x => +x.dataset.mj) : [], ...Object.fromEntries([...fond.querySelectorAll("[data-mh]")].map(i => [i.dataset.mh, v("type") === "mtt" ? i.value : ""])) };
          if (!isPlausibleDate(maj.start) || !isPlausibleDate(maj.end)) { window.toast("Une des dates semble incorrecte — vérifie-la."); return; }
          if (maj.end < maj.start) { window.toast("La date de fin doit être après la date de début."); return; }
          const bouton = ev.currentTarget; bouton.disabled = true;
          try { await updateAbsence(a.id, maj); fermer(); window.toast?.("✓ Absence modifiée"); }
          catch (err) { alert("Enregistrement impossible : " + (err?.message || err)); bouton.disabled = false; }
        };
      });
    });
    container.querySelectorAll("[data-del]").forEach(btn => {
      btn.addEventListener("click", async () => { await deleteAbsence(btn.dataset.del); });
    });
  }
  attacherImportPrttListeners(container);
}

// Date → "AAAA-MM-JJ" à l'heure locale (toISOString donnait la veille pour une date à minuit).
const isoJourLocal = (d) => { const x = new Date(d.getTime() + 12 * 3600e3); x.setHours(0, 0, 0, 0); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
function attacherImportPrttListeners(container) {
  document.getElementById("prtt-toggle")?.addEventListener("click", () => { ui.prttImportOuvert = !ui.prttImportOuvert; renderAll(); });
  document.getElementById("prtt-personne")?.addEventListener("change", (e) => { ui.prttPersonne = e.target.value; });
  document.getElementById("prtt-fichier")?.addEventListener("change", async (e) => {
    const fichier = e.target.files[0];
    const statusEl = document.getElementById("prtt-status");
    if (!fichier) return;
    if (!window.XLSX) await window.chargerLib?.("XLSX").catch(() => {});
    if (!window.XLSX) { statusEl.innerHTML = `<span style="color:var(--red)">Librairie Excel non chargée.</span>`; return; }
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Lecture du fichier…</span>`;
    try {
      const buffer = await fichier.arrayBuffer();
      const wb = window.XLSX.read(buffer, { type: "array", cellDates: true });
      ui.prttWorkbook = wb;
      ui.prttNomFichier = fichier.name;
      const candidates = listerFeuillesCandidates(wb);
      ui.prttFeuilles = candidates.length > 0 ? candidates : wb.SheetNames;
      ui.prttFeuilleChoisie = ui.prttFeuilles[ui.prttFeuilles.length - 1]; // la feuille nominative est généralement la dernière du classeur
      // Calcule tout de suite l'aperçu pour cette feuille par défaut —
      // sans ça, rien ne s'affiche tant que l'utilisateur ne change pas
      // manuellement la feuille (l'événement "change" du menu déroulant
      // ne se déclenche pas juste parce qu'on l'a présélectionnée).
      ui.prttPreview = analyserPlanningPrtt(wb.Sheets[ui.prttFeuilleChoisie], window.XLSX);
      statusEl.innerHTML = "";
      renderAll();
    } catch (err) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(err.message || String(err))}</span>`;
    }
  });
  document.getElementById("prtt-feuille")?.addEventListener("change", (e) => {
    ui.prttFeuilleChoisie = e.target.value;
    const statusEl = document.getElementById("prtt-status");
    try {
      const sheet = ui.prttWorkbook.Sheets[ui.prttFeuilleChoisie];
      ui.prttPreview = analyserPlanningPrtt(sheet, window.XLSX);
      statusEl.innerHTML = "";
    } catch (err) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(err.message || String(err))}</span>`;
      ui.prttPreview = null;
    }
    renderAll();
  });
  container.querySelectorAll("[data-prtt-type]").forEach(sel => sel.addEventListener("change", () => {
    ui.prttPreview[parseInt(sel.dataset.prttType, 10)].type = sel.value;
  }));
  container.querySelectorAll("[data-prtt-retirer]").forEach(btn => btn.addEventListener("click", () => {
    ui.prttPreview.splice(parseInt(btn.dataset.prttRetirer, 10), 1);
    renderAll();
  }));
  document.getElementById("prtt-confirmer")?.addEventListener("click", async () => {
    const statusEl = document.getElementById("prtt-status");
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Import en cours…</span>`;
    try {
      for (const p of ui.prttPreview) {
        await addAbsence({
          person: ui.prttPersonne, type: p.type,
          start: isoJourLocal(p.start), end: isoJourLocal(p.end),
          note: "Importé du planning PRTT", source: "prtt", createdBy: mountedUser.uid,
        });
      }
      window.toast(`${ui.prttPreview.length} période(s) importée(s).`, "success");
      ui.prttPreview = null; ui.prttFeuilles = []; ui.prttWorkbook = null; ui.prttImportOuvert = false; ui.prttNomFichier = "";
      renderAll();
    } catch (err) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(err.message || String(err))}</span>`;
    }
  });
}

// =================================================================
// Interventions
// =================================================================
function interventionsReleve(person, start, end) {
  return state.interventions
    .filter(i => person === "Tous" || estIntervenant(i, person))
    // Astreinte seulement : les tournées / passages programmés du planning ne sont ni des heures
    // d'astreinte ni des déplacements à rembourser.
    .filter(i => i.date >= start && i.date <= end && !i.supprimeLe && !(i.recurrenceId || i.origine === "planning"))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}
function ficheReleveHTML(person, start, end, id = "") {
  const filtered = interventionsReleve(person, start, end);
  const total = filtered.reduce((s, i) => s + (i.heures || 0), 0);
  const totalNuit = filtered.reduce((s, i) => s + (i.heuresNuit || 0), 0);
  const totalPrimes = filtered.reduce((s, i) => s + (i.primeDimanche || 0), 0);
  return `
    <div class="print-fiche" ${id ? `id="${id}"` : ""} style="background:#fff;border:1px solid var(--border);border-radius:10px;padding:24px;color:#111">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:18px">
        <img src="img/logo-etablieres.png" alt="Groupe Établières" style="height:60px">
        <span style="font-size:13px">Le ${fmtShort(new Date())}</span>
      </div>
      <p style="font-size:14px;margin:0 0 6px">RELEVÉ D'HEURES SUPPLÉMENTAIRES — ASTREINTE</p>
      <p style="font-size:13px;margin:0 0 6px">Intervenant : ${esc(person)}</p>
      <p style="font-size:13px;margin:0 0 18px">Période du ${fmtShort(new Date(start))} au ${fmtShort(new Date(end))}</p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:8px">
        <thead><tr>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:left">N°</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:left">Date</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:left">Intervenant</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:left">Site</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:left">Type</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">Arrivée</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">Retour</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:left">Compte-rendu</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">Heures totales</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">Dont nuit</th>
          <th style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">Prime dim.</th>
        </tr></thead>
        <tbody>
          ${filtered.length === 0 ? `<tr><td colspan="11" style="border:1px solid #999;padding:8px;text-align:center;font-size:12px">Aucune intervention sur cette période.</td></tr>` :
            filtered.map(i => `
              <tr>
                <td style="border:1px solid #999;padding:4px 6px;font-size:10px;font-family:ui-monospace,monospace">${esc(i.numero || "—")}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px">${new Date(i.date).toLocaleDateString("fr-FR")}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px">${esc(i.technicien)}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px">${esc(i.site)}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px">${esc(i.type)}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">${esc(i.heureDebut || "—")}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">${esc(i.heureFin || "—")}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px">${esc(i.description)}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">${i.heures}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">${i.heuresNuit > 0 ? i.heuresNuit.toFixed(2) + "h" : "—"}</td>
                <td style="border:1px solid #999;padding:4px 6px;font-size:11px;text-align:center">${i.primeDimanche > 0 ? "+" + i.primeDimanche + "€" : ""}</td>
              </tr>`).join("")}
        </tbody>
        <tfoot>
          <tr style="font-weight:700">
            <td colspan="8" style="border:1px solid #999;padding:4px 6px;font-size:12px;text-align:right">Total</td>
            <td style="border:1px solid #999;padding:4px 6px;font-size:12px;text-align:center">${total.toFixed(2)} h</td>
            <td style="border:1px solid #999;padding:4px 6px;font-size:12px;text-align:center">${totalNuit.toFixed(2)} h</td>
            <td style="border:1px solid #999;padding:4px 6px;font-size:12px;text-align:center">${totalPrimes > 0 ? totalPrimes + "€" : "0€"}</td>
          </tr>
        </tfoot>
      </table>
      <p style="font-size:10px;color:#666;margin-bottom:12px">« Dont nuit » = la part des heures totales effectuée entre 21h et 6h (déjà comptée dans le total, pas en plus — sert juste à repérer la majoration nuit à appliquer). Calcul indicatif, à valider avec la convention collective. Prime dimanche : ${PRIME_DIMANCHE}€ par jour d'intervention un dimanche avec déplacement (pas de prime pour une astreinte traitée par téléphone).</p>

      <div style="margin-top:36px;display:flex;justify-content:space-between;font-size:12px">
        <span>Signature salarié</span>
        <span>Signature manager (validation pour paiement)</span>
      </div>
    </div>
  `;
}
// Valide (archive) un relevé : les interventions passent en « transmis ».
async function validerReleve(person, start, end) {
  const filtered = interventionsReleve(person, start, end);
  if (!filtered.length) throw new Error("Aucune intervention sur cette période à valider.");
  const total = filtered.reduce((s, i) => s + (i.heures || 0), 0);
  const totalNuit = filtered.reduce((s, i) => s + (i.heuresNuit || 0), 0);
  const totalPrimes = filtered.reduce((s, i) => s + (i.primeDimanche || 0), 0);
  await createReleve({
    person, start, end, total, totalNuit, totalPrimes, nbInterventions: filtered.length,
    interventionIds: filtered.map(i => i.id),
    validatedBy: mountedUser.uid, validatedByNom: mountedUser.nom || mountedUser.email,
    validatedAt: new Date().toISOString(),
  });
  await Promise.all(filtered.filter(i => !i.transmis).map(i => updateIntervention(i.id, { transmis: true })));
  return { n: filtered.length, total };
}

function renderDocPreview() {
  return `
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <button class="add-btn" id="doc-print">🖨️ Exporter en PDF (imprimer)</button>
      <button class="nav-btn" id="doc-valider" style="border-color:var(--teal)">✅ Valider ce relevé (transmis au manager)</button>
      <button class="nav-btn" id="doc-close">✕ Fermer l'aperçu</button>
    </div>
    <div id="doc-valid-status" style="font-size:12px;margin:6px 0"></div>
    ${ficheReleveHTML(ui.docForm.person, ui.docForm.start, ui.docForm.end, "doc-print-fiche")}
  `;
}

// Galerie photo du formulaire d'intervention — même mécanisme que les
// autres galeries de l'appli (caméra + fichier), utile pour garder une
// preuve visuelle d'un dépannage (avant/après, pièce changée...).
// Bloc "Appel au N1" — apparaît quand la case est cochée, pour tracer
// les escalades du technicien vers le cadre d'astreinte (qui, pourquoi,
// quelle décision/consigne a été donnée).
function appelN1HTML(lieuHTML = "") {
  return `
    <div class="iv-n1">
      <label>Appel reçu par (cadre d'astreinte N1)
        <select id="f-n1-contacte">
          <option value="">— Choisir —</option>
          ${state.people.n1.map(nom => `<option value="${esc(nom)}" ${ui.form.n1Contacte === nom ? "selected" : ""}>${esc(nom)}</option>`).join("")}
        </select>
      </label>
      ${lieuHTML}
      <div class="iv-n1-heure">
        ${champHeureHTML("f-heure-appel", "Heure de l'appel", ui.form.heureAppel || "")}
        <label>Durée de l'appel (min)<input type="number" min="0" step="1" id="f-duree-appel" value="${esc(ui.form.dureeAppelMin || "")}" placeholder="ex. 10"></label>
      </div>
      <label class="iv-n1-large">Demande de l'appelant
        <span class="iv-n1-ia"><input id="f-motif-n1" value="${esc(ui.form.motifAppelN1)}" placeholder="ex. fuite d'eau signalée au 2e étage"><button type="button" class="iv-ia petit" id="f-ia-motif" title="Reformuler proprement avec l'IA">✨</button></span>
        <span id="f-ia-motif-statut" class="iv-ia-statut"></span>
      </label>
      <label class="iv-n1-plein">Décision / consigne donnée
        <span class="iv-n1-ia"><input id="f-decision-n1" value="${esc(ui.form.decisionN1)}" placeholder="ex. accord donné, intervention d'une entreprise externe demandée…"><button type="button" class="iv-ia petit" id="f-ia-decision" title="Reformuler proprement avec l'IA">✨</button></span>
        <span id="f-ia-decision-statut" class="iv-ia-statut"></span>
      </label>
    </div>
  `;
}

function attacherEcouteursAppelN1() {
  document.getElementById("f-n1-contacte")?.addEventListener("change", (e) => { ui.form.n1Contacte = e.target.value; });
  document.getElementById("f-motif-n1")?.addEventListener("input", (e) => { ui.form.motifAppelN1 = e.target.value; });
  document.getElementById("f-decision-n1")?.addEventListener("input", (e) => { ui.form.decisionN1 = e.target.value; });
  ["input", "change"].forEach(ev => document.getElementById("f-heure-appel")?.addEventListener(ev, (e) => { ui.form.heureAppel = e.target.value; }));
  document.getElementById("f-duree-appel")?.addEventListener("input", (e) => { ui.form.dureeAppelMin = e.target.value; });
  document.getElementById("f-ia-motif")?.addEventListener("click", async (e) => {
    e.preventDefault();
    const btn = e.currentTarget, statut = document.getElementById("f-ia-motif-statut");
    if (!(ui.form.motifAppelN1 || "").trim()) { statut.innerHTML = `<span style="color:var(--red)">Tape d'abord la demande en quelques mots.</span>`; return; }
    btn.disabled = true; btn.textContent = "⏳"; statut.textContent = "";
    window.__iaEnCours = true;
    try {
      ui.form.motifAppelN1 = (await reformulerDemandeAppelant(ui.form)).replace(/\*\*/g, "");
      document.getElementById("f-motif-n1").value = ui.form.motifAppelN1;
      statut.innerHTML = `<span style="color:var(--teal)">✓ Reformulé — modifiable.</span>`;
    } catch (err) { statut.innerHTML = `<span style="color:var(--red)">❌ ${esc(err.message || String(err))}</span>`; }
    finally { window.__iaEnCours = false; if (renderEnAttente) setTimeout(renderSiLibre, 80); const b2 = document.getElementById("f-ia-motif"); if (b2) { b2.disabled = false; b2.textContent = "✨"; } }
  });
  document.getElementById("f-ia-decision")?.addEventListener("click", async (e) => {
    e.preventDefault();
    const btn = e.currentTarget, statut = document.getElementById("f-ia-decision-statut");
    if (!(ui.form.decisionN1 || "").trim()) { statut.innerHTML = `<span style="color:var(--red)">Tape d'abord la décision en quelques mots.</span>`; return; }
    btn.disabled = true; btn.textContent = "⏳"; statut.textContent = "";
    window.__iaEnCours = true;
    try {
      ui.form.decisionN1 = (await reformulerDecision(ui.form)).replace(/\*\*/g, "");
      document.getElementById("f-decision-n1").value = ui.form.decisionN1;
      statut.innerHTML = `<span style="color:var(--teal)">✓ Reformulé — modifiable.</span>`;
    } catch (err) { statut.innerHTML = `<span style="color:var(--red)">❌ ${esc(err.message || String(err))}</span>`; }
    finally { window.__iaEnCours = false; if (renderEnAttente) setTimeout(renderSiLibre, 80); const b2 = document.getElementById("f-ia-decision"); if (b2) { b2.disabled = false; b2.textContent = "✨"; } }
  });
}

function interventionPhotosHTML() {
  const photos = ui.form.photos || [];
  return `
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
      ${photos.map((p, pi) => `
        <div style="position:relative">
          ${p.itemId
            ? `<img data-resolve-img-interv="${esc(p.itemId)}" alt="" style="width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--border);background:var(--panel-alt)" onerror="this.style.opacity=0.3">`
            : `<img src="${esc(p.url)}" alt="" style="width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--border)" onerror="this.style.opacity=0.3">`}
          <button data-del-interv-photo="${pi}" style="position:absolute;top:-6px;right:-6px;background:var(--red);color:#fff;border:none;border-radius:50%;width:18px;height:18px;font-size:10px;cursor:pointer;line-height:1">✕</button>
        </div>
      `).join("")}
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" class="nav-btn" id="interv-photo-camera" style="font-size:12px">📷 Prendre une photo</button>
      <button type="button" class="nav-btn" id="interv-photo-file" style="font-size:12px">📎 Importer un fichier</button>
      <input type="file" accept="image/*" capture="environment" id="interv-photo-input-camera" style="display:none">
      <input type="file" id="interv-photo-input-file" style="display:none">
    </div>
    <div id="interv-photo-status" style="font-size:11px;margin-top:4px"></div>
  `;
}

function attacherPhotosInterventionListeners() {
  const inputCamera = document.getElementById("interv-photo-input-camera");
  const inputFile = document.getElementById("interv-photo-input-file");
  const statusEl = document.getElementById("interv-photo-status");
  if (!inputCamera) return;

  const declencherSelecteur = async (input) => {
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Connexion…</span>`;
    try {
      const token = await getAccessToken(); // en réaction directe au clic, sinon bloqué par le navigateur
      statusEl.innerHTML = "";
      input.dataset.readyToken = token;
      input.click();
    } catch (e) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(e.message || String(e))}</span>`;
    }
  };
  document.getElementById("interv-photo-camera").addEventListener("click", () => declencherSelecteur(inputCamera));
  document.getElementById("interv-photo-file").addEventListener("click", () => declencherSelecteur(inputFile));

  [inputCamera, inputFile].forEach(input => input.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Envoi de la photo…</span>`;
    try {
      const dossierSegments = [ui.form.site || "Site non renseigné", "Interventions", `${ui.form.date || "date"} - ${ui.form.type || "Intervention"}`];
      const { url, itemId, isImage, name } = await uploadToDrive(file, e.target.dataset.readyToken, dossierSegments, DOSSIERS_ROOT_FOLDER);
      ui.form.photos = [...(ui.form.photos || []), { url, itemId, isImage, name }];
      renderAll();
    } catch (err) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ Échec : ${esc(err.message || String(err))}</span>`;
    }
  }));

  document.querySelectorAll("[data-del-interv-photo]").forEach(btn => btn.addEventListener("click", async () => {
    const pi = parseInt(btn.dataset.delIntervPhoto, 10);
    const photo = (ui.form.photos || [])[pi];
    if (!photo) return;
    if (!confirm(`Supprimer définitivement "${photo.name || 'cette photo'}" ?`)) return;
    if (photo.itemId) {
      try { await deleteDriveItem(photo.itemId); } catch (e) { window.toast("Échec de la suppression sur SharePoint : " + (e.message || e)); return; }
    }
    ui.form.photos = (ui.form.photos || []).filter((_, i) => i !== pi);
    renderAll();
  }));

  document.querySelectorAll("[data-resolve-img-interv]").forEach(async (img) => {
    try { img.src = await getImageDisplayUrl(img.dataset.resolveImgInterv); } catch (e) { img.style.opacity = "0.3"; }
  });
}

// Après un ajout / une annulation : formulaire vide, intervenant compris
// (il doit être choisi à chaque fois, pour éviter d'attribuer une
// intervention à la mauvaise personne) — sauf pour un technicien, qui ne
// saisit que pour lui-même.
function reinitialiserFormIntervention() {
  Object.assign(ui.form, { association: "", groupe: "", site: "", type: "", heures: "", heureDebut: "", heureFin: "", description: "", compteRendu: "", photos: [], appelN1: true, n1Contacte: "", motifAppelN1: "", decisionN1: "", sansDeplacement: null, appelOrigineId: "", appelOrigineNumero: "", heureAppel: "", dureeAppelMin: "", appuis: [] });
  ui.form.technicien = mountedUser?.role === "technicien" ? (mountedUser.nom || mountedUser.email) : "";
}

// L'intervention est-elle celle du compte connecté (technicien assigné) ?
// Compte relié à une personne du planning : lien Coordonnées, sinon le nom.
function uidDePersonne(nom) {
  if (!nom) return "";
  const lie = state.coordonnees?.[nom]?.uid; if (lie) return lie;
  const n = normNomPlanning(nom), users = state.utilisateurs || [];
  const u = users.find(x => normNomPlanning(x.nomPlanning) === n || normNomPlanning(x.nom) === n)
    || (users.filter(x => normNomPlanning(x.nom).split(/\s+/)[0] === n.split(/\s+/)[0]).length === 1 ? users.find(x => normNomPlanning(x.nom).split(/\s+/)[0] === n.split(/\s+/)[0]) : null);
  return u?.uid || "";
}
function estMonIntervention(i) {
  if (i.technicienUid && i.technicienUid === mountedUser?.uid) return true;
  const moi = personneDuCompte(mountedUser || {});
  return !!(moi && normNomPlanning(moi) === normNomPlanning(i.technicien));
}

// Saisie d'heure simple (téléphone) : liste Heures + liste Minutes +
// bouton « Maintenant », au lieu du cadran natif peu pratique. La valeur
// HH:MM est tenue dans un champ caché qui garde l'id d'origine.
const HEURES_24 = Array.from({ length: 24 }, (_, k) => String(k).padStart(2, "0"));
function champHeureHTML(id, libelle, val) {
  const [h, m] = String(val || "").split(":");
  const mins = []; for (let x = 0; x < 60; x += 5) mins.push(String(x).padStart(2, "0"));
  if (m && !mins.includes(m)) { mins.push(m); mins.sort(); }
  return `<div class="hsel-champ"><span class="hsel-lib">${libelle}</span>
    <span class="hsel" data-hsel="${id}">
      <select data-hsel-h aria-label="${libelle} — heure"><option value="">--</option>${HEURES_24.map(x => `<option value="${x}" ${x === h ? "selected" : ""}>${x} h</option>`).join("")}</select>
      <b>:</b>
      <select data-hsel-m aria-label="${libelle} — minutes"><option value="">--</option>${mins.map(x => `<option value="${x}" ${x === m ? "selected" : ""}>${x}</option>`).join("")}</select>
      <button type="button" class="hsel-now" data-hsel-now title="Mettre l'heure actuelle">Maintenant</button>
      <input type="hidden" id="${id}" value="${esc(val || "")}">
    </span></div>`;
}
function calcHorairesCompleter() {
  const dr = ui.completerDraft || (ui.completerDraft = { id: ui.completerId });
  dr.debut = document.getElementById("c-debut")?.value || "";
  dr.fin = document.getElementById("c-fin")?.value || "";
  const d = dureeHeures(dr.debut, dr.fin);
  if (d !== null) { dr.heures = String(d); const hi = document.getElementById("c-heures"); if (hi) hi.value = d; }
  const tot = document.getElementById("c-total");
  if (tot) tot.innerHTML = parseFloat(dr.heures) > 0 ? `⏱️ Total : <b>${fmtDureeH(parseFloat(dr.heures))}</b>` : "";
}
function calcHorairesForm() {
  ui.form.heureDebut = document.getElementById("f-heure-debut")?.value || "";
  ui.form.heureFin = document.getElementById("f-heure-fin")?.value || "";
  const indicator = document.getElementById("interv-nuit-indicator");
  if (indicator) indicator.innerHTML = nuitIndicatorHTML();
  const duree = dureeHeures(ui.form.heureDebut, ui.form.heureFin);
  if (duree !== null) {
    ui.form.heures = String(duree);
    const hi = document.getElementById("f-heures"); if (hi) hi.value = duree;
    const tot = document.getElementById("f-total"); if (tot) tot.innerHTML = `⏱️ Total : <b>${fmtDureeH(duree)}</b>`;
  }
}
function majChampHeure(w) {
  const h = w.querySelector("[data-hsel-h]"), m = w.querySelector("[data-hsel-m]");
  if (h.value && !m.value) m.value = "00";
  const cache = w.querySelector("input[type=hidden]");
  cache.value = h.value && m.value ? `${h.value}:${m.value}` : "";
  if (cache.id === "f-heure-appel") ui.form.heureAppel = cache.value;
  else if (cache.id.startsWith("c-")) calcHorairesCompleter(); else calcHorairesForm();
}
// Écouteurs délégués posés UNE fois sur le document : ils marchent quel que
// soit le moment où le formulaire est (ré)affiché, et ne dépendent plus des
// autres écouteurs du formulaire (une erreur ailleurs ne les bloque plus).
if (!window.__ivDelegues) {
  window.__ivDelegues = true;
  document.addEventListener("change", (e) => {
    const w = e.target.closest?.("[data-hsel]"); if (w) majChampHeure(w);
  });
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "c-heures" && ui.completerDraft) {
      ui.completerDraft.heures = t.value;
      const tot = document.getElementById("c-total");
      if (tot) tot.innerHTML = parseFloat(t.value) > 0 ? `⏱️ Total : <b>${fmtDureeH(parseFloat(t.value))}</b>` : "";
    }
    if (t.id === "c-cr" && ui.completerDraft) ui.completerDraft.cr = t.value;
  });
  document.addEventListener("click", async (e) => {
    const now = e.target.closest?.("[data-hsel-now]");
    if (now) {
      const w = now.closest("[data-hsel]"), d = new Date();
      const hh = String(d.getHours()).padStart(2, "0"), mm = String(d.getMinutes()).padStart(2, "0");
      const sm = w.querySelector("[data-hsel-m]");
      if (![...sm.options].some(o => o.value === mm)) sm.add(new Option(mm, mm));
      w.querySelector("[data-hsel-h]").value = hh; sm.value = mm;
      majChampHeure(w);
      return;
    }
    const cible = e.target.closest?.("#c-ia, #c-valider, #c-annuler");
    if (!cible || !ui.completerId) return;
    const i = state.interventions.find(x => x.id === ui.completerId);
    const st = document.getElementById("c-statut");
    if (!i) return;
    if (cible.id === "c-annuler") { ui.completerId = null; ui.completerDraft = null; renderAll(); return; }
    if (cible.id === "c-ia") {
      const ta = document.getElementById("c-cr");
      const notes = ta.value.trim();
      if (!notes) { st.innerHTML = `<span style="color:var(--red)">Écris d'abord en quelques mots ce que tu as constaté et fait sur place.</span>`; return; }
      cible.disabled = true; cible.textContent = "⏳"; st.innerHTML = `<span style="color:var(--text-dim)">✨ Rédaction en cours…</span>`;
      window.__iaEnCours = true;
      try {
        const texte = (await redigerCompteRendu({ ...i, decisionN1: "", n1Contacte: "", description: notes, heureDebut: document.getElementById("c-debut")?.value || "", heureFin: document.getElementById("c-fin")?.value || "", compteRendu: "" })).replace(/\*\*/g, "");
        if (ui.completerDraft) ui.completerDraft.cr = texte;
        const ta2 = document.getElementById("c-cr"); if (ta2) ta2.value = texte;
        const st2 = document.getElementById("c-statut"); if (st2) st2.innerHTML = `<span style="color:var(--teal)">✓ Relis avant d'enregistrer.</span>`;
      } catch (err) {
        console.error("IA :", err);
        const st2 = document.getElementById("c-statut"); if (st2) st2.innerHTML = `<span style="color:var(--red)">❌ IA : ${esc(err.message || String(err))}</span>`;
      } finally {
        window.__iaEnCours = false;
        const b2 = document.getElementById("c-ia"); if (b2) { b2.disabled = false; b2.textContent = "✨"; }
        if (renderEnAttente) setTimeout(renderSiLibre, 80);
      }
      return;
    }
    // c-valider
    const debut = document.getElementById("c-debut")?.value || "", fin = document.getElementById("c-fin")?.value || "";
    if (!debut || !fin) { st.innerHTML = `<span style="color:var(--red)">Indique l'heure de départ et l'heure de retour.</span>`; return; }
    let heures = parseFloat(document.getElementById("c-heures")?.value) || 0;
    if (!heures) heures = dureeHeures(debut, fin) || 0;
    st.innerHTML = `<span style="color:var(--text-dim)">⏳ Enregistrement…</span>`;
    cible.disabled = true;
    try {
      await updateIntervention(i.id, {
        heureDebut: debut, heureFin: fin, heures, heuresNuit: heuresDeNuit(debut, fin),
        compteRendu: (document.getElementById("c-cr")?.value || "").trim(),
        horairesACompleter: false, horairesCompletesPar: mountedUser?.nom || mountedUser?.email || "", horairesCompletesLe: Date.now(),
      });
      ui.completerId = null; ui.completerDraft = null;
      window.toast?.(`✓ Horaires enregistrés (${fmtDureeH(heures)})`);
      renderAll();
    } catch (err) {
      cible.disabled = false;
      st.innerHTML = `<span style="color:var(--red)">❌ ${esc(err.message || String(err))}${/permission/i.test(String(err.message)) ? " — il faut publier la dernière règle Firestore (bloc interventions)." : ""}</span>`;
    }
  });
}

// Petit formulaire « Compléter mes horaires » (technicien, au retour).
function completerHorairesHTML(i) {
  // Brouillon gardé en mémoire : un ré-affichage (mise à jour de la base)
  // ne doit jamais effacer ce que le technicien vient de saisir.
  if (!ui.completerDraft || ui.completerDraft.id !== i.id) ui.completerDraft = { id: i.id, debut: i.heureDebut || "", fin: i.heureFin || "", heures: i.heures ? String(i.heures) : "", cr: i.compteRendu || "" };
  const dr = ui.completerDraft;
  return `
  <div class="iv-completer">
    <div class="iv-completer-tete"><b>🕒 Horaires de ${esc(i.technicien || "l'intervention")}</b><span>${esc(nomPropre(i.site || ""))} · ${new Date(i.date).toLocaleDateString("fr-FR")}${i.type ? ` · ${esc(i.type)}` : ""}</span></div>
    ${(i.motifAppelN1 || i.description || i.decisionN1) ? `<div class="iv-completer-demande" style="margin:8px 0 12px;padding:10px 12px;border-radius:10px;background:rgba(127,127,127,.12);border-left:4px solid #b8860b;line-height:1.4">
      <div style="font-size:.8em;font-weight:700;opacity:.75;text-transform:uppercase;letter-spacing:.03em">📋 Demande de base${i.heureAppel ? ` · appel à ${esc(i.heureAppel)}` : ""}${i.n1Contacte ? ` · ${esc(i.n1Contacte)}` : ""}</div>
      ${i.motifAppelN1 ? `<div style="margin-top:4px"><b>${esc(i.motifAppelN1)}</b></div>` : ""}
      ${i.description && i.description !== i.motifAppelN1 ? `<div style="margin-top:4px;white-space:pre-wrap">${esc(i.description)}</div>` : ""}
      ${i.decisionN1 ? `<div style="margin-top:4px"><em>→ ${esc(i.decisionN1)}</em></div>` : ""}
    </div>` : ""}
    <div class="iv-completer-grille">
      ${champHeureHTML("c-debut", "🚗 Départ", dr.debut)}
      ${champHeureHTML("c-fin", "🏠 Retour", dr.fin)}
    </div>
    <div class="iv-total iv-total-c" id="c-total">${parseFloat(dr.heures) > 0 ? `⏱️ Total : <b>${fmtDureeH(parseFloat(dr.heures))}</b>` : ""}</div>
    <label class="iv-completer-h">Corriger le total si besoin (heures)<input type="number" step="0.25" min="0" inputmode="decimal" id="c-heures" value="${esc(dr.heures)}" placeholder="calcul auto"></label>
    <label class="iv-completer-cr">Ce que tu as fait (optionnel)
      <span class="iv-n1-ia"><textarea id="c-cr" rows="3" placeholder="ex. joint de siphon changé, fuite stoppée">${esc(dr.cr)}</textarea><button type="button" class="iv-ia petit" id="c-ia" title="Mettre au propre avec l'IA">✨</button></span>
    </label>
    <div class="iv-completer-pied"><span id="c-statut" class="iv-ia-statut"></span>
      <button class="nav-btn" id="c-annuler">Annuler</button><button class="add-btn" id="c-valider">✓ Enregistrer mes horaires</button></div>
  </div>`;
}

// ---- Clôture du mois (alerte de fin de mois pour les admins) ----
// Récap par intervenant : heures, nuit, primes, statut de validation, et
// raccourcis vers le relevé d'heures et la note de frais km à imprimer.
function bornesMois(mois) {
  const [a, m] = mois.split("-").map(Number);
  const fin = new Date(a, m, 0);
  return { start: `${mois}-01`, end: `${mois}-${String(fin.getDate()).padStart(2, "0")}` };
}
// Mois proposé à la clôture : toujours le mois TERMINÉ (le mois en cours ne se clôture pas).
// Écouteurs du panneau « Clôture du mois » (onglet Clôture & frais).
function attacherClotureListeners() {
  document.getElementById("cloture-fermer")?.addEventListener("click", () => { ui.cloture = null; renderAll(); });
  document.getElementById("cloture-ouvrir")?.addEventListener("click", () => { ui.cloture = moisClotureParDefaut(); renderAll(); });
  mountedContainer.querySelectorAll("[data-clo-mois]").forEach(b => b.addEventListener("click", () => {
    const [a, m] = ui.cloture.split("-").map(Number); const d = new Date(a, m - 1 + Number(b.dataset.cloMois), 1);
    ui.cloture = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; renderAll();
  }));
  mountedContainer.querySelectorAll("[data-clo-releve]").forEach(b => b.addEventListener("click", () => ouvrirReleveCloture(b.dataset.cloReleve, ui.cloture, b.dataset.cloAn ? bornesAnForfait(ui.cloture) : null)));
  mountedContainer.querySelectorAll("[data-recap-prime]").forEach(b => b.addEventListener("click", () => ouvrirRecapPrime(b.dataset.recapPrime)));
  mountedContainer.querySelectorAll("[data-clo-km]").forEach(b => b.addEventListener("click", () => ouvrirKmCloture(b.dataset.cloKm, ui.cloture)));
  mountedContainer.querySelectorAll("[data-clo-forfait]").forEach(b => b.addEventListener("click", async () => {
    const nom = b.dataset.cloForfait, c = state.coordonnees[nom] || {}, oui = !c.forfaitJours;
    if (!(await window.confirmDialog(oui ? `Passer ${nom} en forfait jours ? Ses interventions d'astreinte ne seront plus à valider chaque mois : un relevé annuel (septembre → août) sera à valider en août, pour paiement.` : `Remettre ${nom} en relevé d'heures mensuel ?`))) return;
    b.disabled = true;
    try { await saveCoordonnee(nom, { ...c, forfaitJours: oui }); state.coordonnees[nom] = { ...c, forfaitJours: oui }; renderAll(); window.toast?.(oui ? `📅 ${nom} : forfait jours (payé en août)` : `${nom} : relevé mensuel`); }
    catch (e) { b.disabled = false; alert("Non enregistré : " + (e?.message || e)); }
  }));
  if (ui.defilerCloture) { ui.defilerCloture = false; setTimeout(() => document.getElementById("iv-cloture")?.scrollIntoView({ behavior: "smooth", block: "start" }), 120); }
}
function moisClotureParDefaut() {
  const d = new Date(); d.setMonth(d.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
const eurosFr = (v) => v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const initialesNom = (n) => String(n || "?").split(/[\s-]+/).filter(Boolean).slice(0, 2).map(x => x[0].toUpperCase()).join("");

// Clôture du mois : une carte par intervenant, deux étapes claires
// (① relevé d'heures à valider, ② remboursement km), chaque document
// s'ouvre seul en plein écran, prêt à imprimer.
function clotureMoisHTML(mois) {
  const { start, end } = bornesMois(mois);
  const [a, m] = mois.split("-").map(Number);
  const nomMois = new Date(a, m - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const duMois = state.interventions.filter(i => i.date >= start && i.date <= end && !i.supprimeLe && !(i.recurrenceId || i.origine === "planning"));
  const parTech = new Map();
  duMois.filter(i => i.technicien).forEach(i => { const t = intervenantCanonique(i.technicien); if (!parTech.has(t)) parTech.set(t, []); parTech.get(t).push(i); });
  const sansTech = duMois.filter(i => !i.technicien).length;
  const s = (l, k) => l.reduce((t, i) => t + (parseFloat(i[k]) || 0), 0);
  const cartes = [...parTech.entries()].sort((x, y) => x[0].localeCompare(y[0], "fr")).map(([t, l]) => {
    const c = state.coordonnees[t] || {};
    // Forfait jours : payé une fois par an, en août (relevé annuel sept. → août).
    const forfait = !!c.forfaitJours, aout = m === 8;
    const an = forfait && aout ? bornesAnForfait(mois) : null;
    const att = an ? state.interventions.filter(i => estIntervenant(i, t) && !i.supprimeLe && !(i.recurrenceId || i.origine === "planning") && !i.transmis && i.date >= an.start && i.date <= an.end).length : forfait ? 0 : l.filter(i => !i.transmis).length;
    const jours = calculerLignesNoteFrais(t, mois);
    const km = jours.reduce((x, j) => x + (parseFloat(j.km) || 0), 0);
    const kmFait = !jours.length;
    const vehic = !!c.vehiculeService || (l.length && l.every(i => i.vehiculeService));
    const kmManque = !kmFait && !c.kmDomicileService;
    const fini = !att && kmFait;
    const primes = s(l, "primeDimanche");
    const vus = new Set(), doublons = l.filter(i => { const k = `${i.date}|${i.heureDebut || ""}|${i.heureFin || ""}|${normNomPlanning(i.site || "")}`; if (vus.has(k)) return true; vus.add(k); return false; }).length;
    return { fini, html: `<div class="clo-carte ${fini ? "fini" : ""}">
      <div class="clo-tete"><span class="clo-av">${esc(initialesNom(t))}</span>
        <div class="clo-id"><b>${esc(t)}</b><small>${l.length} intervention${l.length > 1 ? "s" : ""} · ${fmtDureeH(s(l, "heures"))}${s(l, "heuresNuit") ? ` · dont nuit ${fmtDureeH(s(l, "heuresNuit"))}` : ""}${primes ? ` · primes ${primes} €` : ""}</small>
          <div class="clo-marques">${fini ? `<span class="clo-badge ok">✓ Terminé</span>` : ""}<button class="clo-forfait ${forfait ? "on" : ""}" data-clo-forfait="${esc(t)}" title="${forfait ? "Forfait jours : astreintes payées une fois par an, en août. Cliquer pour revenir au relevé mensuel." : "Passer en forfait jours : astreintes payées une fois par an, en août (plus de relevé à valider chaque mois)"}">📅 ${forfait ? "Forfait jours" : "Forfait jours ?"}</button></div></div></div>
      ${doublons ? `<p class="clo-doublon">⚠ ${doublons} intervention${doublons > 1 ? "s semblent saisies" : " semble saisie"} en double (même jour, mêmes horaires, même site) — vérifie dans « Interventions réalisées » et mets le doublon à la corbeille.</p>` : ""}
      <div class="clo-etapes">
        <button class="clo-etape ${att ? "" : "ok"}" data-clo-releve="${esc(t)}" ${an ? `data-clo-an="1"` : ""}><span class="clo-num">${att ? "1" : "✓"}</span>
          <span class="clo-txt"><b>Relevé d'heures${an ? " annuel" : ""}</b><small>${an ? (att ? `Forfait jours · ${att} intervention${att > 1 ? "s" : ""} de sept. à août à valider` : "Forfait jours · année validée") : forfait ? "Forfait jours · payé en août" : att ? `${att} intervention${att > 1 ? "s" : ""} à valider` : "Validé"}</small></span><span class="clo-go">${att ? "Vérifier ›" : "Revoir ›"}</span></button>
        <button class="clo-etape ${kmFait ? "ok" : kmManque ? "alerte" : ""}" data-clo-km="${esc(t)}"><span class="clo-num">${kmFait ? "✓" : "2"}</span>
          <span class="clo-txt"><b>Remboursement km</b><small>${kmFait ? (vehic ? "🚐 Véhicule de l'entreprise · rien à rembourser" : "Demandé") : kmManque ? "⚠ Km domicile à renseigner" : `${jours.length} jour${jours.length > 1 ? "s" : ""} · ${km.toFixed(0)} km · ≈ ${eurosFr(km * TARIF_KM)}`}</small></span><span class="clo-go">${kmFait ? "Revoir ›" : "Préparer ›"}</span></button>
      </div></div>` };
  });
  const nbFini = cartes.filter(c => c.fini).length;
  return `<div class="form-card iv-cloture" id="iv-cloture">
    <div class="clo-bandeau">
      <button class="nav-btn" data-clo-mois="-1" title="Mois précédent">◀</button>
      <div class="clo-titre"><h3>Clôture de ${esc(nomMois)}</h3>
        ${cartes.length ? `<div class="clo-prog"><i style="width:${Math.round(nbFini / cartes.length * 100)}%"></i></div><small>Terminé : ${nbFini} sur ${cartes.length} intervenant${cartes.length > 1 ? "s" : ""}</small>` : ""}</div>
      <button class="nav-btn" data-clo-mois="1" title="Mois suivant">▶</button>
      <button class="nav-btn" id="cloture-fermer" title="Fermer">✕</button>
    </div>
    ${!cartes.length ? `<p class="hint">Aucune intervention avec déplacement sur ce mois.</p>` : `<div class="clo-grille">${cartes.map(c => c.html).join("")}</div>`}
    <div class="clo-pied">${cartes.length ? `<button class="nav-btn" data-clo-releve="Tous">📄 Relevé global (tous)</button>` : ""}<button class="nav-btn" data-recap-prime>🏅 Récap des astreintes sur une période (prime)</button>
      ${sansTech ? `<span class="hint">${sansTech} appel${sansTech > 1 ? "s" : ""} traité${sansTech > 1 ? "s" : ""} par téléphone (sans intervenant).</span>` : ""}</div>
  </div>`;
}

// ---- Récapitulatif d'astreinte sur une période (prime de fin d'année) ----
// Jours d'astreinte N1 / N2 tenus (planning réel : échanges, absences et
// forçages compris), week-ends et fériés, appels reçus en N1, déplacements
// et heures — mois par mois, imprimable et exportable (Excel).
function planningResolu() {
  const actif = state.people.astreinteActive || {};
  const people = { ...state.people, n1: state.people.n1.filter(n => actif[n] !== false), n2: state.people.n2.filter(n => actif[n] !== false) };
  const { titN1, titN2 } = computeWeeklyTitulaires(people, state.absences);
  return { people, titN1, titN2 };
}
function calculerRecapAstreinte(person, start, end) {
  const { people, titN1, titN2 } = planningResolu();
  const moisMap = new Map();
  const ligne = (cle) => { if (!moisMap.has(cle)) moisMap.set(cle, { cle, n1: 0, n2: 0, we: 0, ferie: 0, semaines: new Set(), appels: 0, depl: 0, heures: 0, nuit: 0, primes: 0 }); return moisMap.get(cle); };
  // « Réalisées » : on s'arrête à aujourd'hui (les jours à venir ne comptent pas).
  const auj = new Date(); auj.setHours(12, 0, 0, 0);
  const d0 = new Date(Math.max(new Date(start + "T12:00"), YEAR_START)), d1 = new Date(Math.min(new Date(end + "T12:00"), YEAR_END, auj));
  for (let d = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()); d <= d1; d = addDays(d, 1)) {
    const n1 = resolveDayN1(d, people, state.absences, titN1).assigned === person;
    const n2 = resolveDayN2(d, people, state.absences, titN2).assigned === person;
    if (!n1 && !n2) continue;
    const l = ligne(dateKey(d).slice(0, 7));
    if (n1) l.n1++; if (n2) l.n2++;
    if (HOLIDAYS.has(dateKey(d))) l.ferie++; else if (d.getDay() === 0 || d.getDay() === 6) l.we++;
    const lundi = addDays(d, -((d.getDay() + 6) % 7)); l.semaines.add(dateKey(lundi));
  }
  const dans = (i) => i.date && i.date >= start && i.date <= end && !i.supprimeLe;
  state.interventions.filter(i => dans(i) && i.n1Contacte === person && !i.appelOrigineId).forEach(i => { ligne(i.date.slice(0, 7)).appels++; });
  // Les tournées / passages programmés (récurrences) ne sont pas des déplacements d'astreinte.
  const miennes = state.interventions.filter(i => dans(i) && estIntervenant(i, person) && !i.sansDeplacement && !i.recurrenceId);
  miennes.forEach(i => { const l = ligne(i.date.slice(0, 7)); l.depl++; l.heures += parseFloat(i.heures) || 0; l.nuit += parseFloat(i.heuresNuit) || 0; l.primes += parseFloat(i.primeDimanche) || 0; });
  const lignes = [...moisMap.values()].sort((a, b) => (a.cle || "").localeCompare(b.cle || ""));
  const tot = lignes.reduce((t, l) => { ["n1", "n2", "we", "ferie", "appels", "depl", "heures", "nuit", "primes"].forEach(k => t[k] += l[k]); l.semaines.forEach(x => t.semaines.add(x)); return t; },
    { n1: 0, n2: 0, we: 0, ferie: 0, semaines: new Set(), appels: 0, depl: 0, heures: 0, nuit: 0, primes: 0 });
  const nonValidees = miennes.filter(i => !i.transmis).length;
  return { lignes, tot, nonValidees, futur: end > dateKey(new Date()), horsPlanning: new Date(start + "T12:00") < YEAR_START || new Date(end + "T12:00") > YEAR_END };
}
const moisFr = (cle) => { const [a, m] = cle.split("-").map(Number); const t = new Date(a, m - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }); return t.charAt(0).toUpperCase() + t.slice(1); };
function ficheRecapAstreinteHTML(person, start, end, r) {
  const td = (v, x = "") => `<td style="border:1px solid #999;padding:5px 6px;font-size:11.5px;text-align:center${x}">${v}</td>`;
  const th = (v) => `<th style="border:1px solid #999;padding:5px 6px;font-size:10.5px;background:#eee">${v}</th>`;
  const row = (l, lib, gras) => `<tr style="${gras ? "font-weight:700;background:#f4f4f4" : ""}">${td(lib, ";text-align:left")}${td(l.n1 || "—")}${td(l.n2 || "—")}${td(l.n1 + l.n2)}${td(l.we || "—")}${td(l.ferie || "—")}${td(l.semaines.size || "—")}${td(l.appels || "—")}${td(l.depl || "—")}${td(l.heures ? fmtDureeH(l.heures) : "—")}${td(l.nuit ? fmtDureeH(l.nuit) : "—")}${td(l.primes ? l.primes + " €" : "—")}</tr>`;
  return `<div class="print-fiche" style="background:#fff;border:1px solid var(--border);border-radius:10px;padding:24px;color:#111">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px"><img src="img/logo-etablieres.png" alt="Groupe Établières" style="height:60px"><span style="font-size:13px">Le ${fmtShort(new Date())}</span></div>
    <p style="font-size:15px;font-weight:700;margin:0 0 6px">RÉCAPITULATIF DES ASTREINTES RÉALISÉES</p>
    <p style="font-size:13px;margin:0 0 4px">Nom : <b>${esc(person)}</b></p>
    <p style="font-size:13px;margin:0 0 14px">Période du ${fmtShort(new Date(start + "T12:00"))} au ${fmtShort(new Date(end + "T12:00"))}${r.futur ? ` — arrêtée au ${fmtShort(new Date())}` : ""}</p>
    <table style="width:100%;border-collapse:collapse;margin-bottom:10px">
      <thead><tr>${th("Mois")}${th("Jours N1")}${th("Jours N2")}${th("Total jours")}${th("dont week-end")}${th("dont fériés")}${th("Semaines")}${th("Appels reçus (N1)")}${th("Déplacements")}${th("Heures sur site")}${th("dont nuit")}${th("Primes dim.")}</tr></thead>
      <tbody>${r.lignes.length ? r.lignes.map(l => row(l, moisFr(l.cle))).join("") : `<tr><td colspan="12" style="border:1px solid #999;padding:8px;text-align:center">Aucune astreinte sur cette période.</td></tr>`}</tbody>
      <tfoot>${row(r.tot, "TOTAL", true)}</tfoot>
    </table>
    <p style="font-size:10px;color:#666;margin:0 0 4px">Jours d'astreinte d'après le planning (échanges, absences et remplacements compris). « Semaines » = semaines (lundi → dimanche) avec au moins un jour d'astreinte. Appels reçus = fiches où la personne est le cadre N1 contacté. Heures, nuit et primes = déplacements réalisés par la personne.</p>
    ${r.nonValidees ? `<p style="font-size:11px;color:#a15c00;margin:0 0 4px">⚠ ${r.nonValidees} déplacement(s) de la période pas encore validé(s) dans un relevé d'heures.</p>` : ""}
    <div style="margin-top:30px;display:flex;justify-content:space-between;font-size:12px"><span>Signature du salarié</span><span>Visa de la direction</span></div>
  </div>`;
}
function exporterRecapCSV(person, start, end, r) {
  const L = [["Récapitulatif des astreintes", person], ["Période", fmtShort(new Date(start + "T12:00")), fmtShort(new Date(end + "T12:00"))], [],
    ["Mois", "Jours N1", "Jours N2", "Total jours", "dont week-end", "dont fériés", "Semaines", "Appels reçus (N1)", "Déplacements", "Heures sur site", "dont nuit (h)", "Primes dimanche (€)"]];
  const lig = (l, lib) => [lib, l.n1, l.n2, l.n1 + l.n2, l.we, l.ferie, l.semaines.size, l.appels, l.depl, l.heures.toFixed(2).replace(".", ","), l.nuit.toFixed(2).replace(".", ","), l.primes];
  r.lignes.forEach(l => L.push(lig(l, moisFr(l.cle)))); L.push(lig(r.tot, "TOTAL"));
  const csv = "﻿" + L.map(x => x.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `astreintes-${person.replace(/[^\w-]+/g, "_")}-${start}-au-${end}.csv`; a.click();
}
function ouvrirRecapPrime(personDefaut) {
  const perms = permissions(mountedUser);
  const moi = personneDuCompte(mountedUser);
  const toutes = [...new Set([...state.people.n1, ...state.people.n2])].sort((a, b) => a.localeCompare(b, "fr"));
  const choix = perms.isEditor ? toutes : toutes.filter(p => p === moi);
  let person = personDefaut && choix.includes(personDefaut) ? personDefaut : (choix.includes(moi) ? moi : choix[0]);
  const auj = new Date(), a = auj.getFullYear();
  const PRESETS = { civile: [`${a}-01-01`, `${a}-12-31`], civilePrec: [`${a - 1}-01-01`, `${a - 1}-12-31`],
    scolaire: auj.getMonth() >= 8 ? [`${a}-09-01`, `${a + 1}-08-31`] : [`${a - 1}-09-01`, `${a}-08-31`] };
  let [start, end] = PRESETS.civile;
  if (!person) { window.toast?.("Aucune personne du planning reliée à ton compte."); return; }
  const { ov, actions } = overlayCloture("Récapitulatif des astreintes (prime)", `<div class="clo-recap-filtres"></div><div class="clo-doc"></div>`);
  const filtres = ov.querySelector(".clo-recap-filtres"), doc = ov.querySelector(".clo-doc");
  let r;
  const rendre = () => {
    r = calculerRecapAstreinte(person, start, end);
    filtres.innerHTML = `<label>Personne <select data-rp-person ${choix.length > 1 ? "" : "disabled"}>${choix.map(p => `<option ${p === person ? "selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
      <div class="iv-chips">${[["civile", `Année ${a}`], ["civilePrec", `Année ${a - 1}`], ["scolaire", "Année scolaire"]].map(([k, l]) => `<button class="iv-chip ${PRESETS[k][0] === start && PRESETS[k][1] === end ? "on" : ""}" data-rp-preset="${k}">${l}</button>`).join("")}</div>
      <label>Du <input type="date" data-rp-start value="${start}"></label><label>Au <input type="date" data-rp-end value="${end}"></label>
      <div class="clo-recap-kpis"><div><b>${r.tot.n1 + r.tot.n2}</b><small>jours d'astreinte</small></div><div><b>${r.tot.semaines.size}</b><small>semaines</small></div><div><b>${r.tot.we + r.tot.ferie}</b><small>jours WE / fériés</small></div><div><b>${r.tot.appels + r.tot.depl}</b><small>appels + déplacements</small></div></div>
      ${r.futur ? `<p class="hint">ℹ️ Seules les astreintes déjà réalisées sont comptées (jusqu'à aujourd'hui).</p>` : ""}${r.horsPlanning ? `<p class="hint">ℹ️ Le planning d'astreinte de l'appli commence le ${fmtShort(YEAR_START)} : les jours avant cette date ne sont pas comptés.</p>` : ""}`;
    doc.innerHTML = ficheRecapAstreinteHTML(person, start, end, r);
    filtres.querySelector("[data-rp-person]").addEventListener("change", (e) => { person = e.target.value; rendre(); });
    filtres.querySelectorAll("[data-rp-preset]").forEach(b => b.addEventListener("click", () => { [start, end] = PRESETS[b.dataset.rpPreset]; rendre(); }));
    filtres.querySelector("[data-rp-start]").addEventListener("change", (e) => { if (isPlausibleDate(e.target.value)) { start = e.target.value; rendre(); } });
    filtres.querySelector("[data-rp-end]").addEventListener("change", (e) => { if (isPlausibleDate(e.target.value)) { end = e.target.value; rendre(); } });
  };
  actions.innerHTML = `<button class="add-btn" data-rp-print>🖨️ Imprimer / PDF</button><button class="nav-btn" data-rp-csv style="background:#fff;color:#1b2a41">📊 Excel</button>`;
  actions.querySelector("[data-rp-print]").addEventListener("click", () => imprimerFicheIsolee(doc.querySelector(".print-fiche")));
  actions.querySelector("[data-rp-csv]").addEventListener("click", () => exporterRecapCSV(person, start, end, r));
  rendre();
}

// Fenêtre plein écran : barre d'actions + document seul.
function overlayCloture(titre, contenu) {
  document.getElementById("clo-overlay")?.remove();
  const ov = document.createElement("div");
  ov.id = "clo-overlay"; ov.className = "clo-overlay";
  ov.innerHTML = `<div class="clo-ov-barre"><button class="nav-btn" data-ov-fermer>← Retour</button><b>${esc(titre)}</b><span class="clo-ov-actions"></span></div><div class="clo-ov-corps">${contenu}</div>`;
  document.body.append(ov);
  document.body.classList.add("clo-ouvert");
  const fermer = () => { ov.remove(); document.body.classList.remove("clo-ouvert"); document.removeEventListener("keydown", esc_); renderAll(); };
  const esc_ = (e) => { if (e.key === "Escape") fermer(); };
  document.addEventListener("keydown", esc_);
  ov.querySelector("[data-ov-fermer]").addEventListener("click", fermer);
  return { ov, fermer, actions: ov.querySelector(".clo-ov-actions") };
}

// Forfait jours : année de paiement = 1er septembre (an-1) → 31 août.
function bornesAnForfait(mois) {
  const [a, m] = mois.split("-").map(Number);
  const fin = m >= 9 ? a + 1 : a;
  return { start: `${fin - 1}-09-01`, end: `${fin}-08-31` };
}
function ouvrirReleveCloture(person, mois, periode = null) {
  const { start, end } = periode || bornesMois(mois);
  const nomMois = periode ? `du ${new Date(start).toLocaleDateString("fr-FR")} au ${new Date(end).toLocaleDateString("fr-FR")}` : new Date(start).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const { ov, actions } = overlayCloture(`Relevé d'heures — ${person === "Tous" ? "tous les intervenants" : person} — ${nomMois}`, `<div class="clo-doc">${ficheReleveHTML(person, start, end)}</div>`);
  const maj = () => {
    const att = interventionsReleve(person, start, end).filter(i => !i.transmis).length;
    actions.innerHTML = `<button class="add-btn" data-ov-print>🖨️ Imprimer / PDF</button>${att
      ? `<button class="add-btn clo-vert" data-ov-valider>✅ Valider le relevé (${att})</button>`
      : `<span class="clo-badge ok">✓ Relevé validé</span>`}`;
    actions.querySelector("[data-ov-print]").addEventListener("click", () => imprimerFicheIsolee(ov.querySelector(".print-fiche")));
    actions.querySelector("[data-ov-valider]")?.addEventListener("click", async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = "⏳ Validation…";
      try { const { n } = await validerReleve(person, start, end); window.toast?.(`✓ Relevé validé — ${n} intervention(s) archivée(s)`, "success"); interventionsReleve(person, start, end).forEach(i => { i.transmis = true; }); maj(); }
      catch (err) { b.disabled = false; b.textContent = "✅ Valider le relevé"; window.toast?.("Échec : " + (err.message || err), "error"); }
    });
  };
  maj();
}

function ouvrirKmCloture(nom, mois) {
  const nomMois = new Date(`${mois}-01`).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  let historique = false, reedition = false;
  let lignes = calculerLignesNoteFrais(nom, mois);
  const { ov, actions, fermer } = overlayCloture(`Remboursement km — ${nom} — ${nomMois}`, `<div class="clo-km"></div>`);
  const zone = ov.querySelector(".clo-km");
  const dejaFait = () => state.interventions.some(i => estIntervenant(i, nom) && i.date?.startsWith(mois) && i.fraisRembourse);
  const rendre = () => {
    const c = state.coordonnees[nom] || {};
    const inc = lignes.filter(l => l.incluse);
    const km = inc.reduce((x, l) => x + (parseFloat(l.km) || 0), 0);
    if (c.vehiculeService) {
      zone.innerHTML = `<div class="clo-km-vide">🚐 ${esc(nom)} se déplace avec un véhicule de l'entreprise : pas de remboursement km.<br><small>Pour changer : fiche de l'intervenant › Statut administratif.</small></div>`;
      actions.innerHTML = ""; return;
    }
    if (!c.kmDomicileService && lignes.length) {
      zone.innerHTML = `<div class="clo-km-manque"><p>⚠ Il manque le trajet de <b>${esc(nom)}</b> : km aller-retour domicile ↔ ${esc(SERVICE_TECHNIQUE_NOM)}.</p>
        <label>Km aller-retour <input type="number" min="0" step="0.1" data-km-dom placeholder="ex. 24"></label> <button class="add-btn" data-km-dom-ok>Enregistrer</button></div>`;
      actions.innerHTML = "";
      zone.querySelector("[data-km-dom-ok]").addEventListener("click", async () => {
        const v = parseFloat(zone.querySelector("[data-km-dom]").value) || 0; if (!v) return;
        await saveCoordonnee(nom, { ...c, kmDomicileService: v });
        state.coordonnees[nom] = { ...c, kmDomicileService: v };
        lignes = calculerLignesNoteFrais(nom, mois, historique); rendre();
      });
      return;
    }
    zone.innerHTML = !lignes.length
      ? `<div class="clo-km-vide">${dejaFait() ? `✓ Le remboursement de ce mois a déjà été demandé.<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px"><button class="add-btn" data-km-reediter>📄 Rééditer la note de frais</button><button class="nav-btn" data-km-annuler-demande title="Les jours redeviennent « à préparer » dans la clôture">↩ Annuler la demande</button></div>` : "Aucun déplacement à rembourser sur ce mois."}</div>`
      : `${reedition ? `<p class="hint" style="color:var(--teal);margin:0 0 8px">↻ Réédition de la note déjà demandée : corrige si besoin puis refais le PDF. Rien d'autre n'est modifié.</p>` : ""}<div class="clo-km-total"><div><b>${km.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} km</b><small>${inc.length} jour${inc.length > 1 ? "s" : ""} retenu${inc.length > 1 ? "s" : ""}</small></div><div><b>≈ ${eurosFr(km * TARIF_KM)}</b><small>à ${String(TARIF_KM).replace(".", ",")} €/km</small></div></div>
        <p class="hint">Trajet habituel : ${esc(c.adresseDomicile || "domicile")} ↔ ${esc(SERVICE_TECHNIQUE_NOM)} = ${c.kmDomicileService} km A/R. Si le technicien est allé directement sur le site, touche « 📍 Direct sur le site » et tape les km du jour.</p>
        <div class="clo-jours">${lignes.map((l, i) => { const direct = l.villeDestination !== `${SERVICE_TECHNIQUE_NOM} — ${SERVICE_TECHNIQUE_ADRESSE}`; return `<div class="clo-jour ${l.incluse ? "" : "off"}">
          <label class="clo-j-date"><input type="checkbox" data-j-inc="${i}" ${l.incluse ? "checked" : ""}><b>${new Date(l.date).toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit" })}</b></label>
          <div class="clo-j-nat">${l.numeros ? `<code>${esc(l.numeros)}</code> ` : ""}${esc(l.nature)}</div>
          <label class="clo-j-km"><input type="number" inputmode="decimal" min="0" step="0.1" data-j-km="${i}" value="${l.km}" ${l.incluse ? "" : "disabled"}> km</label>
          <div class="clo-j-trajet">
            <button type="button" class="clo-j-mode ${direct ? "" : "on"}" data-j-mode="service" data-j="${i}" ${l.incluse ? "" : "disabled"}>🏢 Via le service technique</button>
            <button type="button" class="clo-j-mode ${direct ? "on" : ""}" data-j-mode="direct" data-j="${i}" ${l.incluse ? "" : "disabled"}>📍 Direct sur le site</button>
          </div>
          <label class="clo-j-dest">Destination<input data-j-dest="${i}" value="${esc(l.villeDestination)}" ${l.incluse ? "" : "disabled"}></label>
          <input class="clo-j-frais" data-j-frais="${i}" value="${esc(l.fraisAnnexes)}" placeholder="Frais annexes (péage, repas…)" ${l.incluse ? "" : "disabled"}>
        </div>`; }).join("")}</div>`;
    zone.querySelector("[data-km-reediter]")?.addEventListener("click", () => { reedition = true; lignes = calculerLignesNoteFrais(nom, mois, false, { reedition: true }); rendre(); });
    zone.querySelector("[data-km-annuler-demande]")?.addEventListener("click", async (e) => {
      const ids = state.interventions.filter(i => estIntervenant(i, nom) && i.date?.startsWith(mois) && i.fraisRembourse).map(i => i.id);
      if (!(await window.confirmDialog(`Annuler la demande de remboursement de ${nom} pour ${nomMois} ? Les ${ids.length} intervention(s) redeviennent « à rembourser ».`, { texteValider: "Oui, annuler" }))) return;
      e.currentTarget.disabled = true;
      try {
        await Promise.all(ids.map(id => updateIntervention(id, { fraisRembourse: false })));
        state.interventions.forEach(i => { if (ids.includes(i.id)) i.fraisRembourse = false; });
        lignes = calculerLignesNoteFrais(nom, mois); rendre();
        window.toast?.("↩ Demande annulée : la note est à refaire", "success");
      } catch (err) { window.toast?.("Échec : " + (err.message || err), "error"); }
    });
    if (!reedition) zone.insertAdjacentHTML("beforeend", `<label class="clo-km-hist"><input type="checkbox" data-j-hist ${historique ? "checked" : ""}> Ajouter les jours des mois précédents pas encore remboursés</label>`);
    actions.innerHTML = lignes.length && reedition ? `<button class="add-btn" data-ov-pdf ${inc.length ? "" : "disabled"}>📄 Export PDF</button><button class="nav-btn" data-ov-print ${inc.length ? "" : "disabled"} title="Imprimer la note de frais">🖨</button>` : lignes.length ? `<button class="nav-btn" data-ov-vehic title="Aucun remboursement : les jours affichés disparaissent de la note de frais">🚐 Véhicule de l'entreprise</button><button class="add-btn" data-ov-pdf ${inc.length ? "" : "disabled"}>📄 Export PDF</button><button class="nav-btn" data-ov-print ${inc.length ? "" : "disabled"} title="Imprimer la note de frais">🖨</button>
      <button class="add-btn clo-vert" data-ov-fait ${inc.length ? "" : "disabled"} title="Une fois la note transmise : ces jours ne réapparaîtront plus">✓ Remboursement demandé</button>` : "";
    zone.querySelectorAll("[data-j-inc]").forEach(cb => cb.addEventListener("change", () => { lignes[+cb.dataset.jInc].incluse = cb.checked; rendre(); }));
    // Km : mis à jour en direct (sans redessiner, pour ne pas perdre la saisie).
    const majTotaux = () => {
      const inc2 = lignes.filter(l => l.incluse), km2 = inc2.reduce((x, l) => x + (parseFloat(l.km) || 0), 0);
      const t = zone.querySelector(".clo-km-total");
      if (t) t.innerHTML = `<div><b>${km2.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} km</b><small>${inc2.length} jour${inc2.length > 1 ? "s" : ""} retenu${inc2.length > 1 ? "s" : ""}</small></div><div><b>≈ ${eurosFr(km2 * TARIF_KM)}</b><small>à ${String(TARIF_KM).replace(".", ",")} €/km</small></div>`;
    };
    zone.querySelectorAll("[data-j-km]").forEach(inp => inp.addEventListener("input", () => { lignes[+inp.dataset.jKm].km = parseFloat(String(inp.value).replace(",", ".")) || 0; majTotaux(); }));
    zone.querySelectorAll("[data-j-dest]").forEach(inp => inp.addEventListener("input", () => { lignes[+inp.dataset.jDest].villeDestination = inp.value; }));
    zone.querySelectorAll("[data-j-mode]").forEach(b => b.addEventListener("click", () => {
      const l = lignes[+b.dataset.j];
      if (b.dataset.jMode === "direct") { l.villeDestination = l.sites || l.nature; l.km = ""; }
      else { l.villeDestination = `${SERVICE_TECHNIQUE_NOM} — ${SERVICE_TECHNIQUE_ADRESSE}`; l.km = (state.coordonnees[nom] || {}).kmDomicileService || 0; }
      rendre();
      if (b.dataset.jMode === "direct") { const k = zone.querySelector(`[data-j-km="${b.dataset.j}"]`); k?.focus(); window.toast?.("Indique les km aller-retour domicile ↔ site pour ce jour."); }
    }));
    zone.querySelectorAll("[data-j-frais]").forEach(inp => inp.addEventListener("input", () => { lignes[+inp.dataset.jFrais].fraisAnnexes = inp.value; }));
    zone.querySelector("[data-j-hist]")?.addEventListener("change", (e) => { historique = e.target.checked; lignes = calculerLignesNoteFrais(nom, mois, historique); rendre(); });
    actions.querySelector("[data-ov-print]")?.addEventListener("click", () => imprimerNoteDeFrais(nom, mois, lignes.filter(l => l.incluse)));
    actions.querySelector("[data-ov-pdf]")?.addEventListener("click", (e) => imprimerNoteDeFrais(nom, mois, lignes.filter(l => l.incluse), { pdf: e.currentTarget }));
    actions.querySelector("[data-ov-vehic]")?.addEventListener("click", async (e) => {
      const bouton = e.currentTarget;
      const ids = lignes.filter(l => l.incluse).flatMap(l => l.interventionIds || []);
      if (!ids.length) return;
      if (!(await window.confirmDialog(`${nom} a utilisé un véhicule de l'entreprise : aucun remboursement km pour ces ${lignes.filter(l => l.incluse).length} jour(s) ?\n(Décoche d'abord les jours où il a pris son véhicule personnel.)`, { texteValider: "Oui, pas de remboursement" }))) return;
      bouton.disabled = true;
      try {
        await Promise.all(ids.map(id => updateIntervention(id, { vehiculeService: true })));
        state.interventions.forEach(i => { if (ids.includes(i.id)) i.vehiculeService = true; });
        window.toast?.("🚐 Noté : véhicule de l'entreprise, rien à rembourser", "success");
        fermer();
      } catch (err) { window.toast?.("Échec : " + (err.message || err), "error"); bouton.disabled = false; }
    });
    actions.querySelector("[data-ov-fait]")?.addEventListener("click", async (e) => {
      const bouton = e.currentTarget;
      const retenues = lignes.filter(l => l.incluse), ids = retenues.flatMap(l => l.interventionIds || []);
      if (!ids.length) return;
      if (!(await window.confirmDialog(`As-tu bien imprimé et transmis la note de frais ? Les ${retenues.length} jour(s) seront marqués « remboursement demandé » et ne réapparaîtront plus.`, { texteValider: "Oui, c'est fait" }))) return;
      bouton.disabled = true;
      try {
        await Promise.all(ids.map(id => updateIntervention(id, { fraisRembourse: true })));
        state.interventions.forEach(i => { if (ids.includes(i.id)) i.fraisRembourse = true; });
        window.toast?.(`✓ Remboursement demandé (${retenues.length} jour(s))`, "success");
        fermer();
      } catch (err) { window.toast?.("Échec : " + (err.message || err), "error"); bouton.disabled = false; }
    });
  };
  rendre();
}

// Sites proposés dans les interventions : liste « Associations & Sites »
// complétée par les fiches de la tuile Sites (association + groupe de
// chaque fiche). Si une fiche de site est rattachée à une AUTRE association,
// c'est la fiche qui fait foi (ex. Haras de Vendée → École).
const sansAccentSite = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
function associationEffective(nom) {
  const a = state.associations.find(x => x.nom === nom);
  if (!a) return null;
  const dossiers = (state.dossiersSites || []).filter(d => d.nom && !d.supprimeLe);
  const assocDe = new Map(dossiers.map(d => [sansAccentSite(d.nom), d.association || ""]));
  const sites = a.sites.filter(s => { const aut = assocDe.get(sansAccentSite(s.nom)); return !aut || aut === a.nom; });
  const deja = new Set(sites.map(s => sansAccentSite(s.nom)));
  dossiers.filter(d => d.association === a.nom && !deja.has(sansAccentSite(d.nom)))
    .forEach(d => { sites.push({ nom: d.nom, groupe: d.groupe || "" }); deja.add(sansAccentSite(d.nom)); });
  // Un même sous-service peut être écrit différemment selon la source
  // (ex. « Résidence » dans l'association, « RESIDENCE » dans une fiche de
  // site) : on les fusionne sous une seule orthographe (celle de l'association
  // en priorité) pour ne pas afficher deux fois le même choix.
  const graphie = new Map();
  [...a.sites, ...sites].forEach(s => { const k = sansAccentSite(s.groupe); if (k && !graphie.has(k)) graphie.set(k, s.groupe); });
  sites.forEach((s, i) => { if (s.groupe) sites[i] = { ...s, groupe: graphie.get(sansAccentSite(s.groupe)) }; });
  // Site « modèle » portant le nom de son groupe (ex. « Résidence ») : masqué dès que de vraies résidences existent.
  const propres = sites.filter(s => !(s.groupe && sansAccentSite(s.nom) === sansAccentSite(s.groupe) && sites.some(x => x !== s && x.groupe === s.groupe)));
  propres.sort((x, y) => String(x.nom).localeCompare(String(y.nom), "fr", { numeric: true }));
  return { ...a, sites: propres };
}

// Rafraîchit l'écran quand la liste des interventions en attente change.
window.addEventListener("interventions-attente", () => { if (mountedContainer && document.contains(mountedContainer) && ui.subtab === "interventions") renderAll(); });

// ----- Appui technique -----
// Relit les horaires saisis dans les lignes d'appui (sélecteurs heure/min).
function syncAppuis() {
  (ui.form.appuis || []).forEach((a, k) => {
    const d = document.getElementById(`f-appui-debut-${k}`), f = document.getElementById(`f-appui-fin-${k}`);
    if (d) a.heureDebut = d.value || ""; if (f) a.heureFin = f.value || "";
  });
}
function appuisPropres() {
  syncAppuis();
  return (ui.form.appuis || []).filter(a => a.personne).map(a => {
    const dep = a.mode === "deplacement";
    return { personne: a.personne, mode: dep ? "deplacement" : "telephone",
      heureDebut: dep ? (a.heureDebut || "") : "", heureFin: dep ? (a.heureFin || "") : "",
      interventionId: dep ? (a.interventionId || "") : "" };
  });
}
// Un appui SUR PLACE = une intervention à part entière au nom du collègue
// (ses heures, heures de nuit, prime dimanche et déplacement comptent comme
// pour n'importe quelle intervention), rattachée à l'intervention principale.
async function enregistrerAppuisDeplacement(principal, p, appuisAvant) {
  const appuis = p.appuis || [];
  const gardes = new Set(appuis.map(a => a.interventionId).filter(Boolean));
  // Appui retiré ou repassé en téléphone : son intervention part à la corbeille.
  for (const a of appuisAvant) if (a.interventionId && !gardes.has(a.interventionId)) await envoyerInterventionCorbeille(a.interventionId);
  let modifie = false;
  for (const a of appuis) {
    if (a.mode !== "deplacement") continue;
    const heures = dureeHeures(a.heureDebut, a.heureFin);
    const lie = {
      date: p.date, technicien: a.personne, association: p.association, groupe: p.groupe, site: p.site, type: p.type,
      heureDebut: a.heureDebut, heureFin: a.heureFin, heures: heures || 0,
      heuresNuit: heuresDeNuit(a.heureDebut, a.heureFin), primeDimanche: estDimanche(p.date) ? PRIME_DIMANCHE : 0,
      sansDeplacement: false, horairesACompleter: !(heures > 0),
      technicienUid: state.coordonnees?.[a.personne]?.uid || "",
      appelN1: false, n1Contacte: "", motifAppelN1: "", decisionN1: "",
      appuiDeId: principal.id, appuiDeNumero: principal.numero || "",
    };
    if (a.interventionId && state.interventions.some(x => x.id === a.interventionId)) {
      await updateIntervention(a.interventionId, lie);
    } else {
      const r = await addIntervention({ ...lie, description: "", compteRendu: `Appui technique sur place — intervention ${principal.numero || ""}`.trim(), photos: [],
        createdBy: mountedUser.uid, createdByName: mountedUser.nom || mountedUser.email });
      a.interventionId = r.id; modifie = true;
    }
  }
  if (modifie) await updateIntervention(principal.id, { appuis });
}

function renderInterventions(container, perms) {
  // Arrivée depuis le bandeau jaune de l'accueil : ouvre directement le
  // formulaire « Compléter mes horaires » de cette intervention.
  let defilerVersCompleter = false;
  if (window.ouvrirCompleterId && state.interventions.some(x => x.id === window.ouvrirCompleterId)) {
    ui.completerId = window.ouvrirCompleterId; window.ouvrirCompleterId = null; defilerVersCompleter = true; if (perms.canLogIntervention) ui.ivOnglet = "mes";
  }
  // Arrivée depuis l'alerte « clôture du mois » de l'accueil (admins).
  if (!ui.editingId && ui.form.heureAppel === undefined) ui.form.heureAppel = "";
  const intervenants = [...state.people.n1, ...state.people.n2];
  const sorted = [...state.interventions].sort((a, b) => (a.date < b.date ? 1 : -1));
  // Détection des N° d'intervention en double (ex. INT-00013 attribué deux
  // fois) : ça n'arrive plus tout seul depuis le contrôle d'unicité ajouté
  // sur la correction manuelle Super Admin, mais on continue de le signaler
  // clairement s'il en reste (données déjà en double avant ce correctif).
  const compteNumeros = {};
  sorted.forEach(i => { if (i.numero) compteNumeros[i.numero] = (compteNumeros[i.numero] || 0) + 1; });
  const numerosEnDouble = Object.keys(compteNumeros).filter(n => compteNumeros[n] > 1);
  const isLockedTech = perms.isTech && !perms.isEditor;

  const currentAssoc = associationEffective(ui.form.association);
  const groupesDispo = currentAssoc ? [...new Set(currentAssoc.sites.filter(s => s.groupe).map(s => s.groupe))] : [];
  const hasSansGroupe = currentAssoc ? currentAssoc.sites.some(s => !s.groupe) : false;
  const assocSelected = currentAssoc ? { groupes: groupesDispo, hasOnlyGrouped: groupesDispo.length > 0 && !hasSansGroupe } : null;
  const sitesForSiteSelect = currentAssoc
    ? currentAssoc.sites.filter(s => ui.form.groupe ? s.groupe === ui.form.groupe : !s.groupe)
    : [];

  const aCompleter = state.interventions.filter(i => i.horairesACompleter && !i.sansDeplacement && !i.supprimeLe && (perms.isEditor || estMonIntervention(i)));
  // Intervention à compléter sans compte relié (sinon le technicien ne peut pas l'enregistrer) : on le pose.
  if (perms.isEditor && !mountedUser.apercu) aCompleter.forEach(i => { const u = !i.technicienUid && uidDePersonne(i.technicien); if (u && !uidPose.has(i.id)) { uidPose.add(i.id); updateIntervention(i.id, { technicienUid: u }).catch(e => console.warn("technicienUid", e)); } });
  const mesACompleter = aCompleter.filter(estMonIntervention);
  // ----- Deux onglets : « Mes interventions » (saisie + les miennes) et
  // « Interventions réalisées » (historique complet, filtres, relevé). -----
  if (!ui.ivOnglet) ui.ivOnglet = perms.canLogIntervention ? "mes" : "realisees";
  if (!perms.canLogIntervention) ui.ivOnglet = "realisees";
  if (!ui.ivFiltre) ui.ivFiltre = { q: "", tech: "", type: "", periode: "tout" };
  const fl = ui.ivFiltre;
  const moiUid = mountedUser?.uid;
  const mesInterv = sorted.filter(i => estMonIntervention(i) || (moiUid && i.createdBy === moiUid));
  const debutPeriode = (() => {
    const t = new Date();
    if (fl.periode === "mois") return dateKey(new Date(t.getFullYear(), t.getMonth(), 1));
    if (fl.periode === "3mois") return dateKey(new Date(t.getFullYear(), t.getMonth() - 2, 1));
    if (fl.periode === "scolaire") return dateKey(new Date(t.getMonth() >= 8 ? t.getFullYear() : t.getFullYear() - 1, 8, 1));
    return "";
  })();
  const normQ = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const q = normQ(fl.q.trim());
  // Les tournées / passages programmés (récurrences du planning) ne sont pas des interventions d'astreinte :
  // masqués par défaut (bouton « Tournées » pour les voir), et jamais les jours à venir (ce n'est pas réalisé).
  const aujIv = dateKey(new Date());
  const estTournee = (i) => !!i.recurrenceId;
  const nbTournees = sorted.filter(i => estTournee(i) && (i.date || "") <= aujIv).length;
  const filtrees = sorted.filter(i =>
    (i.date || "") <= aujIv &&
    (fl.tournees || !estTournee(i)) &&
    (!fl.tech || (fl.tech === "__aucun" ? !i.technicien : i.technicien === fl.tech)) &&
    (!fl.type || (i.type || "") === fl.type) &&
    (!debutPeriode || (i.date || "") >= debutPeriode) &&
    (!q || normQ([i.numero, i.ancienNumero, i.site, i.association, i.groupe, i.technicien, i.type, i.description, i.motifAppelN1, i.decisionN1, i.compteRendu].join(" ")).includes(q)));
  const typesDispo = [...new Set(sorted.map(i => i.type).filter(Boolean))].sort((a, b) => a.localeCompare(b, "fr"));
  const somme = (l, k) => l.reduce((t, i) => t + (parseFloat(i[k]) || 0), 0);
  const MOIS_FR = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];

  const carteHTML = (i, avecCompleter) => {
    const canDelete = perms.isEditor || i.createdBy === mountedUser.uid;
    const repos = analyseReposIntervention(i, state.interventions);
    const enDouble = i.numero && numerosEnDouble.includes(i.numero);
    const d = new Date(i.date);
    const jour = d.toLocaleDateString("fr-FR", { weekday: "short" }).replace(".", "");
    const couleur = i.technicien ? colorForPerson(i.technicien, state.people) : "#8A93A3";
    const aCompl = i.horairesACompleter && !i.sansDeplacement;
    const h = parseFloat(i.heures) || 0;
    const reposHTML = repos && (repos.decalageNecessaire || repos.violee) ? `
      <span class="iv-repos ${repos.violee ? "viole" : ""}" title="Repos quotidien de 11h consécutives (art. L3121-10 du Code du travail) — calcul indicatif">
        ${repos.violee ? "⚠️ Repos 11 h non respecté —" : "🛌 Reprise à partir du"} <b>${fmtHeureJour(repos.reposJusqua)}</b>
      </span>` : "";
    return `
    <article class="ivc ${enDouble ? "double" : ""} ${aCompl ? "a-completer" : ""} ${i.sansDeplacement ? "tel" : ""}" data-id="${i.id}" style="--ivc:${couleur}">
      <div class="ivc-tete">
        <span class="ivc-date"><b>${esc(jour)} ${d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })}</b><small>${d.getFullYear()}</small></span>
        <span class="iv-numero ${enDouble ? "double" : ""}"${i.ancienNumero && i.ancienNumero !== i.numero ? ` title="Ancien N° ${esc(i.ancienNumero)}"` : ""}>${esc(i.numero || "—")}</span>${i.ancienNumero && i.ancienNumero !== i.numero ? `<small class="iv-ancien" style="opacity:.6;font-size:10px">anc. ${esc(i.ancienNumero)}</small>` : ""}${enDouble ? `<span title="Numéro attribué à plusieurs interventions">⚠️</span>` : ""}
        <span class="ivc-badges">
          ${i.sansDeplacement ? `<span class="ivc-b gris">📞 Par téléphone</span>` : `<span class="ivc-b bleu">🚗 Sur place</span>`}
          ${aCompl ? `<span class="ivc-b orange">🕒 Horaires à compléter</span>` : ""}
          ${i.appelOrigineNumero ? `<span class="ivc-b bleu" title="Déplacement faisant suite à un appel">↪ suite ${esc(i.appelOrigineNumero)}</span>` : ""}
          ${i.appuiDeId ? `<span class="ivc-b bleu" title="Appui technique sur une autre intervention">🤝 appui ${esc(i.appuiDeNumero || "")}</span>` : ""}
          ${perms.isEditor && i.transmis ? `<span class="ivc-b vert">✓ Transmis</span>` : ""}
        </span>
        <span class="ivc-duree">${h > 0 ? `<b>${fmtDureeH(h)}</b>` : `<b class="muet">${i.sansDeplacement ? "Appel" : "—"}</b>`}${i.heureDebut || i.heureFin ? `<small>${esc(i.heureDebut || "?")} → ${esc(i.heureFin || "?")}</small>` : ""}</span>
      </div>
      <div class="ivc-corps">
        <div class="ivc-lieu"><b>${esc(nomPropre(i.site) || "Site non précisé")}</b>${i.association ? `<small>${esc([i.association, i.groupe].filter(Boolean).join(" · "))}</small>` : ""}</div>
        <div class="ivc-qui">${i.technicien ? `<span class="iv-qui"><i style="background:${couleur}">${esc(initials(i.technicien))}</i>${esc(i.technicien)}</span>` : `<span class="iv-muet">Pas de technicien</span>`}${i.type ? `<span class="iv-type">${esc(i.type)}</span>` : ""}</div>
      </div>
      ${i.appelN1 ? `<div class="ivc-appel"><span>📞 Appel N1 · <b>${esc(i.n1Contacte || "—")}</b>${i.heureAppel ? ` · ${esc(i.heureAppel)}` : ""}</span><p>${esc(i.motifAppelN1 || "")}${i.decisionN1 ? ` <em>→ ${esc(i.decisionN1)}</em>` : ""}</p></div>` : ""}
      ${(i.appuis || []).length ? `<div class="ivc-appuis">🤝 Appui technique : ${i.appuis.map(a => `<b>${esc(a.personne)}</b> <small>(${a.mode === "deplacement" ? `🚗 sur place${a.heureDebut || a.heureFin ? ` ${esc(a.heureDebut || "?")} → ${esc(a.heureFin || "?")}` : ""}` : "📞 téléphone"})</small>`).join(", ")}</div>` : ""}
      ${i.description ? `<p class="ivc-desc">${esc(i.description)}</p>` : ""}
      ${i.compteRendu ? `<details class="ivc-cr"><summary>📝 Compte rendu</summary><div>${esc(i.compteRendu).replace(/\n/g, "<br>")}</div></details>` : ""}
      ${reposHTML}
      <div class="ivc-pied">
        <span class="ivc-primes">
          ${i.heuresNuit > 0 ? `<span class="ivc-b nuit">🌙 ${fmtDureeH(i.heuresNuit)} de nuit</span>` : ""}
          ${i.primeDimanche > 0 ? `<span class="ivc-b dim">🌞 Dimanche +${i.primeDimanche} €</span>` : ""}
          ${(i.photos || []).length ? `<button class="ivc-b photo" data-voir-photos-interv="${i.id}">📷 ${i.photos.length} photo${i.photos.length > 1 ? "s" : ""}</button>` : ""}
          ${perms.isEditor && i.transmis && mountedUser.role === "super_admin" ? `<button class="ivc-b" data-remettre-attente="${i.id}">🔓 Débloquer</button>` : ""}
        </span>
        <div class="iv-actions">${aCompl && (perms.isEditor || estMonIntervention(i)) && (!perms.lectureSeule || estMonIntervention(i)) ? `<button class="iv-completer-btn" data-completer="${i.id}" title="Saisir l'heure de départ et de retour">🕒 Compléter</button>` : ""}${i.sansDeplacement && perms.canLogIntervention && !state.interventions.some(x => x.appelOrigineId === i.id) ? `<button class="iv-suite-btn" data-creer-deplacement="${i.id}" title="Créer l'intervention sur place qui fait suite à cet appel">🚗 Déplacement</button>` : ""}${canDelete ? `<button class="iv-ico" data-edit="${i.id}" title="Modifier">✏️</button>` : ""}${perms.isEditor ? `<button class="iv-ico" data-note-frais-ligne="${i.id}" title="Note de frais du mois">🖨️</button>` : ""}${canDelete ? `<button class="iv-ico danger" data-del="${i.id}" title="Supprimer">🗑️</button>` : ""}</div>
      </div>
    </article>
    ${ui.noteFraisPreview && ui.noteFraisPreview.declencheePar === i.id ? renderApercuNoteFrais() : ""}
    ${avecCompleter && ui.completerId === i.id ? completerHorairesHTML(i) : ""}`;
  };
  const listeParMois = (liste, avecCompleter) => {
    if (!liste.length) return `<div class="ivc-vide">Aucune intervention${fl.q || fl.tech || fl.type || fl.periode !== "tout" ? " pour ces filtres" : ""}.</div>`;
    const groupes = [];
    liste.forEach(i => { const k = (i.date || "").slice(0, 7); const g = groupes[groupes.length - 1]; if (g && g.k === k) g.l.push(i); else groupes.push({ k, l: [i] }); });
    return groupes.map(g => {
      const [a, m] = g.k.split("-");
      return `<div class="ivc-mois"><h4>${MOIS_FR[parseInt(m, 10) - 1] || ""} ${a}</h4><span>${g.l.length} intervention${g.l.length > 1 ? "s" : ""} · ${fmtDureeH(somme(g.l, "heures"))}</span></div>
      <div class="ivc-liste">${g.l.map(i => carteHTML(i, avecCompleter)).join("")}</div>`;
    }).join("");
  };
  const completerHorsListe = ui.completerId && state.interventions.find(x => x.id === ui.completerId);

  const rappelHTML = `      ${aCompleter.length ? `
      <div class="iv-rappel">
        <span class="iv-rappel-ico">🕒</span>
        <div><b>${mesACompleter.length ? `Tu as ${mesACompleter.length} intervention${mesACompleter.length > 1 ? "s" : ""} dont les horaires sont à compléter` : `${aCompleter.length} intervention${aCompleter.length > 1 ? "s" : ""} en attente des horaires du technicien`}</b>
        <small>Heure de départ et de retour à saisir au retour (repos de 11h). Clique sur « 🕒 Compléter » sur la ligne.</small></div>
        ${aCompleter.length ? `<button class="iv-completer-btn" data-completer="${(mesACompleter[0] || aCompleter[0]).id}">🕒 Compléter ${mesACompleter.length ? "maintenant" : "la plus ancienne"}</button>` : ""}
      </div>` : ""}
`;
  const lieuN1HTML = `
        <div class="iv-n1-lieu iv-n1-plein">
          <label>Association
            <select id="f-association">
              <option value="">— Choisir —</option>
              ${state.associations.map(a => `<option value="${esc(a.nom)}" ${ui.form.association === a.nom ? 'selected' : ''}>${esc(a.nom)}</option>`).join("")}
            </select>
          </label>
          ${groupesDispo.length > 0 ? `
          <label>Sous-service
            <select id="f-groupe">
              ${hasSansGroupe ? `<option value="" ${!ui.form.groupe ? 'selected' : ''}>— Aucun —</option>` : `<option value="">— Choisir —</option>`}
              ${groupesDispo.map(g => `<option value="${esc(g)}" ${ui.form.groupe === g ? 'selected' : ''}>${esc(g)}</option>`).join("")}
            </select>
          </label>` : ""}
          <label>Site
            <select id="f-site" ${(!ui.form.association || (assocSelected?.groupes.length && !ui.form.groupe && assocSelected?.hasOnlyGrouped)) ? 'disabled' : ''}>
              <option value="">— Choisir —</option>
              ${sitesForSiteSelect.map(s => `<option value="${esc(s.nom)}" ${ui.form.site === s.nom ? 'selected' : ''}>${esc(s.nom)}</option>`).join("")}
            </select>
          </label>
        </div>`;
  const formHTML = `      ${perms.canLogIntervention ? `
      <div class="form-card iv-carte">
        <div class="iv-tete">
          <h3>${ui.editingId ? `✏️ Modifier l'intervention <span class="iv-num">${esc(ui.form.numero || "")}</span>` : "🔧 Nouvelle intervention"}</h3>
          <span class="iv-sous">Astreinte · dépannage</span>
        </div>
        <div class="iv-section">📞 L'appel reçu par le cadre d'astreinte</div>
        <div class="form-grid iv-grille iv-grille-h">
          <label>Date<input type="date" id="f-date" value="${esc(ui.form.date)}"></label>
          ${ui.editingId && mountedUser.role === "super_admin" ? `
          <label>N° d'intervention (Super Admin)<input id="f-numero" value="${esc(ui.form.numero || "")}" placeholder="INT-00042" style="font-family:ui-monospace,monospace"></label>` : ""}
        </div>
        ${ui.form.appelOrigineNumero ? `<div class="iv-suite">↪ Déplacement faisant suite à l'appel <b>${esc(ui.form.appelOrigineNumero)}</b> <button type="button" class="nav-btn" id="f-suite-annuler" style="padding:2px 8px;font-size:11px">✕</button></div>` : ""}
        <div id="interv-n1-zone">${appelN1HTML(lieuN1HTML)}</div>
        <div class="iv-question">Comment la demande a-t-elle été traitée ?</div>
        <div class="iv-mode">
          <button type="button" class="iv-mode-btn ${ui.form.sansDeplacement === true ? "actif" : ""}" data-iv-mode="appel">
            <span class="iv-mode-ico">📞</span><span><b>Réglé par téléphone</b><small>Sans déplacement · pas de prime dimanche</small></span>
          </button>
          <button type="button" class="iv-mode-btn ${ui.form.sansDeplacement === false ? "actif" : ""}" data-iv-mode="deplacement">
            <span class="iv-mode-ico">🚗</span><span><b>Déplacement sur place</b><small>Le technicien s'est rendu sur le site</small></span>
          </button>
        </div>
        <div class="iv-section">Qui, quoi</div>
        <div class="form-grid iv-grille">
          <label>Technicien
            ${isLockedTech
              ? `<input value="${esc(ui.form.technicien)}" disabled>`
              : `<select id="f-tech"><option value="" ${!ui.form.technicien ? 'selected' : ''}>${ui.form.sansDeplacement === true ? "— Aucun (réglé par le N1) —" : "— Choisir le technicien —"}</option>${intervenants.map(t => `<option value="${esc(t)}" ${ui.form.technicien === t ? 'selected' : ''}>${esc(t)}</option>`).join("")}</select>`}
          </label>
          <label>Type<input id="f-type" list="types" value="${esc(ui.form.type)}" placeholder="ex. Plomberie"><datalist id="types">${TYPE_SUGGESTIONS.map(t => `<option value="${esc(t)}">`).join("")}</datalist></label>
        </div>
        <div class="iv-section">Appui technique <small>(optionnel — un collègue en renfort)</small></div>
        <div class="iv-appuis">
          ${(ui.form.appuis || []).map((a, k) => `
          <div class="iv-appui">
            <select data-appui-personne="${k}">
              <option value="">— Qui a aidé ? —</option>
              ${[...new Set([...state.people.n1, ...state.people.n2])].filter(n => n !== ui.form.technicien).map(n => `<option value="${esc(n)}" ${a.personne === n ? "selected" : ""}>${esc(n)}</option>`).join("")}
            </select>
            <div class="iv-appui-mode">
              <button type="button" class="${a.mode !== "deplacement" ? "actif" : ""}" data-appui-mode="${k}" data-mode="telephone">📞 Téléphone</button>
              <button type="button" class="${a.mode === "deplacement" ? "actif" : ""}" data-appui-mode="${k}" data-mode="deplacement">🚗 Sur place</button>
            </div>
            <button type="button" class="iv-appui-suppr" data-appui-suppr="${k}" title="Retirer">✕</button>
            ${a.mode === "deplacement" ? `<div class="iv-appui-heures">
              ${champHeureHTML(`f-appui-debut-${k}`, "Départ", a.heureDebut || "")}
              ${champHeureHTML(`f-appui-fin-${k}`, "Retour", a.heureFin || "")}
              <small>Crée une intervention à son nom (heures, nuit, dimanche, déplacement) — peut rester vide : il complètera à son retour.</small>
            </div>` : ""}
          </div>`).join("")}
          <button type="button" class="nav-btn iv-appui-ajout" id="f-appui-ajout">➕ Ajouter un appui technique</button>
        </div>
        <div class="iv-section">Horaires ${ui.form.sansDeplacement === false && mountedUser.role !== "technicien" ? `<small>— peut rester vide : le technicien les complètera à son retour</small>` : ""}</div>
        <div class="form-grid iv-grille iv-grille-h">
          ${champHeureHTML("f-heure-debut", "Heure de départ", ui.form.heureDebut)}
          ${champHeureHTML("f-heure-fin", "Heure de retour", ui.form.heureFin)}
          <label>Heures<input type="number" step="0.25" min="0" inputmode="decimal" id="f-heures" value="${esc(ui.form.heures)}" placeholder="calcul auto"></label>
        </div>
        <div class="iv-total" id="f-total">${ui.form.heures ? `⏱️ Total : <b>${fmtDureeH(parseFloat(ui.form.heures))}</b>` : ""}</div>
        <div class="iv-cr">
          <div class="iv-cr-tete">
            <span>📝 Compte rendu</span>
            <button type="button" class="iv-ia" id="f-ia">✨ Rédiger avec l'IA</button>
          </div>
          <textarea id="f-cr" rows="4" placeholder="Tape (ou dicte) en vrac ce qui a été constaté et fait, puis ✨ Rédiger avec l'IA pour le mettre au propre.">${esc(ui.form.compteRendu || "")}</textarea>
          <div id="f-ia-statut" class="iv-ia-statut"></div>
        </div>
        <div class="iv-section">Photos du dépannage <small>(optionnel)</small></div>
        <div id="interv-photo-zone">${interventionPhotosHTML()}</div>
        <div class="iv-pied">
          <div id="interv-nuit-indicator">${nuitIndicatorHTML()}</div>
          <div class="iv-boutons">
            ${ui.editingId ? `<button class="nav-btn" id="cancel-edit">✕ Annuler</button>` : ""}
            <button class="add-btn" id="add-interv">${ui.editingId ? "💾 Enregistrer les modifications" : "➕ Ajouter l'intervention"}</button>
          </div>
        </div>
        <div id="interv-status" style="margin-top:8px;font-size:12px;text-align:right"></div>
      </div>` : ""}

`;
  const releveHTML = `      ${perms.isEditor ? `
      <div class="form-card iv-carte">
        <div class="iv-tete"><h3>📄 Relevé d'heures supplémentaires</h3><span class="iv-sous">Document à transmettre au manager</span></div>
        <div class="form-grid iv-grille">
          <label>Intervenant<select id="doc-person"><option value="Tous" ${ui.docForm.person === 'Tous' ? 'selected' : ''}>Tous</option>${intervenants.map(t => `<option value="${esc(t)}" ${ui.docForm.person === t ? 'selected' : ''}>${esc(t)}</option>`).join("")}</select></label>
          <label>Du<input type="date" id="doc-start" value="${esc(ui.docForm.start)}"></label>
          <label>Au<input type="date" id="doc-end" value="${esc(ui.docForm.end)}"></label>
        </div>
        <div class="iv-pied">
          <div class="iv-chips">
            <button class="iv-chip" data-period="mois">Ce mois-ci</button>
            <button class="iv-chip" data-period="3mois">3 derniers mois</button>
            <button class="iv-chip" data-period="annee">Année en cours</button>
            <button class="iv-chip" data-period="scolaire">Année scolaire</button>
            <button class="iv-chip" data-period="tout">Tout</button>
          </div>
          <button class="add-btn" id="doc-generate">📄 Générer le document</button>
        </div>
      </div>
      ${ui.docForm.generated ? renderDocPreview() : ""}
      ` : ""}

`;
  const doublonsHTML = `      ${numerosEnDouble.length > 0 && perms.isEditor ? `
      <div class="form-card" style="border:1px solid var(--red);background:rgba(230,80,80,.08)">
        <p style="margin:0;font-size:12px;color:var(--red)">⚠️ <b>${numerosEnDouble.length} numéro${numerosEnDouble.length > 1 ? "s" : ""} d'intervention en double</b> : ${numerosEnDouble.map(esc).join(", ")}. Les lignes concernées sont surlignées ci-dessous. Ouvre l'une des deux interventions (✏️) et attribue-lui un numéro libre via le champ "N° d'intervention (Super Admin)".</p>
      </div>` : ""}
`;
  const onglets = `
      <div class="ivo-onglets" role="tablist">
        ${perms.canLogIntervention ? `<button class="ivo-onglet ${ui.ivOnglet === "mes" ? "actif" : ""}" data-iv-onglet="mes" role="tab"><span class="ivo-ico">➕</span> <span class="ivo-l">Nouvelle intervention</span><span class="ivo-c">Saisir</span>${mesACompleter.length ? `<i class="ivo-pastille" title="Horaires à compléter">${mesACompleter.length}</i>` : ""}</button>` : ""}
        <button class="ivo-onglet ${ui.ivOnglet === "realisees" ? "actif" : ""}" data-iv-onglet="realisees" role="tab"><span class="ivo-ico">🗂️</span> <span class="ivo-l">Interventions réalisées</span><span class="ivo-c">Réalisées</span> <em>${sorted.filter(i => !i.recurrenceId && (i.date || "") <= aujIv).length}</em></button>
      </div>`;
  const vueMes = `
      ${rappelHTML}
      ${completerHorsListe ? completerHorairesHTML(completerHorsListe) : ""}
      ${formHTML}
`;
  const clotureHTML = perms.isEditor ? `<button class="clo-entree" data-aller-cloture>💶 <b>Clôture du mois & notes de frais</b><span>Relevés d'heures, remboursements km, archive : onglet « Clôture & frais »</span><em>Ouvrir ›</em></button>` : "";
  const vueRealisees = `
      ${clotureHTML}
      <div class="ivf">
        <label class="ivf-recherche"><span>🔎</span><input id="ivf-q" type="search" placeholder="Rechercher : site, N°, technicien, motif…" value="${esc(fl.q)}"></label>
        <select id="ivf-tech"><option value="">Tous les intervenants</option>${intervenants.map(t => `<option value="${esc(t)}" ${fl.tech === t ? "selected" : ""}>${esc(t)}</option>`).join("")}<option value="__aucun" ${fl.tech === "__aucun" ? "selected" : ""}>Sans technicien (téléphone)</option></select>
        <select id="ivf-type"><option value="">Tous les types</option>${typesDispo.map(t => `<option value="${esc(t)}" ${fl.type === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
        <div class="ivf-periodes">${[["mois", "Ce mois"], ["3mois", "3 mois"], ["scolaire", "Année scolaire"], ["tout", "Tout"]].map(([k, l]) => `<button class="ivf-p ${fl.periode === k ? "actif" : ""}" data-ivf-periode="${k}">${l}</button>`).join("")}</div>
        ${nbTournees ? `<button class="ivf-p ${fl.tournees ? "actif" : ""}" data-ivf-tournees title="Tournées hebdomadaires du planning (pas des interventions d'astreinte)">🔁 Tournées ${fl.tournees ? "affichées" : "masquées"} (${nbTournees})</button>` : ""}
      </div>
      <div class="ivk">
        <div class="ivk-t"><b>${filtrees.length}</b><span>interventions</span></div>
        <div class="ivk-t"><b>${fmtDureeH(somme(filtrees, "heures"))}</b><span>heures au total</span></div>
        <div class="ivk-t nuit"><b>${fmtDureeH(somme(filtrees, "heuresNuit"))}</b><span>dont de nuit</span></div>
        <div class="ivk-t"><b>${filtrees.filter(i => i.sansDeplacement).length}</b><span>réglées par téléphone</span></div>
        <div class="ivk-t dim"><b>${somme(filtrees, "primeDimanche")} €</b><span>primes dimanche</span></div>
      </div>
      ${doublonsHTML}
      ${!perms.canLogIntervention ? rappelHTML : ""}
      ${!perms.canLogIntervention && completerHorsListe && !filtrees.includes(completerHorsListe) ? completerHorairesHTML(completerHorsListe) : ""}
      ${listeParMois(filtrees, true)}
      ${releveHTML}`;
  // Interventions gardées sur l'appareil (quota / réseau) en attente d'envoi.
  const attente = listerAttente();
  const attenteHTML = attente.length ? `<div class="form-card iv-attente">
      <div class="iv-attente-tete">💾 <b>${attente.length} intervention${attente.length > 1 ? "s" : ""} gardée${attente.length > 1 ? "s" : ""} sur cet appareil</b>
        <span>pas encore envoyée${attente.length > 1 ? "s" : ""} (quota Firebase ou réseau) — envoi automatique dès que possible</span>
        <button type="button" class="add-btn" id="iv-attente-envoyer">📤 Envoyer maintenant</button></div>
      <ul>${attente.map(a => `<li>${esc(a.payload?.date ? a.payload.date.split("-").reverse().join("/") : "")} · ${esc(a.payload?.technicien || "")} · ${esc(a.payload?.site || a.payload?.association || "")}${a.type === "update" ? " (modification)" : ""}</li>`).join("")}</ul>
    </div>` : "";
  container.innerHTML = `
    <div class="stack iv-v3">
      ${attenteHTML}
      ${onglets}
      ${ui.ivOnglet === "mes" ? vueMes : vueRealisees}
    </div>
  `;
  document.getElementById("iv-attente-envoyer")?.addEventListener("click", async (e) => {
    e.target.disabled = true; e.target.textContent = "⏳ Envoi…";
    const n = await envoyerAttente();
    if (!n) window.toast?.("Toujours impossible d'envoyer (quota Firebase du jour ou réseau). Nouvel essai automatique dans quelques minutes.");
    renderAll();
  });

  container.querySelectorAll("[data-iv-onglet]").forEach(b => b.addEventListener("click", () => {
    ui.ivOnglet = b.dataset.ivOnglet; ui.completerId = null; renderAll();
    requestAnimationFrame(() => document.querySelector(".ivo-onglets")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }));
  let ivfTimer = null;
  document.getElementById("ivf-q")?.addEventListener("input", (e) => {
    fl.q = e.target.value; clearTimeout(ivfTimer);
    ivfTimer = setTimeout(() => {
      renderAll();
      const el = document.getElementById("ivf-q"); if (el) { el.focus(); const n = el.value.length; try { el.setSelectionRange(n, n); } catch {} }
    }, 300);
  });
  document.getElementById("ivf-tech")?.addEventListener("change", (e) => { fl.tech = e.target.value; renderAll(); });
  document.getElementById("ivf-type")?.addEventListener("change", (e) => { fl.type = e.target.value; renderAll(); });
  container.querySelectorAll("[data-ivf-periode]").forEach(b => b.addEventListener("click", () => { fl.periode = b.dataset.ivfPeriode; renderAll(); }));
  container.querySelector("[data-ivf-tournees]")?.addEventListener("click", () => { fl.tournees = !fl.tournees; renderAll(); });

  if (perms.canLogIntervention) {
    try { attacherPhotosInterventionListeners(); } catch (e) { console.error(e); }
    try { attacherEcouteursAppelN1(); } catch (e) { console.error(e); }
    container.querySelectorAll("[data-iv-mode]").forEach(b => b.addEventListener("click", () => {
      ui.form.sansDeplacement = b.dataset.ivMode === "appel";
      container.querySelectorAll("[data-iv-mode]").forEach(x => x.classList.toggle("actif", x === b));
    }));
    document.getElementById("f-appui-ajout")?.addEventListener("click", () => { syncAppuis(); ui.form.appuis = [...(ui.form.appuis || []), { personne: "", mode: "telephone" }]; renderAll(); });
    container.querySelectorAll("[data-appui-personne]").forEach(el => el.addEventListener("change", () => { ui.form.appuis[+el.dataset.appuiPersonne].personne = el.value; }));
    container.querySelectorAll("[data-appui-mode]").forEach(b => b.addEventListener("click", () => {
      syncAppuis();
      ui.form.appuis[+b.dataset.appuiMode].mode = b.dataset.mode;
      renderAll();
    }));
    container.querySelectorAll("[data-appui-suppr]").forEach(b => b.addEventListener("click", () => { syncAppuis(); ui.form.appuis.splice(+b.dataset.appuiSuppr, 1); renderAll(); }));
    document.getElementById("f-suite-annuler")?.addEventListener("click", () => { ui.form.appelOrigineId = ""; ui.form.appelOrigineNumero = ""; renderAll(); });
    document.getElementById("f-cr")?.addEventListener("input", (e) => { ui.form.compteRendu = e.target.value; });
    document.getElementById("f-ia")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget, statut = document.getElementById("f-ia-statut");
      ui.form.description = document.getElementById("f-desc")?.value ?? ui.form.description;
      if (!ui.form.description && !ui.form.type && !ui.form.compteRendu) { statut.innerHTML = `<span style="color:var(--red)">Écris d'abord quelques mots dans le compte rendu (ou le type d'intervention).</span>`; return; }
      btn.disabled = true; btn.textContent = "⏳ Rédaction…"; statut.textContent = "";
      window.__iaEnCours = true;
      try {
        const texte = await redigerCompteRendu({ ...ui.form, description: "" });
        ui.form.compteRendu = texte.replace(/\*\*/g, "");
        document.getElementById("f-cr").value = ui.form.compteRendu;
        statut.innerHTML = `<span style="color:var(--teal)">✓ Relis et corrige si besoin avant d'enregistrer.</span>`;
      } catch (err) {
        console.error("IA :", err);
        statut.innerHTML = `<span style="color:var(--red)">❌ ${esc(err.message || String(err))}</span>`;
      } finally {
        window.__iaEnCours = false;
        if (renderEnAttente) setTimeout(renderSiLibre, 80);
        const b2 = document.getElementById("f-ia"); if (b2) { b2.disabled = false; b2.textContent = "✨ Rédiger avec l'IA"; }
        const st2 = document.getElementById("f-ia-statut"); if (st2 && st2 !== statut) st2.innerHTML = statut.innerHTML;
      }
    });

    ["type", "heures", "desc"].forEach(field => {
      const el = document.getElementById("f-" + field); if (!el) return;
      el.addEventListener("input", () => { const key = field === "desc" ? "description" : field; ui.form[key] = el.value; });
    });
    document.getElementById("f-numero")?.addEventListener("input", (e) => { ui.form.numero = e.target.value; });
    document.getElementById("f-date")?.addEventListener("change", (e) => {
      // On accepte toujours ce qui est tapé, même une valeur intermédiaire
      // improbable en cours de frappe — la remettre de force à l'ancienne
      // valeur ici empêchait de taper une nouvelle date au clavier
      // (le champ se réinitialisait avant que l'année soit complète).
      // La vérification a lieu seulement au moment d'utiliser la date.
      ui.form.date = e.target.value;
      const indicator = document.getElementById("interv-nuit-indicator");
      if (indicator) indicator.innerHTML = nuitIndicatorHTML();
    });
    document.getElementById("f-association")?.addEventListener("change", (e) => {
      ui.form.association = e.target.value;
      ui.form.groupe = "";
      ui.form.site = "";
      renderAll();
    });
    document.getElementById("f-groupe")?.addEventListener("change", (e) => {
      ui.form.groupe = e.target.value;
      ui.form.site = "";
      renderAll();
    });
    document.getElementById("f-site")?.addEventListener("change", (e) => { ui.form.site = e.target.value; });
    if (!isLockedTech) {
      const techEl = document.getElementById("f-tech");
      if (techEl) ["input", "change"].forEach(ev => techEl.addEventListener(ev, () => { ui.form.technicien = techEl.value; }));
    }
    document.getElementById("add-interv")?.addEventListener("click", async () => {
      const statusEl = document.getElementById("interv-status");
      if (!isPlausibleDate(ui.form.date)) { statusEl.innerHTML = `<span style="color:var(--red)">La date saisie semble incorrecte (année incomplète) — vérifie et retape-la entièrement.</span>`; return; }
      if (ui.form.sansDeplacement !== true && ui.form.sansDeplacement !== false) {
        statusEl.innerHTML = `<span style="color:var(--red)">Choisis en haut : 📞 Appel seul ou 🚗 Déplacement sur site.</span>`;
        document.querySelector(".iv-mode")?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      // Tout appel passe par le cadre d'astreinte (N1) : qui l'a reçu et la
      // demande sont obligatoires ; le reste dépend du mode de traitement.
      const err = (m) => { statusEl.innerHTML = `<span style="color:var(--red)">${m}</span>`; };
      if (!ui.form.n1Contacte) { err("Indique le cadre d'astreinte (N1) qui a reçu l'appel."); document.getElementById("f-n1-contacte")?.focus(); return; }
      if (!ui.form.motifAppelN1) { err("Indique la demande de l'appelant."); document.getElementById("f-motif-n1")?.focus(); return; }
      if (ui.form.sansDeplacement === false) {
        if (!ui.form.technicien) return err("Choisis le technicien qui s'est déplacé.");
        if (!ui.form.association) return err("Choisis une association.");
        if (!ui.form.site) return err("Choisis un site.");
        if (!ui.form.type) return err("Indique un type d'intervention.");
      }
      ui.form.appelN1 = true;
      statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Enregistrement…</span>`;
      ui.form.heureDebut = document.getElementById("f-heure-debut")?.value ?? ui.form.heureDebut;
      ui.form.heureFin = document.getElementById("f-heure-fin")?.value ?? ui.form.heureFin;
      if (!(parseFloat(ui.form.heures) > 0)) { const d = dureeHeures(ui.form.heureDebut, ui.form.heureFin); if (d !== null) ui.form.heures = String(d); }
      const nuit = heuresDeNuit(ui.form.heureDebut, ui.form.heureFin);
      const dimanche = estDimanche(ui.form.date);
      // Prime dimanche uniquement s'il y a eu déplacement : pas pour une
      // astreinte traitée par téléphone / à distance, ni pour un simple
      // appel au N1 sans intervenant envoyé sur place.
      const sansDeplacement = ui.form.sansDeplacement === true;
      // Horaires laissés vides à la création par le cadre d'astreinte : le
      // technicien les complètera lui-même à son retour (repos 11h).
      const horairesACompleter = !sansDeplacement && (!ui.form.heureFin || !(parseFloat(ui.form.heures) > 0));
      const techUid = uidDePersonne(ui.form.technicien) || (mountedUser.role === "technicien" ? mountedUser.uid : "");
      const payload = {
        date: ui.form.date, technicien: ui.form.technicien, association: ui.form.association, groupe: ui.form.groupe, site: ui.form.site,
        type: ui.form.type, heures: parseFloat(ui.form.heures) || 0, description: ui.form.description,
        heureDebut: ui.form.heureDebut, heureFin: ui.form.heureFin,
        heuresNuit: nuit, primeDimanche: dimanche && !sansDeplacement ? PRIME_DIMANCHE : 0,
        sansDeplacement,
        compteRendu: (ui.form.compteRendu || "").trim(),
        appuis: appuisPropres(),
        horairesACompleter, technicienUid: techUid,
        heureAppel: ui.form.heureAppel || "", dureeAppelMin: parseFloat(ui.form.dureeAppelMin) || 0,
        appelOrigineId: ui.form.appelOrigineId || "", appelOrigineNumero: ui.form.appelOrigineNumero || "",
        photos: ui.form.photos || [],
        appelN1: ui.form.appelN1 || false, n1Contacte: ui.form.appelN1 ? ui.form.n1Contacte : "",
        motifAppelN1: ui.form.appelN1 ? ui.form.motifAppelN1 : "", decisionN1: ui.form.appelN1 ? ui.form.decisionN1 : "",
      };
      // Correction manuelle du numéro d'intervention (INT-00042), réservée
      // au Super Admin, en cas d'erreur de numérotation (doublon, décalage
      // après une purge, etc.) — uniquement lors d'une modification, jamais
      // à la création (le numéro est toujours généré automatiquement).
      if (ui.editingId && mountedUser.role === "super_admin" && ui.form.numero && ui.form.numero.trim()) {
        const numeroVoulu = ui.form.numero.trim();
        const collision = state.interventions.find(i => i.id !== ui.editingId && i.numero === numeroVoulu);
        if (collision) {
          statusEl.innerHTML = `<span style="color:var(--red)">❌ Le numéro ${esc(numeroVoulu)} est déjà utilisé par une autre intervention (${esc(collision.date || "?")} — ${esc(collision.site || collision.association || "?")}). Choisis un autre numéro.</span>`;
          return;
        }
        payload.numero = numeroVoulu;
      }
      const appuisAvant = ui.editingId ? (state.interventions.find(x => x.id === ui.editingId)?.appuis || []) : [];
      try {
        let principal;
        if (ui.editingId) {
          await updateIntervention(ui.editingId, payload);
          principal = { id: ui.editingId, numero: ui.form.numero || state.interventions.find(x => x.id === ui.editingId)?.numero || "" };
          ui.editingId = null;
        } else {
          principal = await addIntervention({ ...payload, createdBy: mountedUser.uid, createdByName: mountedUser.nom || mountedUser.email });
        }
        try { await enregistrerAppuisDeplacement(principal, payload, appuisAvant); }
        catch (e2) { console.error("appuis:", e2); window.toast?.("⚠️ Intervention enregistrée, mais l'appui sur place n'a pas pu être créé : " + (e2.message || e2)); }
        reinitialiserFormIntervention();
        renderAll();
      } catch (e) {
        // Quota / réseau : on ne perd rien, l'intervention est gardée sur l'appareil.
        if (estErreurTemporaire(e)) {
          mettreEnAttente(ui.editingId ? { type: "update", id: ui.editingId, payload } : { type: "add", payload: { ...payload, createdBy: mountedUser.uid, createdByName: mountedUser.nom || mountedUser.email } });
          ui.editingId = null;
          reinitialiserFormIntervention();
          renderAll();
          window.toast?.("💾 Intervention gardée sur cet appareil : elle sera envoyée automatiquement dès que possible.");
          return;
        }
        statusEl.innerHTML = `<span style="color:var(--red)">❌ Échec : ${esc(e.message || String(e))}</span>`;
      }
    });
    document.getElementById("cancel-edit")?.addEventListener("click", () => {
      ui.editingId = null;
      reinitialiserFormIntervention();
      renderAll();
    });
    container.querySelectorAll("[data-voir-photos-interv]").forEach(btn => btn.addEventListener("click", async () => {
      const i = state.interventions.find(x => x.id === btn.dataset.voirPhotosInterv);
      if (!i || !(i.photos || []).length) return;
      btn.disabled = true; const original = btn.textContent; btn.textContent = "⏳";
      try {
        const urls = await Promise.all(i.photos.map(p => p.itemId ? getImageDisplayUrl(p.itemId) : Promise.resolve(p.url)));
        const overlay = document.createElement("div");
        overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:2000;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:12px;padding:20px;overflow:auto;cursor:pointer";
        overlay.innerHTML = urls.map(u => `<img src="${esc(u)}" style="max-width:90vw;max-height:80vh;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.5)">`).join("");
        overlay.addEventListener("click", () => overlay.remove());
        document.body.appendChild(overlay);
      } catch (e) {
        window.toast("Impossible d'ouvrir les photos : " + (e.message || e));
      } finally {
        btn.disabled = false; btn.textContent = original;
      }
    }));
    container.querySelectorAll("[data-edit]").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = state.interventions.find(x => x.id === btn.dataset.edit);
        if (!i) return;
        ui.editingId = i.id;
        ui.ivOnglet = "mes";
        ui.form = {
          date: i.date, technicien: i.technicien, association: i.association || "", groupe: i.groupe || "",
          site: i.site, type: i.type, heures: String(i.heures), heureDebut: i.heureDebut || "", heureFin: i.heureFin || "", description: i.compteRendu ? (i.description || "") : "",
          photos: i.photos || [],
          appelN1: i.appelN1 || false, n1Contacte: i.n1Contacte || "", motifAppelN1: i.motifAppelN1 || "", decisionN1: i.decisionN1 || "",
          sansDeplacement: !!i.sansDeplacement,
          appuis: (i.appuis || []).map(a => ({ ...a })),
          compteRendu: i.compteRendu || i.description || "",
          appelOrigineId: i.appelOrigineId || "", appelOrigineNumero: i.appelOrigineNumero || "",
          heureAppel: i.heureAppel || "", dureeAppelMin: i.dureeAppelMin ? String(i.dureeAppelMin) : "",
          numero: i.numero || "",
        };
        renderAll();
        mountedContainer.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
    container.querySelectorAll("[data-del]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.del;
        const interv = state.interventions.find(i => i.id === id);
        const libelle = interv ? `l'intervention du ${new Date(interv.date).toLocaleDateString("fr-FR")} chez ${interv.site} (${interv.technicien})` : "cette intervention";
        if (!(await window.confirmDialog(`Mettre ${libelle} à la corbeille ? Récupérable pendant 60 jours dans Administration > Corbeille.`, { danger: true, texteValider: "Mettre à la corbeille" }))) return;
        const avant = state.interventions;
        state.interventions = state.interventions.filter(i => i.id !== id);
        renderAll();
        try { await envoyerInterventionCorbeille(id); window.toast?.("🗑️ Intervention mise à la corbeille"); }
        catch (e) {
          console.error("Suppression intervention :", e);
          state.interventions = avant; renderAll();
          alert("Suppression impossible : " + (e.message || e) + (String(e.code || e.message).includes("not-found") ? "\n(Cette ligne n'existe pas en base : c'est sans doute une occurrence générée par une récurrence du planning — supprime-la depuis la récurrence.)" : ""));
        }
      });
    });
    container.querySelectorAll("[data-completer]").forEach(btn => btn.addEventListener("click", () => {
      ui.completerId = ui.completerId === btn.dataset.completer ? null : btn.dataset.completer;
      renderAll();
      if (ui.completerId) requestAnimationFrame(() => document.querySelector(".iv-completer")?.scrollIntoView({ behavior: "smooth", block: "center" }));
    }));
    if (ui.completerId) {
      if (defilerVersCompleter) requestAnimationFrame(() => { document.querySelector(".iv-completer")?.scrollIntoView({ behavior: "smooth", block: "center" }); });
    }
    container.querySelectorAll("[data-creer-deplacement]").forEach(btn => btn.addEventListener("click", () => {
      const a = state.interventions.find(x => x.id === btn.dataset.creerDeplacement);
      if (!a) return;
      ui.editingId = null;
      ui.ivOnglet = "mes";
      reinitialiserFormIntervention();
      Object.assign(ui.form, {
        date: a.date, technicien: a.technicien || ui.form.technicien, association: a.association || "", groupe: a.groupe || "", site: a.site || "",
        type: a.type || "", description: "", compteRendu: `Suite appel ${a.numero || ""}${a.compteRendu || a.description ? ` : ${a.compteRendu || a.description}` : ""}`,
        sansDeplacement: false, appelOrigineId: a.id, appelOrigineNumero: a.numero || "",
      });
      renderAll();
      mountedContainer.scrollIntoView({ behavior: "smooth", block: "start" });
      window.toast?.("🚗 Formulaire pré-rempli : complète l'intervenant, les horaires et les heures.");
    }));
    container.querySelectorAll("[data-remettre-attente]").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!confirm("Remettre cette intervention en attente ? Elle ne sera plus comptée comme transmise (le relevé déjà validé n'est pas modifié).")) return;
        btn.disabled = true;
        try {
          await updateIntervention(btn.dataset.remettreAttente, { transmis: false });
        } catch (e) {
          window.toast("Échec : " + (e.message || e));
          btn.disabled = false;
        }
      });
    });
  }

  if (perms.isEditor) {
    document.getElementById("doc-person")?.addEventListener("change", (e) => { ui.docForm.person = e.target.value; if (ui.docForm.generated) { ui.docForm.generated = true; renderAll(); } });
    document.getElementById("doc-start")?.addEventListener("change", (e) => {
      // On n'empêche plus de taper, et on ne relance plus un rendu complet
      // ici : un renderAll() en cours de frappe recréait le champ et
      // coupait la saisie du clavier (ex. année tapée à moitié). La
      // validation et le re-rendu n'ont lieu qu'au clic sur "Générer le
      // document".
      ui.docForm.start = e.target.value;
    });
    document.getElementById("doc-end")?.addEventListener("change", (e) => {
      ui.docForm.end = e.target.value;
    });
    document.getElementById("doc-generate")?.addEventListener("click", () => {
      if (!isPlausibleDate(ui.docForm.start) || !isPlausibleDate(ui.docForm.end)) {
        window.toast("Une des dates saisies semble incorrecte (année incomplète) — vérifie et retape-la entièrement.");
        return;
      }
      ui.docForm.generated = true; renderAll();
    });
    container.querySelectorAll("[data-period]").forEach(btn => {
      btn.addEventListener("click", () => {
        const today = new Date();
        const iso = (d) => dateKey(d);
        if (btn.dataset.period === "mois") {
          ui.docForm.start = iso(new Date(today.getFullYear(), today.getMonth(), 1));
          ui.docForm.end = iso(today);
        } else if (btn.dataset.period === "3mois") {
          ui.docForm.start = iso(new Date(today.getFullYear(), today.getMonth() - 2, 1));
          ui.docForm.end = iso(today);
        } else if (btn.dataset.period === "annee") {
          ui.docForm.start = iso(new Date(today.getFullYear(), 0, 1));
          ui.docForm.end = iso(today);
        } else if (btn.dataset.period === "scolaire") {
          // Année scolaire : du 1er septembre au 31 août. Si on est avant
          // septembre, elle a commencé l'année civile précédente.
          const anneeDebut = today.getMonth() >= 8 ? today.getFullYear() : today.getFullYear() - 1;
          ui.docForm.start = iso(new Date(anneeDebut, 8, 1));
          ui.docForm.end = iso(today);
        } else if (btn.dataset.period === "tout") {
          const dates = state.interventions.map(i => i.date).sort();
          ui.docForm.start = dates[0] || iso(today);
          ui.docForm.end = iso(today);
        }
        ui.docForm.generated = true;
        renderAll();
      });
    });
    document.getElementById("doc-print")?.addEventListener("click", () => {
      imprimerFicheIsolee(document.getElementById("doc-print-fiche"));
    });
    document.getElementById("doc-close")?.addEventListener("click", () => { ui.docForm.generated = false; renderAll(); });
    document.getElementById("doc-valider")?.addEventListener("click", async () => {
      const statusEl = document.getElementById("doc-valid-status");
      statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Validation en cours…</span>`;
      try {
        const { n, total } = await validerReleve(ui.docForm.person, ui.docForm.start, ui.docForm.end);
        statusEl.innerHTML = `<span style="color:var(--teal)">✓ Relevé validé et archivé — ${n} intervention(s), ${total.toFixed(2)}h au total.</span>`;
      } catch (e) {
        statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(e.message || String(e))}</span>`;
      }
    });
    mountedContainer.querySelector("[data-aller-cloture]")?.addEventListener("click", () => { window.ouvrirSousOnglet = "cloture-frais"; window.__ouvrirCategorie?.("astreinte"); });
    mountedContainer.querySelectorAll("[data-note-frais-ligne]").forEach(btn => btn.addEventListener("click", () => {
      const interv = state.interventions.find(x => x.id === btn.dataset.noteFraisLigne);
      if (!interv) return;
      ouvrirApercuNoteFrais(interv.technicien, interv.date.slice(0, 7), interv.id);
    }));
    attacherApercuNoteFraisListeners();
  }
}

// =================================================================
// Synthèse
// =================================================================
function evolutionMensuelle(interventions, moisCount = 12) {
  const maintenant = new Date();
  const mois = [];
  for (let i = moisCount - 1; i >= 0; i--) {
    const d = new Date(maintenant.getFullYear(), maintenant.getMonth() - i, 1);
    mois.push({ cle: dateKey(d).slice(0, 7), label: d.toLocaleDateString("fr-FR", { month: "short", year: "2-digit" }) });
  }
  const parCle = {}; interventions.forEach(iv => { if (iv.date) { const cle = iv.date.slice(0, 7); parCle[cle] = (parCle[cle] || 0) + 1; } });
  return { labels: mois.map(m => m.label), valeurs: mois.map(m => parCle[m.cle] || 0) };
}

function detruireGraphiquesSynthese() {
  Object.values(graphiquesSynthese).forEach(c => c.destroy());
  graphiquesSynthese = {};
}

function renderSynthese(container) {
  detruireGraphiquesSynthese();
  // Astreinte seulement : les tournées et passages programmés du planning (récurrence, saisie depuis le
  // planning) ne sont pas des appels d'astreinte — même règle que les Statistiques.
  const toutes = state.interventions.filter(i => !i.supprimeLe && i.date && !i.recurrenceId && i.origine !== "planning");
  if (toutes.length === 0) { container.innerHTML = `<div class="stack"><p class="hint">Aucune donnée pour l'instant.</p></div>`; return; }
  if (!ui.synthN1) ui.synthN1 = "Tous";
  const auj = new Date();
  // Période : un mode (mois, année civile, année scolaire, tout, dates libres)
  // + des flèches ◀ ▶ pour avancer / reculer.
  if (!ui.synthMode) { ui.synthMode = "mois"; ui.synthMois = dateKey(auj).slice(0, 7); ui.synthAnnee = auj.getFullYear(); ui.synthScol = auj.getMonth() >= 8 ? auj.getFullYear() : auj.getFullYear() - 1; ui.synthDu = dateKey(new Date(auj.getFullYear(), auj.getMonth(), 1)); ui.synthAu = dateKey(auj); }
  const libMois = (cle) => { const [a, m] = cle.split("-").map(Number); const t = new Date(a, m - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }); return t.charAt(0).toUpperCase() + t.slice(1); };
  const premiere = toutes.map(i => i.date).sort()[0] || dateKey(auj);
  let debutPeriode, finPeriode, libellePeriode;
  if (ui.synthMode === "mois") { const [a, m] = ui.synthMois.split("-").map(Number); debutPeriode = `${ui.synthMois}-01`; finPeriode = dateKey(new Date(a, m, 0)); libellePeriode = libMois(ui.synthMois); }
  else if (ui.synthMode === "annee") { debutPeriode = `${ui.synthAnnee}-01-01`; finPeriode = `${ui.synthAnnee}-12-31`; libellePeriode = `Année ${ui.synthAnnee}`; }
  else if (ui.synthMode === "scolaire") { debutPeriode = `${ui.synthScol}-09-01`; finPeriode = `${ui.synthScol + 1}-08-31`; libellePeriode = `Année scolaire ${ui.synthScol}-${ui.synthScol + 1}`; }
  else if (ui.synthMode === "3mois") { debutPeriode = dateKey(new Date(auj.getFullYear(), auj.getMonth() - 2, 1)); finPeriode = dateKey(auj); libellePeriode = "3 derniers mois"; }
  else if (ui.synthMode === "perso") { debutPeriode = ui.synthDu; finPeriode = ui.synthAu; const moisEntiers = ui.synthDu.endsWith("-01") && ui.synthAu === dateKey(new Date(+ui.synthAu.slice(0, 4), +ui.synthAu.slice(5, 7), 0));
    libellePeriode = moisEntiers ? `De ${libMois(ui.synthDu.slice(0, 7)).toLowerCase()} à ${libMois(ui.synthAu.slice(0, 7)).toLowerCase()}` : `Du ${fmtShort(new Date(ui.synthDu + "T12:00"))} au ${fmtShort(new Date(ui.synthAu + "T12:00"))}`; }
  else { debutPeriode = premiere; finPeriode = dateKey(auj); libellePeriode = "Toute la période"; }
  if (finPeriode > dateKey(auj)) finPeriode = dateKey(auj);
  const sites = ["Tous", ...[...new Set(toutes.map(i => i.site).filter(Boolean))].sort()];
  const techs = ["Tous", ...[...new Set(toutes.map(i => i.technicien).filter(Boolean))].sort()];
  const n1s = ["Tous", ...[...new Set(toutes.map(i => i.n1Contacte).filter(Boolean))].sort()];
  const f = toutes.filter(i => i.date >= debutPeriode && i.date <= finPeriode
    && (ui.filterTech === "Tous" || i.technicien === ui.filterTech)
    && (ui.filterSite === "Tous" || i.site === ui.filterSite)
    && (ui.synthN1 === "Tous" || i.n1Contacte === ui.synthN1));

  // Un appel = une fiche qui n'est pas le déplacement « suite » d'un autre appel.
  const appels = f.filter(i => !i.appelOrigineId);
  const deplacements = f.filter(i => !i.sansDeplacement);
  const parTel = appels.filter(i => i.sansDeplacement && !f.some(x => x.appelOrigineId === i.id));
  const pct = (n, t) => t ? Math.round(n / t * 100) : 0;
  const hSite = deplacements.reduce((s, i) => s + (parseFloat(i.heures) || 0), 0);
  const hNuit = f.reduce((s, i) => s + (parseFloat(i.heuresNuit) || 0), 0);
  const primes = f.reduce((s, i) => s + (parseFloat(i.primeDimanche) || 0), 0);
  const minTel = f.reduce((s, i) => s + (parseFloat(i.dureeAppelMin) || 0), 0);
  const aCompleter = deplacements.filter(i => i.horairesACompleter).length;
  const hm = t => { if (!t) return null; const [h, m] = t.split(":").map(Number); return h * 60 + (m || 0); };
  const delais = deplacements.map(i => {
    const origine = i.appelOrigineId ? toutes.find(x => x.id === i.appelOrigineId) : i;
    const a = hm(origine?.heureAppel), d = hm(i.heureDebut);
    if (a == null || d == null) return null;
    let x = d - a; if (x < 0) x += 1440; return x <= 720 ? x : null;
  }).filter(x => x != null);
  const delaiMoy = delais.length ? Math.round(delais.reduce((s, x) => s + x, 0) / delais.length) : null;
  const heureDe = i => hm(i.heureAppel) ?? hm(i.heureDebut);
  const parHeure = Array(24).fill(0); appels.forEach(i => { const m = heureDe(i); if (m != null) parHeure[Math.floor(m / 60) % 24]++; });
  const avecHeure = parHeure.reduce((s, x) => s + x, 0);
  const JOURS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
  const parJour = Array(7).fill(0); appels.forEach(i => { parJour[(new Date(i.date + "T12:00").getDay() + 6) % 7]++; });
  const nuitCount = appels.filter(i => { const m = heureDe(i); return m != null && (m >= 21 * 60 || m < 6 * 60); }).length;
  const weCount = parJour[5] + parJour[6];
  // Libellés regroupés sans tenir compte des majuscules / espaces (« Plomberie » et « plomberie » = une seule ligne).
  const grouper = (liste, cle, vide = "Non renseigné") => { const o = {}, lib = {};
    liste.forEach(i => { const brut = String(cle(i) || "").replace(/\s+/g, " ").trim(); const k = brut.toLowerCase() || "\u0000";
      lib[k] ||= brut ? brut.charAt(0).toUpperCase() + brut.slice(1) : vide; (o[k] = o[k] || []).push(i); });
    return Object.entries(o).map(([k, l]) => [lib[k], l]).sort((a, b) => b[1].length - a[1].length); };
  const parN1 = grouper(appels, i => i.n1Contacte, "N1 non renseigné");
  const parSite = grouper(appels, i => nomPropre(i.site));
  const parType = grouper(appels, i => i.type);
  const parTech = grouper(deplacements, i => i.technicien);

  // Évolution 12 mois : réglés par téléphone / déplacements
  const finRef = new Date(finPeriode + "T12:00"); const mois = []; for (let k = 11; k >= 0; k--) { const d = new Date(finRef.getFullYear(), finRef.getMonth() - k, 1); mois.push({ cle: dateKey(d).slice(0, 7), label: d.toLocaleDateString("fr-FR", { month: "short" }) }); }
  const base = toutes.filter(i => (ui.filterTech === "Tous" || i.technicien === ui.filterTech) && (ui.filterSite === "Tous" || i.site === ui.filterSite) && (ui.synthN1 === "Tous" || i.n1Contacte === ui.synthN1));
  const evo = mois.map(m => ({ ...m, tel: base.filter(i => i.date.startsWith(m.cle) && i.sansDeplacement && !i.appelOrigineId).length, dep: base.filter(i => i.date.startsWith(m.cle) && !i.sansDeplacement).length }));
  const maxEvo = Math.max(1, ...evo.map(e => e.tel + e.dep));
  const maxH = Math.max(1, ...parHeure), maxJ = Math.max(1, ...parJour);
  const barres = (liste, total, extra) => liste.slice(0, 8).map(([k, l]) => `
    <div class="sy-barre"><span class="sy-barre-nom" title="${esc(k)}">${esc(k)}</span>
      <span class="sy-barre-piste"><i style="width:${pct(l.length, liste[0][1].length)}%"></i></span>
      <b>${l.length}</b>${extra ? `<small>${extra(l)}</small>` : ""}</div>`).join("") || `<p class="hint">—</p>`;

  const hPic = parHeure.indexOf(Math.max(...parHeure));
  const jPic = parJour.indexOf(Math.max(...parJour));
  // Un « plus chargé » n'a de sens que s'il se détache : au moins 2 et strictement devant le suivant.
  const seDetache = (vals) => { const t = [...vals].sort((a, b) => b - a); return t[0] >= 2 && t[0] > (t[1] || 0); };
  const siteDetache = parSite[0] && parSite[0][0] !== "—" && seDetache(parSite.filter(([k]) => k !== "—").map(([, l]) => l.length));
  const insights = [
    appels.length && `<b>${pct(parTel.length, appels.length)} %</b> des appels ont été réglés par téléphone, sans déplacement.`,
    avecHeure && seDetache(parHeure) && `Créneau le plus chargé : <b>${hPic}h – ${hPic + 1}h</b> (${parHeure[hPic]} appel${parHeure[hPic] > 1 ? "s" : ""}).`,
    appels.length && (seDetache(parJour) ? `Jour le plus chargé : <b>${["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"][jPic]}</b> · ${pct(weCount, appels.length)} % des appels tombent le week-end.` : `<b>${pct(weCount, appels.length)} %</b> des appels tombent le week-end.`),
    avecHeure && `<b>${pct(nuitCount, avecHeure)} %</b> des appels arrivent la nuit (21h – 6h).`,
    siteDetache && `Site le plus sollicité : <b>${esc(parSite[0][0])}</b> (${parSite[0][1].length} appel${parSite[0][1].length > 1 ? "s" : ""}).`,
    delaiMoy != null && `Délai moyen entre l'appel et le départ du technicien : <b>${delaiMoy} min</b>.`,
    minTel > 0 && `Temps passé au téléphone par le N1 : <b>${Math.floor(minTel / 60)} h ${String(Math.round(minTel % 60)).padStart(2, "0")}</b>.`,
    aCompleter && `⚠️ ${aCompleter} déplacement${aCompleter > 1 ? "s" : ""} sans horaires : chiffres d'heures incomplets.`,
  ].filter(Boolean);
  // Journal des interventions réalisées avec leur compte rendu (pour la direction).
  const journal = [...f].sort((a, b) => (b.date + (b.heureAppel || b.heureDebut || "")).localeCompare(a.date + (a.heureAppel || a.heureDebut || ""))).map(i => ({
    id: i.id, date: i.date, heure: i.heureAppel || i.heureDebut || "", numero: i.numero || "", ancien: i.ancienNumero && i.ancienNumero !== i.numero ? i.ancienNumero : "", site: nomPropre(i.site || ""), type: i.type || "",
    n1: i.n1Contacte || "", tech: i.sansDeplacement ? "" : (i.technicien || ""), tel: !!i.sansDeplacement, suite: i.appelOrigineNumero || (i.appelOrigineId ? "appel précédent" : ""),
    horaires: !i.sansDeplacement && i.heureDebut ? `${i.heureDebut}${i.heureFin ? " – " + i.heureFin : ""}` : "", heures: parseFloat(i.heures) || 0,
    motif: i.motifAppelN1 || i.description || "", decision: i.decisionN1 || "", cr: i.compteRendu || "",
  }));
  const q = (ui.synthJournalQ || "").toLowerCase();
  const journalF = journal.filter(j => !q || [j.numero, j.ancien, j.site, j.type, j.n1, j.tech, j.motif, j.decision, j.cr].join(" ").toLowerCase().includes(q));
  const nJ = ui.synthJournalTout ? journalF.length : 15;
  const carteJ = (j) => `<div class="sy-j-carte ${j.tel ? "tel" : "dep"}">
      <div class="sy-j-tete"><b>${new Date(j.date + "T12:00").toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" })}${j.heure ? ` · ${esc(j.heure)}` : ""}</b>
        <span class="sy-j-tag">${j.tel ? "☎️ Réglé par téléphone" : "🚗 Déplacement"}</span>${j.numero ? `<span class="sy-j-num">N° ${esc(j.numero)}${j.ancien ? ` <small style="opacity:.6">(anc. ${esc(j.ancien)})</small>` : ""}</span>` : ""}</div>
      <div class="sy-j-quoi">🏠 <b>${esc(j.site || "—")}</b>${j.type ? ` · ${esc(j.type)}` : ""}${j.suite ? ` <small>↳ suite de ${esc(j.suite)}</small>` : ""}</div>
      <div class="sy-j-qui">${j.n1 ? `📞 N1 : ${esc(j.n1)}` : ""}${j.tech ? ` · 👷 ${esc(j.tech)}` : ""}${j.horaires ? ` · 🕐 ${esc(j.horaires)}${j.heures ? ` (${fmtDureeH(j.heures)})` : ""}` : ""}</div>
      ${j.motif ? `<div class="sy-j-txt"><em>Motif</em>${esc(j.motif).replace(/\n/g, "<br>")}</div>` : ""}
      ${j.decision ? `<div class="sy-j-txt"><em>Décision N1</em>${esc(j.decision).replace(/\n/g, "<br>")}</div>` : ""}
      ${j.tel && !j.cr ? "" : `<div class="sy-j-txt cr"><em>📝 Compte rendu</em>${j.cr ? esc(j.cr).replace(/\n/g, "<br>") : `<span class="hint">Pas encore de compte rendu.</span>`}</div>`}
    </div>`;
  // Correction d'orthographe ponctuelle des fiches (Super Admin, hors aperçu) : visible tant qu'il reste à corriger.
  const nbCorrections = mountedUser?.role === "super_admin" && !mountedUser.apercu ? correctionsEnAttente(toutes).length : 0;
  // Renumérotation (une seule fois) : proposée tant que des tournées portent encore un numéro INT-.
  const renumAFaire = mountedUser?.role === "super_admin" && !mountedUser.apercu && state.interventions.some(i => !i.supprimeLe && (i.recurrenceId || i.origine === "planning") && /^INT-/.test(i.numero || ""));
  const sel = (id, liste, val) => `<select id="${id}">${liste.map(x => `<option value="${esc(x)}" ${val === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`;

  container.innerHTML = `
  <div class="stack sy sdw">
    <div class="sdw-hero">
      <div>
        <h2>Synthèse de l'<span>astreinte</span></h2>
        <p>${esc(libellePeriode)}${ui.synthN1 !== "Tous" ? ` · N1 : ${esc(ui.synthN1)}` : ""}${ui.filterTech !== "Tous" ? ` · ${esc(ui.filterTech)}` : ""}${ui.filterSite !== "Tous" ? ` · ${esc(nomPropre(ui.filterSite))}` : ""}</p>
      </div>
      <span class="sy-rapport-boutons" style="display:flex;gap:8px;flex-wrap:wrap"><button class="add-btn sy-rapport" id="sy-rapport-pdf">📄 Rapport direction (PDF)</button><button class="nav-btn" id="sy-rapport" title="Ouvrir le rapport pour l'imprimer">🖨</button></span>
      <div class="sdw-kpis">
        <div><b>${appels.length}</b><small>📞 appels reçus</small></div>
        <div><b>${pct(parTel.length, appels.length)} %</b><small>☎️ réglés par téléphone</small></div>
        <div><b>${deplacements.length}</b><small>🚗 déplacements</small></div>
      </div>
    </div>
    ${nbCorrections ? `<div class="sy-carte" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;border-left:4px solid #e0a526"><span style="flex:1;min-width:220px">🧹 <b>${nbCorrections} fiche${nbCorrections > 1 ? "s" : ""} à corriger</b> (orthographe, doublons Ronald / Valoria, type de la fiche INT-00192). Les anciens textes sont gardés dans chaque fiche.</span><button class="add-btn" id="sy-corriger">Appliquer les corrections</button><span id="sy-corriger-statut"></span></div>` : ""}
    ${renumAFaire ? `<div class="sy-carte" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;border-left:4px solid #2a78d6"><span style="flex:1;min-width:220px">🔢 <b>Renuméroter les interventions</b> : astreinte en INT-00001, 00002… dans l'ordre des dates, tournées du planning en TRN-… L'ancien numéro reste visible dans chaque fiche. <b>Action unique, sans retour arrière.</b></span><button class="add-btn" id="sy-renum">Renuméroter</button><span id="sy-renum-statut"></span></div>` : ""}
    <div class="sy-filtres">
      <div class="sy-periode">
        <div class="iv-chips">${[["mois", "Mois"], ["3mois", "3 derniers mois"], ["annee", "Année"], ["scolaire", "Année scolaire"], ["tout", "Tout"]].map(([k, l]) => `<button class="iv-chip ${ui.synthMode === k ? "on" : ""}" data-sy-mode="${k}">${l}</button>`).join("")}</div>
        ${["perso", "tout", "3mois"].includes(ui.synthMode) ? "" : `<div class="sy-nav"><button class="nav-btn" data-sy-pas="-1" title="Précédent">◀</button><b>${esc(libellePeriode)}</b><button class="nav-btn" data-sy-pas="1" title="Suivant" ${finPeriode >= dateKey(auj) ? "disabled" : ""}>▶</button>${ui.synthMode === "mois" ? `<input type="month" id="sy-mois" value="${ui.synthMois}" max="${dateKey(auj).slice(0, 7)}" title="Choisir un mois">` : ""}</div>`}
      </div>
      <label>De<input type="month" id="sy-du" value="${debutPeriode.slice(0, 7)}" max="${dateKey(auj).slice(0, 7)}"></label>
      <label>À<input type="month" id="sy-au" value="${finPeriode.slice(0, 7)}" max="${dateKey(auj).slice(0, 7)}"></label>
      <button class="add-btn sy-afficher" id="sy-afficher">Afficher</button>
      <label>N1${sel("sy-n1", n1s, ui.synthN1)}</label>
      <label>Technicien${sel("filter-tech", techs, ui.filterTech)}</label>
      <label>Site${sel("filter-site", sites, ui.filterSite)}</label>
    </div>

    <div class="sy-kpis">
      <div class="sy-tuile" style="--c:#1baf7a"><span>☎️ Réglés par téléphone</span><b>${parTel.length}</b><small>${minTel ? `${Math.round(minTel)} min au téléphone (N1)` : `${pct(parTel.length, appels.length)} % des appels`}</small></div>
      <div class="sy-tuile" style="--c:#2a78d6"><span>🕐 Heures sur site</span><b>${fmtDureeH(hSite)}</b><small>${deplacements.length ? `${fmtDureeH(hSite / deplacements.length)} par déplacement` : "&nbsp;"}</small></div>
      <div class="sy-tuile" style="--c:#6a5cff"><span>🌙 Heures de nuit</span><b>${fmtDureeH(hNuit)}</b><small>${nuitCount} appel${nuitCount > 1 ? "s" : ""} de nuit (21h – 6h)</small></div>
      <div class="sy-tuile" style="--c:#e0a526"><span>🌞 Primes dimanche</span><b>${primes} €</b><small>${weCount} appel${weCount > 1 ? "s" : ""} le week-end</small></div>
      <div class="sy-tuile" style="--c:#eb6834"><span>⚡ Délai appel → départ</span><b>${delaiMoy != null ? `${delaiMoy} min` : "—"}</b><small>${delais.length ? `moyenne sur ${delais.length} déplacement${delais.length > 1 ? "s" : ""}` : "renseigne l'heure de l'appel"}</small></div>
      <div class="sy-tuile ${aCompleter ? "alerte" : ""}" style="--c:${aCompleter ? "#C23B27" : "#1baf7a"}"><span>🕒 Horaires à compléter</span><b>${aCompleter}</b><small>${aCompleter ? `déplacement${aCompleter > 1 ? "s" : ""} en attente du technicien` : "tout est à jour"}</small></div>
    </div>

    <button class="clo-entree" data-recap-prime>🏅 <b>Récapitulatif des astreintes réalisées</b><span>Jours N1 / N2, week-ends et fériés, appels et heures sur une période (année, année scolaire…) — à imprimer ou exporter pour la prime</span><em>Ouvrir ›</em></button>

    ${insights.length ? `<div class="sy-carte sy-insights"><h3>💡 À retenir</h3><ul>${insights.map(x => `<li>${x}</li>`).join("")}</ul></div>` : ""}

    <div class="sy-carte">
      <h3>Évolution sur 12 mois <small>(jusqu'à ${esc(libMois(finPeriode.slice(0, 7)))})</small> <span class="sy-leg"><i class="vert"></i>Réglés par téléphone <i class="bleu"></i>Déplacements</span></h3>
      <div class="sy-evo">${evo.map(e => `<div class="sy-evo-col" title="${e.label} : ${e.tel} par téléphone, ${e.dep} déplacement(s)"><div class="sy-evo-pile"><i class="bleu" style="height:${e.dep / maxEvo * 100}%"></i><i class="vert" style="height:${e.tel / maxEvo * 100}%"></i></div><b>${e.tel + e.dep || ""}</b><small>${e.label}</small></div>`).join("")}</div>
    </div>

    <div class="sy-2col">
      <div class="sy-carte">
        <h3>Heure des appels ${avecHeure < appels.length ? `<small>(${avecHeure}/${appels.length} avec heure)</small>` : ""}</h3>
        <div class="sy-heures">${parHeure.map((n, h) => `<div class="sy-h ${h >= 21 || h < 6 ? "nuit" : ""}" title="${h}h : ${n} appel(s)"><i style="height:${n / maxH * 100}%"></i><small>${h % 3 === 0 ? h + "h" : ""}</small></div>`).join("")}</div>
        <p class="sy-note">En violet : la nuit (21h – 6h).</p>
      </div>
      <div class="sy-carte">
        <h3>Jour de la semaine</h3>
        <div class="sy-jours">${parJour.map((n, j) => `<div class="sy-j ${j >= 5 ? "we" : ""}"><b>${n}</b><div class="sy-j-piste"><i style="height:${n / maxJ * 100}%"></i></div><small>${JOURS[j]}</small></div>`).join("")}</div>
      </div>
    </div>

    <div class="sy-2col">
      <div class="sy-carte"><h3>Appels par cadre d'astreinte (N1)</h3>${barres(parN1, appels.length, l => `${pct(l.filter(i => i.sansDeplacement).length, l.length)} % tél.`)}</div>
      <div class="sy-carte"><h3>Sites les plus sollicités</h3>${barres(parSite, appels.length, l => `${l.filter(i => !i.sansDeplacement).length} dépl.`)}</div>
      <div class="sy-carte"><h3>Types d'intervention</h3>${barres(parType, appels.length)}</div>
      <div class="sy-carte"><h3>Techniciens (déplacements)</h3>
        <table class="sy-table"><thead><tr><th>Technicien</th><th>Dépl.</th><th>Heures</th><th>Nuit</th><th>Primes</th></tr></thead><tbody>
        ${parTech.map(([t, l]) => `<tr><td><b>${esc(t)}</b></td><td>${l.length}</td><td>${l.reduce((s, i) => s + (parseFloat(i.heures) || 0), 0).toFixed(1)} h</td><td>${l.reduce((s, i) => s + (parseFloat(i.heuresNuit) || 0), 0).toFixed(1)} h</td><td>${l.reduce((s, i) => s + (parseFloat(i.primeDimanche) || 0), 0)} €</td></tr>`).join("") || `<tr><td colspan="5" class="hint">Aucun déplacement</td></tr>`}
        </tbody></table>
      </div>
    </div>

    <div class="sy-carte sy-journal">
      <h3>📋 Interventions réalisées et comptes rendus <small>(${journal.length} sur la période${journal.filter(j => !j.cr && !j.tel).length ? ` · ${journal.filter(j => !j.cr && !j.tel).length} déplacement(s) sans compte rendu` : ""})</small></h3>
      <input id="sy-jq" class="sy-j-cherche" placeholder="🔎 Chercher (site, technicien, panne, mot du compte rendu…)" value="${esc(ui.synthJournalQ || "")}">
      ${journalF.length ? journalF.slice(0, nJ).map(carteJ).join("") : `<p class="hint">Aucune intervention ${q ? "pour cette recherche" : "sur cette période"}.</p>`}
      ${journalF.length > nJ ? `<button class="nav-btn" id="sy-jtout">Afficher les ${journalF.length - nJ} autres ▾</button>` : ""}
    </div>
  </div>`;

  document.getElementById("sy-renum")?.addEventListener("click", async (e) => {
    if (!confirm("Renuméroter toutes les interventions ?\n\nAstreinte : INT-00001, 00002… dans l'ordre des dates.\nTournées du planning : TRN-00001…\nL'ancien numéro reste dans chaque fiche.\n\nC'est définitif. Évite que quelqu'un saisisse une intervention pendant ce temps.")) return;
    const b = e.currentTarget, st = document.getElementById("sy-renum-statut");
    b.disabled = true; st.textContent = "⏳ Renumérotation en cours…";
    try {
      const r = await renumeroterInterventions();
      window.toast?.(`✓ ${r.astreinte} interventions d'astreinte et ${r.tournees} tournées renumérotées`);
      renderAll();
    } catch (err) { b.disabled = false; st.innerHTML = `<span style="color:var(--red)">❌ ${esc(err.message || String(err))}</span>`; }
  });
  document.getElementById("sy-corriger")?.addEventListener("click", async (e) => {
    const b = e.currentTarget, st = document.getElementById("sy-corriger-statut");
    b.disabled = true; st.textContent = "⏳ Correction en cours…";
    try {
      const r = await appliquerCorrections(toutes, updateIntervention);
      if (r.erreurs.length) { b.disabled = false; st.innerHTML = `<span style="color:var(--red)">❌ ${r.erreurs.length} fiche(s) non corrigée(s) : ${esc(r.erreurs.join(" · "))}</span>`; return; }
      window.toast?.(`✓ ${r.faites} fiche${r.faites > 1 ? "s" : ""} corrigée${r.faites > 1 ? "s" : ""}`);
      renderAll();
    } catch (err) { b.disabled = false; st.innerHTML = `<span style="color:var(--red)">❌ ${esc(err.message || String(err))}</span>`; }
  });
  document.getElementById("sy-jtout")?.addEventListener("click", () => { ui.synthJournalTout = true; renderAll(); });
  document.getElementById("sy-jq")?.addEventListener("input", (e) => { ui.synthJournalQ = e.target.value; clearTimeout(ui._syjq); ui._syjq = setTimeout(() => { renderAll(); const i = document.getElementById("sy-jq"); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 350); });
  container.querySelectorAll("[data-recap-prime]").forEach(b => b.addEventListener("click", () => ouvrirRecapPrime()));
  // Données du rapport direction : communes au PDF direct et à l'ouverture pour impression.
  const contexteRapport = async (fenetre) => {
    let logo = new URL("img/logo-etablieres.png", location.href).href;
    try { const b = await (await fetch(logo)).blob(); logo = await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => ok(logo); r.readAsDataURL(b); }); } catch { /* logo par URL */ }
    const debut = debutPeriode, fin = finPeriode;
    const personnes = [...new Set([...state.people.n1, ...state.people.n2])];
    const repartition = personnes.map(nom => { const r = calculerRecapAstreinte(nom, debut, fin).tot; return { nom, n1: r.n1, n2: r.n2, jours: r.n1 + r.n2, we: r.we, ferie: r.ferie, appels: r.appels, depl: r.depl, heures: r.heures }; })
      .sort((x, y) => y.jours - x.jours || y.appels - x.appels);
    const filtresTxt = [ui.synthN1 !== "Tous" ? `N1 : ${ui.synthN1}` : "", ui.filterTech !== "Tous" ? `Technicien : ${ui.filterTech}` : "", ui.filterSite !== "Tous" ? `Site : ${nomPropre(ui.filterSite)}` : ""].filter(Boolean).join(" · ");
    return { fenetre, logo, debut, fin, filtres: filtresTxt,
      periodeLibelle: libellePeriode,
      auteur: mountedUser?.nom || "", appels: appels.length, parTel: parTel.length, deplacements: deplacements.length, hSite, hNuit, primes, minTel, delaiMoy, nbDelais: delais.length,
      insights, evo, parHeure, parJour, parN1, parSite, parType, parTech, nuitCount, weCount, avecHeure, aCompleter, repartition, journal: [...journal].reverse() };
  };
  document.getElementById("sy-rapport")?.addEventListener("click", async () => {
    const fenetre = window.open("", "_blank");
    if (fenetre) fenetre.document.write("<p style='font:16px system-ui;padding:20px'>Préparation du rapport…</p>");
    const { ouvrirRapportAstreinte } = await import("./rapport-direction.js");
    ouvrirRapportAstreinte(await contexteRapport(fenetre));
  });
  document.getElementById("sy-rapport-pdf")?.addEventListener("click", async (e) => {
    const bouton = e.currentTarget;
    const [{ htmlRapportAstreinte }, { telechargerPdfHtml }] = await Promise.all([import("./rapport-direction.js"), import("./rapport-pdf.js")]);
    await telechargerPdfHtml(htmlRapportAstreinte(await contexteRapport(null)), bouton, libellePeriode, { titre: "Rapport d'astreinte", fichier: "Rapport astreinte" });
  });
  container.querySelectorAll("[data-sy-mode]").forEach(b => b.addEventListener("click", () => { ui.synthMode = b.dataset.syMode; renderAll(); }));
  container.querySelectorAll("[data-sy-pas]").forEach(b => b.addEventListener("click", () => {
    const n = Number(b.dataset.syPas);
    if (ui.synthMode === "mois") { const [a, m] = ui.synthMois.split("-").map(Number); ui.synthMois = dateKey(new Date(a, m - 1 + n, 1)).slice(0, 7); }
    else if (ui.synthMode === "annee") ui.synthAnnee += n;
    else if (ui.synthMode === "scolaire") ui.synthScol += n;
    renderAll();
  }));
  document.getElementById("sy-mois")?.addEventListener("change", (e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) { ui.synthMois = e.target.value; renderAll(); } });
  // Du / Au : comme le relevé d'heures, pas de re-rendu pendant la frappe ; la période
  // n'est appliquée qu'au clic sur « Afficher » (ou Entrée).
  const appliquerDates = () => {
    let du = document.getElementById("sy-du")?.value || "", au = document.getElementById("sy-au")?.value || "";
    if (!/^\d{4}-\d{2}$/.test(du) || !/^\d{4}-\d{2}$/.test(au)) { window.toast?.("Choisis un mois de début et un mois de fin."); return; }
    if (du > au) [du, au] = [au, du];
    const [a, m] = au.split("-").map(Number);
    if (du === au) { ui.synthMode = "mois"; ui.synthMois = du; renderAll(); return; }
    ui.synthMode = "perso"; ui.synthDu = `${du}-01`; ui.synthAu = dateKey(new Date(a, m, 0)); renderAll();
  };
  document.getElementById("sy-afficher")?.addEventListener("click", appliquerDates);
  ["sy-du", "sy-au"].forEach(id => document.getElementById(id)?.addEventListener("keydown", (e) => { if (e.key === "Enter") appliquerDates(); }));
  document.getElementById("sy-n1").addEventListener("change", (e) => { ui.synthN1 = e.target.value; renderAll(); });
  document.getElementById("filter-tech").addEventListener("change", (e) => { ui.filterTech = e.target.value; renderAll(); });
  document.getElementById("filter-site").addEventListener("change", (e) => { ui.filterSite = e.target.value; renderAll(); });
}


// =================================================================
// Onglet « Clôture & frais » : tout le travail du mois au même endroit
// (clôture du mois terminé, relevés d'heures, notes de frais km par
// personne, archive des relevés validés).
// =================================================================
function renderClotureFrais(container, perms) {
  if (window.__clotureMois) { ui.cloture = window.__clotureMois; window.__clotureMois = null; }
  if (!ui.cloture) ui.cloture = moisClotureParDefaut();
  const personnes = [...new Set([...(state.people.n1 || []), ...(state.people.n2 || []), ...state.interventions.filter(i => !i.supprimeLe && i.technicien && !(i.recurrenceId || i.origine === "planning")).map(i => i.technicien)])]
    .filter(Boolean).filter(n => !(state.coordonnees[n] || {}).vehiculeService);
  const apercu = ui.noteFraisPreview && !ui.noteFraisPreview.declencheePar ? renderApercuNoteFrais() : "";
  container.innerHTML = `
    <div class="stack">
      ${perms.isEditor ? clotureMoisHTML(ui.cloture) : ""}
      ${perms.isEditor ? `<section class="form-card" id="cf-notes">
        <h3 style="margin:0 0 4px">🖨️ Notes de frais km</h3>
        <p class="hint" style="margin:0 0 10px">Formulaire CG01. Choisis le mois puis la personne. Statut, association et site principal se règlent dans la ⚙️ de la tuile (ou Équipe › Coordonnées, ce sont les mêmes réglages).</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input type="month" id="cf-mois" value="${esc(ui.noteFraisMois)}">
          ${personnes.map(n => `<button class="nav-btn" data-cf-note="${esc(n)}">🧾 ${esc(n)}</button>`).join("") || `<span class="hint">Aucune personne.</span>`}
        </div>
        ${apercu}
      </section>` : ""}
      <section class="form-card"><h3 style="margin:0 0 8px">🗄️ Archive des relevés validés</h3><div id="cf-archive"></div></section>
    </div>`;
  if (perms.canSeeArchiveReleves || perms.isEditor) renderArchiveReleves(container.querySelector("#cf-archive"), mountedUser);
  container.querySelector("#cf-mois")?.addEventListener("change", (e) => { if (e.target.value) ui.noteFraisMois = e.target.value; });
  container.querySelectorAll("[data-cf-note]").forEach(b => b.addEventListener("click", () => {
    const mois = container.querySelector("#cf-mois")?.value || ui.noteFraisMois;
    ui.noteFraisMois = mois;
    ouvrirApercuNoteFrais(b.dataset.cfNote, mois);
  }));
  if (perms.isEditor) { attacherClotureListeners(); attacherApercuNoteFraisListeners(); }
}

// ⚙️ de la tuile Astreinte : roulement N1/N2 + heure de prise de poste, et
// réglages de note de frais par personne. Mêmes données que Équipe › Coordonnées :
// une modification d'un côté se retrouve de l'autre.
let paramRoulement = null, paramFrais = null;
export function mountParametresAstreinteRoulement(c) { paramRoulement = c; rafraichirParamAstreinte(true); }
export function mountParametresAstreinteFrais(c) { paramFrais = c; rafraichirParamAstreinte(true); }
function rafraichirParamAstreinte(force = false) {
  const actif = (c) => c && document.contains(c) && (force || !c.contains(document.activeElement));
  if (actif(paramRoulement)) {
    paramRoulement.innerHTML = renderNomsEditor().replace('<details class="names-editor"', '<details open class="names-editor"');
    attacherNomsEditorListeners(paramRoulement, () => {});
  }
  if (actif(paramFrais)) {
    const noms = [...new Set([...(state.people.n1 || []), ...(state.people.n2 || [])])];
    const sites = [...new Set(SITES_CG01.flat())];
    paramFrais.innerHTML = `
      <datalist id="cg01-sites-p">${sites.map(x => `<option value="${esc(x)}">`).join("")}</datalist>
      ${noms.map(nom => { const c = state.coordonnees[nom] || {}; return `
        <div style="border-top:1px solid var(--border);padding:10px 0;display:grid;gap:6px">
          <b>${esc(nom)}</b>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;font-size:12px">
            <label>Nom de famille<input data-pf-nomfamille="${esc(nom)}" value="${esc(c.nomFamille || "")}" placeholder="ex. CHEVALIER"></label>
            <label>Association<select data-pf-asso="${esc(nom)}">${["ECOLE", "AGROPOLIS", "ARMONIA"].map(a => `<option ${(c.association || "ECOLE") === a ? "selected" : ""}>${a}</option>`).join("")}</select></label>
            <label>Statut<select data-pf-statut="${esc(nom)}">${Object.entries(STATUTS_NOTE_FRAIS).map(([k, v]) => `<option value="${k}" ${(c.statut || "salarie_prive") === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
            <label>Site principal${selectSitePrincipal("data-pf-site", nom, c)}</label>
          </div>
          <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12px">
            <label><input type="checkbox" data-pf-forfait="${esc(nom)}" ${c.forfaitJours ? "checked" : ""}> Forfait jours</label>
            <label><input type="checkbox" data-pf-vehic="${esc(nom)}" ${c.vehiculeService ? "checked" : ""}> Véhicule de l'entreprise (pas de km)</label>
          </div>
        </div>`; }).join("")}
      <button class="nav-btn" data-pf-fiche style="margin-top:8px">📞 Fiche complète (adresse, km par site) › Équipe › Coordonnées</button>`;
    const sauver = async (nom, champs) => {
      try { const n = { ...(state.coordonnees[nom] || {}), ...champs }; await saveCoordonnee(nom, n); state.coordonnees[nom] = n; window.toast?.(`✓ ${nom} enregistré`); }
      catch (e) { window.toast?.("❌ Non enregistré : " + (e?.message || e)); }
    };
    paramFrais.querySelectorAll("[data-pf-nomfamille]").forEach(x => x.onchange = () => sauver(x.dataset.pfNomfamille, { nomFamille: x.value.trim() }));
    paramFrais.querySelectorAll("[data-pf-asso]").forEach(x => x.onchange = async () => {
      const co = state.coordonnees[x.dataset.pfAsso] || {};
      const garde = (SITES_PAR_ASSO[x.value] || []).some(y => normSiteCg(y) === normSiteCg(co.sitePrincipal));
      await sauver(x.dataset.pfAsso, { association: x.value, sitePrincipal: garde ? co.sitePrincipal : "" });
      rafraichirParamAstreinte(true);
    });
    paramFrais.querySelectorAll("[data-pf-statut]").forEach(x => x.onchange = () => sauver(x.dataset.pfStatut, { statut: x.value }));
    paramFrais.querySelectorAll("[data-pf-site]").forEach(x => x.onchange = () => sauver(x.dataset.pfSite, { sitePrincipal: x.value.trim() }));
    paramFrais.querySelectorAll("[data-pf-forfait]").forEach(x => x.onchange = () => sauver(x.dataset.pfForfait, { forfaitJours: x.checked }));
    paramFrais.querySelectorAll("[data-pf-vehic]").forEach(x => x.onchange = () => sauver(x.dataset.pfVehic, { vehiculeService: x.checked }));
    paramFrais.querySelector("[data-pf-fiche]")?.addEventListener("click", () => { window.ouvrirSousOnglet = "coordonnees"; window.__ouvrirCategorie?.("equipe"); });
  }
}
