// compteurs-plan.js — « 🗺️ Plans des réseaux » : pour chaque site, le réseau de ses compteurs
// dessiné comme un plan hydraulique, de gauche à droite : arrivée → compteur général →
// sous-compteurs. Chaque compteur affiche sa consommation sur la période et sa part du
// compteur qui l'alimente ; la part non sous-comptée apparaît en « usage direct ».
// Lecture seule. Utilisé dans la tuile Relevé compteur et sur le lien de consultation.
import { esc } from "./astreinte-logic.js";
import { uniteValeur } from "./compteurs-data.js";
import { ENERGIES, calculConso, estDeduit, estEauChaude, normaliserEauChaude, cmpCompteurs } from "./compteurs-schema.js";
import { rangAssociation } from "./associations-data.js";
import { categorieSite } from "./site-map.js";
import { nomPropre } from "./sites-visuel.js";

const JOUR = 86400000;
const PERIODES = [["mois", "Dernier mois", 31], ["trimestre", "3 mois", 92], ["annee", "12 mois", 365]];
const nf = (n) => n === null || !Number.isFinite(n) ? "—" : Math.round(n).toLocaleString("fr-FR"); // nombres entiers uniquement
const court = (t, n = 60) => { t = String(t || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

export function renderPlanReseaux(zone, o) {
  o.etat = o.etat || { energie: "", periode: "annee", asso: "", q: "", simples: false };
  const f = o.etat;
  const energies = ENERGIES.filter(E => o.compteurs.some(c => c.type === E.id));
  if (!f.energie || !energies.some(E => E.id === f.energie)) f.energie = (energies.find(E => E.id === "eau") || energies[0])?.id || "";
  const E = ENERGIES.find(x => x.id === f.energie) || ENERGIES[0];
  const conso = o._conso || (o._conso = calculConso(o.releves));
  const fin = Date.now(), jours = (PERIODES.find(p => p[0] === f.periode) || PERIODES[2])[2], debut = fin - jours * JOUR;
  const libPeriode = (PERIODES.find(p => p[0] === f.periode) || PERIODES[2])[1].toLowerCase();
  const unite = uniteValeur({ type: E.id });

  const liste = normaliserEauChaude(o.compteurs.filter(c => c.type === E.id));
  const parId = new Map(liste.map(c => [c.id, c]));
  const parentDe = (c) => c.compteurParentId && parId.has(c.compteurParentId) && c.compteurParentId !== c.id ? c.compteurParentId : null;
  const enfants = (id) => liste.filter(c => parentDe(c) === id).sort(cmpCompteurs);
  const valeur = (c) => { const t = conso.taux ? conso.taux(c, debut, fin) : null; return t === null ? null : t * jours; };
  const nbReleves = (c) => conso.nb ? conso.nb(c) : 0;

  const siteDe = new Map(o.sites.map(s => [s.id, s]));
  const q = f.q.trim().toLowerCase();
  // Un réseau = un compteur sans parent et tout ce qu'il alimente. Rangé sur le site de sa racine.
  const racines = liste.filter(c => !parentDe(c) && siteDe.has(c.dossierId)).filter(c => {
    const s = siteDe.get(c.dossierId);
    if (f.asso && (s.association || "Autres sites") !== f.asso) return false;
    if (q) { const txt = (x) => `${x.nom} ${x.emplacement || ""} ${x.logement || ""}`; const tout = [c]; for (let i = 0; i < tout.length; i++) tout.push(...enfants(tout[i].id)); if (!`${s.nom} ${tout.map(txt).join(" ")}`.toLowerCase().includes(q)) return false; }
    return true;
  });
  const parSite = new Map();
  racines.forEach(c => (parSite.get(c.dossierId) || parSite.set(c.dossierId, []).get(c.dossierId)).push(c));
  const sites = [...parSite.keys()].map(id => siteDe.get(id)).sort((a, b) => rangAssociation(a.association || "") - rangAssociation(b.association || "") || String(a.nom).localeCompare(String(b.nom), "fr", { numeric: true }));
  const aUnReseau = (s) => parSite.get(s.id).some(c => enfants(c.id).length);
  const sitesReseau = sites.filter(aUnReseau), sitesSimples = sites.filter(s => !aUnReseau(s));

  // ---- Dessin ----
  const boite = (c, parentVal, role) => {
    const v = valeur(c), n = nbReleves(c), deduit = estDeduit(c), ec = estEauChaude(c);
    const part = parentVal && v !== null && parentVal > 0 ? Math.round(v / parentVal * 100) : null;
    const etiquette = role === "general" ? "Compteur général" : !deduit ? (ec ? "Eau chaude · pour info" : "Pour info (non déduit)") : "Sous-compteur";
    return `<div class="pl-boite pl-${role} ${v === null ? "pl-vide" : ""}" title="${esc(`${c.nom || E.label}${c.emplacement ? " — " + c.emplacement : ""}`)}">
      <span class="pl-role">${etiquette}</span>
      ${siteCourant && c.dossierId !== siteCourant && siteDe.get(c.dossierId) ? `<span class="pl-site-autre">🏢 ${esc(nomPropre(siteDe.get(c.dossierId).nom))}</span>` : ""}
      <b class="pl-nom">${esc(c.logement ? `Logt ${c.logement} · ` : "")}${esc(court(c.nom || E.label, 42))}</b>
      ${c.emplacement ? `<small class="pl-empl">📍 ${esc(court(c.emplacement, 48))}</small>` : ""}
      <span class="pl-val">${v === null ? `<em>${n === 0 ? "aucun relevé" : n === 1 ? "1 seul relevé" : "pas de mesure"}</em>` : `<b>${nf(v)}</b> ${unite}`}</span>
      ${part !== null ? `<span class="pl-part"><i style="width:${Math.min(100, part)}%"></i></span><small class="pl-part-txt">${part} % du compteur au-dessus</small>` : ""}
    </div>`;
  };
  const branche = (c, parentVal) => {
    const v = valeur(c), ens = enfants(c.id);
    if (!ens.length) return `<div class="pl-branche ${!estDeduit(c) ? "pl-info" : ""}">${boite(c, parentVal, parentVal === undefined ? "general" : "sous")}</div>`;
    const sousDeduits = ens.filter(estDeduit).map(valeur);
    const somme = sousDeduits.reduce((t, x) => t + (x || 0), 0);
    const reste = v !== null && sousDeduits.every(x => x !== null) ? v - somme : null;
    return `<div class="pl-branche ${parentVal !== undefined && !estDeduit(c) ? "pl-info" : ""}"><div class="pl-noeud">
      ${boite(c, parentVal, parentVal === undefined ? "general" : "sous")}
      <div class="pl-enfants">
        ${ens.map(e => branche(e, v)).join("")}
        ${reste !== null ? `<div class="pl-branche pl-reste"><div class="pl-boite pl-direct ${reste < 0 ? "pl-alerte" : ""}">
          <span class="pl-role">${reste < 0 ? "⚠ À vérifier" : "Usage direct"}</span>
          <b class="pl-nom">${reste < 0 ? "Sous-compteurs > compteur général" : "Non sous-compté"}</b>
          <span class="pl-val"><b>${nf(reste)}</b> ${unite}</span>
          ${reste < 0 ? `<small class="pl-empl">Relevés à contrôler sur ce réseau</small>` : v > 0 ? `<span class="pl-part"><i style="width:${Math.max(0, Math.min(100, Math.round(reste / v * 100)))}%"></i></span><small class="pl-part-txt">${Math.round(reste / v * 100)} % du compteur au-dessus</small>` : ""}
        </div></div>` : ""}
      </div></div></div>`;
  };
  let siteCourant = null; // site du plan en cours : un sous-compteur d'un autre site affiche le nom de son site
  const carteSite = (s) => {
    siteCourant = s.id;
    const cat = categorieSite(s), rs = parSite.get(s.id);
    const total = rs.map(valeur).filter(x => x !== null).reduce((t, x) => t + x, 0);
    return `<section class="pl-site" style="--c:${cat.couleur};--e:${E.couleur}">
      <header><span class="pl-pastille"></span><b>${esc(nomPropre(s.nom))}</b><small>${esc(s.association || "")}</small>
        <span class="pl-total">${rs.some(c => valeur(c) !== null) ? `<b>${nf(total)}</b> ${unite} sur ${libPeriode}` : "pas encore de mesure"}</span></header>
      <div class="pl-plan">${rs.sort(cmpCompteurs).map(c => `<div class="pl-reseau"><div class="pl-arrivee" title="Arrivée ${esc(E.label.toLowerCase())}">${E.icone}<small>Arrivée</small></div>${branche(c, undefined)}</div>`).join("")}</div>
    </section>`;
  };

  zone.innerHTML = `<div class="stack sdw pl">
    ${o.onRetour ? `<button class="nav-btn" id="pl-retour" style="width:fit-content">← Retour</button>` : ""}
    <div class="sdw-hero rg-hero">
      <div><h2>Plans des <span>réseaux</span></h2><p>Chaque site, de l'arrivée au compteur général puis aux sous-compteurs. Consommation sur ${libPeriode} et part de chaque sous-compteur. « Usage direct » = ce que le compteur général mesure en plus de ses sous-compteurs.</p></div>
      <div class="sdw-kpis"><div><b>${sitesReseau.length}</b><small>site(s) avec sous-compteurs</small></div><div><b>${sitesSimples.length}</b><small>site(s) à compteur unique</small></div></div>
    </div>
    <div class="rg-filtres">
      <div class="rg-groupe">${energies.map(x => `<button class="rg-chip ${x.id === E.id ? "on" : ""}" data-pl-en="${x.id}">${x.icone} ${esc(x.label)}</button>`).join("")}</div>
      <div class="rg-groupe">${PERIODES.map(([id, lib]) => `<button class="rg-chip ${f.periode === id ? "on" : ""}" data-pl-per="${id}">${lib}</button>`).join("")}</div>
      <div class="rg-groupe"><select id="pl-asso"><option value="">Toutes les structures</option>${[...new Set(o.sites.map(s => s.association || "Autres sites"))].sort((a, b) => rangAssociation(a) - rangAssociation(b) || a.localeCompare(b, "fr")).map(a => `<option ${f.asso === a ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>
        <input id="pl-q" type="search" placeholder="🔍 Site ou compteur…" value="${esc(f.q)}"></div>
    </div>
    <div class="pl-legende"><span><i class="pl-l-gen"></i>Compteur général</span><span><i class="pl-l-sous"></i>Sous-compteur (déduit du général)</span><span><i class="pl-l-info"></i>Pour info (non déduit, ex. eau chaude)</span><span><i class="pl-l-dir"></i>Usage direct (non sous-compté)</span></div>
    ${sitesReseau.length ? sitesReseau.map(carteSite).join("") : `<p class="hint">Aucun site avec des sous-compteurs pour cette énergie.</p>`}
    ${sitesSimples.length ? `<details class="pl-simples" ${f.simples ? "open" : ""}><summary>📋 ${sitesSimples.length} site(s) avec un compteur unique (sans sous-compteur) <span>▾</span></summary>
      <div class="pl-simples-liste">${sitesSimples.map(s => parSite.get(s.id).map(c => { const v = valeur(c); return `<div class="pl-simple" style="--c:${categorieSite(s).couleur}"><b>${esc(nomPropre(s.nom))}</b><small>${esc(court(c.nom || E.label, 40))}</small><span>${v === null ? "<em>pas de mesure</em>" : `<b>${nf(v)}</b> ${unite}`}</span></div>`; }).join("")).join("")}</div></details>` : ""}
  </div>`;

  const re = () => { const y = window.scrollY; renderPlanReseaux(zone, o); window.scrollTo({ top: y }); };
  zone.querySelector("#pl-retour")?.addEventListener("click", () => o.onRetour());
  zone.querySelectorAll("[data-pl-en]").forEach(b => b.onclick = () => { f.energie = b.dataset.plEn; re(); });
  zone.querySelectorAll("[data-pl-per]").forEach(b => b.onclick = () => { f.periode = b.dataset.plPer; re(); });
  zone.querySelector("#pl-asso").onchange = (e) => { f.asso = e.target.value; re(); };
  zone.querySelector(".pl-simples")?.addEventListener("toggle", (e) => { f.simples = e.target.open; });
  const champ = zone.querySelector("#pl-q");
  champ.oninput = () => { f.q = champ.value; const pos = champ.selectionStart; re(); const n = document.getElementById("pl-q"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } };
}
