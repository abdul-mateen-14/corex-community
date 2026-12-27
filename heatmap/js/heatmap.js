/* =========================================================================
 * CoreX site — heatmap.js
 * Market heatmap page (/heatmap/): a squarified treemap of 24h
 * performance for every CoreX market. Main-site edition — loads the
 * chart app core (app.js + catalog.js) from the Light tree; the PHP
 * proxies resolve via COREX.apiBase automatically.
 *
 *  - CRYPTO — real Binance data, fetched directly by the browser with
 *    the same host-failover the terminal uses:
 *      spot : /api/v3/ticker/24hr?symbols=[…]  (batched, top tiles by
 *             24h QUOTED volume — real sizes)
 *      perps: /fapi/v1/ticker/24hr (full USDⓈ-M list in one call)
 *    The pair universe comes from the catalog cache the crypto page
 *    maintains (cx.cat.binance.v2) so the heatmap shows the same pairs
 *    the terminal trades — with the ~44 majors as the instant fallback.
 *  - FOREX / COMMODITIES / STOCKS — the static OANDA/Yahoo catalog,
 *    quoted through the terminal's own same-origin PHP proxies
 *    (api/oanda.php daily candle → 24h change vs daily open, Yahoo
 *    chart meta → change vs previous close), staggered in small
 *    concurrent slices exactly like the terminal's rail quotes.
 *    No volume data exists for CFDs, so tiles are sized by |change|.
 *
 *  Colors/labels come from CSS classes — this file is byte-identical
 *  in the light and dark trees.
 *
 *  Click a tile → jumps into that market's chart page with the symbol
 *  pre-selected (same per-category symbol memory the rail uses).
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  if (!C || !C.SYMBOLS) return;
  document.title = 'CoreX — Market Heatmap';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  // ------------------------------------------------------------------
  // Topbar tabs — Terminal | four markets | Heatmap (active). Relative
  // hrefs resolve against <base href="../"> like every app page.
  // ------------------------------------------------------------------
  const tabsEl = document.getElementById('hm-tabs');
  if (tabsEl) {
    let html = '<a class="cat-tab cat-home" href="" title="Back to the trading terminal">' +
      '<svg viewBox="0 0 24 24" width="13" height="13"><path d="M4 11l8-7 8 7M6.5 9.5V20h11V9.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '<span>Terminal</span></a>';
    for (const k of C.CATEGORIES) {
      html += '<a class="cat-tab" href="' + k.id + '/">' + k.label + '</a>';
    }
    html += '<a class="cat-tab active" href="heatmap/" title="Market heatmap">Heatmap</a>';
    tabsEl.innerHTML = html;
  }

  // ------------------------------------------------------------------
  // Markets + persisted view state
  // ------------------------------------------------------------------
  const GROUPS_BY_MKT = {
    crypto: ['USDT Pairs', 'Stablecoin Pairs', 'Other Quotes'],
    forex: ['Majors', 'Crosses', 'Exotic Pairs'],
    commodities: ['Metals', 'Energy', 'Agriculture'],
    stocks: ['Indices', 'Shares'],
  };
  const MKT_PAGE = { crypto: 'crypto', forex: 'forex', commodities: 'commodities', stocks: 'stocks' };
  const KEY = 'corex_hm_v1';

  const state = { mkt: 'crypto', perp: false };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s && typeof s === 'object') {
      if (GROUPS_BY_MKT[s.mkt]) state.mkt = s.mkt;
      state.perp = !!s.perp;
    }
  } catch (e) { /* defaults */ }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  const mapEl = document.getElementById('hm-map');
  const subEl = document.getElementById('hm-sub');
  const noteEl = document.getElementById('hm-note');
  const tipEl = document.getElementById('hm-tip');
  const segEl = document.getElementById('hm-perp-seg');
  const tabsHost = document.getElementById('hm-market-tabs');
  if (!mapEl || !subEl || !noteEl || !tipEl || !tabsHost) return;

  // rows: id -> { id, sym, chg, price, vol, hi, lo }
  const rows = new Map();
  let lastFetch = { crypto: 0, forex: 0, commodities: 0, stocks: 0 };
  let fetching = { crypto: false, forex: false, commodities: false, stocks: false };

  // ------------------------------------------------------------------
  // Formatting helpers
  // ------------------------------------------------------------------
  function fmtPct(v) {
    if (!Number.isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
  }
  function fmtPrice(v, p) {
    if (!Number.isFinite(v)) return '—';
    return v.toLocaleString('en-US', { minimumFractionDigits: p, maximumFractionDigits: p });
  }
  function fmtVol(v) {
    if (!Number.isFinite(v)) return '—';
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
    return '$' + v.toFixed(0);
  }
  function precisionOf(r) {
    return r.sym ? r.sym.precision : 2;
  }
  function tileLabel(r) {
    if (r.sym) {
      if (r.sym.source === 'binance-spot' || r.sym.source === 'binance-fut') {
        return r.sym.binanceSymbol.replace(/(USDT|USDC|FDUSD|TUSD|DAI|BTC|ETH|BNB|TRY|EUR|BRL|ARS|XUSD)$/, '');
      }
      return r.sym.id.split('_')[0];
    }
    return String(r.id).replace(/\.P$/, '').replace(/(USDT|USDC|FDUSD|TUSD|DAI|BTC|ETH|BNB|TRY|EUR|BRL|ARS|XUSD)$/, '') || r.id;
  }
  function longName(r) {
    if (r.sym) return r.sym.name;
    const m = String(r.id).replace(/\.P$/, '').match(/^(.+?)(USDT|USDC|FDUSD|TUSD|DAI|BTC|ETH|BNB|TRY|EUR|BRL|ARS|XUSD)$/);
    return m ? (m[1] + ' / ' + m[2]) : r.id;
  }

  // ------------------------------------------------------------------
  // Binance REST — same two-host failover as the terminal's data.js
  // ------------------------------------------------------------------
  const BINANCE_REST = ['https://api.binance.com/api/v3', 'https://data-api.binance.vision/api/v3'];
  const BINANCE_FAPI = 'https://fapi.binance.com/fapi/v1';
  let restIdx = 0;
  async function binanceGet(bases, path, ms) {
    let lastErr = null;
    for (let attempt = 0; attempt < bases.length; attempt++) {
      const base = bases[(restIdx + attempt) % bases.length];
      try {
        const ctl = ('AbortController' in window) ? new AbortController() : null;
        const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch (e) { /* */ } }, ms) : null;
        let r;
        try {
          r = await fetch(base + path, ctl ? { signal: ctl.signal } : undefined);
        } finally {
          if (timer) clearTimeout(timer);
        }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        restIdx = (restIdx + attempt) % bases.length;
        return await r.json();
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('Binance unreachable');
  }

  function mergeTickers(arr, perp) {
    for (const t of arr || []) {
      if (!t || !t.symbol) continue;
      const id = t.symbol + (perp ? '.P' : '');
      rows.set(id, {
        id: id,
        sym: C.getSymbol(id) || null,
        chg: parseFloat(t.priceChangePercent),
        price: parseFloat(t.lastPrice),
        vol: parseFloat(t.quoteVolume),
        hi: parseFloat(t.highPrice),
        lo: parseFloat(t.lowPrice),
      });
    }
  }

  /** The crypto page's cached full pair list (same key catalog.js uses)
   *  gives the heatmap the real universe without a catalog swap. */
  function catCacheRows() {
    try {
      const b = JSON.parse(localStorage.getItem('cx.cat.binance.v2') || 'null');
      if (b && Array.isArray(b.list) && b.list.length > 50) return b.list;
    } catch (e) { /* ignore */ }
    return null;
  }

  async function loadCrypto() {
    const list = catCacheRows();
    if (state.perp) {
      // full futures ticker list is ONE small request — fetch all, keep
      // the ones the catalog knows about (perp twins), cap at render
      const arr = await binanceGet([BINANCE_FAPI], '/ticker/24hr', 15000);
      const known = new Set(list ? list.filter((r) => /\.P$/.test(r[0])).map((r) => r[0].replace(/\.P$/, '')) : []);
      const fromCatalog = C.SYMBOLS.filter((s) => s.source === 'binance-fut').map((s) => s.binanceSymbol);
      for (const s of fromCatalog) known.add(s);
      mergeTickers((arr || []).filter((t) => !known.size || known.has(t.symbol)), true);
    } else {
      let want = list ? list.filter((r) => !/\.P$/.test(r[0])).map((r) => r[0]) : [];
      if (!want.length) want = C.SYMBOLS.filter((s) => s.source === 'binance-spot').map((s) => s.binanceSymbol);
      want = want.slice(0, 600); // bounded: ≤3 batched requests
      for (let i = 0; i < want.length; i += 200) {
        const chunk = want.slice(i, i + 200);
        const param = encodeURIComponent(JSON.stringify(chunk));
        const arr = await binanceGet(BINANCE_REST, '/ticker/24hr?symbols=' + param, 15000);
        mergeTickers(arr, false);
      }
    }
  }

  // ------------------------------------------------------------------
  // Server-fed markets (forex / commodities / stocks) — same endpoint
  // contract as data.js's rail quotes, staggered in small slices
  // ------------------------------------------------------------------
  async function oandaQuote(s) {
    const url = C.apiBase + 'oanda.php?instrument=' + encodeURIComponent(s.oandaSymbol) + '&granularity=D&count=2';
    const r = await C.fetchJSON(url, 12000);
    if (!r.ok || !r.json || !r.json.ok || !Array.isArray(r.json.candles) || !r.json.candles.length) {
      throw new Error((r.json && r.json.error) || 'bad response');
    }
    const last = r.json.candles[r.json.candles.length - 1];
    rows.set(s.id, {
      id: s.id, sym: s,
      chg: last.open ? ((last.close - last.open) / last.open) * 100 : 0,
      price: last.close, vol: null, hi: last.high, lo: last.low,
    });
  }
  async function yahooQuote(s) {
    if (!s.yahooSymbol) return;
    const url = C.apiBase + 'yahoo.php?symbol=' + encodeURIComponent(s.yahooSymbol) + '&interval=60m&range=1d';
    const r = await C.fetchJSON(url, 15000);
    const res = r.json && r.json.chart && r.json.chart.result && r.json.chart.result[0];
    const meta = res && res.meta;
    if (!meta || !Number.isFinite(meta.regularMarketPrice)) return;
    const prev = meta.chartPreviousClose != null ? meta.chartPreviousClose : meta.previousClose;
    rows.set(s.id, {
      id: s.id, sym: s,
      chg: prev ? ((meta.regularMarketPrice - prev) / prev) * 100 : 0,
      price: meta.regularMarketPrice, vol: null,
      hi: null, lo: null,
    });
  }
  async function loadServer(mkt) {
    const list = C.SYMBOLS.filter((s) => GROUPS_BY_MKT[mkt].indexOf(s.group) !== -1);
    let idx = 0;
    async function worker() {
      while (idx < list.length) {
        const s = list[idx++];
        try {
          await oandaQuote(s);
        } catch (e) {
          try { await yahooQuote(s); } catch (e2) { /* leave missing */ }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(12, list.length) }, worker));
  }

  // ------------------------------------------------------------------
  // Squarified treemap (Bruls–Huizing–van Wijk)
  // ------------------------------------------------------------------
  function worstRatio(row, area, side) {
    const thick = area / side;
    let worst = 0;
    for (const r of row) {
      const len = r.a / thick;
      worst = Math.max(worst, Math.max(len / thick, thick / len));
    }
    return worst;
  }
  function squarify(items, W, H) {
    const total = items.reduce((s, it) => s + it.size, 0);
    if (!(total > 0) || !(W > 10) || !(H > 10)) return [];
    const scale = (W * H) / total;
    const arr = [];
    for (const it of items) {
      const a = it.size * scale;
      if (a > 0) arr.push({ it, a });
    }
    const rects = [];
    let x = 0, y = 0, w = W, h = H, i = 0;
    while (i < arr.length) {
      const side = Math.min(w, h);
      const row = [arr[i]];
      let rowArea = arr[i].a;
      let worst = worstRatio(row, rowArea, side);
      i++;
      while (i < arr.length) {
        const cand = row.concat([arr[i]]);
        const candArea = rowArea + arr[i].a;
        const candWorst = worstRatio(cand, candArea, side);
        if (candWorst <= worst) { row.push(arr[i]); rowArea = candArea; worst = candWorst; i++; }
        else break;
      }
      const thick = rowArea / side;
      let off = 0;
      if (w >= h) {
        for (const r of row) {
          const rh = r.a / thick;
          rects.push({ x: x, y: y + off, w: thick, h: rh, it: r.it });
          off += rh;
        }
        x += thick; w -= thick;
      } else {
        for (const r of row) {
          const rw = r.a / thick;
          rects.push({ x: x + off, y: y, w: rw, h: thick, it: r.it });
          off += rw;
        }
        y += thick; h -= thick;
      }
      if (thick <= 0) break;
    }
    return rects;
  }

  function bucket(c) {
    if (c >= 3) return 'hm-t-up3';
    if (c >= 1) return 'hm-t-up2';
    if (c > 0.05) return 'hm-t-up1';
    if (c > -0.05) return 'hm-t-flat';
    if (c > -1) return 'hm-t-dn1';
    if (c > -3) return 'hm-t-dn2';
    return 'hm-t-dn3';
  }

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------
  let lastRendered = 0;
  function render() {
    const mkt = state.mkt;
    let items = [];
    for (const r of rows.values()) {
      if (!r || !Number.isFinite(r.chg) || !Number.isFinite(r.price)) continue;
      if (mkt === 'crypto') {
        const isPerp = /\.P$/.test(r.id);
        if (isPerp !== state.perp) continue;
      } else if (!r.sym || GROUPS_BY_MKT[mkt].indexOf(r.sym.group) === -1) {
        continue;
      }
      items.push(r);
    }
    if (mkt === 'crypto') {
      items.sort((a, b) => (b.vol || 0) - (a.vol || 0));
      items = items.slice(0, state.perp ? 80 : 120);
    } else {
      items.sort((a, b) => Math.abs(b.chg) - Math.abs(a.chg));
    }

    const sized = items.map((r) => ({
      r,
      size: mkt === 'crypto'
        ? Math.max(r.vol || 0, 1e-9)
        : Math.max(Math.abs(r.chg), 0.05),
    }));

    const W = mapEl.clientWidth, H = mapEl.clientHeight;
    const frag = document.createDocumentFragment();
    let tiles = 0;
    if (sized.length && W > 60 && H > 60) {
      const rects = squarify(sized, W - 8, H - 8);
      for (const rc of rects) {
        const r = rc.it.r;
        if (rc.w < 9 || rc.h < 9) continue;
        const d = document.createElement('div');
        d.className = 'hm-tile ' + bucket(r.chg) + (/\.P$/.test(r.id) ? ' hm-t-perp' : '');
        d.dataset.id = r.id;
        d.style.left = Math.round(4 + rc.x + 1) + 'px';
        d.style.top = Math.round(4 + rc.y + 1) + 'px';
        d.style.width = Math.max(2, Math.round(rc.w - 2)) + 'px';
        d.style.height = Math.max(2, Math.round(rc.h - 2)) + 'px';
        const big = rc.w >= 76 && rc.h >= 42;
        const mid = rc.w >= 44 && rc.h >= 24;
        if (big) {
          d.innerHTML = '<span class="hm-t-id">' + esc(tileLabel(r)) + '</span>' +
            '<span class="hm-t-chg">' + fmtPct(r.chg) + '</span>';
        } else if (mid) {
          d.innerHTML = '<span class="hm-t-id">' + esc(tileLabel(r)) + '</span>';
        } else {
          d.innerHTML = '<span class="hm-t-id" style="font-size:9px">' + esc(tileLabel(r).slice(0, 3)) + '</span>';
        }
        d.title = longName(r) + '  ' + fmtPct(r.chg);
        frag.appendChild(d);
        tiles++;
      }
    }
    mapEl.innerHTML = '';
    if (!sized.length) {
      const msg = document.createElement('div');
      msg.className = 'hm-msg';
      msg.textContent = fetching[mkt]
        ? 'Loading live ' + mkt + ' data…'
        : 'No live data right now — the feed did not answer. Try again in a moment.';
      frag.appendChild(msg);
    }
    mapEl.appendChild(frag);
    lastRendered = Date.now();
    return tiles;
  }

  function refreshHead(tiles, err) {
    const mktLabel = state.mkt.charAt(0).toUpperCase() + state.mkt.slice(1);
    if (err) {
      subEl.textContent = mktLabel + ' · feed error — ' + err;
    } else if (tiles) {
      subEl.textContent = mktLabel + (state.mkt === 'crypto' ? (state.perp ? ' · perpetuals' : ' · spot') : '') +
        ' · ' + tiles + ' tiles · updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } else {
      subEl.textContent = mktLabel + ' · connecting to the feeds…';
    }
    const notes = {
      crypto: state.perp
        ? 'Top 80 Binance USDⓈ-M perpetuals · tile size = 24h quoted volume · color = 24h change · click to chart'
        : 'Top 120 Binance spot pairs by 24h volume · tile size = quoted volume · color = 24h change · click to chart',
      forex: 'Every OANDA FX pair · tile size = |24h change| · color = 24h change vs daily open · click to chart',
      commodities: 'Metals, energy & agriculture CFDs · tile size = |24h change| · click to chart',
      stocks: 'Index & share CFDs · tile size = |24h change| · color = 24h change vs previous close · click to chart',
    };
    noteEl.textContent = notes[state.mkt];
    if (segEl) segEl.hidden = state.mkt !== 'crypto';
  }

  // ------------------------------------------------------------------
  // Tooltip + click-through (delegated on the map container)
  // ------------------------------------------------------------------
  function moveTip(e) {
    const pad = 14;
    const r = tipEl.getBoundingClientRect();
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + r.width > window.innerWidth - 8) x = e.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 8) y = e.clientY - r.height - pad;
    tipEl.style.left = Math.max(8, x) + 'px';
    tipEl.style.top = Math.max(8, y) + 'px';
  }
  mapEl.addEventListener('mousemove', (e) => {
    const t = e.target.closest ? e.target.closest('.hm-tile') : null;
    if (!t) { tipEl.hidden = true; return; }
    const r = rows.get(t.dataset.id);
    if (!r) { tipEl.hidden = true; return; }
    const p = precisionOf(r);
    const cls = r.chg >= 0 ? 'up' : 'down';
    let html = '<div class="tip-id">' + esc(r.id) + '</div>' +
      '<div class="tip-name">' + esc(longName(r)) + '</div>' +
      '<div class="tip-row"><span>Price</span><b>' + fmtPrice(r.price, p) + '</b></div>' +
      '<div class="tip-row"><span>24h</span><b class="' + cls + '">' + fmtPct(r.chg) + '</b></div>';
    if (state.mkt === 'crypto' && Number.isFinite(r.vol)) {
      html += '<div class="tip-row"><span>24h volume</span><b>' + fmtVol(r.vol) + '</b></div>';
    }
    if (Number.isFinite(r.hi) && Number.isFinite(r.lo) && r.hi > 0) {
      html += '<div class="tip-row"><span>24h range</span><b>' + fmtPrice(r.lo, p) + ' – ' + fmtPrice(r.hi, p) + '</b></div>';
    }
    tipEl.innerHTML = html;
    tipEl.hidden = false;
    moveTip(e);
  });
  mapEl.addEventListener('mouseleave', () => { tipEl.hidden = true; });
  mapEl.addEventListener('click', (e) => {
    const t = e.target.closest ? e.target.closest('.hm-tile') : null;
    if (!t) return;
    const id = t.dataset.id;
    const mkt = state.mkt;
    if (mkt === 'crypto' && /\.P$/.test(id)) C.saveCatSymbol('crypto', id);
    else C.saveCatSymbol(MKT_PAGE[mkt] || mkt, id);
    location.href = '/chart/' + (MKT_PAGE[mkt] || '') + '/';
  });

  // ------------------------------------------------------------------
  // Controls
  // ------------------------------------------------------------------
  function renderTabs() {
    let html = '';
    for (const m of ['crypto', 'forex', 'commodities', 'stocks']) {
      html += '<button type="button" class="hm-tab' + (state.mkt === m ? ' active' : '') +
        '" data-mkt="' + m + '" role="tab" aria-selected="' + (state.mkt === m) + '">' +
        m.charAt(0).toUpperCase() + m.slice(1) + '</button>';
    }
    tabsHost.innerHTML = html;
    if (segEl) {
      segEl.querySelectorAll('.hm-seg-btn').forEach((b) => {
        b.classList.toggle('active', (b.dataset.perp === '1') === state.perp);
      });
    }
  }
  tabsHost.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mkt]');
    if (!b || b.dataset.mkt === state.mkt) return;
    state.mkt = b.dataset.mkt;
    persist();
    renderTabs();
    tipEl.hidden = true;
    const tiles = render();
    refreshHead(tiles);
    load(true);   // explicit user action — bypass the freshness guard
  });
  if (segEl) {
    segEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-perp]');
      if (!b) return;
      const perp = b.dataset.perp === '1';
      if (perp === state.perp) return;
      state.perp = perp;
      persist();
      renderTabs();
      tipEl.hidden = true;
      const tiles = render();
      refreshHead(tiles);
      load(true);   // explicit user action — bypass the freshness guard
    });
  }

  // legend swatches
  const legendEl = document.getElementById('hm-legend');
  if (legendEl) {
    const steps = [['hm-t-dn3', '−3%'], ['hm-t-dn2', ''], ['hm-t-dn1', ''], ['hm-t-flat', '0'],
      ['hm-t-up1', ''], ['hm-t-up2', ''], ['hm-t-up3', '+3%']];
    legendEl.innerHTML = steps.map(([cls, lbl]) =>
      '<i class="' + cls + '"></i>' + (lbl ? '<span>' + lbl + '</span>' : '')
    ).join('');
  }

  // ------------------------------------------------------------------
  // Loading + refresh loop
  // ------------------------------------------------------------------
  async function load(force) {
    const mkt = state.mkt;
    const FRESH = 30000;
    if (!force && Date.now() - lastFetch[mkt] < FRESH) return;
    if (fetching[mkt]) return;
    fetching[mkt] = true;
    let err = '';
    try {
      if (mkt === 'crypto') await loadCrypto();
      else await loadServer(mkt);
      lastFetch[mkt] = Date.now();
    } catch (e) {
      err = ((e && e.message) || 'unreachable');
    } finally {
      fetching[mkt] = false;
    }
    const tiles = render();
    refreshHead(tiles, err && !tiles ? err : '');
  }

  let resizeTimer = null;
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { render(); }, 150);
    }).observe(mapEl);
  } else {
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { render(); }, 150);
    });
  }

  renderTabs();
  render();
  refreshHead(0);
  load(true);
  setInterval(() => {
    if (!document.hidden) load(false);
  }, 60000);
})();
