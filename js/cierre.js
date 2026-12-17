/* =====================================================================
   MARIPOSA · Cierre del día
   Un resumen de todo lo vendido en un día: total, devoluciones, lo cobrado
   por forma de pago, cada producto vendido y la lista de ventas. Se puede
   compartir por WhatsApp, copiar, imprimir (o guardar como PDF) y bajar en CSV.

   Lo usan Ventas (el trabajador) y Almacén (la dueña):
   - La dueña además ve la ganancia, el cuadre de caja que dejó el trabajador
     y los productos por reponer (opts.owner = true).
   - El trabajador cuenta la caja al final (opts.cuadre) y nunca ve costos.

   Todo texto de la base de datos se escribe con textContent.
   Sin ?. ni ?? (teléfonos viejos).
   ===================================================================== */
(function (global) {
  'use strict';

  var M = global.Mariposa;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function round2(n) { return Math.round(n * 100) / 100; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function toast(msg, kind) { if (global.UI && global.UI.toast) global.UI.toast(msg, kind); }
  function parseDecimal(s) {
    s = String(s == null ? '' : s).replace(/\s/g, '');
    if (!/^\d{1,9}([.,]\d{1,2})?$/.test(s)) return null;
    return Number(s.replace(',', '.'));
  }

  // Lo que llevaba una venta anulada y, para el dueño, cuánto tiene que haber ahora en cada sitio.
  function voidItems(s, stockOf) {
    return (s.items || []).map(function (i) {
      var p = stockOf ? stockOf(i.productId) : null;
      return (i.qty - (i.returned || 0)) + ' × ' + i.name + (i.code ? ' (' + i.code + ')' : '') +
        (p && p.counted !== false ? ' — ahora debe haber: tienda ' + p.store + ', almacén ' + p.warehouse : '');
    });
  }

  /* ------------------------------ cálculo ------------------------------ */
  // Las ventas anuladas no cuentan: se listan aparte. Lo devuelto se resta.
  function summarize(sales) {
    var valid = [], voided = [], units = 0, gross = 0, returned = 0, byProd = {}, order = [], returns = [];
    (sales || []).forEach(function (s) { (s.voidedAt ? voided : valid).push(s); });
    valid.sort(function (a, b) { return new Date(a.soldAt) - new Date(b.soldAt); });
    voided.sort(function (a, b) { return new Date(a.soldAt) - new Date(b.soldAt); });
    valid.forEach(function (s) {
      gross += s.total;
      (s.items || []).forEach(function (i) {
        var net = i.qty - (i.returned || 0);
        units += net;
        if (net <= 0) return;
        var key = i.productId || (i.name + '|' + i.code);
        if (!byProd[key]) { byProd[key] = { name: i.name, code: i.code || '', qty: 0, amount: 0 }; order.push(key); }
        byProd[key].qty += net;
        byProd[key].amount = round2(byProd[key].amount + M.lineAmt(net, i.unitPrice));
      });
      (s.returns || []).forEach(function (r) { returned += Number(r.total) || 0; returns.push({ sale: s, ret: r }); });
    });
    returns.sort(function (a, b) { return new Date(a.ret.at) - new Date(b.ret.at); });
    var items = order.map(function (k) { return byProd[k]; });
    items.sort(function (a, b) { return b.amount - a.amount || a.name.localeCompare(b.name); });
    gross = round2(gross); returned = round2(returned);
    return { valid: valid, voided: voided, count: valid.length, units: units, gross: gross, returned: returned, total: round2(gross - returned),
             pay: M.netTotals(valid), refund: M.refundTotals(valid), returns: returns, items: items };
  }

  function fmtMoney(n, settings) { return M.money(n, settings && settings.currency); }
  function payAmt(n, cur) { return M.money(n) + ' ' + cur; }
  function curOf(methodId) { var m = M.payMethod(methodId); return m ? m.cur : ''; }

  // "Cuadra", "Sobran 200.00 MN" o "Faltan 200.00 MN".
  function diffText(counted, expected, cur) {
    var d = round2(counted - expected);
    if (d === 0) return 'Cuadra';
    return (d > 0 ? 'Sobran ' : 'Faltan ') + payAmt(Math.abs(d), cur);
  }
  function retLine(x) {
    var r = x.ret, names = r.items.map(function (i) { return i.qty + ' × ' + i.name; }).join(', ');
    var how = r.mode === 'exchange' ? 'cambio por otro producto' : (r.refund && r.refund.length ? 'devuelto ' + M.payLine({ payments: r.refund }).replace(/ · /g, ' ') : 'devolución sin dinero');
    return { names: names, how: how, reason: r.reason || '' };
  }
  function countHead(c, withDate) { return (withDate ? M.fmtDateTime(c.at) : M.fmtTime(c.at)) + (c.seller ? ' · ' + c.seller : ''); }
  // ¿Algún renglón del cuadre no cuadra? (la dueña lo ve resaltado)
  function countOff(c) {
    var off = [];
    M.PAY_METHODS.forEach(function (m) {
      if (c.counted[m.id] == null) return;
      if (round2(c.counted[m.id] - (c.expected[m.id] || 0)) !== 0) off.push(m.label + ': ' + diffText(c.counted[m.id], c.expected[m.id] || 0, m.cur).toLowerCase());
    });
    return off;
  }
  function countBox(c, withDate) {
    var box = el('div', 'cz-rows cz-count');
    box.appendChild(el('p', 'cz-counthead', countHead(c, withDate) + (c.note ? ' — ' + c.note : '')));
    M.PAY_METHODS.forEach(function (m) {
      if (c.counted[m.id] == null) return;
      var exp = c.expected[m.id] || 0, d = round2(c.counted[m.id] - exp);
      box.appendChild(row(m.label, 'Debía haber ' + payAmt(exp, m.cur) + ' · contó ' + payAmt(c.counted[m.id], m.cur),
                          diffText(c.counted[m.id], exp, m.cur), d === 0 ? 'cz-ok' : 'cz-diff'));
    });
    return box;
  }

  /* ------------------------------ texto ------------------------------ */
  // extra: { owner, profit, counts, restock }
  function text(sum, settings, label, extra) {
    extra = extra || {};
    var L = [];
    L.push('CIERRE DEL DÍA · ' + ((settings && settings.name) || 'Mariposa'));
    L.push(label);
    L.push('');
    L.push('Ventas: ' + sum.count + ' · Unidades: ' + sum.units);
    if (sum.returned > 0) {
      L.push('Vendido: ' + fmtMoney(sum.gross, settings));
      L.push('Devuelto: −' + fmtMoney(sum.returned, settings));
    }
    L.push('TOTAL VENDIDO: ' + fmtMoney(sum.total, settings));
    L.push('');
    L.push('COBRADO' + (sum.returned > 0 ? ' (menos lo devuelto)' : ''));
    M.PAY_METHODS.forEach(function (m) {
      L.push('• ' + m.label + ': ' + payAmt(sum.pay[m.id].amt, m.cur) + ' (' + plural(sum.pay[m.id].n, 'venta', 'ventas') + ')');
    });
    if (sum.returns.length) {
      L.push('');
      L.push('DEVOLUCIONES Y CAMBIOS');
      sum.returns.forEach(function (x) {
        var d = retLine(x);
        L.push('• ' + M.fmtTime(x.ret.at) + ' · ' + d.names + ' — ' + d.how + (d.reason ? ' — ' + d.reason : ''));
      });
    }
    if (sum.items.length) {
      L.push('');
      L.push('LO VENDIDO');
      sum.items.forEach(function (i) { L.push('• ' + i.qty + ' × ' + i.name + ' — ' + fmtMoney(i.amount, settings)); });
    }
    if (extra.owner && extra.profit) {
      var p = extra.profit;
      L.push('');
      L.push('GANANCIA');
      L.push('• Costo de lo vendido: ' + fmtMoney(p.cost, settings));
      L.push('• Ganancia: ' + fmtMoney(p.profit, settings) + (p.revenueKnown > 0 ? ' (' + Math.round(100 * p.profit / p.revenueKnown) + '% de lo vendido)' : ''));
      if (!p.complete) L.push('• ' + plural(p.unknownUnits, 'unidad sin costo no cuenta', 'unidades sin costo no cuentan') + ' en la ganancia.');
    }
    if (extra.counts && extra.counts.length) {
      L.push('');
      L.push('CUADRE DE CAJA');
      extra.counts.forEach(function (c) {
        L.push(countHead(c) + (c.note ? ' — ' + c.note : ''));
        M.PAY_METHODS.forEach(function (m) {
          if (c.counted[m.id] == null) return;
          L.push('• ' + m.label + ': debía haber ' + payAmt(c.expected[m.id] || 0, m.cur) + ' · contó ' + payAmt(c.counted[m.id], m.cur) + ' · ' + diffText(c.counted[m.id], c.expected[m.id] || 0, m.cur));
        });
      });
    }
    if (sum.voided.length) {
      L.push('');
      L.push('Ventas anuladas: ' + sum.voided.length + '. Esa mercancía tiene que estar ahí:');
      sum.voided.forEach(function (s) {
        L.push('• ' + (s.number ? 'N.º ' + s.number + ' · ' : '') + fmtMoney(s.total, settings) + (s.seller ? ' · ' + s.seller : ''));
        voidItems(s, extra.stockOf).forEach(function (t) { L.push('   ' + t); });
      });
    }
    if (extra.owner && extra.restock && extra.restock.length) {
      L.push('');
      L.push('POR REPONER');
      extra.restock.forEach(function (r) {
        L.push('• ' + r.name + ' — ' + (r.total === 0 ? 'agotado' : 'tienda ' + r.store + ', almacén ' + r.warehouse));
      });
    }
    return L.join('\n');
  }

  /* ------------------------------ CSV ------------------------------ */
  function csvRows(sum, extra) {
    extra = extra || {};
    var head = ['Fecha', 'Hora', 'Vendedor', 'Producto', 'Código', 'Cantidad', 'Devueltas', 'Precio', 'Importe',
                'Efectivo MN', 'Efectivo USD', 'Transferencia (MN)', 'Estado'];
    if (extra.owner) head.push('Costo unitario', 'Ganancia');
    var rows = [head];
    function add(s, estado) {
      var pays = {};
      M.normPayments(s).forEach(function (p) { pays[p.method] = p.amount; });
      (s.items || []).forEach(function (i, idx) {
        var net = i.qty - (i.returned || 0);
        var row = [M.fmtDate(s.soldAt), M.fmtTime(s.soldAt), s.seller || '', i.name, i.code || '', i.qty, i.returned || 0,
                   i.unitPrice.toFixed(2), M.lineAmt(net, i.unitPrice).toFixed(2),
                   idx === 0 && pays.cash_mn ? pays.cash_mn.toFixed(2) : '',
                   idx === 0 && pays.cash_usd ? pays.cash_usd.toFixed(2) : '',
                   idx === 0 && pays.transfer ? pays.transfer.toFixed(2) : '', estado];
        if (extra.owner) {
          row.push(i.unitCost == null ? '' : Number(i.unitCost).toFixed(2),
                   i.unitCost == null || estado !== 'Válida' ? '' : round2(M.lineAmt(net, i.unitPrice) - (i.qty - (i.restocked || 0)) * i.unitCost).toFixed(2));
        }
        rows.push(row);
      });
    }
    sum.valid.forEach(function (s) { add(s, 'Válida'); });
    sum.voided.forEach(function (s) { add(s, 'Anulada'); });
    return rows;
  }

  /* Ganancias por producto (solo la dueña), para Excel: lo vendido, la cantidad, el precio de venta y la ganancia.
     Una fila por producto y precio. Abajo: total vendido, total de ganancia y la resta (lo que costó la mercancía). */
  function profitRows(sum, settings, label) {
    var groups = {}, order = [];
    sum.valid.forEach(function (s) {
      (s.items || []).forEach(function (i) {
        var net = i.qty - (i.returned || 0);
        if (net <= 0) return;
        var cost = i.unitCost == null ? null : Number(i.unitCost);
        var key = (i.productId || i.name + '|' + i.code) + '|' + i.unitPrice + '|' + cost;
        if (!groups[key]) { groups[key] = { name: i.name, code: i.code || '', price: i.unitPrice, cost: cost, qty: 0, costUnits: 0 }; order.push(key); }
        groups[key].qty += net;
        groups[key].costUnits += i.qty - (i.restocked || 0);   // lo devuelto sin volver al estante también se perdió
      });
    });
    var list = order.map(function (k) { return groups[k]; });
    list.sort(function (a, b) { return a.name.localeCompare(b.name); });
    function c(v, s) { return { v: v, s: s }; }
    var rows = [];
    rows.push([c(((settings && settings.name) || 'Mariposa') + ' · Ganancias del día', 'title')]);
    if (label) rows.push([label]);
    rows.push([]);
    rows.push([c('Producto', 'head'), c('Código', 'head'), c('Cantidad vendida', 'head'), c('Precio de venta', 'head'), c('Total venta', 'head'), c('Ganancia', 'head')]);
    var tQty = 0, tSale = 0, tProfit = 0, missing = 0;
    list.forEach(function (g) {
      var sale = round2(g.qty * g.price);
      tQty += g.qty; tSale += sale;
      var profit = null;
      if (g.cost == null) missing++;
      else { profit = round2(sale - g.costUnits * g.cost); tProfit += profit; }
      rows.push([g.name, g.code, c(g.qty, 'int'), c(g.price, 'money'), c(sale, 'money'), profit == null ? c('Falta el costo', 'note') : c(profit, 'money')]);
    });
    tSale = round2(tSale); tProfit = round2(tProfit);
    rows.push([c('TOTAL', 'bold'), '', c(tQty, 'boldint'), '', c(tSale, 'boldmoney'), c(tProfit, 'boldmoney')]);
    rows.push([]);
    rows.push([c('Total vendido', 'bold'), '', '', '', c(tSale, 'boldmoney')]);
    rows.push([c('Total de ganancia', 'bold'), '', '', '', c(tProfit, 'boldmoney')]);
    rows.push([c('Vendido − ganancia (lo que costó la mercancía)', 'bold'), '', '', '', c(round2(tSale - tProfit), 'boldmoney')]);
    if (missing) {
      rows.push([]);
      rows.push([c('Ojo: ' + missing + (missing === 1 ? ' producto no tenía' : ' productos no tenían') +
        ' el costo puesto cuando se vendió. Su venta está en el total vendido, pero su ganancia no se cuenta.', 'note')]);
    }
    return rows;
  }
  var PROFIT_WIDTHS = [46, 12, 11, 15, 15, 15];

  /* Dueños de la mercancía: a cada uno se le entrega lo que costó lo suyo; la ganancia es del dueño de la tienda. */
  var OWNERS = [['tienda', 'Tienda'], ['papa', 'Papá'], ['mama', 'Mamá'], ['mio', 'Mío']];
  function ownerName(id) {
    var k = OWNERS.filter(function (o) { return o[0] === id; })[0];
    return k ? k[1] : (id || 'Tienda');
  }
  function payLabel(s) {
    var p = s.payments || [];
    if (!p.length) return '';
    if (p.length === 1) return (M.payMethod(p[0].method) || {}).label || '';
    return p.map(function (x) { var m = M.payMethod(x.method); return (m ? m.label : x.method) + ' ' + x.amount; }).join(' + ');
  }

  /* Libro del día: pestaña Resumen (cuánto entregar a cada dueño y cuánto ganaste)
     y una pestaña por dueño con cada venta: producto, cantidad, precio de compra, precio de venta, total, pago y ganancia. */
  function profitBook(sum, settings, label) {
    function c(v, s) { return { v: v, s: s }; }
    var by = {}, extra = [];
    sum.valid.forEach(function (s) {
      var pay = payLabel(s), hora = '';
      try { hora = new Date(s.soldAt).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }); } catch (er) { hora = ''; }
      (s.items || []).forEach(function (i) {
        var net = i.qty - (i.returned || 0);
        if (net <= 0) return;
        var o = i.owner || 'tienda';
        if (!by[o]) { by[o] = []; if (!OWNERS.some(function (x) { return x[0] === o; })) extra.push(o); }
        var cost = i.unitCost == null ? null : Number(i.unitCost);
        var sale = M.lineAmt(net, i.unitPrice);
        var give = cost == null ? null : round2((i.qty - (i.restocked || 0)) * cost);
        by[o].push({ hora: hora, name: i.name, code: i.code || '', qty: net, cost: cost, price: i.unitPrice, sale: sale, pay: pay, give: give, profit: give == null ? null : round2(sale - give) });
      });
    });
    var order = ['tienda', 'papa', 'mama'].concat(by.mio ? ['mio'] : [], extra);
    var shop = (settings && settings.name) || 'Mariposa';
    var res = [], sheets = [], sold = [];
    var tot = { sale: 0, give: 0, profit: 0, missing: 0 };
    order.forEach(function (o) {
      var list = (by[o] || []).slice().sort(function (a, b) { return a.hora < b.hora ? -1 : a.hora > b.hora ? 1 : a.name.localeCompare(b.name); });
      var rows = [[c(shop + ' · Ventas de ' + ownerName(o), 'title')]];
      if (label) rows.push([label]);
      rows.push([]);
      rows.push([c('Hora', 'head'), c('Producto', 'head'), c('Código', 'head'), c('Cant.', 'head'), c('Precio de compra', 'head'), c('Precio de venta', 'head'),
                 c('Total venta', 'head'), c('Pago', 'head'), c(o === 'mio' ? 'Lo que te costó' : 'A entregar', 'head'), c('Ganancia', 'head')]);
      var t = { qty: 0, sale: 0, give: 0, profit: 0, missing: 0 };
      list.forEach(function (g) {
        t.qty += g.qty; t.sale += g.sale;
        if (g.give == null) t.missing++; else { t.give += g.give; t.profit += g.profit; }
        rows.push([g.hora, g.name, g.code, c(g.qty, 'int'), g.cost == null ? c('Falta el costo', 'note') : c(g.cost, 'money'), c(g.price, 'money'),
                   c(g.sale, 'money'), g.pay, g.give == null ? '' : c(g.give, 'money'), g.profit == null ? '' : c(g.profit, 'money')]);
      });
      if (!list.length) rows.push([c('Sin ventas este día.', 'note')]);
      t.sale = round2(t.sale); t.give = round2(t.give); t.profit = round2(t.profit);
      rows.push([c('TOTAL', 'bold'), '', '', c(t.qty, 'boldint'), '', '', c(t.sale, 'boldmoney'), '', c(t.give, 'boldmoney'), c(t.profit, 'boldmoney')]);
      rows.push([]);
      if (o === 'mio') rows.push([c('Todo es tuyo: recuperas lo que te costó (' + t.give + ') y ganas ' + t.profit + '.', 'bold')]);
      else rows.push([c('Entregar a ' + ownerName(o) + ':', 'bold'), '', '', '', '', '', '', '', c(t.give, 'boldmoney')]);
      if (t.missing) rows.push([c('Ojo: ' + t.missing + (t.missing === 1 ? ' venta no tenía' : ' ventas no tenían') + ' el precio de compra puesto. Su venta está en el total, pero no en lo de entregar ni en la ganancia.', 'note')]);
      sheets.push({ name: ownerName(o), rows: rows, widths: [8, 40, 10, 7, 14, 14, 14, 22, 14, 14] });
      var grp = [], gi = {};
      list.forEach(function (g) {
        var k = g.code + '|' + g.name;
        if (!(k in gi)) { gi[k] = grp.length; grp.push({ name: g.name, qty: 0, sale: 0, give: 0, profit: 0, missing: false }); }
        var x = grp[gi[k]];
        x.qty += g.qty; x.sale = round2(x.sale + g.sale);
        if (g.give == null) x.missing = true; else { x.give = round2(x.give + g.give); x.profit = round2(x.profit + g.profit); }
      });
      sold.push({ o: o, grp: grp, t: t });
      res.push([c(ownerName(o), 'bold'), c(t.sale, 'money'), o === 'mio' ? c('(tuyo) ' + t.give, '') : c(t.give, 'money'), c(t.profit, 'money'), t.missing ? c(t.missing + ' sin costo', 'note') : '']);
      tot.sale += t.sale; if (o !== 'mio') tot.give += t.give; tot.profit += t.profit; tot.missing += t.missing;
    });
    var pays = {};
    sum.valid.forEach(function (s) { (s.payments || []).forEach(function (p) { pays[p.method] = round2((pays[p.method] || 0) + p.amount); }); });
    var R = [[c(shop + ' · Resumen del día', 'title')]];
    if (label) R.push([label]);
    R.push([]);
    R.push([c('Dueño', 'head'), c('Vendido', 'head'), c('A entregar', 'head'), c('Ganancia (tuya)', 'head'), c('Nota', 'head')]);
    R = R.concat(res);
    R.push([c('TOTAL', 'bold'), c(round2(tot.sale), 'boldmoney'), c(round2(tot.give), 'boldmoney'), c(round2(tot.profit), 'boldmoney'), '']);
    R.push([]);
    R.push([c('Tu ganancia del día', 'bold'), c(round2(tot.profit), 'boldmoney')]);
    R.push([c('Total a entregar (Tienda, Papá, Mamá...)', 'bold'), c(round2(tot.give), 'boldmoney')]);
    R.push([]);
    R.push([c('Lo vendido de cada uno', 'title')]);
    sold.forEach(function (d) {
      R.push([]);
      R.push([c(ownerName(d.o), 'head'), c('Cant.', 'head'), c('Vendido', 'head'), c(d.o === 'mio' ? 'Lo que te costó' : 'A entregar', 'head'), c('Ganancia', 'head')]);
      if (!d.grp.length) R.push([c('Sin ventas este día.', 'note')]);
      d.grp.forEach(function (x) {
        R.push([x.name, c(x.qty, 'int'), c(x.sale, 'money'), x.missing ? c('Falta el costo', 'note') : c(x.give, 'money'), x.missing ? '' : c(x.profit, 'money')]);
      });
      if (d.grp.length) R.push([c('Total ' + ownerName(d.o), 'bold'), c(d.t.qty, 'boldint'), c(d.t.sale, 'boldmoney'), c(d.t.give, 'boldmoney'), c(d.t.profit, 'boldmoney')]);
    });
    R.push([]);
    R.push([c('Cobrado', 'head'), c('Monto', 'head')]);
    M.PAY_METHODS.forEach(function (m) { if (pays[m.id]) R.push([m.label, c(pays[m.id], 'money')]); });
    if (tot.missing) { R.push([]); R.push([c('Ojo: hay ventas sin precio de compra. Pon el costo en esos productos (Editar → Solo lo ves tú) para que cuenten.', 'note')]); }
    return [{ name: 'Resumen', rows: R, widths: [40, 16, 16, 16, 16] }].concat(sheets);
  }

  // Baja el Excel de ganancias de un día (Resumen + una pestaña por dueño). Devuelve false si no hubo ventas.
  function downloadProfit(sales, settings, label, fileDate) {
    var sum = summarize(sales);
    if (!sum.valid.length) return false;
    M.saveBlob('ventas-y-ganancias-' + (fileDate || 'dia') + '.xlsx', M.xlsxBook(profitBook(sum, settings, label)));
    return true;
  }

  /* ------------------------------ copiar ------------------------------ */
  function copyText(t) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = t; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      return ok;
    }
    if (global.navigator && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(t).then(function () { return true; }, function () { return fallback(); });
    }
    return Promise.resolve(fallback());
  }

  /* ------------------------------ pantalla ------------------------------ */
  function section(title) { return el('h3', 'cz-h', title); }
  function row(name, sub, amt, cls) {
    var r = el('div', 'cz-row' + (cls ? ' ' + cls : ''));
    var l = el('div', 'cz-l');
    l.appendChild(el('span', 'cz-name', name));
    if (sub) l.appendChild(el('span', 'cz-sub', sub));
    r.appendChild(l);
    if (amt != null) r.appendChild(el('span', 'cz-amt num', amt));
    return r;
  }

  function buildDoc(sum, settings, label, note, extra) {
    var doc = el('div', 'cz-doc');
    doc.appendChild(el('p', 'cz-store', (settings && settings.name) || 'Mariposa'));
    doc.appendChild(el('h2', 'cz-title', 'Cierre del día'));
    doc.appendChild(el('p', 'cz-date', label));
    doc.appendChild(el('p', 'cz-gen', 'Generado a las ' + M.fmtTime(new Date().toISOString())));
    if (note) doc.appendChild(el('p', 'cz-note', note));

    var big = el('div', 'cz-big');
    var t = el('div', 'cz-bigitem');
    t.appendChild(el('span', 'cz-biglabel', 'Total vendido'));
    t.appendChild(el('span', 'cz-bigval num', fmtMoney(sum.total, settings)));
    if (sum.returned > 0) t.appendChild(el('span', 'cz-bigsub', 'Vendido ' + fmtMoney(sum.gross, settings) + ' − devuelto ' + fmtMoney(sum.returned, settings)));
    big.appendChild(t);
    var c = el('div', 'cz-bigitem cz-small');
    c.appendChild(el('span', 'cz-biglabel', 'Ventas'));
    c.appendChild(el('span', 'cz-bigval num', String(sum.count)));
    big.appendChild(c);
    var u = el('div', 'cz-bigitem cz-small');
    u.appendChild(el('span', 'cz-biglabel', 'Unidades'));
    u.appendChild(el('span', 'cz-bigval num', String(sum.units)));
    big.appendChild(u);
    doc.appendChild(big);

    doc.appendChild(section(sum.returned > 0 ? 'Cobrado por forma de pago (menos lo devuelto)' : 'Cobrado por forma de pago'));
    var pt = el('div', 'cz-rows');
    M.PAY_METHODS.forEach(function (m) {
      var back = sum.refund[m.id].amt;
      pt.appendChild(row(m.label, plural(sum.pay[m.id].n, 'venta', 'ventas') + (back > 0 ? ' · devuelto ' + payAmt(back, m.cur) : ''), payAmt(sum.pay[m.id].amt, m.cur)));
    });
    doc.appendChild(pt);

    if (sum.returns.length) {
      doc.appendChild(section('Devoluciones y cambios'));
      var rs = el('div', 'cz-rows');
      sum.returns.forEach(function (x) {
        var d = retLine(x);
        var r = row(M.fmtTime(x.ret.at) + (x.ret.seller ? ' · ' + x.ret.seller : ''),
                    d.names + ' — ' + d.how + (x.ret.restock ? '' : ' (no vuelve a la tienda)') + (d.reason ? ' — ' + d.reason : ''),
                    '−' + fmtMoney(x.ret.total, settings), 'cz-ret');
        rs.appendChild(r);
      });
      doc.appendChild(rs);
    }

    doc.appendChild(section('Lo vendido'));
    if (!sum.items.length) {
      doc.appendChild(el('p', 'cz-empty', sum.count ? 'Todo lo vendido fue devuelto.' : 'No hubo ventas.'));
    } else {
      var it = el('div', 'cz-rows');
      sum.items.forEach(function (i) {
        it.appendChild(row(i.name, (i.code ? i.code + ' · ' : '') + i.qty + (i.qty === 1 ? ' unidad' : ' unidades'), fmtMoney(i.amount, settings)));
      });
      var tr = el('div', 'cz-row cz-total');
      tr.appendChild(el('span', 'cz-name', 'Total'));
      tr.appendChild(el('span', 'cz-amt num', fmtMoney(sum.total, settings)));
      it.appendChild(tr);
      doc.appendChild(it);
    }

    if (extra.owner && extra.profit) {
      var p = extra.profit;
      doc.appendChild(section('Ganancia (solo la ves tú)'));
      var gp = el('div', 'cz-rows');
      gp.appendChild(row('Costo de lo vendido', null, fmtMoney(p.cost, settings)));
      gp.appendChild(row('Ganancia', p.revenueKnown > 0 ? Math.round(100 * p.profit / p.revenueKnown) + '% de lo vendido con costo' : null, fmtMoney(p.profit, settings), 'cz-total'));
      doc.appendChild(gp);
      if (!p.complete) {
        doc.appendChild(el('p', 'cz-note', plural(p.unknownUnits, 'unidad vendida no tiene', 'unidades vendidas no tienen') + ' costo y no ' + (p.unknownUnits === 1 ? 'cuenta' : 'cuentan') +
          ' en la ganancia. Ponle el costo al producto en Editar y se verá en las ventas nuevas.'));
      }
    }

    if (sum.valid.length) {
      doc.appendChild(section('Ventas del día'));
      var ls = el('div', 'cz-rows');
      sum.valid.forEach(function (s) {
        var r = el('div', 'cz-row cz-sale');
        var l = el('div', 'cz-l');
        var head = el('span', 'cz-name');
        head.appendChild(document.createTextNode(M.fmtTime(s.soldAt) + (s.seller ? ' · ' + s.seller : '')));
        if (s.state === 'pending') head.appendChild(el('span', 'cz-tag', 'Pendiente de enviar'));
        if (s.hasShortage) head.appendChild(el('span', 'cz-tag cz-warn', 'Con faltante'));
        if ((s.returns || []).length) head.appendChild(el('span', 'cz-tag', 'Con devolución'));
        l.appendChild(head);
        l.appendChild(el('span', 'cz-sub', (s.items || []).map(function (i) { return i.qty + ' × ' + i.name; }).join(', ')));
        var pl = M.payLine(s);
        l.appendChild(el('span', 'cz-sub', pl || 'Sin forma de pago'));
        r.appendChild(l);
        r.appendChild(el('span', 'cz-amt num', fmtMoney(s.total, settings)));
        ls.appendChild(r);
      });
      doc.appendChild(ls);
    }

    if (sum.voided.length) {
      doc.appendChild(section('Ventas anuladas (no cuentan en el total)'));
      doc.appendChild(el('p', 'cz-voidnote', 'Esta mercancía tiene que estar ahí. Si no está, falta el dinero.'));
      var vs = el('div', 'cz-rows');
      sum.voided.forEach(function (s) {
        var r = el('div', 'cz-row cz-void');
        var l = el('div', 'cz-l');
        l.appendChild(el('span', 'cz-name', (s.number ? 'N.º ' + s.number + ' · ' : '') + (s.seller || '')));
        l.appendChild(el('span', 'cz-sub', 'Vendida ' + M.fmtTime(s.soldAt) + ' · anulada ' + (new Date(s.voidedAt).toDateString() === new Date(s.soldAt).toDateString() ? M.fmtTime(s.voidedAt) : M.fmtDateTime(s.voidedAt)) + (s.voidReason ? ' · ' + s.voidReason : '')));
        voidItems(s, extra.stockOf).forEach(function (t) { l.appendChild(el('span', 'cz-sub', t)); });
        r.appendChild(l);
        r.appendChild(el('span', 'cz-amt num', fmtMoney(s.total, settings)));
        vs.appendChild(r);
      });
      doc.appendChild(vs);
    }

    // Cuadre de caja guardado (lo que contó el trabajador contra lo que debía haber)
    var counts = extra.counts || [];
    if (counts.length) {
      doc.appendChild(section('Cuadre de caja'));
      counts.forEach(function (c) { doc.appendChild(countBox(c)); });
    } else if (extra.owner && extra.showNoCount) {
      doc.appendChild(section('Cuadre de caja'));
      doc.appendChild(el('p', 'cz-empty', 'El trabajador no hizo el cuadre de caja este día.'));
    }

    if (extra.owner && extra.restock && extra.restock.length) {
      doc.appendChild(section('Por reponer'));
      var rr = el('div', 'cz-rows');
      extra.restock.forEach(function (r) {
        rr.appendChild(row(r.name, (r.code ? r.code + ' · ' : '') + (r.total === 0 ? 'Agotado' : 'En tienda ' + r.store + ' · En almacén ' + r.warehouse), null));
      });
      doc.appendChild(rr);
    }
    return doc;
  }

  /* --------- Cuadre de caja (lo llena el trabajador al cerrar el día) --------- */
  // cu: { api, day, from, to, pending, seller }  ->  onSaved(count)
  function buildCuadre(cu, onSaved) {
    var box = el('section', 'cz-cuadre no-print');
    box.appendChild(el('h3', 'cz-h', 'Cuadre de caja'));
    var body = el('div');
    box.appendChild(body);

    function note(msg, cls) { return el('p', cls || 'cz-empty', msg); }

    if (cu.pending > 0) {
      body.appendChild(note('Hay ' + plural(cu.pending, 'venta sin enviar', 'ventas sin enviar') + '. Cuando vuelva el internet y se envíen, podrás cuadrar la caja.'));
      return box;
    }

    function load() {
      UI_clear(body);
      body.appendChild(note('Calculando lo que debe haber en la caja…'));
      cu.api.cashExpected({ from: cu.from, to: cu.to }).then(function (exp) { form(exp); }, function (e) {
        UI_clear(body);
        body.appendChild(note(M.errorText(M.toError(e)), 'err'));
        var b = el('button', 'btn btn-sm', 'Reintentar'); b.type = 'button'; b.addEventListener('click', load);
        body.appendChild(b);
      });
    }
    function UI_clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }

    function form(exp) {
      UI_clear(body);
      body.appendChild(el('p', 'cz-hint', 'Cuenta el dinero que hay y escríbelo. Si no usaste una forma de pago, déjala vacía. Esto no cambia ninguna venta: solo deja constancia.'));
      var inputs = {}, diffs = {};
      // Lo que se va escribiendo se guarda en el equipo: si se va la luz, al volver sigue ahí.
      var DKEY = 'mariposa.cuadre.' + cu.day;
      var draft = M.store.get(DKEY) || {};
      var cqId = typeof draft.id === 'string' && draft.id ? draft.id : M.uuid();
      function keep() {
        var v = { id: cqId, note: nt.value, counted: {} };
        M.PAY_METHODS.forEach(function (m) { v.counted[m.id] = inputs[m.id].value; });
        M.store.set(DKEY, v);
      }
      var rows = el('div', 'cz-cq-rows');
      M.PAY_METHODS.forEach(function (m) {
        var r = el('div', 'cz-cq');
        r.appendChild(el('span', 'cz-cq-name', m.label));
        r.appendChild(el('span', 'cz-cq-exp muted', 'Debe haber ' + payAmt(exp[m.id] || 0, m.cur)));
        var line = el('div', 'cz-cq-line');
        var inp = el('input'); inp.type = 'text'; inp.inputMode = 'decimal'; inp.autocomplete = 'off'; inp.maxLength = 14;
        inp.id = 'cq-' + m.id; inp.placeholder = 'Lo que hay'; inp.setAttribute('aria-label', 'Contado en ' + m.label);
        var unit = el('span', 'cz-cq-unit muted', m.cur);
        var df = el('span', 'cz-cq-diff'); df.setAttribute('aria-live', 'polite');
        inp.addEventListener('input', function () {
          keep();
          var v = parseDecimal(inp.value);
          if (inp.value.trim() === '') { df.textContent = ''; df.className = 'cz-cq-diff'; }
          else if (v === null) { df.textContent = 'Número no válido'; df.className = 'cz-cq-diff bad'; }
          else { df.textContent = diffText(v, exp[m.id] || 0, m.cur); df.className = 'cz-cq-diff ' + (round2(v - (exp[m.id] || 0)) === 0 ? 'ok' : 'warn'); }
        });
        line.appendChild(inp); line.appendChild(unit); r.appendChild(line); r.appendChild(df);
        inputs[m.id] = inp; diffs[m.id] = df;
        rows.appendChild(r);
      });
      body.appendChild(rows);
      var nt = el('input'); nt.type = 'text'; nt.maxLength = 200; nt.placeholder = 'Nota (opcional), por ejemplo: dejé 500 MN de fondo';
      nt.setAttribute('aria-label', 'Nota del cuadre');
      body.appendChild(nt);
      nt.addEventListener('input', keep);
      if (typeof draft.note === 'string') nt.value = draft.note.slice(0, 200);
      if (draft.counted) {
        M.PAY_METHODS.forEach(function (m) {
          var t = draft.counted[m.id];
          if (typeof t === 'string' && t) { inputs[m.id].value = t.slice(0, 14); inputs[m.id].dispatchEvent(new Event('input')); }
        });
      }
      var err = el('p', 'err'); err.hidden = true; err.setAttribute('role', 'alert'); body.appendChild(err);
      if (cu.locks) body.appendChild(el('p', 'cz-hint', 'Al guardar se cierra el día: ya no podrás anular ni devolver las ventas hechas hasta ahora.'));
      var go = el('button', 'btn btn-primary', cu.locks ? 'Guardar y cerrar el día' : 'Guardar cuadre'); go.type = 'button';
      go.addEventListener('click', function () {
        err.hidden = true;
        var counted = {}, any = false, bad = false;
        M.PAY_METHODS.forEach(function (m) {
          var t = inputs[m.id].value.trim();
          if (t === '') return;
          var v = parseDecimal(t);
          if (v === null) { bad = true; return; }
          counted[m.id] = v; any = true;
        });
        if (bad) { err.textContent = 'Revisa los montos: usa números, por ejemplo 4000 o 12.50.'; err.hidden = false; return; }
        if (!any) { err.textContent = 'Escribe al menos una cantidad.'; err.hidden = false; return; }
        go.disabled = true; go.textContent = 'Guardando…';
        cu.api.saveCashCount({ id: cqId, day: cu.day, from: cu.from, to: cu.to, counted: counted, note: nt.value.trim() }).then(function (res) {
          M.store.del(DKEY);
          var rec = { id: res.id, at: new Date().toISOString(), seller: cu.seller || '', day: cu.day, expected: res.expected, counted: res.counted, note: nt.value.trim() };
          saved(rec);
          if (onSaved) onSaved(rec);
          if (cu.api.pushSend) cu.api.pushSend('cierre').then(null, function () { /* el aviso no es imprescindible */ });
        }, function (e) {
          go.disabled = false; go.textContent = cu.locks ? 'Guardar y cerrar el día' : 'Guardar cuadre';
          err.textContent = M.errorText(M.toError(e)); err.hidden = false;
        });
      });
      body.appendChild(go);
    }

    function saved(rec) {
      UI_clear(body);
      var ok = el('div', 'cz-saved');
      ok.appendChild(el('p', 'cz-saved-title', 'Cuadre guardado'));
      M.PAY_METHODS.forEach(function (m) {
        if (rec.counted[m.id] == null) return;
        var exp = rec.expected[m.id] || 0, same = round2(rec.counted[m.id] - exp) === 0;
        var line = el('p', 'cz-saved-line ' + (same ? 'ok' : 'warn'), m.label + ': ' + diffText(rec.counted[m.id], exp, m.cur) + ' (debía haber ' + payAmt(exp, m.cur) + ')');
        ok.appendChild(line);
      });
      ok.appendChild(el('p', 'cz-hint', 'La dueña lo verá junto al cierre del día.'));
      body.appendChild(ok);
      var again = el('button', 'btn btn-sm btn-quiet', 'Contar otra vez'); again.type = 'button';
      again.addEventListener('click', load);
      body.appendChild(again);
    }

    load();
    return box;
  }

  // opts: { sales, settings, label, note, fileDate, owner, counts, restock, showNoCount, cuadre }
  function open(opts) {
    var settings = opts.settings || {};
    var sum = summarize(opts.sales);
    var label = opts.label || '';
    label = label.charAt(0).toUpperCase() + label.slice(1);
    var returnTo = document.activeElement;
    var extra = {
      owner: !!opts.owner,
      profit: opts.owner ? M.profitOf(sum.valid) : null,         // el costo solo existe para la dueña
      counts: (opts.counts || []).slice(),
      restock: opts.owner ? (opts.restock || []) : [],
      showNoCount: !!opts.showNoCount,
      stockOf: opts.owner ? opts.stockOf : null
    };

    var overlay = el('div', 'cz-overlay');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Cierre del día');
    var card = el('div', 'cz-card');

    var bar = el('div', 'cz-bar no-print');
    bar.appendChild(el('span', 'cz-bartitle', 'Cierre del día'));
    var x = el('button', 'icon-btn cz-x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Cerrar');
    bar.appendChild(x);
    card.appendChild(bar);

    var docHolder = el('div', 'cz-dochold');
    docHolder.appendChild(buildDoc(sum, settings, label, opts.note, extra));
    card.appendChild(docHolder);

    var report = text(sum, settings, label, extra);
    var wa = el('a', 'btn btn-primary', 'Enviar por WhatsApp');
    function setWa() { wa.href = 'https://wa.me/?text=' + encodeURIComponent(report); }
    setWa();
    function refreshDoc() {
      while (docHolder.firstChild) docHolder.removeChild(docHolder.firstChild);
      docHolder.appendChild(buildDoc(sum, settings, label, opts.note, extra));
      report = text(sum, settings, label, extra); setWa();
    }

    if (opts.cuadre) {
      card.appendChild(buildCuadre(opts.cuadre, function (rec) { extra.counts.unshift(rec); refreshDoc(); if (opts.cuadre.onSaved) opts.cuadre.onSaved(rec); }));
    }

    var acts = el('div', 'cz-actions no-print');
    wa.target = '_blank'; wa.rel = 'noopener noreferrer';
    var cp = el('button', 'btn', 'Copiar texto'); cp.type = 'button';
    cp.addEventListener('click', function () {
      copyText(report).then(function (ok) { toast(ok ? 'Resumen copiado.' : 'No se pudo copiar. Usa WhatsApp o imprimir.', ok ? 'ok' : 'bad'); });
    });
    var pr = el('button', 'btn', 'Imprimir o guardar PDF'); pr.type = 'button';
    pr.addEventListener('click', function () { if (global.print) global.print(); });
    var cs = el('button', 'btn', 'Descargar CSV'); cs.type = 'button';
    cs.addEventListener('click', function () {
      M.saveText('cierre-' + (opts.fileDate || 'dia') + '.csv', M.csv(csvRows(sum, extra)), 'text/csv;charset=utf-8');
    });
    acts.appendChild(wa); acts.appendChild(cp); acts.appendChild(pr); acts.appendChild(cs);
    if (extra.owner) {
      var gp = el('button', 'btn btn-primary', 'Descargar ganancias (Excel)'); gp.type = 'button';
      gp.title = 'Lo vendido por producto: cantidad, precio de venta y ganancia';
      gp.addEventListener('click', function () {
        if (!downloadProfit(opts.sales, settings, label, opts.fileDate)) toast('Ese día no hay ventas.', 'bad');
      });
      acts.insertBefore(gp, acts.firstChild);
    }
    card.appendChild(acts);

    overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.body.classList.add('cz-open');

    function close() {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      document.body.classList.remove('cz-open');
      if (returnTo && document.contains(returnTo) && returnTo.focus) returnTo.focus();
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);
    x.addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    x.focus();
    return { close: close };
  }

  global.Cierre = { summarize: summarize, text: text, csvRows: csvRows, profitRows: profitRows, profitBook: profitBook, downloadProfit: downloadProfit, OWNERS: OWNERS, ownerName: ownerName, open: open, copyText: copyText, countBox: countBox, countOff: countOff };
})(window);
