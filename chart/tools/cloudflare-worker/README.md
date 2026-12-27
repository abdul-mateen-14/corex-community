# Binance relay — optional fix when live prices cannot connect

## When you need this

CoreX pulls **live prices straight from your visitor's browser** to Binance's
public market-data WebSocket (`stream.binance.com`). That traffic never
touches your web host, so InfinityFree cannot block it — but a **country-level
block, ISP filter, or office/campus firewall** can. Symptoms: the chart loads
but prices/candles stop updating, and the browser console shows repeated
`WebSocket connection to 'wss://stream.binance.com/...' failed` errors.

Before using a relay, note that CoreX already tries, in order:

1. `wss://stream.binance.com:9443` (default)
2. `wss://stream.binance.com:443` (standard HTTPS port — passes many filters)
3. `wss://data-stream.binance.vision:9443` (Binance's official public
   market-data mirror on a different domain)

If **all three** fail, every Binance domain is blocked on that network — this
relay is the fix.

## What the relay is

A **Cloudflare Worker** (free plan, no credit card): your browser connects to
your own `*.workers.dev` subdomain, and the worker forwards frames to/from
Binance. It serves **public market data only** — no keys, no secrets, nothing
stored.

```
Browser  ⇄  binance-relay.<you>.workers.dev  ⇄  stream.binance.com
```

**v4 behaviour (re-paste after every CoreX update so fixes reach you):**

1. Real WebSocket pass-through to Binance, dialled over **https:// first**.
   Cloudflare's runtime rejects `fetch('wss://…')` outright — the request
   dies with *Fetch API cannot load: wss://…* before it ever leaves
   Cloudflare, which is exactly what killed the v1/v2/v3 relays (the
   :9443 port was never the problem). An https:// request carrying the
   `Upgrade: websocket` header performs the same TLS WebSocket upgrade
   and is the documented outbound pattern; `wss://` stays as a fallback
   for runtimes that only accept the websocket scheme, and Binance's
   official public mirror is tried as a second host.
2. If Binance refuses every upgrade, the worker falls back to **synthesis
   mode**: it serves genuine Binance-format frames built from Binance's
   REST mirror, so the chart keeps ticking either way.
3. Every failure is self-describing, and **`/debug`** returns a one-line
   health report:

   - `rest: … reachable` + `ws_upstream: … upgrade accepted` → real
     pass-through data. Perfect.
   - `ws_upstream: … refused → synthesis mode will serve the chart` →
     Binance refuses this deployment's WebSocket upgrades, but the REST
     mirror still feeds genuine prices (~1.5 s refresh). The chart works.
   - `rest: … HTTP 403` → **Binance refuses Cloudflare's egress IPs.** No
     worker on that deployment can fetch from Binance; if the WS upgrade
     is also refused, the relay cannot serve real data and the chart
     falls back to its own direct data sources. Nothing is misconfigured
     — try again later or from a different deployment.

## Deploy it (2 minutes)

1. Create a free account at **dash.cloudflare.com**.
2. Left menu → **Workers & Pages** → **Create application** → **Create
   Worker** → give it a name (e.g. `binance-relay`) → **Deploy**.
3. Click **Edit code**, delete the sample, paste the full contents of
   `binance-relay-worker.js` (this folder), click **Deploy**.
4. Test it: open **`https://binance-relay.<you>.workers.dev/debug`** in a
   browser — it reports whether the REST mirror is reachable and whether a
   real WebSocket upgrade succeeds. If you already deployed an older worker,
   re-paste the current code and Deploy again.
5. Point CoreX at it: in your site's `js/data.js`, find this line near the
   top of the *Live feeds* section:

   ```js
   const WS_RELAY = '';
   ```

   and set your worker URL:

   ```js
   const WS_RELAY = 'wss://binance-relay.<you>.workers.dev';
   ```

   (no trailing slash — although CoreX now trims one automatically, a
   stray `/` used to produce `//stream` and kill the handshake).

6. Re-upload `js/data.js` to your site. CoreX now connects through the relay
   automatically; if the relay is down, the direct Binance chain is tried
   next, so one bad endpoint never takes the feed down. To stop using the
   relay, set `WS_RELAY` back to `''`.

## Costs & limits

- **Free plan is enough.** Cloudflare bills one request per WebSocket
  *connection*; messages over an open socket are not billed separately.
  The 100,000 requests/day allowance covers a very busy chart site.
- The relay is stateless: if a socket drops, CoreX's normal reconnect logic
  handles it exactly as it does for direct connections.

## Note for other hosting

The same idea works on any host that supports outbound WebSockets with
short-lived functions (Deno Deploy, Fly.io, VPS, etc.) — the worker file is
plain standard JavaScript and easy to port. Cloudflare is recommended because
its free tier is generous and the setup above takes two minutes.

---

# MT5 bridge relay — fix when the EA cannot link on free hosts

## When you need this

Symptom: the trade panel's **Bridge test** says *reachable* (green), but the
MT5 account stays **Waiting for EA** forever, and the MT5 **Experts** log
shows a non-JSON answer (or HTTP 400) on every poll. The browser console may
also show `bridge.php?action=status` responses.

Cause: free hosts like **InfinityFree** protect every page with a JavaScript
challenge (aes.js sets a `__test` cookie). Browsers solve it silently, but
the EA's server-to-server WebRequest cannot execute JavaScript — and MT5 does
not allow custom Cookie or User-Agent headers — so the challenge never passes
and the account can never register.

## What this worker does

`mt5-bridge-worker.js` (this folder) is a free **Cloudflare Worker** that
solves the challenge for the EA and forwards every request to your bridge:

```
MT5 EA  ⇄  mt5-bridge.<you>.workers.dev  ⇄  your-host/api/trade/bridge.php
```

The bridge's per-account Access-Key auth is unchanged; the worker only adds
the solved cookie and stores nothing.

## Deploy it (2 minutes)

1. Free account at **dash.cloudflare.com** → **Workers & Pages** → **Create
   Worker** → name it (e.g. `mt5-bridge`) → **Deploy**.
2. **Edit code** → delete the sample → paste the full contents of
   `mt5-bridge-worker.js`.
3. At the top of the file set your bridge URL, e.g.

   ```js
   const BRIDGE_URL = 'https://am.infy.uk/chart/api/trade/bridge.php';
   ```

4. **Deploy** → copy the worker URL `https://mt5-bridge.<you>.workers.dev`.
5. Test: open that URL in a browser → you should see
   `CoreX MT5 bridge relay — OK`.
6. In MT5: **Tools ▸ Options ▸ Expert Advisors ▸ Allow WebRequest for listed
   URL** — add `https://mt5-bridge.<you>.workers.dev`.
7. Set the EA's **BridgeURL** input to the worker URL (AccountID / AccessKey
   stay the same). Within a few seconds the panel account shows **Online**.

Free plan is plenty: each EA poll is one request, and 100,000 requests/day
covers polling every few seconds around the clock.
