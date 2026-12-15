// compteurs-liens.js — Écran « 🔗 Liens d'accès » de la tuile Relevé compteur.
// Deux sortes de liens, sans compte ni mot de passe (connexion anonyme, comme
// les autres liens prestataires), stockés dans « invitations » :
//  • type « compteurs »         : un responsable de site saisit lui-même les
//    relevés de SES sites (il donne son prénom et son nom à la 1re ouverture,
//    ils figurent sur chaque relevé) ;
//  • type « compteurs-lecture » : consultation seule de tous les relevés
//    (contrôle de gestion) — tableau de bord, rapport énergie, historique, export.
// Géré depuis l'onglet ⚙️ Paramètres de la tuile. Le lien ouvre /m/CODE (guest.html), qui renvoie vers releves-guest.html.
import { esc } from "./astreinte-logic.js";
import { watchInvitations, createInvitation, setInvitationActive, deleteInvitation, updateInvitation } from "./invitations-data.js";
import { renderQrWithLogo } from "./qr-logo.js";

export const TYPES_LIENS_COMPTEURS = ["compteurs", "compteurs-lecture"];
export const estLienCompteurs = (i) => TYPES_LIENS_COMPTEURS.includes(i?.type);
const lienDe = (i) => `${location.origin}/m/${i.id}`;
const st = { renommer: null, liens: [], unsub: null, form: false, typeForm: "compteurs", sitesForm: new Set(), ouvertQr: null, erreur: "" };

// Section « 🔑 Liens d'accès » du panneau ⚙️ Paramètres de la tuile (parametres-tuiles.js).
export async function mountLiensCompteurs(container, user) {
  const { listerSitesAvecCompteurs } = await import("./compteurs-data.js");
  renderLiensCompteurs(container, { sites: await listerSitesAvecCompteurs(), user });
}

export function renderLiensCompteurs(container, { sites, user, onRetour }) {
  st.unsub?.(); st.form = false; st.erreur = "";
  st.unsub = watchInvitations((l) => { st.liens = (l || []).filter(estLienCompteurs); if (document.contains(container)) { if (!st.renommer) dessiner(); } else { st.unsub?.(); st.unsub = null; } });
  const nomSite = (id) => sites.find(s => s.id === id)?.nom || "Site supprimé";

  function dessiner() {
    const saisie = st.liens.filter(i => i.type === "compteurs"), lecture = st.liens.filter(i => i.type === "compteurs-lecture");
    const carte = (i) => `
      <div class="form-card" style="margin:0 0 10px">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          ${st.renommer === i.id
            ? `<input data-cl-nom="${esc(i.id)}" value="${esc(i.label || "")}" maxlength="80" style="flex:1;min-width:160px"><button class="add-btn" data-cl-nom-ok="${esc(i.id)}">✓</button><button class="nav-btn" data-cl-nom-annuler>✕</button>`
            : `<b style="flex:1">${esc(i.label || "Sans nom")}</b><button class="nav-btn" data-cl-renommer="${esc(i.id)}" title="Modifier le nom du lien" style="padding:4px 10px">✏️ Renommer</button>`}
          <span style="font-weight:700;color:${i.active === false ? "var(--text-dim)" : "var(--gold)"}">${i.active === false ? "⛔ Coupé" : "✅ Actif"}</span>
        </div>
        <p class="hint" style="margin:4px 0">${i.type === "compteurs"
          ? `Saisie des relevés · ${(i.sites || []).map(s => esc(nomSite(s.id) || s.name)).join(" · ") || "aucun site"}`
          : "Consultation seule · tous les sites"} · créé le ${i.createdAt ? new Date(i.createdAt).toLocaleDateString("fr-FR") : "?"}</p>
        <div style="display:flex;gap:6px;align-items:center;margin:6px 0">
          <input readonly value="${esc(lienDe(i))}" style="flex:1;min-width:0;font-size:12px" onclick="this.select()">
          <button class="nav-btn" data-cl-copier="${esc(i.id)}">📋 Copier</button>
          <button class="nav-btn" data-cl-qr="${esc(i.id)}">▦ QR</button>
        </div>
        ${st.ouvertQr === i.id ? `<div data-cl-qr-zone="${esc(i.id)}" style="display:flex;justify-content:center;padding:8px;background:#fff;border-radius:8px"></div>` : ""}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
          <a class="nav-btn" href="${esc(lienDe(i))}?apercu=1" target="_blank" rel="noopener">👁️ Aperçu</a>
          ${i.type === "compteurs" ? `<button class="nav-btn" data-cl-sites="${esc(i.id)}">🏢 Modifier les sites</button>` : ""}
          <button class="nav-btn" data-cl-actif="${esc(i.id)}">${i.active === false ? "▶️ Réactiver" : "⛔ Couper l'accès"}</button>
          <button class="del-btn" data-cl-suppr="${esc(i.id)}">🗑️ Supprimer</button>
        </div>
      </div>`;
    container.innerHTML = `
      <div class="stack" style="max-width:760px">
        ${onRetour ? `<button class="nav-btn" id="cl-retour" style="width:fit-content">← Retour</button>` : ""}
        <p class="hint" style="margin:0">Liens sans compte ni mot de passe. Un lien coupé ou supprimé ne fonctionne plus immédiatement.</p>
        ${st.erreur ? `<p style="color:var(--red)">❌ ${esc(st.erreur)}</p>` : ""}
        ${st.form ? formulaire() : `<button class="add-btn" id="cl-nouveau" style="width:fit-content">＋ Nouveau lien</button>`}
        <h4 style="margin:10px 0 0">📝 Responsables de site — saisie des relevés (${saisie.length})</h4>
        ${saisie.length ? saisie.map(carte).join("") : `<p class="hint">Aucun lien pour l'instant.</p>`}
        <h4 style="margin:10px 0 0">👁️ Consultation seule — contrôle de gestion (${lecture.length})</h4>
        ${lecture.length ? lecture.map(carte).join("") : `<p class="hint">Aucun lien pour l'instant.</p>`}
      </div>`;
    brancher();
  }

  function formulaire() {
    const sitesTries = [...sites].sort((a, b) => String(a.nom || "").localeCompare(String(b.nom || ""), "fr", { numeric: true }));
    return `
      <div class="form-card" style="margin:0">
        <h3 style="margin:0 0 8px">Nouveau lien</h3>
        <label style="display:block;margin-bottom:6px"><input type="radio" name="cl-type" value="compteurs" ${st.typeForm === "compteurs" ? "checked" : ""}> 📝 Responsable de site : saisit les relevés de ses sites</label>
        <label style="display:block;margin-bottom:10px"><input type="radio" name="cl-type" value="compteurs-lecture" ${st.typeForm === "compteurs-lecture" ? "checked" : ""}> 👁️ Consultation seule de tous les relevés (contrôle de gestion)</label>
        <label style="font-size:12px;font-weight:600">${st.typeForm === "compteurs" ? "Nom du lien (ex. « Responsable La Yole »)" : "Pour qui (ex. « Contrôle de gestion »)"}</label>
        <input id="cl-label" style="width:100%;margin-bottom:10px" maxlength="80">
        ${st.typeForm === "compteurs" ? `
          <label style="font-size:12px;font-weight:600">Sites accessibles</label>
          <div style="max-height:260px;overflow:auto;border:1px solid var(--border);border-radius:8px;padding:6px;margin-bottom:10px">
            ${sitesTries.map(s => `<label style="display:block;padding:3px 0"><input type="checkbox" data-cl-site="${esc(s.id)}" ${st.sitesForm.has(s.id) ? "checked" : ""}> ${esc(s.nom)}</label>`).join("") || `<p class="hint">Aucun site avec compteurs.</p>`}
          </div>
          <p class="hint" style="margin:0 0 10px">La personne donne son prénom et son nom à la première ouverture : ils sont enregistrés sur chacun de ses relevés.</p>` : `
          <p class="hint" style="margin:0 0 10px">Tableau de bord, rapport énergie, historique de chaque compteur et export Excel (CSV). Aucune saisie ni modification possible.</p>`}
        <div style="display:flex;gap:8px"><button class="add-btn" id="cl-creer">✓ Créer le lien</button><button class="nav-btn" id="cl-annuler">Annuler</button></div>
      </div>`;
  }

  async function action(fn) { st.erreur = ""; try { await fn(); } catch (e) { st.erreur = e.message || String(e); dessiner(); } }

  function brancher() {
    container.querySelector("#cl-retour")?.addEventListener("click", () => { st.unsub?.(); st.unsub = null; st.form = false; onRetour(); });
    container.querySelector("#cl-nouveau")?.addEventListener("click", () => { st.form = true; st.sitesForm = new Set(); dessiner(); });
    container.querySelector("#cl-annuler")?.addEventListener("click", () => { st.form = false; dessiner(); });
    container.querySelectorAll("input[name=cl-type]").forEach(r => r.onchange = () => { st.typeForm = r.value; dessiner(); });
    container.querySelectorAll("[data-cl-site]").forEach(c => c.onchange = () => { c.checked ? st.sitesForm.add(c.dataset.clSite) : st.sitesForm.delete(c.dataset.clSite); });
    container.querySelector("#cl-creer")?.addEventListener("click", () => action(async () => {
      const label = container.querySelector("#cl-label").value.trim();
      if (!label) throw new Error("Donne un nom au lien.");
      const sitesChoisis = st.typeForm === "compteurs" ? sites.filter(s => st.sitesForm.has(s.id)).map(s => ({ id: s.id, name: s.nom, association: s.association || "" })) : [];
      if (st.typeForm === "compteurs" && !sitesChoisis.length) throw new Error("Coche au moins un site.");
      await createInvitation({ type: st.typeForm, sites: sitesChoisis, debut: "", fin: "", weeks: [], label, createdBy: user?.uid || "" });
      st.form = false; dessiner();
    }));
    container.querySelectorAll("[data-cl-copier]").forEach(b => b.onclick = async () => {
      const i = st.liens.find(x => x.id === b.dataset.clCopier);
      try { await navigator.clipboard.writeText(lienDe(i)); window.toast?.("✓ Lien copié"); } catch { prompt("Lien :", lienDe(i)); }
    });
    container.querySelectorAll("[data-cl-qr]").forEach(b => b.onclick = () => { st.ouvertQr = st.ouvertQr === b.dataset.clQr ? null : b.dataset.clQr; dessiner(); });
    const zone = container.querySelector("[data-cl-qr-zone]");
    if (zone) { const i = st.liens.find(x => x.id === zone.dataset.clQrZone); if (i) renderQrWithLogo(zone, lienDe(i), 200).catch(e => { zone.textContent = "QR impossible : " + (e.message || e); }); }
    container.querySelectorAll("[data-cl-renommer]").forEach(b => b.onclick = () => { st.renommer = b.dataset.clRenommer; dessiner(); container.querySelector("[data-cl-nom]")?.focus(); });
    container.querySelector("[data-cl-nom-annuler]")?.addEventListener("click", () => { st.renommer = null; dessiner(); });
    const valider = () => action(async () => {
      const champ = container.querySelector("[data-cl-nom]"); if (!champ) return;
      const nom = champ.value.trim(); if (!nom) throw new Error("Le nom ne peut pas être vide.");
      await updateInvitation(champ.dataset.clNom, { label: nom });
      st.renommer = null; dessiner();
    });
    container.querySelector("[data-cl-nom-ok]")?.addEventListener("click", valider);
    container.querySelector("[data-cl-nom]")?.addEventListener("keydown", (e) => { if (e.key === "Enter") valider(); if (e.key === "Escape") { st.renommer = null; dessiner(); } });
    container.querySelectorAll("[data-cl-actif]").forEach(b => b.onclick = () => action(async () => {
      const i = st.liens.find(x => x.id === b.dataset.clActif); await setInvitationActive(i.id, i.active === false);
    }));
    container.querySelectorAll("[data-cl-suppr]").forEach(b => b.onclick = () => action(async () => {
      const i = st.liens.find(x => x.id === b.dataset.clSuppr);
      if (!confirm(`Supprimer définitivement le lien « ${i.label || ""} » ? Il ne fonctionnera plus (les relevés déjà saisis restent).`)) return;
      await deleteInvitation(i.id);
    }));
    container.querySelectorAll("[data-cl-sites]").forEach(b => b.onclick = () => {
      const i = st.liens.find(x => x.id === b.dataset.clSites);
      const zoneSites = document.createElement("div");
      zoneSites.className = "form-card"; zoneSites.style.margin = "6px 0 0";
      const choisis = new Set((i.sites || []).map(s => s.id));
      zoneSites.innerHTML = `<div style="max-height:240px;overflow:auto">${[...sites].sort((a, c) => String(a.nom).localeCompare(String(c.nom), "fr", { numeric: true })).map(s => `<label style="display:block;padding:3px 0"><input type="checkbox" value="${esc(s.id)}" ${choisis.has(s.id) ? "checked" : ""}> ${esc(s.nom)}</label>`).join("")}</div>
        <button class="add-btn" style="margin-top:8px">✓ Enregistrer les sites</button>`;
      b.closest(".form-card").appendChild(zoneSites); b.disabled = true;
      zoneSites.querySelector("button").onclick = () => action(async () => {
        const ids = [...zoneSites.querySelectorAll("input:checked")].map(c => c.value);
        if (!ids.length) throw new Error("Coche au moins un site.");
        const liste = sites.filter(s => ids.includes(s.id)).map(s => ({ id: s.id, name: s.nom, association: s.association || "" }));
        await updateInvitation(i.id, { sites: liste, siteId: liste[0].id, siteName: liste.map(s => s.name).join(", ") });
      });
    });
  }
  dessiner();
}
