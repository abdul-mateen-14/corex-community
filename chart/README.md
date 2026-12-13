# CoreX Terminal — Live Market Charts

A self-contained charting terminal (HTML + CSS + JS + PHP) for 8 instruments:

| Group | Instruments | Data source |
|---|---|---|
| Metals & Energy | XAUUSD (spot), GC1! (COMEX), CL1! (WTI) | **OANDA** (XAU_USD) / Yahoo via PHP proxy |
| Forex | EURUSD, GBPUSD, USDJPY | **OANDA** (EUR_USD, GBP_USD, USD_JPY) with Yahoo fallback |
| Crypto | BTCUSD, ETHUSD | Binance direct (WebSocket) |

## Market category pages (crypto / forex / commodities / stocks)

Besides the 8-instrument terminal, four full-market pages ship in the same
folder:

| Page | Catalog | Primary feed | Fallback chain |
|---|---|---|---|
| `crypto/` | every TRADING spot pair on Binance (~1,300+, via `api/binance_symbols.php`, 6h server cache) | Binance WebSocket | — |
| `forex/` | all FX supported by OANDA (majors, crosses, exotics) + whatever your account lists (`api/oanda.php?action=instruments`, 12h cache) | **OANDA** | Yahoo (where mapped) |
| `commodities/` | metals (XAU/XAG/XPT/XPD), energy (Brent/WTI/NatGas), agriculture CFDs | **OANDA** | Yahoo futures (where mapped; gold holds its real bars) |
| `stocks/` | index CFDs (S&P 500, Nasdaq 100, DAX, Nikkei…) + popular share CFDs + your account's share CFDs | **OANDA** | Yahoo |

Each page has the full chart experience (drawings, indicators, bar replay,
trend finder, news, alerts, screenshots) **plus the full Trade panel**:
connect Binance, Bybit, OKX, Bitget, MEXC (keys signed in-browser) or an
MT5 broker (Exness / Vantage / OANDA — broker preset with symbol suffix,
e.g. `BTCUSDT` → `BTCUSDm`) and trade straight from any list. There is also a
**watchlist**: star any
symbol and it is pinned to the left rail with live prices — the list is
stored in the browser (localStorage `cx.watch.v1`) and shared across all
four market pages. Open them at `/chart/crypto/`, `/chart/forex/`,
`/chart/commodities/`, `/chart/stocks/`; the terminal rail links to all four.

When OANDA is not configured (or briefly down) mapped instruments degrade
to Yahoo automatically. Gold holds its last real bars instead — its Yahoo
feed is the futures price, and the Binance proxy feeds (XAUT/PAXG,
EURUSDT, …) were removed for forex + metals at the owner's request. OANDA recovery is detected within ~30 s and
the broker feed takes over again with no reload.

## OANDA setup (gold + real forex data)

Gold and the forex pairs load through your own OANDA account (v20 REST API):

1. Open `api/config.php` and paste your OANDA API token:
   ```php
   define('OANDA_API_KEY', 'your-token-here');
   ```
2. Leave `OANDA_ENV` as `'auto'` — the proxy detects whether your token is a
   practice or live token automatically. You can also hard-set it to
   `'practice'` or `'live'`.
3. Done. Until a valid key is configured the terminal automatically falls
   back to Yahoo for those instruments, so the charts keep working either way.

Features: hollow candlesticks (white bullish / black bearish) + line chart,
6 timeframes (1m–1D), live prices, bar-close countdown, price alerts
(beep + browser notification), drawing tools (trend line, horizontal ray,
rectangle, text note, text box, fib retracement 0 / 0.7 / 0.79 / 1,
delete-all), and a **Reset chart** button that restores auto scale + default
zoom and reloads fresh data. The reset also runs automatically every time you
switch instrument or timeframe, so the price scale and zoom level of one
asset (e.g. BTC at 100 000) never leaks into the next one (e.g. EURUSD at
1.08). The last-price line uses a fixed soft gray so it stays visible on the
white background even when the newest candle is white/bullish. A compact
Trade button sits inside the chart legend right after the symbol and
timeframe, keeping the header clean. The top-bar timeframe pills remain fully
clickable, and you can simply type a timeframe on the keyboard — e.g. 4h, 1d,
15, 60 — TradingView-style.

A branded **loading screen** (logo + progress bar) covers the app while the
first candles arrive and fades out automatically — also on the embeddable
widget page.

Drawing editing: click a drawing to select it, drag its body to move it and
drag the handles to reshape it (trend line / fib endpoints, ray anchor,
rectangle corners). The floating properties toolbar on selection lets you
recolor any drawing, attach a label to trend lines, rays, rectangles and
fibs — with a 3×3 anchor grid (top / middle / bottom × left / center / right)
for the label position — and delete it with the trash button (handy on
phones, where there is no Delete key).

Mobile: the top bar wraps to two rows (prices + alerts on top, timeframe
pills below), the symbol dropdown and alert panel stay inside the screen, and
inputs don't trigger iOS zoom jumps. Bottom tabs switch between **Chart /
Symbols / Trend / News**. Drawings behave the TradingView mobile way:
drag-to-draw commits on release, the tool drops back to the cursor
automatically, tap a drawing to edit it (color, label, delete) and drag the
finger-sized handles to reshape it. Multi-touch is guarded so a second finger
never corrupts an in-progress drawing.

Bar-close countdown: a chip on the price axis, right below the last-price
label, counts down the time until the current candle closes (e.g. "44:59"
on a 1H candle) — it hides itself when the market is closed or the feed
is stale.

No accounts, no database — everything persists in your browser
(localStorage): last symbol/timeframe, drawings per symbol, alerts.


---

## Smart Trend Finder (right sidebar)

The **Trend Finder** tab in the right sidebar rates the selected asset on
every timeframe using five classic signals — price vs EMA20, price vs EMA50,
EMA20 slope, RSI(14) and MACD — and shows:

- an **overall gauge** (Strong Sell → Strong Buy) averaged across all
  timeframes,
- a row per timeframe (1m / 5m / 15m / 1H / 4H / 1D) with its own rating;
  tap a row to switch the chart to that timeframe.

It recomputes on every symbol change and refreshes every 90 s using the same
data sources as the chart (OANDA/Yahoo/Binance), so it stays in sync with
what you see on the candles.

## Economic news (Forex Factory)

The **News** tab shows the weekly Forex Factory economic calendar through the
same-origin proxy `api/news.php` (no API key needed, cached 5 minutes on the
server). Events are filtered to the currencies that actually move the
selected asset (EURUSD → EUR + USD, USDJPY → USD + JPY, gold → USD, …) with a
**Today / This week** toggle, High/Medium/Low impact badges and
actual/forecast/previous values. For gold instruments a pinned note explains
how the listed USD events typically affect XAU (hot US data → stronger dollar
→ gold pressure down, and vice versa). Times are shown in your local
timezone and the list auto-refreshes every 2 minutes.
---

## Embed the chart on any website (like TradingView widgets)

The terminal ships with its own embed API. Any page — WordPress, Blogger,
Wix, plain HTML — can show a live CoreX chart.

### Option A — iframe (generated for you)

Open the terminal, click the **`</>` Embed** button in the top bar, pick
symbol / interval / chart type / height, copy the generated snippet and paste
it into any website. It looks like:

```html
<iframe src="https://YOUR-DOMAIN/chart/embed.html?symbol=XAUUSD&interval=1h&type=hollow"
        width="100%" height="500" frameborder="0"
        style="border:0;border-radius:8px" allowtransparency="true"
        loading="lazy" title="CoreX chart"></iframe>
```

The embed modal includes a **live preview** of exactly what visitors will see.

### Option B — script loader (recommended for plain HTML)

Drop this anywhere on your page — one tag powers any number of widgets:

```html
<div class="corex-widget"
     data-symbol="BTCUSD"
     data-interval="15m"
     data-chart-type="line"
     data-height="420"></div>
<script src="https://YOUR-DOMAIN/chart/widget.js" async></script>
```

Supported attributes (all optional): `data-symbol`, `data-interval`,
`data-chart-type` (hollow/line), `data-height`, `data-header` (1/0),
`data-toolbar` (1/0), `data-countdown` (1/0), `data-brand` (1/0).

### embed.html URL parameters

| Param | Values | Default |
|---|---|---|
| `symbol` | XAUUSD, GC1!, CL1!, EURUSD, GBPUSD, USDJPY, BTCUSD, ETHUSD | XAUUSD |
| `interval` | 1m, 5m, 15m, 1h, 4h, 1d (aliases: 5, 15, 60, 240, D, 1D) | 1h |
| `type` | candles / hollow / line | candles |
| `header` | 1 / 0 — mini top bar with live price | 1 |
| `toolbar` | 1 / 0 — interval pills + chart-type switch | 1 |
| `countdown` | 1 / 0 — bar-close countdown chip | 1 |
| `brand` | 1 / 0 — small CoreX badge linking back | 1 |

### JavaScript postMessage API

Control the widget from the parent page (works across origins):

```js
var w = document.querySelector("iframe[src*='embed.html']").contentWindow;
w.postMessage({ type: "corex-set", symbol: "EURUSD", interval: "5m", chartType: "line" }, "*");
// granular messages: { type: "corex-symbol", symbol: "BTCUSD" }
//                    { type: "corex-interval", interval: "1d" }
//                    { type: "corex-type", chartType: "line" }
```

The widget notifies the parent with `{ source: "corex-widget", type: "corex-ready", ... }`
when it boots, plus `symbol-changed`, `interval-changed` and a live `quote`
event on every price tick — so your page can build its own UI on top.

The widget is a read-only view: it never writes to your visitors'
localStorage and never exposes your OANDA token (all data still flows
through your same-origin PHP proxies).
---

## Logo, favicon & the loading screen (branding)

- The CoreX logo lives in `assets/` (`logo.png`, `favicon.ico`, `favicon-16/32/48.png`,
  `apple-touch-icon.png`). The splash/loading screen embeds the logo **inline** in the
  HTML, so it can never show a broken image even on a cold, slow host.
- Every branding asset is referenced with a version tag, e.g. `assets/logo.png?v=20260924a`.
  When you update the logo in the future, bump that `?v=` value (any new string works) so
  browsers drop their cached copy.
- **"I still see the old favicon!"** — browsers cache favicons extremely aggressively and
  independently of normal page refreshes:
  1. Make sure the new `assets/` folder was actually uploaded to the server.
  2. Hard-refresh the page (Ctrl+F5 / Cmd+Shift+R).
  3. Reopen the site in a fresh tab or another browser — the tab icon itself often only
     updates after the favicon cache expires.
  4. `assets/favicon.ico` is served for browsers that request `/favicon.ico` directly.

---

---

## Deploy to InfinityFree (your site, at /chart)

1. Log in to the InfinityFree client area → open the **File Manager** (or use FTP).
2. Go to the `htdocs` folder of your domain (e.g. `htdocs` for `am.infy.uk`).
3. Create a folder named `chart` inside `htdocs`.
4. Upload **the contents of this folder** (not the folder itself) into
   `htdocs/chart/`, keeping the structure:

   ```
   htdocs/chart/
   ├── index.html      (the 8-instrument trading terminal)
   ├── crypto/ forex/ commodities/ stocks/  (full-market pages, one index.html each)
   ├── embed.html      (embeddable chart widget page)
   ├── widget.js       (script-loader for third-party sites)
   ├── css/style.css
   ├── js/…            (12 files — incl. catalog.js + watchlist.js + category.js)
   ├── vendor/lightweight-charts.standalone.production.js
   ├── api/config.php  ← paste your OANDA token here
   ├── api/oanda.php
   ├── api/binance_symbols.php  (Binance full-pair catalog, no key needed)
   ├── api/yahoo.php
   ├── api/news.php    (Forex Factory calendar proxy — no key needed)
   └── assets/…        (logo + favicons)
   ```

   Tip: upload `chart.zip` and use "Extract" in the File Manager — fastest
   way. The zip unpacks to a folder named `chart/`; if you are replacing an
   older upload, extract it in `htdocs` and confirm the File Manager
   overwrites the existing files.
5. Edit `api/config.php` in the File Manager and paste your OANDA API token.
6. Make sure the `api/cache` folder exists (it ships in the zip) — the PHP
   endpoints use it for short-lived caching. If it is missing, create it.
7. Open `https://am.infy.uk/chart/` — done. The terminal is the main page.

### Notes for InfinityFree
- The first visit (or after a while) may show a short security check — that is
  InfinityFree's own protection; the browser passes it automatically.
- Gold/forex flow through `api/oanda.php` (your OANDA account), futures
  through `api/yahoo.php` — both same-origin, so no CORS issues. If OANDA
  is unconfigured or its host is unreachable the terminal serves those
  instruments from Yahoo instead (and the PHP layer serves stale cached
  OANDA data for up to 24 h during short outages).
- Crypto streams over WebSocket when your network allows it and falls back
  to REST polling automatically (that is also how the terminal detects the
  Live / Partial / Offline badge).
- Polling is deliberately gentle (active chart every 6 s, rail quotes every
  60 s) to stay well inside free-hosting hit limits.

---

## Deploying elsewhere (any PHP host)

Upload the same folder to any directory on any PHP 7.4+ host with cURL
enabled. If you place it at the domain root, it becomes the main page.

## Data & privacy

- **Read `docs/security.html` first** — it explains the whole architecture in
  plain language: where your API keys, MT5 passwords and trading data live,
  what the server keeps (and deliberately does not), and a safety checklist.
  It is written to inform users without publishing anything an attacker
  could use.
- Exchange API keys (Binance / Bybit / OKX / Bitget / MEXC) are stored only
  in your browser and every order is signed there — the server never sees
  them. Your MT5 login/password is typed only into your MT5 terminal.
- Market data comes from your OANDA account (gold + forex), Yahoo Finance
  (futures, fallback) and Binance (crypto). Calendar data comes from the
  public Forex Factory weekly feed through `api/news.php`.
- Drawings, watchlists, alerts, accounts and trade history never leave your
  browser (localStorage) — use Trade panel → Backup to move devices.
- The server-side code is the small proxy set in `api/`
  (`oanda.php` + `yahoo.php` + `news.php`), your token in `config.php`, and
  the key-protected MT5 order mailboxes used by the Bridge EA.
- `embed.html` + `widget.js` are public widget pages: they expose the same
  market data as the terminal and nothing else.
