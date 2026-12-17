// parc-informatique.js — Tuile « 💻 Parc informatique » (Super Admin).
// Chaque personne ouvre le lien d'inventaire (parc-guest.html), donne son nom,
// puis lance un petit fichier qui lit le PC et l'envoie dans le journal
// « connexions » (role « parc-pc », lisible par le Super Admin seulement).
// Ici : le tableau du parc (comme GLPI), le détail d'un PC, l'export Excel ;
// et dans ⚙️ Paramètres, les liens d'inventaire à envoyer.
import { db } from "./firebase-init.js";
import { collection, query, where, limit, getDocs } from "./firestore-compte.js";
import { esc } from "./astreinte-logic.js";

const st = { pcs: [], brut: 0, q: "", filtre: "tous", tri: "date", detail: null, charge: false, erreur: "" };
const dJ = (d) => d ? d.toLocaleDateString("fr-FR") : "";
const dH = (d) => d ? `${d.toLocaleDateString("fr-FR")} ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : "";
const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export async function chargerParc() {
  const snap = await getDocs(query(collection(db, "connexions"), where("role", "==", "parc-pc"), limit(5000)));
  const l = []; snap.forEach(d => { const x = d.data(); if (x.pc) l.push({ id: d.id, ...x, date: x.at?.toDate ? x.at.toDate() : new Date() }); });
  l.sort((a, b) => b.date - a.date);
  // Un PC = son numéro de série (sinon son nom) : on garde le dernier envoi.
  const parPc = new Map();
  l.forEach(x => {
    const cle = norm(x.pc.numeroSerie || x.pc.nomPC || x.id);
    const e = parPc.get(cle);
    if (!e) parPc.set(cle, { ...x, envois: 1, personnes: new Set([`${x.prenom} ${x.nomFamille}`.trim()]) });
    else { e.envois++; e.personnes.add(`${x.prenom} ${x.nomFamille}`.trim()); }
  });
  return { pcs: [...parPc.values()], brut: l.length };
}

// Points à surveiller sur un PC.
export function alertes(p) {
  const a = [];
  if (/windows 10/i.test(p.windows || "")) a.push(["w10", "Windows 10", "Plus de mises à jour de sécurité depuis octobre 2025"]);
  if (p.memoireGo && p.memoireGo <= 4) a.push(["ram", `${p.memoireGo} Go`, "Mémoire faible (4 Go ou moins)"]);
  const sys = (p.volumes || []).find(v => /^C/i.test(v.lettre || "")) || (p.volumes || [])[0];
  if (sys && sys.librePct != null && sys.librePct < 10) a.push(["disque", `${sys.libreGo} Go libres`, "Disque presque plein (moins de 10 % libre)"]);
  if ((p.disques || []).some(d => /hdd|^3$/i.test(String(d.type)))) a.push(["hdd", "Disque dur", "Disque mécanique (HDD) : lent, à passer en SSD"]);
  if (p.batterie && p.batterie.chargePct != null && p.batterie.chargePct < 20 && !p.batterie.enCharge) a.push(["bat", "Batterie", "Batterie faible au moment de l'inventaire"]);
  if (!p.antivirus) a.push(["av", "Antivirus ?", "Aucun antivirus détecté"]);
  return a;
}

const FILTRES = [
  ["tous", "Tous"], ["alertes", "⚠️ À surveiller"], ["w10", "Windows 10"], ["w11", "Windows 11"], ["ram", "4 Go ou moins"], ["disque", "Disque presque plein"], ["portable", "Portables"], ["fixe", "Fixes"],
];
function filtrer() {
  const q = norm(st.q);
  return st.pcs.filter(x => {
    const p = x.pc, al = alertes(p).map(a => a[0]);
    if (st.filtre === "alertes" && !al.length) return false;
    if (st.filtre === "w10" && !/windows 10/i.test(p.windows)) return false;
    if (st.filtre === "w11" && !/windows 11/i.test(p.windows)) return false;
    if (st.filtre === "ram" && !al.includes("ram")) return false;
    if (st.filtre === "disque" && !al.includes("disque")) return false;
    if (st.filtre === "portable" && p.typeMachine !== "Portable") return false;
    if (st.filtre === "fixe" && p.typeMachine !== "Fixe") return false;
    if (!q) return true;
    return norm([x.prenom, x.nomFamille, x.societe, p.nomPC, p.sessionWindows, p.fabricant, p.modele, p.numeroSerie, p.processeur, p.windows, (p.reseau || []).map(r => r.ip + " " + r.mac).join(" ")].join(" ")).includes(q);
  }).sort((a, b) => st.tri === "nom" ? `${a.nomFamille}${a.prenom}`.localeCompare(`${b.nomFamille}${b.prenom}`, "fr") : st.tri === "pc" ? String(a.pc.nomPC).localeCompare(String(b.pc.nomPC), "fr", { numeric: true }) : b.date - a.date);
}

const disqueTxt = (p) => (p.disques || []).map(d => `${d.tailleGo ?? "?"} Go ${/ssd|^4$/i.test(String(d.type)) ? "SSD" : /hdd|^3$/i.test(String(d.type)) ? "HDD" : ""}`.trim()).join(" + ");
const volC = (p) => (p.volumes || []).find(v => /^C/i.test(v.lettre || "")) || (p.volumes || [])[0];
const ipTxt = (p) => (p.reseau || []).map(r => r.ip).filter(Boolean).join(", ");
const macTxt = (p) => (p.reseau || []).map(r => r.mac).filter(Boolean).join(", ");

export async function mountParc(container, user) {
  container.innerHTML = `<div class="pk"><p class="hint">Chargement du parc…</p></div>`;
  async function charger() {
    try { const r = await chargerParc(); st.pcs = r.pcs; st.brut = r.brut; st.erreur = ""; }
    catch (e) { st.erreur = e?.code === "permission-denied" ? "Seul le Super Administrateur peut voir le parc informatique." : (e.message || String(e)); }
    st.charge = true; if (document.contains(container)) dessiner();
  }
  function dessiner() {
    const l = filtrer();
    const nbAl = st.pcs.filter(x => alertes(x.pc).length).length;
    const w10 = st.pcs.filter(x => /windows 10/i.test(x.pc.windows)).length;
    const z = container.querySelector(".pk") || container;
    z.innerHTML = st.erreur ? `<div class="form-card"><p>🔒 ${esc(st.erreur)}</p></div>` : `
      <div class="pk-kpi">
        <div><b>${st.pcs.length}</b><span>PC inventoriés</span></div>
        <div><b>${new Set(st.pcs.map(x => `${x.prenom} ${x.nomFamille}`.trim().toLowerCase())).size}</b><span>personnes</span></div>
        <div class="${w10 ? "warn" : ""}"><b>${w10}</b><span>sous Windows 10</span></div>
        <div class="${nbAl ? "warn" : ""}"><b>${nbAl}</b><span>à surveiller</span></div>
      </div>
      <div class="pk-barre">
        <input type="search" class="pk-q" placeholder="🔍 Nom, PC, numéro de série, modèle, adresse IP…" value="${esc(st.q)}">
        <select class="pk-tri"><option value="date" ${st.tri === "date" ? "selected" : ""}>Plus récents</option><option value="nom" ${st.tri === "nom" ? "selected" : ""}>Par personne</option><option value="pc" ${st.tri === "pc" ? "selected" : ""}>Par nom de PC</option></select>
        <button class="nav-btn pk-maj" title="Recharger">🔄</button>
        <button class="add-btn pk-xls">📊 Tableau Excel</button>
      </div>
      <div class="pk-filtres">${FILTRES.map(([k, t]) => `<button class="pk-chip ${st.filtre === k ? "on" : ""}" data-f="${k}">${t}</button>`).join("")}</div>
      ${!st.pcs.length ? `<div class="form-card pk-vide"><b>Aucun PC inventorié pour l'instant.</b><p class="hint">Crée un lien d'inventaire dans l'onglet <b>⚙️ Paramètres</b> de cette tuile, puis envoie-le par mail ou Teams. Chaque personne l'ouvre sur son PC, tape son nom et lance le petit fichier : son PC apparaît ici.</p></div>` : `
      <div class="pk-table-w"><table class="pk-table"><thead><tr>
        <th>Usager</th><th>Nom du PC</th><th>Fabricant</th><th>N° de série</th><th>Modèle</th><th>Processeur</th><th>Mémoire</th><th>Disque</th><th>Windows</th><th>Version</th><th>Adresse IP</th><th>Antivirus</th><th>Inventaire</th>
      </tr></thead><tbody>${l.map((x, i) => { const p = x.pc, al = alertes(p), v = volC(p); return `<tr data-i="${i}" class="${al.length ? "al" : ""}">
        <td><b>${esc(`${x.prenom} ${x.nomFamille}`.trim() || p.sessionWindows)}</b><small>${esc(x.societe || "")}${x.personnes.size > 1 ? ` · ${x.personnes.size} personnes` : ""}</small></td>
        <td>${esc(p.nomPC)}<small>${esc(p.sessionWindows || "")}</small></td>
        <td>${esc(p.fabricant)}<small>${esc(p.typeMachine || "")}</small></td>
        <td class="mono">${esc(p.numeroSerie)}</td>
        <td>${esc(p.modele)}</td>
        <td>${esc(String(p.processeur || "").replace(/\(R\)|\(TM\)|CPU|Processor/gi, "").replace(/\s+/g, " ").trim())}</td>
        <td class="${al.some(a => a[0] === "ram") ? "rouge" : ""}">${p.memoireGo ?? "?"} Go</td>
        <td class="${al.some(a => a[0] === "disque" || a[0] === "hdd") ? "rouge" : ""}">${esc(disqueTxt(p))}${v ? `<small>${v.libreGo} Go libres</small>` : ""}</td>
        <td class="${/windows 10/i.test(p.windows) ? "rouge" : ""}">${esc(String(p.windows || "").replace(/^Microsoft /, ""))}</td>
        <td>${esc(p.windowsVersion)}</td>
        <td class="mono">${esc(ipTxt(p))}</td>
        <td>${esc(p.antivirus || "—")}</td>
        <td>${esc(dH(x.date))}${al.length ? `<small class="rouge">⚠️ ${al.length} point${al.length > 1 ? "s" : ""}</small>` : ""}</td>
      </tr>`; }).join("") || `<tr><td colspan="13" class="hint" style="text-align:center;padding:20px">Aucun PC ne correspond.</td></tr>`}</tbody></table></div>
      <p class="hint">${l.length} PC affiché${l.length > 1 ? "s" : ""} sur ${st.pcs.length} · ${st.brut} envoi${st.brut > 1 ? "s" : ""} au total. Clique sur une ligne pour tout voir (écrans, réseau, logiciels…).</p>`}`;
    const q = z.querySelector(".pk-q");
    q?.addEventListener("input", (e) => { st.q = e.target.value; const pos = e.target.selectionStart; dessiner(); const n = z.querySelector(".pk-q"); n.focus(); n.setSelectionRange(pos, pos); });
    z.querySelector(".pk-tri")?.addEventListener("change", (e) => { st.tri = e.target.value; dessiner(); });
    z.querySelector(".pk-maj")?.addEventListener("click", charger);
    z.querySelectorAll("[data-f]").forEach(b => b.onclick = () => { st.filtre = b.dataset.f; dessiner(); });
    z.querySelectorAll("tr[data-i]").forEach(tr => tr.onclick = () => ouvrirDetail(l[+tr.dataset.i]));
    z.querySelector(".pk-xls")?.addEventListener("click", () => exporter(l));
  }
  container.innerHTML = `<div class="pk"></div>`;
  await charger();
  const t = setInterval(() => { if (!document.contains(container)) return clearInterval(t); if (document.visibilityState === "visible") charger(); }, 120000);
}

function ouvrirDetail(x) {
  const p = x.pc, al = alertes(p);
  const fond = document.createElement("div"); fond.className = "na-fond";
  const ligne = (k, v) => v === undefined || v === null || v === "" ? "" : `<div class="pk-l"><span>${k}</span><b>${esc(v)}</b></div>`;
  fond.innerHTML = `<div class="na-boite pk-detail" role="dialog"><div class="na-tete"><b>💻 ${esc(p.nomPC)} · ${esc(`${x.prenom} ${x.nomFamille}`.trim())}</b><button class="nav-btn" data-x>✕</button></div>
    ${al.length ? `<div class="pk-al">${al.map(a => `<div>⚠️ <b>${esc(a[1])}</b> — ${esc(a[2])}</div>`).join("")}</div>` : `<div class="pk-ok">✓ Rien à signaler</div>`}
    <div class="pk-grille">
      <section><h4>👤 Usager</h4>${ligne("Nom saisi", `${x.prenom} ${x.nomFamille}`.trim())}${ligne("Service / site", x.societe)}${ligne("Session Windows", p.sessionComplete || p.sessionWindows)}${ligne("Domaine", p.domaine)}${x.personnes.size > 1 ? ligne("Personnes ayant envoyé", [...x.personnes].join(", ")) : ""}${ligne("Dernier envoi", dH(x.date))}${ligne("Nombre d'envois", x.envois)}</section>
      <section><h4>🖥️ Machine</h4>${ligne("Fabricant", p.fabricant)}${ligne("Modèle", p.modele)}${ligne("Gamme", p.modeleFamille)}${ligne("Type", p.typeMachine)}${ligne("N° de série", p.numeroSerie)}${ligne("BIOS", [p.bios, p.biosDate].filter(Boolean).join(" · "))}</section>
      <section><h4>⚙️ Composants</h4>${ligne("Processeur", p.processeur)}${ligne("Cœurs / threads", p.coeurs ? `${p.coeurs} / ${p.threads}` : "")}${ligne("Mémoire", p.memoireGo != null ? `${p.memoireGo} Go (${p.memoireBarrettes || "?"} barrette(s)${p.memoireEmplacements ? ` sur ${p.memoireEmplacements} emplacements` : ""})` : "")}${(p.disques || []).map(d => ligne("Disque", `${d.modele} · ${d.tailleGo ?? "?"} Go ${d.type || ""} ${d.bus || ""}`)).join("")}${(p.volumes || []).map(v => ligne(`Lecteur ${v.lettre}`, `${v.libreGo} Go libres sur ${v.tailleGo} Go (${v.librePct} %)`)).join("")}${ligne("Carte graphique", p.graphique)}${p.batterie ? ligne("Batterie", `${p.batterie.chargePct ?? "?"} %${p.batterie.enCharge ? " (en charge)" : ""}`) : ""}</section>
      <section><h4>🪟 Windows</h4>${ligne("Système", p.windows)}${ligne("Version", p.windowsVersion)}${ligne("Build", p.windowsBuild)}${ligne("Architecture", p.architecture)}${ligne("Installé le", p.installeLe)}${ligne("Dernier démarrage", p.demarreLe)}${ligne("Dernière mise à jour", p.derniereMaj)}${ligne("Antivirus", p.antivirus || "aucun détecté")}</section>
      <section><h4>🌐 Réseau</h4>${(p.reseau || []).map(r => `<div class="pk-bloc">${ligne("Carte", r.carte)}${ligne("Adresse IP", r.ip)}${ligne("Adresse MAC", r.mac)}${ligne("Passerelle", r.passerelle)}${ligne("DHCP", r.dhcp ? "oui" : "non")}</div>`).join("")}${ligne("Wi-Fi", p.wifi)}</section>
      <section><h4>🖵 Écrans</h4>${(p.ecrans || []).map(e => ligne(e.fabricant || "Écran", [e.modele, e.serie ? `n° ${e.serie}` : ""].filter(Boolean).join(" · "))).join("") || `<p class="hint">Non détecté</p>`}</section>
    </div>
    <details class="pk-logs"><summary>📦 Logiciels installés (${p.nbLogiciels || (p.logiciels || []).length})</summary><input type="search" class="pk-lq" placeholder="🔍 Filtrer les logiciels…"><div class="pk-logl">${(p.logiciels || []).map(s => `<div data-n="${esc(norm(s.nom + " " + s.editeur))}"><span>${esc(s.nom)}</span><small>${esc([s.version, s.editeur].filter(Boolean).join(" · "))}</small></div>`).join("")}</div></details>
  </div>`;
  document.body.appendChild(fond);
  const fermer = () => { fond.remove(); document.removeEventListener("keydown", ech); };
  const ech = (e) => { if (e.key === "Escape") fermer(); };
  document.addEventListener("keydown", ech);
  fond.addEventListener("click", (e) => { if (e.target === fond || e.target.closest("[data-x]")) fermer(); });
  fond.querySelector(".pk-lq")?.addEventListener("input", (e) => { const q = norm(e.target.value); fond.querySelectorAll(".pk-logl > div").forEach(d => d.style.display = !q || d.dataset.n.includes(q) ? "" : "none"); });
}

async function exporter(l) {
  try {
    const { exporterTableauExcel } = await import("./export-excel.js");
    await exporterTableauExcel({
      nomFichier: `Parc informatique ${new Date().toLocaleDateString("fr-FR").replace(/\//g, "-")}.xlsx`, feuille: "Parc informatique",
      titre: "Parc informatique — Groupe Établières",
      colonnes: [
        { nom: "Prénom", largeur: 14 }, { nom: "Nom", largeur: 16 }, { nom: "Service / site", largeur: 18 }, { nom: "Nom du PC", largeur: 18 }, { nom: "Session Windows", largeur: 22 },
        { nom: "Fabricant", largeur: 14 }, { nom: "Modèle", largeur: 22 }, { nom: "Type", largeur: 10 }, { nom: "N° de série", largeur: 20 }, { nom: "Processeur", largeur: 34 },
        { nom: "Cœurs", type: "nombre", largeur: 8 }, { nom: "Mémoire (Go)", type: "nombre", largeur: 12 }, { nom: "Disque", largeur: 16 }, { nom: "Libre C: (Go)", type: "nombre", largeur: 12 },
        { nom: "Windows", largeur: 26 }, { nom: "Version", largeur: 9 }, { nom: "Build", largeur: 12 }, { nom: "Installé le", largeur: 12 }, { nom: "Dernière MAJ", largeur: 12 },
        { nom: "Antivirus", largeur: 22 }, { nom: "Adresse IP", largeur: 16 }, { nom: "Adresse MAC", largeur: 20 }, { nom: "Écrans", largeur: 28 }, { nom: "Logiciels", type: "nombre", largeur: 10 },
        { nom: "À surveiller", largeur: 40 }, { nom: "Date d'inventaire", type: "date", largeur: 14 },
      ],
      lignes: l.map(x => { const p = x.pc; return [
        x.prenom, x.nomFamille, x.societe, p.nomPC, p.sessionComplete || p.sessionWindows, p.fabricant, p.modele, p.typeMachine, p.numeroSerie, p.processeur,
        p.coeurs, p.memoireGo, disqueTxt(p), volC(p)?.libreGo, p.windows, p.windowsVersion, p.windowsBuild, p.installeLe, p.derniereMaj,
        p.antivirus, ipTxt(p), macTxt(p), (p.ecrans || []).map(e => [e.fabricant, e.modele].filter(Boolean).join(" ")).join(" + "), p.nbLogiciels,
        alertes(p).map(a => a[2]).join(" ; "), x.date,
      ]; }),
    });
  } catch (e) { alert("Export impossible : " + (e.message || e)); }
}

// ———— ⚙️ Paramètres › 🔗 Liens d'inventaire ————
export async function mountLiensParc(c, user) {
  const { watchInvitations, createInvitation, setInvitationActive, deleteInvitation } = await import("./invitations-data.js");
  const lien = (i) => `${location.origin}/m/${i.id}`;
  let liens = [], form = false;
  const texteMail = (i) => `Bonjour,\n\nLe service maintenance fait l'inventaire des ordinateurs. Merci de prendre 1 minute :\n\n1. Ouvrez ce lien SUR VOTRE PC : ${lien(i)}\n2. Indiquez votre prénom et votre nom\n3. Téléchargez le fichier et ouvrez-le (si Windows affiche « Windows a protégé votre ordinateur », cliquez sur « Informations complémentaires » puis « Exécuter quand même »)\n\nUne fenêtre affiche « OK - Inventaire envoyé » : c'est terminé.\n\nMerci,\n${user?.nom || "Service Maintenance"}`;
  function dessiner() {
    const actifs = liens.filter(i => i.active !== false), coupes = liens.filter(i => i.active === false);
    const carte = (i) => `<div class="na-acces"><div><b>${esc(i.label || "Inventaire PC")}</b><small>${i.fin ? `jusqu'au ${new Date(i.fin + "T00:00:00").toLocaleDateString("fr-FR")}` : "♾️ sans date de fin"} · créé le ${new Date(i.createdAt || Date.now()).toLocaleDateString("fr-FR")}</small><code>${esc(lien(i))}</code></div>
      <div class="na-acces-btn"><button class="nav-btn" data-cp="${esc(i.id)}">📋 Copier le lien</button><button class="nav-btn" data-mail="${esc(i.id)}">✉️ Copier le message</button><a class="nav-btn" href="${lien(i)}?apercu=1" target="_blank" rel="noopener">👁️ Aperçu</a><button class="nav-btn" data-qui="${esc(i.id)}" data-qui-titre="${esc(i.label || "")}">👥 Qui l'utilise</button>
      ${i.active !== false ? `<button class="nav-btn" data-off="${esc(i.id)}">⛔ Couper</button>` : `<button class="nav-btn" data-on="${esc(i.id)}">↩️ Réactiver</button><button class="nav-btn" data-del="${esc(i.id)}">🗑️</button>`}</div></div>`;
    c.innerHTML = `
      <p class="hint">Un lien unique à envoyer à tout le monde (mail, Teams). Chacun l'ouvre <b>sur son PC</b>, tape son nom, et lance un petit fichier qui envoie les caractéristiques du PC. Les PC arrivent dans l'onglet 💻 Parc.</p>
      ${form ? `<div class="form-card" style="display:grid;gap:10px">
        <label>Nom du lien<input class="pl-nom" value="Inventaire PC ${new Date().getFullYear()}" style="width:100%"></label>
        <label>Fin du lien <small class="hint">(vide = sans date de fin)</small><input class="pl-fin" type="date"></label>
        <div style="display:flex;gap:8px"><button class="add-btn pl-ok">🔗 Créer le lien</button><button class="nav-btn pl-annul">Annuler</button></div></div>`
      : `<button class="add-btn pl-nouveau" style="width:100%">➕ Nouveau lien d'inventaire</button>`}
      <div style="display:grid;gap:8px;margin-top:12px">${actifs.map(carte).join("") || (form ? "" : `<p class="hint">Aucun lien pour l'instant.</p>`)}</div>
      ${coupes.length ? `<details style="margin-top:10px"><summary class="hint">Liens coupés (${coupes.length})</summary><div style="display:grid;gap:8px;margin-top:8px">${coupes.map(carte).join("")}</div></details>` : ""}
      <details style="margin-top:12px"><summary class="hint">À savoir</summary><p class="hint">Windows affiche souvent un avertissement (fichier non signé) : la personne clique « Informations complémentaires » puis « Exécuter quand même ». Sur certains PC, l'informatique (Atemis) peut bloquer ce type de fichier. Le fichier lit seulement les caractéristiques du PC et la liste des logiciels ; il n'installe et ne modifie rien.</p></details>`;
    c.querySelector(".pl-nouveau")?.addEventListener("click", () => { form = true; dessiner(); });
    c.querySelector(".pl-annul")?.addEventListener("click", () => { form = false; dessiner(); });
    c.querySelector(".pl-ok")?.addEventListener("click", async (e) => {
      e.target.disabled = true;
      try {
        const token = await createInvitation({ type: "parc", sites: [], debut: "", fin: c.querySelector(".pl-fin").value || "", weeks: [], label: c.querySelector(".pl-nom").value.trim() || "Inventaire PC", createdBy: user?.uid || "" });
        try { await navigator.clipboard.writeText(`${location.origin}/m/${token}`); } catch { /* */ }
        form = false; window.toast?.("🔗 Lien créé et copié");
      } catch (err) { alert("Création impossible : " + (err.message || err)); e.target.disabled = false; }
    });
    const copier = async (t) => { try { await navigator.clipboard.writeText(t); window.toast?.("📋 Copié"); } catch { prompt("À copier :", t); } };
    c.querySelectorAll("[data-cp]").forEach(b => b.onclick = () => copier(lien({ id: b.dataset.cp })));
    c.querySelectorAll("[data-mail]").forEach(b => b.onclick = () => copier(texteMail({ id: b.dataset.mail })));
    c.querySelectorAll("[data-off]").forEach(b => b.onclick = () => setInvitationActive(b.dataset.off, false));
    c.querySelectorAll("[data-on]").forEach(b => b.onclick = () => setInvitationActive(b.dataset.on, true));
    c.querySelectorAll("[data-del]").forEach(b => b.onclick = () => { if (confirm("Supprimer ce lien ? Les PC déjà inventoriés restent dans le parc.")) deleteInvitation(b.dataset.del); });
  }
  const un = watchInvitations((l) => { if (!document.contains(c) && liens.length) return un?.(); liens = (l || []).filter(i => i.type === "parc").sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))); dessiner(); });
  dessiner();
}
