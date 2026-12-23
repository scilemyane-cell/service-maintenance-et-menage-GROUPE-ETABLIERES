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
const frDate = (iso) => iso ? new Date(iso + "T12:00:00").toLocaleDateString("fr-FR") : "";
const norm = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/^(residence|res\.?)\s+/, "").replace(/[^a-z0-9]/g, "");
export const nomPrenom = (p) => `${String(p?.nom || "").toUpperCase()} ${p?.prenom || ""}`.trim();

// ---------- Adresses et kilomètres ----------
// Recherche d'adresse (Base Adresse Nationale via la Géoplateforme IGN).
export async function chercherAdresses(q) {
  q = String(q || "").trim(); if (q.length < 3) return [];
  for (const u of [`https://data.geopf.fr/geocodage/search?limit=6&q=${encodeURIComponent(q)}`, `https://api-adresse.data.gouv.fr/search/?limit=6&q=${encodeURIComponent(q)}`]) {
    try {
      const r = await fetch(u); if (!r.ok) continue;
      const j = await r.json();
      return (j.features || []).map(f => ({ label: f.properties.label, ville: f.properties.city || f.properties.name || "", cp: f.properties.postcode || "", lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
    } catch { /* service suivant */ }
  }
  throw new Error("Recherche d'adresse indisponible (réseau).");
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
  const lignes = t.map(x => ({ date: x.date, lieuDepart: x.depart?.ville || x.depart?.label || "", villeDestination: x.arrivee?.ville || x.arrivee?.label || "", nature: x.nature || "", km: Number(x.km) || 0, tickets: [] }));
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
  const km = (trajets || []).reduce((s, x) => s + (Number(x.km) || 0), 0);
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
.nf-just{ position:relative; width:210mm; height:296mm; background:#fff; color:#1d2433; font:10pt Arial, sans-serif; padding:12mm 14mm; box-sizing:border-box; display:flex; flex-direction:column; gap:6mm; }
.nf-just h2{ margin:0; font-size:12pt; color:#0b1f6b; border-bottom:1.5px solid #0b1f6b; padding-bottom:2mm; }
.nf-just .nf-j{ flex:1; min-height:0; display:flex; flex-direction:column; gap:2mm; border:1px solid #c9ccd6; border-radius:2mm; padding:3mm; }
.nf-just .nf-j b{ font-size:10.5pt; }
.nf-just .nf-j div{ flex:1; min-height:0; display:flex; align-items:center; justify-content:center; }
.nf-just .nf-j img{ max-width:100%; max-height:100%; object-fit:contain; }
.nf-just .nf-pied{ font-size:8pt; color:#6b7280; text-align:center; }`;
function injecterCss() { if (document.getElementById("nf-cg01-css")) return; const s = document.createElement("style"); s.id = "nf-cg01-css"; s.textContent = CSS; document.head.appendChild(s); }

export function pagesFormulaire({ profil, mois, trajets, tickets, signature = "" }) {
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
      <img class="cg-fond" src="img/cg01-note-frais.jpg" alt="">
      ${txt(96, 118, esc(nomPrenom(profil)), 182)}${txt(339, 118, esc(nomMois(mois)), 182)}
      ${CASES_ASSO[asso] ? croix(...CASES_ASSO[asso]) : ""}
      ${CASES_STATUT[statut] ? croix(23, CASES_STATUT[statut]) : ""}
      ${caseSite ? croix(...caseSite) : ""}
      ${pl.map(({ l, y: yy }) => cell(0, yy, frDate(l.date), true) + cell(1, yy, esc(l.lieuDepart)) + cell(2, yy, esc(l.villeDestination)) + cell(3, yy, esc(l.nature)) + cell(4, yy, esc(String(l.km)), true) + cell(5, yy, esc(l.fraisAnnexes))).join("")}
      ${pi === pages.length - 1 ? cell(4, 533, `<b>${tot.km} km</b>`, true) + cell(5, 533, `<b>${tot.frais ? euros(tot.frais) : ""}</b>`, true) : txt(305, 533, `<i>suite page ${pi + 2}</i>`, 108)}
      ${profil.virement ? croix(31, 590) : ""}
      ${sig ? `<img class="cg-sig" src="${sig}" alt="" style="${pos(345, 672)};width:${(185 / W * 100).toFixed(3)}%;height:${(58 / H * 100).toFixed(3)}%">` : ""}
    </div>`).join("");
}

// Justificatifs : 2 par page, avec type, date, montant et libellé lus sur le ticket.
export function pagesJustificatifs({ profil, mois, tickets }) {
  const l = (tickets || []).filter(k => imgSure(k.data) || (k.pages || []).some(imgSure));
  const morceaux = l.flatMap(k => [imgSure(k.data), ...(k.pages || []).map(imgSure)].filter(Boolean).map((src, i) => ({ k, src, i })));
  const pages = []; for (let i = 0; i < morceaux.length; i += 2) pages.push(morceaux.slice(i, i + 2));
  return pages.map((p, n) => `<div class="nf-just">
    <h2>Justificatifs — ${esc(nomPrenom(profil))} — ${esc(nomMois(mois))}</h2>
    ${p.map(({ k, src, i }) => `<div class="nf-j"><b>${esc(TYPES_TICKET[k.type] || "Frais")} · ${esc(frDate(k.date) || "date non lue")} · ${esc(euros(k.montant))}${i ? ` (page ${i + 1})` : ""}</b><small>${esc([k.commercant, k.libelle].filter(Boolean).join(" — "))}</small><div><img src="${src}" alt=""></div></div>`).join("")}
    <div class="nf-pied">Annexe à la note de frais CG01 — justificatifs ${n + 1}/${pages.length}</div>
  </div>`).join("");
}

// ---------- PDF ----------
function chargerScript(nom, src, integrity) {
  if (window[nom]) return Promise.resolve(window[nom]);
  if (window.chargerLib) return window.chargerLib(nom);
  return new Promise((ok, ko) => { const s = document.createElement("script"); s.src = src; if (integrity) { s.integrity = integrity; s.crossOrigin = "anonymous"; s.referrerPolicy = "no-referrer"; } s.onload = () => ok(window[nom]); s.onerror = () => ko(new Error("Chargement impossible (" + nom + ")")); document.head.appendChild(s); });
}
export const nomFichier = (profil, mois) => `Note de frais - ${nomPrenom(profil)} - ${nomMois(mois)}`.replace(/[^\p{L}\p{N} -]/gu, "").replace(/\s+/g, " ").trim() + ".pdf";

export async function genererPdf({ profil, mois, trajets, tickets, signature }) {
  injecterCss();
  const html2pdf = await chargerScript("html2pdf", "https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js", "sha512-GsLlZN/3F2ErC5ifS5QtgpiJtWd43JWSuIgh7mbzZ8zBps+dvLusV+eNQATqgA/HdeKFVgA5v3S/cIrLF7QnIg==");
  const html2canvas = window.html2canvas || await chargerScript("html2canvas", "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js");
  const racine = document.createElement("div");
  racine.style.cssText = "position:fixed;left:0;top:0;width:210mm;opacity:0.01;pointer-events:none;z-index:-1;background:#fff";
  racine.innerHTML = pagesFormulaire({ profil, mois, trajets, tickets, signature }) + pagesJustificatifs({ profil, mois, tickets });
  document.body.appendChild(racine);
  try {
    const images = [...racine.querySelectorAll("img")];
    await Promise.all(images.map(im => (im.complete && im.naturalWidth) ? null : new Promise(ok => { im.onload = im.onerror = ok; setTimeout(ok, 10000); })));
    if (!racine.querySelector("img.cg-fond")?.naturalWidth) throw new Error("formulaire officiel CG01 non chargé (connexion ?)");
    await new Promise(r => setTimeout(r, 150));
    const doc = await html2pdf().set({ jsPDF: { unit: "mm", format: "a4", orientation: "portrait" } }).from("<div></div>", "string").toPdf().get("pdf");
    const pages = [...racine.querySelectorAll(".cg01-page, .nf-just")];
    for (let k = 0; k < pages.length; k++) {
      const canvas = await html2canvas(pages[k], { scale: 2, useCORS: true, backgroundColor: "#ffffff", logging: false, onclone: (d) => d.querySelectorAll("div").forEach(n => { if (n.style.opacity === "0.01") n.style.opacity = "1"; }) });
      if (k) doc.addPage();
      doc.addImage(canvas.toDataURL("image/jpeg", 0.9), "JPEG", 0, 0, 210, 296);
    }
    return { blob: doc.output("blob"), nom: nomFichier(profil, mois), nbPages: pages.length };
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
