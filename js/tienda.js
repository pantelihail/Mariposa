/* =====================================================================
   MARIPOSA · Tienda (página pública)
   Solo lectura. Todo lo que viene de la base de datos se escribe con
   textContent (nunca como HTML) y los enlaces se validan.
   Escrito sin ?. ni ?? para teléfonos viejos.
   ===================================================================== */
(function () {
  'use strict';

  // Si el teléfono guardó una página vieja y le llegó este código nuevo, no casan:
  // se pide la página fresca y se recarga una sola vez, en vez de quedarse rota.
  var NEED = ['viewer', 'viewerDots', 'menu', 'topCart', 'join'];
  if (NEED.some(function (id) { return !document.getElementById(id); })) {
    var KEY = 'mariposa.fresh';
    var tried = false;
    try { tried = sessionStorage.getItem(KEY) === location.href; sessionStorage.setItem(KEY, location.href); } catch (e) { tried = true; }
    if (!tried) {
      fetch(location.href, { cache: 'reload' }).catch(function () {}).then(function () { location.reload(); });
    }
    return;
  }

  var M = window.Mariposa;
  var POLL_MS = 60000;
  var PALETTES = { terracota: 1, nogal: 1, salvia: 1, porcelana: 1, monarca: 1, hielo: 1 };

  var data = null;            // { settings, categories, products, fromCache, fetchedAt }
  var lastSig = '';
  var view = { cat: 'all', sub: 'all', q: '', full: false };
  var lastFetch = 0;
  var loading = false;
  var uid = 0;
  var CART_KEY = 'mariposa-cart-v1';
  var CART_MAX_LINES = 30, CART_MAX_QTY = 99;
  var cart = {};              // id del producto -> cantidad
  var cartOrder = [];         // orden en que se fue agregando
  var cartNote = '';          // aviso (por ejemplo: "quitamos lo que ya no hay")
  var cartUI = null;          // ventana del pedido, si está abierta
  var ctlBoxes = [];          // controles "Agregar al pedido" que están en pantalla

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function S() { return data ? data.settings : { name: 'Mariposa', place: '', whatsapp: [], address: '', hours: '', mapUrl: '', currency: '$', palette: '' }; }
  function cats() { return data ? data.categories : []; }
  function prods() { return data ? data.products : []; }
  function money(n) { return M.money(n, S().currency); }
  function fold(s) { return M.fold(s); }
  function tintOf(t) { return /^[a-z]{1,20}$/.test(String(t || '')) ? t : 'otros'; }

  function catById(id) {
    var c = cats();
    for (var i = 0; i < c.length; i++) if (c[i].id === id) return c[i];
    return { id: id, name: 'Otros', tint: 'otros', phrase: '', subs: [] };
  }
  // El catálogo público solo trae la cantidad total (p.total); no se sabe cuántas hay en tienda o en almacén.
  function total(p) { return p.total != null ? p.total | 0 : (p.store | 0) + (p.warehouse | 0); }
  // "Sin contar": está disponible pero aún no se sabe cuántas hay (no se muestra número ni se agota).
  function uncounted(p) { return p.counted === false; }
  // "Lo nuevo": lo que llegó en los últimos 15 días y todavía hay.
  var NEW_DAYS = 15;
  function isNew(p) {
    if (!p.arrivedAt) return false;
    var t = Date.parse(p.arrivedAt);
    return t > 0 && Date.now() - t < NEW_DAYS * 864e5;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function newProds() {
    return prods().filter(function (p) { return isNew(p) && inStock(p); })
      .sort(function (a, b) { return Date.parse(b.arrivedAt) - Date.parse(a.arrivedAt); });
  }
  function inStock(p) { return uncounted(p) || total(p) > 0; }

  /* ---------------------------- enlaces seguros ---------------------------- */
  function safeHttps(u) {
    try {
      var x = new URL(String(u), 'https://x.invalid');
      return x.protocol === 'https:' && x.hostname !== 'x.invalid' ? x.href : '';
    } catch (e) { return ''; }
  }
  // Los números cubanos tienen 8 dígitos: se les añade el +53.
  function waNumbers() {
    return (S().whatsapp || []).map(function (n) {
      var d = String(n).replace(/\D/g, '');
      if (d.length === 8) d = '53' + d;
      var shown = (d.indexOf('53') === 0 && d.length === 10) ? '+53 ' + d.slice(2, 6) + ' ' + d.slice(6) : '+' + d;
      return { digits: d, shown: shown };
    }).filter(function (x) { return x.digits.length >= 8 && x.digits.length <= 15; });
  }
  function waLink(w, msg) {
    return 'https://wa.me/' + w.digits + (msg ? '?text=' + encodeURIComponent(msg) : '');
  }
  function extLink(cls, text, href) {
    var a = el('a', cls, text);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }

  /* Un número: enlace directo. Dos o más: botón que abre una lista corta. */
  function waChooser(o) {
    var WA = waNumbers();
    if (!WA.length) return null;
    if (WA.length === 1) return extLink(o.btnCls, o.label, waLink(WA[0], o.message));
    var wrap = el('div', o.wrapCls);
    var id = 'wa-panel-' + (++uid);
    var btn = el('button', o.btnCls);
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', id);
    btn.appendChild(document.createTextNode(o.label));
    btn.appendChild(el('span', 'chev'));
    var panel = el('div', o.panelCls);
    panel.id = id;
    panel.hidden = true;
    panel.appendChild(el('p', 'choose-cap', o.caption));
    var list = el('div', o.listCls);
    WA.forEach(function (w) { list.appendChild(extLink(o.linkCls, w.shown, waLink(w, o.message))); });
    panel.appendChild(list);
    btn.addEventListener('click', function () {
      var open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    });
    wrap.appendChild(btn);
    wrap.appendChild(panel);
    return wrap;
  }


  /* ------------------------------ pedido por WhatsApp ------------------------------
     El cliente arma su pedido en el catálogo y se envía como UN solo mensaje de WhatsApp
     a la tienda. No se guarda nada en la base de datos: la dueña solo confirma con el cliente.
     Solo se guardan en el teléfono del cliente los productos elegidos (localStorage, si se puede). */
  function round2(n) { return Math.round(n * 100) / 100; }
  function trunc(t, n) { t = String(t == null ? '' : t); return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function cartEnabled() { return waNumbers().length > 0; }
  // Productos que se ofrecen por juego (platos de 6 en 6): el precio y la cantidad ya son del juego completo.
  function isPack(p) { return p.pack > 1; }
  function packText(p, n) { return (n === 1 ? 'juego de ' : 'juegos de ') + p.pack; }
  function productById(id) {
    var l = prods();
    for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i];
    return null;
  }
  function cartCount() { var n = 0; cartOrder.forEach(function (id) { n += cart[id]; }); return n; }
  function cartTotal() {
    var t = 0;
    cartOrder.forEach(function (id) { var p = productById(id); if (p) t += cart[id] * p.price; });
    return round2(t);
  }
  function maxQty(p) { return uncounted(p) ? CART_MAX_QTY : Math.max(0, Math.min(CART_MAX_QTY, total(p))); }
  function saveCart() {
    M.store.set(CART_KEY, { items: cartOrder.map(function (id) { return [id, cart[id]]; }) });
  }
  function loadCart() {
    cart = {}; cartOrder = [];
    var d = M.store.get(CART_KEY);
    if (!d || !Array.isArray(d.items)) return;
    d.items.slice(0, CART_MAX_LINES).forEach(function (it) {
      var id = Array.isArray(it) ? it[0] : null, q = Array.isArray(it) ? Number(it[1]) : 0;
      if (typeof id !== 'string' || id.length > 64 || cart[id] != null || !(q >= 1) || q > CART_MAX_QTY || q % 1 !== 0) return;
      cart[id] = q; cartOrder.push(id);
    });
  }
  // Ajusta el pedido a lo que hay ahora: quita lo que ya no existe o se agotó y baja lo que pasa de lo disponible.
  function reconcileCart() {
    if (!cartOrder.length || !data) return false;
    var removed = 0, lowered = 0;
    cartOrder = cartOrder.filter(function (id) {
      var p = productById(id);
      if (!p || maxQty(p) < 1) { delete cart[id]; removed++; return false; }
      if (cart[id] > maxQty(p)) { cart[id] = maxQty(p); lowered++; }
      return true;
    });
    if (!removed && !lowered) return false;
    cartNote = (removed ? 'Quitamos de tu pedido ' + (removed === 1 ? 'un producto que ya no está disponible' : removed + ' productos que ya no están disponibles') + '. ' : '') +
               (lowered ? 'Bajamos la cantidad de ' + (lowered === 1 ? 'un producto' : lowered + ' productos') + ' a lo que hay ahora.' : '');
    saveCart();
    return true;
  }
  var toastTimer = 0;
  function toast(msg) {
    var t = $('toast');
    if (!t) { t = el('div', 'toast'); t.id = 'toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); document.body.appendChild(t); }
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 3500);
  }
  function setQty(id, q) {
    var p = productById(id);
    if (!p) return;
    q = Math.max(0, Math.min(maxQty(p), q | 0));
    if (q > 0 && cart[id] == null) {
      if (cartOrder.length >= CART_MAX_LINES) { toast('Un pedido puede tener hasta ' + CART_MAX_LINES + ' productos distintos. Envía este y haz otro.'); return; }
      cartOrder.push(id);
    }
    if (q === 0) { delete cart[id]; cartOrder = cartOrder.filter(function (x) { return x !== id; }); }
    else cart[id] = q;
    cartNote = '';
    saveCart();
    syncCtls(id);
    renderCart();
  }
  function clearCart() { cart = {}; cartOrder = []; cartNote = ''; saveCart(); syncCtls(null); renderCart(); }

  // Botón de cada tarjeta: "Agregar al pedido" y, una vez agregado, − cantidad +.
  function cartControl(p) {
    if (!cartEnabled() || maxQty(p) < 1) return null;
    var box = el('div', 'cart-ctl');
    box.setAttribute('data-id', p.id);
    var add = el('button', 'btn btn-sm cart-add', 'Agregar'); add.type = 'button';
    add.setAttribute('aria-label', 'Agregar ' + p.name + ' al pedido');
    var step = el('div', 'cart-step'); step.setAttribute('role', 'group'); step.setAttribute('aria-label', 'Cantidad de ' + p.name + ' en tu pedido');
    var minus = el('button', 'cs-btn', '−'); minus.type = 'button'; minus.setAttribute('aria-label', 'Quitar una unidad de ' + p.name);
    var qn = el('span', 'cs-qty'); qn.setAttribute('aria-live', 'polite');
    var plus = el('button', 'cs-btn', '+'); plus.type = 'button'; plus.setAttribute('aria-label', 'Agregar una unidad de ' + p.name);
    step.appendChild(minus); step.appendChild(qn); step.appendChild(plus);
    var max = el('span', 'cart-max', 'Es todo lo que hay');
    box.appendChild(add); box.appendChild(step); box.appendChild(max);
    add.addEventListener('click', function () { setQty(p.id, 1); var b = box.querySelector('.cs-btn:last-child'); if (b && !step.hidden) b.focus(); });
    plus.addEventListener('click', function () { setQty(p.id, (cart[p.id] || 0) + 1); });
    minus.addEventListener('click', function () {
      setQty(p.id, (cart[p.id] || 0) - 1);
      if (!cart[p.id]) add.focus();
    });
    box._refs = { add: add, step: step, qn: qn, plus: plus, max: max, p: p };
    ctlBoxes.push(box);
    drawCtl(box);
    return box;
  }
  function drawCtl(box) {
    var r = box._refs, q = cart[r.p.id] || 0, mx = maxQty(r.p);
    r.add.hidden = q > 0; r.step.hidden = q === 0;
    r.qn.textContent = String(q);
    r.plus.disabled = q >= mx;
    r.max.hidden = !(q > 0 && q >= mx);
  }
  function syncCtls(id) {
    ctlBoxes.forEach(function (b) { if (!id || b.getAttribute('data-id') === id) drawCtl(b); });
  }

  /* Barra de abajo: aparece cuando hay algo en el pedido */
  function renderCart() {
    var bar = $('cartbar');
    var n = cartCount(), show = n > 0 && cartEnabled();
    // Botón del carrito arriba, junto a WhatsApp: siempre a mano, con cuántas unidades llevas.
    var tc = $('topCart'), tn = $('topCartN');
    tc.hidden = !cartEnabled();
    tn.hidden = !n; tn.textContent = n > 99 ? '99+' : String(n);
    tc.setAttribute('aria-label', n ? 'Mi pedido: ' + (n === 1 ? '1 unidad' : n + ' unidades') : 'Mi pedido (vacío)');
    bar.hidden = !show;
    document.body.classList.toggle('has-cart', show);
    if (show) {
      var b = $('cartBtn');
      b.textContent = '';
      b.appendChild(el('span', 'cb-n', String(n)));
      b.appendChild(el('span', 'cb-t', 'Ver mi pedido'));
      b.appendChild(el('span', 'cb-sum', money(cartTotal())));
      b.setAttribute('aria-label', 'Ver mi pedido: ' + (n === 1 ? '1 unidad' : n + ' unidades') + ', ' + money(cartTotal()));
    }
    if (cartUI) {
      if (!show) closeCart(); else drawSheet();
    }
  }

  function orderMessage(name, note) {
    var L = ['Hola, quisiera hacer este pedido en ' + S().name + ':', ''];
    cartOrder.forEach(function (id) {
      var p = productById(id); if (!p) return;
      L.push('• ' + cart[id] + (isPack(p) ? ' ' + packText(p, cart[id]) : '') + ' × ' + trunc(p.name, 70) + (p.code ? ' (' + trunc(p.code, 20) + ')' : '') +
             (isPack(p) ? ' = ' + cart[id] * p.pack + ' unidades' : '') + ' — ' + money(round2(cart[id] * p.price)));
    });
    L.push('', 'Total: ' + money(cartTotal()));
    if (name) L.push('Nombre: ' + name);
    if (note) L.push('Nota: ' + note);
    L.push('', 'Espero su confirmación. ¡Gracias!');
    return L.join('\n');
  }

  function openCart() {
    if (cartUI || !cartOrder.length) return;
    var opener = document.activeElement;
    var root = el('div', 'sheet');
    var scrim = el('div', 'sheet-scrim');
    var card = el('div', 'sheet-card');
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-labelledby', 'cartTitle');
    var head = el('div', 'sheet-head');
    var h = el('h2', 'sheet-title', 'Tu pedido'); h.id = 'cartTitle';
    var x = el('button', 'sheet-x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Cerrar');
    head.appendChild(h); head.appendChild(x); card.appendChild(head);
    card.appendChild(el('p', 'sheet-hint', 'Esto no reserva los productos: te escribimos por WhatsApp para confirmar que hay y si lo recoges o te lo enviamos. Los precios y las cantidades pueden cambiar.'));
    var note = el('p', 'sheet-warn'); note.hidden = true; note.setAttribute('role', 'status'); card.appendChild(note);
    var lines = el('ul', 'cart-lines'); card.appendChild(lines);
    var tot = el('div', 'cart-total'); card.appendChild(tot);

    var nameIn = el('input'); nameIn.type = 'text'; nameIn.maxLength = 60; nameIn.autocomplete = 'name'; nameIn.id = 'cartName';
    var fN = el('label', 'cart-field'); fN.htmlFor = 'cartName'; fN.appendChild(el('span', 'cf-l', 'Tu nombre (opcional)')); fN.appendChild(nameIn);
    var noteIn = el('input'); noteIn.type = 'text'; noteIn.maxLength = 200; noteIn.id = 'cartNote'; noteIn.autocomplete = 'off';
    noteIn.placeholder = 'Por ejemplo: lo recojo mañana por la tarde';
    var fT = el('label', 'cart-field'); fT.htmlFor = 'cartNote'; fT.appendChild(el('span', 'cf-l', 'Nota para la tienda (opcional)')); fT.appendChild(noteIn);
    card.appendChild(fN); card.appendChild(fT);

    var send = el('div', 'cart-send'); card.appendChild(send);
    var clear = el('button', 'btn btn-sm btn-danger cart-clear', 'Vaciar el pedido'); clear.type = 'button';
    clear.addEventListener('click', function () {
      if (!clear.classList.contains('armed')) {
        clear.classList.add('armed'); clear.textContent = 'Toca otra vez para vaciar';
        setTimeout(function () { clear.classList.remove('armed'); clear.textContent = 'Vaciar el pedido'; }, 3000);
        return;
      }
      clearCart();
    });
    card.appendChild(clear);

    root.appendChild(scrim); root.appendChild(card);
    document.body.appendChild(root);
    document.body.style.overflow = 'hidden';
    setBehindInert(true);

    function onKey(e) {
      if (e.key === 'Escape') { closeCart(); return; }
      if (e.key !== 'Tab') return;
      var f = Array.prototype.filter.call(card.querySelectorAll('button, input, a[href]'), function (n) { return !n.disabled && n.offsetParent !== null; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    scrim.addEventListener('click', closeCart);
    x.addEventListener('click', closeCart);
    nameIn.addEventListener('input', updateLinks);
    noteIn.addEventListener('input', updateLinks);
    cartUI = { root: root, lines: lines, tot: tot, send: send, note: note, nameIn: nameIn, noteIn: noteIn, onKey: onKey, opener: opener, links: [] };
    drawSheet();
    x.focus();
  }
  // Mientras el pedido está abierto, lo de atrás no se puede tocar ni leer con el lector de pantalla.
  function setBehindInert(on) {
    var sel = ['.banner', '.head', '.cats', 'main', '.how', '.join', '.cartbar', '.note'];
    sel.forEach(function (q) {
      var n = document.querySelectorAll(q);
      for (var i = 0; i < n.length; i++) { if (on) n[i].setAttribute('inert', ''); else n[i].removeAttribute('inert'); }
    });
  }
  function closeCart() {
    if (!cartUI) return;
    var u = cartUI; cartUI = null;
    document.removeEventListener('keydown', u.onKey);
    u.root.remove();
    document.body.style.overflow = '';
    setBehindInert(false);
    var back = $('cartBtn');
    try { (u.opener && document.body.contains(u.opener) ? u.opener : back).focus(); } catch (e) { /* nada */ }
  }
  function updateLinks() {
    if (!cartUI) return;
    var msg = orderMessage(cartUI.nameIn.value.trim().replace(/\s+/g, ' '), cartUI.noteIn.value.trim().replace(/\s+/g, ' '));
    var WA = waNumbers();
    cartUI.links.forEach(function (a, i) { if (WA[i]) a.href = waLink(WA[i], msg); });
  }
  function drawSheet() {
    var u = cartUI;
    u.note.textContent = cartNote; u.note.hidden = !cartNote;
    var keep = document.activeElement && u.lines.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    u.lines.textContent = '';
    cartOrder.forEach(function (id) {
      var p = productById(id); if (!p) return;
      var li = el('li', 'cl');
      var info = el('div', 'cl-info');
      info.appendChild(el('div', 'cl-name', p.name));
      info.appendChild(el('div', 'cl-sub', cart[id] + (isPack(p) ? ' ' + packText(p, cart[id]) : '') + ' × ' + money(p.price) + ' = ' + money(round2(cart[id] * p.price))));
      var step = el('div', 'cart-step');
      var mn = el('button', 'cs-btn', '−'); mn.type = 'button'; mn.setAttribute('aria-label', 'Quitar una unidad de ' + p.name);
      var qn = el('span', 'cs-qty', String(cart[id]));
      var pl = el('button', 'cs-btn', '+'); pl.type = 'button'; pl.setAttribute('aria-label', 'Agregar una unidad de ' + p.name);
      pl.disabled = cart[id] >= maxQty(p);
      var rm = el('button', 'cs-btn cs-rm', '✕'); rm.type = 'button'; rm.setAttribute('aria-label', 'Quitar ' + p.name + ' del pedido');
      mn.addEventListener('click', function () { setQty(id, cart[id] - 1); });
      pl.addEventListener('click', function () { setQty(id, cart[id] + 1); });
      rm.addEventListener('click', function () { setQty(id, 0); });
      step.appendChild(mn); step.appendChild(qn); step.appendChild(pl); step.appendChild(rm);
      li.appendChild(info); li.appendChild(step); u.lines.appendChild(li);
    });
    u.tot.textContent = '';
    u.tot.appendChild(el('span', null, 'Total'));
    u.tot.appendChild(el('strong', null, money(cartTotal())));
    // enlaces de WhatsApp: uno por número de la tienda
    u.send.textContent = ''; u.links = [];
    var WA = waNumbers();
    if (WA.length > 1) u.send.appendChild(el('p', 'choose-cap', 'Envía el pedido por WhatsApp al:'));
    WA.forEach(function (w) {
      var a = el('a', 'btn btn-primary cart-wa', WA.length === 1 ? 'Enviar el pedido por WhatsApp' : 'Enviar a ' + w.shown);
      a.target = '_blank'; a.rel = 'noopener noreferrer';
      u.send.appendChild(a); u.links.push(a);
    });
    updateLinks();
    if (keep) {   // se vuelve a poner el cursor donde estaba (la lista se dibuja otra vez)
      var again = Array.prototype.filter.call(u.lines.querySelectorAll('button'), function (b) { return b.getAttribute('aria-label') === keep && !b.disabled; })[0];
      if (again) again.focus(); else u.root.querySelector('.sheet-x').focus();
    }
  }

  $('cartBtn').addEventListener('click', openCart);
  $('topCart').addEventListener('click', function () {
    closePops();
    if (cartOrder.length) openCart();
    else toast('Tu pedido está vacío. Toca «Agregar» en lo que te guste.');
  });
  loadCart();

  /* ------------------------------ encabezado ------------------------------ */
  function setPop(btnId, popId, open) {
    var b = $(btnId), p = $(popId);
    if (!b || !p) return;
    p.hidden = !open;
    b.setAttribute('aria-expanded', String(open));
  }
  function closePops() { setPop('waBtn', 'waPop', false); }
  function togglePop(btnId, popId, otherBtn, otherPop) {
    var open = $(popId).hidden;
    setPop(otherBtn, otherPop, false);
    setPop(btnId, popId, open);
  }

  function renderTopbar() {
    var WA = waNumbers();
    var haveWa = WA.length > 0;
    $('waBtn').hidden = !haveWa;
    $('sep').hidden = true;
    $('topbar').hidden = false;

    var wp = $('waPop');
    wp.textContent = '';
    if (haveWa) {
      wp.appendChild(el('p', 'pop-title', 'Contactar por WhatsApp'));
      if (WA.length > 1) wp.appendChild(el('p', 'choose-cap', 'Elige a cuál escribir'));
      var list = el('div', 'choices');
      WA.forEach(function (w) {
        list.appendChild(extLink('choice', w.shown, waLink(w, 'Hola, vi el catálogo de ' + S().name + ' y quisiera consultar.')));
      });
      wp.appendChild(list);
    }
    if (!haveWa) setPop('waBtn', 'waPop', false);
    renderMenu();
  }

  /* ------------------------------ menú (tres rayitas) ------------------------------ */
  function mapHref() {
    return safeHttps(S().mapUrl) || ('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(S().address));
  }
  function menuGo(targetId, focusId) {
    closeMenu();
    var t = $(targetId);
    if (!t || t.hidden) return;
    // Después de cerrar: el navegador devuelve el foco al botón del menú y movería la página arriba.
    setTimeout(function () {
      t.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (focusId && $(focusId)) setTimeout(function () { $(focusId).focus({ preventScroll: true }); }, 450);
    }, 30);
  }
  function menuItem(text, sub, onClick) {
    var b = el('button', 'mitem');
    b.type = 'button';
    b.appendChild(el('span', 'mitem-t', text));
    if (sub) b.appendChild(el('span', 'mitem-s', sub));
    b.addEventListener('click', onClick);
    return b;
  }
  function menuSection(title) {
    var s = el('section', 'msec');
    if (title) s.appendChild(el('h2', 'msec-title', title));
    return s;
  }
  function renderMenu() {
    var body = $('menuBody');
    if (!body) return;
    body.textContent = '';
    $('menuTitle').textContent = S().name || 'Menú';

    // Categorías: para ir directo a lo que buscas
    if (cats().length) {
      var sc = menuSection('Categorías');
      var nn = newProds().length;
      if (nn) sc.appendChild(menuItem('Lo nuevo', plural(nn, 'producto acaba de llegar', 'productos acaban de llegar'), function () { selectCat('new'); menuGo('listTitle'); }));
      sc.appendChild(menuItem('Ver todo', null, function () { selectCat('all', true); menuGo('listTitle'); }));
      cats().forEach(function (c) {
        sc.appendChild(menuItem(c.name, null, function () { selectCat(c.id); menuGo('listTitle'); }));
      });
      body.appendChild(sc);
    }

    var sh = menuSection('La tienda');
    if (cartEnabled()) sh.appendChild(menuItem('Cómo comprar', 'Elige, envía por WhatsApp y te confirmamos', function () { menuGo('how'); }));
    if (api && api.signup) sh.appendChild(menuItem('Entérate de lo nuevo', 'Te avisamos cuando entre mercancía', function () { menuGo('join', 'jEmail'); }));
    if (S().about) sh.appendChild(el('p', 'mtext', S().about));
    if (sh.childNodes.length > 1) body.appendChild(sh);

    if (S().payInfo || S().deliveryInfo) {
      var sp = menuSection('Pago y entregas');
      if (S().payInfo) { sp.appendChild(el('p', 'mlabel', 'Cómo pagar')); sp.appendChild(el('p', 'mtext', S().payInfo)); }
      if (S().deliveryInfo) { sp.appendChild(el('p', 'mlabel', 'Entregas')); sp.appendChild(el('p', 'mtext', S().deliveryInfo)); }
      body.appendChild(sp);
    }

    var WA = waNumbers();
    if (S().waGroup || WA.length) {
      var sw = menuSection('WhatsApp');
      if (S().waGroup) sw.appendChild(extLink('btn btn-primary mbtn', 'Únete a nuestro grupo', S().waGroup));
      WA.forEach(function (w) {
        sw.appendChild(extLink('btn mbtn', 'Escribir al ' + w.shown, waLink(w, 'Hola, vi el catálogo de ' + S().name + ' y quisiera consultar.')));
      });
      body.appendChild(sw);
    }

    if (S().address || S().hours) {
      var sv = menuSection('Visítanos');
      if (S().address) sv.appendChild(el('p', 'mtext', S().address));
      if (S().hours) sv.appendChild(el('p', 'mtext', 'Horario: ' + S().hours));
      if (S().address) sv.appendChild(extLink('btn mbtn', 'Abrir en el mapa', mapHref()));
      body.appendChild(sv);
    }

    if (!isInstalled()) {
      var si = menuSection('En tu teléfono');
      si.appendChild(menuItem('Instalar la tienda como app', 'Queda un icono en tu pantalla, como cualquier app', installApp));
      body.appendChild(si);
    }
  }

  /* ------------------------------ instalar como app ------------------------------ */
  var installEvt = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; });
  window.addEventListener('appinstalled', function () { installEvt = null; renderMenu(); });
  function isInstalled() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }
  function installApp() {
    if (installEvt) {
      var ev = installEvt; installEvt = null;
      closeMenu();
      ev.prompt();
      return;
    }
    // Sin el aviso automático (iPhone, o el navegador ya lo ofreció): explicamos cómo hacerlo a mano.
    var ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var body = $('menuBody');
    var old = body.querySelector('.install-help');
    if (old) { old.remove(); return; }
    var box = el('div', 'install-help');
    var ol = el('ol', 'install-steps');
    (ios
      ? ['Abre esta página en Safari.', 'Toca el botón Compartir (el cuadrado con la flecha hacia arriba).', 'Elige «Añadir a pantalla de inicio» y toca «Añadir».']
      : ['Toca los tres puntos ⋮ del navegador, arriba a la derecha.', 'Elige «Instalar aplicación» o «Añadir a pantalla de inicio».', 'Confirma. Aparece el icono de Mariposa en tu teléfono.']
    ).forEach(function (t) { ol.appendChild(el('li', null, t)); });
    box.appendChild(ol);
    body.lastChild.appendChild(box);
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function openMenu() {
    closePops();
    var d = $('menu');
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
    document.documentElement.classList.add('menu-open');
  }
  function closeMenu() {
    var d = $('menu');
    if (d.open) { if (d.close) d.close(); else d.removeAttribute('open'); }
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function hhmm(ms) { var d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  function renderHeader() {
    document.documentElement.setAttribute('data-palette', PALETTES[S().palette] ? S().palette : '');
    $('brand').textContent = S().name;
    // El título fijo del HTML ya está pensado para Google; solo se cambia si la tienda cambia de nombre.
    if (S().name && S().name !== 'Mariposa') document.title = S().name + (S().place ? ' · ' + S().place : '') + ' · Catálogo';
    var note = 'Precios y existencias pueden cambiar sin previo aviso.';
    if (data && data.fetchedAt) note += ' Actualizado a las ' + hhmm(data.fetchedAt) + '.';
    $('note').textContent = note;
    var offline = !!(data && data.fromCache);
    $('banner').hidden = !offline;
    if (offline) {
      $('bannerText').textContent = 'Sin conexión: te mostramos la lista guardada a las ' + hhmm(data.fetchedAt) + '. Las cantidades pueden haber cambiado.';
    }
    $('tagline').textContent = tagline();
    $('how').hidden = !cartEnabled();
    $('join').hidden = !(api && api.signup);
    var grp = $('joinGroup');
    grp.hidden = !S().waGroup;
    if (S().waGroup) grp.href = S().waGroup;
    var addr = S().address;
    $('visit').hidden = !addr;
    $('footAddr').textContent = addr || '';
    var fm = $('footMap');
    fm.hidden = !addr;
    if (addr) fm.href = safeHttps(S().mapUrl) || ('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(addr));
    renderTopbar();
  }
  // "Cocina y vajilla, hogar y ferretería para tu casa." a partir de las categorías.
  function tagline() {
    var names = cats().map(function (c) { return String(c.name || '').trim(); }).filter(Boolean);
    var end = cartEnabled() ? ' Pide por WhatsApp.' : '';
    if (!names.length || names.length > 4) return 'Todo para tu casa.' + end;
    names = names.map(function (n, i) { return i ? n.charAt(0).toLowerCase() + n.slice(1) : n.charAt(0).toUpperCase() + n.slice(1); });
    var list = names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' y ' + names[names.length - 1];
    return list + ' para tu casa.' + end;
  }

  /* ------------------------------ categorías ------------------------------ */
  function syncChips() {
    var btns = $('chips').querySelectorAll('.cat-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', String(btns[i].getAttribute('data-id') === view.cat));
    }
    $('listTitle').textContent = view.cat === 'all' ? 'Productos' : view.cat === 'new' ? 'Lo nuevo' : catById(view.cat).name;
    $('seeAll').hidden = view.cat === 'all';
  }
  function syncSubs() {
    var btns = $('subChips').querySelectorAll('.sub-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', String(btns[i].getAttribute('data-id') === view.sub));
    }
  }
  function renderPhrase() {
    var phrase = view.cat === 'all' ? '' : view.cat === 'new' ? 'Lo que acaba de llegar a la tienda.' : (catById(view.cat).phrase || '');
    $('sub').textContent = phrase;
    $('sub').hidden = !phrase;
  }
  function renderSubs() {
    var chips = $('subChips');
    chips.textContent = '';
    var c = view.cat === 'all' ? null : cats().filter(function (x) { return x.id === view.cat; })[0];
    var subs = c ? c.subs : [];
    if (view.sub !== 'all' && !subs.some(function (s) { return s.id === view.sub; })) view.sub = 'all';
    $('subs').hidden = !subs.length;
    if (!subs.length) return;
    [{ id: 'all', name: 'Todo' }].concat(subs).forEach(function (s) {
      var n = prods().filter(function (p) { return p.cat === c.id && (s.id === 'all' || p.sub === s.id); }).length;
      var b = el('button', 'sub-btn');
      b.type = 'button';
      b.setAttribute('data-id', s.id);
      b.appendChild(document.createTextNode(s.name));
      b.appendChild(el('span', 'n', String(n)));
      b.addEventListener('click', function () { view.sub = s.id; syncSubs(); renderGrid(); });
      chips.appendChild(b);
    });
    syncSubs();
  }
  // full = true: "Ver todo" (todos los productos). Sin él, "todo" es la portada con los ambientes.
  function selectCat(id, full) {
    view.cat = id;
    view.full = !!full;
    view.sub = 'all';
    syncChips();
    renderSubs();
    renderPhrase();
    renderGrid();
  }

  /* Categorías: una tarjeta con dibujo por categoría. Tocar la elegida otra vez vuelve a "todo". */
  var ICONS = {
    cocina: ['M4 11h16v3a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6z', 'M2 11h2M20 11h2M9 7c0-1.5 1-2 1-3.5M14 7c0-1.5 1-2 1-3.5'],
    hogar: ['M3 11l9-7 9 7', 'M5 10v10h14V10', 'M10 20v-6h4v6'],
    ferreteria: ['M14 4l6 6-3 3-6-6z', 'M11 7L4 14l3 3 7-7', 'M5.5 15.5L3 20l4.5-2.5'],
    otros: ['M5 8h14l-1 12H6z', 'M9 8V6a3 3 0 0 1 6 0v2']
  };
  function iconKey(c) {
    var k = fold(String(c.id || '') + ' ' + String(c.tint || '') + ' ' + String(c.name || ''));
    if (k.indexOf('cocina') !== -1 || k.indexOf('vajilla') !== -1) return 'cocina';
    if (k.indexOf('ferreter') !== -1 || k.indexOf('herramient') !== -1) return 'ferreteria';
    if (k.indexOf('hogar') !== -1 || k.indexOf('casa') !== -1) return 'hogar';
    return 'otros';
  }
  function catIcon(key) {
    var NS = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('focusable', 'false');
    ICONS[key].forEach(function (d) { var p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.appendChild(p); });
    return s;
  }
  function renderChips() {
    var box = $('chips');
    box.textContent = '';
    if (view.cat !== 'all' && view.cat !== 'new' && !cats().some(function (c) { return c.id === view.cat; })) view.cat = 'all';
    cats().forEach(function (c) {
      var n = prods().filter(function (p) { return p.cat === c.id; }).length;
      var b = el('button', 'cat-btn');
      b.type = 'button';
      b.setAttribute('data-id', c.id);
      b.style.setProperty('--tint', 'var(--t-' + tintOf(c.tint) + ')');
      b.appendChild(catIcon(iconKey(c)));
      b.appendChild(el('span', 'cat-name', c.name));
      b.appendChild(el('span', 'n', n === 1 ? '1 producto' : n + ' productos'));
      b.addEventListener('click', function () { selectCat(view.cat === c.id ? 'all' : c.id); });
      box.appendChild(b);
    });
    syncChips();
  }

  /* -------------------------------- tarjetas -------------------------------- */
  function stockPill(n, p) {
    var low = n <= 3;
    var s = el('span', 'st ' + (low ? 'low' : 'has'));
    s.appendChild(document.createTextNode((low ? 'Quedan ' : isPack(p) ? 'Hay ' : 'Disponibles ')));
    s.appendChild(el('b', null, String(n)));
    if (isPack(p)) s.appendChild(document.createTextNode(n === 1 ? ' juego' : ' juegos'));
    return s;
  }

  function card(p) {
    var c = catById(p.cat);
    var out = !inStock(p);
    var li = el('li');
    var art = el('article', 'card' + (out ? ' out' : ''));

    var tile = el('div', 'tile');
    tile.style.setProperty('--tint', 'var(--t-' + tintOf(c.tint) + ')');
    var code = el('span', 'code', p.code);
    var pics = photosOf(p);
    if (pics.length) {
      var img = el('img');
      img.alt = p.name;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', function () { if (img.parentNode && pics.length === 1) img.parentNode.replaceChild(code, img); });
      img.src = pics[0];
      // Tocar la foto la abre en grande.
      var zoom = el('button', 'tile-zoom');
      zoom.type = 'button';
      zoom.setAttribute('aria-label', 'Ver foto grande de ' + p.name);
      zoom.appendChild(img);
      tile.appendChild(zoom);
      var idx = 0;
      zoom.addEventListener('click', function () { openViewer(p, idx); });
      // Con varias fotos: flechitas pequeñas y puntitos para cambiar de foto ahí mismo.
      if (pics.length > 1) {
        var dots = el('span', 'tdots');
        dots.setAttribute('aria-hidden', 'true');
        pics.forEach(function () { dots.appendChild(el('i')); });
        var show = function (i) {
          idx = (i + pics.length) % pics.length;
          img.src = pics[idx];
          for (var k = 0; k < dots.children.length; k++) dots.children[k].className = k === idx ? 'on' : '';
        };
        var prev = el('button', 'tnav tprev'); prev.type = 'button'; prev.setAttribute('aria-label', 'Foto anterior de ' + p.name);
        prev.appendChild(el('span', null, '‹'));
        var next = el('button', 'tnav tnext'); next.type = 'button'; next.setAttribute('aria-label', 'Foto siguiente de ' + p.name);
        next.appendChild(el('span', null, '›'));
        prev.addEventListener('click', function () { show(idx - 1); });
        next.addEventListener('click', function () { show(idx + 1); });
        // En el teléfono las flechitas no se ven: se desliza el dedo sobre la foto.
        var t0 = null;
        tile.addEventListener('touchstart', function (e) {
          t0 = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
        }, { passive: true });
        tile.addEventListener('touchend', function (e) {
          if (!t0) return;
          var dx = e.changedTouches[0].clientX - t0.x, dy = e.changedTouches[0].clientY - t0.y; t0 = null;
          if (Math.abs(dx) > 30 && Math.abs(dx) > Math.abs(dy) * 1.5) { show(idx + (dx < 0 ? 1 : -1)); if (e.cancelable) e.preventDefault(); }
        });
        tile.appendChild(prev); tile.appendChild(next); tile.appendChild(dots);
        show(0);
      }
    } else {
      tile.appendChild(code);
    }
    if (out) tile.appendChild(el('span', 'badge', 'Agotado'));
    else if (isNew(p)) tile.appendChild(el('span', 'badge badge-new', 'Nuevo'));
    art.appendChild(tile);

    var meta = el('div', 'meta');
    meta.appendChild(el('h2', 'name', p.name));
    var pr = el('span', 'price', money(p.price));
    if (isPack(p)) pr.appendChild(el('span', 'price-pack', 'Juego de ' + p.pack));
    meta.appendChild(pr);
    art.appendChild(meta);

    if (p.desc) art.appendChild(el('p', 'desc', p.desc));

    if (!out) {
      var st = el('p', 'stock');
      st.appendChild(uncounted(p) ? el('span', 'st has', 'Disponible') : stockPill(total(p), p));
      art.appendChild(st);
      var ctl = cartControl(p);
      if (ctl) art.appendChild(ctl);
      var ask = waChooser({
        label: 'Consultar',
        caption: 'Por WhatsApp, escribir al:',
        message: 'Hola, me interesa: ' + p.name + (isPack(p) ? ', juego de ' + p.pack : '') + (p.code ? ' (' + p.code + ')' : ''),
        wrapCls: 'ask-wrap', btnCls: 'ask', panelCls: 'ask-panel', listCls: 'ask-list', linkCls: 'ask-link'
      });
      if (ask) art.appendChild(ask);
    }
    li.appendChild(art);
    return li;
  }

  /* ------------------------------ fotos en grande ------------------------------ */
  function okPhoto(u) { return typeof u === 'string' && (/^(https:\/\/|data:image\/)/i.test(u) || u.indexOf(location.origin + '/') === 0); }
  function photosOf(p) {
    var all = [p.photo].concat(p.photos || []).filter(okPhoto);
    return all.filter(function (u, i) { return all.indexOf(u) === i; });
  }
  var vw = { pics: [], i: 0, x0: null };
  function viewerShow(i) {
    var n = vw.pics.length;
    vw.i = (i + n) % n;
    $('viewerImg').src = vw.pics[vw.i];
    $('viewerCount').textContent = n > 1 ? 'Foto ' + (vw.i + 1) + ' de ' + n : '';
    $('viewerPrev').hidden = $('viewerNext').hidden = n < 2;
    var dots = $('viewerDots');
    dots.textContent = '';
    if (n > 1) for (var k = 0; k < n; k++) dots.appendChild(el('i', k === vw.i ? 'on' : null));
  }
  function openViewer(p, i) {
    vw.pics = photosOf(p);
    if (!vw.pics.length) return;
    $('viewerName').textContent = p.name;
    $('viewerImg').alt = p.name;
    viewerShow(i || 0);
    var d = $('viewer');
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
    document.documentElement.classList.add('menu-open');
  }
  function closeViewer() {
    var d = $('viewer');
    if (d.open) { if (d.close) d.close(); else d.removeAttribute('open'); }
  }

  /* ----------------------- búsqueda que perdona faltas -----------------------
     «tasa» encuentra «taza», «vaso» = «baso», «cucharas» = «cuchara», «plao» ≈ «plato».
     Si no hay nada igual, se proponen la palabra corregida y productos parecidos. */
  function singular(w) {
    if (w.length > 4 && /[^aeiou]es$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && /s$/.test(w)) return w.slice(0, -1);
    return w;
  }
  function sound(w) {
    w = fold(w).replace(/[^a-z0-9]/g, '');
    if (!w || /^\d+$/.test(w)) return w;
    w = singular(w);
    w = w.replace(/ch/g, '#').replace(/h/g, '').replace(/qu/g, 'k').replace(/c(?=[ei])/g, 's')
         .replace(/c/g, 'k').replace(/z/g, 's').replace(/v/g, 'b').replace(/ll/g, 'y').replace(/w/g, 'u')
         .replace(/(.)\1+/g, '$1').replace(/#/g, 'ch');
    return w;
  }
  function words(t) { return String(t || '').split(/[^0-9A-Za-zÀ-ÿñÑ]+/).filter(function (x) { return x.length >= 2; }); }
  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var prev = [], cur, i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur = [i]; var best = i;
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < best) best = cur[j];
      }
      if (best > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }
  var idxCache = {};
  function prodWords(p) {
    var txt = p.name + ' ' + p.desc + ' ' + p.code + ' ' + (p.sub || '');
    var c = idxCache[p.id];
    if (c && c.txt === txt) return c.w;
    var w = words(txt).map(function (x) { return { raw: x, s: sound(x) }; });
    idxCache[p.id] = { txt: txt, w: w };
    return w;
  }
  // 2 = igual o empieza igual (sonando igual), 1 = parecida (una o dos letras mal), 0 = nada
  function wordHit(qs, list) {
    var best = 0, tol = qs.length >= 7 ? 2 : qs.length >= 4 ? 1 : 0;
    for (var i = 0; i < list.length; i++) {
      var ws = list[i].s;
      if (ws === qs || (qs.length >= 2 && ws.indexOf(qs) === 0)) return 2;
      if (tol && (lev(qs, ws, tol) <= tol || (ws.length > qs.length && lev(qs, ws.slice(0, qs.length), tol) <= tol))) best = 1;
    }
    return best;
  }
  // Puntos del producto: 0 si alguna palabra buscada no aparece; si no, la peor coincidencia (2 = segura, 1 = parecida)
  function score(p, qs) {
    var list = prodWords(p), worst = 2;
    for (var i = 0; i < qs.length; i++) {
      var h = wordHit(qs[i], list);
      if (!h) return 0;
      if (h < worst) worst = h;
    }
    return worst;
  }
  // Algo en común aunque no sea todo (para «quizás te interese»)
  function partial(p, qs) {
    var list = prodWords(p), n = 0;
    qs.forEach(function (q) {
      if (wordHit(q, list)) { n += 2; return; }
      if (q.length >= 4 && list.some(function (w) { return w.s.slice(0, 3) === q.slice(0, 3) || lev(q, w.s, 2) <= 2; })) n += 1;
    });
    return n;
  }
  // «¿Quisiste decir…?»: cambia cada palabra que no existe tal cual por la del catálogo que suena igual o se parece más
  function suggestion(qRaw) {
    var dict = {};
    prods().forEach(function (p) {
      prodWords(p).forEach(function (w) { var f = fold(w.raw); if (!dict[f]) dict[f] = w; });
    });
    var changed = false;
    var out = words(qRaw).map(function (q) {
      var f = fold(q);
      if (dict[f]) return q;
      var sf = singular(f.replace(/[^a-z0-9]/g, ''));
      if (Object.keys(dict).some(function (k) { return singular(k.replace(/[^a-z0-9]/g, '')) === sf; })) return q;   // solo cambia el plural: está bien escrito
      var qs = sound(q), best = null, bd = 9;
      Object.keys(dict).forEach(function (k) {
        var w = dict[k];
        var d = w.s === qs ? 0 : lev(qs, w.s, 2);
        if (d < bd || (d === bd && best && k.length < best.length)) { bd = d; best = k; }
      });
      if (best && bd <= (qs.length >= 7 ? 2 : qs.length >= 4 ? 1 : 0) && best !== f) { changed = true; return dict[best].raw.toLowerCase(); }
      return q;
    });
    return changed ? out.join(' ') : '';
  }

  function isHome() { return view.cat === 'all' && !view.q.trim() && !view.full; }

  function renderGrid() {
    var home = isHome() && LOOKS.length > 0;
    $('looks').hidden = !home;
    $('catalog').hidden = home;
    if (home) return;
    var qRaw = view.q.trim();
    var qs = words(qRaw).map(sound).filter(Boolean);
    var base = (view.cat === 'new' ? newProds() : prods()).filter(function (p) {
      if (view.cat === 'new') return true;
      if (view.cat !== 'all' && p.cat !== view.cat) return false;
      if (view.cat !== 'all' && view.sub !== 'all' && p.sub !== view.sub) return false;
      return true;
    });
    var list = base, note = '', fix = '', elsewhere = false, similar = false;
    if (qs.length) {
      var sure = base.filter(function (p) { return score(p, qs) === 2; });
      list = sure.length ? sure : base.filter(function (p) { return score(p, qs) > 0; });
      if (!list.length && base.length !== prods().length) {
        var all = prods().filter(function (p) { return score(p, qs) === 2; });
        if (!all.length) all = prods().filter(function (p) { return score(p, qs) > 0; });
        if (all.length) { list = all; elsewhere = true; }
      }
      if (!list.length) {
        list = prods().map(function (p) { return { p: p, n: partial(p, qs) }; })
          .filter(function (x) { return x.n > 0; })
          .sort(function (a, b) { return b.n - a.n; })
          .slice(0, 8).map(function (x) { return x.p; });
        similar = list.length > 0;
      }
      fix = suggestion(qRaw);
      if (similar) note = 'No encontramos «' + qRaw + '». Quizás te interese:';
      else if (elsewhere) note = 'En esta sección no hay «' + qRaw + '», pero sí en otras:';
    }
    renderNear(note, fix);
    // Lo agotado no se muestra en la lista (sí en los ambientes, marcado "Agotado").
    list = list.filter(inStock);
    var grid = $('grid');
    grid.textContent = '';
    ctlBoxes = [];
    list.forEach(function (p) { grid.appendChild(card(p)); });
    var none = $('empty');
    if (!list.length) {
      none.hidden = false;
      if (!prods().length) none.textContent = 'Pronto agregaremos productos aquí.';
      else if (qs.length) none.textContent = 'No encontramos productos con esa búsqueda. Prueba con otra palabra o escríbenos por WhatsApp y te decimos si lo tenemos.';
      else none.textContent = 'Todavía no hay productos en esta sección.';
    } else {
      none.hidden = true;
    }
    $('count').textContent = prods().length && !similar ? list.length + (list.length === 1 ? ' producto' : ' productos') : '';
  }

  function renderNear(note, fix) {
    var box = $('near');
    if (!box) return;
    box.textContent = '';
    if (fix) {
      box.appendChild(document.createTextNode('¿Quisiste decir '));
      var b = el('button', 'near-fix', fix);
      b.type = 'button';
      b.addEventListener('click', function () { var i = $('q'); i.value = fix; view.q = fix; renderGrid(); i.focus(); });
      box.appendChild(b);
      box.appendChild(document.createTextNode('?'));
      if (note) box.appendChild(el('br'));
    }
    if (note) box.appendChild(el('span', null, note));
    box.hidden = !fix && !note;
  }

  /* ------------------- ambientes ("compra el ambiente") ------------------- */
  // Fotos de ambientes en la portada. Cada punto lleva al producto por su código:
  // el precio y si hay se leen del almacén al momento.
  var LOOKS = [
    { img: 'ambientes/mesa-servida.jpg', w: 1200, h: 800, title: 'Una mesa para recibir',
      phrase: ['La mesa de sus sueños', 'la hace con ', 'Mariposa'],
      spots: [
        { x: 48, y: 78, code: 'COC-012' },
        { x: 47, y: 54, code: 'COC-001' },
        { x: 79, y: 24, code: 'COC-055' },
        { x: 17, y: 43, code: 'COC-075' }
      ] }
  ];
  function byCode(code) { return prods().filter(function (p) { return p.code === code; })[0]; }
  function closeSpots(except) {
    var open = document.querySelectorAll('.spot.on');
    for (var i = 0; i < open.length; i++) if (open[i] !== except) { open[i].classList.remove('on'); open[i].setAttribute('aria-expanded', 'false'); }
  }
  function spotCard(p) {
    var c = el('div', 'spot-card');
    var th = el('div', 'spot-th');
    var pic = photosOf(p)[0];
    if (pic) { var im = el('img'); im.alt = ''; im.loading = 'lazy'; im.src = pic; th.appendChild(im); }
    c.appendChild(th);
    var info = el('div', 'spot-info');
    info.appendChild(el('p', 'spot-name', p.name));
    info.appendChild(el('p', 'spot-price', money(p.price)));
    var acts = el('div', 'spot-acts');
    var msg = 'Hola, me interesa: ' + p.name + (p.code ? ' (' + p.code + ')' : '');
    if (inStock(p)) {
      if (cartEnabled() && maxQty(p) > 0) {
        var add = el('button', 'spot-btn', (cart[p.id] || 0) > 0 ? 'Agregado' : 'Agregar'); add.type = 'button';
        add.addEventListener('click', function (e) { e.stopPropagation(); setQty(p.id, Math.min((cart[p.id] || 0) + 1, maxQty(p))); add.textContent = 'Agregado'; });
        acts.appendChild(add);
      }
    } else {
      acts.appendChild(el('span', 'spot-btn spot-out', 'Agotado'));
    }
    var wa = waChooser({ label: inStock(p) ? 'WhatsApp' : 'Consultar', caption: 'Por WhatsApp, escribir al:', message: msg,
      wrapCls: 'spot-wa', btnCls: 'spot-btn spot-ask', panelCls: 'spot-panel', listCls: 'ask-list', linkCls: 'ask-link' });
    if (wa) acts.appendChild(wa);
    info.appendChild(acts);
    c.appendChild(info);
    c.addEventListener('click', function (e) { e.stopPropagation(); });
    return c;
  }
  function renderLooks() {
    var box = $('looksList');
    if (!box) return;
    box.textContent = '';
    LOOKS.forEach(function (L) {
      var fig = el('figure', 'look');
      var stage = el('div', 'look-stage');
      stage.style.aspectRatio = L.w + ' / ' + L.h;
      var img = el('img', 'look-img'); img.alt = L.title; img.loading = 'lazy'; img.src = L.img;
      stage.appendChild(img);
      if (L.phrase) {
        var ph = el('p', 'look-phrase');
        ph.appendChild(document.createTextNode(L.phrase[0])); ph.appendChild(el('br'));
        ph.appendChild(document.createTextNode(L.phrase[1])); ph.appendChild(el('b', null, L.phrase[2]));
        stage.appendChild(ph);
      }
      var n = 0;
      L.spots.forEach(function (s) {
        var p = byCode(s.code);
        if (!p) return;
        n++;
        var spot = el('div', 'spot' + (s.y > 55 ? ' up' : '') + (s.x < 35 ? ' left' : s.x > 65 ? ' right' : ''));
        spot.style.left = s.x + '%'; spot.style.top = s.y + '%';
        var dot = el('button', 'spot-dot'); dot.type = 'button';
        dot.setAttribute('aria-label', p.name + ', ' + money(p.price));
        dot.setAttribute('aria-expanded', 'false');
        dot.addEventListener('click', function (e) {
          e.stopPropagation();
          var on = !spot.classList.contains('on');
          closeSpots(spot);
          spot.classList.toggle('on', on); dot.setAttribute('aria-expanded', String(on));
        });
        spot.appendChild(dot);
        spot.appendChild(spotCard(p));
        stage.appendChild(spot);
      });
      fig.appendChild(stage);
      var cap = el('figcaption', 'look-cap');
      cap.appendChild(el('span', null, L.title + (n ? ' · ' + n + (n === 1 ? ' pieza' : ' piezas') : '')));
      fig.appendChild(cap);
      box.appendChild(fig);
    });
    // Carrusel: un puntito por ambiente; se desliza con el dedo.
    var dots = $('looksDots');
    dots.textContent = '';
    dots.hidden = LOOKS.length < 2;
    if (LOOKS.length < 2) return;
    LOOKS.forEach(function (L, i) {
      var b = el('button', i === 0 ? 'on' : null); b.type = 'button'; b.setAttribute('aria-label', 'Ambiente ' + (i + 1));
      b.addEventListener('click', function () { box.scrollTo({ left: box.clientWidth * i, behavior: 'smooth' }); });
      dots.appendChild(b);
    });
    box.onscroll = function () {
      var i = Math.round(box.scrollLeft / Math.max(1, box.clientWidth));
      for (var k = 0; k < dots.children.length; k++) dots.children[k].className = k === i ? 'on' : '';
    };
  }
  document.addEventListener('click', function () { closeSpots(null); });

  function renderAll() {
    renderHeader();
    renderChips();
    renderSubs();
    renderPhrase();
    renderLooks();
    renderGrid();
  }

  /* ----------------------- carga de datos y refresco ----------------------- */
  function showState(msg, retry) {
    var s = $('state');
    s.textContent = '';
    s.appendChild(el('p', null, msg));
    if (retry) {
      var b = el('button', 'btn btn-sm', 'Reintentar');
      b.type = 'button';
      b.addEventListener('click', function () { load(true); });
      s.appendChild(b);
    }
    s.hidden = false;
    $('skeleton').hidden = true;
  }

  function signature(d) {
    return JSON.stringify([d.settings, d.categories, d.products, !!d.fromCache]);
  }

  var api = null;
  function load(first) {
    if (loading || !api) return;
    loading = true;
    api.loadCatalog().then(function (d) {
      loading = false;
      lastFetch = Date.now();
      $('skeleton').hidden = true;
      $('state').hidden = true;
      var sig = signature(d);
      var changed = sig !== lastSig;
      data = d;
      lastSig = sig;
      var cartChanged = reconcileCart();
      if (first || changed) renderAll();
      else renderHeader();           // solo la hora y el aviso
      if (cartChanged || first || changed) renderCart();
    }, function (e) {
      loading = false;
      if (!data) showState(M.errorText(M.toError(e)), true);
    });
  }

  function tick() { if (!document.hidden) load(false); }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - lastFetch > 20000) load(false);
  });
  window.addEventListener('online', function () { load(false); });

  /* ------------------------ apuntarse a las novedades ------------------------ */
  function cleanWa(v) {
    var d = String(v || '').replace(/\D/g, '');
    if (d.length === 8 && /^[5-7]/.test(d)) d = '53' + d;   // número cubano sin el 53 delante
    return d;
  }
  $('joinForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var msg = $('joinMsg'), btn = $('joinBtn');
    msg.className = 'join-msg';
    if ($('jWeb').value) { msg.textContent = '¡Listo! Te avisaremos cuando entre algo nuevo.'; return; }   // bots
    var email = $('jEmail').value.trim(), wa = cleanWa($('jWa').value);
    var bad = '';
    if (!email && !wa) bad = 'Escribe tu correo o tu WhatsApp.';
    else if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) bad = 'Revisa el correo: parece que le falta algo.';
    else if ($('jWa').value.trim() && (wa.length < 6 || wa.length > 15)) bad = 'Revisa el número de WhatsApp.';
    if (bad) { msg.textContent = bad; msg.className = 'join-msg is-err'; return; }
    btn.disabled = true; msg.textContent = 'Guardando…';
    api.signup($('jName').value.trim(), email, wa, $('jWaOk').checked).then(function () {
      $('joinForm').reset();
      msg.textContent = '¡Listo! Te avisaremos cuando entre algo nuevo.';
    }, function (er) {
      msg.className = 'join-msg is-err';
      msg.textContent = er && er.status === 400 ? 'Revisa los datos e inténtalo otra vez.' : 'No se pudo guardar. Revisa tu conexión e inténtalo otra vez.';
    }).then(function () { btn.disabled = false; });
  });

  /* ------------------------ interacción del encabezado ------------------------ */
  $('viewerClose').addEventListener('click', closeViewer);
  $('viewerPrev').addEventListener('click', function () { viewerShow(vw.i - 1); });
  $('viewerNext').addEventListener('click', function () { viewerShow(vw.i + 1); });
  $('viewer').addEventListener('close', function () { document.documentElement.classList.remove('menu-open'); });
  // Tocar fuera de la foto (en la página de atrás) cierra.
  $('viewer').addEventListener('click', function (e) {
    if (e.target !== $('viewer')) return;
    var r = $('viewer').getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeViewer();
  });
  $('viewer').addEventListener('keydown', function (e) {
    if (e.key === 'ArrowLeft') viewerShow(vw.i - 1);
    else if (e.key === 'ArrowRight') viewerShow(vw.i + 1);
  });
  // Deslizar con el dedo para cambiar de foto.
  $('viewerStage').addEventListener('touchstart', function (e) { vw.x0 = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
  $('viewerStage').addEventListener('touchend', function (e) {
    if (vw.x0 == null || vw.pics.length < 2) return;
    var dx = e.changedTouches[0].clientX - vw.x0; vw.x0 = null;
    if (Math.abs(dx) > 40) viewerShow(vw.i + (dx < 0 ? 1 : -1));
  });
  $('menuBtn').addEventListener('click', openMenu);
  $('menuClose').addEventListener('click', closeMenu);
  $('menu').addEventListener('close', function () { document.documentElement.classList.remove('menu-open'); $('menuBtn').focus({ preventScroll: true }); });
  $('menu').addEventListener('click', function (e) { if (e.target === $('menu')) closeMenu(); });   // tocar fuera cierra
  $('waBtn').addEventListener('click', function () { setPop('waBtn', 'waPop', $('waPop').hidden); });
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.closest && !t.closest('.topbar')) closePops();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePops(); });

  $('q').addEventListener('input', function (e) { view.q = e.target.value; renderGrid(); });
  $('q').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); var t = $('listTitle'); if (t && t.scrollIntoView) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });
  $('seeAll').addEventListener('click', function () { selectCat('all', true); });
  $('looksAll').addEventListener('click', function () {
    selectCat('all', true);
    var t = $('listTitle'); if (t && t.scrollIntoView) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  /* ---------------------------------- inicio ---------------------------------- */
  // La tienda se puede instalar como app desde el navegador (Añadir a la pantalla de inicio).
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
  M.open().then(function (a) {
    api = a;
    load(true);
    setInterval(tick, POLL_MS);
  }, function (e) {
    showState(M.errorText(M.toError(e)), false);
  });
})();
