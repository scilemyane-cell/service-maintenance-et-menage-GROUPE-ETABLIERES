import { compteCeJour, joursAbsence } from "./absences-util.js";
import { resolveDayN1, resolveDayN2, computeWeeklyTitulaires, YEAR_START, YEAR_END, HOLIDAYS, dateKey, esc, initials, colorForPerson, nextHandover, addDays } from "./astreinte-logic.js";
import { modulesMasquesPour } from "./modules-construction-data.js";
import { watchMessagesCamNonLus, watchPeople, watchAbsences, watchInterventions, watchRecurrences, watchUrgencesOuvertes, watchNouvellesDemandes, watchActionsImmediates, watchInterventionsDepuis, watchInterventionsACompleter } from "./firestore-data.js";
import { genererOccurrencesRecurrence, sansAbsences, couleursSites, siteCourt } from "./recurrence-utils.js";
import { watchTransferts } from "./transfert-data.js";
import { transfertBannerHTML, attachTransfertListeners } from "./transfert-ui.js";
import { watchSitesDossiers } from "./site-dossier-data.js";
import { watchAssociations, rangGroupe } from "./associations-data.js";
import { initCarteSites } from "./site-map.js";
import { watchCompteursTotal } from "./compteurs-data.js";
import { watchFavoris, saveFavoris, saveVues, saveOrdreTuiles } from "./favoris-data.js";
import { watchCoordonnees } from "./coordonnees-data.js";
import { watchSites as watchSitesMenage } from "./sites-data.js";
import { watchFiches } from "./fiches-data.js";
import { retardsPeriodiques } from "./fiches.js";

let unsubs = [];
let people = { n1: [], n2: [] };
let absences = [];
let transferts = [];
let dossiers = [];
let associations = [];
let mountedContainer = null;
let mountedUser = null;
let catsRef = [];
let onSelectRef = null;
let onReorderRef = null;
let clearCountdown = null;
let debugForce = false;
let modeReorganisation = false; // false | "perso" (mon ordre) | "tous" (ordre commun, admins)
let ordrePerso = null;           // ordre des tuiles choisi par la personne (favoris-sites/{uid}.ordreTuiles)
let carteInstance = null;
let filtreAssociation = "";
let filtreSite = "";
let horlogeTimer = null;
let sitesMenage = null, fichesMenage = null;
let nbCompteurs = null;
let coordonnees = {};
let interventions = null;      // chargées seulement pour un utilisateur hors astreinte
let interventionsUnsub = null;
let reposUnsub = null, interventionsRepos = []; // dernières interventions (hier + aujourd'hui) : heure de reprise
let aCompleterUnsub = null, interventionsACompleter = [];
let recurrences = [];
let onToggleConstructionRef = null;

// "Mes sites favoris" — accès rapide personnel à quelques fiches (voir la
// carte des sites sur Camelia GMAO). Purement une commodité d'affichage,
// pas une donnée métier partagée : stockée dans ce navigateur (comme le
// thème sombre/clair) plutôt que dans Firestore, pour rester disponible
// tout de suite sans avoir à ouvrir de nouveaux droits d'écriture.
// Ancienne version : favoris stockés dans le navigateur. Repris une seule
// fois vers Firestore (favoris-sites/{uid}) au premier chargement.
const CLE_FAVORIS_LOCAL = "etablieres-sites-favoris";
let favoris = [];
let favorisErreur = null;
function chargerFavoris() { return favoris; }
async function sauvegarderFavoris(liste) {
  const avant = favoris;
  favoris = liste; render();
  try { await saveFavoris(mountedUser.uid, liste); }
  catch (err) {
    console.error("saveFavoris:", err);
    favoris = avant; render();
    alert("Favoris non enregistrés : " + (err?.code === "permission-denied" ? "les règles Firestore doivent être republiées (collection favoris-sites)." : (err?.message || err)));
  }
}

function cleanup() {
  unsubs.forEach(u => u());
  unsubs = [];
  if (clearCountdown) { clearCountdown(); clearCountdown = null; }
  if (carteInstance) { carteInstance.detruire(); carteInstance = null; }
  if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
  if (horlogeTimer) { clearInterval(horlogeTimer); horlogeTimer = null; }
  if (interventionsUnsub) { interventionsUnsub(); interventionsUnsub = null; }
  if (reposUnsub) { reposUnsub(); reposUnsub = null; }
  if (aCompleterUnsub) { aCompleterUnsub(); aCompleterUnsub = null; }
  interventions = null;
}

export function mountDashboard(container, user, categories, onSelect, onReorder, onToggleConstruction = null) {
  cleanup();
  mountedContainer = container;
  mountedUser = user;
  catsRef = categories;
  onSelectRef = onSelect;
  onReorderRef = onReorder;
  onToggleConstructionRef = onToggleConstruction;
  filtreAssociation = ""; filtreSite = "";
  container.classList.add("content-accueil");
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  // Écran de chargement : on le garde tant que les données de départ ne sont pas toutes là (sinon l'accueil « saute »).
  const attendus = new Set(["people", "dossiers", "assoc", "urgences", ...(user.uid ? ["favoris"] : [])]);
  window.__accueilPret = false;
  const recu = (k) => { if (!attendus.delete(k)) return; if (!attendus.size) window.__accueilPret = true; };
  setTimeout(() => { window.__accueilPret = true; }, 9000);
  // Ordre perso des tuiles : repris tout de suite du dernier passage (évite que les tuiles changent de place après l'ouverture).
  try { const o = JSON.parse(localStorage.getItem("etablieres-ordre-tuiles-" + user.uid) || "null"); ordrePerso = Array.isArray(o) && o.length ? o : null; } catch { ordrePerso = null; }
  unsubs.push(watchPeople((p) => { people = p; recu("people"); scheduleRender(); }));
  unsubs.push(watchAbsences((a) => { absences = a; scheduleRender(); }));
  unsubs.push(watchTransferts((t) => { transferts = t; scheduleRender(); }));
  unsubs.push(watchSitesDossiers((d) => { dossiers = d; recu("dossiers"); calculerDepots(user); scheduleRender(); }));
  unsubs.push(watchAssociations((a) => { associations = a; recu("assoc"); scheduleRender(); }));
  unsubs.push(watchCompteursTotal((n) => { nbCompteurs = n; scheduleRender(); }));
  unsubs.push(watchCoordonnees((c) => { coordonnees = c || {}; scheduleRender(); }));
  urgences = []; uidTechSeul = user.role === "technicien" && !user.postePartage ? user.uid : null;
  // Écran général du poste partagé (PC atelier) : toutes les urgences ouvertes,
  // quel que soit le technicien, sans limite d'ancienneté ni « Vu ».
  ecranGeneral = !!user.postePartage;
  unsubs.push(watchUrgencesOuvertes((u) => { urgences = u; recu("urgences"); scheduleRender(); }));
  msgsCam = []; if (user.uid) unsubs.push(watchMessagesCamNonLus(user.uid, user.role, (l) => { msgsCam = l; scheduleRender(); }));
  nouvelles = []; uidVues = user.uid || null;
  // Actions immédiates : pour moi, et sur un poste partagé pour la personne choisie.
  immediates = {};
  const uidsImm = new Set([user.uid].filter(Boolean));
  if (user.postePartage) { try { const i = JSON.parse(localStorage.getItem("etablieres-poste-identite") || "null"); if (i?.uid && Date.now() - i.t < 4 * 3600000) uidsImm.add(i.uid); } catch {} }
  uidsImm.forEach(u => unsubs.push(watchActionsImmediates(u, (l) => { immediates[u] = l; scheduleRender(); })));
  // Nouveaux commentaires sur les demandes des sites dont je suis le technicien référent
  comDemandes = []; comAff = {}; comDocs = [];
  // Dépôts de stock à faire sur les sites dont je suis le technicien titulaire
  depotTit = null; depotItems = []; depotItemsCle = ""; depotItemsUnsub = null; depotMod = null; depotUser = user;
  if (user.uid) import("./stock-site-data.js").then((m) => { if (uidVues !== user.uid) return; depotMod = m; unsubs.push(m.watchTitulairesStock((t) => { depotTit = t || {}; calculerDepots(user); })); unsubs.push(() => depotItemsUnsub?.()); }).catch(() => {});
  if (user.uid) {
    import("./affectations-sites-data.js").then(({ watchAffectationsSites }) => { if (uidVues !== user.uid) return; unsubs.push(watchAffectationsSites((a) => { comAff = a || {}; calculerComNotifs(user); calculerDepots(user); })); }).catch(() => {});
    import("./firestore-data.js").then(({ watchDemandes }) => { if (uidVues !== user.uid) return; unsubs.push(watchDemandes((l) => { comDocs = l || []; calculerComNotifs(user); })); }).catch(() => {});
  }
  // Logements Bât. A / B attribués (5 jours avant l'intervention)
  mesLogements = [];
  if (user.uid) import("./logements-data.js").then(({ watchMesLogements }) => { if (uidVues !== user.uid) return; unsubs.push(watchMesLogements(["super_admin", "admin", "n1"].includes(user.role) ? "*" : user.uid, (l) => { mesLogements = l; scheduleRender(); })); }).catch(e => console.error(e));
  if (["super_admin", "admin", "n1"].includes(user.role)) unsubs.push(watchNouvellesDemandes((l) => { nouvelles = l; scheduleRender(); }));
  // Tâches ménage du mois en retard (agents ménage + encadrement)
  sitesMenage = null; fichesMenage = null;
  if (["menage", "mi_temps", "super_admin", "admin", "n1"].includes(user.role)) {
    unsubs.push(watchSitesMenage((s) => { sitesMenage = s; scheduleRender(); }));
    unsubs.push(watchFiches((f) => { fichesMenage = f; scheduleRender(); }));
  }
  favoris = []; favorisErreur = null;
  if (user.uid) unsubs.push(watchFavoris(user.uid, (ids, data) => {
    // « Vu » enregistrés dans Firestore, fusionnés avec le cache local.
    { const o = Array.isArray(data?.ordreTuiles) && data.ordreTuiles.length ? data.ordreTuiles : null; try { localStorage.setItem("etablieres-ordre-tuiles-" + user.uid, JSON.stringify(o)); } catch { /* */ } if (JSON.stringify(o) !== JSON.stringify(ordrePerso)) { ordrePerso = o; scheduleRender(); } }
    recu("favoris");
    fusionnerVues(CLE_URG_VUES, data?.urgencesVues);
    fusionnerVues(CLE_NOUV_VUES, data?.nouvellesVues);
    if (ids === null) {
      // Jamais enregistré : reprise des favoris de l'ancienne version
      // (navigateur), uniquement pour son propre compte.
      let locaux = [];
      if (!user.apercu) { try { locaux = JSON.parse(localStorage.getItem(CLE_FAVORIS_LOCAL) || "[]"); } catch { locaux = []; } }
      favoris = locaux;
      if (locaux.length) saveFavoris(user.uid, locaux).then(() => { try { localStorage.removeItem(CLE_FAVORIS_LOCAL); } catch {} }).catch(() => {});
    } else favoris = ids;
    favorisErreur = null; scheduleRender();
  }, (err) => { favorisErreur = err; recu("favoris"); scheduleRender(); }));
}

// L'accueil écoute 5 flux Firestore indépendants — sans regroupement, la
// carte des sites (plus lourde à (re)créer que le reste) serait détruite
// et reconstruite à chaque arrivée, avec un effet de saut/scintillement
// à l'ouverture. Voir la même logique dans planning.js (onglet Astreinte).
let renderTimer = null;
let dernierAccueil = { el: null, html: "", racine: null };
function scheduleRender() {
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => { renderTimer = null; render(); }, 60);
}

// Bloc "Vos sites" de l'accueil (carte + filtres + favoris), inspiré de
// l'écran d'accueil de Camelia GMAO. N'est affiché que si l'utilisateur a
// accès à la tuile "Dossiers de site" (catsRef reflète déjà les droits).
function sitesFiltresPourCarte() {
  return dossiers.filter(d => {
    if (filtreAssociation && d.association !== filtreAssociation) return false;
    if (filtreSite && d.id !== filtreSite) return false;
    return true;
  });
}

// Lien direct vers la GMAO Camileia du groupe — l'accueil reprend la
// disposition de la page d'accueil Camileia (carte + filtres à gauche,
// compteurs et favoris, mosaïque de tuiles, notifications à droite) pour
// que les deux outils se ressemblent et que l'on passe de l'un à l'autre
// sans se perdre.
const URL_GMAO = "https://groupe-etablieres.camileia.com/";
const URL_SHAREPOINT = "https://etablieresfr.sharepoint.com/sites/appsmm";
// Boîte mail Outlook : celle de la personne connectée (son adresse @etablieres.fr est proposée à la connexion
// Microsoft), jamais une boîte commune.
// Eurecia (congés, notes de frais…) : chacun se connecte avec ses propres identifiants Eurecia.
const URL_EURECIA = "https://plateforme.eurecia.com/eurecia/";
const urlMail = (u) => { const e = String(u?.email || "").trim(); return "https://outlook.cloud.microsoft/mail/" + (/@etablieres\.fr$/i.test(e) ? `?login_hint=${encodeURIComponent(e)}` : ""); };

// Dégradés des tuiles (à défaut de photos) — attribués de façon stable
// par identifiant de tuile, pour qu'une tuile garde toujours sa couleur.
const DEGRADES_TUILES = [
  ["#1F3B63", "#0E1B30"], ["#5B2340", "#2A0F1F"], ["#1E4F4B", "#0C2422"], ["#4A3B1C", "#231B0B"],
  ["#3A2E62", "#191430"], ["#1F4A2E", "#0D2215"], ["#5A3021", "#2A140C"], ["#23405A", "#0F1D2A"],
];
// Couleur vive par tuile (styles « Moderne » et « Pastel »).
const ACCENTS_TUILES = ["#2f6fd6", "#d9466f", "#139c8f", "#e0a526", "#7c4fd1", "#2fa35a", "#e06a2b", "#2b9bd6", "#c2399a", "#5a7d1a"];
function accentPour(id) { let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return ACCENTS_TUILES[h % ACCENTS_TUILES.length]; }
// ---- Interface « Plan technique » : modules regroupés par métier, en listes ----
const GROUPES_PLAN = [
  ["Interventions", "🛠️", ["equipe-terrain", "suivi-demandes", "prestataires", "astreinte", "planning-individuel", "mon-planning", "taches", "previsionnel", "ecran-atelier"]],
  ["Patrimoine & sites", "🏢", ["sites", "compteurs", "masterlock", "cles", "logements", "durete-eau"]],
  ["Ménage & espaces verts", "🧹", ["disp-", "stock-menage", "espaces-verts"]],
  ["Stocks", "📦", ["stock", "stock-deporte"]],
  ["Équipe & formation", "👥", ["equipe", "fiches-poste", "ssiap360"]],
  ["Pilotage & outils", "📈", ["statistiques", "mails", "administration"]],
];
function groupePlan(id) { const i = GROUPES_PLAN.findIndex(([, , l]) => l.some(x => x.endsWith("-") ? id.startsWith(x) : x === id)); return i < 0 ? GROUPES_PLAN.length : i; }
// ---- Espaces de tuiles : Maintenance / Ménage (les tuiles communes sont dans les deux) ----
const TUILES_MENAGE = ["disp-", "stock-menage"];
const TUILES_MAINT = ["equipe", "astreinte", "compteurs", "masterlock", "cles", "previsionnel", "taches", "stock", "stock-deporte", "espaces-verts", "ecran-atelier", "logements", "ssiap360", "statistiques", "planning-individuel", "suivi-demandes", "sites", "durete-eau", "equipe-terrain"];
const dansListe = (id, l) => l.some(x => x.endsWith("-") ? id.startsWith(x) : x === id);
function espaceTuile(id) { return dansListe(id, TUILES_MENAGE) ? "menage" : dansListe(id, TUILES_MAINT) ? "maint" : "commun"; }
const CLE_ESPACE = "etablieres-espace-tuiles";
// Mahdi (agent poubelles) : uniquement l'espace Ménage, sans le choix Maintenance.
const ménageSeul = () => /mahdi|daoud/i.test(`${mountedUser?.nom || ""} ${mountedUser?.email || ""}`) && !["super_admin", "admin", "n1", "direction"].includes(mountedUser?.role);
function espaceChoisi(role) { if (ménageSeul()) return "menage"; try { const v = localStorage.getItem(CLE_ESPACE); if (["maint", "menage", "tout", "travaux"].includes(v)) return v; } catch { /* */ } return ["menage", "mi_temps"].includes(role) ? "menage" : "maint"; }
const CLE_RECENTS = "etablieres-modules-recents";
function recents() { try { return JSON.parse(localStorage.getItem(CLE_RECENTS) || "[]"); } catch { return []; } }
function noterRecent(id) { try { const l = [id, ...recents().filter(x => x !== id)].slice(0, 6); localStorage.setItem(CLE_RECENTS, JSON.stringify(l)); } catch { /* */ } }
// Bandeau de « cotes » : les chiffres clés du jour, façon cotation de plan.
function cotesHTML(cats, info) {
  const n = (id) => { const c = cats.find(x => x.id === id); return c ? ((c.badgeAtelier || 0) + (c.badgeSites || 0) || c.badge || 0) : null; };
  const urg = urgencesAAfficher().length, nouv = (nouvelles || []).length;
  const stock = (n("stock") || 0) + (n("stock-deporte") || 0), releves = n("compteurs");
  const c = [
    ["URG", "Urgences", urg, urg ? "alerte" : "ok", "suivi-demandes"],
    nouv || ["super_admin", "admin", "n1"].includes(mountedUser?.role) ? ["NOUV", "Nouvelles demandes · 7 j", nouv, "", "suivi-demandes"] : null,
    info?.n1 || info?.n2 ? ["AST", "Astreinte du jour", `${esc(info.n1 || "—")} <i>/</i> ${esc(info.n2 || "—")}`, "texte", "astreinte"] : null,
    cats.some(x => x.id === "stock" || x.id === "stock-deporte") ? ["STK", "Alertes stock", stock, stock ? "attention" : "ok", cats.some(x => x.id === "stock") ? "stock" : "stock-deporte"] : null,
    releves != null ? ["CPT", "Relevés compteurs à faire", releves, releves ? "attention" : "ok", "compteurs"] : null,
  ].filter(Boolean);
  return `<div class="gh-cotes">${c.map(([code, lib, v, cls, cat]) => `<button type="button" class="gh-cote ${cls}" ${cats.some(x => x.id === cat) ? `data-cat="${cat}"` : ""}><span class="gh-cote-code">${code}</span><b>${v}</b><small>${lib}</small><i class="gh-cote-ligne"></i></button>`).join("")}</div>`;
}
function planHTML(cats, info = null) {
  const groupes = GROUPES_PLAN.map(([nom, ico]) => ({ nom, ico, l: [] })); groupes.push({ nom: "Autres", ico: "▫️", l: [] });
  cats.forEach(c => groupes[groupePlan(c.id)].l.push(c));
  const badge = (c) => { const n = (c.badgeAtelier || 0) + (c.badgeSites || 0) || c.badge || 0; return n ? `<span class="gh-plan-badge">${n > 99 ? "99+" : n}</span>` : ""; };
  const ligne = (c) => `<button type="button" class="gh-plan-l ${c.enConstruction ? "constr" : ""}" data-cat="${c.id}" data-tuile-id="${c.id}" data-q="${esc(`${c.label} ${c.desc || ""}`.toLowerCase())}">
      <span class="gh-plan-ico">${c.iconHTML || c.icon}</span><span class="gh-plan-t"><b>${esc(c.label)}</b>${c.desc ? `<small>${esc(c.desc)}</small>` : ""}</span>${c.enConstruction ? `<em>EN CONSTRUCTION</em>` : ""}${badge(c)}<span class="gh-plan-chev">→</span></button>`;
  const liens = `<a class="gh-plan-l" href="${URL_GMAO}" target="_blank" rel="noopener" data-q="gmao camileia"><span class="gh-plan-ico">🛠️</span><span class="gh-plan-t"><b>GMAO Camileia</b><small>Ouvre la GMAO dans un nouvel onglet</small></span><span class="gh-plan-chev">↗</span></a>
    <a class="gh-plan-l" href="${URL_SHAREPOINT}" target="_blank" rel="noopener" data-q="sharepoint appsmm"><span class="gh-plan-ico">🔗</span><span class="gh-plan-t"><b>SharePoint</b><small>Site appsmm</small></span><span class="gh-plan-chev">↗</span></a>
    <a class="gh-plan-l" href="${urlMail(mountedUser)}" target="_blank" rel="noopener" data-q="mail outlook boite courrier"><span class="gh-plan-ico">✉️</span><span class="gh-plan-t"><b>Ma boîte mail</b><small>Outlook — ta propre boîte</small></span><span class="gh-plan-chev">↗</span></a>
    <a class="gh-plan-l" href="${URL_EURECIA}" target="_blank" rel="noopener" data-q="eurecia conges absences rh"><span class="gh-plan-ico">🌴</span><span class="gh-plan-t"><b>Eurecia</b><small>Ton espace (congés, absences…)</small></span><span class="gh-plan-chev">↗</span></a>
    ${mountedUser?.role === "super_admin" && !mountedUser?.apercu ? `<a class="gh-plan-l" href="https://claude.ai/new" target="_blank" rel="noopener" data-q="claude ia assistant"><span class="gh-plan-ico">✳️</span><span class="gh-plan-t"><b>Claude</b><small>Nouvelle conversation</small></span><span class="gh-plan-chev">↗</span></a>` : ""}`;
  const visibles = groupes.filter(g => g.l.length);
  const v2 = window.__interfaceMode === "plan2";
  const rec = v2 ? recents().map(id => cats.find(c => c.id === id)).filter(Boolean).slice(0, 5) : [];
  const alertesG = (g) => g.l.reduce((t, c) => t + ((c.badgeAtelier || 0) + (c.badgeSites || 0) || c.badge || 0), 0);
  if (v2) return `<section class="gh-tuiles gh-plan gh-plan2">
    ${cotesHTML(cats, info)}
    <div class="gh-plan-cmd"><span>&gt;</span><input id="gh-plan-q" placeholder="Rechercher un module… (Entrée pour ouvrir)" autocomplete="off"><kbd>${cats.length} modules</kbd></div>
    ${rec.length ? `<div class="gh-plan-rec"><span>Derniers ouverts</span>${rec.map(c => `<button type="button" data-cat="${c.id}"><i>${c.iconHTML || c.icon}</i>${esc(c.label)}</button>`).join("")}</div>` : ""}
    <div class="gh-plan-grille">${visibles.map((g, i) => { const a = alertesG(g); return `<div class="gh-plan-g" data-g style="--i:${i}">
      <div class="gh-plan-gt"><span class="gh-plan-num">${String(i + 1).padStart(2, "0")}</span><b>${esc(g.nom)}</b>${a ? `<span class="gh-plan-al">● ${a > 999 ? "999+" : a}</span>` : `<span class="gh-plan-okg">● OK</span>`}<span class="gh-plan-n">${g.l.length}</span></div>
      ${g.l.map(ligne).join("")}${g.nom === "Pilotage & outils" ? liens : ""}</div>`; }).join("")}
      ${visibles.some(g => g.nom === "Pilotage & outils") ? "" : `<div class="gh-plan-g" data-g><div class="gh-plan-gt"><span class="gh-plan-num">${String(visibles.length + 1).padStart(2, "0")}</span><b>Liens</b></div>${liens}</div>`}
    </div>
    <div class="gh-plan-legende"><svg viewBox="0 0 40 40" class="gh-nord" aria-hidden="true"><circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" stroke-width="1"/><path d="M20 5 L25 24 L20 20 L15 24 Z" fill="currentColor"/><text x="20" y="37" text-anchor="middle" font-size="7" fill="currentColor" font-family="monospace">N</text></svg>
      <span class="gh-echelle"><i></i><i></i><i></i><i></i></span><span>ÉCHELLE 1:100 · ${cats.length} modules · ${visibles.length} lots</span></div>
    </section>`;
  return `<section class="gh-tuiles gh-plan">
    <div class="gh-plan-cmd"><span>&gt;</span><input id="gh-plan-q" placeholder="Rechercher un module… (Entrée pour ouvrir)" autocomplete="off"><kbd>${cats.length} modules</kbd></div>
    <div class="gh-plan-grille">${visibles.map((g, i) => `<div class="gh-plan-g" data-g>
      <div class="gh-plan-gt"><span class="gh-plan-num">${String(i + 1).padStart(2, "0")}</span><b>${esc(g.nom)}</b><span class="gh-plan-n">${g.l.length}</span></div>
      ${g.l.map(ligne).join("")}${g.nom === "Pilotage & outils" ? liens : ""}</div>`).join("")}
      ${visibles.some(g => g.nom === "Pilotage & outils") ? "" : `<div class="gh-plan-g" data-g><div class="gh-plan-gt"><span class="gh-plan-num">${String(visibles.length + 1).padStart(2, "0")}</span><b>Liens</b></div>${liens}</div>`}
    </div></section>`;
}
function brancherPlan(racine) {
  racine.querySelectorAll(".gh-plan [data-cat]").forEach(b => b.addEventListener("click", () => noterRecent(b.dataset.cat), true));
  const q = racine.querySelector("#gh-plan-q"); if (!q) return;
  const filtrer = () => {
    const t = q.value.trim().toLowerCase();
    racine.querySelectorAll(".gh-plan-l").forEach(l => { l.hidden = !!t && !l.dataset.q.includes(t); });
    racine.querySelectorAll("[data-g]").forEach(g => { g.hidden = ![...g.querySelectorAll(".gh-plan-l")].some(l => !l.hidden); });
  };
  q.addEventListener("input", filtrer);
  q.addEventListener("keydown", (e) => { if (e.key === "Enter") { const p = [...racine.querySelectorAll(".gh-plan-l")].find(l => !l.hidden); p?.click(); } if (e.key === "Escape") { q.value = ""; filtrer(); } });
}
function degradePour(id) {
  let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [a, b] = DEGRADES_TUILES[h % DEGRADES_TUILES.length];
  return `linear-gradient(145deg, ${a}, ${b})`;
}

function totalEquipements() {
  return dossiers.reduce((s, d) => s + (d.sections || []).filter(sec => sec.concerne).length, 0);
}

// Options d'une liste de sites, rangées par association (dans l'ordre
// des associations de l'Administration) puis par sous-groupe et par nom.
function optionsSitesRangees(liste, selectionne = "") {
  const ordreAssoc = new Map(associations.map((a, i) => [a.nom, i]));
  const groupes = new Map();
  [...liste].sort((a, b) =>
    (ordreAssoc.get(a.association) ?? 999) - (ordreAssoc.get(b.association) ?? 999)
    || (a.association || "").localeCompare(b.association || "", "fr")
    || rangGroupe(a.groupe) - rangGroupe(b.groupe)
    || (a.groupe || "").localeCompare(b.groupe || "", "fr")
    || (a.nom || "").localeCompare(b.nom || "", "fr", { numeric: true })
  ).forEach(d => {
    const cle = [d.association || "Sans association", d.groupe].filter(Boolean).join(" — ");
    if (!groupes.has(cle)) groupes.set(cle, []);
    groupes.get(cle).push(d);
  });
  return [...groupes].map(([cle, ds]) => `<optgroup label="${esc(cle)}">${ds.map(d => `<option value="${d.id}" ${selectionne === d.id ? "selected" : ""}>${esc(d.nom)}</option>`).join("")}</optgroup>`).join("");
}

// ---- "Mon planning" pour les personnes hors roulement d'astreinte ----
// (ex. technicien espaces verts) : à la place du bloc Astreinte, elles
// voient leurs propres interventions (dont récurrences) et absences à
// venir. Le lien compte ↔ nom du planning se fait sur le nom affiché
// (nom complet, ou prénom seul comme dans les listes N1/N2).
const normNom = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
function personnePlanning(user, toutes) {
  // 1) Lien explicite posé dans Astreinte → Coordonnées (fiche technicien)
  const lie = Object.entries(coordonnees).find(([, c]) => c && c.uid && c.uid === user.uid);
  if (lie) return lie[0];
  // 2) À défaut, rapprochement par le nom
  const cibles = [user.nomPlanning, user.nom, (user.email || "").split("@")[0]].filter(Boolean).map(normNom);
  const prenom = normNom(user.nom).split(/\s+/)[0];
  return toutes.find(p => cibles.includes(normNom(p)))
    || toutes.find(p => prenom && normNom(p).split(/\s+/)[0] === prenom)
    || null;
}
// « Où je vais » : aujourd'hui / prochain jour ouvré, en gros et en couleur
// (tablette des techniciens en tournée sur site).
function blocOuJeVaisHTML(personne) {
  if (!personne || interventions === null) return "";
  const estMoi = n => normNom(n) === normNom(personne);
  const mesRecs = recurrences.filter(r => estMoi(r.person) && !r.supprimeLe && r.actif !== false);
  if (!mesRecs.length) return "";
  const couleurs = couleursSites(recurrences, personne);
  const ouvre = (d) => { let x = addDays(d, 1); while (x.getDay() === 0 || x.getDay() === 6) x = addDays(x, 1); return x; };
  const jour = (d) => {
    const k = dateKey(d);
    const abs = absences.find(a => estMoi(a.person) && a.start <= k && (a.end || a.start) >= k && compteCeJour(a, k));
    if (abs) return { abs };
    const reelle = interventions.find(i => estMoi(i.technicien) && i.date === k && i.recurrenceId && !i.supprimeLe);
    if (reelle) return { site: reelle.site, debut: reelle.heureDebut, fin: reelle.heureFin };
    const r = mesRecs.find(r => sansAbsences(genererOccurrencesRecurrence(r, addDays(d, 1)), r.person, absences).includes(k));
    return r ? { site: r.site, debut: r.heureDebut, fin: r.heureFin } : {};
  };
  const LIB = { conge: "🌴 Congé", rtt: "🌴 RTT", arret: "Arrêt", enfant: "Enfant malade", mtt: "Absent" };
  const ligne = (titre, d) => {
    const j = jour(d), nom = j.site ? siteCourt(j.site) : "", c = nom ? (couleurs.get(nom) || "#2563EB") : "";
    const texte = j.abs ? (LIB[j.abs.type] || "Absent") : nom || "Pas de tournée — demandes / urgences";
    const quand = d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
    return `<div style="border-radius:12px;padding:10px 12px;margin:6px 0;${c ? `background:${c};color:#fff` : "background:#fff;color:#1B2330;border:1px solid #ccd"}">
      <div style="font-size:12px;font-weight:700;opacity:.85;text-transform:uppercase;letter-spacing:.03em">${titre} · ${esc(quand)}</div>
      <div style="font-size:22px;font-weight:800;line-height:1.2;margin-top:2px">${c ? "📍 " : ""}${esc(texte)}</div>
      ${nom && j.debut ? `<div style="font-size:13px;opacity:.9">${esc(j.debut)}${j.fin ? ` – ${esc(j.fin)}` : ""}</div>` : ""}
    </div>`;
  };
  const auj = new Date(); auj.setHours(12, 0, 0, 0);
  const estOuvre = auj.getDay() !== 0 && auj.getDay() !== 6;
  const suivant = ouvre(auj), nomSuivant = suivant.getDay() === (auj.getDay() + 1) % 7 ? "Demain" : "Prochain jour";
  // Ni aujourd'hui ni le jour suivant en tournée (congé, pas de passage) : on montre la prochaine.
  let prochaine = "";
  if (!(estOuvre && jour(auj).site) && !jour(suivant).site) {
    let d = suivant;
    for (let n = 0; n < 20; n++) { d = ouvre(d); if (jour(d).site) { prochaine = ligne("Prochaine tournée", d); break; } }
  }
  return `<div class="gh-astreinte"><p class="gh-astreinte-titre">Où je vais</p>${estOuvre ? ligne("Aujourd'hui je suis à", auj) : ""}${ligne(nomSuivant === "Demain" ? "Demain je vais à" : "Prochain jour", suivant)}${prochaine}</div>`;
}
function blocMonPlanningHTML(personne) {
  const auj = dateKey(new Date());
  const fin = dateKey(addDays(new Date(), 14));
  const joursFR = iso => new Date(iso + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  if (interventions === null) return `<div class="gh-astreinte"><p class="gh-astreinte-titre">Mon planning</p><p class="gh-vide">Chargement…</p></div>`;
  const estMoi = n => normNom(n) === normNom(personne);
  const reelles = interventions.filter(i => estMoi(i.technicien) && i.date >= auj && i.date <= fin);
  // Passages récurrents (ex. espaces verts) pas encore générés en
  // interventions : calculés à la volée depuis la règle de récurrence.
  const dejaLa = new Set(reelles.filter(i => i.recurrenceId).map(i => i.recurrenceId + "|" + i.date));
  const prevues = recurrences.filter(r => estMoi(r.person) && !r.supprimeLe && r.actif !== false).flatMap(r =>
    sansAbsences(genererOccurrencesRecurrence(r, addDays(new Date(), 14)), r.person, absences)
      .filter(d => d >= auj && d <= fin && !dejaLa.has(r.id + "|" + d))
      .map(d => ({ date: d, heureDebut: r.heureDebut, heureFin: r.heureFin, site: r.site, type: r.type, recurrenceId: r.id })));
  const aVenir = [...reelles, ...prevues]
    .sort((a, b) => (a.date + (a.heureDebut || "")).localeCompare(b.date + (b.heureDebut || "")))
    .slice(0, 8);
  const abs = absences
    .filter(a => estMoi(a.person) && (a.end || a.start) >= auj && a.start <= fin)
    .sort((a, b) => (a.start || "").localeCompare(b.start || ""));
  const LIB_ABS = { conge: "Congé", rtt: "RTT", arret: "Arrêt", enfant: "Enfant malade", mtt: "Mi-temps thérapeutique" };
  return `
    <div class="gh-astreinte">
      <p class="gh-astreinte-titre">Mon planning — 15 prochains jours</p>
      ${abs.map(a => `<div class="gh-planning-ligne gh-planning-abs"><b>${esc(LIB_ABS[a.type] || "Absence")}</b><span>${joursFR(a.start)}${a.end && a.end !== a.start ? ` → ${joursFR(a.end)}` : ""}</span></div>`).join("")}
      ${aVenir.length === 0 ? `<p class="gh-vide">Aucune intervention prévue.</p>` : aVenir.map(i => `
        <div class="gh-planning-ligne ${i.date === auj ? "gh-planning-auj" : ""}">
          <b>${i.date === auj ? "Aujourd'hui" : joursFR(i.date)}${i.heureDebut ? ` · ${esc(i.heureDebut)}${i.heureFin ? `–${esc(i.heureFin)}` : ""}` : ""}</b>
          <span>${esc(i.site || "—")}${i.type ? ` · ${esc(i.type)}` : ""}${i.recurrenceId ? " 🔁" : ""}</span>
        </div>`).join("")}
    </div>`;
}

// Glisser-déposer des tuiles (souris et tactile, Pointer Events) dans la
// mosaïque en grille : la tuile suit le pointeur, un emplacement en
// pointillés montre où elle sera déposée, et le nouvel ordre complet est
// enregistré au lâcher — sans quitter le mode réorganisation.
function activerGlisserTuiles(grille) {
  if (!grille) return;
  const tuiles = () => [...grille.querySelectorAll(".gh-deplacable")];
  tuiles().forEach(item => {
    item.style.touchAction = "none";
    item.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest("[data-construction]")) return;
      e.preventDefault();
      const rect = item.getBoundingClientRect();
      const dx = e.clientX - rect.left, dy = e.clientY - rect.top;
      let bouge = false;
      const fantome = item.cloneNode(true);
      Object.assign(fantome.style, { position: "fixed", left: rect.left + "px", top: rect.top + "px", width: rect.width + "px", height: rect.height + "px", zIndex: 1000, pointerEvents: "none", opacity: ".9", transform: "scale(1.05)", boxShadow: "0 12px 28px rgba(0,0,0,.5)" });
      const place = document.createElement("div");
      place.className = "gh-tuile-place";
      place.style.height = rect.height + "px";
      const demarrer = () => {
        bouge = true;
        document.body.appendChild(fantome);
        item.after(place); item.style.display = "none";
        document.body.style.userSelect = "none";
      };
      const move = (ev) => {
        if (!bouge) { if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 6) return; demarrer(); }
        fantome.style.left = (ev.clientX - dx) + "px"; fantome.style.top = (ev.clientY - dy) + "px";
        for (const el of tuiles()) {
          if (el === item) continue;
          const r = el.getBoundingClientRect();
          if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
            if (ev.clientX < r.left + r.width / 2) el.before(place); else el.after(place);
            break;
          }
        }
      };
      const up = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        document.removeEventListener("pointercancel", up);
        if (!bouge) return;
        place.replaceWith(item); item.style.display = ""; fantome.remove();
        document.body.style.userSelect = "";
        const ordre = tuiles().map(el => el.dataset.tuileId);
        if (ordre.join() === catsRef.map(c => c.id).join()) return;
        if (modeReorganisation === "perso") {
          ordrePerso = ordre; catsRef = ordre.map(id => catsRef.find(c => c.id === id)).filter(Boolean);
          saveOrdreTuiles(mountedUser.uid, ordre).then(() => window.toast?.("✓ Ordre de tes tuiles enregistré")).catch(err => alert("Ordre non enregistré : " + (err?.message || err)));
        } else onReorderRef?.(ordre);
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
    });
  });
}

function blocCarteHTML() {
  const dossiersPourAssoc = filtreAssociation ? dossiers.filter(d => d.association === filtreAssociation) : dossiers;
  return `
    <section class="gh-carte gh-rouge">
      <div class="gh-filtres">
        <label>UG :<select id="hm-filtre-assoc"><option value="">Toutes</option>${associations.map(a => `<option value="${esc(a.nom)}" ${filtreAssociation === a.nom ? "selected" : ""}>${esc(a.nom)}</option>`).join("")}</select></label>
        <label>Site :<select id="hm-filtre-site"><option value="">Tous</option>${optionsSitesRangees(dossiersPourAssoc, filtreSite)}</select></label>
      </div>
      <div id="hm-carte-holder" class="gh-carte-holder"></div>
      <p id="hm-carte-statut" class="gh-carte-statut"></p>
    </section>`;
}

// La croix « retirer » n'apparaît qu'en mode « ✏️ Modifier » : sur téléphone,
// on appuyait dessus par erreur en voulant ouvrir les compteurs.
let modeEditionFavoris = false;
// Clôture du mois (admins) : du 25 au 7 du mois suivant, rappel de valider
// les heures d'astreinte du mois tant qu'il reste des interventions non validées.
let interventionsToutes = [];
function moisACloturer() {
  const d = new Date(), f = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}`;
  if (d.getDate() >= 25) return f(d);
  if (d.getDate() <= 7) return f(new Date(d.getFullYear(), d.getMonth() - 1, 1));
  return null;
}
// ---- Bandeau « urgences » (tout le monde) ----
// Demandes Critiques encore ouvertes + Urgentes arrivées depuis 3 jours.
// Chacun peut masquer une alerte (« Vu ») — mémorisé dans Firestore
// (favoris-sites/{uid}), avec le navigateur comme cache.
let urgences = [], uidTechSeul = null, ecranGeneral = false; // technicien : on cache les urgences attribuées à un autre
let nouvelles = [];
let msgsCam = []; // nouveaux messages de demandeurs (échanges Camileia)
let uidVues = null;
const CLE_URG_VUES = "etablieres-urgences-vues";
const CLE_NOUV_VUES = "etablieres-nouvelles-vues";
const lireVues = (cle) => { try { return new Set(JSON.parse(localStorage.getItem(cle) || "[]")); } catch { return new Set(); } };
function fusionnerVues(cle, distantes) {
  if (!Array.isArray(distantes) || !distantes.length) return;
  const v = lireVues(cle); distantes.forEach(id => v.add(id));
  try { localStorage.setItem(cle, JSON.stringify([...v].slice(-400))); } catch {}
  memVues[cle] = new Set([...(memVues[cle] || []), ...v]);
}
// Copie en mémoire : si le navigateur refuse le stockage, le « Vu » tient quand même.
const memVues = {};
function vues(cle) { return new Set([...lireVues(cle), ...(memVues[cle] || [])]); }
function marquerVus(cle, champ, ids) {
  const v = vues(cle); ids.forEach(id => v.add(id));
  const liste = [...v].slice(-400);
  memVues[cle] = new Set(liste);
  try { localStorage.setItem(cle, JSON.stringify(liste)); } catch {}
  if (uidVues) saveVues(uidVues, champ, liste).catch(e => console.error("saveVues:", e));
  render();
}
function urgencesAAfficher() {
  if (ecranGeneral) return [...urgences].sort((a, b) => (a.urgence === "Critique" ? 0 : 1) - (b.urgence === "Critique" ? 0 : 1) || (b.importeMs || 0) - (a.importeMs || 0));
  const vuesU = vues(CLE_URG_VUES), limite = Date.now() - 3 * 86400000;
  const recente = (u) => (u.importeMs && u.importeMs >= limite) || (u.dateDemande && new Date(u.dateDemande + "T00:00:00").getTime() >= limite);
  return urgences.filter(u => !vuesU.has(u.id) && !(uidTechSeul && u.attribueA && u.attribueA !== uidTechSeul) && (u.urgence === "Critique" || recente(u)))
    .sort((a, b) => (a.urgence === "Critique" ? 0 : 1) - (b.urgence === "Critique" ? 0 : 1) || (b.importeMs || 0) - (a.importeMs || 0));
}
function bandeauUrgencesHTML() {
  // Agents d'entretien (dispositif MNA, ménage, mi-temps) : pas de bandeau des urgences maintenance.
  if (["menage", "mi_temps"].includes(mountedUser?.role)) return "";
  // Suivi des demandes en standby (🚧) : plus de bandeau pour les autres.
  if (modulesMasquesPour(mountedUser).includes("suivi-demandes")) return "";
  const l = urgencesAAfficher(); if (!l.length) return "";
  const cliquable = catsRef.some(c => c.id === "suivi-demandes");
  return `<section class="gh-urgences ${replieCls("urgences")}">
    <button type="button" class="gh-urg-tete gh-urg-plier" data-plier="urgences">🚨 <b>${l.length} demande${l.length > 1 ? "s" : ""} urgente${l.length > 1 ? "s" : ""}</b><span>à traiter en priorité</span>${flechePlier("urgences")}</button>
    <div class="gh-urg-liste">${l.slice(0, ecranGeneral ? 15 : 4).map(u => `
      <div class="gh-urg ${u.urgence === "Critique" ? "crit" : ""}">
        <${cliquable ? `button type="button" data-urg-ouvrir="${esc(u.id)}" data-urg-site="${esc(u.site || "")}"` : "div"} class="gh-urg-corps">
          <span class="gh-urg-badge">${u.urgence === "Critique" ? "CRITIQUE" : "URGENT"}</span>
          <span class="gh-urg-txt"><b>${esc(u.numero || "")} · ${esc(u.site || "")}${u.local ? ` · 📍 ${esc(u.local)}` : ""}</b><small>${esc((u.descriptif || "").slice(0, 110))}</small>${pastilleAction(u.action)}</span>
          ${cliquable ? `<span class="gh-urg-go">Voir →</span>` : ""}
        </${cliquable ? "button" : "div"}>
        ${ecranGeneral ? "" : `<button type="button" class="gh-urg-vu" data-urg-vu="${esc(u.id)}" title="Masquer cette alerte">✓ Vu</button>`}
      </div>`).join("")}
      ${l.length > (ecranGeneral ? 15 : 4) ? `<div class="gh-urg-plus">+ ${l.length - (ecranGeneral ? 15 : 4)} autre(s) urgence(s)</div>` : ""}
    </div></section>`;
}

// Pastille « action attribuée » sur les bandeaux (visible par tous).
const pastilleAction = (a) => !a ? "" : `<span class="gh-act ${a.fait ? "fait" : a.imm ? "imm" : ""}" title="${esc(a.texte || "")}">${a.fait ? "✓ Action faite" : `${a.imm ? "🚨" : "📌"} Action → ${esc(a.pour || "?")}`}</span>`;
// ---- Notification « 💬 nouveaux commentaires » (technicien référent du site) ----
let comDemandes = [], comAff = {}, comDocs = [];
const cleSiteC = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
function calculerComNotifs(user) {
  const mesSites = new Set(Object.entries(comAff).filter(([, l]) => (l || []).includes(user.uid)).map(([n]) => cleSiteC(n)));
  let vu = { base: Date.now(), sites: {} };
  try { const v = JSON.parse(localStorage.getItem(`etablieres-dps-vu-${user.uid}`) || "null"); if (v && v.base) vu = v; } catch {}
  const vuSite = (site) => { const e = Object.entries(vu.sites || {}).find(([n]) => cleSiteC(n) === cleSiteC(site)); return e ? e[1] : vu.base; };
  const ferme = (st) => /^(realis|annul|arbitrage)/.test(String(st || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
  comDemandes = mesSites.size ? comDocs.filter(d => !d.lieeA && !d.supprimeeLe && !ferme(d.statut) && d.commentaireTech && d.commentaireMajMs && mesSites.has(cleSiteC(d.site))
    && (d.commentaireMajPar || "") !== (user.nom || "") && d.commentaireMajMs > vuSite(d.site)) : [];
  scheduleRender();
}

// Bandeaux de l'accueil réductibles (choix mémorisé sur ce poste).
const CLE_BANDEAUX_REPLIES = "etablieres-bandeaux-replies";
function bandeauxReplies() { try { return JSON.parse(localStorage.getItem(CLE_BANDEAUX_REPLIES) || "[]"); } catch { return []; } }
const replieCls = (cle) => bandeauxReplies().includes(cle) ? "replie" : "";
const flechePlier = (cle) => `<i class="gh-plier">${bandeauxReplies().includes(cle) ? "▼ Afficher" : "▲ Réduire"}</i>`;
function basculerBandeau(cle) {
  const l = bandeauxReplies();
  const n = l.includes(cle) ? l.filter(x => x !== cle) : [...l, cle];
  try { localStorage.setItem(CLE_BANDEAUX_REPLIES, JSON.stringify(n)); } catch {}
}

// ---- Bandeau « dépôt de stock à faire » (technicien titulaire du site) ----
let depotTit = null, depotItems = [], depotItemsCle = "", depotItemsUnsub = null, depotMod = null, depotUser = null;
function sitesDepotTitulaire(user) {
  if (!depotMod || depotTit === null || !user?.uid) return [];
  return dossiers.filter(d => d.stockDeporte && !d.supprimeLe && depotMod.titulairesDuSite({ id: d.id, nom: d.nom }, depotTit, comAff).includes(user.uid));
}
function calculerDepots(user) {
  if (!depotMod || depotTit === null) return;
  const ids = sitesDepotTitulaire(user).map(d => d.id).sort();
  const cle = ids.join(",");
  if (cle !== depotItemsCle) {
    depotItemsCle = cle; depotItemsUnsub?.(); depotItemsUnsub = null; depotItems = [];
    if (ids.length) depotItemsUnsub = depotMod.watchArticlesDesSites(ids, (l) => { depotItems = l; scheduleRender(); });
  }
  scheduleRender();
}
function bandeauDepotsHTML() {
  if (!depotItems.length || !catsRef.some(c => c.id === "stock-deporte")) return "";
  const sites = sitesDepotTitulaire(depotUser).map(d => {
    const manquants = depotItems.filter(it => it.dossierId === d.id && (it.quantite ?? 0) < (it.quantiteCible ?? 0));
    return { d, nb: manquants.length, unites: manquants.reduce((s, it) => s + (it.quantiteCible ?? 0) - (it.quantite ?? 0), 0) };
  }).filter(x => x.nb > 0);
  if (!sites.length) return "";
  return `<section class="gh-urgences gh-logts ${replieCls("depot")}">
    <button type="button" class="gh-urg-tete gh-urg-plier" data-plier="depot">📥 <b>Dépôt de stock à faire</b><span>Produits à déposer sur ${sites.length > 1 ? "tes sites" : "ton site"}</span>${flechePlier("depot")}</button>
    <div class="gh-urg-liste">${sites.map(x => `
      <div class="gh-urg">
        <button type="button" data-depot-ouvrir="${esc(x.d.id)}" class="gh-urg-corps">
          <span class="gh-urg-badge">${x.unites} produit${x.unites > 1 ? "s" : ""}</span>
          <span class="gh-urg-txt"><b>${esc(x.d.nom || "Site")}</b><small>${x.nb} article${x.nb > 1 ? "s" : ""} sous la quantité cible</small></span>
          <span class="gh-urg-go">Déposer →</span>
        </button>
      </div>`).join("")}
    </div></section>`;
}

// ---- Bandeau « logements à faire » (technicien, 5 jours avant) ----
let mesLogements = [];
function bandeauLogementsHTML() {
  if (!mesLogements.length) return "";
  const auj = new Date(); auj.setHours(0, 0, 0, 0);
  const lib = (d) => { const x = new Date(d + "T00:00:00"); const j = Math.round((x - auj) / 86400000); return j === 0 ? "aujourd'hui" : j === 1 ? "demain" : j < 0 ? `en retard (${x.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })})` : x.toLocaleDateString("fr-FR", { weekday: "long", day: "2-digit", month: "2-digit" }); };
  const jourJ = mesLogements.some(x => x.date <= new Date(auj.getTime() - auj.getTimezoneOffset() * 60000).toISOString().slice(0, 10));
  const sup = ["super_admin", "admin", "n1"].includes(mountedUser?.role);
  return `<section class="gh-urgences gh-logts ${jourJ ? "jour-j" : ""} ${replieCls("logts")}">
    <button type="button" class="gh-urg-tete gh-urg-plier" data-plier="logts">🏠 <b>${mesLogements.length} logement${mesLogements.length > 1 ? "s" : ""} à faire</b><span>Bâtiments A / B — les 5 prochains jours</span>${flechePlier("logts")}</button>
    <div class="gh-urg-liste">${mesLogements.map(x => `
      <div class="gh-urg ${lib(x.date) === "aujourd'hui" || lib(x.date).startsWith("en retard") ? "jour-j" : ""}">
        <button type="button" data-logts-ouvrir class="gh-urg-corps">
          <span class="gh-urg-badge">${esc(lib(x.date))}${x.creneau ? ` · ${x.creneau === "matin" ? "matin" : "après-midi"}` : ""}</span>
          <span class="gh-urg-txt"><b>Chambre ${esc(x.numero)} · ${esc(x.bat)} · ${esc(x.etage)}${sup && x.pour ? ` · 👷 ${esc(x.pour)}` : ""}</b>${x.note ? `<small>${esc(x.note)}</small>` : ""}</span>
          <span class="gh-urg-go">Ouvrir →</span>
        </button>
      </div>`).join("")}
    </div></section>`;
}

// ---- Bandeau « actions immédiates » (la personne concernée) ----
let immediates = {};
function bandeauImmediatHTML() {
  const vus = new Set(), l = [];
  Object.values(immediates).flat().forEach(x => { if (!vus.has(x.id)) { vus.add(x.id); l.push(x); } });
  if (!l.length) return "";
  const cliquable = catsRef.some(c => c.id === "suivi-demandes");
  return `<section class="gh-urgences gh-immediat ${replieCls("immediat")}">
    <button type="button" class="gh-urg-tete gh-urg-plier" data-plier="immediat">🚨 <b>${l.length} action${l.length > 1 ? "s" : ""} immédiate${l.length > 1 ? "s" : ""} à faire</b><span>reste affiché tant que ce n'est pas fait</span>${flechePlier("immediat")}</button>
    <div class="gh-urg-liste">${l.map(x => `
      <div class="gh-urg crit">
        <${cliquable ? `button type="button" data-urg-ouvrir="${esc(x.id)}" data-urg-site="${esc(x.site || "")}"` : "div"} class="gh-urg-corps">
          <span class="gh-urg-badge">IMMÉDIAT</span>
          <span class="gh-urg-txt"><b>${esc(x.numero || "")} · ${esc(x.site || "")}${x.local ? ` · 📍 ${esc(x.local)}` : ""}</b><small>${esc(x.actionTexte || "")}${x.actionPar ? ` — de ${esc(x.actionPar)}` : ""}</small></span>
          ${cliquable ? `<span class="gh-urg-go">Ouvrir →</span>` : ""}
        </${cliquable ? "button" : "div"}>
      </div>`).join("")}
    </div></section>`;
}

// ---- Bandeau « nouveaux messages » (échanges avec le demandeur, Camileia) ----
function bandeauMessagesHTML() {
  const l = msgsCam || []; if (!l.length) return "";
  const cliquable = catsRef.some(c => c.id === "suivi-demandes");
  return `<section class="gh-nouv">
    <div class="gh-nouv-tete">💬 <b>${l.length} nouveau${l.length > 1 ? "x" : ""} message${l.length > 1 ? "s" : ""} de demandeur${l.length > 1 ? "s" : ""}</b></div>
    <div class="gh-urg-liste">${l.slice(0, 5).map(n => `
      <div class="gh-urg">
        <${cliquable ? `button type="button" data-urg-ouvrir="${esc(n.id)}" data-urg-site="${esc(n.site || "")}"` : "div"} class="gh-urg-corps gh-nouv-corps">
          <span class="gh-urg-txt"><b>${esc(n.numero || "")} · ${esc(n.site || "")}${n.local ? ` · 📍 ${esc(n.local)}` : ""}</b><small>${n.auteur ? `<b>${esc(n.auteur)} :</b> ` : ""}${esc((n.texte || "").slice(0, 110))}</small></span>
          ${cliquable ? `<span class="gh-urg-go">Lire →</span>` : ""}
        </${cliquable ? "button" : "div"}>
      </div>`).join("")}
      ${l.length > 5 ? `<div class="gh-urg-plus">+ ${l.length - 5} autre${l.length - 5 > 1 ? "s" : ""}</div>` : ""}
    </div></section>`;
}

// ---- Bandeau « nouvelles demandes » (superviseurs) ----
function bandeauNouvellesHTML() {
  const v = vues(CLE_NOUV_VUES);
  const l = nouvelles.filter(n => !v.has(n.id)); if (!l.length) return "";
  const cliquable = catsRef.some(c => c.id === "suivi-demandes");
  return `<section class="gh-nouv">
    <div class="gh-nouv-tete">🆕 <b>${l.length} nouvelle${l.length > 1 ? "s" : ""} demande${l.length > 1 ? "s" : ""}</b>
      <button type="button" class="gh-nouv-tout" data-nouv-toutvu>✓ Tout vu</button></div>
    <div class="gh-urg-liste">${l.slice(0, 5).map(n => `
      <div class="gh-urg">
        <${cliquable ? `button type="button" data-urg-ouvrir="${esc(n.id)}" data-urg-site="${esc(n.site || "")}" data-nouv-id="${esc(n.id)}"` : "div"} class="gh-urg-corps gh-nouv-corps">
          ${["Urgent", "Critique"].includes(n.urgence) ? `<span class="gh-urg-badge">${n.urgence === "Critique" ? "CRITIQUE" : "URGENT"}</span>` : ""}
          <span class="gh-urg-txt"><b>${esc(n.numero || "")} · ${esc(n.site || "")}${n.local ? ` · 📍 ${esc(n.local)}` : ""}</b><small>${esc((n.descriptif || "").slice(0, 110))}</small>${pastilleAction(n.action)}</span>
          ${cliquable ? `<span class="gh-urg-go">Voir →</span>` : ""}
        </${cliquable ? "button" : "div"}>
        <button type="button" class="gh-urg-vu" data-nouv-vu="${esc(n.id)}" title="Masquer">✓ Vu</button>
      </div>`).join("")}
      ${l.length > 5 ? `<div class="gh-urg-plus">+ ${l.length - 5} autre${l.length - 5 > 1 ? "s" : ""}</div>` : ""}
    </div></section>`;
}

function blocCompteursEtFavorisHTML() {
  const favorisIds = chargerFavoris();
  const favorisDossiers = favorisIds.map(id => dossiers.find(d => d.id === id)).filter(Boolean);
  const dispoPourAjout = dossiers.filter(d => !favorisIds.includes(d.id)).sort((a, b) => (a.nom || "").localeCompare(b.nom || ""));
  const peutRelever = catsRef.some(c => c.id === "compteurs");
  return `
    <div class="gh-milieu">
      <section class="gh-panneau-clair gh-compteurs">
        <div><b>${dossiers.length}</b><span>Sites</span></div>
        <div class="gh-sep"></div>
        <div><b>${nbCompteurs === null ? "—" : nbCompteurs}</b><span>Compteurs</span></div>
      </section>
      <section class="gh-panneau-clair gh-favoris">
        <h3>${mountedUser.apercu ? `Favoris de ${esc(mountedUser.nom || mountedUser.email)}` : "Mes sites favoris"}${favorisDossiers.length ? `<button type="button" class="gh-fav-edit ${modeEditionFavoris ? "on" : ""}" id="hm-fav-edit">${modeEditionFavoris ? "✓ Terminé" : "✏️ Modifier"}</button>` : ""}</h3>
        ${favorisErreur ? `<p class="gh-vide" style="color:#C23B27">⚠️ Favoris indisponibles${favorisErreur.code === "permission-denied" ? " — règles Firestore à republier (favoris-sites)" : ""}.</p>` : ""}
        <div class="gh-favoris-liste">
          ${favorisDossiers.length === 0 ? `<p class="gh-vide">Aucun site épinglé.</p>` : favorisDossiers.map(d => `
            <div class="gh-favori">
              <button data-ouvrir-favori="${d.id}">${esc(d.nom)}</button>
              <span class="gh-favori-actions">
                ${peutRelever && d.compteursActifs && !modeEditionFavoris ? `<button class="gh-raccourci gh-releve-gros" data-relever-site="${d.id}" title="Compteurs de ce site">🎛️ <span>Relever</span></button>` : ""}
                ${modeEditionFavoris ? `<button class="gh-favori-suppr gh-favori-suppr-gros" data-retirer-favori="${d.id}" title="Retirer">✕ Retirer</button>` : ""}
              </span>
            </div>`).join("")}
        </div>
        ${dispoPourAjout.length > 0 ? `
          <div class="gh-favori-ajout">
            <select id="hm-favori-select"><option value="">— Choisir un site à ajouter —</option>${optionsSitesRangees(dispoPourAjout)}</select>
            <button class="gh-bouton-rouge" id="hm-favori-ajouter">＋ Ajouter un site</button>
          </div>` : ""}
      </section>
    </div>`;
}

function attacherEcouteursBlocSites() {
  document.getElementById("hm-fav-edit")?.addEventListener("click", () => { modeEditionFavoris = !modeEditionFavoris; render(); });
  document.getElementById("hm-filtre-assoc")?.addEventListener("change", (e) => { filtreAssociation = e.target.value; filtreSite = ""; render(); });
  document.getElementById("hm-filtre-site")?.addEventListener("change", (e) => { filtreSite = e.target.value; render(); });
  mountedContainer.querySelectorAll("[data-ouvrir-favori]").forEach(btn => {
    btn.addEventListener("click", () => onSelectRef("sites", btn.dataset.ouvrirFavori));
  });
  mountedContainer.querySelectorAll("[data-relever-site]").forEach(btn => {
    btn.addEventListener("click", () => {
      window.compteursRapideSiteDeepLinkId = btn.dataset.releverSite;
      onSelectRef("compteurs");
    });
  });
  // Suppression d'un favori en deux temps : 1er clic = le bouton passe en
  // "Retirer ?" (4 s pour se raviser), 2e clic = fenêtre de confirmation.
  mountedContainer.querySelectorAll("[data-retirer-favori]").forEach(btn => {
    let arme = null;
    btn.addEventListener("click", async () => {
      const id = btn.dataset.retirerFavori;
      if (!arme) {
        btn.textContent = "Retirer ?"; btn.classList.add("gh-favori-suppr-arme");
        arme = setTimeout(() => { arme = null; btn.textContent = "✕"; btn.classList.remove("gh-favori-suppr-arme"); }, 4000);
        return;
      }
      clearTimeout(arme); arme = null;
      const nom = dossiers.find(d => d.id === id)?.nom || "ce site";
      const ok = window.confirmDialog
        ? await window.confirmDialog(`Retirer « ${nom} » des sites favoris${mountedUser.apercu ? ` de ${mountedUser.nom || mountedUser.email}` : ""} ?`, { texteValider: "Retirer" })
        : confirm(`Retirer « ${nom} » des sites favoris ?`);
      if (!ok) { btn.textContent = "✕"; btn.classList.remove("gh-favori-suppr-arme"); return; }
      sauvegarderFavoris(chargerFavoris().filter(x => x !== id));
    });
  });
  document.getElementById("hm-favori-ajouter")?.addEventListener("click", () => {
    const id = document.getElementById("hm-favori-select")?.value;
    if (!id) return;
    const liste = chargerFavoris();
    if (!liste.includes(id)) sauvegarderFavoris([...liste, id]);
  });

  if (carteInstance) { carteInstance.detruire(); carteInstance = null; }
  const holder = document.getElementById("hm-carte-holder");
  if (holder) {
    carteInstance = initCarteSites(holder, sitesFiltresPourCarte(), {
      onOpenSite: (id) => onSelectRef("sites", id),
      editable: ["super_admin", "admin", "n1"].includes(mountedUser?.role),
      onStatut: (texte) => { const el = document.getElementById("hm-carte-statut"); if (el) el.textContent = texte; },
    });
  }
}

function render() {
  if (!mountedContainer || !mountedUser) return;
  if (!document.contains(mountedContainer)) { cleanup(); return; }
  const today = new Date();
  const inRange = today >= addDays(YEAR_START, -7) && today <= addDays(YEAR_END, 7);
  const refDate = inRange ? today : YEAR_START;
  // Une personne peut figurer dans les listes N1/N2 (note de frais,
  // interventions, planning individuel...) sans jamais être tirée au sort
  // dans le roulement d'astreinte (ex. gael, ajouté seulement pour ses
  // congés, décoché "Astreinte" dans "Noms des personnes") : comme dans
  // l'onglet Calendrier, on calcule le roulement sur une version filtrée
  // des listes, jamais sur `people` brut — sinon la bulle d'accueil peut
  // afficher quelqu'un de non-astreinte comme titulaire du jour.
  const astreinteActive = people.astreinteActive || {};
  const peopleAstreinte = {
    ...people,
    n1: people.n1.filter(nom => astreinteActive[nom] !== false),
    n2: people.n2.filter(nom => astreinteActive[nom] !== false),
  };
  const hasPeople = peopleAstreinte.n1.length > 0 && peopleAstreinte.n2.length > 0;

  let n1 = null, n2 = null, holidayToday = null, next = null;
  if (hasPeople) {
    const { titN1, titN2 } = computeWeeklyTitulaires(peopleAstreinte, absences);
    n1 = resolveDayN1(refDate, peopleAstreinte, absences, titN1);
    n2 = resolveDayN2(refDate, peopleAstreinte, absences, titN2);
    holidayToday = HOLIDAYS.get(dateKey(refDate));
    if (inRange) next = nextHandover(refDate, peopleAstreinte, absences, titN1, resolveDayN1, 3);
  }
  const confirmedRecord = next ? transferts.find(t => t.id === dateKey(next.date)) : null;

  if (debugForce) { next = { from: "Test A", to: "Test B", date: refDate, daysUntil: 0 }; }

  const estAdmin = mountedUser.role === "admin" || mountedUser.role === "super_admin";
  const toutesPersonnes = [...new Set([...(people.n1 || []), ...(people.n2 || [])])];
  const maPersonne = personnePlanning(mountedUser, toutesPersonnes);
  const horsAstreinte = !!maPersonne && !peopleAstreinte.n1.includes(maPersonne) && !peopleAstreinte.n2.includes(maPersonne);
  // Aussi pour ceux d'astreinte : le bloc « Où je vais » a besoin de leurs tournées.
  if (maPersonne && !interventionsUnsub) {
    const u1 = watchInterventionsDepuis(dateKey(new Date()), (l) => { interventions = l; scheduleRender(); });
    const u2 = watchRecurrences((l) => { recurrences = l; scheduleRender(); });
    interventionsUnsub = () => { u1(); u2(); };
  }
  // Interventions dont le technicien doit saisir ses horaires au retour.
  const suitAstreinte = ["technicien", "super_admin", "admin", "n1"].includes(mountedUser.role) || (!!maPersonne && [...(people.n1 || []), ...(people.n2 || [])].includes(maPersonne));
  if (suitAstreinte && !aCompleterUnsub) {
    const u1 = watchInterventionsACompleter((l) => {
      interventionsACompleter = l.filter(i => i.horairesACompleter && !i.sansDeplacement && !i.supprimeLe);
      scheduleRender();
    });
    // Clôture du mois (admins) : seulement le mois concerné.
    // Administrateurs : aussi le mois en cours, pour le rappel des heures d'astreinte du mois.
    const d0 = new Date(), moisCourant = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, "0")}`;
    const mois = estAdmin ? (moisACloturer() || (mountedUser.role === "admin" ? moisCourant : null)) : null;
    const u2 = mois ? watchInterventionsDepuis(`${mois}-01`, (l) => { interventionsToutes = l; scheduleRender(); }) : null;
    aCompleterUnsub = () => { u1(); u2 && u2(); };
  }
  // Heure de reprise après une intervention d'astreinte (repos de 11 h) : affichée à la personne qui est intervenue.
  if (suitAstreinte && maPersonne && !reposUnsub) reposUnsub = watchInterventionsDepuis(dateKey(addDays(new Date(), -1)), (l) => { interventionsRepos = l; scheduleRender(); });
  const bandeauReprise = (() => {
    if (!maPersonne) return null;
    const moi = (x) => String(x || "").trim().toLowerCase() === String(maPersonne).trim().toLowerCase();
    const finDe = (date, hD, hF) => {
      if (!date || !hD || !hF) return null;
      const [a, b] = hD.split(":").map(Number), [c, d] = hF.split(":").map(Number);
      const deb = new Date(date + "T00:00:00"); deb.setHours(a, b, 0, 0);
      const fin = new Date(date + "T00:00:00"); fin.setHours(c, d, 0, 0);
      if (fin <= deb) fin.setDate(fin.getDate() + 1);
      return fin;
    };
    const fins = [];
    interventionsRepos.filter(i => !i.supprimeLe && !i.sansDeplacement && !(i.recurrenceId || i.origine === "planning")).forEach(i => {
      if (moi(i.technicien)) { const f = finDe(i.date, i.heureDebut, i.heureFin); if (f) fins.push(f); }
      (i.appuis || []).filter(a => a.mode === "deplacement" && moi(a.personne)).forEach(a => { const f = finDe(i.date, a.heureDebut, a.heureFin); if (f) fins.push(f); });
    });
    if (!fins.length) return null;
    const fin = new Date(Math.max(...fins));
    const maintenant = new Date();
    if (maintenant - fin > 24 * 3600 * 1000) return null;
    const repos = new Date(fin.getTime() + 11 * 3600 * 1000);
    const [hR, mR] = (people.heureRepriseDefaut || "08:00").split(":").map(Number);
    const normale = new Date(fin); normale.setHours(hR, mR, 0, 0);
    if (fin >= normale) normale.setDate(normale.getDate() + 1);
    const reprise = repos > normale ? repos : normale;
    if (maintenant >= reprise) return null;
    const hm = (d) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    const jour = (d) => dateKey(d) === dateKey(maintenant) ? "aujourd'hui" : dateKey(d) === dateKey(addDays(maintenant, 1)) ? "demain" : d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
    return { decale: repos > normale, titre: `Reprise ${jour(reprise)} à ${hm(reprise)}`,
      detail: repos > normale ? `Repos de 11 h après ton retour d'astreinte à ${hm(fin)} : prise de poste décalée (au lieu de ${hm(normale)}).` : `Retour d'astreinte à ${hm(fin)} : le repos de 11 h est respecté, prise de poste à l'heure habituelle.` };
  })();
  const afficherSites = catsRef.some(c => c.id === "sites") && dossiers.length > 0;

  // ---- Notifications (panneau de droite) ----
  const notifs = [];
  // Alertes stock (notifications + pastilles des tuiles) : réservées à la
  // gestion (Super Admin, Admin, Superviseur) — inutiles pour un
  // technicien ou un agent, qui ne passe pas les commandes.
  const voitAlertesStock = ["super_admin", "admin", "n1"].includes(mountedUser.role);
  if (!voitAlertesStock) catsRef = catsRef.map(c => (c.badgeAtelier || c.badgeSites) ? { ...c, badgeAtelier: null, badgeSites: null } : c);
  // Mon ordre à moi (sauf quand un admin range l'ordre commun) ; les nouvelles tuiles gardent leur place commune, à la suite.
  if (ordrePerso && modeReorganisation !== "tous") { const rang = (id) => { const i = ordrePerso.indexOf(id); return i < 0 && id === "direct" ? -1 : i < 0 ? 1000 + catsRef.findIndex(c => c.id === id) : i; }; catsRef = [...catsRef].sort((a, b) => rang(a.id) - rang(b.id)); }
  catsRef.forEach(c => {
    if (c.badgeAtelier) notifs.push({ cat: c.id, icone: "🔧", texte: `${c.badgeAtelier} alerte(s) stock atelier`, niveau: "rouge" });
    if (c.badgeSites) notifs.push({ cat: c.id, icone: "🏢", texte: `${c.badgeSites} alerte(s) stock déporté (sites)`, niveau: "orange" });
    if (c.id === "suivi-demandes") {
      if (c.badgeValider) notifs.push({ cat: c.id, sub: "valider", icone: "⏳", texte: `${c.badgeValider} demande${c.badgeValider > 1 ? "s" : ""} à valider — réalisée${c.badgeValider > 1 ? "s" : ""} par les techniciens`, niveau: "orange" });
      if (c.badgeActions) notifs.push({ cat: c.id, sub: "actions", icone: "📌", texte: `${c.badgeActions} action${c.badgeActions > 1 ? "s" : ""} / retour${c.badgeActions > 1 ? "s" : ""} à voir — Suivi des demandes`, niveau: "orange" });
      return;
    }
    if (!c.badgeAtelier && !c.badgeSites && c.badge) notifs.push({ cat: c.id, icone: c.icon, texte: `${c.badge} élément(s) à traiter — ${c.label}`, niveau: "rouge" });
  });
  if (next && !debugForce) notifs.push({ cat: "astreinte", icone: "📞", texte: `Transfert d'astreinte ${next.daysUntil === 0 ? "aujourd'hui" : next.daysUntil === 1 ? "demain" : `dans ${next.daysUntil} j`} : ${next.from} → ${next.to}`, niveau: confirmedRecord ? "vert" : "orange" });
  // Les retards de ménage concernent les agents d'entretien et le super admin, pas les
  // administrateurs (assistante maintenance) : eux ont le rappel des heures d'astreinte du mois.
  if (sitesMenage && fichesMenage && mountedUser.role !== "admin") {
    const agent = ["menage", "mi_temps"].includes(mountedUser.role);
    const limite = dateKey(addDays(new Date(), -70));
    // Un agent ne voit que les sites sur lesquels il a rempli une fiche récemment.
    const sitesVises = agent
      ? sitesMenage.filter(s => fichesMenage.some(f => f.siteId === s.id && f.agentUid === mountedUser.uid && (f.weekStart || "") >= limite))
      : sitesMenage;
    try {
      retardsPeriodiques(sitesVises, fichesMenage).forEach(({ site, retards }) => {
        notifs.push({ cat: "disp-" + (site.dispositif || "Dispositif MNA"), icone: "🧽", texte: `${site.name} : ${retards.length} tâche(s) du mois en retard (${retards.slice(0, 2).map(r => r.task.label).join(", ")}${retards.length > 2 ? "…" : ""})`, niveau: "rouge" });
      });
    } catch (e) { console.error("retardsPeriodiques:", e); }
  }
  const nrmIv = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const mesACompleter = suitAstreinte ? interventionsACompleter.filter(i => (i.technicienUid && i.technicienUid === mountedUser.uid) || (maPersonne && nrmIv(i.technicien) === nrmIv(maPersonne))).sort((a, b) => (a.date || "").localeCompare(b.date || "")) : [];
  if (suitAstreinte && interventionsACompleter.length && !mesACompleter.length && mountedUser.role !== "technicien") {
    notifs.push({ cat: "astreinte", sub: "interventions", icone: "🕒", texte: `${interventionsACompleter.length} intervention${interventionsACompleter.length > 1 ? "s" : ""} en attente des horaires du technicien`, niveau: "orange" });
  }
  let bandeauAstreinte = null; // bandeau jaune de rappel (administrateurs) : heures d'astreinte à valider
  if (["admin", "super_admin"].includes(mountedUser.role)) {
    const mois = moisACloturer();
    if (mois) {
      const [ca, cm] = mois.split("-").map(Number);
      // Même calcul que l'écran « Clôture » : seulement les interventions avec un intervenant (pas les appels réglés
      // par téléphone), et pas celles des intervenants au forfait jours (payés en août, relevé annuel).
      const forfait = (nom) => { const n = nrmIv(nom), p = n.split(/\s+/)[0]; const e = Object.entries(coordonnees).find(([k]) => nrmIv(k) === n) || Object.entries(coordonnees).find(([k]) => nrmIv(k).split(/\s+/)[0] === p); return !!e?.[1]?.forfaitJours; };
      const aValider = interventionsToutes.filter(i => !i.supprimeLe && !(i.recurrenceId || i.origine === "planning") && !i.transmis && i.technicien && (i.date || "").startsWith(mois) && (cm === 8 || !forfait(i.technicien))).length;
      const nomMois = new Date(ca, cm - 1, 1).toLocaleDateString("fr-FR", { month: "long" });
      if (aValider && mountedUser.role === "admin") bandeauAstreinte = { mois, titre: `Clôture de ${nomMois} : heures d'astreinte à valider`, detail: `${aValider} intervention${aValider > 1 ? "s" : ""} à valider — relevés d'heures et remboursements km` };
      if (aValider) notifs.push({ cat: "astreinte", sub: "interventions", mois, icone: "🗓️", texte: `Clôture de ${nomMois} : ${aValider} intervention${aValider > 1 ? "s" : ""} d'astreinte à valider — relevés d'heures et notes de frais km à imprimer`, niveau: "rouge" });
    }
    // Rappel permanent pour les administrateurs : heures d'astreinte du mois en cours
    // (déplacements avec intervenant, hors tournées du planning).
    if (mountedUser.role === "admin") {
      const d = new Date(), moisCourant = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const l = interventionsToutes.filter(i => !i.supprimeLe && !(i.recurrenceId || i.origine === "planning") && i.technicien && (i.date || "").startsWith(moisCourant));
      const somme = (k) => l.reduce((t, i) => t + (parseFloat(i[k]) || 0), 0);
      const hm = (h) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`; };
      const nonValidees = l.filter(i => !i.transmis).length;
      const nomMoisC = d.toLocaleDateString("fr-FR", { month: "long" });
      if (nonValidees && !bandeauAstreinte) bandeauAstreinte = { mois: moisCourant, titre: `Heures d'astreinte de ${nomMoisC} à valider`, detail: `${hm(somme("heures"))}${somme("heuresNuit") ? ` (dont nuit ${hm(somme("heuresNuit"))})` : ""} sur ${l.length} déplacement${l.length > 1 ? "s" : ""} · ${nonValidees} à valider` };
      notifs.push({ cat: "astreinte", sub: "interventions", icone: "🕒", niveau: nonValidees ? "orange" : "vert",
        texte: l.length ? `Heures d'astreinte de ${nomMoisC} : ${hm(somme("heures"))}${somme("heuresNuit") ? ` (dont nuit ${hm(somme("heuresNuit"))})` : ""} sur ${l.length} déplacement${l.length > 1 ? "s" : ""}${nonValidees ? ` · ${nonValidees} à valider` : " · tout est validé"}` : `Heures d'astreinte de ${nomMoisC} : aucun déplacement pour l'instant` });
    }
  }
  if (comDemandes.length && !modulesMasquesPour(mountedUser).includes("suivi-demandes")) {
    const sites = [...new Set(comDemandes.map(d => d.site))];
    notifs.unshift({ cat: "suivi-demandes", com: comDemandes.length === 1 ? comDemandes[0] : null, icone: "💬", niveau: "orange",
      texte: `${comDemandes.length} nouveau${comDemandes.length > 1 ? "x" : ""} commentaire${comDemandes.length > 1 ? "s" : ""} sur tes demandes — ${sites.slice(0, 3).join(", ")}${sites.length > 3 ? "…" : ""}${comDemandes.length === 1 ? ` (N° ${comDemandes[0].numero || "?"} : « ${String(comDemandes[0].commentaireTech).slice(0, 80)} »)` : ""}` });
  }
  if (holidayToday) notifs.push({ icone: "☀️", texte: `Jour férié : ${holidayToday}`, niveau: "violet" });

  const jour = today.toLocaleDateString("fr-FR", { weekday: "short" });
  const heure = today.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

  const htmlAccueil = `
    <div class="gh">
      ${mesACompleter.length ? `
      <button class="gh-bandeau-completer" data-completer-accueil="${mesACompleter[0].id}">
        <span class="gh-bc-ico">🕒</span>
        <span class="gh-bc-txt"><b>${mesACompleter.length > 1 ? `${mesACompleter.length} interventions à compléter` : "Intervention à compléter"}</b>
          <small>${esc(mesACompleter[0].site || "")}${mesACompleter[0].date ? ` · ${new Date(mesACompleter[0].date).toLocaleDateString("fr-FR")}` : ""} — saisis ton heure de départ et de retour</small></span>
        <span class="gh-bc-go">Compléter →</span>
      </button>` : ""}
      ${bandeauReprise ? `
      <div class="gh-bandeau-completer gh-bandeau-reprise" style="cursor:default${bandeauReprise.decale ? "" : ";filter:saturate(.6)"}">
        <span class="gh-bc-ico">🛌</span>
        <span class="gh-bc-txt"><b>${esc(bandeauReprise.titre)}</b><small>${esc(bandeauReprise.detail)}</small></span>
      </div>` : ""}
      ${bandeauAstreinte ? `
      <button class="gh-bandeau-completer" data-notif-cat="astreinte" data-notif-sub="interventions" data-notif-mois="${bandeauAstreinte.mois}">
        <span class="gh-bc-ico">🗓️</span>
        <span class="gh-bc-txt"><b>${esc(bandeauAstreinte.titre)}</b><small>${esc(bandeauAstreinte.detail)}</small></span>
        <span class="gh-bc-go">Valider →</span>
      </button>` : ""}
      ${transfertBannerHTML(next, confirmedRecord)}
      ${bandeauImmediatHTML()}
      ${bandeauLogementsHTML()}
      ${bandeauDepotsHTML()}
      ${bandeauUrgencesHTML()}
      ${bandeauMessagesHTML()}
      ${bandeauNouvellesHTML()}

      <div class="gh-entete">
        <img src="img/logo-etablieres-transparent.png" alt="Groupe Établières" class="gh-logo">
      </div>

      <div class="gh-grille ${afficherSites ? "" : "gh-sans-sites"}">
        ${afficherSites ? blocCarteHTML() : ""}
        ${afficherSites ? blocCompteursEtFavorisHTML() : ""}

        ${["plan", "plan2"].includes(window.__interfaceMode) && !modeReorganisation ? planHTML(catsRef, { n1: n1?.assigned || n1?.nom || (typeof n1 === "string" ? n1 : ""), n2: n2?.assigned || n2?.nom || (typeof n2 === "string" ? n2 : "") }) : `<section class="gh-tuiles style-${window.__interfaceNouvelle ? "moderne" : "gmao"}">
          ${(() => { if (!window.__espacesTuiles || modeReorganisation) return "";
            const ok = catsRef.filter(c => !c.enConstruction), nT = catsRef.length - ok.length;
            const nM = ok.filter(c => espaceTuile(c.id) === "maint").length, nE = ok.filter(c => espaceTuile(c.id) === "menage").length;
            if (((!nM || !nE) && !nT) || ménageSeul()) return "";
            let e = espaceChoisi(mountedUser?.role); if (e === "travaux" && !nT) e = "maint";
            return `<div class="gh-espaces" role="tablist"><button type="button" data-espace="maint" class="${e === "maint" ? "on" : ""}">🛠️ Maintenance</button><button type="button" data-espace="menage" class="${e === "menage" ? "on" : ""}">🧹 Ménage</button><button type="button" data-espace="tout" class="${e === "tout" ? "on" : ""}">Tout</button>${nT ? `<button type="button" data-espace="travaux" class="travaux ${e === "travaux" ? "on" : ""}">🚧 En travaux <small>${nT}</small></button>` : ""}</div>`; })()}
          ${catsRef.filter(c => { if (!window.__espacesTuiles || modeReorganisation) return true; let e = espaceChoisi(mountedUser?.role); if (e === "travaux" && !catsRef.some(x => x.enConstruction)) e = "maint";
            if (e === "travaux") return !!c.enConstruction; if (c.enConstruction) return false;
            const t = espaceTuile(c.id); return e === "tout" || t === "commun" || t === e; }).map((c, idx) => {
            const peutReorganiser = modeReorganisation === "perso" || (modeReorganisation === "tous" && estAdmin);
            return `
            <div class="gh-tuile-wrap ${peutReorganiser ? "gh-deplacable" : ""}" data-tuile-id="${c.id}">
              <button class="gh-tuile ${c.enConstruction ? "gh-tuile-construction" : ""}" data-cat="${c.id}" title="${esc(c.desc || c.label)}${c.enConstruction ? " — 🚧 en construction, visible uniquement par le Super Admin" : ""}" style="background:${degradePour(c.id)};--acc:${accentPour(c.id)}">
                ${c.enConstruction ? `<span class="gh-ruban">🚧 En construction</span>` : ""}
                ${c.badgeAtelier || c.badgeSites ? `
                  <span class="gh-badges">
                    ${c.badgeAtelier ? `<span class="gh-badge" title="Alertes stock atelier">🔧${c.badgeAtelier > 99 ? "99+" : c.badgeAtelier}</span>` : ""}
                    ${c.badgeSites ? `<span class="gh-badge gh-badge-orange" title="Alertes stock déporté (sites)">🏢${c.badgeSites > 99 ? "99+" : c.badgeSites}</span>` : ""}
                  </span>` : c.badge ? `<span class="gh-badges"><span class="gh-badge">${c.badge > 99 ? "99+" : c.badge}</span></span>` : ""}
                <span class="gh-tuile-icone">${c.iconHTML || c.icon}</span>
                <span class="gh-tuile-label">${esc(c.label)}</span>
                ${c.desc ? `<span class="gh-tuile-desc">${esc(c.desc.length > 70 ? c.desc.slice(0, 68).replace(/\s+\S*$/, "") + "…" : c.desc)}</span>` : ""}
              </button>
              ${peutReorganiser ? `
                <div class="gh-reorg">
                  ${modeReorganisation === "tous" && onToggleConstructionRef && c.id !== "statistiques" ? `<button class="nav-btn ${c.enConstruction ? "active" : ""}" data-construction="${c.id}" title="${c.enConstruction ? "Remettre en service (visible par tous)" : "Passer en construction (masqué pour les autres)"}">🚧</button>` : ""}
                </div>` : ""}
            </div>`;
          }).join("")}
        </section>`}
        ${modeReorganisation ? "" : `<nav class="gh-raccourcis" aria-label="Raccourcis">
          <a href="${URL_GMAO}" target="_blank" rel="noopener" style="--c:#E4104B"><span>🛠️</span>GMAO</a>
          <a href="${URL_SHAREPOINT}" target="_blank" rel="noopener" style="--c:#0f7cbf"><span>🔗</span>SharePoint</a>
          <a href="${urlMail(mountedUser)}" target="_blank" rel="noopener" style="--c:#0a64c2"><span>✉️</span>Ma boîte mail</a>
          <a href="${URL_EURECIA}" target="_blank" rel="noopener" style="--c:#e8541e"><span>🌴</span>Eurecia</a>
          ${mountedUser?.role === "super_admin" && !mountedUser?.apercu ? `<a href="https://claude.ai/new" target="_blank" rel="noopener" style="--c:#d97757"><span>✳️</span>Claude</a>` : ""}
        </nav>`}

        <section class="gh-notifs gh-rouge">
          <h3>${notifs.length} Notification${notifs.length > 1 ? "s" : ""}</h3>
          <div class="gh-notifs-corps">
            ${blocOuJeVaisHTML(maPersonne)}
            ${horsAstreinte ? blocMonPlanningHTML(maPersonne) : hasPeople ? `
              <div class="gh-astreinte">
                <p class="gh-astreinte-titre">Astreinte aujourd'hui</p>
                <div class="gh-astreinte-ligne"><span class="avatar" style="background:${colorForPerson(n1.assigned, people)}"></span><span>N1</span><b>${esc(n1.assigned)}</b></div>
                <div class="gh-astreinte-ligne"><span class="avatar" style="background:${colorForPerson(n2.assigned, people)}"></span><span>N2</span><b>${esc(n2.assigned)}</b></div>
              </div>` : `<p class="gh-vide">Astreinte pas encore configurée.</p>`}
            ${notifs.length === 0 ? `<p class="gh-aucune">Aucune notification</p>` : notifs.map(n => `
              <${n.cat ? `button data-notif-cat="${n.cat}"${n.sub ? ` data-notif-sub="${n.sub}"` : ""}${n.mois ? ` data-notif-mois="${n.mois}"` : ""}${n.com ? ` data-notif-com="${esc(n.com.id)}" data-notif-com-site="${esc(n.com.site || "")}"` : ""}` : "div"} class="gh-notif gh-notif-${n.niveau}">
                <span>${n.icone}</span><span>${esc(n.texte)}</span>
              </${n.cat ? "button" : "div"}>`).join("")}
          </div>
        </section>
      </div>

      <div class="gh-outils">
        ${modeReorganisation ? `<span class="gh-reorg-aide">✋ Glisse les tuiles pour les déplacer — ${modeReorganisation === "perso" ? "ton ordre à toi est enregistré à chaque dépôt (les autres ne sont pas concernés)" : "ordre commun, pour tous ceux qui n'ont pas rangé leurs tuiles"}.</span>` : ""}
        ${modeReorganisation ? `<button class="nav-btn" id="reorg-fin">✓ Terminé</button>${modeReorganisation === "perso" && ordrePerso ? `<button class="nav-btn" id="reorg-defaut">↺ Revenir à l'ordre par défaut</button>` : ""}`
          : `<button class="nav-btn" id="reorg-perso">↕️ Ranger mes tuiles</button>${estAdmin ? `<button class="nav-btn" id="toggle-reorg">${onToggleConstructionRef ? "🔧 Ordre pour tous / 🚧 construction" : "🔧 Ordre pour tous"}</button>` : ""}`}
        ${estAdmin ? `<button class="nav-btn" id="debug-toggle">🧪 ${debugForce ? "Arrêter le test du bandeau" : "Tester le bandeau de transfert"}</button>` : ""}
      </div>
    </div>
  `;
  // Rien n'a changé à l'écran : on ne redessine pas (sinon l'accueil « saute » et la carte se recrée
  // à chaque petite mise à jour des données, ex. synchro Camileia toutes les minutes).
  if (dernierAccueil.el === mountedContainer && dernierAccueil.html === htmlAccueil && mountedContainer.isConnected && mountedContainer.firstElementChild === dernierAccueil.racine) return;
  dernierAccueil = { el: mountedContainer, html: htmlAccueil };
  if (clearCountdown) { clearCountdown(); clearCountdown = null; }
  mountedContainer.innerHTML = htmlAccueil;
  dernierAccueil.racine = mountedContainer.firstElementChild;

  mountedContainer.querySelectorAll("[data-construction]").forEach(btn => {
    btn.addEventListener("click", (e) => { e.stopPropagation(); onToggleConstructionRef?.(btn.dataset.construction); });
  });
  mountedContainer.querySelector("[data-completer-accueil]")?.addEventListener("click", (e) => {
    window.ouvrirSousOnglet = "interventions";
    window.ouvrirCompleterId = e.currentTarget.dataset.completerAccueil;
    onSelectRef("astreinte");
  });
  mountedContainer.querySelectorAll("[data-logts-ouvrir]").forEach(b => b.addEventListener("click", () => onSelectRef("logements")));
  mountedContainer.querySelectorAll("[data-plier]").forEach(b => b.addEventListener("click", () => { basculerBandeau(b.dataset.plier); scheduleRender(); }));
  mountedContainer.querySelectorAll("[data-depot-ouvrir]").forEach(b => b.addEventListener("click", () => {
    window.stockSiteDepotDeepLinkId = b.dataset.depotOuvrir;
    window.ouvrirSousOnglet = "sites";
    onSelectRef("stock-deporte");
  }));
  mountedContainer.querySelectorAll("[data-urg-ouvrir]").forEach(b => b.addEventListener("click", () => {
    if (b.dataset.nouvId) marquerVus(CLE_NOUV_VUES, "nouvellesVues", [b.dataset.nouvId]);
    window.__suiviOuvrir = { id: b.dataset.urgOuvrir, site: b.dataset.urgSite };
    onSelectRef("suivi-demandes");
  }));
  mountedContainer.querySelectorAll("[data-urg-vu]").forEach(b => b.addEventListener("click", () => {
    marquerVus(CLE_URG_VUES, "urgencesVues", [b.dataset.urgVu]);
  }));
  mountedContainer.querySelectorAll("[data-nouv-vu]").forEach(b => b.addEventListener("click", () => {
    marquerVus(CLE_NOUV_VUES, "nouvellesVues", [b.dataset.nouvVu]);
  }));
  mountedContainer.querySelector("[data-nouv-toutvu]")?.addEventListener("click", () => {
    marquerVus(CLE_NOUV_VUES, "nouvellesVues", nouvelles.map(n => n.id));
  });
  mountedContainer.querySelectorAll("[data-notif-cat]").forEach(btn => {
    btn.addEventListener("click", () => {
      // Raccourcis Suivi des demandes : « valider » → bloc des demandes à valider, « actions » → onglet Mes actions.
      if (btn.dataset.notifMois) window.__clotureMois = btn.dataset.notifMois;
      if (btn.dataset.notifCom) window.__suiviOuvrir = { id: btn.dataset.notifCom, site: btn.dataset.notifComSite }; // un seul commentaire : on ouvre la demande
      if (btn.dataset.notifCat === "suivi-demandes" && btn.dataset.notifSub) window.__suiviRaccourci = btn.dataset.notifSub;
      else if (btn.dataset.notifSub) window.ouvrirSousOnglet = btn.dataset.notifSub;
      onSelectRef(btn.dataset.notifCat);
    });
  });
  if (horlogeTimer) clearInterval(horlogeTimer);
  horlogeTimer = setInterval(() => {
    const el = document.getElementById("gh-heure");
    if (!el) { clearInterval(horlogeTimer); horlogeTimer = null; return; }
    const n = new Date();
    el.textContent = n.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    // Aiguilles de l'icône : elles suivent l'heure réelle
    document.getElementById("gh-aiguille-h")?.setAttribute("transform", `rotate(${(n.getHours() % 12) * 30 + n.getMinutes() / 2} 24 24)`);
    document.getElementById("gh-aiguille-m")?.setAttribute("transform", `rotate(${n.getMinutes() * 6} 24 24)`);
  }, 5000);

  mountedContainer.querySelectorAll("[data-cat]").forEach(btn => {
    btn.addEventListener("click", () => {
      if (modeReorganisation) return; // en mode réorganisation, un clic ne doit pas ouvrir le module
      onSelectRef(btn.dataset.cat);
    });
  });
  brancherPlan(mountedContainer);
  mountedContainer.querySelectorAll("[data-espace]").forEach(b => b.addEventListener("click", () => { try { localStorage.setItem(CLE_ESPACE, b.dataset.espace); } catch { /* */ } render(); }));
  if (modeReorganisation === "perso" || (modeReorganisation === "tous" && estAdmin)) activerGlisserTuiles(mountedContainer.querySelector(".gh-tuiles"));
  if (afficherSites) attacherEcouteursBlocSites();
  document.getElementById("debug-toggle")?.addEventListener("click", () => { debugForce = !debugForce; render(); });
  document.getElementById("toggle-reorg")?.addEventListener("click", () => { modeReorganisation = "tous"; render(); });
  document.getElementById("reorg-perso")?.addEventListener("click", () => { modeReorganisation = "perso"; render(); });
  document.getElementById("reorg-fin")?.addEventListener("click", () => { modeReorganisation = false; render(); });
  document.getElementById("reorg-defaut")?.addEventListener("click", async () => {
    if (!confirm("Remettre tes tuiles dans l'ordre par défaut ?")) return;
    ordrePerso = null; render();
    try { await saveOrdreTuiles(mountedUser.uid, null); } catch (e) { alert("Échec : " + (e?.message || e)); }
  });

  clearCountdown = attachTransfertListeners(mountedContainer, next, mountedUser, () => render());
}
