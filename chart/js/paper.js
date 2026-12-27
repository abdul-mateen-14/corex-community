/* =========================================================================
 * COREX Terminal — paper.js
 * Paper trading: simulated market orders on live prices — and, together
 * with bar replay, a BACKTESTER: while a replay runs, orders fill at the
 * replay bar's close and P&L advances bar by bar; exiting the replay
 * settles any open backtest positions at the last replay bar and shows
 * the session summary. Everything lives in localStorage (no backend).
 *
 * Account model (one ledger for live + replay):
 *   balance = free cash.  open  -> balance -= margin (notional / leverage)
 *   close -> balance += margin + pnl   (pnl floors at -margin: liquidation)
 *   equity = balance + Σ(margin + unrealized pnl)
 * Liquidation is the simple maintenance-free approximation used by most
 * simulators: long exits at entry·(1 − 1/lev), short at entry·(1 + 1/lev).
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  const STORE_KEY = 'corex_paper_v1';
  const START_BALANCE = 10000;
  const HISTORY_MAX = 60;
  // alert-style red/green for SL/TP chart lines (per edition)
  const CLR = { sl: '#e2564a', tp: '#089981', entry: '#8a939e' };
  const LEVS = [1, 5, 10, 20];

  const paperBtn = document.getElementById('paper-btn');
  const area = document.getElementById('chart-area');
  if (!paperBtn || !area) return; // embed page etc.

  // ------------------------------------------------------------------
  // Account state
  // ------------------------------------------------------------------
  let state = load();
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (s && typeof s === 'object' && Array.isArray(s.positions) && Array.isArray(s.history)) {
        return { balance: Number(s.balance) || START_BALANCE, positions: s.positions, history: s.history,
          pendings: Array.isArray(s.pendings) ? s.pendings : [], eq: Array.isArray(s.eq) ? s.eq : [], seq: s.seq || 0 };
      }
    } catch (e) { /* fresh account */ }
    return { balance: START_BALANCE, positions: [], history: [], pendings: [], eq: [], seq: 0 };
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* quota */ }
  }
  const uid = () => (++state.seq).toString(36) + Date.now().toString(36).slice(-4);

  // ------------------------------------------------------------------
  // Replay (backtest) session context
  //   rp = { symbolId, tf, idx, lastBar, opened, pnl, start } | null
  // Tracked on every replay bar advance; the session ends when replay.js
  // emits 'replay-ending' or the chart leaves replay silently (symbol /
  // timeframe switch) — open backtest positions settle at the last bar.
  // ------------------------------------------------------------------
  let rp = null;
  const R = () => (C.chartApi && C.chartApi.replay) || null;

  // ------------------------------------------------------------------
  // Pending orders — limit / stop with OCO brackets (Task 51/52).
  // Margin is RESERVED at placement (honest free balance), refunded on
  // cancel; the fill turns the reservation into a position. Fills run
  // on live quotes AND on replay bar closes (backtesting).
  // ------------------------------------------------------------------
  function placePending(side, kind, qty, lev, price, sl, tp) {
    const symId = C.state.symbolId;
    const sym = C.getSymbol(symId);
    if (!sym) return { ok: false, error: 'No instrument' };
    const replaying = !!(R() && R().active());
    qty = Number(qty);
    if (!Number.isFinite(qty) || qty <= 0) return { ok: false, error: 'Enter a quantity' };
    lev = LEVS.indexOf(Number(lev)) !== -1 ? Number(lev) : 1;
    price = Number(price);
    if (!Number.isFinite(price) || price <= 0) return { ok: false, error: 'Enter a trigger price' };
    const cur = currentPrice(symId);
    if (!Number.isFinite(cur)) return { ok: false, error: 'No price yet — try again in a second' };
    if (kind === 'limit') {
      if (side === 'long' && price >= cur) return { ok: false, error: 'Buy limit must sit BELOW the price (it would fill now — use Market)' };
      if (side === 'short' && price <= cur) return { ok: false, error: 'Sell limit must sit ABOVE the price (it would fill now — use Market)' };
    } else {
      if (side === 'long' && price <= cur) return { ok: false, error: 'Buy stop must sit ABOVE the price' };
      if (side === 'short' && price >= cur) return { ok: false, error: 'Sell stop must sit BELOW the price' };
    }
    if (Number.isFinite(sl) && Number.isFinite(tp)) {
      if (side === 'long' && !(sl < price && tp > price)) return { ok: false, error: 'Long bracket needs SL below and TP above the trigger' };
      if (side === 'short' && !(tp < price && sl > price)) return { ok: false, error: 'Short bracket needs TP below and SL above the trigger' };
    } else {
      sl = Number.isFinite(sl) ? sl : null;
      tp = Number.isFinite(tp) ? tp : null;
      if (sl !== null && ((side === 'long' && sl >= price) || (side === 'short' && sl <= price))) return { ok: false, error: 'SL is on the wrong side of the trigger' };
      if (tp !== null && ((side === 'long' && tp <= price) || (side === 'short' && tp >= price))) return { ok: false, error: 'TP is on the wrong side of the trigger' };
    }
    const margin = (qty * price) / lev;
    if (margin > state.balance + 1e-9) return { ok: false, error: 'Not enough paper balance (margin ' + fmtMoney(margin) + ')' };
    const pend = {
      id: uid(), symbol: symId, side: side, kind: kind === 'stop' ? 'stop' : 'limit',
      qty: qty, lev: lev, price: price, sl: sl, tp: tp,
      time: replaying ? (rp && rp.lastBar ? rp.lastBar.time : Math.floor(Date.now() / 1000)) : Math.floor(Date.now() / 1000),
      margin: margin, mode: replaying ? 'replay' : 'live',
    };
    state.balance -= margin;               // reserve
    state.pendings.push(pend);
    save();
    render();
    drawLines();
    return { ok: true, pend: pend };
  }

  function cancelPending(id) {
    const i = state.pendings.findIndex((p) => p.id === id);
    if (i === -1) return false;
    const p = state.pendings[i];
    state.balance += p.margin;             // refund the reservation
    state.pendings.splice(i, 1);
    save();
    render();
    drawLines();
    return true;
  }

  function fillPending(pend, price) {
    const i = state.pendings.indexOf(pend);
    if (i === -1) return;
    state.pendings.splice(i, 1);
    const pos = {
      id: uid(), symbol: pend.symbol, side: pend.side, qty: pend.qty,
      entry: price, time: Math.floor(Date.now() / 1000),
      lev: pend.lev, margin: pend.margin, sl: pend.sl, tp: pend.tp, mode: pend.mode,
    };
    state.positions.push(pos);             // margin stays reserved in the position
    if (pend.mode === 'replay' && rp) rp.opened++;
    toast('Pending ' + pend.kind.toUpperCase() + ' filled — ' + pend.side.toUpperCase() + ' ' + pend.qty + ' ' + pend.symbol + ' @ ' + fmtPx(price));
    save();
    render();
    drawLines();
  }

  /** live quote → pending trigger check */
  function evalPendingLive(pend, price) {
    if (pend.kind === 'limit') return pend.side === 'long' ? price <= pend.price : price >= pend.price;
    return pend.side === 'long' ? price >= pend.price : price <= pend.price;
  }
  /** closed replay bar → pending trigger check (fill at the trigger) */
  function evalPendingBar(pend, bar) {
    if (pend.kind === 'limit') return pend.side === 'long' ? bar.low <= pend.price : bar.high >= pend.price;
    return pend.side === 'long' ? bar.high >= pend.price : bar.low <= pend.price;
  }

  function pnlOf(pos, price) {
    if (!Number.isFinite(price)) return 0;
    const d = pos.side === 'long' ? (price - pos.entry) : (pos.entry - price);
    return d * pos.qty;
  }
  function liqPrice(pos) {
    return pos.side === 'long' ? pos.entry * (1 - 1 / pos.lev) : pos.entry * (1 + 1 / pos.lev);
  }

  function openPosition(side, qty, lev, sl, tp) {
    const symId = C.state.symbolId;
    const sym = C.getSymbol(symId);
    if (!sym) return { ok: false, error: 'No instrument' };
    const replaying = !!(R() && R().active());
    const price = currentPrice(symId);
    if (!Number.isFinite(price)) return { ok: false, error: 'No price yet — try again in a second' };
    qty = Number(qty);
    if (!Number.isFinite(qty) || qty <= 0) return { ok: false, error: 'Enter a quantity' };
    lev = LEVS.indexOf(Number(lev)) !== -1 ? Number(lev) : 1;
    const margin = (qty * price) / lev;
    if (margin > state.balance + 1e-9) return { ok: false, error: 'Not enough paper balance (margin ' + fmtMoney(margin) + ')' };
    if (Number.isFinite(sl) && Number.isFinite(tp)) {
      if (side === 'long' && !(sl < price && tp > price)) return { ok: false, error: 'Long needs SL below and TP above the price' };
      if (side === 'short' && !(tp < price && sl > price)) return { ok: false, error: 'Short needs TP below and SL above the price' };
    } else {
      sl = Number.isFinite(sl) ? sl : null;
      tp = Number.isFinite(tp) ? tp : null;
      if (sl !== null && ((side === 'long' && sl >= price) || (side === 'short' && sl <= price))) return { ok: false, error: 'SL is on the wrong side of the price' };
      if (tp !== null && ((side === 'long' && tp <= price) || (side === 'short' && tp >= price))) return { ok: false, error: 'TP is on the wrong side of the price' };
    }
    const pos = {
      id: uid(), symbol: symId, side: side, qty: qty, entry: price,
      time: replaying ? (rp && rp.lastBar ? rp.lastBar.time : Math.floor(Date.now() / 1000)) : Math.floor(Date.now() / 1000),
      lev: lev, margin: margin, sl: sl, tp: tp,
      mode: replaying ? 'replay' : 'live',
    };
    state.balance -= margin;
    state.positions.push(pos);
    if (replaying && rp) { rp.opened++; rp.pnl += 0; }
    save();
    render();
    drawLines();
    return { ok: true, pos: pos, price: price };
  }

  function closePosition(pos, price, reason) {
    const i = state.positions.indexOf(pos);
    if (i === -1) return;
    if (!Number.isFinite(price)) price = pos.entry;
    let pnl = pnlOf(pos, price);
    if (reason === 'liq') pnl = -pos.margin;      // wiped out to the margin
    pnl = Math.max(pnl, -pos.margin);             // never lose more than the margin
    state.balance += pos.margin + pnl;
    state.positions.splice(i, 1);
    state.history.unshift({
      id: pos.id, symbol: pos.symbol, side: pos.side, qty: pos.qty, lev: pos.lev,
      entry: pos.entry, exit: price, time: pos.time, exitTime: Math.floor(Date.now() / 1000),
      pnl: pnl, reason: reason || 'manual', mode: pos.mode,
    });
    if (state.history.length > HISTORY_MAX) state.history.length = HISTORY_MAX;
    save();
    render();
    drawLines();
  }

  /** SL / TP / liquidation check for one position against a live quote. */
  function evalLive(pos, price) {
    if (pos.side === 'long') {
      if (Number.isFinite(liqPrice(pos)) && price <= liqPrice(pos)) return 'liq';
      if (pos.sl !== null && price <= pos.sl) return 'sl';
      if (pos.tp !== null && price >= pos.tp) return 'tp';
    } else {
      if (price >= liqPrice(pos)) return 'liq';
      if (pos.sl !== null && price >= pos.sl) return 'sl';
      if (pos.tp !== null && price <= pos.tp) return 'tp';
    }
    return null;
  }

  /** SL / TP / liquidation against a closed replay bar (conservative:
   *  when SL and TP both fall inside the bar, SL wins). */
  function evalBar(pos, bar) {
    if (pos.side === 'long') {
      if (bar.low <= liqPrice(pos)) return 'liq';
      if (pos.sl !== null && bar.low <= pos.sl) return 'sl';
      if (pos.tp !== null && bar.high >= pos.tp) return 'tp';
    } else {
      if (bar.high >= liqPrice(pos)) return 'liq';
      if (pos.sl !== null && bar.high >= pos.sl) return 'sl';
      if (pos.tp !== null && bar.low <= pos.tp) return 'tp';
    }
    return null;
  }

  function currentPrice(symId) {
    const r = R();
    if (r && r.active() && rp && rp.symbolId === symId && rp.lastBar) return rp.lastBar.close;
    const q = C.state.quotes[symId];
    return q && Number.isFinite(q.price) ? q.price : NaN;
  }

  // ------------------------------------------------------------------
  // Bus wiring — quotes drive live positions; replay bar advances drive
  // backtest positions ('chart-bars-updated' fires on every replay step).
  // ------------------------------------------------------------------
  C.on('quote', (q) => {
    if (!q || !Number.isFinite(q.price)) return;
    let dirty = false;
    for (const pend of state.pendings.slice()) {
      if (pend.symbol !== q.id) continue;
      if (pend.mode === 'replay') {
        if (!rp) cancelPending(pend.id);   // orphaned backtest order
        continue;
      }
      if (evalPendingLive(pend, q.price)) { fillPending(pend, pend.price); dirty = true; }
    }
    for (const pos of state.positions.slice()) {
      if (pos.symbol !== q.id) continue;
      if (pos.mode === 'replay') {
        // orphaned backtest position (page reloaded mid-replay): settle at
        // the first live quote we see for the symbol
        if (!rp) closePosition(pos, q.price, 'replay-end');
        continue;
      }
      const why = evalLive(pos, q.price);
      if (why) { closePosition(pos, why === 'liq' ? liqPrice(pos) : (why === 'sl' ? pos.sl : pos.tp), why); dirty = true; }
    }
    if (dirty) toastPositions();
    if (q.id === C.state.symbolId) updateQuoteButtons();
    updatePnl();
  });

  C.on('chart-bars-updated', () => {
    const r = R();
    if (!r) return;
    if (r.active()) {
      // During a replay step the event fires BEFORE chart.js updates
      // replay.idx, so R.info() lags one bar — the freshly applied series
      // (C.chartApi.bars) is the source of truth for position + bar.
      const ab = C.chartApi.bars;
      const lastBar = ab && ab.length ? ab[ab.length - 1] : null;
      if (!lastBar) return;
      if (!rp) {
        rp = { symbolId: C.state.symbolId, tf: C.state.tf, idx: ab.length - 1, lastBar: lastBar, opened: 0, pnl: 0, start: Date.now() };
      } else {
        const fwd = (ab.length - 1) > rp.idx;
        rp.idx = ab.length - 1;
        rp.lastBar = lastBar;
        if (fwd && rp.symbolId === C.state.symbolId) {
          let closed = 0;
          for (const pend of state.pendings.slice()) {
            if (pend.mode !== 'replay' || pend.symbol !== rp.symbolId) continue;
            if (evalPendingBar(pend, lastBar)) fillPending(pend, pend.price);
          }
          for (const pos of state.positions.slice()) {
            if (pos.mode !== 'replay' || pos.symbol !== rp.symbolId) continue;
            const why = evalBar(pos, lastBar);
            if (why) {
              const px = why === 'liq' ? liqPrice(pos) : (why === 'sl' ? pos.sl : pos.tp);
              closePosition(pos, px, why);
              rp.pnl += pnlOf({ side: pos.side, entry: pos.entry, qty: pos.qty }, px);
              closed++;
            }
          }
          if (closed) toastPositions();
        }
      }
      render();
    } else if (rp) {
      settleReplayEnd(rp.lastBar);
    }
  });

  /** replay.js emits this on the explicit exit path (× button / Esc). */
  C.on('replay-ending', (info) => {
    if (!rp) return;
    settleReplayEnd(info && info.bar ? info.bar : rp.lastBar);
  });

  // replay dropped silently (symbol / timeframe switch mid-replay)
  ['symbol-changed', 'tf-changed', 'chart-reset'].forEach((ev) => {
    C.on(ev, () => { if (rp) settleReplayEnd(rp.lastBar); render(); });
  });

  function settleReplayEnd(lastBar) {
    const open = state.positions.filter((p) => p.mode === 'replay' && p.symbol === rp.symbolId);
    const exit = lastBar && Number.isFinite(lastBar.close) ? lastBar.close : null;
    for (const pos of open) closePosition(pos, exit, 'replay-end');
    const trades = rp.opened;
    // session P&L = backtest (replay-mode) trades settled during this session
    const sum = state.history.filter((h) => h.mode === 'replay' && h.exitTime * 1000 >= rp.start - 5000)
      .reduce((acc, h) => acc + h.pnl, 0);
    toast('Backtest session ended — ' + trades + ' order' + (trades === 1 ? '' : 's') +
      ', session P&L ' + (sum >= 0 ? '+' : '−') + '$' + fmtMoney(Math.abs(sum)) +
      (open.length ? ' · open positions settled at the last replay bar' : ''));
    rp = null;
    render();
  }

  function toastPositions() {
    const o = state.positions.length;
    toast('Paper position closed — ' + o + ' open now');
  }

  // ------------------------------------------------------------------
  // Chart position lines (reuses chart.js's setPositionLines API — the
  // same plumbing the live MT5 trade panel feeds)
  // ------------------------------------------------------------------
  function drawLines() {
    if (!C.chartApi || !C.chartApi.setPositionLines) return;
    const symId = C.state.symbolId;
    const list = [];
    for (const pos of state.positions) {
      if (pos.symbol !== symId) continue;
      list.push({ price: pos.entry, color: CLR.entry, width: 1, style: 0, axis: true, title: (pos.side === 'long' ? 'LONG' : 'SHORT') + ' ' + pos.qty + (pos.mode === 'replay' ? ' · RP' : '') });
      if (pos.sl !== null) list.push({ price: pos.sl, color: CLR.sl, width: 1, style: 2, axis: false, title: 'SL' });
      if (pos.tp !== null) list.push({ price: pos.tp, color: CLR.tp, width: 1, style: 2, axis: false, title: 'TP' });
    }
    for (const pend of state.pendings) {
      if (pend.symbol !== symId) continue;
      list.push({ price: pend.price, color: CLR.entry, width: 1, style: 2, axis: true, title: (pend.kind === 'limit' ? 'LMT' : 'STP') + ' ' + (pend.side === 'long' ? 'BUY' : 'SELL') + ' ' + pend.qty });
      if (pend.sl !== null) list.push({ price: pend.sl, color: CLR.sl, width: 1, style: 2, axis: false, title: 'SL' });
      if (pend.tp !== null) list.push({ price: pend.tp, color: CLR.tp, width: 1, style: 2, axis: false, title: 'TP' });
    }
    C.chartApi.setPositionLines(list);
  }
  C.on('symbol-changed', drawLines);
  C.on('charttype-changed', () => setTimeout(drawLines, 0));

  // ------------------------------------------------------------------
  // Panel UI — 2.0: tabs (Trade / Positions), stat cards, quick-size
  // chips (% of free balance as margin at the selected leverage) and
  // live prices inside the SELL / BUY buttons. Mobile becomes a bottom
  // sheet, desktop docks right (style.css "PANELS 2.0").
  // ------------------------------------------------------------------
  const panel = document.createElement('div');
  panel.id = 'paper-panel';
  panel.hidden = true;
  panel.innerHTML =
    '<div class="pp-head">Paper trading <span class="pp-badge">SIM</span>' +
    '<span class="pp-badge rp" id="pp-rp-badge" hidden>REPLAY</span>' +
    '<button type="button" class="pp-close" id="pp-close" title="Close">×</button></div>' +
    '<div class="pp-tabs" role="tablist" aria-label="Paper trading sections">' +
    '<button type="button" class="pp-tab on" id="pp-tab-trade" role="tab" aria-selected="true">Trade</button>' +
    '<button type="button" class="pp-tab" id="pp-tab-pos" role="tab" aria-selected="false">Positions' +
    '<span class="pp-tab-dot" id="pp-pos-dot" hidden></span></button>' +
    '<button type="button" class="pp-tab" id="pp-tab-jrn" role="tab" aria-selected="false">Journal</button>' +
    '</div>' +
    '<div class="pp-view" id="pp-view-trade">' +
    '<div class="pp-acct">' +
    '<span class="pp-stat">Balance<b id="pp-balance"></b></span>' +
    '<span class="pp-stat">Equity<b id="pp-equity"></b></span>' +
    '<span class="pp-stat">Open P&L<b id="pp-openpnl"></b></span>' +
    '</div>' +
    '<div class="pp-row2">' +
    '<span class="pp-symchip" id="pp-sym">—</span>' +
    '<select id="pp-lev" title="Leverage — margin = notional / leverage">' + LEVS.map((l) => `<option value="${l}">${l}x</option>`).join('') + '</select>' +
    '</div>' +
    '<div class="pp-oseg" id="pp-oseg" role="radiogroup" aria-label="Order type">' +
    '<button type="button" class="on" data-kind="market" role="radio" aria-checked="true" title="Fill now at the live price">Market</button>' +
    '<button type="button" data-kind="limit" role="radio" aria-checked="false" title="Rest until the price reaches the trigger — buy below, sell above">Limit</button>' +
    '<button type="button" data-kind="stop" role="radio" aria-checked="false" title="Trigger when the price crosses — buy above, sell below">Stop</button>' +
    '</div>' +
    '<input id="pp-price" class="pp-price" type="number" step="any" inputmode="decimal" min="0" placeholder="Trigger price (Limit / Stop)" hidden />' +
    '<input id="pp-qty" class="pp-qty" type="number" step="any" inputmode="decimal" min="0" placeholder="Quantity (base units)" />' +
    '<div class="pp-chips" id="pp-chips" title="Order size from free balance at the selected leverage">' +
    '<button type="button" class="pp-chip" data-pct="25">25%</button>' +
    '<button type="button" class="pp-chip" data-pct="50">50%</button>' +
    '<button type="button" class="pp-chip" data-pct="75">75%</button>' +
    '<button type="button" class="pp-chip" data-pct="Max">Max</button>' +
    '</div>' +
    '<div class="pp-form">' +
    '<input id="pp-sl" type="number" step="any" inputmode="decimal" placeholder="Stop loss (optional)" />' +
    '<input id="pp-tp" type="number" step="any" inputmode="decimal" placeholder="Take profit (optional)" />' +
    '</div>' +
    '<p class="pp-note">Market fills at the live price (or the replay bar close while replay runs). Limit &amp; stop rest with reserved margin and fire on the trigger — SL/TP ride along as an OCO bracket.</p>' +
    '<div class="pp-btns">' +
    '<button type="button" class="pp-sell" id="pp-sell">SELL<span class="pp-bp" id="pp-sell-px">—</span></button>' +
    '<button type="button" class="pp-buy" id="pp-buy">BUY<span class="pp-bp" id="pp-buy-px">—</span></button>' +
    '</div>' +
    '</div>' +
    '<div class="pp-view" id="pp-view-pos" hidden>' +
    '<div class="pp-sec">Pending orders</div>' +
    '<div class="pp-pend" id="pp-pendings"></div>' +
    '<div class="pp-sec">Open positions</div>' +
    '<div class="pp-pos" id="pp-positions"></div>' +
    '<div class="pp-sec">History</div>' +
    '<div class="pp-hist" id="pp-history"></div>' +
    '<div class="pp-foot"><button type="button" class="btn-ghost" id="pp-reset">Reset account</button>' +
    '<span class="pp-note2">Simulated — no real orders</span></div>' +
    '</div>' +
    '<div class="pp-view" id="pp-view-jrn" hidden>' +
    '<div class="pp-stats" id="pp-stats"></div>' +
    '<div class="pp-sec">Equity curve</div>' +
    '<canvas id="pp-eqcanvas" class="pp-eqcanvas" width="560" height="120"></canvas>' +
    '<div class="pp-sec">Trade journal</div>' +
    '<div class="pp-journal" id="pp-journal"></div>' +
    '<div class="pp-foot"><button type="button" class="btn-ghost" id="pp-csv">Export CSV</button>' +
    '<span class="pp-note2">Full journal — every closed trade</span></div>' +
    '</div>';
  area.appendChild(panel);

  const qs = (sel) => panel.querySelector(sel);
  // v52.5 — rows render state that can arrive from an imported backup file:
  // every interpolated symbol/side goes through this escape.
  const escP = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const qtyIn = qs('#pp-qty'), slIn = qs('#pp-sl'), tpIn = qs('#pp-tp'), levSel = qs('#pp-lev');

  // ---- tabs ----
  let ppTab = 'trade';
  function setTab(tab) {
    ppTab = tab;
    qs('#pp-view-trade').hidden = tab !== 'trade';
    qs('#pp-view-pos').hidden = tab !== 'pos';
    qs('#pp-view-jrn').hidden = tab !== 'jrn';
    qs('#pp-tab-trade').classList.toggle('on', tab === 'trade');
    qs('#pp-tab-pos').classList.toggle('on', tab === 'pos');
    qs('#pp-tab-jrn').classList.toggle('on', tab === 'jrn');
    qs('#pp-tab-trade').setAttribute('aria-selected', String(tab === 'trade'));
    qs('#pp-tab-pos').setAttribute('aria-selected', String(tab === 'pos'));
    qs('#pp-tab-jrn').setAttribute('aria-selected', String(tab === 'jrn'));
    if (tab === 'jrn') renderJournal();
  }
  qs('#pp-tab-trade').addEventListener('click', () => setTab('trade'));
  qs('#pp-tab-pos').addEventListener('click', () => setTab('pos'));
  qs('#pp-tab-jrn').addEventListener('click', () => setTab('jrn'));

  // ---- order type segment (Market / Limit / Stop) ----
  let orderKind = 'market';
  qs('#pp-oseg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-kind]');
    if (!b) return;
    orderKind = b.dataset.kind;
    qs('#pp-oseg').querySelectorAll('button').forEach((x) => {
      const on = x === b;
      x.classList.toggle('on', on);
      x.setAttribute('aria-checked', String(on));
    });
    qs('#pp-price').hidden = orderKind === 'market';
    if (orderKind !== 'market' && !Number.isFinite(parseFloat(qs('#pp-price').value))) {
      const p = currentPrice(C.state.symbolId);
      if (Number.isFinite(p)) qs('#pp-price').value = String(Number(p.toPrecision(8)));
    }
  });

  // ---- quick size: % of FREE BALANCE as margin at the selected leverage,
  // floored to a sane step so the order can never exceed the balance ----
  function quickQty(pct) {
    const price = currentPrice(C.state.symbolId);
    if (!Number.isFinite(price) || price <= 0) return NaN;
    const lev = LEVS.indexOf(parseInt(levSel.value, 10)) !== -1 ? parseInt(levSel.value, 10) : 1;
    const margin = state.balance * (pct === 'Max' ? 100 : Number(pct)) / 100;
    let q = (margin * lev) / price;
    const step = price >= 500 ? 0.01 : price >= 5 ? 0.1 : price >= 0.1 ? 1 : Math.pow(10, Math.floor(Math.log10(price)) - 2);
    q = Math.floor(q / step) * step;
    return Number(q.toFixed(8));
  }
  qs('#pp-chips').addEventListener('click', (e) => {
    const b = e.target.closest('.pp-chip');
    if (!b) return;
    const q = quickQty(b.dataset.pct);
    if (!Number.isFinite(q) || q <= 0) { toast('No live price yet — try again in a second'); return; }
    qtyIn.value = String(q);
  });

  // ---- live price on the SELL / BUY buttons ----
  function updateQuoteButtons() {
    const price = currentPrice(C.state.symbolId);
    const sym = C.getSymbol(C.state.symbolId);
    const txt = Number.isFinite(price) ? C.fmtPrice(price, sym ? sym.precision : 2) : '—';
    qs('#pp-sell-px').textContent = txt;
    qs('#pp-buy-px').textContent = txt;
  }

  function fmtMoney(n) {
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtPx(n) {
    const sym = C.getSymbol(C.state.symbolId);
    const p = sym ? sym.precision : 2;
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: p, maximumFractionDigits: p });
  }

  function unrealized(pos) {
    return pnlOf(pos, currentPrice(pos.symbol));
  }

  function updateAccount() {
    let marginSum = 0, pnlSum = 0;
    for (const pos of state.positions) {
      marginSum += pos.margin;
      pnlSum += unrealized(pos);
    }
    qs('#pp-balance').textContent = '$' + fmtMoney(state.balance);
    qs('#pp-equity').textContent = '$' + fmtMoney(state.balance + marginSum + pnlSum);
    const op = qs('#pp-openpnl');
    op.textContent = (pnlSum >= 0 ? '+' : '−') + '$' + fmtMoney(Math.abs(pnlSum));
    op.className = pnlSum >= 0 ? 'up' : 'down';
    op.style.color = pnlSum >= 0 ? 'var(--up)' : 'var(--down)';
    qs('#pp-rp-badge').hidden = !rp;
  }

  function render() {
    updateAccount();
    trackEquity();
    // Tools window Actions dot + Positions tab dot — signal open positions
    const pdot = document.getElementById('paper-dot');
    if (pdot) pdot.hidden = !state.positions.length;
    const tdot = qs('#pp-pos-dot');
    if (tdot) tdot.hidden = !state.positions.length;
    qs('#pp-sym').textContent = C.state.symbolId;
    updateQuoteButtons();
    // ---- pending orders ----
    const penbox = qs('#pp-pendings');
    if (!state.pendings.length) {
      penbox.innerHTML = '<div class="pp-empty">No pending orders.</div>';
    } else {
      penbox.innerHTML = '';
      for (const pend of state.pendings.slice().reverse()) {
        const row = document.createElement('div');
        row.className = 'pp-row';
        row.innerHTML =
          // v52.5 — paper state can arrive from an imported backup file:
          // symbol/side are escaped before hitting innerHTML.
          `<span class="pp-sym">${escP(pend.symbol)}</span>` +
          `<span class="pp-side ${escP(pend.side)}">${pend.kind === 'limit' ? 'LMT' : 'STP'} ${pend.side === 'long' ? 'BUY' : 'SELL'}</span>` +
          `<span class="pp-tag">${pend.qty} @ ${fmtPx(pend.price)} · ${pend.lev}x${pend.mode === 'replay' ? ' · RP' : ''}</span>` +
          `<span class="pp-pnl">margin $${fmtMoney(pend.margin)}</span>` +
          `<button type="button" class="pp-x" title="Cancel order">×</button>`;
        row.querySelector('.pp-x').addEventListener('click', () => {
          cancelPending(pend.id);
          toast('Pending order cancelled — margin refunded');
        });
        penbox.appendChild(row);
      }
    }
    // ---- positions ----
    const pbox = qs('#pp-positions');
    if (!state.positions.length) {
      pbox.innerHTML = '<div class="pp-empty">No open positions.</div>';
    } else {
      pbox.innerHTML = '';
      for (const pos of state.positions.slice().reverse()) {
        const pnl = unrealized(pos);
        const pct = pos.margin ? (pnl / pos.margin) * 100 : 0;
        const row = document.createElement('div');
        row.className = 'pp-row';
        row.innerHTML =
          `<span class="pp-sym">${escP(pos.symbol)}</span>` +
          `<span class="pp-side ${escP(pos.side)}">${pos.side.toUpperCase()}</span>` +
          `<span class="pp-tag">${pos.qty} @ ${fmtPx(pos.entry)} · ${pos.lev}x${pos.mode === 'replay' ? ' · RP' : ''}</span>` +
          `<span class="pp-pnl ${pnl >= 0 ? 'up' : 'down'}">${pnl >= 0 ? '+' : '−'}$${fmtMoney(Math.abs(pnl))} (${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%)</span>` +
          `<button type="button" class="pp-x" title="Close at market">×</button>`;
        row.querySelector('.pp-x').addEventListener('click', () => {
          closePosition(pos, currentPrice(pos.symbol), 'manual');
          toast('Paper position closed');
        });
        pbox.appendChild(row);
      }
    }
    // ---- history ----
    const hbox = qs('#pp-history');
    if (!state.history.length) {
      hbox.innerHTML = '<div class="pp-empty">No closed trades yet.</div>';
    } else {
      hbox.innerHTML = '';
      for (const h of state.history.slice(0, 12)) {
        const row = document.createElement('div');
        row.className = 'pp-row';
        const why = { manual: '', sl: 'SL', tp: 'TP', liq: 'LIQ', 'replay-end': 'replay end' }[h.reason] || h.reason;
        row.innerHTML =
          `<span class="pp-sym">${escP(h.symbol)}</span>` +
          `<span class="pp-side ${escP(h.side)}">${h.side.toUpperCase()}</span>` +
          `<span class="pp-why">${why}${h.mode === 'replay' ? ' · RP' : ''}</span>` +
          `<span class="pp-pnl ${h.pnl >= 0 ? 'up' : 'down'}">${h.pnl >= 0 ? '+' : '−'}$${fmtMoney(Math.abs(h.pnl))}</span>`;
        hbox.appendChild(row);
      }
    }
  }

  // live P&L refresh — cheap text updates on quote events (throttled)
  let lastPnlUpd = 0;
  function updatePnl() {
    const now = Date.now();
    if (now - lastPnlUpd < 1000 || panel.hidden) return;
    lastPnlUpd = now;
    updateAccount();
  }

  // ------------------------------------------------------------------
  // Journal — equity history, stat cards, equity curve, full trade log,
  // CSV export (Task 51/52)
  // ------------------------------------------------------------------
  let lastEqPush = 0;
  function trackEquity() {
    const now = Date.now();
    if (now - lastEqPush < 15000) return;       // one sample / 15 s
    lastEqPush = now;
    let marginSum = 0, pnlSum = 0;
    for (const pos of state.positions) { marginSum += pos.margin; pnlSum += unrealized(pos); }
    let pendSum = 0;
    for (const p of state.pendings) pendSum += p.margin;
    state.eq.push({ t: now, v: Number((state.balance + marginSum + pnlSum + pendSum).toFixed(2)) });
    if (state.eq.length > 600) state.eq.splice(0, state.eq.length - 600);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* quota */ }
  }

  function journalStats() {
    const h = state.history;
    const n = h.length;
    const wins = h.filter((x) => x.pnl > 0);
    const losses = h.filter((x) => x.pnl <= 0);
    const grossWin = wins.reduce((a, x) => a + x.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((a, x) => a + x.pnl, 0));
    return {
      trades: n,
      winRate: n ? (wins.length / n) * 100 : 0,
      best: n ? Math.max.apply(null, h.map((x) => x.pnl)) : 0,
      worst: n ? Math.min.apply(null, h.map((x) => x.pnl)) : 0,
      avgWin: wins.length ? grossWin / wins.length : 0,
      avgLoss: losses.length ? grossLoss / losses.length : 0,
      pf: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
      net: h.reduce((a, x) => a + x.pnl, 0),
    };
  }

  function renderJournal() {
    const st = journalStats();
    const cards = [
      ['Trades', String(st.trades), ''],
      ['Win rate', st.trades ? st.winRate.toFixed(1) + '%' : '—', st.winRate >= 50 ? 'up' : 'down'],
      ['Net P&L', (st.net >= 0 ? '+' : '−') + '$' + fmtMoney(Math.abs(st.net)), st.net >= 0 ? 'up' : 'down'],
      ['Profit factor', st.trades ? (st.pf === Infinity ? '∞' : st.pf.toFixed(2)) : '—', st.pf >= 1 ? 'up' : 'down'],
      ['Avg win', st.trades ? '+$' + fmtMoney(st.avgWin) : '—', 'up'],
      ['Avg loss', st.trades ? '−$' + fmtMoney(st.avgLoss) : '—', 'down'],
      ['Best', st.trades ? (st.best >= 0 ? '+' : '−') + '$' + fmtMoney(Math.abs(st.best)) : '—', st.best >= 0 ? 'up' : 'down'],
      ['Worst', st.trades ? (st.worst >= 0 ? '+' : '−') + '$' + fmtMoney(Math.abs(st.worst)) : '—', st.worst >= 0 ? 'up' : 'down'],
    ];
    qs('#pp-stats').innerHTML = cards.map((c) =>
      '<span class="pp-stat-card"><i>' + c[0] + '</i><b class="' + c[2] + '">' + c[1] + '</b></span>').join('');
    drawEquity();
    const jbox = qs('#pp-journal');
    if (!state.history.length) {
      jbox.innerHTML = '<div class="pp-empty">No closed trades yet — the journal fills as trades close.</div>';
      return;
    }
    jbox.innerHTML = '';
    for (const h of state.history) {
      const why = { manual: 'Manual', sl: 'Stop', tp: 'Target', liq: 'Liquidation', 'replay-end': 'Replay end' }[h.reason] || h.reason;
      const dt = new Date(h.exitTime * 1000);
      const row = document.createElement('div');
      row.className = 'pp-row';
      row.innerHTML =
        `<span class="pp-jt">${dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}</span>` +
        `<span class="pp-sym">${h.symbol}</span>` +
        `<span class="pp-side ${h.side}">${h.side.toUpperCase()}</span>` +
        `<span class="pp-why">${why}${h.mode === 'replay' ? ' · RP' : ''}</span>` +
        `<span class="pp-pnl ${h.pnl >= 0 ? 'up' : 'down'}">${h.pnl >= 0 ? '+' : '−'}$${fmtMoney(Math.abs(h.pnl))}</span>`;
      jbox.appendChild(row);
    }
  }

  function drawEquity() {
    const cv = qs('#pp-eqcanvas');
    if (!cv || !cv.getContext) return;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    const eq = state.eq.length > 1 ? state.eq : [{ t: 0, v: START_BALANCE }, { t: 1, v: currentEquity() }];
    const vals = eq.map((x) => x.v);
    const lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    const pad = (hi - lo) * 0.08 || 1;
    const y0 = H - 8, y1 = 8;
    const startY = H - 16;
    const yOf = (v) => y0 - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * (y0 - y1);
    // grid baseline (starting balance)
    ctx.strokeStyle = 'rgba(128,140,160,0.25)';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(0, yOf(START_BALANCE));
    ctx.lineTo(W, yOf(START_BALANCE));
    ctx.stroke();
    ctx.setLineDash([]);
    const upTrend = vals[vals.length - 1] >= START_BALANCE;
    const col = upTrend ? '#089981' : '#f23645';
    ctx.beginPath();
    eq.forEach((p, i) => {
      const x = (i / (eq.length - 1)) * (W - 4) + 2;
      const y = yOf(p.v);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.lineTo((W - 4) * ((eq.length - 1) / (eq.length - 1)) + 2, startY + 12);
    ctx.lineTo(2, startY + 12);
    ctx.closePath();
    ctx.fillStyle = upTrend ? 'rgba(8,153,129,0.10)' : 'rgba(242,54,69,0.10)';
    ctx.fill();
    ctx.fillStyle = 'rgba(128,140,160,0.9)';
    ctx.font = '10px Segoe UI, Arial, sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText('$' + fmtMoney(hi), 4, 2);
    ctx.textBaseline = 'bottom';
    ctx.fillText('$' + fmtMoney(lo), 4, H - 2);
  }

  function currentEquity() {
    let m = 0, p = 0;
    for (const pos of state.positions) { m += pos.margin; p += unrealized(pos); }
    let q = 0;
    for (const x of state.pendings) q += x.margin;
    return state.balance + m + p + q;
  }

  qs('#pp-csv').addEventListener('click', () => {
    const rows = [['exit_time', 'symbol', 'side', 'qty', 'entry', 'exit', 'leverage', 'pnl_usd', 'reason', 'mode']];
    for (const h of state.history.slice().reverse()) {
      rows.push([
        new Date(h.exitTime * 1000).toISOString(), h.symbol, h.side, String(h.qty),
        String(h.entry), String(h.exit), String(h.lev), h.pnl.toFixed(2), h.reason, h.mode,
      ]);
    }
    const csv = rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'corex-paper-journal-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 400);
    toast('Journal exported — ' + (rows.length - 1) + ' trades');
  });

  function place(side) {
    const qty = parseFloat(qtyIn.value), lev = parseInt(levSel.value, 10);
    const sl = parseFloat(slIn.value), tp = parseFloat(tpIn.value);
    if (orderKind === 'market') {
      const r = openPosition(side, qty, lev, sl, tp);
      if (!r.ok) { toast(r.error); return; }
      qtyIn.value = '';
      toast('Paper ' + side.toUpperCase() + ' ' + r.pos.qty + ' ' + r.pos.symbol +
        ' @ ' + fmtPx(r.price) + (rp ? ' (replay bar close)' : ''));
      render();
      return;
    }
    const price = parseFloat(qs('#pp-price').value);
    const r = placePending(side === 'long' ? 'long' : 'short', orderKind, qty, lev, price, sl, tp);
    if (!r.ok) { toast(r.error); return; }
    toast('Paper ' + orderKind.toUpperCase() + ' ' + (side === 'long' ? 'BUY' : 'SELL') + ' ' +
      r.pend.qty + ' ' + r.pend.symbol + ' @ ' + fmtPx(r.pend.price) + ' — waiting for the trigger');
    render();
  }
  qs('#pp-sell').addEventListener('click', () => place('short'));
  qs('#pp-buy').addEventListener('click', () => place('long'));

  qs('#pp-close').addEventListener('click', () => { panel.hidden = true; });
  paperBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    panel.hidden = !panel.hidden;
    if (!panel.hidden) { render(); updateQuoteButtons(); }
  });
  document.addEventListener('click', (e) => {
    // e.target.isConnected: a click that removed its own target (close-
    // position × rebuilds the row) must NOT count as an outside click —
    // the target was inside the panel when the click happened.
    if (!panel.hidden && !panel.contains(e.target) && e.target.isConnected && !paperBtn.contains(e.target)) panel.hidden = true;
  });

  qs('#pp-reset').addEventListener('click', () => {
    if (state.positions.length) {
      for (const pos of state.positions.slice()) closePosition(pos, currentPrice(pos.symbol), 'manual');
    }
    for (const pend of state.pendings.slice()) cancelPending(pend.id);
    state = { balance: START_BALANCE, positions: [], history: [], pendings: [], eq: [], seq: 0 };
    save();
    render();
    drawLines();
    toast('Paper account reset — $' + fmtMoney(START_BALANCE));
  });

  C.on('symbol-changed', render);

  // boot: settle orphaned backtest positions from a reload mid-replay,
  // then paint the account
  render();
  drawLines();

  // toast helper (defined by ui.js)
  function toast(msg, ms) {
    if (window.COREX.ui && COREX.ui.toast) COREX.ui.toast(msg, ms);
  }

  // ------------------------------------------------------------------
  // Tiny API (tests / future panels)
  // ------------------------------------------------------------------
  C.paper = {
    order(side, qty, lev, sl, tp) { return openPosition(side, qty, lev, sl, tp); },
    close(id) {
      const pos = state.positions.find((p) => p.id === id);
      if (pos) closePosition(pos, currentPrice(pos.symbol), 'manual');
      return !!pos;
    },
    closeAll() {
      for (const pos of state.positions.slice()) closePosition(pos, currentPrice(pos.symbol), 'manual');
    },
    /** pending orders — limit / stop with OCO brackets (Task 51/52) */
    pending(side, kind, qty, lev, price, sl, tp) { return placePending(side, kind, qty, lev, price, sl, tp); },
    cancel(id) { return cancelPending(id); },
    pendingCount() { return state.pendings.length; },
    pendings() { return JSON.parse(JSON.stringify(state.pendings)); },
    journal() { return { stats: journalStats(), equity: currentEquity(), trades: state.history.length }; },
    state() { return JSON.parse(JSON.stringify(state)); },
    balance() { return state.balance; },
    openCount() { return state.positions.length; },
    pnlOf(id) {
      const pos = state.positions.find((p) => p.id === id);
      return pos ? pnlOf(pos, currentPrice(pos.symbol)) : null;
    },
    replaySession() { return rp ? Object.assign({}, rp) : null; },
    refresh() { render(); },
  };
})();
