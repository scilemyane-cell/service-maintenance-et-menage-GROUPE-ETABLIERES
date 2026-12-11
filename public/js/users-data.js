import { partager } from "./ecoute-partagee.js";
import { db } from "./firebase-init.js";
import { doc, setDoc, updateDoc, collection, onSnapshot } from "./firestore-compte.js";

export const watchUsers = partager("users", watchUsersBrut);
// Écoute partagée pour toute la session : si elle tombe en erreur (réseau, jeton expiré
// sur tablette…), on la relance au lieu de rester sur une liste vide — sinon plus aucun
// technicien n'apparaissait dans les menus (« Attribuée à » ne proposait que les entreprises).
function watchUsersBrut(callback) {
  let unsub = null, arret = false, essai = 0, recu = false;
  const demarrer = () => {
    unsub = onSnapshot(collection(db, "users"), (snap) => {
      essai = 0; recu = true;
      const list = [];
      snap.forEach((d) => list.push({ uid: d.id, ...d.data() }));
      callback(list.sort((a, b) => (a.nom || a.email || "").localeCompare(b.nom || b.email || "")));
    }, (err) => {
      console.error("watchUsers:", err);
      if (!recu) callback([]);
      if (!arret) setTimeout(() => { if (!arret) demarrer(); }, Math.min(30000, 2000 * 2 ** essai++));
    });
  };
  demarrer();
  return () => { arret = true; unsub?.(); };
}

export async function updateUser(uid, fields) {
  await updateDoc(doc(db, "users", uid), fields);
}

export async function createUserProfile(uid, fields) {
  await setDoc(doc(db, "users", uid), fields);
}

// ---- Comptes en attente de rattachement ----
// Cas d'un email qui a déjà un accès Firebase (Authentication) mais plus
// de profil dans l'appli (profil supprimé, compte créé à la main dans la
// console…) : l'appli ne peut pas créer le profil directement, faute de
// connaître son identifiant. Le profil est donc préparé ici, sous
// l'email, et rattaché automatiquement à la prochaine connexion de la
// personne (voir auth.js).
export async function preparerCompteEnAttente(email, profil) {
  await setDoc(doc(db, "comptes-en-attente", email.trim().toLowerCase()), { ...profil, preparerLe: Date.now() });
}
