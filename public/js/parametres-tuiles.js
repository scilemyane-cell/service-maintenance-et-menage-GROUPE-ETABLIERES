// parametres-tuiles.js — la roue ⚙️ de chaque tuile : ses réglages dans un panneau
// latéral, sans quitter l'écran (au lieu de passer par Administration > Paramétrage).
// Chaque tuile déclare ici ses sections (réglages propres au module) et ses listes
// (clés de listes-registre.js, éditées avec le même éditeur que le Paramétrage).
import { esc } from "./astreinte-logic.js";

const GESTION = ["super_admin", "admin", "n1"];
const ADMIN_ONLY = ["super_admin", "admin"];

const section = (titre, aide, mount, roles = GESTION) => ({ titre, aide, mount, roles });

const REGISTRE = {
  "espaces-verts": {
    sections: [section("🏡 Sites du suivi", "Sites visités par l'agent espaces verts.", (c, u) => import("./espaces-verts.js").then(m => m.mountParametresEV(c, u)))],
    listes: ["ev.taches"],
  },
  "astreinte": {
    sections: [
      section("👥 Roulement N1 / N2 et prise de poste", "Personnes du roulement, régime, date de début, heure de prise de poste (repos de 11 h).", (c) => import("./planning.js").then(m => m.mountParametresAstreinteRoulement(c))),
      section("🧾 Notes de frais : réglages par personne", "Mêmes réglages que Équipe › Coordonnées : modifiés ici, ils changent là-bas aussi.", (c) => import("./planning.js").then(m => m.mountParametresAstreinteFrais(c))),
    ],
    listes: ["planning.types"],
  },
  "planning-individuel": { listes: ["planning.types"] },
  "cles": { listes: ["cles.types", "plan.tableaux"] },
  "masterlock": { listes: ["masterlock.categories"] },
  "sites": {
    sections: [
      section("🔗 Accès prestataires", "Donner à une entreprise l'accès aux dossiers des sites choisis, pour une durée choisie.", (c, u) => import("./acces-sites.js").then(m => m.mountAccesDossiers(c, u))),
      section("📋 Ordre standard des équipements", "Pour les nouveaux dossiers de site.", (c) => import("./site-dossier.js").then(m => m.mountParametresDossiers(c))),
      section("🏫 Associations & sites", "Sites rattachés à chaque association.", (c) => import("./parametres.js").then(m => m.mountAssociationsSites(c)), ADMIN_ONLY),
    ],
    listes: ["carte.categories"],
  },
  "stock-menage": {
    sections: [section("🏫 Sites concernés", "Sites proposés pour chaque zone (École, Agropolis).", (c) => import("./stock-menage.js").then(m => m.mountParametresStockMenage(c)))],
    listes: ["stockmenage.categories"],
  },
  "compteurs": {
    sections: [
      section("🔑 Liens d'accès sans compte", "Responsables de site (saisie de leurs relevés, avec prénom et nom) et consultation seule (contrôle de gestion).", (c, u) => import("./compteurs-liens.js").then(m => m.mountLiensCompteurs(c, u))),
      section("🔧 Outils", "Activation des compteurs sur les dossiers de site, synchronisation avec les dossiers.", (c) => import("./compteurs.js").then(m => m.mountParametresCompteurs(c))),
    ],
  },
  "parc": {
    sections: [section("🔗 Liens d'inventaire", "Le lien à envoyer à chacun : il l'ouvre sur son PC, tape son nom et lance le fichier d'inventaire.", (c, u) => import("./parc-informatique.js").then(m => m.mountLiensParc(c, u)), ["super_admin"])],
  },
  "previsionnel": { listes: ["previsionnel.categories"] },
  "fiches-poste": { listes: ["fp.residences", "fp.associations", "fp.managers", "fp.missions", "fp.savoirFaire", "fp.savoirEtre", "fp.chaque", "rh.sites", "rh.associations", "rh.managers", "rh.metiers", "rh.remplacements", "rh.primes"] },
};

function entree(categorieId) {
  if (categorieId?.startsWith("disp-")) {
    const d = categorieId.slice(5);
    return {
      sections: [
        section("🧽 Réglages du dispositif", "", (c, u) => import("./parametres.js").then(m => m.mountParametresDispositif(c, u, d))),
        section("⏱️ Seuils d'alerte des heures", "Dépassement hebdomadaire et moyenne glissante, affichés dans l'onglet Heures.", (c) => import("./heures.js").then(m => m.mountParametresHeures(c))),
      ],
      listes: ["poubelles.flux"],
    };
  }
  return REGISTRE[categorieId] || null;
}

// La tuile a-t-elle des réglages accessibles à ce rôle ?
export function aDesParametres(categorieId, role) {
  const e = entree(categorieId);
  if (!e || !GESTION.includes(role)) return false;
  return (e.listes || []).length > 0 || (e.sections || []).some(s => s.roles.includes(role));
}

let panneau = null, surFermeture = null, panneauCat = null;
// silencieux : fermeture due à un changement d'écran (pas de rappel).
// saufPour : ne ferme pas si le panneau est celui de cette tuile (simple rafraîchissement).
export function fermerParametresTuile(silencieux = false, saufPour = undefined) {
  if (!panneau) return;
  if (saufPour !== undefined && saufPour === panneauCat) return;
  panneau.remove(); panneau = null;
  const cb = surFermeture; surFermeture = null;
  if (!silencieux && typeof cb === "function") setTimeout(cb, 0);
  document.body.classList.remove("ptu-ouvert");
  document.removeEventListener("keydown", surTouche);
}
function surTouche(e) { if (e.key === "Escape") fermerParametresTuile(); }

export async function ouvrirParametresTuile(categorie, user, options = {}) {
  fermerParametresTuile(true);
  surFermeture = options.surFermeture || null; panneauCat = categorie.id;
  const e = entree(categorie.id); if (!e) return;
  const sections = (e.sections || []).filter(s => s.roles.includes(user.role));
  const listes = e.listes || [];
  panneau = document.createElement("div");
  panneau.className = "ptu";
  panneau.innerHTML = `<div class="ptu-fond" data-ptu-fermer></div>
    <aside class="ptu-panneau" role="dialog" aria-label="Paramètres ${esc(categorie.label)}">
      <header class="ptu-tete"><div><small>⚙️ Paramètres</small><h2>${categorie.icon || ""} ${esc(categorie.label)}</h2></div>
        <button type="button" class="ptu-x" data-ptu-fermer title="Fermer (Échap)">✕</button></header>
      <div class="ptu-corps">
        ${sections.map((s, i) => `<section class="ptu-section"><h3>${esc(s.titre)}</h3>${s.aide ? `<p class="hint">${esc(s.aide)}</p>` : ""}<div data-ptu-s="${i}"><div class="hint">Chargement…</div></div></section>`).join("")}
        ${listes.length ? `<section class="ptu-section"><h3>📝 Listes</h3><p class="hint">Valeurs proposées dans les menus de ce module. Visibles par tous dès l'enregistrement.</p><div data-ptu-listes><div class="hint">Chargement…</div></div></section>` : ""}
      </div>
    </aside>`;
  document.body.appendChild(panneau);
  document.body.classList.add("ptu-ouvert");
  document.addEventListener("keydown", surTouche);
  panneau.querySelectorAll("[data-ptu-fermer]").forEach(b => b.addEventListener("click", () => fermerParametresTuile()));
  await Promise.all([
    ...sections.map(async (s, i) => {
      const c = panneau?.querySelector(`[data-ptu-s="${i}"]`); if (!c) return;
      try { await s.mount(c, user); } catch (err) { console.error(err); c.innerHTML = `<div class="hint" style="color:var(--red)">❌ Réglages indisponibles : ${esc(err.message || String(err))}</div>`; }
    }),
    (async () => {
      const c = panneau?.querySelector("[data-ptu-listes]"); if (!c) return;
      try { const m = await import("./parametrage.js"); await m.mountListesIntegrees(c, user, listes); }
      catch (err) { console.error(err); c.innerHTML = `<div class="hint" style="color:var(--red)">❌ Listes indisponibles : ${esc(err.message || String(err))}</div>`; }
    })(),
  ]);
}
