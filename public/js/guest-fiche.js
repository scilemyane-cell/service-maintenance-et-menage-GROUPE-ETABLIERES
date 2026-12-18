// guest-fiche.js — Fiches de traçabilité ménage remplies par un prestataire
// ou un remplaçant externe, via un lien personnel (guest.html?invite=…).
//  • Le lien est limité dans le temps (du … au …) et à un ou plusieurs sites.
//  • À la première ouverture, la personne indique prénom, nom et société ;
//    le téléphone s'en souvient (même appareil = mêmes fiches en cours).
//  • La fiche se remplit jour par jour ; « Terminer et envoyer » la transmet
//    au responsable, qui la vérifie et la valide avant l'envoi au MNA.
import { signalerPresence, identiteRetiree } from "./acces-presence.js";
import { creerT, lireLangue, ecrireLangue, LANGUES } from "./i18n-menage.js";
import { addDays, dateKey, fmtShort, esc } from "./astreinte-logic.js";
import { watchSites } from "./sites-data.js";
import { watchFiches, saveFiche, ficheId, journaliserConnexion } from "./fiches-data.js";
import { ajouterPhoto, watchPhotosFiche, supprimerPhoto } from "./fiches-photos.js";

const JOURS_SEMAINE = ["LUN", "MAR", "MER", "JEU", "VEN"];
const NOMS = { LUN: "Lundi", MAR: "Mardi", MER: "Mercredi", JEU: "Jeudi", VEN: "Vendredi", SAM: "Samedi", DIM: "Dimanche" };
// Samedi / dimanche : onglets en plus quand l'accès couvre le week-end de la
// semaine affichée (remplacement) ; ces jours-là, TOUTES les pièces et tâches.
const WEEKEND = ["SAM", "DIM"];
let JOURS = JOURS_SEMAINE;
function joursDeLaSemaine(inv, weekStart, site = null, data = null) {
  // Onglets de jours = jours de travail réels du site (union des jours de ses
  // pièces : Cécile Sauvage = lun/mer/ven). Samedi/dimanche uniquement s'ils ont
  // déjà été cochés (remplacement en cours). Le tout limité aux dates de l'accès.
  const TOUS = [...JOURS_SEMAINE, ...WEEKEND];
  let base = site ? JOURS_SEMAINE.filter(j => new Set((site.rooms || []).flatMap(r => r.days || [])).has(j)) : [...JOURS_SEMAINE];
  if (!base.length) base = [...JOURS_SEMAINE];
  const we = WEEKEND.filter(d => Object.keys(data?.cells || {}).some(k => data.cells[k] && k.endsWith("-" + d)));
  let jours = [...base, ...we];
  if (inv.debut) { const f = jours.filter(j => { const d = dateKey(addDays(new Date(weekStart + "T00:00:00"), TOUS.indexOf(j))); return d >= inv.debut && (!inv.fin || d <= inv.fin); }); if (f.length) jours = f; }
  return jours.length ? jours : base;
}

let state = { sites: [], fiches: [], photos: [] };
let ui = { weekStart: null, siteId: null, jour: null };
let photoSub = null, photoSubId = null; // abonnement aux photos de la fiche ouverte
let langue = lireLangue() || "";
let T = creerT(langue || "fr");
let signalerIdentite = () => {};
// Applique le sens d'écriture (arabe = droite à gauche) sur la fiche.
function appliquerSens() { if (conteneur) { conteneur.dir = T.rtl ? "rtl" : "ltr"; conteneur.style.textAlign = T.rtl ? "right" : ""; } }
let local = null, unsubs = [], conteneur = null, user = null, invitation = null, saveTimer = null, identite = null;

const cleIdentite = () => `presta-${invitation.id}`;
function lireIdentite() { try { return JSON.parse(localStorage.getItem(cleIdentite()) || "null"); } catch { return null; } }
function ecrireIdentite(v) { try { localStorage.setItem(cleIdentite(), JSON.stringify(v)); } catch { /* */ } }
const nomAgent = () => identite ? `${identite.prenom} ${identite.nom}${identite.societe ? ` (${identite.societe})` : ""}` : (invitation.label || "Prestataire");
export const sitesInvitation = (inv) => (Array.isArray(inv.sites) && inv.sites.length ? inv.sites : [{ id: inv.siteId, name: inv.siteName }]).filter(s => s && s.id);

const STYLE_GF = `<style>
      .gf{max-width:720px;margin:0 auto;display:flex;flex-direction:column;gap:12px}
      .gf-qui{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:13px;color:var(--text-dim)}
      .gf-qui button{background:none;border:none;color:var(--text-dim);text-decoration:underline;cursor:pointer;font:inherit;font-size:12px}
      .gf-sel{display:flex;gap:8px;flex-wrap:wrap}.gf-sel select{flex:1;min-width:160px;padding:10px;border-radius:10px;border:1px solid var(--border);background:var(--panel-alt);color:var(--text);font:inherit}
      .gf-jours{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}
      .gf-jours button{padding:9px 4px;border-radius:10px;border:1px solid var(--border);background:var(--panel);color:var(--text);font:inherit;font-size:13px;font-weight:700;cursor:pointer;display:flex;flex-direction:column;align-items:center}
      .gf-jours button small{font-weight:500;color:var(--text-dim);font-size:11px}.gf-jours button.on{background:#1baf7a;color:#fff;border-color:#1baf7a}.gf-jours button.on small{color:#eafff4}
      .gf-piece h3{margin:0 0 8px;font-size:15px}
      .gf-t{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--border)}.gf-t:first-of-type{border-top:none}
      .gf-t input[type=checkbox]{width:26px;height:26px;accent-color:#1baf7a;flex:none}
      .gf-t label{flex:1;font-size:14.5px}.gf-t.fait label{text-decoration:line-through;color:var(--text-dim)}
      .gf-t .gf-obs{width:100%;margin-top:4px;padding:6px 8px;border-radius:8px;border:1px solid var(--border);background:var(--panel-alt);color:var(--text);font:inherit;font-size:12.5px}
      .gf-id form{display:flex;flex-direction:column;gap:10px}.gf-id label{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600}.gf-id input{padding:11px;border-radius:10px;border:1px solid var(--border);background:var(--panel-alt);color:var(--text);font:inherit;font-size:15px;width:100%;box-sizing:border-box}
      .gf-bas{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.gf-bas .add-btn{padding:12px 16px}
      .gf-ok{background:#e9f8f0;color:#11845b;border:1px solid #bfe8d4;border-radius:10px;padding:10px 12px;font-weight:600}
      .gf-att{background:#fff4dc;color:#8a5a00;border:1px solid #f0c060;border-radius:10px;padding:10px 12px;font-weight:600}
    </style>`;

function cleanup() { unsubs.forEach(u => u()); unsubs = []; photoSub?.(); photoSub = null; photoSubId = null; }

export function mountGuestFiche(container, u, inv) {
  cleanup();
  conteneur = container; user = u; invitation = inv; identite = lireIdentite();
  // Nom retiré par le responsable (depuis « 👥 Qui l'utilise ») : on le redemande.
  if (identiteRetiree(inv, identite)) { try { localStorage.removeItem(cleIdentite()); } catch { /* */ } identite = null; }
  const presence = () => identite && signalerPresence({ lien: inv.id, type: "menage", prenom: identite.prenom, nom: identite.nom, societe: identite.societe, apercu: new URLSearchParams(location.search).get("apercu") === "1" });
  presence(); signalerIdentite = presence;
  const auj = dateKey(new Date());
  // Semaine affichée : celle d'aujourd'hui si elle fait partie de l'accès.
  const lundi = dateKey(addDays(new Date(), -((new Date().getDay() + 6) % 7)));
  // Accès permanent (sans date de fin) : semaine en cours + précédente (à partir du début).
  if (!inv.fin || !(inv.weeks || []).length) {
    const prec = dateKey(addDays(new Date(lundi + "T00:00:00"), -7)), debutL = inv.debut ? dateKey(addDays(new Date(inv.debut + "T00:00:00"), -((new Date(inv.debut + "T00:00:00").getDay() + 6) % 7))) : "";
    inv.weeks = [prec, lundi].filter(w => !debutL || w >= debutL);
    if (!inv.weeks.length) inv.weeks = [debutL || lundi];
  }
  ui.weekStart = inv.weeks.includes(lundi) ? lundi : inv.weeks[0];
  ui.siteId = sitesInvitation(inv)[0]?.id;
  JOURS = joursDeLaSemaine(inv, ui.weekStart);
  const j = ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"][(new Date().getDay() + 6) % 7];
  // Aujourd'hui s'il fait partie de l'accès ; sinon le 1er jour de week-end
  // ouvert (remplacement samedi / dimanche) ; sinon lundi.
  const avantDebut = inv.debut && dateKey(new Date()) < inv.debut;
  ui.jour = !avantDebut && ui.weekStart === lundi && JOURS.includes(j) ? j : JOURS[0];
  void auj;
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  unsubs.push(watchSites((s) => { state.sites = s; render(); }));
  unsubs.push(watchFiches((f) => { state.fiches = f; if (local && Date.now() < local.jusqua) { const i = f.findIndex(x => x.id === local.copie.id); if (i >= 0) f[i] = local.copie; else f.push(local.copie); } render(); }));
}

function currentFiche() {
  const site = state.sites.find(s => s.id === ui.siteId);
  const id = ficheId(ui.siteId, ui.weekStart, user.uid);
  const existing = state.fiches.find(f => f.id === id);
  if (existing) return { id, data: { cells: {}, obs: {}, chambres: [], ...existing }, site };
  return { id, site, data: {
    siteId: ui.siteId, siteName: site?.name || "", weekStart: ui.weekStart, weekEnd: dateKey(addDays(new Date(ui.weekStart + "T00:00:00"), 4)),
    agentUid: user.uid, agentNom: nomAgent(), prestataire: true, invitation: invitation.id, societe: identite?.societe || "",
    cells: {}, obs: {}, chambres: [], observationsGenerales: "", submitted: false,
  } };
}
function sauver(id, data, delai = 500) {
  if (invitation?.apercuResponsable || invitation?.consultationJusqua) return; // aperçu / consultation : rien n'est enregistré
  clearTimeout(saveTimer);
  data.agentNom = nomAgent(); data.prestataire = true; data.invitation = invitation.id; data.societe = identite?.societe || "";
  // Copie locale immédiate : l'écran ne revient pas en arrière en attendant Firestore.
  const i = state.fiches.findIndex(f => f.id === id), copie = { id, ...data, cells: { ...data.cells }, obs: { ...data.obs } };
  if (i >= 0) state.fiches[i] = copie; else state.fiches.push(copie);
  local = { copie, jusqua: Date.now() + 4000 };
  const etat = conteneur.querySelector("#gf-etat"); if (etat) etat.textContent = "⏳ " + T("enregistrement");
  saveTimer = setTimeout(async () => {
    try { await saveFiche(id, data); const e = conteneur.querySelector("#gf-etat"); if (e) e.textContent = "✓ " + T("enregistre"); }
    catch (err) { const e = conteneur.querySelector("#gf-etat"); if (e) e.textContent = "❌ " + T("pasEnregistre"); console.error(err); }
  }, delai);
}

// Écran de choix de la langue, à la première ouverture.
function ecranLangue() {
  appliquerSens();
  conteneur.innerHTML = `${STYLE_GF}<div class="gf"><div class="form-card gf-id">
    <h2 style="text-align:center">🌍 ${LANGUES.map(l => l.code === "fr" ? "Choisissez votre langue" : l.code === "ar" ? "اختر لغتك" : "").filter(Boolean).join(" · ")}<br><span style="font-weight:500;font-size:14px;color:var(--text-dim)">Choose your language</span></h2>
    <div class="gf-langues">${LANGUES.map(l => `<button class="gf-lang" data-lang="${l.code}"><span class="gf-lang-d">${l.drapeau}</span><b${l.rtl ? ' dir="rtl"' : ""}>${esc(l.nom)}</b></button>`).join("")}</div>
  </div></div>
  <style>.gf-langues{display:flex;flex-direction:column;gap:10px}.gf-lang{display:flex;align-items:center;gap:14px;padding:16px 18px;border:2px solid var(--border);border-radius:14px;background:var(--panel);color:var(--text);font:inherit;font-size:19px;cursor:pointer}.gf-lang:hover{border-color:#1baf7a}.gf-lang-d{font-size:26px}</style>`;
  conteneur.querySelectorAll("[data-lang]").forEach(b => b.addEventListener("click", () => {
    langue = b.dataset.lang; ecrireLangue(langue); T = creerT(langue); render();
  }));
}

function formulaireIdentite() {
  appliquerSens();
  conteneur.innerHTML = `${STYLE_GF}<div class="gf"><div class="form-card gf-id">
    <div class="gf-qui" style="justify-content:flex-end"><button id="gf-chg-langue">🌍 ${esc(T("langue"))}</button></div>
    <h2>👋 ${esc(T("bienvenue"))}</h2>
    <p class="hint">${esc(T("avantCommencer"))}</p>
    <form id="gf-id-form">
      <label>${esc(T("prenom"))}<input name="prenom" required autocomplete="given-name"></label>
      <label>${esc(T("nom"))}<input name="nom" required autocomplete="family-name"></label>
      <label>${esc(T("societe"))}<input name="societe" required autocomplete="organization" value="${esc(invitation.label || "")}"></label>
      <button class="add-btn">${esc(T("commencer"))} ✓</button>
    </form></div></div>`;
  conteneur.querySelector("#gf-chg-langue").addEventListener("click", () => { langue = ""; ecranLangue(); });
  conteneur.querySelector("#gf-id-form").addEventListener("submit", (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    identite = { prenom: String(f.get("prenom")).trim(), nom: String(f.get("nom")).trim(), societe: String(f.get("societe")).trim(), le: Date.now() };
    ecrireIdentite(identite); signalerIdentite(); render();
  });
}

// ---- 📋 Infos pratiques (adresse, itinéraire, codes, consignes, contact) ----
// Renseignées par le responsable (Paramètres › accès prestataires › ℹ️ Infos).
function infosPratiquesHTML(site) {
  const inf = invitation?.infos;
  if (!inf) return invitation?.apercuResponsable ? `<div class="gf-att">📋 Aucune info pratique pour cet accès : dans l'appli, Paramètres › accès prestataires, clique sur « ℹ️ Infos » sur la ligne de CET accès, enregistre, puis recharge cet aperçu.</div>` : "";
  const s = inf.sites?.[site?.id] || {};
  const tel = inf.contact?.tel ? String(inf.contact.tel).replace(/[^\d+]/g, "") : "";
  const blocs = [
    inf.message ? `<div class="gfi-msg">👋 ${esc(inf.message).replace(/\n/g, "<br>")}</div>` : "",
    s.adresse ? `<div class="gfi-l"><span>📍</span><div><b>Adresse</b><br>${esc(s.adresse)}<br><a class="gfi-btn" href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(s.adresse)}" target="_blank" rel="noopener">🧭 Itinéraire</a></div></div>` : "",
    (s.codes || []).length ? `<div class="gfi-l"><span>🔑</span><div><b>Boîte(s) à clés</b><br>${s.codes.map(c => esc(c)).join("<br>")}</div></div>` : "",
    s.consignes ? `<div class="gfi-l"><span>📝</span><div><b>Consignes</b><br>${esc(s.consignes).replace(/\n/g, "<br>")}</div></div>` : "",
    inf.contact?.nom || tel ? `<div class="gfi-l"><span>📞</span><div><b>Contact</b><br>${esc(inf.contact?.nom || "")}${tel ? ` — <a href="tel:${esc(tel)}">${esc(inf.contact.tel)}</a>` : ""}</div></div>` : "",
  ].filter(Boolean);
  if (!blocs.length) return "";
  return `<details class="gfi" ${ui.infosFermees ? "" : "open"}><summary>📋 Infos pratiques — ${esc(site?.name || "")}</summary>${blocs.join("")}</details>
    <style>.gfi{background:var(--panel,#fff);border:1px solid var(--border,#dde);border-radius:12px;padding:10px 14px;margin:0 0 12px}.gfi summary{font-weight:700;cursor:pointer;font-size:15px}
    .gfi-msg{margin:10px 0;padding:10px 12px;border-radius:10px;background:#fff8e1;color:#5a4500}.gfi-l{display:flex;gap:10px;margin:10px 0;line-height:1.45}.gfi-l>span{font-size:20px}
    .gfi-btn{display:inline-block;margin-top:6px;padding:7px 12px;border-radius:8px;background:#2e7d4f;color:#fff!important;text-decoration:none;font-weight:600}</style>`;
}

function render() {
  if (!conteneur) return;
  if (!document.contains(conteneur)) { cleanup(); return; }
  const apercuResp = !!invitation.apercuResponsable;
  if (!langue && !apercuResp) { ecranLangue(); return; }
  if (!langue) { langue = "fr"; T = creerT("fr"); }
  appliquerSens();
  if (apercuResp && !identite) identite = { prenom: "Aperçu", nom: "", societe: invitation.label || "" };
  if (!identite) { formulaireIdentite(); return; }
  if (!apercuResp) journaliserConnexion({ ecran: "prestataire", agentUid: user?.uid || "", agentNom: nomAgent(), prestataire: true, societe: identite?.societe || "", invitation: invitation?.id || "" });
  const a = document.activeElement; if (a && conteneur.contains(a) && a.matches("input:not([type=checkbox]), textarea")) return;
  const { id, data, site } = currentFiche();
  const sites = sitesInvitation(invitation);
  if (!site) { conteneur.innerHTML = `<div class="hint">Chargement du site…</div>`; return; }
  // Abonnement aux photos de la fiche ouverte (change avec le site / la semaine).
  if (photoSubId !== id) { photoSub?.(); photoSubId = id; state.photos = []; photoSub = watchPhotosFiche(id, (ph) => { state.photos = ph || []; render(); }); }
  const photosPiece = (nomRoom, j) => state.photos.filter(p => p.piece === nomRoom && (p.jour || "") === j).sort((a, b) => (a.moment === "avant" ? 0 : 1) - (b.moment === "avant" ? 0 : 1) || a.le - b.le);
  const consultation = !!invitation.consultationJusqua;
  const verrou = !!data.validee || consultation || !!invitation.apercuResponsable;
  // Jours affichés selon les jours de travail réels de CE site.
  JOURS = joursDeLaSemaine(invitation, ui.weekStart, site, data);
  if (!JOURS.includes(ui.jour)) ui.jour = JOURS[0];
  const jour = ui.jour;
  const itemsPiece = (ri, j) => { const r = site.rooms[ri]; if (!WEEKEND.includes(j) && !(r.days || []).includes(j)) return []; return (r.tasks || []).map((task, ti) => ({ ti, task, key: `${ri}-${ti}-${j}`, fait: !!data.cells[`${ri}-${ti}-${j}`] })); };
  const compteJour = (j) => { const l = (site.rooms || []).flatMap((_, ri) => itemsPiece(ri, j)); return { total: l.length, faits: l.filter(x => x.fait).length }; };
  const { total, faits } = compteJour(jour), pct = total ? Math.round(faits / total * 100) : 0;
  const sem = JOURS.reduce((acc, j) => { const c = compteJour(j); acc.t += c.total; acc.f += c.faits; return acc; }, { t: 0, f: 0 });
  const pctSem = sem.t ? Math.round(sem.f / sem.t * 100) : 0;
  const dJour = addDays(new Date(ui.weekStart + "T00:00:00"), [...JOURS_SEMAINE, ...WEEKEND].indexOf(jour));
  const pieces = (site.rooms || []).map((room, ri) => ({ room, ri, items: itemsPiece(ri, jour) })).filter(x => x.items.length);
  const r = 40, circ = 2 * Math.PI * r;
  const msg = !total ? T("pasDeTache") : faits === 0 ? T("cestParti") : faits === total ? T("toutFait") : faits / total >= 0.75 ? T("presqueFini", { n: total - faits }) : faits / total >= 0.5 ? T("plusMoitie", { n: total - faits }) : T("bienLance", { n: total - faits });
  conteneur.innerHTML = `${STYLE_GF}
    <div class="gf">
      <div class="gf-qui"><span>👤 ${esc(nomAgent())}</span><span style="display:flex;gap:10px"><button id="gf-chg-langue">🌍 ${esc(T("langue"))}</button><button id="gf-pas-moi">${esc(T("cenestpasmoi"))}</button></span></div>
      ${sites.length > 1 || invitation.weeks.length > 1 ? `<div class="gf-sel">
        ${sites.length > 1 ? `<select id="gf-site">${sites.map(s => `<option value="${esc(s.id)}" ${s.id === ui.siteId ? "selected" : ""}>🏠 ${esc(s.name)}</option>`).join("")}</select>` : ""}
        ${invitation.weeks.length > 1 ? `<select id="gf-week">${invitation.weeks.map(w => `<option value="${w}" ${w === ui.weekStart ? "selected" : ""}>Semaine du ${fmtShort(new Date(w + "T00:00:00"))}</option>`).join("")}</select>` : ""}
      </div>` : ""}
      ${infosPratiquesHTML(site)}
      ${invitation.apercuResponsable ? `<div class="gf-att" style="background:#eef1f6;color:#33449a;border-color:#c7d0e6">👁️ Aperçu responsable : c'est ce que verra le prestataire. Lecture seule, rien n'est enregistré.</div>` : ""}
      ${consultation ? `<div class="gf-att">👀 Consultation : voici le travail à faire sur chaque site et chaque jour. Tu pourras cocher les tâches à partir du ${new Date(invitation.consultationJusqua + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })}.</div>` : ""}
      ${data.validee ? `<div class="gf-ok">✅ ${esc(T("validee"))}</div>` : consultation ? "" : data.submitted ? `<div class="gf-att">📤 ${esc(T("envoyee"))}</div>` : ""}
      <div class="fj">
        <div class="fj-hero">
          <div class="fj-hero-txt">
            <div class="fj-bonjour">${esc(T("bonjour"))} ${esc(identite.prenom)} 👋</div>
            <div class="fj-date">${esc(T.jour(jour))} ${dJour.getDate()}/${String(dJour.getMonth() + 1).padStart(2, "0")} · ${esc(site.name)}</div>
            <div class="fj-msg">${esc(msg)}</div>
            <div class="fj-sem">${esc(T("semaine"))} : <b>${sem.f}/${sem.t}</b><span class="fj-sem-barre"><span style="width:${pctSem}%"></span></span></div>
          </div>
          <div class="fj-hero-anneau">
            <svg class="fj-anneau" viewBox="0 0 100 100" width="92" height="92" aria-hidden="true"><circle cx="50" cy="50" r="${r}" class="fj-anneau-fond"/><circle cx="50" cy="50" r="${r}" class="fj-anneau-val" stroke-dasharray="${circ}" stroke-dashoffset="${circ * (1 - pct / 100)}"/></svg>
            <div class="fj-anneau-txt"><b>${pct}%</b><span>${faits}/${total}</span></div>
          </div>
        </div>
        <div class="fj-jours">${JOURS.map(j => { const c = compteJour(j), fini = c.total > 0 && c.faits === c.total; return `<button class="fj-jour ${j === jour ? "actif" : ""} ${fini ? "fini" : ""}" data-jour="${j}"><span>${esc(T.jourCourt(j))}</span><small>${c.total ? (fini ? "✓" : `${c.faits}/${c.total}`) : "—"}</small></button>`; }).join("")}</div>
        <div class="fj-bravo ${total && faits === total ? "visible" : ""}"><span class="fj-bravo-emo">🎉</span><div><b>${esc(T("journeeTerminee"))}</b><br><small>${esc(T("toutesFaites"))}</small></div></div>
        <p class="hint" style="margin:0;text-align:right"><span id="gf-etat"></span></p>
        ${pieces.length ? "" : `<div class="fj-vide">☕ ${esc(T("aucuneTache"))}</div>`}
        ${pieces.map(({ room, ri, items }) => { const f = items.filter(x => x.fait).length, fini = f === items.length; return `
        <div class="fj-piece ${fini ? "finie" : ""}">
          <div class="fj-piece-tete"><div class="fj-piece-nom">${esc(T.data(room.name))}</div><div class="fj-piece-compte">${f}/${items.length}</div>${verrou ? "" : `<button class="fj-tout" data-tout="${ri}">${fini ? "↺ " + esc(T("toutDecocher")) : "✓ " + esc(T("toutFaitBtn"))}</button>`}</div>
          <div class="fj-piece-barre"><span style="width:${f / items.length * 100}%"></span></div>
          ${items.map(({ ti, task, key, fait }) => { const ko = `${ri}-${ti}`, obs = data.obs[ko] || ""; return `
          <div class="fj-tache ${fait ? "faite" : ""}">
            <button class="fj-coche" data-cell="${key}" aria-pressed="${fait}" aria-label="${esc(task.label)}" ${verrou ? "disabled" : ""}>
              <span class="fj-rond"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
              <span class="fj-label">${esc(T.data(task.label))}${task.freq ? `<em>${esc(T.freq(task.freq))}</em>` : ""}</span>
            </button>
            ${verrou ? "" : `<button class="fj-obs-btn ${obs ? "a-obs" : ""}" data-obs-btn="${ko}" title="${esc(T("remarquePlace"))}">💬</button>`}
            <div class="fj-obs ${obs ? "ouverte" : ""}" data-obs-zone="${ko}"><input data-obs="${ko}" value="${esc(obs)}" placeholder="${esc(T("remarquePlace"))}" ${verrou ? "disabled" : ""}></div>
          </div>`; }).join("")}
          <div class="fj-photos">
            ${verrou ? "" : `<label class="fj-photo-add avant">📷 ${esc(T("avant"))}<input type="file" accept="image/*" capture="environment" data-ph-room="${esc(room.name)}" data-ph-moment="avant" hidden></label>
            <label class="fj-photo-add apres">📷 ${esc(T("apres"))}<input type="file" accept="image/*" capture="environment" data-ph-room="${esc(room.name)}" data-ph-moment="apres" hidden></label>`}
            ${photosPiece(room.name, jour).map(p => `<figure class="fj-vign ${p.moment}"><img src="${esc(p.data || p.url || "")}" alt="" loading="lazy"><figcaption>${p.moment === "avant" ? esc(T("avant")) : p.moment === "apres" ? esc(T("apres")) : ""}</figcaption>${verrou ? "" : `<button class="fj-vign-del" data-ph-del="${esc(p.id)}" aria-label="✕">✕</button>`}</figure>`).join("")}
          </div>
        </div>`; }).join("")}
      </div>
      <div class="form-card"><label class="hint">${esc(T("obsGenerales"))}</label>
        <textarea id="gf-obs-generales" rows="3" style="width:100%;box-sizing:border-box;background:var(--panel-alt);border:1px solid var(--border);border-radius:8px;padding:9px;color:var(--text);font:inherit" ${verrou ? "disabled" : ""}>${esc(data.observationsGenerales || "")}</textarea></div>
      ${verrou ? "" : `<div class="gf-bas"><button class="add-btn" id="gf-submit">${data.submitted ? "↩️ " + esc(T("rouvrir")) : "📤 " + esc(T("terminerEnvoyer"))}</button></div>`}
    </div>`;

  const garderPos = (fn) => { const y = window.scrollY; fn(); render(); window.scrollTo(0, y); };
  conteneur.querySelectorAll("[data-cell]").forEach(b => b.addEventListener("click", () => garderPos(() => { data.cells[b.dataset.cell] = !data.cells[b.dataset.cell]; sauver(id, data, 300); })));
  conteneur.querySelectorAll("[data-tout]").forEach(b => b.addEventListener("click", () => garderPos(() => { const ri = +b.dataset.tout, l = itemsPiece(ri, jour), v = !l.every(x => x.fait); l.forEach(x => { data.cells[x.key] = v; }); sauver(id, data, 300); })));
  conteneur.querySelector(".gfi")?.addEventListener("toggle", (e) => { ui.infosFermees = !e.target.open; });
  conteneur.querySelectorAll("[data-obs-btn]").forEach(b => b.addEventListener("click", () => { const z = conteneur.querySelector(`[data-obs-zone="${b.dataset.obsBtn}"]`); z?.classList.toggle("ouverte"); z?.querySelector("input")?.focus(); }));
  conteneur.querySelector("#gf-chg-langue")?.addEventListener("click", () => { langue = ""; ecranLangue(); });
  conteneur.querySelector("#gf-pas-moi")?.addEventListener("click", () => { if (confirm(T("changer"))) { try { localStorage.removeItem(cleIdentite()); } catch { /* */ } identite = null; render(); } });
  conteneur.querySelector("#gf-site")?.addEventListener("change", (e) => { ui.siteId = e.target.value; render(); });
  conteneur.querySelector("#gf-week")?.addEventListener("change", (e) => { ui.weekStart = e.target.value; render(); });
  conteneur.querySelectorAll("[data-jour]").forEach(b => b.addEventListener("click", () => { ui.jour = b.dataset.jour; render(); }));
  conteneur.querySelectorAll("[data-obs]").forEach(inp => inp.addEventListener("input", () => { data.obs[inp.dataset.obs] = inp.value; conteneur.querySelector(`[data-obs-btn="${inp.dataset.obs}"]`)?.classList.toggle("a-obs", !!inp.value); sauver(id, data, 800); }));
  conteneur.querySelector("#gf-obs-generales")?.addEventListener("input", (e) => { data.observationsGenerales = e.target.value; sauver(id, data, 800); });
  // Photos par zone : avant / après (compressées, gardées hors ligne si pas de réseau).
  conteneur.querySelectorAll("[data-ph-room]").forEach(inp => inp.addEventListener("change", async (e) => {
    const fichier = e.target.files?.[0]; if (!fichier) return;
    const etat = conteneur.querySelector("#gf-etat"); if (etat) etat.textContent = "⏳ " + T("photoEnvoi");
    try {
      const { compresserImage } = await import("./demandes-photos.js");
      const dataUrl = await compresserImage(fichier);
      if (!state.fiches.some(x => x.id === id)) await saveFiche(id, data); // la fiche doit exister
      await ajouterPhoto({ ficheId: id, siteId: ui.siteId, siteName: site.name, weekStart: ui.weekStart, agentUid: user?.uid || "", agentNom: nomAgent(), piece: inp.dataset.phRoom, jour, moment: inp.dataset.phMoment || "", data: dataUrl, par: nomAgent(), societe: identite?.societe || "" });
      if (etat) etat.textContent = navigator.onLine ? "✓ " + T("photoOk") : "✓ " + T("photoHorsligne");
      setTimeout(() => { const el = conteneur.querySelector("#gf-etat"); if (el && /✓/.test(el.textContent)) el.textContent = ""; }, 4000);
    } catch (err) { if (etat) etat.textContent = ""; alert("Photo : " + (err?.message || err)); }
    finally { e.target.value = ""; }
  }));
  conteneur.querySelectorAll("[data-ph-del]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm(T("supprPhoto"))) return;
    try { await supprimerPhoto(b.dataset.phDel); } catch (err) { alert("Impossible : " + (err?.message || err)); }
  }));
  conteneur.querySelector("#gf-submit")?.addEventListener("click", () => {
    data.submitted = !data.submitted;
    if (data.submitted) data.envoyeeLe = Date.now(); else { data.validee = false; }
    clearTimeout(saveTimer); saveFiche(id, data).then(render).catch(err => alert("Envoi impossible : " + (err?.message || err)));
  });
  void dateKey;
}
