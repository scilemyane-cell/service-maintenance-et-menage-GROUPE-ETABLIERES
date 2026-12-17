// acces-presence.js
// « Qui utilise ce lien ? » pour les liens sans compte (prestataires, fiches
// ménage, relevés de compteurs). Chaque page invitée ajoute une ligne dans le
// journal « connexions » (seule écriture permise à un compte anonyme : sa
// propre ligne), puis un signe de vie toutes les 5 min tant que la page reste
// affichée, et une ligne par fiche de site ouverte. Le gestionnaire voit
// ensuite, par lien : les personnes, leur appareil, leurs visites, ce qu'elles
// ont ouvert, et qui est en ligne en ce moment. Lecture : Super Admin.
import { db, auth } from "./firebase-init.js";
import { collection, addDoc, serverTimestamp, query, where, limit, getDocs } from "./firestore-compte.js";

const EN_LIGNE_MS = 7 * 60 * 1000;   // dernier signe de vie < 7 min = en ligne
const BATTEMENT_MS = 5 * 60 * 1000;
const DUREE_MAX_MS = 3 * 3600 * 1000; // pas de signe de vie au-delà de 3 h sur la même page

function appareil() {
  const ua = navigator.userAgent || "";
  const type = /iPad|Tablet/i.test(ua) ? "Tablette" : /Mobi|Android|iPhone/i.test(ua) ? "Téléphone" : "Ordinateur";
  const nav = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Autre";
  const os = /Windows/.test(ua) ? "Windows" : /iPhone|iPad|iOS/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return { type, nav, os };
}
// Identifiant de l'appareil (même personne = même appareil d'une visite à l'autre).
export function idAppareil() {
  try { let v = localStorage.getItem("smm-appareil-id"); if (!v) { v = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); localStorage.setItem("smm-appareil-id", v); } return v; }
  catch { return "?"; }
}

let actuel = null, minuterie = null, debut = 0;
async function ecrire(evenement, extra = {}) {
  const u = auth.currentUser; if (!u || !actuel) return;
  const a = appareil(), p = actuel;
  const nomComplet = [p.prenom, p.nom].filter(Boolean).join(" ") || p.libelle || "Invité";
  await addDoc(collection(db, "connexions"), {
    uid: u.uid, email: "", role: "invite-lien",
    nom: `${nomComplet}${p.societe ? ` (${p.societe})` : ""} · lien`,
    lien: p.lien, lienType: p.type || "", prenom: p.prenom || "", nomFamille: p.nom || "", societe: p.societe || "",
    evenement, appareilId: idAppareil(), at: serverTimestamp(),
    appareil: a.type, navigateur: a.nav, systeme: a.os, ...extra,
  });
}

// À appeler par la page invitée une fois la personne identifiée (ou pas, pour la lecture seule).
export function signalerPresence({ lien, type = "", prenom = "", nom = "", societe = "", libelle = "", apercu = false }) {
  if (!lien || apercu) return;
  const meme = actuel && actuel.lien === lien && actuel.prenom === prenom && actuel.nom === nom;
  actuel = { lien, type, prenom, nom, societe, libelle };
  if (meme) return;
  debut = Date.now();
  ecrire("ouverture").catch(e => console.warn("presence:", e));
  if (minuterie) return;
  const battre = () => { if (actuel && document.visibilityState === "visible" && Date.now() - debut < DUREE_MAX_MS) ecrire("actif").catch(() => {}); };
  minuterie = setInterval(battre, BATTEMENT_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { debut = Math.max(debut, Date.now() - DUREE_MAX_MS + BATTEMENT_MS); battre(); } });
}
// Une fiche / un site ouvert (attend au plus 0,8 s pour ne pas freiner l'ouverture).
export function signalerConsultation(quoi) {
  if (!actuel) return Promise.resolve();
  return Promise.race([ecrire("consultation", { consulte: String(quoi || "").slice(0, 120) }).catch(() => {}), new Promise(ok => setTimeout(ok, 800))]);
}

// ————— Côté gestionnaire —————
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const quand = (d) => {
  if (!d) return "—";
  const m = Math.round((Date.now() - d.getTime()) / 60000);
  if (m < 1) return "à l'instant"; if (m < 60) return `il y a ${m} min`;
  const auj = new Date().toDateString() === d.toDateString();
  return `${auj ? "aujourd'hui" : d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })} à ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
};

export async function lirePresence(lien) {
  const snap = await getDocs(query(collection(db, "connexions"), where("lien", "==", lien), limit(1500)));
  const l = []; snap.forEach(d => { const x = d.data(); l.push({ ...x, date: x.at?.toDate ? x.at.toDate() : new Date() }); });
  l.sort((a, b) => b.date - a.date);
  // Une personne = même nom + prénom (sinon même appareil).
  const pers = new Map();
  l.forEach(x => {
    const cle = (x.prenom || x.nomFamille) ? `${String(x.prenom).toLowerCase().trim()}|${String(x.nomFamille).toLowerCase().trim()}` : `app|${x.appareilId}`;
    const p = pers.get(cle) || { prenom: x.prenom, nom: x.nomFamille, societe: x.societe, derniere: x.date, premiere: x.date, visites: 0, appareils: new Set(), appareilIds: new Set(), consultes: [] };
    if (x.date > p.derniere) p.derniere = x.date; if (x.date < p.premiere) p.premiere = x.date;
    if (x.evenement === "ouverture") p.visites++;
    p.appareils.add(`${x.appareil || "?"}${x.systeme ? " " + x.systeme : ""}`);
    if (x.appareilId) p.appareilIds.add(x.appareilId);
    if (x.evenement === "consultation" && x.consulte && p.consultes.length < 40) p.consultes.push({ quoi: x.consulte, date: x.date });
    pers.set(cle, p);
  });
  return [...pers.values()].map(p => ({ ...p, visites: Math.max(1, p.visites), enLigne: Date.now() - p.derniere.getTime() < EN_LIGNE_MS })).sort((a, b) => (b.enLigne - a.enLigne) || (b.derniere - a.derniere));
}

// Retirer une personne d'un lien : ses appareils devront redonner un nom à la
// prochaine ouverture. On note l'heure de retrait par appareil dans l'invitation ;
// la page invitée compare cette heure à la date où le nom a été saisi.
export async function retirerUtilisateur(lien, appareilIds) {
  const ids = [...appareilIds].filter(Boolean); if (!ids.length) return;
  const { getInvitation, updateInvitation } = await import("./invitations-data.js");
  const inv = await getInvitation(lien);
  const rev = { ...(inv?.identitesRevoquees || {}) }, t = Date.now();
  ids.forEach(id => { rev[id] = t; });
  await updateInvitation(lien, { identitesRevoquees: rev });
}

// Côté page invitée : ce nom (saisi à l'instant `identite.le`) a-t-il été retiré
// depuis ? Si oui, on efface le nom et on le redemande.
export function identiteRetiree(invitation, identite) {
  if (!invitation?.identitesRevoquees || !identite) return false;
  const t = invitation.identitesRevoquees[idAppareil()];
  return !!t && (!identite.le || identite.le < t);
}

export async function ouvrirQuiUtilise(lien, titre = "") {
  const fond = document.createElement("div");
  fond.className = "na-fond";
  fond.innerHTML = `<div class="na-boite qu-boite" role="dialog" aria-label="Qui utilise ce lien"><div class="na-tete"><b>👥 Qui utilise ce lien${titre ? ` · ${esc(titre)}` : ""}</b><button type="button" class="nav-btn" data-x>✕</button></div><div class="qu-corps"><p class="hint">Chargement…</p></div></div>`;
  document.body.appendChild(fond);
  const fermer = () => { fond.remove(); clearInterval(t); document.removeEventListener("keydown", echap); };
  const echap = (e) => { if (e.key === "Escape") fermer(); };
  document.addEventListener("keydown", echap);
  fond.addEventListener("click", (e) => { if (e.target === fond || e.target.closest("[data-x]")) fermer(); });
  const corps = fond.querySelector(".qu-corps");
  async function charger() {
    try {
      const l = await lirePresence(lien);
      const n = l.filter(p => p.enLigne).length;
      corps.innerHTML = !l.length
        ? `<div class="qu-vide">Personne n'a encore ouvert ce lien depuis la mise à jour.<br><small>Les visites sont comptées à partir de maintenant.</small></div>`
        : `<div class="qu-resume"><span class="qu-pastille ${n ? "on" : ""}"></span><b>${n ? `${n} personne${n > 1 ? "s" : ""} en ligne en ce moment` : "Personne en ligne en ce moment"}</b><span class="hint">· ${l.length} personne${l.length > 1 ? "s" : ""} au total</span></div>
          ${l.map((p, i) => `<div class="qu-pers ${p.enLigne ? "on" : ""}">
            <div class="qu-l1"><span class="qu-pastille ${p.enLigne ? "on" : ""}"></span><b>${esc([p.prenom, p.nom].filter(Boolean).join(" ") || "Sans nom (lecture seule)")}</b>${p.societe ? `<span class="qu-soc">${esc(p.societe)}</span>` : ""}<span class="qu-etat">${p.enLigne ? "🟢 En ligne" : `Vu ${quand(p.derniere)}`}</span>${p.appareilIds.size ? `<button class="qu-retirer" data-retirer="${i}" title="Retirer ce nom">🗑️ Retirer</button>` : ""}</div>
            <div class="hint">${p.visites} visite${p.visites > 1 ? "s" : ""} · première le ${p.premiere.toLocaleDateString("fr-FR")} · ${esc([...p.appareils].join(", "))}</div>
            ${p.consultes.length ? `<details class="qu-cons"><summary>📄 ${p.consultes.length} fiche${p.consultes.length > 1 ? "s" : ""} ouverte${p.consultes.length > 1 ? "s" : ""}</summary>${p.consultes.map(c => `<div><span>${esc(c.quoi)}</span><small>${quand(c.date)}</small></div>`).join("")}</details>` : ""}
          </div>`).join("")}
          <p class="hint" style="margin-top:10px">« En ligne » = page ouverte il y a moins de 7 minutes. Un nom différent sur le même lien = une autre personne : si le lien circule trop, coupe-le et crée un accès par personne.</p>`;
      corps.querySelectorAll("[data-retirer]").forEach(b => b.addEventListener("click", async () => {
        const p = l[+b.dataset.retirer], nom = [p.prenom, p.nom].filter(Boolean).join(" ") || "cette personne";
        if (!confirm(`Retirer « ${nom} » de ce lien ?\n\nÀ sa prochaine ouverture, elle devra redonner son prénom et son nom. Son travail déjà enregistré n'est pas supprimé.`)) return;
        b.disabled = true; b.textContent = "⏳…";
        try { await retirerUtilisateur(lien, p.appareilIds); window.toast?.(`${nom} retiré·e`); await charger(); }
        catch (e) { alert("Impossible de retirer : " + (e.message || e)); b.disabled = false; b.textContent = "🗑️ Retirer"; }
      }));
    } catch (e) {
      corps.innerHTML = `<div class="qu-vide">Impossible de lire les visites : ${esc(e.message || e)}<br><small>Seul le Super Administrateur peut voir qui utilise les liens.</small></div>`;
    }
  }
  await charger();
  const t = setInterval(() => document.body.contains(fond) && charger(), 60000);
}

// Bouton « 👥 Qui l'utilise » (data-qui="CODE" data-qui-titre="…"), branché une fois pour toute l'appli.
let branche = false;
export function brancherQuiUtilise() {
  if (branche) return; branche = true;
  document.addEventListener("click", (e) => { const b = e.target.closest?.("[data-qui]"); if (!b) return; e.preventDefault(); ouvrirQuiUtilise(b.dataset.qui, b.dataset.quiTitre || ""); });
}
