#!/usr/bin/env node
/**
 * Corex Markets — 24/7 liquidation collector (zero dependencies, Node 18+).
 *
 * Connects to Binance USDⓈ-M futures all-market force-order stream and POSTs
 * batches to the MySQL ingest API, so the Liquidations page shows real
 * accumulated history even when nobody has the page open.
 *
 *   node collector/collector.js --url https://yoursite/api/ingest.php --token TOKEN
 *
 * Run it on any always-on machine (your PC, a Raspberry Pi, a free Node host).
 * InfinityFree itself cannot run it (no background processes on free hosting).
 * The ingest token is the one shown by the installer.
 */
"use strict";

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--url") args.url = process.argv[++i];
  else if (process.argv[i] === "--token") args.token = process.argv[++i];
}
args.url = args.url || process.env.INGEST_URL || "";
args.token = args.token || process.env.INGEST_TOKEN || "";
if (!args.url || !args.token) {
  console.error("usage: node collector.js --url https://site/api/ingest.php --token TOKEN");
  process.exit(1);
}

const WS_URL = "wss://fstream.binance.com/stream?streams=!forceOrder@arr";
const FLUSH_MS = 5000;
let buf = [];
let tries = 0;

function log(m) { console.log(new Date().toISOString(), m); }

function connect() {
  log("connecting " + WS_URL);
  const ws = new WebSocket(WS_URL);
  ws.onopen = () => { tries = 0; log("stream connected"); };
  ws.onmessage = (ev) => {
    let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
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
  };
  ws.onclose = () => {
    tries++;
    const wait = Math.min(60000, 3000 * tries);
    log(`stream closed — retry in ${wait / 1000}s`);
    flush();
    setTimeout(connect, wait);
  };
  ws.onerror = () => {};
}
setInterval(flush, FLUSH_MS);

async function flush() {
  if (!buf.length) return;
  const events = buf.splice(0, 200);
  try {
    const res = await fetch(args.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: args.token, src: "collector", events }),
    });
    const j = await res.json().catch(() => null);
    if (j && j.ok) log(`ingested ${events.length} (inserted ${j.inserted})`);
    else log("ingest rejected: " + JSON.stringify(j));
  } catch (e) {
    log("ingest failed: " + e.message + " — dropping batch");
  }
}
process.on("beforeExit", flush);
connect();
