/* =========================================================================
 * COREX Terminal — catalog.js
 * Market category pages (crypto / forex / commodities / stocks).
 *
 *  - detects the category from the page path (/chart/crypto/ etc.)
 *  - builds COREX.SYMBOLS for the category:
 *      crypto      → every spot pair listed on Binance PLUS the USDⓈ-M
 *                    perpetual contracts as separate ".P" twins (via
 *                    api/binance_symbols.php, cached; instant starter
 *                    list of ~40 majors + 10 perp majors until it arrives)
 *      forex       → OANDA FX (curated base + the account's own
 *                    instrument list from api/oanda.php)
 *      commodities → OANDA metals + commodity CFDs (+ account list)
 *      stocks      → OANDA index/share CFDs (+ account list)
 *  - non-crypto symbols ride OANDA with a Yahoo last-resort fallback
 *    where mapped. NO Binance middle fallback for forex/metals
 *    (owner request): fx degrades to Yahoo, gold holds its real bars.
 *  - the main terminal (index.html) is untouched: this file exits
 *    immediately when no category is detected.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;

  // ------------------------------------------------------------------
  // 1. Category detection — /chart/crypto/… → 'crypto' (or ?cat=).
  //    'heatmap' is the market-heatmap page: it gets a COMBINED static
  //    catalog (all four markets) instead of a single category's.
  // ------------------------------------------------------------------
  let cat = null;
  const m = location.pathname.match(/\/(crypto|forex|commodities|stocks|heatmap)(\/|$)/i);
  if (m) cat = m[1].toLowerCase();
  if (!cat) {
    try {
      const q = (new URLSearchParams(location.search).get('cat') || '').toLowerCase();
      if (q === 'heatmap' || C.CATEGORIES.some((k) => k.id === q)) cat = q;
    } catch (e) { /* ignore */ }
  }
  if (!cat) return; // main terminal — nothing to do

  C.category = cat;
  const CAT_META = cat === 'heatmap' ? { id: 'heatmap', label: 'Heatmap' } : C.CATEGORIES.find((k) => k.id === cat);
  const CAT_LABEL = (CAT_META || {}).label || cat;

  // ------------------------------------------------------------------
  // 2. Shared reference tables
  // ------------------------------------------------------------------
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
    const [b, q] = id.split('_');
    return (CUR[b] || b) + ' / ' + (CUR[q] || q);
  };
  const fxYahoo = (id) => id.replace('_', '') + '=X';

  // Binance proxy pairs (v60.7.2 — owner request): OANDA-backed markets now
  // load from PUBLIC feeds by default — the mapped Binance pair first, then
  // Yahoo — and the OANDA broker feed itself only runs for users who store
  // their own OANDA API key (chart settings → Data source, X-CX-Own-Key) or
  // unlock the default broker key with the owner's ACCESS PASSWORD.
  // FOREX maps to Binance's USDC FX-RATE FUTURES first (fapi contracts like
  // EURUSDUSDC — the price traders actually trade; data.js probes them lazily
  // and falls back to the mapped spot mirror, else Yahoo). GOLD tracks spot
  // PAXG (1 token = 1 troy oz of allocated gold — the closest public proxy
  // for XAU/USD). Symbols without a mapping (JPY/CHF/CAD crosses, exotics,
  // ags) default to their Yahoo pair; the outage-fallback chain reuses the
  // same map.
  const BINANCE_FALLBACK = {
    XAU_USD: 'PAXGUSDT',
    EUR_USD: 'EURUSDUSDC',
    GBP_USD: 'GBPUSDUSDC',
    AUD_USD: 'AUDUSDUSDC',
    NZD_USD: 'NZDUSDUSDC',
  };
  // Futures-flagged pairs: REST + WS go to fapi/fstream (see pairFetch in
  // data.js). A contract Binance does not list (or a region-restricted
  // futures host) degrades to the spot mirror below, else Yahoo.
  const BINANCE_FUT_PAIRS = { EURUSDUSDC: 1, GBPUSDUSDC: 1, AUDUSDUSDC: 1, NZDUSDUSDC: 1 };
  // Spot mirrors (spot hosts + the spot WS socket as a fallback rail).
  const BINANCE_SPOT_MIRROR = { EURUSDUSDC: 'EURUSDC' };

  // Yahoo last-resort fallbacks for CFD-style instruments (keys follow
  // OANDA's v20 instrument names: WTICO_USD, NATGAS_USD, SOYBN_USD)
  const YAHOO_CFD = {
    // XAU_USD deliberately ABSENT: no Yahoo fallback for gold-USD.
    XAG_USD: 'SI=F', XPT_USD: 'PL=F', XPD_USD: 'PA=F',
    BCO_USD: 'BZ=F', WTICO_USD: 'CL=F', NATGAS_USD: 'NG=F',
    CORN_USD: 'ZC=F', WHEAT_USD: 'ZW=F', SOYBN_USD: 'ZS=F',
    SUGAR_USD: 'SB=F', COFFEE_USD: 'KC=F', COCOA_USD: 'CC=F', COTTON_USD: 'CT=F',
    SPX500_USD: '^GSPC', NAS100_USD: '^NDX', US30_USD: '^DJI', US2000_USD: '^RUT',
    UK100_USD: '^FTSE', DE30_EUR: '^GDAXI', EU50_EUR: '^STOXX50E', FR40_EUR: '^FCHI',
    JP225_USD: '^N225', HK33_HKD: '^HSI', AU200_AUD: '^AXJO',
  };
  const INDEX_STEMS = ['SPX500', 'NAS100', 'US30', 'US2000', 'UK100', 'DE30', 'EU50', 'FR40',
    'JP225', 'HK33', 'AU200', 'SG30', 'CH50', 'NL25', 'IT40', 'ES35', 'IN50', 'US500', 'USTEC', 'GER40', 'FRA40'];
  const COMMODITY_STEMS = ['BCO', 'WTICO', 'NATGAS', 'CORN', 'WHEAT', 'SOYBN', 'SUGAR',
    'COFFEE', 'COCOA', 'COTTON', 'XCU'];
  const BOND_RE = /(\d+YR|BUND|BOBL|GILT|JGB|BTP|OAT|UST)/i;

  const sym = (id, name, group, source, extra) =>
    Object.assign({ id: id, name: name, group: group, source: source, precision: 2 }, extra || {});

  // ------------------------------------------------------------------
  // 3. Static base catalogs (always present, instant boot)
  // ------------------------------------------------------------------
  const FX_MAJORS = ['EUR_USD', 'GBP_USD', 'USD_JPY', 'USD_CHF', 'USD_CAD', 'AUD_USD', 'NZD_USD'];
  const FX_CROSSES = ['EUR_GBP', 'EUR_JPY', 'EUR_CHF', 'EUR_CAD', 'EUR_AUD', 'EUR_NZD',
    'GBP_JPY', 'GBP_CHF', 'GBP_CAD', 'GBP_AUD', 'GBP_NZD',
    'AUD_JPY', 'AUD_CAD', 'AUD_CHF', 'AUD_NZD',
    'NZD_JPY', 'NZD_CAD', 'NZD_CHF', 'CAD_JPY', 'CAD_CHF', 'CHF_JPY'];
  const FX_EXOTIC = ['USD_CNH', 'USD_CZK', 'USD_DKK', 'USD_HKD', 'USD_HUF', 'USD_ILS',
    'USD_MXN', 'USD_NOK', 'USD_PLN', 'USD_SEK', 'USD_SGD', 'USD_THB', 'USD_TRY', 'USD_ZAR',
    'EUR_CZK', 'EUR_DKK', 'EUR_HUF', 'EUR_NOK', 'EUR_PLN', 'EUR_SEK', 'EUR_TRY', 'EUR_ZAR'];

  const JPYQ = /_(JPY)$/;
  const fxSym = (id, group) => sym(id, fxName(id), group, 'oanda', {
    oandaSymbol: id,
    yahooSymbol: fxYahoo(id),
    binanceSymbol: BINANCE_FALLBACK[id] || undefined,
    binanceFut: (BINANCE_FALLBACK[id] && BINANCE_FUT_PAIRS[BINANCE_FALLBACK[id]]) ? true : undefined,
    binanceSpot: BINANCE_FALLBACK[id] ? BINANCE_SPOT_MIRROR[BINANCE_FALLBACK[id]] || undefined : undefined,
    precision: JPYQ.test(id) ? 3 : 5,
  });

  const COMMODITIES = [
    // Metals — OANDA v20 instrument names
    ['XAU_USD', 'Gold / U.S. Dollar', 'Metals', 3],
    ['XAG_USD', 'Silver / U.S. Dollar', 'Metals', 3],
    ['XPT_USD', 'Platinum / U.S. Dollar', 'Metals', 2],
    ['XPD_USD', 'Palladium / U.S. Dollar', 'Metals', 2],
    ['XCU_USD', 'Copper / U.S. Dollar', 'Metals', 3],
    ['XAU_EUR', 'Gold / Euro', 'Metals', 3],
    ['XAU_GBP', 'Gold / British Pound', 'Metals', 3],
    ['XAU_JPY', 'Gold / Japanese Yen', 'Metals', 2],
    ['XAG_EUR', 'Silver / Euro', 'Metals', 3],
    // Energy — OANDA names: BCO_USD (Brent), WTICO_USD (WTI), NATGAS_USD
    ['BCO_USD', 'Brent Crude Oil', 'Energy', 2],
    ['WTICO_USD', 'WTI Crude Oil', 'Energy', 2],
    ['NATGAS_USD', 'Natural Gas', 'Energy', 3],
    // Agriculture — OANDA names (SOYBN_USD = soybeans)
    ['CORN_USD', 'Corn', 'Agriculture', 2],
    ['WHEAT_USD', 'Wheat', 'Agriculture', 2],
    ['SOYBN_USD', 'Soybeans', 'Agriculture', 2],
    ['SUGAR_USD', 'Sugar No.11', 'Agriculture', 3],
    ['COFFEE_USD', 'Coffee', 'Agriculture', 2],
    ['COCOA_USD', 'Cocoa', 'Agriculture', 1],
    ['COTTON_USD', 'Cotton No.2', 'Agriculture', 2],
  ];

  const STOCK_INDICES = [
    ['SPX500_USD', 'US 500 (S&P 500)', 2],
    ['NAS100_USD', 'US Tech 100 (Nasdaq)', 2],
    ['US30_USD', 'US 30 (Dow)', 2],
    ['US2000_USD', 'US SmallCap 2000 (Russell)', 2],
    ['UK100_USD', 'UK 100 (FTSE)', 2],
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

  const oandaCfd = (id, name, group, prec) => sym(id, name, group, 'oanda', {
    oandaSymbol: id,
    // XAU_USD carries NO yahooSymbol — its Yahoo feed is the COMEX
    // futures price, which would interrupt the spot chart. Its public
    // feed is the mapped Binance pair (PAXGUSDT spot) instead.
    yahooSymbol: id === 'XAU_USD' ? undefined : (YAHOO_CFD[id] || (/_USD$/.test(id) ? id.split('_')[0] : undefined)),
    binanceSymbol: BINANCE_FALLBACK[id] || undefined,
    binanceFut: (BINANCE_FALLBACK[id] && BINANCE_FUT_PAIRS[BINANCE_FALLBACK[id]]) ? true : undefined,
    binanceSpot: BINANCE_FALLBACK[id] ? BINANCE_SPOT_MIRROR[BINANCE_FALLBACK[id]] || undefined : undefined,
    precision: prec || 2,
  });

  function buildForex() {
    const out = [];
    for (const id of FX_MAJORS) out.push(fxSym(id, 'Majors'));
    for (const id of FX_CROSSES) out.push(fxSym(id, 'Crosses'));
    for (const id of FX_EXOTIC) out.push(fxSym(id, 'Exotic Pairs'));
    return out;
  }
  function buildCommodities() {
    return COMMODITIES.map((r) => oandaCfd(r[0], r[1], r[2], r[3]));
  }
  function buildStocks() {
    const out = STOCK_INDICES.map((r) => oandaCfd(r[0], r[1], 'Indices', r[2]));
    for (const r of STOCK_SHARES) out.push(oandaCfd(r[0], r[1], 'Shares', 2));
    return out;
  }
  function buildHeatmap() {
    // combined static universe for the market-heatmap page: forex +
    // commodities + stocks + the crypto majors. The crypto page's async
    // expansion does NOT run here — the heatmap pulls live Binance
    // tickers directly and sizes tiles by real quoted volume.
    return buildForex().concat(buildCommodities(), buildStocks(), buildCryptoStarters());
  }

  // ---- crypto starter list (~40 majors, live while the full list loads)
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
    WLD: 'Worldcoin', USDT: 'Tether', USDC: 'USD Coin', PAXG: 'PAX Gold',
  };
  const Q_NAMES = { USDT: 'TetherUS', USDC: 'USD Coin', FDUSD: 'First Digital USD',
    TUSD: 'TrueUSD', BTC: 'Bitcoin', ETH: 'Ethereum', BNB: 'BNB', TRY: 'Turkish Lira',
    EUR: 'Euro', BRL: 'Brazilian Real', ARS: 'Argentine Peso', DAI: 'DAI', XUSD: 'StablecoinX' };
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
  const cryptoGroup = (q) => (q === 'USDT' ? 'USDT Pairs' : (/^(USDC|FDUSD|TUSD|DAI|XUSD)$/.test(q) ? 'Stablecoin Pairs' : 'Other Quotes'));
  function cryptoSym(pair, prec, fut) {
    // fut = .P perpetual twin — Binance USDⓈ-M futures prices (they drift
    // from spot); listed as a SEPARATE instrument right next to its spot
    // twin, never merged into it. The id carries the .P suffix, the
    // binanceSymbol stays the bare upstream pair.
    const bare = fut ? pair.replace(/\.P$/, '') : pair;
    const b = bare.replace(/(USDT|USDC|FDUSD|TUSD|BTC|ETH|BNB|TRY|EUR|BRL|ARS|DAI|XUSD)$/, '');
    const qm = bare.match(/(USDT|USDC|FDUSD|TUSD|BTC|ETH|BNB|TRY|EUR|BRL|ARS|DAI|XUSD)$/);
    const q = qm ? qm[1] : '';
    return sym(pair, (ASSET_NAMES[b] || b) + (fut ? ' Perp' : '') + ' / ' + (Q_NAMES[q] || q), cryptoGroup(q), fut ? 'binance-fut' : 'binance-spot', {
      binanceSymbol: bare, precision: Math.max(0, Math.min(8, prec === undefined ? 4 : prec)),
    });
  }
  // perp majors — .P twins of the biggest USDⓈ-M contracts (the full
  // list arrives with the async catalog expansion below)
  const PERP_STARTERS = [
    ['BTCUSDT.P', 2], ['ETHUSDT.P', 2], ['SOLUSDT.P', 2], ['BNBUSDT.P', 2],
    ['XRPUSDT.P', 4], ['DOGEUSDT.P', 5], ['ADAUSDT.P', 4], ['AVAXUSDT.P', 2],
    ['LINKUSDT.P', 2], ['LTCUSDT.P', 2],
  ];
  function buildCryptoStarters() {
    const out = STARTERS.map((r) => cryptoSym(r[0], r[1]));
    // slot each .P twin right after its own spot pair (BTCUSDT, BTCUSDT.P,
    // ETHUSDT, ETHUSDT.P, …) so spot and perp are adjacent from first paint
    for (let i = PERP_STARTERS.length - 1; i >= 0; i--) {
      const r = PERP_STARTERS[i];
      const bare = r[0].replace(/\.P$/, '');
      const at = out.findIndex((s) => s.id === bare);
      out.splice(at === -1 ? out.length : at + 1, 0, cryptoSym(r[0], r[1], true));
    }
    return out;
  }

  // ------------------------------------------------------------------
  // 4. Install the synchronous starter catalog + per-category symbol
  // ------------------------------------------------------------------
  const DEFAULT_SYM = { crypto: 'BTCUSDT', forex: 'EUR_USD', commodities: 'XAU_USD', stocks: 'SPX500_USD', heatmap: 'BTCUSDT' };
  const builders = { forex: buildForex, commodities: buildCommodities, stocks: buildStocks, crypto: buildCryptoStarters, heatmap: buildHeatmap };
  C.SYMBOLS = builders[cat]();

  // tiny localStorage helpers shared with the async expansion below
  // (v52.9.1: hoisted here so pickDefault() can read the Binance cache too)
  const BINANCE_LS_KEY = 'cx.cat.binance.v2';
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* quota */ } }

  function pickDefault() {
    const saved = C.loadCatSymbol(cat);
    if (saved && C.getSymbol(saved)) return saved;
    // crypto: the starter list only carries the ~50 majors — a saved pair
    // beyond it (JCTUSDT.P, …) is restored straight from the cached Binance
    // catalog so a reload keeps the instrument the visitor was actually
    // trading. expandCrypto() replaces the list moments later; install()
    // keeps the active symbol as long as the fresh list still has it.
    if (cat === 'crypto' && saved) {
      const box = lsGet(BINANCE_LS_KEY);
      const row = box && Array.isArray(box.list)
        ? box.list.find((r) => r && r[0] === saved) : null;
      if (row) {
        const def = cryptoSym(row[0], row[1], /\.P$/.test(row[0]));
        if (!C.getSymbol(def.id)) C.SYMBOLS.push(def);
        return def.id;
      }
    }
    const d = DEFAULT_SYM[cat];
    return C.getSymbol(d) ? d : C.SYMBOLS[0].id;
  }
  C.settings.symbolId = pickDefault();
  C.state.symbolId = C.settings.symbolId;

  /** Category meta used by watchlist.js / category.js */
  C.catalog = {
    category: cat,
    label: CAT_LABEL,
    defaultSymbol: DEFAULT_SYM[cat],
    // kept up to date for the "N pairs" caption
    count: () => C.SYMBOLS.length,
  };

  // ------------------------------------------------------------------
  // 5. Async catalog expansion (lsGet/lsSet + BINANCE_LS_KEY live in
  //    section 4 — pickDefault() reads the same cache)
  // ------------------------------------------------------------------
  function install(newList) {
    if (!newList || !newList.length) return false;
    const active = C.state.symbolId;
    C.SYMBOLS = newList;
    // keep the active symbol if it survived, else fall back
    if (!C.getSymbol(active)) {
      const d = DEFAULT_SYM[cat];
      C.settings.symbolId = C.getSymbol(d) ? d : C.SYMBOLS[0].id;
      C.state.symbolId = C.settings.symbolId;
      try { C.saveCatSymbol(cat, C.state.symbolId); } catch (e) { /* ignore */ }
      C.emit('symbol-changed', C.state.symbolId);
    }
    C.emit('catalog-changed', { category: cat, count: C.SYMBOLS.length });
    return true;
  }

  // ---- 5a. crypto: every TRADING spot pair + USDⓈ-M perp on Binance ----
  function expandCrypto() {
    if (cat !== 'crypto') return;
    const box = lsGet(BINANCE_LS_KEY); // v2 key: rows may carry .P perp twins
    const FRESH = 24 * 3600 * 1000;
    if (box && box.ts && (Date.now() - box.ts) < FRESH && Array.isArray(box.list) && box.list.length > 50) {
      install(box.list.map((r) => cryptoSym(r[0], r[1], /\.P$/.test(r[0]))));
      return;
    }
    C.fetchJSON(C.apiBase + 'binance_symbols.php', 25000).then((r) => {
      if (!r.ok || !r.json || !r.json.ok || !Array.isArray(r.json.symbols) || !r.json.symbols.length) return;
      const Q_ORDER = { USDT: 0, FDUSD: 1, USDC: 1, TUSD: 1, DAI: 1, BTC: 2, ETH: 2, BNB: 2 };
      const rows = r.json.symbols.slice(0, 3000).map((s) => [s.s, s.p])
        .concat((Array.isArray(r.json.perps) ? r.json.perps : []).map((s) => [s.s + '.P', s.p]));
      // the starter .P majors are always kept — a proxy that served an
      // empty perp list (futures outage / upstream ban) must not wipe
      // the perp pairs off the page
      const have = new Set(rows.map((r0) => r0[0]));
      for (const r0 of PERP_STARTERS) if (!have.has(r0[0])) rows.push(r0.slice());
      // quote weight by the BARE symbol so a perp sorts right after its
      // own spot twin (BTCUSDT, BTCUSDT.P, BTCUSDC, …)
      const qw = (x) => {
        const m = String(x).replace(/\.P$/, '').match(/(USDT|USDC|FDUSD|TUSD|BTC|ETH|BNB|TRY|EUR|BRL|ARS|DAI|XUSD)$/);
        return Q_ORDER[m ? m[0] : 'ZZ'] === undefined ? 3 : Q_ORDER[m ? m[0] : 'ZZ'];
      };
      rows.sort((a, b) => {
        const wa = qw(a[0]), wb = qw(b[0]);
        if (wa !== wb) return wa - wb;
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
      });
      lsSet(BINANCE_LS_KEY, { ts: Date.now(), list: rows });
      install(rows.map((r2) => cryptoSym(r2[0], r2[1], /\.P$/.test(r2[0]))));
    }).catch(() => { /* keep starter list */ });
  }

  // ---- 5b. forex/commodities/stocks: the OANDA account's instruments --
  const LS_OANDA = 'cx.cat.oanda.v1';
  function oandaYahoo(id, type) {
    if (type === 'CURRENCY') return fxYahoo(id);
    if (YAHOO_CFD[id]) return YAHOO_CFD[id];
    const stemQ = id.match(/^([A-Z0-9.\-]{1,8})_([A-Z]{3})$/);
    if (stemQ && stemQ[2] === 'USD' && !BOND_RE.test(stemQ[1])) return stemQ[1];
    return undefined;
  }
  function classifyOanda(inst) {
    const id = inst.n, type = inst.t || 'CFD';
    const stem = id.split('_')[0];
    if (BOND_RE.test(stem)) return null;
    if (type === 'CURRENCY') return cat === 'forex' ? 'Majors' : null;
    if (type === 'METAL') return cat === 'commodities' ? 'Metals' : null;
    // CFD: route to the right page by stem
    if (INDEX_STEMS.indexOf(stem) !== -1) return cat === 'stocks' ? 'Indices' : null;
    if (COMMODITY_STEMS.indexOf(stem) !== -1) return cat === 'commodities' ? 'Energy' : null;
    if (/^(XAU|XAG|XPT|XPD|XCU)/.test(stem)) return cat === 'commodities' ? 'Metals' : null;
    const mq = id.match(/^([A-Z0-9.\-]{1,8})_([A-Z]{3})$/);
    if (mq) return cat === 'stocks' ? 'Shares' : null;
    return null;
  }
  function expandOanda() {
    if (cat === 'crypto' || cat === 'heatmap') return; // heatmap keeps its combined static universe
    if ((C.oandaDownUntil || 0) > Date.now()) return; // OANDA circuit open — static catalog stands
    const box = lsGet(LS_OANDA);
    const FRESH = 12 * 3600 * 1000;
    const apply = (instruments) => {
      const known = new Set(C.SYMBOLS.map((s) => s.id));
      const have = new Set();
      const extra = [];
      for (const inst of instruments) {
        if (!inst || !inst.n || known.has(inst.n)) continue;
        have.add(inst.n);
        const group = classifyOanda(inst);
        if (!group) continue;
        const id = inst.n, type = inst.t || 'CFD';
        const entry = sym(id, inst.d || (type === 'CURRENCY' ? fxName(id) : id), group, 'oanda', {
          oandaSymbol: id,
          yahooSymbol: oandaYahoo(id, type),
          binanceSymbol: BINANCE_FALLBACK[id] || undefined,
          precision: Math.max(0, Math.min(8, inst.p === undefined ? 2 : inst.p)),
        });
        extra.push(entry);
      }
      // PRUNE to what the account really supports: an entry stays only if
      // OANDA lists it OR it has a real-time Binance fallback (tokenized
      // stocks/ETFs, PAXG gold). Yahoo-only instruments are removed so the
      // page shows only OANDA-supported + Binance-backed assets.
      const kept = C.SYMBOLS.filter((s) =>
        s.source === 'binance-spot' || s.binanceSymbol || have.has(s.oandaSymbol || s.id));
      if (!kept.length && !extra.length) return;
      // groups keep their static order, new entries append per group
      const merged = kept.concat(extra);
      const order = [];
      const seen = new Set();
      for (const s of merged) { if (!seen.has(s.group)) { seen.add(s.group); order.push(s.group); } }
      merged.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
      install(merged);
    };
    if (box && box.ts && (Date.now() - box.ts) < FRESH && Array.isArray(box.instruments) && box.instruments.length) {
      apply(box.instruments);
      return;
    }
    C.fetchJSON(C.apiBase + 'oanda.php?action=instruments', 20000).then((r) => {
      if (!r.ok || !r.json || !r.json.ok || !Array.isArray(r.json.instruments) || !r.json.instruments.length) {
        // Unusable response (not configured / upstream down) — stop asking
        // for 5 minutes so the console and the network stay quiet.
        C.oandaDownUntil = Date.now() + 5 * 60 * 1000;
        return;
      }
      lsSet(LS_OANDA, { ts: Date.now(), instruments: r.json.instruments });
      apply(r.json.instruments);
    }).catch(() => { C.oandaDownUntil = Date.now() + 5 * 60 * 1000; /* static catalog stands */ });
  }

  // run expansions shortly after first paint (chart loads immediately)
  setTimeout(expandCrypto, 400);
  setTimeout(expandOanda, 900);
})();
