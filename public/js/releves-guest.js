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
  fenetreReleve, prochaineEcheanceLabel,
} from "./compteurs-data.js";
import { watchAssociations } from "./associations-data.js";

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

function entete(app, eyebrow, titre, droite = "") {
  app.innerHTML = `
    <header class="topbar"><div class="topbar-title"><span class="topbar-eyebrow">Groupe Établières · ${esc(eyebrow)}</span><h1>${esc(titre)}</h1></div>
      <div class="topbar-user">${droite}</div></header>
    <main class="content" id="rg-contenu"></main>`;
  return app.querySelector("#rg-contenu");
}

// ===================== Saisie (responsable de site) =====================
function mountSaisie(app, { invitation, user, apercu }) {
  const CLE = `smm-releveur-${invitation.id}`;
  let ident = null;
  try { ident = JSON.parse(localStorage.getItem(CLE) || "null"); } catch { /* */ }
  const sitesLien = (invitation.sites || []).filter(s => s?.id);
  const idsSites = new Set(sitesLien.map(s => s.id));
  const ui = { siteId: sitesLien.length === 1 ? sitesLien[0].id : null, compteurId: null, saisie: null };
  let compteurs = null;

  function dessiner() {
    const droite = ident ? `<span>${esc(ident.prenom)} ${esc(ident.nom)}</span> <button class="nav-btn" id="rg-changer-nom" style="padding:4px 8px;font-size:12px">Changer</button>` : "";
    const zone = entete(app, "Relevés de compteurs", invitation.label || "Relevés de compteurs", droite);
    app.querySelector("#rg-changer-nom")?.addEventListener("click", () => { ident = null; dessiner(); });
    if (apercu) zone.insertAdjacentHTML("beforebegin", `<p class="stat-chip" style="margin:8px 16px;width:fit-content;border-color:var(--gold);color:var(--gold)">👁️ Aperçu responsable : rien n'est enregistré.</p>`);
    if (!ident && !apercu) return dessinerIdentite(zone);
    if (!compteurs) { zone.innerHTML = `<p class="hint" style="padding:16px">⏳ Chargement des compteurs…</p>`; return; }
    if (ui.compteurId) return dessinerReleve(zone);
    if (ui.siteId) return dessinerSite(zone);
    dessinerSites(zone);
  }

  function dessinerIdentite(zone) {
    zone.innerHTML = `
      <div class="form-card" style="max-width:380px;margin:16px auto">
        <h3 style="margin:0 0 6px">Qui fait les relevés ?</h3>
        <p class="hint" style="margin:0 0 12px">Ton prénom et ton nom figureront sur chaque relevé. Ils restent enregistrés sur ce téléphone.</p>
        <label style="font-size:12px;font-weight:600">Prénom</label>
        <input id="rg-prenom" autocomplete="given-name" maxlength="60" style="width:100%;margin-bottom:10px">
        <label style="font-size:12px;font-weight:600">Nom</label>
        <input id="rg-nom" autocomplete="family-name" maxlength="60" style="width:100%;margin-bottom:12px">
        <button class="add-btn" id="rg-ok" style="width:100%">Continuer →</button>
        <div id="rg-err" style="color:var(--red);font-size:12px;margin-top:8px"></div>
      </div>`;
    zone.querySelector("#rg-ok").onclick = () => {
      const prenom = zone.querySelector("#rg-prenom").value.trim(), nom = zone.querySelector("#rg-nom").value.trim();
      if (!prenom || !nom) { zone.querySelector("#rg-err").textContent = "Indique ton prénom et ton nom."; return; }
      ident = { prenom, nom };
      try { localStorage.setItem(CLE, JSON.stringify(ident)); } catch { /* le nom restera pour cette visite */ }
      dessiner();
    };
  }

  const compteursDe = (siteId) => trierCompteurs((compteurs || []).filter(c => c.dossierId === siteId));

  function dessinerSites(zone) {
    const fr = fenetreReleve();
    zone.innerHTML = `
      <div class="stack" style="padding:16px;max-width:640px;margin:0 auto">
        <p class="hint" style="margin:0">${fr.ouverte ? `📅 <b>Période de relevé en cours : ${fr.libelle}</b>` : `📅 Relevés mensuels entre le 27 et le 3 · prochaine période ${fr.libelleProchaine}`}</p>
        ${sitesLien.map(s => {
          const l = compteursDe(s.id), r = l.filter(estEnRetard).length;
          return `<button class="form-card" data-rg-site="${esc(s.id)}" style="text-align:left;cursor:pointer;margin:0;width:100%">
            <b>${esc(s.name || "Site")}</b><br>
            <span class="hint">🎛️ ${l.length} compteur${l.length > 1 ? "s" : ""} · ${l.length === 0 ? "aucun compteur" : r ? `<span style="color:var(--red);font-weight:700">${r} ${motRetard()}</span>` : `<span style="color:var(--gold)">✓ à jour</span>`}</span>
          </button>`;
        }).join("") || `<p class="hint">Aucun site dans ce lien.</p>`}
      </div>`;
    zone.querySelectorAll("[data-rg-site]").forEach(b => b.onclick = () => { ui.siteId = b.dataset.rgSite; dessiner(); window.scrollTo({ top: 0 }); });
  }

  function dessinerSite(zone) {
    const site = sitesLien.find(s => s.id === ui.siteId);
    const l = compteursDe(ui.siteId);
    zone.innerHTML = `
      <div class="stack" style="padding:16px;max-width:640px;margin:0 auto">
        ${sitesLien.length > 1 ? `<button class="nav-btn" id="rg-retour" style="width:fit-content">← Mes sites</button>` : ""}
        <h2 style="margin:0">${esc(site?.name || "Site")}</h2>
        ${l.length ? l.map(c => {
          const retard = estEnRetard(c);
          return `<button class="form-card" data-rg-cpt="${esc(c.id)}" style="text-align:left;cursor:pointer;margin:0;width:100%;border-left:4px solid ${retard ? "var(--red)" : "var(--gold)"}">
            <b>${ICONE[c.type] || ""} ${esc(c.nom || LIBELLE[c.type] || "Compteur")}</b>${c.emplacement ? ` <span class="hint">· ${esc(c.emplacement)}</span>` : ""}<br>
            <span class="hint">Dernier relevé : ${dateFr(c.dernierReleve?.at)}${c.dernierReleve ? ` — ${valeursTexte(c, c.dernierReleve)}` : ""}</span><br>
            <span style="font-size:12px;font-weight:700;color:${retard ? "var(--red)" : "var(--gold)"}">${retard ? `● ${motRetard()}` : "✓ à jour"}</span> <span class="hint" style="font-size:11px">· ${esc(prochaineEcheanceLabel(c))}</span>
          </button>`;
        }).join("") : `<p class="hint">Aucun compteur sur ce site pour l'instant.</p>`}
      </div>`;
    zone.querySelector("#rg-retour")?.addEventListener("click", () => { ui.siteId = null; dessiner(); });
    zone.querySelectorAll("[data-rg-cpt]").forEach(b => b.onclick = () => { ui.compteurId = b.dataset.rgCpt; ui.saisie = { valeurs: {}, illisibles: {}, avertissement: null }; dessiner(); window.scrollTo({ top: 0 }); });
  }

  function dessinerReleve(zone) {
    const c = (compteurs || []).find(x => x.id === ui.compteurId);
    if (!c) { ui.compteurId = null; return dessiner(); }
    const cles = clesIndex(c), s = ui.saisie, u = uniteValeur(c);
    zone.innerHTML = `
      <div class="stack" style="padding:16px;max-width:460px;margin:0 auto">
        <button class="nav-btn" id="rg-retour" style="width:fit-content">← Retour</button>
        <div class="form-card" style="margin:0">
          <h3 style="margin:0 0 2px">${ICONE[c.type] || ""} ${esc(c.nom || LIBELLE[c.type] || "Compteur")}</h3>
          <p class="hint" style="margin:0 0 12px">${esc(sitesLien.find(x => x.id === c.dossierId)?.name || c.dossierNom || "")}${c.emplacement ? ` · ${esc(c.emplacement)}` : ""}<br>Dernier relevé : ${dateFr(c.dernierReleve?.at)}${c.dernierReleve ? ` — ${valeursTexte(c, c.dernierReleve)}` : ""}</p>
          ${cles.map(k => `
            <label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px">${esc(cles.length > 1 ? (libelleIndex(c, k) || k) + ` (${k})` : `Index relevé (${u})`)}</label>
            <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
              <input data-rg-k="${esc(k)}" type="text" inputmode="numeric" autocomplete="off" value="${esc(s.valeurs[k] ?? "")}" ${s.illisibles[k] ? "disabled" : ""} style="flex:1;font-size:22px;font-weight:700;padding:8px">
              <label style="font-size:12px;white-space:nowrap"><input type="checkbox" data-rg-ill="${esc(k)}" ${s.illisibles[k] ? "checked" : ""}> Illisible</label>
            </div>`).join("")}
          <p class="hint" style="margin:0 0 10px;font-size:11px">Chiffres entiers uniquement, sans virgule : recopie les chiffres affichés avant la virgule.</p>
          ${s.avertissement ? `<div style="border:1px solid var(--gold);border-radius:8px;padding:8px;margin-bottom:10px;font-size:13px">⚠️ ${s.avertissement.map(esc).join("<br>⚠️ ")}<br><b>Vérifie le chiffre.</b> S'il est juste, confirme : le relevé sera signalé au service maintenance.</div>` : ""}
          <button class="add-btn" id="rg-enregistrer" style="width:100%;font-size:15px;padding:14px" ${apercu ? "disabled" : ""}>${s.avertissement ? "✓ Le chiffre est juste, enregistrer" : "✓ Enregistrer le relevé"}</button>
          <div id="rg-statut" style="font-size:12px;margin-top:10px"></div>
        </div>
      </div>`;
    zone.querySelector("#rg-retour").onclick = () => { ui.compteurId = null; dessiner(); };
    zone.querySelectorAll("[data-rg-k]").forEach(inp => inp.oninput = () => { s.valeurs[inp.dataset.rgK] = inp.value; s.avertissement = null; });
    zone.querySelectorAll("[data-rg-ill]").forEach(cb => cb.onchange = () => { const k = cb.dataset.rgIll; if (cb.checked) { s.illisibles[k] = true; delete s.valeurs[k]; } else delete s.illisibles[k]; s.avertissement = null; dessiner(); });
    zone.querySelector("#rg-enregistrer").onclick = () => enregistrer(c, zone);
  }

  async function enregistrer(c, zone) {
    const s = ui.saisie, cles = clesIndex(c), statut = zone.querySelector("#rg-statut"), btn = zone.querySelector("#rg-enregistrer");
    const erreur = (m) => { statut.innerHTML = `<span style="color:var(--red)">❌ ${esc(m)}</span>`; };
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
  watchCompteursListe((l) => {
    compteurs = (l || []).filter(c => idsSites.has(c.dossierId));
    // Pas de redessin pendant une saisie (on perdrait les chiffres tapés).
    if (!ui.compteurId && (ident || apercu)) dessiner(); // ni pendant la saisie du nom
  });
}

// ===================== Consultation seule (contrôle de gestion) =====================
function mountLecture(app, { invitation }) {
  const zone = entete(app, "Relevés de compteurs · consultation", invitation.label || "Relevés de compteurs");
  // Lecture seule : les boutons de saisie / réglage du tableau de bord et du rapport sont masqués.
  const css = document.createElement("style");
  css.textContent = `#rg-contenu [data-pe-relever], #rg-contenu [data-vf-fixe], #rg-contenu [data-vf-ref], #rg-contenu .cr-edit { display: none !important; }`;
  document.head.appendChild(css);
  const st = { onglet: "menu", sites: [], compteurs: [], releves: [], associations: [], siteId: "", compteurId: "" };

  async function charger() {
    zone.innerHTML = `<p class="hint" style="padding:16px">⏳ Chargement des relevés…</p>`;
    try {
      const [sites, compteurs, releves] = await Promise.all([
        listerSitesAvecCompteurs(),
        new Promise((ok) => { let fini = false; const u = watchCompteursListe((l) => { if (fini) return; fini = true; ok(l || []); setTimeout(() => u?.(), 0); }); }),
        listerTousLesReleves(),
      ]);
      st.sites = sites; st.compteurs = compteurs; st.releves = releves.filter(r => r.decision?.statut !== "refuse");
      watchAssociations((a) => { st.associations = a || []; });
      dessiner();
    } catch (e) { zone.innerHTML = `<p style="color:var(--red);padding:16px">❌ Chargement impossible : ${esc(e.message || e)}</p>`; }
  }

  function dessiner() {
    if (st.onglet === "tableau") return ouvrirTableau();
    if (st.onglet === "rapport") return ouvrirRapport();
    if (st.onglet === "historique") return dessinerHistorique();
    zone.innerHTML = `
      <div class="stack" style="padding:16px;max-width:640px;margin:0 auto">
        <p class="hint" style="margin:0">Consultation seule : ${st.sites.length} sites · ${st.compteurs.length} compteurs · ${st.releves.length} relevés.</p>
        <button class="form-card" data-rg-onglet="tableau" style="text-align:left;cursor:pointer;margin:0;width:100%"><b>📊 Tableau de bord</b><br><span class="hint">Consommations par énergie et par site, comparaison avec l'an dernier, compteurs en retard</span></button>
        <button class="form-card" data-rg-onglet="rapport" style="text-align:left;cursor:pointer;margin:0;width:100%"><b>📑 Rapport énergie</b><br><span class="hint">Consommations et coût estimé par structure et par période, export PDF</span></button>
        <button class="form-card" data-rg-onglet="historique" style="text-align:left;cursor:pointer;margin:0;width:100%"><b>📋 Historique des relevés</b><br><span class="hint">Tous les relevés compteur par compteur, export Excel (CSV)</span></button>
      </div>`;
    zone.querySelectorAll("[data-rg-onglet]").forEach(b => b.onclick = () => { st.onglet = b.dataset.rgOnglet; dessiner(); window.scrollTo({ top: 0 }); });
  }
  const menu = () => { st.onglet = "menu"; dessiner(); window.scrollTo({ top: 0 }); };

  async function ouvrirTableau() {
    const { renderPilotage } = await import("./compteurs-dashboard.js");
    if (st.onglet !== "tableau") return;
    renderPilotage(zone, {
      compteurs: st.compteurs, sites: st.sites, associations: st.associations, releves: st.releves,
      onRetour: menu, onRelever: () => {},
      onOuvrirSite: (id) => { st.onglet = "historique"; st.siteId = id; st.compteurId = ""; dessiner(); window.scrollTo({ top: 0 }); },
    });
  }

  async function ouvrirRapport() {
    const { renderRapportEnergie } = await import("./compteurs-rapport.js");
    if (st.onglet !== "rapport") return;
    renderRapportEnergie(zone, { compteurs: st.compteurs, sites: st.sites, releves: st.releves, peutModifier: false, utilisateur: invitation.label || "", onRetour: menu });
  }

  function dessinerHistorique() {
    const sites = [...st.sites].sort((a, b) => String(a.nom || "").localeCompare(String(b.nom || ""), "fr", { numeric: true }));
    const cptSite = trierCompteurs(st.compteurs.filter(c => c.dossierId === st.siteId));
    if (st.compteurId && !cptSite.some(c => c.id === st.compteurId)) st.compteurId = "";
    const c = cptSite.find(x => x.id === st.compteurId);
    let tableau = "";
    if (c) {
      const rel = st.releves.filter(r => r.compteurId === c.id).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const cles = clesIndex(c), u = uniteValeur(c);
      const conso = (r, prec) => {
        if (!prec) return "—";
        let t = 0, ok = false;
        cles.forEach(k => { const a = parseFloat(prec.valeurs?.[k]), b = parseFloat(r.valeurs?.[k]); if (!r.illisibles?.[k] && !prec.illisibles?.[k] && Number.isFinite(a) && Number.isFinite(b)) { t += b - a; ok = true; } });
        return ok ? `${Math.round(t).toLocaleString("fr-FR")} ${u}` : "—";
      };
      tableau = rel.length ? `
        <div style="overflow:auto"><table class="rv-tab" style="width:100%">
          <thead><tr><th>Date</th>${cles.map(k => `<th>${esc(nomIndex(c, k))}</th>`).join("")}<th>Conso. depuis le relevé précédent</th><th>Relevé par</th></tr></thead>
          <tbody>${rel.map((r, i) => `<tr><td>${dateFr(r.createdAt)}</td>${cles.map(k => `<td>${r.illisibles?.[k] ? "illisible" : esc(r.valeurs?.[k] ?? "—")}</td>`).join("")}<td>${conso(r, rel[i + 1])}</td><td>${esc(r.releveParNom || "")}${r.anomalie ? " ⚠️" : ""}</td></tr>`).join("")}</tbody>
        </table></div>` : `<p class="hint">Aucun relevé pour ce compteur.</p>`;
    }
    zone.innerHTML = `
      <div class="stack" style="padding:16px;max-width:900px;margin:0 auto">
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="nav-btn" id="rg-menu">← Retour</button><button class="add-btn" id="rg-csv">⬇️ Export Excel (CSV) de tous les relevés</button></div>
        <h2 style="margin:0">📋 Historique des relevés</h2>
        <select id="rg-site" style="max-width:100%"><option value="">— Choisir un site —</option>${sites.map(s => `<option value="${esc(s.id)}" ${s.id === st.siteId ? "selected" : ""}>${esc(s.nom)}</option>`).join("")}</select>
        ${st.siteId ? (cptSite.length ? `<select id="rg-cpt" style="max-width:100%"><option value="">— Choisir un compteur —</option>${cptSite.map(x => `<option value="${esc(x.id)}" ${x.id === st.compteurId ? "selected" : ""}>${ICONE[x.type] || ""} ${esc(x.nom || LIBELLE[x.type] || "Compteur")}</option>`).join("")}</select>` : `<p class="hint">Aucun compteur sur ce site.</p>`) : ""}
        ${st.siteId && !c && cptSite.length ? `<div class="stack">${cptSite.map(x => `<button class="form-card" data-rg-cpt="${esc(x.id)}" style="text-align:left;cursor:pointer;margin:0;width:100%"><b>${ICONE[x.type] || ""} ${esc(x.nom || LIBELLE[x.type] || "Compteur")}</b><br><span class="hint">Dernier relevé : ${dateFr(x.dernierReleve?.at)}${x.dernierReleve ? ` — ${valeursTexte(x, x.dernierReleve)}` : ""}</span></button>`).join("")}</div>` : ""}
        ${tableau}
      </div>`;
    zone.querySelector("#rg-menu").onclick = menu;
    zone.querySelector("#rg-csv").onclick = exporterCsv;
    zone.querySelector("#rg-site").onchange = (e) => { st.siteId = e.target.value; st.compteurId = ""; dessiner(); };
    zone.querySelector("#rg-cpt")?.addEventListener("change", (e) => { st.compteurId = e.target.value; dessiner(); });
    zone.querySelectorAll("[data-rg-cpt]").forEach(b => b.onclick = () => { st.compteurId = b.dataset.rgCpt; dessiner(); });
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
