#!/usr/bin/env node
/**
 * Corex Markets — liquidation collector that runs INSIDE a headless browser.
 *
 * WHY THIS EXISTS: InfinityFree (and similar free hosts) inject a JavaScript
 * "browser check" challenge on every request. Plain server-to-server clients
 * (Node, curl, Cloudflare Workers) can never execute it, so their POSTs to
 * api/ingest.php are bounced before PHP ever runs — which is exactly why a
 * normal collector "does nothing" on InfinityFree hosting.
 *
 * HOW THIS ONE WORKS: Playwright launches real headless Chromium and visits
 * your site once — the challenge solves itself exactly like it does for a
 * human visitor. Then everything runs from inside that trusted page context:
 *   - a page-side WebSocket connects to Binance's all-market forceOrder
 *     stream (websockets are not challenged) and buffers liquidation orders;
 *   - buffered batches are POSTed to api/ingest.php with in-page fetch —
 *     same-origin, so the challenge cookie rides along and PHP executes.
 *
 * Usage (Playwright must be installed — see README "Hosting the collector"):
 *   npm i playwright && npx playwright install chromium
 *   NODE_PATH=<npm dir> node collector-browser.js \
 *     --url https://your-site/api/ingest.php --token TOKEN [--session 220] [--headed]
 *
 * Designed for GitHub Actions: one 220 s session per 5-minute cron tick.
 */
"use strict";

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--url") args.url = process.argv[++i];
  else if (process.argv[i] === "--token") args.token = process.argv[++i];
  else if (process.argv[i] === "--site") args.site = process.argv[++i];
  else if (process.argv[i] === "--session") args.session = process.argv[++i];
  else if (process.argv[i] === "--headed") args.headed = true;
}
args.url = args.url || process.env.INGEST_URL || "";
args.token = args.token || process.env.INGEST_TOKEN || "";
if (!args.url || !args.token) {
  console.error("usage: node collector-browser.js --url https://site/api/ingest.php --token TOKEN");
  process.exit(1);
}
const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/i.test(args.url);
if (!isLocal && !/^https:\/\//i.test(args.url)) {
  console.error("refusing to POST credentials over plain http (use https, localhost is exempt: --url http://localhost/...)");
  process.exit(1);
}

const WS_URL = process.env.COREX_WS_URL || "wss://fstream.binance.com/stream?streams=!forceOrder@arr";
const SESSION_MS = Math.max(30, +args.session || 220) * 1000;
const FLUSH_MS = 5000;
const MAX_BATCH = 200;

function log(m) { console.log(new Date().toISOString(), m); }

async function main() {
  let chromium;
  try { ({ chromium } = require("playwright")); }
  catch (e) {
    console.error("playwright is not installed. Run: npm i playwright && npx playwright install chromium");
    process.exit(1);
  }

  const site = args.site || new URL(args.url).origin;
  const browser = await chromium.launch({ headless: !args.headed });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();

  log("opening " + site + " (solves any hosting browser-check)");
  try {
    await page.goto(site, { waitUntil: "domcontentloaded", timeout: 45000 });
  } catch (e) { log("goto warning: " + e.message); }
  /* challenge pages set their cookie and reload themselves; let it settle */
  await page.waitForTimeout(5000);
  const challengeLeft = await page.evaluate(() =>
    document.cookie.indexOf("__test") === -1 &&
    /checking|browser|aes\.js/i.test(document.documentElement.innerHTML.slice(0, 4000))
  ).catch(() => false);
  log("page ready: " + String(await page.title().catch(() => "(no title)")).slice(0, 60) +
      (challengeLeft ? " — WARNING: challenge may still be active" : ""));

  /* start the liquidation websocket INSIDE the page */
  await page.evaluate((wsUrl) => {
    window.__corexBuf = [];
    window.__corexSeen = 0;
    const ws = new WebSocket(wsUrl);
    window.__corexWs = ws;
    ws.onmessage = (ev) => {
      window.__corexSeen++;
      try {
        const d = JSON.parse(ev.data);
        const arr = d && d.data ? (Array.isArray(d.data) ? d.data : [d.data]) : [];
        for (const fr of arr) {
          /* Binance nests the order under .o: {e:"forceOrder", o:{s, S, ap, z, T}} */
          const o = fr && fr.o ? fr.o : fr;
          if (!o || !o.s) continue;
          const px = parseFloat(o.ap || o.p) || 0;
          const qty = parseFloat(o.z || o.q) || 0;
          const usd = px * qty;
          if (usd <= 0) continue;
          window.__corexBuf.push({
            s: o.s.replace(/USDT$/, ""),
            side: o.S === "SELL" ? "SELL" : "BUY",
            px: px, qty: qty, usd: Math.round(usd * 100) / 100,
            ts: o.T || Date.now(),
            oid: o.s + "-" + (o.T || Date.now()),
          });
        }
      } catch (e) { /* ignore malformed frames */ }
    };
  }, WS_URL).catch((e) => log("websocket start failed: " + e.message));

  const flush = async () => {
    const events = await page.evaluate((n) => (window.__corexBuf || []).splice(0, n), MAX_BATCH);
    if (!events.length) return;
    try {
      const res = await page.evaluate(async ([apiUrl, payload]) => {
        try {
          const r = await fetch(apiUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: payload,
          });
          const text = await r.text();
          let j = null; try { j = JSON.parse(text); } catch (e) {}
          return { status: r.status, ok: !!(j && j.ok), inserted: j ? j.inserted : null,
                   raw: text.slice(0, 140) };
        } catch (e) { return { status: 0, ok: false, raw: e.message }; }
      }, [args.url, JSON.stringify({ token: args.token, src: "collector", events })]);
      if (res.ok) log("ingested " + events.length + " (inserted " + res.inserted + ")");
      else if (res.status === 200 && /<script|<!doctype/i.test(res.raw))
        log("ingest blocked by hosting challenge — in-page fetch did not carry the cookie; report this");
      else log("ingest rejected: HTTP " + res.status + " " + res.raw);
    } catch (e) { log("flush failed: " + e.message); }
  };
  const timer = setInterval(flush, FLUSH_MS);

  await new Promise((r) => setTimeout(r, SESSION_MS));
  clearInterval(timer);
  let seen = 0;
  try { seen = await page.evaluate(() => window.__corexSeen || 0); } catch (e) {}
  log("stream frames seen this session: " + seen);
  if (!seen) {
    console.error("NO liquidation frames received. If this machine is a US datacenter (GitHub-hosted runners are), Binance geo-blocks it (HTTP 451) — collect from a non-US IP instead: a self-hosted runner, Oracle Cloud Always-Free VPS, etc.");
    process.exit(3);
  }
  try { await page.evaluate(() => { if (window.__corexWs) window.__corexWs.close(); }); } catch (e) {}
  await flush().catch(() => {});
  await browser.close();
  log("session complete — browser closed");
}

process.on("beforeExit", () => {});
main().catch((e) => { console.error(e); process.exit(1); });
