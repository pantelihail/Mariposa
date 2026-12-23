/* Mariposa · abre rápido y también sin internet (guarda una copia de los archivos).
   - La página: se pide a la red; si tarda más de 2,5 s o no hay red, sale la copia guardada.
   - Archivos con ?v= y fotos de productos: primero la copia (al publicar cambia VERSION y se renuevan).
   - El panel y las ventas solo se guardan en los teléfonos que los usan (ver UI.registerSW).
   Nunca guarda llamadas a la base de datos ni nada de otro sitio. */
var VERSION = 'mariposa-v61';
var WAIT = 2500;
var BASE = ['config.js', 'js/guard.js', 'mariposa-icon.svg', 'tienda.webmanifest'];
var PANEL = ['ventas.html', 'almacen.html'];
var MARK = 'panel-guardado';

// Guarda una página y los archivos propios que usa (los lee de la misma página, con su ?v=).
function savePage(c, page) {
  return fetch(page, { cache: 'no-cache' }).then(function (res) {
    if (!res.ok) return;
    var copy = res.clone();
    return res.text().then(function (t) {
      var urls = [], re = /(?:src|href)="((?:js|css)\/[^"]+)"/g, m;
      while ((m = re.exec(t))) urls.push(m[1]);
      return Promise.all(urls.map(function (u) {
        return c.match(u).then(function (hit) { return hit || c.add(u); }).catch(function () {});
      })).then(function () { return c.put(page, copy); });
    });
  }).catch(function () {});
}
function savePanel() {
  return caches.open(VERSION).then(function (c) {
    return Promise.all(PANEL.map(function (p) { return savePage(c, p); }).concat(c.add('gestion.webmanifest').catch(function () {})))
      .then(function () { return c.put(MARK, new Response('1')); });
  });
}

self.addEventListener('install', function (e) {
  e.waitUntil(caches.match(MARK).then(function (panel) {
    return caches.open(VERSION).then(function (c) {
      return Promise.all(BASE.map(function (u) { return c.add(u).catch(function () {}); }).concat(savePage(c, './')));
    }).then(function () { return panel ? savePanel() : null; });
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('message', function (e) {
  if (e.data !== 'panel') return;
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.match(MARK); }).then(function (hit) { return hit ? null : savePanel(); }));
});

function keep(req, res) {
  if (res && res.status === 200) {
    var copy = res.clone();
    return caches.open(VERSION).then(function (c) { return c.put(req, copy); }).catch(function () {});
  }
  return Promise.resolve();
}
function saved(req, loose) {
  return caches.open(VERSION).then(function (c) { return c.match(req, { ignoreSearch: !!loose }); });
}
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode !== 'navigate' && (/[?&]v=/.test(url.search) || url.pathname.indexOf('/productos/') >= 0)) {
    e.respondWith(saved(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) { e.waitUntil(keep(req, res)); return res; })
        .catch(function () { return saved(req, true).then(function (h) { return h || Response.error(); }); });
    }));
    return;
  }

  // Las páginas se piden sin la copia del navegador, para que siempre casen con el código nuevo.
  var nav = req.mode === 'navigate';
  var net = nav ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(req);
  // Una sola copia de cada página, aunque el enlace traiga ?algo (los de Facebook, por ejemplo).
  var done = net.then(function (res) { return keep(nav ? url.origin + url.pathname : req, res); }).catch(function () {});
  e.waitUntil(done);
  e.respondWith(new Promise(function (resolve) {
    var t = nav ? setTimeout(function () {
      saved(req, true).then(function (hit) { if (hit) resolve(hit); });
    }, WAIT) : 0;
    net.then(function (res) { clearTimeout(t); resolve(res); }, function () {
      clearTimeout(t);
      saved(req, true).then(function (hit) { return hit || (nav ? saved('./') : null); })
        .then(function (hit) { resolve(hit || Response.error()); });
    });
  }));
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
