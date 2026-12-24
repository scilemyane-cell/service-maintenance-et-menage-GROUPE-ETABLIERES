  import { watchAuth, logout, roleLabel } from "./auth.js";
  import "./ui-feedback.js";
  import { brancherQuiUtilise } from "./acces-presence.js";
  brancherQuiUtilise(); // bouton « 👥 Qui l'utilise » des accès sans compte
  import { aDesParametres, ouvrirParametresTuile, fermerParametresTuile } from "./parametres-tuiles.js";
  import "./champs-fichier-surs.js"; // photo prise pendant un redessin de l'écran : plus perdue
  import { installerGardeDates } from "./saisie-dates.js";
  installerGardeDates();
  import { watchCompteursAlertCount } from "./compteurs-data.js";
  import { mountDashboard } from "./home.js";
  import { watchHomeOrder, saveHomeOrder } from "./home-order-data.js";
  import { watchStockAlertCount } from "./stock-alerts-data.js";
  import { mountFichesForDispositif } from "./fiches.js";
  import { watchDispositifSettings, heuresEnabled } from "./dispositif-settings-data.js";
  import { watchSites } from "./sites-data.js";
  import { watchAccess, hasAccess } from "./access-data.js";
  import { initTheme, cycleTheme, getStoredTheme, THEME_LABELS, getThemeModules, basculerThemeModules } from "./theme.js";
  import { watchModulesConstruction, basculerModuleConstruction } from "./modules-construction-data.js";
  import { watchUsers, updateUser } from "./users-data.js";
  import { suivreMembresAstreinte, personneAstreinte } from "./astreinte-membres.js";
  import { db as dbMig } from "./firebase-init.js";
  import { doc as docMig, getDoc as getDocMig, setDoc as setDocMig } from "./firestore-compte.js";
  import { watchOrdreOnglets, saveOrdreOnglets } from "./ordre-onglets-data.js";

  initTheme();

  let currentUser = null;
  let currentCategory = null; // null = accueil (bulles)

  // ---------------------------------------------------------------
  // Modules chargés À LA DEMANDE : le code d'un module (Astreinte, Stock,
  // Compteurs…) n'est téléchargé qu'à la première ouverture de sa tuile,
  // au lieu de tout charger au démarrage (ouverture plus rapide sur
  // téléphone). Les modules déjà ouverts restent en mémoire.
  // ---------------------------------------------------------------
  let jetonNavigation = 0;
  function aLaDemande(charger, nom) {
    return (cible, user, ...reste) => {
      const jeton = ++jetonNavigation;
      const attente = setTimeout(() => { if (jeton === jetonNavigation && cible && !cible.childElementCount) cible.innerHTML = `<div class="hint" style="padding:24px;text-align:center">Chargement…</div>`; }, 120);
      return charger().then(m => {
        clearTimeout(attente);
        if (jeton !== jetonNavigation) return; // l'utilisateur est déjà ailleurs
        return m[nom](cible, user, ...reste);
      }).catch(err => {
        clearTimeout(attente);
        console.error("Chargement du module", nom, err);
        if (jeton === jetonNavigation && cible) cible.innerHTML = `<div class="placeholder-card"><b>Module impossible à charger</b><br><br>Vérifie la connexion puis <button class="nav-btn" onclick="location.reload()">Recharger</button></div>`;
      });
    };
  }
  const charger_planning = () => import("./planning.js");
  const mountCalendrier = aLaDemande(charger_planning, "mountCalendrier");
  const mountAbsencesTab = aLaDemande(charger_planning, "mountAbsencesTab");
  const mountInterventionsTab = aLaDemande(charger_planning, "mountInterventionsTab");
  const mountSyntheseTab = aLaDemande(charger_planning, "mountSyntheseTab");
  const mountTransfertsTab = aLaDemande(charger_planning, "mountTransfertsTab");
  const mountCoordonneesTab = aLaDemande(charger_planning, "mountCoordonneesTab");
  const mountEquipeAujourdhui = aLaDemande(() => import("./equipe-aujourdhui.js"), "mountEquipeAujourdhui");
  const mountTableauDirect = aLaDemande(() => import("./tableau-direct.js"), "mountTableauDirect");
  const mountVueEquipeTab = aLaDemande(charger_planning, "mountVueEquipeTab");
  const mountArchiveRelevesTab = aLaDemande(charger_planning, "mountArchiveRelevesTab");
  const mountClotureFraisTab = aLaDemande(charger_planning, "mountClotureFraisTab");
  const mountPlanningIndividuelTab = aLaDemande(charger_planning, "mountPlanningIndividuelTab");
  const mountMonPlanningTab = aLaDemande(charger_planning, "mountMonPlanningTab");
  const charger_site_dossier = () => import("./site-dossier.js");
  const mountSitesDossiers = aLaDemande(charger_site_dossier, "mountSitesDossiers");
  const charger_compteurs = () => import("./compteurs.js");
  const mountCompteurs = aLaDemande(charger_compteurs, "mountCompteurs");
  const charger_masterlock = () => import("./masterlock.js");
  const mountMasterlock = aLaDemande(charger_masterlock, "mountMasterlock");
  const charger_cles = () => import("./cles.js");
  const mountCles = aLaDemande(charger_cles, "mountCles");
  const charger_stock = () => import("./stock.js");
  const mountStockProduits = aLaDemande(charger_stock, "mountStockProduits");
  const charger_stock_inventaire = () => import("./stock-inventaire.js");
  const mountStockInventaire = aLaDemande(charger_stock_inventaire, "mountStockInventaire");
  const charger_stock_commandes = () => import("./stock-commandes.js");
  const mountStockCommandes = aLaDemande(charger_stock_commandes, "mountStockCommandes");
  const charger_stock_sites = () => import("./stock-sites.js");
  const mountStockSites = aLaDemande(charger_stock_sites, "mountStockSites");
  const charger_stock_site_catalogue = () => import("./stock-site-catalogue.js");
  const mountStockCatalogueSite = aLaDemande(charger_stock_site_catalogue, "mountStockCatalogueSite");
  const charger_stock_sites_devis = () => import("./stock-sites-devis.js");
  const mountStockSitesDevis = aLaDemande(charger_stock_sites_devis, "mountStockSitesDevis");
  const charger_fournisseurs = () => import("./fournisseurs.js");
  const mountFournisseurs = aLaDemande(charger_fournisseurs, "mountFournisseurs");
  const charger_heures = () => import("./heures.js");
  const mountHeures = aLaDemande(charger_heures, "mountHeures");
  const charger_heures_repartition = () => import("./heures-repartition.js");
  const mountRepartitionForDispositif = aLaDemande(charger_heures_repartition, "mountRepartitionForDispositif");
  const mountPoubelles = aLaDemande(() => import("./poubelles.js"), "mountPoubelles");
  const mountPointage = aLaDemande(() => import("./pointage.js"), "mountPointage");
  const charger_heures_archive = () => import("./heures-archive.js");
  const mountArchiveForDispositif = aLaDemande(charger_heures_archive, "mountArchiveForDispositif");
  const charger_tracabilite = () => import("./tracabilite.js");
  const mountTracabilite = aLaDemande(charger_tracabilite, "mountTracabilite");
  const mountTracabiliteForDispositif = aLaDemande(charger_tracabilite, "mountTracabiliteForDispositif");
  const charger_parametres = () => import("./parametres.js");
  const mountUtilisateurs = aLaDemande(charger_parametres, "mountUtilisateurs");
  const mountAccesRemplacants = aLaDemande(charger_parametres, "mountAccesRemplacants");
  const mountParametresDispositif = aLaDemande(charger_parametres, "mountParametresDispositif");
  const mountAssociationsSites = aLaDemande(charger_parametres, "mountAssociationsSites");
  const charger_parametrage = () => import("./parametrage.js");
  const mountMenagePonctuelDispositif = aLaDemande(() => import("./menage-ponctuel.js"), "mountMenagePonctuelDispositif");
  const mountTracabilitePoubelles = aLaDemande(() => import("./tracabilite-poubelles.js"), "mountTracabilitePoubelles");
  const mountParametrage = aLaDemande(charger_parametrage, "mountParametrage");
  const charger_migration_tool = () => import("./migration-tool.js");
  const mountMigrationTool = aLaDemande(charger_migration_tool, "mountMigrationTool");
  const charger_export_sharepoint_admin = () => import("./export-sharepoint-admin.js");
  const mountExportSharepointAdmin = aLaDemande(charger_export_sharepoint_admin, "mountExportSharepointAdmin");
  const charger_qr_print_masse = () => import("./qr-print-masse.js");
  const mountQrMasse = aLaDemande(charger_qr_print_masse, "mountQrMasse");
  const charger_taches = () => import("./taches.js");
  const mountTaches = aLaDemande(charger_taches, "mountTaches");
  const charger_suivi_demandes = () => import("./suivi-demandes.js");
  const mountSuiviDemandesTab = aLaDemande(charger_suivi_demandes, "mountSuiviDemandesTab");
  const charger_permissions_doc = () => import("./permissions-doc.js");
  const mountPermissionsDoc = aLaDemande(charger_permissions_doc, "mountPermissionsDoc");
  const charger_previsionnel = () => import("./previsionnel.js");
  const mountPrevisionnel = aLaDemande(charger_previsionnel, "mountPrevisionnel");
  const charger_logements = () => import("./logements-miroir.js");
  const mountLogements = aLaDemande(charger_logements, "mountLogements");
  const charger_stock_menage = () => import("./stock-menage.js");
  const mountStockMenage = aLaDemande(charger_stock_menage, "mountStockMenage");
  const charger_statistiques = () => import("./statistiques.js");
  const mountStatistiques = aLaDemande(charger_statistiques, "mountStatistiques");
  const charger_corbeille = () => import("./corbeille.js");
  const mountCorbeille = aLaDemande(charger_corbeille, "mountCorbeille");
  const charger_connexions = () => import("./connexions.js");
  const mountConnexions = aLaDemande(charger_connexions, "mountConnexions");
  const charger_ecran_atelier = () => import("./ecran-atelier.js");
  const mountEcranAtelier = aLaDemande(charger_ecran_atelier, "mountEcranAtelier");
  const mountPenseBete = aLaDemande(charger_ecran_atelier, "mountPenseBete");
  const mountStatsMenage = aLaDemande(() => import("./stats-menage.js"), "mountStatsMenage");
  const mountPlanningMenage = aLaDemande(() => import("./planning-menage.js"), "mountPlanningMenage");
  const mountFichesPoste = aLaDemande(() => import("./fiches-poste.js"), "mountFichesPoste");
  const mountContratsRH = aLaDemande(() => import("./contrats-rh.js"), "mountContratsRH");
  const mountDureteEau = aLaDemande(() => import("./durete-eau.js"), "mountDureteEau");
  const mountEquipeTerrain = aLaDemande(() => import("./equipe-terrain.js"), "mountEquipeTerrain");
  const charger_notes_frais = () => import("./notes-frais.js");
  const mountNotesFraisMoi = aLaDemande(charger_notes_frais, "mountNotesFraisMoi");
  const mountNotesFraisTableau = aLaDemande(charger_notes_frais, "mountNotesFraisTableau");
  const mountNotesFraisRecues = aLaDemande(charger_notes_frais, "mountNotesFraisRecues");
  const mountNotesFraisParametres = aLaDemande(charger_notes_frais, "mountNotesFraisParametres");
  const mountNotesFraisNettoyage = aLaDemande(charger_notes_frais, "mountNotesFraisNettoyage");
  // SSIAP360 : appli de formation SSIAP / SST, affichée dans l'appli (même connexion).
  const mountSsiap360 = (c, u) => {
    window.__smmRole = u?.role || null;
    const admin = u?.role === "super_admin";
    c.innerHTML = `<div class="ssiap-barre"><span>🧯 <b>SSIAP360</b> — formations SSIAP et SST</span><span class="ssiap-etat" id="ssiap-etat"></span>
      <span>${admin ? `<button type="button" class="nav-btn" id="ssiap-adm">⚙️ Espace administrateur</button> ` : ""}<a class="nav-btn" href="ssiap360/index.html" target="_blank" rel="noopener">↗ Plein écran</a></span></div>
      <iframe class="ssiap-cadre" id="ssiap-cadre" src="ssiap360/index.html" title="SSIAP360" allow="fullscreen; clipboard-write"></iframe>`;
    const fr = c.querySelector("#ssiap-cadre"), etat = c.querySelector("#ssiap-etat");
    c.querySelector("#ssiap-adm")?.addEventListener("click", () => fr.contentWindow?.__ssiapAdmin?.ouvrir());
    // Diagnostic : base accessible (règles publiées) et droits administrateur.
    const verifier = async () => {
      try {
        const { db } = await import("./firebase-init.js"); const { doc, setDoc } = await import("./firestore-compte.js");
        await setDoc(doc(db, "ssiap360-diag", u?.uid || "x"), { le: Date.now(), role: u?.role || "" });
        const e = fr.contentWindow?.__ssiapAdmin?.etat?.();
        etat.innerHTML = e ? (e.admin ? "✅ Administrateur" : admin ? "⏳ Droits en cours de chargement…" : "") : "";
        if (admin && e && !e.admin) setTimeout(verifier, 2500);
      } catch (err) { etat.innerHTML = `<b style="color:#E5533D">⚠️ Base SSIAP360 bloquée : publie les règles Firestore (bloc « ssiap360 »).</b>`; console.error(err); }
    };
    fr.addEventListener("load", () => setTimeout(verifier, 1500));
  };
  const charger_espaces_verts = () => import("./espaces-verts.js");
  const mountEspacesVertsIntervention = aLaDemande(charger_espaces_verts, "mountEspacesVertsIntervention");
  const mountEspacesVertsSuivi = aLaDemande(charger_espaces_verts, "mountEspacesVertsSuivi");
  const charger_mails = () => import("./mails.js");
  const mountMails = aLaDemande(charger_mails, "mountMails");
  // Préchargement en arrière-plan de TOUS les modules, juste après
  // l'affichage de l'accueil : l'ouverture reste légère, et chaque tuile
  // s'ouvre ensuite instantanément (code déjà là, gardé en cache).
  let modulesPrecharges = false;
  function prechargerModules() {
    if (modulesPrecharges) return; modulesPrecharges = true;
    const liste = [charger_planning, charger_site_dossier, charger_compteurs, charger_masterlock, charger_cles, charger_stock, charger_stock_inventaire, charger_stock_commandes, charger_stock_sites, charger_stock_site_catalogue, charger_stock_sites_devis, charger_fournisseurs, charger_heures, charger_heures_repartition, charger_heures_archive, charger_tracabilite, charger_parametres, charger_migration_tool, charger_export_sharepoint_admin, charger_qr_print_masse, charger_taches, charger_suivi_demandes, charger_permissions_doc, charger_previsionnel, charger_stock_menage, charger_logements, charger_statistiques, charger_corbeille, charger_connexions];
    const suivant = () => { const f = liste.shift(); if (!f) return; f().catch(() => {}).finally(() => setTimeout(suivant, 30)); };
    (window.requestIdleCallback || ((cb) => setTimeout(cb, 300)))(() => { suivant(); suivant(); suivant(); }, { timeout: 1500 });
  }
  // ---------------------------------------------------------------
  // Version de l'appli : numéro posé par le déploiement (GitHub Actions)
  // dans le lien du code (app.bundle.js?v=NUMÉRO) et dans version.json.
  // Super Admin : la version est affichée. Tout le monde : bandeau
  // « Nouvelle version disponible » dès qu'une mise à jour est en ligne.
  // ---------------------------------------------------------------
  // Deux versions en ligne, sur les MÊMES données : la version validée
  // (adresse normale, pour tout le monde) et la version de TEST sous /beta/
  // (Super Admin seulement) — une nouveauté n'arrive chez les autres
  // qu'une fois validée.
  const CANAL_TEST = window.location.pathname.startsWith("/beta/");
  if (CANAL_TEST) {
    const b = document.createElement("div");
    b.className = "canal-test-bandeau";
    b.innerHTML = `🧪 <b>VERSION DE TEST</b> — visible seulement par toi. <a href="/app.html">Revenir à la version validée</a>`;
    document.addEventListener("DOMContentLoaded", () => document.body.prepend(b));
    if (document.body) document.body.prepend(b);
  }
  // Interface de l'accueil : « gmao » (validée) ou « nouvelle » (proposée,
  // seulement sur la version de test pour l'instant).
  const interfaceAccueil = () => { if (!CANAL_TEST) return "gmao"; try { const v = localStorage.getItem("etablieres-interface"); return ["plan", "plan2"].includes(v) ? v : "gmao"; } catch { return "gmao"; } };
  window.__interfaceNouvelle = interfaceAccueil() !== "gmao";
  const VERSION_CHARGEE = (() => { try { return new URL(document.querySelector('script[src*="app.bundle.js"]').src).searchParams.get("v") || "dev"; } catch { return "dev"; } })();
  let versionEnLigne = null;
  function versionTexte() {
    const d = versionEnLigne && String(versionEnLigne.version) === VERSION_CHARGEE && versionEnLigne.date ? new Date(versionEnLigne.date) : null;
    return `Version ${escapeHtml(VERSION_CHARGEE)}${d && !isNaN(d) ? ` · ${d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })} ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : ""}`;
  }
  function bandeauNouvelleVersion(v) {
    if (document.getElementById("maj-bandeau")) return;
    const b = document.createElement("div");
    b.id = "maj-bandeau"; b.className = "maj-bandeau";
    b.innerHTML = `<span>🚀 <b>Nouvelle version disponible</b>${currentUser?.role === "super_admin" ? ` <em>(version ${escapeHtml(String(v.version))})</em>` : ""}</span><button type="button" id="maj-recharger">Mettre à jour</button><button type="button" class="maj-fermer" aria-label="Plus tard">✕</button>`;
    document.body.appendChild(b);
    b.querySelector("#maj-recharger").addEventListener("click", (ev) => { ev.currentTarget.disabled = true; ev.currentTarget.textContent = "⏳ Mise à jour…"; mettreAJourForce(); });
    b.querySelector(".maj-fermer").addEventListener("click", () => b.remove());
  }
  // Mise à jour FORCÉE : on retire la copie hors ligne de CE canal (page et code gardés sur l'appareil)
  // puis on recharge — la page vient alors forcément du réseau. Seulement en ligne (sinon simple
  // rechargement). Le mode hors ligne se réinstalle tout seul au chargement suivant.
  async function mettreAJourForce() {
    try {
      if (navigator.onLine !== false && "serviceWorker" in navigator) {
        const ici = new URL(".", location.href).href;
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.filter(r => r.scope === ici).map(r => r.unregister()));
        if (window.caches) { const noms = await caches.keys(); await Promise.all(noms.filter(n => n.startsWith("smm-hors-ligne-") && n.endsWith(CANAL_TEST ? "-test" : "-stable")).map(n => caches.delete(n))); }
      }
    } catch (e) { console.warn("Mise à jour forcée :", e); }
    location.reload();
  }
  async function verifierVersion() {
    try {
      const r = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) return;
      versionEnLigne = await r.json();
      document.querySelectorAll(".app-version").forEach(el => { el.innerHTML = versionTexte(); });
      // Télé « sans mise à jour » (app.html?ecran=atelier&maj=nuit) : aucune recharge
      // en journée ni bandeau ; la nouvelle version est prise au rechargement de 4 h
      // (ou via le bouton « Recharger la télé » de l'écran atelier).
      // Désormais pour TOUT écran atelier (?ecran=atelier), avec ou sans &maj=nuit.
      // Idem quand l'Écran atelier est ouvert depuis sa tuile (PC du bureau…).
      if (window.__modeTele || currentCategory === "ecran-atelier") return;
      if (VERSION_CHARGEE !== "dev" && String(versionEnLigne.version) !== VERSION_CHARGEE) {
        // Télé : recharge seule, UNE fois par nouvelle version et au plus toutes les 10 min (sinon, si le PC garde
        // l'ancienne page en mémoire, l'écran se rechargeait en boucle). Sinon bandeau « Mettre à jour ».
        let deja = null; try { deja = JSON.parse(localStorage.getItem("etablieres-tele-recharge") || "null"); } catch { /* */ }
        // Techniciens / agents : mise à jour imposée (sans clic), sauf s'ils sont en train d'écrire — les blocages
        // ajoutés (ex. intervenant non modifiable) s'appliquent tout de suite, même sur un téléphone resté ouvert.
        const terrain = ["technicien", "menage", "mi_temps"].includes(currentUser?.role);
        const saisie = (() => { const a = document.activeElement; return a && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && !["button", "checkbox", "radio"].includes(a.type))); })();
        // Télé de l'atelier : JAMAIS de rechargement en journée pour une nouvelle version (ça la faisait sortir du
        // plein écran) — elle se met à jour toute seule la nuit (rechargement de 4 h).
        if (window.__modeTele || currentCategory === "ecran-atelier") return;
        const ok = (terrain && !saisie) && !(deja && (deja.v === String(versionEnLigne.version) || Date.now() - deja.t < 600000));
        if (ok) { try { localStorage.setItem("etablieres-tele-recharge", JSON.stringify({ v: String(versionEnLigne.version), t: Date.now() })); } catch { /* */ } location.reload(); }
        // Déjà rechargé pour cette version et toujours l'ancienne (copie hors ligne restée) : mise à jour forcée, une fois.
        else if (terrain && !saisie && deja && deja.v === String(versionEnLigne.version) && !deja.force && Date.now() - deja.t > 60000) { try { localStorage.setItem("etablieres-tele-recharge", JSON.stringify({ ...deja, force: true, t: Date.now() })); } catch { /* */ } mettreAJourForce(); }
        else bandeauNouvelleVersion(versionEnLigne);
      }
    } catch { /* hors ligne : on réessaiera */ }
  }
  setTimeout(verifierVersion, 3000);
  // Vérification toutes les minutes (avant : 5 min — le bandeau « Nouvelle version » pouvait tarder), et au retour sur la fenêtre.
  setInterval(verifierVersion, 60 * 1000);
  window.addEventListener("focus", verifierVersion);
  window.addEventListener("online", verifierVersion);
  // Tablettes laissées ouvertes des jours entiers (agents) : au retour sur l'appli après plus de 3 h en arrière-plan,
  // on recharge — sinon elles restaient sur une ancienne semaine, une ancienne version et des listes figées.
  let cacheeDepuis = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { cacheeDepuis = Date.now(); return; }
    // Jamais pour l'écran atelier (même ouvert depuis sa tuile) ni en plein écran : un rechargement fait sortir du plein écran.
    if (cacheeDepuis && Date.now() - cacheeDepuis > 3 * 3600000 && !window.__modeTele && currentCategory !== "ecran-atelier" && !document.fullscreenElement) { location.reload(); return; }
    verifierVersion();
  });

  const runDailyExportIfNeeded = () => { setTimeout(() => import("./export-sharepoint.js").then(m => m.runDailyExportIfNeeded()).catch(e => console.warn("Export quotidien :", e)), 4000); };
  let currentSubtab = null;
  let dispositifsList = [];
  let accessMap = {};
  let dispositifSettings = {};
  let sitesSubscribed = false;
  let homeOrder = [];
  let homeOrderSubscribed = false;
  let stockAlertCount = { central: 0, deporte: 0, total: 0 };
  let stockAlertSubscribed = false;
  let compteursAlertCount = 0;
  // Badge « actions attribuées » : suit l'utilisateur affiché (y compris en
  // « Aperçu en tant que… », pour voir ce que voit la personne).
  let mesActionsCount = 0, mesActionsUid = null, mesActionsUnsub = null;
  // Demandes à valider (superviseurs) : notification avec raccourci.
  let aValiderCount = 0, aValiderAbonne = false;
  function suivreAValider(role) {
    if (aValiderAbonne || !["super_admin", "admin", "n1"].includes(role)) return;
    aValiderAbonne = true;
    import("./firestore-data.js").then(({ watchDemandesAValider }) => watchDemandesAValider((n) => { const avant = aValiderCount; aValiderCount = n; if (avant !== n && currentCategory === null) render(); }));
  }
  function suivreMesActions(uid) {
    if (!uid || uid === mesActionsUid) return;
    mesActionsUid = uid; mesActionsCount = 0;
    if (mesActionsUnsub) { mesActionsUnsub(); mesActionsUnsub = null; }
    import("./firestore-data.js").then(({ watchMesActionsDemandes }) => {
      if (mesActionsUid !== uid) return;
      mesActionsUnsub = watchMesActionsDemandes(uid, (n) => { if (mesActionsUid !== uid) return; const avant = mesActionsCount; mesActionsCount = n; if (avant !== n && currentCategory === null) render(); });
    });
  }
  // En-tête de l'accueil (superviseurs) : demandes restant à traiter + urgentes.
  let demOuvertes = null, demOuvertesAbonne = false;
  const STATUTS_FINIS = ["Réalisé", "Annulé", "Réalisé – à valider"];
  function compteDemandesHTML() {
    if (!demOuvertes) return "";
    return `<button type="button" class="gh-compte" data-gh-compte="a-traiter" title="Demandes restant à traiter"><b>${demOuvertes.n}</b><span>à traiter</span></button>
      <button type="button" class="gh-compte ${demOuvertes.u ? "urg" : ""}" data-gh-compte="urgentes" title="Urgentes et critiques"><b>${demOuvertes.u}</b><span>urgente${demOuvertes.u > 1 ? "s" : ""}</span></button>`;
  }
  function suivreDemandesOuvertes(role) {
    if (demOuvertesAbonne || !["super_admin", "admin", "n1"].includes(role)) return;
    demOuvertesAbonne = true;
    import("./firestore-data.js").then(({ watchDemandes }) => watchDemandes((liste) => {
      const pause = (d) => String(d.statut || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().startsWith("arbitrage");
      const ouvertes = liste.filter(d => !d.lieeA && !d.supprimeeLe && !STATUTS_FINIS.includes(d.statut) && !pause(d));
      demOuvertes = { n: ouvertes.length, u: ouvertes.filter(d => ["Urgent", "Critique"].includes(d.urgenceCorrigee || d.urgence)).length };
      const el = document.getElementById("gh-compte-dem");
      if (el) { el.innerHTML = compteDemandesHTML(); brancherCompteDemandes(); }
    }));
  }
  function brancherCompteDemandes() {
    document.querySelectorAll("[data-gh-compte]").forEach(b => b.onclick = () => {
      window.__suiviRaccourci = b.dataset.ghCompte;
      currentCategory = "suivi-demandes";
      const cat = allCategories(currentUser).find(c => c.id === "suivi-demandes");
      currentSubtab = categorySubtabsFor(cat, currentUser)[0]?.id || null;
      render();
    });
  }
  let compteursAlertSubscribed = false;
  let backButtonGuardSetup = false;
  let modulesConstruction = ["durete-eau", "equipe-terrain"]; // nouveaux modules masqués tant que la config n'est pas lue
  let modulesConstructionSubscribed = false;
  // Mode "Aperçu en tant que…" (Super Admin uniquement) : l'appli est
  // affichée avec le rôle et les droits de la personne choisie, pour
  // vérifier ce que voit chaque technicien. Les données lues restent
  // celles du compte Super Admin (règles Firestore), et une saisie faite
  // dans ce mode serait enregistrée au nom de la personne affichée —
  // d'où le bandeau d'avertissement.
  let apercuUid = null;
  let usersList = [];
  let usersSubscribed = false;
  // ---- Poste partagé (PC de l'atelier) ----
  // Compte coché « Poste partagé » (Administration › Utilisateurs) : écran
  // général pour toute l'équipe ; chaque technicien clique sur son nom pour
  // passer sur SON espace (tuiles, planning, demandes), sans mot de passe.
  // Retour automatique à l'écran général après 5 min sans activité.
  // Même mémoire que le « Qui es-tu ? » du Suivi des demandes.
  const CLE_POSTE = "etablieres-poste-identite", DELAI_POSTE = 5 * 60000;
  const lirePoste = () => { try { const i = JSON.parse(localStorage.getItem(CLE_POSTE) || "null"); return i && Date.now() - i.t < DELAI_POSTE ? i : null; } catch { return null; } };
  const ecrirePoste = (i) => { try { if (i) localStorage.setItem(CLE_POSTE, JSON.stringify(i)); else localStorage.removeItem(CLE_POSTE); } catch { /* */ } };
  // Le compte du poste lui-même (ex. « Tony et Anthony ») en premier : son
  // espace technicien, distinct de l'écran général.
  const personnesDuPoste = () => [...(currentUser ? [{ ...currentUser, uid: currentUser.uid }] : []),
    ...usersList.filter(u => u.uid !== currentUser?.uid && (u.role === "technicien" || u.codePoste) && !u.postePartage && !u.desactive)
      .sort((a, b) => String(a.nom || a.email).localeCompare(String(b.nom || b.email), "fr"))];
  // Code à 4 chiffres (Administration › Utilisateurs › « Code poste ») : stocké
  // haché (SHA-256 + uid). Sans code enregistré, l'espace s'ouvre directement.
  async function hashCodePoste(uid, code) {
    const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`smm-poste:${uid}:${code}`));
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
  }
  window.__hashCodePoste = hashCodePoste;
  function demanderCode(u) {
    return new Promise((ok) => {
      const f = document.createElement("div");
      f.className = "poste-code-fond";
      // Pas de <form> ni de champ « mot de passe » : sinon le navigateur (Edge, Chrome) propose
      // d'enregistrer ce code comme mot de passe du compte partagé et écrase le vrai mot de passe
      // enregistré. Le champ est un texte masqué par CSS (-webkit-text-security).
      f.innerHTML = `<div class="poste-code-boite" role="dialog"><b>🔒 ${escapeHtml(u.nom || u.email)}</b><span>Ton code à 4 chiffres</span>
        <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="pin-${Date.now()}" data-lpignore="true" data-1p-ignore data-form-type="other" class="poste-code-input poste-code-masque">
        <small class="poste-code-err"></small>
        <div><button type="button" class="nav-btn" data-annuler>Annuler</button> <button type="button" class="add-btn" data-ouvrir>Ouvrir</button></div></div>`;
      document.body.appendChild(f);
      const inp = f.querySelector("input"), err = f.querySelector(".poste-code-err"); setTimeout(() => inp.focus(), 50);
      const fin = (v) => { f.remove(); ok(v); };
      f.querySelector("[data-annuler]").onclick = () => fin(false);
      f.addEventListener("click", (e) => { if (e.target === f) fin(false); });
      const verifier = async () => {
        if (!/^\d{4}$/.test(inp.value)) return;
        if (await hashCodePoste(u.uid, inp.value) === u.codePoste) return fin(true);
        err.textContent = "Code incorrect"; inp.value = ""; inp.focus();
      };
      inp.addEventListener("input", verifier);
      f.querySelector("[data-ouvrir]").onclick = verifier;
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); verifier(); } if (e.key === "Escape") fin(false); });
    });
  }
  async function posteChoisi(uid) {
    const u = personnesDuPoste().find(x => x.uid === uid);
    if (u && u.codePoste && !(await demanderCode(u))) return;
    ecrirePoste(u ? { uid: u.uid, nom: u.nom || u.email, t: Date.now() } : null);
    currentCategory = null; currentSubtab = null; render();
  }
  let posteActiviteMaj = 0, posteMinuteur = null;
  function surveillerPoste() {
    if (posteMinuteur || !currentUser?.postePartage) return;
    const activite = () => { const i = lirePoste(); if (i && Date.now() - posteActiviteMaj > 15000) { posteActiviteMaj = Date.now(); ecrirePoste({ ...i, t: Date.now() }); } };
    ["pointerdown", "keydown", "wheel", "touchstart"].forEach(ev => document.addEventListener(ev, activite, { passive: true, capture: true }));
    let avait = !!lirePoste();
    posteMinuteur = setInterval(() => {
      const a = !!lirePoste();
      if (avait && !a) { ecrirePoste(null); currentCategory = null; currentSubtab = null; render(); window.toast?.("🖥️ Retour à l'écran général (5 min sans activité)"); }
      avait = a;
    }, 15000);
  }
  function barrePosteHTML(eff) {
    if (!currentUser?.postePartage || window.__modeTele) return "";
    const i = lirePoste();
    return `<div class="poste-barre">
      <button type="button" class="poste-btn ${i ? "" : "on"}" data-poste-uid="">🖥️ Écran général</button>
      ${personnesDuPoste().map(u => `<button type="button" class="poste-btn ${i?.uid === u.uid ? "on" : ""}" data-poste-uid="${escapeHtml(u.uid)}">${u.codePoste ? "🔒" : "👤"} ${escapeHtml(String(u.nom || u.email).split(/\s+/).map(m => m.charAt(0).toUpperCase() + m.slice(1)).join(" "))}</button>`).join("")}
      ${i ? `<span class="poste-info">Espace de <b>${escapeHtml(eff.nom || "")}</b> · retour auto après 5 min sans activité</span>` : `<span class="poste-info">Clique sur ton nom pour ouvrir ton espace</span>`}
    </div>`;
  }
  function brancherBarrePoste() {
    document.querySelectorAll("[data-poste-uid]").forEach(b => b.addEventListener("click", () => posteChoisi(b.dataset.posteUid)));
  }
  function utilisateurEffectif() {
    if (currentUser?.postePartage && !window.__modeTele) { // la télé reste sur le compte du poste
      const i = lirePoste();
      if (i?.uid === currentUser.uid) return { ...currentUser, postePartage: false, viaPoste: currentUser.uid }; // espace du compte partagé
      const u = i && usersList.find(x => x.uid === i.uid);
      return u ? { ...u, viaPoste: currentUser.uid } : currentUser;
    }
    if (!apercuUid || currentUser?.role !== "super_admin") return currentUser;
    const u = usersList.find(x => x.uid === apercuUid);
    return u ? { ...u, apercu: true } : currentUser;
  }
  // Module en construction : visible et utilisable par le Super Admin ;
  // visible (avec son ruban) mais fermé par un écran « chantier » pour la
  // Direction ; totalement masqué pour les autres rôles.
  const estMasqueConstruction = (id, user) => modulesConstruction.includes(id) && user.role !== "direction" && (user.role !== "super_admin" || user.apercu);
  const estFermeConstruction = (id, user) => modulesConstruction.includes(id) && user.role === "direction";

  // Bouton "retour" du navigateur (ou geste retour mobile) : par défaut
  // il quitte carrément l'appli puisque celle-ci ne pousse jamais
  // d'entrée dans l'historique. On piège ce retour pour qu'il ramène
  // toujours à l'écran d'accueil de l'appli, jamais en dehors.
  function armerRetourNavigateur() {
    history.pushState({ appGuard: true }, "", window.location.href);
  }
  window.addEventListener("popstate", () => {
    if (currentCategory !== null) { currentCategory = null; currentSubtab = null; render(); }
    armerRetourNavigateur(); // ré-arme immédiatement pour le prochain retour
  });

  const ALL = ["super_admin","admin","n1","technicien","menage","mi_temps","direction"];
  const MENAGE_ROLES = ["super_admin","admin","n1","direction","menage","mi_temps"];
  const GESTION = ["super_admin","admin","n1"]; // gestion quotidienne (contenu)
  const ADMIN_ONLY = ["super_admin","admin"]; // administration du systeme (comptes, corbeille...)
  const SUPER_ADMIN_ONLY = ["super_admin"];

  function dispositifCategories(user) {
    return dispositifsList
      .filter(d => user.role === "direction" || hasAccess(accessMap, d, user) || (user.extraOnglets || []).includes("disp-" + d))
      .map(d => ({
        id: "disp-" + d, label: d, icon: /mahdi|daoud/i.test(d) ? "🗑️" : "🧽", desc: /mahdi|daoud/i.test(d) ? "Poubelles Cécile Sauvage, heures" : "Fiches, traçabilité",
        subtabs: (dispositifSettings[d]?.ongletsMasques ?? (/mahdi|daoud/i.test(d) ? ["fiches", "planning", "prestataire", "stats-menage"] : [])).reduce((l, m) => l.filter(t => t.id !== m), [
          { id: "fiches",      label: "Fiches",      icon: "📋", roles: MENAGE_ROLES,       mount: (c, u) => mountFichesForDispositif(c, u, d) },
          ...((dispositifSettings[d]?.poubelles ?? /mahdi|daoud/i.test(d)) ? [{ id: "poubelles", label: "Poubelles", icon: "🗑️", roles: MENAGE_ROLES, mount: (c, u) => mountPoubelles(c, u, d) }] : []),
          ...(/mahdi|daoud/i.test(d) ? [
            { id: "pointage", label: "Mes heures", icon: "⏱️", roles: MENAGE_ROLES, mount: (c, u) => mountPointage(c, u, d) },
            { id: "archive", label: "Archive", icon: "🗄️", roles: [...GESTION,"direction"], mount: (c, u) => mountArchiveForDispositif(c, u, d) },
          ] : heuresEnabled(dispositifSettings, d) ? [
            { id: "heures", label: "Heures", icon: "🕒", roles: MENAGE_ROLES, mount: mountHeures },
            { id: "repartition", label: "Répartition", icon: "📊", roles: MENAGE_ROLES, mount: (c, u) => mountRepartitionForDispositif(c, u, d) },
            { id: "archive", label: "Archive", icon: "🗄️", roles: [...GESTION,"direction"], mount: (c, u) => mountArchiveForDispositif(c, u, d) },
          ] : []),
          { id: "tracabilite", label: "Traçabilité", icon: "🧾", roles: [...GESTION, "direction"],       mount: (c, u) => /mahdi|daoud/i.test(d) ? mountTracabilitePoubelles(c, u, d) : mountTracabiliteForDispositif(c, u, d) },
          { id: "prestataire", label: "Accès prestataire", icon: "🔗", roles: GESTION, mount: mountAccesRemplacants },
          ...(/mahdi|daoud/i.test(d) ? [] : [{ id: "gros-menage", label: "Gros ménage", icon: "🧽", roles: GESTION, mount: (c, u) => mountMenagePonctuelDispositif(c, u, d) }]),
          { id: "planning",    label: "Planning",    icon: "📅", roles: MENAGE_ROLES, mount: (c, u) => mountPlanningMenage(c, u, d) },
          { id: "stats-menage", label: "Statistiques", icon: "📊", roles: [...GESTION, "direction"], mount: (c, u) => mountStatsMenage(c, u, d) },
        ]),
      }));
  }

  function staticCategories() {
    return [
      {
        id: "direct", label: "Tableau de bord direct", icon: "🛰️", desc: "Tout voir d'un coup d'œil, en direct : urgences, charge, équipe, alertes",
        subtabs: [
          { id: "vue", label: "En direct", icon: "🛰️", roles: [...GESTION,"direction"], mount: mountTableauDirect },
        ],
      },
      {
        id: "statistiques", label: "Statistiques", icon: "📊", desc: "Tableau de bord — vue d'ensemble de l'activité",
        subtabs: [
          { id: "vue", label: "Vue d'ensemble", icon: "📊", roles: [...GESTION,"direction"], mount: mountStatistiques },
        ],
      },
      {
        id: "astreinte", label: "Astreinte", icon: "📅", desc: "Planning d'astreinte, interventions",
        subtabs: [
          { id: "calendrier",     label: "Calendrier",     icon: "📅", roles: ALL,                         mount: mountCalendrier },
          { id: "interventions",  label: "Interventions",  icon: "🔧", roles: [...GESTION,"technicien"], mount: mountInterventionsTab },
          { id: "synthese",       label: "Synthèse",       icon: "📊", roles: [...GESTION,"direction"],  mount: mountSyntheseTab },
          { id: "transferts",     label: "Historique transferts", icon: "🔄", roles: [...GESTION,"direction"], mount: mountTransfertsTab },
          { id: "cloture-frais", label: "Clôture & frais", icon: "💶", roles: [...GESTION,"direction"], mount: mountClotureFraisTab },
        ],
      },
      // Équipe & absences : sorti de l'Astreinte, car les absences servent à toute l'appli.
      {
        id: "equipe", label: "Équipe & absences", icon: "👥", desc: "Qui est là aujourd'hui, absences (congés, RTT, arrêts, enfant malade), coordonnées",
        subtabs: [
          { id: "aujourdhui",  label: "Aujourd'hui", icon: "☀️", roles: ALL, mount: mountEquipeAujourdhui },
          { id: "absences",    label: "Absences",    icon: "🏖️", roles: GESTION, mount: mountAbsencesTab },
          { id: "vue-equipe",  label: "Vue équipe (binômes)", icon: "🎨", roles: [...GESTION, "direction"], mount: mountVueEquipeTab },
          { id: "coordonnees", label: "Coordonnées", icon: "📞", roles: ALL, mount: mountCoordonneesTab },
        ],
      },
      {
        id: "administration", label: "Administration", icon: "🛠️", desc: "Comptes, accès, paramétrage des listes",
        subtabs: [
          { id: "utilisateurs", label: "Utilisateurs",       icon: "👤", roles: ADMIN_ONLY, mount: mountUtilisateurs },
          { id: "connexions",   label: "Connexions",         icon: "🟢", roles: SUPER_ADMIN_ONLY, mount: mountConnexions },
          { id: "remplacants",  label: "Accès prestataires",  icon: "🔗", roles: ADMIN_ONLY, mount: mountAccesRemplacants },
          { id: "parametrage", label: "Paramétrage", icon: "⚙️", roles: GESTION, mount: mountParametrage },
          { id: "associations", label: "Associations & Sites", icon: "🏫", roles: ADMIN_ONLY, mount: mountAssociationsSites },
          { id: "corbeille", label: "Corbeille", icon: "🗑️", roles: ADMIN_ONLY, mount: mountCorbeille },
          { id: "migration", label: "Migration photos", icon: "🔄", roles: ADMIN_ONLY, mount: mountMigrationTool },
          { id: "export-sharepoint", label: "Export SharePoint", icon: "📤", roles: ADMIN_ONLY, mount: mountExportSharepointAdmin },
          { id: "qr-masse", label: "Impression QR en masse", icon: "🖨️", roles: ADMIN_ONLY, mount: mountQrMasse },
          { id: "permissions", label: "Permissions par rôle", icon: "🔍", roles: ADMIN_ONLY, mount: mountPermissionsDoc },
        ],
      },
      {
        id: "sites", label: "Dossiers de site", icon: "🏠", desc: "Sécurité, contacts, organes techniques",
        subtabs: [
          { id: "liste", label: "Dossiers", icon: "🏢", roles: ALL, mount: mountSitesDossiers },
        ],
      },
      {
        id: "compteurs", label: "Relevé compteur", icon: "🎛️", iconHTML: `<svg viewBox="0 0 120 150" width="30" height="38" aria-hidden="true" style="display:block;margin:0 auto"><rect x="4" y="4" width="112" height="142" rx="16" fill="#c9d628"/><rect x="16" y="14" width="88" height="86" rx="12" fill="#f4f5f0"/><rect x="22" y="34" width="76" height="30" rx="3" fill="#8fd3e0" stroke="#5aa9b8" stroke-width="2"/><text x="60" y="55" text-anchor="middle" font-family="monospace" font-size="15" font-weight="700" fill="#1d3d6b">kWh</text><rect x="30" y="78" width="26" height="11" rx="3" fill="#9a9a9a"/><rect x="64" y="78" width="26" height="11" rx="3" fill="#9a9a9a"/><rect x="26" y="112" width="68" height="20" rx="4" fill="#b3bf1f"/><text x="60" y="127" text-anchor="middle" font-family="system-ui" font-size="11" font-weight="800" fill="#4a5200">LINKY</text></svg>`, desc: "Eau, gaz, électricité — avec photo et QR",
        badge: compteursAlertCount > 0 ? compteursAlertCount : null,
        subtabs: [
          { id: "liste", label: "Sites", icon: "🏢", roles: [...GESTION,"technicien"], mount: mountCompteurs },
        ],
      },
      {
        id: "masterlock", label: "Codes Masterlock", icon: "🔐", desc: "Boîtes à clés par site, avec récap équipe",
        subtabs: [
          { id: "liste", label: "Sites", icon: "🏢", roles: [...GESTION,"technicien"], mount: mountMasterlock },
        ],
      },
      {
        id: "cles", label: "Clés & badges", icon: "🔑", desc: "Prêts de clés par QR code, remises longue durée signées par mail",
        subtabs: [
          { id: "liste", label: "Clés", icon: "🔑", roles: GESTION, mount: mountCles },
        ],
      },
      {
        id: "previsionnel", label: "Prévisionnel Travaux", icon: "📋", desc: "Budget travaux/investissement, pour le conseil d'administration",
        subtabs: [
          { id: "liste", label: "Besoins", icon: "📋", roles: [...GESTION,"technicien"], mount: mountPrevisionnel },
        ],
      },
      {
        id: "taches", label: "Suivi des tâches", icon: "✅", desc: "À faire, en cours, avancement — usage interne Super Admin",
        subtabs: [
          { id: "liste", label: "Tâches", icon: "✅", roles: SUPER_ADMIN_ONLY, mount: mountTaches },
        ],
      },
      {
        id: "planning-individuel", label: "Planning individuel", icon: "🗓️", desc: "Congés, RTT, arrêts et interventions par personne, sur toute l'année",
        subtabs: [
          // Direction : consultation seule (planning.js ne permet la programmation qu'aux éditeurs)
          { id: "liste", label: "Planning", icon: "🗓️", roles: [...GESTION, "direction"], mount: mountPlanningIndividuelTab },
        ],
      },
      {
        id: "mon-planning", label: "Mon planning", icon: "🗓️", desc: "Mes interventions, congés, RTT et arrêts sur l'année",
        subtabs: [
          { id: "liste", label: "Mon planning", icon: "🗓️", roles: ["technicien", "menage", "mi_temps"], mount: mountMonPlanningTab },
        ],
      },
      {
        id: "suivi-demandes", label: "Suivi des demandes", icon: "📄", badge: (mesActionsCount + (["super_admin", "admin", "n1"].includes(utilisateurEffectif()?.role) ? aValiderCount : 0)) || null, badgeActions: mesActionsCount, badgeValider: ["super_admin", "admin", "n1"].includes(utilisateurEffectif()?.role) ? aValiderCount : 0, desc: "Demandes d'intervention importées du fichier Excel : tableau à traiter par les techniciens, + statistiques (mois, statut, association, site, urgence)",
        subtabs: [
          { id: "liste", label: "Demandes", icon: "📄", roles: [...GESTION,"direction","technicien","menage","mi_temps"], mount: mountSuiviDemandesTab },
        ],
      },
      {
        id: "parc", label: "Parc informatique", icon: "💻", desc: "Inventaire des PC envoyé par chaque utilisateur depuis un lien (comme GLPI)",
        subtabs: [
          { id: "pcs", label: "Parc", icon: "💻", roles: SUPER_ADMIN_ONLY, mount: (c, u) => import("./parc-informatique.js").then(m => m.mountParc(c, u)) },
        ],
      },
      {
        id: "prestataires", label: "Prestataires", icon: "🤝", desc: "Coordonnées de chaque prestataire, suivi de leurs accès, liens de demande",
        subtabs: [
          { id: "annuaire", label: "Annuaire", icon: "📇", roles: GESTION, mount: (c, u) => import("./prestataires-hub.js").then(m => m.mountPrestaAnnuaire(c, u)) },
          { id: "acces", label: "Accès", icon: "🔗", roles: GESTION, mount: (c, u) => import("./prestataires-hub.js").then(m => m.mountPrestaAcces(c, u)) },
          { id: "liens", label: "Liens de demande", icon: "📝", roles: GESTION, mount: (c, u) => import("./prestataires-hub.js").then(m => m.mountPrestaLiens(c, u)) },
        ],
      },
      {
        id: "logements", label: "Logements Bât. A / B", icon: "🏠", desc: "Occupation des chambres, vidage, transfert, planning saisonnier (miroir de l'outil logements)",
        subtabs: [
          // Rôles de terrain : seulement si "Gérer l'accès" le donne (Lecture/Modification)
          { id: "liste", label: "Logements", icon: "🏠", roles: [...GESTION, "direction", "technicien", "menage", "mi_temps"], mount: mountLogements },
        ],
      },
      {
        id: "stock-menage", label: "Stock Ménage", icon: "🧻", desc: "PQ, savon, entretien — sorties attribuées à un centre ou au dispositif MNA",
        subtabs: [
          { id: "liste", label: "Stock", icon: "🧻", roles: [...GESTION,"menage","technicien"], mount: mountStockMenage },
        ],
      },
      {
        id: "stock", label: "Stock maintenance", icon: "📦", desc: "Stock atelier : produits, inventaire QR, commandes",
        badgeAtelier: stockAlertCount.central > 0 ? stockAlertCount.central : null,
        subtabs: [
          { id: "produits",   label: "Produits",   icon: "📦", roles: GESTION,              mount: mountStockProduits },
          { id: "inventaire", label: "Inventaire", icon: "📷", roles: [...GESTION,"technicien"], mount: mountStockInventaire },
          { id: "commandes",  label: "Commandes",  icon: "📧", roles: [...GESTION,"direction"],  mount: mountStockCommandes },
          { id: "fournisseurs", label: "Fournisseurs", icon: "🏭", roles: GESTION, mount: mountFournisseurs },
        ],
      },
      {
        // Même droit d'accès que "Stock maintenance" (permId) : pas de
        // nouvelle case à cocher dans "Gérer l'accès".
        id: "stock-deporte", permId: "stock", label: "Stock déporté", icon: "🏢", desc: "Stock gardé sur les sites : articles, liste type, demande de devis globale",
        badgeSites: stockAlertCount.deporte > 0 ? stockAlertCount.deporte : null,
        subtabs: [
          { id: "sites",      label: "Sites",       icon: "🏢", roles: [...GESTION,"technicien"], mount: mountStockSites },
          { id: "catalogue-sites", label: "Catalogue sites", icon: "🗂️", roles: GESTION, mount: mountStockCatalogueSite },
          { id: "devis",      label: "Demande de devis", icon: "📧", roles: [...GESTION,"direction"], mount: mountStockSitesDevis },
        ],
      },
      {
        id: "espaces-verts", label: "Espaces verts", icon: "🌿", desc: "Feuilles de traçabilité des espaces verts des maisons MNA, avec photos et suivi des prestations",
        subtabs: [
          { id: "intervention", label: "Intervention", icon: "📝", roles: [...GESTION, "technicien"], mount: mountEspacesVertsIntervention },
          { id: "suivi", label: "Suivi par site", icon: "📊", roles: [...GESTION, "direction", "technicien"], mount: mountEspacesVertsSuivi },
        ],
      },
      {
        id: "ecran-atelier", label: "Écran atelier", icon: "📺", desc: "Télé de l'atelier (urgences en direct, baromètre, astreinte) et son pense-bête, modifiable d'ici",
        subtabs: [
          { id: "pense-bete", label: "Pense-bête", icon: "📌", roles: GESTION, mount: mountPenseBete },
          { id: "ecran", label: "Écran", icon: "📺", roles: [...GESTION, "technicien"], mount: mountEcranAtelier },
        ],
      },
      {
        id: "equipe-terrain", label: "Équipe sur le terrain", icon: "📍", desc: "Où sont les techniciens qui partagent leur position (appli ouverte), avec le site le plus proche",
        subtabs: [
          { id: "carte", label: "Carte", icon: "📍", roles: GESTION, mount: mountEquipeTerrain },
        ],
      },
      {
        id: "durete-eau", label: "Dureté de l'eau", icon: "💧", desc: "Contrôle de la dureté de l'eau (TH) tous les 3 mois par le technicien en charge de chaque site",
        subtabs: [
          { id: "controles", label: "Contrôles", icon: "💧", roles: [...GESTION, "technicien", "direction"], mount: mountDureteEau },
        ],
      },
      {
        id: "notes-frais", label: "Notes de frais", icon: "🧾", desc: "Notes de frais de déplacements (CG01) par lien : km calculés automatiquement, tickets lus par l'IA, PDF pour Zeendoc",
        subtabs: [
          { id: "moi", label: "Ma note de frais", icon: "📷", roles: ALL, mount: mountNotesFraisMoi },
          { id: "tableau", label: "Tableau de bord", icon: "📊", roles: ADMIN_ONLY, mount: mountNotesFraisTableau },
          { id: "recues", label: "Notes reçues", icon: "🧾", roles: ADMIN_ONLY, mount: mountNotesFraisRecues },
          { id: "parametres", label: "Paramètres", icon: "⚙️", roles: ADMIN_ONLY, mount: mountNotesFraisParametres },
          { id: "nettoyage", label: "Tous les tickets", icon: "🧹", roles: SUPER_ADMIN_ONLY, mount: mountNotesFraisNettoyage },
        ],
      },
      {
        id: "ssiap360", label: "SSIAP360", icon: "🧯", desc: "Formations SSIAP et SST aux Établières : modules, simulateur, salle de formation, planning",
        subtabs: [
          { id: "app", label: "SSIAP360", icon: "🧯", roles: ALL, mount: mountSsiap360 },
        ],
      },
      {
        id: "fiches-poste", label: "RH", icon: "👥", desc: "Fiches de poste (RH05) et demandes de contrat (RH01) : modèles, calculs automatiques, PDF et SharePoint — réservé au responsable",
        subtabs: [
          { id: "fiches", label: "Fiches de poste", icon: "📄", roles: SUPER_ADMIN_ONLY, mount: mountFichesPoste },
          { id: "contrats", label: "Demandes de contrat", icon: "📝", roles: SUPER_ADMIN_ONLY, mount: mountContratsRH },
        ],
      },
      {
        id: "mails", label: "Assistant mails", icon: "✉️", desc: "Mails Outlook triés par l'IA, avec brouillons de réponse",
        subtabs: [
          { id: "liste", label: "Mails", icon: "✉️", roles: SUPER_ADMIN_ONLY, mount: mountMails },
        ],
      },
    ];
  }

  function allCategories(user) {
    // Les dispositifs ménage s'insèrent après « Astreinte » ; toutes les
    // autres tuiles suivent dans l'ordre de staticCategories() (une tuile
    // ajoutée là-bas apparaît donc automatiquement).
    const [statistiques, astreinte, ...autres] = staticCategories();
    return [statistiques, astreinte, ...dispositifCategories(user), ...autres];
  }

  watchAuth((user) => {
    if (!user) { window.location.href = "index.html" + window.location.search; return; } // garde ?ecran=atelier, ?stock=… après la connexion
    // Version de TEST (/beta/) : réservée au Super Admin. Les autres
    // utilisateurs sont renvoyés vers la version validée (même lien, même QR).
    if (CANAL_TEST && user.role !== "super_admin") { window.location.replace("/app.html" + window.location.search + window.location.hash); return; }
    currentUser = user;
    window.__smmNom = user?.nom || user?.email || "";
    window.__smmRole = user?.role || null;
    import("./blague-lionel.js").then(m => m.initBlagueLionel(`${user?.nom || ""} ${user?.email || ""}`, user?.role)).catch(() => {});
    // Saisie sans réseau : bandeau « Hors ligne / envoi en attente » et copie de l'appli sur l'appareil.
    import("./hors-ligne.js").then(m => { m.installerModeHorsLigne(); m.initHorsLigne(); }).catch(() => {});
    import("./geoloc-partage.js").then(m => m.initPartagePosition(user, modulesConstruction)).catch(() => {});
    // L'écran atelier suit l'astreinte lui-même : NE PAS redessiner toute l'appli (ça recréait l'écran
    // et faisait sortir la télé du plein écran à chaque modification du planning d'astreinte).
    suivreMembresAstreinte(() => { if (currentCategory === "ecran-atelier") return; try { render(); } catch (e) { /* écran pas encore prêt */ } });
    // Télé de l'atelier : .../app.html?ecran=atelier ouvre directement l'écran,
    // en mode télé (plein écran dans la fenêtre, sans la barre de l'appli).
    if (new URLSearchParams(window.location.search).get("ecran") === "atelier" && currentCategory === null) {
      currentCategory = "ecran-atelier"; currentSubtab = "ecran"; window.__modeTele = true;
    }
    // Envoi SMS + image depuis le téléphone (QR affiché sur PC) : .../app.html?envoi=TOKEN
    const envoiParam = new URLSearchParams(window.location.search).get("envoi");
    if (envoiParam) {
      history.replaceState(null, "", window.location.pathname);
      setTimeout(() => import("./parametres.js").then(m => m.ouvrirEnvoiTelephone(envoiParam, user)).catch(e => alert("Envoi impossible : " + (e?.message || e))), 600);
    }
    // Lien direct depuis un QR produit (scanné avec l'appareil photo du
    // téléphone, hors appli) : .../app.html?stock=ID_PRODUIT
    const stockParam = new URLSearchParams(window.location.search).get("stock");
    if (stockParam && currentCategory === null) {
      currentCategory = "stock";
      currentSubtab = "inventaire";
      window.stockDeepLinkProduitId = stockParam;
      history.replaceState(null, "", window.location.pathname);
    }
    // Idem pour un produit du Stock Ménage : .../app.html?stockmenage=ID_PRODUIT
    const stockMenageParam = new URLSearchParams(window.location.search).get("stockmenage");
    if (stockMenageParam && currentCategory === null) {
      currentCategory = "stock-menage";
      currentSubtab = "liste";
      window.stockMenageDeepLinkProduitId = stockMenageParam;
      history.replaceState(null, "", window.location.pathname);
    }
    // QR général par zone menant directement au mode rapide d'actualisation
    // de tous les produits de cette zone : .../app.html?stockmenagerapide=ecole (ou agropolis)
    const stockMenageRapideParam = new URLSearchParams(window.location.search).get("stockmenagerapide");
    if (stockMenageRapideParam && currentCategory === null) {
      currentCategory = "stock-menage";
      currentSubtab = "liste";
      window.stockMenageRapideDeepLinkZone = stockMenageRapideParam;
      history.replaceState(null, "", window.location.pathname);
    }
    // Idem pour un article de stock déporté par site : .../app.html?stocksite=ID
    const stockSiteParam = new URLSearchParams(window.location.search).get("stocksite");
    if (stockSiteParam && currentCategory === null) {
      currentCategory = "stock-deporte";
      currentSubtab = "sites";
      window.stockSiteDeepLinkId = stockSiteParam;
      history.replaceState(null, "", window.location.pathname);
    }
    // QR unique par résidence menant directement au mode rapide de
    // l'inventaire de ce site : .../app.html?stocksiterapide=ID_DOSSIER
    const stockSiteRapideParam = new URLSearchParams(window.location.search).get("stocksiterapide");
    if (stockSiteRapideParam && currentCategory === null) {
      currentCategory = "stock-deporte";
      currentSubtab = "sites";
      window.stockSiteRapideDeepLinkId = stockSiteRapideParam;
      history.replaceState(null, "", window.location.pathname);
    }
    // QR unique menant directement au mode rapide de l'inventaire :
    // .../app.html?stockrapide=1
    const stockRapideParam = new URLSearchParams(window.location.search).get("stockrapide");
    if (stockRapideParam && currentCategory === null) {
      currentCategory = "stock";
      currentSubtab = "inventaire";
      window.stockRapideDeepLink = true;
      history.replaceState(null, "", window.location.pathname);
    }
    // QR unique par compteur menant directement à son formulaire de
    // relevé : .../app.html?compteurrelever=ID_COMPTEUR
    const compteurRelevParam = new URLSearchParams(window.location.search).get("compteurrelever");
    if (compteurRelevParam && currentCategory === null) {
      currentCategory = "compteurs";
      currentSubtab = "liste";
      window.compteurRelevDeepLinkId = compteurRelevParam;
      history.replaceState(null, "", window.location.pathname);
    }
    if (!sitesSubscribed) {
      sitesSubscribed = true;
      armerRetourNavigateur();
      watchSites((sitesList) => {
        dispositifsList = [...new Set(sitesList.map(s => s.dispositif || "Dispositif MNA"))];
        render();
      });
      watchAccess((a) => { accessMap = a; render(); });
      watchDispositifSettings((s) => { dispositifSettings = s; render(); });
      // Export vers SharePoint à chaque connexion, en arrière-plan, sans
      // bloquer ni ralentir l'affichage. Ne fait rien si aucune session
      // Microsoft n'est déjà active.
      runDailyExportIfNeeded();
    }
    if (!ordreOngletsAbonne) {
      ordreOngletsAbonne = true;
      watchOrdreOnglets((o) => { const avant = JSON.stringify(ordreOnglets); ordreOnglets = o || {}; if (avant !== JSON.stringify(ordreOnglets) && currentCategory && !reorgOnglets) render(); });
    }
    if (!homeOrderSubscribed) {
      homeOrderSubscribed = true;
      // homeOrder ne sert qu'à classer les tuiles de l'écran d'accueil :
      // on ne redessine que si on est sur cet écran, pour ne jamais
      // interrompre une saisie en cours dans un module ouvert.
      watchHomeOrder((o) => { homeOrder = o; if (currentCategory === null) render(); });
    }
    // Badges d'alerte stock : abonnement dans render() (voir « QUOTA »).
    if (!modulesConstructionSubscribed) {
      modulesConstructionSubscribed = true;
      watchModulesConstruction((ids) => { modulesConstruction = ids; if (currentUser) import("./geoloc-partage.js").then(m => m.initPartagePosition(currentUser, ids)).catch(() => {}); if (currentCategory === null || estMasqueConstruction(currentCategory, utilisateurEffectif())) render(); });
    }
    // Interventions gardées sur l'appareil (quota/réseau) : envoi automatique.
    if (!window.__intervAttente) { window.__intervAttente = true; import("./interventions-attente.js").then(m => m.demarrerEnvoiAuto()).catch(() => {}); }
    if (!window.__synchroDemandesAuto && ["super_admin", "admin", "n1"].includes(user.role)) {
      window.__synchroDemandesAuto = true;
      import("./demandes-auto.js").then(m => m.demarrerSynchroAutoDemandes()).catch(e => console.warn("Synchro auto demandes :", e));
    }
    if (!usersSubscribed && user.postePartage) {
      usersSubscribed = true;
      watchUsers((l) => { usersList = l; render(); });
      surveillerPoste();
    }
    if (!usersSubscribed && user.role === "super_admin") {
      usersSubscribed = true;
      let migFaite = false;
      watchUsers((l) => { usersList = l; if (!migFaite && l.length) { migFaite = true; migrationAccesTechSuivi(l); } if (apercuUid) render(); else majSelectApercu(); });
    }
    if (!compteursAlertSubscribed) {
      compteursAlertSubscribed = true;
      watchCompteursAlertCount((n) => { compteursAlertCount = n; if (currentCategory === null) render(); });
    }
    render();
  });

  // Tuiles gérées au cas par cas, par utilisateur, pour les rôles de
  // terrain (technicien/menage/mi_temps) — via user.permissions, réglé
  // dans Paramètres → Utilisateurs → "Gérer l'accès". Un utilisateur de
  // l'un de ces rôles ne voit une de ces tuiles QUE si elle vaut "read" ou
  // "write" dans son profil ; absente ou "none" ⇒ tuile masquée, même si
  // le rôle y donnerait normalement accès plus bas. Volontairement sans
  // "Administration" ni "Suivi des tâches" (Super Admin), jamais
  // accessibles à ces rôles de toute façon. Les autres rôles (admin, n1,
  // super_admin) et les tuiles dispositif ménage ("disp-...",
  // via extraOnglets) ne sont pas concernés par ce mécanisme.
  // Migration unique (Super Admin) : donne aux techniciens l'accès
  // "Modification" sur Suivi des demandes, nécessaire pour l'envoi en
  // validation. Exécutée une seule fois (drapeau config/migrations), les
  // réglages faits ensuite à la main dans "Gérer l'accès" sont respectés.
  async function migrationAccesTechSuivi(liste) {
    try {
      const ref = docMig(dbMig, "config", "migrations");
      const snap = await getDocMig(ref);
      if (snap.exists() && snap.data().techSuiviDemandesWrite) return;
      let n = 0;
      for (const u of liste) {
        if (u.role !== "technicien" || (u.permissions || {})["suivi-demandes"] === "write") continue;
        await updateUser(u.uid, { ["permissions.suivi-demandes"]: "write" });
        n++;
      }
      await setDocMig(ref, { techSuiviDemandesWrite: new Date().toISOString(), techSuiviDemandesNb: n }, { merge: true });
      if (n) console.info(`Accès Suivi des demandes (modification) donné à ${n} technicien(s).`);
    } catch (e) { console.error("migrationAccesTechSuivi:", e); }
  }
  const TUILES_GEREES_PAR_UTILISATEUR = ["statistiques", "astreinte", "sites", "compteurs", "masterlock", "previsionnel", "planning-individuel", "suivi-demandes", "logements", "stock-menage", "stock"];
  const ROLES_ACCES_CAS_PAR_CAS = ["technicien", "menage", "mi_temps"];
  // Direction : voit tout comme le Super Admin, en consultation seule —
  // sauf l'Administration (comptes, corbeille…) et le Suivi des tâches.
  const TUILES_INTERDITES_DIRECTION = ["administration", "taches", "mails"];
  // Ordre des onglets choisi par le Super Admin (glisser-déposer), appliqué à tous.
  let ordreOnglets = {};
  let ordreOngletsAbonne = false;
  let reorgOnglets = false;
  function categorySubtabsFor(category, user) {
    const liste = categorySubtabsBrut(category, user);
    const ordre = ordreOnglets[category?.id];
    if (!Array.isArray(ordre) || !ordre.length) return liste;
    const rang = (id) => { const i = ordre.indexOf(id); return i < 0 ? 1000 : i; };
    return liste.map((s, i) => ({ s, i })).sort((a, b) => (rang(a.s.id) - rang(b.s.id)) || (a.i - b.i)).map(x => x.s);
  }
  // Onglets réservés au Super Admin (mails, connexions, tâches) : jamais
  // visibles par un autre rôle, quelles que soient les règles ci-dessous
  // (direction = tout en lecture, accès bonus « extraOnglets »…).
  function categorySubtabsBrut(category, user) {
    const l = categorySubtabsBrut0(category, user);
    return user.role === "super_admin" ? l : l.filter(s => !(s.roles.length === 1 && s.roles[0] === "super_admin"));
  }
  function categorySubtabsBrut0(category, user) {
    // Membre du roulement d'astreinte (quel que soit son rôle) : voit l'onglet
    // Interventions comme un technicien pour compléter ses horaires.
    if (category.id === "astreinte" && user.role !== "technicien" && !["super_admin", "admin", "n1", "direction"].includes(user.role) && personneAstreinte(user)) {
      return category.subtabs.filter(s => s.roles.includes("technicien"));
    }
    if (user.role === "direction") {
      if (TUILES_INTERDITES_DIRECTION.includes(category.id)) return [];
      return category.subtabs;
    }
    if (ROLES_ACCES_CAS_PAR_CAS.includes(user.role) && TUILES_GEREES_PAR_UTILISATEUR.includes(category.permId || category.id)) {
      const niveau = (user.permissions || {})[category.permId || category.id] || "none";
      if (niveau === "none") return [];
      return category.subtabs.filter(s => s.roles.includes(user.role));
    }
    // Dispositifs ménage ("disp-...") : mécanisme extraOnglets existant,
    // inchangé — un utilisateur avec un accès bonus explicite voit tous
    // les sous-onglets de ce dispositif même si son rôle habituel ne les
    // couvre pas.
    // … sauf les onglets de gestion (accès prestataire, paramètres,
    // traçabilité), réservés aux responsables même avec un accès bonus.
    if ((user.extraOnglets || []).includes(category.id)) return category.subtabs.filter(s => GESTION.includes(user.role) || !["prestataire", "parametres", "tracabilite", "stats-menage"].includes(s.id) || (["tracabilite", "stats-menage"].includes(s.id) && user.role === "direction"));
    return category.subtabs.filter(s => s.roles.includes(user.role));
  }
  function visibleCategoriesFor(user) {
    const visibles = allCategories(user)
      .filter(c => c.id !== "administration") // accessible par la roue crantée en haut, plus en tuile
      .filter(c => !estMasqueConstruction(c.id, user))
      .filter(c => categorySubtabsFor(c, user).length > 0)
      .map(c => modulesConstruction.includes(c.id) ? { ...c, enConstruction: true } : c);
    if (homeOrder.length === 0) return visibles;
    // Catégories déjà classées, dans l'ordre sauvegardé, puis toute
    // catégorie nouvelle (pas encore dans l'ordre — ex. nouveau
    // dispositif) à la suite, dans son ordre naturel.
    const parId = new Map(visibles.map(c => [c.id, c]));
    // "Stock déporté" (séparé de "Stock maintenance") : placé juste après
    // lui tant qu'il n'a pas encore de place dans l'ordre sauvegardé.
    const ordre = (homeOrder.includes("stock") && !homeOrder.includes("stock-deporte"))
      ? homeOrder.flatMap(id => id === "stock" ? ["stock", "stock-deporte"] : [id]) : homeOrder;
    const classees = ordre.map(id => parId.get(id)).filter(Boolean);
    const idsClasses = new Set(classees.map(c => c.id));
    const nouvelles = visibles.filter(c => !idsClasses.has(c.id));
    // Le tableau de bord direct, tant qu'il n'a pas de place choisie, passe en premier.
    return [...nouvelles.filter(c => c.id === "direct"), ...classees, ...nouvelles.filter(c => c.id !== "direct")];
  }

  // Écran atelier déjà affiché : les mises à jour de données de l'appli (utilisateurs, accès, astreinte…)
  // ne doivent PAS le reconstruire — sinon la télé « saute » et sort du plein écran. L'écran se met à
  // jour tout seul (ses propres écoutes + rafraîchissement toutes les 30 s).
  let atelierAffiche = null;
  function render() {
    // Le panneau ⚙️ reste ouvert pendant les rafraîchissements (données qui arrivent) ; il se ferme si on change de tuile.
    fermerParametresTuile(true, currentCategory);
    const app = document.getElementById("app");
    if (currentCategory === "ecran-atelier" && atelierAffiche && atelierAffiche.isConnected && atelierAffiche.dataset.sous === String(currentSubtab) && atelierAffiche.dataset.uid === String(currentUser?.uid || "")) return;
    atelierAffiche = null;
    try { suivreMesActions(currentUser?.role ? utilisateurEffectif()?.uid : null); suivreAValider(currentUser?.role); suivreDemandesOuvertes(currentUser?.role); } catch (e) { console.error(e); }

    if (currentUser.role === null) {
      // Salarié du groupe connecté par son compte Microsoft (SSO), sans rôle dans l'appli :
      // il n'a accès qu'à ses notes de frais.
      if (/@etablieres\.fr$/i.test(currentUser.email || "")) { location.replace("notes-frais-guest.html?interne=1"); return; }
      app.innerHTML = `
        <div class="login-screen">
          <div class="login-card">
            <div class="login-eyebrow">Compte non configuré</div>
            <h1>Presque prêt</h1>
            <p class="hint">Ton compte existe mais n'a pas encore de rôle attribué dans la base. Demande à l'administrateur de créer ton profil dans la collection <code>users</code> (voir README).</p>
            <button class="logout-btn" id="logout-btn" style="margin-top:16px">Se déconnecter</button>
          </div>
        </div>`;
      brancherBarrePoste();
    document.getElementById("logout-btn").addEventListener("click", () => logout()); document.querySelectorAll("[data-ma-loc]").forEach(b => b.onclick = () => import("./geoloc-partage.js").then(m => m.aideLocalisation()));
    document.getElementById("theme-modules-btn")?.addEventListener("click", (e) => {
      const t = basculerThemeModules(); // appliqué tout de suite, sans redessiner (aucune saisie perdue)
      e.currentTarget.textContent = t === "sombre" ? "☀️ Clair" : "🌙 Sombre";
    });
      return;
    }

    const eff = utilisateurEffectif();
    const cats = allCategories(eff);
    if (currentCategory && (estMasqueConstruction(currentCategory, eff) || !cats.some(c => c.id === currentCategory && categorySubtabsFor(c, eff).length > 0))) {
      currentCategory = null; currentSubtab = null;
    }
    const category = cats.find(c => c.id === currentCategory) || null;
    const adminCat = cats.find(c => c.id === "administration");
    const voitAdministration = adminCat && categorySubtabsFor(adminCat, eff).length > 0;

    // Accueil : en-tête au format de la GMAO Camileia (date/heure en haut à
    // gauche, menu utilisateur en haut à droite, fond marine) pour une
    // continuité visuelle entre les deux outils.
    document.body.classList.toggle("accueil-gmao", !category);
    window.__interfaceNouvelle = interfaceAccueil() !== "gmao";
    document.body.classList.toggle("interface-nouvelle", !category && window.__interfaceNouvelle);
    document.body.classList.toggle("interface-premium", !category && interfaceAccueil() === "premium");
    document.body.classList.toggle("interface-plan", !category && ["plan", "plan2"].includes(interfaceAccueil()));
    document.body.classList.toggle("interface-plan2", !category && interfaceAccueil() === "plan2");
    window.__interfaceMode = interfaceAccueil();
    window.__espacesTuiles = true;
    // Accueil toujours sombre (comme Camileia) ; modules en clair ou en
    // sombre selon le choix de l'utilisateur (bouton ☀️/🌙 en haut).
    document.documentElement.dataset.theme = category ? getThemeModules() : "sombre";
    const maintenant = new Date();
    const enteteAccueil = `
      <header class="topbar-gmao">
        <div class="gh-date">
          <svg class="gh-ico-horloge" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="21" fill="none" stroke="#fff" stroke-width="2.5"/><line id="gh-aiguille-h" x1="24" y1="24" x2="24" y2="14" stroke="#fff" stroke-width="3" stroke-linecap="round" transform="rotate(${(maintenant.getHours()%12)*30+maintenant.getMinutes()/2} 24 24)"/><line id="gh-aiguille-m" x1="24" y1="24" x2="24" y2="8" stroke="#fff" stroke-width="2.2" stroke-linecap="round" transform="rotate(${maintenant.getMinutes()*6} 24 24)"/><circle cx="24" cy="24" r="1.8" fill="#fff"/></svg>
          <span class="gh-horloge" id="gh-heure">${maintenant.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</span>
          <svg class="gh-ico-cal" viewBox="0 0 48 44" aria-hidden="true"><rect x="2" y="6" width="44" height="36" rx="4" fill="none" stroke="#fff" stroke-width="3"/><path d="M2 16h44" stroke="#fff" stroke-width="3"/><path d="M12 2v8M36 2v8" stroke="#fff" stroke-width="3" stroke-linecap="round"/></svg>
          <span class="gh-jour"><span>${maintenant.toLocaleDateString("fr-FR", { weekday: "short" })}</span> <b>${maintenant.getDate()}</b><br>${maintenant.toLocaleDateString("fr-FR", { month: "long" })}</span>
          ${["super_admin", "admin", "n1"].includes(utilisateurEffectif()?.role) ? `<span class="gh-compte-dem" id="gh-compte-dem">${compteDemandesHTML()}</span>` : ""}
        </div>
        <div class="gh-salut"><b>${maintenant.getHours() >= 18 || maintenant.getHours() < 5 ? "Bonsoir" : "Bonjour"} ${escapeHtml(String(currentUser.nom || "").trim().split(/\s+/)[0].replace(/^./, c => c.toUpperCase()).replace(/^(.)(.*)$/, (m, a, b) => a + b.toLowerCase()))} <span class="gh-salut-main">👋</span></b><small>${maintenant.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</small><i class="gh-plan-sur">Service Maintenance &amp; Ménage — Groupe Établières · Planche ${String(maintenant.getMonth() + 1).padStart(2, "0")}/${maintenant.getFullYear()}</i></div>
        <table class="gh-cartouche" aria-hidden="true"><tr><th>Projet</th><td colspan="3">Service Maintenance &amp; Ménage</td><th>Date</th><td>${maintenant.toLocaleDateString("fr-FR")}</td></tr>
          <tr><th>Maître d'ouvrage</th><td>Groupe Établières</td><th>Établi par</th><td>${escapeHtml(currentUser.nom || currentUser.email)}</td><th>Indice</th><td>${versionTexte()}</td></tr></table>
        ${CANAL_TEST ? `<div class="gh-interface-choix" title="Interface de l'accueil (version de test)"><span>🎨 Interface</span><button type="button" class="${interfaceAccueil() === "gmao" ? "on" : ""}" data-interface="gmao">GMAO</button><button type="button" class="${interfaceAccueil() === "plan" ? "on" : ""}" data-interface="plan">Plan technique</button><button type="button" class="${interfaceAccueil() === "plan2" ? "on" : ""}" data-interface="plan2">Plan technique 2</button></div>` : ""}
        <div class="gh-user">
          <button class="gh-user-btn" id="gh-user-btn" aria-haspopup="true"><svg class="gh-user-ico" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="14" fill="none" stroke="#fff" stroke-width="2"/><circle cx="16" cy="12.5" r="5" fill="none" stroke="#fff" stroke-width="2"/><path d="M7 26c2-5 5.5-7 9-7s7 2 9 7" fill="none" stroke="#fff" stroke-width="2"/></svg> <b>${escapeHtml(currentUser.nom || currentUser.email)}</b> <svg class="gh-user-chev" viewBox="0 0 16 10" aria-hidden="true"><path d="M1 1l7 7 7-7" fill="none" stroke="#fff" stroke-width="1.8"/></svg></button>
          <div class="gh-user-pop" id="gh-user-pop" hidden>
            <p class="gh-user-role">${escapeHtml(roleLabel(currentUser.role))}</p>
            ${currentUser.role === "super_admin" ? `<select id="apercu-select" class="apercu-select" title="Voir l'appli comme un autre utilisateur"><option value="">👁️ Aperçu en tant que…</option>${optionsApercu()}</select>` : ""}
            ${voitAdministration ? `<button class="nav-btn" id="admin-btn">⚙️ Administration</button>` : ""}
            ${currentUser.role === "super_admin" ? (CANAL_TEST ? `<a class="nav-btn canal-lien" href="/app.html">✅ Version validée</a>` : `<a class="nav-btn canal-lien" href="/beta/app.html">🧪 Version de test</a>`) : ""}
            <button class="nav-btn" data-ma-loc>📍 Ma localisation</button>
            <button class="logout-btn" id="logout-btn">Se déconnecter</button>
          </div>
        </div>
      </header>`;

    app.innerHTML = !category ? `
      ${enteteAccueil}
      ${barrePosteHTML(eff)}
      ${eff.apercu ? `
      <div class="apercu-bandeau">👁️ Aperçu en tant que <b>${escapeHtml(eff.nom || eff.email)}</b> (${escapeHtml(roleLabel(eff.role))}) — tu vois exactement ses tuiles et onglets. Tu peux modifier ses favoris et son planning (enregistrés sous ton compte). <button class="nav-btn" id="apercu-quitter">Quitter l'aperçu</button></div>` : ""}
      <main class="content" id="content"></main>
      <footer class="gh-pied"><span class="gh-pied-texte">Service Maintenance et Ménage · Groupe Établières${currentUser.role === "super_admin" ? ` · <span class="app-version pied-version">${versionTexte()}</span>` : ""}</span></footer>
    ` : `
      <header class="topbar">
        <div class="topbar-title">
          ${category ? `<button class="back-btn" id="back-home">← Accueil</button>` : ""}
          <div class="topbar-title-row">
            <img src="img/logo-etablieres.png" alt="Groupe Établières" class="topbar-logo">
            <div class="topbar-title-text">
              <span class="topbar-eyebrow">Groupe Établières · Service Maintenance et Ménage</span>
              ${category
                ? `<h1>${escapeHtml(category.label)}${modulesConstruction.includes(category.id) ? " 🚧" : ""}${categorySubtabsFor(category, eff).find(s => s.id === currentSubtab) ? ` <span class="accent">› ${escapeHtml(categorySubtabsFor(category, eff).find(s => s.id === currentSubtab).label)}</span>` : ""}</h1>`
                : `<h1>Établières</h1>`}
            </div>
          </div>
        </div>
        <div class="topbar-user">
          <span><b>${escapeHtml(currentUser.nom || currentUser.email)}</b> · ${escapeHtml(roleLabel(currentUser.role))}${currentUser.role === "super_admin" ? ` <em class="app-version top-version">${versionTexte()}</em>` : ""}</span>
          ${currentUser.role === "super_admin" ? `<select id="apercu-select" class="apercu-select" title="Voir l'appli comme un autre utilisateur"><option value="">👁️ Aperçu en tant que…</option>${optionsApercu()}</select>` : ""}
          <button class="nav-btn theme-modules-btn" id="theme-modules-btn" title="Affichage clair ou sombre">${getThemeModules() === "sombre" ? "☀️ Clair" : "🌙 Sombre"}</button>
          ${voitAdministration ? `<button class="nav-btn gear-btn ${currentCategory === "administration" ? "active" : ""}" id="admin-btn" title="Administration">⚙️</button>` : ""}
          ${currentUser.role === "super_admin" ? (CANAL_TEST ? `<a class="nav-btn canal-lien" href="/app.html" title="Revenir à la version validée">✅ Validée</a>` : `<a class="nav-btn canal-lien" href="/beta/app.html" title="Ouvrir la version de test">🧪 Test</a>`) : ""}
          <button class="nav-btn" data-ma-loc title="Activer / vérifier la localisation de cet appareil">📍</button>
          <button class="logout-btn" id="logout-btn">Se déconnecter</button>
        </div>
      </header>
      ${eff.apercu ? `
      <div class="apercu-bandeau">👁️ Aperçu en tant que <b>${escapeHtml(eff.nom || eff.email)}</b> (${escapeHtml(roleLabel(eff.role))}) — tu vois exactement ses tuiles et onglets. Tu peux modifier ses favoris et son planning (enregistrés sous ton compte). <button class="nav-btn" id="apercu-quitter">Quitter l'aperçu</button></div>` : ""}
      ${barrePosteHTML(eff)}
      ${category && modulesConstruction.includes(category.id) && !eff.apercu && eff.role === "super_admin" ? `<div class="construction-bandeau">🚧 Module en construction — visible uniquement par le Super Admin (masqué pour tous les autres, y compris dans Statistiques).</div>` : ""}
      ${category ? `
      <nav class="tabs ${reorgOnglets ? "tabs-reorg" : ""}" id="tabs-nav" style="--nb-onglets:${Math.min(3, categorySubtabsFor(category, eff).length)}" data-nb="${categorySubtabsFor(category, eff).length}">
        ${categorySubtabsFor(category, eff).map(s => `<button class="tab-btn ${s.id===currentSubtab?'active':''}" data-subtab="${s.id}"><span class="tab-ico">${s.icon}</span><span class="tab-lib">${s.label}</span></button>`).join("")}
      ${aDesParametres(category.id, eff.role) ? `<button type="button" class="tab-btn tab-gear-btn" id="tab-gear-btn" title="Paramètres de « ${escapeHtml(category.label)} »"><span class="tab-ico">⚙️</span><span class="tab-lib">Paramètres</span></button>` : ""}
      ${eff.role === "super_admin" && !eff.apercu && categorySubtabsFor(category, eff).length > 1 ? `<button type="button" class="tab-reorg-btn ${reorgOnglets ? "on" : ""}" id="tab-reorg-btn" title="Réorganiser les onglets">${reorgOnglets ? "✓ Terminé" : "↕️"}</button>` : ""}
      </nav>` : ""}
      <main class="content" id="content"></main>
    `;

    brancherBarrePoste();
    document.getElementById("logout-btn").addEventListener("click", () => logout()); document.querySelectorAll("[data-ma-loc]").forEach(b => b.onclick = () => import("./geoloc-partage.js").then(m => m.aideLocalisation()));
    document.getElementById("theme-modules-btn")?.addEventListener("click", (e) => {
      const t = basculerThemeModules(); // appliqué tout de suite, sans redessiner (aucune saisie perdue)
      e.currentTarget.textContent = t === "sombre" ? "☀️ Clair" : "🌙 Sombre";
    });
    document.getElementById("theme-btn")?.addEventListener("click", (e) => {
      cycleTheme();
      e.currentTarget.textContent = THEME_LABELS[getStoredTheme()]; // mise à jour du libellé seule, sans re-render de l'écran en cours (évite de perdre une saisie non enregistrée)
    });
    brancherCompteDemandes();
    document.querySelectorAll("[data-interface]").forEach(b => b.addEventListener("click", () => {
      try { localStorage.setItem("etablieres-interface", b.dataset.interface); } catch { /* */ }
      render();
    }));
    const userBtn = document.getElementById("gh-user-btn"), userPop = document.getElementById("gh-user-pop");
    userBtn?.addEventListener("click", (e) => { e.stopPropagation(); userPop.hidden = !userPop.hidden; });
    userPop?.addEventListener("click", (e) => e.stopPropagation());
    document.addEventListener("click", () => { if (userPop) userPop.hidden = true; }, { once: true });
    document.getElementById("admin-btn")?.addEventListener("click", () => {
      if (currentCategory === "administration") { currentCategory = null; currentSubtab = null; }
      else { currentCategory = "administration"; currentSubtab = null; }
      render();
    });
    document.getElementById("apercu-select")?.addEventListener("change", (e) => {
      apercuUid = e.target.value || null; currentCategory = null; currentSubtab = null; render();
    });
    document.getElementById("apercu-quitter")?.addEventListener("click", () => {
      apercuUid = null; currentCategory = null; currentSubtab = null; render();
    });
    const backBtn = document.getElementById("back-home");
    if (backBtn) backBtn.addEventListener("click", () => { currentCategory = null; currentSubtab = null; render(); });

    document.querySelectorAll("[data-subtab]").forEach(btn => {
      btn.addEventListener("click", () => { if (reorgOnglets) return; currentSubtab = btn.dataset.subtab; render(); });
    });
    // ⚙️ de la tuile : ses réglages dans un panneau latéral, sans quitter l'écran.
    document.getElementById("tab-gear-btn")?.addEventListener("click", () => ouvrirParametresTuile(category, eff, {
      // Les réglages d'un dispositif ménage partagent leurs écoutes avec l'onglet « Accès prestataire » : on le remonte à la fermeture.
      surFermeture: category.id.startsWith("disp-") ? () => render() : null,
    }));
    document.getElementById("tab-reorg-btn")?.addEventListener("click", () => { reorgOnglets = !reorgOnglets; render(); if (reorgOnglets) window.toast?.("↔️ Fais glisser les onglets pour les ranger, puis « Terminé »"); });
    const navOnglets = document.getElementById("tabs-nav");
    if (reorgOnglets && navOnglets && category) activerGlisserOnglets(navOnglets, (ids) => {
      ordreOnglets = { ...ordreOnglets, [category.id]: ids };
      saveOrdreOnglets(category.id, ids).then(() => window.toast?.("✓ Ordre des onglets enregistré pour tout le monde"))
        .catch(err => { console.error("saveOrdreOnglets:", err); alert("Échec de l'enregistrement de l'ordre : " + (err?.message || err)); });
    });

    renderContent(category);
  }

  // Glisser-déposer des onglets (souris et tactile), en ligne ou en grille.
  function activerGlisserOnglets(nav, onFin) {
    nav.querySelectorAll(".tab-btn").forEach(btn => {
      btn.style.touchAction = "none";
      btn.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        btn.classList.add("tab-glisse");
        const avant = [...nav.querySelectorAll(".tab-btn")].map(b => b.dataset.subtab).join();
        const bouger = (ev) => {
          const cible = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.(".tab-btn");
          if (!cible || cible === btn || cible.parentNode !== nav) return;
          const r = cible.getBoundingClientRect();
          const apres = ev.clientX > r.left + r.width / 2;
          nav.insertBefore(btn, apres ? cible.nextSibling : cible);
        };
        const lacher = () => {
          document.removeEventListener("pointermove", bouger);
          document.removeEventListener("pointerup", lacher);
          document.removeEventListener("pointercancel", lacher);
          btn.classList.remove("tab-glisse");
          const ids = [...nav.querySelectorAll(".tab-btn")].map(b => b.dataset.subtab);
          if (ids.join() !== avant) onFin(ids);
        };
        document.addEventListener("pointermove", bouger);
        document.addEventListener("pointerup", lacher);
        document.addEventListener("pointercancel", lacher);
      });
    });
  }

  function optionsApercu() {
    return usersList.filter(u => u.uid !== currentUser.uid && u.role)
      .map(u => `<option value="${escapeHtml(u.uid)}" ${u.uid === apercuUid ? "selected" : ""}>${escapeHtml(u.nom || u.email || u.uid)} — ${escapeHtml(roleLabel(u.role))}</option>`).join("");
  }
  // La liste des utilisateurs arrive après le premier affichage : on
  // complète le sélecteur sans redessiner l'écran en cours.
  function majSelectApercu() {
    const sel = document.getElementById("apercu-select");
    if (sel) sel.innerHTML = `<option value="">👁️ Aperçu en tant que…</option>${optionsApercu()}`;
  }

  function renderContent(category) {
    const content = document.getElementById("content");
    const currentUser = utilisateurEffectif(); // masque volontairement la variable globale : tout le rendu se fait avec l'utilisateur affiché
    // Navigation depuis un module vers un autre (ex. dossier de site → relevé d'un compteur).
    window.__allerCategorie = (catId) => {
      const cat = allCategories(currentUser).find(c => c.id === catId);
      if (!cat || !visibleCategoriesFor(currentUser).some(c => c.id === catId)) return false;
      currentCategory = catId; currentSubtab = categorySubtabsFor(cat, currentUser)[0]?.id || null;
      render(); window.scrollTo(0, 0); return true;
    };

    if (!category) {
      const cats = visibleCategoriesFor(currentUser);
      // QUOTA : les badges d'alerte stock relisent tout le stock (central +
      // sites) à chaque ouverture : seulement pour ceux qui voient la tuile.
      if (!stockAlertSubscribed && cats.some(c => c.id === "stock" || c.id === "stock-deporte")) {
        stockAlertSubscribed = true;
        watchStockAlertCount((counts) => { stockAlertCount = counts; if (currentCategory === null) render(); });
      }
      setTimeout(prechargerModules, 600);
      const ouvrirCategorie = (catId, dossierIdAOuvrir) => {
        window.__ouvrirCategorie = ouvrirCategorie;
        currentCategory = catId;
        const cat = allCategories(currentUser).find(c => c.id === catId);
        const subs = categorySubtabsFor(cat, currentUser);
        const voulu = window.ouvrirSousOnglet; window.ouvrirSousOnglet = null;
        currentSubtab = (voulu && subs.some(s => s.id === voulu) ? voulu : subs[0]?.id) || null;
        if (dossierIdAOuvrir) window.siteDossierDeepLinkId = dossierIdAOuvrir;
        render(); window.scrollTo(0, 0);
      };
      window.__ouvrirCategorie = ouvrirCategorie;
      // Version TEST : nouvel accueil (refonte) ; « Ancien accueil » pour revenir.
      const enTest = location.pathname.startsWith("/beta");
      let refonteOff = false; try { refonteOff = localStorage.getItem("refonte-off") === "1"; } catch { /* */ }
      if (enTest && !refonteOff) {
        content.innerHTML = `<div class="hint">Chargement…</div>`;
        import("./refonte.js").then(m => { if (currentCategory === null) m.mountRefonte(content, currentUser, cats, ouvrirCategorie); })
          .catch(e => { console.error(e); content.innerHTML = `<div class="hint">Nouvel accueil indisponible : ${e?.message || e}</div>`; });
        return;
      }
      if (enTest) setTimeout(() => { if (currentCategory !== null || document.getElementById("rf-essai")) return; const b = document.createElement("button"); b.id = "rf-essai"; b.className = "nav-btn"; b.textContent = "✨ Essayer le nouvel accueil";
        b.style.cssText = "position:fixed;right:16px;bottom:96px;z-index:900;box-shadow:0 6px 20px rgba(0,0,0,.25)"; b.onclick = () => { try { localStorage.removeItem("refonte-off"); } catch { /* */ } b.remove(); render(); }; document.body.appendChild(b);
        const nettoyer = setInterval(() => { if (currentCategory !== null) { b.remove(); clearInterval(nettoyer); } }, 500); }, 300);
      mountDashboard(content, currentUser, cats, ouvrirCategorie, (catId, sens) => {
        // Glisser-déposer : reçoit directement le nouvel ordre complet.
        if (Array.isArray(catId)) { saveHomeOrder(catId).catch(err => { console.error("saveHomeOrder:", err); alert("Ordre des tuiles non enregistré : " + (err?.message || err)); }); return; }
        // Échange la position de cette catégorie avec sa voisine dans
        // l'ordre courant, puis sauvegarde le nouvel ordre complet.
        const ids = cats.map(c => c.id);
        const idx = ids.indexOf(catId);
        const cible = idx + sens;
        if (cible < 0 || cible >= ids.length) return;
        [ids[idx], ids[cible]] = [ids[cible], ids[idx]];
        saveHomeOrder(ids);
      }, currentUser.role === "super_admin" && !currentUser.apercu ? (catId) => basculerModuleConstruction(catId).catch(err => {
        console.error("basculerModuleConstruction:", err);
        alert("Échec de l'enregistrement du statut « en construction » : " + (err?.message || err));
      }) : null);
      return;
    }

    const subs = categorySubtabsFor(category, currentUser);
    if (!subs.some(s => s.id === currentSubtab)) currentSubtab = subs[0]?.id || null;
    const activeSub = subs.find(s => s.id === currentSubtab);

    if (activeSub && activeSub.mount) {
      // Niveau d'accès "cas par cas" (Paramètres > Utilisateurs > Gérer
      // l'accès) pour cette tuile : "none" est déjà filtré par
      // categorySubtabsFor (la tuile n'apparaîtrait pas), donc ici seul
      // "read" (voir sans modifier) nous intéresse — transmis au module
      // via user.lectureSeule plutôt que de changer la signature mount().
      const niveauTuile = (ROLES_ACCES_CAS_PAR_CAS.includes(currentUser.role) && TUILES_GEREES_PAR_UTILISATEUR.includes(category.permId || category.id))
        ? ((currentUser.permissions || {})[category.permId || category.id] || "none")
        : null;
      const userPourModule = (niveauTuile === "read" || currentUser.role === "direction") ? { ...currentUser, lectureSeule: true } : currentUser;
      if (estFermeConstruction(category.id, currentUser)) { content.innerHTML = ecranChantier(category); return; }
      // Même présentation pour toutes les tuiles : bandeau marine commun
      // (les modules qui ont déjà leur propre bandeau en sont exclus).
      const AVEC_BANDEAU_PROPRE = ["sites", "compteurs", "astreinte", "planning-individuel", "mon-planning"];
      let cible = content;
      if (!AVEC_BANDEAU_PROPRE.includes(category.id)) {
        const mots = String(category.label || "").split(" ");
        const accent = mots.pop();
        content.innerHTML = `
          <div class="mod sdw">
            <div class="sdw-hero mod-hero">
              <div><h2>${escapeHtml(mots.join(" "))}${mots.length ? " " : ""}<span>${escapeHtml(accent)}</span></h2>
                <p>${escapeHtml(category.desc || "")}</p></div>
              ${subs.length > 1 && activeSub ? `<div class="mod-onglet">${activeSub.icon || ""} ${escapeHtml(activeSub.label)}</div>` : ""}
            </div>
            <div id="mod-corps"></div>
          </div>`;
        cible = document.getElementById("mod-corps");
      }
      activeSub.mount(cible, userPourModule);
      if (category.id === "ecran-atelier" && cible) { atelierAffiche = cible; cible.dataset.sous = String(currentSubtab); cible.dataset.uid = String(currentUser?.uid || ""); }
      return;
    }

    content.innerHTML = `
      <div class="placeholder-card">
        <b>Bientôt disponible</b><br><br>
        Ce module (${escapeHtml(activeSub?.label || category.label)}) arrive dans une prochaine phase du projet.
      </div>`;
  }

  // Écran « chantier » (Direction sur un module en construction).
  const MESSAGES_CHANTIER = [
    ["Casque obligatoire au-delà de cette ligne !", "Nos meilleurs techniciens (et une quantité raisonnable de café) sont en train de monter ce module. Il ouvrira dès que la peinture sera sèche."],
    ["Chantier interdit au public… même à la direction 😄", "Le module est en cours de construction. Promis, il n'y aura pas de dépassement de budget — le Prévisionnel travaux nous surveille."],
    ["Attention, sol glissant : développement en cours", "Valentin est encore en train de serrer les derniers boulons. Revenez bientôt, la visite de chantier se fera avec les chaussures de sécurité."],
    ["Zone en travaux — accès réservé au chef de chantier", "Ce module n'a pas encore reçu son PV de réception. On vous invitera à couper le ruban !"],
  ];
  function ecranChantier(category) {
    const [titre, texte] = MESSAGES_CHANTIER[Math.floor(Math.random() * MESSAGES_CHANTIER.length)];
    return `
      <div class="chantier">
        <div class="chantier-bande"></div>
        <div class="chantier-scene"><span class="chantier-cone">🚧</span><span class="chantier-engin">🚜</span><span class="chantier-casque">⛑️</span></div>
        <h2>${escapeHtml(titre)}</h2>
        <p>${escapeHtml(texte)}</p>
        <p class="chantier-module">Module : <b>${escapeHtml(category.label)}</b> · 🚧 en construction</p>
        <div class="chantier-bande"></div>
      </div>`;
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  }
