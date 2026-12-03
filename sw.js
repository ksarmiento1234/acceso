// Service worker: guarda la app para que abra rápido y funcione sin internet.
// Cambia VERSION cada vez que publiques cambios en los archivos.
const VERSION = "acceso-v2";
const ARCHIVOS = [
  "./", "index.html", "admin.html", "guardia.html",
  "css/app.css", "js/config.js", "js/core.js", "js/usuario.js", "js/admin.js", "js/guardia.js",
  "lib/qrcode.js", "lib/jsQR.js",
  "manifest-usuario.json", "manifest-admin.json", "manifest-guardia.json",
  "icons/usuario-192.png", "icons/admin-192.png", "icons/guardia-192.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // Supabase va siempre a la red
  // Red primero (para recibir actualizaciones), caché si no hay conexión
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        const copia = r.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copia));
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
