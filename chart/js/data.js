/* =========================================================================
 * COREX Terminal — data.js
 * Market data layer.
 *  - OANDA (gold XAUUSD + forex EURUSD/GBPUSD/USDJPY): real broker candles
 *    proxied through api/oanda.php (same origin PHP), polled for realtime
 *    updates. v60.7 — PUBLIC FEEDS BY DEFAULT (owner request): oanda-backed
 *    markets load from the public chain (mapped Binance pair first, then
 *    Yahoo — forex rides Binance's USDC FX-rate FUTURES like EURUSDUSDC,
 *    gold tracks spot PAXG) and the broker feed itself is reserved for
 *    devices that (a)
 *    store their own OANDA API key (chart settings → Data source; the
 *    personal token rides X-CX-Own-Key instead of the shared one), (b)
 *    unlocked the default broker key with the owner's ACCESS PASSWORD —
 *    verified server-side by api/passgate.php, which issues a stateless
 *    HMAC token the client attaches as X-CX-Unlock (the plaintext lives
 *    only with the owner, never in this bundle), or (c) view the public
 *    EMBED chart, which keeps the broker feed as usual by design (the
 *    homepage hero, markets, widgets and heatmap never touch data.js and
 *    also stay on the relay as usual).
 *    v60.7.1 — NO FALLBACK while the broker feed is active (owner rule,
 *    closing the old XAUUSD switchover behavior): OANDA is the ONLY feed
 *    for oanda-backed symbols on these devices. A broker failure holds
 *    the last real bars, keeps re-probing on every poll cycle and shows
 *    'Reconnecting…' — the chart never swaps to Binance/Yahoo until the
 *    unlock or key is removed by the user.
 *  - Yahoo (gold futures GC, crude CL): proxied through api/yahoo.php,
 *    polled for realtime updates.
 *  - Binance crypto: SPOT pairs (BTCUSDT) show Binance SPOT prices;
 *    PERPETUAL pairs (BTCUSDT.P) show Binance USDⓈ-M futures prices
 *    (fapi/fstream — futures prices differ from spot). A perp chart
 *    falls back to the spot mirrors + Yahoo only while fapi itself is
 *    unreachable; a spot chart never touches futures data. Live updates
 *    ride one WebSocket per market with REST poll fallbacks.
 * Emits on COREX.bus:
 *   'quote' { id, price, changePct, time }
 *   'kline' { id, tf, time, open, high, low, close }
 *   'status'{ binance: bool, yahoo: bool }  (yahoo = any server-proxied feed)
 *  - TASK 70 chart venue: a crypto chart can ride OKX / Bybit / Gate.io /
 *    Bitget instead of Binance (C.chartVenue, picker in ui.js, adapter in
 *    venues.js). While a symbol's venue ≠ binance this module sources the
 *    chart's bars/quotes/funding from that venue (5 s poll) and silences
 *    the Binance WS/poll paths for it so the two feeds never mix. If the
 *    venue refuses a load, the chart reverts to Binance and says so.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;

  // ------------------------------------------------------------------
  // History
  // ------------------------------------------------------------------
  // Binance public market data — REST mirrors. api.binance.com is the
  // documented default; data-api.binance.vision is Binance's official
  // public market-data mirror (different domain — usually reachable when
  // the main API host is blocked). binanceFetch() rotates on failure.
  const BINANCE_REST = ['https://api.binance.com/api/v3', 'https://data-api.binance.vision/api/v3'];

  function binanceBase() {
    return BINANCE_REST[feed.restHostIdx % BINANCE_REST.length];
  }

  // USDⓈ-M perpetual futures REST base. Crypto charts are FUTURES-backed
  // first — the perp is the price traders actually trade and it drifts
  // from spot (funding/basis) — with the spot chain above and Yahoo as
  // failovers. fapi.binance.com is the only official futures host; there
  // is no public mirror, so any failure simply falls back to spot.
  const BINANCE_FAPI = 'https://fapi.binance.com/fapi/v1';

  /** Futures REST fetch. Resolves the {ok,status,json} envelope, or null
   *  on any network failure — callers fall back to spot on null/!ok. */
  async function fapiFetch(path, timeoutMs) {
    try {
      const r = await C.fetchJSON(BINANCE_FAPI + path, timeoutMs);
      if (r.status === 429) { // futures rate limit — back off once, retry
        await new Promise((res) => setTimeout(res, 1500));
        return await C.fetchJSON(BINANCE_FAPI + path, timeoutMs);
      }
      return r;
    } catch (e) {
      return null;
    }
  }

  /** Perpetual klines for a .P (binance-fut) crypto symbol. Returns null
   *  when the pair is not listed on futures or the host is unreachable —
   *  the caller then falls back to the spot mirrors. */
  async function loadFuturesBars(sym, tf) {
    const r = await fapiFetch(`/klines?symbol=${encodeURIComponent(sym.binanceSymbol)}&interval=${tf.binance}&limit=1500`, 12000);
    if (r && r.ok && Array.isArray(r.json)) return parseBinanceKlines(r.json);
    return null;
  }

  // v60.7.2 — FX-RATE FUTURES for the mapped forex pairs (catalog.js maps
  // EUR/GBP/AUD/NZD to Binance's USDC FX-rate contracts, e.g. EURUSDUSDC —
  // the price traders actually trade, quoted in a USD-stable coin). fapi
  // is the only futures host and a contract may be missing or
  // region-restricted, so every futures-mapped pair is probed lazily: the
  // first HTTP answer marks it listed (2xx) or not-listed (4xx) for the
  // browser session (sessionStorage cx.binfut.v1) — later cycles skip the
  // probe and go straight to the mapped spot mirror (binanceSpot) or
  // Yahoo. Network-level failures mark nothing; the next cycle retries.
  const BIN_FUT_KEY = 'cx.binfut.v1';
  let binFutVerdict = {};
  try { binFutVerdict = JSON.parse(sessionStorage.getItem(BIN_FUT_KEY) || '{}') || {}; } catch (e) { binFutVerdict = {}; }
  function binFutMark(pair, ok) {
    const was = binFutVerdict[pair];
    if (was === ok) return;
    binFutVerdict[pair] = ok;
    try { sessionStorage.setItem(BIN_FUT_KEY, JSON.stringify(binFutVerdict)); } catch (e) { /* private mode */ }
    // v60.7.2 — the probe just CONFIRMED a futures contract the session
    // had not used yet: an active oanda chart still painted on Yahoo
    // (its history load raced the probe and fell through) hops onto the
    // futures rail in place — same repair path the unlock flow uses.
    if (ok && was === undefined && C.state) {
      const act = C.getSymbol(C.state.symbolId);
      if (act && act.source === 'oanda' && act.binanceFut && act.binanceSymbol === pair &&
          feed.oandaMode.get(act.id) === 'yahoo') {
        feed.oandaMode.set(act.id, 'binance');
        C.emit('feed-mode-changed', { id: act.id, mode: 'binance', pair: act.binanceSymbol, repair: true });
        scheduleRebuild();
      }
    }
  }
  function binFutListed(pair) { return binFutVerdict[pair] === true; }

  /** v60.7.2 — REST fetch for a symbol's mapped Binance pair, futures-aware.
   *  binanceFut symbols go to fapi first (probed once per session), then to
   *  the mapped spot mirror (binanceSpot) when there is one; plain pairs go
   *  straight to the spot mirrors. mkPath receives the PAIR name and returns
   *  the path (klines / ticker paths are identical on both hosts). Resolves
   *  the {ok,status,json} envelope of the winning source, or null when no
   *  source answered ok — callers keep their existing null handling. */
  async function pairFetch(sym, mkPath, timeoutMs) {
    if (sym.binanceFut && sym.binanceSymbol && binFutVerdict[sym.binanceSymbol] !== false) {
      const fr = await fapiFetch(mkPath(sym.binanceSymbol), timeoutMs);
      if (fr && fr.ok) { binFutMark(sym.binanceSymbol, true); return fr; }
      // Not-listed verdicts only from unambiguous answers: Binance's
      // -1121 "Invalid symbol.", an explicit 404, or a region block
      // (451). Anything else (wrong interval, 418 ban, 5xx, network
      // fail) stays unmarked so one hiccup can never poison the whole
      // session's verdict — the mirror/Yahoo cover this cycle anyway.
      if (fr && ((fr.json && fr.json.code === -1121) || fr.status === 404 || fr.status === 451)) {
        binFutMark(sym.binanceSymbol, false);
      }
      // everything else → fall through to the mirror for this cycle
    }
    const spot = sym.binanceFut ? (sym.binanceSpot || null) : sym.binanceSymbol;
    if (!spot) return null;
    try {
      const r = await binanceFetch(mkPath(spot), timeoutMs);
      return r.ok ? r : null;
    } catch (e) {
      return null;
    }
  }

  async function fetchJSONRetry(url, timeoutMs) {
    try {
      const r = await C.fetchJSON(url, timeoutMs);
      if (r.status === 429) {
        await new Promise((res) => setTimeout(res, 1500));
        return C.fetchJSON(url, timeoutMs);
      }
      if (r.status >= 500) feed.restHostIdx++; // mirror trouble — rotate
      return r;
    } catch (e) {
      feed.restHostIdx++; // network error — rotate
      throw e;
    }
  }

  /** Fetch a Binance REST path, walking the mirror list on failures.
   *  Returns the raw {ok,status,json} of the last attempt (or throws when
   *  every mirror is unreachable) — callers keep their own ok-checks. */
  async function binanceFetch(path, timeoutMs) {
    let lastErr = null;
    for (let attempt = 0; attempt < BINANCE_REST.length; attempt++) {
      try {
        const r = await fetchJSONRetry(binanceBase() + path, timeoutMs);
        if (r.ok || attempt === BINANCE_REST.length - 1) return r;
        lastErr = new Error('Binance HTTP ' + r.status);
        feed.restHostIdx++;
      } catch (e) {
        lastErr = e;
        feed.restHostIdx++;
      }
    }
    throw lastErr;
  }

  function parseBinanceKlines(rows) {
    // v60.3 — index 5 is the base-asset volume on every Binance kline row
    // (spot + futures). Bars used to drop it, so the Volume / VWAP / CVD
    // studies read `undefined` and rendered nothing at all.
    return rows.map((r) => ({
      time: Math.floor(Number(r[0]) / 1000),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5]) || 0,
    }));
  }

  function parseYahooChart(json) {
    const result = json && json.chart && json.chart.result && json.chart.result[0];
    if (!result || !result.timestamp) {
      const desc = json && json.chart && json.chart.error && json.chart.error.description;
      throw new Error(desc || 'No Yahoo data');
    }
    const q = result.indicators && result.indicators.quote && result.indicators.quote[0];
    const ts = result.timestamp;
    const bars = [];
    if (q && ts) {
      for (let i = 0; i < ts.length; i++) {
        const o = q.open && q.open[i], h = q.high && q.high[i];
        const l = q.low && q.low[i], c = q.close && q.close[i];
        if (o == null || h == null || l == null || c == null) continue;
        // v60.3 — Yahoo carries per-bar volume for most instruments (null
        // on a few indices) — keep it when present so Volume/VWAP work
        const vol = (q.volume && q.volume[i] != null) ? Number(q.volume[i]) : undefined;
        bars.push({ time: ts[i], open: o, high: h, low: l, close: c,
          volume: (vol != null && Number.isFinite(vol)) ? vol : undefined });
      }
    }
    return {
      bars: bars,
      price: result.meta ? result.meta.regularMarketPrice : null,
      prevClose: result.meta ? (result.meta.chartPreviousClose ?? result.meta.previousClose ?? null) : null,
      marketTime: result.meta && result.meta.regularMarketTime ? result.meta.regularMarketTime * 1000 : Date.now(),
    };
  }

  /** Load bars for a yahoo-source request (also used as OANDA fallback). */
  async function loadYahooBars(sym, tf) {
    const y = tf.yahoo;
    const url = `${C.apiBase}yahoo.php?symbol=${encodeURIComponent(sym.yahooSymbol)}&interval=${encodeURIComponent(y.interval)}&range=${encodeURIComponent(y.range)}`;
    const r = await C.fetchJSON(url, 20000);
    if (!r.ok) throw new Error((r.json && r.json.error) || `Proxy error ${r.status}`);
    const parsed = parseYahooChart(r.json);
    if (!parsed.bars.length) throw new Error('No bars returned (market closed?)');
    let bars = parsed.bars;
    if (y.aggregate && y.aggregate > 1) bars = C.aggregateBars(bars, tf.seconds);
    return bars;
  }

  const OANDA_GRAN = { '1m': 'M1', '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': 'H1', '2h': 'H2', '4h': 'H4', '1d': 'D', '1w': 'W' };

  // v54 — bring-your-own OANDA API (chart settings → Data source). When the
  // user stores a personal token, every oanda.php request carries it as a
  // request header so the proxy rides the USER's API quota instead of the
  // site's shared token. Crypto needs no key; stocks/indices ride Yahoo.
  const OWN_OANDA_KEY = 'cx.oanda.own.v1';
  let ownHdrCache = null, ownHdrAt = 0;
  function ownOandaHeaders() {
    const now = Date.now();
    if (ownHdrCache !== null || (now - ownHdrAt) < 4000) {
      if (now - ownHdrAt < 4000) return ownHdrCache;
    }
    ownHdrAt = now;
    ownHdrCache = null;
    try {
      const o = JSON.parse(localStorage.getItem(OWN_OANDA_KEY) || 'null');
      if (o && o.on && o.key) {
        ownHdrCache = {
          'X-CX-Own-Key': String(o.key).slice(0, 96),
          'X-CX-Own-On': '1',
        };
        if (o.acct) ownHdrCache['X-CX-Own-Account'] = String(o.acct).slice(0, 32);
      }
    } catch (e) { ownHdrCache = null; }
    return ownHdrCache;
  }
  const OWN_H = () => {
    const h = oandaAuthHeaders();
    return h ? { headers: h } : {};
  };

  // v60.7.1 — broker-feed access token (api/passgate.php). The ACCESS
  // PASSWORD is verified SERVER-side; the device stores only the issued
  // HMAC token, which rides every oanda.php request as X-CX-Unlock.
  // Device-local, never included in settings backups (see ui.js).
  const UNLOCK_KEY = 'cx.oanda.unlock.v1';
  let unlockTokCache;             // undefined = not read yet, null = none
  function oandaUnlockToken() {
    if (unlockTokCache !== undefined) return unlockTokCache;
    unlockTokCache = null;
    try {
      const o = JSON.parse(localStorage.getItem(UNLOCK_KEY) || 'null');
      if (o && o.token && (!o.exp || o.exp > Date.now())) {
        unlockTokCache = String(o.token).slice(0, 128);
      } else if (o && o.token) {
        try { localStorage.removeItem(UNLOCK_KEY); } catch (e) { /* ignore */ }
      }
    } catch (e) { unlockTokCache = null; }
    return unlockTokCache;
  }
  /** Settings/tour unlock + removal re-evaluates the cached verdict. */
  function resetUnlockCache() { unlockTokCache = undefined; }
  /** v60.7.1 — auth headers for oanda.php: the own-key headers when the
   *  personal token is on, plus the unlock token when present. A NEW
   *  object every call — the own-key getter caches its instance. */
  function oandaAuthHeaders() {
    const h = Object.assign({}, ownOandaHeaders() || {});
    const t = oandaUnlockToken();
    if (t) h['X-CX-Unlock'] = t;
    return Object.keys(h).length ? h : null;
  }
  /** v60.7.1 — is the BROKER FEED active on this device? True when the
   *  user rides their own OANDA key, unlocked the default broker key with
   *  the access password, or is viewing the public embed (embeds keep the
   *  broker feed as usual by design). While true there is NO fallback:
   *  OANDA is the only feed for oanda-backed symbols. */
  function brokerFeedOn() {
    if (typeof window !== 'undefined' && window.__CX_EMBED__ === true) return true;
    return hasOwnOandaKey() || !!oandaUnlockToken();
  }

  /** v60.7 — is a personal OANDA token stored + enabled? The broker feed
   *  (loadOandaBars / the OANDA polls) runs for own-key devices, unlocked
   *  devices and the embed (brokerFeedOn above); everyone else rides the
   *  public chain (mapped Binance pair → Yahoo). */
  function hasOwnOandaKey() {
    const h = ownOandaHeaders();
    return !!(h && h['X-CX-Own-On'] === '1');
  }
  /** v60.7 — the public path an oanda symbol rides when the BROKER FEED
   *  is off (no own key, no access unlock, not the embed): 'binance'
   *  (mapped proxy pair), 'yahoo', or null when the instrument has no
   *  public feed at all (it then needs the key or the unlock). */
  function publicModeOf(sym) {
    if (brokerFeedOn()) return null;
    if (sym.binanceSymbol) return 'binance';
    if (sym.yahooSymbol) return 'yahoo';
    return null;
  }
  /** v60.7.1 — the proxy REJECTED our unlock token (the owner rotated the
   *  HMAC secret to revoke devices, or the local store was tampered):
   *  drop the dead token, re-declare the public modes and re-route this
   *  device on the spot instead of erroring forever. Returns true when
   *  the message was the unlock rejection. */
  function unlockRejected(msg) {
    if (!/Invalid access token/i.test(String(msg || ''))) return false;
    try { localStorage.removeItem(UNLOCK_KEY); } catch (e) { /* ignore */ }
    resetUnlockCache();
    for (const s of C.SYMBOLS) {
      if (s.source !== 'oanda') continue;
      const pm = publicModeOf(s);
      if (pm) feed.oandaMode.set(s.id, pm);
      else feed.oandaMode.delete(s.id);
      feed.oandaDownSince.delete(s.id);
    }
    scheduleRebuild();
    C.emit('feed-mode-changed', { id: C.state.symbolId, mode: 'public', reset: true });
    return true;
  }
  /** v60.7 — one rail quote from the mapped Binance pair's 24h ticker
   *  (futures-aware via pairFetch — the ticker shape is identical on fapi). */
  async function binanceTickerQuote(sym) {
    try {
      const r = await pairFetch(sym, (p) => '/ticker/24hr?symbol=' + encodeURIComponent(p), 8000);
      if (r && r.json && r.json.lastPrice) {
        emitQuote(sym.id, parseFloat(r.json.lastPrice), parseFloat(r.json.priceChangePercent), Date.now(),
          { high: parseFloat(r.json.highPrice), low: parseFloat(r.json.lowPrice) });
      }
    } catch (e) { /* next cycle */ }
  }

  async function loadOandaBars(sym, tf) {
    // NOTE: deliberately NOT gated by the OANDA circuit breaker — this path
    // only runs on user actions (symbol/tf switch, older-history scroll),
    // where one honest attempt beats a stale "cooling" verdict. The poll
    // loops check oandaCooling() on their own.
    const g = OANDA_GRAN[tf.id];
    if (!g) throw new Error('No OANDA granularity for ' + tf.id);
    const url = `${C.apiBase}oanda.php?instrument=${encodeURIComponent(sym.oandaSymbol)}&granularity=${g}&count=1000`;
    const r = await C.fetchJSON(url, 15000, OWN_H());
    if (!r.ok) throw new Error((r.json && r.json.error) || `OANDA error ${r.status}`);
    if (!r.json || !r.json.ok || !Array.isArray(r.json.candles)) throw new Error('Bad OANDA response');
    // v60.3 — the proxy already passes OANDA's per-candle volume through
    // (tick count — the standard volume estimate for forex/metals); keep
    // it so the Volume / VWAP studies work on broker-fed charts too.
    return r.json.candles.map((c) => ({
      time: c.time, open: c.open, high: c.high, low: c.low, close: c.close,
      volume: (c.volume != null && Number(c.volume) > 0) ? Number(c.volume) : undefined,
    }));
  }

  /** v60.7 — the default history source for oanda-backed markets: the
   *  mapped Binance pair (forex: the futures FX-rate contract via
   *  pairFetch, gold: spot PAXG), Yahoo beyond it. Returns null when the
   *  symbol has no mapped pair or Binance answers nothing usable — the
   *  caller then degrades to Yahoo or fails honestly. */
  async function loadBinanceFallbackBars(sym, tf) {
    if (!sym.binanceSymbol) return null;
    const r = await pairFetch(sym, (p) => `/klines?symbol=${encodeURIComponent(p)}&interval=${tf.binance}&limit=1000`, 12000);
    return (r && Array.isArray(r.json)) ? parseBinanceKlines(r.json) : null;
  }

  /** TASK 60 — shared OANDA-down chain: mapped Binance pair first, then
   *  Yahoo where mapped (gold never rides Yahoo). Extracted so the
   *  breaker-gated path and the honest-attempt catch reuse ONE chain.
   *  TASK 65 — when a seam bridge exists (this symbol was already live on
   *  OANDA before the outage) the loaded fallback history is shifted onto
   *  the broker's price level, and the recovered flag is armed so the next
   *  successful OANDA probe rebuilds the chart back to real broker data. */
  const seamMapBars = (rows, seam) => seam
    ? rows.map((b) => ({ time: b.time, open: b.open + seam, high: b.high + seam, low: b.low + seam, close: b.close + seam }))
    : rows;

  async function oandaFallbackChain(sym, tf) {
    // v60.7.1 — belt under the suspenders: while the BROKER FEED is active
    // (own key / access unlock / embed) the chart NEVER hands itself to a
    // public feed. Callers gate themselves; this guards every path.
    if (brokerFeedOn()) {
      throw new Error('OANDA feed unavailable — no fallback while the broker feed is active');
    }
    const seam = feed.oandaSeam.get(sym.id) || 0;
    const bf = await loadBinanceFallbackBars(sym, tf);
    if (bf) {
      feed.oandaMode.set(sym.id, 'binance');
      feed.recovered.set(sym.id, true); // next OANDA ok must rebuild the chart
      C.emit('feed-mode-changed', { id: sym.id, mode: 'binance', pair: sym.binanceSymbol }); // v60.7 — disclose the path immediately (default-public loads too)
      return seamMapBars(bf, seam);
    }
    if (!sym.yahooSymbol) {
      // Instruments without a Yahoo fallback (gold: the Yahoo feed is
      // the futures price and would interrupt the spot chart) fail
      // loudly instead of silently mixing sources.
      throw new Error('No data source for ' + sym.id + ' — OANDA unreachable and no fallback feed');
    }
    feed.oandaMode.set(sym.id, 'yahoo');
    feed.recovered.set(sym.id, true);
    C.emit('feed-mode-changed', { id: sym.id, mode: 'yahoo', pair: 'Yahoo' }); // v60.7
    return seamMapBars(await loadYahooBars(sym, tf), seam);
  }

  /** Current fallback-feed price for a symbol (mapped Binance pair first,
   *  else Yahoo meta). Used to compute the seam offset at switchover —
   *  null when the fallback feed itself is unreachable. */
  async function fetchFallbackPrice(sym) {
    if (sym.binanceSymbol) {
      const r = await pairFetch(sym, (p) => '/ticker/24hr?symbol=' + encodeURIComponent(p), 8000);
      if (r && r.json && r.json.lastPrice) return parseFloat(r.json.lastPrice);
      return null;
    }
    if (sym.yahooSymbol) {
      try {
        const url = `${C.apiBase}yahoo.php?symbol=${encodeURIComponent(sym.yahooSymbol)}&interval=5m&range=1d`;
        const r = await C.fetchJSON(url, 12000);
        if (r.ok && r.json) {
          const p = parseYahooChart(r.json);
          if (p.price != null) return p.price;
        }
      } catch (e) { /* fall through */ }
    }
    return null;
  }

  /** TASK 65 — switchover after the 30 s grace. Captures the seam offset
   *  BEFORE any fallback price can reach the chart, flips the data path,
   *  rebuilds the WS streams and tells the legend to disclose the bridge.
   *  Symbols with no fallback feed at all (some CFDs) just keep probing
   *  OANDA — the chart holds its last real bars until the broker answers.
   *  If the symbol is ALREADY bridged, this is a seam REPAIR pass: the
   *  first engage may have failed to snapshot the fallback price (fallback
   *  feed hiccup at exactly the wrong moment) — retry it on every failing
   *  poll until the bridge exists, then tell the chart to reload its
   *  history so the series picks up the corrected level. */
  async function engageFallback(sym, tfId) {
    // v60.7.1 — NO FALLBACK while the broker feed is active (owner rule):
    // broker-fed charts hold their last real bars and keep re-probing
    // OANDA every cycle (the legend shows 'Reconnecting…'). The public
    // default path dispatches directly and never reaches here.
    if (brokerFeedOn()) return;
    const cur = feed.oandaMode.get(sym.id);
    if (cur === 'binance' || cur === 'yahoo') {
      if (feed.oandaSeam.get(sym.id) || feed.oandaLastPrice.get(sym.id) == null ||
          feed.engaging.has(sym.id)) return;
      feed.engaging.add(sym.id);
      try {
        const fp = await fetchFallbackPrice(sym);
        if (fp != null && Number.isFinite(fp) && fp > 0) {
          feed.oandaSeam.set(sym.id, feed.oandaLastPrice.get(sym.id) - fp);
          C.emit('feed-mode-changed', { id: sym.id, mode: cur, pair: cur === 'yahoo' ? 'Yahoo' : (sym.binanceSymbol || ''), repair: true });
        }
      } finally {
        feed.engaging.delete(sym.id);
      }
      return;
    }
    if (feed.engaging.has(sym.id)) return;
    feed.engaging.add(sym.id);
    try {
      const lastOanda = feed.oandaLastPrice.get(sym.id);
      let seam = 0;
      if (lastOanda != null) {
        const fp = await fetchFallbackPrice(sym);
        if (fp != null && Number.isFinite(fp) && fp > 0) seam = lastOanda - fp;
      }
      if (sym.binanceSymbol) {
        feed.oandaSeam.set(sym.id, seam);
        feed.recovered.set(sym.id, true);
        feed.oandaMode.set(sym.id, 'binance');
        scheduleRebuild(); // WS ticker + kline streams take over (seamed)
        C.emit('feed-mode-changed', { id: sym.id, mode: 'binance', pair: sym.binanceSymbol });
      } else if (sym.yahooSymbol) {
        feed.oandaSeam.set(sym.id, seam);
        feed.recovered.set(sym.id, true);
        feed.oandaMode.set(sym.id, 'yahoo');
        C.emit('feed-mode-changed', { id: sym.id, mode: 'yahoo', pair: 'Yahoo' });
        pollYahooSymbol(sym, tfId, !!tfId);
      } else {
        return; // nothing to fall back to — stay on the broker probe
      }
    } finally {
      feed.engaging.delete(sym.id);
    }
  }

  /** Load historical bars for symbol+tf. Throws Error with a readable message.
   *  opts.honest — run one attempt against the broker feed even while the
   *  shared OANDA breaker (C.oandaDownUntil) is open. Chart loads (user
   *  actions) pass it; background scanners (trend.js) stay gated so an
   *  outage cannot turn into a 9-request burst on every refresh. */
  C.getKlines = async function (symbolId, tfId, opts) {
    const sym = C.getSymbol(symbolId);
    const tf = C.getTf(tfId);
    if (!sym || !tf) throw new Error('Unknown symbol or timeframe');
    const honest = !!(opts && opts.honest);

    if (sym.source === 'binance-spot' || sym.source === 'binance-fut') {
      // SPOT pairs show Binance spot prices. .P PERPETUAL pairs show
      // Binance USDⓈ-M futures prices — the perp is the product traders
      // actually trade and it drifts from spot (funding/basis) — so a perp
      // pair tries fapi first and only degrades to the spot mirrors + Yahoo
      // while fapi itself is unreachable. A spot pair NEVER touches
      // futures data (and a perp pair never defaults to it).
      if (sym.source === 'binance-fut') {
        const fb = await loadFuturesBars(sym, tf);
        if (fb) return fb;
      }
      // TASK 70 — chart-venue override: the user picked OKX/Bybit/Gate/
      // Bitget for THIS chart, so bars come from that venue's public
      // candle API (spot, or the venue's real perpetual for .P). If the
      // venue refuses (pair not listed / hiccup) the chart transparently
      // reverts to Binance for this load and announces it.
      const v0 = chartVenueId(sym);
      if (v0 !== 'binance' && C.VENUES) {
        try {
          const vb = await venueKlinesRetry(v0, sym, tf.id, null);
          if (vb && vb.length) return vb;
        } catch (e) {
          if (e && e.tfUnsupported) venueTfSkip(sym, v0, e);
          else venueRevert(sym, v0, e);
        }
      }
      const r = await binanceFetch(`/klines?symbol=${encodeURIComponent(sym.binanceSymbol)}&interval=${tf.binance}&limit=1000`, 12000);
      if (r.ok) return parseBinanceKlines(r.json);
      if (sym.yahooSymbol) return loadYahooBars(sym, tf);
      throw new Error(r.json && r.json.error ? String(r.json.error) : `Binance error ${r.status}`);
    }

    if (sym.source === 'oanda') {
      feed.yahooRange.delete(sym.id + ':' + tfId); // fresh history → older tracking resets
      // v60.7 — PUBLIC FEEDS BY DEFAULT: without the own OANDA key OR the
      // access unlock (chart settings → Data source) the broker feed is
      // never contacted; the chart rides the public chain — mapped Binance
      // pair first, then Yahoo — exactly the outage fallback chain, minus
      // the seam (there was never an OANDA price to bridge from).
      if (!brokerFeedOn()) {
        if (!sym.binanceSymbol && !sym.yahooSymbol) {
          throw new Error('No public data feed for ' + sym.id + ' — add your own OANDA API key or the access password in Chart settings → Data source');
        }
        return oandaFallbackChain(sym, tf);
      }
      // v60.7.1 — BROKER FEED, NO FALLBACK (owner rule): while the broker
      // feed is active OANDA is the ONLY feed for this symbol. A
      // breaker-open background load fails honestly instead of silently
      // swapping to a public feed.
      if (oandaCooling() && !honest) {
        throw new Error('OANDA feed is cooling down — the broker feed has no fallback by design; retry in a moment');
      }
      try {
        const bars = await loadOandaBars(sym, tf);
        oandaOk(sym.id);
        noteOandaOk();
        if (bars.length) noteOandaPrice(sym.id, bars[bars.length - 1].close);
        return bars;
      } catch (e) {
        if (!oandaSymLevel(e && e.message)) noteOandaFail();
        // v60.7.1 — a revoked/tampered unlock token heals: the device drops
        // the dead token and re-routes to the public chain immediately.
        if (unlockRejected(e && e.message)) return oandaFallbackChain(sym, tf);
        // v60.7.1 — no fallback: the error propagates honestly. The 6 s
        // poll keeps re-probing and the legend chip shows 'Reconnecting…'.
        throw e;
      }
    }

    // yahoo source
    feed.yahooRange.delete(symbolId + ':' + tfId); // fresh history → older tracking resets
    return loadYahooBars(sym, tf);
  };

  // ------------------------------------------------------------------
  // Older history (progressive back-loading)
  // ------------------------------------------------------------------
  /** Yahoo range ladder — each older-history step widens the range one
   *  notch; the chart prepends whatever lands strictly before the bars
   *  it already has. */
  const YAHOO_RANGE_STEPS = ['1d', '5d', '1mo', '3mo', '6mo', '1y', '2y', '5y', '10y', 'max'];

  async function loadYahooOlder(sym, tf, beforeTime) {
    const y = tf.yahoo;
    if (!y || !sym.yahooSymbol) return [];
    const key = sym.id + ':' + tf.id;
    const cur = feed.yahooRange.get(key) || y.range;
    const i = YAHOO_RANGE_STEPS.indexOf(cur);
    if (i === -1 || i >= YAHOO_RANGE_STEPS.length - 1) return []; // ladder exhausted
    try {
      const url = `${C.apiBase}yahoo.php?symbol=${encodeURIComponent(sym.yahooSymbol)}&interval=${encodeURIComponent(y.interval)}&range=${YAHOO_RANGE_STEPS[i + 1]}`;
      const r = await C.fetchJSON(url, 20000);
      if (!r.ok || !r.json) return [];
      feed.yahooRange.set(key, YAHOO_RANGE_STEPS[i + 1]);
      const parsed = parseYahooChart(r.json);
      return parsed.bars.filter((b) => b.time < beforeTime);
    } catch (e) {
      return [];
    }
  }

  /** One older batch (up to ~500 bars) that ends strictly BEFORE
   *  `beforeTime` (unix seconds) for symbol+tf. Resolves [] when the
   *  source has no more history. Mirrors C.getKlines' chain: broker
   *  proxy → mapped Binance pair → Yahoo. */
  C.getKlinesOlder = async function (symbolId, tfId, beforeTime) {
    const sym = C.getSymbol(symbolId);
    const tf = C.getTf(tfId);
    if (!sym || !tf || !beforeTime) return [];

    // Binance-fed (spot list, .P perp list, or an OANDA symbol currently
    // on its mapped pair)
    const isBina = sym.source === 'binance-spot' || sym.source === 'binance-fut';
    // TASK 65 — an OANDA symbol riding its mapped pair while bridged loads
    // its older history through Binance too, shifted by the same seam so
    // back-filled bars line up with the live (seamed) ones on screen.
    const oandaBridged = sym.source === 'oanda' && feed.oandaMode.get(sym.id) === 'binance';
    if (isBina || oandaBridged) {
      const seam = oandaBridged ? (feed.oandaSeam.get(sym.id) || 0) : 0;
      if (!sym.binanceSymbol) return [];
      // TASK 70 — venue-fed chart: older history pages from the venue too
      const vO = chartVenueId(sym);
      if (vO !== 'binance' && C.VENUES) {
        try {
          const vb = await venueKlinesRetry(vO, sym, tf.id, beforeTime);
          if (vb && vb.length) return seamMapBars(vb, seam);
        } catch (e) {
          if (e && e.tfUnsupported) venueTfSkip(sym, vO, e);
          else venueRevert(sym, vO, e);
        }
      }
      if (sym.source === 'binance-fut') { // perpetual: futures history first
        const fr = await fapiFetch(`/klines?symbol=${encodeURIComponent(sym.binanceSymbol)}&interval=${tf.binance}&limit=1500&endTime=${beforeTime * 1000 - 1}`, 12000);
        if (fr && fr.ok && Array.isArray(fr.json)) return seamMapBars(parseBinanceKlines(fr.json), seam);
      }
      // v60.7.2 — futures-aware for the mapped FX pairs too (pairFetch)
      const rOld = await pairFetch(sym, (p) => `/klines?symbol=${encodeURIComponent(p)}&interval=${tf.binance}&limit=1000&endTime=${beforeTime * 1000 - 1}`, 12000);
      if (rOld && Array.isArray(rOld.json)) return seamMapBars(parseBinanceKlines(rOld.json), seam);
      if (isBina && sym.yahooSymbol) return loadYahooOlder(sym, tf, beforeTime);
      return [];
    }

    if (sym.source === 'oanda') {
      // v60.7.1 — BROKER-FED devices load older history from OANDA only;
      // no public refill when the broker page is exhausted or failing.
      if (brokerFeedOn()) {
        const g = OANDA_GRAN[tf.id];
        if (g) {
          try {
            const url = `${C.apiBase}oanda.php?instrument=${encodeURIComponent(sym.oandaSymbol)}&granularity=${g}&count=2500&to=${beforeTime - 1}`;
            const r = await C.fetchJSON(url, 15000, OWN_H());
            if (r.ok && r.json && r.json.ok && Array.isArray(r.json.candles)) {
              noteOandaOk();
              return r.json.candles.map((c) => ({
                time: c.time, open: c.open, high: c.high, low: c.low, close: c.close,
                volume: (c.volume != null && Number(c.volume) > 0) ? Number(c.volume) : undefined,
              }));
            }
            // symbol-level failure must not extend the global breaker
            if (!oandaSymLevel(r.json && r.json.error)) noteOandaFail();
            if (unlockRejected(r.json && r.json.error)) return [];   // v60.7.1 — token revoked: re-routed, stop here
          } catch (e) {
            if (!oandaSymLevel(e && e.message)) noteOandaFail();
            if (unlockRejected(e && e.message)) return [];   // v60.7.1 — token revoked: re-routed, stop here
          }
        }
        return [];   // v60.7.1 — no fallback while the broker feed is active
      }
      // PUBLIC default: the mapped Binance pair (binance-mode symbols are
      // routed above) or Yahoo's range ladder.
      if (sym.binanceSymbol) {
        const rOld = await pairFetch(sym, (p) => `/klines?symbol=${encodeURIComponent(p)}&interval=${tf.binance}&limit=1000&endTime=${beforeTime * 1000 - 1}`, 12000);
        if (rOld && Array.isArray(rOld.json)) return parseBinanceKlines(rOld.json);
      }
      return loadYahooOlder(sym, tf, beforeTime);
    }

    // pure yahoo source
    return loadYahooOlder(sym, tf, beforeTime);
  };

  // ------------------------------------------------------------------
  // Live feeds
  // ------------------------------------------------------------------
  // Binance combined market-data streams. Port 9443 is the documented
  // default, but some networks / firewalls block it — on a failed
  // handshake we rotate through the alternates: the same host on the
  // standard HTTPS port, then Binance's official public market-data
  // mirror (different domain, rarely blocked when the main one is).
  const WS_HOSTS = [
    'wss://stream.binance.com:9443',
    'wss://stream.binance.com:443',
    'wss://data-stream.binance.vision:9443',
  ];

  // Optional relay for heavily restricted networks (e.g. whole regions
  // where every Binance domain is blocked): deploy the tiny free
  // Cloudflare Worker shipped in tools/cloudflare-worker/ (see the README
  // there), then paste your worker URL here, e.g.
  //   const WS_RELAY = 'wss://binance-relay.yourname.workers.dev';
  // (a trailing slash on the pasted URL is trimmed automatically; verify
  //  your deployment at https://<worker>/debug after pasting)
  // Empty (default) = connect to Binance directly.
  // NOTE: must be a ws:// or wss:// URL — the WebSocket constructor only
  // accepts those schemes (older browsers throw on https://).
  const WS_RELAY = 'wss://binance-relay.abdmat.workers.dev';
  // v50 — second relay in the chain: if the primary refuses a handshake
  // (transient isolate churn during a redeploy, a regional blip), the
  // endpoint rotation in connectWS() tries this one BEFORE falling back
  // to the direct Binance hosts — so a single bad relay can never again
  // leave a chart stuck on the loading screen. Whichever endpoint
  // completed the last handshake stays preferred until it fails
  // (pickSpotEndpoint), so healthy setups behave exactly as before.
  const WS_RELAY_BACKUP = 'wss://binance-relay.mrvector142005.workers.dev';

  const feed = {
    spotWS: null,
    spotStreams: '',
    spotHostIdx: 0,
    spotGoodIdx: null, // endpoint index that last opened successfully
    spotCool: new Map(), // endpoint idx -> ts until which it is skipped
    restHostIdx: 0,
    spotAlive: false,
    lastSpotFrame: 0,
    spotReconnectTimer: null,
    spotPollTimer: null,
    // futures socket (crypto perp streams)
    futWS: null,
    futStreams: '',
    futHostIdx: 0,
    futGoodIdx: null,
    futCool: new Map(),   // endpoint idx -> ts until which it is skipped
    futAlive: false,
    lastFutFrame: 0,
    futReconnectTimer: null,
    futPollTimer: null,
    // server-proxied feeds (OANDA + Yahoo)
    activeTimer: null,      // 6s  — active symbol fresh bars
    quoteTimer: null,       // 60s — rail quotes + daily open reference
    rebuildTimer: null,
    lastYahooEmit: new Map(), // key id:tf -> last bar time emitted
    oandaMode: new Map(),   // symId -> 'oanda' | 'binance' | 'yahoo' (data path in use)
    oandaDayOpen: new Map(),// symId -> daily candle open (for change %)
    recovered: new Map(),   // symId -> true when the next OANDA ok must trigger a rebuild
    yahooRange: new Map(),  // id:tf -> yahoo range token already used for older-history loading
    // TASK 65 — OANDA resilience state
    oandaDownSince: new Map(), // symId -> ts of the FIRST failure of the current outage episode
    oandaLastPrice: new Map(), // symId -> last REAL OANDA price seen (seam anchor)
    oandaSeam: new Map(),      // symId -> additive offset bridging fallback prices onto the OANDA level
    engaging: new Set(),       // symIds currently inside engageFallback (double-fire guard)
    // v52.2 — market-session state (weekend close)
    mktClosed: new Map(),         // symId -> true while the symbol's market is weekend-closed
    oandaClosedProbeAt: new Map(),// symId -> ts of the last 120 s closed-market probe
    oandaClosedQuoteAt: new Map(),// symId -> ts of the last closed-market rail-quote refresh
  };

  // --- OANDA seam bridge (TASK 65) --------------------------------------
  // While an OANDA symbol rides its fallback feed (mapped Binance pair or
  // Yahoo), every fallback price is shifted by a CONSTANT offset — the gap
  // between the last real OANDA price and the fallback price captured at
  // switchover. The chart therefore continues at the broker's price level
  // instead of jumping many pips the moment XAUTUSDT (whose premium
  // drifts around) takes over; when the broker answers again, real OANDA
  // prices resume and the bridge is dropped.
  function seamOffset(id) {
    const s = feed.oandaSeam.get(id);
    if (!s) return 0; // no bridge → zero overhead on crypto hot paths
    const sym = C.getSymbol(id);
    if (!sym || sym.source !== 'oanda') return 0;
    const m = feed.oandaMode.get(id);
    return (m === 'binance' || m === 'yahoo') ? s : 0;
  }

  function emitQuote(id, price, changePct, time, hl) {
    if (!Number.isFinite(price)) return;
    const seam = seamOffset(id);
    let chg = Number.isFinite(changePct) ? changePct : 0;
    if (seam) {
      price += seam;
      // keep the day-change coherent with the bridged level: measure
      // against the OANDA daily open shifted by the same seam
      const open = feed.oandaDayOpen.get(id);
      if (open) chg = ((price - (open + seam)) / (open + seam)) * 100;
    }
    const q = { id: id, price: price, changePct: chg, time: time || Date.now() };
    // optional day extremes (OANDA daily candle / Binance 24h ticker) —
    // shifted by the bridge seam too, so they match the quoted level
    if (hl && Number.isFinite(hl.high) && Number.isFinite(hl.low)) {
      q.high = hl.high + seam;
      q.low = hl.low + seam;
    }
    C.state.quotes[id] = q;
    C.emit('quote', q);
  }

  function emitKline(id, tf, b) {
    const seam = seamOffset(id);
    if (seam) b = { time: b.time, open: b.open + seam, high: b.high + seam, low: b.low + seam, close: b.close + seam,
      volume: b.volume };
    // v60.3 — volume rides the bus event too so live bars keep feeding
    // the Volume / VWAP / CVD studies between full reloads
    C.emit('kline', { id: id, tf: tf, time: b.time, open: b.open, high: b.high, low: b.low, close: b.close,
      volume: b.volume });
  }

  function emitStatus() {
    const binanceOK = feed.spotAlive || feed.spotPollTimer !== null ||
      feed.futAlive || feed.futPollTimer !== null;
    const serverOK =
      feed.activeTimer !== null || feed.quoteTimer !== null;
    C.emit('status', { binance: binanceOK, yahoo: serverOK });
  }

  // ---------------- Binance spot WS (crypto + Binance-fallback pairs) ---
  function binMode(sym) {
    // 'binance-spot' symbols are always Binance-fed; OANDA symbols switch
    // to their mapped Binance pair (feed.oandaMode = 'binance') whenever
    // the broker feed is unavailable. ('binance-fut' perp pairs never
    // ride the spot socket — they have their own futures feed.)
    if (sym.source === 'binance-spot') return true;
    return sym.source === 'oanda' && feed.oandaMode.get(sym.id) === 'binance';
  }

  function desiredStreams() {
    const parts = new Set();
    // SPOT socket: spot crypto pairs + oanda symbols running on their
    // mapped spot pair. Perp (.P / binance-fut) pairs and the oanda FX
    // pairs whose futures contract is the active rail ride the futures
    // socket exclusively (see desiredFutStreams); a futures-mapped FX
    // pair that is NOT listed falls back to its spot mirror here.
    for (const s of C.SYMBOLS) {
      if (!s.binanceSymbol || s.source === 'binance-fut') continue;
      if (s.binanceFut && binFutListed(s.binanceSymbol)) continue;   // futures socket
      if (binMode(s) && (s.watch || s.id === C.state.symbolId)) {
        // TASK 70 — a venue-fed ACTIVE symbol gets its quote from the
        // venue poller; Binance would fight it over the same chip.
        if (s.id === C.state.symbolId && chartVenueId(s) !== 'binance') continue;
        parts.add((s.binanceSpot || s.binanceSymbol).toLowerCase() + '@ticker');
      }
    }
    // active chart kline stream (spot socket; perp klines are futures)
    const active = C.getSymbol(C.state.symbolId);
    const tf = C.getTf(C.state.tf);
    if (active && active.binanceSymbol && active.source !== 'binance-fut' && binMode(active) && tf &&
        chartVenueId(active) === 'binance' && !(active.binanceFut && binFutListed(active.binanceSymbol))) {
      parts.add((active.binanceSpot || active.binanceSymbol).toLowerCase() + '@kline_' + tf.binance);
    }
    return Array.from(parts).join('/');
  }

  /** Detach + close the current spot socket without console noise.
   *  Closing a socket mid-handshake (readyState CONNECTING) makes browsers
   *  log a noisy "WebSocket is closed before the connection is established"
   *  error, so such a socket is closed only once the handshake settles; if
   *  it never settles the browser fails and closes it on its own. */
  function dropSpotWS() {
    const ws = feed.spotWS;
    if (!ws) return;
    feed.spotWS = null;
    ws.onclose = null;
    ws.onerror = null;
    ws.onmessage = null;
    if (ws.readyState === WebSocket.CONNECTING) {
      ws.addEventListener('open', () => { try { ws.close(); } catch (e) {} }, { once: true });
    } else {
      try { ws.close(); } catch (e) {}
    }
  }

  /** Pick the endpoint to dial: the one that last opened successfully,
   *  else round-robin from spotHostIdx — skipping endpoints that recently
   *  failed their handshake (60s cooldown) so one dead relay does not
   *  spam the console with errors every reconnect tick. */
  function pickSpotEndpoint(endpoints) {
    const now = Date.now();
    if (feed.spotGoodIdx !== null && !(feed.spotCool.get(feed.spotGoodIdx) > now)) {
      return feed.spotGoodIdx;
    }
    for (let k = 0; k < endpoints.length; k++) {
      const i = (feed.spotHostIdx + k) % endpoints.length;
      if (!(feed.spotCool.get(i) > now)) return i;
    }
    return feed.spotHostIdx % endpoints.length; // all cooling — try anyway
  }

  /** Shared stream parser for BOTH Binance sockets (spot + futures):
   *  the combined-stream envelope and the ticker/kline event shapes are
   *  identical, so one parser feeds quotes + klines from either socket.
   *  fut=true marks futures frames — spot BTCUSDT and the BTCUSDT.P perp
   *  share one upstream symbol, so the socket decides which catalog entry
   *  a frame belongs to. */
  function onBinanceStream(raw, fut) {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    const d = msg.data || msg; // combined or raw
    if (!d) return;
    // v60.7.2 — the futures socket also carries the oanda FX pairs mapped
    // to fapi contracts; the spot socket carries their spot MIRROR only
    // while the futures contract is not the active rail.
    const sym = C.SYMBOLS.find((s) => {
      const futSym = s.source === 'binance-fut' || (s.source === 'oanda' && s.binanceFut);
      if (fut) return futSym && s.binanceSymbol === d.s;
      if (s.source === 'binance-fut') return false;
      if (s.source === 'oanda' && s.binanceFut) {
        return !binFutListed(s.binanceSymbol) && s.binanceSpot === d.s;
      }
      return s.binanceSymbol === d.s;
    });
    if (!sym) return;
    if (d.e === 'ticker' || (d.c !== undefined && d.P !== undefined && !d.k)) {
      // TASK 70 — venue-fed active symbol: Binance frames are ignored so
      // the venue poller owns the quote (and there is no kline sub anyway)
      if (sym.id === C.state.symbolId && chartVenueId(sym) !== 'binance') return;
      emitQuote(sym.id, parseFloat(d.c), parseFloat(d.P), Date.now());
    } else if (d.e === 'kline' && d.k) {
      const k = d.k;
      emitKline(sym.id, tfIdFromBinance(k.i), {
        time: Math.floor(k.t / 1000), open: parseFloat(k.o), high: parseFloat(k.h),
        low: parseFloat(k.l), close: parseFloat(k.c), volume: parseFloat(k.v) || 0,
      });
    }
  }

  function connectWS() {
    connectFutWS(); // the futures socket (crypto) rebuilds alongside spot
    dropSpotWS();
    const streams = desiredStreams();
    if (!streams) return; // no streams

    // Unified endpoint list: the relay (if configured) is tried FIRST,
    // then the direct Binance chain — so a blocked or broken endpoint
    // never takes the whole feed down. The endpoint that last opened
    // successfully is preferred until it fails again. A pasted relay URL
    // with a trailing slash is trimmed here, otherwise the appended
    // '/stream' would produce '//stream' (the exact handshake failure
    // reported on binance-relay…workers.dev).
    const relays = [WS_RELAY, WS_RELAY_BACKUP]
      .filter(Boolean)
      .map((u) => u.replace(/\/+$/, ''));
    const endpoints = relays.length ? relays.concat(WS_HOSTS) : WS_HOSTS;
    const idx = pickSpotEndpoint(endpoints);
    const host = endpoints[idx % endpoints.length];
    const url = host + '/stream?streams=' + streams;

    let ws;
    // v52.5 — the constructor throws BEFORE any socket exists (a non-ws/wss
    // scheme, malformed URL), so onclose never fires; advance the rotation
    // index here too or a dead entry wedges the chain (the screener v52.3
    // lesson, applied to the chart feed).
    try { ws = new WebSocket(url); } catch (e) {
      feed.spotGoodIdx = null;
      feed.spotHostIdx = idx + 1;
      feed.spotCool.set(idx, Date.now() + 60000);
      scheduleReconnect();
      return;
    }
    feed.spotWS = ws;

    let opened = false;   // did THIS socket ever complete the handshake?
    let openedAt = 0;     // when did the handshake complete?
    ws.onopen = () => { opened = true; openedAt = Date.now(); feed.spotGoodIdx = idx; feed.spotAlive = true; feed.spotStreams = url; emitStatus(); };

    ws.onmessage = (ev) => {
      feed.lastSpotFrame = Date.now();
      onBinanceStream(ev.data, false);
    };

    ws.onclose = () => {
      const was = feed.spotAlive;
      feed.spotAlive = false;
      // A handshake that never completed — or a socket that died right
      // after opening (relay answered 101 then dropped) — marks the
      // endpoint bad: rotate away and skip it for a minute.
      if (!opened || (Date.now() - openedAt) < 5000) {
        feed.spotGoodIdx = null;
        feed.spotHostIdx = idx + 1;
        feed.spotCool.set(idx, Date.now() + 60000);
      }
      if (was) emitStatus();
      scheduleReconnect();
    };
    // NOTE: deliberately no ws.onerror handler. A socket that fails to
    // connect closes by itself (onclose runs). Calling close() from
    // onerror while the handshake is still pending makes browsers log a
    // noisy "closed before the connection is established" error.
  }

  // ---------------- Binance futures WS (perp pair streams) -------------
  // .P (binance-fut) pairs stream their tickers + klines from
  // fstream.binance.com (USDⓈ-M). The envelope is identical to spot, so
  // both sockets share onBinanceStream (kind-flagged). The spot relay is
  // NOT used here — it forwards stream.binance.com only — futures
  // connects direct, with the same endpoint rotation + 60s cooldown
  // pattern as the spot socket.
  const FUT_HOSTS = ['wss://fstream.binance.com:443', 'wss://fstream.binance.com:9443'];

  function desiredFutStreams() {
    const small = C.SYMBOLS.length <= 24;   // legacy core-8 terminal
    const parts = new Set();
    for (const s of C.SYMBOLS) {
      // v60.7.2 — the futures socket also carries the oanda FX pairs
      // mapped to fapi USDC contracts (only once the lazy probe has
      // marked the contract listed for this session).
      const futMapped = s.source === 'binance-fut' ||
        (s.source === 'oanda' && s.binanceFut && s.binanceSymbol && binFutListed(s.binanceSymbol));
      if (!futMapped || !s.binanceSymbol) continue;
      if (small || s.watch || s.id === C.state.symbolId) {
        // TASK 70 — venue-fed active perp: its quote comes from the venue
        if (s.id === C.state.symbolId && chartVenueId(s) !== 'binance') continue;
        parts.add(s.binanceSymbol.toLowerCase() + '@ticker');
      }
    }
    // active perp / futures-mapped FX chart kline stream
    const active = C.getSymbol(C.state.symbolId);
    const tf = C.getTf(C.state.tf);
    if (active && active.binanceSymbol && tf && chartVenueId(active) === 'binance' &&
        (active.source === 'binance-fut' ||
         (active.source === 'oanda' && active.binanceFut && binFutListed(active.binanceSymbol)))) {
      parts.add(active.binanceSymbol.toLowerCase() + '@kline_' + tf.binance);
    }
    return Array.from(parts).join('/');
  }

  function dropFutWS() {
    const ws = feed.futWS;
    if (!ws) return;
    feed.futWS = null;
    ws.onclose = null;
    ws.onerror = null;
    ws.onmessage = null;
    if (ws.readyState === WebSocket.CONNECTING) {
      ws.addEventListener('open', () => { try { ws.close(); } catch (e) {} }, { once: true });
    } else {
      try { ws.close(); } catch (e) {}
    }
  }

  function pickFutEndpoint(hosts) {
    const now = Date.now();
    if (feed.futGoodIdx !== null && !(feed.futCool.get(feed.futGoodIdx) > now)) {
      return feed.futGoodIdx;
    }
    for (let k = 0; k < hosts.length; k++) {
      const i = (feed.futHostIdx + k) % hosts.length;
      if (!(feed.futCool.get(i) > now)) return i;
    }
    return feed.futHostIdx % hosts.length; // all cooling — try anyway
  }

  function connectFutWS() {
    const streams = desiredFutStreams();
    // alive AND already carrying exactly these streams → keep the socket
    if (feed.futWS && feed.futAlive && streams === feed.futStreams) return;
    dropFutWS();
    if (!streams) return;
    const idx = pickFutEndpoint(FUT_HOSTS);
    const host = FUT_HOSTS[idx % FUT_HOSTS.length];
    let ws;
    // v52.5 — constructor throws before any socket exists: advance the
    // rotation index (see the spot catch above for the why).
    try { ws = new WebSocket(host + '/stream?streams=' + streams); } catch (e) {
      feed.futGoodIdx = null;
      feed.futHostIdx = idx + 1;
      feed.futCool.set(idx, Date.now() + 60000);
      scheduleFutReconnect();
      return;
    }
    feed.futWS = ws;
    feed.futStreams = streams;
    let opened = false;   // did THIS socket ever complete the handshake?
    let openedAt = 0;     // when did the handshake complete?
    ws.onopen = () => { opened = true; openedAt = Date.now(); feed.futGoodIdx = idx; feed.futAlive = true; emitStatus(); };
    ws.onmessage = (ev) => {
      feed.lastFutFrame = Date.now();
      onBinanceStream(ev.data, true);
    };
    ws.onclose = () => {
      const was = feed.futAlive;
      feed.futAlive = false;
      if (!opened || (Date.now() - openedAt) < 5000) {
        feed.futGoodIdx = null;
        feed.futHostIdx = idx + 1;
        feed.futCool.set(idx, Date.now() + 60000);
      }
      if (was) emitStatus();
      scheduleFutReconnect();
    };
  }

  function scheduleFutReconnect() {
    if (feed.futReconnectTimer) return;
    feed.futReconnectTimer = setTimeout(() => {
      feed.futReconnectTimer = null;
      connectFutWS();
    }, 3000);
  }

  const BINANCE_TF_TO_ID = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d' };
  function tfIdFromBinance(interval) { return BINANCE_TF_TO_ID[interval] || interval; }

  function scheduleReconnect() {
    if (feed.spotReconnectTimer) return;
    feed.spotReconnectTimer = setTimeout(() => {
      feed.spotReconnectTimer = null;
      connectWS();
    }, 3000);
  }

  // ---------------- Binance REST poll fallback (spot) ------------------
  async function pollSpotCycle() {
    // fallback when the spot WS is silent: spot crypto pairs + oanda
    // symbols on their mapped pair — futures-aware (pairFetch sends the
    // FX contracts to fapi, everything else to the spot mirrors); perp
    // pairs poll futures below
    const active = C.getSymbol(C.state.symbolId);
    const tf = C.getTf(C.state.tf);
    const small = C.SYMBOLS.length <= 24;
    try {
      const sources = C.SYMBOLS.filter((x) =>
        x.binanceSymbol && x.source !== 'binance-fut' && (
          (x.source === 'oanda' && (feed.oandaMode.get(x.id) === 'binance' || publicModeOf(x) === 'binance')) ||
          (x.source === 'binance-spot' && (small || x.watch || x.id === (active && active.id)))));
      for (const s of sources) {
        // TASK 70 — venue-fed active symbol is polled by the venue cycle
        if (s.id === (active && active.id) && chartVenueId(s) !== 'binance') continue;
        const r = await pairFetch(s, (p) => '/ticker/24hr?symbol=' + encodeURIComponent(p), 8000);
        if (r && r.json && r.json.lastPrice) {
          emitQuote(s.id, parseFloat(r.json.lastPrice), parseFloat(r.json.priceChangePercent), Date.now());
        }
      }
      if (active && active.binanceSymbol && active.source !== 'binance-fut' && binMode(active) && tf &&
          chartVenueId(active) === 'binance') {
        const r = await pairFetch(active, (p) => `/klines?symbol=${encodeURIComponent(p)}&interval=${tf.binance}&limit=2`, 8000);
        if (r && Array.isArray(r.json) && r.json.length) {
          const row = r.json[r.json.length - 1];
          emitKline(active.id, tf.id, {
            time: Math.floor(Number(row[0]) / 1000), open: Number(row[1]), high: Number(row[2]),
            low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]) || 0,
          });
        }
      }
    } catch (e) { /* retry next cycle */ }
  }

  // ---------------- Binance futures REST poll fallback (perp) ----------
  async function pollFutCycle() {
    // fallback when the futures WS is silent: .P perp tickers (futures
    // first, spot mirror as a keep-alive fallback) + fresh bars for the
    // active perp chart
    const active = C.getSymbol(C.state.symbolId);
    const tf = C.getTf(C.state.tf);
    const small = C.SYMBOLS.length <= 24;
    try {
      const sources = C.SYMBOLS.filter((x) =>
        x.source === 'binance-fut' && x.binanceSymbol && (small || x.watch || x.id === (active && active.id)));
      for (const s of sources) {
        // TASK 70 — venue-fed active perp is polled by the venue cycle
        if (s.id === (active && active.id) && chartVenueId(s) !== 'binance') continue;
        let q = null;
        const fr = await fapiFetch(`/ticker/24hr?symbol=${encodeURIComponent(s.binanceSymbol)}`, 8000);
        if (fr && fr.ok && fr.json && fr.json.lastPrice) q = fr.json;
        if (!q) { // futures refused — a spot mirror keeps the chip alive
          const r = await binanceFetch(`/ticker/24hr?symbol=${encodeURIComponent(s.binanceSymbol)}`, 8000);
          if (r.ok && r.json && r.json.lastPrice) q = r.json;
        }
        if (q) emitQuote(s.id, parseFloat(q.lastPrice), parseFloat(q.priceChangePercent), Date.now());
      }
      if (active && active.source === 'binance-fut' && active.binanceSymbol && tf &&
          chartVenueId(active) === 'binance') {
        let rows = null;
        const fr = await fapiFetch(`/klines?symbol=${encodeURIComponent(active.binanceSymbol)}&interval=${tf.binance}&limit=2`, 8000);
        if (fr && fr.ok && Array.isArray(fr.json)) rows = fr.json;
        if (!rows) {
          const r = await binanceFetch(`/klines?symbol=${encodeURIComponent(active.binanceSymbol)}&interval=${tf.binance}&limit=2`, 8000);
          if (r.ok && Array.isArray(r.json)) rows = r.json;
        }
        if (rows && rows.length) {
          const row = rows[rows.length - 1];
          emitKline(active.id, tf.id, {
            time: Math.floor(Number(row[0]) / 1000), open: Number(row[1]), high: Number(row[2]),
            low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]) || 0,
          });
        }
      }
    } catch (e) { /* retry next cycle */ }
  }

  // watchdog: start/stop the futures poll depending on WS liveness
  setInterval(() => {
    const hasCrypto = C.SYMBOLS.some((s) => s.source === 'binance-fut' && s.binanceSymbol);
    const futSilent = !feed.futAlive || (Date.now() - feed.lastFutFrame > 12000);
    if (hasCrypto && futSilent && feed.futPollTimer === null) {
      feed.futPollTimer = setInterval(pollFutCycle, 6000);
      pollFutCycle();
      emitStatus();
    } else if ((!futSilent || !hasCrypto) && feed.futPollTimer !== null) {
      clearInterval(feed.futPollTimer);
      feed.futPollTimer = null;
      emitStatus();
    }
  }, 5000);

  // watchdog: start/stop the spot poll depending on WS liveness
  setInterval(() => {
    const spotSilent = !feed.spotAlive || (Date.now() - feed.lastSpotFrame > 12000);
    if (spotSilent && feed.spotPollTimer === null) {
      feed.spotPollTimer = setInterval(pollSpotCycle, 6000);
      pollSpotCycle();
      emitStatus();
    } else if (!spotSilent && feed.spotPollTimer !== null) {
      clearInterval(feed.spotPollTimer);
      feed.spotPollTimer = null;
      emitStatus();
    }
  }, 5000);

  // ---------------- Funding rates (perp pairs) -------------------------
  // Binance USDⓈ-M perpetuals charge funding every 8h (some symbols 4h
  // or 1h): longs pay shorts when the rate is positive, shorts pay longs
  // when it is negative. fapi /premiumIndex returns the CURRENT funding
  // rate, the mark/index prices and the next settlement time — exactly
  // what a perp trader needs to see next to the futures price.
  // Polled on a slow 60s cycle (funding barely moves between settlements)
  // and pushed on the bus as 'funding' for the legend chip, pane chips
  // and funding alerts:
  //   C.state.funding[symId] = { rate, next, mark, index, at }
  //   'funding' { id, rate, next, mark, index, at }
  // rate is the raw decimal (0.0001 === 0.01% per interval), next is the
  // unix-ms timestamp of the next settlement. Browser-direct to fapi,
  // same as every other futures call (never mixed with spot data).
  C.state.funding = {};

  function fundingTargets() {
    // visible perps (small catalog / watched / active) + any perp that
    // has an active funding alert — alerts must keep evaluating even
    // when the instrument is not charted (alerts.js publishes the list)
    const small = C.SYMBOLS.length <= 24;
    const activeId = C.state.symbolId;
    const alerted = Array.isArray(C.alertSymbols) ? C.alertSymbols : [];
    return C.SYMBOLS.filter((s) => s.source === 'binance-fut' && s.binanceSymbol &&
      (small || s.watch || s.id === activeId || alerted.indexOf(s.id) !== -1));
  }

  function emitFunding(id, row, now) {
    const rate = parseFloat(row.lastFundingRate);
    if (!Number.isFinite(rate)) return;
    const f = {
      rate: rate,
      next: Number(row.nextFundingTime) || 0,
      mark: parseFloat(row.markPrice),
      index: parseFloat(row.indexPrice),
      at: now,
    };
    C.state.funding[id] = f;
    C.emit('funding', Object.assign({ id: id }, f));
  }

  async function pollFunding() {
    // background tabs: browsers throttle timers to ~1/min but keep running
    // them, so the funding cycle stays alive while any funding alert is
    // armed — otherwise the alert would never see a fresh rate until the
    // tab is visible again. With no alerts armed we skip to save quota.
    const alertedIds = Array.isArray(C.alertSymbols) ? C.alertSymbols : [];
    if (document.hidden && !alertedIds.length) return; // background tab, nothing to watch
    const targets = fundingTargets();
    if (!targets.length) return;
    const now = Date.now();
    if (targets.length <= 4) {
      // a handful of symbols — tiny per-symbol calls
      for (const s of targets) {
        // TASK 70 — venue-fed active perp gets funding from its venue
        if (s.id === C.state.symbolId && chartVenueId(s) !== 'binance') continue;
        const r = await fapiFetch('/premiumIndex?symbol=' + encodeURIComponent(s.binanceSymbol), 8000);
        if (r && r.ok && r.json && r.json.symbol) emitFunding(s.id, r.json, now);
      }
      return;
    }
    // bigger set — one batch request covers every USDⓈ-M symbol at once
    const r = await fapiFetch('/premiumIndex', 12000);
    if (r && r.ok && Array.isArray(r.json)) {
      for (const s of targets) {
        if (s.id === C.state.symbolId && chartVenueId(s) !== 'binance') continue;
        const row = r.json.find((x) => x.symbol === s.binanceSymbol);
        if (row) emitFunding(s.id, row, now);
      }
    }
  }

  // ==================================================================
  // TASK 70 — chart feed venue (OKX / Bybit / Gate.io / Bitget)
  // ==================================================================
  // ui.js renders the picker; THIS side owns the choice and its effects.
  // The selection is per symbol id, persisted in localStorage, defaulting
  // to Binance. While a symbol's venue ≠ binance: getKlines/getKlinesOlder
  // load bars via C.VENUES, pollVenueCycle (5 s) refreshes the active
  // chart's quote + newest bar (and funding on perps every ~60 s), and
  // every Binance path for that symbol (WS ticker/kline, poll cycles,
  // fapi funding) is silenced so exactly one feed owns each pixel.
  // A failed venue load reverts the choice to Binance and emits
  // 'venue-changed' with reverted:true — the UI flashes the chip.
  const VENUE_LS = 'corex.chartVenue.v1';
  const venueSel = (() => {
    try { return JSON.parse(localStorage.getItem(VENUE_LS) || '{}') || {}; }
    catch (e) { return {}; }
  })();
  function venueSave() {
    try { localStorage.setItem(VENUE_LS, JSON.stringify(venueSel)); } catch (e) { /* private mode */ }
  }
  function chartVenueId(sym) {
    if (!sym || (sym.source !== 'binance-spot' && sym.source !== 'binance-fut')) return 'binance';
    if (!C.VENUES) return 'binance';                 // adapter missing (old cache) — Binance
    const v = venueSel[sym.id];
    return (v && C.VENUES.byId(v) && v !== 'binance') ? v : 'binance';
  }
  function venueRevert(sym, v, e) {
    try { console.info('[venue] revert', v, '→', sym.id, '-', (e && e.message) || 'venue error'); } catch (_) { /* */ }
    delete venueSel[sym.id];
    venueSave();
    C.emit('venue-changed', { id: sym.id, venue: 'binance', requested: v, reverted: true,
      message: (e && e.message) || 'venue error' });
  }
  /** v52 — the venue simply has no candles for the CURRENT timeframe
   *  (e.g. no 1s anywhere but Binance). That is not a venue failure: keep
   *  the stored choice (it re-engages the moment the user picks a
   *  supported tf) — only this load rides Binance. */
  function venueTfSkip(sym, v, e) {
    try { console.info('[venue] tf-skip', v, sym.id, '-', (e && e.message) || 'tf unsupported'); } catch (_) { /* */ }
    C.emit('venue-changed', { id: sym.id, venue: 'binance', requested: v, reverted: true,
      tfSkip: true, message: (e && e.message) || 'tf unsupported' });
  }
  /** v52 — one retry for TRANSIENT venue failures (rate limit / 5xx /
   *  network hiccup) before reverting: a single 429 during a refresh must
   *  not permanently kick the chart back to Binance. Structural failures
   *  (pair not listed, unsupported tf, 404) revert immediately. */
  function venueErrStructural(e) {
    const m = String((e && e.message) || '');
    return /does not list|has no |Unknown venue|HTTP 40[134]/i.test(m);
  }
  async function venueKlinesRetry(v, sym, tfId, beforeSec) {
    try { return await C.VENUES.klines(v, sym, tfId, beforeSec); }
    catch (e1) {
      if (venueErrStructural(e1) || !C.VENUES) throw e1;
      await new Promise((res) => setTimeout(res, 900));   // brief backoff, then one retry
      return await C.VENUES.klines(v, sym, tfId, beforeSec);
    }
  }
  C.chartVenue = {
    /** effective venue for a symbol id — 'binance' unless a supported
     *  override is stored (crypto sources only). */
    get(symId) { return chartVenueId(C.getSymbol(symId)); },
    /** stored choice even when unsupported (UI label reasons) */
    requested(symId) { return venueSel[symId] || 'binance'; },
    set(symId, v) {
      const sym = C.getSymbol(symId);
      if (!sym) return;
      if (!v || v === 'binance') delete venueSel[sym.id];
      else if (C.VENUES && C.VENUES.byId(v) && v !== 'binance') venueSel[sym.id] = v;
      else return;
      venueSave();
      C.emit('venue-changed', { id: sym.id, venue: chartVenueId(sym) });
    },
  };

  // live poll for the venue-fed ACTIVE chart — quote + newest bar every
  // cycle, perp funding on a slow lane (~60 s; funding barely moves)
  let venueFundTick = 0;
  async function pollVenueCycle() {
    const active = C.getSymbol(C.state.symbolId);
    const tf = C.getTf(C.state.tf);
    if (!active || !tf) return;
    const v = chartVenueId(active);
    if (v === 'binance' || !C.VENUES) return;
    try {
      const q = await C.VENUES.ticker(v, active);
      if (q && Number.isFinite(q.price)) emitQuote(active.id, q.price, q.pct || 0, Date.now());
    } catch (e) { /* quote poll hiccups are tolerated; bars next cycle */ }
    try {
      const rows = await C.VENUES.last(v, active, tf.id);
      if (rows && rows.length) emitKline(active.id, tf.id, rows[rows.length - 1]);
    } catch (e) { /* retry next cycle */ }
    if (active.source === 'binance-fut' && (venueFundTick++ % 12) === 0) {
      try {
        const f = await C.VENUES.funding(v, active);
        if (f && Number.isFinite(f.rate)) {
          const obj = { rate: f.rate, next: f.next || 0, mark: f.mark, index: f.index, at: Date.now() };
          C.state.funding[active.id] = obj;
          C.emit('funding', Object.assign({ id: active.id }, obj));
        }
      } catch (e) { /* next slow cycle */ }
    }
  }
  setInterval(() => { try { pollVenueCycle(); } catch (e) { /* never die */ } }, 5000);

  // ---------------- market session (OANDA weekend close) ---------------
  // v52.2 — OANDA FX, metals and the commodity / index / share CFDs all
  // halt for the weekend: Friday 17:00 America/New_York → Sunday 17:00
  // (the FX week's open). Crypto CFDs (BTC_USD …) trade 24/7 and are
  // excluded. The daily ~17:00-18:00 ET maintenance hour is deliberately
  // NOT modeled: a few instruments break at different minutes and a wrong
  // "closed" would print a false badge against an open market — that hour
  // stays covered by the proxy's always-on micro-caches.
  // Purpose: stop burning proxy hits (the InfinityFree daily-hit budget is
  // the real capacity ceiling) for bars and quotes that CANNOT move, while
  // history, indicators, bar replay and the backtester stay fully usable —
  // analysis is never gated on the live feed.
  const OANDA_247_RE = /^(BTC|ETH|XRP|LTC|BCH|EOS|NEO|XLM|IOT|DOT|ADA|DOGE)_/;
  const CLOSED_PROBE_MS = 120 * 1000;     // reopen self-check while closed
  const CLOSED_QUOTE_MS = 10 * 60 * 1000; // rail-quote refresh while closed
  let mktMemo = { at: 0, closed: false, reopenAt: 0 };

  function etParts(ms) {
    const p = {};
    for (const x of new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    }).formatToParts(new Date(ms))) {
      if (x.type === 'weekday') p.wd = x.value;
      else if (x.type === 'hour') p.h = +x.value;
      else if (x.type === 'minute') p.m = +x.value;
    }
    return p;
  }

  function oandaWeekendClosed(ms) {
    const t = etParts(ms);
    const mins = t.h * 60 + t.m;
    return t.wd === 'Sat' ||
           (t.wd === 'Fri' && mins >= 17 * 60) ||
           (t.wd === 'Sun' && mins < 17 * 60);
  }

  /** Next Sunday 17:00 ET strictly after `ms` (0 when Intl is missing). */
  function nextWeekendOpen(ms) {
    try {
      const offAt = (t) => {
        const p = {};
        for (const x of new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric',
          hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
        }).formatToParts(new Date(t))) {
          if (x.type === 'year') p.y = +x.value;
          else if (x.type === 'month') p.mo = +x.value;
          else if (x.type === 'day') p.d = +x.value;
          else if (x.type === 'hour') p.h = +x.value;
          else if (x.type === 'minute') p.mi = +x.value;
          else if (x.type === 'second') p.s = +x.value;
        }
        return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000;
      };
      const b = {};
      for (const x of new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric',
      }).formatToParts(new Date(ms))) {
        if (x.type === 'year') b.y = +x.value;
        else if (x.type === 'month') b.mo = +x.value;
        else if (x.type === 'day') b.d = +x.value;
      }
      for (let i = 0; i <= 7; i++) {
        const wall = Date.UTC(b.y, b.mo - 1, b.d + i, 17, 0, 0);
        let t = wall - offAt(wall);
        t = wall - offAt(t);                     // second pass over DST edges
        if (t > ms + 30000 &&
            new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' })
              .format(new Date(t)) === 'Sun') return t;
      }
    } catch (e) { /* no Intl — the badge just shows without a reopen time */ }
    return 0;
  }

  function oandaWeekendState(ms) {
    if (ms - mktMemo.at < 20000) return mktMemo;   // 20 s memo — several pollers share it
    const closed = oandaWeekendClosed(ms);
    mktMemo = { at: ms, closed, reopenAt: closed ? nextWeekendOpen(ms) : 0 };
    return mktMemo;
  }

  /** Public session view for ui.js / flowdata.js / trend.js. */
  C.marketSession = function (symId) {
    const res = { feed: 'other', closed: false, reopenAt: 0 };
    const sym = C.getSymbol(symId);
    if (!sym || sym.source !== 'oanda') return res;
    res.feed = 'oanda';
    if (OANDA_247_RE.test(sym.oandaSymbol || sym.id)) return res;   // crypto CFD: 24/7
    const s = oandaWeekendState(Date.now());
    res.closed = s.closed;
    res.reopenAt = s.reopenAt;
    return res;
  };

  // ---------------- OANDA polling (via PHP proxy) ----------------------
  // TASK 65 — 30 s grace: a failed poll NEVER switches the feed by itself.
  // The first failure timestamps the outage episode; only when failures
  // keep coming for OANDA_GRACE_MS continuously does the caller engage the
  // bridged fallback. A single flaky poll (or a 10 s hiccup) therefore
  // never moves the chart off the broker feed — it just holds the last
  // OANDA bar while the poll keeps running at its normal speed.
  const OANDA_GRACE_MS = 30 * 1000;

  function oandaFail(symId) {
    const now = Date.now();
    const since = feed.oandaDownSince.get(symId);
    if (!since) {
      feed.oandaDownSince.set(symId, now);
      return false;
    }
    return (now - since) >= OANDA_GRACE_MS;
  }

  function oandaOk(symId) {
    feed.oandaDownSince.delete(symId);
    feed.oandaMode.set(symId, 'oanda');
    feed.oandaSeam.delete(symId); // broker prices are real again — drop the bridge
  }

  /** Remember the last REAL OANDA price — the anchor the seam bridge uses
   *  to keep fallback prices at the broker's level. */
  function noteOandaPrice(symId, price) {
    if (Number.isFinite(price)) feed.oandaLastPrice.set(symId, price);
  }

  /** Symbol-level OANDA failure: the broker (proxy) answered but does not
   *  carry THIS instrument — HTTP 404 upstream / invalid instrument. Such a
   *  failure must NOT open the global circuit breaker: that would park every
   *  OTHER supported symbol on its fallback feed for 5 minutes (the
   *  "switched from Apple to SPX500 and it stayed on Binance" bug). */
  function oandaSymLevel(msg) {
    msg = String(msg || '');
    return /HTTP 404/.test(msg) || /Invalid instrument/i.test(msg) ||
           /INVALID_INSTRUMENT/i.test(msg) ||
           /No OANDA granularity/.test(msg); // client-side TF gap (1s on OANDA) — NOT a broker outage
  }

  // --- OANDA circuit breaker -------------------------------------------
  // When the broker proxy is unusable (not configured / down / blocked),
  // stop hammering it: any failure puts every OANDA request on a 5-minute
  // cooldown and the app silently runs on its fallback feeds (mapped
  // Binance pair first, then Yahoo) until the cooldown expires.
  const OANDA_COOLDOWN_MS = 5 * 60 * 1000;
  function oandaCooling() { return (C.oandaDownUntil || 0) > Date.now(); }
  function noteOandaFail() { C.oandaDownUntil = Date.now() + OANDA_COOLDOWN_MS; }
  function noteOandaOk() { C.oandaDownUntil = 0; }

  /** Fresh bars for the ACTIVE oanda symbol (6s cycle) — v52.2 weekend
   *  gate in front: while the market is closed the real poll only runs as
   *  a 120 s self-check (clock drift / early reopen insurance), and the
   *  resume path schedules one full rebuild the moment the session
   *  reopens. A bridged fallback feed (crypto proxies trade 24/7) keeps
   *  its own cadence — only the OANDA request is gated. */
  async function pollOandaActive(sym, tfId) {
    if (!brokerFeedOn()) return;   // v60.7 — public-feed default: never probe the broker without a key or unlock
    const ses = C.marketSession(sym.id);
    if (ses.closed) { oandaClosedTick(sym, tfId, ses); return; }
    if (feed.mktClosed.get(sym.id)) {
      // closed → open transition: refresh history (the new session may
      // have opened with fresh bars) and let the 6 s poll take over again.
      feed.mktClosed.set(sym.id, false);
      feed.recovered.set(sym.id, true);
      scheduleRebuild();
      C.emit('market-closed', { id: sym.id, closed: false, reopenAt: 0 });
    }
    return pollOandaFresh(sym, tfId);
  }

  /** Weekend close: emit the state once, then probe slowly. History,
   *  indicators, replay and the backtester are unaffected — they run off
   *  the already-loaded bars, which stay valid for the whole close. */
  function oandaClosedTick(sym, tfId, ses) {
    if (!feed.mktClosed.get(sym.id)) {
      feed.mktClosed.set(sym.id, true);
      feed.oandaDownSince.delete(sym.id);   // a scheduled close is not an outage
      C.emit('market-closed', { id: sym.id, closed: true, reopenAt: ses.reopenAt });
    }
    const now = Date.now();
    if (now - (feed.oandaClosedProbeAt.get(sym.id) || 0) < CLOSED_PROBE_MS) return;
    feed.oandaClosedProbeAt.set(sym.id, now);
    pollOandaFresh(sym, tfId).catch(() => { /* next probe */ });
  }

  /** The actual fresh-bars request — the fast OANDA recovery probe while
   *  the symbol rides its fallback feed: the request below IS the poll
   *  (TASK 65 — no breaker gate, same speed), so the broker is re-checked
   *  every cycle and the chart hops back to real OANDA data within
   *  seconds of it answering. */
  async function pollOandaFresh(sym, tfId) {
    try {
      const g = OANDA_GRAN[tfId];
      const url = `${C.apiBase}oanda.php?instrument=${encodeURIComponent(sym.oandaSymbol)}&granularity=${g}&count=3`;
      const r = await C.fetchJSON(url, 12000, OWN_H());
      if (!r.ok || !r.json || !r.json.ok || !Array.isArray(r.json.candles) || !r.json.candles.length) {
        throw new Error((r.json && r.json.error) || 'bad response');
      }
      oandaOk(sym.id);
      noteOandaOk();
      const bars = r.json.candles;
      noteOandaPrice(sym.id, bars[bars.length - 1].close);
      if (feed.recovered.get(sym.id)) {
        feed.recovered.set(sym.id, false);
        scheduleRebuild(); // broker feed is back — restore OANDA streams
        C.emit('feed-mode-changed', { id: sym.id, mode: 'oanda', pair: sym.oandaSymbol });
      }
      // emit the last 2 bars (covers bar-open rollover + intra-bar updates)
      const key = sym.id + ':' + tfId;
      const lastEmitted = feed.lastYahooEmit.get(key) || 0;
      const tail = bars.slice(-2);
      let lastBar = null;
      for (const b of tail) {
        if (b.time >= lastEmitted) emitKline(sym.id, tfId, b);
        lastBar = b;
      }
      if (tail.length) feed.lastYahooEmit.set(key, tail[tail.length - 1].time);
      // live quote from the freshest bar; change % against the daily open
      if (lastBar) {
        const open = feed.oandaDayOpen.get(sym.id);
        const chg = open ? ((lastBar.close - open) / open) * 100 : 0;
        emitQuote(sym.id, lastBar.close, chg, Date.now());
      }
    } catch (e) {
      if (!oandaSymLevel(e && e.message)) noteOandaFail();
      // v60.7.1 — revoked token: the device just re-routed to the public
      // chain (unlockRejected) — the public dispatch owns the poll now.
      if (unlockRejected(e && e.message)) return;
      // TASK 65 — hold the broker feed through short hiccups; only a full
      // 30 s of continuous failures hands the chart to the bridged fallback
      // v52.2 — EXCEPT while the market is weekend-closed: a probe failure
      // then must NOT hand the chart to a live fallback feed (a crypto
      // proxy would keep ticking against a closed market) — frozen broker
      // bars are the honest state, and the 6 s path re-engages the normal
      // fallback logic 30 s into a REAL outage after the reopen.
      if (oandaFail(sym.id) && !feed.mktClosed.get(sym.id)) engageFallback(sym, tfId);
    }
  }

  /** Rail quote for one oanda symbol from the daily candle (60s cycle).
   *  The current daily candle's close IS the live price, and its open
   *  gives us the day change %. */
  async function pollOandaQuote(sym) {
    if (!brokerFeedOn()) return;   // v60.7 — public-feed default: rail quotes come from the public dispatch
    // v52.2 — weekend gate: the daily candle cannot move while closed.
    // Keep the rail seeded (a first visit during the close still gets
    // Friday's close + day open from the one allowed fetch) but refresh
    // it only every 10 minutes instead of on every sweep.
    const ses = C.marketSession(sym.id);
    if (ses.closed) {
      const at = feed.oandaClosedQuoteAt.get(sym.id) || 0;
      if (Date.now() - at < CLOSED_QUOTE_MS) return;
      feed.oandaClosedQuoteAt.set(sym.id, Date.now());
    }
    if (oandaCooling()) {
      // Breaker open (the active chart's 6s probe owns it now) — keep the
      // rail quote ALIVE on the bridged fallback instead of freezing it.
      // v52.2 — not while the market is closed: engaging a live fallback
      // against a closed market would drift the rail away from the
      // broker's last price; the quote stays at Friday's close.
      if (!ses.closed) engageFallback(sym, null);
      return;
    }
    try {
      const url = `${C.apiBase}oanda.php?instrument=${encodeURIComponent(sym.oandaSymbol)}&granularity=D&count=2`;
      const r = await C.fetchJSON(url, 12000, OWN_H());
      if (!r.ok || !r.json || !r.json.ok || !Array.isArray(r.json.candles) || !r.json.candles.length) {
        throw new Error((r.json && r.json.error) || 'bad response');
      }
      oandaOk(sym.id);
      noteOandaOk();
      const last = r.json.candles[r.json.candles.length - 1];
      noteOandaPrice(sym.id, last.close);
      feed.oandaDayOpen.set(sym.id, last.open);
      const chg = last.open ? ((last.close - last.open) / last.open) * 100 : 0;
      // the daily candle already carries the day's high/low — pass them
      // through so the top-bar hover card shows the real 24h range
      emitQuote(sym.id, last.close, chg, last.complete ? last.time * 1000 : Date.now(), { high: last.high, low: last.low });
    } catch (e) {
      if (!oandaSymLevel(e && e.message)) noteOandaFail();
      // v60.7.1 — revoked token: re-routed; the public dispatch owns it now.
      if (unlockRejected(e && e.message)) return;
      // 30 s grace, then the same bridged switchover the chart uses.
      // v52.2 — NOT while the market is weekend-closed: two failures 30 s
      // apart (one probe + one throttled quote) must not hand a closed
      // chart to a live fallback feed — frozen broker bars + the badge
      // are the honest state; the normal logic resumes at the reopen.
      if (oandaFail(sym.id) && !C.marketSession(sym.id).closed) engageFallback(sym, null);
    }
  }

  // ---------------- Yahoo polling (via PHP proxy) ----------------------
  async function pollYahooSymbol(sym, tfForChart, withBars) {
    if (!sym.yahooSymbol) return false; // no Yahoo fallback for this instrument
    try {
      if (withBars && tfForChart) {
        const tf = C.getTf(tfForChart);
        const bars = await loadYahooBars(sym, tf);
        const parsed = await Promise.resolve(bars);
        // quote from the latest bar close (daily reference not available
        // here — keep the last known change %)
        const lastBar = parsed[parsed.length - 1];
        const prev = C.state.quotes[sym.id];
        // day range from the loaded bars — feeds the hover card for free
        let yHi = -Infinity, yLo = Infinity;
        for (const b of parsed) {
          if (Number.isFinite(b.high) && b.high > yHi) yHi = b.high;
          if (Number.isFinite(b.low) && b.low < yLo) yLo = b.low;
        }
        const yhl = Number.isFinite(yHi) && Number.isFinite(yLo) ? { high: yHi, low: yLo } : null;
        emitQuote(sym.id, lastBar.close, prev ? prev.changePct : 0, Date.now(), yhl);
        const tail = parsed.slice(-2);
        const key = sym.id + ':' + tfForChart;
        const lastEmitted = feed.lastYahooEmit.get(key) || 0;
        for (const b of tail) {
          if (b.time >= lastEmitted) emitKline(sym.id, tfForChart, b);
        }
        if (tail.length) feed.lastYahooEmit.set(key, tail[tail.length - 1].time);
      } else {
        const y = { interval: '5m', range: '1d' };
        const url = `${C.apiBase}yahoo.php?symbol=${encodeURIComponent(sym.yahooSymbol)}&interval=${y.interval}&range=${y.range}`;
        const r = await C.fetchJSON(url, 20000);
        if (!r.ok) return false;
        const parsed = parseYahooChart(r.json);
        if (parsed.price != null) {
          const chg = parsed.prevClose ? ((parsed.price - parsed.prevClose) / parsed.prevClose) * 100 : 0;
          emitQuote(sym.id, parsed.price, chg, parsed.marketTime);
        }
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---------------- poll loops (oanda + yahoo server feeds) ------------
  function serverSources() {
    // Big catalogs (category pages): poll only watched symbols + the
    // active one. Small catalogs (core terminal): everything, as before.
    const small = C.SYMBOLS.length <= 24;
    const activeId = C.state.symbolId;
    return C.SYMBOLS.filter((s) => {
      if (s.source !== 'oanda' && s.source !== 'yahoo') return false;
      if (s.source === 'oanda' &&
          (feed.oandaMode.get(s.id) === 'binance' || publicModeOf(s) === 'binance')) return false; // Binance-fed now
      return small || s.watch || s.id === activeId;
    });
  }

  function startServerLoops() {
    if (feed.activeTimer) return;
    // active server-fed symbol: fresh bars + quote every 6s
    feed.activeTimer = setInterval(() => {
      const active = C.getSymbol(C.state.symbolId);
      if (!active) return;
      if (active.source === 'oanda') {
        // TASK 65 — the OANDA poll runs EVERY cycle no matter which data
        // path is active: it is the fresh-bars poll on the broker feed AND
        // the fast recovery probe while the chart rides its bridged
        // fallback (recovery takes one poll — not up to 30 s like before).
        pollOandaActive(active, C.state.tf);
        if (feed.oandaMode.get(active.id) === 'yahoo') {
          // yahoo-bridged chart: keep the fallback bars fresh while the
          // probe above watches for the broker's return
          pollYahooSymbol(active, C.state.tf, true);
        }
      } else if (active.source === 'yahoo') {
        pollYahooSymbol(active, C.state.tf, true);
      }
    }, 6000);
    // watched/other server-fed symbols every 60s (rotating slices of 20
    // so a long watchlist still gets regular refreshes)
    let rot = 0;
    feed.quoteTimer = setInterval(() => {
      const active = C.getSymbol(C.state.symbolId);
      const list = serverSources().filter((s) => !active || s.id !== active.id);
      let slice = list;
      if (list.length > 20) {
        slice = list.slice(rot).concat(list.slice(0, rot)).slice(0, 20);
        rot = (rot + 20) % list.length;
      }
      // v52.1 — STAGGER the slice instead of firing it as one burst: the
      // fire-and-forget loop used to open ~4-6 near-simultaneous proxy
      // requests, i.e. ~4-6 NEW TLS connections to OANDA within the same
      // second, once a minute — OANDA's published guidance is ≤2 NEW
      // connections/sec (100 req/s only on an already-established one).
      // One slot per 500 ms keeps even the burst inside that budget for
      // any number of watched symbols; rail chips are 60 s data, the
      // spread is invisible there.
      slice.forEach((s, i) => {
        setTimeout(() => {
          try {
            if (s.source === 'oanda') {
              // v60.7 — public-feed dispatch: mapped pair → Binance ticker,
              // else Yahoo; only own-key users touch the broker rail quote
              const pm = publicModeOf(s);
              if (pm === 'binance') binanceTickerQuote(s);
              else if (pm === 'yahoo') pollYahooSymbol(s, null, false);
              else pollOandaQuote(s);
            }
            else pollYahooSymbol(s, null, false);
          } catch (e) { /* never die */ }
        }, Math.min(i * 500, 6000));
      });
      // the active oanda symbol also needs its daily-open reference
      if (active && active.source === 'oanda' && feed.oandaMode.get(active.id) !== 'binance' &&
          feed.oandaMode.get(active.id) !== 'yahoo') {
        setTimeout(() => { try { pollOandaQuote(active); } catch (e) { /* never die */ } },
          Math.min(slice.length * 500, 6000));
      }
    }, 60000);
    emitStatus();
  }

  // ---------------- rebuild streams when symbol/tf changes ------------
  function scheduleRebuild() {
    if (feed.rebuildTimer) clearTimeout(feed.rebuildTimer);
    feed.rebuildTimer = setTimeout(() => {
      feed.rebuildTimer = null;
      feed.lastYahooEmit.clear();
      connectWS();
      // immediate fresh data for the new active symbol
      const active = C.getSymbol(C.state.symbolId);
      const aMode = active ? feed.oandaMode.get(active.id) : null;
      if (active && (active.source === 'yahoo')) pollYahooSymbol(active, C.state.tf, true);
      if (active && active.source === 'oanda' && (aMode === 'oanda' || aMode === undefined)) {
        pollOandaActive(active, C.state.tf);
        pollOandaQuote(active);
      } else if (active && active.source === 'oanda' && aMode !== 'binance') {
        pollYahooSymbol(active, C.state.tf, true);
      }
      // binance-fed active (spot or degraded fallback) — refresh instantly
      if (active && active.binanceSymbol && binMode(active) && active.source === 'oanda') {
        binanceFetch(`/ticker/24hr?symbol=${encodeURIComponent(active.binanceSymbol)}`, 8000)
          .then((r) => {
            if (r.ok && r.json && r.json.lastPrice) emitQuote(active.id, parseFloat(r.json.lastPrice), parseFloat(r.json.priceChangePercent), Date.now(), { high: parseFloat(r.json.highPrice), low: parseFloat(r.json.lowPrice) });
          })
          .catch(() => { /* next cycle */ });
      }
      // active .P perp pair — refresh its futures quote instantly
      if (active && active.source === 'binance-fut' && active.binanceSymbol) {
        fapiFetch(`/ticker/24hr?symbol=${encodeURIComponent(active.binanceSymbol)}`, 8000)
          .then((fr) => {
            if (fr && fr.ok && fr.json && fr.json.lastPrice) emitQuote(active.id, parseFloat(fr.json.lastPrice), parseFloat(fr.json.priceChangePercent), Date.now(), { high: parseFloat(fr.json.highPrice), low: parseFloat(fr.json.lowPrice) });
          })
          .catch(() => { /* next cycle */ });
      }
    }, 300);
  }

  // ---------------- boot ----------------------------------------------
  /** Legend disclosure: which data path is an OANDA symbol on right now?
   *  null = real broker feed (or a non-OANDA symbol); otherwise the
   *  bridged-fallback description for the legend chip ('Bridged ·
   *  XAUTUSDT') or 'reconnecting' when no fallback feed exists at all. */
  C.feedModeInfo = function (symId) {
    const sym = C.getSymbol(symId);
    if (!sym || sym.source !== 'oanda') return null;
    const mode = feed.oandaMode.get(sym.id);
    if (mode === 'binance') return { mode: mode, pair: sym.binanceSymbol || '', seam: feed.oandaSeam.get(sym.id) || 0, pub: !brokerFeedOn() };
    if (mode === 'yahoo') return { mode: mode, pair: 'Yahoo', seam: feed.oandaSeam.get(sym.id) || 0, pub: !brokerFeedOn() };
    const since = feed.oandaDownSince.get(symId);
    if (since && (Date.now() - since) >= OANDA_GRACE_MS) return { mode: 'reconnecting', pair: '', seam: 0 };
    return null;
  };

  C.data = {
    start() {
      // v60.7 — public feeds by default: without an own OANDA key every
      // oanda-backed symbol is declared on its public path up front, so
      // the WS streams, REST fallbacks, rail dispatch and legend chip all
      // treat it as Binance/Yahoo-fed from boot. The broker feed is never
      // probed and its breaker never armed for these symbols.
      for (const s of C.SYMBOLS) {
        const pm = s.source === 'oanda' ? publicModeOf(s) : null;
        if (pm) feed.oandaMode.set(s.id, pm);
      }
      connectWS();
      startServerLoops();
      scheduleRebuild();
      // funding-rate cycle: slow poll (funding settles every 8h/4h/1h);
      // a switch to a .P pair refreshes instantly so the chip shows fast
      setInterval(pollFunding, 60000);
      pollFunding();
      C.on('symbol-changed', () => {
        const a = C.getSymbol(C.state.symbolId);
        if (a && a.source === 'binance-fut') pollFunding();
      });
      // a newly added funding alert needs a first reading to evaluate
      C.on('alert-symbols-changed', pollFunding);
      // first quote fetch for all server-fed rail symbols (staggered)
      let i = 0;
      for (const s of serverSources()) {
        setTimeout(() => {
          if (s.source === 'oanda') {
            const pm = publicModeOf(s);
            if (pm === 'binance') binanceTickerQuote(s);
            else if (pm === 'yahoo') pollYahooSymbol(s, null, false);
            else if (feed.oandaMode.get(s.id) !== 'yahoo') pollOandaQuote(s);
          }
          else pollYahooSymbol(s, null, false);
        }, 400 * i++);
      }
      C.on('symbol-changed', scheduleRebuild);
      C.on('tf-changed', scheduleRebuild);
      // TASK 70 — a venue switch changes who owns the active chart's
      // streams (Binance kline sub on/off), so rebuild the sockets too
      C.on('venue-changed', scheduleRebuild);
      // watchlist edits and async catalog swaps change the stream set
      C.on('watch-changed', scheduleRebuild);
      C.on('catalog-changed', scheduleRebuild);
      C.on('symbols-changed', scheduleRebuild); // core-list add/remove/replace
      // v60.7.1 — the settings/tour unlock + removal re-evaluates every
      // oanda symbol's feed path in place: public modes are cleared (or
      // restored) so the polls, rails and WS streams switch between the
      // broker feed and the public chain on the next tick + rebuild.
      C.oandaFeedChanged = function () {
        resetUnlockCache();
        for (const s of C.SYMBOLS) {
          if (s.source !== 'oanda') continue;
          if (brokerFeedOn()) {
            feed.oandaMode.delete(s.id);
          } else {
            const pm = publicModeOf(s);
            if (pm) feed.oandaMode.set(s.id, pm);
            else feed.oandaMode.delete(s.id);
          }
          feed.oandaSeam.delete(s.id);
          feed.recovered.set(s.id, true);   // next broker ok rebuilds the chart
          feed.oandaDownSince.delete(s.id);
        }
        scheduleRebuild();
        C.emit('feed-mode-changed', { id: C.state.symbolId, mode: brokerFeedOn() ? 'oanda' : 'public', reset: true });
      };
    },
  };
})();
