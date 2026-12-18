// i18n-menage.js — Traductions de la fiche ménage remplie par les prestataires.
// Choix de la langue à la première ouverture (français, arabe, anglais).
// L'arabe s'affiche de droite à gauche. Les libellés de tâches non traduits
// restent en français (repli), donc on peut compléter au fil de l'eau.
export const LANGUES = [
  { code: "fr", nom: "Français", drapeau: "🇫🇷", rtl: false },
  { code: "ar", nom: "العربية", drapeau: "🇸🇦", rtl: true },
  { code: "en", nom: "English", drapeau: "🇬🇧", rtl: false },
];
export const estRTL = (code) => !!LANGUES.find(l => l.code === code)?.rtl;

// Interface (chrome). {x} = valeur insérée.
const UI = {
  fr: {
    choisirLangue: "Choisissez votre langue", bienvenue: "Bienvenue",
    avantCommencer: "Avant de commencer, indiquez qui vous êtes. Ce téléphone s'en souviendra pour les prochaines fois.",
    prenom: "Prénom", nom: "Nom", societe: "Société", commencer: "Commencer",
    cenestpasmoi: "Ce n'est pas moi", bonjour: "Bonjour", semaine: "Semaine",
    pasDeTache: "Pas de tâche aujourd'hui.", cestParti: "C'est parti ! Touchez une tâche quand elle est faite.",
    toutFait: "Tout est fait, super travail ! 💪", presqueFini: "Presque fini, plus que {n} ! 🔥",
    plusMoitie: "Plus de la moitié, continuez ! ({n} restantes)", bienLance: "Bien lancé ! Encore {n} tâche(s).",
    aucuneTache: "Aucune tâche prévue ce jour-là sur ce site.",
    journeeTerminee: "Journée terminée", toutesFaites: "Toutes les tâches de la journée sont faites. Merci ✨",
    toutFaitBtn: "Tout fait", toutDecocher: "Tout décocher", remarquePlace: "Une remarque ? (produit manquant, souci…)",
    obsGenerales: "Remarques générales de la semaine", terminerEnvoyer: "Terminer et envoyer au responsable",
    rouvrir: "Rouvrir la fiche", enregistrement: "Enregistrement…", enregistre: "Enregistré", pasEnregistre: "Pas enregistré (réseau ?)",
    envoyee: "Fiche envoyée au responsable. Vous pouvez encore la rouvrir pour corriger.",
    validee: "Fiche vérifiée et validée par le responsable. Merci !",
    changer: "Changer de personne sur ce téléphone ?", langue: "Langue",
    avant: "Avant", apres: "Après", photoEnvoi: "Envoi de la photo…", photoOk: "Photo ajoutée",
    photoHorsligne: "Photo gardée — envoi au retour du réseau", supprPhoto: "Supprimer cette photo ?",
  },
  ar: {
    choisirLangue: "اختر لغتك", bienvenue: "مرحباً",
    avantCommencer: "قبل أن تبدأ، عرّف عن نفسك. سيتذكّرك هذا الهاتف في المرّات القادمة.",
    prenom: "الاسم", nom: "اللقب", societe: "الشركة", commencer: "ابدأ",
    cenestpasmoi: "لست أنا", bonjour: "مرحباً", semaine: "الأسبوع",
    pasDeTache: "لا توجد مهام اليوم.", cestParti: "هيا بنا! اضغط على المهمة عند إنجازها.",
    toutFait: "تمّ إنجاز كل شيء، عمل رائع! 💪", presqueFini: "اقتربت من النهاية، بقيت {n}! 🔥",
    plusMoitie: "أكثر من النصف، واصل! (بقيت {n})", bienLance: "بداية جيدة! بقيت {n} مهمة.",
    aucuneTache: "لا توجد مهام مبرمجة في هذا اليوم لهذا الموقع.",
    journeeTerminee: "انتهى يوم العمل", toutesFaites: "تمّ إنجاز جميع مهام اليوم. شكراً ✨",
    toutFaitBtn: "تمّ الكل", toutDecocher: "إلغاء الكل", remarquePlace: "ملاحظة؟ (نقص منتج، مشكلة…)",
    obsGenerales: "ملاحظات عامة للأسبوع", terminerEnvoyer: "إنهاء وإرسال إلى المسؤول",
    rouvrir: "إعادة فتح الورقة", enregistrement: "جارٍ الحفظ…", enregistre: "تمّ الحفظ", pasEnregistre: "لم يُحفظ (شبكة؟)",
    envoyee: "تمّ إرسال الورقة إلى المسؤول. يمكنك إعادة فتحها للتصحيح.",
    validee: "تمّ التحقق من الورقة واعتمادها من المسؤول. شكراً!",
    changer: "تغيير الشخص على هذا الهاتف؟", langue: "اللغة",
    avant: "قبل", apres: "بعد", photoEnvoi: "جارٍ إرسال الصورة…", photoOk: "تمت إضافة الصورة",
    photoHorsligne: "تم حفظ الصورة — سترسل عند عودة الشبكة", supprPhoto: "حذف هذه الصورة؟",
  },
  en: {
    choisirLangue: "Choose your language", bienvenue: "Welcome",
    avantCommencer: "Before you start, tell us who you are. This phone will remember you next time.",
    prenom: "First name", nom: "Last name", societe: "Company", commencer: "Start",
    cenestpasmoi: "Not me", bonjour: "Hello", semaine: "Week",
    pasDeTache: "No task today.", cestParti: "Let's go! Tap a task when it's done.",
    toutFait: "All done, great job! 💪", presqueFini: "Almost done, only {n} left! 🔥",
    plusMoitie: "More than half, keep going! ({n} left)", bienLance: "Good start! {n} task(s) left.",
    aucuneTache: "No task planned for this day at this site.",
    journeeTerminee: "Day finished", toutesFaites: "All of today's tasks are done. Thank you ✨",
    toutFaitBtn: "All done", toutDecocher: "Uncheck all", remarquePlace: "A note? (missing product, issue…)",
    obsGenerales: "General notes for the week", terminerEnvoyer: "Finish and send to manager",
    rouvrir: "Reopen sheet", enregistrement: "Saving…", enregistre: "Saved", pasEnregistre: "Not saved (network?)",
    envoyee: "Sheet sent to the manager. You can still reopen it to correct.",
    validee: "Sheet checked and approved by the manager. Thank you!",
    changer: "Switch person on this phone?", langue: "Language",
    avant: "Before", apres: "After", photoEnvoi: "Sending photo…", photoOk: "Photo added",
    photoHorsligne: "Photo saved — will send when back online", supprPhoto: "Delete this photo?",
  },
};

const JOURS = {
  fr: { LUN: "Lundi", MAR: "Mardi", MER: "Mercredi", JEU: "Jeudi", VEN: "Vendredi", SAM: "Samedi", DIM: "Dimanche" },
  ar: { LUN: "الإثنين", MAR: "الثلاثاء", MER: "الأربعاء", JEU: "الخميس", VEN: "الجمعة", SAM: "السبت", DIM: "الأحد" },
  en: { LUN: "Monday", MAR: "Tuesday", MER: "Wednesday", JEU: "Thursday", VEN: "Friday", SAM: "Saturday", DIM: "Sunday" },
};
// Abréviations pour les onglets de jours (le découpage à 3 lettres casse l'arabe).
const JOURS_COURTS = {
  ar: { LUN: "إثن", MAR: "ثلا", MER: "أرب", JEU: "خمي", VEN: "جمع", SAM: "سبت", DIM: "أحد" },
};

// Zones et tâches. Clé = texte français exact (sites-config.js). Repli : français.
const DATA = {
  // Zones
  "Hall d'entrée & parties communes (RDC)": { ar: "المدخل والأجزاء المشتركة (الطابق الأرضي)", en: "Entrance hall & common areas (ground floor)" },
  "Ascenseur": { ar: "المصعد", en: "Lift" },
  "WC / Sanitaires communs": { ar: "دورات المياه المشتركة", en: "Toilets / shared sanitary" },
  "Laverie": { ar: "غرفة الغسيل", en: "Laundry room" },
  "Bureaux (×2) — RDC": { ar: "المكاتب (عدد ٢) — الطابق الأرضي", en: "Offices (×2) — ground floor" },
  "Escalier central (d'un seul tenant, RDC → 6e)": { ar: "الدرج المركزي (دفعة واحدة، من الأرضي إلى السادس)", en: "Central staircase (in one go, ground → 6th)" },
  "Étage 1 — couloir": { ar: "الطابق ١ — الممر", en: "Floor 1 — corridor" },
  "Étage 2 — couloir": { ar: "الطابق ٢ — الممر", en: "Floor 2 — corridor" },
  "Étage 3 — couloir": { ar: "الطابق ٣ — الممر", en: "Floor 3 — corridor" },
  "Étage 4 — couloir": { ar: "الطابق ٤ — الممر", en: "Floor 4 — corridor" },
  "Étage 5 — couloir": { ar: "الطابق ٥ — الممر", en: "Floor 5 — corridor" },
  "Étage 6 — couloir": { ar: "الطابق ٦ — الممر", en: "Floor 6 — corridor" },
  // Tâches
  "Sols : aspiration & lavage": { ar: "الأرضيات: شفط وغسل", en: "Floors: vacuum & wash" },
  "Sol : aspiration & lavage": { ar: "الأرضية: شفط وغسل", en: "Floor: vacuum & wash" },
  "Porte d'entrée : vitre & poignée": { ar: "باب المدخل: الزجاج والمقبض", en: "Entrance door: glass & handle" },
  "Surfaces & mobilier : dépoussiérage": { ar: "الأسطح والأثاث: إزالة الغبار", en: "Surfaces & furniture: dusting" },
  "Surfaces : dépoussiérage": { ar: "الأسطح: إزالة الغبار", en: "Surfaces: dusting" },
  "Vitres / parois": { ar: "الزجاج / الجدران الزجاجية", en: "Glass / panels" },
  "Parois vitrées": { ar: "الجدران الزجاجية", en: "Glass partitions" },
  "Rails de porte : aspiration": { ar: "مجاري الباب: شفط", en: "Door rails: vacuum" },
  "Nettoyage complet & désinfection": { ar: "تنظيف كامل وتعقيم", en: "Full cleaning & disinfection" },
  "Bouches VMC": { ar: "فتحات التهوية", en: "Ventilation vents" },
  "Vider les poubelles": { ar: "إفراغ سلال المهملات", en: "Empty the bins" },
  "Marches & paliers : aspiration & lavage": { ar: "الدرجات والبسطات: شفط وغسل", en: "Steps & landings: vacuum & wash" },
  "Main courante": { ar: "الدرابزين", en: "Handrail" },
  "Plinthes": { ar: "الألواح السفلية (البلّنثات)", en: "Skirting boards" },
  "Plinthes & mains courantes": { ar: "الألواح السفلية والدرابزين", en: "Skirting boards & handrails" },
  "Couloir : sols aspiration & lavage": { ar: "الممر: شفط وغسل الأرضيات", en: "Corridor: vacuum & wash floors" },
  "Escalier & palier : aspiration & lavage": { ar: "الدرج والبسطة: شفط وغسل", en: "Stairs & landing: vacuum & wash" },
};
const FREQ = {
  fr: (s) => s,
  ar: (s) => s.replace("1X/3 mois", "مرة/٣ أشهر").replace("1X/mois", "مرة/شهر").replace("2X/mois", "مرتان/شهر").replace("1X/semaine", "مرة/أسبوع").replace("2X/semaine", "مرتان/أسبوع").replace("1X/3 mois", "مرة/٣ أشهر"),
  en: (s) => s.replace("1X/3 mois", "1×/3 months").replace("1X/mois", "1×/month").replace("2X/mois", "2×/month").replace("1X/semaine", "1×/week").replace("2X/semaine", "2×/week"),
};

export function creerT(code) {
  const lang = UI[code] ? code : "fr";
  const t = (cle, vars = {}) => { let s = UI[lang][cle] ?? UI.fr[cle] ?? cle; for (const k in vars) s = s.replace(`{${k}}`, vars[k]); return s; };
  t.lang = lang;
  t.rtl = estRTL(lang);
  t.jour = (code3) => (JOURS[lang] || JOURS.fr)[code3] || code3;
  t.jourCourt = (code3) => JOURS_COURTS[lang]?.[code3] || ((JOURS[lang] || JOURS.fr)[code3] || code3).slice(0, 3).toUpperCase();
  t.data = (frTxt) => lang === "fr" ? frTxt : (DATA[frTxt]?.[lang] || frTxt);
  t.freq = (frTxt) => (FREQ[lang] || FREQ.fr)(frTxt);
  return t;
}

const CLE = "smm-langue";
export function lireLangue() { try { return localStorage.getItem(CLE) || ""; } catch { return ""; } }
export function ecrireLangue(code) { try { localStorage.setItem(CLE, code); } catch { /* */ } }
