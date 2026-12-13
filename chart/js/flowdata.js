/* =========================================================================
 * COREX Terminal — flowdata.js
 * Deep Flow Suite — live order-flow data engine (Tasks 51/52).
 *
 * Two feeds, chosen by the ACTIVE symbol:
 *  - Binance (crypto spot + .P perps): public combined WebSocket
 *      <sym>@aggTrade / <sym>@depth20@100ms
 *    → real trade tape (m flag = buyer is maker → the taker is the
 *      seller), per-bar buy/sell buckets, 20-level depth ladder, and the
 *      event detectors (big orders, icebergs, stop runs, depth reloads,
 *      absorption). REST aggTrades backfills the visible window so the
 *      tape is not empty right after load.
 *  - OANDA (gold / forex / CFD charts): same-origin api/oanda.php
 *      action=pricing (top-of-book bid/ask + real liquidity levels)
 *      action=book   (order-book volume distribution per price)
 *    polled for a REAL broker liquidity ladder + spread + heatmap zones.
 *    The tape tab on OANDA symbols is a BROKER PRICE-EVENT tape built
 *    from top-of-book changes (OANDA publishes no exchange trade tape),
 *    so its rows print time / price / side without size.
 *    TASK 66 (owner rule): the flow data source is bound to the chart's
 *    own exchange — OANDA symbols get OANDA ONLY (no mapped Binance
 *    substitute). Polls never stop or slow down during an outage: the
 *    2.5 s pricing poll IS the recovery probe, and the book + tape
 *    resume automatically the moment the broker answers.
 *
 * Emits on COREX.bus:
 *   flow-trade   { t, price, qty, side }          (one aggregated trade)
 *   flow-depth   { bids, asks, ts, spread }       (fresh depth snapshot)
 *   flow-stats   { rate, buyRate, sellRate, cum, medRate }
 *   flow-event   { kind, t, price, note, size }   (detector fired)
 *   flow-state   { mode, connected, backfill }    (engine state changes)
 *   flow-backfill{ from, to, n }                  (history fill done)
 *
 * Public API — COREX.flow:
 *   available()  'full' | 'depth' | null       for the active symbol
 *   connected()  websocket / poll loop is live
 *   setWanted(bool)                       start/stop the engine (panel open)
 *   trades(n)    last n tape rows           buckets()  per-bar buy/sell
 *   tapeMode()   'trades' | 'events' | null  (binance vs oanda tape)
 *   events(k)    last k detector events     depth()    ladder snapshot
 *   stats()      1s stats snapshot          cum()      cumulative delta
 *   spread()     broker spread (oanda) or book spread (binance)
 *   _inject(t) / _injectDepth(snap)         test hooks
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  if (!C || C.isEmbed) return;

  // ------------------------------------------------------------------
  // Tuning constants (all thresholds were tuned against real Binance
  // tape: medians are computed over rolling windows so they adapt to
  // each instrument's tick size instead of hardcoding BTC numbers)
  // ------------------------------------------------------------------
  const TAPE_MAX = 900;            // tape rows kept in memory
  const BUCKET_MAX = 500;          // per-bar buckets kept
  const EVENTS_MAX = 60;           // detector events kept
  const SIZE_WIN = 60;             // trades in the rolling size window before big/iceberg arm
  const BIG_MULT = 8;              // big order = qty >= median * 8
  const ICEBERG_COUNT = 3;         // big prints at the SAME price within…
  const ICEBERG_WIN = 12e3;        // …12 s, summing to ≥ median*16 …
  const ICEBERG_SUM = 16;
  const ICEBERG_COOL = 60e3;       // …per price level, 60 s cooldown
  const STOPRUN_COOL = 20e3;
  const RELOAD_JUMP = 0.35;        // one side of the book +35 % in 2 s
  const RELOAD_WIN = 2e3;
  const RELOAD_COOL = 20e3;
  const ABSORB_RATE = 2.2;         // trade rate ≥ median*2.2 while price …
  const ABSORB_MOVE = 0.0004;      // …moves < 0.04 % over 8 s, 45 s cooldown
  const ABSORB_WIN = 8e3;
  const ABSORB_COOL = 45e3;
  const STATS_MS = 1000;
  const OANDA_PRICE_MS = 2500;     // oanda top-of-book poll
  const OANDA_BOOK_MS = 10000;     // oanda order-book distribution poll
  const BACKFILL_PAGES = 3;        // 3 × 1000 aggTrades before connect

  const WS_SPOT = [
    'wss://stream.binance.com:9443/stream?streams=',
    'wss://stream.binance.com:443/stream?streams=',
    'wss://data-stream.binance.vision:9443/stream?streams=',
  ];
  const WS_FUT = 'wss://fstream.binance.com/stream?streams=';

  // ------------------------------------------------------------------
  // Engine state
  // ------------------------------------------------------------------
  let wanted = false;              // flow panel opened → engine runs
  let mode = null;                 // 'binance' | 'oanda' | null
  let symId = null;
  let ws = null;
  let wsHost = 0;
  let wsRetry = 0;
  let wsTimer = null;
  let connected = false;

  let trades = [];                 // [{ t, p, q, side }]  side: 1 buy / -1 sell
  let buckets = new Map();         // barTime -> { buy, sell }
  let events = [];                 // [{ kind, t, price, note, size }]
  let cum = { buy: 0, sell: 0 };
  let lastTradeId = 0;             // aggTrade id dedup across backfill/ws
  let socketOwns = false;          // ws is the authoritative writer

  let depth = null;                // { bids:[[p,q]…], asks:[[p,q]…], ts, spread }
  let oandaTimerP = null;          // pricing poll handle
  let oandaTimerB = null;          // book poll handle
  // v52.2 — weekend-close throttles (see the two poll bodies below)
  let closedPxAt = 0;
  let closedBookAt = 0;
  function oandaMarketClosed() {
    try {
      const s = C.marketSession && C.marketSession(symId);
      return !!(s && s.closed && s.feed === 'oanda');
    } catch (e) { return false; }
  }
  let oandaBook = [];              // [{ p, lp, sp }] liquidity distribution
  let oandaSpread = null;          // last broker spread
  let oandaOk = null;              // null = unprobed, true = broker live, false = failing
  // TASK 66 — OANDA flow stays OANDA: the old "2 failures → mapped
  // Binance pair + 5-min shared breaker" behaviour is GONE. An outage
  // never stops or slows the polls (the 2.5 s pricing poll doubles as
  // the recovery probe) and never swaps the feed — the panels show an
  // honest degraded state until the broker answers again.
  let oandaLastMid = null;         // last top-of-book mid — tape event source

  let backfilled = false;
  let backfilling = false;

  // rolling stats (1 s tick)
  let stats = { rate: 0, buyRate: 0, sellRate: 0, medRate: 0, medSize: 0, t: 0 };
  const rateHist = [];             // trades per second, last 60

  // detector memory
  let bigRecent = [];              // big prints, for iceberg clustering
  let icebergCool = new Map();     // price -> ts
  let stoprunCool = 0;
  let stoprunArm = null;           // { side, extreme, t } armed by a burst sweep
  let reloadCool = 0;
  let depthTotals = [];            // [{ t, bid, ask }] for the reload detector
  let absorbCool = 0;

  function bucketOf(t) {
    const tf = (C.getTf && C.getTf(C.state.tf)) || { seconds: 60 };
    return Math.floor(t / tf.seconds / 1000) * tf.seconds;
  }
  function median(arr) {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid] + s[mid - 1]) / 2;
  }
  function emit(name, data) { try { C.emit(name, data); } catch (e) { /* bus down */ } }

  // ------------------------------------------------------------------
  // Which feed does the ACTIVE symbol get?  (TASK 66 — hard binding)
  //   binance-spot / binance-fut → 'binance'  (Binance tape + depth)
  //   oanda                      → 'oanda'    (OANDA book + event tape)
  //   yahoo / anything else      → null
  // An OANDA symbol NEVER rides its mapped Binance pair: its DOM,
  // tape and flow overlays come from the broker's own feed only.
  // ------------------------------------------------------------------
  function symbolSource() {
    const sym = C.getSymbol(C.state.symbolId);
    if (!sym) return null;
    if (sym.source === 'binance-spot' || sym.source === 'binance-fut') return 'binance';
    if (sym.source === 'oanda' && sym.oandaSymbol) return 'oanda';
    return null;
  }
  function available() {
    const s = symbolSource();
    if (s === 'binance') return 'full';
    if (s === 'oanda') return 'depth';
    return null;
  }

  // ------------------------------------------------------------------
  // Tape ingest + detectors (binance)
  // ------------------------------------------------------------------
  function ingest(t) {
    // t = { id, p, q, T, m }  (aggTrade)
    if (!t || !Number.isFinite(t.p) || !Number.isFinite(t.q) || !t.T) return;
    if (t.id && t.id <= lastTradeId) return;      // dedup (backfill overlap)
    if (t.id) lastTradeId = t.id;
    const side = t.m ? -1 : 1;                    // m → buyer is maker → taker SOLD
    const row = { t: t.T, p: t.p, q: t.q, side: side };
    trades.push(row);
    if (trades.length > TAPE_MAX) trades.splice(0, trades.length - TAPE_MAX);
    cum[side > 0 ? 'buy' : 'sell'] += t.q;
    const b = bucketOf(t.T);
    let bk = buckets.get(b);
    if (!bk) { bk = { buy: 0, sell: 0 }; buckets.set(b, bk); trimBuckets(); }
    if (side > 0) bk.buy += t.q; else bk.sell += t.q;
    detectors(row);
    emit('flow-trade', row);
  }

  function trimBuckets() {
    if (buckets.size <= BUCKET_MAX) return;
    const ks = Array.from(buckets.keys()).sort((a, b) => a - b);
    while (ks.length > BUCKET_MAX) buckets.delete(ks.shift());
  }

  function detectors(row) {
    const now = row.t;
    const sizes = trades.slice(-SIZE_WIN).map((x) => x.q);
    const med = median(sizes);
    stats.medSize = med;
    if (sizes.length >= SIZE_WIN) {
      // ---- big order -------------------------------------------------
      if (row.q >= med * BIG_MULT) {
        bigRecent.push(row);
        if (bigRecent.length > 40) bigRecent.shift();
        addEvent('big', row, 'Big ' + (row.side > 0 ? 'buy' : 'sell') + ' — ' + fmtQty(row.q) + ' (×' + (row.q / med).toFixed(1) + ' median)');
      }
      // ---- iceberg: several big prints at one price -------------------
      const clique = bigRecent.filter((x) => x.p === row.p && now - x.t <= ICEBERG_WIN);
      if (clique.length >= ICEBERG_COUNT) {
        const sum = clique.reduce((a, x) => a + x.q, 0);
        const cool = icebergCool.get(row.p) || 0;
        if (sum >= med * ICEBERG_SUM && now - cool > ICEBERG_COOL) {
          icebergCool.set(row.p, now);
          addEvent('iceberg', row, 'Iceberg @ ' + row.p + ' — ' + clique.length + ' refills, ' + fmtQty(sum));
          bigRecent = bigRecent.filter((x) => now - x.t > ICEBERG_WIN);
        }
      }
    }
    // ---- stop run: burst sweeps the extreme, price rejected after -----
    const rate = rateNow();
    if (rate > 0 && stats.medRate > 0 && rate >= stats.medRate * 2) {
      const bars = C.chartApi.bars || [];
      if (bars.length > 25) {
        const last = bars[bars.length - 1];
        const win = bars.slice(-21, -1);
        const hi = Math.max.apply(null, win.map((b) => b.high));
        const lo = Math.min.apply(null, win.map((b) => b.low));
        if (row.p > hi && !stoprunArm) stoprunArm = { side: 1, extreme: hi, t: now };
        else if (row.p < lo && !stoprunArm) stoprunArm = { side: -1, extreme: lo, t: now };
      }
    }
    if (stoprunArm && now - stoprunCool > STOPRUN_COOL) {
      const back = stoprunArm.side > 0 ? row.p < stoprunArm.extreme : row.p > stoprunArm.extreme;
      if (back && now - stoprunArm.t <= 6000) {
        stoprunCool = now;
        addEvent('stoprun', row, 'Stop run — ' + (stoprunArm.side > 0 ? 'highs' : 'lows') + ' swept and rejected');
        stoprunArm = null;
      } else if (now - stoprunArm.t > 6000) stoprunArm = null;
    }
    // ---- absorption: heavy two-way flow, price frozen ------------------
    if (rate > 0 && stats.medRate > 0 && rate >= stats.medRate * ABSORB_RATE && now - absorbCool > ABSORB_COOL) {
      const past = trades.length > 2 ? trades[Math.max(0, trades.length - Math.round(ABSORB_WIN / 1000) - 1)] : null;
      if (past && past.p > 0) {
        const movePct = Math.abs(row.p - past.p) / past.p;
        if (movePct < ABSORB_MOVE) {
          absorbCool = now;
          addEvent('absorption', row, 'Absorption — heavy flow, price holding');
        }
      }
    }
  }

  function rateNow() {
    // trades in the last 3 s / 3 → per-second
    const cutoff = Date.now() - 3000;
    let n = 0;
    for (let i = trades.length - 1; i >= 0; i--) {
      if (trades[i].t < cutoff) break;
      n++;
    }
    return n / 3;
  }

  function addEvent(kind, row, note) {
    const ev = { kind: kind, t: row.t, price: row.p, side: row.side, size: row.q, note: note };
    events.push(ev);
    if (events.length > EVENTS_MAX) events.shift();
    emit('flow-event', ev);
  }

  function fmtQty(q) {
    if (q >= 1000) return (q / 1000).toFixed(1) + 'k';
    if (q >= 1) return q.toFixed(1);
    return q.toFixed(q >= 0.1 ? 2 : 4);
  }

  // ------------------------------------------------------------------
  // Depth ingest (binance partial 20-level snapshots)
  // ------------------------------------------------------------------
  function ingestDepth(snap) {
    if (!snap || !Array.isArray(snap.bids) || !Array.isArray(snap.asks)) return;
    const bid = snap.bids.length ? +snap.bids[0][0] : null;
    const ask = snap.asks.length ? +snap.asks[0][0] : null;
    const spread = bid && ask ? ask - bid : null;
    depth = { bids: snap.bids, asks: snap.asks, ts: Date.now(), spread: spread };
    // reload detector — one side of the book jumps within 2 s
    const bidTot = snap.bids.reduce((a, x) => a + (+x[1] || 0), 0);
    const askTot = snap.asks.reduce((a, x) => a + (+x[1] || 0), 0);
    const now = Date.now();
    depthTotals.push({ t: now, bid: bidTot, ask: askTot });
    while (depthTotals.length && now - depthTotals[0].t > RELOAD_WIN + 1000) depthTotals.shift();
    if (now - reloadCool > RELOAD_COOL && depthTotals.length > 4) {
      const old = depthTotals[0];
      if (old.bid > 0 && bidTot / old.bid >= 1 + RELOAD_JUMP) {
        reloadCool = now; addEvent('reload', { t: now, p: bid, side: 1, q: bidTot - old.bid }, 'Bid wall reload — bids +' + Math.round((bidTot / old.bid - 1) * 100) + '%');
      } else if (old.ask > 0 && askTot / old.ask >= 1 + RELOAD_JUMP) {
        reloadCool = now; addEvent('reload', { t: now, p: ask, side: -1, q: askTot - old.ask }, 'Ask wall reload — asks +' + Math.round((askTot / old.ask - 1) * 100) + '%');
      }
    }
    emit('flow-depth', { bids: depth.bids, asks: depth.asks, ts: depth.ts, spread: spread });
  }

  // ------------------------------------------------------------------
  // Binance socket
  // ------------------------------------------------------------------
  function openSocket() {
    closeSocket();
    const sym = C.getSymbol(symId);
    if (!sym || !sym.binanceSymbol) return;
    const s = sym.binanceSymbol.toLowerCase();
    const fut = sym.source === 'binance-fut';
    const url = (fut ? WS_FUT : WS_SPOT[wsHost % WS_SPOT.length]) +
      s + '@aggTrade/' + s + '@depth20@100ms';
    try {
      ws = new WebSocket(url);
    } catch (e) { scheduleRetry(); return; }
    ws.onopen = () => {
      connected = true;
      socketOwns = true;              // live tape is authoritative from here
      wsHost = wsHost % (fut ? 1 : WS_SPOT.length);
      emit('flow-state', { mode: 'binance', connected: true, backfill: backfilled });
    };
    ws.onmessage = (m) => {
      let msg = null;
      try { msg = JSON.parse(m.data); } catch (e) { return; }
      const d = msg && msg.data;
      if (!d) return;
      if (d.e === 'aggTrade') ingest(d);
      else if (d.bids && d.asks) ingestDepth(d);
    };
    ws.onclose = () => { connected = false; scheduleRetry(); };
    ws.onerror = () => { try { ws.close(); } catch (e2) { /* ignore */ } };
  }

  function scheduleRetry() {
    if (!wanted || mode !== 'binance') return;
    if (++wsRetry > 6) wsRetry = 6;   // cap the backoff at ~32 s
    if (wsTimer) clearTimeout(wsTimer);
    wsTimer = setTimeout(() => { if (wanted && mode === 'binance') openSocket(); }, 500 * Math.pow(2, wsRetry));
  }

  function closeSocket() {
    if (wsTimer) { clearTimeout(wsTimer); wsTimer = null; }
    if (ws) {
      try { ws.onclose = null; ws.close(); } catch (e) { /* ignore */ }
      ws = null;
    }
    connected = false;
  }

  // REST backfill — 3 × 1000 aggTrades (about 25–40 min of tape on
  // majors) so the panel is useful immediately after load. Pages walk
  // backwards via fromId; ids already seen are dropped (dedup by
  // lastTradeId, and the socket does NOT write until it is open —
  // socketOwns guard above).
  async function backfill() {
    if (backfilled || backfilling || mode !== 'binance') return;
    const sym = C.getSymbol(symId);
    if (!sym || !sym.binanceSymbol) return;
    backfilling = true;
    const base = sym.source === 'binance-fut'
      ? 'https://fapi.binance.com/fapi/v1/aggTrades?symbol=' + sym.binanceSymbol + '&limit=1000'
      : 'https://api.binance.com/api/v3/aggTrades?symbol=' + sym.binanceSymbol + '&limit=1000';
    const mirror = 'https://data-api.binance.vision/api/v3/aggTrades?symbol=' + sym.binanceSymbol + '&limit=1000';
    let fromId = null;
    let got = 0;
    for (let page = 0; page < BACKFILL_PAGES; page++) {
      let url = base;
      if (fromId !== null) {
        const fid = Math.max(1, fromId - 1000);
        if (fid >= fromId) break;
        url += '&fromId=' + fid;
      }
      let rows = null;
      for (const u of [url, mirror]) {
        try {
          const r = await C.fetchJSON(u, 12000);
          if (r && r.ok && Array.isArray(r.json)) { rows = r.json; break; }
          if (r && r.status === 429) { await new Promise((res) => setTimeout(res, 1500)); }
        } catch (e) { /* next mirror */ }
      }
      if (!rows || !rows.length) break;
      const oldest = rows[0];
      for (const t of rows) ingest({ id: t.a, p: +t.p, q: +t.q, T: t.T, m: !!t.m });
      got += rows.length;
      fromId = oldest.a;
      if (page === 0 && rows.length < 1000) break;   // short history — done
    }
    backfilling = false;
    backfilled = true;
    emit('flow-backfill', { n: got });
    emit('flow-state', { mode: 'binance', connected: connected, backfill: true });
  }

  // ------------------------------------------------------------------
  // OANDA feed — real broker liquidity + price-event tape
  // (gold / forex / CFD symbols)
  // TASK 66: failures never stop the polls, never trip a breaker and
  // never swap the feed. oandaOk only flips a UI status; the next
  // 2.5 s pricing poll is the recovery check, so the book + tape come
  // back within one cycle of the broker answering.
  // ------------------------------------------------------------------
  function setOandaOk(v) {
    if (oandaOk === v) return;
    oandaOk = v;
    emit('flow-state', { mode: mode, connected: connected, backfill: backfilled });
  }
  function oandaFailTick() {
    setOandaOk(false);   // keep last snapshot; polls continue at normal speed
  }
  function pauseOandaPolls() {
    if (oandaTimerP) { clearInterval(oandaTimerP); oandaTimerP = null; }
    if (oandaTimerB) { clearInterval(oandaTimerB); oandaTimerB = null; }
  }
  /** TASK 66 — broker price-event tape: OANDA exposes no trade tape, but
   *  every top-of-book CHANGE is a real price event. Each poll compares
   *  the mid against the previous one — an uptick prints a buy row, a
   *  downtick a sell row (classic quote-tape construction). Size is
   *  unknown by nature → q stays null and the UI prints "—". */
  function ingestOandaTape(json) {
    const bid = json && Number.isFinite(json.bid) ? json.bid : null;
    const ask = json && Number.isFinite(json.ask) ? json.ask : null;
    if (bid == null || ask == null) return;
    const mid = (bid + ask) / 2;
    if (oandaLastMid != null && mid !== oandaLastMid) {
      let t = Date.now();
      if (json.time) { const p = Date.parse(json.time); if (Number.isFinite(p)) t = p; }
      const row = { t: t, p: mid, q: null, side: mid > oandaLastMid ? 1 : -1 };
      trades.push(row);
      if (trades.length > TAPE_MAX) trades.splice(0, trades.length - TAPE_MAX);
      emit('flow-trade', row);
    }
    oandaLastMid = mid;
  }
  async function pollOandaPricing() {
    const sym = C.getSymbol(symId);
    if (!sym || sym.source !== 'oanda' || !sym.oandaSymbol) return;
    // v52.2 — weekend gate: top-of-book cannot move while closed. Keep
    // the spread chip / ladder seeded but idle the poll to 1 refresh per
    // minute instead of every 2.5 s for frozen data.
    if (oandaMarketClosed()) {
      const now = Date.now();
      if (now - closedPxAt < 60000) return;
      closedPxAt = now;
    }
    try {
      const r = await C.fetchJSON(C.apiBase + 'oanda.php?action=pricing&instrument=' + encodeURIComponent(sym.oandaSymbol), 10000);
      if (!r.ok || !r.json || !r.json.ok) { oandaFailTick(); return; }
      setOandaOk(true);
      oandaSpread = r.json.spread;
      ingestOandaTape(r.json);
      const bids = (r.json.bids || []).map((x) => [x.p, x.v]);
      const asks = (r.json.asks || []).map((x) => [x.p, x.v]);
      if (bids.length && asks.length) ingestDepth({ bids: bids, asks: asks });
    } catch (e) { oandaFailTick(); /* keep last snapshot */ }
  }
  async function pollOandaBook() {
    const sym = C.getSymbol(symId);
    if (!sym || sym.source !== 'oanda' || !sym.oandaSymbol) return;
    // v52.2 — weekend gate: the order book cannot move while closed.
    // 1 refresh per 5 min keeps the panel honest without burning hits.
    if (oandaMarketClosed()) {
      const now = Date.now();
      if (now - closedBookAt < 300000) return;
      closedBookAt = now;
    }
    try {
      const r = await C.fetchJSON(C.apiBase + 'oanda.php?action=book&instrument=' + encodeURIComponent(sym.oandaSymbol), 12000);
      if (!r.ok || !r.json || !r.json.ok || !Array.isArray(r.json.ob)) { oandaFailTick(); return; }
      setOandaOk(true);
      oandaBook = r.json.ob;
      emit('flow-depth', { book: oandaBook, ts: Date.now(), spread: oandaSpread });
    } catch (e) { oandaFailTick(); /* keep last */ }
  }

  // ------------------------------------------------------------------
  // 1 s stats tick
  // ------------------------------------------------------------------
  setInterval(() => {
    if (!wanted || !mode) return;
    const rate = rateNow();
    rateHist.push(rate);
    if (rateHist.length > 60) rateHist.shift();
    const med = median(rateHist.filter((x) => x > 0));
    let buy = 0, sell = 0;
    const cutoff = Date.now() - 10000;
    for (let i = trades.length - 1; i >= 0; i--) {
      if (trades[i].t < cutoff) break;
      if (trades[i].side > 0) buy += trades[i].q; else sell += trades[i].q;
    }
    stats = { rate: rate, buyRate: buy / 10, sellRate: sell / 10, medRate: med || stats.medRate, medSize: stats.medSize, t: Date.now() };
    emit('flow-stats', { rate: rate, buyRate: buy / 10, sellRate: sell / 10, cum: { buy: cum.buy, sell: cum.sell }, medRate: stats.medRate });
  }, STATS_MS);

  // ------------------------------------------------------------------
  // start / stop / reset
  // ------------------------------------------------------------------
  function stopFeeds() {
    closeSocket();
    if (oandaTimerP) { clearInterval(oandaTimerP); oandaTimerP = null; }
    if (oandaTimerB) { clearInterval(oandaTimerB); oandaTimerB = null; }
  }

  function resetFor(sym) {
    const switched = symId !== sym.id;
    trades = [];
    buckets = new Map();
    events = [];
    cum = { buy: 0, sell: 0 };
    depth = null;
    depthTotals = [];
    bigRecent = [];
    icebergCool = new Map();
    stoprunArm = null;
    rateHist.length = 0;
    backfilled = false;
    backfilling = false;
    lastTradeId = 0;
    socketOwns = false;
    oandaBook = [];
    oandaSpread = null;
    oandaLastMid = null;
    closedPxAt = 0;                    // v52.2 — new symbol: closed-throttles reset
    closedBookAt = 0;
    symId = sym.id;
    mode = symbolSource();
    stopFeeds();
    if (!wanted || !mode) { emit('flow-state', { mode: mode, connected: false, backfill: false }); return; }
    if (mode === 'binance') {
      openSocket();
      backfill();
    } else if (mode === 'oanda') {
      // TASK 66 — polls always run at their normal cadence, outage or not:
      // the pricing poll doubles as the recovery probe, so no separate
      // probe timer and no breaker are needed.
      pollOandaPricing();
      pollOandaBook();
      oandaTimerP = setInterval(pollOandaPricing, OANDA_PRICE_MS);
      oandaTimerB = setInterval(pollOandaBook, OANDA_BOOK_MS);
      connected = true;
      emit('flow-state', { mode: 'oanda', connected: true, backfill: false });
    }
  }

  function setWanted(w) {
    w = !!w;
    if (w === wanted) return;
    wanted = w;
    if (wanted) resetFor({ id: C.state.symbolId });
    else stopFeeds();
    emit('flow-state', { mode: wanted ? mode : null, connected: connected, backfill: backfilled });
  }

  // engine follows the active symbol; every switch restarts the feeds.
  ['symbol-changed', 'tf-changed'].forEach((ev) => {
    C.on(ev, () => {
      if (symId !== C.state.symbolId || ev === 'symbol-changed') {
        resetFor({ id: C.state.symbolId });
      } else if (mode === 'binance') {
        buckets = new Map();          // tf change → re-align buckets only
      }
    });
  });
  setInterval(() => {
    if (!wanted) return;
    const src = symbolSource();
    const m = src === 'binance' ? 'binance' : src === 'oanda' ? 'oanda' : null;
    if (m !== mode || (symId && C.state.symbolId !== symId)) resetFor({ id: C.state.symbolId });
  }, 8000);

  // ------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------
  C.flow = {
    available: available,
    connected() { return connected; },
    setWanted: setWanted,
    wanted() { return wanted; },
    mode() { return mode; },
    trades(n) { n = Math.max(0, Math.min(n || 40, TAPE_MAX)); return trades.slice(-n).reverse(); },
    /** TASK 66 — what kind of tape the active symbol has: 'trades'
     *  (real Binance aggregated trades) or 'events' (OANDA broker
     *  price events, no size) or null. */
    tapeMode() { return mode === 'binance' ? 'trades' : mode === 'oanda' ? 'events' : null; },
    buckets() {
      const out = [];
      for (const [t, b] of buckets) out.push({ time: t, buy: b.buy, sell: b.sell });
      out.sort((a, b) => a.time - b.time);
      return out;
    },
    events(k) { k = Math.max(0, Math.min(k || 12, EVENTS_MAX)); return events.slice(-k).reverse(); },
    depth() { return depth; },
    book() { return oandaBook; },
    stats() { return Object.assign({}, stats); },
    cum() { return { buy: cum.buy, sell: cum.sell, delta: cum.buy - cum.sell }; },
    spread() {
      if (mode === 'oanda') return oandaSpread;
      if (depth && depth.spread != null) return depth.spread;
      return null;
    },
    backfilled() { return backfilled; },
    oandaStatus() { return mode === 'oanda' ? oandaOk : null; },
    /** test hooks — feed synthetic trades / depth without a socket */
    _inject(t) { mode = mode || 'binance'; ingest(t); },
    _injectDepth(snap) { mode = mode || 'binance'; ingestDepth(snap); },
  };
})();
