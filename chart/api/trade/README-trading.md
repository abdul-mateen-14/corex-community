# CoreX Trading Panel — Setup Guide

The small **Trade** button in the chart legend — right after the symbol name
and timeframe — opens the trading panel: market **Buy / Sell** order tickets
for **multiple MT5 accounts** and **crypto exchange accounts** (Binance,
Bybit, OKX, Bitget, MEXC). MT5 covers **Exness, Vantage, OANDA and any other
broker** — a Broker preset with a symbol suffix (e.g. Exness `m`) converts
chart symbols automatically. The **tutorial** link inside the panel (book icon
in the header, or the link in the empty state) opens `docs/trading-guide.html`
— a step-by-step guide covering how to add and manage accounts (exchange API
keys, MT5 bridge + EA setup, orders, SL/TP, closing positions and
troubleshooting).

## Accounts

| Type | How orders are sent | Where your keys live |
|------|--------------------|----------------------|
| Binance Spot | Direct to `api.binance.com` — signed in your browser with WebCrypto (HMAC-SHA256) | **Only in your browser** (localStorage). Never uploaded to this site. |
| Binance Futures | Direct to `fapi.binance.com` — same browser-side signing | Same as above |
| Bybit (USDT perps) | Direct to `api.bybit.com` (v5) — browser-side signing | Same as above |
| OKX (USDT swaps) | Direct to `www.okx.com` (v5) — browser-side signing, needs the key's **passphrase** | Same as above |
| Bitget (USDT-M futures) | Direct to `api.bitget.com` (v2) — browser-side signing, needs the **passphrase** | Same as above |
| MEXC (futures) | Direct to `contract.mexc.com` — browser-side signing | Same as above |
| MetaTrader 5 | Via a tiny Expert Advisor running in your MT5 terminal (`api/trade/mt5-bridge-ea.mq5`), which polls `api/trade/bridge.php` for queued orders and executes them locally | Only an access key (random, per account) shared between your browser and your own EA |

> Binance testnet is supported (checkbox when adding the account) so you can
> rehearse with testnet funds before going live. Bybit testnet and OKX / Bitget
> demo trading work the same way (DEMO badge); MEXC futures has no demo.

### Symbol mapping

The panel pre-fills the market from the chart symbol:

| Chart | Binance market |
|-------|----------------|
| XAUUSD | PAXGUSDT |
| BTCUSD | BTCUSDT |
| ETHUSD | ETHUSDT |
| EURUSD | EURUSDT |
| GBPUSD | GBPUSDT |

`USDJPY`, `GC1!`, `CL1!` have no Binance market — type any market manually in
the panel's symbol field (e.g. `SOLUSDT`). On the category pages the conversion
is automatic both ways: crypto page symbols (`BTCUSDT`) map to
`BTCUSD` + suffix on MT5 and to `BTC-USDT-SWAP` (OKX) / `BTC_USDT` (MEXC)
on the exchanges; forex/commodity/stock symbols (`EUR_USD`, `XAU_USD`) map to
`EURUSD` / `XAUUSD` (+ broker suffix) on MT5. Override the field any time if
your broker names a symbol differently (`GOLD`, `EURUSD.m`, …).

## Connecting an MT5 account

1. Open the trade panel → **+ Add account** → type **MetaTrader 5** → name it → Save.
   The panel shows a **Bridge setup** card with the three values you need.
2. In MT5: **File ▸ Open Data Folder ▸ MQL5 ▸ Experts**, copy
   `api/trade/mt5-bridge-ea.mq5` there, open it in MetaEditor and press
   **Compile (F7)**.
3. In MT5: **Tools ▸ Options ▸ Expert Advisors ▸ Allow WebRequest for listed
   URL** and add your site domain (e.g. `https://your-site.com`).
4. Drag **CoreX MT5 Bridge** onto any chart and fill the inputs:
   - `BridgeURL` = `https://your-site/api/trade/bridge.php`
   - `AccountID` = the ID from the panel
   - `AccessKey` = the key from the panel
5. Keep the terminal running. Within a few seconds the account shows
   **Online** in the panel with live balance, equity and open positions.

Orders placed while the terminal is offline stay queued (max 10) and execute
on the next poll. Every execution result (ticket, price, error) is reported
back and shown in the panel log.

### If the account stays "Waiting for EA"

Open the MT5 **Experts** log (Toolbox ▸ Experts) — the EA prints the exact
reason on every failed poll. The common case on free hosts (**InfinityFree**
and similar): the host wraps every request in a JavaScript challenge that
browsers pass silently, but the EA's server-to-server WebRequest cannot —
the Experts log then shows a non-JSON answer or HTTP 400 while the panel's
Bridge test stays green. The fix is the 2-minute relay in
`tools/cloudflare-worker/mt5-bridge-worker.js` (README in the same folder):
deploy it, allow its URL under *Allow WebRequest*, paste it as the EA's
**BridgeURL**, and the account links. While the EA has not registered yet,
the panel's status polls are answered with `200 + waiting` (older builds
returned 404 here — that console noise was this same state, not a missing
file).

## SL / TP and closing positions

- **Stop loss / take profit** — optional fields in the order ticket:
  - **MT5** — sent with the market order (absolute prices; your broker validates them).
  - **Binance Futures** — attached right after the entry as `STOP_MARKET` / `TAKE_PROFIT_MARKET` close-position orders (mark price).
  - **Binance Spot** — not supported for spot market orders, so the fields are hidden.
- **Close position** — the × button on each open position row:
  - **MT5** — queues a close command; the EA calls `PositionClose` on that ticket and reports the result to the panel log.
  - **Binance Futures** — sends a reduce-only market order for the position size.
- **On-chart position lines** — open positions of the active account matching the chart symbol are drawn on the chart: a solid Entry line (long green / short red) with size, entry price and live P/L in the label, plus dashed SL / TP lines for MT5 positions (needs EA v1.13+). Lines redraw on symbol/chart-type switches and clear when the position closes.
- **Risk-based position sizing** — a Lots / % Balance / $ Risk selector next to SL / TP: enter a risk amount (or % of balance/equity), set a stop-loss price, and the panel fills the size field as `risk / stop-distance` (MT5 uses standard contract-size estimates: gold 100 oz/lot, FX 100 000/lot — approximate).
- **Stats** — the Stats view records closed trades per account in the browser (win rate, total/best/worst P&L, per-symbol breakdown, equity curve). MT5 close results need EA v1.13+; Binance Futures uses fill prices from the close order.
- **Copy trading (experimental)** — with 2+ MT5 accounts, an MT5 account can mirror a leader account's opens & closes at lots × multiplier (leader SL/TP copied too). Runs while the page is open, diffs leader position snapshots every ~7 s, never copies pre-existing positions. Same symbol names required on both brokers.
- Execution results (ticket, fill price, closed P/L, errors) appear in the panel trade log. Requires **EA v1.12+** — recompile the .mq5 after updating. v1.11 matches the broker order-filling mode automatically (fixes "Unsupported filling mode") and prints clear Experts-log diagnostics when the host answers with anything but JSON. v1.12 additionally reports the account's trading-permission flags with every poll (demo/real, account trading allowed, expert trading allowed, AutoTrading button, per-EA algo permission) — the panel shows a red "Trading blocked — …" hint and a DEMO badge instead of silent order rejects. v1.13 adds the position SL/TP prices to the snapshot (chart Entry/SL/TP lines) and reports the realized profit (profit + swap + commission of the position's OUT deals) with every successful close, which feeds the panel's Stats view. The Bridge setup view in the panel auto-tests the bridge (ping) and shows the result inline.
- **Backup / Restore** — the bottom of the panel exports every saved account (names, IDs, keys) into a JSON file and re-imports it later (merge by ID), e.g. after clearing site data or moving to another device. The panel also requests persistent storage from the browser.
- **How many accounts** — no software limit; each MT5 account needs its own running MT5 terminal (one login per terminal) with the EA attached, each with its own ID/key pair from the panel.

## Server side

`api/trade/bridge.php` stores one JSON file per MT5 account under
`api/trade/data/` (web access is blocked by `.htaccess`). Files are created
automatically on the EA's first poll — nothing to configure, no database.

## Safety notes

- Market orders only; no leverage/margin checks are performed by CoreX —
  the exchange/terminal rejects invalid sizes.
- The Binance key needs **Spot/Futures trading** enabled. For safety consider
  restricting withdrawals and (optionally) IP-whitelisting is not possible
  here because requests come from the visitor's browser.
- MT5 order size is normalized to your broker's volume step/minimum before
  sending.
