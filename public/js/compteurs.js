import { estEauChaude } from "./compteurs-schema.js";
import { choixDateHTML, activerChoixDate, isoLocal } from "./choix-date.js";
import { differerSiSaisieDate } from "./saisie-dates.js";
import { nomPropre, villeDe, dessinPourSite } from "./sites-visuel.js";
import { categorieSite } from "./site-map.js";
// compteurs.js
// Nouvel onglet indépendant "🎛️ Relevé compteur" : relevés eau/gaz/
// électricité par site, avec photo obligatoire à chaque relevé et QR
// code par compteur (ouvre directement le formulaire de relevé depuis
// l'appareil photo du téléphone, hors appli). Historique complet
// conservé (voir compteurs-data.js).
//
// Structure de l'écran, très proche du "Sites" du Stock déporté
// (stock-sites.js) : une carte repliable par résidence, avec badge
// d'alerte ("X en retard"), et à l'intérieur la liste des compteurs
// groupés par type (💧 Eau, 🔥 Gaz, ⚡ Électricité). Un mode rapide fait
// défiler tous les compteurs d'un site à la suite — utile sur les
// résidences qui en comptent plus de 80.

import { esc } from "./astreinte-logic.js";
import {
  listerSitesAvecCompteurs, listerTousLesCompteurs, creerCompteur, modifierCompteur,
  envoyerCompteurCorbeille, getCompteurUnique, enregistrerReleve, listerHistoriqueCompteur,
  qrPayloadForCompteur, nouveauCompteur, INDEX_ELEC, INDEX_LABELS, clesIndex,
  estEnRetard, fenetreReleve, motRetard, prochaineEcheanceLabel, MOIS_LABELS, calculerEcarts, detecterAnomalies,
  trouverSectionPourType, consommationMensuelle, uniteValeur, supprimerReleve, modifierReleve,
  creerSectionDossierPourCompteur, libelleIndex, anomaliesReleve, consoMoisDuReleve, reparerDernierReleve,
  listerTousLesReleves, consommationMensuelleAgregee, consommationRecente, deciderReleve,
} from "./compteurs-data.js";
import { getAccessToken, uploadToDrive, getImageDisplayUrl, DOSSIERS_ROOT_FOLDER, getFolderWebUrl } from "./sharepoint-storage.js";
import { getDossierUnique, activerCompteursSurTousLesDossiers } from "./site-dossier-data.js";
import { watchAssociations, trierGroupes } from "./associations-data.js";
import { renderQrWithLogo, printQrCard } from "./qr-logo.js";
import { renderPilotage } from "./compteurs-dashboard.js";
import {
  enqueuePendingReleve, estErreurReseau, demarrerSyncAuto, countPendingReleves, onQueueChange,
} from "./offline-queue.js";

const TYPE_ICONE = { eau: "💧", gaz: "🔥", chauffage: "🌡️", geothermie: "🌍", elec: "⚡" };
const TYPE_LABEL = { eau: "Eau", gaz: "Gaz", chauffage: "Chauffage urbain", geothermie: "Géothermie", elec: "Électricité" };
const iconeCompteur = (c) => estEauChaude(c) ? "♨️" : (TYPE_ICONE[c?.type] || "");
const TYPES_COMPTEUR = ["eau", "gaz", "chauffage", "geothermie", "elec"]; // ordre d'affichage partout (liste, groupement par type, formulaires)
const ROLES_SUPERVISION = ["super_admin", "admin", "n1"]; // seuls eux peuvent antidater un relevé

function peutAntidater(user) {
  return ROLES_SUPERVISION.includes(user?.role);
}

// Convertit une date "YYYY-MM-DD" (valeur d'un <input type="date">) en
// timestamp ms, à midi ce jour-là (évite tout souci de fuseau horaire
// autour de minuit) — ou null si vide/invalide.
function dateInputVersTimestamp(valeur) {
  if (!valeur) return null;
  const [y, m, d] = valeur.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 12, 0, 0).getTime();
}

function isEditorUser(user) { return user && (user.role === "super_admin" || user.role === "admin" || user.role === "n1"); }

let mountedContainer = null;
let mountedUser = null;
let state = { sites: [], compteurs: [], associations: [] };
let pendingCount = 0;
let syncDemarre = false; // la synchro tourne en tache de fond, independamment de l'onglet ouvert
let associationsSubscribed = false;
let associationsActuelles = []; // dernière valeur connue, conservée même si l'onglet est remonté (voir mountCompteurs)
let ui = {
  screen: "liste", ouverts: new Set(), qrOuverts: new Set(), historiqueOuverts: new Set(),
  addingSiteId: null, addingType: null, sectionsParSite: {}, editingCompteurId: null,
  addingFrequence: null, addingEcheanceJour: null, addingEcheanceMois: null,
  addingNom: null, addingEmplacement: null, addingAutoNom: null, addingAutoEmplacement: null, addingNbIndex: null, addingIndexPersonnalises: null,
  releveCompteurId: null, releveRetourSiteId: null, releveEnCours: null,
  rapideSiteId: null, rapideIndex: 0, rapportSiteId: null,
};

export async function mountCompteurs(container, user) {
  mountedContainer = container;
  mountedUser = user;
  boucleBloquee = false; rendusRecents = [];
  state = { sites: [], compteurs: [], associations: associationsActuelles };
  statsReleves = null; // redemande l'historique complet à chaque (re)montage, plutôt qu'un cache qui pourrait dater
  ui = {
    screen: "liste", ouverts: new Set(), qrOuverts: new Set(), historiqueOuverts: new Set(),
    addingSiteId: null, addingType: null, sectionsParSite: {}, editingCompteurId: null,
  addingFrequence: null, addingEcheanceJour: null, addingEcheanceMois: null,
  addingNom: null, addingEmplacement: null, addingAutoNom: null, addingAutoEmplacement: null, addingNbIndex: null, addingIndexPersonnalises: null,
    releveCompteurId: null, releveRetourSiteId: null, releveEnCours: null,
    rapideSiteId: null, rapideIndex: 0, rapportSiteId: null,
  };
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  // Diagnostic visible si le chargement reste bloqué : étape en cours + dernière erreur de la page.
  let etape = "démarrage", derniereErreur = "";
  const noterErr = (e) => { derniereErreur = String(e?.reason?.message || e?.reason || e?.message || e?.error?.message || "").slice(0, 200); };
  window.addEventListener("error", noterErr); window.addEventListener("unhandledrejection", noterErr);
  setTimeout(() => { window.removeEventListener("error", noterErr); window.removeEventListener("unhandledrejection", noterErr); }, 11000);
  const lent = setTimeout(() => { if (mountedContainer === container && /Chargement/.test(container.textContent) && container.textContent.length < 200) container.innerHTML = `<div class="hint">⏳ Chargement plus long que prévu… <button class="nav-btn" onclick="location.reload()">↻ Recharger</button><br><small style="opacity:.7">Étape : ${esc(etape)}${derniereErreur ? ` · Erreur : ${esc(derniereErreur)}` : ""} · ${esc(navigator.userAgent.slice(0, 90))}</small></div>`; }, 10000);

  if (!syncDemarre) {
    syncDemarre = true;
    onQueueChange(async () => { pendingCount = await countPendingReleves(); if (ui.screen === "liste" && !ui.rapideSiteId) render(); });
    demarrerSyncAuto(traiterReleveEnAttente);
  }
  if (!associationsSubscribed) {
    associationsSubscribed = true;
    watchAssociations((a) => {
      associationsActuelles = a;
      state.associations = a;
      if (ui.screen === "liste" && !ui.rapideSiteId) render();
    });
  }
  etape = "relevés en attente sur l'appareil";
  pendingCount = await countPendingReleves();
  etape = "liste des sites et compteurs";
  try {
    await load();
    etape = "affichage";
  } catch (e) {
    clearTimeout(lent);
    container.innerHTML = `<div class="hint" style="color:var(--red)">❌ ${esc(e.message || String(e))}${e.code === "permission-denied" ? " — les règles Firestore pour ce nouvel onglet (collections 'compteurs' / 'compteurs-releves') n'ont probablement pas encore été republiées (Console Firebase > Firestore Database > Règles)." : ""}</div>`;
    return;
  }

  // Lien direct depuis un QR scanné hors appli (voir app.html, ?compteurrelever=)
  if (window.compteurRelevDeepLinkId) {
    const id = window.compteurRelevDeepLinkId;
    window.compteurRelevDeepLinkId = null;
    try {
      await ouvrirReleve(id, null);
    } catch (e) {
      container.innerHTML = `<div class="hint" style="color:var(--red)">❌ ${esc(e.message || String(e))}</div>`;
    }
    return;
  }
  // Raccourci "Relever les compteurs" d'un site favori (écran d'accueil) :
  // ouvre directement le mode relevé rapide de ce site.
  if (window.compteursRapideSiteDeepLinkId) {
    const siteId = window.compteursRapideSiteDeepLinkId;
    window.compteursRapideSiteDeepLinkId = null;
    // Tombe directement sur la fiche compteurs du site : déroulée, mise
    // en évidence et amenée à l'écran.
    ui.ouverts.add(siteId);
    ui.focusSiteId = siteId;
    if (!state.sites.some(s => s.id === siteId)) window.toast?.("Ce site n'a pas encore de compteurs activés.");
    else if (!state.compteurs.some(c => c.dossierId === siteId)) window.toast?.("Aucun compteur enregistré sur ce site pour l'instant.");
  }
  render();
}

async function load() {
  const [sites, compteurs] = await Promise.all([listerSitesAvecCompteurs(), listerTousLesCompteurs()]);
  state.sites = sites;
  state.compteurs = compteurs;
  if (ui.screen === "liste") render();
  verifierDerniersReleves();
}

// Une fois par session, pour un superviseur : les compteurs dont le « dernier relevé » n'est pas le plus récent
// de leur historique (abîmés par l'ancien enregistrement des relevés antidatés) sont remis d'aplomb.
let verifDerniersFaite = false;
async function verifierDerniersReleves() {
  if (verifDerniersFaite || !peutAntidater(mountedUser)) return;
  verifDerniersFaite = true;
  try {
    const tous = await listerTousLesReleves();
    const parCpt = new Map();
    tous.forEach(r => { const p = parCpt.get(r.compteurId); if (!p || (r.createdAt || 0) > (p.createdAt || 0)) parCpt.set(r.compteurId, r); });
    let n = 0;
    for (const c of state.compteurs) { const r = parCpt.get(c.id); if (r && (r.createdAt || 0) > (c.dernierReleve?.at || 0) && await reparerDernierReleve(c, [r])) n++; }
    if (n) { console.info(`Compteurs : ${n} « dernier relevé » remis à jour.`); await load(); }
  } catch (e) { console.warn("Vérification des derniers relevés impossible :", e); }
}

// ---- Compteur le plus proche (géolocalisation) : proposé directement au technicien sur place ----
const prox = { etat: "idle", pos: null, t: 0 };
function distM(a, b) { const R = 6371e3, r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r; const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); }
function localiserProx(force = false) {
  if (!("geolocation" in navigator) || prox.etat === "cherche") return;
  if (!force && prox.pos && Date.now() - prox.t < 60000) return;
  // Localisation refusée/indisponible (PC de l'atelier…) : on ne redemande pas avant 10 min. Avant, l'échec
  // redessinait l'écran, qui redemandait aussitôt la position… en boucle : l'écran « sautait » sans arrêt.
  if (!force && prox.etat === "refus" && Date.now() - prox.t < 600000) return;
  if (!state.compteurs.some(c => c.geo?.lat)) return; // aucun compteur pointé : inutile de localiser
  prox.etat = "cherche";
  navigator.geolocation.getCurrentPosition((p) => {
    prox.pos = { lat: p.coords.latitude, lng: p.coords.longitude, precision: p.coords.accuracy || 0 }; prox.t = Date.now(); prox.etat = "ok";
    if (ui.screen === "liste") render();
  }, () => { prox.etat = "refus"; prox.t = Date.now(); }, { enableHighAccuracy: true, maximumAge: 30000, timeout: 15000 });
}
function procheHTML(siteId = null) {
  if (!prox.pos || mountedUser?.lectureSeule) return "";
  const rayon = Math.min(150, Math.max(40, prox.pos.precision + 25));
  const l = state.compteurs.filter(c => c.geo?.lat && !c.supprimeLe && (!siteId || c.dossierId === siteId))
    .map(c => ({ c, d: distM(prox.pos, c.geo) })).filter(x => x.d <= rayon).sort((a, b) => a.d - b.d).slice(0, 4);
  if (!l.length) return "";
  const [p, ...autres] = l, m = (d) => d < 5 ? "juste à côté" : `à ${Math.round(d)} m`;
  return `<div class="cpt-proche">
    <div class="cpt-proche-t"><span class="cpt-proche-ico">📍</span><div><small>Compteur le plus proche de toi</small><b>${iconeCompteur(p.c) || ""} ${esc(p.c.nom || "")}</b><em>${esc(nomPropre(p.c.dossierNom || ""))} · ${m(p.d)}${estEnRetard(p.c) ? ` · <span class="r">${motRetard()}</span>` : ""}</em></div></div>
    <div class="cpt-proche-b"><button class="add-btn" data-prox-relever="${p.c.id}" data-prox-site="${p.c.dossierId}">📝 Relever ce compteur</button><button class="nav-btn" data-prox-refresh title="Relocaliser">↻</button></div>
    ${autres.length ? `<div class="cpt-proche-autres">Aussi à proximité : ${autres.map(x => `<button data-prox-relever="${x.c.id}" data-prox-site="${x.c.dossierId}">${TYPE_ICONE[x.c.type] || ""} ${esc(x.c.nom || "")} <small>${m(x.d)}</small></button>`).join("")}</div>` : ""}
  </div>`;
}

// Garde-fou : si l'écran se redessine en boucle (> 25 fois en 4 s), on s'arrête net et on affiche d'où vient
// la boucle (à photographier), au lieu d'un écran qui « saute » sans fin.
let rendusRecents = [], boucleBloquee = false;
function render() {
  if (!mountedContainer) return;
  if (!document.contains(mountedContainer)) return;
  const now = Date.now(); rendusRecents = rendusRecents.filter(t => now - t < 4000); rendusRecents.push(now);
  if (boucleBloquee) return;
  if (rendusRecents.length > 25) {
    boucleBloquee = true;
    const pile = String(new Error().stack || "").split("\n").slice(2, 7).map(l => l.trim().replace(/https?:\/\/[^/]+\//, "")).join(" ← ");
    mountedContainer.innerHTML = `<div class="hint" style="padding:16px">⚠️ L'écran se redessinait en boucle : affichage arrêté. <button class="nav-btn" id="cpt-boucle-reprendre">↻ Reprendre</button><br><small style="opacity:.75;word-break:break-all">Écran : ${esc(ui.screen)}${ui.rapideSiteId ? " (rapide)" : ""} · prox : ${esc(prox.etat)} · file : ${pendingCount} · ${esc(pile)} · ${esc(navigator.userAgent.slice(0, 80))}</small></div>`;
    mountedContainer.querySelector("#cpt-boucle-reprendre").onclick = () => { boucleBloquee = false; rendusRecents = []; render(); };
    return;
  }
  if (differerSiSaisieDate(mountedContainer, render)) return;
  if (ui.screen === "releve") return renderReleve();
  if (ui.rapideSiteId) return renderRapide();
  if (ui.rapportSiteId) return renderRapportSite();
  if (ui.screen === "stats") return renderStats();
  if (ui.screen === "rapport-energie") return renderRapportEnergieEcran();
  if (ui.screen === "vue-rapide") return renderVueRapideEcran();
  if (ui.screen === "plans") return renderPlansEcran();
  if (ui.screen === "validation") return renderValidationEcran();
  if (ui.screen === "schema") return renderSchemaCompteurs();
  renderListe();
}

function formatDate(ms) {
  if (!ms) return "jamais relevé";
  return new Date(ms).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function formatValeurs(compteur) {
  const v = compteur.dernierReleve?.valeurs;
  if (!v) return "—";
  const illisibles = compteur.dernierReleve?.illisibles || {};
  const cles = clesIndex(compteur);
  if (cles.length > 1) return cles.map(k => `${k}\u00A0${illisibles[k] ? "🌫️ illisible" : (v[k] ?? "?")}`).join(" · ");
  return illisibles.valeur ? "🌫️ illisible" : `${v.valeur ?? "?"} ${uniteValeur(compteur)}`;
}

// =================================================================
// Export PDF (impression) : récapitulatif des relevés d'un site —
// réutilise le mécanisme générique .print-fiche/.print-only déjà en
// place dans l'appli (ex. dossiers de site), donc directement
// "Enregistrer en PDF" depuis la boîte de dialogue d'impression.
// =================================================================
function exporterPdfSite(siteId) {
  const site = state.sites.find(s => s.id === siteId);
  if (!site) return;
  const compteurs = state.compteurs.filter(c => c.dossierId === siteId);

  const ligneCompteur = (c) => `
    <tr>
      <td>${esc(c.nom)}</td>
      <td style="font-weight:700">${esc(c.logement || "—")}</td>
      <td style="font-variant-numeric:tabular-nums;white-space:nowrap">${esc(c.pdl ? fmtPdl(c.pdl) : "—")}</td>
      <td>${esc(c.emplacement || "—")}</td>
      <td>${formatDate(c.dernierReleve?.at)}</td>
      <td>${formatValeurs(c)}</td>
      <td>${esc(c.dernierReleve?.releveParNom || "—")}</td>
    </tr>
  `;

  const tableauType = (type, label) => {
    const liste = compteurs.filter(c => c.type === type).sort(cmpCompteursSite);
    if (liste.length === 0) return "";
    return `
      <h3 style="margin:16px 0 6px">${TYPE_ICONE[type]} ${label}</h3>
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        <thead><tr>
          <th style="text-align:left;border-bottom:1px solid #999;padding:4px">Compteur</th>
          <th style="text-align:left;border-bottom:1px solid #999;padding:4px">N° logement</th>
          <th style="text-align:left;border-bottom:1px solid #999;padding:4px">${type === "elec" ? "PDL" : type === "gaz" ? "PCE" : "N° / référence"}</th>
          <th style="text-align:left;border-bottom:1px solid #999;padding:4px">Emplacement</th>
          <th style="text-align:left;border-bottom:1px solid #999;padding:4px">Dernier relevé</th>
          <th style="text-align:left;border-bottom:1px solid #999;padding:4px">Valeur(s)</th>
          <th style="text-align:left;border-bottom:1px solid #999;padding:4px">Relevé par</th>
        </tr></thead>
        <tbody>${liste.map(ligneCompteur).join("")}</tbody>
      </table>
    `;
  };

  const html = `
    <div class="print-fiche" style="background:#fff;border:1px solid var(--border);border-radius:10px;padding:24px;color:#111">
      <div style="text-align:center;margin-bottom:16px">
        <img src="img/logo-etablieres.png" alt="Groupe Établières" style="height:60px">
      </div>
      <h2 style="margin:0 0 4px">Relevé de compteur — ${esc(site.nom)}</h2>
      <p style="margin:0;color:#555;font-size:12px">Exporté le ${formatDate(Date.now())}</p>
      ${tableauType("eau", "Eau")}
      ${tableauType("gaz", "Gaz")}
      ${tableauType("elec", "Électricité")}
      ${tableauType("chauffage", "Chauffage urbain")}
      ${tableauType("geothermie", "Géothermie")}
      ${compteurs.length === 0 ? `<p>Aucun compteur configuré sur ce site.</p>` : ""}
    </div>
  `;

  const printRoot = document.createElement("div");
  printRoot.id = "cpt-print-root";
  printRoot.className = "print-only";
  printRoot.innerHTML = html;
  document.body.appendChild(printRoot);
  window.print();
  setTimeout(() => printRoot.remove(), 1000);
}

// =================================================================
// Liste des sites (accordéon)
// =================================================================
function groupedSites(sites) {
  const result = [];
  const usedIds = new Set();
  state.associations.forEach(assoc => {
    const sitesForAssoc = sites.filter(s => s.association === assoc.nom);
    if (sitesForAssoc.length === 0) return;
    const groupeNames = [...new Set(sitesForAssoc.map(s => s.groupe).filter(Boolean))];
    const groups = [];
    const sansGroupe = sitesForAssoc.filter(s => !s.groupe);
    if (sansGroupe.length) groups.push({ groupeLabel: null, sites: sansGroupe });
    trierGroupes(groupeNames).forEach(g => groups.push({ groupeLabel: g, sites: sitesForAssoc.filter(s => s.groupe === g) }));
    result.push({ assocLabel: assoc.nom, groups });
    sitesForAssoc.forEach(s => usedIds.add(s.id));
  });
  const orphans = sites.filter(s => !usedIds.has(s.id));
  if (orphans.length) result.push({ assocLabel: "Sans association", groups: [{ groupeLabel: null, sites: orphans }] });
  return result;
}

function renderSiteCard(site) {
  const compteurs = state.compteurs.filter(c => c.dossierId === site.id);
  const enRetard = compteurs.filter(estEnRetard);
  const ouvert = ui.ouverts.has(site.id);
  return `
    <div class="form-card" id="cpt-site-${site.id}" style="padding:0;overflow:visible;${ui.focusSiteId === site.id ? "box-shadow:0 0 0 2px var(--gold);" : ""}">
      <div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px">
        <button data-toggle-site="${site.id}" style="flex:1;display:flex;align-items:center;gap:10px;background:none;border:none;cursor:pointer;text-align:left;padding:0;min-width:0">
          <span style="font-size:14px;color:var(--gold);font-weight:700">🏢 ${esc(site.nom)}</span>
        </button>
        <span style="display:flex;align-items:center;gap:10px">
          ${enRetard.length > 0 ? `
            <span class="ssx-badge-tip" tabindex="0">
              <span style="background:var(--red);color:#fff;border-radius:999px;padding:3px 11px;font-size:12px;font-weight:800;cursor:default">⚠️ ${enRetard.length} ${motRetard()}</span>
              <div class="ssx-tip-content">
                <p style="margin:0 0 6px;font-size:11px;color:var(--text-dim);font-weight:700">En retard sur ${esc(site.nom)} :</p>
                <ul>
                  ${enRetard.map(c => `<li><span>${iconeCompteur(c)} ${esc(c.nom)}</span><b>${formatDate(c.dernierReleve?.at)}</b></li>`).join("")}
                </ul>
              </div>
            </span>
          ` : `<span style="font-size:11px;color:var(--text-dim)">${compteurs.length} compteur(s)</span>`}
          <button data-toggle-site="${site.id}" style="background:none;border:none;cursor:pointer;font-size:12px;color:var(--text-dim);padding:0">${ouvert ? "▲" : "▼"}</button>
        </span>
      </div>
      ${ouvert ? `
      <div style="padding:0 16px 16px">
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
          <button class="nav-btn" data-rapide-site="${site.id}" ${compteurs.length === 0 || mountedUser?.lectureSeule ? 'disabled style="opacity:.4"' : ''}>🚀 Mode rapide (${compteurs.length})</button>
          <button class="nav-btn" data-export-pdf="${site.id}" ${compteurs.length === 0 ? 'disabled style="opacity:.4"' : ''}>🖨️ Exporter en PDF</button>
          <button class="add-btn" data-voir-rapport="${site.id}" ${compteurs.length === 0 ? 'disabled style="opacity:.4"' : ''}>📊 Voir le rapport</button>
          <button class="nav-btn" data-open-sharepoint="${site.id}" data-nom-site="${esc(site.nom)}">🔗 Ouvrir sur SharePoint</button>
        </div>
        ${compteurs.length === 0 ? `<p class="hint">Aucun compteur pour l'instant sur ce site.</p>` : TYPES_COMPTEUR.map(type => {
          const liste = compteurs.filter(c => c.type === type).sort(cmpCompteursSite);
          if (liste.length === 0) return "";
          return `
            <p style="font-size:12px;font-weight:700;color:var(--text-dim);margin:14px 0 6px">${TYPE_ICONE[type]} ${TYPE_LABEL[type]} (${liste.length})</p>
            ${liste.map(c => renderCompteurRow(c)).join("")}
          `;
        }).join("")}
        <div id="cpt-add-zone-${site.id}" style="margin-top:14px">
          ${ui.addingSiteId === site.id ? renderAddForm(site) : `
            <button class="nav-btn" data-open-add="${site.id}">➕ Ajouter un compteur</button>
          `}
        </div>
        <div id="cpt-status-${site.id}" style="font-size:12px;margin-top:8px"></div>
      </div>
      ` : ""}
    </div>
  `;
}

// =================================================================
// Page d'un site : tous ses compteurs en dessins (Linky, compteur d'eau,
// gaz, chauffage), par logement. Un clic ouvre la fiche du compteur
// (relever, historique, QR, modifier) en haut de la page.
// =================================================================
function valeurCourte(c) {
  const v = c.dernierReleve?.valeurs; if (!v) return "- - - -";
  const cles = clesIndex(c);
  const k = cles.length > 1 ? cles[0] : "valeur";
  if (c.dernierReleve?.illisibles?.[k]) return "illisible";
  const x = v[k]; return x == null || x === "" ? "- - - -" : String(x).slice(0, 9);
}
function dessinCompteur(c) {
  const val = esc(valeurCourte(c));
  if (c.type === "elec") return `<svg viewBox="0 0 120 150" class="cd-svg" aria-hidden="true">
    <rect x="4" y="4" width="112" height="142" rx="16" fill="#c9d628"/><rect x="4" y="4" width="112" height="142" rx="16" fill="url(#cdBrill)" opacity=".35"/>
    <rect x="16" y="14" width="88" height="86" rx="12" fill="#f4f5f0"/>
    <rect x="22" y="34" width="76" height="30" rx="3" fill="#8fd3e0" stroke="#5aa9b8"/>
    <text x="60" y="54" text-anchor="middle" font-family="monospace" font-size="${val.length > 7 ? 10 : 12}" font-weight="700" fill="#1d3d6b">${val}</text>
    <rect x="30" y="80" width="26" height="10" rx="3" fill="#9a9a9a"/><rect x="64" y="80" width="26" height="10" rx="3" fill="#9a9a9a"/>
    <rect x="26" y="112" width="68" height="20" rx="4" fill="#b3bf1f"/><text x="60" y="126" text-anchor="middle" font-family="system-ui" font-size="9" font-weight="800" fill="#4a5200">LINKY</text>
    <defs><linearGradient id="cdBrill" x1="0" x2="1"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs></svg>`;
  if (c.type === "eau") { const ch = estEauChaude(c), k1 = ch ? "#d63b2f" : "#2a78d6", k2 = ch ? "#f2a99f" : "#9cc3ef", k3 = ch ? "#fff7f6" : "#f7fbff"; return `<svg viewBox="0 0 120 150" class="cd-svg" aria-hidden="true">
    <rect x="50" y="4" width="20" height="18" rx="3" fill="#8a9bb0"/><rect x="50" y="128" width="20" height="18" rx="3" fill="#8a9bb0"/>
    <circle cx="60" cy="75" r="54" fill="${k1}"/><circle cx="60" cy="75" r="45" fill="${k3}" stroke="${k2}" stroke-width="3"/>
    <rect x="28" y="56" width="64" height="20" rx="3" fill="#1b1f27"/>
    <text x="60" y="71" text-anchor="middle" font-family="monospace" font-size="${val.length > 7 ? 10 : 12}" font-weight="700" fill="#fff">${val}</text>
    <text x="60" y="92" text-anchor="middle" font-family="system-ui" font-size="9" font-weight="700" fill="${k1}">${ch ? "m³ · CHAUDE" : "m³"}</text>
    <circle cx="60" cy="104" r="7" fill="none" stroke="#d63b3b" stroke-width="2"/><line x1="60" y1="104" x2="65" y2="99" stroke="#d63b3b" stroke-width="2"/></svg>`; }
  if (c.type === "gaz") return `<svg viewBox="0 0 120 150" class="cd-svg" aria-hidden="true">
    <rect x="34" y="2" width="16" height="16" rx="3" fill="#c9a227"/><rect x="70" y="2" width="16" height="16" rx="3" fill="#c9a227"/>
    <rect x="8" y="14" width="104" height="132" rx="12" fill="#eceef1" stroke="#c4c8ce" stroke-width="2"/>
    <rect x="20" y="30" width="80" height="42" rx="6" fill="#ffd34d"/>
    <rect x="26" y="40" width="68" height="22" rx="3" fill="#1b1f27"/>
    <text x="60" y="56" text-anchor="middle" font-family="monospace" font-size="${val.length > 7 ? 10 : 12}" font-weight="700" fill="#fff">${val}</text>
    <text x="60" y="94" text-anchor="middle" font-family="system-ui" font-size="10" font-weight="800" fill="#eb6834">GAZ · m³</text>
    <circle cx="60" cy="118" r="9" fill="#eb6834"/><path d="M60 110 q6 8 0 14 q-6 -6 0 -14" fill="#ffd34d"/></svg>`;
  return `<svg viewBox="0 0 120 150" class="cd-svg" aria-hidden="true">
    <rect x="8" y="10" width="104" height="130" rx="12" fill="#e87ba4"/><rect x="18" y="22" width="84" height="58" rx="8" fill="#fff"/>
    <rect x="24" y="38" width="72" height="22" rx="3" fill="#1b1f27"/>
    <text x="60" y="54" text-anchor="middle" font-family="monospace" font-size="${val.length > 7 ? 10 : 12}" font-weight="700" fill="#fff">${val}</text>
    <text x="60" y="104" text-anchor="middle" font-family="system-ui" font-size="11" font-weight="800" fill="#fff">♨ kWh</text></svg>`;
}
function renderPageSite(site) {
  const tous = state.compteurs.filter(c => c.dossierId === site.id);
  const types = TYPES_COMPTEUR.filter(t => tous.some(c => c.type === t));
  if (ui.pageType && !types.includes(ui.pageType)) ui.pageType = "";
  const q = (ui.pageRecherche || "").trim().toLowerCase();
  const liste = tous.filter(c => (!ui.pageType || c.type === ui.pageType) && (!q || `${c.nom} ${c.logement || ""} ${c.pdl || ""}`.toLowerCase().includes(q)))
    .sort((a, b) => TYPES_COMPTEUR.indexOf(a.type) - TYPES_COMPTEUR.indexOf(b.type) || cmpCompteursSite(a, b));
  const enRetard = tous.filter(estEnRetard).length;
  const detail = tous.find(c => c.id === ui.detailCompteurId);
  return `
  <div class="stack cd-page">
    <div class="cd-tete">
      <button class="nav-btn" data-page-retour>← Tous les sites</button>
      <div class="cd-titre"><small>${esc([site.association, site.groupe].filter(Boolean).join(" · "))}</small><h2>${esc(nomPropre(site.nom))}</h2></div>
      <div class="cd-kpis"><span><b>${tous.length}</b> compteur${tous.length > 1 ? "s" : ""}</span>${enRetard ? `<span class="r"><b>${enRetard}</b> ${motRetard()}</span>` : tous.length ? `<span class="ok">✓ à jour</span>` : ""}</div>
    </div>
    ${procheHTML(site.id)}
    <div class="cd-actions">
      <button class="add-btn" data-rapide-site="${site.id}" ${tous.length === 0 || mountedUser?.lectureSeule ? 'disabled style="opacity:.4"' : ''}>🚀 Relever en mode rapide</button>
      <button class="nav-btn va-lanceur" data-vue-aerienne="${site.id}" ${tous.length === 0 ? 'disabled style="opacity:.4"' : ''}>🛰️ Vue aérienne</button>
      <button class="nav-btn" data-voir-rapport="${site.id}" ${tous.length === 0 ? 'disabled style="opacity:.4"' : ''}>📊 Rapport</button>
      <button class="nav-btn" data-export-pdf="${site.id}" ${tous.length === 0 ? 'disabled style="opacity:.4"' : ''}>🖨️ PDF</button>
      <button class="nav-btn" data-open-sharepoint="${site.id}" data-nom-site="${esc(site.nom)}">🔗 SharePoint</button>
      ${isEditorUser(mountedUser) ? `<button class="nav-btn" data-open-add="${site.id}">➕ Ajouter un compteur</button>` : ""}
    </div>
    ${(() => { if (!tous.length) return "";
      const admin = ["super_admin", "admin"].includes(mountedUser?.role) && !mountedUser?.lectureSeule;
      const dem = tous.filter(c => c.frequence === "demande"), mens = tous.filter(c => c.frequence !== "demande");
      const camp = dem.length ? Math.max(0, ...dem.map(c => c.campagneLe || 0)) : 0;
      const enCours = dem.filter(c => c.campagneLe), faits = enCours.filter(c => !estEnRetard(c)).length;
      if (!dem.length && !admin) return "";
      return `<div class="cd-demande">
        ${dem.length ? `<div><b>📣 Relevé sur demande</b> — ${dem.length} compteur${dem.length > 1 ? "s" : ""} sans relevé mensuel ni relance.${enCours.length ? ` <span class="cd-camp">Relevé en masse demandé le ${new Date(camp).toLocaleDateString("fr-FR")} : <b>${faits}/${enCours.length}</b> relevé${faits > 1 ? "s" : ""}</span>` : ""}</div>` : ""}
        ${admin ? `<div class="cd-demande-btns">
          ${dem.length ? `<button class="add-btn" data-campagne="${site.id}">📣 Lancer un relevé en masse</button>` : ""}
          ${enCours.length ? `<button class="nav-btn" data-campagne-clore="${site.id}">✕ Clore la demande</button>` : ""}
          ${mens.length ? `<button class="${dem.length ? "nav-btn" : "add-btn"}" data-site-demande="${site.id}">⏸ Passer ${dem.length ? "les " + mens.length + " autres compteurs" : "tous les compteurs du site"} en « sur demande »</button>` : ""}
          ${dem.length ? `<button class="nav-btn" data-site-mensuel="${site.id}">▶ Revenir au relevé mensuel</button>` : ""}
        </div>` : ""}
      </div>`; })()}
    ${ui.addingSiteId === site.id ? renderAddForm(site) : ""}

    ${tous.length ? `<div class="cd-filtres">
      ${types.length > 1 ? `<div class="cd-chips">${["", ...types].map(t => `<button data-page-type="${t}" class="${(ui.pageType || "") === t ? "on" : ""}">${t ? `${TYPE_ICONE[t]} ${TYPE_LABEL[t]} <small>${tous.filter(c => c.type === t).length}</small>` : `Tous <small>${tous.length}</small>`}</button>`).join("")}</div>` : ""}
      <input type="search" id="cd-recherche" placeholder="🔎 Logement, nom, PDL…" value="${esc(ui.pageRecherche || "")}">
    </div>` : `<p class="hint">Aucun compteur sur ce site pour l'instant.</p>`}
    <div class="cd-grille">${liste.map(c => {
      const retard = estEnRetard(c), jamais = !c.dernierReleve;
      return `<button type="button" class="cd-carte ${retard ? "retard" : jamais ? "jamais" : "ok"} ${ui.detailCompteurId === c.id ? "sel" : ""}" data-cpt-detail="${c.id}">
        <span class="cd-pastille">${retard ? "!" : jamais ? "–" : "✓"}</span>
        ${dessinCompteur(c)}
        <b class="cd-nom">${c.logement ? `Logement ${esc(c.logement)}` : esc(c.nom)}</b>
        <small class="cd-sous">${c.logement ? esc(c.nom) : esc(TYPE_LABEL[c.type] || "")}</small>
        ${c.pdl ? `<small class="cd-pdl">${libPdl(c.type)} ${esc(fmtPdl(c.pdl))}</small>` : ""}
        <small class="cd-date">${jamais ? "jamais relevé" : `relevé le ${formatDate(c.dernierReleve.at)}`}</small>
      </button>`; }).join("") || (tous.length ? `<p class="hint">Aucun compteur ne correspond.</p>` : "")}</div>
    ${detail ? `<div class="cd-fond" data-cd-fond>
      <div class="cd-fenetre" role="dialog" aria-modal="true">
        <div class="cd-fenetre-tete">${dessinCompteur(detail)}<div><small>${esc(TYPE_LABEL[detail.type] || "")}</small><b>${detail.logement ? `Logement ${esc(detail.logement)}` : esc(detail.nom)}</b>${detail.logement ? `<small>${esc(detail.nom)}</small>` : ""}</div><button type="button" class="cd-x" data-cd-fermer title="Fermer">✕</button></div>
        ${renderCompteurRow(detail)}
      </div></div>` : ""}
  </div>`;
}

function renderListe() {
  const trierParRetard = (sites) => [...sites].sort((a, b) => {
    const aRetard = state.compteurs.filter(c => c.dossierId === a.id && estEnRetard(c)).length;
    const bRetard = state.compteurs.filter(c => c.dossierId === b.id && estEnRetard(c)).length;
    if (aRetard > 0 && bRetard === 0) return -1;
    if (bRetard > 0 && aRetard === 0) return 1;
    return (a.nom || "").localeCompare(b.nom || "", "fr", { numeric: true });
  });
  const groupes = groupedSites(state.sites);
  // Présentation "mosaïque + détail" : une vignette par site (verte à
  // jour / rouge en retard), le site choisi s'affiche à droite (en
  // dessous sur téléphone) sans dérouler toute la liste.
  const retardDe = id => state.compteurs.filter(c => c.dossierId === id && estEnRetard(c)).length;
  if (ui.focusSiteId) ui.siteSelectionne = ui.focusSiteId;
  if (ui.focusSiteId) ui.detailFerme = false;
  if (!ui.detailFerme && !state.sites.some(x => x.id === ui.siteSelectionne)) {
    const ordre = groupes.flatMap(g => g.groups.flatMap(sub => trierParRetard(sub.sites)));
    ui.siteSelectionne = (ordre.find(x => retardDe(x.id) > 0) || ordre[0])?.id || null;
  }
  if (ui.focusSiteId) { ui.pageSiteId = ui.focusSiteId; ui.focusSiteId = null; }
  const pageSite = state.sites.find(x => x.id === ui.pageSiteId) || null;
  const siteDetail = state.sites.find(x => x.id === ui.siteSelectionne) || null;
  if (siteDetail) ui.ouverts.add(siteDetail.id);

  const nbRetardTotal = state.compteurs.filter(c => state.sites.some(x => x.id === c.dossierId) && estEnRetard(c)).length;
  const nbCompteursTotal = state.compteurs.filter(c => state.sites.some(x => x.id === c.dossierId)).length;
  mountedContainer.innerHTML = pageSite ? renderPageSite(pageSite) : `
    <div class="stack sdw">
      <div class="sdw-hero">
        <div>
          <h2>Relevé de <span>compteurs</span></h2>
          <p>Eau, gaz, électricité par site — photo obligatoire à chaque relevé</p>
          ${(() => { const fr = fenetreReleve(); return fr.ouverte
            ? `<p class="cpt-fenetre ouverte">📅 <b>Période de relevé en cours : ${fr.libelle}</b>${nbRetardTotal ? ` — ${nbRetardTotal} compteur${nbRetardTotal > 1 ? "s" : ""} à relever` : " — tout est relevé ✓"}</p>`
            : `<p class="cpt-fenetre">📅 Relevés mensuels à faire entre le 27 et le 3 · prochaine période ${fr.libelleProchaine}</p>`; })()}
        </div>
        <div class="sdw-kpis">
          <div><b>${state.sites.length}</b><small>sites</small></div>
          <div><b>${nbCompteursTotal}</b><small>compteurs</small></div>
          <div class="${nbRetardTotal ? "sdw-kpi-alerte" : ""}"><b>${nbRetardTotal}</b><small>${motRetard()}</small></div>
          <div class="sdw-actions">
            <button class="add-btn" id="cpt-voir-plans" title="Le réseau de chaque site : compteur général → sous-compteurs">🗺️ Plans des réseaux</button>
            <button class="add-btn" id="cpt-voir-rapide" title="Tous les compteurs mois par mois sur un seul tableau, pour comparer">⚡ Vue rapide</button>
            <button class="add-btn" id="cpt-voir-stats">📊 Tableau de bord</button>
            ${mountedUser?.role === "super_admin" ? `<button class="add-btn" id="cpt-voir-validation" title="Relevés douteux de tous les sites, avec un index correcteur proposé">🔎 Relevés à valider<span id="cpt-nb-validation"></span></button>` : ""}
            <button class="add-btn" id="cpt-voir-rapport-energie" title="Rapport par période : consommations et coût estimé par structure">📑 Rapport énergie</button>
            <button class="nav-btn" id="cpt-voir-schema" title="Relier les compteurs généraux et leurs sous-compteurs">🔗 Schéma</button>
          </div>
        </div>
      </div>
      ${procheHTML()}
      ${pendingCount > 0 ? `
        <div class="stat-chip" style="width:fit-content;border-color:var(--gold);color:var(--gold)">
          📡 ${pendingCount} relevé(s) enregistré(s) sur cet appareil, en attente d'envoi (pas de réseau au moment de la saisie) — envoi automatique dès le retour de connexion.
        </div>
      ` : ""}
      ${state.sites.length === 0 ? `
        <p class="hint">Aucun site n'a les compteurs activés pour l'instant. Coche "Ce site a des compteurs à relever" depuis la fiche d'un dossier de site (Dossiers de site) pour qu'il apparaisse ici.</p>
      ` : `
      <div class="cpt-split cpt-seul">
        <div class="cpt-mosaique">
          ${groupes.map(g => `
            <h3 class="sdw-assoc" style="--c:${categorieSite(g.groups[0]?.sites[0] || {}).couleur}">${esc(g.assocLabel)} <em>${g.groups.reduce((n, x) => n + x.sites.length, 0)} site(s)</em></h3>
            ${g.groups.map(sub => `
              ${sub.groupeLabel ? `<div class="sdw-groupe" style="--c:${categorieSite(sub.sites[0] || {}).couleur}">${esc(sub.groupeLabel)}</div>` : ""}
              <div class="sdw-grille-cpt">
                ${trierParRetard(sub.sites).map(site => {
                  const nb = state.compteurs.filter(c => c.dossierId === site.id).length;
                  const r = retardDe(site.id);
                  const etat = nb === 0 ? "vide" : r > 0 ? "retard" : "ok";
                  const cat = categorieSite(site);
                  return `<button class="sdw-tuile sdw-cpt sdw-${etat} " data-select-site="${site.id}" style="--c:${cat.couleur}">
                    <span class="sdw-statut" title="${nb === 0 ? "Aucun compteur" : r > 0 ? `${r} compteur(s) ${motRetard()}` : "Tous les relevés sont à jour"}">${nb === 0 ? "–" : r > 0 ? r : "✓"}</span>
                    <span class="sdw-tag"><i></i>${esc(cat.cle === "autre" ? (site.association || "Autre") : cat.label)}</span>
                    <b class="sdw-nom" title="${esc(site.nom)}">${esc(nomPropre(site.nom))}</b>
                    <small class="sdw-ville">${esc(villeDe(site.adresse) || "")}</small>
                    <span class="sdw-bas">
                      <span>🎛️ ${nb} compteur${nb > 1 ? "s" : ""}</span>
                      ${nb === 0 ? "" : r > 0 ? `<span class="sdw-etat retard">${r} ${motRetard()}</span>` : `<span class="sdw-etat ok">À jour</span>`}
                    </span>
                  </button>`;
                }).join("")}
              </div>
            `).join("")}
          `).join("")}
        </div>

      </div>`}
    </div>
  `;

  // Page du site : retour, filtres, fiche d'un compteur.
  mountedContainer.querySelector("[data-page-retour]")?.addEventListener("click", () => { ui.pageSiteId = null; ui.detailCompteurId = null; ui.addingSiteId = null; ui.pageType = ""; ui.pageRecherche = ""; render(); window.scrollTo({ top: 0 }); });
  mountedContainer.querySelectorAll("[data-page-type]").forEach(b => b.addEventListener("click", () => { ui.pageType = b.dataset.pageType; render(); }));
  mountedContainer.querySelector("#cd-recherche")?.addEventListener("input", (e) => {
    ui.pageRecherche = e.target.value; const pos = e.target.selectionStart; render();
    const champ = mountedContainer.querySelector("#cd-recherche"); if (champ) { champ.focus(); champ.setSelectionRange(pos, pos); }
  });
  // Fiche d'un compteur en fenêtre par-dessus la page (la grille ne bouge pas).
  const garderDefilement = (fn) => { const y = window.scrollY; fn(); requestAnimationFrame(() => window.scrollTo({ top: y })); };
  const fermerFiche = () => garderDefilement(() => { ui.detailCompteurId = null; ui.editingCompteurId = null; render(); });
  mountedContainer.querySelectorAll("[data-cpt-detail]").forEach(b => b.addEventListener("click", () => {
    const id = b.dataset.cptDetail; garderDefilement(() => { ui.detailCompteurId = id; ui.editingCompteurId = null; render(); });
  }));
  mountedContainer.querySelector("[data-cd-fermer]")?.addEventListener("click", fermerFiche);
  mountedContainer.querySelector("[data-cd-fond]")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) fermerFiche(); });
  if (ui.detailCompteurId && !window.__cdEchap) { window.__cdEchap = true; document.addEventListener("keydown", (e) => { if (e.key === "Escape" && ui.detailCompteurId && document.querySelector("[data-cd-fond]")) fermerFiche(); }); }
  mountedContainer.querySelectorAll("[data-select-site]").forEach(btn => btn.addEventListener("click", () => {
    ui.pageSiteId = btn.dataset.selectSite; ui.detailCompteurId = null; ui.addingSiteId = null; ui.pageType = ""; ui.pageRecherche = "";
    render(); window.scrollTo({ top: 0 });
  }));
  if (ui.focusSiteId) {
    const cible = document.getElementById("cpt-site-" + ui.focusSiteId);
    ui.focusSiteId = null;
    if (cible) requestAnimationFrame(() => cible.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  document.getElementById("cpt-voir-stats")?.addEventListener("click", () => { ui.screen = "stats"; render(); });
  document.getElementById("cpt-voir-rapide")?.addEventListener("click", () => { ui.screen = "vue-rapide"; render(); });
  document.getElementById("cpt-voir-plans")?.addEventListener("click", () => { ui.screen = "plans"; render(); });
  document.getElementById("cpt-voir-rapport-energie")?.addEventListener("click", () => { ui.screen = "rapport-energie"; render(); });
  const btnValid = document.getElementById("cpt-voir-validation");
  if (btnValid) {
    btnValid.addEventListener("click", () => { ui.screen = "validation"; render(); });
    Promise.all([import("./compteurs-validation.js"), listerTousLesReleves()]).then(([m, rel]) => {
      const n = m.compterRelevesAValider(state.compteurs, rel), el = document.getElementById("cpt-nb-validation");
      if (el) el.innerHTML = n ? ` <b class="rv-badge">${n}</b>` : " ✓";
    }).catch(() => {});
  }
  document.getElementById("cpt-voir-schema")?.addEventListener("click", () => { ui.screen = "schema"; render(); });
  mountedContainer.querySelectorAll("[data-toggle-site]").forEach(btn => btn.addEventListener("click", () => {
    const id = btn.dataset.toggleSite;
    // Présentation mosaïque : ▲ / clic sur le titre referme le détail
    // (et désélectionne la vignette) ; un clic sur une vignette le rouvre.
    if (ui.siteSelectionne === id) { ui.ouverts.delete(id); ui.siteSelectionne = null; ui.detailFerme = true; render(); return; }
    if (ui.ouverts.has(id)) ui.ouverts.delete(id); else ui.ouverts.add(id);
    render();
  }));
  mountedContainer.querySelectorAll("[data-rapide-site]").forEach(btn => btn.addEventListener("click", () => {
    if (mountedUser?.lectureSeule) { window.toast("Accès en lecture seule : tu ne peux pas enregistrer de relevé."); return; }
    ui.rapideSiteId = btn.dataset.rapideSite; ui.rapideIndex = 0; render();
  }));
  mountedContainer.querySelectorAll("[data-export-pdf]").forEach(btn => btn.addEventListener("click", () => {
    exporterPdfSite(btn.dataset.exportPdf);
  }));
  // Relevé « sur demande » (admin) : pas de relance mensuelle, relevé en masse lancé à la main.
  const majSite = async (btn, siteId, filtre, patch, question) => {
    const l = state.compteurs.filter(c => c.dossierId === siteId && filtre(c)); if (!l.length) return;
    if (!(await window.confirmDialog(question(l.length)))) return;
    btn.disabled = true;
    try { let i = 0; for (const c of l) { await modifierCompteur(c.id, patch); Object.assign(c, patch); btn.textContent = `⏳ ${++i}/${l.length}…`; } window.toast?.("✓ " + l.length + " compteur(s) mis à jour", "success"); render(); }
    catch (e) { alert("Échec : " + (e?.message || e)); btn.disabled = false; }
  };
  mountedContainer.querySelectorAll("[data-campagne]").forEach(btn => btn.addEventListener("click", () => majSite(btn, btn.dataset.campagne, c => c.frequence === "demande", { campagneLe: Date.now() },
    n => `Lancer un relevé en masse des ${n} compteur(s) « sur demande » de ce site ? Ils passeront « à relever » (avec relance) jusqu'à ce que chacun soit relevé.`)));
  mountedContainer.querySelectorAll("[data-campagne-clore]").forEach(btn => btn.addEventListener("click", () => majSite(btn, btn.dataset.campagneClore, c => c.frequence === "demande" && c.campagneLe, { campagneLe: null },
    n => `Clore la demande de relevé ? Les compteurs pas encore relevés ne seront plus relancés.`)));
  mountedContainer.querySelectorAll("[data-site-demande]").forEach(btn => btn.addEventListener("click", () => { const sid = btn.dataset.siteDemande; return majSite(btn, sid, c => c.frequence !== "demande", { frequence: "demande", campagneLe: null },
    n => `Passer les ${n} compteur(s) de ce site (mensuels ou annuels) en « sur demande » ? Plus aucune relance : tu lanceras un relevé en masse quand tu en auras besoin.`); }));
  mountedContainer.querySelectorAll("[data-site-mensuel]").forEach(btn => btn.addEventListener("click", () => majSite(btn, btn.dataset.siteMensuel, c => c.frequence === "demande", { frequence: "mensuel", campagneLe: null },
    n => `Remettre les ${n} compteur(s) « sur demande » de ce site en relevé mensuel (du 27 au 3) ?`)));
  localiserProx();
  mountedContainer.querySelectorAll("[data-prox-relever]").forEach(b => b.addEventListener("click", () => ouvrirReleve(b.dataset.proxRelever, ui.pageSiteId || null)));
  mountedContainer.querySelector("[data-prox-refresh]")?.addEventListener("click", () => localiserProx(true));
  mountedContainer.querySelectorAll("[data-vue-aerienne]").forEach(btn => btn.addEventListener("click", async () => {
    const site = state.sites.find(s => s.id === btn.dataset.vueAerienne); if (!site) return;
    const { ouvrirVueAerienne } = await import("./vue-aerienne.js");
    ouvrirVueAerienne({ site, compteurs: state.compteurs.filter(c => c.dossierId === site.id), user: mountedUser, estEnRetard, peutPointer: isEditorUser(mountedUser) && !mountedUser?.lectureSeule && !mountedUser?.apercu,
      onFiche: (id) => { ui.detailCompteurId = id; ui.editingCompteurId = null; },
      onRelever: mountedUser?.lectureSeule ? null : (id) => { ui.detailCompteurId = null; ouvrirReleve(id, site.id); },
      onFermer: () => render() });
  }));
  mountedContainer.querySelectorAll("[data-voir-rapport]").forEach(btn => btn.addEventListener("click", () => {
    ui.rapportSiteId = btn.dataset.voirRapport;
    render();
  }));
  mountedContainer.querySelectorAll("[data-open-sharepoint]").forEach(btn => btn.addEventListener("click", async () => {
    const original = btn.textContent;
    btn.textContent = "⏳ Ouverture…"; btn.disabled = true;
    // Ouverture synchrone d'un onglet vide AVANT l'await (sinon bloquée
    // par le bloqueur de pop-up), redirigé une fois l'URL connue.
    const win = window.open("", "_blank");
    try {
      const url = await getFolderWebUrl([btn.dataset.nomSite, "Relevé de compteur"]);
      if (win) win.location.href = url; else window.open(url, "_blank");
    } catch (e) {
      win?.close();
      window.toast("Impossible d'ouvrir SharePoint : " + (e.message || e));
    } finally {
      btn.textContent = original; btn.disabled = false;
    }
  }));
  mountedContainer.querySelectorAll("[data-open-add]").forEach(btn => btn.addEventListener("click", async () => {
    const siteId = btn.dataset.openAdd;
    ui.addingSiteId = siteId; ui.addingType = "eau"; ui.addingNbIndex = null;
    ui.addingNom = null; ui.addingEmplacement = null; ui.addingAutoNom = null; ui.addingAutoEmplacement = null; ui.addingPdl = null; ui.addingLogement = null;
    if (!ui.sectionsParSite[siteId]) {
      try {
        const dossier = await getDossierUnique(siteId);
        ui.sectionsParSite[siteId] = dossier?.sections || [];
      } catch (e) {
        ui.sectionsParSite[siteId] = [];
      }
    }
    appliquerAutoRemplissage(siteId, ui.addingType);
    render();
  }));
  mountedContainer.querySelectorAll("[data-relever]").forEach(btn => btn.addEventListener("click", () => {
    ui.detailCompteurId = null; // la fiche ne se rouvre pas au retour du relevé
    ouvrirReleve(btn.dataset.relever, btn.dataset.retourSite);
  }));
  mountedContainer.querySelectorAll("[data-toggle-qr]").forEach(btn => btn.addEventListener("click", () => {
    const id = btn.dataset.toggleQr;
    if (ui.qrOuverts.has(id)) ui.qrOuverts.delete(id); else ui.qrOuverts.add(id);
    render();
    if (ui.qrOuverts.has(id)) {
      const canvas = document.getElementById(`cpt-qr-canvas-${id}`);
      if (canvas) renderQrWithLogo(canvas, qrPayloadForCompteur(id), 200);
    }
  }));
  mountedContainer.querySelectorAll("[data-qr-print]").forEach(btn => btn.addEventListener("click", () => {
    printQrCard(document.getElementById(`cpt-qr-card-${btn.dataset.qrPrint}`));
  }));
  mountedContainer.querySelectorAll("[data-toggle-hist]").forEach(btn => btn.addEventListener("click", async () => {
    const id = btn.dataset.toggleHist;
    if (ui.historiqueOuverts.has(id)) { ui.historiqueOuverts.delete(id); render(); return; }
    ui.historiqueOuverts.add(id);
    render(); // le rendu remplit lui-même les historiques ouverts
  }));
  mountedContainer.querySelectorAll("[data-edit-compteur]").forEach(btn => btn.addEventListener("click", () => {
    const id = btn.dataset.editCompteur;
    ui.editingCompteurId = ui.editingCompteurId === id ? null : id;
    render();
  }));
  mountedContainer.querySelectorAll("[data-del-compteur]").forEach(btn => btn.addEventListener("click", () => {
    const c = state.compteurs.find(x => x.id === btn.dataset.delCompteur);
    if (!c) return;
    if (!confirm(`Mettre "${c.nom}" à la corbeille ? L'historique des relevés est conservé.`)) return;
    envoyerCompteurCorbeille(c.id).then(load).catch(e => window.toast("Erreur : " + (e.message || e)));
  }));

  // Historiques ouverts : (re)remplis à chaque rendu — sinon une mise à jour
  // de la liste vidait le cadre et il fallait recliquer plusieurs fois.
  ui.historiqueOuverts.forEach(id => { const h = document.getElementById(`cpt-hist-${id}`); if (h && !h.childElementCount) chargerEtAfficherHistorique(id); });
  attachAddFormListeners();
  attachEditFormListeners();
  resolvePhotos(mountedContainer);
}

function renderCompteurRow(c) {
  const retard = estEnRetard(c);
  return `
    <div class="form-card" style="margin-bottom:8px${estEauChaude(c) ? ";border-left:4px solid #d63b2f" : ""}">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap">
        <div>
          <p style="margin:0;font-weight:700">${estEauChaude(c) ? "♨️ " : ""}${esc(c.nom)}${c.emplacement ? ` <span style="font-weight:400;color:var(--text-dim);font-size:12px">— ${esc(c.emplacement)}</span>` : ""}</p>
          ${c.logement ? `<p style="margin:2px 0 0;font-size:12px;color:var(--text-dim)">🏠 Logement <b style="color:var(--text)">${esc(c.logement)}</b></p>` : ""}
          ${c.pdl ? `<p style="margin:2px 0 0;font-size:12px;color:var(--text-dim)">🔌 ${libPdl(c.type)} : <b style="color:var(--text);font-variant-numeric:tabular-nums;user-select:all">${esc(fmtPdl(c.pdl))}</b></p>` : ""}
          <p style="margin:2px 0 0;font-size:12px;${retard ? 'color:var(--red);font-weight:700' : 'color:var(--text-dim)'}">${retard ? '⚠️ ' : '✓ '}${formatDate(c.dernierReleve?.at)}${c.dernierReleve ? ` — ${c.dernierReleve.releveParNom}` : ""}</p>
          <p style="margin:2px 0 0;font-size:12px;color:var(--text-dim)">${formatValeurs(c)}</p>
          <p style="margin:2px 0 0;font-size:11px;color:var(--text-dim)">🔁 Relevé attendu ${prochaineEcheanceLabel(c)}</p>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="add-btn" data-relever="${c.id}" data-retour-site="${c.dossierId}" style="padding:6px 12px;font-size:12px">📷 Relever</button>
          <button class="nav-btn" data-toggle-qr="${c.id}" style="padding:6px 10px;font-size:12px">🔳 QR</button>
          <button class="nav-btn" data-toggle-hist="${c.id}" style="padding:6px 10px;font-size:12px">🗂️ Historique</button>
          ${isEditorUser(mountedUser) ? `
          <button class="nav-btn" data-edit-compteur="${c.id}" style="padding:6px 10px;font-size:12px">✏️</button>
          <button class="del-btn" data-del-compteur="${c.id}" style="padding:6px 10px;font-size:12px">🗑️</button>` : ""}
        </div>
      </div>
      ${ui.editingCompteurId === c.id ? renderEditForm(c) : ""}
      ${ui.qrOuverts.has(c.id) ? `
        <div id="cpt-qr-card-${c.id}" class="qr-print-card" style="background:#fff;border-radius:10px;padding:16px;text-align:center;max-width:260px;margin-top:12px">
          <div id="cpt-qr-canvas-${c.id}" style="width:200px;height:200px;margin:0 auto"></div>
          <p style="color:#111;font-size:11px;margin:8px 0 0">À imprimer et coller sur <b>${esc(c.nom)}</b> — scanné avec l'appareil photo du téléphone, ouvre directement le relevé de ce compteur.</p>
          <button class="nav-btn" data-qr-print="${c.id}" style="margin-top:10px">🖨️ Imprimer</button>
        </div>
      ` : ""}
      ${ui.historiqueOuverts.has(c.id) ? `<div id="cpt-hist-${c.id}" style="margin-top:10px"></div>` : ""}
    </div>
  `;
}

function formatEcarts(compteur, ecarts) {
  if (!ecarts) return `<span class="hint">—</span>`;
  const cles = clesIndex(compteur);
  if (cles.length > 1) {
    return cles.map(k => {
      const e = ecarts[k];
      if (e === null || e === undefined || isNaN(e)) return `${k}\u00A0?`;
      return `${k}\u00A0<span style="color:${e < 0 ? 'var(--red)' : 'var(--gold)'}">${e >= 0 ? "+" : ""}${Math.round(e).toLocaleString("fr-FR")}</span>`;
    }).join(" · ");
  }
  const e = ecarts.valeur;
  if (e === null || e === undefined || isNaN(e)) return "?";
  return `<span style="color:${e < 0 ? 'var(--red)' : 'var(--gold)'};font-weight:600">${e >= 0 ? "+" : ""}${Math.round(e).toLocaleString("fr-FR")} ${uniteValeur(compteur)}</span>`;
}

// Consommation du mois (calendaire) rattaché au relevé, extrapolée selon les dates réelles des relevés.
function formatConsoMois(compteur, cm) {
  const cles = clesIndex(compteur);
  const f = (x) => x === null ? "?" : `<span style="color:var(--gold)">${Math.round(x).toLocaleString("fr-FR")}</span>`;
  if (cm.total === null) return cm.enBaisse ? `<span style="color:var(--red);font-size:12px">index en baisse — à corriger ✏️</span>` : `<span class="hint">—</span>`;
  if (cles.length > 1) return `${cles.map(k => `${k}\u00A0${f(cm.parCle[k])}`).join(" · ")}<br><b>Total ${Math.round(cm.total).toLocaleString("fr-FR")} ${uniteValeur(compteur)}</b>`;
  const x = cm.parCle.valeur;
  return x === null ? "?" : `<b style="color:var(--gold)">${Math.round(x).toLocaleString("fr-FR")} ${uniteValeur(compteur)}</b>`;
}

function renderHistoriqueHTML(historique, compteur) {
  if (!compteur) return `<p class="hint">Compteur introuvable.</p>`;
  if (historique.length === 0) return `<p class="hint" style="margin:8px 0">Aucun relevé enregistré pour l'instant.</p>`;
  const estSuperAdmin = mountedUser?.role === "super_admin";
  return `
    <div class="table-wrap" style="border:none">
      <table>
        <thead><tr><th>Mois</th><th>Valeur(s)</th><th>Consommation du mois</th><th>Relevé par</th><th>Photo(s)</th>${estSuperAdmin ? "<th></th>" : ""}</tr></thead>
        <tbody>
          ${historique.map((r0, i0) => {
            // Relevé refusé par le responsable : affiché barré, sans consommation.
            if (r0.decision?.statut === "refuse") return `<tr class="rv-refuse-ligne"><td><s>${esc(new Date(r0.createdAt).toLocaleDateString("fr-FR"))}</s> <span style="color:var(--red);font-size:11px;font-weight:700" title="Refusé le ${esc(new Date(r0.decision.le).toLocaleString("fr-FR"))} par ${esc(r0.decision.par || "")}">🚫 refusé</span></td><td><s>${esc(Object.values(r0.valeurs || {}).filter(v => v !== "").join(" · "))}</s></td><td class="hint">non compté</td><td>${esc(r0.releveParNom || "")}</td><td>—</td>${estSuperAdmin ? "<td></td>" : ""}</tr>`;
            const hCalc = historique.filter(x => x.decision?.statut !== "refuse"), r = r0, i = hCalc.indexOf(r0);
            return ((historique) => {
            // Ancien format (avant la photo par index) : un seul
            // photoItemId à la racine — conservé pour l'historique déjà
            // enregistré avant cette évolution.
            const photos = r.photos || (r.photoItemId ? { valeur: { itemId: r.photoItemId } } : {});
            const cm = consoMoisDuReleve(compteur, historique, r);
            const anomalies = r.corrige || r.decision ? [] : anomaliesReleve(compteur, r, historique.slice(i + 1, i + 8));
            cm.enBaisse = anomalies.some(a => a.includes("inférieure"));
            const nomMois = cm.mois.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
            const prec = historique[i + 1];
            const titreConso = cm.difference && prec ? `Relevé du ${new Date(r.createdAt).toLocaleDateString("fr-FR")} moins celui du mois d'avant` : prec ? `Relevés du ${new Date(prec.createdAt).toLocaleDateString("fr-FR")} et du ${new Date(r.createdAt).toLocaleDateString("fr-FR")} (${Math.round((r.createdAt - prec.createdAt) / 864e5)} jours) — consommation ramenée aux ${cm.jours} jours de ${cm.mois.toLocaleDateString("fr-FR", { month: "long" })}` : "Premier relevé : point de départ";
            return `
            <tr>
              <td title="Relevé fait le ${esc(formatDate(r.createdAt))}"><b>${esc(nomMois.charAt(0).toUpperCase() + nomMois.slice(1))}</b>${r.corrige ? ` <span title="Corrigé le ${esc(new Date(r.corrige.le).toLocaleString("fr-FR"))} par ${esc(r.corrige.par || "")} — avant : ${esc(Object.values(r.corrige.avant?.valeurs || {}).join(" · "))}" style="color:#1a73e8;font-size:11px">✏️ corrigé</span>` : ""}${r.decision?.statut === "accepte" ? ` <span title="Accepté le ${esc(new Date(r.decision.le).toLocaleString("fr-FR"))} par ${esc(r.decision.par || "")}" style="color:var(--green,#2e9e5b);font-size:11px;font-weight:700">✅ validé</span>` : ""}${r.saisiHorsDate ? ` <span title="Saisi rétroactivement, à une date antérieure" style="color:var(--gold);font-size:11px">🕓 antidaté</span>` : ""}${anomalies.length ? ` <span title="${esc(anomalies.join(" "))}" style="color:var(--red);font-size:11px;font-weight:700">⚠️ à vérifier</span>` : ""}</td>
              <td>${clesIndex(compteur).length > 1 ? clesIndex(compteur).map(k => `${k}\u00A0${r.illisibles?.[k] ? "🌫️ illisible" : (r.valeurs?.[k] ?? "?")}`).join(" · ") : (r.illisibles?.valeur ? "🌫️ illisible" : `${r.valeurs?.valeur ?? "?"} ${uniteValeur(compteur)}`)}</td>
              <td title="${esc(titreConso)}">${formatConsoMois(compteur, cm)}</td>
              <td>${esc(r.releveParNom || "")}</td>
              <td style="white-space:nowrap">
                ${Object.entries(photos).map(([k, p]) => p?.itemId
                  ? `<img data-resolve-photo="${esc(p.itemId)}" title="${esc(k)}" alt="" style="width:36px;height:36px;object-fit:cover;border-radius:6px;border:1px solid var(--border);cursor:pointer;margin-right:4px" onclick="window.open(this.src,'_blank')" onerror="this.style.opacity=0.3">`
                  : ""
                ).join("") || "—"}
              </td>
              ${estSuperAdmin ? `<td style="white-space:nowrap"><button class="nav-btn" data-edit-releve="${r.id}" style="padding:3px 8px;font-size:11px" title="Corriger ce relevé (erreur de saisie)">✏️</button> <button class="del-btn" data-del-releve="${r.id}" data-compteur-id="${compteur.id}" style="padding:3px 8px;font-size:11px" title="Supprimer ce relevé (ex. essai/test) — Super Admin uniquement">🗑️</button></td>` : ""}
            </tr>
          `;})(hCalc);}).join("")}
        </tbody>
      </table>
    </div>
    <div id="cpt-hist-chart-card-${esc(compteur.id)}" style="margin-top:14px;background:#fff;border-radius:10px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,.08)">
      <div style="position:relative;height:280px">
        <canvas id="cpt-hist-chart-${esc(compteur.id)}"></canvas>
      </div>
    </div>
  `;
}

// Charge (ou recharge, après une suppression) et affiche l'historique
// d'un compteur dans son emplacement dans la liste.
async function chargerEtAfficherHistorique(compteurId) {
  const holder = document.getElementById(`cpt-hist-${compteurId}`);
  if (!holder) return;
  holder.innerHTML = `<p class="hint" style="margin:8px 0">⏳ Chargement…</p>`;
  const compteur = state.compteurs.find(c => c.id === compteurId);
  const historique = await listerHistoriqueCompteur(compteurId);
  if (compteur && peutAntidater(mountedUser)) reparerDernierReleve(compteur, historique).then(ok => { if (ok) load(); }).catch(() => {});
  holder.innerHTML = renderHistoriqueHTML(historique, compteur);
  resolvePhotos(holder);
  dessinerGraphiqueHistorique(holder, historique, compteur);
  holder.querySelectorAll("[data-edit-releve]").forEach(btn => btn.addEventListener("click", () => {
    const r = historique.find(x => x.id === btn.dataset.editReleve); if (!r || !compteur) return;
    const cles = clesIndex(compteur);
    const d = new Date(r.createdAt), pad = n => String(n).padStart(2, "0");
    const dateLoc = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const fond = document.createElement("div"); fond.className = "cd-fond"; fond.style.zIndex = "1400";
    fond.innerHTML = `<div class="cd-fenetre" style="max-width:440px"><div class="cd-fenetre-tete"><div><b>✏️ Corriger le relevé</b><small>${esc(compteur.nom || "")} — ${esc(compteur.dossierNom || "")}</small></div><button class="cd-x" data-x>✕</button></div>
      <div class="stack" style="gap:10px">
        ${cles.map(k => `<div><label style="display:flex;flex-direction:column;gap:4px;font-weight:700;font-size:13px">${cles.length > 1 ? esc(k) : `Valeur (${esc(uniteValeur(compteur))})`}<input type="text" inputmode="decimal" data-v="${esc(k)}" value="${esc(r.illisibles?.[k] ? "" : (r.valeurs?.[k] ?? ""))}" ${r.illisibles?.[k] ? "disabled" : ""} style="padding:10px;border-radius:10px;font-size:16px"></label>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-dim);margin-top:6px;font-weight:400"><input type="checkbox" data-ill="${esc(k)}" ${r.illisibles?.[k] ? "checked" : ""} style="width:16px;height:16px;margin:0;accent-color:var(--gold)"> 🌫️ Illisible</label></div>`).join("")}
        <div style="font-weight:700;font-size:13px">Date du relevé${choixDateHTML("corr-date", isoLocal(d))}</div>
        <p class="hint" style="margin:0">L'ancienne valeur reste notée (mention « ✏️ corrigé »).</p>
        <div style="display:flex;gap:8px;justify-content:flex-end"><button class="nav-btn" data-x>Annuler</button><button class="add-btn" data-ok>✓ Enregistrer la correction</button></div>
      </div></div>`;
    document.body.append(fond);
    activerChoixDate(fond);
    const fermer = () => fond.remove();
    fond.querySelectorAll("[data-x]").forEach(b => b.onclick = fermer);
    fond.addEventListener("click", e => { if (e.target === fond) fermer(); });
    // Décocher « Illisible » rend la saisie possible (ex. relevé noté illisible, valeur retrouvée sur la photo).
    fond.querySelectorAll("[data-ill]").forEach(cb => cb.addEventListener("change", () => {
      const inp = fond.querySelector(`[data-v="${CSS.escape(cb.dataset.ill)}"]`);
      inp.disabled = cb.checked; if (cb.checked) inp.value = ""; else inp.focus();
    }));
    fond.querySelector("[data-ok]").onclick = async (ev) => {
      const valeurs = { ...(r.valeurs || {}) }, illisibles = {};
      for (const inp of fond.querySelectorAll("[data-v]")) {
        const k = inp.dataset.v;
        if (fond.querySelector(`[data-ill="${CSS.escape(k)}"]`)?.checked) { illisibles[k] = true; valeurs[k] = ""; continue; }
        const v = inp.value.trim().replace(",", ".");
        if (v === "" || isNaN(parseFloat(v))) { alert("Valeur invalide (ou coche « Illisible »)."); inp.focus(); return; }
        valeurs[k] = v;
      }
      const iso = fond.querySelector("#corr-date").value;
      const at = iso === isoLocal(d) ? r.createdAt : new Date(`${iso}T12:00:00`).getTime(); // même jour : on garde l'heure d'origine
      if (!Number.isFinite(at) || at > Date.now() + 60000) { alert("Date invalide."); return; }
      const bouton = ev.currentTarget; bouton.disabled = true;
      try {
        await modifierReleve(compteurId, r, valeurs, at, mountedUser, illisibles);
        statsReleves = null;
        fermer(); window.toast?.("✓ Relevé corrigé");
        await load();
        await chargerEtAfficherHistorique(compteurId);
      } catch (e) { alert("Correction impossible : " + (e.message || e)); bouton.disabled = false; }
    };
  }));
  holder.querySelectorAll("[data-del-releve]").forEach(btn => btn.addEventListener("click", async () => {
    if (!confirm("Supprimer définitivement ce relevé (ex. essai/test) ? Cette action est irréversible et ne peut pas être annulée.")) return;
    btn.disabled = true;
    try {
      await supprimerReleve(btn.dataset.compteurId, btn.dataset.delReleve);
      await load(); // recharge la liste (rafraîchit aussi le "dernier relevé" affiché sur la ligne du compteur) — se re-render déjà toute seule si l'écran est encore la liste
      await chargerEtAfficherHistorique(compteurId);
    } catch (e) {
      window.toast("Erreur : " + (e.message || e));
      btn.disabled = false;
    }
  }));
}

let graphiquesActifs = {}; // conserve les instances Chart.js pour les détruire avant d'en recréer une
let graphiquesStats = {};
let statsReleves = null; // historique complet, tous compteurs — chargé une fois à l'ouverture du tableau de bord
let statsTypeTop = "eau"; // type sélectionné pour le classement des sites les plus consommateurs

// Graphique en bâtons de la consommation mensuelle sur les 12 derniers
// mois — plus parlant qu'une courbe brute des index pour repérer une
// tendance ou un mois anormal. Pour l'électricité, uniquement les 4
// index d'ÉNERGIE (HPSH/HCSH/HPSB/HCSB) : les 4 index de PUISSANCE MAXIMALE
// (120/121/122/123) ne se soustraient pas d'un mois à l'autre de la même
// façon (ce ne sont pas des compteurs cumulatifs de consommation), ils
// restent visibles dans le tableau d'historique mais pas dans ce graphique.
function dessinerGraphiqueHistorique(holder, historique, compteur) {
  const canvas = holder.querySelector(`#cpt-hist-chart-${compteur.id}`);
  const carte = holder.querySelector(`#cpt-hist-chart-card-${compteur.id}`);
  if (canvas && !window.Chart && historique.length >= 2) { window.chargerLib?.("Chart").then(() => { if (document.contains(canvas)) dessinerGraphiqueHistorique(holder, historique, compteur); }).catch(() => {}); }
  if (!canvas || !window.Chart || historique.length < 2) { if (carte) carte.style.display = "none"; return; }
  if (carte) carte.style.display = "block";

  const clesConso = clesIndex(compteur);
  // Palette reprise de l'identité de l'appli (or, sarcelle, rouge,
  // violet) avec un peu de transparence sur le remplissage — plus doux
  // que des aplats purs, tout en gardant un contour net.
  const couleurs = [
    { fill: "rgba(217,178,76,.75)", bord: "#D9B24C" },
    { fill: "rgba(63,182,172,.75)", bord: "#3FB6AC" },
    { fill: "rgba(229,83,61,.75)", bord: "#E5533D" },
    { fill: "rgba(139,124,240,.75)", bord: "#8B7CF0" },
  ];
  const parCle = clesConso.map(cle => consommationMensuelle(historique, cle, 12));
  const labels = parCle[0].map(m => m.label);
  const datasets = clesConso.map((cle, i) => ({
    label: cle === "valeur" ? `Consommation (${uniteValeur(compteur)})` : `${cle} (kWh)`,
    data: parCle[i].map(m => m.valeur),
    backgroundColor: couleurs[i % couleurs.length].fill,
    borderColor: couleurs[i % couleurs.length].bord,
    borderWidth: 1.5,
    borderRadius: 5,
    borderSkipped: false,
    maxBarThickness: 34,
  }));

  const idPrecedent = canvas.dataset.chartId;
  if (idPrecedent && graphiquesActifs[idPrecedent]) { graphiquesActifs[idPrecedent].destroy(); delete graphiquesActifs[idPrecedent]; }
  const chartId = compteur.id + "-" + Date.now();
  canvas.dataset.chartId = chartId;
  graphiquesActifs[chartId] = new window.Chart(canvas.getContext("2d"), {
    type: "bar",
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: clesConso.length > 1, position: "bottom", labels: { color: "#333", boxWidth: 12, boxHeight: 12, padding: 14, font: { size: 12 } } },
        title: { display: true, text: "Consommation par mois — 12 derniers mois", color: "#1a1a1a", font: { size: 14, weight: "700" }, padding: { bottom: 14 } },
        tooltip: { backgroundColor: "#1a1a1a", padding: 10, cornerRadius: 6, titleFont: { size: 12 }, bodyFont: { size: 12 } },
      },
      scales: {
        x: { ticks: { color: "#555", font: { size: 11 } }, grid: { display: false } },
        y: { ticks: { color: "#555", font: { size: 11 } }, beginAtZero: true, grid: { color: "rgba(0,0,0,.06)" } },
      },
    },
  });
}

// Cherche, parmi les équipements déjà définis sur la fiche du dossier de
// site, celui qui correspond le mieux au type de compteur choisi — pour
// pré-remplir automatiquement le nom et reprendre son emplacement déjà
// renseigné là-bas (ex. "Compteurs d'eau généraux" → "sous-sol, local
// technique"). Priorité aux intitulés contenant à la fois "compteur" et
// le mot du type ; à défaut, un intitulé contenant juste le mot du type.
// Met à jour ui.addingNom/addingEmplacement pour le type sélectionné,
// sans écraser une saisie manuelle de l'utilisateur (on ne remplace que
// si le champ est vide ou égal à la précédente suggestion automatique).
function appliquerAutoRemplissage(siteId, type) {
  const sections = ui.sectionsParSite[siteId] || [];
  const match = trouverSectionPourType(sections, type);
  const suggestionNom = match?.titre || "";
  const suggestionEmplacement = match?.emplacement || "";
  if (!ui.addingNom || ui.addingNom === ui.addingAutoNom) ui.addingNom = suggestionNom;
  if (!ui.addingEmplacement || ui.addingEmplacement === ui.addingAutoEmplacement) ui.addingEmplacement = suggestionEmplacement;
  ui.addingAutoNom = suggestionNom;
  ui.addingAutoEmplacement = suggestionEmplacement;
}

// Logement desservi par le compteur (ex. 41) : sert au tri (compteurs
// généraux d'abord, puis logements dans l'ordre 1, 2… 41, 54…) et un même
// logement ne peut pas avoir deux compteurs du même type sur le même site.
const normLogement = (v) => String(v || "").trim().replace(/^(logement|logt|lgt|n°|no)\s*/i, "").trim();
export const cmpCompteursSite = (a, b) => {
  const la = normLogement(a.logement), lb = normLogement(b.logement);
  if (!la !== !lb) return la ? 1 : -1;
  return (la && lb ? la.localeCompare(lb, "fr", { numeric: true }) : 0) || (a.nom || "").localeCompare(b.nom || "", "fr", { numeric: true });
};
function logementDejaPris(siteId, type, logement, saufId) {
  const l = normLogement(logement).toLowerCase(); if (!l) return null;
  return state.compteurs.find(x => x.id !== saufId && x.dossierId === siteId && x.type === type && !x.supprimeLe && normLogement(x.logement).toLowerCase() === l) || null;
}

// PDL (électricité) / PCE (gaz) : identifiant du point de livraison, 14 chiffres.
const libPdl = (type) => type === "elec" ? "PDL" : type === "gaz" ? "PCE" : "N° / référence";
const aidePdl = (type) => type === "elec" ? "14 chiffres — sur la facture ou le Linky (touche +)" : type === "gaz" ? "14 chiffres — sur la facture de gaz" : "optionnel";
const normPdl = (v) => String(v || "").replace(/\s+/g, "");
const fmtPdl = (v) => /^\d{14}$/.test(v || "") ? v.replace(/(\d{4})(\d{4})(\d{4})(\d{2})/, "$1 $2 $3 $4") : (v || "");
function verifPdl(type, v) {
  if (!v || (type !== "elec" && type !== "gaz")) return "";
  return /^\d{14}$/.test(v) ? "" : `Le ${libPdl(type)} doit faire 14 chiffres (${v.length} saisi${v.length > 1 ? "s" : ""}).`;
}

function renderAddForm(site) {
  const suggestions = (ui.sectionsParSite[site.id] || []).map(s => s.titre).filter(Boolean);
  const freq = ui.addingFrequence || "mensuel";
  const type = ui.addingType || "eau";
  const nbIndex = ui.addingNbIndex || 4;
  return `
    <div class="form-card">
      <h4 style="margin:0 0 10px;font-size:14px">Nouveau compteur — ${esc(site.nom)}</h4>
      <div class="form-grid">
        <label>Type
          <select id="cpt-new-type">
            <option value="eau" ${type === "eau" ? "selected" : ""}>💧 Eau</option>
            <option value="gaz" ${type === "gaz" ? "selected" : ""}>🔥 Gaz</option>
            <option value="chauffage" ${type === "chauffage" ? "selected" : ""}>🌡️ Chauffage urbain</option>
            <option value="geothermie" ${type === "geothermie" ? "selected" : ""}>🌍 Géothermie</option>
            <option value="elec" ${type === "elec" ? "selected" : ""}>⚡ Électricité</option>
          </select>
        </label>
        <label>Nom
          <input id="cpt-new-nom" list="cpt-new-nom-list" value="${esc(ui.addingNom || "")}" placeholder="ex. Compteur général, Tableau local technique…" autocomplete="off">
          <datalist id="cpt-new-nom-list">
            ${suggestions.map(s => `<option value="${esc(s)}">`).join("")}
          </datalist>
        </label>
        <label>Emplacement (optionnel)<input id="cpt-new-emplacement" value="${esc(ui.addingEmplacement || "")}" placeholder="ex. sous-sol, local technique…"></label>
        <label>Logement n° <small style="font-weight:400;color:var(--text-dim)">(si le compteur est celui d'un logement)</small><input id="cpt-new-logement" value="${esc(ui.addingLogement || "")}" placeholder="ex. 41" inputmode="numeric"></label>
        <label>${libPdl(type)} <small style="font-weight:400;color:var(--text-dim)">(${aidePdl(type)})</small><input id="cpt-new-pdl" inputmode="numeric" value="${esc(ui.addingPdl || "")}" placeholder="${type === "elec" || type === "gaz" ? "ex. 1234 5678 9012 34" : ""}"></label>
      </div>
      ${type === "elec" ? `
        <div class="form-grid" style="margin-top:10px">
          <label>Nombre d'index de ce compteur
            <select id="cpt-new-nbindex">
              <option value="4" ${nbIndex === 4 ? "selected" : ""}>4 — multi-tarif (120/121/122/123 = HPSH/HCSH/HPSB/HCSB)</option>
              <option value="4j" ${nbIndex === "4j" ? "selected" : ""}>4 — tarif jaune (120/121/122/123 = HPH/HCH/HPE/HCE)</option>
              <option value="1" ${nbIndex === 1 ? "selected" : ""}>1 — compteur de base (un seul index)</option>
              <option value="custom" ${nbIndex === "custom" ? "selected" : ""}>Personnalisé — numéros différents affichés sur ce compteur</option>
            </select>
          </label>
        </div>
        ${nbIndex === "custom" ? renderIndexPersonnalisesHTML("cpt-new", ui.addingIndexPersonnalises) : ""}
        <p class="hint" style="margin:4px 0 0">Certains sites n'ont qu'un simple compteur électrique (1 index), d'autres un tarif Jaune/Vert à 4 index, d'autres des numéros qui ne correspondent à aucune convention connue — choisis "Personnalisé" dans ce cas et indique les numéros affichés sur l'écran du compteur.</p>
      ` : ""}
      ${suggestions.length > 0 ? `<p class="hint" style="margin:6px 0 0">💡 Suggestions de nom reprises des équipements de la fiche de ce dossier de site : ${suggestions.map(esc).join(", ")}</p>` : ""}
      ${ui.addingAutoNom ? `<p class="hint" style="margin:4px 0 0;color:var(--gold)">✓ Nom et emplacement repris automatiquement de "${esc(ui.addingAutoNom)}" (modifiable)</p>` : ""}
      <p style="font-size:12px;font-weight:700;color:var(--text-dim);margin:14px 0 6px">🔁 Fréquence de relevé attendue</p>
      ${frequenceFieldsHTML("cpt-new", freq, ui.addingEcheanceJour || 1, ui.addingEcheanceMois || 1, { debut: 10, fin: 5 })}
      <div style="display:flex;gap:8px;margin-top:10px">
        <button class="add-btn" id="cpt-new-save">💾 Ajouter</button>
        <button class="nav-btn" id="cpt-new-cancel">Annuler</button>
      </div>
      <div id="cpt-new-status" style="font-size:12px;margin-top:8px"></div>
    </div>
  `;
}

// Champs de fréquence, partagés entre le formulaire d'ajout et celui de
// modification (même structure, préfixe d'id différent).
function frequenceFieldsHTML(prefix, frequence, jour, mois, chauffe = {}) {
  return `
    <div class="form-grid">
      <label>Fréquence
        <select id="${prefix}-frequence">
          <option value="mensuel" ${frequence === "mensuel" ? "selected" : ""}>Tous les mois</option>
          <option value="chauffe" ${frequence === "chauffe" ? "selected" : ""}>Tous les mois, pendant la période de chauffe</option>
          <option value="annuel" ${frequence === "annuel" ? "selected" : ""}>Une fois par an, à date fixe</option>
          <option value="demande" ${frequence === "demande" ? "selected" : ""}>Sur demande (pas de relance — relevé en masse lancé par un admin)</option>
        </select>
      </label>
      ${frequence === "annuel" ? `
        <label>Jour de l'échéance<input type="number" min="1" max="31" id="${prefix}-echeance-jour" value="${jour}"></label>
        <label>Mois de l'échéance
          <select id="${prefix}-echeance-mois">
            ${MOIS_LABELS.map((m, i) => `<option value="${i + 1}" ${mois === i + 1 ? "selected" : ""}>${m}</option>`).join("")}
          </select>
        </label>
      ` : ""}
      ${frequence === "chauffe" ? `
        <label>Début de la chauffe
          <select id="${prefix}-chauffe-debut">${MOIS_LABELS.map((m, i) => `<option value="${i + 1}" ${(chauffe.debut || 10) === i + 1 ? "selected" : ""}>${m}</option>`).join("")}</select>
        </label>
        <label>Fin de la chauffe
          <select id="${prefix}-chauffe-fin">${MOIS_LABELS.map((m, i) => `<option value="${i + 1}" ${(chauffe.fin || 5) === i + 1 ? "selected" : ""}>${m}</option>`).join("")}</select>
        </label>
        <p class="hint" style="grid-column:1/-1;margin:0">Relevé de départ à la fin du mois qui précède la chauffe, puis chaque mois (du 27 au 3) jusqu'à la fin de la chauffe. Hors période : pas de relance.</p>
      ` : ""}
    </div>
  `;
}

// Éditeur de lignes "numéro d'index / intitulé" pour un compteur dont
// les index ne suivent aucune convention standard connue (nbIndex ===
// "custom") — l'utilisateur tape lui-même ce qui est réellement affiché
// sur l'écran du compteur, plutôt que de deviner une convention qui
// pourrait être fausse pour ce modèle/marque particulier.
function renderIndexPersonnalisesHTML(prefix, liste) {
  const lignes = liste && liste.length > 0 ? liste : [{ cle: "", label: "" }];
  return `
    <div style="margin-top:8px">
      <p class="hint" style="margin:0 0 6px">Numéro(s) affiché(s) sur l'écran de ce compteur (ex. 170) et intitulé s'il y en a un (sinon laisser vide).</p>
      ${lignes.map((l, i) => `
        <div style="display:flex;gap:8px;margin-bottom:6px;align-items:center">
          <input data-idx-cle="${prefix}-${i}" placeholder="ex. 170" value="${esc(l.cle || '')}" style="max-width:100px">
          <input data-idx-label="${prefix}-${i}" placeholder="Intitulé (optionnel)" value="${esc(l.label || '')}" style="flex:1">
          <button type="button" class="del-btn" data-idx-del="${prefix}-${i}">🗑️</button>
        </div>
      `).join("")}
      <button type="button" class="nav-btn" data-idx-add="${prefix}" style="font-size:12px">➕ Ajouter un index</button>
    </div>
  `;
}

// Rattache les écouteurs de l'éditeur ci-dessus. `liste` doit être le
// tableau vivant (référence mutable) porté par l'état de l'appelant —
// ui.addingIndexPersonnalises pour l'ajout, c.indexPersonnalises pour
// la modification — pour que les lignes tapées survivent au re-rendu.
function attacherIndexPersonnalisesListeners(prefix, getListe, onChange) {
  mountedContainer.querySelectorAll(`[data-idx-cle^="${prefix}-"]`).forEach(inp => inp.addEventListener("input", () => {
    const i = parseInt(inp.dataset.idxCle.slice(prefix.length + 1), 10);
    getListe()[i].cle = inp.value;
  }));
  mountedContainer.querySelectorAll(`[data-idx-label^="${prefix}-"]`).forEach(inp => inp.addEventListener("input", () => {
    const i = parseInt(inp.dataset.idxLabel.slice(prefix.length + 1), 10);
    getListe()[i].label = inp.value;
  }));
  mountedContainer.querySelectorAll(`[data-idx-del^="${prefix}-"]`).forEach(btn => btn.addEventListener("click", () => {
    const i = parseInt(btn.dataset.idxDel.slice(prefix.length + 1), 10);
    getListe().splice(i, 1);
    onChange();
  }));
  const addBtn = mountedContainer.querySelector(`[data-idx-add="${prefix}"]`);
  addBtn?.addEventListener("click", () => {
    getListe().push({ cle: "", label: "" });
    onChange();
  });
}

function renderEditForm(c) {
  return `
    <div class="form-card" style="margin-top:10px;background:var(--panel-alt)">
      <h4 style="margin:0 0 10px;font-size:14px">Modifier — ${esc(c.nom)}</h4>
      <div class="form-grid">
        <label>Nom<input id="cpt-edit-nom" value="${esc(c.nom)}"></label>
        <label>Emplacement (optionnel)<input id="cpt-edit-emplacement" value="${esc(c.emplacement || '')}"></label>
        <label>Logement n° <small style="font-weight:400;color:var(--text-dim)">(si le compteur est celui d'un logement)</small><input id="cpt-edit-logement" value="${esc(c.logement || "")}" placeholder="ex. 41" inputmode="numeric"></label>
        <label>${libPdl(c.type)} <small style="font-weight:400;color:var(--text-dim)">(${aidePdl(c.type)})</small><input id="cpt-edit-pdl" inputmode="numeric" value="${esc(fmtPdl(c.pdl || ''))}"></label>
      </div>
      ${c.type === "elec" ? `
        <div class="form-grid" style="margin-top:10px">
          <label>Nombre d'index de ce compteur
            <select id="cpt-edit-nbindex">
              <option value="4" ${(c.nbIndex || 4) === 4 && c.conventionIndex !== "jaune" ? "selected" : ""}>4 — multi-tarif (120/121/122/123 = HPSH/HCSH/HPSB/HCSB)</option>
              <option value="4j" ${(c.nbIndex || 4) === 4 && c.conventionIndex === "jaune" ? "selected" : ""}>4 — tarif jaune (120/121/122/123 = HPH/HCH/HPE/HCE)</option>
              <option value="1" ${(c.nbIndex || 4) === 1 ? "selected" : ""}>1 — compteur de base (un seul index)</option>
              <option value="custom" ${c.nbIndex === "custom" ? "selected" : ""}>Personnalisé — numéros différents affichés sur ce compteur</option>
            </select>
          </label>
        </div>
        ${c.nbIndex === "custom" ? renderIndexPersonnalisesHTML("cpt-edit", c.indexPersonnalises) : ""}
      ` : ""}
      <p style="font-size:12px;font-weight:700;color:var(--text-dim);margin:14px 0 6px">🔁 Fréquence de relevé attendue</p>
      ${frequenceFieldsHTML("cpt-edit", c.frequence || "mensuel", c.echeanceJour || 1, c.echeanceMois || 1, { debut: c.chauffeDebut, fin: c.chauffeFin })}
      <div style="display:flex;gap:8px;margin-top:10px">
        <button class="add-btn" id="cpt-edit-save" data-id="${c.id}">💾 Enregistrer</button>
        <button class="nav-btn" id="cpt-edit-cancel">Annuler</button>
      </div>
      <div id="cpt-edit-status" style="font-size:12px;margin-top:8px"></div>
    </div>
  `;
}

function attachEditFormListeners() {
  const freqSelect = document.getElementById("cpt-edit-frequence");
  if (!freqSelect) return;
  const c = state.compteurs.find(x => x.id === ui.editingCompteurId);
  freqSelect.addEventListener("change", (e) => {
    c.frequence = e.target.value; // reflet local le temps du re-render, pas encore enregistré
    render();
  });
  document.getElementById("cpt-edit-nbindex")?.addEventListener("change", (e) => {
    c.nbIndex = e.target.value === "custom" ? "custom" : parseInt(e.target.value, 10);
    c.conventionIndex = e.target.value === "4j" ? "jaune" : "";
    if (c.nbIndex === "custom" && (!c.indexPersonnalises || c.indexPersonnalises.length === 0)) c.indexPersonnalises = [{ cle: "", label: "" }];
    render();
  });
  if (c.nbIndex === "custom") {
    attacherIndexPersonnalisesListeners("cpt-edit", () => c.indexPersonnalises, render);
  }
  document.getElementById("cpt-edit-cancel").addEventListener("click", () => { ui.editingCompteurId = null; render(); });
  document.getElementById("cpt-edit-save").addEventListener("click", async () => {
    const statusEl = document.getElementById("cpt-edit-status");
    const nom = document.getElementById("cpt-edit-nom").value.trim();
    const emplacement = document.getElementById("cpt-edit-emplacement").value.trim();
    const frequence = document.getElementById("cpt-edit-frequence").value;
    const logement = normLogement(document.getElementById("cpt-edit-logement")?.value);
    const doublonLgt = logementDejaPris(c.dossierId, c.type, logement, c.id);
    if (doublonLgt) { statusEl.innerHTML = `<span style="color:var(--red)">Le logement ${esc(logement)} a déjà un compteur de ce type sur ce site (« ${esc(doublonLgt.nom)} »).</span>`; return; }
    const pdl = normPdl(document.getElementById("cpt-edit-pdl")?.value);
    const errPdl = verifPdl(c.type, pdl);
    if (errPdl) { statusEl.innerHTML = `<span style="color:var(--red)">${esc(errPdl)}</span>`; return; }
    const patch = { nom: nom || c.nom, emplacement, frequence, pdl, logement };
    if (c.type === "elec") {
      const nbIndexVal = document.getElementById("cpt-edit-nbindex")?.value;
      patch.nbIndex = nbIndexVal === "custom" ? "custom" : (parseInt(nbIndexVal, 10) || 4);
      patch.conventionIndex = nbIndexVal === "4j" ? "jaune" : "";
      if (patch.nbIndex === "custom") {
        patch.indexPersonnalises = (c.indexPersonnalises || []).map(l => ({ cle: (l.cle || "").trim(), label: (l.label || "").trim() })).filter(l => l.cle);
        if (patch.indexPersonnalises.length === 0) { statusEl.innerHTML = `<span style="color:var(--red)">Indique au moins un numéro d'index.</span>`; return; }
      }
    }
    // Modifier l'emplacement à la main = ne plus vouloir qu'il soit
    // écrasé automatiquement plus tard (voir synchroniserEmplacementsCompteurs()).
    if (emplacement !== (c.emplacement || "")) patch.emplacementAuto = false;
    if (frequence === "annuel") {
      patch.echeanceJour = parseInt(document.getElementById("cpt-edit-echeance-jour").value, 10) || 1;
      patch.echeanceMois = parseInt(document.getElementById("cpt-edit-echeance-mois").value, 10) || 1;
    }
    if (frequence === "chauffe") {
      patch.chauffeDebut = parseInt(document.getElementById("cpt-edit-chauffe-debut").value, 10) || 10;
      patch.chauffeFin = parseInt(document.getElementById("cpt-edit-chauffe-fin").value, 10) || 5;
    }
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Enregistrement…</span>`;
    try {
      await modifierCompteur(c.id, patch);
      ui.editingCompteurId = null;
      await load();
    } catch (e) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(e.message || String(e))}</span>`;
    }
  });
}

function attachAddFormListeners() {
  const typeSelect = document.getElementById("cpt-new-type");
  if (!typeSelect) return;
  document.getElementById("cpt-new-nom").addEventListener("input", (e) => { ui.addingNom = e.target.value; });
  document.getElementById("cpt-new-emplacement").addEventListener("input", (e) => { ui.addingEmplacement = e.target.value; });
  document.getElementById("cpt-new-pdl")?.addEventListener("input", (e) => { ui.addingPdl = e.target.value; });
  document.getElementById("cpt-new-logement")?.addEventListener("input", (e) => { ui.addingLogement = e.target.value; });
  typeSelect.addEventListener("change", (e) => {
    // Capture la saisie actuelle avant de changer de type, pour ne rien
    // perdre si l'utilisateur avait déjà modifié le nom/emplacement.
    ui.addingNom = document.getElementById("cpt-new-nom").value;
    ui.addingEmplacement = document.getElementById("cpt-new-emplacement").value;
    ui.addingType = e.target.value;
    appliquerAutoRemplissage(ui.addingSiteId, ui.addingType);
    render();
  });
  document.getElementById("cpt-new-nbindex")?.addEventListener("change", (e) => {
    ui.addingNbIndex = e.target.value === "custom" ? "custom" : e.target.value === "4j" ? "4j" : parseInt(e.target.value, 10);
    if (ui.addingNbIndex === "custom" && !ui.addingIndexPersonnalises) ui.addingIndexPersonnalises = [{ cle: "", label: "" }];
    render();
  });
  if (ui.addingNbIndex === "custom") {
    attacherIndexPersonnalisesListeners("cpt-new", () => ui.addingIndexPersonnalises, render);
  }
  document.getElementById("cpt-new-frequence").addEventListener("change", (e) => {
    ui.addingNom = document.getElementById("cpt-new-nom").value;
    ui.addingEmplacement = document.getElementById("cpt-new-emplacement").value;
    ui.addingFrequence = e.target.value;
    ui.addingEcheanceJour = parseInt(document.getElementById("cpt-new-echeance-jour")?.value, 10) || ui.addingEcheanceJour || 1;
    ui.addingEcheanceMois = parseInt(document.getElementById("cpt-new-echeance-mois")?.value, 10) || ui.addingEcheanceMois || 1;
    render();
  });
  document.getElementById("cpt-new-cancel").addEventListener("click", () => { ui.addingSiteId = null; render(); });
  document.getElementById("cpt-new-save").addEventListener("click", async () => {
    const statusEl = document.getElementById("cpt-new-status");
    const site = state.sites.find(s => s.id === ui.addingSiteId);
    const type = document.getElementById("cpt-new-type").value;
    const nomInput = document.getElementById("cpt-new-nom").value.trim();
    const emplacement = document.getElementById("cpt-new-emplacement").value.trim();
    const frequence = document.getElementById("cpt-new-frequence").value;
    const compteur = nouveauCompteur(type);
    const logement = normLogement(document.getElementById("cpt-new-logement")?.value);
    const doublonLgt = logementDejaPris(site.id, type, logement, null);
    if (doublonLgt) { statusEl.innerHTML = `<span style="color:var(--red)">Le logement ${esc(logement)} a déjà un compteur de ce type sur ce site (« ${esc(doublonLgt.nom)} »).</span>`; return; }
    if (logement) compteur.logement = logement;
    const pdl = normPdl(document.getElementById("cpt-new-pdl")?.value);
    const errPdl = verifPdl(type, pdl);
    if (errPdl) { statusEl.innerHTML = `<span style="color:var(--red)">${esc(errPdl)}</span>`; return; }
    if (pdl) compteur.pdl = pdl;
    if (nomInput) compteur.nom = nomInput;
    compteur.emplacement = emplacement;
    if (type === "elec") {
      const nbIndexVal = document.getElementById("cpt-new-nbindex")?.value;
      compteur.nbIndex = nbIndexVal === "custom" ? "custom" : (parseInt(nbIndexVal, 10) || 4);
      compteur.conventionIndex = nbIndexVal === "4j" ? "jaune" : "";
      if (compteur.nbIndex === "custom") {
        compteur.indexPersonnalises = (ui.addingIndexPersonnalises || []).map(l => ({ cle: (l.cle || "").trim(), label: (l.label || "").trim() })).filter(l => l.cle);
        if (compteur.indexPersonnalises.length === 0) { statusEl.innerHTML = `<span style="color:var(--red)">Indique au moins un numéro d'index.</span>`; return; }
      }
    }
    // Reste "automatique" (suivra les futures modifications de la fiche du
    // dossier de site) tant que l'utilisateur n'a pas tapé autre chose que
    // la suggestion proposée — voir synchroniserEmplacementsCompteurs().
    compteur.emplacementAuto = !emplacement || emplacement === (ui.addingAutoEmplacement || "");
    compteur.frequence = frequence;
    if (frequence === "annuel") {
      compteur.echeanceJour = parseInt(document.getElementById("cpt-new-echeance-jour").value, 10) || 1;
      compteur.echeanceMois = parseInt(document.getElementById("cpt-new-echeance-mois").value, 10) || 1;
    }
    if (frequence === "chauffe") {
      compteur.chauffeDebut = parseInt(document.getElementById("cpt-new-chauffe-debut").value, 10) || 10;
      compteur.chauffeFin = parseInt(document.getElementById("cpt-new-chauffe-fin").value, 10) || 5;
    }
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Ajout…</span>`;
    try {
      await creerCompteur(site.id, site.nom, compteur);
      creerSectionDossierPourCompteur(site.id, type, compteur.nom).catch(e => console.error("Ajout équipement dossier de site échoué :", e));
      ui.addingSiteId = null;
      ui.addingFrequence = null; ui.addingEcheanceJour = null; ui.addingEcheanceMois = null; ui.addingNbIndex = null;
      ui.addingNom = null; ui.addingEmplacement = null; ui.addingAutoNom = null; ui.addingAutoEmplacement = null; ui.addingPdl = null; ui.addingLogement = null;
      ui.addingIndexPersonnalises = null;
      await load();
    } catch (e) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(e.message || String(e))}</span>`;
    }
  });
}

// =================================================================
// =================================================================
// Bloc(s) photo — une photo par index relevé (4 pour l'élec, 1 pour
// eau/gaz) : un tableau multi-tarif n'affiche souvent qu'un seul index
// à la fois à l'écran, d'où une photo dédiée par index plutôt qu'une
// photo unique pour tout le compteur.
// =================================================================
function labelPourCle(compteur, cle) {
  if (cle === "valeur") return "Photo du compteur";
  const lbl = libelleIndex(compteur, cle);
  return lbl ? `${cle} — ${lbl}` : cle;
}

function photosBlockHTML(prefix, compteur, photos, optionnel = false, cles = null) {
  return (cles || clesIndex(compteur)).map(cle => {
    const photo = photos[cle];
    return `
      <div style="margin-bottom:12px">
        <label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px">${esc(labelPourCle(compteur, cle))}${photo ? ' <span style="color:var(--gold)">✓</span>' : optionnel ? ' <span style="color:var(--text-dim)">(optionnelle)</span>' : ' <span style="color:var(--red)">(obligatoire)</span>'}</label>
        ${photo ? `
          <div style="position:relative;width:fit-content">
            <img ${photo.itemId ? `data-resolve-photo="${esc(photo.itemId)}"` : `src="${esc(photo.previewUrl || photo.url)}"`} alt="" style="width:90px;height:90px;object-fit:cover;border-radius:8px;border:1px solid var(--border)" onerror="this.style.opacity=0.3">
            <button data-del-photo="${cle}" class="${prefix}-del-photo" style="position:absolute;top:-6px;right:-6px;background:var(--red);color:#fff;border:none;border-radius:50%;width:20px;height:20px;font-size:11px;cursor:pointer;line-height:1">✕</button>
          </div>
        ` : `
          <button data-photo-btn="${cle}" class="nav-btn ${prefix}-photo-btn">📷 Prendre une photo</button>
        `}
      </div>
    `;
  }).join("") + `<input type="file" accept="image/*" capture="environment" class="${prefix}-photo-input" style="display:none">`
    + `<span class="${prefix}-photo-status" style="font-size:12px"></span>`;
}

// Attache les écouteurs du bloc photo ci-dessus. La photo est capturée
// et gardée EN MÉMOIRE (fichier + aperçu local) sans jamais tenter de
// l'envoyer à ce stade — l'envoi n'a lieu qu'au moment d'enregistrer le
// relevé (voir plus bas), ce qui permet de prendre une photo même sans
// réseau. `photos` est l'objet mutable dans lequel les fichiers pris sont
// stockés (une entrée par clé d'index) ; `onChange` est appelée après
// chaque prise/suppression pour re-render l'écran.
function wirePhotosBlock(prefix, compteur, photos, onChange) {
  const root = mountedContainer;
  const fileInput = root.querySelector(`.${prefix}-photo-input`);

  root.querySelectorAll(`[data-del-photo].${prefix}-del-photo`).forEach(btn => {
    btn.addEventListener("click", () => {
      const p = photos[btn.dataset.delPhoto];
      if (p?.previewUrl) URL.revokeObjectURL(p.previewUrl);
      delete photos[btn.dataset.delPhoto];
      onChange();
    });
  });
  root.querySelectorAll(`.${prefix}-photo-btn`).forEach(btn => {
    btn.addEventListener("click", () => {
      fileInput.dataset.cle = btn.dataset.photoBtn;
      fileInput.click();
    });
  });
  fileInput?.addEventListener("change", async (e) => {
    const brut = e.target.files[0];
    e.target.value = ""; // permet de reprendre une photo identique
    if (!brut) return;
    const cle = e.target.dataset.cle;
    const statut = root.querySelector(`.${prefix}-photo-status`);
    if (statut) statut.textContent = "⏳ Préparation de la photo…";
    const file = await compresserPhoto(brut);
    const photo = { file, previewUrl: URL.createObjectURL(file) };
    // Envoi lancé tout de suite, en arrière-plan : au moment d'enregistrer, la photo est déjà partie.
    photo.envoi = envoyerUnePhoto(compteur, cle, file);
    photo.envoi.catch(() => {}); // en cas d'échec, l'enregistrement la renverra (ou la mettra en file d'attente)
    photos[cle] = photo;
    onChange();
  });
}

// Réduit la photo (≈ 1600 px, JPEG) : 4 à 8 Mo → ~300 Ko, chiffres toujours lisibles.
async function compresserPhoto(file) {
  try {
    if (!file.type.startsWith("image/") || file.size < 600 * 1024) return file;
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    const blob = await new Promise(ok => c.toBlob(ok, "image/jpeg", 0.85));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], (file.name || "photo").replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg", lastModified: Date.now() });
  } catch (e) { console.warn("Compression photo impossible, envoi de l'original :", e); return file; }
}

let jetonEnCours = null;
async function envoyerUnePhoto(compteur, cle, file, token = null) {
  const t = token || await (jetonEnCours ||= getAccessToken().finally(() => setTimeout(() => { jetonEnCours = null; }, 60000)));
  const sousDossier = cle === "valeur" ? compteur.nom : `${compteur.nom} (${cle})`;
  const { url, itemId, isImage, name } = await uploadToDrive(file, t, [compteur.dossierNom, "Relevé de compteur", sousDossier], DOSSIERS_ROOT_FOLDER);
  return { url, itemId, isImage, name };
}

// Un superviseur/admin peut valider un relevé sans toutes les photos —
// utile pour compléter le fichier avec d'anciens relevés (pas de photo
// disponible a posteriori). Un technicien doit toujours fournir toutes
// les photos requises.
function photosCompletes(compteur, photos, user) {
  if (peutAntidater(user)) return true;
  return clesIndex(compteur).every(cle => photos[cle]);
}

// Envoie toutes les photos capturées (fichiers en mémoire) vers
// SharePoint et renvoie l'objet `photos` final (avec itemId/url réels),
// prêt pour enregistrerReleve(). Lève une erreur si un envoi échoue —
// à l'appelant de distinguer une coupure réseau (mise en file d'attente,
// voir offline-queue.js) d'une autre erreur.
async function envoyerToutesLesPhotos(compteur, photos) {
  const token = await getAccessToken(); // un seul jeton pour tous les envois de ce relevé
  const resultat = {};
  // En parallèle ; une photo déjà partie en arrière-plan n'est pas renvoyée.
  await Promise.all(Object.entries(photos).map(async ([cle, photo]) => {
    if (photo.itemId) { resultat[cle] = photo; return; } // déjà envoyée (repli après échec partiel)
    const deja = photo.envoi ? await photo.envoi.catch(() => null) : null;
    resultat[cle] = deja || await envoyerUnePhoto(compteur, cle, photo.file, token);
    if (!deja) photo.envoi = Promise.resolve(resultat[cle]);
  }));
  return resultat;
}

// Vérifie les anomalies avant enregistrement (baisse impossible, hausse
// anormale par rapport à l'historique récent) et demande confirmation à
// l'utilisateur le cas échéant. Renvoie true si l'enregistrement peut se
// poursuivre (aucune anomalie, ou l'utilisateur a confirmé malgré tout).
let derniereAnomalie = [];
async function confirmerMalgreAnomalies(compteur, valeurs) {
  let historiqueRecent = [];
  try { historiqueRecent = (await listerHistoriqueCompteur(compteur.id)).slice(0, 6); } catch (e) { /* si l'historique n'est pas joignable, on ignore juste la verification statistique */ }
  const anomalies = detecterAnomalies(compteur, valeurs, historiqueRecent);
  derniereAnomalie = anomalies;
  if (anomalies.length === 0) return true;
  // Jamais bloquant : un relevé précédent mal saisi ne doit pas empêcher
  // d'enregistrer le bon. Le relevé est marqué « à vérifier » pour le responsable.
  const prec = compteur.dernierReleve;
  return window.confirmDialog(`${anomalies.join("\n\n")}${prec?.at ? `\n\nRelevé précédent : ${new Date(prec.at).toLocaleDateString("fr-FR")}${prec.releveParNom ? ` par ${prec.releveParNom}` : ""}.` : ""}\n\nSi tu es sûr de ton chiffre (le relevé précédent était peut-être faux), valide : le responsable sera prévenu et vérifiera.`,
    { titre: "⚠️ Ce relevé ne colle pas avec le précédent", texteValider: "✓ Je suis sûr, valider", texteAnnuler: "Corriger ma saisie" });
}

// Tente d'envoyer les photos puis d'enregistrer le relevé. En cas
// d'échec RÉSEAU (pas d'autre type d'erreur), met tout le relevé en
// file d'attente locale (voir offline-queue.js) au lieu de faire
// échouer l'opération — l'utilisateur peut continuer son travail, la
// synchronisation se fera automatiquement au retour de connexion.
// Renvoie { statut: "envoye" | "en_attente" }, ou lève une erreur pour
// tout autre problème (droits, etc.).
async function finaliserEnregistrementReleve(compteur, valeurs, photos, dateAntidatee, illisibles = {}) {
  try {
    const photosEnvoyees = await envoyerToutesLesPhotos(compteur, photos);
    await enregistrerReleve(compteur, valeurs, photosEnvoyees, mountedUser, dateAntidatee, illisibles, derniereAnomalie);
    return { statut: "envoye" };
  } catch (e) {
    if (!estErreurReseau(e)) throw e;
    const photosFiles = {};
    for (const [cle, photo] of Object.entries(photos)) photosFiles[cle] = photo.file;
    await enqueuePendingReleve({ compteur, valeurs, photosFiles, user: mountedUser, dateAntidatee, illisibles });
    return { statut: "en_attente" };
  }
}

// Rejoue un relevé mis en file d'attente (voir demarrerSyncAuto ci-
// dessous) — reconstruit un objet "photos" à partir des fichiers
// conservés, puis suit exactement le même chemin que l'enregistrement
// normal.
async function traiterReleveEnAttente(entry) {
  const photos = {};
  for (const [cle, file] of Object.entries(entry.photosFiles)) photos[cle] = { file };
  const photosEnvoyees = await envoyerToutesLesPhotos(entry.compteur, photos);
  await enregistrerReleve(entry.compteur, entry.valeurs, photosEnvoyees, entry.user, entry.dateAntidatee, entry.illisibles || {});
}

// =================================================================
// Écran de relevé (un seul compteur) — atteint par le bouton "Relever"
// ou par un QR scanné hors appli
// =================================================================
// =================================================================
// Tableau de bord — vue d'ensemble tous compteurs/sites confondus :
// à jour vs en retard, répartition par type/association, évolution de
// consommation mensuelle par type, sites les plus consommateurs.
// =================================================================
const COULEURS_CPT = ["#D9B24C", "#3FB6AC", "#8B7CF0", "#E5533D", "#6FA8DC", "#B5C99A"];

function detruireGraphiquesStats() {
  Object.values(graphiquesStats).forEach(c => c.destroy());
  graphiquesStats = {};
}

async function renderSchemaCompteurs() {
  mountedContainer.innerHTML = `<div class="stack"><p class="hint">⏳ Chargement des compteurs…</p></div>`;
  if (!statsReleves) {
    try { statsReleves = (await listerTousLesReleves()).filter(r => r.decision?.statut !== "refuse"); }
    catch (e) { mountedContainer.innerHTML = `<div class="stack"><p class="hint" style="color:var(--red)">❌ ${esc(e.message || String(e))}</p></div>`; return; }
  }
  if (ui.screen !== "schema") return;
  const { renderSchema } = await import("./compteurs-schema.js");
  renderSchema(mountedContainer, {
    compteurs: state.compteurs, releves: statsReleves, sites: state.sites, associations: state.associations || [], peutModifier: isEditorUser(mountedUser),
    onRetour: () => { ui.screen = "liste"; render(); },
    onOuvrirSite: (id) => { ui.screen = "liste"; ui.siteSelectionne = id; ui.focusSiteId = id; render(); },
  });
}

async function renderStats() {
  detruireGraphiquesStats();
  mountedContainer.innerHTML = `<div class="stack"><button class="nav-btn" id="cpt-stats-retour">← Retour</button><p class="hint">⏳ Chargement de l'historique complet…</p></div>`;
  document.getElementById("cpt-stats-retour").addEventListener("click", () => { ui.screen = "liste"; render(); });

  if (!statsReleves) {
    try { statsReleves = (await listerTousLesReleves()).filter(r => r.decision?.statut !== "refuse"); }
    catch (e) { mountedContainer.innerHTML = `<div class="stack"><p class="hint" style="color:var(--red)">❌ ${esc(e.message || String(e))}</p></div>`; return; }
  }
  if (ui.screen !== "stats") return; // l'utilisateur a changé d'écran pendant le chargement

  // Pilotage énergie (voir compteurs-dashboard.js).
  renderPilotage(mountedContainer, {
    compteurs: state.compteurs, sites: state.sites, associations: state.associations || [], releves: statsReleves,
    onRetour: () => { ui.screen = "liste"; render(); },
    onRelever: (id) => ouvrirReleve(id, null),
    onOuvrirSite: (id) => { ui.screen = "liste"; ui.siteSelectionne = id; ui.focusSiteId = id; render(); },
  });
}

// Relevés à valider (Super Admin) : relevés douteux + index correcteur (compteurs-validation.js).
async function renderValidationEcran() {
  mountedContainer.innerHTML = `<div class="stack"><button class="nav-btn" id="cpt-rv-retour">← Retour</button><p class="hint">⏳ Analyse des relevés…</p></div>`;
  document.getElementById("cpt-rv-retour").addEventListener("click", () => { ui.screen = "liste"; render(); });
  let mod, rel;
  try { [mod, rel] = await Promise.all([import("./compteurs-validation.js"), listerTousLesReleves()]); }
  catch (e) { mountedContainer.innerHTML = `<div class="stack"><p class="hint" style="color:var(--red)">❌ ${esc(e.message || String(e))}</p></div>`; return; }
  if (ui.screen !== "validation") return;
  rel = rel.map(r => ({ ...r }));
  mod.renderValidation(mountedContainer, {
    compteurs: state.compteurs, sites: state.sites, releves: rel, resolvePhotos,
    onRetour: () => { ui.screen = "liste"; statsReleves = null; render(); },
    onCorriger: (c, r, valeurs) => modifierReleve(c.id, r, valeurs, r.createdAt, mountedUser, r.illisibles || {}, { decision: { statut: "corrige", le: Date.now(), par: mountedUser?.nom || mountedUser?.email || "" } }),
    onDecider: (c, r, statut) => deciderReleve(c.id, r, statut, mountedUser),
  });
}

// 🗺️ Plans des réseaux (voir compteurs-plan.js, aussi sur le lien de consultation).
let etatPlans = null;
async function renderPlansEcran() {
  mountedContainer.innerHTML = `<div class="stack"><button class="nav-btn" id="cpt-pl-retour">← Retour</button><p class="hint">⏳ Chargement des relevés…</p></div>`;
  document.getElementById("cpt-pl-retour").addEventListener("click", () => { ui.screen = "liste"; render(); });
  let mod;
  try {
    [mod] = await Promise.all([import("./compteurs-plan.js"), statsReleves ? null : listerTousLesReleves().then(r => { statsReleves = r.filter(x => x.decision?.statut !== "refuse"); })]);
  } catch (e) { mountedContainer.innerHTML = `<div class="stack"><p class="hint" style="color:var(--red)">❌ ${esc(e.message || String(e))}</p></div>`; return; }
  if (ui.screen !== "plans") return;
  const o = { compteurs: state.compteurs, sites: state.sites, releves: statsReleves, etat: etatPlans, onRetour: () => { ui.screen = "liste"; render(); } };
  mod.renderPlanReseaux(mountedContainer, o);
  etatPlans = o.etat;
}

// ⚡ Vue rapide : tous les compteurs × mois (voir compteurs-vue-rapide.js, aussi sur le lien de consultation).
let etatVueRapide = null;
async function renderVueRapideEcran() {
  mountedContainer.innerHTML = `<div class="stack"><button class="nav-btn" id="cpt-vr-retour">← Retour</button><p class="hint">⏳ Chargement des relevés…</p></div>`;
  document.getElementById("cpt-vr-retour").addEventListener("click", () => { ui.screen = "liste"; render(); });
  let mod;
  try {
    [mod] = await Promise.all([import("./compteurs-vue-rapide.js"), statsReleves ? null : listerTousLesReleves().then(r => { statsReleves = r.filter(x => x.decision?.statut !== "refuse"); })]);
  } catch (e) { mountedContainer.innerHTML = `<div class="stack"><p class="hint" style="color:var(--red)">❌ ${esc(e.message || String(e))}</p></div>`; return; }
  if (ui.screen !== "vue-rapide") return;
  const o = { compteurs: state.compteurs, sites: state.sites, releves: statsReleves, etat: etatVueRapide, onRetour: () => { ui.screen = "liste"; render(); } };
  mod.renderVueRapide(mountedContainer, o);
  etatVueRapide = o.etat;
}

// Rapport énergie & fluides (voir compteurs-rapport.js, chargé à la demande).
async function renderRapportEnergieEcran() {
  mountedContainer.innerHTML = `<div class="stack"><button class="nav-btn" id="cpt-re-retour">← Retour</button><p class="hint">⏳ Chargement des relevés…</p></div>`;
  document.getElementById("cpt-re-retour").addEventListener("click", () => { ui.screen = "liste"; render(); });
  let mod;
  try {
    [mod] = await Promise.all([import("./compteurs-rapport.js"), statsReleves ? null : listerTousLesReleves().then(r => { statsReleves = r.filter(x => x.decision?.statut !== "refuse"); })]);
  } catch (e) { mountedContainer.innerHTML = `<div class="stack"><p class="hint" style="color:var(--red)">❌ ${esc(e.message || String(e))}</p></div>`; return; }
  if (ui.screen !== "rapport-energie") return;
  mod.renderRapportEnergie(mountedContainer, {
    compteurs: state.compteurs, sites: state.sites, releves: statsReleves,
    peutModifier: isEditorUser(mountedUser), utilisateur: mountedUser?.nom || mountedUser?.email || "",
    onRetour: () => { ui.screen = "liste"; render(); },
  });
}

async function ouvrirReleve(compteurId, retourSiteId) {
  // Profil "Lecture" (Paramètres > Utilisateurs > Gérer l'accès, tuile
  // Relevé compteur) : peut consulter les sites/compteurs mais pas
  // enregistrer un relevé — on bloque dès l'ouverture du formulaire plutôt
  // que de la laisser saisir pour échouer à l'enregistrement.
  if (mountedUser?.lectureSeule) { window.toast("Accès en lecture seule : tu ne peux pas enregistrer de relevé."); return; }
  const compteur = state.compteurs.find(c => c.id === compteurId) || await getCompteurUnique(compteurId);
  if (!compteur) { window.toast("Compteur introuvable (peut-être supprimé)."); return; }
  ui.screen = "releve";
  ui.releveCompteurId = compteurId;
  ui.releveRetourSiteId = retourSiteId;
  ui.releveEnCours = { compteur, valeurs: {}, photos: {}, illisibles: {} };
  render();
}

function renderReleve() {
  const { compteur, valeurs, photos, illisibles } = ui.releveEnCours;
  const complet = photosCompletes(compteur, photos, mountedUser);
  // Compteur à plusieurs index (élec 4 index) : un index à la fois → valeur + photo → suivant.
  const toutes = clesIndex(compteur), multi = toutes.length > 1;
  const etape = multi ? Math.min(ui.releveEnCours.etape || 0, toutes.length - 1) : 0;
  const clesEtape = multi ? [toutes[etape]] : toutes;
  const derniere = !multi || etape === toutes.length - 1;
  const etapeOk = (k) => (illisibles[k] || (valeurs[k] !== undefined && valeurs[k] !== "")) && (photos[k] || peutAntidater(mountedUser));
  const blocEtape = (k) => {
    const ph = photos[k];
    return `<div style="font-weight:700;margin:0 0 6px">Index ${etape + 1}/${toutes.length} · ${esc(k)}${libelleIndex(compteur, k) ? ` <span style="color:var(--text-dim);font-weight:400;font-size:13px">${esc(libelleIndex(compteur, k))}</span>` : ""}</div>
      <div style="display:flex;gap:8px;align-items:stretch">
        <input type="number" inputmode="decimal" enterkeyhint="next" min="0" step="0.01" id="cpt-r-${k}" value="${valeurs[k] ?? ""}" placeholder="kWh" ${illisibles[k] ? "disabled" : ""} style="flex:1;min-width:0;font-size:20px;margin:0">
        ${ph ? `<div style="position:relative;flex:0 0 64px">
            <img ${ph.itemId ? `data-resolve-photo="${esc(ph.itemId)}"` : `src="${esc(ph.previewUrl || ph.url)}"`} alt="" style="width:64px;height:100%;min-height:52px;object-fit:cover;border-radius:10px;border:2px solid #1baf7a">
            <button type="button" data-del-photo="${k}" class="cpt-r-del-photo" style="position:absolute;top:-7px;right:-7px;background:var(--red);color:#fff;border:none;border-radius:50%;width:22px;height:22px;font-size:12px;line-height:1">✕</button></div>`
          : `<button type="button" data-photo-btn="${k}" class="add-btn cpt-r-photo-btn" style="flex:0 0 auto;margin:0;padding:0 16px;font-size:15px;white-space:nowrap">📷 Photo</button>`}
      </div>
      <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-dim);margin:8px 0 0;width:auto;font-weight:400">
        <input type="checkbox" data-illisible="${k}" ${illisibles[k] ? "checked" : ""} style="width:16px;height:16px;margin:0;accent-color:var(--gold)"> 🌫️ Illisible
      </label>
      <input type="file" accept="image/*" capture="environment" class="cpt-r-photo-input" style="display:none"><span class="cpt-r-photo-status" style="font-size:12px;display:block"></span>`;
  };
  const champs = multi
    ? ""
    : `<label>Valeur relevée<input type="number" inputmode="decimal" min="0" step="0.001" id="cpt-r-valeur" value="${valeurs.valeur ?? ""}" placeholder="${uniteValeur(compteur)}" ${illisibles.valeur ? "disabled" : ""}></label>
       <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-dim);margin:-6px 0 4px;grid-column:1/-1">
         <input type="checkbox" data-illisible="valeur" ${illisibles.valeur ? "checked" : ""} style="width:15px;height:15px;accent-color:var(--gold)">
         🌫️ Illisible (buée, cadran cassé, inaccessible…)
       </label>`;

  mountedContainer.innerHTML = `
    <div class="stack">
      <button class="nav-btn" id="cpt-r-quitter">✕ Quitter sans enregistrer</button>
      <div class="form-card" style="max-width:420px;margin:0 auto">
        <p class="hint" style="margin:0 0 2px">${esc(compteur.dossierNom)}</p>
        <h3 style="margin:0 0 4px">${iconeCompteur(compteur)} ${esc(compteur.nom)}</h3>
        ${compteur.emplacement ? `<p class="hint" style="margin:0 0 12px">${esc(compteur.emplacement)}</p>` : ""}
        ${compteur.dernierReleve ? `<p class="hint" style="margin:0 0 12px">Dernier relevé : ${formatDate(compteur.dernierReleve.at)} — ${formatValeurs(compteur)}</p>` : ""}

        ${multi ? `<div style="display:flex;gap:6px;margin:0 0 12px">${toutes.map((k, i) => `<button type="button" data-cpt-etape="${i}" style="flex:1;padding:6px 2px;border-radius:8px;border:2px solid ${i === etape ? "var(--gold)" : "var(--border)"};background:${etapeOk(k) ? "rgba(27,175,122,.15)" : "var(--panel-alt)"};color:var(--text);font-size:12px;font-weight:700;cursor:pointer">${etapeOk(k) ? "✓ " : ""}${esc(k)}<br><span style="font-weight:400;font-size:11px">${illisibles[k] ? "illisible" : valeurs[k] ? esc(String(valeurs[k])) : "—"}</span></button>`).join("")}</div>
          ${blocEtape(toutes[etape])}` : `<div class="form-grid">${champs}</div>`}

        ${multi ? `
        ${derniere
          ? `<button class="add-btn" id="cpt-r-save" style="width:100%;margin-top:14px;font-size:15px;padding:12px" ${complet ? "" : "disabled style=\"opacity:.5\""}>✓ Enregistrer le relevé</button>`
          : `<button class="add-btn" id="cpt-r-next" style="width:100%;margin-top:14px;font-size:15px;padding:12px">Index suivant →</button>`}
        <div id="cpt-r-status" style="font-size:12px;margin-top:8px"></div>
        ${etape > 0 ? `<button class="nav-btn" id="cpt-r-prev" style="width:100%;margin-top:6px">← Index précédent</button>` : ""}` : ""}

        ${peutAntidater(mountedUser) ? `
          <label style="display:block;margin-top:10px">Date du relevé
            ${choixDateHTML("cpt-r-date", ui.releveEnCours.dateChoisie || isoLocal(new Date()))}
          </label>
          <p class="hint" style="margin:2px 0 0">Laisse aujourd'hui par défaut, ou choisis une date antérieure si ce relevé a été fait plus tôt et pas encore saisi.</p>
        ` : ""}

        ${multi ? "" : `
        <label style="display:block;font-size:11px;color:var(--text-dim);margin:14px 0 6px">${peutAntidater(mountedUser) ? "Photo — optionnelle pour un superviseur/admin (utile pour compléter d'anciens relevés)" : "Photo du compteur (obligatoire)"}</label>
        <div id="cpt-r-photo-zone">${photosBlockHTML("cpt-r", compteur, photos, peutAntidater(mountedUser), clesEtape)}</div>
        <button class="add-btn" id="cpt-r-save" style="width:100%;margin-top:16px;font-size:15px;padding:12px" ${complet ? "" : "disabled style=\"opacity:.5\""}>✓ Enregistrer le relevé</button>
        <div id="cpt-r-status" style="font-size:12px;margin-top:10px"></div>`}
      </div>
    </div>
  `;

  function syncValeurs() {
    if (clesIndex(compteur).length > 1) {
      clesIndex(compteur).forEach(k => { const el = document.getElementById(`cpt-r-${k}`); if (el && !illisibles[k]) valeurs[k] = el.value; });
    } else {
      const el = document.getElementById("cpt-r-valeur"); if (el && !illisibles.valeur) valeurs.valeur = el.value;
    }
  }
  mountedContainer.querySelectorAll("input[type=number]").forEach(el => el.addEventListener("input", syncValeurs));
  mountedContainer.querySelectorAll("[data-illisible]").forEach(cb => cb.addEventListener("change", () => {
    const k = cb.dataset.illisible;
    illisibles[k] = cb.checked;
    if (cb.checked) valeurs[k] = ""; // une valeur illisible ne doit jamais être confondue avec un vrai relevé
    render();
  }));

  document.getElementById("cpt-r-quitter").addEventListener("click", () => {
    ui.screen = "liste"; ui.releveCompteurId = null; ui.releveEnCours = null;
    if (ui.releveRetourSiteId) ui.ouverts.add(ui.releveRetourSiteId);
    render();
  });
  activerChoixDate(mountedContainer);
  document.getElementById("cpt-r-date")?.addEventListener("change", (e) => { ui.releveEnCours.dateChoisie = e.target.value; });
  wirePhotosBlock("cpt-r", compteur, photos, () => {
    syncValeurs();
    const k = toutes[etape];
    if (multi && !derniere && photos[k] && (illisibles[k] || (valeurs[k] !== undefined && valeurs[k] !== ""))) {
      ui.releveEnCours.etape = etape + 1; // valeur + photo faites : on enchaîne sur l'index suivant
      window.toast?.(`✓ Index ${k} pris`);
    }
    render();
  });
  if (multi) {
    const champ = document.getElementById(`cpt-r-${toutes[etape]}`);
    champ?.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault(); syncValeurs();
      const bouton = mountedContainer.querySelector(".cpt-r-photo-btn");
      if (bouton && champ.value !== "") bouton.click(); // valeur tapée → on ouvre directement l'appareil photo
      else (document.getElementById("cpt-r-next") || document.getElementById("cpt-r-save"))?.click();
    });
  }
  mountedContainer.querySelectorAll("[data-cpt-etape]").forEach(b => b.addEventListener("click", () => { syncValeurs(); ui.releveEnCours.etape = +b.dataset.cptEtape; render(); }));
  document.getElementById("cpt-r-prev")?.addEventListener("click", () => { syncValeurs(); ui.releveEnCours.etape = etape - 1; render(); });
  document.getElementById("cpt-r-next")?.addEventListener("click", () => {
    syncValeurs();
    const k = toutes[etape], st = document.getElementById("cpt-r-status");
    if (!illisibles[k] && (valeurs[k] === undefined || valeurs[k] === "")) { st.innerHTML = `<span style="color:var(--red)">Saisis la valeur de l'index ${esc(k)}, ou coche « Illisible ».</span>`; return; }
    if (!photos[k] && !peutAntidater(mountedUser)) { st.innerHTML = `<span style="color:var(--red)">Prends la photo de l'index ${esc(k)}.</span>`; return; }
    ui.releveEnCours.etape = etape + 1; render();
    setTimeout(() => document.getElementById(`cpt-r-${toutes[etape + 1]}`)?.focus(), 50);
  });
  document.getElementById("cpt-r-save")?.addEventListener("click", async () => {
    syncValeurs();
    const statusEl = document.getElementById("cpt-r-status");
    if (!photosCompletes(compteur, photos, mountedUser)) { statusEl.innerHTML = `<span style="color:var(--red)">Il manque au moins une photo.</span>`; return; }
    const incomplet = clesIndex(compteur).some(k => !illisibles[k] && (valeurs[k] === undefined || valeurs[k] === ""));
    if (incomplet) { statusEl.innerHTML = `<span style="color:var(--red)">Renseigne une valeur pour chaque index, ou coche "Illisible" s'il ne peut pas être lu.</span>`; return; }
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Vérification…</span>`;
    if (!(await confirmerMalgreAnomalies(compteur, valeurs))) { statusEl.innerHTML = ""; return; }
    const dateChoisie = peutAntidater(mountedUser) ? dateInputVersTimestamp(document.getElementById("cpt-r-date")?.value) : null;
    const aujourdHui = isoLocal(new Date());
    const estAnterieure = dateChoisie && document.getElementById("cpt-r-date").value !== aujourdHui;
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Enregistrement…</span>`;
    try {
      const { statut } = await finaliserEnregistrementReleve(compteur, valeurs, photos, estAnterieure ? dateChoisie : null, illisibles);
      ui.screen = "liste"; ui.releveCompteurId = null; ui.releveEnCours = null;
      if (ui.releveRetourSiteId) ui.ouverts.add(ui.releveRetourSiteId);
      render(); // retour immédiat à la liste, la mise à jour suit en arrière-plan
      window.toast(statut === "en_attente"
        ? "📡 Pas de réseau : ce relevé a été enregistré sur cet appareil et sera envoyé automatiquement dès le retour de connexion."
        : "✅ Relevé enregistré");
      load().catch(e => window.toast("Relevé enregistré, mais la liste n'a pas pu se rafraîchir : " + (e?.message || e)));
    } catch (e) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(e.message || String(e))}</span>`;
    }
  });

  resolvePhotos(mountedContainer);
}

// =================================================================
// Mode rapide : tous les compteurs d'un site à la suite
// =================================================================
function renderRapide() {
  const site = state.sites.find(s => s.id === ui.rapideSiteId);
  if (!site) { ui.rapideSiteId = null; render(); return; }
  const liste = state.compteurs.filter(c => c.dossierId === site.id)
    .sort((a, b) => (a.type === b.type ? cmpCompteursSite(a, b) : TYPES_COMPTEUR.indexOf(a.type) - TYPES_COMPTEUR.indexOf(b.type)));

  if (ui.rapideIndex >= liste.length) {
    mountedContainer.innerHTML = `
      <div class="stack">
        <div class="form-card" style="text-align:center;max-width:360px;margin:0 auto">
          <p style="font-size:36px;margin:0 0 8px">✅</p>
          <h3 style="margin:0 0 6px">Relevés de ${esc(site.nom)} terminés</h3>
          <p class="hint" style="margin:0 0 16px">${liste.length} compteur(s) passé(s) en revue.</p>
          <button class="add-btn" id="cpt-rap-fin" style="width:100%">← Retour à la liste</button>
        </div>
      </div>
    `;
    document.getElementById("cpt-rap-fin").addEventListener("click", () => { ui.rapideSiteId = null; ui.ouverts.add(site.id); load().catch(e => window.toast("Erreur : " + (e.message || e))); });
    return;
  }

  const compteur = liste[ui.rapideIndex];
  ui.releveEnCours = ui.releveEnCours && ui.releveEnCours.compteur.id === compteur.id ? ui.releveEnCours : { compteur, valeurs: {}, photos: {}, illisibles: {} };
  const { valeurs, photos, illisibles } = ui.releveEnCours;
  const complet = photosCompletes(compteur, photos, mountedUser);
  const champs = clesIndex(compteur).length > 1
    ? clesIndex(compteur).map(k => `
        <label>${k}<input type="number" inputmode="decimal" min="0" step="0.01" id="cpt-rap-${k}" value="${valeurs[k] ?? ""}" placeholder="kWh" ${illisibles[k] ? "disabled" : ""}></label>
        <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-dim);margin:-6px 0 4px;grid-column:1/-1">
          <input type="checkbox" data-illisible="${k}" ${illisibles[k] ? "checked" : ""} style="width:15px;height:15px;accent-color:var(--gold)"> 🌫️ Illisible
        </label>
      `).join("")
    : `<label>Valeur relevée<input type="number" inputmode="decimal" min="0" step="0.001" id="cpt-rap-valeur" value="${valeurs.valeur ?? ""}" placeholder="${uniteValeur(compteur)}" ${illisibles.valeur ? "disabled" : ""}></label>
       <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-dim);margin:-6px 0 4px;grid-column:1/-1">
         <input type="checkbox" data-illisible="valeur" ${illisibles.valeur ? "checked" : ""} style="width:15px;height:15px;accent-color:var(--gold)"> 🌫️ Illisible
       </label>`;

  mountedContainer.innerHTML = `
    <div class="stack">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <button class="nav-btn" id="cpt-rap-quitter">✕ Quitter le mode rapide</button>
        <span class="hint">${ui.rapideIndex + 1} / ${liste.length} · ${esc(site.nom)}</span>
      </div>
      <div class="form-card" style="max-width:400px;margin:0 auto">
        <h3 style="margin:0 0 2px">${iconeCompteur(compteur)} ${esc(compteur.nom)}</h3>
        ${compteur.emplacement ? `<p class="hint" style="margin:0 0 10px">${esc(compteur.emplacement)}</p>` : ""}
        ${compteur.dernierReleve ? `<p class="hint" style="margin:0 0 10px">Dernier relevé : ${formatDate(compteur.dernierReleve.at)} — ${formatValeurs(compteur)}</p>` : ""}

        <div class="form-grid">${champs}</div>

        ${peutAntidater(mountedUser) ? `
          <label style="display:block;margin-top:10px">Date du relevé
            ${choixDateHTML("cpt-rap-date", ui.releveEnCours.dateChoisie || isoLocal(new Date()))}
          </label>
        ` : ""}

        <label style="display:block;font-size:11px;color:var(--text-dim);margin:14px 0 6px">${peutAntidater(mountedUser) ? "Photo(s) — optionnelle(s) pour un superviseur/admin" : clesIndex(compteur).length > 1 ? `Une photo par index (${clesIndex(compteur).length} obligatoires)` : "Photo (obligatoire)"}</label>
        <div id="cpt-rap-photo-zone">${photosBlockHTML("cpt-rap", compteur, photos, peutAntidater(mountedUser))}</div>

        <button class="add-btn" id="cpt-rap-valider" style="width:100%;margin-top:16px;font-size:15px;padding:12px" ${complet ? "" : "disabled style=\"opacity:.5\""}>✓ Valider et suivant →</button>
        <button class="nav-btn" id="cpt-rap-passer" style="width:100%;margin-top:8px">Passer sans relever</button>
        <div id="cpt-rap-status" style="font-size:12px;margin-top:10px"></div>
      </div>
    </div>
  `;

  function syncValeurs() {
    if (clesIndex(compteur).length > 1) {
      clesIndex(compteur).forEach(k => { const el = document.getElementById(`cpt-rap-${k}`); if (el && !illisibles[k]) valeurs[k] = el.value; });
    } else {
      const el = document.getElementById("cpt-rap-valeur"); if (el && !illisibles.valeur) valeurs.valeur = el.value;
    }
  }
  mountedContainer.querySelectorAll("input[type=number]").forEach(el => el.addEventListener("input", syncValeurs));
  mountedContainer.querySelectorAll("[data-illisible]").forEach(cb => cb.addEventListener("change", () => {
    const k = cb.dataset.illisible;
    illisibles[k] = cb.checked;
    if (cb.checked) valeurs[k] = "";
    render();
  }));

  document.getElementById("cpt-rap-quitter").addEventListener("click", () => { ui.rapideSiteId = null; ui.releveEnCours = null; ui.ouverts.add(site.id); render(); });
  document.getElementById("cpt-rap-passer").addEventListener("click", () => { ui.rapideIndex++; ui.releveEnCours = null; render(); });
  activerChoixDate(mountedContainer);
  document.getElementById("cpt-rap-date")?.addEventListener("change", (e) => { ui.releveEnCours.dateChoisie = e.target.value; });
  wirePhotosBlock("cpt-rap", compteur, photos, () => { syncValeurs(); render(); });
  document.getElementById("cpt-rap-valider").addEventListener("click", async () => {
    syncValeurs();
    const statusEl = document.getElementById("cpt-rap-status");
    if (!photosCompletes(compteur, photos, mountedUser)) { statusEl.innerHTML = `<span style="color:var(--red)">Il manque au moins une photo.</span>`; return; }
    const incomplet = clesIndex(compteur).some(k => !illisibles[k] && (valeurs[k] === undefined || valeurs[k] === ""));
    if (incomplet) { statusEl.innerHTML = `<span style="color:var(--red)">Renseigne une valeur pour chaque index, ou coche "Illisible".</span>`; return; }
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Vérification…</span>`;
    if (!(await confirmerMalgreAnomalies(compteur, valeurs))) { statusEl.innerHTML = ""; return; }
    const aujourdHui = isoLocal(new Date());
    const dateSaisie = document.getElementById("cpt-rap-date")?.value;
    const dateChoisie = peutAntidater(mountedUser) && dateSaisie && dateSaisie !== aujourdHui ? dateInputVersTimestamp(dateSaisie) : null;
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Enregistrement…</span>`;
    try {
      const { statut } = await finaliserEnregistrementReleve(compteur, valeurs, photos, dateChoisie, illisibles);
      compteur.dernierReleve = { at: dateChoisie || Date.now(), valeurs, illisibles, releveParNom: mountedUser?.nom || mountedUser?.email }; // reflet immédiat, sans recharger
      if (statut === "en_attente") statusEl.innerHTML = `<span style="color:var(--gold)">📡 Pas de réseau — enregistré localement, sera envoyé automatiquement.</span>`;
      ui.rapideIndex++;
      ui.releveEnCours = null;
      render();
    } catch (e) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(e.message || String(e))}</span>`;
    }
  });

  resolvePhotos(mountedContainer);
}

// =================================================================
// Rapport à l'écran (par site) — la même information que l'export PDF,
// mais consultable directement dans l'appli sans avoir à imprimer/
// télécharger quoi que ce soit : dernière valeur de chaque compteur et
// sa courbe de consommation mensuelle, groupés par type.
// =================================================================
async function renderRapportSite() {
  const site = state.sites.find(s => s.id === ui.rapportSiteId);
  if (!site) { ui.rapportSiteId = null; render(); return; }
  const compteurs = state.compteurs.filter(c => c.dossierId === site.id);

  mountedContainer.innerHTML = `
    <div class="stack">
      <button class="nav-btn" id="cpt-rapport-retour">← Retour</button>
      <h2 style="margin:4px 0 0">📊 Rapport — ${esc(site.nom)}</h2>
      <p class="hint" style="margin:0">Dernière valeur et consommation mensuelle de chaque compteur de ce site.</p>
      ${compteurs.length === 0 ? `<p class="hint">Aucun compteur sur ce site.</p>` : `<div id="cpt-rapport-corps"><p class="hint">⏳ Chargement de l'historique…</p></div>`}
    </div>
  `;
  document.getElementById("cpt-rapport-retour").addEventListener("click", () => { ui.rapportSiteId = null; ui.ouverts.add(site.id); render(); });
  if (compteurs.length === 0) return;

  const historiques = await Promise.all(compteurs.map(c => listerHistoriqueCompteur(c.id)));
  const corps = document.getElementById("cpt-rapport-corps");
  if (!corps) return; // l'utilisateur a peut-être déjà quitté l'écran entre-temps

  corps.innerHTML = TYPES_COMPTEUR.map(type => {
    const liste = compteurs.filter(c => c.type === type).sort(cmpCompteursSite);
    if (liste.length === 0) return "";
    return `
      <p style="font-size:13px;font-weight:700;color:var(--text-dim);margin:16px 0 8px">${TYPE_ICONE[type]} ${TYPE_LABEL[type]}</p>
      ${liste.map(c => {
        const retard = estEnRetard(c);
        return `
        <div class="form-card" style="margin-bottom:12px">
          <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:6px">
            <p style="margin:0;font-weight:700">${esc(c.nom)}</p>
            <p style="margin:0;font-size:12px;${retard ? 'color:var(--red);font-weight:700' : 'color:var(--text-dim)'}">${retard ? '⚠️ ' : '✓ '}${formatDate(c.dernierReleve?.at)} — ${formatValeurs(c)}</p>
          </div>
          <div id="cpt-rapport-chart-holder-${c.id}"></div>
        </div>
      `;}).join("")}
    `;
  }).join("");

  compteurs.forEach((c, i) => {
    const holder = document.getElementById(`cpt-rapport-chart-holder-${c.id}`);
    if (!holder) return;
    holder.innerHTML = `
      <div id="cpt-hist-chart-card-${esc(c.id)}" style="margin-top:10px;background:#fff;border-radius:10px;padding:14px;box-shadow:0 1px 3px rgba(0,0,0,.08)">
        <div style="position:relative;height:220px">
          <canvas id="cpt-hist-chart-${esc(c.id)}"></canvas>
        </div>
      </div>
    `;
    dessinerGraphiqueHistorique(holder, historiques[i], c);
  });
}

// =================================================================
// Résolution des vignettes photo (voir data-resolve-photo)
// =================================================================
async function resolvePhotos(container) {
  const nodes = [...container.querySelectorAll("[data-resolve-photo]")];
  const itemIds = [...new Set(nodes.map(n => n.dataset.resolvePhoto).filter(Boolean))];
  await Promise.all(itemIds.map(async (itemId) => {
    try {
      const url = await getImageDisplayUrl(itemId);
      container.querySelectorAll(`[data-resolve-photo="${itemId}"]`).forEach(img => { img.src = url; });
    } catch (e) {
      container.querySelectorAll(`[data-resolve-photo="${itemId}"]`).forEach(img => { img.style.opacity = 0.3; });
    }
  }));
}

// Section « 🔧 Outils » du panneau ⚙️ Paramètres de la tuile (parametres-tuiles.js).
export function mountParametresCompteurs(c) {
  c.innerHTML = `
    <button class="nav-btn" id="cpt-activer-tous">🔧 Activer les compteurs sur tous les dossiers de site</button>
    <div id="cpt-activer-tous-status" style="font-size:12px;margin:4px 0 10px"></div>
    <button class="nav-btn" id="cpt-sync-dossiers">🔁 Ajouter les compteurs existants dans les dossiers de site</button>
    <div id="cpt-sync-dossiers-status" style="font-size:12px;margin-top:4px"></div>`;
  c.querySelector("#cpt-activer-tous")?.addEventListener("click", async () => {
    const statusEl = c.querySelector("#cpt-activer-tous-status");
    if (!(await window.confirmDialog("Activer les compteurs sur tous les dossiers de site qui ne les ont pas encore ? Ils apparaîtront ensuite ici (liste vide jusqu'à ce que tu y ajoutes des compteurs)."))) return;
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Activation en cours…</span>`;
    try {
      const n = await activerCompteursSurTousLesDossiers();
      statusEl.innerHTML = `<span style="color:var(--gold)">✓ ${n} dossier(s) mis à jour.</span>`;
      if (mountedContainer && document.contains(mountedContainer)) await load();
    } catch (e) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(e.message || String(e))}</span>`;
    }
  });
  c.querySelector("#cpt-sync-dossiers")?.addEventListener("click", async () => {
    const statusEl = c.querySelector("#cpt-sync-dossiers-status");
    if (!(await window.confirmDialog("Pour chaque compteur déjà créé, ajouter l'équipement correspondant dans son dossier de site s'il n'y est pas encore ? Rien n'est dupliqué si l'équipement existe déjà."))) return;
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Synchronisation en cours…</span>`;
    try {
      let n = 0;
      for (const cpt of await listerTousLesCompteurs()) {
        if (cpt.supprimeLe) continue;
        const cree = await creerSectionDossierPourCompteur(cpt.dossierId, cpt.type, cpt.nom);
        if (cree) n++;
      }
      statusEl.innerHTML = `<span style="color:var(--gold)">✓ ${n} équipement(s) ajouté(s) dans les dossiers de site.</span>`;
    } catch (e) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(e.message || String(e))}</span>`;
    }
  });
}
