// Correction ponctuelle (12/2026) : orthographe et saisies des fiches d'astreinte
// relevées dans le rapport direction du 01/09 au 09/12/2026.
// Une correction ne s'applique que si le texte d'origine est encore présent :
// une fiche modifiée entre-temps n'est pas écrasée. L'ancienne valeur de chaque
// champ corrigé est gardée dans la fiche (champ « correctionAvant »).

const TEXTES = ["motifAppelN1", "description", "decisionN1", "compteRendu"];
// Espaces souples : un retour à la ligne vaut un espace.
const souple = (t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "g");
const ESC = ["Panne esc", "Panne ECS"];

const CORRECTIONS = {
  "INT-00015": [["Mail fait plus passage du pc sécurité", "Mail envoyé et passage au PC sécurité"]],
  "INT-00028": [{ site: "Résidence Valoria", siSite: /^valoria$/i }],
  "INT-00032": [{ champ: "decisionN1", re: /\s*Téléphone du demandeur\s*:\s*\+?[\d .]+\.?/, par: "" }],
  "INT-00035": [{ technicien: "Ronald", siTechnicien: /^ronald chevalier$/i }],
  "INT-00038": [{ champ: "decisionN1", re: /déclenchement du SSI\.\s*$/, par: "déclenchement du SSI, envoi de Yann sur place." }],
  "INT-00039": [["plaque immatriculation suite a une", "plaque d'immatriculation suite à une"], { champ: "decisionN1", re: /([^.\s])\s*$/, par: "$1." }],
  "INT-00040": [["Déplacement N 1 car déjà", "Déplacement du N1, déjà"]],
  "INT-00042": [["suite a la cuisine des jeunes demande prise en compte", "suite à la cuisine des jeunes. Demande prise en compte."]],
  "INT-00043": [ESC, ["Pression 0.3 remise en pression 1b2 test ok", "Pression à 0,3 bar, remise en pression à 1,2 bar. Test OK."]],
  "INT-00044": [ESC, ["Intevention", "Intervention"], { champ: "compteRendu", re: /\s*»\s*$/, par: "" }],
  "INT-00045": [ESC],
  "INT-00046": [["Suite a mon échange", "Suite à mon échange"], [" alarme du au vent je lui est indiqué", " : alarme due au vent. Je lui ai indiqué"], { champ: "decisionN1", re: /([^.\s])\s*$/, par: "$1." }],
  "INT-00178": [ESC],
  "INT-00179": [ESC, ["Déplacement n2", "Déplacement N2"],
    ["Electrodepot pour achat radiateurs et installer a la MNA SGCV avec essai depannage chaudiere.(Ne demarre pas ou coupe rapidement apres allumage)",
     "Achat de radiateurs chez Electro Dépôt et installation à la MNA de SGCV. Essai de dépannage de la chaudière (ne démarre pas ou se coupe rapidement après l'allumage)."]],
  "INT-00192": [["1 etage internat", "1er étage internat"], ["Déplacement n2", "Déplacement N2"], { type: "Électricité", siType: /^plomberie$/i }],
  "INT-00193": [["Fuite d eau", "Fuite d'eau"], ["Mise en securité", "Mise en sécurité"]],
  "INT-00195": [["Problème d accès", "Problème d'accès"]],
};

// Champs à modifier pour une fiche (objet vide si rien à corriger).
function majPour(i) {
  const liste = CORRECTIONS[i.ancienNumero || i.numero]; // numéros d'avant la renumérotation
  if (!liste || i.supprimeLe) return {};
  const maj = {};
  const val = (c) => (c in maj ? maj[c] : i[c]);
  for (const c of liste) {
    if (Array.isArray(c)) {
      for (const champ of TEXTES) { const v = val(champ); if (typeof v === "string" && souple(c[0]).test(v)) maj[champ] = v.replace(souple(c[0]), c[1]); }
    } else if (c.champ) {
      const v = val(c.champ); if (typeof v === "string" && c.re.test(v)) { const n = v.replace(c.re, c.par); if (n !== v) maj[c.champ] = n; }
    } else if (c.site) { if (c.siSite.test(String(i.site || "").trim())) maj.site = c.site; }
    else if (c.technicien) { if (c.siTechnicien.test(String(i.technicien || "").trim())) maj.technicien = c.technicien; }
    else if (c.type) { if (c.siType.test(String(i.type || "").trim())) maj.type = c.type; }
  }
  return maj;
}

// Fiches qui ont encore quelque chose à corriger.
export function correctionsEnAttente(interventions) {
  return (interventions || []).map(i => ({ i, maj: majPour(i) })).filter(x => Object.keys(x.maj).length);
}

export async function appliquerCorrections(interventions, updateIntervention) {
  const aFaire = correctionsEnAttente(interventions);
  const erreurs = [];
  for (const { i, maj } of aFaire) {
    const avant = Object.fromEntries(Object.keys(maj).map(k => [k, i[k] ?? null]));
    try { await updateIntervention(i.id, { ...maj, correctionAvant: { ...(i.correctionAvant || {}), ...avant, le: Date.now() } }); }
    catch (e) { erreurs.push(`${i.numero} : ${e.message || e}`); }
  }
  return { faites: aFaire.length - erreurs.length, erreurs };
}
