/**
 * Corex Markets — liquidation collector for Cloudflare Workers (free plan).
 *
 * IMPORTANT: Binance publishes all-market liquidations ONLY on the websocket
 * stream (!forceOrder@arr). The REST endpoint /fapi/v1/forceOrders is
 * account-scoped and cannot see other traders' liquidations, so a cron worker
 * cannot simply poll. This worker therefore opens the websocket for a ~45 s
 * window each time the cron trigger fires (once a minute) and flushes whatever
 * it caught to your ingest API. Expect roughly 60-75% coverage — good for
 * building history, not for exact accounting.
 *
 * Deploy:
 *   1. npm i -g wrangler && wrangler init corex-collector
 *   2. wrangler secret put INGEST_URL    (https://your-site/api/ingest.php)
 *      wrangler secret put INGEST_TOKEN  (the token from the Corex installer)
 *   3. copy this file to src/index.js and add to wrangler.toml:
 *        [triggers]
 *        crons = ["* * * * *"]
 *   4. wrangler deploy
 *
 * Free-plan notes: the 10 ms CPU cap can truncate very busy minutes (JSON
 * parsing); the $5 Workers plan lifts it for full 45 s windows.
 */
"use strict";

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(collectWindow(env));
  },
};

const WS_URL = "wss://fstream.binance.com/stream?streams=!forceOrder@arr";
const WINDOW_MS = 45000;
const OPEN_TIMEOUT_MS = 8000;

async function collectWindow(env) {
  if (!env.INGEST_URL || !env.INGEST_TOKEN) {
    console.error("set INGEST_URL and INGEST_TOKEN secrets first");
    return;
  }
  let ws;
  try {
    ws = new WebSocket(WS_URL);
  } catch (e) {
    console.error("websocket unavailable:", e.message);
    return;
  }
  const buf = [];
  let opened = false;
  ws.addEventListener("message", (ev) => {
    try {
      const d = JSON.parse(typeof ev.data === "string" ? ev.data : "");
      const arr = d && d.data ? (Array.isArray(d.data) ? d.data : [d.data]) : [];
      for (const fr of arr) {
        /* Binance nests the order under .o: {e:"forceOrder", o:{s, S, ap, z, T}} */
        const o = fr && fr.o ? fr.o : fr;
        if (!o || !o.s) continue;
        const px = parseFloat(o.ap || o.p) || 0;
        const qty = parseFloat(o.z || o.q) || 0;
        const usd = px * qty;
        if (usd <= 0) continue;
        buf.push({
          s: o.s.replace(/USDT$/, ""),
          side: o.S === "SELL" ? "SELL" : "BUY",
          px: px, qty: qty, usd: Math.round(usd * 100) / 100,
          ts: o.T || Date.now(),
          oid: o.s + "-" + (o.T || Date.now()),
        });
      }
    } catch (e) { /* ignore malformed frames */ }
  });
  ws.addEventListener("open", () => { opened = true; }, { once: true });

  await new Promise((r) => setTimeout(r, OPEN_TIMEOUT_MS));
  if (!opened) {
    try { ws.close(); } catch (e) {}
    console.error("stream did not open within", OPEN_TIMEOUT_MS, "ms");
    return;
  }
  await new Promise((r) => setTimeout(r, WINDOW_MS - OPEN_TIMEOUT_MS));
  try { ws.close(); } catch (e) {}
  if (buf.length) await flush(env, buf);
  console.log("collected", buf.length, "orders this window");
}

async function flush(env, events) {
  try {
    const res = await fetch(env.INGEST_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: env.INGEST_TOKEN, src: "collector", events: events.slice(0, 500) }),
    });
    const j = await res.json().catch(() => null);
    console.log("ingest:", j && j.ok ? "ok, inserted " + j.inserted : JSON.stringify(j));
  } catch (e) {
    console.error("ingest failed:", e.message);
  }
}
