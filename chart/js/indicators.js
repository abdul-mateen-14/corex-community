/* =========================================================================
 * COREX Terminal — indicators.js (v2 — instance based)
 * Overlays (price pane) .... EMA (any period), Bollinger Bands (N, mult)
 * Sub-panes ................ RSI (any period), MACD (fast, slow, signal)
 * v2: unlimited-ish instances — add several EMAs (20 / 50 / 200 / any),
 * each with its own period(s), color and visibility. Persisted in
 * localStorage (cx.indicators.v2; the old v1 toggles are migrated once).
 * Everything is computed in the browser from the chart's own bars and
 * follows symbol / timeframe / replay changes automatically.
 * v60.4 — theme-aware colors: the histogram studies (Volume / MACD / CVD
 * and JS-study histograms) default to the LIVE candle colors — the CoreX
 * ink look (near-black on the frosted light chrome, near-white on the
 * moto canvas, user-palette aware) — instead of traditional green/red.
 * Every part of a study is color-customizable in the ƒx menu (Up / Down
 * / Signal chips next to the numeric fields); picking a color pins it,
 * the ↺ button follows the theme again, and theme switches / palette
 * edits recolor running studies instantly (palette-changed listener).
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  if (!C || !C.on) return; // no bus (should not happen)

  const LS_KEY = 'cx.indicators.v2';
  const LS_LEGACY = 'cx.indicators.v1';
  // v60.2 - no caps: the number of indicators, custom studies and
  // oscillator panes on a chart is unlimited. Pane heights shrink
  // adaptively as they stack (subPaneH below) so even a tall oscillator
  // stack keeps the price pane visible; overlays never cost a pane.

  // cycling palette for newly added instances
  const PALETTE = ['#8a939e', '#a06bff', '#089981', '#f23645', '#00bcd4', '#4b5563', '#7c5cff', '#2962ff'];

  let S = {};          // seriesKey -> lightweight-charts series
  let guides = {};     // instanceId -> RSI 30/70 price lines
  let dirty = true;
  let lastChart = null;
  let lastSig = null;
  const customOverlay = new Map(); // id -> last overlay/panel decision
  const jsiOverlay = new Map();    // id -> last overlay/panel decision (JS studies)

  /* ------------------------------------------------------------------
   * small helpers
   * ------------------------------------------------------------------ */
  function uid() {
    return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function clampI(v, lo, hi, dflt) {
    v = Math.round(Number(v));
    return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt;
  }
  function clampF(v, lo, hi, dflt) {
    v = Number(v);
    if (!Number.isFinite(v)) return dflt;
    v = Math.round(v * 10) / 10;
    return Math.max(lo, Math.min(hi, v));
  }
  function hexToRgba(hex, a) {
    let h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    if (h.length !== 6) return hex;
    const n = parseInt(h, 16);
    if (!Number.isFinite(n)) return hex;
    return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + a + ')';
  }

  /* v60.4 — theme-following colors -------------------------------------
   * cc() returns the chart's LIVE candle colors (user-palette aware:
   * ink-on-paper light chrome, ink-on-canvas moto dark — chart.js
   * THEME_DEFAULTS + the toolbar Paint picks). An EMPTY stored color
   * ('') means "follow the theme", so theme switches and palette edits
   * recolor running studies instantly. */
  function cc() {
    const a = api();
    if (a && a.candleColors) {
      const c = a.candleColors();
      if (c && c.up && c.down) return c;
    }
    // chart.js not ready yet — its light-theme defaults
    return { up: '#1a1f2e', down: '#000000', line: '#3d434c', text: '#5c636e' };
  }
  function ink() {
    const c = cc();
    return c.line || c.text || '#888888';
  }
  function rgba(hex, a) {
    const s = typeof hex === 'string' ? hex.trim() : '';
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s)) return hexToRgba(s, a);
    return hex; // rgba() / named color — nothing to blend
  }
  // '' or a legacy hardcoded default => follow the theme ('' stored)
  function normCol(v, legacy) {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!s) return '';
    if (legacy && s.toLowerCase() === String(legacy).toLowerCase()) return '';
    return s;
  }

  /* ------------------------------------------------------------------
   * definitions
   * ------------------------------------------------------------------ */
  // v60.4 — colors old builds hardcoded per study. Instances still
  // carrying one of these follow the theme again: the defaults are
  // theme-aware now (the candle ink look), and pinning the old
  // constants would silently defeat that.
  // v60.6 — RSI / custom / JS studies join the theme-aware set (single
  // instance per chart, so the candle ink reads cleanly); EMA + BB stay
  // on the rotating palette on purpose — three overlaid EMAs must stay
  // distinguishable, the palette hexes work on both themes.
  const LEGACY_COLORS = {
    macd: '#8a939e', vwap: '#e11d74', cvd: '#0ea5e9', vol: '#6b7280',
    rsi: '#7c5cff', custom: '#089981', jsi: '#a06bff',
  };
  const DEFS = {
    ema: {
      pane: 'overlay',
      defaults: { period: 20 },
      colorFor: (n) => PALETTE[n % PALETTE.length],
      normalize: (it) => ({
        id: it.id || uid(), type: 'ema', visible: it.visible !== false,
        color: it.color || '#f59e0b', period: clampI(it.period, 2, 500, 20),
      }),
      name: (it) => 'EMA ' + it.period,
      fields: [{ key: 'period', label: 'Period', min: 2, max: 500, w: 46 }],
    },
    bb: {
      pane: 'overlay',
      defaults: { period: 20, mult: 2 },
      colorFor: (n) => PALETTE[n % PALETTE.length],
      normalize: (it) => ({
        id: it.id || uid(), type: 'bb', visible: it.visible !== false,
        color: it.color || '#6b7280', period: clampI(it.period, 2, 500, 20),
        mult: clampF(it.mult, 0.5, 5, 2),
      }),
      name: (it) => 'BB ' + it.period + ', ' + it.mult,
      fields: [
        { key: 'period', label: 'Period', min: 2, max: 500, w: 46 },
        { key: 'mult', label: 'StdDev', min: 0.5, max: 5, step: 0.5, w: 42 },
      ],
    },
    rsi: {
      pane: 'sub',
      defaults: { period: 14 },
      colorFor: (n) => PALETTE[(n + 2) % PALETTE.length],
      // v60.6 — follows the candle ink by default ('' = theme); the
      // color chip pins it and ↺ returns to the theme.
      normalize: (it) => ({
        id: it.id || uid(), type: 'rsi', visible: it.visible !== false,
        color: normCol(it.color, LEGACY_COLORS.rsi), period: clampI(it.period, 2, 200, 14),
      }),
      name: (it) => 'RSI ' + it.period,
      fields: [{ key: 'period', label: 'Period', min: 2, max: 200, w: 46 }],
    },
    macd: {
      // v60.4 — line follows the candle ink by default ('' = theme),
      // the signal line and the ±histogram are customizable color chips
      // (Signal / Hist up / Hist down) next to the numeric fields; the
      // histogram defaults to the live candle colors, not green/red.
      pane: 'sub',
      defaults: { fast: 12, slow: 26, signal: 9 },
      colorFor: () => '',
      normalize: (it) => ({
        id: it.id || uid(), type: 'macd', visible: it.visible !== false,
        color: normCol(it.color, LEGACY_COLORS.macd),
        sigColor: normCol(it.sigColor, ''),
        histUp: normCol(it.histUp, ''),
        histDn: normCol(it.histDn, ''),
        fast: clampI(it.fast, 2, 200, 12), slow: clampI(it.slow, 3, 400, 26),
        signal: clampI(it.signal, 1, 100, 9),
      }),
      name: (it) => 'MACD ' + it.fast + '·' + it.slow + '·' + it.signal,
      fields: [
        { key: 'fast', label: 'Fast', min: 2, max: 200, w: 40 },
        { key: 'slow', label: 'Slow', min: 3, max: 400, w: 40 },
        { key: 'signal', label: 'Signal', min: 1, max: 100, w: 40 },
        { key: 'sigColor', label: 'Signal color', kind: 'color' },
        { key: 'histUp', label: 'Histogram up', kind: 'color' },
        { key: 'histDn', label: 'Histogram down', kind: 'color' },
      ],
    },
    cvd: {
      // Task 50 — CVD (cumulative volume delta) as a native study: a
      // per-bar buying/selling pressure histogram + the running total
      // line, in its own sub-panel. Works on every market (crypto uses
      // real volume; forex/CFDs use the feed's estimated volume).
      // v60.4 — line follows the candle ink, histogram follows the
      // candle up/down colors; both customizable (Hist up / Hist down).
      pane: 'sub',
      defaults: {},
      colorFor: () => '',
      normalize: (it) => ({
        id: it.id || uid(), type: 'cvd', visible: it.visible !== false,
        color: normCol(it.color, LEGACY_COLORS.cvd),
        histUp: normCol(it.histUp, ''),
        histDn: normCol(it.histDn, ''),
      }),
      name: () => 'CVD',
      fields: [
        { key: 'histUp', label: 'Hist up', kind: 'color' },
        { key: 'histDn', label: 'Hist down', kind: 'color' },
      ],
    },
    vwap: {
      // Task 52 — VWAP: session-anchored (UTC day) volume-weighted
      // average price with optional standard-deviation bands. Exact
      // running variance (Welford) so the bands never drift with
      // magnitude. Overlays the price pane.
      // v60.4 — line follows the candle ink by default (was hardcoded
      // pink); the existing color chip pins it when picked.
      pane: 'overlay',
      defaults: { bandMult: 0 },
      colorFor: () => '',
      normalize: (it) => ({
        id: it.id || uid(), type: 'vwap', visible: it.visible !== false,
        color: normCol(it.color, LEGACY_COLORS.vwap),
        bandMult: clampF(it.bandMult, 0, 5, 0),
      }),
      name: (it) => 'VWAP' + (it.bandMult > 0 ? ' ±' + it.bandMult + 'σ' : ''),
      fields: [{ key: 'bandMult', label: 'Bands σ', min: 0, max: 5, step: 0.5, w: 42 }],
    },
    vol: {
      // Task 52 — Volume: per-bar volume histogram colored by the bar's
      // direction, own sub-panel.
      // v60.4 — up/down bars follow the LIVE candle colors (ink on
      // light, ink on dark, user-palette aware) instead of traditional
      // green/red; the Up / Down chips in the menu pin custom colors.
      pane: 'sub',
      defaults: {},
      colorFor: () => '',
      normalize: (it) => ({
        id: it.id || uid(), type: 'vol', visible: it.visible !== false,
        color: normCol(it.color, LEGACY_COLORS.vol),
        upCol: normCol(it.upCol, ''),
        dnCol: normCol(it.dnCol, ''),
      }),
      name: () => 'Volume',
      fields: [
        { key: 'upCol', label: 'Up color', kind: 'color' },
        { key: 'dnCol', label: 'Down color', kind: 'color' },
      ],
    },
  };

  function newInstance(type) {
    const def = DEFS[type];
    if (!def) return null;
    const n = instances.filter((x) => x.type === type).length;
    const it = def.normalize(Object.assign({ id: uid(), color: def.colorFor(n) }, def.defaults));
    return it;
  }


  // ==================================================================
  // Custom indicators — the user writes a small formula, we compile it
  // (no eval — tiny recursive-descent parser) and plot the result as an
  // overlay line. Sources: open high low close volume hl2 hlc3 ohlc4.
  // Functions: sma ema wma rsi highest lowest stdev abs. Operators:
  // + - * / and parentheses. Examples:
  //   ema(close,20) - ema(close,50)
  //   rsi(close,14)
  //   close / highest(high,20) - 1
  // ==================================================================
  DEFS.custom = {
    pane: 'overlay',
    defaults: { name: 'Custom', formula: 'close' },
    colorFor: (n) => PALETTE[n % PALETTE.length],
    normalize: (it) => {
      const out = {
        id: it.id || uid(), type: 'custom', visible: it.visible !== false,
        // v60.6 — theme-following default like the built-in studies
        color: normCol(it.color, LEGACY_COLORS.custom),
        name: String(it.name || 'Custom').slice(0, 24) || 'Custom',
        formula: String(it.formula || 'close').slice(0, 240) || 'close',
      };
      const c = compileCustom(out.formula);
      if (c.error) out.formula = 'close';
      return out;
    },
    name: (it) => it.name || 'Custom',
    fields: [],
  };

  // ==================================================================
  // JS study — a real JavaScript indicator. The user's code runs in a
  // Function('bars','h') sandbox on every chart update and returns
  // either a number array (one line) or { lines: [...], hist: [...] }.
  // Output far from the price range gets its own panel, exactly like
  // the formula-based custom indicator above.
  // ==================================================================
  const JS_DEFAULT_CODE =
    '// JS study — plain JavaScript, runs on every chart update.\n' +
    '// bars = [{ time, open, high, low, close, volume }, ...]\n' +
    '// h    = { sma, ema, wma, rsi, stdev, highest, lowest }\n' +
    '// Return ONE array of numbers, or an object:\n' +
    "//   { lines: [arr, arr], hist: arr }  (up to 3 lines + histogram)\n" +
    '// Values far from the price range open their own panel.\n' +
    'const close = bars.map(b => b.close);\n' +
    'return {\n' +
    '  lines: [ h.ema(close, 20), h.ema(close, 50) ],\n' +
    '};\n';

  DEFS.jsi = {
    pane: 'overlay',   // actual pane decided at rebuild (like custom)
    defaults: { name: 'JS study', code: JS_DEFAULT_CODE },
    colorFor: (n) => PALETTE[(n + 2) % PALETTE.length],
    // v60.6 — theme-following default ('' = live candle ink)
    normalize: (it) => ({
      id: it.id || uid(), type: 'jsi', visible: it.visible !== false,
      color: normCol(it.color, LEGACY_COLORS.jsi),
      name: String(it.name || 'JS study').slice(0, 28) || 'JS study',
      code: String(it.code || JS_DEFAULT_CODE).slice(0, 6000),
    }),
    name: (it) => it.name || 'JS study',
    fields: [],
  };

  const CCACHE = new Map();
  const SRC_FN = {
    open: (b) => b.open, high: (b) => b.high, low: (b) => b.low,
    close: (b) => b.close, volume: (b) => b.volume,
    hl2: (b) => (b.high + b.low) / 2,
    hlc3: (b) => (b.high + b.low + b.close) / 3,
    ohlc4: (b) => (b.open + b.high + b.low + b.close) / 4,
  };
  function wma(vals, n) {
    const out = new Array(vals.length).fill(null);
    const denom = (n * (n + 1)) / 2;
    for (let i = n - 1; i < vals.length; i++) {
      let acc = 0, bad = false;
      for (let j = 0; j < n; j++) {
        const v = vals[i - n + 1 + j];
        if (v == null) { bad = true; break; }
        acc += v * (j + 1);
      }
      if (!bad) out[i] = acc / denom;
    }
    return out;
  }
  function highest(vals, n) {
    const out = new Array(vals.length).fill(null);
    for (let i = n - 1; i < vals.length; i++) {
      let m = null;
      for (let j = i - n + 1; j <= i; j++) {
        const v = vals[j];
        if (v == null) { m = null; break; }
        if (m === null || v > m) m = v;
      }
      out[i] = m;
    }
    return out;
  }
  function lowest(vals, n) {
    const out = new Array(vals.length).fill(null);
    for (let i = n - 1; i < vals.length; i++) {
      let m = null;
      for (let j = i - n + 1; j <= i; j++) {
        const v = vals[j];
        if (v == null) { m = null; break; }
        if (m === null || v < m) m = v;
      }
      out[i] = m;
    }
    return out;
  }
  const CUSTOM_FN = {
    sma, ema, wma, rsi: rsiWilder, stdev, highest, lowest,
    abs: (v) => (Array.isArray(v) ? v.map((x) => (x == null ? null : Math.abs(x))) : Math.abs(v)),
  };

  function compileCustom(src) {
    src = String(src || '').trim();
    if (!src) return { error: 'Empty formula' };
    if (CCACHE.has(src)) return CCACHE.get(src);
    const toks = [];
    const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z_0-9]*)|([-+*/(),]))/y;
    let i = 0, m;
    while (i < src.length) {
      re.lastIndex = i;
      m = re.exec(src);
      if (!m) break;
      if (m[1] !== undefined) toks.push({ t: 'num', v: parseFloat(m[1]) });
      else if (m[2] !== undefined) toks.push({ t: 'id', v: m[2] });
      else toks.push({ t: m[3] });
      i = re.lastIndex;
    }
    if (i < src.length) {
      const r = { error: 'Unexpected character at ' + i + ': "' + src[i] + '"' };
      CCACHE.set(src, r);
      return r;
    }
    let pos = 0;
    const peek = () => toks[pos];
    const eat = () => toks[pos++];
    function parseExpr() {
      let a = parseTerm();
      for (;;) {
        const t = peek();
        if (t && (t.t === '+' || t.t === '-')) { eat(); a = { op: t.t, a, b: parseTerm() }; }
        else return a;
      }
    }
    function parseTerm() {
      let a = parseFactor();
      for (;;) {
        const t = peek();
        if (t && (t.t === '*' || t.t === '/')) { eat(); a = { op: t.t, a, b: parseFactor() }; }
        else return a;
      }
    }
    function parseFactor() {
      const t = eat();
      if (!t) throw new Error('Unexpected end of formula');
      if (t.t === '-') return { neg: parseFactor() };
      if (t.t === '+') return parseFactor();
      if (t.t === 'num') return { num: t.v };
      if (t.t === '(') {
        const e = parseExpr();
        const c = eat();
        if (!c || c.t !== ')') throw new Error('Missing )');
        return e;
      }
      if (t.t === 'id') {
        const n = peek();
        if (n && n.t === '(') {
          eat();
          const args = [];
          if (peek() && peek().t !== ')') {
            args.push(parseExpr());
            while (peek() && peek().t === ',') { eat(); args.push(parseExpr()); }
          }
          const c = eat();
          if (!c || c.t !== ')') throw new Error('Missing ) in ' + t.v + '()');
          return { call: t.v, args };
        }
        return { src: t.v };
      }
      throw new Error('Unexpected "' + (t.v !== undefined ? t.v : t.t) + '"');
    }
    let ast;
    try { ast = parseExpr(); } catch (e) {
      const r = { error: e.message };
      CCACHE.set(src, r);
      return r;
    }
    if (pos < toks.length) {
      const r = { error: 'Unexpected trailing input' };
      CCACHE.set(src, r);
      return r;
    }
    const r = { fn: (bars) => evalAst(ast, bars) };
    CCACHE.set(src, r);
    return r;
  }

  function evalAst(n, bars) {
    if (n.num !== undefined) return n.num;
    if (n.neg) {
      const v = evalAst(n.neg, bars);
      return typeof v === 'number' ? -v : v.map((x) => (x == null ? null : -x));
    }
    if (n.src) {
      const f = SRC_FN[n.src];
      if (!f) throw new Error('Unknown source "' + n.src + '"');
      if (!bars.length) return [];
      return bars.map(f);
    }
    if (n.call) {
      const f = CUSTOM_FN[n.call];
      if (!f) throw new Error('Unknown function "' + n.call + '"');
      const args = n.args.map((a) => evalAst(a, bars));
      const series = args.shift();
      if (!Array.isArray(series)) throw new Error(n.call + '() needs a price series as its first argument');
      const nums = args.map((x) => {
        const v = typeof x === 'number' ? x : NaN;
        if (!Number.isFinite(v)) throw new Error(n.call + '() needs a plain number argument');
        return v;
      });
      return f(series, ...nums);
    }
    const a = evalAst(n.a, bars);
    const b = evalAst(n.b, bars);
    if (typeof a === 'number' && typeof b === 'number') {
      return n.op === '+' ? a + b : n.op === '-' ? a - b : n.op === '*' ? a * b : (b === 0 ? null : a / b);
    }
    const arr = Array.isArray(a) ? a : b;
    const len = Array.isArray(a) ? a.length : (Array.isArray(b) ? b.length : 0);
    const out = new Array(len).fill(null);
    for (let k = 0; k < len; k++) {
      const x = Array.isArray(a) ? a[k] : a;
      const y = Array.isArray(b) ? b[k] : b;
      if (x == null || y == null) continue;
      if (n.op === '+') out[k] = x + y;
      else if (n.op === '-') out[k] = x - y;
      else if (n.op === '*') out[k] = x * y;
      else out[k] = y === 0 ? null : x / y;
    }
    void arr;
    return out;
  }

  function evalCustom(it, bars) {
    const c = compileCustom(it.formula);
    if (c.error || !c.fn) return new Array(bars.length).fill(null);
    try {
      const out = c.fn(bars);
      return Array.isArray(out) ? out : new Array(bars.length).fill(null);
    } catch (e) {
      return new Array(bars.length).fill(null);
    }
  }

  // ---- formula library (saved by name, offered as one-tap chips) ----
  const LIB_KEY = 'cx.ind.custom.v1';
  function libAll() {
    try {
      const a = JSON.parse(localStorage.getItem(LIB_KEY) || '[]');
      return Array.isArray(a) ? a.filter((x) => x && x.name && x.formula).slice(0, 24) : [];
    } catch (e) { return []; }
  }
  function libSave(n, f) {
    const a = libAll().filter((x) => x.name !== n);
    a.unshift({ name: n, formula: f });
    try { localStorage.setItem(LIB_KEY, JSON.stringify(a.slice(0, 24))); } catch (e) { /* quota */ }
  }

  function showEditor(inst) {
    const isNew = !inst;
    menu.innerHTML = '<div class="panel-title">' + (isNew ? 'New custom indicator' : 'Edit custom indicator') + '</div>';
    const name = document.createElement('input');
    name.className = 'cu-in';
    name.type = 'text';
    name.maxLength = 24;
    name.placeholder = 'Name — e.g. EMA cross';
    name.value = isNew ? '' : (inst.name || 'Custom');
    const formula = document.createElement('input');
    formula.className = 'cu-in cu-fx';
    formula.type = 'text';
    formula.maxLength = 240;
    formula.spellcheck = false;
    formula.placeholder = 'ema(close,20) - ema(close,50)';
    formula.value = isNew ? '' : (inst.formula || '');
    const hint = document.createElement('div');
    hint.className = 'cu-hint';
    hint.innerHTML = 'Sources: <b>open high low close volume hl2 hlc3 ohlc4</b><br>' +
      'Functions: <b>sma ema wma rsi highest lowest stdev abs</b> — e.g. <b>rsi(close,14)</b> or <b>ema(close,50) / ema(close,200)</b>' +
      '<br>Formulas far from the price range (like rsi or ema differences) get their own panel automatically.';
    const err = document.createElement('div');
    err.className = 'cu-err';
    err.hidden = true;
    const color = document.createElement('input');
    color.type = 'color';
    color.className = 'ind-color';
    color.value = isNew ? PALETTE[instances.length % PALETTE.length] : inst.color;
    const libRow = document.createElement('label');
    libRow.className = 'cu-lib';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    libRow.appendChild(cb);
    libRow.appendChild(document.createTextNode(' Save to my library'));
    const lib = libAll();
    if (lib.length) {
      const chips = document.createElement('div');
      chips.className = 'cu-chips';
      const lab = document.createElement('span');
      lab.className = 'cu-chips-lab';
      lab.textContent = 'Library:';
      chips.appendChild(lab);
      for (const f of lib) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cu-chip';
        b.textContent = f.name;
        b.title = f.formula;
        b.addEventListener('click', () => { name.value = f.name; formula.value = f.formula; });
        chips.appendChild(b);
      }
      menu.appendChild(chips);
    }
    const btns = document.createElement('div');
    btns.className = 'cu-btns';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'cu-ok';
    ok.textContent = isNew ? 'Add indicator' : 'Save changes';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'cu-cancel';
    cancel.textContent = 'Cancel';
    btns.appendChild(ok);
    btns.appendChild(cancel);
    ok.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const src = formula.value.trim();
      const c = compileCustom(src);
      if (c.error) { err.textContent = c.error; err.hidden = false; return; }
      const bars = (api() && api().bars) || [];
      try { c.fn(bars); } catch (e) {
        err.textContent = 'Formula failed: ' + (e && e.message ? e.message : e);
        err.hidden = false;
        return;
      }
      if (isNew) {
        const it = newInstance('custom');
        it.name = name.value.trim() || 'Custom';
        it.formula = src;
        it.color = color.value;
        instances.push(it);
        save();
        if (cb.checked) libSave(it.name, src);
        toast(it.name + ' added');
      } else {
        inst.name = name.value.trim() || 'Custom';
        inst.formula = src;
        inst.color = color.value;
        save();
        if (cb.checked) libSave(inst.name, src);
        toast(inst.name + ' updated');
      }
      renderMenu();
      schedule(true);
    });
    cancel.addEventListener('click', (ev) => { ev.stopPropagation(); renderMenu(); });
    menu.appendChild(name);
    menu.appendChild(formula);
    menu.appendChild(hint);
    const styleRow = document.createElement('div');
    styleRow.className = 'cu-stylerow';
    styleRow.appendChild(color);
    styleRow.appendChild(libRow);
    menu.appendChild(styleRow);
    menu.appendChild(err);
    menu.appendChild(btns);
    formula.focus();
  }

  /* ==================================================================
   * JS study — compile / evaluate / editor
   * ================================================================== */
  const JSCACHE = new Map();
  const JS_HELPERS = {
    sma, ema, wma, rsi: rsiWilder, stdev, highest, lowest,
    abs: (v) => (Array.isArray(v) ? v.map((x) => (x == null ? null : Math.abs(x))) : Math.abs(v)),
  };

  function compileJs(code) {
    const src = String(code || '').trim();
    if (!src) return { error: 'Empty code' };
    if (JSCACHE.has(src)) return JSCACHE.get(src);
    if (JSCACHE.size > 60) JSCACHE.clear();
    let out;
    try {
      // Function sandbox: user code, strict mode, no closure access.
      // Bars are plain data; helpers are the same primitives the
      // built-ins use. Errors are caught at compile AND run time.
      const fn = new Function('bars', 'h', '"use strict";\n' + src + '\n');
      out = { fn: fn };
    } catch (e) {
      out = { error: 'Syntax: ' + (e && e.message ? e.message : e) };
    }
    JSCACHE.set(src, out);
    return out;
  }

  function asNumArray(v, n) {
    if (!Array.isArray(v)) return null;
    const out = new Array(n).fill(null);
    for (let i = 0; i < n && i < v.length; i++) {
      const x = v[i];
      out[i] = (typeof x === 'number' && Number.isFinite(x)) ? x : null;
    }
    return out;
  }

  function normalizeJsOut(out, n) {
    if (Array.isArray(out)) {
      const a = asNumArray(out, n);
      if (!a || !a.some((v) => v != null)) return { error: 'No numbers — return an array of finite values', lines: [], hist: null };
      return { lines: [{ data: a }], hist: null };
    }
    if (out && typeof out === 'object') {
      const lines = [];
      const raw = Array.isArray(out.lines) ? out.lines.slice(0, 3) : [];
      for (const L of raw) {
        const arr = asNumArray(L && L.data !== undefined ? L.data : L, n);
        if (!arr || !arr.some((v) => v != null)) continue;
        lines.push({
          data: arr,
          color: L && typeof L.color === 'string' ? L.color : null,
          width: L && Number.isFinite(L.width) ? Math.max(1, Math.min(4, L.width)) : null,
        });
      }
      let hist = null;
      if (out.hist !== undefined && out.hist !== null) {
        const H = out.hist && out.hist.data !== undefined ? out.hist : { data: out.hist };
        const arr = asNumArray(H.data, n);
        if (arr && arr.some((v) => v != null)) hist = { data: arr, colors: Array.isArray(H.colors) ? H.colors : null };
      }
      if (!lines.length && !hist) {
        return { error: 'No plottable output — return an array or { lines, hist }', lines: [], hist: null };
      }
      return { lines: lines, hist: hist };
    }
    return { error: 'Return an array or { lines, hist }', lines: [], hist: null };
  }

  function evalJs(it, bars) {
    const c = compileJs(it.code);
    if (c.error || !c.fn) return { error: c.error || 'compile failed', lines: [], hist: null };
    try {
      return normalizeJsOut(c.fn(bars, JS_HELPERS), bars.length);
    } catch (e) {
      return { error: (e && e.message) ? String(e.message) : 'runtime error', lines: [], hist: null };
    }
  }

  // ---- JS study library (saved by name, one-tap chips) ----
  const JSLIB_KEY = 'cx.ind.jslib.v1';
  function libJsAll() {
    try {
      const a = JSON.parse(localStorage.getItem(JSLIB_KEY) || '[]');
      return Array.isArray(a) ? a.filter((x) => x && x.name && x.code).slice(0, 24) : [];
    } catch (e) { return []; }
  }
  function libJsSave(n, code) {
    const a = libJsAll().filter((x) => x.name !== n);
    a.unshift({ name: n, code: code });
    try { localStorage.setItem(JSLIB_KEY, JSON.stringify(a.slice(0, 24))); } catch (e) { /* quota */ }
  }

  const JS_TEMPLATES = [
    ['EMA cross', JS_DEFAULT_CODE],
    ['RSI', 'return h.rsi(bars.map(b => b.close), 14);\n'],
    ['MACD',
      'const close = bars.map(b => b.close);\n' +
      'const mac = h.ema(close, 12).map((v, i) => v == null ? null : v - h.ema(close, 26)[i]);\n' +
      'const sig = h.ema(mac.map(v => v == null ? 0 : v), 9);\n' +
      'return { lines: [mac, sig], hist: mac.map((v, i) => v == null || sig[i] == null ? null : v - sig[i]) };\n'],
    ['Bollinger',
      'const close = bars.map(b => b.close);\n' +
      'const mid = h.sma(close, 20), sd = h.stdev(close, 20, mid);\n' +
      'return { lines: [mid, mid.map((m, i) => m == null ? null : m + 2 * sd[i]), mid.map((m, i) => m == null ? null : m - 2 * sd[i])] };\n'],
    ['Volume', 'return bars.map(b => b.volume);\n'],
    ['Stochastic',
      'const k = [];\n' +
      'for (let i = 0; i < bars.length; i++) {\n' +
      '  if (i < 13) { k.push(null); continue; }\n' +
      '  let hi = -Infinity, lo = Infinity;\n' +
      '  for (let j = i - 13; j <= i; j++) { hi = Math.max(hi, bars[j].high); lo = Math.min(lo, bars[j].low); }\n' +
      '  k.push(hi === lo ? 50 : ((bars[i].close - lo) / (hi - lo)) * 100);\n' +
      '}\n' +
      'return { lines: [k, h.sma(k, 3)] };\n'],
  ];

  /** full-screen code editor (the small ƒx menu is too cramped for code) */
  function showJsEditor(inst) {
    const isNew = !inst;
    const bd = document.createElement('div');
    bd.className = 'modal-backdrop jsed-backdrop';
    bd.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true">' +
      '<div class="modal-head"><div class="modal-title">' + (isNew ? 'New JS study' : 'Edit JS study') + '</div>' +
      '<button type="button" class="icon-btn jsed-x" title="Close">' +
      '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
      '</button></div>' +
      '<div class="modal-body jsed-body">' +
      '<div class="jsed-name"><span class="jsed-lab">Name</span>' +
      '<input type="text" class="cu-in jsed-nm" maxlength="28" placeholder="JS study" /></div>' +
      '<div class="jsed-chips"></div>' +
      '<textarea class="jsed-code" spellcheck="false" rows="12"></textarea>' +
      '<div class="cu-err jsed-err" hidden></div>' +
      '<div class="cu-hint jsed-hint"><b>bars</b> = [{ time, open, high, low, close, volume }] · ' +
      '<b>h</b> = { sma, ema, wma, rsi, stdev, highest, lowest }<br>' +
      'Return an array of numbers — or <b>{ lines: [arr, …], hist: arr }</b> for up to 3 lines plus a histogram. ' +
      'Each line can be <b>{ data, color, width }</b>. Values far from the price range open their own panel.</div>' +
      '<div class="cu-stylerow"><input type="color" class="ind-color jsed-col" />' +
      '<label class="cu-lib"><input type="checkbox" class="jsed-save" checked /> Save to my library</label></div>' +
      '<div class="cu-btns"><button type="button" class="cu-ok jsed-ok"></button>' +
      '<button type="button" class="cu-cancel jsed-cancel">Cancel</button></div>' +
      '</div></div>';
    document.body.appendChild(bd);

    const q = (sel) => bd.querySelector(sel);
    const err = q('.jsed-err');
    q('.jsed-nm').value = isNew ? '' : (inst.name || 'JS study');
    q('.jsed-code').value = isNew ? JS_DEFAULT_CODE : (inst.code || JS_DEFAULT_CODE);
    q('.jsed-col').value = isNew ? PALETTE[instances.length % PALETTE.length] : inst.color;
    q('.jsed-ok').textContent = isNew ? 'Add study' : 'Save changes';

    // chips — one-tap templates + the saved library
    const chips = q('.jsed-chips');
    const lab = document.createElement('span');
    lab.className = 'jsed-chips-lab';
    lab.textContent = 'Templates:';
    chips.appendChild(lab);
    for (const t of JS_TEMPLATES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'jsed-chip';
      b.textContent = t[0];
      b.addEventListener('click', () => { q('.jsed-code').value = t[1]; err.hidden = true; });
      chips.appendChild(b);
    }
    const lib = libJsAll();
    if (lib.length) {
      const l2 = document.createElement('span');
      l2.className = 'jsed-chips-lab';
      l2.textContent = 'Library:';
      chips.appendChild(l2);
      for (const f of lib) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'jsed-chip';
        b.textContent = f.name;
        b.title = f.code.slice(0, 120);
        b.addEventListener('click', () => { q('.jsed-nm').value = f.name; q('.jsed-code').value = f.code; err.hidden = true; });
        chips.appendChild(b);
      }
    }

    const close = () => { bd.remove(); document.removeEventListener('keydown', esc, true); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', esc, true);
    q('.jsed-x').addEventListener('click', close);
    q('.jsed-cancel').addEventListener('click', close);
    bd.addEventListener('click', (e) => { if (e.target === bd) close(); });
    q('.jsed-code').addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });

    q('.jsed-ok').addEventListener('click', () => {
      const code = q('.jsed-code').value;
      const c = compileJs(code);
      if (c.error) { err.textContent = c.error; err.hidden = false; return; }
      const bars = (api() && api().bars) || [];
      let out;
      try { out = c.fn(bars, JS_HELPERS); } catch (e) {
        err.textContent = 'Run failed: ' + (e && e.message ? e.message : e);
        err.hidden = false;
        return;
      }
      out = normalizeJsOut(out, bars.length);
      if (out.error) { err.textContent = out.error; err.hidden = false; return; }
      const name = q('.jsed-nm').value.trim() || 'JS study';
      const color = q('.jsed-col').value;
      if (isNew) {
        const it = newInstance('jsi');
        it.name = name;
        it.code = code;
        it.color = color;
        instances.push(it);
        save();
        if (q('.jsed-save').checked) libJsSave(it.name, code);
        toast(it.name + ' added');
      } else {
        inst.name = name;
        inst.code = code;
        inst.color = color;
        save();
        if (q('.jsed-save').checked) libJsSave(inst.name, code);
        toast(inst.name + ' updated');
      }
      close();
      renderMenu();
      schedule(true);
    });
    q('.jsed-code').focus();
  }
  /* ------------------------------------------------------------------
   * persistence (+ v1 migration)
   * ------------------------------------------------------------------ */
  function sanitize(list) {
    const out = [];
    if (!Array.isArray(list)) return out;
    for (const it of list) {
      if (!it || typeof it !== 'object' || !DEFS[it.type]) continue;
      out.push(DEFS[it.type].normalize(it));
    }
    return out;
  }
  function load() {
    try {
      const v2 = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      if (Array.isArray(v2)) {
        const out = sanitize(v2);
        // v60.4 — persist the theme-follow migration right away (legacy
        // hardcoded colors become '' = follow the theme) so the stored
        // state matches what renders even before the first user change.
        try {
          if (JSON.stringify(out) !== JSON.stringify(v2)) {
            localStorage.setItem(LS_KEY, JSON.stringify(out));
          }
        } catch (e2) { /* quota / private mode */ }
        return out;
      }
    } catch (e) { /* fall through to migration */ }
    // migrate v1 boolean toggles once
    const out = [];
    try {
      const c = JSON.parse(localStorage.getItem(LS_LEGACY) || '{}') || {};
      const add = (type, extra) => { const it = newInstance(type); if (it && extra) Object.assign(it, extra); if (it) out.push(it); };
      if (c.ema20) add('ema', { period: 20, color: '#f59e0b' });
      if (c.ema50) add('ema', { period: 50, color: '#00bcd4' });
      if (c.ema200) add('ema', { period: 200, color: '#a06bff' });
      if (c.bb) add('bb', { color: '#6b7280' });
      if (c.rsi) add('rsi', { color: '#7c5cff' });
      if (c.macd) add('macd', { color: '#8a939e' });
    } catch (e) { /* ignore */ }
    return out;
  }
  let instances = load();
  function save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(instances)); } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------
   * math (arrays align with the chart's bars; null = not ready)
   * ------------------------------------------------------------------ */
  function sma(vals, n) {
    const out = new Array(vals.length).fill(null);
    let sum = 0;
    for (let i = 0; i < vals.length; i++) {
      sum += vals[i];
      if (i >= n) sum -= vals[i - n];
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }
  function ema(vals, n) {
    const out = new Array(vals.length).fill(null);
    if (vals.length < n) return out;
    const k = 2 / (n + 1);
    let sum = 0, prev = null;
    for (let i = 0; i < vals.length; i++) {
      if (i < n) {
        sum += vals[i];
        if (i === n - 1) { prev = sum / n; out[i] = prev; }
      } else {
        prev = vals[i] * k + prev * (1 - k);
        out[i] = prev;
      }
    }
    return out;
  }
  function stdev(vals, n, means) {
    const out = new Array(vals.length).fill(null);
    for (let i = n - 1; i < vals.length; i++) {
      const m = means[i];
      let acc = 0;
      for (let j = i - n + 1; j <= i; j++) { const d = vals[j] - m; acc += d * d; }
      out[i] = Math.sqrt(acc / n);
    }
    return out;
  }
  /** Wilder RSI */
  function rsiWilder(vals, n) {
    const out = new Array(vals.length).fill(null);
    if (vals.length <= n) return out;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) {
      const d = vals[i] - vals[i - 1];
      if (d > 0) g += d; else l -= d;
    }
    g /= n; l /= n;
    out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    for (let i = n + 1; i < vals.length; i++) {
      const d = vals[i] - vals[i - 1];
      const up = d > 0 ? d : 0, dn = d < 0 ? -d : 0;
      g = (g * (n - 1) + up) / n;
      l = (l * (n - 1) + dn) / n;
      out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return out;
  }

  /* ------------------------------------------------------------------
   * series management (full structural rebuild — simple + robust)
   * ------------------------------------------------------------------ */
  function api() { return C.chartApi || null; }

  function removeAll() {
    if (!api() || !api().chart) { S = {}; guides = {}; return; }
    for (const k in S) {
      try { api().chart.removeSeries(S[k]); } catch (e) { /* already gone */ }
    }
    S = {};
    guides = {};
  }

  function addLine(key, paneIdx, opts) {
    try {
      S[key] = api().chart.addSeries(LightweightCharts.LineSeries, opts, paneIdx);
    } catch (e) { /* panes unsupported */ }
    return S[key];
  }

  const NOISE = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };

  // decide whether a custom formula's values can share the price scale
  // (e.g. an EMA of price) or need their own sub-panel (e.g. RSI, EMA
  // differences, ratios) — keeps candles readable either way.
  function customIsPriceLike(vals, bars) {
    if (!bars.length || !vals.length) return true;
    let lo = Infinity, hi = -Infinity;
    for (const b of bars) {
      if (b.low < lo) lo = b.low;
      if (b.high > hi) hi = b.high;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return true;
    let vlo = Infinity, vhi = -Infinity, any = false;
    for (const v of vals) {
      if (v == null || !Number.isFinite(v)) continue;
      any = true;
      if (v < vlo) vlo = v;
      if (v > vhi) vhi = v;
    }
    if (!any) return true;
    // readable-overlay rule: including this series may stretch the price
    // scale by at most 50% — otherwise it gets its own panel
    const uLo = Math.min(lo, vlo);
    const uHi = Math.max(hi, vhi);
    return (uHi - uLo) <= Math.max(hi - lo, 1e-9) * 1.5;
  }

  function rebuildSeries() {

    removeAll();
    if (!api() || !api().chart) return;
    let pane = 1;
    // pre-compute custom values: overlay on price when scale-compatible,
    // otherwise defer to their own sub-panel (appended after RSI/MACD).
    // JS studies follow the same rule using their FIRST line / histogram.
    const barsNow = api().bars || [];
    const customPane = new Map();
    const deferredCustoms = [];
    for (const it of instances) {
      if (!it.visible || it.type !== 'custom') continue;
      const vals = evalCustom(it, barsNow);
      if (customIsPriceLike(vals, barsNow)) customPane.set(it.id, 0);
      else deferredCustoms.push(it);
      customOverlay.set(it.id, customPane.get(it.id) === 0);
    }
    const jsiPane = new Map();
    const jsiOut = new Map();
    const deferredJs = [];
    for (const it of instances) {
      if (!it.visible || it.type !== 'jsi') continue;
      const out = evalJs(it, barsNow);
      jsiOut.set(it.id, out);
      const first = out.lines.length ? out.lines[0].data : (out.hist ? out.hist.data : null);
      if (first && customIsPriceLike(first, barsNow)) jsiPane.set(it.id, 0);
      else deferredJs.push(it);
      jsiOverlay.set(it.id, jsiPane.get(it.id) === 0);
    }
    // overlays first (price pane 0), then sub-panes in list order
    for (const it of instances) {
      if (!it.visible || DEFS[it.type].pane !== 'overlay') continue;
      if (it.type === 'ema') {
        addLine('ema:' + it.id, 0, Object.assign({ color: it.color, lineWidth: it.period >= 100 ? 2 : 1.5 }, NOISE));
      } else if (it.type === 'bb') {
        addLine('bbM:' + it.id, 0, Object.assign({ color: it.color, lineWidth: 1, lineStyle: 2 }, NOISE));
        addLine('bbU:' + it.id, 0, Object.assign({ color: hexToRgba(it.color, 0.75), lineWidth: 1, lineStyle: 3 }, NOISE));
        addLine('bbL:' + it.id, 0, Object.assign({ color: hexToRgba(it.color, 0.75), lineWidth: 1, lineStyle: 3 }, NOISE));
      } else if (it.type === 'vwap') {
        // v60.4 — '' color follows the live candle ink
        addLine('vwap:' + it.id, 0, Object.assign({ color: it.color || ink(), lineWidth: 1.6 }, NOISE));
        if (it.bandMult > 0) {
          const vcol = it.color || ink();
          addLine('vwapU:' + it.id, 0, Object.assign({ color: rgba(vcol, 0.6), lineWidth: 1, lineStyle: 3 }, NOISE));
          addLine('vwapL:' + it.id, 0, Object.assign({ color: rgba(vcol, 0.6), lineWidth: 1, lineStyle: 3 }, NOISE));
        }
      } else if (it.type === 'custom' && customPane.get(it.id) === 0) {
        addLine('custom:' + it.id, 0, Object.assign({ color: it.color, lineWidth: 1.5 }, NOISE));
      } else if (it.type === 'jsi' && jsiPane.get(it.id) === 0) {
        addJsSeries(it, 0, jsiOut.get(it.id) || evalJs(it, barsNow));
      }
    }
    const subs = instances.filter((it) => it.visible && DEFS[it.type].pane === 'sub');
    // v60.2 - adaptive sub-pane height: the more panels stack, the
    // shorter each one renders, so the price pane always keeps the
    // majority of the viewport no matter how many studies are on.
    const subsTotal = subs.length + deferredCustoms.length + deferredJs.length;
    const subPaneH = () =>
      subsTotal <= 2 ? 118 : subsTotal <= 4 ? 92 : subsTotal <= 7 ? 68 : 48;
    for (const it of subs) {
      if (it.type === 'rsi') {
        const s = addLine('rsi:' + it.id, pane, { color: it.color, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true });
        try {
          if (s) {
            guides[it.id] = [70, 30].map((lv) => s.createPriceLine({
              price: lv, color: hexToRgba(it.color, 0.45), lineWidth: 1,
              lineStyle: 2, axisLabelVisible: false, title: '',
            }));
          }
          const panes = api().chart.panes();
          if (panes[pane] && panes[pane].setHeight) panes[pane].setHeight(subPaneH());
        } catch (e) { /* ignore */ }
        pane++;
      } else if (it.type === 'macd') {
        try {
          // v60.4 — line = candle ink unless pinned, signal derives from
          // the line (or its own chip), histogram colors resolve at fill
          const mcol = it.color || ink();
          const scol = it.sigColor || rgba(mcol, 0.75);
          S['macdHist:' + it.id] = api().chart.addSeries(LightweightCharts.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane);
          S['macd:' + it.id] = api().chart.addSeries(LightweightCharts.LineSeries, { color: mcol, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false }, pane);
          S['macdSig:' + it.id] = api().chart.addSeries(LightweightCharts.LineSeries, { color: scol, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, pane);
          const panes = api().chart.panes();
          if (panes[pane] && panes[pane].setHeight) panes[pane].setHeight(subPaneH());
        } catch (e) { /* ignore */ }
        pane++;
      } else if (it.type === 'vol') {
        try {
          S['vol:' + it.id] = api().chart.addSeries(LightweightCharts.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane);
          const panes = api().chart.panes();
          if (panes[pane] && panes[pane].setHeight) panes[pane].setHeight(subPaneH());
        } catch (e) { /* ignore */ }
        pane++;
      } else if (it.type === 'cvd') {
        try {
          S['cvdHist:' + it.id] = api().chart.addSeries(LightweightCharts.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane);
          S['cvd:' + it.id] = api().chart.addSeries(LightweightCharts.LineSeries, { color: it.color || ink(), lineWidth: 1.6, priceLineVisible: false, lastValueVisible: true }, pane);
          const panes = api().chart.panes();
          if (panes[pane] && panes[pane].setHeight) panes[pane].setHeight(subPaneH());
        } catch (e) { /* ignore */ }
        pane++;
      }
    }
    for (const it of deferredCustoms) {
      try {
        addLine('custom:' + it.id, pane, Object.assign({ color: it.color, lineWidth: 1.5 }, NOISE));
        const panes = api().chart.panes();
        if (panes[pane] && panes[pane].setHeight) panes[pane].setHeight(subPaneH());
      } catch (e) { /* panes unsupported */ }
      pane++;
    }
    for (const it of deferredJs) {
      try {
        addJsSeries(it, pane, jsiOut.get(it.id) || evalJs(it, barsNow));
        const panes = api().chart.panes();
        if (panes[pane] && panes[pane].setHeight) panes[pane].setHeight(subPaneH());
      } catch (e) { /* panes unsupported */ }
      pane++;
    }
  }

  /** create the series for a JS study: up to 3 lines + an optional
   *  histogram, colored from the study color unless the code overrides */
  function addJsSeries(it, pane, out) {
    for (let k = 0; k < out.lines.length; k++) {
      const L = out.lines[k];
      const fallback = k === 0 ? it.color : hexToRgba(it.color, k === 1 ? 0.85 : 0.65);
      addLine('jsi:' + it.id + ':' + k, pane, Object.assign({
        color: L.color || fallback,
        lineWidth: L.width || (k === 0 ? 1.6 : 1.2),
      }, NOISE));
    }
    if (out.hist) {
      try {
        S['jsi:' + it.id + ':hist'] = api().chart.addSeries(LightweightCharts.HistogramSeries,
          { priceLineVisible: false, lastValueVisible: false, color: hexToRgba(it.color, 0.5) }, pane);
      } catch (e) { /* ignore */ }
    }
  }

  function setPts(key, vals, bars) {
    const s = S[key];
    if (!s) return;
    const pts = [];
    for (let i = 0; i < vals.length; i++) {
      if (vals[i] != null && bars[i]) pts.push({ time: bars[i].time, value: vals[i] });
    }
    try { s.setData(pts); } catch (e) { /* time conflicts on rebuild */ }
  }

  /* ------------------------------------------------------------------
   * data fill (runs on every bar update — series already exist)
   * ------------------------------------------------------------------ */
  function fillData() {
    const bars = (api() && api().bars) || [];
    if (!bars.length) return;
    const closes = bars.map((b) => b.close);
    for (const it of instances) {
      if (!(it.visible && it.type === 'custom')) continue;
      const vals = evalCustom(it, bars);
      // when the scale class flips (e.g. bars only just loaded) the series
      // must move between the price pane and its own panel — force rebuild
      if (customOverlay.get(it.id) !== undefined && customOverlay.get(it.id) !== customIsPriceLike(vals, bars)) lastSig = null;
      setPts('custom:' + it.id, vals, bars);
    }
    for (const it of instances) {
      if (!(it.visible && it.type === 'jsi')) continue;
      const out = evalJs(it, bars);
      const first = out.lines.length ? out.lines[0].data : (out.hist ? out.hist.data : null);
      if (first && jsiOverlay.get(it.id) !== undefined &&
          jsiOverlay.get(it.id) !== customIsPriceLike(first, bars)) lastSig = null;
      for (let k = 0; k < 3; k++) {
        setPts('jsi:' + it.id + ':' + k, out.lines[k] ? out.lines[k].data : [], bars);
      }
      const hs = S['jsi:' + it.id + ':hist'];
      if (hs) {
        const pts = [];
        if (out.hist) {
          for (let i = 0; i < bars.length; i++) {
            const v = out.hist.data[i];
            if (v != null && bars[i]) {
              pts.push({
                time: bars[i].time, value: v,
                color: (out.hist.colors && out.hist.colors[i]) ||
                  (v >= 0 ? rgba(cc().up, 0.6) : rgba(cc().down, 0.6)), // v60.4 — candle ink
              });
            }
          }
        }
        try { hs.setData(pts); } catch (e) { /* ignore */ }
      }
    }
    for (const it of instances) {
      if (!it.visible) continue;
      if (it.type === 'ema') {
        setPts('ema:' + it.id, ema(closes, it.period), bars);
      } else if (it.type === 'vwap') {
        // session (UTC-day) anchored VWAP with exact running variance
        const pv = new Array(bars.length).fill(null);
        const up = new Array(bars.length).fill(null);
        const lo = new Array(bars.length).fill(null);
        let day = -1, sumPV = 0, sumV = 0, mean = 0, m2 = 0;
        for (let i = 0; i < bars.length; i++) {
          const b = bars[i];
          const d = Math.floor((b.time || 0) / 86400);
          const tp = (b.high + b.low + b.close) / 3;
          const v = Number(b.volume);
          if (d !== day) { day = d; sumPV = 0; sumV = 0; mean = 0; m2 = 0; }
          if (!Number.isFinite(v) || v <= 0) { continue; }
          sumPV += tp * v; sumV += v;
          const oldM = mean;
          mean += (v / sumV) * (tp - oldM);
          m2 += v * (tp - oldM) * (tp - mean);
          const vwap = sumPV / sumV;
          pv[i] = vwap;
          if (it.bandMult > 0 && sumV > 0) {
            const sd = Math.sqrt(Math.max(0, m2 / sumV));
            up[i] = vwap + it.bandMult * sd;
            lo[i] = vwap - it.bandMult * sd;
          }
        }
        setPts('vwap:' + it.id, pv, bars);
        setPts('vwapU:' + it.id, up, bars);
        setPts('vwapL:' + it.id, lo, bars);
      } else if (it.type === 'vol') {
        const hs = S['vol:' + it.id];
        if (hs) {
          const pts = [];
          for (let i = 0; i < bars.length; i++) {
            const v = Number(bars[i].volume);
            if (!Number.isFinite(v) || !bars[i]) continue;
            pts.push({
              time: bars[i].time, value: v,
              // v60.4 — candle ink up/down (theme + palette live)
              color: bars[i].close >= bars[i].open
                ? (it.upCol || rgba(cc().up, 0.6))
                : (it.dnCol || rgba(cc().down, 0.6)),
            });
          }
          try { hs.setData(pts); } catch (e) { /* ignore */ }
        }
      } else if (it.type === 'bb') {
        const mid = sma(closes, it.period);
        const sd = stdev(closes, it.period, mid);
        setPts('bbM:' + it.id, mid, bars);
        setPts('bbU:' + it.id, mid.map((m, i) => (m != null && sd[i] != null ? m + it.mult * sd[i] : null)), bars);
        setPts('bbL:' + it.id, mid.map((m, i) => (m != null && sd[i] != null ? m - it.mult * sd[i] : null)), bars);
      } else if (it.type === 'rsi') {
        setPts('rsi:' + it.id, rsiWilder(closes, it.period), bars);
      } else if (it.type === 'macd') {
        const ef = ema(closes, it.fast), es2 = ema(closes, it.slow);
        const mac = closes.map((_, i) => (ef[i] != null && es2[i] != null ? ef[i] - es2[i] : null));
        const first = mac.findIndex((v) => v != null);
        const sig = new Array(mac.length).fill(null);
        const hist = new Array(mac.length).fill(null);
        if (first >= 0) {
          const esig = ema(mac.slice(first).map((v) => (v == null ? 0 : v)), it.signal);
          for (let i = 0; i < esig.length; i++) sig[first + i] = esig[i];
        }
        for (let i = 0; i < mac.length; i++) {
          if (mac[i] != null && sig[i] != null) hist[i] = mac[i] - sig[i];
        }
        setPts('macd:' + it.id, mac, bars);
        setPts('macdSig:' + it.id, sig, bars);
        const hs = S['macdHist:' + it.id];
        if (hs) {
          const pts = [];
          for (let i = 0; i < hist.length; i++) {
            if (hist[i] != null && bars[i]) {
              // v60.4 — candle ink up/down (theme + palette live)
              pts.push({
                time: bars[i].time, value: hist[i],
                color: hist[i] >= 0 ? (it.histUp || rgba(cc().up, 0.6)) : (it.histDn || rgba(cc().down, 0.6)),
              });
            }
          }
          try { hs.setData(pts); } catch (e) { /* ignore */ }
        }
      } else if (it.type === 'cvd') {
        // per-bar delta estimated from where the close lands in the
        // high-low range (close at the high = full buying volume, at the
        // low = full selling volume); the line is the running total
        // TASK 61 — broker/stock candles (OANDA gold & fx) carry NO
        // volume, which plotted a dead flat zero line. Fall back to the
        // footprint module's real Binance volume map (XAUTUSDT for gold,
        // USDT pairs for fx) — fetched once per symbol+tf, recomputed
        // when the 'fp-volume-ready' bus event lands.
        let vmap = null;
        let barsHaveVol = false;
        for (let i = bars.length - 1, k = 0; i >= 0 && k < 25; i--, k++) {
          if (Number(bars[i] && bars[i].volume) > 0) { barsHaveVol = true; break; }
        }
        if (!barsHaveVol) {
          if (it._vols && it._vols.get) vmap = it._vols;
          else if (C.footprint && C.footprint.volumeSeries) {
            C.footprint.volumeSeries().then((m) => {
              if (m && m.size) { it._vols = m; try { C.emit('fp-volume-ready'); } catch (e) { /* bus down */ } }
            }).catch(() => { /* stay honest — zero line */ });
          }
        }
        const volAt = (b) => {
          const v = Number(b.volume);
          if (Number.isFinite(v) && v > 0) return v;
          if (vmap && vmap.get) { const mv = vmap.get(b.time); if (Number.isFinite(mv) && mv > 0) return mv; }
          return 0;
        };
        const delta = bars.map((b) => {
          const r = (b.high || 0) - (b.low || 0);
          const v = volAt(b);
          if (!(r > 0) || !v) return 0;
          const t = ((b.close - b.low) - (b.high - b.close)) / r;
          return v * Math.max(-1, Math.min(1, t));
        });
        const cvdVals = [];
        let acc = 0;
        for (const dv of delta) { acc += dv; cvdVals.push(acc); }
        setPts('cvd:' + it.id, cvdVals, bars);
        const hs = S['cvdHist:' + it.id];
        if (hs) {
          const pts = [];
          for (let i = 0; i < delta.length; i++) {
            if (bars[i]) {
              pts.push({
                time: bars[i].time, value: delta[i],
                // v60.4 — candle ink up/down (theme + palette live)
                color: delta[i] >= 0 ? (it.histUp || rgba(cc().up, 0.6)) : (it.histDn || rgba(cc().down, 0.6)),
              });
            }
          }
          try { hs.setData(pts); } catch (e) { /* ignore */ }
        }
      }
    }
  }

  /* ------------------------------------------------------------------
   * recompute — rebuild series when structure changed, then fill data
   * ------------------------------------------------------------------ */
  function recompute() {
    if (!api() || !api().chart) return;
    const chartChanged = lastChart !== api().chart;
    const sig = JSON.stringify(instances);
    if (chartChanged || sig !== lastSig) {
      rebuildSeries();
      lastChart = api().chart;
      lastSig = sig;
    }
    fillData();
  }

  function schedule(resetNow) {
    dirty = true;
    if (resetNow) { recompute(); dirty = false; }
  }

  C.on('chart-bars-updated', (d) => schedule(!!(d && d.reset)));
  C.on('charttype-changed', () => schedule(false));
  C.on('fp-volume-ready', () => schedule(false));   // TASK 61 — CVD volume fallback landed
  // TASK 62 — the CVD volume fallback map (it._vols) is per symbol+tf.
  // Keep it across bar updates, but DROP it on symbol/timeframe changes:
  // otherwise the study keeps summing the PREVIOUS market's volumes and
  // plots a wrong/flat CVD that never refetches (the stale map made the
  // fetch branch unreachable).
  function dropCvdVolumes() {
    let changed = false;
    for (const it of instances) {
      if (it.type === 'cvd' && it._vols) { delete it._vols; changed = true; }
    }
    if (changed) schedule(true);
  }
  C.on('symbol-changed', dropCvdVolumes);
  C.on('tf-changed', dropCvdVolumes);
  setInterval(() => { if (dirty) { recompute(); dirty = false; } }, 1200);

  /* ------------------------------------------------------------------
   * ƒx menu (top bar) — instance list + add buttons, built into #ind-menu
   * ------------------------------------------------------------------ */
  const btn = document.getElementById('ind-btn');
  const menu = document.getElementById('ind-menu');
  if (!btn || !menu) return;

  function toast(msg, ms) {
    if (window.COREX.ui && COREX.ui.toast) COREX.ui.toast(msg, ms);
  }

  function addInstance(type) {
    // v60.2 - no caps: unlimited instances, unlimited panels
    instances.push(newInstance(type));
    save();
    renderMenu();
    schedule(true);
  }

  // Task 47 — active-study chips inside the Tools window (2.0 panel):
  // one pill per instance; click toggles visibility, × removes it
  function renderChips() {
    const box = document.getElementById('tw-study-chips');
    if (!box) return;
    box.innerHTML = '';
    box.hidden = !instances.length;
    for (const it of instances) {
      const def = DEFS[it.type];
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'tw-chip' + (it.visible ? '' : ' off');
      chip.title = def.name(it) + (it.visible ? ' — click to hide' : ' — hidden, click to show');
      const lbl = document.createElement('b');
      lbl.textContent = def.name(it);
      chip.appendChild(lbl);
      const x = document.createElement('span');
      x.className = 'tw-chip-x';
      x.textContent = '×';
      x.title = 'Remove ' + def.name(it);
      x.setAttribute('aria-label', 'Remove ' + def.name(it));
      x.addEventListener('click', (ev) => {
        ev.stopPropagation();
        instances = instances.filter((v) => v.id !== it.id);
        save();
        renderMenu();
        schedule(true);
      });
      chip.appendChild(x);
      chip.addEventListener('click', () => {
        it.visible = !it.visible;
        save();
        renderMenu();
        schedule(true);
      });
      box.appendChild(chip);
    }
  }

  function renderMenu() {
    // Task 15.3 — the panel head (modal title) now carries the name; the
    // old in-menu heading is gone. A live count chip sits next to it.
    menu.innerHTML = '';

    if (!instances.length) {
      const empty = document.createElement('div');
      empty.className = 'ind-note';
      empty.style.borderTop = '0';
      empty.textContent = 'No indicators yet — add EMA, Bollinger, RSI, MACD or CVD below. Any periods, any colors, as many as you like.';
      menu.appendChild(empty);
    }

    for (const it of instances) {
      const def = DEFS[it.type];
      const row = document.createElement('div');
      row.className = 'ind-row2' + (it.visible ? '' : ' off');

      // v60.4 — the main line chip shows the RESOLVED color (empty =
      // follows the theme); picking a color pins it. Volume hides this
      // chip — its Up / Down pair below replaces it.
      if (it.type !== 'vol') {
        const color = document.createElement('input');
        color.type = 'color';
        color.className = 'ind-color';
        color.value = it.color || ink();
        color.title = 'Line color — resets to the theme colors';
        color.setAttribute('aria-label', def.name(it) + ' — line color');
        color.addEventListener('input', () => { it.color = color.value; save(); schedule(true); });
        row.appendChild(color);
      }

      const name = document.createElement('span');
      name.className = 'ind-name';
      name.textContent = def.name(it);

      row.appendChild(name);

      for (const f of def.fields) {
        // v60.4 — color chip field (Up / Down / Signal …): shows the
        // resolved color while it follows the theme, pins on pick
        if (f.kind === 'color') {
          const c = document.createElement('input');
          c.type = 'color';
          c.className = 'ind-color';
          c.value = it[f.key] || (f.key === 'sigColor' ? (it.color || ink())
            : /Up|up/.test(f.key) ? cc().up : cc().down);
          c.title = f.label + ' — follows the candle colors until you pick';
          c.setAttribute('aria-label', def.name(it) + ' — ' + f.label);
          c.addEventListener('input', () => { it[f.key] = c.value; save(); schedule(true); });
          row.appendChild(c);
          continue;
        }
        const num = document.createElement('input');
        num.type = 'number';
        num.className = 'ind-num' + (def.fields.length > 1 ? ' multi' : '');
        num.value = it[f.key];
        num.min = f.min;
        num.max = f.max;
        if (f.step) num.step = f.step;
        num.title = f.label;
        num.setAttribute('aria-label', def.name(it) + ' — ' + f.label);
        num.addEventListener('change', () => {
          const before = def.name(it);
          it[f.key] = f.step ? clampF(num.value, f.min, f.max, it[f.key]) : clampI(num.value, f.min, f.max, it[f.key]);
          num.value = it[f.key];
          save();
          renderMenu();
          schedule(true);
          if (before !== def.name(it)) toast(before + ' → ' + def.name(it));
        });
        row.appendChild(num);
      }

      // v60.4 + v60.6 — reset-to-theme: clears the custom picks so the
      // study follows the candle colors again. Covers Volume / MACD / CVD
      // / VWAP and now RSI / custom / JS studies too (EMA + BB keep the
      // rotating palette — multiple overlaid lines need distinct colors).
      if (it.type === 'vol' || it.type === 'macd' || it.type === 'cvd' || it.type === 'vwap' ||
          it.type === 'rsi' || it.type === 'custom' || it.type === 'jsi') {
        const rst = document.createElement('button');
        rst.type = 'button';
        rst.className = 'ind-reset';
        rst.textContent = '\u21BA';
        rst.title = 'Reset colors — follow the theme again';
        rst.setAttribute('aria-label', 'Reset ' + def.name(it) + ' colors to the theme');
        rst.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (it.type === 'macd') { it.color = ''; it.sigColor = ''; it.histUp = ''; it.histDn = ''; }
          else if (it.type === 'vol') { it.upCol = ''; it.dnCol = ''; }
          else if (it.type === 'cvd') { it.color = ''; it.histUp = ''; it.histDn = ''; }
          else { it.color = ''; }
          save();
          renderMenu();
          schedule(true);
          toast(def.name(it) + ' follows the theme colors again');
        });
        row.appendChild(rst);
      }

      if (it.type === 'custom' || it.type === 'jsi') {
        const ed = document.createElement('button');
        ed.type = 'button';
        ed.className = 'ind-del ind-edit';
        ed.textContent = '✎';
        ed.title = it.type === 'custom' ? 'Edit formula' : 'Edit JS code';
        ed.setAttribute('aria-label', 'Edit ' + def.name(it));
        ed.addEventListener('click', (ev) => {
          ev.stopPropagation();
          (it.type === 'custom' ? showEditor(it) : showJsEditor(it));
        });
        row.appendChild(ed);
      }

      const vis = document.createElement('input');
      vis.type = 'checkbox';
      vis.className = 'ind-vis';
      vis.checked = !!it.visible;
      vis.title = 'Show / hide';
      vis.addEventListener('change', () => {
        it.visible = vis.checked;
        save();
        row.classList.toggle('off', !it.visible);
        schedule(true);
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ind-del';
      del.textContent = '×';
      del.title = 'Remove ' + def.name(it);
      del.setAttribute('aria-label', 'Remove ' + def.name(it));
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        instances = instances.filter((x) => x.id !== it.id);
        save();
        renderMenu();
        schedule(true);
      });

      row.appendChild(vis);
      row.appendChild(del);
      menu.appendChild(row);
    }

    const add = document.createElement('div');
    add.className = 'ind-add';
    for (const t of ['ema', 'bb', 'rsi', 'macd', 'cvd', 'vwap', 'vol', 'custom', 'jsi']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = '+ ' + (t === 'jsi' ? 'JS' : t.toUpperCase());
      b.title = t === 'jsi'
        ? 'Add a JS study — write a real JavaScript indicator (code editor with templates)'
        : t === 'cvd'
          ? 'Add CVD — cumulative volume delta: buying vs selling pressure histogram + running total'
          : t === 'vwap'
            ? 'Add VWAP — session volume-weighted average price with optional σ bands'
            : t === 'vol'
              ? 'Add Volume — per-bar histogram colored by direction'
              : 'Add ' + t.toUpperCase() + (t === 'ema' ? ' — any period' : '');
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (t === 'custom') showEditor(null);
        else if (t === 'jsi') showJsEditor(null);
        else addInstance(t);
      });
      add.appendChild(b);
    }
    menu.appendChild(add);

    const note = document.createElement('div');
    note.className = 'ind-note';
    note.textContent = 'Any periods, any colors, multiple instances — plus custom formulas (+ CUSTOM) and full JS studies (+ JS). Histograms follow the candle colors until you pick your own — \u21BA resets to the theme. Computed in your browser — works during bar replay too.';
    menu.appendChild(note);
    renderChips();
    syncIndCount();
    C.emit('indmenu-rendered');
  }

  /* Task 15.3 — settings-style modal panel instead of the cramped
   * dropdown. The old #ind-menu floated over the chart (hard to read,
   * easy to mis-tap); now it opens centered above everything with a
   * proper header + close button — the exact pattern of Chart settings.
   * The existing #ind-menu node is MOVED into the modal body, so the
   * footprint & deep-flow sections appended by other modules travel
   * with it and every page (terminal + category pages, both editions)
   * keeps working without any HTML edits. Close: ×, backdrop, Esc. */
  const backdrop = document.createElement('div');
  backdrop.id = 'ind-backdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.hidden = true;
  backdrop.innerHTML =
    '<div class="modal ind-modal" role="dialog" aria-modal="true" aria-labelledby="ind-title">' +
    '<div class="modal-head"><div class="modal-title" id="ind-title">Indicators<span class="ind-count" id="ind-count" hidden></span></div>' +
    '<button id="ind-close" class="icon-btn" title="Close" type="button">' +
    '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
    '</button></div>' +
    '<div class="modal-body ind-modal-body"></div></div>';
  document.body.appendChild(backdrop);
  backdrop.querySelector('.ind-modal-body').appendChild(menu); // move the node in
  btn.setAttribute('aria-haspopup', 'dialog');

  function syncIndCount() {
    const el = document.getElementById('ind-count');
    if (!el) return;
    const n = instances.filter((it) => it.visible).length;
    el.hidden = false; // always visible — "none yet" is useful too
    el.textContent = n ? '· ' + n + ' active' : '· none yet';
  }

  function toggleMenu(force) {
    const show = force !== undefined ? force : backdrop.hidden;
    backdrop.hidden = !show;
    // v60.4 — re-render on open so the chips show the RESOLVED theme
    // colors (a theme/palette switch while closed leaves stale values).
    // flowui re-appends its section on the 'indmenu-rendered' emit.
    if (show) { menu.hidden = false; renderMenu(); C.ui.escEnter(backdrop); }
    else C.ui.escLeave(backdrop);
    btn.setAttribute('aria-expanded', String(show));
    btn.classList.toggle('active', show);
  }
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) toggleMenu(false); });
  document.getElementById('ind-close').addEventListener('click', () => toggleMenu(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !backdrop.hidden && C.ui.escIsTop(backdrop)) toggleMenu(false);
  });

  /* Public clear-all — Tools window More menu "Clear studies" (Task 48). */
  C.indicators = {
    count() { return instances.length; },
    clearAll() {
      instances = [];
      save();
      renderMenu();
      schedule(true);
    },
  };

  renderMenu();
  schedule(true);

  // v60.4 — live theme follow: a palette repaint (Paint button drag) or
  // a theme switch rebuilds the studies so '' (theme-following) colors
  // re-resolve, and an open menu re-renders so its chips show the
  // resolved colors again. Both events fire even when nothing else
  // changed, hence the lastSig reset.
  function indMenuThemeRefresh() {
    if (!backdrop.hidden) renderMenu();
  }
  C.on('palette-changed', () => { lastSig = null; dirty = true; indMenuThemeRefresh(); });
  C.on('theme-changed', () => { lastSig = null; dirty = true; indMenuThemeRefresh(); });
})();
