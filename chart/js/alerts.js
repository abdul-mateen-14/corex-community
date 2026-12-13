/* =========================================================================
 * COREX Terminal — alerts.js
 * Price alerts: stored in localStorage, evaluated on every quote update.
 * Types: price cross (line on the chart) · 24h % move · perp funding rate.
 * Options: one-shot or repeating (auto re-arm), pause/resume per alert.
 * Trigger => loud alarm + vibration + toast + browser notification.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  const STORE_KEY = 'corex_alerts_v1';

  // Re-fire cooldowns for REPEATING alerts (ms). Cross detection is
  // edge-triggered (price must travel back across the level before it
  // can trigger again); the cooldown additionally stops machine-gun
  // re-fires when the quote oscillates right around the level.
  const REFIRE_MS = { price: 45000, pct: 300000, funding: 300000 };

  const el = {
    btn: document.getElementById('alerts-btn'),
    panel: document.getElementById('alerts-panel'),
    badge: document.getElementById('alerts-badge'),
    form: document.getElementById('alert-form'),
    sym: document.getElementById('alert-form-sym'),
    price: document.getElementById('alert-price'),
    dir: document.getElementById('alert-dir'),
    type: document.getElementById('alert-type'),
    repeat: document.getElementById('alert-repeat'),
    list: document.getElementById('alert-list'),
    clear: document.getElementById('clear-triggered'),
    test: document.getElementById('alerts-test'),
  };

  let alerts = load();
  const prevPrice = new Map(); // symbol -> last seen price (price-cross detection)
  const prevPct = new Map();   // symbol -> last seen 24h change % (%-move detection)
  const prevFund = new Map();  // symbol -> last seen funding rate % (funding detection)

  function load() {
    try {
      const a = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
      if (!Array.isArray(a)) return [];
      // migrate pre-v2 entries (price-only alerts) to the typed schema
      for (const x of a) if (!x.type) x.type = 'price';
      return a;
    } catch (e) { return []; }
  }
  /** save(upload=false) — the applyServerFired path re-persists without
   *  re-triggering the watch upload (it came FROM the watch response). */
  function save(upload) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(alerts)); } catch (e) { /* ignore */ }
    publishSymbols();
    if (upload !== false) uploadWatch();
  }

  /* -------- server-side price-watch mirror (app / tab closed) ---------
   * While a screen is open the chart engine evaluates alerts locally.
   * With every screen closed there is no quote stream anywhere, so each
   * signed-in device mirrors the account's active alert rules to the
   * relay (full replace — the upload IS the active watch set):
   *   Binance spot/futures → the price-watcher worker's cron (public
   *   market data) · OANDA forex/metals/CFD → the same watcher via the
   *   account's OANDA pricing feed. Yahoo-only instruments have no
   *   server feed and stay client-side only.
   * The watch response carries recent cloud-fired events so one-shots
   * fired while this screen was closed are marked triggered here too
   * (both legs share the relay's 10-minute per-alert dedupe). */
  function watchPayload() {
    const out = [];
    for (const a of alerts) {
      if (a.triggered || a.paused) continue;
      const s = C.getSymbol(a.symbol);
      if (!s) continue;
      let mkt, sym;
      if (s.source === 'binance-spot') { mkt = 'spot'; sym = s.binanceSymbol; }
      else if (s.source === 'binance-fut') { mkt = 'fut'; sym = s.binanceSymbol; }
      else if (s.source === 'oanda') { mkt = 'oanda'; sym = s.oandaSymbol || s.id; }
      else continue;                        // no server-side feed for this source
      sym = String(sym || '').toUpperCase();
      if (!sym) continue;
      const type = a.type || 'price';
      if (mkt === 'oanda' && type !== 'price') continue;   // no server feed for FX %/funding
      const level = type === 'price' ? a.price : type === 'pct' ? a.pct : a.threshold;
      if (!Number.isFinite(level) || level <= 0) continue;
      out.push({
        id: String(a.id).slice(0, 64),
        cid: String(s.id).slice(0, 24),
        sym: sym.slice(0, 20),
        mkt: mkt,
        type: type,
        dir: a.dir === 'below' ? 'below' : a.dir === 'either' ? 'either' : 'above',
        level: level,
        repeat: !!a.repeat,
      });
    }
    return out.slice(0, 40);
  }

  let watchBusy = false;
  /** Push the current active rule set to the relay (best-effort). Runs on
   *  every save() and after each successful cloud sync tick, so the
   *  mirror stays fresh while any screen is open and survives (7 days)
   *  through app-closed periods. Privacy contract: the plain-text mirror
   *  exists only while push is enabled on this device (a push-enabled
   *  device elsewhere keeps it alive with its own uploads). */
  function uploadWatch() {
    if (watchBusy || !(window.CoreXCloud && CoreXCloud.watchSync)) return;
    if (!pushOpted()) return;               // mirror lives only while push is on
    const s = CoreXCloud.session ? CoreXCloud.session() : null;
    if (!s) return;                         // signed out — nothing to mirror
    watchBusy = true;
    Promise.resolve(CoreXCloud.watchSync(watchPayload()))
      .then((r) => {
        watchBusy = false;
        if (r && Array.isArray(r.fired) && r.fired.length) applyServerFired(r.fired);
      })
      .catch(() => { watchBusy = false; });
  }
  /** One-shots fired in the cloud (server watcher or another device)
   *  arrive in the watch response — mark them triggered locally so they
   *  stop re-uploading. save(false): no mirror re-upload loop. */
  function applyServerFired(events) {
    let changed = false;
    for (const ev of events) {
      const aid = String((ev && ev.alert_id) || '').replace(/^alert-/, '');
      const a = alerts.find((x) => String(x.id) === aid);
      if (!a || a.triggered || a.repeat) continue;
      a.triggered = true;
      a.triggeredAt = Date.now();
      changed = true;
    }
    if (changed) { save(false); renderList(); }
  }

  /** Symbols with live (un-triggered, un-paused) alerts — data.js uses the
   *  list to keep funding data flowing for off-chart funding alerts. */
  function publishSymbols() {
    try {
      C.alertSymbols = alerts.filter((a) => !a.triggered && !a.paused).map((a) => a.symbol)
        .filter((v, i, arr) => arr.indexOf(v) === i);
      C.emit('alert-symbols-changed', C.alertSymbols.slice());
    } catch (e) { /* bus not ready */ }
  }

  // ------------------------------------------------------------------
  // UI
  // ------------------------------------------------------------------
  function togglePanel(force) {
    const show = force !== undefined ? force : el.panel.hidden;
    el.panel.hidden = !show;
    if (el.btn) el.btn.setAttribute('aria-expanded', String(show));
    if (show) { syncForm(); renderList(); el.price.focus(); }
  }
  if (el.btn) el.btn.addEventListener('click', (e) => { e.stopPropagation(); togglePanel(); });
  document.addEventListener('click', (e) => {
    // e.target.isConnected: a click that removed its own target (delete ×
    // rebuilds the list) must NOT count as an outside click.
    if (!el.panel.hidden && !el.panel.contains(e.target) && e.target.isConnected && (!el.btn || !el.btn.contains(e.target))) togglePanel(false);
  });

  function notifyPermission() {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().then((p) => {
        if (p === 'granted') {
          toast('Browser notifications enabled — loud popups even when the tab is in the background');
        }
      }).catch(() => {});
    }
  }

  // ------------------------------------------------------------------
  // Form — the type select adapts direction options + input meaning:
  //   price   -> a price level, crosses up/down
  //   pct     -> a 24h % move, rises / falls / either way
  //   funding -> a funding-rate % (perp pairs only), above / below
  // ------------------------------------------------------------------
  const DIR_OPTIONS = {
    price: [['above', 'Crosses ↑'], ['below', 'Crosses ↓']],
    pct: [['above', 'Rises ≥'], ['below', 'Falls ≤'], ['either', 'Moves ±']],
    funding: [['above', 'Above'], ['below', 'Below']],
  };
  const PLACEHOLDER = { price: 'Price', pct: '% move (24h)', funding: 'Funding % (e.g. 0.05)' };

  function activeType() { return el.type ? el.type.value : 'price'; }

  function syncForm() {
    // sym chip follows the active instrument (was static before v2)
    if (el.sym) {
      const sym = C.getSymbol(C.state.symbolId);
      el.sym.textContent = sym ? sym.id : '';
    }
    if (!el.type) return;
    // funding alerts only make sense on .P perpetual pairs
    const opt = el.type.querySelector('option[value="funding"]');
    const sym = C.getSymbol(C.state.symbolId);
    const isPerp = !!(sym && sym.source === 'binance-fut');
    if (opt) opt.hidden = !isPerp;
    if (el.type.value === 'funding' && !isPerp) el.type.value = 'price';
    setType(el.type.value);
  }

  function setType(t) {
    if (!el.dir) return;
    const cur = el.dir.value;
    el.dir.innerHTML = (DIR_OPTIONS[t] || DIR_OPTIONS.price)
      .map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    // keep a meaningful direction when the option set changes
    const keep = (DIR_OPTIONS[t] || []).some(([v]) => v === cur);
    el.dir.value = keep ? cur : (DIR_OPTIONS[t] || [])[0][0];
    if (el.price) {
      el.price.placeholder = PLACEHOLDER[t] || PLACEHOLDER.price;
      el.price.step = t === 'price' ? 'any' : '0.01';
    }
  }

  if (el.type) el.type.addEventListener('change', () => setType(el.type.value));

  // ------------------------------------------------------------------
  // Full browser notifications — loud, on every platform.
  // Mobile browsers (Android Chrome) ONLY deliver web notifications
  // through a service worker, so a tiny pass-through SW (sw.js) is
  // registered below. It never caches anything — every request goes
  // straight to the network — it exists purely as the notification
  // bridge (showNotification + notificationclick).
  // ------------------------------------------------------------------
  function swBase() {
    // chart root on every page (main + category pages live deeper)
    try { return String(C.apiBase || 'api/').replace(/api\/?$/, '') || './'; }
    catch (e) { return './'; }
  }
  let swReady = null;
  function ensureSW() {
    if (swReady) return swReady;
    if ('serviceWorker' in navigator) {
      swReady = navigator.serviceWorker.register(swBase() + 'sw.js').catch(() => null);
    } else {
      swReady = Promise.resolve(null);
    }
    return swReady;
  }
  const ICON = swBase() + 'assets/favicon-48.png?v=20260924e';

  async function notify(title, opts) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const options = Object.assign({
      icon: ICON,
      badge: ICON,
      tag: 'corex-alert',
      silent: false,                    // explicitly NOT silent — system alert sound plays
      vibrate: [140, 70, 140, 70, 220], // phones: strong buzz pattern
      timestamp: Date.now(),
      requireInteraction: true,   // desktop: stays on screen until clicked
    }, opts);
    try {
      const reg = await ensureSW();
      if (reg && reg.showNotification) { reg.showNotification(title, options); return; }
    } catch (e) { /* fall through to the classic constructor */ }
    try {
      const n = new Notification(title, options);   // desktop fallback
      n.onclick = () => { try { window.focus(); n.close(); } catch (e) { /* ignore */ } };
    } catch (e) { /* constructor unsupported (very old mobile) */ }
  }

  // v58 — programmatic add (chart right-click "Add alert at <level>").
  // Builds the same alert object the form submit does; direction is picked
  // from the live price so the cross direction just works.
  function addProgrammatic(p) {
    const sym = C.getSymbol(p && p.symbolId || C.state.symbolId);
    if (!sym || !Number.isFinite(p.price) || p.price <= 0) return false;
    const q = C.state.quotes[sym.id];
    const dir = (q && Number.isFinite(q.price)) ? (p.price >= q.price ? 'above' : 'below') : 'above';
    const a = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      symbol: sym.id,
      type: 'price',
      dir: dir,
      repeat: false,
      paused: false,
      created: Date.now(),
      triggered: false,
      price: p.price,
    };
    alerts.push(a);
    save();
    renderList();
    notifyPermission();
    toast('Alert added: ' + describe(a));
    return true;
  }
  if (C.on) C.on('alerts-add', (p) => { try { addProgrammatic(p || {}); } catch (e) { /* ignore */ } });

  // v58 — public API for the header-free UI (Tools More menu entry, the
  // chart quick menu) now that the bell left the top bar.
  C.alerts = {
    toggle: function (force) { if (el.panel) togglePanel(force); },
    open: function () { togglePanel(true); },
    add: addProgrammatic,
    count: function () { return alerts.filter((a) => !a.triggered && !a.paused).length; },
  };

  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    const sym = C.getSymbol(C.state.symbolId);
    if (!sym) return;
    const t = activeType();
    const raw = parseFloat(el.price.value);
    const a = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      symbol: sym.id,
      type: t,
      dir: el.dir.value || 'above',
      repeat: !!(el.repeat && el.repeat.checked),
      paused: false,
      created: Date.now(),
      triggered: false,
    };
    if (t === 'price') {
      if (!Number.isFinite(raw) || raw <= 0) return;
      a.price = raw;
    } else if (t === 'pct') {
      if (!Number.isFinite(raw) || raw <= 0 || raw > 100) { toast('Enter a % move between 0 and 100'); return; }
      a.pct = raw;
    } else if (t === 'funding') {
      if (!Number.isFinite(raw) || raw <= 0 || raw > 50) { toast('Enter a funding threshold between 0 and 50%'); return; }
      a.threshold = raw;
      // seed the detector with the current rate so an already-extreme
      // funding value does not insta-fire the moment it is added
      const f = C.state.funding && C.state.funding[sym.id];
      prevFund.set(sym.id, f ? f.rate * 100 : undefined);
    } else {
      return;
    }
    alerts.push(a);
    save();
    el.price.value = '';
    renderList();
    notifyPermission();
    toast('Alert added: ' + describe(a));
  });

  el.clear.addEventListener('click', () => {
    alerts = alerts.filter((a) => !a.triggered);
    save();
    renderList();
  });

  // Quick levels (2.0) — prefill the price input with % offsets around the
  // live price (row is optional markup; the panel also works without it)
  const quickBox = document.getElementById('alert-quick');
  if (quickBox) {
    quickBox.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-off]');
      if (!b) return;
      const q = C.state.quotes[C.state.symbolId];
      if (!q || !Number.isFinite(q.price)) { toast('No live price yet — type the level manually'); return; }
      const sym = C.getSymbol(C.state.symbolId);
      const prec = sym ? sym.precision : 2;
      el.price.value = (q.price * (1 + Number(b.dataset.off) / 100)).toFixed(prec);
      el.price.focus();
    });
  }

  function fmtRatePct(ratePct) {
    return (ratePct > 0 ? '+' : '') + ratePct.toFixed(Math.abs(ratePct) >= 0.1 ? 3 : 4) + '%';
  }

  function describe(a) {
    const sym = C.getSymbol(a.symbol);
    const prec = sym ? sym.precision : 2;
    if (a.type === 'pct') {
      const d = a.dir === 'above' ? 'rises ≥ ' : a.dir === 'below' ? 'falls ≤ −' : 'moves ±';
      return a.symbol + ' ' + d + a.pct + '% (24h)';
    }
    if (a.type === 'funding') {
      return a.symbol + ' funding ' + (a.dir === 'above' ? '≥ +' : '≤ −') + a.threshold + '%';
    }
    return a.symbol + ' ' + (a.dir === 'above' ? 'crosses ↑' : 'crosses ↓') + ' ' + C.fmtPrice(a.price, prec);
  }

  function renderList() {
    const active = alerts.filter((a) => !a.triggered && !a.paused).length;
    if (el.badge) {
      el.badge.hidden = active === 0;
      el.badge.textContent = String(active);
    }

    if (!alerts.length) {
      el.list.innerHTML = '<div class="alert-empty">No alerts yet.<br>Add one above — a loud alarm rings when the condition is met.</div>';
      return;
    }
    el.list.innerHTML = '';
    // 2.0: rows grouped into Active / Triggered sections with counts
    const act = [];
    const trg = [];
    for (const a of alerts.slice().reverse()) (a.triggered ? trg : act).push(a);
    const mkHead = (label, n) => {
      const h = document.createElement('div');
      h.className = 'alert-sec-head';
      h.innerHTML = label + '<span class="alert-sec-n">' + n + '</span>';
      return h;
    };
    if (act.length) {
      el.list.appendChild(mkHead('Active', act.length));
      for (const a of act) el.list.appendChild(buildRow(a));
    } else {
      const e = document.createElement('div');
      e.className = 'alert-empty small';
      e.textContent = 'No active alerts — add one above.';
      el.list.appendChild(e);
    }
    if (trg.length) {
      el.list.appendChild(mkHead('Triggered', trg.length));
      for (const a of trg) el.list.appendChild(buildRow(a));
    }
    refreshDistances(true);
  }

  // v52.5 — alert rows render from localStorage / cloud-synced / imported
  // backup data: every interpolated field goes through this escape.
  const escA = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function buildRow(a) {
    const sym = C.getSymbol(a.symbol);
    const prec = sym ? sym.precision : 2;
    const row = document.createElement('div');
    row.className = 'alert-row' + (a.triggered ? ' triggered' : '') + (a.paused ? ' paused' : '');
    const kind = a.type === 'pct' ? '<span class="alert-kind">24H %</span>'
      : a.type === 'funding' ? '<span class="alert-kind">FUND</span>' : '';
    let main;
    if (a.type === 'pct') {
      main = `<b>${escA(a.symbol)}</b>${kind}<span class="alert-dir">${a.dir === 'above' ? 'rises ≥' : a.dir === 'below' ? 'falls ≤ −' : 'moves ±'} ${escA(a.pct)}%</span>`;
    } else if (a.type === 'funding') {
      main = `<b>${escA(a.symbol)}</b>${kind}<span class="alert-dir">funding ${a.dir === 'above' ? '≥ +' : '≤ −'} ${escA(a.threshold)}%</span>`;
    } else {
      main = `<b>${escA(a.symbol)}</b>${kind}<span class="alert-dir">${a.dir === 'above' ? 'crosses ↑' : 'crosses ↓'}</span><b>${C.fmtPrice(a.price, prec)}</b>`;
    }
    row.innerHTML =
      `<div class="alert-main">` +
      main +
      (a.repeat ? '<span class="alert-kind rep">↻</span>' : '') +
      (a.paused ? '<span class="alert-dir">paused</span>' : '') +
      (a.triggered ? `<span class="alert-hit">triggered</span>` : '') +
      `<span class="alert-dist" data-dist="${escA(a.id)}"></span>` +
      `</div>` +
      `<span class="alert-acts">` +
      (a.triggered ? '' : `<button class="alert-pause" title="${a.paused ? 'Resume alert' : 'Pause alert'}" data-id="${escA(a.id)}">${a.paused ? '▶' : '⏸'}</button>`) +
      `<button class="alert-del" title="Delete alert" data-id="${escA(a.id)}">×</button>` +
      `</span>`;
    row.querySelector('.alert-del').addEventListener('click', () => {
      alerts = alerts.filter((x) => x.id !== a.id);
      save();
      renderList();
    });
    const pb = row.querySelector('.alert-pause');
    if (pb) pb.addEventListener('click', () => {
      a.paused = !a.paused;
      save();
      renderList();
    });
    return row;
  }

  /** Live distance read-outs on active rows (throttled, panel only). */
  let lastDist = 0;
  function refreshDistances(force) {
    const now = Date.now();
    if (!force && (now - lastDist < 1000 || el.panel.hidden)) return;
    lastDist = now;
    for (const a of alerts) {
      if (a.triggered) continue;
      const span = el.list.querySelector('[data-dist="' + a.id + '"]');
      if (!span) continue;
      span.textContent = distText(a);
    }
  }

  function distText(a) {
    try {
      if (a.type === 'funding') {
        const f = C.state.funding && C.state.funding[a.symbol];
        return f ? 'now ' + fmtRatePct(f.rate * 100) : '';
      }
      const q = C.state.quotes[a.symbol];
      if (!q || !Number.isFinite(q.price)) return '';
      if (a.type === 'pct') return '24h ' + C.fmtPct(q.changePct || 0);
      const sym = C.getSymbol(a.symbol);
      const prec = sym ? sym.precision : 2;
      const away = q.price ? Math.abs((a.price - q.price) / q.price) * 100 : 0;
      return 'now ' + C.fmtPrice(q.price, prec) + ' · ' + away.toFixed(away < 10 ? 1 : 0) + '% away';
    } catch (e) { return ''; }
  }

  // ------------------------------------------------------------------
  // LOUD alarm (WebAudio, no assets needed)
  // Browsers suspend AudioContext until a user gesture happens; we create
  // + unlock it on every interaction so the alarm also fires while the tab
  // is in the background (other app / screen off). This was the reason
  // alerts used to come out silent.
  // ------------------------------------------------------------------
  let audioCtx = null;
  function ensureCtx() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    } catch (e) { audioCtx = null; }
    return audioCtx;
  }
  function unlockAudio() {
    const ctx = ensureCtx();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') ctx.resume();
      const b = ctx.createBuffer(1, 1, 22050);   // 1-sample silent buffer =
      const src = ctx.createBufferSource();      // classic autoplay unlock
      src.buffer = b;
      src.connect(ctx.destination);
      src.start(0);
    } catch (e) { /* ignore */ }
  }
  function alarm() {
    const ctx = ensureCtx();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') ctx.resume();
      const t0 = ctx.currentTime + 0.02;
      const master = ctx.createGain();
      master.gain.value = 0.6;
      master.connect(ctx.destination);
      [880, 1175, 880, 1175, 880, 1319].forEach((f, i) => {  // two-tone siren x3
        const st = t0 + i * 0.22;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'square';
        osc.frequency.value = f;
        g.gain.setValueAtTime(0.0001, st);
        g.gain.exponentialRampToValueAtTime(0.5, st + 0.02);
        g.gain.setValueAtTime(0.5, st + 0.15);
        g.gain.exponentialRampToValueAtTime(0.0001, st + 0.21);
        osc.connect(g).connect(master);
        osc.start(st);
        osc.stop(st + 0.22);
      });
    } catch (e) { /* audio unavailable */ }
  }
  try {
    ['pointerdown', 'touchstart', 'keydown'].forEach((evt) =>
      document.addEventListener(evt, unlockAudio, { passive: true }));
  } catch (e) { /* very old browser */ }

  // ------------------------------------------------------------------
  // Trigger evaluation
  // ------------------------------------------------------------------
  /** fire a hit; repeating alerts stay armed behind a short cooldown */
  function hit(a, fire) {
    const now = Date.now();
    if (a.repeat && a.lastFired && now - a.lastFired < REFIRE_MS[a.type]) return;
    a.lastFired = now;
    if (!a.repeat) {
      a.triggered = true;
      a.triggeredAt = now;
    }
    save();
    renderList();
    fire();
  }

  function checkQuote(q) {
    const prev = prevPrice.get(q.id);
    prevPrice.set(q.id, q.price);
    const prevP = prevPct.get(q.id);
    prevPct.set(q.id, q.changePct);

    for (const a of alerts) {
      if (a.triggered || a.paused || a.symbol !== q.id) continue;
      if (a.type === 'price') {
        if (prev === undefined || prev === q.price) continue;
        const crossedUp = a.dir === 'above' && prev <= a.price && q.price > a.price;
        const crossedDown = a.dir === 'below' && prev >= a.price && q.price < a.price;
        if (crossedUp || crossedDown) {
          hit(a, () => fireQuote(q, a, crossedUp));
        }
      } else if (a.type === 'pct') {
        if (!Number.isFinite(q.changePct)) continue;
        const T = a.pct;
        const up = a.dir === 'above' && prevP !== undefined && prevP < T && q.changePct >= T;
        const down = a.dir === 'below' && prevP !== undefined && prevP > -T && q.changePct <= -T;
        const either = a.dir === 'either' && prevP !== undefined && Math.abs(prevP) < T && Math.abs(q.changePct) >= T;
        if (up || down || either) {
          hit(a, () => firePct(q, a, up ? 'above' : down ? 'below' : 'either'));
        }
      }
    }
  }

  function checkFunding(f) {
    if (!f || !Number.isFinite(f.rate)) return;
    const nowPct = f.rate * 100;
    const prev = prevFund.get(f.id);
    prevFund.set(f.id, nowPct);
    for (const a of alerts) {
      if (a.triggered || a.paused || a.type !== 'funding' || a.symbol !== f.id) continue;
      if (prev === undefined) continue;
      const up = a.dir === 'above' && prev < a.threshold && nowPct >= a.threshold;
      const down = a.dir === 'below' && prev > -a.threshold && nowPct <= -a.threshold;
      if (up || down) {
        hit(a, () => fireFund(f, a, up));
      }
    }
  }

  function fireQuote(quote, alert, up) {
    const sym = C.getSymbol(alert.symbol);
    const prec = sym ? sym.precision : 2;
    const msg = `${alert.symbol} ${up ? 'crossed above' : 'crossed below'} ${C.fmtPrice(alert.price, prec)} (now ${C.fmtPrice(quote.price, prec)})`;
    fireCommon(alert, 'CoreX alert — ' + alert.symbol, msg);
  }

  function firePct(quote, alert, way) {
    const s = way === 'above' ? 'rose to' : way === 'below' ? 'fell to' : 'moved';
    const msg = `${alert.symbol} 24h change ${s} ${C.fmtPct(quote.changePct)} (threshold ${alert.dir === 'below' ? '−' : ''}${alert.pct}%)`;
    fireCommon(alert, 'CoreX alert — ' + alert.symbol, msg);
  }

  function fireFund(f, alert, up) {
    const nowPct = f.rate * 100;
    const msg = `${alert.symbol} funding ${up ? 'rose to' : 'fell to'} ${fmtRatePct(nowPct)} (threshold ${alert.dir === 'below' ? '−' : ''}${alert.threshold}%)` +
      (f.next ? ` · next settlement ${new Date(f.next).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '');
    fireCommon(alert, 'CoreX funding alert — ' + alert.symbol, msg);
  }

  function fireCommon(alert, title, msg) {
    alarm();
    try { if (navigator.vibrate) navigator.vibrate([220, 90, 220, 90, 420]); } catch (e) { /* ignore */ }
    toast('🔔 ' + msg, 8000);
    notify(title, {
      body: msg + '\nTriggered ' + new Date().toLocaleTimeString() + (alert.repeat ? ' · repeating' : ''),
      tag: 'corex-alert-' + alert.id + '-' + (alert.lastFired || alert.created),
      renotify: true,                  // re-alert even if an older one is still on screen
      data: { symbol: alert.symbol, url: location.href },
    });
    // swarm relay: signed-in devices push the alert to the account's OTHER
    // devices (fire-and-forget; the local alarm already ran)
    if (window.CoreXCloud) {
      try { CoreXCloud.fired('alert-' + alert.id, title, msg); } catch (e) { /* non-fatal */ }
    }
  }

  C.on('quote', checkQuote);
  C.on('funding', checkFunding);

  // ------------------------------------------------------------------
  // Chart rendering of alert levels (dashed lines) — price alerts only
  // ------------------------------------------------------------------
  C.drawings.registerExtraRenderer((ctx, h) => {
    for (const a of alerts) {
      if (a.type !== 'price' || a.symbol !== C.state.symbolId || a.triggered || a.paused) continue;
      const y = h.priceToY(a.price);
      const paneBottom = h.paneH || h.height;
      if (y === null || y < 0 || y > paneBottom) continue;
      ctx.save();
      ctx.strokeStyle = '#e2564a';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(h.paneW || h.width, y);
      ctx.stroke();
      ctx.setLineDash([]);
      const label = '⏰ ' + h.fmt(a.price, h.precision);
      ctx.font = '10px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = '#e2564a';
      const ly = Math.min(Math.max(2, y - 11), paneBottom - 14);
      ctx.fillRect((h.paneW || h.width) - tw - 14, ly, tw + 10, 12);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, (h.paneW || h.width) - tw - 9, ly + 9.5);
      ctx.restore();
    }
  });

  // ------------------------------------------------------------------
  // "Test sound" — requests permission, unlocks audio, plays the alarm
  // and sends a real notification so volume / channels can be verified.
  // ------------------------------------------------------------------
  if (el.test) {
    el.test.addEventListener('click', async () => {
      unlockAudio();
      let perm = ('Notification' in window) ? Notification.permission : 'denied';
      if (perm === 'default') {
        try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; }
      }
      alarm();
      if (perm === 'granted') {
        notify('CoreX test alert', {
          body: 'This is how alert popups look & sound — ' + new Date().toLocaleTimeString(),
          tag: 'corex-test-' + Date.now(),
        });
        toast('Test sent — alarm + popup. No sound? Raise media volume, unmute Chrome notifications, check the Android alert channel.');
      } else {
        toast(capacitorPush()
          ? 'Alarm played. In the app, lock-screen alerts arrive through push — enable "Push on this device" above.'
          : 'Alarm played. Browser popups are blocked — allow notifications for this site in browser settings.');
      }
    });
  }


  // ------------------------------------------------------------------
  // Server push — the "small relay cloud". Opt-in per device, backed by
  // /api/push/* (VAPID web-push). Alert payloads are end-to-end
  // encrypted by the web-push standard itself (RFC 8291 aes128gcm):
  // the relay only forwards opaque ciphertext and stores nothing but
  // public subscription blobs, so it can never read an alert.
  // iOS requires CoreX installed to the Home Screen first (Share →
  // Add to Home Screen) — Safari only exposes push to installed PWAs.
  // ------------------------------------------------------------------
  const PUSH_LS_KEY = 'corex_push_optin_v1';
  /* Endpoint-hash key MUST match the cloud.js reader (EP_KEY = P +
   * '_cloud_push_endpoint_hash', P = 'corexdark'|'corex' derived from the
   * path exactly the same way). v52.8: was the shared, unprefixed
   * 'corex_cloud_push_endpoint_hash' — dark devices never matched their
   * reader, so /v1/fired's exclude stayed empty (the firing device got a
   * duplicate lock-screen push alongside its local alarm) and the two
   * editions overwrote each other's hash on the same origin. */
  const PUSH_EP_KEY = (location.pathname.split('/').indexOf('dark') > -1 ?
    'corexdark' : 'corex') + '_cloud_push_endpoint_hash';
  const PUSH_EP_KEY_LEGACY = 'corex_cloud_push_endpoint_hash';

  // ------------------------------------------------------------------
  // Capacitor APK: the native shell injects window.Capacitor. The WebView
  // has NO Web Push (no PushManager), so app push rides FCM (Firebase)
  // instead — enablePushApp() below. Browsers keep the web-push path and
  // never touch any of this.
  // ------------------------------------------------------------------
  function capacitorPush() {
    try {
      return (window.Capacitor && window.Capacitor.Plugins &&
              window.Capacitor.Plugins.PushNotifications) || null;
    } catch (e) { return null; }
  }

  let capBound = false;
  let capToken = null;        // last FCM token reported by the plugin
  let capWaiters = [];        // pending enablePushApp() resolvers
  function capBindOnce(Push) {
    if (capBound) return;
    capBound = true;
    Push.addListener('registration', (v) => {
      capToken = (v && v.value) || null;
      const w = capWaiters; capWaiters = [];
      w.forEach((fn) => { try { fn(capToken); } catch (e) { /* ignore */ } });
    });
    Push.addListener('registrationError', () => {
      const w = capWaiters; capWaiters = [];
      w.forEach((fn) => { try { fn(null); } catch (e) { /* ignore */ } });
    });
    Push.addListener('pushNotificationReceived', (n) => {
      // Foreground only — background ones land in the system tray via FCM.
      toast('\ud83d\udd14 ' + ((n && (n.title || n.body)) || 'Alert triggered'));
    });
  }

  function pushUrl(path) {
    // Cloud relay (cloud.js) takes over when present — works from any host,
    // no same-origin /api/push/* PHP needed on the static host anymore.
    if (window.CoreXCloud) return window.CoreXCloud.url('api/push/' + path);
    let base = (window.COREX_PUSH_API || '/api/push/') + path;
    // The sandbox/preview gateway routes by ?XTransformPort=; production
    // hosts serve /api/push/* same-origin and ignore the extra param.
    if (!/(^|\.)corex\.site\.je$/i.test(location.hostname)) {
      base += (base.indexOf('?') > -1 ? '&' : '?') + 'XTransformPort=3031';
    }
    return base;
  }

  function b64ToU8(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const b = (b64 + pad).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(b);
    const u8 = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
    return u8;
  }

  function pushOpted() {
    try { return localStorage.getItem(PUSH_LS_KEY) === '1'; } catch (e) { return false; }
  }

  function renderPush(on, label) {
    if (!pushBtn) return;
    pushBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    pushBtn.classList.toggle('on', !!on);
    pushState.textContent = label || (on ? 'On' : 'Off');
  }

  async function enablePush() {
    const cap = capacitorPush();
    if (cap) return enablePushApp(cap);   // APK: FCM path (WebView has no web push)
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      toast('This browser has no web push. On iPhone, install CoreX to the Home Screen first (Share → Add to Home Screen).');
      return;
    }
    const iOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    const standalone = (window.navigator && window.navigator.standalone === true) ||
      (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
    if (iOS && !standalone) {
      toast('On iPhone: Share → Add to Home Screen first, then open CoreX from there to enable push.');
      return;
    }
    renderPush(pushOpted(), '…');
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      let perm = ('Notification' in window) ? Notification.permission : 'denied';
      if (perm === 'default') {
        try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; }
      }
      if (perm !== 'granted') { renderPush(pushOpted()); toast('Push needs notification permission — allow it for this site in browser settings.'); return; }
      const r = await fetch(pushUrl('vapid-public'));
      if (!r.ok) throw new Error('relay unavailable');
      const keyJSON = await r.json();
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: b64ToU8(keyJSON.key),
      });
      const j = sub.toJSON();
      const up = await fetch(pushUrl('subscribe'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint, keys: j.keys, platform: 'web' }),
      });
      if (!up.ok) throw new Error('relay refused');
      try {
        localStorage.setItem(PUSH_LS_KEY, '1');
        if (window.CoreXCloud) {
          localStorage.setItem(PUSH_EP_KEY, await CoreXCloud.sha256Hex(sub.endpoint));
          try { localStorage.removeItem(PUSH_EP_KEY_LEGACY); } catch (e) { /* ignore */ }
        }
      } catch (e) { /* private mode */ }
      if (window.CoreXCloud) CoreXCloud.pushSub(j);   // per-user sub → /v1/fired can reach this device
      renderPush(true);
      toast('Push enabled — this device now receives lock-screen alerts.');
    } catch (err) {
      renderPush(pushOpted());
      toast('Push cloud not reachable on this host yet — enable from the hosted site once the relay is deployed.');
    }
  }

  /** App (Capacitor) path — FCM registration. Requires cloud sign-in: the
   *  token is stored per-account on the relay so /v1/fired can find it. The
   *  firing device deliberately keeps its own token registered — the WebView
   *  cannot show local notifications, so FCM is this phone's only channel. */
  async function enablePushApp(Push) {
    if (!(window.CoreXCloud && CoreXCloud.session && CoreXCloud.session())) {
      toast('App push rides on your CoreX cloud account — sign in to Cloud sync first (toolbar ☁).');
      return;
    }
    renderPush(pushOpted(), '…');
    capBindOnce(Push);
    try { await Push.requestPermissions(); } catch (e) { /* plugin surfaces registrationError */ }
    capToken = null;
    try { await Push.register(); } catch (err) {
      renderPush(pushOpted());
      toast('Push registration failed in the app shell.');
      return;
    }
    const token = await new Promise((resolve) => {
      if (capToken) return resolve(capToken);
      capWaiters.push(resolve);
      setTimeout(() => resolve(capToken), 20000);   // registration usually lands in <3s
    });
    if (!token) {
      renderPush(pushOpted());
      toast('Push registration failed — check Google Play services and network.');
      return;
    }
    try {
      try { localStorage.setItem(PUSH_LS_KEY, '1'); } catch (e) { /* private mode */ }
      await CoreXCloud.fcmSub(token);   // per-account FCM token on the relay
      renderPush(true);
      toast('Push enabled — this phone now receives lock-screen alerts.');
    } catch (e) {
      try { localStorage.removeItem(PUSH_LS_KEY); } catch (e2) { /* ignore */ }
      renderPush(false);
      toast('Could not reach the relay to register push — check connection and try again.');
    }
  }

  async function disablePush() {
    // Best-effort clear of the account's cloud watch mirror — with push
    // off this device cannot receive cloud-fired alerts anyway, and any
    // OTHER push-enabled device re-uploads its mirror within its next
    // sync tick (≤2.5 min).
    try { if (window.CoreXCloud) CoreXCloud.watchClear(); } catch (e) { /* ignore */ }
    const cap = capacitorPush();
    if (cap) {
      renderPush(false, '…');
      try { if (window.CoreXCloud) CoreXCloud.fcmSubRemove(); } catch (e) { /* ignore */ }
      try { localStorage.removeItem(PUSH_LS_KEY); localStorage.removeItem(PUSH_EP_KEY); localStorage.removeItem(PUSH_EP_KEY_LEGACY); } catch (e) { /* ignore */ }
      renderPush(false);
      toast('Push disabled on this device.');
      return;
    }
    renderPush(pushOpted(), '…');
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      if (reg) {
        const s = await reg.pushManager.getSubscription();
        if (s) {
          try {
            await fetch(pushUrl('unsubscribe'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ endpoint: s.endpoint }),
            });
          } catch (e) { /* relay may be gone — unsubscribe locally anyway */ }
          if (window.CoreXCloud) CoreXCloud.pushSubRemove(s.endpoint);
          await s.unsubscribe();
        }
      }
    } catch (e) { /* ignore */ }
    try { localStorage.removeItem(PUSH_LS_KEY); localStorage.removeItem(PUSH_EP_KEY); localStorage.removeItem(PUSH_EP_KEY_LEGACY); } catch (e) { /* ignore */ }
    renderPush(false);
    toast('Push disabled on this device.');
  }

  // Push row UI — injected after the alert form so it inherits the
  // panel's grid. Pure DOM (no HTML page changes needed).
  const pushRow = document.createElement('div');
  pushRow.className = 'push-row';
  pushRow.innerHTML =
    '<button type="button" id="alert-push-btn" class="push-btn" aria-pressed="false">' +
      '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M17.5 19a4.5 4.5 0 0 0 .42-8.98 6.5 6.5 0 0 0-12.6 1.74A4 4 0 0 0 6 19.5h11.5z"/>' +
        '<path d="M12 11v3"/><path d="M12 17.5h.01"/>' +
      '</svg>' +
      '<span>Push on this device</span>' +
      '<em class="push-state">Off</em>' +
    '</button>' +
    '<p class="push-note">Lock-screen alerts via the small relay cloud. Web-push payloads are end-to-end encrypted (RFC 8291). With push on, active Binance &amp; forex alert rules (symbol + level) are mirrored to the relay in plain text so alerts fire even with every screen closed.</p>';
  const pushBtn = pushRow.querySelector('.push-btn');
  const pushState = pushRow.querySelector('.push-state');
  if (capacitorPush()) {
    const note = pushRow.querySelector('.push-note');
    if (note) note.textContent = 'Native app push via your CoreX cloud account (needs cloud sign-in). Alerts reach this phone through Firebase even when the app is closed — alert rules (Binance + forex) are mirrored to the relay (plain text) so the cloud keeps watching prices with the app off.';
  }
  if (el.form && el.form.parentNode) {
    el.form.parentNode.insertBefore(pushRow, el.form.nextSibling);
  }
  renderPush(pushOpted());
  if (pushBtn) pushBtn.addEventListener('click', () => { (pushOpted() ? disablePush() : enablePush()); });

  // boot
  renderList();
  C.on('symbol-changed', () => { syncForm(); renderList(); });
  // Keep the server-side price-watch mirror fresh: every successful
  // cloud sync re-uploads the active rule set, and boot re-arms it once.
  if (C.on) C.on('cloud-synced', () => uploadWatch());
  uploadWatch();
  ensureSW();   // notification bridge (pass-through service worker — caches nothing)

  // toast helper (defined by ui.js)
  function toast(msg, ms) {
    if (window.COREX.ui && COREX.ui.toast) COREX.ui.toast(msg, ms);
  }
})();
