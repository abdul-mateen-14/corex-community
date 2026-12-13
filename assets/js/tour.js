/* CoreX terminal tour — first-visit guided walkthrough (shared by both editions).
 * Zero dependencies, zero network. Styles itself from the edition's CSS variables
 * (--panel/--text/--border/--gold/…) so dark and light are both correct.
 * Highlights: #symbol-btn, #tf-group, #tools-window, #ind-btn, #paper-btn,
 * #replay-btn, #tw-more, #settings-btn, #alerts-btn, #trade-btn, #side, #rail,
 * .cx-pip-launcher — every step silently skips if its target is absent or
 * hidden (category pages, disabled Pip, collapsed rail on mobile…).
 * Auto-starts once per device (localStorage 'cx-tour-done'), guarded per
 * browser session (sessionStorage) so page hops never nag. Replayable from
 * Tools → "…" → Welcome tour, and via window.CoreXTour.start().
 * v20261109a */
(function () {
  'use strict';

  var DONE_KEY = 'cx-tour-done';
  var SESS_KEY = 'cx-tour-page-seen';
  var Z = 2147482500;

  /* ---------- steps ---------- */
  var STEPS = [
    { el: null, t: 'Welcome to CoreX', b: 'A 60-second tour — where everything lives and what it does. Use the arrow buttons, or press Esc to leave anytime. You can replay this tour from Tools → "…" → Welcome tour.' },
    { el: '#symbol-btn', t: 'Pick your instrument', b: 'Every market lives here: 1,300+ crypto pairs, all OANDA forex, commodities, stocks and indices. Search by name or ticker and jump straight to its chart.', place: 'bottom' },
    { el: '#tf-group', t: 'One tap = new timeframe', b: 'From 1 second to 1 week on every chart. On a keyboard you can simply type "4h" or "1d" — TradingView-style shortcuts are built in.', place: 'bottom' },
    { el: '#tools-window', t: 'The Tools window', b: 'Drawings, chart types (candles, hollow, line, bars, area, Heikin Ashi), studies and actions in one floating panel. Drag the grip to move it; the chevron collapses it to a pill.', place: 'left' },
    { el: '#ind-btn', t: 'Add studies', b: 'EMA, Bollinger, RSI, MACD, VWAP and more — stack as many as you like. Your layout is remembered, and the optional Cloud sync carries it across devices.', place: 'bottom' },
    { el: '#paper-btn', t: 'Practice without risk', b: 'Paper trades on live prices — balance, margin, leverage, SL/TP, liquidation. All simulated in your browser, nothing to sign up for.', place: 'left' },
    { el: '#replay-btn', t: 'Bar replay', b: 'Rewind to any point in history and step or auto-play forward bar by bar — rehearse entries exactly as they happened. Paper orders fill along the replay, so it doubles as a backtester.', place: 'left' },
    { el: '#tw-more', t: 'The "…" menu', b: 'Embed the chart on any website, repaint the chart colors, fit all data, jump to realtime, fullscreen, clear studies, delete drawings, reset — plus "Welcome tour" to see this again.', place: 'left' },
    { el: '#settings-btn', t: 'Chart settings', b: 'The gear opens the full settings panel: scale mode, grid, magnet crosshair, watermark, order-flow tuning, deep-flow modules, the Pip assistant (turn it off here if you don\'t use it) and settings backup/restore.', place: 'left' },
    { el: '#alerts-btn', t: 'Alerts that reach you', b: 'Price crosses, 24h % moves and perp funding — beep + popup, optional lock-screen push per device, and a watchlist that follows you across market pages.', place: 'bottom' },
    { el: '#trade-btn', t: 'Trade from the chart', b: 'Binance, Bybit, OKX, Bitget, MEXC and MT5 — keys are signed in your browser and never leave your device. Demo accounts and testnet-first by default.', place: 'bottom' },
    { el: '#side', t: 'Trend Finder & News', b: 'Every asset rated Strong Sell → Strong Buy across six timeframes (EMA20/50, RSI, MACD), plus the ForexFactory calendar filtered to your instrument. On mobile these live in the bottom tabs.', place: 'right' },
    { el: '#rail', t: 'Markets & instruments', b: 'Dedicated pages for crypto, forex, commodities and stocks, plus the instrument list for this terminal. The edge arrows collapse the panels when you want the chart full-width.', place: 'right' },
    { el: '.cx-pip-launcher', t: 'Pip — your on-page buddy', b: 'Ask about this page, get honest trend reads and calendar digests — plus OS Messages: end-to-end encrypted chat without leaving CoreX. Don\'t use it? Chart settings → Assistant → turn Pip off.', place: 'left', optional: true },
    { el: null, t: 'You\'re set', b: 'That\'s the whole terminal — free, no account, and open source under the Aegis Ecosystem. Start with any symbol; this tour stays available in Tools → "…" → Welcome tour.' }
  ];

  /* ---------- state ---------- */
  var overlay = null, spot = null, card = null;
  var cur = -1, open = false, timer = null;
  var lastFocus = null;

  function lsOK(key, val) {
    try {
      if (arguments.length === 1) return localStorage.getItem(key);
      if (val === null) { localStorage.removeItem(key); return; }
      localStorage.setItem(key, val);
    } catch (e) {}
  }
  function ssOK(key, val) {
    try {
      if (arguments.length === 1) return sessionStorage.getItem(key);
      sessionStorage.setItem(key, val);
    } catch (e) {}
  }

  function build() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'cx-tour';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'CoreX guided tour');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:' + Z + ';';

    spot = document.createElement('div');
    spot.style.cssText = 'position:fixed;z-index:' + (Z + 1) + ';border-radius:12px;box-shadow:0 0 0 9999px rgba(8,10,14,.62);outline:2px solid var(--gold,#f0b90b);outline-offset:3px;transition:all .28s ease;pointer-events:none;';
    overlay.appendChild(spot);

    card = document.createElement('div');
    card.style.cssText = 'position:fixed;z-index:' + (Z + 2) + ';width:min(340px,calc(100vw - 28px));background:var(--panel-2,var(--panel,rgba(18,21,27,.96)));border:1px solid var(--border,rgba(255,255,255,.12));border-radius:16px;padding:18px 18px 14px;color:var(--text,#e8ebf0);font-family:inherit;box-shadow:0 24px 64px -18px rgba(0,0,0,.6);transition:all .28s ease;';

    var x = document.createElement('button');
    x.type = 'button';
    x.textContent = 'Skip tour';
    x.setAttribute('aria-label', 'Skip the tour');
    x.style.cssText = 'position:absolute;top:10px;right:12px;border:0;background:none;color:var(--text-2,#9aa3b2);font-size:11.5px;font-weight:600;cursor:pointer;padding:4px 6px;border-radius:8px;font-family:inherit;';
    x.addEventListener('click', function () { end(true); });
    card.appendChild(x);

    var h = document.createElement('h3');
    h.id = 'cx-tour-title';
    h.style.cssText = 'margin:0 44px 8px 0;font-size:15.5px;letter-spacing:-.01em;color:var(--text,#f4f6f7);';
    card.appendChild(h);
    card.setAttribute('aria-labelledby', 'cx-tour-title');

    var p = document.createElement('p');
    p.style.cssText = 'margin:0;font-size:12.8px;line-height:1.65;color:var(--text-2,var(--muted,#9aa3b2));';
    card.appendChild(p);

    var foot = document.createElement('div');
    foot.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:14px;';
    var n = document.createElement('span');
    n.style.cssText = 'font-size:11px;font-weight:700;color:var(--text-2,#9aa3b2);letter-spacing:.06em;margin-right:auto;font-variant-numeric:tabular-nums;';
    foot.appendChild(n);

    var back = document.createElement('button');
    back.type = 'button'; back.textContent = 'Back';
    back.style.cssText = btnStyle(false);
    back.addEventListener('click', function () { go(cur - 1); });
    foot.appendChild(back);

    var next = document.createElement('button');
    next.type = 'button'; next.textContent = 'Next';
    next.style.cssText = btnStyle(true);
    next.addEventListener('click', function () { go(cur + 1, true); });
    foot.appendChild(next);

    card.appendChild(foot);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  function btnStyle(primary) {
    var base = 'border-radius:10px;font-size:12.5px;font-weight:700;cursor:pointer;padding:8px 14px;font-family:inherit;';
    return primary
      ? base + 'border:1px solid var(--gold,#f0b90b);background:var(--gold,#f0b90b);color:#14161b;'
      : base + 'border:1px solid var(--border,rgba(255,255,255,.14));background:none;color:var(--text,#e8ebf0);';
  }

  function visible(el) {
    if (!el) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    var r = el.getBoundingClientRect();
    return !!(r.width > 4 && r.height > 4);
  }

  function findStep(from, dir) {
    var i = from;
    while (i >= 0 && i < STEPS.length) {
      var s = STEPS[i];
      if (!s.el) return i;
      var el = document.querySelector(s.el);
      if (visible(el)) return i;
      i += dir || 1;
    }
    return -1;
  }

  function position() {
    if (!open || cur < 0) return;
    var s = STEPS[cur];
    var el = s.el ? document.querySelector(s.el) : null;
    if (el && visible(el)) {
      var r = el.getBoundingClientRect();
      var pad = 8;
      spot.style.display = 'block';
      spot.style.left = (r.left - pad) + 'px';
      spot.style.top = (r.top - pad) + 'px';
      spot.style.width = (r.width + pad * 2) + 'px';
      spot.style.height = (r.height + pad * 2) + 'px';
      placeCard(r, s.place);
    } else {
      /* centered card, no spotlight */
      spot.style.display = 'none';
      var vw = window.innerWidth, vh = window.innerHeight;
      var cw = Math.min(340, vw - 28);
      card.style.left = Math.max(14, (vw - cw) / 2) + 'px';
      card.style.top = Math.max(14, vh * 0.28) + 'px';
    }
  }

  function placeCard(r, pref) {
    var vw = window.innerWidth, vh = window.innerHeight;
    var cw = card.offsetWidth || 320, ch = card.offsetHeight || 220;
    var gap = 14;
    var x, y;
    var fits = function (side, space) { return space > (side === 'left' || side === 'right' ? cw + gap : ch + gap); };
    if (pref === 'left' && fits('left', r.left)) { x = r.left - cw - gap; y = r.top + r.height / 2 - ch / 2; }
    else if (pref === 'right' && fits('right', vw - r.right)) { x = r.right + gap; y = r.top + r.height / 2 - ch / 2; }
    else if (pref === 'bottom' && fits('bottom', vh - r.bottom)) { x = r.left + r.width / 2 - cw / 2; y = r.bottom + gap; }
    else if (fits('top', r.top)) { x = r.left + r.width / 2 - cw / 2; y = r.top - ch - gap; }
    else if (fits('bottom', vh - r.bottom)) { x = r.left + r.width / 2 - cw / 2; y = r.bottom + gap; }
    else if (fits('left', r.left)) { x = r.left - cw - gap; y = r.top + r.height / 2 - ch / 2; }
    else { x = r.left + r.width / 2 - cw / 2; y = r.top + r.height / 2 - ch / 2; }
    card.style.left = Math.max(14, Math.min(vw - cw - 14, x)) + 'px';
    card.style.top = Math.max(14, Math.min(vh - ch - 14, y)) + 'px';
  }

  function go(idx, fromNext) {
    if (idx >= STEPS.length || idx === -1 && fromNext) { end(false); return; }
    if (idx < 0) idx = 0;
    var i = findStep(idx, 1);
    if (i === -1) { end(false); return; }
    cur = i; open = true;
    var s = STEPS[cur];
    card.querySelector('h3').textContent = s.t;
    card.querySelector('p').textContent = s.b;
    card.querySelector('span').textContent = (cur + 1) + ' / ' + STEPS.length;
    var back = card.querySelectorAll('button')[1];
    var next = card.querySelectorAll('button')[2];
    back.style.display = cur === 0 ? 'none' : '';
    next.textContent = cur >= STEPS.length - 1 ? 'Finish' : 'Next';
    if (s.el) {
      var el = document.querySelector(s.el);
      try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { el.scrollIntoView(); }
      clearTimeout(timer);
      timer = setTimeout(position, 320);
    }
    position();
  }

  function onReposition() { if (open) position(); }

  function start() {
    if (open) return;
    lastFocus = document.activeElement;
    build();
    open = true;
    lsOK(DONE_KEY, '1');
    ssOK(SESS_KEY, '1');
    window.addEventListener('resize', onReposition, { passive: true });
    window.addEventListener('scroll', onReposition, { passive: true, capture: true });
    document.addEventListener('keydown', onKey, true);
    go(0);
  }

  function end(done) {
    if (!open) return;
    open = false;
    clearTimeout(timer);
    try { overlay.parentNode.removeChild(overlay); } catch (e) {}
    overlay = spot = card = null;
    window.removeEventListener('resize', onReposition);
    window.removeEventListener('scroll', onReposition, true);
    document.removeEventListener('keydown', onKey, true);
    if (done) lsOK(DONE_KEY, '1');
    try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) {}
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); end(true); }
    else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); go(cur + 1, true); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(cur - 1); }
  }

  /* ---------- replay entry: Tools → "…" menu ---------- */
  function addMenuItem() {
    var menu = document.getElementById('tw-more-menu');
    if (!menu || document.getElementById('tw-tour')) return;
    var b = document.createElement('button');
    b.className = 'tw-mi';
    b.id = 'tw-tour';
    b.type = 'button';
    b.title = 'Guided tour — where everything lives';
    b.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M9.8 8.6c.5-1.2 1.6-1.9 3-1.7 1.5.2 2.5 1.2 2.4 2.5-.1 1.9-2.8 2-2.8 3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="12" cy="16.6" r="1" fill="currentColor"/></svg> Welcome tour';
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      menu.hidden = true;
      start();
    });
    menu.insertBefore(b, menu.firstChild);
  }

  /* ---------- auto-start: first visit, after the chart is up ---------- */
  function splashGone() {
    var sp = document.getElementById('splash');
    if (!sp || sp.hidden) return true;
    var cs = getComputedStyle(sp);
    return cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0';
  }
  function autoTry() {
    if (lsOK(DONE_KEY) === '1' || ssOK(SESS_KEY) === '1') return;
    ssOK(SESS_KEY, '1'); /* one prompt per browser session, even if skipped */
    if (!splashGone()) { setTimeout(autoTry, 700); return; }
    start();
  }
  function armAutoStart() {
    if (!document.getElementById('tools-window')) return; /* only the terminal pages */
    if (lsOK(DONE_KEY) === '1' || ssOK(SESS_KEY) === '1') { addMenuItem(); return; }
    addMenuItem();
    var kicked = false;
    function kick() { if (kicked) return; kicked = true; setTimeout(autoTry, 900); }
    try {
      if (window.COREX && window.COREX.on) window.COREX.on('chart-bars-updated', kick);
    } catch (e) {}
    setTimeout(kick, 2600); /* fallback if the bus event never fires */
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', armAutoStart);
  else armAutoStart();

  /* public API */
  window.CoreXTour = { start: start, stop: function () { end(false); } };
})();
