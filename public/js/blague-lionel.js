// blague-lionel.js — Enveloppe "Courrier important" pour Lionel, lundi 30/11/2026 à partir de 7h55
// Usage : importer ce fichier puis appeler initBlagueLionel(nomUtilisateurConnecte)
// juste après la connexion (là où le profil utilisateur est chargé).
// Branché dans app-main.js (watchAuth) avec le nom + email du compte connecté.

export function initBlagueLionel(nomUtilisateur, role) {
  const CLE = 'blague-lionel-ouverte-20261130';
  const nom = String(nomUtilisateur || '').toLowerCase();
  // Lien de test Super Admin : app.html?test-lionel=1 -> affiche tout de suite, sans rien enregistrer
  let test = false;
  try { test = role === 'super_admin' && new URLSearchParams(location.search).get('test-lionel') === '1'; } catch (e) {}
  if (test) { setTimeout(() => afficher(true), 800); return; }
  if (!nom.includes('lionel')) return;
  try { if (localStorage.getItem(CLE)) return; } catch (e) {}

  const debut = new Date(2026, 10, 30, 7, 55, 0); // 30 nov 2026, 7h55 (heure locale)
  const fin = new Date(2026, 10, 30, 23, 59, 0);

  const verifier = () => {
    const now = new Date();
    if (now > fin) return;
    if (now >= debut) afficher();
    else setTimeout(verifier, Math.min(debut - now, 60000));
  };
  verifier();

  function afficher(modeTest) {
    if (document.getElementById('bl-overlay')) return;
    const style = document.createElement('style');
    style.textContent = `
      #bl-overlay{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:99999;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif}
      #bl-env{width:280px;height:180px;background:#f3e4c4;border-radius:8px;position:relative;cursor:pointer;box-shadow:0 10px 30px rgba(0,0,0,.4);animation:bl-shake 1.2s infinite}
      #bl-env:before{content:'';position:absolute;top:0;left:0;border-left:140px solid transparent;border-right:140px solid transparent;border-top:100px solid #e6cf9f;transform-origin:top;transition:transform .6s}
      #bl-env.open:before{transform:rotateX(180deg)}
      #bl-env .lbl{position:absolute;bottom:22px;width:100%;text-align:center;font-weight:700;color:#7a1f1f;font-size:18px}
      #bl-env .lbl small{display:block;font-weight:400;color:#555;font-size:13px;margin-top:4px}
      @keyframes bl-shake{0%,100%{transform:rotate(0)}10%{transform:rotate(-4deg)}20%{transform:rotate(4deg)}30%{transform:rotate(-3deg)}40%{transform:rotate(0)}}
      #bl-avis{display:none;width:min(340px,90vw);background:#fff;color:#111;border-radius:6px;padding:20px;box-shadow:0 10px 30px rgba(0,0,0,.4);animation:bl-pop .4s ease}
      #bl-avis h2{margin:0 0 4px;font-size:18px;color:#1d3c8f;text-transform:uppercase;letter-spacing:.5px}
      #bl-avis .ref{font-size:11px;color:#666;margin-bottom:12px}
      #bl-avis .vit{font-size:42px;font-weight:800;color:#c0392b;text-align:center;margin:10px 0}
      #bl-avis .vit span{font-size:16px;color:#333;font-weight:400;display:block}
      #bl-avis .gage{background:#fff4d6;border-left:4px solid #e0a800;padding:10px;margin:12px 0;font-size:14px}
      #bl-avis .fin{text-align:center;font-style:italic;color:#1d6b3a;margin-top:10px}
      #bl-avis button{width:100%;margin-top:12px;padding:10px;border:0;border-radius:6px;background:#1d3c8f;color:#fff;font-size:15px}
      @keyframes bl-pop{from{transform:scale(.6);opacity:0}to{transform:scale(1);opacity:1}}
      .bl-conf{position:fixed;top:-10px;width:8px;height:14px;z-index:100000;animation:bl-fall linear forwards}
      @keyframes bl-fall{to{transform:translateY(110vh) rotate(720deg)}}
    `;
    document.head.appendChild(style);

    const ov = document.createElement('div');
    ov.id = 'bl-overlay';
    ov.innerHTML = `
      <div id="bl-env"><div class="lbl">Courrier important<small>Lionel, touche pour ouvrir</small></div></div>
      <div id="bl-avis">
        <h2>Avis de contravention</h2>
        <div class="ref">Service Maintenance &amp; Ménage — Radar interne n° 117-110</div>
        <div>Titulaire : <b>Lionel</b><br>Infraction : excès de vitesse lors d'un déplacement professionnel</div>
        <div class="vit">117 km/h<span>pour une vitesse autorisée de 110 km/h</span></div>
        <div class="gage"><b>Sanction :</b> une tournée de cafés pour toute l'équipe maintenance. 😄</div>
        <div class="fin">📸 Le radar te fait un clin d'œil… Pace è salute !</div>
        <button id="bl-ok">Je m'incline ☕</button>
      </div>`;
    document.body.appendChild(ov);

    document.getElementById('bl-env').addEventListener('click', function () {
      this.classList.add('open');
      this.style.animation = 'none';
      setTimeout(() => {
        this.style.display = 'none';
        document.getElementById('bl-avis').style.display = 'block';
        confettis();
      }, 650);
    });
    document.getElementById('bl-ok').addEventListener('click', () => {
      if (!modeTest) { try { localStorage.setItem(CLE, '1'); } catch (e) {} }
      ov.remove();
    });
  }

  function confettis() {
    const couleurs = ['#c0392b', '#1d3c8f', '#e0a800', '#1d6b3a', '#ffffff'];
    for (let i = 0; i < 90; i++) {
      const c = document.createElement('div');
      c.className = 'bl-conf';
      c.style.left = Math.random() * 100 + 'vw';
      c.style.background = couleurs[i % couleurs.length];
      c.style.animationDuration = 2 + Math.random() * 2 + 's';
      c.style.animationDelay = Math.random() * 0.8 + 's';
      document.body.appendChild(c);
      setTimeout(() => c.remove(), 5000);
    }
  }
}
