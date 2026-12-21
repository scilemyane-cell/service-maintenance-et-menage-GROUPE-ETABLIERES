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
  // Période : boutons prédéfinis, ou plage « de date à date » (periode = "perso").
  const perso = f.periode === "perso" && f.pDebut && f.pFin && f.pDebut <= f.pFin;
  let fin, debut, jours;
  if (perso) {
    debut = new Date(f.pDebut + "T00:00:00").getTime();
    fin = new Date(f.pFin + "T23:59:59").getTime();
    jours = Math.max(1, Math.round((fin - debut) / JOUR));
  } else {
    jours = (PERIODES.find(p => p[0] === f.periode) || PERIODES[2])[2];
    fin = Date.now(); debut = fin - jours * JOUR;
  }
  const dfr = (s) => new Date(s + "T00:00:00").toLocaleDateString("fr-FR");
  const libPeriode = perso ? `${dfr(f.pDebut)} → ${dfr(f.pFin)}` : (PERIODES.find(p => p[0] === f.periode) || PERIODES[2])[1].toLowerCase();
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
    // Départs d'un même site côte à côte (pour leur total commun), eau chaude en premier.
    const cleTri = (n) => `${n.ecs ? 0 : 1}|${n.c ? (siteDe.get(n.c.dossierId)?.nom || "") : "~"}`;
    ens.sort((a, b) => cleTri(a).localeCompare(cleTri(b), "fr", { numeric: true }));
    if (ens.length) {
      const ded = ens.filter(n => n.deduit), somme = ded.reduce((t, n) => t + (n.v || 0), 0);
      const reste = v !== null && ded.every(n => n.v !== null) ? v - somme : null;
      const ecsInclus = ens.filter(n => n.ecs && !n.deduit).reduce((t, n) => t + (n.v || 0), 0);
      if (ded.length) ens.push({ direct: true, v: reste, ecsInclus, parentC: c, enf: [] });
    }
    return { c, v, deduit: estDeduit(c), ecs: estEauChaude(c), enf: ens };
  };
  const largeur = (n) => n.enf.length ? n.enf.reduce((t, e) => t + largeur(e), 0) + G * (n.enf.length - 1) : W;
  const profondeur = (n) => n.enf.length ? 1 + Math.max(...n.enf.map(profondeur)) : 0;
  const t = (x, y, txt, st = "", anc = "middle") => `<text x="${x}" y="${y}" text-anchor="${anc}" style="${st}">${esc(txt)}</text>`;
  // Compteur d'eau dessiné comme un vrai compteur : raccords écrous de part et d'autre,
  // corps rond (couleur = rôle), cadran avec totalisateur à chiffres et aiguille.
  // vertical = monté sur un départ (tuyau haut/bas), sinon sur le collecteur (gauche/droite).
  const compteurM = (x, y, coul, r = 18, vertical = true) => {
    const k = r / 15, e = 7 * k, l = 6 * k; // écrous
    const ecrou = (dx, dy) => vertical
      ? `<rect x="${x - e}" y="${y + dy - l / 2}" width="${2 * e}" height="${l}" rx="1.5" style="fill:#9aa3ad;stroke:#5e6670;stroke-width:1"/>`
      : `<rect x="${x + dx - l / 2}" y="${y - e}" width="${l}" height="${2 * e}" rx="1.5" style="fill:#9aa3ad;stroke:#5e6670;stroke-width:1"/>`;
    const off = r + l / 2 - 1;
    return `<g class="pl-compteur">
      ${vertical ? ecrou(0, -off) + ecrou(0, off) : ecrou(-off, 0) + ecrou(off, 0)}
      <circle cx="${x}" cy="${y}" r="${r}" style="fill:${coul};stroke:rgba(0,0,0,.25);stroke-width:1"/>
      <circle cx="${x}" cy="${y}" r="${r - 3.5 * k}" style="fill:#f7f9fc;stroke:rgba(0,0,0,.18);stroke-width:1"/>
      <rect x="${x - 7.5 * k}" y="${y - 6.5 * k}" width="${15 * k}" height="${5 * k}" rx="1" style="fill:#1f2a37"/>
      ${[0, 1, 2, 3].map(n => `<rect x="${x - 6.6 * k + n * 3.4 * k}" y="${y - 5.8 * k}" width="${2.6 * k}" height="${3.6 * k}" rx=".5" style="fill:${n === 3 ? "#e5533d" : "#e8edf3"}"/>`).join("")}
      <circle cx="${x}" cy="${y + 4 * k}" r="${3.6 * k}" style="fill:none;stroke:#c3cbd5;stroke-width:${0.8 * k}"/>
      <line x1="${x}" y1="${y + 4 * k}" x2="${x + 2.4 * k}" y2="${y + 1.8 * k}" style="stroke:#e5533d;stroke-width:${1.1 * k};stroke-linecap:round"/>
      <circle cx="${x}" cy="${y + 4 * k}" r="${0.9 * k}" style="fill:#1f2a37"/>
    </g>`;
  };
  const pct = (v, p) => v !== null && p ? Math.round(v / p * 100) : null;
  const caseFin = (x, y, n, parentV) => { // bâtiment / usage au bout d'un départ
    const v = n.v, p = pct(v, parentV);
    const titre = n.direct ? court(n.parentC && n.parentC.id !== racineCourante ? `Reste · ${nomCase(n.parentC)}` : "Reste du site", 20) : n.groupe ? `${n.n} compteurs` : n.ecs ? "Eau chaude (ECS)" : nomCase(n.c);
    const sous = n.direct ? "sans compteur dédié" : n.groupe ? "regroupés" : n.ecs ? court(n.c.nom || "production", 18) : court(n.c.emplacement || n.c.nom || "", 20);
    const coul = n.direct ? GRIS : n.ecs ? ROUGE : E.couleur, tiret = n.direct || (!n.deduit && !n.groupe) ? "stroke-dasharray:6 4;" : "";
    const ligne3 = v === null ? (n.groupe && n.sansMesure ? `${n.sansMesure} sans mesure` : "pas de mesure") : `${nf(v)} ${unite}${p !== null ? ` · ${p} %` : ""}`;
    const ligne4 = n.direct && n.ecsInclus ? `dont eau chaude ${nf(n.ecsInclus)}` : n.ecs && !n.deduit ? "compris dans le reste" : n.direct && v !== null && v < 0 ? "⚠ relevés à vérifier" : "";
    return `<g${n.c ? ` data-pl-c="${esc(n.c.id)}"` : ""}><title>${esc(n.c ? `${n.c.nom || ""}${n.c.emplacement ? " — " + n.c.emplacement : ""}` : n.direct ? "Reste = compteur au-dessus − sous-compteurs bleus : l'eau consommée là où il n'y a pas de compteur dédié (sanitaires, cuisine, arrosage… ou fuite)." : titre)}</title>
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
        // L'eau chaude (ECS) d'un compteur se branche sur son tronc, entre lui et
        // ses sous-compteurs de lieu — pas sur la même rangée qu'eux (plus clair).
        const ecsTaps = e.enf.filter(k => k.ecs && !k.enf.length);
        const autres = e.enf.filter(k => !(k.ecs && !k.enf.length));
        out.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + H}" style="${st}"/>`);
        out.push(compteurM(cx, y + 48, coul));
        out.push(`<g data-pl-c="${esc(e.c.id)}"><title>${esc(e.c.nom || "")}</title>${t(cx + 22, y + 44, nomCase(e.c), "font:800 12.5px Montserrat,system-ui;fill:var(--text)", "start")}${t(cx + 22, y + 60, e.v === null ? "pas de mesure" : `${nf(e.v)} ${unite}${p !== null ? ` · ${p} %` : ""}`, "font:700 11.5px 'IBM Plex Mono',monospace;fill:var(--text-dim)", "start")}</g>`);
        ecsTaps.forEach((k, i) => {
          const byTop = y + 100 + i * 74, bxC = Math.max(x + W / 2, cx - 84);
          out.push(`<line x1="${cx}" y1="${byTop + 32}" x2="${bxC + W / 2}" y2="${byTop + 32}" style="stroke:${ROUGE};stroke-width:4;stroke-dasharray:9 6;fill:none"/>`);
          out.push(compteurM((cx + bxC + W / 2) / 2, byTop + 32, ROUGE, 12, false));
          out.push(caseFin(bxC, byTop, k, e.v));
        });
        const eA = { enf: autres.length ? autres : e.enf }, wA = largeur(eA), xA = cx - wA / 2;
        departs(eA, xA, y + H, e.v, out);
        out.push(`<line x1="${Math.min(cx, xA + largeur(eA.enf[0]) / 2)}" y1="${y + H}" x2="${Math.max(cx, xA + wA - largeur(eA.enf[eA.enf.length - 1]) / 2)}" y2="${y + H}" style="stroke:${coul};stroke-width:6;stroke-linecap:round"/>`);
      }
      x += w + G;
    });
    // Plusieurs compteurs d'un même site sur ce collecteur (ex. Centre équestre gauche + droite) :
    // accolade sous leurs cases avec le total du site.
    for (let i = 0; i < centres.length;) {
      const [, e] = centres[i], site = e.c && !e.enf.length && !e.direct && !e.groupe && !e.ecs ? e.c.dossierId : null;
      let j = i + 1;
      while (site && j < centres.length && centres[j][1].c?.dossierId === site && !centres[j][1].enf.length && !centres[j][1].ecs) j++;
      if (site && j - i >= 2) {
        const grp = centres.slice(i, j), xa = grp[0][0] - W / 2 + 6, xb = grp[grp.length - 1][0] + W / 2 - 6, yb = y + 92 + 64 + 12;
        const vals = grp.map(([, n]) => n.v), connus = vals.filter(v => v !== null), tot = connus.reduce((a2, b2) => a2 + b2, 0), p = pct(connus.length ? tot : null, parentV);
        const nom = nomPropre(siteDe.get(site)?.nom || "");
        out.push(`<path d="M${xa} ${yb - 6} V${yb} H${xb} V${yb - 6} M${(xa + xb) / 2} ${yb} V${yb + 6}" style="fill:none;stroke:${E.couleur};stroke-width:2"/>`);
        out.push(`<rect x="${(xa + xb) / 2 - 110}" y="${yb + 8}" width="220" height="24" rx="12" style="fill:color-mix(in srgb,${E.couleur} 14%,var(--panel));stroke:${E.couleur};stroke-width:1.5"/>`);
        out.push(t((xa + xb) / 2, yb + 24, `Total ${court(nom, 18)} : ${connus.length ? nf(tot) + " " + unite : "—"}${p !== null ? ` · ${p} %` : ""}${connus.length < grp.length ? " (incomplet)" : ""}`, "font:800 12px Montserrat,system-ui;fill:var(--text)"));
      }
      i = Math.max(j, i + 1);
    }
    return centres;
  };
  let racineCourante = null;
  const synoptique = (racine) => {
    racineCourante = racine.id;
    const n = arbre(racine), coul = E.couleur;
    const largeurTot = X0 + Math.max(W, largeur(n)) + 30, hauteur = n.enf.length ? Y0 + (profondeur(n) - 1) * H + 92 + 86 + 40 : Y0 + 60;
    const out = [];
    out.push(`<rect x="10" y="${Y0 - 24}" width="72" height="48" rx="8" style="fill:var(--panel-alt);stroke:var(--border);stroke-width:1.5"/>${t(46, Y0 - 3, "Arrivée", "font:700 11px system-ui;fill:var(--text-dim)")}${t(46, Y0 + 13, "réseau", "font:700 11px system-ui;fill:var(--text-dim)")}`);
    if (n.enf.length) {
      const dernier = X0 + largeur(n) - largeur(n.enf[n.enf.length - 1]) / 2;
      out.push(`<line x1="82" y1="${Y0}" x2="${dernier}" y2="${Y0}" style="stroke:${coul};stroke-width:8;stroke-linecap:round"/>`);
    } else out.push(`<line x1="82" y1="${Y0}" x2="${X0 + 20}" y2="${Y0}" style="stroke:${coul};stroke-width:8;stroke-linecap:round"/>`);
    out.push(`<polygon points="104,${Y0 - 11} 104,${Y0 + 11} 118,${Y0}" style="fill:${coul}"/><polygon points="132,${Y0 - 11} 132,${Y0 + 11} 118,${Y0}" style="fill:${coul}"/>`);
    out.push(compteurM(174, Y0, "#c9a227", 24, false));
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
      <div><h2>Plans des <span>réseaux</span></h2><p>Le trajet de l'eau sur chaque site, de gauche à droite : l'arrivée, le compteur général, puis chaque départ avec son compteur jusqu'au bâtiment. Volumes consommés sur ${libPeriode}, en m³.</p></div>
      <div class="sdw-kpis"><div><b>${sitesReseau.length}</b><small>site(s) avec sous-compteurs</small></div><div><b>${sitesSimples.length}</b><small>site(s) à compteur unique</small></div></div>
    </div>
    <div class="rg-filtres">
      <div class="rg-groupe">${energies.map(x => `<button class="rg-chip ${x.id === E.id ? "on" : ""}" data-pl-en="${x.id}">${x.icone} ${esc(x.label)}</button>`).join("")}</div>
      <div class="rg-groupe">${PERIODES.map(([id, lib]) => `<button class="rg-chip ${f.periode === id ? "on" : ""}" data-pl-per="${id}">${lib}</button>`).join("")}<button class="rg-chip ${f.periode === "perso" ? "on" : ""}" data-pl-per="perso">📅 De date à date</button></div>
      ${f.periode === "perso" ? `<div class="rg-groupe pl-dates"><label>Du <input type="date" id="pl-d1" value="${esc(f.pDebut || "")}"></label><label>au <input type="date" id="pl-d2" value="${esc(f.pFin || "")}"></label>${!perso ? `<span class="hint">Choisis les deux dates.</span>` : ""}</div>` : ""}
      <div class="rg-groupe"><select id="pl-asso"><option value="">Toutes les structures</option>${[...new Set(o.sites.map(s => s.association || "Autres sites"))].sort((a, b) => rangAssociation(a) - rangAssociation(b) || a.localeCompare(b, "fr")).map(a => `<option ${f.asso === a ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>
        <input id="pl-q" type="search" placeholder="🔍 Site ou compteur…" value="${esc(f.q)}"></div>
    </div>
    <details class="pl-aide" ${f.aideFermee ? "" : "open"}><summary>❓ Comment lire ce plan</summary><div class="pl-aide-liste">
      <div>${`<svg width="34" height="24" viewBox="0 0 44 30" aria-hidden="true">${compteurM(22, 15, "#c9a227", 11, false)}</svg>`}<span><b>Compteur général</b> : toute l'eau qui entre sur le site.</span></div>
      <div>${`<svg width="34" height="24" viewBox="0 0 44 30" aria-hidden="true">${compteurM(22, 15, "#2a78d6", 11, false)}</svg>`}<span><b>Sous-compteur</b> : l'eau d'un bâtiment ou d'un usage précis. Elle est retirée du compteur au-dessus.</span></div>
      <div>${`<svg width="34" height="24" viewBox="0 0 44 30" aria-hidden="true">${compteurM(22, 15, "#e5533d", 11, false)}</svg>`}<span><b>Eau chaude</b> : l'eau froide envoyée vers la production d'eau chaude. Elle n'est pas retirée : elle est comprise dans le reste.</span></div>
      <div><i class="pl-ic-reste"></i><span><b>Reste</b> = compteur au-dessus − ses sous-compteurs : l'eau consommée là où il n'y a pas de compteur dédié (sanitaires, cuisine, arrosage… ou une fuite).</span></div>
      <div><i class="pl-ic-pc">%</i><span>Part du compteur juste au-dessus. Ex. « 18 % » : ce départ consomme 18 % de l'eau du compteur qui l'alimente.</span></div>
    </div></details>
    ${sitesReseau.length ? sitesReseau.map(carteSite).join("") : `<p class="hint">Aucun site avec des sous-compteurs pour cette énergie.</p>`}
    ${sitesSimples.length ? `<details class="pl-simples" ${f.simples ? "open" : ""}><summary>📋 ${sitesSimples.length} site(s) avec un compteur unique (sans sous-compteur) <span>▾</span></summary>
      <div class="pl-simples-liste">${sitesSimples.map(s => parSite.get(s.id).map(c => { const v = valeur(c); return `<div class="pl-simple" style="--c:${categorieSite(s).couleur}"><b>${esc(nomPropre(s.nom))}</b><small>${esc(court(c.nom || E.label, 40))}</small><span>${v === null ? "<em>pas de mesure</em>" : `<b>${nf(v)}</b> ${unite}`}</span></div>`; }).join("")).join("")}</div></details>` : ""}
  </div>`;

  const re = () => { const y = window.scrollY; renderPlanReseaux(zone, o); window.scrollTo({ top: y }); };
  zone.querySelector("#pl-retour")?.addEventListener("click", () => o.onRetour());
  zone.querySelectorAll("[data-pl-en]").forEach(b => b.onclick = () => { f.energie = b.dataset.plEn; re(); });
  zone.querySelectorAll("[data-pl-per]").forEach(b => b.onclick = () => { f.periode = b.dataset.plPer; if (f.periode === "perso" && !f.pFin) { const t = new Date(); f.pFin = t.toISOString().slice(0, 10); f.pDebut = new Date(t.getFullYear(), t.getMonth() - 1, t.getDate()).toISOString().slice(0, 10); } re(); });
  zone.querySelector("#pl-d1") && (zone.querySelector("#pl-d1").onchange = (e) => { f.pDebut = e.target.value; re(); });
  zone.querySelector("#pl-d2") && (zone.querySelector("#pl-d2").onchange = (e) => { f.pFin = e.target.value; re(); });
  zone.querySelector("#pl-asso").onchange = (e) => { f.asso = e.target.value; re(); };
  zone.querySelector(".pl-simples")?.addEventListener("toggle", (e) => { f.simples = e.target.open; });
  zone.querySelector(".pl-aide")?.addEventListener("toggle", (e) => { f.aideFermee = !e.target.open; });
  const champ = zone.querySelector("#pl-q");
  champ.oninput = () => { f.q = champ.value; const pos = champ.selectionStart; re(); const n = document.getElementById("pl-q"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } };
}
