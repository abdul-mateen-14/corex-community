/* =========================================================================
 * COREX Terminal — app.js
 * Global namespace, instrument catalog, timeframes, shared state + event bus
 * ========================================================================= */
(function () {
  'use strict';

  const COREX = (window.COREX = {});

  // ------------------------------------------------------------------
  // Same-origin api/ base — derived from THIS script's own URL so every
  // page (root terminal, /crypto/, /forex/, …) resolves the PHP proxies
  // no matter how deep the page sits in the directory tree.
  // ------------------------------------------------------------------
  COREX.apiBase = 'api/';
  try {
    var __appScript = document.querySelector('script[src*="js/app.js"]');
    if (__appScript) COREX.apiBase = new URL('../api/', __appScript.src).href;
  } catch (e) { /* keep relative fallback */ }

  // Market category pages (crypto / forex / commodities / stocks).
  // Populated by catalog.js — null on the main terminal.
  COREX.CATEGORIES = [
    { id: 'crypto',      label: 'Crypto' },
    { id: 'forex',       label: 'Forex' },
    { id: 'commodities', label: 'Commodities' },
    { id: 'stocks',      label: 'Stocks' },
  ];
  COREX.category = null;

  // Per-category last symbol (category pages never overwrite the
  // terminal's own last instrument).
  COREX.catSymKey = function (cat) { return 'cx.cat.sym.' + cat; };
  COREX.loadCatSymbol = function (cat) {
    try { return localStorage.getItem(COREX.catSymKey(cat)) || null; } catch (e) { return null; }
  };
  COREX.saveCatSymbol = function (cat, id) {
    try { localStorage.setItem(COREX.catSymKey(cat), id); } catch (e) { /* ignore */ }
  };

  // ------------------------------------------------------------------
  // Same-origin API guard (free-host friendly)
  //  - /api/ responses bypass the browser HTTP cache (no stale-forever
  //    quotes after the tab sits in cache for hours)
  //  - when the host's security check intercepts a PHP endpoint (its
  //    cookie expires after a few hours), API calls return an HTML page
  //    instead of JSON until browsing data is cleared. We detect that
  //    and reload ONCE so the browser re-solves the check silently.
  // ------------------------------------------------------------------
  (function () {
    if (window.__corexApiGuard) return;
    window.__corexApiGuard = true;
    if (!window.fetch) return;
    var origFetch = window.fetch.bind(window);
    var CHL_KEY = 'cx.chl';
    var CHL_WINDOW = 45000;
    function isApiUrl(u) {
      try {
        if (!u) return false;
        var url = new URL(u, location.href);
        return url.origin === location.origin && url.pathname.indexOf('/api/') !== -1;
      } catch (e) { return false; }
    }
    function challengeDetected() {
      var now = Date.now();
      var last = 0;
      try { last = parseInt(sessionStorage.getItem(CHL_KEY) || '0', 10) || 0; } catch (e) { /* ignore */ }
      if (now - last < CHL_WINDOW) return; // reloaded recently — never loop
      try { sessionStorage.setItem(CHL_KEY, String(now)); } catch (e) { /* ignore */ }
      try {
        var ui = window.COREX && window.COREX.ui;
        if (ui && ui.toast) ui.toast('Server security check — reconnecting…', 2500);
      } catch (e) { /* ignore */ }
      setTimeout(function () { location.reload(); }, 1200);
    }
    window.fetch = function (input, init) {
      var u = '';
      try { u = typeof input === 'string' ? input : (input && input.url) || ''; } catch (e) { /* ignore */ }
      if (!isApiUrl(u)) return origFetch(input, init);
      var opts = Object.assign({}, init);
      if (!opts.cache) opts.cache = 'no-store';
      return origFetch(input, opts).then(function (res) {
        try {
          var ct = (res.headers && res.headers.get('content-type')) || '';
          if (ct.indexOf('text/html') !== -1) {
            // a security/error page instead of the JSON API
            if (res.status === 200 || res.status === 403 || res.status === 429 || res.status === 503) challengeDetected();
          } else if (ct.indexOf('application/json') !== -1) {
            try { sessionStorage.removeItem(CHL_KEY); } catch (e2) { /* ignore */ }
          }
        } catch (e) { /* ignore */ }
        return res;
      });
    };
  })();

  // ------------------------------------------------------------------
  // Instrument catalog (8 instruments)
  // source: oanda | binance-spot | binance-fut | yahoo
  //  - oanda:  real broker data for gold + forex via api/oanda.php.
  //            v60.7 — PUBLIC FEEDS BY DEFAULT: the mapped Binance pair
  //            paints the chart until the device unlocks the broker feed
  //            (own key or the access password) — gold tracks spot PAXG,
  //            EUR/GBP ride the USDC FX-rate futures contracts (data.js
  //            probes them lazily; EURUSDC is the EUR spot mirror).
  //  - yahoo:  proxied through api/yahoo.php
  //  - binance-spot (crypto): Binance SPOT prices — spot mirrors, then
  //            yahooSymbol as the last-resort failover. Never futures.
  //  - binance-fut (crypto .P pairs): Binance USDⓈ-M PERPETUAL futures
  //            prices (fapi) — futures prices differ from spot — with the
  //            spot chain only as the outage failover.
  // ------------------------------------------------------------------
  // v60.7.2 — shared with the saved-list upgrade pass below (keys follow
  // the OANDA instrument names). Keep in sync with catalog.js
  // (BINANCE_FALLBACK / BINANCE_FUT_PAIRS / BINANCE_SPOT_MIRROR).
  const CORE_BINANCE = {
    XAU_USD: { binanceSymbol: 'PAXGUSDT' },
    EUR_USD: { binanceSymbol: 'EURUSDUSDC', binanceFut: true, binanceSpot: 'EURUSDC' },
    GBP_USD: { binanceSymbol: 'GBPUSDUSDC', binanceFut: true },
  };
  COREX.SYMBOLS = [
    // XAUUSD never falls back to Yahoo — Yahoo's gold feed is the COMEX
    // FUTURES price, which interrupts the spot chart. Its public feed is
    // the mapped Binance pair (PAXGUSDT spot) instead.
    { id: 'XAUUSD', name: 'Gold / U.S. Dollar',       group: 'Metals & Energy', source: 'oanda', oandaSymbol: 'XAU_USD', binanceSymbol: 'PAXGUSDT', precision: 3 },
    { id: 'GC1!',   name: 'Gold Futures (COMEX)',      group: 'Metals & Energy', source: 'yahoo', yahooSymbol: 'GC=F', precision: 1 },
    { id: 'CL1!',   name: 'Crude Oil WTI (NYMEX)',     group: 'Metals & Energy', source: 'yahoo', yahooSymbol: 'CL=F', precision: 2 },
    { id: 'EURUSD', name: 'Euro / U.S. Dollar',        group: 'Forex',           source: 'oanda', oandaSymbol: 'EUR_USD', yahooSymbol: 'EURUSD=X', binanceSymbol: 'EURUSDUSDC', binanceFut: true, binanceSpot: 'EURUSDC', precision: 5 },
    { id: 'GBPUSD', name: 'British Pound / U.S. Dollar', group: 'Forex',         source: 'oanda', oandaSymbol: 'GBP_USD', yahooSymbol: 'GBPUSD=X', binanceSymbol: 'GBPUSDUSDC', binanceFut: true, precision: 5 },
    { id: 'USDJPY', name: 'U.S. Dollar / Japanese Yen', group: 'Forex',          source: 'oanda', oandaSymbol: 'USD_JPY', yahooSymbol: 'USDJPY=X', precision: 3 },
    { id: 'BTCUSD', name: 'Bitcoin / U.S. Dollar',     group: 'Crypto',          source: 'binance-spot', binanceSymbol: 'BTCUSDT', yahooSymbol: 'BTC-USD', precision: 2 },
    { id: 'ETHUSD', name: 'Ethereum / U.S. Dollar',    group: 'Crypto',          source: 'binance-spot', binanceSymbol: 'ETHUSDT', yahooSymbol: 'ETH-USD', precision: 2 },
  ];

  COREX.GROUPS = ['Forex', 'Metals & Energy', 'Crypto'];

  COREX.getSymbol = function (id) {
    return COREX.SYMBOLS.find(function (s) { return s.id === id; });
  };

  // ------------------------------------------------------------------
  // Customizable instrument list — users can add / remove / replace the
  // core instruments with ANY symbol (forex, commodities, indices,
  // stocks, crypto). Persisted in localStorage; the 8 above are the
  // factory defaults and can always be restored.
  // ------------------------------------------------------------------
  const SYMBOLS_KEY = 'corex_symbols_v1';
  const SYMBOLS_MAX = 24;
  COREX.DEFAULT_SYMBOLS = COREX.SYMBOLS.slice();
  COREX.BASE_GROUPS = COREX.GROUPS.slice();

  function cxSymOk(d) {
    if (!d || typeof d !== 'object') return false;
    // `_` allowed in ids: OANDA CFD instruments (XAG_USD, WTICO_USD,
    // SPX500_USD, DE30_EUR, …) use underscored broker symbols as ids
    if (typeof d.id !== 'string' || !/^[A-Z0-9^!=._]{2,16}$/.test(d.id)) return false;
    if (typeof d.name !== 'string' || !d.name || d.name.length > 60) return false;
    if (typeof d.group !== 'string' || !d.group || d.group.length > 24) return false;
    if (d.source !== 'oanda' && d.source !== 'binance-spot' && d.source !== 'binance-fut' && d.source !== 'yahoo') return false;
    if (d.source === 'oanda' && typeof d.oandaSymbol !== 'string') return false;
    if ((d.source === 'binance-spot' || d.source === 'binance-fut') && typeof d.binanceSymbol !== 'string') return false;
    if (d.source === 'yahoo' && typeof d.yahooSymbol !== 'string') return false;
    const p = Number(d.precision);
    return Number.isFinite(p) && p >= 0 && p <= 8;
  }
  (function cxLoadSymbols() {
    try {
      const arr = JSON.parse(localStorage.getItem(SYMBOLS_KEY) || 'null');
      if (Array.isArray(arr) && arr.length && arr.length <= SYMBOLS_MAX && arr.every(cxSymOk)) {
        // v60.7.2 — upgrade pass (replaces the old Task-16 strip): lists
        // saved by older builds predate the public-feed mappings — graft
        // the current map onto their oanda entries so gold and the EUR/GBP
        // majors ride the same public chain as a fresh install.
        let dirty = false;
        for (const d of arr) {
          if (d.source !== 'oanda') continue;
          const m = CORE_BINANCE[d.oandaSymbol];
          if (m && d.binanceSymbol !== m.binanceSymbol) {
            d.binanceSymbol = m.binanceSymbol;
            if (m.binanceFut) d.binanceFut = true; else delete d.binanceFut;
            if (m.binanceSpot) d.binanceSpot = m.binanceSpot; else delete d.binanceSpot;
            dirty = true;
          }
        }
        COREX.SYMBOLS.length = 0;
        for (const d of arr) COREX.SYMBOLS.push(d);
        if (dirty) cxSaveSymbols();
      }
    } catch (e) { /* ignore */ }
  })();

  function cxRefreshGroups() {
    const seen = {};
    for (const s of COREX.SYMBOLS) seen[s.group] = true;
    const g = COREX.BASE_GROUPS.filter((x) => seen[x]);
    for (const x of ['Commodities', 'Indices', 'Stocks', 'Custom']) {
      if (seen[x] && g.indexOf(x) === -1) g.push(x);
    }
    for (const k in seen) if (g.indexOf(k) === -1) g.push(k);
    COREX.GROUPS.length = 0;
    for (const x of g) COREX.GROUPS.push(x);
  }
  cxRefreshGroups();

  function cxSaveSymbols() {
    try { localStorage.setItem(SYMBOLS_KEY, JSON.stringify(COREX.SYMBOLS)); } catch (e) { /* quota */ }
  }
  function cxRefocusActive() {
    if (COREX.state && !COREX.getSymbol(COREX.state.symbolId)) {
      COREX.state.symbolId = COREX.SYMBOLS[0].id;
      COREX.settings.symbolId = COREX.SYMBOLS[0].id;
      return true;
    }
    return false;
  }

  COREX.symbols = {
    MAX: SYMBOLS_MAX,
    customized() {
      try { return localStorage.getItem(SYMBOLS_KEY) != null; } catch (e) { return false; }
    },
    /** def = {id,name,group,source,oandaSymbol|binanceSymbol|yahooSymbol,precision} */
    add(def, afterId) {
      if (!cxSymOk(def)) return { ok: false, error: 'Invalid instrument' };
      if (COREX.getSymbol(def.id)) return { ok: false, error: def.id + ' is already in the list' };
      if (COREX.SYMBOLS.length >= SYMBOLS_MAX) return { ok: false, error: 'List is full (' + SYMBOLS_MAX + ')' };
      let at = COREX.SYMBOLS.length;
      if (afterId) {
        const i = COREX.SYMBOLS.findIndex((s) => s.id === afterId);
        if (i !== -1) at = i + 1;
      }
      COREX.SYMBOLS.splice(at, 0, def);
      cxSaveSymbols();
      cxRefreshGroups();
      COREX.emit('symbols-changed', { id: def.id, added: true });
      return { ok: true };
    },
    remove(id) {
      const i = COREX.SYMBOLS.findIndex((s) => s.id === id);
      if (i === -1) return { ok: false, error: 'Unknown instrument' };
      if (COREX.SYMBOLS.length <= 1) return { ok: false, error: 'Keep at least one instrument' };
      COREX.SYMBOLS.splice(i, 1);
      cxSaveSymbols();
      cxRefreshGroups();
      const refocus = cxRefocusActive();
      if (refocus) COREX.emit('symbol-changed', COREX.state.symbolId);
      COREX.emit('symbols-changed', { id: id, added: false });
      return { ok: true };
    },
    replace(oldId, def) {
      if (!cxSymOk(def)) return { ok: false, error: 'Invalid instrument' };
      const i = COREX.SYMBOLS.findIndex((s) => s.id === oldId);
      if (i === -1) return { ok: false, error: 'Unknown instrument' };
      // v60.7.2 — the editor form doesn't know the public-feed mappings:
      // keep them when the broker instrument is unchanged, and graft the
      // current map when the new instrument matches a known mapping.
      if (def.source === 'oanda') {
        const prev = COREX.SYMBOLS[i];
        const m = CORE_BINANCE[def.oandaSymbol];
        if (prev && prev.oandaSymbol === def.oandaSymbol && prev.binanceSymbol) {
          def.binanceSymbol = prev.binanceSymbol;
          if (prev.binanceFut) def.binanceFut = true;
          if (prev.binanceSpot) def.binanceSpot = prev.binanceSpot;
        } else if (m) {
          def.binanceSymbol = m.binanceSymbol;
          if (m.binanceFut) def.binanceFut = true;
          if (m.binanceSpot) def.binanceSpot = m.binanceSpot;
        }
      }
      if (oldId !== def.id && COREX.getSymbol(def.id)) return { ok: false, error: def.id + ' is already in the list' };
      COREX.SYMBOLS.splice(i, 1, def);
      cxSaveSymbols();
      cxRefreshGroups();
      if (COREX.state && COREX.state.symbolId === oldId) {
        COREX.state.symbolId = def.id;
        COREX.settings.symbolId = def.id;
        COREX.emit('symbol-changed', def.id);
      }
      COREX.emit('symbols-changed', { id: def.id, added: true, replaced: oldId });
      return { ok: true };
    },
    reset() {
      try { localStorage.removeItem(SYMBOLS_KEY); } catch (e) { /* ignore */ }
      COREX.SYMBOLS.length = 0;
      for (const d of COREX.DEFAULT_SYMBOLS) COREX.SYMBOLS.push(d);
      cxRefreshGroups();
      if (cxRefocusActive()) COREX.emit('symbol-changed', COREX.state.symbolId);
      COREX.emit('symbols-changed', { reset: true });
      return { ok: true };
    },
  };

  // ------------------------------------------------------------------
  // Timeframes — binance interval + yahoo interval/range per TF
  // ------------------------------------------------------------------
  COREX.TIMEFRAMES = [
    { id: '1s',  label: '1s',  seconds: 1,      binance: '1s',  yahoo: null, spotOnly: true },
    { id: '1m',  label: '1m',  seconds: 60,     binance: '1m',  yahoo: { interval: '1m',  range: '1d' } },
    { id: '5m',  label: '5m',  seconds: 300,    binance: '5m',  yahoo: { interval: '5m',  range: '5d' } },
    { id: '15m', label: '15m', seconds: 900,    binance: '15m', yahoo: { interval: '15m', range: '1mo' } },
    { id: '30m', label: '30m', seconds: 1800,   binance: '30m', yahoo: { interval: '30m', range: '1mo' } },
    { id: '1h',  label: '1H',  seconds: 3600,   binance: '1h',  yahoo: { interval: '60m', range: '3mo' } },
    { id: '2h',  label: '2H',  seconds: 7200,   binance: '2h',  yahoo: { interval: '60m', range: '2y', aggregate: 2 } },
    { id: '4h',  label: '4H',  seconds: 14400,  binance: '4h',  yahoo: { interval: '60m', range: '1y', aggregate: 4 } },
    { id: '1d',  label: '1D',  seconds: 86400,  binance: '1d',  yahoo: { interval: '1d',  range: '2y' } },
    { id: '1w',  label: '1W',  seconds: 604800, binance: '1w',  yahoo: { interval: '1wk', range: '5y' } },
  ];

  COREX.getTf = function (id) {
    return COREX.TIMEFRAMES.find(function (t) { return t.id === id; });
  };

  // ------------------------------------------------------------------
  // Persisted settings
  // ------------------------------------------------------------------
  const SETTINGS_KEY = 'corex_settings_v1';
  COREX.settings = { symbolId: 'XAUUSD', tf: '1h', chartType: 'hollow' };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (saved && typeof saved === 'object') {
      if (COREX.getSymbol(saved.symbolId)) COREX.settings.symbolId = saved.symbolId;
      if (COREX.getTf(saved.tf)) COREX.settings.tf = saved.tf;
      if (saved.chartType === 'line' || saved.chartType === 'hollow' || saved.chartType === 'candles') COREX.settings.chartType = saved.chartType;
    }
  } catch (e) { /* ignore */ }

  COREX.saveSettings = function () {
    // the embed widget (embed.html) never writes to the host site's localStorage
    if (COREX.isEmbed) return;
    // category pages persist their own last symbol and leave the
    // terminal's instrument choice untouched
    if (COREX.category) {
      COREX.saveCatSymbol(COREX.category, COREX.settings.symbolId);
      const s2 = Object.assign({}, COREX.settings);
      try {
        const prev = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
        if (prev && typeof prev.symbolId === 'string') s2.symbolId = prev.symbolId;
      } catch (e2) { /* ignore */ }
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s2)); } catch (e3) { /* ignore */ }
      return;
    }
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(COREX.settings)); } catch (e) { /* ignore */ }
  };

  // ------------------------------------------------------------------
  // Shared state + event bus
  // ------------------------------------------------------------------
  COREX.state = {
    symbolId: COREX.settings.symbolId,
    tf: COREX.settings.tf,
    chartType: COREX.settings.chartType,
    quotes: {},      // id -> { price, changePct, time(ms) }
    tool: 'cursor',  // active drawing tool
  };
  // the saved symbol may not exist in a customized instrument list —
  // fall back to the first available instrument before anything boots
  if (!COREX.getSymbol(COREX.state.symbolId)) {
    COREX.state.symbolId = COREX.SYMBOLS[0].id;
    COREX.settings.symbolId = COREX.SYMBOLS[0].id;
    COREX.saveSettings();
  }

  COREX.bus = new EventTarget();
  COREX.emit = function (type, detail) {
    COREX.bus.dispatchEvent(new CustomEvent(type, { detail: detail }));
  };
  COREX.on = function (type, fn) {
    COREX.bus.addEventListener(type, function (e) { fn(e.detail); });
  };

  COREX.setSymbol = function (id) {
    if (!COREX.getSymbol(id) || COREX.state.symbolId === id) return;
    COREX.state.symbolId = id;
    COREX.settings.symbolId = id;
    // leaving a spot-only timeframe (1s): the new market may have no 1s
    // source (perps ride fapi, gold/forex ride OANDA) — drop to 1m first
    const sym = COREX.getSymbol(id);
    const curTf = COREX.getTf(COREX.state.tf);
    if (curTf && curTf.spotOnly && (!sym || sym.source !== 'binance-spot')) {
      COREX.state.tf = '1m';
      COREX.settings.tf = '1m';
    }
    COREX.saveSettings();
    COREX.emit('symbol-changed', id);
  };

  COREX.setTf = function (tf) {
    if (!COREX.getTf(tf) || COREX.state.tf === tf) return;
    // 1s klines exist only on the Binance SPOT feed — other markets
    // (perps ride fapi, gold/forex ride OANDA/Yahoo) have no 1s source,
    // so the switch is refused with a toast instead of a dead chart.
    const t = COREX.getTf(tf);
    const sym = COREX.getSymbol(COREX.state.symbolId);
    if (t && t.spotOnly && (!sym || sym.source !== 'binance-spot')) {
      if (COREX.ui && COREX.ui.toast) COREX.ui.toast('1s candles are a Binance spot feature — switch to a spot crypto pair');
      return;
    }
    COREX.state.tf = tf;
    COREX.settings.tf = tf;
    COREX.saveSettings();
    COREX.emit('tf-changed', tf);
  };

  COREX.setChartType = function (t) {
    if (t !== 'hollow' && t !== 'line' && t !== 'candles' && t !== 'bars' && t !== 'area' && t !== 'heikin') return;
    COREX.state.chartType = t;
    COREX.settings.chartType = t;
    COREX.saveSettings();
    COREX.emit('charttype-changed', t);
  };

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  COREX.fmtPrice = function (price, precision) {
    return Number(price).toLocaleString('en-US', {
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    });
  };

  /** Price decimals that follow the ASSET's pip/tick instead of one
   *  global default: the catalog carries a per-instrument precision
   *  (crypto = derived from the exchange PRICE_FILTER tickSize, forex /
   *  CFDs = the broker pip size — BTC 2, XAU 3, EURUSD 5, DOGE 5,
   *  SHIB/PEPE 8). When an instrument has no usable precision, decimals
   *  are inferred from the price magnitude so low-priced assets always
   *  keep enough decimals ("more than 2 for the cheap ones"). */
  COREX.pricePrecision = function (sym, sample) {
    const p = sym ? Number(sym.precision) : NaN;
    if (Number.isFinite(p) && p >= 0 && p <= 8) return p;
    const v = Math.abs(Number(sample));
    if (!Number.isFinite(v) || v === 0) return 2;
    if (v >= 1000) return 2;
    if (v >= 1) return 4;
    if (v >= 0.01) return 5;
    return 8;
  };

  COREX.fmtPct = function (pct) {
    return (pct > 0 ? '+' : '') + Number(pct).toFixed(2) + '%';
  };

  /** Aggregate raw bars into N-bar buckets (used for 4H from 60m). */
  COREX.aggregateBars = function (bars, bucketSeconds) {
    const out = [];
    const map = new Map();
    for (const b of bars) {
      const key = Math.floor(b.time / bucketSeconds) * bucketSeconds;
      const ex = map.get(key);
      if (!ex) {
        // v60.3 — volume survives aggregation (summed per bucket; stays
        // undefined when the source has none, e.g. some Yahoo indices)
        const nb = { time: key, open: b.open, high: b.high, low: b.low, close: b.close,
          volume: (b.volume != null && Number.isFinite(Number(b.volume))) ? Number(b.volume) : undefined };
        map.set(key, nb);
        out.push(nb);
      } else {
        ex.high = Math.max(ex.high, b.high);
        ex.low = Math.min(ex.low, b.low);
        ex.close = b.close;
        if (b.volume != null && Number.isFinite(Number(b.volume))) {
          ex.volume = (ex.volume || 0) + Number(b.volume);
        }
      }
    }
    out.sort((a, b) => a.time - b.time);
    return out;
  };

  /** Small JSON fetch helper with timeout. A non-JSON reply (an HTML
   *  error page from a proxy, a 500 body) rejects with a CLEAN message —
   *  surfaces that print the error verbatim (news tab, flow badge) stay
   *  readable instead of showing raw SyntaxError gibberish. */
  COREX.fetchJSON = function (url, timeoutMs, opts) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
    const init = { signal: ctrl.signal };
    if (opts && opts.headers) init.headers = opts.headers;   // v54 — own-OANDA passthrough
    return fetch(url, init)
      .then((r) => r.json()
        .then((j) => ({ ok: r.ok, status: r.status, json: j }))
        .catch(() => { throw new Error('Bad response (HTTP ' + r.status + ')'); }))
      .catch((e) => {
        if (e && e.name === 'AbortError') throw new Error('Request timed out');
        throw e;
      })
      .finally(() => clearTimeout(t));
  };
})();
