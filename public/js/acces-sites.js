// acces-sites.js — « ➕ Nouvel accès prestataire » : UNE seule fenêtre, en 4 étapes claires,
// pour les deux sortes d'accès sans compte :
//  • 🏢 Dossiers de site (fiches techniques des sites) → invitation « sites »
//    (lien court …/m/CODE → sites-guest.html, dates et accès coupé vérifiés) ;
//  • 🧹 Fiches ménage (MNA / remplaçant) → invitation classique (guest.html).
// Ouverte depuis Paramètres › Accès prestataires, la tuile Prestataires et Dossiers de site.
import { esc } from "./astreinte-logic.js";

const iso = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 10); };
const plusJours = (n) => iso(Date.now() + n * 864e5);
const frJ = (s) => s ? s.split("-").reverse().join("/") : "";
const DUREES = [["7", "1 semaine"], ["14", "2 semaines"], ["31", "1 mois"], ["perm", "♾️ Permanent"], ["perso", "📅 Autres dates"]];

// Compatibilité : ancien point d'entrée (Dossiers de site, tuile Prestataires).
export function ouvrirAccesSites({ dossiers = null, user = null, prerempli = {} } = {}) {
  return ouvrirNouvelAcces({ type: "sites", dossiers, user, prerempli });
}

export async function ouvrirNouvelAcces({ type = "", dossiers = null, user = null, prerempli = {}, onCree = null } = {}) {
  const st = { type, label: prerempli.label || "", tel: prerempli.tel || "", duree: "7", debut: iso(Date.now()), fin: plusJours(6), coches: null, q: "", dossiers, sitesMenage: null, erreur: "" };
  const fond = document.createElement("div");
  fond.className = "na-fond";
  document.body.appendChild(fond);
  const fermer = () => { fond.remove(); document.removeEventListener("keydown", echap); };
  const echap = (e) => { if (e.key === "Escape") fermer(); };
  document.addEventListener("keydown", echap);
  fond.addEventListener("click", (e) => { if (e.target === fond) fermer(); });

  // Listes de sites, chargées à la demande.
  const chargerDossiers = () => st.dossiers ? Promise.resolve(st.dossiers) : import("./site-dossier-data.js").then(m => new Promise(ok => { let fini = false; const u = m.watchSitesDossiers(l => { if (fini) return; fini = true; ok((l || []).filter(d => !d.supprimeLe)); setTimeout(() => u?.(), 0); }); })).then(l => (st.dossiers = l));
  const chargerMenage = () => st.sitesMenage ? Promise.resolve(st.sitesMenage) : import("./sites-data.js").then(m => new Promise(ok => { let fini = false; const u = m.watchSites(l => { if (fini) return; fini = true; ok(l || []); setTimeout(() => u?.(), 0); }); })).then(l => (st.sitesMenage = l));
  const listeSites = () => st.type === "sites"
    ? (st.dossiers || []).map(d => ({ id: d.id, nom: d.nom || "", groupe: d.association || "Autres sites", sous: d.groupe || "", defaut: !/^nouvelle r[ée]sidence$/i.test(String(d.nom || "").trim()) }))
    : (st.sitesMenage || []).map(s => ({ id: s.id, nom: s.name || "", groupe: s.dispositif || "Dispositif MNA", defaut: false }));

  function dessiner() {
    const sites = listeSites();
    if (st.coches === null && sites.length) st.coches = new Set(st.type === "sites" ? sites.filter(s => s.defaut).map(s => s.id) : []);
    const coches = st.coches || new Set();
    const q = st.q.trim().toLowerCase();
    const groupes = {};
    sites.filter(s => !q || s.nom.toLowerCase().includes(q)).forEach(s => (groupes[s.groupe] ||= []).push(s));
    const pret = st.type && sites.length;
    fond.innerHTML = `<div class="na-boite" role="dialog" aria-label="Nouvel accès prestataire">
      <div class="na-tete"><b>➕ Nouvel accès prestataire</b><button type="button" class="nav-btn" data-x aria-label="Fermer">✕</button></div>
      <p class="na-intro">Un lien sans mot de passe, envoyé au prestataire par SMS ou mail. Il ne voit que les sites cochés, et seulement pendant la durée choisie.</p>

      <div class="na-etape"><span class="na-num">1</span><b>Que doit voir le prestataire ?</b></div>
      <div class="na-choix">
        <button type="button" class="na-carte ${st.type === "sites" ? "on" : ""}" data-type="sites"><span>🏢</span><b>Les dossiers de site</b><small>Fiches techniques : équipements, emplacements, procédures, photos, numéros d'urgence.</small></button>
        <button type="button" class="na-carte ${st.type === "menage" ? "on" : ""}" data-type="menage"><span>🧹</span><b>Les fiches ménage</b><small>Pour une entreprise ou un remplaçant qui fait le ménage des maisons MNA et remplit les fiches.</small></button>
      </div>

      ${st.type ? `
      <div class="na-etape"><span class="na-num">2</span><b>Qui ?</b></div>
      <div class="na-grille">
        <label>Société ou personne<input data-p="label" value="${esc(st.label)}" placeholder="Ex. Dupont Plomberie" autocomplete="off"></label>
        <label>Téléphone portable <small>(pour le SMS, facultatif)</small><input data-p="tel" type="tel" value="${esc(st.tel)}" placeholder="06 12 34 56 78" autocomplete="off"></label>
      </div>

      <div class="na-etape"><span class="na-num">3</span><b>Pendant combien de temps ?</b></div>
      <div class="na-durees">${DUREES.map(([v, l]) => `<button type="button" class="rg-chip ${st.duree === v ? "on" : ""}" data-duree="${v}">${l}</button>`).join("")}</div>
      ${st.duree === "perso" ? `<div class="na-grille"><label>Du<input data-p="debut" type="date" value="${esc(st.debut)}"></label><label>Au (inclus)<input data-p="fin" type="date" value="${esc(st.fin)}"></label></div>` : ""}
      <p class="na-resume">${st.duree === "perm" ? `♾️ Accès ouvert dès aujourd'hui, sans date de fin. Tu pourras le couper à tout moment.` : `📅 Du <b>${frJ(st.debut)}</b> au <b>${frJ(st.fin)}</b> inclus. Ensuite le lien ne fonctionne plus.`}</p>

      <div class="na-etape"><span class="na-num">4</span><b>Quels sites ?</b><span class="na-compte">${coches.size} coché${coches.size > 1 ? "s" : ""}</span></div>
      ${pret ? `<div class="na-outils"><input data-q type="search" placeholder="🔍 Chercher un site" value="${esc(st.q)}"><button type="button" class="nav-btn" data-tout="1">Tout cocher</button><button type="button" class="nav-btn" data-tout="0">Tout décocher</button></div>
      <div class="na-sites">${Object.keys(groupes).sort((a, b) => a.localeCompare(b, "fr")).map(g => `<div class="na-groupe"><div class="na-groupe-t">${esc(g)}</div>${(() => { const tri = (a, b) => a.nom.localeCompare(b.nom, "fr", { numeric: true }); const caseH = (s) => `<label class="na-site ${coches.has(s.id) ? "on" : ""}"><input type="checkbox" data-site="${esc(s.id)}" ${coches.has(s.id) ? "checked" : ""}> ${esc(s.nom)}</label>`;
        const seuls = groupes[g].filter(s => !s.sous).sort(tri), sous = {}; groupes[g].filter(s => s.sous).forEach(s => (sous[s.sous] ||= []).push(s));
        return seuls.map(caseH).join("") + Object.keys(sous).sort((a, b) => a.localeCompare(b, "fr")).map(sg => { const ids = sous[sg].map(s => s.id), n = ids.filter(i => coches.has(i)).length; return `<div class="na-sous"><div class="na-sous-t"><b>🏠 ${esc(sg)}</b><small>${n}/${ids.length}</small><button type="button" class="na-sous-btn" data-sous-tout="${esc(ids.join(","))}">${n === ids.length ? "Tout décocher" : "Tout cocher"}</button></div>${sous[sg].sort(tri).map(caseH).join("")}</div>`; }).join(""); })()}</div>`).join("") || `<p class="hint">Aucun site ne correspond.</p>`}</div>`
        : `<p class="hint">⏳ Chargement des sites…</p>`}

      ${st.erreur ? `<p class="na-err">❌ ${esc(st.erreur)}</p>` : ""}
      <div class="na-pied"><button type="button" class="nav-btn" data-x>Annuler</button><button type="button" class="add-btn" data-creer>🔗 Créer l'accès et l'envoyer</button></div>` : ""}
    </div>`;
    brancher();
  }

  function brancher() {
    fond.querySelectorAll("[data-x]").forEach(b => b.onclick = fermer);
    fond.querySelectorAll("[data-type]").forEach(b => b.onclick = async () => {
      if (st.type !== b.dataset.type) { st.type = b.dataset.type; st.coches = null; st.q = ""; }
      if (st.type === "menage" && st.duree === "7") { st.duree = "14"; st.fin = plusJours(13); }
      dessiner();
      try { await (st.type === "sites" ? chargerDossiers() : chargerMenage()); } catch (e) { st.erreur = "Sites impossibles à charger : " + (e.message || e); }
      dessiner();
    });
    fond.querySelectorAll("[data-p]").forEach(i => i.oninput = () => { st[i.dataset.p] = i.value; if (i.dataset.p === "debut" || i.dataset.p === "fin") { const r = fond.querySelector(".na-resume"); if (r) r.innerHTML = `📅 Du <b>${frJ(st.debut)}</b> au <b>${frJ(st.fin)}</b> inclus. Ensuite le lien ne fonctionne plus.`; } });
    fond.querySelectorAll("[data-duree]").forEach(b => b.onclick = () => {
      st.duree = b.dataset.duree; st.debut = st.duree === "perso" ? st.debut : iso(Date.now());
      if (/^\d+$/.test(st.duree)) st.fin = plusJours(Number(st.duree) - 1);
      dessiner();
    });
    const q = fond.querySelector("[data-q]");
    if (q) q.oninput = () => { st.q = q.value; const pos = q.selectionStart; dessiner(); const n = fond.querySelector("[data-q]"); n.focus(); n.setSelectionRange(pos, pos); };
    fond.querySelectorAll("[data-sous-tout]").forEach(b => b.onclick = () => { const ids = b.dataset.sousTout.split(","), tous = ids.every(i => st.coches.has(i)); ids.forEach(i => tous ? st.coches.delete(i) : st.coches.add(i)); dessiner(); });
    fond.querySelectorAll("[data-site]").forEach(c => c.onchange = () => { c.checked ? st.coches.add(c.dataset.site) : st.coches.delete(c.dataset.site); c.closest(".na-site").classList.toggle("on", c.checked); const n = fond.querySelector(".na-compte"); if (n) n.textContent = `${st.coches.size} coché${st.coches.size > 1 ? "s" : ""}`; });
    fond.querySelectorAll("[data-tout]").forEach(b => b.onclick = () => { const visibles = [...fond.querySelectorAll("[data-site]")].map(c => c.dataset.site); visibles.forEach(id => b.dataset.tout === "1" ? st.coches.add(id) : st.coches.delete(id)); dessiner(); });
    fond.querySelector("[data-creer]")?.addEventListener("click", creer);
  }

  async function creer(e) {
    st.erreur = "";
    const label = st.label.trim(), tel = st.tel.trim();
    const perm = st.duree === "perm", debut = st.debut, fin = perm ? "" : st.fin;
    const ids = st.coches || new Set();
    const tous = listeSites(), sites = tous.filter(s => ids.has(s.id)).map(s => ({ id: s.id, name: s.nom }));
    if (!label) st.erreur = "Indique le nom de la société ou de la personne (étape 2).";
    else if (!debut || (!perm && (!fin || fin < debut))) st.erreur = "Vérifie les dates : la fin doit être après le début (étape 3).";
    else if (!sites.length) st.erreur = "Coche au moins un site (étape 4).";
    if (st.erreur) return dessiner();
    const b = e.currentTarget; b.disabled = true; b.textContent = "⏳ Création…";
    try {
      const { createInvitation } = await import("./invitations-data.js");
      let token, r = { sites: [] };
      if (st.type === "sites") {
        const { publierIndexSites } = await import("./pdf-public-share.js");
        r = await publierIndexSites((st.dossiers || []).map(d => ({ id: d.id, nom: d.nom || "", adresse: d.adresse || "", association: d.association || "", groupe: d.groupe || "" })));
        token = await createInvitation({ type: "sites", sites, debut, fin, weeks: [], label, telephone: tel, createdBy: user?.uid || "" });
      } else {
        // Fiches ménage : semaines couvertes (lundis), 26 au plus (≈ 6 mois) pour un accès permanent.
        const weeks = []; const d0 = new Date(debut + "T00:00:00"); d0.setDate(d0.getDate() - ((d0.getDay() + 6) % 7));
        for (let cur = d0; weeks.length < 26 && (perm || iso(cur) <= fin); cur = new Date(cur.getTime() + 7 * 864e5)) weeks.push(iso(cur));
        token = await createInvitation({ sites, debut, fin, weeks, label, telephone: tel, createdBy: user?.uid || "" });
      }
      const lien = `${location.origin}/m/${token}`;
      try { await navigator.clipboard.writeText(lien); } catch { /* */ }
      fermer();
      if (st.type === "menage" && onCree) return onCree(token);
      const periode = perm ? "sans date de fin" : `du ${frJ(debut).slice(0, 5)} au ${frJ(fin).slice(0, 5)}`;
      const sansPdf = st.type === "sites" ? sites.filter(s => !(r.sites || []).some(x => x.id === s.id && x.pdf)).length : 0;
      window.toast?.(`🔗 Accès créé, lien copié${sansPdf ? ` — ${sansPdf} site(s) sans fiche publiée (« Fiche à venir »)` : ""}`);
      const { ouvrirMailPresta } = await import("./mail-presta.js");
      if (st.type === "sites") ouvrirMailPresta({
        objet: `Fiches des sites — Groupe Établières — ${periode}`,
        etiquette: "ACCÈS PRESTATAIRE", titre: "Fiches de nos sites",
        intro: `voici votre accès${label ? ` pour ${label}` : ""} aux fiches techniques des sites ci-dessous (équipements, emplacements, procédures, photos, numéros d'urgence), ${perm ? "sans date de fin" : `valable du ${frJ(debut)} au ${frJ(fin)}`}.`,
        pastilles: sites.map(s => s.name), bouton: "Voir les sites", url: lien,
        sms: `Groupe Établières – Fiches des sites, ${periode}.\nVotre accès : ${lien}`,
        etapes: ["Ouvrez le lien sur votre téléphone ou ordinateur.", "À la première ouverture, indiquez vos nom, prénom et société.", "Choisissez le site : sa fiche s'ouvre en PDF, sans mot de passe."],
        signature: user?.nom || "Service Maintenance et Entretien",
      });
      else ouvrirMailPresta({
        objet: `Fiches ménage — Groupe Établières — ${periode}`,
        etiquette: "ACCÈS PRESTATAIRE", titre: "Vos fiches ménage",
        intro: `voici votre accès${label ? ` pour ${label}` : ""} aux fiches ménage des sites ci-dessous, ${perm ? "sans date de fin" : `valable du ${frJ(debut)} au ${frJ(fin)}`}.`,
        pastilles: sites.map(s => s.name), bouton: "Ouvrir mes fiches", url: lien,
        sms: `Groupe Établières – Fiches ménage, ${periode}.\nVotre accès : ${lien}`,
        etapes: ["Ouvrez le lien sur votre téléphone.", "À la première ouverture, indiquez vos nom, prénom et société.", "Remplissez la fiche du site à chaque passage."],
        signature: user?.nom || "Service Maintenance et Entretien",
      });
    } catch (err) { st.erreur = "Création impossible : " + (err?.message || err); b.disabled = false; b.textContent = "🔗 Créer l'accès et l'envoyer"; dessiner(); }
  }

  dessiner();
  if (st.type) { try { await (st.type === "sites" ? chargerDossiers() : chargerMenage()); } catch (e) { st.erreur = "Sites impossibles à charger : " + (e.message || e); } dessiner(); }
}

// Section « 🔗 Accès prestataires » de l'onglet ⚙️ Paramètres des Dossiers de site :
// bouton de création + accès aux dossiers de site en cours (copier, aperçu, couper).
export async function mountAccesDossiers(c, user) {
  const { watchInvitations, setInvitationActive } = await import("./invitations-data.js");
  const lien = (i) => `${location.origin}/m/${i.id}`;
  const etat = (i) => { const auj = iso(Date.now()); return i.active === false ? ["⛔ Coupé", "var(--text-dim)"] : i.fin && auj > i.fin ? ["⌛ Expiré", "var(--text-dim)"] : i.debut && auj < i.debut ? ["⏳ À venir", "var(--gold)"] : ["✅ Actif", "#1baf7a"]; };
  let liste = [], toutVoir = false;
  const dessiner = () => {
    if (!document.contains(c)) { unsub?.(); return; }
    const enCours = liste.filter(i => i.type === "sites" && i.active !== false && !(i.fin && iso(Date.now()) > i.fin)).sort((a, b) => String(b.debut || "").localeCompare(String(a.debut || "")));
    const autres = liste.filter(i => i.type === "sites" && !enCours.includes(i));
    const carte = (i) => { const [lib, col] = etat(i), nb = (i.sites || []).length; return `<div class="na-acces" style="border-left-color:${col}">
      <div><b>${esc(i.label || "—")}</b> <span style="color:${col};font-weight:700;font-size:12px">${lib}</span><br>
      <small class="hint">${i.fin ? `du ${frJ(i.debut)} au ${frJ(i.fin)}` : "♾️ permanent"} · ${nb} site${nb > 1 ? "s" : ""}${nb && nb <= 3 ? ` : ${esc((i.sites || []).map(x => x.name).join(", "))}` : ""}</small></div>
      <div class="na-acces-btn"><button class="nav-btn" data-cp="${esc(i.id)}">📋 Copier le lien</button><a class="nav-btn" href="${lien(i)}?apercu=1" target="_blank" rel="noopener">👁️ Aperçu</a><button class="nav-btn" data-qui="${esc(i.id)}" data-qui-titre="${esc(i.label || "")}">👥 Qui l'utilise</button>${i.active !== false ? `<button class="nav-btn" data-off="${esc(i.id)}">⛔ Couper</button>` : `<button class="nav-btn" data-on="${esc(i.id)}">↩️ Réactiver</button>`}</div></div>`; };
    c.innerHTML = `<button class="add-btn" data-na-nouveau style="width:100%;font-size:15px;padding:12px">➕ Nouvel accès prestataire</button>
      <div style="margin-top:12px;display:flex;flex-direction:column;gap:8px">${enCours.length ? enCours.map(carte).join("") : `<p class="hint" style="margin:0">Aucun accès en cours.</p>`}</div>
      ${autres.length ? `<details style="margin-top:10px" ${toutVoir ? "open" : ""}><summary class="hint" style="cursor:pointer">Accès expirés ou coupés (${autres.length})</summary><div style="margin-top:8px;display:flex;flex-direction:column;gap:8px">${autres.map(carte).join("")}</div></details>` : ""}
      <p class="hint" style="margin:10px 0 0">Tous les accès (aussi les fiches ménage) : tuile Prestataires › 🔗 Accès.</p>`;
    c.querySelector("[data-na-nouveau]").onclick = () => ouvrirNouvelAcces({ type: "sites", user });
    c.querySelector("details")?.addEventListener("toggle", (e) => { toutVoir = e.target.open; });
    c.querySelectorAll("[data-cp]").forEach(b => b.onclick = async () => { const i = liste.find(x => x.id === b.dataset.cp); try { await navigator.clipboard.writeText(lien(i)); window.toast?.("✓ Lien copié"); } catch { prompt("Lien :", lien(i)); } });
    c.querySelectorAll("[data-off]").forEach(b => b.onclick = async () => { if (!confirm("Couper cet accès ? Le prestataire ne pourra plus l'ouvrir.")) return; try { await setInvitationActive(b.dataset.off, false); } catch (e) { alert("Impossible : " + (e.message || e)); } });
    c.querySelectorAll("[data-on]").forEach(b => b.onclick = async () => { try { await setInvitationActive(b.dataset.on, true); } catch (e) { alert("Impossible : " + (e.message || e)); } });
  };
  const unsub = watchInvitations((l) => { liste = l || []; dessiner(); });
  dessiner();
}
