/* =========================================================================
 * COREX Terminal — venues.js  (TASK 70 — multi-exchange chart feeds)
 * =========================================================================
 * The crypto catalog is Binance-native, but OKX / Bybit / Gate.io /
 * Bitget all serve the SAME public market data browser-side with CORS
 * open (verified live 2026-11: candles, tickers, funding — no key, no
 * proxy). This adapter lets a chart ride ANY of them:
 *
 *   - symbol maps       BTCUSDT → OKX "BTC-USDT", Gate "BTC_USDT", …
 *                       perp:    OKX "BTC-USDT-SWAP", Bybit linear, …
 *   - timeframe maps    tf.id ('1m'…'1d') → each venue's bar param
 *   - klines()          normalized ASC bars [{time(s),o,h,l,c}] with
 *                       pagination (beforeSec) — mirrors getKlinesOlder
 *   - ticker()          {price, pct(24h %)} for the header/watch chips
 *   - funding()         {rate (decimal), next (ms)} for perp legends
 *   - tfOk()            per-venue support matrix (Bitget perps start at
 *                       3m — no 1m — so that combo is disabled in UI)
 *
 * data.js owns WHEN this adapter is used (per-symbol chart venue choice)
 * and silences the Binance paths for a venue-fed symbol so the two feeds
 * never fight over the same candle. Selection itself lives there too
 * (C.chartVenue + localStorage), ui.js only renders the picker.
 * ========================================================================= */
(function () {
  'use strict';
  const C = window.COREX;
  if (!C || C.VENUES) return;

  /* ---------------- venue registry + symbol maps ---------------------- */
  const LIST = [
    { id: 'binance', name: 'Binance' },
    { id: 'okx',     name: 'OKX' },
    { id: 'bybit',   name: 'Bybit' },
    { id: 'gate',    name: 'Gate.io' },
    { id: 'bitget',  name: 'Bitget' },
  ];
  const byId = (id) => LIST.find((v) => v.id === id) || null;

  const Q_RE = /^(.+?)(USDT|USDC|FDUSD|TUSD)$/;

  /** Venue symbol for a catalog row, or null when the venue cannot carry
   *  it (quote asset the venue does not list under that name). */
  function mapSym(venueId, sym, perp) {
    const base = sym.binanceSymbol || '';
    const m = Q_RE.exec(base);
    if (!m) return null;                        // BTC/ETH/BNB-quoted pairs — Binance-only in v1
    const a = m[1], q = m[2];
    switch (venueId) {
      case 'okx':    return perp ? (a + '-' + q + '-SWAP') : (a + '-' + q);
      case 'gate':   return a + '_' + q;                       // spot + futures share the name
      case 'bybit':  return base;                              // spot + linear share the name
      case 'bitget': return base;                              // spot + usdt-futures share the name
      default:       return null;
    }
  }

  /* ---------------- timeframe maps + support matrix -------------------- */
  // tf ids used by the chart: 1m 5m 15m 1h 4h 1d. Bitget uses TWO naming
  // schemes: spot wants '5min' style, USDⓈ-M futures want '5m' style and
  // start at 3m (verified live — '1min' on mix returns 400171).
  const TF = {
    okx:    { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D' },
    bybit:  { '1m': '1',  '5m': '5',  '15m': '15',  '1h': '60', '4h': '240', '1d': 'D' },
    gate:   { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d' },
    bitgetSpot: { '1m': '1min', '5m': '5min', '15m': '15min', '1h': '1H', '4h': '4H', '1d': '1D' },
    bitgetPerp: { '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D' },  // no 1m
  };
  const tfMap = (venueId, perp) =>
    venueId === 'bitget' ? (perp ? TF.bitgetPerp : TF.bitgetSpot) : TF[venueId];

  function tfOk(venueId, perp, tfId) {
    if (!byId(venueId) || venueId === 'binance') return true;
    const t = tfMap(venueId, perp);
    return !!(t && t[tfId]);
  }

  /* ---------------- fetch helper --------------------------------------- */
  async function gj(url, ms) {
    const r = await C.fetchJSON(url, ms || 12000);
    if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : 'network'));
    return r.json;
  }
  const num = (x) => { const n = parseFloat(x); return Number.isFinite(n) ? n : NaN; };

  /* ---------------- klines (initial + older pages) --------------------- */
  // Every parser returns ASC-ordered bars with unix-SECOND times; the
  // newest (still-forming) candle is always included.
  const P = {
    okx(rows) {
      const out = [];
      for (const r of rows || []) {
        // [ts(ms), o, h, l, c, vol, volCcy, volCcyQuote, confirm]
        const t = Math.floor(num(r[0]) / 1000);
        const o = num(r[1]), h = num(r[2]), l = num(r[3]), c = num(r[4]);
        if (Number.isFinite(t) && Number.isFinite(o) && Number.isFinite(h) &&
            Number.isFinite(l) && Number.isFinite(c)) out.push({ time: t, open: o, high: h, low: l, close: c,
          volume: num(r[5]) || 0 });
      }
      out.sort((a, b) => a.time - b.time);
      return out;
    },
    bybit(rows) {
      const out = [];
      for (const r of rows || []) {
        // [ts(ms), o, h, l, c, volume, turnover]
        const t = Math.floor(num(r[0]) / 1000);
        const o = num(r[1]), h = num(r[2]), l = num(r[3]), c = num(r[4]);
        if (Number.isFinite(t) && Number.isFinite(o) && Number.isFinite(h) &&
            Number.isFinite(l) && Number.isFinite(c)) out.push({ time: t, open: o, high: h, low: l, close: c,
          volume: num(r[5]) || 0 });
      }
      out.sort((a, b) => a.time - b.time);
      return out;
    },
    gateSpot(rows) {
      const out = [];
      for (const r of rows || []) {
        // [ts(s), quoteVolume, close, high, low, open, baseVolume, complete]
        const t = num(r[0]);
        const o = num(r[5]), h = num(r[3]), l = num(r[4]), c = num(r[2]);
        if (Number.isFinite(t) && Number.isFinite(o) && Number.isFinite(h) &&
            Number.isFinite(l) && Number.isFinite(c)) out.push({ time: t, open: o, high: h, low: l, close: c,
          volume: num(r[6]) || 0 });
      }
      out.sort((a, b) => a.time - b.time);
      return out;
    },
    gateFut(rows) {
      const out = [];
      for (const r of rows || []) {
        // {t(s), o, c, l, h, v, sum}
        const t = num(r && r.t), o = num(r && r.o), h = num(r && r.h),
          l = num(r && r.l), c = num(r && r.c);
        if (Number.isFinite(t) && Number.isFinite(o) && Number.isFinite(h) &&
            Number.isFinite(l) && Number.isFinite(c)) out.push({ time: t, open: o, high: h, low: l, close: c,
          volume: num(r && r.v) || 0 });
      }
      out.sort((a, b) => a.time - b.time);
      return out;
    },
    bitget(rows) {
      const out = [];
      for (const r of rows || []) {
        // [ts(ms), o, h, l, c, baseVol, quoteVol, …]
        const t = Math.floor(num(r[0]) / 1000);
        const o = num(r[1]), h = num(r[2]), l = num(r[3]), c = num(r[4]);
        if (Number.isFinite(t) && Number.isFinite(o) && Number.isFinite(h) &&
            Number.isFinite(l) && Number.isFinite(c)) out.push({ time: t, open: o, high: h, low: l, close: c,
          volume: num(r[5]) || 0 });
      }
      out.sort((a, b) => a.time - b.time);
      return out;
    },
  };

  /** Initial load: up to ~900–1000 bars. beforeSec=null; older pages pass
   *  the exclusive upper bound (unix seconds), same contract as
   *  C.getKlinesOlder. Throws on venue failure — data.js reverts. */
  async function klines(venueId, sym, tfId, beforeSec) {
    const perp = sym.source === 'binance-fut';
    if (!tfOk(venueId, perp, tfId)) {
      // v52: flagged so data.js can KEEP the stored venue (this timeframe
      // simply doesn't exist here) instead of treating it as venue failure.
      const err = new Error(byId(venueId).name + ' has no ' + tfId + (perp ? ' perp' : '') + ' candles');
      err.tfUnsupported = true;
      throw err;
    }
    const vs = mapSym(venueId, sym, perp);
    if (!vs) throw new Error(byId(venueId).name + ' does not list ' + sym.binanceSymbol + (perp ? '.P' : ''));
    const evs = encodeURIComponent(vs);
    const tfv = tfMap(venueId, perp)[tfId];
    const beforeMs = beforeSec ? beforeSec * 1000 - 1 : 0;

    if (venueId === 'okx') {
      // recent candles first, then history pages for depth (300/page)
      let rows = [];
      if (!beforeSec) {
        const j = await gj('https://www.okx.com/api/v5/market/candles?instId=' + evs + '&bar=' + tfv + '&limit=300');
        rows = rows.concat(j && j.data || []);
        // one extra page ~600 bars so first paint feels like Binance's 1000
        if (rows.length === 300) {
          try {
            const j2 = await gj('https://www.okx.com/api/v5/market/history-candles?instId=' + evs +
              '&bar=' + tfv + '&after=' + encodeURIComponent(rows[rows.length - 1][0]) + '&limit=300');
            rows = rows.concat(j2 && j2.data || []);
          } catch (e) { /* depth is best-effort */ }
        }
      } else {
        const j = await gj('https://www.okx.com/api/v5/market/history-candles?instId=' + evs +
          '&bar=' + tfv + '&after=' + encodeURIComponent(String(beforeMs)) + '&limit=300');
        rows = j && j.data || [];
      }
      const bars = P.okx(rows).filter((b) => !beforeSec || b.time < beforeSec);
      return bars;
    }

    if (venueId === 'bybit') {
      const cat = perp ? 'linear' : 'spot';
      let url = 'https://api.bybit.com/v5/market/kline?category=' + cat + '&symbol=' + evs +
        '&interval=' + tfv + '&limit=1000';
      if (beforeSec) url += '&end=' + beforeMs;
      const j = await gj(url);
      const rows = j && j.result && j.result.list;
      if (!rows) throw new Error((j && j.retMsg) || 'Bybit kline error');
      return P.bybit(rows).filter((b) => !beforeSec || b.time < beforeSec);
    }

    if (venueId === 'gate') {
      const base = 'https://api.gateio.ws/api/v4/';
      let url;
      if (perp) {
        url = base + 'futures/usdt/candlesticks?contract=' + evs + '&interval=' + tfv + '&limit=1000';
        if (beforeSec) url += '&to=' + (beforeSec - 1);
      } else {
        url = base + 'spot/candlesticks?currency_pair=' + evs + '&interval=' + tfv + '&limit=1000';
        if (beforeSec) url += '&to=' + (beforeSec - 1);
      }
      const j = await gj(url);
      const bars = (perp ? P.gateFut(j) : P.gateSpot(j));
      return bars.filter((b) => !beforeSec || b.time < beforeSec);
    }

    if (venueId === 'bitget') {
      const base = perp
        ? 'https://api.bitget.com/api/v2/mix/market/candles?productType=usdt-futures&symbol='
        : 'https://api.bitget.com/api/v2/spot/market/candles?symbol=';
      let url = base + evs + '&granularity=' + tfv + '&limit=1000';
      if (beforeSec) url += '&endTime=' + beforeMs;
      const j = await gj(url);
      if (!j || j.code !== '00000' || !Array.isArray(j.data)) throw new Error((j && j.msg) || 'Bitget candles error');
      return P.bitget(j.data).filter((b) => !beforeSec || b.time < beforeSec);
    }

    throw new Error('Unknown venue ' + venueId);
  }

  /** Light poll: the two newest bars only (one request). */
  async function last(venueId, sym, tfId) {
    const perp = sym.source === 'binance-fut';
    if (!tfOk(venueId, perp, tfId)) return null;
    const vs = mapSym(venueId, sym, perp);
    if (!vs) return null;
    const evs = encodeURIComponent(vs);
    const tfv = tfMap(venueId, perp)[tfId];
    let bars = null;
    if (venueId === 'okx') {
      const j = await gj('https://www.okx.com/api/v5/market/candles?instId=' + evs + '&bar=' + tfv + '&limit=2', 8000);
      bars = P.okx(j && j.data);
    } else if (venueId === 'bybit') {
      const j = await gj('https://api.bybit.com/v5/market/kline?category=' + (perp ? 'linear' : 'spot') +
        '&symbol=' + evs + '&interval=' + tfv + '&limit=2', 8000);
      bars = P.bybit(j && j.result && j.result.list);
    } else if (venueId === 'gate') {
      const j = await gj(perp
        ? 'https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=' + evs + '&interval=' + tfv + '&limit=2'
        : 'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=' + evs + '&interval=' + tfv + '&limit=2', 8000);
      bars = perp ? P.gateFut(j) : P.gateSpot(j);
    } else if (venueId === 'bitget') {
      const j = await gj((perp
        ? 'https://api.bitget.com/api/v2/mix/market/candles?productType=usdt-futures&symbol='
        : 'https://api.bitget.com/api/v2/spot/market/candles?symbol=') + evs + '&granularity=' + tfv + '&limit=2', 8000);
      bars = (j && j.code === '00000') ? P.bitget(j.data) : null;
    }
    return bars && bars.length ? bars : null;
  }

  /* ---------------- ticker (24h price + change) ------------------------ */
  async function ticker(venueId, sym) {
    const perp = sym.source === 'binance-fut';
    const vs = mapSym(venueId, sym, perp);
    if (!vs) return null;
    const evs = encodeURIComponent(vs);
    if (venueId === 'okx') {
      const j = await gj('https://www.okx.com/api/v5/market/ticker?instId=' + evs +
        (perp ? '' : ''), 8000);   // ticker instId works for SWAP ids as-is
      const d = j && j.data && j.data[0];
      const price = num(d && d.last), open = num(d && d.open24h);
      if (!Number.isFinite(price)) return null;
      return { price, pct: Number.isFinite(open) && open > 0 ? (price - open) / open * 100 : 0 };
    }
    if (venueId === 'bybit') {
      const j = await gj('https://api.bybit.com/v5/market/tickers?category=' + (perp ? 'linear' : 'spot') +
        '&symbol=' + evs, 8000);
      const d = j && j.result && j.result.list && j.result.list[0];
      if (!d) return null;
      const price = num(perp ? d.lastPrice : d.lastPrice);
      let pct = NaN;
      if (perp) pct = num(d.price24hPcnt) * 100;
      else { const o = num(d.prevPrice24h); if (Number.isFinite(o) && o > 0) pct = (price - o) / o * 100; }
      if (!Number.isFinite(price)) return null;
      return { price, pct: Number.isFinite(pct) ? pct : 0 };
    }
    if (venueId === 'gate') {
      const j = await gj(perp
        ? 'https://api.gateio.ws/api/v4/futures/usdt/tickers?contract=' + evs
        : 'https://api.gateio.ws/api/v4/spot/tickers?currency_pair=' + evs, 8000);
      const d = Array.isArray(j) && j[0];
      const price = num(d && (perp ? d.last : d.last));
      const pct = num(d && d.change_percentage);
      if (!Number.isFinite(price)) return null;
      return { price, pct: Number.isFinite(pct) ? pct : 0 };
    }
    if (venueId === 'bitget') {
      const j = await gj(perp
        ? 'https://api.bitget.com/api/v2/mix/market/tickers?productType=usdt-futures&symbol=' + evs
        : 'https://api.bitget.com/api/v2/spot/market/tickers?symbol=' + evs, 8000);
      const d = j && j.data && j.data[0];
      const price = num(d && d.lastPr);
      let pct = NaN;
      if (d) {
        const raw = num(d.change24h);
        const open = num(d.open);
        if (Number.isFinite(raw)) pct = Math.abs(raw) < 1 ? raw * 100 : raw;   // v2 mixes fraction/%
        else if (Number.isFinite(open) && open > 0) pct = (price - open) / open * 100;
      }
      if (!Number.isFinite(price)) return null;
      return { price, pct: Number.isFinite(pct) ? pct : 0 };
    }
    return null;
  }

  /* ---------------- funding (perp) -------------------------------------- */
  async function funding(venueId, sym) {
    if (sym.source !== 'binance-fut') return null;
    const vs = mapSym(venueId, sym, true);
    if (!vs) return null;
    const evs = encodeURIComponent(vs);
    if (venueId === 'okx') {
      const j = await gj('https://www.okx.com/api/v5/public/funding-rate?instId=' + evs, 8000);
      const d = j && j.data && j.data[0];
      const rate = num(d && d.fundingRate);
      if (!Number.isFinite(rate)) return null;
      return { rate, next: num(d && d.fundingTime) || 0 };
    }
    if (venueId === 'bybit') {
      const j = await gj('https://api.bybit.com/v5/market/tickers?category=linear&symbol=' + evs, 8000);
      const d = j && j.result && j.result.list && j.result.list[0];
      const rate = num(d && d.fundingRate);
      if (!Number.isFinite(rate)) return null;
      return { rate, next: num(d && d.nextFundingTime) || 0, mark: num(d && d.markPrice) };
    }
    if (venueId === 'gate') {
      const j = await gj('https://api.gateio.ws/api/v4/futures/usdt/contracts?contract=' + evs, 8000);
      const d = Array.isArray(j) && j[0];
      const rate = num(d && d.funding_rate);
      if (!Number.isFinite(rate)) return null;
      const nextS = num(d && d.funding_next_apply);
      return { rate, next: Number.isFinite(nextS) ? nextS * 1000 : 0 };
    }
    if (venueId === 'bitget') {
      const j = await gj('https://api.bitget.com/api/v2/mix/market/current-fund-rate?productType=usdt-futures&symbol=' + evs, 8000);
      const d = j && j.data && j.data[0];
      const rate = num(d && d.fundingRate);
      if (!Number.isFinite(rate)) return null;
      return { rate, next: num(d && d.nextUpdate) || 0 };
    }
    return null;
  }

  C.VENUES = { LIST, byId, mapSym, tfOk, klines, last, ticker, funding };
})();
