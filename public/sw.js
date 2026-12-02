// sw.js — Mode hors ligne de l'appli (tablettes sur des sites sans réseau : La Ferme, La Moutonnerie…).
//
// Garde sur l'appareil tout ce qu'il faut pour OUVRIR l'appli sans réseau (pages, code, styles, logo,
// SDK Firebase). Les DONNÉES, elles, sont gardées par Firestore (cache local + file d'envoi des
// modifications, voir firebase-init.js et hors-ligne.js) : elles partent seules au retour du réseau.
//
// Règles :
//  • pages (app.html, index.html…) : réseau d'abord (toujours la dernière version), copie locale sinon ;
//  • code découpé (js/dist/chunk-*.js, noms uniques) et SDK Firebase : copie locale d'abord ;
//  • autres fichiers de l'appli (bundle ?v=, styles, images) : copie locale, mise à jour en arrière-plan ;
//  • version.json et tout ce qui va vers Google/Microsoft (données, connexion) : jamais touché.
// __VERSION__ est remplacé à chaque déploiement (le navigateur installe alors la nouvelle copie).
const VERSION = "__VERSION__";
const CACHE = `smm-hors-ligne-${VERSION}`;
const SDK = ["firebase-app", "firebase-auth", "firebase-firestore"].map(n => `https://www.gstatic.com/firebasejs/10.14.1/${n}.js`);

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    let liste = [];
    try { liste = await (await fetch("sw-precache.json", { cache: "no-store" })).json(); } catch { /* liste absente : copie au fil de l'eau */ }
    // Un fichier introuvable ne doit pas empêcher l'installation : on copie un par un.
    await Promise.all([...liste, ...SDK].map(async (u) => {
      try { const r = await fetch(u, { cache: "no-cache", mode: u.startsWith("http") ? "cors" : "same-origin" }); if (r.ok) await cache.put(u, r); } catch { /* */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const noms = await caches.keys();
    await Promise.all(noms.filter(n => n.startsWith("smm-hors-ligne-") && n !== CACHE).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

const estPage = (req, url) => req.mode === "navigate" || /\.html$/.test(url.pathname) || url.pathname.endsWith("/");

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const memeSite = url.origin === self.location.origin;
  const sdk = url.origin === "https://www.gstatic.com" && url.pathname.startsWith("/firebasejs/");
  const polices = url.origin === "https://fonts.googleapis.com" || url.origin === "https://fonts.gstatic.com";
  if (!memeSite && !sdk && !polices) return; // données, connexion, Microsoft… : réseau normal
  if (memeSite && (/version\.json$/.test(url.pathname) || url.pathname.includes("/__/"))) return;

  if (memeSite && estPage(req, url)) {
    // Réseau d'abord (4 s max), sinon la page gardée (sans tenir compte de ?ecran=… &…).
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const r = await Promise.race([fetch(req), new Promise((_, ko) => setTimeout(() => ko(new Error("lent")), 4000))]);
        if (r.ok) cache.put(url.pathname.split("/").pop() || "index.html", r.clone());
        return r;
      } catch {
        const nom = url.pathname.split("/").pop() || "index.html";
        return (await cache.match(nom)) || (await cache.match(req, { ignoreSearch: true })) || (await cache.match("app.html")) || Response.error();
      }
    })());
    return;
  }

  const immuable = sdk || /\/js\/dist\/chunk-[A-Za-z0-9]+\.js$/.test(url.pathname);
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const garde = await cache.match(req);
    if (garde && immuable) return garde; // nom unique : ne change jamais
    const reseau = fetch(req).then(r => { if (r.ok || r.type === "opaque") cache.put(req, r.clone()); return r; });
    if (garde) { reseau.catch(() => {}); return garde; } // mise à jour en arrière-plan
    try { return await reseau; } catch { return (await cache.match(req, { ignoreSearch: true })) || Response.error(); }
  })());
});
