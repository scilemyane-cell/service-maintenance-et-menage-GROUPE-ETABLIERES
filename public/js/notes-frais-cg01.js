// notes-frais-cg01.js — Note de frais de déplacements (formulaire officiel CG01
// du Groupe Établières), partagée entre la page « lien » des salariés
// (notes-frais-guest.html) et la tuile « Notes de frais » de l'appli.
//  • Le formulaire n'est jamais modifié : la page est l'image du document
//    officiel, l'appli ne fait qu'écrire dans les cases (même méthode que la
//    note de frais de l'astreinte).
//  • Kilomètres calculés par l'appli (itinéraire le plus court, IGN
//    Géoplateforme, comme le demande le CG01), jamais saisis par le salarié.
//  • Justificatifs (tickets) ajoutés en pages suivantes du PDF, pour Zeendoc.

export const TARIF_KM = 0.447;
export const ASSOCIATIONS = ["ECOLE", "ARMONIA", "AGROPOLIS"];
export const STATUTS = {
  salarie_prive: "Salarié droit privé", salarie_public: "Salarié droit public",
  etudiant: "Étudiant", intervenant: "Intervenant facturation",
  intervenant_benevole: "Intervenant bénévole", sg_maintenance: "SG Maintenance",
};
// Sites à cocher du formulaire CG01 (MAJ 15/10/2026), par association, comme sur le papier.
export const SITES_PAR_ASSO = {
  ECOLE: ["SG MAINTENANCE"],
  ARMONIA: ["Centre équestre", "Rés. Valoria", "Accueil groupes", "EDP LRSY", "EDP FLC", "SG MAINTENANCE"],
  AGROPOLIS: ["Agro RS", "CS", "La Yole", "Les Prêles", "Le Cap", "Le Mail", "Le Relais", "Le Bois blanc", "Les 3 Portes", "Chal/ Noirmoutier", "St Jean de Monts", "St Christophe", "Etablières", "DR", "SVDP", "Chal /St Gilles", "SG MAINTENANCE"],
};
export const TYPES_TICKET = {
  peage: "Péage", carburant: "Carburant", parking: "Parking", repas: "Repas",
  hotel: "Hôtel", transport: "Transport", autre: "Autre",
};
export const ICONES_TICKET = { peage: "🛣️", carburant: "⛽", parking: "🅿️", repas: "🍽️", hotel: "🛏️", transport: "🚆", autre: "🧾" };

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const RE_IMG = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/i;
const imgSure = (v) => RE_IMG.test(String(v || "")) ? v : "";
export const euros = (n) => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
export const nomMois = (mois) => { const [a, m] = String(mois).split("-").map(Number); return new Date(a, (m || 1) - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }); };
export const dateHeure = (ms) => ms ? new Date(ms).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).replace(" ", " à ") : "";
const frDate = (iso) => iso ? new Date(iso + "T12:00:00").toLocaleDateString("fr-FR") : "";
const norm = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/^(residence|res\.?)\s+/, "").replace(/[^a-z0-9]/g, "");
export const nomPrenom = (p) => `${String(p?.nom || "").toUpperCase()} ${p?.prenom || ""}`.trim();

// ---------- Adresses et kilomètres ----------
// Recherche (Géoplateforme IGN) : adresses ET lieux (« Lycée des Établières La Roche-sur-Yon »).
const premier = (v) => Array.isArray(v) ? v[0] : v;
const versAdresse = (f) => {
  const p = f.properties || {}, [lon, lat] = f.geometry.coordinates;
  if (p._type === "poi" || p.toponym || p.category) {
    const nom = premier(p.toponym) || premier(p.name) || "", ville = premier(p.city) || "", cp = premier(p.postcode) || "";
    return { label: [nom, [cp, ville].filter(Boolean).join(" ")].filter(Boolean).join(", "), lieu: nom, ville, cp, lon, lat, poi: true };
  }
  return { label: p.label || "", ville: p.city || p.name || "", cp: p.postcode || "", lon, lat };
};
export async function chercherAdresses(q) {
  q = String(q || "").trim(); if (q.length < 3) return [];
  const req = async (u) => { try { const r = await fetch(u); if (!r.ok) return null; return (await r.json()).features || []; } catch { return null; } };
  const [adr, poi] = await Promise.all([
    // Résultats favorisés autour de la Vendée (lat/lon), comme sur le terrain.
    req(`https://data.geopf.fr/geocodage/search?limit=8&lat=46.67&lon=-1.43&q=${encodeURIComponent(q)}`),
    req(`https://data.geopf.fr/geocodage/search?index=poi&limit=5&lat=46.67&lon=-1.43&q=${encodeURIComponent(q)}`),
  ]);
  let l = [...(poi || []).map(f => ({ ...versAdresse({ ...f, properties: { ...f.properties, _type: "poi" } }), score: f.properties?._score || f.properties?.score || 0 })), ...(adr || []).map(f => ({ ...versAdresse(f), score: f.properties?.score || 0 }))];
  if (!adr && !poi) { const b = await req(`https://api-adresse.data.gouv.fr/search/?limit=6&q=${encodeURIComponent(q)}`); if (!b) throw new Error("Recherche d'adresse indisponible (réseau)."); l = b.map(versAdresse); }
  const vus = new Set();
  // Outre-mer (97x/98x) seulement si la recherche le précise (code postal ou nom tapé).
  const dom = /\b9[78]\d{3}\b|guadeloupe|martinique|guyane|r[ée]union|mayotte|cal[ée]donie|polyn[ée]sie/i.test(q);
  l = l.filter(a => dom || !/^9[78]/.test(String(a.cp || "")));
  // Distance à la Vendée : à score proche, le plus près passe devant.
  const d = (a) => Math.hypot((a.lat || 0) - 46.67, ((a.lon || 0) + 1.43) * 0.69);
  return l.sort((a, b) => ((b.score || 0) - d(b) * 0.02) - ((a.score || 0) - d(a) * 0.02)).filter(a => a.label && !vus.has(a.label) && vus.add(a.label)).slice(0, 7);
}
// Adresse la plus proche d'un point pointé sur la carte.
export async function adresseAuPoint(lon, lat) {
  for (const u of [`https://data.geopf.fr/geocodage/reverse?lon=${lon}&lat=${lat}&limit=1`, `https://api-adresse.data.gouv.fr/reverse/?lon=${lon}&lat=${lat}&limit=1`]) {
    try { const r = await fetch(u); if (!r.ok) continue; const f = (await r.json()).features?.[0]; if (f) return { ...versAdresse(f), lon, lat }; } catch { /* suivant */ }
  }
  return { label: `Point GPS ${lat.toFixed(5)}, ${lon.toFixed(5)}`, ville: "", cp: "", lon, lat };
}

// ---------- Carte : pointer l'endroit exact ----------
function chargerLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (window.__leafletLoading) return window.__leafletLoading;
  window.__leafletLoading = new Promise((ok, ko) => {
    const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(css);
    const sc = document.createElement("script"); sc.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"; sc.onload = () => ok(window.L); sc.onerror = () => { window.__leafletLoading = null; ko(new Error("Carte indisponible (réseau)")); }; document.head.appendChild(sc);
  });
  return window.__leafletLoading;
}
const FONDS = {
  plan: ["https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/png", 19],
  photo: ["https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/jpeg", 19],
};
// Ouvre une carte plein écran centrée sur « depart » ; on touche / déplace le repère à l'endroit exact.
// Renvoie l'adresse validée (avec ses coordonnées) ou null si annulé.
export async function pointerSurCarte(depart, { titre = "Pointez l'endroit exact" } = {}) {
  try { document.activeElement?.blur?.(); } catch { /* */ }
  const L = await chargerLeaflet();
  return new Promise((fin) => {
    const fond = document.createElement("div");
    fond.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:10px";
    fond.innerHTML = `<div style="background:#fff;color:#1d2433;border-radius:14px;width:100%;max-width:720px;height:min(92dvh,760px);display:flex;flex-direction:column;overflow:hidden;font:15px system-ui,-apple-system,Segoe UI,Roboto,sans-serif">
      <div style="padding:12px 14px;display:flex;gap:8px;align-items:center;border-bottom:1px solid #e3e0d6"><b style="flex:1">📍 ${esc(titre)}</b>
        <button type="button" data-fond="plan" style="padding:6px 10px;border:1px solid #ccc;border-radius:8px;background:#1f5f8b;color:#fff;font:inherit;font-size:13px">Plan</button>
        <button type="button" data-fond="photo" style="padding:6px 10px;border:1px solid #ccc;border-radius:8px;background:#fff;font:inherit;font-size:13px">Satellite</button></div>
      <div data-carte style="flex:1;min-height:0"></div>
      <div style="padding:10px 14px;border-top:1px solid #e3e0d6;display:grid;gap:8px">
        <div style="font-size:13px;color:#5b6475">Touchez la carte ou faites glisser le repère à l'endroit exact où vous êtes allé.</div>
        <div data-adr style="font-weight:600;min-height:20px">${esc(depart?.label || "")}</div>
        <div style="display:flex;gap:8px"><button type="button" data-annuler style="flex:1;padding:12px;border:1px solid #ccc;border-radius:10px;background:#fff;font:inherit;font-weight:600">Annuler</button>
        <button type="button" data-ok style="flex:2;padding:12px;border:0;border-radius:10px;background:#1e7a46;color:#fff;font:inherit;font-weight:700">✓ Valider ce point</button></div>
      </div></div>`;
    document.body.appendChild(fond);
    const centre = depart?.lat ? [depart.lat, depart.lon] : [46.67, -1.43];
    const map = L.map(fond.querySelector("[data-carte]"), { zoomSnap: 0.5 }).setView(centre, depart?.lat ? 18 : 10);
    let couche = null;
    const mettreFond = (k) => { couche?.remove(); couche = L.tileLayer(FONDS[k][0], { maxNativeZoom: FONDS[k][1], maxZoom: 20, attribution: "© IGN Géoplateforme" }).addTo(map); fond.querySelectorAll("[data-fond]").forEach(b => { const on = b.dataset.fond === k; b.style.background = on ? "#1f5f8b" : "#fff"; b.style.color = on ? "#fff" : "#1d2433"; }); };
    mettreFond("plan");
    const icone = L.divIcon({ className: "", html: `<div style="font-size:38px;line-height:1;transform:translate(-50%,-100%);filter:drop-shadow(0 2px 2px rgba(0,0,0,.4))">📍</div>`, iconSize: [0, 0] });
    const rep = L.marker(centre, { draggable: true, icon: icone }).addTo(map);
    let choix = depart?.lat ? { ...depart } : null, jeton = 0;
    const zoneAdr = fond.querySelector("[data-adr]"), ok = fond.querySelector("[data-ok]");
    const placer = async (ll) => {
      rep.setLatLng(ll); const j = ++jeton; zoneAdr.textContent = "⏳ Recherche de l'adresse…"; ok.disabled = true;
      const a = await adresseAuPoint(+ll.lng.toFixed(6), +ll.lat.toFixed(6)); if (j !== jeton) return;
      // Lieu choisi dans la recherche (ex. lycée) : on garde son nom si le point reste à moins de 300 m.
      const proche = depart?.lieu && depart.lat && map.distance([depart.lat, depart.lon], ll) < 300;
      choix = { ...a, label: proche ? `${depart.lieu} – ${a.label}` : a.label, lieu: proche ? depart.lieu : "", pointe: true };
      zoneAdr.textContent = choix.label; ok.disabled = false;
    };
    map.on("click", (e) => placer(e.latlng));
    rep.on("dragend", () => placer(rep.getLatLng()));
    if (depart?.lat && !depart.label) placer(L.latLng(centre));
    setTimeout(() => map.invalidateSize(), 60);
    const fermer = (v) => { map.remove(); fond.remove(); fin(v); };
    fond.querySelectorAll("[data-fond]").forEach(b => b.addEventListener("click", () => mettreFond(b.dataset.fond)));
    fond.querySelector("[data-annuler]").addEventListener("click", () => fermer(null));
    ok.addEventListener("click", () => fermer(choix ? { ...choix, pointe: true } : null));
  });
}
// Itinéraire le plus rapide (autoroute) : utilisé quand un ticket de péage est déclaré le même jour,
// pour rembourser le trajet réellement fait. Sans péage, c'est le trajet le plus court (CG01).
export async function distanceKmAutoroute(a, b) {
  if (!a?.lon || !b?.lon) throw new Error("Adresse non localisée");
  try {
    const r = await fetch(`https://data.geopf.fr/navigation/itineraire?resource=bdtopo-osrm&start=${a.lon},${a.lat}&end=${b.lon},${b.lat}&profile=car&optimization=fastest&distanceUnit=kilometer&getSteps=false&geometryFormat=polyline`);
    if (r.ok) { const j = await r.json(); if (Number.isFinite(j.distance)) return Math.round(j.distance); }
  } catch { /* repli */ }
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`);
  const j = r.ok ? await r.json() : {};
  const d = j.routes?.[0]?.distance; if (!Number.isFinite(d)) throw new Error("Itinéraire autoroute indisponible");
  return Math.round(d / 1000);
}
// Km retenus pour un déplacement : par l'autoroute si un ticket de péage est déclaré ce jour-là.
export const parAutoroute = (t, tickets) => !!t.kmAllerAutoroute && (tickets || []).some(k => k.type === "peage" && k.date === t.date);
export function kmEffectif(t, tickets) {
  if (!parAutoroute(t, tickets)) return Number(t.km) || 0;
  return t.kmAllerAutoroute * (t.allerRetour ? 2 : 1);
}
// Distance routière la plus courte (CG01 : « trajet le plus court »), en km entiers.
export async function distanceKm(a, b) {
  if (!a?.lon || !b?.lon) throw new Error("Adresse non localisée");
  try {
    const r = await fetch(`https://data.geopf.fr/navigation/itineraire?resource=bdtopo-osrm&start=${a.lon},${a.lat}&end=${b.lon},${b.lat}&profile=car&optimization=shortest&distanceUnit=kilometer&getSteps=false&geometryFormat=polyline`);
    if (r.ok) { const j = await r.json(); if (Number.isFinite(j.distance)) return { km: Math.round(j.distance), source: "IGN" }; }
  } catch { /* repli */ }
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false&alternatives=3`);
  if (!r.ok) throw new Error("Calcul d'itinéraire indisponible");
  const j = await r.json();
  const d = Math.min(...(j.routes || []).map(x => x.distance));
  if (!Number.isFinite(d)) throw new Error("Aucun itinéraire trouvé");
  return { km: Math.round(d / 1000), source: "OpenStreetMap" };
}

// ---------- Lignes du formulaire ----------
// Un trajet = une ligne. Les tickets du même jour vont dans « Frais annexes » de la
// première ligne de ce jour ; un ticket sans trajet ce jour-là a sa propre ligne.
export function lignesFormulaire(trajets, tickets) {
  const t = [...(trajets || [])].sort((x, y) => String(x.date).localeCompare(String(y.date)) || (x.creeLe || 0) - (y.creeLe || 0));
  const restants = [...(tickets || [])];
  const fmt = (k) => `${TYPES_TICKET[k.type] || "Frais"} ${euros(k.montant)}`;
  const lignes = t.map(x => ({ date: x.date, lieuDepart: x.depart?.label || x.depart?.ville || "", villeDestination: x.arrivee?.label || x.arrivee?.ville || "", nature: (x.nature || "") + (x.vehicule === "service" ? " (véhicule de service)" : parAutoroute(x, tickets) ? " (par autoroute, péage joint)" : ""), km: x.vehicule === "service" ? "VS" : kmEffectif(x, tickets), tickets: [] }));
  for (const l of lignes) {
    if (l.tickets.length || lignes.find(y => y.date === l.date) !== l) continue;
    for (let i = restants.length - 1; i >= 0; i--) if (restants[i].date === l.date) l.tickets.unshift(restants.splice(i, 1)[0]);
  }
  for (const k of restants) lignes.push({ date: k.date || "", lieuDepart: "", villeDestination: "", nature: k.libelle || TYPES_TICKET[k.type] || "", km: "", tickets: [k], seul: true });
  lignes.sort((x, y) => String(x.date).localeCompare(String(y.date)));
  for (const l of lignes) { l.fraisAnnexes = l.tickets.map(fmt).join(" ; "); l.montantAnnexes = l.tickets.reduce((s, k) => s + (Number(k.montant) || 0), 0); }
  return lignes;
}
export function totaux(trajets, tickets) {
  // Véhicule de service : le trajet est déclaré (contrôle) mais ne donne pas d'indemnités km.
  const km = (trajets || []).filter(x => x.vehicule !== "service").reduce((s, x) => s + kmEffectif(x, tickets), 0);
  const frais = (tickets || []).reduce((s, x) => s + (Number(x.montant) || 0), 0);
  return { km, frais, indemnites: Math.round(km * TARIF_KM * 100) / 100, total: Math.round((km * TARIF_KM + frais) * 100) / 100 };
}

// ---------- Pages imprimées ----------
const CSS = `
.cg01-page{ position:relative; width:210mm; height:296mm; overflow:hidden; background:#fff; }
.cg01-page > img.cg-fond{ position:absolute; inset:0; width:100%; height:100%; }
.cg01-page .cg-t{ position:absolute; font:8.5pt Calibri, Carlito, Arial, sans-serif; color:#0b1f6b; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; line-height:1.2; }
.cg01-page .cg-x{ position:absolute; font:700 9.5pt Arial, sans-serif; color:#0b1f6b; line-height:1; }
.cg01-page .cg-sig{ position:absolute; object-fit:contain; }
.cg-essai{ position:absolute; left:50%; top:46%; transform:translate(-50%,-50%) rotate(-30deg); font:700 40pt Arial, sans-serif; color:rgba(200,30,30,.28); white-space:nowrap; pointer-events:none; }
.nf-just{ position:relative; width:210mm; height:296mm; background:#fff; color:#1d2433; font:10pt Arial, sans-serif; padding:12mm 14mm; box-sizing:border-box; display:flex; flex-direction:column; gap:6mm; }
.nf-just h2{ margin:0; font-size:12pt; color:#0b1f6b; border-bottom:1.5px solid #0b1f6b; padding-bottom:2mm; }
.nf-just .nf-j{ flex:1; min-height:0; display:flex; flex-direction:column; gap:2mm; border:1px solid #c9ccd6; border-radius:2mm; padding:3mm; }
.nf-just .nf-j b{ font-size:10.5pt; }
.nf-just .nf-j div{ flex:1; min-height:0; display:flex; align-items:center; justify-content:center; }
.nf-just .nf-j img{ max-width:100%; max-height:100%; object-fit:contain; }
.nf-just .nf-pied{ font-size:8pt; color:#6b7280; text-align:center; }`;
function injecterCss() { if (document.getElementById("nf-cg01-css")) return; const s = document.createElement("style"); s.id = "nf-cg01-css"; s.textContent = CSS; document.head.appendChild(s); }

export function pagesFormulaire({ profil, mois, trajets, tickets, signature = "", test = false }) {
  const lignes = lignesFormulaire(trajets, tickets);
  const tot = totaux(trajets, tickets);
  const W = 595.3, H = 841.9;
  const pos = (x, y) => `left:${(x / W * 100).toFixed(3)}%;top:${(y / H * 100).toFixed(3)}%`;
  const croix = (x, y) => `<span class="cg-x" style="${pos(x + 1.3, y + 1.4)}">✕</span>`;
  const txt = (x, y, t, w, extra = "") => `<span class="cg-t" style="${pos(x, y)};width:${(w / W * 100).toFixed(3)}%;${extra}">${t}</span>`;
  const asso = String(profil.association || "ECOLE").toUpperCase();
  const statut = profil.statut || "salarie_prive";
  const CASES_ASSO = { ECOLE: [93, 139], ARMONIA: [172, 139], AGROPOLIS: [379, 139] };
  const CASES_STATUT = { salarie_prive: 174, salarie_public: 190, etudiant: 206, intervenant: 222, intervenant_benevole: 238 };
  const CASE_SG = { ECOLE: [23, 254], ARMONIA: [164, 254], AGROPOLIS: [483, 254] }[asso] || [23, 254];
  const CASES_SITES = [
    [164, [["Centre équestre", 174], ["Rés. Valoria", 190], ["Accueil groupes", 206], ["EDP LRSY", 222], ["EDP FLC", 238]]],
    [306, [["Agro RS", 174], ["CS", 190], ["La Yole", 206], ["Les Prêles", 222], ["Le Cap", 238], ["Le Mail", 254]]],
    [377, [["Le Relais", 174], ["Le Bois blanc", 190], ["Les 3 Portes", 206], ["Chal/ Noirmoutier", 222], ["St Jean de Monts", 238], ["St Christophe", 254]]],
    [483, [["Etablières", 174], ["DR", 190], ["SVDP", 206], ["Chal /St Gilles", 222]]],
  ];
  const siteCoche = norm(profil.site);
  let caseSite = null;
  if (siteCoche === norm("SG MAINTENANCE") || statut === "sg_maintenance") caseSite = CASE_SG;
  for (const [x, l] of CASES_SITES) for (const [n, y] of l) if (!caseSite && siteCoche && norm(n) === siteCoche) caseSite = [x, y];
  const COLS = [21.6, 106.9, 218.2, 304.9, 414.7, 474.8, 567.7];
  const HAUT = 329, BAS = 527, INTERL = 8.6, ECART = 3;
  const largeur = (ci) => COLS[ci + 1] - COLS[ci] - 5;
  const nbLignes = (t, ci) => Math.max(1, Math.ceil(String(t || "").length * 3.55 / largeur(ci)));
  const contenu = (l) => [frDate(l.date), l.lieuDepart, l.villeDestination, l.nature, String(l.km), l.fraisAnnexes];
  const pages = [[]]; let y = HAUT;
  for (const l of lignes) {
    const h = Math.max(...contenu(l).map((t, ci) => nbLignes(t, ci))) * INTERL;
    if (y + h > BAS && pages[pages.length - 1].length) { pages.push([]); y = HAUT; }
    pages[pages.length - 1].push({ l, y }); y += h + ECART;
  }
  const cell = (ci, yy, t, centre = false) => txt(COLS[ci] + 2.5, yy, t, largeur(ci), (centre ? "text-align:center;" : "") + "white-space:normal;overflow-wrap:anywhere;text-overflow:clip;font-size:7.5pt;line-height:" + INTERL + "pt");
  const sig = imgSure(signature);
  return pages.map((pl, pi) => `
    <div class="cg01-page">
      <img class="cg-fond" src="/img/cg01-note-frais.jpg" alt="">
      ${txt(96, 118, esc(nomPrenom(profil)), 182)}${txt(339, 118, esc(nomMois(mois)), 182)}
      ${CASES_ASSO[asso] ? croix(...CASES_ASSO[asso]) : ""}
      ${CASES_STATUT[statut] ? croix(23, CASES_STATUT[statut]) : ""}
      ${caseSite ? croix(...caseSite) : ""}
      ${pl.map(({ l, y: yy }) => cell(0, yy, frDate(l.date), true) + cell(1, yy, esc(l.lieuDepart)) + cell(2, yy, esc(l.villeDestination)) + cell(3, yy, esc(l.nature)) + cell(4, yy, esc(String(l.km)), true) + cell(5, yy, esc(l.fraisAnnexes))).join("")}
      ${pi === pages.length - 1 ? cell(4, 533, `<b>${tot.km} km</b>`, true) + cell(5, 533, `<b>${euros(tot.total)}</b>`, true)
        + txt(306, 550, `Total de toutes les dépenses = indemnités km ${tot.km} km × ${String(TARIF_KM).replace(".", ",")} € (${euros(tot.indemnites)})`, 260, "font-size:7.5pt")
        + txt(306, 559.5, `+ frais annexes (${euros(tot.frais)}) = <b>${euros(tot.total)}</b>`, 260, "font-size:7.5pt") : txt(305, 533, `<i>suite page ${pi + 2}</i>`, 108)}
      ${profil.virement ? croix(31, 590) : ""}
      ${test ? `<div class="cg-essai">ESSAI — NE PAS TRAITER</div>` : ""}
      ${sig ? `<img class="cg-sig" src="${sig}" alt="" style="${pos(345, 672)};width:${(185 / W * 100).toFixed(3)}%;height:${(58 / H * 100).toFixed(3)}%">` : ""}
    </div>`).join("");
}

// Justificatifs : 2 par page, avec type, date, montant et libellé lus sur le ticket.
export function pagesJustificatifs({ profil, mois, tickets, trajets: trajetsCtrl = [] }) {
  const l = (tickets || []).filter(k => imgSure(k.data) || (k.pages || []).some(imgSure)).map(k => ({ ...k, alertes: alertesTicket(k, { trajets: trajetsCtrl, tickets, mois }) }));
  const morceaux = l.flatMap(k => [imgSure(k.data), ...(k.pages || []).map(imgSure)].filter(Boolean).map((src, i) => ({ k, src, i })));
  const pages = []; for (let i = 0; i < morceaux.length; i += 2) pages.push(morceaux.slice(i, i + 2));
  return pages.map((p, n) => `<div class="nf-just">
    <h2>Justificatifs — ${esc(nomPrenom(profil))} — ${esc(nomMois(mois))}</h2>
    ${p.map(({ k, src, i }) => `<div class="nf-j"><b>${esc(TYPES_TICKET[k.type] || "Frais")} · ${esc(frDate(k.date) || "date non lue")}${k.heure ? ` à ${esc(k.heure)}` : ""} · ${esc(euros(k.montant))}${i ? ` (page ${i + 1})` : ""}</b><small>${esc([k.commercant, k.libelle].filter(Boolean).join(" — "))}</small><small>${k.prisLe ? `📷 ${esc(k.prisSource === "import" ? "Fichier joint le" : "Photo prise le")} ${esc(dateHeure(k.prisLe))}` : ""}${k.ia ? " · lu automatiquement (IA)" : ""}</small>${(k.alertes || []).length ? `<small style="color:#b3261e;font-weight:700">⚠️ À vérifier : ${esc(k.alertes.join(" ; "))}</small>` : ""}<div><img src="${src}" alt=""></div></div>`).join("")}
    <div class="nf-pied">Annexe à la note de frais CG01 — justificatifs ${n + 1}/${pages.length}</div>
  </div>`).join("");
}

// RIB joint (remboursement par virement) : une page par image, à la suite des justificatifs.
export function pagesRib({ profil, mois, rib }) {
  return (rib || []).map(imgSure).filter(Boolean).map((src, i, l) => `<div class="nf-just">
    <h2>RIB — ${esc(nomPrenom(profil))} — ${esc(nomMois(mois))}${l.length > 1 ? ` (${i + 1}/${l.length})` : ""}</h2>
    <div class="nf-j"><b>Relevé d'identité bancaire joint pour le remboursement par virement</b><div><img src="${src}" alt=""></div></div>
    <div class="nf-pied">Annexe à la note de frais CG01 — RIB</div></div>`).join("");
}

// ---------- PDF ----------
function chargerScript(nom, src, integrity) {
  if (window[nom]) return Promise.resolve(window[nom]);
  if (window.chargerLib) return window.chargerLib(nom);
  return new Promise((ok, ko) => { const s = document.createElement("script"); s.src = src; if (integrity) { s.integrity = integrity; s.crossOrigin = "anonymous"; s.referrerPolicy = "no-referrer"; } s.onload = () => ok(window[nom]); s.onerror = () => ko(new Error("Chargement impossible (" + nom + ")")); document.head.appendChild(s); });
}
export const nomFichier = (profil, mois) => `Note de frais - ${nomPrenom(profil)} - ${nomMois(mois)}`.replace(/[^\p{L}\p{N} -]/gu, "").replace(/\s+/g, " ").trim() + ".pdf";

export async function genererPdf({ profil, mois, trajets, tickets, signature, test = false, rib = [] }) {
  injecterCss();
  const html2pdf = await chargerScript("html2pdf", "https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js", "sha512-GsLlZN/3F2ErC5ifS5QtgpiJtWd43JWSuIgh7mbzZ8zBps+dvLusV+eNQATqgA/HdeKFVgA5v3S/cIrLF7QnIg==");
  const html2canvas = window.html2canvas || await chargerScript("html2canvas", "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js");
  const racine = document.createElement("div");
  racine.style.cssText = "position:fixed;left:0;top:0;width:210mm;opacity:0.01;pointer-events:none;z-index:-1;background:#fff";
  racine.innerHTML = pagesFormulaire({ profil, mois, trajets, tickets, signature, test }) + pagesJustificatifs({ profil, mois, tickets, trajets }) + (profil.virement ? pagesRib({ profil, mois, rib }) : "");
  document.body.appendChild(racine);
  try {
    const images = [...racine.querySelectorAll("img")];
    await Promise.all(images.map(im => (im.complete && im.naturalWidth) ? null : new Promise(ok => { im.onload = im.onerror = ok; setTimeout(ok, 10000); })));
    if (!racine.querySelector("img.cg-fond")?.naturalWidth) throw new Error("formulaire officiel CG01 non chargé (connexion ?)");
    await new Promise(r => setTimeout(r, 150));
    const doc = await html2pdf().set({ jsPDF: { unit: "mm", format: "a4", orientation: "portrait" } }).from("<div></div>", "string").toPdf().get("pdf");
    const pages = [...racine.querySelectorAll(".cg01-page, .nf-just")], apercus = [];
    for (let k = 0; k < pages.length; k++) {
      const canvas = await html2canvas(pages[k], { scale: 2, useCORS: true, backgroundColor: "#ffffff", logging: false, onclone: (d) => d.querySelectorAll("div").forEach(n => { if (n.style.opacity === "0.01") n.style.opacity = "1"; }) });
      if (k) doc.addPage();
      const img = canvas.toDataURL("image/jpeg", 0.9); apercus.push(img);
      doc.addImage(img, "JPEG", 0, 0, 210, 296);
    }
    return { blob: doc.output("blob"), nom: (test ? "ESSAI - " : "") + nomFichier(profil, mois), nbPages: pages.length, apercus };
  } finally { racine.remove(); }
}

// Télécharge, ou sur téléphone propose le partage (mail, Teams…) du PDF.
export async function livrerPdf({ blob, nom }, { partager = false } = {}) {
  const fichier = new File([blob], nom, { type: "application/pdf" });
  if (partager && navigator.canShare?.({ files: [fichier] })) { try { await navigator.share({ files: [fichier], title: nom }); return "partage"; } catch (e) { if (e?.name === "AbortError") return "annule"; } }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = nom; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return "telecharge";
}

// ---------- Images (photo ou document importé) ----------
export function compresserImage(src, { max = 1500, poids = 330000 } = {}) {
  return new Promise((ok, ko) => {
    const img = new Image();
    img.onload = () => {
      const r = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      let q = 0.75, d = c.toDataURL("image/jpeg", q);
      while (d.length > poids && q > 0.3) { q -= 0.1; d = c.toDataURL("image/jpeg", q); }
      ok(d);
    };
    img.onerror = () => ko(new Error("Image illisible"));
    img.src = src;
  });
}
// Fichier choisi → liste d'images JPEG (un PDF donne une image par page, 3 pages max).
export async function fichierEnImages(f) {
  if (/pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)) {
    const pdfjs = await import(/* @vite-ignore */ "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.0.379/build/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.0.379/build/pdf.worker.min.mjs";
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise;
    const out = [];
    for (let n = 1; n <= Math.min(3, pdf.numPages); n++) {
      const page = await pdf.getPage(n), vp = page.getViewport({ scale: 2 });
      const c = document.createElement("canvas"); c.width = vp.width; c.height = vp.height;
      await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
      out.push(await compresserImage(c.toDataURL("image/jpeg", 0.92), { poids: 250000 }));
    }
    return out;
  }
  if (!/^image\//i.test(f.type) && !/\.(jpe?g|png|webp|heic|heif)$/i.test(f.name)) throw new Error("Format non pris en charge (photo ou PDF)");
  const url = URL.createObjectURL(f);
  try { return [await compresserImage(url)]; } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
}

// Date de prise de vue (EXIF DateTimeOriginal) d'une photo JPEG, en ms ; null si absente.
export async function dateExif(f) {
  try {
    const b = new DataView(await f.slice(0, 131072).arrayBuffer());
    if (b.getUint16(0) !== 0xFFD8) return null;
    let o = 2;
    while (o < b.byteLength - 4) {
      const m = b.getUint16(o), len = b.getUint16(o + 2);
      if (m === 0xFFE1 && b.getUint32(o + 4) === 0x45786966) {
        const t = o + 10, le = b.getUint16(t) === 0x4949, u16 = (p) => b.getUint16(p, le), u32 = (p) => b.getUint32(p, le);
        const lire = (ifd) => { const n = u16(t + ifd), r = {}; for (let i = 0; i < n; i++) { const e = t + ifd + 2 + i * 12; r[u16(e)] = e; } return r; };
        const ifd0 = lire(u32(t + 4)); let tags = ifd0;
        if (ifd0[0x8769]) tags = { ...ifd0, ...lire(u32(ifd0[0x8769] + 8)) };
        const e = tags[0x9003] || tags[0x0132]; if (!e) return null;
        const s = Array.from({ length: 19 }, (_, i) => String.fromCharCode(b.getUint8(t + u32(e + 8) + i))).join("");
        const m2 = s.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/); if (!m2) return null;
        const d = new Date(+m2[1], +m2[2] - 1, +m2[3], +m2[4], +m2[5], +m2[6]).getTime();
        return Number.isFinite(d) ? d : null;
      }
      o += 2 + len;
    }
  } catch { /* pas d'EXIF */ }
  return null;
}

// Brouillon de mail (.eml) avec le PDF en pièce jointe, prêt à envoyer vers l'adresse
// Zeendoc de l'association : Outlook (PC) l'ouvre comme un nouveau mail, il reste à cliquer « Envoyer ».
export async function brouillonZeendoc({ blob, nom }, { a, objet, texte }) {
  const b64 = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.readAsDataURL(blob); });
  const mot = (t) => `=?UTF-8?B?${btoa(unescape(encodeURIComponent(t)))}?=`;
  const bord = "nf" + Date.now().toString(36);
  const lignes = (t) => t.replace(/.{1,76}/g, "$&\r\n");
  const eml = [`To: ${a}`, `Subject: ${mot(objet)}`, "X-Unsent: 1", "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${bord}"`, "",
    `--${bord}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", lignes(btoa(unescape(encodeURIComponent(texte)))),
    `--${bord}`, `Content-Type: application/pdf; name="${mot(nom)}"`, "Content-Transfer-Encoding: base64", `Content-Disposition: attachment; filename="${mot(nom)}"`, "", lignes(b64),
    `--${bord}--`, ""].join("\r\n");
  const url = URL.createObjectURL(new Blob([eml], { type: "message/rfc822" }));
  const l = document.createElement("a"); l.href = url; l.download = nom.replace(/\.pdf$/i, "") + " - envoi Zeendoc.eml"; document.body.appendChild(l); l.click(); l.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// ---------- Alertes de contrôle (aide au manager, rien n'est bloqué) ----------
// Empreinte d'une image : repère un même ticket envoyé deux fois.
export async function empreinte(dataUrl) {
  try { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(dataUrl || ""))); return [...new Uint8Array(h)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join(""); } catch { return ""; }
}
// Clés du registre anti-doublon d'un ticket : « f » + empreinte du fichier, « t » + type/date/heure/montant.
export async function clesRegistre(k) {
  const c = [];
  if (k?.empreinte) c.push("f" + k.empreinte);
  if (k?.date && k?.heure && k?.montant) c.push("t" + await empreinte(`${k.type}|${k.date}|${k.heure}|${Number(k.montant).toFixed(2)}`));
  return c;
}
export function alertesTicket(k, { trajets = [], tickets = [], mois = "", nomDe = null } = {}) {
  const a = [];
  if (k.manuel) a.push("saisi à la main par le salarié (lecture automatique impossible) : comparer à la photo");
  if (k.doublonDe) a.push(`même justificatif déjà envoyé (${k.doublonDe})`);
  // Nom et date de l'autre dépôt : seulement pour l'administrateur (nomDe fourni), jamais pour le salarié.
  if (k.doublonAutre) a.push(nomDe && k.doublonAutreUid ? `ticket déjà déposé par ${nomDe(k.doublonAutreUid)}${k.doublonAutreLe ? ` le ${new Date(k.doublonAutreLe).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}` : "ticket déjà déposé par un autre salarié");
  if (k.date && mois && !k.date.startsWith(mois)) a.push(`daté du ${frDate(k.date)}, hors du mois de la note`);
  if (k.montant && tickets.some(x => x !== k && (x.id ? x.id !== k.id : true) && x.type === k.type && x.date === k.date && Math.abs((x.montant || 0) - k.montant) < 0.005)) a.push("deux tickets identiques (même type, date et montant)");
  if (k.date && !trajets.some(t => t.date === k.date)) a.push("aucun déplacement déclaré ce jour-là");
  return a;
}

// Tickets sans déplacement déclaré le même jour (obligatoire, sauf hôtel) : la note ne peut pas être validée.
export const TYPES_SANS_TRAJET = ["hotel"];
export function ticketsSansTrajet(trajets, tickets) {
  return (tickets || []).filter(k => (k.ia || k.manuel) && !TYPES_SANS_TRAJET.includes(k.type) && (!k.date || !(trajets || []).some(t => t.date === k.date)));
}
