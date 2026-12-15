import { esc, addDays, dateKey, fmtShort, isPlausibleDate } from "./astreinte-logic.js";
import { ouvrirMailPresta } from "./mail-presta.js";
import { watchSitesDossiers } from "./site-dossier-data.js";
import { listerCodesPourSite } from "./masterlock-data.js";
import { setInvitationInfos } from "./invitations-data.js";
import { watchSites, saveSites } from "./sites-data.js";
import { watchUsers, updateUser, createUserProfile, preparerCompteEnAttente } from "./users-data.js";
import { watchInvitations, createInvitation, setInvitationActive, deleteInvitation, createLienAgent } from "./invitations-data.js";
import { watchAccess, setDispositifAccess } from "./access-data.js";
import { watchDispositifSettings, setDispositifHeures, heuresEnabled, templateFor, setDispositifTemplate, setDispositifChamps } from "./dispositif-settings-data.js";
import { watchAssociations, saveAssociations } from "./associations-data.js";
import { roleLabel } from "./auth.js";
import { watchPeople } from "./firestore-data.js";
import { watchCoordonnees, saveCoordonnee } from "./coordonnees-data.js";
import { firebaseConfig } from "./firebase-config.js";
import { auth, db } from "./firebase-init.js";
import { collection, getDocs } from "./firestore-compte.js";
import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, createUserWithEmailAndPassword, signOut, sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

const ALL_DAYS = ["LUN", "MAR", "MER", "JEU", "VEN"];
const ROLES = ["super_admin", "admin", "n1", "technicien", "menage", "mi_temps", "direction"];
const MENAGE_ROLES = ["menage", "mi_temps"];

function siteDispositif(site) { return site.dispositif || "Dispositif MNA"; }

let unsubs = [];
function cleanup() { unsubs.forEach(u => u()); unsubs = []; }

function randomPassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  let pwd = "";
  for (let i = 0; i < 10; i++) pwd += chars[Math.floor(Math.random() * chars.length)];
  return pwd;
}

// Accès par défaut à la création d'un compte "cas par cas" — sans cela,
// un technicien ou un agent tout juste créé arrivait sur un accueil vide
// (aucune tuile) et il fallait tout régler à la main. Ajustables ensuite
// dans "Gérer l'accès" (ouvert automatiquement après la création).
const ACCES_PAR_DEFAUT = {
  technicien: { astreinte: "write", sites: "read", compteurs: "write", masterlock: "read", "suivi-demandes": "write", stock: "write" },
  menage: { "stock-menage": "write", sites: "read" },
  mi_temps: { sites: "read" },
  direction: { statistiques: "read", previsionnel: "read", "suivi-demandes": "read", sites: "read", "planning-individuel": "read" },
};
function profilInitial(nom, role, email) {
  const profil = { nom, role, email };
  if (ACCES_PAR_DEFAUT[role]) profil.permissions = { ...ACCES_PAR_DEFAUT[role] };
  if (role === "menage") profil.stockMenageZones = [];
  return profil;
}

// Enregistre un champ modifié dans le tableau et le signale visuellement
// (auparavant, un refus des règles Firestore passait inaperçu et il
// fallait aller corriger dans la console Firebase).
async function enregistrerChamp(el, uid, champs) {
  try {
    await updateUser(uid, champs);
    if (el) { el.style.outline = "2px solid var(--teal)"; setTimeout(() => { el.style.outline = ""; }, 1200); }
    return true;
  } catch (e) {
    console.error("updateUser:", e);
    if (el) el.style.outline = "2px solid var(--red)";
    const msg = e.code === "permission-denied" ? "Modification refusée : ton rôle ne permet pas de modifier ce compte." : "Échec de l'enregistrement : " + (e.message || e);
    window.toast ? window.toast("❌ " + msg) : alert(msg);
  }
}

async function createUserAccount(email, password, nom, role, avecAccesDefaut = true) {
  // Email en minuscules et sans espace, nom sans espace en trop : évite les comptes
  // introuvables à la connexion ou mal rattachés (à corriger ensuite dans la console Firebase).
  email = String(email || "").trim().toLowerCase(); nom = String(nom || "").trim().replace(/\s+/g, " ");
  const profil = avecAccesDefaut ? profilInitial(nom, role, email) : { nom, role, email };
  const secondaryApp = initializeApp(firebaseConfig, "secondary-" + Date.now());
  const secondaryAuth = getAuth(secondaryApp);
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
    try {
      await createUserProfile(cred.user.uid, profil);
    } catch (e) {
      // L'accès est créé mais pas le profil (réseau, droits…) : au lieu de laisser un compte
      // « fantôme » à réparer dans Firebase, le profil est préparé et se rattachera tout seul
      // à la première connexion de la personne.
      console.error("profil:", e);
      await preparerCompteEnAttente(email, profil);
      window.toast?.("⚠ Profil enregistré en attente : il sera rattaché à sa première connexion.");
    }
    await signOut(secondaryAuth).catch(() => {});
    return cred.user.uid;
  } finally {
    await deleteApp(secondaryApp);
  }
}

// =================================================================
// ADMINISTRATION GLOBALE — Utilisateurs
// =================================================================
let usersState = { users: [], accesOuvertPour: null, dernierResultat: "", personnes: [], astreinteActive: {}, coordonnees: {} };
// Le message de résultat de "Créer le compte" (identifiants à transmettre)
// est conservé dans l'état : sinon le rafraîchissement automatique de la
// liste des comptes, déclenché par la création elle-même, l'effaçait aussitôt.
function afficherResultat(_ancienneBoite, html) {
  usersState.dernierResultat = html;
  const boite = document.getElementById("nu-result");
  if (boite) boite.innerHTML = html;
}
let newUserForm = { email: "", password: "", nom: "", role: "menage" };
let currentUser = null;
let dispositifsPourOnglets = []; // dispositifs MNA distincts, ajoutés dynamiquement à la liste des onglets bonus (ex. "Daoud Mahdi")

export function mountUtilisateurs(container, user) {
  cleanup();
  currentUser = user;
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  unsubs.push(watchUsers((u) => { usersState.users = u; renderUtilisateurs(container); }));
  unsubs.push(watchPeople((p) => {
    usersState.personnes = [...new Set([...(p.n1 || []), ...(p.n2 || [])])].sort((a, b) => a.localeCompare(b, "fr"));
    usersState.astreinteActive = p.astreinteActive || {};
    renderUtilisateurs(container);
  }));
  unsubs.push(watchCoordonnees((c) => { usersState.coordonnees = c || {}; renderUtilisateurs(container); }));
  unsubs.push(watchSites((sites) => {
    dispositifsPourOnglets = [...new Set(sites.map(siteDispositif))].sort();
    renderUtilisateurs(container);
  }));
}

// Un Admin (pas Super Admin) ne peut ni attribuer, ni modifier un compte
// Admin/Super Admin — seul un Super Admin le peut. Protège contre une
// rétrogradation accidentelle ou une auto-promotion.
function rolesAssignablesPar(user) {
  if (user?.role === "super_admin") return ROLES;
  return ROLES.filter(r => r !== "super_admin" && r !== "admin");
}
function peutModifierRoleDe(user, targetRole) {
  if (user?.role === "super_admin") return true;
  return targetRole !== "super_admin" && targetRole !== "admin";
}

// Tuiles gérées au cas par cas, par utilisateur, pour les rôles de terrain
// (technicien/menage/mi_temps) via le tableau de bord d'accès ci-dessous —
// volontairement sans "Administration" ni "Suivi des tâches" (Super
// Admin), trop sensibles pour ce mécanisme au cas par cas. Un utilisateur
// sans "permissions" enregistrées (ou avec une tuile absente de l'objet)
// est traité comme "aucun accès" à cette tuile — voir categorySubtabsFor()
// dans app.html, qui est la source de vérité côté affichage.
const TUILES_GEREES = [
  { id: "statistiques", label: "Statistiques" },
  { id: "astreinte", label: "Astreinte" },
  { id: "equipe", label: "Équipe & absences" },
  { id: "sites", label: "Dossiers de site" },
  { id: "compteurs", label: "Relevé compteur" },
  { id: "masterlock", label: "Codes Masterlock" },
  { id: "previsionnel", label: "Prévisionnel Travaux" },
  { id: "planning-individuel", label: "Planning individuel" },
  { id: "suivi-demandes", label: "Suivi des demandes" },
  { id: "logements", label: "Logements Bât. A / B" },
  { id: "stock-menage", label: "Stock Ménage" },
  { id: "stock", label: "Stock maintenance" },
];
const ROLES_ACCES_CAS_PAR_CAS = ["technicien", "menage", "mi_temps"];
const NIVEAUX_ACCES = [
  { value: "none", label: "Aucun accès" },
  { value: "read", label: "Lecture" },
  { value: "write", label: "Modification" },
];

function renderUtilisateurs(container) {
  if (!document.contains(container)) { cleanup(); return; }
  container.innerHTML = `
    <div class="stack">
      <div class="form-card">
        <h3 style="margin:0 0 10px;font-size:14px;color:var(--gold)">Créer un compte</h3>
        <div class="form-grid">
          <label>Email<input type="email" id="nu-email" value="${esc(newUserForm.email)}" placeholder="prenom.nom@etablieres.fr"></label>
          <label>Nom affiché<input id="nu-nom" value="${esc(newUserForm.nom)}" placeholder="ex. Lionel"></label>
          <label>Rôle<select id="nu-role">${rolesAssignablesPar(currentUser).map(r => `<option value="${r}" ${newUserForm.role === r ? 'selected' : ''}>${esc(roleLabel(r))}</option>`).join("")}</select></label>
          <label>Mot de passe<div style="display:flex;gap:6px">
            <input id="nu-password" value="${esc(newUserForm.password)}" placeholder="min. 6 caractères" style="flex:1">
            <button class="nav-btn" id="nu-generate" type="button">🎲</button>
          </div></label>
        </div>
        <button class="add-btn" id="nu-create">➕ Créer le compte</button>
        <div id="nu-result">${usersState.dernierResultat || ""}</div>
      </div>

      <p class="hint">Modifie le nom affiché, l'email ou le rôle de chaque compte existant. Si l'email est vide ci-dessous (comptes créés avant cette mise à jour), renseigne-le manuellement — nécessaire pour "Réinitialiser". "Réinitialiser" envoie un email à la personne pour qu'elle choisisse elle-même un nouveau mot de passe. La suppression d'un compte se fait depuis la console Firebase (voir manuel d'utilisation).</p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Email</th><th>Nom affiché</th><th>Rôle</th><th title="Personne correspondante dans le planning d'astreinte (Astreinte → Coordonnées)">Dans le planning</th><th>Zones Stock Ménage</th><th>Accès aux tuiles</th><th>Mot de passe</th></tr></thead>
          <tbody>
            ${usersState.users.length === 0 ? `<tr><td colspan="7" class="empty-row">Aucun utilisateur.</td></tr>` :
              usersState.users.map(u => `
                <tr>
                  <td><input data-user-email="${u.uid}" value="${esc(u.email || '')}" placeholder="email manquant — à renseigner" style="min-width:200px${!u.email ? ';border-color:var(--red)' : ''}"></td>
                  <td><input data-user-nom="${u.uid}" value="${esc(u.nom || '')}" style="min-width:160px"></td>
                  <td>${peutModifierRoleDe(currentUser, u.role)
                    ? `<select data-user-role="${u.uid}">${rolesAssignablesPar(currentUser).map(r => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${esc(roleLabel(r))}</option>`).join("")}</select>`
                    : `<span title="Seul un Super Admin peut modifier ce rôle">🔒 ${esc(roleLabel(u.role))}</span>`}</td>
                  <td>${(() => {
                    const lie = Object.entries(usersState.coordonnees).find(([, c]) => c && c.uid === u.uid)?.[0] || "";
                    return `<select data-user-personne="${u.uid}" style="max-width:170px">
                      <option value="">— non lié —</option>
                      ${usersState.personnes.map(n => `<option value="${esc(n)}" ${n === lie ? "selected" : ""}>${esc(n)}${usersState.astreinteActive[n] === false ? " (hors astreinte)" : ""}</option>`).join("")}
                    </select>`;
                  })()}</td>
                  <td style="white-space:nowrap;font-size:12px">
                    <label style="margin-right:8px"><input type="checkbox" data-user-zone="${u.uid}:ecole" ${(u.stockMenageZones || []).includes("ecole") ? "checked" : ""}> École</label>
                    <label><input type="checkbox" data-user-zone="${u.uid}:agropolis" ${(u.stockMenageZones || []).includes("agropolis") ? "checked" : ""}> Agropolis</label>
                    <label style="display:block;margin-top:4px" title="Code à 4 chiffres demandé quand la personne ouvre son espace sur le PC partagé de l'atelier">🔒 Code poste <input data-user-codeposte="${u.uid}" type="text" class="poste-code-masque" autocomplete="off" data-lpignore="true" data-1p-ignore data-form-type="other" name="pin-${u.uid}" inputmode="numeric" maxlength="4" placeholder="${u.codePoste ? "••••  (défini)" : "4 chiffres"}" style="width:110px;padding:3px 6px"></label>
                    <label style="display:block;margin-top:4px" title="Compte utilisé par plusieurs techniciens (ex. PC fixe) : chacun choisit son nom dans Suivi des demandes"><input type="checkbox" data-user-poste="${u.uid}" ${u.postePartage ? "checked" : ""}> 🖥️ Poste partagé</label>
                  </td>
                  <td>
                    ${ROLES_ACCES_CAS_PAR_CAS.includes(u.role)
                      ? `<button class="nav-btn" data-toggle-acces="${u.uid}" style="padding:4px 10px;font-size:11px">🔐 ${usersState.accesOuvertPour === u.uid ? "Fermer" : "Gérer l'accès"}</button>`
                      : `<span class="hint" style="font-size:11px">${u.role === "direction" ? "Tout en lecture (sauf Administration)" : `Accès complet (rôle ${esc(roleLabel(u.role))})`}</span>`}
                  </td>
                  <td>
                    <button class="nav-btn" data-reset-pwd="${u.uid}" style="padding:4px 10px;font-size:11px">🔑 Réinitialiser</button>
                    <div data-reset-status="${u.uid}" style="font-size:11px;margin-top:4px"></div>
                  </td>
                </tr>
                ${usersState.accesOuvertPour === u.uid ? `
                <tr>
                  <td colspan="7" style="background:var(--bg-2, rgba(255,255,255,0.03))">
                    <p class="hint" style="margin:0 0 8px">Tuile absente ou sur "Aucun accès" ⇒ ${esc(u.nom || u.email)} ne la voit pas du tout dans l'appli. Sur "Lecture", la tuile "Astreinte" (enregistrer une intervention) est bloquée en écriture ; les autres tuiles ci-dessous ne font pas encore cette distinction Lecture/Modification (la personne peut agir normalement une fois la tuile visible) — demande à Claude d'activer le blocage en écriture sur une tuile précise si besoin.</p>
                    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px 16px">
                      ${TUILES_GEREES.map(t => `
                        <label style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px">
                          <span>${esc(t.label)}</span>
                          <select data-user-permission="${u.uid}:${t.id}" style="font-size:12px">
                            ${NIVEAUX_ACCES.map(n => `<option value="${n.value}" ${((u.permissions || {})[t.id] || "none") === n.value ? "selected" : ""}>${esc(n.label)}</option>`).join("")}
                          </select>
                        </label>
                      `).join("")}
                    </div>
                    ${MENAGE_ROLES.includes(u.role) && dispositifsPourOnglets.length > 0 ? `
                    <p class="hint" style="margin:12px 0 6px">Dispositifs ménage (accès existant, inchangé) :</p>
                    <div style="font-size:12px">
                      ${dispositifsPourOnglets.map(d => `<label style="display:inline-block;margin-right:14px"><input type="checkbox" data-user-onglet="${u.uid}:disp-${d}" ${(u.extraOnglets || []).includes("disp-" + d) ? "checked" : ""}> 🧽 ${esc(d)}</label>`).join("")}
                    </div>` : ""}
                  </td>
                </tr>` : ""}
              `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById("nu-email").addEventListener("input", (e) => { newUserForm.email = e.target.value; });
  document.getElementById("nu-nom").addEventListener("input", (e) => { newUserForm.nom = e.target.value; });
  document.getElementById("nu-role").addEventListener("change", (e) => { newUserForm.role = e.target.value; });
  document.getElementById("nu-password").addEventListener("input", (e) => { newUserForm.password = e.target.value; });
  document.getElementById("nu-generate").addEventListener("click", () => {
    newUserForm.password = randomPassword();
    document.getElementById("nu-password").value = newUserForm.password;
  });
  document.getElementById("nu-create").addEventListener("click", async () => {
    const email = (newUserForm.email || "").trim().toLowerCase(), nom = (newUserForm.nom || "").trim(), { password, role } = newUserForm;
    const resultBox = document.getElementById("nu-result");
    if (!email || !password || !nom) { afficherResultat(resultBox, `<p class="hint" style="color:var(--red)">Email, nom et mot de passe sont obligatoires.</p>`); return; }
    if (password.length < 6) { afficherResultat(resultBox, `<p class="hint" style="color:var(--red)">Le mot de passe doit faire au moins 6 caractères.</p>`); return; }
    afficherResultat(resultBox, `<p class="hint">Création en cours…</p>`);
    try {
      const nouvelUid = await createUserAccount(email, password, nom, role);
      if (ROLES_ACCES_CAS_PAR_CAS.includes(role)) usersState.accesOuvertPour = nouvelUid;
      afficherResultat(resultBox, `
        <div class="form-card" style="margin-top:12px">
          <p class="hint">✓ Compte créé pour <b>${esc(nom)}</b>${ACCES_PAR_DEFAUT[role] ? " avec des accès par défaut (vérifie-les dans « Gérer l'accès », ouvert ci-dessous)" : ""}. Transmets-lui ces identifiants :</p>
          <p style="font-family:ui-monospace,monospace;font-size:13px">Email : ${esc(email)}<br>Mot de passe : ${esc(password)}</p>
        </div>`);
      newUserForm = { email: "", password: "", nom: "", role: "menage" };
    } catch (e) {
      if (e.code === "auth/email-already-in-use") {
        const existant = usersState.users.find(u => (u.email || "").toLowerCase() === email.trim().toLowerCase());
        if (existant) { afficherResultat(resultBox, `<p class="hint" style="color:var(--red)">Ce compte existe déjà dans la liste ci-dessous (${esc(existant.nom || email)}) : modifie-le directement.</p>`); return; }
        // Compte d'accès Firebase existant mais profil appli absent
        // (supprimé, ou créé à la main dans la console) : on prépare le
        // profil, rattaché automatiquement à sa prochaine connexion.
        try {
          await preparerCompteEnAttente(email, profilInitial(nom, role, email.trim()));
          let resetOk = false;
          try { await sendPasswordResetEmail(auth, email.trim()); resetOk = true; } catch { /* sans gravité */ }
          afficherResultat(resultBox, `
            <div class="form-card" style="margin-top:12px">
              <p class="hint">✓ <b>${esc(email)}</b> avait déjà un accès Firebase, mais plus de profil dans l'appli. Le profil <b>${esc(roleLabel(role))}</b> est prêt : il sera rattaché automatiquement à sa prochaine connexion.</p>
              <p class="hint">${resetOk ? "📧 Un email lui a été envoyé pour choisir un nouveau mot de passe (le mot de passe saisi ici n'est pas utilisé)." : "Il se connecte avec son mot de passe habituel (sinon : bouton Réinitialiser une fois son compte apparu)."}</p>
            </div>`);
          newUserForm = { email: "", password: "", nom: "", role: "menage" };
        } catch (e2) {
          afficherResultat(resultBox, `<p class="hint" style="color:var(--red)">Cet email a déjà un accès Firebase et le profil n'a pas pu être préparé : ${esc(e2.code === "permission-denied" ? "règles Firestore à republier (comptes-en-attente)." : (e2.message || e2))}</p>`);
        }
        return;
      }
      const msg = e.code === "auth/email-already-in-use" ? "Cet email est déjà utilisé par un autre compte."
        : e.code === "auth/invalid-email" ? "Adresse email invalide."
        : "Erreur : " + e.message;
      afficherResultat(resultBox, `<p class="hint" style="color:var(--red)">${esc(msg)}</p>`);
    }
  });
  container.querySelectorAll("[data-user-nom]").forEach(inp => {
    inp.addEventListener("change", () => enregistrerChamp(inp, inp.dataset.userNom, { nom: inp.value.trim() }));
  });
  container.querySelectorAll("[data-user-email]").forEach(inp => {
    inp.addEventListener("change", async () => {
      await enregistrerChamp(inp, inp.dataset.userEmail, { email: inp.value.trim() });
      inp.style.borderColor = "";
    });
  });
  // Lien compte ↔ personne du planning (même donnée que la rubrique
  // « Compte de l'appli » de la fiche technicien, dans Coordonnées).
  container.querySelectorAll("[data-user-personne]").forEach(sel => {
    sel.addEventListener("change", async () => {
      const uid = sel.dataset.userPersonne, nom = sel.value;
      try {
        for (const [autre, co] of Object.entries(usersState.coordonnees)) {
          if (co?.uid === uid && autre !== nom) await saveCoordonnee(autre, { ...co, uid: "" });
        }
        if (nom) await saveCoordonnee(nom, { ...(usersState.coordonnees[nom] || {}), uid });
        sel.style.outline = "2px solid var(--teal)"; setTimeout(() => { sel.style.outline = ""; }, 1200);
      } catch (e) {
        console.error("lien planning:", e);
        sel.style.outline = "2px solid var(--red)";
        window.toast ? window.toast("❌ Lien non enregistré : " + (e.message || e)) : alert("Lien non enregistré : " + (e.message || e));
      }
    });
  });
  container.querySelectorAll("[data-user-role]").forEach(sel => {
    sel.addEventListener("change", () => {
      // Nouveau rôle de terrain sans aucun accès réglé : on lui donne les accès par défaut du rôle
      // (sinon la personne arrivait sur un accueil vide).
      const u = usersState.users.find(x => x.uid === sel.dataset.userRole);
      const champs = { role: sel.value };
      if (ACCES_PAR_DEFAUT[sel.value] && !Object.keys(u?.permissions || {}).length) champs.permissions = { ...ACCES_PAR_DEFAUT[sel.value] };
      enregistrerChamp(sel, sel.dataset.userRole, champs).then(ok => ok && window.toast?.("✓ Rôle enregistré — appliqué dès que la personne rouvre ou recharge l'appli"));
    });
  });
  container.querySelectorAll("[data-user-zone]").forEach(cb => {
    cb.addEventListener("change", async () => {
      const [uid, zone] = cb.dataset.userZone.split(":");
      const u = usersState.users.find(x => x.uid === uid);
      const zones = new Set(u?.stockMenageZones || []);
      if (cb.checked) zones.add(zone); else zones.delete(zone);
      await enregistrerChamp(cb.parentElement, uid, { stockMenageZones: [...zones] });
    });
  });
  container.querySelectorAll("[data-user-codeposte]").forEach(inp => {
    inp.addEventListener("change", async () => {
      const v = inp.value.trim(), uid = inp.dataset.userCodeposte;
      if (v && !/^\d{4}$/.test(v)) { window.toast?.("Le code doit faire 4 chiffres"); inp.value = ""; return; }
      const hash = v ? await window.__hashCodePoste?.(uid, v) : "";
      if (v && !hash) { window.toast?.("Recharge l'appli puis recommence"); return; }
      await enregistrerChamp(inp.parentElement, uid, { codePoste: hash || "" });
      inp.value = ""; window.toast?.(v ? "🔒 Code poste enregistré" : "Code poste retiré");
    });
  });
  container.querySelectorAll("[data-user-poste]").forEach(cb => {
    cb.addEventListener("change", async () => {
      await enregistrerChamp(cb.parentElement, cb.dataset.userPoste, { postePartage: cb.checked });
    });
  });
  container.querySelectorAll("[data-user-onglet]").forEach(cb => {
    cb.addEventListener("change", async () => {
      const [uid, ongletId] = cb.dataset.userOnglet.split(":");
      const u = usersState.users.find(x => x.uid === uid);
      const onglets = new Set(u?.extraOnglets || []);
      if (cb.checked) onglets.add(ongletId); else onglets.delete(ongletId);
      await enregistrerChamp(cb.parentElement, uid, { extraOnglets: [...onglets] });
    });
  });
  container.querySelectorAll("[data-toggle-acces]").forEach(btn => {
    btn.addEventListener("click", () => {
      const uid = btn.dataset.toggleAcces;
      usersState.accesOuvertPour = usersState.accesOuvertPour === uid ? null : uid;
      renderUtilisateurs(container);
    });
  });
  container.querySelectorAll("[data-user-permission]").forEach(sel => {
    sel.addEventListener("change", async () => {
      const [uid, tuileId] = sel.dataset.userPermission.split(":");
      await enregistrerChamp(sel, uid, { [`permissions.${tuileId}`]: sel.value });
    });
  });
  container.querySelectorAll("[data-reset-pwd]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const uid = btn.dataset.resetPwd;
      const emailInput = container.querySelector(`[data-user-email="${uid}"]`);
      const email = emailInput ? emailInput.value.trim() : "";
      const statusEl = container.querySelector(`[data-reset-status="${uid}"]`);
      if (!email) { if (statusEl) statusEl.innerHTML = `<span style="color:var(--red)">Renseigne d'abord l'email dans la colonne de gauche.</span>`; return; }
      btn.disabled = true;
      try {
        await sendPasswordResetEmail(auth, email);
        if (statusEl) statusEl.innerHTML = `<span style="color:var(--teal)">✓ Email envoyé</span>`;
      } catch (e) {
        const msg = e.code === "auth/user-not-found" ? "Aucun compte avec cet email." : "Échec : " + (e.message || e);
        if (statusEl) statusEl.innerHTML = `<span style="color:var(--red)">${esc(msg)}</span>`;
      } finally {
        btn.disabled = false;
      }
    });
  });
}

// =================================================================
// ADMINISTRATION GLOBALE — Associations & Sites (pour Interventions)
// =================================================================
let assocState = { associations: [] };

export function mountAssociationsSites(container) {
  cleanup();
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  unsubs.push(watchAssociations((a) => { assocState.associations = JSON.parse(JSON.stringify(a)); renderAssociations(container); }));
}

function renderAssociations(container) {
  container.innerHTML = `
    <div class="stack">
      <p class="hint">Ces associations et leurs sites alimentent le menu déroulant "Site" dans l'onglet Interventions. Cette liste est saisie ici manuellement, indépendamment des "Dossiers de site" — utilise le bouton ci-dessous si les deux ont divergé.</p>
      <button class="nav-btn" id="assoc-sync" style="border-color:var(--teal);color:var(--teal)">🔄 Synchroniser les sites depuis les Dossiers de site</button>
      <div id="assoc-sync-status" style="font-size:12px"></div>
      ${assocState.associations.map((assoc, ai) => `
        <div class="form-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px">
            <input data-assoc-nom="${ai}" value="${esc(assoc.nom)}" style="font-weight:700;color:var(--gold);background:var(--panel-alt);border:1px solid var(--border);border-radius:7px;padding:7px 10px;font-size:13px;flex:1">
            <button class="del-btn" data-del-assoc="${ai}">🗑️ Supprimer l'association</button>
          </div>
          <div class="table-wrap" style="border:none">
            <table>
              <thead><tr><th>Site</th><th style="width:140px">Groupe (optionnel)</th><th></th></tr></thead>
              <tbody>
                ${assoc.sites.map((site, si) => `
                  <tr>
                    <td><input data-site-nom="${ai}-${si}" value="${esc(site.nom)}" style="width:100%"></td>
                    <td><input data-site-groupe="${ai}-${si}" value="${esc(site.groupe || '')}" placeholder="ex. MNA" style="width:100%"></td>
                    <td><button class="del-btn" data-del-site="${ai}-${si}">🗑️</button></td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
          <button class="nav-btn" data-add-site="${ai}" style="margin-top:10px">➕ Ajouter un site</button>
        </div>
      `).join("")}
      <button class="nav-btn" id="assoc-add">➕ Ajouter une association</button>
      <button class="add-btn" id="assoc-save">💾 Enregistrer</button>
    </div>
  `;

  container.querySelectorAll("[data-assoc-nom]").forEach(inp => {
    inp.addEventListener("input", () => { assocState.associations[inp.dataset.assocNom].nom = inp.value; });
  });
  container.querySelectorAll("[data-site-nom]").forEach(inp => {
    inp.addEventListener("input", () => {
      const [ai, si] = inp.dataset.siteNom.split("-").map(Number);
      assocState.associations[ai].sites[si].nom = inp.value;
    });
  });
  container.querySelectorAll("[data-site-groupe]").forEach(inp => {
    inp.addEventListener("input", () => {
      const [ai, si] = inp.dataset.siteGroupe.split("-").map(Number);
      assocState.associations[ai].sites[si].groupe = inp.value;
    });
  });
  container.querySelectorAll("[data-del-assoc]").forEach(btn => {
    btn.addEventListener("click", () => { assocState.associations.splice(parseInt(btn.dataset.delAssoc, 10), 1); renderAssociations(container); });
  });
  container.querySelectorAll("[data-del-site]").forEach(btn => {
    btn.addEventListener("click", () => {
      const [ai, si] = btn.dataset.delSite.split("-").map(Number);
      assocState.associations[ai].sites.splice(si, 1);
      renderAssociations(container);
    });
  });
  container.querySelectorAll("[data-add-site]").forEach(btn => {
    btn.addEventListener("click", () => {
      assocState.associations[parseInt(btn.dataset.addSite, 10)].sites.push({ nom: "Nouveau site", groupe: "" });
      renderAssociations(container);
    });
  });
  document.getElementById("assoc-add").addEventListener("click", () => {
    assocState.associations.push({ nom: "Nouvelle association", sites: [] });
    renderAssociations(container);
  });
  document.getElementById("assoc-save").addEventListener("click", async () => {
    await saveAssociations(assocState.associations);
  });
  document.getElementById("assoc-sync").addEventListener("click", async () => {
    const statusEl = document.getElementById("assoc-sync-status");
    if (!confirm("Reconstruire la liste des associations/sites à partir des Dossiers de site actuels ? Ça remplacera les noms saisis manuellement ici par les vrais noms des dossiers.")) return;
    statusEl.innerHTML = `<span style="color:var(--text-dim)">⏳ Synchronisation…</span>`;
    try {
      const snap = await getDocs(collection(db, "sites-dossiers"));
      const parAssoc = new Map();
      snap.forEach(d => {
        const data = d.data();
        if (data.supprimeLe || !data.association) return;
        if (!parAssoc.has(data.association)) parAssoc.set(data.association, []);
        parAssoc.get(data.association).push({ nom: data.nom, groupe: data.groupe || "" });
      });
      const nouvellesAssociations = [...parAssoc.entries()].map(([nom, sites]) => ({
        nom, sites: sites.sort((a, b) => (a.nom || "").localeCompare(b.nom || "")),
      }));
      await saveAssociations(nouvellesAssociations);
      assocState.associations = JSON.parse(JSON.stringify(nouvellesAssociations));
      statusEl.innerHTML = `<span style="color:var(--gold)">✓ Synchronisé (${nouvellesAssociations.reduce((s, a) => s + a.sites.length, 0)} sites).</span>`;
      renderAssociations(container);
    } catch (e) {
      statusEl.innerHTML = `<span style="color:var(--red)">❌ ${esc(e.message || String(e))}</span>`;
    }
  });
}

// =================================================================
// ADMINISTRATION GLOBALE — Accès remplaçants (QR code)
// =================================================================
let invState = { sites: [], invitations: [] };
let invForm = { sites: [], label: "", telephone: "", debut: "", fin: "" };

function weekStartOf(date) {
  const offset = (date.getDay() + 6) % 7;
  return addDays(date, -offset);
}

export function mountAccesRemplacants(container, user) {
  cleanup();
  currentUser = user;
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  unsubs.push(watchSites((s) => { invState.sites = s; renderInvites(container, user); }));
  unsubs.push(watchInvitations((i) => { invState.invitations = i.filter(x => x.type !== "agent" && !String(x.type || "").startsWith("compteurs")); renderInvites(container, user); }));
}

const frJ = (iso) => iso ? new Date(iso + "T00:00:00").toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }) : "";
function etatInvitation(inv) {
  const auj = dateKey(new Date());
  if (!inv.active) return ["⛔ Coupé", "var(--panel-alt)", "var(--text-dim)"];
  if (inv.debut && auj < inv.debut) return ["⏳ À venir", "#e3eefc", "#1d4f91"];
  if (inv.fin && auj > inv.fin) return ["⌛ Expiré", "var(--panel-alt)", "var(--text-dim)"];
  return ["✅ Actif", "var(--teal)", "#fff"];
}
const sitesInv = (inv) => (Array.isArray(inv.sites) && inv.sites.length ? inv.sites : [{ id: inv.siteId, name: inv.siteName }]);
const nomCourtSite = (n) => String(n || "").replace(/\s*\([^)]*@[^)]*\)\s*/g, "").replace(/\s+[\w.-]+@[\w.-]+\s*$/, "").replace(/^Maison MNA\s+/i, "").trim();
function texteSms(inv) {
  const nom = String(currentUser?.nom || "").replace(/@.*/, "").trim().toLowerCase().replace(/(^|[\s-])\p{L}/gu, c => c.toUpperCase());
  const qui = nom ? `${nom}, Service Maintenance` : "le Service Maintenance";
  const periode = inv.debut && inv.fin ? `, valable du ${frJ(inv.debut)} au ${frJ(inv.fin)}` : "";
  const noms = sitesInv(inv).map(x => nomCourtSite(x.name)).filter(Boolean);
  const quoi = inv.type === "sites"
    ? `votre accès aux fiches de nos sites (${noms.length} site${noms.length > 1 ? "s" : ""})`
    : `votre accès personnel aux fiches de traçabilité ménage (${noms.slice(0, 4).join(", ")}${noms.length > 4 ? "…" : ""})`;
  return `Bonjour, ici ${qui} du Groupe Établières.\n\nVoici ${quoi}${periode} :\n\n${guestLink(inv.id)}\n\nSi le lien n'est pas cliquable, répondez simplement « OK » à ce SMS : il s'activera aussitôt.`;
}
// Codes boîte à clés des sites de l'accès (onglet Codes Masterlock du dossier de site).
const normSite = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(maison|mna|la|le|les)\b/g, " ").replace(/[^a-z0-9]+/g, " ").replace(/\bst\b/g, "saint").trim();
const sigleSite = (t) => normSite(t).split(" ").filter(Boolean).map(w => w[0]).join("");
function dossierDuSite(dossiers, s) {
  const n = normSite(s.name);
  return dossiers.find(x => normSite(x.nom) === n) || dossiers.find(x => { const m = normSite(x.nom); return n && m && (m.includes(n) || n.includes(m)); })
    || dossiers.find(x => n && n.replace(/ /g, "") === sigleSite(x.nom));
}
const lireDossiers = () => new Promise((ok) => { let u = null, fini = false; u = watchSitesDossiers((l) => { if (fini) return; fini = true; ok(l || []); setTimeout(() => u?.(), 0); }); setTimeout(() => { if (!fini) { fini = true; ok([]); } }, 6000); });
async function codesDesSites(sites) {
  const dossiers = await new Promise((ok) => { let u = null, fini = false; u = watchSitesDossiers((l) => { if (fini) return; fini = true; ok(l || []); setTimeout(() => u?.(), 0); }); setTimeout(() => { if (!fini) { fini = true; ok([]); } }, 6000); });
  const items = [];
  for (const s of sites) {
    const n = normSite(s.name);
    const sigle = (t) => normSite(t).split(" ").filter(Boolean).map(w => w[0]).join(""); // « DR » = Douanier Rousseau
    const d = dossiers.find(x => normSite(x.nom) === n) || dossiers.find(x => { const m = normSite(x.nom); return n && m && (m.includes(n) || n.includes(m)); })
      || dossiers.find(x => n && n.replace(/ /g, "") === sigle(x.nom));
    if (!d) continue;
    const codes = await listerCodesPourSite(d.id).catch(() => []);
    codes.filter(c => c.code).forEach(c => items.push({ texte: `${String(s.name).replace(/^Maison MNA\s+/i, "")} — ${c.nom || "Boîte à clés"} : code ${c.code}${c.notes ? ` (${c.notes})` : ""}` }));
  }
  return items;
}
// ---- ℹ️ Infos pour le prestataire (nouvelles personnes qui ne connaissent pas les lieux) ----
// Préremplies depuis les dossiers de site (adresse) et les Codes Masterlock,
// modifiables, puis copiées DANS l'accès : la page du prestataire les affiche
// sans avoir besoin des autres données de l'appli.
async function editerInfosInvitation(inv) {
  const sites = sitesInv(inv);
  const fond = document.createElement("div");
  fond.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px";
  fond.innerHTML = `<div style="background:var(--card,#fff);color:var(--text,#111);border-radius:14px;max-width:760px;width:100%;max-height:94vh;overflow:auto;padding:16px"><p class="hint">⏳ Chargement des adresses et des codes…</p></div>`;
  document.body.appendChild(fond);
  const dossiers = await lireDossiers();
  const deja = inv.infos || {};
  const parSite = await Promise.all(sites.map(async (st) => {
    const d = dossierDuSite(dossiers, st), prev = deja.sites?.[st.id];
    const codes = prev?.codes ?? (d ? (await listerCodesPourSite(d.id).catch(() => [])).filter(c => c.code).map(c => `${c.nom || "Boîte à clés"} : code ${c.code}${c.notes ? ` (${c.notes})` : ""}`) : []);
    return { id: st.id, name: st.name, adresse: prev?.adresse ?? (d?.adresse || ""), codes: Array.isArray(codes) ? codes.join("\n") : String(codes || ""), consignes: prev?.consignes || "" };
  }));
  let contactMem = {}; try { contactMem = JSON.parse(localStorage.getItem("etablieres-contact-presta") || "{}"); } catch { /* */ }
  const contact = deja.contact || { nom: contactMem.nom || currentUser?.nom || "", tel: contactMem.tel || "" };
  const champ = "width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#ccd);background:var(--bg,#fff);color:inherit;font:inherit";
  fond.firstElementChild.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><b style="flex:1;font-size:17px">ℹ️ Infos pour le prestataire — ${esc(inv.label || "")}</b><button type="button" class="nav-btn" data-fermer>✕</button></div>
    <p class="hint" style="margin:0 0 12px">Affichées en haut de sa page (et dans l'aperçu 👁️). Préremplies avec l'adresse du dossier de site et les Codes Masterlock : vérifie, complète, puis enregistre.</p>
    <label style="display:block;margin-bottom:10px">👋 Mot d'accueil<textarea data-i="message" rows="3" style="${champ}" placeholder="Ex. : Bienvenue ! Merci de commencer par la maison Saint Vincent de Paul. Les produits sont dans le placard de la buanderie.">${esc(deja.message || "")}</textarea></label>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px">
      <label>📞 Contact (nom)<input data-i="contactNom" value="${esc(contact.nom)}" style="${champ}"></label>
      <label>Téléphone<input data-i="contactTel" type="tel" value="${esc(contact.tel)}" placeholder="06…" style="${champ}"></label>
    </div>
    ${parSite.map((p, k) => `<fieldset style="border:1px solid var(--border,#dde);border-radius:10px;padding:10px 12px;margin:0 0 10px">
      <legend style="font-weight:700;padding:0 6px">🏠 ${esc(p.name)}</legend>
      <label style="display:block;margin-bottom:8px">📍 Adresse<input data-s="${k}" data-c="adresse" value="${esc(p.adresse)}" style="${champ}" placeholder="N°, rue, code postal, ville"></label>
      <label style="display:block;margin-bottom:8px">🔑 Boîte(s) à clés — une par ligne<textarea data-s="${k}" data-c="codes" rows="2" style="${champ}">${esc(p.codes)}</textarea></label>
      <label style="display:block">📝 Consignes pour cette maison<textarea data-s="${k}" data-c="consignes" rows="3" style="${champ}" placeholder="Ex. : porte d'entrée côté parking ; produits au 1er étage ; poubelles à sortir le mardi soir ; ne pas entrer dans les chambres fermées…">${esc(p.consignes)}</textarea></label>
    </fieldset>`).join("")}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:6px"><button type="button" class="nav-btn" data-fermer>Annuler</button><button type="button" class="add-btn" data-enreg>💾 Enregistrer</button></div>`;
  const fermer = () => fond.remove();
  fond.querySelectorAll("[data-fermer]").forEach(b => b.onclick = fermer);
  fond.querySelector("[data-enreg]").onclick = async (e) => {
    const v = (sel) => fond.querySelector(sel)?.value.trim() || "";
    const infos = { message: v('[data-i="message"]'), contact: { nom: v('[data-i="contactNom"]'), tel: v('[data-i="contactTel"]') }, sites: {} };
    parSite.forEach((p, k) => {
      const c = (n) => fond.querySelector(`[data-s="${k}"][data-c="${n}"]`).value.trim();
      infos.sites[p.id] = { name: p.name, adresse: c("adresse"), codes: c("codes").split("\n").map(x => x.trim()).filter(Boolean), consignes: c("consignes") };
    });
    e.target.disabled = true; e.target.textContent = "⏳ Enregistrement…";
    try {
      await setInvitationInfos(inv.id, infos);
      try { localStorage.setItem("etablieres-contact-presta", JSON.stringify(infos.contact)); } catch { /* */ }
      window.toast?.("✓ Infos enregistrées — elles s'affichent sur la page du prestataire"); fermer();
    } catch (err) { alert("Non enregistré : " + (err?.message || err)); e.target.disabled = false; e.target.textContent = "💾 Enregistrer"; }
  };
}
// Mail mis en forme (logo, récapitulatif, bouton) pour le prestataire.
// Options de la carte d'accès (mail + image SMS).
async function optionsCarte(inv) {
  if (inv.type === "sites") {
    return {
      objet: `Fiches des sites — Groupe Établières${inv.debut && inv.fin ? ` — du ${frJ(inv.debut)} au ${frJ(inv.fin)}` : ""}`,
      etiquette: "ACCÈS PRESTATAIRE", titre: "Fiches de nos sites",
      intro: `voici votre accès${inv.label ? ` pour ${inv.label}` : ""} aux fiches techniques des sites ci-dessous${inv.debut && inv.fin ? `, valable du ${frJ(inv.debut)} au ${frJ(inv.fin)}` : ""}.`,
      pastilles: sitesInv(inv).map(s => s.name), bouton: "Voir les sites", url: guestLink(inv.id), sms: texteSms(inv), envoi: inv.id,
      etapes: ["Ouvrez le lien sur votre téléphone ou ordinateur.", "À la première ouverture, indiquez vos nom, prénom et société.", "Choisissez le site : sa fiche s'ouvre, sans mot de passe."],
      signature: currentUser?.nom || "Service Maintenance et Entretien",
    };
  }
  const items = await codesDesSites(sitesInv(inv)).catch(() => []);
  return {
    objet: `Accès aux fiches de traçabilité ménage — Groupe Établières`,
    etiquette: "ACCÈS PRESTATAIRE", titre: "Fiches de traçabilité ménage",
    intro: `voici votre accès personnel${inv.label ? ` pour ${inv.label}` : ""}${inv.debut && inv.fin ? `, valable du ${frJ(inv.debut)} au ${frJ(inv.fin)}` : ""}.`,
    pastilles: sitesInv(inv).map(s => String(s.name || "").replace(/^Maison MNA\s+/i, "")),
    cases: { icone: "🔑", libelle: "Codes boîtes à clés", items, vide: "Aucun code de boîte à clés trouvé pour ces sites (onglet Codes Masterlock des dossiers de site)." },
    bouton: "Ouvrir mes fiches", url: guestLink(inv.id), sms: texteSms(inv), envoi: inv.id,
    etapes: ["Ouvrez le lien sur votre téléphone.", "À la première ouverture, indiquez vos nom, prénom et société.", "Remplissez la fiche à chaque passage."],
    signature: currentUser?.nom || "Service Maintenance et Entretien",
  };
}
// Mail mis en forme (logo, récapitulatif, bouton) pour le prestataire.
async function mailInvitation(inv) { ouvrirMailPresta(await optionsCarte(inv)); }
// 📱 SMS sur téléphone : image + texte via le partage (Messages, WhatsApp…). Le numéro est copié pour le coller.
const surTelephone = () => matchMedia("(pointer: coarse)").matches && !!navigator.canShare;
// L'image est préparée d'abord (codes, QR, dessin), puis partagée au tap suivant :
// le partage Android doit suivre immédiatement un appui, sinon il est refusé.
const cartesPretes = {};
function preparerCarte(inv) {
  return cartesPretes[inv.id] ||= (async () => {
    const o = await optionsCarte(inv);
    const t = (o.cases?.items || []).map(i => i.texte).join("\n");
    const { carteCanvas } = await import("./image-presta.js");
    const c = await carteCanvas(t ? { ...o, lignes: [[o.cases.icone, o.cases.libelle, t]] } : o);
    const blob = await new Promise(ok => c.toBlob(ok, "image/png"));
    return new File([blob], "acces-groupe-etablieres.png", { type: "image/png" });
  })().catch(e => { delete cartesPretes[inv.id]; throw e; });
}
async function smsAvecImage(inv, btn) {
  const tel = String(inv.telephone || "").replace(/[^0-9+]/g, "");
  if (!btn.dataset.pret) {
    const avant = btn.textContent; btn.disabled = true; btn.textContent = "⏳ Préparation de l'image…";
    try { await preparerCarte(inv); btn.dataset.pret = "1"; btn.textContent = "✅ Prêt — appuie pour envoyer"; }
    catch (e) { alert("Image impossible : " + (e?.message || e)); btn.textContent = avant; }
    btn.disabled = false; return;
  }
  const fichier = await preparerCarte(inv);
  if (tel) { try { navigator.clipboard.writeText(tel); } catch { /* */ } }
  try { await navigator.share({ files: [fichier], text: texteSms(inv) }); btn.textContent = "✓ Envoyé"; }
  catch (e) { if (e?.name !== "AbortError") alert("Partage impossible : " + (e?.message || e)); }
}

// Ouvert sur le téléphone après scan du QR « Envoyer depuis mon téléphone ».
export async function ouvrirEnvoiTelephone(token, user) {
  currentUser = user;
  const { getInvitation } = await import("./invitations-data.js");
  const inv = await getInvitation(token);
  if (!inv) { alert("Accès introuvable."); return; }
  inv.id = inv.id || token;
  const fond = document.createElement("div");
  fond.style.cssText = "position:fixed;inset:0;background:rgba(15,42,74,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px";
  fond.innerHTML = `<div style="background:#fff;color:#1d2433;border-radius:18px;padding:22px;max-width:420px;width:100%;text-align:center;font-family:inherit">
    <div style="font-size:12px;letter-spacing:2px;color:#c9a227;font-weight:700">ENVOI AU PRESTATAIRE</div>
    <h2 style="margin:6px 0 4px;color:#1f3a5f">${esc(inv.label || "Prestataire")}</h2>
    ${inv.telephone ? `<div style="color:#6b7280;margin-bottom:14px">📱 ${esc(inv.telephone)} <small>(numéro copié, colle-le comme destinataire)</small></div>` : ""}
    <button data-go style="width:100%;background:#2e7d4f;color:#fff;border:0;border-radius:12px;padding:16px;font-size:18px;font-weight:700">📱 Envoyer SMS + image</button>
    <p style="font-size:13px;color:#6b7280;margin:12px 0">Choisis <b>Messages</b> dans le menu de partage : l'image et le texte partent ensemble.</p>
    <button data-x style="background:none;border:1px solid #cfd6e0;border-radius:10px;padding:8px 16px">Fermer</button></div>`;
  document.body.appendChild(fond);
  fond.querySelector("[data-x]").addEventListener("click", () => fond.remove());
  const go = fond.querySelector("[data-go]");
  go.addEventListener("click", () => smsAvecImage(inv, go));
  smsAvecImage(inv, go); // prépare l'image tout de suite ; l'appui suivant l'envoie
}

function renderInvites(container, user) {
  if (!document.contains(container)) { cleanup(); return; }
  const auj = new Date();
  if (!invForm.debut) invForm.debut = dateKey(auj);
  if (!invForm.fin) invForm.fin = dateKey(addDays(auj, 13));
  const parDisp = {}; invState.sites.forEach(s => { const d = s.dispositif || "Dispositif MNA"; (parDisp[d] ||= []).push(s); });
  const actifs = invState.invitations.filter(i => etatInvitation(i)[0].includes("Actif") || etatInvitation(i)[0].includes("venir"));
  const anciens = invState.invitations.filter(i => !actifs.includes(i));
  const nomSite = (n) => String(n || "").replace(/\s*\([^)]*@[^)]*\)\s*/g, "").replace(/\s+[\w.-]+@[\w.-]+\s*$/, "").replace(/^Maison MNA\s+/i, "").trim();
  const ligne = (inv) => { const [lib, bg, fg] = etatInvitation(inv);
    const sites = sitesInv(inv).map(x => nomSite(x.name)).filter(Boolean).sort((x, y) => x.localeCompare(y, "fr"));
    const chip = (n) => `<span class="ac-chip">${esc(n)}</span>`;
    const tel = String(inv.telephone || "").replace(/[^0-9+]/g, "");
    const perm = inv.debut && !inv.fin;
    const periode = perm ? `♾️ Permanent <small>depuis le ${frJ(inv.debut)}</small>` : inv.debut ? `📅 ${frJ(inv.debut)} → ${frJ(inv.fin)}` : `📅 ${(inv.weeks || []).length} sem.`;
    return `<div class="ac-card${inv.active ? "" : " ac-off"}${perm ? "" : " ac-prov"}">
      <div class="ac-head">
        <div class="ac-av">${esc(String(inv.label || "?").trim().slice(0, 2).toUpperCase())}</div>
        <div class="ac-id"><b>${esc(inv.label || "—")}</b>
          <div class="ac-meta">${inv.telephone ? `<span>📱 ${esc(inv.telephone)}</span>` : ""}<span class="ac-type">${inv.type === "sites" ? "🏢 Dossiers de site" : "🧹 Fiches ménage"}</span><span>${periode}</span></div></div>
        <span class="ac-etat" style="background:${bg};color:${fg}">${lib}</span>
      </div>
      <div class="ac-sites"><span class="ac-nb">${sites.length} site${sites.length > 1 ? "s" : ""}</span>${sites.slice(0, 6).map(chip).join("")}${sites.length > 6 ? `<details class="ac-plus"><summary>+ ${sites.length - 6} autres</summary>${sites.slice(6).map(chip).join("")}</details>` : ""}</div>
      <div class="ac-actions">
        <div class="ac-grp">
          ${surTelephone() ? `<button class="ac-btn ac-pri" data-sms-img="${inv.id}">📱 SMS + image</button>` : tel ? `<a class="ac-btn ac-pri" href="sms:${esc(tel)}?&body=${encodeURIComponent(texteSms(inv))}">📱 SMS</a>` : ""}
          <button class="ac-btn ac-pri" data-mail-inv="${inv.id}">✉️ Mail / Image</button>
          <button class="ac-btn" data-copy-sms="${inv.id}">📋 Copier</button>
          <a class="ac-btn" href="${guestLink(inv.id)}?apercu=1" target="_blank" rel="noopener">👁️ Aperçu</a>
        </div>
        <div class="ac-grp">
          ${inv.type === "sites" ? "" : `<button class="ac-btn${inv.infos ? "" : " ac-warn"}" data-infos-inv="${inv.id}">ℹ️ Infos${inv.infos ? " ✓" : ""}</button>`}
${inv.type === "sites" && inv.id.length > 12 ? `<button class="ac-btn ac-warn" data-court-inv="${inv.id}" title="Remplace le lien par un lien court (l'ancien lien ne marchera plus)">✂️ Lien court</button>` : ""}
          <button class="ac-btn" data-modif-inv="${inv.id}">✏️ Modifier</button>
          <button class="ac-btn" data-toggle="${inv.id}" data-active="${inv.active}">${inv.active ? "⛔ Couper" : "↩️ Réactiver"}</button>
          <button class="ac-btn ac-del" data-del-inv="${inv.id}" title="Supprimer">🗑️</button>
        </div>
      </div></div>`; };
  container.innerHTML = `
    <div class="stack">
      <details class="form-card" id="pi-form" ${invState.formOuvert ? "open" : ""}>
        <summary style="cursor:pointer;font-weight:700;font-size:15px">➕ Nouvel accès fiches ménage (MNA / remplaçant)</summary>
        <p class="hint" style="margin:10px 0 12px">Un lien personnel, envoyé par SMS, valable seulement entre deux dates et pour les sites cochés. À la première ouverture, la personne indique ses nom, prénom et société ; son téléphone la reconnaît ensuite et garde ses fiches en cours. Ses fiches t'arrivent « à vérifier » dans Traçabilité.</p>
        <div class="form-grid">
          <label>Société / personne<input id="pi-label" value="${esc(invForm.label)}" placeholder="ex. Société Net Pro"></label>
          <label>Téléphone (pour le SMS)<input id="pi-tel" type="tel" value="${esc(invForm.telephone)}" placeholder="06 12 34 56 78"></label>
          <label>Du<input type="date" id="pi-debut" value="${esc(invForm.debut)}"></label>
          <label>Au (inclus)<input type="date" id="pi-fin" value="${esc(invForm.fin)}"></label>
        </div>
        <div style="margin:12px 0 4px;font-size:12px;color:var(--text-dim)">Sites concernés</div>
        <div class="pi-sites">${Object.entries(parDisp).map(([d, l]) => `<div><b style="font-size:12px;color:var(--text-dim)">${esc(d)}</b><div class="pi-sites-l">${l.map(s => `<label class="pi-site"><input type="checkbox" data-pi-site="${s.id}" ${invForm.sites.includes(s.id) ? "checked" : ""}> ${esc(s.name)}</label>`).join("")}</div></div>`).join("")}</div>
        <button class="add-btn" id="pi-generate" style="margin-top:12px">🔗 Créer l'accès</button>
      </details>
      ${(() => { const inv = invState.invitations.find(i => i.id === invState.dernier); if (!inv) return "";
        const tel = String(inv.telephone || "").replace(/[^0-9+]/g, "");
        return `<div class="form-card" style="border:2px solid var(--teal)"><b>✅ Accès créé pour ${esc(inv.label)}</b><p class="hint" style="margin:4px 0 10px">Envoie-le maintenant :</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap">${surTelephone() ? `<button class="add-btn" data-sms-img="${inv.id}">📱 Envoyer par SMS (avec image)</button>` : tel ? `<a class="add-btn" style="text-decoration:none" href="sms:${esc(tel)}?&body=${encodeURIComponent(texteSms(inv))}">📱 Envoyer par SMS</a>` : ""}<button class="nav-btn" data-mail-inv="${inv.id}">✉️ Mail / 🖼️ Image</button><button class="nav-btn" data-copy-sms="${inv.id}">📋 Copier le message</button></div>
          <p class="hint" style="margin:8px 0 0">Sur ordinateur, le bouton SMS ouvre l'application de messages si elle est reliée à ton téléphone ; sinon copie le message et colle-le dans un SMS.</p></div>`; })()}
      ${(() => { const perm = actifs.filter(i => i.debut && !i.fin), prov = actifs.filter(i => !(i.debut && !i.fin));
        return `<div class="ac-titre">♾️ Accès permanents <span>${perm.length}</span></div>
      <div class="ac-list">${perm.length ? perm.map(ligne).join("") : `<div class="form-card hint">Aucun accès permanent.</div>`}</div>
      <div class="ac-titre" style="margin-top:14px">📅 Accès provisoires <span style="background:#c9a227">${prov.length}</span></div>
      <div class="ac-list">${prov.length ? prov.map(ligne).join("") : `<div class="form-card hint">Aucun accès provisoire en cours.</div>`}</div>`; })()}
      ${anciens.length ? `<details class="form-card"><summary>Accès expirés ou coupés (${anciens.length})</summary><div class="ac-list" style="margin-top:10px">${anciens.map(ligne).join("")}</div></details>` : ""}
    </div>
    <style>.ac-titre{font-weight:700;font-size:15px;margin:6px 2px 0;display:flex;align-items:center;gap:8px}.ac-titre span{background:var(--teal,#14806e);color:#fff;border-radius:99px;font-size:12px;padding:1px 9px}.ac-list{display:flex;flex-direction:column;gap:12px}.ac-card{background:var(--panel,#fff);border:1px solid var(--border);border-radius:14px;padding:14px 16px;box-shadow:0 1px 3px rgba(0,0,0,.05);border-left:4px solid var(--teal,#14806e)}.ac-card.ac-prov{border-left-color:#c9a227}.ac-card.ac-off{border-left-color:#bbb;opacity:.8}.ac-head{display:flex;align-items:center;gap:12px}.ac-av{width:40px;height:40px;border-radius:12px;background:linear-gradient(135deg,#0f2a4a,#1d4e7e);color:#f5b942;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:14px;flex:none}.ac-id{flex:1;min-width:0}.ac-id b{font-size:16px}.ac-meta{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12.5px;color:var(--text-dim);margin-top:2px}.ac-meta small{opacity:.8}.ac-type{font-weight:600}.ac-etat{border-radius:99px;padding:4px 12px;font-size:12px;font-weight:700;white-space:nowrap}.ac-sites{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:12px 0 0}.ac-nb{font-size:12px;font-weight:700;color:var(--text-dim);margin-right:4px}.ac-chip{background:var(--panel-alt,#f2f4f7);border:1px solid var(--border);border-radius:99px;padding:3px 10px;font-size:12px}.ac-plus{display:contents}.ac-plus summary{list-style:none;cursor:pointer;font-size:12px;font-weight:700;color:var(--teal,#14806e);padding:3px 8px}.ac-plus summary::-webkit-details-marker{display:none}.ac-plus[open] summary{display:none}.ac-actions{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-top:12px;padding-top:12px;border-top:1px dashed var(--border)}.ac-grp{display:flex;flex-wrap:wrap;gap:6px}.ac-btn{border:1px solid var(--border);background:var(--panel,#fff);color:inherit;border-radius:9px;padding:6px 12px;font-size:12.5px;font-weight:600;cursor:pointer;text-decoration:none;font-family:inherit}.ac-btn:hover{border-color:var(--teal,#14806e)}.ac-pri{background:#0f2a4a;color:#fff;border-color:#0f2a4a}.ac-pri:hover{background:#1d4e7e}.ac-warn{border-color:#c9a227;background:#fff8e1}.ac-del{color:#b42318}.pi-sites{display:flex;flex-direction:column;gap:8px}.pi-sites-l{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}.pi-site{display:flex;align-items:center;gap:6px;border:1px solid var(--border);border-radius:99px;padding:5px 12px;font-size:13px;cursor:pointer;background:var(--panel-alt)}</style>`;

  document.getElementById("pi-form").addEventListener("toggle", (e) => { invState.formOuvert = e.target.open; });
  document.getElementById("pi-label").addEventListener("input", (e) => { invForm.label = e.target.value; });
  document.getElementById("pi-tel").addEventListener("input", (e) => { invForm.telephone = e.target.value; });
  document.getElementById("pi-debut").addEventListener("input", (e) => { invForm.debut = e.target.value; });
  document.getElementById("pi-fin").addEventListener("input", (e) => { invForm.fin = e.target.value; });
  container.querySelectorAll("[data-pi-site]").forEach(cb => cb.addEventListener("change", () => {
    invForm.sites = cb.checked ? [...new Set([...invForm.sites, cb.dataset.piSite])] : invForm.sites.filter(x => x !== cb.dataset.piSite);
  }));
  document.getElementById("pi-generate").addEventListener("click", async () => {
    if (!invForm.label.trim()) { window.toast("Indique la société ou le nom du prestataire."); return; }
    if (!invForm.sites.length) { window.toast("Coche au moins un site."); return; }
    if (!isPlausibleDate(invForm.debut) || !isPlausibleDate(invForm.fin) || invForm.fin < invForm.debut) { window.toast("Vérifie les dates (la fin doit être après le début)."); return; }
    const sites = invForm.sites.map(id => invState.sites.find(s => s.id === id)).filter(Boolean).map(s => ({ id: s.id, name: s.name }));
    const weeks = []; let cur = weekStartOf(new Date(invForm.debut + "T00:00:00"));
    while (dateKey(cur) <= invForm.fin && weeks.length < 26) { weeks.push(dateKey(cur)); cur = addDays(cur, 7); }
    const token = await createInvitation({ sites, debut: invForm.debut, fin: invForm.fin, weeks, label: invForm.label.trim(), telephone: invForm.telephone.trim(), createdBy: user.uid });
    invForm = { sites: [], label: "", telephone: "", debut: "", fin: "" };
    invState.dernier = token; renderInvites(container, user);
  });
  container.querySelectorAll("[data-sms-img]").forEach(btn => btn.addEventListener("click", () => {
    const inv = invState.invitations.find(i => i.id === btn.dataset.smsImg); if (inv) smsAvecImage(inv, btn);
  }));
  container.querySelectorAll("[data-court-inv]").forEach(btn => btn.addEventListener("click", async () => {
    const inv = invState.invitations.find(i => i.id === btn.dataset.courtInv); if (!inv) return;
    if (!confirm(`Remplacer le lien de ${inv.label || "cet accès"} par un lien court ?\n\nL'ancien lien (déjà envoyé) ne fonctionnera plus : renvoie le nouveau SMS.`)) return;
    btn.disabled = true;
    try { const { raccourcirInvitation } = await import("./invitations-data.js"); invState.dernier = await raccourcirInvitation(inv); }
    catch (e) { alert("Impossible : " + (e.message || e)); btn.disabled = false; }
  }));
  container.querySelectorAll("[data-modif-inv]").forEach(btn => btn.addEventListener("click", async () => {
    const inv = invState.invitations.find(i => i.id === btn.dataset.modifInv); if (!inv) return;
    const { modifierAcces } = await import("./acces-edit.js"); modifierAcces(inv);
  }));
  container.querySelectorAll("[data-infos-inv]").forEach(btn => btn.addEventListener("click", () => {
    const inv = invState.invitations.find(i => i.id === btn.dataset.infosInv); if (inv) editerInfosInvitation(inv);
  }));
  container.querySelectorAll("[data-mail-inv]").forEach(btn => btn.addEventListener("click", () => {
    const inv = invState.invitations.find(i => i.id === btn.dataset.mailInv); if (inv) mailInvitation(inv);
  }));
  container.querySelectorAll("[data-copy-sms]").forEach(btn => btn.addEventListener("click", () => {
    const inv = invState.invitations.find(i => i.id === btn.dataset.copySms); if (!inv) return;
    navigator.clipboard.writeText(texteSms(inv)).then(() => { const o = btn.textContent; btn.textContent = "Copié !"; setTimeout(() => { btn.textContent = o; }, 1500); });
  }));
  container.querySelectorAll("[data-toggle]").forEach(btn => {
    btn.addEventListener("click", async () => { await setInvitationActive(btn.dataset.toggle, btn.dataset.active !== "true"); });
  });
  container.querySelectorAll("[data-del-inv]").forEach(btn => {
    btn.addEventListener("click", async () => { if (confirm("Supprimer définitivement cet accès ? (les fiches déjà remplies sont conservées)")) await deleteInvitation(btn.dataset.delInv); });
  });
}

const lienAgent = (token) => `${location.origin}${location.pathname.startsWith("/beta/") ? "/beta" : ""}/agent.html?acces=${token}`;
const texteLienAgent = (l) => `Bonjour ${l.agentNom || ""}, voici ton accès à l'appli (poubelles et heures), sans mot de passe, valable jusqu'au ${new Date(l.fin + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long" })} : ${lienAgent(l.id)}\nAstuce : ajoute-le à l'écran d'accueil du téléphone.`;
// Lien court …/m/CODE (réécrit vers guest.html ; les anciens liens guest.html?invite= marchent toujours).
function guestLink(token) { return `${location.origin}/m/${token}`; }
function copyLink(token, btn) {
  navigator.clipboard.writeText(guestLink(token)).then(() => {
    const original = btn.textContent;
    btn.textContent = "Copié !";
    setTimeout(() => { btn.textContent = original; }, 1500);
  });
}
async function showResult(token) {
  const box = document.getElementById("pi-result");
  if (!box) return;
  const link = guestLink(token);
  box.innerHTML = `
    <div class="form-card" style="text-align:center">
      <p class="hint" style="margin-bottom:10px">Accès créé — transmets ce lien ou ce QR code au remplaçant :</p>
      <div id="pi-qr" style="display:flex;justify-content:center;margin-bottom:10px"></div>
      <div style="word-break:break-all;font-size:11px;color:var(--text-dim);margin-bottom:10px">${esc(link)}</div>
      <button class="nav-btn" id="pi-copy-new">Copier le lien</button>
    </div>
  `;
  document.getElementById("pi-copy-new").addEventListener("click", (e) => copyLink(token, e.target));
  try {
    const { toCanvas } = await import("https://cdn.jsdelivr.net/npm/qrcode@1.5.3/+esm");
    const canvas = document.createElement("canvas");
    document.getElementById("pi-qr").appendChild(canvas);
    await toCanvas(canvas, link, { width: 180, margin: 1 });
  } catch (e) {
    document.getElementById("pi-qr").innerHTML = `<span class="hint">(QR code indisponible, utilise le lien ci-dessous)</span>`;
  }
}

// =================================================================
// PARAMÈTRES D'UN DISPOSITIF — Fiches (scoped) + Accès (scoped)
// =================================================================
let dpState = { sites: [], users: [], access: {}, settings: {} };
let dpUi = { section: "fiches", editSiteId: null };
let dpNewUserForm = { email: "", password: "", nom: "" };

export function mountParametresDispositif(container, user, dispositif) {
  cleanup();
  dpUi.section = /mahdi|daoud/i.test(dispositif) ? "general" : "fiches";
  dpUi.editSiteId = null;
  container.innerHTML = `<div class="hint">Chargement…</div>`;
  unsubs.push(watchSites((s) => {
    dpState.sites = JSON.parse(JSON.stringify(s));
    const inDisp = dpState.sites.filter(x => siteDispositif(x) === dispositif);
    if (!dpUi.editSiteId) dpUi.editSiteId = inDisp[0]?.id;
    renderParametresDispositif(container, user, dispositif);
  }));
  unsubs.push(watchUsers((u) => { dpState.users = u.filter(x => MENAGE_ROLES.includes(x.role)); renderParametresDispositif(container, user, dispositif); }));
  unsubs.push(watchAccess((a) => { dpState.access = a; renderParametresDispositif(container, user, dispositif); }));
  unsubs.push(watchDispositifSettings((s) => { dpState.settings = s; renderParametresDispositif(container, user, dispositif); }));
  if (/mahdi|daoud/i.test(dispositif)) unsubs.push(watchInvitations((i) => { dpState.liens = i.filter(x => x.type === "agent" && x.dispositif === dispositif); renderParametresDispositif(container, user, dispositif); }));
}

function renderParametresDispositif(container, user, dispositif) {
  if (!document.contains(container)) { cleanup(); return; }
  container.innerHTML = `
    <div class="stack">
      <div class="tabs" style="background:none;border:none;padding:0;margin-bottom:-6px">
        <button class="tab-btn ${dpUi.section === 'general' ? 'active' : ''}" data-dpp-section="general">⚙️ Général</button>
        ${/mahdi|daoud/i.test(dispositif) ? "" : `<button class="tab-btn ${dpUi.section === 'fiches' ? 'active' : ''}" data-dpp-section="fiches">📋 Fiches</button>`}
        <button class="tab-btn ${dpUi.section === 'acces' ? 'active' : ''}" data-dpp-section="acces">🔐 Accès</button>
      </div>
      <div id="dpp-sub"></div>
    </div>
  `;
  container.querySelectorAll("[data-dpp-section]").forEach(btn => {
    btn.addEventListener("click", () => { dpUi.section = btn.dataset.dppSection; renderParametresDispositif(container, user, dispositif); });
  });
  const sub = document.getElementById("dpp-sub");
  if (dpUi.section === "general") return renderGeneralEditor(sub, user, dispositif);
  if (dpUi.section === "fiches") return renderFichesEditor(sub, dispositif);
  if (dpUi.section === "acces") return renderAccesEditor(sub, dispositif);
}

function renderGeneralEditor(container, user, dispositif) {
  const heuresOn = heuresEnabled(dpState.settings, dispositif);
  const template = templateFor(dpState.settings, dispositif);
  const totalTemplate = template.reduce((s, t) => s + (t.heures || 0), 0);
  if (/mahdi|daoud/i.test(dispositif)) {
    const cfg = dpState.settings[dispositif] || {};
    const agentsLien = dpState.users.filter(u => (dpState.access[dispositif] || []).includes(u.uid) || /mahdi|daoud/i.test(u.nom || u.email || ""));
    container.innerHTML = `<div class="stack"><div class="form-card">
      <h3 style="margin:0 0 10px;font-size:14px;color:var(--gold)">⏱️ Heures prévues au contrat</h3>
      <label style="display:flex;align-items:center;gap:8px;font-size:14px;max-width:320px"><input type="number" step="0.25" min="0" id="gen-contrat" value="${totalTemplate || ""}" placeholder="ex. 10" style="width:110px"> heures par semaine</label>
      <p class="hint" style="margin-top:8px">Sert à afficher l'écart dans « Mes heures » (total pointé de la semaine − contrat).</p>
      <button class="add-btn" id="gen-contrat-ok" style="margin-top:8px">💾 Enregistrer</button></div>
      <div class="form-card">
        <h3 style="margin:0 0 6px;font-size:14px;color:var(--gold)">📅 Jours de présence</h3>
        <p class="hint" style="margin:0 0 10px">Décoche les jours où il ne doit pas venir : ces jours-là, il ne peut pas pointer.</p>
        <div style="display:flex;flex-wrap:wrap;gap:8px">${[[1, "Lun"], [2, "Mar"], [3, "Mer"], [4, "Jeu"], [5, "Ven"], [6, "Sam"], [0, "Dim"]].map(([n, l]) => { const on = !(cfg.joursOff ?? [6, 0]).includes(n); return `<button type="button" class="nav-btn ${on ? "active" : ""}" data-jour="${n}" style="min-width:58px;${on ? "background:#10b981;color:#fff;border-color:#10b981" : "opacity:.55;text-decoration:line-through"}">${l}</button>`; }).join("")}</div>
      </div>
      <div class="form-card">
        <h3 style="margin:0 0 6px;font-size:14px;color:var(--gold)">⛔ Dates bloquées</h3>
        <p class="hint" style="margin:0 0 10px">Fermeture, jour férié, vacances… Il ne pourra pas pointer ces jours-là.</p>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:end">
          <label style="display:flex;flex-direction:column;font-size:12px">Du<input type="date" id="bl-du"></label>
          <label style="display:flex;flex-direction:column;font-size:12px">Au <small>(facultatif)</small><input type="date" id="bl-au"></label>
          <label style="display:flex;flex-direction:column;font-size:12px;flex:1;min-width:140px">Motif<input id="bl-motif" placeholder="ex. fermeture Noël"></label>
          <button class="add-btn" id="bl-ok">⛔ Bloquer</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:10px">${(cfg.datesBloquees || []).slice().sort((a, b) => a.du.localeCompare(b.du)).map((b, i) => `<div style="display:flex;align-items:center;gap:8px;padding:6px 10px;border:1px solid var(--border);border-radius:10px"><span style="flex:1">⛔ <b>${new Date(b.du + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" })}${b.au && b.au !== b.du ? " → " + new Date(b.au + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : ""}</b>${b.motif ? ` · ${esc(b.motif)}` : ""}</span><button class="del-btn" data-bl-del="${esc(b.du + "|" + (b.au || "") + "|" + (b.motif || ""))}">🗑️</button></div>`).join("") || `<span class="hint">Aucune date bloquée.</span>`}</div>
      </div>
      <div class="form-card">
        <h3 style="margin:0 0 6px;font-size:14px;color:var(--gold)">🔗 Lien d'accès sans mot de passe</h3>
        <p class="hint" style="margin:0 0 10px">Comme pour un prestataire : un lien personnel, valable entre deux dates, qui ouvre directement son espace (Poubelles + Mes heures). Pratique s'il a du mal avec les mots de passe.</p>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:end">
          <label style="display:flex;flex-direction:column;font-size:12px">Agent<select id="la-agent">${agentsLien.map(u => `<option value="${u.uid}">${esc(u.nom || u.email)}</option>`).join("") || `<option value="">(aucun compte autorisé — voir Accès)</option>`}</select></label>
          <label style="display:flex;flex-direction:column;font-size:12px">Téléphone<input id="la-tel" type="tel" placeholder="06…" style="width:130px"></label>
          <label style="display:flex;flex-direction:column;font-size:12px">Du<input type="date" id="la-du" value="${dateKey(new Date())}"></label>
          <label style="display:flex;flex-direction:column;font-size:12px">Au (inclus)<input type="date" id="la-au" value="${dateKey(addDays(new Date(), 30))}"></label>
          <button class="add-btn" id="la-ok">🔗 Créer le lien</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:12px">${(dpState.liens || []).map(l => { const auj = dateKey(new Date()), etat = !l.active ? "⛔ Coupé" : auj < l.debut ? "⏳ À venir" : auj > l.fin ? "⌛ Expiré" : "✅ Actif", tel = String(l.telephone || "").replace(/[^0-9+]/g, "");
          return `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:10px"><span style="flex:1;min-width:180px"><b>${esc(l.agentNom || "")}</b> · ${new Date(l.debut + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" })} → ${new Date(l.fin + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" })} <span class="tag">${etat}</span></span>
            ${tel ? `<a class="nav-btn" style="text-decoration:none;padding:4px 10px;font-size:12px" href="sms:${esc(tel)}?&body=${encodeURIComponent(texteLienAgent(l))}">📱 SMS</a>` : ""}
            <button class="nav-btn" data-la-copie="${l.id}" style="padding:4px 10px;font-size:12px">📋 Copier</button>
            <button class="nav-btn" data-la-ouvrir="${l.id}" style="padding:4px 10px;font-size:12px">↗️ Ouvrir</button>
            <button class="nav-btn" data-la-toggle="${l.id}" style="padding:4px 10px;font-size:12px">${l.active ? "⛔ Couper" : "Réactiver"}</button>
            <button class="del-btn" data-la-del="${l.id}">🗑️</button></div>`; }).join("") || `<span class="hint">Aucun lien créé.</span>`}</div>
      </div></div>`;
    container.querySelector("#la-ok").onclick = async () => {
      const uid = container.querySelector("#la-agent").value, du = container.querySelector("#la-du").value, au = container.querySelector("#la-au").value;
      if (!uid) return window.toast?.("Aucun agent : autorise d'abord son compte dans l'onglet Accès.");
      if (!du || !au || au < du) return window.toast?.("Vérifie les dates (la fin doit être après le début).");
      const a = agentsLien.find(x => x.uid === uid);
      const token = await createLienAgent({ dispositif, agentUid: uid, agentNom: a?.nom || a?.email || "", debut: du, fin: au, telephone: container.querySelector("#la-tel").value.trim(), createdBy: user.uid });
      try { await navigator.clipboard.writeText(lienAgent(token)); window.toast?.("✓ Lien créé et copié"); } catch { window.toast?.("✓ Lien créé"); }
    };
    const lien = (id) => (dpState.liens || []).find(x => x.id === id);
    container.querySelectorAll("[data-la-copie]").forEach(b => b.onclick = () => navigator.clipboard.writeText(texteLienAgent(lien(b.dataset.laCopie))).then(() => { b.textContent = "Copié !"; setTimeout(() => { b.textContent = "📋 Copier"; }, 1500); }));
    container.querySelectorAll("[data-la-ouvrir]").forEach(b => b.onclick = () => window.open(lienAgent(b.dataset.laOuvrir), "_blank"));
    container.querySelectorAll("[data-la-toggle]").forEach(b => b.onclick = () => setInvitationActive(b.dataset.laToggle, !lien(b.dataset.laToggle).active));
    container.querySelectorAll("[data-la-del]").forEach(b => b.onclick = () => { if (confirm("Supprimer ce lien ? Il ne marchera plus.")) deleteInvitation(b.dataset.laDel); });
    container.querySelectorAll("[data-jour]").forEach(b => b.onclick = async () => {
      const n = +b.dataset.jour, off = cfg.joursOff ?? [6, 0];
      await setDispositifChamps(dispositif, { joursOff: off.includes(n) ? off.filter(x => x !== n) : [...off, n] });
    });
    document.getElementById("bl-ok").onclick = async () => {
      const du = document.getElementById("bl-du").value, au = document.getElementById("bl-au").value || du, motif = document.getElementById("bl-motif").value.trim();
      if (!du) return window.toast?.("Choisis au moins la date de début.");
      if (au < du) return window.toast?.("La date de fin doit être après le début.");
      await setDispositifChamps(dispositif, { datesBloquees: [...(cfg.datesBloquees || []), { du, au, motif }] });
      window.toast?.("⛔ Dates bloquées");
    };
    container.querySelectorAll("[data-bl-del]").forEach(b => b.onclick = async () => {
      const k = b.dataset.blDel;
      await setDispositifChamps(dispositif, { datesBloquees: (cfg.datesBloquees || []).filter(x => (x.du + "|" + (x.au || "") + "|" + (x.motif || "")) !== k) });
    });
    document.getElementById("gen-contrat-ok").onclick = async () => {
      const h = parseFloat(document.getElementById("gen-contrat").value) || 0;
      await setDispositifTemplate(dispositif, [{ label: template[0]?.label || "Poubelles Cécile Sauvage", heures: h }]);
      window.toast?.("✓ Contrat enregistré : " + h + " h / semaine");
    };
    return;
  }
  container.innerHTML = `
    <div class="stack">
      <div class="form-card">
        <h3 style="margin:0 0 10px;font-size:14px;color:var(--gold)">Suivi des heures</h3>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px">
          <input type="checkbox" id="gen-heures" ${heuresOn ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--gold)">
          Activer l'onglet "Heures" pour ce dispositif
        </label>
        <p class="hint" style="margin-top:8px">À désactiver pour un dispositif à contrat fixe (ex. 35h) qui n'a pas besoin de saisie horaire au jour le jour.</p>
      </div>

      ${heuresOn ? `
      <div class="form-card">
        <h3 style="margin:0 0 10px;font-size:14px;color:var(--gold)">Modèle hebdomadaire de répartition (${totalTemplate}h)</h3>
        <p class="hint" style="margin-bottom:10px">Ces lignes préremplissent automatiquement chaque semaine dans l'onglet "Répartition" de l'agent — il peut ensuite ajuster les heures réelles et en ajouter.</p>
        <div class="table-wrap" style="border:none">
          <table>
            <thead><tr><th>Tâche</th><th style="width:110px">Heures / semaine</th><th></th></tr></thead>
            <tbody>
              ${template.map((t, i) => `
                <tr>
                  <td><input data-tpl-label="${i}" value="${esc(t.label)}" style="width:100%"></td>
                  <td><input type="number" step="0.25" min="0" data-tpl-heures="${i}" value="${t.heures}" style="width:100%"></td>
                  <td><button class="del-btn" data-tpl-del="${i}">🗑️</button></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
        <button class="nav-btn" id="tpl-add" style="margin-top:10px">➕ Ajouter une ligne au modèle</button>
        <button class="add-btn" id="tpl-save" style="margin-top:10px">💾 Enregistrer le modèle</button>
      </div>` : ""}

      <div class="form-card">
        <h3 style="margin:0 0 10px;font-size:14px;color:var(--gold)">Créer un compte pour ce dispositif</h3>
        <p class="hint" style="margin-bottom:10px">Le compte créé ici est automatiquement autorisé à accéder à ce dispositif (voir onglet Accès pour l'ajuster).</p>
        <div class="form-grid">
          <label>Email<input type="email" id="dgn-email" value="${esc(dpNewUserForm.email)}" placeholder="prenom.nom@etablieres.fr"></label>
          <label>Nom affiché<input id="dgn-nom" value="${esc(dpNewUserForm.nom)}" placeholder="ex. Daoud"></label>
          <label>Mot de passe<div style="display:flex;gap:6px">
            <input id="dgn-password" value="${esc(dpNewUserForm.password || "")}" placeholder="min. 6 caractères" style="flex:1">
            <button class="nav-btn" id="dgn-generate" type="button">🎲</button>
          </div></label>
        </div>
        <button class="add-btn" id="dgn-create">➕ Créer et autoriser sur ce dispositif</button>
        <div id="dgn-result"></div>
      </div>
    </div>
  `;

  document.getElementById("gen-heures").addEventListener("change", async (e) => {
    await setDispositifHeures(dispositif, e.target.checked);
  });

  let workingTemplate = JSON.parse(JSON.stringify(template));
  container.querySelectorAll("[data-tpl-label]").forEach(inp => {
    inp.addEventListener("input", () => { workingTemplate[inp.dataset.tplLabel].label = inp.value; });
  });
  container.querySelectorAll("[data-tpl-heures]").forEach(inp => {
    inp.addEventListener("input", () => { workingTemplate[inp.dataset.tplHeures].heures = parseFloat(inp.value) || 0; });
  });
  container.querySelectorAll("[data-tpl-del]").forEach(btn => {
    btn.addEventListener("click", async () => {
      workingTemplate.splice(parseInt(btn.dataset.tplDel, 10), 1);
      await setDispositifTemplate(dispositif, workingTemplate);
    });
  });
  document.getElementById("tpl-add")?.addEventListener("click", async () => {
    workingTemplate.push({ label: "Nouvelle tâche", heures: 0 });
    await setDispositifTemplate(dispositif, workingTemplate);
  });
  document.getElementById("tpl-save")?.addEventListener("click", async () => {
    await setDispositifTemplate(dispositif, workingTemplate);
  });

  document.getElementById("dgn-email").addEventListener("input", (e) => { dpNewUserForm.email = e.target.value; });
  document.getElementById("dgn-nom").addEventListener("input", (e) => { dpNewUserForm.nom = e.target.value; });
  document.getElementById("dgn-password").addEventListener("input", (e) => { dpNewUserForm.password = e.target.value; });
  document.getElementById("dgn-generate").addEventListener("click", () => {
    dpNewUserForm.password = randomPassword();
    document.getElementById("dgn-password").value = dpNewUserForm.password;
  });
  document.getElementById("dgn-create").addEventListener("click", async () => {
    const { email, password, nom } = dpNewUserForm;
    const resultBox = document.getElementById("dgn-result");
    if (!email || !password || !nom) { resultBox.innerHTML = `<p class="hint" style="color:var(--red)">Email, nom et mot de passe sont obligatoires.</p>`; return; }
    if (password.length < 6) { resultBox.innerHTML = `<p class="hint" style="color:var(--red)">Le mot de passe doit faire au moins 6 caractères.</p>`; return; }
    resultBox.innerHTML = `<p class="hint">Création en cours…</p>`;
    try {
      const uid = await createUserAccount(email, password, nom, "menage", false);
      const currentAccess = dpState.access[dispositif] || [];
      await setDispositifAccess(dispositif, [...currentAccess, uid]);
      resultBox.innerHTML = `
        <div class="form-card" style="margin-top:12px">
          <p class="hint">✓ Compte créé pour <b>${esc(nom)}</b> et autorisé sur ce dispositif. Transmets-lui ces identifiants :</p>
          <p style="font-family:ui-monospace,monospace;font-size:13px">Email : ${esc(email)}<br>Mot de passe : ${esc(password)}</p>
        </div>`;
      dpNewUserForm = { email: "", password: "", nom: "" };
    } catch (e) {
      const msg = e.code === "auth/email-already-in-use" ? "Cet email est déjà utilisé par un autre compte."
        : e.code === "auth/invalid-email" ? "Adresse email invalide."
        : "Erreur : " + e.message;
      resultBox.innerHTML = `<p class="hint" style="color:var(--red)">${esc(msg)}</p>`;
    }
  });
}

function renderFichesEditor(container, dispositif) {
  const sitesInDisp = dpState.sites.filter(s => siteDispositif(s) === dispositif);
  const site = sitesInDisp.find(s => s.id === dpUi.editSiteId) || sitesInDisp[0];

  container.innerHTML = `
    <div class="stack">
      <div class="filters-row">
        ${sitesInDisp.length > 1 ? `<label>Site<select id="pf-site">${sitesInDisp.map(s => `<option value="${s.id}" ${s.id === site?.id ? 'selected' : ''}>${esc(s.name)}</option>`).join("")}</select></label>` : ""}
        <button class="nav-btn" id="pf-add-site">➕ Nouveau site pour ce dispositif</button>
      </div>

      ${site ? `
      <div class="form-card">
        <label style="font-size:11px;color:var(--text-dim)">Nom du site<input id="pf-site-name" value="${esc(site.name)}" style="margin-top:4px;background:var(--panel-alt);border:1px solid var(--border);border-radius:7px;padding:8px 10px;color:var(--text);font-size:13px;width:100%"></label>
      </div>

      ${site.rooms.map((room, ri) => `
        <div class="form-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px">
            <input data-room-name="${ri}" value="${esc(room.name)}" style="font-weight:700;color:var(--gold);background:var(--panel-alt);border:1px solid var(--border);border-radius:7px;padding:7px 10px;font-size:13px;flex:1">
            <button class="del-btn" data-del-room="${ri}">🗑️ Supprimer la pièce</button>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px;font-size:11px;color:var(--text-dim)">
            Jours actifs :
            ${ALL_DAYS.map(d => `<label style="display:flex;align-items:center;gap:4px"><input type="checkbox" data-room-day="${ri}" data-day="${d}" ${room.days.includes(d) ? 'checked' : ''}> ${d}</label>`).join("")}
          </div>
          <div class="table-wrap" style="border:none">
            <table>
              <thead><tr><th>Tâche</th><th style="width:210px">Fréquence</th><th></th></tr></thead>
              <tbody>
                ${room.tasks.map((task, ti) => `
                  <tr>
                    <td><input data-task-label="${ri}-${ti}" value="${esc(task.label)}" style="width:100%"></td>
                    <td><select data-task-freq="${ri}-${ti}" style="width:100%">${optionsFrequence(task.freq)}</select></td>
                    <td><button class="del-btn" data-del-task="${ri}-${ti}">🗑️</button></td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
          <button class="nav-btn" data-add-task="${ri}" style="margin-top:10px">➕ Ajouter une tâche</button>
        </div>
      `).join("")}

      <button class="nav-btn" id="pf-add-room">➕ Ajouter une pièce</button>
      <button class="add-btn" id="pf-save">💾 Enregistrer toutes les modifications</button>
      ` : `<p class="hint">Aucun site dans ce dispositif pour l'instant.</p>`}
    </div>
  `;

  document.getElementById("pf-site")?.addEventListener("change", (e) => { dpUi.editSiteId = e.target.value; renderFichesEditor(container, dispositif); });
  document.getElementById("pf-add-site").addEventListener("click", () => {
    const id = "site-" + Date.now();
    dpState.sites.push({ id, name: "Nouveau site", dispositif, literie: true, rooms: [] });
    dpUi.editSiteId = id;
    renderFichesEditor(container, dispositif);
  });
  if (!site) return;

  document.getElementById("pf-site-name").addEventListener("input", (e) => { site.name = e.target.value; });
  container.querySelectorAll("[data-room-name]").forEach(inp => {
    inp.addEventListener("input", () => { site.rooms[inp.dataset.roomName].name = inp.value; });
  });
  container.querySelectorAll("[data-room-day]").forEach(cb => {
    cb.addEventListener("change", () => {
      const ri = parseInt(cb.dataset.roomDay, 10), d = cb.dataset.day;
      const days = site.rooms[ri].days;
      if (cb.checked && !days.includes(d)) days.push(d);
      if (!cb.checked) site.rooms[ri].days = days.filter(x => x !== d);
      site.rooms[ri].days.sort((a, b) => ALL_DAYS.indexOf(a) - ALL_DAYS.indexOf(b));
    });
  });
  container.querySelectorAll("[data-del-room]").forEach(btn => {
    btn.addEventListener("click", () => { site.rooms.splice(parseInt(btn.dataset.delRoom, 10), 1); renderFichesEditor(container, dispositif); });
  });
  container.querySelectorAll("[data-task-label]").forEach(inp => {
    inp.addEventListener("input", () => {
      const [ri, ti] = inp.dataset.taskLabel.split("-").map(Number);
      site.rooms[ri].tasks[ti].label = inp.value;
    });
  });
  container.querySelectorAll("[data-task-freq]").forEach(inp => {
    inp.addEventListener("change", () => {
      const [ri, ti] = inp.dataset.taskFreq.split("-").map(Number);
      site.rooms[ri].tasks[ti].freq = inp.value;
      // Enregistrement immédiat (sinon la tâche reste "chaque jour" tant
      // qu'on n'a pas cliqué sur Enregistrer).
      saveSites(dpState.sites)
        .then(() => window.toast?.(`✓ Fréquence enregistrée : ${site.rooms[ri].tasks[ti].label}`))
        .catch(e => alert("Fréquence non enregistrée : " + (e.message || e)));
    });
  });
  container.querySelectorAll("[data-del-task]").forEach(btn => {
    btn.addEventListener("click", () => {
      const [ri, ti] = btn.dataset.delTask.split("-").map(Number);
      site.rooms[ri].tasks.splice(ti, 1);
      renderFichesEditor(container, dispositif);
    });
  });
  container.querySelectorAll("[data-add-task]").forEach(btn => {
    btn.addEventListener("click", () => {
      site.rooms[parseInt(btn.dataset.addTask, 10)].tasks.push({ label: "Nouvelle tâche", freq: "" });
      renderFichesEditor(container, dispositif);
    });
  });
  document.getElementById("pf-add-room").addEventListener("click", () => {
    site.rooms.push({ name: "Nouvelle pièce", days: [...ALL_DAYS], tasks: [] });
    renderFichesEditor(container, dispositif);
  });
  document.getElementById("pf-save").addEventListener("click", async (e) => {
    const b = e.currentTarget; const txt = b.textContent;
    b.disabled = true; b.textContent = "⏳ Enregistrement…";
    try { await saveSites(dpState.sites); b.textContent = "✓ Enregistré"; window.toast?.("✓ Modifications enregistrées"); }
    catch (err) { b.textContent = txt; alert("Échec de l'enregistrement : " + (err.message || err)); }
    finally { setTimeout(() => { b.disabled = false; b.textContent = txt; }, 1500); }
  });
}

function renderAccesEditor(container, dispositif) {
  const currentList = dpState.access[dispositif] || [];
  const isOpen = currentList.length === 0;

  container.innerHTML = `
    <div class="stack">
      <p class="hint">Par défaut, tous les agents ménage / temps partiel peuvent accéder à ce dispositif. Coche des personnes précises pour restreindre l'accès uniquement à elles.</p>
      <div class="stat-chip ${isOpen ? 'ok' : ''}" style="width:fit-content">${isOpen ? "Accès ouvert à tous les agents" : `Accès restreint à ${currentList.length} personne(s)`}</div>

      <div class="table-wrap">
        <table>
          <thead><tr><th>Autoriser</th><th>Nom</th><th>Email</th><th>Rôle</th></tr></thead>
          <tbody>
            ${dpState.users.length === 0 ? `<tr><td colspan="4" class="empty-row">Aucun agent ménage/mi-temps trouvé.</td></tr>` :
              dpState.users.map(u => `
                <tr>
                  <td><input type="checkbox" data-acc-uid="${u.uid}" ${currentList.includes(u.uid) ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--gold)"></td>
                  <td>${esc(u.nom || '')}</td>
                  <td>${esc(u.email || '')}</td>
                  <td>${esc(roleLabel(u.role))}</td>
                </tr>
              `).join("")}
          </tbody>
        </table>
      </div>
      <button class="add-btn" id="acc-save">💾 Enregistrer les accès</button>
      <button class="nav-btn" id="acc-open">🔓 Réouvrir à tous</button>
    </div>
  `;

  document.getElementById("acc-save").addEventListener("click", async () => {
    const uids = Array.from(container.querySelectorAll("[data-acc-uid]:checked")).map(cb => cb.dataset.accUid);
    await setDispositifAccess(dispositif, uids);
  });
  document.getElementById("acc-open").addEventListener("click", async () => {
    await setDispositifAccess(dispositif, []);
  });
}


// Menu déroulant des fréquences de tâches ménage. Les fréquences "par
// mois" (1X/mois, 2X/mois, 1X/3 mois…) passent dans le bloc « Tâches du
// mois » de la fiche (cochées une fois par période, alerte si retard).
const FREQUENCES_TACHE = [
  ["", "Chaque jour actif"],
  ["2X/semaine", "2 fois par semaine"],
  ["1X/semaine", "1 fois par semaine"],
  ["2X/mois", "2 fois par mois 📅"],
  ["1X/mois", "1 fois par mois 📅"],
  ["1X/3 mois", "1 fois tous les 3 mois 📅"],
  ["1X/6 mois", "1 fois tous les 6 mois 📅"],
  ["1X/12 mois", "1 fois par an 📅"],
  ["selon besoin", "Selon besoin"],
  ["selon saison", "Selon saison"],
];
function optionsFrequence(valeur) {
  const v = String(valeur || "").trim();
  const connue = FREQUENCES_TACHE.some(([val]) => val.toLowerCase() === v.toLowerCase());
  return (connue || !v ? "" : `<option value="${esc(v)}" selected>${esc(v)}</option>`) +
    FREQUENCES_TACHE.map(([val, lib]) => `<option value="${esc(val)}" ${val.toLowerCase() === v.toLowerCase() ? "selected" : ""}>${esc(lib)}</option>`).join("");
}
