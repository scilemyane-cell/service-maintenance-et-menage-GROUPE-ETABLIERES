// releves-guest.js — page des liens sans compte « Relevé compteur »
// (créés depuis la tuile Relevé compteur > 🔑 Liens d'accès, voir compteurs-liens.js).
//  • invitation.type « compteurs » : un responsable de site saisit les relevés des
//    sites du lien. Il donne son prénom et son nom (gardés sur l'appareil), qui
//    sont enregistrés sur chaque relevé. Pas de photo (l'envoi de photo passe par
//    le compte de stockage de l'appli, réservé aux comptes connectés).
//  • invitation.type « compteurs-lecture » : consultation seule de tous les sites
//    (tableau de bord, rapport énergie, historique par compteur, export CSV).
import { signalerPresence } from "./acces-presence.js";
import { esc } from "./astreinte-logic.js";
import {
  watchCompteursListe, listerSitesAvecCompteurs, listerTousLesReleves, listerHistoriqueCompteur,
  enregistrerReleve, detecterAnomalies, clesIndex, libelleIndex, uniteValeur, estEnRetard, motRetard,
  fenetreReleve, prochaineEcheanceLabel,
} from "./compteurs-data.js";
import { watchAssociations, rangAssociation } from "./associations-data.js";
import { categorieSite } from "./site-map.js";
import { nomPropre } from "./sites-visuel.js";

const ICONE = { eau: "💧", gaz: "🔥", chauffage: "🌡️", geothermie: "🌍", elec: "⚡" };
const LIBELLE = { eau: "Eau", gaz: "Gaz", chauffage: "Chauffage urbain", geothermie: "Géothermie", elec: "Électricité" };
const ORDRE_TYPES = ["eau", "gaz", "chauffage", "geothermie", "elec"];
const dateFr = (ms) => ms ? new Date(ms).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "jamais relevé";
const nomIndex = (c, k) => clesIndex(c).length > 1 ? (libelleIndex(c, k).split(" — ")[0] || k) : "Index";
const trierCompteurs = (l) => [...l].sort((a, b) => ORDRE_TYPES.indexOf(a.type) - ORDRE_TYPES.indexOf(b.type) || String(a.nom || "").localeCompare(String(b.nom || ""), "fr", { numeric: true }));
const valeursTexte = (c, r) => {
  if (!r?.valeurs) return "—";
  return clesIndex(c).map(k => `${clesIndex(c).length > 1 ? nomIndex(c, k) + " " : ""}${r.illisibles?.[k] ? "illisible" : esc(r.valeurs[k] ?? "?")}`).join(" · ") + ` ${uniteValeur(c)}`;
};

export function mountRelevesGuest(app, { invitation, user, apercu }) {
  if (invitation.type === "compteurs-lecture") { signalerPresence({ lien: invitation.id, type: "compteurs-lecture", libelle: invitation.label || "Lecture seule", apercu }); return mountLecture(app, { invitation }); }
  return mountSaisie(app, { invitation, user, apercu });
}

// Bandeau commun : logo, titre, personne, et onglets (consultation) — même allure que l'appli.
// Bascule thème clair / sombre (mémorisé sur l'appareil, même réglage que l'appli).
const themeActuel = () => document.documentElement.dataset.theme === "clair" ? "clair" : "sombre";
function boutonTheme() {
  return `<button class="nav-btn rg-petit" data-rg-theme title="Passer en thème ${themeActuel() === "clair" ? "sombre" : "clair"}">${themeActuel() === "clair" ? "🌙 Sombre" : "☀️ Clair"}</button>`;
}
function brancherTheme(app) {
  app.querySelector("[data-rg-theme]")?.addEventListener("click", (e) => {
    const t = themeActuel() === "clair" ? "sombre" : "clair";
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem("etablieres-theme", t); } catch { /* */ }
    e.currentTarget.outerHTML = boutonTheme(); brancherTheme(app);
  });
}

function entete(app, eyebrow, titre, droite = "", onglets = "") {
  app.innerHTML = `
    <header class="topbar rg-topbar">
      <div class="topbar-title-row">
        <img src="img/logo-etablieres.png" alt="Groupe Établières" class="topbar-logo">
        <div class="topbar-title-text"><span class="topbar-eyebrow">Groupe Établières · ${esc(eyebrow)}</span><h1 style="margin:3px 0 0;font-size:18px;font-weight:700">${titre}</h1></div>
      </div>
      <div class="topbar-user">${droite}${boutonTheme()}</div>
    </header>
    ${onglets}
    <main class="content" id="rg-contenu"></main>`;
  brancherTheme(app);
  return app.querySelector("#rg-contenu");
}

// Tuile de site, identique à la mosaïque de la tuile Relevé compteur.
function tuileSite(site, compteursSite, attr) {
  const nb = compteursSite.length, r = compteursSite.filter(estEnRetard).length;
  const etat = nb === 0 ? "vide" : r > 0 ? "retard" : "ok", cat = categorieSite(site);
  return `<button class="sdw-tuile sdw-cpt sdw-${etat}" ${attr} style="--c:${cat.couleur}">
    <span class="sdw-statut">${nb === 0 ? "–" : r > 0 ? r : "✓"}</span>
    <span class="sdw-tag"><i></i>${esc(cat.cle === "autre" ? (site.association || "Autre") : cat.label)}</span>
    <b class="sdw-nom" title="${esc(site.nom)}">${esc(nomPropre(site.nom))}</b>
    <span class="sdw-bas"><span>🎛️ ${nb} compteur${nb > 1 ? "s" : ""}</span>${nb === 0 ? "" : r > 0 ? `<span class="sdw-etat retard">${r} ${motRetard()}</span>` : `<span class="sdw-etat ok">À jour</span>`}</span>
  </button>`;
}

// Carte d'un compteur (liste d'un site).
function carteCompteur(c, attr, extra = "") {
  const retard = estEnRetard(c);
  return `<button class="rg-cpt ${retard ? "rg-retard" : "rg-ok"}" ${attr}>
    <span class="rg-cpt-ic">${ICONE[c.type] || "🎛️"}</span>
    <span class="rg-cpt-txt">
      <b>${esc(c.nom || LIBELLE[c.type] || "Compteur")}</b>
      <small>${esc(LIBELLE[c.type] || "")}${c.emplacement ? ` · ${esc(c.emplacement)}` : ""}</small>
      <small>Dernier relevé : <b>${dateFr(c.dernierReleve?.at)}</b>${c.dernierReleve ? ` — ${valeursTexte(c, c.dernierReleve)}` : ""}</small>
    </span>
    <span class="rg-badge ${retard ? "retard" : "ok"}">${retard ? motRetard() : "À jour"}</span>${extra}
  </button>`;
}

// ===================== Saisie (responsable de site) =====================
function mountSaisie(app, { invitation, user, apercu }) {
  const CLE = `smm-releveur-${invitation.id}`;
  let ident = null;
  try { ident = JSON.parse(localStorage.getItem(CLE) || "null"); } catch { /* */ }
  if (ident) signalerPresence({ lien: invitation.id, type: "compteurs", prenom: ident.prenom, nom: ident.nom, apercu });
  const sitesLien = (invitation.sites || []).filter(s => s?.id).map(s => ({ id: s.id, nom: s.name || "Site", association: s.association || "" }));
  const idsSites = new Set(sitesLien.map(s => s.id));
  const ui = { siteId: sitesLien.length === 1 ? sitesLien[0].id : null, compteurId: null, saisie: null };
  let compteurs = null;

  function dessiner() {
    const droite = ident ? `<span class="rg-qui">👤 <b>${esc(ident.prenom)} ${esc(ident.nom)}</b></span><button class="nav-btn rg-petit" id="rg-changer-nom">Changer</button>` : "";
    const zone = entete(app, "Relevés de compteurs", `Relevé de <span class="accent">compteurs</span>`, droite);
    app.querySelector("#rg-changer-nom")?.addEventListener("click", () => { ident = null; dessiner(); });
    if (apercu) zone.insertAdjacentHTML("afterbegin", `<p class="rg-apercu">👁️ Aperçu responsable : c'est ce que verra la personne. Rien n'est enregistré.</p>`);
    const corps = document.createElement("div"); zone.appendChild(corps);
    if (!ident && !apercu) return dessinerIdentite(corps);
    if (!compteurs) { corps.innerHTML = `<p class="hint rg-chargement">⏳ Chargement des compteurs…</p>`; return; }
    if (ui.compteurId) return dessinerReleve(corps);
    if (ui.siteId) return dessinerSite(corps);
    dessinerSites(corps);
  }

  function dessinerIdentite(zone) {
    zone.innerHTML = `
      <div class="rg-carte rg-identite">
        <div class="rg-identite-ic">👋</div>
        <h2>Bonjour !</h2>
        <p>Avant de commencer, indique qui fait les relevés. Ton prénom et ton nom figureront sur chaque relevé et resteront enregistrés sur ce téléphone.</p>
        <label>Prénom<input id="rg-prenom" autocomplete="given-name" maxlength="60"></label>
        <label>Nom<input id="rg-nom" autocomplete="family-name" maxlength="60"></label>
        <button class="add-btn rg-grand" id="rg-ok">Continuer →</button>
        <div id="rg-err" class="rg-err"></div>
      </div>`;
    zone.querySelector("#rg-prenom").focus();
    zone.querySelector("#rg-ok").onclick = () => {
      const prenom = zone.querySelector("#rg-prenom").value.trim(), nom = zone.querySelector("#rg-nom").value.trim();
      if (!prenom || !nom) { zone.querySelector("#rg-err").textContent = "Indique ton prénom et ton nom."; return; }
      ident = { prenom, nom };
      try { localStorage.setItem(CLE, JSON.stringify(ident)); } catch { /* le nom restera pour cette visite */ }
      signalerPresence({ lien: invitation.id, type: "compteurs", prenom, nom, apercu });
      dessiner();
    };
  }

  const compteursDe = (siteId) => trierCompteurs((compteurs || []).filter(c => c.dossierId === siteId));

  function hero(titre, sousTitre, liste) {
    const fr = fenetreReleve(), r = liste.filter(estEnRetard).length;
    return `<div class="sdw-hero rg-hero">
      <div><h2>${titre}</h2><p>${sousTitre}</p>
        <p class="cpt-fenetre ${fr.ouverte ? "ouverte" : ""}">📅 ${fr.ouverte ? `<b>Période de relevé en cours : ${fr.libelle}</b>` : `Relevés mensuels entre le 27 et le 3 · prochaine période ${fr.libelleProchaine}`}</p></div>
      <div class="sdw-kpis"><div><b>${liste.length}</b><small>compteurs</small></div><div class="${r ? "sdw-kpi-alerte" : ""}"><b>${r}</b><small>${motRetard()}</small></div></div>
    </div>`;
  }

  function dessinerSites(zone) {
    const tous = (compteurs || []);
    zone.innerHTML = `<div class="stack sdw">${hero("Mes <span>sites</span>", "Choisis un site pour relever ses compteurs.", tous)}
      <div class="sdw-grille-cpt rg-grille">${sitesLien.map(s => tuileSite(s, compteursDe(s.id), `data-rg-site="${esc(s.id)}"`)).join("") || `<p class="hint">Aucun site dans ce lien.</p>`}</div></div>`;
    zone.querySelectorAll("[data-rg-site]").forEach(b => b.onclick = () => { ui.siteId = b.dataset.rgSite; dessiner(); window.scrollTo({ top: 0 }); });
  }

  function dessinerSite(zone) {
    const site = sitesLien.find(s => s.id === ui.siteId), l = compteursDe(ui.siteId);
    zone.innerHTML = `<div class="stack sdw">
      ${sitesLien.length > 1 ? `<button class="nav-btn" id="rg-retour" style="width:fit-content">← Mes sites</button>` : ""}
      ${hero(esc(nomPropre(site?.nom)), "Touche un compteur pour saisir son relevé.", l)}
      <div class="rg-liste">${l.length ? l.map(c => carteCompteur(c, `data-rg-cpt="${esc(c.id)}"`, `<span class="rg-fleche">›</span>`)).join("") : `<p class="hint">Aucun compteur sur ce site pour l'instant.</p>`}</div>
    </div>`;
    zone.querySelector("#rg-retour")?.addEventListener("click", () => { ui.siteId = null; dessiner(); });
    zone.querySelectorAll("[data-rg-cpt]").forEach(b => b.onclick = () => { ui.compteurId = b.dataset.rgCpt; ui.saisie = { valeurs: {}, illisibles: {}, avertissement: null }; dessiner(); window.scrollTo({ top: 0 }); });
  }

  function dessinerReleve(zone) {
    const c = (compteurs || []).find(x => x.id === ui.compteurId);
    if (!c) { ui.compteurId = null; return dessiner(); }
    const cles = clesIndex(c), s = ui.saisie, u = uniteValeur(c);
    const site = sitesLien.find(x => x.id === c.dossierId);
    zone.innerHTML = `
      <div class="rg-releve">
        <button class="nav-btn" id="rg-retour" style="width:fit-content">← ${esc(nomPropre(site?.nom || "Retour"))}</button>
        <div class="rg-carte">
          <div class="rg-releve-tete"><span class="rg-cpt-ic">${ICONE[c.type] || "🎛️"}</span><div><h2>${esc(c.nom || LIBELLE[c.type] || "Compteur")}</h2><small>${esc(LIBELLE[c.type] || "")}${c.emplacement ? ` · ${esc(c.emplacement)}` : ""}</small></div></div>
          <div class="rg-precedent"><small>Relevé précédent · ${dateFr(c.dernierReleve?.at)}</small><b>${c.dernierReleve ? valeursTexte(c, c.dernierReleve) : "aucun"}</b></div>
          ${cles.map(k => `
            <div class="rg-index">
              <label for="rg-i-${esc(k)}">${esc(cles.length > 1 ? `${libelleIndex(c, k) || k} (${k})` : "Index affiché sur le compteur")}</label>
              <div class="rg-index-ligne">
                <input id="rg-i-${esc(k)}" data-rg-k="${esc(k)}" type="text" inputmode="numeric" autocomplete="off" placeholder="${s.illisibles[k] ? "illisible" : "0"}" value="${esc(s.valeurs[k] ?? "")}" ${s.illisibles[k] ? "disabled" : ""}><span class="rg-unite">${u}</span>
              </div>
              <label class="rg-ill"><input type="checkbox" data-rg-ill="${esc(k)}" ${s.illisibles[k] ? "checked" : ""}> Illisible (buée, écran éteint…)</label>
            </div>`).join("")}
          <p class="rg-aide">Chiffres entiers uniquement : recopie les chiffres affichés <b>avant la virgule</b>.</p>
          ${s.avertissement ? `<div class="rg-alerte">⚠️ ${s.avertissement.map(esc).join("<br>⚠️ ")}<br><b>Vérifie le chiffre sur le compteur.</b> S'il est juste, confirme : le service maintenance vérifiera.</div>` : ""}
          <button class="add-btn rg-grand" id="rg-enregistrer" ${apercu ? "disabled" : ""}>${s.avertissement ? "✓ Le chiffre est juste, enregistrer" : "✓ Enregistrer le relevé"}</button>
          <div id="rg-statut" class="rg-statut"></div>
        </div>
      </div>`;
    zone.querySelector("#rg-retour").onclick = () => { ui.compteurId = null; dessiner(); };
    zone.querySelectorAll("[data-rg-k]").forEach(inp => inp.oninput = () => { s.valeurs[inp.dataset.rgK] = inp.value; s.avertissement = null; });
    zone.querySelectorAll("[data-rg-ill]").forEach(cb => cb.onchange = () => { const k = cb.dataset.rgIll; if (cb.checked) { s.illisibles[k] = true; delete s.valeurs[k]; } else delete s.illisibles[k]; s.avertissement = null; dessiner(); });
    zone.querySelector("#rg-enregistrer").onclick = () => enregistrer(c, zone);
  }

  async function enregistrer(c, zone) {
    const s = ui.saisie, cles = clesIndex(c), statut = zone.querySelector("#rg-statut"), btn = zone.querySelector("#rg-enregistrer");
    const erreur = (m) => { statut.innerHTML = `<span class="rg-err">❌ ${esc(m)}</span>`; };
    const valeurs = {}, illisibles = {};
    for (const k of cles) {
      if (s.illisibles[k]) { illisibles[k] = true; continue; }
      const brut = String(s.valeurs[k] ?? "").replace(/\s/g, "");
      if (!brut) return erreur(`Saisis la valeur${cles.length > 1 ? ` de l'index ${nomIndex(c, k)}` : ""} (ou coche « Illisible »).`);
      if (/[.,]/.test(brut)) return erreur("Pas de virgule : recopie uniquement les chiffres entiers (avant la virgule).");
      if (!/^\d+$/.test(brut)) return erreur("Uniquement des chiffres.");
      valeurs[k] = String(parseInt(brut, 10));
    }
    if (!Object.keys(valeurs).length) return erreur("Aucune valeur lisible : au moins un index doit être relevé.");
    btn.disabled = true;
    let anomalie = [];
    if (!s.avertissement) {
      statut.textContent = "⏳ Vérification…";
      let historique = [];
      try { historique = (await listerHistoriqueCompteur(c.id)).filter(r => r.decision?.statut !== "refuse"); } catch { /* vérification avec le dernier relevé seulement */ }
      const msgs = detecterAnomalies(c, valeurs, historique);
      if (msgs.length) { s.valeurs = { ...valeurs }; s.avertissement = msgs; return dessiner(); }
    } else anomalie = s.avertissement;
    statut.textContent = "⏳ Enregistrement…";
    const lent = setTimeout(() => { statut.innerHTML = `<span style="color:var(--gold)">📡 Réseau faible : le relevé est gardé sur le téléphone et partira dès le retour de la connexion. Laisse la page ouverte.</span>`; }, 8000);
    try {
      await enregistrerReleve(c, valeurs, {}, { uid: user.uid, nom: `${ident.prenom} ${ident.nom} (responsable de site)` }, null, illisibles, anomalie);
      clearTimeout(lent);
      window.toast?.("✓ Relevé enregistré");
      ui.compteurId = null; ui.saisie = null;
      dessiner();
    } catch (e) {
      clearTimeout(lent);
      btn.disabled = false;
      erreur(`Enregistrement impossible : ${e.message || e}`);
    }
  }

  dessiner();
  // Nom et association à jour depuis les dossiers de site (couleur et étiquette des tuiles).
  listerSitesAvecCompteurs().then((d) => {
    const parId = new Map(d.map(x => [x.id, x]));
    sitesLien.forEach(s => { const x = parId.get(s.id); if (x) { s.nom = x.nom || s.nom; s.association = x.association || ""; s.groupe = x.groupe || ""; } });
    if (!ui.compteurId && (ident || apercu) && compteurs) dessiner();
  }).catch(() => {});
  watchCompteursListe((l) => {
    compteurs = (l || []).filter(c => idsSites.has(c.dossierId));
    if (!ui.compteurId && (ident || apercu)) dessiner(); // ni pendant la saisie du nom ou d'un relevé
  });
}

// ===================== Consultation seule (contrôle de gestion) =====================
const ONGLETS = [["rapide", "⚡", "Vue rapide"], ["tableau", "📊", "Tableau de bord"], ["plans", "🗺️", "Plans des réseaux"], ["rapport", "📑", "Rapport énergie"], ["historique", "📋", "Historique des relevés"]];

function mountLecture(app, { invitation }) {
  document.body.classList.add("rg-lecture");
  const st = { onglet: "rapide", sites: [], compteurs: [], releves: [], associations: [], siteId: "", ouverts: new Set(), charge: false,
    vr: { energie: "", mode: "conso", nb: 12, asso: "", q: "" } };

  function cadre() {
    const zone = entete(app, "Relevés de compteurs · consultation", `Pilotage <span class="accent">énergie &amp; fluides</span>`,
      `<span class="rg-qui">👁️ Consultation · <b>${esc(invitation.label || "")}</b></span>`,
      `<nav class="tabs rg-onglets">${ONGLETS.map(([id, ic, lib]) => `<button class="tab-btn ${st.onglet === id ? "active" : ""}" data-rg-onglet="${id}"><span class="tab-ico">${ic}</span><span class="tab-lib">${lib}</span></button>`).join("")}</nav>`);
    app.querySelectorAll("[data-rg-onglet]").forEach(b => b.onclick = () => { st.onglet = b.dataset.rgOnglet; st.siteId = ""; dessiner(); window.scrollTo({ top: 0 }); });
    return zone;
  }

  async function charger() {
    cadre().innerHTML = `<p class="hint rg-chargement">⏳ Chargement des relevés…</p>`;
    try {
      const [sites, compteurs, releves] = await Promise.all([
        listerSitesAvecCompteurs(),
        new Promise((ok) => { let fini = false; const u = watchCompteursListe((l) => { if (fini) return; fini = true; ok(l || []); setTimeout(() => u?.(), 0); }); }),
        listerTousLesReleves(),
      ]);
      st.sites = sites; st.compteurs = compteurs; st.releves = releves.filter(r => r.decision?.statut !== "refuse");
      watchAssociations((a) => { st.associations = a || []; });
      st.charge = true;
      dessiner();
    } catch (e) { cadre().innerHTML = `<p class="rg-err" style="padding:16px">❌ Chargement impossible : ${esc(e.message || e)}</p>`; }
  }

  function dessiner() {
    const zone = cadre();
    if (!st.charge) return;
    if (st.onglet === "rapide") return ouvrirVueRapide(zone);
    if (st.onglet === "plans") return ouvrirPlans(zone);
    if (st.onglet === "rapport") return ouvrirRapport(zone);
    if (st.onglet === "historique") return st.siteId ? dessinerSiteHisto(zone) : dessinerHistorique(zone);
    return ouvrirTableau(zone);
  }

  async function ouvrirVueRapide(zone) {
    const { renderVueRapide } = await import("./compteurs-vue-rapide.js");
    if (st.onglet !== "rapide" || !document.contains(zone)) return;
    renderVueRapide(zone, { compteurs: st.compteurs, sites: st.sites, releves: st.releves, etat: st.vr });
  }

  async function ouvrirPlans(zone) {
    const { renderPlanReseaux } = await import("./compteurs-plan.js");
    if (st.onglet !== "plans" || !document.contains(zone)) return;
    st.pl = st.pl || { compteurs: st.compteurs, sites: st.sites, releves: st.releves };
    renderPlanReseaux(zone, st.pl);
  }

  async function ouvrirTableau(zone) {
    const { renderPilotage } = await import("./compteurs-dashboard.js");
    if (st.onglet !== "tableau" || !document.contains(zone)) return;
    renderPilotage(zone, {
      compteurs: st.compteurs, sites: st.sites, associations: st.associations, releves: st.releves,
      onRetour: () => {}, onRelever: () => {},
      onOuvrirSite: (id) => { st.onglet = "historique"; st.siteId = id; dessiner(); window.scrollTo({ top: 0 }); },
    });
  }

  async function ouvrirRapport(zone) {
    const { renderRapportEnergie } = await import("./compteurs-rapport.js");
    if (st.onglet !== "rapport" || !document.contains(zone)) return;
    renderRapportEnergie(zone, { compteurs: st.compteurs, sites: st.sites, releves: st.releves, peutModifier: false, utilisateur: invitation.label || "", onRetour: () => {} });
  }

  const compteursDe = (id) => trierCompteurs(st.compteurs.filter(c => c.dossierId === id));

  function dessinerHistorique(zone) {
    const parAsso = new Map();
    st.sites.forEach(s => { const a = s.association || "Autres sites"; (parAsso.get(a) || parAsso.set(a, []).get(a)).push(s); });
    const assos = [...parAsso.keys()].sort((a, b) => rangAssociation(a) - rangAssociation(b) || a.localeCompare(b, "fr"));
    const dernier = st.releves.reduce((m, r) => Math.max(m, r.createdAt || 0), 0);
    const retard = st.compteurs.filter(estEnRetard).length;
    zone.innerHTML = `<div class="stack sdw">
      <div class="sdw-hero rg-hero">
        <div><h2>Historique des <span>relevés</span></h2><p>Choisis un site pour voir chaque compteur et tous ses relevés, avec la consommation entre deux relevés.</p></div>
        <div class="sdw-kpis">
          <div><b>${st.sites.length}</b><small>sites</small></div>
          <div><b>${st.compteurs.length}</b><small>compteurs</small></div>
          <div><b>${st.releves.length}</b><small>relevés</small></div>
          <div class="${retard ? "sdw-kpi-alerte" : ""}"><b>${retard}</b><small>${motRetard()}</small></div>
          <div class="sdw-actions"><button class="add-btn" id="rg-csv" title="Tous les relevés de tous les sites, un index par ligne">⤓ Export Excel</button></div>
        </div>
      </div>
      <p class="hint" style="margin:0">Dernier relevé enregistré : <b>${dateFr(dernier)}</b>.</p>
      ${assos.map(a => `<h3 class="sdw-assoc" style="--c:${categorieSite(parAsso.get(a)[0]).couleur}">${esc(a)} <em>${parAsso.get(a).length} site(s)</em></h3>
        <div class="sdw-grille-cpt">${parAsso.get(a).sort((x, y) => String(x.nom).localeCompare(String(y.nom), "fr", { numeric: true })).map(s => tuileSite(s, compteursDe(s.id), `data-rg-site="${esc(s.id)}"`)).join("")}</div>`).join("")}
    </div>`;
    zone.querySelector("#rg-csv").onclick = exporterCsv;
    zone.querySelectorAll("[data-rg-site]").forEach(b => b.onclick = () => { st.siteId = b.dataset.rgSite; st.ouverts = new Set(); dessiner(); window.scrollTo({ top: 0 }); });
  }

  function tableauReleves(c) {
    const rel = st.releves.filter(r => r.compteurId === c.id).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!rel.length) return `<p class="hint" style="margin:8px 0 0">Aucun relevé pour ce compteur.</p>`;
    const cles = clesIndex(c), u = uniteValeur(c);
    const conso = (r, prec) => {
      if (!prec) return null;
      let t = 0, ok = false;
      cles.forEach(k => { const a = parseFloat(prec.valeurs?.[k]), b = parseFloat(r.valeurs?.[k]); if (!r.illisibles?.[k] && !prec.illisibles?.[k] && Number.isFinite(a) && Number.isFinite(b)) { t += b - a; ok = true; } });
      return ok ? Math.round(t) : null;
    };
    const nf = (n) => Number(n).toLocaleString("fr-FR");
    return `<div class="rg-table-zone"><table class="rg-table">
      <thead><tr><th>Date</th>${cles.map(k => `<th class="num">${esc(nomIndex(c, k))}</th>`).join("")}<th class="num">Consommation</th><th>Relevé par</th></tr></thead>
      <tbody>${rel.map((r, i) => { const v = conso(r, rel[i + 1]); return `<tr>
        <td>${dateFr(r.createdAt)}${r.saisiHorsDate ? ` <span class="rg-puce" title="Saisi après coup">antidaté</span>` : ""}</td>
        ${cles.map(k => `<td class="num">${r.illisibles?.[k] ? `<span class="rg-puce">illisible</span>` : esc(r.valeurs?.[k] != null ? nf(r.valeurs[k]) : "—")}</td>`).join("")}
        <td class="num">${v === null ? `<span class="rg-muet">—</span>` : `<b>${nf(v)}</b> <small>${u}</small>`}</td>
        <td>${esc(String(r.releveParNom || "").replace(/\s*\([^)]*@[^)]*\)/g, "").replace(/\S+@\S+/g, "").trim())}${r.anomalie ? ` <span class="rg-puce alerte" title="Validé malgré un avertissement">à vérifier</span>` : ""}</td>
      </tr>`; }).join("")}</tbody></table></div>`;
  }

  function dessinerSiteHisto(zone) {
    const site = st.sites.find(s => s.id === st.siteId);
    if (!site) { st.siteId = ""; return dessiner(); }
    const l = compteursDe(site.id), nbRel = st.releves.filter(r => l.some(c => c.id === r.compteurId)).length;
    zone.innerHTML = `<div class="stack sdw">
      <button class="nav-btn" id="rg-retour" style="width:fit-content">← Tous les sites</button>
      <div class="sdw-hero rg-hero"><div><h2>${esc(nomPropre(site.nom))}</h2><p>${esc(site.association || "")} · touche un compteur pour afficher ses relevés.</p></div>
        <div class="sdw-kpis"><div><b>${l.length}</b><small>compteurs</small></div><div><b>${nbRel}</b><small>relevés</small></div></div></div>
      <div class="rg-liste">${l.map(c => `<div class="rg-bloc ${st.ouverts.has(c.id) ? "ouvert" : ""}">${carteCompteur(c, `data-rg-ouvrir="${esc(c.id)}"`, `<span class="rg-fleche">${st.ouverts.has(c.id) ? "▾" : "›"}</span>`)}${st.ouverts.has(c.id) ? tableauReleves(c) : ""}</div>`).join("") || `<p class="hint">Aucun compteur sur ce site.</p>`}</div>
    </div>`;
    zone.querySelector("#rg-retour").onclick = () => { st.siteId = ""; dessiner(); };
    zone.querySelectorAll("[data-rg-ouvrir]").forEach(b => b.onclick = () => { const id = b.dataset.rgOuvrir; st.ouverts.has(id) ? st.ouverts.delete(id) : st.ouverts.add(id); const y = window.scrollY; dessiner(); window.scrollTo({ top: y }); });
  }

  async function exporterCsv(e) {
    const b = e?.currentTarget, lib = b?.textContent; if (b) { b.disabled = true; b.textContent = "⏳ Préparation…"; }
    const siteDe = new Map(st.sites.map(s => [s.id, s]));
    const cptDe = new Map(st.compteurs.map(c => [c.id, c]));
    const lignes = [];
    [...st.releves].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).forEach(r => {
      const c = cptDe.get(r.compteurId); if (!c) return;
      const s = siteDe.get(c.dossierId);
      clesIndex(c).forEach(k => lignes.push([
        s?.association || "", s?.nom || c.dossierNom || "", c.nom || "", LIBELLE[c.type] || c.type || "",
        r.createdAt ? new Date(r.createdAt) : null, clesIndex(c).length > 1 ? nomIndex(c, k) : "", r.illisibles?.[k] ? "illisible" : (r.valeurs?.[k] ?? null),
        uniteValeur(c), String(r.releveParNom || "").replace(/\s*\([^)]*@[^)]*\)/g, "").replace(/\S+@\S+/g, "").trim(), r.anomalie ? "oui" : "",
      ]));
    });
    try {
      const { exporterTableauExcel } = await import("./export-excel.js");
      const d = new Date();
      await exporterTableauExcel({
        nomFichier: `releves-compteurs-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
        feuille: "Relevés", titre: "Relevés de compteurs — tous les sites",
        colonnes: [{ nom: "Structure", largeur: 14 }, { nom: "Site", largeur: 34 }, { nom: "Compteur", largeur: 32 }, { nom: "Énergie", largeur: 14 },
          { nom: "Date", type: "date", largeur: 12 }, { nom: "Index", largeur: 12 }, { nom: "Valeur", type: "nombre", largeur: 14 }, { nom: "Unité", largeur: 8 },
          { nom: "Relevé par", largeur: 30 }, { nom: "À vérifier", largeur: 11 }],
        lignes,
      });
    } catch (err) { alert("Export Excel impossible : " + (err.message || err)); }
    finally { if (b) { b.disabled = false; b.textContent = lib; } }
  }

  charger();
}
