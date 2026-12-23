// sso.js — Connexion « compte Microsoft des Établières » (SSO Entra ID).
// PRÉPARÉ MAIS DÉSACTIVÉ : à activer (actif: true) une fois fait, avec Atemis :
//  1. Entra ID → application (Client ID ci-dessous) → Authentification → URI de redirection Web :
//     https://service-maintenance-et-menage.firebaseapp.com/__/auth/handler
//  2. Entra ID → Certificats et secrets → nouveau secret client ;
//  3. Console Firebase → Authentication → Méthodes de connexion → Microsoft : Client ID + secret.
// Essai avant activation : ajouter ?sso=1 à l'adresse de la page de connexion.
// Comptes existants (email + mot de passe) : à la première connexion Microsoft, le mot de passe
// actuel est demandé UNE fois et les deux connexions sont rattachées au même compte : rôles,
// accès et historique sont conservés.
import { auth } from "./firebase-init.js";
import { OAuthProvider, signInWithPopup, signInWithEmailAndPassword, linkWithCredential } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

export const SSO = {
  actif: false,
  tenant: "e945af82-e70b-4c36-b2cc-bd3eefac161d", // Groupe Établières (seuls ses comptes sont acceptés)
  clientId: "b497e502-821e-4771-bcf6-d0d887e82a5a",
  domaine: "etablieres.fr",
};
export const ssoVisible = () => SSO.actif || new URLSearchParams(location.search).get("sso") === "1";

// demanderMotDePasse(email) → Promise<string|null> : utilisé une seule fois pour rattacher un compte existant.
export async function connexionMicrosoft(demanderMotDePasse) {
  const p = new OAuthProvider("microsoft.com");
  p.setCustomParameters({ tenant: SSO.tenant, prompt: "select_account" });
  p.addScope("openid"); p.addScope("email"); p.addScope("profile");
  try {
    return await signInWithPopup(auth, p);
  } catch (e) {
    if (e?.code !== "auth/account-exists-with-different-credential") throw e;
    const email = e.customData?.email;
    const cred = OAuthProvider.credentialFromError(e);
    const mdp = await demanderMotDePasse(email);
    if (!mdp) throw new Error("Rattachement annulé");
    const r = await signInWithEmailAndPassword(auth, email, mdp);
    if (cred) await linkWithCredential(r.user, cred);
    return r;
  }
}
