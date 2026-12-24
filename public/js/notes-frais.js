// notes-frais.js — Tuile « Notes de frais » : liens à envoyer aux salariés
// (ou à coller dans SharePoint) et notes reçues, mois par mois.
//  • « liens-notefrais/{token} » : un lien (actif / coupé), ex. « SharePoint — tous » ou « Test Fred » ;
//  • « notes-frais-profils/{uid} » : la personne (saisie à sa première connexion) ;
//  • « notes-frais-trajets » / « notes-frais-tickets » : ses déplacements et justificatifs.
// La page du lien est notes-frais-guest.html (adresse courte …/nf/CODE).
import { db } from "./firebase-init.js";
import { collection, doc, setDoc, getDoc, updateDoc, deleteDoc, getDocs, onSnapshot, query, where, serverTimestamp } from "./firestore-compte.js";
import { ouvrirMailPresta } from "./mail-presta.js";
import { genererPdf, livrerPdf, totaux, euros, nomMois, nomPrenom, alertesTicket, empreinte, clesRegistre, TYPES_TICKET, ICONES_TICKET, STATUTS } from "./notes-frais-cg01.js";

// Tickets « déjà déposés par un autre salarié » sans nom (déposés avant la version 1299) : on retrouve l'autre dépôt
// dans les tickets (même fichier, ou même type/date/heure/montant). Réservé à l'administrateur.
async function retrouverAutresDeposants(tickets) {
  const manque = (tickets || []).filter(k => k.doublonAutre && !k.doublonAutreUid);
  await Promise.all(manque.map(async (k) => {
    try {
      let autres = [];
      if (k.empreinte) autres = (await getDocs(query(collection(db, "notes-frais-tickets"), where("empreinte", "==", k.empreinte)))).docs.map(d => ({ id: d.id, ...d.data() }));
      if (!autres.some(x => x.uid !== k.uid) && k.date) autres = (await getDocs(query(collection(db, "notes-frais-tickets"), where("date", "==", k.date)))).docs.map(d => ({ id: d.id, ...d.data() }))
        .filter(x => x.type === k.type && Math.abs((x.montant || 0) - (k.montant || 0)) < 0.005 && (!k.heure || !x.heure || x.heure === k.heure));
      const a = autres.filter(x => x.uid !== k.uid && x.id !== k.id).sort((x, y) => (x.creeLe || 0) - (y.creeLe || 0))[0];
      if (a) { k.doublonAutreUid = a.uid; k.doublonAutreLe = a.creeLe || a.jointLe || 0; }
    } catch { }
  }));
}

const LIENS = "liens-notefrais";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const urlLien = (t) => `${location.origin}/nf/${t}`;
const ms = (v) => v?.toMillis ? v.toMillis() : v?.seconds ? v.seconds * 1000 : (typeof v === "number" ? v : 0);
const RE_IMG = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/i;
const imgSure = (v) => RE_IMG.test(String(v || "")) ? v : "";
const frDate = (iso) => iso ? new Date(iso + "T12:00:00").toLocaleDateString("fr-FR") : "—";

// ---------- Ma note de frais (dans l'appli) ----------
// Même interface que le lien (photo, import, km automatiques, PDF), ouverte avec le compte de l'appli.
export async function mountNotesFraisMoi(container, user) {
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  let id = null;
  try {
    const s = await getDocs(query(collection(db, LIENS), where("interne", "==", true)));
    id = s.docs.find(d => d.data().actif !== false)?.id || null;
    if (!id) {
      id = crypto.getRandomValues(new Uint32Array(3)).reduce((t, x) => t + x.toString(36), "").slice(0, 16);
      await setDoc(doc(db, LIENS, id), { label: "Appli SMM (interne)", interne: true, actif: true, creeLe: serverTimestamp(), creePar: user?.nom || user?.email || "" });
    }
  } catch (e) { container.innerHTML = `<div class="form-card" style="color:var(--red)">❌ ${esc(e.message)}<br><small>Les règles Firestore « notes de frais » ne sont pas encore publiées.</small></div>`; return; }
  if (!document.contains(container)) return;
  container.innerHTML = `<iframe src="notes-frais-guest.html?l=${encodeURIComponent(id)}" title="Ma note de frais" style="width:100%;height:calc(100vh - 170px);min-height:560px;border:0;border-radius:14px;background:#f4f1ea" allow="camera; clipboard-write"></iframe>`;
}

// ---------- Paramètres : les liens ----------
let liens = [], unsubLiens = null, zeendoc = {};
export function mountNotesFraisParametres(container, user) {
  const qui = user?.nom || user?.email || "";
  const dessiner = () => {
    if (!document.contains(container)) return;
    const l = [...liens].sort((a, b) => ms(b.creeLe) - ms(a.creeLe));
    container.innerHTML = `<div class="stack">
      <form class="form-card" id="nf-zeendoc">
        <h3 style="margin-top:0">✉️ Adresses Zeendoc par association</h3>
        <p class="hint">Après la clôture, la note (PDF CG01 + justificatifs) est préparée en mail vers l'adresse Zeendoc de l'association du salarié.</p>
        ${["ECOLE", "ARMONIA", "AGROPOLIS"].map(a => `<label>${a}<input type="email" name="${a}" value="${esc(zeendoc[a] || "")}" placeholder="adresse de dépôt Zeendoc"></label>`).join("")}
        <button class="add-btn">💾 Enregistrer les adresses</button>
      </form>
      <div class="form-card">
        <h3 style="margin-top:0">🔗 Créer un lien « Notes de frais »</h3>
        <p class="hint">Les personnes ouvrent le lien (sans compte), indiquent nom et prénom à la première connexion, puis ajoutent déplacements et tickets. L'appli calcule les km, l'IA lit les tickets, et le PDF CG01 est prêt pour Zeendoc. Un même lien peut servir à tout le monde (ex. collé dans SharePoint) ou à un groupe de test.</p>
        <form id="nf-form" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
          <label style="flex:1;min-width:220px">Nom du lien<input name="label" required placeholder="ex. SharePoint — tous les salariés, ou Test services généraux"></label>
          <label style="display:flex;gap:6px;align-items:center;font-weight:600"><input type="checkbox" name="test" style="width:auto"> 🧪 Lien d'essai (ex. pour la compta : PDF marqué « ESSAI », pas d'envoi Zeendoc)</label>
          <button class="add-btn">➕ Créer le lien</button>
        </form>
      </div>
      ${l.length ? l.map(x => `<div class="form-card" style="${x.actif === false ? "opacity:.6" : ""}">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><b style="flex:1">${esc(x.label)}${x.test ? ` <span class="tag" style="background:var(--red)">🧪 Essai</span>` : ""}${x.interne ? ` <span class="tag">Appli</span>` : ""}</b><small>${x.actif === false ? "⛔ coupé" : "✅ actif"}</small></div>
        <code style="display:block;margin:6px 0;word-break:break-all">${esc(urlLien(x.id))}</code>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="nav-btn" data-copie="${x.id}">📋 Copier le lien</button>
          <button type="button" class="nav-btn" data-mail="${x.id}">✉️ Envoyer à plusieurs personnes</button>
          <a class="nav-btn" href="${esc(urlLien(x.id))}" target="_blank" rel="noopener">↗ Ouvrir</a>
          <button type="button" class="nav-btn" data-actif="${x.id}">${x.actif === false ? "▶ Réactiver" : "⛔ Couper"}</button>
        </div>
        <div data-zone-mail="${x.id}" hidden style="margin-top:10px">
          <label>Adresses mail (une par ligne, ou séparées par ; ou ,)<textarea data-adresses="${x.id}" rows="3" placeholder="prenom.nom@etablieres.fr"></textarea></label>
          <button type="button" class="add-btn" data-preparer="${x.id}">✉️ Préparer le mail</button>
        </div>
      </div>`).join("") : `<p class="hint">Aucun lien pour l'instant.</p>`}
    </div>`;
    container.querySelector("#nf-zeendoc").addEventListener("submit", async (e) => {
      e.preventDefault(); const f = new FormData(e.target);
      const v = Object.fromEntries(["ECOLE", "ARMONIA", "AGROPOLIS"].map(a => [a, String(f.get(a) || "").trim()]));
      try { await setDoc(doc(db, "notes-frais-config", "zeendoc"), { ...v, majLe: Date.now(), majPar: qui }); zeendoc = v; window.toast?.("✓ Adresses Zeendoc enregistrées"); }
      catch (err) { alert("Enregistrement impossible : " + (err?.message || err)); }
    });
    container.querySelector("#nf-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const id = crypto.getRandomValues(new Uint32Array(3)).reduce((t, x) => t + x.toString(36), "").slice(0, 16);
      try { const fd = new FormData(e.target); await setDoc(doc(db, LIENS, id), { label: String(fd.get("label")).trim(), actif: true, ...(fd.get("test") ? { test: true } : {}), creeLe: serverTimestamp(), creePar: qui }); window.toast?.("🔗 Lien créé"); }
      catch (err) { alert("Création impossible : " + (err?.message || err) + "\n(Règles Firestore « liens-notefrais » publiées ?)"); }
    });
    container.querySelectorAll("[data-copie]").forEach(b => b.addEventListener("click", async () => { try { await navigator.clipboard.writeText(urlLien(b.dataset.copie)); b.textContent = "✓ Copié"; } catch { prompt("Copie ce lien :", urlLien(b.dataset.copie)); } }));
    container.querySelectorAll("[data-actif]").forEach(b => b.addEventListener("click", async () => { const x = liens.find(y => y.id === b.dataset.actif); if (x) await updateDoc(doc(db, LIENS, x.id), { actif: x.actif === false }); }));
    container.querySelectorAll("[data-mail]").forEach(b => b.addEventListener("click", () => { const z = container.querySelector(`[data-zone-mail="${b.dataset.mail}"]`); z.hidden = !z.hidden; }));
    container.querySelectorAll("[data-preparer]").forEach(b => b.addEventListener("click", () => {
      const x = liens.find(y => y.id === b.dataset.preparer); if (!x) return;
      const adresses = container.querySelector(`[data-adresses="${x.id}"]`).value.split(/[\s;,]+/).map(s => s.trim()).filter(s => /@/.test(s));
      ouvrirMailPresta({
        a: adresses.join("; "),
        objet: "Notes de frais de déplacements — Groupe Établières",
        etiquette: "NOTES DE FRAIS", titre: "Vos notes de frais en ligne",
        intro: "vous pouvez désormais faire vos notes de frais de déplacements (formulaire CG01) directement depuis votre téléphone ou votre ordinateur.",
        pastilles: ["Kilomètres calculés automatiquement", "Tickets lus par l'IA", "PDF pour Zeendoc"],
        bouton: "Faire ma note de frais", url: urlLien(x.id),
        sms: `Groupe Établières – Notes de frais.\nVotre accès : ${urlLien(x.id)}`,
        etapes: ["Ouvrez le lien (gardez ce mail, il sert chaque mois).", "Première fois : indiquez vos nom, prénom, association et adresse de départ.", "Ajoutez vos déplacements et vos tickets (photo ou PDF).", "Générez le PDF et envoyez-le dans Zeendoc."],
        signature: qui || "Service Maintenance et Entretien",
      });
    }));
  };
  getDoc(doc(db, "notes-frais-config", "zeendoc")).then(c => { zeendoc = c.exists() ? c.data() : {}; dessiner(); }).catch(() => {});
  unsubLiens?.(); unsubLiens = onSnapshot(collection(db, LIENS), (s) => { liens = s.docs.map(d => ({ id: d.id, ...d.data() })); dessiner(); },
    (e) => { container.innerHTML = `<div class="form-card" style="color:var(--red)">❌ ${esc(e.message)}<br><small>Règles Firestore « notes de frais » à publier.</small></div>`; });
  container.innerHTML = `<div class="hint">Chargement…</div>`;
}

// ---------- Notes reçues ----------
const st = { mois: new Date().toISOString().slice(0, 7), ouvert: null };
export async function mountNotesFraisRecues(container) {
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  let profils = [], trajets = [], tickets = [], notes = [];
  try {
    const [p, t, k, n] = await Promise.all([
      getDocs(collection(db, "notes-frais-profils")),
      getDocs(query(collection(db, "notes-frais-trajets"), where("mois", "==", st.mois))),
      getDocs(query(collection(db, "notes-frais-tickets"), where("mois", "==", st.mois))),
      getDocs(query(collection(db, "notes-frais-notes"), where("mois", "==", st.mois))),
    ]);
    profils = p.docs.map(d => ({ id: d.id, ...d.data() }));
    trajets = t.docs.map(d => ({ id: d.id, ...d.data() }));
    tickets = k.docs.map(d => ({ id: d.id, ...d.data() }));
    notes = n.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) { container.innerHTML = `<div class="form-card" style="color:var(--red)">❌ ${esc(e.message)}<br><small>Règles Firestore « notes de frais » à publier.</small></div>`; return; }
  await retrouverAutresDeposants(tickets);
  if (!document.contains(container)) return;
  const prof = (uid) => profils.find(x => x.uid === uid) || {};
  const lignes = notes.map(n => { const tr = trajets.filter(x => x.noteId === n.id), tk = tickets.filter(x => x.noteId === n.id); return { n, p: prof(n.uid), tr, tk, t: n.statut === "cloturee" ? n : totaux(tr, tk) }; })
    .sort((a, b) => (a.n.statut === b.n.statut ? 0 : a.n.statut === "cloturee" ? -1 : 1) || nomPrenom(a.p).localeCompare(nomPrenom(b.p), "fr"));
  const closes = lignes.filter(l => l.n.statut === "cloturee" && !l.n.test);
  const somme = closes.reduce((s, l) => s + (l.n.total || 0), 0), kms = closes.reduce((s, l) => s + (l.n.km || 0), 0);
  container.innerHTML = `<div class="stack">
    <div class="form-card" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <b>📅 Mois</b><input type="month" id="nf-mois" value="${st.mois}" style="max-width:180px">
      <span class="hint" style="flex:1">${closes.length} note${closes.length > 1 ? "s" : ""} clôturée${closes.length > 1 ? "s" : ""} · ${kms} km · <b>${euros(somme)}</b>${lignes.length - closes.length ? ` · ${lignes.length - closes.length} en cours ou d'essai` : ""}</span>
      <span class="hint">${profils.length} inscrit${profils.length > 1 ? "s" : ""}</span>
    </div>
    ${lignes.length ? lignes.map(({ n, p, tr, tk, t }) => { const ouvert = st.ouvert === n.id; const nbAl = tk.reduce((s, k) => s + alertesTicket(k, { trajets: tr, tickets: tk, mois: n.mois, nomDe: (u) => nomPrenom(prof(u)) || "un autre salarié" }).length, 0); return `<div class="form-card">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <div style="flex:1;min-width:220px"><b>${esc(nomPrenom(p.nom ? p : n.profil || n))}</b> <small class="hint">${esc((n.profil || p).association || "")}</small>
          ${n.statut === "cloturee" ? `<span class="tag" style="background:var(--teal)">✓ Clôturée le ${new Date(n.le).toLocaleDateString("fr-FR")}</span>` : `<span class="tag" style="background:#b7791f">⏳ En cours</span>`}${n.test ? ` <span class="tag" style="background:var(--red)">🧪 Essai</span>` : ""}${nbAl ? ` <span class="tag" style="background:var(--red)">⚠️ ${nbAl} à vérifier</span>` : ""}<br>
          <small>🚗 ${tr.length} déplacement${tr.length > 1 ? "s" : ""} · ${t.km || 0} km (${euros(t.indemnites)}) · 🧾 ${tk.length} ticket${tk.length > 1 ? "s" : ""} (${euros(t.frais)}) · <b>${euros(t.total)}</b></small></div>
        <button type="button" class="nav-btn" data-detail="${esc(n.id)}">${ouvert ? "▲ Masquer" : "▼ Détail"}</button>
        <button type="button" class="add-btn" data-pdf="${esc(n.id)}">📄 PDF</button>
      </div>
      ${ouvert ? `<div style="margin-top:10px;font-size:13px">
        ${[...tr].sort((a, b) => String(a.date).localeCompare(String(b.date))).map(x => `<div style="border-top:1px solid var(--border);padding:6px 0">${x.vehicule === "service" ? "🚐" : "🚗"} <b>${frDate(x.date)}</b> · ${esc(x.depart?.label)} → ${esc(x.arrivee?.label)} · <b>${x.km} km</b> ${x.allerRetour ? "A/R" : "aller"}${x.vehicule === "service" ? " · véhicule de service" : ""} · ${esc(x.nature)} <button type="button" class="nav-btn" data-sup="notes-frais-trajets/${esc(x.id)}" style="font-size:11px;padding:2px 8px;color:var(--red)">🗑 Supprimer</button></div>`).join("")}
        ${tk.map(k => `<div style="border-top:1px solid var(--border);padding:6px 0;display:flex;gap:8px;align-items:center">${imgSure(k.data) ? `<a href="#" data-voir="${esc(k.id)}"><img src="${imgSure(k.data)}" alt="" style="width:46px;height:46px;object-fit:cover;border-radius:6px"></a>` : ""}<span>${ICONES_TICKET[k.type] || "🧾"} <b>${esc(TYPES_TICKET[k.type] || "Frais")}</b> · ${frDate(k.date)}${k.heure ? ` à ${esc(k.heure)}` : ""} · <b>${euros(k.montant)}</b> · ${esc([k.commercant, k.libelle].filter(Boolean).join(" — "))}${k.ia ? " <small>✨ IA</small>" : k.manuel ? ' <small style="color:var(--red);font-weight:700">✍️ saisi à la main</small>' : ` <small style="color:var(--red)">non lu${k.iaErreur ? ` : ${esc(k.iaErreur)}` : ""}</small>${k.iaNavigateur ? `<br><small class="hint">Navigateur : ${esc(k.iaNavigateur)}</small>` : ""}`}${k.prisLe ? `<br><small class="hint">📷 ${k.prisSource === "import" ? "fichier joint" : "photo prise"} le ${new Date(k.prisLe).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}</small>` : ""}${alertesTicket(k, { trajets: tr, tickets: tk, mois: n.mois, nomDe: (u) => nomPrenom(prof(u)) || "un autre salarié" }).map(x => `<br><small style="color:var(--red);font-weight:700">⚠️ ${esc(x)}</small>`).join("")}</span><button type="button" class="nav-btn" data-sup="notes-frais-tickets/${esc(k.id)}" style="font-size:11px;padding:2px 8px;color:var(--red);margin-left:auto">🗑</button></div>`).join("")}
        ${!tr.length && !tk.length ? `<p class="hint">Note vide.</p>` : ""}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;border-top:1px solid var(--border);padding-top:10px">
          ${n.statut === "cloturee" ? `<button type="button" class="nav-btn" data-rouvrir="${esc(n.id)}">↩️ Rouvrir la note (le salarié pourra la corriger)</button>` : ""}
          <button type="button" class="nav-btn" data-sup-note="${esc(n.id)}" style="color:var(--red)">🗑 Supprimer toute la note</button>
        </div>
      </div>` : ""}
    </div>`; }).join("") : `<p class="hint">Aucune note de frais pour ${esc(nomMois(st.mois))}.</p>`}
  </div>`;
  container.querySelector("#nf-mois").addEventListener("change", (e) => { if (e.target.value) { st.mois = e.target.value; mountNotesFraisRecues(container); } });
  container.querySelectorAll("[data-detail]").forEach(b => b.addEventListener("click", () => { st.ouvert = st.ouvert === b.dataset.detail ? null : b.dataset.detail; mountNotesFraisRecues(container); }));
  container.querySelectorAll("[data-voir]").forEach(a => a.addEventListener("click", (e) => { e.preventDefault(); const k = tickets.find(x => x.id === a.dataset.voir); const w = window.open(); if (w && k) w.document.write(`<title>Ticket</title><body style="margin:0;background:#222"><img src="${imgSure(k.data)}" style="max-width:100%">`); }));
  // Administration : suppression d'un déplacement / ticket, réouverture ou suppression d'une note.
  container.querySelectorAll("[data-sup]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("Supprimer définitivement cet élément de la note ?")) return;
    try { await deleteDoc(doc(db, ...b.dataset.sup.split("/"))); await recalculerDoublons().catch(() => {}); mountNotesFraisRecues(container); } catch (e) { alert("Suppression impossible : " + (e?.message || e)); }
  }));
  container.querySelectorAll("[data-rouvrir]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("Rouvrir cette note ? Elle repasse « en cours » : le salarié pourra la modifier puis la valider à nouveau.")) return;
    try { await updateDoc(doc(db, "notes-frais-notes", b.dataset.rouvrir), { statut: "brouillon", rouverteLe: Date.now() }); mountNotesFraisRecues(container); } catch (e) { alert("Impossible : " + (e?.message || e)); }
  }));
  container.querySelectorAll("[data-sup-note]").forEach(b => b.addEventListener("click", async () => {
    const l = lignes.find(y => y.n.id === b.dataset.supNote); if (!l) return;
    if (!confirm(`Supprimer définitivement la note de ${nomPrenom(l.p.nom ? l.p : l.n.profil || l.n)} (${nomMois(l.n.mois)}) avec ses ${l.tr.length} déplacement(s) et ${l.tk.length} ticket(s) ?\n\nCette suppression ne peut pas être annulée.`)) return;
    try {
      await Promise.all([...l.tr.map(x => deleteDoc(doc(db, "notes-frais-trajets", x.id))), ...l.tk.map(x => deleteDoc(doc(db, "notes-frais-tickets", x.id)))]);
      await deleteDoc(doc(db, "notes-frais-notes", l.n.id)); await recalculerDoublons().catch(() => {}); st.ouvert = null; mountNotesFraisRecues(container);
    } catch (e) { alert("Suppression impossible : " + (e?.message || e)); }
  }));
  container.querySelectorAll("[data-pdf]").forEach(b => b.addEventListener("click", async () => {
    const l = lignes.find(y => y.n.id === b.dataset.pdf); if (!l) return;
    const lib = b.textContent; b.disabled = true; b.textContent = "⏳ PDF…";
    try { await livrerPdf(await genererPdf({ profil: { ...l.p, ...(l.n.profil || {}) }, mois: l.n.mois, trajets: l.tr, tickets: l.tk, signature: l.p.signature, test: !!l.n.test, rib: l.p.rib || [] })); }
    catch (e) { alert("PDF impossible : " + (e?.message || e)); }
    finally { b.disabled = false; b.textContent = lib; }
  }));
}

// ---------- Tableau de bord (compta) ----------
const tb = { periode: "mois", mois: new Date().toISOString().slice(0, 7), annee: String(new Date().getFullYear()) };
export async function mountNotesFraisTableau(container) {
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  const moisListe = tb.periode === "mois" ? [tb.mois] : Array.from({ length: 12 }, (_, i) => `${tb.annee}-${String(i + 1).padStart(2, "0")}`);
  let notes = [], tickets = [], profils = [];
  try {
    const [n, p] = await Promise.all([
      getDocs(query(collection(db, "notes-frais-notes"), where("statut", "==", "cloturee"))),
      getDocs(collection(db, "notes-frais-profils")),
    ]);
    notes = n.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => !x.test && moisListe.includes(x.mois));
    profils = p.docs.map(d => ({ id: d.id, ...d.data() }));
    if (tb.periode === "mois") { const k = await getDocs(query(collection(db, "notes-frais-tickets"), where("mois", "==", tb.mois))); tickets = k.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => notes.some(n => n.id === x.noteId)); }
  } catch (e) { container.innerHTML = `<div class="form-card" style="color:var(--red)">❌ ${esc(e.message)}</div>`; return; }
  await retrouverAutresDeposants(tickets);
  if (!document.contains(container)) return;
  const som = (l, k) => Math.round(l.reduce((s, x) => s + (Number(x[k]) || 0), 0) * 100) / 100;
  const asso = (x) => String(x.profil?.association || x.association || "—").toUpperCase();
  const parAsso = ["ECOLE", "ARMONIA", "AGROPOLIS"].map(a => { const l = notes.filter(x => asso(x) === a); return { a, n: l.length, km: som(l, "km"), ind: som(l, "indemnites"), frais: som(l, "frais"), total: som(l, "total") }; });
  const alertes = tickets.filter(k => k.doublonDe || k.doublonAutre || (k.date && !k.date.startsWith(k.mois)));
  const nomDe = (uid) => nomPrenom(profils.find(p => p.uid === uid) || {});
  const tuile = (lib, val, sous = "") => `<div class="form-card" style="margin:0;text-align:center"><small class="hint">${lib}</small><div style="font-size:22px;font-weight:800">${val}</div>${sous ? `<small class="hint">${sous}</small>` : ""}</div>`;
  container.innerHTML = `<div class="stack">
    <div class="form-card" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <select id="tb-per" style="max-width:150px"><option value="mois" ${tb.periode === "mois" ? "selected" : ""}>Par mois</option><option value="annee" ${tb.periode === "annee" ? "selected" : ""}>Par année</option></select>
      ${tb.periode === "mois" ? `<input type="month" id="tb-mois" value="${tb.mois}" style="max-width:180px">` : `<input type="number" id="tb-annee" value="${tb.annee}" min="2025" max="2100" style="max-width:110px">`}
      <span class="hint" style="flex:1">Notes clôturées uniquement (hors essais)</span>
      <button type="button" class="nav-btn" id="tb-csv">⬇️ Export Excel (CSV)</button>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px">
      ${tuile("Notes clôturées", notes.length, `${new Set(notes.map(x => x.uid)).size} personne(s)`)}
      ${tuile("Total à rembourser", euros(som(notes, "total")))}
      ${tuile("Indemnités km", euros(som(notes, "indemnites")), `${som(notes, "km")} km`)}
      ${tuile("Frais annexes", euros(som(notes, "frais")), "tickets")}
    </div>
    <div class="form-card"><h3 style="margin-top:0">Par association</h3>
      <table style="width:100%;border-collapse:collapse;font-size:14px"><thead><tr style="text-align:left"><th>Association</th><th>Notes</th><th>Km</th><th>Indemnités</th><th>Frais</th><th>Total</th></tr></thead>
      <tbody>${parAsso.map(r => `<tr style="border-top:1px solid var(--border)"><td><b>${r.a}</b></td><td>${r.n}</td><td>${r.km}</td><td>${euros(r.ind)}</td><td>${euros(r.frais)}</td><td><b>${euros(r.total)}</b></td></tr>`).join("")}</tbody></table>
    </div>
    ${tb.periode === "mois" ? `<div class="form-card"><h3 style="margin-top:0">⚠️ Tickets à vérifier (${alertes.length})</h3>
      ${alertes.length ? alertes.map(k => `<div style="border-top:1px solid var(--border);padding:6px 0;font-size:13px"><b>${esc(nomDe(k.uid))}</b> · ${esc(TYPES_TICKET[k.type] || "Frais")} ${euros(k.montant)} du ${frDate(k.date)} — <span style="color:var(--red)">${esc([k.doublonDe ? "même justificatif déjà envoyé" : "", k.doublonAutre ? `déjà déposé par ${k.doublonAutreUid ? nomDe(k.doublonAutreUid) : "un autre salarié"}${k.doublonAutreLe ? ` le ${new Date(k.doublonAutreLe).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}` : "", k.date && !k.date.startsWith(k.mois) ? "hors du mois" : ""].filter(Boolean).join(" ; "))}</span></div>`).join("") : `<p class="hint">Aucun ticket signalé.</p>`}</div>` : ""}
  </div>`;
  container.querySelector("#tb-per").addEventListener("change", (e) => { tb.periode = e.target.value; mountNotesFraisTableau(container); });
  container.querySelector("#tb-mois")?.addEventListener("change", (e) => { if (e.target.value) { tb.mois = e.target.value; mountNotesFraisTableau(container); } });
  container.querySelector("#tb-annee")?.addEventListener("change", (e) => { if (e.target.value) { tb.annee = e.target.value; mountNotesFraisTableau(container); } });
  container.querySelector("#tb-csv").addEventListener("click", () => {
    const n2 = (v) => String(Math.round((Number(v) || 0) * 100) / 100).replace(".", ",");
    const lignes = [["Mois", "Nom", "Prénom", "Association", "Clôturée le", "Km", "Indemnités km", "Frais annexes", "Total"], ...notes.sort((a, b) => String(a.mois).localeCompare(String(b.mois))).map(x => [x.mois, String(x.profil?.nom || x.nom || "").toUpperCase(), x.profil?.prenom || x.prenom || "", asso(x), new Date(x.le).toLocaleDateString("fr-FR"), x.km || 0, n2(x.indemnites), n2(x.frais), n2(x.total)])];
    const csv = "\ufeff" + lignes.map(l => l.map(v => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `Notes de frais ${tb.periode === "mois" ? tb.mois : tb.annee}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  });
}


// Recalcule le registre anti-doublon à partir des tickets qui existent encore (Super Admin / admin) :
// supprime les traces de tickets effacés et retire l'alerte « déjà déposé » des tickets qui n'ont plus de double.
export async function recalculerDoublons() {
  const [k, e] = await Promise.all([getDocs(collection(db, "notes-frais-tickets")), getDocs(collection(db, "notes-frais-empreintes"))]);
  const tickets = k.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.creeLe || 0) - (b.creeLe || 0));
  const premier = new Map(), cles = new Map();
  for (const t of tickets) { const c = await clesRegistre(t); cles.set(t.id, c); c.forEach(x => { if (!premier.has(x)) premier.set(x, t); }); }
  let nettoyees = 0, corriges = 0;
  for (const d of e.docs) {
    const p = premier.get(d.id);
    try {
      if (!p) { await deleteDoc(d.ref); nettoyees++; }
      else if (d.data().uid !== p.uid) await setDoc(d.ref, { uid: p.uid, le: p.creeLe || Date.now() });
    } catch { }
  }
  for (const t of tickets) {
    const c = cles.get(t.id) || [];
    const autre = c.map(x => premier.get(x)).find(p => p && p.id !== t.id && p.uid !== t.uid);
    const meme = t.empreinte && tickets.find(x => x.id !== t.id && x.uid === t.uid && x.empreinte === t.empreinte && (x.creeLe || 0) < (t.creeLe || 0));
    const maj = {};
    if (t.doublonAutre && !autre) Object.assign(maj, { doublonAutre: false, doublonAutreUid: null, doublonAutreLe: null });
    if (t.doublonDe && !meme) maj.doublonDe = "";
    if (Object.keys(maj).length) { try { await updateDoc(doc(db, "notes-frais-tickets", t.id), maj); corriges++; } catch { } }
  }
  return { nettoyees, corriges };
}

// =================== Super Admin : tous les tickets et déplacements, suppression en masse (nettoyage des essais) ===================
// Supprimer un ticket libère aussi ses empreintes du registre des doublons (si elles viennent de ce salarié),
// pour qu'un vrai ticket déposé ensuite ne soit pas signalé « déjà déposé » à cause d'un essai.
export async function mountNotesFraisNettoyage(container) {
  const st = container.__nett || (container.__nett = { qui: "", quoi: "notes", filtre: "tous", sel: new Set() });
  container.innerHTML = `<div class="hint">Chargement de tous les tickets…</div>`;
  let profils = [], tickets = [], trajets = [], notes = [];
  try {
    const [p, k, t, n] = await Promise.all(["notes-frais-profils", "notes-frais-tickets", "notes-frais-trajets", "notes-frais-notes"].map(c => getDocs(collection(db, c))));
    [profils, tickets, trajets, notes] = [p, k, t, n].map(r => r.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch (e) { container.innerHTML = `<div class="form-card" style="color:var(--red)">❌ ${esc(e.message)}</div>`; return; }
  if (!document.contains(container)) return;
  const nom = (uid) => nomPrenom(profils.find(x => x.uid === uid) || {}) || "(sans profil)";
  const noteDe = (x) => notes.find(n => n.id === x.noteId);
  const etat = (x) => { if (st.quoi === "notes") return x.test ? "essai" : x.statut === "cloturee" ? "cloturee" : "brouillon"; const n = noteDe(x); return !n ? "orpheline" : n.test ? "essai" : n.statut === "cloturee" ? "cloturee" : "brouillon"; };
  const ETATS = { orpheline: "note supprimée", essai: "note d'essai", cloturee: "note clôturée", brouillon: "note en cours" };
  const liste = (st.quoi === "tickets" ? tickets : st.quoi === "notes" ? notes : trajets)
    .filter(x => (!st.qui || x.uid === st.qui) && (st.filtre === "tous" || etat(x) === st.filtre))
    .sort((a, b) => (b.creeLe || 0) - (a.creeLe || 0) || String(b.date).localeCompare(String(a.date)));
  [...st.sel].forEach(id => { if (!liste.some(x => x.id === id)) st.sel.delete(id); });
  const deposants = [...new Set([...tickets, ...trajets, ...notes].map(x => x.uid))].sort((a, b) => nom(a).localeCompare(nom(b), "fr"));
  const ligne = (x) => st.quoi === "notes"
    ? `<span style="font-size:22px">${x.test ? "🧪" : x.statut === "cloturee" ? "✅" : "📝"}</span><span><b>${esc(nom(x.uid))}</b> · note de ${esc(nomMois(x.mois))}${x.total != null && x.statut === "cloturee" ? ` · <b>${euros(x.total)}</b>` : ""}<br><small class="hint">${esc(ETATS[etat(x)])} · ${tickets.filter(k => k.noteId === x.id).length} ticket(s), ${trajets.filter(t => t.noteId === x.id).length} déplacement(s)${x.creeLe ? ` · créée le ${new Date(x.creeLe).toLocaleDateString("fr-FR")}` : ""}</small></span>`
    : st.quoi === "tickets"
    ? `${imgSure(x.data) ? `<img src="${imgSure(x.data)}" alt="" style="width:40px;height:40px;object-fit:cover;border-radius:6px">` : `<span style="font-size:22px">${ICONES_TICKET[x.type] || "🧾"}</span>`}<span><b>${esc(nom(x.uid))}</b> · ${esc(TYPES_TICKET[x.type] || "Frais")} · ${frDate(x.date)}${x.heure ? ` ${esc(x.heure)}` : ""} · <b>${euros(x.montant)}</b>${x.commercant ? ` · ${esc(x.commercant)}` : ""}<br><small class="hint">${esc(ETATS[etat(x)])}${noteDe(x) ? ` (${esc(nomMois(noteDe(x).mois))})` : ""}${x.creeLe ? ` · déposé le ${new Date(x.creeLe).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}${x.ia ? "" : x.manuel ? " · saisi à la main" : " · non lu"}</small></span>`
    : `<span style="font-size:22px">${x.vehicule === "service" ? "🚐" : "🚗"}</span><span><b>${esc(nom(x.uid))}</b> · ${frDate(x.date)} · <b>${x.km} km</b> ${x.allerRetour ? "A/R" : "aller"}<br><small class="hint">${esc(x.depart?.label)} → ${esc(x.arrivee?.label)} · ${esc(ETATS[etat(x)])}</small></span>`;
  const nbEssais = notes.filter(n => n.test).length;
  container.innerHTML = `<div class="stack">
    <div class="form-card">
      <h3 style="margin:0 0 6px">🧹 Toutes les notes, tickets et déplacements</h3>
      <p class="hint" style="margin:0 0 10px">Réservé au Super Admin. Supprimer un ticket libère aussi son empreinte anti-doublon : un vrai ticket identique ne sera plus signalé à cause d'un essai.</p>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        <select id="nt-quoi"><option value="notes" ${st.quoi === "notes" ? "selected" : ""}>Notes entières (${notes.length})</option><option value="tickets" ${st.quoi === "tickets" ? "selected" : ""}>Tickets seuls (${tickets.length})</option><option value="trajets" ${st.quoi === "trajets" ? "selected" : ""}>Déplacements seuls (${trajets.length})</option></select>
        <select id="nt-qui"><option value="">Tous les salariés</option>${deposants.map(u => `<option value="${esc(u)}" ${st.qui === u ? "selected" : ""}>${esc(nom(u))}</option>`).join("")}</select>
        <select id="nt-filtre">${(st.quoi === "notes" ? [["tous", "Toutes les notes"], ["essai", "Notes d'essai"], ["brouillon", "Notes en cours"], ["cloturee", "Notes clôturées"]] : [["tous", "Toutes les notes"], ["essai", "Notes d'essai"], ["brouillon", "Notes en cours"], ["cloturee", "Notes clôturées"], ["orpheline", "Note supprimée"]]).map(([v, l]) => `<option value="${v}" ${st.filtre === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      </div>
    </div>
    <div class="form-card">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
        <label style="display:flex;gap:6px;align-items:center;margin:0"><input type="checkbox" id="nt-tout" ${liste.length && st.sel.size === liste.length ? "checked" : ""}> Tout sélectionner (${liste.length})</label>
        <button type="button" class="nav-btn" id="nt-sup" style="margin-left:auto;color:var(--red)" ${st.sel.size ? "" : "disabled"}>🗑 Supprimer la sélection (${st.sel.size})</button>
      </div>
      ${liste.length ? liste.map(x => `<label style="display:flex;gap:8px;align-items:center;border-top:1px solid var(--border);padding:6px 0;margin:0;font-weight:400"><input type="checkbox" data-sel="${esc(x.id)}" ${st.sel.has(x.id) ? "checked" : ""}>${ligne(x)}</label>`).join("") : `<p class="hint">Rien à afficher.</p>`}
    </div>
    <div class="form-card"><b>Contrôle des doublons</b><p class="hint" style="margin:4px 0 8px">Efface les traces des tickets supprimés et retire l'alerte « déjà déposé / déjà envoyé » des tickets qui n'ont plus de double.</p><button type="button" class="nav-btn" id="nt-recalc">🔄 Recalculer les doublons</button></div>
    ${nbEssais ? `<div class="form-card"><b>Notes d'essai : ${nbEssais}</b><p class="hint" style="margin:4px 0 8px">Supprime d'un coup toutes les notes faites avec un lien d'essai, avec leurs tickets et déplacements.</p><button type="button" class="nav-btn" id="nt-essais" style="color:var(--red)">🗑 Supprimer toutes les notes d'essai</button></div>` : ""}
  </div>`;
  const relancer = () => mountNotesFraisNettoyage(container);
  container.querySelector("#nt-quoi").addEventListener("change", e => { st.quoi = e.target.value; st.sel.clear(); relancer(); });
  container.querySelector("#nt-qui").addEventListener("change", e => { st.qui = e.target.value; st.sel.clear(); relancer(); });
  container.querySelector("#nt-filtre").addEventListener("change", e => { st.filtre = e.target.value; st.sel.clear(); relancer(); });
  container.querySelector("#nt-tout").addEventListener("change", e => { st.sel = new Set(e.target.checked ? liste.map(x => x.id) : []); relancer(); });
  container.querySelectorAll("[data-sel]").forEach(c => c.addEventListener("change", () => { c.checked ? st.sel.add(c.dataset.sel) : st.sel.delete(c.dataset.sel); relancer(); }));
  async function liberer(k) {
    const cles = [];
    if (k.empreinte) cles.push("f" + k.empreinte);
    if (k.date && k.heure && k.montant) cles.push("t" + await empreinte(`${k.type}|${k.date}|${k.heure}|${Number(k.montant).toFixed(2)}`));
    for (const c of cles) { try { const r = await getDoc(doc(db, "notes-frais-empreintes", c)); if (r.exists() && r.data().uid === k.uid) await deleteDoc(r.ref); } catch { } }
  }
  async function supprimer(ids, coll) {
    let ok = 0;
    for (const id of ids) {
      try { if (coll === "notes-frais-tickets") { const k = tickets.find(x => x.id === id); if (k) await liberer(k); } await deleteDoc(doc(db, coll, id)); ok++; } catch (e) { console.warn(e); }
    }
    return ok;
  }
  container.querySelector("#nt-sup").addEventListener("click", async (e) => {
    const n = st.sel.size; if (!n) return;
    if (!confirm(`Supprimer définitivement ${n} ${st.quoi === "tickets" ? "ticket(s)" : st.quoi === "notes" ? "note(s) avec leurs tickets et déplacements" : "déplacement(s)"} ? Impossible d'annuler.`)) return;
    e.target.disabled = true; e.target.textContent = "Suppression…";
    let ok;
    if (st.quoi === "notes") {
      const ids = [...st.sel];
      await supprimer(tickets.filter(k => ids.includes(k.noteId)).map(k => k.id), "notes-frais-tickets");
      await supprimer(trajets.filter(t => ids.includes(t.noteId)).map(t => t.id), "notes-frais-trajets");
      ok = await supprimer(ids, "notes-frais-notes");
    } else ok = await supprimer([...st.sel], st.quoi === "tickets" ? "notes-frais-tickets" : "notes-frais-trajets");
    await recalculerDoublons().catch(() => {});
    st.sel.clear(); if (ok < n) alert(`${n - ok} élément(s) n'ont pas pu être supprimés.`); relancer();
  });
  container.querySelector("#nt-recalc").addEventListener("click", async (e) => {
    e.target.disabled = true; e.target.textContent = "Recalcul…";
    try { const r = await recalculerDoublons(); alert(`Terminé : ${r.nettoyees} trace(s) de tickets supprimés effacée(s), ${r.corriges} ticket(s) corrigé(s).`); } catch (x) { alert("Impossible : " + (x?.message || x)); }
    relancer();
  });
  container.querySelector("#nt-essais")?.addEventListener("click", async (e) => {
    const ess = notes.filter(n => n.test);
    const tk = tickets.filter(x => ess.some(n => n.id === x.noteId)), tr = trajets.filter(x => ess.some(n => n.id === x.noteId));
    if (!confirm(`Supprimer définitivement ${ess.length} note(s) d'essai, ${tk.length} ticket(s) et ${tr.length} déplacement(s) ? Impossible d'annuler.`)) return;
    e.target.disabled = true; e.target.textContent = "Suppression…";
    await supprimer(tk.map(x => x.id), "notes-frais-tickets");
    await supprimer(tr.map(x => x.id), "notes-frais-trajets");
    await supprimer(ess.map(x => x.id), "notes-frais-notes");
    await recalculerDoublons().catch(() => {});
    relancer();
  });
}
