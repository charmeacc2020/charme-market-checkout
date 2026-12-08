/* 示範模式：紀錄表網址填 demo 時，用這個假的收件口，不連網路。
 * 行為跟 Apps Script 收件程式相同（同一份 MarketCore 計算），只是資料存在這支手機。 */
(function () {
  'use strict';
  var C = window.MarketCore;
  var KEY = 'mc.demo.server';
  var DEMO_PRODUCTS = [
    { c: '1001', sku: 'DEMO1001', name: '示範 T字形鑲鑽C圈 - 銀色', price: 450 },
    { c: '1002', sku: 'DEMO1002', name: '示範 雙排細鑲鑽耳圈 - 金色', price: 450 },
    { c: '1003', sku: 'DEMO1003', name: '示範 交叉線條C圈', price: 380 },
    { c: '1004', sku: 'DEMO1004', name: '示範 蝴蝶結緞帶珍珠', price: 390 },
    { c: '1005', sku: 'DEMO1005', name: '示範 藍色系水滴', price: 490 },
    { c: '1006', sku: 'DEMO1006', name: '示範 純銀細鍊項鍊', price: 1280 },
    { c: '1007', sku: 'DEMO1007', name: '示範 飾品盒', price: 290 },
    { c: '1008', sku: 'DEMO1008', name: '示範 莫桑單鑽 1 克拉', price: 1680 }
  ];
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || { records: [] }; } catch (e) { return { records: [] }; } }
  function save(s) { localStorage.setItem(KEY, JSON.stringify(s)); }
  function config() {
    return {
      giftEvery: 3, payments: ['現金', 'LINE Pay', 'TWQR', '其他'],
      sources: ['路過看到', 'IG／FB 等社群', '親友推薦', '看到廣告', '之前買過', '其他'],
      lossReasons: ['掉地上／壞掉', '找不到', '其他'], markets: ['有吉市', '測試'], maxItems: 30
    };
  }
  window.MarketMock = {
    products: function () { return Promise.resolve({ ok: true, products: DEMO_PRODUCTS, config: config(), members: { salt: 'demo', at: '示範', n: 3 } }); },
    members: function () { return Promise.resolve({ ok: true, members: { salt: 'demo', at: '示範', n: 3, v: '7f822554d1', s: 'db314bdfda', g: '541cc65817' } }); },
    post: function (body) {
      var s = load();
      var known = {}; DEMO_PRODUCTS.forEach(function (p) { known[p.sku] = 1; });
      var rejected = [], ok = [];
      body.records.forEach(function (r) { var why = C.validate(r, known, 30); if (why) rejected.push({ id: r.id, why: why }); else ok.push(r); });
      var m = C.mergeIncoming(s.records.map(function (r) { return r.id; }), ok);
      m.accepted.forEach(function (r) { r.uploaded_at = Date.now(); s.records.push(r); });
      save(s);
      return Promise.resolve({ ok: true, accepted: m.accepted.map(function (r) { return r.id; }), dup: m.dup, rejected: rejected });
    },
    status: function (market, day) {
      var s = load(), now = Date.now();
      var d = new Date(now + 8 * 3600000); d.setUTCHours(12 - 8 + 8, 0, 0, 0);
      var open = Date.parse(day + 'T12:00:00+08:00'), close = Date.parse(day + 'T20:00:00+08:00');
      var opening = {}, names = {};
      DEMO_PRODUCTS.forEach(function (p) { opening[p.sku] = 5; names[p.sku] = p.name; });
      opening['GIFT-銀'] = 15; opening['GIFT-金'] = 15;
      var recs = s.records.filter(function (r) { return r.market === market && r.day === day; });
      var st = C.boothStatus(opening, recs, { open: open, close: close }, now, names);
      var hoursLeft = Math.max(0, (close - now) / 3600000);
      var devices = {};
      recs.forEach(function (r) { devices[r.device] = Math.max(devices[r.device] || 0, r.uploaded_at || 0); });
      return Promise.resolve({
        ok: true, hoursLeft: hoursLeft,
        rows: Object.keys(st).map(function (k) { var x = st[k]; return { sku: x.sku, name: x.name, stock: x.stock, rate: Math.round(x.rate * 10) / 10, refill: C.needsRefillNow(x, hoursLeft), gift: k.indexOf('GIFT-') === 0 }; }),
        devices: Object.keys(devices).map(function (k) { return { device: k, last: devices[k] }; })
      });
    },
    reset: function () { localStorage.removeItem(KEY); }
  };
})();
