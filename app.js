/* 聖誕市集結帳工具：手機頁主程式
 * 每掃一件就存進手機；完成的紀錄排進上傳佇列，有網路就送，重送不會重複（收件端看編號）。
 * 這支程式裡沒有金鑰、成本、官網庫存。 */
(function () {
  'use strict';
  var VERSION = '0.2.1（2026-12-09）';
  var C = window.MarketCore;
  var $ = function (id) { return document.getElementById(id); };
  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { flash('手機空間不足，存不進去！請馬上匯出檔案', true); return false; } }
  };

  var S = {
    settings: LS.get('mc.settings', { market: '', device: '', endpoint: '', key: '', seq: 0, tag: '' }),
    rejected: LS.get('mc.rejected', []),           // 紀錄表退回、要人處理的編號
    catalog: LS.get('mc.catalog', null),          // {products, config, at}
    members: LS.get('mc.members', null),          // {salt, at, n, map:{打亂後號碼: 等級}}：只有 VIP／SVIP，沒有真的電話
    records: LS.get('mc.records', {}),             // id -> 紀錄（這支手機的）
    order: LS.get('mc.order', []),                 // 紀錄先後
    queue: LS.get('mc.queue', []),                 // 還沒上傳的編號
    openId: LS.get('mc.open', null),
    mode: 'sale', exSide: -1, view: 'v-scan', payFor: null
  };
  function saveAll() {
    LS.set('mc.records', S.records); LS.set('mc.order', S.order); LS.set('mc.queue', S.queue);
    LS.set('mc.open', S.openId); LS.set('mc.settings', S.settings); LS.set('mc.rejected', S.rejected);
  }
  function cfg() {
    return (S.catalog && S.catalog.config) || { giftEvery: 3, payments: ['現金', 'LINE Pay', 'TWQR', '其他'], sources: ['路過看到', 'IG／FB 等社群', '親友推薦', '看到廣告', '之前買過', '其他'], lossReasons: ['掉地上／壞掉', '找不到', '其他'], markets: ['有吉市', '測試'], maxItems: 30 };
  }
  var byCode = {}, bySku = {};
  function indexCatalog() {
    byCode = {}; bySku = {};
    ((S.catalog && S.catalog.products) || []).forEach(function (p) { byCode[String(p.c)] = p; bySku[p.sku] = p; });
  }
  function ready() { return S.settings.market && S.settings.device && S.settings.endpoint && S.catalog && S.catalog.products && S.catalog.products.length; }
  function today() { return C.taipeiDay(Date.now()); }
  function money(n) { return (n < 0 ? '−' : '') + 'NT$ ' + Math.abs(n).toLocaleString('en-US'); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  /* ---------- 回饋 ---------- */
  var flashTimer, audioCtx;
  function flash(msg, bad) {
    var f = $('flash'); f.textContent = msg; f.className = bad ? 'bad' : 'ok';
    clearTimeout(flashTimer); flashTimer = setTimeout(function () { f.textContent = ''; }, bad ? 5000 : 2500);
  }
  function beep(ok) {
    try { if (navigator.vibrate) navigator.vibrate(ok ? 40 : [80, 60, 80]); } catch (e) {}
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      var o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = ok ? 1500 : 300; g.gain.value = 0.08;
      o.connect(g); g.connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + (ok ? 0.08 : 0.25));
    } catch (e) {}
  }

  /* ---------- 目前這一筆 ---------- */
  function openRec() {
    var r = S.openId && S.records[S.openId];
    if (r && r.status === 'open' && r.day === today()) return r;
    if (r && r.status === 'open' && r.day !== today()) {
      if (r.items.length === 0) { delete S.records[r.id]; S.order = S.order.filter(function (x) { return x !== r.id; }); }
      else { C.voidOpen(r, Date.now()); r.extra = r.extra || {}; r.extra.auto = '跨日未完成，自動作廢'; S.queue.push(r.id); }
      S.openId = null; saveAll();
    }
    return null;
  }
  function startNew(mode) {
    S.settings.seq = (S.settings.seq || 0) + 1;
    if (!S.settings.tag) S.settings.tag = C.randomTag();
    var r = C.newRecord(mode, S.settings.market, S.settings.device, S.settings.seq, Date.now(), S.settings.tag);
    S.records[r.id] = r; S.order.push(r.id); S.openId = r.id; S.mode = mode; S.exSide = -1;
    if (typeof resetMemberUi === 'function' && mode !== 'void') resetMemberUi();
    saveAll(); return r;
  }
  function cur() { return openRec() || startNew(S.mode); }

  function setMode(mode) {
    var r = openRec();
    if (r && r.items.length && r.type !== mode) { flash('這筆還有商品，先完成或作廢再切換', true); beep(false); return; }
    if (r && r.type !== mode) { delete S.records[r.id]; S.order = S.order.filter(function (x) { return x !== r.id; }); S.openId = null; } // 編號只增不減，跳號沒關係
    S.mode = mode; S.exSide = -1; cur(); render();
  }

  function addProduct(p, via) {
    if (!ready()) { flash('請先到「設定」完成設定', true); return; }
    var r = cur();
    if (r.items.length >= (cfg().maxItems || 30)) { flash('一筆最多 ' + (cfg().maxItems || 30) + ' 件，請分兩筆結', true); beep(false); return; }
    var sign = r.type === 'exchange' ? S.exSide : 1;
    var giftChange = C.addItem(r, p, via, sign, Date.now(), cfg().giftEvery);
    if (r.type === 'exchange' && S.exSide === -1) S.exSide = 1; // 掃完拿回來的，下一件預設是要換的
    saveAll(); beep(true);
    var label = r.type === 'exchange' ? (sign < 0 ? '拿回：' : '換走：') : (r.type === 'return' ? '退回：' : '');
    flash(label + p.name + (giftChange > 0 ? '　→ 送贈品 1 對，請問顧客要銀色還是金色' : ''));
    render();
  }

  var lastScan = { code: '', seen: 0 };
  function onCode(raw) {
    var code = String(raw || '').trim();
    var now = Date.now();
    if ($('dlgDone').open) return; // 完成畫面還開著時不收新掃碼，避免加到下一位
    // 同一張標籤停在鏡頭前不重複加：要離開鏡頭 1 秒以上，再掃同一碼才算第二件
    if (code === lastScan.code && now - lastScan.seen < 1000) { lastScan.seen = now; return; }
    lastScan = { code: code, seen: now };
    var p = byCode[code] || bySku[code];
    if (!p) { flash('查無這個碼：' + code + '，請改用「手動加」', true); beep(false); return; }
    addProduct(p, 'scan');
  }

  /* ---------- 畫面 ---------- */
  var MODE_HINT = {
    sale: '掃紙卡背面的標籤，每 3 件送 1 對贈品。',
    exchange: '',
    'return': '顧客走了又回來退貨：掃拿回來的那對，不用找原本那筆。',
    loss: '掉地上、壞掉、找不到：掃那一對，選原因。會扣庫存，不算營業額。',
    restock: '從辦公室拿貨來：掃拿來的每一對，加進攤位庫存。'
  };
  function render() {
    var st = S.settings;
    $('who').textContent = ready() ? (st.market + '．' + st.device + (st.endpoint === 'demo' ? '．示範模式' : '')) : '尚未設定，請先到「設定」';
    var q = S.queue.length, rj = S.rejected.length; var b = $('syncBadge');
    b.textContent = '未上傳 ' + q + (rj ? '．被退回 ' + rj : ''); b.className = 'badge' + (q || rj ? ' pending' : '');
    document.querySelectorAll('#tabs button').forEach(function (x) { x.classList.toggle('on', x.dataset.view === S.view || (S.view === 'v-pay' && x.dataset.view === 'v-scan')); });
    document.querySelectorAll('.view').forEach(function (v) { v.hidden = v.id !== S.view; });
    if (S.view === 'v-scan') { renderScan(); if (stream) { var vv = $('video'); if (vv.paused) vv.play().catch(function () {}); fitSoon(); } }
    if (S.view === 'v-pay') renderPay();
  }

  function renderScan() {
    var r = openRec() || { type: S.mode, items: [], gifts: [], total: 0 };
    document.querySelectorAll('#modes button').forEach(function (x) { x.classList.toggle('on', x.dataset.mode === S.mode); });
    var hint = $('modeHint');
    if (S.mode === 'exchange') {
      hint.innerHTML = '現在掃的是：<span class="seg" style="display:inline-flex;vertical-align:middle">' +
        '<button type="button" data-side="-1" class="' + (S.exSide < 0 ? 'on' : '') + '">顧客拿回來的</button>' +
        '<button type="button" data-side="1" class="' + (S.exSide > 0 ? 'on' : '') + '">顧客要換的</button></span>';
      hint.querySelectorAll('button').forEach(function (bt) { bt.onclick = function () { S.exSide = Number(bt.dataset.side); renderScan(); }; });
    } else hint.textContent = MODE_HINT[S.mode];

    var ol = $('lines'); ol.innerHTML = '';
    r.items.forEach(function (it, i) {
      var li = document.createElement('li'); if (it.qty < 0) li.className = 'back';
      li.innerHTML = '<span class="n">' + (it.qty < 0 ? '拿回　' : '') + esc(it.name) + '</span><span class="p">' + (r.type === 'loss' || r.type === 'restock' ? '1 對' : money(it.price * it.qty)) + '</span>';
      var del = document.createElement('button'); del.type = 'button'; del.textContent = '刪除';
      del.onclick = function () {
        var gc = C.removeItem(r, i, cfg().giftEvery); saveAll();
        flash(gc < 0 ? '已刪除。贈品少 1 對，請收回' : '已刪除', gc < 0); render();
      };
      li.appendChild(del); ol.appendChild(li);
    });

    var gb = $('gifts'); gb.innerHTML = '';
    (r.gifts || []).forEach(function (g, i) {
      var d = document.createElement('div'); d.className = 'g';
      d.innerHTML = '<div class="' + (g.color ? '' : 'need') + '">贈品第 ' + (i + 1) + ' 對（麋鹿），顧客要：' + (g.color ? g.color + '色' : '請選') + '</div>';
      var grid = document.createElement('div'); grid.className = 'grid2';
      C.GIFT_COLORS.forEach(function (c) {
        var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = c + '色'; if (g.color === c) bt.className = 'on';
        bt.onclick = function () { g.color = c; saveAll(); renderScan(); };
        grid.appendChild(bt);
      });
      d.appendChild(grid); gb.appendChild(d);
    });
    if (r.type === 'return' && r.items) {
      var back = (r.extra && r.extra.gifts_back_colors) || [];
      var d2 = document.createElement('div'); d2.className = 'g';
      d2.innerHTML = '<div>顧客有把贈品一起還回來嗎？（沒有就不用按）' + (back.length ? '：已收回 ' + back.join('、') : '') + '</div>';
      var g2 = document.createElement('div'); g2.className = 'grid3';
      ['銀', '金', '清除'].forEach(function (c) {
        var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = c === '清除' ? '清除' : '收回' + c + '色';
        bt.onclick = function () {
          var rr = cur(); rr.extra = rr.extra || {}; rr.extra.gifts_back_colors = c === '清除' ? [] : (rr.extra.gifts_back_colors || []).concat([c]);
          rr.gifts_back = rr.extra.gifts_back_colors.length; saveAll(); renderScan();
        };
        g2.appendChild(bt);
      });
      d2.appendChild(g2); gb.appendChild(d2);
    }

    var rb = $('reasonBox'); rb.hidden = S.mode !== 'loss';
    if (S.mode === 'loss') {
      var rs = $('reasons'); rs.innerHTML = '';
      cfg().lossReasons.forEach(function (x) {
        var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = x; if (r.reason === x) bt.className = 'on';
        bt.onclick = function () { var rr = cur(); rr.reason = x; saveAll(); renderScan(); };
        rs.appendChild(bt);
      });
    }
    var n = 0; r.items.forEach(function (it) { n += Math.abs(it.qty); });
    $('count').textContent = n + ' 件';
    $('total').textContent = (r.type === 'loss' || r.type === 'restock') ? '' : money(r.total);
    var dm = $('diffMsg'); dm.textContent = '';
    if (r.type === 'exchange' && r.items.length) dm.textContent = r.total > 0 ? '請顧客補 ' + r.total + ' 元' : (r.total < 0 ? '要退顧客 ' + (-r.total) + ' 元' : '不用補錢');
    if (r.type === 'return' && r.items.length) dm.textContent = '要退顧客 ' + (-r.total) + ' 元';
    if (C.MEMBER_RATE[r.level] && r.items.length) dm.textContent = (dm.textContent ? dm.textContent + '．' : '') + '原價 ' + money(C.subtotal(r)) + '，' + C.MEMBER_ZH[r.level];
    renderMember(r);
    var next = $('btnNext');
    next.textContent = { sale: '去收款', exchange: (r.total > 0 ? '去收款' : '換貨完成'), 'return': '退貨完成', loss: '報損完成', restock: '補貨完成' }[r.type];
    next.disabled = r.items.length === 0;
  }

  function renderPay() {
    var r = openRec(); if (!r) { S.view = 'v-scan'; return render(); }
    $('payTotal').textContent = money(r.total);
    $('payNote').textContent = C.MEMBER_RATE[r.level] ? '已打 ' + C.MEMBER_ZH[r.level] + '（原價 ' + money(C.subtotal(r)) + '）．照這個金額寫收據' : '照這個金額寫收據';
    function opts(boxId, list, key) {
      var box = $(boxId); box.innerHTML = '';
      list.forEach(function (x) {
        var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = x; if (r[key] === x) bt.className = 'on';
        bt.onclick = function () { r[key] = r[key] === x && key !== 'pay' ? '沒問' : x; if (key === 'pay' && x !== '現金') { r.paid = null; r.paidOther = false; } saveAll(); renderPay(); };
        box.appendChild(bt);
      });
    }
    opts('pays', cfg().payments, 'pay');
    var showSource = r.type === 'sale'; // 是不是官網會員改在結帳頁用電話查（12/8），這裡只問來源
    $('sources').previousElementSibling.hidden = $('sources').hidden = !showSource;
    if (showSource) opts('sources', cfg().sources, 'source');
    var cb = $('cashBox'); cb.hidden = r.pay !== '現金';
    if (r.pay === '現金') {
      var co = $('cashOpts'); co.innerHTML = '';
      var quick = C.cashOptions(r.total);
      var other = r.paidOther || (r.paid != null && quick.indexOf(r.paid) < 0);
      quick.forEach(function (v) {
        var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = v === r.total ? '剛好' : String(v); if (r.paid === v && !other) bt.className = 'on';
        bt.onclick = function () { r.paid = v; r.paidOther = false; saveAll(); renderPay(); };
        co.appendChild(bt);
      });
      // 顧客給的不是這三個（例：3070），按「其他金額」直接打
      var ob = $('cashOtherBtn'); ob.classList.toggle('on', !!other); ob.hidden = !!other;
      ob.onclick = function () { r.paidOther = true; r.paid = null; saveAll(); renderPay(); var x = $('cashOther'); x.value = ''; x.focus(); };
      var inp = $('cashOther'); inp.hidden = !other;
      if (other && document.activeElement !== inp) inp.value = r.paid == null ? '' : String(r.paid);
      inp.oninput = function () {
        var v = parseInt(inp.value.replace(/[^0-9]/g, ''), 10);
        r.paid = isNaN(v) ? null : v; saveAll(); showChange();
      };
      showChange();
    }
    function showChange() {
      var ch = C.change(r.total, r.paid), m = $('changeMsg');
      if (r.pay !== '現金' || r.paid == null) { m.innerHTML = ''; return; }
      m.innerHTML = ch < 0 ? '<b style="color:var(--warn)">收您 ' + r.paid.toLocaleString('en-US') + '，還差 ' + (-ch).toLocaleString('en-US') + '</b>'
        : '收您 ' + r.paid.toLocaleString('en-US') + '，<b>找您 ' + ch.toLocaleString('en-US') + '</b>';
    }
  }

  /* ---------- 官網會員（12/5 Claire：顧客報手機號碼查，VIP／SVIP 打折，查不到才請她出示官網會員頁。
     12/8 Claire：每筆都問，一般會員也記，算有多少是官網原本就認識我們的人；畫面不寫「沒有折扣」） ---------- */
  var memUi = { phone: '', state: '', mh: '' }; // state: ''／notfound／nolist／bad
  function normPhone(t) {
    var d = String(t || '').replace(/\D/g, '');
    if (d.indexOf('886') === 0) d = '0' + d.slice(3);
    if (d.charAt(0) === '9' && d.length === 9) d = '0' + d;
    return d;
  }
  // 與 tools/member_levels.py 相同：sha256(鹽＋號碼) 前 16 碼；名單只用前 10 碼比對（約 5 萬筆，10 碼已足夠不撞）
  function hashPhone(salt, phone) {
    if (!(window.crypto && crypto.subtle)) return Promise.reject(new Error('nocrypto'));
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + phone)).then(function (b) {
      return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('').slice(0, 16);
    });
  }
  // 名單格式：{salt, at, n, v, s, g}，v／s／g 是 VIP／SVIP／一般的 10 碼雜湊直接串在一起（省手機空間）
  var memSets = null;
  // 名單另外下載（約 5 萬筆，幾百 KB），而且只在紀錄表的名單更新時間跟手機上的不同時才抓
  function storeMembers(m) {
    if (!m || !m.salt || typeof m.v !== 'string') return false;
    var o = { salt: m.salt, at: m.at || '', n: m.n || 0, v: m.v, s: m.s || '', g: m.g || '' };
    try { localStorage.setItem('mc.members', JSON.stringify(o)); } catch (e) { flash('會員名單太大存不進手機，查電話會查不到，請改看會員頁，並告訴 Claire', true); return false; }
    S.members = o; memSets = null; return true;
  }
  function refreshMembers(info) {
    if (!info || !info.salt) return Promise.resolve(false);
    if (S.members && typeof S.members.v === 'string' && S.members.at === (info.at || '') && S.members.salt === info.salt) return Promise.resolve(false);
    return api('GET', { action: 'members' }, null, 60000).then(function (j) { return storeMembers(j.members); });
  }
  function levelOf(h10) {
    if (!S.members || typeof S.members.v !== 'string') return '';
    if (!memSets) {
      memSets = {};
      [['SVIP', 's'], ['VIP', 'v'], ['一般', 'g']].forEach(function (x) {
        var str = S.members[x[1]] || '', set = new Set();
        for (var i = 0; i + 10 <= str.length; i += 10) set.add(str.substr(i, 10));
        memSets[x[0]] = set;
      });
    }
    if (memSets.SVIP.has(h10)) return 'SVIP';
    if (memSets.VIP.has(h10)) return 'VIP';
    if (memSets['一般'].has(h10)) return '一般';
    return '';
  }
  function renderMember(r) {
    var box = $('memberBox');
    var show = (r.type === 'sale' || r.type === 'exchange' || r.type === 'return') && r.items.length > 0;
    box.hidden = !show; if (!show) return;
    var on = !!r.level;
    $('mAsk').hidden = on; $('mOn').hidden = !on;
    if (on) {
      $('mOnText').textContent = C.MEMBER_ZH[r.level] + '．' + (r.level_via === '電話' ? '電話查到' : '看過會員頁');
      $('mClear').textContent = C.MEMBER_RATE[r.level] ? '取消折扣' : '清除';
      $('mResult').textContent = '';
      // 名單是前一晚的：查到一般會員、但顧客剛升等，可看她的會員頁改成 VIP／SVIP
      var gen = r.level === '一般';
      $('mShow').hidden = !gen; $('mPlain').hidden = gen;
      if (gen) $('mShowHint').textContent = '顧客說最近剛升 VIP／SVIP：請她打開官網「會員中心」，畫面是哪個就按哪個。';
      return;
    }
    var res = $('mResult');
    if (memUi.state === 'notfound') res.textContent = memUi.phone + ' 查不到（也可能電話在官網填的不一樣）';
    else if (memUi.state === 'nolist') res.textContent = '這支手機還沒有會員名單，有網路時到「設定」按儲存';
    else if (memUi.state === 'bad') res.textContent = '號碼看起來不完整，請再確認';
    else if (r.member === '查不到') res.textContent = '已記：查不到，照一般價';
    else res.textContent = S.members && typeof S.members.v === 'string' ? '' : '這支手機還沒有會員名單（有網路時到「設定」按儲存）';
    $('mShow').hidden = !(memUi.state === 'notfound' || memUi.state === 'nolist'); $('mPlain').hidden = false;
    $('mShowHint').textContent = '請顧客打開官網「會員中心」給你看等級。打不開或不想找，就照一般價。';
  }
  function lookupPhone() {
    var r = openRec(); if (!r) return;
    var ph = normPhone($('mPhone').value); memUi.phone = ph; memUi.mh = '';
    if (ph.length < 8) { memUi.state = 'bad'; renderScan(); return; }
    if (!S.members || typeof S.members.v !== 'string') { memUi.state = 'nolist'; renderScan(); return; }
    hashPhone(S.members.salt, ph).then(function (h) {
      var h10 = h.slice(0, 10), lv = levelOf(h10);
      if (lv) {
        C.setLevel(r, lv, '電話', h10); memUi = { phone: '', state: '', mh: '' }; $('mPhone').value = ''; saveAll(); beep(true);
        flash(C.MEMBER_RATE[lv] ? '查到 ' + C.MEMBER_ZH[lv] + '，已打折' : '查到官網會員');
      } else { memUi.state = 'notfound'; memUi.mh = h10; r.member = '查不到'; saveAll(); beep(false); }
      renderScan();
    }).catch(function () { memUi.state = 'nolist'; renderScan(); });
  }
  $('mLookup').onclick = lookupPhone;
  $('mPhone').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); lookupPhone(); } });
  document.querySelectorAll('#mShow button').forEach(function (b) {
    b.onclick = function () {
      var r = openRec(); if (!r) return;
      if (b.dataset.lv) { C.setLevel(r, b.dataset.lv, '出示畫面', memUi.mh || r.mh); flash('已打 ' + C.MEMBER_ZH[b.dataset.lv]); }
      else if (memUi.state === 'notfound') { C.setLevel(r, ''); r.member = '查不到'; }
      memUi = { phone: '', state: '', mh: '' }; $('mPhone').value = ''; saveAll(); renderScan();
    };
  });
  $('mClear').onclick = function () { var r = openRec(); if (!r) return; var had = C.MEMBER_RATE[r.level]; C.setLevel(r, ''); saveAll(); renderScan(); flash(had ? '已取消會員折扣' : '已清除'); };
  function resetMemberUi() { memUi = { phone: '', state: '', mh: '' }; if ($('mPhone')) $('mPhone').value = ''; }

  /* ---------- 完成、作廢 ---------- */
  function confirmBox(text) {
    return new Promise(function (res) {
      var d = $('dlgConfirm'); $('cText').textContent = text;
      d.onclose = function () { res(d.returnValue === 'yes'); };
      d.returnValue = ''; d.showModal();
    });
  }
  function complete(r) {
    var probs = C.checkReady(r);
    if (probs.length) { flash(probs[0], true); beep(false); return false; }
    C.finish(r, Date.now());
    S.queue.push(r.id); S.openId = null; saveAll();
    var msg = { sale: '結帳完成 ' + money(r.total), exchange: '換貨完成', 'return': '退貨完成，退 ' + (-r.total) + ' 元', loss: '報損完成', restock: '補貨完成，已加進攤位庫存' }[r.type];
    S.view = 'v-scan'; startNew(r.type === 'sale' || r.type === 'restock' ? r.type : 'sale'); render(); flash(msg); beep(true);
    showDone(r);
    sync();
    return true;
  }
  // 結帳完成畫面：蓋住整頁，讓人確定這筆真的存好了，按「下一位客人」才關
  function showDone(r) {
    var n = r.items.filter(function (i) { return i.qty > 0; }).length, back = r.items.length - n;
    var title = { sale: '結帳完成', exchange: '換貨完成', 'return': '退貨完成', loss: '報損完成', restock: '補貨完成' }[r.type];
    var amount = '', detail = '';
    if (r.type === 'sale') {
      amount = money(r.total);
      detail = n + ' 件' + (r.gifts && r.gifts.length ? '＋贈品 ' + r.gifts.length + ' 對' : '') + '．' + (r.pay || '') + (C.MEMBER_RATE[r.level] ? '<br>' + C.MEMBER_ZH[r.level] + '（原價 ' + money(C.subtotal(r)) + '）' : '');
      if (r.pay === '現金' && r.paid != null) detail += '<br>收 ' + r.paid.toLocaleString('en-US') + '，<b>找 ' + C.change(r.total, r.paid).toLocaleString('en-US') + '</b>';
    } else if (r.type === 'exchange') {
      amount = r.total > 0 ? '補收 ' + money(r.total) : r.total < 0 ? '退 ' + money(-r.total) : '不用補錢';
      detail = '拿回 ' + back + ' 件，換出 ' + n + ' 件' + (r.total > 0 && r.pay ? '．' + r.pay : '');
    } else if (r.type === 'return') {
      amount = '退 ' + money(-r.total); detail = '退回 ' + back + ' 件';
    } else if (r.type === 'loss') {
      detail = '報損 ' + r.items.length + ' 件' + (r.reason ? '．' + r.reason : '');
    } else if (r.type === 'restock') {
      detail = '補到攤位 ' + r.items.length + ' 件';
    }
    $('dTitle').textContent = title; $('dAmount').textContent = amount; $('dAmount').hidden = !amount;
    $('dDetail').innerHTML = detail; $('dId').textContent = '紀錄編號 ' + r.id + '．已存在這支手機，有網路會自動上傳';
    var d = $('dlgDone'); if (!d.open) d.showModal(); $('dNext').focus();
  }
  $('btnNext').onclick = function () {
    var r = cur();
    if (r.type === 'sale' || (r.type === 'exchange' && r.total > 0)) {
      var probs = C.checkReady(r).filter(function (p) { return p.indexOf('付款') < 0; });
      if (probs.length) { flash(probs[0], true); beep(false); return; }
      S.view = 'v-pay'; render(); window.scrollTo(0, 0); return;
    }
    if (r.type === 'exchange' || r.type === 'return') {
      var t = r.type === 'return' ? '退顧客 ' + (-r.total) + ' 元，確定？' : (r.total < 0 ? '退顧客 ' + (-r.total) + ' 元，確定？' : '不用補錢，確定換貨？');
      confirmBox(t).then(function (y) { if (y) complete(r); });
      return;
    }
    complete(r);
  };
  $('btnDone').onclick = function () {
    var r = openRec(); if (!r) return;
    if (r.pay === '現金' && r.paid != null && r.paid < r.total) { flash('收的錢比總額少，請重選顧客給的金額', true); beep(false); return; }
    complete(r);
  };
  $('btnBack').onclick = function () { S.view = 'v-scan'; render(); };
  $('btnVoid').onclick = function () {
    var r = openRec(); if (!r || !r.items.length) { flash('這筆是空的，不用作廢'); return; }
    confirmBox('整筆作廢？作廢後這筆不算營業額，但會留紀錄。').then(function (y) {
      if (!y) return;
      C.voidOpen(r, Date.now()); S.queue.push(r.id); S.openId = null; saveAll();
      startNew(S.mode); render(); flash('已作廢'); sync();
    });
  };

  /* 標籤上印給人看的碼（12/2 Claire）：母SKU後四碼＋官網顏色字母，多尺寸再加尺寸，例 0941-S、0984-S 1.1cm。規則與 tools/make_labels.py 的 label_code 相同 */
  function tagOf(p) {
    var m = /^(\d+)-\d\d([A-Z]+)(.*)$/.exec(String(p.sku || ''));
    if (!m) return String(p.c);
    var t = m[1].slice(-4) + '-' + m[2], rest = m[3], n = p.name || '';
    if (/cm/.test(rest)) t += ' ' + rest;
    else if (n.indexOf('(') >= 0 && /mm/.test(n)) t += ' ' + n.slice(n.indexOf('(') + 1, n.indexOf(')')).split('-')[0].replace('mm', '') + 'mm';
    else if (m[1] === '2034100908') t += rest === '100' ? ' 1克拉' : ' 40分';
    return t;
  }
  function norm(x) { return String(x).toUpperCase().replace(/[\s\-]/g, ''); }

  /* ---------- 手動加 ---------- */
  $('btnManual').onclick = function () { $('mInput').value = ''; $('mList').innerHTML = ''; $('dlgManual').showModal(); setTimeout(function () { $('mInput').focus(); }, 50); };
  $('mInput').oninput = function () {
    var q = this.value.trim(); var ol = $('mList'); ol.innerHTML = '';
    if (!q) return;
    var list = ((S.catalog && S.catalog.products) || []).filter(function (p) {
      return norm(tagOf(p)).indexOf(norm(q)) === 0 || String(p.c).indexOf(q) === 0 || String(p.sku).slice(-q.length) === q || p.name.indexOf(q) >= 0;
    }).slice(0, 12);
    if (!list.length) { ol.innerHTML = '<li>找不到</li>'; return; }
    list.forEach(function (p) {
      var li = document.createElement('li'); li.innerHTML = '<span>' + esc(tagOf(p)) + '　' + esc(p.name) + '</span><span>' + p.price + '</span>';
      li.onclick = function () { $('dlgManual').close(); addProduct(p, 'manual'); };
      ol.appendChild(li);
    });
  };

  /* ---------- 上傳 ---------- */
  var syncing = false;
  function api(method, params, body, waitMs) {
    var st = S.settings;
    if (st.endpoint === 'demo') {
      if (params.action === 'products') return window.MarketMock.products();
      if (params.action === 'members') return window.MarketMock.members();
      if (params.action === 'status') return window.MarketMock.status(params.market, params.day);
      return window.MarketMock.post(body);
    }
    var qs = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
    var url = st.endpoint + '?' + qs + (method === 'POST' ? '' : '&key=' + encodeURIComponent(st.key)); // 上傳時通行碼只放在內容裡
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl && setTimeout(function () { ctl.abort(); }, waitMs || 15000); // 網路半通不通時 15 秒放棄，下一輪再送
    var opt = method === 'POST' ? { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ key: st.key }, body)) } : {};
    if (ctl) opt.signal = ctl.signal;
    return fetch(url, opt).then(function (res) { return res.json(); }).then(function (j) { clearTimeout(timer); if (!j.ok) throw new Error(j.error || '紀錄表回覆錯誤'); return j; }, function (e) { clearTimeout(timer); throw e; });
  }
  function sync() {
    if (syncing || !S.queue.length || !ready()) return Promise.resolve();
    S.queue = S.queue.filter(function (id) { return S.records[id]; }); // 找不到內容的編號（例：存檔失敗）不留在佇列空轉
    if (!S.queue.length) { saveAll(); return Promise.resolve(); }
    syncing = true;
    var ids = S.queue.slice(0, 20);
    var recs = ids.map(function (id) { return S.records[id]; });
    return api('POST', { action: 'records' }, { records: recs }).then(function (j) {
      var done = {}; (j.accepted || []).concat(j.dup || []).forEach(function (id) { done[id] = 1; });
      (j.rejected || []).forEach(function (x) { done[x.id] = 1; if (S.records[x.id]) S.records[x.id].rejected = x.why; if (S.rejected.indexOf(x.id) < 0) S.rejected.push(x.id); });
      ids.forEach(function (id) { if (done[id] && S.records[id]) S.records[id].uploaded = Date.now(); });
      S.queue = S.queue.filter(function (id) { return !done[id]; });
      saveAll(); render();
      if ((j.rejected || []).length) flash('有 ' + j.rejected.length + ' 筆紀錄表不收，請看「紀錄」', true);
      syncing = false;
      var progressed = Object.keys(done).length > 0;
      if (S.queue.length && ids.length === 20 && progressed) return sync();
    }).catch(function () { syncing = false; render(); });
  }
  window.addEventListener('online', sync);
  setInterval(sync, 20000);
  $('syncBadge').onclick = function () { sync().then(function () { flash(S.queue.length ? '還有 ' + S.queue.length + ' 筆沒上傳，可能沒網路' : '都上傳了'); }); };

  /* ---------- 該補了 ---------- */
  function loadRefill() {
    if (!ready()) { $('refillList').innerHTML = '<p class="hint">請先完成設定</p>'; return; }
    $('refillMeta').textContent = '讀取中…';
    sync().then(function () { return api('GET', { action: 'status', market: S.settings.market, day: today() }); }).then(function (j) {
      var rows = j.rows || [];
      var gifts = rows.filter(function (x) { return x.gift; });
      var need = rows.filter(function (x) { return !x.gift && x.refill; }).sort(function (a, b) { return a.stock - b.stock; });
      var h = '<div class="label">贈品</div>';
      gifts.forEach(function (g) { h += '<div class="rrow' + (g.stock <= 5 ? ' warn' : '') + '"><span class="n">' + esc(g.name) + '</span><span class="q">剩 ' + g.stock + (g.stock <= 5 ? '　請回辦公室拿' : '') + '</span></div>'; });
      h += '<div class="label">剩 1 對以下，或照賣速收攤前會賣完</div>';
      if (!need.length) h += '<p class="hint">目前沒有</p>';
      need.forEach(function (x) { h += '<div class="rrow warn"><span class="n">' + esc(x.name) + '</span><span class="q">剩 ' + x.stock + (x.rate ? '．每小時賣 ' + x.rate : '') + '</span></div>'; });
      $('refillList').innerHTML = h;
      var dv = (j.devices || []).map(function (d) { return d.device + ' ' + (d.last ? Math.round((Date.now() - d.last) / 60000) + ' 分鐘前上傳' : '還沒上傳'); }).join('、');
      $('refillMeta').textContent = '全攤加總' + (dv ? '（' + dv + '）' : '') + '。還沒上傳的紀錄不會算進來。';
    }).catch(function () { $('refillMeta').textContent = '連不上紀錄表（可能沒網路）。結帳不受影響，有網路後再按重新整理。'; });
  }
  $('btnRefresh').onclick = loadRefill;

  /* ---------- 小結、紀錄、匯出 ---------- */
  function todays() { var d = today(); return S.order.map(function (id) { return S.records[id]; }).filter(function (r) { return r && r.day === d && r.status !== 'open'; }); }
  function renderSummary() {
    var s = C.daySummary(todays());
    var h = '<div class="big">' + money(s.revenue) + '</div>';
    function kv(k, v) { h += '<div class="kv"><span>' + k + '</span><span>' + v + '</span></div>'; }
    kv('結帳筆數', s.sales + ' 筆'); kv('件數（扣掉退回）', s.items + ' 件'); kv('作廢', s.voids + ' 筆');
    kv('贈品送出', '銀 ' + (s.gifts['銀'] || 0) + '．金 ' + (s.gifts['金'] || 0)); kv('報損', s.loss + ' 對');
    if (s.refunds) kv('退給顧客（退貨、換貨退差額）', money(s.refunds));
    h += '<div class="label">各付款方式（拿來對現金）</div>';
    cfg().payments.forEach(function (p) { kv(p, money(s.pay[p] || 0)); });
    if (s.refunds) kv('現金抽屜應有（現金－退給顧客）', money((s.pay['現金'] || 0) - s.refunds));
    if (s.levels.VIP || s.levels.SVIP || s.levels['一般']) kv('官網會員', 'VIP ' + (s.levels.VIP || 0) + '．SVIP ' + (s.levels.SVIP || 0) + '．一般 ' + (s.levels['一般'] || 0) + ' 筆' + (s.memberOff > 0 ? '．打折共少收 ' + money(s.memberOff) : ''));
    if (s.medianSecs != null) kv('結帳秒數（中間值）', s.medianSecs + ' 秒');
    kv('未上傳', S.queue.length + ' 筆');
    $('sumBody').innerHTML = h;
  }
  function renderLog() {
    var ol = $('logList'); ol.innerHTML = '';
    if (S.rejected.length) {
      var li0 = document.createElement('li');
      li0.innerHTML = '<span class="n"><b style="color:var(--warn)">紀錄表退回 ' + S.rejected.length + ' 筆</b><br><small>常見原因是商品清單太舊。先到「設定」按儲存重新下載清單，再按右邊重送；還是不行請聯絡 Claire。</small></span>';
      var rb = document.createElement('button'); rb.type = 'button'; rb.textContent = '重送';
      rb.onclick = function () { S.rejected.forEach(function (id) { if (S.records[id] && S.queue.indexOf(id) < 0) { delete S.records[id].rejected; S.queue.push(id); } }); S.rejected = []; saveAll(); sync().then(function () { renderLog(); render(); }); };
      li0.appendChild(rb); ol.appendChild(li0);
    }
    var voided = {}; todays().forEach(function (r) { if (r.type === 'void') voided[r.ref] = 1; });
    todays().slice().reverse().forEach(function (r) {
      var li = document.createElement('li');
      var isVoid = r.status === 'void' || voided[r.id];
      var label = (C.TYPE_ZH[r.type] || r.type) + '　' + C.fmtTime(r.t_done).slice(0, 5) + '　' + (r.type === 'void' ? '作廢 ' + r.ref : (r.type === 'loss' || r.type === 'restock' ? r.items.length + ' 對' : money(r.total)));
      if (r.level) label += '　' + (r.level === '一般' ? '會員' : r.level);
      var detail = r.items.map(function (it) { return (it.qty < 0 ? '拿回 ' : '') + esc(it.name); }).concat((r.gifts || []).map(function (g) { return '贈品 ' + esc(g.color || '未選色'); })).join('<br>');
      li.innerHTML = '<span class="n' + (isVoid && r.type !== 'void' ? ' void' : '') + '">' + esc(label) + (detail ? '<small class="items" hidden><br>' + detail + '</small>' : '') + (r.rejected ? '<br><b style="color:var(--warn)">紀錄表不收：' + esc(r.rejected) + '</b>' : '') + (S.queue.indexOf(r.id) >= 0 ? '<br><small>未上傳</small>' : '') + '</span>';
      if (r.items.length) {
        var sb = document.createElement('button'); sb.type = 'button'; sb.textContent = '看商品';
        sb.onclick = function () { var x = li.querySelector('.items'); x.hidden = !x.hidden; sb.textContent = x.hidden ? '看商品' : '收起'; };
        li.appendChild(sb);
      }
      if (!isVoid && r.type !== 'void' && r.status === 'done') {
        var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = '作廢';
        bt.onclick = function () {
          confirmBox('作廢 ' + label + '？這筆的商品會算回攤位庫存、金額不算營業額。').then(function (y) {
            if (!y) return;
            var keepOpen = S.openId, keepMode = S.mode;
            var v = startNew('void'); v.ref = r.id; v.t_first = Date.now(); C.finish(v, Date.now());
            S.queue.push(v.id); S.openId = keepOpen; S.mode = keepMode === 'void' ? 'sale' : keepMode; saveAll(); renderLog(); render(); sync();
          });
        };
        li.appendChild(bt);
      }
      ol.appendChild(li);
    });
    if (!ol.children.length) ol.innerHTML = '<li>今天還沒有紀錄</li>';
  }
  $('btnCsv').onclick = function () {
    var csv = C.toCsv(todays());
    var name = '市集_' + S.settings.market + '_' + S.settings.device + '_' + today() + '.csv';
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    try {
      var file = new File([blob], name, { type: 'text/csv' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(function () {}); return; }
    } catch (e) {}
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  };

  /* ---------- 設定 ---------- */
  function renderSet() {
    var st = S.settings, box = $('sMarket'); box.innerHTML = '';
    cfg().markets.forEach(function (m) {
      var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = m; if (st.market === m) bt.className = 'on';
      bt.onclick = function () { st.market = m; renderSet(); };
      box.appendChild(bt);
    });
    $('sDevice').value = st.device || ''; $('sEndpoint').value = st.endpoint || ''; $('sKey').value = st.key || '';
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    var warn = [];
    if (!standalone) warn.push('目前不是從主畫面圖示打開。iPhone 請先「加入主畫面」，再從圖示打開設定，否則設定會分開存。');
    if (S.catalog && Date.now() - S.catalog.at > 2 * 86400000) warn.push('商品清單是 ' + Math.round((Date.now() - S.catalog.at) / 86400000) + ' 天前下載的，出攤前請按一次儲存重新下載。');
    $('setWarn').textContent = warn.join(' ');
    $('verInfo').textContent = '版本 ' + VERSION + (S.catalog ? '．商品 ' + S.catalog.products.length + ' 款' : '') + (S.members && typeof S.members.v === 'string' ? '．會員名單 ' + S.members.n + ' 筆' + (S.members.at ? '（' + S.members.at + ' 更新）' : '') : '．還沒有會員名單');
  }
  $('btnSave').onclick = function () {
    var st = S.settings, dev = $('sDevice').value.trim().replace(/[-\s]/g, '');
    if (!st.market) { $('setMsg').textContent = '請選場次'; return; }
    if (!dev) { $('setMsg').textContent = '請填你的名字'; return; }
    if (openRec() && openRec().items.length) { $('setMsg').textContent = '結帳頁還有一筆沒完成，先完成或作廢'; return; }
    st.device = dev; st.endpoint = $('sEndpoint').value.trim(); st.key = $('sKey').value.trim();
    if (!st.endpoint) { $('setMsg').textContent = '請填紀錄表網址（試用可填 demo）'; return; }
    $('setMsg').textContent = '下載商品清單中…';
    api('GET', { action: 'products' }).then(function (j) {
      S.catalog = { products: j.products, config: j.config, at: Date.now() }; LS.set('mc.catalog', S.catalog); indexCatalog();
      var r = openRec(); if (r && (r.device !== st.device || r.market !== st.market)) { delete S.records[r.id]; S.order = S.order.filter(function (x) { return x !== r.id; }); S.openId = null; }
      saveAll(); $('setMsg').textContent = '完成：' + j.products.length + ' 款商品。下載會員名單中…'; renderSet(); render();
      var n = j.products.length;
      refreshMembers(j.members).then(function () { $('setMsg').textContent = '完成：' + n + ' 款商品。'; renderSet(); render(); },
        function () { $('setMsg').textContent = '完成：' + n + ' 款商品。會員名單下載失敗，有網路時再按一次儲存。'; renderSet(); });
    }).catch(function (e) { saveAll(); $('setMsg').textContent = '下載失敗：' + (e.message || '可能沒網路或通行碼錯誤'); });
  };
  // 清掉測試紀錄（0.2.1）：只清這支手機上「測試」場次的紀錄與被退回清單；雲端紀錄表、設定、商品清單、會員名單都不動
  $('btnClearTest').onclick = function () {
    var o = openRec();
    if (o && o.market === '測試' && o.items.length) { $('clearMsg').textContent = '結帳頁還有一筆測試沒完成，先完成或作廢'; return; }
    var preview = C.clearTestRecords(S);
    if (!preview.n && !preview.listed) { $('clearMsg').textContent = '這支手機沒有測試紀錄'; return; }
    confirmBox('清掉這支手機上 ' + preview.n + ' 筆「測試」場次的紀錄？只清這支手機，紀錄表不會動，其他場次的紀錄也不會動。').then(function (y) {
      if (!y) return;
      var x = C.clearTestRecords(S);
      S.records = x.records; S.order = x.order; S.queue = x.queue; S.rejected = x.rejected; S.openId = x.openId;
      saveAll(); render(); renderSet();
      $('clearMsg').textContent = '已清掉 ' + x.n + ' 筆測試紀錄。被退回 ' + S.rejected.length + ' 筆、未上傳 ' + S.queue.length + ' 筆。';
    });
  };
  $('btnTestScan').onclick = function () { S.view = 'v-scan'; render(); startCam(); flash('對著任一張標籤，掃到會「嗶」一聲'); };

  /* ---------- 相機掃碼 ---------- */
  var stream = null, detector = null, loopOn = false;
  function makeDetector() {
    if (detector) return Promise.resolve(detector);
    var formats = ['qr_code', 'code_128'];
    if ('BarcodeDetector' in window) {
      return window.BarcodeDetector.getSupportedFormats().then(function (f) {
        if (f.indexOf('qr_code') >= 0) { detector = new window.BarcodeDetector({ formats: formats }); return detector; }
        return ponyfill();
      }).catch(ponyfill);
    }
    return ponyfill();
    function ponyfill() {
      var B = window.BarcodeDetectionAPI;
      B.setZXingModuleOverrides({ locateFile: function (p, prefix) { return p.slice(-5) === '.wasm' ? new URL('vendor/zxing_reader.wasm', location.href).href : prefix + p; } });
      detector = new B.BarcodeDetector({ formats: formats }); return Promise.resolve(detector);
    }
  }
  function startCam() {
    if (stream) return;
    $('camMsg').textContent = '開相機中…';
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }).then(function (s) {
      stream = s; var v = $('video'); v.srcObject = s; return v.play();
    }).then(makeDetector).then(function () { $('cam').classList.add('live'); fitSoon(); loopOn = true; loop(); })
      .catch(function (e) { stopCam(); $('camMsg').textContent = '開不了相機：' + (e && e.name === 'NotAllowedError' ? '請允許使用相機' : (e && e.message || e)) + '。可以先用「手動加」。點這裡再試一次'; });
  }
  function fitVideo() {
    var v = $('video'), box = $('cam'), vw = v.videoWidth, vh = v.videoHeight, bw = box.clientWidth, bh = box.clientHeight;
    if (!vw || !vh || !bw || !bh) return;
    var k = Math.max(bw / vw, bh / vh), w = Math.ceil(vw * k), h = Math.ceil(vh * k);
    v.style.width = w + 'px'; v.style.height = h + 'px';
    v.style.left = Math.floor((bw - w) / 2) + 'px'; v.style.top = Math.floor((bh - h) / 2) + 'px';
  }
  function fitSoon() { fitVideo(); [100, 400, 1000, 2000].forEach(function (t) { setTimeout(fitVideo, t); }); }
  $('video').addEventListener('loadedmetadata', fitSoon);
  $('video').addEventListener('resize', fitSoon);
  $('video').addEventListener('playing', fitSoon);
  window.addEventListener('resize', fitSoon);
  function stopCam() {
    loopOn = false; if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); stream = null;
    $('cam').classList.remove('live'); $('camMsg').textContent = '點這裡開相機';
  }
  function loop() {
    if (!loopOn) return;
    var v = $('video');
    if (v.readyState >= 2 && detector) {
      detector.detect(v).then(function (codes) {
        if (codes && codes.length) onCode(codes[0].rawValue);
        setTimeout(loop, 120);
      }).catch(function () { setTimeout(loop, 300); });
    } else setTimeout(loop, 200);
  }
  $('cam').onclick = function () { if (!stream) startCam(); };
  document.addEventListener('visibilitychange', function () { if (document.hidden) stopCam(); });

  /* ---------- 分頁切換 ---------- */
  document.querySelectorAll('#tabs button').forEach(function (b) {
    b.onclick = function () {
      S.view = b.dataset.view;
      if (S.view !== 'v-scan') stopCam();
      if (S.view === 'v-refill') loadRefill();
      if (S.view === 'v-summary') renderSummary();
      if (S.view === 'v-log') renderLog();
      if (S.view === 'v-set') renderSet();
      render(); window.scrollTo(0, 0);
    };
  });
  document.querySelectorAll('#modes button').forEach(function (b) { b.onclick = function () { setMode(b.dataset.mode); }; });

  /* ---------- 設定連結 ---------- */
  // 連結長這樣：結帳頁網址#setup=<紀錄表網址與通行碼編碼>。#後面的內容不會送到任何伺服器。
  function readSetup(text) {
    var m = String(text || '').match(/#setup=([A-Za-z0-9_\-]+)/);
    if (!m) return null;
    try {
      var b64 = m[1].replace(/-/g, '+').replace(/_/g, '/'); while (b64.length % 4) b64 += '=';
      var o = JSON.parse(decodeURIComponent(escape(atob(b64))));
      return o && o.e && o.k ? o : null;
    } catch (e) { return null; }
  }
  function applySetup(o) {
    S.settings.endpoint = o.e; S.settings.key = o.k; saveAll();
    S.view = 'v-set'; renderSet();
    $('setMsg').textContent = '已帶入紀錄表網址和通行碼。請選場次、填你的名字，再按儲存。';
  }
  // 設定頁的「紀錄表網址」欄也接受整串設定連結（iPhone 從主畫面圖示打開時用得到）
  $('sEndpoint').addEventListener('input', function () {
    var o = readSetup(this.value); if (!o) return;
    this.value = o.e; $('sKey').value = o.k; S.settings.endpoint = o.e; S.settings.key = o.k; saveAll();
    $('setMsg').textContent = '已帶入紀錄表網址和通行碼。請選場次、填你的名字，再按儲存。';
  });

  /* ---------- 啟動 ---------- */
  indexCatalog();
  var setupFromLink = readSetup(location.hash);
  var o = openRec(); if (o) { S.mode = o.type === 'void' ? 'sale' : o.type; if (o.type === 'exchange' && o.items.some(function (it) { return it.qty < 0; })) S.exSide = 1; }
  if (!ready()) S.view = 'v-set';
  if (S.view === 'v-set') renderSet();
  if (setupFromLink) {
    applySetup(setupFromLink);
    // 已經是主畫面圖示打開的，就把連結尾巴清掉；還在瀏覽器裡的先留著，「加到主畫面」時才會一起帶過去
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (standalone && history.replaceState) history.replaceState(null, '', location.pathname);
  }
  render(); sync();
  // 每次打開、有網路時自動更新商品清單（後台改了品名、規格、售價，手機不用再按儲存）；沒網路就沿用手機上的那份
  if (ready() && S.settings.endpoint !== 'demo') {
    api('GET', { action: 'products' }).then(function (j) {
      if (!j || !j.products || !j.products.length) return;
      S.catalog = { products: j.products, config: j.config, at: Date.now() }; LS.set('mc.catalog', S.catalog); indexCatalog(); render();
      return refreshMembers(j.members).then(function (changed) { if (changed) render(); });
    }).catch(function () {});
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
  window.__mc = S; window.__mcScan = onCode; window.__mcTag = tagOf; window.__mcSync = sync; // 測試用
})();
