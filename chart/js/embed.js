/* =========================================================================
 * COREX Terminal — embed.js
 * Logic for the embeddable chart widget (embed.html).
 * Loads AFTER app.js/data.js and BEFORE chart.js so URL params can
 * override the initial symbol/interval/type before the first render.
 * Provides: URL param configuration, mini header UI, a postMessage API
 * (parent → widget) and ready/state notifications (widget → parent).
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  C.isEmbed = true; // app.js: never persist widget state to localStorage

  // ------------------------------------------------------------------
  // URL params
  //   symbol    XAUUSD | BTCUSD | …        (default XAUUSD)
  //   interval  1m 5m 15m 1h 4h 1d        (aliases 5,15,60,240,D,1D)
  //   type      candles|hollow | line     (default candles)
  //   header    1|0   mini top bar        (default 1)
  //   toolbar   1|0   interval + type UI  (default 1)
  //   countdown 1|0   bar-close chip      (default 1)
  //   brand     1|0   COREX badge         (default 1)
  // ------------------------------------------------------------------
  const q = new URLSearchParams(location.search);
  const TF_ALIAS = { '1': '1m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '240': '4h', '3600': '1h', '14400': '4h', 'D': '1d', '1D': '1d' };

  function parseTf(v) {
    if (v === null || v === undefined) return null;
    v = String(v).trim();
    if (C.getTf(v)) return v;
    return TF_ALIAS[v] || null;
  }

  const symRaw = (q.get('symbol') || '').toUpperCase().trim();
  const symId = C.getSymbol(symRaw) ? symRaw : null;
  const tf = parseTf(q.get('interval') || q.get('tf'));
  const typeRaw = (q.get('type') || q.get('style') || '').toLowerCase();
  const type = typeRaw === 'line' ? 'line'
    : (typeRaw === 'candles' || typeRaw === 'candle') ? 'candles'
    : typeRaw === 'hollow' ? 'hollow' : null;

  if (symId) { C.settings.symbolId = symId; C.state.symbolId = symId; }
  if (tf) { C.settings.tf = tf; C.state.tf = tf; }
  if (type) { C.settings.chartType = type; C.state.chartType = type; }
  C.saveSettings = function () { /* widget is read-only for storage */ };

  // on/off flags
  const flag = (name, dflt) => {
    const v = (q.get(name) || '').toLowerCase().trim();
    if (v === '') return dflt;
    return !(v === '0' || v === 'false' || v === 'no' || v === 'off');
  };
  const showHeader = flag('header', true);
  const showToolbar = flag('toolbar', true);
  const showCountdown = flag('countdown', true);
  const showBrand = flag('brand', true);

  if (!showHeader) { const h = document.getElementById('embed-top'); if (h) h.hidden = true; }
  if (!showToolbar) document.body.classList.add('embed-notoolbar');
  if (!showCountdown) document.getElementById('chart-host').classList.add('hide-countdown');
  if (!showBrand) { const b = document.getElementById('embed-brand'); if (b) b.hidden = true; }

  // ------------------------------------------------------------------
  // Mini header UI (symbol id, live price, interval pills, chart type)
  // ------------------------------------------------------------------
  const symEl = document.getElementById('embed-sym');
  function syncSymHeader() {
    const s = C.getSymbol(C.state.symbolId) || C.SYMBOLS[0];
    if (symEl) symEl.textContent = s.id;
    document.title = s.id + ' — CoreX chart';
    const lp = document.getElementById('last-price');
    const cp = document.getElementById('chg-pct');
    if (lp) lp.textContent = '—';
    if (cp) { cp.textContent = ''; cp.className = 'chg-pct'; }
  }
  syncSymHeader();
  C.on('symbol-changed', () => syncSymHeader());

  const tfGroup = document.getElementById('tf-group');
  if (tfGroup) {
    for (const t of C.TIMEFRAMES) {
      const b = document.createElement('button');
      b.className = 'tf-pill';
      b.textContent = t.label;
      b.dataset.tf = t.id;
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => C.setTf(t.id));
      tfGroup.appendChild(b);
    }
    const syncTf = () => tfGroup.querySelectorAll('.tf-pill').forEach((b) => {
      const on = b.dataset.tf === C.state.tf;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    C.on('tf-changed', syncTf);
    syncTf();
  }

  const ctypeGroup = document.getElementById('ctype-group');
  if (ctypeGroup) {
    const candlesBtn = ctypeGroup.querySelector('[data-ctype="candles"]');
    const hollowBtn = ctypeGroup.querySelector('[data-ctype="hollow"]');
    const lineBtn = ctypeGroup.querySelector('[data-ctype="line"]');
    if (candlesBtn) candlesBtn.addEventListener('click', () => C.setChartType('candles'));
    if (hollowBtn) hollowBtn.addEventListener('click', () => C.setChartType('hollow'));
    if (lineBtn) lineBtn.addEventListener('click', () => C.setChartType('line'));
    const syncCt = () => ctypeGroup.querySelectorAll('.icon-btn').forEach((b) => {
      const on = b.dataset.ctype === C.state.chartType;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    C.on('charttype-changed', syncCt);
    syncCt();
  }

  C.on('quote', (qt) => {
    if (qt.id !== C.state.symbolId) return;
    const s = C.getSymbol(qt.id);
    if (!s) return;
    const lp = document.getElementById('last-price');
    const cp = document.getElementById('chg-pct');
    if (lp) lp.textContent = C.fmtPrice(qt.price, s.precision);
    if (cp) {
      cp.textContent = C.fmtPct(qt.changePct);
      cp.className = 'chg-pct ' + (qt.changePct >= 0 ? 'up' : 'down');
    }
  });

  // ------------------------------------------------------------------
  // Splash — same behaviour as the main app
  // ------------------------------------------------------------------
  const splash = document.getElementById('splash');
  let splashDone = false;
  function hideSplash() {
    if (splashDone || !splash || !splash.parentNode) return;
    splashDone = true;
    splash.classList.add('done');
    setTimeout(() => { if (splash.parentNode) splash.remove(); }, 600);
  }
  C.on('chart-bars-updated', hideSplash);
  setTimeout(hideSplash, 6500);

  // ------------------------------------------------------------------
  // postMessage API
  // parent → widget (any origin):
  //   { type: 'corex-set',      symbol, interval, chartType }  // all optional
  //   { type: 'corex-symbol',   symbol }
  //   { type: 'corex-interval', interval }
  //   { type: 'corex-type',     chartType: 'hollow' | 'line' | 'candles' }
  // widget → parent:
  //   { source: 'corex-widget', type: 'corex-ready', symbol, interval, chartType }
  //   { source: 'corex-widget', type: 'symbol-changed',  symbol }
  //   { source: 'corex-widget', type: 'interval-changed', interval }
  //   { source: 'corex-widget', type: 'quote', symbol, price, changePct }  (per tick)
  // ------------------------------------------------------------------
  function postToParent(payload) {
    try {
      if (window.parent && window.parent !== window) window.parent.postMessage(payload, '*');
    } catch (e) { /* cross-origin edge cases */ }
  }

  window.addEventListener('message', (e) => {
    const d = e && e.data;
    if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;
    const setSym = (v) => {
      const id = String(v || '').toUpperCase().trim();
      if (C.getSymbol(id)) C.setSymbol(id);
    };
    const setTf = (v) => { const t = parseTf(v); if (t) C.setTf(t); };
    const setType = (v) => {
      if (v === 'line') C.setChartType('line');
      else if (v === 'hollow') C.setChartType('hollow');
      // URL-param parsing maps candles→candles; the postMessage API must agree
      else if (v === 'candles' || v === 'candle') C.setChartType('candles');
    };
    if (d.type === 'corex-set') {
      if (d.symbol !== undefined) setSym(d.symbol);
      if (d.interval !== undefined) setTf(d.interval);
      if (d.chartType !== undefined) setType(d.chartType);
    } else if (d.type === 'corex-symbol') {
      setSym(d.symbol);
    } else if (d.type === 'corex-interval') {
      setTf(d.interval);
    } else if (d.type === 'corex-type') {
      setType(d.chartType !== undefined ? d.chartType : d.value);
    }
  });

  postToParent({
    source: 'corex-widget',
    type: 'corex-ready',
    symbol: C.state.symbolId,
    interval: C.state.tf,
    chartType: C.state.chartType,
  });
  C.on('symbol-changed', (id) => postToParent({ source: 'corex-widget', type: 'symbol-changed', symbol: id }));
  C.on('tf-changed', (t) => postToParent({ source: 'corex-widget', type: 'interval-changed', interval: t }));
  C.on('quote', (qt) => {
    if (qt.id !== C.state.symbolId) return;
    postToParent({ source: 'corex-widget', type: 'quote', symbol: qt.id, price: qt.price, changePct: qt.changePct });
  });
})();
