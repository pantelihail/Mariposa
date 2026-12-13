/* =====================================================================
   MARIPOSA · Almacén › Vitrina
   Las fotos y videos que pasan arriba en la portada de la tienda.
   La dueña sube una foto o un video, escribe la frase, elige los
   productos y toca en la foto dónde va cada número.
   Todo lo que viene de la base de datos se escribe con textContent.
   ===================================================================== */
(function (global) {
  'use strict';
  var M = global.Mariposa, UI = global.UI, el = UI.el;
  var MAX_MB = 20, HEAVY_MB = 6, MAX_SPOTS = 12;

  var ctx = null;        // { api, products(), categories(), fail(e) }
  var state = { list: null, loading: false, error: '' };
  var panel = null;

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function byCode(code) { return ctx.products().filter(function (p) { return p.code === code; })[0] || null; }
  function isVideoFile(f) { return /^video\//.test(f.type || '') || /\.(mp4|webm)$/i.test(f.name || ''); }
  function mb(n) { return (n / 1048576).toFixed(1).replace('.', ','); }

  function mount(p, c) { panel = p; ctx = c; render(); }
  function load(force) {
    if (state.loading || (state.list && !force)) return;
    state.loading = true; state.error = ''; render();
    ctx.api.loadShowcase().then(function (list) { state.list = list; }, function (e) { state.error = M.errorText(M.toError(e)); })
      .then(function () { state.loading = false; render(); });
  }

  /* ------------------------------ lista ------------------------------ */
  function render() {
    if (!panel) return;
    UI.clear(panel);
    var head = el('div', 'vt-head');
    var tx = el('div');
    tx.appendChild(el('h2', 'vt-title', 'Vitrina'));
    tx.appendChild(el('p', 'vt-lede', 'Las fotos y videos que pasan arriba en la portada de la tienda, en este orden. Los cambios salen en la tienda al momento.'));
    head.appendChild(tx);
    var add = el('button', 'btn btn-primary', '+ Añadir'); add.type = 'button';
    add.addEventListener('click', function () { editor(null); });
    head.appendChild(add);
    panel.appendChild(head);

    if (state.loading && !state.list) { panel.appendChild(el('p', 'empty', 'Cargando…')); return; }
    if (state.error) {
      var e = el('p', 'empty', state.error + ' ');
      var again = el('button', 'link-btn', 'Reintentar'); again.type = 'button';
      again.addEventListener('click', function () { load(true); });
      e.appendChild(again); panel.appendChild(e); return;
    }
    var list = state.list || [];
    if (!list.length) { panel.appendChild(el('p', 'empty', 'Todavía no hay nada en la vitrina. Toque «+ Añadir» para subir la primera foto o video.')); return; }
    var ul = el('ul', 'vt-list');
    list.forEach(function (v, i) { ul.appendChild(row(v, i, list)); });
    panel.appendChild(ul);
  }

  function thumb(v) {
    var box = el('div', 'vt-th');
    var url = v.media || v.mediaM, vid = v.media ? v.video : v.videoM;
    if (url) {
      var m = el(vid ? 'video' : 'img');
      if (vid) { m.muted = true; m.preload = 'metadata'; m.src = url + '#t=0.5'; } else { m.alt = ''; m.loading = 'lazy'; m.src = url; }
      box.appendChild(m);
      if (vid) box.appendChild(el('span', 'vt-play', '▶'));
    }
    return box;
  }

  function row(v, i, list) {
    var li = el('li', 'vt-row card' + (v.visible ? '' : ' off'));
    li.appendChild(thumb(v));
    var info = el('div', 'vt-info');
    info.appendChild(el('p', 'vt-name', v.title || v.phrase.split('\n')[0] || 'Sin título'));
    var meta = [];
    meta.push(v.video || v.videoM ? 'Video' : 'Foto');
    if (v.spots.length) meta.push(v.spots.length === 1 ? '1 producto' : v.spots.length + ' productos');
    else if (v.cat) { var c = ctx.categories().filter(function (x) { return x.id === v.cat; })[0]; meta.push('Lleva a ' + (c ? c.name : v.cat)); }
    if (!v.visible) meta.push('Oculta');
    info.appendChild(el('p', 'vt-meta', meta.join(' · ')));
    li.appendChild(info);

    var acts = el('div', 'vt-acts');
    function mini(text, label, fn, dis) {
      var b = el('button', 'btn btn-sm btn-quiet', text); b.type = 'button'; b.setAttribute('aria-label', label); b.disabled = !!dis;
      b.addEventListener('click', fn); acts.appendChild(b); return b;
    }
    mini('↑', 'Subir', function () { move(i, -1); }, i === 0);
    mini('↓', 'Bajar', function () { move(i, 1); }, i === list.length - 1);
    mini('Editar', 'Editar', function () { editor(v); });
    var vis = mini(v.visible ? 'Ocultar' : 'Mostrar', v.visible ? 'Ocultar de la tienda' : 'Mostrar en la tienda', function () {
      var next = {}; Object.keys(v).forEach(function (k) { next[k] = v[k]; }); next.visible = !v.visible;
      UI.busy(vis, ctx.api.saveShowcase(next).then(function (saved) {
        replace(saved); UI.toast(saved.visible ? 'Ya se ve en la tienda.' : 'Oculta: ya no sale en la tienda.', 'ok');
      }, ctx.fail));
    });
    var del = el('button', 'btn btn-sm btn-danger', 'Eliminar'); del.type = 'button';
    UI.armConfirm(del, 'Toca otra vez para eliminar', function () {
      UI.busy(del, ctx.api.deleteShowcase(v.id).then(function () {
        ctx.api.removeVitrina(v.mediaPath); ctx.api.removeVitrina(v.mediaMPath);
        state.list = state.list.filter(function (x) { return x.id !== v.id; });
        render(); UI.toast('Eliminada de la vitrina.', 'ok');
      }, ctx.fail));
    });
    acts.appendChild(del);
    li.appendChild(acts);
    return li;
  }
  function replace(saved) {
    var found = false;
    state.list = (state.list || []).map(function (x) { if (x.id === saved.id) { found = true; return saved; } return x; });
    if (!found) state.list.push(saved);
    state.list.sort(function (a, b) { return a.position - b.position; });
    render();
  }
  function move(i, d) {
    var list = state.list.slice(), j = i + d;
    if (j < 0 || j >= list.length) return;
    var t = list[i]; list[i] = list[j]; list[j] = t;
    list.forEach(function (x, k) { x.position = k + 1; });
    state.list = list; render();
    ctx.api.orderShowcase(list.map(function (x) { return x.id; })).then(null, function (e) { ctx.fail(e); load(true); });
  }

  /* ------------------------------ editor ------------------------------ */
  function editor(v) {
    var isNew = !v;
    var d = {
      id: v ? v.id : null, visible: v ? v.visible : true, position: v ? v.position : ((state.list || []).length + 1),
      mediaPath: v ? v.mediaPath : '', media: v ? v.media : '', video: v ? v.video : false,
      mediaMPath: v ? v.mediaMPath : '', mediaM: v ? v.mediaM : '', videoM: v ? v.videoM : false,
      phrase: v ? v.phrase : '', label: v ? v.label : '', title: v ? v.title : '', cta: v ? v.cta : '', cat: v ? v.cat : '',
      spots: v ? v.spots.map(function (s) { return { code: s.code, x: s.x, y: s.y, mx: s.mx, my: s.my }; }) : []
    };
    var pending = { main: null, phone: null };   // archivos elegidos y aún no subidos
    var removePhone = false;
    var sel = d.spots.length ? 0 : -1;           // número elegido para colocar en la foto

    var form = el('form', 'vt-form'); form.noValidate = true;

    // Foto o video principal
    var fMain = el('input'); fMain.type = 'file'; fMain.accept = 'image/jpeg,image/png,image/webp,video/mp4,video/webm';
    var wMain = UI.field('Foto o video', fMain, 'Foto: se ve en la PC y en el teléfono. Video: corto (5 a 15 segundos) y sin sonido; lo más ligero posible, porque los clientes lo ven con sus datos.');
    form.appendChild(wMain);
    var prevMain = el('div', 'vt-prev');
    form.appendChild(prevMain);

    // Versión para el teléfono (opcional)
    var fPhone = el('input'); fPhone.type = 'file'; fPhone.accept = fMain.accept;
    var wPhone = UI.field('Versión vertical para el teléfono (opcional)', fPhone, 'Si no pone ninguna, en el teléfono se usa la misma de arriba.');
    form.appendChild(wPhone);
    var phoneBox = el('div', 'vt-phonebox');
    form.appendChild(phoneBox);

    var phrase = el('textarea'); phrase.maxLength = 160; phrase.rows = 2; phrase.value = d.phrase;
    phrase.placeholder = 'La mesa de sus sueños\nla hace con Mariposa';
    form.appendChild(UI.field('Frase sobre la foto', phrase, 'Escriba en dos renglones. La última palabra sale en negrita.'));
    var title = UI.input('text', d.title, 80); title.placeholder = 'Una mesa para recibir';
    form.appendChild(UI.field('Título', title, 'Sale arriba de la lista de productos al tocar el botón.'));
    var label = UI.input('text', d.label, 80); label.placeholder = 'El paladar · mesa para dos';
    form.appendChild(UI.field('Texto pequeño (opcional)', label));

    // Productos
    var prodWrap = el('div', 'field');
    prodWrap.appendChild(el('span', 'flabel', 'Productos que salen en la foto'));
    prodWrap.appendChild(el('p', 'hint', 'Búsquelos por nombre o código y tóquelos para añadirlos. Después toque en la foto dónde está cada uno.'));
    var find = UI.input('search', '', 60); find.placeholder = 'Buscar producto…'; find.className = 'input';
    prodWrap.appendChild(find);
    var results = el('div', 'vt-results'); prodWrap.appendChild(results);
    var chosen = el('ol', 'vt-chosen'); prodWrap.appendChild(chosen);
    form.appendChild(prodWrap);

    var cta = UI.input('text', d.cta, 40); cta.placeholder = 'Armar esta mesa';
    form.appendChild(UI.field('Texto del botón', cta, 'Con productos, el botón abre la lista para añadirlos al pedido. Sin productos, lleva a la categoría de abajo.'));
    var cats = [['', '— Ninguna —']].concat(ctx.categories().map(function (c) { return [c.id, c.name]; }));
    var cat = UI.select(cats, d.cat || '');
    form.appendChild(UI.field('Sin productos, el botón lleva a', cat));

    var err = el('p', 'err'); err.hidden = true; err.setAttribute('role', 'alert'); form.appendChild(err);
    var row2 = el('div', 'actions');
    var cancel = el('button', 'btn btn-quiet', 'Cancelar'); cancel.type = 'button';
    cancel.addEventListener('click', function () { UI.modal.close(); });
    var go = el('button', 'btn btn-primary push', isNew ? 'Añadir a la vitrina' : 'Guardar'); go.type = 'submit';
    row2.appendChild(cancel); row2.appendChild(go); form.appendChild(row2);

    /* --- vista previa donde se tocan los números --- */
    function stageFor(url, isVid, which) {
      var st = el('div', 'vt-stage');
      var m = el(isVid ? 'video' : 'img');
      if (isVid) { m.muted = true; m.loop = true; m.autoplay = true; m.playsInline = true; m.setAttribute('playsinline', ''); }
      else m.alt = '';
      m.src = url; m.draggable = false;
      st.appendChild(m);
      d.spots.forEach(function (s, i) {
        var x = which === 'm' ? s.mx : s.x, y = which === 'm' ? s.my : s.y;
        if (x == null || y == null) return;
        var dot = el('span', 'vt-dot' + (i === sel ? ' on' : ''), pad(i + 1));
        dot.style.left = x + '%'; dot.style.top = y + '%';
        st.appendChild(dot);
      });
      st.addEventListener('click', function (e) {
        if (sel < 0 || !d.spots[sel]) { UI.toast('Primero elija un producto de la lista.', 'bad'); return; }
        var r = st.getBoundingClientRect();
        var x = Math.round(Math.max(0, Math.min(100, (e.clientX - r.left) / r.width * 100)) * 10) / 10;
        var y = Math.round(Math.max(0, Math.min(100, (e.clientY - r.top) / r.height * 100)) * 10) / 10;
        var s = d.spots[sel];
        if (which === 'm') { s.mx = x; s.my = y; } else { s.x = x; s.y = y; if (!hasPhone()) { s.mx = null; s.my = null; } }
        // Pasa solo al siguiente que falta por colocar.
        var next = -1;
        d.spots.forEach(function (q, k) { if (next < 0 && k !== sel && (q.x == null || (hasPhone() && q.mx == null))) next = k; });
        if (next >= 0) sel = next;
        drawPreviews(); drawChosen();
      });
      return st;
    }
    function hasPhone() { return !removePhone && !!(pending.phone || d.mediaM); }
    function drawPreviews() {
      UI.clear(prevMain);
      var mu = pending.main ? pending.main.url : d.media, mv = pending.main ? pending.main.video : d.video;
      if (mu) {
        if (d.spots.length) prevMain.appendChild(el('p', 'hint', hasPhone() ? 'En la PC: toque dónde va el número elegido.' : 'Toque en la foto dónde va el número elegido.'));
        prevMain.appendChild(stageFor(mu, mv, 'x'));
      }
      UI.clear(phoneBox);
      if (hasPhone()) {
        var pu = pending.phone ? pending.phone.url : d.mediaM, pv = pending.phone ? pending.phone.video : d.videoM;
        if (d.spots.length) phoneBox.appendChild(el('p', 'hint', 'En el teléfono: toque dónde va el número elegido.'));
        var st = stageFor(pu, pv, 'm'); st.classList.add('vt-stage-m');
        phoneBox.appendChild(st);
        var rm = el('button', 'link-btn', 'Quitar la versión del teléfono'); rm.type = 'button';
        rm.addEventListener('click', function () { removePhone = true; pending.phone = null; fPhone.value = ''; d.spots.forEach(function (s) { s.mx = null; s.my = null; }); drawPreviews(); drawChosen(); });
        phoneBox.appendChild(rm);
      }
    }
    function drawChosen() {
      UI.clear(chosen);
      d.spots.forEach(function (s, i) {
        var p = byCode(s.code);
        var li = el('li', 'vt-ch' + (i === sel ? ' on' : ''));
        var pick = el('button', 'vt-pick'); pick.type = 'button';
        pick.appendChild(el('span', 'vt-n', pad(i + 1)));
        pick.appendChild(el('span', 'vt-pn', p ? p.name : s.code + ' (ya no existe)'));
        var missing = s.x == null || (hasPhone() && s.mx == null);
        pick.appendChild(el('span', 'vt-where', missing ? 'Toque en la foto' : 'Colocado'));
        pick.addEventListener('click', function () { sel = i; drawPreviews(); drawChosen(); });
        li.appendChild(pick);
        var x = el('button', 'vt-x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Quitar este producto');
        x.addEventListener('click', function () { d.spots.splice(i, 1); if (sel >= d.spots.length) sel = d.spots.length - 1; drawPreviews(); drawChosen(); });
        li.appendChild(x);
        chosen.appendChild(li);
      });
    }
    function drawResults() {
      UI.clear(results);
      var q = M.fold(find.value.trim());
      if (q.length < 2) return;
      var have = {}; d.spots.forEach(function (s) { have[s.code] = 1; });
      var hits = ctx.products().filter(function (p) { return p.code && !have[p.code] && (M.fold(p.name + ' ' + p.code).indexOf(q) !== -1); }).slice(0, 8);
      if (!hits.length) { results.appendChild(el('p', 'hint', 'No hay productos con eso.')); return; }
      hits.forEach(function (p) {
        var b = el('button', 'vt-hit'); b.type = 'button';
        if (p.photo) { var im = el('img'); im.alt = ''; im.src = p.photo; b.appendChild(im); }
        b.appendChild(el('span', null, p.name + ' · ' + p.code));
        b.addEventListener('click', function () {
          if (d.spots.length >= MAX_SPOTS) { UI.toast('Máximo ' + MAX_SPOTS + ' productos por foto.', 'bad'); return; }
          d.spots.push({ code: p.code, x: null, y: null, mx: null, my: null });
          sel = d.spots.length - 1; find.value = ''; drawResults(); drawPreviews(); drawChosen();
          UI.toast('Ahora toque en la foto dónde está.', 'ok');
        });
        results.appendChild(b);
      });
    }
    find.addEventListener('input', drawResults);

    function takeFile(input, slot) {
      var f = input.files && input.files[0];
      if (!f) return;
      var vid = isVideoFile(f);
      if (vid && f.size > MAX_MB * 1048576) { UI.toast('Ese video pesa ' + mb(f.size) + ' MB y el máximo es ' + MAX_MB + '. Recórtelo o pida una versión más ligera.', 'bad'); input.value = ''; return; }
      if (vid && f.size > HEAVY_MB * 1048576) UI.toast('El video pesa ' + mb(f.size) + ' MB: se puede, pero gasta datos a los clientes. Mejor uno más corto.', 'bad');
      var prev = pending[slot]; if (prev && prev.url) URL.revokeObjectURL(prev.url);
      pending[slot] = { file: f, video: vid, url: URL.createObjectURL(f) };
      if (slot === 'phone') removePhone = false;
      drawPreviews(); drawChosen();
    }
    fMain.addEventListener('change', function () { takeFile(fMain, 'main'); });
    fPhone.addEventListener('change', function () { takeFile(fPhone, 'phone'); });

    function upload(slot) {
      var p = pending[slot];
      if (!p) return Promise.resolve(null);
      if (p.video) {
        var ext = /webm/i.test(p.file.type || p.file.name) ? 'webm' : 'mp4';
        return ctx.api.uploadVitrina(p.file, ext);
      }
      return M.shrinkImage(p.file, 1800, 0.85).then(function (blob) { return ctx.api.uploadVitrina(blob, 'jpg'); });
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      err.hidden = true;
      if (!pending.main && !d.mediaPath) { err.textContent = 'Falta la foto o el video.'; err.hidden = false; return; }
      var unplaced = d.spots.filter(function (s) { return s.x == null || (hasPhone() && s.mx == null); }).length;
      if (unplaced) { err.textContent = unplaced === 1 ? 'Falta tocar en la foto dónde va un producto.' : 'Faltan ' + unplaced + ' productos por colocar en la foto.'; err.hidden = false; return; }
      d.phrase = phrase.value.replace(/\r/g, '').trim(); d.title = title.value.trim(); d.label = label.value.trim();
      d.cta = cta.value.trim(); d.cat = cat.value;
      var oldMain = d.mediaPath, oldPhone = d.mediaMPath, up = [];
      go.textContent = pending.main && pending.main.video || pending.phone && pending.phone.video ? 'Subiendo el video…' : 'Guardando…';
      var job = Promise.all([upload('main'), upload('phone')]).then(function (r) {
        if (r[0]) { d.mediaPath = r[0].path; up.push(r[0].path); }
        if (r[1]) { d.mediaMPath = r[1].path; up.push(r[1].path); }
        if (removePhone) d.mediaMPath = '';
        return ctx.api.saveShowcase(d);
      }).then(function (saved) {
        if (oldMain && oldMain !== saved.mediaPath) ctx.api.removeVitrina(oldMain);
        if (oldPhone && oldPhone !== saved.mediaMPath) ctx.api.removeVitrina(oldPhone);
        replace(saved); UI.modal.close();
        UI.toast(isNew ? 'Añadida. Ya sale en la portada de la tienda.' : 'Guardado. Ya se ve así en la tienda.', 'ok');
      }, function (er) {
        up.forEach(function (p) { ctx.api.removeVitrina(p); });
        go.textContent = isNew ? 'Añadir a la vitrina' : 'Guardar';
        err.textContent = M.errorText(M.toError(er)); err.hidden = false;
      });
      UI.busy(go, job);
    });

    drawPreviews(); drawChosen();
    UI.modal.open(isNew ? 'Añadir a la vitrina' : 'Editar la vitrina', form, function () {
      ['main', 'phone'].forEach(function (k) { if (pending[k] && pending[k].url) URL.revokeObjectURL(pending[k].url); });
    });
  }

  global.Vitrina = { mount: mount, load: load };
})(window);
