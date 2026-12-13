/**
 * COREX — Binance market-data relay (Cloudflare Worker, free plan)  ·  v4
 * -----------------------------------------------------------------------
 * A tiny pass-through relay for CoreX charts, for networks where every
 * Binance domain is blocked (whole-region blocks, some campus/office
 * firewalls). The browser opens ONE WebSocket to this worker:
 *
 *   Browser  ⇄  your-worker.workers.dev  ⇄  stream.binance.com
 *
 * v4 behaviour:
 *   1. REAL WebSocket pass-through first. Root cause found via live
 *      /debug reports: Cloudflare's runtime rejects fetch('wss://…')
 *      outright — "Fetch API cannot load: wss://…" — which is what
 *      actually killed earlier relays (not Binance's :9443 port). Each
 *      upstream is therefore dialled over https:// carrying the
 *      `Upgrade: websocket` header (the documented outbound-WebSocket
 *      pattern) and only then over wss:// as a fallback; the first
 *      upgrade that succeeds wins and every frame is forwarded.
 *   2. If every upgrade is refused, SYNTHESIS MODE serves genuine
 *      Binance-format combined-stream frames built from Binance's
 *      public REST mirrors (~1.5s refresh). The chart cannot tell the
 *      difference — same JSON shapes, same {stream,data} envelope.
 *      If the REST mirrors answer 403, Binance is refusing Cloudflare's
 *      egress IPs and no worker on that deployment can fetch from it;
 *      the chart then falls back to its own direct data sources.
 *   3. Every failure is SELF-DESCRIBING: the 502 body lists exactly what
 *      each upstream said, and /debug returns a one-line health report.
 *
 * It forwards PUBLIC MARKET DATA ONLY (ticker + candle streams). It
 * holds no secrets, no keys, no state, and cannot reach any other
 * Binance API.
 *
 * ── Deploy (2 minutes, free) ─────────────────────────────────────
 * 1. Create a free account at dash.cloudflare.com
 * 2. Workers & Pages → Create application → Create Worker → name it
 *    (e.g. "binance-relay") → Deploy
 * 3. Edit code → replace everything with THIS file's contents → Deploy
 *    (IMPORTANT: re-paste after every CoreX update so fixes reach you)
 * 4. Copy your worker URL: https://binance-relay.<yourname>.workers.dev
 *    Health checks: open  https://…workers.dev/debug  in a browser.
 * 5. In your site's js/data.js find  const WS_RELAY = '';  and set:
 *       const WS_RELAY = 'wss://binance-relay.<yourname>.workers.dev';
 * 6. Done — CoreX now connects through your relay automatically.
 *
 * Free-plan notes: Cloudflare counts one request per WebSocket
 * CONNECTION (frames over an open socket are not billed). Synthesis
 * mode adds ~2 REST subrequests per 1.5s while a chart is open —
 * roughly 115k requests/day for a chart left open around the clock;
 * a few hours of daily use stays far below the 100k allowance.
 */

// Each host is dialled over https:// FIRST and only then wss://.
// Why: Cloudflare's runtime rejects fetch('wss://…') outright with
// "Fetch API cannot load: wss://…" (proven by live /debug reports) —
// that, not Binance's :9443 port, is what killed earlier relays. An
// https:// request carrying the `Upgrade: websocket` header performs
// the same TLS WebSocket upgrade and is the documented outbound
// pattern; the wss:// entries stay as a fallback for other runtimes.
const WS_UPSTREAMS = [
  ['https://stream.binance.com:443/stream', 'wss://stream.binance.com:443/stream'],
  ['https://data-stream.binance.vision:443/stream', 'wss://data-stream.binance.vision:443/stream'],
];
// The two mirrors on top usually answer; api-gcp / api1 are Binance's
// official alternates that sometimes still reply when the others refuse.
const REST_HOSTS = [
  'https://data-api.binance.vision',
  'https://api.binance.com',
  'https://api-gcp.binance.com',
  'https://api1.binance.com',
];
const POLL_MS = 1500;

function short(host) { return host.replace(/^wss:\/\//, '').replace(/^https:\/\//, ''); }
function schemeTag(up) { return up.slice(0, up.indexOf(':')).toLowerCase(); }

/** Try every WS upstream (https first, then wss); return { ws, diag[] }. */
async function dialUpstreams(query) {
  const diag = [];
  for (const schemes of WS_UPSTREAMS) {
    for (const up of schemes) {
      const label = schemeTag(up) + ' ' + short(up);
      try {
        const res = await fetch(up + (query || ''), { headers: { Upgrade: 'websocket' } });
        if (res.webSocket) return { ws: res.webSocket, diag };
        diag.push(label + ' → HTTP ' + res.status + ' (no upgrade)');
      } catch (e) {
        diag.push(label + ' → ' + ((e && e.message) ? e.message : 'fetch error'));
      }
    }
  }
  return { ws: null, diag };
}

/** Probe the REST mirrors. Returns { ok, host, diag[] }. */
async function pingRest() {
  const diag = [];
  for (const host of REST_HOSTS) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 6000);
      const res = await fetch(host + '/api/v3/ping', { signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) return { ok: true, host, diag };
      diag.push(short(host) + ' → HTTP ' + res.status +
        (res.status === 403 ? ' (Binance refuses this egress IP)' : ''));
    } catch (e) {
      diag.push(short(host) + ' → ' + ((e && e.message) ? e.message : 'fetch error'));
    }
  }
  return { ok: false, host: null, diag };
}

/** Parse "btcusdt@ticker/ethusdt@kline_1m" into { tickers:[], klines:[] }. */
function parseStreams(q) {
  const out = { tickers: [], klines: [] };
  for (const part of (q || '').split('/')) {
    const m = part.trim().toLowerCase().match(/^([a-z0-9]+)@(ticker|kline_([a-z0-9]+))$/);
    if (!m) continue;
    if (m[2] === 'ticker') {
      if (out.tickers.indexOf(m[1]) === -1) out.tickers.push(m[1].toUpperCase());
    } else if (out.klines.filter((k) => k.symbol === m[1].toUpperCase()).length < 4) {
      out.klines.push({ symbol: m[1].toUpperCase(), interval: m[3] });
    }
  }
  return out;
}

let restIdx = 0;
async function restJSON(path) {
  for (let attempt = 0; attempt < REST_HOSTS.length; attempt++) {
    const host = REST_HOSTS[(restIdx + attempt) % REST_HOSTS.length];
    try {
      const res = await fetch(host + path);
      if (res.ok) { restIdx = (restIdx + attempt) % REST_HOSTS.length; return res.json(); }
    } catch (e) { /* next mirror */ }
  }
  return null;
}

/** REST field names → Binance WS 24hrTicker shape (the fields charts use). */
function tickerFrame(streamName, sym, t) {
  if (!t || !t.lastPrice) return null;
  const now = Date.now();
  return JSON.stringify({
    stream: streamName,
    data: {
      e: '24hrTicker', E: now, s: sym,
      p: t.priceChange, P: t.priceChangePercent, w: t.weightedAvgPrice,
      x: t.prevClosePrice, c: t.lastPrice, Q: t.lastQty,
      b: t.bidPrice, B: t.bidQty, a: t.askPrice, A: t.askQty,
      o: t.openPrice, h: t.highPrice, l: t.lowPrice, v: t.volume,
      q: t.quoteVolume, O: t.openTime, C: t.closeTime,
      F: t.firstId, L: t.lastId, n: t.count,
    },
  });
}

/** REST klines row → Binance WS kline shape. */
function klineFrame(streamName, sym, interval, row) {
  if (!row) return null;
  const now = Date.now();
  return JSON.stringify({
    stream: streamName,
    data: {
      e: 'kline', E: now, s: sym,
      k: {
        t: row[0], T: row[6], s: sym, i: interval,
        o: row[1], c: row[4], h: row[2], l: row[3], v: row[5],
        n: row[8], x: row[6] < now, q: row[7],
      },
    },
  });
}

/**
 * Synthesis mode: the browser socket is accepted; genuine Binance-format
 * combined-stream frames are built from the public REST mirror every
 * POLL_MS until the browser goes away or the REST mirrors die.
 */
function serveSynthetic(server, query) {
  server.accept();
  const want = parseStreams(query);
  let dead = false;
  const send = (s) => { if (!dead) { try { server.send(s); } catch (e) { dead = true; } } };

  server.addEventListener('close', () => { dead = true; });
  server.addEventListener('error', () => { dead = true; });

  let misses = 0;
  async function tick() {
    if (dead) return;
    try {
      if (want.tickers.length) {
        const syms = JSON.stringify(want.tickers);
        const arr = await restJSON('/api/v3/ticker?symbols=' + encodeURIComponent(syms));
        if (Array.isArray(arr)) {
          misses = 0;
          for (const t of arr) {
            const f = tickerFrame(t.symbol.toLowerCase() + '@ticker', t.symbol, t);
            if (f) send(f);
          }
        } else if (++misses >= 4) { dead = true; try { server.close(1011, 'relay: REST mirrors unreachable'); } catch (e) {} return; }
      }
      for (const k of want.klines) {
        const rows = await restJSON('/api/v3/klines?symbol=' + encodeURIComponent(k.symbol) +
          '&interval=' + encodeURIComponent(k.interval) + '&limit=2');
        if (Array.isArray(rows) && rows.length) {
          const f = klineFrame(k.symbol.toLowerCase() + '@kline_' + k.interval, k.symbol, k.interval, rows[rows.length - 1]);
          if (f) send(f);
        } else if (++misses >= 4) { dead = true; try { server.close(1011, 'relay: REST mirrors unreachable'); } catch (e) {} return; }
      }
    } catch (e) { /* keep the loop alive; next tick retries */ }
    if (!dead) setTimeout(tick, POLL_MS);
  }
  setTimeout(tick, 120);
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    // Plain GETs: /debug = one-shot health report, anything else = notice.
    if (request.headers.get('Upgrade') !== 'websocket') {
      if (url.pathname === '/debug' || url.searchParams.has('debug')) {
        const rest = await pingRest();
        const wsProbe = await dialUpstreams('?streams=btcusdt@ticker');
        if (wsProbe.ws) { try { wsProbe.ws.accept(); wsProbe.ws.close(); } catch (e) {} }
        const body = {
          ok: rest.ok || !!wsProbe.ws,
          rest: rest.ok ? short(rest.host) + ' reachable' : ('unreachable: ' + rest.diag.join(' | ')),
          ws_upstream: wsProbe.ws ? 'upgrade accepted — full WS pass-through' :
            ('refused: ' + wsProbe.diag.join(' | ') + ' → synthesis mode will serve the chart'),
        };
        return new Response(JSON.stringify(body, null, 2), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      }
      return new Response('CoreX Binance relay — WebSocket only\n(health check: /debug)\n', {
        status: 426,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    // 1) Preferred path: a real WebSocket pass-through to Binance.
    const up = await dialUpstreams(url.search);
    if (up.ws) {
      up.ws.accept();

      const pair = new WebSocketPair();
      const server = pair[1];
      server.accept();

      up.ws.addEventListener('message', (ev) => {
        try { server.send(ev.data); } catch (e) { /* socket gone */ }
      });
      up.ws.addEventListener('close', (ev) => {
        try { server.close(ev.code || 1000, ev.reason || 'upstream closed'); } catch (e) { /* already closed */ }
      });
      up.ws.addEventListener('error', () => {
        try { server.close(1011, 'upstream error'); } catch (e) { /* already closed */ }
      });
      server.addEventListener('message', (ev) => {
        try { up.ws.send(ev.data); } catch (e) { /* socket gone */ }
      });
      server.addEventListener('close', () => {
        try { up.ws.close(); } catch (e) { /* already closed */ }
      });

      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    // 2) Binance refused the WS upgrade — can we still serve via REST?
    const rest = await pingRest();
    if (!rest.ok) {
      return new Response(
        'relay: upstream unreachable\n' +
        'WS:  ' + up.diag.join(' | ') + '\n' +
        'REST: ' + rest.diag.join(' | ') + '\n' +
        'Note: HTTP 403 means Binance refuses this deployment\'s egress IPs;\n' +
        'the chart then falls back to its own direct data sources.',
        { status: 502, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
      );
    }

    // 3) Synthesis mode — REST frames over the accepted browser socket.
    const pair = new WebSocketPair();
    serveSynthetic(pair[1], url.searchParams.get('streams') || '');
    return new Response(null, { status: 101, webSocket: pair[0] });
  },
};
