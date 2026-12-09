// espaces-verts.js — Feuilles de traçabilité des espaces verts (sites MNA).
// « Intervention » : l'agent espaces verts ouvre une feuille à chaque passage,
// choisit le site, coche ce qui a été fait (comme les fiches ménage MNA) et
// ajoute des photos avant / après. Le passage précédent du site est affiché à
// côté, et chaque prestation indique depuis quand elle n'a pas été faite.
// « Suivi » : par site, dernier passage, prestations en retard, historique
// complet et impression.
import { esc, dateKey } from "./astreinte-logic.js";
import { watchAssociations } from "./associations-data.js";
import { watchSitesDossiers } from "./site-dossier-data.js";
import { tableauEVHTML } from "./espaces-verts-stats.js";
import { toast, confirmDialog } from "./ui-feedback.js";
import { db } from "./firebase-init.js";
import { collection, query, where, getDocs, doc, onSnapshot, setDoc } from "./firestore-compte.js";
import {
  GROUPES, TACHES, watchPassages, creerPassage, majPassage, supprimerPassage, effacerPassageComplet,
  watchPhotosPassage, ajouterPhotoEV, majPhotoEV, supprimerPhotoEV, dernieresDates, joursDepuis, retardsSite,
} from "./espaces-verts-data.js";
import { srcSur } from "./src-securise.js";

const EDITEURS = ["super_admin", "admin", "n1"];
const MOMENTS = { avant: "Avant", apres: "Après", "": "Autre" };

let conteneur = null, user = null, vue = "intervention";
let sites = [], passages = null, erreur = "", sitesAssos = [], sitesDossiers = [];
// Sites MNA : ceux des Dossiers de site (groupe / association / nom contenant « MNA ») ;
// à défaut, ceux du groupe « MNA » dans Associations & Sites.
// + les sites ajoutés à la main dans l'appli (⚙️ Gérer la liste), moins ceux retirés.
// Liste enregistrée dans config/espaces-verts-sites : modifiable sans toucher au code.
let cfgEV = { ajoutes: [], masques: [] }, tousNomsSites = [], nomsDossiers = [], nomsAssos = [];
const CFG_REF = () => doc(db, "config", "espaces-verts-sites");
const majSites = () => {
  const base = sitesDossiers.length ? sitesDossiers : sitesAssos;
  const vus = new Set(), masques = new Set(cfgEV.masques || []);
  sites = [...base, ...(cfgEV.ajoutes || []).map(a => ({ id: "mna-" + slug(a.nom), name: a.nom, association: a.association || "", ajoute: true }))]
    .filter(x => x.name && !masques.has(x.id) && !vus.has(x.id) && vus.add(x.id))
    .sort((a, b) => (a.name || "").localeCompare(b.name || "", "fr"));
  tousNomsSites = [...new Set([...nomsDossiers, ...nomsAssos])].sort((a, b) => a.localeCompare(b, "fr"));
};
let ui = { gererSites: false, passageId: null, siteChoisi: "", date: dateKey(new Date()), ouvertsSuivi: new Set(), anneeImpr: new Date().getFullYear() };
let photos = [], photosPrec = [], unsubPhotos = null, unsubPhotosPrec = null, suiviPhotos = null, suiviPrecId = null;
let unsubs = [], saveTimer = null, statut = "", enAttente = null, renduDiffere = false;

// Une feuille validée par le responsable n'est plus modifiable par l'agent.
const peutModifier = (p) => p && (EDITEURS.includes(user?.role) || (p.agentUid === user?.uid && !p.valide));
// Sites MNA = ceux du groupe « MNA » dans Administration > Associations &
// Sites (même liste que le reste de l'appli) : un site ajouté là-bas apparaît
// ici tout seul.
const slug = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const sitesMNA = () => sites;
function sitesDepuisAssociations(assos) {
  const l = [];
  for (const a of assos || []) for (const st of a.sites || []) {
    if (/MNA/i.test(st.groupe || "") || /MNA/i.test(a.nom || "")) l.push({ id: "mna-" + slug(st.nom), name: st.nom, association: a.nom });
  }
  return l;
}
const fmt = (iso) => iso ? new Date(iso + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }) : "";
const fmtCourt = (iso) => iso ? new Date(iso + "T00:00:00").toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }) : "";
const ilYa = (j) => j <= 0 ? "aujourd'hui" : j === 1 ? "hier" : `il y a ${j} j`;
const tri = (a, b) => (b.date || "").localeCompare(a.date || "") || (b.creeLe?.seconds || 0) - (a.creeLe?.seconds || 0);
const labelTache = (cle) => TACHES.find(t => t.cle === cle)?.label || cle;
const tachesFaites = (p) => TACHES.filter(t => p.taches?.[t.cle]);

function nettoyer() {
  envoyer();
  unsubs.forEach(u => u()); unsubs = [];
  unsubPhotos?.(); unsubPhotos = null; unsubPhotosPrec?.(); unsubPhotosPrec = null; suiviPhotos?.(); suiviPhotos = null;
}

function monter(container, u, quelleVue) {
  nettoyer();
  conteneur = container; user = u; vue = quelleVue;
  if (!container.dataset.evEcoute) {
    container.addEventListener("click", surClic);
    container.addEventListener("input", surSaisie);
    container.addEventListener("change", surChangement);
    container.addEventListener("focusout", () => setTimeout(() => { if (renduDiffere) render(); }, 0));
    container.dataset.evEcoute = "1";
  }
  container.innerHTML = `<div class="hint" style="padding:24px;text-align:center">Chargement…</div>`;
  unsubs.push(watchAssociations(a => {
    sitesAssos = sitesDepuisAssociations(a);
    nomsAssos = (a || []).flatMap(x => (x.sites || []).map(st => st.nom)).filter(Boolean);
    majSites(); render();
  }));
  unsubs.push(onSnapshot(CFG_REF(), (snap) => {
    const d = snap.exists() ? snap.data() : {};
    cfgEV = { ajoutes: Array.isArray(d.ajoutes) ? d.ajoutes : [], masques: Array.isArray(d.masques) ? d.masques : [] };
    majSites(); render();
  }, (e) => { console.warn("Liste des sites espaces verts :", e); }));
  unsubs.push(watchSitesDossiers(l => {
    const vus = new Set();
    nomsDossiers = (l || []).filter(d => !d.supprimeLe && d.nom).map(d => d.nom);
    sitesDossiers = (l || []).filter(d => !d.supprimeLe && (/MNA/i.test(d.groupe || "") || /MNA/i.test(d.association || "") || /MNA/i.test(d.nom || "")))
      .map(d => ({ id: "mna-" + slug(d.nom), name: d.nom, association: d.association || "Agropolis" }))
      .filter(x => x.name && !vus.has(x.id) && vus.add(x.id)).sort((a, b) => (a.name || "").localeCompare(b.name || "", "fr"));
    majSites(); render();
  }));
  unsubs.push(watchPassages((l, e) => {
    if (e) { erreur = /permission/i.test(e.message || "") ? "Accès refusé : publie la dernière version des règles Firestore (blocs « espaces-verts »)." : (e.message || String(e)); passages = []; }
    else { passages = l; erreur = ""; }
    render();
  }));
}
if (typeof window !== "undefined") window.addEventListener("pagehide", () => { envoyer(); });
export const mountEspacesVertsIntervention = (c, u) => monter(c, u, "intervention");
export const mountEspacesVertsSuivi = (c, u) => monter(c, u, "suivi");

// ---------- Photos ----------
async function compresserPhoto(fichier) {
  const url = URL.createObjectURL(fichier);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error("Image illisible")); i.src = url; });
    const max = 820, k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    let q = 0.58, out = c.toDataURL("image/jpeg", q);
    while (out.length > 80000 && q > 0.3) { q -= 0.08; out = c.toDataURL("image/jpeg", q); }
    return out;
  } finally { URL.revokeObjectURL(url); }
}

function suivrePhotos(id, prec) {
  if (id === undefined) return;
  if (!prec) {
    unsubPhotos?.(); photos = []; unsubPhotos = id ? watchPhotosPassage(id, l => { photos = l; render(); }) : null;
  } else {
    if (id === suiviPrecId) return;
    suiviPrecId = id; unsubPhotosPrec?.(); photosPrec = [];
    unsubPhotosPrec = id ? watchPhotosPassage(id, l => { photosPrec = l; render(); }) : null;
  }
}

// ---------- Sauvegarde ----------
function passageOuvert() { return (passages || []).find(p => p.id === ui.passageId) || null; }
function passagePrecedent(p) {
  return (passages || []).filter(x => x.siteId === p.siteId && x.id !== p.id && (x.date < p.date || (x.date === p.date && (x.creeLe?.seconds || 0) < (p.creeLe?.seconds || Infinity))))
    .sort(tri)[0] || null;
}
// Les champs modifiés s'accumulent et partent ensemble : cocher une case
// puis taper une précision juste après n'annule pas l'enregistrement de la case.
function sauverPlusTard(id, champs, delai = 700) {
  const p = (passages || []).find(x => x.id === id); if (p) Object.assign(p, champs);
  enAttente = { id, champs: { ...(enAttente?.id === id ? enAttente.champs : {}), ...champs } };
  statut = "⏳ Enregistrement…"; majStatut();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(envoyer, delai);
}
async function envoyer() {
  clearTimeout(saveTimer); saveTimer = null;
  const lot = enAttente; enAttente = null;
  if (!lot) return;
  try { await majPassage(lot.id, lot.champs); statut = "✅ Enregistré"; }
  catch (e) { console.error(e); statut = "❌ Échec de l'enregistrement : " + (e.message || e); toast(statut, "error"); }
  majStatut();
}
function majStatut() { const el = conteneur?.querySelector(".ev-statut"); if (el) el.textContent = statut; }

// ---------- Gestion de la liste des sites (responsables) ----------
// Affichée dans la ⚙️ de la tuile Espaces verts (panneau Paramètres).
function gestionSitesHTML() {
  const dispo = tousNomsSites.filter(n => !sites.some(s => s.id === "mna-" + slug(n)));
  return `<div class="ev-gestion">
    <div class="hint">Ajoute ou retire un site : le changement est visible tout de suite par l'agent. Les passages déjà faits sont conservés.</div>
    <div class="ev-gest-liste">${sites.map(s => `<span class="ev-gest-site">🏡 ${esc(s.name)} <button type="button" class="del-btn" data-ev-retirer="${esc(s.id)}" title="Retirer de la liste">✕</button></span>`).join("") || `<span class="hint">Liste vide.</span>`}</div>
    <div class="ev-gest-ajout">
      <input class="ev-nv-site" list="ev-sites-dispo" placeholder="Nom du site (ex. Résidence Les Prêles)">
      <datalist id="ev-sites-dispo">${dispo.map(n => `<option value="${esc(n)}">`).join("")}</datalist>
      <button type="button" class="nav-btn" data-ev-ajouter>➕ Ajouter</button>
    </div>
    ${(cfgEV.masques || []).length ? `<div class="hint">Retirés : ${(cfgEV.masques || []).map(id => `<button type="button" class="ev-lien" data-ev-remettre="${esc(id)}">↩️ ${esc(id.replace(/^mna-/, "").replace(/-/g, " "))}</button>`).join(" ")}</div>` : ""}
  </div>`;
}
let paramCont = null;
function renderParam() { if (paramCont && document.contains(paramCont)) paramCont.innerHTML = gestionSitesHTML(); else paramCont = null; }
export function mountParametresEV(container, u) {
  paramCont = container; if (!user) user = u;
  container.addEventListener("click", (e) => clicSites(e.target, container));
  renderParam();
}
const sauverCfg = async (patch, msg) => {
  try { await setDoc(CFG_REF(), { ...patch, majLe: Date.now(), majPar: user?.nom || user?.email || "" }, { merge: true }); toast(msg, "success"); }
  catch (err) { toast("Échec de l'enregistrement : " + (err.message || err), "error"); }
};

// ---------- Rendu : intervention ----------
// Accueil au même format que les poubelles : Ma journée / Toute la semaine / Historique.
const NJ_EV = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const lundiEV = (iso) => { const d = new Date(iso + "T12:00"); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dateKey(d); };
const plusJ = (iso, n) => { const d = new Date(iso + "T12:00"); d.setDate(d.getDate() + n); return dateKey(d); };
const SVG_EV = `<span class="fj-rond"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>`;
function vueChoix() {
  const mna = sitesMNA(), ed = EDITEURS.includes(user?.role), auj = dateKey(new Date());
  if (!["jour", "semaine", "historique"].includes(ui.vueEV)) ui.vueEV = "jour";
  if (!ui.jourEV) ui.jourEV = auj;
  const lun = lundiEV(ui.jourEV), jours = NJ_EV.map((_, i) => plusJ(lun, i));
  const tous = passages || [];
  const duJour = (iso) => tous.filter(p => p.date === iso);
  const visites = new Set(tous.filter(p => jours.includes(p.date)).map(p => p.siteId));
  const nbSem = mna.filter(s => visites.has(s.id)).length, pct = mna.length ? Math.round(nbSem / mna.length * 100) : 0, r = 40, circ = 2 * Math.PI * r;
  const prenom = (String(user?.nom || "").trim().split(/[\s@]+/)[0] || "").replace(/^./, m => m.toUpperCase());
  const etat = (p) => p.valide ? `<span class="ev-etat ok">✅ Validée</span>` : p.envoye ? `<span class="ev-etat att">⏳ Envoyée</span>` : `<span class="ev-etat cours">✏️ En cours</span>`;
  const derDe = (id) => tous.filter(p => p.siteId === id).sort(tri)[0];
  const retDe = (id) => passages ? retardsSite(passages, id).filter(x => !x.jamais).length : 0;
  const possible = ui.jourEV <= auj;
  const ligneSite = (s, iso) => {
    const faits = duJour(iso).filter(p => p.siteId === s.id), ret = retDe(s.id), der = derDe(s.id);
    if (faits.length) return faits.map(p => { const n = tachesFaites(p).length;
      return `<div class="fj-tache pb-t faite" data-ouvrir="${esc(p.id)}"><button class="fj-coche" aria-pressed="true">${SVG_EV}
        <span class="fj-label">🏡 ${esc(s.name)}<small class="fj-derniere">${n ? tachesFaites(p).map(t => esc(t.label)).join(", ") : "rien de coché"} · ${esc(p.agentNom || "")}</small></span></button>${etat(p)}</div>`; }).join("");
    const info = (der ? `Dernier passage ${ilYa(joursDepuis(der.date))} (${fmtCourt(der.date)})` : "Jamais d'intervention") + (ret ? ` · ${ret} prestation${ret > 1 ? "s" : ""} en retard` : "");
    return `<div class="fj-tache pb-t ${ret ? "pb-retard" : ""}"><button class="fj-coche" ${possible ? `data-ev-faire="${esc(s.id)}"` : ""} aria-pressed="false">${SVG_EV}
      <span class="fj-label">🏡 ${esc(s.name)}<small class="fj-derniere">${info}</small></span></button>
      ${possible ? `<button class="pb-cam" data-ev-faire="${esc(s.id)}">📝 Faire</button>` : ""}</div>`;
  };
  const navSem = `<div class="pt-sem"><button class="nav-btn" data-ev-sem="-1">‹</button><div><b>Semaine du ${new Date(lun + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}</b>${lun !== lundiEV(auj) ? `<small><a href="#" data-ev-auj>↩ revenir à aujourd'hui</a></small>` : ""}</div><button class="nav-btn" data-ev-sem="1">›</button></div>`;
  let corps = "";
  if (ui.vueEV === "jour") {
    const faitsJ = mna.filter(s => duJour(ui.jourEV).some(p => p.siteId === s.id));
    const enRetard = mna.filter(s => retDe(s.id) && !faitsJ.includes(s));
    const autres = mna.filter(s => !faitsJ.includes(s) && !enRetard.includes(s));
    const dj = new Date(ui.jourEV + "T12:00");
    corps = `<div class="fj">
      <div class="fj-hero"><div class="fj-hero-txt">
          <div class="fj-bonjour">Bonjour ${esc(prenom)} 👋</div>
          <div class="fj-date">${dj.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })} · Espaces verts MNA</div>
          <div class="fj-msg">${faitsJ.length ? `${faitsJ.length} site${faitsJ.length > 1 ? "s" : ""} fait${faitsJ.length > 1 ? "s" : ""} ce jour-là 💪` : possible ? "Touche « Faire » sur le site où tu interviens." : "Jour à venir."}</div>
          <div class="fj-sem">Sites passés cette semaine : <b>${nbSem}/${mna.length}</b><span class="fj-sem-barre"><span style="width:${pct}%"></span></span></div>
        </div>
        <div class="fj-hero-anneau"><svg class="fj-anneau" viewBox="0 0 100 100" width="92" height="92" aria-hidden="true"><circle cx="50" cy="50" r="${r}" class="fj-anneau-fond"/><circle cx="50" cy="50" r="${r}" class="fj-anneau-val" stroke-dasharray="${circ}" stroke-dashoffset="${circ * (1 - pct / 100)}"/></svg>
          <div class="fj-anneau-txt"><b>${pct}%</b><span>${nbSem}/${mna.length}</span></div></div></div>
      ${navSem}
      <div class="fj-jours" style="grid-template-columns:repeat(7,1fr)">${jours.map((j, i) => { const n = new Set(duJour(j).map(p => p.siteId)).size;
        return `<button class="fj-jour ${j === ui.jourEV ? "actif" : ""} ${n ? "fini" : ""}" data-ev-j="${j}"><span>${NJ_EV[i]}</span><small>${n ? `${n} site${n > 1 ? "s" : ""}` : "—"}</small></button>`; }).join("")}</div>
      ${faitsJ.length ? `<div class="fj-piece finie"><div class="fj-piece-tete"><div class="fj-piece-nom">✅ Faits ce jour</div><div class="fj-piece-compte">${faitsJ.length}</div></div>${faitsJ.map(s => ligneSite(s, ui.jourEV)).join("")}</div>` : ""}
      ${enRetard.length ? `<div class="fj-piece pb-piece-retard"><div class="fj-piece-tete"><div class="fj-piece-nom">⚠️ En retard</div><div class="fj-piece-compte">${enRetard.length}</div></div>${enRetard.map(s => ligneSite(s, ui.jourEV)).join("")}</div>` : ""}
      <div class="fj-piece"><div class="fj-piece-tete"><div class="fj-piece-nom">🏡 Autres sites</div><div class="fj-piece-compte">${autres.length}</div></div>${autres.map(s => ligneSite(s, ui.jourEV)).join("") || `<div class="hint">—</div>`}</div>
      <p class="hint">📝 « Faire » ouvre la feuille du site pour ce jour : tu coches les prestations et tu ajoutes les photos avant / après.</p>
    </div>`;
  } else if (ui.vueEV === "semaine") {
    corps = `${navSem}<div class="form-card"><h3 style="margin:0 0 12px;font-size:14px;color:var(--gold)">🌿 Espaces verts MNA</h3>
      <div class="table-wrap" style="border:none"><table class="pb-tab"><thead><tr><th>Site</th>${jours.map((j, i) => `<th style="text-align:center">${NJ_EV[i]}<br><small>${new Date(j + "T12:00").getDate()}</small></th>`).join("")}</tr></thead>
      <tbody>${mna.map(s => `<tr><td>${esc(s.name)}${retDe(s.id) ? " ⚠️" : ""}</td>${jours.map(j => { const l = duJour(j).filter(p => p.siteId === s.id);
        if (l.length) return `<td style="text-align:center">${l.map(p => `<button class="pb-case ok" data-ouvrir="${esc(p.id)}" title="${esc(tachesFaites(p).map(t => t.label).join(", "))}">✅</button>`).join("")}</td>`;
        return `<td style="text-align:center">${j <= auj ? `<button class="pb-case" data-ev-faire="${esc(s.id)}" data-ev-date="${j}" title="Faire une feuille ce jour-là">⬜</button>` : `<span style="color:var(--text-dim)">—</span>`}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>
      <p class="hint" style="margin:8px 0 0">✅ intervention faite (touche pour l'ouvrir) · ⬜ touche pour faire une feuille ce jour-là · ⚠️ prestations en retard.</p></div>`;
  } else {
    const miens = tous.filter(p => ed || p.agentUid === user?.uid).sort(tri).slice(0, 40);
    corps = `<div class="fj-piece"><div class="fj-piece-tete"><div class="fj-piece-nom">🗂️ ${ed ? "Dernières interventions" : "Mes dernières interventions"}</div><div class="fj-piece-compte">${miens.length}</div></div>
      ${miens.length ? miens.map(p => { const n = tachesFaites(p).length;
        return `<div class="ev-ligne" data-ouvrir="${esc(p.id)}">
          <div><b>${esc(p.siteName || "")}</b> · ${esc(fmt(p.date))} ${etat(p)}<br><small class="hint">${ed ? esc(p.agentNom || "") + " · " : ""}${n ? `${n} prestation${n > 1 ? "s" : ""} : ${tachesFaites(p).map(t => esc(t.label)).join(", ")}` : "rien de coché"}</small></div>
          ${user?.role === "super_admin" ? `<button class="del-btn" data-ev-del="${esc(p.id)}" title="Effacer ce passage">🗑️</button>` : `<span>›</span>`}
        </div>`; }).join("") : `<div class="hint">Aucune intervention pour l'instant.</div>`}</div>`;
  }
  return `<div class="stack pb"><div class="fj-vues">${[["jour", "📱 Ma journée"], ["semaine", "📋 Toute la semaine"], ["historique", "🗂️ Historique"]].map(([k, l]) => `<button class="${ui.vueEV === k ? "actif" : ""}" data-ev-v="${k}">${l}</button>`).join("")}</div>${corps}</div>`;
}

function blocPrecedent(prec) {
  if (!prec) return `<div class="form-card ev-prec"><b>📋 Passage précédent</b><div class="hint">C'est le premier passage enregistré sur ce site.</div></div>`;
  suivrePhotos(prec.id, true);
  return `<details class="form-card ev-prec" open>
    <summary><b>📋 Passage précédent : ${esc(fmt(prec.date))}</b> <small class="hint">(${ilYa(joursDepuis(prec.date))}, ${esc(prec.agentNom || "")})</small></summary>
    <div class="ev-chips">${tachesFaites(prec).map(t => `<span class="ev-chip">✔ ${esc(t.label)}${prec.obs?.[t.cle] ? ` — ${esc(prec.obs[t.cle])}` : ""}</span>`).join("") || `<span class="hint">Rien de coché.</span>`}</div>
    ${prec.observations ? `<div class="ev-obs">💬 ${esc(prec.observations)}</div>` : ""}
    ${photosPrec.length ? `<div class="ev-photos">${photosPrec.map(ph => `<figure class="ev-ph"><img src="${srcSur(ph.data)}" alt="" data-voir><figcaption>${esc(MOMENTS[ph.moment || ""])}${ph.legende ? " · " + esc(ph.legende) : ""}</figcaption></figure>`).join("")}</div>` : ""}
  </details>`;
}

function vueFeuille(p) {
  const modif = peutModifier(p);
  const avant = dernieresDates(passages, p.siteId, p.date);
  const mois = new Date(p.date + "T00:00:00").getMonth() + 1;
  const ligne = (t) => {
    const fait = !!p.taches?.[t.cle];
    const der = avant[t.cle];
    const j = der ? joursDepuis(der, new Date(p.date + "T00:00:00")) : null;
    const enRetard = t.jours && (!t.saison || t.saison.includes(mois)) && j !== null && j > Math.round(t.jours * 1.25);
    const info = der ? `dernière fois le ${fmtCourt(der)} (${j} j)` : (t.jours ? "jamais faite ici" : "");
    return `<div class="fj-tache ${fait ? "faite" : ""}">
      <button class="fj-coche ev-coche" data-tache="${esc(t.cle)}" aria-pressed="${fait}" ${modif ? "" : "disabled"}>
        <span class="fj-rond"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
        <span class="fj-label">${esc(t.label)}${info ? `<small class="fj-derniere ${enRetard ? "ev-retard" : ""}">${enRetard ? "⚠️ " : ""}${esc(info)}</small>` : ""}</span>
      </button>
      ${fait ? `<input class="ev-note" data-note="${esc(t.cle)}" value="${esc(p.obs?.[t.cle] || "")}" placeholder="Précision (facultatif)" ${modif ? "" : "disabled"}>` : ""}
    </div>`;
  };
  const vignettes = photos.map(ph => `<figure class="ev-ph"><img src="${srcSur(ph.data)}" alt="" data-voir>
      <figcaption>
        <select data-ph-moment="${esc(ph.id)}" ${modif ? "" : "disabled"}>${Object.entries(MOMENTS).map(([k, v]) => `<option value="${k}" ${(ph.moment || "") === k ? "selected" : ""}>${v}</option>`).join("")}</select>
        <input data-ph-leg="${esc(ph.id)}" value="${esc(ph.legende || "")}" placeholder="Légende" ${modif ? "" : "disabled"}>
        ${modif ? `<button class="del-btn" data-ph-del="${esc(ph.id)}" title="Supprimer">🗑️</button>` : ""}
      </figcaption></figure>`).join("");
  return `
    <div class="ev-entete">
      <button class="nav-btn" data-act="retour">← Retour</button>
      <small class="ev-statut hint">${esc(statut)}</small>
    </div>
    ${(() => { const faits = TACHES.filter(t => p.taches?.[t.cle]).length, total = TACHES.length, pct = total ? Math.round(faits / total * 100) : 0, r = 40, c = 2 * Math.PI * r;
      return `<div class="fj ev-fj"><div class="fj-hero">
        <div class="fj-hero-txt">
          <div class="fj-bonjour">🌿 ${esc(p.siteName || "")}</div>
          <div class="fj-date">${esc(fmt(p.date))} · ${esc(p.agentNom || "")}</div>
          <div class="fj-msg">${faits ? `${faits} tâche${faits > 1 ? "s" : ""} cochée${faits > 1 ? "s" : ""} pour ce passage.` : "Coche ce qui a été fait pendant ce passage."}</div>
        </div>
        <div class="fj-hero-anneau"><svg class="fj-anneau" viewBox="0 0 100 100" width="92" height="92" aria-hidden="true"><circle cx="50" cy="50" r="${r}" class="fj-anneau-fond"/><circle cx="50" cy="50" r="${r}" class="fj-anneau-val" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct / 100)}"/></svg>
          <div class="fj-anneau-txt"><b>${pct}%</b><span>${faits}/${total}</span></div></div>
      </div></div>`; })()}
    <div class="ev-grille">
      <div>
        <div class="fj">${GROUPES.map((g, gi) => { const f = g.taches.filter(t => p.taches?.[t.cle]).length, n = g.taches.length, fini = n && f === n;
          return `<div class="fj-piece ${fini ? "finie" : ""}">
          <div class="fj-piece-tete"><div class="fj-piece-nom">${g.icone} ${esc(g.nom)}</div><div class="fj-piece-compte">${f}/${n}</div>${modif ? `<button class="fj-tout" data-ev-tout="${gi}">${fini ? "↺ Tout décocher" : "✓ Tout fait"}</button>` : ""}</div>
          <div class="fj-piece-barre"><span style="width:${n ? f / n * 100 : 0}%"></span></div>
          ${g.taches.map(ligne).join("")}</div>`; }).join("")}</div>
        <div class="form-card">
          <b>💬 Observations</b>
          <textarea class="ev-observations" rows="3" placeholder="Problème constaté, matériel, à prévoir au prochain passage…" ${modif ? "" : "disabled"}>${esc(p.observations || "")}</textarea>
        </div>
        <div class="form-card">
          <b>📷 Photos</b>
          ${modif ? `<div class="ev-ph-btns">${["avant", "apres", ""].map(m => `<button type="button" class="nav-btn" data-ph-prendre="${m}">📷 ${MOMENTS[m]}</button>`).join("")}</div>` : ""}
          <div class="ev-photos">${vignettes || `<span class="hint">Aucune photo.</span>`}</div>
        </div>
        ${p.valide ? `<div class="ev-ok">✅ Feuille vérifiée et validée${p.validePar ? ` par ${esc(p.validePar)}` : ""}</div>` : p.envoye ? `<div class="hint" style="color:#b07000;font-weight:600">⏳ Envoyée au responsable — en attente de vérification</div>` : ""}
        <div class="ev-actions">
          ${EDITEURS.includes(user?.role)
            ? (p.valide ? `<button class="nav-btn" data-act="devalider">↩ Annuler la validation</button>` : `<button class="nav-btn ev-gros" data-act="valider" style="background:#11845b;color:#fff;border-color:#11845b">✅ Valider la feuille</button>`) + `<button class="nav-btn ev-gros" data-act="retour">← Retour</button>`
            : (p.envoye ? `<button class="nav-btn ev-gros" data-act="retour">← Retour</button>` : `<button class="nav-btn ev-gros" data-act="envoyer">📤 Terminer et envoyer au responsable</button>`)}
          ${modif ? `<button class="nav-btn" data-act="supprimer">🗑️ Supprimer cette feuille</button>` : ""}
        </div>
      </div>
      <div>${blocPrecedent(passagePrecedent(p))}</div>
    </div>`;
}

// ---------- Rendu : suivi ----------
function vueSuivi() {
  const annee = ui.anneeImpr;
  const aVerifier = EDITEURS.includes(user?.role) ? passages.filter(p => p.envoye && !p.valide).sort(tri) : [];
  return `
    ${aVerifier.length ? `<div class="form-card ev-averifier"><b>⏳ ${aVerifier.length} feuille${aVerifier.length > 1 ? "s" : ""} à vérifier</b><div class="hint">Envoyées par l'agent. Ouvre-la, corrige si besoin, puis « ✅ Valider la feuille ».</div>
      ${aVerifier.map(p => `<div class="ev-ligne" data-ouvrir="${esc(p.id)}"><div><b>${esc(p.siteName || "")}</b> · ${esc(fmt(p.date))}<br><small class="hint">${esc(p.agentNom || "")} · ${tachesFaites(p).length} prestation(s) cochée(s)</small></div><span>👉</span></div>`).join("")}</div>` : ""}
    <div class="form-card ev-barre">
      <b>🌿 Suivi des espaces verts</b>
      <span class="ev-vues"><button type="button" class="${ui.suiviVue !== "detail" ? "actif" : ""}" data-ev-vue="stats">📊 Tableau de bord</button><button type="button" class="${ui.suiviVue === "detail" ? "actif" : ""}" data-ev-vue="detail">📜 Détail et impression</button></span>
      ${user?.role === "super_admin" && passages.length ? `<button type="button" class="del-btn ev-tout-effacer" data-ev-tout-effacer>🧹 Tout effacer (tests)</button>` : ""}
      <label class="hint">Année à imprimer <select class="ev-annee">${[0, 1, 2].map(k => new Date().getFullYear() - k).map(a => `<option ${a === annee ? "selected" : ""}>${a}</option>`).join("")}</select></label>
    </div>
    ${ui.suiviVue !== "detail" ? tableauEVHTML(passages, sitesMNA()) : sitesMNA().map(s => {
      const liste = passages.filter(p => p.siteId === s.id).sort(tri);
      const dernier = liste[0];
      const retards = retardsSite(passages, s.id);
      const ouvert = ui.ouvertsSuivi.has(s.id);
      return `<div class="form-card ev-carte">
        <div class="ev-carte-tete">
          <div><b>🏡 ${esc(s.name)}</b><br><small class="hint">${dernier ? `Dernier passage : ${esc(fmt(dernier.date))} (${ilYa(joursDepuis(dernier.date))}, ${esc(dernier.agentNom || "")})` : "Aucun passage enregistré"} · ${liste.filter(p => (p.date || "").startsWith(String(new Date().getFullYear()))).length} passage(s) cette année</small></div>
          <div class="ev-actions">
            <button class="nav-btn" data-histo="${esc(s.id)}">${ouvert ? "▲ Masquer" : "📜 Historique"}</button>
            <button class="nav-btn" data-imprimer="${esc(s.id)}" ${liste.length ? "" : "disabled"}>🖨️ Imprimer</button>
          </div>
        </div>
        ${retards.length ? `<div class="ev-chips">${retards.map(r => `<span class="ev-chip ${r.jamais ? "" : "ev-chip-retard"}">${r.jamais ? "⚪" : "⚠️"} ${esc(r.label)} ${r.jamais ? "— jamais faite" : `— ${r.depuis} j (prévu tous les ${r.jours} j)`}</span>`).join("")}</div>` : dernier ? `<div class="ev-ok">✅ Rien en retard</div>` : ""}
        ${ouvert ? (liste.length ? liste.map(p => `
          <div class="ev-ligne" data-ouvrir="${esc(p.id)}">
            <div><b>${esc(fmt(p.date))}</b> · ${esc(p.agentNom || "")}<br>
              <small>${tachesFaites(p).map(t => esc(t.label) + (p.obs?.[t.cle] ? ` (${esc(p.obs[t.cle])})` : "")).join(" · ") || "rien de coché"}</small>
              ${p.observations ? `<br><small class="hint">💬 ${esc(p.observations)}</small>` : ""}
            </div>${user?.role === "super_admin" ? `<button class="del-btn" data-ev-del="${esc(p.id)}" title="Effacer ce passage">🗑️</button>` : `<span>›</span>`}
          </div>`).join("") : `<div class="hint">Aucun passage.</div>`) : ""}
      </div>`;
    }).join("") || `<div class="hint">Aucun site dans la liste.</div>`}`;
}

function render() {
  renderParam();
  if (!conteneur) return;
  // Ne jamais redessiner sous les doigts de quelqu'un qui tape : on attend
  // qu'il quitte le champ.
  const actif = document.activeElement;
  if (actif && conteneur.contains(actif) && actif.matches("textarea, input:not([type=file]):not([type=date])")) { renduDiffere = true; return; }
  renduDiffere = false;
  let corps;
  if (passages === null) corps = `<div class="hint" style="padding:24px;text-align:center">Chargement…</div>`;
  else if (ui.passageId) {
    const p = passageOuvert();
    if (!p) { ui.passageId = null; corps = vue === "suivi" ? vueSuivi() : vueChoix(); }
    else corps = vueFeuille(p);
  } else corps = vue === "suivi" ? vueSuivi() : vueChoix();
  conteneur.innerHTML = `${STYLE}${erreur ? `<div class="form-card" style="color:var(--red)">❌ ${esc(erreur)}</div>` : ""}${corps}`;
}

// ---------- Événements ----------
// Ajouter / retirer / remettre un site du suivi (panneau ⚙️). Renvoie true si le clic est traité.
async function clicSites(t, racine) {
  if (t.closest("[data-ev-ajouter]")) {
    const nom = (racine.querySelector(".ev-nv-site")?.value || "").trim().replace(/\s+/g, " ");

    if (!nom) { toast("Indique le nom du site", "error"); return true; }
    const id = "mna-" + slug(nom);
    const masques = (cfgEV.masques || []).filter(x => x !== id);
    if (sites.some(s => s.id === id)) { toast("Ce site est déjà dans la liste", "error"); return true; }
    const deja = (cfgEV.ajoutes || []).some(a => "mna-" + slug(a.nom) === id);
    const ajoutes = deja ? cfgEV.ajoutes : [...(cfgEV.ajoutes || []), { nom, ajouteLe: Date.now(), ajoutePar: user?.nom || user?.email || "" }];
    document.activeElement?.blur?.();
    await sauverCfg({ ajoutes, masques }, `« ${nom} » ajouté`); return true;
  }
  const retirer = t.closest("[data-ev-retirer]");
  if (retirer) {
    const id = retirer.dataset.evRetirer; const s = sites.find(x => x.id === id); if (!s) return true;
    if (!await confirmDialog(`Retirer « ${s.name} » de la liste ? Ses passages déjà enregistrés sont conservés.`, { danger: true, texteValider: "Retirer" })) return true;
    const ajoutes = (cfgEV.ajoutes || []).filter(a => "mna-" + slug(a.nom) !== id);
    const masques = s.ajoute && ajoutes.length !== (cfgEV.ajoutes || []).length && !(sitesDossiers.length ? sitesDossiers : sitesAssos).some(x => x.id === id)
      ? (cfgEV.masques || []) : [...new Set([...(cfgEV.masques || []), id])];
    if (ui.siteChoisi === id) ui.siteChoisi = "";
    await sauverCfg({ ajoutes, masques }, `« ${s.name} » retiré`); return true;
  }
  const remettre = t.closest("[data-ev-remettre]");
  if (remettre) { await sauverCfg({ masques: (cfgEV.masques || []).filter(x => x !== remettre.dataset.evRemettre) }, "Site remis dans la liste"); return true; }
  return false;
}
async function surClic(e) {
  const t = e.target;
  // Super Admin : effacer des passages (tests, erreurs), photos comprises.
  const del1 = t.closest("[data-ev-del]");
  if (del1) {
    e.stopPropagation();
    const p = passages.find(x => x.id === del1.dataset.evDel); if (!p) return;
    if (!await confirmDialog(`Effacer le passage du ${fmt(p.date)} (${p.siteName}) et ses photos ?`, { danger: true, texteValider: "Effacer" })) return;
    try { await effacerPassageComplet(p.id); toast("Passage effacé", "success"); } catch (err) { toast("Échec : " + (err.message || err), "error"); }
    return;
  }
  if (t.closest("[data-ev-tout-effacer]")) {
    const n = passages.length;
    if (prompt(`Effacer les ${n} passages d'espaces verts et toutes leurs photos ? C'est définitif.\nTape EFFACER pour confirmer.`) !== "EFFACER") return;
    let ok = 0; for (const p of [...passages]) { try { await effacerPassageComplet(p.id); ok++; } catch (err) { console.warn(err); } }
    toast(`${ok} passage(s) effacé(s)`, "success"); return;
  }
  const voir = t.closest("[data-voir]");
  if (voir) { const w = window.open(); if (w) w.document.write(`<title>Photo</title><body style="margin:0;background:#000"><img src="${srcSur(voir.src)}" style="max-width:100%;max-height:100vh;display:block;margin:auto">`); return; }
  if (await clicSites(t, conteneur)) return;
  const evv = t.closest("[data-ev-v]"); if (evv) { ui.vueEV = evv.dataset.evV; render(); return; }
  const evj = t.closest("[data-ev-j]"); if (evj) { ui.jourEV = evj.dataset.evJ; render(); return; }
  const evs = t.closest("[data-ev-sem]"); if (evs) { ui.jourEV = plusJ(lundiEV(ui.jourEV || dateKey(new Date())), 7 * Number(evs.dataset.evSem)); render(); return; }
  if (t.closest("[data-ev-auj]")) { e?.preventDefault?.(); ui.jourEV = dateKey(new Date()); render(); return; }
  const faire = t.closest("[data-ev-faire]");
  if (faire) {
    const s = sitesMNA().find(x => x.id === faire.dataset.evFaire); if (!s) return;
    const date = faire.dataset.evDate || ui.jourEV || dateKey(new Date());
    if (date > dateKey(new Date())) return;
    faire.disabled = true;
    try {
      const id = await creerPassage({ siteId: s.id, siteName: s.name, date, agentUid: user.uid, agentNom: user.nom || user.email || "" });
      ui.passageId = id; statut = ""; suiviPrecId = null; suivrePhotos(id, false); render(); window.scrollTo?.(0, 0);
    } catch (err) { console.error(err); toast("Impossible de créer la feuille : " + (err.message || err), "error"); faire.disabled = false; }
    return;
  }
  const site = t.closest("[data-site]");
  if (site) { ui.siteChoisi = site.dataset.site; render(); return; }
  const ouvrir = t.closest("[data-ouvrir]");
  if (ouvrir) { ui.passageId = ouvrir.dataset.ouvrir; statut = ""; suiviPrecId = null; suivrePhotos(ui.passageId, false); render(); window.scrollTo?.(0, 0); return; }
  const vueB = t.closest("[data-ev-vue]");
  if (vueB) { ui.suiviVue = vueB.dataset.evVue; render(); return; }
  const histo = t.closest("[data-histo]");
  if (histo) { const id = histo.dataset.histo; ui.ouvertsSuivi.has(id) ? ui.ouvertsSuivi.delete(id) : ui.ouvertsSuivi.add(id); render(); return; }
  const impr = t.closest("[data-imprimer]");
  if (impr) { imprimer(impr.dataset.imprimer); return; }
  const tout = t.closest("[data-ev-tout]");
  if (tout && ui.passageId) {
    const p = passageOuvert(); if (!peutModifier(p)) return;
    const g = GROUPES[Number(tout.dataset.evTout)]; if (!g) return;
    const fini = g.taches.every(x => p.taches?.[x.cle]);
    const taches = { ...(p.taches || {}) }; g.taches.forEach(x => { taches[x.cle] = !fini; });
    sauverPlusTard(p.id, { taches }, 300); render(); return;
  }
  const coche = t.closest(".ev-coche");
  if (coche && ui.passageId) {
    const p = passageOuvert(); if (!peutModifier(p)) return;
    const cle = coche.dataset.tache;
    const taches = { ...(p.taches || {}), [cle]: !p.taches?.[cle] };
    sauverPlusTard(p.id, { taches }, 300); render(); return;
  }
  const prendre = t.closest("[data-ph-prendre]");
  if (prendre) { prendrePhoto(prendre.dataset.phPrendre); return; }
  const del = t.closest("[data-ph-del]");
  if (del) {
    if (await confirmDialog("Supprimer cette photo ?", { danger: true, texteValider: "Supprimer" })) {
      try { await supprimerPhotoEV(del.dataset.phDel); } catch (err) { toast("Échec : " + (err.message || err), "error"); }
    }
    return;
  }
  const act = t.closest("[data-act]")?.dataset.act;
  if (act === "commencer") {
    const s = sitesMNA().find(x => x.id === ui.siteChoisi); if (!s) return;
    const date = conteneur.querySelector(".ev-date")?.value || dateKey(new Date());
    try {
      const id = await creerPassage({ siteId: s.id, siteName: s.name, date, agentUid: user.uid, agentNom: user.nom || user.email || "" });
      ui.passageId = id; ui.siteChoisi = ""; statut = ""; suiviPrecId = null; suivrePhotos(id, false); render(); window.scrollTo?.(0, 0);
    } catch (err) { console.error(err); toast("Impossible de créer la feuille : " + (err.message || err), "error"); }
  } else if (act === "retour") {
    await envoyer();
    ui.passageId = null; unsubPhotos?.(); unsubPhotos = null; unsubPhotosPrec?.(); unsubPhotosPrec = null; suiviPrecId = null; photos = []; photosPrec = []; render();
  } else if (act === "envoyer" || act === "valider" || act === "devalider") {
    const p = passageOuvert(); if (!p) return;
    await envoyer();
    const champs = act === "envoyer" ? { envoye: true, envoyeLe: Date.now() }
      : act === "valider" ? { envoye: true, valide: true, validePar: user?.nom || user?.email || "", valideLe: Date.now() }
      : { valide: false, validePar: "", valideLe: null };
    try {
      await majPassage(p.id, champs); Object.assign(p, champs);
      toast(act === "envoyer" ? "📤 Feuille envoyée au responsable" : act === "valider" ? "✅ Feuille validée" : "Validation annulée", "success");
      if (act !== "devalider") { ui.passageId = null; unsubPhotos?.(); unsubPhotos = null; unsubPhotosPrec?.(); unsubPhotosPrec = null; suiviPrecId = null; photos = []; photosPrec = []; }
      render();
    } catch (err) { toast("Échec : " + (err.message || err), "error"); }
  } else if (act === "supprimer") {
    const p = passageOuvert(); if (!p) return;
    if (!await confirmDialog(`Supprimer la feuille du ${fmt(p.date)} (${p.siteName}) ? Ses photos seront supprimées aussi.`, { danger: true, texteValider: "Supprimer" })) return;
    try {
      await Promise.all(photos.map(ph => supprimerPhotoEV(ph.id)));
      await supprimerPassage(p.id);
      ui.passageId = null; toast("Feuille supprimée", "success"); render();
    } catch (err) { toast("Échec : " + (err.message || err), "error"); }
  }
}

function surSaisie(e) {
  const t = e.target; const p = passageOuvert(); if (!p || !peutModifier(p)) return;
  if (t.matches(".ev-observations")) sauverPlusTard(p.id, { observations: t.value });
  else if (t.matches("[data-note]")) sauverPlusTard(p.id, { obs: { ...(p.obs || {}), [t.dataset.note]: t.value } });
  else if (t.matches("[data-ph-leg]")) { clearTimeout(t._tm); t._tm = setTimeout(() => majPhotoEV(t.dataset.phLeg, { legende: t.value }).catch(() => {}), 700); }
}

async function surChangement(e) {
  const t = e.target;
  if (t.matches(".ev-date")) { ui.date = t.value; return; }
  if (t.matches(".ev-annee")) { ui.anneeImpr = Number(t.value); return; }
  if (t.matches("[data-ph-moment]")) { majPhotoEV(t.dataset.phMoment, { moment: t.value }).catch(err => toast("Échec : " + err.message, "error")); return; }
}

// Prise de photo : le champ « fichier » vit HORS de la page (qui est redessinée à chaque mise à jour).
// Avant, il était dans la feuille : si la feuille se redessinait pendant que l'appareil photo était
// ouvert (synchro, autre agent…), au retour la photo arrivait sur un champ disparu et était perdue
// sans message — d'où « j'ai pris les photos avant, à la fin il n'y en a plus ».
let champPhoto = null;
function prendrePhoto(moment) {
  const p = passageOuvert(); if (!p) return;
  if (!champPhoto) {
    champPhoto = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", multiple: true });
    champPhoto.setAttribute("capture", "environment"); champPhoto.hidden = true;
    document.body.appendChild(champPhoto);
    champPhoto.addEventListener("change", async () => {
      const cible = champPhoto._cible; const fichiers = [...(champPhoto.files || [])]; champPhoto.value = "";
      if (!cible || !fichiers.length) return;
      let ok = 0;
      for (const f of fichiers) {
        try {
          statut = `⏳ Envoi de la photo${fichiers.length > 1 ? ` ${ok + 1}/${fichiers.length}` : ""}…`; majStatut();
          const data = await compresserPhoto(f);
          await ajouterPhotoEV({ ...cible, data });
          ok++;
        } catch (err) { console.error(err); toast("Photo non enregistrée : " + (err.message || err), "error"); }
      }
      statut = ok ? `✅ ${ok} photo${ok > 1 ? "s" : ""} ajoutée${ok > 1 ? "s" : ""}` : ""; majStatut();
      if (ok) toast(`📷 ${ok} photo${ok > 1 ? "s" : ""} enregistrée${ok > 1 ? "s" : ""}`, "success");
    });
  }
  // La feuille visée est retenue au moment du clic (pas au retour de l'appareil photo).
  champPhoto._cible = { passageId: p.id, siteId: p.siteId, date: p.date, agentUid: p.agentUid, moment };
  champPhoto.click();
}

// ---------- Impression ----------
async function imprimer(siteId) {
  const s = sites.find(x => x.id === siteId); const annee = String(ui.anneeImpr);
  const liste = passages.filter(p => p.siteId === siteId && (p.date || "").startsWith(annee)).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  if (!liste.length) { toast(`Aucun passage en ${annee} sur ce site`, "info"); return; }
  const w = window.open("", "_blank");
  if (!w) { toast("Autorise les fenêtres pop-up pour imprimer", "error"); return; }
  w.document.write("<p style='font-family:sans-serif'>Préparation…</p>");
  const parPassage = {};
  try {
    // Photos de tous les passages en quelques requêtes (lots de 30, limite Firestore du « in »), au lieu d'une par passage.
    const ids = liste.map(p => p.id), lots = [];
    for (let i = 0; i < ids.length; i += 30) lots.push(ids.slice(i, i + 30));
    const snaps = await Promise.all(lots.map(lot => getDocs(query(collection(db, "espaces-verts-photos"), where("passageId", "in", lot)))));
    snaps.forEach(sn => sn.docs.forEach(d => { const x = d.data(); (parPassage[x.passageId] ||= []).push(x); }));
    Object.values(parPassage).forEach(l => l.sort((a, b) => (a.le || 0) - (b.le || 0)));
  } catch (e) { console.warn("Photos impression :", e); }
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Espaces verts — ${esc(s?.name || "")} — ${annee}</title>
  <style>body{font-family:Arial,sans-serif;font-size:12px;color:#111;margin:18px}h1{font-size:18px;margin:0 0 4px}h2{font-size:14px;margin:18px 0 6px;border-bottom:2px solid #3a7d44;padding-bottom:3px}
  table{border-collapse:collapse;width:100%;margin-top:4px}td,th{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eef5ee}
  .ph{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.ph figure{margin:0;width:150px}.ph img{width:150px;height:110px;object-fit:cover;border:1px solid #ccc}.ph figcaption{font-size:10px;color:#555}
  .passage{page-break-inside:avoid}</style></head><body>
  <h1>Traçabilité espaces verts — ${esc(s?.name || "")}</h1>
  <div>Année ${annee} · ${liste.length} passage(s) · édité le ${new Date().toLocaleDateString("fr-FR")}</div>
  ${liste.map(p => `<div class="passage"><h2>${esc(fmt(p.date))} — ${esc(p.agentNom || "")}</h2>
    <table><tr><th>Prestation</th><th>Fait</th><th>Précision</th></tr>
    ${TACHES.map(t => `<tr><td>${esc(t.label)}</td><td>${p.taches?.[t.cle] ? "✔" : ""}</td><td>${esc(p.obs?.[t.cle] || "")}</td></tr>`).join("")}</table>
    ${p.observations ? `<p><b>Observations :</b> ${esc(p.observations)}</p>` : ""}
    ${(parPassage[p.id] || []).length ? `<div class="ph">${parPassage[p.id].map(ph => `<figure><img src="${srcSur(ph.data)}"><figcaption>${esc(MOMENTS[ph.moment || ""])}${ph.legende ? " · " + esc(ph.legende) : ""}</figcaption></figure>`).join("")}</div>` : ""}
  </div>`).join("")}
  <script>window.onload=()=>setTimeout(()=>window.print(),400)<\/script></body></html>`;
  w.document.open(); w.document.write(html); w.document.close();
}

const STYLE = `<style>
  .ev-sites{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
  .ev-gestion{margin:10px 0;padding:10px;border:1px dashed var(--border, #ccc);border-radius:10px;display:flex;flex-direction:column;gap:8px}
  .ev-gest-liste{display:flex;flex-wrap:wrap;gap:6px}
  .ev-gest-site{display:inline-flex;align-items:center;gap:4px;padding:4px 8px;border-radius:999px;background:var(--card-2, rgba(127,127,127,.12))}
  .ev-gest-ajout{display:flex;gap:6px;flex-wrap:wrap}.ev-gest-ajout input{flex:1;min-width:180px}
  .ev-lien{background:none;border:none;color:var(--gold, inherit);cursor:pointer;text-decoration:underline;padding:0 4px}
  .ev-site{background:var(--panel-alt);border:2px solid var(--border);color:var(--text);border-radius:12px;padding:12px 14px;font-weight:600;cursor:pointer;font-size:14px}
  .ev-site.actif{border-color:var(--teal);background:color-mix(in srgb,var(--teal) 18%,var(--panel-alt))}
  .ev-badge{display:inline-block;margin-left:6px;font-size:11px;background:var(--red);color:#fff;border-radius:10px;padding:1px 7px}
  .ev-date{margin-left:6px;padding:6px;border-radius:8px;border:1px solid var(--border);background:var(--panel-alt);color:var(--text)}
  .ev-gros{padding:12px 18px;font-size:15px;margin-top:10px}
  .ev-ligne{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 4px;border-top:1px solid var(--border);cursor:pointer}
  .ev-ligne:hover{color:var(--gold)}
  .ev-entete{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px}
  .ev-entete .ev-statut{margin-left:auto}
  .ev-grille{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:12px;align-items:start}
  @media (max-width:820px){.ev-grille{grid-template-columns:1fr}.ev-grille>div:last-child{order:-1}}
  .ev-grille .form-card{margin-bottom:10px}
  .ev-tache{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;align-items:center;padding:8px 0;border-top:1px solid var(--border)}
  .ev-tache:first-of-type{border-top:none}
  .ev-coche{font-size:24px;background:none;border:none;cursor:pointer;padding:0 2px}
  .ev-tache-txt{display:flex;flex-direction:column;cursor:pointer}
  .ev-tache.fait .ev-tache-txt b{color:var(--teal)}
  .ev-retard{color:var(--red);font-weight:600}
  .ev-fj{margin-bottom:12px}
  .ev-grille .fj-piece{margin-bottom:10px}
  .fj-label .fj-derniere{display:block;text-decoration:none}
  .ev-note{margin:0 0 8px 46px;width:calc(100% - 46px);box-sizing:border-box;padding:6px 8px;border-radius:8px;border:1px solid var(--border);background:var(--panel-alt);color:var(--text);font:inherit}
  .ev-observations{width:100%;box-sizing:border-box;margin-top:6px;font:inherit;background:var(--panel-alt);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:8px}
  .ev-ph-btns{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
  .ev-ph-btns .nav-btn{padding:10px 14px}
  .ev-photos{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
  .ev-ph{margin:0;width:150px;display:flex;flex-direction:column;gap:4px}
  .ev-ph img{width:150px;height:112px;object-fit:cover;border-radius:8px;border:1px solid var(--border);cursor:zoom-in}
  .ev-ph figcaption{display:flex;flex-direction:column;gap:3px;font-size:12px;color:var(--text-dim)}
  .ev-ph select,.ev-ph input{font-size:12px;padding:3px 5px;border-radius:6px;border:1px solid var(--border);background:var(--panel-alt);color:var(--text)}
  .ev-prec summary{cursor:pointer}
  .ev-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
  .ev-chip{font-size:12px;padding:3px 9px;border-radius:12px;background:var(--panel-alt);border:1px solid var(--border)}
  .ev-chip-retard{border-color:var(--red);color:var(--red)}
  .ev-obs{margin-top:8px;font-size:13px}
  .ev-ok{margin-top:8px;color:var(--teal);font-size:13px}
  .ev-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .ev-carte-tete{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start}
  .ev-carte{margin-bottom:10px}
  .ev-barre{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px}
  .ev-barre select{margin-left:6px}
  .ev-vues{display:flex;gap:6px}
  .ev-tout-effacer{border:1px solid var(--red);border-radius:8px;padding:6px 12px}
  .ev-ligne .del-btn{flex:none}
  .ev-vues button{border:1px solid var(--border);background:var(--panel);color:var(--text);border-radius:99px;padding:6px 13px;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
  .ev-vues button.actif{background:var(--teal,#1baf7a);border-color:transparent;color:#fff}
  .ev-etat{display:flex;flex-direction:column;gap:6px}
  .ev-etat-l{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:12px;align-items:center;padding:10px 12px;border:1px solid var(--border);border-left:5px solid var(--border);border-radius:10px;font-size:13px}
  .ev-etat-l.vert{border-left-color:#1baf7a}.ev-etat-l.orange{border-left-color:#f0a020}.ev-etat-l.rouge{border-left-color:#e04848}
  .ev-etat-l div{display:flex;flex-direction:column}.ev-etat-l div span{font-size:11.5px;color:var(--text-dim)}
  .ev-etat-j{font-weight:700;white-space:nowrap}.ev-etat-l.rouge .ev-etat-j{color:#c23030}.ev-etat-l.vert .ev-etat-j{color:#11845b}
  .ev-etat-n{font-size:12px;color:var(--text-dim);white-space:nowrap}
  .ev-ok-pill{font-size:11px;font-weight:700;color:#11845b;background:#dff5ea;border-radius:99px;padding:3px 8px;white-space:nowrap}
  .ev-hors{opacity:.55}
  .ev-mois{display:flex;gap:6px;align-items:flex-end;justify-content:space-between;padding:6px 0}
  .ev-mois-c{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px}
  .ev-mois-col{width:100%;max-width:36px;height:110px;background:var(--border);border-radius:6px;display:flex;align-items:flex-end;overflow:hidden}
  .ev-mois-col i{display:block;width:100%;background:#1baf7a}
  .ev-mois-c small{color:var(--text-dim)}
  @media (max-width:700px){.ev-etat-l{grid-template-columns:1fr auto}.ev-etat-n{display:none}}
</style>`;
