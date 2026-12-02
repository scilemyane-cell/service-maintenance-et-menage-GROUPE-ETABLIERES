// hors-ligne.js — Saisie sans réseau (tablette de Marie à La Ferme, La Moutonnerie…).
//
// Firestore garde déjà chaque modification sur l'appareil et l'envoie seul au retour du réseau
// (cache persistant, voir firebase-init.js) — même si l'appli est fermée entre-temps. Mais une
// écriture « attendue » (await setDoc…) ne se termine qu'une fois reçue par le serveur : sans réseau
// l'écran restait bloqué sur « Envoi… ». ecritureLocale() rend la main dès que la modification est
// gardée sur l'appareil, et compte ce qui reste à envoyer pour le bandeau.
import { db } from "./firebase-init.js";
import { waitForPendingWrites } from "./firestore-compte.js";

let enAttente = 0, ancienEnAttente = false, bandeau = null, okTimer = null;

// À utiliser à la place de « await ecriture » pour une saisie qui doit marcher sans réseau.
// Rend la main quand le serveur a répondu, ou après un court délai (modification gardée sur
// l'appareil, envoi plus tard). Un refus du serveur arrivé après coup est signalé.
export function ecritureLocale(promesse) {
  enAttente++; maj();
  let rendue = false;
  promesse.then(() => {}, (e) => {
    console.error("Envoi refusé :", e);
    if (rendue) window.toast?.("⚠️ Une modification n'a pas pu être envoyée : " + (e?.message || e));
  }).finally(() => { enAttente = Math.max(0, enAttente - 1); maj(); });
  const delai = new Promise(ok => setTimeout(() => { rendue = true; ok("sur-l-appareil"); }, navigator.onLine ? 2500 : 200));
  return Promise.race([promesse, delai]);
}

function maj() {
  if (!bandeau) return;
  const horsLigne = !navigator.onLine, reste = enAttente > 0 || ancienEnAttente;
  clearTimeout(okTimer);
  if (horsLigne || reste) {
    bandeau.className = "hl-bandeau " + (horsLigne ? "hors" : "envoi");
    bandeau.innerHTML = horsLigne
      ? `📴 <b>Hors ligne</b> — tes saisies sont gardées sur l'appareil${reste ? ` (${enAttente || "des"} modification${enAttente > 1 ? "s" : ""} en attente)` : ""}. Envoi automatique au retour du réseau.`
      : `⏳ Envoi des saisies faites hors ligne…`;
    bandeau.hidden = false;
  } else if (!bandeau.hidden && (bandeau.classList.contains("hors") || bandeau.classList.contains("envoi"))) {
    bandeau.className = "hl-bandeau ok"; bandeau.innerHTML = "✅ Tout est envoyé"; bandeau.hidden = false;
    okTimer = setTimeout(() => { bandeau.hidden = true; bandeau.className = "hl-bandeau"; }, 4000);
  }
}

// Modifications restées en attente d'une session précédente (appli fermée sans réseau).
function surveillerAnciennes() {
  let fini = false;
  waitForPendingWrites(db).then(() => { fini = true; if (ancienEnAttente) { ancienEnAttente = false; maj(); } }).catch(() => {});
  setTimeout(() => { if (!fini) { ancienEnAttente = true; maj(); } }, 1500);
}

export function initHorsLigne() {
  if (bandeau) return;
  const st = document.createElement("style");
  st.textContent = `.hl-bandeau{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:9000;max-width:min(560px,calc(100vw - 24px));padding:10px 16px;border-radius:14px;font-size:14px;line-height:1.35;box-shadow:0 8px 24px rgba(0,0,0,.3);color:#fff;background:#475569}
    .hl-bandeau.hors{background:#9a3412}.hl-bandeau.envoi{background:#1d4ed8}.hl-bandeau.ok{background:#15803d}`;
  document.head.appendChild(st);
  bandeau = document.createElement("div"); bandeau.hidden = true; bandeau.className = "hl-bandeau"; bandeau.setAttribute("role", "status");
  document.body.appendChild(bandeau);
  window.addEventListener("online", () => { if (enAttente || ancienEnAttente) { ancienEnAttente = true; maj(); surveillerAnciennes(); } else maj(); });
  window.addEventListener("offline", maj);
  surveillerAnciennes();
  maj();
}

// Copie de l'appli sur l'appareil, pour pouvoir l'ouvrir sans réseau (voir sw.js).
export function installerModeHorsLigne() {
  if (!("serviceWorker" in navigator) || location.protocol !== "https:") return;
  navigator.serviceWorker.register("sw.js").catch(e => console.warn("Mode hors ligne indisponible :", e?.message || e));
}
