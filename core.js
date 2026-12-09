/* 聖誕市集結帳工具：共用計算（手機頁與 Apps Script 共用同一份）
 * 只放純計算，不碰畫面、不碰網路、不碰儲存。
 * 不得放入成本、官網庫存、金鑰。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MarketCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var GIFT_COLORS = ['銀', '金'];
  /** 官網會員折扣（12/5 Claire：市集照官網給，可跟買三送一同時給；市集消費不算進官網會員累計） */
  var MEMBER_RATE = { VIP: 0.88, SVIP: 0.85 };
  var MEMBER_ZH = { VIP: 'VIP 88 折', SVIP: 'SVIP 85 折', '一般': '官網會員' };
  /** 認得的等級：一般會員只記錄、不打折（12/8 Claire：每筆都問，算有多少是官網原本就認識我們的人；畫面不寫「沒有折扣」） */
  var LEVELS = ['VIP', 'SVIP', '一般'];
  var TYPES = ['sale', 'exchange', 'return', 'loss', 'restock', 'void'];

  function pad(n, w) { n = String(n); while (n.length < w) n = '0' + n; return n; }

  function marketShort(market) {
    if (market === '有吉市') return '有吉';
    if (market === '出外人') return '出外';
    return String(market || '測試').slice(0, 2);
  }

  /** 紀錄編號：場次-手機代號-流水號。兩支手機代號不同就不會撞號。 */
  function makeId(market, device, seq, tag) {
    return marketShort(market) + '-' + String(device).trim() + (tag ? '-' + tag : '') + '-' + pad(seq, 4);
  }
  /** 每支手機第一次設定時產生的隨機尾碼：手機資料被清掉重來、或兩人名字一樣，編號也不會撞 */
  function randomTag() { var s = 'abcdefghjkmnpqrstuvwxyz23456789', o = ''; for (var i = 0; i < 3; i++) o += s.charAt(Math.floor(Math.random() * s.length)); return o; }

  /** 台北日期 YYYY-MM-DD */
  function taipeiDay(ms) {
    var d = new Date(ms + 8 * 3600 * 1000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1, 2) + '-' + pad(d.getUTCDate(), 2);
  }

  function newRecord(type, market, device, seq, now, tag) {
    if (TYPES.indexOf(type) < 0) throw new Error('未知類型 ' + type);
    return {
      id: makeId(market, device, seq, tag), type: type, market: market, device: device,
      day: taipeiDay(now), t_first: null, t_done: null, secs: null,
      items: [], gifts: [], gifts_back: 0, total: 0,
      pay: '', paid: null, member: '沒問', level: '', level_via: '', mh: '', source: '沒問', reason: '', ref: '',
      status: 'open', extra: {}
    };
  }

  /** 購物車裡算「正品件數」：只算這筆實際帶走的（qty>0），贈品不在 items 裡 */
  function genuineCount(rec) {
    var n = 0;
    for (var i = 0; i < rec.items.length; i++) if (rec.items[i].qty > 0) n += rec.items[i].qty;
    return n;
  }

  /** 買 N 送一：每 N 件正品送 1 對 */
  function giftsDue(rec, every) {
    if (rec.type !== 'sale') return 0;
    every = every || 3;
    return Math.floor(genuineCount(rec) / every);
  }

  /** 讓贈品數跟件數一致。多了補空位（要選色），少了從最後一對拿掉。回傳變化量 */
  function syncGifts(rec, every) {
    var due = giftsDue(rec, every), before = rec.gifts.length;
    while (rec.gifts.length < due) rec.gifts.push({ color: null });
    while (rec.gifts.length > due) rec.gifts.pop();
    return rec.gifts.length - before;
  }

  /** 原價合計（還沒打會員折扣） */
  function subtotal(rec) {
    var t = 0;
    for (var i = 0; i < rec.items.length; i++) t += rec.items[i].price * rec.items[i].qty;
    return t;
  }
  /** 應收：有官網會員等級就整筆打折、四捨五入到元。結帳、換貨補差額、退貨退款都照同一個折數 */
  function total(rec) {
    var t = subtotal(rec), r = MEMBER_RATE[rec.level];
    if (r && (rec.type === 'sale' || rec.type === 'exchange' || rec.type === 'return')) t = Math.round(t * r);
    return t === 0 ? 0 : t;
  }
  /** 設定會員等級（''＝清除）。via：電話／出示畫面；mh：電話打亂後的碼（市集後在辦公室對回官網帳號用） */
  function setLevel(rec, level, via, mh) {
    rec.level = LEVELS.indexOf(level) >= 0 ? level : '';
    rec.level_via = rec.level ? (via || '') : '';
    rec.mh = rec.level && mh ? String(mh) : '';
    rec.member = rec.level ? '是' : '沒問';
    rec.total = total(rec);
    return rec;
  }

  /** 加一件。sign=+1 帶走／放進攤位；sign=-1 顧客拿回來（換貨、退貨） */
  function addItem(rec, product, via, sign, now, every) {
    sign = sign === -1 ? -1 : 1;
    if (rec.type === 'return' || rec.type === 'loss' || rec.type === 'restock') {
      sign = rec.type === 'return' ? -1 : 1;
    }
    if (rec.t_first == null) rec.t_first = now;
    rec.items.push({ c: product.c, sku: product.sku, name: product.name, price: product.price, qty: sign, via: via || 'scan', t: now });
    rec.total = total(rec);
    return syncGifts(rec, every);
  }

  function removeItem(rec, index, every) {
    rec.items.splice(index, 1);
    rec.total = total(rec);
    return syncGifts(rec, every);
  }

  /** 結帳前檢查。回傳問題清單，空的才能完成 */
  function checkReady(rec) {
    var p = [];
    if (rec.items.length === 0) p.push('還沒有任何商品');
    if (rec.type === 'sale') {
      for (var i = 0; i < rec.gifts.length; i++) if (!rec.gifts[i].color) { p.push('第 ' + (i + 1) + ' 對贈品還沒選顏色'); break; }
      if (!rec.pay) p.push('還沒選付款方式');
    }
    if (rec.type === 'exchange') {
      var back = 0, out = 0;
      rec.items.forEach(function (it) { if (it.qty < 0) back++; else out++; });
      if (back === 0) p.push('先掃顧客拿回來的那對');
      if (out === 0) p.push('再掃顧客要換的那對');
      if (rec.total > 0 && !rec.pay) p.push('顧客要補錢，請選付款方式');
    }
    if (rec.type === 'loss' && !rec.reason) p.push('請選報損原因');
    return p;
  }

  function finish(rec, now) {
    rec.t_done = now;
    rec.secs = rec.t_first != null ? Math.round((now - rec.t_first) / 1000) : 0;
    rec.status = 'done';
    rec.total = total(rec);
    return rec;
  }

  function voidOpen(rec, now) {
    rec.t_done = now;
    rec.status = 'void';
    return rec;
  }

  /** 找零：顧客給 paid，應收 due */
  function change(due, paid) { return paid == null ? null : paid - due; }

  /** 收款建議面額，最多 3 個：剛好、湊到下一個百元、湊到下一個五百或千元（依新台幣鈔票：100、500、1000）。
   * 例：2570 → 剛好、2600、3000；2420 → 剛好、2500、3000；450 → 剛好、500、1000；2500 → 剛好、3000 */
  function cashOptions(due) {
    var o = [due];
    [100, 500, 1000].forEach(function (u) { var v = Math.ceil(due / u) * u; if (v > due && o.indexOf(v) < 0) o.push(v); });
    o.sort(function (a, b) { return a - b; });
    return o.slice(0, 3);
  }

  /* ================= 攤位庫存與補貨 ================= */

  function giftSku(color) { return 'GIFT-' + color; }

  /** 有效紀錄：完成的，扣掉被「作廢已結帳」指到的 */
  function effective(records) {
    var voided = {};
    records.forEach(function (r) { if (r.type === 'void' && r.status === 'done' && r.ref) voided[r.ref] = true; });
    return records.filter(function (r) { return r.status === 'done' && r.type !== 'void' && !voided[r.id]; });
  }

  /** 一筆紀錄對每個貨號的影響：stock 攤位庫存變化、sold 賣出、loss 報損、restock 補進、gift 送出 */
  function deltas(r) {
    var out = [];
    r.items.forEach(function (it) {
      var d = { sku: it.sku, name: it.name, stock: 0, sold: 0, loss: 0, restock: 0, back: 0 };
      if (r.type === 'sale' || r.type === 'exchange' || r.type === 'return') {
        d.stock = -it.qty; d.sold = it.qty; if (it.qty < 0) d.back = -it.qty;
      } else if (r.type === 'loss') { d.stock = -Math.abs(it.qty); d.loss = Math.abs(it.qty); }
      else if (r.type === 'restock') { d.stock = Math.abs(it.qty); d.restock = Math.abs(it.qty); }
      out.push(d);
    });
    (r.gifts || []).forEach(function (g) {
      if (!g.color) return;
      out.push({ sku: giftSku(g.color), name: '贈品 ' + g.color + '色', stock: -1, sold: 0, loss: 0, restock: 0, back: 0, gift: 1 });
    });
    if (r.type === 'return' && r.gifts_back > 0) {
      // 顧客把贈品一起還回來：顏色記在 extra.gifts_back_colors，沒記就不加回（寧可少算，不多算）
      (r.extra && r.extra.gifts_back_colors || []).forEach(function (c) {
        out.push({ sku: giftSku(c), name: '贈品 ' + c + '色', stock: 1, sold: 0, loss: 0, restock: 0, back: 1, gift: -1 });
      });
    }
    return out;
  }

  /**
   * 算一場一天的攤位庫存與賣速。
   * opening：{sku: 開攤時攤位庫存}；records：那場那天所有紀錄；
   * hours：{open: ms, close: ms}；now：現在 ms（超過收攤就用收攤時間）
   * 回傳 {sku: {sku,name,opening,sold,loss,restock,back,stock,hoursWithStock,rate,giftOut}}
   */
  function boothStatus(opening, records, hours, now, names) {
    var rows = {};
    function row(sku, name) {
      if (!rows[sku]) rows[sku] = { sku: sku, name: name || (names && names[sku]) || (sku.indexOf('GIFT-') === 0 ? '贈品 ' + sku.slice(5) + '色' : sku), opening: 0, sold: 0, loss: 0, restock: 0, back: 0, giftOut: 0, stock: 0, emptySince: null, emptyMs: 0, rate: 0, hoursWithStock: 0 };
      if (name && rows[sku].name === sku) rows[sku].name = name;
      return rows[sku];
    }
    function fresh(sku, name) {
      var isNew = !rows[sku], x = row(sku, name);
      if (isNew) x.emptySince = hours.open; // 開攤時沒帶這款：補進來之前都算沒貨
      return x;
    }
    Object.keys(opening || {}).forEach(function (sku) {
      var x = row(sku); x.opening = Number(opening[sku]) || 0; x.stock = x.opening;
      if (x.stock <= 0) x.emptySince = hours.open;
    });
    var end = Math.min(now, hours.close);
    var evs = effective(records).slice().sort(function (a, b) { return (a.t_done || 0) - (b.t_done || 0); });
    evs.forEach(function (r) {
      var t = Math.max(Math.min(r.t_done || hours.open, end), hours.open);
      deltas(r).forEach(function (d) {
        var x = fresh(d.sku, d.name);
        var before = x.stock;
        x.stock += d.stock; x.sold += d.sold; x.loss += d.loss; x.restock += d.restock; x.back += d.back;
        if (d.gift) x.giftOut += d.gift;
        if (before > 0 && x.stock <= 0) x.emptySince = t;
        else if (before <= 0 && x.stock > 0 && x.emptySince != null) { x.emptyMs += t - x.emptySince; x.emptySince = null; }
      });
    });
    Object.keys(rows).forEach(function (sku) {
      var x = rows[sku];
      var empty = x.emptyMs + (x.emptySince != null ? Math.max(0, end - x.emptySince) : 0);
      var ms = Math.max(0, end - hours.open - empty);
      x.hoursWithStock = ms / 3600000;
      var out = x.giftOut > 0 ? x.giftOut : x.sold;
      // 有貨時間太短（不到半小時）時用半小時算，避免剛開攤賣一對就推成很高的賣速
      x.rate = out > 0 ? out / Math.max(0.5, x.hoursWithStock) : 0;
      delete x.emptySince; delete x.emptyMs;
    });
    return rows;
  }

  /**
   * 明天要補幾對。
   * plan：第四版預估每天賣幾對（沒有就只看實際）；tomorrowHours：明天營業幾小時；
   * office：辦公室還有幾對（沒有就不設上限）；safety：安全量，預設 1
   */
  function restockSuggestion(x, plan, tomorrowHours, office, safety) {
    safety = safety == null ? 1 : safety;
    var byRate = x.rate * tomorrowHours;
    var forecast = (plan == null || isNaN(plan)) ? byRate : (byRate + Number(plan)) / 2;
    var need = Math.ceil(forecast + safety - x.stock - 1e-9);
    if (need < 0) need = 0;
    var capped = false;
    if (office != null && !isNaN(office) && need > office) { need = Math.max(0, Number(office)); capped = true; }
    return { forecast: Math.round(forecast * 10) / 10, need: need, capped: capped };
  }

  /** 白天「該補了」：剩 1 對以下，或照現在的賣速收攤前會賣完 */
  function needsRefillNow(x, hoursLeft) {
    if (x.stock <= 1) return true;
    return x.rate * hoursLeft > x.stock;
  }

  /** 今日小結：一支手機（或全部）自己的紀錄 */
  function daySummary(records) {
    var s = { revenue: 0, sales: 0, items: 0, voids: 0, gifts: { '銀': 0, '金': 0 }, loss: 0, pay: {}, secs: [], member: {}, source: {}, refunds: 0, levels: {}, memberOff: 0 };
    var eff = effective(records);
    records.forEach(function (r) { if (r.status === 'void' || r.type === 'void') s.voids++; });
    eff.forEach(function (r) {
      if (r.type === 'sale' || r.type === 'exchange' || r.type === 'return') {
        s.revenue += r.total;
        if (r.total < 0) s.refunds += -r.total;
        if (r.pay) s.pay[r.pay] = (s.pay[r.pay] || 0) + r.total;
        r.items.forEach(function (it) { s.items += it.qty; });
      }
      if (r.type === 'sale') {
        s.sales++;
        if (r.secs != null) s.secs.push(r.secs);
        s.member[r.member] = (s.member[r.member] || 0) + 1;
        s.source[r.source] = (s.source[r.source] || 0) + 1;
        if (r.level) s.levels[r.level] = (s.levels[r.level] || 0) + 1;
        if (MEMBER_RATE[r.level]) s.memberOff += subtotal(r) - r.total;
        r.gifts.forEach(function (g) { if (g.color) s.gifts[g.color] = (s.gifts[g.color] || 0) + 1; });
      }
      if (r.type === 'loss') r.items.forEach(function (it) { s.loss += Math.abs(it.qty); });
    });
    s.secs.sort(function (a, b) { return a - b; });
    s.medianSecs = s.secs.length ? s.secs[Math.floor((s.secs.length - 1) / 2)] : null;
    return s;
  }

  /** 清掉測試紀錄（0.2.1，Claire 12/9）：只清這支手機上場次為「測試」的紀錄，
   * 以及它們在未上傳佇列、被退回清單裡的編號。紀錄內容已不在手機上、但編號開頭是「測試-」的，也一併從兩張清單拿掉。
   * 其他場次、設定、流水號都不動（流水號不倒回，之後的編號才不會跟紀錄表上已有的撞）。
   * st：{records, order, queue, rejected, openId}；回傳 {records, order, queue, rejected, openId, n}，不改原本的物件 */
  function clearTestRecords(st) {
    var testPrefix = marketShort('測試') + '-', gone = {}, records = {}, n = 0;
    Object.keys(st.records || {}).forEach(function (id) {
      var r = st.records[id];
      if (r && r.market === '測試') { gone[id] = 1; n++; } else records[id] = r;
    });
    function keep(id) { return !gone[id] && !(!records[id] && String(id).indexOf(testPrefix) === 0); }
    var rejected = (st.rejected || []).filter(keep);
    var queue = (st.queue || []).filter(keep);
    return {
      records: records, order: (st.order || []).filter(function (id) { return !gone[id]; }),
      queue: queue, rejected: rejected,
      openId: st.openId && gone[st.openId] ? null : (st.openId || null), n: n,
      listed: (st.rejected || []).length - rejected.length + (st.queue || []).length - queue.length
    };
  }

  /** 匯出用：一件一列 */
  var CSV_HEAD = ['紀錄編號', '類型', '狀態', '場次', '手機', '日期', '第一件時間', '完成時間', '秒數', '短碼', '貨號', '品名', '售價', '數量', '加入方式', '贈品', '總額', '付款', '收款', '會員', '來源', '報損原因', '作廢對象', '會員等級', '等級怎麼確認', '原價合計', '會員碼'];
  var TYPE_ZH = { sale: '結帳', exchange: '換貨', 'return': '退貨', loss: '報損', restock: '補貨到攤位', 'void': '作廢已結帳' };
  function fmtTime(ms) {
    if (ms == null) return '';
    var d = new Date(ms + 8 * 3600 * 1000);
    return pad(d.getUTCHours(), 2) + ':' + pad(d.getUTCMinutes(), 2) + ':' + pad(d.getUTCSeconds(), 2);
  }
  function csvCell(v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function toCsv(records) {
    var lines = [CSV_HEAD.join(',')];
    records.forEach(function (r) {
      var gifts = (r.gifts || []).map(function (g) { return g.color || '未選'; }).join('/');
      var base = function (it) {
        return [r.id, TYPE_ZH[r.type] || r.type, r.status === 'done' ? '完成' : (r.status === 'void' ? '作廢' : '進行中'), r.market, r.device, r.day,
          fmtTime(r.t_first), fmtTime(r.t_done), r.secs,
          it ? it.c : '', it ? it.sku : '', it ? it.name : '', it ? it.price : '', it ? it.qty : '', it ? it.via : '',
          gifts, r.total, r.pay, r.paid, r.member, r.source, r.reason, r.ref, r.level || '', r.level_via || '', subtotal(r), r.mh || ''];
      };
      if (!r.items.length) lines.push(base(null).map(csvCell).join(','));
      r.items.forEach(function (it) { lines.push(base(it).map(csvCell).join(',')); });
    });
    return '﻿' + lines.join('\r\n');
  }

  /** 收件端：把新紀錄併進已收到的編號，重複的略過。回傳 {accepted, dup} */
  function fingerprint(r) { return String(r.t_done || '') + '|' + String(r.total) + '|' + String(r.status); }
  /** existing：{編號: 指紋}（或編號陣列）。同編號同指紋＝重送，略過；同編號不同內容＝編號衝突，退回 */
  function mergeIncoming(existing, incoming) {
    var seen = {}, acc = [], dup = [], conflict = [];
    if (Array.isArray(existing)) existing.forEach(function (id) { seen[id] = true; });
    else Object.keys(existing || {}).forEach(function (id) { seen[id] = existing[id]; });
    incoming.forEach(function (r) {
      if (!r || !r.id) return;
      if (seen[r.id]) {
        if (seen[r.id] === true || seen[r.id] === fingerprint(r)) dup.push(r.id);
        else conflict.push({ id: r.id, why: '編號衝突：紀錄表已有同編號但內容不同' });
        return;
      }
      seen[r.id] = fingerprint(r); acc.push(r);
    });
    return { accepted: acc, dup: dup, conflict: conflict };
  }

  /** 收件端的安全檢查：只收清單內的短碼、已知類型、一次件數不超過上限 */
  function validate(r, knownSkus, maxItems) {
    maxItems = maxItems || 30;
    if (!r || typeof r !== 'object') return '資料損毀';
    if (!Array.isArray(r.items) || !Array.isArray(r.gifts || [])) return '資料損毀';
    if (r.status !== 'done' && r.status !== 'void') return '還沒完成的紀錄';
    if (TYPES.indexOf(r.type) < 0) return '類型不明';
    if (!r.id || !r.device || !r.market) return '缺編號、手機或場次';
    if (r.items.length > maxItems) return '一筆超過 ' + maxItems + ' 件';
    if (r.level && LEVELS.indexOf(r.level) < 0) return '會員等級不明';
    for (var i = 0; i < r.items.length; i++) {
      if (!r.items[i] || !knownSkus[r.items[i].sku]) return '貨號不在清單：' + (r.items[i] && r.items[i].sku);
      if (Math.abs(Number(r.items[i].qty)) !== 1) return '數量不對';
    }
    return '';
  }

  return {
    GIFT_COLORS: GIFT_COLORS, TYPES: TYPES, TYPE_ZH: TYPE_ZH, MEMBER_RATE: MEMBER_RATE, MEMBER_ZH: MEMBER_ZH, LEVELS: LEVELS,
    subtotal: subtotal, setLevel: setLevel,
    makeId: makeId, randomTag: randomTag, fingerprint: fingerprint, marketShort: marketShort, taipeiDay: taipeiDay, newRecord: newRecord,
    genuineCount: genuineCount, giftsDue: giftsDue, syncGifts: syncGifts, total: total,
    addItem: addItem, removeItem: removeItem, checkReady: checkReady, finish: finish, voidOpen: voidOpen,
    change: change, cashOptions: cashOptions,
    giftSku: giftSku, effective: effective, deltas: deltas, boothStatus: boothStatus,
    restockSuggestion: restockSuggestion, needsRefillNow: needsRefillNow, daySummary: daySummary,
    toCsv: toCsv, fmtTime: fmtTime, mergeIncoming: mergeIncoming, validate: validate, clearTestRecords: clearTestRecords
  };
});
