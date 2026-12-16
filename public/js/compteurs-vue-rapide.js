// compteurs-vue-rapide.js — « ⚡ Vue rapide » des relevés de compteurs : tous les compteurs × les derniers
// mois sur un seul tableau (consommation ou index relevés), filtres en un clic, total et évolution vs N-1,
// export Excel de la vue. Utilisée dans la tuile Relevé compteur ET sur le lien de consultation seule.
import { esc } from "./astreinte-logic.js";
import { clesIndex, libelleIndex, uniteValeur, consommationMensuelle, moisDuReleve, moisReleveCourant } from "./compteurs-data.js";
import { rangAssociation } from "./associations-data.js";
import { categorieSite } from "./site-map.js";
import { nomPropre } from "./sites-visuel.js";

const ICONE = { eau: "💧", gaz: "🔥", chauffage: "🌡️", geothermie: "🌍", elec: "⚡" };
const LIBELLE = { eau: "Eau", gaz: "Gaz", chauffage: "Chauffage urbain", geothermie: "Géothermie", elec: "Électricité" };
const ORDRE_TYPES = ["eau", "gaz", "chauffage", "geothermie", "elec"];
const dateFr = (ms) => ms ? new Date(ms).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "jamais relevé";
const trierCompteurs = (l) => [...l].sort((a, b) => ORDRE_TYPES.indexOf(a.type) - ORDRE_TYPES.indexOf(b.type) || String(a.nom || "").localeCompare(String(b.nom || ""), "fr", { numeric: true }));

  // ---------- ⚡ Vue rapide : tous les compteurs × les derniers mois, sur un seul tableau ----------
  // Consommation de chaque mois (ou index relevé), comparaison avec la même période l'an dernier,
  // filtres en un clic, export de la vue telle qu'affichée. Nombres entiers uniquement.
function calcul(o) {
    const st = o, f = o.etat, N = f.nb;
    const fin = moisReleveCourant();
    const mois = Array.from({ length: N }, (_, i) => new Date(fin.getFullYear(), fin.getMonth() - (N - 1 - i), 1));
    const parCpt = new Map();
    st.releves.forEach(r => { (parCpt.get(r.compteurId) || parCpt.set(r.compteurId, []).get(r.compteurId)).push(r); });
    const siteDe = new Map(st.sites.map(x => [x.id, x]));
    const q = f.q.trim().toLowerCase();
    // Tri par structure, puis site, puis énergie et nom : chaque site n'apparaît qu'une fois.
    const cleTri = (c) => { const x = siteDe.get(c.dossierId) || {}; return [rangAssociation(x.association || ""), String(x.nom || "")]; };
    const compteurs = trierCompteurs(st.compteurs).sort((a, b) => { const [ra, na] = cleTri(a), [rb, nb] = cleTri(b); return ra - rb || na.localeCompare(nb, "fr", { numeric: true }) || String(a.dossierId).localeCompare(String(b.dossierId)); });
    const lignes = [];
    compteurs.filter(c => {
      const s = siteDe.get(c.dossierId); if (!s) return false;
      if (f.energie && c.type !== f.energie) return false;
      if (f.asso && (s.association || "Autres sites") !== f.asso) return false;
      if (q && !`${s.nom} ${c.nom} ${c.emplacement || ""}`.toLowerCase().includes(q)) return false;
      return true;
    }).forEach(c => {
      const rel = parCpt.get(c.id) || [], cles = clesIndex(c), multi = cles.length > 1, s = siteDe.get(c.dossierId);
      // Compteur à plusieurs index (ex. 120 / 121 / 122 / 123) : une ligne par index, nommée.
      const nomIdx = (k) => { const l = libelleIndex(c, k); const code = l ? l.split(" — ")[0] : ""; return k === "valeur" ? (code || "Index") : `${k}${code && code !== k ? ` · ${code}` : ""}`; };
      if (f.mode === "conso") {
        const series = cles.map(k => consommationMensuelle(rel, k, N * 2)); // N mois + les mêmes mois l'an dernier (si N = 12)
        const ligneConso = (idx, index) => {
          const somme = (i) => { let t = 0, ok = false; idx.forEach(n => { const v = series[n][i]?.valeur; if (v !== null && v !== undefined) { t += v; ok = true; } }); return ok ? Math.round(t) : null; };
          const cellules = mois.map((_, i) => ({ v: somme(N + i) }));
          const vals = cellules.map(x => x.v).filter(v => v !== null);
          let totalN1 = null;
          if (N === 12) { // même période l'an dernier, sur les mois disponibles des deux côtés
            let a = 0, b = 0, ok = false;
            mois.forEach((_, i) => { const n = somme(N + i), p = somme(i); if (n !== null && p !== null) { a += n; b += p; ok = true; } });
            totalN1 = ok && b > 0 ? { pct: Math.round((a - b) / b * 100) } : null;
          }
          return { c, s, index, cellules, total: vals.length ? vals.reduce((a, b) => a + b, 0) : null, totalN1 };
        };
        if (multi) { cles.forEach((k, n) => lignes.push(ligneConso([n], nomIdx(k)))); lignes.push({ ...ligneConso(cles.map((_, n) => n), `Total des ${cles.length} index`), totalIndex: true }); }
        else lignes.push(ligneConso([0], null));
      } else {
        const releveDuMois = mois.map(m => {
          const k = m.getFullYear() * 12 + m.getMonth();
          return rel.filter(x => x.createdAt && (() => { const d = moisDuReleve(x.createdAt); return d.getFullYear() * 12 + d.getMonth() === k; })()).sort((a, b) => b.createdAt - a.createdAt)[0] || null;
        });
        cles.forEach(k => lignes.push({ c, s, index: multi ? nomIdx(k) : null, cellules: releveDuMois.map(r => !r ? { v: null } : {
          texte: r.illisibles?.[k] ? "illisible" : (r.valeurs?.[k] != null && r.valeurs[k] !== "" ? Number(r.valeurs[k]).toLocaleString("fr-FR") : "—"),
          titre: `Relevé du ${dateFr(r.createdAt)} par ${String(r.releveParNom || "").replace(/\S+@\S+/g, "").trim()}`,
        }) }));
      }
    });
    return { mois, lignes };
  }

export function renderVueRapide(zone, o) {
    const st = o; o.etat = o.etat || { energie: "", mode: "conso", nb: 12, asso: "", q: "" };
    const f = o.etat, brut = calcul(o);
    // Mois de début sans aucun relevé (avant la mise en route des relevés) : colonnes masquées, tableau plus lisible.
    const vide = (x) => f.mode === "conso" ? x.v === null : !x.texte;
    // Compteurs sans aucune donnée sur la période (ex. sites pas encore relevés) : masqués par défaut.
    const idsAvecDonnees = new Set(brut.lignes.filter(l => !l.cellules.every(vide)).map(l => l.c.id));
    const nbSansReleve = new Set(brut.lignes.filter(l => !idsAvecDonnees.has(l.c.id)).map(l => l.c.id)).size;
    if (!f.vides) brut.lignes = brut.lignes.filter(l => idsAvecDonnees.has(l.c.id));
    let debut = 0;
    while (debut < brut.mois.length - 1 && brut.lignes.every(l => vide(l.cellules[debut]))) debut++;
    const mois = brut.mois.slice(debut), lignes = brut.lignes.map(l => ({ ...l, cellules: l.cellules.slice(debut) }));
    const nf = (n) => Number(n).toLocaleString("fr-FR");
    const types = ORDRE_TYPES.filter(t => st.compteurs.some(c => c.type === t));
    const assos = [...new Set(st.sites.map(s => s.association || "Autres sites"))].sort((a, b) => rangAssociation(a) - rangAssociation(b) || a.localeCompare(b, "fr"));
    const libMois = (m) => m.toLocaleDateString("fr-FR", { month: "short" }).replace(".", "") + (m.getMonth() === 0 || m === mois[0] ? ` ${String(m.getFullYear()).slice(2)}` : "");
    const unite = f.energie ? uniteValeur({ type: f.energie }) : "";
    // Totaux par mois : seulement quand une seule énergie est choisie (on n'additionne pas des m³ et des kWh).
    const totauxMois = f.mode === "conso" && f.energie ? mois.map((_, i) => { let t = 0, ok = false; lignes.forEach(l => { if (l.index && !l.totalIndex) return; const v = l.cellules[i].v; if (v !== null) { t += v; ok = true; } }); return ok ? t : null; }) : null;
    const puce = (attr, val, actif, lib) => `<button class="rg-chip ${actif ? "on" : ""}" ${attr}="${esc(val)}">${lib}</button>`;
    let siteCourant = null;
    const corps = lignes.map(l => {
      const max = Math.max(1, ...l.cellules.map(x => x.v || 0));
      const entete = l.s.id !== siteCourant ? (siteCourant = l.s.id, `<tr class="rg-vr-site"><td colspan="${mois.length + (f.mode === "conso" ? 3 : 1)}"><span style="--c:${categorieSite(l.s).couleur}"></span>${esc(nomPropre(l.s.nom))}<small>${esc(l.s.association || "")}</small></td></tr>`) : "";
      return entete + `<tr>
        <th class="rg-vr-nom ${l.index ? "rg-vr-idx" : ""} ${l.totalIndex ? "rg-vr-tot-idx" : ""}"><div class="rg-vr-n"><span>${ICONE[l.c.type] || ""}</span><div><b>${esc(l.c.nom || LIBELLE[l.c.type] || "Compteur")}</b>${l.index ? `<em class="rg-vr-code">${esc(l.index)}</em>` : ""}<small>${esc(LIBELLE[l.c.type] || "")} · ${uniteValeur(l.c)}</small>${l.c.emplacement && !l.index ? `<small class="rg-vr-empl" title="${esc(l.c.emplacement)}">📍 ${esc(l.c.emplacement)}</small>` : ""}</div></div></th>
        ${l.cellules.map(x => f.mode === "conso"
          ? `<td class="num rg-vr-cell" style="--i:${x.v === null ? 0 : (0.12 + 0.6 * x.v / max).toFixed(2)}">${x.v === null ? `<span class="rg-muet">·</span>` : nf(x.v)}</td>`
          : `<td class="num" title="${esc(x.titre || "Pas de relevé ce mois-ci")}">${x.texte ? esc(x.texte) : `<span class="rg-muet">·</span>`}</td>`).join("")}
        ${f.mode === "conso" ? `<td class="num rg-vr-total">${l.total === null ? "—" : `<b>${nf(l.total)}</b>`}</td>
        <td class="num">${l.totalN1 ? `<span class="rg-var ${l.totalN1.pct > 0 ? "hausse" : "baisse"}">${l.totalN1.pct > 0 ? "▲" : "▼"} ${Math.abs(l.totalN1.pct)} %</span>` : `<span class="rg-muet">—</span>`}</td>` : ""}
      </tr>`;
    }).join("");
    zone.innerHTML = `<div class="stack sdw rg-vr">
      ${o.onRetour ? `<button class="nav-btn" id="rg-vr-retour" style="width:fit-content">← Retour</button>` : ""}
      <div class="sdw-hero rg-hero">
        <div><h2>Vue <span>rapide</span></h2><p>Tous les compteurs, mois par mois, sur un seul tableau. ${f.mode === "conso" ? "Plus la case est foncée, plus la consommation du mois est forte pour ce compteur." : "Index relevé chaque mois (survole une case pour voir la date et l'auteur du relevé)."}</p></div>
        <div class="sdw-kpis"><div><b>${new Set(lignes.map(l => l.c.id)).size}</b><small>compteurs affichés</small></div><div class="sdw-actions"><button class="add-btn" id="rg-vr-csv">⤓ Export Excel de cette vue</button></div></div>
      </div>
      <div class="rg-filtres">
        <div class="rg-groupe">${puce("data-vr-mode", "conso", f.mode === "conso", "📈 Consommation")}${puce("data-vr-mode", "index", f.mode === "index", "🔢 Index relevés")}</div>
        <div class="rg-groupe">${puce("data-vr-nb", "6", f.nb === 6, "6 mois")}${puce("data-vr-nb", "12", f.nb === 12, "12 mois")}</div>
        <div class="rg-groupe">${puce("data-vr-en", "", !f.energie, "Toutes énergies")}${types.map(t => puce("data-vr-en", t, f.energie === t, `${ICONE[t]} ${LIBELLE[t]}`)).join("")}</div>
        ${nbSansReleve ? `<div class="rg-groupe">${puce("data-vr-vides", "1", !!f.vides, `${f.vides ? "👁️" : "🙈"} Compteurs sans données (${nbSansReleve})`)}</div>` : ""}
        <div class="rg-groupe"><select id="rg-vr-asso"><option value="">Toutes les structures</option>${assos.map(a => `<option ${f.asso === a ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>
          <input id="rg-vr-q" type="search" placeholder="🔍 Site ou compteur…" value="${esc(f.q)}"></div>
      </div>
      ${debut > 0 ? `<p class="hint" style="margin:0">Pas encore de données avant ${mois[0].toLocaleDateString("fr-FR", { month: "long", year: "numeric" })} : les mois précédents ne sont pas affichés.</p>` : ""}
      ${f.mode === "conso" && f.nb !== 12 ? `<p class="hint" style="margin:0">La comparaison avec l'année précédente s'affiche en vue 12 mois.</p>` : ""}
      <div class="rg-vr-zone">${lignes.length ? `<table class="rg-table rg-vr-table">
        <thead><tr><th class="rg-vr-nom">Compteur</th>${mois.map(m => `<th class="num">${libMois(m)}</th>`).join("")}${f.mode === "conso" ? `<th class="num">Total${unite ? ` (${unite})` : ""}</th><th class="num">${f.nb === 12 ? "vs N-1" : ""}</th>` : ""}</tr></thead>
        <tbody>${corps}</tbody>
        ${totauxMois ? `<tfoot><tr><th class="rg-vr-nom">Total ${esc(LIBELLE[f.energie])} (${unite})</th>${totauxMois.map(v => `<td class="num"><b>${v === null ? "—" : nf(v)}</b></td>`).join("")}<td class="num rg-vr-total"><b>${nf(totauxMois.reduce((a, b) => a + (b || 0), 0))}</b></td><td></td></tr></tfoot>` : ""}
      </table>` : `<p class="hint" style="padding:16px">Aucun compteur ne correspond aux filtres.</p>`}</div>
      ${f.mode === "conso" && !f.energie ? `<p class="hint" style="margin:0">Choisis une énergie pour afficher les totaux par mois (on n'additionne pas des m³ et des kWh).</p>` : ""}
    </div>`;
    const re = () => { const y = window.scrollY; renderVueRapide(zone, o); window.scrollTo({ top: y }); };
    zone.querySelector("#rg-vr-retour")?.addEventListener("click", () => o.onRetour());
    zone.querySelectorAll("[data-vr-mode]").forEach(b => b.onclick = () => { f.mode = b.dataset.vrMode; re(); });
    zone.querySelectorAll("[data-vr-nb]").forEach(b => b.onclick = () => { f.nb = Number(b.dataset.vrNb); re(); });
    zone.querySelector("[data-vr-vides]")?.addEventListener("click", () => { f.vides = !f.vides; re(); });
    zone.querySelectorAll("[data-vr-en]").forEach(b => b.onclick = () => { f.energie = b.dataset.vrEn; re(); });
    zone.querySelector("#rg-vr-asso").onchange = (e) => { f.asso = e.target.value; re(); };
    const champ = zone.querySelector("#rg-vr-q");
    champ.oninput = () => { f.q = champ.value; const pos = champ.selectionStart; re(); const n = document.getElementById("rg-vr-q"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } };
    zone.querySelector("#rg-vr-csv").onclick = async (e) => {
      const b = e.currentTarget, lib = b.textContent; b.disabled = true; b.textContent = "⏳ Préparation…";
      const nomMois = (m) => m.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
      const colonnes = [
        { nom: "Structure", largeur: 14 }, { nom: "Site", largeur: 34 }, { nom: "Compteur", largeur: 32 }, { nom: "Index", largeur: 18 },
        { nom: "Énergie", largeur: 14 }, { nom: "Unité", largeur: 8 },
        ...mois.map(m => ({ nom: nomMois(m).replace(/^./, x => x.toUpperCase()), type: "nombre", largeur: 14 })),
        ...(f.mode === "conso" ? [{ nom: "Total", type: "nombre", largeur: 14 }, ...(f.nb === 12 ? [{ nom: "Évolution vs N-1 (%)", type: "nombre", largeur: 18 }] : [])] : []),
      ];
      const rows = lignes.map(l => [l.s.association || "", l.s.nom || "", l.c.nom || "", l.index || "", LIBELLE[l.c.type] || "", uniteValeur(l.c),
        ...l.cellules.map(x => f.mode === "conso" ? x.v : (x.texte === "—" ? null : x.texte || null)),
        ...(f.mode === "conso" ? [l.total, ...(f.nb === 12 ? [l.totalN1 ? l.totalN1.pct : null] : [])] : [])]);
      try {
        const { exporterTableauExcel } = await import("./export-excel.js");
        await exporterTableauExcel({
          nomFichier: `compteurs-${f.mode === "conso" ? "consommations" : "index"}-${f.nb}-mois`,
          feuille: f.mode === "conso" ? "Consommations" : "Index relevés",
          titre: `Relevés de compteurs — ${f.mode === "conso" ? "consommations mensuelles" : "index relevés"} (${f.energie ? LIBELLE[f.energie] : "toutes énergies"})`,
          colonnes, lignes: rows,
        });
      } catch (err) { alert("Export Excel impossible : " + (err.message || err)); }
      finally { b.disabled = false; b.textContent = lib; }
    };
  }

