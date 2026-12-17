// ============================================================
// Structure des fiches de traçabilité ménage, transcrite depuis
// les documents Word fournis (un fichier par site MNA).
// Chaque tâche peut porter une fréquence indicative (ex. "1X/MOIS")
// affichée à titre informatif ; l'agent coche le(s) jour(s) où la
// tâche a réellement été faite.
// ============================================================

const DAYS = ["LUN", "MAR", "MER", "JEU", "VEN"];
const LMV = ["LUN", "MER", "VEN"]; // La Moutonnerie et Studio : lundi, mercredi, vendredi

function room(name, days, tasks) {
  return { name, days, tasks: tasks.map(t => (typeof t === "string" ? { label: t } : t)) };
}

export const SITES = [
  {
    id: "svdp",
    name: "Maison MNA Saint Vincent de Paul",
    dispositif: "Dispositif MNA",
    rooms: [
      room("Bureau", ["MAR"], [
        "Plinthes", "Poignées & interrupteurs", "Sols : aspirateur & lavage",
        "Surfaces : dépoussiérage", "Nettoyage vitres", "Vider les poubelles",
      ]),
      room("Infirmerie", DAYS, [
        "Désinfecter surfaces", "Sols : aspiration & lavage", "Plinthes, poignées, interrupteurs",
      ]),
      room("Escalier", DAYS, [
        "Balayage et serpillage des marches", "Nettoyage des rampes",
        "Poussières rebords", "Plinthes & interrupteurs",
      ]),
      room("Salon", DAYS, [
        "Sols : aspirateur & lavage", "Poussières mobiliers",
        "Nettoyage vitres, poignées & interrupteurs", "Vider les poubelles", "Plinthes & VMC",
      ]),
      room("Cuisine", DAYS, [
        "Nettoyer plan de travail, évier, sol, placards (aspirateur et lavage)",
        { label: "Électroménager : four, frigo, lave-linge, congélateur", freq: "2X/semaine" },
        { label: "Four", freq: "1X/semaine" },
        { label: "Micro-ondes", freq: "2X/semaine" },
        "Vider les poubelles",
        "Désinfection zone de contact",
        { label: "Plinthes", freq: "1X/mois" },
        { label: "Nettoyer les vitres", freq: "1X/3 mois" },
        { label: "VMC", freq: "1X/3 mois" },
        "Poignées & interrupteurs",
      ]),
      room("RDC — salle d'eau et WC", DAYS, [
        "WC : nettoyer & détartrage + poubelle",
        "Douche et lavabo : désinfection",
        "Sol : aspirateur et lavage",
        { label: "VMC & murs", freq: "2X/mois" },
        { label: "Plinthes", freq: "1X/mois" },
        { label: "Vitres", freq: "1X/3 mois" },
        "Poignées & interrupteurs",
      ]),
      room("Local API", DAYS, [
        { label: "Nettoyage frigo", freq: "1X/mois" },
        "Aspirateur & lavage sol",
        "Nettoyage poignées & interrupteurs",
        "Surface mobilier",
        { label: "Plinthes & VMC", freq: "1X/mois" },
      ]),
      room("Entrée", DAYS, [
        "Aspirateur & lavage du sol",
        { label: "Vitres & porte d'entrée", freq: "2X/mois" },
        "Désinfection poignées & interrupteurs",
        { label: "Plinthes", freq: "1X/mois" },
      ]),
      room("1er étage — salle d'eau (1)", DAYS, [
        "Aspirateur & lavage sols",
        "Douche & lavabo : nettoyage",
        { label: "Aérations & plinthes", freq: "1X/mois" },
        "Poignées & interrupteurs",
      ]),
      room("1er étage — salle d'eau (2)", DAYS, [
        "Douche, lavabo : désinfection",
        "Aspirateur & lavage sols & murs",
        { label: "Plinthes", freq: "1X/mois" },
        "Poignées & interrupteurs",
      ]),
      room("WC", DAYS, [
        "WC : nettoyage & détartrage, poubelle",
      ]),
    ],
    literie: true,
  },
  {
    id: "dr",
    name: "Maison MNA DR",
    dispositif: "Dispositif MNA",
    rooms: [
      room("Bureau", ["MAR"], [
        "Plinthes", "Poignées & interrupteurs", "Sols : aspirateur & lavage",
        "Surfaces : dépoussiérage", "Nettoyage vitres", "Vider les poubelles",
      ]),
      room("Salle de sport", ["MAR"], [
        "Désinfecter surfaces", "Sols : aspiration & lavage", "Plinthes, poignées, interrupteurs",
      ]),
      room("Escalier", DAYS, [
        "Balayage et serpillage des marches", "Nettoyage des rampes",
        "Poussières rebords", "Plinthes & interrupteurs",
      ]),
      room("Salon", DAYS, [
        "Sols : aspirateur & lavage", "Poussières mobiliers",
        "Nettoyage vitres, poignées & interrupteurs", "Vider les poubelles", "Plinthes & VMC",
      ]),
      room("Cuisine", DAYS, [
        "Nettoyer plan de travail, évier, sol, placards (aspirateur et lavage)",
        { label: "Électroménager : four, frigo, lave-linge, congélateur", freq: "2X/semaine" },
        { label: "Four", freq: "1X/semaine" },
        { label: "Micro-ondes", freq: "2X/semaine" },
        "Vider les poubelles",
        "Désinfection zone de contact",
        { label: "Plinthes", freq: "1X/mois" },
        { label: "Nettoyer les vitres", freq: "1X/3 mois" },
        { label: "VMC", freq: "1X/3 mois" },
        "Poignées & interrupteurs",
      ]),
      room("RDC — salle d'eau et WC", DAYS, [
        "WC : nettoyer & détartrage + poubelle",
        "Douche et lavabo : désinfection",
        "Sol : aspirateur et lavage",
        { label: "VMC & murs", freq: "2X/mois" },
        { label: "Plinthes", freq: "1X/mois" },
        { label: "Vitres", freq: "1X/3 mois" },
        "Poignées & interrupteurs",
      ]),
      room("Local API", DAYS, [
        { label: "Nettoyage frigo", freq: "1X/mois" },
        "Aspirateur & lavage sol",
        "Nettoyage poignées & interrupteurs",
        "Surface mobilier",
        { label: "Plinthes & VMC", freq: "1X/mois" },
      ]),
      room("Couloir", DAYS, [
        "Aspirateur & lavage sol",
        "Nettoyage poignées et interrupteurs",
        { label: "Plinthes", freq: "1X/mois" },
      ]),
      room("Entrée", DAYS, [
        "Aspirateur & lavage du sol",
        { label: "Vitres & porte d'entrée", freq: "2X/mois" },
        "Désinfection poignées & interrupteurs",
        { label: "Plinthes", freq: "1X/mois" },
      ]),
      room("1er étage — salle d'eau", DAYS, [
        "Aspirateur & lavage sols",
        "Douche & lavabo : nettoyage",
        { label: "Aérations & plinthes", freq: "1X/mois" },
        "Poignées & interrupteurs",
      ]),
      room("1er étage — salle d'eau + WC", DAYS, [
        "WC : nettoyage & détartrage, poubelle",
        "Douche, lavabo : désinfection",
        "Aspirateur & lavage sols & murs",
        { label: "Plinthes", freq: "1X/mois" },
        "Poignées & interrupteurs",
      ]),
    ],
    literie: true,
  },
  {
    id: "aga",
    name: "Maison MNA AGA",
    dispositif: "Dispositif MNA",
    rooms: [
      room("Bureau", ["JEU"], [
        "Plinthes", "Poignées & interrupteurs", "Sols : aspirateur & lavage",
        "Surfaces : dépoussiérage", "Nettoyage vitres", "Vider les poubelles", "WC",
      ]),
      room("Salon", DAYS, [
        "Sols : aspirateur & lavage", "Poussières mobiliers",
        "Nettoyage vitres, poignées & interrupteurs", "Vider les poubelles", "Plinthes & VMC",
      ]),
      room("Cuisine", DAYS, [
        "Nettoyer plan de travail, évier, sol, placards (aspirateur et lavage)",
        { label: "Électroménager : four, frigo, lave-linge, congélateur", freq: "2X/semaine" },
        { label: "Four", freq: "1X/semaine" },
        { label: "Micro-ondes", freq: "2X/semaine" },
        "Vider les poubelles",
        "Désinfection zone de contact",
        { label: "Plinthes", freq: "1X/mois" },
        { label: "Nettoyer les vitres", freq: "1X/3 mois" },
        { label: "VMC", freq: "1X/3 mois" },
        "Poignées & interrupteurs",
      ]),
      room("Local API", DAYS, [
        { label: "Nettoyage frigo", freq: "1X/mois" },
        "Aspirateur & lavage sol",
        "Nettoyage poignées & interrupteurs",
        "Surface mobilier",
        { label: "Plinthes & VMC", freq: "1X/mois" },
      ]),
      room("Couloir", DAYS, [
        "Aspirateur & lavage sol",
        "Nettoyage poignées et interrupteurs",
        { label: "Plinthes", freq: "1X/mois" },
      ]),
    ],
    literie: true,
  },
  {
    id: "moutonnerie",
    name: "Maison MNA La Moutonnerie",
    dispositif: "Dispositif MNA",
    rooms: [
      room("Cuisine", LMV, [
        "Nettoyer plan de travail, évier, sol, placards (aspirateur et lavage)",
        { label: "Électroménager : four, frigo, lave-linge, congélateur", freq: "2X/semaine" },
        { label: "Four", freq: "1X/semaine" },
        { label: "Micro-ondes", freq: "2X/semaine" },
        "Vider les poubelles",
        "Désinfection zone de contact",
        { label: "Plinthes", freq: "1X/mois" },
        { label: "Nettoyer les vitres", freq: "1X/3 mois" },
        { label: "VMC", freq: "1X/3 mois" },
        "Poignées & interrupteurs",
      ]),
      room("Salon", LMV, [
        "Sols : aspirateur & lavage", "Poussières mobiliers",
        "Nettoyage vitres, poignées & interrupteurs", "Vider les poubelles", "Plinthes & VMC",
      ]),
      room("WC", LMV, [
        "WC : nettoyage & détartrage, poubelle",
        "Sol : aspirateur et lavage",
        "Poignées & interrupteurs",
      ]),
      room("Salle de bain", LMV, [
        "Douche / baignoire et lavabo : désinfection",
        "Sol : aspirateur et lavage",
        { label: "VMC & murs", freq: "2X/mois" },
        { label: "Plinthes", freq: "1X/mois" },
        "Poignées & interrupteurs",
      ]),
      room("Couloir", LMV, [
        "Aspirateur & lavage sol",
        "Nettoyage poignées et interrupteurs",
        { label: "Plinthes", freq: "1X/mois" },
      ]),
      room("Studio — cuisine / salon", LMV, [
        "Nettoyer plan de travail, évier, sol, placards (aspirateur et lavage)",
        { label: "Électroménager : four, frigo, micro-ondes", freq: "2X/semaine" },
        "Vider les poubelles",
        "Désinfection zone de contact",
        "Poussières mobiliers",
        "Nettoyage vitres, poignées & interrupteurs",
        { label: "Plinthes & VMC", freq: "1X/mois" },
      ]),
      room("Studio — WC", LMV, [
        "WC : nettoyage & détartrage, poubelle",
        "Sol : aspirateur et lavage",
        "Poignées & interrupteurs",
      ]),
      room("Studio — salle d'eau", LMV, [
        "Douche et lavabo : désinfection",
        "Sol : aspirateur et lavage",
        { label: "VMC & murs", freq: "2X/mois" },
        { label: "Plinthes", freq: "1X/mois" },
        "Poignées & interrupteurs",
      ]),
    ],
    literie: true,
  },
  {
    id: "la-ferme",
    name: "Maison MNA La Ferme",
    dispositif: "Dispositif MNA",
    rooms: [
      room("Bureau", LMV, [
        "Plinthes", "Poignées & interrupteurs", "Sols : aspirateur & lavage",
        "Surfaces : dépoussiérage", "Nettoyage vitres", "Vider les poubelles",
      ]),
      room("Cuisine", LMV, [
        "Nettoyer plan de travail, évier, sol, placards (aspirateur et lavage)",
        { label: "Électroménager : four, frigo, lave-linge, congélateur", freq: "2X/semaine" },
        { label: "Four", freq: "1X/semaine" },
        { label: "Micro-ondes", freq: "2X/semaine" },
        "Vider les poubelles",
        "Désinfection zone de contact",
        { label: "Plinthes", freq: "1X/mois" },
        { label: "Nettoyer les vitres", freq: "1X/3 mois" },
        { label: "VMC", freq: "1X/3 mois" },
        "Poignées & interrupteurs",
      ]),
      room("Salon", LMV, [
        "Sols : aspirateur & lavage", "Poussières mobiliers",
        "Nettoyage vitres, poignées & interrupteurs", "Vider les poubelles", "Plinthes & VMC",
      ]),
      room("Salle d'eau", LMV, [
        "Douche et lavabo : désinfection",
        "Sol : aspirateur et lavage",
        { label: "VMC & murs", freq: "2X/mois" },
        { label: "Plinthes", freq: "1X/mois" },
        "Poignées & interrupteurs",
      ]),
      room("WC", LMV, [
        "WC : nettoyage & détartrage, poubelle",
        "Sol : aspirateur et lavage",
        "Poignées & interrupteurs",
      ]),
      room("Étage — salon", LMV, [
        "Sols : aspirateur & lavage", "Poussières mobiliers",
        "Nettoyage vitres, poignées & interrupteurs", "Vider les poubelles", "Plinthes & VMC",
      ]),
      room("Étage — cuisine", LMV, [
        "Nettoyer plan de travail, évier, sol, placards (aspirateur et lavage)",
        { label: "Électroménager : four, frigo, lave-linge, congélateur", freq: "2X/semaine" },
        { label: "Four", freq: "1X/semaine" },
        { label: "Micro-ondes", freq: "2X/semaine" },
        "Vider les poubelles",
        "Désinfection zone de contact",
        { label: "Plinthes", freq: "1X/mois" },
        { label: "Nettoyer les vitres", freq: "1X/3 mois" },
        { label: "VMC", freq: "1X/3 mois" },
        "Poignées & interrupteurs",
      ]),
      room("Étage — WC", LMV, [
        "WC : nettoyage & détartrage, poubelle",
        "Sol : aspirateur et lavage",
        "Poignées & interrupteurs",
      ]),
      room("Étage — salle d'eau", LMV, [
        "Douche et lavabo : désinfection",
        "Sol : aspirateur et lavage",
        { label: "VMC & murs", freq: "2X/mois" },
        { label: "Plinthes", freq: "1X/mois" },
        "Poignées & interrupteurs",
      ]),
    ],
    literie: true,
  },
  {
    id: "residence-daoud",
    name: "Résidence",
    dispositif: "Daoud Mahdi",
    rooms: [
      room("Parties communes", DAYS, [
        "Sols : aspirateur & lavage",
        "Poussières mobiliers",
        "Nettoyage vitres, poignées & interrupteurs",
        "Vider les poubelles intérieures",
        "Plinthes",
      ]),
      room("Espaces verts", ["LUN"], [
        { label: "Tonte / entretien pelouse", freq: "1X/semaine" },
        { label: "Taille haies et arbustes", freq: "selon saison" },
        "Ramassage des déchets extérieurs",
        { label: "Arrosage", freq: "selon besoin" },
      ]),
      room("Poubelles", ["LUN", "JEU"], [
        "Sortie des poubelles (bacs à la rue)",
        "Rentrée des bacs",
        { label: "Nettoyage des containers", freq: "1X/mois" },
      ]),
    ],
    literie: false,
  },
  {
    id: "haras-vendee",
    name: "Haras de Vendée",
    dispositif: "Daoud Mahdi",
    rooms: [
      room("Ménage général", DAYS, [
        "Sols : aspirateur & lavage",
        "Poussières mobiliers",
        "Nettoyage vitres, poignées & interrupteurs",
        "Vider les poubelles",
        "Plinthes",
      ]),
    ],
    literie: false,
  },
  {
    // Résidence Cécile Sauvage — ménage réalisé par une entreprise extérieure.
    // RDC + 6 étages, escalier central. Passages lundi / mercredi / vendredi (3 h/jour).
    // Parties communes à chaque passage ; étages répartis sur les 3 jours (2/jour) ;
    // bureaux le mercredi (personne sur place). Préconisations : mail « Cahier des
    // charges ménage - C.S » de la résidence (Vanessa Mahé, déc. 2026), fréquences
    // ajustées par Valentin (VMC tous les 3 mois, pas à chaque passage).
    id: "cecile-sauvage",
    name: "Résidence Cécile Sauvage",
    dispositif: "Résidence Cécile Sauvage",
    rooms: [
      room("Hall d'entrée & parties communes (RDC)", LMV, [
        "Sols : aspiration & lavage",
        "Porte d'entrée : vitre & poignée",
        "Surfaces & mobilier : dépoussiérage",
      ]),
      room("Ascenseur", LMV, [
        "Vitres / parois",
        "Rails de porte : aspiration",
        "Sol : aspiration & lavage",
      ]),
      room("WC / Sanitaires communs", ["LUN", "VEN"], [
        "Nettoyage complet & désinfection",
        "Sols : aspiration & lavage",
        { label: "Bouches VMC", freq: "1X/3 mois" },
      ]),
      room("Laverie", ["LUN", "VEN"], [
        "Sols : aspiration & lavage",
        "Surfaces : dépoussiérage",
      ]),
      room("Bureaux (×2) — RDC", ["MER"], [
        "Sols : aspiration & lavage",
        "Parois vitrées",
        "Surfaces : dépoussiérage",
        "Vider les poubelles",
      ]),
      room("Étage 1 — couloir & escalier", ["LUN"], [
        "Couloir : sols aspiration & lavage",
        "Escalier & palier : aspiration & lavage",
        "Plinthes & main courante",
      ]),
      room("Étage 2 — couloir & escalier", ["LUN"], [
        "Couloir : sols aspiration & lavage",
        "Escalier & palier : aspiration & lavage",
        "Plinthes & main courante",
      ]),
      room("Étage 3 — couloir & escalier", ["MER"], [
        "Couloir : sols aspiration & lavage",
        "Escalier & palier : aspiration & lavage",
        "Plinthes & main courante",
      ]),
      room("Étage 4 — couloir & escalier", ["MER"], [
        "Couloir : sols aspiration & lavage",
        "Escalier & palier : aspiration & lavage",
        "Plinthes & main courante",
      ]),
      room("Étage 5 — couloir & escalier", ["VEN"], [
        "Couloir : sols aspiration & lavage",
        "Escalier & palier : aspiration & lavage",
        "Plinthes & main courante",
      ]),
      room("Étage 6 — couloir & escalier", ["VEN"], [
        "Couloir : sols aspiration & lavage",
        "Escalier & palier : aspiration & lavage",
        "Plinthes & main courante",
      ]),
    ],
    literie: false,
  },
];

export function findSite(id) {
  return SITES.find(s => s.id === id) || SITES[0];
}
