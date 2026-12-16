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

  // ---- Synoptique (plan hydraulique) ----
  // Arrivée → vanne → compteur général sur le collecteur ; chaque départ descend avec son
  // compteur « M » jusqu'au bâtiment. Un départ qui a lui-même des sous-compteurs ouvre un
  // second collecteur plus bas. Eau chaude : production ECS alimentée par l'eau froide
  // (traits rouges) ; quand elle n'est pas déduite, son volume est COMPRIS dans l'usage direct.
  const W = 136, G = 14, H = 176, Y0 = 70, X0 = 236; // largeur d'une case, écart, hauteur d'un niveau
  const ROUGE = "#e5533d", GRIS = "#8a93a0";
  let siteCourant = null;
  const nomCase = (c) => {
    const sAutre = c.dossierId !== siteCourant && siteDe.get(c.dossierId);
    const base = c.logement ? `Logt ${c.logement}` : sAutre ? nomPropre(siteDe.get(c.dossierId).nom) : (c.nom || E.label);
    return court(base, 18);
  };
  // Arbre de calcul : feuilles virtuelles « usage direct » et regroupement des longues listes (logements).
  const arbre = (c) => {
    const v = valeur(c);
    let ens = enfants(c.id).map(arbre);
    const feuilles = ens.filter(n => !n.enf.length && !n.ecs);
    if (feuilles.length > 8) { // ex. un compteur par logement : une seule case « N logements »
      const vs = feuilles.map(n => n.v), connus = vs.filter(x => x !== null);
      ens = [...ens.filter(n => !feuilles.includes(n)), { groupe: true, n: feuilles.length, v: connus.length ? connus.reduce((t, x) => t + x, 0) : null, deduit: feuilles.every(n => n.deduit), sansMesure: feuilles.length - connus.length, enf: [] }];
    }
    if (ens.length) {
      const ded = ens.filter(n => n.deduit), somme = ded.reduce((t, n) => t + (n.v || 0), 0);
      const reste = v !== null && ded.every(n => n.v !== null) ? v - somme : null;
      const ecsInclus = ens.filter(n => n.ecs && !n.deduit).reduce((t, n) => t + (n.v || 0), 0);
      if (ded.length) ens.push({ direct: true, v: reste, ecsInclus, enf: [] });
    }
    return { c, v, deduit: estDeduit(c), ecs: estEauChaude(c), enf: ens };
  };
  const largeur = (n) => n.enf.length ? n.enf.reduce((t, e) => t + largeur(e), 0) + G * (n.enf.length - 1) : W;
  const profondeur = (n) => n.enf.length ? 1 + Math.max(...n.enf.map(profondeur)) : 0;
  const t = (x, y, txt, st = "", anc = "middle") => `<text x="${x}" y="${y}" text-anchor="${anc}" style="${st}">${esc(txt)}</text>`;
  const compteurM = (x, y, coul, r = 15) => `<circle cx="${x}" cy="${y}" r="${r}" style="fill:var(--panel);stroke:${coul};stroke-width:3"/>${t(x, y + 5, "M", `font:800 ${r > 15 ? 15 : 13}px system-ui;fill:${coul}`)}`;
  const pct = (v, p) => v !== null && p ? Math.round(v / p * 100) : null;
  const caseFin = (x, y, n, parentV) => { // bâtiment / usage au bout d'un départ
    const v = n.v, p = pct(v, parentV);
    const titre = n.direct ? "Usage direct" : n.groupe ? `${n.n} compteurs` : n.ecs ? "Eau chaude (ECS)" : nomCase(n.c);
    const sous = n.direct ? "non sous-compté" : n.groupe ? "regroupés" : n.ecs ? court(n.c.nom || "production", 18) : court(n.c.emplacement || n.c.nom || "", 20);
    const coul = n.direct ? GRIS : n.ecs ? ROUGE : E.couleur, tiret = n.direct || (!n.deduit && !n.groupe) ? "stroke-dasharray:6 4;" : "";
    const ligne3 = v === null ? (n.groupe && n.sansMesure ? `${n.sansMesure} sans mesure` : "pas de mesure") : `${nf(v)} ${unite}${p !== null ? ` · ${p} %` : ""}`;
    const ligne4 = n.direct && n.ecsInclus ? `dont eau chaude ${nf(n.ecsInclus)}` : n.ecs && !n.deduit ? "inclus dans l'usage" : n.direct && v !== null && v < 0 ? "⚠ relevés à vérifier" : "";
    return `<g${n.c ? ` data-pl-c="${esc(n.c.id)}"` : ""}><title>${esc(n.c ? `${n.c.nom || ""}${n.c.emplacement ? " — " + n.c.emplacement : ""}` : titre)}</title>
      <rect x="${x - W / 2}" y="${y}" width="${W}" height="${ligne4 ? 78 : 64}" rx="10" style="fill:var(--panel);stroke:${n.direct && v < 0 ? ROUGE : coul};stroke-width:2;${tiret}"/>
      ${n.ecs ? `<rect x="${x - 7}" y="${y - 18}" width="14" height="16" rx="5" style="fill:${ROUGE}"/>` : ""}
      ${t(x, y + 20, titre, "font:800 12.5px Montserrat,system-ui;fill:var(--text)")}
      ${sous ? t(x, y + 35, sous, "font:500 10.5px system-ui;fill:var(--text-dim)") : ""}
      ${t(x, y + 54, ligne3, `font:800 ${v === null ? "11px" : "13px"} 'IBM Plex Mono',monospace;fill:${v === null ? "var(--text-dim)" : "var(--text)"}`)}
      ${ligne4 ? t(x, y + 70, ligne4, `font:600 10.5px system-ui;fill:${ligne4.startsWith("⚠") ? ROUGE : ROUGE}`) : ""}
    </g>`;
  };
  // Dessine les départs d'un collecteur situé à la hauteur y, entre x0 et x0 + largeur.
  const departs = (n, x0, y, parentV, out) => {
    let x = x0; const centres = [];
    n.enf.forEach(e => {
      const w = largeur(e), cx = x + w / 2; centres.push([cx, e]);
      const coul = e.direct ? GRIS : e.ecs ? ROUGE : E.couleur;
      const st = `stroke:${coul};stroke-width:${e.direct ? 3 : 5};stroke-linecap:round;fill:none;${e.direct ? "stroke-dasharray:2 6;" : e.ecs || !e.deduit ? "stroke-dasharray:9 6;" : ""}`;
      if (!e.enf.length) {
        out.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + 92}" style="${st}"/>`);
        if (!e.direct) out.push(compteurM(cx, y + 48, coul));
        out.push(caseFin(cx, y + 92, e, parentV));
      } else {
        const p = pct(e.v, parentV);
        out.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + H}" style="${st}"/>`);
        out.push(compteurM(cx, y + 48, coul));
        out.push(`<g data-pl-c="${esc(e.c.id)}"><title>${esc(e.c.nom || "")}</title>${t(cx + 22, y + 44, nomCase(e.c), "font:800 12.5px Montserrat,system-ui;fill:var(--text)", "start")}${t(cx + 22, y + 60, e.v === null ? "pas de mesure" : `${nf(e.v)} ${unite}${p !== null ? ` · ${p} %` : ""}`, "font:700 11.5px 'IBM Plex Mono',monospace;fill:var(--text-dim)", "start")}</g>`);
        const xs = [x, x + w];
        departs(e, x, y + H, e.v, out);
        out.push(`<line x1="${Math.min(cx, x + largeur(e.enf[0]) / 2)}" y1="${y + H}" x2="${Math.max(cx, x + w - largeur(e.enf[e.enf.length - 1]) / 2)}" y2="${y + H}" style="stroke:${coul};stroke-width:6;stroke-linecap:round"/>`);
        void xs;
      }
      x += w + G;
    });
    return centres;
  };
  const synoptique = (racine) => {
    const n = arbre(racine), coul = E.couleur;
    const largeurTot = X0 + Math.max(W, largeur(n)) + 30, hauteur = n.enf.length ? Y0 + (profondeur(n) - 1) * H + 92 + 86 : Y0 + 60;
    const out = [];
    out.push(`<rect x="10" y="${Y0 - 24}" width="72" height="48" rx="8" style="fill:var(--panel-alt);stroke:var(--border);stroke-width:1.5"/>${t(46, Y0 - 3, "Arrivée", "font:700 11px system-ui;fill:var(--text-dim)")}${t(46, Y0 + 13, "réseau", "font:700 11px system-ui;fill:var(--text-dim)")}`);
    if (n.enf.length) {
      const dernier = X0 + largeur(n) - largeur(n.enf[n.enf.length - 1]) / 2;
      out.push(`<line x1="82" y1="${Y0}" x2="${dernier}" y2="${Y0}" style="stroke:${coul};stroke-width:8;stroke-linecap:round"/>`);
    } else out.push(`<line x1="82" y1="${Y0}" x2="${X0 + 20}" y2="${Y0}" style="stroke:${coul};stroke-width:8;stroke-linecap:round"/>`);
    out.push(`<polygon points="104,${Y0 - 11} 104,${Y0 + 11} 118,${Y0}" style="fill:${coul}"/><polygon points="132,${Y0 - 11} 132,${Y0 + 11} 118,${Y0}" style="fill:${coul}"/>`);
    out.push(compteurM(174, Y0, "var(--gold)", 21));
    out.push(`<g data-pl-c="${esc(racine.id)}"><title>${esc(`${racine.nom || ""}${racine.emplacement ? " — " + racine.emplacement : ""}`)}</title>${t(174, Y0 - 34, "Compteur général", "font:800 11px system-ui;fill:var(--gold);letter-spacing:.04em")}${t(174, Y0 + 42, n.v === null ? "pas de mesure" : `${nf(n.v)} ${unite}`, "font:800 15px 'IBM Plex Mono',monospace;fill:var(--text)")}</g>`);
    if (n.enf.length) departs(n, X0, Y0, n.v, out);
    else out.push(t(X0 + 40, Y0 + 5, "Compteur unique (pas de sous-compteur)", "font:500 12px system-ui;fill:var(--text-dim)", "start"));
    return `<svg class="pl-svg" viewBox="0 0 ${largeurTot} ${hauteur}" width="${largeurTot}" height="${hauteur}" role="img" aria-label="Plan du réseau">${out.join("")}</svg>`;
  };
  const carteSite = (s) => {
    siteCourant = s.id;
    const cat = categorieSite(s), rs = parSite.get(s.id).sort(cmpCompteurs);
    const total = rs.map(valeur).filter(x => x !== null).reduce((t2, x) => t2 + x, 0);
    return `<section class="pl-site" style="--c:${cat.couleur};--e:${E.couleur}">
      <header><span class="pl-pastille"></span><b>${esc(nomPropre(s.nom))}</b><small>${esc(s.association || "")}</small>
        <span class="pl-total">${rs.some(c => valeur(c) !== null) ? `<b>${nf(total)}</b> ${unite} sur ${libPeriode}` : "pas encore de mesure"}</span></header>
      <div class="pl-plan">${rs.map(synoptique).join("")}</div>
    </section>`;
  };

  zone.innerHTML = `<div class="stack sdw pl">
    ${o.onRetour ? `<button class="nav-btn" id="pl-retour" style="width:fit-content">← Retour</button>` : ""}
    <div class="sdw-hero rg-hero">
      <div><h2>Plans des <span>réseaux</span></h2><p>Plan hydraulique de chaque site : arrivée, vanne, compteur général, puis chaque départ avec son compteur jusqu'au bâtiment. Volumes sur ${libPeriode}, en m³ entiers, et part du compteur au-dessus.</p></div>
      <div class="sdw-kpis"><div><b>${sitesReseau.length}</b><small>site(s) avec sous-compteurs</small></div><div><b>${sitesSimples.length}</b><small>site(s) à compteur unique</small></div></div>
    </div>
    <div class="rg-filtres">
      <div class="rg-groupe">${energies.map(x => `<button class="rg-chip ${x.id === E.id ? "on" : ""}" data-pl-en="${x.id}">${x.icone} ${esc(x.label)}</button>`).join("")}</div>
      <div class="rg-groupe">${PERIODES.map(([id, lib]) => `<button class="rg-chip ${f.periode === id ? "on" : ""}" data-pl-per="${id}">${lib}</button>`).join("")}</div>
      <div class="rg-groupe"><select id="pl-asso"><option value="">Toutes les structures</option>${[...new Set(o.sites.map(s => s.association || "Autres sites"))].sort((a, b) => rangAssociation(a) - rangAssociation(b) || a.localeCompare(b, "fr")).map(a => `<option ${f.asso === a ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>
        <input id="pl-q" type="search" placeholder="🔍 Site ou compteur…" value="${esc(f.q)}"></div>
    </div>
    <div class="pl-legende"><span><b class="pl-m" style="color:var(--gold)">M</b>Compteur général</span><span><b class="pl-m">M</b>Sous-compteur (déduit)</span><span><b class="pl-m" style="color:#e5533d;border-color:#e5533d">M</b>Eau chaude : comprise dans l'usage du bâtiment</span><span><i class="pl-l-dir"></i>Usage direct = général − sous-compteurs</span></div>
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
