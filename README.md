# CoreX Terminal

**CoreX** is a privacy-first, browser-based trading terminal: live charts with an
order-flow suite, 18 drawing tools, a 170-market screener, exchange trading with
keys that never leave your device, bar replay, paper trading, alerts, widgets and
an Android app. The front end ships **unminified and readable** — every chart,
indicator, trade panel and PHP proxy in this repository is exactly what runs.

- Official site: **https://corex.site.je**
- Author: **Abdul Mateen** — https://github.com/abdul-mateen-14
- License: **AGPL-3.0-only** (see `LICENSE` and `NOTICE`)

---

## Why this repo exists

Transparency. Every privacy claim CoreX makes — *keys stay on your device, the
server never sees your workspace, no trackers* — is checkable against this source.
Don't trust the words: read the code, then audit the running site against it.

## Where your API keys live — the proof

This is the claim most worth auditing, so here is the exact map:

1. **Storage — your browser only.** Exchange API keys (Binance, Bybit, OKX,
   Bitget, MEXC) are entered in the trade panel and saved to your browser's
   `localStorage` (`chart/js/trade.js`). No panel code, no page, no proxy ever
   uploads them anywhere.
2. **Signing — inside your browser.** Every order is signed client-side with
   WebCrypto HMAC-SHA256 (`chart/js/trade.js`). Your API **secret never leaves
   the device** — only the public key and the request signature travel.
3. **The forwarder — stateless by construction.** Restricted networks sometimes
   block direct browser-to-exchange calls; when that happens the identical
   signed request is retried through `chart/api/trade/forward.php`. Read the
   file: a fixed exchange-host whitelist, a fixed auth-header whitelist,
   byte-for-byte forwarding — and **no database, no store of request data, no
   logging**. It never receives your secret (which stays in the signature) and
   has nowhere to put anything even if it did. Its only disk touch is a
   per-IP rate-limit bucket of hashed IPs so the relay can't be abused.
4. **MT5 — your broker credentials never touch any server.** The MetaTrader
   side runs an Expert Advisor inside *your own* MT5 terminal
   (`chart/api/trade/mt5-bridge-ea.mq5`); `chart/api/trade/bridge.php` is only
   a per-account order mailbox locked by a random access key your own panel
   generated. No broker login, no exchange key, nothing else stored.
5. **Cloud sync — end-to-end encrypted.** The cloud password never leaves the
   browser (PBKDF2-SHA256 → HKDF in `chart/js/cloud.js`); uploads are
   AES-256-GCM ciphertext the relay cannot read — and the entire client is
   shipped in this repository.

Grep it yourself: `grep -n "localStorage" chart/js/trade.js` shows where keys
live, and `grep -nE "file_put_contents|INSERT|UPDATE" chart/api/trade/forward.php`
shows the forwarder has nothing to write request data to. The code that serves
the official site is this code.

## What is in here — and what is not

| Included | Not included (hosted-only services) |
| --- | --- |
| Complete site + terminal front end (plain HTML/CSS/JS) | Cloud sync relay (Cloudflare Worker + D1 on the author's account) |
| Chart engine integration (modified **TradingView Lightweight Charts v5.2.1**, Apache-2.0, header intact in `chart/vendor/`) | Live shared charts backend + hosted viewer (`corex-share.pages.dev` worker + D1) |
| Same-origin PHP data proxies (`chart/api/`, `api/`, `screener/api/`) — keyless public feeds (Binance, Yahoo, Forex Factory) | Push-notification registry (first-party relay) |
| **Exchange order forwarder** (`chart/api/trade/forward.php`) — the stateless relay for already-signed requests described above | |
| **MT5 bridge + EA source** (`chart/api/trade/bridge.php`, `mt5-bridge-ea.mq5` — you configure your own EA key) | |
| **Share backend (PHP fallback)** (`api/share.php`) — the self-hostable, same-contract fallback that mirrors the hosted worker | |

**Why the split?** Everything that runs on the web host — every page, script,
proxy and PHP endpoint the terminal calls — ships here, unminified. The only
unpublished code is the small set of Cloudflare Workers running on the
author's own Cloudflare account. They are the hosted *service* itself (not
site code), they never shipped in any site download either, and nothing that
touches your keys runs in them — keys are handled entirely by the device-side
code mapped above. Their network behavior is auditable any time from your
browser's Network tab.

## Self-hosting

1. Upload the contents of this repository to any PHP-capable web root
   (the official deployment is plain Apache + PHP, no build step, no database
   needed for the terminal).
2. Paste **your own** OANDA v20 token into `chart/api/config.php`
   (`OANDA_API_KEY`) and/or `api/quote-config.php` (`CXQ_OANDA_TOKEN`) —
   the shipped files are intentionally empty. Without it, gold/forex quotes
   degrade gracefully; crypto feeds (Binance, Yahoo) work with no key at all.
3. That's it. Data caches are created automatically in the `api/data/`
   folders (web-denied via the shipped `.htaccess` files) and are git-ignored.

## Fork rules — read before deploying

CoreX is AGPL-3.0-only, and the **CoreX name, logo and brand assets are not
part of that license**. Any public deployment of this code must:

1. **Keep the CoreX logo and interface branding** — forks may not rebrand.
2. **Present itself as a community fork** — not as the original CoreX and not
   as corex.site.je; no partnership or official status may be claimed.
3. This is enforced technically by the shipped **fork banner**
   (`assets/js/fork-banner.js`): it is silent on the official deployment and
   automatically marks any other host as *"Community deployment — not the
   official CoreX terminal"* in the interface and the page title.

Full legal text in `NOTICE`. Removed the banner or logo? That is a license
violation — and, honestly, the fork-detection banner is one small file; the
auditable code is the thing worth taking.

## API keys — none shipped, on purpose

This repository contains **zero API keys, secrets or tokens**. The two
configuration files that accept an OANDA token are shipped empty. If you ever
find a credential string in this repository, it is a mistake — report it via the
official channels and it will be rotated and removed immediately.

## The official deployment

Self-hosted copies are for auditing and learning. The maintained, hosted
terminal — with cloud sync, live shared charts and push notifications — is
served at **https://corex.site.je**, by the author, under the terms on that
site. Nothing in this repository creates a partnership between a fork and the
CoreX author, and no fork is endorsed or maintained here.

## Risk disclaimer

CoreX connects to markets, not to common sense. Crypto, forex, commodity and
share instruments can move sharply against a position; leverage can multiply
losses beyond your deposit. Nothing in this repository is financial, investment,
legal or tax advice. You alone decide what to trade, and you alone bear the
outcomes. See the Terms of Service on corex.site.je for the full text.

## corex-markets/ — the liquidation heatmap terminal

The `corex-markets/` folder is a **complete, self-contained copy of the Corex
Markets terminal** (liquidation heatmap, funding, open interest, long/short and
liquidation feeds) kept separate from the rest of this repository. Deploy it by
uploading the folder contents to any PHP host and opening the installer:

- **Live deployment: [https://corex.freedev.app](https://corex.freedev.app)** — the
  author's self-hosted Corex Markets install (deployed at the domain root; in this repo
  the same code lives under `corex-markets/`).
- Full deployment guide: [`corex-markets/README-DEPLOY.md`](corex-markets/README-DEPLOY.md)
- The GitHub Actions workflow `.github/workflows/collector.yml` collects Binance
  liquidations for it on a free schedule — set the `INGEST_URL` and
  `INGEST_TOKEN` repo secrets (from the installer) to activate it. The workflow uses
  `collector-browser.js`, whose headless browser solves the host's JavaScript
  browser-check, so ingestion works on InfinityFree-class hosting too.
