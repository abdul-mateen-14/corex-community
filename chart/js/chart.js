/* =========================================================================
 * COREX Terminal (Light Edition) — chart.js
 * lightweight-charts v5 — candlesticks (hollow near-black bullish /
 * solid black bearish) or line chart, light theme, OHLC legend,
 * realtime merging via COREX.bus events.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  const MAX_BARS = 10000;
  const HARD_MAX = 50000;    // absolute cap once back-history batches are prepended (deep backtesting / replay)
  const OLDER_EDGE = 25;    // start back-loading when panned within N bars of the oldest candle

  const el = {
    host: document.getElementById('chart-host'),
    legend: document.getElementById('legend'),
    msg: document.getElementById('chart-msg'),
  };

  let chart = null;
  let series = null;
  let bars = [];
  const barMap = new Map();
  let hovered = null;
  let loadSeq = 0; // guard against out-of-order loads
  const older = { loading: false, exhausted: false, seq: 0 }; // back-history loader state
  let posLines = [];   // trade position price lines (fed by trade.js)
  let replay = null;   // bar-replay state { full: bars[], idx } | null

  /* v58 single terminal — per-theme candle/plate defaults. NO traditional
     green/red here on purpose: the CoreX signature look (near-black hollow
     bullish / solid black bearish on the frosted paper chrome; near-white
     hollow bullish / solid white bearish on the moto canvas) is kept per
     theme. A user palette (toolbar Paint button) is stored PER THEME and
     overrides COLORS at runtime; Reset restores the active theme's
     defaults. Switching theme follows the theme's own palette — and when
     the other theme was customized but this one never was, the picks
     carry over through CXTheme.adaptColor so near-black candles become
     near-white (and vice versa) instead of turning invisible. */
  const THEME_DEFAULTS = {
    light: {
      bg: '#ffffff',                 // chart plate — #chart-area white, matches the frosted light chrome
      text: '#5c636e',               // axis text = site muted (light)
      grid: '#ededed',
      border: '#d3d3d3',
      upBody: 'rgba(255,255,255,0)', // hollow bullish candle (chart bg shows through)
      upBorder: '#1a1f2e',           // near-black outline
      upWick: '#1a1f2e',             // near-black wick
      downBody: '#000000',           // filled black bearish candle
      downBorder: '#000000',
      downWick: '#000000',
      line: '#3d434c',
      // explicit last-price line color: the transparent upBody would make
      // the line invisible whenever the latest candle is bullish
      priceLine: '#71747d',
      watermark: 'rgba(26,31,46,0.06)',
    },
    dark: {
      bg: '#0b0b0e',                 // moto canvas (site --bg-2) — matches the glass chrome
      text: '#9ba1a8',               // axis text = site muted (dark)
      grid: '#1a1a20',
      border: '#26262e',
      upBody: 'rgba(255,255,255,0)',
      upBorder: '#e3e9f1',           // near-white outline
      upWick: '#e3e9f1',             // near-white wick
      downBody: '#ffffff',           // filled white bearish candle
      downBorder: '#ffffff',
      downWick: '#ffffff',
      line: '#c9d1da',
      priceLine: '#c7ccd4',
      watermark: 'rgba(213,218,227,0.06)',
    },
  };
  const PALETTE_KEYS = { light: 'corex_palette_v1', dark: 'corexdark_palette_v1' };
  let THEME = (window.CXTheme && window.CXTheme.get()) || 'light';
  let DEFAULTS = Object.assign({}, THEME_DEFAULTS[THEME] || THEME_DEFAULTS.light);
  const COLORS = Object.assign({}, DEFAULTS);

  function palKey() { return PALETTE_KEYS[THEME] || PALETTE_KEYS.light; }
  function loadPaletteKey(key) {
    try {
      const p = JSON.parse(localStorage.getItem(key) || 'null');
      return p && typeof p === 'object' && p.bg ? p : null;
    } catch (e) { return null; }
  }
  function savePaletteKey(key, p) {
    try { if (p) localStorage.setItem(key, JSON.stringify(p)); else localStorage.removeItem(key); } catch (e) { /* private mode etc. */ }
  }
  /* v58 — theme-switch palette carry-over: seed the NEW theme's palette
     from the other theme's customized picks (colors adapted). When neither
     theme was customized this is a no-op and each theme simply shows its
     own CoreX defaults — exactly the requested behavior. */
  function carryPalette(fromTheme, toTheme) {
    if (loadPaletteKey(PALETTE_KEYS[toTheme])) return;   // this theme already has its own picks
    const other = loadPaletteKey(PALETTE_KEYS[fromTheme]);
    if (!other || !window.CXTheme || !window.CXTheme.adaptColor) return;
    const toDark = toTheme === 'dark';
    savePaletteKey(PALETTE_KEYS[toTheme], {
      bg: other.bg && bgLuma(other.bg) > 0.5 ? THEME_DEFAULTS.dark.bg : THEME_DEFAULTS.light.bg,
      up: CXTheme.adaptColor(other.up || '', toDark),
      down: CXTheme.adaptColor(other.down || '', toDark),
      line: CXTheme.adaptColor(other.line || '', toDark),
      hollow: !!other.hollow,
    });
  }

  /* ----------------------------------------------------------------
   * User palette — candles & background (toolbar Paint button).
   * Four picks (background / up / down / line) + a hollow-up toggle;
   * text, grid, borders, watermark and the price line are derived
   * from the background automatically so contrast always works.
   * ---------------------------------------------------------------- */
  function loadPalette() { return loadPaletteKey(palKey()); }
  function savePalette(p) { savePaletteKey(palKey(), p); }
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    return m ? [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)] : [0, 0, 0];
  }
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map(function (v) {
      return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    }).join('');
  }
  function mixHex(a, b, t) {
    const A = hexToRgb(a), B = hexToRgb(b);
    return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
  }
  function bgLuma(hex) {
    const c = hexToRgb(hex).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function applyPalette() {
    const picks = loadPalette();
    if (!picks) { Object.assign(COLORS, DEFAULTS); return; }   // DEFAULTS follow the active theme
    const darkBg = bgLuma(picks.bg) <= 0.5;
    const ink = darkBg ? '#d5dae3' : '#1a1f2e';
    const edge = darkBg ? '#e3e9f1' : '#000000';
    COLORS.bg = picks.bg;
    COLORS.text = ink;
    COLORS.grid = mixHex(picks.bg, edge, 0.07);
    COLORS.border = mixHex(picks.bg, edge, 0.17);
    COLORS.upBorder = picks.up;
    COLORS.upWick = picks.up;
    COLORS.upBody = picks.hollow ? 'rgba(255,255,255,0)' : picks.up;
    COLORS.downBorder = picks.down;
    COLORS.downWick = picks.down;
    COLORS.downBody = picks.down;
    COLORS.line = picks.line;
    COLORS.priceLine = mixHex(ink, picks.bg, 0.38);
    const c = hexToRgb(ink);
    COLORS.watermark = 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',0.05)';
  }
  applyPalette();

  // v58 — theme switch: re-base defaults, carry over an un-customized
  // palette from the other theme (adapted), repaint everything live.
  if (window.CXTheme) {
    CXTheme.onChange(function (t, prev) {
      THEME = t;
      DEFAULTS = Object.assign({}, THEME_DEFAULTS[t] || THEME_DEFAULTS.light);
      carryPalette(prev, t);
      applyPalette();
      applyChartColorsLive();
      C.emit('palette-changed');
      // keep the picker values honest if it is open during the switch
      const popEl = document.getElementById('palette-pop');
      if (popEl && popEl.classList.contains('open') && typeof syncPopSafe === 'function') syncPopSafe();
    });
  }
  /* palette popover resync hook — replaced below when the popover exists */
  function syncPopSafe() { /* no popover on this page (embed) */ }

  // ------------------------------------------------------------------
  // Watermark — subtle symbol + brand text drawn behind the price
  // series. v5 removed the built-in watermark option, so this is a
  // tiny series primitive at 'bottom' z-order (above the grid, below
  // candles) — and it is captured by chart.takeScreenshot() too.
  // ------------------------------------------------------------------
  function createWatermark(options) {
    const state = Object.assign(
      { lines: [], color: 'rgba(0,0,0,0.05)', fontFamily: 'Arial, sans-serif' },
      options
    );
    const renderer = {
      draw(target) {
        target.useBitmapCoordinateSpace((scope) => {
          if (!state.lines.length) return;
          const ctx = scope.context;
          const hpr = scope.horizontalPixelRatio || 1;
          const vpr = scope.verticalPixelRatio || 1;
          // auto-scale with pane width (CSS px -> device px)
          const cssW = scope.bitmapSize.width / hpr;
          const cssSym = Math.max(30, Math.min(76, Math.round(cssW / 11)));
          const cssBrand = Math.max(11, Math.round(cssSym * 0.3));
          const symDev = cssSym * vpr;
          const brandDev = cssBrand * vpr;
          const gapDev = cssSym * 0.22 * vpr;
          const cx = scope.bitmapSize.width / 2;
          let y = scope.bitmapSize.height / 2 - (symDev + gapDev + brandDev) / 2;
          ctx.save();
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = state.color;
          state.lines.forEach((line, i) => {
            const dev = i === 0 ? symDev : brandDev;
            ctx.font = (i === 0 ? '800 ' : '600 ') + Math.round(dev) + 'px ' + state.fontFamily;
            try { ctx.letterSpacing = (i === 0 ? Math.round(cssSym * 0.06 * hpr) : 0) + 'px'; } catch (err) { /* older canvas */ }
            ctx.fillText(line, cx, y + dev / 2);
            y += dev + (i === 0 ? gapDev : 0);
          });
          ctx.restore();
        });
      },
    };
    const view = { renderer: () => renderer, zOrder: () => 'bottom' };
    const primitive = {
      paneViews() { return [view]; },
      updateAllViews() { /* options are read at draw time */ },
      attached(param) { primitive._req = param && param.requestUpdate; },
      detached() { primitive._req = null; },
      applyOptions(opts) {
        Object.assign(state, opts || {});
        if (primitive._req) primitive._req();
      },
    };
    return primitive;
  }

  const WATERMARK = createWatermark({
    color: COLORS.watermark,
    fontFamily: "'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
  });

  /* Watermark visibility — user toggle (Paint popover / Settings panel),
     persisted under the shared cx.* localStorage namespace (same
     convention as ui.js). */
  const WM_KEY = 'cx.watermark';
  let wmVisible = true;
  try { wmVisible = localStorage.getItem(WM_KEY) !== '0'; } catch (e) { /* private mode */ }

  function updateWatermarkText() {
    const sym = C.getSymbol(C.state.symbolId);
    WATERMARK.applyOptions({ lines: wmVisible && sym ? [sym.id, 'CoreX'] : [] });
  }

  /* Footprint-only mode — hide the candles (or line) so ONLY the
     order-flow overlay shows. The series stays in the chart: it anchors
     the price scale, the crosshair OHLC readout and the coordinate math
     the drawings/footprint render through — its paint just goes fully
     transparent. Persisted under the shared cx.* namespace. */
  const CHIDE_KEY = 'cx.candlesHidden';
  let candlesHidden = false;
  try { candlesHidden = localStorage.getItem(CHIDE_KEY) === '1'; } catch (e) { /* private mode */ }
  const PAINT_NONE = 'rgba(0,0,0,0)';

  /* Display preferences — price-scale mode (log / percentage), grid
     visibility and magnet crosshair (Settings panel, Task 48).
     Persisted under the shared cx.* namespace and applied right after
     chart creation so they survive reloads like the watermark toggle.
     (The Baseline chart type was dropped — the vendored lightweight-charts
     build renders a broken BaselineSeries fill that blanks the canvas;
     Heikin Ashi ships instead as the sixth type, built on the solid
     CandlestickSeries.) */
  const SCALE_KEY = 'cx.scalemode';
  const GRID_KEY = 'cx.grid';
  const MAGNET_KEY = 'cx.magnet';
  let scaleMode = 'normal';   // 'normal' | 'log' | 'pct'
  let gridVisible = true;
  let magnetX = false;
  try {
    const sm = localStorage.getItem(SCALE_KEY);
    if (sm === 'log' || sm === 'pct') scaleMode = sm;
    gridVisible = localStorage.getItem(GRID_KEY) !== '0';
    magnetX = localStorage.getItem(MAGNET_KEY) === '1';
  } catch (e) { /* private mode */ }

  /** rgba() from a #rgb / #rrggbb color + alpha — area fills and the
      baseline bands derive from the (palette-aware) line color so the
      Paint popover keeps recoloring every chart type. */
  function hexA(hex, a) {
    try {
      let h = String(hex || '').replace('#', '');
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      const n = parseInt(h, 16);
      if (!Number.isFinite(n)) return hex;
      return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
    } catch (e) { return hex; }
  }

  function applyDisplayPrefs() {
    if (!chart) return;
    try {
      chart.priceScale('right').applyOptions({
        mode: scaleMode === 'log' ? 1 : scaleMode === 'pct' ? 2 : 0,
      });
    } catch (e) { /* ignore */ }
    try {
      chart.applyOptions({
        grid: { vertLines: { visible: gridVisible }, horzLines: { visible: gridVisible } },
        crosshair: { mode: magnetX ? LightweightCharts.CrosshairMode.Magnet : LightweightCharts.CrosshairMode.Normal },
      });
    } catch (e) { /* ignore */ }
  }

  /** Baseline anchor removed — the vendored build's BaselineSeries fill
      renderer throws addColorStop(NaN) every frame and blanks the canvas
      (repro'd standalone with library defaults). Heikin Ashi ships
      instead: smoothed OHLC drawn through CandlestickSeries. */

  /** Heikin Ashi — smoothed candle math. HA close = mean of the raw
      OHLC; HA open = midpoint of the previous HA body; high/low wicks
      envelope the raw bar plus the computed body. Only the PRICE SERIES
      is smoothed — drawings, studies, alerts and the legend keep raw
      values so nothing else changes behavior. */
  let haLast = null;   // previous HA candle { open, close, high, low }
  function haOf(b, prev) {
    const hc = (b.open + b.high + b.low + b.close) / 4;
    const ho = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
    return {
      open: ho, close: hc,
      high: Math.max(b.high, ho, hc),
      low: Math.min(b.low, ho, hc),
    };
  }
  function haSeriesData() {
    let prev = null;
    const out = bars.map((b) => {
      const ha = haOf(b, prev);
      prev = ha;
      return { time: b.time, open: ha.open, high: ha.high, low: ha.low, close: ha.close };
    });
    haLast = prev;
    return out;
  }
  function seriesData() {
    return C.state.chartType === 'heikin' ? haSeriesData() : bars.map(toSeriesPoint);
  }
  /** point for series.update() — Heikin folds the new bar into the
      running HA body so realtime ticks keep the smoothing chain.
      isNewBar marks a bar that was just PUSHED onto the stack (as
      opposed to a tick updating the still-forming last bar): the HA
      chain may only advance on new bars, otherwise the forming candle
      recomputes its HA-open from its own previous tick and drifts
      intra-bar. */
  function nextPoint(b, isNewBar) {
    if (C.state.chartType !== 'heikin') return toSeriesPoint(b);
    const ha = haOf(b, haLast);
    if (isNewBar || !haLast) haLast = ha; // advance chain only when a bar completes
    return { time: b.time, open: ha.open, high: ha.high, low: ha.low, close: ha.close };
  }

  /** live paint for the price series, honoring the hidden-candles flag.
      Shared by makeSeries() and applyChartColorsLive() so toggling from
      the Settings panel, a palette repaint or a chart-type switch all
      keep the same rule. Covers every chart type (Task 48: bars, area,
      heikin added alongside candles / hollow / line). */
  function candlePaint() {
    if (C.state.chartType === 'line') return { color: candlesHidden ? PAINT_NONE : COLORS.line };
    if (C.state.chartType === 'area') {
      const c = candlesHidden ? PAINT_NONE : COLORS.line;
      return {
        lineColor: c, topColor: hexA(c, 0.26), bottomColor: hexA(c, 0.02),
        lineWidth: 2, priceLineColor: COLORS.priceLine,
      };
    }
    if (C.state.chartType === 'bars') {
      return {
        upColor: candlesHidden ? PAINT_NONE : COLORS.upBorder,
        downColor: candlesHidden ? PAINT_NONE : COLORS.downBody,
        priceLineColor: COLORS.priceLine,
      };
    }
    if (candlesHidden) {
      return {
        upColor: PAINT_NONE, downColor: PAINT_NONE,
        borderUpColor: PAINT_NONE, borderDownColor: PAINT_NONE,
        wickUpColor: PAINT_NONE, wickDownColor: PAINT_NONE,
        priceLineColor: COLORS.priceLine,
      };
    }
    // candles + heikin draw FILLED bodies; hollow keeps the palette body
    const filled = C.state.chartType !== 'hollow';
    return {
      upColor: filled ? COLORS.upBorder : COLORS.upBody,
      downColor: COLORS.downBody,
      borderUpColor: COLORS.upBorder, borderDownColor: COLORS.downBorder,
      wickUpColor: COLORS.upWick, wickDownColor: COLORS.downWick,
      priceLineColor: COLORS.priceLine,
    };
  }

  function makeSeries() {
    if (series) {
      chart.removeSeries(series);
      series = null;
    }
    if (C.state.chartType === 'hollow' || C.state.chartType === 'candles') {
      // 'candles' = classic filled bodies; 'hollow' = palette-driven body
      // (edition default upBody is transparent → hollow candlesticks)
      series = chart.addSeries(LightweightCharts.CandlestickSeries, Object.assign({
        borderVisible: true,
        priceLineVisible: true,
        lastValueVisible: true,
      }, candlePaint()));
    } else if (C.state.chartType === 'bars') {
      // OHLC bars — open/close ticks colored by direction (Task 48)
      series = chart.addSeries(LightweightCharts.BarSeries, Object.assign({
        thinBars: false,
        priceLineVisible: true,
        lastValueVisible: true,
      }, candlePaint()));
    } else if (C.state.chartType === 'area') {
      // close line with a gradient fill under it (Task 48)
      series = chart.addSeries(LightweightCharts.AreaSeries, Object.assign({
        priceLineVisible: true,
        lastValueVisible: true,
      }, candlePaint()));
    } else if (C.state.chartType === 'heikin') {
      // Heikin Ashi — smoothed candles (Task 48); the fill renderer bug
      // in the vendored BaselineSeries ruled the native type out
      series = chart.addSeries(LightweightCharts.CandlestickSeries, Object.assign({
        borderVisible: true,
        priceLineVisible: true,
        lastValueVisible: true,
      }, candlePaint()));
    } else {
      series = chart.addSeries(LightweightCharts.LineSeries, {
        color: candlesHidden ? PAINT_NONE : COLORS.line,
        lineWidth: 2,
      });
    }
    series.applyOptions({
      priceFormat: { type: 'price', precision: precision(), minMove: 1 / Math.pow(10, precision()) },
    });
    posLines = []; // old lines died with the old series; trade.js redraws
    // re-apply existing bars
    const data = seriesData();
    series.setData(data);
    updateLegend(bars.length ? bars[bars.length - 1] : null);
    // watermark primitive — behind the series; also captured by screenshots
    try { series.attachPrimitive(WATERMARK); } catch (e) { /* older build */ }
    updateWatermarkText();
  }

  function precision() {
    const sym = C.getSymbol(C.state.symbolId);
    return C.pricePrecision(sym, bars.length ? bars[bars.length - 1].close : undefined);
  }

  /** Re-apply the ACTIVE instrument's price decimals to the live series —
   *  the price axis, the last-price label and the crosshair all read
   *  priceFormat, so switching BTCUSD (2) → DOGEUSDT (5) must retune it
   *  or every price keeps the PREVIOUS asset's decimals. This is the
   *  "precision follows the asset's pip" fix: the catalog's per-instrument
   *  precision (exchange tickSize / broker pip size) drives it. */
  function applyPrecision() {
    if (!series) return;
    const p = precision();
    series.applyOptions({
      priceFormat: { type: 'price', precision: p, minMove: 1 / Math.pow(10, p) },
    });
    updateLegend(bars.length ? bars[bars.length - 1] : null);
  }

  function toSeriesPoint(b) {
    return C.state.chartType === 'line' || C.state.chartType === 'area' || C.state.chartType === 'baseline'
      ? { time: b.time, value: b.close }
      : { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
  }

  function applyBars(list, reset) {
    bars = list.slice(-MAX_BARS);
    barMap.clear();
    for (const b of bars) barMap.set(b.time, b);
    if (series) { series.setData(seriesData()); }
    // reset=true (symbol/timeframe switch, retry, reset button): restore a
    // clean default view. Without this, the zoom level and manual price
    // scale of the previous instrument (e.g. BTC at 100k) carried over to
    // the next one (e.g. EURUSD at 1.08) and made the chart unusable.
    if (reset) resetView(); else chart.timeScale().scrollToRealTime();
    updateLegend(bars.length ? bars[bars.length - 1] : null);
    C.emit('chart-bars-updated', { symbolId: C.state.symbolId, tf: C.state.tf, reset: !!reset });
  }

  function updateLastBar(bar) {
    if (!series || !bars.length) return;
    const last = bars[bars.length - 1];
    let isNewBar = false;
    if (bar.time === last.time) {
      bars[bars.length - 1] = bar;
    } else if (bar.time > last.time) {
      isNewBar = true;
      bars.push(bar);
      if (bars.length > MAX_BARS) bars.shift();
    } else {
      return;
    }
    barMap.set(bar.time, bar);
    series.update(nextPoint(bar, isNewBar));
    updateLegend(bar);
    C.emit('chart-bars-updated', { symbolId: C.state.symbolId, tf: C.state.tf });
  }

  // ------------------------------------------------------------------
  // Legend
  // ------------------------------------------------------------------
  let axW = 0;                       // last published price-scale width
  function updateLegend(bar) {
    // #legend is a static scaffold (index.html) that also hosts the trade
    // button — refresh only the text spans, never the whole box
    const sym = C.getSymbol(C.state.symbolId);
    const symEl = document.getElementById('lg-sym');
    const nameEl = document.getElementById('lg-name');
    const tfEl = document.getElementById('lg-tf');
    const typeEl = document.getElementById('lg-type');
    const ohlcEl = document.getElementById('lg-ohlc');
    if (!symEl || !ohlcEl) return;
    if (!sym) {
      symEl.textContent = '';
      nameEl.textContent = '';
      if (tfEl) tfEl.textContent = '';
      ohlcEl.innerHTML = '';
      if (typeEl) typeEl.textContent = '';
      return;
    }
    symEl.textContent = sym.id;
    nameEl.textContent = sym.name;
    if (tfEl) tfEl.textContent = C.getTf(C.state.tf).label;
    const TYPE_NAMES = { candles: 'Candles', hollow: 'Hollow', line: 'Line', bars: 'Bars', area: 'Area', heikin: 'Heikin Ashi' };
    if (typeEl) typeEl.textContent = TYPE_NAMES[C.state.chartType] || 'Hollow';
    if (!bar) { ohlcEl.innerHTML = ''; return; }
    const chg = bar.open ? ((bar.close - bar.open) / bar.open) * 100 : 0;
    const cls = chg >= 0 ? 'up' : 'down';
    const p = C.pricePrecision(sym, bar.close);
    const closeKind = C.state.chartType === 'line' || C.state.chartType === 'area' || C.state.chartType === 'baseline';
    const values = closeKind
      ? `<span class="lg-c">Close <b class="${cls}">${C.fmtPrice(bar.close, p)}</b></span>`
      : `<span class="lg-o">O <b>${C.fmtPrice(bar.open, p)}</b></span>` +
        ` <span class="lg-h">H <b>${C.fmtPrice(bar.high, p)}</b></span>` +
        ` <span class="lg-l">L <b>${C.fmtPrice(bar.low, p)}</b></span>` +
        ` <span class="lg-c">C <b class="${cls}">${C.fmtPrice(bar.close, p)}</b></span>`;
    ohlcEl.innerHTML = `${values} <span class="${cls}">${C.fmtPct(chg)}</span>`;

    // publish the live right price-scale width as a CSS var — the mobile
    // legend wraps its price row at it and never walks over the axis
    try {
      const axw = chart.priceScale('right').width();
      if (axw && Math.abs(axw - axW) > 0.5) {
        axW = axw;
        document.documentElement.style.setProperty('--axis-w', Math.round(axw) + 'px');
      }
    } catch (_) { /* chart not ready yet */ }
  }

  // TASK 60 — publish the legend's live height as --lg-h. The legend wraps
  // to a second row on narrow panes (price row + countdown/clock chips),
  // and the flow HUD / the footprint badge used to sit right on that row
  // ("legend on order flow text"). HUD CSS and the footprint badge now
  // read this var, so everything clears the legend by a fixed gap.
  try {
    const lgEl = document.getElementById('legend');
    if (lgEl && window.ResizeObserver) {
      const pubLgH = () => {
        try {
          document.documentElement.style.setProperty('--lg-h', Math.round(lgEl.getBoundingClientRect().height) + 'px');
        } catch (_) { /* detached */ }
      };
      new ResizeObserver(pubLgH).observe(lgEl);
      pubLgH();
    }
  } catch (_) { /* legend optional */ }

  // ------------------------------------------------------------------
  // Chart creation
  // ------------------------------------------------------------------
  function createChart() {
    chart = LightweightCharts.createChart(el.host, {
      autoSize: true,
      layout: {
        background: { type: 'solid', color: COLORS.bg },
        textColor: COLORS.text,
        fontFamily: "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: COLORS.grid },
        horzLines: { color: COLORS.grid },
      },
      rightPriceScale: { borderColor: COLORS.border },
      timeScale: {
        borderColor: COLORS.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: '#9aa2b1', labelBackgroundColor: '#16171c' },
        horzLine: { color: '#9aa2b1', labelBackgroundColor: '#16171c' },
      },
    });

    series = null;
    applyDisplayPrefs(); // restore log/% scale, grid + magnet preferences
    makeSeries();

    chart.subscribeCrosshairMove((param) => {
      if (!param || !param.time || !param.seriesData) {
        hovered = null;
        if (bars.length) updateLegend(bars[bars.length - 1]);
        return;
      }
      const pt = param.seriesData.get(series);
      if (!pt) return;
      hovered = pt;
      const bar = barMap.get(param.time) ||
        { time: param.time, open: pt.open ?? pt.value, high: pt.high ?? pt.value, low: pt.low ?? pt.value, close: pt.close ?? pt.value };
      updateLegend(bar);
    });

    window.addEventListener('resize', () => { /* autoSize handles it */ });

    // progressive back-history trigger (see loadOlder below)
    try { chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRange); } catch (e) { /* older builds */ }
  }

  // ------------------------------------------------------------------
  // Progressive back-history — the first load fetches a fast, compact
  // batch (up to 1500 candles); as the user pans toward the oldest loaded
  // candle, further batches are fetched in the background ("slowly",
  // one step at a time) and prepended while the viewport stays
  // anchored, so the chart can scroll back months/years on demand
  // instead of paying for one huge history request up front.
  // ------------------------------------------------------------------
  function onVisibleRange(range) {
    if (!range || replay) return;             // replay owns the chart
    if (older.loading || older.exhausted) return;
    if (!bars.length) return;
    if (range.from < OLDER_EDGE) loadOlder(range);
  }

  async function loadOlder(range) {
    const seq = ++older.seq;
    const symbolId = C.state.symbolId;
    const tfId = C.state.tf;
    const oldest = bars[0] ? bars[0].time : 0;
    if (!oldest) return;
    older.loading = true;
    showMsg('loading', 'Loading older history…');
    try {
      const list = await C.getKlinesOlder(symbolId, tfId, oldest);
      if (seq !== older.seq) return; // symbol/timeframe switched meanwhile
      const fresh = list.filter((b) => b.time < oldest && b.time > 0);
      if (!fresh.length) { older.exhausted = true; return; } // source ran dry
      const prevLen = bars.length;
      bars = fresh.concat(bars);
      if (bars.length > HARD_MAX) bars = bars.slice(-HARD_MAX);
      const added = bars.length - prevLen; // may differ from fresh.length after the cap
      barMap.clear();
      for (const b of bars) barMap.set(b.time, b);
      // seriesData() (NOT raw toSeriesPoint) so a back-history load in
      // Heikin mode repaints the full smoothed series instead of
      // switching the visible chart to raw candles; it also re-anchors
      // haLast for the next live tick.
      if (series) series.setData(seriesData());
      // Re-anchor the viewport: prepending `added` bars shifts every logical
      // index by `added`. If the scale already kept the time window stable
      // this is a no-op; if it kept logical indices stable it pulls the view
      // back to the exact candles the user was looking at.
      try {
        const after = chart.timeScale().getVisibleLogicalRange();
        const wantFrom = range.from + added;
        if (after && Math.abs(after.from - wantFrom) > 1) {
          chart.timeScale().setVisibleLogicalRange({ from: wantFrom, to: range.to + added });
        }
      } catch (e) { /* best-effort anchoring */ }
      updateLegend(bars[bars.length - 1]);
    } catch (e) {
      // transient network error — the next pan retriggers a load
    } finally {
      if (seq === older.seq) older.loading = false;
      hideMsg();
    }
  }

  // ------------------------------------------------------------------
  // Bar-close countdown — a small chip on the price axis, just below
  // the last-price label, showing the time left until the CURRENT
  // (forming) candle closes, e.g. "44:59" on a 1H candle.
  // ------------------------------------------------------------------
  const cdChip = document.createElement('div');
  cdChip.className = 'bar-countdown';
  cdChip.hidden = true;
  el.host.appendChild(cdChip);

  function fmtCountdown(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ':' + String(s % 60).padStart(2, '0');
    const h = Math.floor(m / 60);
    if (h < 24) return h + ':' + String(m % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
  }

  function updateCountdown() {
    try {
      if (!series || !bars.length || !el.msg.hidden || el.host.clientWidth === 0) { cdChip.hidden = true; return; }
      const tfSec = C.getTf(C.state.tf).seconds;
      const last = bars[bars.length - 1];
      const remainMs = (last.time + tfSec) * 1000 - Date.now();
      // >5s past the close = stale feed / closed market — hide rather than show nonsense
      if (remainMs < -5000) { cdChip.hidden = true; return; }
      const y = series.priceToCoordinate(last.close);
      if (y === null || !Number.isFinite(y)) { cdChip.hidden = true; return; }
      cdChip.hidden = false;
      cdChip.textContent = remainMs <= 0 ? '0s' : fmtCountdown(remainMs);
      const hostH = el.host.clientHeight;
      let top = y + 10;                          // below the last-price label
      if (top + 22 > hostH) top = y - 32;        // clamp: flip above near the bottom edge
      cdChip.style.top = Math.min(Math.max(top, 2), hostH - 22) + 'px';
    } catch (e) { /* chart not ready */ }
  }
  setInterval(updateCountdown, 250);
  C.on('chart-bars-updated', updateCountdown);

  // ------------------------------------------------------------------
  // Data loading
  // ------------------------------------------------------------------
  async function load() {
    if (replay) return; // replay owns the chart — no live loads
    const seq = ++loadSeq;
    const symbolId = C.state.symbolId;
    const tfId = C.state.tf;
    showMsg('loading', `Loading ${symbolId} ${C.getTf(tfId).label}…`);
    try {
      // honest:true — a user-driven chart load always gets one real broker
      // attempt, even while the OANDA breaker is open (TASK 60)
      const list = await C.getKlines(symbolId, tfId, { honest: true });
      if (seq !== loadSeq) return; // stale load
      applyBars(list, true);
      older.loading = false;
      older.exhausted = false;
      older.seq++;                 // invalidate any in-flight older batch
      hideMsg();
    } catch (e) {
      if (seq !== loadSeq) return;
      showMsg('error', `Could not load ${symbolId} chart data. ${e.message}`, true);
    }
  }

  function showMsg(kind, text, withRetry) {
    // v52.5 — text can embed e.message from a failed upstream/proxy fetch:
    // escape it (all call sites pass plain text, no intentional markup).
    const safe = String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    el.msg.hidden = false;
    el.msg.className = 'chart-msg ' + kind;
    el.msg.innerHTML = withRetry
      ? `<div>${safe}</div><button id="msg-retry" class="btn-primary">Retry</button>`
      : `<div class="spinner"></div><div>${safe}</div>`;
    const btn = document.getElementById('msg-retry');
    if (btn) btn.addEventListener('click', load);
  }

  function hideMsg() { el.msg.hidden = true; }

  // ------------------------------------------------------------------
  // Reset view — re-enable auto scale, restore default zoom and scroll
  // to the newest bar. Called automatically on every symbol/timeframe
  // switch and manually from the toolbar Reset button.
  // ------------------------------------------------------------------
  function resetView() {
    try { chart.priceScale('right').applyOptions({ autoScale: true }); } catch (e) { /* ignore */ }
    try { chart.timeScale().resetTimeScale(); } catch (e) { /* ignore */ }
    try { chart.timeScale().scrollToRealTime(); } catch (e) { /* ignore */ }
  }

  // auto-retry on error with growing delay
  let failCount = 0;
  setInterval(() => {
    if (el.msg.hidden === false && el.msg.classList.contains('error') && failCount < 4) {
      failCount++;
      setTimeout(load, Math.min(4000 * failCount, 12000));
    } else if (el.msg.hidden) {
      failCount = 0;
    }
  }, 2500);

  // ------------------------------------------------------------------
  // Bus wiring
  // ------------------------------------------------------------------
  C.on('kline', (k) => {
    if (replay) return; // replaying history — ignore live ticks
    if (k.id !== C.state.symbolId || k.tf !== C.state.tf) return;
    if (!bars.length) return;
    // v60.3 — volume rides along so the Volume / VWAP / CVD studies keep
    // receiving live data between reloads
    updateLastBar({ time: k.time, open: k.open, high: k.high, low: k.low, close: k.close,
      volume: k.volume });
  });

  // yahoo symbols: build bars from polled quotes (intra-bar movement)
  C.on('quote', (q) => {
    if (replay) return; // replaying history — ignore live quotes
    const sym = C.getSymbol(q.id);
    if (!sym || sym.source !== 'yahoo' || q.id !== C.state.symbolId) return;
    if (!bars.length) return;
    const tf = C.getTf(C.state.tf);
    const tsSec = Math.floor(q.time / 1000);
    const last = bars[bars.length - 1];
    let next;
    if (tf.seconds >= 86400) {
      if (tsSec >= last.time + 86400) {
        next = { time: last.time + 86400, open: q.price, high: q.price, low: q.price, close: q.price };
      } else {
        next = { ...last, high: Math.max(last.high, q.price), low: Math.min(last.low, q.price), close: q.price };
      }
    } else {
      const bucket = Math.floor(tsSec / tf.seconds) * tf.seconds;
      if (bucket > last.time) {
        next = { time: bucket, open: q.price, high: q.price, low: q.price, close: q.price };
      } else if (bucket === last.time) {
        next = { ...last, high: Math.max(last.high, q.price), low: Math.min(last.low, q.price), close: q.price };
      } else {
        return;
      }
    }
    updateLastBar(next);
  });

  C.on('charttype-changed', () => { makeSeries(); });
  C.on('symbol-changed', () => { if (replay) replayDiscard(); applyPrecision(); load(); updateWatermarkText(); });
  C.on('tf-changed', () => { if (replay) replayDiscard(); load(); });
  // TASK 70 — chart venue switched (Binance/OKX/Bybit/Gate/Bitget): reload
  // bars from the new source; quotes/bars afterwards come from its poller
  C.on('venue-changed', () => { if (replay) replayDiscard(); load(); });
  // the async catalog expansion can refine the active symbol's precision
  // (starter heuristic → real tickSize) — retune the live series to match
  C.on('catalog-changed', () => { applyPrecision(); });
  // TASK 65 — OANDA recovery: when the broker feed answers again after a
  // bridged-fallback episode, reload so the chart shows real OANDA history
  // (and the seam bridge is gone) instead of broker + fallback mix.
  // v60.7.1 — m.reset: the settings/tour access-unlock (or its removal)
  // re-routes every feed; the active chart reloads its history in place.
  C.on('feed-mode-changed', (m) => {
    if (m && m.id === C.state.symbolId && (m.mode === 'oanda' || m.repair || m.reset)) load();
  });

  // Reset chart (toolbar button): fresh scale/zoom + reload fresh data
  // (guarded — the embed widget page has no toolbar button)
  C.on('chart-reset', () => { if (replay) replayDiscard(); resetView(); load(); });
  const resetBtn = document.getElementById('reset-chart');
  if (resetBtn) resetBtn.addEventListener('click', () => {
    C.emit('chart-reset', null);
    toast('Chart reset — auto scale, zoom and data refreshed');
  });

  /* ----------------------------------------------------------------
   * Palette UI — Paint button in the toolbar opens a small popover
   * with color pickers; changes apply live and persist locally.
   * (guarded — the embed widget page has no toolbar button)
   * ---------------------------------------------------------------- */
  function applyChartColorsLive() {
    if (!chart) return;
    chart.applyOptions({
      layout: { background: { type: 'solid', color: COLORS.bg }, textColor: COLORS.text },
      grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } },
      rightPriceScale: { borderColor: COLORS.border },
      timeScale: { borderColor: COLORS.border },
    });
    if (series) series.applyOptions(candlePaint());
    WATERMARK.applyOptions({ color: COLORS.watermark });
  }

  const paletteBtn = document.getElementById('palette-btn');
  if (paletteBtn) {
    const pop = document.createElement('div');
    pop.className = 'palette-pop';
    pop.id = 'palette-pop';
    pop.innerHTML =
      '<div class="palette-title">Chart colors</div>' +
      '<label class="palette-row"><span>Background</span><input type="color" data-pk="bg" /></label>' +
      '<label class="palette-row"><span>Bullish candles</span><input type="color" data-pk="up" /></label>' +
      '<label class="palette-row"><span>Bearish candles</span><input type="color" data-pk="down" /></label>' +
      '<label class="palette-row"><span>Line chart</span><input type="color" data-pk="line" /></label>' +
      '<label class="palette-row palette-check"><span>Hollow bullish candles</span><input type="checkbox" data-pk="hollow" /></label>' +
      '<label class="palette-row palette-check"><span>Show watermark</span><input type="checkbox" id="palette-wm" /></label>' +
      '<div class="palette-actions"><button type="button" class="palette-reset">Reset</button></div>';
    document.body.appendChild(pop);

    function popValues() {
      const picks = loadPalette();
      return {
        bg: (picks && picks.bg) || DEFAULTS.bg,
        up: (picks && picks.up) || DEFAULTS.upBorder,
        down: (picks && picks.down) || DEFAULTS.downBody,
        line: (picks && picks.line) || DEFAULTS.line,
        hollow: picks ? !!picks.hollow : DEFAULTS.upBody === 'rgba(255,255,255,0)',
      };
    }
    function syncPop() {
      const d = popValues();
      pop.querySelectorAll('[data-pk]').forEach((inp) => {
        const k = inp.getAttribute('data-pk');
        if (k === 'hollow') inp.checked = d.hollow; else inp.value = d[k];
      });
    }
    function onPick() {
      const d = popValues();
      pop.querySelectorAll('[data-pk]').forEach((inp) => {
        const k = inp.getAttribute('data-pk');
        d[k] = k === 'hollow' ? inp.checked : inp.value;
      });
      savePalette(d);
      applyPalette();
      applyChartColorsLive();
      C.emit('palette-changed');
    }
    let popOpen = false;
    /* v58 — shared opener: the toolbar Paint button AND the chart
       right-click menu both float this picker. anchorRect = the box to
       align to (button rect, or a synthetic rect at the cursor). */
    function openPalettePop(anchorRect) {
      popOpen = true;
      syncPop();
      if (wmEl) wmEl.checked = wmVisible;
      const r = anchorRect || paletteBtn.getBoundingClientRect();
      const moreBdEl = document.getElementById('tw-more-backdrop');
      if (moreBdEl && !moreBdEl.hidden) {
        moreBdEl.hidden = true;
        const moreBtnEl = document.getElementById('tw-more');
        if (moreBtnEl) moreBtnEl.setAttribute('aria-expanded', 'false');
      }
      // show first so the popover can be measured, then place it fully
      // on-screen: to the RIGHT of the anchor, top-aligned with it;
      // shifted up, flipped or centered whenever the viewport is tight.
      pop.classList.add('open');
      const pw = pop.offsetWidth || 232;
      const ph = pop.offsetHeight || 250;
      const m = 8; // viewport margin
      let left, top;
      if (window.innerWidth <= 640 || window.innerHeight <= 520) {
        left = Math.round((window.innerWidth - pw) / 2);
        top = Math.round((window.innerHeight - ph) / 2);
      } else {
        left = Math.round(r.right + 8);
        if (left + pw > window.innerWidth - m) left = Math.round(r.left - pw - 8);
        if (left < m) left = m;
        top = Math.round(r.top);
        if (top + ph > window.innerHeight - m) top = Math.round(window.innerHeight - ph - m);
        if (top < m) top = m;
      }
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
    }
    // v58 — chart right-click menu entry point (guarded for the embed page).
    // NOTE: this block evaluates BEFORE C.chartApi is built further down, so
    // the opener lands on a hoisted var and chartApi wires it lazily.
    var cxOpenPalettePop = function (clientX, clientY) {
      openPalettePop({
        left: clientX || 40, right: (clientX || 40) + 12,
        top: Math.max(8, (clientY || 40) - 8), bottom: (clientY || 40) + 8,
      });
    };
    syncPopSafe = syncPop;
    paletteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // The palette lives inside the "More tools" modal (Task 15.3); the
      // picker used to open BEHIND that modal (.palette-pop z 95 vs backdrop
      // z 400) — it rose invisibly under the dim and looked dead. The button
      // now only ever OPENS the picker: measure the button while it is still
      // on screen, close the host modal (color picking needs the chart
      // visible, not dimmed) and float the picker above every modal layer
      // (z 470). Outside clicks / Reset still close it.
      openPalettePop(null);
    });
    pop.addEventListener('input', (e) => { if (e.target.closest('[data-pk]')) onPick(); });
    pop.addEventListener('click', (e) => e.stopPropagation());
    const wmEl = pop.querySelector('#palette-wm');
    if (wmEl) {
      wmEl.checked = wmVisible;
      wmEl.addEventListener('change', () => {
        C.chartApi.setWatermarkVisible(wmEl.checked);
        toast(wmEl.checked ? 'Watermark shown' : 'Watermark hidden');
      });
    }
    document.addEventListener('click', () => { pop.classList.remove('open'); popOpen = false; });
    const preset = pop.querySelector('.palette-reset');
    if (preset) preset.addEventListener('click', () => {
      savePalette(null);
      applyPalette();
      applyChartColorsLive();
      C.emit('palette-changed');
      syncPop();
      toast('Chart colors reset to the default theme');
    });
  }

  function toast(msg) {
    if (window.COREX.ui && COREX.ui.toast) COREX.ui.toast(msg);
  }

  // ------------------------------------------------------------------
  // Coordinate helpers for the drawing overlay
  // ------------------------------------------------------------------
  C.chartApi = {
    /** width of the chart pane in CSS px (excludes the right price scale) */
    paneWidth() {
      try { return chart.paneSize().width; } catch (e) {
        const h = document.getElementById('chart-host');
        return h ? h.clientWidth : 0;
      }
    },
    /** height of the chart pane in CSS px (excludes the bottom time scale) */
    paneHeight() {
      try { return chart.paneSize().height; } catch (e) {
        const h = document.getElementById('chart-host');
        return h ? h.clientHeight : 0;
      }
    },
    get chart() { return chart; },
    get series() { return series; },
    get bars() { return bars; },
    /** live candle colors (user-palette aware) — modules that must follow
        the candle theme (e.g. the footprint overlay) read these at draw
        time; a 'palette-changed' bus event fires on every repaint. */
    candleColors() {
      return {
        up: COLORS.upBorder || COLORS.upWick,     // visible bullish outline
        down: COLORS.downBody || COLORS.downBorder,
        bg: COLORS.bg, text: COLORS.text, line: COLORS.line,
        hollowUp: COLORS.upBody,  // palette-driven bullish body fill (transparent = hollow)
      };
    },
    /** chart watermark (symbol + CoreX behind the price) — read/write */
    watermarkVisible() { return wmVisible; },
    setWatermarkVisible(v) {
      wmVisible = !!v;
      try { localStorage.setItem(WM_KEY, wmVisible ? '1' : '0'); } catch (e) { /* private mode */ }
      updateWatermarkText();
      return wmVisible;
    },
    /** v58 — chart quick-menu bridge: float the chart-colors picker at a
     *  viewport point (the right-click menu calls this). No-op on pages
     *  without the Paint button (embed). */
    openPalettePop(clientX, clientY) {
      if (typeof cxOpenPalettePop === 'function') cxOpenPalettePop(clientX, clientY);
    },
    /** footprint-only mode — candles/line hidden, order-flow overlay only */
    candlesHidden() { return candlesHidden; },
    setCandlesHidden(v) {
      candlesHidden = !!v;
      try { localStorage.setItem(CHIDE_KEY, candlesHidden ? '1' : '0'); } catch (e) { /* private mode */ }
      applyChartColorsLive();
      return candlesHidden;
    },
    /** price-scale mode — 'normal' | 'log' | 'pct' (Settings panel, Task 48) */
    scaleMode() { return scaleMode; },
    setScaleMode(m) {
      scaleMode = m === 'log' || m === 'pct' ? m : 'normal';
      try { localStorage.setItem(SCALE_KEY, scaleMode); } catch (e) { /* private mode */ }
      applyDisplayPrefs();
      return scaleMode;
    },
    /** grid line visibility (Settings panel, Task 48) */
    gridVisible() { return gridVisible; },
    setGridVisible(v) {
      gridVisible = !!v;
      try { localStorage.setItem(GRID_KEY, gridVisible ? '1' : '0'); } catch (e) { /* private mode */ }
      applyDisplayPrefs();
      return gridVisible;
    },
    /** magnet crosshair — snaps to the bar's OHLC values */
    magnetCrosshair() { return magnetX; },
    setMagnetCrosshair(v) {
      magnetX = !!v;
      try { localStorage.setItem(MAGNET_KEY, magnetX ? '1' : '0'); } catch (e) { /* private mode */ }
      applyDisplayPrefs();
      return magnetX;
    },
    /** quick view actions — Tools window More menu (Task 48) */
    fitContent() { try { chart.timeScale().fitContent(); } catch (e) { /* ignore */ } },
    goToRealtime() { try { chart.timeScale().scrollToRealTime(); } catch (e) { /* ignore */ } },
    /** v54.2 — live right price-scale width (px) — used by the right-click
     *  price-scale menu hit test in ui.js */
    priceScaleWidth() { try { return chart.priceScale('right').width(); } catch (e) { return 0; } },
    /** bar-close clock (legend countdown, Task 50): open time of the last
     *  bar + the active timeframe length, so ui.js can tick "closes in
     *  m:ss". Intraday bars close at open + tf seconds; 1D closes at the
     *  next UTC midnight (ui.js handles the calendar math). */
    barClock() {
      try {
        const tf = C.getTf(C.state.tf);
        if (!tf || !bars.length) return null;
        return { start: bars[bars.length - 1].time, sec: tf.seconds, intraday: tf.seconds < 86400 };
      } catch (e) { return null; }
    },
    /** fractional logical index for a unix-seconds time (interpolated).
     *  Times OLDER than the loaded window extrapolate LEFT (negative
     *  logical) instead of clamping onto the first bar — clamping piled
     *  every older drawing onto bars[0] whenever the window slid forward
     *  (reopen after a while) or shrank (switch to a lower timeframe),
     *  which scattered drawings far from where they were drawn. Panning
     *  left loads the real history and the anchors land exactly. */
    timeToLogical(time) {
      if (!bars.length) return null;
      const tfSecL = (C.getTf(C.state.tf) || {}).seconds || 60;
      if (time < bars[0].time) return (time - bars[0].time) / tfSecL;
      if (time >= bars[bars.length - 1].time) {
        // extrapolate right of last bar using current tf spacing
        return (bars.length - 1) + (time - bars[bars.length - 1].time) / tfSecL;
      }
      let lo = 0, hi = bars.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (bars[mid].time <= time) lo = mid; else hi = mid;
      }
      const b0 = bars[lo], b1 = bars[hi];
      const frac = b1.time === b0.time ? 0 : (time - b0.time) / (b1.time - b0.time);
      return lo + frac;
    },
    /** unix-seconds time for a fractional logical index (extrapolates
     *  both ways so drawings dragged / stored outside the window keep
     *  their true time instead of snapping to the window edge) */
    logicalToTime(logical) {
      if (!bars.length) return null;
      const tfSec = (C.getTf(C.state.tf) || {}).seconds || 60;
      if (logical <= 0) return Math.round(bars[0].time + logical * tfSec);
      const i = Math.floor(logical);
      if (i >= bars.length - 1) {
        return bars[bars.length - 1].time + Math.round((logical - (bars.length - 1)) * tfSec);
      }
      const b0 = bars[i], b1 = bars[i + 1];
      const frac = logical - i;
      return Math.round(b0.time + frac * (b1.time - b0.time));
    },
    /** linear logical -> px. LWC's logicalToCoordinate() returns 0 for
     *  FRACTIONAL logicals (integer guard inside the lib), so calling it
     *  directly snapped every off-grid anchor time — drawings stored
     *  between bar opens (cross-tf anchors, weekend gaps, interpolated
     *  drag positions) — onto x=0, the left pane edge, where they
     *  "vanished" or stretched to the left end. The lib's jt() is
     *  affine: jt(t) = jt(0) + t * (jt(1) - jt(0)) — evaluating that
     *  line ourselves is exact for whole bars too (identical output). */
    logicalToX(logical) {
      const ts = chart.timeScale();
      const x0 = ts.logicalToCoordinate(0);
      const bs = ts.logicalToCoordinate(1) - x0;
      if (!bs) return null;
      return x0 + logical * bs;
    },
    timeToX(time) {
      const logical = this.timeToLogical(time);
      if (logical === null) return null;
      return this.logicalToX(logical);
    },
    /** exact FRACTIONAL logical under pixel x — the true inverse of
     *  logicalToX. LWC's own coordinateToLogical() CEILS to the next
     *  whole bar, which quantized drag anchors to bar opens: a small
     *  leftward drag jumped a full bar at once (the "drawings lurch
     *  left" report) instead of tracking the pointer 1:1. */
    xToLogical(x) {
      const ts = chart.timeScale();
      const x0 = ts.logicalToCoordinate(0);
      const bs = ts.logicalToCoordinate(1) - x0;
      if (!bs) return null;
      return (x - x0) / bs;
    },
    xToTime(x) {
      const logical = this.xToLogical(x);
      if (logical === null) return null;
      return this.logicalToTime(logical);
    },
    priceToY(price) { return series.priceToCoordinate(price); },
    yToPrice(y) { return series.coordinateToPrice(y); },
  };

  // ------------------------------------------------------------------
  // Position lines — Entry / SL / TP horizontal lines with live titles,
  // fed by trade.js after every account refresh. Lines attach to the
  // current main series and are cleared when the series is recreated
  // (chart-type / symbol switch) — trade.js redraws on those events.
  // ------------------------------------------------------------------
  function clearPositionLines() {
    for (let i = 0; i < posLines.length; i++) {
      try { if (series) series.removePriceLine(posLines[i]); } catch (e) { /* series gone */ }
    }
    posLines = [];
  }
  C.chartApi.setPositionLines = function (list) {
    if (!series || !series.createPriceLine) return;
    clearPositionLines();
    for (const p of list || []) {
      if (!p || !Number.isFinite(p.price) || p.price <= 0) continue;
      try {
        posLines.push(series.createPriceLine({
          price: p.price,
          color: p.color || DEFAULTS.line,   // theme-aware ink (v58)
          lineWidth: p.width || 1,
          lineStyle: p.style === undefined ? 0 : p.style, // 0 solid · 2 dashed
          axisLabelVisible: !!p.axis,
          title: p.title || '',
        }));
      } catch (e) { /* older build */ }
    }
  };
  C.chartApi.clearPositionLines = clearPositionLines;

  // ------------------------------------------------------------------
  // Bar replay — freeze the live feed and walk history bar by bar.
  // replay.full holds the pre-replay bars; while replay is set, live
  // kline/quote events and load() are ignored. UI lives in replay.js.
  // ------------------------------------------------------------------
  function replayDiscard() { replay = null; } // symbol/tf changed: drop without restore
  C.chartApi.replay = {
    active() { return !!replay; },
    /** start replay showing bars[0..idx] */
    begin(idx) {
      if (!bars.length || replay) return false;
      idx = Math.max(5, Math.min(bars.length - 1, Math.round(idx) || 0));
      replay = { full: bars.slice(), idx: idx };
      applyBars(replay.full.slice(0, idx + 1), false);
      return true;
    },
    /** step ±1 bar; returns false at the edges */
    step(d) {
      if (!replay) return false;
      const n = replay.idx + (d > 0 ? 1 : -1);
      if (n < 1 || n > replay.full.length - 1) return false;
      if (d > 0) updateLastBar(replay.full[n]);
      else applyBars(replay.full.slice(0, n + 1), false);
      replay.idx = n;
      return true;
    },
    info() {
      return replay ? { idx: replay.idx, total: replay.full.length, bar: replay.full[replay.idx] } : null;
    },
    /** exit: restore the frozen series (then reload fresh data) */
    end(reload) {
      if (!replay) return;
      const full = replay.full;
      replay = null;
      applyBars(full, true);
      if (reload !== false) load();
    },
  };

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------
  createChart();
  load();
})();
