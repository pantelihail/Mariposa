/* =====================================================================
   MARIPOSA · VENTAS (la usa el trabajador de la tienda)

   - Ve los productos con "En tienda" y "En almacén" (solo lectura).
   - Cada venta dice cuánto sale de la tienda y cuánto del almacén. Lo del almacén lleva un vale
     de papel con el número de la venta (menos cuando vende el dueño).
   - Registra ventas. El precio siempre es el de la lista.
   - Si se cae el internet, las ventas se guardan en el teléfono y se
     envían solas al volver la conexión. No se pierde ninguna.

   Todo texto que viene de la base de datos se muestra con textContent.
   ===================================================================== */
(function () {
  'use strict';
  var M = window.Mariposa, UI = window.UI;
  var el = UI.el;
  var root = UI.$('root');

  var POLL_MS = 30000;        // refresco automático
  var SEND_TIMEOUT_MS = 12000; // si el envío no contesta, se trata como "sin conexión"

  var api = null, gate = null, session = null;
  var settings = { currency: '$', baseCurrency: '', mnPerUsd: 0 };
  var categories = [], rawProducts = [], products = [], byId = {};
  var fromCache = false, fetchedAt = 0, catalogLoaded = false, loadingCatalog = false, catalogError = '', catalogSig = '';
  var view = { tab: 'vender', cat: 'all', sub: 'all', q: '' };
  var ticket = {}, order = [];
  var fromWh = {};            // de lo que lleva cada producto, cuántas salen del almacén (el resto, de la tienda)
  var credit = 0;             // crédito de un cambio en curso (valor de lo que el cliente devolvió), en la moneda de la lista
  var queue = [];
  var closedAt = '';          // cuándo se guardó el último cierre de hoy: las ventas de antes ya no se tocan
  var todaySales = null, todayError = '', todayLoading = false, todayDirty = false, todayKey = '';
  var syncing = false, authProblem = false;
  var pollTimer = null, offOnline = null, sheet = null;
  var ui = {};

  /* ------------------------------------------------------------------
     Guardado local: cola de ventas pendientes, borrador del ticket y copia del catálogo
     ------------------------------------------------------------------ */
  function key(name) { return 'mariposa.ventas.' + name + '.' + (session ? session.userId : 'x'); }
  function saveQueue() { return M.store.set(key('queue'), queue); }
  function loadQueue() {
    var q = M.store.get(key('queue')); queue = Array.isArray(q) ? q : [];
    // Si se apagó el equipo mientras se enviaba una venta, queda pendiente y se reenvía (el mismo id no se duplica).
    var fixed = false;
    queue.forEach(function (x) { if (x && x.state === 'sending') { x.state = 'pending'; x.error = ''; fixed = true; } });
    if (fixed) saveQueue();
  }
  var draftSentId = '';  // id de la venta que se está enviando (su ticket ya no debe volver a mostrarse)
  function saveDraft() { M.store.set(key('draft'), { ticket: ticket, fromWh: fromWh, order: order, credit: credit, sentId: draftSentId }); }
  function loadDraft() {
    var d = M.store.get(key('draft'));
    // Ese ticket ya se cobró y quedó guardado en la cola: no se vuelve a mostrar.
    if (d && d.sentId) { ticket = {}; fromWh = {}; order = []; credit = 0; saveDraft(); return; }
    ticket = {}; fromWh = {}; order = []; credit = d && typeof d.credit === 'number' && d.credit > 0 && d.credit < 1e9 ? round2(d.credit) : 0;
    if (d && d.ticket && Array.isArray(d.order)) {
      d.order.forEach(function (id) {
        var q = d.ticket[id];
        if (typeof id === 'string' && typeof q === 'number' && q >= 1 && q <= 100000 && order.indexOf(id) === -1) {
          ticket[id] = Math.floor(q); order.push(id);
          var w = d.fromWh && d.fromWh[id];
          if (typeof w === 'number' && w >= 0 && w <= q) fromWh[id] = Math.floor(w);
        }
      });
    }
  }
  function pendingList() { return queue.filter(function (q) { return q.state === 'pending'; }); }
  function problemList() { return queue.filter(function (q) { return q.state === 'problem'; }); }

  /* ------------------------------------------------------------------
     Ayudas
     ------------------------------------------------------------------ */
  function fmt(n) { return M.money(n, settings.currency); }
  // Moneda de la forma de pago: "3,300.00 MN" (M.money pondría "MN3,300.00" para siglas de 2 letras)
  function curMoney(n, cur) { return M.money(n) + ' ' + cur; }
  function payLine(sale) { return M.payLine(sale); }
  function round2(n) { return Math.round(n * 100) / 100; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function ticketCount() { var n = 0; order.forEach(function (id) { n += ticket[id]; }); return n; }
  function ticketTotal() {
    var t = 0;
    order.forEach(function (id) { var p = byId[id]; if (p) t += M.lineAmt(ticket[id], p.price); });
    return round2(t);
  }
  // Lo que se cobra de verdad: el total menos el crédito del cambio (nunca menos de cero).
  function dueNow() { return round2(Math.max(0, ticketTotal() - credit)); }
  function parseAmount(s) {
    s = String(s || '').replace(/\s/g, '');
    if (!/^\d+([.,]\d{1,2})?$/.test(s)) return null;
    var v = Number(s.replace(',', '.'));
    return isFinite(v) && v < 1e9 ? v : null;
  }
  function amountText(v) { return v % 1 === 0 ? String(v) : v.toFixed(2); }
  function withTimeout(p, ms) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new M.Error('network')); }, ms);
      p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
    });
  }
  function say(text) { if (ui.live) ui.live.textContent = text; }

  // Aplica las cantidades "reales" que devuelve el servidor tras una venta.
  function applyResultItems(items) {
    (items || []).forEach(function (i) {
      for (var k = 0; k < rawProducts.length; k++) {
        if (rawProducts[k].id === i.productId) { rawProducts[k].store = i.store; rawProducts[k].warehouse = i.warehouse; break; }
      }
    });
  }
  // Muestra las cantidades del servidor menos lo que está pendiente de enviar.
  function rebuildProducts() {
    var pend = {}, pendWh = {};
    pendingList().forEach(function (q) { q.items.forEach(function (i) {
      var w = i.wh | 0;
      pend[i.productId] = (pend[i.productId] || 0) + i.qty - w; pendWh[i.productId] = (pendWh[i.productId] || 0) + w;
    }); });
    products = rawProducts.map(function (p) {
      var o = {}; for (var k in p) o[k] = p[k];
      o.store = Math.max(0, p.store - (pend[p.id] || 0));
      o.warehouse = Math.max(0, p.warehouse - (pendWh[p.id] || 0));
      return o;
    });
    byId = {}; products.forEach(function (p) { byId[p.id] = p; });
    order.forEach(fixWh);
  }

  /* ------------------------------------------------------------------
     De dónde sale: tienda o almacén
     ------------------------------------------------------------------ */
  function isOwner() { return !!session && session.role === 'owner'; }   // el dueño vende sin vale
  function avail(p) { return noCount(p) ? 100000 : p.store + p.warehouse; }
  // Reparto que se propone: primero lo de la tienda y lo que falte, del almacén.
  function suggestWh(p, q) { return noCount(p) ? 0 : Math.min(p.warehouse, Math.max(0, q - p.store)); }
  // Deja el reparto dentro de lo que hay en cada lado, sin cambiar el total.
  function clampWh(p, q, w) {
    w = Math.max(0, Math.min(w, q));
    if (noCount(p)) return w;
    w = Math.max(w, q - p.store);
    return Math.max(0, Math.min(w, p.warehouse, q));
  }
  function fixWh(id) {
    var p = byId[id]; if (!p || !ticket[id]) return;
    fromWh[id] = fromWh[id] == null ? suggestWh(p, ticket[id]) : clampWh(p, ticket[id], fromWh[id]);
  }
  function whereText(q, w) {
    if (!w) return 'De la tienda: ' + q;
    if (w === q) return 'Del almacén: ' + w;
    return 'De la tienda: ' + (q - w) + ' · Del almacén: ' + w;
  }
  function stockText(p) { return 'En tienda ' + p.store + ' · En almacén ' + p.warehouse; }
  function tooMany(p, q) { return !noCount(p) && q > avail(p); }
  function overText(p) { return avail(p) === 0 ? 'No queda ninguno, ni en la tienda ni en el almacén' : 'Solo hay ' + avail(p) + ' entre tienda y almacén'; }

  /* ------------------------------------------------------------------
     Estructura de la pantalla
     ------------------------------------------------------------------ */
  var REFRESH_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function iconButton(label, onClick) {
    var b = el('button', 'icon-btn'); b.type = 'button'; b.setAttribute('aria-label', label);
    b.innerHTML = REFRESH_ICON;
    b.addEventListener('click', onClick);
    return b;
  }

  function buildShell() {
    UI.clear(root);
    ui = {};
    root.appendChild(UI.header({ app: 'Ventas', current: 'ventas', session: session, onSignOut: requestSignOut }));
    ui.banners = el('div'); root.appendChild(ui.banners);

    // pestañas
    var bar = el('div', 'tabs-bar'), bw = el('div', 'vwrap'), tabs = el('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    ui.tabBtns = {};
    [['vender', 'Vender'], ['hoy', 'Hoy']].forEach(function (t) {
      var b = el('button', 'tab', t[1]); b.type = 'button'; b.setAttribute('role', 'tab');
      b.addEventListener('click', function () { showTab(t[0]); });
      ui.tabBtns[t[0]] = b; tabs.appendChild(b);
    });
    ui.tabBadge = el('span', 'count'); ui.tabBadge.hidden = true; ui.tabBtns.hoy.appendChild(ui.tabBadge);
    bw.appendChild(tabs); bar.appendChild(bw); root.appendChild(bar);

    ui.main = el('main', 'vmain');

    // ---- Vender ----
    ui.vender = el('section'); ui.vender.setAttribute('aria-label', 'Vender');
    var vw = el('div', 'vwrap vgrid');
    var left = el('div', 'vleft');
    var row = el('div', 'vbar');
    ui.search = el('input', 'search'); ui.search.type = 'search'; ui.search.placeholder = 'Buscar producto o código';
    ui.search.setAttribute('aria-label', 'Buscar producto o código'); ui.search.autocomplete = 'off';
    ui.search.addEventListener('input', function () { view.q = ui.search.value; renderList(); });
    row.appendChild(ui.search);
    row.appendChild(iconButton('Actualizar productos', function () { refreshAll(true); }));
    left.appendChild(row);
    ui.credit = el('div', 'callout swap-box'); ui.credit.hidden = true; ui.credit.setAttribute('role', 'status');
    left.appendChild(ui.credit);
    ui.cats = el('div', 'cats'); ui.cats.setAttribute('role', 'group'); ui.cats.setAttribute('aria-label', 'Categorías');
    left.appendChild(ui.cats);
    ui.subs = el('div', 'cats subs'); ui.subs.setAttribute('role', 'group'); ui.subs.setAttribute('aria-label', 'Subcategorías'); ui.subs.hidden = true;
    left.appendChild(ui.subs);
    ui.count = el('p', 'vcount muted');
    left.appendChild(ui.count);
    ui.list = el('ul', 'plist');
    left.appendChild(ui.list);
    ui.state = el('div', 'vstate');
    left.appendChild(ui.state);
    vw.appendChild(left);
    vw.appendChild(buildSalePanel());
    ui.vender.appendChild(vw);
    ui.main.appendChild(ui.vender);

    // ---- Hoy ----
    ui.hoy = el('section'); ui.hoy.setAttribute('aria-label', 'Ventas de hoy');
    var hw = el('div', 'vwrap');
    var hh = el('div', 'hoy-head');
    ui.hoyTitle = el('h1', 'hoy-title', 'Hoy');
    hh.appendChild(ui.hoyTitle);
    hh.appendChild(iconButton('Actualizar ventas de hoy', function () { refreshAll(true); }));
    hw.appendChild(hh);
    ui.hoyBody = el('div');
    hw.appendChild(ui.hoyBody);
    ui.hoy.appendChild(hw);
    ui.main.appendChild(ui.hoy);
    root.appendChild(ui.main);

    // barra de cobro
    ui.cartbar = el('div', 'cartbar'); ui.cartbar.hidden = true;
    var cw = el('div', 'vwrap cartbar-in');
    ui.cartText = el('div', 'cartbar-text');
    ui.cartCount = el('span', 'cartbar-count');
    ui.cartTotal = el('span', 'cartbar-total num');
    ui.cartText.appendChild(ui.cartCount); ui.cartText.appendChild(ui.cartTotal);
    ui.cartBtn = el('button', 'btn btn-primary btn-cobrar', 'Cobrar'); ui.cartBtn.type = 'button';
    ui.cartBtn.addEventListener('click', openSheet);
    cw.appendChild(ui.cartText); cw.appendChild(ui.cartBtn);
    ui.cartbar.appendChild(cw);
    root.appendChild(ui.cartbar);

    ui.live = el('div', 'sr'); ui.live.setAttribute('aria-live', 'polite');
    root.appendChild(ui.live);
  }

  function showTab(name) {
    view.tab = name;
    ['vender', 'hoy'].forEach(function (n) {
      ui[n].hidden = n !== name;
      ui.tabBtns[n].setAttribute('aria-selected', String(n === name));
      ui.tabBtns[n].tabIndex = n === name ? 0 : -1;
    });
    renderCartbar();
    if (name === 'hoy') { renderHoy(); loadToday(); }
    window.scrollTo(0, 0);
  }

  /* ------------------------------------------------------------------
     Avisos de arriba
     ------------------------------------------------------------------ */
  function banner(cls, text, btnText, onBtn) {
    var b = el('div', 'banner ' + cls), w = el('div', 'wrap');
    w.appendChild(el('span', null, text));
    if (btnText) { var x = el('button', 'link-btn', btnText); x.type = 'button'; x.addEventListener('click', onBtn); w.appendChild(x); }
    b.appendChild(w); ui.banners.appendChild(b);
  }
  function renderBanners() {
    if (!ui.banners) return;
    UI.clear(ui.banners);
    if (api.isDemo) banner('banner-info', 'Vista previa con datos de ejemplo.');
    if (fromCache) banner('', 'Sin conexión: se muestran los datos guardados a las ' + M.fmtTime(fetchedAt) + '.');
    if (authProblem) banner('banner-bad', 'Tu sesión terminó. Sal y vuelve a entrar para enviar las ventas pendientes.', 'Salir', function () { gate.signOut(); });
    var np = pendingList().length, nx = problemList().length;
    if (np) banner('', plural(np, 'venta pendiente', 'ventas pendientes') + '. Se enviarán solas cuando haya conexión.', 'Enviar ahora', function () { sync(true); });
    if (nx) banner('banner-bad', plural(nx, 'venta con problema', 'ventas con problema') + '. Revísalas en la pestaña Hoy.', 'Ver', function () { showTab('hoy'); });
    var n = np + nx;
    ui.tabBadge.hidden = !n; ui.tabBadge.textContent = String(n);
  }

  /* ------------------------------------------------------------------
     VENDER: lista de productos
     ------------------------------------------------------------------ */
  function visibleProducts() {
    var q = M.fold(view.q.trim());
    return products.filter(function (p) {
      if (view.cat !== 'all' && p.cat !== view.cat) return false;
      if (view.cat !== 'all' && view.sub !== 'all' && !subMatch(p, view.sub)) return false;
      return !q || M.fold(p.name + ' ' + p.code).indexOf(q) !== -1;
    });
  }

  function renderChips() {
    UI.clear(ui.cats);
    if (view.cat !== 'all' && !categories.some(function (c) { return c.id === view.cat; })) view.cat = 'all';
    [{ id: 'all', name: 'Todo' }].concat(categories).forEach(function (c) {
      var b = el('button', 'chip', c.name); b.type = 'button';
      b.setAttribute('aria-pressed', String(view.cat === c.id));
      b.addEventListener('click', function () { view.cat = c.id; view.sub = 'all'; renderChips(); renderList(); });
      ui.cats.appendChild(b);
    });
    ui.cats.hidden = categories.length === 0;
    // Subcategorías de la categoría elegida (Platos, Copas, Tazas…), solo las que tienen productos.
    UI.clear(ui.subs);
    var cat = categories.filter(function (c) { return c.id === view.cat; })[0];
    var subs = subItems(cat).filter(function (s) { return products.some(function (p) { return p.cat === cat.id && subMatch(p, s[0]); }); });
    if (view.sub !== 'all' && !subs.some(function (s) { return s[0] === view.sub; })) view.sub = 'all';
    ui.subs.hidden = !subs.length;
    [['all', 'Todo ' + (cat ? cat.name.toLowerCase() : '')]].concat(subs).forEach(function (s) {
      var b = el('button', 'chip chip-sub', s[1]); b.type = 'button';
      b.setAttribute('aria-pressed', String(view.sub === s[0]));
      b.addEventListener('click', function () { view.sub = s[0]; renderChips(); renderList(); });
      ui.subs.appendChild(b);
    });
  }
  // Subcategorías como [id, nombre]. El producto guarda el id (o, en productos viejos, el nombre).
  function subItems(c) {
    return ((c && c.subs) || []).map(function (s) {
      return typeof s === 'string' ? [M.fold(s), s] : [s.id || M.fold(s.name || ''), s.name || s.id];
    }).filter(function (s) { return s[0]; });
  }
  function subMatch(p, id) {
    if (!p.sub) return false;
    if (p.sub === id) return true;
    var f = M.fold(p.sub).trim();
    if (f === M.fold(id)) return true;
    var s = subItems(categories.filter(function (c) { return c.id === p.cat; })[0]).filter(function (x) { return x[0] === id; })[0];
    return !!s && f === M.fold(s[1]).trim();
  }

  function safeImg(u) { return typeof u === 'string' && /^(https:\/\/|data:image\/|blob:)/.test(u); }
  // Foto pequeña del producto, para no confundir productos con el mismo nombre.
  function thumb(p, cls) {
    var th = el('span', cls);
    if (safeImg(p.photo)) {
      var im = el('img'); im.alt = ''; im.loading = 'lazy'; im.decoding = 'async';
      im.addEventListener('error', function () { im.remove(); th.textContent = (p.name || '?').charAt(0).toUpperCase(); });
      im.src = p.photo; th.appendChild(im);
    } else th.textContent = (p.name || '?').charAt(0).toUpperCase();
    return th;
  }
  function noCount(p) { return p.counted === false; }
  // Foto que se abre en grande al tocarla (si el producto tiene foto).
  function photoBtn(p, cls) {
    var th = thumb(p, cls);
    if (!safeImg(p.photo)) return th;
    var b = el('button', cls + ' ph-btn'); b.type = 'button';
    b.title = 'Ver la foto en grande'; b.setAttribute('aria-label', 'Ver la foto de ' + p.name);
    while (th.firstChild) b.appendChild(th.firstChild);
    b.addEventListener('click', function (e) { e.stopPropagation(); photoViewer(p); });
    return b;
  }

  // Ver la foto en grande, con las demás fotos del producto y un botón para agregarlo a la venta.
  function photoViewer(p) {
    var pics = [p.photo].concat(p.photos || []).filter(safeImg);
    if (!pics.length) return;
    var i = 0, returnTo = document.activeElement, prevOverflow = document.body.style.overflow;
    var inModal = UI.modal.isOpen();   // abierta desde «¿Cuántos lleva?»: al cerrar la foto se vuelve a esa ventana
    var box = el('div', 'pview'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Foto de ' + p.name);
    var img = el('img', 'pview-img'); img.alt = p.name;
    var info = el('div', 'pview-info');
    var cap = el('p', 'pview-cap');
    var sub = el('p', 'pview-sub num');
    info.appendChild(cap); info.appendChild(sub);
    var close = el('button', 'pview-x', '×'); close.type = 'button'; close.setAttribute('aria-label', 'Cerrar');
    function show() {
      img.src = pics[i];
      cap.textContent = p.name;
      sub.textContent = [p.code, p.price > 0 ? fmt(p.price) : 'Sin precio', noCount(p) ? '' : stockText(p),
        pics.length > 1 ? 'Foto ' + (i + 1) + ' de ' + pics.length : ''].filter(Boolean).join('  ·  ');
    }
    function go(d) { i = (i + d + pics.length) % pics.length; show(); }
    function end() {
      document.removeEventListener('keydown', onKey, true); box.remove(); document.body.style.overflow = prevOverflow;
      var q = inModal ? document.querySelector('.modal:not([hidden]) .qstep-in') : null;
      if (q) { q.focus(); q.select(); }
      else if (returnTo && document.contains(returnTo) && returnTo.focus) returnTo.focus();
    }
    function onKey(e) {
      e.stopPropagation();   // que Escape cierre solo la foto, no la ventana de cantidad que está debajo
      if (e.key === 'Escape') end(); else if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'Tab') { var f = box.querySelectorAll('button'); if (f.length) { e.preventDefault(); var k = Array.prototype.indexOf.call(f, document.activeElement); f[(k + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus(); } }
    }
    box.appendChild(img); box.appendChild(info); box.appendChild(close);
    if (p.price > 0 && !inModal) {
      var add = el('button', 'btn btn-primary pview-add', 'Agregar a la venta'); add.type = 'button';
      add.addEventListener('click', function (e) { e.stopPropagation(); end(); openQty(p.id); });
      info.appendChild(add);
    }
    if (pics.length > 1) {
      var pv = el('button', 'pview-nav pview-prev', '‹'); pv.type = 'button'; pv.setAttribute('aria-label', 'Foto anterior');
      var nx = el('button', 'pview-nav pview-next', '›'); nx.type = 'button'; nx.setAttribute('aria-label', 'Foto siguiente');
      pv.addEventListener('click', function (e) { e.stopPropagation(); go(-1); });
      nx.addEventListener('click', function (e) { e.stopPropagation(); go(1); });
      box.appendChild(pv); box.appendChild(nx);
    }
    box.addEventListener('click', function (e) { if (e.target === box || e.target === close) end(); });
    document.addEventListener('keydown', onKey, true);
    show();
    document.body.appendChild(box);
    document.body.style.overflow = 'hidden';
    close.focus();
  }

  function buildRow(p) {
    var qty = ticket[p.id] || 0;
    var li = el('li', 'prow' + (qty ? ' in' : '') + (avail(p) === 0 ? ' nostock' : ''));
    li.setAttribute('data-id', p.id);
    var btn = el('button', 'prod'); btn.type = 'button';
    btn.setAttribute('aria-label', 'Agregar ' + p.name + ' a la venta' + (qty ? '. Ya lleva ' + qty : ''));
    var ph = photoBtn(p, 'prod-ph');
    if (qty) ph.appendChild(el('span', 'prod-qty num', String(qty)));
    // Con foto: es su propio botón (abre la foto). Sin foto: es parte del botón del producto.
    if (ph.tagName === 'BUTTON') li.appendChild(ph); else btn.appendChild(ph);
    var body = el('span', 'prod-body');
    var top = el('span', 'prod-top');
    top.appendChild(el('span', 'prod-name', p.name));
    top.appendChild(el('span', 'prod-price num', p.price > 0 ? fmt(p.price) : 'Sin precio'));
    body.appendChild(top);
    var meta = el('span', 'prod-meta');
    if (noCount(p)) meta.appendChild(el('span', 'pill pill-store', 'Disponible · sin contar'));
    else {
      meta.appendChild(el('span', 'pill pill-store num' + (p.store === 0 ? ' none' : p.store <= 2 ? ' low' : ''), 'En tienda ' + p.store));
      meta.appendChild(el('span', 'pill-wh num', 'En almacén ' + p.warehouse));
    }
    if (p.samples) meta.appendChild(el('span', 'pill-wh num', 'Muestra ' + p.samples));
    if (p.code) meta.appendChild(el('span', 'prod-code', p.code));
    body.appendChild(meta);
    if (avail(p) === 0) body.appendChild(el('span', 'prod-warn', 'Agotado'));
    btn.appendChild(body);
    btn.addEventListener('click', function () { openQty(p.id); });
    li.appendChild(btn);
    if (qty) {
      var minus = el('button', 'minus', '−'); minus.type = 'button';
      minus.setAttribute('aria-label', 'Quitar uno de ' + p.name);
      minus.addEventListener('click', function () { setQty(p.id, qty - 1); });
      li.appendChild(minus);
    }
    return li;
  }

  function renderList() {
    if (!ui.list) return;
    UI.clear(ui.list); UI.clear(ui.state);
    if (!catalogLoaded) {
      ui.count.textContent = '';
      if (catalogError) {
        ui.state.appendChild(el('p', 'empty', catalogError));
        var again = el('button', 'btn btn-primary', 'Reintentar'); again.type = 'button';
        again.addEventListener('click', function () { refreshAll(true); });
        ui.state.appendChild(again);
      } else {
        var s = el('div', 'center-note'); s.appendChild(el('div', 'spinner')); s.appendChild(el('p', null, 'Cargando productos…'));
        ui.state.appendChild(s);
      }
      return;
    }
    var list = visibleProducts();
    ui.count.textContent = products.length ? plural(list.length, 'producto', 'productos') : '';
    if (!list.length) {
      var q = view.q.trim();
      ui.state.appendChild(el('p', 'empty',
        !products.length ? 'Todavía no hay productos. La dueña los agrega en Almacén.'
        : q ? 'No encontramos productos con esa búsqueda. Prueba con otra palabra o quita el filtro de categoría.'
        : 'No hay productos en esta categoría.'));
      return;
    }
    list.forEach(function (p) { ui.list.appendChild(buildRow(p)); });
  }

  function updateRow(id) {
    var p = byId[id];
    if (!p) return;
    for (var i = 0; i < ui.list.children.length; i++) {
      var old = ui.list.children[i];
      if (old.getAttribute('data-id') !== id) continue;
      var hadFocus = old.contains(document.activeElement);
      var wasMinus = hadFocus && document.activeElement.classList.contains('minus');
      var fresh = buildRow(p);
      ui.list.replaceChild(fresh, old);
      if (hadFocus) { var f = wasMinus ? fresh.querySelector('.minus') : null; (f || fresh.querySelector('.prod')).focus(); }
      return;
    }
  }

  /* ------------------------------------------------------------------
     Ticket
     ------------------------------------------------------------------ */
  function addQty(id, n, w) {
    if (!byId[id] || !(n >= 1)) return;
    ticket[id] = Math.min((ticket[id] || 0) + n, 100000);
    if (w != null) fromWh[id] = w;
    fixWh(id);
    if (order.indexOf(id) === -1) order.push(id);
    afterTicketChange(id);
    say(byId[id].name + ': ' + ticket[id] + ' en la venta');
  }
  // "12 (2 juegos de 6)" cuando el producto se vende por juegos y la cantidad es exacta.
  function packHint(p, q) {
    var k = p.pack > 1 ? p.pack : 1;
    if (k < 2 || q < k || q % k) return '';
    var j = q / k;
    return plural(j, 'juego', 'juegos') + ' de ' + k;
  }

  /* ------------------------------------------------------------------
     Ventana de cantidad: al tocar un producto se elige cuántas unidades
     (o cuántos juegos, si el producto se vende por juegos).
     mode 'add' suma a la venta; mode 'set' cambia la cantidad que ya lleva.
     ------------------------------------------------------------------ */
  function openQty(id, mode, want) {      // want: cantidad con la que se abre (al tocar + o − en la venta)
    var p = byId[id]; if (!p) return;
    if (!(p.price > 0)) { UI.toast('Este producto todavía no tiene precio. El dueño lo pone en Almacén → Editar.', 'bad'); return; }
    mode = mode === 'set' && ticket[id] ? 'set' : 'add';
    var pack = p.pack > 1 ? p.pack : 1;
    var have = ticket[id] || 0;
    var st = { unit: pack > 1 ? 'pack' : 'u', n: 1 };
    var first = want || have;
    if (mode === 'set') { if (pack > 1 && first % pack === 0) st.n = first / pack; else { st.unit = 'u'; st.n = first; } }

    var box = el('div', 'qbox');
    var head = el('div', 'qhead');
    head.appendChild(photoBtn(p, 'line-ph q-ph'));
    var hi = el('div', 'qhead-info');
    hi.appendChild(el('div', 'line-name', p.name));
    hi.appendChild(el('div', 'line-sub num', fmt(p.price) + ' la unidad' + (pack > 1 ? ' · juego de ' + pack + ': ' + fmt(M.lineAmt(pack, p.price)) : '')));
    if (!noCount(p)) hi.appendChild(el('div', 'line-sub num', stockText(p)));
    if (p.samples) hi.appendChild(el('div', 'line-sub num', 'Muestra en la tienda: ' + p.samples + ' (no se vende)'));
    head.appendChild(hi);
    box.appendChild(head);

    var seg = null, segBtns = {};
    if (pack > 1) {
      seg = el('div', 'qseg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Vender por');
      [['pack', 'Juegos de ' + pack], ['u', 'Unidades sueltas']].forEach(function (o) {
        var b = el('button', 'qseg-btn', o[1]); b.type = 'button';
        b.addEventListener('click', function () { st.unit = o[0]; draw(); inp.focus(); inp.select(); });
        segBtns[o[0]] = b; seg.appendChild(b);
      });
      box.appendChild(seg);
    }

    var stepper = el('div', 'qstep');
    var minus = el('button', 'icon-btn qstep-btn', '−'); minus.type = 'button'; minus.setAttribute('aria-label', 'Uno menos');
    var inp = el('input', 'qstep-in num'); inp.type = 'text'; inp.inputMode = 'numeric'; inp.autocomplete = 'off';
    inp.setAttribute('aria-label', 'Cantidad');
    var plus = el('button', 'icon-btn qstep-btn', '+'); plus.type = 'button'; plus.setAttribute('aria-label', 'Uno más');
    var unitLbl = el('span', 'qstep-unit');
    stepper.appendChild(minus); stepper.appendChild(inp); stepper.appendChild(plus); stepper.appendChild(unitLbl);
    box.appendChild(stepper);

    var result = el('p', 'qresult num'); box.appendChild(result);
    var note = el('p', 'hint qnote'); box.appendChild(note);

    // ¿De dónde sale? Las dos casillas siempre suman lo que lleva el cliente.
    // Salen vacías: hasta que no se diga de dónde sale, no se puede agregar (wh null = sin elegir).
    // all: 'w' todo del almacén, 's' todo de la tienda; se respeta aunque cambie la cantidad.
    var src = { wh: null, all: '', last: mode === 'set' ? have : -1 };
    if (mode === 'set') { src.wh = fromWh[id] || 0; src.all = src.wh === have ? 'w' : src.wh === 0 ? 's' : ''; }
    var srcBox = el('div', 'qsrc'); srcBox.setAttribute('role', 'group'); srcBox.setAttribute('aria-label', '¿De dónde sale?');
    srcBox.appendChild(el('p', 'qsrc-title', '¿De dónde sale?'));
    function srcRow(name, hint) {
      var r = el('label', 'qsrc-row'), t = el('span', 'qsrc-name', name);
      t.appendChild(el('span', 'qsrc-have num', hint));
      var i = el('input', 'qsrc-in num'); i.type = 'text'; i.inputMode = 'numeric'; i.autocomplete = 'off';
      i.addEventListener('focus', function () { i.select(); });
      i.addEventListener('blur', function () { draw(); });
      i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); done(); } });
      r.appendChild(t); r.appendChild(i); srcBox.appendChild(r); return i;
    }
    var inS = srcRow('De la tienda', noCount(p) ? '' : 'hay ' + p.store);
    var inW = srcRow('Del almacén', noCount(p) ? '' : 'hay ' + p.warehouse);
    function side() { src.all = src.wh === totalNow() ? 'w' : src.wh === 0 ? 's' : ''; }
    function empty(i) { return !/\d/.test(i.value); }
    function typed(i) { var v = String(i.value).replace(/\D/g, ''); return v === '' ? 0 : Math.min(Number(v), 100000); }
    inS.addEventListener('input', function () { src.wh = empty(inS) ? null : totalNow() - typed(inS); side(); draw(inS); });
    inW.addEventListener('input', function () { src.wh = empty(inW) ? null : typed(inW); side(); draw(inW); });
    var srcBtns = el('div', 'qsrc-btns');
    var srcStore = el('button', 'btn btn-sm', 'Todo de la tienda'); srcStore.type = 'button';
    srcStore.addEventListener('click', function () { src.wh = 0; src.all = 's'; draw(); });
    var srcAll = el('button', 'btn btn-sm', 'Todo del almacén'); srcAll.type = 'button';
    srcAll.addEventListener('click', function () { src.wh = totalNow(); src.all = 'w'; draw(); });
    srcBtns.appendChild(srcStore); srcBtns.appendChild(srcAll);
    srcBox.appendChild(srcBtns);
    box.appendChild(srcBox);
    var warnP = el('p', 'callout'); warnP.hidden = true; box.appendChild(warnP);

    var acts = el('div', 'qacts');
    var cancel = el('button', 'btn', 'Cancelar'); cancel.type = 'button';
    var ok = el('button', 'btn btn-primary', mode === 'set' ? 'Guardar' : 'Agregar a la venta'); ok.type = 'button';
    acts.appendChild(cancel); acts.appendChild(ok);
    box.appendChild(acts);

    function readN() { var v = String(inp.value).replace(/\D/g, ''); return v === '' ? 0 : Math.min(Number(v), 100000); }
    function units() { return st.n * (st.unit === 'pack' ? pack : 1); }
    function totalNow() { return mode === 'set' ? units() : have + units(); }
    function draw(typing) {       // typing: la casilla que se está escribiendo (no se le cambia el texto)
      if (seg) Object.keys(segBtns).forEach(function (k) { segBtns[k].setAttribute('aria-pressed', String(st.unit === k)); });
      if (document.activeElement !== inp || readN() !== st.n) inp.value = st.n ? String(st.n) : '';
      unitLbl.textContent = st.unit === 'pack' ? (st.n === 1 ? 'juego' : 'juegos') : (st.n === 1 ? 'unidad' : 'unidades');
      minus.disabled = st.n <= 1;
      var u = units();
      result.textContent = u ? (st.unit === 'pack' ? '= ' + plural(u, 'unidad', 'unidades') + ' · ' : '') + fmt(M.lineAmt(u, p.price)) : 'Escribe cuántos lleva';
      note.hidden = !(mode === 'add' && have);
      note.textContent = 'Ya lleva ' + have + ' en esta venta. Se suman y quedarían ' + (have + u) + '.';
      var total = mode === 'set' ? u : have + u;
      // Si cambia la cantidad y salía de los dos lados, hay que volver a decir el reparto.
      if (total !== src.last) src.wh = src.all === 'w' ? total : src.all === 's' ? 0 : null;
      src.last = total;
      var none = src.wh === null, s = none ? 0 : total - src.wh, bad = '';
      if (inS !== typing) inS.value = none ? '' : String(Math.max(0, s));
      if (inW !== typing) inW.value = none ? '' : String(Math.max(0, src.wh));
      if (tooMany(p, total)) bad = overText(p) + '. No se puede vender más de lo que hay.';
      else if (none) bad = u ? 'Pon de dónde sale: de la tienda, del almacén o una parte de cada uno.' : '';
      else if (src.wh < 0 || s < 0) bad = 'Entre la tienda y el almacén tienen que sumar ' + total + '.';
      else if (!noCount(p) && src.wh > p.warehouse) bad = 'En el almacén solo hay ' + p.warehouse + '. Pon el resto en «De la tienda».';
      else if (!noCount(p) && s > p.store) bad = 'En la tienda solo hay ' + p.store + '. Pon el resto en «Del almacén».';
      srcBox.hidden = !u || tooMany(p, total);
      srcAll.hidden = !noCount(p) && p.warehouse < total; srcAll.setAttribute('aria-pressed', String(src.all === 'w'));
      srcStore.hidden = !noCount(p) && p.store < total; srcStore.setAttribute('aria-pressed', String(src.all === 's'));
      warnP.hidden = !bad; warnP.textContent = bad;
      ok.disabled = !u || none || !!bad;
    }
    inp.addEventListener('input', function () { st.n = readN(); draw(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); done(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); st.n = Math.min(st.n + 1, 100000); draw(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); st.n = Math.max(1, st.n - 1); draw(); }
    });
    minus.addEventListener('click', function () { st.n = Math.max(1, st.n - 1); draw(); });
    plus.addEventListener('click', function () { st.n = Math.min(st.n + 1, 100000); draw(); });
    cancel.addEventListener('click', function () { UI.modal.close(); });
    function done() {
      var u = units(); if (!u) { inp.focus(); return; }
      if (ok.disabled) { if (src.wh === null && !srcBox.hidden) inS.focus(); return; }
      var w = src.wh;
      UI.modal.close();
      if (mode === 'set') setQty(id, u, w); else addQty(id, u, w);
    }
    ok.addEventListener('click', done);

    draw();
    UI.modal.open(mode === 'set' ? 'Cambiar cantidad' : '¿Cuántos lleva?', box);
    inp.focus(); inp.select();
  }

  /* ------------------------------------------------------------------
     Panel de la venta actual (a la derecha en la laptop)
     ------------------------------------------------------------------ */
  function buildSalePanel() {
    var a = el('aside', 'salepanel'); a.setAttribute('aria-label', 'Venta actual');
    var h = el('div', 'sp-head');
    h.appendChild(el('h2', 'sp-title', 'Venta actual'));
    ui.spCount = el('span', 'sp-count muted'); h.appendChild(ui.spCount);
    a.appendChild(h);
    ui.spEmpty = el('p', 'sp-empty muted', 'Toca un producto de la izquierda para agregarlo a la venta.');
    a.appendChild(ui.spEmpty);
    ui.spLines = el('ul', 'sp-lines'); a.appendChild(ui.spLines);
    ui.spFoot = el('div', 'sp-foot');
    var tr = el('div', 'sp-row sp-total'); tr.appendChild(el('span', 'total-label', 'Total')); ui.spTotal = el('span', 'num'); tr.appendChild(ui.spTotal);
    ui.spFoot.appendChild(tr);
    ui.spCreditRow = el('div', 'sp-row'); ui.spCreditRow.appendChild(el('span', null, 'Crédito por el cambio')); ui.spCredit = el('span', 'num'); ui.spCreditRow.appendChild(ui.spCredit);
    ui.spFoot.appendChild(ui.spCreditRow);
    ui.spDueRow = el('div', 'sp-row sp-total'); ui.spDueRow.appendChild(el('span', 'total-label', 'A cobrar')); ui.spDue = el('span', 'num'); ui.spDueRow.appendChild(ui.spDue);
    ui.spFoot.appendChild(ui.spDueRow);
    var go = el('button', 'btn btn-primary btn-block btn-cobrar', 'Terminar venta'); go.type = 'button';
    go.addEventListener('click', openSheet);
    ui.spFoot.appendChild(go);
    ui.spClear = el('button', 'link-btn sp-clear', 'Vaciar la venta'); ui.spClear.type = 'button';
    UI.armConfirm(ui.spClear, 'Toca otra vez para vaciarla', function () {
      var ids = order.slice(); ticket = {}; fromWh = {}; order = []; saveDraft();
      ids.forEach(updateRow); renderCartbar(); if (sheet) sheet.refresh();
    });
    ui.spFoot.appendChild(ui.spClear);
    a.appendChild(ui.spFoot);
    return a;
  }
  function renderSale() {
    if (!ui.spLines) return;
    var act = document.activeElement, keep = null;
    if (act && ui.spLines.contains(act)) keep = { id: act.getAttribute('data-id'), a: act.getAttribute('data-act') };
    UI.clear(ui.spLines);
    var n = ticketCount();
    ui.spEmpty.hidden = n > 0; ui.spFoot.hidden = n === 0;
    ui.spCount.textContent = n ? plural(n, 'artículo', 'artículos') : '';
    order.forEach(function (id) {
      var p = byId[id]; if (!p) return;
      var q = ticket[id];
      var li = el('li', 'sp-line');
      li.appendChild(photoBtn(p, 'line-ph'));
      var info = el('div', 'line-info');
      info.appendChild(el('div', 'line-name', p.name));
      var ph = packHint(p, q);
      info.appendChild(el('div', 'line-sub num', q + ' × ' + fmt(p.price) + (ph ? ' · ' + ph : '')));
      if (tooMany(p, q)) info.appendChild(el('div', 'line-warn', overText(p)));
      else info.appendChild(el('div', 'line-from num', whereText(q, fromWh[id] | 0)));
      li.appendChild(info);
      li.appendChild(el('div', 'sp-amt num', fmt(M.lineAmt(q, p.price))));
      var step = el('div', 'step');
      function b(txt, act, label, fn) {
        var x = el('button', 'icon-btn' + (act === 'qty' ? ' step-qty' : ''), txt); x.type = 'button';
        x.setAttribute('aria-label', label); x.setAttribute('data-id', id); x.setAttribute('data-act', act);
        x.addEventListener('click', fn); step.appendChild(x);
      }
      b('−', 'minus', 'Quitar uno de ' + p.name, function () { setQty(id, q - 1); });
      b(String(q), 'qty', 'Cambiar la cantidad de ' + p.name + ' (lleva ' + q + ')', function () { openQty(id, 'set'); });
      b('+', 'plus', 'Agregar uno de ' + p.name, function () { setQty(id, q + 1); });
      b('✕', 'rm', 'Quitar ' + p.name + ' de la venta', function () { setQty(id, 0); });
      li.appendChild(step);
      ui.spLines.appendChild(li);
    });
    ui.spTotal.textContent = fmt(ticketTotal());
    ui.spCreditRow.hidden = !(credit > 0); ui.spDueRow.hidden = !(credit > 0);
    ui.spCredit.textContent = '−' + fmt(Math.min(credit, ticketTotal()));
    ui.spDue.textContent = fmt(dueNow());
    if (keep) {
      var f = ui.spLines.querySelector('[data-id="' + keep.id + '"][data-act="' + keep.a + '"]') || ui.spLines.querySelector('[data-act="' + keep.a + '"]');
      if (f) f.focus(); else if (ui.search) ui.search.focus();
    }
  }
  function setQty(id, q, w) {
    var p = byId[id], old = ticket[id] || 0;
    if (q < 1) { delete ticket[id]; delete fromWh[id]; order = order.filter(function (x) { return x !== id; }); }
    else if (p && q > old && tooMany(p, q)) { toast(overText(p) + '.', 'bad'); return; }
    else {
      // Con + y −, sigue saliendo del mismo lado. Si sale de los dos, o ya no alcanza, se pregunta.
      if (w == null && p) {
        var cur = fromWh[id] | 0;
        if (cur === old && (noCount(p) || q <= p.warehouse)) w = q;
        else if (cur === 0 && (noCount(p) || q <= p.store)) w = 0;
        else { openQty(id, 'set', q); return; }
      }
      ticket[id] = Math.min(q, 100000);
      if (w != null) fromWh[id] = w;
      fixWh(id);
    }
    afterTicketChange(id);
  }
  function clearTicket() { ticket = {}; fromWh = {}; order = []; credit = 0; saveDraft(); }
  function renderCredit() {
    if (!ui.credit) return;
    UI.clear(ui.credit);
    ui.credit.hidden = !(credit > 0);
    if (!(credit > 0)) return;
    ui.credit.appendChild(el('strong', null, 'Cambio en curso. '));
    ui.credit.appendChild(el('span', null, 'El cliente tiene ' + fmt(credit) + ' a su favor por lo que devolvió. Elige el producto nuevo y cobra solo la diferencia.'));
    var drop = el('button', 'link-btn', 'Quitar el crédito'); drop.type = 'button';
    UI.armConfirm(drop, 'Toca otra vez para quitarlo', function () { credit = 0; saveDraft(); renderCredit(); renderCartbar(); if (sheet) sheet.refresh(); });
    ui.credit.appendChild(document.createTextNode(' ')); ui.credit.appendChild(drop);
  }
  function afterTicketChange(id) {
    saveDraft();
    updateRow(id);
    renderCartbar();
    if (sheet) sheet.refresh();
  }
  function renderCartbar() {
    renderCredit();
    renderSale();
    var n = ticketCount();
    var show = n > 0 && view.tab === 'vender';
    ui.cartbar.hidden = !show;
    ui.main.classList.toggle('has-bar', show);
    ui.cartCount.textContent = plural(n, 'artículo', 'artículos');
    ui.cartTotal.textContent = credit > 0 ? 'A cobrar ' + fmt(dueNow()) : fmt(ticketTotal());
  }

  /* ------------------------------------------------------------------
     Cobrar (hoja desde abajo)
     ------------------------------------------------------------------ */
  function openSheet() {
    if (!ticketCount() || sheet) return;
    var st = { amounts: { cash_mn: '', cash_usd: '', transfer: '' }, submitting: false, confirmShort: false };
    var returnTo = document.activeElement;

    var overlay = el('div', 'sheet');
    var scrim = el('div', 'sheet-scrim');
    var card = el('div', 'sheet-card');
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-labelledby', 'sheetTitle');

    var top = el('div', 'modal-top');
    var h = el('h2', null, 'Cobrar'); h.id = 'sheetTitle';
    var x = el('button', 'x-btn'); x.type = 'button'; x.setAttribute('aria-label', 'Cerrar');
    x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 5l14 14M19 5L5 19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    top.appendChild(h); top.appendChild(x);
    card.appendChild(top);

    var lines = el('div', 'lines'); card.appendChild(lines);
    var warn = el('p', 'callout'); warn.hidden = true; card.appendChild(warn);

    var totalRow = el('div', 'total-row');
    totalRow.appendChild(el('span', 'total-label', 'Total'));
    var totalVal = el('span', 'total-val num'); totalRow.appendChild(totalVal);
    card.appendChild(totalRow);
    var creditRow = el('div', 'total-row total-sub'); creditRow.hidden = true;
    creditRow.appendChild(el('span', 'total-label', 'Crédito por el cambio'));
    var creditVal = el('span', 'total-val num'); creditRow.appendChild(creditVal);
    card.appendChild(creditRow);
    var dueRow = el('div', 'total-row'); dueRow.hidden = true;
    dueRow.appendChild(el('span', 'total-label', 'A cobrar'));
    var dueVal = el('span', 'total-val num'); dueRow.appendChild(dueVal);
    card.appendChild(dueRow);

    // forma de pago: una fila por forma, se pueden mezclar (por ejemplo una parte en MN y otra en USD)
    var payField = el('div', 'field');
    var payLabel = el('span', 'flabel', 'Cómo pagó el cliente'); payLabel.id = 'payLabel';
    payField.appendChild(payLabel);
    payField.appendChild(el('p', 'hint', 'Escribe lo que recibiste en cada forma. Puedes mezclar.'));
    var pmRows = el('div', 'pm-rows'); pmRows.setAttribute('role', 'group'); pmRows.setAttribute('aria-labelledby', 'payLabel');
    var pmInputs = {}, pmErrs = {}, pmFills = {};
    M.PAY_METHODS.forEach(function (m) {
      var row = el('div', 'pm-row');
      var lab = el('label', 'pm-label', m.label); lab.htmlFor = 'pm-' + m.id;
      var line = el('div', 'pm-line');
      var inp = UI.input('text', '', 14); inp.id = 'pm-' + m.id; inp.inputMode = 'decimal'; inp.placeholder = '0';
      inp.addEventListener('input', function () {
        st.amounts[m.id] = inp.value; st.confirmShort = false; pmErrs[m.id].hidden = true; payErr.hidden = true; drawPay();
      });
      var unit = el('span', 'pm-unit', m.cur);
      var fill = el('button', 'btn btn-sm pm-fill', 'Todo'); fill.type = 'button';
      fill.setAttribute('aria-label', 'Cobrar todo lo que falta en ' + m.label);
      fill.addEventListener('click', function () {
        var others = currentPayments(m.id);
        var left = M.payStatus(dueNow(), others, settings).left;
        var v = left > 0 ? M.suggestPay(left, m.id, settings) : null;
        if (v != null && v > 0) { inp.value = amountText(v); st.amounts[m.id] = inp.value; st.confirmShort = false; pmErrs[m.id].hidden = true; payErr.hidden = true; drawPay(); }
        inp.focus();
      });
      line.appendChild(inp); line.appendChild(unit); line.appendChild(fill);
      var er = el('p', 'err'); er.hidden = true; er.setAttribute('role', 'alert');
      row.appendChild(lab); row.appendChild(line); row.appendChild(er);
      pmRows.appendChild(row);
      pmInputs[m.id] = inp; pmErrs[m.id] = er; pmFills[m.id] = fill;
    });
    payField.appendChild(pmRows);
    var payStat = el('p', 'paystat'); payStat.setAttribute('role', 'status'); payStat.setAttribute('aria-live', 'polite');
    payField.appendChild(payStat);
    var payErr = el('p', 'err'); payErr.hidden = true; payErr.setAttribute('role', 'alert');
    payField.appendChild(payErr);
    card.appendChild(payField);

    // pagos que se han escrito (ignora vacíos, ceros y lo que no se entiende), sin contar la forma 'skip'
    function currentPayments(skip) {
      var out = [];
      M.PAY_METHODS.forEach(function (m) {
        if (m.id === skip) return;
        var v = parseAmount(st.amounts[m.id]);
        if (v != null && v > 0) out.push({ method: m.id, amount: v });
      });
      return out;
    }
    function otherCur(cur) { return cur === 'USD' ? 'MN' : 'USD'; }
    // "Falta: 4.00 USD (1,600.00 MN)" con la tasa de la tienda
    function leftText(v) {
      var base = M.baseCur(settings), t = fmt(round2(v));
      if (base && settings.mnPerUsd > 0) {
        var oc = otherCur(base);
        t += ' (' + curMoney(round2(base === 'USD' ? v * settings.mnPerUsd : v / settings.mnPerUsd), oc) + ')';
      }
      return t;
    }

    var noteIn = el('textarea'); noteIn.rows = 2; noteIn.maxLength = 200;
    card.appendChild(UI.field('Nota (opcional)', noteIn));

    var general = el('p', 'err'); general.hidden = true; general.setAttribute('role', 'alert');
    card.appendChild(general);

    var actions = el('div', 'actions actions-col');
    var go = el('button', 'btn btn-primary btn-block btn-cobrar', 'Registrar venta'); go.type = 'submit';
    var back = el('button', 'btn btn-block btn-quiet', 'Seguir vendiendo'); back.type = 'button';
    actions.appendChild(go); actions.appendChild(back);
    card.appendChild(actions);

    overlay.appendChild(scrim); overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    function drawPay() {
      var total = dueNow(), pays = currentPayments(null);
      var stt = M.payStatus(total, pays, settings);
      M.PAY_METHODS.forEach(function (m) {
        pmFills[m.id].hidden = !(M.baseCur(settings) && (M.baseCur(settings) === m.cur || settings.mnPerUsd > 0));
      });
      payStat.className = 'paystat';
      if (!pays.length && total <= 0.005 && credit > 0) {
        var extra = round2(credit - ticketTotal());
        payStat.textContent = 'El crédito del cambio cubre todo: no hay que cobrar nada ✓' + (extra > 0.005 ? ' Sobran ' + fmt(extra) + ' a favor del cliente: devuélveselos o déjalos para otra compra.' : '');
        payStat.classList.add('ok');
      } else if (!pays.length) {
        payStat.textContent = M.baseCur(settings) ? 'Total a cobrar: ' + leftText(total) : 'Total: ' + fmt(total) + '. Escribe lo que recibiste en cada forma.';
      } else if (!stt.known) {
        payStat.textContent = 'Total: ' + fmt(total) + '. Revisa que lo recibido cubra el total.';
      } else if (stt.left > 0.005) {
        payStat.textContent = 'Falta cobrar: ' + leftText(stt.left); payStat.classList.add('warn');
      } else if (stt.left < -0.005) {
        payStat.textContent = 'Cobrado de más. Cambio a devolver: ' + leftText(-stt.left); payStat.classList.add('info');
      } else {
        payStat.textContent = 'Cobrado completo ✓'; payStat.classList.add('ok');
      }
    }

    function drawLines() {
      UI.clear(lines);
      var over = false, slip = false;
      order.forEach(function (id) {
        var p = byId[id]; if (!p) return;
        var q = ticket[id];
        var line = el('div', 'line');
        line.appendChild(thumb(p, 'line-ph'));
        var info = el('div', 'line-info');
        info.appendChild(el('div', 'line-name', p.name));
        info.appendChild(el('div', 'line-sub num', q + ' × ' + fmt(p.price) + ' = ' + fmt(M.lineAmt(q, p.price))));
        if (tooMany(p, q)) { over = true; info.appendChild(el('div', 'line-warn', overText(p))); }
        else {
          if (fromWh[id] > 0) slip = true;
          info.appendChild(el('div', 'line-from num', whereText(q, fromWh[id] | 0)));
        }
        var step = el('div', 'step');
        var m1 = el('button', 'icon-btn', '−'); m1.type = 'button'; m1.setAttribute('aria-label', 'Quitar uno de ' + p.name);
        m1.addEventListener('click', function () { setQty(id, q - 1); });
        var qn = el('span', 'step-qty num', String(q));
        var p1 = el('button', 'icon-btn', '+'); p1.type = 'button'; p1.setAttribute('aria-label', 'Agregar uno de ' + p.name);
        p1.addEventListener('click', function () { setQty(id, q + 1); });
        var rm = el('button', 'icon-btn', '✕'); rm.type = 'button'; rm.setAttribute('aria-label', 'Quitar ' + p.name + ' del ticket');
        rm.addEventListener('click', function () { setQty(id, 0); });
        step.appendChild(m1); step.appendChild(qn); step.appendChild(p1); step.appendChild(rm);
        line.appendChild(info); line.appendChild(step);
        lines.appendChild(line);
      });
      slip = slip && !isOwner();
      warn.hidden = !over && !slip;
      warn.className = 'callout' + (over ? '' : ' callout-slip');
      warn.textContent = over ? 'Hay productos con más cantidad de la que queda. Baja la cantidad para poder registrar la venta.'
        : 'Lleva mercancía del almacén. Al registrar te sale el número para escribir el vale.';
      go.disabled = over || st.submitting;
    }

    function refresh() {
      if (!ticketCount()) { close(); return; }
      drawLines();
      totalVal.textContent = fmt(ticketTotal());
      creditRow.hidden = !(credit > 0); dueRow.hidden = !(credit > 0);
      creditVal.textContent = '−' + fmt(Math.min(credit, ticketTotal()));
      dueVal.textContent = fmt(dueNow());
      drawPay();
    }

    function focusables() {
      return Array.prototype.filter.call(card.querySelectorAll('button, input, select, textarea'), function (n) { return !n.disabled && n.offsetParent !== null; });
    }
    function onKey(e) {
      if (e.key === 'Escape' && !st.submitting) { close(); return; }
      if (e.key !== 'Tab') return;
      var f = focusables(); if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    function close() {
      if (st.submitting) return;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      document.body.style.overflow = '';
      sheet = null;
      if (returnTo && document.contains(returnTo) && returnTo.focus) returnTo.focus();
    }
    sheet = { refresh: refresh, close: close, isSubmitting: function () { return st.submitting; } };
    document.addEventListener('keydown', onKey);
    x.addEventListener('click', close); back.addEventListener('click', close); scrim.addEventListener('click', close);

    function submit() {
      if (st.submitting || go.disabled) return;
      general.hidden = true;
      var ok = true, pays = [], firstBad = null;
      M.PAY_METHODS.forEach(function (m) {
        var raw = String(st.amounts[m.id] || '').trim();
        pmErrs[m.id].hidden = true;
        if (raw === '') return;
        var v = parseAmount(raw);
        if (v == null) {
          pmErrs[m.id].textContent = 'Escribe un monto válido, por ejemplo 1800 o 1800.50 (sin comas de miles).';
          pmErrs[m.id].hidden = false; ok = false; if (!firstBad) firstBad = pmInputs[m.id];
        } else if (v > 0) pays.push({ method: m.id, amount: v });
      });
      if (ok && !pays.length && dueNow() > 0.005) {
        payErr.textContent = 'Escribe cuánto pagó el cliente en al menos una forma de pago.'; payErr.hidden = false; ok = false; firstBad = pmInputs.cash_mn;
      }
      if (!ok) { if (firstBad) firstBad.focus(); return; }
      // Si el sistema sabe cuánto debía pagar y falta, se pide confirmar (un toque más).
      var stt = M.payStatus(dueNow(), pays, settings);
      if (stt.known && stt.left > Math.max(0.01, dueNow() * 0.005) && !st.confirmShort) {
        st.confirmShort = true;
        payErr.textContent = 'Falta cobrar ' + leftText(stt.left) + '. Si el cliente pagó menos, toca otra vez «Registrar venta».';
        payErr.hidden = false; return;
      }
      payErr.hidden = true;

      var sale = {
        id: M.uuid(),                               // se genera ANTES de enviar: un reenvío no duplica
        soldAt: new Date().toISOString(),
        note: ((credit > 0 ? 'Cambio (crédito ' + fmt(Math.min(credit, ticketTotal())) + ')' + (noteIn.value.trim() ? ' · ' : '') : '') + noteIn.value.trim()).slice(0, 200),
        payments: pays,
        total: ticketTotal(),
        items: order.map(function (id) { return { productId: id, qty: ticket[id], wh: fromWh[id] | 0, name: byId[id].name, code: byId[id].code, unitPrice: byId[id].price }; })
      };
      st.submitting = true; go.disabled = true; back.disabled = true; x.disabled = true; go.textContent = 'Registrando…';

      // Antes de enviar, la venta se guarda en el equipo: si se va la luz a mitad, no se pierde ni se cobra dos veces.
      sale.state = 'sending'; sale.error = '';
      queue.push(sale);
      if (!saveQueue()) {
        queue.pop(); st.submitting = false; go.disabled = false; back.disabled = false; x.disabled = false; go.textContent = 'Registrar venta';
        general.textContent = 'No se pudo guardar la venta en este equipo (falta espacio). Libera espacio e inténtalo otra vez.';
        general.hidden = false; return;
      }
      draftSentId = sale.id; saveDraft();
      function dropSending() { draftSentId = ''; queue = queue.filter(function (q) { return q.id !== sale.id; }); saveQueue(); }

      function unlock() { dropSending(); saveDraft(); st.submitting = false; go.disabled = false; back.disabled = false; x.disabled = false; go.textContent = 'Registrar venta'; }

      withTimeout(api.registerSale(toPayload(sale)), SEND_TIMEOUT_MS).then(function (res) {
        st.submitting = false;
        dropSending(); clearTicket(); close();
        applyResultItems(res.items); rebuildProducts();
        todaySales = null;
        renderAfterSale();
        if (!res.needsSlip) toast('Venta ' + (res.number ? 'N.º ' + res.number + ' ' : '') + 'registrada · ' + fmt(res.total), 'ok');
        if (res.needsSlip) slipDialog({ number: res.number, soldAt: sale.soldAt, items: sale.items, hasShortage: res.hasShortage });
        else if (res.hasShortage) shortageNotice();
        sync();
        if (view.tab === 'hoy') loadToday();
      }, function (e) {
        var code = e && e.code;
        if (code === 'network' || code === 'auth') {
          // No se pierde: queda guardada en el teléfono y se envía sola.
          sale.state = 'pending'; sale.error = '';
          draftSentId = ''; saveQueue();
          if (code === 'auth') authProblem = true;
          st.submitting = false;
          clearTicket(); close();
          rebuildProducts(); renderAfterSale();
          if (!isOwner() && sale.items.some(function (i) { return i.wh > 0; })) slipDialog({ id: sale.id, soldAt: sale.soldAt, items: sale.items });
          toast(code === 'auth' ? 'Tu sesión terminó. La venta quedó guardada: sal y entra otra vez para enviarla.' : 'Sin conexión: venta guardada, se enviará sola', 'bad');
          return;
        }
        unlock();
        general.textContent = M.errorText(e);
        general.hidden = false;
      });
    }
    go.addEventListener('click', submit);
    card.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') { e.preventDefault(); submit(); }
    });

    refresh();
    setTimeout(function () { var f = pmInputs.cash_mn; if (f) f.focus(); }, 0);
  }

  function toPayload(s) {
    return {
      id: s.id, soldAt: s.soldAt, note: s.note || '', payments: M.normPayments(s),
      items: s.items.map(function (i) { return { productId: i.productId, qty: i.qty, wh: i.wh }; })
    };
  }
  function toast(msg, kind) { UI.toast(msg, kind); }
  function renderAfterSale() { renderBanners(); renderList(); renderCartbar(); if (view.tab === 'hoy') renderHoy(); }

  // Clave corta para el vale cuando la venta se hizo sin internet y todavía no tiene número.
  function slipKey(id) { return String(id || '').replace(/-/g, '').slice(0, 4).toUpperCase(); }
  // El vale que el vendedor copia a mano y entrega en el almacén.
  function slipDialog(s) {
    var box = el('div', 'slipbox');
    box.appendChild(el('p', 'slip-lead', (s.number && !s.id ? 'Venta registrada ✓ ' : '') + 'Copia esto en un papel y entrégalo en el almacén. Sin vale no se entrega nada.'));
    var v = el('div', 'slip');
    v.appendChild(el('div', 'slip-num num', s.number ? 'Venta N.º ' + s.number : 'Clave ' + slipKey(s.id)));
    v.appendChild(el('div', 'slip-date num', M.fmtDateTime(s.soldAt)));
    var ul = el('ul', 'slip-items');
    s.items.forEach(function (i) {
      if (!(i.wh > 0)) return;
      var li = el('li'); li.appendChild(el('strong', 'num', i.wh + ' × ' + (i.code || i.name)));
      if (i.code) li.appendChild(el('span', null, i.name));
      ul.appendChild(li);
    });
    v.appendChild(ul);
    v.appendChild(el('div', 'slip-sign', 'Tu firma'));
    box.appendChild(v);
    if (!s.number) box.appendChild(el('p', 'hint', 'No hay internet: escribe la clave en vez del número. La venta se envía sola cuando vuelva.'));
    if (s.hasShortage) box.appendChild(el('p', 'callout', 'El sistema tenía menos cantidad de la que vendiste. Avisa al dueño.'));
    var ok = el('button', 'btn btn-primary btn-block', 'Ya escribí el vale'); ok.type = 'button';
    ok.addEventListener('click', function () { UI.modal.close(); });
    box.appendChild(ok);
    UI.modal.open('Vale para el almacén', box);
  }

  function shortageNotice() {
    var box = el('div');
    box.appendChild(el('p', null, 'No había suficiente en el sistema para esta venta. Avisa a la dueña para corregir el inventario.'));
    var ok = el('button', 'btn btn-primary btn-block', 'OK'); ok.type = 'button';
    ok.addEventListener('click', function () { UI.modal.close(); });
    box.appendChild(ok);
    UI.modal.open('Aviso', box);
  }

  /* ------------------------------------------------------------------
     Enviar las ventas pendientes (una a una, de la más antigua a la más nueva)
     ------------------------------------------------------------------ */
  function sync(manual) {
    if (syncing) return Promise.resolve();
    var list = pendingList().sort(function (a, b) { return new Date(a.soldAt) - new Date(b.soldAt); });
    if (!list.length) return Promise.resolve();
    syncing = true;
    var sent = 0, shortage = 0, stopped = '';

    function step(i) {
      if (i >= list.length || stopped) return Promise.resolve();
      var q = list[i];
      function done(res) {
        queue = queue.filter(function (x) { return x.id !== q.id; });
        saveQueue();
        if (res) applyResultItems(res.items);
        sent++; if (res && res.hasShortage) shortage++;
      }
      return withTimeout(api.registerSale(toPayload(q)), SEND_TIMEOUT_MS).then(done, function (e) {
        var code = e && e.code;
        if (code === 'duplicate') { done(null); return; }              // ya estaba registrada
        if (code === 'network') { stopped = 'network'; return; }       // sigue sin conexión: se reintenta luego
        if (code === 'auth' || code === 'forbidden') { stopped = 'auth'; return; }
        q.state = 'problem'; q.error = M.errorText(e); saveQueue();    // error que no se arregla solo
      }).then(function () { return step(i + 1); });
    }
    return step(0).then(function () {
      syncing = false;
      if (!session) return;
      if (stopped === 'auth') authProblem = true; else if (!stopped) authProblem = false;
      rebuildProducts(); renderBanners(); renderList(); renderCartbar();
      if (view.tab === 'hoy') renderHoy();
      if (sent) {
        toast(plural(sent, 'venta pendiente enviada', 'ventas pendientes enviadas'), 'ok');
        loadCatalog(false); todaySales = null; if (view.tab === 'hoy') loadToday();
      } else if (manual && stopped === 'network') {
        toast('Todavía no hay conexión. Se intentará otra vez.', 'bad');
      }
      if (shortage) shortageNotice();
    });
  }

  /* ------------------------------------------------------------------
     HOY
     ------------------------------------------------------------------ */
  function dayKeyNow() { var d = new Date(); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }

  function loadToday() {
    if (!api || !session) return Promise.resolve();
    if (todayLoading) { todayDirty = true; return Promise.resolve(); }   // hay una carga en curso: se repite al terminar
    todayLoading = true; todayDirty = false; todayKey = dayKeyNow();
    renderHoy();
    var dk = new Date(), day = dk.getFullYear() + '-' + ('0' + (dk.getMonth() + 1)).slice(-2) + '-' + ('0' + dk.getDate()).slice(-2);
    var cnt = api.listCashCounts({ from: day, to: day }).then(function (l) { return l; }, function () { return null; });
    return Promise.all([api.listSales(M.dayRange(0)), cnt]).then(function (r) {
      if (r[1]) closedAt = r[1].reduce(function (a, c) { return c.day === day && c.at > a ? c.at : a; }, '');
      if (!todayDirty) { todaySales = r[0]; todayError = ''; }
    }, function (e) {
      if (!todayDirty) todayError = e && e.code === 'network' ? 'Sin conexión: no se pueden ver las ventas ya enviadas.' : M.errorText(e);
    }).then(function () {
      todayLoading = false;
      if (!session) return;
      if (todayDirty) { todayDirty = false; loadToday(); return; }
      renderHoy();
    });
  }

  function itemsText(items) {
    return items.map(function (i) { return i.qty + ' × ' + i.name; }).join(', ');
  }
  function localToSale(q) {
    return { id: q.id, local: true, state: q.state, error: q.error, soldAt: q.soldAt, total: q.total, items: q.items,
             payments: M.normPayments(q), voidedAt: null, hasShortage: false };
  }

  // El vendedor no puede tocar una venta hecha antes del cierre (el servidor también lo impide).
  function isClosed(s) { return !isOwner() && !s.local && !!closedAt && new Date(s.createdAt) <= new Date(closedAt); }

  function openCierre(all) {
    var pend = all.filter(function (s) { return s.local && s.state === 'pending'; }).length;
    var prob = all.filter(function (s) { return s.state === 'problem'; }).length;
    var note = '';
    if (pend) note += 'Incluye ' + plural(pend, 'venta pendiente de enviar', 'ventas pendientes de enviar') + ' (se enviarán al volver el internet). ';
    if (prob) note += plural(prob, 'venta con problema no está', 'ventas con problema no están') + ' incluida.';
    var list = all.filter(function (s) { return s.state !== 'problem'; });
    var now = new Date();
    var label = now.toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    var day = now.getFullYear() + '-' + ('0' + (now.getMonth() + 1)).slice(-2) + '-' + ('0' + now.getDate()).slice(-2);
    var rng = M.dayRange(0);
    // El cuadre de caja lo calcula el servidor con las ventas ya enviadas: si hay ventas sin enviar, se espera.
    var unsent = all.filter(function (s) { return s.local; }).length;
    Cierre.open({
      sales: list, settings: settings, label: label, note: note.trim(), fileDate: day,
      cuadre: { api: api, day: day, from: rng.from, to: rng.to, pending: unsent, seller: session ? session.name : '', locks: !isOwner(),
                onSaved: function () { loadToday(); } }
    });
  }

  function renderHoy() {
    if (!ui.hoyBody) return;
    var b = UI.clear(ui.hoyBody);
    var server = todaySales || [];
    var seen = {}; server.forEach(function (s) { seen[s.id] = true; });
    var locals = queue.filter(function (q) { return !seen[q.id] && q.state !== 'sending'; }).map(localToSale);
    var all = server.concat(locals).sort(function (a, c) { return new Date(c.soldAt) - new Date(a.soldAt); });

    // cifras: no cuentan las anuladas ni las que tienen problema
    var counted = all.filter(function (s) { return !s.voidedAt && s.state !== 'problem'; });
    var total = 0, returned = 0, by = M.netTotals(counted);
    counted.forEach(function (s) { total += s.total; returned += M.returnedValue(s); });
    total = round2(total); returned = round2(returned);

    var stats = el('div', 'stats');
    var tiles = [['Ventas', String(counted.length)], [returned > 0 ? 'Vendido (sin lo devuelto)' : 'Total vendido', fmt(round2(total - returned))]];
    if (returned > 0) tiles.push(['Devuelto', fmt(returned)]);
    tiles.forEach(function (t) {
      var s = el('div', 'stat'); s.appendChild(el('div', 'stat-label', t[0])); s.appendChild(el('div', 'stat-value num' + (t[1].length > 12 ? ' stat-value-xl' : t[1].length > 8 ? ' stat-value-l' : ''), t[1])); stats.appendChild(s);
    });
    b.appendChild(stats);

    var payCard = el('div', 'card paycard');
    payCard.appendChild(el('h2', 'section-title', returned > 0 ? 'En caja por forma de pago (ya sin lo devuelto)' : 'Cobrado por forma de pago'));
    M.PAY_METHODS.forEach(function (m) {
      var r = el('div', 'payrow' + (by[m.id].amt ? '' : ' zero'));
      r.appendChild(el('span', null, m.label));
      r.appendChild(el('span', 'num', curMoney(round2(by[m.id].amt), m.cur)));
      payCard.appendChild(r);
    });
    var nx = all.filter(function (s) { return s.state === 'problem'; }).length;
    if (nx) payCard.appendChild(el('p', 'hint', plural(nx, 'venta con problema no está', 'ventas con problema no están') + ' en estas cifras.'));
    b.appendChild(payCard);

    var cz = el('button', 'btn btn-block btn-cierre', 'Cierre del día'); cz.type = 'button';
    cz.disabled = !counted.length && !all.some(function (s) { return s.voidedAt; });
    cz.addEventListener('click', function () { openCierre(all); });
    b.appendChild(cz);

    if (todayError) b.appendChild(el('p', 'callout', todayError));
    if (todayLoading && todaySales == null) {
      var sp = el('div', 'center-note'); sp.appendChild(el('div', 'spinner')); sp.appendChild(el('p', null, 'Cargando ventas…')); b.appendChild(sp);
      return;
    }

    b.appendChild(el('h2', 'section-title list-title', 'Ventas de hoy'));
    if (!all.length) { b.appendChild(el('p', 'empty', 'Todavía no hay ventas hoy.')); return; }
    var ul = el('ul', 'salelist');
    all.forEach(function (s) { ul.appendChild(saleCard(s)); });
    b.appendChild(ul);
  }

  function openReturn(s) {
    Devolucion.open({
      api: api, sale: s, settings: settings,
      packOf: function (id) { return byId[id] ? byId[id].pack : 1; },
      onDone: function (res, info) {
        todaySales = null; loadToday(); loadCatalog(false);
        if (info.mode === 'exchange') {
          // el valor de lo devuelto queda como crédito para la venta nueva (solo informativo: no lo guarda la base de datos)
          credit = round2(credit + info.total); saveDraft(); renderCartbar();
          toast('Cambio registrado. Elige el producto nuevo: ya hay ' + fmt(credit) + ' de crédito.', 'ok');
          showTab('vender');
        } else {
          toast(res && res.duplicate ? 'Esa devolución ya estaba registrada.' : 'Devolución registrada.', 'ok');
        }
      }
    });
  }

  function saleCard(s) {
    var li = el('li', 'sale' + (s.voidedAt ? ' void' : '') + (s.state === 'problem' ? ' problem' : ''));
    var head = el('div', 'sale-head');
    head.appendChild(el('span', 'sale-time num', (s.number ? 'N.º ' + s.number + ' · ' : '') + M.fmtTime(s.soldAt)));
    var badges = el('span', 'sale-badges');
    if (s.local && s.state === 'pending') badges.appendChild(el('span', 'badge badge-warn', 'Pendiente'));
    if (s.state === 'problem') badges.appendChild(el('span', 'badge badge-bad', 'Problema'));
    if (s.hasShortage) badges.appendChild(el('span', 'badge badge-warn', 'Faltante'));
    if (s.voidedAt) badges.appendChild(el('span', 'badge', 'Anulada'));
    head.appendChild(badges);
    head.appendChild(el('span', 'sale-total num', fmt(s.total)));
    li.appendChild(head);
    li.appendChild(el('p', 'sale-items', itemsText(s.items)));
    var pl = payLine(s);
    var whN = 0; s.items.forEach(function (i) { whN += i.wh | 0; });
    if (whN) li.appendChild(el('p', 'sale-pay num', 'Del almacén: ' + plural(whN, 'unidad', 'unidades')));
    if (pl) li.appendChild(el('p', 'sale-pay muted num', pl));
    if (s.note && !s.local) li.appendChild(el('p', 'sale-note muted', 'Nota: ' + s.note));
    (s.returns || []).forEach(function (r) {
      var what = r.items.map(function (i) { return i.qty + ' × ' + i.name; }).join(', ');
      var line = (r.mode === 'exchange' ? 'Cambio' : 'Devolución') + ' ' + M.fmtTime(r.at) + ': ' + what + ' · ' + fmt(r.total);
      if (r.mode !== 'exchange') { var rl = M.payLine({ payments: r.refund }); if (rl) line += ' · devuelto ' + rl; }
      if (!r.restock) line += ' · dañado';
      li.appendChild(el('p', 'sale-ret num', line));
    });
    if (s.state === 'problem') li.appendChild(el('p', 'err', s.error || 'No se pudo enviar.'));

    var acts = el('div', 'sale-actions');
    if (whN && !s.voidedAt && (s.needsSlip || (s.local && !isOwner()))) {
      var sb = el('button', 'btn btn-sm', 'Ver el vale'); sb.type = 'button';
      sb.addEventListener('click', function () { slipDialog(s); });
      acts.appendChild(sb);
    }
    if (s.local) {
      if (s.state === 'problem') {
        var retry = el('button', 'btn btn-sm', 'Reintentar'); retry.type = 'button';
        retry.addEventListener('click', function () {
          for (var i = 0; i < queue.length; i++) if (queue[i].id === s.id) { queue[i].state = 'pending'; queue[i].error = ''; }
          saveQueue(); rebuildProducts(); renderBanners(); renderList(); renderHoy(); sync(true);
        });
        acts.appendChild(retry);
      }
      var drop = el('button', 'btn btn-sm btn-danger', 'Descartar'); drop.type = 'button';
      UI.armConfirm(drop, 'Toca otra vez para descartar', function () {
        queue = queue.filter(function (x) { return x.id !== s.id; });
        saveQueue(); rebuildProducts(); renderBanners(); renderList(); renderHoy();
        toast('Venta descartada.');
      });
      acts.appendChild(drop);
    } else if (!s.voidedAt && isClosed(s)) {
      li.appendChild(el('p', 'hint', 'Día cerrado: esta venta solo la puede cambiar el dueño.'));
    } else if (!s.voidedAt) {
      var canReturn = (s.items || []).some(function (i) { return i.id != null && M.returnable(i) > 0; });
      if (canReturn) {
        var rb = el('button', 'btn btn-sm', 'Devolver o cambiar'); rb.type = 'button';
        rb.addEventListener('click', function () { openReturn(s); });
        acts.appendChild(rb);
      }
      var vb = el('button', 'btn btn-sm btn-danger', 'Anular'); vb.type = 'button';
      UI.armConfirm(vb, 'Toca otra vez para anular', function () {
        vb.disabled = true;
        api.voidSale(s.id, '').then(function () {
          toast(whN ? 'Venta anulada. Si la mercancía ya salió, devuélvela al almacén.' : 'Venta anulada. Lo vendido volvió a la tienda.', 'ok');
          todaySales = null; loadToday(); loadCatalog(false);
        }, function (e) { vb.disabled = false; toast(M.errorText(e), 'bad'); });
      });
      acts.appendChild(vb);
    }
    if (acts.children.length) li.appendChild(acts);
    return li;
  }

  /* ------------------------------------------------------------------
     Catálogo
     ------------------------------------------------------------------ */
  function applyCatalog(c, cached) {
    settings = { currency: '$', baseCurrency: '', mnPerUsd: 0 };
    for (var k in (c.settings || {})) settings[k] = c.settings[k];
    categories = c.categories || [];
    rawProducts = c.products || [];
    fromCache = !!cached;
    fetchedAt = c.fetchedAt || Date.now();
    catalogLoaded = true; catalogError = '';
    // quita del ticket lo que ya no existe
    var ids = {}; rawProducts.forEach(function (p) { ids[p.id] = true; });
    var before = order.length;
    order = order.filter(function (id) { return ids[id]; });
    Object.keys(ticket).forEach(function (id) { if (!ids[id]) { delete ticket[id]; delete fromWh[id]; } });
    if (order.length !== before) saveDraft();
    rebuildProducts();
  }

  function loadCatalog(manual) {
    if (loadingCatalog) return Promise.resolve();
    loadingCatalog = true;
    return api.loadCatalog().then(function (c) {
      if (!c.fromCache) M.store.set(key('catalog'), { at: Date.now(), settings: c.settings, categories: c.categories, products: c.products });
      applyCatalog(c, c.fromCache);
    }, function (e) {
      var code = e && e.code;
      if (code === 'auth') { authProblem = true; }
      if (code === 'network' || code === 'auth') {
        if (catalogLoaded) { fromCache = true; }
        else {
          var saved = M.store.get(key('catalog'));
          if (saved && Array.isArray(saved.products)) applyCatalog({ settings: saved.settings, categories: saved.categories, products: saved.products, fetchedAt: saved.at }, true);
          else catalogError = 'No hay conexión y todavía no hay productos guardados en este teléfono. Conéctate una vez para descargarlos.';
        }
      } else {
        if (!catalogLoaded) catalogError = M.errorText(e);
        else if (manual) toast(M.errorText(e), 'bad');
      }
    }).then(function () {
      loadingCatalog = false;
      if (!session) return;
      var sig = JSON.stringify([fromCache, catalogError, products.map(function (p) { return [p.id, p.name, p.price, p.store, p.warehouse, p.samples, p.cat, p.photo, p.counted]; }), categories.map(function (c) { return c.id + c.name; })]);
      renderBanners();
      if (sig !== catalogSig) { catalogSig = sig; renderChips(); renderList(); }
      renderCartbar();
      if (sheet) sheet.refresh();
    });
  }

  function refreshAll(manual) {
    var p = [loadCatalog(manual)];
    if (view.tab === 'hoy' || manual) p.push(loadToday());
    p.push(sync());
    return Promise.all(p).then(function () { if (manual && !fromCache) toast('Actualizado', 'ok'); });
  }

  /* ------------------------------------------------------------------
     Salir, temporizador y ciclo de vida
     ------------------------------------------------------------------ */
  function requestSignOut() {
    var n = queue.length;
    if (!n) { gate.signOut(); return; }
    var box = el('div');
    box.appendChild(el('p', null, 'Tienes ' + plural(n, 'venta sin enviar', 'ventas sin enviar') + '. No se pierden: quedan guardadas en este teléfono y se enviarán cuando vuelvas a entrar con tu cuenta y haya conexión.'));
    var stay = el('button', 'btn btn-primary btn-block', 'Seguir aquí'); stay.type = 'button';
    stay.addEventListener('click', function () { UI.modal.close(); });
    var leave = el('button', 'btn btn-block btn-danger', 'Salir de todos modos'); leave.type = 'button';
    leave.classList.add('btn-gap');
    leave.addEventListener('click', function () { UI.modal.close(); gate.signOut(); });
    box.appendChild(stay); box.appendChild(leave);
    UI.modal.open('¿Salir?', box);
  }

  function tick() {
    if (pendingList().length) sync();
    if (document.visibilityState === 'hidden' || sheet || UI.modal.isOpen()) return;
    loadCatalog(false);
    if (view.tab === 'hoy') loadToday();
  }
  function onVisible() {
    if (document.visibilityState !== 'visible') return;
    if (todayKey && todayKey !== dayKeyNow()) { todaySales = null; }
    refreshAll(false);
  }
  function onOnline() { sync(); loadCatalog(false); }

  function teardown() {
    clearInterval(pollTimer); pollTimer = null;
    if (offOnline) { offOnline(); offOnline = null; }
    document.removeEventListener('visibilitychange', onVisible);
    if (sheet) { var s = sheet; sheet = null; try { s.close(); } catch (e) {} }
    var stale = document.querySelector('.sheet'); if (stale) stale.remove();
    document.body.style.overflow = '';
    closedAt = ''; session = null; catalogLoaded = false; catalogSig = ''; rawProducts = []; products = []; byId = {}; categories = [];
    todaySales = null; ticket = {}; fromWh = {}; order = []; queue = []; draftSentId = ''; fromCache = false; authProblem = false; catalogError = '';
    view = { tab: 'vender', cat: 'all', q: '' };
    ui = {};
  }

  function onReady(s) {
    session = s;
    loadQueue(); loadDraft();
    buildShell();
    showTab('vender');
    renderBanners(); renderChips(); renderList(); renderCartbar();
    if (s.offline) fromCache = true;
    refreshAll(false).then(function () { sync(); });
    pollTimer = setInterval(tick, POLL_MS);
    offOnline = M.onOnline(onOnline);
    document.addEventListener('visibilitychange', onVisible);
  }

  function fatal(e) {
    UI.clear(root);
    var box = el('main', 'login'), card = el('div', 'login-card');
    card.appendChild(el('p', 'center-note', M.errorText(e)));
    box.appendChild(card); root.appendChild(box);
  }

  /* ------------------------------------------------------------------
     Inicio
     ------------------------------------------------------------------ */
  M.open({ staff: true, app: 'ventas' }).then(function (a) {
    api = a;
    UI.registerSW();
    gate = UI.authGate({
      root: root, api: api, title: 'Ventas', allow: ['worker', 'owner', 'assistant'],
      onReady: onReady, onSignedOut: teardown
    });
  }, fatal);
})();
