# Corex Markets — InfinityFree deployment (PHP + MySQL, real logos, DB-backed liquidations)

This package is the InfinityFree build of the Corex Markets terminal:

- **Real asset logos** for 50 major coins (`assets/coins/*.png`, served from your own host — no hotlinking).
- **Liquidations page backed by MySQL**: totals, per-symbol table, timeline chart and biggest
  single orders come from real accumulated data, not just what happened since the page was opened.
- **24/7 ingestion**: a Node collector and/or every visitor's browser forwards the live Binance
  force-order stream into your database.
- **Cache-first storage plan**: per-symbol hourly/daily rollups, a shared 20s response cache and
  a 14-day raw retention keep the whole database a few MB — far below the 400MB per-DB cap and
  a tiny fraction of the 5GB plan total.

## 1. Upload

VistaPanel → **Online File Manager** → open `htdocs`, delete its placeholder files
(`index2.html`, `default.php`), then **Upload** the zip and **Extract** it into `htdocs`
(or upload the files via FTP into `htdocs/`). The tree must look like:

```
htdocs/
  index.html            ← the terminal
  assets/  (logo.png, favicon-48.png, favicon-32.png, apple-touch-icon.png, coins/*.png)
  api/     (_lib.php, ingest.php, liquidations.php, cron.php, config.sample.php)
  install/ (index.php)
  sql/     (schema.sql)
  collector/ (collector.js, cf-worker.js, gh-action-collector.yml)
```

## 2. Create the MySQL database

VistaPanel → **MySQL Databases** → create a database. Note the **database name**, the
**username** and the **password** (host is `localhost` on InfinityFree).

## 3. Run the installer

Open `https://<your-subdomain>/install/` in a browser, paste the three DB values, and press
**Install**. It creates the tables, writes `config.php` + `api/config.js`, and prints your
ingest token + cron URL. **Then delete the `install/` folder** from the file manager.

Open `https://<your-subdomain>/index.html#liquidations` — the *Accumulated Liquidations*
panel now reads MySQL (a hint shows connection state and DB size in MB).

## 4. Feed the database 24/7 (optional but recommended)

Any one of these fills the database:

- **Collector (best):** on any always-on computer:
  `node collector/collector.js --url https://<your-subdomain>/api/ingest.php --token <token>`
  (zero dependencies, Node 18+; run in `pm2`/`tmux` on a PC, Raspberry Pi, or a free Node host).
  See "Why the collector cannot live on InfinityFree" below.
- **Visitors (automatic):** every browser with the terminal open forwards the same live stream
  to `api/ingest.php` — data accumulates whenever anyone views the site. Browser `fetch` calls
  from your own loaded page pass the host's security check, so this works with zero setup.
- Both paths deduplicate on `(symbol, order id)` via `INSERT IGNORE`, so simultaneous sources
  never double-count.

## 5. Housekeeping — works without cron on free hosting

On InfinityFree's free plan the panel Cron Jobs feature is disabled (since Aug 2023) and
external pingers such as cron-job.org are blocked by the JS-cookie security challenge — they
receive the anti-bot interstitial instead of the PHP, so the job never runs
(forum.infinityfree.com threads "Cron jobs" #108641 and "External cron blocked by JS cookie
challenge" #121223). Therefore this package does **not depend on cron**:

- **Built-in (automatic, free hosting):** every uncached request to `api/liquidations.php`
  runs the retention cleanup if it has not run in the last 30 minutes (`corex_housekeeping`
  in `api/_lib.php`) — purges raw orders >14 days, hourly rollups >180 days, daily rollups
  >400 days, and prunes the response cache. A site with regular visitors keeps itself small
  with zero configuration.
- **api/cron.php (optional, paid hosting or a JS-capable runner):** on plans with real cron
  (iFastNet premium, VPS, cPanel hosts) schedule it hourly with
  `https://<your-subdomain>/api/cron.php?key=<cron_key>`. It does the same cleanup plus the
  hard storage guard (~280MB) and reports exactly what it deleted.

## Why the collector cannot live on InfinityFree

Verified against InfinityFree's own support forum (May 2025 / Oct 2026 threads): PHP scripts
only run when a browser request triggers them, you cannot increase the PHP execution time
limit, there is no SSH/Node.js, the panel Cron Jobs tool is disabled, and automated periodic
HTTP requests are explicitly prohibited and blocked by the JS challenge. A liquidation
collector must hold a live websocket open around the clock — none of that is possible there,
at any complexity level. Run the 30-line Node collector anywhere else always-on: your own PC
(`pm2 start collector/collector.js -- --url ... --token ...`), a Raspberry Pi, or one of the
free hosts in the next section. If you host none of those, the
visitor-forwarding path alone still accumulates real data whenever the site is being viewed;
activity is visible in the DB panel's "collector seen" hint (browsers report too).

## Hosting the collector for free

Ready-made configs ship in `collector/`:

- **`gh-action-collector.yml`** — GitHub Actions (best free option). Copy it to
  `.github/workflows/collector.yml` of a **public** repo that contains the `collector/`
  folder, add `INGEST_URL` + `INGEST_TOKEN` repo secrets. A ~4-minute **headless-browser**
  session (`collector-browser.js`, Playwright) runs every 5 minutes (~80% coverage), free,
  no card. The browser matters: InfinityFree and similar free hosts inject a JavaScript
  "browser check" that bounces every plain server-to-server request — a real browser
  session solves it automatically, so ingestion works on InfinityFree too. Keep the repo
  alive — GitHub pauses schedules after 60 days of inactivity. If the logs ever show
  HTTP 451 from `fstream.binance.com`, that runner region is geo-blocked by Binance —
  switch to the Oracle VPS option.
- **`collector-browser.js`** — the browser-based collector used above. Run it anywhere
  Playwright runs: `npm i playwright && npx playwright install chromium`, then
  `node collector-browser.js --url https://site/api/ingest.php --token TOKEN`.
  Use this variant whenever the ingest host has a JS challenge; use plain `collector.js`
  only on challenge-free hosts.
- **`cf-worker.js`** — Cloudflare Worker with a 45-second websocket window per cron minute
  (~60-75% coverage). Deploy with wrangler, set `INGEST_URL`/`INGEST_TOKEN` secrets, add
  `[triggers] crons = ["* * * * *"]`. The free plan's 10 ms CPU cap can truncate busy
  minutes; the $5 plan removes that. Only works against challenge-free ingest hosts.
  Note: liquidations are websocket-only — the REST `forceOrders` endpoint is account-scoped
  and cannot be polled for the whole market.
- **Val Town** — easiest paste: a scheduled val running the same collect-and-POST logic
  every minute (~50% coverage on the free tier). Challenge-free hosts only.
- **Oracle Cloud "Always Free" VPS** (or Google Cloud `e2-micro`) — a real always-on VM:
  run `collector.js` under systemd/pm2 for true 24/7, 100% coverage. Signup needs a card
  for verification but charges nothing on the free tier. Challenge-free hosts only.

Not free anymore / not suitable: Render's free web services sleep when idle, Glitch ended
project hosting in 2025, Railway and Fly.io retired their free tiers — they will silently
stop collecting.

## Storage plan (5GB host total)

| Table | Content | Retention | Typical size |
| --- | --- | --- | --- |
| `liq_raw` | every liquidation order | 14 days | 1–5 MB/day normal markets, guard caps at ~280 MB |
| `liq_hourly` | per-symbol rollup | 180 days | ~2 MB |
| `liq_daily` | per-symbol rollup | 400 days | ~0.5 MB |
| `api_cache` | 20s response cache | pruned hourly | ~1 MB |
| files | page + logos | — | ~0.6 MB |

Aggregations only ever scan the rollup tables; the raw table is never touched by page views.

## What v2 adds (options everywhere)

- **Settings dialog** — the ⚙ button in the navbar (or press `S`): auto-refresh interval
  (30/60/120s), compact table density, liquidation alert sound with a $100K–$5M threshold.
  Saved per-browser in `localStorage`.
- **Liquidation toolbar** — filter the live feed and the biggest-events list by minimum size
  (All/≥$10K/…/≥$1M), side (longs/shorts) and symbol; **EXPORT DB CSV** downloads the whole
  accumulated panel (per-symbol totals, biggest events, hourly timeline) as a spreadsheet.
- **Liquidation alerts** — 🔔 button arms sound + row-flash on every liquidation above the
  threshold; also configurable in settings.
- **Works behind Binance geo-blocks** — if the Binance websocket is unreachable (e.g. US
  visitors), after 3 failed tries the page polls `api/liquidations.php?mode=feed` and keeps
  showing real liquidations relayed from the shared MySQL database (marked dimmed in the feed).
- **Collector heartbeat** — the DB panel header shows "collector Xs ago" so you can verify the
  24/7 collector is alive at a glance.
- **Long/Short period selector** — 15m / 1h / 4h / 1d account-ratio windows.
- **Keyboard shortcuts** — `1–7` switch sections, `/` focuses search, `S` opens settings.
- **Installer upgrades** — re-running `install/?upgrade=1` re-applies the (idempotent) schema
  and keeps your existing ingest token, so the collector keeps working across package updates.
- **Cron v2** — also prunes hourly rollups after 180 days and daily rollups after 400 days.

## What v2.1 / v2.2 add to the heatmap

- **Two more leverage models** (Model 4: 25–200×, Model 5: 50–200× skew) alongside the
  original three — steer the estimate toward CoinGlass-style band mixes. A note under the
  controls states plainly why exact values can never match CoinGlass: this build uses
  Binance-only public data, CoinGlass blends private cross-exchange estimates.
- **Candles toggle (LINE | CANDLES)** — white candles, hollow outline for up candles and
  solid fill for down candles, drawn over the heat bands with the same klines.
- **Interactive zoom & pan** — drag the price scale (right) or the time scale (bottom) to
  stretch/zoom that axis; wheel over the chart zooms time (hold Shift for price); drag the
  chart to pan; double-click resets to the full view. The zoom survives the 60s data refresh
  and resets on symbol/range change. The `window N/M cols` readout next to the chart shows
  the visible slice.

## Notes and caveats

- Live prices/heatmap still stream from Binance **in the visitor's browser**. If a visitor's IP
  is blocked by Binance (e.g. US), that visitor sees the embedded snapshot + their MySQL
  liquidation data — everything except live prices still works. The collector machine must not
  be IP-blocked (check by opening `fapi.binance.com` there).
- Binance offers no public historical liquidation feed, so the database starts at install time
  and accumulates from then on ("history since" is shown on the page).
- Update the page later: overwrite `htdocs/index.html` and hard-refresh.
- Keep the ingest token private; rotate it by re-running values in `config.php` + `api/config.js`.
