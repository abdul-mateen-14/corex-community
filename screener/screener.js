/* =========================================================================
 * COREX Screener — screener.js
 * Standalone market scanner for ALL site assets (outside light/dark).
 *
 * Universe (same curated catalogs the chart pages boot with, minus the
 * instruments the site owner removed — mirrors screener/api/candles.php):
 *   · Crypto    — Binance spot USDT majors (real-time WS)
 *   · Perps     — Binance USDⓈ-M perpetual ".P" twins (fstream WS + funding)
 *   · Forex     — OANDA FX majors / crosses / exotics
 *   · Commodities — OANDA metals / energy / agriculture CFDs
 *   · Indices   — OANDA index CFDs   · Shares — Yahoo Finance equities
 *     (routed server-side by the proxy; ids keep the OANDA-style suffix)
 *
 * Signals: the terminal's Smart Trend Finder math (trend.js) ported
 * verbatim — per timeframe (1H / 4H / 1D): close vs EMA20, close vs EMA50,
 * EMA20 slope vs 5 bars ago, RSI(14), MACD(12,26,9) → −5…+5; composite =
 * average of the three timeframes → Strong Buy / Buy / Neutral / Sell /
 * Strong Sell. 4H is aggregated from the 1H series, exactly like the chart.
 *
 * Feeds:
 *   · spot crypto  — combined WS @ticker via the site relays, falling back
 *     to Binance direct + the data.vision mirror (same chain as data.js),
 *     with a REST /ticker/24hr rotation when no socket is alive
 *   · perps        — fstream.binance.com WS @ticker + funding from fapi
 *     /premiumIndex every 60s
 *   · OANDA assets — screener/api/candles.php (batched, whitelisted,
 *     server-cached proxy reusing the site-wide OANDA credentials from
 *     htdocs/api/quote-config.php): H1×500 (1H + 4H signals + sparkline)
 *     + D1×120 (1D signal, day-open, 24h %), then a batched prices poll
 *     every 30s. The proxy serves shares (AAPL_USD…) from Yahoo Finance
 *     under the same ids — the client never needs to know. A symbol that keeps
 *     failing degrades to its Binance fallback pair when one exists
 *     (XAU_USD→PAXGUSDT, EUR_USD→EURUSDT, …) exactly like the terminal.
 * ========================================================================= */
(function () {
  'use strict';

  /* ================= 1. Catalog (mirrors chart/js/catalog.js) =========== */

  const CUR = {
    USD: 'U.S. Dollar', EUR: 'Euro', GBP: 'British Pound', JPY: 'Japanese Yen',
    CHF: 'Swiss Franc', CAD: 'Canadian Dollar', AUD: 'Australian Dollar',
    NZD: 'New Zealand Dollar', CNH: 'Chinese Offshore Yuan', CZK: 'Czech Koruna',
    DKK: 'Danish Krone', HKD: 'Hong Kong Dollar', HUF: 'Hungarian Forint',
    ILS: 'Israeli Shekel', MXN: 'Mexican Peso', NOK: 'Norwegian Krone',
    PLN: 'Polish Zloty', SEK: 'Swedish Krona', SGD: 'Singapore Dollar',
    THB: 'Thai Baht', TRY: 'Turkish Lira', ZAR: 'South African Rand',
  };
  const fxName = (id) => {
    const p = id.split('_');
    return (CUR[p[0]] || p[0]) + ' / ' + (CUR[p[1]] || p[1]);
  };

  const BINANCE_FALLBACK = {
    XAU_USD: 'PAXGUSDT', EUR_USD: 'EURUSDT', GBP_USD: 'GBPUSDT', AUD_USD: 'AUDUSDT',
  };

  const ASSET_NAMES = {
    BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', BNB: 'BNB', XRP: 'XRP',
    ADA: 'Cardano', DOGE: 'Dogecoin', AVAX: 'Avalanche', TRX: 'TRON', LINK: 'Chainlink',
    DOT: 'Polkadot', LTC: 'Litecoin', BCH: 'Bitcoin Cash', ATOM: 'Cosmos', XLM: 'Stellar',
    NEAR: 'NEAR Protocol', APT: 'Aptos', ARB: 'Arbitrum', OP: 'Optimism', FIL: 'Filecoin',
    ETC: 'Ethereum Classic', UNI: 'Uniswap', AAVE: 'Aave', INJ: 'Injective', SUI: 'Sui',
    PEPE: 'Pepe', SHIB: 'Shiba Inu', TON: 'Toncoin', ICP: 'Internet Computer',
    HBAR: 'Hedera', VET: 'VeChain', ALGO: 'Algorand', FTM: 'Fantom', SAND: 'The Sandbox',
    MANA: 'Decentraland', AXS: 'Axie Infinity', GRT: 'The Graph', CRV: 'Curve DAO',
    MKR: 'Maker', LDO: 'Lido DAO', RND: 'Render', SEI: 'Sei', TIA: 'Celestia',
    WLD: 'Worldcoin', PAXG: 'PAX Gold',
  };

  const STARTERS = [
    ['BTCUSDT', 2], ['ETHUSDT', 2], ['SOLUSDT', 2], ['BNBUSDT', 2], ['XRPUSDT', 4],
    ['ADAUSDT', 4], ['DOGEUSDT', 5], ['AVAXUSDT', 2], ['TRXUSDT', 5], ['LINKUSDT', 2],
    ['DOTUSDT', 3], ['LTCUSDT', 2], ['BCHUSDT', 2], ['ATOMUSDT', 3], ['XLMUSDT', 4],
    ['NEARUSDT', 3], ['APTUSDT', 3], ['ARBUSDT', 3], ['OPUSDT', 3], ['FILUSDT', 3],
    ['ETCUSDT', 2], ['UNIUSDT', 3], ['AAVEUSDT', 2], ['INJUSDT', 3], ['SUIUSDT', 4],
    ['TONUSDT', 4], ['ICPUSDT', 3], ['HBARUSDT', 4], ['VETUSDT', 5], ['ALGOUSDT', 4],
    ['FTMUSDT', 4], ['SANDUSDT', 4], ['MANAUSDT', 4], ['AXSUSDT', 3], ['GRTUSDT', 4],
    ['CRVUSDT', 4], ['MKRUSDT', 2], ['LDOUSDT', 3], ['SEIUSDT', 4], ['TIAUSDT', 3],
    ['WLDUSDT', 3], ['PEPEUSDT', 8], ['SHIBUSDT', 8], ['PAXGUSDT', 2],
  ];
  const PERP_STARTERS = [
    ['BTCUSDT.P', 2], ['ETHUSDT.P', 2], ['SOLUSDT.P', 2], ['BNBUSDT.P', 2],
    ['XRPUSDT.P', 4], ['DOGEUSDT.P', 5], ['ADAUSDT.P', 4], ['AVAXUSDT.P', 2],
    ['LINKUSDT.P', 2], ['LTCUSDT.P', 2],
  ];

  const FX_MAJORS = ['EUR_USD', 'GBP_USD', 'USD_JPY', 'USD_CHF', 'USD_CAD', 'AUD_USD', 'NZD_USD'];
  const FX_CROSSES = ['EUR_GBP', 'EUR_JPY', 'EUR_CHF', 'EUR_CAD', 'EUR_AUD', 'EUR_NZD',
    'GBP_JPY', 'GBP_CHF', 'GBP_CAD', 'GBP_AUD', 'GBP_NZD',
    'AUD_JPY', 'AUD_CAD', 'AUD_CHF', 'AUD_NZD',
    'NZD_JPY', 'NZD_CAD', 'NZD_CHF', 'CAD_JPY', 'CAD_CHF', 'CHF_JPY'];
  const FX_EXOTIC = ['USD_CNH', 'USD_CZK', 'USD_DKK', 'USD_HKD', 'USD_HUF', 'USD_ILS',
    'USD_MXN', 'USD_NOK', 'USD_PLN', 'USD_SEK', 'USD_SGD', 'USD_THB', 'USD_TRY', 'USD_ZAR',
    'EUR_CZK', 'EUR_DKK', 'EUR_HUF', 'EUR_NOK', 'EUR_PLN', 'EUR_SEK', 'EUR_TRY', 'EUR_ZAR'];

  const COMMODITIES = [
    ['XAU_USD', 'Gold / U.S. Dollar', 'Metals', 3],
    ['XAG_USD', 'Silver / U.S. Dollar', 'Metals', 3],
    ['XPT_USD', 'Platinum / U.S. Dollar', 'Metals', 2],
    ['XPD_USD', 'Palladium / U.S. Dollar', 'Metals', 2],
    ['XCU_USD', 'Copper / U.S. Dollar', 'Metals', 3],
    ['XAU_EUR', 'Gold / Euro', 'Metals', 3],
    ['XAU_GBP', 'Gold / British Pound', 'Metals', 3],
    ['XAU_JPY', 'Gold / Japanese Yen', 'Metals', 2],
    ['XAG_EUR', 'Silver / Euro', 'Metals', 3],
    ['BCO_USD', 'Brent Crude Oil', 'Energy', 2],
    ['WTICO_USD', 'WTI Crude Oil', 'Energy', 2],
    ['NATGAS_USD', 'Natural Gas', 'Energy', 3],
    ['CORN_USD', 'Corn', 'Agriculture', 2],
    ['WHEAT_USD', 'Wheat', 'Agriculture', 2],
    ['SOYBN_USD', 'Soybeans', 'Agriculture', 2],
    ['SUGAR_USD', 'Sugar No.11', 'Agriculture', 3],
  ];

  const STOCK_INDICES = [
    ['SPX500_USD', 'US 500 (S&P 500)', 2],
    ['NAS100_USD', 'US Tech 100 (Nasdaq)', 2],
    ['US30_USD', 'US 30 (Dow)', 2],
    ['US2000_USD', 'US SmallCap 2000 (Russell)', 2],
    ['DE30_EUR', 'Germany 40 (DAX)', 2],
    ['EU50_EUR', 'Europe 50 (Stoxx)', 2],
    ['FR40_EUR', 'France 40 (CAC)', 2],
    ['JP225_USD', 'Japan 225 (Nikkei)', 1],
    ['HK33_HKD', 'Hong Kong 33 (Hang Seng)', 1],
    ['AU200_AUD', 'Australia 200 (ASX)', 1],
  ];
  const STOCK_SHARES = [
    ['AAPL_USD', 'Apple Inc.'], ['MSFT_USD', 'Microsoft'], ['NVDA_USD', 'NVIDIA'],
    ['AMZN_USD', 'Amazon'], ['GOOGL_USD', 'Alphabet (Google)'], ['TSLA_USD', 'Tesla'],
    ['META_USD', 'Meta Platforms'], ['NFLX_USD', 'Netflix'], ['AMD_USD', 'AMD'],
    ['INTC_USD', 'Intel'], ['QCOM_USD', 'Qualcomm'], ['CSCO_USD', 'Cisco'],
    ['ORCL_USD', 'Oracle'], ['IBM_USD', 'IBM'], ['BA_USD', 'Boeing'],
    ['CAT_USD', 'Caterpillar'], ['GE_USD', 'GE Aerospace'], ['JPM_USD', 'JPMorgan Chase'],
    ['GS_USD', 'Goldman Sachs'], ['BAC_USD', 'Bank of America'], ['V_USD', 'Visa'],
    ['MA_USD', 'Mastercard'], ['KO_USD', 'Coca-Cola'], ['PEP_USD', 'PepsiCo'],
    ['WMT_USD', 'Walmart'], ['PG_USD', 'Procter & Gamble'], ['JNJ_USD', 'Johnson & Johnson'],
    ['PFE_USD', 'Pfizer'], ['XOM_USD', 'Exxon Mobil'], ['CVX_USD', 'Chevron'],
    ['DIS_USD', 'Walt Disney'], ['NKE_USD', 'Nike'], ['MCD_USD', "McDonald's"],
    ['SBUX_USD', 'Starbucks'], ['UBER_USD', 'Uber'], ['ABNB_USD', 'Airbnb'],
    ['COIN_USD', 'Coinbase'], ['MSTR_USD', 'MicroStrategy'], ['PLTR_USD', 'Palantir'],
    ['BABA_USD', 'Alibaba'],
  ];

  const ASSETS = [];
  const byId = {};
  function add(a) { ASSETS.push(a); byId[a.id] = a; }

  for (const r of STARTERS) {
    const bare = r[0];
    const base = bare.replace(/(USDT|USDC|FDUSD|TUSD|BTC|ETH|BNB|TRY|EUR|BRL|ARS|DAI|XUSD)$/, '');
    add({ id: bare, name: (ASSET_NAMES[base] || base) + ' / TetherUS', group: 'crypto',
      tab: 'crypto', src: 'spot', bin: bare, prec: r[1] });
  }
  for (const r of PERP_STARTERS) {
    const bare = r[0].replace(/\.P$/, '');
    const base = bare.replace(/USDT$/, '');
    add({ id: r[0], name: (ASSET_NAMES[base] || base) + ' Perp / TetherUS', group: 'perps',
      tab: 'perps', src: 'fut', bin: bare, prec: r[1] });
  }
  const JPYQ = /_(JPY)$/;
  function fx(id, tab) {
    add({ id: id, name: fxName(id), group: tab, tab: tab, src: 'oanda', oanda: id,
      bin: BINANCE_FALLBACK[id], prec: JPYQ.test(id) ? 3 : 5 });
  }
  for (const id of FX_MAJORS) fx(id, 'forex');
  for (const id of FX_CROSSES) fx(id, 'forex');
  for (const id of FX_EXOTIC) fx(id, 'forex');
  for (const r of COMMODITIES) {
    add({ id: r[0], name: r[1], group: 'commodities', tab: 'commodities', src: 'oanda',
      oanda: r[0], bin: BINANCE_FALLBACK[r[0]], prec: r[3] });
  }
  for (const r of STOCK_INDICES) {
    add({ id: r[0], name: r[1], group: 'indices', tab: 'indices', src: 'oanda',
      oanda: r[0], prec: r[2] });
  }
  for (const r of STOCK_SHARES) {
    add({ id: r[0], name: r[1], group: 'shares', tab: 'shares', src: 'oanda',
      oanda: r[0], prec: 2 });
  }

  /* ================= 2. Trend math (ported from chart trend.js) ========= */

  const MIN_BARS = 60;

  function ema(vals, period) {
    if (vals.length < period) return null;
    const k = 2 / (period + 1);
    let e = 0;
    for (let i = 0; i < period; i++) e += vals[i];
    e /= period;
    for (let i = period; i < vals.length; i++) e = vals[i] * k + e * (1 - k);
    return e;
  }

  function emaSeries(vals, period) {
    if (vals.length < period) return null;
    const k = 2 / (period + 1);
    const out = new Array(vals.length).fill(null);
    let e = 0;
    for (let i = 0; i < period; i++) e += vals[i];
    e /= period;
    out[period - 1] = e;
    for (let i = period; i < vals.length; i++) {
      e = vals[i] * k + e * (1 - k);
      out[i] = e;
    }
    return out;
  }

  function rsi(closes, period) {
    if (closes.length < period + 1) return null;
    let g = 0, l = 0;
    for (let i = 1; i <= period; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) g += d; else l -= d;
    }
    let ag = g / period, al = l / period;
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      ag = (ag * (period - 1) + Math.max(d, 0)) / period;
      al = (al * (period - 1) + Math.max(-d, 0)) / period;
    }
    if (al === 0) return 100;
    return 100 - 100 / (1 + ag / al);
  }

  function macdSignal(closes) {
    if (closes.length < 40) return null;
    const e12 = emaSeries(closes, 12), e26 = emaSeries(closes, 26);
    if (!e12 || !e26) return null;
    const line = [];
    for (let i = 0; i < closes.length; i++) {
      if (e12[i] !== null && e26[i] !== null) line.push(e12[i] - e26[i]);
    }
    if (line.length < 9) return null;
    const sig = ema(line, 9);
    return { macd: line[line.length - 1], signal: sig };
  }

  /** composite score −5…+5 for one timeframe (identical to trend.js) */
  function scoreTf(bars) {
    if (!bars || bars.length < MIN_BARS) return null;
    const closes = bars.map((b) => b.close);
    const last = closes[closes.length - 1];
    const e20 = ema(closes, 20);
    const e50 = ema(closes, 50);
    const e20prev = ema(closes.slice(0, -5), 20);
    const r = rsi(closes, 14);
    const m = macdSignal(closes);
    if (e20 === null || e50 === null || e20prev === null || r === null || m === null) return null;
    let s = 0;
    s += last > e20 ? 1 : -1;
    s += last > e50 ? 1 : -1;
    s += e20 > e20prev ? 1 : -1;
    s += r > 55 ? 1 : (r < 45 ? -1 : 0);
    s += m.macd > m.signal ? 1 : -1;
    return s;
  }

  function rating(score) {
    if (score >= 4) return { label: 'Strong Buy', cls: 'sb' };
    if (score >= 2) return { label: 'Buy', cls: 'b' };
    if (score > -2) return { label: 'Neutral', cls: 'n' };
    if (score > -4) return { label: 'Sell', cls: 's' };
    return { label: 'Strong Sell', cls: 'ss' };
  }

  /** aggregate 1h bars into 4h bars, aligned to the 4h UTC boundary */
  function aggBars(bars, factor, stepSec) {
    if (!bars || !bars.length) return [];
    const out = [];
    let cur = null, curSlot = -1;
    for (const b of bars) {
      const slot = Math.floor(b.time / (stepSec * factor));
      if (slot !== curSlot) {
        curSlot = slot;
        cur = { time: slot * stepSec * factor, open: b.open, high: b.high, low: b.low, close: b.close };
        out.push(cur);
      } else if (cur) {
        cur.high = Math.max(cur.high, b.high);
        cur.low = Math.min(cur.low, b.low);
        cur.close = b.close;
      }
    }
    return out;
  }

  /** apply scores to a row from its bars (h1 used for 1H + 4H + spark) */
  function computeSignals(row) {
    const b = row.bars || {};
    const sc = {};
    sc.h1 = scoreTf(b.h1);
    sc.h4 = b.h4 && b.h4.length ? scoreTf(b.h4) : (b.h1 ? scoreTf(aggBars(b.h1, 4, 3600)) : null);
    sc.d1 = scoreTf(b.d1);
    row.scores = sc;
    row.rsi = b.h1 && b.h1.length >= 15 ? rsi(b.h1.map((x) => x.close), 14) : null;
    const av = [sc.h1, sc.h4, sc.d1].filter((s) => s !== null && s !== undefined);
    row.composite = av.length ? av.reduce((a, x) => a + x, 0) / av.length : null;
    row.spark = b.h1 ? b.h1.slice(-48).map((x) => x.close) : null;
  }

  /* ================= 3. State + helpers ================================= */

  const rows = new Map();      // id -> row state
  for (const a of ASSETS) {
    rows.set(a.id, {
      id: a.id, price: null, prev: null, chg: null, dayOpen: null,
      funding: null, bars: null, scores: {}, composite: null, rsi: null,
      spark: null, src: null, updated: 0, fails: 0, degraded: false, el: null,
    });
  }

  const spotMap = {};   // binance symbol -> row id (spot rows)
  const futMap = {};    // binance symbol -> row id (perp rows)
  const fbPrices = {};  // binance symbol -> {p, chg} for OANDA fallback pairs
  for (const a of ASSETS) {
    if (a.src === 'spot') spotMap[a.bin] = a.id;
    else if (a.src === 'fut') futMap[a.bin] = a.id;
  }

  const BINANCE_REST = ['https://api.binance.com/api/v3', 'https://data-api.binance.vision/api/v3'];
  const BINANCE_FAPI = 'https://fapi.binance.com/fapi/v1';
  // v52.3 — the relay entries MUST be wss://: the WebSocket constructor
  // throws SyntaxError on any scheme other than ws/wss (https:// included),
  // so the old https:// entries were never dialable — and the constructor
  // throw happens BEFORE any socket exists, meaning onclose (which is what
  // advances spotIdx) never fired and the rotation was wedged on index 0.
  // Same lesson as data.js v50: relay URLs in a WS endpoint chain are
  // always wss://.
  const SPOT_ENDPOINTS = [
    'wss://binance-relay.abdmat.workers.dev',
    'wss://binance-relay.mrvector142005.workers.dev',
    'wss://stream.binance.com:9443',
    'wss://stream.binance.com:443',
    'wss://data-stream.binance.vision:9443',
  ];
  const FUT_HOSTS = ['wss://fstream.binance.com:443', 'wss://fstream.binance.com:9443'];

  let restIdx = 0;
  async function restJSON(base, path, timeoutMs) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs || 9000);
    try {
      const r = await fetch(base + path, { signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  async function binanceJSON(path, timeoutMs) {
    for (let i = 0; i < BINANCE_REST.length; i++) {
      try { return await restJSON(BINANCE_REST[(restIdx + i) % BINANCE_REST.length], path, timeoutMs); }
      catch (e) { /* next mirror */ }
    }
    return null;
  }
  async function fapiJSON(path, timeoutMs) {
    try { return await restJSON(BINANCE_FAPI, path, timeoutMs); } catch (e) { return null; }
  }

  const fmtCache = {};
  function fmtP(v, prec) {
    const key = prec;
    if (!fmtCache[key]) {
      fmtCache[key] = new Intl.NumberFormat('en-US', { minimumFractionDigits: prec, maximumFractionDigits: prec });
    }
    return fmtCache[key].format(v);
  }
  function fmtPct(v) { return (v > 0 ? '+' : '') + v.toFixed(2) + '%'; }
  function fmtFund(rate) {
    const pct = rate * 100;
    return (pct > 0 ? '+' : '') + pct.toFixed(Math.abs(pct) >= 0.1 ? 3 : 4) + '%';
  }

  function setPrice(id, price, chg, src) {
    const r = rows.get(id);
    if (!r || !Number.isFinite(price)) return;
    r.prev = r.price;
    r.price = price;
    if (Number.isFinite(chg)) r.chg = chg;
    r.src = src;
    r.updated = Date.now();
    r.fails = 0;
    UI.updateRow(r);
  }

  /* ================= 4. WebSockets (spot + perps) ======================= */

  const feed = { spotWS: null, futWS: null, spotIdx: 0, futIdx: 0, spotAlive: false, futAlive: false,
    spotTimer: null, futTimer: null, lastSpotFrame: 0, lastFutFrame: 0,
    lastSpotData: 0, lastFutData: 0 };   // last frame that carried a usable price

  /* A socket that opens but never delivers (blocked relays do exactly this)
   * must not pin the feed "alive" — after 10s without a frame it counts as
   * dead: the REST rotation takes over and the socket is force-closed so
   * the connect loop rotates to the next host. Same watchdog idea as the
   * terminal's data.js. */
  const SILENCE_MS = 10000;
  function wsLive() {
    const now = Date.now();
    // data-based: "live" means usable prices are actually arriving, not
    // merely that a socket is open (blocked tunnels open just fine)
    return (feed.lastSpotData && now - feed.lastSpotData < SILENCE_MS) ||
           (feed.lastFutData && now - feed.lastFutData < SILENCE_MS);
  }
  function forceRotate(kind) {
    const ws = kind === 'spot' ? feed.spotWS : feed.futWS;
    if (!ws) return;
    if (kind === 'spot') { feed.spotIdx++; feed.spotAlive = false; feed.spotWS = null; }
    else { feed.futIdx++; feed.futAlive = false; feed.futWS = null; }
    try { ws.onclose = null; ws.onmessage = null; ws.close(); } catch (e) { /* already dead */ }
    if (kind === 'spot') scheduleSpot(); else scheduleFut();
  }

  function onStream(raw, fut) {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    const d = msg.data || msg;
    if (!d || !d.s) return;
    const price = parseFloat(d.c);
    const chg = d.P !== undefined ? parseFloat(d.P) : undefined;
    if (!Number.isFinite(price)) return;
    if (fut) feed.lastFutData = Date.now(); else feed.lastSpotData = Date.now();
    if (fut) {
      const id = futMap[d.s];
      if (id) setPrice(id, price, chg, 'fut');
      return;
    }
    const id = spotMap[d.s];
    if (id) { setPrice(id, price, chg, 'spot'); return; }
    // fallback pair frame (EURUSDT etc.) — kept for OANDA degradation
    if (d.c !== undefined && d.P !== undefined) fbPrices[d.s] = { p: price, chg: chg };
  }

  function connectSpot() {
    const spots = ASSETS.filter((a) => a.src === 'spot').map((a) => a.bin.toLowerCase() + '@ticker');
    for (const b of Object.values(BINANCE_FALLBACK)) {
      const s = b.toLowerCase() + '@ticker';
      if (spots.indexOf(s) === -1) spots.push(s);
    }
    const host = SPOT_ENDPOINTS[feed.spotIdx % SPOT_ENDPOINTS.length].replace(/\/+$/, '');
    let ws;
    // v52.3 — a constructor throw (bad scheme, blocked URL) means no socket
    // exists, so onclose can never advance the rotation: advance HERE or the
    // endpoint chain wedges on the same dead entry forever.
    try { ws = new WebSocket(host + '/stream?streams=' + spots.join('/')); } catch (e) { feed.spotIdx++; scheduleSpot(); return; }
    feed.spotWS = ws;
    let opened = false;
    ws.onopen = () => { opened = true; feed.spotAlive = true; feed.lastSpotFrame = Date.now(); feed.spotIdx = SPOT_ENDPOINTS.indexOf(host) >= 0 ? SPOT_ENDPOINTS.indexOf(host) : feed.spotIdx; UI.status(); };
    ws.onmessage = (ev) => { feed.lastSpotFrame = Date.now(); onStream(ev.data, false); };
    ws.onclose = () => {
      feed.spotAlive = false;
      if (!opened) feed.spotIdx++;
      UI.status();
      scheduleSpot();
    };
  }
  function scheduleSpot() {
    if (feed.spotTimer) return;
    feed.spotTimer = setTimeout(() => { feed.spotTimer = null; connectSpot(); }, 4000);
  }

  function connectFut() {
    const perps = ASSETS.filter((a) => a.src === 'fut').map((a) => a.bin.toLowerCase() + '@ticker');
    if (!perps.length) return;
    const host = FUT_HOSTS[feed.futIdx % FUT_HOSTS.length];
    let ws;
    // v52.3 — same constructor-throw rotation guard as connectSpot.
    try { ws = new WebSocket(host + '/stream?streams=' + perps.join('/')); } catch (e) { feed.futIdx++; scheduleFut(); return; }
    feed.futWS = ws;
    let opened = false;
    ws.onopen = () => { opened = true; feed.futAlive = true; feed.lastFutFrame = Date.now(); UI.status(); };
    ws.onmessage = (ev) => { feed.lastFutFrame = Date.now(); onStream(ev.data, true); };
    ws.onclose = () => {
      feed.futAlive = false;
      if (!opened) feed.futIdx++;
      UI.status();
      scheduleFut();
    };
  }
  function scheduleFut() {
    if (feed.futTimer) return;
    feed.futTimer = setTimeout(() => { feed.futTimer = null; connectFut(); }, 4000);
  }

  /* ---- REST fallback rotation (used while no socket is delivering) ---- */
  let spotRestRot = 0, futRestRot = 0;
  // v52.5 — one pass can await up to 17 fetches × 8 s timeouts; a bare
  // 12 s interval would stack passes exactly when Binance is slow/down.
  // The busy flag keeps at most one pass in flight (watchdogs included).
  let restBusy = false;
  async function restFallback() {
    if (restBusy) return;
    restBusy = true;
    try { await restFallbackPass(); } finally { restBusy = false; }
  }
  async function restFallbackPass() {
    const now = Date.now();
    // transport watchdog: socket open but totally silent — rotate the host
    const spotSilent = feed.spotAlive && feed.lastSpotFrame && now - feed.lastSpotFrame > SILENCE_MS;
    const futSilent = feed.futAlive && feed.lastFutFrame && now - feed.lastFutFrame > SILENCE_MS;
    if (spotSilent) forceRotate('spot');
    if (futSilent) forceRotate('fut');
    // data watchdog: a socket can deliver keepalives yet never a usable
    // ticker payload (tunneled/blocked relays do exactly this) — rotate it
    // too, and let the REST rotation below carry prices until real frames land
    const spotStale = !feed.lastSpotData || now - feed.lastSpotData > SILENCE_MS;
    const futStale = !feed.lastFutData || now - feed.lastFutData > SILENCE_MS;
    if (feed.spotAlive && spotStale) forceRotate('spot');
    if (feed.futAlive && futStale) forceRotate('fut');
    if (!feed.spotAlive || spotStale) {
      const spots = ASSETS.filter((a) => a.src === 'spot');
      const slice = [];
      for (let i = 0; i < 12; i++) slice.push(spots[(spotRestRot + i) % spots.length]);
      spotRestRot = (spotRestRot + 12) % spots.length;
      for (const a of slice) {
        const j = await binanceJSON('/ticker/24hr?symbol=' + a.bin, 8000);
        if (j && j.lastPrice) setPrice(a.id, parseFloat(j.lastPrice), parseFloat(j.priceChangePercent), 'spot-rest');
      }
    }
    if (!feed.futAlive || futStale) {
      const perps = ASSETS.filter((a) => a.src === 'fut');
      const slice = [];
      for (let i = 0; i < 5; i++) slice.push(perps[(futRestRot + i) % perps.length]);
      futRestRot = (futRestRot + 5) % Math.max(1, perps.length);
      for (const a of slice) {
        const j = await fapiJSON('/ticker/24hr?symbol=' + encodeURIComponent(a.bin), 8000);
        if (j && j.lastPrice) setPrice(a.id, parseFloat(j.lastPrice), parseFloat(j.priceChangePercent), 'fut-rest');
      }
    }
  }

  /* ---- funding poll (fapi /premiumIndex batch, 60s) ---- */
  async function pollFunding() {
    const perps = ASSETS.filter((a) => a.src === 'fut');
    if (!perps.length) return;
    const j = await fapiJSON('/premiumIndex', 12000);
    if (!Array.isArray(j)) return;
    const now = Date.now();
    for (const a of perps) {
      const row = j.find((x) => x.symbol === a.bin);
      if (!row) continue;
      const rate = parseFloat(row.lastFundingRate);
      if (!Number.isFinite(rate)) continue;
      const r = rows.get(a.id);
      r.funding = { rate: rate, next: Number(row.nextFundingTime) || 0, at: now };
      UI.updateRow(r, true);
    }
  }

  /* ================= 5. OANDA client (screener/api/candles.php) ========= */

  const API = 'api/candles.php';
  const oandaOk = { prices: 0 };   // ts of the last successful prices pass
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const chunk = (arr, n) => {
    const out = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  };

  async function apiGet(params, timeoutMs) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
    try {
      const r = await fetch(API + params, { signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  const oandaRows = () => ASSETS.filter((a) => a.src === 'oanda');

  /** candles for a chunk of OANDA symbols: granularity 'H1' | 'D1' */
  async function loadOandaCandles(syms, gran, count) {
    const list = syms.map((a) => a.oanda).join(',');
    let j;
    try {
      j = await apiGet('?action=candles&granularity=' + gran + '&count=' + count +
        '&symbols=' + encodeURIComponent(list));
    } catch (e) { return false; }
    if (!j || !j.ok || !j.data) return false;
    for (const a of syms) {
      const d = j.data[a.oanda];
      if (!d) continue;
      if (!d.ok || !Array.isArray(d.candles) || d.candles.length < 2) { oandaFail(a); continue; }
      const bars = d.candles.map((c) => ({
        time: c[0], open: c[1], high: c[2], low: c[3], close: c[4] }));
      const r = rows.get(a.id);
      r.bars = r.bars || {};
      if (gran === 'H1') r.bars.h1 = bars;
      else {
        r.bars.d1 = bars;
        const last = bars[bars.length - 1];
        r.dayOpen = last.open;
        if (r.price === null) {
          setPrice(a.id, last.close, last.open ? ((last.close - last.open) / last.open) * 100 : 0, 'oanda');
        } else if (r.src === 'oanda' && Number.isFinite(r.dayOpen) && r.dayOpen) {
          r.chg = ((r.price - r.dayOpen) / r.dayOpen) * 100;
        }
      }
      computeSignals(r);
      r.fails = 0;
      r.degraded = false;
      UI.updateRow(r, true);
    }
    return true;
  }

  async function oandaCandleCycle() {
    if (document.hidden) return;
    for (const grp of chunk(oandaRows(), 8)) {
      await loadOandaCandles(grp, 'H1', 500);
      await sleep(250);
      await loadOandaCandles(grp, 'D1', 120);
      await sleep(250);
    }
  }

  async function pollOandaPrices() {
    if (document.hidden) return;
    const all = oandaRows();
    for (let gi = 0; gi < all.length; gi += 16) {
      const grp = all.slice(gi, gi + 16);
      let j = null;
      try { j = await apiGet('?action=prices&symbols=' + encodeURIComponent(grp.map((a) => a.oanda).join(',')), 12000); }
      catch (e) { j = null; }
      if (j && j.ok && j.prices) {
        oandaOk.prices = Date.now();
        for (const a of grp) {
          const p = j.prices[a.oanda];
          if (!p || !Number.isFinite(p.p)) { oandaFail(a); continue; }
          const r = rows.get(a.id);
          setPrice(a.id, p.p, null, 'oanda');
          if (Number.isFinite(r.dayOpen) && r.dayOpen) r.chg = ((p.p - r.dayOpen) / r.dayOpen) * 100;
          UI.updateRow(r);
        }
      } else {
        for (const a of grp) oandaFail(a);
      }
      await sleep(1200);
    }
  }

  /** OANDA failing for a symbol → degrade to its Binance fallback pair
   *  (XAU_USD→PAXGUSDT, EUR_USD→EURUSDT, …) exactly like the terminal. */
  function oandaFail(a) {
    const r = rows.get(a.id);
    r.fails++;
    if (r.fails < 4) return;
    if (a.bin) {
      const fb = fbPrices[a.bin];
      const own = rows.get(spotMap[a.bin]);
      const p = fb ? fb.p : (own && own.price !== null ? own.price : null);
      const chg = fb ? fb.chg : (own && own.chg !== null ? own.chg : null);
      if (p !== null) {
        r.degraded = true;
        setPrice(a.id, p, chg, 'binance-fb');
        return;
      }
    }
    r.src = 'off';
    UI.updateRow(r, true);
  }

  /* ================= 6. Crypto kline loader (signals) =================== */

  async function loadCryptoKlines(a) {
    const enc = encodeURIComponent(a.bin);
    const h1 = a.src === 'fut'
      ? await fapiJSON('/klines?symbol=' + enc + '&interval=1h&limit=500', 12000)
      : await binanceJSON('/klines?symbol=' + enc + '&interval=1h&limit=500', 12000);
    const d1 = a.src === 'fut'
      ? await fapiJSON('/klines?symbol=' + enc + '&interval=1d&limit=120', 12000)
      : await binanceJSON('/klines?symbol=' + enc + '&interval=1d&limit=120', 12000);
    const toBars = (j) => Array.isArray(j) ? j.map((row) => ({
      time: Math.floor(row[0] / 1000), open: parseFloat(row[1]), high: parseFloat(row[2]),
      low: parseFloat(row[3]), close: parseFloat(row[4]) })) : null;
    const bh1 = toBars(h1), bd1 = toBars(d1);
    if (!bh1 && !bd1) return false;
    const r = rows.get(a.id);
    r.bars = r.bars || {};
    if (bh1) r.bars.h1 = bh1;
    if (bd1) r.bars.d1 = bd1;
    computeSignals(r);
    if (r.chg === null && bd1 && bd1.length > 1 && r.price !== null) {
      const prev = bd1[bd1.length - 2].close;
      if (prev) r.chg = ((r.price - prev) / prev) * 100;
    }
    UI.updateRow(r, true);
    return true;
  }

  async function cryptoCycle() {
    if (document.hidden) return;
    for (const a of ASSETS) {
      if (a.src === 'oanda') continue;
      await loadCryptoKlines(a);
      await sleep(80);
    }
  }

  /* ================= 7. UI ============================================== */

  const UI = (() => {
    const tbody = document.getElementById('scr-body');
    const tabsEl = document.getElementById('scr-tabs');
    const searchEl = document.getElementById('scr-search');
    const emptyEl = document.getElementById('scr-empty');
    const statusEl = document.getElementById('scr-status');
    const statusText = document.getElementById('scr-status-text');
    const summaryEl = document.getElementById('scr-summary');
    const sumBull = document.getElementById('sum-bull');
    const sumNeut = document.getElementById('sum-neut');
    const sumBear = document.getElementById('sum-bear');
    const state = { tab: 'all', q: '', sortKey: null, sortDir: -1 };
    const SRC_LABEL = {
      spot: 'Binance', fut: 'Binance futures', 'spot-rest': 'Binance REST',
      'fut-rest': 'Binance REST', oanda: 'Broker', 'binance-fb': 'Binance fallback', off: 'stale',
    };
    const esc = (s) => String(s).replace(/[&<>"”]/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] || c));

    function build() {
      let html = '';
      for (const a of ASSETS) {
        html += '<tr data-id="' + esc(a.id) + '">' +
          '<td class="c-asset"><div class="a-name">' + esc(a.name) + '</div>' +
          '<div class="a-id">' + esc(a.id) + (a.src === 'fut' ? ' &middot; Perp' : '') +
          '<span class="a-src" data-cell="src" hidden></span></div></td>' +
          '<td class="c-price" data-cell="price">&mdash;</td>' +
          '<td class="c-chg" data-cell="chg">&mdash;</td>' +
          '<td class="c-fund" data-cell="fund">&mdash;</td>' +
          '<td class="c-tf"><span class="chip wait" data-cell="tfh1" title="Crunching…">&middot;</span></td>' +
          '<td class="c-tf"><span class="chip wait" data-cell="tfh4" title="Crunching…">&middot;</span></td>' +
          '<td class="c-tf"><span class="chip wait" data-cell="tfd1" title="Crunching…">&middot;</span></td>' +
          '<td class="c-sig"><span class="badge wait" data-cell="badge">&hellip;</span>' +
          '<div class="sbar" data-cell="sbar"></div></td>' +
          '<td class="c-rsi" data-cell="rsi">&mdash;</td>' +
          '<td class="c-spark"><canvas width="56" height="24" data-cell="spark"></canvas></td>' +
          '</tr>';
      }
      tbody.innerHTML = html;
      for (const tr of tbody.querySelectorAll('tr')) rows.get(tr.dataset.id).el = tr;
    }

    function chip(score) {
      if (score === null || score === undefined) return { cls: 'wait', txt: '&middot;', title: 'Not enough history yet' };
      return {
        cls: score > 0 ? 'b' : (score < 0 ? 's' : ''),
        txt: score > 0 ? 'B' : (score < 0 ? 'S' : 'N'),
        title: 'Score ' + (score > 0 ? '+' : '') + score + ' of 5',
      };
    }

    function setChip(cell, score) {
      const c = chip(score);
      cell.className = 'chip ' + c.cls;
      cell.innerHTML = c.txt;
      cell.title = c.title;
    }

    function drawSpark(cv, data) {
      if (!cv || !data || data.length < 2) return;
      const ctx = cv.getContext('2d');
      const w = cv.width, h = cv.height;
      ctx.clearRect(0, 0, w, h);
      const min = Math.min.apply(null, data), max = Math.max.apply(null, data);
      const span = (max - min) || 1;
      ctx.strokeStyle = data[data.length - 1] >= data[0] ? '#089981' : '#f23645';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      for (let i = 0; i < data.length; i++) {
        const x = (i / (data.length - 1)) * (w - 2) + 1;
        const y = h - 2 - ((data[i] - min) / span) * (h - 4);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }

    function updateRow(r, signalsToo) {
      const tr = r.el;
      if (!tr) return;
      const a = byId[r.id];
      const q = (sel) => tr.querySelector('[data-cell="' + sel + '"]');
      const pc = q('price');
      if (r.price !== null) {
        const txt = fmtP(r.price, a.prec);
        if (pc.textContent !== txt) {
          pc.textContent = txt;
          if (r.prev !== null && r.price !== r.prev) {
            tr.classList.remove('flash-up', 'flash-down');
            void tr.offsetWidth;
            tr.classList.add(r.price > r.prev ? 'flash-up' : 'flash-down');
          }
        }
        pc.classList.toggle('dimmed', r.src === 'off' || (Date.now() - r.updated > 180000));
      }
      const cc = q('chg');
      cc.textContent = r.chg === null || !Number.isFinite(r.chg) ? '\u2014' : fmtPct(r.chg);
      cc.className = 'c-chg' + (Number.isFinite(r.chg) ? (r.chg >= 0 ? ' up' : ' down') : '');
      const fc = q('fund');
      if (r.funding) {
        fc.textContent = fmtFund(r.funding.rate);
        fc.className = 'c-fund ' + (r.funding.rate >= 0 ? 'up' : 'down');
        fc.title = 'USD\u24e2-M perpetual funding, per interval — longs pay shorts when positive' +
          (r.funding.next ? ' · next settlement ' + new Date(r.funding.next).toLocaleTimeString() : '');
      }
      if (signalsToo) {
        setChip(q('tfh1'), r.scores ? r.scores.h1 : null);
        setChip(q('tfh4'), r.scores ? r.scores.h4 : null);
        setChip(q('tfd1'), r.scores ? r.scores.d1 : null);
        const bd = q('badge');
        if (r.composite !== null && r.composite !== undefined) {
          const changed = r.lastComposite !== r.composite;
          r.lastComposite = r.composite;
          const rt = rating(r.composite);
          bd.className = 'badge ' + rt.cls;
          bd.textContent = rt.label;
          bd.title = 'Composite ' + (r.composite > 0 ? '+' : '') + r.composite.toFixed(1) + ' of 5 — avg of 1H/4H/1D';
          const sb = q('sbar');
          const pct = Math.abs(r.composite) / 5 * 50;
          sb.innerHTML = '<i class="' + (r.composite >= 0 ? 'up' : 'down') + '" style="left:' +
            (r.composite >= 0 ? 50 : 50 - pct) + '%;width:' + pct + '%"></i>';
          if (changed) { scheduleResort(); updateSummary(); }
        }
        const rc = q('rsi');
        rc.textContent = r.rsi === null || r.rsi === undefined ? '\u2014' : r.rsi.toFixed(1);
        rc.title = r.rsi === null ? '' : 'RSI(14) on 1H — ' + (r.rsi > 70 ? 'overbought' : r.rsi < 30 ? 'oversold' : 'neutral zone');
        drawSpark(q('spark'), r.spark);
      }
      const sc = q('src');
      const lbl = SRC_LABEL[r.src];
      if (lbl && r.src !== 'spot' && r.src !== 'fut') { sc.textContent = lbl; sc.hidden = false; }
      else sc.hidden = true;
    }

    /** while a sort is active, keep DOM order in step with streaming scores
     *  (debounced — rows must not jump on every single tick) */
    let resortTimer = null;
    function scheduleResort() {
      if (!state.sortKey || resortTimer) return;
      resortTimer = setTimeout(() => { resortTimer = null; refreshView(); }, 1200);
    }

    function visible() {
      const out = [];
      const s = state.q.toLowerCase();
      for (const a of ASSETS) {
        if (state.tab !== 'all' && a.tab !== state.tab) continue;
        if (s && (a.id + ' ' + a.name).toLowerCase().indexOf(s) === -1) continue;
        out.push(a);
      }
      return out;
    }

    function sortVal(a, key) {
      const r = rows.get(a.id);
      if (key === 'price') return r.price;
      if (key === 'chg') return r.chg;
      if (key === 'rsi') return r.rsi;
      return r.composite;
    }

    function refreshView() {
      const vis = visible();
      const visSet = {};
      for (const a of vis) visSet[a.id] = true;
      for (const a of ASSETS) rows.get(a.id).el.style.display = visSet[a.id] ? '' : 'none';
      emptyEl.hidden = vis.length > 0;
      if (state.sortKey) {
        vis.sort((x, y) => {
          const vx = sortVal(x, state.sortKey), vy = sortVal(y, state.sortKey);
          const nx = (vx === null || vx === undefined), ny = (vy === null || vy === undefined);
          if (nx && ny) return 0;
          if (nx) return 1;
          if (ny) return -1;
          return (vx - vy) * state.sortDir;
        });
        for (const a of vis) tbody.appendChild(rows.get(a.id).el);
      }
      updateSummary();
    }

    /** bullish / neutral / bearish tallies for the header — refreshed when
     *  signals land and on every view change (cheap: one pass over rows) */
    function updateSummary() {
      let bull = 0, neut = 0, bear = 0;
      for (const r of rows.values()) {
        if (r.composite === null || r.composite === undefined) continue;
        if (r.composite >= 2) bull++;
        else if (r.composite > -2) neut++;
        else bear++;
      }
      if (bull + neut + bear > 0) {
        summaryEl.hidden = false;
        sumBull.textContent = bull;
        sumNeut.textContent = neut;
        sumBear.textContent = bear;
      }
    }

    function status() {
      const anyWS = wsLive();
      const oandaLive = Date.now() - oandaOk.prices < 90000;
      let anyPrice = false;
      for (const r of rows.values()) if (r.price !== null) { anyPrice = true; break; }
      statusEl.className = 'scr-status' + (anyWS || oandaLive ? ' live' : (anyPrice ? ' warn' : ''));
      statusText.textContent = anyWS ? 'Live \u00b7 real-time streams'
        : oandaLive ? 'Live \u00b7 broker feed'
        : anyPrice ? 'Delayed \u00b7 REST polling' : 'Connecting\u2026';
    }

    tabsEl.addEventListener('click', (ev) => {
      const b = ev.target.closest('.tab');
      if (!b) return;
      tabsEl.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      b.classList.add('active');
      state.tab = b.dataset.group;
      refreshView();
    });
    searchEl.addEventListener('input', () => { state.q = searchEl.value.trim(); refreshView(); });
    document.querySelectorAll('th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (state.sortKey === key) state.sortDir = -state.sortDir;
        else { state.sortKey = key; state.sortDir = -1; }
        document.querySelectorAll('th.sortable').forEach((t) => t.classList.remove('sorted'));
        th.classList.add('sorted');
        refreshView();
      });
    });

    return { build: build, updateRow: updateRow, refreshView: refreshView, status: status };
  })();

  /* ================= 8. Boot ============================================ */

  function loop(fn, gap) {
    (async function run() {
      try { await fn(); } catch (e) { /* keep the loop alive */ }
      setTimeout(run, gap);
    })();
  }

  UI.build();
  UI.refreshView();
  UI.status();
  connectSpot();
  connectFut();
  setInterval(restFallback, 12000);
  pollFunding();
  setInterval(pollFunding, 60000);
  loop(cryptoCycle, 300000);        // crypto signals: fresh klines every pass + 5 min
  loop(oandaCandleCycle, 420000);   // OANDA signals: proxy-cached H1/D1 every pass + 7 min
  loop(pollOandaPrices, 20000);     // OANDA prices: full pass ≈ 15-25s (chunked + cached)
  setInterval(UI.status, 5000);

})();
