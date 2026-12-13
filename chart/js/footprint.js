/* =========================================================================
 * COREX Terminal — footprint.js (v4)
 * Order-flow toolkit for lightweight-charts v5.
 *
 * FOOTPRINT (per candle, per price row) — Binance engines:
 *  1a. TICKS — Binance aggTrades at ANY zoom (v4: backward-paged from the
 *      newest trade with endTime-only queries, verified live on spot and
 *      futures). Every aggregated trade with price, qty and aggressor
 *      side (m flag, m=false → taker bought). 100% real rows, nothing
 *      modeled. When the whole visible window fits the page budget this
 *      is the only engine used.
 *  1b. HYBRID (v4 — tick by tick, estimated like OANDA) — on dense
 *      windows the page budget covers only the NEWEST bars with real
 *      ticks; everything older keeps the klines engine's real volume
 *      with modeled row spread. Tick-covered bars render exact; the
 *      estimated boundary bars carry an amber underline and a "≈" before
 *      their delta. Badge and note always say which is which.
 *  1c. KLINES — lower-timeframe klines carry volume AND taker-buy base
 *      volume (field 9): real volume + real aggressor split per sub-bar;
 *      row spread modeled (triangular around the sub-bar typical price).
 *      Used alone only when aggTrades is unreachable.
 *  2. ESTIMATED (OANDA / Yahoo) — the feed's own volume. Intraday OANDA
 *     rows come from REAL M1 volume when coverage allows (split still
 *     modeled per sub-bar body bias); otherwise same-TF candles. Badged.
 *  3. NO VOLUME DATA — reported, never invented.
 *
 * CVD — cumulative delta line over the cached windows (normalized to the
 * pane), segments colored by direction. PROFILE — visible-range volume
 * profile (buy/sell split, POC + VAH/VAL) on the right edge. SIGNALS —
 * absorption diamonds, delta-divergence triangles, naked-POC ladder.
 *
 * Colors follow the candles (user-palette aware via chartApi.candleColors),
 * ink-tinted duotone fallback on monochrome themes; Classic mode pins
 * teal/red. State persists in localStorage (corex_footprint_v2).
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  if (!C || C.isEmbed) return;                       // embed widget: no overlay
  if (!document.getElementById('ind-menu')) return;  // no ƒx menu scaffold

  /* ---------------- settings ----------------
   * TASK 62 — every toggle starts OFF (owner: tools open only when the
   * user turns them on). KEY bumped v1→v2 so existing visitors get the
   * new clean defaults exactly once. */
  const KEY = 'corex_footprint_v2';
  const settings = {
    on: false, levels: 24, colorMode: 'candles', imbRatio: 3,
    cvd: false, profile: false, signals: false,
    mini: false, bubbles: false, bubbleT: 2, deltahist: false,
  };
  const IMB_OK = [0, 2, 3, 5];
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s && typeof s === 'object') {
      if (typeof s.on === 'boolean') settings.on = s.on;
      if (Number.isFinite(s.levels)) settings.levels = Math.max(8, Math.min(48, Math.round(s.levels)));
      if (s.colorMode === 'classic' || s.colorMode === 'candles') settings.colorMode = s.colorMode;
      if (IMB_OK.indexOf(s.imbRatio) >= 0) settings.imbRatio = s.imbRatio;   // v3
      else if (s.imbalance === true) settings.imbRatio = 3;                  // v2 back-compat
      else if (s.imbalance === false) settings.imbRatio = 0;
      ['cvd', 'profile', 'signals', 'mini', 'bubbles', 'deltahist'].forEach((k) => { if (typeof s[k] === 'boolean') settings[k] = s[k]; });
      if ([1.5, 2, 3].indexOf(s.bubbleT) >= 0) settings.bubbleT = s.bubbleT;
    }
  } catch (e) { /* ignore */ }
  function saveSettings() {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
  }
  // any consumer of the flow cache (cells, cvd, profile, signals)
  function needData() { return settings.on || settings.cvd || settings.profile || settings.signals; }

  /* ---------------- colors (follow the candle palette) -----------------
   * 'Match candles' mode: buy/sell derive from the chart's LIVE bullish
   * /bearish colors — repainting the candles (Paint button) repaints the
   * footprint. When the theme's candle colors are monochrome (light and
   * dark editions default to black-on-white / white candles) two
   * same-hue sides would be unreadable, so the fallback is a duotone of
   * the classic direction hues tinted toward the theme ink — still
   * candle-harmonized, always distinguishable. 'Classic' mode pins the
   * fixed teal/red pair. ----------------------------------------------------------------------- */
  const CLASSIC = { buy: '#26a69a', sell: '#ef5350' };
  let lastColors = null;
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    return m ? [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)] : null;
  }
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function mixHex(a, b, t) {
    const A = hexToRgb(a), B = hexToRgb(b);
    if (!A || !B) return a;
    return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
  }
  function colorDist(a, b) {
    const A = hexToRgb(a), B = hexToRgb(b);
    if (!A || !B) return 0;
    const dr = A[0] - B[0], dg = A[1] - B[1], db = A[2] - B[2];
    return Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db) / 765;
  }
  const MONO_MIN = 0.18;
  function normHex(h) { const s = String(h || ''); return s.charAt(0) === '#' ? s : '#' + s; }
  function resolveColors(th) {
    if (settings.colorMode === 'classic') {
      return { buy: CLASSIC.buy, sell: CLASSIC.sell, monochrome: false, fromCandles: false };
    }
    let up = null, down = null;
    try {
      if (C.chartApi.candleColors) {
        const cc = C.chartApi.candleColors();
        up = cc && cc.up; down = cc && cc.down;
      }
    } catch (e) { /* older build without the accessor */ }
    if (hexToRgb(up) && hexToRgb(down) && colorDist(up, down) >= MONO_MIN) {
      return { buy: normHex(up), sell: normHex(down), monochrome: false, fromCandles: true };
    }
    return { buy: mixHex(CLASSIC.buy, th.text, 0.3), sell: mixHex(CLASSIC.sell, th.text, 0.3),
             monochrome: true, fromCandles: false };
  }
  function colorsSnapshot() {
    if (lastColors) return lastColors;
    try { return resolveColors(theme()); } catch (e) {
      return { buy: CLASSIC.buy, sell: CLASSIC.sell, monochrome: false, fromCandles: false };
    }
  }
  function theme() {
    let bg = '#ffffff', text = '#1a1f2e';
    try {
      const o = C.chartApi.chart.options();
      bg = (o.layout && o.layout.background && o.layout.background.color) || bg;
      text = (o.layout && o.layout.textColor) || text;
    } catch (e) { /* defaults */ }
    const m = /^#?([0-9a-f]{6})$/i.exec(String(bg));
    let luma = 1;
    if (m) {
      const c = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
      luma = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    }
    return { dark: luma <= 0.5, bg, text };
  }
  function rgba(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex);
    if (!m) return hex;
    return 'rgba(' + parseInt(m[1].slice(0, 2), 16) + ',' + parseInt(m[1].slice(2, 4), 16) +
      ',' + parseInt(m[1].slice(4, 6), 16) + ',' + a + ')';
  }
  function fmtVol(v) {
    if (!Number.isFinite(v)) return '';
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return String(Math.round(v));
  }
  function fmtDelta(d) { return (d > 0 ? '+' : '') + fmtVol(d); }

  /* ---------------- data mode per symbol ---------------- */
  // TASK 60: these maps MUST cover the FULL timeframe catalog (1s…1w).
  // A missing entry reports "No volume data" and the footprint goes
  // completely invisible on that TF — exactly what happened on the
  // 1s / 30m / 2h / 1w pills added with the deep-flow era.
  //   [subInterval, subBarsPerCandle] — lower-TF klines carry real
  //   volume + taker-buy split (k[5] / k[9]). 1s rows are their own
  //   sub-bar; 1w uses 4h (168 sub-bars of 1h would overflow the pager).
  const BASE_SPOT = { '1s': ['1s', 1], '1m': ['1s', 60], '5m': ['1s', 300], '15m': ['1m', 15], '30m': ['1m', 30], '1h': ['1m', 60], '2h': ['5m', 24], '4h': ['15m', 16], '1d': ['1h', 24], '1w': ['4h', 42] };
  const BASE_FUT  = { '1s': ['1m', 1], '1m': ['1m', 1],  '5m': ['1m', 5],   '15m': ['1m', 15], '30m': ['1m', 30], '1h': ['5m', 12], '2h': ['5m', 24], '4h': ['15m', 16], '1d': ['1h', 24], '1w': ['4h', 42] };
  const OANDA_GRAN = { '1m': 'M1', '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': 'H1', '2h': 'H2', '4h': 'H4', '1d': 'D', '1w': 'W' };

  function modeFor(sym) {
    if (!sym) return { kind: 'novol', label: 'No symbol' };
    if (sym.source === 'binance-spot' || sym.source === 'binance-fut') {
      const map = sym.source === 'binance-spot' ? BASE_SPOT : BASE_FUT;
      const base = map[C.state.tf];
      if (!base) return { kind: 'novol', label: 'No volume data' };
      return { kind: 'flow', label: 'Order flow · Binance', base: base[0], subs: base[1],
        fut: sym.source === 'binance-fut', binance: sym.binanceSymbol };
    }
    if (sym.source === 'oanda') return { kind: 'est', label: 'Estimated · OANDA tick volume', src: 'oanda' };
    if (sym.source === 'yahoo') return { kind: 'est', label: 'Estimated · exchange volume', src: 'yahoo' };
    return { kind: 'novol', label: 'No volume data' };
  }

  /* ---------------- fetchers ---------------- */
  const BIN_SPOT = ['https://api.binance.com/api/v3', 'https://data-api.binance.vision/api/v3'];
  const BIN_FUT = 'https://fapi.binance.com/fapi/v1';
  let binHost = 0;
  async function binanceGet(path, ms) {
    const fut = path.startsWith('/fapi/');
    const url0 = fut ? BIN_FUT + path.slice(5) : null;
    let lastStatus = 0;
    const tries = fut ? 2 : BIN_SPOT.length;   // spot: one try per mirror · fut: pause-retry (429/418)
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt) await new Promise((res) => setTimeout(res, 900));   // brief pause between tries
      const url = fut ? url0 : BIN_SPOT[binHost % BIN_SPOT.length] + path;
      const r = await C.fetchJSON(url, ms || 12000);
      if (r.ok && r.json && Array.isArray(r.json)) return r.json;
      lastStatus = r.status || 0;
      if (!fut) binHost++;                     // spot: rotate to the next mirror
    }
    throw new Error(lastStatus ? 'Binance HTTP ' + lastStatus : 'Binance fetch failed');
  }

  /* --- engine A: aggTrades (tick-exact footprint, any zoom) ------------ */
  // v4 — BACKWARD pager: pages from the newest trade toward the window
  // start with endTime-only queries (verified live 2026-10-30 on spot and
  // futures: both return the newest ≤1000 aggTrades before endTime,
  // ascending). Whatever the page budget covers renders tick-exact; when
  // the budget runs out on a dense window the caller merges the tick tail
  // with the klines engine's estimated rows (hybrid) instead of dropping
  // ticks entirely — the OANDA-mode philosophy: real where coverage
  // allows, modeled elsewhere, badge always honest.
  // Returns { trades, full, tail }: trades = candle time → [{p,q,buy}];
  // full = the whole window is tick-covered; tail = oldest raw tick ms
  // ingested (0 when full). Throws on fetch errors (caller falls back).
  const TRADE_CAP = { spot: 24, fut: 12 };   // close zoom: whole-window budget
  const TAIL_CAP = { spot: 10, fut: 4 };     // wide zoom: tick-tail budget
  async function fetchTickBack(md, t0, t1, tfSec, budget) {
    const startMs = t0 * 1000, endMs = t1 * 1000 + tfSec * 1000 - 1;
    const trades = new Map();                       // candle time -> [{p,q,buy}]
    let cursorEnd = endMs, tail = 0, full = false;
    for (let page = 0; page < budget; page++) {
      const path = (md.fut ? '/fapi/aggTrades?' : '/aggTrades?') +
        'symbol=' + encodeURIComponent(md.binance) + '&endTime=' + cursorEnd + '&limit=1000';
      const rows = await binanceGet(path, 12000);
      if (!rows || !rows.length) { full = true; break; }        // nothing older at all
      for (const tr of rows) {
        const t = Math.floor(tr.T / 1000 / tfSec) * tfSec;
        if (t < t0 - 1 || t > t1 + 1) continue;
        let arr = trades.get(t);
        if (!arr) { arr = []; trades.set(t, arr); }
        arr.push({ p: +tr.p, q: +tr.q, buy: !tr.m });
        if (!tail || tr.T < tail) tail = tr.T;
      }
      if (rows.length < 1000) { full = true; break; }           // history drained
      if (rows[0].T <= startMs) { full = true; break; }         // window start reached
      cursorEnd = rows[0].T - 1;
    }
    return { trades, full, tail };
  }

  /* --- engine B: lower-TF klines (real volume + taker split) ----------- */
  const BASE_MS = { '1s': 1000, '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000 };

  async function fetchFlow(md, t0, t1, tfSec) {
    const out = new Map();
    const endMs = t1 * 1000 + tfSec * 1000 - 1;
    let start = t0 * 1000;
    for (let page = 0; page < 14; page++) {
      const q = (md.fut ? '/fapi/klines' : '/klines') +
        '?symbol=' + encodeURIComponent(md.binance) +
        '&interval=' + md.base + '&limit=1000&startTime=' + start + '&endTime=' + endMs;
      const rows = await binanceGet(q, 12000);
      for (const k of rows) {
        const t = Math.floor(k[0] / 1000);
        const v = parseFloat(k[5]) || 0;
        const buy = Math.min(parseFloat(k[9]) || 0, v);
        out.set(t, { o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]), v, buy });
      }
      if (!rows.length || rows.length < 1000) break;
      start = rows[rows.length - 1][0] + 1;
      if (start >= endMs) break;
    }
    return out;
  }

  /* --- estimated feeds -------------------------------------------------- */
  async function fetchOandaCandles(sym, granularity, t0, t1) {
    const url = C.apiBase + 'oanda.php?instrument=' + encodeURIComponent(sym.oandaSymbol) +
      '&granularity=' + granularity + '&count=5000';
    const r = await C.fetchJSON(url, 14000);
    if (!r.ok || !r.json || !r.json.ok || !Array.isArray(r.json.candles)) return null;
    const out = new Map();
    for (const c of r.json.candles) {
      if (c.time < t0 - 2 || c.time > t1 + 2) continue;
      out.set(c.time, { o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume || 0, buy: -1 });
    }
    return out;
  }
  async function fetchOanda(sym, tfId, t0, t1) {
    const tf = C.getTf(tfId);
    if (!tf) return null;
    // intraday: real M1 row volume when the fetched history covers the window
    if (tf.seconds > 60 && tf.seconds < 86400) {
      const m1 = await fetchOandaCandles(sym, 'M1', t0, t1);
      if (m1 && m1.size > 20) {
        let mn = Infinity, mx = -Infinity;
        for (const t of m1.keys()) { if (t < mn) mn = t; if (t > mx) mx = t; }
        if (mn <= t0 + tf.seconds && mx >= t1 - tf.seconds) return { subs: m1, rowSrc: 'm1' };
      }
    }
    const g = OANDA_GRAN[tfId];
    if (!g) return null;
    const subs = await fetchOandaCandles(sym, g, t0, t1);
    return subs && subs.size ? { subs, rowSrc: 'tf' } : null;
  }

  async function fetchYahoo(sym, tfId, t0, t1) {
    const tf = C.getTf(tfId);
    if (!tf || !sym.yahooSymbol) return null;
    const url = C.apiBase + 'yahoo.php?symbol=' + encodeURIComponent(sym.yahooSymbol) +
      '&interval=' + encodeURIComponent(tf.yahoo.interval) + '&range=' + encodeURIComponent(tf.yahoo.range);
    const r = await C.fetchJSON(url, 14000);
    if (!r.ok || !r.json || !r.json.chart || !r.json.chart.result || !r.json.chart.result[0]) return null;
    const res = r.json.chart.result[0];
    const ts = res.timestamp || [];
    const q = res.indicators && res.indicators.quote && res.indicators.quote[0];
    if (!q) return null;
    const out = new Map();
    const tfSec = tf.seconds;
    for (let i = 0; i < ts.length; i++) {
      const o = q.open && q.open[i], h = q.high && q.high[i], l = q.low && q.low[i], c = q.close && q.close[i];
      const v = q.volume ? (q.volume[i] || 0) : 0;
      if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
      let time = tfSec >= 86400 ? ts[i] - (ts[i] % 86400) : Math.floor(ts[i] / tfSec) * tfSec;
      const cell = { o, h, l, c, v: Number(v) || 0, buy: -1 };
      const ex = out.get(time);
      if (ex) { ex.h = Math.max(ex.h, h); ex.l = Math.min(ex.l, l); ex.c = c; ex.v += cell.v; }
      else out.set(time, cell);
    }
    for (const t of Array.from(out.keys())) if (t < t0 - 2 || t > t1 + 2) out.delete(t);
    return out.size ? { subs: out, rowSrc: 'tf' } : null;
  }

  /* ---------------- window cache ---------------- */
  let mode = modeFor(C.getSymbol(C.state.symbolId));
  const cache = new Map();
  const CACHE_MAX = 20;               // TASK 61/64 — wider LRU so panning back stays covered (visible windows are never evicted)
  let windowSeq = 0;
  let lastLive = 0;
  const stats = { candles: 0, windows: 0, lastError: '', fetchedAt: 0, engine: '', rowSrc: '', tickBars: 0 };

  function cacheKey(md, t0, t1) {
    return md.kind + '|' + (md.binance || symFeedKey()) + '|' + C.state.tf + '|' + t0 + '|' + t1;
  }
  function symFeedKey() {
    const s = C.getSymbol(C.state.symbolId);
    return s ? (s.oandaSymbol || s.yahooSymbol || s.id) : '?';
  }

  /* TASK 63 — in-flight guard: onRange (every pan step), the live-bar
   * loop (every 6 s) and the retry timer can all call ensureWindow while
   * a Binance fetch is still running. There used to be NO guard, so slow
   * responses stacked duplicate requests → Binance 429/418 → the retry
   * loop churned and the footprint flickered — the "data reloads very
   * quick" report. Now: one fetch at a time; calls that arrive mid-flight
   * collapse into ONE trailing rerun with the latest window key. */
  let fpFetchBusy = false;
  let fpFetchRerun = false;
  function ensureWindow(force) {
    if (fpFetchBusy) { if (!force) fpFetchRerun = true; return; }
    fpFetchBusy = true;
    Promise.resolve(ensureWindowInner(force))
      .catch(() => { /* inner already guards its own errors */ })
      .then(() => {
        fpFetchBusy = false;
        if (fpFetchRerun && needData()) { fpFetchRerun = false; ensureWindow(false); }
      });
  }

  async function ensureWindowInner(force) {
    const bars = C.chartApi.bars;
    if (!bars.length) return;
    const sym = C.getSymbol(C.state.symbolId);
    const md = modeFor(sym);
    const tf = C.getTf(C.state.tf);
    if (!sym || !tf) return;
    // visible range + buffer — TASK 61: fetch WIDER than the view and
    // QUANTIZE the window edges so ordinary scrolling stays inside the
    // window that is already cached. The old exact-range keys fired a
    // fresh Binance fetch on every pan → rate limits → the footprint
    // flickered invisible exactly when the user was exploring.
    let t0 = bars[0].time, t1 = bars[bars.length - 1].time;
    let visCount = bars.length;
    try {
      const vr = C.chartApi.chart.timeScale().getVisibleLogicalRange();
      if (vr) {
        const i0 = Math.max(0, Math.floor(vr.from) - 6);
        const i1 = Math.min(bars.length - 1, Math.ceil(vr.to) + 6);
        t0 = bars[i0].time; t1 = bars[i1].time; visCount = i1 - i0 + 1;
      }
    } catch (e) { /* full range */ }
    const rawT0 = t0, rawT1 = t1;                 // ticks decision uses the raw view
    const tfSec = tf.seconds;
    const buf = Math.max(tfSec * 30, Math.round((t1 - t0) * 0.75));
    t0 = Math.max(bars[0].time, t0 - buf);
    t1 = Math.min(bars[bars.length - 1].time + tfSec, t1 + buf);
    const qStep = Math.max(tfSec * 8, Math.round((rawT1 - rawT0) * 0.3));
    t0 = Math.floor(t0 / qStep) * qStep;
    t1 = Math.ceil(t1 / qStep) * qStep;
    const seq = ++windowSeq;
    const key = cacheKey(md, t0, t1);
    // TASK 64 — the key only changes every qStep (≥8 bars), but a NEW bar
    // opens every tfSec. The cached window's bounds still cover it, yet its
    // subs were fetched BEFORE that bar existed → the newest candle silently
    // had no rows for ≥8 bars, then popped in late (the "cells jump between
    // candles / lagging" report). Early-out ONLY when the window really has
    // data for the newest bar; otherwise fall through and refetch under the
    // SAME key (bounds unchanged → one cheap page).
    if (!force && cache.has(key)) {
      const cw = cache.get(key);
      const lastT = bars[bars.length - 1].time;
      let hasLast = true;
      if (cw.engine === 'ticks') hasLast = cw.trades.has(lastT);
      else if (cw.engine === 'hybrid') hasLast = cw.trades.has(lastT);   // the tick tail must own the live bar
      else if (cw.subs) { const s2 = cw.subs.get(lastT); hasLast = !!(s2 && s2.v > 0); }
      if (hasLast) { stats.windows = cache.size; return; }
    }
    if (force) cache.clear();
    try {
      let win = null;
      if (md.kind === 'flow') {
        // v4 — ticks at ANY zoom. Close zoom gets the whole-window budget
        // (the entire view renders tick-exact, the old behavior); wider
        // views get a tail budget and the HYBRID merge below. The backward
        // pager needs no density heuristic: it simply stops at the budget,
        // so a dense window degrades to "ticks on the newest bars +
        // estimated rows before them" instead of losing ticks entirely.
        const closeZoom = visCount <= 48 && (rawT1 - rawT0) <= 48 * tf.seconds;
        const budget = closeZoom ? (md.fut ? TRADE_CAP.fut : TRADE_CAP.spot)
                                 : (md.fut ? TAIL_CAP.fut : TAIL_CAP.spot);
        try {
          const tb = await fetchTickBack(md, rawT0, rawT1, tf.seconds, budget);
          if (seq !== windowSeq) return;
          if (tb && tb.trades.size) {
            if (tb.full) {
              // whole window tick-covered — honest bounds: only the range
              // trades were actually fetched for (claiming the quantized
              // bounds left permanent holes the retry loop believed covered)
              win = { engine: 'ticks', trades: tb.trades, t0: rawT0, t1: rawT1, md };
            } else {
              // dense window — keep the tick tail, merge the klines engine's
              // estimated rows for everything older (OANDA-mode honesty)
              const subs = await fetchFlow(md, t0, t1, tf.seconds);
              if (seq !== windowSeq) return;
              if (subs && subs.size) win = { engine: 'hybrid', trades: tb.trades, subs, tail: tb.tail, t0, t1, md };
              else win = { engine: 'ticks', trades: tb.trades, t0: rawT0, t1: rawT1, md };
            }
          }
        } catch (tradeErr) {
          // aggTrades failed (mirror blocked in some networks, delisted
          // symbol, HTTP 404/418/451…) — the klines engine still renders
          // REAL taker-buy flow, so fall through to it instead of
          // erroring the whole window ("crypto orderflow 404" reports)
          if (seq !== windowSeq) return;
        }
        if (!win) {
          const subs = await fetchFlow(md, t0, t1, tf.seconds);
          if (seq !== windowSeq) return;
          if (subs && subs.size) win = { engine: 'klines', subs, t0, t1, md };
        }
      } else if (md.kind === 'est' && md.src === 'oanda') {
        // TASK 66 (owner rule) — OANDA symbols get OANDA flow ONLY: the
        // footprint is built from the broker's own candles (real tick
        // volume). The old mapped-Binance substitute (XAUTUSDT for gold,
        // EURUSDT/… for fx) is GONE — showing another market's flow next
        // to OANDA prices was misleading, and the volume profile of a
        // crypto pair does not describe a CFD chart.
        // A failed attempt arms a short 15 s soft cooldown (the retry,
        // live-bar and live-edge loops keep probing at the normal
        // cadence otherwise); the badge shows an honest retry note.
        // TASK 66 fix — the cooldown must only be (re)armed when a REAL
        // attempt fails. The old pattern re-armed it on every retry that
        // was SKIPPED because it was cooling, which (with no Binance
        // fallback left to cover the window) locked the est path out
        // forever after a single failure.
        if (Date.now() < estOandaCoolUntil) {
          // cooling — let the timer expire; the next retry fetches again
        } else {
          const res = await fetchOanda(sym, C.state.tf, t0, t1);
          if (seq !== windowSeq) return;
          if (res && res.subs) { win = { engine: 'subs', rowSrc: res.rowSrc, subs: res.subs, t0, t1, md }; estOandaCoolUntil = 0; }
          else estOandaCoolUntil = Date.now() + 15000;
        }
      } else if (md.kind === 'est' && md.src === 'yahoo') {
        const res = await fetchYahoo(sym, C.state.tf, t0, t1);
        if (seq !== windowSeq) return;
        if (res && res.subs) win = { engine: 'subs', rowSrc: res.rowSrc, subs: res.subs, t0, t1, md };
      }
      if (!win) {
        stats.lastError = md.kind === 'est'
          ? (md.src === 'oanda' ? 'OANDA flow unavailable — retrying' : 'no volume feed')
          : '';
        scheduleRetry();               // TASK 66 — keep probing while blind
        return;
      }
      // feed-mismatch guard (klines/est only — ticks ARE the trade feed)
      if (win.engine !== 'ticks') {
        const tfSecG = tf.seconds;
        let checked = 0, bad = 0;
        for (const b of bars) {
          let s = null;
          for (let back = 0; back < 5 && !s; back++) s = win.subs.get(b.time + tfSecG - 1 - back) || null;
          if (!s) continue;
          checked++;
          if (b.close && Math.abs(s.c - b.close) / b.close > 0.005) bad++;
        }
        if (checked >= 5 && bad / checked > 0.3) {
          stats.lastError = 'volume feed mismatch';
          mode = Object.assign({}, md, { kind: 'mismatch', label: 'Volume feed mismatch' });
          requestUpdate();
          return;
        }
      }
      computeDeltas(win, tf.seconds);
      if (cache.size >= CACHE_MAX) {
        // TASK 64 — evict the oldest window that is NOT visible right now;
        // the window under the user's eyes must never rotate out (cells
        // popping in and out mid-view = the "moving footprint" report)
        let evictKey = null;
        for (const k of cache.keys()) {
          if (k === key) continue;
          const w = cache.get(k);
          if (w && (w.t1 < rawT0 || w.t0 > rawT1)) { evictKey = k; break; }
        }
        if (!evictKey) evictKey = cache.keys().next().value;
        cache.delete(evictKey);
      }
      cache.set(key, win);
      mode = win.md || md;               // binance fallback windows carry their own (honest) label
      stats.engine = win.engine;
      stats.tickBars = win.engine === 'hybrid' ? countTickBars(win, tf.seconds) : 0;
      stats.rowSrc = win.rowSrc || '';
      stats.windows = cache.size;
      stats.lastError = '';
      stats.fetchedAt = Date.now();
      profileCache.key = '';                    // new data → rebuild profile
      requestUpdate();
      refreshBadge();
    } catch (e) {
      if (seq === windowSeq) {
        stats.lastError = (e && e.message) || 'fetch failed';
        scheduleRetry();                 // TASK 60 — self-heal after rate-limit blips
      }
    }
  }

  /* TASK 60 — when a fetch fails the window cache is empty and nothing
   * draws until the next visible-range change or live bar. A single
   * scheduled retry (6 s, re-armed only while still blind) recovers the
   * footprint on its own after Binance 429/418 pauses or a network blip. */
  let retryTimer = null;
  let estOandaCoolUntil = 0;   // TASK 63/66 — brief soft cooldown after a failed OANDA attempt (15 s; probing continues at the normal cadence)
  function scheduleRetry() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      // TASK 61 — retry whenever the VISIBLE range is still uncovered,
      // not just when the cache is completely empty (a stale window from
      // another area used to silence this loop and the footprint stayed
      // invisible until the user scrolled again)
      if (needData() && !coveredNow()) ensureWindow(false);
    }, 6000);
  }

  /* TASK 61/66 — volumeSeries: real per-bar volume for the WHOLE loaded
   * bar array. Binance symbols use their own pair's klines; OANDA
   * symbols use the broker's own candles (tick volume) — the mapped
   * Binance substitute is gone (TASK 66 source binding). Broker/stock
   * candles carry no chart volume, which made the CVD study plot a dead
   * flat zero line. Klines/candles are fetched at the chart's own
   * interval (1 page per 1000 bars) and range-mapped onto the chart
   * bars, so any alignment difference (OANDA day boundaries, futures
   * sessions) still lands on the right bar. Cached per symbol+tf;
   * emits 'fp-volume-ready' so the CVD study can recompute once it
   * lands. */
  let volCache = { key: '', promise: null };
  async function fetchVolumeKlines(pair, fut, interval, startMs, endMs) {
    const out = [];
    let start = startMs;
    for (let page = 0; page < 3; page++) {
      const q = (fut ? '/fapi/klines' : '/klines') +
        '?symbol=' + encodeURIComponent(pair) + '&interval=' + interval +
        '&limit=1000&startTime=' + start + '&endTime=' + endMs;
      const rows = await binanceGet(q, 12000);
      if (!rows || !rows.length) break;
      for (const k of rows) out.push(k);
      if (rows.length < 1000) break;
      start = rows[rows.length - 1][0] + 1;
      if (start > endMs) break;
    }
    return out;
  }
  function volumeSeries() {
    const bars = C.chartApi.bars;
    if (!bars.length) return Promise.resolve(null);
    const sym = C.getSymbol(C.state.symbolId);
    const tf = C.getTf(C.state.tf);
    if (!sym || !tf) return Promise.resolve(null);
    const pair = sym.binanceSymbol || (sym.source === 'binance-spot' || sym.source === 'binance-fut' ? sym.id : null);
    // TASK 66 — OANDA symbols: volume comes from the broker's own candles
    // (OANDA tick volume), never from a mapped crypto pair.
    if (sym.source === 'oanda' && sym.oandaSymbol) {
      const g = OANDA_GRAN[C.state.tf];
      if (!g) return Promise.resolve(null);
      const keyO = sym.id + '|' + C.state.tf + '|' + bars[0].time + '|' + bars[bars.length - 1].time;
      if (volCache.key === keyO && volCache.promise) return volCache.promise;
      volCache.key = keyO;
      const tfSecO = tf.seconds;
      volCache.promise = fetchOandaCandles(sym, g, bars[0].time, bars[bars.length - 1].time)
        .then((subs) => {
          if (!subs || !subs.size) return null;
          const out = new Map();
          for (const [t, s] of subs) {
            if (!(s.v > 0)) continue;
            const bt = Math.floor(t / tfSecO) * tfSecO;   // OANDA time = bar open → align down
            out.set(bt, (out.get(bt) || 0) + s.v);
          }
          if (!out.size) return null;
          try { C.emit('fp-volume-ready'); } catch (e) { /* bus down */ }
          return out;
        })
        .catch(() => null);
      return volCache.promise;
    }
    if (!pair) return Promise.resolve(null);
    // every catalog timeframe exists as a Binance spot interval; futures
    // lacks 1s — fall back to 1m there (delta still lands per bar)
    const fut = sym.source === 'binance-fut';
    const interval = C.state.tf === '1s' && fut ? '1m' : C.state.tf;
    const key = sym.id + '|' + C.state.tf + '|' + bars[0].time + '|' + bars[bars.length - 1].time;
    if (volCache.key === key && volCache.promise) return volCache.promise;
    volCache.key = key;
    const tfSec = tf.seconds;
    volCache.promise = fetchVolumeKlines(pair, fut, interval, bars[0].time * 1000, bars[bars.length - 1].time * 1000 + tfSec * 1000 - 1)
      .then((rows) => {
        if (!rows || !rows.length) return null;
        const out = new Map();
        let bi = 0;                                  // range-map kline → chart bar
        for (const k of rows) {
          const t = Math.floor(k[0] / 1000);
          const v = parseFloat(k[5]) || 0;
          if (!(v > 0)) continue;
          while (bi < bars.length && t >= bars[bi].time + tfSec) bi++;
          if (bi >= bars.length) break;
          if (t >= bars[bi].time) out.set(bars[bi].time, (out.get(bars[bi].time) || 0) + v);
        }
        if (!out.size) return null;
        try { C.emit('fp-volume-ready'); } catch (e) { /* bus down */ }
        return out;
      })
      .catch(() => null);
    return volCache.promise;
  }

  /* --- per-candle delta map (CVD) + shared sub-bar split ---------------- */
  function subSplit(s, fallbackBias) {
    if (s.buy >= 0) { const buy = s.buy; return { buy, sell: Math.max(0, s.v - buy) }; }
    const r = s.h - s.l;
    const bias = r > 0 ? (s.c - s.o) / r : (fallbackBias || 0);
    const share = Math.max(0.06, Math.min(0.94, 0.5 + 0.42 * bias));
    const buy = s.v * share;
    return { buy, sell: s.v - buy };
  }
  /* hybrid boundary — the oldest ticked bar can be PARTIAL (the pager's
   * budget ran out inside it), so the first FULLY tick-covered bar is the
   * one after it. Bars ≥ this time render from real trades; older ones
   * from the klines rows (estimated). 'ticks' windows: everything;
   * klines/subs windows: nothing. */
  function tickCoverFrom(win, tfSec) {
    if (win.engine === 'ticks') return -Infinity;
    if (win.engine !== 'hybrid' || !win.tail) return Infinity;
    const b = Math.floor(win.tail / 1000 / tfSec) * tfSec;   // oldest (partial) ticked bar
    return b + tfSec;
  }
  function countTickBars(win, tfSec) {
    const from = tickCoverFrom(win, tfSec);
    let n = 0;
    for (const t of win.trades.keys()) if (t >= from) n++;
    return n;
  }
  function computeDeltas(win, tfSec) {
    const map = new Map();
    if (win.engine === 'ticks') {
      for (const [t, arr] of win.trades) {
        let b = 0, s = 0;
        for (const x of arr) { if (x.buy) b += x.q; else s += x.q; }
        map.set(t, b - s);
      }
    } else if (win.engine === 'hybrid') {
      // estimated bars below the tick boundary from the klines split first…
      const from = tickCoverFrom(win, tfSec);
      for (const [t, s] of win.subs) {
        if (!(s.v > 0) || t >= from) continue;
        const sp = subSplit(s, 0);
        const bt = Math.floor(t / tfSec) * tfSec;
        map.set(bt, (map.get(bt) || 0) + sp.buy - sp.sell);
      }
      // …then the real trade deltas overwrite their bars wholesale (bars
      // below the boundary are skipped too — their ticks are partial and
      // the rows already render estimated, so delta and rows must agree)
      for (const [t, arr] of win.trades) {
        if (t < from) continue;
        let b = 0, s = 0;
        for (const x of arr) { if (x.buy) b += x.q; else s += x.q; }
        map.set(t, b - s);
      }
    } else {
      for (const [t, s] of win.subs) {
        if (!(s.v > 0)) continue;
        const sp = subSplit(s, 0);
        const bt = Math.floor(t / tfSec) * tfSec;
        map.set(bt, (map.get(bt) || 0) + sp.buy - sp.sell);
      }
    }
    win.delta = map;
  }

  /* ---------------- row model ---------------- */
  function buildRows(bar, win, levels) {
    const tfSec = C.getTf(C.state.tf).seconds;
    const range = bar.high - bar.low;
    if (!(range > 0)) return null;
    const N = levels;
    const binH = range / N;
    const bins = [];
    for (let i = 0; i < N; i++) bins.push({ buy: 0, sell: 0 });
    const hi = bar.high;
    const bodyBias = (bar.close - bar.open) / range;
    const useTicks = win.engine === 'ticks' || (win.engine === 'hybrid' && bar.time >= tickCoverFrom(win, tfSec));
    if (useTicks) {
      const arr = win.trades.get(bar.time);
      if (arr) {
        for (let k = 0; k < arr.length; k++) {
          const x = arr[k];
          if (!(x.q > 0) || !(x.p <= hi) || !(x.p >= bar.low)) continue;
          const idx = Math.min(N - 1, Math.max(0, Math.floor((hi - x.p) / binH)));
          if (x.buy) bins[idx].buy += x.q; else bins[idx].sell += x.q;
        }
      }
    } else {
      for (let t = bar.time; t < bar.time + tfSec; t++) {
        const s = win.subs.get(t);
        if (!s || !(s.v > 0)) continue;
        const sp = subSplit(s, bodyBias);
        const subRange = s.h - s.l;
        const typ = (s.h + s.l + s.c) / 3;
        if (!(subRange > 0)) {
          const idx = Math.min(N - 1, Math.max(0, Math.floor((hi - s.h) / binH)));
          bins[idx].buy += sp.buy; bins[idx].sell += sp.sell;
          continue;
        }
        const half = subRange / 2;
        const w = [];
        let wsum = 0;
        for (let i = 0; i < N; i++) {
          const mid = hi - (i + 0.5) * binH;
          const d = Math.abs(mid - typ) / half;
          const wi = d >= 1 ? 0 : 1 - d;
          w.push(wi); wsum += wi;
        }
        if (!(wsum > 0)) { w[Math.floor(N / 2)] = 1; wsum = 1; }
        for (let i = 0; i < N; i++) {
          if (!w[i]) continue;
          const share = w[i] / wsum;
          bins[i].buy += sp.buy * share;
          bins[i].sell += sp.sell * share;
        }
      }
    }
    let poc = -1, maxVol = 0, buy = 0, sell = 0;
    for (let i = 0; i < N; i++) {
      buy += bins[i].buy; sell += bins[i].sell;
      const v = bins[i].buy + bins[i].sell;
      if (v > maxVol) { maxVol = v; poc = i; }
    }
    if (poc < 0 || !(maxVol > 0)) return null;
    return { bins, poc, maxVol, buy, sell, delta: buy - sell, total: buy + sell, est: win.engine === 'hybrid' && !useTicks };
  }

  /* ---------------- visible-range volume profile ---------------- */
  const PROFILE_BINS = 64;
  const profileCache = { key: '', data: null };
  function winFor(time) {
    // TASK 61 — LRU touch: re-insert the hit so CACHE_MAX evicts the
    // OLDEST-USED window, not the one the user just scrolled away from
    // (the old FIFO evicted windows the user was still looking at — a
    // little scrolling back made the footprint vanish "in certain areas")
    for (const [k, w] of cache) {
      if (time >= w.t0 && time <= w.t1) { cache.delete(k); cache.set(k, w); return w; }
    }
    return null;
  }

  /* TASK 61 — does the CURRENT visible range have flow data for every
   * visible bar? Drives the retry loop: the old gate (\!cache.size) gave
   * up forever whenever ANY stale window stayed cached while the view sat
   * outside it — the "footprint becomes invisible and never comes back" bug. */
  function coveredNow() {
    const bars = C.chartApi.bars;
    if (!bars.length || !cache.size) return false;
    let i0 = 0, i1 = bars.length - 1;
    try {
      const vr = C.chartApi.chart.timeScale().getVisibleLogicalRange();
      if (vr) { i0 = Math.max(0, Math.floor(vr.from)); i1 = Math.min(bars.length - 1, Math.ceil(vr.to)); }
    } catch (e) { /* all */ }
    const step = Math.max(1, Math.floor((i1 - i0) / 24));
    for (let i = i0; i <= i1; i += step) if (!winFor(bars[i].time)) return false;
    return !!winFor(bars[i1].time);
  }
  function fillGlobalBins(bar, win, bins, lo, binH, pbn, bodyBias) {
    const tfSec = C.getTf(C.state.tf).seconds;
    const add = (price, buy, sell) => {
      const idx = Math.floor((price - lo) / binH);
      if (idx < 0 || idx >= pbn) return;
      bins[idx].buy += buy; bins[idx].sell += sell;
    };
    const useTicks = win.engine === 'ticks' || (win.engine === 'hybrid' && bar.time >= tickCoverFrom(win, tfSec));
    if (useTicks) {
      const arr = win.trades.get(bar.time) || [];
      for (const x of arr) { if (x.q > 0) add(x.p, x.buy ? x.q : 0, x.buy ? 0 : x.q); }
      return;
    }
    for (let t = bar.time; t < bar.time + tfSec; t++) {
      const s = win.subs.get(t);
      if (!s || !(s.v > 0)) continue;
      const sp = subSplit(s, bodyBias);
      const subRange = s.h - s.l;
      const typ = (s.h + s.l + s.c) / 3;
      if (!(subRange > 0)) { add(s.h, sp.buy, sp.sell); continue; }
      const half = subRange / 2;
      const w = [];
      let wsum = 0;
      for (let i = 0; i < pbn; i++) {
        const mid = lo + (i + 0.5) * binH;
        const d = Math.abs(mid - typ) / half;
        const wi = d >= 1 ? 0 : 1 - d;
        w.push(wi); wsum += wi;
      }
      if (!(wsum > 0)) { w[Math.floor(pbn / 2)] = 1; wsum = 1; }
      for (let i = 0; i < pbn; i++) {
        if (!w[i]) continue;
        const share = w[i] / wsum;
        bins[i].buy += sp.buy * share;
        bins[i].sell += sp.sell * share;
      }
    }
  }
  function getProfile() {
    const bars = C.chartApi.bars;
    let lo = Infinity, hi = -Infinity, loT = Infinity, hiT = -Infinity;
    const list = [];
    for (const b of bars) {
      const win = winFor(b.time);
      if (!win) continue;
      list.push({ bar: b, win });
      if (b.low < lo) lo = b.low;
      if (b.high > hi) hi = b.high;
      if (b.time < loT) loT = b.time;
      if (b.time > hiT) hiT = b.time;
    }
    if (!list.length || !(hi > lo)) return null;
    const key = [cache.size, loT, hiT, PROFILE_BINS, stats.fetchedAt].join('|');
    if (profileCache.key === key && profileCache.data) return profileCache.data;
    const bins = [];
    for (let i = 0; i < PROFILE_BINS; i++) bins.push({ buy: 0, sell: 0 });
    const binH = (hi - lo) / PROFILE_BINS;
    for (const it of list) {
      const r = it.bar.high - it.bar.low;
      fillGlobalBins(it.bar, it.win, bins, lo, binH, PROFILE_BINS, r > 0 ? (it.bar.close - it.bar.open) / r : 0);
    }
    let poc = -1, maxV = 0, total = 0;
    for (let i = 0; i < PROFILE_BINS; i++) {
      const v = bins[i].buy + bins[i].sell;
      total += v;
      if (v > maxV) { maxV = v; poc = i; }
    }
    if (!(maxV > 0)) return null;
    // 70% value area expanding from the POC
    let li = poc - 1, ri = poc + 1, acc = maxV;
    while (acc < total * 0.7 && (li >= 0 || ri < PROFILE_BINS)) {
      const vl = li >= 0 ? bins[li].buy + bins[li].sell : -1;
      const vr = ri < PROFILE_BINS ? bins[ri].buy + bins[ri].sell : -1;
      if (vr >= vl) { if (vr > 0) acc += vr; ri++; } else { if (vl > 0) acc += vl; li--; }
      if (li < 0 && ri >= PROFILE_BINS) break;
    }
    const data = { bins, lo, hi, binH, poc, vah: Math.min(PROFILE_BINS - 1, ri - 1), val: Math.max(0, li + 1), maxV };
    profileCache.key = key;
    profileCache.data = data;
    return data;
  }

  /* ---------------- primitive ---------------- */
  let reqUpdate = null;
  function requestUpdate() { try { if (reqUpdate) reqUpdate(); } catch (e) { /* detached */ } }

  let drawnCandles = 0;
  let zoomedIn = true;

  /** candles hidden (order-flow only mode)? chart.js owns the flag */
  function candlesHiddenNow() {
    try { return !!(C.chartApi.candlesHidden && C.chartApi.candlesHidden()); } catch (e) { return false; }
  }

  const fpPrimitive = {
    paneViews() { return [fpView]; },
    updateAllViews() { /* state read at draw time */ },
    attached(param) { reqUpdate = param && param.requestUpdate; },
    detached() { reqUpdate = null; },
  };

  const fpView = {
    renderer() { return fpRenderer; },
    zOrder() { return 'top'; },
  };

  const fpRenderer = {
    draw(target) {
      if (!needData()) { drawnCandles = 0; return; }
      target.useMediaCoordinateSpace(drawAll);
    },
  };

  function drawAll(scope) {
    const ctx = scope.context;
    const bars = C.chartApi.bars;
    const chart = C.chartApi.chart;
    const series = C.chartApi.series;
    const th = theme();
    drawnCandles = 0;
    if (!bars.length || !series || !cache.size) { drawBadge(ctx, th, scope, null); return; }
    const ts = chart.timeScale();
    let barSpacing = 0;
    try { barSpacing = ts.options().barSpacing; } catch (e) { barSpacing = 0; }
    // candles hidden (naked order-flow chart) → the pane is empty anyway,
    // so full rows can start one notch earlier and the mini flow covers
    // everything below that — no more "zoom in" wall on naked charts
    zoomedIn = barSpacing >= (candlesHiddenNow() ? 8 : 12);
    let i0 = 0, i1 = bars.length - 1;
    try {
      const vr = ts.getVisibleLogicalRange();
      if (vr) { i0 = Math.max(0, Math.floor(vr.from)); i1 = Math.min(bars.length - 1, Math.ceil(vr.to)); }
    } catch (e) { /* all */ }

    const col = resolveColors(th);
    lastColors = col;

    if (settings.profile) drawProfile(ctx, th, col, scope, series);
    const wantCells = settings.on && zoomedIn;
    const wantSignals = settings.signals;
    const wantMini = settings.on && !zoomedIn && settings.mini && !settings.deltahist;
    const wantDh = settings.deltahist;
    const wantBub = settings.bubbles;
    let rows = null, maxBin = 0;
    if (wantCells || wantSignals || wantMini || wantDh || wantBub) {
      rows = [];
      for (let i = i0; i <= i1; i++) {
        const bar = bars[i];
        const win = winFor(bar.time);
        if (!win) continue;
        const r = buildRows(bar, win, settings.levels);
        if (!r) continue;
        r.bar = bar; r.time = bar.time; r.idx = i;
        rows.push(r);
        if (r.maxVol > maxBin) maxBin = r.maxVol;
      }
    }
    if (wantCells && rows && rows.length && maxBin > 0) {
      drawnCandles = rows.length;
      drawCells(ctx, th, col, scope, ts, series, bars, rows, maxBin, barSpacing);
    }
    if (wantMini && rows && rows.length) drawMini(ctx, th, col, ts, scope, rows, barSpacing);
    if (wantDh && rows && rows.length) drawDeltaHist(ctx, th, col, ts, scope, rows, barSpacing);
    if (settings.cvd) drawCvd(ctx, th, col, ts, scope, series, i0, i1);
    if (wantBub && rows && rows.length) drawBubbles(ctx, th, col, ts, scope, series, rows);
    if (wantSignals && rows && rows.length) drawSignals(ctx, th, col, ts, scope, series, rows, i0, i1);
    // visible-range buy/sell split for the badge
    let split = null;
    if (rows && rows.length) {
      let tB = 0, tS = 0;
      for (const r of rows) {
        if (r.tBuy === undefined) {
          let b = 0, s2 = 0;
          for (const bin of r.bins) { b += bin.buy; s2 += bin.sell; }
          r.tBuy = b; r.tSell = s2;
        }
        tB += r.tBuy; tS += r.tSell;
      }
      split = { buy: tB, sell: tS };
    }
    drawBadge(ctx, th, scope, split);
  }

  /* --- footprint cells -------------------------------------------------- */
  function drawCells(ctx, th, col, scope, ts, series, bars, rows, maxBin, barSpacing) {
    const halfSlot = barSpacing / 2;
    const maxW = halfSlot * 0.86;
    const txtColor = th.dark ? 'rgba(255,255,255,0.92)' : 'rgba(10,14,22,0.9)';
    const ratio = settings.imbRatio;
    ctx.save();
    ctx.font = '600 9px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    ctx.textBaseline = 'middle';

    for (const r of rows) {
      const logical = C.chartApi.timeToLogical(r.time);
      if (logical === null) continue;
      const cx = ts.logicalToCoordinate(logical);
      if (cx === null || !Number.isFinite(cx)) continue;
      const bar = r.bar;
      const yHi = series.priceToCoordinate(bar.high);
      const yLo = series.priceToCoordinate(bar.low);
      if (yHi === null || yLo === null || !Number.isFinite(yHi) || !Number.isFinite(yLo)) continue;
      const span = yLo - yHi;
      if (!(span > 4)) continue;
      const rowH = span / settings.levels;
      const N = settings.levels;
      // direction wash — the candle's own bullish/bearish color behind its rows
      const bull = bar.close >= bar.open;
      ctx.fillStyle = rgba(bull ? col.buy : col.sell, th.dark ? 0.1 : 0.09);
      ctx.fillRect(cx - halfSlot * 0.9, yHi, halfSlot * 1.8, span);
      // dominant buy / sell cell of this candle (largest of each side)
      let maxBuy = 0, maxBuyI = -1, maxSell = 0, maxSellI = -1;
      for (let i = 0; i < N; i++) {
        if (r.bins[i].buy > maxBuy) { maxBuy = r.bins[i].buy; maxBuyI = i; }
        if (r.bins[i].sell > maxSell) { maxSell = r.bins[i].sell; maxSellI = i; }
      }
      // stacked-imbalance runs (>=3 consecutive same-side rows)
      const runs = [];
      let rs = 0, rl = 0;
      for (let i = 0; i < N; i++) {
        const bin = r.bins[i];
        const vol = bin.buy + bin.sell;
        let side = 0;
        if (ratio > 0 && vol >= r.maxVol * 0.15) {
          if (bin.buy >= bin.sell * ratio) side = 1;
          else if (bin.sell >= bin.buy * ratio) side = -1;
        }
        if (side !== 0 && side === rs) rl++;
        else {
          if (rl >= 3) runs.push({ side: rs, from: i - rl, len: rl });
          rs = side; rl = side !== 0 ? 1 : 0;
        }
      }
      if (rl >= 3) runs.push({ side: rs, from: N - rl, len: rl });

      for (let i = 0; i < N; i++) {
        const bin = r.bins[i];
        const vol = bin.buy + bin.sell;
        if (!(vol > 0)) continue;
        const yT = yHi + (span * i) / N;
        const rel = vol / maxBin;
        let wBuy = 0, wSell = 0;
        if (bin.buy > 0) {
          wBuy = Math.max(1.2, (bin.buy / maxBin) * maxW);
          ctx.fillStyle = rgba(col.buy, 0.22 + 0.55 * rel);
          ctx.fillRect(cx, yT, wBuy, rowH);
        }
        if (bin.sell > 0) {
          wSell = Math.max(1.2, (bin.sell / maxBin) * maxW);
          ctx.fillStyle = rgba(col.sell, 0.22 + 0.55 * rel);
          ctx.fillRect(cx - wSell, yT, wSell, rowH);
        }
        // single-row imbalance accent (>= ratio, significant row only)
        if (ratio > 0 && rowH >= 3 && vol >= r.maxVol * 0.15) {
          if (bin.buy >= bin.sell * ratio && wBuy >= 2) {
            ctx.fillStyle = rgba(col.buy, 0.95);
            ctx.fillRect(cx + wBuy - 1.5, yT, 1.5, rowH);
          } else if (bin.sell >= bin.buy * ratio && wSell >= 2) {
            ctx.fillStyle = rgba(col.sell, 0.95);
            ctx.fillRect(cx - wSell, yT, 1.5, rowH);
          }
        }
        if (rowH >= 9 && barSpacing >= 40) {
          const label = fmtVol(vol);
          ctx.fillStyle = txtColor;
          ctx.textAlign = 'center';
          ctx.fillText(label, cx, yT + rowH / 2);
        }
      }
      // stacked imbalance zone edges
      for (const run of runs) {
        const yT = yHi + (span * run.from) / N;
        const hh = (span * run.len) / N;
        ctx.fillStyle = rgba(run.side > 0 ? col.buy : col.sell, 0.55);
        ctx.fillRect(run.side > 0 ? cx + maxW : cx - maxW - 2, yT, 2, hh);
      }
      // POC row — washed with its dominant side, outlined in ink
      if (r.poc >= 0) {
        const yT = yHi + (span * r.poc) / N;
        const pb = r.bins[r.poc];
        ctx.fillStyle = rgba(pb.buy >= pb.sell ? col.buy : col.sell, th.dark ? 0.34 : 0.3);
        ctx.fillRect(cx - halfSlot * 0.9, yT, halfSlot * 1.8, span / N);
        ctx.strokeStyle = rgba(th.text, 0.85);
        ctx.lineWidth = 1;
        ctx.strokeRect(cx - halfSlot * 0.9, yT, halfSlot * 1.8, span / N);
      }
      // dominant cells outlined in their side color (skip tiny rows)
      if (rowH >= 3) {
        ctx.lineWidth = 1;
        if (maxBuyI >= 0) {
          const yT = yHi + (span * maxBuyI) / N;
          const w = Math.max(1.2, (maxBuy / maxBin) * maxW);
          ctx.strokeStyle = rgba(col.buy, 0.9);
          ctx.strokeRect(cx, yT, w, rowH);
        }
        if (maxSellI >= 0) {
          const yT = yHi + (span * maxSellI) / N;
          const w = Math.max(1.2, (maxSell / maxBin) * maxW);
          ctx.strokeStyle = rgba(col.sell, 0.9);
          ctx.strokeRect(cx - w, yT, w, rowH);
        }
      }
      // delta under the candle — signed side color; estimated (hybrid,
      // klines-built) bars get a "≈" prefix so modeled rows are never
      // mistaken for tick-exact ones
      if (barSpacing >= 30) {
        ctx.fillStyle = rgba(r.delta >= 0 ? col.buy : col.sell, 0.95);
        ctx.textAlign = 'center';
        ctx.font = '700 9px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
        ctx.fillText((r.est ? '\u2248' : '') + fmtDelta(r.delta), cx, yLo + 10);
        ctx.font = '600 9px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
      }
      if (r.est) {
        ctx.fillStyle = 'rgba(230,162,60,' + (th.dark ? 0.7 : 0.85) + ')';
        ctx.fillRect(cx - halfSlot * 0.9, yLo + 2, halfSlot * 1.8, 1.6);
      }
    }
    ctx.restore();
  }

  /* --- visible-range volume profile (right edge) ------------------------- */
  function drawProfile(ctx, th, col, scope, series) {
    const prof = getProfile();
    if (!prof) return;
    const W = scope.mediaSize.width;
    const maxW = Math.min(W * 0.24, 170);
    ctx.save();
    for (let i = 0; i < PROFILE_BINS; i++) {
      const b = prof.bins[i];
      const v = b.buy + b.sell;
      if (!(v > 0)) continue;
      const yP = series.priceToCoordinate(prof.lo + (i + 1) * prof.binH);
      const yQ = series.priceToCoordinate(prof.lo + i * prof.binH);
      if (yP === null || yQ === null || !Number.isFinite(yP) || !Number.isFinite(yQ)) continue;
      const yT = Math.min(yP, yQ);
      const hh = Math.max(1, Math.abs(yQ - yP) - 1);
      const w = (v / prof.maxV) * maxW;
      const x = W - w;
      const sellW = w * (b.sell / v);
      if (b.sell > 0) { ctx.fillStyle = rgba(col.sell, 0.2); ctx.fillRect(x, yT, sellW, hh); }
      if (b.buy > 0) { ctx.fillStyle = rgba(col.buy, 0.2); ctx.fillRect(x + sellW, yT, w - sellW, hh); }
    }
    ctx.font = '700 9px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    ctx.textBaseline = 'middle';
    const lines = [[prof.poc, 'POC', 0.9, []], [prof.vah, 'VAH', 0.55, [4, 3]], [prof.val, 'VAL', 0.55, [4, 3]]];
    for (const [idx, tag, a, dash] of lines) {
      const price = prof.lo + (idx + 0.5) * prof.binH;
      const y = series.priceToCoordinate(price);
      if (y === null || !Number.isFinite(y)) continue;
      ctx.strokeStyle = rgba(th.text, a);
      ctx.lineWidth = 1;
      ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(W * 0.45, y); ctx.lineTo(W, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = rgba(th.text, Math.min(1, a + 0.1));
      ctx.textAlign = 'right';
      ctx.fillText(tag, W - 3, y - 6);
    }
    ctx.restore();
  }

  /* --- cumulative volume delta line -------------------------------------- */
  function drawCvd(ctx, th, col, ts, scope, series, i0, i1) {
    const bars = C.chartApi.bars;
    if (!bars.length) return;
    const pts = [];
    let cum = 0, mn = Infinity, mx = -Infinity;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const win = winFor(b.time);
      if (!win || !win.delta) continue;
      const d = win.delta.get(b.time);
      if (d === undefined) continue;
      cum += d;
      pts.push({ i, v: cum });
      if (cum < mn) mn = cum;
      if (cum > mx) mx = cum;
    }
    if (pts.length < 2) return;
    const H = C.chartApi.paneHeight ? C.chartApi.paneHeight() : scope.mediaSize.height;
    const W = scope.mediaSize.width;
    const padT = 52, padB = 52;
    const span = (mx - mn) || 1;
    ctx.save();
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.font = '700 9px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    let prev = null;
    for (const p of pts) {
      if (p.i < i0 - 2 || p.i > i1 + 2) { prev = null; continue; }
      const b = bars[p.i];
      const logical = C.chartApi.timeToLogical(b.time);
      const x = logical === null ? null : ts.logicalToCoordinate(logical);
      const y = padT + (1 - (p.v - mn) / span) * (H - padT - padB);
      if (x === null || !Number.isFinite(x) || !Number.isFinite(y)) { prev = null; continue; }
      if (prev) {
        ctx.strokeStyle = rgba(p.v >= prev.v ? col.buy : col.sell, 0.85);
        ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(x, y); ctx.stroke();
      }
      prev = { x, y, v: p.v };
    }
    if (prev) {
      const last = pts[pts.length - 1].v;
      ctx.fillStyle = rgba(th.text, 0.85);
      ctx.textAlign = 'left';
      ctx.fillText('CVD ' + fmtDelta(last), Math.min(prev.x + 6, W - 64), Math.max(12, prev.y - 7));
    }
    ctx.restore();
  }

  /* --- mini flow — readable order flow WITHOUT zooming in ------------ */
  /* Below the full-footprint zoom threshold every candle still shows its
     buy vs sell volume as two slim columns anchored above the time axis.
     Built for the candles-hidden (order-flow only) chart: the flow stays
     readable at ANY zoom instead of nagging "zoom in". */
  function drawMini(ctx, th, col, ts, scope, rows, barSpacing) {
    const H = C.chartApi.paneHeight ? C.chartApi.paneHeight() : scope.mediaSize.height;
    const baseY = H - 8, maxH = 44;
    let maxT = 0;
    for (const r of rows) {
      if (r.tBuy === undefined) {
        let b = 0, s2 = 0;
        for (const bin of r.bins) { b += bin.buy; s2 += bin.sell; }
        r.tBuy = b; r.tSell = s2;
      }
      if (r.tBuy + r.tSell > maxT) maxT = r.tBuy + r.tSell;
    }
    if (!(maxT > 0)) return;
    const w = Math.max(1.6, Math.min(7, barSpacing * 0.28));
    ctx.save();
    ctx.strokeStyle = rgba(th.text, 0.16);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, baseY + 0.5);
    ctx.lineTo(scope.mediaSize.width, baseY + 0.5);
    ctx.stroke();
    ctx.font = '600 8.5px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    for (const r of rows) {
      const logical = C.chartApi.timeToLogical(r.time);
      const cx = logical === null ? null : ts.logicalToCoordinate(logical);
      if (cx === null || !Number.isFinite(cx)) continue;
      const hB = (r.tBuy / maxT) * maxH;
      const hS = (r.tSell / maxT) * maxH;
      // sell column left of the candle center, buy on the right —
      // the same left/right convention as the full footprint cells
      if (hS > 0.5) {
        ctx.fillStyle = rgba(col.sell, 0.75);
        ctx.fillRect(cx - w - 0.5, baseY - hS, w, hS);
      }
      if (hB > 0.5) {
        ctx.fillStyle = rgba(col.buy, 0.75);
        ctx.fillRect(cx + 0.5, baseY - hB, w, hB);
      }
      if (barSpacing >= 18) {
        ctx.textAlign = 'center';
        ctx.fillStyle = rgba(r.delta >= 0 ? col.buy : col.sell, 0.95);
        ctx.fillText((r.est ? '\u2248' : '') + fmtDelta(r.delta), cx, Math.min(baseY - Math.max(hB, hS) - 3, baseY - 3));
      }
    }
    ctx.restore();
  }

  /* --- delta histogram — signed buy−sell strip along the bottom ------- */
  function drawDeltaHist(ctx, th, col, ts, scope, rows, barSpacing) {
    const H = C.chartApi.paneHeight ? C.chartApi.paneHeight() : scope.mediaSize.height;
    const zoneH = 56, midY = H - 6 - zoneH / 2;
    let maxA = 1e-9;
    for (const r of rows) maxA = Math.max(maxA, Math.abs(r.delta));
    const w = Math.max(2, Math.min(12, barSpacing * 0.5));
    ctx.save();
    ctx.strokeStyle = rgba(th.text, 0.2);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY + 0.5);
    ctx.lineTo(scope.mediaSize.width, midY + 0.5);
    ctx.stroke();
    for (const r of rows) {
      const logical = C.chartApi.timeToLogical(r.time);
      const cx = logical === null ? null : ts.logicalToCoordinate(logical);
      if (cx === null || !Number.isFinite(cx)) continue;
      const h = (Math.abs(r.delta) / maxA) * (zoneH / 2 - 4);
      if (!(h > 0.5)) continue;
      ctx.fillStyle = rgba(r.delta >= 0 ? col.buy : col.sell, 0.8);
      if (r.delta >= 0) ctx.fillRect(cx - w / 2, midY - h, w, h);
      else ctx.fillRect(cx - w / 2, midY, w, h);
    }
    ctx.restore();
  }

  /* --- big-order bubbles — circles on heavy buy / sell candles -------- */
  /* A candle whose |buy−sell delta| explodes past the threshold gets a
     bubble: green above the high for heavy buying, red below the low for
     heavy selling, radius scaled by magnitude, delta printed inside. */
  function drawBubbles(ctx, th, col, ts, scope, series, rows) {
    if (rows.length < 4) return;
    const ds = rows.map((r) => Math.abs(r.delta)).filter((v) => v > 0).sort((a, b) => a - b);
    if (ds.length < 4) return;
    const med = ds[Math.floor(ds.length / 2)];
    const dmax = ds[ds.length - 1];
    const thr = Math.max(med * settings.bubbleT, dmax * 0.1);
    ctx.save();
    ctx.font = '700 8.5px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    for (const r of rows) {
      const ad = Math.abs(r.delta);
      if (ad < thr) continue;
      const bar = r.bar;
      const logical = C.chartApi.timeToLogical(bar.time);
      const cx = logical === null ? null : ts.logicalToCoordinate(logical);
      if (cx === null || !Number.isFinite(cx)) continue;
      const buy = r.delta > 0;
      const yA = buy ? series.priceToCoordinate(bar.high) : series.priceToCoordinate(bar.low);
      if (yA === null || !Number.isFinite(yA)) continue;
      const rad = 5 + 9 * Math.sqrt(ad / dmax);
      const cy = buy ? yA - rad - 5 : yA + rad + 5;
      const c = buy ? col.buy : col.sell;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fillStyle = rgba(c, 0.22);
      ctx.fill();
      ctx.strokeStyle = rgba(c, 0.9);
      ctx.lineWidth = 1.3;
      ctx.stroke();
      if (rad >= 9) {
        ctx.fillStyle = rgba(c, 0.95);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fmtDelta(r.delta), cx, cy);
        ctx.textBaseline = 'alphabetic';
      }
    }
    ctx.restore();
  }

  /* --- flow signals: absorption, divergence, naked POC -------------------- */
  function drawSignals(ctx, th, col, ts, scope, series, rows, i0, i1) {
    const bars = C.chartApi.bars;
    const meds = rows.map((r) => r.maxVol).sort((a, b) => a - b);
    const med = meds.length ? meds[Math.floor(meds.length / 2)] : 0;
    const bs = (() => { try { return ts.options().barSpacing || 10; } catch (e) { return 10; } })();
    ctx.save();
    ctx.lineWidth = 1;
    for (const r of rows) {
      const bar = r.bar;
      const logical = C.chartApi.timeToLogical(bar.time);
      const cx = logical === null ? null : ts.logicalToCoordinate(logical);
      if (cx === null || !Number.isFinite(cx)) continue;
      const yHi = series.priceToCoordinate(bar.high);
      const yLo = series.priceToCoordinate(bar.low);
      if (yHi === null || yLo === null || !Number.isFinite(yHi) || !Number.isFinite(yLo)) continue;
      const range = bar.high - bar.low;
      // absorption — extreme effort (dominant row volume) with no result (tiny body)
      if (med > 0 && r.maxVol >= med * 1.6 && Math.abs(bar.close - bar.open) <= range * 0.25) {
        const x = cx + bs * 0.26;
        ctx.strokeStyle = rgba(th.text, 0.85);
        ctx.beginPath();
        ctx.moveTo(x, yHi - 7.4); ctx.lineTo(x + 3.1, yHi - 4.2); ctx.lineTo(x, yHi - 1); ctx.lineTo(x - 3.1, yHi - 4.2);
        ctx.closePath(); ctx.stroke();
      }
      // delta divergence — new extreme against the flow
      const prevBar = r.idx > 0 ? bars[r.idx - 1] : null;
      let prevDelta = null;
      if (prevBar) {
        const w = winFor(prevBar.time);
        if (w && w.delta) { const d = w.delta.get(prevBar.time); if (d !== undefined) prevDelta = d; }
      }
      if (prevDelta !== null) {
        if (bar.high > prevBar.high && r.delta < 0) {
          ctx.fillStyle = rgba(col.sell, 0.9);
          ctx.beginPath();
          ctx.moveTo(cx - 3.4, yHi - 9.5); ctx.lineTo(cx + 3.4, yHi - 9.5); ctx.lineTo(cx, yHi - 4.6);
          ctx.closePath(); ctx.fill();
        } else if (bar.low < prevBar.low && r.delta > 0) {
          ctx.fillStyle = rgba(col.buy, 0.9);
          ctx.beginPath();
          ctx.moveTo(cx - 3.4, yLo + 16.5); ctx.lineTo(cx + 3.4, yLo + 16.5); ctx.lineTo(cx, yLo + 21.4);
          ctx.closePath(); ctx.fill();
        }
      }
    }
    // naked POCs — untouched by any later candle, drawn to the right edge
    const W = scope.mediaSize.width;
    let drawn = 0;
    for (let k = rows.length - 1; k >= 0 && drawn < 5; k--) {
      const r = rows[k];
      const bar = r.bar;
      const price = bar.high - (r.poc + 0.5) * ((bar.high - bar.low) / settings.levels);
      let touched = false;
      for (let j = r.idx + 1; j <= i1; j++) {
        const b2 = bars[j];
        if (price <= b2.high && price >= b2.low) { touched = true; break; }
      }
      if (touched) continue;
      const x1 = ts.logicalToCoordinate(C.chartApi.timeToLogical(bar.time));
      if (x1 === null || !Number.isFinite(x1)) continue;
      const y = series.priceToCoordinate(price);
      if (y === null || !Number.isFinite(y)) continue;
      ctx.strokeStyle = rgba(th.text, 0.4);
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(W - 4, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = rgba(col.buy, 0.65);
      ctx.beginPath(); ctx.arc(x1, y, 1.8, 0, Math.PI * 2); ctx.fill();
      drawn++;
    }
    ctx.restore();
  }

  /* --- badge -------------------------------------------------------------- */
  function legendH() {
    try {
      const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--lg-h'));
      return Number.isFinite(v) ? v : 0;
    } catch (e) { return 0; }
  }
  function drawBadge(ctx, th, scope, split) {
    if (!needData()) return;
    const baseLabel = mode.label + (stats.engine === 'hybrid' ? ' · ticks + est' : '');
    let label = baseLabel;
    if (stats.lastError === 'volume feed mismatch') label = 'Volume feed mismatch';
    else if (stats.lastError && !cache.size) label = 'Flow: ' + stats.lastError;
    else if (!cache.size && mode.kind === 'flow') label = 'Order flow · loading…';
    // the zoom-in nag only stands when the mini flow isn't covering the
    // zoomed-out state — with mini flow on, the flow is simply readable
    if (settings.on && !zoomedIn && !settings.mini) label = 'Footprint — zoom in';
    if (settings.on && !zoomedIn && settings.mini) label = baseLabel + ' · mini flow';
    if (settings.on && split && (split.buy + split.sell) > 0) {
      const pB = Math.round((split.buy / (split.buy + split.sell)) * 100);
      label += '  ·  B ' + pB + '% / S ' + (100 - pB) + '%';
    }
    if (!label) return;
    const col = lastColors || resolveColors(th);
    const dot = stats.engine === 'hybrid' || mode.kind === 'est' ? '#e6a23c' : (mode.kind === 'flow' ? col.buy : '#9aa2b1');
    ctx.save();
    ctx.font = '600 10px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    const w = ctx.measureText(label).width + 26;
    // top-right on desktop; on narrow panes drop below the two-line legend.
    // TASK 60 — the legend can WRAP to a second row (OHLC + countdown +
    // clock), and the badge used to sit right on top of it ("legend on
    // order flow text"). chart.js publishes the live legend height as
    // --lg-h — the badge now always clears it.
    const narrow = scope.mediaSize.width < 560;
    // Task 15.6: fullscreen hides the legend (--lg-h 0) and the Exit
    // button owns the top-right corner — drop the badge below it there.
    const y = Math.max(narrow ? 60 : 34, 12 + legendH() + 8, document.body.classList.contains('cx-fs') ? 52 : 0);
    const x = Math.max(10, scope.mediaSize.width - w - 12), h = 20;
    ctx.fillStyle = th.dark ? 'rgba(20,24,32,0.72)' : 'rgba(255,255,255,0.78)';
    ctx.strokeStyle = th.dark ? 'rgba(255,255,255,0.14)' : 'rgba(10,14,22,0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, 10); ctx.fill(); ctx.stroke(); }
    else { ctx.rect(x, y, w, h); ctx.fill(); ctx.stroke(); }
    ctx.fillStyle = dot;
    ctx.beginPath(); ctx.arc(x + 11, y + h / 2, 3.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = th.text;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 19, y + h / 2 + 0.5);
    ctx.restore();
  }

  /* ---------------- series attach / re-attach ---------------- */
  function attach() {
    const s = C.chartApi.series;
    if (!s) return;
    if (attachedTo === s) return;
    try {
      s.attachPrimitive(fpPrimitive);
      attachedTo = s;
      requestUpdate();
    } catch (e) { /* older build without primitives */ }
  }
  let attachedTo = null;

  /* ---------------- live/refresh wiring ---------------- */
  let rangeTimer = null;
  function onRange() {
    if (!needData()) return;
    clearTimeout(rangeTimer);
    rangeTimer = setTimeout(() => { ensureWindow(false); }, 300);
  }

  C.on('chart-bars-updated', () => {
    if (!needData()) return;
    const now = Date.now();
    const barsNow = C.chartApi.bars;
    // TASK 64 — live-edge freshness: the newest candle must carry rows as
    // soon as it exists. If the covering window predates it (no sub-bar /
    // no trades / zero volume yet), refetch on a 2 s floor instead of
    // waiting out the full 6/15/45 s cadence. The quantized window bounds
    // stay the same, so each edge refresh is one cheap page and the
    // early-out above stops it the moment the bar has flow data.
    if (barsNow.length) {
      const lastT = barsNow[barsNow.length - 1].time;
      const w = winFor(lastT);
      let covered = false;
      if (w) {
        if (w.engine === 'ticks') covered = w.trades.has(lastT);
        else if (w.engine === 'hybrid') covered = w.trades.has(lastT);   // the tail must own the live bar
        else if (w.subs) { const s2 = w.subs.get(lastT); covered = !!(s2 && s2.v > 0); }
      }
      if (!covered && (now - lastLive) >= 2000) {
        lastLive = now;
        ensureWindow(false);
        return;
      }
    }
    const wait = mode.kind === 'flow' ? (stats.engine === 'ticks' ? 15000 : 6000) : 45000;
    if (now - lastLive >= wait) {
      lastLive = now;
      ensureWindow(false);
    } else requestUpdate();
  });
  C.on('symbol-changed', () => {
    cache.clear(); profileCache.key = ''; stats.windows = 0; stats.lastError = '';
    stats.engine = ''; stats.rowSrc = ''; stats.tickBars = 0;
    mode = modeFor(C.getSymbol(C.state.symbolId));
    if (needData()) ensureWindow(false);
    refreshBadge();
  });
  C.on('tf-changed', () => {
    cache.clear(); profileCache.key = ''; stats.windows = 0; stats.lastError = '';
    stats.engine = ''; stats.rowSrc = ''; stats.tickBars = 0;
    mode = modeFor(C.getSymbol(C.state.symbolId));
    if (needData()) ensureWindow(false);
    refreshBadge();
  });
  C.on('charttype-changed', () => { attachedTo = null; attach(); });
  C.on('indmenu-rendered', buildMenuSection);
  C.on('palette-changed', () => { lastColors = null; requestUpdate(); });

  function setEnabled(v) {
    settings.on = !!v;
    saveSettings();
    if (needData()) { attach(); ensureWindow(false); }
    requestUpdate();
  }
  function setLevels(n) {
    settings.levels = Math.max(8, Math.min(48, Math.round(n) || 24));
    saveSettings();
    requestUpdate();
  }
  function setColorMode(v) {
    settings.colorMode = v === 'classic' ? 'classic' : 'candles';
    lastColors = null;                 // re-resolve on the next draw
    saveSettings();
    requestUpdate();
  }
  function setImbRatio(v) {
    const n = Math.round(Number(v));
    settings.imbRatio = IMB_OK.indexOf(n) >= 0 ? n : 3;
    saveSettings();
    requestUpdate();
  }
  function setFeature(k, v) {
    settings[k] = !!v;
    saveSettings();
    if (needData()) { attach(); ensureWindow(false); }
    requestUpdate();
  }
  const setCvd = (v) => setFeature('cvd', v);
  const setProfile = (v) => setFeature('profile', v);
  const setSignals = (v) => setFeature('signals', v);
  const setBubbles = (v) => setFeature('bubbles', v);
  const setMini = (v) => setFeature('mini', v);
  const setDeltaHist = (v) => setFeature('deltahist', v);
  function setBubbleT(v) {
    const n = Number(v);
    settings.bubbleT = [1.5, 2, 3].indexOf(n) >= 0 ? n : 2;
    saveSettings();
    requestUpdate();
  }

  /* ---------------- ƒx menu section (kept minimal) ---------------- */
  let menuRow = null;
  let menuSub = null;
  let menuVis = null, menuSel = null, menuNum = null, menuImb = null;
  const menuExtras = [];                       // { key, vis, row } — cvd/profile/signals
  function buildMenuSection() {
    const menu = document.getElementById('ind-menu');
    if (!menu) return;
    if (menuRow && menuRow.isConnected && menu.contains(menuRow)) return; // already there
    menuExtras.length = 0;

    // row 1 — on/off + name + rows + imbalance + color mode, ALL on one
    // line (Task 52: the menu is wider + scrollable now, so the old
    // space-driven second row for Rows/Imbalance is gone — nothing
    // wraps or squeezes anymore)
    const row = document.createElement('div');
    row.className = 'ind-row2' + (settings.on ? '' : ' off');

    const vis = document.createElement('input');
    vis.type = 'checkbox';
    vis.className = 'ind-vis';
    vis.checked = settings.on;
    vis.title = 'Order flow (volume footprint) on / off';
    vis.setAttribute('aria-label', 'Order flow volume footprint on or off');
    const dimLabels = (on) => { lab.style.opacity = lab2.style.opacity = on ? '' : '0.45'; };
    vis.addEventListener('change', () => {
      setEnabled(vis.checked);
      row.classList.toggle('off', !vis.checked);
      dimLabels(vis.checked);
      updateNote();
    });

    const name = document.createElement('span');
    name.className = 'ind-name';
    name.textContent = 'Order flow';
    name.title = 'Volume footprint \u2014 buy/sell volume per price row inside each candle';

    const lab = document.createElement('span');
    lab.textContent = 'Rows';
    lab.style.cssText = 'font-size:10px;color:var(--text-2);flex:0 0 auto;';
    lab.title = 'Price rows per candle';

    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'ind-num';
    num.value = settings.levels;
    num.min = 8; num.max = 48; num.step = 4;
    num.title = 'Price rows per candle';
    num.setAttribute('aria-label', 'Volume footprint rows per candle');
    num.addEventListener('change', () => { setLevels(parseInt(num.value, 10)); num.value = settings.levels; });

    const lab2 = document.createElement('span');
    lab2.textContent = 'Imb';
    lab2.style.cssText = 'font-size:10px;color:var(--text-2);flex:0 0 auto;';
    lab2.title = 'Imbalance accent on rows where one side dominates';

    const imb = document.createElement('select');
    imb.className = 'ind-num fp-imb';
    imb.style.width = '48px';
    imb.title = 'Imbalance accent on rows where one side dominates (off / 2:1 / 3:1 / 5:1)';
    imb.setAttribute('aria-label', 'Footprint imbalance ratio');
    [[0, 'Off'], [2, '\u00d72'], [3, '\u00d73'], [5, '\u00d75']].forEach((pair) => {
      const o = document.createElement('option');
      o.value = String(pair[0]); o.textContent = pair[1];
      imb.appendChild(o);
    });
    imb.value = String(settings.imbRatio);
    imb.addEventListener('change', () => { setImbRatio(imb.value); updateNote(); });

    const sel = document.createElement('select');
    sel.className = 'ind-num fp-colors';
    sel.style.width = '92px';
    sel.title = 'Cell colors \u2014 follow the candle palette or the classic teal/red pair';
    sel.setAttribute('aria-label', 'Footprint color mode');
    [['candles', 'Match candles'], ['classic', 'Classic']].forEach((pair) => {
      const o = document.createElement('option');
      o.value = pair[0]; o.textContent = pair[1];
      sel.appendChild(o);
    });
    sel.value = settings.colorMode;
    sel.addEventListener('change', () => { setColorMode(sel.value); updateNote(); });

    row.appendChild(vis);
    row.appendChild(name);
    row.appendChild(lab);
    row.appendChild(num);
    row.appendChild(lab2);
    row.appendChild(imb);
    row.appendChild(sel);
    menu.appendChild(row);
    dimLabels(settings.on);
    menuRow = row; menuSub = row;
    menuVis = vis; menuSel = sel; menuNum = num; menuImb = imb;
    menuSub._dim = dimLabels;                  // settings sync reuses the dimming

    const note = document.createElement('div');
    note.className = 'ind-note';
    note.style.fontSize = '11px';
    note.textContent = noteText();
    row._note = note;
    menu.appendChild(note);
    menuRow = row;

    // rows 2-4 — companion order-flow tools (checkbox + name only)
    const extra = [
      ['cvd', 'Cumulative delta', 'Cumulative buy\u2212sell volume over the cached window, colored by direction'],
      ['profile', 'Volume profile', 'Visible-range volume profile on the right edge with POC, VAH and VAL'],
      ['signals', 'Flow signals', 'Absorption diamonds, delta-divergence triangles, naked-POC ladder'],
      ['bubbles', 'Big-order bubbles', 'Circles on candles whose buy\u2212sell delta explodes \u2014 green above the high for heavy buying, red below the low for heavy selling, sized by magnitude'],
      ['mini', 'Mini flow (zoomed out)', 'Two slim buy/sell columns per candle when the full footprint rows can\u2019t fit \u2014 readable order flow at any zoom, even with the candles hidden'],
      ['deltahist', 'Delta histogram', 'Signed buy\u2212sell delta bars per candle along the bottom of the pane'],
    ];
    for (const [key2, label, tip] of extra) {
      const r2 = document.createElement('div');
      r2.className = 'ind-row2' + (settings[key2] ? '' : ' off');
      const v2 = document.createElement('input');
      v2.type = 'checkbox';
      v2.className = 'ind-vis fp-' + key2;
      v2.checked = settings[key2];
      v2.title = tip;
      v2.setAttribute('aria-label', label + ' on or off');
      v2.addEventListener('change', () => {
        setFeature(key2, v2.checked);
        r2.classList.toggle('off', !v2.checked);
      });
      const n2 = document.createElement('span');
      n2.className = 'ind-name';
      n2.textContent = label;
      n2.title = tip;
      r2.appendChild(v2);
      r2.appendChild(n2);
      if (key2 === 'bubbles') {
        const bt = document.createElement('select');
        bt.className = 'ind-num fp-bt';
        bt.style.width = '52px';
        bt.title = 'Bubble threshold — how much the delta must exceed the median before a bubble appears';
        bt.setAttribute('aria-label', 'Big-order bubble threshold');
        [[1.5, '\u00d71.5'], [2, '\u00d72'], [3, '\u00d73']].forEach((pair) => {
          const o = document.createElement('option');
          o.value = String(pair[0]); o.textContent = pair[1];
          bt.appendChild(o);
        });
        bt.value = String(settings.bubbleT);
        bt.addEventListener('change', () => { setBubbleT(bt.value); });
        r2.appendChild(bt);
      }
      menu.appendChild(r2);
      menuExtras.push({ key: key2, vis: v2, row: r2 });
    }
  }
  /** Settings panel (ui.js) drives the same setters from its own modal —
   *  keep the ƒx menu controls in sync when it changes something behind
   *  our back. The panel re-reads live state every time it opens, so the
   *  reverse direction needs no event. */
  function syncMenuControls() {
    if (!menuRow || !menuRow.isConnected) return;
    if (menuVis) menuVis.checked = settings.on;
    if (menuSel) menuSel.value = settings.colorMode;
    if (menuNum) menuNum.value = settings.levels;
    if (menuImb) menuImb.value = String(settings.imbRatio);
    for (const e of menuExtras) {
      if (e.vis) e.vis.checked = settings[e.key];
      e.row.classList.toggle('off', !settings[e.key]);
    }
    const off = !settings.on;
    menuRow.classList.toggle('off', off);
    if (menuSub) {
      menuSub.classList.toggle('off', off);
      if (menuSub._dim) menuSub._dim(settings.on);
    }
    updateNote();
  }
  document.addEventListener('fp-settings-changed', syncMenuControls);
  function noteText() {
    if (mode.kind === 'flow') {
      if (stats.engine === 'hybrid') {
        const n = stats.tickBars || 0;
        return n > 0
          ? 'Real ticks on the newest ' + n + ' bars \u2014 estimated (klines) rows before them.'
          : 'Hybrid order flow \u2014 tick tail + estimated rows.';
      }
      return stats.engine === 'ticks'
        ? 'Real Binance order flow \u2014 tick-exact rows at any zoom.'
        : 'Real Binance volume & taker buy/sell split.';
    }
    if (mode.kind === 'est') {
      return stats.rowSrc === 'm1'
        ? 'Estimated \u2014 real M1 row volume, split modeled.'
        : 'Estimated from candle volume \u2014 rows modeled.';
    }
    if (mode.kind === 'mismatch') return 'Volume feed mismatch \u2014 overlay suppressed.';
    return 'No volume data for this market.';
  }
  function updateNote() {
    if (menuRow && menuRow._note) menuRow._note.textContent = noteText();
  }
  function refreshBadge() { updateNote(); requestUpdate(); }

  /* ---------------- boot ---------------- */
  attach();
  try { C.chartApi.chart.timeScale().subscribeVisibleLogicalRangeChange(onRange); } catch (e) { /* older build */ }
  buildMenuSection(); // indicators.js may render before or after this module
  if (needData()) ensureWindow(false);

  /* test/debug surface */
  C.footprint = {
    setEnabled, setLevels, setColorMode, setImbRatio, setCvd, setProfile, setSignals,
    setBubbles, setMini, setDeltaHist, setBubbleT,
    volumeSeries,                       // TASK 61 — real volume map for volume-less charts (CVD)
    state() {
      return {
        on: settings.on, levels: settings.levels, mode: mode.kind, label: mode.label,
        colorMode: settings.colorMode, imbRatio: settings.imbRatio,
        cvd: settings.cvd, profile: settings.profile, signals: settings.signals,
        mini: settings.mini, bubbles: settings.bubbles, bubbleT: settings.bubbleT,
        deltahist: settings.deltahist, candlesHidden: candlesHiddenNow(),
        engine: stats.engine, rowSrc: stats.rowSrc, tickBars: stats.tickBars || 0, note: noteText(),
        colors: colorsSnapshot(),
        windows: cache.size, drawn: drawnCandles, error: stats.lastError,
        attached: !!attachedTo, zoomedIn,
      };
    },
  };
})();
/* __COREX_FP_TAIL__ */
