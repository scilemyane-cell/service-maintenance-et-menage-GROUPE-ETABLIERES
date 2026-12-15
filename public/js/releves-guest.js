// releves-guest.js — page des liens sans compte « Relevé compteur »
// (créés depuis la tuile Relevé compteur > 🔑 Liens d'accès, voir compteurs-liens.js).
//  • invitation.type « compteurs » : un responsable de site saisit les relevés des
//    sites du lien. Il donne son prénom et son nom (gardés sur l'appareil), qui
//    sont enregistrés sur chaque relevé. Pas de photo (l'envoi de photo passe par
//    le compte de stockage de l'appli, réservé aux comptes connectés).
//  • invitation.type « compteurs-lecture » : consultation seule de tous les sites
//    (tableau de bord, rapport énergie, historique par compteur, export CSV).
import { esc } from "./astreinte-logic.js";
import {
  watchCompteursListe, listerSitesAvecCompteurs, listerTousLesReleves, listerHistoriqueCompteur,
  enregistrerReleve, detecterAnomalies, clesIndex, libelleIndex, uniteValeur, estEnRetard, motRetard,
  fenetreReleve, prochaineEcheanceLabel, consommationMensuelle, moisDuReleve, moisReleveCourant,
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
  if (invitation.type === "compteurs-lecture") return mountLecture(app, { invitation });
  return mountSaisie(app, { invitation, user, apercu });
}

// Bandeau commun : logo, titre, personne, et onglets (consultation) — même allure que l'appli.
function entete(app, eyebrow, titre, droite = "", onglets = "") {
  app.innerHTML = `
    <header class="topbar rg-topbar">
      <div class="topbar-title-row">
        <img src="img/logo-etablieres.png" alt="Groupe Établières" class="topbar-logo">
        <div class="topbar-title-text"><span class="topbar-eyebrow">Groupe Établières · ${esc(eyebrow)}</span><h1 style="margin:3px 0 0;font-size:18px;font-weight:700">${titre}</h1></div>
      </div>
      <div class="topbar-user">${droite}</div>
    </header>
    ${onglets}
    <main class="content" id="rg-contenu"></main>`;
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
const ONGLETS = [["rapide", "⚡", "Vue rapide"], ["tableau", "📊", "Tableau de bord"], ["rapport", "📑", "Rapport énergie"], ["historique", "📋", "Historique des relevés"]];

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
    if (st.onglet === "rapide") return dessinerVueRapide(zone);
    if (st.onglet === "rapport") return ouvrirRapport(zone);
    if (st.onglet === "historique") return st.siteId ? dessinerSiteHisto(zone) : dessinerHistorique(zone);
    return ouvrirTableau(zone);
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

  // ---------- ⚡ Vue rapide : tous les compteurs × les derniers mois, sur un seul tableau ----------
  // Consommation de chaque mois (ou index relevé), comparaison avec la même période l'an dernier,
  // filtres en un clic, export de la vue telle qu'affichée. Nombres entiers uniquement.
  function calculVueRapide() {
    const f = st.vr, N = f.nb;
    const fin = moisReleveCourant();
    const mois = Array.from({ length: N }, (_, i) => new Date(fin.getFullYear(), fin.getMonth() - (N - 1 - i), 1));
    const parCpt = new Map();
    st.releves.forEach(r => { (parCpt.get(r.compteurId) || parCpt.set(r.compteurId, []).get(r.compteurId)).push(r); });
    const siteDe = new Map(st.sites.map(x => [x.id, x]));
    const q = f.q.trim().toLowerCase();
    const lignes = trierCompteurs(st.compteurs).filter(c => {
      const s = siteDe.get(c.dossierId); if (!s) return false;
      if (f.energie && c.type !== f.energie) return false;
      if (f.asso && (s.association || "Autres sites") !== f.asso) return false;
      if (q && !`${s.nom} ${c.nom} ${c.emplacement || ""}`.toLowerCase().includes(q)) return false;
      return true;
    }).map(c => {
      const rel = parCpt.get(c.id) || [], cles = clesIndex(c);
      let cellules, total = null, totalN1 = null;
      if (f.mode === "conso") {
        const series = cles.map(k => consommationMensuelle(rel, k, N * 2)); // N mois + les mêmes mois l'an dernier (si N = 12)
        const somme = (i) => { let t = 0, ok = false; series.forEach(sr => { const v = sr[i]?.valeur; if (v !== null && v !== undefined) { t += v; ok = true; } }); return ok ? Math.round(t) : null; };
        cellules = mois.map((_, i) => ({ v: somme(N + i) }));
        const vals = cellules.map(x => x.v).filter(v => v !== null);
        total = vals.length ? vals.reduce((a, b) => a + b, 0) : null;
        if (N === 12) { // même période l'an dernier, sur les mois disponibles des deux côtés
          let a = 0, b = 0, ok = false;
          mois.forEach((_, i) => { const n = somme(N + i), p = somme(i); if (n !== null && p !== null) { a += n; b += p; ok = true; } });
          totalN1 = ok && b > 0 ? { pct: Math.round((a - b) / b * 100) } : null;
        }
      } else {
        cellules = mois.map(m => {
          const k = m.getFullYear() * 12 + m.getMonth();
          const r = rel.filter(x => x.createdAt && (() => { const d = moisDuReleve(x.createdAt); return d.getFullYear() * 12 + d.getMonth() === k; })()).sort((a, b) => b.createdAt - a.createdAt)[0];
          if (!r) return { v: null };
          const parts = cles.map(cl => r.illisibles?.[cl] ? "illisible" : (r.valeurs?.[cl] != null ? Number(r.valeurs[cl]).toLocaleString("fr-FR") : "—"));
          return { texte: parts.join(cles.length > 1 ? " / " : ""), titre: `Relevé du ${dateFr(r.createdAt)} par ${String(r.releveParNom || "").replace(/\S+@\S+/g, "").trim()}` };
        });
      }
      return { c, s: siteDe.get(c.dossierId), cellules, total, totalN1 };
    });
    return { mois, lignes };
  }

  function dessinerVueRapide(zone) {
    const f = st.vr, { mois, lignes } = calculVueRapide();
    const nf = (n) => Number(n).toLocaleString("fr-FR");
    const types = ORDRE_TYPES.filter(t => st.compteurs.some(c => c.type === t));
    const assos = [...new Set(st.sites.map(s => s.association || "Autres sites"))].sort((a, b) => rangAssociation(a) - rangAssociation(b) || a.localeCompare(b, "fr"));
    const libMois = (m) => m.toLocaleDateString("fr-FR", { month: "short" }).replace(".", "") + (m.getMonth() === 0 || m === mois[0] ? ` ${String(m.getFullYear()).slice(2)}` : "");
    const unite = f.energie ? uniteValeur({ type: f.energie }) : "";
    // Totaux par mois : seulement quand une seule énergie est choisie (on n'additionne pas des m³ et des kWh).
    const totauxMois = f.mode === "conso" && f.energie ? mois.map((_, i) => { let t = 0, ok = false; lignes.forEach(l => { const v = l.cellules[i].v; if (v !== null) { t += v; ok = true; } }); return ok ? t : null; }) : null;
    const puce = (attr, val, actif, lib) => `<button class="rg-chip ${actif ? "on" : ""}" ${attr}="${esc(val)}">${lib}</button>`;
    let siteCourant = null;
    const corps = lignes.map(l => {
      const max = Math.max(1, ...l.cellules.map(x => x.v || 0));
      const entete = l.s.id !== siteCourant ? (siteCourant = l.s.id, `<tr class="rg-vr-site"><td colspan="${mois.length + 3}"><span style="--c:${categorieSite(l.s).couleur}"></span>${esc(nomPropre(l.s.nom))}<small>${esc(l.s.association || "")}</small></td></tr>`) : "";
      return entete + `<tr>
        <th class="rg-vr-nom"><span>${ICONE[l.c.type] || ""}</span><div><b>${esc(l.c.nom || LIBELLE[l.c.type] || "Compteur")}</b><small>${esc(LIBELLE[l.c.type] || "")} · ${uniteValeur(l.c)}</small></div></th>
        ${l.cellules.map(x => f.mode === "conso"
          ? `<td class="num rg-vr-cell" style="--i:${x.v === null ? 0 : (0.12 + 0.6 * x.v / max).toFixed(2)}">${x.v === null ? `<span class="rg-muet">·</span>` : nf(x.v)}</td>`
          : `<td class="num" title="${esc(x.titre || "Pas de relevé ce mois-ci")}">${x.texte ? esc(x.texte) : `<span class="rg-muet">·</span>`}</td>`).join("")}
        <td class="num rg-vr-total">${f.mode === "conso" ? (l.total === null ? "—" : `<b>${nf(l.total)}</b>`) : ""}</td>
        <td class="num">${f.mode === "conso" && l.totalN1 ? `<span class="rg-var ${l.totalN1.pct > 0 ? "hausse" : "baisse"}">${l.totalN1.pct > 0 ? "▲" : "▼"} ${Math.abs(l.totalN1.pct)} %</span>` : `<span class="rg-muet">—</span>`}</td>
      </tr>`;
    }).join("");
    zone.innerHTML = `<div class="stack sdw rg-vr">
      <div class="sdw-hero rg-hero">
        <div><h2>Vue <span>rapide</span></h2><p>Tous les compteurs, mois par mois, sur un seul tableau. ${f.mode === "conso" ? "Plus la case est foncée, plus la consommation du mois est forte pour ce compteur." : "Index relevé chaque mois (survole une case pour voir la date et l'auteur du relevé)."}</p></div>
        <div class="sdw-kpis"><div><b>${lignes.length}</b><small>compteurs affichés</small></div><div class="sdw-actions"><button class="add-btn" id="rg-vr-csv">⤓ Export Excel de cette vue</button></div></div>
      </div>
      <div class="rg-filtres">
        <div class="rg-groupe">${puce("data-vr-mode", "conso", f.mode === "conso", "📈 Consommation")}${puce("data-vr-mode", "index", f.mode === "index", "🔢 Index relevés")}</div>
        <div class="rg-groupe">${puce("data-vr-nb", "6", f.nb === 6, "6 mois")}${puce("data-vr-nb", "12", f.nb === 12, "12 mois")}</div>
        <div class="rg-groupe">${puce("data-vr-en", "", !f.energie, "Toutes énergies")}${types.map(t => puce("data-vr-en", t, f.energie === t, `${ICONE[t]} ${LIBELLE[t]}`)).join("")}</div>
        <div class="rg-groupe"><select id="rg-vr-asso"><option value="">Toutes les structures</option>${assos.map(a => `<option ${f.asso === a ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>
          <input id="rg-vr-q" type="search" placeholder="🔍 Site ou compteur…" value="${esc(f.q)}"></div>
      </div>
      ${f.mode === "conso" && f.nb !== 12 ? `<p class="hint" style="margin:0">La comparaison avec l'année précédente s'affiche en vue 12 mois.</p>` : ""}
      <div class="rg-vr-zone">${lignes.length ? `<table class="rg-table rg-vr-table">
        <thead><tr><th class="rg-vr-nom">Compteur</th>${mois.map(m => `<th class="num">${libMois(m)}</th>`).join("")}<th class="num">${f.mode === "conso" ? `Total${unite ? ` (${unite})` : ""}` : ""}</th><th class="num">${f.mode === "conso" && f.nb === 12 ? "vs N-1" : ""}</th></tr></thead>
        <tbody>${corps}</tbody>
        ${totauxMois ? `<tfoot><tr><th class="rg-vr-nom">Total ${esc(LIBELLE[f.energie])} (${unite})</th>${totauxMois.map(v => `<td class="num"><b>${v === null ? "—" : nf(v)}</b></td>`).join("")}<td class="num rg-vr-total"><b>${nf(totauxMois.reduce((a, b) => a + (b || 0), 0))}</b></td><td></td></tr></tfoot>` : ""}
      </table>` : `<p class="hint" style="padding:16px">Aucun compteur ne correspond aux filtres.</p>`}</div>
      ${f.mode === "conso" && !f.energie ? `<p class="hint" style="margin:0">Choisis une énergie pour afficher les totaux par mois (on n'additionne pas des m³ et des kWh).</p>` : ""}
    </div>`;
    const re = () => { const y = window.scrollY; dessiner(); window.scrollTo({ top: y }); };
    zone.querySelectorAll("[data-vr-mode]").forEach(b => b.onclick = () => { f.mode = b.dataset.vrMode; re(); });
    zone.querySelectorAll("[data-vr-nb]").forEach(b => b.onclick = () => { f.nb = Number(b.dataset.vrNb); re(); });
    zone.querySelectorAll("[data-vr-en]").forEach(b => b.onclick = () => { f.energie = b.dataset.vrEn; re(); });
    zone.querySelector("#rg-vr-asso").onchange = (e) => { f.asso = e.target.value; re(); };
    const champ = zone.querySelector("#rg-vr-q");
    champ.oninput = () => { f.q = champ.value; const pos = champ.selectionStart; re(); const n = document.getElementById("rg-vr-q"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } };
    zone.querySelector("#rg-vr-csv").onclick = () => {
      const { mois: ms, lignes: ls } = calculVueRapide();
      const cell = (v) => { const t = String(v ?? ""); return /[";\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
      const tete = ["Structure", "Site", "Compteur", "Énergie", "Unité", ...ms.map(m => m.toLocaleDateString("fr-FR", { month: "long", year: "numeric" })), ...(f.mode === "conso" ? ["Total", ...(f.nb === 12 ? ["Évolution vs N-1 (%)"] : [])] : [])];
      const rows = [tete, ...ls.map(l => [l.s.association || "", l.s.nom || "", l.c.nom || "", LIBELLE[l.c.type] || "", uniteValeur(l.c),
        ...l.cellules.map(x => f.mode === "conso" ? (x.v ?? "") : (x.texte || "")),
        ...(f.mode === "conso" ? [l.total ?? "", ...(f.nb === 12 ? [l.totalN1 ? l.totalN1.pct : ""] : [])] : [])])];
      const csv = "﻿" + rows.map(r => r.map(cell).join(";")).join("\r\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      a.download = `compteurs-${f.mode === "conso" ? "consommations" : "index"}-${f.nb}-mois.csv`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    };
  }

  function exporterCsv() {
    const siteDe = new Map(st.sites.map(s => [s.id, s]));
    const cptDe = new Map(st.compteurs.map(c => [c.id, c]));
    const cell = (v) => { const t = String(v ?? ""); return /[";\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const lignes = [["Association", "Site", "Compteur", "Énergie", "Date", "Index", "Valeur", "Unité", "Relevé par", "À vérifier"]];
    [...st.releves].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).forEach(r => {
      const c = cptDe.get(r.compteurId); if (!c) return;
      const s = siteDe.get(c.dossierId);
      clesIndex(c).forEach(k => lignes.push([
        s?.association || "", s?.nom || c.dossierNom || "", c.nom || "", LIBELLE[c.type] || c.type || "",
        dateFr(r.createdAt), clesIndex(c).length > 1 ? nomIndex(c, k) : "", r.illisibles?.[k] ? "illisible" : (r.valeurs?.[k] ?? ""),
        uniteValeur(c), r.releveParNom || "", r.anomalie ? "oui" : "",
      ]));
    });
    const csv = "﻿" + lignes.map(l => l.map(cell).join(";")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const d = new Date();
    a.download = `releves-compteurs-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  charger();
}
