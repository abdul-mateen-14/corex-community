/* =========================================================================
 * COREX Terminal — flowui.js
 * Deep Flow Suite — UI layer (Tasks 51/52).
 *
 * Renders COREX.flow on three surfaces:
 *  1. ON CHART (series primitive, top z-order — same proven pattern as
 *     the footprint overlay, so everything pans/zooms in exact sync):
 *       - liquidity heatmap  (time-accumulated depth per price → strips)
 *       - liquidity levels   (current big limit walls + size chips)
 *       - cumulative delta   (per-bar delta sparkline band)
 *       - big-trade tracker  (bubbles sized by magnitude)
 *       - event markers      (iceberg / stop-run / absorption / reload)
 *  2. FLOW PANEL (floating board, bottom sheet on phones):
 *       Tape — live prints, big rows highlighted, min-size filter
 *       DOM  — 20-level ladder with depth bars + spread row (OANDA book
 *              distribution for gold/forex: real broker liquidity)
 *       Events — detector feed with per-kind colors
 *  3. HUD chip strip pinned under the legend: feed dot, cumulative
 *     delta, trade rate, spread, buy/sell split.
 *
 * Switches persist in corex_flow_v3 (8 toggles + minSize + heatInt) and
 * sync both ways with the Settings panel (flow-settings-changed bus
 * event). On phones (≤900px) the panel becomes a bottom sheet and the
 * tape/DOM views are mutually exclusive (same slot).
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  if (!C || C.isEmbed) return;
  const area = document.getElementById('chart-area');
  if (!area) return;

  // ------------------------------------------------------------------
  // Settings — corex_flow_v3 (covered by the Settings backup/restore
  // because it starts with "corex_")
  // TASK 61 — v2: big-trade tracker + liquidity levels became OPT-IN.
  // TASK 62 — v3: EVERY flow surface is opt-in now (owner: nothing may
  // run or draw by default — the chart starts clean and no flow feed
  // connects until the user opens the Flow panel or flips a switch in
  // the ƒx menu). The Flow button still works anytime: opening the
  // panel itself starts the engine. Bumping the store key resets every
  // user to the new defaults exactly once.
  // ------------------------------------------------------------------
  const STORE = 'corex_flow_v3';
  const DEF = { tape: false, dom: false, heat: false, levels: false, delta: false,
    tracker: false, markers: false, events: false, minSize: 0, heatInt: 2 };
  let S = load();
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (s && typeof s === 'object') return Object.assign({}, DEF, s);
    } catch (e) { /* fresh */ }
    return Object.assign({}, DEF);
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) { /* quota */ }
  }
  function set(key, val) {
    if (!(key in DEF)) return;
    S[key] = val;
    save();
    // tape ↔ dom are the same slot on phones — switching one on turns
    // the other off (desktop keeps both, the panel scrolls)
    if (window.innerWidth <= 900 && val && (key === 'tape' || key === 'dom') && key !== lastMobileFeat) {
      const other = key === 'tape' ? 'dom' : 'tape';
      if (S[other]) { S[other] = false; syncMenuRow(other); }
    }
    lastMobileFeat = key;
    recomputeWanted();
    requestUpdate();
    syncSettingsPanel();
    C.emit('flow-settings-changed', Object.assign({}, S));
  }
  let lastMobileFeat = null;
  function syncMenuRow(key) { const r = menuRows[key]; if (r) r.classList.toggle('off', !S[key]); }

  // engine wanted = panel open OR any live-data surface switched on
  function recomputeWanted() {
    const need = panelOpen || S.heat || S.levels || S.delta || S.tracker || S.markers ||
      S.tape || S.dom || S.events;
    if (C.flow && C.flow.setWanted) C.flow.setWanted(!!need);
  }

  // ------------------------------------------------------------------
  // Theme + colors
  // v60.6 — the old check read body.dark / state.edition, neither of
  // which exists in the unified single-terminal build, so the whole
  // Deep-flow suite rendered its LIGHT palette on the dark theme. The
  // source of truth is CXTheme (html[data-theme]); re-render on change.
  // ------------------------------------------------------------------
  function dark() {
    try {
      if (window.CXTheme && CXTheme.isDark) return CXTheme.isDark();
      return document.documentElement.getAttribute('data-theme') === 'dark';
    } catch (e) { return false; }
  }
  if (window.CXTheme && CXTheme.onChange) {
    try { CXTheme.onChange(() => { requestUpdate(); rethemeDom(); }); } catch (e) { /* optional */ }
  }
  function rethemeDom() { try { if (typeof rebuildDomChrome === 'function') rebuildDomChrome(); } catch (e) { /* optional */ } }
  const EV_COLORS = {
    big: '#8a939e', iceberg: '#8b5cf6', stoprun: '#f59e0b',
    absorption: '#089981', reload: '#eab308',
  };
  function th() {
    const d = dark();
    return {
      dark: d,
      text: d ? '#d7dce4' : '#1c2330',
      text2: d ? '#8a93a3' : '#5a6474',
      panel: d ? 'rgba(16,20,28,0.78)' : 'rgba(255,255,255,0.82)',
      border: d ? 'rgba(255,255,255,0.12)' : 'rgba(10,14,22,0.12)',
      up: '#089981', down: '#f23645',
    };
  }

  // ------------------------------------------------------------------
  // On-chart primitive — all on-chart drawings, media coordinate space
  // ------------------------------------------------------------------
  let reqUpdate = null;
  function requestUpdate() { try { if (reqUpdate) reqUpdate(); } catch (e) { /* detached */ } }

  // heat memory — price → { vol, last } accumulated from depth snapshots
  const heatMem = new Map();
  let lastHeatSnap = 0;

  function accumulateHeat() {
    const f = C.flow;
    if (!f) return;
    const now = Date.now();
    if (now - lastHeatSnap < 900) return;         // ≤ ~1 snapshot/s
    lastHeatSnap = now;
    const d = f.depth();
    if (!d) return;
    const decay = S.heatInt >= 3 ? 0.86 : S.heatInt <= 1 ? 0.985 : 0.93;
    const add = (levels, w) => {
      for (const lv of levels) {
        const p = +lv[0], q = +lv[1];
        if (!(q > 0)) continue;
        const key = Math.round(p * 1e6) / 1e6;
        let cell = heatMem.get(key);
        if (!cell) { cell = { vol: 0, last: 0 }; heatMem.set(key, cell); }
        cell.vol = cell.vol * decay + q * w;
        cell.last = now;
      }
    };
    add(d.bids || [], 1);
    add(d.asks || [], 1);
    if (heatMem.size > 420) {                     // cap the memory
      let maxVol = 0;
      for (const c of heatMem.values()) if (c.vol > maxVol) maxVol = c.vol;
      const ks = Array.from(heatMem.keys());
      for (const k of ks) {
        const c = heatMem.get(k);
        // TASK 61 — big walls (top quartile) persist 10 minutes so a
        // pool the market defended stays visible even after price moved
        // far away; small noise decays out after 2 minutes as before
        const strong = maxVol > 0 && c.vol >= maxVol * 0.25;
        if (now - c.last > (strong ? 600000 : 120000)) heatMem.delete(k);
      }
      if (heatMem.size > 420) {
        let i = 0;
        for (const k of heatMem.keys()) { if (i++ > 210) break; heatMem.delete(k); }
      }
    }
  }

  const flowView = {
    renderer() { return flowRenderer; },
    zOrder() { return 'top'; },
  };
  const flowRenderer = {
    draw(target) {
      target.useMediaCoordinateSpace(drawAll);
    },
  };
  const flowPrimitive = {
    paneViews() { return [flowView]; },
    updateAllViews() { /* state read at draw time */ },
    attached(param) { reqUpdate = param && param.requestUpdate; },
    detached() { reqUpdate = null; },
  };
  let attachedTo = null;
  function attach() {
    const s = C.chartApi && C.chartApi.series;
    if (!s || attachedTo === s) return;
    try { s.attachPrimitive(flowPrimitive); attachedTo = s; requestUpdate(); } catch (e) { /* older build */ }
  }

  function drawAll(scope) {
    const ctx = scope.context;
    const W = scope.mediaSize.width, H = scope.mediaSize.height;
    if (!W || !H) return;
    const f = C.flow;
    if (!f || !f.available() || !C.chartApi || !C.chartApi.series) return;
    const t = th();
    const series = C.chartApi.series;
    const api = C.chartApi;
    const bars = api.bars || [];
    if (!bars.length) return;
    const tfSec = (C.getTf(C.state.tf) || {}).seconds || 60;
    const vis = f.available() === 'full';

    ctx.save();
    // heat memory feeds BOTH the heatmap and the liquidity pools —
    // accumulate whenever either surface is on (throttled internally)
    if (S.heat || S.levels) accumulateHeat();

    // ---- liquidity heatmap (accumulated depth per price) -------------
    // TASK 61 redesign — the old version drew hairline strips squeezed
    // behind the price axis at a near-invisible alpha; the owner could
    // not tell what it was. Now: right-anchored glow bands with a heat
    // ramp (deep blue → cyan → white-hot core) and a labelled hottest
    // price, so the wall reads at a glance.
    let heatMax = 0;
    if (S.heat) {
      const vals = [];
      for (const [p, c] of heatMem) {
        const y = series.priceToCoordinate(p);
        if (y == null || y < -10 || y > H + 10) continue;
        vals.push({ y: y, vol: c.vol });
        if (c.vol > heatMax) heatMax = c.vol;
      }
      if (vals.length && heatMax > 0) {
        const band = Math.max(3, Math.min(10, H / 64));
        const hot = S.heatInt >= 3 ? 0.5 : S.heatInt <= 1 ? 0.24 : 0.36;
        const x0 = W - Math.max(150, W * 0.3);
        ctx.globalCompositeOperation = 'lighter';
        for (const v of vals) {
          const rel = v.vol / heatMax;
          const a = Math.min(hot, rel * hot);
          const mix = rel * rel;                       // quadratic ramp
          const r = Math.round(41 + (150 - 41) * mix);
          const g = Math.round(98 + (231 - 98) * mix);
          const b = Math.round(255 + (252 - 255) * mix);
          ctx.fillStyle = 'rgba(' + r + ',' + g + ',' + b + ',' + a.toFixed(3) + ')';
          ctx.fillRect(x0, v.y - band / 2, W - x0, band);
        }
        ctx.globalCompositeOperation = 'source-over';
        // hottest price tag — the wall the tape keeps defending
        let hotY = null, hotVol = 0;
        for (const v of vals) if (v.vol >= hotVol) { hotVol = v.vol; hotY = v.y; }
        if (hotY != null) {
          ctx.fillStyle = t.panel;
          if (ctx.roundRect) {
            ctx.beginPath(); ctx.roundRect(W - 118, Math.max(2, hotY - 9), 110, 16, 5); ctx.fill();
          }
          ctx.fillStyle = t.text;
          ctx.font = '800 9px Segoe UI, Arial, sans-serif';
          ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
          ctx.fillText('hottest ' + fmtQty(hotVol), W - 12, Math.max(10, hotY - 1));
        }
        ctx.fillStyle = t.text2;
        ctx.font = '800 8.5px Segoe UI, Arial, sans-serif';
        ctx.textAlign = 'right'; ctx.textBaseline = 'top';
        // TASK 61 — sit below the legend strip (its live height is
        // published as --lg-h) so the tag never collides with it
        ctx.fillText('LIQUIDITY HEAT', W - 8, lgPad());
      }
    }

    // ---- liquidity pools (TASK 61 — replaces the old "levels") -------
    // The old level lines read ONE depth snapshot and only drew walls
    // within 55% of the current max — near-price noise. Pools come from
    // the TIME-ACCUMULATED heat memory + the live book, so a wall the
    // market saw recently stays highlighted even when price moved far
    // away (e.g. the 4160 pool while price trades 4146), each with a
    // size + distance chip on the right.
    if (S.levels) {
      const cand = [];
      for (const [p, c] of heatMem) if (c.vol > 0) cand.push({ p: p, vol: c.vol });
      const dl = vis ? f.depth() : null;
      if (dl) {
        for (const x of (dl.bids || []).concat(dl.asks || [])) {
          const q = +x[1];
          if (q > 0) cand.push({ p: +x[0], vol: q });
        }
      }
      if (cand.length) {
        const lastClose = bars[bars.length - 1].close || cand[0].p;
        const gap = Math.max(lastClose * 0.0007, 1e-9);   // one pool per price neighborhood
        cand.sort((a, b) => b.vol - a.vol);
        const pools = [];
        let vmax = 0;
        for (const c of cand) {
          if (pools.length >= 6) break;
          if (pools.length >= 3 && c.vol < vmax * 0.18) break;  // drop the long tail
          let near = false;
          for (const q of pools) if (Math.abs(q.p - c.p) < gap) { near = true; break; }
          if (near) continue;
          pools.push(c);
          if (c.vol > vmax) vmax = c.vol;
        }
        const band2 = Math.max(6, Math.min(18, H / 44));
        for (const pool of pools) {
          const y = series.priceToCoordinate(pool.p);
          if (y == null || y < -6 || y > H + 6) continue;
          const rel = vmax > 0 ? pool.vol / vmax : 0;
          const above = pool.p > lastClose;                // ask wall vs bid pool
          const col = above ? '242,54,69' : '8,153,129';
          const bh = band2 * (0.55 + rel * 0.45);
          ctx.fillStyle = 'rgba(' + col + ',' + (0.05 + rel * 0.1).toFixed(3) + ')';
          ctx.fillRect(0, y - bh / 2, W, bh);
          ctx.strokeStyle = 'rgba(' + col + ',' + (0.3 + rel * 0.35).toFixed(3) + ')';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 4]);
          ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(W, Math.round(y) + 0.5); ctx.stroke();
          ctx.setLineDash([]);
          const distPct = ((pool.p - lastClose) / lastClose) * 100;
          const label = fmtQty(pool.vol) + ' · ' + (distPct >= 0 ? '+' : '−') + Math.abs(distPct).toFixed(2) + '%';
          ctx.font = '800 9px Segoe UI, Arial, sans-serif';
          const wLab = ctx.measureText(label).width + 14;
          ctx.fillStyle = t.panel;
          if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(W - 8 - wLab, y - 8, wLab, 16, 5); ctx.fill(); }
          ctx.strokeStyle = 'rgba(' + col + ',0.55)';
          if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(W - 8 - wLab, y - 8, wLab, 16, 5); ctx.stroke(); }
          ctx.fillStyle = above ? t.down : t.up;
          ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
          ctx.fillText(label, W - 14, y);
        }
        ctx.fillStyle = t.text2;
        ctx.font = '800 8.5px Segoe UI, Arial, sans-serif';
        ctx.textAlign = 'right'; ctx.textBaseline = 'top';
        ctx.fillText('LIQUIDITY POOLS', W - 8, lgPad() + (S.heat ? 12 : 0));
      }
    }

    // ---- cumulative delta sparkline band -----------------------------
    if (S.delta) {
      const bk = f.buckets();
      if (bk.length > 2) {
        let acc = 0;
        const pts = [];
        const t0 = bars[0].time;
        for (const b of bk) {
          if (b.time < t0) continue;
          acc += b.buy - b.sell;
          pts.push({ x: api.timeToX(b.time), v: acc });
        }
        const valid = pts.filter((p) => p.x != null);
        if (valid.length > 2) {
          const vals = valid.map((p) => p.v);
          const lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
          const band = Math.min(64, H * 0.18), y0 = H - band - 6;
          const span = hi - lo || 1;
          ctx.beginPath();
          valid.forEach((p, i) => {
            const y = y0 + band - ((p.v - lo) / span) * band;
            if (i === 0) ctx.moveTo(p.x, y); else ctx.lineTo(p.x, y);
          });
          ctx.strokeStyle = acc >= 0 ? t.up : t.down;
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.lineTo(valid[valid.length - 1].x, H - 4);
          ctx.lineTo(valid[0].x, H - 4);
          ctx.closePath();
          ctx.fillStyle = acc >= 0 ? 'rgba(8,153,129,0.10)' : 'rgba(242,54,69,0.10)';
          ctx.fill();
          ctx.fillStyle = t.text2;
          ctx.font = '9px Segoe UI, Arial, sans-serif';
          ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
          ctx.fillText('cum delta ' + (acc >= 0 ? '+' : '−') + fmtQty(Math.abs(acc)), 8, H - 4);
        }
      }
    }

    // ---- big-trade tracker bubbles -----------------------------------
    if (S.tracker && vis) {
      const list = f.trades(220);
      const sizes = list.map((x) => x.q);
      const med = medianOf(sizes) || 1;
      const from = bars[0].time * 1000;
      for (const tr of list) {
        if (tr.t < from) continue;
        if (S.minSize > 0 && tr.q < S.minSize) continue;
        const ratio = tr.q / (med * 8);
        if (ratio < 1) continue;
        const x = api.timeToX(Math.floor(tr.t / 1000));
        const y = series.priceToCoordinate(tr.p);
        if (x == null || y == null || x < 0 || x > W || y < 0 || y > H) continue;
        const r = Math.max(4, Math.min(16, 4 + Math.log2(1 + ratio) * 3));
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = tr.side > 0 ? 'rgba(8,153,129,0.35)' : 'rgba(242,54,69,0.35)';
        ctx.fill();
        ctx.strokeStyle = tr.side > 0 ? t.up : t.down;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    // ---- event markers ------------------------------------------------
    if (S.markers) {
      const evs = f.events(40);
      const from = bars[0].time * 1000;
      for (const ev of evs) {
        if (ev.t < from) continue;
        const x = api.timeToX(Math.floor(ev.t / 1000));
        const y = series.priceToCoordinate(ev.price);
        if (x == null || y == null || x < 0 || x > W || y < 0 || y > H) continue;
        const col = EV_COLORS[ev.kind] || '#8a939e';
        ctx.beginPath();
        ctx.moveTo(x, y - 6);
        ctx.lineTo(x + 5, y);
        ctx.lineTo(x, y + 6);
        ctx.lineTo(x - 5, y);
        ctx.closePath();
        ctx.fillStyle = col;
        ctx.fill();
        ctx.strokeStyle = t.dark ? 'rgba(0,0,0,0.4)' : 'rgba(255,255,255,0.7)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // live legend height (px) + margin — labels drawn on the pane must
  // clear the legend strip; 0 when the var is absent (older builds)
  function lgPad() {
    try {
      // measure the live legend box first (handles wrapped two-row legends
      // on phones); fall back to the published --lg-h var, then to 0
      const lg = document.getElementById('legend');
      const h = lg ? lg.getBoundingClientRect().height : 0;
      if (h > 0) return h + 10;
      const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--lg-h'));
      return (Number.isFinite(v) && v > 0 ? v : 0) + 10;
    } catch (e) { return 10; }
  }

  function medianOf(arr) {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid] + s[mid - 1]) / 2;
  }
  function fmtQty(q) {
    if (q >= 1e6) return (q / 1e6).toFixed(1) + 'M';
    if (q >= 1000) return (q / 1000).toFixed(1) + 'k';
    if (q >= 1) return q.toFixed(1);
    return q.toFixed(q >= 0.1 ? 2 : 4);
  }

  // ------------------------------------------------------------------
  // Flow panel (DOM) — tape / DOM / events board
  // ------------------------------------------------------------------
  let panelOpen = false;
  const panel = document.createElement('div');
  panel.id = 'flow-panel';
  panel.hidden = true;
  panel.innerHTML =
    '<div class="fp-head"><span class="fp-dot" id="fp-dot"></span>' +
    '<span class="fp-title">Deep flow</span>' +
    '<span class="fp-feed" id="fp-feed">—</span>' +
    '<button type="button" class="fp-close" id="fp-close" title="Close">×</button></div>' +
    '<div class="fp-tabs" role="tablist" aria-label="Flow views">' +
    '<button type="button" class="fp-tab on" id="fp-tab-tape" role="tab" aria-selected="true">Tape</button>' +
    '<button type="button" class="fp-tab" id="fp-tab-dom" role="tab" aria-selected="false">DOM</button>' +
    '<button type="button" class="fp-tab" id="fp-tab-events" role="tab" aria-selected="false">Events' +
    '<span class="fp-tab-dot" id="fp-ev-dot" hidden></span></button></div>' +
    '<div class="fp-view" id="fp-view-tape"><div class="ts-head"><span>Time</span><span>Price</span><span>Size</span>' +
    '<span class="ts-tools">' +
    '<button type="button" class="ts-tool" id="fp-bigonly" title="Big prints only — hide rows below 8× the rolling median size" aria-pressed="false">' +
    '<svg viewBox="0 0 24 24" width="12" height="12"><path d="M13 2L4.5 13.5H11L9.5 22 19 9.5h-6.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg></button>' +
    '<button type="button" class="ts-tool" id="fp-pause" title="Pause the tape — freeze it so you can read it" aria-pressed="false">' +
    '<svg viewBox="0 0 24 24" width="12" height="12"><path d="M8 5v14M16 5v14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button>' +
    '</span></div>' +
    '<div class="ts-list" id="fp-tape-list"></div></div>' +
    '<div class="fp-view" id="fp-view-dom" hidden><div class="dom-wrap" id="fp-dom-wrap"></div></div>' +
    '<div class="fp-view" id="fp-view-events" hidden><div class="ev-list" id="fp-ev-list"></div></div>' +
    '<div class="fp-foot" id="fp-foot">Crypto tape is real Binance aggregated trades. Gold &amp; forex get the real OANDA order book + broker price-event tape — flow data always comes from the chart\u2019s own exchange.</div>';
  area.appendChild(panel);

  // HUD chip strip (under the legend)
  const hud = document.createElement('div');
  hud.id = 'flow-hud';
  hud.hidden = true;
  hud.innerHTML =
    '<span class="hud-chip" id="hud-feed"><span class="hud-dot"></span><span id="hud-feed-txt">flow</span></span>' +
    '<span class="hud-chip" id="hud-delta" title="Cumulative buy − sell volume">Δ —</span>' +
    '<span class="hud-chip" id="hud-rate" title="Trades per second">— /s</span>' +
    '<span class="hud-chip" id="hud-spread" title="Spread (broker bid − ask)" hidden>spread —</span>' +
    '<span class="hud-chip" id="hud-bs" title="Buy vs sell share (last 10 s)">B —% · S —%</span>';
  area.appendChild(hud);

  // Task 60 — tape reading aids: pause (freeze the live feed) + big-prints
  // only (whale filter). Session-only, not persisted.
  let tapePaused = false;
  let bigOnly = false;
  const pauseBtn = panel.querySelector('#fp-pause');
  const bigBtn = panel.querySelector('#fp-bigonly');
  if (pauseBtn) pauseBtn.addEventListener('click', () => {
    tapePaused = !tapePaused;
    pauseBtn.classList.toggle('on', tapePaused);
    pauseBtn.setAttribute('aria-pressed', String(tapePaused));
    pauseBtn.title = tapePaused ? 'Tape paused — tap to resume the live feed' : 'Pause the tape — freeze it so you can read it';
    if (!tapePaused) renderTape(); // one fresh render on resume
    toastSafe(tapePaused ? 'Tape paused' : 'Tape live');
  });
  if (bigBtn) bigBtn.addEventListener('click', () => {
    bigOnly = !bigOnly;
    bigBtn.classList.toggle('on', bigOnly);
    bigBtn.setAttribute('aria-pressed', String(bigOnly));
    renderTape();
    toastSafe(bigOnly ? 'Big prints only' : 'All prints');
  });
  function toastSafe(msg) { if (C.ui && C.ui.toast) C.ui.toast(msg); }

  let fpTab = 'tape';
  function setFpTab(tab) {
    fpTab = tab;
    panel.querySelector('#fp-view-tape').hidden = tab !== 'tape';
    panel.querySelector('#fp-view-dom').hidden = tab !== 'dom';
    panel.querySelector('#fp-view-events').hidden = tab !== 'events';
    panel.querySelector('#fp-tab-tape').classList.toggle('on', tab === 'tape');
    panel.querySelector('#fp-tab-dom').classList.toggle('on', tab === 'dom');
    panel.querySelector('#fp-tab-events').classList.toggle('on', tab === 'events');
    panel.querySelector('#fp-tab-tape').setAttribute('aria-selected', String(tab === 'tape'));
    panel.querySelector('#fp-tab-dom').setAttribute('aria-selected', String(tab === 'dom'));
    panel.querySelector('#fp-tab-events').setAttribute('aria-selected', String(tab === 'events'));
    if (tab === 'tape') renderTape();
    if (tab === 'dom') renderDom();
    if (tab === 'events') renderEvents();
  }
  panel.querySelector('#fp-tab-tape').addEventListener('click', () => setFpTab('tape'));
  panel.querySelector('#fp-tab-dom').addEventListener('click', () => setFpTab('dom'));
  panel.querySelector('#fp-tab-events').addEventListener('click', () => setFpTab('events'));
  panel.querySelector('#fp-close').addEventListener('click', () => togglePanel(false));

  function togglePanel(force) {
    const show = force !== undefined ? !!force : !panelOpen;
    if (show === panelOpen) return;
    panelOpen = show;
    panel.hidden = !show;
    hud.hidden = !show;
    recomputeWanted();
    // Task 60: on phones the flow sheet and the Tools bottom sheet share
    // the same slot — suppress Tools while the flow board is open.
    const tw = document.getElementById('tools-window');
    if (tw) tw.classList.toggle('tw-suppressed', show && window.innerWidth <= 900);
    if (show) { refreshHead(); setFpTab(fpTab); requestUpdate(); }
  }
  panel.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', (e) => {
    if (panelOpen && !panel.contains(e.target) && e.target.isConnected &&
      !flowBtn.contains(e.target)) togglePanel(false);
  });

  function refreshHead() {
    const f = C.flow;
    if (!f) return;
    const av = f.available();
    const dot = panel.querySelector('#fp-dot');
    const feed = panel.querySelector('#fp-feed');
    if (av === 'full') {
      dot.className = 'fp-dot' + (f.connected() ? ' on' : '');
      feed.textContent = 'Binance · live tape' + (f.backfilled() ? ' · backfilled' : '');
      feed.title = 'Real aggregated Binance trades + 20-level depth';
    } else if (av === 'depth') {
      // TASK 66 — OANDA symbols are OANDA-only: no Binance substitute.
      // The feed label reflects the live/degraded state honestly.
      const down = f.oandaStatus && f.oandaStatus() === false;
      dot.className = 'fp-dot' + (down ? ' warn' : ' on');
      feed.textContent = down ? 'OANDA · reconnecting…' : 'OANDA · book + tape';
      feed.title = down
        ? 'The OANDA feed is not answering right now — polling continues at the normal cadence and the book + tape resume automatically the moment it answers. No substitute feed is used.'
        : 'Real OANDA broker liquidity (order book, ladder, spread) + broker price events as the tape — the data source is bound to the chart\u2019s own exchange.';
    } else {
      dot.className = 'fp-dot';
      feed.textContent = 'no flow feed';
      feed.title = 'This market has no public tape or book';
    }
    const okS = f.oandaStatus && f.oandaStatus();
    panel.querySelector('#fp-foot').innerHTML = av === 'full'
      ? 'Crypto tape is real Binance aggregated trades — big rows are ≥ ×8 the rolling median size.'
      : av === 'depth'
        ? (okS === false
          ? 'The OANDA feed is unreachable right now — polling continues at the normal cadence and the book + tape resume automatically the moment it answers. Flow data for this symbol comes from OANDA only.'
          : 'DOM, book and tape all come from OANDA: real broker liquidity + top-of-book price events (OANDA publishes no exchange trade tape, so tape rows print without size).')
        : 'No public order flow for this market — the panel stays empty honestly.';
  }

  // ---- tape ---------------------------------------------------------
  // TASK 66 — two tape kinds: 'trades' (Binance aggregated trades, real
  // size) and 'events' (OANDA broker price events — size unknown → "—").
  function renderTape() {
    if (fpTab !== 'tape') return;
    if (tapePaused) return; // frozen for reading — resume re-renders once
    const f = C.flow;
    const box = panel.querySelector('#fp-tape-list');
    const tm = f && f.tapeMode ? f.tapeMode() : null;
    if (!tm) {
      box.innerHTML = '<div class="ts-empty">Tape needs a Binance crypto chart.</div>';
      return;
    }
    const rows = f.trades(40);
    const sizes = [];
    for (const r of rows) if (r.q != null) sizes.push(r.q);
    const med = medianOf(sizes) || 1;
    const t = th();
    const sym = C.getSymbol(C.state.symbolId);
    const prec = sym ? sym.precision : 2;
    let html = '';
    for (const r of rows) {
      if (r.q != null && S.minSize > 0 && r.q < S.minSize) continue;
      const big = r.q != null && r.q >= med * 8;
      if (bigOnly && !big) continue; // whale filter (Task 60)
      const dt = new Date(r.t);
      const hh = String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0') + ':' + String(dt.getSeconds()).padStart(2, '0');
      html += '<div class="ts-row' + (big ? ' big' : '') + (r.side > 0 ? ' buy' : ' sell') + '">' +
        '<span class="ts-t">' + hh + '</span>' +
        '<span class="ts-p">' + C.fmtPrice(r.p, prec) + '</span>' +
        '<span class="ts-q">' + (r.q == null ? '—' : fmtQty(r.q)) + '</span></div>';
    }
    box.innerHTML = html || '<div class="ts-empty">' + (tm === 'events'
      ? 'Waiting for broker price events…'
      : bigOnly
        ? 'No big prints in the recent window — the whale filter is on.'
        : 'Waiting for trades…') + '</div>';
  }

  // ---- DOM ladder ----------------------------------------------------
  function renderDom() {
    if (fpTab !== 'dom') return;
    const f = C.flow;
    const box = panel.querySelector('#fp-dom-wrap');
    if (!f) return;
    const sym = C.getSymbol(C.state.symbolId);
    const prec = sym ? sym.precision : 2;
    const av = f.available();
    if (av === 'depth') {
      // OANDA order-book distribution (real broker liquidity %)
      const book = f.book();
      if (!book || !book.length) {
        box.innerHTML = '<div class="ts-empty">' + (f.oandaStatus && f.oandaStatus() === false
          ? 'The OANDA feed is unreachable — the ladder keeps its last snapshot and resumes automatically the moment the broker answers. Flow data for this symbol comes from OANDA only.'
          : 'Loading the OANDA order book…') + '</div>';
        return;
      }
      const max = Math.max.apply(null, book.map((b) => Math.max(b.lp, b.sp))) || 1;
      let html = '<div class="dom-book">';
      for (const b of book) {
        html += '<div class="dom-bookrow">' +
          '<span class="dom-bar lp" style="width:' + Math.round((b.lp / max) * 50) + '%"></span>' +
          '<span class="dom-bp">' + C.fmtPrice(b.p, prec) + '</span>' +
          '<span class="dom-bar sp" style="width:' + Math.round((b.sp / max) * 50) + '%"></span></div>';
      }
      html += '</div><div class="dom-note">OANDA order book — long / short volume % per price. Real broker liquidity.</div>';
      box.innerHTML = html;
      return;
    }
    const d = f.depth();
    if (!d || !d.bids || !d.bids.length) {
      box.innerHTML = '<div class="ts-empty">' + (av ? 'Waiting for depth…' : 'Depth needs a supported feed (Binance crypto or OANDA).') + '</div>';
      return;
    }
    const spread = f.spread();
    const asks = d.asks.slice(0, 12).reverse();
    const bids = d.bids.slice(0, 12);
    const all = asks.concat(bids);
    const max = Math.max.apply(null, all.map((x) => +x[1])) || 1;
    // TASK 60 — book pressure: depth totals + imbalance meter above the
    // ladder (share of bid size in the visible book) — a real read on
    // which side of the book is heavier right now.
    const bidTot = (d.bids || []).reduce((a, x) => a + (+x[1] || 0), 0);
    const askTot = (d.asks || []).reduce((a, x) => a + (+x[1] || 0), 0);
    const tot = bidTot + askTot;
    const bidPct = tot > 0 ? Math.max(2, Math.min(98, Math.round((bidTot / tot) * 100))) : 50;
    let html = '<div class="dom-totals"><span class="dt-bid">B ' + fmtQty(bidTot) + '</span>' +
      '<span>' + bidPct + '% · ' + (100 - bidPct) + '%</span>' +
      '<span class="dt-ask">A ' + fmtQty(askTot) + '</span></div>' +
      '<div class="dom-imb" title="Bid share of the visible book size"><span style="width:' + bidPct + '%"></span></div>' +
      '<div class="dom-imb-lbl"><span>Bids ' + bidPct + '%</span><span>Asks ' + (100 - bidPct) + '%</span></div>';
    html += '<div class="dom-side asks">';
    for (const a of asks) {
      html += '<div class="dom-row ask"><span class="dom-q">' + fmtQty(+a[1]) + '</span>' +
        '<span class="dom-bar" style="width:' + Math.round((+a[1] / max) * 100) + '%"></span>' +
        '<span class="dom-p">' + C.fmtPrice(+a[0], prec) + '</span></div>';
    }
    html += '</div><div class="dom-mid">spread ' + (spread != null ? C.fmtPrice(spread, Math.max(1, prec)) : '—') + '</div>';
    html += '<div class="dom-side bids">';
    for (const b of bids) {
      html += '<div class="dom-row bid"><span class="dom-q">' + fmtQty(+b[1]) + '</span>' +
        '<span class="dom-bar" style="width:' + Math.round((+b[1] / max) * 100) + '%"></span>' +
        '<span class="dom-p">' + C.fmtPrice(+b[0], prec) + '</span></div>';
    }
    html += '</div>';
    box.innerHTML = html;
  }

  // ---- events --------------------------------------------------------
  function renderEvents() {
    if (fpTab !== 'events') return;
    const f = C.flow;
    const box = panel.querySelector('#fp-ev-list');
    if (!f || !f.available()) {
      box.innerHTML = '<div class="ts-empty">Events need a flow feed (Binance crypto or OANDA).</div>';
      return;
    }
    const evs = f.events(30);
    if (!evs.length) {
      box.innerHTML = '<div class="ts-empty">' + (f.available() === 'depth'
        ? 'No events yet — OANDA books fire liquidity-reload events; the full detector set (big orders, icebergs, stop runs) runs on crypto trade tape.'
        : 'No events yet — detectors arm after ~60 s of tape.') + '</div>';
      return;
    }
    let html = '';
    for (const ev of evs) {
      const col = EV_COLORS[ev.kind] || '#8a939e';
      const dt = new Date(ev.t);
      const hh = String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0') + ':' + String(dt.getSeconds()).padStart(2, '0');
      html += '<div class="ev-row" style="border-left-color:' + col + '">' +
        '<span class="ev-kind" style="color:' + col + '">' + ev.kind.toUpperCase() + '</span>' +
        '<span class="ev-note">' + ev.note + '</span>' +
        '<span class="ev-t">' + hh + '</span></div>';
    }
    box.innerHTML = html;
  }

  // ---- HUD ------------------------------------------------------------
  function renderHud() {
    if (!panelOpen) return;
    const f = C.flow;
    if (!f) return;
    const av = f.available();
    const feedTxt = hud.querySelector('#hud-feed-txt');
    if (av === 'full') feedTxt.textContent = f.connected() ? 'Binance live' : 'connecting…';
    else if (av === 'depth') feedTxt.textContent = (f.oandaStatus && f.oandaStatus() === false) ? 'OANDA reconnecting…' : 'OANDA live';
    else feedTxt.textContent = 'no feed';
    // TASK 66 — cumulative delta + B/S share are trade-size stats: they
    // only exist where real trade sizes exist (Binance). The OANDA event
    // tape has no size, so those chips hide instead of showing a fake 0.
    const dEl = hud.querySelector('#hud-delta');
    dEl.hidden = av !== 'full';
    if (av === 'full') {
      const cum = f.cum();
      dEl.textContent = 'Δ ' + (cum.delta >= 0 ? '+' : '−') + fmtQty(Math.abs(cum.delta));
      dEl.style.color = cum.delta >= 0 ? th().up : th().down;
    }
    const st = f.stats();
    const rateEl = hud.querySelector('#hud-rate');
    rateEl.textContent = (st.rate || 0).toFixed(st.rate < 10 ? 1 : 0) + ' /s';
    rateEl.title = av === 'full' ? 'Trades per second' : 'Price events per second (OANDA book tape)';
    const sp = f.spread();
    const spEl = hud.querySelector('#hud-spread');
    if (sp != null) {
      const sym = C.getSymbol(C.state.symbolId);
      spEl.hidden = false;
      spEl.textContent = 'spread ' + C.fmtPrice(sp, Math.max(1, sym ? sym.precision : 2));
    } else spEl.hidden = true;
    const bs = hud.querySelector('#hud-bs');
    bs.hidden = av !== 'full';
    if (av === 'full') {
      const denom = (st.buyRate || 0) + (st.sellRate || 0);
      if (denom > 0) {
        const bp = Math.round((st.buyRate / denom) * 100);
        bs.textContent = 'B ' + bp + '% · S ' + (100 - bp) + '%';
      } else bs.textContent = 'B —% · S —%';
    }
  }
  setInterval(() => { if (panelOpen) { renderHud(); if (fpTab === 'tape') renderTape(); if (fpTab === 'dom') renderDom(); } }, 1000);
  setInterval(renderEvents, 2000);

  // ------------------------------------------------------------------
  // ƒx menu section — 8 switch rows + min size + heat intensity
  // ------------------------------------------------------------------
  const FLOW_FEATS = [
    ['tape', 'Tape feed', 'Live prints in the flow panel — real aggregated Binance trades on crypto, OANDA broker price events on gold & forex'],
    ['dom', 'DOM ladder', '20-level depth ladder with size bars, or the OANDA order book for gold & forex'],
    ['heat', 'Liquidity heatmap', 'Time-accumulated liquidity per price drawn as heat bands on the chart — where the walls really sit'],
    ['levels', 'Liquidity pools', 'The biggest accumulated walls as pool zones with size + distance chips — even far from price'],
    ['delta', 'Cumulative delta line', 'Per-bar buy − sell delta sparkline along the bottom of the pane'],
    ['tracker', 'Big-trade tracker', 'Bubbles on prints ≥ ×8 the median size, positioned at their exact price'],
    ['markers', 'Event markers', 'Iceberg / stop-run / absorption / reload diamonds on the chart'],
    ['events', 'Event detectors', 'The detector feed behind the Events tab'],
  ];
  const menuRows = {};
  function buildMenuSection() {
    const menu = document.getElementById('ind-menu');
    if (!menu) return;
    // indicators.js wipes #ind-menu on every renderMenu() and re-fires
    // 'indmenu-rendered' — rebuild the section each time (the DOM check
    // keeps late listeners from double-inserting).
    if (menu.querySelector('.fx-flow')) return;
    menuRows.tape = menuRows.dom = null;
    const sec = document.createElement('div');
    sec.className = 'fx-flow';
    const head = document.createElement('div');
    head.className = 'fx-flow-head';
    head.textContent = 'Deep flow';
    head.title = 'Live order flow — tape, depth, heatmap and detectors';
    sec.appendChild(head);
    for (const [key, label, tip] of FLOW_FEATS) {
      const row = document.createElement('label');
      row.className = 'ind-row fx-flow-row' + (S[key] ? '' : ' off');
      const vis = document.createElement('input');
      vis.type = 'checkbox';
      vis.className = 'ind-vis';
      vis.checked = !!S[key];
      vis.title = tip;
      vis.setAttribute('aria-label', label + ' on or off');
      vis.addEventListener('change', () => {
        set(key, vis.checked);
        row.classList.toggle('off', !vis.checked);
        if (panelOpen) setFpTab(fpTab);
      });
      const name = document.createElement('span');
      name.className = 'ind-name';
      name.textContent = label;
      name.title = tip;
      row.appendChild(vis);
      row.appendChild(name);
      if (key === 'tape') {
        const min = document.createElement('input');
        min.type = 'number';
        min.className = 'ind-num';
        min.value = S.minSize || '';
        min.min = 0; min.step = 'any';
        min.placeholder = 'min';
        min.title = 'Tape min-size filter — hide prints smaller than this (empty = all)';
        min.setAttribute('aria-label', 'Tape minimum size filter');
        min.addEventListener('change', () => {
          const v = parseFloat(min.value);
          set('minSize', Number.isFinite(v) && v > 0 ? v : 0);
          min.value = S.minSize || '';
        });
        row.appendChild(min);
      }
      if (key === 'heat') {
        const hsel = document.createElement('select');
        hsel.className = 'ind-num';
        hsel.style.width = '54px';
        hsel.title = 'Heatmap intensity — how strongly liquidity memory is drawn';
        hsel.setAttribute('aria-label', 'Heatmap intensity');
        [[1, 'Low'], [2, 'Mid'], [3, 'Hot']].forEach((p) => {
          const o = document.createElement('option');
          o.value = String(p[0]); o.textContent = p[1];
          hsel.appendChild(o);
        });
        hsel.value = String(S.heatInt);
        hsel.addEventListener('change', () => set('heatInt', parseInt(hsel.value, 10)));
        row.appendChild(hsel);
      }
      menuRows[key] = row;
      sec.appendChild(row);
    }
    const note = document.createElement('div');
    note.className = 'ind-note';
    note.textContent = 'On-chart flow layers work on crypto (real Binance tape + depth) and gold & forex (real OANDA book + price tape) — each market uses its own exchange\u2019s feed only. The flow panel button lives in Tools → Actions.';
    sec.appendChild(note);
    menu.appendChild(sec);
  }
  document.addEventListener('indmenu-rendered', () => { buildMenuSection(); requestUpdate(); });
  // the event may have fired before this module loaded — also build on
  // the first indicators-menu open and at boot
  const indBtn = document.getElementById('ind-btn');
  if (indBtn) indBtn.addEventListener('click', () => buildMenuSection(), true);

  // ------------------------------------------------------------------
  // Settings panel sync (ui.js calls these through C.flowui)
  // ------------------------------------------------------------------
  function syncSettingsPanel() { /* ui.js reads state() on open — nothing cached to push */ }

  // ------------------------------------------------------------------
  // Bus wiring — engine events → redraw + live heads
  // ------------------------------------------------------------------
  C.on('flow-event', () => {
    requestUpdate();
    const dotEl = document.getElementById('fp-ev-dot');
    if (dotEl && fpTab !== 'events') dotEl.hidden = false;
  });
  C.on('flow-trade', () => { if (panelOpen && fpTab === 'tape') renderTape(); });
  C.on('flow-depth', () => { accumulateHeat(); if (panelOpen && fpTab === 'dom') renderDom(); requestUpdate(); });
  C.on('flow-stats', () => { renderHud(); });
  C.on('flow-state', () => { refreshHead(); requestUpdate(); });
  C.on('flow-backfill', () => { refreshHead(); });
  C.on('symbol-changed', () => { heatMem.clear(); refreshHead(); requestUpdate(); if (panelOpen) setFpTab(fpTab); });
  C.on('tf-changed', () => requestUpdate());
  C.on('palette-changed', () => requestUpdate());

  // ------------------------------------------------------------------
  // Tools window Actions button — injected next to Paper/Replay (no
  // HTML edit needed: the button is created here and appended, so all
  // 10 chart pages pick it up)
  // ------------------------------------------------------------------
  const flowBtn = document.createElement('button');
  flowBtn.type = 'button';
  flowBtn.className = 'tw-act';
  flowBtn.id = 'flow-btn';
  flowBtn.title = 'Deep flow — tape, DOM ladder, heatmap and detectors';
  flowBtn.setAttribute('aria-pressed', 'false');
  flowBtn.innerHTML =
    '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 13c2.5 0 2.8-6 5.2-6S10.8 15 13 15s2.6-9 5-9 2.5 5 3 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M3 19h18" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".45"/></svg>' +
    '<span>Flow</span>';
  flowBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePanel(!panelOpen);
    flowBtn.setAttribute('aria-pressed', String(panelOpen));
  });
  const actionsHost = document.querySelector('#tools-window .tw-actions');
  if (actionsHost) actionsHost.insertBefore(flowBtn, actionsHost.querySelector('#shot-btn'));

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------
  function boot() {
    attach();
    buildMenuSection();
    recomputeWanted();
  }
  // the price series is created asynchronously — retry until it exists
  let bootTries = 0;
  const bootTimer = setInterval(() => {
    boot();
    if (attachedTo || ++bootTries > 40) clearInterval(bootTimer);
  }, 300);
  C.on('charttype-changed', () => { attachedTo = null; bootTries = 0; boot(); });

  C.flowui = {
    togglePanel: togglePanel,
    open() { togglePanel(true); },
    isOpen() { return panelOpen; },
    state() { return Object.assign({}, S); },
    set: set,
    redraw: requestUpdate,
  };
})();
