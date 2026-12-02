// fiches-photos.js — Photos des fiches de traçabilité ménage.
// Une photo = un document « fiches-photos » (≈ 80 Ko) rattaché à sa fiche :
// plus de plafond par fiche (avant : photos DANS la fiche, limite 1 Mo).
// moment : "avant" (en arrivant), "apres" (en partant) ou "" (autre).
// En fin de semaine les photos sont archivées en PDF sur SharePoint puis
// supprimées d'ici (voir tracabilite-archive.js) : le stockage reste léger.
import { db } from "./firebase-init.js";
import { collection, doc, setDoc, updateDoc, deleteDoc, onSnapshot, query, where, getDocs } from "./firestore-compte.js";
import { ecritureLocale } from "./hors-ligne.js";

export const COL_PHOTOS = "fiches-photos";

// Toutes les photos d'une fiche : anciennes (dans la fiche, clé "f:i") + nouvelles (clé "d:id").
export function photosFusion(fiche, docs = []) {
  const anciennes = (fiche?.photos || []).map((p, i) => ({ ...p, cle: `f:${i}`, moment: p.moment || "" }));
  return [...anciennes, ...docs.map(p => ({ ...p, cle: `d:${p.id}` }))];
}

export function watchPhotosFiche(ficheId, cb) {
  return onSnapshot(query(collection(db, COL_PHOTOS), where("ficheId", "==", ficheId)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), (e) => { console.warn("Photos fiche :", e); cb([]); });
}
export function watchPhotosSemaine(weekStart, cb) {
  return onSnapshot(query(collection(db, COL_PHOTOS), where("weekStart", "==", weekStart)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), (e) => { console.warn("Photos semaine :", e); cb([]); });
}
export async function photosDeLaFiche(ficheId) {
  const s = await getDocs(query(collection(db, COL_PHOTOS), where("ficheId", "==", ficheId)));
  return s.docs.map(d => ({ id: d.id, ...d.data() }));
}
// Sans réseau, la photo est gardée sur l'appareil et partira au retour du réseau (voir hors-ligne.js).
export async function ajouterPhoto(p) {
  const ref = doc(collection(db, COL_PHOTOS));
  await ecritureLocale(setDoc(ref, { legende: "", ...p, le: Date.now() }));
  return ref;
}
export const majPhoto = (id, champs) => ecritureLocale(updateDoc(doc(db, COL_PHOTOS, id), champs));
export const supprimerPhoto = (id) => ecritureLocale(deleteDoc(doc(db, COL_PHOTOS, id)));
