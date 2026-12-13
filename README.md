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

## What is in here — and what is not

| Included | Not included (hosted-only services) |
| --- | --- |
| Complete site + terminal front end (plain HTML/CSS/JS) | Cloud sync relay (Cloudflare Worker, E2E-encrypted blobs) |
| Chart engine integration (modified **TradingView Lightweight Charts v5.2.1**, Apache-2.0, header intact in `chart/vendor/`) | Live shared charts backend (`corex-share.pages.dev` worker + D1) |
| Same-origin PHP data proxies (`chart/api/`, `api/`, `screener/api/`) — keyless public feeds (Binance, Yahoo, Forex Factory) | Exchange order forwarder (`chart/api/trade/forward.php` ships as a stub) |
| MT5 bridge endpoint (`chart/api/trade/bridge.php` — you configure your own EA key) | Push-notification registry (first-party relay) |

**Why the split?** The front end must stay auditable — that is the whole point.
The relay services keep the hosted deployment an edge and are audited by
behavior (every request is visible in your browser's Network tab), not by source.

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
terminal — with cloud sync, live shared charts, push notifications and the
order forwarder — is served at **https://corex.site.je**, by the author, under
the terms on that site. Nothing in this repository creates a partnership
between a fork and the CoreX author, and no fork is endorsed or maintained here.

## Risk disclaimer

CoreX connects to markets, not to common sense. Crypto, forex, commodity and
share instruments can move sharply against a position; leverage can multiply
losses beyond your deposit. Nothing in this repository is financial, investment,
legal or tax advice. You alone decide what to trade, and you alone bear the
outcomes. See the Terms of Service on corex.site.je for the full text.
