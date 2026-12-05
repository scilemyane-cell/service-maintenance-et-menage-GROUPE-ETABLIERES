// src-securise.js — Adresse d'image ou de lien venant de la base (photo envoyée par un prestataire,
// logo, adresse) : elle n'est mise dans une page que si elle est sans risque.
// Acceptées : image en données (png, jpeg, gif, webp), adresse https (ou http en local), blob:,
// chemin relatif (sans « : », guillemet, espace ni chevron). Refusées : javascript:, data:image/svg+xml
// (qui peut contenir du script), tout ce qui pourrait sortir de l'attribut HTML.
// Résultat refusé = chaîne vide : rien n'est injecté.
const RE_DONNEES = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]*$/i;
const RE_WEB = /^(blob:)?https?:\/\/[^\s"'<>\\]+$/i;
const RE_RELATIF = /^[^\s"'<>:\\]+$/;

export function srcSur(v) {
  const s = String(v ?? "").trim();
  return RE_DONNEES.test(s) || RE_WEB.test(s) || RE_RELATIF.test(s) ? s : "";
}
