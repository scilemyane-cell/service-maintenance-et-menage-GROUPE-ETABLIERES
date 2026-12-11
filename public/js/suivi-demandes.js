import { differerSiSaisieDate } from "./saisie-dates.js";
import { capturerAncre, restaurerAncre } from "./ancre-scroll.js";
import { redessinDonnees, redessinFait, memeDonnees } from "./rendu-differe.js";
// Tableau de bord "Suivi des demandes d'intervention" — reprend le fichier
// Excel externe (hors appli, "SG_Suivi_Demandes_GroupeEtablieres") que les
// demandeurs continuent de remplir. Depuis cette version, la vue "Tableau"
// n'est PLUS une photo figée : les demandes vivent dans Firestore
// (collection `demandes`) et les techniciens peuvent changer le statut,
// l'intervenant et ajouter un commentaire DIRECTEMENT dans l'appli.
//
// Le lien avec le fichier Excel se fait en deux temps :
//  1) IMPORT (fait une fois, bouton réservé aux éditeurs) : charge les
//     lignes du fichier Excel dans Firestore. Un réimport n'écrase jamais
//     une demande déjà présente (comparaison sur le numéro `n°`), donc pas
//     de perte du travail déjà fait par un technicien dans l'appli.
//  2) RESYNCHRO vers Excel (pas encore automatique) : il reste à mettre en
//     place l'écriture retour dans le fichier SharePoint via l'API
//     Microsoft Graph, pour que les statuts changés ici se reflètent aussi
//     côté demandeurs. Tant que ce n'est pas fait, l'app est la référence
//     à jour, mais l'Excel peut retarder.
//
// Deux vues :
//  - "Tableau" (vue par défaut) : liste ligne par ligne des demandes
//    (vivantes, Firestore), filtrable (statut/urgence/site/association/
//    recherche), triée par urgence puis date — pour VRAIMENT traiter le
//    fichier, pas juste regarder des chiffres.
//  - "Statistiques" : l'ancien tableau de bord (cumul + une page par mois),
//    qui reste pour l'instant une photo figée mise à jour manuellement par
//    Claude à chaque envoi du fichier Excel par Valentin.
import { esc } from "./astreinte-logic.js";
import { watchDemandes, importerDemandes, updateDemande, lireToutesDemandes, estEnPause, demandeClose, estSupprimee } from "./firestore-data.js";
import { renderStatsDemandes } from "./suivi-demandes-stats.js";
import { renderPrestataires } from "./prestataires.js";
import { renderParSite, blocActionHTML, blocRetourHTML, brancherActions, ouvrirSite, ouvrirDemandeSeule, resetVueSites } from "./suivi-demandes-sites.js";
import { watchUsers } from "./users-data.js";
import { capturerSaisies, restaurerSaisies } from "./saisies-preservees.js";
import { recupererDepuisCopie, deposerMisesAJour, lireDerniereSynchro, regrouperDoublonsImport, comparerAvecFichier, doublonsDecalage, relierDoublonsDecalage, reprendreSynchro, recalerSurFichier, lireFichierDemandes, appliquerRecalage, pairesTatouage, deposerTatouage, MAX_TATOUAGE, ENTETE_ID } from "./demandes-sharepoint.js";
import { getGraphTokenSilentOnly } from "./graph-auth.js";

const COULEUR_STATUT = { "Réalisé": "var(--teal)", "En cours / à traiter": "var(--gold)", "Annulé": "var(--red)" };
const COULEUR_ASSOCIATION = { "Agropolis": "var(--gold)", "École": "var(--teal)", "Armonia": "var(--violet)", "Autres": "var(--text-dim)" };
const COULEUR_URGENCE = { "Normal": "var(--teal)", "Urgent": "var(--gold)", "À planifier": "var(--text-dim)", "Non renseignée": "var(--border)", "Critique": "var(--red)" };
const ORDRE_URGENCE = { "Critique": 0, "Urgent": 1, "À planifier": 2, "Non renseignée": 3, "Normal": 4 };
const DEMANDES_SEED_NOM = "SG_Suivi_Demandes_GroupeEtablieres.xlsx"; // extrait du 27/09/2026
const STATUTS_TRAITES = ["Réalisé", "Annulé"]; // ce qui n'est PAS "à traiter"

// Données individuelles ligne par ligne (dictionnaire-encodées pour rester
// compactes : sites/associations/types/urgences/statuts/intervenants sont
// des tableaux de libellés, et chaque ligne référence leur index).
const DEMANDES_SEED = {"sites":["AGRO - Direction","Cafétéria","EDP","EDP Fontenay-le-Comte","EDP La-Roche-sur-Yon","Ecole de Bijouterie","Fontenay le Comte","Lot 1 MNA - AGA","Lot 1 MNA - AGA SA","Lot 1 MNA - Bureaux","Lot 1 MNA - Douanier Rousseau","Lot 1 MNA - La Ferme","Lot 1 MNA - La Moutonnerie","Lot 1 MNA - Saint Vincent de Paul","Lot 1 MNA - Saint-Vincent de Paul","Lot 3 MNA - Challans","Lot 3 MNA - Coëx","Lot 3 MNA - La Yole","Lot 3 MNA - Saint-Christophe de Ligneron","Lot 3 MNA - Saint-Gilles-Croix de Vie","Lot 3 MNA - Saint-Jean de Monts","Lycée","Non renseigné","RS - Agro RS","RS - Cécile Sauvage","RS - La Yole","RS - Le Bois Blanc","RS - Le Cap","RS - Le Mail","RS - Le Relais","RS - Les Prêles","RS - Les Trois Portes","RS- Le Mail","Restaurant scolaire","Siège","Sup Agri","Sup Management","Sup Santé Animale","Sup Social","lycée","siège","tous sites MNA"],"assocs":["Agropolis","Armonia","Autres","École"],"types":["","Autre","Déchets / Encombrants","Espaces verts / Extérieurs","Maintenance / Travaux","Nettoyage","Sécurité"],"urgences":["Critique","Non renseignée","Normal","Urgent","À planifier"],"statuts":["Annulé","Autre","Commande en cours","Demande de devis","En attente de date d'intervention","Intervenant sollicité","Non renseigné","Planifié","Pris en compte","Réalisé"],"intervenants":["","Externe SG","Externe site","Interne SG","Interne site","MFouet","PES"],"extrait":"27/09/2026","rows":[["SG-001","2026-01-28",23,0,4,"moissisures sdb",4,7,0,"","2026-06-05","","Visite du logement S24/2026","157","",""],["SG-002","2026-04-29",23,0,4,"Tablette lavabo à refixer",2,8,3,"","2026-06-08","Ronald","","47","",""],["SG-003","2026-04-29",23,0,4,"abattant WC à changer",2,8,3,"","2026-06-08","Ronald","prendre dans le 34 (non louable)","47","",""],["SG-004","2026-04-29",23,0,4,"un bout de la cuvette s'est détaché",2,8,3,"","2026-06-08","Ronald","prendre dans le 34 (non louable)","47","",""],["SG-005","2024-10-18",8,0,4,"humidité + tâche au plafond (relance le 07/12)",4,1,1,"","2026-06-05","","Devis reçu 3144€ pour réaliser les travaux / rénovation par PODELIHA => Quelle suite à donner ?","178","Anaïs",""],["SG-006","2024-12-07",8,0,4,"moisisure dans la salle de bain",4,3,1,"","2026-06-05","","Attente Devis","159","Anaïs",""],["SG-007","2026-06-02",5,3,4,"faire le nécessaire pour les différentes installations en atelier pour la rentrée (voir récapitulatif envoyé à Valentin)",3,8,3,"2026-08-18","","","","Ateliers divers + salles de travail","Elise",""],["SG-008","2025-12-02",29,0,4,"Constater les fissures présente dans le logement notamment côté lit faut-il faire quelque chose ?",4,3,1,"","2026-06-05","Mickaël Fouet","A planifier en fonciton de l'occupation du résident","8","",""],["SG-009","2025-12-11",29,0,4,"Ajouter une serrure à la porte des toilettes",4,3,1,"","","BA Menuiserie","Demande de devis à réaliser","Communs","",""],["SG-010","2026-04-08",29,0,4,"peinture qui s'écaille au plafond de la salle de bain au dessus de la douche",4,3,1,"","2026-06-05","Mickaël Fouet","A planifier en fonciton de l'occupation du résident","6","",""],["SG-011","2026-04-28",29,0,4,"fuite sous le lavabo salle de bain",2,8,3,"","","Yann","A Planifier/ eau coupée","19","",""],["SG-012","2026-04-28",29,0,4,"gonds porte salle de bain à revoir",2,3,1,"","","BA Menuiserie","Demande de devis à réaliser","19","",""],["SG-013","2026-04-28",29,0,4,"judas extérieur à remettre",2,3,1,"","","BA Menuiserie","Demande de devis à réaliser","19","",""],["SG-014","2026-04-28",29,0,4,"moisissure derrière compteur eau",2,1,1,"","","Vendée Habitat","suspiscion de fuite sous dalle au niveau des compteurs / COntact Vendée Habitat car garantie décennale à déclencher","19","",""],["SG-015","2026-04-28",29,0,4,"manque bout de manette volet roulant",2,3,1,"","","BA Menuiserie","Demande de devis à réaliser","19","",""],["SG-016","2026-04-28",29,0,1,"Plus de commode/pied de table mal réparé, à remplacer ?",2,7,3,"","2026-06-05","Wendy","Commande à réaliser","19","",""],["SG-017","2026-07-17",3,1,4,"Remise en place des grilles de ventilation au niveau du self",3,8,0,"","","","","Self","Fabien V",""],["SG-018","2026-07-06",6,3,4,"Evacuation des eaux usées du local carton est constament pleine",3,0,0,"","","","doublon","Local carton","Julie G",""],["SG-019","2026-09-10",30,0,4,"les plaques de cuisson chauffent très mal = l'eau ne bout jamais",2,5,0,"2026-09-29","","","","6","Vanessa D","OUI"],["SG-020","2026-03-24",25,0,4,"Salle de bain : Changement miroir usure avancée",1,8,0,"2026-08-04","","Écol'eau","HC- devis validé en attente d'instalation","2","",""],["SG-021","2026-03-24",25,0,4,"Salle de bain : Rouille radiateur salle de bain, possibilité de repeindre ou nettoyer pour rendre plus esthétique?",1,8,0,"2026-08-20","","Écol'eau","","2","",""],["SG-022","2026-05-19",25,0,4,"Goutte à goutte régulier dans les toilettes (bruits réguliers dans le réservoir)",1,8,0,"","","Ronald","","2","",""],["SG-023","2026-09-17",30,0,4,"Néon SDB ne fonctionne plus",2,5,0,"2026-09-29","","","","8","Vanessa D","OUI"],["AOUT","2026-07-21",25,0,4,"Frigo HS",2,8,3,"2026-08-04","","Saisonnier","VD : logt vide à ce jour","2","Vanessa D",""],["SG-025","2026-09-03",27,0,4,"Volet roulant gauche du logement A104 ne fonctionne plus alors que j'ai changé la pile il y a 2 mois",3,8,1,"","2026-09-17","Vendée Habitat","Ent. JP GAUTIER","A104","JULIE D","OUI"],["SG-026",null,25,0,4,"VMC SDB /CUISINE HS",4,8,0,"2026-08-20","","Écol'eau","Pb VMC - Devis pour reprise totale du réseau VMC","11","",""],["SG-190","2026-06-15",28,0,4,"vmc qui ne fonctionne pas",2,0,0,"","","","","5","Nadège RAPIN","OUI"],["SG-028",null,25,0,4,"Radiateur rouillé",4,8,0,"2026-08-20","","Écol'eau","","11","",""],["SG-029","2026-04-28",25,0,4,"Repeindre compteur électrique après un Dégât des eaux: demande du 29/01/2026 + revoir la peinture du séjour",2,8,1,"","2026-06-05","Écol'eau","fait par Mickael Fouet","12","",""],["SG-030","2026-05-12",25,0,4,"Mettre un frigo neuf",2,8,1,"","2026-06-05","Écol'eau","","12","",""],["SG-031","2026-09-03",38,3,4,"Désinstaller climatiseurs",2,8,0,"2026-09-17","","","","Salles de classe","Clémence G",""],["SG-032","2026-06-30",25,0,4,"nettoyer siphon cuisine",2,1,1,"","","","HC-Demande de devis PES - Nettoyage logement","12","Vanessa D",""],["SG-033","2026-06-30",25,0,4,"radiateur à fixer",2,8,3,"2026-08-20","","Écol'eau","","12","Vanessa D",""],["SG-034","2026-06-30",25,0,4,"néon SDB à changer",2,8,3,"","","Ronald","","12","Vanessa D",""],["SG-035","2026-06-30",25,0,4,"Daaf périmé",2,8,3,"","","","","12","Vanessa D",""],["SG-036","2026-06-30",25,0,4,"passer un petit coup sur la cuvette des WC",2,8,1,"","","Ronald","HC-Demande de devis PES - Nettoyage logement","12","Vanessa D",""],["SG-037","2026-06-30",25,0,4,"nettoyer la SDB",2,8,1,"","","Ronald","HC-demande de devis PES- nettoyage logement","12","Vanessa D",""],["SG-038","2026-04-24",25,0,4,"Porte des WC dégondée ou déboitée ?",1,8,0,"","","Ronald","","13","",""],["SG-039","2026-05-12",25,0,4,"Porte coulissante du placard de l'entrée coulisse très difficilement",1,8,0,"2026-08-20","","Écol'eau","","13","",""],["SG-040","2026-05-12",25,0,4,"la vmc fait beaucoup de bruit",4,8,1,"","","Écol'eau","Voir avec ecol'eau","13","",""],["SG-041","2026-05-12",25,0,4,"Bouton poussoire wc à changer",2,8,1,"","2026-06-05","Écol'eau","","13","",""],["SG-042",null,22,2,0,"sanitaire 4 : manque un film occultant à une fenêtre",3,5,0,"","","","","la Margerie","",""],["SG-043","2026-05-12",25,0,4,"dessus de la bonde de la douche cassé",2,8,1,"","2026-06-05","Écol'eau","","13","",""],["SG-044","2026-05-07",25,0,4,"Radiateur salle de bain complètement rouillé - prévoir changement ou produit anti-rouille",4,8,0,"","2026-06-05","","HC- désencombrement et ménage OK","14","",""],["SG-045","2026-05-07",25,0,4,"Désencombrement complet du logement (déchets à évacuer suite abandon)",2,8,1,"","2026-06-05","Net 85","ok","14","",""],["SG-046","2026-05-07",25,0,4,"Devis ménage à prévoir après désencombrement et travaux",2,8,0,"","2026-06-05","","HC- désencombrement et ménage OK","14","",""],["SG-047","2026-05-07",25,0,4,"Changement luminaire dans les toilettes",4,8,0,"","2026-06-05","Ronald","HC- désencombrement et ménage OK","14","",""],["SG-048","2026-05-07",25,0,4,"Fuite robinet cuisine",4,8,0,"","2026-06-05","Ronald","JG : 24/07/26 : Fuite toujours présente","14","",""],["SG-049","2026-05-07",25,0,4,"Placard de l'entrée : étagère à refixer",4,8,0,"","2026-06-05","Ronald","HC- désencombrement et ménage OK","14","",""],["SG-050","2026-05-07",25,0,4,"Sol et peinture très âbimé, revoir l'état après désencombrement / ménage",2,0,0,"","2026-06-05","","HC- désencombrement et ménage OK JG - Après ménage le sol et la peinture peuvent rester en l'état pour le moment","14","",""],["SG-051","2026-06-23",25,0,4,"Detecteur de fumée à changer - périmé depuis 2025",2,8,0,"","","Ronald","","14","Julie G",""],["SG-052","2026-07-22",28,0,2,"demander des containers poubelle supplémentaires",2,6,0,"","","","Faire demande à assistante.sg@etablieres.fr","","Nadège R",""],["SG-053","2026-09-01",28,0,3,"enlever \"receptacle \" en pierre servant de cendriers et mettre des cendriers à tous les étages",2,0,0,"","","","doublon","","Nadège R",""],["SG-054","2025-11-21",30,0,4,"Serrure qui semble tourner dans le vide avec la clef, mais à l'intérieur de la pièce le verrou semble tourné correctement. Impossibilité d'ouvrir le bureau depuis le couloir 01/12/25 : Cela fonctionne correctement mais il faudrait y jeter un oeil",1,0,0,"","","","RAS","Bureau Gardien","",""],["SG-055","2025-12-11",30,0,4,"Fuite au niveau du robinet de la cuisine (Joint ou ensemble du robinet)",1,0,1,"2025-08-18","","Écol'eau","RAS","6","",""],["SG-056","2026-03-26",30,0,4,"Refaire joint évier (âbimé à l'entrée du résident il y a un mois)",1,0,1,"2026-08-18","","Écol'eau","RAS","30","",""],["SG-057","2026-04-09",30,0,4,"Syphon de l'évier cuisine qui joint",1,0,1,"2026-08-18","","Écol'eau","RAS","10","",""],["SG-058","2026-03-23",37,3,4,"Prise à l'accueil du salon de toilettage qui se décolle du mur",2,0,3,"","","","Cloison modifiée","","BRETEAU",""],["SG-059","2025-07-17",6,3,4,"Remplacer serrure baie du Hall hydraulique à Pissotte Photo adressée ce jour par mail à : servicemaintenance@etablieres.fr",1,0,0,"","","","la clé à été retrouvé et donné à rémi","","",""],["SG-060","2026-06-10",27,0,4,"changer pile du volet roulant",2,0,0,"","","","Charge Locataire","A104","Julie D","OUI"],["SG-061","2026-06-15",27,0,4,"changer pile du volet roulant",2,0,0,"","","","Charge Locataire","A202","Julie D","OUI"],["SG-062","2026-06-17",1,1,1,"Installation d'un répéteur (ou autre) pour augmenter le débit internet. Le TPE captant de manère aléatoire le signal : les clients ne peuvent utiliser leur CB",3,0,1,"","2026-06-18","Atemis","FL : J'ai changé le degré d'urgence. Il n'y a pas de mise en danger des biens et des personnes. Nous sollicitons nos prestataires ce jour (ATEMIS et/ou Central Com) Merci de faire un mail à support.informatique@etablieres.fr","Ligne de self","Fabien VARY",""],["SG-063","2026-08-10",28,0,4,"remetre nouvelle porte de placard à la place du rideau à l'entrée",2,0,0,"","","","","42","Nadège R",""],["SG-064","2026-06-24",6,3,4,"Banquettes dossiers en bois",2,0,0,"2026-09-09","","","","Salle de restaurant","Julie G.",""],["SG-065","2026-06-24",6,3,4,"Peinture murs",2,0,0,"","","","doublon","Salle de restaurant","Julie G.",""],["SG-066","2026-06-24",6,3,5,"Puits de lumière",2,0,0,"2026-09-09","","","","Cuisine","Julie G.",""],["SG-067","2026-06-24",6,3,5,"Vitres extérieures salle de classe restaurant",2,0,0,"2026-09-09","","","","Salle de restaurant","Julie G.",""],["SG-068","2026-07-10",30,0,4,"Eau très chaude uniquement, n'arrive pas à avoir d'eau froide",2,0,0,"2026-08-18","","Écol'eau","RAS","28","Vanessa D","OUI"],["SG-069","2025-08-04",25,0,4,"Moisissures plafond SDB + écaillement peinture",1,0,0,"","","Mickaël Fouet","Pb VMC - Devis pour reprise totale du réseau VMC","33","",""],["SG-070","2025-01-14",25,0,4,"PB MOISSISSURES PLAFOND SDB +++ (pb de santé ASTHME)",3,0,0,"","","Mickaël Fouet","Pb VMC - Devis pour reprise totale du réseau VMC 24/07 : Le plafond avait été repeint mais je ne sais pas si le problème VMC a été corrigé","33","",""],["SG-071","2026-06-30",25,0,4,"2 vis tringle penderie à fixer ou retirer",2,0,3,"","","","","35","Vanessa D",""],["SG-072","2026-09-01",29,0,4,"poignée congélateur à réparer ou à changer",2,0,0,"","","","","8","Nadège R",""],["SG-073","2026-08-25",6,3,4,"Vestiaire hommes: couper les cadenas en place et réparer les portes des casiers",2,0,0,"","","","doublon","Vestiares Hommes","Julie G.",""],["SG-074","2026-08-20",29,0,4,"sol très abimé , nombreuses rayures, à changer?",2,0,0,"","","","","26","Nadège R",""],["SG-075","2026-09-01",29,0,4,"refaire joints evier cuisine",2,0,0,"","","","Doublon","8","Nadège R",""],["SG-076","2026-09-08",25,0,4,"volet coincé à la moitié, ne s'ouvre plus et ne se ferme plus",2,5,0,"","","","le résident autorise l'accès au logt en son absence","4","Vanessa D","OUI"],["SG-077","2026-09-08",25,0,4,"Les plaques de cuisson de fonctionennt plus : cela disjoncte dès qu'on allume",3,0,0,"","","","la résidente autorise l'accès au logt en son absence","31","Vanessa D","OUI"],["SG-078","2026-09-04",25,0,4,"Beaucoup d'air passe par la porte fenêtre et cela crée des sifflements jour et nuit (joint étanchéité) ?",2,0,0,"","","","vdc : la résidente NE DONNE PAS accès à son logt en son absence","13","Vanessa D","OUI"],["SG-079","2026-09-15",25,0,4,"Remettre les tringles à l'entrée et salon (BUG tableau = dde faite depuis le 17/08/26)",2,0,0,"","","","","22","Vanessa D",""],["SG-080","2026-07-21",8,0,4,"déplacer la commode de l'appartement 101 vers l'appartement 191 suite déménagement",3,1,0,"","2026-07-22","","A reprogramer ,commode non vidée,","101","Vanessa M","OUI"],["SG-081","2026-06-16",37,3,4,"Ravalement de facade Sup santé animale",2,1,3,"","2026-06-18","","FL : Cette demande a été intégrée au plan d'investissement et fera l'objet d'un arbitrage au mois d'août.","","Sandy GREGOIRE",""],["SG-082","2026-07-15",8,0,4,"Porte frigo cassée",2,1,0,"","","","trop de galce dans freezer porte ferme mal :à dégiver par le resident","159","Vanessa M",""],["SG-083","2026-07-15",8,0,4,"problème serrure porte entrée",2,1,0,"","","","","159","Vanessa M",""],["SG-084","2026-01-22",27,0,4,"Plaque de cuisson - le + grand ne fonctionne pas",1,2,1,"2026-09-09","","Vendée Habitat","","A202","",""],["SG-085","2026-08-19",28,0,4,"poignée dévissée? La poignée va vers le bas à l'intérieur et vers le haut à l'extérieur",3,3,0,"","","","","porte hall qui va vers l'extérieur","Nadège R",""],["SG-086","2026-06-22",31,0,4,"Porte entrée forcée Cadre et porte à réparer",3,3,1,"","","BA Menuiserie","Passage BA Menuiserie 23/06/26 pour réalisation devis et securisation porte","109","Julie G","OUI"],["SG-087","2026-08-25",29,0,6,"refaire des clés",3,3,0,"","","","","5","Nadège R","OUI"],["SG-088","2026-09-07",27,0,4,"Plaque vitro céramique cassée Logement A204",3,3,0,"","","","","A204","JULIE D","OUI"],["SG-089","2026-01-07",27,0,4,"à régler, elle ne se ferme plus depuis septembre",1,4,1,"","","Vendée Habitat","","Porte dans l'entrée","",""],["SG-090","2025-09-02",29,0,4,"au 2ème étage les lumières de la coursive ne fonctionne pas",3,4,1,"","2026-06-05","Arnaud Élec","en attente date intervention entreprise","Coursive 2ème étage","",""],["SG-577","2026-08-18",27,0,4,"Réarmemant porte d'entrée",3,4,0,"","","","","Hall d'entrée","Amélie A",""],["SG-092","2026-06-15",27,0,4,"Vélux désembuage de l'escalier bat A B C - ouvert",2,6,0,"","","","6072026","esc bat A","Julie D",""],["SG-093","2026-05-12",25,0,4,"baguette sur le côté du lit décollé",2,6,1,"","2026-06-05","Écol'eau","","13","",""],["SG-094","2026-01-29",25,0,4,"Fuite d'eau dans la colonne électrique dans le logement",3,6,1,"","2026-06-05","Écol'eau","","12","",""],["SG-095","2026-05-19",25,0,4,"Goutte à goutte régulier dans les toilettes (bruits réguliers dans le réservoir)",2,6,1,"","2026-06-05","Écol'eau","","12","",""],["SG-096","2026-08-19",6,3,4,"L'eau ressort de la bouche d'égout située dans le local carton. Les jours où la plonge est utilisée",3,7,0,"","","","","Local carton","Julie G",""],["SG-097","2026-09-02",28,0,4,"bonde salle de bain à changer",2,7,0,"","","","en attente de livraison","9","Nadège R",""],["SG-098","2026-06-01",26,0,4,"lumières allumées toute la nuit, voir pour programmer jusqu'à 22h30",1,7,0,"","","Arnaud Élec","voir avec valentin","lumières parking","",""],["SG-099","2025-10-15",31,0,4,"Mettre DAF / remplacer mecanisme WC + flotteur / remplacer le matelas / difficulté d'ouverture et de fermeture clé porte entrée (dégripant?)",1,7,0,"","","","en attente","115","",""],["SG-100","2024-03-21",31,0,4,"colonne douche HS + changer le mécanisme ou flotteur WC",1,7,0,"","","","en attente","116","",""],["SG-101","2025-10-15",31,0,4,"COMPLEMENT : 2eme couche peinture blanche / le chant en alu facade du bureau est à recoller / présence de 2 vis sur la bonde douche / dégripant serrure porte entrée",1,7,0,"","","","en attente","116","",""],["SG-102","2025-10-15",31,0,4,"remplacer le mitigeur avec tige bonde (Fait) / le fluide de la douche est non puissant ... (douche HS?) / couche peinture blanche COMPL: mec WC",1,7,0,"","","","en attente","135","",""],["SG-103","2024-03-21",31,0,4,"douche HS",1,7,0,"","","","en attente","136","",""],["SG-104","2025-10-15",31,0,4,"COMPLEMENT: remplacer mécanisme WC + flotteur / remplacer le mitigeur evier par mitigeur lavabo / remplacer le matelas",1,7,0,"","","","en attente","136","",""],["SG-105","2026-08-25",6,3,4,"Installer le destructeur d'insectes en cuisine + reparer porte vitrée chambre froide",3,8,0,"2026-09-22","","","","Cuisne","Julie G.",""],["SG-106","2024-03-21",31,0,4,"douche HS",1,7,0,"","","","en attente","137","",""],["SG-107","2026-02-12",37,3,4,"Achat et installation nouvelle boîte aux lettre (la nôtre prend l'eau et le courrier avec)",2,7,1,"","2026-06-19","","WG - Réponse au mail du 11/03 achat Ok prévu de votre côté","","BECOT",""],["SG-108","2025-04-29",6,3,4,"Peinture plafond salle de restauration",1,7,0,"","","","en attente de remplacement de la toiture","","A LANGLOIS",""],["SG-109","2025-09-18",6,3,4,"Demande de rajout de prise dans le self , suite à la modification de la ligne de self",1,7,0,"","","","","","A LANGLOIS",""],["SG-110",null,6,3,4,"Modifier la fermeture des casier dans le vestiaire garçons (casier piscine)",1,7,0,"","","","","","",""],["SG-111","2026-06-16",21,3,4,"Ajouter des petits panneaux \"interdiction de fumer\" au niveau du préau de la salle de devoir",2,7,3,"","2026-06-18","SM","commande en cours","Le long de la salle de devoir","Sandy GREGOIRE",""],["SG-112","2025-10-15",31,0,4,"COMPLEMENT: remplacer mécanisme WC + flotteur car écoulement dans la cuvette WC",1,7,0,"","","","en attente","137","",""],["SG-113","2025-10-15",31,0,4,"Mettre pile DAF / dégripant serrure porte entrée(fait) / la douche fait du bruit (douche HS ?) + présence d'une colonne douche supplémentaire dans ce logement ...",1,7,0,"","","","en attente","141","",""],["SG-114","2025-10-06",25,0,4,"Fuite du radiateur de la SDB",1,7,0,"","","Ronald","radiateur changé , mais vanne ouverture d'eau hs","17","",""],["SG-115","2025-10-15",31,0,4,"Mettre pile DAF / dégripant porte serrure entrée(fait) / remplacer la bonde lavabo(Fait) / remplacer mécanisme WC + flotteur / ABSENCE de colonne douche",1,7,0,"","","","en attente","142","",""],["SG-116","2026-08-12",31,0,4,"WC se désolidarise du mur",3,7,0,"","","","faire demanager le locataire","201","Amélie A","OUI"],["SG-117","2026-04-07",24,0,4,"éclairage extérieur à régler",1,7,0,"2026-08-24","","Arnaud Élec","Intevention service maintenance le 10 avril","Extérieur","",""],["SG-118","2026-07-15",8,0,4,"tiroirs commodes cassées",2,7,0,"","","","","159","Vanessa M",""],["SG-119","2026-06-24",26,0,4,"volet qui dysfonctionne malgré changement de pile",3,7,0,"","2026-07-01","","","27","Morgane C","OUI"],["SG-120","2026-08-12",28,0,4,"porte placard cusine à changer",2,8,0,"2026-09-21","","","","29","Nadège R","OUI"],["SG-121","2024-08-30",6,3,4,"fuite au niveau de la légumerie (ci besoin voir avec Angelique)",1,7,0,"","","","","","cuisine (EDP)",""],["SG-122","2026-08-10",28,0,4,"les plaques de cuisson chauffent mais au bout d'un moment elles se coupent",2,8,0,"2026-09-21","","","","51","Nadège R","OUI"],["SG-123","2025-03-31",7,0,4,"problème d'humidité",1,7,0,"","","","OU ? quelle chambre ?","","",""],["SG-124","2026-07-10",31,0,4,"La poignée de porte du bureau des formateurs EDP tourne dans le vide. La porte est bloquée même si elle n'est pas verouillée",2,7,0,"","","SM","en commande","bureau formateur EDP en face la véranda","Isaõra",""],["SG-125","2026-07-21",29,0,4,"trop plein du syphon cuisine",2,7,0,"","","","","21","Nadège R",""],["SG-670","2026-08-31",33,3,4,"Divers réparations (liste mail)",2,7,3,"","","","","cuisines","Lionel B",""],["SG-127","2026-08-20",29,0,4,"manette volet roulant à réparer",2,7,0,"","","","","26","Nadège R",""],["SG-128","2026-08-27",26,0,4,"réparation lit (cassé au milieu)",3,7,0,"","","","","47","Morgane C","OUI"],["SG-129","2026-09-08",29,0,4,"VMC salle de bain bruyante",2,7,0,"","","","","30","Nadège R",""],["SG-130","2026-09-04",25,0,4,"Chambre : plinthes abimées = humidité ???",2,7,0,"","","","revetement décoration imitation bois décolé par endroits ???","11","Vanessa D",""],["SG-131","2026-09-04",25,0,4,"Radiateur SDB ne fonctionne pas",2,7,0,"","","","Robinet radiateur HS","11","Vanessa D",""],["SG-132","2026-09-15",12,0,4,"WC bouchés",3,7,0,"","","","Passage camera ABA 17/09","WC","Vanessa M.",""],["SG-543","2026-08-07",26,0,4,"refixer joint porte entrée",3,8,0,"","","","","33","Morgane C","OUI"],["SG-134","2026-07-30",27,0,4,"Fuite sous évier",2,8,1,"2026-09-09","","Vendée Habitat","","C202","JULIE D",""],["SG-135","2026-07-30",27,0,4,"Fuite sous évier - Bonde",2,8,1,"2026-09-09","","Vendée Habitat","","A109","JULIE D",""],["SG-136","2026-07-27",27,0,1,"Volet roulant complètement défait - après avoir été forcé pour rentrer dans le logement - Ref mail valentin",2,8,1,"2026-09-04","","Ent. Gautier","","C006","JULIE D",""],["SG-183","2026-02-01",21,3,4,"Repeindre deux murs au CDI (choix de la couleur fait sur nuancier). Pose d'une tablette murale pour écran télé.",1,8,3,"","","","","CDI","Lise MOLNAR","NON (vacances d'été)"],["SG-138","2026-04-07",24,0,4,"baie vitrée à changer",1,8,0,"","2026-04-23","","Vitres + volet intervention au 23 avril","514","",""],["SG-139","2026-06-12",21,3,4,"l´ampoule du video projecteur en salle sec 2.5 demande a etre changee",2,8,1,"","2026-08-31","Suny","DEMANDE SUPPORT INFO","Sec 2.5","H andre",""],["SG-140","2026-04-07",24,0,4,"ampoule plafonier",1,8,3,"","2026-06-19","","","514","",""],["SG-141","2026-06-15",21,3,4,"Les jardinières espace fumeur BTS se détériore : les lames de bois se retirent (par des clous rouillés)",2,8,0,"2026-08-17","","","","ext","F PICHON",""],["SG-195","2026-06-15",21,3,4,"Ampoule vidéo projecteur 0.5 à changer",2,8,3,"2026-07-27","","","","0.5","Moreau",""],["SG-143","2026-05-05",24,0,4,"baie vitrée fissurée",4,8,0,"","2026-05-21","","HC : visite ba menuiserie le 21/05/2026","209","",""],["SG-144","2026-06-02",24,0,4,"baie vitrée fissurée",4,8,0,"","","BA Menuiserie","","108","",""],["SG-145","2026-07-20",28,0,4,"dessus du frigo cassé, apparemment il ne fonctionne pas très bien.",3,8,0,"2026-08-12","","Écol'eau","","3","Nadège R","OUI"],["SG-146","2026-07-16",28,0,4,"fuite au niveau du plafond dans le séjour, vient du 24?",3,8,0,"2026-08-12","","Écol'eau","","4","Nadège R","OUI"],["SG-147","2026-09-02",28,0,4,"joints vasque salle de bain à refaire",2,8,0,"","","","","9","Nadège R",""],["SG-148","2026-09-02",28,0,4,"porte du meuble sous évier à changer",2,8,0,"2026-09-08","","","","9","Nadège R",""],["SG-149","2026-01-26",26,0,4,"toujours fuite siphon BEC",1,8,0,"2026-08-17","","Écol'eau","dificilement accesible odeurs de fumette","37","","OUI"],["SG-150","2026-04-14",26,0,4,"Problème de lumière dans les coursives. Les lumières ne fonctionne pas la nuit",1,8,0,"2026-08-17","","Arnaud Élec","voir avec valentin","","",""],["SG-151","2026-04-29",26,0,4,"interphone semble HS",1,8,0,"2026-08-17","","Arnaud Élec","Logement 7 vue avec la locataire aucun problème avec l'interphone","7","","OUI"],["SG-152","2026-05-18",26,0,4,"voir porte freezer",1,8,0,"2026-09-02","","SM","","37","","OUI"],["SG-153","2026-09-10",31,0,4,"le volet gauche ne decend pas bien et le volet droit ne se remonte pas",2,8,0,"2026-09-15","","","","102","Isaõra",""],["SG-154","2026-07-23",31,0,4,"Recoller le chant façade du lit / le porte peignoire est défixé / fuite syphon lavabo / bonde lavabo qui ne ferme pas",2,8,0,"2026-09-15","","","","108","Isaõra",""],["SG-155","2026-09-14",31,0,4,"Remplacer le distributeur papier WC + volet droit qui présente deux ajourements",2,8,0,"2026-09-15","","","","124","Isaõra",""],["SG-379","2026-07-09",31,0,4,"La prise murale située en dessous la fenêtre gauche ne fonctionne pas",2,8,0,"2026-09-15","","","","125","Isaõra","OUI"],["SG-157","2026-06-01",31,0,4,"reboucher les trous (x4) du mur où se trouvait la TV",1,8,0,"","","SM","","salle commune","",""],["SG-158",null,31,0,4,"faire installation radiateur elctrique",1,8,0,"","","","","6","",""],["SG-159","2026-06-04",31,0,4,"recoller les plinthes et mettre des plinthes",1,8,0,"","","Écol'eau","","cuisine résident","",""],["SG-160","2026-09-08",26,0,4,"ampoule chambre à changer (une au stock au bureau)",2,8,0,"2026-09-14","","","","4","Morgane C","OUI"],["SG-161","2026-09-08",26,0,4,"plaque de cuisson du haut fait disjoncteur le compteur",2,8,0,"2026-09-14","","","","4","Morgane C","OUI"],["SG-162","2025-10-31",30,0,4,"Néon salle de bain à changer (refacturer au résident sortant)",1,8,1,"2025-08-18","2026-08-18","Arnaud Élec","","30","",""],["SG-163","2025-10-31",30,0,4,"Evier cuisine bouché avec eau stagnante marron à l'intérieur (refacturer au résident sortant)",1,8,1,"2025-08-18","2026-08-18","Écol'eau","L'évier était débouché","30","",""],["SG-164","2025-10-31",30,0,4,"Retirer flexible douche avec pomme (mis par bruno provisoirement pour l'ancienne résidente)",1,8,1,"2025-08-18","2026-08-18","Écol'eau","","30","",""],["SG-165","2025-12-01",30,0,4,"Prévenir résidente avant intervention Néon cuisine ne fonctionne pas malgré rachat et changement de néon par la résidente",1,8,1,"2025-08-18","","Arnaud Élec","RAS","8","",""],["SG-166","2025-12-08",30,0,4,"Néon à changer dans la cuisine (malgré changement d'un néon neuf)",1,8,1,"2025-08-18","","Arnaud Élec","RAS","8","",""],["SG-167","2026-08-27",26,0,4,"tiroir sous le lit qui ne ferme plus à cause du pied du lit",2,8,0,"2026-09-14","","","barillet non conforme","9","Morgane C","OUI"],["SG-168",null,11,0,4,"lave-linge qui fait beaucoup de bruit à l'essorage",1,8,0,"","","Ronald","","","",""],["SG-169","2026-09-10",26,0,4,"flotteur semble HS (eau qui coule constamment)",2,8,0,"2026-09-14","","","","22","Morgane C","OUI"],["SG-170","2026-09-10",26,0,4,"Réglage porte d'entrée",2,8,0,"2026-09-14","","","","22","Morgane C","OUI"],["SG-171","2025-10-20",12,0,4,"manque la poignée de la dernière étagère de la commode de la chambre se situant au bout à droite dans le couloir.",1,8,0,"","","Ronald","pas d'accès porte vérrouillée / Nouvelle intervention à planifier OU les jeune peuvent échanger leur commode avec celle du salon (Ancienne commode à baye)","","Vanessa",""],["SG-172","2026-02-03",12,0,4,"Réparer la porte de garage pour la fermer à clés - cela évitera l'intrusion de personne externe au dispositif pour l'utilisation de la machine à laver",1,8,0,"","","Ronald","","","Julie MENGUAL",""],["SG-173","2026-06-02",14,0,4,"Changer ampoule champbre 3",1,8,0,"","","Ronald","","","",""],["SG-174","2026-05-18",18,0,4,"Volet roulant de la baie vitrée qui ne remonte plus",1,8,0,"","","Ronald","","","",""],["SG-175","2026-05-18",19,0,4,"ampoule des toilettes du bas est grillée",1,8,0,"","","Ronald","","","",""],["SG-176","2026-06-04",19,0,4,"tiroirs meuble cassés",1,8,0,"","","Ronald","","","",""],["SG-177","2026-05-11",15,0,4,"diffoculté à fermer la porte",1,8,0,"","","Ronald","","Porte entrée","Vanessa",""],["SG-178","2026-05-11",15,0,4,"diffoculté à fermer la porte",1,8,0,"","","Ronald","","Porte jardin","Vanessa",""],["SG-179","2026-05-11",15,0,4,"fenêtre cassée - si on l'ouvre impossible de la fermer",1,8,0,"","","Ronald","","fenêtre SDB","Vanessa",""],["SG-180","2026-08-25",7,0,4,"serrure local API difficile à fermer",2,8,0,"","","","","Local API","Vanessa M",""],["SG-181","2026-01-13",27,0,4,"Serrure difficile",1,8,1,"","","Vendée Habitat","","C006","",""],["SG-182","2026-04-03",27,0,4,"Siphon SDB qui fuit",2,8,0,"","","","","B001","",""],["SG-183","2026-04-28",27,0,4,"Plafonnier de la SDB qui pend",2,8,1,"","2026-08-27","Vendée Habitat","ECCS","A101","",""],["SG-184","2026-05-18",27,0,4,"SERRURE CASSÉE",3,8,1,"","","","","PORTE ESCALIER BAT A - RDC","",""],["SG-185","2026-05-22",27,0,4,"Serrure qui bloque sur le 1er tour - il est obligé de forcer",3,8,1,"","","Vendée Habitat","","C204","",""],["SG-186","2026-06-01",27,0,4,"Fuite siphon de l'évier de cuisine",1,8,1,"","","Vendée Habitat","le résident l'a changé par lui même","C203","",""],["SG-187","2023-12-05",37,3,4,"Les nouvelles plaques changées au plafond dans le hall sont de nouveau tâchées par l'eau (fuites du toit)",4,8,0,"","2026-09-04","","apres reparation de la toiture .VB -Travaux prévus pour quand?","","BRETEAU",""],["SG-188","2026-06-02",37,3,4,"Stickers vitre hall d'entrée à décoller (attention prévoir matériel et produit adaptés)",2,8,0,"","2026-06-18","","ok","","BECOT",""],["SG-189","2026-01-28",38,3,4,"il y a une fuite d'eau dans la chaufferie, constatée lors de ma venue pour relever les compteurs EDF ce jour",4,8,3,"","","","A vérifier SG","","Claudine",""],["SG-190","2026-02-12",38,3,4,"Pièce métallique tombée dans la salle 5 (la pièce est dans le bureau des assistantes de direction)",1,8,0,"","","","","","Clémence",""],["SG-191","2026-02-26",38,3,4,"je renouvelle mon constat : il y a une fuite d'eau dans la chaufferie, constatée lors de ma venue pour relever les compteurs EDF ce jour",1,8,0,"","","","","","Claudine",""],["SG-192","2025-11-25",5,3,4,"installation de stores dans certains bureaux Réception des rideaux gris",3,8,3,"","2026-07-02","","","Accueil + bureau Aurélie + bureau Elise + salle forge","Aurélie Pappalardo",""],["SG-193","2026-05-27",5,3,4,"Lavabo: la bonde d'évacuation est bloquée",2,8,0,"","2026-06-25","","","1er étage","Nathalie",""],["SG-194","2026-06-03",5,3,4,"Une lumièe ne fonctionne plus dans les WC des hommes au N-1 (toilette de gauche). Attention vieux système qu'il faudra je pense changer, comme celui d'à côté",2,8,0,"","2026-06-25","","","N-1","Elise",""],["SG-195","2026-03-16",6,3,4,"Démontage et nettayage filtre évacuation dessus bian marie",1,8,0,"","","","","","J. GERBAUD",""],["SG-196","2023-08-30",33,3,4,"fermé toutes les bouches d'aération du vide sanitaire",1,8,1,"","","","","","Jean-francois",""],["SG-197","2026-06-10",35,3,4,"Douches : pas d'eau qui sort + eau froide",3,8,0,"","2026-06-17","","","Vestiaires sport","A. MORIN",""],["SG-182","2026-06-10",2,3,4,"Volet HS fenêtre du milieu",1,8,0,"","","","Devis validé et en cours de fabrication chez LAMY","bureau des formatrices","H. GARRETA",""],["SG-199","2026-06-23",25,0,4,"Plinthe en bois à côté de l'espace cuisine à changer",2,8,0,"","","Ronald","","14","Julie G",""],["SG-200","2026-06-23",25,0,4,"Syphon évier cuisine à nettoyer/déboucher",2,8,0,"","","Ronald","","14","Julie G",""],["SG-201","2026-06-15",21,3,4,"Panneau Sup Etablieres à l'entrée BTS / mur extérieur : le \"SUP\" est de travers",2,8,3,"","2026-06-28","","","ext","F PICHON",""],["SG-202","2026-09-02",28,0,4,"1 volet ne coulisse plus",2,8,0,"2026-09-08","","","","9","Nadège R",""],["SG-203","2026-06-15",26,0,4,"changement ampoule plafonnier SBS",2,8,3,"","2026-06-23","","","44","Caroline N","OUI"],["SG-204","2026-06-15",26,0,4,"evacuer frigo HS",2,8,3,"","2026-06-23","","","Bureau Caroline","Morgane C",""],["SG-205","2026-06-15",26,0,4,"fuite siphon évier",3,8,3,"","","","intervention le 23/06/2026 SG","43","Morgane C","OUI"],["SN-2026-08-17-deplacerlate","2026-08-17",21,3,4,"Déplacer la télé de l'accueil dans le sas à côté de la vie scolaire, juste en face de l'escalier, en haut à droite près du tableau blanc",2,8,0,"","2026-08-24","","","Sas vie scolaire","Emma GUYON",""],["SG-207","2026-06-15",21,3,4,"Fenêtres qui ne coulissent plus",2,8,3,"","2026-06-17","","","0.5","Moreau",""],["SG-208","2026-06-23",25,0,4,"Matelas + alèse intérgrale à remplacer 90 * 190",2,8,0,"","","Ronald","","14","Julie G",""],["SG-209","2026-06-30",25,0,4,"en cours de maintenance par Ronald",2,8,0,"","","Ronald","","14","Vanessa D",""],["SG-210","2026-06-17",26,0,4,"Poignée placard cuisine à remplacer",2,8,3,"","2026-06-23","","","62","Morgane C",""],["SG-211","2026-06-17",26,0,4,"Néon kitchenette à changer",2,8,3,"","2026-06-23","","","62","Morgane C",""],["SG-212","2026-06-16",40,3,4,"Chainette du store sorti du mécanisme (à remettre pas besoin de le changer)",2,8,0,"","2026-06-29","","","","compta",""],["SG-213","2026-06-16",21,3,4,"Enlever l'enseigne \"SUP ETABLIERES\" à l'entrée Sup Agri",2,8,3,"","2026-06-28","","","Entrée SUP AGRI","Sandy GREGOIRE",""],["SG-214","2026-06-16",37,3,4,"Enlever le logo Sup santé animale en sticker sur la vitre de l'entrée",2,8,3,"","2026-06-18","SM","","Vitre à l'entrée","Sandy GREGOIRE",""],["SG-215","2026-06-15",29,0,4,"Installer la banderole",2,8,3,"","2026-06-18","SM","INSTALATION SOUS 15J","extérieur - voir photo de mon mail du 15/06","Sandy GREGOIRE",""],["SG-216","2026-06-15",26,0,4,"Installer la banderole",2,8,3,"","2026-06-18","SM","INSTALATION CE JOUR","extérieur - voir photo de mon mail du 15/06","Sandy GREGOIRE",""],["SG-217","2026-07-15",25,0,4,"Changer la bouche VMC dans la cuisine (cassée BG)",2,8,1,"2026-08-20","","Écol'eau","","14","Vanessa D",""],["SG-218","2026-06-18",26,0,4,"chasse d'eau coule en continue",2,8,3,"","2026-06-23","","","10","Morgane C","OUI"],["SG-219","2026-06-18",24,0,4,"Cache badge barrière C.S",2,8,3,"","2026-06-19","","","","Vanessa M.",""],["SG-220","2026-06-18",24,0,4,"Apporter une chaise orange manquante",2,8,3,"","2026-06-19","","Déposer la chaise au bureau de CS nous la remettrons au résident","508","Vanessa M.",""],["SG-221","2026-07-24",25,0,4,"Changer le miroir",4,8,1,"2026-08-20","","Écol'eau","","14","Julie G",""],["SG-222","2026-07-24",25,0,4,"Salle de bain, joint au sol entre douche et espace lavabo noir/ sale A refaire ou nettoyer",2,8,1,"2026-08-20","","Écol'eau","","14","Julie G",""],["SG-223","2026-07-03",25,0,4,"Ampoule du salon qui clignote",2,8,0,"","","Ronald","","15","Vanessa D","OUI"],["SG-224","2026-06-19",10,0,4,"porte à coté de la machine à lavé et seche linge qui est bloqué",2,8,0,"","","","clef cassée verrou à changer","","Vanessa M.",""],["SG-225","2026-06-19",35,3,1,"Récupération frigo suite à la fin des examens BTS GEMEAUX (cours la semaine prochaine)",2,8,0,"","2026-06-22","","Pas une Urgence !","Sup 1.1","Benjamin C.",""],["SG-226","2026-06-19",24,0,4,"Robinet se détache de l'évier",2,8,3,"","2026-06-22","","","514","Amélie A.","OUI"],["SG-227","2026-06-19",24,0,4,"Chasse d'eau coule beaucoup - même après un délai \"normal\" après utilisation",2,8,3,"","","","","514","Amélie A.","OUI"],["SG-228","2026-06-22",26,0,4,"changer néon kitchenette",2,8,4,"","2026-06-23","","","60","Morgane C","OUI"],["SG-229","2026-07-17",28,0,4,"revisser cuvette wc",3,8,0,"2026-08-12","","Écol'eau","","10","Nadège R",""],["SG-230","2026-07-17",28,0,4,"bonde salle de bain à changer",3,8,0,"2026-08-12","","Écol'eau","","10","Nadège R",""],["SG-231","2026-07-17",28,0,4,"néon salle de bain à changer",3,8,0,"2026-08-12","","Arnaud Élec","","10","Nadège R",""],["SG-232","2026-06-23",24,0,4,"plus d'eau froide",3,8,3,"","","","sg passe le 23/06 dans A-M","406","Vanessa M","OUI"],["SG-233","2026-07-07",25,0,4,"Le volet ne se ferme plus (sorti du rail ?)",2,8,0,"","","Ronald","le résident part pour 15 jours à compter du 8 ou du 9 juillet - D'accord pour intervention en son absence","15","Vanessa D",""],["SG-234","2026-07-24",25,0,4,"Miroir à changer",2,8,1,"2026-08-20","","Écol'eau","","17","Julie G",""],["SG-235","2026-07-24",25,0,4,"Joint noircit lavabo salle de bain",2,8,1,"2026-08-20","","Écol'eau","VDC : OK sauf plan de travail tâches de rouille incrustées","17","Julie G",""],["SG-236","2026-07-24",25,0,4,"Retirer le lit métalique (suite départ MNA)",2,8,0,"","","Ronald","","17","Julie G",""],["SG-240","2026-06-23",7,0,4,"Retirer les vélos le long du mur",2,8,3,"","","Saisonnier","","","Vanessa M.",""],["SG-241","2026-06-23",8,0,4,"Armoire cassée",2,8,0,"","","Ronald","","13","Vanessa M.",""],["SG-242","2026-06-23",24,0,4,"Cuvette WC à changer",2,8,3,"","2026-06-26","","il s'agissait de l'abattant","114","Vanessa M.",""],["SG-240","2026-06-24",6,3,4,"Ampoules et plafonniers salle de restaurant à changer",2,8,0,"2026-09-09","","","","Salle de restaurant","Julie G.",""],["SG-241","2026-06-24",6,3,4,"Claustras à ressouder",2,8,0,"2026-09-09","","","","Salle de restaurant","Julie G.",""],["SG-242","2026-08-06",28,0,4,"Changer meuble sous l'évier cuisine",2,8,0,"","","","","42","Caroline N",""],["SG-243","2026-06-24",6,3,6,"Porte de la salle de restaurant très difficile à fermer",2,8,0,"2026-09-09","","","","Salle de restaurant","Julie G.",""],["SG-244","2026-06-24",6,3,6,"Vérification des câbles électriques",2,8,0,"2026-09-09","","","","Cuisine","Julie G.",""],["SG-245","2026-07-30",8,0,4,"déménager commode du log 101 vers log 191",3,8,0,"","","Ronald","","","Vanessa M",""],["SG-246","2026-08-19",10,0,4,"Fuite sous l'évier de la cuisine",3,8,0,"","","Ronald","","","Julie C",""],["SG-247","2026-07-17",28,0,4,"fuite au niveau du plafond dans le séjour, vient du 24?",3,8,0,"2026-08-12","","Écol'eau","","14","Nadège R","OUI"],["SG-256","2026-06-25",24,0,4,"Plafonnier a éclaté sous la chaleur",2,8,3,"","2026-06-26","","","113","Amélie A","OUI"],["SG-249","2026-06-25",24,0,4,"Relevé de compteur avant le 30/06 svp",4,8,3,"","2026-06-29","","","","Vanessa M",""],["SG-250","2026-06-25",2,3,4,"Film sans teint salle de réunion EDP (merci)",2,8,3,"","2026-06-25","","","","Lucie P",""],["SG-251","2026-07-24",25,0,4,"Tablette au dessus lavabo salle de bain à refixer",2,8,1,"2026-08-20","","Écol'eau","","17","Julie G",""],["SG-252","2026-06-25",30,0,4,"Relevé des compteurs",2,8,0,"","","","","","Vanessa D",""],["SG-253","2026-06-25",24,0,4,"Frigo cassé perte de froid",3,8,3,"","2026-06-29","","Merci d'intervenir lundi 29/06 entre 9h 12h30 et 13h30 17h30 / HC- J'ai modifiée la case \"urgence\" Ce n'est pas une situation critique (voir consignes)","104","Vanessa M.","OUI"],["SG-254","2026-07-24",25,0,4,"Carton + layette frigo blanche posé sur l'évier cuisine à évacuer",2,8,1,"","","Mickaël Fouet","","17","Julie G",""],["SG-261","2026-06-26",24,0,4,"Evier laverie fuit, coule en continue",3,8,3,"","2026-06-26","","","Laverie","Amélie A",""],["SG-256","2026-06-26",29,0,4,"2 chaises à réparer dans le local technique",2,8,0,"","2026-07-21","","","","Nadège R",""],["SG-265","2026-06-26",24,0,4,"Pas d'eau froide",2,8,3,"","2026-06-30","","","507","Amélie A","OUI"],["SG-258","2026-06-26",35,3,4,"Gache de serrure cassé de la porte arrière droit menant sur l'extérieur",3,8,0,"","2026-06-29","","","Amphi BTS","Benjamin C.",""],["SG-259","2026-06-29",26,0,4,"sèche-serviette HS",2,8,3,"","2026-07-01","","","49","Morgane C","OUI"],["SG-191","2026-06-15",28,0,4,"meuble de rangement qui ne ferme pas",2,8,0,"2026-08-12","","Écol'eau","","17","Nadège RAPIN","OUI"],["SG-261","2026-06-29",26,0,4,"faire devis peinture",2,8,1,"","","Mickaël Fouet","HC-Demande de devis aupres de MF","8","Morgane C",""],["SG-262","2026-06-29",24,0,4,"Refaire le contour des toilettes - tapisserie qui se décolle",2,8,3,"","2026-06-30","","","408","Vanessa M",""],["SG-263","2026-06-29",26,0,4,"enlever frigo HS + mettre nouveau frigo",2,8,3,"","2026-07-01","","","14","Morgane C",""],["SG-264","2026-06-29",26,0,4,"plaques de cuisson font sauter le compteur",2,8,3,"","2026-07-01","","","17","Morgane C",""],["SG-265","2026-07-31",28,0,4,"Malgré le changement de 2 ampoules la lumière de la cuisine ne fonctionne pas",2,8,0,"2026-08-12","","Arnaud Élec","","18","Caroline N","OUI"],["/","2024-09-11",28,0,4,"nettoyage complet + lessivage murs",1,8,0,"","","","","20","",""],["SG-267","2026-06-29",29,0,4,"enlèvement vélos encombrants",2,8,3,"","2026-08-11","Saisonnier","","","Nadège R",""],["SG-268","2026-06-30",21,3,4,"accrocher un tableau (le tableau est dans le bureau harmonie) au niveau de l'entrée du lycée ou il y a la carte du monde",4,8,4,"","2026-06-30","","","hall d'entrée","Sandrine Menan",""],["SG-269","2026-04-07",24,0,4,"mur plafond effrité au sol",1,8,0,"","2026-04-15","","intervention Mickael fouet le 15/04","409","",""],["SG-270","2026-06-30",23,0,4,"plaques de cuisson HS - le résident m'informe que les plaques ont commencer à bruler avant de s'eteindre",3,8,3,"","","Ronald","","181","Morgance C","OUI"],["SG-271","2026-06-17",25,0,4,"changer matelas qui s'effrite",2,8,0,"","2026-06-19","Ronald","","19","Julie D","OUI"],["SG-272","2026-06-17",25,0,4,"plaque de cuisson 1/2 ne fonctionne pas",2,8,0,"","2026-06-19","Ronald","","19","Julie D","OUI"],["SG-273","2026-06-18",25,0,4,"Plaque de cuisson signale que le plaque de devant ne chauffe pas correctement",2,8,0,"","","Ronald","","19","Caroline N","OUI"],["SG-274","2026-08-18",25,0,4,"Douche = l'eau ne s'écoule pas après avoir pris une douche (le résident a mis du déboucheur, sans succès)",3,8,0,"","","","19/08/26 : réssident me dit qu'il a pu finalement déboucher","19","Vanessa D","OUI"],["SG-275","2026-04-14",25,0,4,"Robinet cuisine, l'eau coule en continue (petite fuite)",1,8,0,"","","","24/07/26 (VD) : relance du résident quasi toutes les semaines","20","",""],["SG-276","2026-06-26",25,0,4,"eau qui coule le long du robinet cuisine (depuis 6 mois, déjà déclaré à Mansour)",2,8,0,"","","","","20","Vanessa D","OUI"],["SG-277","2026-07-10",25,0,4,"évier cuisine fuit depuis 3 mois (goutte à goutte) - M. me relance",3,8,1,"","","","Relance du résident urgent","20","Vanessa D","OUI"],["SG-278","2026-07-02",25,0,4,"les plaques de cuisson ne fonctionnent plus",3,8,0,"","","","JG le 30/07 : Dans l'attente du changement peut-on débrancher les plaques qui semblent dysfonctionner ,,,,,,,les plaques fonctionnes , changées récemment pour un combiné duo inox, qui à se jour est extrement sale et dégradé ! Pour le 04/08/26 : Ok pour entrée si personne n'est présent","21","Vanessa D","OUI"],["SG-279","2026-06-30",26,0,4,"fuite siphon BEC",2,8,3,"","2026-07-01","","","24","Morgane C","OUI"],["SG-280","2026-09-01",29,0,4,"joints cuisine cuisine à refaire",2,8,0,"","","","","1","Nadège R",""],["SG-281","2026-06-30",24,0,4,"refaire le contour du toilette - tapisserie décoller",2,8,3,"","2026-06-30","","","301","Vanessa M",""],["SG-282","2026-06-30",24,0,4,"cartons de l'entreprise B.A rester dans les couloirs du 3è",2,8,0,"","2026-07-06","","","3ème étage à gauche de l'ascenceur","Vanessa M",""],["SG-283","2026-07-01",24,0,4,"bouton poussoir de la douche qui fuit",2,8,0,"","2026-07-06","","","3","Vanessa M",""],["SG-284","2026-07-01",17,0,4,"douche bouchée",3,8,0,"","","Ronald","","34","Vanessa M",""],["SG-285","2026-08-17",25,0,4,"Remettre les barres rideaux salon et entrée",2,8,4,"","","Ronald","","22","Vanessa D",""],["SG-286","2026-07-02",35,3,4,"Installation câble HDMI dans le plafond (le câble de 15m est déjà présent dans la salle)",4,8,0,"","2026-07-07","","","Sup 0.3","Benjamin C",""],["SG-287","2026-07-02",24,0,4,"Néon à changer dans la SDB",2,8,0,"","2026-07-06","","","8","Vanessa",""],["SG-288","2026-07-02",24,0,4,"bouton plaque électrique défait",2,8,0,"","2026-07-07","","","210","Vanessa M","OUI"],["SG-289","2026-07-02",18,0,4,"Chaudière qui fuit",3,8,3,"","2026-07-09","Lionel","intervention prévu le 09/07/2026","","Vanessa M",""],["SG-290","2026-07-03",27,0,4,"refixer les raques à vélos du parkin ext + en rajouter ?",2,8,0,"","","","","Parking ext","Julie D",""],["SG-291",null,24,0,4,"volet à remonter",3,8,0,"","2026-07-06","","","312","Vanessa M","OUI"],["SG-292","2026-07-03",21,3,4,"Installer une paire d'enceintes au CDI u-dessu du tableauen face du videoproj",2,8,0,"","2026-07-06","","","CDI","Lise MOLNAR",""],["SG-293","2026-07-03",16,0,4,"LED Salle de bain qui ne s'allume plus",2,8,0,"","","Ronald","","salle de bain","Vanessa M",""],["SG-294","2026-07-06",10,0,4,"Alarme incendie déclenché - voyant",3,8,3,"","2026-07-15","Shubb","","","Vanessa M",""],["SG-295","2026-07-06",35,3,4,"Verrou bloqué - Porte arrière droite côté couloir informatique",2,8,0,"","2026-07-06","","","Amphi BTS","Benjamin C",""],["SG-296","2026-07-06",26,0,4,"chasse d'eau HS",3,8,3,"","2026-07-16","","","74","Morgane C","OUI"],["SG-297","2026-07-06",26,0,4,"plaques de cuisson font sauter le compteur",3,8,3,"","2026-07-16","","ras","41","Morgane C","OUI"],["SG-298","2026-07-06",21,3,4,"Hotte défectueuse à évacuer salle prépa µbio",2,8,3,"","2026-07-09","","","Laboratoires","Nicole",""],["SG-299","2026-07-06",21,3,4,"Etagère environ 130 x 35 cm à prévoir à la place",2,8,3,"","2026-07-09","","","Laboratoires","Nicole",""],["SG-300","2026-07-06",21,3,4,"Etagère à remplacer 205 x 20 cm salle prépa chimie",2,8,3,"","2026-07-09","","","Laboratoires","Nicole",""],["SG-301","2026-07-06",21,3,4,"2 néons clignotent en physique, 1 en automatisme (ne pas remplacer)",2,8,3,"","","","","Laboratoires","Nicole",""],["SG-302","2026-07-06",21,3,4,"3 tabourets dont au moins 1 tampon est à changer",2,8,3,"","2026-07-07","","","Laboratoires","Nicole",""],["SG-303","2026-07-06",21,3,4,"Cordons d'alimentation de 3 loupes à réparer",2,8,3,"","2026-07-07","","","Laboratoires","Nicole",""],["SG-304","2026-07-06",26,0,4,"portail de la résidence bloqué en position ouverte",2,8,0,"","2026-07-31","TKE","appel 22/07/2026 - portail refonctionne 31/07/2026","Portail","Morgane C",""],["SG-305","2026-07-06",6,3,4,"Double prise du sèche linge HS",2,8,0,"2026-09-09","","","","Buanderie/Réserve","Julie G",""],["SG-306","2026-07-06",24,0,4,"grande plaque de cuisson qui ne fonctionne pas",2,8,0,"","2026-07-07","","Ras la grande plaque de cuisson fonctionne","304","Vanessa M",""],["SG-307","2026-08-19",24,0,4,"Le frigo est hs ne fait pas de froid",3,8,0,"","","","","108","GUITTON B","OUI"],["SG-308","2026-08-13",28,0,4,"bas du meuble tv cassé (vu lors d'une entrée)",2,8,0,"2026-09-08","","","","21","Nadège R","OUI"],["SG-309","2026-07-06",29,0,3,"Débarras mobilier en palette sur le côté de la résidence (sur la pelouse)",4,8,3,"","2026-08-11","Saisonnier","","","Nadège R",""],["SG-310","2026-07-06",29,0,2,"Evacuation des sacs dans le local poubelle (2 sacs de bouteille en verre)",4,8,3,"","2026-07-21","","","","Nadège R",""],["SG-311","2026-07-06",29,0,2,"Tri des vélos - à planifier avec l'équipe du relais pour que l'on puisse identifier les vélos à retirer",4,8,3,"","2026-08-11","Saisonnier","","","Nadège R",""],["SG-312","2026-07-06",30,0,4,"changer le daaf dans son intégralité",2,8,0,"","","Arnaud Élec","VD : Daaf changé","14","Vanessa D",""],["SG-313","2026-07-06",24,0,4,"tapisserie autour des WC décollée",3,8,3,"","2026-07-07","","Bloque la location du logement","301","Vanessa M",""],["SG-314","2026-07-06",26,0,4,"Les plaques font sauter le compteur (prêt d'une plaque)",2,8,3,"","2026-07-16","","ras","41","Caroline N","OUI"],["SG-315","2026-06-18",25,0,4,"Volet de la chambre ne s'ouvre plus",2,8,0,"","","Ronald","","24","Caroline N","OUI"],["SG-316","2026-07-07",26,0,4,"évacuer vélos abandonnés",4,8,3,"2026-08-05","","Saisonnier","je souhaite être présente lors du retrat, merci","local vélo","Morgane C",""],["SG-317","2026-07-07",26,0,4,"évacuer archives",4,8,3,"2026-08-05","","Saisonnier","","bureau caroline","Morgane C",""],["SG-318","2026-07-07",31,0,4,"le boitier de badge situé à l'entrée des résidents dysfonctionne car le soleil tape directement dessus en fin de journée",3,8,0,"","","SM","","Entrée des résidents accès logement","Isaõra",""],["SG-319","2026-06-18",25,0,4,"Poignée du meuble de la cuisine cassée",2,8,0,"","","Ronald","","24","Caroline N","OUI"],["SG-320","2026-05-20",25,0,4,"Goutte à goutte régulier dans les toilettes (bruits réguliers dans le réservoir)",2,8,1,"","2026-06-06","Écol'eau","","26","",""],["SG-321","2026-06-12",25,0,4,"chasse d'eau ne fonctionne pas",3,8,0,"","2026-06-19","Ronald","","26","JULIE D","OUI"],["SG-322","2026-06-23",25,0,4,"Porte entrée du logement ne ferme plus ni avec la clef ni avec le bouton de l'autre côté du cylindre (côté intérieur) Le jeune MNA ne peut pas fermer son logement",3,8,0,"","","Ronald","","26","Julie G","OUI"],["SG-323","2026-07-07",4,1,4,"interrupteur mauvais fonctionnement descente escalier ( Bel air ) EDP",1,8,3,"","2026-07-10","","","","Romuald LANDRIAU",""],["SG-324","2026-07-24",25,0,4,"Radiateur légèrement rouillé",4,8,3,"","","Ronald","","26","Julie G",""],["SG-325","2026-07-07",29,0,4,"eau de la vasque salle de bain qui s'évacue mal",2,8,3,"","2026-07-21","","","lgt 18","Nadège R","OUI"],["SG-326","2026-08-17",25,0,4,"Tartre WC",3,8,0,"","","Ronald","","22","Vanessa D",""],["SG-327","2026-07-07",27,0,4,"Changer les 2 piles des 2 volets roulant - logement jamais loué en travaux depuis 11/2025",4,8,2,"","2026-07-23","","JULIE D - HA DPA","A008","JULIED",""],["SG-363","2026-07-07",24,0,4,"Toilettes disfonctionne",2,8,3,"","2026-07-10","","Loué récemment, entrée dans le logement sous 10jours","9","Amélie A",""],["SG-329","2026-07-08",26,0,4,"devis peinture (entiereté du logement)",2,8,0,"","","Mickaël Fouet","","62","Morgane C",""],["SG-330","2026-08-13",28,0,4,"revisser le rail du placard de l'entrée",2,8,0,"2026-09-08","","","","21","Caroline N","OUI"],["SG-229","2026-06-22",28,0,4,"évier cuisine qui fuit",3,8,0,"","2026-07-02","","changé syphon +débouchage","22","Nadège R","OUI"],["SG-230","2026-06-22",28,0,4,"vasque salle de bain bouchée",3,8,0,"","2026-06-25","","fait par la client","22","Nadège R","OUI"],["SG-333","2026-08-13",28,0,4,"Les plaques font sauter le compteur régulièrement",2,8,0,"2026-09-08","","","","22","Caroline N","OUI"],["SG-334","2026-07-17",28,0,4,"cuvette wc cassée",3,8,0,"2026-08-12","","Écol'eau","","24","Nadège R",""],["SG-335","2026-07-17",28,0,4,"bonde salle de bain à changer",3,8,0,"2026-08-12","","Écol'eau","","24","Nadège R",""],["SG-336","2026-07-09",30,0,4,"Daaf à changer",2,8,0,"","","Arnaud Élec","30/07/26 : Daaf remis à la résidente qui va le poser elle-même","17","Vanessa D","OUI"],["SG-337","2026-07-09",31,0,4,"Remplacement du syphon en dessous le lavabo. Il fuit",2,8,0,"","","Écol'eau","","218","Isaõra","OUI"],["SG-338",null,30,0,4,"Voir néon cuisine qui ne fonctionne plus suite à la coupure élec début juillet",2,8,1,"","2026-08-18","Arnaud Élec","Le néon a été changé","25","Vanessa D",""],["SG-339","2026-07-09",19,0,4,"Néon de la cuisine qui ne fonctionne plus",2,8,0,"","","Ronald","","","Vanessa M",""],["SG-340","2026-07-10",29,0,4,"vis tombée de la chaise du logement, à revisser",2,8,3,"","2026-07-21","","","21","Nadège R",""],["SG-341","2026-07-24",25,0,4,"Tige du lavabo salle de bain, difficile à fermer/ouvrir",4,8,3,"","","Ronald","","26","Julie G",""],["SG-342","2026-07-10",31,0,2,"2 tables rondes de la salle commune à évacuer (affiches sur les tables concernées \"A EVACUER\"",4,8,3,"2026-08-20","","Saisonnier","","salle commune","Isaõra",""],["SG-389","2026-07-13",24,0,4,"Pas d'eau froide dans le logement",3,8,3,"","2026-07-15","","","9","Amélie A","OUI"],["SG-390","2026-07-13",24,0,4,"Pas d'eau froide dans le logement",3,8,3,"","2026-07-15","","","505","Amélie A","OUI"],["SG-345","2026-07-15",7,0,4,"évier de la SDB bouché",2,8,0,"","","","","5","Vanessa M",""],["SG-346","2026-07-15",15,0,4,"porte entrée qui ne ferme pas correctement",2,8,0,"","","Ronald","","","Vanessa M",""],["SG-347","2026-07-15",15,0,4,"porte côté jardin qui nee ferme pas correctement",2,8,0,"","","Ronald","","","Vanessa M",""],["SG-348","2026-07-15",25,0,4,"VMC ne fonctionne plus - LOGT VISTA",2,8,1,"2026-08-20","","Écol'eau","","27","Vanessa D","OUI"],["SG-349","2026-07-15",25,0,4,"PB sol douche : pas + de détail, VISTA ne me répond pas",2,8,1,"2026-08-20","","Écol'eau","","27","Vanessa D","OUI"],["SG-350","2026-07-15",34,3,4,"Evier bouché et toilettes qui commencentà se boucher",2,8,3,"","2026-07-16","","","","Alexandra",""],["SG-351",null,24,0,4,"enlever le matelas mousse",2,8,3,"","2026-07-20","","","407","Vanessa M",""],["SG-352","2026-07-15",24,0,4,"plinthe penderie à refixer",2,8,3,"","2026-07-20","","","407","Vanessa M",""],["SG-353","2026-06-11",25,0,4,"frigo à changer",2,8,0,"","","Ronald","","31","C. VEILLET","OUI"],["SG-354","2026-07-15",31,0,6,"Des plaques se sont arrachées sur l'une des façades de la résidence. Nous voyons la laine de verres.",3,8,3,"","","","","Acces toit via le logement n° 115 - Aile A","Isaõra",""],["SG-355","2026-06-18",25,0,4,"récupérer l'ancien frigo ( a garde car fonctionne encore)",2,8,0,"","","Ronald","","31","Caroline N.","OUI"],["SG-356","2026-08-27",25,0,4,"Joint en bas de la fenêtre se décolle et fenêtre ferme mal",2,8,0,"","","Ronald","autorisation de la résidente à entrer sans sa présnce","31","Vanessa D","OUI"],["SG-357","2026-07-15",26,0,4,"frigo semble HS",3,8,3,"","2026-07-16","","frigo changé","41","Morgane C",""],["SG-358","2026-07-15",26,0,4,"devis peinture ensemble logement",2,8,0,"","","Mickaël Fouet","","4","Morgane C",""],["SG-359","2026-07-15",26,0,4,"changement ampule spot entrée",2,8,0,"2026-08-17","","Arnaud Élec","","4","Morgane C",""],["SG-360","2026-07-15",26,0,4,"refixer spot salle d'eau",2,8,0,"2026-08-17","","Arnaud Élec","","4","Morgane C",""],["SG-361","2026-07-17",28,0,4,"wc qui fuit, j'ai coupé l'eau",3,8,0,"","","Écol'eau","","24","Nadège R",""],["SG-362","2026-06-24",28,0,4,"grand bouton poussoir chasse d'eau WC cassée",3,8,0,"2026-08-12","","Écol'eau","","25","Nadège R","OUI"],["SG-363","2026-05-19",25,0,4,"Absence de bonde dans la douche depuis l'entrée de la résidente",1,8,0,"2026-08-20","","Écol'eau","","33","",""],["SG-364","2026-05-28",25,0,4,"Néon SDB à changer",2,8,1,"","2026-06-05","Écol'eau","","35","",""],["SG-365","2026-07-16",26,0,4,"plaque de cuisson du haut qui fait sauter le compteur",3,8,0,"2026-08-17","","Arnaud Élec","","17","Morgane C","OUI"],["SG-366","2026-08-03",26,0,4,"changer DAAF (périmé)",3,8,0,"2026-08-17","","Arnaud Élec","","58","Morgane C","OUI"],["SG-367","2026-06-29",28,0,4,"la VMC ne fonctionne pas dans la cuisine et la salle de bain",2,8,0,"2026-08-12","","Écol'eau","","28","Nadège R","OUI"],["SG-368","2026-08-13",28,0,4,"problème compteur ou plaque de cuisson (la plaque fait sauter les plombs)",3,8,0,"2026-09-16","","","","29","Nadège R","OUI"],["SG-369","2026-08-13",28,0,4,"Le volet intérieur ne coulisse plus. Il ne peut plus le fermer = chaleur ++ dans le logement",3,8,0,"2026-09-16","","","","29","Caroline N","OUI"],["SG-370","2026-07-06",28,0,4,"ampoule salle de bain grillée, n'a pas les outils pour changer l'ampoule",3,8,0,"2026-08-12","","Arnaud Élec","","31","Nadège R","OUI"],["SG-371","2026-07-15",28,0,4,"la plaque de cuisson ne fonctionne plus",2,8,0,"2026-08-12","","Arnaud Élec","","36","Nadège R","OUI"],["SG-232","2026-06-23",28,0,4,"bouton poussoir (interrupteur) cassé au néon de la cuisine",2,8,0,"2026-08-12","","Arnaud Élec","","42","Nadège R",""],["SG-373","2026-07-17",27,0,4,"Récupérer clé C008 de BAL dans le chauffage dessous boite à clés",2,8,0,"","2026-08-27","","ECCS","Bureau JULIE D","JULIE D",""],["SG-374","2026-07-17",37,3,4,"Enlever le fil à linge à l'extérieur etle remplacer par le nouveau fil",2,8,0,"","2026-09-07","","","","BRETEAU",""],["SG-375","2026-06-23",28,0,4,"baguette verticale du placard coulissant de la chambre qui se décolle",2,8,0,"2026-08-12","","Écol'eau","","42","Nadège R",""],["SG-376","2026-07-20",24,0,4,"frigo à changer ne fais plus de froid",3,8,3,"","2026-07-20","","","208","Vanessa M","OUI"],["SG-377","2026-06-30",25,0,4,"Daaf ou pile à changer",2,8,3,"","","Ronald","","35","Vanessa D",""],["SG-378","2026-07-21",34,3,4,"Odeur forte d'égout dans les toilettes du siège",3,8,3,"","","","","","Aurélie A",""],["SG-379","2026-08-06",28,0,4,"changer abattant WC",2,8,0,"2026-09-08","","","","42","Caroline N",""],["SG-380","2026-09-01",29,0,4,"cuvette WC à refixer",2,8,0,"","","","","1","Nadège R",""],["SG-381","2026-08-06",28,0,4,"Change ampoule plafonner SDB",2,8,0,"","","","","42","Caroline N",""],["SG-382","2026-07-21",18,0,4,"DAF placé derrière le salon de SCDL ou sont entreposé les trottinette et vélo des jeunes (pile ou DAF à changer)",2,8,0,"","","Ronald","","","Vanessa M",""],["SG-383","2026-06-30",25,0,4,"néon SDB à changer",2,8,3,"","","Ronald","","35","Vanessa D",""],["SG-384","2026-08-10",28,0,4,"changer le robinet par un mitigeursdb + joint lavabo",2,8,0,"","","","","42","Nadège R",""],["SG-385","2026-07-22",14,0,4,"Ampoule plafonnier cuisine à changer",2,8,0,"","","Ronald","","cuisine","Vanessa M",""],["SG-386","2026-07-22",14,0,4,"dysfonctionnement plaque à induction",2,8,0,"","","Ronald","","cuisine","Vanessa M",""],["SG-387","2026-07-23",31,0,4,"Prise murale située en face le lit est défixée",2,8,0,"2026-09-09","","","","219","Isaõra","OUI"],["SG-388","2026-07-23",24,0,4,"plus d'eau froide",3,8,3,"","2026-07-24","","","7","Vanessa M","OUI"],["SG-389","2026-07-23",12,0,4,"toilettes bouchés",3,8,1,"","2026-07-24","ABA","2eme intervention au 28/07/26","studio","Vanessa M",""],["SG-390","2026-07-24",15,0,4,"relevé de compteur svp",2,8,0,"","","Ronald","","","Vanessa M",""],["SG-391","2026-07-24",26,0,4,"fuite importante au niveau du ballon d'eau chaude",3,8,0,"2026-07-30","2026-07-31","","","21","Morgane C",""],["SG-392","2026-07-24",14,0,2,"débarasser les cartons dans le local",2,8,3,"","2026-07-24","Ronald","","","Vanessa M",""],["SG-393","2026-07-24",16,0,4,"ampoule des toilettes du haut",2,8,0,"","","Ronald","","","Vanessa M",""],["SG-394","2026-07-29",25,0,4,"Manivelle du VR cassé",2,8,0,"","","","","35","Vanessa D","OUI"],["SG-395","2026-06-18",25,0,4,"Evacuer matelas en mousse",2,8,0,"","","Ronald","","chalet","Caroline N",""],["SG-396","2026-06-01",25,0,4,"Poubelle extérieur de la cour à refixer (près salle commune)",2,8,1,"","2026-06-05","Écol'eau","","Cour","",""],["SG-397","2026-07-07",25,0,4,"Retrait mauvaises herbes cour intérieur + feuilles",4,8,3,"2026-08-14","","Saisonnier","","Cour intérieur","Julie G",""],["SG-398","2026-07-07",25,0,4,"Nettoyage cour intérieur (déchets, karcher, démoussage)",4,8,3,"","","Saisonnier","","Cour intérieur","Julie G",""],["SG-399","2026-03-24",25,0,4,"La porte s'ouvre difficilement",4,8,1,"","2026-06-08","BA Menuiserie","devis BA menuiserie validé","Local poubelle","",""],["SG-400","2026-07-07",25,0,4,"Retrait mauvaises herbes patio intérieur (entre logement 11 et logement 1)",4,8,3,"2026-08-04","2026-08-04","Saisonnier","","Patio","Julie G",""],["SG-401","2026-07-07",25,0,4,"Retrait toiles araignées sur l'intégralité des vitres du patio",4,8,3,"2026-08-14","","Saisonnier","","Patio","Julie G",""],["SG-402","2026-07-24",25,0,5,"Local poubelle très sale et énormément de mouches + bacs jaunes non triés, les poubelles non pas pris les bacs",2,8,3,"","2026-08-04","Ronald","","poubelle","Vanessa D",""],["SG-403","2026-07-01",25,0,4,"Retrait ancienne imprimante",2,8,0,"","","Ronald","","Salle commune","Julie G",""],["SG-404","2026-07-01",25,0,4,"Retrait du réfrigérateur, radiateur.. stockés dans la salle commune Salle commune louée en septembre",2,8,0,"","","Ronald","","Salle commune","Julie G",""],["SG-405","2026-07-07",25,0,5,"Retrait écran ordinateur salle commune",4,8,3,"2026-08-14","","Saisonnier","","salle commune","Julie G",""],["SG-406","2026-07-27",24,0,4,"Chasse d'eau qui coule en continue",2,8,0,"","","","","103","Vanessa M",""],["SG-407","2026-07-27",0,0,1,"Installation des repose-pieds sur les fauteuils ergonomiques",2,8,0,"","","","","Tous les sites MNA + PC sécurité","Marie-Amélie",""],["SG-408","2026-07-28",12,0,4,"porte de garage pas de serrure",2,8,3,"","","Ronald","","","Vanessa M",""],["SG-409","2026-07-28",10,0,4,"Suivi évacuation des poubelles",2,8,6,"","","Saisonnier","","","Vanessa M",""],["SG-410","2026-07-29",24,0,4,"problème chasse d'eau",3,8,0,"","2026-08-04","Écol'eau","","111","Vanessa M","OUI"],["SG-411","2025-07-11",25,0,4,"Porte Freezer cassée",2,8,3,"","2026-06-05","","Fourniture SG, pose Ecol'eau","salle réunion","",""],["SG-412","2026-06-01",27,0,4,"Fuite siphon de l'évier de cuisine",1,8,1,"2026-09-09","","Vendée Habitat","","B002","",""],["SG-413","2026-07-29",22,0,2,"désencombrer les cartons sur toutes les strcutures MNA",2,8,3,"","","Saisonnier","","","Vanessa M",""],["SG-414","2026-07-30",12,0,4,"depuis changement de serrure des chambres 2 jeunes ne peuvent plus fermer avec leur clés",3,8,0,"","","Ronald","","","Vanessa M",""],["SG-415","2026-07-30",12,0,4,"fuite d'eau SDB. Lorsqu'ils ouvrent le robinet, de l'eau s'écoule au niveau du siphon et se répand sur le sol, ce qui finit par inonder la salle de bain,",3,8,0,"","","Ronald","","","Vanessa M",""],["SG-416","2026-08-10",28,0,4,"huiler volet coulissant salon",2,8,0,"2026-09-08","","","","42","Nadège R",""],["SG-417","2026-02-26",27,0,4,"Coffre volet roulant déboîté",1,8,1,"","","Vendée Habitat","","A101","",""],["SG-505","2026-07-31",35,3,4,"Installation câble HDMI 15m dans plafond pour vidéoproj en Sup 1.10",2,8,3,"2026-08-27","","","","SUP 1.10","SUNY",""],["SG-506","2026-07-31",35,3,4,"Installation câble HDMI 15m dans plafond pour vidéoproj en Sup 1.03 (Le câble est déja présent dans la classe)",2,8,3,"2026-08-26","","","","SUP 1,03","SUNY",""],["SG-420","2026-08-06",28,0,4,"Le néon de la cuisine ne fonctionne plus",2,8,0,"","","","","42","Caroline N",""],["SG-421","2026-07-31",24,0,4,"poignée à refixer",2,8,0,"","2026-08-07","","","205","Vanessa M",""],["SG-422","2026-07-31",24,0,4,"changer le frigo",2,8,0,"","2026-08-07","","","205","Vanessa M",""],["SG-423","2026-07-31",24,0,4,"changer le néon de la cuisine",2,8,0,"","2026-08-07","","","205","Vanessa M",""],["SG-424","2026-07-31",24,0,4,"étagère à refixer",2,8,0,"","2026-08-07","","","205","Vanessa M",""],["SG-425","2026-02-23",27,0,4,"Placard du haut coté gauche dans la cuisine ne tient pas ouvert",1,8,1,"2026-09-09","","Vendée Habitat","","A104","",""],["SG-426","2026-07-31",24,0,4,"Tapisserie autour du WC qui se décolle",2,8,0,"","2026-08-07","","","205","Vanessa M",""],["SG-427","2026-08-06",28,0,4,"Refaire le joint de l'évier de la cuisine",2,8,0,"2026-09-08","","","","42","Caroline N",""],["SG-428","2026-08-06",28,0,4,"Remettre un bouchon + chainette à l'évier de la cuisine",2,8,0,"2026-09-08","","","","42","Caroline N",""],["SG-429","2026-08-03",21,3,4,"Rideaux reçu pour EDP - Installer avant rentrée",4,8,3,"","","Anthony / Tony","","bureau formateur EDP","Harmonie C",""],["SN-2026-08-03-neonkitchene","2026-08-03",26,0,4,"Néon kitchenette à changer",2,8,0,"2026-08-17","","Arnaud Élec","","50","Morgane C","OUI"],["SG-431","2026-08-03",26,0,4,"Bonde lavabo à réparer (ne ferme pas entièrement)",2,8,0,"2026-08-17","","Écol'eau","","50","Morgane C","OUI"],["SG-432","2026-08-03",26,0,4,"tiroir sous lit déssoudé sur la droite",2,8,0,"2026-09-02","","","","50","Morgane C","OUI"],["SG-433","2026-08-10",28,0,4,"Revisser poignée porte entrée ou la changer",2,8,0,"2026-09-08","","","","42","Nadège R",""],["SG-525","2026-08-04",24,0,4,"Changer panneaux l'aide entrée de la résidence",2,8,0,"","","","","","Amélie A",""],["SG-435","2026-09-01",29,0,4,"huiler porte placard éléctricité",2,8,0,"","","","","1","Nadège R",""],["SG-436","2026-08-04",29,0,4,"détartrage wc et réglage chasse d'eau (éclaboussures)",2,8,0,"","","","","3","Caroline N",""],["SG-437","2026-08-04",29,0,4,"la sonnette ne fonctionne pas",2,8,0,"","","","","5","Caroline N","OUI"],["SG-438","2026-08-05",26,0,4,"remplacer réfrigérateur (location au 17/08)",2,8,0,"2026-08-17","","Écol'eau","","33","Morgane C",""],["SG-439","2026-08-06",34,3,4,"tube néon HS",2,8,0,"","2026-09-07","","","Tisanerie","Marine S",""],["SG-532","2026-08-06",7,0,4,"Porte des WC bureau éduc ne ferme plus",3,8,0,"","","Ronald","","Bureau éduc","",""],["SG-441","2026-08-06",28,0,4,"Remettre le champs des portes coulissantes + réglages des portes car elles coulissent très mal",2,8,0,"2026-09-08","","","","42","Caroline N",""],["SG-442","2026-08-10",28,0,4,"fuite au niveau du robinet cuisine",3,8,0,"2026-09-08","","","","42","Nadège R",""],["/","2024-10-14",28,0,4,"nettoyage complet + lessivage murs",1,8,0,"","","","","45","",""],["SG-444","2026-07-22",28,0,4,"le joint de la porte d'entrée est décollé",2,8,0,"2026-09-08","","","","45","Nadège R","OUI"],["SG-445","2026-07-22",28,0,4,"porte du placard sous évier cassée",2,8,0,"2026-09-08","","","","45","Nadège R","OUI"],["SG-446","2026-07-31",28,0,4,"changer abattant wc",2,8,0,"2026-08-12","","Écol'eau","","46","Caroline N",""],["SG-447","2026-07-31",28,0,4,"détartrage wc",2,8,0,"2026-08-12","","Écol'eau","","46","Caroline N",""],["SG-448","2026-07-31",28,0,4,"remettre un bouchon + chainette évier cuisine",2,8,0,"2026-08-12","","Écol'eau","","46","Caroline N",""],["SG-449","2026-07-31",28,0,4,"changer le meuble sous l'évier",2,8,0,"2026-08-12","","Écol'eau","","46","Caroline N",""],["SG-450","2026-06-01",28,0,4,"poignée salle de bain qui est mal fixée",1,8,0,"2026-08-12","","Écol'eau","","47","","OUI"],["SG-545","2026-08-07",24,0,4,"Réparer porte local vélo",2,8,0,"","","","","local vélo","AmélieA",""],["SG-452","2026-06-01",28,0,4,"doute sur le fonctionnement VMC salle de bain ET cuisine",1,8,0,"2026-08-12","","Écol'eau","","47","","OUI"],["SG-453","2026-06-01",28,0,4,"pommeau de douche très entartré et barre de douche mal fixéeobligée de la tenir pour que l'eau coule",1,8,0,"2026-08-12","","Écol'eau","","47","","OUI"],["SG-454","2026-08-06",28,0,4,"Evier cuisine bouché",2,8,0,"2026-09-08","","","","48","Caroline N","OUI"],["SG-455","2026-07-09",28,0,4,"Evacuation carton archives sous le copieur du bureau secrétariat : a évacuer",4,8,3,"2026-08-06","","Saisonnier","","Bureau accueil","Julie G",""],["SG-456","2026-07-17",28,0,4,"1 lumière allumée dans coursive de droite 1er étage",2,8,0,"2026-08-12","","Arnaud Élec","","coursive","Nadège R",""],["SG-457","2026-02-06",28,0,4,"l'éclairage coursive RDC Aile A ne fonctionne toujours pas",1,8,0,"","","","Valentin a été avertis","Coursive RDC A","",""],["SG-458","2026-08-07",26,0,4,"fuite mitigeur douche",3,8,0,"2026-09-02","","","","50","Morgane C","OUI"],["SG-544","2026-08-07",24,0,4,"Porte laverie à réparer / régler pour que le fermeture soit - violente",2,8,0,"","2026-08-07","","","laverie","AmélieA",""],["SG-456","2026-08-07",24,0,4,"Grande plaque cuisine ne fonctionne pas",2,8,0,"","2026-08-13","","","305","AmélieA","OUI"],["SG-461","2026-08-10",31,0,4,"Défaut d'écoulement au niveau de l'evierr de la cuisine",2,8,0,"2026-09-09","","","","202","guitton B",""],["SG-462","2026-08-10",26,0,4,"La porte d'entrée ne se vérouille plus depuis l'intérieur",3,8,3,"2026-08-12","","","Fait par Ronald","13","Caroline N","OUI"],["SG-463","2026-08-10",26,0,4,"Fuite wc à l'arrière",3,8,3,"2026-08-12","","","Fait par Ronald","74","Caroline N","OUI"],["SG-464","2026-08-10",26,0,4,"Fuite au niveau du siphon de l'évier de la cuisine",2,8,0,"2026-09-02","","","","74","Caroline N","OUI"],["SG-465","2026-06-15",28,0,4,"Installer la banderole",2,8,3,"","2026-06-18","SM","INSTALATION SOUS 15J","extérieur - voir photo de mon mail du 15/06","Sandy GREGOIRE",""],["SG-466","2026-08-11",24,0,4,"Pas d'eau froide dans le logement",3,8,0,"","2026-08-13","","","305","Amélie A","OUI"],["SG-565","2026-08-11",26,0,4,"Les 2 interrupteurs sur le mur de l'entrée côté salle de bain disfonctionnent",2,8,0,"2026-09-02","","","","50","Caroline N","OUI"],["SG-468","2026-07-09",28,0,4,"Un frigo à évacuer dans la laverie (une affiche est collé dessus A EVACUER)",4,8,3,"2026-08-06","","Saisonnier","","Laverie","Julie G",""],["SG-469","2026-06-29",28,0,4,"enlèvement canapé dans le local poubelles pas de carte de déchetterie, attention aux punaises de lit",2,8,3,"","","Saisonnier","réalisé par PES","Local poubelle","Nadège R",""],["SG-470","2026-07-09",28,0,5,"Nettoyage des contenairs poubelles Plainte réccurente des résidents qui vivent à côté, odeurs ++",2,8,3,"","","Saisonnier","réalisé par PES","Local poubelle","Julie G",""],["SG-471","2026-07-09",28,0,4,"Retrait d'un deuxième canapé dans le local poubelle - il devient difficile de sortir les poubelles",2,8,3,"","","Saisonnier","réalisé par PES","Local poubelle","Julie G",""],["SG-472","2026-07-09",28,0,4,"Un congélateur dans le local technique + un ventilateur cassé + 2 chaises + un carton avec divers éléments - 1er étage (une affiche est collé dessus A EVACUER)",4,8,3,"2026-08-06","","Saisonnier","","Local technique","Julie G",""],["SG-473","2026-07-09",28,0,4,"Un frigo à nettoyer (identifié à Nettoyer)",4,8,3,"2026-08-06","","Saisonnier","","Local technique","Julie G",""],["SG-474","2026-06-01",28,0,4,"lumières extérieures parking cassées ou ne fonctionnent plus le soir",1,8,0,"","","","","Parking","",""],["SG-475","2026-07-09",28,0,4,"Retrait d'un barbecue sur le parking de la résidence",4,8,3,"2026-08-06","","Saisonnier","","Parking","Julie G",""],["SG-476","2026-06-25",25,0,4,"Relevé des compteurs",2,8,0,"","","","","","Vanessa D",""],["SG-477","2023-05-10",28,0,4,"Pas d'ampoule dans la salle commune, à coté du bureau de Florine",1,8,0,"","","","","parties communes","",""],["SG-478","2026-08-18",26,0,4,"Fuite au niveau du siphon du chauffe eau",3,8,0,"2026-08-19","","","","21","Caroline N","OUI"],["SG-479","2026-08-18",26,0,4,"la porte d'entrée frotte au sol provoquant une dégradation du sol",2,8,0,"2026-08-19","","","","21","Caroline N","OUI"],["SG-480","2026-08-18",26,0,4,"fuite siphon du lavabo de la salle de bain",2,8,0,"2026-09-02","","","","7","Caroline N","oui"],["SG-481","2026-08-19",12,0,4,"Poignée de la porte d'entrée qui ne tient plus",2,8,0,"","","Ronald","","","Julie C",""],["SG-482","2026-07-13",30,0,3,"Tondre devant tous les logements en RDC - Les résidents ne peuvent plus fermer leur volet",3,8,0,"2026-08-18","","","","extérieur","Vanessa D",""],["SG-587",null,23,0,4,"Joint frigo HS",3,8,0,"","","","","40","Amélie A","OUI"],["SG-484","2026-08-04",29,0,4,"la sonnette ne fonctionne pas",2,8,0,"","","","","6","Caroline N",""],["SG-485","2026-06-30",29,0,4,"poignée porte freezer cassée, avait déjà une fissure à l'entrée du résident",2,8,0,"","","","","8","Nadège R",""],["SG-486","2026-08-27",29,0,4,"syphon cuisine à vérifier",2,8,0,"","","","","8","Nadège R",""],["SG-487","2026-08-27",29,0,4,"poignée congélateur à réparer ou à changer",2,8,0,"","","","","8","Nadège R",""],["SG-488","2026-08-27",29,0,4,"bloc chasse d'eau qui se décolle",2,8,0,"","","","","8","Nadège R",""],["SG-489","2026-08-27",29,0,4,"joints cuisine à refaire",2,8,0,"","","","","8","Nadège R",""],["SG-490","2026-09-01",29,0,4,"syphon à nettoyer",2,8,0,"","","","","8","Nadège R",""],["SG-491","2026-09-01",29,0,5,"fond des wc à détarter",2,8,0,"","","","","8","Nadège R",""],["SG-492","2026-09-01",29,0,4,"réglage chasse d'eau WC",2,8,0,"","","","","8","Nadège R",""],["SG-604","2026-08-21",8,0,4,"Faience douche HS, plaque de commacelle",3,8,0,"","","","","12","Amélie A","OUI"],["SG-605","2026-08-24",24,0,4,"Plafonnier pièce de vie : manque couvercle & une ampoule",2,8,0,"","2026-09-01","","","205","Amélie A","OUI"],["SG-495","2026-08-24",29,0,4,"Fuite siphon de la salle de bain",2,8,0,"","","","","14","Caroline N","OUI"],["SG-496","2026-08-24",29,0,4,"Fuite siphon de l'évier de la cuisine",2,8,0,"","","","","14","Caroline N","oui"],["SG-497","2026-08-24",28,0,6,"le résident ne peut pas fermer sa porte de l'extérieur, il a déjà eu ce problème en début d'année",3,8,0,"","","","","8","Nadège R","OUI"],["SG-498","2026-08-24",24,0,4,"relevé compteur avant le 31/08/26",2,8,0,"","","","","","Vanessa M",""],["SG-499","2026-08-24",24,0,4,"chasse d'eau qui dysfonctionne",2,8,0,"","","","","9","Vanessa M",""],["SG-500","2026-08-24",24,0,4,"DAF défectueux",2,8,0,"","","","","9","Vanessa M",""],["SG-501","2026-08-24",26,0,4,"spot entrée à changer",2,8,0,"2026-09-02","","","","55","Morgane C",""],["SG-502","2026-08-24",26,0,4,"changer abattant WC",2,8,0,"2026-09-02","","","","20","Morgance C",""],["SG-503","2026-08-24",26,0,4,"DAF à mettre",2,8,0,"2026-09-02","","","","20","Morgane C",""],["SG-504","2026-08-24",26,0,4,"porte d'entrée à regler",2,8,0,"2026-09-02","","","","20","Morgane C",""],["SG-505","2026-09-10",31,0,4,"Malgré intervention du 09/09/2026, le Wc fuit toujours dans la cuvette - Pb mécanisme/flotteur",2,8,0,"2026-09-15","","","Lors de lintervention du 09/09 je n'ai pas constatéde fuite evidente","224","Isaõra","OUI"],["SG-506","2026-08-24",26,0,4,"régler porte entrée bureau caroline",2,8,0,"2026-09-02","","","","bureau caroline","Morgane C",""],["SG-507","2026-08-24",24,0,4,"enlever le frigo dans le bureau de Vanessa",2,8,0,"","","","","bureau RS","Vanessa M",""],["SG-508","2026-08-24",10,0,4,"Velux désenfumage ouvert - impossibilité de le refermer",3,8,0,"","","Ronald","","","Vanessa M",""],["SG-509","2026-08-24",24,0,4,"Suite coupure de courant lumière qui reste allumée en continue dans les parties communes",3,8,0,"","","","","parties communes","Vanessa M",""],["SG-510","2026-08-24",24,0,4,"Frigo H.S ne fait plus de froid",3,8,0,"","","","","5","Vanessa M",""],["SG-511","2026-08-24",26,0,4,"plaques de cuisson très très lentes",3,8,0,"2026-09-02","","","","33","Morgane C","OUI"],["SG-512","2026-08-25",21,3,1,"Demande d'aide pour un démagement prendre le bureau métallique anciennement de l'edp qui se trouve stocké dans le foyer pour l'installer dans l' ancien bureau d'eric prendre le bureau qui se trouve déja dans cette espace pour le mettre dans l'ancien bureau de benoit chevillon et ramener le bureau de florence pichon qui est actuellement dans le bureau de nathalie lavigne mettre l'armoire métallique qui se trouve dans le local maintenance dans l'ancien bureau de benoit également",3,8,0,"","","","","bureau à l'entrée du lycée porte principale","menan Sandrine",""],["SG-513","2026-08-25",24,0,4,"Frigo ne fait plus de froid",3,8,0,"","","","","306","Vanessa M",""],["SG-514","2026-09-01",29,0,4,"charnière porte étagère droite cuisine cassée",2,8,0,"","","","","15","Nadège R",""],["SG-515","2026-09-01",29,0,4,"pas de pression à la douche, ne put être reloué en l'état",3,8,0,"","","","","15","Nadège R",""],["SG-633","2026-08-25",31,0,4,"Serrure local a vélos HS",2,8,3,"2026-09-09","","","","exterieur","Lionel B",""],["SG-517","2026-08-25",26,0,4,"remettre des poignées aux meubles kitchenette",2,8,0,"2026-09-02","","","","18","Morgane C",""],["SG-518","2026-08-25",26,0,4,"Changement abattant WC",2,8,0,"2026-09-02","","","","18","Morgane C",""],["SG-519",null,34,3,4,"Néon HS",2,8,0,"","2026-09-07","","","Cuisine","Aurélie A",""],["SG-520","2026-08-26",26,0,4,"changement néon cuisine",3,8,0,"2026-09-02","","","","65","Morgane C","OUI"],["SG-521","2026-08-26",26,0,4,"changement frigo",3,8,0,"2026-09-02","","","","65","Morgane C","OUI"],["SG-522","2026-08-26",26,0,4,"remettre bonde lavabo sdb",3,8,0,"2026-09-02","","","","65","Morgane C","OUI"],["SG-523","2026-08-26",26,0,4,"refixer ampoule salon",3,8,0,"2026-09-02","","","","65","Morgane C","OUI"],["SG-524","2026-08-26",26,0,4,"refixer DAF",2,8,0,"2026-09-02","","","","14","Morgane C","OUI"],["SG-525","2026-08-26",24,0,4,"Plaque cuisson fait sauter le compteur si lumière allumé",2,8,0,"","2026-09-01","","RAS","303","Amélie A","OUI"],["SG-526","2026-08-26",24,0,4,"Joint plaque cuisson retiré, à refaire ?",2,8,0,"","2026-09-01","","","205","Amélie A","OUI"],["SG-527","2026-08-27",12,0,4,"lave-linge : hublot ne se ferme plus et impossible de lancer un programme",3,8,0,"","","Ronald","","","Vanessa M","OUI"],["SG-528","2026-08-27",24,0,4,"Frigo ne fait plus de froid",3,8,0,"","2026-09-01","","Frigo laissé chez le locataire ,il doit descendre l'ancien à l'ancien","109","Amélie A","OUI"],["SG-529","2026-07-24",25,0,4,"Faire relevés des compteurs avant le 31 juillet",2,8,1,"","","","","","Vanessa D",""],["SG-530","2026-08-27",26,0,4,"Réglage porte d'entrée (très difficile à ouvrir)",3,8,0,"2026-09-02","","","","52","Morgane C","OUI"],["SG-531","2026-08-27",26,0,4,"Réglage frigo (frotte énormément au sol)",3,8,0,"2026-09-02","","","","52","Morgane C","OUI"],["SG-532","2026-08-27",21,3,4,"Il faut déconnecter les prises de la salle bel air 0,2 dont la terre est connecté au 230V",0,8,3,"","","","","Bel air 0,2","Fabrice N",""],["SG-533","2026-08-27",21,3,4,"Goulote cable HDMI à côté du tableau à recoller",3,8,0,"","2026-08-31","","","Bel air 0,3","Fabrice N",""],["SG-534","2026-08-27",21,3,4,"Volet roulant bloqué en position fermé",3,8,0,"","2026-09-01","","","Bel air 0,3","Fabrice N",""],["SG-535","2026-08-27",26,0,4,"Changer le néon de la laverie",2,8,0,"2026-09-02","","","","laverie","Caroline N",""],["SG-536","2026-08-25",29,0,4,"fuite siphon du lavabo de la SDB",2,8,0,"","","","","25","Caroline N","OUI"],["SG-537","2026-08-20",29,0,4,"refixer serrure trappe du port-bagage",2,8,0,"","","","","26","Nadège R",""],["SG-538","2026-08-31",31,0,4,"La chasse d'eau coule en continu - pb méc WC/ flotteur",2,8,0,"2026-09-09","","","","224","Isaõra",""],["SG-539","2026-08-31",31,0,4,"Le syphon de la cuisine résident ne tient plus",3,8,0,"2026-09-09","","","","cuisine résidents","Isaõra",""],["SG-540","2026-08-31",24,0,4,"volet fermé ne remonte plus",2,8,0,"","2026-09-01","","","405","Vanessa M",""],["SG-541","2026-08-31",26,0,4,"plaque du bas qui fait sauter le compteur",2,8,0,"2026-09-02","","","","64","Morgane C","OUI"],["SG-542","2026-08-31",21,3,4,"salle bel air 0,2 (classe term cgea2) couper l'arrivée d'eau",1,8,0,"","2026-09-01","","","bel air 0,2","Hugues A",""],["SG-543","2026-08-31",26,0,4,"régler porte entrée",2,8,0,"2026-09-02","","","","14","Morgane C","OUI"],["SG-544","2026-08-31",26,0,4,"régler porte entrée",2,8,0,"2026-09-02","","","","43","Morgane C","OUI"],["SG-545","2026-08-31",26,0,4,"les plaques font sauter le différentiel",3,8,0,"2026-09-02","","","","65","Caroline N","OUI"],["SG-546","2026-08-31",26,0,4,"poignée salle de bain fixé à l'envers",2,8,0,"2026-09-02","","","","4","Morgane C","OUI"],["SG-547","2026-08-31",26,0,4,"plaque du bas qui fait sauter le compteur",3,8,0,"2026-09-02","","","","4","Morgane C","OUI"],["SG-548","2026-08-31",26,0,4,"abattant WC à refixer",2,8,0,"2026-09-02","","","","4","Morgane C","OUI"],["SG-549","2026-08-31",26,0,4,"évacuer frigo du bureau caroline",2,8,0,"2026-09-02","","","","bureau caroline","Morgane C",""],["SG-550","2026-08-31",26,0,4,"mettre frigo",2,8,0,"2026-09-02","","","","8","Morgane C",""],["SG-551","2026-09-01",8,0,4,"évier bouché",2,8,0,"","","","","13","Vanessa M",""],["SG-552","2026-09-01",29,0,4,"régler les portes étagères cuisine qui se frottent quand on les ouvre ensemble",2,8,0,"","","","","22","Nadège R",""],["SN-2026-09-01-ilfaudraitch","2026-09-01",21,3,4,"il faudrait changer les barillets des portes bel air des 3 classes de term CGEA",2,8,3,"2026-09-02","","","remplacé par le mv 10","classe BEL AIR","H André",""],["SG-554","2026-08-20",29,0,4,"joints cuisine à refaire",2,8,0,"","","","","26","Nadège R",""],["SG-555","2026-07-20",25,0,3,"porte donnant sur le jardin est de nouveau débloquée et beaucoup de passages - merci de la revérouillée comme auparavant",2,8,3,"","","Ronald","","Extérieur","Vanessa D",""],["SG-556","2026-08-20",29,0,4,"réparer porte meuble sous évier",2,8,0,"","","","","26","Nadège R",""],["SG-557","2026-08-20",29,0,4,"pieds chaises à revisser",2,8,0,"","","","","26","Nadège R",""],["SG-558","2026-09-01",26,0,4,"mettre bonde lavabo",2,8,0,"2026-09-02","","","","8","Morgane C",""],["SG-559","2026-09-01",26,0,4,"changer plaques de cuisson",2,8,0,"2026-09-02","","","","8","Morgane C",""],["SG-560","2026-08-20",29,0,3,"barrière bois qui s'effondre devant la résidence le long du parking, elle risque de tomber",3,8,0,"","","","","","Nadège R",""],["SG-561","2026-08-20",29,0,4,"une serrure de boîte aux lettres à changer , celle du 17 n'est pas accessible, le résident du 17 utilise donc la 1ère boîte aux lettres en haut à gauche",2,8,0,"","","","","","Nadège R",""],["SG-562",null,22,2,0,"poignée de porte d'entrée dortoir à refixer",1,8,0,"","","","","ch 218","",""],["SG-563",null,22,2,0,"box de gauthier étagère gauche cassée petite penderie",1,8,0,"","","","","ch 114","",""],["SG-564","2026-09-02",25,0,4,"Retirer les miroirs dans la salle commune (en lien avec demande du 01/07/26) Salle louée en septembre",2,8,0,"","","Ronald","","Salle commune","Julie G",""],["SG-565","2026-04-27",28,0,4,"porte extérieure qui mène au local poubelle bloquée, les poubelles sont dehors",1,8,0,"","","","serrure de nouveau cassée, il manque le pêne (changer il y a environ 3 mois)","Porte vers local poubelle","",""],["SG-566","2026-07-09",28,0,4,"Salle commune étage - 2 meubles à évacuer (une affiche est collé dessus A EVACUER)",4,8,3,"2026-08-06","","Saisonnier","","Salle commune","Julie G",""],["SG-567","2026-07-17",28,0,4,"chasse d'eau qui coule tout le temps, j'ai coupé l'arrivée d'eau",3,8,0,"2026-08-12","","Écol'eau","","salle commune","Nadège R",""],["SG-568","2026-07-09",28,0,4,"WC rez de chaussée : un meuble 3 tiroirs à évacuer (une affiche est collé dessus A EVACUER)",4,8,3,"2026-08-06","","Saisonnier","","WC rez de chaussée","Julie G",""],["SG-569","2026-06-29",28,0,4,"enlèvement vélos encombrants",2,8,3,"2026-08-06","","Saisonnier","","","Nadège R",""],["SG-570","2026-07-07",31,0,2,"Enlever les vélos situés dans le local vélo. Ils sont empilés",1,8,0,"2026-09-15","","","","Local vélo","Isaõra",""],["SG-571","2026-09-02",28,0,2,"enlèvement grande TV stockée dans la laverie",2,8,0,"2026-09-08","","","","","Nadège R",""],["SG-572","2026-09-02",39,3,4,"Sanitaire 7- douche 4 : pas de pression",3,8,0,"","2026-08-08","","","le puy","F. Djenadi",""],["SG-573",null,22,2,0,"ch 114 : interrupteur chambre cassé",3,8,0,"2026-09-08","","","","Les ormeaux","",""],["SG-574",null,22,2,0,"ch 316 - box :Heidi :lumiere de box ne fonctionne pas",3,8,0,"","","","","les Landes","",""],["SG-575","2026-09-03",21,3,4,"Rideau a raccrocher au labo biologie",1,8,0,"","2026-09-04","","","labo biologie","H andre",""],["SG-576","2026-09-03",7,0,4,"poignée de la chambre cassée - impossible de l'ouvrir de l'extérieur",3,8,0,"","","Ronald","","chambre 8","Vanessa M",""],["SG-577","2026-09-03",12,0,4,"Une des vis de la plaque mise pour la serrure du garage de la moutonnerie ne tient plus",2,8,0,"","","Ronald","","porte garage","Vanessa M",""],["SG-578","2026-09-03",35,3,4,"Chasse d'eau cassé toilette etage sup agri",3,8,0,"","2026-09-04","","","etage sup agri","Laurine R",""],["SG-797","2026-09-09",5,3,4,"Au N-1, WC Hommes, la lumière du côté des utinoirs est grillée. Selon Arnaud, la douille est à changer car c'est un vieux système et les ampoules n'existent plus...",2,8,0,"","","","","N-1","Nathalie B",""],["SG-580","2026-09-03",38,3,4,"L'un des robinets laisse couler de l'eau sans arrêt si on ne tire pas le bouton à poussoir",3,8,0,"","2026-09-10","","","Toilettes hommes","Clémence G",""],["SG-581",null,39,2,0,"Ch 221: box a Oceane Michaud : Neon de bureau a changer",2,8,0,"","2026-09-10","","","Le puy","",""],["SG-582","2026-09-03",23,0,4,"remplacer frigo (HS à cause dégat des eaux)",3,8,0,"","","Ronald","","163","Morgane C","OUI"],["SG-583",null,39,2,0,"ch 304 box Naolie Bridonneau : Prise sur le bloc lumiere qui fonctionne pas",2,8,0,"","2026-09-10","","","chene vert","",""],["SG-584",null,22,2,0,"Sanitaire 6 : douche 5 : evier bouche et le robinet du lavabo bouche",1,8,0,"2026-09-08","","","","dortoir le puy","",""],["SG-585","2026-08-31",26,0,4,"refixer mitijeur cuisine",2,8,0,"2026-09-14","","","","27","Morgane C","OUI"],["SG-586","2026-08-27",26,0,4,"régler porte (très difficile ouverture et fermeture)",3,8,0,"2026-09-14","","","","47","Morgane C","OUI"],["SG-587","2026-09-04",23,0,4,"plus d'eau chaude",3,8,0,"","","Ronald","","81","Morgane C","OUI"],["SG-588","2026-09-08",25,0,4,"Fuite robinet évier cuisine",2,8,0,"","","","","14","Vanessa D",""],["SG-589","2026-09-08",29,0,4,"refaire joints cuisine",2,8,0,"","","","","30","Nadège R",""],["SG-590","2026-09-04",26,0,4,"refixer spot sdb",2,8,0,"2026-09-14","","","","50","Morgane C","OUI"],["SG-591","2026-09-08",38,3,4,"Câble USB de la salle 8 (écrasé)",3,8,0,"","","","","Salle 8","Clémence",""],["SG-592","2026-09-07",7,0,4,"Serrure toilettes qui ne ferme plus",3,8,0,"","","Ronald","","bureau éducateur","Vanessa M",""],["SG-593","2026-09-07",21,3,4,"Retirer le tableau blanc de mon bureau pour le fixer dans la salle sec 0.3, et enlever le tableau défectueux, merci",3,8,0,"","2026-09-08","","","Bât secondaire","Chevillon B",""],["SG-594","2026-09-07",21,3,4,"Fixer une bande de prises dans la salle sec 0,3 pour brancher les tablettes, merci",3,8,0,"","","","","Bât secondaire","Chevillon B",""],["SG-595","2026-09-04",25,0,4,"Plaques de cuisson ne chauffent quasiment pas",2,8,0,"","","","","11","Vanessa D",""],["SG-596",null,22,2,0,"Ch 111 : 1er box a gauche : Neon du bureau a changer",3,8,0,"","2026-09-08","","","les tonnelles","",""],["SG-597",null,22,2,0,"Ch 211: 3ieme box a droite : Neon de bureau a changer",3,8,0,"","2026-09-08","","","le puy","",""],["SG-598",null,22,2,0,"Sanitaire 1 : Douche 4 et 6 : eviers bouchés",3,8,0,"","2026-09-08","","","la fontaine","",""],["SG-599","2026-09-04",25,0,4,"Mettre frigo dans son meuble d'origine (enlever le dessus si cela est possible, afin qu'il passe)",2,8,0,"","","","","11","Vanessa D",""],["SG-600","2026-09-04",25,0,4,"Robinet SDB : tartre + fuite",2,8,0,"","","","","11","Vanessa D",""],["SG-601","2026-09-04",25,0,4,"Portes coulissantes très dures à ouvrir",2,8,0,"","","","","11","Vanessa D",""],["SG-602","2026-08-31",26,0,4,"L'eau de la douche coule juste 2 secondes",2,8,0,"2026-09-14","","","","52","Morgane C","OUI"],["SG-603","2026-09-10",26,0,4,"fuite groupe sécu ballon",2,8,0,"2026-09-14","","","","52","Morgane C","OUI"],["SG-604","2026-09-09",21,3,4,"Refixer la goulotte électrique dans la salle des AVS et réparer la porte",2,8,0,"","2026-09-06","","","Bureau des AVS","Chevillon B",""],["SG-605","2026-09-10",28,0,4,"néon qui clignotte , le résident a changé 2 fois l'ampoule",3,8,0,"2026-09-16","","","","18","Nadège R",""],["SG-606","2026-09-10",26,0,4,"néon kitchenette à changer (il s'allume une fois sur deux)",2,8,0,"2026-09-14","","","","52","Morgane C","OUI"],["SG-607","2026-09-04",26,0,4,"fuite mitijeur cuisine",3,8,0,"2026-09-14","","","","62","Morgane C","OUI"],["SG-608","2026-07-23",31,0,4,"Condamner la prise murale à côté du local \"ATMOS\" - RDC aile B",1,8,0,"2026-09-15","","","","RDC AILE B","Isaõra",""],["SG-609","2026-06-02",31,0,4,"vérifier les tables de jardin",1,8,0,"2026-09-15","","SM","","Rez-de jardin","",""],["SG-610","2026-09-10",29,0,4,"cuvette WC à revisser",2,8,0,"","","","","24","Nadège R","OUI"],["SG-611","2026-09-10",29,0,4,"porte étagère dessuis évier à régler, frottement au mur",2,8,0,"","","","","24","Nadège R","OUI"],["SG-612","2026-09-10",26,0,4,"plaques de cuisson ne chauffent pas",3,8,0,"2026-09-14","","","","62","Morgane C","OUI"],["SG-613","2026-09-10",26,0,4,"Réglage porte d'entrée",2,8,0,"2026-09-14","","","","62","Morgane C","OUI"],["SG-614","2026-09-11",26,0,4,"refixer socle spot sdb",2,8,0,"2026-09-14","","","","67","Morgane C","OUI"],["SG-615","2026-09-11",26,0,4,"Mettre DAF",2,8,0,"2026-09-14","","","","67","Morgane C","OUI"],["SG-616","2026-09-08",26,0,4,"Plus d'électricité dans le logement. Echange Téléphonique avec Valentin. Dépannage impossible à distance",3,8,0,"2026-09-14","","","","75","Caroline N","OUI"],["SG-617","2026-09-08",26,0,4,"Problème de pression d'eau au niveau de la douche",2,8,0,"2026-09-14","","","","82","Caroline N","OUI"],["SG-618","2026-09-11",38,3,4,"réglage de notre porte d'entrée qui est difficile à fermer",2,8,0,"","","","","Première porte d'entrée à côté de l'accueil","Clémence G",""],["SG-619","2026-09-11",21,3,4,"Pose d'un cadenas dans le petit placard de gauche en dessous de la table de l'amphi + enlever les étagères du petit placard pour pouvoir insérer l'enceinte debout",3,8,0,"","2026-09-11","","","Amphi SUP","Clémence G",""],["SG-620","2026-09-14",25,0,5,"Nettoyage cour intérieur de la résidence : retrait des déchets au sol, mégots, bouteilles, ect..",2,8,0,"","","","","Cour","Julie G",""],["SG-621","2026-07-21",28,0,4,"remettre barillet serrure local poubelle",2,8,0,"2026-09-21","","Service maintenance","","","Nadège R",""],["SG-622","2026-09-02",25,0,4,"Miroir rouillé, à changer",2,5,0,"","","Ronald","autorisation de la résidente à entrer sans sa présnce","31","Vanessa D","OUI"],["SG-623","2026-09-01",21,3,4,"Ajouter un tableau blanc dans mon bureau (entrée du lycée)",2,5,0,"2026-09-25","","","","","F PICHON",""],["SG-624","2026-09-01",24,0,4,"Frigo ne fait plus de froid - à changer",3,8,0,"","","","","303","Vanessa M",""],["SG-625","2026-09-01",24,0,4,"étagère à refixer (au dessus du lit)",2,7,0,"2026-09-25","","","","502","Vanessa M",""],["SG-626","2026-09-01",29,0,4,"plafond de salle de bain piqué",2,5,1,"","","Mickaël Fouet","","1","Nadège R",""],["SG-627","2026-08-20",29,0,4,"table à réparer ou à changer (un pied cassé)",2,5,4,"","","Mme Gandon","","26","Nadège R",""],["SG-628","2026-09-01",21,3,4,"La porte de la salle Sec1.7 ne s'ouvre pas une fois qu'elle est fermée à clefs",3,8,0,"","","","RAS","sec 1-7","Lydia BOUDON",""],["SG-629","2026-08-20",29,0,4,"fissure verticale long du mur entre salle de bain et kitchenette à colmater",2,5,0,"","","Mickaël Fouet","","26","Nadège R",""],["SG-630","2026-08-20",29,0,4,"retouches éclats porte salle de bain coté extérieur",2,5,0,"","","Mickaël Fouet","","26","Nadège R",""],["SG-631","2026-09-01",16,0,4,"volet qui ne se remonte plus",2,8,0,"","","Ronald","","entrée","Vanessa M",""],["SG-632","2026-08-31",8,0,4,"Ajout d'une table ou un bureau dans le logement",2,5,0,"","","","","159","Vanessa M",""],["SG-633","2026-08-20",29,0,4,"reboucher éclats placard compteur eau",2,5,0,"","","Mickaël Fouet","","26","Nadège R",""],["SG-634","2026-09-01",29,0,4,"trou à reboucher sur mur cuisine",2,5,0,"","","Mickaël Fouet","","22","Nadège R",""],["SG-635","2026-08-25",29,0,1,"changer le matelas , pas en stock",2,5,4,"","","","Faire la demande auprés de Mme Gandon","22","Nadège R",""],["SG-636","2026-08-27",26,0,4,"Le volet roulant ne s'ouvre et ne se ferme plus. Location 31/08",3,5,0,"","","BA Menuiserie","","27","Caroline N","OUI"],["SG-637","2026-08-27",24,0,4,"commode cassée",2,5,0,"2026-09-25","","","","159","Vanessa M","OUI"],["SG-638","2026-08-26",26,0,4,"changement séche-serviette, corrossion avancée",3,3,0,"","","","","65","Morgane C","OUI"],["SG-639","2026-08-25",29,0,4,"peinture murs entier salon ou juste une bande où la peinture est arrachée?",2,5,1,"","","Mickaël Fouet","","22","Nadège R",""],["SG-640","2026-08-24",26,0,4,"nettoyage hublots et toiles araignées coursives",2,5,0,"","","Mickaël Fouet","","résidence","Morgane C",""],["SG-641","2026-08-24",23,0,4,"Changement barillet, pas de clé",3,5,0,"","","","","146","Amélie A",""],["SG-642","2026-08-27",29,0,4,"champ d'une étagère au dessus évier abimé et décollé",2,5,0,"","","","","8","Nadège R",""],["SG-643","2026-08-27",29,0,4,"fissure et éclat plafond salon",2,5,0,"","","Mickaël Fouet","","8","Nadège R",""],["SG-644","2026-08-27",29,0,4,"marque humidité plafond salle de bain et cuisine",2,5,0,"","","Mickaël Fouet","","8","Nadège R",""],["SG-645","2026-08-20",29,0,4,"repeindre intérieur porte entrée",2,5,1,"","","Mickaël Fouet","","26","Nadège R",""],["SG-646","2026-08-20",29,0,4,"repeindre plafond logement",3,5,1,"","","Mickaël Fouet","","26","Nadège R",""],["SG-647","2026-08-20",29,0,4,"repeindre murs logement pour éviter de nouvelles dégradations",3,5,1,"","","Mickaël Fouet","","26","Nadège R",""],["SG-648","2025-03-12",28,0,4,"voir si possibilité de remettre en état les murs",1,5,1,"","","Mickaël Fouet","","LAVERIE","Nadège R",""],["SG-649","2026-07-09",28,0,4,"Entretien des espaces verts : tonte et retrait des mauvaises herbes parking, patio intérieur de la résidence, aux abords de la résidence",4,5,3,"","","","","Extérieur","Julie G",""],["SG-650","2026-07-09",28,0,5,"Coursives de la résidence, escalier : Nettoyage karcher, enlèvement des toiles d'araignées",4,5,3,"","","","","Coursives","Julie G",""],["SG-651","2026-08-04",29,0,4,"les bandes de placo du plafond de la salle de bain sont décollées sur plusieurs cm",2,5,1,"","","Mickaël Fouet","","6","Caroline N",""],["SG-652","2026-07-31",24,0,4,"abattant WC à changer",2,5,0,"2026-09-25","","","Pas de réponse de la locataire, Amélie a relancer plusieurs fois","8","Vanessa M","OUI"],["SG-653","2026-08-10",28,0,5,"ménage total du logement",2,5,2,"","","","","42","Nadège R",""],["SG-654","2026-08-10",28,0,4,"Changer porte chambre",2,5,0,"","","","","42","Nadège R",""],["SG-655","2026-07-29",22,0,4,"porte entrée à régler",2,5,3,"","","Saisonnier","","","Vanessa M",""],["SG-656","2026-08-10",28,0,4,"repeindre tous les murs, plafonds et plinthes , intérieur placard chambre",2,5,1,"","","","","42","Nadège R",""],["SG-657","2026-07-28",17,0,4,"support pour accrocher la pomme de douche au mur tombé",2,8,0,"","","Ronald","","16","Vanessa M","OUI"],["SG-658","2026-07-28",41,0,3,"vérification des espaces verts et entretien si besoin",2,5,3,"","","Saisonnier","","","Vanessa M",""],["SG-659","2026-09-07",30,0,4,"remplacer le néon kitchenette qui a grillé",2,5,0,"2026-09-29","","","","13","Vanessa D","OUI"],["SG-660","2026-07-07",25,0,4,"Retrait des archives (salle commune et chalet)",4,5,3,"","","Ronald","","Salle commune","Julie G",""],["SG-661","2026-07-07",25,0,5,"Nettoyage des vitres intérieur et extérieur RDC de la résidence Salle commune, patio, entrée, bureau",4,5,0,"","","","","Patio, salle commune, bureau, entrée","Julie G",""],["SG-662","2026-07-07",25,0,5,"Nettoyage des abords de la résidences (extérieur) - porte entrée, chaufferie. Nettoyage de la porte, retrait des toiles d'araignées",4,5,3,"","","Ronald","","Entrée extérieur","Julie G",""],["SG-663","2026-07-24",30,0,4,"Faire relevés des compteurs avant le 31 juillet",2,8,0,"","","","fait par Benoit Guitton = date ?","","Vanessa D",""],["SG-664","2026-06-30",25,0,4,"plafond SDB à repeindre",2,5,1,"","","Mickaël Fouet","HC-Confirmation logement libre ou pas svp - Demande de vis en cour chez MF JG : Logement libre pour le moment, mais peut-être loué bientôt; nous préviendrons le résident qu'il y aura peut-ê des travaux pendant son séjour VD : Résident entre vendredi 17/07 dans le logt. Est prévenu des tvx et ok même si pas présent","35","Vanessa D","OUI"],["SG-665","2026-08-10",28,0,4,"changer ou repeindre étagères entrée",2,5,0,"","","Mickaël Fouet","","42","Nadège R",""],["SG-666","2026-07-06",24,0,4,"Devis pour changement de volet",4,5,0,"","","BA Menuiserie","","312","Vanessa M",""],["SG-667","2026-08-10",28,0,4,"Changer porte salle de bain",2,5,0,"","","","","42","Nadège R",""],["SG-668","2026-07-21",26,0,4,"remplacement fenêtre séjour (devis normalement en cours)",2,5,0,"","","BA Menuiserie","","31","Morgane C",""],["SG-669","2026-07-17",28,0,5,"plafond salle de bain noirci en totalité",3,5,0,"","","FSB","","32","Nadège R",""],["SG-670","2026-07-17",28,0,4,"peintures à faire dans tout le logement",3,5,0,"","","FSB","","32","Nadège R",""],["SG-671","2026-07-17",28,0,4,"enlever étagères posées par résident",3,5,0,"","","FSB","","32","Nadège R",""],["SG-672","2026-07-17",28,0,4,"enlever adhésif cuisine + chambre",3,5,0,"","","FSB","","32","Nadège R",""],["SG-673","2026-07-17",28,0,5,"nettoyage +++ logement entier",3,5,0,"","","FSB","","32","Nadège R",""],["SG-674","2026-07-17",27,0,4,"4 chaises supplémentaires à mettre dans le local rangement avant le 18/09/26",2,5,0,"","","","","Local rangement","Julie G",""],["SG-675","2026-07-24",25,0,5,"Une fois les travaux réalisés, prévoir le nettoyage de l'appartement Toilette entartré, sol toilette présence de tâches, sol salle de bain présence de tâches (attention élément collés au sol qui se décolle), intérieur du réfrigérateur, nettoyage derrière le frigo, placard au dessus et en dessous de l'évier, plaque de cuisson (tâche ++), joint faïence cuisine à nettoyer, poussière mobilier, sol séjour, VMC salle de bain et cuisine, toiles araignées intérieur logement, toiles araignées aux abord de la fenêtre, portes intérieur du logement (salle de bain, WC, porte entrée)",4,5,1,"","","Mickaël Fouet","","26","Julie G",""],["SG-676","2026-07-17",28,0,4,"changement barillet?",3,8,3,"2026-09-21","","","","24","Nadège R",""],["SG-677","2026-07-17",28,0,5,"nettoyage +++ du logement entier",3,5,1,"","","","","24","Nadège R",""],["SG-678","2026-07-17",28,0,4,"peintures à faire dans tout le logement",3,5,1,"","","","","24","Nadège R",""],["SG-679","2026-07-09",4,1,4,"fermer au niveau des urinoirs toilettes EDP (Porte)",1,5,0,"","","","","","Romuald L",""],["SG-680","2026-07-08",26,0,4,"devis peinture (entiereté du logement)",2,5,0,"","","Mickaël Fouet","","20","Morgane C",""],["SG-681","2026-06-30",29,0,6,"la porte d'entrée se vérouille et se déverouille seule, j'entends des déclenchements de mon bureau alors qu'il n'y a personne à la porte, quelque fois ça s'enclenche plusieurs fois de suite et par moments plus rien",3,5,3,"","","","RAS, sans doute un interphone ( a surveiller) Julie G : La porte se déverouille puis se verrouille de nouveau toute seule, par ex le 17/09/26 au moins 20 fois en 30 minutes. On peut ouvrir la porte sans badge lorsqu'elle se déverouille de cette manière","porte entrée","Nadège R",""],["SG-682","2026-07-07",29,0,4,"peinture qui s'écaille au plafond de la salle de bain et au plafond du salon,tâches plafond cuisine",4,5,1,"","","Mickaël Fouet","","lgt 21","Nadège R",""],["SG-683","2026-06-11",30,0,4,"le volet est coincé et ne veut plus se fermer",2,5,0,"2026-08-18","","Arnaud Élec","","17","C. VEILLET","OUI"],["SG-684","2026-07-24",25,0,4,"Nettoyage plafond",4,5,1,"","","Mickaël Fouet","","26","Julie G",""],["SG-685","2026-07-24",25,0,4,"Nettoyage des murs et ou peinture?",4,5,1,"","","Mickaël Fouet","","26","Julie G",""],["SG-686","2026-07-24",25,0,4,"Changement sol séjour",4,5,1,"","","Mickaël Fouet","","26","Julie G",""],["SG-687","2026-06-30",24,0,4,"Volet de la chambre qui ne remonte plus",2,5,0,"","","BA Menuiserie","HC- associaiton vista - Voir avec Valentin echange de mail","601","Vanessa M",""],["SG-688","2026-07-06",29,0,3,"Retirer les mauvaises herbes au sein des coursives et sur le parking (près des grillages, sur le goudron ...)",4,5,3,"","","Saisonnier","","","Nadège R",""],["SG-689","2026-07-06",29,0,3,"Nettoyage du local vélo (feuilles)",4,5,3,"","","Saisonnier","","","Nadège R",""],["SG-690","2026-07-06",29,0,3,"Démoussage / nettoyage karcher des coursives extérieur et escalier de la résidence",4,5,3,"","","Saisonnier","","","Nadège R",""],["SG-691","2026-07-06",29,0,3,"Démoussage et karcher devant la résidence et sous les boites aux lettres",4,5,3,"","","Saisonnier","","","Nadège R",""],["SG-692","2026-07-30",23,0,4,"changer barillet de la BAL du logement 185 car plus les clefs",3,5,0,"","","","","185","Morgane C","OUI"],["SG-693","2026-04-07",24,0,4,"infiltration baie vitrée",1,5,0,"","","","","311","",""],["SG-694","2025-08-01",25,0,4,"plinthes des wc",1,5,0,"","","Mickaël Fouet","","23","",""],["SG-695","2026-07-03",30,0,3,"retirer le vélo désossé sur le parking à vélos",2,8,3,"","","Saisonnier","","parking vélos","Vanessa D",""],["SG-696","2025-08-01",25,0,4,"peinture plafond SDB taches d'humidité",1,5,0,"","","Mickaël Fouet","Pb VMC - Devis pour reprise totale du réseau VMC","23","",""],["SG-697","2025-07-09",25,0,4,"Moisissure plafond SDB",1,5,0,"","","Mickaël Fouet","Pb VMC - Devis pour reprise totale du réseau VMC","23","",""],["SG-698","2026-07-24",25,0,5,"Ménage complet du logement après les interventions maintenance Toilettes très sale (tâché), sol salle de bain tâché, lavabo salle de bain à nettoyer, sol séjour (il y a des choses qui se décollent en frottant fort), rail placard , vitres et fenêtre intérieur et extérieur, placard cuisine, evier et plaque de cuisson, pourssière mobilier, intérieur frigo, VMC salle de bain et cuisine, portes intérieures du logement (WC, salle de bain, porte entrée)",4,5,1,"","","Mickaël Fouet","","17","Julie G",""],["SG-699","2026-07-24",25,0,4,"Changer ou repreindre le placard au dessus de l'évier - usure ++",2,5,3,"","","Ronald","","17","Julie G",""],["SG-700","2026-08-13",28,0,4,"Le bloc de la VMC est cassé",2,7,0,"","","","en attente de livraison","21","Caroline N","oui"],["SG-701","2026-06-30",17,0,4,"Livraison 15 miroirs 600x420mm",2,8,0,"","","","HC - MIROIRS POUR LES SALLES DE BAIN","salle commune","Vanessa D",""],["SG-702","2026-07-17",28,0,4,"tablette salle de bain descellée",3,8,0,"2026-09-21","","","","24","Nadège R",""],["SG-703","2026-06-30",4,1,4,"Plaque metal HS terrain de sport (foot)",1,5,0,"","","","","","Romuald L",""],["SG-704","2026-06-30",4,1,4,"deux plaques plastiques sur le bac a graisse derriere le self HS",1,5,0,"","","","","","Romuald L",""],["SG-705","2026-06-29",34,3,4,"Pose de 2 rideaux occultants comme le bureau COPACABANA suite à la canicule",4,5,0,"","","","","bureau siège controle de gestion","C.Bourasseau",""],["SG-706","2026-06-26",29,0,4,"installer une table à l'extérieur sur espace vert",2,5,1,"","","","faire demande mail à Wendy gandon ass.sg@etablieres.fr/ fait le 25/08","","Nadège R",""],["SG-707","2026-06-24",6,3,4,"Dalles plafond tâchées",2,5,0,"","","","","Salle de restaurant","Julie G.",""],["SG-708","2026-06-24",28,0,4,"VMC qui ne fonctionne pas",2,5,0,"2026-08-12","","Écol'eau","","25","Nadège R","OUI"],["SG-709","2026-06-24",6,3,4,"Fissure murs",2,5,0,"","","","","Salle de restaurant","Julie G.",""],["SG-710","2026-07-17",28,0,4,"peintures à faire dans tout le logement",3,5,3,"","","FSB","","10","Nadège R",""],["SG-711","2026-07-06",28,0,4,"rail de la porte coulissante du placard qui tombe",2,5,0,"2026-08-12","","Écol'eau","","31","Nadège R","OUI"],["SG-712","2026-07-17",28,0,4,"bas de porte salle de bain réparée avec une pièce mais possible de changer la porte?",2,5,0,"","","","","32","Nadège R",""],["SG-713","2026-07-29",8,0,4,"trou dans le mur entre entre la salle de bain et la cuisine",3,5,0,"","","","","12","Vanessa M",""],["SG-714","2026-07-15",25,0,5,"Nettoyage pour le sol et la poussière sur le mobilier après travaux (attention tâches bien collés au sol, qui peuvent partir en frottant fort) + joint faience très sale",2,5,1,"","","Mickaël Fouet","","14","Vanessa D",""],["SG-715","2026-07-17",28,0,5,"nettoyage +++ logement entier",3,5,1,"","","","","10","Nadège R",""],["SG-716","2026-04-07",24,0,4,"sol à changer",1,5,0,"","","","Expertise en cours pour le sol ( vendée habitat)","514","",""],["SG-717","2025-08-21",24,0,4,"Barillet HS. Je l'ai changé mais ce n'est pas un de ceux de la résidence",1,5,0,"","","","nous prévenir pour redonner clé au résident","302","",""],["SG-718","2025-02-10",24,0,4,"étagère à fixer + installer rideau",1,7,0,"2026-09-25","","","","506","",""],["SG-719","2023-09-01",24,0,4,"Infilitration d'eau plafond côté fenêtre",1,5,0,"","","","VB a envoyé devis à VH pour changt toiture 52m²","9","",""],["SG-720","2026-07-17",28,0,4,"changement barillet? pas de clé mais ouverture avec pass PC",3,5,1,"","","","","10","Nadège R",""],["SG-721","2026-07-06",21,3,4,"Une (petite) partie du parquet en physique est à nouveau à nu. Prévoir de le revitrifier ?",4,5,0,"","","","","Laboratoires","Nicole",""],["SG-722","2026-07-06",21,3,4,"Le 1er néon du couloir des labos reste trop longtemps allumé et se rallume tout seul (sans mouvement)",2,8,0,"2026-09-21","","","","Laboratoires","Nicole",""],["SG-723","2026-02-12",6,3,4,"robinet de la plonge pas d'eau chaude",1,5,0,"","","","regarder l' alimentation en eau chaude","","",""],["SG-724","2025-06-20",34,3,4,"Est il possible de poser un film UV sur les petites fenêtres derrière mon siège de bureau ?",1,5,0,"","","","","","RAMBAULT Christiane",""],["SG-725","2024-10-10",34,3,4,"Infiltration plafond bureau Agro Direction (Valentin informé)",1,5,0,"","","","","","Marie-Amélie MATHIEUX",""],["SG-726","2026-06-02",5,3,4,"reboucher le trou dans le mur suite au travaux effectués au niveau de l'interrupteur (l'équipe a déjà constaté le problème)",2,8,0,"2026-09-22","","","","1er étage, bureau cédric","Elise / Cédric",""],["SG-727","2026-04-15",5,3,4,"Problème dans les toilettes du RDC (femmes). Un lavabo fuit car difficulté à refermer le robinet, problème de joint ?",2,5,0,"","","","","RDC","Elise",""],["SG-728","2026-03-06",5,3,4,"Mettre un nouvel éclairage, mettre pavés led",2,5,0,"","","","","RDC, bureau formateur","Elise",""],["SG-729","2025-11-25",5,3,4,"installer supports plafonniers pour les vidéoprojecteurs",2,5,0,"","","","HC-SERVICE MAINTENANCE","salle de gemmologie et HDA au 2ème étage + salle cours SAMA / FPA / informatique au 1er + atelier CS RDC","Aurélie Pappalardo",""],["SG-730","2025-09-05",38,3,4,"Sur certaines tables de cours : plaquer les champs tombés ou décollés ainsi que remettre les patins manquants sur les pieds",4,5,3,"","","","","","Aurélia",""],["SG-731","2025-09-25",37,3,4,"Mur humide et apparition moisissures dans le bureau coordination",4,5,0,"","","","","","RITLENG",""],["SG-732","2026-07-28",7,0,4,"tableaux à accrocher",2,5,3,"2026-08-10","","Saisonnier","","","Vanessa M",""],["SG-733","2025-07-29",37,3,4,"Changer néon salles de cours Salle 1 : 12 néons salle Accueil : 8 néons Labo : 2 néons Salon de toilettage : 2 néons Salle 4 : 4 néons Salle 3 : 6 néons",2,5,3,"","","","en attente d'achat C2E Important : à faire pour la renrtée du 07/09/26","","BRETEAU",""],["SG-734","2026-06-16",21,3,4,"Ravalement de facade coté SUP AGRI",2,5,0,"","","","","Entrée SUP AGRI","Sandy GREGOIRE",""],["SG-735","2026-06-16",21,3,4,"Refaire les lignes du parking BTS",2,5,0,"","","","","parking BTS","Sandy GREGOIRE",""],["SG-736","2026-05-21",27,0,4,"le sol est gondolé devant la fenêtre du séjour (humidité)",2,5,0,"","","","","C006","",""],["SG-737",null,27,0,4,"crédence de la cuisine qui se décolle",4,5,1,"","","Vendée Habitat","","B001","","OUI"],["SG-738","2026-08-10",28,0,4,"changer VMC cuisine",2,7,0,"","","","en attente de livraison","42","Nadège R",""],["SG-739","2026-01-09",27,0,4,"l'attache de la barre de douche est cassée",2,5,0,"2026-09-30","","","","C205","",""],["SG-740","2026-01-09",27,0,4,"2 grosses fissure mur après cuisine + pied du lit",1,5,1,"","","Vendée Habitat","","A004","","OUI"],["SG-741","2026-01-06",27,0,4,"Grosse fissure mur de droite dans la cuisine",1,5,1,"","","Vendée Habitat","","B004","","OUI"],["SG-742","2026-06-01",28,0,4,"pas de planche sous le meuble de l'évier",1,5,0,"2026-08-12","","Écol'eau","","47","","OUI"],["SG-743","2026-01-21",14,0,4,"Moisissuresur porte de SDB",1,5,0,"","","","","","",""],["SG-744","2026-01-21",14,0,4,"Moisissure",1,5,0,"","","","","","",""],["SG-745","2024-03-15",14,0,4,"Réapparition de la moississure",1,5,0,"","","","","","",""],["SG-746","2026-02-03",12,0,4,"Présence moisissure",1,5,0,"","","","","","Julie MENGUAL",""],["SG-747","2025-06-02",12,0,4,"moisissure chambre à droite au bout du couloir",1,5,0,"","","","DEMANDE DE DEVIS MICKAEL FOUET","","Vanessa",""],["SG-748","2025-06-02",12,0,4,"moisissure SDB",1,5,0,"","","","DEMANDE DE DEVIS MICKAEL FOUET","","Vanessa",""],["SG-749","2026-08-10",31,0,4,"Interphone",2,5,0,"","","","","202","guitton B",""],["SG-750","2026-04-13",30,0,4,"Retirer la machine à laver qui ne fonctionne plus (attention il reste de l'eau dedans)",1,8,3,"","","Saisonnier","","","",""],["SG-751","2023-12-01",30,0,4,"Refaire 1 clé logements 10 et 13",1,5,3,"","","","merci de me fournir les numeros de clés vb 22/07","10 +13","",""],["SG-752","2026-04-24",7,0,4,"2 tableaux blancs à installer dans le bureau éducateur 1 tableau en liège installer dans le bureau éducateur 1 tableau en liège à installer dans le salon des jeunes 1 tableau blanc à installer dans le salon des jeunes",1,5,0,"","","","","","",""],["SG-753","2026-09-07",31,0,4,"Plusieurs résidents - Aile B se plaignent que l'eau chaude met du temps à venir,voir aps du tout à certains moments",3,5,0,"","","","","Aile B - Chaufferie","Isaõra",""],["SG-754","2026-04-13",31,0,4,"la porte vitrée qui joint les deux bureaux ne peut plus s'ouvrir",1,5,0,"","","SM","","bureaux formateurs/encadrant pédagodique EDP","",""],["SG-755","2024-01-02",31,0,4,"Derrière l'accueil - constat d'une flaque d'eau entre le couloir et la baie informatique. Fuite provenant des dalles qui sont tâchées",1,5,0,"","","","","couloir bureaux B-C-D-E","",""],["SG-578","2026-08-18",31,0,1,"Apparittion de fissures dans l'un des murs d'entrée (on y passe une clé). Photo adressée par mail.",4,5,0,"","","","","Hall d'entrée","Fabien",""],["SG-757","2026-09-02",28,0,4,"chaise à changer + table si possible",2,5,3,"","","","Faire demande à Mme Gandon, demande par mai lle 03/09/26","9","Nadège R",""],["SG-758","2026-09-02",28,0,4,"lessivage murs cuisine",2,5,4,"","","","","9","Nadège R",""],["SG-759","2026-09-02",28,0,4,"trou mur entrée à reboucher",2,5,0,"","","Mickaël Fouet","","9","Nadège R",""],["SG-760","2026-07-21",28,0,4,"refaire sol partie jour",2,5,0,"","","Mickaël Fouet","","5","Nadège R",""],["SG-761","2026-07-21",28,0,4,"refaire peintures logement entier",2,5,0,"","","Mickaël Fouet","","5","Nadège R",""],["SG-762","2026-06-16",21,3,4,"Enlever les 2 grandes enseignes \"ARMONIA\" sur les 2 façades extérieures",2,5,0,"","","","","Armonia","Sandy GREGOIRE",""],["SG-763",null,21,3,4,"CH 301 n'est plus une chambre de surveillants a partir de lundi ca va devenir une chambre pour les eleves BTS donc il manque 2 portes de placard",4,5,0,"","","","","Internat","Michel",""],["SG-764","2026-08-25",29,0,4,"fuite siphon évier de la cuisine",2,5,0,"","","","17/09: la fuite est moins importante mais toujours présente","25","Caroline N","OUI"],["SG-765","2025-09-01",21,3,4,"Ch 313: Il manque 2 portes de placard , les deux derniers boxs au fond a gauche dont un ,il faudra adapter la porte",4,5,0,"","","","","Internat","Michel",""],["SG-766","2024-11-08",25,0,4,"PB MOISSISSURES SDB",3,5,0,"","","Mickaël Fouet","Pb VMC - Devis pour reprise totale du réseau VMC","9","",""],["SG-767","2026-07-15",25,0,5,"Devis à faire pour nettoyage = sol, poussière mobilier",2,5,1,"","","Mickaël Fouet","","2","Vanessa D",""],["SG-768","2026-08-20",29,0,4,"plaque fond étagère meuble au-dessus évier à refixer",2,5,0,"","","","17/09: plaque non refixée","26","Nadège R",""],["SG-749","2026-09-04",5,3,4,"Avant le 25/09/2026 : Enlever le comptoir le long des fenêtres et le stocker à l'école (voir avec Florian) Enlever 2 etagères suspendues (vertes) Enlever le convecteur électrique sous la fenêtre Mettre goulotte pour fils qui descendent du plafond Changement de l'emplacement de la boite à clé Changement de sens de l'ouverture de la porte qui va vers le bureau d'Aurélie Changement de la serrure de la porte qui va vers le couloir Echange de 2 bureaux du 1er étage (Cédric) avec le bureau de l'accueil",4,8,0,"2026-09-22","","","","Bureau accueil","Nathalie B",""],["SG-716","2026-09-02",21,3,4,"Absence d'un rideau dans la salle de classe de TCGEA1 + Autres rideaux transparents (pb de luminosité avec le vidéo)",2,8,0,"","","","","Bel air 0.3","N Lavigne",""],["SG-715","2026-09-02",21,3,4,"Rideau décroché dans salle de classe de 2CGEA2",2,8,0,"","","","","Sec 1,5","H André",""],["SG-772","2024-02-23",31,0,4,"Local électrique 202 (en face le logement 228) constat d'une fuite d'eau dans le local électrique lorsqu'il pleut - voir avec la SMAC Valentin ?",1,5,0,"","","","","Local électrique 202","",""],["SG-533","2026-08-06",23,0,4,"Porte entre cuisine et séjour laisse un jour",2,5,0,"","","","","185","Amélie A","OUI"],["SG-519","2026-08-03",24,0,4,"DAF mal fixé",2,5,0,"2026-09-25","","","Pas de réponse de la locataire, Amélie a relancer plusieurs fois","8","Amélie A","OUI"],["SG-518","2026-08-03",24,0,4,"Evier boucher cuisine",2,5,0,"2026-09-25","","","Pas de réponse de la locataire, Amélie a relancer plusieurs fois","8","Amélie A","OUI"],["SG-488","2026-07-27",24,0,4,"Loquet porte d'entrée ne fonctionne pas",2,8,0,"2026-09-25","","","","401","Amélie",""],["SG-487","2026-07-27",24,0,4,"Porte du placard sortie des rails",2,8,0,"2026-09-25","","","","401","Amélie A",""],["SG-449","2026-07-21",24,0,4,"loquet interieur porte se retire",2,5,0,"","","SM","","306","Amélie A",""],["SG-264","2026-06-26",9,0,4,"volet bloqué dans la salle du bas",2,7,0,"","","","mécanisme cassé à changer intervenant ext","","Vanessa M.",""],["SG-259","2026-06-26",37,3,4,"Fixer les accroches des manivelles des rideaux des salles de cours",2,5,0,"","","","","","BRETEAU",""],["SG-257","2026-06-25",5,3,4,"Changer le battant des toilettes femmes de gauche du rez de chaussée",2,8,0,"","","","","Rez-de-chaussée","Aurélie",""],["SG-782","2026-09-09",29,0,5,"détartrage wc",2,5,4,"","","","","30","Nadège R",""],["SG-783",null,39,2,0,"salle de devoir 2 pb interupteur",1,5,0,"","","","","","michel",""],["SG-784","2026-09-08",36,3,4,"Accrocher banderole PO",3,5,0,"","","","","Façade de l'amphi","Claire C",""],["SG-785","2026-09-08",36,3,5,"Vitrerie au dessus du SAS d'entrée",2,5,0,"","","","","SAS entrée","Claire C",""],["SG-786","2026-09-08",29,0,5,"syphon cuisine à nettoyer",2,5,4,"","","","","30","Nadège R",""],["SG-787","2026-09-08",37,3,2,"Palette à évacuer",2,5,0,"","","","","Réserve","Julie BRETEAU",""],["SG-788","2026-09-08",37,3,6,"Fixer l'extincteur (voir où sur le nouveau plan d'évacuation) Attention : intervention à prévoir un mardi ou un jeudi",4,5,0,"","","","","salon de toilettage","Julie BRETEAU",""],["SG-789","2026-09-08",37,3,1,"Acheter / récuperer 5 cales portes",3,5,0,"","","","","","Julie BRETEAU",""],["SG-790","2026-09-08",38,3,4,"Réparer la porte d'entrée du fond (suite vandalisme)",0,5,0,"","","","","Porte du fond","Clémence",""],["SG-791",null,22,2,0,"box 307 2ieme box a droite: Paroidu coté droit du box mal fixé",2,5,0,"","","","","Les Landes","",""],["SG-792","2026-09-07",21,3,4,"La sonnerie dans le couloir des labos ne fonctionne plus",2,5,0,"","","","","Laboratoire","Nicole",""],["SG-793","2026-09-07",24,0,4,"barre de la porte d'entrée qui bouge",2,5,0,"","","","","porte entrée intérieure","Vanessa M",""],["SG-794","2026-09-07",26,0,4,"bouton de sortie porte d'entrée reste enclenché (bruit sonore important et la porte ne se ferme plus)",3,5,3,"","","","","porte résidence","Morgane C",""],["SG-795","2026-09-17",30,0,4,"Néon SDB ne fonctionne plus",2,5,0,"2026-09-29","","","24/09/26 : logt vide","24","Vanessa D",""],["SG-796","2023-11-21",31,0,4,"? des pbms de chauffage récurrents ces dernières années un devis n'avait pas été validé par rapport à une pièce du système de chauffage",1,5,0,"","","","","RAPPEL","",""],["SG-797","2026-09-07",27,0,4,"Volet roulant bloqué en mode fermé - j'ai changé la pile il y a 2 mois",3,5,0,"","","Vendée Habitat","Ent . JP GAUTIER","A008","JULIE D","OUI"],["SG-798","2026-09-07",24,0,4,"robinet SDB qui bouge",2,8,0,"2026-09-25","","","","407","Vanessa M",""],["SG-799","2026-09-07",24,0,4,"Baie vitrée qui ne ferme pas des 2 côtes",2,8,0,"2026-09-25","","","","407","Vanessa M",""],["SG-800","2026-09-07",24,0,4,"DAF défectueux",2,8,0,"2026-09-25","","","","407","Vanessa M",""],["SG-801","2026-09-04",25,0,4,"VMC cuisine à vérifier",2,5,0,"","","","VMC toiture ne fonctionne pas","11","Vanessa D",""],["SG-802","2026-09-04",25,0,4,"Peinture plafond SDB à revoir : points de moisissure au dessus de la douche",2,5,1,"","","Mickaël Fouet","","11","Vanessa D",""],["SG-803","2026-09-04",25,0,4,"Bouche VMC SDB à vérifier",2,5,0,"2026-09-28","","","VMC toiture ne fonctionne pas","11","Vanessa D",""],["SG-804","2026-09-04",25,0,4,"Interphone HS",2,5,0,"","","","","11","Vanessa D",""],["SG-805","2026-09-04",25,0,5,"nettoyer le sol de la pièce de vie, qui est collant et laisse des traces",2,5,0,"","","","","22","Vanessa D",""],["SG-806","2026-09-04",25,0,4,"miroir rouillé, à changer",2,5,0,"2026-09-28","","","","22","Vanessa D",""],["SG-807","2026-09-04",35,3,4,"Néon clignotant",2,8,0,"2026-09-23","","","","sup 0,5","Benjamin CALLEAU","OUI"],["SG-808",null,22,2,0,"La sonnerie ne semble pas fonctionner au niveau de la margerie une partie du puy",1,5,0,"","","","","La margerie,le puy","",""],["SG-809","2026-09-03",24,0,4,"Lumière qui clignote face au log 406",2,8,0,"2026-09-25","","","","4ème étage","Vanessa M",""],["SG-810","2026-09-03",34,3,4,"Une souris est présente au sein du siège. Elle a été apperçu dans le bureau de la Compta et le bureau de la Comm",2,5,0,"","","","","Bureau compta / Comm","Marine S",""],["SG-811","2026-09-17",30,0,4,"Joint crédence cuisine se décolle (déjà signalé à son entrée dans le logt)",2,5,0,"","","","","30","Vanessa D","OUI"],["SG-812","2026-09-09",21,3,4,"Réparer la pédale du vélo-bureau de la salle 0,7 classe de 4ème",2,8,0,"2026-09-22","","","","Bâtiment secondaire","Chevillon B",""],["SG-813","2026-07-07",30,0,4,"Atelier : Rangement, tri, classement, retrait des éléments qui ne servent pas",4,5,3,"2026-09-29","","Saisonnier","","Atelier","Julie G",""],["SG-814","2026-09-10",37,3,4,"WC savon de gauche ne s'écoule pas",2,5,0,"","","","","WC mixte","Carole BECOT",""],["SG-815","2026-09-10",37,3,4,"Siphon fuit petit lavabo",3,5,0,"","","","","WC handicapé","Carole BECOT",""],["SG-816","2026-09-10",37,3,4,"Sèche mains à remplacer car inefficace",2,5,0,"","","","","WC mixte","Carole BECOT",""],["SG-817","2026-09-10",29,0,4,"plafond à réparer comme dans les autres logements",2,5,5,"","","","","19","Nadège R",""],["SG-818","2026-09-10",29,0,3,"nettoyage toiles araignées dans les coursives et devant portes entrées des logements",2,5,0,"","","","","coursives","Nadège R",""],["SG-819","2026-09-10",28,0,3,"enlever le gros receptacle qui sert de cendrier près de la porte du hall qui va à l'extérieur",2,5,0,"","","","","","Nadège R",""],["SG-820","2026-09-10",28,0,3,"installer cendriers à chaque niveau",2,5,0,"","","","","","Nadège R",""],["SG-821","2026-09-10",24,0,4,"Grande plaque de cuisson qui fait sauter le compter",2,5,0,"2026-10-01","","","","502","Vanessa M","OUI"],["SG-822","2026-09-10",29,0,4,"porte du placard eau qui n'a plus de peinture",2,5,0,"","","","","24","Nadège R","OUI"],["SG-823","2026-09-11",26,0,4,"tiroir sous le lit ne ferme pas complétement",2,5,0,"","","","","67","Morgane C","OUI"],["SG-824","2026-09-14",7,0,4,"Porte placard cuisine gonds défectueux",2,8,0,"","","","","cuisine AGA","Vanessa M",""],["SG-825","2026-09-14",7,0,4,"Local API eaux sur les dalles au sol",2,7,0,"","","","","Local API","Vanessa M",""],["SG-826","2026-09-14",27,0,5,"nettoyage des poubelles + sol",4,5,2,"","","","","Local poubelle","JULIE D",""],["SG-827","2026-09-14",24,0,4,"commander barillet log 302 (V43)",3,5,0,"","","","","302","Vanessa M",""],["SG-828","2026-09-14",24,0,4,"installer le nouveau barillet du 302 au 312 et cvelui du 302 au 312",3,5,0,"","","","","302/312","Vanessa M",""],["SG-829","2023-10-06",31,0,4,"Changement du barillet (avec molette côté intérieur du logement) et redonner barillet échangé à Fabien",1,5,0,"","","","","Vestiaire Homme","",""],["SG-830","2026-09-15",13,0,4,"porte bureau éducateur difficile à ouvrir + serrure qui dysfonctionne",3,8,0,"","","","","Bureau éduc","Vanessa M.",""],["SG-831","2026-09-15",24,0,4,"grande plaque de cuisson qui ne fonctionne pas",2,5,0,"2026-10-01","","","","315","Vanessa M.",""],["SG-832","2026-09-15",12,0,4,"porte de cuisine qui tient",2,0,0,"","","","","cuisine Mout","Vanessa M.",""],["SG-833","2026-09-15",27,0,4,"Plaque de cuisson cassée",3,5,2,"","","Richards","","C107","Julie D","OUI"],["SG-834","2026-09-15",27,0,4,"Plaque de cuisson cassée",3,5,2,"","","Richards","","A204","Julie D","OUI"],["SG-835","2026-09-15",27,0,4,"Cuvette des toilettes cassée",3,5,0,"2026-09-30","","","","C201","Julie D","OUI"],["SG-836","2026-09-15",27,0,4,"Porte d'entrée de la résidence ne ferme pas depuis le 18/08/2026",3,8,2,"","2026-09-21","Vendée Habitat","Ent. GUYONNET","ENTRÉE","Julie D",""],["SG-837","2026-09-15",27,0,4,"Barrière cassée parking depuis le 02/07/2026",3,5,2,"","","","","Parking","Julie D",""],["SG-838","2026-09-15",29,0,4,"interphone qui ne fonctionne pas",3,5,0,"","","","","entrée","Nadège R",""],["SG-839","2026-09-15",25,0,4,"entrée : moisissure plafond",2,5,0,"","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","1","Vanessa D","OUI"],["SG-840","2026-09-15",25,0,4,"SDB : miroir rouillé, à remplacer",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","1","Vanessa D","OUI"],["SG-841","2026-09-15",25,0,4,"SDB : émail de la baignoire qui s'enlève",2,5,0,"","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","1","Vanessa D","OUI"],["SG-842","2026-09-15",25,0,4,"SDB : VMC à revoir",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","1","Vanessa D","OUI"],["SG-843","2026-09-15",25,0,4,"PIECE DE VIE : Radiateur ne chauffe pas",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","5","Vanessa D","OUI"],["SG-844","2026-09-15",25,0,4,"SDB : miroir rouillé, à remplacer",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","5","Vanessa D","OUI"],["SG-845","2026-09-15",25,0,4,"SDB : VMC à revoir",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","5","Vanessa D","OUI"],["SG-846","2026-09-15",25,0,4,"SDB : miroir rouillé, à remplacer",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","9","Vanessa D","OUI"],["SG-847","2026-09-15",25,0,4,"SDB : VMC à revoir",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","9","Vanessa D","OUI"],["SG-848","2026-09-15",25,0,4,"SDB : moisissure au sol",2,5,0,"","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","10","Vanessa D","OUI"],["SG-849","2026-09-15",25,0,4,"ENTREE : porte d'entrée ne ferme plus, obligé de fermer à clé",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","10","Vanessa D","OUI"],["SG-850","2026-09-15",25,0,4,"SDB : VMC à revoir",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","10","Vanessa D","OUI"],["SG-851","2026-09-15",25,0,4,"SDB : radiateur rouillé",2,5,0,"","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","20","Vanessa D","OUI"],["SG-852","2026-09-15",25,0,4,"SDB : moisissure plafond",2,5,0,"","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","20","Vanessa D","OUI"],["SG-853","2026-09-15",25,0,4,"SDB : miroir rouillé, à remplacer",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","20","Vanessa D","OUI"],["SG-854","2026-09-15",25,0,4,"SDB : VMC à revoir",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","20","Vanessa D","OUI"],["SG-855","2026-09-15",25,0,4,"SDB : miroir rouillé, à remplacer",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","21","Vanessa D","OUI"],["SG-856","2026-09-15",25,0,4,"SDB : VMC à revoir",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","21","Vanessa D","OUI"],["SG-857","2026-09-15",25,0,4,"SDB : radiateur rouillé",2,5,0,"","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","27","Vanessa D","OUI"],["SG-858","2026-09-15",25,0,4,"SDB : VMC à revoir",2,5,0,"2026-09-28","","","VDC : merci de bien vouloir me prévenir de la date d'intervention à l'avance afin d'avertir VISTA","27","Vanessa D","OUI"],["SG-859",null,22,3,0,"rideau cassé sup 1,5",1,5,0,"","","","","","",""],["SG-860","2026-09-16",21,3,4,"Evacuation table cassée",2,8,0,"2026-09-18","","","","sas bureau Benjamin","Benjamin CALLEAU",""],["SG-861","2026-09-16",28,0,4,"Changer l'ampoule dans l'entrée",2,8,0,"2026-09-21","","","","44","Caroline N","OUI"],["SG-862","2026-09-16",21,3,4,"Câble HDMI coupé - salle MM2",2,8,0,"","2026-09-18","","","MM2","Benjamin CALLEAU",""],["SG-863","2026-09-17",20,0,4,"changement barillet - clé cassé dans la serrure",3,7,0,"","","","","chambre 2","Vanessa M",""],["SG-864","2026-09-17",20,0,4,"changement du four poignée cassée",2,7,0,"","","","poignée introuvable","cuisine","Vanessa M",""],["SG-865","2026-09-17",8,0,4,"fléxible de douche cassée",2,8,0,"","","","","159","Vanessa M",""],["SG-866","2026-09-17",38,3,4,"support des poublles de tric \"à rénover\"",2,5,0,"","","","","hall d'entrée","Claudine",""],["SG-867","2026-09-03",30,0,4,"Revoir le verrou du bureau du fond qui tourne dans le vide, beaucoup de mal à ouvrir",2,5,0,"2026-09-29","","","vdc 24/09/26 : c'est apparemment ma clé qui est usée (vu avec Ronald)","bureau du fond","Vanessa D",""],["SG-868","2026-09-17",21,3,4,"Salle Bel Air 0,2 (TCGEA2) : Tableau blanc trop petit avec le vidéo / Prévoir un petit tableau complémentaire ou changement de tableau pour un plus grand",2,8,0,"2026-09-21","","","réglage et recentrage du vidéoprojecteur","Salle Bel Air 0,2","Nahtalie LAVIGNE",""],["SG-869","2026-09-17",21,3,4,"Changement des rideaux salle Bel air (TCGEA1) car ils sont transparents (pb avec vidéo)",2,8,0,"2026-09-21","","","","Salle Bel Air 0,3","Nathalie LAVIGNE",""],["SG-870","2026-09-17",34,3,5,"Merci de nettoyer le fond des poubelles de la salle de pause lors du changement des sacs, car il y a des moucherons et asticots.",1,0,0,"","","","pas concerné( service menage)","","Marine SEGUIN",""],["SG-871","2026-09-17",29,0,5,"syphon cuisine à nettoyer",2,5,0,"","","","","16","Nadège R",""],["SG-872","2026-09-17",24,0,4,"Frigo à changer",3,8,0,"","","","","102","Vanessa M",""],["SG-873","2026-09-03",30,0,4,"Retirer les 2 vis enfoncées dans le sol du parking (j'ai pris des photos car pas évident à voir)",2,5,0,"2026-09-29","","","","Extérieur","Vanessa D",""],["SG-874","2026-09-03",30,0,4,"Sonnette accueil HS",2,5,0,"2026-09-29","","","","hall entrée","Vanessa D",""],["SG-875","2026-09-17",25,0,5,"Sol collant pièce de vie, à nettoyer",2,5,0,"","","","","22","Vanessa D",""],["SG-876","2026-09-17",29,0,4,"toilettes communes: fuite WC handicapé quand on tire la chasse d'eau",2,8,0,"2026-09-25","","","","","Nadège R",""],["SG-877","2026-09-17",38,3,4,"une fenetre de la salle 3 ne ferme plus",3,8,0,"2026-09-21","","","","","Claudine",""],["SG-878","2026-09-18",10,0,4,"porte placard cassée",2,8,0,"","","","","chambre 6","Vanessa M",""],["SG-879","2026-09-18",25,0,4,"Evacuation des WC lente",2,5,0,"2026-09-28","","","vdc : résident VISTA, ok pour inter pdt si absent","1","Vanessa D","OUI"],["SG-880","2026-09-18",24,0,4,"Robinet de la cuisine fuit un peu",2,5,0,"2026-09-25","","","","305","Amélie A","OUI"],["SG-881","2026-09-18",27,0,4,"Elle n'a plus d'eau chaude dans son logement",3,0,0,"","","","","C111","Julie D","OUI"],["SG-882",null,24,0,4,"Plaque de cuisson HS",3,8,0,"2026-09-25","","","","501","Amélie A","OUI"],["SG-883","2026-09-21",34,3,4,"Néon tisanerie qui ne fait que clignoter",2,8,0,"2026-09-21","","","","","Aurélie AUBERT",""],["SG-884","2026-09-21",8,0,4,"douche qui ne fonctionne plus",3,8,0,"","","","","159","Vanessa M",""],["SG-885","2026-09-21",26,0,4,"Mettre matelas (matelas actuel trop petit)",2,5,4,"","","","a commander avec les dimensions à Mme GANDON","18","Morgane C",""],["SG-886","2026-09-21",24,0,4,"Baie vitrée fissurée ++",2,5,0,"","","","","408","Amélie A","OUI"],["SG-887","2026-09-21",7,0,4,"problème de serrure, la clé ne tourne pas",1,8,0,"","","","","portail entre le jardin d'AGA et AGRO","Vanessa M",""],["SG-888","2026-09-21",24,0,4,"plaques de cuisson qui font sauter l'électricité malgré séchage",3,5,0,"2026-09-25","","","intevention jeudi 1 octobre","301","Vanessa M",""],["SG-889","2026-09-21",24,0,4,"plaques de cuisson qui font sauter l'électricité malgré séchage",3,5,0,"2026-09-25","","","intervention jeudi 1 octobre","401","Vanessa M",""],["SG-890","2026-09-21",27,0,3,"Grillage côté parking a été coupé",2,5,0,"","","","","parking","Julie D",""],["SG-891","2026-09-21",10,0,4,"débarraser les encombrants",2,8,0,"","","","","","Vanessa M",""],["SG-892","2026-09-22",17,0,4,"porte de placard au dessus et en dessous de l'évier à refixer - charnières cassées",2,5,0,"","","","","16","Vanessa M.",""],["SG-893","2026-09-22",31,0,4,"Le volet droit ne se remonte plus",2,8,0,"2026-09-22","","","","120","Isaõra",""],["SG-894","2026-09-22",26,0,4,"Le sèche serviette ne fonctionne pas",2,5,0,"","","","","38","Caroline N","OUI"],["SG-895","2026-09-22",8,0,4,"plaque de cuisson ne fonctionne pas - jeune qui arrive demain matin",3,8,0,"","","","","191","Vanessa",""],["SG-896","2026-09-23",26,0,4,"devis peinture (T1 bis)",2,5,0,"","","","","60","Morgane C",""],["SG-897","2026-09-23",26,0,4,"portail résidence bloqué position ouverte",3,7,1,"","","TKE","Technicien contacté le 25/09 intervention dans les meileurs délais , merci de me tenir informé","portail","Morgane C",""],["SG-898","2026-09-24",32,0,4,"peinture ou nettoyage plafond salle de bain",4,5,0,"","","","","8","Nadège R",""],["SG-899","2026-09-24",28,0,4,"peinture murs tout le logement",4,5,0,"","","","","8","Nadège R",""],["SG-900","2026-09-24",23,0,4,"pb chasse d'eau - elle ne se tire pas",3,8,0,"","","","","85","Morgane C","OUI"],["SG-901","2026-09-24",31,0,4,"forcage cylindre porte-fenetre",1,5,0,"","","","commander une nouvelle serrure","7","",""],["SG-902","2026-09-24",21,3,4,"LA porte vitrée du local seveur en face de mon bureau risque de bientôt se dégonder (gond du haut qui ne tient plus)",3,8,0,"","","","","","F COUMAILLEAU",""],["SG-903","2026-09-24",23,0,4,"pose d'occultant bureau acceuil",1,8,0,"","","","","acceuil","",""],["SG-904","2026-09-24",28,0,4,"Vérifier les plaque vitrocéramique. Le résident informe qu'elle ne fonctionne pas correctement",2,5,0,"","","","","46","Caroline N","OUI"],["SG-905","2026-09-21",28,0,4,"changer VMC cuisine",1,8,0,"2026-09-21","","","","5","Yann G",""],["SG-906","2026-09-21",28,0,4,"Changer le meuble sous évier",1,8,0,"2026-09-21","","","","29","Yann G",""],["SG-907","2026-09-25",7,0,4,"Porte TGBT cassée",1,7,0,"","","","charniéres plastique kc porte à remplacée","bureau AGA","Vanessa M",""],["SG-908","2026-09-25",27,0,4,"déballage de 2 tables salle commune",1,5,0,"","","","","","Julie D",""],["SG-909","2026-09-26",24,0,4,"Frigo HS",3,8,3,"2026-09-25","","Anthony / Tony","changement le 25/09 PM","303","Amélie A","OUI"],["SG-910","2026-09-25",26,0,4,"Bureau à refixer au mur",2,7,3,"","","Yann","","35","Morgane C",""],["SG-911","2026-09-25",26,0,4,"DAF à changer",2,7,3,"","","Yann","","35","Morgane C",""],["SG-912","2026-09-25",26,0,4,"Cadre porte salle d'eau à refixer",2,7,3,"","","Yann","","35","Morgane C",""],["SG-913","2026-09-25",26,0,4,"Poignée placard cuisine cassée - à remplacer",2,7,3,"","","Yann","","35","Morgane C",""],["SG-914","2026-09-25",26,0,4,"Refixer poignée frigo",2,7,3,"","","Yann","","35","Morgane C",""],["SG-915","2026-09-25",26,0,4,"Sèche-serviette HS",2,7,3,"","","Yann","","35","Morgane C",""],["SG-916","2026-09-25",26,0,4,"chasse d'eau qui ne se tire pas",2,7,3,"","","Yann","","53","Morgane C",""],["SG-917","2026-09-25",26,0,4,"évier qui se bouche malgré produits et débouchage",2,7,3,"","","Yann","","37","Morgane C","OUI"],["SG-918","2026-09-25",31,0,4,"Le locataire n'a pas d'eau chaude dans son logement même si les mitigeurs ont été repmplacés. Voir mail transféré sur la maintenance",3,7,0,"","","","VB Contact IQ pour plus de renseignements","6","Isaõra","OUI"],["SG-919","2026-09-25",21,3,4,"Cache-néon décroché en partie (au fond à droite) + Néon défectueux (tableau)",2,7,3,"","","Anthony / Tony","","Sec 2.2 (1CGEA2)","LAVIGNE Nathalie",""],["SG-920","2026-09-26",24,0,4,"BAL s'ouvre toute seule",2,7,3,"2026-10-01","","Kevin","","502","Amélie A","OUI"],["SG-921","2026-09-25",27,0,4,"chauffage ne sallume pas - HS",2,5,1,"","","Vendée Habitat","envoyé mail à Mr Masson le 25/06 - intervenant ECCS","A104","Julie D","OUI"],["SN-2026-09-14-unneoncligno","2026-09-14",21,3,4,"Un néon clignote dans le labo de physique",2,8,0,"2026-09-21","","","","Laboratoire","Nicole",""],["SN-2026-09-18-pbserrurecla","2026-09-18",22,3,4,"pb serrure classe secondaire tecf classe 2;7",1,5,0,"","","","","","mathieu",""],["SN-2026-09-21-chengervmccu","2026-09-21",28,0,4,"chenger VMC cuisine",1,8,0,"2026-09-21","","","","5","YG",""],["SN-2026-09-21-changerlemeu","2026-09-21",28,0,4,"changer le meuble sous evier",1,8,0,"2026-09-21","","","","29","",""]]};

// Décode DEMANDES_SEED (le fichier Excel tel qu'importé la première fois)
// vers le format des documents Firestore `demandes` — utilisé UNIQUEMENT
// par le bouton d'import initial, jamais affiché directement.
function seedLignes() {
  const d = DEMANDES_SEED;
  return d.rows.map(r => ({
    numero: r[0], dateDemande: r[1] || null, site: d.sites[r[2]] || "Non renseigné",
    association: d.assocs[r[3]] || "Autres", type: d.types[r[4]] || "",
    descriptif: r[5], urgence: d.urgences[r[6]] || "Non renseignée",
    statut: d.statuts[r[7]] || "Non renseigné", intervenant: r[11] || "", categorieIntervenant: d.intervenants[r[8]] || "",
    dateIntervention: r[9] || "", dateStatut: r[10] || "", contact: r[11] || "",
    commentaireTech: r[12] || "",
    local: r[13] || "", demandeur: r[14] || "", logementOccupe: r[15] || "",
  }));
}

const DONNEES_DEMANDES = {
  misAJour: "22/09/2026",
  fichierSource: "SG_Suivi_Demandes_GroupeEtablieres",
  global: {
    total: 891,
    statut: { "Réalisé": 539, "En cours / à traiter": 320, "Annulé": 32 },
    association: { "Agropolis": 738, "École": 132, "Armonia": 6, "Autres": 15 },
    sites: [
      ["RS - La Yole", 148], ["RS - Le Mail", 114], ["RS - Le Bois Blanc", 100], ["RS - Cécile Sauvage", 89],
      ["RS - Le Relais", 86], ["Lycée", 48], ["RS - Les Trois Portes", 42], ["RS - Le Cap", 38],
      ["RS - Les Prêles", 29], ["Fontenay le Comte", 22], ["Sup Santé Animale", 16], ["Lot 1 MNA - AGA SA", 14],
      ["Lot 1 MNA - La Moutonnerie", 14], ["(non renseigné)", 14], ["Lot 1 MNA - AGA", 12], ["RS - Agro RS", 11],
      ["Ecole de Bijouterie", 11], ["Sup Social", 11], ["Siège", 11], ["Sup Agri", 9],
      ["Lot 1 MNA - Saint-Vincent de Paul", 8], ["Lot 1 MNA - Douanier Rousseau", 7], ["Lot 3 MNA - Challans", 6],
      ["Lot 3 MNA - La Yole", 4], ["EDP La-Roche-sur-Yon", 4], ["Lot 3 MNA - Saint-Christophe de Ligneron", 3],
      ["Lot 3 MNA - Saint-Gilles-Croix de Vie", 3], ["Lot 3 MNA - Coëx", 3], ["Restaurant scolaire", 2],
      ["EDP", 2], ["Sup Management", 2], ["Lot 3 MNA - Saint-Jean de Monts", 2], ["EDP Fontenay-le-Comte", 1],
      ["Cafétéria", 1], ["Lot 1 MNA - La Ferme", 1], ["AGRO - Direction", 1], ["tous sites MNA", 1], ["Lot 1 MNA - Bureaux", 1],
    ],
    urgence: { "Normal": 514, "Urgent": 179, "À planifier": 72, "Non renseignée": 124, "Critique": 2 },
  },
  // Comptées sur la date de demande, hors ~47 lignes à date visiblement
  // erronée dans le fichier (année mal saisie, ex. "206", "5202").
  // Chaque entrée est une PHOTO du mois telle qu'observée le jour de la
  // mise à jour — le statut d'une demande peut continuer à évoluer après
  // coup, donc les mois anciens ne sont pas recalculés rétroactivement.
  mois: [
    { cle: "2025-10", label: "Octobre 2025", total: 12,
      statut: { "En cours / à traiter": 8, "Réalisé": 4 },
      association: { "Agropolis": 12 },
      urgence: { "Non renseignée": 12 },
      sites: [["RS - Les Trois Portes", 7], ["RS - Les Prêles", 3], ["RS - La Yole", 1], ["Lot 1 MNA - La Moutonnerie", 1]] },
    { cle: "2025-11", label: "Novembre 2025", total: 3,
      statut: { "Annulé": 1, "Réalisé": 1, "En cours / à traiter": 1 },
      association: { "Agropolis": 1, "École": 2 },
      urgence: { "Non renseignée": 1, "Urgent": 1, "Normal": 1 },
      sites: [["Ecole de Bijouterie", 2], ["RS - Les Prêles", 1]] },
    { cle: "2025-12", label: "Décembre 2025", total: 5,
      statut: { "En cours / à traiter": 2, "Annulé": 1, "Réalisé": 2 },
      association: { "Agropolis": 5 },
      urgence: { "À planifier": 2, "Non renseignée": 3 },
      sites: [["RS - Les Prêles", 3], ["RS - Le Relais", 2]] },
    { cle: "2026-01", label: "Janvier 2026", total: 12,
      statut: { "En cours / à traiter": 9, "Réalisé": 3 },
      association: { "Agropolis": 11, "École": 1 },
      urgence: { "À planifier": 2, "Non renseignée": 8, "Urgent": 1, "Normal": 1 },
      sites: [["RS - Le Cap", 6], ["Lot 1 MNA - Saint-Vincent de Paul", 2], ["RS - Agro RS", 1], ["RS - La Yole", 1], ["RS - Le Bois Blanc", 1], ["Sup Social", 1]] },
    { cle: "2026-02", label: "Février 2026", total: 10,
      statut: { "En cours / à traiter": 3, "Réalisé": 7 },
      association: { "École": 5, "Agropolis": 5 },
      urgence: { "Normal": 1, "Non renseignée": 9 },
      sites: [["Lot 1 MNA - La Moutonnerie", 2], ["Sup Social", 2], ["RS - Le Cap", 2], ["Sup Santé Animale", 1], ["Lycée", 1], ["RS - Le Mail", 1], ["Fontenay le Comte", 1]] },
    { cle: "2026-03", label: "Mars 2026", total: 7,
      statut: { "Réalisé": 4, "Annulé": 2, "En cours / à traiter": 1 },
      association: { "Agropolis": 4, "École": 3 },
      urgence: { "Non renseignée": 4, "Normal": 2, "À planifier": 1 },
      sites: [["RS - La Yole", 3], ["RS - Les Prêles", 1], ["Sup Santé Animale", 1], ["Fontenay le Comte", 1], ["Ecole de Bijouterie", 1]] },
    { cle: "2026-04", label: "Avril 2026", total: 29,
      statut: { "Réalisé": 15, "En cours / à traiter": 13, "Annulé": 1 },
      association: { "Agropolis": 28, "École": 1 },
      urgence: { "Normal": 13, "À planifier": 1, "Non renseignée": 15 },
      sites: [["RS - Le Relais", 7], ["RS - Cécile Sauvage", 6], ["RS - Agro RS", 3], ["RS - La Yole", 3], ["RS - Les Prêles", 2], ["RS - Le Bois Blanc", 2], ["RS - Le Cap", 2], ["RS - Le Mail", 1]] },
    { cle: "2026-05", label: "Mai 2026", total: 29,
      statut: { "Réalisé": 25, "Annulé": 1, "En cours / à traiter": 3 },
      association: { "Agropolis": 28, "École": 1 },
      urgence: { "Non renseignée": 9, "Normal": 12, "À planifier": 6, "Urgent": 2 },
      sites: [["RS - La Yole", 18], ["Lot 3 MNA - Challans", 3], ["RS - Le Cap", 3], ["RS - Cécile Sauvage", 1], ["RS - Le Bois Blanc", 1], ["Lot 3 MNA - Saint-Christophe de Ligneron", 1], ["Lot 3 MNA - Saint-Gilles-Croix de Vie", 1], ["Ecole de Bijouterie", 1]] },
    { cle: "2026-06", label: "Juin 2026", total: 140,
      statut: { "Réalisé": 104, "Annulé": 9, "En cours / à traiter": 27 },
      association: { "École": 36, "Agropolis": 101, "Armonia": 3 },
      urgence: { "Urgent": 17, "Normal": 103, "Non renseignée": 16, "À planifier": 4 },
      sites: [["RS - La Yole", 28], ["RS - Le Mail", 17], ["RS - Cécile Sauvage", 16], ["RS - Le Bois Blanc", 15], ["Lycée", 11], ["Fontenay le Comte", 10], ["RS - Le Relais", 6], ["RS - Le Cap", 5]] },
    { cle: "2026-07", label: "Juillet 2026", total: 214,
      statut: { "Réalisé": 156, "Annulé": 2, "En cours / à traiter": 56 },
      association: { "Armonia": 3, "École": 18, "Agropolis": 193 },
      urgence: { "Urgent": 52, "Normal": 117, "À planifier": 41, "Non renseignée": 4 },
      sites: [["RS - Le Mail", 49], ["RS - La Yole", 39], ["RS - Cécile Sauvage", 23], ["RS - Le Bois Blanc", 15], ["RS - Le Relais", 11], ["RS - Les Trois Portes", 10], ["Lycée", 9], ["RS - Les Prêles", 7]] },
    { cle: "2026-08", label: "Août 2026", total: 162,
      statut: { "Annulé": 3, "En cours / à traiter": 42, "Réalisé": 117 },
      association: { "Agropolis": 151, "École": 11 },
      urgence: { "Normal": 108, "Urgent": 50, "À planifier": 2, "Critique": 1, "Non renseignée": 1 },
      sites: [["RS - Le Bois Blanc", 45], ["RS - Le Relais", 34], ["RS - Le Mail", 29], ["RS - Cécile Sauvage", 21], ["RS - Les Trois Portes", 7], ["Lycée", 6], ["RS - La Yole", 4], ["Fontenay le Comte", 3]] },
    { cle: "2026-09", label: "Septembre 2026", total: 198, partiel: true,
      statut: { "En cours / à traiter": 114, "Réalisé": 75, "Annulé": 9 },
      association: { "Agropolis": 160, "École": 38 },
      urgence: { "Normal": 147, "Urgent": 44, "Non renseignée": 3, "À planifier": 3, "Critique": 1 },
      sites: [["RS - La Yole", 42], ["RS - Le Relais", 25], ["RS - Le Bois Blanc", 20], ["Lycée", 16], ["RS - Cécile Sauvage", 16], ["RS - Le Mail", 13], ["RS - Le Cap", 11], ["RS - Les Prêles", 8]] },
  ],
};

let ui = {
  vue: "tableau", // "tableau" | "stats"
  moisOuvert: null,
  filtreStatut: "a-traiter", // "a-traiter" | "tous" | un statut précis
  filtreUrgence: "",
  filtreSites: [], // tableau vide = tous les sites ; sinon liste des sites cochés (sélection multiple)
  filtreAssociation: "",
  recherche: "",
};

let state = { demandes: null }; // null = pas encore chargé
let unsub = null;
// Personnes à qui l'on peut attribuer une action : celles qui voient la tuile.
let utilisateurs = [];
let unsubUsers = null;
const voitSuivi = (u) => ["super_admin", "admin", "n1", "direction", "technicien"].includes(u.role) || ["read", "write"].includes((u.permissions || {})["suivi-demandes"]);
let mountedUser = null;

export function mountSuiviDemandesTab(container, user) {
  if (unsub) { unsub(); unsub = null; }
  mountedUser = user;
  state = { demandes: null };
  // À chaque ouverture de la tuile : vue « Par site », liste de tous les sites.
  ui.vue = "sites"; ui.retourActions = false; ui.retourTableau = null; ui.retourParJour = null; resetVueSites();
  const raccourci = window.__suiviRaccourci; window.__suiviRaccourci = null;
  if (raccourci === "actions") ui.vue = "actions";
  if (raccourci === "prestataires") { ui.vue = "prestataires"; ui.vueChoisie = true; } // tuile 🤝 Prestataires
  if (raccourci === "valider") ui.allerValidation = true;
  // En-tête de l'accueil : « à traiter » / « urgentes » → tableau filtré.
  if (raccourci === "a-traiter" || raccourci === "urgentes") {
    ui.vue = "tableau"; ui.vueChoisie = true; ui.filtreStatut = "a-traiter"; ui.recherche = ""; ui.filtreSites = []; ui.filtreAssociation = "";
    ui.filtreUrgence = raccourci === "urgentes" ? "__urg" : "";
  }
  const ouvrir = window.__suiviOuvrir; window.__suiviOuvrir = null;
  if (ouvrir?.id) ouvrirDemandeSeule(ouvrir.id, ouvrir.site);
  const siteVoulu = window.__suiviSite; window.__suiviSite = null;
  if (siteVoulu) ouvrirSite(siteVoulu);
  render(container);
  // Quota : copie des demandes gardée sur l'appareil, seules les demandes
  // modifiées depuis la dernière visite sont relues (cache-delta.js).
  mountedContainer = container;
  // Mises à jour venues des données (collègue, serveur) : redessin seulement si quelque chose a changé,
  // et jamais sous les yeux de quelqu'un qui fait défiler ou lit plus bas (rendu-differe.js).
  unsub = watchDemandes((liste) => {
    renvoyerEnregistrementsRefuses(liste);
    const premier = !state.demandes;
    if (memeDonnees("suivi-demandes", liste) && !premier) return;
    state.demandes = liste;
    if (premier) render(container); else redessinDonnees("suivi", () => render(container), container);
  });
  if (!unsubUsers) unsubUsers = watchUsers((l) => {
    const u = l.filter(x => !x.supprimeLe && voitSuivi(x));
    if (memeDonnees("suivi-utilisateurs", u)) return;
    const etaitVide = !utilisateurs.length;
    utilisateurs = u;
    // Liste des personnes qui arrive (ou revient) : redessin immédiat, sinon les menus
    // « Attribuée à » restaient sans technicien.
    if (state.demandes && mountedContainer) { if (etaitVide) render(mountedContainer); else redessinDonnees("suivi", () => render(mountedContainer), mountedContainer); }
  });
}

// Bloc « 📌 Mes actions » en tête de l'onglet, quelle que soit la vue.
function nbMesActions() {
  const uid = identite().uid; if (!uid || !state.demandes) return 0;
  const monNom = identite().nom;
  return (state.demandes || []).filter(d => !estEnPause(d) && !estSupprimee(d)).filter(d => (d.actionPour === uid && !d.actionFaiteLe && !demandeClose(d)) || (d.actionReponseNonLue && (d.actionParUid === uid || (!d.actionParUid && d.actionPar === monNom)))).length;
}
function injecterMesActions(container) {
  const uid = identite().uid;
  if (!uid || !state.demandes) return;
  const mes = toutesLesLignes().filter(l => l.actionPour === uid && !l.actionFaiteLe && !demandeClose(l))
    .sort((a, b) => (b.actionImmediate ? 1 : 0) - (a.actionImmediate ? 1 : 0) || (a.actionEcheance || "9999").localeCompare(b.actionEcheance || "9999"));
  container.querySelector(".dps-mes-actions")?.remove();
  const monNom = identite().nom;
  const retours = toutesLesLignes().filter(l => l.actionReponseNonLue && (l.actionParUid === uid || (!l.actionParUid && l.actionPar === monNom)));
  const perms = permsUtilisateur();
  // Superviseur : toutes les actions en cours, regroupées par personne.
  const equipeHTML = perms.isEditor ? actionsParPersonneHTML() : "";
  if (!mes.length && !retours.length && !equipeHTML) {
    const vide = document.createElement("div"); vide.className = "dps-vide dps-mes-actions";
    vide.textContent = "✓ Aucune action à faire ni retour en attente.";
    (container.querySelector(".stack") || container).append(vide); return;
  }
  const bloc = document.createElement("section");
  bloc.className = "dps-mes-actions";
  bloc.innerHTML = `${retours.length ? `<h3>💬 Retours sur mes actions <small>${retours.length} nouveau${retours.length > 1 ? "x" : ""}</small></h3>
    <div class="dps-mes-actions-liste">${retours.map(l => `
      <article class="dps-ma" data-id="${esc(l.id)}">
        <div class="dps-ma-tete"><span class="dps-num">${esc(l.n)}</span><b>${esc(l.site)}</b><button type="button" class="dps-ma-voir" data-ma-site="${esc(l.site)}" data-ma-id="${esc(l.id)}">Ouvrir la demande →</button></div>
        <p class="dps-ma-descr">${esc(l.descr)}</p>
        ${blocRetourHTML(l, { perms, uid })}
      </article>`).join("")}</div>` : ""}
    ${mes.length ? `<h3>📌 Mes actions <small>${mes.length} à faire</small></h3>
    <div class="dps-mes-actions-liste">${mes.map(l => `
      <article class="dps-ma" data-id="${esc(l.id)}">
        <div class="dps-ma-tete"><span class="dps-num">${esc(l.n)}</span><b>${esc(l.site)}</b>${l.local ? `<span class="dps-local">📍 ${esc(l.local)}</span>` : ""}<button type="button" class="dps-ma-voir" data-ma-site="${esc(l.site)}" data-ma-id="${esc(l.id)}">Ouvrir la demande →</button></div>
        <p class="dps-ma-descr">${esc(l.descr)}</p>
        ${blocActionHTML(l, { perms: { ...perms, peutTraiter: false }, uid, utilisateurs })}
      </article>`).join("")}</div>` : `<div class="dps-vide">✓ Aucune action à faire pour toi.</div>`}
    ${equipeHTML}`;
  const cible = container.querySelector(".stack") || container;
  cible.append(bloc);
  brancherActions(bloc, { lignes: toutesLesLignes(), maj: async (id, champs) => { await updateDemande(id, champs); planifierDepotAuto(); }, utilisateur: identite().nom, utilisateurs, uid });
  bloc.querySelectorAll("[data-ma-site]").forEach(b => b.addEventListener("click", () => {
    ouvrirDemandeSeule(b.dataset.maId, b.dataset.maSite); ui.vue = "sites"; ui.vueChoisie = true; ui.retourActions = true; render(container);
    container.scrollIntoView({ block: "start" });
  }));
}

// Vue superviseur : actions en cours de chaque personne (échéance dépassée en rouge).
function actionsParPersonneHTML() {
  const auj = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const fr = (x) => (x ? String(x).slice(0, 10).split("-").reverse().join("/") : "");
  const enCours = toutesLesLignes().filter(l => l.actionPour && l.actionTexte && !l.actionFaiteLe && !l.lieeA);
  if (!enCours.length) return "";
  const parPers = new Map();
  enCours.forEach(l => { const k = l.actionPour; if (!parPers.has(k)) parPers.set(k, { nom: utilisateurs.find(u => u.uid === k)?.nom || l.actionPourNom || "?", l: [] }); parPers.get(k).l.push(l); });
  const retard = (l) => l.actionEcheance && l.actionEcheance < auj;
  const groupes = [...parPers.values()].sort((a, b) => b.l.length - a.l.length || String(a.nom).localeCompare(String(b.nom), "fr"));
  const derniereReponse = (l) => [...(l.actionFil || [])].reverse().find(m => m.texte && !m.fait && !/^Action modifiée|^📌 Nouvelle action/.test(m.texte) && m.de !== l.actionPar);
  return `<h3 class="dps-equipe-titre">👥 Actions en cours par personne <small>${enCours.length} au total</small></h3>
  <div class="dps-equipe">${groupes.map(g => {
    const nbRetard = g.l.filter(retard).length, nbImm = g.l.filter(l => l.actionImmediate).length;
    const tri = [...g.l].sort((a, b) => (b.actionImmediate ? 1 : 0) - (a.actionImmediate ? 1 : 0) || (a.actionEcheance || "9999").localeCompare(b.actionEcheance || "9999") || (a.actionLe || "").localeCompare(b.actionLe || ""));
    return `<details class="dps-eq-pers"><summary><b>${esc(g.nom)}</b><span class="dps-eq-nb">${g.l.length}</span>${nbImm ? `<span class="dps-eq-imm">🚨 ${nbImm} immédiate${nbImm > 1 ? "s" : ""}</span>` : ""}${nbRetard ? `<span class="dps-eq-retard">⏰ ${nbRetard} en retard</span>` : ""}</summary>
      <div class="dps-eq-liste">${tri.map(l => { const r = derniereReponse(l); return `
        <div class="dps-eq-item ${retard(l) || l.actionImmediate ? "retard" : ""}">
          <div class="dps-eq-haut"><span class="dps-num">${esc(l.n)}</span><b>${esc(l.site)}</b>${l.local ? `<span class="dps-local">📍 ${esc(l.local)}</span>` : ""}
            <button type="button" class="dps-ma-voir" data-ma-site="${esc(l.site)}" data-ma-id="${esc(l.id)}">Ouvrir →</button></div>
          <div class="dps-eq-action">${l.actionImmediate ? "🚨 <b>IMMÉDIATE</b> — " : "📌 "}${esc(l.actionTexte)}</div>
          <small>Donnée${l.actionPar ? ` par ${esc(l.actionPar)}` : ""}${l.actionLe ? ` le ${fr(l.actionLe)}` : ""}${l.actionEcheance ? ` · <span class="${retard(l) ? "dps-eq-rouge" : ""}">échéance ${fr(l.actionEcheance)}</span>` : ""}</small>
          ${r ? `<small class="dps-eq-rep">↳ ${esc(r.de)} : ${esc(r.texte)}</small>` : ""}
        </div>`; }).join("")}</div></details>`;
  }).join("")}</div>`;
}

let depotAutoTimer = null;
let messageSynchro = ""; // survit aux ré-affichages (mises à jour en direct)
function planifierDepotAuto() {
  clearTimeout(depotAutoTimer);
  depotAutoTimer = setTimeout(async () => {
    try { if (await getGraphTokenSilentOnly()) await deposerMisesAJour(state.demandes || []); }
    catch (err) { console.warn("Dépôt auto des mises à jour demandes :", err); }
  }, 8000);
}

// ---------- Poste partagé (ex. compte service maintenance sur le PC fixe) ----------
// Plusieurs techniciens utilisent le même compte : chacun choisit « qui il
// est » (mémorisé 4 h sur ce poste). Ses sites attribués, ses actions et son
// nom (commentaires, « déclaré par »…) sont alors ceux de la personne choisie.
const CLE_POSTE = "etablieres-poste-identite";
function lireIdentitePoste() {
  try { const i = JSON.parse(localStorage.getItem(CLE_POSTE) || "null"); return i && Date.now() - i.t < 4 * 3600000 ? i : null; } catch { return null; }
}
// Réparation (14/10) : des clôtures de techniciens ont été refusées par
// Firestore (champ non autorisé) alors que la copie locale de la tablette
// les montrait faites. Une fois par appareil, on renvoie au serveur les
// demandes déclarées par moi depuis le 14/10, avec les seuls champs permis.
let renvoiFait = false;
function renvoyerEnregistrementsRefuses(liste) {
  if (renvoiFait) return; renvoiFait = true;
  const CLE = "etablieres-renvoi-clotures-1014";
  try { if (localStorage.getItem(CLE)) return; } catch { return; }
  const moi = identite().nom; if (!moi) return;
  const PERMIS = ["statut", "commentaireTech", "intervenant", "dateIntervention", "declarePar", "declareLe", "commentaireTechPar", "commentaireTechLe", "categorieIntervenant", "dateStatut", "validation"];
  const aRenvoyer = (liste || []).filter(d => d.declarePar === moi && String(d.declareLe || "") >= "2026-10-14");
  (async () => {
    let n = 0;
    for (const d of aRenvoyer) {
      const champs = {}; PERMIS.forEach(k => { if (d[k] !== undefined && d[k] !== null) champs[k] = d[k]; });
      try { await updateDemande(d.id, champs); n++; } catch (e) { console.warn("Renvoi clôture", d.numero, e); }
    }
    try { localStorage.setItem(CLE, String(Date.now())); } catch {}
    if (n) { window.toast?.(`✓ ${n} clôture(s) renvoyée(s) au superviseur`); planifierDepotAuto(); }
  })();
}

function identite() {
  if (!mountedUser?.postePartage) return { uid: mountedUser?.uid || null, nom: mountedUser?.nom || mountedUser?.email || "" };
  const i = lireIdentitePoste();
  return i ? { uid: i.uid, nom: i.nom } : { uid: null, nom: "" };
}
// Le compte du poste lui-même (ex. « Tony et Anthony ») est proposé en premier.
const personnesPoste = () => [...(mountedUser?.uid ? [{ uid: mountedUser.uid, nom: mountedUser.nom || mountedUser.email }] : []), ...personnesPosteAutres()];
const personnesPosteAutres = () => utilisateurs.filter(u => u.uid !== mountedUser?.uid && (u.role === "technicien" || (["menage", "mi_temps"].includes(u.role) && (u.permissions || {})["suivi-demandes"] === "write") || u.role === "n1"))
  .sort((a, b) => String(a.nom || a.email).localeCompare(String(b.nom || b.email), "fr"));
function injecterBandeauPoste(container) {
  if (!mountedUser?.postePartage) return;
  container.querySelector(".poste-bandeau")?.remove();
  const id = identite();
  const el = document.createElement("div");
  el.className = "poste-bandeau" + (id.uid ? "" : " a-choisir");
  el.innerHTML = `<span>🖥️ <b>Poste partagé</b> — ${id.uid ? "tu travailles en tant que" : "choisis ton nom pour traiter les demandes :"}</span>
    <select id="poste-qui"><option value="">— Qui es-tu ? —</option>${personnesPoste().map(u => `<option value="${esc(u.uid)}" ${u.uid === id.uid ? "selected" : ""}>${esc(u.nom || u.email)}</option>`).join("")}</select>`;
  const cible = container.querySelector(".stack") || container;
  cible.prepend(el);
  el.querySelector("#poste-qui").addEventListener("change", (e) => {
    const u = personnesPoste().find(x => x.uid === e.target.value);
    try { if (u) localStorage.setItem(CLE_POSTE, JSON.stringify({ uid: u.uid, nom: u.nom || u.email, t: Date.now() })); else localStorage.removeItem(CLE_POSTE); } catch {}
    render(container);
  });
}

function permsUtilisateur() {
  const role = mountedUser?.role;
  const isEditor = role === "super_admin" || role === "admin" || role === "n1";
  // Agents d'entretien / mi-temps avec « Modification » sur la tuile : traitent comme un technicien.
  const isTech = role === "technicien" || (["menage", "mi_temps"].includes(role) && (mountedUser?.permissions || {})["suivi-demandes"] === "write");
  const lectureSeule = !!mountedUser?.lectureSeule || (!!mountedUser?.postePartage && !identite().uid); // poste partagé : choisir son nom d'abord // "Lecture" (cas par cas) : voit le tableau mais ne peut pas traiter
  return { isEditor, isTech, lectureSeule, peutTraiter: (isEditor || isTech) && !lectureSeule, isSuperAdmin: role === "super_admin" };
}

function objATableau(obj, couleurs) {
  return Object.entries(obj).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([nom, valeur]) => ({ nom, valeur, couleur: couleurs[nom] || "var(--text-dim)" }));
}

function donutSVG(data, total, centreLabel) {
  const size = 148, r = 53, cx = size / 2, cy = size / 2, sw = 19;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  const segments = data.map(d => {
    const frac = d.valeur / total;
    const len = Math.max(0, frac * circ - (data.length > 1 ? 2 : 0));
    const dashoffset = -offset + circ / 4;
    offset += frac * circ;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${d.couleur}" stroke-width="${sw}" stroke-linecap="round"
      stroke-dasharray="${len} ${circ - len}" stroke-dashoffset="${dashoffset}">
      <title>${esc(d.nom)} — ${d.valeur} (${Math.round(d.valeur / total * 100)}%)</title>
    </circle>`;
  }).join("");
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="overflow:visible;flex-shrink:0">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--panel-alt)" stroke-width="${sw}"></circle>
      ${segments}
      <text x="${cx}" y="${cy - 3}" text-anchor="middle" style="font-family:'IBM Plex Mono',monospace;font-size:21px;font-weight:600;fill:var(--text)">${total}</text>
      <text x="${cx}" y="${cy + 13}" text-anchor="middle" style="font-size:9px;fill:var(--text-dim);text-transform:uppercase;letter-spacing:.06em">${esc(centreLabel)}</text>
    </svg>`;
}

function legendHTML(data, total) {
  return `<div class="demandes-legend">${data.map(d => `
    <span><i class="demandes-swatch" style="background:${d.couleur}"></i>${esc(d.nom)} <b>${d.valeur}</b> <span class="demandes-legend-pct">${Math.round(d.valeur / total * 100)}%</span></span>
  `).join("")}</div>`;
}

function ubarHTML(data, maxOverride) {
  const max = maxOverride || Math.max(...data.map(d => d.valeur));
  return `<div class="demandes-ubar-row">${data.map(d => `
    <div class="demandes-ubar-item">
      <div class="demandes-ubar-name" title="${esc(d.nom)}">${esc(d.nom)}</div>
      <div class="demandes-ubar-track"><div class="demandes-ubar-fill" style="width:${d.valeur / max * 100}%;background:${d.couleur || "var(--gold)"}" title="${esc(d.nom)} — ${d.valeur}"></div></div>
      <div class="demandes-ubar-count">${d.valeur}</div>
    </div>
  `).join("")}</div>`;
}

function fmtDateFR(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

// Les techniciens n'ont que la vue « Par site » (ni tableau, ni statistiques).
const vueTechSeule = () => permsUtilisateur().isTech;

let mountedContainer = null;
// « Clôturer l'intervention » proposé après « Action faite » : ouvre la
// demande seule et prépare la clôture (statut Réalisé, date du jour).
window.addEventListener("dps-cloturer", (e) => {
  const c = mountedContainer; const { id, site } = e.detail || {};
  if (!c || !document.contains(c) || !id) return;
  ouvrirDemandeSeule(id, site); ui.vue = "sites"; ui.vueChoisie = true; render(c);
  setTimeout(() => {
    const carte = c.querySelector(`.dps-carte[data-id="${CSS.escape(id)}"]`);
    if (!carte) return;
    carte.querySelector("[data-dps-realise]")?.click();
    carte.scrollIntoView({ behavior: "smooth", block: "start" });
    window.toast?.("Complète le commentaire puis valide pour clôturer l'intervention.");
  }, 300);
});
// Résultat de la comparaison appli ↔ fichier (lecture seule).
function ouvrirComparaison(r) {
  document.getElementById("cmp-modal")?.remove();
  const court = (t, n = 60) => { t = String(t || ""); return t.length > n ? t.slice(0, n) + "…" : t; };
  const fr = (x) => (x ? String(x).slice(0, 10).split("-").reverse().join("/") : "");
  const touchee = (d) => !!(d.dateMaj || d.actionPour || d.commentaireTechPar || d.declarePar);
  const bloc = (titre, aide, liste, ligne, ouvert = false) => `<details class="rep-verif" ${ouvert && liste.length ? "open" : ""}><summary>${titre} <b>(${liste.length})</b></summary>${aide ? `<p class="hint">${aide}</p>` : ""}${liste.length ? `<ul>${liste.slice(0, 300).map(ligne).join("")}</ul>${liste.length > 300 ? `<p class="hint">… et ${liste.length - 300} autre(s).</p>` : ""}` : "<p class='hint'>✓ Rien à signaler.</p>"}</details>`;
  const m = document.createElement("div"); m.id = "cmp-modal"; m.className = "ndm-fond";
  m.innerHTML = `<div class="ndm rep-modal" role="dialog" aria-modal="true">
    <div class="ndm-tete"><h3>🔍 Appli ↔ fichier Excel</h3></div>
    <p class="rep-rassure">🔒 Contrôle en lecture seule — rien n'a été modifié. Fichier : <b>${r.total}</b> lignes · Appli : <b>${r.totalApp}</b> demandes.</p>
    ${bloc("⚠️ N° en double dans l'Excel (bloque la mise à jour du fichier)", "Le flux Power Automate retrouve la ligne par le N° : il écrit dans la PREMIÈRE ligne trouvée. Renumérote une des lignes dans l'Excel (ex. SG-518 → SG-518B).", r.doublonsFichier || [], x => `<li><b>${esc(x.numero)}</b> × ${x.lignes.length} : ${x.lignes.map(f => `${fr(f.dateDemande) || "sans date"} — ${esc(court(f.descriptif, 40))}`).join(" / ")}</li>`, true)}
    ${bloc("📥 Dans le fichier mais pas dans l'appli", "Seront ajoutées par « Récupérer les demandes du fichier » (ou la synchro automatique).", r.manquantes, f => `<li><b>${esc(f.numero)}</b> · ${esc(f.site)} · ${fr(f.dateDemande)} — ${esc(court(f.descriptif))} <small>(${esc(f.statut)})</small></li>`, true)}
    ${bloc("🔁 Statut différent", "« appli à jour » : modifié dans l'appli, l'Excel sera mis à jour au prochain envoi. Sinon : l'appli n'a pas encore relu le fichier.", r.statutDiff, ({ f, d }) => `<li><b>${esc(f.numero)}</b> · ${esc(d.site)} — ${esc(court(d.descriptif, 45))}<br>Fichier : <b>${esc(f.statut)}</b> · Appli : <b>${esc(d.statut || "—")}</b> ${touchee(d) ? "<small>(appli à jour)</small>" : ""}</li>`, true)}
    ${bloc("🏷️ Site écrit différemment", "Regroupé automatiquement dans l'appli quand seule la casse ou un accent change.", r.siteDiff, ({ f, d }) => `<li><b>${esc(f.numero)}</b> — fichier « ${esc(f.site)} » · appli « ${esc(d.site)} »</li>`)}
    ${bloc("🗂️ Dans l'appli mais plus dans le fichier", "Ligne supprimée ou N° / descriptif modifié dans l'Excel.", r.absentes, d => `<li><b>${esc(d.numero)}</b> · ${esc(d.site)} — ${esc(court(d.descriptif))} <small>(${esc(d.statut || "—")})</small></li>`)}
    ${bloc("🆕 Créées dans l'appli, pas encore dans le fichier", "Seront ajoutées au fichier par le prochain envoi.", r.nouvellesApp, d => `<li><b>${esc(d.numero)}</b> · ${esc(d.site)} — ${esc(court(d.descriptif))}</li>`)}
    <div class="ndm-btns"><button type="button" class="dps-annuler" data-cmp-fermer>Fermer</button></div>
  </div>`;
  document.body.append(m);
  m.querySelector("[data-cmp-fermer]").addEventListener("click", () => m.remove());
}

// Sauvegarde complète des demandes téléchargée sur l'appareil (avant réparation).
function sauvegarderDemandes(toutes) {
  try {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ le: new Date().toISOString(), demandes: toutes }, null, 1)], { type: "application/json" }));
    a.download = `sauvegarde-demandes-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`; a.click();
  } catch (e) { console.warn("Sauvegarde :", e); }
}
// Fenêtre de réparation : APERÇU (rien n'est écrit) + validation explicite.
function ouvrirReparation({ propositions, aVerifier, aRecreer }, appliquer, annuler) {
  document.getElementById("rep-modal")?.remove();
  const court = (t, n = 70) => { t = String(t || ""); return t.length > n ? t.slice(0, n) + "…" : t; };
  let derniere = null; try { derniere = JSON.parse(localStorage.getItem("smm-reparation-derniere") || "null"); } catch { /* */ }
  const m = document.createElement("div"); m.id = "rep-modal"; m.className = "ndm-fond";
  m.innerHTML = `<div class="ndm rep-modal" role="dialog" aria-modal="true">
    <div class="ndm-tete"><h3>🩹 Réparer les suivis mélangés — aperçu</h3></div>
    <p class="rep-rassure">🔒 <b>Rien n'a été modifié pour l'instant.</b> Si tu valides : une sauvegarde complète est d'abord téléchargée sur ton appareil, puis seules les lignes cochées sont traitées. Chaque échange peut être annulé.</p>
    ${aRecreer.length ? `<details class="rep-verif" open><summary>📥 ${aRecreer.length} demande(s) du fichier perdue(s) dans l'appli — seront recréées</summary><ul>${aRecreer.slice(0, 80).map(n => `<li><b>${esc(n.numero)}</b> · ${esc(n.site || "")}${n.local ? ` · ${esc(n.local)}` : ""} — ${esc(court(n.descriptif, 60))}</li>`).join("")}</ul></details>` : ""}
    ${propositions.length ? `<p class="hint">Le commentaire / l'action correspond mieux à l'autre demande du même N°. Décoche ce qui te paraît faux.</p>
    <div class="rep-liste">${propositions.map((p, i) => `<label class="rep-item"><input type="checkbox" data-rep-i="${i}" checked>
      <span><b>${esc(p.a.numero)}</b> · ${esc(p.a.site || "")}${p.a.local ? ` · ${esc(p.a.local)}` : ""}<br>
      💬 « ${esc(court(p.suivi))} »<br>
      <span class="rep-de">❌ est sous : ${esc(court(p.a.descriptif, 60))}</span><br>
      <span class="rep-vers">✅ irait sous : ${esc(court(p.b.descriptif, 60))}${String(p.b.id).startsWith("sim-") ? " <small>(demande recréée)</small>" : ""}</span></span></label>`).join("")}</div>` : `<p>✓ Aucun suivi mélangé détecté automatiquement.</p>`}
    ${aVerifier.length ? `<details class="rep-verif"><summary>⚠️ ${aVerifier.length} groupe(s) de N° en double à vérifier à la main</summary><ul>${aVerifier.slice(0, 60).map(g => `<li><b>${esc(g[0].numero)}</b> · ${esc(g[0].site || "")} : ${g.map(d => esc(court(d.descriptif, 40))).join(" / ")}</li>`).join("")}</ul><p class="hint">Sur ces cartes (pastille « ⚠️ N° en double »), utilise « ↔️ Échanger » si besoin.</p></details>` : ""}
    <div class="ndm-btns">${derniere?.paires?.length ? `<button type="button" class="dps-annuler" data-rep-undo title="Défait les échanges de la dernière réparation (${new Date(derniere.le).toLocaleString("fr-FR")})">↩ Annuler la dernière réparation</button>` : ""}
      <button type="button" class="dps-annuler" data-rep-fermer>Fermer sans rien changer</button>${propositions.length || aRecreer.length ? `<button type="button" class="dps-enregistrer" data-rep-ok>🩹 Valider la réparation</button>` : ""}</div>
  </div>`;
  document.body.append(m);
  const fermer = () => m.remove();
  m.querySelector("[data-rep-fermer]").addEventListener("click", fermer);
  m.querySelector("[data-rep-undo]")?.addEventListener("click", async (e) => {
    if (!confirm("Annuler la dernière réparation ? Les suivis échangés reviennent comme avant.")) return;
    e.target.disabled = true; e.target.textContent = "⏳…"; await annuler(); fermer();
  });
  m.querySelector("[data-rep-ok]")?.addEventListener("click", async (e) => {
    const choisies = propositions.filter((p, i) => m.querySelector(`[data-rep-i="${i}"]`)?.checked);
    if (!confirm(`Confirmer ?\n• Sauvegarde téléchargée d'abord\n• ${aRecreer.length} demande(s) recréée(s)\n• ${choisies.length} suivi(s) remis en place`)) return;
    e.target.disabled = true; e.target.textContent = "⏳ Réparation…";
    await appliquer(choisies); fermer();
  });
}

async function toutesLesDemandesPourOutil() {
  return await lireToutesDemandes(); // outils manuels : relecture complète volontaire
}
function render(container) {
  redessinFait("suivi");
  if (differerSiSaisieDate(container, () => render(container))) return;
  const ancre = capturerAncre(container);
  const r = renderVue(container);
  try { injecterBandeauPoste(container); } catch (e) { console.error("Poste partagé :", e); }
  try { injecterBandeauImmediat(container); } catch (e) { console.error("Actions immédiates :", e); }
  restaurerAncre(container, ancre);
  return r;
}

// Bandeau rouge : actions IMMÉDIATES attribuées à la personne, jusqu'à ce qu'elles soient faites.
function injecterBandeauImmediat(container) {
  container.querySelector(".dps-imm-bandeau")?.remove();
  const uid = identite().uid; if (!uid || !state.demandes) return;
  const l = toutesLesLignes().filter(x => x.actionPour === uid && x.actionImmediate && !x.actionFaiteLe && !x.lieeA && !demandeClose(x));
  if (!l.length || (ui.vue === "sites" && container.querySelector(".dps-focus"))) return;
  const el = document.createElement("section");
  el.className = "dps-imm-bandeau";
  el.innerHTML = `<div class="dps-imm-tete">🚨 <b>${l.length} action${l.length > 1 ? "s" : ""} immédiate${l.length > 1 ? "s" : ""} à faire</b></div>
    ${l.map(x => `<button type="button" class="dps-imm-item" data-imm-id="${esc(x.id)}" data-imm-site="${esc(x.site)}"><span><b>${esc(x.n)} · ${esc(x.site)}${x.local ? ` · 📍 ${esc(x.local)}` : ""}</b><small>${esc(x.actionTexte)}${x.actionPar ? ` — de ${esc(x.actionPar)}` : ""}</small></span><span class="dps-imm-go">Ouvrir →</span></button>`).join("")}`;
  (container.querySelector(".stack") || container).prepend(el);
  el.querySelectorAll("[data-imm-id]").forEach(b => b.addEventListener("click", () => {
    ouvrirDemandeSeule(b.dataset.immId, b.dataset.immSite); ui.vue = "sites"; ui.vueChoisie = true; render(container);
    container.scrollIntoView({ block: "start" });
  }));
}

function renderVue(container) {
  if (vueTechSeule() && ui.vue !== "actions") ui.vue = "sites";
  // Onglet « 📌 Mes actions » : actions à faire + retours sur mes actions.
  if (ui.vue === "actions") {
    const saisies = capturerSaisies(container);
    container.innerHTML = `<div class="stack">${toggleVueHTML()}</div>`;
    attacherToggleVue(container);
    if (state.demandes === null) { container.querySelector(".stack").insertAdjacentHTML("beforeend", `<div class="hint">Chargement…</div>`); return; }
    try { injecterMesActions(container); } catch (e) { console.error("Mes actions :", e); }
    restaurerSaisies(container, saisies);
    return;
  }
  if (ui.vue === "parjour") return renderParJour(container);
  if (ui.vue === "pause") return renderEnPause(container);
  if (ui.vue === "supprimees") return renderSupprimees(container);
  if (ui.vue === "tableau") return renderTableau(container);
  if (ui.vue === "prestataires" && permsUtilisateur().isEditor) {
    return renderPrestataires(container, state.demandes === null ? null : toutesLesLignes(), {
      toggleHTML: toggleVueHTML(), onToggle: () => attacherToggleVue(container),
      maj: async (id, champs) => { await updateDemande(id, champs); planifierDepotAuto(); },
      utilisateur: identite().nom,
      rafraichir: () => render(container),
      ouvrirDemande: (id, site) => { ouvrirDemandeSeule(id, site); ui.vue = "sites"; ui.vueChoisie = true; render(container); container.scrollIntoView({ block: "start" }); },
    });
  }
  if (ui.vue === "sites") {
    const perms = permsUtilisateur();
    return renderParSite(container, state.demandes === null ? null : toutesLesLignes(), {
      toggleHTML: toggleVueHTML(), onToggle: () => attacherToggleVue(container), perms,
      maj: async (id, champs) => { await updateDemande(id, champs); planifierDepotAuto(); },
      utilisateur: identite().nom,
      uid: identite().uid || null,
      favLectureSeule: !!mountedUser?.postePartage,
      rafraichir: () => render(container),
      quitterFocus: ui.retourParJour ? () => {
        const r = ui.retourParJour; ui.retourParJour = null; ui.vue = "parjour"; render(container); setTimeout(() => window.scrollTo({ top: r.y || 0 }), 30);
      } : ui.retourTableau ? () => {
        const r = ui.retourTableau; ui.retourTableau = null; Object.assign(ui, { filtreStatut: r.filtreStatut, filtreUrgence: r.filtreUrgence, filtreSites: r.filtreSites, filtreAssociation: r.filtreAssociation, recherche: r.recherche });
        ui.vue = "tableau"; render(container); setTimeout(() => window.scrollTo({ top: r.y || 0 }), 30);
      } : ui.retourActions ? () => { ui.retourActions = false; ui.vue = "actions"; render(container); } : null,
      libelleRetour: ui.retourParJour ? "📅 Retour aux demandes traitées" : ui.retourTableau ? "📋 Retour au tableau" : "",
      utilisateurs,
      apres: () => {
        try { injecterBandeauPoste(container); } catch (e) { console.error("Poste partagé :", e); }
        try { injecterBandeauImmediat(container); } catch (e) { console.error("Actions immédiates :", e); }
        const b = container.querySelector(".dps-valid-bloc");
        if (ui.allerValidation && state.demandes && b) { ui.allerValidation = false; ui.flashValidJusqua = Date.now() + 4000; setTimeout(() => container.querySelector(".dps-valid-bloc")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80); }
        if (b && Date.now() < (ui.flashValidJusqua || 0)) b.classList.add("dps-flash");
      },
    });
  }
  // Statistiques EN DIRECT (calculées sur les demandes Firestore). L'ancienne
  // photo figée ne sert plus que si aucune demande n'a encore été importée.
  {
    // Demandes en base si elles existent ; sinon le fichier Excel embarqué
    // (même contenu que l'import) pour que les statistiques s'affichent.
    const depuisFichier = state.demandes !== null && state.demandes.length === 0;
    const lignes = state.demandes === null ? null
      : depuisFichier ? seedLignes().map((d, i) => ligneDepuisDoc({ id: "seed" + i, ...d }))
      : toutesLesLignes();
    const nbDoublons = lignes ? lignes.filter(l => l.lieeA).length : 0;
    return renderStatsDemandes(container, lignes ? lignes.filter(l => !l.lieeA) : lignes, {
      doublons: nbDoublons,
      source: depuisFichier ? "fichier" : "direct",
      extrait: DEMANDES_SEED.extrait || "",
      toggleHTML: toggleVueHTML(),
      onToggle: () => attacherToggleVue(container),
      ouvrirTableau: ({ site, mode, association } = {}) => {
        ui.vue = "tableau"; ui.recherche = ""; ui.filtreUrgence = "";
        ui.filtreSites = site ? [site] : [];
        ui.filtreAssociation = association || "";
        ui.filtreStatut = site ? "tous" : "a-traiter";
        render(container);
        container.scrollIntoView({ behavior: "smooth", block: "start" });
      },
    });
  }
}

function toggleVueHTML() {
  const n = nbMesActions();
  const btnActions = `<button type="button" class="demandes-vue-btn ${ui.vue === "actions" ? "active" : ""}" data-vue="actions">📌 ${permsUtilisateur().isEditor ? "Actions / équipe" : "Mes actions"}${n ? ` <span class="vue-badge">${n}</span>` : ""}</button>`;
  if (vueTechSeule()) return `
    <div class="demandes-vue-toggle">
      <button type="button" class="demandes-vue-btn ${ui.vue === "sites" ? "active" : ""}" data-vue="sites">🏠 Par site</button>
      ${btnActions}
    </div>`;
  return `
    <div class="demandes-vue-toggle">
      <button type="button" class="demandes-vue-btn ${ui.vue === "sites" ? "active" : ""}" data-vue="sites">🏠 Par site</button>
      <button type="button" class="demandes-vue-btn ${ui.vue === "tableau" ? "active" : ""}" data-vue="tableau">📋 Tableau des demandes</button>
      <button type="button" class="demandes-vue-btn ${ui.vue === "stats" ? "active" : ""}" data-vue="stats">📊 Statistiques</button>
      ${permsUtilisateur().isEditor || mountedUser?.role === "direction" ? `<button type="button" class="demandes-vue-btn ${ui.vue === "parjour" ? "active" : ""}" data-vue="parjour">📅 Traitées par jour</button>` : ""}
      ${btnActions}
      ${permsUtilisateur().isEditor ? `<button type="button" class="demandes-vue-btn ${ui.vue === "prestataires" ? "active" : ""}" data-vue="prestataires">🏢 Prestataires</button>` : ""}
      ${(n => n ? `<button type="button" class="demandes-vue-btn ${ui.vue === "pause" ? "active" : ""}" data-vue="pause" title="Demandes en « Arbitrage budgétaire » : hors statistiques et compteurs">⏸️ En pause <span class="vue-badge" style="background:#8a8f98">${n}</span></button>` : "")((state.demandes || []).filter(d => estEnPause(d) && !d.lieeA && !estSupprimee(d)).length)}
      ${(n => n && permsUtilisateur().isEditor ? `<button type="button" class="demandes-vue-btn ${ui.vue === "supprimees" ? "active" : ""}" data-vue="supprimees" title="Demandes supprimées (erreurs) — restaurables">🗑 Supprimées <span class="vue-badge" style="background:#8a8f98">${n}</span></button>` : "")((state.demandes || []).filter(estSupprimee).length)}
    </div>`;
}

// ---- Onglet « 🗑 Supprimées » : erreurs supprimées par un superviseur ----
function renderSupprimees(container) {
  const l = (state.demandes || []).filter(estSupprimee).sort((a, b) => (b.supprimeeLe || 0) - (a.supprimeeLe || 0));
  container.innerHTML = `<div class="stack">${toggleVueHTML()}
    <div class="form-card" style="margin:0">
      <h3 style="margin:0 0 4px">🗑 Demandes supprimées</h3>
      <p class="hint" style="margin:0 0 12px">Retirées de toutes les listes, compteurs et statistiques. L'Excel ne les recrée pas. « ↩ Restaurer » les remet en place.</p>
      ${l.length ? `<div class="table-wrap"><table><thead><tr><th>N°</th><th>Site</th><th>Description</th><th>Supprimée</th><th>Motif</th><th></th></tr></thead><tbody>
        ${l.map(d => `<tr><td class="mono">${esc(d.numero || "—")}</td><td>${esc(d.site || "")}</td><td>${esc((d.descriptif || "").slice(0, 120))}</td><td>${new Date(d.supprimeeLe).toLocaleDateString("fr-FR")}${d.supprimeePar ? ` · ${esc(d.supprimeePar)}` : ""}</td><td>${esc(d.supprimeeMotif || "")}</td>
          <td><button type="button" class="nav-btn" data-restaurer-dem="${esc(d.id)}" style="white-space:nowrap;padding:6px 10px;font-size:12px">↩ Restaurer</button></td></tr>`).join("")}
      </tbody></table></div>` : `<p class="hint">Aucune demande supprimée.</p>`}
    </div></div>`;
  attacherToggleVue(container);
  container.querySelectorAll("[data-restaurer-dem]").forEach(b => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await updateDemande(b.dataset.restaurerDem, { supprimeeLe: null, supprimeePar: null, supprimeeMotif: null }); window.toast?.("✓ Demande restaurée"); }
    catch (e) { alert("Impossible : " + (e?.message || e)); b.disabled = false; }
  }));
}

// ---- Onglet « 📅 Traitées par jour » : nombre de demandes traitées, jour par jour et par technicien ----
// Traitée = réalisée ou annulée (y compris déclarée par le technicien et en attente de validation).
// Jour = date d'intervention (sinon date de déclaration / validation / statut). Technicien = « réalisé par ».
function renderParJour(container) {
  const isoJ = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const auj = new Date(); auj.setHours(12, 0, 0, 0);
  const per = ui.pjPeriode || "jour";
  let debut, fin = isoJ(auj);
  if (per === "jour") { debut = fin = ui.pjJour || fin; }
  else if (per === "dates") { debut = ui.pjDu || isoJ(new Date(auj.getTime() - 6 * 86400000)); fin = ui.pjAu || fin; if (fin < debut) [debut, fin] = [fin, debut]; }
  else if (per === "7" || per === "30") debut = isoJ(new Date(auj.getTime() - (Number(per) - 1) * 86400000));
  else { const [a, m] = (ui.pjMois || fin.slice(0, 7)).split("-").map(Number); debut = `${a}-${String(m).padStart(2, "0")}-01`; const f = isoJ(new Date(a, m, 0, 12)); if (f < fin) fin = f; }
  const enValid = (x) => String(x.statut || "").startsWith("Réalisé –") && x.validation !== "REFUSEE";
  const traitees = toutesLesLignes().filter(x => !x.lieeA && (x.statut === "Réalisé" || x.statut === "Annulé" || enValid(x))).map(x => ({
    ...x, jour: String(x.dateIntervention || x.declareLe || x.dateValidation || x.dateStatut || "").slice(0, 10),
    tech: x.declarePar || (x.categorieIntervenant && /externe/i.test(x.categorieIntervenant) ? "Entreprise extérieure" : "") || x.attribueANom || "Non renseigné",
    annulee: x.statut === "Annulé" || x.validation === "ANNULATION",
  })).filter(x => x.jour >= debut && x.jour <= fin);
  const parTech = new Map(); traitees.forEach(x => { if (!parTech.has(x.tech)) parTech.set(x.tech, []); parTech.get(x.tech).push(x); });
  const techs = [...parTech.keys()].sort((a, b) => parTech.get(b).length - parTech.get(a).length || a.localeCompare(b, "fr"));
  const COUL = ["#2563eb", "#16a34a", "#ea580c", "#9333ea", "#0891b2", "#db2777", "#65a30d", "#64748b"];
  const coul = (t) => COUL[techs.indexOf(t) % COUL.length];
  const jours = []; for (let d = new Date(debut + "T12:00"); isoJ(d) <= fin; d = new Date(d.getTime() + 86400000)) jours.push(isoJ(d));
  const ouvres = jours.filter(j => { const w = new Date(j + "T12:00").getDay(); return w && w !== 6; }).length || 1;
  const frJ = (j) => new Date(j + "T12:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  const frC = (j) => new Date(j + "T12:00").toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit" });
  const total = traitees.length, max = Math.max(1, ...techs.map(t => parTech.get(t).length));
  const filtre = ui.pjTech && parTech.has(ui.pjTech) ? ui.pjTech : null;
  const moisOpts = (() => { const o = []; for (let k = 0; k < 12; k++) { const d = new Date(auj.getFullYear(), auj.getMonth() - k, 1); o.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); } return o; })();
  const libPer = per === "jour" ? frJ(debut) : debut === fin ? frJ(debut) : `du ${frC(debut)} au ${frC(fin)}`;
  const urgCle = (u) => { const v = String(u || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); return v.startsWith("crit") ? "crit" : v.startsWith("urg") ? "urg" : v.includes("planif") ? "plan" : "norm"; };
  const URG_LIB = { crit: "Critique", urg: "Urgent", plan: "À planifier", norm: "Normal" };
  const puceUrg = (x) => { const k = urgCle(x.urgence); return `<span class="pj-urg ${k}">${k === "crit" ? "🔴" : k === "urg" ? "🟠" : k === "plan" ? "🔵" : "⚪"} ${URG_LIB[k]}</span>`; };
  const resumeUrg = (l) => ["crit", "urg"].map(k => { const n = l.filter(x => urgCle(x.urgence) === k).length; return n ? `<span class="pj-urg ${k}">${n} ${URG_LIB[k].toLowerCase()}${n > 1 ? "s" : ""}</span>` : ""; }).join("");
  const ligneDem = (x) => `<button type="button" class="pj-dem pj-dem-lien" data-pj-ouvrir="${esc(x.id)}" data-pj-site="${esc(x.site || "")}" title="Ouvrir la demande"><span class="dps-num">${esc(x.n)}</span>${puceUrg(x)}<span><b>${esc(x.site)}</b>${x.local ? ` · ${esc(x.local)}` : ""} — ${esc(String(x.descr || "").slice(0, 140))}<br><small>${x.annulee ? "✖ Annulée" : "✓ Réalisée"}${enValid(x) ? " · en attente de validation" : x.validePar ? ` · validée par ${esc(x.validePar)}` : ""}${per !== "jour" ? ` · ${frC(x.jour)}` : ""}</small></span><span class="pj-go">Ouvrir →</span></button>`;
  // Graphique par jour (plusieurs jours) : une colonne par jour, empilée par technicien.
  const maxJour = Math.max(1, ...jours.map(j => traitees.filter(x => x.jour === j).length));
  const graphe = jours.length > 1 ? `<div class="pj-graphe">${jours.map(j => { const l = traitees.filter(x => x.jour === j && (!filtre || x.tech === filtre)), w = new Date(j + "T12:00").getDay();
    return `<button type="button" class="pj-col ${!w || w === 6 ? "we" : ""}" data-pj-jour-col="${j}" title="${frJ(j)} : ${l.length} demande${l.length > 1 ? "s" : ""}"><span class="pj-col-n">${l.length || ""}</span><span class="pj-col-b">${techs.filter(t => !filtre || t === filtre).map(t => { const n = l.filter(x => x.tech === t).length; return n ? `<i style="height:${n / maxJour * 100}%;background:${coul(t)}"></i>` : ""; }).join("")}</span><span class="pj-col-j">${new Date(j + "T12:00").toLocaleDateString("fr-FR", { day: "2-digit" })}</span></button>`; }).join("")}</div>` : "";
  const affiches = techs.filter(t => !filtre || t === filtre);
  container.innerHTML = `<div class="stack">${toggleVueHTML()}
    <div class="form-card pj">
      <div class="pj-tete"><h3>📅 Demandes traitées</h3>
        <div class="pj-per">${[["jour", "Jour"], ["7", "7 jours"], ["30", "30 jours"], ["mois", "Mois"], ["dates", "Entre deux dates"]].map(([k, l]) => `<button type="button" class="nav-btn ${per === k ? "active" : ""}" data-pj-per="${k}">${l}</button>`).join("")}</div></div>
      <div class="pj-choix">
        ${per === "jour" ? `<button type="button" class="nav-btn" data-pj-dec="-1">‹</button><input type="date" data-pj-jour value="${debut}" max="${isoJ(auj)}"><button type="button" class="nav-btn" data-pj-dec="1" ${debut >= isoJ(auj) ? "disabled" : ""}>›</button>` : ""}
        ${per === "dates" ? `<label>du <input type="date" data-pj-du value="${debut}"></label><label>au <input type="date" data-pj-au value="${fin}"></label>` : ""}
        ${per === "mois" ? `<select data-pj-mois>${moisOpts.map(m => `<option value="${m}" ${(ui.pjMois || moisOpts[0]) === m ? "selected" : ""}>${new Date(m + "-15").toLocaleDateString("fr-FR", { month: "long", year: "numeric" })}</option>`).join("")}</select>` : ""}
      </div>
      <div class="pj-total"><b>${total}</b><span>demande${total > 1 ? "s" : ""} traitée${total > 1 ? "s" : ""}<br><small>${esc(libPer)}${jours.length > 1 ? ` · ${(total / ouvres).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} par jour ouvré` : ""}</small></span><span class="pj-total-urg">${resumeUrg(traitees)}</span></div>
      ${!total ? `<p class="hint">Aucune demande réalisée ou annulée sur cette période.</p>` : `
      <h4 class="pj-h">Par technicien${filtre ? ` <button type="button" class="pj-raz" data-pj-tech="">✕ voir tout le monde</button>` : ""}</h4>
      <div class="pj-barres">${techs.map(t => { const l = parTech.get(t), a = l.filter(x => x.annulee).length;
        return `<button type="button" class="pj-barre ${filtre === t ? "on" : ""} ${filtre && filtre !== t ? "off" : ""}" data-pj-tech="${esc(t)}"><span class="pj-nom"><i style="background:${coul(t)}"></i>${esc(t)}</span><span class="pj-piste"><span style="width:${l.length / max * 100}%;background:${coul(t)}"></span></span><b>${l.length}</b><small>${a ? `dont ${a} annulée${a > 1 ? "s" : ""}` : ""}${jours.length > 1 ? `${a ? " · " : ""}${(l.length / ouvres).toLocaleString("fr-FR", { maximumFractionDigits: 1 })}/jour` : ""}</small></button>`; }).join("")}</div>
      ${graphe ? `<h4 class="pj-h">Jour par jour <small>(touche une colonne pour voir ce jour-là)</small></h4>${graphe}` : ""}
      <h4 class="pj-h">Détail</h4>
      ${affiches.map(t => `<div class="pj-groupe"><div class="pj-groupe-t" style="--c:${coul(t)}"><b>${esc(t)}</b><span class="pj-groupe-d">${resumeUrg(parTech.get(t))}<span>${parTech.get(t).length}</span></span></div>${parTech.get(t).sort((a, b) => ["crit", "urg", "plan", "norm"].indexOf(urgCle(a.urgence)) - ["crit", "urg", "plan", "norm"].indexOf(urgCle(b.urgence)) || b.jour.localeCompare(a.jour)).map(ligneDem).join("")}</div>`).join("")}`}
    </div></div>`;
  attacherToggleVue(container);
  const re = () => render(container);
  container.querySelectorAll("[data-pj-per]").forEach(b => b.onclick = () => { ui.pjPeriode = b.dataset.pjPer; re(); });
  container.querySelector("[data-pj-mois]")?.addEventListener("change", (e) => { ui.pjMois = e.target.value; re(); });
  container.querySelector("[data-pj-jour]")?.addEventListener("change", (e) => { if (e.target.value) { ui.pjJour = e.target.value; re(); } });
  container.querySelectorAll("[data-pj-dec]").forEach(b => b.onclick = () => { const d = new Date(debut + "T12:00"); d.setDate(d.getDate() + Number(b.dataset.pjDec)); ui.pjJour = isoJ(d); re(); });
  container.querySelector("[data-pj-du]")?.addEventListener("change", (e) => { if (e.target.value) { ui.pjDu = e.target.value; ui.pjAu = ui.pjAu || fin; re(); } });
  container.querySelector("[data-pj-au]")?.addEventListener("change", (e) => { if (e.target.value) { ui.pjAu = e.target.value; ui.pjDu = ui.pjDu || debut; re(); } });
  container.querySelectorAll("[data-pj-tech]").forEach(b => b.onclick = () => { ui.pjTech = b.dataset.pjTech && ui.pjTech !== b.dataset.pjTech ? b.dataset.pjTech : ""; re(); });
  container.querySelectorAll("[data-pj-jour-col]").forEach(b => b.onclick = () => { ui.pjPeriode = "jour"; ui.pjJour = b.dataset.pjJourCol; re(); });
  // Une demande de la liste → sa fiche ; « ← Retour » revient sur cette liste.
  container.querySelectorAll("[data-pj-ouvrir]").forEach(b => b.onclick = () => {
    ui.retourParJour = { y: window.scrollY };
    ouvrirDemandeSeule(b.dataset.pjOuvrir, b.dataset.pjSite); ui.vue = "sites"; ui.vueChoisie = true; render(container);
    container.scrollIntoView({ block: "start" });
  });
  if (!document.getElementById("pj-lien-style")) document.head.insertAdjacentHTML("beforeend", `<style id="pj-lien-style">.pj-dem-lien{width:100%;text-align:left;font:inherit;color:inherit;background:none;border:0;border-radius:8px;cursor:pointer;align-items:center}.pj-dem-lien:hover{background:rgba(42,157,143,.10)}.pj-go{margin-left:auto;white-space:nowrap;color:var(--teal,#2a9d8f);font-weight:700;font-size:12px;padding-left:8px}</style>`);
}

// ---- Onglet « ⏸️ En pause » : demandes en « Arbitrage budgétaire » ----
// Elles sortent des statistiques, compteurs et listes ; on peut les
// remettre en service d'un clic (statut « Pris en compte », reporté dans l'Excel).
function renderEnPause(container) {
  const perms = permsUtilisateur();
  const l = toutesLesLignes(true).filter(x => estEnPause(x) && !x.lieeA).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  container.innerHTML = `<div class="stack">${toggleVueHTML()}
    <div class="form-card" style="margin:0">
      <h3 style="margin:0 0 4px">⏸️ Demandes en pause — Arbitrage budgétaire</h3>
      <p class="hint" style="margin:0 0 12px">Elles ne comptent ni dans les statistiques, ni dans les compteurs « à traiter ». ${perms.isEditor ? "« ▶ Remettre en service » les repasse en « Pris en compte » (l'Excel est mis à jour)." : ""}</p>
      ${l.length ? `<div class="table-wrap"><table><thead><tr><th>N°</th><th>Date</th><th>Site</th><th>Local</th><th>Description</th><th>Urgence</th>${perms.isEditor ? "<th></th>" : ""}</tr></thead><tbody>
        ${l.map(x => `<tr><td class="mono">${esc(x.n)}</td><td>${x.date ? esc(new Date(x.date).toLocaleDateString("fr-FR")) : "—"}</td><td>${esc(x.site)}</td><td>${esc(x.local || "")}</td><td>${esc(x.descr || "")}</td><td>${esc(x.urgence || "")}</td>
          ${perms.isEditor ? `<td><button type="button" class="add-btn" data-reprendre="${esc(x.id)}" style="white-space:nowrap;padding:6px 10px;font-size:12px">▶ Remettre en service</button></td>` : ""}</tr>`).join("")}
      </tbody></table></div>` : `<p class="hint">Aucune demande en pause.</p>`}
    </div></div>`;
  attacherToggleVue(container);
  container.querySelectorAll("[data-reprendre]").forEach(b => b.addEventListener("click", async () => {
    b.disabled = true; b.textContent = "⏳…";
    try { await updateDemande(b.dataset.reprendre, { statut: "Pris en compte", dateStatut: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10) }); planifierDepotAuto(); window.toast?.("✓ Demande remise en service"); }
    catch (e) { alert("Impossible : " + (e?.message || e)); b.disabled = false; b.textContent = "▶ Remettre en service"; }
  }));
}

function attacherToggleVue(container) {
  container.querySelectorAll("[data-vue]").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.dataset.vue === "sites") resetVueSites(); // « Par site » ramène toujours à la liste des sites
      ui.vue = btn.dataset.vue; ui.vueChoisie = true; ui.retourActions = false; ui.retourTableau = null; ui.retourParJour = null;
      if (ui.vue === "stats") ui.moisOuvert = null;
      render(container);
    });
  });
}

// ---- Vue "Tableau" : liste individuelle filtrable, pour traiter le fichier ----

// Ramène un document Firestore `demandes` (noms de champs complets) vers
// la forme compacte utilisée par l'affichage du tableau.
function ligneDepuisDoc(d) {
  return {
    id: d.id, n: d.numero || "—", date: d.dateDemande || null, site: d.site || "Non renseigné",
    association: d.association || "Autres", type: d.type || "", descr: d.descriptifCorrige || d.descriptif || "", descrOrigine: d.descriptif || "", descrCorrigePar: d.descrCorrigePar || "", localOrigine: d.local || "", localCorrige: d.localCorrige != null,
    urgence: d.urgenceCorrigee || d.urgence || "Non renseignée", urgenceDemandee: d.urgence || "Non renseignée", urgenceCorrigee: d.urgenceCorrigee || "", urgenceCorrigeePar: d.urgenceCorrigeePar || "", statut: d.statut || "Non renseigné",
    intervenant: d.intervenant && d.intervenant !== d.categorieIntervenant ? d.intervenant : "", commentaireTech: d.commentaireTech || "",
    dateIntervention: d.dateIntervention || "", dateStatut: d.dateStatut || "", contact: d.contact || "", categorieIntervenant: d.categorieIntervenant || "",
    local: (d.localCorrige != null ? d.localCorrige : d.local) || "", demandeur: d.demandeur || "", logementOccupe: d.logementOccupe || "",
    declarePar: d.declarePar || "", declareLe: d.declareLe || "", validePar: d.validePar || "", dateValidation: d.dateValidation || "", validation: d.validation || "", refusPar: d.refusPar || "", refusLe: d.refusLe || "", refusMotif: d.refusMotif || "",
    importeMs: d.importeLe?.toMillis ? d.importeLe.toMillis() : (d.importeLe?.seconds ? d.importeLe.seconds * 1000 : 0),
    lieeA: d.lieeA || "", lieeANumero: d.lieeANumero || "", mailsEnvoyes: Array.isArray(d.mailsEnvoyes) ? d.mailsEnvoyes : [],
    commentaireTechPar: d.commentaireTechPar || "", commentaireTechLe: d.commentaireTechLe || "", commentaireMajMs: d.commentaireMajMs || 0, commentaireMajPar: d.commentaireMajPar || "", versionPrecedente: d.versionPrecedente || null,
    actionPour: d.actionPour || "", actionPourNom: d.actionPourNom || "", actionTexte: d.actionTexte || "", actionEcheance: d.actionEcheance || "",
    actionPar: d.actionPar || "", actionParUid: d.actionParUid || "", actionFil: Array.isArray(d.actionFil) ? d.actionFil : [], actionReponseNonLue: !!d.actionReponseNonLue, actionLe: d.actionLe || "", actionFaiteLe: d.actionFaiteLe || "", actionFaitePar: d.actionFaitePar || "",
    actionImmediate: !!d.actionImmediate,
    notePresta: d.notePresta || "", notePrestaLe: d.notePrestaLe || "",
    attribueA: d.attribueA || "", attribueANom: d.attribueANom || "", attribueLe: d.attribueLe || "", attribuePar: d.attribuePar || "",
    categoriePanne: d.categoriePanne || "",
    nbPhotos: d.nbPhotos || 0,
  };
}

// Même site écrit différemment dans le fichier (« Lycée » / « lycée », « Siège » /
// « siège ») : regroupé sous l'orthographe la plus fréquente ; association
// manquante (« Autres ») reprise des autres demandes du même site.
// Sans les demandes en pause (« Arbitrage budgétaire ») : elles ne comptent
// nulle part, sauf dans l'onglet « ⏸️ En pause ».
function toutesLesLignes(avecPause = false, avecSupprimees = false) {
  const lignes = (state.demandes || []).filter(d => (avecPause || !estEnPause(d)) && (avecSupprimees || !estSupprimee(d))).map(ligneDepuisDoc);
  // Clé sans accents, majuscules, espaces ni ponctuation : « RS- Le Mail » = « RS - Le Mail ».
  const cle = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const orth = new Map(), assoc = new Map();
  lignes.forEach(l => {
    const k = cle(l.site); if (!orth.has(k)) orth.set(k, {}); const o = orth.get(k); o[l.site] = (o[l.site] || 0) + 1;
    if (l.association && l.association !== "Autres") { if (!assoc.has(k)) assoc.set(k, {}); const a = assoc.get(k); a[l.association] = (a[l.association] || 0) + 1; }
  });
  const meilleur = (o) => Object.entries(o || {}).sort((a, b) => b[1] - a[1] || (/^\p{Lu}/u.test(b[0]) ? 1 : 0) - (/^\p{Lu}/u.test(a[0]) ? 1 : 0))[0]?.[0];
  lignes.forEach(l => {
    const k = cle(l.site);
    const s = meilleur(orth.get(k)); if (s) l.site = s;
    if ((!l.association || l.association === "Autres") && assoc.has(k)) l.association = meilleur(assoc.get(k));
  });
  return lignes;
}

function lignesFiltrees() {
  return toutesLesLignes().filter(l => {
    if (l.lieeA && !ui.voirDoublons) return false;
    if (ui.filtreStatut === "a-traiter" ? STATUTS_TRAITES.includes(l.statut) : (ui.filtreStatut && ui.filtreStatut !== "tous" && l.statut !== ui.filtreStatut)) return false;
    if (ui.filtreUrgence === "__urg" ? !["Urgent", "Critique"].includes(l.urgence) : (ui.filtreUrgence && l.urgence !== ui.filtreUrgence)) return false;
    if (ui.filtreSites.length > 0 && !ui.filtreSites.includes(l.site)) return false;
    if (ui.filtreAssociation && l.association !== ui.filtreAssociation) return false;
    if (ui.recherche) {
      const sa = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const cp = (x) => sa(x).replace(/[\s\-_.\/]+/g, "");
      const q = sa(ui.recherche.trim()), qc = cp(q);
      const hay = `${l.n} ${l.site} ${l.local} ${l.descr} ${l.type} ${l.intervenant} ${l.demandeur} ${l.commentaireTech || ""}`;
      if (!sa(hay).includes(q) && !(qc.length >= 2 && cp(hay).includes(qc))) return false;
    }
    return true;
  }).sort((a, b) => {
    const ou = (ORDRE_URGENCE[a.urgence] ?? 9) - (ORDRE_URGENCE[b.urgence] ?? 9);
    if (ou !== 0) return ou;
    return (b.date || "").localeCompare(a.date || "");
  });
}

function badgeStatut(statut) {
  const couleur = statut === "Réalisé" ? "var(--teal)" : statut === "Annulé" ? "var(--red)" : "var(--gold)";
  return `<span class="tag" style="background:color-mix(in srgb, ${couleur} 18%, transparent);color:${couleur};border-color:color-mix(in srgb, ${couleur} 40%, transparent)">${esc(statut)}</span>`;
}

function badgeUrgence(urgence) {
  const couleur = COULEUR_URGENCE[urgence] || "var(--text-dim)";
  const icone = urgence === "Critique" ? "🔴" : urgence === "Urgent" ? "🟠" : urgence === "À planifier" ? "🗓️" : urgence === "Normal" ? "🟢" : "⚪";
  return `<span class="tag" style="background:color-mix(in srgb, ${couleur} 18%, transparent);color:${couleur};border-color:color-mix(in srgb, ${couleur} 40%, transparent)">${icone} ${esc(urgence)}</span>`;
}

function selectHTML(id, label, options, valeur) {
  return `
    <label class="demandes-filtre">
      <span>${esc(label)}</span>
      <select id="${id}">
        <option value="">Tous</option>
        ${options.map(o => `<option value="${esc(o)}" ${o === valeur ? "selected" : ""}>${esc(o)}</option>`).join("")}
      </select>
    </label>`;
}

function statutSelectHTML(id, valeur) {
  return `<select class="demandes-cell-select" id="${id}">
    ${[...new Set([...DEMANDES_SEED.statuts, "Réalisé – à valider", valeur].filter(Boolean))].map(s => `<option value="${esc(s)}" ${s === valeur ? "selected" : ""}>${esc(s)}</option>`).join("")}
  </select>`;
}

// Multi-sélection de sites : un <select multiple> natif (Ctrl/Cmd+clic ou
// glisser pour cocher plusieurs sites à la fois) — pour qu'un technicien
// qui tourne sur 2-3 sites voie tout d'un coup, pas un site à la fois.
function siteMultiSelectHTML(sites, selectionnes) {
  return `
    <label class="demandes-filtre demandes-filtre-sites">
      <span>Site(s)</span>
      <select id="demandes-f-sites" multiple size="4">
        ${sites.map(s => `<option value="${esc(s)}" ${selectionnes.includes(s) ? "selected" : ""}>${esc(s)}</option>`).join("")}
      </select>
    </label>`;
}

function renderTableau(container) {
  const perms = permsUtilisateur();

  if (state.demandes === null) {
    container.innerHTML = `<div class="stack">${toggleVueHTML()}<div class="hint">Chargement des demandes…</div></div>`;
    attacherToggleVue(container);
    return;
  }

  if (state.demandes.length === 0) {
    container.innerHTML = `
      <div class="stack">
        ${toggleVueHTML()}
        <div class="demandes-source-note">
          Aucune demande importée pour l'instant. ${perms.isEditor
            ? `Clique pour charger les demandes du fichier Excel <b>${esc(DEMANDES_SEED_NOM)}</b> dans l'appli (un seul import nécessaire, sans risque de doublon en cas de reclic).`
            : "Demande à un responsable de faire l'import initial depuis le fichier Excel."}
        </div>
        ${perms.isEditor ? `<button type="button" class="demandes-vue-btn" id="demandes-importer">⬆️ Importer les demandes du fichier Excel</button>` : ""}
      </div>`;
    attacherToggleVue(container);
    if (perms.isEditor) {
      document.getElementById("demandes-importer").addEventListener("click", async (e) => {
        e.target.disabled = true; e.target.textContent = "Import en cours…";
        try {
          const n = await importerDemandes(seedLignes());
          e.target.textContent = `${n} demandes importées ✓`;
        } catch (err) {
          console.error("importerDemandes:", err);
          e.target.disabled = false; e.target.textContent = "⬆️ Importer les demandes du fichier Excel (échec, réessayer)";
        }
      });
    }
    return;
  }

  const lignes = lignesFiltrees();
  const total = state.demandes.filter(d => !estEnPause(d) && !estSupprimee(d)).length;
  // Même calcul que le compteur du bandeau : sans les doublons reliés ni les « à valider ».
  const aTraiterTotal = toutesLesLignes().filter(l => !l.lieeA && !STATUTS_TRAITES.includes(l.statut) && l.statut !== "Réalisé – à valider").length;

  container.innerHTML = `
    <div class="stack">
      <div class="demandes-source-note">
        📥 Demandes importées depuis le fichier Excel <b>${esc(DEMANDES_SEED_NOM)}</b>${perms.peutTraiter ? " — change le statut ou l'intervenant directement dans le tableau, ça s'enregistre tout de suite." : "."}
        ${perms.isEditor ? `<div class="dsp-synchro"><button type="button" class="dsp-btn" id="demandes-recuperer-sp">📥 Récupérer les demandes du fichier</button><button type="button" class="dsp-btn" id="demandes-deposer-sp">📤 Envoyer les mises à jour vers le fichier</button><button type="button" class="dsp-btn" id="demandes-doublons-decalage" title="Recaler l'appli sur le fichier Excel par le contenu (N° décalés, copies en double)">🚑 Doublons du décalage</button><button type="button" class="dsp-btn dsp-btn-clair" id="demandes-doublons-import" title="Regrouper les demandes importées deux fois">🧹 Doublons d'import</button>${perms.isSuperAdmin ? `<button type="button" class="dsp-btn dsp-btn-clair" id="demandes-tatouage" title="Écrire l'identifiant de chaque demande dans la colonne « ${ENTETE_ID} » du fichier Excel (aperçu avant écriture)">🏷️ ID appli</button>` : ""}<span id="demandes-suspendu"></span><button type="button" class="dsp-btn dsp-btn-clair" id="demandes-comparer" title="Contrôle de cohérence entre l'appli et le fichier Excel (ne modifie rien)">🔍 Comparer avec le fichier</button><button type="button" class="dsp-btn dsp-btn-clair" id="demandes-reparer" title="Remettre les commentaires et actions sur la bonne demande (N° en double)">🩹 Réparer les suivis mélangés</button><span id="demandes-synchro-statut" class="dsp-statut">${messageSynchro}</span></div>` : ""}
      </div>

      ${toggleVueHTML()}

      <div class="demandes-tiles" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
        <div class="demandes-tile"><div class="demandes-tile-label">À traiter</div><div class="demandes-tile-value" style="color:var(--gold)">${aTraiterTotal}</div></div>
        <div class="demandes-tile"><div class="demandes-tile-label">Affichées (filtres)</div><div class="demandes-tile-value">${lignes.length}</div></div>
        <div class="demandes-tile"><div class="demandes-tile-label">Total importé</div><div class="demandes-tile-value" style="color:var(--text-dim)">${total}</div></div>
      </div>

      <div class="form-card demandes-filtres">
        <label class="demandes-filtre" style="flex-direction:row;align-items:center;gap:6px;align-self:end"><input type="checkbox" id="demandes-voir-doublons" ${ui.voirDoublons ? "checked" : ""}> <span>Afficher les doublons reliés 🔗</span></label>
        <label class="demandes-filtre demandes-filtre-recherche">
          <span>🔎 Recherche</span>
          <input type="text" id="demandes-recherche" placeholder="N°, site, logement, description, intervenant…" value="${esc(ui.recherche)}">
        </label>
        <label class="demandes-filtre">
          <span>Statut</span>
          <select id="demandes-f-statut">
            <option value="a-traiter" ${ui.filtreStatut === "a-traiter" ? "selected" : ""}>À traiter (non réalisé/annulé)</option>
            <option value="tous" ${ui.filtreStatut === "tous" ? "selected" : ""}>Tous les statuts</option>
            ${DEMANDES_SEED.statuts.map(s => `<option value="${esc(s)}" ${ui.filtreStatut === s ? "selected" : ""}>${esc(s)}</option>`).join("")}
          </select>
        </label>
        ${selectHTML("demandes-f-urgence", "Urgence", DEMANDES_SEED.urgences, ui.filtreUrgence).replace('<option value="">Tous</option>', `<option value="">Tous</option><option value="__urg" ${ui.filtreUrgence === "__urg" ? "selected" : ""}>Urgentes + critiques</option>`)}
        ${selectHTML("demandes-f-association", "Association", DEMANDES_SEED.assocs, ui.filtreAssociation)}
        ${siteMultiSelectHTML([...DEMANDES_SEED.sites].sort(), ui.filtreSites)}
        <button type="button" class="demandes-reset-btn" id="demandes-reset-filtres">✕ Réinitialiser</button>
      </div>
      ${ui.filtreSites.length > 0 ? `<p class="hint">Sites sélectionnés : ${ui.filtreSites.map(esc).join(", ")}</p>` : ""}

      <div class="demandes-table-wrap">
        <table class="demandes-table">
          <thead>
            <tr class="demandes-groupes">
              <th colspan="2">Identification</th><th colspan="3">Demande</th><th>Priorité</th><th colspan="3" class="g-trait">Traitement</th><th colspan="3" class="g-avanc">Avancement</th>
            </tr>
            <tr>
              <th>N°</th><th>Date</th><th>Site</th><th>Association</th><th>Description</th><th>Urgence</th><th class="g-trait">Intervenant</th><th class="g-trait">Contact / Entreprise</th><th class="g-trait">Date d'intervention</th><th class="g-avanc">Statut</th><th class="g-avanc">Date statut</th><th class="g-avanc">Commentaire intervenant</th>
            </tr>
          </thead>
          <tbody>
            ${lignes.length === 0 ? `<tr><td colspan="12" class="demandes-table-empty">Aucune demande ne correspond à ces filtres.</td></tr>` : lignes.map(l => `
              <tr data-id="${esc(l.id)}">
                <td class="mono"><button type="button" class="dem-ouvrir-ticket" data-ouvrir-ticket="${esc(l.id)}" data-ouvrir-site="${esc(l.site)}" title="Ouvrir la fiche de la demande">${esc(l.n) || "—"} ↗</button>${l.actionPour && l.actionTexte && !l.actionFaiteLe ? `<br><small class="badge-action ${l.actionImmediate ? "imm" : ""}" title="${esc(l.actionTexte)}">${l.actionImmediate ? "🚨" : "📌"} ${esc(l.actionPourNom || "")}</small>` : ""}${l.lieeANumero ? `<br><small class="badge-lien">🔗 doublon de ${esc(l.lieeANumero)}</small>` : ""}${(n => n ? `<br><small class="badge-lien">🔗 +${n} doublon${n > 1 ? "s" : ""}</small>` : "")((state.demandes || []).filter(d => d.lieeA === l.id).length)}</td>
                <td class="mono">${fmtDateFR(l.date)}</td>
                <td>${esc(l.site)}</td>
                <td>${esc(l.association)}</td>
                <td class="demandes-table-descr" title="${esc(l.descr)}${l.type ? " — " + esc(l.type) : ""}${l.commentaireTech ? " — Note : " + esc(l.commentaireTech) : ""}">${l.local ? `<small class="dps-local" style="display:inline-block;margin-bottom:2px">📍 ${esc(l.local)}</small><br>` : ""}${esc(l.descr) || "<span class=\"text-dim\">—</span>"}${l.commentaireTech ? ` <span class="demandes-note-flag" title="${esc(l.commentaireTech)}">📝</span>` : ""}</td>
                <td>${badgeUrgence(l.urgence)}</td>
                <td>${perms.isEditor ? `<select class="demandes-cell-input demandes-input-categorie" aria-label="Intervenant">${["", "Interne SG", "Externe SG", "Interne site", "Externe site"].map(o => `<option value="${o}" ${o === (l.categorieIntervenant || "") ? "selected" : ""}>${o || "—"}</option>`).join("")}${l.categorieIntervenant && !["Interne SG", "Externe SG", "Interne site", "Externe site"].includes(l.categorieIntervenant) ? `<option selected>${esc(l.categorieIntervenant)}</option>` : ""}</select>` : (esc(l.categorieIntervenant) || "<span class=\"text-dim\">—</span>")}</td>
                <td>${perms.isEditor ? `<input type="text" class="demandes-cell-input demandes-input-intervenant" id="interv-${esc(l.id)}" value="${esc(l.intervenant)}" placeholder="—">` : (esc(l.intervenant) || "<span class=\"text-dim\">—</span>")}</td>
                <td>${perms.peutTraiter ? `<input type="date" class="demandes-cell-input demandes-input-date-interv" id="dateinterv-${esc(l.id)}" value="${esc(l.dateIntervention)}">` : (fmtDateFR(l.dateIntervention) === "—" ? "<span class=\"text-dim\">—</span>" : fmtDateFR(l.dateIntervention))}</td>
                <td>${perms.peutTraiter ? statutSelectHTML(`statut-${esc(l.id)}`, l.statut) : badgeStatut(l.statut)}</td>
                <td>${perms.isEditor ? `<input type="date" class="demandes-cell-input demandes-input-date-statut" value="${esc(l.dateStatut || "")}">` : (fmtDateFR(l.dateStatut) === "—" ? "<span class=\"text-dim\">—</span>" : fmtDateFR(l.dateStatut))}</td>
                <td class="demandes-td-comment">${perms.peutTraiter ? `<textarea class="demandes-cell-input demandes-input-comment" rows="2" placeholder="—">${esc(l.commentaireTech || "")}</textarea>${l.commentaireTech && l.commentaireTechPar ? `<small class="dps-com-auteur">✍️ ${esc(l.commentaireTechPar)}</small>` : ""}` : (esc(l.commentaireTech) ? esc(l.commentaireTech) + (l.commentaireTechPar ? ` <small class="dps-com-auteur">— ${esc(l.commentaireTechPar)}</small>` : "") : "<span class=\"text-dim\">—</span>")}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      ${perms.peutTraiter ? `<p class="hint">Astuce : clique sur 📝 ou passe la souris sur une description pour voir la note technicien laissée dessus. Renseigne la "Date interv." quand tu interviens réellement, ça sert pour les statistiques de délai. Pour ajouter une note, ouvre la demande — pas encore possible depuis cet écran, dis-moi si tu en as besoin.</p>` : ""}
    </div>
  `;

  attacherToggleVue(container);
  // N° de la demande → ouvre sa fiche (ticket) ; « ← Retour » revient au tableau.
  container.querySelectorAll("[data-ouvrir-ticket]").forEach(b => b.onclick = () => {
    ui.retourTableau = { filtreStatut: ui.filtreStatut, filtreUrgence: ui.filtreUrgence, filtreSites: [...(ui.filtreSites || [])], filtreAssociation: ui.filtreAssociation, recherche: ui.recherche, y: window.scrollY };
    ouvrirDemandeSeule(b.dataset.ouvrirTicket, b.dataset.ouvrirSite); ui.vue = "sites"; ui.vueChoisie = true; render(container);
    container.scrollIntoView({ block: "start" });
  });
  if (!document.getElementById("dem-ouvrir-ticket-style")) document.head.insertAdjacentHTML("beforeend", `<style id="dem-ouvrir-ticket-style">.dem-ouvrir-ticket{background:none;border:0;padding:2px 0;font:inherit;color:var(--teal,#2a9d8f);font-weight:700;text-decoration:underline;cursor:pointer;white-space:nowrap}</style>`);
  document.getElementById("demandes-voir-doublons")?.addEventListener("change", e => { ui.voirDoublons = e.target.checked; render(container); });
  document.getElementById("demandes-recherche").addEventListener("input", e => {
    ui.recherche = e.target.value;
    const curseur = e.target.selectionStart;
    render(container);
    // innerHTML a recréé le champ : on lui redonne le focus + la position du curseur
    // pour que la frappe reste fluide (sinon un seul caractère à la fois).
    const champ = document.getElementById("demandes-recherche");
    if (champ) { champ.focus(); champ.setSelectionRange(curseur, curseur); }
  });
  document.getElementById("demandes-f-statut").addEventListener("change", e => { ui.filtreStatut = e.target.value; render(container); });
  document.getElementById("demandes-f-urgence").addEventListener("change", e => { ui.filtreUrgence = e.target.value; render(container); });
  document.getElementById("demandes-f-association").addEventListener("change", e => { ui.filtreAssociation = e.target.value; render(container); });
  document.getElementById("demandes-f-sites").addEventListener("change", e => {
    ui.filtreSites = Array.from(e.target.selectedOptions).map(o => o.value);
    render(container);
  });
  document.getElementById("demandes-reset-filtres").addEventListener("click", () => {
    ui.filtreStatut = "a-traiter"; ui.filtreUrgence = ""; ui.filtreSites = []; ui.filtreAssociation = ""; ui.recherche = "";
    render(container);
  });

  const stSp = document.getElementById("demandes-synchro-statut");
  const msg = (html) => { messageSynchro = html; const el = document.getElementById("demandes-synchro-statut"); if (el) el.innerHTML = html; };
  const fmtQuand = (ms) => new Date(ms).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  if (stSp && !stSp.textContent) lireDerniereSynchro().then(d => {
    if (!d || stSp.textContent) return;
    stSp.textContent = [d.derniereLecture && `Dernière lecture : ${fmtQuand(d.derniereLecture)}`, d.dernierDepot && `Dernier envoi : ${fmtQuand(d.dernierDepot)}`].filter(Boolean).join(" · ");
  });
  const erreurSp = (err) => `<span style="color:var(--red)">❌ ${esc(err?.message || String(err))}</span>`;
  document.getElementById("demandes-recuperer-sp")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      const toutes = await toutesLesDemandesPourOutil();
      let r = await recupererDepuisCopie(toutes, { onProgress: (t) => msg(esc(t)) });
      if (r?.suspendu) {
        const t = `⚠️ ${r.total} ligne(s) du fichier ont un N° qui ne correspond plus à la même demande (N° décalés dans l'Excel ?).\n\n${r.exemples.join("\n")}\n\nRien n'a été importé. Importer QUAND MÊME (risque de doublons) ?`;
        if (!confirm(t)) { msg(`⛔ Import annulé : ${r.total} N° décalé(s) dans le fichier. Vérifie l'Excel d'abord.`); return; }
        r = await recupererDepuisCopie(toutes, { forcer: true, onProgress: (x) => msg(esc(x)) });
      }
      msg(`✓ ${r.nouvelles} nouvelle(s) demande(s), ${r.misesAJour} mise(s) à jour depuis le fichier (${r.total} lignes lues).`);
    } catch (err) { console.error("Récupération demandes :", err); msg(erreurSp(err)); }
    finally { e.target.disabled = false; }
  });
  document.getElementById("demandes-comparer")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      msg("⏳ Comparaison avec le fichier (lecture seule)…");
      const r = await comparerAvecFichier(await toutesLesDemandesPourOutil(), { onProgress: (t) => msg("⏳ " + esc(t)) });
      if (!r) { msg(""); return; }
      msg(`🔍 Fichier : ${r.total} lignes · appli : ${r.totalApp} demandes · ${r.manquantes.length} absente(s) de l'appli · ${r.statutDiff.length} statut(s) différent(s)${r.colonneId ? ` · 🏷️ ${r.tatouees} ligne(s) avec ID appli` : ""}.`);
      ouvrirComparaison(r);
    } catch (err) { console.error("Comparaison :", err); msg(erreurSp(err)); }
    finally { e.target.disabled = false; }
  });
  document.getElementById("demandes-reparer")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      // 1) Aperçu uniquement : RIEN n'est modifié tant que tu n'as pas validé.
      msg("⏳ Lecture des demandes et du fichier (aperçu, rien n'est modifié)…");
      const toutes = await toutesLesDemandesPourOutil();
      const sim = await recupererDepuisCopie(toutes, { simulation: true, onProgress: (t) => msg("⏳ " + esc(t)) });
      const aRecreer = (sim?.nouvelles || []);
      const { analyserMelanges, echangerSuivi } = await import("./demandes-reparation.js");
      const { propositions, aVerifier } = analyserMelanges([...toutes, ...aRecreer.map((n, i) => ({ id: `sim-${i}`, ...n }))]);
      msg(`🩹 Aperçu prêt : ${aRecreer.length} demande(s) à recréer, ${propositions.length} suivi(s) à remettre en place.`);
      ouvrirReparation({ propositions, aVerifier, aRecreer }, async (choisies) => {
        // 2) Sauvegarde téléchargée AVANT toute modification.
        sauvegarderDemandes(toutes);
        if (aRecreer.length) { msg("⏳ Recréation des demandes perdues…"); await recupererDepuisCopie(toutes, { onProgress: (t) => msg("⏳ " + esc(t)) }); }
        const apres = aRecreer.length ? await toutesLesDemandesPourOutil() : toutes;
        const vrai = (d) => !String(d.id).startsWith("sim-") ? apres.find(x => x.id === d.id)
          : apres.find(x => x.numero === d.numero && (x.site || "") === (d.site || "") && (x.descriptif || "") === (d.descriptif || ""));
        const faits = []; let n = 0;
        for (const p of choisies) {
          const a = vrai(p.a), b = vrai(p.b); if (!a || !b) continue;
          try { await echangerSuivi(a, b, async (id, champs) => { await updateDemande(id, champs); }); faits.push([a.id, b.id]); n++; } catch (err) { console.error("Réparation", a.numero, err); }
        }
        try { localStorage.setItem("smm-reparation-derniere", JSON.stringify({ le: Date.now(), paires: faits })); } catch { /* */ }
        planifierDepotAuto();
        msg(`✓ ${n} suivi(s) remis sur la bonne demande${aRecreer.length ? `, ${aRecreer.length} demande(s) recréée(s)` : ""}. Sauvegarde téléchargée · annulation possible depuis le même bouton.`);
      }, async () => {
        // Annuler la dernière réparation : on ré-échange les mêmes paires.
        const der = JSON.parse(localStorage.getItem("smm-reparation-derniere") || "null"); if (!der?.paires?.length) return;
        const actuelles = await toutesLesDemandesPourOutil(); let n = 0;
        for (const [ia, ib] of der.paires) { const a = actuelles.find(x => x.id === ia), b = actuelles.find(x => x.id === ib); if (a && b) { await echangerSuivi(a, b, async (id, champs) => { await updateDemande(id, champs); }); n++; } }
        localStorage.removeItem("smm-reparation-derniere"); planifierDepotAuto();
        msg(`↩ Réparation annulée (${n} échange(s) défait(s)).`);
      });
    } catch (err) { console.error("Réparation :", err); msg(erreurSp(err)); }
    finally { e.target.disabled = false; }
  });
  // Synchro auto suspendue (N° décalés) : bandeau + bouton pour relancer.
  const elSusp = document.getElementById("demandes-suspendu");
  if (elSusp) lireDerniereSynchro().then(d => {
    const su = d?.suspendu; if (!su || !document.contains(elSusp)) return;
    elSusp.innerHTML = `<div style="margin-top:8px;padding:10px;border-radius:8px;background:var(--red);color:#fff;font-size:13px">⛔ <b>Synchro auto avec l'Excel suspendue</b> le ${fmtQuand(su.le)} : ${su.total} N° décalé(s) (${su.conflits} N° déjà pris, ${su.descrChanges} descriptif(s) qui changent). Rien n'est importé ni envoyé au fichier.<br><small>${(su.exemples || []).map(esc).join("<br>")}</small><br><button type="button" class="dsp-btn" id="demandes-reprendre" style="margin-top:6px">▶ Reprendre la synchro (Excel vérifié)</button></div>`;
    document.getElementById("demandes-reprendre")?.addEventListener("click", async () => {
      if (!confirm("Le fichier Excel a été vérifié / corrigé ? La synchro automatique reprend (import + envoi).")) return;
      await reprendreSynchro(); elSusp.innerHTML = ""; msg("▶ Synchro automatique relancée.");
    });
  });
  document.getElementById("demandes-doublons-decalage")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      msg("⏳ Lecture du fichier Excel et des demandes (aperçu, rien n'est modifié)…");
      const fichier = await lireFichierDemandes(); if (!fichier) { msg(""); return; }
      const toutes = await toutesLesDemandesPourOutil();
      const r = recalerSurFichier(fichier, toutes);
      const aTraiter = (d) => !["Réalisé", "Annulé", "Réalisé – à valider"].includes(d.statut);
      msg(`🚑 Aperçu : ${r.renumeros.length} N° à recaler, ${r.etiquettes.length} étiquette(s) à corriger, ${r.liens.length} doublon(s) à relier (${r.liens.filter(l => aTraiter(l.doublon)).length} « à traiter »), ${r.orphelines.length} à vérifier.`);
      const court = (t, n = 55) => { t = String(t || ""); return t.length > n ? t.slice(0, n) + "…" : t; };
      const m = document.createElement("div"); m.className = "ndm-fond";
      m.innerHTML = `<div class="ndm" style="max-width:760px;max-height:88vh;overflow:auto">
        <div class="ndm-tete"><h3>🚑 Recaler l'appli sur le fichier Excel — aperçu</h3><button type="button" class="ndm-x" data-x>✕</button></div>
        <p class="hint">🔒 Rien n'est modifié tant que tu n'as pas validé. Une sauvegarde complète est téléchargée avant. Le rapprochement se fait sur le <b>contenu</b> (site + descriptif + local), pas sur le N°.</p>
        ${r.revenantes.length ? `<p class="hint" style="margin:6px 0">♻️ Dont <b>${r.revenantes.length} demande(s) revenue(s)</b> alors que la même était déjà réalisée/annulée — elles seront reliées à la demande close.</p>` : ""}
        <details open><summary><b>🔗 ${r.liens.length} copie(s) en double à relier</b> — masquées et non comptées, réversible avec « Délier »</summary><ul style="font-size:12px">${r.liens.map(l => `<li><b>${esc(l.doublon.numero)}</b> · ${esc(l.doublon.site)} — ${esc(court(l.doublon.descriptif))} <i>(${esc(l.doublon.statut || "")})</i> → gardée : <b>${esc(l.numero)}</b></li>`).join("")}</ul></details>
        <details><summary><b>🔢 ${r.renumeros.length} N° à recaler</b> sur celui de l'Excel (le suivi reste sur la demande)</summary><ul style="font-size:12px">${r.renumeros.map(x => `<li>${esc(x.ancien)} → <b>${esc(x.nouveau)}</b> · ${esc(x.demande.site)} — ${esc(court(x.demande.descriptif))}</li>`).join("")}</ul></details>
        <details><summary><b>❓ ${r.orphelines.length} demande(s) sans ligne dans l'Excel</b> — non touchées (ligne supprimée ou descriptif modifié dans l'Excel)</summary><ul style="font-size:12px">${r.orphelines.map(d => `<li><b>${esc(d.numero)}</b> · ${esc(d.site)} — ${esc(court(d.descriptif))} <i>(${esc(d.statut || "")})</i></li>`).join("")}</ul></details>
        ${r.etiquettes.length ? `<details open><summary><b>🏷️ ${r.etiquettes.length} étiquette(s) « doublon de … » à corriger</b> (la demande gardée a changé de N°)</summary><ul style="font-size:12px">${r.etiquettes.map(x => `<li>${esc(x.demande.numero)} : doublon de ${esc(x.ancien || "?")} → <b>${esc(x.nouveau)}</b></li>`).join("")}</ul></details>` : ""}
        ${r.ambigues.length ? `<p class="hint">⚠️ ${r.ambigues.length} ligne(s) de l'Excel au contenu identique à d'autres, non rapprochées (à voir à la main).</p>` : ""}
        <div class="ndm-btns"><button type="button" class="dps-annuler" data-x>Fermer sans rien changer</button>${r.liens.length || r.renumeros.length || r.etiquettes.length ? `<button type="button" class="dps-enregistrer" data-ok>🚑 Valider le recalage</button>` : ""}</div>
      </div>`;
      document.body.append(m);
      m.querySelectorAll("[data-x]").forEach(b => b.addEventListener("click", () => m.remove()));
      m.querySelector("[data-ok]")?.addEventListener("click", async (ev) => {
        if (!confirm(`Confirmer ?\n• Sauvegarde téléchargée d'abord\n• ${r.liens.length} doublon(s) reliés\n• ${r.renumeros.length} N° recalés\n• ${r.etiquettes.length} étiquette(s) corrigée(s)`)) return;
        ev.target.disabled = true; ev.target.textContent = "⏳ Recalage…";
        try {
          sauvegarderDemandes(toutes);
          const n = await appliquerRecalage(r);
          m.remove();
          msg(`✓ Recalage fait (${n} modification(s)) : ${r.liens.length} doublon(s) relié(s), ${r.renumeros.length} N° recalé(s). Sauvegarde téléchargée. Relance « 🔍 Comparer » pour vérifier.`);
        } catch (err) { console.error(err); ev.target.disabled = false; ev.target.textContent = "🚑 Valider le recalage"; alert("❌ " + (err?.message || err)); }
      });
    } catch (err) { console.error(err); msg(erreurSp(err)); }
    finally { e.target.disabled = false; }
  });
  document.getElementById("demandes-tatouage")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      const su = (await lireDerniereSynchro())?.suspendu;
      if (su) { alert("⛔ La synchro est suspendue (N° décalés). Recale d'abord l'appli sur le fichier (🚑 Doublons du décalage), puis reviens ici : le tatouage se fait sur des N° justes."); return; }
      msg("⏳ Lecture du fichier Excel et des demandes (aperçu, rien n'est écrit)…");
      const fichier = await lireFichierDemandes(); if (!fichier) { msg(""); return; }
      if (!fichier.colonneId) {
        msg("");
        alert(`La colonne « ${ENTETE_ID} » n'existe pas encore dans le fichier Excel.\n\n1. Dans l'Excel (tableau des demandes), ajoute une colonne TOUT À DROITE du tableau, avec l'en-tête exact : ${ENTETE_ID}\n2. Attends que la copie appsmm se mette à jour (quelques minutes)\n3. Reviens cliquer sur 🏷️ ID appli.`);
        return;
      }
      const toutes = await toutesLesDemandesPourOutil();
      const r = pairesTatouage(fichier, toutes);
      msg(`🏷️ Aperçu : ${r.dejaTatouees} ligne(s) déjà avec ID, ${r.paires.length} à tatouer, ${r.exclues.length} non tatouée(s) (à vérifier).`);
      const court = (t, n = 55) => { t = String(t || ""); return t.length > n ? t.slice(0, n) + "…" : t; };
      const m = document.createElement("div"); m.className = "ndm-fond";
      m.innerHTML = `<div class="ndm" style="max-width:760px;max-height:88vh;overflow:auto">
        <div class="ndm-tete"><h3>🏷️ ID appli — aperçu avant écriture</h3><button type="button" class="ndm-x" data-x>✕</button></div>
        <p class="hint">🔒 Rien n'est écrit tant que tu n'as pas validé. Une sauvegarde complète est téléchargée avant. L'appli écrit, dans la colonne « ${esc(ENTETE_ID)} », l'identifiant de la demande sur la ligne qui a <b>le même N° et le même descriptif</b>. Les cas douteux ne sont jamais devinés.</p>
        <p style="font-size:13px">✅ <b>${r.dejaTatouees}</b> ligne(s) ont déjà leur ID · 🏷️ <b>${r.paires.length}</b> à écrire${r.paires.length > MAX_TATOUAGE ? ` (par lots de ${MAX_TATOUAGE} : le 1er part maintenant, la suite automatiquement aux envois suivants)` : ""} · ❓ <b>${r.exclues.length}</b> non tatouée(s)</p>
        <details open><summary><b>🏷️ ${r.paires.length} ID à écrire</b></summary><ul style="font-size:12px">${r.paires.slice(0, 400).map(p => `<li><b>${esc(p.numero)}</b> · ${esc(p.site || "")} — ${esc(court(p.descriptif))} → <code>${esc(p.id)}</code>${p.parContenu ? ` <i>(rapprochée par le contenu : ${esc(p.parContenu)} dans l'appli)</i>` : ""}</li>`).join("")}${r.paires.length > 400 ? `<li>… et ${r.paires.length - 400} autre(s)</li>` : ""}</ul></details>
        <details><summary><b>❓ ${r.exclues.length} ligne(s) non tatouée(s)</b> — restent rapprochées par le N° comme aujourd'hui</summary><ul style="font-size:12px">${r.exclues.slice(0, 200).map(x => `<li><b>${esc(x.f.numero)}</b> · ${esc(x.f.site || "")} — ${esc(court(x.f.descriptif))} <i>(${esc(x.raison)})</i></li>`).join("")}</ul></details>
        <div class="ndm-btns"><button type="button" class="dps-annuler" data-x>Fermer sans rien changer</button>${r.paires.length ? `<button type="button" class="dps-enregistrer" data-ok>🏷️ Valider l'écriture des ID</button>` : ""}</div>
      </div>`;
      document.body.append(m);
      m.querySelectorAll("[data-x]").forEach(b => b.addEventListener("click", () => m.remove()));
      m.querySelector("[data-ok]")?.addEventListener("click", async (ev) => {
        if (!confirm(`Confirmer ?\n• Sauvegarde téléchargée d'abord\n• ${Math.min(r.paires.length, MAX_TATOUAGE)} ID déposés maintenant pour le flux Power Automate n° 3${r.paires.length > MAX_TATOUAGE ? `\n• ${r.paires.length - MAX_TATOUAGE} autres aux envois suivants` : ""}\n• Ensuite, chaque nouvelle demande recevra son ID automatiquement`)) return;
        ev.target.disabled = true; ev.target.textContent = "⏳ Dépôt…";
        try {
          sauvegarderDemandes(toutes);
          const n = await deposerTatouage(r.paires);
          m.remove();
          msg(`✓ ${n} ID déposé(s) (tatouage-demandes.json). Le flux Power Automate n° 3 les écrira dans la colonne « ${esc(ENTETE_ID)} ». Sauvegarde téléchargée.`);
        } catch (err) { console.error(err); ev.target.disabled = false; ev.target.textContent = "🏷️ Valider l'écriture des ID"; alert("❌ " + (err?.message || err)); }
      });
    } catch (err) { console.error("Tatouage :", err); msg(erreurSp(err)); }
    finally { e.target.disabled = false; }
  });
  document.getElementById("demandes-doublons-import")?.addEventListener("click", async (e) => {
    if (!confirm("Regrouper les demandes importées deux fois (même N° et même descriptif) ?\nLa plus complète est gardée, les autres sont reliées comme doublons (réversible avec « Délier »).")) return;
    e.target.disabled = true;
    try { const n = await regrouperDoublonsImport(await toutesLesDemandesPourOutil()); msg(n ? `✓ ${n} doublon(s) d'import regroupé(s).` : "✓ Aucun doublon d'import trouvé."); }
    catch (err) { console.error(err); msg(erreurSp(err)); }
    finally { e.target.disabled = false; }
  });
  document.getElementById("demandes-deposer-sp")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      const r = await deposerMisesAJour(state.demandes || [], { onProgress: (t) => msg(esc(t)) });
      msg(`✓ Fichier des mises à jour déposé : ${r.envoyees} demande(s) à reporter dans l'Excel${r.dejaAJour ? ` (${r.dejaAJour} déjà à jour dans le fichier, non renvoyée${r.dejaAJour > 1 ? "s" : ""})` : ""}. Power Automate les reportera à sa prochaine exécution.${r.diffs && Object.keys(r.diffs).length ? `<br><small>Différences trouvées : ${esc(Object.entries(r.diffs).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(" · "))}${r.exemple ? ` — ex. ${esc(r.exemple.numero)} ${esc(r.exemple.champ)} : appli « ${esc(r.exemple.app)} » / Excel « ${esc(r.exemple.fichier)} »` : ""}</small>` : ""}${r.absentsFichier?.length ? ` <span style="color:var(--red)">⚠️ Absentes du fichier Excel (non envoyées) : ${esc(r.absentsFichier.slice(0, 20).join(", "))}${r.absentsFichier.length > 20 ? "…" : ""} — N° modifié ou ligne supprimée dans l'Excel ?</span>` : ""}${r.ignorees?.length ? ` <span style="color:var(--red)">⚠️ Non envoyées car plusieurs demandes de l'appli portent le même N° (relie la copie en trop avec 🔗 Relier, ou supprime-la) :</span><ul style="margin:4px 0 0 18px;color:var(--red)">${r.ignorees.map(n => `<li><b>${esc(n)}</b> : ${(state.demandes || []).filter(d => d.numero === n && !d.lieeA && !d.supprimeeLe).map(d => `${esc(d.site || "?")} — « ${esc(String(d.descriptif || "").slice(0, 50))} » (${esc(d.statut || "?")}${d.creeDansApp ? ", créée dans l'appli" : ""})`).join(" / ")}</li>`).join("")}</ul>` : ""}`);
    } catch (err) { console.error("Dépôt demandes :", err); msg(erreurSp(err)); }
    finally { e.target.disabled = false; }
  });
  // (La lecture automatique de la copie se fait désormais en arrière-plan,
  // toutes les 5 min, voir demandes-auto.js.)

  if (perms.peutTraiter) {
    container.querySelectorAll(".demandes-cell-select").forEach(sel => {
      sel.addEventListener("change", async (e) => {
        const id = e.target.closest("tr").dataset.id;
        e.target.disabled = true;
        try { await updateDemande(id, perms.isEditor ? { statut: e.target.value, dateStatut: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10) } : { statut: e.target.value }); planifierDepotAuto(); }
        catch (err) { console.error("updateDemande statut:", err); alert("Échec de l'enregistrement du statut — réessaie."); e.target.disabled = false; }
        // Pas de réactivation en cas de succès : le onSnapshot Firestore va rafraîchir tout l'écran de toute façon.
      });
    });
    container.querySelectorAll(".demandes-input-intervenant").forEach(inp => {
      inp.addEventListener("change", async (e) => {
        const id = e.target.closest("tr").dataset.id;
        e.target.disabled = true;
        try { await updateDemande(id, { intervenant: e.target.value.trim() }); planifierDepotAuto(); }
        catch (err) { console.error("updateDemande intervenant:", err); alert("Échec de l'enregistrement de l'intervenant — réessaie."); e.target.disabled = false; }
      });
    });
    const brancher = (sel, champ, libelle, evt = "change") => container.querySelectorAll(sel).forEach(inp => {
      inp.addEventListener(evt, async (e) => {
        const id = e.target.closest("tr").dataset.id;
        e.target.disabled = true;
        const auteur = champ === "commentaireTech" ? { commentaireTechPar: identite().nom, commentaireTechLe: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), ...(permsUtilisateur().isEditor ? { commentaireMajMs: Date.now(), commentaireMajPar: identite().nom } : {}) } : {};
        try { await updateDemande(id, { [champ]: e.target.value.trim(), ...auteur }); planifierDepotAuto(); }
        catch (err) { console.error("updateDemande " + champ, err); alert(`Échec de l'enregistrement (${libelle}) — réessaie.`); e.target.disabled = false; }
      });
    });
    brancher(".demandes-input-comment", "commentaireTech", "commentaire");
    if (perms.isEditor) {
      brancher(".demandes-input-categorie", "categorieIntervenant", "intervenant");
      brancher(".demandes-input-date-statut", "dateStatut", "date statut");
    }
    container.querySelectorAll(".demandes-input-date-interv").forEach(inp => {
      inp.addEventListener("change", async (e) => {
        const id = e.target.closest("tr").dataset.id;
        e.target.disabled = true;
        try { await updateDemande(id, { dateIntervention: e.target.value }); planifierDepotAuto(); }
        catch (err) { console.error("updateDemande dateIntervention:", err); alert("Échec de l'enregistrement de la date — réessaie."); e.target.disabled = false; }
      });
    });
  }
}

// ---- Vue "Statistiques" : cumul global + une page par mois ----

function renderAccueil(container) {
  const d = DONNEES_DEMANDES;
  const g = d.global;
  const statutTab = objATableau(g.statut, COULEUR_STATUT);
  const assocTab = objATableau(g.association, COULEUR_ASSOCIATION);
  const moisTries = [...d.mois].reverse(); // le plus récent en premier

  container.innerHTML = `
    <div class="stack">
      <div class="demandes-source-note">
        📄 Photo figée du fichier externe <b>${esc(d.fichierSource)}</b> (non connecté à l'appli) — dernière mise à jour : <b>${esc(d.misAJour)}</b>. Envoie le fichier à jour en fin de mois pour ajouter le mois suivant.
      </div>

      ${toggleVueHTML()}

      <div class="demandes-hero">
        <div class="demandes-hero-value">${g.total}</div>
        <div class="demandes-hero-label">demandes enregistrées depuis le début du suivi</div>
      </div>

      <div class="demandes-tiles">
        <div class="demandes-tile"><div class="demandes-tile-label">Réalisées</div><div class="demandes-tile-value" style="color:var(--teal)">${g.statut["Réalisé"]}</div><div class="demandes-tile-sub">${Math.round(g.statut["Réalisé"] / g.total * 100)}% du total</div></div>
        <div class="demandes-tile"><div class="demandes-tile-label">En cours / à traiter</div><div class="demandes-tile-value" style="color:var(--gold)">${g.statut["En cours / à traiter"]}</div><div class="demandes-tile-sub">${Math.round(g.statut["En cours / à traiter"] / g.total * 100)}%</div></div>
        <div class="demandes-tile"><div class="demandes-tile-label">Annulées</div><div class="demandes-tile-value" style="color:var(--red)">${g.statut["Annulé"]}</div><div class="demandes-tile-sub">${Math.round(g.statut["Annulé"] / g.total * 100)}%</div></div>
        <div class="demandes-tile"><div class="demandes-tile-label">Sites concernés</div><div class="demandes-tile-value">${g.sites.length}</div><div class="demandes-tile-sub">tous établissements confondus</div></div>
      </div>

      <div class="tech-grid" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr))">
        <div class="form-card"><h3 class="demandes-h3">Statut (cumul)</h3><div class="demandes-donut-block">${donutSVG(statutTab, g.total, "demandes")}${legendHTML(statutTab, g.total)}</div></div>
        <div class="form-card"><h3 class="demandes-h3">Association (cumul)</h3><div class="demandes-donut-block">${donutSVG(assocTab, g.total, "demandes")}${legendHTML(assocTab, g.total)}</div></div>
      </div>

      <div class="form-card">
        <h3 class="demandes-h3">Sites les plus concernés (cumul)</h3>
        <div class="demandes-sites-scroll">${ubarHTML(g.sites.slice(0, 12).map(([nom, valeur]) => ({ nom, valeur })), g.sites[0][1])}</div>
      </div>

      <h2 class="demandes-section-title">Par mois</h2>
      <p class="hint" style="margin-top:-8px">Clique un mois pour ouvrir sa page complète (statut, association, urgence, sites concernés).</p>
      <div class="demandes-mois-grid">
        ${moisTries.map((m, i) => {
          const suivant = moisTries[i + 1]; // mois précédent chronologiquement (liste inversée)
          const delta = suivant ? m.total - suivant.total : null;
          const realisePct = Math.round(((m.statut["Réalisé"] || 0) / m.total) * 100);
          return `
          <button type="button" class="demandes-mois-card" data-mois="${esc(m.cle)}">
            <div class="demandes-mois-card-top">
              <span class="demandes-mois-card-label">${esc(m.label)}</span>
              ${m.partiel ? `<span class="tag" style="background:var(--panel-alt);color:var(--text-dim);font-size:9px">en cours</span>` : ""}
            </div>
            <div class="demandes-mois-card-value">${m.total}</div>
            <div class="demandes-mois-card-sub">
              ${delta === null ? "premier mois du suivi" : delta === 0 ? "= vs mois précédent" : delta > 0 ? `▲ +${delta} vs mois précédent` : `▼ ${delta} vs mois précédent`}
            </div>
            <div class="demandes-mois-card-bar"><div style="width:${realisePct}%;background:var(--teal)"></div></div>
            <div class="demandes-mois-card-sub">${realisePct}% déjà réalisées</div>
          </button>`;
        }).join("")}
      </div>

      <div class="demandes-source-note" style="border-color:var(--gold)">
        ⚠️ <b>Pour un vrai suivi "résolues par mois" :</b> sur les ${g.statut["Réalisé"]} demandes marquées Réalisé, seulement 29% ont une "Date statut" renseignée dans le fichier — sans elle, impossible de savoir dans quel mois une demande a été traitée. Les totaux "reçues" par mois sont fiables ; à corriger côté saisie pour fiabiliser aussi les "résolues".
      </div>
    </div>
  `;

  attacherToggleVue(container);
  container.querySelectorAll("[data-mois]").forEach(btn => {
    btn.addEventListener("click", () => { ui.moisOuvert = btn.dataset.mois; render(container); });
  });
}

function renderPageMois(container, m) {
  const statutTab = objATableau(m.statut, COULEUR_STATUT);
  const assocTab = objATableau(m.association, COULEUR_ASSOCIATION);
  const urgenceTab = objATableau(m.urgence, COULEUR_URGENCE);
  const sitesTab = m.sites.map(([nom, valeur]) => ({ nom, valeur }));

  container.innerHTML = `
    <div class="stack">
      <button class="back-btn" id="demandes-retour">← Retour aux mois</button>

      <div class="demandes-hero">
        <div class="demandes-hero-value">${m.total}</div>
        <div class="demandes-hero-label">nouvelles demandes en ${esc(m.label)}${m.partiel ? " (mois en cours, non terminé)" : ""}</div>
      </div>

      <div class="tech-grid" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr))">
        <div class="form-card"><h3 class="demandes-h3">Statut</h3><div class="demandes-donut-block">${donutSVG(statutTab, m.total, "demandes")}${legendHTML(statutTab, m.total)}</div></div>
        <div class="form-card"><h3 class="demandes-h3">Association</h3><div class="demandes-donut-block">${donutSVG(assocTab, m.total, "demandes")}${legendHTML(assocTab, m.total)}</div></div>
      </div>

      <div class="form-card">
        <h3 class="demandes-h3">Urgence</h3>
        ${ubarHTML(urgenceTab)}
      </div>

      <div class="form-card">
        <h3 class="demandes-h3">Sites concernés ce mois-ci</h3>
        ${ubarHTML(sitesTab)}
      </div>

      <div class="demandes-source-note">
        Cumul depuis le début du suivi (${esc(DONNEES_DEMANDES.misAJour)}) : <b>${DONNEES_DEMANDES.global.total}</b> demandes, dont <b>${m.total}</b> reçues en ${esc(m.label)}.
      </div>
    </div>
  `;

  document.getElementById("demandes-retour").addEventListener("click", () => { ui.moisOuvert = null; render(container); });
}
