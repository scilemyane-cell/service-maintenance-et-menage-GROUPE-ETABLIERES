// stock-fiche-pro.js — Fiche produit « pro » pour le stock ménage.
// En plus du stock : documents (fiche technique + FDS), identité fournisseur,
// dosage/dilution, usage, et SÉCURITÉ (pictogrammes de danger CLP + EPI).
// La FDS est une obligation : les agents doivent pouvoir y accéder.
// Données rangées dans produit.fiche (voir lireFormFiche).
import { esc } from "./astreinte-logic.js";

// Pictogrammes de danger (règlement CLP). Diamant rouge + symbole.
export const PICTOS = [
  { code: "sgh02", nom: "Inflammable", emo: "🔥" },
  { code: "sgh05", nom: "Corrosif", emo: "🧪" },
  { code: "sgh06", nom: "Toxique", emo: "💀" },
  { code: "sgh07", nom: "Irritant / nocif", emo: "❕" },
  { code: "sgh08", nom: "Danger pour la santé", emo: "🫁" },
  { code: "sgh09", nom: "Danger pour l'environnement", emo: "🐟" },
  { code: "sgh04", nom: "Gaz sous pression", emo: "🫧" },
  { code: "sgh03", nom: "Comburant", emo: "⭕" },
];
export const EPI = [
  { code: "gants", nom: "Gants", emo: "🧤" },
  { code: "lunettes", nom: "Lunettes", emo: "🥽" },
  { code: "masque", nom: "Masque", emo: "😷" },
  { code: "blouse", nom: "Blouse / tablier", emo: "🦺" },
  { code: "aerer", nom: "Aérer", emo: "💨" },
];

export const aUneFiche = (f) => !!f && (f.marque || f.reference || f.type || f.dosage || f.usage || f.ph || (f.pictos || []).length || (f.epi || []).length || f.ftUrl || f.fdsUrl || f.precautions || f.ecolabel);

const pictoHTML = (p, taille = 40) => `<span class="fp-picto" title="${esc(p.nom)}" style="width:${taille}px;height:${taille}px"><svg viewBox="0 0 40 40" width="${taille}" height="${taille}"><rect x="8" y="8" width="24" height="24" transform="rotate(45 20 20)" fill="#fff" stroke="#d81e1e" stroke-width="3.5"/></svg><span class="fp-picto-emo" style="font-size:${Math.round(taille * 0.42)}px">${p.emo}</span></span>`;
const epiHTML = (e) => `<span class="fp-epi" title="${esc(e.nom)}">${e.emo}<small>${esc(e.nom)}</small></span>`;

// Pastilles compactes affichées sur la carte produit (dangers + EPI).
export function renderPastillesFiche(f) {
  if (!aUneFiche(f)) return "";
  const picts = (f.pictos || []).map(c => PICTOS.find(p => p.code === c)).filter(Boolean);
  const epis = (f.epi || []).map(c => EPI.find(p => p.code === c)).filter(Boolean);
  if (!picts.length && !epis.length && !f.ftUrl && !f.fdsUrl) return "";
  return `<div class="fp-pastilles">
    ${picts.map(p => pictoHTML(p, 26)).join("")}
    ${epis.map(e => `<span class="fp-epi-mini" title="${esc(e.nom)}">${e.emo}</span>`).join("")}
    ${f.fdsUrl ? `<span class="fp-doc-mini" title="Fiche de données de sécurité">📕 FDS</span>` : ""}
    ${f.ftUrl ? `<span class="fp-doc-mini" title="Fiche technique">📘 FT</span>` : ""}
  </div>`;
}

// Bloc de formulaire (replié) ajouté au formulaire produit.
export function renderBlocFormFiche(prefix, f = {}) {
  const coche = (arr, code) => (arr || []).includes(code) ? "checked" : "";
  return `<details class="fp-form" ${aUneFiche(f) ? "open" : ""}>
    <summary>📄 Fiche technique & sécurité <span class="hint">(fournisseur, dosage, FDS, EPI…)</span></summary>
    <div class="fp-form-in">
      <div class="form-grid">
        <label>Marque / fabricant<input id="${prefix}-fab" value="${esc(f.marque || "")}" placeholder="ex. Pollet"></label>
        <label>Référence fournisseur<input id="${prefix}-ref" value="${esc(f.reference || "")}" placeholder="ex. 2900544"></label>
        <label>Type / désignation<input id="${prefix}-type" value="${esc(f.type || "")}" placeholder="ex. Détergent multi-usages concentré"></label>
        <label>pH<input id="${prefix}-ph" value="${esc(f.ph || "")}" placeholder="ex. 6 ± 0,5"></label>
      </div>
      <label>Dosage / dilution<input id="${prefix}-dosage" value="${esc(f.dosage || "")}" placeholder="ex. Entretien : 0,6 % (3 doses/10 L) · Taches : 3 %" style="width:100%"></label>
      <label>Utilisation<textarea id="${prefix}-usage" rows="2" placeholder="ex. Sols et surfaces. Préparer la solution, nettoyer à la microfibre, laisser sécher." style="width:100%">${esc(f.usage || "")}</textarea></label>
      <div class="fp-sec">
        <div class="fp-sec-t">⚠️ Pictogrammes de danger</div>
        <div class="fp-choix">${PICTOS.map(p => `<label class="fp-pick"><input type="checkbox" data-picto="${p.code}" ${coche(f.pictos, p.code)}>${pictoHTML(p, 30)}<span>${esc(p.nom)}</span></label>`).join("")}
          <label class="fp-pick fp-aucun"><input type="checkbox" id="${prefix}-sanspicto" ${f.sansDanger ? "checked" : ""}>✅ <span>Sans pictogramme de danger</span></label></div>
      </div>
      <div class="fp-sec">
        <div class="fp-sec-t">🧤 EPI à porter</div>
        <div class="fp-choix">${EPI.map(e => `<label class="fp-pick"><input type="checkbox" data-epi="${e.code}" ${coche(f.epi, e.code)}><span class="fp-epi-ic">${e.emo}</span><span>${esc(e.nom)}</span></label>`).join("")}</div>
      </div>
      <label>Précautions / incompatibilités<textarea id="${prefix}-prec" rows="2" placeholder="ex. Ne jamais mélanger avec de l'eau de Javel ou un acide." style="width:100%">${esc(f.precautions || "")}</textarea></label>
      <div class="form-grid">
        <label>📘 Lien fiche technique (FT)<input id="${prefix}-ft" value="${esc(f.ftUrl || "")}" placeholder="https://…/fiche-technique.pdf"></label>
        <label>📕 Lien FDS (sécurité)<input id="${prefix}-fds" value="${esc(f.fdsUrl || "")}" placeholder="https://…/fds.pdf"></label>
      </div>
      <label class="fp-eco"><input type="checkbox" id="${prefix}-eco" ${f.ecolabel ? "checked" : ""}> 🌿 Écolabel / produit écologique</label>
    </div>
  </details>`;
}

// Lit le bloc formulaire → objet fiche.
export function lireFormFiche(prefix) {
  const v = (s) => document.getElementById(`${prefix}-${s}`);
  const ch = (sel) => [...document.querySelectorAll(`#${CSS.escape(prefix)}-scope [${sel}]:checked, [data-form-prefix="${prefix}"] [${sel}]:checked`)].map(x => x.getAttribute(sel.split("=")[0]));
  // Les cases sont dans le même formulaire : on les retrouve via leurs attributs data.
  const scope = v("fab")?.closest(".fp-form") || document;
  const cochees = (attr) => [...scope.querySelectorAll(`[data-${attr}]:checked`)].map(x => x.dataset[attr]);
  return {
    marque: v("fab")?.value.trim() || "", reference: v("ref")?.value.trim() || "", type: v("type")?.value.trim() || "",
    ph: v("ph")?.value.trim() || "", dosage: v("dosage")?.value.trim() || "", usage: v("usage")?.value.trim() || "",
    pictos: cochees("picto"), epi: cochees("epi"), sansDanger: !!v("sanspicto")?.checked,
    precautions: v("prec")?.value.trim() || "", ftUrl: v("ft")?.value.trim() || "", fdsUrl: v("fds")?.value.trim() || "",
    ecolabel: !!v("eco")?.checked,
  };
}

// Fiche produit complète (lecture) en fenêtre.
export function ouvrirFicheProduit(p) {
  const f = p.fiche || {};
  const picts = (f.pictos || []).map(c => PICTOS.find(x => x.code === c)).filter(Boolean);
  const epis = (f.epi || []).map(c => EPI.find(x => x.code === c)).filter(Boolean);
  const ligne = (lbl, val) => val ? `<div class="fp-l"><span>${lbl}</span><b>${esc(val)}</b></div>` : "";
  const fond = document.createElement("div"); fond.className = "na-fond";
  fond.innerHTML = `<div class="na-boite fp-detail" role="dialog">
    <div class="na-tete"><b>🧴 ${esc(p.nom)}</b><button class="nav-btn" data-x>✕</button></div>
    ${f.type ? `<p class="hint" style="margin:0 0 10px">${esc(f.type)}${f.marque ? ` · ${esc(f.marque)}` : ""}${f.ecolabel ? " · 🌿 Écolabel" : ""}</p>` : ""}
    ${(f.fdsUrl || f.ftUrl) ? `<div class="fp-docs">
      ${f.fdsUrl ? `<a class="fp-doc fds" href="${esc(f.fdsUrl)}" target="_blank" rel="noopener">📕 Fiche de données de sécurité (FDS)</a>` : ""}
      ${f.ftUrl ? `<a class="fp-doc ft" href="${esc(f.ftUrl)}" target="_blank" rel="noopener">📘 Fiche technique</a>` : ""}
    </div>` : ""}
    ${(picts.length || epis.length || f.sansDanger) ? `<div class="fp-securite">
      ${picts.length ? `<div class="fp-bloc"><div class="fp-bloc-t">Dangers</div><div class="fp-row">${picts.map(x => `<span class="fp-picto-lbl">${pictoHTML(x, 42)}<small>${esc(x.nom)}</small></span>`).join("")}</div></div>` : ""}
      ${f.sansDanger && !picts.length ? `<div class="fp-nodanger">✅ Sans pictogramme de danger</div>` : ""}
      ${epis.length ? `<div class="fp-bloc"><div class="fp-bloc-t">EPI à porter</div><div class="fp-row">${epis.map(epiHTML).join("")}</div></div>` : ""}
    </div>` : ""}
    <div class="fp-infos">
      ${ligne("Dosage / dilution", f.dosage)}
      ${ligne("Utilisation", f.usage)}
      ${ligne("pH", f.ph)}
      ${ligne("Précautions", f.precautions)}
      ${ligne("Référence", f.reference)}
      ${ligne("Stock actuel", `${p.stockActuel || 0} ${p.unite || ""}`)}
    </div>
    ${!aUneFiche(f) ? `<p class="hint">Aucune fiche renseignée. Modifie le produit pour ajouter la fiche technique, la FDS et les consignes de sécurité.</p>` : ""}
  </div>`;
  document.body.appendChild(fond);
  const fermer = () => { fond.remove(); document.removeEventListener("keydown", ech); };
  const ech = (e) => { if (e.key === "Escape") fermer(); };
  document.addEventListener("keydown", ech);
  fond.addEventListener("click", (e) => { if (e.target === fond || e.target.closest("[data-x]")) fermer(); });
}
