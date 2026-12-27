/* =========================================================================
 * COREX Terminal — multichart.js
 * Multi-chart layout for the main terminal: 1 / 2 columns / 2 rows /
 * 4-grid / 6-grid (layout popover on the Multi button).
 *  - Pane 1 is the EXISTING main chart (#chart-host): drawings, indicators,
 *    trading, replay all keep working — it is only re-anchored to the
 *    top-left cell, which keeps the drawing overlay canvas aligned.
 *  - Panes 2-6 are independent lightweight-charts, each with its own
 *    instrument AND its own timeframe (chip menu on the pane: 1m…1D or
 *    "Follow main chart" to track the global toolbar). They follow the
 *    global chart type and the user palette.
 *  - Data flows through COREX.getKlines — the same OANDA → Binance
 *    (crypto: USDⓈ-M perp) → Yahoo failover chain as the main chart —
 *    with a light 10 s refresh poll while the tab is visible.
 *  - Colors come from the MAIN chart (C.chartApi.candleColors) so the
 *    panes always match the active edition and the user palette — this
 *    is what keeps the dark edition's panes dark (they used to read the
 *    light edition's palette key and turn white).
 * The layout button (#mc-btn) lives in the chart-actions toolbar and is
 * present on the main terminal AND the market category pages
 * (crypto / forex / commodities / stocks); everywhere else this module
 * exits immediately.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  const btn = document.getElementById('mc-btn');
  const area = document.getElementById('chart-area');
  if (!btn || !area || !window.LightweightCharts || !C || !C.getKlines) return;

  // ------------------------------------------------------------------
  // Persisted state — layout + per-slot instrument AND timeframe choices
  // survive reloads; switching back to 1 chart only hides the extra
  // panes. tfs[slot] === null (or absent) = follow the global toolbar.
  // ------------------------------------------------------------------
  const KEY = 'corex_mc_v1';
  function loadState() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      return (s && typeof s === 'object') ? s : {};
    } catch (e) { return {}; }
  }
  function saveState() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }
  const state = Object.assign({ layout: 1, syms: {}, tfs: {}, inds: {} }, loadState());
  // layout ids: 1 = single · 2 = two columns · 3 = two rows · 4 = 2x2 · 6 = 3x2
  if ([1, 2, 3, 4, 6].indexOf(state.layout) === -1) state.layout = 1;
  if (!state.syms || typeof state.syms !== 'object') state.syms = {};
  if (!state.tfs || typeof state.tfs !== 'object') state.tfs = {};
  if (!state.inds || typeof state.inds !== 'object') state.inds = {};   // v54 — per-slot study list

  function toast(msg) {
    if (C.ui && C.ui.toast) C.ui.toast(msg);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
    ));
  }

  // ------------------------------------------------------------------
  // Colors — the edition theme is resolved from the chart area
  // background, then the user palette (toolbar Paint button) is applied
  // exactly like the main chart does. The palette key is EDITION
  // SPECIFIC (the dark tree stores its palette separately) and the live
  // main-chart colors win over everything — panes can never drift back
  // to the light edition's palette on the dark site.
  // ------------------------------------------------------------------
  const DARK_EDITION = /\/dark\//.test(location.pathname);
  const PALETTE_KEY = DARK_EDITION ? 'corexdark_palette_v1' : 'corex_palette_v1';
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    return m ? [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)] : [0, 0, 0];
  }
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function mixHex(a, b, t) {
    const A = hexToRgb(a), B = hexToRgb(b);
    return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
  }
  function bgLuma(hex) {
    const c = hexToRgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function themeColors() {
    let bg = '#ffffff';
    try {
      const cs = getComputedStyle(area).backgroundColor;
      const m = /rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(cs || '');
      if (m) bg = rgbToHex(+m[1], +m[2], +m[3]);
    } catch (e) { /* keep default */ }
    const dark = bgLuma(bg) <= 0.5;
    const ink = dark ? '#d5dae3' : '#1a1f2e';
    const edge = dark ? '#e3e9f1' : '#000000';
    const t = {
      bg: bg,
      text: ink,
      grid: mixHex(bg, edge, 0.07),
      border: mixHex(bg, edge, 0.17),
      up: dark ? '#e3e9f1' : '#000000',
      down: dark ? '#ffffff' : '#000000',
      line: dark ? '#c9d1da' : '#3d434c',
      priceLine: mixHex(ink, bg, 0.38),
      hollowUp: 'rgba(255,255,255,0)',
    };
    try {
      const p = JSON.parse(localStorage.getItem(PALETTE_KEY) || 'null');
      if (p && typeof p === 'object' && p.bg) {
        const darkBg = bgLuma(p.bg) <= 0.5;
        const ink2 = darkBg ? '#d5dae3' : '#1a1f2e';
        const edge2 = darkBg ? '#e3e9f1' : '#000000';
        t.bg = p.bg;
        t.text = ink2;
        t.grid = mixHex(p.bg, edge2, 0.07);
        t.border = mixHex(p.bg, edge2, 0.17);
        t.up = p.up || t.up;
        t.down = p.down || t.down;
        t.line = p.line || t.line;
        t.hollowUp = p.hollow === false ? (p.up || t.up) : 'rgba(255,255,255,0)';
        t.priceLine = mixHex(ink2, p.bg, 0.38);
      }
    } catch (e) { /* defaults */ }
    // the main chart resolves edition + palette with the same rules and
    // is always current — prefer its LIVE colors so panes match it 1:1
    try {
      const cc = C.chartApi && C.chartApi.candleColors && C.chartApi.candleColors();
      if (cc && cc.bg) {
        const dk = bgLuma(cc.bg) <= 0.5;
        const edge3 = dk ? '#e3e9f1' : '#000000';
        t.bg = cc.bg;
        if (cc.text) t.text = cc.text;
        t.grid = mixHex(cc.bg, edge3, 0.07);
        t.border = mixHex(cc.bg, edge3, 0.17);
        if (cc.up) t.up = cc.up;
        if (cc.down) t.down = cc.down;
        if (cc.line) t.line = cc.line;
        if (cc.hollowUp) t.hollowUp = cc.hollowUp;
        t.priceLine = mixHex(t.text, cc.bg, 0.38);
      }
    } catch (e) { /* chart not booted yet — fallbacks above */ }
    return t;
  }

  // ------------------------------------------------------------------
  // Panes
  // ------------------------------------------------------------------
  const panes = {};   // slot (2|3|4) -> pane object
  let pollTimer = null;
  let seqCounter = 0;

  function usedSyms() {
    const used = new Set([C.state.symbolId]);
    for (const k in panes) if (panes[k]) used.add(panes[k].symId);
    return used;
  }
  /** Symbols already used by OTHER panes — the main chart symbol is NOT
   *  in this set: mirroring the main instrument on a pane (e.g. BTCUSD
   *  1H main + BTCUSD 5m pane) is a legitimate comparison setup and must
   *  survive a reload. Only pane-vs-pane duplicates are rejected. */
  function paneSyms() {
    const used = new Set();
    for (const k in panes) if (panes[k]) used.add(panes[k].symId);
    return used;
  }
  function defaultSym(slot) {
    const used = usedSyms();
    const saved = state.syms[slot];
    if (saved && C.getSymbol(saved) && !used.has(saved)) return saved;
    for (const s of C.SYMBOLS) if (!used.has(s.id)) return s.id;
    return C.SYMBOLS[C.SYMBOLS.length - 1].id;
  }

  function toPoint(b) {
    return C.state.chartType === 'line'
      ? { time: b.time, value: b.close }
      : { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
  }

  // ------------------------------------------------------------------
  // Per-pane timeframe — pane.tf === null follows the global toolbar;
  // an explicit id detaches the pane until "Follow main chart" is picked.
  // ------------------------------------------------------------------
  function paneTfId(pane) { return pane.tf || C.state.tf; }
  function paneTf(pane) {
    return C.getTf(paneTfId(pane)) || C.getTf(C.state.tf);
  }

  // ==================================================================
  // v54 — PER-PANE STUDIES. indicators on every multi-chart pane:
  // pick studies from the pane's "fx" chip and they compute from THAT
  // pane's bars, update with its live klines, follow its instrument/timeframe
  // and persist across reloads (state.inds).
  // Overlays ride the pane's own price scale; oscillators get their own
  // real sub-pane via the lightweight-charts v5 panes API — the same
  // library the main chart runs on, so heights/colors stay coherent.
  // The MAIN chart (pane 1) keeps the FULL study engine in indicators.js
  // (60+ studies, custom scripts); the panes carry the essential nine.
  // ==================================================================
  const STUDY_ORDER = ['sma', 'ema', 'wma', 'bb', 'vwap', 'rsi', 'macd', 'stoch', 'atr'];
  const STUDIES = {
    sma:   { label: 'SMA 50',                overlay: true,  color: '#e9b64c' },
    ema:   { label: 'EMA 21',                overlay: true,  color: '#2bc0c8' },
    wma:   { label: 'WMA 20',                overlay: true,  color: '#a06bff' },
    bb:    { label: 'Bollinger 20 · 2',      overlay: true,  color: '#4d8bff' },
    vwap:  { label: 'VWAP (typical · day)',  overlay: true,  color: '#ff5d5d' },
    rsi:   { label: 'RSI 14',                overlay: false, color: '#2bc0c8' },
    macd:  { label: 'MACD 12·26·9',          overlay: false, color: '#e9b64c' },
    stoch: { label: 'Stochastic 14·3·3',     overlay: false, color: '#2bc0c8' },
    atr:   { label: 'ATR 14',                overlay: false, color: '#ff5d5d' },
  };

  let mcIndCssDone = false;
  function ensureMcIndCss() {
    if (mcIndCssDone) return;
    mcIndCssDone = true;
    const st = document.createElement('style');
    st.textContent =
      '.mc-ind-fx{font-style:italic;font-weight:700;font-size:11px;letter-spacing:.02em}' +
      '.mc-ind-btn.on{color:var(--accent)}' +
      '.mc-ind-swatch{width:10px;height:10px;border-radius:3px;display:inline-block;margin-right:2px;flex:0 0 auto}';
    document.head.appendChild(st);
  }

  function closes(bars) { return bars.map((b) => b.close); }
  function calcSma(v, p) {
    const out = new Array(v.length).fill(null);
    let s = 0;
    for (let i = 0; i < v.length; i++) {
      s += v[i];
      if (i >= p) s -= v[i - p];
      if (i >= p - 1) out[i] = s / p;
    }
    return out;
  }
  function calcEma(v, p) {
    const out = new Array(v.length).fill(null);
    const k = 2 / (p + 1);
    let prev = null, s = 0;
    for (let i = 0; i < v.length; i++) {
      if (i < p) { s += v[i]; if (i === p - 1) { prev = s / p; out[i] = prev; } continue; }
      prev = v[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }
  function calcWma(v, p) {
    const out = new Array(v.length).fill(null);
    const denom = p * (p + 1) / 2;
    for (let i = p - 1; i < v.length; i++) {
      let s = 0;
      for (let j = 0; j < p; j++) s += v[i - j] * (p - j);
      out[i] = s / denom;
    }
    return out;
  }
  function calcRollStd(v, p, means) {
    const out = new Array(v.length).fill(null);
    for (let i = p - 1; i < v.length; i++) {
      let s = 0;
      for (let j = 0; j < p; j++) { const d = v[i - j] - means[i]; s += d * d; }
      out[i] = Math.sqrt(s / p);            // population stdev (TradingView-style)
    }
    return out;
  }
  function calcVwapTp(bars) {
    const out = new Array(bars.length).fill(null);
    let day = -1, cs = 0, cn = 0;
    for (let i = 0; i < bars.length; i++) {
      const d = Math.floor(bars[i].time / 86400);
      if (d !== day) { day = d; cs = 0; cn = 0; }
      cs += (bars[i].high + bars[i].low + bars[i].close) / 3; cn++;
      out[i] = cs / cn;
    }
    return out;
  }
  function calcRsi(v, p) {
    const out = new Array(v.length).fill(null);
    let ag = 0, al = 0;
    for (let i = 1; i < v.length; i++) {
      const ch = v[i] - v[i - 1];
      const g = ch > 0 ? ch : 0, l = ch < 0 ? -ch : 0;
      if (i <= p) { ag += g; al += l; if (i === p) { ag /= p; al /= p; out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al); } continue; }
      ag = (ag * (p - 1) + g) / p;
      al = (al * (p - 1) + l) / p;
      out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
    return out;
  }
  function calcAtr(bars, p) {
    const out = new Array(bars.length).fill(null);
    let a = 0;
    for (let i = 1; i < bars.length; i++) {
      const tr = Math.max(bars[i].high - bars[i].low,
        Math.abs(bars[i].high - bars[i - 1].close),
        Math.abs(bars[i].low - bars[i - 1].close));
      if (i <= p) { a += tr; if (i === p) { a /= p; out[i] = a; } continue; }
      a = (a * (p - 1) + tr) / p;
      out[i] = a;
    }
    return out;
  }
  /** SMA that refuses windows containing nulls (used on raw stoch). */
  function calcSmaSafe(v, p) {
    const out = new Array(v.length).fill(null);
    for (let i = p - 1; i < v.length; i++) {
      let s = 0, ok = true;
      for (let j = 0; j < p; j++) { if (v[i - j] == null) { ok = false; break; } s += v[i - j]; }
      if (ok) out[i] = s / p;
    }
    return out;
  }
  /** Stochastic — raw K over 14 bars, K smoothed 3, D = SMA3(K). */
  function calcStoch(bars, p, smooth) {
    const raw = new Array(bars.length).fill(null);
    for (let i = p - 1; i < bars.length; i++) {
      let hh = -Infinity, ll = Infinity;
      for (let j = 0; j < p; j++) {
        if (bars[i - j].high > hh) hh = bars[i - j].high;
        if (bars[i - j].low < ll) ll = bars[i - j].low;
      }
      raw[i] = hh === ll ? 50 : 100 * (bars[i].close - ll) / (hh - ll);
    }
    return { k: calcSmaSafe(raw, smooth), d: calcSmaSafe(calcSmaSafe(raw, smooth), smooth) };
  }
  function pts(bars, vals) {
    const out = [];
    for (let i = 0; i < bars.length; i++) if (vals[i] != null) out.push({ time: bars[i].time, value: vals[i] });
    return out;
  }

  function mkLine(pane, pIdx, opts) {
    const data = opts.data; delete opts.data;
    const s = pane.chart.addSeries(LightweightCharts.LineSeries, Object.assign({
      lineWidth: 1.6, priceLineVisible: false, lastValueVisible: false,
      crosshairMarkerVisible: false,
    }, opts), pIdx);
    if (data && data.length) { try { s.setData(data); } catch (e) { /* non-monotonic guard */ } }
    return s;
  }
  function mkOscPane(pane, pIdx) {
    try {
      const ps = pane.chart.panes();
      if (ps[pIdx] && ps[pIdx].setHeight) ps[pIdx].setHeight(84);
    } catch (e) { /* pane api unavailable */ }
  }

  /** Build ONE study on the pane. paneIndex 0 = price overlay, ≥1 = own
   *  oscillator sub-pane. Deterministic order keeps pane indexes stable. */
  function buildStudy(pane, st, paneIndex) {
    const def = STUDIES[st.id];
    if (!def || !pane.bars.length) return;
    const t = themeColors();
    const series = [];
    const bars = pane.bars;
    if (st.id === 'sma' || st.id === 'wma') {
      const vals = st.id === 'sma' ? calcSma(closes(bars), 50) : calcWma(closes(bars), 20);
      series.push(mkLine(pane, 0, { color: def.color, data: pts(bars, vals) }));
    } else if (st.id === 'ema') {
      series.push(mkLine(pane, 0, { color: def.color, data: pts(bars, calcEma(closes(bars), 21)) }));
    } else if (st.id === 'bb') {
      const c = closes(bars), m = calcSma(c, 20);
      const sd = calcRollStd(c, 20, m);
      const up = m.map((x, i) => (x == null || sd[i] == null) ? null : x + 2 * sd[i]);
      const lo = m.map((x, i) => (x == null || sd[i] == null) ? null : x - 2 * sd[i]);
      series.push(mkLine(pane, 0, { color: '#8b93a5', lineWidth: 1.2, data: pts(bars, m) }));
      series.push(mkLine(pane, 0, { color: def.color, lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, data: pts(bars, up) }));
      series.push(mkLine(pane, 0, { color: def.color, lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, data: pts(bars, lo) }));
    } else if (st.id === 'vwap') {
      series.push(mkLine(pane, 0, { color: def.color, lineWidth: 1.4, data: pts(bars, calcVwapTp(bars)) }));
    } else if (st.id === 'rsi') {
      const s = mkLine(pane, 1, { color: def.color, lineWidth: 1.6, data: pts(bars, calcRsi(closes(bars), 14)) });
      series.push(s);
      try {
        s.createPriceLine({ price: 70, color: 'rgba(255,93,93,.55)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: false, title: '' });
        s.createPriceLine({ price: 30, color: 'rgba(13,179,135,.55)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: false, title: '' });
      } catch (e) { /* older build */ }
      mkOscPane(pane, 1);
    } else if (st.id === 'macd') {
      const c = closes(bars);
      const e12 = calcEma(c, 12), e26 = calcEma(c, 26);
      const macd = c.map((_, i) => (e12[i] == null || e26[i] == null) ? null : e12[i] - e26[i]);
      const compact = [], idx = [];
      for (let i = 0; i < macd.length; i++) if (macd[i] != null) { compact.push(macd[i]); idx.push(i); }
      const sigVals = calcEma(compact, 9);
      const sig = new Array(macd.length).fill(null);
      for (let i = 0; i < idx.length; i++) if (sigVals[i] != null) sig[idx[i]] = sigVals[i];
      const hist = macd.map((x, i) => (x == null || sig[i] == null) ? null : x - sig[i]);
      try {
        const hs = pane.chart.addSeries(LightweightCharts.HistogramSeries, {
          priceLineVisible: false, lastValueVisible: false,
        }, 1);
        hs.setData(bars.map((b, i) => hist[i] == null ? null : { time: b.time, value: hist[i], color: hist[i] >= 0 ? t.up : t.down }).filter(Boolean));
        series.push(hs);
      } catch (e) { /* histogram unavailable */ }
      series.push(mkLine(pane, 1, { color: def.color, data: pts(bars, macd) }));
      series.push(mkLine(pane, 1, { color: '#a06bff', lineWidth: 1.3, data: pts(bars, sig) }));
      mkOscPane(pane, 1);
    } else if (st.id === 'stoch') {
      const sk = calcStoch(bars, 14, 3);
      const ks = mkLine(pane, 1, { color: def.color, data: pts(bars, sk.k) });
      series.push(ks);
      series.push(mkLine(pane, 1, { color: '#e9b64c', lineWidth: 1.3, data: pts(bars, sk.d) }));
      try {
        ks.createPriceLine({ price: 80, color: 'rgba(255,93,93,.55)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: false, title: '' });
        ks.createPriceLine({ price: 20, color: 'rgba(13,179,135,.55)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: false, title: '' });
      } catch (e) { /* older build */ }
      mkOscPane(pane, 1);
    } else if (st.id === 'atr') {
      series.push(mkLine(pane, 1, { color: def.color, data: pts(bars, calcAtr(bars, 14)) }));
      mkOscPane(pane, 1);
    }
    pane.studies[st.id] = series;
  }

  /** Full study teardown + rebuild — cheap enough (≤2000 bars) to run on
   *  every data/theme change and it keeps pane indexes deterministic. */
  function rebuildStudies(pane) {
    if (!pane.studies) return;
    for (const id of Object.keys(pane.studies)) {
      for (const s of pane.studies[id]) { try { pane.chart.removeSeries(s); } catch (e) { /* gone */ } }
    }
    pane.studies = {};
    try {
      const ps = typeof pane.chart.panes === 'function' ? pane.chart.panes() : [];
      for (let i = ps.length - 1; i >= 1; i--) { try { pane.chart.removePane(i); } catch (e) { /* auto-collapse */ } }
    } catch (e) { /* no panes api */ }
    let osc = 0;
    for (const st of pane.studyDefs) {
      const def = STUDIES[st.id];
      if (!def) continue;
      try { buildStudy(pane, st, def.overlay ? 0 : ++osc); } catch (e) { /* one bad study never breaks the pane */ }
    }
    syncIndBadge(pane);
  }

  const studyTimers = {};    // slot -> debounce timer for live kline updates
  function scheduleStudies(pane) {
    if (studyTimers[pane.slot]) return;
    studyTimers[pane.slot] = setTimeout(() => {
      delete studyTimers[pane.slot];
      if (panes[pane.slot] === pane) rebuildStudies(pane);
    }, 1200);
  }

  function syncIndBadge(pane) {
    try {
      const b = pane.el.querySelector('.mc-ind-btn');
      if (!b) return;
      const n = pane.studyDefs.length;
      b.classList.toggle('on', n > 0);
      b.title = n ? 'Studies (' + n + ') — ' + pane.studyDefs.map((s) => STUDIES[s.id] ? STUDIES[s.id].label : s.id).join(', ') + ' — click to change'
                  : 'Studies — add SMA, EMA, Bollinger, RSI, MACD and more to this chart';
    } catch (e) { /* ignore */ }
  }

  function openIndMenu(pane) {
    closeMenu();
    ensureMenuCss();
    ensureMcIndCss();
    const m = document.createElement('div');
    m.className = 'mc-menu mc-menu-ind';
    let html = '<div class="mc-menu-g">Studies on this chart</div>';
    for (const id of STUDY_ORDER) {
      const def = STUDIES[id];
      const on = pane.studyDefs.some((s) => s.id === id);
      html += '<button type="button" class="mc-menu-row' + (on ? ' on' : '') + '" data-ind="' + id + '">' +
        '<span class="mc-menu-id"><span class="mc-ind-swatch" style="background:' + def.color + '"></span></span>' +
        '<span class="mc-menu-name">' + esc(def.label) + (on ? ' — added' : '') + '</span>' +
        '</button>';
    }
    m.innerHTML = html;
    document.body.appendChild(m);
    menuEl = m;
    menuFor = pane;
    menuKind = 'ind';
    placeMenu(m, pane.el.querySelector('.mc-ind-btn'));
    m.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ind]');
      if (!b) return;
      e.stopPropagation();
      const id = b.getAttribute('data-ind');
      const has = pane.studyDefs.some((s) => s.id === id);
      pane.studyDefs = has ? pane.studyDefs.filter((s) => s.id !== id) : pane.studyDefs.concat([{ id: id }]);
      state.inds[pane.slot] = pane.studyDefs;
      saveState();
      rebuildStudies(pane);
      b.classList.toggle('on', !has);
      const nm = b.querySelector('.mc-menu-name');
      if (nm) nm.textContent = STUDIES[id].label + (!has ? ' — added' : '');
      toast(has ? STUDIES[id].label + ' removed from this chart' : STUDIES[id].label + ' added to this chart');
    });
    m.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
    setTimeout(() => document.addEventListener('click', onDocClick), 0);
  }

  // ==================================================================

  function makeSeries(pane) {
    if (pane.series) {
      try { pane.chart.removeSeries(pane.series); } catch (e) { /* chart gone */ }
      pane.series = null;
    }
    const t = themeColors();
    const sym = C.getSymbol(pane.symId);
    const p = sym ? sym.precision : 2;
    if (C.state.chartType === 'hollow' || C.state.chartType === 'candles') {
      // 'candles' = classic filled bodies; 'hollow' = palette-driven
      // body fill (edition default: transparent up body)
      pane.series = pane.chart.addSeries(LightweightCharts.CandlestickSeries, {
        upColor: C.state.chartType === 'candles' ? t.up : t.hollowUp,
        downColor: t.down,
        borderUpColor: t.up, borderDownColor: t.down,
        wickUpColor: t.up, wickDownColor: t.down,
        borderVisible: true,
        priceLineVisible: true,
        priceLineColor: t.priceLine,
        lastValueVisible: true,
      });
    } else {
      pane.series = pane.chart.addSeries(LightweightCharts.LineSeries, {
        color: t.line,
        lineWidth: 2,
      });
    }
    try {
      pane.series.applyOptions({ priceFormat: { type: 'price', precision: p, minMove: 1 / Math.pow(10, p) } });
    } catch (e) { /* older build */ }
    if (pane.bars.length) pane.series.setData(pane.bars.map(toPoint));
  }

  function applyTheme(pane) {
    const t = themeColors();
    pane.chart.applyOptions({
      layout: { background: { type: 'solid', color: t.bg }, textColor: t.text },
      grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
      rightPriceScale: { borderColor: t.border },
      timeScale: { borderColor: t.border },
    });
    makeSeries(pane);
    rebuildStudies(pane);   // v54 — MACD histogram + line colors follow the palette
  }

  function refreshHead(pane) {
    const sym = C.getSymbol(pane.symId);
    const idEl = pane.el.querySelector('.mc-sym-id');
    const tfEl = pane.el.querySelector('.mc-tf');
    const priceEl = pane.el.querySelector('.mc-price');
    const chgEl = pane.el.querySelector('.mc-chg');
    if (!sym) { if (idEl) idEl.textContent = '—'; return; }
    if (idEl) idEl.textContent = sym.id;
    if (tfEl) {
      tfEl.textContent = paneTf(pane).label;
      const btn = pane.el.querySelector('.mc-tf-btn');
      if (btn) btn.title = pane.tf
        ? paneTf(pane).label + ' — this chart runs its own timeframe (click to change)'
        : paneTf(pane).label + ' — following the main chart (click to detach)';
    }
    const last = pane.bars.length ? pane.bars[pane.bars.length - 1] : null;
    if (last && priceEl) {
      const p = sym.precision;
      priceEl.textContent = C.fmtPrice(last.close, p);
      const chg = last.open ? ((last.close - last.open) / last.open) * 100 : 0;
      if (chgEl) {
        chgEl.textContent = C.fmtPct(chg);
        chgEl.className = 'mc-chg ' + (chg >= 0 ? 'up' : 'down');
      }
    } else if (priceEl && pane.err) {
      priceEl.textContent = '—';
      priceEl.title = pane.err;
      // v60.6 — show the failure INSIDE the dead pane: hover-only title
      // text was invisible on touch and easy to miss on desktop.
      let msgEl = pane.el.querySelector('.mc-pane-err');
      if (!msgEl) {
        msgEl = document.createElement('div');
        msgEl.className = 'mc-pane-err';
        msgEl.setAttribute('role', 'status');
        pane.el.appendChild(msgEl);
      }
      msgEl.textContent = String(pane.err).slice(0, 160);
      msgEl.hidden = false;
    } else {
      const msgEl = pane.el && pane.el.querySelector('.mc-pane-err');
      if (msgEl) msgEl.hidden = true;
    }
  }

  async function loadPane(pane) {
    const seq = ++pane.seq;
    const symId = pane.symId;
    const tfId = paneTfId(pane);
    pane.err = null;
    pane.busy = true;
    try {
      // honest:true — pane (re)loads are user-driven (TASK 60 breaker note)
      const list = await C.getKlines(symId, tfId, { honest: true });
      if (seq !== pane.seq || panes[pane.slot] !== pane) return; // stale / pane destroyed
      pane.bars = list.slice(-2000);
      if (pane.series) {
        pane.series.setData(pane.bars.map(toPoint));
        try { pane.chart.timeScale().scrollToRealTime(); } catch (e) { /* ignore */ }
      }
      refreshHead(pane);
      rebuildStudies(pane);   // v54 — studies recompute on the pane's fresh bars
    } catch (e) {
      if (seq !== pane.seq || panes[pane.slot] !== pane) return;
      pane.err = (e && e.message) || 'Data error';
      refreshHead(pane);
    } finally {
      pane.busy = false;
    }
  }

  function createPane(slot) {
    const el = document.createElement('div');
    el.className = 'mc-pane';
    el.id = 'mc-pane-' + slot;
    el.innerHTML =
      '<div class="mc-head">' +
      '<button type="button" class="mc-sym" title="Change instrument"><span class="mc-sym-id">—</span>' +
      '<svg class="mc-caret" viewBox="0 0 24 24" width="9" height="9"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>' +
      '</button>' +
      '<button type="button" class="mc-tf-btn" title="Timeframe"><span class="mc-tf"></span>' +
      '<svg class="mc-caret" viewBox="0 0 24 24" width="8" height="8"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>' +
      '</button>' +
      '<button type="button" class="mc-tf-btn mc-ind-btn" title="Studies — add SMA, EMA, Bollinger, RSI, MACD and more to this chart"><span class="mc-ind-fx">fx</span></button>' +
      '<span class="mc-price">—</span>' +
      '<span class="mc-chg"></span>' +
      '</div>' +
      '<div class="mc-host"></div>';
    area.appendChild(el);
    const t = themeColors();
    const chart = LightweightCharts.createChart(el.querySelector('.mc-host'), {
      autoSize: true,
      layout: {
        background: { type: 'solid', color: t.bg },
        textColor: t.text,
        fontFamily: "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
        attributionLogo: false,
      },
      grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
      rightPriceScale: { borderColor: t.border },
      timeScale: { borderColor: t.border, timeVisible: true, secondsVisible: false, rightOffset: 3 },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: '#9aa2b1', labelBackgroundColor: '#1a1f2e' },
        horzLine: { color: '#9aa2b1', labelBackgroundColor: '#1a1f2e' },
      },
    });
    const pane = {
      slot: slot,
      el: el,
      chart: chart,
      series: null,
      symId: state.syms[slot] || null,
      tf: (typeof state.tfs[slot] === 'string' && C.getTf(state.tfs[slot])) ? state.tfs[slot] : null,
      bars: [],
      seq: ++seqCounter,
      busy: false,
      err: null,
      studies: {},
      studyDefs: Array.isArray(state.inds[slot]) ? state.inds[slot].filter((s) => s && STUDIES[s.id]) : [],
    };
    if (!pane.symId || !C.getSymbol(pane.symId) || paneSyms().has(pane.symId)) {
      pane.symId = defaultSym(slot);
      state.syms[slot] = pane.symId;
      saveState();
    }
    panes[slot] = pane;
    makeSeries(pane);
    el.querySelector('.mc-sym').addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuFor === pane && menuKind === 'sym') closeMenu(); else openMenu(pane);
    });
    el.querySelector('.mc-tf-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuFor === pane && menuKind === 'tf') closeMenu(); else openTfMenu(pane);
    });
    el.querySelector('.mc-ind-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuFor === pane && menuKind === 'ind') closeMenu(); else openIndMenu(pane);
    });
    refreshHead(pane);
    loadPane(pane);
    return pane;
  }

  function destroyPane(slot) {
    const p = panes[slot];
    if (!p) return;
    try { p.chart.remove(); } catch (e) { /* already gone */ }
    p.el.remove();
    delete panes[slot];
  }

  function setPaneSym(pane, symId) {
    if (!C.getSymbol(symId) || pane.symId === symId) return;
    pane.symId = symId;
    pane.bars = [];
    pane.err = null;
    state.syms[pane.slot] = symId;
    saveState();
    makeSeries(pane);
    refreshHead(pane);
    loadPane(pane);
  }

  /** Set a pane's own timeframe (tfId = null → follow the main chart). */
  function setPaneTf(pane, tfId) {
    tfId = tfId || null;
    if (pane.tf === tfId) return;
    pane.tf = tfId;
    pane.bars = [];
    pane.err = null;
    state.tfs[pane.slot] = tfId;
    saveState();
    makeSeries(pane);
    refreshHead(pane);
    loadPane(pane);
  }

  // ------------------------------------------------------------------
  // Instrument + timeframe menus — instruments list every COREX.SYMBOLS
  // entry, grouped; new symbols added via the rail Edit feature appear
  // here automatically. The timeframe menu offers 1m…1D plus "Follow
  // main chart". One menu is open at a time (menuKind tracks which).
  // ------------------------------------------------------------------
  let menuFor = null;
  let menuKind = null; // 'sym' | 'tf'
  function onDocClick(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
  let menuEl = null;
  function closeMenu() {
    if (menuEl) menuEl.remove();
    menuEl = null;
    menuFor = null;
    menuKind = null;
    document.removeEventListener('click', onDocClick);
  }
  /** Clamp an open menu to the viewport, anchored under `anchor`. */
  function placeMenu(m, anchor) {
    const r = anchor.getBoundingClientRect();
    const mw = m.offsetWidth || 280;
    const mh = m.offsetHeight || 300;
    let left = Math.round(r.left);
    if (left + mw > window.innerWidth - 8) left = Math.round(window.innerWidth - mw - 8);
    if (left < 8) left = 8;
    let top = Math.round(r.bottom + 6);
    if (top + mh > window.innerHeight - 8) top = Math.round(r.top - mh - 6);
    if (top < 8) top = 8;
    m.style.left = left + 'px';
    m.style.top = top + 'px';
  }
  /** Big catalogs (crypto page: 1,300+ pairs) get a search box and a
   *  rendered-row cap so the pane menu stays instant. */
  const MENU_CAP = 150;
  let menuCssDone = false;
  function ensureMenuCss() {
    if (menuCssDone) return;
    menuCssDone = true;
    const st = document.createElement('style');
    st.textContent =
      '.mc-menu-search{padding:2px 4px 6px;position:sticky;top:-6px;background:var(--panel);z-index:1}' +
      '.mc-menu-search input{width:100%;box-sizing:border-box;border:1px solid var(--border);background:var(--field);' +
      'color:var(--text);border-radius:8px;padding:7px 9px;font-size:12px;font-family:var(--font);outline:none}' +
      '.mc-menu-search input:focus{border-color:var(--accent)}' +
      '.mc-menu-cap{font-size:10.5px;color:var(--text-2);padding:7px 9px 5px;text-align:center}';
    document.head.appendChild(st);
  }
  function openMenu(pane) {
    closeMenu();
    ensureMenuCss();
    const m = document.createElement('div');
    m.className = 'mc-menu';
    const searchable = C.SYMBOLS.length > 40;
    m.innerHTML = (searchable
      ? '<div class="mc-menu-search"><input type="text" placeholder="Search instrument…" /></div>' : '') +
      '<div class="mc-menu-rows"></div>';
    const rowsEl = m.querySelector('.mc-menu-rows');
    /** Group order: C.GROUPS first (terminal catalog), then any further
     *  groups in catalog order — category pages carry their own group
     *  names ('USDT Pairs', 'Indices', …) that C.GROUPS never lists. */
    function orderedGroups() {
      const rest = [];
      const seen = new Set();
      for (const s of C.SYMBOLS) {
        if (s.group && !seen.has(s.group)) { seen.add(s.group); rest.push(s.group); }
      }
      const out = [];
      for (const g of (C.GROUPS || [])) {
        if (seen.has(g)) { out.push(g); seen.delete(g); }
      }
      return out.concat(rest.filter((g) => seen.has(g)));
    }
    function renderRows(q) {
      q = (q || '').trim().toLowerCase();
      let html = '';
      let n = 0;
      let capped = false;
      for (const g of orderedGroups()) {
        const syms = C.SYMBOLS.filter((s) => s.group === g);
        if (!syms.length) continue;
        let gopen = false;
        for (const s of syms) {
          if (q && s.id.toLowerCase().indexOf(q) === -1 && String(s.name || '').toLowerCase().indexOf(q) === -1) continue;
          if (!gopen) { html += '<div class="mc-menu-g">' + esc(g) + '</div>'; gopen = true; }
          html += '<button type="button" class="mc-menu-row' + (s.id === pane.symId ? ' on' : '') + '" data-sym="' + esc(s.id) + '">' +
            '<span class="mc-menu-id">' + esc(s.id) + '</span>' +
            '<span class="mc-menu-name">' + esc(s.name) + '</span>' +
            '</button>';
          if (++n >= MENU_CAP) { capped = true; break; }
        }
        if (capped) break;
      }
      if (capped) html += '<div class="mc-menu-cap">' + (searchable ? 'Refine the search to see more…' : 'Showing the first ' + MENU_CAP + ' instruments') + '</div>';
      rowsEl.innerHTML = html || '<div class="mc-menu-cap">No matches</div>';
    }
    renderRows('');
    const search = m.querySelector('.mc-menu-search input');
    if (search) search.addEventListener('input', () => renderRows(search.value));
    document.body.appendChild(m);
    menuEl = m;
    menuFor = pane;
    menuKind = 'sym';
    placeMenu(m, pane.el.querySelector('.mc-sym'));
    m.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sym]');
      if (!b) return;
      e.stopPropagation();
      setPaneSym(pane, b.getAttribute('data-sym'));
      closeMenu();
    });
    m.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
    setTimeout(() => document.addEventListener('click', onDocClick), 0);
  }
  function openTfMenu(pane) {
    closeMenu();
    const m = document.createElement('div');
    m.className = 'mc-menu mc-menu-tf';
    let html = '<div class="mc-menu-g">Timeframe</div>';
    html += '<button type="button" class="mc-menu-row' + (pane.tf ? '' : ' on') + '" data-tf="">' +
      '<span class="mc-menu-id">—</span>' +
      '<span class="mc-menu-name">Follow main chart</span>' +
      '</button>';
    for (const t of C.TIMEFRAMES) {
      html += '<button type="button" class="mc-menu-row' + (pane.tf === t.id ? ' on' : '') + '" data-tf="' + t.id + '">' +
        '<span class="mc-menu-id">' + esc(t.label) + '</span>' +
        '<span class="mc-menu-name">' + (pane.tf === t.id ? 'this chart' : '') + '</span>' +
        '</button>';
    }
    m.innerHTML = html;
    document.body.appendChild(m);
    menuEl = m;
    menuFor = pane;
    menuKind = 'tf';
    placeMenu(m, pane.el.querySelector('.mc-tf-btn'));
    m.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tf]');
      if (!b) return;
      e.stopPropagation();
      setPaneTf(pane, b.getAttribute('data-tf'));
      closeMenu();
    });
    m.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
    setTimeout(() => document.addEventListener('click', onDocClick), 0);
  }

  // ------------------------------------------------------------------
  // Layout — CSS classes re-anchor #chart-host (pane 1, top-left in
  // every layout) and place the secondary panes; the drawing overlay
  // canvas follows the main host via its own ResizeObserver.
  // ------------------------------------------------------------------
  const LAYOUT_LABEL = { 1: '1 chart', 2: '2 columns', 3: '2 rows', 4: '4 charts', 6: '6 charts' };
  function applyLayout() {
    const n = state.layout;
    area.classList.remove('mc-2', 'mc-2v', 'mc-4', 'mc-6');
    if (n === 2) area.classList.add('mc-2');
    if (n === 3) area.classList.add('mc-2v');
    if (n === 4) area.classList.add('mc-4');
    if (n === 6) area.classList.add('mc-6');
    btn.classList.toggle('active', n > 1);
    btn.setAttribute('aria-pressed', n > 1 ? 'true' : 'false');
    btn.title = 'Multi-chart layout — ' + (LAYOUT_LABEL[n] || '1 chart') +
      ' (pick a layout · each chart keeps its own instrument and timeframe)';
    const WANTED = { 2: [2], 3: [2, 3], 4: [2, 3, 4], 6: [2, 3, 4, 5, 6] };
    const wanted = WANTED[n] || [];
    for (const k of Object.keys(panes)) {
      if (wanted.indexOf(Number(k)) === -1) destroyPane(Number(k));
    }
    for (const slot of wanted) if (!panes[slot]) createPane(slot);
    if (n > 1 && !pollTimer) pollTimer = setInterval(pollTick, 10000);
    if (n === 1 && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    saveState();
    // let the CSS layout settle, then nudge toolbar reflow + any
    // resize-dependent plumbing (drawings canvas follows on its own)
    requestAnimationFrame(() => {
      try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
    });
  }

  function pollTick() {
    if (document.hidden || state.layout === 1) return;
    for (const k in panes) {
      const p = panes[k];
      if (p && !p.busy) loadPane(p);
    }
  }

  // ------------------------------------------------------------------
  // Layout popover (Task 50) — the old 1 -> 2 -> 4 click-cycle is now a
  // 2.0-style popover with layout tiles: 1 chart, 2 columns, 2 rows,
  // 4-grid and 6-grid. The active tile is highlighted; choice persists.
  // ------------------------------------------------------------------
  let popEl = null;
  function closePop() {
    if (popEl) popEl.remove();
    popEl = null;
    document.removeEventListener('click', onDocClickPop);
  }
  function onDocClickPop(e) {
    if (popEl && !popEl.contains(e.target) && !btn.contains(e.target)) closePop();
  }
  const LAYOUTS = [
    { id: 1, label: '1 chart', cells: 1, cls: 't1' },
    { id: 2, label: '2 columns', cells: 2, cls: 't2c' },
    { id: 3, label: '2 rows', cells: 2, cls: 't2r' },
    { id: 4, label: '4 grid', cells: 4, cls: 't4' },
    { id: 6, label: '6 grid', cells: 6, cls: 't6' },
  ];
  function openPop() {
    if (popEl) { closePop(); return; }
    const m = document.createElement('div');
    m.className = 'mc-layout-pop';
    let html = '<div class="mc-pop-title">Layout</div><div class="mc-pop-tiles">';
    for (const L of LAYOUTS) {
      html += '<button type="button" class="mc-tile' + (state.layout === L.id ? ' on' : '') + '" data-lay="' + L.id + '">' +
        '<span class="mc-tile-diag ' + L.cls + '">';
      for (let i = 0; i < L.cells; i++) html += '<i></i>';
      html += '</span><span class="mc-tile-label">' + L.label + '</span></button>';
    }
    html += '</div><div class="mc-pop-note">Each chart picks its own instrument and timeframe — the main chart (top-left) keeps drawings, studies and trading.</div>';
    m.innerHTML = html;
    document.body.appendChild(m);
    popEl = m;
    const r = btn.getBoundingClientRect();
    const mw = m.offsetWidth || 250;
    const mh = m.offsetHeight || 190;
    let left = Math.round(r.left);
    if (left + mw > window.innerWidth - 8) left = Math.round(window.innerWidth - mw - 8);
    if (left < 8) left = 8;
    let top = Math.round(r.bottom + 6);
    if (top + mh > window.innerHeight - 8) top = Math.round(r.top - mh - 6);
    if (top < 8) top = 8;
    m.style.left = left + 'px';
    m.style.top = top + 'px';
    m.addEventListener('click', (e) => {
      const t = e.target.closest('[data-lay]');
      if (!t) return;
      e.stopPropagation();
      state.layout = parseInt(t.getAttribute('data-lay'), 10);
      applyLayout();
      closePop();
      toast(state.layout === 1
        ? 'Multi-chart off'
        : 'Multi-chart: ' + (LAYOUT_LABEL[state.layout] || '') + ' — use the instrument chip on each chart');
    });
    m.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePop(); });
    setTimeout(() => document.addEventListener('click', onDocClickPop), 0);
  }
  btn.addEventListener('click', (e) => { e.stopPropagation(); openPop(); });

  // ------------------------------------------------------------------
  // Bus wiring
  // ------------------------------------------------------------------
  C.on('tf-changed', () => {
    // panes running their OWN timeframe stay detached; the rest follow
    for (const k in panes) {
      const p = panes[k];
      if (p && !p.tf) { refreshHead(p); loadPane(p); }
    }
  });
  C.on('charttype-changed', () => {
    for (const k in panes) if (panes[k]) makeSeries(panes[k]);
  });
  C.on('symbols-changed', () => {
    for (const k of Object.keys(panes)) {
      const p = panes[k];
      if (!p) continue;
      if (!C.getSymbol(p.symId)) {
        p.symId = defaultSym(p.slot);
        state.syms[p.slot] = p.symId;
        saveState();
        p.bars = [];
        makeSeries(p);
        refreshHead(p);
        loadPane(p);
      }
    }
  });
  // live price chip for server-proxied feeds (OANDA / Yahoo rail quotes)
  C.on('quote', (q) => {
    if (!q || !q.id) return;
    for (const k in panes) {
      const p = panes[k];
      if (!p || p.symId !== q.id) continue;
      const sym = C.getSymbol(p.symId);
      const priceEl = p.el.querySelector('.mc-price');
      const chgEl = p.el.querySelector('.mc-chg');
      if (priceEl && sym && Number.isFinite(q.price)) {
        priceEl.textContent = C.fmtPrice(q.price, sym.precision);
        priceEl.title = '';
      }
      if (chgEl && Number.isFinite(q.changePct)) {
        chgEl.textContent = C.fmtPct(q.changePct);
        chgEl.className = 'mc-chg ' + (q.changePct >= 0 ? 'up' : 'down');
      }
    }
  });
  // funding-rate tooltip on perp panes — hover the price chip of a .P
  // instrument to see the current funding rate + next settlement time
  // (data comes from data.js's fapi /premiumIndex poll)
  C.on('funding', (f) => {
    if (!f || !f.id) return;
    for (const k in panes) {
      const p = panes[k];
      if (!p || p.symId !== f.id) continue;
      const sym = C.getSymbol(p.symId);
      const priceEl = p.el.querySelector('.mc-price');
      if (priceEl && sym) {
        const pct = f.rate * 100;
        priceEl.title = 'Perpetual funding ' + (pct > 0 ? '+' : '') + pct.toFixed(Math.abs(pct) >= 0.1 ? 3 : 4) + '%' +
          (f.next ? ' per interval · next settlement ' + new Date(f.next).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ' per interval');
      }
    }
  });
  // live last-bar merge for symbols on the Binance websockets
  C.on('kline', (kk) => {
    if (!kk || state.layout === 1) return;
    for (const k in panes) {
      const p = panes[k];
      if (!p || p.symId !== kk.id || kk.tf !== paneTfId(p) || !p.bars.length || !p.series) continue;
      const bar = { time: kk.time, open: kk.open, high: kk.high, low: kk.low, close: kk.close };
      const last = p.bars[p.bars.length - 1];
      if (bar.time === last.time) p.bars[p.bars.length - 1] = bar;
      else if (bar.time > last.time) { p.bars.push(bar); if (p.bars.length > 2000) p.bars.shift(); }
      else continue;
      try { p.series.update(toPoint(bar)); } catch (e) { /* series gone */ }
      refreshHead(p);
      scheduleStudies(p);   // v54 — studies follow the pane's live edge
    }
  });

  // follow the user palette (Paint popover) — the popover inputs bubble
  // input events to the document; Reset is a .palette-reset click
  document.addEventListener('input', (e) => {
    if (e.target && e.target.closest && e.target.closest('[data-pk]')) {
      for (const k in panes) if (panes[k]) applyTheme(panes[k]);
    }
  });
  document.addEventListener('click', (e) => {
    if (e.target && e.target.closest && e.target.closest('.palette-reset')) {
      for (const k in panes) if (panes[k]) applyTheme(panes[k]);
    }
  });
  // Paint Pick / Reset / any programmatic repaint — chart.js emits this
  // after the palette changed; re-theme every pane from the main chart
  C.on('palette-changed', () => {
    for (const k in panes) if (panes[k]) applyTheme(panes[k]);
  });

  // ------------------------------------------------------------------
  // Boot + tiny API (used by tests / future panels)
  // ------------------------------------------------------------------
  function paneStudyIdsSafe(pane) { return pane.studyDefs.map((s) => s.id); }
  applyLayout();
  C.mc = {
    set(n) {
      if ([1, 2, 3, 4, 6].indexOf(n) === -1) return;
      state.layout = n;
      applyLayout();
    },
    layout() { return state.layout; },
    paneSym(slot) { return panes[slot] ? panes[slot].symId : null; },
    paneTf(slot) { return panes[slot] ? (panes[slot].tf || null) : null; },
    paneStudies(slot) { return panes[slot] ? paneStudyIdsSafe(panes[slot]) : []; },   // v54 — active study ids on a pane
    paneCount() { return Object.keys(panes).length; },
    /** resolved pane theme — tests / debug: proves which palette key won */
    theme() { return themeColors(); },
  };
})();
