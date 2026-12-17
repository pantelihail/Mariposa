/* Botón flotante «Volver arriba»: aparece al bajar por la lista y lleva al principio de un toque.
   Se aparta solo de la barra de abajo (pedido o cobro) y, en Ventas en la laptop, del panel de la venta. */
(function () {
  'use strict';
  var btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'to-top'; btn.hidden = true;
  btn.setAttribute('aria-label', 'Volver arriba'); btn.title = 'Volver arriba';
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M12 19V5M5 12l7-7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  btn.addEventListener('click', function () {
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    var s = document.querySelector('input[type=search]');
    // En la laptop deja el cursor listo en la búsqueda; en el teléfono no, para que no salga el teclado.
    var fine = window.matchMedia && window.matchMedia('(pointer: fine)').matches;
    if (fine && s && s.offsetParent !== null) setTimeout(function () { try { s.focus({ preventScroll: true }); } catch (e) {} }, reduce ? 0 : 400);
  });
  function shown(n) { if (!n || n.hidden) return false; var r = n.getBoundingClientRect(); return r.height > 0 && getComputedStyle(n).display !== 'none'; }
  var ticking = false;
  function place() {
    ticking = false;
    btn.hidden = window.scrollY < 700;
    if (btn.hidden) return;
    var bottom = 18, right = 18;
    var bar = document.querySelector('.cartbar');
    if (shown(bar)) bottom += bar.getBoundingClientRect().height;
    var left = document.querySelector('.vleft'), panel = document.querySelector('.salepanel');
    if (left && shown(panel)) right = Math.max(18, window.innerWidth - left.getBoundingClientRect().right + 4);
    btn.style.bottom = 'calc(' + bottom + 'px + env(safe-area-inset-bottom, 0px))';
    btn.style.right = right + 'px';
  }
  function ask() { if (!ticking) { ticking = true; requestAnimationFrame(place); } }
  window.addEventListener('scroll', ask, { passive: true });
  window.addEventListener('resize', ask);
  document.addEventListener('click', function () { setTimeout(ask, 60); });   // al agregar sale la barra del pedido: se aparta
  function mount() { document.body.appendChild(btn); place(); }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();
