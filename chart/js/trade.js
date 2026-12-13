/* =========================================================================
 * COREX Terminal — trade.js
 * Trading panel: market Buy/Sell tickets.
 *  - Crypto exchanges: Binance Spot/Futures (real, or the demo/testnet
 *    practice environments on testnet.binance.vision) plus Bybit, OKX,
 *    Bitget and MEXC futures (adapters
 *    live in exchanges.js) — orders signed in-browser (HMAC-SHA256 via
 *    WebCrypto). API keys stay in localStorage on this device only. When
 *    the browser blocks the direct call (no CORS on signed endpoints), the
 *    already-signed request is retried through api/trade/forward.php.
 *  - MetaTrader 5 accounts (Exness, Vantage, OANDA, any MT5 broker):
 *    orders queued through api/trade/bridge.php and
 *    executed by the mt5-bridge-ea.mq5 Expert Advisor in the user's MT5
 *    terminal (balance/positions stream back the same way).
 * ========================================================================= */
(function () {
  'use strict';

  var C = window.COREX;
  var btn = document.getElementById('trade-btn');
  var panel = document.getElementById('trade-panel');
  if (!btn || !panel) return; // embed/widget page has no trading UI

  /* ------------------------------------------------------------------
   * Mobile placement — the sheet CSS (≤900px) turns this panel into a
   * position:fixed bottom sheet, but it lives inside the legend whose
   * glass backdrop-filter makes the legend its containing block: the
   * sheet's left/right/bottom then measure against the tiny legend box
   * and the panel renders off-screen above the viewport (invisible).
   * While the sheet breakpoint is active the panel therefore lives on
   * document.body — the same place the alerts sheet effectively sits —
   * where fixed means the viewport again. On desktop it moves back
   * beside the Trade button so the absolute anchored drop-down works.
   * ------------------------------------------------------------------ */
  var wrap = btn.closest ? btn.closest('.trade-wrap') : null;
  function placePanel() {
    var sheet = window.matchMedia && window.matchMedia('(max-width: 900px)').matches;
    if (sheet && panel.parentElement !== document.body) document.body.appendChild(panel);
    else if (!sheet && wrap && panel.parentElement !== wrap) wrap.appendChild(panel);
  }
  placePanel();
  window.addEventListener('resize', placePanel);

  /* ------------------------------------------------------------------
   * constants + state
   * ------------------------------------------------------------------ */
  var LS_ACCOUNTS = 'cx.trade.accounts';
  var LS_ACTIVE = 'cx.trade.active';
  var TYPE_LABEL = {
    'binance-spot': 'Binance Spot',
    'binance-futures': 'Binance Futures',
    'bybit': 'Bybit', 'okx': 'OKX', 'bitget': 'Bitget', 'mexc': 'MEXC',
    'mt5': 'MetaTrader 5'
  };
  /* MT5 broker presets — typical symbol suffixes (editable in the form) */
  var MT5_BROKERS = [
    { id: 'exness', label: 'Exness', suffix: 'm' },
    { id: 'vantage', label: 'Vantage', suffix: '' },
    { id: 'oanda', label: 'OANDA', suffix: '' },
    { id: '', label: 'Other broker', suffix: '' }
  ];
  function brokerLabel(id) {
    for (var i = 0; i < MT5_BROKERS.length; i++) if (MT5_BROKERS[i].id === id) return MT5_BROKERS[i].label;
    return 'MT5';
  }
  function exAdapter(a) {
    return a && a.type && C.exchanges ? C.exchanges[a.type] : null;
  }
  /* chart symbol → MT5-style market: EUR_USD→EURUSD, BTCUSDT→BTCUSD (+ broker suffix) */
  function mt5Market(cs, a) {
    var s = String(cs).toUpperCase().replace(/_/g, '');
    if (/USDT$/.test(s)) s = s.slice(0, -4) + 'USD';
    return s + (a && a.suffix ? String(a.suffix) : '');
  }
  /* normalized compare — strips separators so EUR_USD ≍ EURUSD ≍ EURUSD.m */
  function normSym(s) {
    return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  var BINANCE_MAP = {
    XAUUSD: 'PAXGUSDT', BTCUSD: 'BTCUSDT', ETHUSD: 'ETHUSDT',
    EURUSD: 'EURUSDT', GBPUSD: 'GBPUSDT'
  };

  var accounts = loadAccounts();
  var activeId = null;
  try { activeId = localStorage.getItem(LS_ACTIVE) || null; } catch (e) { /* ignore */ }
  if (!accounts.some(function (a) { return a.id === activeId; })) {
    activeId = accounts.length ? accounts[0].id : null;
  }

  /* ask the browser to keep this site's storage (accounts, keys, alerts,
     drawings) — lowers the chance of automatic eviction, never blocks */
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().then(function () {}, function () {});
  } catch (e) { /* ignore */ }

  var open = false;
  var view = 'main';            // main | add | setup
  var addType = 'binance-spot'; // add-account form state (survives re-renders)
  var addName = '';             // add-account name field state
  var addBroker = '';           // mt5 add-form broker preset
  var addSuffix = '';           // mt5 add-form symbol suffix
  var setupId = null;           // mt5 account being configured (setup view)
  var editId = null;            // account whose keys are being updated (add form in edit mode)
  var pollTimer = null;
  var busy = false;
  var armed = null;             // 'buy' | 'sell' awaiting confirm
  var armTimer = null;
  var logEntries = [];          // newest first (session log)
  var LS_LOG = 'cx.trade.log.v1';   // per-account closed-trade history (Stats)
  var LS_COPY = 'cx.trade.copy.v1'; // copy-trading ref/ticket map
  var riskMode = 'lots';        // sizing mode: lots | pct | usd
  var riskVal = '';
  var copySeen = {};            // leader>follower -> baseline tickets
  var copyBusy = false;
  var leaderSnap = {};          // leaderId -> last positions snapshot

  function loadAccounts() {
    try { return JSON.parse(localStorage.getItem(LS_ACCOUNTS) || '[]'); }
    catch (e) { return []; }
  }
  function persist() {
    try {
      localStorage.setItem(LS_ACCOUNTS, JSON.stringify(accounts));
      localStorage.setItem(LS_ACTIVE, activeId || '');
    } catch (e) { /* ignore */ }
  }
  function active() {
    for (var i = 0; i < accounts.length; i++) if (accounts[i].id === activeId) return accounts[i];
    /* self-heal: a stale/blank active pointer falls back to the first account */
    if (accounts.length) {
      activeId = accounts[0].id;
      try { localStorage.setItem(LS_ACTIVE, activeId); } catch (e) { /* ignore */ }
      return accounts[0];
    }
    return null;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function randHex(n) {
    var b = new Uint8Array(n);
    (window.crypto || window.msCrypto).getRandomValues(b);
    var s = '';
    for (var i = 0; i < b.length; i++) s += ('0' + b[i].toString(16)).slice(-2);
    return s;
  }
  function toast(msg, ms) {
    if (C.ui && C.ui.toast) C.ui.toast(msg, ms);
  }

  /* bridge URL resolved from this script's own location (works at / and /chart) */
  var BRIDGE = 'api/trade/bridge.php';
  try {
    var s = document.querySelector('script[src*="trade.js"]');
    if (s) BRIDGE = new URL('../api/trade/bridge.php', s.src).href;
  } catch (e) { /* keep relative fallback */ }

  /* ------------------------------------------------------------------
   * Binance client (browser-side signing)
   * ------------------------------------------------------------------ */
  function binanceBase(a) {
    var fut = a.type === 'binance-futures';
    /* demo + testnet both run on Binance's testnet domains: the old
       demo-api.binance.com / demo-fapi.binance.com hosts are region-blocked
       for many visitors ("Failed to fetch"), the testnet is reachable. */
    if (a.testnet || a.env === 'demo' || a.env === 'testnet') {
      return fut ? 'https://testnet.binancefuture.com' : 'https://testnet.binance.vision';
    }
    return fut ? 'https://fapi.binance.com' : 'https://api.binance.com';
  }

  function hmacHex(secret, msg) {
    var enc = new TextEncoder();
    return crypto.subtle.importKey('raw', enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']).then(function (key) {
        return crypto.subtle.sign('HMAC', key, enc.encode(msg));
      }).then(function (sig) {
        var v = new Uint8Array(sig), out = '';
        for (var i = 0; i < v.length; i++) out += ('0' + v[i].toString(16)).slice(-2);
        return out;
      });
  }

  var offsetCache = {};
  function timeOffset(a) {
    var b = binanceBase(a);
    if (offsetCache[b] !== undefined) return Promise.resolve(offsetCache[b]);
    var path = a.type === 'binance-futures' ? '/fapi/v1/time' : '/api/v3/time';
    return fetch(b + path).then(function (r) { return r.json(); }).then(function (j) {
      offsetCache[b] = (j.serverTime || Date.now()) - Date.now();
      setTimeout(function () { delete offsetCache[b]; }, 10 * 60 * 1000);
      return offsetCache[b];
    }).catch(function () { return (offsetCache[b] = 0); });
  }

  /* Human hints for Binance's most common signed-request error codes.
     The relay passes Binance's JSON body through, so the panel can say
     exactly WHY a key was rejected (401 alone would be a dead end). */
  var BINANCE_HINTS = {
    '-2014': 'API-key format invalid — re-paste the key exactly (testnet keys come from testnet.binance.vision, live keys from binance.com)',
    '-2015': 'Invalid API-key, IP or permissions — create the key on the matching portal (testnet.binance.vision for Demo/Testnet, binance.com for Real), enable the right permissions and remove IP restrictions',
    '-1022': 'Signature mismatch — reload the page and re-enter the secret',
    '-1021': 'Timestamp outside the receive window — your device clock is off; sync the system time and reload',
    '-2010': 'Order rejected by the exchange (often insufficient test funds for this size)',
    '-2019': 'Margin is insufficient — reduce the size or close positions',
  };
  function binanceHint(code) {
    var h = BINANCE_HINTS[String(code)];
    return h ? ' — ' + h : '';
  }
  /* codes that mean "the exchange rejected the credentials" — the panel
     backs off instead of hammering the API every 6 s on these */
  var BINANCE_AUTH_CODES = { '-2014': 1, '-2015': 1, '-1022': 1, '-1021': 1 };

  function breq(a, method, path, params) {
    return timeOffset(a).then(function (off) {
      var qs = new URLSearchParams();
      for (var k in params) {
        if (params[k] !== undefined && params[k] !== null) qs.set(k, String(params[k]));
      }
      qs.set('timestamp', String(Date.now() + off));
      qs.set('recvWindow', '8000');
      var q = qs.toString();
      return hmacHex(a.apiSecret, q).then(function (sig) {
        /* signed calls go STRAIGHT through the same-origin relay
           (exchanges.js opt.relayOnly): Binance sends no
           Access-Control-Allow-Headers for x-mbx-apikey on any host
           (real + testnet), so a direct browser call always dies in
           preflight first — trying it only spams the console with CORS
           errors on every poll cycle. The relay forwards the
           already-signed request server-side; the secret stays here. */
        return (C.exFetch || fetch)(binanceBase(a) + path + '?' + q + '&signature=' + sig, {
          method: method,
          headers: { 'X-MBX-APIKEY': a.apiKey },
          relayOnly: true
        });
      });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var e;
          if (j && j.msg) {
            e = new Error('Binance ' + (j.code !== undefined ? j.code + ': ' : '') +
              j.msg + binanceHint(j.code));
            if (j.code !== undefined && BINANCE_AUTH_CODES[String(j.code)]) e.auth = true;
          } else if (r.status === 401) {
            e = new Error('Binance rejected the credentials (HTTP 401) — the API key is invalid, expired, IP-restricted or the signature mismatches. Testnet keys come from testnet.binance.vision, live keys from binance.com — recreate the key and re-add the account.');
          } else if (r.status === 403) {
            e = new Error('Binance denied access (HTTP 403) — the key may be IP-restricted, revoked or region-locked.');
          } else {
            e = new Error('HTTP ' + r.status + (j && j.error ? ' — ' + j.error : ''));
          }
          if (r.status === 401 || r.status === 403) e.auth = true;
          throw e;
        }
        return j;
      });
    });
  }

  function bpub(a, path, params) {
    var qs = new URLSearchParams();
    for (var k in params) if (params[k] !== undefined) qs.set(k, String(params[k]));
    var q = qs.toString();
    return (C.exFetch || fetch)(binanceBase(a) + path + (q ? '?' + q : '')).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(j && j.msg ? j.msg : ('HTTP ' + r.status));
        return j;
      });
    });
  }

  var exCache = {};
  function marketInfo(a, mkt) {
    var key = binanceBase(a) + ':' + mkt;
    if (exCache[key]) return Promise.resolve(exCache[key]);
    var path = a.type === 'binance-futures' ? '/fapi/v1/exchangeInfo' : '/api/v3/exchangeInfo';
    return bpub(a, path, { symbol: mkt }).then(function (j) {
      var sym = j.symbols && j.symbols[0];
      if (!sym) throw new Error('Unknown market ' + mkt + ' on Binance');
      var info = { base: sym.baseAsset, quote: sym.quoteAsset, step: 0.00001, minQty: 0.00001, minNotional: 0, tick: 0.01 };
      (sym.filters || []).forEach(function (f) {
        if (f.filterType === 'PRICE_FILTER' && f.tickSize) info.tick = parseFloat(f.tickSize) || info.tick;
        if (f.filterType === 'LOT_SIZE' || f.filterType === 'MARKET_LOT_SIZE') {
          if (f.stepSize) info.step = Math.min(info.step, parseFloat(f.stepSize)) || info.step;
          if (f.minQty) info.minQty = parseFloat(f.minQty);
        }
        if ((f.filterType === 'NOTIONAL' || f.filterType === 'MIN_NOTIONAL') && f.minNotional) {
          info.minNotional = parseFloat(f.minNotional) || 0;
        }
      });
      exCache[key] = info;
      return info;
    });
  }

  function floorToStep(q, step) {
    if (!step || step <= 0) return q;
    var d = (String(step).split('.')[1] || '').length;
    return parseFloat((Math.floor(q / step + 1e-9) * step).toFixed(Math.min(d, 8)));
  }

  function roundToTick(v, tick) {
    if (!tick || tick <= 0) return v;
    var d = (String(tick).split('.')[1] || '').length;
    return parseFloat((Math.round(v / tick) * tick).toFixed(Math.min(d, 8)));
  }

  /* ------------------------------------------------------------------
   * helpers: current market + dynamic state
   * ------------------------------------------------------------------ */
  function chartSymbolId() {
    var sym = C.getSymbol(C.state.symbolId);
    return sym ? sym.id : 'XAUUSD';
  }
  function marketFor(a) {
    if (a && a.symbolOverride) {
      // MT5 broker symbols are case-sensitive (Exness "EURUSDm") — keep
      // the override as typed for MT5 accounts, uppercase only for
      // exchange feeds where symbols are canonical uppercase
      var ov = String(a.symbolOverride);
      return { mkt: (a.type === 'mt5') ? ov : ov.toUpperCase(), mapped: true };
    }
    var cs = chartSymbolId();
    if (a && a.type === 'mt5') return { mkt: mt5Market(cs, a), mapped: true };
    var ex = exAdapter(a);
    if (ex) return { mkt: ex.toMkt(cs), mapped: true };
    // ".P" chart ids are the perp VIEW of the same instrument — the spot
    // market map still applies to the bare code (BTCUSD.P → BTCUSDT)
    var bare = cs.replace(/\.P$/, '');
    if (BINANCE_MAP[cs] || BINANCE_MAP[bare]) return { mkt: BINANCE_MAP[cs] || BINANCE_MAP[bare], mapped: true };
    return { mkt: C.exHelpers ? C.exHelpers.usdtPerp(cs) : cs, mapped: false };
  }
  function curMarket() {
    var el = document.getElementById('trade-mkt');
    var a = active();
    var base = marketFor(a);
    var v = el && el.value.trim();
    if (!v) return base.mkt;
    // MT5 broker symbols are case-sensitive — Exness standard accounts use
    // the lowercase suffix "m" (EURUSDm) and the EA resolves symbols
    // verbatim, so MT5 inputs keep their case. Exchange markets are
    // canonical uppercase.
    return (a && a.type === 'mt5') ? v : v.toUpperCase();
  }
  function setMsg(text, kind) {
    var el = document.getElementById('trade-msg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'trade-msg' + (kind ? ' ' + kind : '');
  }
  function addLog(text, bad) {
    logEntries.unshift({ t: new Date(), text: text, bad: !!bad });
    if (logEntries.length > 30) logEntries.length = 30;
    renderLog();
  }
  function fmtMoney(v) {
    return (v === null || v === undefined || isNaN(v)) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  function fmtPrice(v) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    // decimals follow the ACTIVE instrument's pip/tick (same precision the
    // chart uses), with a magnitude fallback for exotic values
    var sym = C.getSymbol ? C.getSymbol(C.state.symbolId) : null;
    var d = C.pricePrecision
      ? C.pricePrecision(sym, v)
      : (Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 10 ? 3 : 5);
    return Number(v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  /* per-account persisted closed-trade history (Stats view) */
  function logStore() {
    try { return JSON.parse(localStorage.getItem(LS_LOG) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveLogStore(s) {
    try { localStorage.setItem(LS_LOG, JSON.stringify(s)); } catch (e) { /* ignore */ }
  }
  function recordLog(a, entry) {
    if (!a || !a.id) return;
    entry.t = entry.t || new Date().toISOString();
    var s = logStore();
    var arr = s[a.id] || [];
    arr.unshift(entry);
    if (arr.length > 300) arr.length = 300;
    s[a.id] = arr;
    saveLogStore(s);
  }
  function livePrice() {
    var q = C.state.quotes[chartSymbolId()];
    return q && q.price ? q.price : 0;
  }
  /* approximate $ value of a 1.0 price move per 1.0 lot (MT5 sizing)
     — real values vary per broker symbol; this is a close estimate */
  function contractPerLot(sym, price) {
    sym = String(sym || '').toUpperCase();
    if (sym.indexOf('XAU') === 0) return 100;
    if (sym.indexOf('XAG') === 0) return 5000;
    if (sym.indexOf('XPT') === 0 || sym.indexOf('XPD') === 0) return 100;
    if (sym.indexOf('OIL') === 0 || sym.indexOf('WTI') === 0 || sym.indexOf('BRENT') === 0 || sym.indexOf('NGAS') === 0) return 1000;
    if (sym.indexOf('JPY') > 0) return 100000 / (price > 0 ? price : 150);
    return 100000; // FX default (1 standard lot)
  }

  /* ------------------------------------------------------------------
   * rendering
   * ------------------------------------------------------------------ */
  function render() {
    var a = active();
    var h = '';
    h += '<div class="trade-head">' +
      '<div class="trade-title"><svg viewBox="0 0 24 24" width="15" height="15"><path d="M7 17V7m0 10l-3.2-3.2M7 17l3.2-3.2M17 7v10m0-10l-3.2 3.2M17 7l3.2 3.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>Trade</div>' +
      '<a class="trade-help" href="/docs/trading-guide.html" target="_blank" rel="noopener" title="Tutorial — how to add &amp; manage accounts" aria-label="Tutorial: how to add and manage accounts">' +
      '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5v-13A2.5 2.5 0 0 1 6.5 3z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></a>' +
      '<button class="icon-btn" data-act="close" title="Close trading panel" type="button">' +
      '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></div>';
    h += '<div class="trade-body">';
    if (view === 'add') h += renderAdd(a);
    else if (view === 'setup') h += renderSetup();
    else if (view === 'stats') h += renderStats(a);
    else h += renderMain(a);
    h += '</div>';
    panel.innerHTML = h;
    if (view === 'setup') testBridge();
    if (view === 'stats') requestAnimationFrame(drawCurve);
    renderButtons();
    drawPositionLines();
  }

  function acctBar(a) {
    var opts = accounts.map(function (x) {
      return '<option value="' + esc(x.id) + '"' + (x.id === activeId ? ' selected' : '') + '>' + esc(x.label) + '</option>';
    }).join('');
    return '<div class="trade-row">' +
      (accounts.length
        ? '<select id="trade-acct-sel" class="trade-acct-sel" aria-label="Trading account">' + opts + '</select>'
        : '<span class="trade-tag">No accounts yet</span>') +
      '<button class="btn-primary" data-act="open-add" type="button" title="Add an account">+ Add</button>' +
      (a ? '<button class="icon-btn" data-act="del-acct" data-id="' + esc(a.id) + '" title="Remove this account" type="button">' +
        '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>' : '') +
      '</div>';
  }

  function renderMain(a) {
    var h = acctBar(a);
    if (!a) {
      h += '<div class="trade-empty">Connect Binance, Bybit, OKX, Bitget, MEXC<br>or a MetaTrader 5 broker (Exness · Vantage · OANDA)<br>to place market orders from this chart.<br><br>' +
        '<button class="btn-primary" data-act="open-add" type="button">+ Add account</button>' +
        '<a class="trade-help-link trade-empty-link" href="/docs/trading-guide.html" target="_blank" rel="noopener">Tutorial — how to add &amp; manage accounts</a>' +
        '<a class="trade-help-link trade-empty-link" href="/docs/security.html" target="_blank" rel="noopener">Security — where your keys live</a></div>';
      h += renderLogHtml();
      h += '<div class="trade-row trade-io">' +
        '<button class="btn-ghost trade-io-btn" data-act="restore" type="button">Restore backup</button>' +
        '<input id="trade-import" type="file" accept=".json,application/json" hidden /></div>';
      return h;
    }
    var mkt = marketFor(a);
    h += '<div id="trade-acct-info" class="trade-card"><span class="trade-msg">Loading account…</span></div>';

    h += '<div class="trade-row">' +
      '<input id="trade-mkt" class="trade-acct-sel" type="text" value="' + esc(mkt.mkt) + '" ' +
      'aria-label="Market" spellcheck="false" autocomplete="off" />' +
      '<span class="trade-tag' + (mkt.mapped ? '' : ' warn') + '" id="trade-mkt-tag">' +
      (mkt.mapped ? esc(mkt.mkt) : 'type market') + '</span></div>';
    if (!mkt.mapped && a.type !== 'mt5') {
      h += '<div class="trade-msg">No Binance market for ' + esc(chartSymbolId()) + ' — type one above (e.g. SOLUSDT).</div>';
    }

    var exA = exAdapter(a);
    var unit = a.type === 'mt5' ? 'lots' : (exA && exA.unit ? exA.unit : 'qty');
    h += '<div class="trade-row trade-qty-wrap">' +
      '<button class="icon-btn trade-step" data-act="minus" type="button">−</button>' +
      '<input id="trade-qty" class="trade-qty" type="number" inputmode="decimal" min="0" step="any" ' +
      'value="' + (a.type === 'mt5' ? '0.10' : '0.01') + '" aria-label="Order size" />' +
      '<button class="icon-btn trade-step" data-act="plus" type="button">+</button>' +
      '<span class="trade-tag">' + unit + '</span></div>';

    if (a.type !== 'binance-spot' && (!exA || exA.sltp)) {
      h += '<div class="trade-stp">' +
        '<label class="trade-stp-field">Stop loss<input id="trade-sl" type="number" inputmode="decimal" min="0" step="any" placeholder="None" /></label>' +
        '<label class="trade-stp-field">Take profit<input id="trade-tp" type="number" inputmode="decimal" min="0" step="any" placeholder="None" /></label>' +
        '</div>';
      h += '<div class="trade-msg">Optional SL / TP price — leave empty for none.' +
        (a.type === 'mt5' ? ' Sent with the order.' : ' Attached to the entry as close-position stop orders.') + '</div>';
      h += '<div class="trade-row trade-risk">' +
        '<select id="trade-risk-mode" class="trade-risk-mode" aria-label="Position sizing mode">' +
        '<option value="lots"' + (riskMode === 'lots' ? ' selected' : '') + '>Lots</option>' +
        '<option value="pct"' + (riskMode === 'pct' ? ' selected' : '') + '>% Balance</option>' +
        '<option value="usd"' + (riskMode === 'usd' ? ' selected' : '') + '>$ Risk</option></select>' +
        '<input id="trade-risk" class="trade-risk-in" type="number" inputmode="decimal" min="0" step="any" placeholder="% of balance" value="' + esc(riskVal) + '"' + (riskMode === 'lots' ? ' hidden' : '') + ' />' +
        '<span class="trade-tag" id="trade-risk-hint">set SL to size</span></div>';
    } else if (exA && !exA.sltp) {
      h += '<div class="trade-msg">' + esc(exA.label) + ' market orders cannot attach SL / TP — leave the fields empty and manage trigger orders in the ' + esc(exA.label) + ' app.</div>';
    }
    h += '<div class="trade-side-btns">' +
      '<button id="trade-buy" class="trade-buy" data-act="buy" type="button">Buy</button>' +
      '<button id="trade-sell" class="trade-sell" data-act="sell" type="button">Sell</button></div>';

    h += '<div id="trade-msg" class="trade-msg">Market order. The button asks for a confirm tap first.</div>';
    h += '<div id="trade-positions"></div>';
    h += copyHtml(a);
    h += renderLogHtml();
    h += '<div class="trade-row trade-io">' +
      '<button class="btn-ghost trade-io-btn" data-act="stats" type="button">Stats</button>' +
      '<button class="btn-ghost trade-io-btn" data-act="backup" type="button" title="Backup — accounts, settings, watchlist, layout, indicators, alerts">Backup</button>' +
      '<button class="btn-ghost trade-io-btn" data-act="restore" type="button">Restore</button>' +
      '<input id="trade-import" type="file" accept=".json,application/json" hidden /></div>';
    return h;
  }

  function renderAdd(a) {
    var type = addType;
    var editing = null;
    if (editId) {
      for (var ei = 0; ei < accounts.length; ei++) if (accounts[ei].id === editId) editing = accounts[ei];
      if (!editing || editing.type === 'mt5') { editId = null; editing = null; }
      else type = addType = editing.type;
    }
    var ex = type && C.exchanges ? C.exchanges[type] : null;
    var h = acctBar(a);
    h += '<button class="btn-ghost trade-back" data-act="back" type="button">← Back</button>';
    if (editId && editing) {
      h += '<div class="trade-msg">Updating keys for <b>' + esc(editing.label) + '</b> — stored key is <b>' +
        esc(keyFp(editing.apiKey)) + '</b>. Saving replaces the key &amp; secret; the account keeps its settings.</div>';
    }
    h += '<div class="trade-form">';
    h += '<label>Account type<select id="trade-add-type">' +
      '<optgroup label="Crypto exchanges — keys signed in-browser">' +
      '<option value="binance-spot"' + (type === 'binance-spot' ? ' selected' : '') + '>Binance Spot</option>' +
      '<option value="binance-futures"' + (type === 'binance-futures' ? ' selected' : '') + '>Binance Futures</option>' +
      '<option value="bybit"' + (type === 'bybit' ? ' selected' : '') + '>Bybit — USDT perpetuals</option>' +
      '<option value="okx"' + (type === 'okx' ? ' selected' : '') + '>OKX — USDT swaps</option>' +
      '<option value="bitget"' + (type === 'bitget' ? ' selected' : '') + '>Bitget — USDT-M futures</option>' +
      '<option value="mexc"' + (type === 'mexc' ? ' selected' : '') + '>MEXC — futures</option>' +
      '</optgroup>' +
      '<optgroup label="CFD brokers — via bridge EA">' +
      '<option value="mt5"' + (type === 'mt5' ? ' selected' : '') + '>MetaTrader 5 — Exness / Vantage / OANDA…</option>' +
      '</optgroup>' +
      '</select></label>';
    h += '<label>Name<input id="trade-add-name" type="text" maxlength="40" placeholder="My account" value="' +
      esc(editing ? editing.label : addName) + '" /></label>';

    if (type === 'mt5') {
      h += '<label>Broker<select id="trade-add-broker">';
      for (var bi = 0; bi < MT5_BROKERS.length; bi++) {
        var mb = MT5_BROKERS[bi];
        h += '<option value="' + esc(mb.id) + '"' + (addBroker === mb.id ? ' selected' : '') + '>' + esc(mb.label) + '</option>';
      }
      h += '</select></label>';
      h += '<label>Symbol suffix<input id="trade-add-suffix" type="text" maxlength="6" spellcheck="false" autocomplete="off" placeholder="e.g. m → EURUSDm" value="' + esc(addSuffix) + '" /></label>';
      h += '<div class="trade-msg">Brokers name markets differently — Exness standard accounts use the suffix <b>m</b> (EURUSDm), Vantage and OANDA usually none. Chart symbols are converted automatically: XAU_USD → XAUUSD' + esc(addSuffix || '') + ', BTCUSDT → BTCUSD' + esc(addSuffix || '') + '.</div>';
      h += '<div class="trade-msg">A unique access key is generated for this account. After saving you will get the three values to paste into the bridge EA inside your MT5 terminal.</div>';
    } else {
      var exl = ex ? ex.label : 'Binance';
      h += '<label>API key<input id="trade-add-key" type="text" spellcheck="false" autocomplete="off" placeholder="' + esc(exl) + ' API key" /></label>';
      h += '<label>API secret<input id="trade-add-secret" type="password" spellcheck="false" autocomplete="off" placeholder="' + esc(exl) + ' API secret" /></label>';
      if (ex && ex.needsPass) {
        h += '<label>Passphrase<input id="trade-add-pass" type="password" spellcheck="false" autocomplete="off" placeholder="API passphrase you set on ' + esc(exl) + '" /></label>';
      }
      if (type === 'binance-spot' || type === 'binance-futures') {
        h += '<label>Environment<select id="trade-add-env">' +
          '<option value="real">Real — live funds on binance.com</option>' +
          '<option value="testnet">Demo / Testnet — testnet.binance.vision keys</option>' +
          '</select></label>';
      } else if (ex && ex.demoOpt) {
        var chk = 'Use ' + esc(ex.label) + (type === 'bybit' ? ' testnet' : ' demo trading') + ' (practice funds)';
        h += '<label class="trade-check"><input id="trade-add-demo" type="checkbox" /> ' + chk + '</label>';
      }
      h += '<div class="trade-msg">' + (ex ? esc(ex.keysHint) :
        'Real keys: binance.com — Profile ▸ API Management. Demo/testnet keys: create them free at testnet.binance.vision (spot) / testnet.binancefuture.com (futures) — see the trading guide.') + '</div>';
      h += '<div class="trade-msg">Keys are stored only in this browser and requests are signed locally. Enable trading on the key; keep withdrawals disabled. <a class="trade-help-link" href="/docs/security.html" target="_blank" rel="noopener">How your data is protected</a></div>';
    }
    h += '<button class="btn-primary" data-act="save-add" type="button">' + (editId ? 'Update keys' : 'Save account') + '</button>';
    h += '</div>';
    return h;
  }

  function renderSetup() {
    var a = null;
    for (var i = 0; i < accounts.length; i++) if (accounts[i].id === setupId) a = accounts[i];
    if (!a) return renderMain(active());
    var url = BRIDGE;
    try { url = new URL(BRIDGE, location.href).href; } catch (e) { /* relative ok */ }
    var h = '<div class="trade-title" style="margin-bottom:2px">Bridge setup — ' + esc(a.label) + '</div>';
    h += '<div class="trade-msg">Step-by-step guide: <a class="trade-help-link" href="/docs/trading-guide.html" target="_blank" rel="noopener">MT5 bridge + EA setup tutorial</a></div>';
    h += '<div class="trade-msg">Install <b>api/trade/mt5-bridge-ea.mq5</b> in your MT5 terminal (MQL5\\Experts, compile in MetaEditor), allow this site under Tools&nbsp;▸&nbsp;Options&nbsp;▸&nbsp;Expert Advisors ▸ Allow WebRequest, then attach the EA to any chart with these inputs:</div>';
    h += '<div class="trade-form">' +
      // community build: the EA polls THIS deployment's own bridge — the
      // official site prefills its hosted bridge-relay worker here instead
      setupRow('BridgeURL', url) +
      setupRow('AccountID', a.id) +
      setupRow('AccessKey', a.key) +
      '</div>';
    h += '<div id="trade-bridge-test" class="trade-msg">Testing bridge&#8230;</div>';
    h += '<div class="trade-msg">Keep the terminal running — the account turns Online here within a few seconds. Orders you send while it is offline stay queued.</div>';
    h += '<button class="btn-primary" data-act="done-setup" type="button">Done</button>';
    return h;
  }
  function setupRow(label, value) {
    return '<label>' + esc(label) +
      '<span class="trade-setup-code"><span>' + esc(value) + '</span>' +
      '<button class="icon-btn" data-act="copy" data-copy="' + esc(value) + '" title="Copy" type="button">' +
      '<svg viewBox="0 0 24 24" width="13" height="13"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5 15V5a1 1 0 011-1h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>' +
      '</span></label>';
  }

  /* copy-trading section — shown for MT5 accounts when 2+ MT5 accounts exist */
  function copyHtml(a) {
    var m5 = [];
    for (var i = 0; i < accounts.length; i++) if (accounts[i].type === 'mt5') m5.push(accounts[i]);
    if (!a || a.type !== 'mt5' || m5.length < 2) return '';
    var opts = '<option value="">Off — not copying</option>';
    for (var j = 0; j < m5.length; j++) {
      var l = m5[j];
      if (l.id === a.id) continue;
      opts += '<option value="' + esc(l.id) + '"' + (a.copyFrom === l.id ? ' selected' : '') + '>' + esc(l.label) + '</option>';
    }
    var leader = acctById(a.copyFrom);
    var msg = a.copyFrom
      ? 'Copying <b>' + esc(leader ? leader.label : '?') + '</b> — opens &amp; closes mirror onto this account at lots × ' + esc(a.copyMult || 1) + '. Same symbol names required. Works while this page is open.'
      : 'Optional: mirror another MT5 account\u2019s opens &amp; closes onto this one. Lots scale by the multiplier; results appear in the log and Stats.';
    return '<div class="trade-copy"><div class="panel-title" style="font-size:11px;margin-bottom:4px">Copy trades <span class="trade-tag">experimental</span></div>' +
      '<div class="trade-row"><select id="trade-copy-leader" class="trade-acct-sel" aria-label="Copy leader account">' + opts + '</select>' +
      '<input id="trade-copy-mult" class="trade-risk-in" type="number" step="0.1" min="0.01" max="100" value="' + esc(a.copyMult || 1) + '" aria-label="Lot multiplier" /></div>' +
      '<div class="trade-msg">' + msg + '</div></div>';
  }

  /* ------------------------------------------------------------------
   * Stats view — win rate / P/L / equity curve from closed trades
   * ------------------------------------------------------------------ */
  function statCell(label, value, cls) {
    return '<div class="stat-cell"><span>' + esc(label) + '</span><b' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(value) + '</b></div>';
  }
  function renderStats(a) {
    var h = '<button class="btn-ghost trade-back" data-act="back" type="button">← Back</button>';
    if (!a) { h += '<div class="trade-msg">No account selected.</div>'; return h; }
    h += '<div class="trade-title" style="margin:4px 0 6px">Performance — ' + esc(a.label) + '</div>';
    var arr = logStore()[a.id] || [];
    var closed = arr.filter(function (e) { return e && e.kind === 'close' && typeof e.pnl === 'number'; });
    if (!closed.length) {
      h += '<div class="trade-msg">No closed trades recorded yet. Close a position (or let SL / TP run) and each result lands here — win rate, total P/L, per-symbol breakdown and an equity curve build up over time.<br><br>History is kept per account in this browser and survives reloads. MT5 results need EA v1.13+.</div>';
      return h;
    }
    var wins = 0, losses = 0, sum = 0, best = null, worst = null;
    for (var i = 0; i < closed.length; i++) {
      var p = closed[i].pnl;
      sum += p;
      if (p >= 0) wins++; else losses++;
      if (!best || p > best.pnl) best = closed[i];
      if (!worst || p < worst.pnl) worst = closed[i];
    }
    var wr = (wins + losses) ? (wins / (wins + losses) * 100) : 0;
    h += '<div class="stat-grid">' +
      statCell('Closed trades', String(wins + losses)) +
      statCell('Win rate', wr.toFixed(0) + '%') +
      statCell('Wins / losses', wins + ' / ' + losses) +
      statCell('Total P/L', (sum >= 0 ? '+' : '') + sum.toFixed(2), sum >= 0 ? 'up' : 'down') +
      statCell('Best trade', (best.pnl >= 0 ? '+' : '') + best.pnl.toFixed(2), best.pnl >= 0 ? 'up' : 'down') +
      statCell('Worst trade', (worst.pnl >= 0 ? '+' : '') + worst.pnl.toFixed(2), worst.pnl >= 0 ? 'up' : 'down') +
      '</div>';
    h += '<div class="panel-title" style="font-size:11px;margin:10px 0 4px">Equity curve (closed P/L)</div>' +
      '<canvas id="trade-curve" class="trade-curve" width="252" height="64"></canvas>';
    var bySym = {};
    for (var k = 0; k < closed.length; k++) {
      var key = closed[k].sym || 'Other';
      if (!bySym[key]) bySym[key] = { n: 0, p: 0 };
      bySym[key].n++;
      bySym[key].p += closed[k].pnl;
    }
    var keys = Object.keys(bySym).sort(function (x, y) { return bySym[y].p - bySym[x].p; }).slice(0, 8);
    if (keys.length) {
      var rows = keys.map(function (key2) {
        var v = bySym[key2];
        return '<div class="trade-list-row"><span>' + esc(key2) + ' · ' + v.n + ' closed</span>' +
          '<b style="color:' + (v.p >= 0 ? 'var(--up)' : 'var(--down)') + '">' + (v.p >= 0 ? '+' : '') + v.p.toFixed(2) + '</b></div>';
      }).join('');
      h += '<div class="panel-title" style="font-size:11px;margin:10px 0 4px">By symbol</div><div class="trade-list">' + rows + '</div>';
    }
    return h;
  }
  function drawCurve() {
    var cv = document.getElementById('trade-curve');
    if (!cv || !cv.getContext) return;
    var a = active();
    if (!a) return;
    var arr = logStore()[a.id] || [];
    var closed = arr.filter(function (e) { return e && e.kind === 'close' && typeof e.pnl === 'number'; }).slice().reverse();
    var ctx = cv.getContext('2d');
    var W = cv.width, H = cv.height, pad = 4;
    ctx.clearRect(0, 0, W, H);
    var css = getComputedStyle(document.documentElement);
    var upCol = (css.getPropertyValue('--up') || '#089981').trim();
    var downCol = (css.getPropertyValue('--down') || '#f23645').trim();
    var gridCol = (css.getPropertyValue('--border') || '#e3e6ee').trim();
    if (closed.length < 2) {
      ctx.fillStyle = (css.getPropertyValue('--text-2') || '#6b7280').trim();
      ctx.font = '10px sans-serif';
      ctx.fillText('Need 2+ closed trades for a curve', 8, H / 2 + 3);
      return;
    }
    var cum = 0, vals = closed.map(function (e) { cum += e.pnl; return cum; });
    var mn = Math.min(0, vals[0]), mx = Math.max(0, vals[vals.length - 1]);
    for (var i = 0; i < vals.length; i++) { if (vals[i] < mn) mn = vals[i]; if (vals[i] > mx) mx = vals[i]; }
    if (mx === mn) mx = mn + 1;
    function x(i) { return pad + (W - 2 * pad) * (i / (vals.length - 1)); }
    function y(v) { return pad + (H - 2 * pad) * (1 - (v - mn) / (mx - mn)); }
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(pad, y(0)); ctx.lineTo(W - pad, y(0)); ctx.stroke();
    ctx.setLineDash([]);
    var lastUp = vals[vals.length - 1] >= 0;
    ctx.strokeStyle = lastUp ? upCol : downCol;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(x(0), y(vals[0]));
    for (var j = 1; j < vals.length; j++) ctx.lineTo(x(j), y(vals[j]));
    ctx.stroke();
    ctx.fillStyle = lastUp ? upCol : downCol;
    ctx.font = '10px sans-serif';
    var ly = y(vals[vals.length - 1]) - 4;
    if (ly < pad + 9) ly = pad + 9;
    ctx.fillText((lastUp ? '+' : '') + vals[vals.length - 1].toFixed(2), W - 46, ly);
  }

  function renderButtons() {
    var b = document.getElementById('trade-buy');
    var s = document.getElementById('trade-sell');
    if (b) b.textContent = armed === 'buy' ? 'Tap to confirm' : 'Buy';
    if (s) s.textContent = armed === 'sell' ? 'Tap to confirm' : 'Sell';
    if (b) b.classList.toggle('armed', armed === 'buy');
    if (s) s.classList.toggle('armed', armed === 'sell');
  }

  /* Bridge self-test shown in the MT5 setup view (ping action). */
  function testBridge() {
    var box = document.getElementById('trade-bridge-test');
    if (!box) return;
    box.textContent = 'Testing bridge\u2026';
    box.style.color = '';
    fetch(BRIDGE, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'ping' })
    }).then(function (r) {
      return r.text().then(function (t) { return { status: r.status, text: t }; });
    }).then(function (r) {
      var j = null;
      try { j = JSON.parse(r.text); } catch (e) { /* not JSON */ }
      if (j && j.ok) {
        box.innerHTML = 'Bridge reachable \u2014 <b>' + esc(j.bridge || 'CoreX MT5 bridge') + '</b>' +
          (j.version ? ' v' + esc(String(j.version)) : '') +
          '. If the account still shows \u201cWaiting for EA\u201d, check the EA\u2019s Experts log inside MT5 (Toolbox \u2192 Experts).';
        box.style.color = 'var(--up)';
      } else if (j && j.error) {
        box.textContent = 'Bridge answered with an error \u2014 ' + j.error;
        box.style.color = 'var(--down)';
      } else {
        box.textContent = 'Bridge did not answer with JSON' + (r.status ? ' (HTTP ' + r.status + ')' : '') +
          ' \u2014 a host protection page is likely intercepting API requests. The EA cannot work through it; deploy tools/cloudflare-worker/mt5-bridge-worker.js and use its URL as the EA\u2019s BridgeURL.';
        box.style.color = 'var(--down)';
      }
    }).catch(function (e) {
      box.textContent = 'Bridge unreachable \u2014 ' + (e && e.message ? e.message : 'network error') +
        '. Make sure api/trade/bridge.php is uploaded and PHP runs at that address.';
      box.style.color = 'var(--down)';
    });
  }

  function renderLogHtml() {
    if (!logEntries.length) return '';
    var rows = logEntries.slice(0, 12).map(function (l) {
      return '<div>' + l.t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' — ' + esc(l.text) + '</div>';
    }).join('');
    return '<div class="trade-log">' + rows + '</div>';
  }
  function renderLog() {
    var el = document.querySelector('#trade-panel .trade-log');
    if (el) { el.outerHTML = renderLogHtml(); return; }
    if (!logEntries.length) return;
    var body = document.querySelector('#trade-panel .trade-body');
    if (body) body.insertAdjacentHTML('beforeend', renderLogHtml());
  }

  /* ------------------------------------------------------------------
   * dynamic account info (polled)
   * ------------------------------------------------------------------ */
  /* The Bridge EA (v1.12+) reports the account's trading-permission flags
     with every poll; translate them into human hints instead of silent
     order rejects. flags: mode 0=demo/2=real, acct/expert/term/mql 1=allowed */
  function mt5FlagWarnings(fl) {
    if (!fl || typeof fl !== 'object') return [];
    var w = [];
    if (fl.acct === 0) w.push('trading is disabled on this account by the broker');
    if (fl.expert === 0) w.push('EA / expert trading is not allowed for this account (broker setting)');
    if (fl.term === 0) w.push('the AutoTrading button in the MT5 toolbar is OFF');
    if (fl.mql === 0) w.push('"Allow Algo Trading" is unticked for this EA (Common tab of the EA dialog)');
    return w;
  }

  /* keyFp — short non-secret fingerprint of a stored API key. Bybit (and
     others) answer a rejected credential with an EMPTY body, so the #1
     question a user cannot answer is “is the panel even using my NEW
     key?” — showing first4…last4 makes a stale stored key obvious. */
  function keyFp(k) {
    var s = String(k || '');
    if (s.length <= 8) return '····' + s.slice(-4);
    return s.slice(0, 4) + '…' + s.slice(-4);
  }

  function infoHtml(a) {
    var st = a._st || {};
    var dot = '<span class="trade-dot' + (st.online ? ' on' : '') + '"></span>';
    var line = dot + ' <b>' + esc(TYPE_LABEL[a.type] || a.type) + '</b>' +
      (a.testnet ? ' <span class="trade-tag">TESTNET</span>' : '') +
      (a.env === 'demo' ? ' <span class="trade-tag">DEMO</span>' : '') +
      (a.demo ? ' <span class="trade-tag">DEMO</span>' : '');
    if (a.type === 'mt5') {
      if (a.broker) line += ' <span class="trade-tag">' + esc(brokerLabel(a.broker)) + '</span>';
      line += ' <span class="trade-tag' + (st.online ? '' : ' warn') + '">' + (st.online ? 'Online' : (st.last_seen_ago ? 'Offline ' + st.last_seen_ago + 's' : 'Waiting for EA')) + '</span>';
      if (st.flags && st.flags.mode === 0) line += ' <span class="trade-tag">DEMO</span>';
      if (st.broker) line += '<br><span style="color:var(--text-2)">' + esc(st.broker) + (st.login ? ' · #' + esc(st.login) : '') + '</span>';
      line += '<br>Balance <b>' + fmtMoney(st.balance) + '</b> · Equity <b>' + fmtMoney(st.equity) + '</b>' +
        (st.queued ? ' · queued ' + st.queued : '');
      var warns = mt5FlagWarnings(st.flags);
      if (warns.length) line += '<br><span style="color:var(--down)">Trading blocked — ' + esc(warns.join('; ')) + '</span>';
    } else {
      line += '<br>Wallet <b>' + fmtMoney(st.usdt) + ' ' + (a.type === 'binance-futures' ? 'USDT-M' : 'USDT') + '</b>' +
        (st.avail !== undefined ? ' · Available <b>' + fmtMoney(st.avail) + '</b>' : '');
      if (a.apiKey) line += '<br><span style="color:var(--text-2)">Key <b>' + esc(keyFp(a.apiKey)) + '</b>' +
        ' stored in this browser</span>';
    }
    if (a._err) line += '<br><span style="color:var(--down)">' + esc(a._err) + '</span>';
    if (a._err && a.type !== 'mt5' && a.apiKey) {
      line += ' <button class="btn-ghost trade-retry" data-act="edit-keys" data-id="' + esc(a.id) + '" type="button" title="Replace the stored API key / secret">Update keys</button>';
    }
    if (a._backoffUntil && Date.now() < a._backoffUntil) {
      var left = Math.max(1, Math.round((a._backoffUntil - Date.now()) / 1000));
      line += '<br><span style="color:var(--text-2)">Polling paused — retrying in ' + left + 's</span> ' +
        '<button class="btn-ghost trade-retry" data-act="retry-acct" type="button">Retry now</button>';
    }
    return '<div class="trade-acct-line">' + line + '</div>';
  }

  function positionsHtml(a) {
    var st = a._st || {};
    var list;
    var title;
    if (a.type === 'mt5') { list = st.positions || []; title = 'Open positions'; }
    else if (a.type === 'binance-spot') { list = (st.balances || []).filter(function (b) { return b.asset !== 'USDT'; }); title = 'Balances'; }
    else { list = a._positions || []; title = 'Open positions'; }
    if (!list.length) return '';
    var rows = list.slice(0, 8).map(function (p) {
      if (a.type === 'binance-spot') {
        return '<div class="trade-list-row"><span>' + esc(p.asset) + '</span><b>' + fmtMoney(p.total) + '</b></div>';
      }
      var cls = p.profit >= 0 ? 'var(--up)' : 'var(--down)';
      var spec = a.type === 'mt5' ? ('mt5:' + p.ticket)
        : (a.type === 'binance-futures' ? ('fut:' + p.symbol + ':' + p.type + ':' + p.vol)
          : ('ex:' + a.type + ':' + p.symbol + ':' + p.type + ':' + p.vol + (p.posId ? ':' + p.posId : '')));
      return '<div class="trade-list-row"><span><b>' + esc(p.symbol) + '</b> ' +
        (p.type === 'buy' ? '<span style="color:var(--up)">LONG</span>' : '<span style="color:var(--down)">SHORT</span>') +
        ' ' + fmtMoney(p.vol) + ' @ ' + fmtPrice(p.open) + '</span>' +
        '<span class="trade-pos-right"><b style="color:' + cls + '">' + fmtMoney(p.profit) + '</b>' +
        '<button class="icon-btn trade-close" data-act="close-pos" data-close="' + esc(spec) + '" title="Close position at market" type="button">' +
        '<svg viewBox="0 0 24 24" width="12" height="12"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button></span></div>';
    }).join('');
    return '<div class="panel-title" style="font-size:11px;margin-bottom:4px">' + title + '</div>' +
      '<div class="trade-list">' + rows + '</div>';
  }

  function refreshAccount() {
    var a = active();
    if (!a || !open || view !== 'main') return Promise.resolve();
    /* auth backoff: after repeated credential rejections stop hammering the
       exchange every 6 s — endless 401 console spam made an invalid key
       look like a network/code bug. During the pause keep the account line
       (countdown + Retry) current but do not send any request. */
    if (a._backoffUntil) {
      if (Date.now() < a._backoffUntil) {
        var boxB = document.getElementById('trade-acct-info');
        if (boxB) boxB.innerHTML = infoHtml(a);
        return Promise.resolve();
      }
      a._backoffUntil = 0;
    }
    var pr;
    if (a.type === 'mt5') {
      pr = bridgePost({ action: 'status', id: a.id, key: a.key })
        .then(function (j) {
          if (!j.ok) throw new Error(j.error || 'bridge error');
          var seen = a._seen || null;
          (j.results || []).forEach(function (r) {
            if (!r || !r.ref) return;
            if (seen && seen.indexOf(r.ref) < 0) {
              var pd = (a._pending || {})[r.ref];
              if (pd) delete a._pending[r.ref];
              if (r.ok) {
                var pnlTxt = (pd && pd.kind === 'close' && typeof r.profit === 'number')
                  ? ' — P/L ' + (r.profit >= 0 ? '+' : '') + fmtMoney(r.profit) : '';
                addLog((pd && pd.kind === 'close'
                  ? 'Closed ticket ' + (r.ticket || pd.ticket || '?')
                  : 'Executed ' + r.ref + ' — ticket ' + (r.ticket || '?') + (r.price ? ' @ ' + fmtPrice(r.price) : '')) + pnlTxt);
                if (pd && pd.kind === 'close' && typeof r.profit === 'number') {
                  recordLog(a, { kind: 'close', sym: pd.sym, pnl: r.profit, text: 'Close ' + (pd.sym || '') });
                } else if (pd && pd.kind === 'order') {
                  recordLog(a, { kind: 'order', sym: pd.sym, side: pd.side, vol: pd.vol, text: (pd.side || '') + ' ' + (pd.vol || '') + ' ' + (pd.sym || '') });
                }
              } else {
                addLog('Failed ' + r.ref + ' — ' + (r.error || 'error'), true);
              }
            }
          });
          a._seen = (j.results || []).map(function (r) { return r.ref; });
          a._st = j;
          a._err = '';
        });
    } else if (a.type === 'binance-spot') {
      pr = breq(a, 'GET', '/api/v3/account', {}).then(function (acc) {
        var balances = (acc.balances || []).map(function (b) {
          return { asset: b.asset, total: parseFloat(b.free) + parseFloat(b.locked) };
        }).filter(function (b) { return b.total > 0; })
          .sort(function (x, y) { return y.total - x.total; });
        var usdt = balances.filter(function (b) { return b.asset === 'USDT'; })[0];
        a._st = { online: true, usdt: usdt ? usdt.total : 0, balances: balances };
        a._positions = [];
        a._err = '';
      });
    } else if (a.type === 'binance-futures') {
      pr = breq(a, 'GET', '/fapi/v2/account', {}).then(function (acc) {
        return breq(a, 'GET', '/fapi/v2/positionRisk', {}).then(function (risk) {
          a._st = {
            online: true,
            usdt: parseFloat(acc.totalWalletBalance),
            avail: parseFloat(acc.availableBalance)
          };
          a._positions = (risk || []).filter(function (p) { return parseFloat(p.positionAmt) !== 0; })
            .map(function (p) {
              return {
                symbol: p.symbol,
                type: parseFloat(p.positionAmt) > 0 ? 'buy' : 'sell',
                vol: Math.abs(parseFloat(p.positionAmt)),
                open: parseFloat(p.entryPrice),
                profit: parseFloat(p.unRealizedProfit)
              };
            });
          a._err = '';
        });
      });
    } else {
      var exR = exAdapter(a);
      pr = Promise.resolve().then(function () {
        if (!exR) throw new Error('Unknown account type ' + a.type);
        return exR.balance(a);
      }).then(function (bal) {
        a._st = bal;
        a._err = '';
        return exR.positions(a).catch(function () { return []; });
      }).then(function (plist) {
        a._positions = plist || [];
      });
    }
    return pr.then(function () {
      a._err = '';
      a._authFails = 0;
    }).catch(function (e) {
      a._err = e.message;
      if (e && e.auth) {
        a._authFails = (a._authFails || 0) + 1;
        if (a._authFails >= 3) {
          a._backoffUntil = Date.now() + 300000; /* pause 5 min */
          addLog((TYPE_LABEL[a.type] || a.type) + ': authentication failed — polling paused for 5 minutes. Fix the key, then press Retry now.', true);
        }
      } else {
        a._authFails = 0;
      }
    }).then(function () {
      var box = document.getElementById('trade-acct-info');
      if (box) box.innerHTML = infoHtml(a);
      var pos = document.getElementById('trade-positions');
      if (pos) pos.innerHTML = positionsHtml(a);
      drawPositionLines();
    });
  }

  /* ------------------------------------------------------------------
   * actions
   * ------------------------------------------------------------------ */
  function disarm() {
    armed = null;
    clearTimeout(armTimer);
    renderButtons();
  }
  function arm(side) {
    if (busy) return;
    if (armed === side) { disarm(); execute(side); return; }
    armed = side;
    clearTimeout(armTimer);
    armTimer = setTimeout(disarm, 3500);
    renderButtons();
    setMsg('Tap ' + side.toUpperCase() + ' again within 3.5s to send the market order.', '');
  }

  function execute(side) {
    var a = active();
    if (!a || busy) return;
    var mkt = curMarket();
    var qty = parseFloat((document.getElementById('trade-qty') || {}).value);
    var slEl = document.getElementById('trade-sl');
    var tpEl = document.getElementById('trade-tp');
    var sl = slEl && slEl.value.trim() !== '' ? parseFloat(slEl.value) : 0;
    var tp = tpEl && tpEl.value.trim() !== '' ? parseFloat(tpEl.value) : 0;
    if (slEl && slEl.value.trim() !== '' && !(sl > 0)) { setMsg('Stop loss must be a price above 0.', 'err'); return; }
    if (tpEl && tpEl.value.trim() !== '' && !(tp > 0)) { setMsg('Take profit must be a price above 0.', 'err'); return; }
    if (!(qty > 0)) { setMsg('Enter an order size above 0.', 'err'); return; }
    busy = true;
    setMsg('Sending ' + side.toUpperCase() + ' ' + qty + ' ' + mkt + (sl > 0 || tp > 0 ? ' + SL/TP' : '') + ' …', '');
    var pr;
    if (a.type === 'mt5') {
      pr = fetch(BRIDGE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'order', id: a.id, key: a.key, side: side, symbol: mkt, lots: qty, sl: sl, tp: tp })
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (!j.ok) throw new Error(j.error || 'bridge error');
        a._pending = a._pending || {};
        a._pending[j.ref] = { kind: 'order', sym: mkt, side: side, vol: qty, t: Date.now() };
        var off = a._st && !a._st.online ? ' — terminal offline, it will run on the next poll' : '';
        var stp = (sl > 0 || tp > 0) ? ' with SL/TP' : '';
        setMsg('Queued for your MT5 terminal (ref ' + j.ref + ')' + stp + off, 'ok');
        addLog(side.toUpperCase() + ' ' + qty + ' ' + mkt + (stp ? ' +SL/TP' : '') + ' queued (ref ' + j.ref + ')');
      });
    } else if (a.type === 'binance-spot' || a.type === 'binance-futures') {
      pr = marketInfo(a, mkt).then(function (info) {
        var q = floorToStep(qty, info.step);
        if (q < info.minQty) throw new Error('Minimum size is ' + info.minQty + ' ' + mkt);
        return bpub(a, a.type === 'binance-futures' ? '/fapi/v1/ticker/price' : '/api/v3/ticker/price', { symbol: mkt })
          .then(function (tick) {
            var px = parseFloat(tick.price) || 0;
            if (px > 0 && info.minNotional && px * q < info.minNotional) {
              throw new Error('Minimum order value ' + info.minNotional + ' ' + info.quote + ' (need ~' +
                (info.minNotional / px).toFixed(6) + ' ' + mkt + ')');
            }
            return breq(a, 'POST', a.type === 'binance-futures' ? '/fapi/v1/order' : '/api/v3/order', {
              symbol: mkt, side: side.toUpperCase(), type: 'MARKET', quantity: String(q)
            }).then(function (res) {
              var opp = side === 'buy' ? 'SELL' : 'BUY';
              var jobs = [];
              if (a.type === 'binance-futures') {
                if (sl > 0) jobs.push(breq(a, 'POST', '/fapi/v1/order', {
                  symbol: mkt, side: opp, type: 'STOP_MARKET',
                  stopPrice: String(roundToTick(sl, info.tick)), closePosition: 'true', workingType: 'MARK_PRICE'
                }));
                if (tp > 0) jobs.push(breq(a, 'POST', '/fapi/v1/order', {
                  symbol: mkt, side: opp, type: 'TAKE_PROFIT_MARKET',
                  stopPrice: String(roundToTick(tp, info.tick)), closePosition: 'true', workingType: 'MARK_PRICE'
                }));
              }
              var okMsg = (side === 'buy' ? 'Bought ' : 'Sold ') + q + ' ' + mkt + ' at market — order ' + (res.orderId || res.clientOrderId || 'ok');
              recordLog(a, { kind: 'order', sym: mkt, side: side.toLowerCase(), vol: q, text: side + ' ' + q + ' ' + mkt });
              if (!jobs.length) {
                setMsg(okMsg, 'ok');
                addLog(side.toUpperCase() + ' ' + q + ' ' + mkt + ' @ market — id ' + (res.orderId || '?'));
                return null;
              }
              return Promise.all(jobs).then(function () {
                setMsg(okMsg + ' + SL/TP attached', 'ok');
                addLog(side.toUpperCase() + ' ' + q + ' ' + mkt + ' + SL/TP — id ' + (res.orderId || '?'));
              });
            });
          });
      });
    } else {
      var exo = exAdapter(a);
      pr = Promise.resolve().then(function () {
        if (!exo) throw new Error('Unknown account type ' + a.type);
        if ((sl > 0 || tp > 0) && !exo.sltp) throw new Error(exo.label + ' market orders cannot attach SL/TP — clear the fields.');
        return exo.marketInfo(a, mkt);
      }).then(function (info) {
        var q = C.exHelpers.floorToStep(qty, info.step);
        if (q < info.minQty) throw new Error('Minimum size is ' + info.minQty + ' ' + mkt);
        return exo.order(a, side, mkt, q, sl, tp, info).then(function (res) {
          var okMsg = (side === 'buy' ? 'Bought ' : 'Sold ') + q + ' ' + mkt + ' at market — order ' + (res.orderId || 'ok');
          recordLog(a, { kind: 'order', sym: mkt, side: side.toLowerCase(), vol: q, text: side + ' ' + q + ' ' + mkt });
          setMsg(okMsg, 'ok');
          addLog(side.toUpperCase() + ' ' + q + ' ' + mkt + (sl > 0 || tp > 0 ? ' + SL/TP' : '') + ' — id ' + (res.orderId || '?'));
        });
      });
    }
    pr.catch(function (e) {
      setMsg('Failed: ' + e.message, 'err');
      addLog(side.toUpperCase() + ' ' + mkt + ' failed — ' + e.message, true);
    }).then(function () {
      busy = false;
      refreshAccount();
    });
  }

  function closePosition(spec) {
    var a = active();
    if (!a || busy || !spec) return;
    var parts = String(spec).split(':');
    busy = true;
    if (parts[0] === 'mt5') {
      var ticket = parts[1];
      setMsg('Requesting close of ticket ' + ticket + ' …', '');
      fetch(BRIDGE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'close', id: a.id, key: a.key, ticket: ticket })
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (!j.ok) throw new Error(j.error || 'bridge error');
        var sym = '';
        ((a._st && a._st.positions) || []).forEach(function (p) { if (String(p.ticket) === String(ticket)) sym = p.symbol; });
        a._pending = a._pending || {};
        a._pending[j.ref] = { kind: 'close', sym: sym, ticket: ticket, t: Date.now() };
        var off = a._st && !a._st.online ? ' — terminal offline, it will run on the next poll' : '';
        setMsg('Close queued for ticket ' + ticket + ' (ref ' + j.ref + ')' + off, 'ok');
        addLog('CLOSE ticket ' + ticket + ' queued (ref ' + j.ref + ')');
      }).catch(function (e) {
        setMsg('Failed: ' + e.message, 'err');
        addLog('CLOSE ticket ' + ticket + ' failed — ' + e.message, true);
      }).then(function () { busy = false; refreshAccount(); });
    } else if (parts[0] === 'fut' && parts.length === 4) {
      var mkt = parts[1], ptype = parts[2], vol = parseFloat(parts[3]);
      var opp = ptype === 'buy' ? 'SELL' : 'BUY';
      var openPx = 0;
      (a._positions || []).forEach(function (p) { if (p.symbol === mkt && p.type === ptype) openPx = p.open; });
      setMsg('Closing ' + mkt + ' ' + ptype + ' position …', '');
      breq(a, 'POST', '/fapi/v1/order', {
        symbol: mkt, side: opp, type: 'MARKET', quantity: String(vol), reduceOnly: 'true'
      }).then(function (res) {
        setMsg('Closed ' + mkt + ' ' + ptype + ' ' + vol + ' — order ' + (res.orderId || 'ok'), 'ok');
        var exitPx = parseFloat(res.avgPrice) || 0;
        if (openPx > 0 && exitPx > 0) {
          var pnl = (ptype === 'buy' ? exitPx - openPx : openPx - exitPx) * vol;
          addLog('CLOSE ' + mkt + ' ' + vol + ' — P/L ' + (pnl >= 0 ? '+' : '') + pnl.toFixed(2));
          recordLog(a, { kind: 'close', sym: mkt, pnl: pnl, text: 'Close ' + mkt });
        } else {
          addLog('CLOSE ' + mkt + ' ' + vol + ' — id ' + (res.orderId || '?'));
        }
      }).catch(function (e) {
        setMsg('Failed: ' + e.message, 'err');
        addLog('CLOSE ' + mkt + ' failed — ' + e.message, true);
      }).then(function () { busy = false; refreshAccount(); });
    } else if (parts[0] === 'ex' && parts.length >= 5) {
      var extype = parts[1], xmkt = parts[2], xptype = parts[3], xvol = parseFloat(parts[4]);
      var xpos = parts[5] || '';
      var exo2 = C.exchanges ? C.exchanges[extype] : null;
      if (!exo2 || a.type !== extype) {
        setMsg('This position belongs to a different account type.', 'err');
        busy = false;
        return;
      }
      var openPx = 0;
      (a._positions || []).forEach(function (p) { if (p.symbol === xmkt && p.type === xptype) openPx = p.open; });
      setMsg('Closing ' + xmkt + ' ' + xptype + ' position …', '');
      exo2.close(a, xmkt, xptype, xvol, xpos, null).then(function (res) {
        return exo2.ticker(xmkt).then(function (exitPx) {
          setMsg('Closed ' + xmkt + ' ' + xptype + ' ' + xvol + ' — order ' + (res.orderId || 'ok'), 'ok');
          if (openPx > 0 && exitPx > 0) {
            var pnl = (xptype === 'buy' ? exitPx - openPx : openPx - exitPx) * xvol;
            addLog('CLOSE ' + xmkt + ' ' + xvol + ' — P/L ≈ ' + (pnl >= 0 ? '+' : '') + pnl.toFixed(2));
            recordLog(a, { kind: 'close', sym: xmkt, pnl: pnl, text: 'Close ' + xmkt });
          } else {
            addLog('CLOSE ' + xmkt + ' ' + xvol + ' — id ' + (res.orderId || '?'));
          }
        });
      }).catch(function (e) {
        setMsg('Failed: ' + e.message, 'err');
        addLog('CLOSE ' + xmkt + ' failed — ' + e.message, true);
      }).then(function () { busy = false; refreshAccount(); });
    } else {
      busy = false;
    }
  }

  function saveAdd() {
    var typeEl = document.getElementById('trade-add-type');
    var nameEl = document.getElementById('trade-add-name');
    var type = typeEl ? typeEl.value : 'binance-spot';
    var ex = C.exchanges ? C.exchanges[type] : null;
    var name = addName || (nameEl && nameEl.value.trim()) ||
      (TYPE_LABEL[type] + (type === 'mt5' && addBroker ? ' · ' + brokerLabel(addBroker) : ''));
    addName = '';
    if (type === 'mt5') {
      var acct = { id: 'mt5-' + randHex(4), type: 'mt5', label: name, key: randHex(24) };
      if (addBroker) acct.broker = addBroker;
      var sfx = String(addSuffix || '').trim().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 6);
      if (sfx) acct.suffix = sfx;
      accounts.push(acct);
      activeId = acct.id;
      setupId = acct.id;
      view = 'setup';
      persist();
      render();
      return;
    }
    var key = (document.getElementById('trade-add-key') || {}).value || '';
    var secret = (document.getElementById('trade-add-secret') || {}).value || '';
    var pass = (document.getElementById('trade-add-pass') || {}).value || '';
    var demo = !!(document.getElementById('trade-add-demo') || {}).checked;
    var envEl = document.getElementById('trade-add-env');
    var env = envEl ? envEl.value : '';
    if (key.trim().length < 16 || secret.trim().length < 16) {
      setMsg('Enter a valid ' + (ex ? ex.label : 'Binance') + ' API key and secret.', 'err');
      return;
    }
    if (ex && ex.needsPass && !pass.trim()) {
      setMsg('Enter the API passphrase you set for ' + ex.label + '.', 'err');
      return;
    }
    var acct2 = {
      id: type + '-' + randHex(4), type: type, label: name,
      apiKey: key.trim(), apiSecret: secret.trim()
    };
    if (ex) {
      if (pass.trim()) acct2.passphrase = pass.trim().slice(0, 64);
      if (demo && ex.demoOpt) acct2.demo = true;
    } else if (env === 'demo') {
      acct2.env = 'demo';
    } else if (env === 'testnet') {
      acct2.env = 'testnet';
      acct2.testnet = true;
    } else {
      acct2.testnet = demo;
    }
    if (editId) {
      var ed = null;
      for (var ei2 = 0; ei2 < accounts.length; ei2++) if (accounts[ei2].id === editId) ed = accounts[ei2];
      if (ed && ed.type === type) {
        ed.apiKey = key.trim();
        ed.apiSecret = secret.trim();
        if (pass.trim()) ed.passphrase = pass.trim().slice(0, 64); else delete ed.passphrase;
        if (type === 'binance-spot' || type === 'binance-futures') {
          if (env === 'testnet') { ed.env = 'testnet'; ed.testnet = true; }
          else if (env === 'demo') { ed.env = 'demo'; delete ed.testnet; }
          else { delete ed.env; ed.testnet = demo; }
        } else if (ex && ex.demoOpt) {
          if (demo) ed.demo = true; else delete ed.demo;
        }
        var nm2 = nameEl ? nameEl.value.trim() : '';
        if (nm2) ed.label = nm2;
        ed._err = ''; ed._authFails = 0; ed._backoffUntil = 0;
        activeId = ed.id;
        persist();
        editId = null;
        view = 'main';
        render();
        refreshAccount();
        toast('Keys updated — ' + ed.label);
        return;
      }
      editId = null; /* account vanished or type switched — fall through to a fresh add */
    }
    accounts.push(acct2);
    activeId = acct2.id;
    view = 'main';
    persist();
    render();
    toast(name + ' connected');
    refreshAccount();
  }

  function removeAccount(id) {
    var a = active();
    if (!a || a.id !== id) return;
    if (!confirm('Remove "' + a.label + '" from the trading panel?')) return;
    accounts = accounts.filter(function (x) { return x.id !== id; });
    activeId = accounts.length ? accounts[0].id : null;
    persist();
    view = 'main';
    render();
    toast('Account removed');
  }

  function qtyStep(dir) {
    var el = document.getElementById('trade-qty');
    if (!el) return;
    var a = active();
    var v = parseFloat(el.value) || 0;
    var step;
    if (a && a.type === 'mt5') step = 0.01;
    else step = v >= 1000 ? 1 : v >= 100 ? 0.1 : v >= 1 ? 0.01 : 0.001;
    v = Math.max(0, +(v + dir * step).toFixed(8));
    el.value = String(v);
  }

  function toggleSymEdit() {
    var a = active();
    if (!a) return;
    if (a.symbolOverride) delete a.symbolOverride;
    else {
      var v = prompt('Trade this market instead of the chart symbol?', marketFor(a).mkt);
      if (v === null) return;
      if (v.trim()) a.symbolOverride = v.trim(); // case kept — MT5 symbols are case-sensitive
    }
    persist();
    render();
  }

  function copyText(text) {
    try {
      navigator.clipboard.writeText(text).then(function () { toast('Copied'); }, function () { toast('Copy failed'); });
    } catch (e) { toast('Copy failed'); }
  }

  /* ------------------------------------------------------------------
   * backup / restore (localStorage safety net)
   * ------------------------------------------------------------------ */
  /* every app-owned localStorage key (settings, watchlist, layout,
   * indicators, custom symbols, alerts, drawings, presets…) so the
   * backup file restores the whole terminal, not just accounts. */
  function backupKeys() {
    var keys = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (/^(corex|corexdark)_[a-z0-9_]+$/.test(k) || /^cx\./.test(k)) keys[k] = localStorage.getItem(k);
      }
    } catch (e) { /* ignore */ }
    return keys;
  }

  function backupAccounts() {
    try {
      var data = {
        app: 'CoreX Terminal', kind: 'corex-full-backup', v: 2,
        exported: new Date().toISOString(),
        active: activeId,
        accounts: accounts,
        data: backupKeys()
      };
      var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var aEl = document.createElement('a');
      aEl.href = url;
      aEl.download = 'corex-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(aEl);
      aEl.click();
      aEl.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
      toast('Full backup downloaded — accounts, watchlist, layout, indicators, alerts (contains keys)');
    } catch (e) { toast('Backup failed'); }
  }

  function restoreFull(j) {
    var n = 0;
    for (var k in j.data) n++;
    var nAcc = Array.isArray(j.accounts) ? j.accounts.length : 0;
    if (!confirm('Restore full backup?\n\n' + n + ' saved setting(s) — watchlist, layout, indicators, custom symbols, alerts…\n+ ' + nAcc + ' trading account(s).\n\nCurrent settings on this device are replaced and the terminal reloads.')) return;
    try {
      for (var key in j.data) {
        if (!/^(corex|corexdark)_[a-z0-9_]+$/.test(key) && !/^cx\./.test(key)) continue;
        var v = j.data[key];
        if (typeof v === 'string') localStorage.setItem(key, v);
        else if (v === null) localStorage.removeItem(key);
      }
    } catch (e) { toast('Restore failed (storage)'); return; }
    if (nAcc) {
      var clean = [];
      for (var i = 0; i < j.accounts.length; i++) {
        var x = j.accounts[i];
        if (x && x.id && x.type) clean.push(x);
      }
      if (clean.length) {
        try { localStorage.setItem(LS_ACCOUNTS, JSON.stringify(clean)); } catch (e2) { /* quota */ }
        if (j.active) { try { localStorage.setItem(LS_ACTIVE, String(j.active)); } catch (e3) { /* ignore */ } }
      }
    }
    toast('Backup restored — reloading…');
    setTimeout(function () { location.reload(); }, 700);
  }

  function importAccounts(file) {
    var rd = new FileReader();
    rd.onload = function () {
      var j = null;
      try { j = JSON.parse(String(rd.result || '')); } catch (e) { /* not json */ }
      if (j && j.kind === 'corex-full-backup' && j.data && typeof j.data === 'object') {
        restoreFull(j);
        return;
      }
      var list = j && Array.isArray(j.accounts) ? j.accounts : (Array.isArray(j) ? j : null);
      if (!list) { toast('Not a valid backup file'); return; }
      var clean = [];
      for (var i = 0; i < list.length; i++) {
        var x = list[i];
        if (!x || !x.id || !x.type || TYPE_LABEL[x.type] === undefined) continue;
        var acc = {
          id: String(x.id).slice(0, 48),
          type: x.type,
          label: String(x.label || TYPE_LABEL[x.type]).slice(0, 40)
        };
        if (x.type === 'mt5') {
          if (!x.key || String(x.key).length < 16) continue;
          acc.key = String(x.key);
          if (x.broker) acc.broker = String(x.broker).slice(0, 16);
          if (x.suffix) acc.suffix = String(x.suffix).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 6);
        } else {
          if (!x.apiKey || !x.apiSecret) continue;
          acc.apiKey = String(x.apiKey).slice(0, 128);
          acc.apiSecret = String(x.apiSecret).slice(0, 128);
          if (x.type === 'binance-spot' || x.type === 'binance-futures') {
            acc.testnet = !!x.testnet;
            if (x.env === 'demo' || x.env === 'testnet') acc.env = x.env;
          }
          if (x.passphrase) acc.passphrase = String(x.passphrase).slice(0, 64);
          if (x.demo) acc.demo = true;
        }
        if (x.symbolOverride) acc.symbolOverride = String(x.symbolOverride).slice(0, 24);
        clean.push(acc);
      }
      if (!clean.length) { toast('No valid accounts in the file'); return; }
      if (!confirm('Restore ' + clean.length + ' account(s) from the backup? Existing accounts with the same ID are replaced.')) return;
      var merged = accounts.slice();
      for (var k = 0; k < clean.length; k++) {
        var found = false;
        for (var m = 0; m < merged.length; m++) {
          if (merged[m].id === clean[k].id) { merged[m] = clean[k]; found = true; break; }
        }
        if (!found) merged.push(clean[k]);
      }
      accounts = merged;
      activeId = (j && j.active && accounts.some(function (x) { return x.id === j.active; }))
        ? j.active : accounts[0].id;
      persist();
      view = 'main';
      render();
      refreshAccount();
      toast('Restored ' + clean.length + ' account(s)');
    };
    rd.readAsText(file);
  }

  /* ------------------------------------------------------------------
   * on-chart position lines: Entry (solid — long green / short red) and
   * SL / TP (dashed) with live PnL in the entry title. Drawn for the
   * active account's positions matching the chart symbol.
   * ------------------------------------------------------------------ */
  function posMatchesChart(a, posSym) {
    var cs = chartSymbolId().toUpperCase();
    posSym = String(posSym || '').toUpperCase();
    if (!posSym) return false;
    var ex = exAdapter(a);
    if (ex) {
      var fm = normSym(ex.fromMkt(posSym)), cc = normSym(cs);
      return fm === cc || (fm && fm.indexOf(cc) === 0) || (cc && cc.indexOf(fm) === 0);
    }
    if (a.type === 'binance-futures') {
      var bare = cs.replace(/\.P$/, ''); // perp chart id ↔ futures position symbol
      for (var k in BINANCE_MAP) if (BINANCE_MAP[k] === posSym) return k === cs || k === bare;
      return posSym === cs || posSym === bare;
    }
    // MT5: tolerate broker variants (XAUUSD.m, EURUSD-pro, EUR_USD) — normalized prefix match
    var pn = normSym(posSym), cn = normSym(cs);
    return pn === cn || (pn && pn.indexOf(cn) === 0) || (cn && cn.indexOf(pn) === 0);
  }
  function drawPositionLines() {
    var api = C.chartApi;
    if (!api || !api.setPositionLines) return;
    var a = active();
    var list = [];
    if (a && a._st) {
      var positions = a.type === 'mt5' ? (a._st.positions || [])
        : (a.type === 'binance-spot' ? [] : (a._positions || []));
      for (var i = 0; i < positions.length; i++) {
        var p = positions[i];
        if (!posMatchesChart(a, p.symbol)) continue;
        var isLong = p.type === 'buy';
        var col = isLong ? '#089981' : '#f23645';
        var title = (isLong ? 'LONG ' : 'SHORT ') + fmtMoney(p.vol) + ' @ ' + fmtPrice(p.open) +
          (typeof p.profit === 'number' ? '   ' + (p.profit >= 0 ? '+' : '') + fmtMoney(p.profit) : '');
        list.push({ price: p.open, color: col, width: 1, style: 0, axis: true, title: title });
        if (a.type === 'mt5') {
          if (p.sl > 0) list.push({ price: p.sl, color: '#f23645', width: 1, style: 2, axis: true, title: 'SL' });
          if (p.tp > 0) list.push({ price: p.tp, color: '#089981', width: 1, style: 2, axis: true, title: 'TP' });
        }
      }
    }
    api.setPositionLines(list);
  }
  C.on('charttype-changed', function () { drawPositionLines(); });

  /* ------------------------------------------------------------------
   * risk-based position sizing: fills the qty field from the SL distance
   * ------------------------------------------------------------------ */
  function computeRisk() {
    var a = active();
    var hint = document.getElementById('trade-risk-hint');
    var qtyEl = document.getElementById('trade-qty');
    var slEl = document.getElementById('trade-sl');
    if (!a || !qtyEl) return;
    var setHint = function (t) { if (hint) hint.textContent = t; };
    if (riskMode === 'lots') { setHint('manual'); return; }
    var v = parseFloat(riskVal);
    if (!(v > 0)) { setHint('amount?'); return; }
    var bal = a._st ? (a.type === 'mt5'
      ? ((a._st.equity != null ? a._st.equity : a._st.balance) || 0)
      : (a._st.usdt || 0)) : 0;
    if (!(bal > 0)) { setHint('balance…'); return; }
    var price = livePrice();
    if (!(price > 0)) { setHint('no price'); return; }
    var sl = slEl ? parseFloat(slEl.value) : 0;
    if (!(sl > 0)) { setHint('set SL'); return; }
    var dist = Math.abs(price - sl);
    if (!(dist > 0)) { setHint('SL = price'); return; }
    var amt = riskMode === 'pct' ? bal * v / 100 : v;
    if (a.type === 'mt5') {
      var lots = amt / (dist * contractPerLot(curMarket(), price));
      lots = Math.max(0.01, Math.floor(lots * 100) / 100);
      qtyEl.value = String(lots);
      setHint('≈ ' + lots + ' lots (est)');
    } else {
      var q = amt / dist;
      q = Math.max(0.000001, Math.floor(q * 1e6) / 1e6);
      qtyEl.value = String(q);
      setHint('≈ ' + q + ' qty');
    }
  }

  /* ------------------------------------------------------------------
   * copy trading (experimental): mirror a leader MT5 account's opens &
   * closes onto follower accounts, lots scaled by a multiplier. Runs on
   * a 7s cycle while the page is open; diffs leader position snapshots.
   * ------------------------------------------------------------------ */
  function copyMap() {
    try { return JSON.parse(localStorage.getItem(LS_COPY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveCopyMap(m) {
    try { localStorage.setItem(LS_COPY, JSON.stringify(m)); } catch (e) { /* ignore */ }
  }
  function statusFetch(acct) {
    // POST (JSON body) instead of GET: keeps the 96-bit access key out of
    // server/proxy access logs on every 6-second poll. The bridge reads
    // action/id/key from the JSON body as well as the query string.
    return bridgePost({ action: 'status', id: acct.id, key: acct.key });
  }
  function bridgePost(payload) {
    return fetch(BRIDGE, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) { return r.json(); });
  }
  function acctById(id) {
    for (var i = 0; i < accounts.length; i++) if (accounts[i].id === id) return accounts[i];
    return null;
  }
  function copyTick() {
    if (copyBusy) return;
    var follows = [];
    for (var i = 0; i < accounts.length; i++) {
      var f = accounts[i];
      if (f.type === 'mt5' && f.copyFrom && acctById(f.copyFrom)) follows.push(f);
    }
    if (!follows.length) return;
    copyBusy = true;
    var leaderIds = [];
    follows.forEach(function (f) { if (leaderIds.indexOf(f.copyFrom) < 0) leaderIds.push(f.copyFrom); });
    Promise.all(leaderIds.map(function (lid) {
      var l = acctById(lid);
      return l ? statusFetch(l).catch(function () { return null; }) : Promise.resolve(null);
    })).then(function (snaps) {
      leaderIds.forEach(function (lid, i) {
        if (snaps[i] && snaps[i].ok) leaderSnap[lid] = snaps[i].positions || [];
      });
      return Promise.all(follows.map(function (f) {
        return processFollower(f).catch(function () { /* retry next tick */ });
      }));
    }).then(function () { copyBusy = false; })
      .catch(function () { copyBusy = false; });
  }
  function processFollower(f) {
    var lp = leaderSnap[f.copyFrom];
    if (!lp) return Promise.resolve();
    var mult = parseFloat(f.copyMult) || 1;
    if (mult <= 0) mult = 1;
    return statusFetch(f).then(function (fs) {
      if (!fs || !fs.ok) return;
      var cm = copyMap();
      // match copy results (open + close reports) for this follower
      (fs.results || []).forEach(function (r) {
        if (!r || !r.ref) return;
        for (var key in cm) {
          var m = cm[key];
          if (!m || m.fid !== f.id || m.ref !== r.ref) continue;
          if (m.close) {
            if (r.ok) {
              if (typeof r.profit === 'number') {
                recordLog(f, { kind: 'close', sym: m.sym, pnl: r.profit, text: 'Copied close ' + (m.sym || '') });
              }
              addLog('Copy: closed ' + (m.sym || 'position') + ' on ' + f.label + (typeof r.profit === 'number' ? ' — P/L ' + (r.profit >= 0 ? '+' : '') + fmtMoney(r.profit) : ''));
            } else {
              addLog('Copy close failed on ' + f.label + ' — ' + (r.error || 'error'), true);
            }
            delete cm[key];
            saveCopyMap(cm);
          } else if (r.ok && r.ticket && !m.fticket) {
            m.fticket = r.ticket;
            m.ts = Date.now();
            saveCopyMap(cm);
            addLog('Copy: opened ' + (m.side || '') + ' ' + (m.sym || '') + ' on ' + f.label + ' — ticket ' + r.ticket);
          } else if (!r.ok && !m.fticket) {
            addLog('Copy order failed on ' + f.label + ' — ' + (r.error || 'error'), true);
            delete cm[key];
            saveCopyMap(cm);
          }
        }
      });
      // diff the leader snapshot against the previous one
      var sk = f.copyFrom + '>' + f.id;
      var prev = copySeen[sk];
      copySeen[sk] = lp.map(function (p) { return { ticket: p.ticket }; });
      if (!prev) return; // first look: baseline only — never copy pre-existing positions
      var chain = Promise.resolve();
      lp.forEach(function (p) {
        var existed = prev.some(function (q) { return q.ticket === p.ticket; });
        var key = f.copyFrom + ':' + p.ticket;
        if (existed || cm[key]) return;
        cm[key] = { fid: f.id, ref: '', side: p.type, sym: p.symbol, vol: p.vol, ts: Date.now() };
        saveCopyMap(cm);
        chain = chain.then(function () {
          return bridgePost({
            action: 'order', id: f.id, key: f.key, side: p.type, symbol: p.symbol,
            lots: Math.max(0.01, Math.round(p.vol * mult * 100) / 100),
            sl: p.sl || 0, tp: p.tp || 0
          }).then(function (j) {
            var cm2 = copyMap();
            if (!j.ok) {
              delete cm2[key];
              saveCopyMap(cm2);
              addLog('Copy order rejected for ' + f.label + ' — ' + (j.error || 'error'), true);
            } else if (j.ref && cm2[key]) {
              // the EA reports execution back with the SERVER's ref — store it
              cm2[key].ref = j.ref;
              saveCopyMap(cm2);
            }
          });
        });
      });
      prev.forEach(function (q) {
        var gone = !lp.some(function (p) { return p.ticket === q.ticket; });
        if (!gone) return;
        var key = f.copyFrom + ':' + q.ticket;
        var m = cm[key];
        if (!m) return;
        if (!m.fticket) {
          if (Date.now() - (m.ts || 0) > 120000) { delete cm[key]; saveCopyMap(cm); }
          return;
        }
        delete cm[key];
        saveCopyMap(cm);
        var fticket = m.fticket, fsym = m.sym;
        chain = chain.then(function () {
          return bridgePost({ action: 'close', id: f.id, key: f.key, ticket: fticket }).then(function (j) {
            if (j && j.ok) {
              var cm3 = copyMap();
              cm3[key + ':c'] = { fid: f.id, ref: j.ref, close: true, sym: fsym, ts: Date.now() };
              saveCopyMap(cm3);
            }
          });
        });
      });
      return chain;
    });
  }
  setInterval(copyTick, 7000);
  setTimeout(copyTick, 3000);

  /* ------------------------------------------------------------------
   * events + lifecycle
   * ------------------------------------------------------------------ */
  panel.addEventListener('click', function (e) {
    var t = e.target.closest('[data-act]');
    if (!t) return;
    switch (t.getAttribute('data-act')) {
      case 'close': setOpen(false); break;
      case 'open-add': editId = null; view = 'add'; render(); break;
      case 'back': editId = null; view = 'main'; render(); refreshAccount(); break;
      case 'save-add': saveAdd(); break;
      case 'done-setup': view = 'main'; render(); refreshAccount(); break;
      case 'del-acct': removeAccount(t.getAttribute('data-id')); break;
      case 'minus': qtyStep(-1); break;
      case 'plus': qtyStep(1); break;
      case 'buy': arm('buy'); break;
      case 'sell': arm('sell'); break;
      case 'copy': copyText(t.getAttribute('data-copy')); break;
      case 'close-pos': closePosition(t.getAttribute('data-close')); break;
      case 'retry-acct': {
        var ra = active();
        if (ra) { ra._backoffUntil = 0; ra._authFails = 0; ra._err = ''; }
        disarm();
        render();
        refreshAccount();
        break;
      }
      case 'edit-keys': {
        editId = t.getAttribute('data-id') || null;
        view = 'add';
        render();
        break;
      }
      case 'stats': view = 'stats'; render(); break;
      case 'backup': backupAccounts(); break;
      case 'restore': { var fi = document.getElementById('trade-import'); if (fi) fi.click(); break; }
      default: break;
    }
  });

  panel.addEventListener('change', function (e) {
    if (e.target.id === 'trade-acct-sel') {
      activeId = e.target.value;
      persist();
      disarm();
      view = 'main';
      render();
      refreshAccount();
    } else if (e.target.id === 'trade-add-type') {
      addType = e.target.value;
      render();
    } else if (e.target.id === 'trade-add-broker') {
      addBroker = e.target.value;
      var mb = null;
      for (var bi = 0; bi < MT5_BROKERS.length; bi++) if (MT5_BROKERS[bi].id === addBroker) mb = MT5_BROKERS[bi];
      if (mb) {
        addSuffix = mb.suffix;
        var se = document.getElementById('trade-add-suffix');
        if (se) se.value = addSuffix;
      }
    } else if (e.target.id === 'trade-risk-mode') {
      riskMode = e.target.value;
      var inp = document.getElementById('trade-risk');
      if (inp) {
        inp.hidden = riskMode === 'lots';
        inp.placeholder = riskMode === 'pct' ? '% of balance' : 'Amount $';
      }
      computeRisk();
    } else if (e.target.id === 'trade-copy-leader') {
      var a2 = active();
      if (a2) {
        if (e.target.value) {
          a2.copyFrom = e.target.value;
          addLog('Copy ON — mirroring ' + ((acctById(e.target.value) || {}).label || 'leader'));
        } else {
          delete a2.copyFrom;
          addLog('Copy OFF');
        }
        persist();
        render();
      }
    } else if (e.target.id === 'trade-copy-mult') {
      var a3 = active();
      var mv = parseFloat(e.target.value);
      if (a3 && mv > 0 && mv <= 100) { a3.copyMult = mv; persist(); toast('Copy lots × ' + mv); }
    } else if (e.target.id === 'trade-import') {
      var f = e.target.files && e.target.files[0];
      if (f) importAccounts(f);
      e.target.value = '';
    }
  });

  panel.addEventListener('input', function (e) {
    if (e.target.id === 'trade-add-name') addName = e.target.value;
    else if (e.target.id === 'trade-add-suffix') addSuffix = e.target.value;
    else if (e.target.id === 'trade-risk') { riskVal = e.target.value; computeRisk(); }
    else if (e.target.id === 'trade-sl') computeRisk();
  });

  panel.addEventListener('keydown', function (e) {
    if (e.target.id === 'trade-qty' && e.key === 'Enter') {
      e.preventDefault();
      arm('buy');
    }
  });

  function setOpen(v) {
    placePanel(); // right home for the current breakpoint before showing
    open = v;
    panel.hidden = !v;
    btn.classList.toggle('open', v);
    btn.setAttribute('aria-expanded', String(v));
    clearInterval(pollTimer);
    if (v) {
      render();
      refreshAccount();
      pollTimer = setInterval(function () {
        if (open && view === 'main') refreshAccount();
      }, 6000);
    }
  }

  btn.addEventListener('click', function () { setOpen(!open); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && open && !panel.querySelector('input:focus')) setOpen(false);
  });
  C.on('symbol-changed', function () {
    if (open && view === 'main') { disarm(); render(); refreshAccount(); }
  });
})();
