/* =========================================================================
 * COREX Terminal — theme.js (v58.0)
 * Single-terminal theme engine. The Light and Dark editions are merged:
 * this file owns the active theme ("light" | "dark"), persists it, applies
 * it pre-paint (via the inline boot script in the HTML) and exposes the
 * runtime API every theme-aware module reads:
 *
 *   CXTheme.get()        -> 'light' | 'dark'
 *   CXTheme.isDark()     -> bool
 *   CXTheme.set(t)       -> switch theme (emits COREX.bus 'theme-changed'
 *                           + every onChange listener, bumps meta
 *                           theme-color, flashes the .cx-anim transition)
 *   CXTheme.toggle()     -> light <-> dark
 *   CXTheme.onChange(fn) -> subscribe (fn(toTheme, fromTheme))
 *   CXTheme.adaptColor(c, toDark) -> flip near-ink colors so drawings,
 *                           labels and palettes never turn invisible on a
 *                           theme switch (hue preserved, lightness mirrored)
 *   CXTheme.adaptJson(o, toDark)  -> deep-walk a persisted structure and
 *                           adapt every color-like string in place
 *
 * It also performs the one-time storage migration from the old dark
 * edition (corexdark_* keys) to the unified corex_* keys — existing
 * users of either edition keep their instruments, settings, drawings,
 * label templates and shares without doing anything.
 * ========================================================================= */
(function () {
  'use strict';

  var LS = 'corex_theme';
  var root = document.documentElement;

  // ?theme=light|dark — used by the legacy /light|dark/chart redirect
  // stubs, the PHP entry gates and old shared-chart rescue links.
  var forced = null;
  try {
    var q = new URLSearchParams(location.search).get('theme');
    if (q === 'light' || q === 'dark') forced = q;
  } catch (e) { /* ancient browser */ }

  function stored() {
    try { return localStorage.getItem(LS); } catch (e) { return null; }
  }

  var theme = forced || stored() || 'light';
  if (theme !== 'light' && theme !== 'dark') theme = 'light';
  try { localStorage.setItem(LS, theme); } catch (e) { /* private mode */ }
  root.dataset.theme = theme; // the inline boot script already did this; keep in sync

  /* ------------------------------------------------------------------
   * Smart color adaptation — the core of the "nothing becomes invisible"
   * guarantee. A color is only flipped when it sits at the ink extreme of
   * the OLD theme (very dark on light / very light on dark); mid-tone and
   * saturated colors (reds, greens, blues, grays) pass through untouched.
   * Lightness is mirrored around 0.5 while hue and saturation are kept,
   * so near-black navy ink becomes near-white silver-blue, not gray soup.
   * The test is symmetric and idempotent — switching back and forth never
   * drifts the color.
   * ------------------------------------------------------------------ */
  function parseColor(s) {
    var str = String(s == null ? '' : s).trim().toLowerCase();
    var m;
    function hx(h) { return parseInt(h, 16); }
    if ((m = /^#([0-9a-f]{3})$/.exec(str))) {
      return { r: hx(m[1][0] + m[1][0]), g: hx(m[1][1] + m[1][1]), b: hx(m[1][2] + m[1][2]), a: 1, fmt: 'hex6' };
    }
    if ((m = /^#([0-9a-f]{4})$/.exec(str))) {
      return { r: hx(m[1][0] + m[1][0]), g: hx(m[1][1] + m[1][1]), b: hx(m[1][2] + m[1][2]), a: hx(m[1][3] + m[1][3]) / 255, fmt: 'hex8' };
    }
    if ((m = /^#([0-9a-f]{6})$/.exec(str))) {
      return { r: hx(m[1].slice(0, 2)), g: hx(m[1].slice(2, 4)), b: hx(m[1].slice(4, 6)), a: 1, fmt: 'hex6' };
    }
    if ((m = /^#([0-9a-f]{8})$/.exec(str))) {
      return { r: hx(m[1].slice(0, 2)), g: hx(m[1].slice(2, 4)), b: hx(m[1].slice(4, 6)), a: hx(m[1].slice(6, 8)) / 255, fmt: 'hex8' };
    }
    if ((m = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*[,/]\s*([\d.]+)?\s*\)$/.exec(str))) {
      return {
        r: Math.min(255, +m[1]), g: Math.min(255, +m[2]), b: Math.min(255, +m[3]),
        a: m[4] === undefined ? 1 : Math.max(0, Math.min(1, parseFloat(m[4]))),
        fmt: str.charAt(3) === 'a' ? 'rgba' : 'rgb',
      };
    }
    return null;
  }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var h = 0, s = 0, l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: h, s: s * 100, l: l * 100 };
  }
  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(100, s)) / 100; l = Math.max(0, Math.min(100, l)) / 100;
    var c = (1 - Math.abs(2 * l - 1)) * s;
    var x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    var m = l - c / 2;
    var r, g, b;
    if (h < 60) { r = c; g = x; b = 0; }
    else if (h < 120) { r = x; g = c; b = 0; }
    else if (h < 180) { r = 0; g = c; b = x; }
    else if (h < 240) { r = 0; g = x; b = c; }
    else if (h < 300) { r = x; g = 0; b = c; }
    else { r = c; g = 0; b = x; }
    return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
  }
  function b2(v) { var s = Math.round(v).toString(16); return s.length < 2 ? '0' + s : s; }
  function adaptColor(c, toDark) {
    var p = parseColor(c);
    if (!p) return c;                                   // named colors / gradients pass through
    var hsl = rgbToHsl(p.r, p.g, p.b);
    var L = hsl.l / 100;
    var flip = (toDark && L < 0.30) || (!toDark && L > 0.72);
    if (!flip) return c;
    var rgb = hslToRgb(hsl.h, hsl.s, (1 - L) * 100);
    if (p.fmt === 'rgb' || p.fmt === 'rgba') {
      var alpha = p.a === 1 ? '' : ', ' + String(+p.a.toFixed(3));
      return p.fmt + '(' + Math.round(rgb.r) + ', ' + Math.round(rgb.g) + ', ' + Math.round(rgb.b) + alpha + ')';
    }
    var out = '#' + b2(rgb.r) + b2(rgb.g) + b2(rgb.b);
    if (p.fmt === 'hex8') out += b2(p.a * 255);
    return out;
  }
  function looksLikeColor(s) { return parseColor(s) != null; }
  function adaptJson(v, toDark) {
    if (typeof v === 'string') return looksLikeColor(v) ? adaptColor(v, toDark) : v;
    if (Array.isArray(v)) {
      for (var i = 0; i < v.length; i++) v[i] = adaptJson(v[i], toDark);
      return v;
    }
    if (v && typeof v === 'object') {
      for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) v[k] = adaptJson(v[k], toDark);
      return v;
    }
    return v;
  }

  /* ------------------------------------------------------------------
   * One-time storage migration — old dark edition (corexdark_*) ->
   * unified keys (corex_*). Only fills keys that do not exist yet, so a
   * device that used both editions keeps its light-edition data as the
   * primary and the dark originals are never deleted (rollback-safe).
   * Palette keys stay theme-scoped on purpose: each theme remembers its
   * own candle customization (chart.js reads the matching key).
   * ------------------------------------------------------------------ */
  var MIGRATE = [
    'symbols_v1', 'settings_v1', 'shares_v1',
    'drawings_v1', 'drawings_v1_fib', 'drawings_v1_tmpl_v1',
    'drawings_v1_labels_v1', 'drawings_v1_lock', 'drawings_v1_ltpl_open',
  ];
  (function migrate() {
    try {
      for (var i = 0; i < MIGRATE.length; i++) {
        var k = 'corex_' + MIGRATE[i], dk = 'corexdark_' + MIGRATE[i];
        if (localStorage.getItem(k) == null && localStorage.getItem(dk) != null) {
          localStorage.setItem(k, localStorage.getItem(dk));
        }
      }
    } catch (e) { /* quota / private mode */ }
  })();

  /* ------------------------------------------------------------------
   * Runtime API
   * ------------------------------------------------------------------ */
  var listeners = [];
  var animTimer = null;

  function applyMeta() {
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', theme === 'dark' ? '#0b0f16' : '#ffffff');
    // v58.1 — theme-aware favicons: every chart page carries both sets
    // (data-light / data-dark on the icon links); this keeps them in sync
    // on every switch. The pre-paint boot script already picked the right
    // set at parse time — this only fires on later toggles.
    try {
      var favs = document.querySelectorAll('link[data-cx-fav]');
      var want = theme === 'dark' ? 'data-dark' : 'data-light';
      for (var i = 0; i < favs.length; i++) {
        var href = favs[i].getAttribute(want);
        if (href && favs[i].getAttribute('href') !== href) favs[i].setAttribute('href', href);
      }
      // v58.1 — theme-aware brand tile (top-bar logo): swap the img src the
      // same way (white CX tile on light, black CX tile on dark)
      var logos = document.querySelectorAll('img[data-cx-logo]');
      for (var j = 0; j < logos.length; j++) {
        var src = logos[j].getAttribute(want);
        if (src && logos[j].getAttribute('src') !== src) logos[j].setAttribute('src', src);
      }
    } catch (e) { /* head not ready / private mode */ }
    var btn = document.getElementById('theme-btn');
    if (btn) {
      btn.classList.toggle('on-dark', theme === 'dark');
      btn.setAttribute('aria-pressed', String(theme === 'dark'));
      btn.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    }
  }

  function set(t) {
    if (t !== 'light' && t !== 'dark') return;
    var prev = theme;
    if (prev === t) return;
    theme = t;
    try { localStorage.setItem(LS, t); } catch (e) { /* ignore */ }
    root.dataset.theme = t;
    applyMeta();
    // smooth chrome transition — one class, briefly, so nothing animates
    // forever. v59: the window matches the slower premium cross-fade in
    // style.css (0.45s fades + a 0.5s chart dissolve) so the class never
    // drops mid-animation.
    root.classList.add('cx-anim');
    if (animTimer) clearTimeout(animTimer);
    animTimer = setTimeout(function () { root.classList.remove('cx-anim'); animTimer = null; }, 640);
    // module hooks (chart.js palette, drawings.js ink + stored-color flip, …)
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](t, prev); } catch (e) { /* one bad listener must not stop the rest */ }
    }
    if (window.COREX && COREX.bus && COREX.bus.dispatchEvent) {
      try {
        COREX.bus.dispatchEvent(new CustomEvent('theme-changed', { detail: { from: prev, to: t } }));
      } catch (e) { /* older engines */ }
    }
  }

  window.CXTheme = {
    get: function () { return theme; },
    isDark: function () { return theme === 'dark'; },
    set: set,
    toggle: function () { set(theme === 'dark' ? 'light' : 'dark'); },
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    adaptColor: adaptColor,
    adaptJson: adaptJson,
  };

  applyMeta();
  function bindBtn() {
    applyMeta();
    var btn = document.getElementById('theme-btn');
    if (btn && !btn.dataset.cxThemeBound) {
      btn.dataset.cxThemeBound = '1';
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        window.CXTheme.toggle();
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindBtn);
  else bindBtn();
})();
