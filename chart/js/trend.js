/* =========================================================================
 * COREX Terminal — trend.js
 * Smart Trend Finder sidebar: composite trend rating for the selected
 * asset on every timeframe (1m–1D) plus an overall gauge.
 *
 * Rating per timeframe = sum of five classic signals (−5 … +5):
 *   · close above EMA20          (+1 / −1)
 *   · close above EMA50          (+1 / −1)
 *   · EMA20 rising vs 5 bars ago (+1 / −1)
 *   · RSI(14) > 55 / < 45        (+1 / −1 / 0)
 *   · MACD line above signal     (+1 / −1)
 * Buckets: ≥4 Strong Buy · ≥2 Buy · >−2 Neutral · >−4 Sell · ≤−4 Strong Sell
 *
 * The overall gauge is the average score across timeframes. Rows are
 * clickable — tap one to switch the chart to that timeframe.
 * Refreshes on symbol change and every 90 s.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  const root = document.getElementById('side-trend');
  if (!root) return;

  const REFRESH_MS = 90000;
  const MIN_BARS = 60;

  // ------------------------------------------------------------------
  // Indicator math
  // ------------------------------------------------------------------
  function ema(vals, period) {
    if (vals.length < period) return null;
    const k = 2 / (period + 1);
    let e = 0;
    for (let i = 0; i < period; i++) e += vals[i];
    e /= period;
    for (let i = period; i < vals.length; i++) e = vals[i] * k + e * (1 - k);
    return e;
  }

  function rsi(closes, period) {
    if (closes.length < period + 1) return null;
    let g = 0, l = 0;
    for (let i = 1; i <= period; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) g += d; else l -= d;
    }
    let ag = g / period, al = l / period;
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      ag = (ag * (period - 1) + Math.max(d, 0)) / period;
      al = (al * (period - 1) + Math.max(-d, 0)) / period;
    }
    if (al === 0) return 100;
    return 100 - 100 / (1 + ag / al);
  }

  function macdSignal(closes) {
    if (closes.length < 40) return null;
    const e12 = emaSeries(closes, 12), e26 = emaSeries(closes, 26);
    if (!e12 || !e26) return null;
    const line = [];
    for (let i = 0; i < closes.length; i++) {
      if (e12[i] !== null && e26[i] !== null) line.push(e12[i] - e26[i]);
    }
    if (line.length < 9) return null;
    const sig = ema(line, 9);
    return { macd: line[line.length - 1], signal: sig };
  }

  function emaSeries(vals, period) {
    if (vals.length < period) return null;
    const k = 2 / (period + 1);
    const out = new Array(vals.length).fill(null);
    let e = 0;
    for (let i = 0; i < period; i++) e += vals[i];
    e /= period;
    out[period - 1] = e;
    for (let i = period; i < vals.length; i++) {
      e = vals[i] * k + e * (1 - k);
      out[i] = e;
    }
    return out;
  }

  /** composite score −5…+5 for one timeframe */
  function scoreTf(bars) {
    if (!bars || bars.length < MIN_BARS) return null;
    const closes = bars.map((b) => b.close);
    const last = closes[closes.length - 1];
    const e20 = ema(closes, 20);
    const e50 = ema(closes, 50);
    const e20prev = ema(closes.slice(0, -5), 20);
    const r = rsi(closes, 14);
    const m = macdSignal(closes);
    if (e20 === null || e50 === null || e20prev === null || r === null || m === null) return null;

    let s = 0;
    s += last > e20 ? 1 : -1;
    s += last > e50 ? 1 : -1;
    s += e20 > e20prev ? 1 : -1;
    s += r > 55 ? 1 : (r < 45 ? -1 : 0);
    s += m.macd > m.signal ? 1 : -1;
    return s;
  }

  function rating(score) {
    if (score >= 4) return { label: 'Strong Buy', cls: 'sb' };
    if (score >= 2) return { label: 'Buy', cls: 'b' };
    if (score > -2) return { label: 'Neutral', cls: 'n' };
    if (score > -4) return { label: 'Sell', cls: 's' };
    return { label: 'Strong Sell', cls: 'ss' };
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  function skeleton() {
    root.innerHTML =
      '<div class="tf-skel-block"><div class="tf-skel w60"></div><div class="tf-skel w40"></div><div class="tf-skel gauge"></div></div>' +
      C.TIMEFRAMES.map(() =>
        '<div class="tf-skel-block"><div class="tf-skel row"></div></div>'
      ).join('') +
      '<div class="tf-note">Crunching EMA20/50 · RSI(14) · MACD across timeframes…</div>';
  }

  function render(sym, results) {
    // refresh() passes the symbol OBJECT; older callers passed the id
    const symObj = typeof sym === 'string' ? C.getSymbol(sym) : (sym || null);
    // overall = average of available timeframe scores
    const scores = C.TIMEFRAMES.map((t) => results[t.id]).filter((s) => s !== undefined && s !== null);
    const overall = scores.length
      ? scores.reduce((a, b) => a + b, 0) / scores.length
      : null;
    const ov = overall === null ? null : rating(overall);
    const pos = overall === null ? 50 : ((overall + 5) / 10) * 100;

    let html =
      '<div class="tf-head">' +
        '<div><div class="tf-sym">' + sym.id + '</div>' +
        '<div class="tf-sub">' + (symObj ? symObj.name : '') + '</div></div>' +
        '<div class="tf-updated" id="tf-updated">' + updatedLabel() + '</div>' +
      '</div>' +
      '<div class="gauge-wrap">' +
        '<div class="gauge-scale"><span>Strong Sell</span><span>Neutral</span><span>Strong Buy</span></div>' +
        '<div class="gauge"><div class="gauge-fill"></div><i class="gauge-needle" style="left:' + pos.toFixed(1) + '%"></i></div>' +
        '<div class="gauge-verdict ' + (ov ? ov.cls : 'n') + '">' + (ov ? ov.label : 'No data') + '</div>' +
        '<div class="gauge-cap">Overall trend — average of all timeframes</div>' +
      '</div>' +
      '<div class="tf-rows">';

    const tfsRow = C.TIMEFRAMES.filter((t) => !t.spotOnly || (symObj && symObj.source === 'binance-spot'));
    for (const tf of tfsRow) {
      const s = results[tf.id];
      const rt = s === undefined || s === null ? null : rating(s);
      const p = s === undefined || s === null ? 50 : ((s + 5) / 10) * 100;
      html +=
        '<button class="tf-row' + (tf.id === C.state.tf ? ' active' : '') + '" data-tf="' + tf.id + '" title="Switch chart to ' + tf.label + '">' +
          '<span class="tfr-name">' + tf.label + '</span>' +
          '<span class="tfr-meter"><i style="left:' + p.toFixed(1) + '%"></i></span>' +
          '<span class="tfr-rating ' + (rt ? rt.cls : 'na') + '">' + (rt ? rt.label : '—') + '</span>' +
        '</button>';
    }

    html +=
      '</div>' +
      '<div class="tf-note">Composite of EMA20/50 trend, RSI(14) and MACD per timeframe. ' +
      'Tap a row to open that timeframe on the chart. Auto-refreshes every 90 s.</div>';

    root.innerHTML = html;

    root.querySelectorAll('.tf-row').forEach((row) => {
      row.addEventListener('click', () => {
        C.setTf(row.dataset.tf);
        root.querySelectorAll('.tf-row').forEach((r) => r.classList.toggle('active', r === row));
        if (C.ui.toast) C.ui.toast('Chart switched to ' + C.getTf(row.dataset.tf).label);
      });
    });
  }

  function updatedLabel() {
    if (!lastUpdated) return '';
    const d = new Date(lastUpdated * 1000);
    return 'Updated ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function errorState(msg) {
    root.innerHTML =
      '<div class="tf-error">' + msg + '</div>' +
      '<div class="tf-note">The trend engine needs OHLC data for every timeframe. ' +
      'If the market is closed or a feed is down, some rows may stay empty.</div>';
  }

  // ------------------------------------------------------------------
  // Data refresh
  // ------------------------------------------------------------------
  let seq = 0;
  let trendGapPending = false;   // v52.1 — no gap before the FIRST fetch
  let busy = false;
  let lastUpdated = 0;
  let lastResults = {};
  let lastSym = '';
  let lastClosedRun = 0;         // v52.2 — last full sweep (open OR closed)

  async function refresh() {
    if (busy) return;
    // v52.2 — weekend gate: while the OANDA session is closed the bars
    // cannot change, so a full 9-timeframe re-sweep every 90 s is pure
    // proxy load. Hold a 10-min honest re-check instead; the FIRST load
    // and every symbol switch still fetch — the panel keeps working for
    // analysis during the close.
    try {
      const ses = C.marketSession && C.marketSession(C.state.symbolId);
      if (ses && ses.closed && ses.feed === 'oanda' && lastSym === C.state.symbolId &&
          Date.now() - lastClosedRun < 600000) return;
    } catch (e) { /* never block the panel */ }
    lastClosedRun = Date.now();
    busy = true;
    const mySeq = ++seq;
    const symId = C.state.symbolId;
    skeleton();

    const results = {};
    let okCount = 0;
    // Task 17 — same rule as the top-bar pills: 1s exists only on Binance
    // spot. Asking OANDA for it threw "No OANDA granularity", which the
    // breaker treated as a broker outage — that opened the circuit and
    // killed the whole panel for gold (no fallback) while fx silently
    // degraded to Yahoo. Filter the list per symbol instead.
    const symForTfs = C.getSymbol(symId);
    const tfs = C.TIMEFRAMES.filter((t) => !t.spotOnly || (symForTfs && symForTfs.source === 'binance-spot'));
    for (const tf of tfs) {
      // v52.1 — breathe between timeframe fetches: each getKlines is a NEW
      // TLS connection through the PHP proxy, and OANDA's published guidance
      // is ≤2 NEW connections/sec. Back-to-back history loads during a
      // refresh sweep ran at ~2-6/s; a 500 ms gap holds the sweep at/below
      // the recommendation with zero visible cost (skeleton is showing and
      // the panel renders once at the end anyway).
      if (trendGapPending) await new Promise((r) => setTimeout(r, 500));
      trendGapPending = true;
      try {
        const bars = await C.getKlines(symId, tf.id);
        if (mySeq !== seq) return;            // superseded
        const s = scoreTf(bars);
        if (s !== null) { results[tf.id] = s; okCount++; }
      } catch (e) {
        if (mySeq !== seq) return;
        // leave this timeframe empty
      }
    }

    busy = false;
    if (mySeq !== seq) return;
    if (okCount === 0) {
      errorState('No trend data available right now for ' + symId + '.');
      return;
    }
    lastResults = results;
    lastSym = symId;
    lastUpdated = Math.floor(Date.now() / 1000);
    render(C.getSymbol(symId), results);
  }

  function rerenderRowActive() {
    root.querySelectorAll('.tf-row').forEach((r) => {
      r.classList.toggle('active', r.dataset.tf === C.state.tf);
    });
  }

  // ------------------------------------------------------------------
  // Wiring
  // ------------------------------------------------------------------
  C.on('symbol-changed', refresh);
  C.on('tf-changed', rerenderRowActive);
  setInterval(refresh, REFRESH_MS);
  refresh();
})();
