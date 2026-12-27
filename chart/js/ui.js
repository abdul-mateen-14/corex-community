/* =========================================================================
 * COREX Terminal — ui.js
 * Top bar (brand, symbol dropdown, price, timeframe pills, chart type,
 * alerts, connection badge), symbol rail, mobile tabs, toasts.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;

  // Category pages (crypto/forex/commodities/stocks) own their rail,
  // symbol button and search UI (category.js + watchlist.js) — ui.js
  // then only renders the shared topbar/chart plumbing.
  const IS_CAT = !!(document.body && document.body.dataset && document.body.dataset.page === 'category');

  // toast helper (used by other modules). v60.6 — kind variants: 'ok' /
  // 'warn' / 'err' tint the toast border+ink so confirmations, warnings
  // and failures read differently at a glance.
  const toastsEl = document.getElementById('toasts');
  C.ui = {
    toast: function (msg, ms, kind) {
      const div = document.createElement('div');
      div.className = 'toast' + (kind ? ' toast-' + kind : '');
      div.textContent = msg;
      toastsEl.appendChild(div);
      setTimeout(() => { div.classList.add('show'); }, 10);
      setTimeout(() => {
        div.classList.remove('show');
        setTimeout(() => div.remove(), 300);
      }, ms || 3500);
    },
  };
  const toast = C.ui.toast;

  // ------------------------------------------------------------------
  // v60.6 — overlay stack (topmost-only Escape). Every modal / floating
  // layer registers itself while open; each module's own Esc handler
  // then acts ONLY when its layer is the topmost entry, so stacked
  // surfaces (palette inside More tools, tf popup over the wheel,
  // snapshot over fullscreen) stop closing everything at once.
  // Drawing-cancel Esc (drawings.js) stays independent on purpose.
  // ------------------------------------------------------------------
  C.ui.escReg = [];
  C.ui.escEnter = function (el) {
    this.escReg = this.escReg.filter((r) => r !== el);
    this.escReg.push(el);
  };
  C.ui.escLeave = function (el) {
    this.escReg = this.escReg.filter((r) => r !== el);
  };
  C.ui.escIsTop = function (el) {
    return this.escReg.length > 0 && this.escReg[this.escReg.length - 1] === el;
  };

  // ------------------------------------------------------------------
  // Symbol dropdown (top bar) + rail
  // ------------------------------------------------------------------
  const symbolBtn = document.getElementById('symbol-btn');
  const symbolMenu = document.getElementById('symbol-menu');
  const railGroups = document.getElementById('rail-groups');
  const railCountEl = document.getElementById('rail-count');
  if (railCountEl && !IS_CAT) railCountEl.textContent = String(C.SYMBOLS.length);

  /* HTML-escape helper for building the symbol menu / rail markup.
     Function DECLARATION on purpose: it is hoisted to the top of this
     IIFE so buildMenus() (which runs at boot, before the instruments
     block below evaluates) can safely use it. Escapes name/group values
     that come from the editable, localStorage-persisted catalog. */
  function escMenu(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function buildMenus() {
    // dropdown
    symbolMenu.innerHTML = '';
    // rail
    railGroups.innerHTML = '';

    // 2.0 menu header — title + count + "Add" (opens the all-categories
    // picker: forex, commodities, indices, stocks, crypto, perps, custom)
    if (!IS_CAT) {
      const head = document.createElement('div');
      head.className = 'sm-head';
      head.innerHTML =
        '<span class="sm-title">Instruments</span>' +
        '<span class="sm-count">' + C.SYMBOLS.length + '</span>' +
        '<button type="button" class="sm-add" id="sm-add" title="Add any instrument from all markets">' +
        '<svg viewBox="0 0 24 24" width="13" height="13"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>Add</button>';
      symbolMenu.appendChild(head);
      head.querySelector('#sm-add').addEventListener('click', () => {
        toggleMenu(false);
        if (C.ui.openPicker) C.ui.openPicker('add', null);
        else toast('Editing is available on the full terminal');
      });
      // category chips — filter the groups below
      const present = C.GROUPS.filter((g) => C.SYMBOLS.some((s) => s.group === g));
      if (present.length > 1) {
        const chips = document.createElement('div');
        chips.className = 'sm-chips';
        const mkChip = (label, group) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'sm-chip' + (group === null ? ' on' : '');
          b.textContent = label;
          b.addEventListener('click', () => {
            chips.querySelectorAll('.sm-chip').forEach((x) => x.classList.toggle('on', x === b));
            symbolMenu.querySelectorAll('.menu-group').forEach((gEl) => {
              gEl.hidden = group !== null && gEl.dataset.group !== group;
            });
          });
          chips.appendChild(b);
        };
        mkChip('All', null);
        for (const g of present) mkChip(g, g);
        symbolMenu.appendChild(chips);
      }
    }

    for (const group of C.GROUPS) {
      const syms = C.SYMBOLS.filter((s) => s.group === group);
      if (!syms.length) continue;

      const mGroup = document.createElement('div');
      mGroup.className = 'menu-group';
      mGroup.dataset.group = group;
      mGroup.innerHTML = `<div class="menu-group-title">${escMenu(group)}</div>`;
      for (const s of syms) {
        const item = document.createElement('button');
        item.className = 'menu-item';
        item.setAttribute('role', 'option');
        item.dataset.sym = s.id;
        item.innerHTML =
          `<span class="mi-id">${escMenu(s.id)}</span>` +
          `<span class="mi-mid"><span class="mi-name">${escMenu(s.name)}</span><span class="mi-tag">${escMenu(s.group)}</span></span>` +
          `<span class="mi-price" data-railprice="${escMenu(s.id)}">—</span>`;
        item.addEventListener('click', () => {
          C.setSymbol(s.id);
          toggleMenu(false);
        });
        mGroup.appendChild(item);
      }
      symbolMenu.appendChild(mGroup);

      const rGroup = document.createElement('div');
      rGroup.className = 'rail-group';
      rGroup.innerHTML = `<div class="rail-group-title">${escMenu(group)}</div>`;
      for (const s of syms) {
        const row = document.createElement('button');
        row.className = 'rail-row';
        row.dataset.sym = s.id;
        row.innerHTML =
          `<div class="rr-left"><span class="rr-id">${escMenu(s.id)}</span>` +
          `<span class="rr-name">${escMenu(s.name)}</span></div>` +
          `<div class="rr-right"><span class="rr-price" data-railprice="${escMenu(s.id)}">—</span>` +
          // v52.5 — s.id lands in an HTML attribute here; escape it like its
          // sibling above (catalog ids are safe today, but an imported
          // settings backup can write arbitrary matching catalog keys).
          `<span class="rr-chg" data-railchg="${escMenu(s.id)}"></span></div>`;
        row.addEventListener('click', () => {
          C.setSymbol(s.id);
          if (window.innerWidth <= 900) switchView('chart');
        });
        rGroup.appendChild(row);
      }
      railGroups.appendChild(rGroup);
    }
    applyRailFilter();
  }

  // ------------------------------------------------------------------
  // Mobile Symbols-tab search (2.0) — a search box pinned above the rail
  // (the mobile "Symbols" tab shows the rail); filters rows live as you
  // type. Desktop hides the box — the full list stays visible there.
  // ------------------------------------------------------------------
  let railQuery = '';
  function applyRailFilter() {
    if (!railGroups) return;
    railGroups.querySelectorAll('.rail-group').forEach((g) => {
      let vis = 0;
      g.querySelectorAll('.rail-row').forEach((r) => {
        const hit = !railQuery || r.textContent.toLowerCase().indexOf(railQuery) !== -1;
        r.classList.toggle('rf-hide', !hit);
        if (hit) vis++;
      });
      g.classList.toggle('rf-hide', vis === 0);
    });
  }
  (function initRailSearch() {
    const railEl = document.getElementById('rail');
    if (!railEl || !railGroups || IS_CAT) return; // category pages own their search
    const box = document.createElement('div');
    box.className = 'rail-search';
    const inp = document.createElement('input');
    inp.id = 'rail-search';
    inp.type = 'text';
    inp.placeholder = 'Search instruments…';
    inp.spellcheck = false;
    inp.setAttribute('autocomplete', 'off');
    box.appendChild(inp);
    railEl.insertBefore(box, railEl.firstChild);
    inp.addEventListener('input', () => {
      railQuery = inp.value.trim().toLowerCase();
      applyRailFilter();
    });
  })();

  function anchorMenu() {
    // Mobile: the menu is a BOTTOM SHEET (style.css 2.0) — fixed to the
    // viewport edges so it can never stretch the page wider than the
    // screen or poke past the right edge (the old absolute menu grew the
    // layout viewport — "goes out of screen" on phones). Cap the height
    // to what actually fits above the mobile tab bar.
    if (window.innerWidth <= 900) {
      symbolMenu.classList.add('sheet');
      symbolMenu.style.top = '';
      symbolMenu.style.maxHeight = Math.max(240, Math.round(window.innerHeight * 0.72)) + 'px';
      return;
    }
    symbolMenu.classList.remove('sheet');
    symbolMenu.style.top = '';
    symbolMenu.style.maxHeight = '';
  }
  function toggleMenu(force) {
    if (IS_CAT) return; // category pages repurpose the symbol button
    const show = force !== undefined ? force : symbolMenu.hidden;
    if (show && window.innerWidth <= 900) anchorMenu();
    if (!show) { symbolMenu.style.top = ''; symbolMenu.style.maxHeight = ''; symbolMenu.classList.remove('sheet'); }
    symbolMenu.hidden = !show;
    symbolBtn.setAttribute('aria-expanded', String(show));
  }
  if (!IS_CAT) {
    symbolBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
    document.addEventListener('click', (e) => {
      if (!symbolMenu.hidden && !symbolMenu.contains(e.target)) toggleMenu(false);
    });
  }

  function updateSymbolUI() {
    const sym = C.getSymbol(C.state.symbolId);
    document.getElementById('symbol-btn-id').textContent = sym.id;
    document.getElementById('symbol-btn-name').textContent = sym.name;
    document.querySelectorAll('[data-sym]').forEach((n) => {
      n.classList.toggle('active', n.dataset.sym === sym.id);
    });
  }

  function updateQuoteUI(q) {
    const sym = C.getSymbol(q.id);
    if (!sym) return;
    const priceEls = document.querySelectorAll(`[data-railprice="${q.id}"]`);
    const chgEls = document.querySelectorAll(`[data-railchg="${q.id}"]`);
    const p = C.fmtPrice(q.price, sym.precision);
    priceEls.forEach((n) => { n.textContent = p; });
    chgEls.forEach((n) => {
      n.textContent = C.fmtPct(q.changePct);
      n.className = 'rr-chg ' + (q.changePct >= 0 ? 'up' : 'down');
    });
    if (q.id === C.state.symbolId) {
      const lastEl = document.getElementById('last-price');
      const prev = parseFloat(lastEl.dataset.v || '');
      lastEl.textContent = p;
      lastEl.dataset.v = String(q.price);
      // tick flash — a short color pulse in the direction of the move
      if (Number.isFinite(prev) && q.price !== prev) {
        const cl = q.price > prev ? 'flash-up' : 'flash-down';
        lastEl.classList.remove('flash-up', 'flash-down');
        void lastEl.offsetWidth;
        lastEl.classList.add(cl);
      }
      // 24h change chip next to the price
      const chgEl = document.getElementById('chg-pct');
      if (chgEl) {
        chgEl.hidden = false;
        chgEl.textContent = C.fmtPct(q.changePct);
        chgEl.className = 'chg-pct ' + (q.changePct >= 0 ? 'up' : 'down');
      }
      // quotes may carry the day's extremes (daily candle / 24h ticker)
      if (Number.isFinite(q.high) && Number.isFinite(q.low)) noteDayHL(q.id, q.high, q.low, true);
      refreshPriceTip();
    }
  }

  // ------------------------------------------------------------------
  // Top-bar price hover card — 24h High / Low / Current
  // ------------------------------------------------------------------
  // Extremes come from data the terminal ALREADY fetches — no extra
  // requests, zero impact on the OANDA polling rhythm:
  //   1. authoritative: quotes that carry the day's high/low (OANDA daily
  //      candle via pollOandaQuote, Binance /ticker/24hr on symbol switch)
  //   2. fold-in: every kline emitted for the active symbol whose open
  //      time is inside the last 24h (intraday extremes as they print)
  const dayHL = new Map(); // symId -> { hi, lo, authAt }
  C.on('symbol-changed', () => {
    dayHL.delete(C.state.symbolId);
    const lastEl = document.getElementById('last-price');
    if (lastEl) {
      lastEl.dataset.v = '';
      lastEl.classList.remove('flash-up', 'flash-down');
    }
    const chgEl = document.getElementById('chg-pct');
    if (chgEl) { chgEl.hidden = true; chgEl.textContent = '—'; }
  });

  function noteDayHL(id, hi, lo, authoritative) {
    const cur = dayHL.get(id);
    if (authoritative) {
      // server snapshot — widen with anything folded in since the last one
      if (cur && (Date.now() - cur.authAt) < 25 * 3600000) {
        hi = Math.max(hi, cur.hi);
        lo = Math.min(lo, cur.lo);
      }
      dayHL.set(id, { hi: hi, lo: lo, authAt: Date.now() });
    } else {
      // a lone bar may seed the range while no server snapshot has arrived
      // (e.g. the 24h ticker is unreachable) — every later snapshot
      // replaces that seed with the real day extremes
      dayHL.set(id, {
        hi: cur ? Math.max(cur.hi, hi) : hi,
        lo: cur ? Math.min(cur.lo, lo) : lo,
        authAt: cur ? cur.authAt : 0,
      });
    }
  }

  C.on('kline', (k) => {
    if (!k || k.id !== C.state.symbolId) return;
    if (!Number.isFinite(k.high) || !Number.isFinite(k.low)) return;
    if (k.time * 1000 < Date.now() - 86400000) return; // older bar — outside 24h
    noteDayHL(k.id, k.high, k.low, false);
    refreshPriceTip();
  });

  // inject the change chip + hover card into the top-bar price block
  // (runs for the main terminal AND category pages — they share ui.js)
  const priceBlockEl = document.querySelector('.price-block');
  const pxTip = document.getElementById('px-tip') || (() => {
    if (!priceBlockEl) return null;
    if (!document.getElementById('chg-pct')) {
      const chg = document.createElement('span');
      chg.id = 'chg-pct';
      chg.className = 'chg-pct';
      chg.hidden = true;
      chg.textContent = '—';
      priceBlockEl.appendChild(chg);
    }
    const tip = document.createElement('span');
    tip.id = 'px-tip';
    tip.className = 'px-tip';
    tip.hidden = true;
    tip.setAttribute('role', 'tooltip');
    tip.innerHTML =
      '<span class="px-tip-row"><span class="px-tip-k">24h High</span><span class="px-tip-v up" id="px-tip-hi">—</span></span>' +
      '<span class="px-tip-row"><span class="px-tip-k">24h Low</span><span class="px-tip-v down" id="px-tip-lo">—</span></span>' +
      '<span class="px-tip-row"><span class="px-tip-k">Current</span><span class="px-tip-v" id="px-tip-cur">—</span></span>' +
      '<span class="px-tip-range" id="px-tip-range" hidden><span class="px-tip-bar"><span class="px-tip-pos" id="px-tip-pos"></span></span></span>' +
      '<span class="px-tip-cap">24h range · updates live</span>';
    priceBlockEl.appendChild(tip);
    priceBlockEl.setAttribute('tabindex', '0');
    priceBlockEl.setAttribute('aria-label', 'Live price — hover or focus for the 24h high, low and current price');
    return tip;
  })();

  let pxTipOpen = false;
  function refreshPriceTip() {
    if (!pxTip || !pxTipOpen) return;
    const sym = C.getSymbol(C.state.symbolId);
    const q = C.state.quotes[C.state.symbolId];
    const hl = dayHL.get(C.state.symbolId);
    const elHi = document.getElementById('px-tip-hi');
    const elLo = document.getElementById('px-tip-lo');
    const elCur = document.getElementById('px-tip-cur');
    const elPos = document.getElementById('px-tip-pos');
    const elRange = document.getElementById('px-tip-range');
    if (!elHi || !elLo || !elCur) return;
    const prec = sym ? sym.precision : 2;
    elCur.textContent = q ? C.fmtPrice(q.price, prec) : '—';
    if (hl) {
      elHi.textContent = C.fmtPrice(hl.hi, prec);
      elLo.textContent = C.fmtPrice(hl.lo, prec);
      if (elRange) elRange.hidden = false;
      if (elPos && hl.hi > hl.lo && q && Number.isFinite(q.price)) {
        const pct = Math.max(0, Math.min(1, (q.price - hl.lo) / (hl.hi - hl.lo)));
        elPos.style.left = (pct * 100).toFixed(1) + '%';
      }
    } else {
      elHi.textContent = '—';
      elLo.textContent = '—';
      if (elRange) elRange.hidden = true;
    }
  }
  function openPriceTip() {
    if (!pxTip) return;
    pxTipOpen = true;
    pxTip.hidden = false;
    refreshPriceTip();
    // keep the card on screen on narrow desktops / phones
    pxTip.style.left = '';
    pxTip.style.right = '';
    const r = pxTip.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) {
      pxTip.style.left = 'auto';
      pxTip.style.right = '0';
    }
  }
  function closePriceTip() {
    if (!pxTip) return;
    pxTipOpen = false;
    pxTip.hidden = true;
  }
  if (priceBlockEl && pxTip) {
    priceBlockEl.addEventListener('mouseenter', openPriceTip);
    priceBlockEl.addEventListener('mouseleave', closePriceTip);
    priceBlockEl.addEventListener('focusin', openPriceTip);
    priceBlockEl.addEventListener('focusout', (e) => {
      if (!priceBlockEl.contains(e.relatedTarget)) closePriceTip();
    });
    // touch: first tap opens, tapping elsewhere closes
    priceBlockEl.addEventListener('touchstart', () => { openPriceTip(); }, { passive: true });

  // ---- FX sessions card under the Trend Finder / News panels (fills the
  // dead space at the bottom of the desktop sidebar; hidden on mobile by
  // CSS). Pure local-clock math — no requests, no servers. ----
  (() => {
    const newsPanel = document.getElementById('side-news');
    if (!newsPanel || !newsPanel.parentElement) return;
    const card = document.createElement('div');
    card.className = 'side-sessions';
    card.id = 'side-sessions';
    const SESS = [
      { name: 'Sydney',    open: 21, close: 6 },
      { name: 'Tokyo',     open: 0,  close: 9 },
      { name: 'London',    open: 7,  close: 16 },
      { name: 'New York',  open: 12, close: 21 },
    ];
    card.innerHTML =
      '<div class="ss-title">FX sessions</div>' +
      SESS.map((s) =>
        '<div class="ss-row"><span class="ss-city">' + s.name + '</span>' +
        '<span class="ss-state closed">CLOSED</span>' +
        '<span class="ss-hours">—</span></div>').join('') +
      '<p class="ss-note">Local hours · FX week runs Sun 21:00 → Sat 21:00 UTC · crypto trades 24/7</p>';
    newsPanel.parentElement.appendChild(card);
    const rows = [...card.querySelectorAll('.ss-row')];
    const fmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
    function updateSessions() {
      const now = new Date();
      const h = now.getUTCHours() + now.getUTCMinutes() / 60;
      const day = now.getUTCDay();               // 0 Sun … 6 Sat
      const fxWeek = day !== 6 && !(day === 0 && h < 21);
      const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      SESS.forEach((s, i) => {
        const row = rows[i];
        if (!row) return;
        const openTs = base + s.open * 3600000;
        const closeTs = base + (s.close <= s.open ? 24 + s.close : s.close) * 3600000;
        const openNow = fxWeek && (s.open < s.close ? (h >= s.open && h < s.close) : (h >= s.open || h < s.close));
        const stEl = row.querySelector('.ss-state');
        stEl.textContent = openNow ? 'OPEN' : 'CLOSED';
        stEl.className = 'ss-state ' + (openNow ? 'open' : 'closed');
        row.querySelector('.ss-hours').textContent =
          fmt.format(new Date(openTs)) + ' – ' + fmt.format(new Date(closeTs));
      });
    }
    updateSessions();
    setInterval(updateSessions, 30000);
  })();
    document.addEventListener('touchstart', (e) => {
      if (pxTipOpen && !priceBlockEl.contains(e.target)) closePriceTip();
    }, { passive: true });
  }

  // ------------------------------------------------------------------
  // Timeframe pills (top bar) + chart type
  // ------------------------------------------------------------------
  const tfGroup = document.getElementById('tf-group');
  if (tfGroup) {
    for (const tf of C.TIMEFRAMES) {
      // spot-only timeframes (1s) render only on Binance spot charts —
      // perps/gold/forex have no 1s source, so the pill would be a trap
      if (tf.spotOnly) {
        const s0 = C.getSymbol(C.state.symbolId);
        if (!s0 || s0.source !== 'binance-spot') continue;
      }
      const b = document.createElement('button');
      b.className = 'tf-pill';
      b.textContent = tf.label;
      b.dataset.tf = tf.id;
      b.title = 'Switch to the ' + tf.label + ' timeframe';
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => C.setTf(tf.id));
      tfGroup.appendChild(b);
    }
    // symbol switches can silently drop a spot-only tf (setSymbol) —
    // rebuild the pill row so the visible set always matches the market
    C.on('symbol-changed', () => {
      const want = C.TIMEFRAMES.filter((tf) => {
        if (!tf.spotOnly) return true;
        const s = C.getSymbol(C.state.symbolId);
        return s && s.source === 'binance-spot';
      });
      const have = Array.from(tfGroup.querySelectorAll('.tf-pill')).map((b) => b.dataset.tf);
      if (have.length === want.length && want.every((tf, i) => have[i] === tf.id)) return;
      tfGroup.innerHTML = '';
      for (const tf of want) {
        const b = document.createElement('button');
        b.className = 'tf-pill';
        b.textContent = tf.label;
        b.dataset.tf = tf.id;
        b.setAttribute('role', 'radio');
        b.addEventListener('click', () => C.setTf(tf.id));
        tfGroup.appendChild(b);
      }
      updateTfUI();
    });
  }

  function updateTfUI() {
    if (!tfGroup) return;
    tfGroup.querySelectorAll('.tf-pill').forEach((b) => {
      const on = b.dataset.tf === C.state.tf;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
  }

  // TradingView-style keyboard timeframe switching — just type "4h", "1d",
  // "15", "60"… anywhere on the page (ignored while typing in inputs).
  let tfBuf = '';
  let tfBufTimer = null;
  const TF_KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '2h': '2h', '4h': '4h', '1d': '1d', '1w': '1w',
    d: '1d', w: '1w', h: '1h', '1': '1m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '120': '2h', '240': '4h' };
  function tfBufHasLonger(buf) {
    for (const k in TF_KEYS) {
      if (k.length > buf.length && k.indexOf(buf) === 0) return true;
    }
    return false;
  }
  function applyTypedTf() {
    const id = TF_KEYS[tfBuf];
    tfBuf = '';
    if (tfBufTimer) { clearTimeout(tfBufTimer); tfBufTimer = null; }
    if (id && C.getTf(id) && C.state.tf !== id) {
      C.setTf(id);
      toast('Timeframe — ' + C.getTf(id).label);
    }
  }
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[a-z0-9]$/i.test(e.key || '')) {
      tfBuf = (tfBuf + e.key.toLowerCase()).slice(-3);
      if (TF_KEYS[tfBuf] && !tfBufHasLonger(tfBuf)) applyTypedTf();
      else {
        if (tfBufTimer) clearTimeout(tfBufTimer);
        tfBufTimer = setTimeout(applyTypedTf, 650);
      }
    }
  });

  // ------------------------------------------------------------------
  // v54.2 — chart keyboard shortcuts + price-scale right-click menu.
  // Reset / Fit / Jump live here so the shortcuts, the context menu and
  // any future entry point share one implementation (same toasts as the
  // old drawer buttons). Typing targets are skipped; the type-a-timeframe
  // buffer above only handles plain keys, so nothing collides.
  // ------------------------------------------------------------------
  function resetChart() {
    C.emit('chart-reset', null);
    toast('Chart reset — auto scale, zoom and data refreshed');
  }
  function fitAll() {
    if (C.chartApi.fitContent) { C.chartApi.fitContent(); toast('All data fitted to view'); }
  }
  function jumpRealtime() {
    if (C.chartApi.goToRealtime) { C.chartApi.goToRealtime(); toast('Jumped to realtime'); }
  }
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const k = (e.key || '').toLowerCase();
    // Ctrl/Cmd+Shift+R — reset chart (auto scale + zoom + fresh data)
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && k === 'r') {
      e.preventDefault();
      resetChart();
      return;
    }
    // Alt+F — fit all data · Alt+R — jump to realtime · Alt+S — snapshot
    // Alt+F11 — chart fullscreen · ? — shortcut guide
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      if (k === 'f') { e.preventDefault(); fitAll(); return; }
      if (k === 'r') { e.preventDefault(); jumpRealtime(); return; }
      if (k === 's') {
        e.preventDefault();
        const b = document.getElementById('shot-btn');
        if (b) b.click();
        return;
      }
      if (e.key === 'F11') {
        e.preventDefault();
        const b = document.getElementById('tw-full');
        if (b) b.click();
        return;
      }
    }
    if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      openKeysModal();
    }
  });

  // ---- keyboard shortcuts guide (drawer item or "?") ----------------
  let keysBd = null;
  const KEYS_ROWS = [
    ['1m · 5m · 15m · 1h · 4h · 1d · 1w', 'Type a timeframe anywhere to switch'],
    ['Ctrl + Z / Ctrl + Y', 'Undo / redo drawings'],
    ['Enter', 'Finish a polyline (or double-click)'],
    ['Ctrl + Enter', 'Save text / text box (Enter = new line)'],
    ['L', 'Trader labels — stamp BOS · CHoCH · your own tags'],
    ['Delete / Backspace', 'Delete the selected drawing'],
    ['Double-click drawing', 'Delete it'],
    ['Esc', 'Cancel drawing / close the top panel'],
    ['Ctrl + Shift + R', 'Reset chart — auto scale, zoom, fresh data'],
    ['Alt + F', 'Fit all data'],
    ['Alt + R', 'Jump to realtime'],
    ['Alt + S', 'Snapshot the chart'],
    ['Alt + F11', 'Chart fullscreen'],
    ['← / → (replay)', 'Step back / forward through replayed bars'],
    ['/', 'Search symbols (market pages)'],
    ['Right-click chart', 'Quick menu — alert · horizontal / vertical line · colors · watermark · reset'],
    ['Right-click price scale', 'Fit all data · Jump to realtime · Reset chart'],
    ['Pocket wheel', 'Scroll or drag the wheel to rotate · tap a chip to open'],
    ['Dock swipe', 'Swipe the dock down to pocket · tap the bar to restore'],
    ['?', 'This guide'],
  ];
  function openKeysModal() {
    if (!keysBd) {
      keysBd = document.createElement('div');
      keysBd.id = 'keys-backdrop';
      keysBd.className = 'modal-backdrop';
      keysBd.hidden = true;
      keysBd.innerHTML =
        '<div class="modal keys-modal" role="dialog" aria-modal="true" aria-labelledby="keys-title">' +
        '<div class="modal-head"><div class="modal-title" id="keys-title">Keyboard shortcuts</div>' +
        '<button id="keys-close" class="icon-btn" title="Close" type="button">' +
        '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
        '</button></div>' +
        '<div class="modal-body keys-body">' +
        KEYS_ROWS.map((r) =>
          '<div class="keys-row"><span class="keys-kbd">' + r[0] + '</span><span class="keys-desc">' + r[1] + '</span></div>'
        ).join('') +
        '<p class="keys-note">Shortcuts are ignored while typing in an input. Everything also works by mouse and touch.</p>' +
        '</div></div>';
      document.body.appendChild(keysBd);
      const closeKeys = () => { keysBd.hidden = true; C.ui.escLeave(keysBd); };
      keysBd.addEventListener('click', (e) => { if (e.target === keysBd) closeKeys(); });
      document.getElementById('keys-close').addEventListener('click', closeKeys);
      document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && keysBd && !keysBd.hidden && C.ui.escIsTop(keysBd)) closeKeys();
      });
    }
    keysBd.hidden = false;
    C.ui.escEnter(keysBd);
  }

  // ---- price-scale right-click menu (v54.2) — Fit all data · Jump to
  // realtime · Reset chart, previously in the More tools menu. Fires only
  // when the right-click lands inside the live right price-scale gutter.
  const psMenu = document.createElement('div');
  psMenu.id = 'ps-menu';
  psMenu.hidden = true;
  psMenu.setAttribute('role', 'menu');
  psMenu.innerHTML =
    '<button type="button" role="menuitem" data-act="fit">Fit all data</button>' +
    '<button type="button" role="menuitem" data-act="live">Jump to realtime</button>' +
    '<button type="button" role="menuitem" data-act="reset">Reset chart</button>';
  document.body.appendChild(psMenu);
  psMenu.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    psMenu.hidden = true;
    if (b.dataset.act === 'fit') fitAll();
    else if (b.dataset.act === 'live') jumpRealtime();
    else if (b.dataset.act === 'reset') resetChart();
  });
  document.addEventListener('click', (e) => {
    if (!psMenu.hidden && !psMenu.contains(e.target)) psMenu.hidden = true;
  });
  window.addEventListener('blur', () => { psMenu.hidden = true; });
  document.addEventListener('contextmenu', (e) => {
    if (e.target && e.target.closest &&
        e.target.closest('input, textarea, select, [contenteditable]')) return;
    const hostEl = document.getElementById('chart-host');
    const axw = C.chartApi && C.chartApi.priceScaleWidth ? C.chartApi.priceScaleWidth() : 0;
    if (!hostEl || !axw) return;
    const hr = hostEl.getBoundingClientRect();
    if (!hr.width) return;
    const onScale = e.clientX >= hr.right - axw - 2 && e.clientX <= hr.right + 2 &&
      e.clientY >= hr.top && e.clientY <= hr.bottom;
    if (onScale) {
      e.preventDefault();
      cxMenu.hidden = true;
      psMenu.style.left = Math.max(4, Math.min(e.clientX - 8, window.innerWidth - 180)) + 'px';
      psMenu.style.top = Math.max(4, Math.min(e.clientY + 4, window.innerHeight - 120)) + 'px';
      psMenu.hidden = false;
      return;
    }
    // v58 — anywhere else over the chart pane: the quick-features menu
    // (alert / h-line / v-line at that level, colors, watermark, reset).
    const areaEl = document.getElementById('chart-area');
    if (!areaEl || !areaEl.contains(e.target)) { cxMenu.hidden = true; return; }
    // never over the terminal's own chrome (tools window, legend, panels…)
    if (e.target.closest &&
        e.target.closest('.tools-window, .legend, .alerts-panel, .share-panel, .cloud-panel, .trade-panel, #text-editor, .draw-toolbar, .draw-hub, .draw-hub-pill, #dock-min-bar, #labels-pick, .palette-pop, .modal-backdrop, .ind-menu, .symbol-menu, #symbol-select, .edge-toggle, #toasts, .chart-msg')) {
      cxMenu.hidden = true;
      return;
    }
    e.preventDefault();
    psMenu.hidden = true;
    openCxMenu(e, hostEl, hr);
  });

  // ------------------------------------------------------------------
  // v58 — chart quick menu (right-click on the pane). One place for the
  // everyday actions: pin an alert / horizontal line / vertical line at
  // the exact level under the cursor, open the chart palette, toggle the
  // watermark, reset the chart. Works on the main terminal AND on live
  // shared charts (corex-share) — same code, same handlers.
  // ------------------------------------------------------------------
  const cxMenu = document.createElement('div');
  cxMenu.id = 'cx-ctx-menu';
  cxMenu.hidden = true;
  cxMenu.setAttribute('role', 'menu');
  document.body.appendChild(cxMenu);
  const CX_ICONS = {
    alert: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M18 9a6 6 0 10-12 0c0 5-2 6-2 6h16s-2-1-2-6M10.3 19a2 2 0 003.4 0" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    hline: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M3 12h18" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-dasharray="4 3"/><circle cx="9" cy="12" r="1.8" fill="currentColor"/></svg>',
    vline: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 3v18" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-dasharray="4 3"/><circle cx="12" cy="9" r="1.8" fill="currentColor"/></svg>',
    palette: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 3a9 9 0 100 18c1.5 0 2.2-1 2.2-2.1 0-1.2-1-1.7-1-2.7 0-.8.7-1.4 1.6-1.4h2.4A4.8 4.8 0 0021 12a9 9 0 00-9-9z" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="7.6" cy="10.6" r="1.25" fill="currentColor"/></svg>',
    /* v59.4 — hide-all-drawings eye (open + slashed) */
    eye: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.6" fill="currentColor"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M2.5 12S6 5.8 12 5.8c1.7 0 3.2.5 4.5 1.2M21.5 12S18 18.2 12 18.2c-1.7 0-3.2-.5-4.5-1.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 20L20 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="12" r="2.6" fill="currentColor"/></svg>',
    wm: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 5h16M12 5v14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".8"/></svg>',
    reset: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 3v5h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };
  function cxItem(icon, label, act) {
    return '<button type="button" role="menuitem" data-act="' + act + '">' +
      '<span class="cx-mi-ic" aria-hidden="true">' + icon + '</span><span class="cx-mi-tx">' + label + '</span></button>';
  }
  function openCxMenu(e, hostEl, hr) {
    const lx = e.clientX - hr.left;
    const ly = e.clientY - hr.top;
    cxMenu._lx = lx; cxMenu._ly = ly;           // pane-local cursor — used by the actions
    cxMenu._cx = e.clientX; cxMenu._cy = e.clientY;
    const price = C.chartApi && C.chartApi.yToPrice ? C.chartApi.yToPrice(ly) : null;
    const time = C.chartApi && C.chartApi.xToTime ? C.chartApi.xToTime(lx) : null;
    const priceOk = Number.isFinite(price);
    let html = '';
    if (priceOk) {
      const ps = C.fmtPrice(price, C.getSymbol(C.state.symbolId) ? C.getSymbol(C.state.symbolId).precision : 2);
      html += cxItem(CX_ICONS.alert, 'Add alert at ' + ps, 'alert');
      html += cxItem(CX_ICONS.hline, 'Add horizontal line at ' + ps, 'hline');
    }
    if (time) html += cxItem(CX_ICONS.vline, 'Add vertical line here', 'vline');
    html += '<div class="cx-sep" role="separator"></div>';
    html += cxItem(CX_ICONS.palette, 'Chart colors', 'palette');
    /* v59.4 — hide ALL drawings in one click (non-destructive view toggle;
       the drawings stay stored and come back with the same menu). */
    const drawingsHidden = !!(C.drawings && C.drawings.isAllHidden && C.drawings.isAllHidden());
    html += cxItem(drawingsHidden ? CX_ICONS.eyeOff : CX_ICONS.eye,
      drawingsHidden ? 'Show all drawings' : 'Hide all drawings', 'drawhide');
    html += cxItem(CX_ICONS.wm, watermarkState() ? 'Hide watermark' : 'Show watermark', 'wm');
    html += cxItem(CX_ICONS.reset, 'Reset chart', 'reset');
    cxMenu.innerHTML = html;
    cxMenu.style.left = Math.max(4, Math.min(e.clientX - 6, window.innerWidth - 236)) + 'px';
    cxMenu.style.top = Math.max(4, Math.min(e.clientY + 4, window.innerHeight - 300)) + 'px';
    cxMenu.hidden = false;
  }
  function watermarkState() {
    return C.chartApi && C.chartApi.watermarkVisible ? C.chartApi.watermarkVisible() : true;
  }
  /* price/time under the remembered cursor (pane-local coords saved at open) */
  function cxAnchor() {
    return {
      price: C.chartApi && C.chartApi.yToPrice ? C.chartApi.yToPrice(cxMenu._ly || 0) : null,
      time: C.chartApi && C.chartApi.xToTime ? C.chartApi.xToTime(cxMenu._lx || 0) : null,
    };
  }
  cxMenu.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    cxMenu.hidden = true;
    const act = b.dataset.act;
    if (act === 'alert') {
      const a = cxAnchor();
      if (Number.isFinite(a.price)) {
        C.emit('alerts-add', { price: a.price, symbolId: C.state.symbolId });
        toast('Alert added at ' + C.fmtPrice(a.price, (C.getSymbol(C.state.symbolId) || {}).precision || 2));
      }
    } else if (act === 'hline') {
      const a = cxAnchor();
      const last = (C.chartApi && C.chartApi.bars && C.chartApi.bars.length) ? C.chartApi.bars[C.chartApi.bars.length - 1].time : Math.floor(Date.now() / 1000);
      if (C.drawings && C.drawings.addAt && Number.isFinite(a.price)) {
        C.drawings.addAt('hline', { time: a.time || last, price: a.price });
        toast('Horizontal line added — drag to move, right-click for more');
      }
    } else if (act === 'vline') {
      const a = cxAnchor();
      const price = (C.chartApi && C.chartApi.bars && C.chartApi.bars.length) ? C.chartApi.bars[C.chartApi.bars.length - 1].close : 0;
      if (C.drawings && C.drawings.addAt && a.time) {
        C.drawings.addAt('vline', { time: a.time, price: price });
        toast('Vertical line added — time marker pinned');
      }
    } else if (act === 'palette') {
      /* v59.4 FIX — opening the palette SYNCHRONOUSLY inside this click
         handler never worked: the same click kept bubbling to the
         document-level "click outside closes the palette" listener, which
         removed .open one bubble later — the picker flashed open and shut
         in the same tick and looked dead. Deferring the open to the next
         task lets the click finish bubbling first; the palette then stays
         until the NEXT outside click (exactly like the toolbar button,
         which survives via its own stopPropagation). */
      const px = cxMenu._cx, py = cxMenu._cy;
      setTimeout(() => {
        if (C.chartApi && C.chartApi.openPalettePop) C.chartApi.openPalettePop(px, py);
        else toast('Chart colors unavailable on this page');
      }, 0);
    } else if (act === 'drawhide') {
      /* v59.4 — flip the non-destructive hide-all-drawings view toggle */
      if (C.drawings && C.drawings.setAllHidden) {
        const next = !(C.drawings.isAllHidden ? C.drawings.isAllHidden() : false);
        C.drawings.setAllHidden(next);
        toast(next ? 'All drawings hidden — right-click → Show all drawings to bring them back'
                   : 'Drawings visible again');
      }
    } else if (act === 'wm') {
      const next = !watermarkState();
      if (C.chartApi && C.chartApi.setWatermarkVisible) {
        C.chartApi.setWatermarkVisible(next);
        toast(next ? 'Watermark shown' : 'Watermark hidden');
      }
    } else if (act === 'reset') {
      resetChart();
    }
  });
  document.addEventListener('click', (e) => {
    if (!cxMenu.hidden && !cxMenu.contains(e.target)) cxMenu.hidden = true;
  });
  window.addEventListener('blur', () => { cxMenu.hidden = true; });
  window.addEventListener('resize', () => { cxMenu.hidden = true; });
  document.addEventListener('scroll', () => { cxMenu.hidden = true; }, true);

  function updateCtypeUI() {
    document.querySelectorAll('#ctype-group .icon-btn').forEach((b) => {
      const on = b.dataset.ctype === C.state.chartType;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
  }
  // the filled-Candles type lives only in the Settings panel now — the
  // on-page ctype group keeps Hollow + Line so mobile tool rows stay lean
  const ctypeCandlesBtn = document.getElementById('ctype-candles');
  if (ctypeCandlesBtn) ctypeCandlesBtn.addEventListener('click', () => C.setChartType('candles'));
  const ctypeHollowBtn = document.getElementById('ctype-hollow');
  if (ctypeHollowBtn) ctypeHollowBtn.addEventListener('click', () => C.setChartType('hollow'));
  const ctypeLineBtn = document.getElementById('ctype-line');
  if (ctypeLineBtn) ctypeLineBtn.addEventListener('click', () => C.setChartType('line'));
  // Task 48 — three more chart types share the same tiles → settings sync
  const ctypeBarsBtn = document.getElementById('ctype-bars');
  if (ctypeBarsBtn) ctypeBarsBtn.addEventListener('click', () => C.setChartType('bars'));
  const ctypeAreaBtn = document.getElementById('ctype-area');
  if (ctypeAreaBtn) ctypeAreaBtn.addEventListener('click', () => C.setChartType('area'));
  const ctypeBaselineBtn = document.getElementById('ctype-heikin');
  if (ctypeBaselineBtn) ctypeBaselineBtn.addEventListener('click', () => C.setChartType('heikin'));

  // ------------------------------------------------------------------
  // Settings panel — gear button in the Tools-window header (Option C).
  // One modal that groups the chart-level display switches: chart type
  // (the filled Candles type is ALSO in the window tiles, both stay in
  // sync), watermark, footprint-only mode and the order-flow suite.
  // Styles are injected from here; the shared stylesheet stays untouched.
  // ------------------------------------------------------------------
  const twHeadTools = document.getElementById('tw-head-tools'); // Tools window header (Option C)
  const toolbar2El = document.getElementById('toolbar2');       // legacy anchor — pages without the window
  const paletteBtnEl = document.getElementById('palette-btn');
  const gearHost = twHeadTools || (toolbar2El && paletteBtnEl ? toolbar2El : null);
  if (gearHost) {
    const gear = document.createElement('button');
    gear.className = 'tool-btn';
    gear.id = 'settings-btn';
    gear.type = 'button';
    gear.title = 'Settings — chart type, watermark, order flow';
    gear.setAttribute('aria-haspopup', 'dialog');
    gear.innerHTML =
      '<svg viewBox="0 0 24 24" width="17" height="17"><circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M10.3 3.2h3.4l.4 2.1c.6.2 1.2.5 1.7.9l2-.8 1.7 2.9-1.6 1.5c.1.3.1.7.1 1s0 .7-.1 1l1.6 1.5-1.7 2.9-2-.8c-.5.4-1.1.7-1.7.9l-.4 2.1h-3.4l-.4-2.1c-.6-.2-1.2-.5-1.7-.9l-2 .8-1.7-2.9 1.6-1.5a6 6 0 010-2l-1.6-1.5 1.7-2.9 2 .8c.5-.4 1.1-.7 1.7-.9z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    if (twHeadTools) twHeadTools.appendChild(gear);
    else toolbar2El.insertBefore(gear, paletteBtnEl.nextSibling);

    const setStyle = document.createElement('style');
    setStyle.id = 'set-style';
    setStyle.textContent =
      '#set-backdrop .set-sec{margin:0 0 16px}' +
      '#set-backdrop .set-sec h4{margin:0 0 8px;font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;color:var(--text-2)}' +
      '#set-backdrop .set-seg{display:flex;gap:6px;flex-wrap:wrap}' +
      '#set-backdrop .set-seg button{flex:1 1 96px;padding:8px 6px;border:1px solid var(--border);' +
      'border-radius:8px;background:var(--panel);color:var(--text);font-size:12px;font-weight:600;cursor:pointer}' +
      '#set-backdrop .set-seg button.active{border-color:var(--accent);color:var(--accent);' +
      'background:color-mix(in srgb, var(--accent) 9%, transparent)}' +
      '#set-backdrop .set-row{display:flex;align-items:center;justify-content:space-between;gap:10px;' +
      'padding:6px 0;font-size:12.5px}' +
      '#set-backdrop .set-row select{width:104px}' +
      '#set-backdrop .set-row input{padding:6px 8px;border:1px solid var(--border);border-radius:7px;background:var(--bg,#fff);color:var(--text);font-size:12px;font-family:inherit}' +
      '#set-backdrop .set-note{font-size:10.5px;color:var(--text-2);line-height:1.5;margin-top:6px}';
    document.head.appendChild(setStyle);

    const setBd = document.createElement('div');
    setBd.id = 'set-backdrop';
    setBd.className = 'modal-backdrop';
    setBd.hidden = true;
    setBd.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="set-title">' +
      '<div class="modal-head"><div class="modal-title" id="set-title">Chart settings</div>' +
      '<button id="set-close" class="icon-btn" title="Close" type="button">' +
      '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
      '</button></div>' +
      '<div class="modal-body">' +
      '<div class="set-sec"><h4>Theme</h4><div class="set-seg" id="set-theme">' +
      '<button type="button" data-th="light" title="Light chrome — dark ink">Light</button>' +
      '<button type="button" data-th="dark" title="Dark chrome — light ink">Dark</button>' +
      '</div>' +
      '<div class="set-note">The whole terminal cross-fades — chrome, candles and drawings re-ink together so nothing turns invisible. Your choice is remembered on this device.</div>' +
      '</div>' +
      '<div class="set-sec"><h4>Chart type</h4><div class="set-seg" id="set-ctype">' +
      '<button type="button" data-ct="candles" title="Classic filled candlesticks">Candles</button>' +
      '<button type="button" data-ct="hollow" title="Hollow bullish candlesticks">Hollow candles</button>' +
      '<button type="button" data-ct="line" title="Close-price line">Line</button>' +
      '<button type="button" data-ct="bars" title="OHLC bars — open/close ticks colored by direction">Bars</button>' +
      '<button type="button" data-ct="area" title="Close line with a gradient fill">Area</button>' +
      '<button type="button" data-ct="heikin" title="Heikin Ashi — smoothed candlesticks that filter noise">Heikin Ashi</button>' +
      '</div></div>' +
      '<div class="set-sec"><h4>Scale &amp; grid</h4>' +
      '<label class="set-row"><span>Logarithmic scale</span><input type="checkbox" id="set-log" /></label>' +
      '<label class="set-row"><span>Percentage scale</span><input type="checkbox" id="set-pct" /></label>' +
      '<label class="set-row"><span>Grid lines</span><input type="checkbox" id="set-grid" /></label>' +
      '<label class="set-row"><span>Magnet crosshair — snap to OHLC</span><input type="checkbox" id="set-magnet" /></label>' +
      '<div class="set-note">Log and percentage change the right price axis. Magnet snaps the crosshair to open / high / low / close.</div>' +
      '</div>' +
      '<div class="set-sec"><h4>Display</h4>' +
      '<label class="set-row"><span>Show watermark (symbol · CoreX)</span><input type="checkbox" id="set-wm" /></label>' +
      '<label class="set-row"><span>Order flow only — hide candles</span><input type="checkbox" id="set-fponly" /></label>' +
      '</div>' +
      '<div class="set-sec"><h4>Assistant</h4>' +
      '<label class="set-row"><span>Show Pip — the on-page assistant</span><input type="checkbox" id="set-pip" /></label>' +
      '<div class="set-note">Pip answers questions and carries OS Messages. Turning it off removes the launcher everywhere in CoreX on this device — turn it back on here anytime.</div>' +
      '</div>' +
      '<div class="set-sec"><h4>Data source — bring your own broker API</h4>' +
      '<label class="set-row"><span>Use my own OANDA API for metals &amp; forex</span><input type="checkbox" id="set-own-on" /></label>' +
      '<div class="set-row"><span>Account ID</span><input id="set-own-acct" type="text" style="width:158px" placeholder="101-004-1234567-1" autocomplete="off" spellcheck="false" /></div>' +
      '<div class="set-row"><span>API token</span><input id="set-own-key" type="password" style="width:158px" placeholder="personal access token" autocomplete="new-password" /></div>' +
      '<div class="set-row" style="justify-content:flex-end"><button type="button" id="set-own-test" class="btn-ghost">Test connection</button></div>' +
      '<div class="set-note">Charts and live prices work for everyone with zero setup — no keys required. Plug in your OWN OANDA v20 token only if you want your metals + forex feed to ride your personal API quota instead of the shared one (handy when the site is busy). Crypto needs no key; stocks &amp; indices ride Yahoo. The token stays in this browser and travels only to the same-origin proxy at request time — it is never stored server-side and never included in backups.</div>' +
      '<div class="set-row" style="margin-top:10px"><span>Default broker feed — access password</span><input id="set-unlock-pass" type="password" style="width:158px" placeholder="owner access password" autocomplete="new-password" /></div>' +
      '<div class="set-row" style="justify-content:flex-end"><button type="button" id="set-unlock-off" class="btn-ghost" hidden>Remove unlock</button><button type="button" id="set-unlock" class="btn-ghost">Unlock broker feed</button></div>' +
      '<div class="set-note">Have an access password from the site owner? Enter it once to enable the default OANDA broker feed on this device — no API key needed. The password is checked server-side and never stored here; only an anonymous token is kept on this device, and it is never included in backups.</div>' +
      '</div>' +
      '<div class="set-sec" id="set-fpsec"><h4>Order flow</h4>' +
      '<label class="set-row"><span>Order flow overlay</span><input type="checkbox" id="set-fp-on" /></label>' +
      '<div class="set-row"><span>Cell colors</span><select id="set-fp-colors">' +
      '<option value="candles">Match candles</option><option value="classic">Classic</option></select></div>' +
      '<div class="set-row"><span>Rows per candle</span><select id="set-fp-rows"></select></div>' +
      '<div class="set-row"><span>Imbalance</span><select id="set-fp-imb">' +
      '<option value="0">Off</option><option value="2">×2</option><option value="3">×3</option><option value="5">×5</option></select></div>' +
      '<label class="set-row"><span>Cumulative delta</span><input type="checkbox" id="set-fp-cvd" /></label>' +
      '<label class="set-row"><span>Volume profile</span><input type="checkbox" id="set-fp-profile" /></label>' +
      '<label class="set-row"><span>Flow signals</span><input type="checkbox" id="set-fp-signals" /></label>' +
      '<label class="set-row"><span>Big-order bubbles</span><input type="checkbox" id="set-fp-bubbles" /></label>' +
      '<div class="set-row"><span>Bubble threshold</span><select id="set-fp-bt">' +
      '<option value="1.5">Sensitive ×1.5</option><option value="2">Normal ×2</option><option value="3">Strict ×3</option></select></div>' +
      '<label class="set-row"><span>Mini flow when zoomed out</span><input type="checkbox" id="set-fp-mini" /></label>' +
      '<label class="set-row"><span>Delta histogram</span><input type="checkbox" id="set-fp-dh" /></label>' +
      '<div class="set-note">Crypto shows real Binance order flow (tick-exact at close zoom). Forex &amp; CFDs are estimated from volume. Mini flow keeps the flow readable at any zoom — even with the candles hidden.</div>' +
      '</div>' +
      '<div class="set-sec" id="set-flowsec"><h4>Deep flow suite</h4>' +
      '<label class="set-row"><span>Tape feed</span><input type="checkbox" id="set-fl-tape" /></label>' +
      '<label class="set-row"><span>DOM ladder</span><input type="checkbox" id="set-fl-dom" /></label>' +
      '<label class="set-row"><span>Liquidity heatmap (on chart)</span><input type="checkbox" id="set-fl-heat" /></label>' +
      '<label class="set-row"><span>Liquidity pools (on chart)</span><input type="checkbox" id="set-fl-levels" /></label>' +
      '<label class="set-row"><span>Cumulative delta line</span><input type="checkbox" id="set-fl-delta" /></label>' +
      '<label class="set-row"><span>Big-trade tracker</span><input type="checkbox" id="set-fl-tracker" /></label>' +
      '<label class="set-row"><span>Event markers</span><input type="checkbox" id="set-fl-markers" /></label>' +
      '<label class="set-row"><span>Event detectors</span><input type="checkbox" id="set-fl-events" /></label>' +
      '<div class="set-row"><span>Heatmap intensity</span><select id="set-fl-heatint">' +
      '<option value="1">Low</option><option value="2">Mid</option><option value="3">Hot</option></select></div>' +
      '<div class="set-note">The flow panel button lives in Tools → Actions. Crypto gets the real Binance tape + 20-level depth; gold &amp; forex get the real OANDA order book, spread and liquidity heatmap (no public tick tape exists there).</div>' +
      '</div>' +
      '<div class="set-sec"><h4>Data — backup &amp; restore</h4>' +
      '<div class="set-seg">' +
      '<button type="button" id="set-export">Export settings</button>' +
      '<button type="button" id="set-import">Import backup</button>' +
      '</div>' +
      '<input type="file" id="set-import-file" accept="application/json,.json" hidden />' +
      '<div class="set-note">Export saves every CoreX preference (instruments, studies, drawings, order-flow, palette, layout…) to a JSON file. Import restores it — on any device or edition. Exchange API keys are NOT included — they never leave this device.</div>' +
      '</div>' +
      '</div></div>';
    document.body.appendChild(setBd);

    // rows select — 8..48 step 4, mirrors the ƒx menu number input bounds
    const rowsSel = setBd.querySelector('#set-fp-rows');
    for (let n = 8; n <= 48; n += 4) {
      const o = document.createElement('option');
      o.value = String(n); o.textContent = String(n);
      rowsSel.appendChild(o);
    }

    const fpApi = () => (window.COREX && COREX.footprint) || null;
    const flowApi = () => (window.COREX && COREX.flowui) || null;

    function syncFlowUI() {
      const fl = flowApi();
      const sec = setBd.querySelector('#set-flowsec');
      if (!fl) { sec.hidden = true; return; }
      sec.hidden = false;
      const st = fl.state();
      setBd.querySelector('#set-fl-tape').checked = !!st.tape;
      setBd.querySelector('#set-fl-dom').checked = !!st.dom;
      setBd.querySelector('#set-fl-heat').checked = !!st.heat;
      setBd.querySelector('#set-fl-levels').checked = !!st.levels;
      setBd.querySelector('#set-fl-delta').checked = !!st.delta;
      setBd.querySelector('#set-fl-tracker').checked = !!st.tracker;
      setBd.querySelector('#set-fl-markers').checked = !!st.markers;
      setBd.querySelector('#set-fl-events').checked = !!st.events;
      setBd.querySelector('#set-fl-heatint').value = String(st.heatInt || 2);
    }

    function syncSettingsUI() {
      syncThemeSegUI();
      setBd.querySelectorAll('#set-ctype [data-ct]').forEach((b) => {
        b.classList.toggle('active', b.dataset.ct === C.state.chartType);
      });
      setBd.querySelector('#set-pip').checked = (() => { try { return localStorage.getItem('cx-pip-off') !== '1'; } catch (e) { return true; } })();
      // v54 — bring-your-own OANDA API (shared key across editions)
      (() => {
        let own = null;
        try { own = JSON.parse(localStorage.getItem('cx.oanda.own.v1') || 'null'); } catch (e) { own = null; }
        own = (own && typeof own === 'object') ? own : {};
        setBd.querySelector('#set-own-on').checked = !!own.on;
        setBd.querySelector('#set-own-acct').value = own.acct || '';
        setBd.querySelector('#set-own-key').value = own.key || '';
      })();
      // v60.7.1 — access-unlock state: label + remove-button visibility
      (() => {
        let un = null;
        try { un = JSON.parse(localStorage.getItem('cx.oanda.unlock.v1') || 'null'); } catch (e) { un = null; }
        const on = !!(un && un.token && (!un.exp || un.exp > Date.now()));
        const offBtn = setBd.querySelector('#set-unlock-off');
        if (offBtn) offBtn.hidden = !on;
        const ub = setBd.querySelector('#set-unlock');
        if (ub) ub.textContent = on ? 'Unlocked — broker feed active' : 'Unlock broker feed';
      })();
      setBd.querySelector('#set-wm').checked = C.chartApi.watermarkVisible();
      setBd.querySelector('#set-fponly').checked =
        C.chartApi.candlesHidden ? C.chartApi.candlesHidden() : false;
      // Task 48 — scale & grid preferences (all persisted by chart.js)
      const logEl = setBd.querySelector('#set-log');
      const pctEl = setBd.querySelector('#set-pct');
      const sm = C.chartApi.scaleMode ? C.chartApi.scaleMode() : 'normal';
      logEl.checked = sm === 'log';
      pctEl.checked = sm === 'pct';
      setBd.querySelector('#set-grid').checked = C.chartApi.gridVisible ? C.chartApi.gridVisible() : true;
      setBd.querySelector('#set-magnet').checked = C.chartApi.magnetCrosshair ? C.chartApi.magnetCrosshair() : false;
      const fp = fpApi();
      const sec = setBd.querySelector('#set-fpsec');
      if (!fp) { sec.hidden = true; return; }
      sec.hidden = false;
      const st = fp.state();
      setBd.querySelector('#set-fp-on').checked = st.on;
      setBd.querySelector('#set-fp-colors').value = st.colorMode;
      rowsSel.value = String(st.levels);
      if (rowsSel.selectedIndex < 0) rowsSel.value = '24';
      setBd.querySelector('#set-fp-imb').value = String(st.imbRatio);
      setBd.querySelector('#set-fp-cvd').checked = st.cvd;
      setBd.querySelector('#set-fp-profile').checked = st.profile;
      setBd.querySelector('#set-fp-signals').checked = st.signals;
      setBd.querySelector('#set-fp-bubbles').checked = st.bubbles;
      setBd.querySelector('#set-fp-bt').value = String(st.bubbleT);
      setBd.querySelector('#set-fp-mini').checked = st.mini;
      setBd.querySelector('#set-fp-dh').checked = st.deltahist;
      syncFlowUI();
    }

    const closeSettings = () => { setBd.hidden = true; C.ui.escLeave(setBd); };
    setBd.querySelector('#set-close').addEventListener('click', closeSettings);
    setBd.addEventListener('click', (e) => { if (e.target === setBd) closeSettings(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !setBd.hidden && C.ui.escIsTop(setBd)) closeSettings();
    });

    // v59 — theme switching moved here from the header: the Settings gear
    // carries a Light / Dark segmented control (the header pill remains
    // only on the shared viewer, which has no settings gear). CXTheme owns
    // persistence, the cross-fade, favicon/brand swap and the ink safety.
    const themeSeg = setBd.querySelector('#set-theme');
    function syncThemeSegUI() {
      if (!themeSeg) return;
      const t = (window.CXTheme && window.CXTheme.get && window.CXTheme.get()) ||
        document.documentElement.dataset.theme || 'light';
      themeSeg.querySelectorAll('[data-th]').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-th') === t);
      });
    }
    if (themeSeg) {
      themeSeg.addEventListener('click', (e) => {
        const b = e.target.closest('[data-th]');
        if (!b || !window.CXTheme) return;
        if (window.CXTheme.get && window.CXTheme.get() === b.getAttribute('data-th')) return;
        window.CXTheme.set(b.getAttribute('data-th'));
        syncThemeSegUI();
      });
      if (window.CXTheme && window.CXTheme.onChange) window.CXTheme.onChange(syncThemeSegUI);
    }

    // footprint.js keeps its ƒx menu row in sync through this event
    const fpChanged = () => {
      try { document.dispatchEvent(new CustomEvent('fp-settings-changed')); } catch (e) { /* old browser */ }
    };

    // flowui keeps the ƒx menu section in sync through the same pattern
    const flChanged = () => { if (!setBd.hidden) syncFlowUI(); };
    C.on('flow-settings-changed', flChanged);
    // Settings rows → flow engine (two-way: flow-settings-changed re-syncs)
    const FL_MAP = [['set-fl-tape', 'tape'], ['set-fl-dom', 'dom'], ['set-fl-heat', 'heat'],
      ['set-fl-levels', 'levels'], ['set-fl-delta', 'delta'], ['set-fl-tracker', 'tracker'],
      ['set-fl-markers', 'markers'], ['set-fl-events', 'events']];
    for (const [elId, key] of FL_MAP) {
      setBd.querySelector('#' + elId).addEventListener('change', (e) => {
        const fl = flowApi(); if (!fl) return;
        fl.set(key, e.target.checked);
        toast(key.charAt(0).toUpperCase() + key.slice(1) + (e.target.checked ? ' on' : ' off'));
      });
    }
    setBd.querySelector('#set-fl-heatint').addEventListener('change', (e) => {
      const fl = flowApi(); if (!fl) return;
      fl.set('heatInt', parseInt(e.target.value, 10) || 2);
      toast('Heatmap intensity — ' + e.target.selectedOptions[0].textContent);
    });

    setBd.querySelector('#set-ctype').addEventListener('click', (e) => {
      const b = e.target.closest('[data-ct]');
      if (!b || b.dataset.ct === C.state.chartType) return;
      C.setChartType(b.dataset.ct);
      syncSettingsUI();
    });
    // Task 48 — scale & grid switches (log / pct are mutually exclusive)
    setBd.querySelector('#set-log').addEventListener('change', (e) => {
      const on = e.target.checked && C.chartApi.scaleMode() !== 'log';
      C.chartApi.setScaleMode(on ? 'log' : 'normal');
      e.target.checked = C.chartApi.scaleMode() === 'log';
      setBd.querySelector('#set-pct').checked = false;
      toast(e.target.checked ? 'Logarithmic scale on' : 'Scale back to normal');
    });
    setBd.querySelector('#set-pct').addEventListener('change', (e) => {
      const on = e.target.checked && C.chartApi.scaleMode() !== 'pct';
      C.chartApi.setScaleMode(on ? 'pct' : 'normal');
      e.target.checked = C.chartApi.scaleMode() === 'pct';
      setBd.querySelector('#set-log').checked = false;
      toast(e.target.checked ? 'Percentage scale on' : 'Scale back to normal');
    });
    setBd.querySelector('#set-grid').addEventListener('change', (e) => {
      C.chartApi.setGridVisible(e.target.checked);
      toast(e.target.checked ? 'Grid lines shown' : 'Grid lines hidden');
    });
    setBd.querySelector('#set-magnet').addEventListener('change', (e) => {
      C.chartApi.setMagnetCrosshair(e.target.checked);
      toast(e.target.checked ? 'Magnet crosshair on — snaps to OHLC' : 'Crosshair back to free');
    });
    // Task 50 — Data backup: export / import every CoreX preference key
    // (cx.* + corex*) as a JSON file; import writes the keys back and
    // reloads so every module boots from the restored state.
    const COREX_KEY = /^(cx\.|corex)/;
    function corexKeys() {
      const out = [];
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && COREX_KEY.test(k)) out.push(k);
        }
      } catch (e) { /* private mode */ }
      return out;
    }
    setBd.querySelector('#set-export').addEventListener('click', () => {
      // v52.5 — cx.trade.accounts (exchange apiKey/apiSecret/passphrase) is
      // deliberately EXCLUDED: the backup file is meant to be shared or
      // stored, and silently carrying live trading secrets in plaintext
      // JSON was an oversharing trap. Keys stay device-local.
      const dump = {};
      for (const k of corexKeys()) {
        if (k === 'cx.trade.accounts' || k === 'cx.oanda.own.v1' || k === 'cx.oanda.unlock.v1') continue;   // v54/v60.7.1 — own OANDA token + access unlock stay device-local too
        try { dump[k] = localStorage.getItem(k); } catch (e) { /* skip */ }
      }
      dump.__corex_backup = { v: 1, at: new Date().toISOString(), href: location.pathname, note: 'trading API keys not included' };
      const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'corex-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { try { URL.revokeObjectURL(a.href); a.remove(); } catch (e) { /* ignore */ } }, 800);
      toast('Backup exported — ' + Math.max(0, Object.keys(dump).length - 1) + ' settings (API keys not included)');
    });
    const importFile = setBd.querySelector('#set-import-file');
    setBd.querySelector('#set-import').addEventListener('click', () => importFile.click());
    importFile.addEventListener('change', () => {
      const f = importFile.files && importFile.files[0];
      importFile.value = '';
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        let dump = null;
        try { dump = JSON.parse(String(r.result || '{}')); } catch (e) { dump = null; }
        if (!dump || typeof dump !== 'object' || !dump.__corex_backup) {
          toast('Not a CoreX backup file');
          return;
        }
        let n = 0;
        for (const k of Object.keys(dump)) {
          if (!COREX_KEY.test(k)) continue;
          const v = dump[k];
          if (typeof v !== 'string') continue;
          try { localStorage.setItem(k, v); n++; } catch (e) { /* skip */ }
        }
        toast('Backup restored — ' + n + ' settings. Reloading…');
        setTimeout(() => { try { location.reload(); } catch (e) { /* ignore */ } }, 900);
      };
      r.readAsText(f);
    });
    setBd.querySelector('#set-pip').addEventListener('change', (e) => {
      try { localStorage.setItem('cx-pip-off', e.target.checked ? '0' : '1'); } catch (err) {}
      try { window.dispatchEvent(new Event('corex-pip-toggle')); } catch (err) {}
      toast(e.target.checked ? 'Pip is back — launcher restored' : 'Pip is off — re-enable it here in chart settings');
    });
    // v54 — bring-your-own OANDA API: saved per keystroke-commit to the
    // same-device store, read by data.js on every OANDA request. The key
    // never appears in backups (see the export exclusion below) and is
    // sent only as a request header to the same-origin oanda.php proxy.
    const OWN_KEY = 'cx.oanda.own.v1';
    function ownRead() {
      try { return JSON.parse(localStorage.getItem(OWN_KEY) || 'null') || {}; } catch (e) { return {}; }
    }
    function ownWrite(patch) {
      const v = Object.assign(ownRead(), patch);
      if (!v.on && !v.acct && !v.key) { try { localStorage.removeItem(OWN_KEY); } catch (e) { /* ignore */ } return; }
      try { localStorage.setItem(OWN_KEY, JSON.stringify(v)); } catch (e) { /* quota */ }
    }
    setBd.querySelector('#set-own-on').addEventListener('change', (e) => {
      ownWrite({ on: e.target.checked });
      toast(e.target.checked
        ? 'Own OANDA API on — metals & forex now ride your personal quota'
        : 'Back to the shared CoreX relay for metals & forex');
    });
    setBd.querySelector('#set-own-acct').addEventListener('change', (e) => {
      ownWrite({ acct: e.target.value.trim() });
      toast('OANDA account saved on this device');
    });
    setBd.querySelector('#set-own-key').addEventListener('change', (e) => {
      ownWrite({ key: e.target.value.trim() });
      toast('OANDA token saved on this device — never uploaded in backups');
    });
    setBd.querySelector('#set-own-test').addEventListener('click', async () => {
      const btn = setBd.querySelector('#set-own-test');
      btn.disabled = true;
      try {
        const own = ownRead();
        const h = new Headers();
        if (own.key) h.set('X-CX-Own-Key', own.key);
        if (own.acct) h.set('X-CX-Own-Account', own.acct);
        h.set('X-CX-Own-On', '1');
        const r = await fetch(C.apiBase + 'oanda.php?instrument=XAU_USD&granularity=M1&count=1', { headers: h, cache: 'no-store' });
        const j = await r.json().catch(() => null);
        if (j && j.ok && j.own) toast('Own API works — served with YOUR token (' + (j.env || 'practice') + ').');
        else if (j && j.ok) toast('Connected, but the proxy used the shared token — check the toggle is on.');
        else toast('Own API failed: ' + ((j && j.error) || ('HTTP ' + r.status)) + ' — check token/account.' );
      } catch (err) {
        toast('Test failed — ' + (err.message || 'network'));
      }
      btn.disabled = false;
    });
    // v60.7.1 — access-password unlock of the default OANDA broker feed.
    // The password is verified SERVER-side (api/passgate.php — the check
    // runs against a hash; the plaintext is stored nowhere in the site).
    // Only the issued anonymous token lands on this device, attached to
    // oanda.php requests as X-CX-Unlock. Excluded from settings backups
    // (same exclusion as the own OANDA token below).
    setBd.querySelector('#set-unlock').addEventListener('click', async () => {
      const btn = setBd.querySelector('#set-unlock');
      const inp = setBd.querySelector('#set-unlock-pass');
      const pass = ((inp && inp.value) || '').trim();
      if (!pass) { toast('Enter the access password first'); if (inp) inp.focus(); return; }
      btn.disabled = true;
      try {
        const r = await fetch(C.apiBase + 'passgate.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pass: pass }),
          cache: 'no-store',
        });
        const j = await r.json().catch(() => null);
        if (j && j.ok && j.token) {
          try { localStorage.setItem('cx.oanda.unlock.v1', JSON.stringify({ token: String(j.token).slice(0, 128), at: Date.now() })); } catch (e) { /* quota */ }
          if (inp) inp.value = '';
          toast('Broker feed unlocked — metals & forex return to live OANDA data on this device');
          if (C.oandaFeedChanged) C.oandaFeedChanged();   // feeds + active chart switch in place
          syncSettingsUI();
        } else {
          toast((j && j.error) || ('Unlock failed — HTTP ' + r.status));
        }
      } catch (err) {
        toast('Unlock failed — ' + (err.message || 'network'));
      }
      btn.disabled = false;
    });
    setBd.querySelector('#set-unlock-off').addEventListener('click', () => {
      try { localStorage.removeItem('cx.oanda.unlock.v1'); } catch (e) { /* ignore */ }
      toast('Unlock removed — this device is back on the standard feeds');
      if (C.oandaFeedChanged) C.oandaFeedChanged();
      syncSettingsUI();
    });
    // Enter in the password field submits the unlock (no form here)
    setBd.querySelector('#set-unlock-pass').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); setBd.querySelector('#set-unlock').click(); }
    });
    setBd.querySelector('#set-wm').addEventListener('change', (e) => {
      C.chartApi.setWatermarkVisible(e.target.checked);
      toast(e.target.checked ? 'Watermark shown' : 'Watermark hidden');
    });
    setBd.querySelector('#set-fponly').addEventListener('change', (e) => {
      if (C.chartApi.setCandlesHidden) C.chartApi.setCandlesHidden(e.target.checked);
      toast(e.target.checked ? 'Order flow only — candles hidden' : 'Candles visible again');
    });
    setBd.querySelector('#set-fp-on').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return;
      fp.setEnabled(e.target.checked); fpChanged();
    });
    setBd.querySelector('#set-fp-colors').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return;
      fp.setColorMode(e.target.value); fpChanged();
    });
    rowsSel.addEventListener('change', () => {
      const fp = fpApi(); if (!fp) return;
      fp.setLevels(parseInt(rowsSel.value, 10)); fpChanged();
    });
    setBd.querySelector('#set-fp-imb').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return;
      fp.setImbRatio(e.target.value); fpChanged();
    });
    setBd.querySelector('#set-fp-cvd').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return; fp.setCvd(e.target.checked); fpChanged();
    });
    setBd.querySelector('#set-fp-profile').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return; fp.setProfile(e.target.checked); fpChanged();
    });
    setBd.querySelector('#set-fp-signals').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return; fp.setSignals(e.target.checked); fpChanged();
    });
    // Task 49 — big-order bubbles / mini flow / delta histogram
    setBd.querySelector('#set-fp-bubbles').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return; fp.setBubbles(e.target.checked); fpChanged();
    });
    setBd.querySelector('#set-fp-bt').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return; fp.setBubbleT(e.target.value); fpChanged();
    });
    setBd.querySelector('#set-fp-mini').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return; fp.setMini(e.target.checked); fpChanged();
    });
    setBd.querySelector('#set-fp-dh').addEventListener('change', (e) => {
      const fp = fpApi(); if (!fp) return; fp.setDeltaHist(e.target.checked); fpChanged();
    });

    // keep the modal fresh when the chart type changes elsewhere
    C.on('charttype-changed', () => { if (!setBd.hidden) syncSettingsUI(); });

    gear.addEventListener('click', () => {
      syncSettingsUI();
      setBd.hidden = false;
      C.ui.escEnter(setBd);
    });
  }

  // ------------------------------------------------------------------
  // Connection badge
  // ------------------------------------------------------------------
  let lastStatus = { binance: false, yahoo: false };
  C.on('status', (s) => {
    lastStatus = s;
    const badge = document.getElementById('conn-badge');
    const label = document.getElementById('conn-label');
    const all = s.binance && s.yahoo;
    const any = s.binance || s.yahoo;
    badge.className = 'conn-badge ' + (all ? 'live' : any ? 'partial' : 'offline');
    label.textContent = all ? 'Live' : any ? 'Partial' : 'Offline';
  });

  // ------------------------------------------------------------------
  // Mobile tabs + right-sidebar tabs (Trend Finder / News)
  // ------------------------------------------------------------------
  function switchView(view) {
    document.querySelectorAll('#mobile-tabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === view);
    });
    document.body.dataset.view = view;
    if (view === 'trend' || view === 'news') setSidePanel(view);
  }
  document.querySelectorAll('#mobile-tabs button').forEach((b) => {
    b.addEventListener('click', () => switchView(b.dataset.view));
  });

  // ------------------------------------------------------------------
  // v59.9 — collapsible nav dock (phones): a downward swipe on the
  // bottom dock pockets it into a small bar on the LEFT BOTTOM edge of
  // the device; tapping that bar brings the dock back. No close button
  // anywhere — the dock keeps its exact look, the swipe IS the toggle.
  // The choice persists per device ('cx.navdock'), and the pocket bar
  // only exists inside the phone media query (desktop never shows it).
  // ------------------------------------------------------------------
  const navDock = document.getElementById('mobile-tabs');
  if (navDock) {
    const NAVDOCK_KEY = 'cx.navdock';            // '0' = pocketed, '1' = open
    let navMin = false;
    try { navMin = localStorage.getItem(NAVDOCK_KEY) === '0'; } catch (e) { /* private mode */ }
    const dockBar = document.createElement('button');
    dockBar.type = 'button';
    dockBar.id = 'dock-min-bar';
    dockBar.className = 'dock-min-bar';
    dockBar.setAttribute('aria-label', 'Show navigation');
    dockBar.setAttribute('aria-controls', 'mobile-tabs');
    dockBar.setAttribute('aria-expanded', 'false');
    dockBar.title = 'Show navigation';
    dockBar.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 19V5m0 0l-5.5 5.5M12 5l5.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    document.body.appendChild(dockBar);
    // v59.10 — marks the ui.js-driven app pages (terminal + categories).
    // style.css uses it to remove the chart legend on phones; embed/heatmap
    // never load ui.js so their legends survive untouched.
    document.body.classList.add('cx-nav-app');
    // tap-through guard (TASK 61 pattern): a swipe that pockets the dock
    // leaves the pocket bar (or fresh chrome) under the finger, and the
    // gesture's own synthesized click would instantly undo the toggle.
    // Any state CHANGE swallows the next click for 500 ms.
    let navSwallow = 0;
    document.addEventListener('click', (e) => {
      if (navSwallow && Date.now() < navSwallow) {
        e.stopPropagation(); e.preventDefault();
      }
    }, true);
    function applyNavDock() {
      document.body.classList.toggle('nav-dock-min', navMin);
      dockBar.setAttribute('aria-expanded', navMin ? 'false' : 'true');
      if (!navMin) wheelRelease(); // dock back — adopted popups go home
    }
    function setNavDock(min) {
      if (navMin !== !!min) navSwallow = Date.now() + 500;
      navMin = !!min;
      try { localStorage.setItem(NAVDOCK_KEY, navMin ? '0' : '1'); } catch (e2) { /* ignore */ }
      applyNavDock();
    }
    dockBar.addEventListener('click', (e) => {
      e.stopPropagation();
      setNavDock(false);
      toast('Navigation back — swipe down on the dock to pocket it again', 2400);
    });

    // ----------------------------------------------------------------
    // v59.10 — quick wheel: a floating scrollable strip that lives in
    // the dock's slot while the dock is pocketed. Order: asset ·
    // timeframe · trade · cloud · bell · live share. With the legend
    // removed on phones (body.cx-nav-app .legend) and the header rows
    // hidden while pocketed (body.nav-dock-min #topbar), these six are
    // the only controls left — each item proxies the real header
    // control (deferred click, same pattern as the Tools drawer) and
    // its popup is adopted to <body> while pocketed so the hidden
    // topbar cannot clip it. trade.js already re-homes its own panel
    // on phones, so the trade panel is NOT adopted here.
    // ----------------------------------------------------------------
    const wheel = document.createElement('nav');
    wheel.id = 'nav-wheel';
    wheel.className = 'nav-wheel';
    wheel.setAttribute('role', 'toolbar');
    wheel.setAttribute('aria-label', 'Quick wheel - symbol, timeframe, trade, cloud, alerts, share, pages, markets');
    const NW_ICONS = {
      caret: '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
      clock: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 7.4V12l3 1.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
      trade: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 17V7m0 10l-3.2-3.2M7 17l3.2-3.2M17 7v10m0-10l-3.2 3.2M17 7l3.2 3.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      cloud: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M17.5 19a4.5 4.5 0 01.42-8.98 6.5 6.5 0 00-12.6 1.74A4 4 0 006 19.5h11.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      bell: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M18 9a6 6 0 10-12 0c0 5-2 6-2 6h16s-2-1-2-6M10.3 19a2 2 0 003.4 0" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      share: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="6" cy="12" r="2.4" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="17.5" cy="5.5" r="2.4" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="17.5" cy="18.5" r="2.4" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8.2 10.9l7-4M8.2 13.1l7 4" stroke="currentColor" stroke-width="1.7"/></svg>',
      grid: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="13" y="4" width="7" height="7" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="4" y="13" width="7" height="7" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="13" y="13" width="7" height="7" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
      stack: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 3.4l8.2 4.1L12 11.6 3.8 7.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M3.8 12.2l8.2 4.1 8.2-4.1M3.8 16.9l8.2 4.1 8.2-4.1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    };
    function nwSep() {
      const s = document.createElement('span');
      s.className = 'nw-sep';
      s.setAttribute('aria-hidden', 'true');
      return s;
    }
    function nwButton(cls, label, svg) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'nw-item ' + cls;
      b.innerHTML = svg + (label ? '<span>' + label + '</span>' : '');
      return b;
    }
    // popup adoption: pocketed mode hides the topbar (display:none), and
    // a panel left inside it would be unrenderable — move it to <body>
    // for the pocketed session, put it back when the dock returns.
    const wheelMoved = [];
    function wheelAdopt(el) {
      if (!el || !el.parentNode || el.dataset.wheelMoved) return;
      el.dataset.wheelMoved = '1';
      wheelMoved.push({ el, parent: el.parentNode, next: el.nextSibling });
      document.body.appendChild(el);
    }
    function wheelRelease() {
      while (wheelMoved.length) {
        const m = wheelMoved.pop();
        delete m.el.dataset.wheelMoved;
        if (m.parent && m.parent.isConnected) m.parent.insertBefore(m.el, m.next);
      }
      if (typeof tfPop !== 'undefined' && tfPop) {
        tfPop.hidden = true;
        nwTf.setAttribute('aria-expanded', 'false');
      }
    }
    function wheelCloseAll() {
      for (const pid of ['alerts-panel', 'cloud-panel', 'share-panel', 'symbol-menu']) {
        const p = document.getElementById(pid);
        if (p && !p.hidden) p.hidden = true;
      }
      for (const bid of ['alerts-btn', 'cloud-btn', 'share-btn', 'symbol-btn']) {
        const b = document.getElementById(bid);
        if (b) b.setAttribute('aria-expanded', 'false');
      }
      wheelRelease();
    }

    // 1) asset — proxies the real symbol button (ui.js on the terminal,
    //    category.js on category pages binds the same element)
    const nwAsset = document.createElement('button');
    nwAsset.type = 'button';
    nwAsset.className = 'nw-item nw-asset';
    nwAsset.setAttribute('aria-label', 'Choose symbol');
    nwAsset.setAttribute('aria-haspopup', 'dialog');
    nwAsset.innerHTML = '<span class="nw-clip"><span class="nw-asset-id nw-roll">—</span></span>' + NW_ICONS.caret;
    nwAsset.addEventListener('click', (e) => {
      e.stopPropagation();
      setTimeout(() => {
        wheelAdopt(document.getElementById('symbol-menu'));
        symbolBtn.click();
      }, 0);
    });

    // 2) timeframe — wheel-owned popup (chips mirror the tf pills)
    const nwTf = document.createElement('button');
    nwTf.type = 'button';
    nwTf.className = 'nw-item nw-tf';
    nwTf.setAttribute('aria-label', 'Change timeframe');
    nwTf.setAttribute('aria-haspopup', 'menu');
    nwTf.setAttribute('aria-expanded', 'false');
    nwTf.innerHTML = NW_ICONS.clock + '<span class="nw-clip"><span class="nw-tf-label nw-roll">—</span></span>';
    const tfPop = document.createElement('div');
    tfPop.id = 'nw-tf-pop';
    tfPop.hidden = true;
    tfPop.setAttribute('role', 'menu');
    tfPop.setAttribute('aria-label', 'Timeframes');
    document.body.appendChild(tfPop);
    function syncTfPop() {
      tfPop.querySelectorAll('.nw-tf-chip').forEach((c) => {
        const on = c.dataset.tf === C.state.tf;
        c.classList.toggle('active', on);
        c.setAttribute('aria-checked', String(on));
      });
    }
    function buildTfPop() {
      tfPop.innerHTML = '';
      for (const tf of C.TIMEFRAMES) {
        // spot-only timeframes (1s) — same rule as the top bar pills
        if (tf.spotOnly) {
          const s = C.getSymbol(C.state.symbolId);
          if (!s || s.source !== 'binance-spot') continue;
        }
        const c = document.createElement('button');
        c.type = 'button';
        c.className = 'nw-tf-chip';
        c.textContent = tf.label;
        c.dataset.tf = tf.id;
        c.setAttribute('role', 'menuitemradio');
        c.addEventListener('click', (ev) => {
          ev.stopPropagation();
          C.setTf(tf.id);
          tfPop.hidden = true;
          nwTf.setAttribute('aria-expanded', 'false');
        });
        tfPop.appendChild(c);
      }
      syncTfPop();
    }
    nwTf.addEventListener('click', (e) => {
      e.stopPropagation();
      buildTfPop();
      tfPop.hidden = !tfPop.hidden;
      nwTf.setAttribute('aria-expanded', String(!tfPop.hidden));
    });
    document.addEventListener('click', (e) => {
      if (!tfPop.hidden && !tfPop.contains(e.target) && !nwTf.contains(e.target)) {
        tfPop.hidden = true;
        nwTf.setAttribute('aria-expanded', 'false');
      }
    });
    const nwTfLabel = nwTf.querySelector('.nw-tf-label');
    function syncNwTf() {
      const tf = C.getTf(C.state.tf);
      if (nwTfLabel && tf) nwTfLabel.textContent = tf.label;
      syncTfPop();
    }
    C.on('tf-changed', syncNwTf);
    syncNwTf();

    // 3) trade — the legend that hosted #trade-btn is gone on phones;
    //    this item is the trade entry now. trade.js re-homes its panel.
    const nwTrade = nwButton('nw-trade', 'Trade', NW_ICONS.trade);
    nwTrade.setAttribute('aria-label', 'Trade — market orders from this chart');
    nwTrade.addEventListener('click', (e) => {
      e.stopPropagation();
      setTimeout(() => {
        const b = document.getElementById('trade-btn');
        if (b) b.click();
        else toast('Trading unavailable on this page');
      }, 0);
    });

    // 4) cloud / 5) bell / 6) live share — icon chips proxying the
    //    header buttons (cloud.js + share.js inject theirs lazily, so
    //    resolve at tap time)
    const nwCloud = nwButton('nw-icon nw-cloud', '', NW_ICONS.cloud);
    nwCloud.setAttribute('aria-label', 'Cloud sync (encrypted)');
    nwCloud.setAttribute('aria-haspopup', 'dialog');
    nwCloud.addEventListener('click', (e) => {
      e.stopPropagation();
      setTimeout(() => {
        wheelAdopt(document.getElementById('cloud-panel'));
        const b = document.getElementById('cloud-btn');
        if (b) b.click();
        else toast('Cloud sync unavailable on this page');
      }, 0);
    });
    const nwBell = nwButton('nw-icon nw-bell', '', NW_ICONS.bell);
    nwBell.setAttribute('aria-label', 'Price alerts');
    nwBell.setAttribute('aria-haspopup', 'dialog');
    const nwBadge = document.createElement('span');
    nwBadge.className = 'nw-badge';
    nwBadge.hidden = true;
    nwBell.appendChild(nwBadge);
    nwBell.addEventListener('click', (e) => {
      e.stopPropagation();
      setTimeout(() => {
        wheelAdopt(document.getElementById('alerts-panel'));
        if (C.alerts && C.alerts.toggle) C.alerts.toggle();
        else {
          const b = document.getElementById('alerts-btn');
          if (b) b.click();
        }
      }, 0);
    });
    const nwShare = nwButton('nw-icon nw-share', '', NW_ICONS.share);
    nwShare.setAttribute('aria-label', 'Live shared charts');
    nwShare.setAttribute('aria-haspopup', 'dialog');
    nwShare.addEventListener('click', (e) => {
      e.stopPropagation();
      setTimeout(() => {
        wheelAdopt(document.getElementById('share-panel'));
        const b = document.getElementById('share-btn');
        if (b) b.click();
        else toast('Live shared charts unavailable on this page');
      }, 0);
    });

    // alerts badge mirror — the header bell is hidden while pocketed,
    // the wheel bell carries the live count instead
    const alertsBadge = document.getElementById('alerts-badge');
    if (alertsBadge && window.MutationObserver) {
      const syncBadge = () => {
        nwBadge.hidden = alertsBadge.hidden;
        nwBadge.textContent = alertsBadge.textContent;
      };
      new MutationObserver(syncBadge).observe(alertsBadge, {
        attributes: true, attributeFilter: ['hidden'],
        childList: true, characterData: true, subtree: true
      });
      syncBadge();
    }

    // symbol label sync
    const nwAssetId = nwAsset.querySelector('.nw-asset-id');
    C.on('symbol-changed', () => {
      const s = C.getSymbol(C.state.symbolId);
      if (nwAssetId && s) nwAssetId.textContent = s.id;
    });
    const s0 = C.getSymbol(C.state.symbolId);
    if (nwAssetId && s0) nwAssetId.textContent = s0.id;

    // assemble: asset · tf · trade · cloud · bell · share · pages · markets
    wheel.appendChild(nwAsset);
    wheel.appendChild(nwSep());
    wheel.appendChild(nwTf);
    wheel.appendChild(nwSep());
    wheel.appendChild(nwTrade);
    wheel.appendChild(nwSep());
    wheel.appendChild(nwCloud);
    wheel.appendChild(nwSep());
    wheel.appendChild(nwBell);
    wheel.appendChild(nwSep());
    wheel.appendChild(nwShare);
    document.body.appendChild(wheel);

    // ----------------------------------------------------------------
    // v60.6 — pocket mini-legend + settings & theme chips. The legend is
    // display:none on phones, so OHLC, the bar-close countdown and the
    // market state vanish exactly when the dock is pocketed. This strip
    // mirrors the LIVE legend nodes (#lg-ohlc / #lg-count — they keep
    // updating off-screen) via MutationObserver, same pattern as the
    // alerts-badge mirror above. The gear proxies the settings gear and
    // the sun/moon chip toggles the theme, both unreachable before.
    // ----------------------------------------------------------------
    const pocketMini = document.createElement('div');
    pocketMini.id = 'pocket-mini';
    pocketMini.setAttribute('aria-hidden', 'true');
    pocketMini.innerHTML = '<span class="pm-vals"></span><span class="pm-count"></span>';
    document.body.appendChild(pocketMini);
    const pmVals = pocketMini.querySelector('.pm-vals');
    const pmCount = pocketMini.querySelector('.pm-count');
    const lgOhlcEl = document.getElementById('lg-ohlc');
    const lgCountEl = document.getElementById('lg-count');
    if (lgOhlcEl && window.MutationObserver) {
      const pmSyncVals = () => { pmVals.innerHTML = lgOhlcEl.innerHTML; };
      new MutationObserver(pmSyncVals).observe(lgOhlcEl, { childList: true, subtree: true, characterData: true });
      pmSyncVals();
    }
    if (lgCountEl && window.MutationObserver) {
      const pmSyncCount = () => {
        pmCount.hidden = !!lgCountEl.hidden;
        pmCount.textContent = lgCountEl.textContent;
      };
      new MutationObserver(pmSyncCount).observe(lgCountEl, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
      pmSyncCount();
    }

    const nwGear = nwButton('nw-icon nw-gear', '',
      '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M10.3 3.2h3.4l.4 2.1c.6.2 1.2.5 1.7.9l2-.8 1.7 2.9-1.6 1.5c.1.3.1.7.1 1s0 .7-.1 1l1.6 1.5-1.7 2.9-2-.8c-.5.4-1.1.7-1.7.9l-.4 2.1h-3.4l-.4-2.1c-.6-.2-1.2-.5-1.7-.9l-2 .8-1.7-2.9 1.6-1.5a6 6 0 010-2l-1.6-1.5 1.7-2.9 2 .8c.5-.4 1.1-.7 1.7-.9z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>');
    nwGear.setAttribute('aria-label', 'Settings');
    nwGear.setAttribute('aria-haspopup', 'dialog');
    nwGear.addEventListener('click', (e) => {
      e.stopPropagation();
      setTimeout(() => {
        const g = document.getElementById('settings-btn');
        if (g) g.click();
        else toast('Settings unavailable on this page');
      }, 0);
    });
    const nwTheme = nwButton('nw-icon nw-theme', '',
      '<svg class="nw-theme-moon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M20.6 14.2A8.4 8.4 0 019.8 3.4a8.4 8.4 0 1010.8 10.8z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>' +
      '<svg class="nw-theme-sun" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.1 5.1l1.7 1.7M17.2 17.2l1.7 1.7M18.9 5.1l-1.7 1.7M6.8 17.2l-1.7 1.7" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>');
    nwTheme.setAttribute('aria-label', 'Toggle light / dark theme');
    nwTheme.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.CXTheme) CXTheme.toggle();
    });
    const syncThemeIcon = () => {
      const dark = window.CXTheme && CXTheme.isDark();
      nwTheme.classList.toggle('is-dark', !!dark);
    };
    if (window.CXTheme && CXTheme.onChange) CXTheme.onChange(syncThemeIcon);
    syncThemeIcon();
    wheel.appendChild(nwSep());
    wheel.appendChild(nwGear);
    wheel.appendChild(nwSep());
    wheel.appendChild(nwTheme);

    // v60.2 - the page chip and the category chip append themselves after
    // their declarations below (the assemble block above runs first), so
    // the live strip order is asset · tf · trade · cloud · bell · share
    // · gear · theme · page · [cat on category pages] - both navigation
    // chips sit one thumb-reach away from the pocket pill
    // vertical wheel/trackpad scroll rotates the strip horizontally
    wheel.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        wheel.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });

    // ----------------------------------------------------------------
    // v60.1 - pocketed brand chip: both header rows hide while the
    // dock is pocketed, so the CoreX logo moves onto the chart's
    // top-left (right of the drawing toolbar) - same brand as the
    // header, theme-aware: img[data-cx-logo] + data-light/data-dark,
    // so theme.js swaps it on every toggle exactly like the header
    // tile; creation picks the current theme's variant. style.css
    // keeps it inert (pointer-events none) and pocket-only.
    // ----------------------------------------------------------------
    const LOGO_LIGHT = 'assets/logo.png?v=20261211a';
    const LOGO_DARK = 'assets/logo-dark.png?v=20261211a';
    const nwBrand = document.createElement('div');
    nwBrand.id = 'nw-brand';
    nwBrand.setAttribute('aria-hidden', 'true');
    nwBrand.title = 'CoreX - Trading & Analytics Platform';
    nwBrand.innerHTML =
      '<img src="' + (document.documentElement.getAttribute('data-theme') === 'dark' ? LOGO_DARK : LOGO_LIGHT) + '"' +
      ' alt="" data-cx-logo="1" data-light="' + LOGO_LIGHT + '" data-dark="' + LOGO_DARK + '"' +
      ' width="20" height="20" decoding="async"><span>CoreX</span>';
    document.body.appendChild(nwBrand);

    // ----------------------------------------------------------------
    // v60.1 - rotatable slots: the asset chip and the timeframe chip
    // flip through their lists with a drag (vertical OR horizontal)
    // or a wheel/trackpad spin - no menu needed. Drag left/up = next,
    // right/down = previous (drag the list like a carousel); wheel
    // down/right = next (scroll the list). A plain tap still opens
    // the chooser popups: drags pass a 12px threshold and the tap
    // click is suppressed in the capture phase. touch-action none in
    // style.css keeps both axes away from the strip's pan-x scroll.
    // ----------------------------------------------------------------
    const NW_STEP = 30;    // px of pointer travel per flip
    const NW_SPIN = 38;    // px of wheel travel per flip
    function nwFlash(el) {
      el.classList.remove('nw-flash');
      void el.offsetWidth; // restart the pulse on rapid flips
      el.classList.add('nw-flash');
    }
    // v60.2 - slot-machine roll: the new value slides in from the flip
    // direction (down for next, up for previous) inside a clipping
    // wrapper, while nw-flash pulses the chip itself. .nw-roll marks the
    // moving label span; .nw-clip (style.css) clips the overshoot so the
    // roll reads like an odometer instead of text drifting over the UI.
    function nwRoll(el, dir) {
      const lab = el.querySelector('.nw-roll');
      if (!lab) return;
      lab.classList.remove('r-next', 'r-prev');
      void lab.offsetWidth; // restart even on rapid flips
      lab.classList.add(dir > 0 ? 'r-next' : 'r-prev');
    }
    function nwRotatable(el, flip, opts) {
      // v60.3 — opts.commitOnRelease: flips fired from a DRAG accumulate
      // into a pending offset and only commit once on pointerup. The
      // market wheel needs this — its flip navigates to another page, and
      // navigating mid-gesture tears the whole document down, kills the
      // drag and left the user unable to scroll through more than one
      // market per touch. Tap / wheel-spin still commit immediately.
      const hold = opts && opts.commitOnRelease;
      let x0 = 0, y0 = 0, pid = -1, down = false, drag = false, acc = 0;
      let pending = 0;
      let dragTimer = 0;
      el.addEventListener('pointerdown', (e) => {
        if (!e.isPrimary) return;
        x0 = e.clientX; y0 = e.clientY;
        down = true; drag = false; pid = e.pointerId; pending = 0;
        clearTimeout(dragTimer);
        try { el.setPointerCapture(pid); } catch (err) { /* old webview */ }
      });
      el.addEventListener('pointermove', (e) => {
        if (!down || e.pointerId !== pid) return;
        const dx = e.clientX - x0, dy = e.clientY - y0;
        if (!drag && Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
        drag = true;
        const horz = Math.abs(dx) >= Math.abs(dy);
        const d = horz ? dx : dy;      // dominant axis drives the flip
        const n = Math.trunc(d / NW_STEP);
        if (n !== 0) {
          if (hold) {
            pending += -n;             // left/up = next, right/down = previous
            flip(pending, true);       // preview only — nothing navigates mid-drag
          } else {
            flip(-n);                  // left/up = next, right/down = previous
          }
          // re-base ONLY the dominant axis - re-basing both would poison
          // the other axis with a phantom delta and flip straight back
          if (horz) x0 += n * NW_STEP;
          else y0 += n * NW_STEP;
        }
      });
      const nwEnd = (e) => {
        if (e.pointerId !== pid) return;
        down = false; pid = -1;
        // v60.3 — the accumulated drag commits once the finger is up
        if (hold && pending !== 0) {
          const p = pending;
          pending = 0;
          flip(p, false);              // commit
        }
        // the click that follows a drag arrives immediately; a lost
        // pointerup (pointercancel, synthetic gesture) may never send
        // one - self-heal so the next legit tap is never swallowed
        if (drag) {
          clearTimeout(dragTimer);
          dragTimer = setTimeout(() => { drag = false; }, 350);
        }
      };
      el.addEventListener('pointerup', nwEnd);
      el.addEventListener('pointercancel', nwEnd);
      // a completed drag must not ALSO fire the tap action (popup open)
      el.addEventListener('click', (e) => {
        if (drag) {
          clearTimeout(dragTimer);
          drag = false;
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      }, true);
      // wheel / trackpad spin flips too - stopPropagation keeps the
      // strip itself from panning at the same time
      el.addEventListener('wheel', (e) => {
        const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        if (!d) return;
        acc += d;
        if (Math.abs(acc) >= NW_SPIN) {
          flip(acc > 0 ? 1 : -1);      // scroll down/right = next
          acc = 0;
        }
        e.preventDefault();
        e.stopPropagation();
      }, { passive: false });
    }
    function nwFlipSymbol(dir) {
      const list = C.SYMBOLS;
      if (!list || list.length < 2) return;
      let i = 0;
      for (let k = 0; k < list.length; k++) {
        if (list[k].id === C.state.symbolId) { i = k; break; }
      }
      const s = list[(i + dir + list.length) % list.length];
      if (s && s.id !== C.state.symbolId) {
        C.setSymbol(s.id);             // 'symbol-changed' syncs the label
        nwFlash(nwAsset);
        nwRoll(nwAsset, dir);          // v60.2 - odometer roll
      }
    }
    function nwFlipTf(dir) {
      const sym = C.getSymbol(C.state.symbolId);
      // spot-only timeframes (1s) - same rule as the top bar pills
      const list = (C.TIMEFRAMES || []).filter(
        (t) => !t.spotOnly || (sym && sym.source === 'binance-spot'));
      if (list.length < 2) return;
      let i = 0;
      for (let k = 0; k < list.length; k++) {
        if (list[k].id === C.state.tf) { i = k; break; }
      }
      const t = list[(i + dir + list.length) % list.length];
      if (t && t.id !== C.state.tf) {
        C.setTf(t.id);                 // 'tf-changed' syncs the label
        nwFlash(nwTf);
        nwRoll(nwTf, dir);             // v60.2 - odometer roll
      }
    }
    nwRotatable(nwAsset, nwFlipSymbol);
    nwRotatable(nwTf, nwFlipTf);
    nwAsset.title = 'Asset - tap: full list, drag or wheel: next / previous';
    nwTf.title = 'Timeframe - tap: full list, drag or wheel: next / previous';

    // ----------------------------------------------------------------
    // v60.2 - page wheel: flips the phone views (Charts · Symbols ·
    // Trend · News) with the same drag/wheel spin as the asset and
    // timeframe slots. The dock IS #mobile-tabs, so while it is pocketed
    // there is no view switcher left anywhere - this chip replaces it.
    // A plain tap cycles to the next page; drag or wheel spin moves
    // through the list in either direction; the label mirrors the live
    // view through a MutationObserver on body[data-view], which
    // switchView() keeps up to date (also when a rail row or the
    // symbol browser switches the view programmatically).
    // ----------------------------------------------------------------
    const NW_VIEWS = [
      { id: 'chart',   label: 'Charts' },
      { id: 'symbols', label: 'Symbols' },
      { id: 'trend',   label: 'Trend' },
      { id: 'news',    label: 'News' }
    ];
    const nwPage = document.createElement('button');
    nwPage.type = 'button';
    nwPage.className = 'nw-item nw-page';
    nwPage.setAttribute('aria-label', 'Switch page - Charts, Symbols, Trend, News');
    nwPage.innerHTML = NW_ICONS.grid + '<span class="nw-clip"><span class="nw-roll nw-page-id">Charts</span></span>';
    function nwViewIndex() {
      const cur = document.body.dataset.view || 'chart';
      for (let k = 0; k < NW_VIEWS.length; k++) {
        if (NW_VIEWS[k].id === cur) return k;
      }
      return 0;
    }
    function nwSyncPage() {
      const v = NW_VIEWS[nwViewIndex()];
      const lab = nwPage.querySelector('.nw-page-id');
      if (v && lab) lab.textContent = v.label;
    }
    function nwFlipView(dir) {
      const v = NW_VIEWS[(nwViewIndex() + dir + NW_VIEWS.length) % NW_VIEWS.length];
      if (v && v.id !== (document.body.dataset.view || 'chart')) {
        switchView(v.id);              // keeps tabs + side panel in sync
        nwFlash(nwPage);
        nwRoll(nwPage, dir);
      }
    }
    nwPage.addEventListener('click', (e) => {
      e.stopPropagation();
      nwFlipView(1);                   // tap = next page
    });
    nwRotatable(nwPage, nwFlipView);
    nwPage.title = 'Page - tap: next, drag or wheel: previous / next';
    if (window.MutationObserver) {
      new MutationObserver(nwSyncPage).observe(document.body, {
        attributes: true, attributeFilter: ['data-view']
      });
    }
    nwSyncPage();
    wheel.appendChild(nwSep());
    wheel.appendChild(nwPage);

    // ----------------------------------------------------------------
    // v60.2 - market-page wheel (category pages only): Terminal ·
    // Crypto · Forex · Commodities · Stocks in the same rotatable slot.
    // Flipping navigates between the market pages; the hrefs match the
    // cat-tabs (<base href="../"> resolves them against /chart/ on
    // every category page, so "crypto/" and "" stay correct).
    // ----------------------------------------------------------------
    if (IS_CAT && Array.isArray(C.CATEGORIES) && C.CATEGORIES.length) {
      const CAT_PAGES = [{ id: '', label: 'Terminal' }].concat(
        C.CATEGORIES.map((k) => ({ id: k.id, label: k.label })));
      const nwCat = document.createElement('button');
      nwCat.type = 'button';
      nwCat.className = 'nw-item nw-cat';
      nwCat.setAttribute('aria-label', 'Switch market page - Terminal, Crypto, Forex, Commodities, Stocks');
      nwCat.innerHTML = NW_ICONS.stack + '<span class="nw-clip"><span class="nw-roll nw-cat-id">—</span></span>';
      function nwCatIndex() {
        for (let k = 0; k < CAT_PAGES.length; k++) {
          if (CAT_PAGES[k].id === C.category) return k;
        }
        return 0;
      }
      function nwSyncCat() {
        const p = CAT_PAGES[nwCatIndex()];
        const lab = nwCat.querySelector('.nw-cat-id');
        if (p && lab) lab.textContent = p.label;
      }
      function nwFlipCat(steps, preview) {
        // steps = signed offset from the current market page (the
        // category only actually changes at commit — location.href).
        const len = CAT_PAGES.length;
        const cur = nwCatIndex();
        const idx = ((cur + steps) % len + len) % len;
        const p = CAT_PAGES[idx];
        if (!p) return;
        if (preview) {
          // v60.3 — drag preview: the label rolls to the pending market
          // while the finger is still down; navigation happens once, on
          // release (nwEnd commit), so the drag is never interrupted
          const lab = nwCat.querySelector('.nw-cat-id');
          if (lab && lab.textContent !== p.label) {
            lab.textContent = p.label;
            nwFlash(nwCat);
            nwRoll(nwCat, idx > cur ? 1 : -1);
          }
          return;
        }
        if (steps === 0 || p.id === C.category) return; // net-zero drag
        location.href = p.id ? p.id + '/' : '';
      }
      nwCat.addEventListener('click', (e) => {
        e.stopPropagation();
        nwFlipCat(1);                  // tap = next market page
      });
      nwRotatable(nwCat, nwFlipCat, { commitOnRelease: true });
      nwCat.title = 'Market page - tap: next, drag or wheel: previous / next';
      nwSyncCat();
      wheel.appendChild(nwSep());
      wheel.appendChild(nwCat);
    }

    // downward swipe = pocket. Touch AND mouse (desktop only shows the
    // dock under 900px). Real-phone note: style.css sets touch-action:none
    // on the dock — without it the browser claims the vertical drag for
    // page scrolling, fires pointercancel ~10px in, and this 34px
    // threshold is never reached (the "not collapsible" bug).
    let nvX = 0, nvY = 0, nvDy = 0, nvOn = false, nvHit = false, nvPid = -1;
    const pocketDock = () => {
      nvHit = true;
      setNavDock(true);
      wheelCloseAll(); // popups open in the now-hidden header would vanish
      toast('Dock pocketed — quick wheel below · tap the bar to restore', 2400);
    };
    navDock.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary) return;              // ignore extra fingers
      // re-arm on every primary down — a lost pointerup (webview bug)
      // must never leave the dock permanently unable to pocket
      nvX = e.clientX; nvY = e.clientY; nvDy = 0;
      nvOn = true; nvHit = false; nvPid = e.pointerId;
    });
    window.addEventListener('pointermove', (e) => {
      if (!nvOn || nvHit || e.pointerId !== nvPid) return;
      const dy = e.clientY - nvY, dx = e.clientX - nvX;
      nvDy = dy;
      if (dy > 34 && dy > Math.abs(dx) + 10) pocketDock();
    });
    ['pointerup', 'pointercancel'].forEach((t) =>
      window.addEventListener(t, (e) => {
        if (e.pointerId !== nvPid) return;
        // some in-app webviews still cancel a swipe mid-drag even with
        // touch-action:none — a clearly downward interrupted gesture
        // still counts as pocket intent
        if (t === 'pointercancel' && !nvHit && nvDy > 20) pocketDock();
        nvOn = false; nvPid = -1;
      }));
    applyNavDock();
  }

  const sideTabs = document.querySelectorAll('.side-tab');
  function setSidePanel(name) {
    sideTabs.forEach((b) => b.classList.toggle('active', b.dataset.panel === name));
    const trend = document.getElementById('side-trend');
    const news = document.getElementById('side-news');
    if (trend) trend.hidden = name !== 'trend';
    if (news) news.hidden = name !== 'news';
  }
  sideTabs.forEach((b) => b.addEventListener('click', () => setSidePanel(b.dataset.panel)));
  C.side = { setPanel: setSidePanel };

  // ------------------------------------------------------------------
  // Splash / loading screen — hide on first successful chart render
  // (or after a 6.5s fallback so a failed load still reveals the page)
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
  if (C.chartApi && C.chartApi.bars && C.chartApi.bars.length) hideSplash();

  // ------------------------------------------------------------------
  // Bus wiring + boot
  // ------------------------------------------------------------------
  C.on('quote', updateQuoteUI);
  C.on('symbol-changed', () => { updateSymbolUI(); });
  C.on('tf-changed', updateTfUI);
  C.on('charttype-changed', updateCtypeUI);

  if (!IS_CAT) buildMenus();
  updateSymbolUI();
  updateTfUI();
  updateCtypeUI();
  switchView('chart');

  // ------------------------------------------------------------------
  // Embed chart modal (</> button in the top bar) — terminal only;
  // category pages omit the modal markup (embed supports core symbols).
  // ------------------------------------------------------------------
  const embedBackdrop = document.getElementById('embed-backdrop');
  const embedCode = document.getElementById('embed-code');
  const embedPreview = document.getElementById('embed-preview');

  if (embedBackdrop && embedCode && embedPreview) {
  // fill symbol / interval selects from the catalog
  const embedSymbolSel = document.getElementById('embed-symbol');
  const embedIntervalSel = document.getElementById('embed-interval');
  for (const s of C.SYMBOLS) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = `${s.id} — ${s.name}`;
    embedSymbolSel.appendChild(o);
  }
  for (const t of C.TIMEFRAMES) {
    const o = document.createElement('option');
    o.value = t.id;
    o.textContent = t.label;
    embedIntervalSel.appendChild(o);
  }

  function buildEmbedUrl() {
    const p = new URLSearchParams({
      symbol: embedSymbolSel.value,
      interval: embedIntervalSel.value,
      type: document.getElementById('embed-type').value,
    });
    return new URL('embed.html', location.href).href.split('#')[0] + '?' + p.toString();
  }

  function refreshEmbedUI() {
    const url = buildEmbedUrl();
    const hRaw = parseInt(document.getElementById('embed-height').value, 10);
    const h = Math.max(280, Math.min(2000, Number.isFinite(hRaw) ? hRaw : 500));
    embedCode.value =
      `<iframe src="${url}" width="100%" height="${h}" frameborder="0" ` +
      `style="border:0;border-radius:8px" allowtransparency="true" loading="lazy" ` +
      `title="CoreX chart"></iframe>`;
    if (embedPreview.dataset.src !== url) {
      embedPreview.dataset.src = url;
      embedPreview.src = url;
    }
  }

  function openEmbed() {
    embedSymbolSel.value = C.state.symbolId;
    embedIntervalSel.value = C.state.tf;
    document.getElementById('embed-type').value = C.state.chartType;
    refreshEmbedUI();
    embedBackdrop.hidden = false;
    C.ui.escEnter(embedBackdrop);
  }
  function closeEmbed() {
    embedBackdrop.hidden = true;
    embedPreview.dataset.src = '';
    embedPreview.src = 'about:blank';
    C.ui.escLeave(embedBackdrop);
  }

  document.getElementById('embed-btn').addEventListener('click', openEmbed);
  document.getElementById('embed-close').addEventListener('click', closeEmbed);
  embedBackdrop.addEventListener('click', (e) => { if (e.target === embedBackdrop) closeEmbed(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !embedBackdrop.hidden && C.ui.escIsTop(embedBackdrop)) closeEmbed();
  });
  for (const id of ['embed-symbol', 'embed-interval', 'embed-type', 'embed-height']) {
    document.getElementById(id).addEventListener('change', refreshEmbedUI);
  }
  document.getElementById('embed-height').addEventListener('input', refreshEmbedUI);
  document.getElementById('embed-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(embedCode.value);
    } catch (e) {
      embedCode.select();
      document.execCommand('copy');
    }
    toast('Embed code copied to clipboard');
  });
  } // end embed modal (elements present)

  // ------------------------------------------------------------------
  // Collapsible sidebars (desktop full-screen charting)
  // ------------------------------------------------------------------
  const railToggle = document.getElementById('rail-toggle');
  const sideToggle = document.getElementById('side-toggle');
  function syncEdgeToggles() {
    const r = document.body.classList.contains('rail-collapsed');
    const s = document.body.classList.contains('side-collapsed');
    if (railToggle) {
      railToggle.setAttribute('aria-pressed', String(!r));
      railToggle.title = (r ? 'Show' : 'Hide') + ' instruments panel';
    }
    if (sideToggle) {
      sideToggle.setAttribute('aria-pressed', String(!s));
      sideToggle.title = (s ? 'Show' : 'Hide') + ' analysis panel';
    }
  }
  function bindEdgeToggle(btn, cls, key) {
    if (!btn) return;
    btn.addEventListener('click', () => {
      const hidden = document.body.classList.toggle(cls);
      try { localStorage.setItem(key, hidden ? '0' : '1'); } catch (e) { /* ignore */ }
      syncEdgeToggles();
    });
  }
  bindEdgeToggle(railToggle, 'rail-collapsed', 'cx.rail');
  bindEdgeToggle(sideToggle, 'side-collapsed', 'cx.side');
  try {
    if (localStorage.getItem('cx.rail') === '0') document.body.classList.add('rail-collapsed');
    if (localStorage.getItem('cx.side') === '0') document.body.classList.add('side-collapsed');
  } catch (e) { /* ignore */ }
  syncEdgeToggles();

  // ------------------------------------------------------------------
  // Tools window (Option C) — ONE floating settings-style panel that
  // replaces the two slim tool bars. Header = drag grip · TOOLS title ·
  // settings gear (injected above) · "..." More · collapse chevron.
  // Body sections: Draw / Chart type / Studies / Actions; the More
  // popover holds embed · palette · delete-all · reset.
  // Drag the grip to move anywhere over the chart; click the grip (or
  // the chevron) to collapse to a grip pill; click the pill to expand.
  // Position + collapsed state persist in localStorage.
  // ------------------------------------------------------------------

  // ------------------------------------------------------------------
  // ------------------------------------------------------------------
  // CHART-ONLY FULLSCREEN (Task 60 · reworked by Task 15.6) — the chart
  // alone fills the screen: its own scales, an instrument + timeframe
  // chip pair, a draw-only toolbar and a floating Exit button. The
  // normal legend and the floating Tools window stay OUT (analysis mode).
  // No top bar, no rail, no side panel, no bottom nav, no brand chip.
  // Native path: requestFullscreen ON #chart-area itself (only that
  // element renders — the cleanest possible mode). Fallback for browsers
  // without element fullscreen (iPhone Safari): body.cx-fs CSS mode.
  // Exposed as COREX.fs { toggle, on, off, active }.
  // ------------------------------------------------------------------
  const fsHost = document.getElementById('chart-area');
  if (fsHost) {
    const fsClose = document.createElement('button');
    fsClose.id = 'fs-close';
    fsClose.type = 'button';
    fsClose.title = 'Exit fullscreen — back to the full terminal';
    fsClose.setAttribute('aria-label', 'Exit fullscreen');
    fsClose.hidden = true;
    fsClose.innerHTML =
      '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>' +
      '<span>Exit</span>';
    fsHost.appendChild(fsClose);

    // Task 15.6 — fullscreen analysis chrome (replaces the 15.4 pill
    // strip): fullscreen is the technical-analysis / drawing mode, so the
    // normal legend and the floating Tools window stay OUT of it (CSS in
    // the body.cx-fs rules). It instead carries:
    //   1. an instrument + timeframe chip pair in the multi-chart pane
    //      style (label + caret, dropdown menus) — the menus open INSIDE
    //      #chart-area because body-level nodes never render in native
    //      element fullscreen;
    //   2. a dedicated DRAW-ONLY toolbar cloned from the real Draw grid —
    //      one source of markup; clicks route back to the hidden
    //      originals so drawings.js state stays the single source of
    //      truth, and selectTool() re-syncs .active on every
    //      .tool-btn[data-tool] at runtime (clones included).
    const fsHead = document.createElement('div');
    fsHead.id = 'fs-head';
    fsHead.hidden = true;
    fsHead.innerHTML =
      '<button type="button" class="fs-chip" id="fs-sym" aria-haspopup="true" aria-expanded="false" title="Change instrument">' +
        '<span class="fs-chip-label" id="fs-sym-label">—</span>' +
        '<svg class="fs-caret" viewBox="0 0 24 24" width="9" height="9" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>' +
      '</button>' +
      '<button type="button" class="fs-chip fs-chip-tf" id="fs-tfbtn" aria-haspopup="true" aria-expanded="false" title="Timeframe">' +
        '<span class="fs-chip-label" id="fs-tf-label">—</span>' +
        '<svg class="fs-caret" viewBox="0 0 24 24" width="9" height="9" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>' +
      '</button>';
    fsHost.appendChild(fsHead);
    const fsSymBtn = fsHead.querySelector('#fs-sym');
    const fsTfBtn = fsHead.querySelector('#fs-tfbtn');
    const fsSymLabel = fsHead.querySelector('#fs-sym-label');
    const fsTfLabel = fsHead.querySelector('#fs-tf-label');

    function fsHeadSync() {
      const sym = C.getSymbol(C.state.symbolId);
      const tf = C.getTf(C.state.tf);
      if (fsSymLabel) fsSymLabel.textContent = sym ? sym.id : '—';
      if (fsTfLabel) fsTfLabel.textContent = tf ? tf.label : '—';
    }
    C.on('symbol-changed', fsHeadSync);
    C.on('tf-changed', fsHeadSync);

    // --- fullscreen dropdown menus (same .mc-menu look as multi-chart) ---
    let fsMenu = null;
    let fsMenuBtn = null;
    function fsMenuClose() {
      if (fsMenu) { fsMenu.remove(); fsMenu = null; }
      if (fsMenuBtn) { fsMenuBtn.setAttribute('aria-expanded', 'false'); fsMenuBtn = null; }
      fsHost.removeEventListener('click', fsMenuOutside, true);
    }
    function fsMenuOutside(e) {
      if (fsMenu && !fsMenu.contains(e.target) && (!fsMenuBtn || !fsMenuBtn.contains(e.target))) fsMenuClose();
    }
    /** Position INSIDE the fullscreen host (host rect = viewport in both
     *  native element fullscreen and the body.cx-fs fallback). */
    function fsMenuPlace(m, anchor) {
      const hostR = fsHost.getBoundingClientRect();
      const r = anchor.getBoundingClientRect();
      const mw = m.offsetWidth || 260;
      const mh = m.offsetHeight || 320;
      let left = Math.round(r.left - hostR.left);
      let top = Math.round(r.bottom - hostR.top + 6);
      if (left + mw > hostR.width - 8) left = Math.max(8, Math.round(hostR.width - mw - 8));
      if (top + mh > hostR.height - 8) top = Math.max(8, Math.round(r.top - hostR.top - mh - 6));
      m.style.left = left + 'px';
      m.style.top = top + 'px';
    }
    function fsMenuOpen(kind) {
      const btn = kind === 'sym' ? fsSymBtn : fsTfBtn;
      if (fsMenu && fsMenuBtn === btn) { fsMenuClose(); return; }
      fsMenuClose();
      const m = document.createElement('div');
      m.className = 'mc-menu fs-menu';
      m.setAttribute('role', 'menu');
      if (kind === 'sym') {
        const searchable = C.SYMBOLS.length > 40;
        m.innerHTML = (searchable
          ? '<div class="mc-menu-search"><input type="text" placeholder="Search instrument…" /></div>' : '') +
          '<div class="mc-menu-rows"></div>';
        const rowsEl = m.querySelector('.mc-menu-rows');
        const groups = [];
        const seen = {};
        for (const s of C.SYMBOLS) if (s.group && !seen[s.group]) { seen[s.group] = 1; groups.push(s.group); }
        function renderRows(q) {
          q = (q || '').trim().toLowerCase();
          let html = '';
          let n = 0;
          for (const g of groups) {
            let gopen = false;
            for (const s of C.SYMBOLS) {
              if (s.group !== g) continue;
              if (q && s.id.toLowerCase().indexOf(q) === -1 && String(s.name || '').toLowerCase().indexOf(q) === -1) continue;
              if (!gopen) { html += '<div class="mc-menu-g">' + escMenu(g) + '</div>'; gopen = true; }
              html += '<button type="button" class="mc-menu-row' + (s.id === C.state.symbolId ? ' on' : '') + '" role="menuitem" data-sym="' + escMenu(s.id) + '">' +
                '<span class="mc-menu-id">' + escMenu(s.id) + '</span>' +
                '<span class="mc-menu-name">' + escMenu(s.name) + '</span>' +
                '</button>';
              if (++n >= 150) break;
            }
            if (n >= 150) break;
          }
          const cap = n >= 150 ? '<div class="mc-menu-cap">Refine the search to see more…</div>' : '';
          rowsEl.innerHTML = (html + cap) || '<div class="mc-menu-cap">No matches</div>';
        }
        renderRows('');
        const search = m.querySelector('.mc-menu-search input');
        if (search) {
          search.addEventListener('input', () => renderRows(search.value));
          search.addEventListener('keydown', (e) => e.stopPropagation());
          setTimeout(() => { try { search.focus(); } catch (e2) { /* ignore */ } }, 0);
        }
        m.addEventListener('click', (e) => {
          const b = e.target.closest('[data-sym]');
          if (!b) return;
          e.stopPropagation();
          fsMenuClose();
          C.setSymbol(b.getAttribute('data-sym'));
        });
      } else {
        const s0 = C.getSymbol(C.state.symbolId);
        const want = C.TIMEFRAMES.filter((tf) => !tf.spotOnly || (s0 && s0.source === 'binance-spot'));
        let html = '<div class="mc-menu-g">Timeframe</div>';
        for (const tf of want) {
          html += '<button type="button" class="mc-menu-row' + (tf.id === C.state.tf ? ' on' : '') + '" role="menuitem" data-tf="' + tf.id + '">' +
            '<span class="mc-menu-id">' + tf.label + '</span>' +
            '<span class="mc-menu-name">' + (tf.id === C.state.tf ? 'current' : '') + '</span>' +
            '</button>';
        }
        m.innerHTML = html;
        m.addEventListener('click', (e) => {
          const b = e.target.closest('[data-tf]');
          if (!b) return;
          e.stopPropagation();
          fsMenuClose();
          C.setTf(b.getAttribute('data-tf'));
        });
      }
      fsHost.appendChild(m);
      fsMenu = m;
      fsMenuBtn = btn;
      btn.setAttribute('aria-expanded', 'true');
      fsMenuPlace(m, btn);
      m.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); fsMenuClose(); } });
      fsHost.addEventListener('click', fsMenuOutside, true);
    }
    fsSymBtn.addEventListener('click', (e) => { e.stopPropagation(); fsMenuOpen('sym'); });
    fsTfBtn.addEventListener('click', (e) => { e.stopPropagation(); fsMenuOpen('tf'); });

    // --- draw-only toolbar: a clone of the real Draw grid ---
    const fsTools = document.createElement('div');
    fsTools.id = 'fs-tools';
    fsTools.setAttribute('role', 'toolbar');
    fsTools.setAttribute('aria-label', 'Drawing tools');
    fsTools.hidden = true;
    const twDrawGrid = document.querySelector('#tools-window .tw-grid');
    if (twDrawGrid) {
      const grid = twDrawGrid.cloneNode(true);
      grid.className = 'fs-tools-grid';
      const lockClone = grid.querySelector('#drawings-lock');
      if (lockClone) lockClone.id = 'fs-drawings-lock';
      fsTools.appendChild(grid);
    }
    fsHost.appendChild(fsTools);
    // clones carry no listeners (cloneNode) — route clicks back to the
    // hidden originals so drawings.js owns all tool state
    fsTools.addEventListener('click', (e) => {
      const b = e.target.closest('.tool-btn');
      if (!b || !twDrawGrid) return;
      e.stopPropagation();
      const orig = b.dataset.tool
        ? twDrawGrid.querySelector('.tool-btn[data-tool="' + b.dataset.tool + '"]')
        : document.getElementById('drawings-lock');
      if (orig) orig.click();
    });
    // Task 16 — collapsible: a small fold tab hides the draw buttons and
    // brings them back; the choice persists per edition (localStorage).
    const FS_TOOLS_KEY = 'corex_fs_tools_min';
    let fsToolsMin = false;
    try { fsToolsMin = localStorage.getItem(FS_TOOLS_KEY) === '1'; } catch (e) { /* ignore */ }
    const fsToolsToggle = document.createElement('button');
    fsToolsToggle.type = 'button';
    fsToolsToggle.className = 'fs-tools-toggle';
    fsToolsToggle.setAttribute('aria-controls', 'fs-tools');
    fsToolsToggle.innerHTML =
      '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const fsToolsSep = document.createElement('div');
    fsToolsSep.className = 'fs-tools-sep';
    if (fsTools.querySelector('.fs-tools-grid')) fsTools.insertBefore(fsToolsSep, fsTools.firstChild);
    fsTools.insertBefore(fsToolsToggle, fsTools.firstChild);
    const fsToolsApply = () => {
      fsTools.classList.toggle('fs-min', fsToolsMin);
      fsToolsToggle.setAttribute('aria-expanded', String(!fsToolsMin));
      const lbl = (fsToolsMin ? 'Expand' : 'Collapse') + ' drawing tools';
      fsToolsToggle.setAttribute('aria-label', lbl);
      fsToolsToggle.title = lbl;
    };
    fsToolsToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      fsToolsMin = !fsToolsMin;
      try { localStorage.setItem(FS_TOOLS_KEY, fsToolsMin ? '1' : '0'); } catch (e2) { /* ignore */ }
      fsToolsApply();
    });
    fsToolsApply();
    // the lock button is synced by id inside drawings.js — mirror its
    // live state (icon / class / title) onto the clone
    const lockOrig = document.getElementById('drawings-lock');
    const lockCloneBtn = fsTools.querySelector('#fs-drawings-lock');
    if (lockOrig && lockCloneBtn && window.MutationObserver) {
      const mirrorLock = () => {
        lockCloneBtn.classList.toggle('active', lockOrig.classList.contains('active'));
        lockCloneBtn.setAttribute('aria-pressed', lockOrig.getAttribute('aria-pressed') || 'false');
        lockCloneBtn.title = lockOrig.title;
        lockCloneBtn.innerHTML = lockOrig.innerHTML;
      };
      new MutationObserver(mirrorLock).observe(lockOrig, { attributes: true, childList: true, subtree: true });
      mirrorLock();
    }
    // fsFallback = browsers without element fullscreen (iPhone Safari) —
    // the class IS the mode there. Native mode state lives in
    // document.fullscreenElement; the class is only a mirror for CSS.
    let fsFallback = false;
    const fsActive = () => fsFallback || !!document.fullscreenElement;
    const fsSync = () => {
      const on = fsActive();
      document.body.classList.toggle('cx-fs', on);
      fsClose.hidden = !on;
      fsHead.hidden = !on;
      fsTools.hidden = !on;
      if (on) { fsHeadSync(); fsMenuClose(); }
      const fab = document.getElementById('tw-fs-act');
      if (fab) { fab.classList.toggle('on', on); fab.setAttribute('aria-pressed', String(on)); }
    };
    const fsOn = () => {
      if (fsActive()) return;
      let req = null;
      try {
        req = fsHost.requestFullscreen
          ? fsHost.requestFullscreen({ navigationUI: 'hide' })
          : (fsHost.webkitRequestFullscreen ? fsHost.webkitRequestFullscreen() : null);
      } catch (e) { req = null; }
      if (req && req.then) {
        req.then(() => { fsFallback = false; fsSync(); toast('Fullscreen chart — Esc or Exit to return'); })
          .catch(() => { fsFallback = true; fsSync(); toast('Fullscreen chart — Esc or Exit to return'); });
      } else {
        fsFallback = true; fsSync();
        toast('Fullscreen chart — Esc or Exit to return');
      }
    };
    const fsOff = () => {
      fsFallback = false; // decide first — exitFullscreen is async
      try {
        if (document.fullscreenElement) {
          const r = document.exitFullscreen();
          if (r && r.catch) r.catch(() => {});
        } else if (document.webkitFullscreenElement && document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
      } catch (e) {}
      fsSync();
      toast('Back to the terminal');
    };
    C.fs = { toggle: () => { if (fsActive()) fsOff(); else fsOn(); }, on: fsOn, off: fsOff, active: fsActive };
    fsClose.addEventListener('click', (e) => { e.stopPropagation(); fsOff(); });
    document.addEventListener('fullscreenchange', fsSync);
    document.addEventListener('webkitfullscreenchange', fsSync);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && fsFallback && !document.fullscreenElement) fsOff();
    });
    fsSync();
    fsHeadSync();
  }

  const toolsWin = document.getElementById('tools-window');
  if (toolsWin) {
    const area = document.getElementById('chart-area');
    const grip = document.getElementById('tw-grip');
    const moreBtn = document.getElementById('tw-more');
    const moreMenu = document.getElementById('tw-more-menu');
    const collapseBtn = document.getElementById('tw-collapse');
    const KEY_STATE = 'cx.tools.win';
    const KEY_POS = 'cx.tools.winpos';

    // Task 60 — Fullscreen becomes a first-class ACTION tile (5th tile):
    // chart-only mode with its own legend, tools and an Exit button.
    const twActs = toolsWin.querySelector('.tw-actions');
    if (twActs && !document.getElementById('tw-fs-act')) {
      const fsAct = document.createElement('button');
      fsAct.className = 'tw-act';
      fsAct.id = 'tw-fs-act';
      fsAct.type = 'button';
      fsAct.title = 'Chart fullscreen — the chart alone, with its legend & tools';
      fsAct.setAttribute('aria-pressed', 'false');
      fsAct.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M9 4H5.5A1.5 1.5 0 004 5.5V9M20 9V5.5A1.5 1.5 0 0018.5 4H15M15 20h3.5a1.5 1.5 0 001.5-1.5V15M4 15v3.5A1.5 1.5 0 005.5 20H9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>' +
        '<span>Full</span>';
      twActs.appendChild(fsAct);
      fsAct.addEventListener('click', () => { if (C.fs) C.fs.toggle(); });
      if (C.fs) { fsAct.classList.toggle('on', C.fs.active()); fsAct.setAttribute('aria-pressed', String(C.fs.active())); }
    }

    // ---- More menu (Task 15.3) — settings-style modal panel ----
    // The old popover floated beside the tools window over the chart;
    // now it opens centered above everything with a header + close
    // button — the same pattern as Chart settings and Indicators. The
    // existing #tw-more-menu node is MOVED into the modal body, so all
    // bindMore wiring keeps working and no HTML changes are needed.
    // (Task 59's side/flip/clamp placement math is retired with it.)
    const moreBd = document.createElement('div');
    moreBd.id = 'tw-more-backdrop';
    moreBd.className = 'modal-backdrop';
    moreBd.hidden = true;
    moreBd.innerHTML =
      '<div class="modal tw-more-modal" role="dialog" aria-modal="true" aria-labelledby="tw-more-title">' +
      '<div class="modal-head"><div class="modal-title" id="tw-more-title">More tools</div>' +
      '<button id="tw-more-close" class="icon-btn" title="Close" type="button">' +
      '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
      '</button></div>' +
      '<div class="modal-body tw-more-body"></div></div>';
    function closeMore() {
      if (moreBd.hidden) return;
      moreBd.hidden = true;
      C.ui.escLeave(moreBd);
      if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
    }
    if (moreBtn && moreMenu) {
      document.body.appendChild(moreBd);
      moreBd.querySelector('.tw-more-body').appendChild(moreMenu); // move the node in
      // Every action in this menu leaves the modal: Embed opens its own
      // backdrop (also z 400 but EARLIER in the DOM — without this it would
      // open invisibly BEHIND this modal), the palette floats its picker,
      // and the rest are fire-and-forget actions. Close the host modal as
      // soon as any item is activated. (palette-btn stops propagation for
      // its own click-away handling, so chart.js closes the modal itself.)
      moreMenu.addEventListener('click', (e) => {
        if (e.target.closest('.tw-mi')) closeMore();
      });
      moreBtn.setAttribute('aria-haspopup', 'dialog');
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const show = moreBd.hidden;
        moreBd.hidden = !show;
        if (show) { moreMenu.hidden = false; C.ui.escEnter(moreBd); } // the node keeps its initial hidden attr — clear it on first open
        else C.ui.escLeave(moreBd);
        moreBtn.setAttribute('aria-expanded', String(show));
      });
      moreBd.addEventListener('click', (e) => { if (e.target === moreBd) closeMore(); });
      document.getElementById('tw-more-close').addEventListener('click', closeMore);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !moreBd.hidden && C.ui.escIsTop(moreBd)) closeMore();
      });
    }

    // ---- More popover: view actions (Task 48) + embed · palette ·
    // delete-all · reset. Fit / realtime / fullscreen / clear studies.
    function bindMore(id, fn) {
      const b = document.getElementById(id);
      if (!b) return;
      b.addEventListener('click', () => {
        closeMore();
        fn();
      });
    }
    // v54.2 — Fit all data / Jump to realtime moved to the price-scale
    // right-click menu (chart.js shares the actions via the shortcut
    // helpers below). The drawer now hosts Live shared charts (opens the
    // top-bar share panel — its icon is desktop-only, phones use this
    // entry) and the keyboard-shortcuts guide.
    bindMore('share-drawer', () => {
      const b = document.getElementById('share-btn');
      // deferred: the drawer click is still bubbling — opening the panel
      // synchronously would let share.js' document-level click-away close
      // it on this very event
      if (b) setTimeout(() => b.click(), 0);
      else toast('Live shared charts unavailable on this page');
    });
    bindMore('keys-drawer', () => { openKeysModal(); });
    // v58 — the alerts bell left the top bar (clean chart-first header);
    // the full alerts panel lives behind this entry now (and the chart
    // right-click menu can pin an alert at any level directly).
    bindMore('alerts-drawer', () => {
      if (C.alerts && C.alerts.toggle) { C.alerts.toggle(); return; }
      const b = document.getElementById('alerts-btn');
      if (b) setTimeout(() => b.click(), 0);
      else toast('Price alerts unavailable on this page');
    });
    bindMore('tw-full', () => {
      // Task 60 — chart-only fullscreen: the chart element itself goes
      // fullscreen (own legend + tools + Exit button), not the whole page.
      if (C.fs) C.fs.toggle();
      else toast('Fullscreen not available');
    });
    bindMore('tw-clear-studies', () => {
      if (COREX.indicators && COREX.indicators.clearAll) {
        const n = COREX.indicators.count();
        COREX.indicators.clearAll();
        toast(n ? 'Removed ' + n + ' stud' + (n === 1 ? 'y' : 'ies') : 'No studies to remove');
      }
    });

    // ---- mobile: the window is a bottom sheet by default, but dragging
    // the grip undocks it into a floating window (the approved Option C
    // toolbar is movable on phones too — drop near the bottom edge to
    // re-dock). Inline drag positions from a desktop session must never
    // fight the sheet CSS.
    const isMobileUI = () => window.matchMedia && window.matchMedia('(max-width: 900px)').matches;
    const isFloated = () => toolsWin.classList.contains('tw-float');
    const clearSheetPos = () => {
      if (isFloated()) return; // floating: the inline position IS the state
      toolsWin.style.left = ''; toolsWin.style.top = '';
    };
    if (isMobileUI()) clearSheetPos();
    try {
      if (isMobileUI() && localStorage.getItem('cx.tools.float') === '1') {
        toolsWin.classList.add('tw-float');
        const fp = JSON.parse(localStorage.getItem(KEY_POS) || 'null');
        if (fp && fp.l && fp.t) { toolsWin.style.left = fp.l; toolsWin.style.top = fp.t; }
      }
    } catch (e) { /* ignore */ }

    // ---- collapse / expand ----
    // TASK 61 — tap-through guard: on phones, expanding the bottom sheet
    // materializes tool buttons right under the finger, and the tap's
    // own click event then activated whatever button appeared there
    // ("tapping to open the toolbar also clicked a tool"). Any collapse
    // / expand toggle now swallows the next click for 500 ms.
    let swallowUntil = 0;
    document.addEventListener('click', (e) => {
      if (swallowUntil && Date.now() < swallowUntil) {
        e.stopPropagation(); e.preventDefault();
      }
    }, true);
    function setCollapsed(c) {
      if (c !== toolsWin.classList.contains('collapsed')) swallowUntil = Date.now() + 500;
      toolsWin.classList.toggle('collapsed', c);
      try { localStorage.setItem(KEY_STATE, c ? '0' : '1'); } catch (e) { /* ignore */ }
      if (collapseBtn) collapseBtn.setAttribute('aria-expanded', String(!c));
      clampWin();
    }
    if (collapseBtn) collapseBtn.addEventListener('click', () => setCollapsed(true));
    try {
      const st = localStorage.getItem(KEY_STATE);
      if (st === '0') toolsWin.classList.add('collapsed');
      else if (st === null) {
        // FIRST RUN starts pocketed on every screen — the window used to
        // auto-open over the chart's left side on desktop too, covering
        // ~220px of candles on every visit. The grip FAB is one click
        // away, and the open/closed choice is remembered from now on
        // ('1' = open, '0' = pocketed).
        toolsWin.classList.add('collapsed');
        // v60.6 — one-time coach bubble on the pocketed FAB: the whole
        // tool surface is invisible on first visit, so point at the grip.
        // Disappears on first grip interaction (cx.tools.hint) or after 8 s.
        try {
          if (!localStorage.getItem('cx.tools.hint')) {
            const coach = document.createElement('div');
            coach.className = 'tw-coach';
            coach.setAttribute('role', 'status');
            coach.textContent = 'Tools live here — tap the grip to open the toolbar';
            toolsWin.appendChild(coach);
            setTimeout(() => { coach.classList.add('show'); }, 600);
            const killCoach = () => { coach.classList.remove('show'); setTimeout(() => coach.remove(), 300); };
            setTimeout(killCoach, 8600);
            grip.addEventListener('pointerdown', killCoach, { once: true });
          }
        } catch (e2) { /* private mode */ }
      }
    } catch (e) { /* ignore */ }

    // ---- position: restore + clamp + persist (desktop floating window;
    // the mobile bottom sheet ignores inline positions entirely) ----
    function clampWin() {
      if (!area || (isMobileUI() && !isFloated())) return;
      const w = toolsWin.offsetWidth, h = toolsWin.offsetHeight;
      const l = parseFloat(toolsWin.style.left);
      const t = parseFloat(toolsWin.style.top);
      if (!Number.isFinite(l) && !Number.isFinite(t)) return; // CSS default position
      const cl = Math.max(4, Math.min(area.clientWidth - w - 4, Number.isFinite(l) ? l : 0));
      const ct = Math.max(4, Math.min(area.clientHeight - h - 4, Number.isFinite(t) ? t : 0));
      if (cl !== l || ct !== t) { toolsWin.style.left = cl + 'px'; toolsWin.style.top = ct + 'px'; }
    }
    function savePos() {
      try {
        localStorage.setItem(KEY_POS, JSON.stringify({ l: toolsWin.style.left, t: toolsWin.style.top }));
      } catch (e) { /* ignore */ }
    }
    try {
      const pos = JSON.parse(localStorage.getItem(KEY_POS) || 'null');
      if (pos && pos.l && pos.t && !isMobileUI()) { toolsWin.style.left = pos.l; toolsWin.style.top = pos.t; }
    } catch (e) { /* ignore */ }

    // ---- drag by the grip (a dedicated handle — no long-press needed);
    // a quick click (< 4 px move) toggles collapse instead ----
    let down = false, dragging = false, moved = false;
    let startX = 0, startY = 0, origL = 0, origT = 0, downAt = 0;
    if (grip && area) {
      grip.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        try {
          if (!localStorage.getItem('cx.tools.hint')) {
            localStorage.setItem('cx.tools.hint', '1');
            toast('Tip: drag the handle to move — click it to collapse');
          }
        } catch (err) { /* ignore */ }
        const br = toolsWin.getBoundingClientRect();
        const ar = area.getBoundingClientRect();
        startX = e.clientX; startY = e.clientY; downAt = Date.now();
        origL = br.left - ar.left; origT = br.top - ar.top;
        down = true; dragging = false; moved = false;
        try { grip.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      });
      grip.addEventListener('pointermove', (e) => {
        if (!down) return;
        if (!dragging) {
          if (Math.abs(e.clientX - startX) > 4 || Math.abs(e.clientY - startY) > 4) {
            dragging = true; moved = true;
            toolsWin.classList.add('dragging');
            if (isMobileUI() && !isFloated()) {
              // undock the sheet into a floating window, re-anchored under
              // the finger so the drag continues seamlessly
              toolsWin.classList.add('tw-float');
              try { localStorage.setItem('cx.tools.float', '1'); } catch (err) { /* ignore */ }
              const br2 = toolsWin.getBoundingClientRect();
              const ar2 = area.getBoundingClientRect();
              startX = e.clientX; startY = e.clientY;
              origL = br2.left - ar2.left; origT = br2.top - ar2.top;
              toast('Floating — drop near the bottom edge to re-dock', 2000);
            } else {
              toast('Moving Tools window — release to drop it', 1600);
            }
          }
        }
        if (!dragging) return;
        e.preventDefault();
        const l = origL + (e.clientX - startX);
        const t = origT + (e.clientY - startY);
        toolsWin.style.left = Math.max(4, Math.min(area.clientWidth - toolsWin.offsetWidth - 4, l)) + 'px';
        toolsWin.style.top = Math.max(4, Math.min(area.clientHeight - toolsWin.offsetHeight - 4, t)) + 'px';
      });
      function endDrag(e) {
        if (down && !moved && (!e || e.clientX === undefined ||
            (Math.abs(e.clientX - startX) <= 4 && Math.abs(e.clientY - startY) <= 4)) &&
            Date.now() - downAt < 450) {
          setCollapsed(!toolsWin.classList.contains('collapsed')); // grip click toggles
        }
        if (dragging) {
          dragging = false;
          toolsWin.classList.remove('dragging');
          savePos();
          if (toolsWin.classList.contains('tw-float') && area) {
            // Re-dock when the user DROPS near the bottom edge — measured
            // from the drop point (the finger), not the window's bottom
            // edge: the window can be tall (deep content), so its bottom
            // edge sits near the area bottom even on an upward drag, which
            // would re-dock moves that were meant to keep it floating.
            const ar3 = area.getBoundingClientRect();
            const dropY = (e && typeof e.clientY === 'number' && e.clientY > 0)
              ? e.clientY
              : toolsWin.getBoundingClientRect().bottom;
            if (ar3.bottom - dropY < 110) {
              toolsWin.classList.remove('tw-float');
              toolsWin.style.left = ''; toolsWin.style.top = '';
              try { localStorage.setItem('cx.tools.float', '0'); localStorage.removeItem(KEY_POS); } catch (err) { /* ignore */ }
              toast('Docked to the bottom sheet');
            }
          }
        }
        down = false;
      }
      grip.addEventListener('pointerup', endDrag);
      grip.addEventListener('pointercancel', endDrag);
    }
    window.addEventListener('resize', () => {
      if (isMobileUI()) clearSheetPos(); // keep the sheet clean across rotations
      clampWin();
    });

    // ---- Studies menu anchor — the indicators menu now opens from
    // inside the window, so it needs real coordinates: next to the
    // window on desktop, full-width under the topbar on phones.
    const indBtn2 = document.getElementById('ind-btn');
    const indMenu2 = document.getElementById('ind-menu');
    if (indBtn2 && indMenu2) {
      indBtn2.addEventListener('click', () => {
        if (indMenu2.hidden) return; // this click closed it
        if (window.innerWidth <= 900) {
          const tb = document.getElementById('topbar');
          const top = Math.round((tb ? tb.getBoundingClientRect().bottom : 58) + 6);
          indMenu2.style.top = top + 'px';
          indMenu2.style.left = '8px';
          indMenu2.style.right = '8px';
          indMenu2.style.maxHeight = Math.max(240, window.innerHeight - top - 10) + 'px';
          return;
        }
        const wr = toolsWin.getBoundingClientRect();
        indMenu2.style.top = Math.max(8, Math.round(wr.top)) + 'px';
        indMenu2.style.left = Math.min(Math.round(wr.right + 8), window.innerWidth - 280) + 'px';
        indMenu2.style.right = 'auto';
        // viewport clamp — the menu now carries the Deep flow section, so
        // it can be taller than the space below a window dragged to the
        // bottom edge; never let it overflow (CSS max-height alone can't
        // know the inline top)
        indMenu2.style.maxHeight = Math.max(240, window.innerHeight - Math.round(wr.top) - 12) + 'px';
      });
    }
  }
  const shotBtn = document.getElementById('shot-btn');
  if (shotBtn) {
    /* --------------------------------------------------------------
       Snapshot 2.0 — branded capture + share sheet.
       The camera button builds a PNG with a CoreX header plate
       (logo · symbol · timeframe · timestamp) and opens a modal:
       Copy to clipboard · Download PNG · native Share (mobile) ·
       one-click social compose links. Styles are injected here so
       the shared stylesheet stays untouched. (The embed widget
       page has no camera button.)
       -------------------------------------------------------------- */
    const UI_DIR = (document.currentScript && document.currentScript.src
      ? document.currentScript.src : '').replace(/js\/ui\.js.*$/, '');
    const SHOT_FONT = '-apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

    const st = document.createElement('style');
    st.id = 'shot-style';
    st.textContent =
      '#shot-backdrop .shot-preview{border:1px solid var(--border);border-radius:10px;' +
      'overflow:hidden;background:var(--chip);display:flex;align-items:center;justify-content:center;' +
      'min-height:120px;max-height:46vh}' +
      '#shot-backdrop .shot-preview img{max-width:100%;max-height:46vh;object-fit:contain;display:block}' +
      '#shot-backdrop .shot-meta{font-size:11px;color:var(--text-2)}' +
      '#shot-backdrop .shot-actions{display:flex;gap:8px;flex-wrap:wrap}' +
      '#shot-backdrop .shot-actions .btn-primary,#shot-backdrop .shot-actions .btn-ghost{flex:1 1 120px}' +
      '#shot-backdrop .shot-social{display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
      'font-size:12px;color:var(--text-2)}' +
      '#shot-backdrop .shot-net{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;' +
      'border:1px solid var(--border);border-radius:999px;font-size:12px;font-weight:600;' +
      'color:var(--text);text-decoration:none;cursor:pointer;background:var(--panel)}' +
      '#shot-backdrop .shot-net:hover{border-color:var(--accent);color:var(--accent)}' +
      '#shot-backdrop .shot-net i{width:8px;height:8px;border-radius:50%;display:inline-block}' +
      '#shot-backdrop .shot-hint{font-size:10.5px;color:var(--text-2);line-height:1.5}';
    document.head.appendChild(st);

    const NETS = [
      ['x', 'X / Twitter', '#111111'],
      ['telegram', 'Telegram', '#29a9eb'],
      ['whatsapp', 'WhatsApp', '#25d366'],
      ['reddit', 'Reddit', '#ff4500'],
      ['linkedin', 'LinkedIn', '#0a66c2'],
      ['facebook', 'Facebook', '#1877f2'],
    ];
    const bd = document.createElement('div');
    bd.id = 'shot-backdrop';
    bd.className = 'modal-backdrop';
    bd.hidden = true;
    bd.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="shot-title">' +
      '<div class="modal-head"><div class="modal-title" id="shot-title">Chart snapshot</div>' +
      '<button id="shot-close" class="icon-btn" title="Close" type="button">' +
      '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
      '</button></div>' +
      '<div class="modal-body">' +
      '<div class="shot-preview"><img id="shot-img" alt="Chart snapshot preview" /></div>' +
      '<div class="shot-meta" id="shot-meta"></div>' +
      '<div class="shot-actions">' +
      '<button id="shot-copy" class="btn-primary" type="button">Copy to clipboard</button>' +
      '<button id="shot-download" class="btn-ghost" type="button">Download PNG</button>' +
      '<button id="shot-share" class="btn-ghost" type="button" hidden>Share\u2026</button>' +
      '</div>' +
      '<div class="shot-social"><span>Post to</span>' +
      NETS.map((n) => '<a class="shot-net" data-net="' + n[0] + '" href="#" title="Open ' + n[1] +
        ' with the chart link \u2014 the image is on your clipboard, just paste">' +
        '<i style="background:' + n[2] + '"></i>' + n[1] + '</a>').join('') +
      '</div>' +
      '<div class="shot-hint">Copy puts the PNG on your clipboard. The social buttons open a pre-filled post in a new tab \u2014 the image is already copied, press Ctrl+V / \u2318V to attach it.</div>' +
      '</div></div>';
    document.body.appendChild(bd);

    const shotImg = bd.querySelector('#shot-img');
    const shotMeta = bd.querySelector('#shot-meta');
    const shareBtn = bd.querySelector('#shot-share');
    let shotBlob = null, shotURL = null, shotName = 'chart.png';

    const closeShot = () => { bd.hidden = true; C.ui.escLeave(bd); };
    bd.querySelector('#shot-close').addEventListener('click', closeShot);
    bd.addEventListener('click', (e) => { if (e.target === bd) closeShot(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !bd.hidden && C.ui.escIsTop(bd)) closeShot();
    });

    function shotHexToRgb(hex) {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
      return m ? [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)] : [26, 31, 46];
    }
    function shotRgba(hex, a) {
      const c = shotHexToRgb(hex);
      return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
    }

    // brand tile (app-icon style, works on light and dark plates)
    const brand = new Image();
    let brandReady = false;
    brand.onload = () => { brandReady = true; };
    brand.src = UI_DIR + 'assets/logo-96.png';

    // owner signature (transparent PNG, ink pre-matched to the theme) —
    // stamped into the free middle space of the snapshot header plate
    const sig = new Image();
    let sigReady = false;
    sig.onload = () => { sigReady = true; };
    sig.src = UI_DIR + 'assets/sig-ink.png?v=20261021i';

    function composeShot() {
      const src = C.chartApi.chart.takeScreenshot();
      const overlay = document.getElementById('overlay');
      const host = document.getElementById('chart-host');
      const k = Math.max(0.5, src.width / Math.max(1, (host && host.clientWidth) || src.width));
      const band = Math.round(56 * k);
      const out = document.createElement('canvas');
      out.width = src.width;
      out.height = src.height + band;
      const ctx = out.getContext('2d');
      const col = (C.chartApi.candleColors && C.chartApi.candleColors()) || {};
      const bg = col.bg || '#ffffff', ink = col.text || '#1a1f2e';
      // header plate — same background family as the chart, hairline bottom
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, out.width, band);
      ctx.fillStyle = shotRgba(ink, 0.12);
      ctx.fillRect(0, band - Math.max(1, Math.round(k)), out.width, Math.max(1, Math.round(k)));
      const pad = Math.round(13 * k);
      const tile = Math.round(32 * k);
      const midY = band / 2;
      if (brandReady) {
        ctx.save();
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(pad, (band - tile) / 2, tile, tile, Math.round(8 * k));
        else ctx.rect(pad, (band - tile) / 2, tile, tile);
        ctx.clip();
        ctx.drawImage(brand, pad, (band - tile) / 2, tile, tile);
        ctx.restore();
      }
      let x = pad + (brandReady ? tile + Math.round(11 * k) : 0);
      ctx.textBaseline = 'middle';
      ctx.fillStyle = ink;
      ctx.font = '800 ' + Math.round(16.5 * k) + 'px ' + SHOT_FONT;
      ctx.fillText('CoreX', x, midY);
      x += ctx.measureText('CoreX').width + Math.round(10 * k);
      ctx.fillStyle = shotRgba(ink, 0.25);
      ctx.fillRect(x, midY - Math.round(10 * k), Math.max(1, Math.round(k)), Math.round(20 * k));
      x += Math.round(10 * k);
      const sym = C.getSymbol(C.state.symbolId);
      const symId = (sym && sym.id) || 'Chart';
      // v60.3 — measure the right-aligned timestamp FIRST so the symbol
      // block knows exactly how much room it has. On narrow phone captures
      // a long instrument id (1000BONKUSDT.P …) used to run straight into
      // the stamp; now the left block shrinks instead: the tf suffix is
      // dropped first, then the id is ellipsized. The stamp itself always
      // stays whole.
      const d = new Date();
      const stamp = d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' }) +
        ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      ctx.fillStyle = shotRgba(ink, 0.55);
      ctx.font = '500 ' + Math.round(11.5 * k) + 'px ' + SHOT_FONT;
      const stampW = ctx.measureText(stamp).width;
      const rightEdge = out.width - pad - stampW - Math.round(14 * k);
      const tfTxt = '\u00b7 ' + String(C.state.tf || '').toUpperCase();
      function shotFit(text, maxW) {
        if (ctx.measureText(text).width <= maxW) return text;
        let t = text;
        while (t.length > 0 && ctx.measureText(t + '\u2026').width > maxW) t = t.slice(0, -1);
        return t ? t + '\u2026' : '';
      }
      ctx.fillStyle = ink;
      ctx.font = '700 ' + Math.round(13.5 * k) + 'px ' + SHOT_FONT;
      const tfFont = '600 ' + Math.round(12 * k) + 'px ' + SHOT_FONT;
      ctx.font = tfFont;
      const tfW = ctx.measureText(tfTxt).width;
      ctx.font = '700 ' + Math.round(13.5 * k) + 'px ' + SHOT_FONT;
      const availSym = rightEdge - x - (tfW + Math.round(6 * k));
      let symTxt = symId, tfShown = true;
      if (ctx.measureText(symId).width > availSym) {
        if (availSym >= Math.round(14 * k)) {   // ellipsis fits — keep the tf suffix
          symTxt = shotFit(symId, availSym);
        } else {                                // too tight — drop the tf, fit the id alone
          tfShown = false;
          symTxt = shotFit(symId, rightEdge - x);
        }
      }
      ctx.fillText(symTxt, x, midY);
      x += ctx.measureText(symTxt).width + Math.round(6 * k);
      let leftEnd = x;
      if (tfShown) {
        ctx.fillStyle = shotRgba(ink, 0.55);
        ctx.font = tfFont;
        ctx.fillText(tfTxt, x, midY);
        ctx.font = '700 ' + Math.round(13.5 * k) + 'px ' + SHOT_FONT;
        leftEnd += tfW;
      }
      // owner signature — centered in whatever the plate has left between
      // the symbol block and the timestamp; skipped when the gap is too
      // narrow to carry it without crowding (very small captures)
      if (sigReady) {
        const sigNatW = sig.naturalWidth || sig.width, sigNatH = sig.naturalHeight || sig.height;
        if (sigNatW > 0 && sigNatH > 0) {
          const gapL = leftEnd + Math.round(12 * k);
          const gapR = out.width - pad - stampW - Math.round(14 * k);
          const gap = gapR - gapL;
          if (gap >= Math.round(44 * k)) {
            let sigH = Math.round(28 * k);
            let sigW = Math.round(sigNatW / sigNatH * sigH);
            if (sigW > gap) { sigW = gap; sigH = Math.round(sigW * sigNatH / sigNatW); }
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(sig, gapL + Math.round((gap - sigW) / 2), Math.round(midY - sigH / 2), sigW, sigH);
          }
        }
      }
      // the stamp is drawn after the signature so it always wins the
      // right edge; the left block was already fitted short of it
      ctx.fillStyle = shotRgba(ink, 0.55);
      ctx.font = '500 ' + Math.round(11.5 * k) + 'px ' + SHOT_FONT;
      ctx.textAlign = 'right';
      ctx.fillText(stamp, out.width - pad, midY);
      ctx.textAlign = 'left';
      // chart canvas + drawing overlay below the plate
      ctx.drawImage(src, 0, band);
      if (overlay && overlay.width) ctx.drawImage(overlay, 0, band);
      return out;
    }

    function shareText() {
      const sym = C.getSymbol(C.state.symbolId);
      return ((sym && sym.id) || 'Chart') + ' \u00b7 ' + C.state.tf + ' chart \u2014 CoreX Trading Terminal';
    }

    async function copyForSocial() {
      // best-effort: the PNG on the clipboard lets the user just paste
      try {
        if (shotBlob && navigator.clipboard && window.ClipboardItem) {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': shotBlob })]);
        }
      } catch (e) { /* clipboard is optional on this path */ }
    }

    function openShot() {
      try {
        const out = composeShot();
        const sym = C.getSymbol(C.state.symbolId);
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        shotName = 'CoreX-' + ((sym && sym.id) || 'chart') + '-' + C.state.tf + '-' + ts + '.png';
        out.toBlob((blob) => {
          if (!blob) { toast('Snapshot failed'); return; }
          shotBlob = blob;
          if (shotURL) URL.revokeObjectURL(shotURL);
          shotURL = URL.createObjectURL(blob);
          shotImg.src = shotURL;
          shotMeta.textContent = ((sym && sym.id) || '') + ' \u00b7 ' + C.state.tf +
            ' \u2014 ' + out.width + '\u00d7' + out.height + ' px';
          // native file share — only when this browser can attach files
          let canFiles = false;
          try {
            canFiles = !!(navigator.canShare && navigator.canShare({ files: [new File([blob], shotName, { type: 'image/png' })] }));
          } catch (e) { /* older browsers */ }
          shareBtn.hidden = !canFiles;
          bd.hidden = false;
          C.ui.escEnter(bd);
        }, 'image/png');
      } catch (err) {
        toast('Screenshot failed');
      }
    }

    async function copyShot() {
      if (!shotBlob) return;
      try {
        if (!navigator.clipboard || !window.ClipboardItem) throw new Error('unsupported');
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': shotBlob })]);
        toast('Snapshot copied to clipboard');
      } catch (e) {
        toast('Copy not available here \u2014 use Download PNG');
      }
    }

    function downloadShot() {
      if (!shotBlob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(shotBlob);
      a.download = shotName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast('PNG downloaded');
    }

    async function shareShot() {
      if (!shotBlob) return;
      try {
        const file = new File([shotBlob], shotName, { type: 'image/png' });
        if (!(navigator.canShare && navigator.canShare({ files: [file] }))) throw new Error('unsupported');
        await navigator.share({ files: [file], title: 'CoreX chart snapshot', text: shareText() });
      } catch (e) {
        if (e && e.name !== 'AbortError') toast('Sharing not available here');
      }
    }

    bd.querySelectorAll('.shot-net').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        if (!shotBlob) return;
        const net = a.getAttribute('data-net');
        const txt = encodeURIComponent(shareText());
        const url = encodeURIComponent(location.href);
        const intent = {
          x: 'https://twitter.com/intent/tweet?text=' + txt + '%20' + url,
          telegram: 'https://t.me/share/url?url=' + url + '&text=' + txt,
          whatsapp: 'https://wa.me/?text=' + txt + '%20' + url,
          reddit: 'https://www.reddit.com/submit?url=' + url + '&title=' + txt,
          linkedin: 'https://www.linkedin.com/sharing/share-offsite/?url=' + url,
          facebook: 'https://www.facebook.com/sharer/sharer.php?u=' + url,
        }[net];
        copyForSocial().then(() => {
          toast('Image copied \u2014 paste it into the post (Ctrl+V)');
          if (intent) window.open(intent, '_blank', 'noopener');
        });
      });
    });

    bd.querySelector('#shot-copy').addEventListener('click', copyShot);
    bd.querySelector('#shot-download').addEventListener('click', downloadShot);
    shareBtn.addEventListener('click', shareShot);
    shotBtn.addEventListener('click', openShot);
    shotBtn.title = 'Snapshot — copy, download or share the chart';
  }

  // ------------------------------------------------------------------
  // Legend brand clock — CoreX · live local time, top-left of the chart
  // ------------------------------------------------------------------
  const lgClock = document.getElementById('lg-clock');
  if (lgClock) {
    const tickClock = () => {
      lgClock.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    };
    tickClock();
    setInterval(tickClock, 1000);
  }

  // ------------------------------------------------------------------
  // Bar-close countdown (legend) — "closes in m:ss" for the active
  // timeframe. Intraday bars close at open + tf seconds (the last bar's
  // open time comes from chart.js's live series via barClock()); daily
  // bars close at the next UTC midnight. Hidden until bars are loaded.
  // ------------------------------------------------------------------
  const lgCount = document.getElementById('lg-count');
  if (lgCount) {
    const fmtCount = (s) => {
      s = Math.max(0, Math.round(s));
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
      return h
        ? h + ':' + String(m).padStart(2, '0') + ':' + String(ss).padStart(2, '0')
        : m + ':' + String(ss).padStart(2, '0');
    };
    const tickCount = () => {
      let bc = null;
      try { bc = C.chartApi && C.chartApi.barClock && C.chartApi.barClock(); } catch (e) { bc = null; }
      if (!bc) { lgCount.hidden = true; return; }
      lgCount.hidden = false;
      const now = Math.floor(Date.now() / 1000);
      let remain;
      if (bc.intraday) remain = bc.start + bc.sec - now;
      else {
        const d = new Date();
        remain = 86400 - (d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds());
      }
      if (!Number.isFinite(remain) || remain < 0) remain = 0;
      if (remain > bc.sec) remain = bc.sec;
      lgCount.textContent = fmtCount(remain);
      const tf = C.getTf(C.state.tf);
      lgCount.title = 'This ' + (tf ? tf.label : '') + ' candle closes in ' + fmtCount(remain);
    };
    tickCount();
    setInterval(tickCount, 1000);
  }

  // ------------------------------------------------------------------
  // Funding-rate chip (legend) — shown only when the active chart is a
  // .P perpetual pair. Shows the live funding rate + countdown to the
  // next settlement; mark/index basis goes into the hover tooltip.
  // Data comes from data.js's fapi /premiumIndex poll ('funding' events).
  // ------------------------------------------------------------------
  const lgFund = document.getElementById('lg-fund');
  if (lgFund) {
    const fundCountdown = (ms) => {
      if (!Number.isFinite(ms) || ms <= 0) return '';
      const s = Math.floor(ms / 1000);
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
      if (h >= 1) return h + 'h ' + String(m).padStart(2, '0') + 'm';
      if (m >= 1) return m + 'm ' + String(ss).padStart(2, '0') + 's';
      return ss + 's';
    };
    const fundPct = (rate) => {
      const pct = rate * 100;
      return (pct > 0 ? '+' : '') + pct.toFixed(Math.abs(pct) >= 0.1 ? 3 : 4) + '%';
    };
    const renderFund = () => {
      const sym = C.getSymbol(C.state.symbolId);
      const f = sym && C.state.funding ? C.state.funding[sym.id] : null;
      if (!sym || sym.source !== 'binance-fut' || !f) { lgFund.hidden = true; lgFund.title = ''; return; }
      const cd = fundCountdown(f.next ? f.next - Date.now() : 0);
      lgFund.textContent = 'Funding ' + fundPct(f.rate) + (cd ? ' · ' + cd : '');
      lgFund.className = 'lg-fund ' + (f.rate >= 0 ? 'up' : 'down');
      lgFund.hidden = false;
      lgFund.title = 'Perpetual funding — longs pay shorts when positive, shorts pay longs when negative.\n' +
        'Rate: ' + fundPct(f.rate) + ' per interval\n' +
        (Number.isFinite(f.mark) && Number.isFinite(f.index)
          ? 'Mark: ' + C.fmtPrice(f.mark, sym.precision) + ' · Index: ' + C.fmtPrice(f.index, sym.precision) + '\n'
          : '') +
        (f.next ? 'Next settlement: ' + new Date(f.next).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Next settlement: —');
    };
    C.on('funding', (f) => { if (f && f.id === C.state.symbolId) renderFund(); });
    C.on('symbol-changed', renderFund);
    // keep the settlement countdown ticking (cheap: one textContent write)
    setInterval(() => { if (!lgFund.hidden && !document.hidden) renderFund(); }, 1000);
  }

  // ------------------------------------------------------------------
  // Bridged-feed chip (legend) — TASK 65. While an OANDA symbol rides its
  // fallback (mapped Binance pair / Yahoo) after 30 s of continuous broker
  // failures, disclose it: "Bridged · XAUTUSDT". Prices are level-bridged
  // to the last real broker price (no pip jump). OANDA is re-probed on
  // every poll cycle and the chip disappears the moment the broker answers.
  // ------------------------------------------------------------------
  const lgFeed = document.getElementById('lg-feed');
  if (lgFeed) {
    const renderFeedChip = () => {
      const info = C.feedModeInfo ? C.feedModeInfo(C.state.symbolId) : null;
      if (!info) { lgFeed.hidden = true; lgFeed.title = ''; return; }
      if (info.mode === 'binance' || info.mode === 'yahoo') {
        if (info.pub) {
          // v60.7 — the DEFAULT public path (no own OANDA key stored):
          // this is not an outage bridge, so no "Bridged" wording — the
          // chip just names the feed that is actually on the chart.
          lgFeed.textContent = (info.mode === 'yahoo' ? 'Yahoo' : 'Binance · ' + info.pair);
          lgFeed.title = 'Public market data feed.';
        } else {
          lgFeed.textContent = 'Bridged · ' + info.pair;
          lgFeed.title = 'The broker feed (OANDA) has been unreachable for 30 s — prices continue from ' +
            info.pair + ', level-bridged to the last real broker price so the chart does not jump. ' +
            'OANDA is re-checked every few seconds and the chart switches back automatically.';
        }
      } else { // 'reconnecting' — no fallback feed exists for this instrument
        lgFeed.textContent = 'Reconnecting…';
        lgFeed.title = 'The broker feed (OANDA) is not answering and no fallback feed exists for this ' +
          'instrument. It is re-probed every few seconds — the chart resumes automatically.';
      }
      lgFeed.className = 'lg-feed';
      lgFeed.hidden = false;
    };
    C.on('feed-mode-changed', renderFeedChip);
    C.on('symbol-changed', renderFeedChip);
    renderFeedChip();
  }



  // ==================================================================
  // Chart venue picker (TASK 70) — the lg-venue chip + dropdown.
  // Crypto charts default to Binance; this chip shows the feed actually
  // painting the chart and lets the user switch it to OKX / Bybit /
  // Gate.io / Bitget (spot AND .P perpetuals — the venue's own perp
  // product). data.js owns the selection (C.chartVenue, persisted per
  // symbol) and silences the Binance paths for a venue-fed symbol; a
  // failed venue load reverts to Binance and flashes this chip gold.
  // Unsupported combos (e.g. Bitget perps have no 1m) show a note and
  // stay disabled. Alerts keep evaluating on the CoreX watcher feed
  // regardless of the chart venue.
  // ==================================================================
  (function venuePicker() {
    const legend = document.getElementById('legend');
    if (!legend || !C.chartVenue || !C.VENUES) return;
    if (document.getElementById('lg-venue')) return;

    const st = document.createElement('style');
    // NOTE: #legend is pointer-events:none (so the legend never blocks chart
    // crosshair/mouse handling). Every interactive child MUST re-enable
    // pointer-events:auto itself — v51 missed this on .lg-venue, so the chip
    // rendered but every click fell through to the chart canvas (v52 fix).
    st.textContent =
      '.lg-venue{pointer-events:auto;background:var(--field-hover);color:var(--text-2);font-size:9.5px;font-weight:800;' +
      'border-radius:4px;padding:1.5px 5px;cursor:pointer;border:1px solid transparent;white-space:nowrap;}' +
      '.lg-venue:hover{color:var(--text);border-color:var(--border-strong);}' +
      '.lg-venue.revert{color:var(--gold);border-color:rgba(234,179,8,.4);background:rgba(234,179,8,.1);}' +
      '.vmenu{position:fixed;z-index:9999;min-width:176px;background:var(--panel);' +
      'border:1px solid var(--border-strong);border-radius:10px;padding:6px;' +
      'box-shadow:0 12px 32px rgba(0,0,0,.45);display:flex;flex-direction:column;gap:2px;}' +
      '.vmenu-title{font-size:9.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;' +
      'color:var(--text-2);padding:4px 8px 6px;}' +
      '.vmenu-row{display:flex;align-items:center;gap:8px;width:100%;background:none;border:0;' +
      'color:var(--text);font-size:12px;font-weight:600;padding:7px 8px;border-radius:7px;' +
      'cursor:pointer;text-align:left;font-family:inherit;}' +
      '.vmenu-row:hover{background:var(--field-hover);}' +
      '.vmenu-row .vmenu-check{margin-left:auto;color:var(--up);font-weight:800;}' +
      '.vmenu-row.off{opacity:.45;cursor:not-allowed;}' +
      '.vmenu-row .vmenu-note{margin-left:auto;font-size:9.5px;color:var(--text-2);font-weight:700;}' +
      '.vmenu-note-foot{font-size:9.5px;color:var(--text-2);font-weight:600;padding:6px 8px 3px;' +
      'line-height:1.45;border-top:1px solid var(--border-strong);margin-top:4px;}';
    document.head.appendChild(st);

    const chip = document.createElement('span');
    chip.className = 'lg-venue';
    chip.id = 'lg-venue';
    chip.hidden = true;
    chip.setAttribute('role', 'button');
    chip.tabIndex = 0;
    chip.setAttribute('aria-haspopup', 'menu');
    chip.setAttribute('aria-label', 'Chart data source — click to switch exchange');
    const lgTf = document.getElementById('lg-tf');
    if (lgTf && lgTf.parentNode) lgTf.parentNode.insertBefore(chip, lgTf.nextSibling);
    else legend.appendChild(chip);

    // Small toast (v52 → v60.6) — a venue switch or an auto-revert must be
    // VISIBLE. Delegates to the global toast system with a warn tint —
    // the old bespoke fixed-corner toast is retired (one system, one look).
    function venueToast(msg, warn) {
      toast(msg, 3400, warn ? 'warn' : undefined);
    }

    let menu = null;
    const closeMenu = () => {
      if (menu) { menu.remove(); menu = null; }
      chip.setAttribute('aria-expanded', 'false');
    };
    document.addEventListener('click', (e) => {
      if (menu && !menu.contains(e.target) && !chip.contains(e.target)) closeMenu();
    });
    window.addEventListener('blur', closeMenu);

    function render() {
      const sym = C.getSymbol(C.state.symbolId);
      const isCrypto = sym && (sym.source === 'binance-spot' || sym.source === 'binance-fut');
      if (!isCrypto) { chip.hidden = true; closeMenu(); return; }
      const perp = sym.source === 'binance-fut';
      // v52 — the chip must name the feed ACTUALLY painting the chart: a
      // saved venue that can't serve the current tf (1s is Binance-only)
      // temporarily falls back to Binance bars, so say Binance + why.
      const req = C.chartVenue.requested(sym.id);
      const vOk = req !== 'binance' && C.VENUES.tfOk(req, perp, C.state.tf);
      const v = vOk ? req : 'binance';
      const def = C.VENUES.byId(v);
      chip.textContent = (def ? def.name : 'Binance') + ' ▾';
      chip.title = 'Chart data: ' + (def ? def.name : 'Binance') + (perp ? ' perpetual' : ' spot') +
        (!vOk && req !== 'binance' ? '\nNo ' + ((C.getTf(C.state.tf) || {}).id || '') + ' candles on ' +
          ((C.VENUES.byId(req) || {}).name || req) + ' — showing Binance here; your pick returns on 1m+.' : '') +
        (v !== 'binance' ? '\nPrice/candles come from this exchange (may differ from Binance by the venue spread).' : '') +
        '\nClick to switch exchange.';
      chip.hidden = false;
    }

    function openMenu() {
      closeMenu();
      const sym = C.getSymbol(C.state.symbolId);
      if (!sym) return;
      const perp = sym.source === 'binance-fut';
      const cur = C.chartVenue.get(sym.id);
      const tfObj = C.getTf(C.state.tf);
      menu = document.createElement('div');
      menu.className = 'vmenu';
      menu.setAttribute('role', 'menu');
      const title = document.createElement('div');
      title.className = 'vmenu-title';
      title.textContent = 'Data source' + (perp ? ' — perpetual' : ' — spot');
      menu.appendChild(title);
      for (const vdef of C.VENUES.LIST) {
        const ok = vdef.id === 'binance' ? true : C.VENUES.tfOk(vdef.id, perp, C.state.tf);
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'vmenu-row' + (vdef.id === cur ? ' cur' : '') + (ok ? '' : ' off');
        row.setAttribute('role', 'menuitemradio');
        row.setAttribute('aria-checked', vdef.id === cur ? 'true' : 'false');
        const name = document.createElement('span');
        name.className = 'vmenu-name';
        name.textContent = vdef.name;
        row.appendChild(name);
        if (vdef.id === cur) {
          const chk = document.createElement('span');
          chk.className = 'vmenu-check';
          chk.textContent = '✓';
          row.appendChild(chk);
        } else if (!ok) {
          const note = document.createElement('span');
          note.className = 'vmenu-note';
          note.textContent = 'no ' + (tfObj ? tfObj.id : '') + (perp ? ' perp' : '');
          row.appendChild(note);
        }
        if (ok) {
          row.addEventListener('click', () => {
            closeMenu();
            if (vdef.id !== cur) C.chartVenue.set(sym.id, vdef.id);
          });
        }
        menu.appendChild(row);
      }
      // v52 — every alternative venue is tf-blocked (e.g. the chart is on
      // 1s, which only Binance serves): say so and how to fix it, instead
      // of presenting rows the user may read as "the selector is broken".
      const anyAlt = C.VENUES.LIST.some((vd) => vd.id !== 'binance' && C.VENUES.tfOk(vd.id, perp, C.state.tf));
      if (!anyAlt) {
        const hint = document.createElement('div');
        hint.className = 'vmenu-note-foot';
        hint.textContent = 'Other exchanges have no ' + (tfObj ? tfObj.id : '') +
          ' candles — switch to 1m or above to use them.';
        menu.appendChild(hint);
      }
      const r = chip.getBoundingClientRect();
      menu.style.top = (r.bottom + 6) + 'px';
      menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 200)) + 'px';
      document.body.appendChild(menu);
      chip.setAttribute('aria-expanded', 'true');
    }

    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menu) closeMenu(); else openMenu();
    });
    chip.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (menu) closeMenu(); else openMenu();
      }
    });

    // v52 — pending "no <tf> candles" notices are cancelled when the tf
    // moves on again: the boot tf-restore chain (1s → 30m → 2h → …) fires
    // several tf-skips before settling, and the user must not see toast
    // spam for internal churn — only for a tf they actually chose.
    let tfSkipTimer = 0;
    C.on('symbol-changed', () => { clearTimeout(tfSkipTimer); render(); });
    C.on('tf-changed', () => { clearTimeout(tfSkipTimer); render(); });
    C.on('venue-changed', (ev) => {
      render();
      if (!ev || ev.id !== C.state.symbolId) return;   // another chart's business
      if (ev.reverted && ev.tfSkip) {
        // v52 — the venue has no candles for THIS timeframe (e.g. 1s).
        // The choice stays saved and re-engages on a supported tf — so a
        // neutral notice, not a failure flash. Debounced: a follow-up tf
        // change (restore chain / quick user clicks) cancels the notice.
        clearTimeout(tfSkipTimer);
        tfSkipTimer = setTimeout(() => {
          const tfs = (C.getTf(C.state.tf) || {}).id || 'this timeframe';
          venueToast((ev.requested || 'Exchange') + ' has no ' + tfs + ' candles — showing Binance here' +
            '\nYour ' + (ev.requested || 'exchange') + ' choice stays saved and returns on 1m+.');
        }, 700);
      } else if (ev.reverted) {
        clearTimeout(tfSkipTimer);
        venueToast((ev.requested || 'Exchange') + ' unavailable — back to Binance' +
          (ev.message ? '\n(' + ev.message + ')' : ''), true);
        chip.classList.add('revert');
        const old = chip.title;
        chip.title = (ev.requested || 'Venue') + ' unavailable — reverted to Binance for this load.' +
          (ev.message ? ' (' + ev.message + ')' : '');
        setTimeout(() => { chip.classList.remove('revert'); chip.title = old; render(); }, 6000);
      } else if (ev.venue === 'binance') {
        venueToast('Chart data: Binance');
      } else {
        const def = C.VENUES.byId(ev.venue);
        venueToast('Chart data: ' + (def ? def.name : ev.venue) +
          (sym_is_perp() ? ' perpetual' : ''));
      }
    });
    function sym_is_perp() {
      const s = C.getSymbol(C.state.symbolId);
      return !!(s && s.source === 'binance-fut');
    }
    render();
  })();


  // ==================================================================
  // Market-closed badge (v52.2) — a small gold pill in the legend row
  // when the OANDA session is weekend-closed (Fri 17:00 → Sun 17:00 ET).
  // data.js owns the session clock (C.marketSession); this is display
  // only. The pill is deliberately NON-interactive: it lives inside
  // #legend (pointer-events:none) and never re-enables pointer events —
  // it must never block the chart crosshair (the v51 lesson).
  // History, indicators, bar replay and the backtester keep working
  // while closed — the badge exists so a frozen price reads as
  // "market closed", not "broken feed".
  // ==================================================================
  (function marketClosedBadge() {
    const legend = document.getElementById('legend');
    if (!legend || !C.marketSession) return;          // old data.js cache — stay silent
    if (document.getElementById('lg-mkt')) return;

    const st = document.createElement('style');
    st.textContent =
      '.lg-mkt{background:rgba(234,179,8,.12);color:var(--gold);border:1px solid rgba(234,179,8,.4);' +
      'font-size:9.5px;font-weight:800;border-radius:4px;padding:1.5px 6px;white-space:nowrap;}';
    document.head.appendChild(st);

    const pill = document.createElement('span');
    pill.className = 'lg-mkt';
    pill.id = 'lg-mkt';
    pill.hidden = true;
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    const anchor = document.getElementById('lg-venue') || document.getElementById('lg-tf');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(pill, anchor);
    else legend.appendChild(pill);

    function render() {
      try {
        const ses = C.marketSession(C.state.symbolId);
        if (!ses || !ses.closed || ses.feed !== 'oanda') { pill.hidden = true; return; }
        let when = '';
        if (ses.reopenAt) {
          const d = new Date(ses.reopenAt);
          try {
            when = ' · reopens ' + d.toLocaleDateString([], { weekday: 'short' }) + ' ' +
              d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          } catch (e) { when = ' · reopens soon'; }
        }
        pill.textContent = 'Market closed' + when;
        pill.title = 'Weekend close (Fri 17:00 – Sun 17:00 ET). Live polling is paused — ' +
          'charts, history, indicators, replay and the backtester keep working. ' +
          'Trading resumes at the reopen time shown.';
        pill.hidden = false;
      } catch (e) { pill.hidden = true; }
    }

    C.on('market-closed', render);
    C.on('symbol-changed', render);
    setInterval(render, 30000);   // keep the reopen time text fresh
    render();
  })();


  // ==================================================================
  // Editable instruments list (main terminal) — add / remove / replace
  // any symbol (forex, commodities, indices, stocks, crypto). The list
  // lives in COREX.symbols (app.js); this block is only the UI.
  // ==================================================================
  if (!IS_CAT && railGroups) {
    const escH = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
    ));

    // ---- candidate catalog for the picker ----
    const CURR = {
      USD: 'U.S. Dollar', EUR: 'Euro', GBP: 'British Pound', JPY: 'Japanese Yen',
      CHF: 'Swiss Franc', CAD: 'Canadian Dollar', AUD: 'Australian Dollar',
      NZD: 'New Zealand Dollar', CNH: 'Offshore Yuan', SEK: 'Swedish Krona',
      NOK: 'Norwegian Krone', PLN: 'Polish Zloty', HUF: 'Hungarian Forint',
      CZK: 'Czech Koruna', DKK: 'Danish Krone', TRY: 'Turkish Lira',
      MXN: 'Mexican Peso', ZAR: 'South African Rand', SGD: 'Singapore Dollar',
      HKD: 'Hong Kong Dollar', ILS: 'Israeli Shekel', THB: 'Thai Baht',
    };
    const curName = (c) => CURR[c] || c;
    const mkfx = (id) => ({
      id: id.replace('_', ''), name: curName(id.split('_')[0]) + ' / ' + curName(id.split('_')[1]),
      group: 'Forex', source: 'oanda', oandaSymbol: id,
      yahooSymbol: id.replace('_', '') + '=X', precision: /_JPY$/.test(id) ? 3 : 5,
    });
    const FX = ['EUR_USD','GBP_USD','USD_JPY','USD_CHF','USD_CAD','AUD_USD','NZD_USD',
      'EUR_GBP','EUR_JPY','EUR_CHF','EUR_CAD','EUR_AUD','EUR_NZD','GBP_JPY','GBP_CHF',
      'GBP_CAD','GBP_AUD','GBP_NZD','AUD_JPY','AUD_CAD','AUD_CHF','AUD_NZD','NZD_JPY',
      'NZD_CAD','NZD_CHF','CAD_JPY','CAD_CHF','CHF_JPY','USD_CNH','USD_MXN','USD_ZAR',
      'USD_SGD','USD_TRY','USD_SEK','USD_NOK','USD_PLN','USD_HUF','USD_CZK','USD_DKK',
      'USD_HKD','USD_ILS','USD_THB','EUR_SEK','EUR_NOK','EUR_PLN','EUR_HUF','EUR_CZK',
      'EUR_DKK','EUR_TRY','EUR_ZAR'].map(mkfx);
    const mkcfd = (id, name, group, y, p) => ({
      id, name, group, source: 'oanda', oandaSymbol: id, yahooSymbol: y, precision: p || 2,
    });
    const COMMOD = [
      ['XAG_USD','Silver','Metals & Energy','SI=F',3], ['XPT_USD','Platinum','Metals & Energy','PL=F',2],
      ['XPD_USD','Palladium','Metals & Energy','PA=F',2], ['BCO_USD','Brent Oil','Commodities','BZ=F',2],
      ['WTICO_USD','WTI Crude','Commodities','CL=F',2], ['NATGAS_USD','Natural Gas','Commodities','NG=F',3],
      ['CORN_USD','Corn','Commodities','ZC=F',2], ['WHEAT_USD','Wheat','Commodities','ZW=F',2],
      ['SOYBN_USD','Soybeans','Commodities','ZS=F',2], ['SUGAR_USD','Sugar','Commodities','SB=F',2],
      ['COFFEE_USD','Coffee','Commodities','KC=F',2], ['COCOA_USD','Cocoa','Commodities','CC=F',2],
      ['COTTON_USD','Cotton','Commodities','CT=F',2], ['XCU_USD','Copper','Commodities','HG=F',3],
    ].map((r) => mkcfd(r[0], r[1], r[2], r[3], r[4]));
    const IDX = [
      ['SPX500_USD','S&P 500','^GSPC',2], ['NAS100_USD','Nasdaq 100','^NDX',2],
      ['US30_USD','Dow Jones 30','^DJI',2], ['US2000_USD','Russell 2000','^RUT',2],
      ['UK100_USD','FTSE 100','^FTSE',2], ['DE30_EUR','DAX 40','^GDAXI',2],
      ['EU50_EUR','Euro Stoxx 50','^STOXX50E',2], ['FR40_EUR','CAC 40','^FCHI',2],
      ['JP225_USD','Nikkei 225','^N225',1], ['HK33_HKD','Hang Seng','^HSI',1],
      ['AU200_AUD','ASX 200','^AXJO',1],
    ].map((r) => mkcfd(r[0], r[1], 'Indices', r[2], r[3]));
    const STOCKS = [
      ['AAPL','Apple'],['MSFT','Microsoft'],['NVDA','NVIDIA'],['AMZN','Amazon'],
      ['GOOGL','Alphabet'],['TSLA','Tesla'],['META','Meta'],['NFLX','Netflix'],
      ['AMD','AMD'],['INTC','Intel'],['QCOM','Qualcomm'],['ORCL','Oracle'],
      ['IBM','IBM'],['JPM','JPMorgan'],['GS','Goldman Sachs'],['V','Visa'],
      ['MA','Mastercard'],['KO','Coca-Cola'],['PEP','PepsiCo'],['WMT','Walmart'],
      ['XOM','Exxon Mobil'],['CVX','Chevron'],['DIS','Disney'],['NKE','Nike'],
      ['MCD',"McDonald's"],['UBER','Uber'],['ABNB','Airbnb'],['COIN','Coinbase'],
      ['MSTR','MicroStrategy'],['PLTR','Palantir'],['BABA','Alibaba'],['BA','Boeing'],
      ['CAT','Caterpillar'],['GE','GE Aerospace'],['SBUX','Starbucks'],
    ].map((r) => ({ id: r[0], name: r[1], group: 'Stocks', source: 'yahoo', yahooSymbol: r[0], precision: 2 }));
    const CRYPTO_STARTERS = [
      ['BTCUSDT','Bitcoin',2],['ETHUSDT','Ethereum',2],['SOLUSDT','Solana',2],
      ['BNBUSDT','BNB',2],['XRPUSDT','XRP',4],['ADAUSDT','Cardano',4],
      ['DOGEUSDT','Dogecoin',5],['AVAXUSDT','Avalanche',2],['TRXUSDT','TRON',5],
      ['LINKUSDT','Chainlink',2],['DOTUSDT','Polkadot',3],['LTCUSDT','Litecoin',2],
      ['BCHUSDT','Bitcoin Cash',2],['ATOMUSDT','Cosmos',3],['XLMUSDT','Stellar',4],
      ['PEPEUSDT','Pepe',8],['SHIBUSDT','Shiba Inu',8],['PAXGUSDT','PAX Gold',2],
    ].map((r) => ({
      id: r[0], name: r[1] + ' / TetherUS', group: 'Crypto',
      source: 'binance-spot', binanceSymbol: r[0], precision: r[2],
    })).concat([
      // .P perpetual twins — Binance USDⓈ-M futures prices, which drift
      // from spot (funding/basis). Separate catalog entries so spot and
      // perp charts never mix their prices.
      ['BTCUSDT.P','Bitcoin',2],['ETHUSDT.P','Ethereum',2],['SOLUSDT.P','Solana',2],
      ['BNBUSDT.P','BNB',2],['XRPUSDT.P','XRP',4],['DOGEUSDT.P','Dogecoin',5],
      ['ADAUSDT.P','Cardano',4],['AVAXUSDT.P','Avalanche',2],['LINKUSDT.P','Chainlink',2],
      ['LTCUSDT.P','Litecoin',2],
    ].map((r) => ({
      id: r[0], name: r[1] + ' Perp / TetherUS', group: 'Crypto',
      source: 'binance-fut', binanceSymbol: r[0].replace(/\.P$/, ''), precision: r[2],
    })));
    let cryptoList = null;
    let perpList = null;
    let cryptoLoading = null;
    function loadCrypto() {
      if (cryptoList) return Promise.resolve();
      if (!cryptoLoading) {
        cryptoLoading = C.fetchJSON(C.apiBase + 'binance_symbols.php', 12000)
          .then((r) => {
            if (r.ok && r.json && r.json.ok && Array.isArray(r.json.symbols)) {
              cryptoList = r.json.symbols;
              // optional .P perpetual contracts served alongside the spot list
              if (Array.isArray(r.json.perps)) perpList = r.json.perps;
            }
          })
          .catch(() => { /* picker still works with starters */ });
      }
      return cryptoLoading;
    }
    function allCands() {
      const live = (cryptoList || []).map((r) => ({
        id: r.s, name: (r.b || r.s) + ' / ' + (r.q || ''), group: 'Crypto',
        source: 'binance-spot', binanceSymbol: r.s,
        precision: Math.max(0, Math.min(8, r.p == null ? 4 : r.p)),
      }));
      const livePerp = (perpList || []).map((r) => ({
        id: r.s + '.P', name: (r.b || r.s) + ' Perp / ' + (r.q || ''), group: 'Crypto',
        source: 'binance-fut', binanceSymbol: r.s,
        precision: Math.max(0, Math.min(8, r.p == null ? 4 : r.p)),
      }));
      const map = new Map();
      for (const d of CRYPTO_STARTERS.concat(live, livePerp)) if (!map.has(d.id)) map.set(d.id, d);
      return FX.concat(COMMOD, IDX, STOCKS, Array.from(map.values()));
    }

    // ---- editing state ----
    let editing = false;
    let picker = null;

    const railTitle = railCountEl ? railCountEl.closest('.rail-title') : null;
    if (railTitle) {
      const eb = document.createElement('button');
      eb.type = 'button';
      eb.id = 'rail-edit';
      eb.className = 'rail-edit';
      eb.textContent = 'Edit';
      eb.title = 'Add, remove or replace instruments';
      eb.addEventListener('click', () => setEditing(!editing));
      railTitle.appendChild(eb);
    }

    function setEditing(on) {
      editing = on;
      railGroups.classList.toggle('editing', on);
      const eb2 = document.getElementById('rail-edit');
      if (eb2) {
        eb2.textContent = on ? 'Done' : 'Edit';
        eb2.classList.toggle('on', on);
      }
      renderRail();
    }

    function renderRail() {
      buildMenus();
      if (railCountEl && !IS_CAT) railCountEl.textContent = String(C.SYMBOLS.length);
      if (!editing) { updateSymbolUI(); return; }
      railGroups.innerHTML = '';
      const frag = document.createDocumentFragment();
      for (const group of C.GROUPS) {
        const syms = C.SYMBOLS.filter((s) => s.group === group);
        if (!syms.length) continue;
        const g = document.createElement('div');
        g.className = 'rail-group';
        g.innerHTML = '<div class="rail-group-title">' + escH(group) + '</div>';
        for (const s of syms) {
          const row = document.createElement('div');
          row.className = 'rail-row re-row';
          row.innerHTML =
            '<div class="rr-left"><span class="rr-id">' + escH(s.id) + '</span>' +
            '<span class="rr-name">' + escH(s.name) + '</span></div>' +
            '<div class="rr-right re-ctl">' +
            '<span class="re-swap" role="button" tabindex="-1" title="Replace with another instrument">⇄</span>' +
            '<span class="re-x" role="button" tabindex="-1" title="Remove from the list">✕</span></div>';
          row.querySelector('.re-x').addEventListener('click', (ev) => {
            ev.stopPropagation();
            const r = C.symbols.remove(s.id);
            toast(r.ok ? s.id + ' removed from the list' : r.error);
          });
          row.querySelector('.re-swap').addEventListener('click', (ev) => {
            ev.stopPropagation();
            openPicker('replace', s.id);
          });
          g.appendChild(row);
        }
        frag.appendChild(g);
      }
      const tools = document.createElement('div');
      tools.className = 're-tools';
      const addT = document.createElement('button');
      addT.type = 'button';
      addT.className = 're-add';
      addT.textContent = '+ Add instrument';
      addT.addEventListener('click', () => openPicker('add', null));
      tools.appendChild(addT);
      if (C.symbols.customized()) {
        const rs = document.createElement('button');
        rs.type = 'button';
        rs.className = 're-reset';
        rs.textContent = 'Restore default 8';
        rs.title = 'Bring back the original CoreX instrument list';
        rs.addEventListener('click', () => {
          if (confirm('Restore the default instrument list? Your changes are discarded.')) {
            C.symbols.reset();
            toast('Default instruments restored');
          }
        });
        tools.appendChild(rs);
      }
      frag.appendChild(tools);
      railGroups.appendChild(frag);
      updateSymbolUI();
    }
    C.on('symbols-changed', renderRail);

    // ---- picker popover ----
    function onDocClick(e) { if (picker && !picker.el.contains(e.target)) closePicker(); }
    function closePicker() {
      if (!picker) return;
      picker.el.remove();
      picker = null;
      document.removeEventListener('click', onDocClick);
    }
    function openPicker(mode, targetId) {
      closePicker();
      const el = document.createElement('div');
      el.className = 'sym-picker';
      const title = mode === 'replace' ? 'Replace ' + escH(targetId) : 'Add instrument';
      el.innerHTML =
        '<div class="sp-head"><span class="sp-title">' + title + '</span>' +
        '<button type="button" class="sp-close" title="Close">✕</button></div>' +
        '<input class="sp-q" type="text" placeholder="Search — or type e.g. USDJPY, BTCUSDT, BTCUSDT.P, AAPL, ^NDX" spellcheck="false" autocomplete="off" />' +
        '<div class="sp-chips"></div>' +
        '<div class="sp-list"></div>' +
        '<div class="sp-note">Pick a row to ' + (mode === 'replace' ? 'replace' : 'add') +
        '. Anything not listed can be typed and added as a custom symbol.</div>';
      document.body.appendChild(el);
      // mobile: clear the FULL wrapped topbar (two rows) instead of the
      // old fixed 56px that put the picker on top of the toolbar row
      if (window.innerWidth <= 900) {
        const tb = document.getElementById('topbar');
        if (tb) el.style.top = Math.round(tb.getBoundingClientRect().bottom + 6) + 'px';
      }
      picker = { el, mode, targetId, cat: 'All', q: '' };

      const chips = el.querySelector('.sp-chips');
      for (const c of ['All', 'Forex', 'Metals & Energy', 'Commodities', 'Indices', 'Stocks', 'Crypto']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sp-chip' + (c === 'All' ? ' on' : '');
        b.textContent = c;
        b.addEventListener('click', () => {
          picker.cat = c;
          chips.querySelectorAll('.sp-chip').forEach((x) => x.classList.toggle('on', x.textContent === c));
          renderList();
        });
        chips.appendChild(b);
      }
      el.querySelector('.sp-close').addEventListener('click', closePicker);
      el.addEventListener('click', (e) => e.stopPropagation());
      const q = el.querySelector('.sp-q');
      q.addEventListener('input', () => { picker.q = q.value.trim(); renderList(); });
      el.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePicker(); });
      setTimeout(() => document.addEventListener('click', onDocClick), 0); // skip the opening click
      setTimeout(() => { q.focus(); }, 30);
      loadCrypto().then(() => { if (picker) renderList(); });
      renderList();
    }

    function pick(def) {
      const r = picker.mode === 'replace' ? C.symbols.replace(picker.targetId, def) : C.symbols.add(def);
      if (r.ok) {
        toast(picker.mode === 'replace' ? picker.targetId + ' replaced with ' + def.id : def.id + ' added');
        closePicker();
      } else {
        toast(r.error);
      }
    }

    // OANDA CFD catalog lookup — manually typed commodity / index codes
    // must resolve to the broker feed (OANDA first, Yahoo only as the
    // automatic failover), e.g. XAGUSD, WTICO_USD, SPX500, NAS100, NG.
    const CFD_BY_KEY = (() => {
      const m = new Map();
      const put = (def) => {
        const keys = [
          def.id, def.id.replace(/_/g, ''),
          def.oandaSymbol, def.oandaSymbol.replace(/_/g, ''),
          def.oandaSymbol.split('_')[0],
          def.yahooSymbol, def.yahooSymbol.replace(/=X$|=F$/, ''),
        ];
        for (const k of keys) if (k && !m.has(k)) m.set(k, def);
      };
      for (const d of COMMOD) put(d);
      for (const d of IDX) put(d);
      return m;
    })();
    function matchCfd(UP) {
      return CFD_BY_KEY.get(UP) || CFD_BY_KEY.get(UP.replace(/_/g, '')) || null;
    }

    function perpDef(UP, qm2) {
      const base = UP.replace(/\.P$/, '');
      return {
        id: base + '.P', name: base.replace(qm2[1], '') + ' Perp / ' + qm2[1],
        group: 'Crypto', source: 'binance-fut', binanceSymbol: base, precision: 4,
      };
    }

    function manualDef(UP, mode) {
      // Typed code that exactly matches a catalog row — prefer the catalog
      // entry: crypto rows carry the REAL tick-size precision from
      // binance_symbols.php (a typed DOGEUSDT with the generic 4-decimal
      // default would lose its 5th decimal; SHIB/PEPE would lose 8).
      const live = allCands().find((d) => d.id === UP);
      const is6 = /^[A-Z]{6}$/.test(UP);
      const qm = UP.match(/(USDT|USDC|FDUSD|TUSD|BTC|ETH|BNB)$/);
      const looksCrypto = qm && UP.length >= 5 && UP !== qm[1];
      // trailing .P → Binance USDⓈ-M perpetual (futures prices), e.g.
      // BTCUSDT.P — the stripped code must still look like a crypto pair
      const perpM = UP.replace(/\.P$/, '').match(/(USDT|USDC|FDUSD|TUSD|BTC|ETH|BNB)$/);
      const looksPerp = /\.P$/.test(UP) && perpM && UP.length >= 7;
      let kind = mode;
      if (kind === 'auto') {
        // commodities / indices first — OANDA-backed with Yahoo failover
        const cfd = matchCfd(UP);
        if (cfd) return cfd;
        if (live) return live; // catalog row (spot/perp/forex — real precision)
        const sq = UP.replace(/_/g, '');           // EUR_USD → EURUSD
        if (sq !== UP) {
          const live2 = allCands().find((d) => d.id === sq);
          if (live2) return live2;
        }
        if (looksPerp) return perpDef(UP, perpM);
        kind = is6 ? 'forex' : (looksCrypto ? 'crypto' : 'yahoo');
      }
      if (kind === 'perp') {
        if (!perpM) return null;
        const lp = allCands().find((d) => d.id === UP ||
          (d.source === 'binance-fut' && d.binanceSymbol === UP.replace(/\.P$/, '')));
        return lp || perpDef(UP, perpM);
      }
      if (kind === 'commodity' || kind === 'index') return matchCfd(UP); // null → parse hint
      if (kind === 'forex') {
        if (!is6) return null;
        const lf = allCands().find((d) => d.id === UP && d.source === 'oanda');
        if (lf) return lf;
        return {
          id: UP, name: curName(UP.slice(0, 3)) + ' / ' + curName(UP.slice(3)),
          group: 'Forex', source: 'oanda',
          oandaSymbol: UP.slice(0, 3) + '_' + UP.slice(3),
          yahooSymbol: UP + '=X', precision: /JPY$/.test(UP) ? 3 : 5,
        };
      }
      if (kind === 'crypto') {
        if (!looksCrypto) return null;
        if (live && live.source === 'binance-spot') return live;
        return {
          id: UP, name: UP.replace(qm[1], '') + ' / ' + qm[1], group: 'Crypto',
          source: 'binance-spot', binanceSymbol: UP, precision: 4,
        };
      }
      return { id: UP, name: UP, group: 'Custom', source: 'yahoo', yahooSymbol: UP, precision: 2 };
    }

    function addManualRow(list, text) {
      const UP = text.toUpperCase();
      if (!/^[A-Z0-9^!=._]{2,16}$/.test(UP)) return;
      const wrap = document.createElement('div');
      wrap.className = 'sp-manual';
      const sel = document.createElement('select');
      sel.className = 'sp-sel';
      const OPTS = [
        ['auto', 'Type: guess automatically'],
        ['forex', 'As forex pair (OANDA)'],
        ['commodity', 'As commodity CFD (OANDA)'],
        ['index', 'As index CFD (OANDA)'],
        ['crypto', 'As crypto pair (Binance)'],
        ['perp', 'As Binance perpetual (futures)'],
        ['yahoo', 'As stock / index / other (Yahoo)'],
      ];
      for (const o of OPTS) {
        const op = document.createElement('option');
        op.value = o[0];
        op.textContent = o[1];
        sel.appendChild(op);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sp-add';
      btn.textContent = 'Add ' + UP;
      btn.addEventListener('click', () => {
        const def = manualDef(UP, sel.value);
        if (!def) {
          toast('Cannot parse ' + UP + ' — try USDJPY, BTCUSDT, BTCUSDT.P, XAGUSD, SPX500 or AAPL');
          return;
        }
        pick(def);
      });
      wrap.appendChild(sel);
      wrap.appendChild(btn);
      list.appendChild(wrap);
    }

    function renderList() {
      if (!picker) return;
      const list = picker.el.querySelector('.sp-list');
      const qq = picker.q.toLowerCase();
      let rows = allCands();
      if (picker.cat !== 'All') rows = rows.filter((d) => d.group === picker.cat);
      if (qq) {
        rows = rows.filter((d) => d.id.toLowerCase().indexOf(qq) !== -1 || d.name.toLowerCase().indexOf(qq) !== -1);
      }
      const seen = new Set();
      const out = [];
      for (const d of rows) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        out.push(d);
        if (out.length >= 40) break;
      }
      const existing = new Set(C.SYMBOLS.map((s) => s.id));
      // Task 50 — favorites stars: starred instruments pin to the top of
      // the list under a "★ Favorites" divider; persisted in cx.favs.v1
      const favSet = new Set(loadFavs());
      list.innerHTML = '';
      if (!out.length && !qq) {
        list.innerHTML = '<div class="sp-empty">Loading catalog…</div>';
      }
      const favRows = out.filter((d) => favSet.has(d.id));
      const restRows = out.filter((d) => !favSet.has(d.id));
      if (favRows.length) {
        const div = document.createElement('div');
        div.className = 'sp-fav-div';
        div.textContent = '★ Favorites';
        list.appendChild(div);
      }
      for (const d of favRows.concat(restRows)) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'sp-row' + (existing.has(d.id) ? ' have' : '');
        row.title = existing.has(d.id) ? 'Already in your list' : ('Add ' + d.id);
        row.innerHTML =
          '<span class="sp-id">' + escH(d.id) + '</span>' +
          '<span class="sp-name">' + escH(d.name) + '</span>' +
          '<span class="sp-star' + (favSet.has(d.id) ? ' on' : '') + '" title="' +
          (favSet.has(d.id) ? 'Remove from favorites' : 'Star — pin to the top of this list') + '">★</span>' +
          '<span class="sp-tag">' + escH(d.group) + '</span>';
        row.addEventListener('click', () => pick(d));
        row.querySelector('.sp-star').addEventListener('click', (e) => {
          e.stopPropagation();
          const cur = loadFavs();
          const i = cur.indexOf(d.id);
          const wasFav = i >= 0;
          if (wasFav) cur.splice(i, 1); else cur.push(d.id);
          saveFavs(cur);
          renderList();
          toast(wasFav ? d.id + ' removed from favorites' : d.id + ' ★ — pinned to the top');
        });
        list.appendChild(row);
      }
      if (qq) addManualRow(list, qq);
    }

    // favorites store — a plain array of instrument ids, shared by every
    // picker instance (rail Edit picker + the topbar Symbol menu picker)
    const FAVS_KEY = 'cx.favs.v1';
    function loadFavs() {
      try {
        const a = JSON.parse(localStorage.getItem(FAVS_KEY) || '[]');
        return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : [];
      } catch (e) { return []; }
    }
    function saveFavs(a) {
      try { localStorage.setItem(FAVS_KEY, JSON.stringify(a)); } catch (e) { /* ignore */ }
    }
    // expose the picker to the topbar symbol menu ("+ Add" button) — the
    // picker covers ALL markets: forex, commodities, indices, stocks,
    // crypto spot & perps, plus typed custom codes
    C.ui.openPicker = openPicker;
  }
  C.data.start();
})();
