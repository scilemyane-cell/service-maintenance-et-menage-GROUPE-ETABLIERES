// ia.js — Assistant IA (Gemini, via Firebase AI Logic / « Gemini Developer
// API », utilisable sur le forfait gratuit Spark). À activer une fois dans
// la console Firebase : AI Logic → Commencer → Gemini Developer API.
// Chargé seulement au premier usage (bouton ✨), dans une instance Firebase
// séparée pour ne pas interférer avec le reste de l'appli.
import { firebaseConfig } from "./firebase-config.js";

// Clé de SITE reCAPTCHA Enterprise (publique, faite pour être dans le code) — projet service-maintenance-et-menage.
const CLE_RECAPTCHA = "6LctpDEuAAAAALhTiXeNSZP4c4Xs3_8aLJkK7M9y";
const VERSION = "12.19.0"; // SDK récent : nécessaire pour les modèles Gemini 3.x
// Google retire régulièrement des modèles : on essaie les plus récents d'abord,
// et si Google en recommande un autre dans son message d'erreur, on l'essaie
// aussitôt (mémorisé sur l'appareil).
let MODELES = ["gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash", "gemini-flash-lite-latest", "gemini-3.5-flash-lite"];
// Modèles « lite » : bien plus rapides, suffisants pour corriger un texte court.
const MODELES_RAPIDES = ["gemini-3.8-flash", "gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-flash-latest"];
const memo = (cle) => { try { return localStorage.getItem(cle) || null; } catch { return null; } };
let modeleRapideQuiMarche = memo("etablieres-ia-modele-rapide");
let modeleQuiMarche = memo0("etablieres-ia-modele"); // mémorisé sur l'appareil
function memo0(cle) { try { return localStorage.getItem(cle) || null; } catch { return null; } }
let modeleMemo = null;
let sansThinking = memo0("etablieres-ia-sans-thinking") === "1";

async function modele() {
  if (modeleMemo) return modeleMemo;
  // Version récente du SDK, avec repli sur l'ancienne si elle ne se charge pas.
  let libApp, libAI;
  for (const v of [VERSION, "12.0.0"]) {
    try {
      libApp = await import(`https://www.gstatic.com/firebasejs/${v}/firebase-app.js`);
      libAI = await import(`https://www.gstatic.com/firebasejs/${v}/firebase-ai.js`);
      break;
    } catch (e) { if (v === "12.0.0") throw e; console.warn("SDK IA", v, "indisponible, repli :", e); }
  }
  const { initializeApp, getApps } = libApp;
  const { getAI, getGenerativeModel, GoogleAIBackend } = libAI;
  const app = getApps().find(a => a.name === "ia") || initializeApp(firebaseConfig, "ia");
  // App Check (obligatoire pour l'IA Firebase depuis l'été 2026) : reCAPTCHA Enterprise (Fraud Defense), invisible pour l'utilisateur.
  // Jeton « à usage limité » : un jeton volé ne peut pas être réutilisé.
  let avecAppCheck = false;
  try {
    const v = libApp.SDK_VERSION || VERSION;
    const { initializeAppCheck, ReCaptchaEnterpriseProvider } = await import(`https://www.gstatic.com/firebasejs/${v}/firebase-app-check.js`);
    if (!app.__appCheck) { app.__appCheck = initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(CLE_RECAPTCHA), isTokenAutoRefreshEnabled: true }); }
    avecAppCheck = true;
  } catch (e) { console.warn("App Check indisponible :", e); }
  const ai = getAI(app, { backend: new GoogleAIBackend(), ...(avecAppCheck ? { useLimitedUseAppCheckTokens: true } : {}) });
  modeleMemo = { ai, getGenerativeModel };
  return modeleMemo;
}

// Préchargement (appelé au premier clic dans un champ) : la bibliothèque IA
// est déjà prête quand on clique sur ✨.
export function prechargerIA() { modele().catch(() => {}); }

export async function genererTexte(prompt, { rapide = false, delai = 15000, modeles = null, cleMemo = null, passages = 2 } = {}) {
  const { ai, getGenerativeModel } = await modele();
  let derniereErreur = null;
  const essais = [], erreurs = {};
  // Liste de modèles propre à un usage (ex. lecture de tickets), avec son propre « modèle qui marche » mémorisé.
  const dejaBon = modeles ? memo0(cleMemo) : rapide ? modeleRapideQuiMarche : modeleQuiMarche;
  const base = modeles || (rapide ? [...MODELES_RAPIDES, ...MODELES] : MODELES);
  const ordre = dejaBon ? [dejaBon, ...base.filter(m => m !== dejaBon)] : [...new Set(base)];
  if (sansThinking) ordre.__sansThinking = true;
  // 2 passages : un modèle momentanément surchargé (500/503/429) ou absent
  // (404) → on essaie le suivant ; on repasse une fois après une pause.
  for (let passage = 0; passage < passages; passage++) {
    for (let k = 0; k < ordre.length; k++) {
      const nom = ordre[k];
      try {
        // Sans « réflexion » (thinking) : réponse beaucoup plus rapide pour ces textes courts.
        const m = getGenerativeModel(ai, { model: nom, generationConfig: { maxOutputTokens: rapide ? 1024 : 2048, temperature: 0.3, ...(ordre.__sansThinking ? {} : { thinkingConfig: /gemini-3|latest/.test(nom) ? { thinkingLevel: "MINIMAL" } : { thinkingBudget: 0 } }) } });
        essais.push(nom);
        // 15 s max par modèle : un modèle saturé ne fait pas attendre indéfiniment.
        const r = await Promise.race([m.generateContent(prompt), new Promise((_, rej) => setTimeout(() => rej(new Error(`[503] délai dépassé (${Math.round(delai / 1000)} s)`)), delai))]);
        const t = r.response.text();
        // Réponse coupée (plafond de longueur atteint, souvent à cause de la
        // « réflexion » du modèle) : on ne la rend jamais, on passe au suivant.
        const fin = r.response.candidates?.[0]?.finishReason;
        if (fin && /MAX_TOKENS/i.test(String(fin))) { erreurs[nom] = "réponse coupée (MAX_TOKENS)"; continue; }
        if (t && t.trim()) {
          if (modeles) { try { if (cleMemo) localStorage.setItem(cleMemo, nom); } catch {} }
          else if (rapide) { modeleRapideQuiMarche = nom; try { localStorage.setItem("etablieres-ia-modele-rapide", nom); } catch {} }
          else { modeleQuiMarche = nom; try { localStorage.setItem("etablieres-ia-modele", nom); } catch {} }
          return t.trim();
        }
      } catch (e) {
        derniereErreur = e;
        const msg = String(e?.message || e);
        if (!erreurs[nom]) erreurs[nom] = (msg.match(/\[\d{3}[^\]]*\][^.]*/) || [msg])[0].slice(0, 90);
        // Réglage « sans réflexion » refusé (400 / invalid argument) : on réessaie sans, et on s'en souvient.
        if ((/thinking|\[400|invalid argument/i.test(msg)) && !ordre.__sansThinking) { ordre.__sansThinking = true; sansThinking = true; try { localStorage.setItem("etablieres-ia-sans-thinking", "1"); } catch {} k--; continue; }
        const conseille = msg.match(/use (?:models\/)?(gemini-[\w.\-]+)/i)?.[1];
        if (conseille && !ordre.includes(conseille)) ordre.splice(k + 1, 0, conseille);
        const passager = /\[(500|502|503|504|429)|high demand|overloaded|unavailable|RESOURCE_EXHAUSTED|try again/i.test(msg);
        const absent = /not found|404|unsupported|is not supported|\[400|invalid argument/i.test(msg);
        if (!passager && !absent) { passage = 2; break; } // autre erreur : inutile d'insister
      }
    }
    if (passage < passages - 1) await new Promise(r => setTimeout(r, 4000));
  }
  const msg = String(derniereErreur?.message || derniereErreur || "Réponse vide");
  let conseil = "";
  if (/high demand|overloaded|\[50[0-4]|429|RESOURCE_EXHAUSTED/i.test(msg)) conseil = "Les serveurs IA de Google sont momentanément saturés — réessaie dans une minute.";
  else if (/API_KEY_SERVICE_BLOCKED|blocked|are blocked/i.test(msg)) conseil = "La clé API de l'appli bloque ce service : Google Cloud → API et services → Identifiants → ta clé « Browser key » → Restrictions d'API → ajouter « Firebase AI Logic API » (et « Generative Language API »).";
  else if (/has not been used|not.*enabled|SERVICE_DISABLED/i.test(msg)) conseil = "Service pas encore actif (l'activation peut prendre quelques minutes) — réessaie dans 5 min.";
  else if (/PERMISSION_DENIED|403/i.test(msg)) conseil = "Accès refusé par Google — vérifie AI Logic → Paramètres (fournisseur « Gemini Developer API »).";
  else if (/Failed to fetch dynamically imported module|Importing a module script failed/i.test(msg)) conseil = "Le module IA n'a pas pu être chargé (réseau ou version).";
  const e = new Error((conseil ? conseil + " " : "") + `Modèles essayés : ${Object.entries(erreurs).slice(0, 4).map(([n, m]) => `${n} → ${m}`).join(" | ") || "aucun"}. Détail : ` + msg.slice(0, 200));
  throw e;
}

// Compte rendu d'intervention rédigé à partir des champs du formulaire.
// Le compte rendu décrit CE QUE LE TECHNICIEN A FAIT SUR PLACE : l'appel au
// N1, la décision et la validation du déplacement sont déjà affichés à part
// dans la fiche, ils servent seulement de contexte et ne sont pas racontés.
export async function redigerCompteRendu(f) {
  try { return await redigerCompteRenduIA(f); }
  catch (e) { console.warn("IA indisponible, repli sur le correcteur orthographique :", e); const t = [f.description, f.compteRendu].filter(x => x && x.trim()).join("\n").trim(); if (!t) throw e; return corrigerOrthographe(t); }
}
async function redigerCompteRenduIA(f) {
  const texte = [f.description, f.compteRendu].filter(t => t && t.trim()).join("\n").trim()
    || (f.type ? `Intervention ${f.type}` : "");
  const contexte = [
    f.type && `Type : ${f.type}`,
    f.sansDeplacement && `Traité par téléphone, sans déplacement`,
  ].filter(Boolean).join("\n");
  return nettoyerReponseIA(await genererTexte(`Corrige et mets au propre le texte ci-dessous, écrit (souvent dicté) par un technicien de maintenance. C'est SON compte rendu d'intervention.
Règles strictes :
- Renvoie UNIQUEMENT le texte corrigé : une seule version, pas de proposition, pas d'alternative, pas de commentaire, pas d'introduction (« Voici… »), pas de guillemets, pas de Markdown.
- Garde ses mots, son ordre et sa longueur autant que possible : corrige l'orthographe, la grammaire, la ponctuation, et reformule seulement ce qui est mal dit ou incompréhensible.
- N'ajoute RIEN : aucun fait, cause, résultat, matériel, chiffre, conseil ni « suite à donner » qui ne soit pas dans le texte. N'ajoute ni titre ni rubrique.
- Écris comme si c'était lui (phrases simples, style professionnel de terrain).
${contexte ? `\nContexte (à ne pas recopier) :\n${contexte}\n` : ""}
Texte à corriger :
${texte}`));
}

// Reformule proprement la décision / consigne du N1 (1 à 2 phrases).
export async function reformulerDecision(f) {
  try { return await reformulerDecisionIA(f); }
  catch (e) { console.warn("IA indisponible, repli sur le correcteur orthographique :", e); if (!String(f.decisionN1 || "").trim()) throw e; return corrigerOrthographe(f.decisionN1); }
}
// Demande de l'appelant, notée par le cadre N1 pendant l'appel : mise au propre, sans rien inventer.
export async function reformulerDemandeAppelant(f) {
  try { return await reformulerDemandeIA(f); }
  catch (e) { console.warn("IA indisponible, repli sur le correcteur orthographique :", e); if (!String(f.motifAppelN1 || "").trim()) throw e; return corrigerOrthographe(f.motifAppelN1); }
}
async function reformulerDemandeIA(f) {
  return nettoyerReponseIA(await genererTexte(`Corrige et mets au propre la demande de la personne qui a appelé l'astreinte, notée rapidement par le cadre d'astreinte (N1).
Renvoie UNIQUEMENT le texte corrigé : une seule phrase claire, pas de proposition, pas d'alternative, pas d'introduction, pas de guillemets, pas de Markdown.
Garde ses mots et le sens exact, corrige l'orthographe et la tournure, n'ajoute aucun fait.
${f.site ? `Contexte (à ne pas recopier) : site ${f.site}\n` : ""}Texte à corriger : ${f.motifAppelN1}`));
}
async function reformulerDecisionIA(f) {
  return nettoyerReponseIA(await genererTexte(`Corrige et mets au propre la décision ou consigne notée par le cadre d'astreinte (N1).
Renvoie UNIQUEMENT le texte corrigé : une seule version, pas de proposition, pas d'alternative, pas d'introduction, pas de guillemets, pas de Markdown.
Garde ses mots et le sens exact, corrige l'orthographe et la tournure, n'ajoute aucun fait.
${f.motifAppelN1 ? `Contexte (à ne pas recopier) : ${f.motifAppelN1}\n` : ""}Texte à corriger : ${f.decisionN1}`));
}

// Filet de sécurité : retire une éventuelle intro (« Voici le texte corrigé : »),
// les guillemets englobants et les astérisques si le modèle en ajoute malgré tout.
function nettoyerReponseIA(t) {
  let out = String(t || "").replace(/\*\*/g, "").trim();
  out = out.replace(/^(voici|voilà|proposition|texte corrigé|version corrigée)[^\n]*:\s*\n?/i, "").trim();
  out = out.replace(/^["«“]\s*([\s\S]*?)\s*["»”]$/, "$1").trim();
  return out;
}

// Commentaire intervenant d'une demande (Suivi des demandes) : met au propre
// les notes du technicien, sans rien inventer.
// Correction orthographe / grammaire GRATUITE et rapide (LanguageTool,
// serveurs européens, sans compte) : corrige les fautes sans changer le
// sens ni reformuler. Utilisée en priorité pour les commentaires, actions et
// réponses ; l'IA Gemini ne sert plus qu'en secours.
// Complément au correcteur : notes de terrain du type « réparation réaliser »,
// « robinet changer » → participe passé accordé (« réparation réalisée »).
// Ne touche pas « à changer », « pour réparer », « il faut commander »…
const VERBES_NOTES = ["realiser", "effectuer", "terminer", "changer", "remplacer", "reparer", "commander", "poser", "installer", "nettoyer",
  "verifier", "controler", "regler", "debloquer", "deboucher", "fixer", "livrer", "demonter", "remonter", "graisser", "purger", "resserrer",
  "serrer", "valider", "signaler", "traiter", "securiser", "condamner", "reposer", "recoller", "repeindre", "refaire", "faire"];
const AVANT_INFINITIF = new Set(["a", "à", "pour", "de", "d", "faut", "doit", "doivent", "va", "vont", "peut", "peuvent", "pouvoir", "veut", "veulent",
  "souhaite", "souhaitent", "faire", "fait", "sans", "avant", "apres", "après", "devra", "devront", "prevoir", "prévoir", "merci", "et", "ou", "ne", "se", "s", "me", "te", "le", "la", "les", "l", "en", "y"]);
const FEMININS = /(tion|sion|ure|ee|ée|ie|ette|elle|ence|ance|ade|ise|ine|eille|aille|ouille|ere|ère|oire|ude|ite)$/i;
const FEMININS_MOTS = new Set(["porte", "fuite", "serrure", "poignee", "poignée", "fenetre", "fenêtre", "vitre", "ampoule", "prise", "chaudiere", "chaudière",
  "piece", "pièce", "chasse", "douche", "baignoire", "lampe", "plaque", "cle", "clé", "clef", "boite", "boîte", "vmc", "gache", "gâche", "charniere", "charnière",
  "poubelle", "table", "chaise", "armoire", "cuisine", "salle", "chambre", "commande", "barre", "grille", "tuyauterie", "canalisation", "evacuation", "évacuation",
  "bonde", "cuvette", "vanne", "pompe", "ventilation", "hotte", "plinthe", "dalle", "tringle", "rampe", "marche", "main", "cloison", "peinture", "moquette", "gaine", "sonde", "carte", "batterie", "pile"]);
const MASCULINS_MOTS = new Set(["mitigeur", "robinet", "joint", "radiateur", "ballon", "chauffe-eau", "wc", "lavabo", "evier", "évier", "siphon", "interrupteur",
  "neon", "néon", "store", "volet", "cylindre", "verrou", "groom", "placard", "tiroir", "lit", "matelas", "sommier", "carreau", "carrelage", "plafond", "mur", "sol",
  "tableau", "disjoncteur", "detecteur", "détecteur", "extincteur", "compteur", "thermostat", "circulateur", "flexible", "abattant", "mecanisme", "mécanisme", "devis", "travail", "travaux", "nettoyage", "remplacement", "depannage", "dépannage", "diagnostic", "controle", "contrôle"]);
const sansAccent = (m) => m.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function accordParticipes(texte) {
  return texte.replace(/([\p{L}'’-]+)(\s+)([\p{L}]+)(?=\s*(?:[.,;:!?]|$|\s+(?:et|par|le|ce|ok|fait|termin)))/gu, (tout, avant, esp, verbe) => {
    const v = sansAccent(verbe);
    if (!VERBES_NOTES.includes(v)) return tout;
    const a = sansAccent(avant.replace(/^.*['’]/, ""));
    if (AVANT_INFINITIF.has(a) || AVANT_INFINITIF.has(avant.toLowerCase())) return tout;
    const brut = avant.toLowerCase();
    const pluriel = /[sx]$/.test(brut) && !["devis", "prix", "choix", "sas", "gaz", "bas", "bois", "dos", "puits", "radis", "tapis", "repas", "travaux"].includes(brut) || brut === "travaux";
    const singulier = pluriel ? brut.replace(/[sx]$/, "") : brut;
    const fem = !MASCULINS_MOTS.has(singulier) && !MASCULINS_MOTS.has(brut) && (FEMININS_MOTS.has(singulier) || FEMININS.test(singulier));
    // On repart de la forme du texte (accents éventuellement déjà corrigés).
    let p = v === "faire" ? "fait" : v === "refaire" ? "refait" : v === "repeindre" ? "repeint" : verbe.slice(0, -2) + "é";
    p = p.replace(/^r[eé]a/i, (m) => m[0] + "éa").replace(/^([rR])ep/, "$1ép").replace(/^([rR])eg/, "$1ég").replace(/^([dD])eb/, "$1éb").replace(/^([dD])em/, "$1ém").replace(/^([vV])er/, "$1ér").replace(/^([sS])ec/, "$1éc").replace(/^([cC])ontrol/, "$1ontrôl");
    if (fem) p += "e";
    if (pluriel) p += "s";
    return avant + esp + p;
  });
}

// Garde-fous du correcteur : LanguageTool ne connaît pas nos fournisseurs,
// prénoms, sites ni références (« sonepar » → « sonner » !). Un mot inconnu
// n'est corrigé que si la suggestion est le même mot à un accent / une lettre
// près ; les noms connus ne sont jamais touchés (juste mis en majuscule).
const NOMS = ["Sonepar", "Tereva", "Cedeo", "Brossette", "Rexel", "Yesss", "Legrand", "Leroy Merlin", "Castorama", "Brico Dépôt", "Point P", "Würth", "Wurth", "Trenois",
  "Otis", "Schindler", "Kone", "Dalkia", "Engie", "Veolia", "Saur", "Enedis", "Grdf", "Atlantic", "Thermor", "Saunier Duval", "Frisquet", "Viessmann", "De Dietrich", "Aldes",
  "Ronald", "Lionel", "Harmonie", "Camileia", "Agropolis", "Établières", "Etablières", "Vendée Habitat", "Écol'eau", "Svdp", "Aga"];
const PROTEGES = new Set(["ref", "réf", "refs", "aga", "svdp", "vmc", "ecs", "cta", "pac", "tgbt", "baes", "ssi", "rdc", "bat", "bât", "log", "apt", "appt", "ch", "sdb", "wc", "ok", "rdv", "tel", "tél", "mail", "sav", "bt", "dt", "n1", "n2"]);
NOMS.forEach(n => PROTEGES.add(sansAccent(n)));
const MOTS_APPLI = new Set();
// Noms de sites / personnes de l'appli, ajoutés par les écrans qui les connaissent.
export function ajouterMotsConnus(liste) { (liste || []).forEach(t => String(t || "").split(/[\s/,()«»"-]+/).forEach(m => { if (m.length > 2) MOTS_APPLI.add(sansAccent(m)); })); }
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function suggestionSure(orig, rempl, m) {
  const mots = orig.split(/[\s'’-]+/).filter(Boolean);
  // Référence, code, sigle, nom avec majuscule interne : on ne touche pas.
  if (mots.some(w => /\d/.test(w) || (w.length > 1 && w === w.toUpperCase() && /\p{L}/u.test(w)) || /\p{Ll}\p{Lu}/u.test(w))) return false;
  if (mots.some(w => PROTEGES.has(sansAccent(w)) || MOTS_APPLI.has(sansAccent(w)))) return false;
  const typo = m?.rule?.issueType === "misspelling" || /TYPOS|MORFOLOGIK|HUNSPELL/i.test(`${m?.rule?.category?.id || ""} ${m?.rule?.id || ""}`);
  if (!typo) return true; // grammaire, accord, ponctuation : on garde
  const a = sansAccent(orig), b = sansAccent(rempl);
  if (a === b) return true;                 // accent / majuscule
  if (/\s/.test(rempl) && a.replace(/\s/g, "") === b.replace(/[\s'’-]/g, "")) return true; // mots collés
  if (/^\p{Lu}/u.test(orig)) return false;  // mot inconnu en majuscule = nom propre
  return a.length >= 4 && distance(a, b) <= (a.length >= 8 ? 2 : 1);
}
function nomsPropres(t) {
  NOMS.forEach(n => {
    const re = new RegExp(`(^|[^\\p{L}])(${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\p{L}])`, "giu");
    t = t.replace(re, (x, av) => av + (n.length <= 4 ? n.toUpperCase() : n));
  });
  return t;
}

// Texte tapé TOUT EN MAJUSCULES : le correcteur ne corrige pas les mots en
// capitales (pris pour des sigles) → on repasse en minuscules (phrase normale)
// en gardant les sigles connus (VMC, AGA…) et les références (N°, codes).
function sortirDesMajuscules(texte) {
  const lettres = texte.replace(/[^\p{L}]/gu, ""), maj = lettres.replace(/[^\p{Lu}]/gu, "");
  if (lettres.length < 8 || maj.length / lettres.length < 0.7) return texte;
  return texte.toLowerCase()
    .replace(/[\p{L}\d'’-]+/gu, (m) => (/\d/.test(m) || PROTEGES.has(sansAccent(m)) && m.length <= 4 ? m.toUpperCase() : m))
    .replace(/(^|[.!?]\s+)(\p{Ll})/gu, (x, a, c) => a + c.toUpperCase());
}
// « intervention prévu » → « intervention prévue » (participes irréguliers courants).
const IRREGULIERS = { prevu: "prévu", prevus: "prévu", fait: "fait", faits: "fait", mis: "mis", remis: "remis", pris: "pris", repris: "repris", recu: "reçu", recus: "reçu", vu: "vu", vus: "vu" };
function accordIrreguliers(texte) {
  return texte.replace(/([\p{L}'’-]+)(\s+)(pr[ée]vus?|re[çc]us?)\b/giu, (tout, nom, esp, part) => {
    const base = IRREGULIERS[sansAccent(part)]; if (!base) return tout;
    const n = nom.toLowerCase(), pl = /[sx]$/.test(n) && !["devis", "prix", "choix", "travaux"].includes(n) || n === "travaux";
    const sing = pl ? n.replace(/[sx]$/, "") : n;
    if (["le", "la", "les", "l", "un", "une", "est", "sont", "a", "ont", "pas", "bien", "mal"].includes(sansAccent(sing))) return tout;
    const fem = !MASCULINS_MOTS.has(sing) && (FEMININS_MOTS.has(sing) || FEMININS.test(sing));
    let r = base + (fem ? "e" : "") + (pl ? "s" : "");
    if (part[0] === part[0].toUpperCase() && part !== part.toLowerCase()) r = r.charAt(0).toUpperCase() + r.slice(1);
    return nom + esp + r;
  });
}

export async function corrigerOrthographe(texte, { participes = true, heuristiques = true, prudent = false } = {}) {
  texte = sortirDesMajuscules(texte);
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch("https://api.languagetool.org/v2/check", {
      method: "POST", signal: ctrl.signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ text: texte, language: "fr", level: "picky" }),
    });
    if (!res.ok) throw new Error(`LanguageTool ${res.status}`);
    const { matches = [] } = await res.json();
    let out = texte;
    // On applique la première suggestion de chaque faute, de la fin vers le début,
    // SAUF quand elle risque de dénaturer un nom (fournisseur, personne, réf.).
    [...matches].sort((a, b) => b.offset - a.offset).forEach(m => {
      const r = m.replacements?.[0]?.value;
      if (r == null) return;
      const orig = texte.slice(m.offset, m.offset + m.length);
      if (!suggestionSure(orig, r, m)) return;
      // Relecture d'un texte déjà rédigé : seulement les vraies fautes, pas les conseils de style (synonymes…).
      if (!heuristiques && /style|register|locale|duplication/i.test(`${m.rule?.issueType || ""} ${m.rule?.category?.id || ""}`)) return;
      // Sans l'IA (repli), on reste prudent : fautes de frappe / accents / ponctuation / majuscules seulement.
      // Les « corrections » de grammaire du correcteur seul créaient des fautes (« commander » → « commandé »,
      // « dès qu'elle arrive » → « arrivant »).
      if (prudent) {
        const typo = m.rule?.issueType === "misspelling" || /TYPOS|MORFOLOGIK|HUNSPELL/i.test(`${m.rule?.category?.id || ""} ${m.rule?.id || ""}`);
        const forme = /PUNCTUATION|TYPOGRAPHY|CASING|WHITESPACE/i.test(m.rule?.category?.id || "") || /whitespace|typographical/i.test(m.rule?.issueType || "");
        if (!typo && !forme) return;
      }
      out = out.slice(0, m.offset) + r + out.slice(m.offset + m.length);
    });
    out = nomsPropres(out);
    if (participes && heuristiques) out = accordParticipes(out);
    if (heuristiques) out = accordIrreguliers(out);
    out = out.replace(/\s+([,.])/g, "$1").replace(/^\s*(\p{Ll})/u, (x, c) => c.toUpperCase()).trim();
    if (out && !/[.!?…]$/.test(out)) out += ".";
    return out;
  } finally { clearTimeout(t); }
}

// Relecture du texte rendu par l'IA avec le correcteur (LanguageTool), SANS nos règles maison
// (accords devinés) : rattrape les fautes que l'IA laisse ou crée (« à changé », « il sont »…).
async function relire(t) {
  try { return await corrigerOrthographe(t, { participes: false, heuristiques: false }); } catch { return t; }
}
const GARDE_TEMPS = `RÈGLE ABSOLUE SUR LES VERBES : ne change jamais le temps ni le mode d'un verbe. Après « à », « pour », « de », « sans », « va / vais / allons / vont », « dois / doit / devons », « peux / peut / pouvons », « faut », « faire », un verbe reste à l'INFINITIF (« passer changer le joint », « à réparer », « il faut vérifier »).`;

// Message adressé à un demandeur (réponse Camileia) : correction minimale, le ton et les temps
// restent ceux de l'auteur — surtout pas de reformulation.
export async function corrigerMessage(texte) {
  const notes = String(texte || "").trim();
  try {
    let t = await genererTexte(`Tu corriges l'orthographe d'un message écrit par un technicien de maintenance à la personne qui a fait une demande d'intervention.
Corrige UNIQUEMENT : fautes d'orthographe, de frappe et de dictée vocale, accents, accords, ponctuation, majuscules.
NE CHANGE PAS : le sens, le ton, l'ordre des idées, les mots choisis quand ils sont corrects, les noms, les chiffres, les dates, la signature. N'ajoute rien, n'enlève rien.
${GARDE_TEMPS}
Exemples :
- « bonjour on passe demain matin changer le robinet » → « Bonjour, on passe demain matin changer le robinet. »
- « la piece est commander on vous tien au courant » → « La pièce est commandée, on vous tient au courant. »
Réponds UNIQUEMENT par le message corrigé, sans guillemets, sans Markdown.

Message :
${notes}`);
    t = String(t || "").replace(/^["«»\s]+|["«»\s]+$/g, "").replace(/\*\*/g, "").trim();
    const motsT = t.split(/\s+/).length, motsN = notes.split(/\s+/).length;
    if (t && t.length <= Math.max(60, notes.length * 1.5) && (motsT >= Math.ceil(motsN * 0.8) || notes.length < 25)) return relire(t);
  } catch (e) { console.warn("IA indisponible, repli sur le correcteur orthographique :", e); }
  return corrigerOrthographe(notes, { participes: false, heuristiques: false, prudent: true });
}

// Notes de terrain souvent télégraphiques (« devis valider interventions le 21
// et 22 octobre ») : le simple correcteur ne sait ni accorder ni rétablir
// « validé » / « les 21 et 22 ». On demande d'abord à l'IA (consigne stricte,
// sans rien inventer) ; si elle est indisponible ou part trop loin, repli sur
// le correcteur orthographique.
export async function redigerCommentaireDemande(f) {
  ajouterMotsConnus(f.mots);
  const notes = String(f.notes || "").trim();
  try {
    let t = await genererTexte(`Tu corriges une note écrite vite par un technicien de maintenance (Groupe Établières), dans le champ « commentaire » d'une demande d'intervention.
OBJECTIF : un français correct et professionnel, en gardant EXACTEMENT le sens. Phrases courtes, mais complètes : rajoute les articles et petits mots manquants (le, la, du, de…).
À CORRIGER : orthographe, accords (genre et nombre), participe passé à la place d'un infinitif SEULEMENT quand le mot décrit une chose déjà faite et n'est précédé d'aucun petit mot (« devis valider » → « devis validé », « fuite reparer » → « fuite réparée »), articles et prépositions manquants ou faux (« le 21 et 22 octobre » → « les 21 et 22 octobre »), ponctuation entre les idées, majuscule en début de phrase, noms propres (Vendée Habitat, Sonepar…).
INTERDIT : ajouter une information, une cause, une action, une date, un résultat ou une formule de politesse qui n'est pas écrite ; supprimer un nom, une initiale, une référence, un chiffre ; transformer une question ou un message adressé à quelqu'un en constat (garde la question, le destinataire et la signature).
Exemples :
- « devis valider interventions le 21 et 22 octobre » → « Devis validé, interventions les 21 et 22 octobre. »
- « joint siphon changer fuite stopper » → « Joint de siphon changé, fuite stoppée. »
- « changer disjoncteur general du logement fait » → « Disjoncteur général du logement changé. »
- « bonjour julie as tu relancer l entreprise ? VB » → « Bonjour Julie, as-tu relancé l'entreprise ? VB »
${GARDE_TEMPS}
Réponds UNIQUEMENT par le texte corrigé, sans guillemets, sans Markdown.

Contexte de la demande (ne pas recopier) : ${f.descr || "—"}

Texte à corriger :
${notes}`); // modèle complet : les modèles « lite » créaient des fautes
    t = String(t || "").replace(/^["«»\s]+|["«»\s]+$/g, "").replace(/\*\*/g, "").trim();
    // Garde-fous : ni trop longue (invention), ni tronquée (« en attente d'un »).
    const motsT = t.split(/\s+/).length, motsN = notes.split(/\s+/).length;
    if (t && t.length <= Math.max(60, notes.length * 2) && (motsT >= Math.ceil(motsN * 0.7) || notes.length < 25)) return relire(t);
  } catch (e) { console.warn("IA indisponible, repli sur le correcteur orthographique :", e); }
  return corrigerOrthographe(notes, { participes: false, heuristiques: false, prudent: true });
}

// Descriptif d'une NOUVELLE demande : c'est ce qui ne va pas ou ce qu'il faut
// faire (« changer disjoncteur general logement » → « Changer le disjoncteur
// général du logement. »). Surtout PAS de participe passé (« changé »), qui
// ferait croire que c'est déjà fait.
export async function redigerDescriptifDemande(f) {
  ajouterMotsConnus(f.mots);
  const notes = String(f.notes || "").trim();
  try {
    let t = await genererTexte(`Tu corriges le descriptif d'une DEMANDE d'intervention de maintenance (Groupe Établières), écrit vite, souvent en dictée vocale.
C'est une demande : elle décrit un problème à régler ou un travail À FAIRE, pas quelque chose de déjà fait.
OBJECTIF : un français correct, clair et professionnel, en phrases courtes mais complètes, en gardant EXACTEMENT le sens.
À CORRIGER : toutes les fautes d'orthographe, de frappe et de dictée vocale (mots mal reconnus), accents, accords, articles et petits mots manquants (le, la, du, de, dans…), ponctuation, majuscules, noms propres.
Les actions demandées s'écrivent à l'INFINITIF (« Changer… », « Remplacer… », « Vérifier… »). Un verbe écrit au participe passé (« changé », « réparé ») dans une demande est presque toujours une faute de dictée pour l'infinitif : corrige-le.
INTERDIT : ajouter une cause, une action, un lieu, une date ou un détail qui n'est pas écrit ; supprimer un nom, un n° de logement, une référence, un chiffre ; ajouter une formule de politesse.
Exemples :
- « Changé disjoncteur général du logement. » → « Changer le disjoncteur général du logement. »
- « fuite sous evier cuisine sa coule depuis hier » → « Fuite sous l'évier de la cuisine, ça coule depuis hier. »
- « volet roulant chambre bloquer en bas » → « Volet roulant de la chambre bloqué en bas. »
- « verifier radiateur sdb froid » → « Vérifier le radiateur de la salle de bain, il est froid. »
Réponds UNIQUEMENT par le texte corrigé, sans guillemets, sans Markdown.

Texte à corriger :
${notes}`); // modèle complet : les modèles « lite » créaient des fautes
    t = String(t || "").replace(/^["«»\s]+|["«»\s]+$/g, "").replace(/\*\*/g, "").trim();
    const motsT = t.split(/\s+/).length, motsN = notes.split(/\s+/).length;
    if (t && t.length <= Math.max(60, notes.length * 2) && (motsT >= Math.ceil(motsN * 0.7) || notes.length < 25)) return relire(t);
  } catch (e) { console.warn("IA indisponible, repli sur le correcteur orthographique :", e); }
  // Repli : correcteur seul, sans transformer les infinitifs en participes.
  return corrigerOrthographe(notes, { participes: false, heuristiques: false, prudent: true });
}

// Lecture d'un justificatif de note de frais (photo de ticket de péage, carburant,
// parking, repas…) : l'IA renvoie type, montant TTC, date et libellé. Plusieurs
// tickets sur la même photo → un élément par ticket.
export async function lireTicket({ data, mime = "image/jpeg" }) {
  const b64 = String(data || "").split(",")[1] || "";
  if (!b64) throw new Error("Image vide");
  const t = await genererTexte([{ text: `Tu lis un ou plusieurs justificatifs de frais (France) pour une note de frais : ticket de péage, ticket de carburant, parking, restaurant, hôtel, transport…
Pour CHAQUE ticket visible sur l'image, donne :
- "type" : un seul mot parmi "peage", "carburant", "parking", "repas", "hotel", "transport", "autre"
- "montant" : montant total TTC payé, en euros, nombre avec un point décimal (ex. 54.20)
- "date" : date du ticket au format AAAA-MM-JJ (vide si illisible)
- "heure" : heure du ticket au format HH:MM (vide si absente)
- "commercant" : enseigne ou société (ex. "Vinci Autoroutes", "TotalEnergies")
- "libelle" : description courte utile (ex. "Péage A83 Nantes → Sainte-Hermine", "Gazole 32,5 L")
N'invente rien : un champ illisible reste vide (montant 0).
Réponds UNIQUEMENT par un tableau JSON, sans Markdown. Exemple : [{"type":"peage","montant":4.6,"date":"2026-12-03","heure":"08:42","commercant":"Vinci Autoroutes","libelle":"Péage A87 La Roche-sur-Yon"}]` }, { inlineData: { data: b64, mimeType: mime } }], {
    // Tickets : modèles stables d'abord (les plus récents étaient saturés), 20 s max chacun.
    // Modèles « Lite » d'abord : 2 à 3 fois plus rapides, suffisants pour lire un ticket de caisse ; 12 s max chacun.
    delai: 12000, cleMemo: "etablieres-ia-modele-ticket-v2", passages: 1,
    modeles: ["gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-flash-latest"],
  });
  const m = t.match(/\[[\s\S]*\]/) || t.match(/\{[\s\S]*\}/);
  let r; try { r = JSON.parse(m ? m[0] : t); } catch { throw new Error("Réponse de l'IA illisible"); }
  const TYPES = ["peage", "carburant", "parking", "repas", "hotel", "transport", "autre"];
  return (Array.isArray(r) ? r : [r]).map(x => ({
    type: TYPES.includes(String(x?.type || "").toLowerCase()) ? String(x.type).toLowerCase() : "autre",
    montant: Math.round((parseFloat(String(x?.montant ?? 0).replace(",", ".")) || 0) * 100) / 100,
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(x?.date || "")) ? x.date : "",
    heure: /^\d{1,2}:\d{2}$/.test(String(x?.heure || "")) ? String(x.heure).padStart(5, "0") : "",
    commercant: String(x?.commercant || "").slice(0, 80),
    libelle: String(x?.libelle || "").slice(0, 160),
  }));
}
