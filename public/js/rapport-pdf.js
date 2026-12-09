// rapport-pdf.js — Outils partagés des rapports (Rapport d'activité des demandes,
// Rapport énergie des compteurs) : export PDF direct (html2canvas + jsPDF, sans
// boîte d'impression) et infobulles [data-tip].
function versRgba(couleur) {
  const c = document.createElement("canvas"); c.width = c.height = 1;
  const g = c.getContext("2d", { willReadFrequently: true }); g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = couleur; g.fillRect(0, 0, 1, 1);
  const [r, v, b, a] = g.getImageData(0, 0, 1, 1).data; return `rgba(${r}, ${v}, ${b}, ${Math.round((a / 255) * 1000) / 1000})`;
}
const RE_COUL_MODERNE = /(oklab|oklch|lab|lch|color)\([^()]*\)/g;
function couleursCompatiblesPdf(racine) {
  const props = ["color", "background-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "outline-color", "text-decoration-color", "fill", "stroke", "stop-color", "background-image", "box-shadow", "caret-color", "column-rule-color"];
  [racine, ...racine.querySelectorAll("*")].forEach(el => {
    const cs = getComputedStyle(el);
    // SVG : les couleurs écrites en var(--…) dans les attributs ne sont pas résolues quand html2canvas
    // redessine le SVG en image (barres noires, anneaux absents) → on fige la couleur calculée.
    // SVG à taille relative (width="100%") : html2canvas le redessine tronqué → taille réelle en pixels.
    if (el.tagName === "svg") { const r = el.getBoundingClientRect(); if (r.width && r.height) { el.setAttribute("width", Math.round(r.width)); el.setAttribute("height", Math.round(r.height)); el.style.width = `${Math.round(r.width)}px`; el.style.height = `${Math.round(r.height)}px`; } }
    if (el instanceof SVGElement && el.tagName !== "svg") {
      ["fill", "stroke"].forEach(pr => {
        const brut = el.getAttribute(pr) || "", v = cs.getPropertyValue(pr);
        if (!v || /^url\(/.test(v)) return;
        if (brut.includes("var(") || brut.includes("color-mix") || /(oklab|oklch|lab\(|lch\(|color\()/.test(v)) el.setAttribute(pr, v === "none" ? "none" : versRgba(v));
      });
    }
    props.forEach(pr => { const v = cs.getPropertyValue(pr); if (v && /(oklab|oklch|lab\(|lch\(|color\(|color-mix)/.test(v)) el.style.setProperty(pr, v.replace(RE_COUL_MODERNE, (m) => versRgba(m)), "important"); });
  });
}
// Copie du rapport mise en page à largeur fixe (A4), sans les boutons ni les filtres, puis html2pdf.
// Le rapport est capturé EN UNE FOIS (même mise en page qu'à l'écran), puis l'image est découpée
// entre les blocs : un bloc n'est jamais coupé, sauf s'il est plus haut qu'une page (coupé alors
// entre deux de ses sous-parties, jamais au milieu d'un tableau ou d'un graphique).
export async function telechargerPdfRapport(container, bouton, libPeriode, { titre = "Rapport d'activité maintenance", fichier = "Rapport activite maintenance" } = {}) {
  const src = container.querySelector("#dst-rapport"); if (!src) return;
  const txt = bouton.textContent; bouton.disabled = true; bouton.textContent = "⏳ Création du PDF…";
  const LARGEUR = 1000;
  const hote = document.createElement("div"); hote.id = "dst-pdf-hote";
  // Rendu hors écran mais « peint » par le navigateur ; l'opacité est remise à 1 dans la copie de html2canvas.
  hote.style.cssText = `position:fixed;left:0;top:0;width:${LARGEUR}px;opacity:0.01;pointer-events:none;z-index:-1;background:#fff`;
  const copie = src.cloneNode(true);
  copie.removeAttribute("id"); copie.classList.add("dst-pdf");
  // Tout ce qui sert à manipuler l'écran (boutons, filtres, réglages repliés, champs) n'a rien à faire dans un PDF.
  copie.querySelectorAll(".demandes-vue-toggle,.dst-filtres,.dst-alertes,[data-dst-nav],.dst-mois-nav,.dst-boutons,.dst-imprimer,.eff-eur,.eff-choix,details:not([open]),input,select,textarea,button:not(.dst-sites-l):not(.dst-ms-l)").forEach(n => n.remove());
  copie.querySelectorAll(".dst-print-only").forEach(n => { n.style.display = "block"; });
  copie.querySelectorAll(".dst-hero h2 em").forEach(n => n.setAttribute("style", "background:none;-webkit-text-fill-color:#f7a55c;color:#f7a55c"));
  copie.querySelectorAll(".dst-carte,.dst-hero").forEach(n => { n.style.boxShadow = "none"; });
  // Les petites notes de fin vont en pied de dernière page (sinon une page presque vide).
  const notes = [...copie.children].filter(el => el.matches("p.dst-note")).map(el => { const t = el.textContent.trim(); el.remove(); return t; });
  hote.appendChild(copie); document.body.appendChild(hote);
  try {
    const html2pdf = await window.chargerLib?.("html2pdf"); if (!html2pdf) throw new Error("Librairie PDF non chargée");
    await new Promise(r => setTimeout(r, 150));
    couleursCompatiblesPdf(copie);
    // Capture DIRECTE du rapport (html2canvas, sans le cadre intermédiaire de html2pdf qui décalait ou
    // coupait l'image selon l'écran), en mise en page « bureau » fixe quel que soit l'appareil.
    // Les positions des blocs sont mesurées dans la copie capturée elle-même.
    const html2canvas = await window.chargerLib?.("html2canvas"); if (!html2canvas) throw new Error("Librairie de capture non chargée");
    const FENETRE = 1280, Hh = copie.scrollHeight;
    let mes = null;
    const echelle = Math.max(1, Math.min(2, Math.sqrt(16e6 / (LARGEUR * Math.max(Hh, 3000))), 32000 / Math.max(Hh, 3000)));
    const canvas = await html2canvas(copie, { scale: echelle, useCORS: true, backgroundColor: "#ffffff", windowWidth: FENETRE, windowHeight: Math.max(900, Hh + 50), scrollX: 0, scrollY: 0, x: 0, y: 0, logging: false,
      onclone: (doc) => {
        const h = doc.getElementById("dst-pdf-hote"); if (!h) return;
        h.style.opacity = "1"; h.style.position = "absolute"; h.style.left = "0"; h.style.top = "0";
        doc.documentElement.style.overflow = "visible"; doc.body.style.overflow = "visible";
        const rap = h.firstElementChild, rr = rap.getBoundingClientRect();
        mes = { w: rr.width, h: rr.height, blocs: [...rap.children].filter(el => el.offsetHeight > 0).map(el => {
          const r = el.getBoundingClientRect();
          const sous = [...el.querySelectorAll(".eff > *, .dst-carte > *")].filter(x => x.offsetHeight > 0).map(x => Math.round(x.getBoundingClientRect().top - rr.top - 6)).filter(v => v > r.top - rr.top + 40 && v < r.bottom - rr.top - 40);
          return { y0: Math.max(0, Math.round(r.top - rr.top - 2)), y1: Math.round(r.bottom - rr.top + 2), sous };
        }) };
      } });
    if (!mes) throw new Error("mise en page introuvable");
    await paginerEtEnregistrer(canvas, mes, html2pdf, { titre, fichier, libPeriode, notes });
  } catch (err) { console.error(err); window.toast?.("❌ PDF impossible : " + (err?.message || err)); }
  finally { hote.remove(); bouton.disabled = false; bouton.textContent = txt; }
}


// Découpe une capture (canvas) en pages A4 entre les blocs mesurés (mes : { h, blocs: [{ y0, y1, sous }] }),
// ajoute le pied de page et enregistre le PDF.
async function paginerEtEnregistrer(canvas, mes, html2pdf, { titre, fichier, libPeriode, notes = [] }) {
  const k = canvas.height / mes.h; // pixels d'image par px de mise en page
  // Garde-fou : on retire les marges blanches éventuelles à gauche et à droite.
  let x0 = 0, x1 = canvas.width - 1;
  { const g = canvas.getContext("2d", { willReadFrequently: true }), W = canvas.width, Hc = Math.min(canvas.height, Math.round(1500 * k)), dd = g.getImageData(0, 0, W, Hc).data;
    const blanc = (x) => { for (let yy = 0; yy < Hc; yy += 4) { const i = (yy * W + x) * 4; if (dd[i] < 245 || dd[i + 1] < 245 || dd[i + 2] < 245) return false; } return true; };
    while (x0 < W - 1 && blanc(x0)) x0++; while (x1 > x0 && blanc(x1)) x1--; if (x1 - x0 < W * 0.5) { x0 = 0; x1 = W - 1; } }
  const LARG = (x1 - x0 + 1) / k;
  const pdf = await html2pdf().set({ jsPDF: { unit: "mm", format: "a4", orientation: "portrait" } }).from("<div></div>", "string").toPdf().get("pdf");
  const PW = 210, PH = 297, M = 9, LU = PW - 2 * M, HU = PH - 2 * M - 8, ECART = 4, mmPx = LU / LARG;
  const morceau = (y0, y1) => { const c = document.createElement("canvas"); c.width = x1 - x0 + 1; c.height = Math.max(1, Math.round((y1 - y0) * k));
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(canvas, x0, Math.round(y0 * k), c.width, c.height, 0, 0, c.width, c.height); return c; };
  let y = M;
  const poser = (y0, y1) => {
    const h = (y1 - y0) * mmPx;
    if (y + h > M + HU && y > M) { pdf.addPage(); y = M; }
    pdf.addImage(morceau(y0, y1).toDataURL("image/jpeg", 0.92), "JPEG", M, y, LU, h);
    y += h + ECART;
  };
  for (const b of mes.blocs) {
    if ((b.y1 - b.y0) * mmPx <= HU) { poser(b.y0, b.y1); continue; }
    // Bloc plus haut qu'une page : coupé entre deux sous-parties (jamais au milieu d'un tableau ou d'un graphique).
    let d = b.y0;
    while ((b.y1 - d) * mmPx > M + HU - y) {
      const place = (M + HU - y) / mmPx, coupe = b.sous.filter(c => c > d + 40 && c - d <= place).pop();
      if (coupe == null) { if (y > M) { pdf.addPage(); y = M; continue; } const c2 = d + Math.floor(HU / mmPx); poser(d, c2); d = c2; continue; }
      poser(d, coupe); pdf.addPage(); y = M; d = coupe;
    }
    poser(d, b.y1);
  }
  const n = pdf.internal.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    pdf.setPage(i); pdf.setFontSize(8); pdf.setTextColor(120);
    if (i === n && notes.length) { pdf.setFontSize(7.5); pdf.text(notes.join("  ·  "), PW / 2, PH - 9, { align: "center", maxWidth: LU }); pdf.setFontSize(8); }
    pdf.text(`${titre} — Groupe Établières · page ${i} / ${n}`, PW / 2, PH - 4.5, { align: "center" });
  }
  const nom = `${fichier} - ${libPeriode.replace(/[^\p{L}\p{N} -]/gu, "").trim()} - ${new Date().toLocaleDateString("fr-FR").replace(/\//g, "-")}.pdf`;
  pdf.save(nom);
}

// Infobulle unique qui suit le doigt / la souris sur tout élément [data-tip]
export function attacherInfobulles(container) {
  let tip = document.getElementById("dst-tip");
  if (!tip) { tip = document.createElement("div"); tip.id = "dst-tip"; tip.className = "dst-tip"; document.body.appendChild(tip); }
  const montrer = (e) => {
    const cible = e.target.closest?.("[data-tip]"); if (!cible || !container.contains(cible)) { tip.style.opacity = 0; return; }
    tip.innerHTML = cible.dataset.tip;
    const p = e.touches ? e.touches[0] : e;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = p.clientX + 14, y = p.clientY - h - 12;
    if (x + w > window.innerWidth - 8) x = p.clientX - w - 14;
    if (x < 8) x = 8; if (y < 8) y = p.clientY + 18;
    tip.style.transform = `translate(${x}px,${y}px)`; tip.style.opacity = 1;
  };
  container.addEventListener("mousemove", montrer);
  container.addEventListener("touchstart", montrer, { passive: true });
  container.addEventListener("mouseleave", () => { tip.style.opacity = 0; });
}

// PDF direct d'un rapport fourni en page HTML complète (ex. Rapport d'astreinte) : la page est
// rendue dans un cadre caché (ses styles ne touchent pas l'appli), capturée en une fois puis
// découpée entre ses blocs (sections, et à l'intérieur entre leurs éléments).
export async function telechargerPdfHtml(html, bouton, libPeriode, { titre = "Rapport", fichier = "Rapport", racine = ".page" } = {}) {
  const txt = bouton?.textContent; if (bouton) { bouton.disabled = true; bouton.textContent = "⏳ Création du PDF…"; }
  const LARGEUR = 1000;
  const cadre = document.createElement("iframe");
  cadre.style.cssText = `position:fixed;left:0;top:0;width:${LARGEUR}px;height:1200px;opacity:0.01;pointer-events:none;z-index:-1;border:0;background:#fff`;
  document.body.appendChild(cadre);
  try {
    const d = cadre.contentDocument; d.open(); d.write(html); d.close();
    d.querySelectorAll(".barre").forEach(n => n.remove());
    const st = d.createElement("style");
    st.textContent = "body{background:#fff!important;margin:0}" + racine + "{box-shadow:none!important;margin:0 auto!important;max-width:none!important}";
    d.head.appendChild(st);
    await Promise.all([...d.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; setTimeout(r, 3000); })));
    await new Promise(r => setTimeout(r, 200));
    const rap = d.querySelector(racine); if (!rap) throw new Error("rapport introuvable");
    cadre.style.height = (rap.scrollHeight + 50) + "px";
    await new Promise(r => setTimeout(r, 100));
    couleursCompatiblesPdf(rap);
    const html2pdf = await window.chargerLib?.("html2pdf"); if (!html2pdf) throw new Error("Librairie PDF non chargée");
    const html2canvas = await window.chargerLib?.("html2canvas"); if (!html2canvas) throw new Error("Librairie de capture non chargée");
    const rr = rap.getBoundingClientRect();
    const mes = { w: rr.width, h: rr.height, blocs: [...rap.children].filter(el => el.offsetHeight > 0).map(el => {
      const r = el.getBoundingClientRect();
      const sous = [...el.children].filter(x => x.offsetHeight > 0).map(x => Math.round(x.getBoundingClientRect().top - rr.top - 6)).filter(v => v > r.top - rr.top + 40 && v < r.bottom - rr.top - 40);
      return { y0: Math.max(0, Math.round(r.top - rr.top - 2)), y1: Math.round(r.bottom - rr.top + 2), sous };
    }) };
    const Hh = rap.scrollHeight;
    const echelle = Math.max(1, Math.min(2, Math.sqrt(16e6 / (LARGEUR * Math.max(Hh, 3000))), 32000 / Math.max(Hh, 3000)));
    const canvas = await html2canvas(rap, { scale: echelle, useCORS: true, backgroundColor: "#ffffff", windowWidth: LARGEUR, windowHeight: Math.max(900, Hh + 50), scrollX: 0, scrollY: 0, logging: false });
    await paginerEtEnregistrer(canvas, mes, html2pdf, { titre, fichier, libPeriode });
  } catch (err) { console.error(err); window.toast?.("❌ PDF impossible : " + (err?.message || err)); }
  finally { cadre.remove(); if (bouton) { bouton.disabled = false; bouton.textContent = txt; } }
}
