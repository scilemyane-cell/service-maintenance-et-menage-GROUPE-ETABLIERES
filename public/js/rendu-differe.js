// rendu-differe.js — redessins déclenchés par les données (un collègue modifie quelque
// chose, Firestore renvoie un instantané) sans faire « sauter » l'écran :
//  - rien n'est redessiné si les données n'ont pas vraiment changé (memeDonnees) ;
//  - pas de redessin pendant un défilement en cours (on attend qu'il s'arrête) ;
//  - pas de redessin pendant une saisie dans un champ ;
//  - si la personne est descendue dans la page, une pastille « Nouvelles mises à jour —
//    actualiser » remplace le redessin ; il se fait seul en remontant en haut.
// Les redessins déclenchés par une action de la personne restent immédiats (appel direct).

let dernierDefilement = 0;
const noter = () => { dernierDefilement = Date.now(); };
["scroll", "wheel", "touchmove"].forEach(ev => window.addEventListener(ev, noter, { passive: true, capture: true }));

const SEUIL_HAUT = 250;
const enAttente = new Map(); // clé → { fn, cont }
let minuteur = null;

function saisieDans(cont) {
  const a = document.activeElement;
  return !!(a && cont && cont.contains(a) && ["INPUT", "TEXTAREA", "SELECT"].includes(a.tagName) && a.type !== "checkbox");
}
function pastille(afficher) {
  let b = document.getElementById("rd-maj-pastille");
  if (!afficher) { b?.remove(); return; }
  if (b) return;
  b = document.createElement("button");
  b.id = "rd-maj-pastille"; b.type = "button";
  b.textContent = "🔄 Nouvelles mises à jour — actualiser";
  b.style.cssText = "position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:1200;border:0;border-radius:999px;padding:10px 18px;background:#1b2a41;color:#fff;font:700 13px system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.28);cursor:pointer";
  b.onclick = () => appliquer(true);
  document.body.appendChild(b);
}
function appliquer(force = false) {
  clearTimeout(minuteur); minuteur = null;
  for (const [cle, { fn, cont }] of [...enAttente]) {
    if (cont && !document.contains(cont)) { enAttente.delete(cle); continue; }
    if (!force) {
      const depuis = Date.now() - dernierDefilement;
      if (depuis < 1200) { minuteur = setTimeout(appliquer, 1250 - depuis); return; }
      if (saisieDans(cont)) { minuteur = setTimeout(appliquer, 1500); return; }
      if (window.scrollY > SEUIL_HAUT) { pastille(true); return; }
    }
    enAttente.delete(cle);
    try { fn(); } catch (e) { console.error("Redessin différé :", e); }
  }
  if (!enAttente.size) pastille(false);
}
window.addEventListener("scroll", () => { if (enAttente.size && window.scrollY <= SEUIL_HAUT) { clearTimeout(minuteur); minuteur = setTimeout(appliquer, 300); } }, { passive: true });

// Demande un redessin « données » : regroupé, reporté si la personne lit ou fait défiler.
export function redessinDonnees(cle, fn, cont) {
  enAttente.set(cle, { fn, cont });
  clearTimeout(minuteur); minuteur = setTimeout(appliquer, 80);
}
// Redessin fait par une action de la personne : annule celui en attente pour cette clé.
export function redessinFait(cle) {
  enAttente.delete(cle);
  if (!enAttente.size) pastille(false);
}
// true si v est identique à la dernière valeur reçue pour cette clé.
const signatures = new Map();
export function memeDonnees(cle, v) {
  let sig; try { sig = JSON.stringify(v); } catch { return false; }
  if (signatures.get(cle) === sig) return true;
  signatures.set(cle, sig); return false;
}
