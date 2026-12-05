// compteurs-validation.js — Écran « 🔎 Relevés à valider » (Super Admin) : tous les relevés douteux
// de tous les sites, chacun avec un INDEX CORRECTEUR proposé (voir compteurs-coherence.js).
// Décisions : corriger (valeurs proposées, modifiables), accepter (le relevé est juste), refuser
// (ignoré dans les calculs, gardé barré dans l'historique).
import { esc } from "./astreinte-logic.js";
import { clesIndex, libelleIndex, uniteValeur } from "./compteurs-data.js";
import { analyserTout, totalReleve, multiElec } from "./compteurs-coherence.js";

const TYPES = {
  enedis: { ic: "🔀", lib: "Index Enedis au lieu des index fournisseur", txt: "Le total des index est bon, mais la répartition ne suit pas les autres relevés : les index du distributeur (Enedis) ont été relevés à la place de ceux du fournisseur. Correction : même total, réparti comme les relevés fournisseur d'avant et d'après." },
  incoherent: { ic: "↘️", lib: "Index qui recule ou dépasse la suite", txt: "Ce relevé ne colle pas avec les autres (index plus bas qu'avant ou plus haut que les relevés suivants) : faute de frappe probable. Correction : valeur attendue entre le relevé fiable d'avant et celui d'après." },
  pic: { ic: "📈", lib: "Valeur trop haute", txt: "Valeur bien plus haute que la tendance entre le relevé d'avant et celui d'après (le relevé de ce mois fait référence) : chiffre trop haut probable. Si c'est un vrai pic de consommation, accepte le relevé." },
  creux: { ic: "📉", lib: "Valeur trop basse", txt: "Valeur bien plus basse que la tendance entre le relevé d'avant et celui d'après (le relevé de ce mois fait référence) : index oublié ou chiffre manquant probable." },
  signale: { ic: "⚠️", lib: "Validé malgré l'avertissement", txt: "Le technicien a confirmé ce relevé malgré l'alerte. Le calcul ne trouve plus d'incohérence : confirme-le ou corrige-le." },
};
const ICONES = { elec: "⚡", eau: "💧", gaz: "🔥", chauffage: "♨️", geothermie: "🌍" };
const nomCourt = (n) => String(n || "").replace(/\s*\([^)]*@[^)]*\)\s*/g, " ").replace(/\S+@\S+/g, "").replace(/\s{2,}/g, " ").trim();
const dc = (r) => new Date(r.createdAt).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
const nf = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? "—" : Number(n).toLocaleString("fr-FR", { maximumFractionDigits: 2 }));

export function compterRelevesAValider(compteurs, releves) {
  return analyserTout(compteurs, releves).reduce((t, x) => t + x.douteux.length, 0);
}

export function renderValidation(container, opts) {
  const { compteurs, sites, releves, onRetour, onCorriger, onDecider, resolvePhotos, onOuvrirCompteur } = opts;
  const rerender = () => renderValidation(container, opts);
  const siteDe = new Map(sites.map(s => [s.id, s]));
  const liste = analyserTout(compteurs, releves).map(x => ({ ...x, site: nomCourt(siteDe.get(x.c.dossierId)?.nom || x.c.dossierNom) || "Site sans nom" }))
    .sort((a, b) => a.site.localeCompare(b.site, "fr", { numeric: true }) || String(a.c.nom || "").localeCompare(String(b.c.nom || ""), "fr", { numeric: true }));
  const total = liste.reduce((t, x) => t + x.douteux.length, 0);
  const parType = {}; liste.forEach(x => x.douteux.forEach(o => { parType[o.type] = (parType[o.type] || 0) + 1; }));

  const ligne = (x, o, i) => {
    const c = x.c, cles = clesIndex(c), u = uniteValeur(c), T = TYPES[o.type], r = o.r;
    const photos = r.photos || (r.photoItemId ? { valeur: { itemId: r.photoItemId } } : {});
    const totSaisi = multiElec(c) ? totalReleve(c, r) : null;
    const totProp = o.propose && multiElec(c) ? cles.reduce((t, k) => t + (parseFloat(o.propose[k]) || 0), 0) : null;
    return `<div class="rv-releve" data-rv="${esc(c.id)}|${esc(r.id)}">
      <div class="rv-releve-tete">
        <div><b>${new Date(r.createdAt).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}</b> · ${esc(r.releveParNom || "?")}${r.saisiHorsDate ? " · 🕓 antidaté" : ""}</div>
        <span class="rv-type rv-${o.type}" title="${esc(T.txt)}">${T.ic} ${T.lib}</span>
      </div>
      ${(o.frappes || []).length ? `<p class="rv-frappe-txt">✍️ Faute de frappe probable : ${o.frappes.map(f => `<b>${nf(f.de)}</b> → <b>${nf(f.vers)}</b>`).join(", ")} (un seul chiffre de travers, et la valeur tombe pile entre le relevé d'avant et celui d'après).</p>` : ""}
      <p class="rv-txt">${esc(T.txt)}${o.premier ? ` <b>Premier relevé du compteur : rien de fiable avant lui, la répartition est estimée d'après le relevé suivant — vérifie avec la photo, ou refuse-le s'il ne sert que de point de départ.</b>` : ""}</p>
      <div class="rv-corps">
        <table class="rv-tab"><thead><tr><th>Index</th><th class="rv-ctx">Avant${o.avant ? `<small>${dc(o.avant)}</small>` : ""}</th><th>Saisi</th><th>Index correcteur</th><th class="rv-ctx">Après${o.apres ? `<small>${dc(o.apres)}</small>` : ""}</th></tr></thead><tbody>
          ${cles.map(k => `<tr><td>${esc(cles.length > 1 ? (libelleIndex(c, k).split(" — ")[0] || k) : "Index")}</td><td class="rv-ctx">${o.avant ? esc(o.avant.valeurs?.[k] || "—") : "—"}</td><td class="${o.propose && String(o.propose[k] ?? "") !== String(r.valeurs?.[k] ?? "") ? "rv-saisi" : ""}">${r.illisibles?.[k] ? "🌫️ illisible" : esc(r.valeurs?.[k] || "—")}</td>
            <td><input type="text" inputmode="numeric" data-rv-k="${esc(k)}" value="${esc(o.propose ? o.propose[k] ?? "" : (r.valeurs?.[k] ?? ""))}">${(o.frappes || []).some(f => f.k === k) ? `<small class="rv-frappe">✍️ un chiffre de travers</small>` : ""}</td><td class="rv-ctx">${o.apres ? esc(o.apres.valeurs?.[k] || "—") : "—"}</td></tr>`).join("")}
          ${totSaisi !== null ? `<tr class="rv-tot"><td>Total</td><td class="rv-ctx">${o.avant ? nf(totalReleve(c, o.avant)) : "—"}</td><td>${nf(totSaisi)}</td><td>${nf(totProp ?? totSaisi)}${Math.round(totProp ?? totSaisi) === Math.round(totSaisi) ? ` <small>(identique)</small>` : ""}</td><td class="rv-ctx">${o.apres ? nf(totalReleve(c, o.apres)) : "—"}</td></tr>` : ""}
        </tbody></table>
        ${Object.values(photos).some(p => p?.itemId) ? `<div class="rv-photos">${Object.entries(photos).map(([k, p]) => p?.itemId ? `<figure class="rv-photo"><img data-resolve-photo="${esc(p.itemId)}" alt="" onload="this.parentNode.classList.add('ok')" onerror="this.parentNode.classList.add('ko')" onclick="this.src && window.open(this.src,'_blank')"><figcaption>${esc(clesIndex(c).length > 1 && k !== "valeur" ? libelleIndex(c, k).split(" ")[0] : "Photo")}</figcaption></figure>` : "").join("")}</div>` : ""}
      </div>
      <div class="rv-actions">
        <button class="add-btn" data-rv-act="corriger">✓ Corriger avec ces valeurs</button>
        <button class="nav-btn" data-rv-act="accepte" title="Le relevé est juste (vrai pic, compteur remplacé…) : il est compté tel quel">✅ Le relevé est juste</button>
        <button class="del-btn" data-rv-act="refuse" title="Erreur : le relevé n'est plus compté nulle part (gardé barré dans l'historique)">🚫 Refuser</button>
      </div>
    </div>`;
  };

  container.innerHTML = `<div class="stack rv">
    <button class="nav-btn" data-rv-retour style="align-self:flex-start">← Retour aux compteurs</button>
    <section class="card rv-intro">
      <h2>🔎 Relevés à valider</h2>
      <p>${total ? `<b>${total}</b> relevé${total > 1 ? "s" : ""} douteux sur <b>${liste.length}</b> compteur${liste.length > 1 ? "s" : ""}.` : "Aucun relevé douteux : tout est cohérent. 👍"}
      Les relevés de ce mois font référence : pour chaque relevé plus ancien qui ne colle pas, l'<b>index correcteur</b> est calculé à partir des relevés fiables d'avant et d'après. Tu peux le modifier avant de corriger.
      L'ancienne valeur reste notée dans l'historique (mention « ✏️ corrigé »).</p>
      ${total ? `<div class="rv-compte">${Object.entries(parType).map(([t, n]) => `<span class="rv-type rv-${t}">${TYPES[t].ic} ${n} · ${TYPES[t].lib}</span>`).join("")}</div>` : ""}
    </section>
    ${liste.map(x => {
      const corrigeables = x.douteux.filter(o => o.propose);
      return `<section class="card rv-cpt">
        <div class="rv-cpt-tete"><div><h3>${ICONES[x.c.type] || "📟"} ${esc(x.c.nom || "Compteur")}</h3><p>${esc(x.site)}${x.c.logement ? ` · Logt ${esc(x.c.logement)}` : ""} · ${x.douteux.length} relevé${x.douteux.length > 1 ? "s" : ""} à vérifier</p></div>
          <div class="rv-cpt-btns">${onOuvrirCompteur ? `<button class="nav-btn" data-rv-histo="${esc(x.c.id)}">📜 Historique</button>` : ""}${corrigeables.length > 1 ? `<button class="add-btn" data-rv-tout="${esc(x.c.id)}">✓ Appliquer les ${corrigeables.length} corrections proposées</button>` : ""}</div></div>
        ${x.douteux.map((o, i) => ligne(x, o, i)).join("")}
      </section>`;
    }).join("")}
  </div>`;

  const trouver = (cid, rid) => { const x = liste.find(y => y.c.id === cid); return x ? { x, o: x.douteux.find(o => o.r.id === rid) } : {}; };
  const valeursDe = (bloc, c) => { const v = {}; let ok = true;
    clesIndex(c).forEach(k => { const inp = bloc.querySelector(`[data-rv-k="${CSS.escape(k)}"]`); const s = String(inp?.value ?? "").trim().replace(",", "."); if (s !== "" && !Number.isFinite(parseFloat(s))) ok = false; v[k] = s; });
    return ok ? v : null; };
  container.querySelector("[data-rv-retour]")?.addEventListener("click", () => onRetour?.());
  container.querySelectorAll("[data-rv-histo]").forEach(b => b.addEventListener("click", () => onOuvrirCompteur?.(b.dataset.rvHisto)));
  container.querySelectorAll("[data-rv-act]").forEach(b => b.addEventListener("click", async () => {
    const bloc = b.closest("[data-rv]"); const [cid, rid] = bloc.dataset.rv.split("|"); const { x, o } = trouver(cid, rid); if (!o) return;
    bloc.querySelectorAll("button").forEach(z => { z.disabled = true; });
    try {
      if (b.dataset.rvAct === "corriger") {
        const v = valeursDe(bloc, x.c); if (!v) { window.toast?.("Valeur invalide"); bloc.querySelectorAll("button").forEach(z => { z.disabled = false; }); return; }
        await onCorriger(x.c, o.r, v);
        Object.assign(o.r, { valeurs: v, decision: { statut: "corrige", le: Date.now() }, corrige: { le: Date.now() } });
      } else {
        await onDecider(x.c, o.r, b.dataset.rvAct);
        o.r.decision = { statut: b.dataset.rvAct, le: Date.now() };
      }
      window.toast?.(b.dataset.rvAct === "refuse" ? "🚫 Relevé refusé" : "✓ Relevé validé");
      rerender();
    } catch (e) { window.toast?.("❌ " + (e?.message || e)); bloc.querySelectorAll("button").forEach(z => { z.disabled = false; }); }
  }));
  container.querySelectorAll("[data-rv-tout]").forEach(b => b.addEventListener("click", async () => {
    const x = liste.find(y => y.c.id === b.dataset.rvTout); if (!x) return;
    const aFaire = x.douteux.filter(o => o.propose);
    if (!(await (window.confirmDialog ? window.confirmDialog(`Appliquer l'index correcteur proposé sur ${aFaire.length} relevés de « ${x.c.nom || "ce compteur"} » ?\n\nLes anciennes valeurs restent notées dans l'historique.`, { titre: "Corriger les relevés", texteValider: "✓ Corriger", texteAnnuler: "Annuler" }) : Promise.resolve(true)))) return;
    b.disabled = true; b.textContent = "⏳ Correction…";
    try {
      for (const o of aFaire) {
        const bloc = container.querySelector(`[data-rv="${CSS.escape(x.c.id + "|" + o.r.id)}"]`);
        const v = (bloc && valeursDe(bloc, x.c)) || o.propose;
        await onCorriger(x.c, o.r, v);
        Object.assign(o.r, { valeurs: v, decision: { statut: "corrige", le: Date.now() }, corrige: { le: Date.now() } });
      }
      window.toast?.(`✓ ${aFaire.length} relevés corrigés`); rerender();
    } catch (e) { window.toast?.("❌ " + (e?.message || e)); rerender(); }
  }));
  // Photos : lien SharePoint récupéré à la demande ; si ça échoue, la vignette l'indique au lieu de rester grise.
  Promise.resolve(resolvePhotos?.(container)).catch(() => {}).finally(() => {
    container.querySelectorAll(".rv-photo:not(.ok)").forEach(f => { if (!f.querySelector("img")?.getAttribute("src")) f.classList.add("ko"); });
  });
}
