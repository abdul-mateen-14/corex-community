/* =========================================================================
 * COREX Terminal — drawings.js
 * Canvas drawing overlay: trend line, horizontal ray, horizontal line,
 * vertical line, arrow, rectangle, ellipse, triangle, parallel channel,
 * Andrews pitchfork, polyline, text note, text box, fib retracement
 * (custom level sets) and the long / short position tools plus the
 * price-%-time measure tool.
 * v58 — single terminal: the ink set, default tool colors, chip/box
 * chrome and the swatch palette follow the active theme (CXTheme), and
 * stored colors that would go invisible on a theme switch are flipped
 * automatically. One unified store serves both themes.
 * Multi-point tools (channel / pitchfork / triangle) place one anchor per
 * click; polyline keeps adding points until double-click or Enter — on
 * touch (no dblclick reaches us there, no Enter) until the floating Done
 * chip or a tap on the last anchor; the polyline ends in a direction
 * arrowhead.
 * Drawings anchor to time+price, persist per symbol in localStorage.
 *
 * Editing model:
 *   - click to select · drag body to move · drag handles to reshape
 *     (trend/fib endpoints, ray anchor, rectangle corners)
 *   - floating properties toolbar on selection: color swatches for every
 *     tool + label text with a 3x3 anchor grid for line/rect/fib tools
 *   - double-click or Delete key removes the selected drawing
 *   - Ctrl+Z / ⌘Z undoes any drawing change (add, delete, move, resize,
 *     color, label, fib levels, clear-all); Ctrl+Y or Ctrl+Shift+Z redoes
 *   - lock button (drawings-lock) freezes every drawing — no move /
 *     resize — until clicked again; state persists in localStorage
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;

  const canvas = document.getElementById('overlay');
  const ctx = canvas.getContext('2d');
  const host = document.getElementById('chart-host');
  const area = document.getElementById('chart-area');
  const editor = document.getElementById('text-editor');
  const editorInput = document.getElementById('text-editor-input');

  const STORE_KEY = 'corex_drawings_v1';   // v58 — ONE unified store for both themes
  const FIB_DEFAULT_KEY = STORE_KEY + '_fib';   // last saved level set = default for new fibs
  /* v58 single terminal — theme-aware ink set. Every constant follows the
     ACTIVE theme (near-black ink family on light, near-white on dark);
     stored user colors that sit at the old theme's ink extreme are flipped
     by the theme-switch pass (adaptStoredColors + CXTheme.adaptColor) so
     drawings, label stamps and templates never turn invisible. */
  const THEME_INK = {
    light: {
      ACCENT: '#3d434c', GOLD: '#59606a', GRAY: '#6b7280', INK: '#1a1f2e',
      LABEL_BG: 'rgba(255,255,255,0.94)',
      PALETTE: ['#3d434c', '#f23645', '#089981', '#2962ff', '#a06bff', '#00bcd4', '#6b7280', '#1a1f2e'],
      POS_UP: '#089981', POS_DOWN: '#f23645',
      CHIP_BG: 'rgba(107,114,128,0.9)',
      BOX_STROKE: '#c3c8d4',
    },
    dark: {
      ACCENT: '#c9d1da', GOLD: '#e9edf2', GRAY: '#8b93a5', INK: '#e8ecf3',
      LABEL_BG: 'rgba(19,26,36,0.94)',
      PALETTE: ['#c9d1da', '#ff5d5d', '#0db387', '#4d8bff', '#a06bff', '#2bc0c8', '#8b93a5', '#e8ecf3'],
      POS_UP: '#0db387', POS_DOWN: '#ff5d5d',
      CHIP_BG: 'rgba(56,66,84,0.95)',
      BOX_STROKE: '#3d4a63',
    },
  };
  let ACCENT, GOLD, GRAY, INK, LABEL_BG, PALETTE, POS_UP, POS_DOWN, CHIP_BG, BOX_STROKE;
  let DEFAULT_COLORS = null;
  function applyThemeInk() {
    const k = THEME_INK[(window.CXTheme && window.CXTheme.get()) || 'light'] || THEME_INK.light;
    ACCENT = k.ACCENT; GOLD = k.GOLD; GRAY = k.GRAY; INK = k.INK; LABEL_BG = k.LABEL_BG;
    PALETTE = k.PALETTE; POS_UP = k.POS_UP; POS_DOWN = k.POS_DOWN;
    CHIP_BG = k.CHIP_BG; BOX_STROKE = k.BOX_STROKE;
    DEFAULT_COLORS = {
      trendline: ACCENT,
      ray: ACCENT,
      hline: ACCENT,
      vline: ACCENT,
      arrow: ACCENT,
      rect: ACCENT,
      ellipse: ACCENT,
      triangle: ACCENT,
      channel: ACCENT,
      pitchfork: GOLD,
      path: ACCENT,
      fib: GOLD,
      text: INK,
      textbox: ACCENT,
      measure: ACCENT,
      long: POS_UP,
      short: POS_DOWN,
    };
  }
  applyThemeInk();
  const FIB_LEVELS = [0, 0.7, 0.79, 1];
  /* clicks needed to finish a shape (2 = the classic two-click tools;
     3 = channel / pitchfork / triangle; -1 = polyline, finished by
     double-click or Enter). Everything else defaults to 2. */
  const DRAFT_NEED = { channel: 3, pitchfork: 3, triangle: 3, path: -1 };
  const POS9 = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];

  /* v54.2 — per-drawing line customization: width presets (px) for the
     line-like tools, plus the tool-template store. Templates are saved
     from the drawing properties toolbar ("Save" row) and applied to NEW
     drawings of that tool — color, size, width and dash all travel with
     the template. Edition-scoped storage key (palette differs per edition). */
  const WIDTH_PX = { 1: 1.2, 2: 2, 3: 3 };
  const STYLE_TOOLS = { trendline: 1, ray: 1, arrow: 1, channel: 1, path: 1,
    triangle: 1, ellipse: 1, rect: 1, hline: 1, vline: 1, pitchfork: 1 };
  const TOOL_NAMES = { trendline: 'trend line', ray: 'ray', hline: 'horizontal line',
    vline: 'vertical line', arrow: 'arrow', rect: 'rectangle', ellipse: 'ellipse',
    triangle: 'triangle', channel: 'channel', pitchfork: 'pitchfork', path: 'polyline',
    fib: 'fib', text: 'text', textbox: 'text box', measure: 'measure',
    long: 'long position', short: 'short position' };
  const TPL_KEY = STORE_KEY + '_tmpl_v1';
  function loadTpls() {
    try { const v = JSON.parse(localStorage.getItem(TPL_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; }
    catch (e) { return {}; }
  }
  function saveTpl(type, style) {
    try {
      const all = loadTpls();
      if (!style || (!style.color && !style.size && !style.width && !style.dash)) delete all[type];
      else all[type] = style;
      localStorage.setItem(TPL_KEY, JSON.stringify(all));
    } catch (e) { /* ignore */ }
  }
  function applyTpl(d) {
    const t = loadTpls()[d.type];
    if (!t || typeof t !== 'object') return;
    if (t.color) d.color = t.color;
    if (t.size) d.size = t.size;
    if (t.width) d.width = t.width;
    if (t.dash) d.dash = t.dash;
  }

  /* v54.3 — trader label templates. Trading styles annotate structure with
   * short tags — BOS, CHoCH, FVG, order blocks, liquidity — and every
   * trader keeps a few personal ones. The labels picker arms a one-click
   * STAMP: each click on the chart drops a text drawing carrying the
   * label's text + color; stamps are plain text notes afterwards (select
   * one to restyle, drag to move, double-click to delete, they sync to
   * live shared charts like any drawing).
   * v57.1 — the store grew from a plain custom list into a full template
   * store: every label (built-in or personal) defaults to the theme INK
   * (the candle/text color — near-black on light, near-white on dark),
   * and the picker can EDIT any label — rename, set its default color
   * and stamp size — or DELETE it. Deleted built-ins are restorable via
   * "Restore built-ins"; personal labels are removable for good. The
   * store syncs through Cloud sync (cloud.js collection), so the whole
   * template set travels with the account to every device. */
  const LABELS_KEY = STORE_KEY + '_labels_v1';
  const BUILTIN_LABELS = [
    { n: 'BOS' },        // break of structure
    { n: 'CHoCH' },      // change of character
    { n: 'FVG' },        // fair value gap / imbalance
    { n: 'OB' },         // order block
    { n: 'Liquidity' },
    { n: 'EQH' },        // equal highs
    { n: 'EQL' },        // equal lows
    { n: 'Supply' },
    { n: 'Demand' },
    { n: 'Premium' },
    { n: 'Discount' },
    { n: 'Imbalance' },
  ];
  function normLabelColor(c) {
    return (typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c)) ? c : '';
  }
  function normLabelSize(s) {
    return (s === 's' || s === 'm' || s === 'l' || s === 'xl') ? s : '';
  }
  function emptyLabelStore() { return { v: 1, custom: [], ov: {}, hid: [] }; }
  /* Store shape v2 — { v:1, custom:[{n,c,s}], ov:{NAME:{n?,c?,s?}}, hid:[names] }.
   * custom  — personal labels (fully editable records)
   * ov      — per-label overrides keyed by the ORIGINAL name (built-ins);
   *           missing fields keep the built-in default (name / INK / m)
   * hid     — deleted built-ins (restorable)
   * The legacy v1 shape ([{n,c}]) migrates on load. Saves return false on
   * quota/private-mode failures so the UI can tell the user instead of
   * pretending the template was stored. */
  function loadLabelStore() {
    try {
      const v = JSON.parse(localStorage.getItem(LABELS_KEY) || 'null');
      if (Array.isArray(v)) {
        return {
          v: 1,
          custom: v.filter((x) => x && typeof x.n === 'string' && x.n.trim())
            .slice(0, 24)
            .map((x) => ({ n: String(x.n).trim().slice(0, 24), c: normLabelColor(x.c), s: '' })),
          ov: {}, hid: [],
        };
      }
      if (v && typeof v === 'object') {
        const st = emptyLabelStore();
        if (Array.isArray(v.custom)) {
          for (const x of v.custom) {
            if (!x || typeof x.n !== 'string' || !x.n.trim()) continue;
            st.custom.push({
              n: String(x.n).trim().slice(0, 24),
              c: normLabelColor(x.c),
              s: normLabelSize(x.s),
            });
            if (st.custom.length >= 24) break;
          }
        }
        if (v.ov && typeof v.ov === 'object' && !Array.isArray(v.ov)) {
          for (const k of Object.keys(v.ov)) {
            const o = v.ov[k];
            if (!o || typeof o !== 'object') continue;
            const rec = {};
            if (typeof o.n === 'string' && o.n.trim()) rec.n = String(o.n).trim().slice(0, 24);
            if (normLabelColor(o.c)) rec.c = normLabelColor(o.c);
            if (normLabelSize(o.s)) rec.s = normLabelSize(o.s);
            if (Object.keys(rec).length) st.ov[String(k).slice(0, 24)] = rec;
          }
        }
        if (Array.isArray(v.hid)) {
          for (const h of v.hid) {
            if (typeof h === 'string' && h && BUILTIN_LABELS.some((b) => b.n === h) && st.hid.indexOf(h) === -1) st.hid.push(h);
          }
        }
        return st;
      }
    } catch (e) { /* corrupt or unavailable — fresh store */ }
    return emptyLabelStore();
  }
  let labelsVer = 0;              // v57.2 — bumped on every store write so
                                  // the per-frame toolbar sync can see edits
  function saveLabelStore(st) {
    try {
      localStorage.setItem(LABELS_KEY, JSON.stringify(st));
      labelsVer++;                // any save (add/edit/delete/restore) re-syncs
      return true;
    } catch (e) { return false; }
  }
  /** Effective label records — built-ins (not hidden) + personal labels,
   *  with overrides applied. `c` is NEVER empty here: an uncolored label
   *  falls back to INK (the theme's candle/text color). */
  function labelDefs() {
    const st = loadLabelStore();
    const out = [];
    for (const b of BUILTIN_LABELS) {
      if (st.hid.indexOf(b.n) > -1) continue;
      const o = st.ov[b.n] || {};
      out.push({ n: o.n || b.n, c: o.c || INK, s: o.s || 'm', builtin: true, key: b.n });
    }
    for (const x of st.custom) {
      const o = st.ov[x.n] || {};
      out.push({ n: o.n || x.n, c: o.c || x.c || INK, s: o.s || x.s || 'm', builtin: false, key: x.n });
    }
    return out;
  }
  function labelNameTaken(name, exceptKey) {
    const q = name.toLowerCase();
    return labelDefs().some((L) => L.n.toLowerCase() === q && L.key !== exceptKey);
  }

  // Touch devices get larger hit targets — fingers are not mice.
  const COARSE = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  const HIT_LINE = COARSE ? 14 : 6;   // trend/fib segment distance (px)
  const HIT_AXIS = COARSE ? 13 : 5;   // ray / fib level distance (px)
  const HANDLE_R = COARSE ? 18 : 9;   // resize-handle grab radius (px)
  let lastPointerType = 'mouse';      // updated on every pointerdown

  // Global drawings lock — when ON, drawings keep their position: no
  // moving, no resizing (handles are hidden too). Selection, colors,
  // labels and deletion still work. Persisted so it survives reloads.
  const LOCK_KEY = STORE_KEY + '_lock';
  let locked = false;
  function loadLock() {
    try { return localStorage.getItem(LOCK_KEY) === '1'; } catch (e) { return false; }
  }
  function saveLock(v) {
    try { localStorage.setItem(LOCK_KEY, v ? '1' : '0'); } catch (e) { /* ignore */ }
  }

  let drawings = [];          // drawings for the CURRENT symbol
  /* v59.4 — non-destructive "hide all drawings" view toggle (chart
     right-click menu). Nothing is deleted or persisted: hidden shapes
     just skip rendering and hit-testing until shown again, so a
     forgotten hidden state can never masquerade as lost drawings. */
  let allHidden = false;
  let armedLabel = null;      // v54.3 — armed label stamp { n, c, s }; when set
                              // C.state.tool === 'labels' and every pane click
                              // drops a text drawing with the label's style
  let labelEdit = null;       // v57.1 — template editor target { kind, key }
                              // while open the picker shows the edit form
  let labelColor = null;      // v54.3 — session color for label stamps (null =
                              // each label's own default)
  let sharedList = [];        // v54 — read-only drawings pushed by a live shared
                              // chart (viewer mode). Rendered with the same
                              // drawShape code (full fidelity for every tool
                              // type) but NEVER selectable, editable, undoable
                              // or persisted — hit-test/persist/undo only ever
                              // touch the `drawings` array.
  let selectedId = null;
  let draft = null;           // in-progress drawing
  let draftGesture = null;    // { x, y, moved } press-gesture info for draft
  let doneBox = null;         // px box of the floating Done chip (open path draft)
  let lastCommit = null;      // { id, t } — guards the dblclick that just FINISHED a path
  let drag = null;            // { mode:'move'|'resize', id, ... }
  let hoverId = null;
  let dirty = true;
  let extraRenderers = [];
  let pendingText = null;     // { type, point:{time,price} }

  // ------------------------------------------------------------------
  // Storage
  // ------------------------------------------------------------------
  function loadStore() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }
  function saveStore(store) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) { /* ignore */ }
  }
  function reloadForSymbol() {
    const store = loadStore();
    drawings = Array.isArray(store[C.state.symbolId]) ? store[C.state.symbolId] : [];
    for (const d of drawings) delete d.wbars;   // legacy field — boxes are pure time+price again
    selectedId = null;
    undoStack.length = 0;                       // snapshots belong to the old symbol
    redoStack.length = 0;
    syncToolbar();
    markDirty();
  }
  // ------------------------------------------------------------------
  // NOTE: long / short position boxes need NO timeframe special-casing.
  // Their points are absolute unix-seconds + price and timeToX() maps a
  // timestamp to the same wall-clock moment on every timeframe, so a box
  // drawn across 5 bars on 1h covers the same 5 hours (= 300 bars) on
  // 1m — consistent with the timeline and the price scale on every tf.
  // Bar-count re-anchoring (wbars) was tried and REMOVED on purpose: it
  // kept N bars on every tf, so 5 bars on 1h shrank to 5 minutes on 1m
  // and the box no longer covered the same price action.
  // ------------------------------------------------------------------
  // ------------------------------------------------------------------
  // Cloud-sync conflict support (v54): every drawing carries a `u`
  // (updated-ms) stamp. persist() compares each item against the last
  // persisted JSON per id and stamps only what actually changed — so two
  // devices editing the SAME drawing id converge on the newest copy
  // (cloud.js merge: newer `u` wins) instead of keeping both variants.
  // ------------------------------------------------------------------
  const persistedJson = {};   // id -> JSON at last persist
  function persist() {
    const now = Date.now();
    for (const d of drawings) {
      const j = JSON.stringify(d);
      if (persistedJson[d.id] !== j) {
        d.u = now;                              // mark what changed
        persistedJson[d.id] = JSON.stringify(d);
      }
    }
    const store = loadStore();
    store[C.state.symbolId] = drawings;
    saveStore(store);
    markDirty();
    if (C.emit) C.emit('drawings-changed');   // cloud.js auto-sync hook
  }

  // ------------------------------------------------------------------
  // Undo / redo — Ctrl+Z (⌘Z) undoes the last drawing change for THIS
  // symbol, Ctrl+Y / Ctrl+Shift+Z redoes. Every mutating action takes a
  // JSON snapshot of the drawings array BEFORE it changes anything; a
  // restore swaps the snapshot back in and re-persists. Stacks are
  // in-memory only (never persisted), capped at 50 steps, and cleared
  // when the symbol changes, so a snapshot always belongs to the
  // symbol on screen. Drag gestures snapshot lazily — on the first move
  // that actually changes geometry — so a plain click never creates an
  // undo step, and typing in the label field undoes as one session.
  // ------------------------------------------------------------------
  const UNDO_MAX = 50;
  const undoStack = [];
  const redoStack = [];
  function pushUndo() {
    undoStack.push(JSON.stringify(drawings));
    if (undoStack.length > UNDO_MAX) undoStack.shift();
    redoStack.length = 0;              // a new action abandons the redo line
  }
  function restoreSnapshot(json, msg) {
    try { drawings = JSON.parse(json) || []; } catch (e) { return; }
    selectedId = null;
    syncToolbar();
    persist();
    toast(msg);
  }
  function doUndo() {
    if (draft || drag) return;         // finish the open gesture first
    if (!undoStack.length) { toast('Nothing to undo'); return; }
    redoStack.push(JSON.stringify(drawings));
    restoreSnapshot(undoStack.pop(), 'Drawing change undone');
  }
  function doRedo() {
    if (draft || drag) return;
    if (!redoStack.length) { toast('Nothing to redo'); return; }
    undoStack.push(JSON.stringify(drawings));
    restoreSnapshot(redoStack.pop(), 'Drawing change redone');
  }

  /** saved default fib level set (falls back to 0 / 0.7 / 0.79 / 1) */
  function defaultLevels() {
    try {
      const v = JSON.parse(localStorage.getItem(FIB_DEFAULT_KEY) || 'null');
      if (Array.isArray(v) && v.length && v.every((n) => typeof n === 'number' && isFinite(n))) return v;
    } catch (e) { /* ignore */ }
    return FIB_LEVELS.slice();
  }

  // ------------------------------------------------------------------
  // Geometry helpers
  // ------------------------------------------------------------------
  function px(pt) {
    const x = C.chartApi.timeToX(pt.time);
    const y = C.chartApi.priceToY(pt.price);
    return x === null || y === null ? null : { x: x, y: y };
  }

  /** perpendicular offset vector from line a→b to point c (px space) —
      the channel's second edge passes through the third anchor */
  function lineOffset(a, b, c) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = ((c.x - a.x) * dx + (c.y - a.y) * dy) / len2;
    return { x: c.x - (a.x + t * dx), y: c.y - (a.y + t * dy) };
  }
  /** ray-marched inside test for a convex/concave polygon (px space) */
  function pointInPoly(poly, p) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
      if (((yi > p.y) !== (yj > p.y)) &&
          (p.x < (xj - xi) * (p.y - yi) / (yj - yi + 1e-9) + xi)) inside = !inside;
    }
    return inside;
  }
  /** extend a→m far enough to leave the visible pane (t multiplies the
      a→m vector; used by the pitchfork median + prongs) */
  function extendToEdge(a, m, paneW) {
    const dx = m.x - a.x, dy = m.y - a.y;
    let t = 1.6;
    if (dx > 1) t = Math.max(t, (paneW + 40 - a.x) / dx);
    else if (dx < -1) t = Math.max(t, (-40 - a.x) / dx);
    return { x: a.x + dx * t, y: a.y + dy * t };
  }
  function distToSegment(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = a.x + t * dx, cy = a.y + t * dy;
    return Math.hypot(p.x - cx, p.y - cy);
  }

  function dpr() { return window.devicePixelRatio || 1; }

  function hexToRgba(hex, a) {
    let h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h, 16);
    if (!Number.isFinite(n)) return hex;
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function roundRectPath(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function resizeCanvas() {
    const r = host.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * dpr()));
    canvas.height = Math.max(1, Math.round(r.height * dpr()));
    canvas.style.width = r.width + 'px';
    canvas.style.height = r.height + 'px';
    markDirty();
  }
  new ResizeObserver(resizeCanvas).observe(host);

  // ------------------------------------------------------------------
  // Event helpers (capture phase so we can pre-empt chart panning)
  // ------------------------------------------------------------------
  function relPos(e) {
    const r = host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // keep a drag alive when the pointer leaves the host (fast sweeps,
  // finger slides off the pane) — capture routes every later event of
  // the gesture here, even outside the window
  function capturePointer(e) {
    try { if (host.setPointerCapture) host.setPointerCapture(e.pointerId); } catch (err) { /* already up */ }
  }
  function releasePointer(e) {
    try { if (host.releasePointerCapture) host.releasePointerCapture(e.pointerId); } catch (err) { /* not captured */ }
  }

  /** anchor under a raw pane pixel — clamps into the pane from every
   *  side (with pointer capture a fast drag keeps streaming events from
   *  OUTSIDE the window; an unclamped negative x extrapolated the
   *  drawing into the far past instead of pinning it to the edge) */
  function anchorAtPx(x, y) {
    if (C.chartApi.paneWidth) x = Math.max(0, Math.min(x, C.chartApi.paneWidth()));
    if (C.chartApi.paneHeight) y = Math.max(0, Math.min(y, C.chartApi.paneHeight()));
    const time = C.chartApi.xToTime(x);
    const price = C.chartApi.yToPrice(y);
    if (time === null || price === null || !Number.isFinite(price)) return null;
    return { time: time, price: price };
  }

  function anchorFromEvent(e) {
    const p = relPos(e);
    return anchorAtPx(p.x, p.y);
  }

  /** null when the point sits over the right price scale or the bottom
   *  time scale. Drawings are only grabbable inside the chart pane —
   *  an invisible extension passing under a scale must never steal the
   *  drag, otherwise axis zoom (scale) drags would move the drawing. */
  function inPane(p) {
    const pw = C.chartApi.paneWidth ? C.chartApi.paneWidth() : Infinity;
    const ph = C.chartApi.paneHeight ? C.chartApi.paneHeight() : Infinity;
    if (p.x < 0 || p.y < 0 || p.x > pw || p.y > ph) return null;
    return p;
  }

  function hitTest(p) {
    if (allHidden) return null;   // v59.4 — hidden drawings are not grabbable
    for (let i = drawings.length - 1; i >= 0; i--) {
      const d = drawings[i];
      const pts = d.points.map(px);
      if (pts.some((q) => q === null)) continue;
      if (d.type === 'trendline') {
        if (distToSegment(p, pts[0], pts[1]) < HIT_LINE) return d;
      } else if (d.type === 'arrow') {
        if (distToSegment(p, pts[0], pts[1]) < HIT_LINE) return d;
      } else if (d.type === 'hline') {
        if (Math.abs(p.y - pts[0].y) < HIT_AXIS) return d;
      } else if (d.type === 'vline') {
        if (Math.abs(p.x - pts[0].x) < HIT_AXIS) return d;
      } else if (d.type === 'channel') {
        const off = lineOffset(pts[0], pts[1], pts[2]);
        const poly = [pts[0], pts[1],
          { x: pts[1].x + off.x, y: pts[1].y + off.y },
          { x: pts[0].x + off.x, y: pts[0].y + off.y }];
        if (pointInPoly(poly, p)) return d;
        if (distToSegment(p, pts[0], pts[1]) < HIT_LINE) return d;
        if (distToSegment(p, poly[3], poly[2]) < HIT_LINE) return d;
      } else if (d.type === 'triangle') {
        if (pointInPoly(pts, p)) return d;
        for (let k = 0; k < 3; k++) {
          if (distToSegment(p, pts[k], pts[(k + 1) % 3]) < HIT_LINE) return d;
        }
      } else if (d.type === 'ellipse') {
        const cx = (pts[0].x + pts[1].x) / 2, cy = (pts[0].y + pts[1].y) / 2;
        const rx = Math.abs(pts[1].x - pts[0].x) / 2, ry = Math.abs(pts[1].y - pts[0].y) / 2;
        if (rx > 0 && ry > 0) {
          const q = ((p.x - cx) / rx) ** 2 + ((p.y - cy) / ry) ** 2;
          if (q <= 1.15) return d;   // border first, inside accepted
        }
      } else if (d.type === 'path') {
        for (let k = 0; k < pts.length - 1; k++) {
          if (distToSegment(p, pts[k], pts[k + 1]) < HIT_LINE) return d;
        }
      } else if (d.type === 'pitchfork') {
        const pw = C.chartApi.paneWidth ? C.chartApi.paneWidth() : 2000;
        const M = { x: (pts[1].x + pts[2].x) / 2, y: (pts[1].y + pts[2].y) / 2 };
        const ext = extendToEdge(pts[0], M, pw);
        if (distToSegment(p, pts[0], ext) < HIT_LINE) return d;
        const e1 = extendToEdge(pts[1], ext, pw);
        const e2 = extendToEdge(pts[2], ext, pw);
        if (distToSegment(p, pts[1], e1) < HIT_LINE) return d;
        if (distToSegment(p, pts[2], e2) < HIT_LINE) return d;
        if (pointInPoly([pts[1], e1, e2, pts[2]], p)) return d;
      } else if (d.type === 'ray') {
        if (Math.abs(p.y - pts[0].y) < HIT_AXIS && p.x >= pts[0].x - HIT_AXIS) return d;
      } else if (d.type === 'rect') {
        const x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x);
        const y0 = Math.min(pts[0].y, pts[1].y), y1 = Math.max(pts[0].y, pts[1].y);
        if (p.x >= x0 - 4 && p.x <= x1 + 4 && p.y >= y0 - 4 && p.y <= y1 + 4) {
          // prefer border hit but accept inside
          return d;
        }
      } else if (d.type === 'measure' || d.type === 'long' || d.type === 'short') {
        const x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x);
        let y0, y1;
        if (d.type === 'measure') {
          y0 = Math.min(pts[0].y, pts[1].y); y1 = Math.max(pts[0].y, pts[1].y);
        } else {
          const ty = C.chartApi.priceToY(d.target == null ? d.points[0].price : d.target);
          if (ty === null) continue;
          y0 = Math.min(pts[0].y, pts[1].y, ty); y1 = Math.max(pts[0].y, pts[1].y, ty);
        }
        if (p.x >= x0 - 4 && p.x <= x1 + 4 && p.y >= y0 - 4 && p.y <= y1 + 4) return d;
      } else if (d.type === 'fib') {
        // levels only grab inside the drawn x-range — they render that
        // way too, so an invisible extension must never catch clicks
        const fx0 = Math.min(pts[0].x, pts[1].x) - HIT_AXIS;
        const fx1 = Math.max(pts[0].x, pts[1].x) + HIT_AXIS;
        for (const f of (d.levels && d.levels.length ? d.levels : defaultLevels())) {
          const price = d.points[1].price + f * (d.points[0].price - d.points[1].price);
          const y = C.chartApi.priceToY(price);
          if (y !== null && Math.abs(p.y - y) < HIT_AXIS && p.x >= fx0 && p.x <= fx1) return d;
        }
        if (distToSegment(p, pts[0], pts[1]) < HIT_LINE) return d;
      } else if (d.type === 'text' || d.type === 'textbox') {
        const box = textBoxes.get(d.id);
        const TPAD = COARSE ? 8 : 4; // fatter grab margin for fingers
        if (box && p.x >= box.x - TPAD && p.x <= box.x + box.w + TPAD && p.y >= box.y - TPAD && p.y <= box.y + box.h + TPAD) return d;
      }
    }
    return null;
  }

  // ------------------------------------------------------------------
  // Resize handles — per-type grip points for reshaping a drawing
  // ------------------------------------------------------------------
  function getHandles(d) {
    const pts = d.points.map(px);
    if (pts.some((p) => p === null)) return [];
    const H = [];
    if (d.type === 'trendline' || d.type === 'fib') {
      H.push({ key: 'p0', idx: 0, x: pts[0].x, y: pts[0].y, cursor: 'pointer' });
      H.push({ key: 'p1', idx: 1, x: pts[1].x, y: pts[1].y, cursor: 'pointer' });
    } else if (d.type === 'arrow') {
      H.push({ key: 'p0', idx: 0, x: pts[0].x, y: pts[0].y, cursor: 'pointer' });
      H.push({ key: 'p1', idx: 1, x: pts[1].x, y: pts[1].y, cursor: 'pointer' });
    } else if (d.type === 'hline') {
      H.push({ key: 'p0', idx: 0, x: pts[0].x, y: pts[0].y, cursor: 'ns-resize' });
    } else if (d.type === 'vline') {
      H.push({ key: 'p0', idx: 0, x: pts[0].x, y: pts[0].y, cursor: 'ew-resize' });
    } else if (d.type === 'channel' || d.type === 'pitchfork') {
      for (let k = 0; k < 3; k++) H.push({ key: 'p' + k, idx: k, x: pts[k].x, y: pts[k].y, cursor: 'pointer' });
    } else if (d.type === 'triangle' || d.type === 'path') {
      for (let k = 0; k < pts.length; k++) H.push({ key: 'p' + k, idx: k, x: pts[k].x, y: pts[k].y, cursor: 'pointer' });
    } else if (d.type === 'measure') {
      H.push({ key: 'p0', idx: 0, x: pts[0].x, y: pts[0].y, cursor: 'pointer' });
      H.push({ key: 'p1', idx: 1, x: pts[1].x, y: pts[1].y, cursor: 'pointer' });
    } else if (d.type === 'long' || d.type === 'short') {
      const ty = C.chartApi.priceToY(d.target == null ? d.points[0].price : d.target);
      H.push({ key: 'p0', idx: 0, x: pts[0].x, y: pts[0].y, cursor: 'pointer' });
      H.push({ key: 'p1', idx: 1, x: pts[1].x, y: pts[1].y, cursor: 'pointer' });
      if (ty !== null) H.push({ key: 'tgt', x: pts[1].x, y: ty, cursor: 'ns-resize' });
    } else if (d.type === 'rect' || d.type === 'ellipse') {
      const x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x);
      const y0 = Math.min(pts[0].y, pts[1].y), y1 = Math.max(pts[0].y, pts[1].y);
      H.push({ key: 'tl', x: x0, y: y0, cursor: 'nwse-resize', fixed: { x: x1, y: y1 } });
      H.push({ key: 'tr', x: x1, y: y0, cursor: 'nesw-resize', fixed: { x: x0, y: y1 } });
      H.push({ key: 'bl', x: x0, y: y1, cursor: 'nesw-resize', fixed: { x: x1, y: y0 } });
      H.push({ key: 'br', x: x1, y: y1, cursor: 'nwse-resize', fixed: { x: x0, y: y0 } });
    }
    return H;
  }

  function handleAt(d, p) {
    let best = null, bestD = HANDLE_R;
    for (const h of getHandles(d)) {
      const dist = Math.hypot(p.x - h.x, p.y - h.y);
      if (dist <= bestD) { best = h; bestD = dist; }
    }
    return best;
  }

  // ------------------------------------------------------------------
  // Pointer handling (capture on the chart host)
  // ------------------------------------------------------------------
  host.addEventListener('pointerdown', (e) => {
    lastPointerType = e.pointerType || 'mouse';
    if (!e.isPrimary) return; // ignore extra fingers (multi-touch pinch etc.)
    if (e.button !== 0) return;
    const tool = C.state.tool;

    if (tool === 'cursor') {
      const p = relPos(e);

      // axis strips (right price scale / bottom time scale) belong to the
      // chart — dragging there must scale the axis, never move a drawing
      if (!inPane(p)) return;

      if (!locked) {
        // 1) resize handles of the current selection win over everything
        const sel = drawings.find((x) => x.id === selectedId);
        if (sel) {
          const h = handleAt(sel, p);
          if (h) {
            e.stopPropagation();
            e.preventDefault();
            host.style.touchAction = 'none'; // hold the gesture for the drag
            // rect resize: anchor the OPPOSITE corner once as time+price
            // (pixel re-conversion every move let the fixed corner drift)
            let fixed = null;
            if (h.fixed) {
              const ft = C.chartApi.xToTime(h.fixed.x);
              const fp = C.chartApi.yToPrice(h.fixed.y);
              if (ft !== null && fp !== null && Number.isFinite(fp)) fixed = { time: ft, price: fp };
            }
            capturePointer(e);
            drag = {
              mode: 'resize',
              id: sel.id,
              idx: h.idx !== undefined ? h.idx : -1,
              key: h.key || '',
              fixed: fixed,
            };
            return;
          }
        }

        // 2) hit body → select + start a move drag
        const hit = hitTest(p);
        if (hit) {
          e.stopPropagation();
          e.preventDefault();
          host.style.touchAction = 'none'; // hold the gesture for the drag
          const anchor = anchorFromEvent(e);
          if (!anchor) return;      // pointer over a dead zone — never grab
          selectedId = hit.id;
          posPanelDismissed = null;   // v60.6 — a fresh click re-opens the position editor
          syncToolbar();
          capturePointer(e);
          drag = {
            mode: 'move',
            id: hit.id,
            // pixel anchor + start points: the delta is re-derived from
            // pixels through the LIVE coordinate mapping on every move,
            // so an axis auto-rescale (live candles) mid-drag can never
            // drift the shape away from the pointer
            startX: p.x,
            startY: p.y,
            startPoints: hit.points.map((q) => ({ time: q.time, price: q.price })),
          };
          markDirty();
        } else {
          if (selectedId) { selectedId = null; syncToolbar(); markDirty(); }
        }
        return;
      }

      // locked — tap-to-select only: never start a move/resize and never
      // block the chart's own pan / zoom gesture
      const hit = hitTest(p);
      if (hit) {
        if (selectedId !== hit.id) { selectedId = hit.id; syncToolbar(); markDirty(); }
      } else if (selectedId) {
        selectedId = null; syncToolbar(); markDirty();
      }
      return;
    }

    // v54.3 — armed label stamp: every pane click drops a text drawing
    // carrying the label's text + color. Works while drawings are locked
    // too (the lock freezes POSITIONS of existing drawings; adding a new
    // stamp is not a move). Esc or the cursor tool stops stamping.
    // v57.1 — a click that lands over the scales / before data loads used
    // to vanish silently (read as "the stamps are broken"): say so.
    if (tool === 'labels' && armedLabel) {
      // v57.1 — inPane guard: a click over the price/time scales must not
      // clamp-stamp at the pane edge (the scales belong to the chart's
      // axis gestures, exactly like the cursor branch below). Off-pane or
      // dataless clicks now say so instead of vanishing.
      const inP = inPane(relPos(e));
      const anchor = (inP && C.chartApi.bars.length) ? anchorFromEvent(e) : null;
      if (!anchor) {
        stampNag(!inP
          ? 'Click inside the chart pane to stamp "' + armedLabel.n + '"'
          : 'Waiting for data — try again in a moment');
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      host.style.touchAction = 'none';
      placeLabelStamp(anchor);
      return;
    }

    // drawing tools — take over the gesture
    if (locked) {
      host.style.touchAction = '';  // let the chart pan instead
      toast('Drawings are locked — click the lock button to edit');
      return;
    }
    if (!C.chartApi.bars.length) return;
    const p = relPos(e);
    const anchor = anchorFromEvent(e);
    if (!anchor) return;
    e.stopPropagation();
    e.preventDefault();
    host.style.touchAction = 'none'; // no chart pan / rubber-band while drawing

    if (tool === 'ray') {
      commit({ id: uid(), type: 'ray', points: [anchor] });
      return;
    }
    if (tool === 'hline' || tool === 'vline') {
      commit({ id: uid(), type: tool, points: [anchor] });
      return;
    }
    if (tool === 'text' || tool === 'textbox') {
      openTextEditor(tool, anchor, e);
      return;
    }
    // multi-click tools — one anchor per click; the trailing point is a
    // live preview that follows the pointer until it is placed by the
    // next click (or, for the polyline, by double-click / Enter)
    const need = DRAFT_NEED[tool] !== undefined ? DRAFT_NEED[tool] : 2;
    if (!draft) {
      draft = { type: tool, points: [anchor, Object.assign({}, anchor)] };
      draftGesture = { x: p.x, y: p.y, moved: false, drew: false };
      capturePointer(e);   // press-drag-release keeps tracking off-pane too
    } else {
      // polyline finishers — a touch tap never produces dblclick here
      // (the touch-stream blocker preventDefaults it) and phones have no
      // Enter key, so without these an open path draft could NEVER be
      // finished on mobile:
      //   1) the floating Done chip rendered beside the last anchor
      //   2) tapping the last placed anchor again (TradingView mobile)
      if (need < 0) {
        if (doneBox &&
            p.x >= doneBox.x - 8 && p.x <= doneBox.x + doneBox.w + 8 &&
            p.y >= doneBox.y - 8 && p.y <= doneBox.y + doneBox.h + 8) {
          finishPath();
          return;
        }
        if (draft.points.length >= 3) {
          const la = px(draft.points[draft.points.length - 2]);
          if (la && Math.hypot(p.x - la.x, p.y - la.y) <= (COARSE ? 26 : 10)) {
            finishPath();
            return;
          }
        }
      }
      draft.points[draft.points.length - 1] = anchor;   // preview → anchor
      if (need > 0 && draft.points.length >= need) {
        commitDraft(draft.type, draft.points);
        draft = null;
        draftGesture = null;
      } else {
        draft.points.push(Object.assign({}, anchor));   // next preview
        if (need < 0 && draft.points.length > 17) finishPath();
      }
    }
    markDirty();
  }, true);

  host.addEventListener('pointermove', (e) => {
    if ((drag || draft) && !e.isPrimary) return; // ignore extra fingers
    const tool = C.state.tool;
    const p = relPos(e);

    if (drag && drag.mode === 'resize') {
      e.stopPropagation();
      e.preventDefault();
      const anchor = anchorFromEvent(e);
      if (!anchor) return;
      const d = drawings.find((x) => x.id === drag.id);
      if (!d) return;
      if (!drag.undoArmed) { pushUndo(); drag.undoArmed = true; }   // pre-gesture state
      if ((d.type === 'rect' || d.type === 'ellipse') && drag.fixed) {
        // rebuild both corners: moving corner follows the pointer,
        // opposite corner (anchored as time+price at grab time) stays put
        d.points = [{ time: anchor.time, price: anchor.price },
                    { time: drag.fixed.time, price: drag.fixed.price }];
      } else if (drag.key === 'tgt') {
        d.target = anchor.price;
      } else if (drag.idx >= 0) {
        d.points[drag.idx] = anchor;
      }
      persist();
      return;
    }

    if (drag) {
      e.stopPropagation();
      e.preventDefault();
      const d = drawings.find((x) => x.id === drag.id);
      if (!d) return;
      // delta from PIXELS through the LIVE mapping, start vs now: the
      // float-exact xToTime (chart.js) tracks the pointer 1:1 — the old
      // bar-quantized anchor made small drags jump whole bars and lurch
      // off the left edge — and evaluating both anchors through the
      // current mapping cancels any axis rescale that happens mid-drag
      const a0 = anchorAtPx(drag.startX, drag.startY);
      const a1 = anchorFromEvent(e);
      if (!a0 || !a1) return;
      if (!drag.undoArmed) { pushUndo(); drag.undoArmed = true; }   // pre-gesture state
      const dt = a1.time - a0.time;
      const dp = a1.price - a0.price;
      d.points = drag.startPoints.map((q) => ({ time: q.time + dt, price: q.price + dp }));
      persist();
      return;
    }

    if (tool === 'cursor') {
      // over the scales → chart crosshair, never drawing cursors
      if (!inPane(p)) {
        if (hoverId) { hoverId = null; markDirty(); }
        if (host.style.cursor) host.style.cursor = '';
        return;
      }
      if (locked) {
        // no move / resize cursors while locked; keep the hover highlight
        const hit = hitTest(p);
        const newHover = hit ? hit.id : null;
        if (newHover !== hoverId) { hoverId = newHover; markDirty(); }
        if (host.style.cursor) host.style.cursor = '';
        return;
      }
      // handle hover → resize cursors, body hover → move cursor
      const sel = drawings.find((x) => x.id === selectedId);
      const h = sel ? handleAt(sel, p) : null;
      if (h) {
        host.style.cursor = h.cursor;
        if (hoverId !== sel.id) { hoverId = sel.id; markDirty(); }
        return;
      }
      const hit = hitTest(p);
      const newHover = hit ? hit.id : null;
      if (newHover !== hoverId) { hoverId = newHover; markDirty(); }
      host.style.cursor = hit ? 'move' : '';
      return;
    }

    if (draft) {
      const anchor = anchorFromEvent(e);
      // the LAST point is the live preview — for two-click tools that is
      // points[1], for multi-point shapes (channel / pitchfork / triangle /
      // polyline) it is the trailing anchor that follows the pointer
      if (anchor) {
        // path + pressed finger/pen → FREEHAND capture: sample vertices
        // along the stroke instead of only stretching a rubber band.
        // Drag-to-draw is what "drawing a path" means on a phone (taps
        // keep working between strokes); the mouse keeps its desktop
        // click-per-vertex flow untouched.
        if (draft.type === 'path' && draftGesture &&
            (lastPointerType === 'touch' || lastPointerType === 'pen')) {
          const la = px(draft.points[draft.points.length - 2]);
          if (!la || Math.hypot(p.x - la.x, p.y - la.y) >= (COARSE ? 12 : 8)) {
            draft.points[draft.points.length - 1] = anchor;   // place it
            draft.points.push(Object.assign({}, anchor));     // next preview
            draftGesture.drew = true;
            if (draft.points.length > 160) finishPath();      // safety cap
          } else {
            draft.points[draft.points.length - 1] = anchor;   // too close — track
          }
        } else {
          draft.points[draft.points.length - 1] = anchor;
        }
        markDirty();
      }
      if (draftGesture && Math.hypot(p.x - draftGesture.x, p.y - draftGesture.y) > 8) {
        draftGesture.moved = true;
      }
    }
  }, true);

  host.addEventListener('pointerup', (e) => {
    if ((drag || draft) && !e.isPrimary) return; // ignore extra fingers
    if (drag) {
      drag = null;
      persist();
    } else if (draft && draftGesture && draftGesture.moved) {
      // single-gesture draw (touch-friendly): drag out the shape and
      // release to commit — mirrors TradingView mobile behavior.
      const need = DRAFT_NEED[draft.type] !== undefined ? DRAFT_NEED[draft.type] : 2;
      if (need === 2) {
        commitDraft(draft.type, draft.points); draft = null;  // press-drag-release commit — clear the draft so Ctrl+Z/redo and the next draw are not blocked by a leaked draft
      } else if (need < 0 && draft.type === 'path') {
        if (draftGesture.drew) {
          finishPath();              // freehand stroke → the path commits on lift
        } else if (lastPointerType !== 'mouse') {
          // short swipe with no sampled vertex: keep the segment the
          // finger drew — place the trailing preview as a real anchor so
          // the next tap / drag continues the polyline from there
          const a = anchorFromEvent(e);
          if (a) {
            draft.points[draft.points.length - 1] = a;
            draft.points.push(Object.assign({}, a));
            markDirty();
          }
        }
      }
    }
    draftGesture = null;
    releasePointer(e);
    host.style.touchAction = C.state.tool === 'cursor' ? '' : 'none';
  }, true);

  // system gesture took over (notification swipe, app switch, …)
  host.addEventListener('pointercancel', (e) => {
    drag = null;
    draft = null;
    draftGesture = null;
    doneBox = null;
    releasePointer(e);
    host.style.touchAction = C.state.tool === 'cursor' ? '' : 'none';
    markDirty();
  }, true);

  // The chart library pans on the NATIVE touch stream (touchstart /
  // touchmove on its own canvas) — pointer-event stopPropagation can
  // never reach that stream, so on phones every armed tool or drawing
  // drag ALSO panned the chart: shapes drifted a bar-spacing left of the
  // finger while drawing and dragged drawings slid with the pan. Pointer
  // events fire BEFORE touchstart, so the ownership decided below in the
  // pointerdown handler is already known here — once the pointer layer
  // owns the gesture, keep the whole touch stream away from the chart's
  // pan handlers (pointermove keeps flowing — the streams are separate).
  function touchGestureOwned() {
    return !!drag || !!draft || (C.state.tool !== 'cursor' && !locked);
  }
  host.addEventListener('touchstart', (e) => {
    if (!touchGestureOwned()) return;      // empty pane — let the chart pan
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
  }, { capture: true, passive: false });
  host.addEventListener('touchmove', (e) => {
    if (!touchGestureOwned()) return;      // drawing drag moves via pointermove
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
  }, { capture: true, passive: false });
  host.addEventListener('touchend', (e) => {
    if (drag || draft) {                   // never feed the pan momentum
      e.stopPropagation();
      if (e.cancelable) e.preventDefault();
    }
  }, { capture: true, passive: false });

  /* true while the user is typing into any text-entry surface — the
     Delete/Backspace shortcut must never fire from inside the study-code
     <textarea>, the embed-code box, a <select> or contenteditable. */
  function isTypingTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  // double-click a drawing deletes it (handy alternative to select+Del);
  // while a polyline draft is open, double-click FINISHES it instead
  host.addEventListener('dblclick', (e) => {
    const p = relPos(e);
    if (!inPane(p)) return;  // double-click on the time scale resets zoom — never delete
    if (draft && draft.type === 'path') {
      e.stopPropagation();
      finishPath();
      return;
    }
    const hit = hitTest(p);
    // a double-click that finishes a polyline lands exactly on the fresh
    // drawing (its last anchor IS the click point): the same dblclick must
    // never delete what it just completed — ignore the just-committed
    // drawing for a short window after its commit
    if (hit && !(lastCommit && lastCommit.id === hit.id && Date.now() - lastCommit.t < 500)) {
      e.stopPropagation();
      pushUndo();
      drawings = drawings.filter((d) => d.id !== hit.id);
      if (selectedId === hit.id) { selectedId = null; syncToolbar(); }
      persist();
      toast('Drawing deleted');
    }
  }, true);

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey &&
        (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y')) {
      if (isTypingTarget(document.activeElement)) return;  // native text undo there
      e.preventDefault();
      const redo = e.shiftKey ? e.key.toLowerCase() === 'z' : e.key.toLowerCase() === 'y';
      if (redo) doRedo(); else doUndo();
      return;
    }
    if (e.key === 'Enter' && draft && draft.type === 'path') {
      finishPath();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId &&
        document.activeElement !== editorInput &&
        !isTypingTarget(document.activeElement)) {
      pushUndo();
      drawings = drawings.filter((d) => d.id !== selectedId);
      selectedId = null;
      syncToolbar();
      persist();
      toast('Drawing deleted');
    }
    if (e.key === 'Escape') {
      if (document.activeElement === dtInput) { dtInput.blur(); return; }
      /* v60.6 — the position editor is the topmost drawings surface: Esc
         closes it first (selection + tool untouched); a further Esc keeps
         the existing draft-cancel / tool-drop behavior */
      if (!posPanel.hidden) { closePosPanel(true); return; }
      draft = null;
      selectTool('cursor');
      markDirty();
    }
  });

  // ------------------------------------------------------------------
  // Text editor
  // ------------------------------------------------------------------
  function openTextEditor(type, anchor, e) {
    pendingText = { type: type, point: anchor };
    const r = area.getBoundingClientRect();
    const p = relPos(e);
    editor.hidden = false;
    editor.style.left = Math.min(Math.max(8, p.x + 12),
      (C.chartApi.paneWidth ? C.chartApi.paneWidth() : r.width) - 260) + 'px';
    const phEdit = Math.max(8, (C.chartApi.paneHeight ? C.chartApi.paneHeight() : r.height) - 44);
    editor.style.top = Math.min(Math.max(8, p.y - 20), phEdit) + 'px';
    editorInput.value = '';
    setTimeout(() => editorInput.focus(), 0);
  }

  /* v54.2 — the text editor is a MULTILINE textarea now: Enter inserts a
     newline, Ctrl/Cmd+Enter (or blur) saves, Escape cancels. Keys typed
     here never leak into the chart's shortcuts. */
  function commitTextEditor() {
    const text = editorInput.value.replace(/^\s+|\s+$/g, '').slice(0, 2000);
    editor.hidden = true;
    if (text && pendingText) {
      commit({ id: uid(), type: pendingText.type, points: [pendingText.point], text: text });
    }
    pendingText = null;
  }
  editorInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      commitTextEditor();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      editor.hidden = true;
      pendingText = null;
    }
    // plain Enter → default newline behavior inside the textarea
  });
  editorInput.addEventListener('blur', () => {
    // commit on blur too (if there is text)
    if (!editor.hidden && editorInput.value.trim() && pendingText) commitTextEditor();
    editor.hidden = true;
    pendingText = null;
  });

  // ------------------------------------------------------------------
  // CRUD
  // ------------------------------------------------------------------
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /** finalize a two-point drawing — position tools get a 1:1 target,
   *  fibs get the saved default level set */
  function commitDraft(type, pts) {
    const extra = {};
    if (type === 'long' || type === 'short') {
      extra.target = pts[0].price + (pts[0].price - pts[1].price);
    }
    if (type === 'fib') extra.levels = defaultLevels().slice();
    commit(Object.assign({ id: uid(), type: type, points: pts }, extra));
  }

  /** finish a polyline draft — drop the trailing preview, squeeze out
   *  duplicate end points, commit when at least 2 real anchors remain */
  function finishPath() {
    if (!draft || draft.type !== 'path') return;
    const pts = draft.points.slice(0, -1);
    while (pts.length >= 2 &&
           Math.abs(pts[pts.length - 1].time - pts[pts.length - 2].time) < 1e-9 &&
           Math.abs(pts[pts.length - 1].price - pts[pts.length - 2].price) < 1e-12) {
      pts.pop();
    }
    draft = null;
    draftGesture = null;
    doneBox = null;
    if (pts.length >= 2) {
      commitDraft('path', pts);
      toast(COARSE || lastPointerType === 'touch'
        ? 'Polyline added — tap Done or the last point to finish next time'
        : 'Polyline added — double-click or press Enter to finish next time');
    }
    markDirty();
  }

  function commit(d) {
    applyTpl(d);              // v54.2 — tool template: saved default style for NEW drawings
    pushUndo();
    drawings.push(d);
    lastCommit = { id: d.id, t: Date.now() };   // see the dblclick guard below
    selectedId = d.id;
    syncToolbar();
    persist();
    /* v60.6 — ONE draw and the tool drops, desktop included: "make it like
       mobile — no need to press Esc". Every completed drawing returns the
       chart to the cursor: selectTool re-syncs the .tool-btn[data-tool]
       active states (side toolbar AND the draw-hub clones), resets the
       crosshair and clears any draft; the new drawing stays selected so
       its properties toolbar / position editor opens right away. Shape
       by shape: two-click tools commit on the 2nd click or on press-drag
       release, multi-click shapes (channel / pitchfork / triangle) only
       reach here on their FINAL click — never mid-gesture; path drops
       when dblclick / Enter / the Done chip finishes it; text / textbox
       drop when the inline editor closes with text. Commits that did not
       come from an armed drawing tool (cursor quick-add via addAt) and
       cancels (Esc mid-draft — no commit at all) keep today's behavior,
       and this stays SILENT on purpose: the toolbar button de-highlighting
       is the cue. */
    if (C.state.tool && C.state.tool !== 'cursor' && C.state.tool !== 'labels') {
      selectTool('cursor');
    }
  }

  /* v54.3 — one click of an armed label drops a text drawing with the
   * label's text, color and size. NOT commit() on purpose: the text tool's
   * saved style template must not override the label's own style, the
   * stamp stays armed for repeat stamping (no touch auto-drop), and the
   * new stamp is not auto-selected (the properties toolbar would pop up
   * on every stamp). Undo covers it via pushUndo(); persist() emits
   * drawings-changed so cloud sync + live share pick the stamp up. */
  function placeLabelStamp(anchor) {
    pushUndo();
    drawings.push({
      id: uid(),
      type: 'text',
      points: [anchor],
      text: armedLabel.n,
      size: armedLabel.s || 'm',
      color: labelColor || armedLabel.c,
    });
    persist();
    markDirty();
    if (!placeLabelStamp.nagged) {
      placeLabelStamp.nagged = true;
      toast('Label stamped — Esc stops; select it to restyle like any text note');
    }
  }
  let stampNagAt = 0;         // v57.1 — throttle for the off-pane stamp hint
  function stampNag(msg) {
    const now = Date.now();
    if (now - stampNagAt < 1500) return;
    stampNagAt = now;
    toast(msg);
  }

  function clearAll() {
    if (!drawings.length) { toast('No drawings to delete'); return; }
    /* v60.6 — audit fix: "Delete all" wiped every drawing on the symbol
       with a single click. Ask first — Ctrl+Z still covers it, but a
       surprise 40-shape wipe deserves a confirmation. Zero drawings keeps
       today's silent "No drawings to delete" toast. pushUndo moved AFTER
       the dialog so cancelling never pollutes the undo stack. */
    const n = drawings.length;
    if (!window.confirm('Delete all ' + n + ' drawings? This cannot be undone.')) return;
    pushUndo();
    /* v60.7 — tell cloud.js these ids were deleted ON PURPOSE: a whole-store
       disappearance is exactly the pattern the sync's mass-loss rail refuses
       to tombstone, but a confirmed "Delete all" must propagate everywhere.
       Same prefix rule cloud.js uses (dark path kept for parity). */
    try {
      const DARKP = location.pathname.split('/').indexOf('dark') > -1;
      localStorage.setItem((DARKP ? 'corexdark' : 'corex') + '_cloud_massdel_v1',
        JSON.stringify({ at: Date.now(), ids: drawings.map((d) => d.id) }));
    } catch (e) { /* private mode — the diff still handles small sets */ }
    drawings = [];
    selectedId = null;
    syncToolbar();
    persist();
    toast(`Deleted ${n} drawing${n > 1 ? 's' : ''}`);
  }
  document.getElementById('delete-all-drawings').addEventListener('click', clearAll);

  function selectTool(tool) {
    C.state.tool = tool;
    if (tool !== 'labels') armedLabel = null;   // v54.3 — leaving stamp mode
    document.querySelectorAll('.tool-btn[data-tool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === tool);
    });
    syncLabelsBtn();
    host.style.cursor = tool === 'cursor' ? '' : 'crosshair';
    host.style.touchAction = tool === 'cursor' ? '' : 'none';
    draft = null;
    draftGesture = null;
    doneBox = null;
    syncToolbar();
    markDirty();
  }
  document.querySelectorAll('.tool-btn[data-tool]').forEach((b) => {
    b.addEventListener('click', () => selectTool(b.dataset.tool));
  });

  // ------------------------------------------------------------------
  // Drawings lock — one button freezes every drawing so drags can no
  // longer move or resize them; click again to unlock and edit
  // ------------------------------------------------------------------
  const lockBtn = document.getElementById('drawings-lock');
  const LOCK_ICON_ON = '<svg viewBox="0 0 24 24" width="17" height="17"><rect x="5" y="11" width="14" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 11V7.5a3.5 3.5 0 017 0V11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 14.5v2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  const LOCK_ICON_OFF = '<svg viewBox="0 0 24 24" width="17" height="17"><rect x="5" y="11" width="14" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 11V7.5a3.5 3.5 0 017 0" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M12 14.5v2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  function syncLockBtn() {
    if (!lockBtn) return;
    lockBtn.innerHTML = locked ? LOCK_ICON_ON : LOCK_ICON_OFF;
    lockBtn.classList.toggle('active', locked);
    lockBtn.setAttribute('aria-pressed', locked ? 'true' : 'false');
    lockBtn.title = locked
      ? 'Drawings locked — click to unlock (move / resize again)'
      : 'Lock drawings — freeze all positions (no move / resize)';
    // v59.9 — the drawing tools hub carries a mirror of the lock button;
    // keep its icon / pressed state in step with the original
    const hubLock = document.querySelector('#draw-hub [data-hub-role="lock"]');
    if (hubLock) {
      hubLock.innerHTML = lockBtn.innerHTML;
      hubLock.classList.toggle('active', locked);
      hubLock.setAttribute('aria-pressed', locked ? 'true' : 'false');
      hubLock.title = lockBtn.title;
    }
  }
  if (lockBtn) {
    lockBtn.addEventListener('click', () => {
      locked = !locked;
      saveLock(locked);
      if (locked && drag) {           // freezing mid-drag → drop the gesture
        drag = null;
        host.style.touchAction = C.state.tool === 'cursor' ? '' : 'none';
      }
      syncLockBtn();
      markDirty();
      toast(locked
        ? 'Drawings locked — positions are fixed'
        : 'Drawings unlocked — drag to move, drag handles to resize');
    });
  }
  locked = loadLock();
  syncLockBtn();

  // ------------------------------------------------------------------
  // v54.3 — Trader labels picker: a toolbar button (before the lock)
  // opening a popover with the built-in structure tags (BOS, CHoCH, FVG,
  // OB, Liquidity, EQH/EQL, Supply/Demand, Premium/Discount, Imbalance)
  // plus the user's own labels. Picking one ARMS a stamp — every chart
  // click then drops a text drawing with that label until Esc/cursor.
  // Markup is injected here (like the properties toolbar) so the 10
  // chart pages stay untouched.
  // ------------------------------------------------------------------
  const labelsBtn = document.createElement('button');
  labelsBtn.type = 'button';
  labelsBtn.id = 'labels-btn';
  labelsBtn.className = 'tool-btn';
  labelsBtn.title = 'Trader labels — BOS, CHoCH, FVG, order blocks + your own (L)';
  labelsBtn.setAttribute('aria-haspopup', 'dialog');
  labelsBtn.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17"><path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L3 13V3h10l7.6 7.6a2 2 0 010 2.8z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="7.6" cy="7.6" r="1.5" fill="currentColor"/></svg>';
  const labelsAnchor = document.getElementById('drawings-lock');
  if (labelsAnchor && labelsAnchor.parentNode) labelsAnchor.parentNode.insertBefore(labelsBtn, labelsAnchor);

  const labelsPick = document.createElement('div');
  labelsPick.id = 'labels-pick';
  labelsPick.hidden = true;
  labelsPick.setAttribute('role', 'dialog');
  labelsPick.setAttribute('aria-label', 'Trader labels');
  document.body.appendChild(labelsPick);

  const labelsStyle = document.createElement('style');
  labelsStyle.textContent =
    '#labels-pick{position:fixed;z-index:74;width:256px;padding:12px 12px 10px;background:var(--panel,#fff);' +
    'border:1px solid var(--border);border-radius:14px;box-shadow:0 12px 36px rgba(0,0,0,.25);font-size:12px;color:var(--text)}' +
    '#labels-pick .lp-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}' +
    '#labels-pick .lp-title{font-weight:700;font-size:12.5px}' +
    '#labels-pick .lp-hint{font-size:10px;color:var(--text-2)}' +
    '#labels-pick .lp-sw{display:flex;gap:5px;flex-wrap:wrap;margin:9px 0 4px}' +
    '#labels-pick .lp-c{width:19px;height:19px;border-radius:50%;border:1px solid var(--border);cursor:pointer;padding:0;font-size:9.5px;font-weight:800;line-height:1;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.5)}' +
    '#labels-pick .lp-c.on{outline:2px solid var(--text);outline-offset:1.5px}' +
    '#labels-pick .lp-sec{margin:9px 0 6px;font-size:10px;letter-spacing:.09em;text-transform:uppercase;color:var(--text-2);font-weight:700}' +
    '#labels-pick .lp-chips{display:flex;flex-wrap:wrap;gap:5px}' +
    '#labels-pick .lp-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 8px;border-radius:8px;border:1px solid var(--border);background:transparent;color:var(--text);font-size:11.5px;font-weight:600;cursor:pointer}' +
    '#labels-pick .lp-chip:hover{border-color:var(--accent)}' +
    '#labels-pick .lp-chip.on{border-color:var(--accent);background:var(--chip)}' +
    '#labels-pick .lp-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto}' +
    '#labels-pick .lp-x{margin-left:2px;color:var(--text-2);font-size:12px;line-height:1;padding:0 1px}' +
    '#labels-pick .lp-x:hover{color:#e2564a}' +
    '#labels-pick .lp-empty{font-size:10.5px;color:var(--text-2);padding:2px 0}' +
    '#labels-pick .lp-add{display:flex;gap:6px;margin-top:9px}' +
    '#labels-pick .lp-add input{flex:1;min-width:0;padding:6px 8px;border:1px solid var(--border);border-radius:8px;background:transparent;color:var(--text);font-size:12px}' +
    '#labels-pick .lp-add button{padding:6px 11px;border:1px solid var(--border);border-radius:8px;background:transparent;color:var(--text);font-size:11.5px;font-weight:700;cursor:pointer}' +
    '#labels-pick .lp-add button:hover{border-color:var(--accent);color:var(--accent)}' +
    '#labels-pick .lp-note{margin:9px 0 0;font-size:10.5px;color:var(--text-2);line-height:1.5}' +
    '#labels-pick .lp-ebtn{margin-left:auto;display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;border-radius:5px;color:var(--text-2);font-size:11.5px;line-height:1;opacity:.75}' +
    '#labels-pick .lp-ebtn:hover{opacity:1;color:var(--accent);background:var(--chip)}' +
    '#labels-pick .lp-restore{display:block;width:100%;margin-top:8px;padding:6px 8px;border:1px dashed var(--border);border-radius:8px;background:transparent;color:var(--text-2);font-size:11px;font-weight:600;cursor:pointer;text-align:center}' +
    '#labels-pick .lp-restore:hover{color:var(--accent);border-color:var(--accent)}' +
    '#labels-pick .lp-frow{display:flex;align-items:center;gap:6px;margin-top:8px}' +
    '#labels-pick .lp-flab{flex:0 0 36px;font-size:9.5px;letter-spacing:.07em;text-transform:uppercase;color:var(--text-2);font-weight:700}' +
    '#labels-pick .lp-name{flex:1;min-width:0;padding:6px 8px;border:1px solid var(--border);border-radius:8px;background:transparent;color:var(--text);font-size:12px}' +
    '#labels-pick .lp-sz{width:27px;height:22px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--text);font-size:10.5px;font-weight:800;cursor:pointer;padding:0}' +
    '#labels-pick .lp-sz.on{outline:2px solid var(--text);outline-offset:1px}' +
    '#labels-pick .lp-acts{display:flex;gap:6px;margin-top:10px}' +
    '#labels-pick .lp-acts button{flex:1;padding:7px 0;border:1px solid var(--border);border-radius:8px;background:transparent;color:var(--text);font-size:11.5px;font-weight:700;cursor:pointer}' +
    '#labels-pick .lp-acts button:hover{border-color:var(--accent);color:var(--accent)}' +
    '#labels-pick .lp-acts .lp-danger:hover{border-color:#e2564a;color:#e2564a}' +
    '#labels-pick .lp-back{display:inline-flex;align-items:center;padding:2px 6px;margin-left:-6px;border:0;background:transparent;color:var(--text-2);font-size:11px;font-weight:700;cursor:pointer}' +
    '#labels-pick .lp-back:hover{color:var(--accent)}' +
    '@media (max-width:640px){#labels-pick{left:50%!important;transform:translateX(-50%);width:min(320px,92vw)}}';
  document.head.appendChild(labelsStyle);

  function syncLabelsBtn() {
    if (!labelsBtn) return;
    labelsBtn.classList.toggle('active', C.state.tool === 'labels');
    // v59.9 — the hub clone of the labels button must light up too (it has
    // no data-tool, so selectTool's blanket .tool-btn sweep skips it)
    const hubLabels = document.querySelector('#draw-hub [data-hub-role="labels"]');
    if (hubLabels) hubLabels.classList.toggle('active', C.state.tool === 'labels');
  }

  function lpEl(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function renderLabelsPick() {
    labelsPick.textContent = '';
    if (labelEdit) { renderLabelEditor(); return; }
    renderLabelList();
  }

  /* v57.1 — the list: session stamp color, the visible built-ins, the
   * personal set, and the restore row when built-ins were deleted. Every
   * chip stamps on click; the pencil opens the template editor. */
  function renderLabelList() {
    const head = lpEl('div', 'lp-head');
    head.appendChild(lpEl('div', 'lp-title', 'Trader labels'));
    head.appendChild(lpEl('div', 'lp-hint', 'click chart to stamp · Esc stops'));
    labelsPick.appendChild(head);

    // session color — "A" = each label keeps its own default color
    const sw = lpEl('div', 'lp-sw');
    const auto = lpEl('button', 'lp-c' + (labelColor ? '' : ' on'), 'A');
    auto.type = 'button';
    auto.title = "Use each label's default color";
    auto.style.background = 'transparent';
    auto.style.color = 'var(--text)';
    auto.style.textShadow = 'none';
    auto.addEventListener('click', (e) => { e.stopPropagation(); labelColor = null; renderLabelsPick(); });
    sw.appendChild(auto);
    for (const c of PALETTE) {
      const b = lpEl('button', 'lp-c' + (labelColor === c ? ' on' : ''));
      b.type = 'button';
      b.style.background = c;
      b.title = 'Stamp color ' + c;
      b.addEventListener('click', (e) => { e.stopPropagation(); labelColor = c; renderLabelsPick(); });
      sw.appendChild(b);
    }
    labelsPick.appendChild(sw);

    const defs = labelDefs();
    const sec1 = lpEl('div', 'lp-sec', 'Trading structure');
    labelsPick.appendChild(sec1);
    const chips1 = lpEl('div', 'lp-chips');
    let builtCount = 0;
    for (const L of defs) {
      if (!L.builtin) continue;
      builtCount++;
      chips1.appendChild(lpChip(L));
    }
    if (!builtCount) chips1.appendChild(lpEl('div', 'lp-empty', 'All built-in labels are hidden — restore them below.'));
    labelsPick.appendChild(chips1);

    const sec2 = lpEl('div', 'lp-sec', 'Your labels');
    labelsPick.appendChild(sec2);
    const chips2 = lpEl('div', 'lp-chips');
    const customs = defs.filter((L) => !L.builtin);
    if (!customs.length) chips2.appendChild(lpEl('div', 'lp-empty', 'No personal labels yet — add them below; they sync with your cloud account.'));
    else for (const L of customs) chips2.appendChild(lpChip(L));
    labelsPick.appendChild(chips2);

    // deleted built-ins — one tap brings the whole set back
    const st = loadLabelStore();
    if (st.hid.length) {
      const rs = lpEl('button', 'lp-restore', 'Restore built-ins (' + st.hid.length + ' hidden)');
      rs.type = 'button';
      rs.title = 'Bring back every deleted built-in label';
      rs.addEventListener('click', (e) => {
        e.stopPropagation();
        const st2 = loadLabelStore();
        st2.hid = [];
        if (!saveLabelStore(st2)) { toast('Could not save — device storage is full'); return; }
        renderLabelsPick();
        toast('Built-in labels restored');
      });
      labelsPick.appendChild(rs);
    }

    const add = lpEl('div', 'lp-add');
    const inp = lpEl('input');
    inp.type = 'text';
    inp.maxLength = 24;
    inp.placeholder = 'New label…';
    inp.spellcheck = false;
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); addCustomLabel(inp); }
      else if (e.key === 'Escape') { e.preventDefault(); labelsPick.hidden = true; }
    });
    const ab = lpEl('button', null, 'Add');
    ab.type = 'button';
    ab.title = 'Save this label to your personal set';
    ab.addEventListener('click', (e) => { e.stopPropagation(); addCustomLabel(inp); });
    add.appendChild(inp);
    add.appendChild(ab);
    labelsPick.appendChild(add);

    labelsPick.appendChild(lpEl('div', 'lp-note',
      'Chip stamps · pencil edits name, color and size · a stamp is a text note — select it to restyle, double-click to remove.'));
  }

  function lpChip(L) {
    const b = lpEl('button', 'lp-chip' + (armedLabel && armedLabel.key === L.key ? ' on' : ''));
    b.type = 'button';
    b.title = 'Stamp "' + L.n + '" on the chart' + (armedLabel && armedLabel.key === L.key ? ' (click again to stop)' : '');
    const dot = lpEl('span', 'lp-dot');
    dot.style.background = labelColor || L.c;
    b.appendChild(dot);
    b.appendChild(lpEl('span', null, L.n));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (armedLabel && armedLabel.key === L.key) {
        selectTool('cursor');
        toast('Label stamping off');
      } else {
        armLabel(L);
      }
      labelsPick.hidden = true;
    });
    const pen = lpEl('span', 'lp-ebtn', '\u270e');
    pen.title = 'Edit "' + L.n + '" — name, default color, size' + (L.builtin ? ' (or hide it)' : ' (or delete it)');
    pen.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      labelEdit = { kind: L.builtin ? 'builtin' : 'custom', key: L.key };
      renderLabelsPick();
    });
    b.appendChild(pen);
    if (!L.builtin) {
      const x = lpEl('span', 'lp-x', '\u00d7');
      x.title = 'Remove "' + L.n + '" from your labels';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const st = loadLabelStore();
        st.custom = st.custom.filter((y) => y.n !== L.key);
        if (!saveLabelStore(st)) { toast('Could not save — device storage is full'); return; }
        if (armedLabel && armedLabel.key === L.key) selectTool('cursor');
        renderLabelsPick();
        toast('Removed "' + L.n + '" from your labels');
      });
      b.appendChild(x);
    }
    return b;
  }

  /* v57.1 — the template editor: rename, default color (Ink = the theme's
   * candle/text color) and default stamp size for ANY label — built-in or
   * personal — plus delete (hide for built-ins, remove for personal). */
  function renderLabelEditor() {
    const ref = labelEdit;
    const defs = labelDefs();
    const L = defs.find((x) => x.key === ref.key && (ref.kind === 'builtin') === x.builtin);
    if (!L) { labelEdit = null; renderLabelList(); return; }

    const head = lpEl('div', 'lp-head');
    const back = lpEl('button', 'lp-back', '\u2039 Back');
    back.type = 'button';
    back.addEventListener('click', (e) => { e.stopPropagation(); labelEdit = null; renderLabelsPick(); });
    head.appendChild(back);
    head.appendChild(lpEl('div', 'lp-title', L.builtin ? 'Edit built-in' : 'Edit label'));
    labelsPick.appendChild(head);

    const form = lpEl('div', 'lp-edit');
    let pickedColor = (L.c === INK) ? 'ink' : L.c;
    let pickedSize = L.s || 'm';

    const rowN = lpEl('div', 'lp-frow');
    rowN.appendChild(lpEl('span', 'lp-flab', 'Name'));
    const nameIn = lpEl('input', 'lp-name');
    nameIn.type = 'text';
    nameIn.maxLength = 24;
    nameIn.value = L.n;
    nameIn.spellcheck = false;
    nameIn.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); saveBtn.click(); }
      else if (e.key === 'Escape') { e.preventDefault(); labelEdit = null; renderLabelsPick(); }
    });
    rowN.appendChild(nameIn);
    form.appendChild(rowN);

    const rowC = lpEl('div', 'lp-frow');
    rowC.appendChild(lpEl('span', 'lp-flab', 'Color'));
    const csw = lpEl('div', 'lp-sw');
    csw.style.margin = '0';
    const ink = lpEl('button', 'lp-c' + (pickedColor === 'ink' ? ' on' : ''), 'A');
    ink.type = 'button';
    ink.title = 'Theme ink — black on light, white on dark (candle text color)';
    ink.style.background = 'transparent';
    ink.style.color = 'var(--text)';
    ink.style.textShadow = 'none';
    ink.addEventListener('click', (e) => {
      e.stopPropagation();
      pickedColor = 'ink';
      csw.querySelectorAll('.lp-c').forEach((x) => x.classList.remove('on'));
      ink.classList.add('on');
    });
    csw.appendChild(ink);
    for (const c of PALETTE) {
      const sb = lpEl('button', 'lp-c' + (pickedColor === c ? ' on' : ''));
      sb.type = 'button';
      sb.style.background = c;
      sb.title = c;
      sb.addEventListener('click', (e) => {
        e.stopPropagation();
        pickedColor = c;
        csw.querySelectorAll('.lp-c').forEach((x) => x.classList.remove('on'));
        sb.classList.add('on');
      });
      csw.appendChild(sb);
    }
    rowC.appendChild(csw);
    form.appendChild(rowC);

    const rowS = lpEl('div', 'lp-frow');
    rowS.appendChild(lpEl('span', 'lp-flab', 'Size'));
    const szw = lpEl('div', 'lp-sw');
    szw.style.margin = '0';
    for (const s of ['s', 'm', 'l', 'xl']) {
      const sb = lpEl('button', 'lp-sz' + (pickedSize === s ? ' on' : ''), s.toUpperCase());
      sb.type = 'button';
      sb.title = 'Stamp text size ' + s;
      sb.addEventListener('click', (e) => {
        e.stopPropagation();
        pickedSize = s;
        szw.querySelectorAll('.lp-sz').forEach((x) => x.classList.remove('on'));
        sb.classList.add('on');
      });
      szw.appendChild(sb);
    }
    rowS.appendChild(szw);
    form.appendChild(rowS);

    const acts = lpEl('div', 'lp-acts');
    const saveBtn = lpEl('button', null, 'Save');
    saveBtn.type = 'button';
    saveBtn.title = 'Save this template — future stamps use it';
    const delBtn = lpEl('button', 'lp-danger', L.builtin ? 'Hide' : 'Delete');
    delBtn.type = 'button';
    delBtn.title = L.builtin
      ? 'Hide "' + L.n + '" from the picker (restorable)'
      : 'Delete "' + L.n + '" from your labels';
    acts.appendChild(saveBtn);
    acts.appendChild(delBtn);
    form.appendChild(acts);
    labelsPick.appendChild(form);

    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const name = nameIn.value.trim().slice(0, 24);
      if (!name) { toast('Give the label a name'); nameIn.focus(); return; }
      if (name.toLowerCase() !== L.n.toLowerCase() && labelNameTaken(name, ref.key)) {
        toast('"' + name + '" is already a label');
        nameIn.select();
        return;
      }
      const st = loadLabelStore();
      if (ref.kind === 'builtin') {
        const rec = {};
        if (name !== ref.key) rec.n = name;
        if (pickedColor !== 'ink') rec.c = pickedColor;
        if (pickedSize !== 'm') rec.s = pickedSize;
        if (Object.keys(rec).length) st.ov[ref.key] = rec;
        else delete st.ov[ref.key];
      } else {
        const ent = st.custom.find((x) => x.n === ref.key);
        if (!ent) { labelEdit = null; renderLabelList(); return; }
        ent.n = name;
        ent.c = pickedColor === 'ink' ? '' : pickedColor;
        ent.s = pickedSize === 'm' ? '' : pickedSize;
      }
      if (!saveLabelStore(st)) { toast('Could not save — device storage is full or private mode is on'); return; }
      // keep a live stamp in sync with its edited template
      if (armedLabel && armedLabel.key === ref.key) {
        const now = labelDefs().find((x) => x.key === ref.key && (ref.kind === 'builtin') === x.builtin);
        if (now) armedLabel = { n: now.n, c: now.c, s: now.s, key: now.key };
        else selectTool('cursor');
      }
      labelEdit = null;
      renderLabelsPick();
      toast('Saved "' + name + '" — stamps use this style now');
    });

    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const st = loadLabelStore();
      if (ref.kind === 'builtin') {
        if (st.hid.indexOf(ref.key) === -1) st.hid.push(ref.key);
        if (!saveLabelStore(st)) { toast('Could not save — device storage is full'); return; }
        if (armedLabel && armedLabel.key === ref.key) selectTool('cursor');
        labelEdit = null;
        renderLabelsPick();
        toast('"' + L.n + '" hidden — Restore built-ins brings it back');
      } else {
        st.custom = st.custom.filter((y) => y.n !== ref.key);
        if (!saveLabelStore(st)) { toast('Could not save — device storage is full'); return; }
        if (armedLabel && armedLabel.key === ref.key) selectTool('cursor');
        labelEdit = null;
        renderLabelsPick();
        toast('Deleted "' + L.n + '"');
      }
    });

    if (!COARSE) setTimeout(() => nameIn.focus(), 0);
  }

  function armLabel(L) {
    draft = null;
    draftGesture = null;
    doneBox = null;
    // { n, c, s, key } set BEFORE selectTool — tool 'labels' keeps it armed
    armedLabel = { n: L.n, c: L.c, s: L.s || 'm', key: L.key };
    selectTool('labels');
    toast('Stamping "' + L.n + '" — click the chart; Esc or the cursor stops');
  }

  function addCustomLabel(inp) {
    const name = (inp.value || '').trim().slice(0, 24);
    if (!name) return;
    if (labelNameTaken(name)) {
      toast('"' + name + '" is already a label');
      inp.select();
      return;
    }
    const st = loadLabelStore();
    if (st.custom.length >= 24) { toast('Personal labels are full (24) — delete one first'); return; }
    st.custom.push({ n: name, c: labelColor || '', s: '' });
    if (!saveLabelStore(st)) { toast('Could not save — device storage is full or private mode is on'); return; }
    inp.value = '';
    renderLabelsPick();
    toast('Saved "' + name + '" — click the chip to stamp it');
  }

  function openLabelsPick() {
    labelEdit = null;                 // a fresh open shows the list
    renderLabelsPick();
    labelsPick.hidden = false;
    const r = labelsBtn.getBoundingClientRect();
    const w = labelsPick.offsetWidth || 256;
    const h = labelsPick.offsetHeight || 300;
    let x = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - w - 10));
    let y = r.bottom + 8;
    if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 8);
    labelsPick.style.left = x + 'px';
    labelsPick.style.top = y + 'px';
    const inp = labelsPick.querySelector('.lp-add input');
    if (inp && !COARSE) setTimeout(() => inp.focus(), 0);
  }

  labelsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (labelsPick.hidden) openLabelsPick();
    else labelsPick.hidden = true;
  });
  labelsPick.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => { labelsPick.hidden = true; });

  document.addEventListener('keydown', (e) => {
    if (isTypingTarget(document.activeElement)) return;
    if ((e.ctrlKey || e.metaKey || e.altKey) && e.key !== 'Escape') return;
    if (e.key === 'Escape' && labelsPick && !labelsPick.hidden) {
      if (labelEdit) { labelEdit = null; renderLabelsPick(); }  // Esc backs out of the editor first
      else labelsPick.hidden = true;
      return;
    }
    if (e.key === 'l' || e.key === 'L') {
      e.preventDefault();
      if (labelsPick.hidden) openLabelsPick();
      else labelsPick.hidden = true;
    }
  });

  // ------------------------------------------------------------------
  // Properties toolbar (floating) — color swatches for every drawing,
  // label text + 3x3 anchor grid for trendline / ray / rect / fib.
  // Created here (not in index.html) so markup stays in one place.
  // ------------------------------------------------------------------
  const toolbar = document.createElement('div');
  toolbar.id = 'draw-toolbar';
  toolbar.className = 'draw-toolbar';
  toolbar.hidden = true;
  /* v59.9 — capsule layout: one row of small ICON TABS (color · label ·
   * style · templates · default · levels) + the delete action at the end.
   * Tapping a tab expands that category's complete options underneath —
   * one section at a time, so the dock stays a slim capsule over the
   * candles instead of stacking every row (the old Templates collapse
   * pattern, generalized to the whole menu). */
  toolbar.innerHTML =
    '<div class="dt-tabs" role="tablist" aria-label="Drawing properties">' +
      '<button type="button" class="dt-tab" data-tab="color" title="Color" aria-expanded="false">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 3.5s6 6.3 6 10.3a6 6 0 11-12 0C6 9.8 12 3.5 12 3.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>' +
      '</button>' +
      '<button type="button" class="dt-tab" data-tab="text" title="Label &amp; position" aria-expanded="false">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L3 13V3h10l7.6 7.6a2 2 0 010 2.8z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="7.6" cy="7.6" r="1.5" fill="currentColor"/></svg>' +
      '</button>' +
      '<button type="button" class="dt-tab" data-tab="style" title="Size &amp; line style" aria-expanded="false">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7.3 12.8L10.4 5h1.7l3.1 7.8M8.6 10.4h4.3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M4.5 18.5h15" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>' +
      '</button>' +
      '<button type="button" class="dt-tab" data-tab="ltpl" title="Label templates" aria-expanded="false">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 3.5h10a1 1 0 011 1V21l-6-4.2L6 21V4.5a1 1 0 011-1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>' +
      '</button>' +
      '<button type="button" class="dt-tab" data-tab="tpl" title="Default style — save / clear" aria-expanded="false">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 3h9l4 4v14H6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 3v4h6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 13h6M9 16.5h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>' +
      '</button>' +
      '<button type="button" class="dt-tab" data-tab="fib" title="Fib levels" aria-expanded="false">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 5h16M4 10h16M4 14h16M4 19h16" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M5 19L19 5" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 2"/></svg>' +
      '</button>' +
      '<button type="button" class="dt-delete" title="Delete drawing">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13M10 11v6M14 11v6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '</button>' +
    '</div>' +
    '<div class="dt-colors" hidden>' +
      '<button type="button" class="dt-swatch dt-auto" data-color="" title="Default color">A</button>' +
      PALETTE.map((c) =>
        '<button type="button" class="dt-swatch" data-color="' + c + '" style="background:' + c + '" title="' + c + '"></button>'
      ).join('') +
    '</div>' +
    '<div class="dt-label-row" hidden>' +
      '<input type="text" class="dt-label-input" maxlength="80" placeholder="Add label…" />' +
      '<div class="dt-grid" title="Label position">' +
        POS9.map((p) => '<button type="button" class="dt-cell" data-pos="' + p + '"></button>').join('') +
      '</div>' +
    '</div>' +
    '<div class="dt-row dt-row-ltpl" data-row="ltpl" hidden>' +
      '<div class="dt-chips dt-ltpl-list" id="dt-ltpl-list"></div>' +
    '</div>' +
    '<div class="dt-row" data-row="size" hidden>' +
      '<span class="dt-lab">Size</span>' +
      '<div class="dt-sizes">' +
        ['s', 'm', 'l', 'xl'].map((s) => '<button type="button" class="dt-size" data-size="' + s + '" title="Label / text size">' + s.toUpperCase() + '</button>').join('') +
      '</div>' +
    '</div>' +
    '<div class="dt-row" data-row="width" hidden>' +
      '<span class="dt-lab">Line</span>' +
      '<div class="dt-sizes">' +
        [1, 2, 3].map((w) =>
          '<button type="button" class="dt-width" data-width="' + w + '" title="Line width ' + w + '"><svg viewBox="0 0 24 24" width="15" height="15"><path d="M3 12h18" stroke="currentColor" stroke-width="' + (0.9 + w * 0.7) + '" stroke-linecap="round"/></svg></button>'
        ).join('') +
        '<button type="button" class="dt-dash" data-dash="solid" title="Solid"><svg viewBox="0 0 24 24" width="15" height="15"><path d="M3 12h18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>' +
        '<button type="button" class="dt-dash" data-dash="dashed" title="Dashed"><svg viewBox="0 0 24 24" width="15" height="15"><path d="M3 12h18" stroke="currentColor" stroke-width="1.6" stroke-dasharray="4.5 3" stroke-linecap="round"/></svg></button>' +
        '<button type="button" class="dt-dash" data-dash="dotted" title="Dotted"><svg viewBox="0 0 24 24" width="15" height="15"><path d="M3 12.5h18" stroke="currentColor" stroke-width="2.2" stroke-dasharray="0.1 3.6" stroke-linecap="round"/></svg></button>' +
      '</div>' +
    '</div>' +
    '<div class="dt-row" data-row="tpl" hidden>' +
      '<span class="dt-lab">Default</span>' +
      '<div class="dt-sizes">' +
        '<button type="button" class="dt-tpl" data-tpl="save"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M6 3h9l4 4v14H6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 3v4h6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 13h6M9 16.5h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg> Save</button>' +
        '<button type="button" class="dt-tpl" data-tpl="clear"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M3.5 12a8.5 8.5 0 108.5-8.5A8.72 8.72 0 005.6 6.6L3.5 8.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.5 3.5v5.2h5.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg> Clear</button>' +
      '</div>' +
    '</div>' +
    '<div class="dt-row" data-row="fib" hidden>' +
      '<span class="dt-lab">Levels</span>' +
      '<input type="text" class="dt-fib-in" spellcheck="false" placeholder="0, 0.382, 0.5, 0.618, 1" title="Fib levels — comma separated. Saved as the default for new fibs." />' +
    '</div>';
  area.appendChild(toolbar);
  const dtInput = toolbar.querySelector('.dt-label-input');

  /* v58 — the swatch row is built once from the theme PALETTE; on theme
     switch re-point every swatch at the new ink palette (the "A" default
     swatch and the delete button stay untouched). */
  function rebuildSwatches() {
    const sw = toolbar.querySelectorAll('.dt-swatch:not(.dt-auto)');
    if (sw.length !== (PALETTE && PALETTE.length)) return;   // markup drifted — keep DOM
    sw.forEach((b, i) => {
      const c = PALETTE[i];
      b.dataset.color = c;
      b.style.background = c;
      b.title = c;
    });
  }

  /* v58 — theme-switch color pass: flip every stored color that sits at
     the OLD theme's ink extreme across the whole persisted surface
     (drawing store, tool templates, label templates, fib defaults), the
     live arrays and the read-only shared layer. Symmetric + idempotent:
     switching back and forth never drifts a color. */
  function adaptStoredColors(toDark) {
    if (!window.CXTheme || !window.CXTheme.adaptJson) return;
    const keys = [STORE_KEY, TPL_KEY, LABELS_KEY, FIB_DEFAULT_KEY];
    for (const k of keys) {
      try {
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        localStorage.setItem(k, JSON.stringify(CXTheme.adaptJson(JSON.parse(raw), toDark)));
      } catch (e) { /* ignore */ }
    }
  }
  /* refresh the last-persisted snapshots so the theme pass does not stamp
     every drawing as "changed" (would spam the cloud-sync diff) */
  function resetPersistCache() {
    for (const d of drawings) persistedJson[d.id] = JSON.stringify(d);
  }

  // ------------------------------------------------------------------
  // v59.9 — DRAWING TOOLS HUB: a SECOND toolbar, horizontal, holding
  // every drawing tool in one strip. Buttons are cloned 1:1 from the
  // Tools window grid (same icons, same titles, same data-tool), so
  // selectTool() keeps both sets' active state in sync for free. The
  // strip scrolls sideways when the icons overflow the screen (touch
  // swipe natively, wheel vertically); drag the grip to move the hub
  // anywhere over the chart; tap the grip (or the chevron) to pocket it
  // into a small FAB — tap the FAB to bring it back. Position + pocketed
  // state persist per device ('cx.draw.hub' / 'cx.draw.hubpos').
  // ------------------------------------------------------------------
  const hub = document.createElement('div');
  hub.id = 'draw-hub';
  hub.className = 'draw-hub';
  hub.setAttribute('role', 'toolbar');
  hub.setAttribute('aria-label', 'Drawing tools hub');
  const hubStrip = document.createElement('div');
  hubStrip.className = 'hub-strip';
  const twGrid = document.querySelector('#tools-window .tw-grid');
  if (twGrid) {
    twGrid.querySelectorAll('.tool-btn').forEach((b) => {
      const c = b.cloneNode(true);
      c.removeAttribute('id');
      // v60.7.2 — ICONS ONLY in the hub strip: the Tools-window grid's tiny
      // text labels (tb-label) are meaningless at hub-button scale and
      // collided into an unreadable smear inside the horizontal capsule.
      // The cloned title tooltip still carries the tool name.
      const cLbl = c.querySelector('.tb-label');
      if (cLbl) cLbl.remove();
      c.classList.add('hub-btn');
      const role = b.id === 'drawings-lock' ? 'lock' : (b.id === 'labels-btn' ? 'labels' : '');
      if (role) c.dataset.hubRole = role;
      if (c.dataset.tool) {
        c.addEventListener('click', () => selectTool(c.dataset.tool));
        c.classList.toggle('active', c.dataset.tool === (C.state.tool || 'cursor'));
      } else if (role === 'labels') {
        c.addEventListener('click', (e) => {
          e.stopPropagation();        // the label picker's document click-away
          labelsBtn.click();          // must not instantly re-hide the popover
        });
      } else if (role === 'lock') {
        c.addEventListener('click', () => lockBtn.click());
      }
      hubStrip.appendChild(c);
    });
  }
  const hubGrip = document.createElement('button');
  hubGrip.type = 'button';
  hubGrip.className = 'hub-grip';
  hubGrip.title = 'Drag to move — tap to pocket';
  hubGrip.setAttribute('aria-label', 'Move or pocket the drawing tools hub');
  hubGrip.innerHTML =
    '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M8 5h.01M8 12h.01M8 19h.01M16 5h.01M16 12h.01M16 19h.01" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>';
  const hubChev = document.createElement('button');
  hubChev.type = 'button';
  hubChev.className = 'hub-chev';
  hubChev.title = 'Pocket the drawing tools';
  hubChev.setAttribute('aria-label', 'Pocket the drawing tools hub');
  hubChev.setAttribute('aria-expanded', 'true');
  hubChev.innerHTML =
    '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  hub.appendChild(hubGrip);
  hub.appendChild(hubStrip);
  hub.appendChild(hubChev);
  area.appendChild(hub);

  const hubPill = document.createElement('button');
  hubPill.type = 'button';
  hubPill.id = 'draw-hub-pill';
  hubPill.className = 'draw-hub-pill';
  hubPill.title = 'Drawing tools — tap to open';
  hubPill.setAttribute('aria-label', 'Open the drawing tools hub');
  hubPill.hidden = true;
  hubPill.innerHTML =
    '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path d="M5 3l14 8-6 1.5L16 19l-2.5 1-3-6.5L5 17z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  area.appendChild(hubPill);

  const HUB_KEY = 'cx.draw.hub';            // '0' = pocketed, '1' = open
  const HUB_POS_KEY = 'cx.draw.hubpos';
  let hubPocketed = false;
  try { hubPocketed = localStorage.getItem(HUB_KEY) === '0'; } catch (e) { /* private mode */ }
  try {
    const hp = JSON.parse(localStorage.getItem(HUB_POS_KEY) || 'null');
    if (hp && hp.l && hp.t) {
      hub.style.left = hp.l; hub.style.top = hp.t;
      hub.style.bottom = 'auto'; hub.style.transform = 'none';
    }
  } catch (e) { /* ignore */ }
  function syncPillPos() {
    if (hub.style.left || hub.style.top) {
      hubPill.style.left = hub.style.left;
      hubPill.style.top = hub.style.top;
      hubPill.style.bottom = 'auto';
      hubPill.style.transform = 'none';
    } else {
      hubPill.style.left = ''; hubPill.style.top = '';
      hubPill.style.bottom = ''; hubPill.style.transform = '';
    }
  }
  function hubClamp() {
    const l = parseFloat(hub.style.left), t = parseFloat(hub.style.top);
    if (!Number.isFinite(l) && !Number.isFinite(t)) return;   // CSS default placement
    const w = hub.offsetWidth, h = hub.offsetHeight;
    const cl = Math.max(4, Math.min(area.clientWidth - w - 4, Number.isFinite(l) ? l : 0));
    const ct = Math.max(6, Math.min(area.clientHeight - h - 6, Number.isFinite(t) ? t : 0));
    if (cl !== l || ct !== t) { hub.style.left = cl + 'px'; hub.style.top = ct + 'px'; }
    if (hubPocketed) syncPillPos();
  }
  function applyHubPocket() {
    hub.hidden = hubPocketed;
    hubPill.hidden = !hubPocketed;
    hubChev.setAttribute('aria-expanded', hubPocketed ? 'false' : 'true');
    if (hubPocketed) syncPillPos();
    else hubClamp();
  }
  function setHubPocketed(v) {
    hubPocketed = !!v;
    try { localStorage.setItem(HUB_KEY, hubPocketed ? '0' : '1'); } catch (e2) { /* ignore */ }
    applyHubPocket();
  }
  hubChev.addEventListener('click', (e) => { e.stopPropagation(); setHubPocketed(true); });
  hubPill.addEventListener('click', (e) => {
    e.stopPropagation();
    setHubPocketed(false);
  });
  // drag by the grip (dedicated handle — the strip keeps its native swipe);
  // a quick tap (< 5 px, < 450 ms) pockets / restores instead
  let hDown = false, hDrag = false, hMoved = false, hSX = 0, hSY = 0, hOL = 0, hOT = 0, hT0 = 0;
  let hubHinted = false;
  try { hubHinted = !!localStorage.getItem('cx.draw.hubhint'); } catch (e) { /* ignore */ }
  hubGrip.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const br = hub.getBoundingClientRect(), ar = area.getBoundingClientRect();
    hSX = e.clientX; hSY = e.clientY; hT0 = Date.now();
    hOL = br.left - ar.left; hOT = br.top - ar.top;
    hDown = true; hDrag = false; hMoved = false;
    try { hubGrip.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  });
  hubGrip.addEventListener('pointermove', (e) => {
    if (!hDown) return;
    if (!hDrag) {
      if (Math.abs(e.clientX - hSX) > 5 || Math.abs(e.clientY - hSY) > 5) {
        hDrag = true; hMoved = true;
        hub.classList.add('dragging');
        if (!hub.style.left && !hub.style.top) {
          // first move converts the CSS-centered default into real inline
          // coordinates (hOL/hOT already carry the transform offset)
          hub.style.left = hOL + 'px'; hub.style.top = hOT + 'px';
          hub.style.bottom = 'auto'; hub.style.transform = 'none';
        }
        if (!hubHinted) {
          hubHinted = true;
          try { localStorage.setItem('cx.draw.hubhint', '1'); } catch (err) { /* ignore */ }
          toast('Tip: drag the handle to move — tap it to pocket', 2200);
        }
      }
    }
    if (!hDrag) return;
    e.preventDefault();
    const mob = window.matchMedia && window.matchMedia('(max-width: 900px)').matches;
    const maxT = area.clientHeight - hub.offsetHeight - (mob ? 88 : 6);  // phones: clear the nav dock
    const l = hOL + (e.clientX - hSX);
    const t = hOT + (e.clientY - hSY);
    hub.style.left = Math.max(4, Math.min(area.clientWidth - hub.offsetWidth - 4, l)) + 'px';
    hub.style.top = Math.max(6, Math.min(Math.max(6, maxT), t)) + 'px';
  });
  function hubEndDrag() {
    if (hDown && !hMoved && Date.now() - hT0 < 450) setHubPocketed(!hubPocketed);
    if (hDrag) {
      hDrag = false;
      hub.classList.remove('dragging');
      syncPillPos();
      try { localStorage.setItem(HUB_POS_KEY, JSON.stringify({ l: hub.style.left, t: hub.style.top })); } catch (e2) { /* ignore */ }
    }
    hDown = false;
  }
  hubGrip.addEventListener('pointerup', hubEndDrag);
  hubGrip.addEventListener('pointercancel', hubEndDrag);
  // horizontal wheel over the strip scrolls the icons (touch swipes natively)
  hubStrip.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      hubStrip.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
  // chart gestures must never start under the hub / its pocket pill
  [hub, hubPill].forEach((el) => el.addEventListener('pointerdown', (e) => e.stopPropagation()));
  applyHubPocket();
  window.addEventListener('resize', hubClamp);

  /* v59.9 — capsule tabs: which section is open (null = just the capsule).
   * Selection changes re-validate the key — a section that does not apply
   * to the new drawing closes itself (syncToolbar). setSec also re-clamps
   * the dock position, because expanding a section changes its height. */
  let dtSec = null;
  function setSec(key) {
    dtSec = dtSec === key ? null : key;
    syncToolbar();
    const dNow = curSel();
    if (dNow && !toolbar.hidden) positionToolbar(dNow);
  }

  function curSel() { return drawings.find((x) => x.id === selectedId) || null; }

  function syncToolbar() {
    const d = curSel();
    if (!d || C.state.tool !== 'cursor') {
      toolbar.hidden = true;
      /* v60.6 — the position editor belongs to the selection: no position
         drawing selected (or a drawing tool is armed) → it must not linger */
      if (posPanelFor) closePosPanel(false);
      return;
    }
    toolbar.hidden = false;
    const labelable = d.type === 'trendline' || d.type === 'ray' || d.type === 'rect' || d.type === 'fib' ||
      d.type === 'channel' || d.type === 'triangle' || d.type === 'ellipse' || d.type === 'pitchfork' ||
      d.type === 'arrow' || d.type === 'path';
    const sizeable = labelable || d.type === 'text' || d.type === 'textbox';
    const styleable = !!STYLE_TOOLS[d.type];
    /* v59.9 — capsule tabs: applicability per section; tabs for sections
     * that do not apply to this drawing are hidden entirely (a text note
     * has no Line tab, only the fib has a Levels tab, …). */
    const secOk = {
      color: true,
      text: labelable,
      style: sizeable || styleable,
      ltpl: labelable || d.type === 'text' || d.type === 'textbox',
      tpl: true,
      fib: d.type === 'fib',
    };
    if (dtSec && !secOk[dtSec]) dtSec = null;
    toolbar.querySelectorAll('.dt-tab').forEach((b) => {
      const on = b.dataset.tab === dtSec;
      b.hidden = !secOk[b.dataset.tab];
      b.classList.toggle('active', on);
      b.setAttribute('aria-expanded', on ? 'true' : 'false');
    });
    const show = (k) => k === dtSec;
    toolbar.querySelector('.dt-colors').hidden = !show('color');
    toolbar.querySelector('.dt-label-row').hidden = !show('text');
    // the merged Style section still respects the old per-row rules: text
    // notes get Size only, hline/vline get Line only, labelable shapes get both
    toolbar.querySelector('[data-row="size"]').hidden = !(show('style') && sizeable);
    toolbar.querySelector('[data-row="width"]').hidden = !(show('style') && styleable);
    const ltplRow = toolbar.querySelector('[data-row="ltpl"]');
    ltplRow.hidden = !show('ltpl');
    const ltplList = ltplRow.querySelector('.dt-ltpl-list');
    if (ltplList) ltplList.hidden = !show('ltpl');
    if (show('ltpl')) renderLabelTplChips(d);
    toolbar.querySelector('[data-row="tpl"]').hidden = !show('tpl');
    const fibRow = toolbar.querySelector('[data-row="fib"]');
    fibRow.hidden = !show('fib');
    const curSize = labelable ? (d.labelSize || 'm') : (d.size || 'm');
    toolbar.querySelectorAll('.dt-size').forEach((b) => b.classList.toggle('active', b.dataset.size === curSize));
    // v54.2 — line width / dash active states for the line-like tools
    if (styleable) {
      toolbar.querySelectorAll('.dt-width').forEach((b) => b.classList.toggle('active', String(d.width || '') === b.dataset.width));
      toolbar.querySelectorAll('.dt-dash').forEach((b) => b.classList.toggle('active', (d.dash || 'solid') === b.dataset.dash));
    }
    toolbar.querySelectorAll('.dt-tpl').forEach((b) => {
      b.title = b.dataset.tpl === 'save'
        ? 'Save this style as the template for new ' + (TOOL_NAMES[d.type] || d.type) + 's'
        : 'Clear the saved template for ' + (TOOL_NAMES[d.type] || d.type);
    });
    if (d.type === 'fib' && document.activeElement !== fibRow.querySelector('.dt-fib-in')) {
      fibRow.querySelector('.dt-fib-in').value = (d.levels && d.levels.length ? d.levels : defaultLevels()).join(', ');
    }
    if (!labelable) {
      dtInput.value = '';
    } else {
      if (document.activeElement !== dtInput) dtInput.value = (d.label && d.label.text) || '';
      const pos = (d.label && d.label.pos) || 'mc';
      toolbar.querySelectorAll('.dt-cell').forEach((b) => b.classList.toggle('active', b.dataset.pos === pos));
    }
    toolbar.querySelectorAll('.dt-swatch').forEach((b) => {
      b.classList.toggle('active', (b.dataset.color || '') === (d.color || ''));
    });
    /* v60.6 — the position editor opens with a long / short selection and
       follows it. × / Esc / an outside click dismiss it for THIS selection
       (posPanelDismissed); moving the selection away — or clearing it —
       closes it outright. */
    if (d.type === 'long' || d.type === 'short') {
      if (posPanelFor !== d.id && posPanelDismissed !== d.id) openPosPanel(d);
    } else {
      if (posPanelFor) closePosPanel(false);
      posPanelDismissed = null;
    }
  }

  /* v56 — label templates: built-in trader tags (BOS, CHoCH, FVG, OB, …)
   * plus the user's personal labels, rendered as one-tap chips in the
   * properties toolbar. v57.1 — the chips come from labelDefs() so
   * renames / hidden built-ins / new defaults apply here too, and a tap
   * applies the template's SIZE (and color for text drawings), not just
   * the name. "+ Save" adds the drawing's current label text to the
   * personal set (the same store the L label picker uses), so a trader's
   * own vocabulary becomes reusable across drawings.
   * v57.2 — every chip carries a pencil (rename / default color / size)
   * and an × (delete personal · hide built-in), and the row is rebuilt
   * ONLY when its content actually changed — syncToolbar() runs from the
   * render loop and the old unconditional innerHTML rebuild destroyed
   * the pressed button before pointerup, so clicks never fired. */
  function escTxt(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }
  let lastLtplHtml = null;          // last HTML rendered into the chips row
  function renderLabelTplChips(d) {
    const wrap = toolbar.querySelector('[data-row="ltpl"] .dt-chips');
    if (!wrap) return;
    const toolName = escTxt(TOOL_NAMES[d.type] || d.type);
    let html = '';
    const defs = labelDefs();
    for (const L of defs) {
      html += '<button type="button" class="dt-lchip" data-lname="' + escTxt(L.n) +
        '" data-lkey="' + escTxt(L.key) + '" data-lkind="' + (L.builtin ? 'b' : 'c') +
        '" title="Label this ' + toolName + ' &quot;' + escTxt(L.n) + '&quot;">' + escTxt(L.n) +
        '<span class="dt-lpen" title="Edit &quot;' + escTxt(L.n) + '&quot; — name, default color, size">\u270e</span>' +
        '<span class="dt-lx" title="' + (L.builtin ? 'Hide' : 'Delete') + ' &quot;' + escTxt(L.n) + '&quot;">\u00d7</span>' +
        '</button>';
    }
    const cur = ((d.label && d.label.text) || '').trim();
    const known = defs.some((L) => L.n.toLowerCase() === cur.toLowerCase());
    if (cur && !known) {
      html += '<button type="button" class="dt-lchip dt-lchip-add" data-ltpl="save" title="Save &quot;' + escTxt(cur) + '&quot; to your personal labels">+ Save</button>';
    }
    if (html === lastLtplHtml) return;   // unchanged — keep the live buttons
    lastLtplHtml = html;
    wrap.innerHTML = html;
  }

  let labelUndoArmed = false;
  toolbar.addEventListener('input', (e) => {
    const d = curSel();
    if (!d) return;
    if (e.target === dtInput && !labelUndoArmed) {   // one undo step per label edit
      pushUndo();
      labelUndoArmed = true;
    }
    const t = dtInput.value.trim();
    if (t) {
      if (!d.label) d.label = { text: t, pos: 'mc' };
      else d.label.text = t;
    } else if (d.label) {
      d.label.text = '';
    }
    persist();
  });
  dtInput.addEventListener('blur', () => { labelUndoArmed = false; });

  const fibIn = toolbar.querySelector('.dt-fib-in');
  fibIn.addEventListener('change', () => {
    const d = curSel();
    if (!d || d.type !== 'fib') return;
    const parsed = fibIn.value.split(/[^0-9.\-]+/).map(parseFloat).filter((v) => isFinite(v))
      .map((v) => Math.max(-0.9, Math.min(1.9, v)));
    const uniq = [];
    for (const v of parsed.sort((a, b) => a - b)) {
      if (!uniq.some((q) => Math.abs(q - v) < 1e-6)) uniq.push(v);
    }
    if (!uniq.length) {
      toast('No valid levels — use comma separated numbers like 0, 0.5, 1');
      syncToolbar();
      return;
    }
    pushUndo();
    d.levels = uniq;
    try { localStorage.setItem(FIB_DEFAULT_KEY, JSON.stringify(uniq)); } catch (e2) { /* ignore */ }
    persist();
    syncToolbar();
    toast('Fib levels updated — saved as default for new fibs');
  });

  toolbar.addEventListener('click', (e) => {
    const del = e.target.closest('.dt-delete');
    if (del) {
      const d = curSel();
      if (!d) return;
      pushUndo();
      drawings = drawings.filter((x) => x.id !== d.id);
      selectedId = null;
      syncToolbar();
      persist();
      toast('Drawing deleted');
      return;
    }
    // v59.9 — capsule tabs: a tab click opens that category's section
    // underneath (tapping the open tab closes it — plain toggle, no undo
    // step, the drawing itself is untouched).
    const tab = e.target.closest('.dt-tab');
    if (tab) { setSec(tab.dataset.tab); return; }
    const sw = e.target.closest('.dt-swatch');
    if (sw) {
      const d = curSel();
      if (!d) return;
      pushUndo();
      if (sw.dataset.color) d.color = sw.dataset.color;
      else delete d.color;                       // back to the tool default
      persist();
      syncToolbar();
      return;
    }
    const cell = e.target.closest('.dt-cell');
    if (cell) {
      const d = curSel();
      if (!d) return;
      pushUndo();
      if (!d.label) d.label = { text: '', pos: cell.dataset.pos };
      else d.label.pos = cell.dataset.pos;
      if (!d.label.text) dtInput.focus();
      persist();
      syncToolbar();
      return;
    }
    const sizeBtn = e.target.closest('.dt-size');
    if (sizeBtn) {
      const d = curSel();
      if (!d) return;
      pushUndo();
      if (d.type === 'text' || d.type === 'textbox') d.size = sizeBtn.dataset.size;
      else d.labelSize = sizeBtn.dataset.size;
      persist();
      syncToolbar();
      return;
    }
    // v54.2 — line width + dash + tool templates
    const widthBtn = e.target.closest('.dt-width');
    if (widthBtn) {
      const d = curSel();
      if (!d) return;
      pushUndo();
      const w = parseInt(widthBtn.dataset.width, 10);
      if (d.width === w) delete d.width;         // click again → tool default
      else d.width = w;
      persist();
      syncToolbar();
      return;
    }
    const dashBtn = e.target.closest('.dt-dash');
    if (dashBtn) {
      const d = curSel();
      if (!d) return;
      pushUndo();
      if (dashBtn.dataset.dash === 'solid' || d.dash === dashBtn.dataset.dash) delete d.dash;
      else d.dash = dashBtn.dataset.dash;
      persist();
      syncToolbar();
      return;
    }
    // v57.2 — pencil / × live INSIDE a template chip, so they must be
    // checked before the chip branch (closest() would match the chip too).
    // Pencil → the Trader-labels picker opens directly on the template
    // editor (rename, default color, size); × removes a personal label or
    // hides a built-in one (restorable from the picker).
    const lpen = e.target.closest('.dt-lpen');
    if (lpen) {
      e.stopPropagation();              // the document click closer must not
                                        // instantly re-hide the popover
      const chip = lpen.closest('.dt-lchip');
      const key = chip ? chip.dataset.lkey : '';
      if (key) {
        openLabelsPick();              // popover shows the list first…
        labelEdit = { kind: chip.dataset.lkind === 'b' ? 'builtin' : 'custom', key: key };
        renderLabelsPick();            // …then swaps to the editor form
      }
      return;
    }
    const lx = e.target.closest('.dt-lx');
    if (lx) {
      e.stopPropagation();
      const chip = lx.closest('.dt-lchip');
      const key = chip ? chip.dataset.lkey : '';
      if (!chip || !key) return;
      const st = loadLabelStore();
      if (chip.dataset.lkind === 'b') {
        if (st.hid.indexOf(key) === -1) st.hid.push(key);
        if (!saveLabelStore(st)) { toast('Could not save — device storage is full'); return; }
        if (armedLabel && armedLabel.key === key) selectTool('cursor');
        toast('"' + key + '" hidden — Restore built-ins brings it back');
      } else {
        st.custom = st.custom.filter((y) => y.n !== key);
        if (!saveLabelStore(st)) { toast('Could not save — device storage is full'); return; }
        if (armedLabel && armedLabel.key === key) selectTool('cursor');
        toast('Deleted "' + key + '"');
      }
      const dNow = curSel();
      if (dNow) renderLabelTplChips(dNow);
      return;
    }
    // v56 — label template chips (apply text + style, or save a personal one)
    const lchip = e.target.closest('.dt-lchip');
    if (lchip) {
      const d = curSel();
      if (!d) return;
      if (lchip.dataset.ltpl === 'save') {
        const name = ((d.label && d.label.text) || dtInput.value || '').trim().slice(0, 24);
        if (!name) return;
        if (labelNameTaken(name)) {
          toast('"' + name + '" is already a label');
        } else {
          const st = loadLabelStore();
          if (st.custom.length >= 24) {
            toast('Personal labels are full (24) — delete one first');
          } else {
            st.custom.push({
              n: name,
              c: d.color || '',                                   // '' = theme ink default
              s: (d.type === 'text' || d.type === 'textbox') ? (d.size || '') : (d.labelSize || ''),
            });
            if (!saveLabelStore(st)) {
              toast('Could not save — device storage is full or private mode is on');
            } else {
              toast('Saved "' + name + '" — it now shows as a label template');
            }
          }
        }
        renderLabelTplChips(d);
        return;
      }
      const name = lchip.dataset.lname || '';
      if (!name) return;
      // v57.2 — resolve by key+kind first (rename-proof), then by name
      const defs = labelDefs();
      const tpl = defs.find((L) => lchip.dataset.lkey === L.key && (lchip.dataset.lkind === 'b') === L.builtin) ||
        defs.find((L) => L.n.toLowerCase() === name.toLowerCase());
      pushUndo();
      if (!d.label) d.label = { text: tpl ? tpl.n : name, pos: 'mc' };
      else d.label.text = tpl ? tpl.n : name;
      if (tpl) {
        // the template carries its style: text drawings take the color,
        // shaped tools take the label size (the shape keeps its own color)
        if (d.type === 'text' || d.type === 'textbox') d.color = labelColor || tpl.c;
        else d.labelSize = tpl.s || d.labelSize;
      }
      dtInput.value = d.label.text;
      persist();
      syncToolbar();
      return;
    }
    const tplBtn = e.target.closest('.dt-tpl');
    if (tplBtn) {
      const d = curSel();
      if (!d) return;
      if (tplBtn.dataset.tpl === 'save') {
        saveTpl(d.type, {
          color: d.color || '',
          size: d.size || d.labelSize || '',
          width: d.width || 0,
          dash: d.dash || '',
        });
        toast('Saved — new ' + (TOOL_NAMES[d.type] || d.type) + 's use this style');
      } else {
        saveTpl(d.type, null);
        toast('Template cleared — ' + (TOOL_NAMES[d.type] || d.type) + 's use the built-in style');
      }
      return;
    }
  });
  // keep clicks on the panel from deselecting / starting chart gestures
  toolbar.addEventListener('pointerdown', (e) => e.stopPropagation());

  function positionToolbar(d) {
    if (toolbar.hidden) return;
    const box = shapeBBox(d);
    if (!box) { toolbar.style.visibility = 'hidden'; return; }
    toolbar.style.visibility = 'visible';
    const tw = toolbar.offsetWidth, th = toolbar.offsetHeight;
    const ar = area.getBoundingClientRect();
    let x = (box.x0 + box.x1) / 2 - tw / 2;
    let y = box.y0 - th - 8;                     // prefer floating above
    if (y < 4) y = box.y1 + 8;                   // no room → below the shape
    x = Math.min(Math.max(4, x),
      (C.chartApi.paneWidth ? C.chartApi.paneWidth() : ar.width) - tw - 4);
    const phY = Math.max(4, (C.chartApi.paneHeight ? C.chartApi.paneHeight() : ar.height) - th - 4);
    y = Math.min(Math.max(4, y), phY);
    toolbar.style.left = x + 'px';
    toolbar.style.top = y + 'px';
  }

  // ------------------------------------------------------------------
  // v60.6 — POSITION TOOL EDITOR: a floating panel that opens with the
  // selection of a long / short drawing (until now the properties toolbar
  // offered those tools nothing beyond the entry-line color). Two parts:
  //   1. Zone colors — profit / risk zones were hard-wired to the theme's
  //      POS_UP / POS_DOWN. Per-drawing `profColor` / `riskColor` pin a
  //      custom color; '' / unset follows the theme (drawPosition resolves
  //      the default every frame). persist() serializes the WHOLE drawing
  //      object and the cloud sync carries the full JSON, so the fields
  //      ride the existing save / load / sync round-trip untouched.
  //   2. Position calculator — entry / stop / target read LIVE from the
  //      drawing (refreshes while handles drag, gated by a change
  //      signature — no render loop of its own), the R:R ratio and the %
  //      distances to stop / target, plus three sizing modes (risk money
  //      in the quote currency, lots with units-per-lot, base-asset
  //      quantity). Only the last mode + units-per-lot persist
  //      ('cx.poscalc'); the numeric inputs are per-open state.
  // Visual language follows the drawings surfaces (floating, absolutely
  // positioned next to the shape like positionToolbar). Closes on the ×
  // button, Esc, an outside pointerdown, or when the selection moves off
  // the position drawing.
  // ------------------------------------------------------------------
  const POSCALC_KEY = 'cx.poscalc';
  const posPanel = document.createElement('div');
  posPanel.id = 'pos-editor';
  posPanel.hidden = true;
  posPanel.setAttribute('role', 'dialog');
  posPanel.setAttribute('aria-label', 'Position tool editor');
  posPanel.innerHTML =
    '<div class="pe-head">' +
      '<span class="pe-title"></span>' +
      '<button type="button" class="pe-x" title="Close" aria-label="Close the position editor">&times;</button>' +
    '</div>' +
    '<div class="pe-sub">Zone colors</div>' +
    '<div class="pe-crow">' +
      '<span class="pe-clab">Profit zone</span>' +
      '<input type="color" class="pe-color" data-zone="prof" title="Profit zone color" />' +
      '<button type="button" class="pe-reset" data-zone="prof" title="Follow the theme again">&circlearrowleft;</button>' +
    '</div>' +
    '<div class="pe-crow">' +
      '<span class="pe-clab">Risk zone</span>' +
      '<input type="color" class="pe-color" data-zone="risk" title="Risk zone color" />' +
      '<button type="button" class="pe-reset" data-zone="risk" title="Follow the theme again">&circlearrowleft;</button>' +
    '</div>' +
    '<div class="pe-sub">Position calculator</div>' +
    '<div class="pe-lvs">' +
      '<div class="pe-lv"><span>Entry</span><b data-lv="entry">&mdash;</b></div>' +
      '<div class="pe-lv"><span>Stop</span><b data-lv="stop">&mdash;</b></div>' +
      '<div class="pe-lv"><span>Target</span><b data-lv="target">&mdash;</b></div>' +
    '</div>' +
    '<div class="pe-rr">' +
      '<span class="pe-rr-big" data-rr>&mdash;</span>' +
      '<span class="pe-rr-dist" data-dist></span>' +
    '</div>' +
    '<div class="pe-modes">' +
      '<button type="button" class="pe-mode" data-mode="risk" title="Risk money in the quote currency (USD / USDT …)">Risk (quote)</button>' +
      '<button type="button" class="pe-mode" data-mode="lots" title="Position size in lots &times; units per lot">Lots</button>' +
      '<button type="button" class="pe-mode" data-mode="amount" title="Quantity in the base asset (BTC, EUR …)">Amount (base)</button>' +
    '</div>' +
    '<div class="pe-row" data-io="risk">' +
      '<span class="pe-flab">Risk</span>' +
      '<input type="number" class="pe-num" data-in="risk" min="0" step="any" placeholder="money to lose" />' +
    '</div>' +
    '<div class="pe-row" data-io="lots">' +
      '<span class="pe-flab">Lots</span>' +
      '<input type="number" class="pe-num" data-in="lots" min="0" step="any" placeholder="0.00" />' +
      '<span class="pe-flab">Units / lot</span>' +
      '<input type="number" class="pe-num" data-in="upl" min="1" step="any" title="Units per lot — FX pairs default to 100 000" />' +
    '</div>' +
    '<div class="pe-row" data-io="amount">' +
      '<span class="pe-flab">Quantity</span>' +
      '<input type="number" class="pe-num" data-in="qty" min="0" step="any" placeholder="base asset" />' +
    '</div>' +
    '<div class="pe-out">' +
      '<div><span>Quantity</span><b data-out="qty">&mdash;</b></div>' +
      '<div><span>Risk \u00b7 <span class="pe-ccy"></span></span><b data-out="risk">&mdash;</b></div>' +
      '<div><span>Reward \u00b7 <span class="pe-ccy"></span></span><b data-out="reward">&mdash;</b></div>' +
    '</div>';
  area.appendChild(posPanel);

  let posPanelFor = null;        // drawing id the editor is bound to
  let posPanelDismissed = null;  // id the user closed via × / Esc — the
                                 // editor stays closed for THIS selection
                                 // until a fresh selection opens it again
  let lastCalcSig = '';          // entry|stop|target gate for the calculator

  /* persisted calculator prefs — mode + units-per-lot only (the numeric
     inputs are deliberately per-open: no stale money amounts surviving
     between sessions) */
  const posCalc = { mode: 'risk', upl: null, uplFor: '' };
  try {
    const pc = JSON.parse(localStorage.getItem(POSCALC_KEY) || 'null');
    if (pc && typeof pc === 'object') {
      if (pc.mode === 'risk' || pc.mode === 'lots' || pc.mode === 'amount') posCalc.mode = pc.mode;
      if (Number.isFinite(pc.upl) && pc.upl > 0) posCalc.upl = pc.upl;
      if (typeof pc.uplFor === 'string') posCalc.uplFor = pc.uplFor;
    }
  } catch (e) { /* private mode / corrupt — defaults hold */ }
  function savePosCalc() {
    try { localStorage.setItem(POSCALC_KEY, JSON.stringify(posCalc)); } catch (e) { /* ignore */ }
  }

  /** classic FX / metals pairs (6 alphabetic chars: EURUSD, XAUUSD) quote
   *  a 100 000-unit lot; everything else (crypto, indices, stocks) = 1 */
  function guessUpl(sid) {
    return /^[a-z]{6}$/i.test(String(sid || '').replace(/\.P$/i, '')) ? 100000 : 1;
  }

  /** the quote-currency tail of a symbol id (BTCUSDT → USDT, EURUSD →
   *  USD); '' when the id does not end in a known ccy (indices, stocks) */
  function quoteCcy(sid) {
    const m = String(sid || '').replace(/\.P$/i, '').match(/(USDT|USDC|USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD)$/);
    return m ? m[1] : '';
  }

  /* smart quantity / money formatting — enough precision to read a
     position size (2-4+ significant decimals by magnitude), trailing
     zeros trimmed, never scientific notation */
  function fmtNum(v) {
    if (!Number.isFinite(v)) return '\u2014';
    const a = Math.abs(v);
    let s;
    if (a !== 0 && a < 0.0001) s = v.toFixed(10);   // dust — let the trim decide
    else if (a >= 1000) s = v.toFixed(2);
    else if (a >= 1) s = v.toFixed(3);
    else s = v.toFixed(4);
    if (s.indexOf('.') > -1) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }

  function openPosPanel(d) {
    posPanelFor = d.id;
    posPanelDismissed = null;
    posPanel.hidden = false;
    posPanel.querySelector('.pe-title').textContent =
      d.type === 'long' ? 'Long position' : 'Short position';
    // units-per-lot: the stored value travels with ITS symbol — on a
    // different symbol re-guess (FX 6-char pair → 100000, else 1)
    if (!Number.isFinite(posCalc.upl) || posCalc.uplFor !== C.state.symbolId) {
      posCalc.upl = guessUpl(C.state.symbolId);
      posCalc.uplFor = C.state.symbolId;
      savePosCalc();
    }
    posPanel.querySelector('[data-in="upl"]').value = posCalc.upl || '';
    // per-open state — the money / lots / quantity inputs start empty
    posPanel.querySelector('[data-in="risk"]').value = '';
    posPanel.querySelector('[data-in="lots"]').value = '';
    posPanel.querySelector('[data-in="qty"]').value = '';
    const qccy = quoteCcy(C.state.symbolId);
    posPanel.querySelectorAll('.pe-ccy').forEach((s) => { s.textContent = qccy || 'quote'; });
    syncPosModes();
    syncPosPanel();
    lastCalcSig = '';
    posCalcRefresh(d, true);
    positionPosPanel(d);
  }

  function closePosPanel(byUser) {
    if (byUser && selectedId) posPanelDismissed = selectedId;
    posPanelFor = null;
    posPanel.hidden = true;
  }

  /** side placement next to the shape (the properties toolbar takes the
   *  spot above / below it); clamped into the pane, hidden off-screen */
  function positionPosPanel(d) {
    const box = shapeBBox(d);
    if (!box) { posPanel.style.visibility = 'hidden'; return; }
    posPanel.style.visibility = 'visible';
    const w = posPanel.offsetWidth || 244, h = posPanel.offsetHeight || 320;
    const pw = C.chartApi.paneWidth ? C.chartApi.paneWidth() : area.clientWidth;
    const ph = C.chartApi.paneHeight ? C.chartApi.paneHeight() : area.clientHeight;
    const y = Math.min(Math.max(4, box.y0), Math.max(4, ph - h - 4));
    let x = box.x1 + 10;                       // prefer the right of the shape
    if (x + w > pw - 4) {
      x = box.x0 - w - 10;                     // then the left
      if (x < 4) x = Math.min(Math.max(4, box.x1 - w), Math.max(4, pw - w - 4));
    }
    posPanel.style.left = Math.max(4, x) + 'px';
    posPanel.style.top = y + 'px';
  }

  /** chip values: a pinned color shows itself, theme-following shows the
   *  RESOLVED theme color (so the chip always previews what renders) */
  function syncPosPanel() {
    if (posPanel.hidden) return;
    const d = curSel();
    if (!d || (d.type !== 'long' && d.type !== 'short')) return;
    const profIn = posPanel.querySelector('[data-zone="prof"]');
    const riskIn = posPanel.querySelector('[data-zone="risk"]');
    profIn.value = d.profColor || POS_UP;
    riskIn.value = d.riskColor || POS_DOWN;
    profIn.title = d.profColor ? 'Custom color — \u21ba returns to the theme' : 'Following the theme';
    riskIn.title = d.riskColor ? 'Custom color — \u21ba returns to the theme' : 'Following the theme';
  }

  function syncPosModes() {
    posPanel.querySelectorAll('.pe-mode').forEach((b) => {
      b.classList.toggle('on', b.dataset.mode === posCalc.mode);
      b.setAttribute('aria-pressed', b.dataset.mode === posCalc.mode ? 'true' : 'false');
    });
    posPanel.querySelectorAll('.pe-row').forEach((r) => { r.hidden = r.dataset.io !== posCalc.mode; });
  }

  /** levels, R:R and the mode outputs, straight off the drawing's LIVE
   *  prices — called on open, on any input change and from the render
   *  loop (gated by a signature, so dragging a handle only rewrites the
   *  DOM when a level actually moved). */
  function posCalcRefresh(d, force) {
    if (!d || posPanel.hidden || d.points.length < 2) return;
    const e = d.points[0].price, s = d.points[1].price;
    const t = d.target == null ? e + (e - s) : d.target;
    const sig = e + '|' + s + '|' + t + '|' + C.state.symbolId;
    if (!force && sig === lastCalcSig) return;
    lastCalcSig = sig;
    const prec = C.pricePrecision(C.getSymbol(C.state.symbolId));
    posPanel.querySelector('[data-lv="entry"]').textContent = C.fmtPrice(e, prec);
    posPanel.querySelector('[data-lv="stop"]').textContent = C.fmtPrice(s, prec);
    posPanel.querySelector('[data-lv="target"]').textContent = C.fmtPrice(t, prec);
    const riskD = Math.abs(e - s);
    const rr = riskD > 1e-12 ? Math.abs(t - e) / riskD : 0;
    posPanel.querySelector('[data-rr]').textContent =
      riskD > 1e-12 ? 'R:R  1 : ' + fmtNum(rr) : 'R:R  \u2014';
    posPanel.querySelector('[data-dist]').textContent = e
      ? 'stop ' + (riskD / e * 100).toFixed(2) + '% \u00b7 target ' + (Math.abs(t - e) / e * 100).toFixed(2) + '%'
      : '';
    // sizing outputs — Quantity / Risk / Reward for the active mode
    let q = null, riskM = null, reward = null;
    if (posCalc.mode === 'risk') {
      const r = parseFloat(posPanel.querySelector('[data-in="risk"]').value);
      if (r > 0 && riskD > 1e-12) {
        q = r / riskD;            // quote money → base quantity
        riskM = r;
        reward = r * rr;          // == q * |T - E|, algebraically identical
      }
    } else if (posCalc.mode === 'lots') {
      const lots = parseFloat(posPanel.querySelector('[data-in="lots"]').value);
      const upl = parseFloat(posPanel.querySelector('[data-in="upl"]').value);
      if (lots > 0 && upl > 0) {
        q = lots * upl;
        riskM = q * riskD;
        reward = q * Math.abs(t - e);
      }
    } else {
      const q0 = parseFloat(posPanel.querySelector('[data-in="qty"]').value);
      if (q0 > 0) {
        q = q0;
        riskM = q0 * riskD;
        reward = q0 * Math.abs(t - e);
      }
    }
    posPanel.querySelector('[data-out="qty"]').textContent = q != null ? fmtNum(q) : '\u2014';
    posPanel.querySelector('[data-out="risk"]').textContent = riskM != null ? fmtNum(riskM) : '\u2014';
    posPanel.querySelector('[data-out="reward"]').textContent = reward != null ? fmtNum(reward) : '\u2014';
  }

  // zone color pins — `input` gives the live canvas preview (one undo
  // step per picker session), `change` (picker closed) persists
  const posUndoArmed = { prof: false, risk: false };
  posPanel.addEventListener('input', (e) => {
    const t = e.target;
    const zone = t.dataset ? t.dataset.zone : null;
    if (zone === 'prof' || zone === 'risk') {
      const d = curSel();
      if (!d) return;
      if (!posUndoArmed[zone]) { pushUndo(); posUndoArmed[zone] = true; }
      if (zone === 'prof') d.profColor = t.value;
      else d.riskColor = t.value;
      markDirty();                       // preview now; persisted on change
      return;
    }
    // calculator inputs
    if (t.dataset && t.dataset.in === 'upl') {
      const v = parseFloat(t.value);
      posCalc.upl = Number.isFinite(v) && v > 0 ? v : null;
      posCalc.uplFor = C.state.symbolId;
      savePosCalc();
    }
    posCalcRefresh(curSel(), true);
  });
  posPanel.addEventListener('change', (e) => {
    const zone = e.target.dataset ? e.target.dataset.zone : null;
    if (zone === 'prof' || zone === 'risk') {
      posUndoArmed[zone] = false;
      const d = curSel();
      if (!d) return;
      persist();                         // final value → store + cloud sync
      syncPosPanel();
    }
  });

  posPanel.addEventListener('click', (e) => {
    const modeBtn = e.target.closest('.pe-mode');
    if (modeBtn) {
      posCalc.mode = modeBtn.dataset.mode;
      savePosCalc();
      syncPosModes();
      posCalcRefresh(curSel(), true);
      return;
    }
    const resetBtn = e.target.closest('.pe-reset');
    if (resetBtn) {
      const d = curSel();
      if (!d) return;
      pushUndo();
      if (resetBtn.dataset.zone === 'prof') delete d.profColor;
      else delete d.riskColor;
      persist();
      markDirty();
      syncPosPanel();
      return;
    }
    if (e.target.closest('.pe-x')) closePosPanel(true);
  });

  // keys typed here never leak into the chart's shortcuts (the chart-level
  // Esc / Delete handlers are document listeners); Esc closes the editor
  posPanel.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closePosPanel(true); }
    else if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('pe-num')) {
      e.preventDefault();                // no accidental submits — numbers only
    }
  });
  // keep chart gestures / the outside-closer away from panel interactions
  posPanel.addEventListener('pointerdown', (e) => e.stopPropagation());

  // outside pointerdown closes the editor (the panel, the properties
  // toolbar and the drawing being selected stay exempt — clicking the
  // same position drawing again re-opens it instead of killing it)
  document.addEventListener('pointerdown', (e) => {
    if (posPanel.hidden) return;
    if (posPanel.contains(e.target) || toolbar.contains(e.target)) return;
    closePosPanel(false);
  }, true);

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  const textBoxes = new Map(); // id -> {x,y,w,h} for hit testing

  function markDirty() { dirty = true; }

  /** pixel-space bounding box of a drawing (for labels + toolbar) */
  function shapeBBox(d) {
    if (d.type === 'text' || d.type === 'textbox') {
      const b = textBoxes.get(d.id);
      if (!b) return null;
      return { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h };
    }
    const pts = d.points.map(px);
    if (pts.some((p) => p === null)) return null;
    if (d.type === 'rect' || d.type === 'ellipse') {
      return {
        x0: Math.min(pts[0].x, pts[1].x), y0: Math.min(pts[0].y, pts[1].y),
        x1: Math.max(pts[0].x, pts[1].x), y1: Math.max(pts[0].y, pts[1].y),
      };
    }
    if (d.type === 'ray') {
      const r = host.getBoundingClientRect();
      return { x0: pts[0].x, y0: pts[0].y, x1: r.width, y1: pts[0].y };
    }
    if (d.type === 'hline') {
      const r = host.getBoundingClientRect();
      return { x0: 0, y0: pts[0].y, x1: r.width, y1: pts[0].y };
    }
    if (d.type === 'vline') {
      const r = host.getBoundingClientRect();
      return { x0: pts[0].x, y0: 0, x1: pts[0].x, y1: r.height };
    }
    if (pts.length === 1) {
      return { x0: pts[0].x - 6, y0: pts[0].y - 6, x1: pts[0].x + 6, y1: pts[0].y + 6 };
    }
    // every other shape spans ALL of its anchors (triangle, channel,
    // pitchfork, polyline — not just the first two points)
    let x0 = pts[0].x, y0 = pts[0].y, x1 = pts[0].x, y1 = pts[0].y;
    for (const q of pts) {
      if (q.x < x0) x0 = q.x;
      if (q.y < y0) y0 = q.y;
      if (q.x > x1) x1 = q.x;
      if (q.y > y1) y1 = q.y;
    }
    return { x0: x0, y0: y0, x1: x1, y1: y1 };
  }

  /** floating "Done" chip beside the last anchor of an open polyline —
   *  the touch finisher (dblclick never fires there and phones have no
   *  Enter) and a visible cue that a draft is open and how to end it */
  function drawDoneChip() {
    const la = px(draft.points[draft.points.length - 2]);
    if (!la) { doneBox = null; return; }
    ctx.font = '700 11px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    const w = ctx.measureText('\u2713 Done').width + 22, h = 24;
    const paneW = C.chartApi.paneWidth ? C.chartApi.paneWidth() : 2000;
    const paneH = C.chartApi.paneHeight ? C.chartApi.paneHeight() : 2000;
    const x = Math.min(Math.max(4, la.x + 14), Math.max(4, paneW - w - 4));
    const y = Math.min(Math.max(4, la.y - h - 10), Math.max(4, paneH - h - 4));
    doneBox = { x: x, y: y, w: w, h: h };
    roundRectPath(x, y, w, h, 12);
    ctx.fillStyle = ACCENT;
    ctx.fill();
    ctx.fillStyle = LABEL_BG;
    ctx.textBaseline = 'middle';
    ctx.fillText('\u2713 Done', x + 11, y + h / 2 + 0.5);
    ctx.textBaseline = 'alphabetic';
  }

  function labelXY(pos, box, cw, ch, isRect) {
    const PAD = 6;
    let x;
    if (pos[1] === 'l') x = box.x0 + PAD;
    else if (pos[1] === 'c') x = (box.x0 + box.x1) / 2 - cw / 2;
    else x = box.x1 - cw - PAD;
    let y;
    if (isRect) {
      // rectangle labels sit INSIDE the shape
      if (pos[0] === 't') y = box.y0 + PAD;
      else if (pos[0] === 'm') y = (box.y0 + box.y1) / 2 - ch / 2;
      else y = box.y1 - ch - PAD;
    } else {
      // line labels float just outside the shape
      if (pos[0] === 't') y = box.y0 - ch - PAD;
      else if (pos[0] === 'm') y = (box.y0 + box.y1) / 2 - ch / 2;
      else y = box.y1 + PAD;
    }
    return { x: x, y: y };
  }

  function drawLabel(d) {
    if (!d.label || !d.label.text) return;
    const box = shapeBBox(d);
    if (!box) return;
    const r = host.getBoundingClientRect();
    const text = String(d.label.text);
    const sizeMap = { s: 9.5, m: 11, l: 14, xl: 18 };
    const fs = sizeMap[d.labelSize] || 11;
    ctx.font = '700 ' + fs + 'px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    const tw = ctx.measureText(text).width;
    const cw = tw + 14, chh = Math.round(fs + 7);
    const col = d.color || DEFAULT_COLORS[d.type] || ACCENT;
    const p = labelXY(d.label.pos || 'mc', box, cw, chh, d.type === 'rect');
    p.x = Math.min(Math.max(4, p.x),
      (C.chartApi.paneWidth ? C.chartApi.paneWidth() : r.width) - cw - 4);
    p.y = Math.min(Math.max(4, p.y),
      (C.chartApi.paneHeight ? C.chartApi.paneHeight() : r.height) - chh - 4);
    roundRectPath(p.x, p.y, cw, chh, 5);
    ctx.fillStyle = LABEL_BG;
    ctx.fill();
    ctx.strokeStyle = hexToRgba(col, 0.55);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = col;
    ctx.textBaseline = 'top';
    ctx.fillText(text, p.x + 7, p.y + 4);
  }

  // v57.2 — signature of everything syncToolbar() reacts to. The render
  // loop calls it per frame; without this gate the template chips were
  // rebuilt with innerHTML ~60×/s and the button under the pointer was
  // destroyed before pointerup — clicks never fired ("templates are not
  // clicking"). Only a real input change (selection / tool / drawing
  // type / label text) re-syncs the row.
  let lastTbSig = '';
  function render() {
    const r = host.getBoundingClientRect();
    ctx.setTransform(dpr(), 0, 0, dpr(), 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);

    if (!C.chartApi.bars.length) {
      if (lastTbSig !== '') { lastTbSig = ''; syncToolbar(); }
      requestAnimationFrame(render);
      return;
    }

    // extra renderers (alert lines etc.) — unclipped; helpers carry paneW/paneH
    const pw = Math.min(r.width, Math.max(0,
      C.chartApi.paneWidth ? C.chartApi.paneWidth() : r.width));
    const ph = Math.min(r.height, Math.max(0,
      C.chartApi.paneHeight ? C.chartApi.paneHeight() : r.height));
    for (const fn of extraRenderers) {
      try { fn(ctx, rendererHelpers(r, pw, ph)); } catch (e) { /* ignore */ }
    }

    // drawings + handles stay inside the chart pane — never spill over the
    // right price scale (price line) or the bottom time scale areas
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, pw, ph);
    ctx.clip();
    /* v59.4 — hide-all view toggle: skip ONLY the user's own drawings;
       the draft preview and the viewer's shared owner layer stay visible. */
    if (!allHidden) {
      for (const d of drawings) {
        try { drawShape(d, false); } catch (e) { /* one bad shape never freezes the loop */ }
      }
    }
    // v54 — the live shared chart's read-only layer (viewer mode): drawn
    // AFTER the visitor's own drawings with the exact same renderers, so
    // every tool type shows exactly as the owner drew it
    for (const d of sharedList) {
      try { drawShape(d, false); } catch (e) { /* ignore */ }
    }
    if (draft) {
      try { drawShape({ id: '__draft', type: draft.type, points: draft.points, text: draft.text }, true); }
      catch (e) { /* same for the live preview */ }
    }
    if (draft && draft.type === 'path' && draft.points.length >= 3) {
      try { drawDoneChip(); } catch (e) { doneBox = null; }
    } else if (doneBox) {
      doneBox = null;
    }
    const sel = allHidden ? null : drawings.find((d) => d.id === selectedId);
    if (sel && !locked) drawHandles(sel);
    if (hoverId && hoverId !== selectedId && !locked) {
      const hov = drawings.find((d) => d.id === hoverId);
      if (hov) drawHandles(hov, true);
    }
    ctx.restore();
    const tbSig = [selectedId || '', C.state.tool, sel ? sel.type : '',
      sel && sel.label ? sel.label.text : '', labelsVer].join('|');
    if (tbSig !== lastTbSig) { lastTbSig = tbSig; syncToolbar(); }
    if (sel) positionToolbar(sel);
    /* v60.6 — the position editor rides its shape and refreshes the
       calculator while handles drag (persist() alone never re-syncs; the
       signature gate keeps this to a few text writes per real change) */
    if (sel && posPanelFor === sel.id && !posPanel.hidden) {
      positionPosPanel(sel);
      posCalcRefresh(sel, false);
    }

    requestAnimationFrame(render);
  }

  function rendererHelpers(r, pw, ph) {
    return {
      width: r.width, height: r.height,
      paneW: (pw === undefined ? r.width : pw),
      paneH: (ph === undefined ? r.height : ph),
      timeToX: (t) => C.chartApi.timeToX(t),
      priceToY: (p) => C.chartApi.priceToY(p),
      precision: C.pricePrecision(C.getSymbol(C.state.symbolId)),
      fmt: C.fmtPrice,
    };
  }

  function drawHandles(d, soft) {
    const S = COARSE ? 7.5 : 4; // finger-sized grips on touch devices
    for (const h of getHandles(d)) {
      ctx.save();
      ctx.fillStyle = soft ? hexToRgba(ACCENT, 0.5) : '#ffffff';
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.rect(h.x - S, h.y - S, S * 2, S * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  /* v54.2 — dash style per drawing; width comes from WIDTH_PX. Called
     right before a stroke; drawShape's ctx.save()/restore() cleans up. */
  function dashStyle(d) {
    if (d.dash === 'dashed') ctx.setLineDash([7, 5]);
    else if (d.dash === 'dotted') ctx.setLineDash([2, 3.5]);
    else ctx.setLineDash([]);
  }

  function drawShape(d, isDraft) {
    const pts = d.points.map(px);
    if (pts.some((p) => p === null)) return;
    ctx.save();
    ctx.globalAlpha = isDraft ? 0.7 : 1;
    const col = d.color || DEFAULT_COLORS[d.type] || ACCENT;

    if (d.type === 'trendline') {
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.8;
      dashStyle(d);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.stroke();
      drawLabel(d);
    } else if (d.type === 'ray') {
      const r = host.getBoundingClientRect();
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.8;
      dashStyle(d);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(r.width, pts[0].y);
      ctx.stroke();
      // start marker
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, 3, 0, Math.PI * 2);
      ctx.fill();
      drawLabel(d);
    } else if (d.type === 'hline') {
      const pw = C.chartApi.paneWidth ? C.chartApi.paneWidth() : 2000;
      const prec = C.pricePrecision(C.getSymbol(C.state.symbolId));
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.4;
      ctx.setLineDash(d.dash === 'dashed' ? [7, 5] : d.dash === 'dotted' ? [2, 3.5] : [6, 4]);
      ctx.beginPath();
      ctx.moveTo(0, pts[0].y);
      ctx.lineTo(pw, pts[0].y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, 3, 0, Math.PI * 2);
      ctx.fill();
      drawChip(C.fmtPrice(d.points[0].price, prec), pw - 4, pts[0].y, col, { align: 'r', muted: true });
      drawLabel(d);
    } else if (d.type === 'vline') {
      const ph = C.chartApi.paneHeight ? C.chartApi.paneHeight() : 2000;
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.4;
      ctx.setLineDash(d.dash === 'dashed' ? [7, 5] : d.dash === 'dotted' ? [2, 3.5] : [6, 4]);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, 0);
      ctx.lineTo(pts[0].x, ph);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, 3, 0, Math.PI * 2);
      ctx.fill();
    } else if (d.type === 'arrow') {
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.9;
      dashStyle(d);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.stroke();
      const ang = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
      ctx.beginPath();
      ctx.moveTo(pts[1].x, pts[1].y);
      ctx.lineTo(pts[1].x - 11 * Math.cos(ang - 0.4), pts[1].y - 11 * Math.sin(ang - 0.4));
      ctx.lineTo(pts[1].x - 11 * Math.cos(ang + 0.4), pts[1].y - 11 * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fillStyle = col;
      ctx.fill();
      drawLabel(d);
    } else if (d.type === 'ellipse') {
      const cx = (pts[0].x + pts[1].x) / 2, cy = (pts[0].y + pts[1].y) / 2;
      const rx = Math.abs(pts[1].x - pts[0].x) / 2, ry = Math.abs(pts[1].y - pts[0].y) / 2;
      if (rx > 0.5 && ry > 0.5) {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(col, 0.10);
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = WIDTH_PX[d.width] || 1.4;
        dashStyle(d);
        ctx.stroke();
      }
      drawLabel(d);
    } else if (d.type === 'triangle') {
      if (!pts[2]) {   // draft preview — only two anchors placed yet
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[1].x, pts[1].y);
        ctx.stroke();
        ctx.restore();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.lineTo(pts[2].x, pts[2].y);
      ctx.closePath();
      ctx.fillStyle = hexToRgba(col, 0.10);
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.5;
      dashStyle(d);
      ctx.stroke();
      drawLabel(d);
    } else if (d.type === 'channel') {
      if (!pts[2]) {   // draft preview — the width anchor isn't placed yet
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[1].x, pts[1].y);
        ctx.stroke();
        ctx.restore();
        return;
      }
      const off = lineOffset(pts[0], pts[1], pts[2]);
      const q1 = { x: pts[1].x + off.x, y: pts[1].y + off.y };
      const q0 = { x: pts[0].x + off.x, y: pts[0].y + off.y };
      // fill the band between the two edges (skip while degenerate)
      if (Math.hypot(off.x, off.y) > 1) {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[1].x, pts[1].y);
        ctx.lineTo(q1.x, q1.y);
        ctx.lineTo(q0.x, q0.y);
        ctx.closePath();
        ctx.fillStyle = hexToRgba(col, 0.08);
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
      // main edge on top, thicker
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.8;
      dashStyle(d);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.stroke();
      drawLabel(d);
    } else if (d.type === 'pitchfork') {
      if (!pts[2]) {   // draft preview — handle points not placed yet
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[1].x, pts[1].y);
        ctx.stroke();
        ctx.restore();
        return;
      }
      const pw = C.chartApi.paneWidth ? C.chartApi.paneWidth() : 2000;
      // mid-point of the B–C handle and the extended median line
      const M = { x: (pts[1].x + pts[2].x) / 2, y: (pts[1].y + pts[2].y) / 2 };
      const ext = extendToEdge(pts[0], M, pw);
      if (Math.hypot(pts[1].x - pts[2].x, pts[1].y - pts[2].y) > 1) {
        const e1 = extendToEdge(pts[1], ext, pw);
        const e2 = extendToEdge(pts[2], ext, pw);
        // fill between the prongs
        ctx.beginPath();
        ctx.moveTo(pts[1].x, pts[1].y);
        ctx.lineTo(e1.x, e1.y);
        ctx.lineTo(e2.x, e2.y);
        ctx.lineTo(pts[2].x, pts[2].y);
        ctx.closePath();
        ctx.fillStyle = hexToRgba(col, 0.06);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(col, 0.75);
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
      // median line + pivots
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.7;
      dashStyle(d);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(ext.x, ext.y);
      ctx.stroke();
      ctx.fillStyle = col;
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.arc(pts[k].x, pts[k].y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      drawLabel(d);
    } else if (d.type === 'path') {
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.8;
      dashStyle(d);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
      ctx.stroke();
      // direction arrowhead — the path ends in an arrow (tip on the last
      // point, wings swept back along the final segment, same head the
      // arrow tool uses) so a drawn path reads as a flow, not just a
      // line; tracks the live preview while drafting, skipped while the
      // trailing preview still sits on the last anchor (degenerate)
      if (pts.length >= 2) {
        const pa = pts[pts.length - 2], pb = pts[pts.length - 1];
        if (Math.hypot(pb.x - pa.x, pb.y - pa.y) > 2) {
          const ang = Math.atan2(pb.y - pa.y, pb.x - pa.x);
          ctx.beginPath();
          ctx.moveTo(pb.x, pb.y);
          ctx.lineTo(pb.x - 11 * Math.cos(ang - 0.4), pb.y - 11 * Math.sin(ang - 0.4));
          ctx.lineTo(pb.x - 11 * Math.cos(ang + 0.4), pb.y - 11 * Math.sin(ang + 0.4));
          ctx.closePath();
          ctx.fillStyle = col;
          ctx.fill();
        }
      }
      // vertex dots while drafting so the placed anchors read clearly
      if (isDraft) {
        ctx.fillStyle = col;
        for (let k = 0; k < pts.length - 1; k++) {
          ctx.beginPath();
          ctx.arc(pts[k].x, pts[k].y, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      drawLabel(d);
    } else if (d.type === 'rect') {
      const x = Math.min(pts[0].x, pts[1].x);
      const y = Math.min(pts[0].y, pts[1].y);
      const w = Math.abs(pts[1].x - pts[0].x);
      const h = Math.abs(pts[1].y - pts[0].y);
      ctx.fillStyle = hexToRgba(col, 0.10);
      ctx.strokeStyle = col;
      ctx.lineWidth = WIDTH_PX[d.width] || 1.4;
      dashStyle(d);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      drawLabel(d);
    } else if (d.type === 'fib') {
      drawFib(d, pts);
      drawLabel(d);
    } else if (d.type === 'measure') {
      drawMeasure(d, pts);
    } else if (d.type === 'long' || d.type === 'short') {
      drawPosition(d, pts);
      drawLabel(d);
    } else if (d.type === 'text' || d.type === 'textbox') {
      drawText(d, pts[0]);
    }
    ctx.restore();
  }

  function drawFib(d, pts) {
    // fib covers exactly the dragged x-range — levels and the golden
    // pocket band stop at the outer anchor instead of running to the
    // chart's right edge
    const xStart = Math.min(pts[0].x, pts[1].x);
    const xEnd = Math.max(pts[0].x, pts[1].x);
    const p1 = d.points[0].price, p2 = d.points[1].price;
    const prec = C.pricePrecision(C.getSymbol(C.state.symbolId));
    const col = d.color || DEFAULT_COLORS.fib;

    // golden pocket band between 0.7 and 0.79 (only when both are in the set)
    const levels = d.levels && d.levels.length ? d.levels : defaultLevels();
    const has = (v) => levels.some((q) => Math.abs(q - v) < 1e-9);
    const y07 = has(0.7) ? C.chartApi.priceToY(p2 + 0.7 * (p1 - p2)) : null;
    const y079 = has(0.79) ? C.chartApi.priceToY(p2 + 0.79 * (p1 - p2)) : null;
    if (y07 !== null && y079 !== null) {
      ctx.fillStyle = hexToRgba(col, 0.10);
      ctx.fillRect(xStart, Math.min(y07, y079), xEnd - xStart, Math.abs(y079 - y07));
    }

    // connector between anchors
    ctx.strokeStyle = GRAY;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const f of levels) {
      const price = p2 + f * (p1 - p2);
      const y = C.chartApi.priceToY(price);
      if (y === null) continue;
      const isGold = f === 0.7 || f === 0.79;
      ctx.strokeStyle = isGold ? col : GRAY;
      ctx.lineWidth = isGold ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(xStart, y);
      ctx.lineTo(xEnd, y);
      ctx.stroke();

      // label
      const label = `${f.toFixed(2)}  ${C.fmtPrice(price, prec)}`;
      ctx.font = '10px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = isGold ? hexToRgba(col, 0.9) : CHIP_BG;   // theme-aware (v58)
      ctx.fillRect(xStart, y - 12, tw + 8, 12);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, xStart + 4, y - 2.5);
    }
  }

  /** small rounded pill — used by the measure + position tools */
  function drawChip(text, x, y, color, opts) {
    opts = opts || {};
    ctx.font = '700 10px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    const tw = ctx.measureText(text).width;
    const w = tw + 10, h = 14;
    let px0 = x - (opts.align === 'r' ? w : opts.align === 'l' ? 0 : w / 2);
    const paneW = C.chartApi.paneWidth ? C.chartApi.paneWidth() : 2000;
    const paneH = C.chartApi.paneHeight ? C.chartApi.paneHeight() : 2000;
    px0 = Math.min(Math.max(2, px0), Math.max(2, paneW - w - 2));
    const py0 = Math.min(Math.max(2, y - h / 2), Math.max(2, paneH - h - 2));
    roundRectPath(px0, py0, w, h, 4);
    if (opts.muted) {
      ctx.fillStyle = LABEL_BG;
      ctx.fill();
      ctx.strokeStyle = hexToRgba(color, 0.55);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = color;
    } else {
      ctx.fillStyle = color;
      ctx.fill();
      ctx.fillStyle = '#ffffff';
    }
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px0 + 5, py0 + h / 2 + 0.5);
    ctx.textBaseline = 'alphabetic';
  }

  /** seconds → compact human duration (45m · 3h 20m · 2d 5h) */
  function fmtDuration(sec) {
    sec = Math.round(sec);
    if (sec < 60) return sec + 's';
    const m = Math.round(sec / 60);
    if (m < 60) return m + 'm';
    const h = Math.floor(sec / 3600), mm = Math.round((sec % 3600) / 60);
    if (h < 24) return mm ? h + 'h ' + mm + 'm' : h + 'h';
    const d = Math.floor(sec / 86400), hh = Math.round((sec % 86400) / 3600);
    return hh ? d + 'd ' + hh + 'h' : d + 'd';
  }

  /** price / %, bars and calendar time between two clicks */
  function drawMeasure(d, pts) {
    const col = d.color || DEFAULT_COLORS.measure || ACCENT;
    const x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x);
    const y0 = Math.min(pts[0].y, pts[1].y), y1 = Math.max(pts[0].y, pts[1].y);
    ctx.fillStyle = hexToRgba(col, 0.10);
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.setLineDash([]);
    // direction arrow p0 → p1
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.stroke();
    const ang = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
    ctx.beginPath();
    ctx.moveTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[1].x - 8 * Math.cos(ang - 0.42), pts[1].y - 8 * Math.sin(ang - 0.42));
    ctx.lineTo(pts[1].x - 8 * Math.cos(ang + 0.42), pts[1].y - 8 * Math.sin(ang + 0.42));
    ctx.closePath();
    ctx.fillStyle = col;
    ctx.fill();
    // stats chips
    const prec = C.pricePrecision(C.getSymbol(C.state.symbolId));
    const dP = d.points[1].price - d.points[0].price;
    const pct = d.points[0].price !== 0 ? (dP / d.points[0].price) * 100 : 0;
    const t0 = d.points[0].time, t1 = d.points[1].time;
    const tfSec = (C.getTf(C.state.tf) || {}).seconds || 3600;
    const bars = Math.max(0, Math.round((t1 - t0) / tfSec));
    const l1 = (dP >= 0 ? '+' : '') + C.fmtPrice(dP, prec) + ' (' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%)';
    const l2 = bars + (bars === 1 ? ' bar' : ' bars') + ' \u00b7 ' + fmtDuration(Math.max(0, t1 - t0));
    drawChip(l1, (x0 + x1) / 2, y0 - 10, dP >= 0 ? POS_UP : POS_DOWN);
    drawChip(l2, (x0 + x1) / 2, y1 + 10, col, { muted: true });
  }

  /** TradingView-style position tool: entry line, profit & risk zones,
   *  RR ratio chip and draggable entry / stop / target handles.
   *  v60.6 — the two zones are customizable per drawing: `profColor` /
   *  `riskColor` pin a chosen color; '' / unset follows the theme — the
   *  POS_UP / POS_DOWN defaults re-resolve on EVERY frame, so a theme
   *  switch recolors unpinned zones live with no extra plumbing. */
  function drawPosition(d, pts) {
    const isLong = d.type === 'long';
    const entry = d.points[0].price;
    const stop = d.points[1].price;
    const target = d.target == null ? entry + (entry - stop) : d.target;
    const col = d.color || (isLong ? POS_UP : POS_DOWN);
    const profC = d.profColor || POS_UP;
    const riskC = d.riskColor || POS_DOWN;
    const yE = C.chartApi.priceToY(entry);
    const yS = C.chartApi.priceToY(stop);
    const yT = C.chartApi.priceToY(target);
    if (yE === null || yS === null || yT === null) return;
    const x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x);
    const prec = C.pricePrecision(C.getSymbol(C.state.symbolId));
    const pTop = Math.min(yE, yT), pBot = Math.max(yE, yT);   // profit zone
    const rTop = Math.min(yE, yS), rBot = Math.max(yE, yS);   // risk zone
    ctx.fillStyle = hexToRgba(profC, 0.14);
    ctx.fillRect(x0, pTop, x1 - x0, pBot - pTop);
    ctx.strokeStyle = hexToRgba(profC, 0.8);
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, pTop, x1 - x0, pBot - pTop);
    ctx.fillStyle = hexToRgba(riskC, 0.13);
    ctx.fillRect(x0, rTop, x1 - x0, rBot - rTop);
    ctx.strokeStyle = hexToRgba(riskC, 0.8);
    ctx.strokeRect(x0, rTop, x1 - x0, rBot - rTop);
    // entry line
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x0, yE);
    ctx.lineTo(x1, yE);
    ctx.stroke();
    const risk = Math.abs(entry - stop);
    const rr = risk > 1e-12 ? Math.abs(target - entry) / risk : 0;
    drawChip((isLong ? 'Long position' : 'Short position') + ' \u00b7 RR 1:' + rr.toFixed(1),
      (x0 + x1) / 2, Math.min(pTop, rTop) - 10, col);
    drawChip(C.fmtPrice(target, prec), x1 - 4, yT, profC, { align: 'r' });
    drawChip(C.fmtPrice(entry, prec), x1 - 4, yE, col, { align: 'r' });
    drawChip(C.fmtPrice(stop, prec), x1 - 4, yS, riskC, { align: 'r' });
  }

  function drawText(d, p) {
    const sizeMap = { s: 10, m: 12, l: 16, xl: 20 };
    const fs = sizeMap[d.size] || 12;
    const lh = Math.round(fs * 1.34);
    ctx.font = fs + 'px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    ctx.textBaseline = 'top';
    const lines = String(d.text || '').split('\n');
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 12;
    const h = lines.length * lh + 8;
    textBoxes.set(d.id, { x: p.x, y: p.y, w: w, h: h });

    if (d.type === 'textbox') {
      ctx.fillStyle = LABEL_BG;
      ctx.strokeStyle = d.color ? hexToRgba(d.color, 0.7) : BOX_STROKE;   // theme-aware (v58)
      ctx.lineWidth = 1;
      roundRectPath(p.x, p.y, w, h, 4);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = d.color || INK;
    lines.forEach((l, i) => ctx.fillText(l, p.x + 6, p.y + 5 + i * lh));
  }

  // ------------------------------------------------------------------
  // Extras + bus
  // ------------------------------------------------------------------
  C.drawings = {
    registerExtraRenderer(fn) { extraRenderers.push(fn); },
    /** v54 — live shared charts (viewer mode): replace the read-only
     *  overlay list the owner publishes. Pass [] to clear. */
    setShared(list) {
      sharedList = Array.isArray(list) ? list : [];
      markDirty();
    },
    /** v59.4 — cloud sync pulled fresh drawings into the store: re-read
     *  the current symbol's list and repaint in place (no page reload). */
    refreshFromStore: reloadForSymbol,
    /** v59.4 — non-destructive hide-all view toggle (chart right-click
     *  menu). Session-only by design: never persisted, never synced. */
    setAllHidden(v) {
      allHidden = !!v;
      selectedId = null;
      hoverId = null;
      syncToolbar();
      markDirty();
    },
    isAllHidden() { return allHidden; },
    /** v58 — quick-add from the chart right-click menu: a horizontal or
     *  vertical line at an exact level/time. Applies the tool's saved
     *  template (color/width/dash) exactly like drawing it by hand.
     *  Returns true when the drawing was committed. */
    addAt(type, anchor) {
      if (type !== 'hline' && type !== 'vline') return false;
      if (!anchor || !Number.isFinite(anchor.price) || !anchor.time) return false;
      commit({ id: uid(), type: type, points: [{ time: anchor.time, price: anchor.price }] });
      return true;
    },
    markDirty: markDirty,
    clearAll: clearAll,
    undo: doUndo,
    redo: doRedo,
  };

  // Bar data / timeframe changes re-project every drawing through the
  // live time+price mapping — the overlay only needs a repaint. Position
  // boxes keep their absolute time span across timeframes on their own
  // (see the NOTE above persist()).
  C.on('chart-bars-updated', () => { markDirty(); });
  C.on('symbol-changed', () => { reloadForSymbol(); });
  C.on('chart-reset', () => { selectedId = null; draft = null; drag = null; syncToolbar(); markDirty(); });
  // v58 — theme switch: follow the ink, flip stored colors that would go
  // invisible, rebuild the swatch row, repaint the overlay.
  if (window.CXTheme) CXTheme.onChange(function (t) {
    const toDark = t === 'dark';
    applyThemeInk();
    adaptStoredColors(toDark);
    for (const d of drawings) {
      if (d.color) d.color = CXTheme.adaptColor(d.color, toDark);
      /* v60.6 — pinned zone colors flip across the ink extreme like every
         other stored color (adaptStoredColors already handles the persisted
         copy via adaptJson); unpinned zones ('') keep following POS_UP /
         POS_DOWN on their own — they were re-resolved by applyThemeInk. */
      if (d.profColor) d.profColor = CXTheme.adaptColor(d.profColor, toDark);
      if (d.riskColor) d.riskColor = CXTheme.adaptColor(d.riskColor, toDark);
    }
    for (const d of sharedList) {
      if (d.color) d.color = CXTheme.adaptColor(d.color, toDark);
      if (d.profColor) d.profColor = CXTheme.adaptColor(d.profColor, toDark);
      if (d.riskColor) d.riskColor = CXTheme.adaptColor(d.riskColor, toDark);
    }
    rebuildSwatches();
    resetPersistCache();
    syncToolbar();
    syncPosPanel();   // v60.6 — theme-following chips re-preview the new theme color
    const pickEl = document.getElementById('labels-pick');
    if (pickEl && !pickEl.hidden && typeof renderLabelsPick === 'function') renderLabelsPick();
    markDirty();
  });
  window.addEventListener('resize', markDirty);

  // toast helper shared (defined in ui.js; fallback here)
  function toast(msg) {
    if (window.COREX.ui && COREX.ui.toast) COREX.ui.toast(msg);
  }

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------
  reloadForSymbol();
  resizeCanvas();
  requestAnimationFrame(render);
})();
