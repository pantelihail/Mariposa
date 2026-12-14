/* Mariposa · deja abrir las apps sin internet (guarda una copia de los archivos).
   Primero intenta la red, para que las actualizaciones lleguen; si no hay red, usa la copia.
   Nunca guarda llamadas a la base de datos ni nada de otro sitio. */
var VERSION = 'mariposa-v52';
var SHELL = ['./', 'index.html', 'almacen.html', 'ventas.html', 'config.js', 'mariposa-icon.svg',
  'tienda.webmanifest', 'gestion.webmanifest', 'css/tienda.css', 'css/panel.css', 'css/cierre.css', 'css/devolucion.css', 'css/almacen.css', 'css/ventas.css', 'css/arriba.css', 'css/vitrina.css',
  'js/guard.js', 'js/api.js', 'js/ui.js', 'js/cierre.js', 'js/xlsx.js', 'js/devolucion.js', 'js/tienda.js', 'js/almacen.js', 'js/ventas.js', 'js/arriba.js', 'js/vitrina.js', 'js/vendor/supabase.js'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) {
    return Promise.all(SHELL.map(function (u) { return c.add(u).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Las páginas se piden sin la copia del navegador, para que siempre casen con el código nuevo.
  var net = req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(req);
  e.respondWith(
    net.then(function (res) {
      if (res && res.ok) { var copy = res.clone(); caches.open(VERSION).then(function (c) { c.put(req, copy); }); }
      return res;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (hit) {
        return hit || (req.mode === 'navigate' ? caches.match('index.html') : Response.error());
      });
    })
  );
});

// Avisos (por ejemplo: el dependiente hizo el cierre). Solo se abren páginas de esta misma app.
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (er) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(String(d.title || 'Mariposa').slice(0, 80), {
    body: String(d.body || 'Tienes un aviso nuevo.').slice(0, 300),
    icon: 'mariposa-icon.svg', badge: 'mariposa-icon.svg',
    tag: String(d.tag || 'mariposa').slice(0, 60), renotify: true,
    data: { url: typeof d.url === 'string' ? d.url : '' }
  }));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var base = new URL('almacen.html', self.registration.scope).href;
  var url = base;
  try {
    var u = new URL(e.notification.data && e.notification.data.url, self.registration.scope);
    if (u.origin === self.location.origin && u.pathname.indexOf(new URL(self.registration.scope).pathname) === 0) url = u.href;
  } catch (er) { /* se abre el panel */ }
  e.waitUntil(self.clients.openWindow(url));
});
