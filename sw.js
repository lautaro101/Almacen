/* Service worker: hace que la app abra sin conexión y avisa cuando hay una versión nueva.
   La versión se cambia solo en version.js. Subí version.js (y index.html o sw.js si los tocaste) y, al abrir la app, aparece el aviso «Actualizar».
   Los datos del gimnasio no están acá: se guardan en el navegador y una actualización no los toca. */
try { importScripts("version.js"); } catch (e) {}                 // define self.APP_VERSION
const VERSION = self.APP_VERSION || "sin-version";
const PREF = "almacen-";                                            // todas las cachés de esta app empiezan así
const V = PREF + "v" + VERSION;
const BASE = (() => { try { return new URL("./", self.location.href).pathname; } catch (e) { return "/"; } })();
const SHELL = ["./", "./version.js", "./exceljs.min.js", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png"];
const fresco = u => /\/(index\.html|version\.js)?$/.test(u.pathname);   // la página y version.js: primero se prueba con internet

self.addEventListener("install", e => {
  // sin skipWaiting: la versión nueva espera a que se toque «Actualizar» en la app
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, {cache: "reload"})))));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith(PREF) && k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const r = e.request; if (r.method !== "GET") return;
  const u = new URL(r.url); if (u.origin !== location.origin || !u.pathname.startsWith(BASE)) return;
  if (u.pathname.startsWith(BASE + "api/")) return;   // la sincronización con la nube nunca se guarda en caché
  if (r.mode === "navigate" || fresco(u)) {
    const clave = r.mode === "navigate" ? "./" : r;
    const red = fetch(new Request(r, {cache: "no-cache"})).then(res => { if (res.ok) { const cp = res.clone(); caches.open(V).then(c => c.put(clave, cp)); } return res; });
    const lenta = new Promise(ok => setTimeout(() => ok(null), 1500));   // si la señal es mala, a los 1,5 segundos se abre con la copia guardada
    e.waitUntil(red.catch(() => {}));
    e.respondWith(Promise.race([red.catch(() => null), lenta]).then(res => res || caches.match(clave, {cacheName: V}).then(hit => hit || red)));
    return;
  }
  e.respondWith(caches.match(r, {cacheName: V}).then(hit => hit || fetch(r).then(res => { if (res.ok) { const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); } return res; })));
});
self.addEventListener("message", e => { if (e.data && e.data.tipo === "actualizar") self.skipWaiting(); });   // botón «Actualizar» de la app

// avisos: llegan aunque la app esté cerrada
self.addEventListener("push", e => e.waitUntil((async () => {
  let nuevos = [];
  try {
    const s = await self.registration.pushManager.getSubscription();
    const r = await fetch("api/push", { method: "PUT", body: JSON.stringify({ endpoint: s.endpoint }) });
    const todos = (await r.json()).avisos || [];
    const memoria = await caches.open("avisos-vistos"), previo = await memoria.match("./ultimo-aviso");
    const visto = previo ? +(await previo.text()) : 0;
    nuevos = visto ? todos.filter(a => a.id > visto) : todos.slice(-1);
    if (nuevos.length) await memoria.put("./ultimo-aviso", new Response(String(nuevos.at(-1).id)));
  } catch (err) {}
  if (!nuevos.length) nuevos = [{ id: "general", texto: "Hay novedades en el almacén", ir: "" }];
  for (const a of nuevos) await self.registration.showNotification("Pañol", { body: a.texto, data: { ir: a.ir }, icon: "icon-192.png", tag: "almacen-" + a.id, vibrate: [200, 100, 200] });
})()));
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const ir = e.notification.data?.ir || "";
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(c => {
    if (!c[0]) return self.clients.openWindow("./" + (ir ? "#ir=" + ir : ""));
    c[0].postMessage({ tipo: "ir", ir });
    return c[0].focus();
  }));
});
