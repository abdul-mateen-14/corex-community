/* =========================================================================
 * COREX Terminal — exchanges.js
 * Browser-side trading adapters for Bybit, OKX, Bitget and MEXC
 * (USDT-margined perpetual futures).
 *
 * Same security model as the Binance client in trade.js: API keys live in
 * localStorage on this device only and every request is signed in the
 * browser with WebCrypto HMAC-SHA256. When the browser blocks the direct
 * call (some exchanges send no CORS headers for signed requests; some
 * networks block exchange domains), the identical already-signed request is
 * retried once through this site's api/trade/forward.php — a dumb
 * whitelisted relay that passes the signed query and auth headers on and
 * never sees the API secret (only the HMAC signature travels).
 *
 * Public surface (window.COREX.exchanges):
 *   <id>.label / .unit / .sltp / .needsPass / .demoOpt / .keysHint
 *   <id>.toMkt(chartSym)          chart symbol → exchange symbol
 *   <id>.fromMkt(exSym)           exchange symbol → chart-style symbol
 *   <id>.marketInfo(a, mkt)       → {step, minQty, minNotional, tick}
 *   <id>.balance(a)               → {online, usdt, avail}
 *   <id>.positions(a)             → [{symbol, type, vol, open, profit}]
 *   <id>.order(a, side, mkt, qty, sl, tp, info)  market order
 *   <id>.close(a, mkt, ptype, vol, extra, info)  reduce-only close
 *   <id>.ticker(mkt)              → last price (public, for P/L estimates)
 * a = stored account {type, apiKey, apiSecret, passphrase?, demo?}
 * ========================================================================= */
(function () {
  'use strict';

  var C = window.COREX = window.COREX || {};

  /* ---------------- crypto + fetch helpers ---------------- */
  function hmacRaw(secret, msg, b64) {
    var enc = new TextEncoder();
    return crypto.subtle.importKey('raw', enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']).then(function (key) {
        return crypto.subtle.sign('HMAC', key, enc.encode(msg));
      }).then(function (sig) {
        var v = new Uint8Array(sig), hex = '', bin = '';
        for (var i = 0; i < v.length; i++) {
          hex += ('0' + v[i].toString(16)).slice(-2);
          bin += String.fromCharCode(v[i]);
        }
        return b64 ? btoa(bin) : hex;
      });
  }
  function qs(params) {
    var q = new URLSearchParams();
    for (var k in params) {
      if (params[k] !== undefined && params[k] !== null) q.set(k, String(params[k]));
    }
    return q.toString();
  }
  function jfetch(url, opt) {
    return exFetch(url, opt || {}).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return j; });
    });
  }
  /* jfetchS — like jfetch but keeps the HTTP status. Exchanges say very
     different things with the same "401": Bybit returns an EMPTY body,
     OKX/Bitget/MEXC return JSON error codes, MEXC's bot protection returns
     an HTML page. Throwing away the status turned all of them into a
     useless "empty or blocked response" and hid the real problem. */
  function jfetchS(url, opt) {
    return exFetch(url, opt || {}).then(function (r) {
      return r.text().catch(function () { return ''; }).then(function (t) {
        var j = null;
        try { j = t ? JSON.parse(t) : null; } catch (e) { j = null; }
        return { status: r.status || 0, ok: r.ok, json: j, text: t || '' };
      });
    });
  }
  /* ------------------------------------------------------------------
   * exFetch — direct fetch first, same-origin relay fallback.
   * Binance (signed endpoints), Bitget and MEXC do not send CORS headers
   * and some networks block exchange domains: a network-level rejection
   * (TypeError "Failed to fetch") is retried once through
   * api/trade/forward.php, a strict whitelisted forwarder on this site.
   * The signature is already in the query/headers — the relay just passes
   * the request on and never learns the API secret.
   *
   * opt.relayOnly = true skips the direct attempt entirely: for signed
   * Binance calls the browser preflight is known to fail (no
   * Access-Control-Allow-Headers for x-mbx-apikey), so trying direct
   * first only spams the console with CORS errors every poll cycle.
   * ------------------------------------------------------------------ */
  var FWD_URL = 'api/trade/forward.php';
  try {
    var __fwdScript = document.querySelector('script[src*="exchanges.js"]');
    if (__fwdScript) FWD_URL = new URL('../api/trade/forward.php', __fwdScript.src).href;
  } catch (e) { /* keep relative fallback */ }
  function viaRelay(url, opt) {
    /* credentials must ride along so the host's anti-bot cookie is sent */
    opt.credentials = 'same-origin';
    return fetch(FWD_URL + '?url=' + encodeURIComponent(url), opt);
  }
  function exFetch(url, opt) {
    opt = opt || {};
    if (opt.relayOnly) return viaRelay(url, opt);
    return fetch(url, opt).catch(function (err) {
      if (err && err.name === 'AbortError') throw err;
      return viaRelay(url, opt);
    });
  }
  C.exFetch = exFetch;
  /* ------------------------------------------------------------------
   * Error surfacing — every signed call must say WHY the exchange said no.
   * Verified upstream behaviour (2026-09):
   *   Bybit  401 on bad key/signature with an EMPTY body (gateway level)
   *   OKX    401 {"code":"50111","msg":"Invalid OK-ACCESS-KEY"} …
   *   Bitget 400 {"code":"40037","msg":"Apikey does not exist"} …
   *   MEXC   403 Akamai "Access Denied" HTML (bot protection) — it blocks
   *          many server/datacenter IPs, so the same-origin relay often
   *          cannot reach MEXC either; direct browser calls die in
   *          preflight. Nothing code-side can fix that — say so.
   * Errors get e.auth = true when the rejection is clearly about the
   * credentials, so the panel can stop hammering the API every 6 s.
   * ------------------------------------------------------------------ */
  var AUTH_HINTS = {
    bybit: {
      '10002': 'timestamp outside the receive window — sync your device clock and reload',
      '10003': 'API key invalid — Bybit testnet keys expire every 30 days; recreate the key and re-add the account',
      '10004': 'signature mismatch — re-paste the API secret exactly',
      '10005': 'IP restriction — remove the IP whitelist from this key',
      '10006': 'API key expired — create a new one and re-add the account',
      '10009': 'invalid IP for this key — remove the IP restriction',
      '10010': 'this key lacks permission — enable Contract / Trade when creating it'
    },
    okx: {
      '50102': 'timestamp offset too large — sync your device clock and reload',
      '50111': 'API key invalid — re-paste the key exactly',
      '50112': 'API key does not match this account — recreate the key',
      '50113': 'API key expired — demo keys expire too; create a new one',
      '50126': 'passphrase wrong — use the exact passphrase you set when creating the key'
    },
    bitget: {
      '40006': 'signature mismatch — re-paste the API secret',
      '40007': 'signature invalid — re-paste the API secret',
      '40014': 'access restricted — check the key permissions',
      '40015': 'key expired or revoked — create a new one',
      '40037': 'API key does not exist — re-paste the key exactly'
    },
    mexc: {
      '602': 'signature mismatch — re-paste the API secret',
      '603': 'API key expired or revoked — create a new one',
      '60011': 'API key invalid — re-paste the key exactly',
      '700003': 'API key invalid or lacks contract-trading permission'
    }
  };
  function httpErr(label, res, exId) {
    var msg;
    if (res.status === 401) {
      msg = label + ' rejected the credentials (HTTP 401) — the API key is invalid, expired, IP-restricted or the signature mismatches. Testnet/demo keys often expire (Bybit testnet: every 30 days) — recreate the key at the exchange, then press Update keys in the panel (or remove and re-add the account).';
    } else if (res.status === 403) {
      msg = exId === 'mexc'
        ? label + ' blocked the request (bot protection, HTTP 403) — MEXC refuses many server/datacenter IPs, so the same-origin relay cannot reach it either. Try again later or use Bybit / OKX / Binance / Bitget instead.'
        : label + ' denied access (HTTP 403) — the key may be IP-restricted, revoked or region-locked.';
    } else if (res.status === 429) {
      msg = label + ' rate limit (HTTP 429) — too many requests; wait a minute and retry.';
    } else if (res.status) {
      msg = label + ' responded HTTP ' + res.status + ' with an unreadable body — check the key and this network.';
    } else {
      msg = label + ': empty or blocked response — the network or a firewall dropped the request.';
    }
    var e = new Error(msg);
    if (res.status === 401 || res.status === 403) e.auth = true;
    return e;
  }
  function codeErr(label, code, msg, exId) {
    var h = (AUTH_HINTS[exId] || {})[String(code)];
    var e = new Error(label + ' ' + code + ': ' + (msg || 'error') + (h ? ' — ' + h : ''));
    if (h) e.auth = true;
    return e;
  }
  function floorToStep(q, step) {
    if (!step || step <= 0) return q;
    var d = (String(step).split('.')[1] || '').length;
    return parseFloat((Math.floor(q / step + 1e-9) * step).toFixed(Math.min(d, 8)));
  }
  function roundToTick(v, tick) {
    if (!tick || tick <= 0) return v;
    var d = (String(tick).split('.')[1] || '').length;
    return parseFloat((Math.round(v / tick) * tick).toFixed(Math.min(d, 8)));
  }
  function pow10(n) { var v = 1; while (n-- > 0) v /= 10; return v; }

  /* server-time offset cache (10 min), keyed per exchange */
  var offsets = {};
  function cachedOffset(key, fetchMs) {
    if (offsets[key] !== undefined) return Promise.resolve(offsets[key]);
    return Promise.resolve().then(fetchMs).then(function (srv) {
      offsets[key] = (srv || Date.now()) - Date.now();
      setTimeout(function () { delete offsets[key]; }, 10 * 60 * 1000);
      return offsets[key];
    }).catch(function () { return (offsets[key] = 0); });
  }

  var miCache = {};
  function cachedInfo(key, fn) {
    if (miCache[key]) return Promise.resolve(miCache[key]);
    return Promise.resolve().then(fn).then(function (info) {
      miCache[key] = info;
      setTimeout(function () { delete miCache[key]; }, 10 * 60 * 1000);
      return info;
    });
  }

  /* chart symbol → USDT-perp guess shared by all four exchanges */
  function usdtPerp(cs) {
    // chart ".P" perpetual ids (BTCUSDT.P) map to their bare USDT market
    var s = String(cs).replace(/\.P$/i, '').replace(/_/g, '').toUpperCase();
    if (/USD$/.test(s) && !/USDT$/.test(s)) s += 'T';
    return s;
  }

  /* =====================================================================
   * BYBIT — v5 API, USDT linear perpetuals (Unified Trading Account)
   * sign = HMAC-SHA256 hex( ts + apiKey + recvWindow + qsOrBody )
   * ===================================================================== */
  var bybit = {
    label: 'Bybit', unit: 'qty', sltp: true, needsPass: false, demoOpt: true,
    keysHint: 'Bybit ▸ avatar ▸ API keys — create a key with “Contract” (Unified Trading Account) permission, keep withdrawals off. Testnet keys work with the practice checkbox and expire every 30 days — recreate them when auth starts failing.',
    toMkt: function (cs) { return usdtPerp(cs); },
    fromMkt: function (ms) { return String(ms); },
    base: function (a) { return a && a.demo ? 'https://api-testnet.bybit.com' : 'https://api.bybit.com'; },
    time: function (a) {
      return jfetch(this.base(a) + '/v5/market/time').then(function (j) {
        return (j && j.result && j.result.timeSecond) ? j.result.timeSecond * 1000 : Date.now();
      });
    },
    pub: function (path, params) {
      var q = qs(params || {});
      return jfetchS(this.base(null) + path + (q ? '?' + q : '')).then(function (res) {
        var j = res.json;
        if (!j || typeof j !== 'object' || j.retCode === undefined) throw httpErr('Bybit', res, 'bybit');
        if (j.retCode !== 0) throw codeErr('Bybit', j.retCode, j.retMsg, 'bybit');
        return j.result;
      });
    },
    req: function (a, method, path, params) {
      var self = this;
      var payload = method === 'GET' ? qs(params || {}) : JSON.stringify(params || {});
      var recv = '5000';
      return cachedOffset('bybit', function () { return self.time(a); }).then(function (off) {
        var ts = String(Date.now() + off);
        return hmacRaw(a.apiSecret, ts + a.apiKey + recv + payload).then(function (sig) {
          var url = self.base(a) + path + (method === 'GET' && payload ? '?' + payload : '');
          return jfetchS(url, {
            method: method,
            headers: {
              'X-BAPI-API-KEY': a.apiKey, 'X-BAPI-TIMESTAMP': ts,
              'X-BAPI-RECV-WINDOW': recv, 'X-BAPI-SIGN': sig,
              'Content-Type': 'application/json'
            },
            body: method === 'GET' ? undefined : payload
          });
        });
      }).then(function (res) {
        var j = res.json;
        /* a bad key/signature gets an EMPTY 401 body from Bybit's gateway —
           the status is the only clue, so it must not be discarded */
        if (!j || typeof j !== 'object' || j.retCode === undefined) throw httpErr('Bybit', res, 'bybit');
        if (j.retCode !== 0) throw codeErr('Bybit', j.retCode, j.retMsg, 'bybit');
        return j.result;
      });
    },
    marketInfo: function (a, mkt) {
      var self = this;
      return cachedInfo('bybit:' + mkt, function () {
        return self.pub('/v5/market/instruments-info', { category: 'linear', symbol: mkt }).then(function (res) {
          var s = res && res.list && res.list[0];
          if (!s) throw new Error('Unknown Bybit market ' + mkt + ' — for gold, FX or stock CFDs use an MT5 broker account');
          var f = s.lotSizeFilter || {}, pf = s.priceFilter || {};
          return {
            step: parseFloat(f.qtyStep) || 0.001,
            minQty: parseFloat(f.minOrderQty) || 0.001,
            minNotional: parseFloat(f.minNotionalValue) || 0,
            tick: parseFloat(pf.tickSize) || 0.01
          };
        });
      });
    },
    balance: function (a) {
      return this.req(a, 'GET', '/v5/account/wallet-balance', { accountType: 'UNIFIED' }).then(function (res) {
        var acc = (res && res.list && res.list[0]) || {};
        var usdt = ((acc.coin || []).filter(function (c) { return c.coin === 'USDT'; })[0]) || {};
        return {
          online: true,
          usdt: parseFloat(usdt.walletBalance) || 0,
          avail: parseFloat(acc.totalAvailableBalance) || parseFloat(usdt.availableToWithdraw) || 0
        };
      });
    },
    positions: function (a) {
      return this.req(a, 'GET', '/v5/position/list', { category: 'linear', settleCoin: 'USDT' }).then(function (res) {
        return ((res && res.list) || []).filter(function (p) { return parseFloat(p.size) > 0; }).map(function (p) {
          return {
            symbol: p.symbol,
            type: String(p.side).toLowerCase() === 'buy' ? 'buy' : 'sell',
            vol: parseFloat(p.size) || 0,
            open: parseFloat(p.avgPrice) || 0,
            profit: parseFloat(p.unrealisedPnl) || 0
          };
        });
      });
    },
    order: function (a, side, mkt, qty, sl, tp, info) {
      var body = {
        category: 'linear', symbol: mkt,
        side: side === 'buy' ? 'Buy' : 'Sell',
        orderType: 'Market', qty: String(qty)
      };
      if (sl > 0) body.stopLoss = String(roundToTick(sl, info && info.tick));
      if (tp > 0) body.takeProfit = String(roundToTick(tp, info && info.tick));
      return this.req(a, 'POST', '/v5/order/create', body).then(function (res) {
        return { orderId: (res && res.orderId) || '' };
      });
    },
    close: function (a, mkt, ptype, vol, extra, info) {
      var body = {
        category: 'linear', symbol: mkt,
        side: ptype === 'buy' ? 'Sell' : 'Buy',
        orderType: 'Market', qty: String(vol), reduceOnly: true
      };
      return this.req(a, 'POST', '/v5/order/create', body).then(function (res) {
        return { orderId: (res && res.orderId) || '' };
      });
    },
    ticker: function (mkt) {
      return this.pub('/v5/market/tickers', { category: 'linear', symbol: mkt }).then(function (res) {
        var t = (res && res.list && res.list[0]) || {};
        return parseFloat(t.lastPrice) || 0;
      });
    }
  };

  /* =====================================================================
   * OKX — v5 API, USDT-margined perpetual swaps (net position mode)
   * sign = base64 HMAC-SHA256( ISO-ts + METHOD + path + body )
   * ===================================================================== */
  var okx = {
    label: 'OKX', unit: 'ct', sltp: true, needsPass: true, demoOpt: true,
    keysHint: 'OKX ▸ profile ▸ API — create a key, note the PASSPHRASE you set, enable “Trade”. Demo trading keys work with the practice checkbox.',
    toMkt: function (cs) { return usdtPerp(cs).replace(/USDT$/, '-USDT-SWAP'); },
    fromMkt: function (ms) { return String(ms).replace(/-SWAP$/, '').replace(/-/g, ''); },
    base: function () { return 'https://www.okx.com'; },
    time: function () {
      return jfetch('https://www.okx.com/api/v5/public/time').then(function (j) {
        return (j && j.data && j.data[0]) ? parseFloat(j.data[0]) : Date.now();
      });
    },
    pub: function (path, params) {
      var q = qs(params || {});
      return jfetchS(this.base() + path + (q ? '?' + q : '')).then(function (res) {
        var j = res.json;
        if (!j || typeof j !== 'object' || j.code === undefined) throw httpErr('OKX', res, 'okx');
        if (j.code !== '0') throw codeErr('OKX', j.code, j.msg, 'okx');
        return j.data;
      });
    },
    req: function (a, method, path, params) {
      var self = this;
      var body = method === 'GET' ? '' : JSON.stringify(params || {});
      var q = method === 'GET' ? qs(params || {}) : '';
      var full = path + (q ? '?' + q : '');
      return cachedOffset('okx', function () { return okx.time(); }).then(function (off) {
        var ts = new Date(Date.now() + off).toISOString();
        return hmacRaw(a.apiSecret, ts + method + full + body, true).then(function (sig) {
          var h = {
            'OK-ACCESS-KEY': a.apiKey, 'OK-ACCESS-SIGN': sig,
            'OK-ACCESS-TIMESTAMP': ts, 'OK-ACCESS-PASSPHRASE': a.passphrase || '',
            'Content-Type': 'application/json'
          };
          if (a.demo) h['x-simulated-trading'] = '1';
          return jfetchS(self.base() + full, {
            method: method, headers: h,
            body: method === 'GET' ? undefined : body
          });
        });
      }).then(function (res) {
        var j = res.json;
        if (!j || typeof j !== 'object' || j.code === undefined) throw httpErr('OKX', res, 'okx');
        if (j.code !== '0') {
          var d = (j.data || [])[0] || {};
          throw codeErr('OKX', j.code, d.sMsg || j.msg, 'okx');
        }
        return j.data;
      });
    },
    marketInfo: function (a, mkt) {
      return cachedInfo('okx:' + mkt, function () {
        return okx.pub('/api/v5/public/instruments', { instType: 'SWAP', instId: mkt }).then(function (data) {
          var s = (data || [])[0];
          if (!s) throw new Error('Unknown OKX market ' + mkt + ' — for gold, FX or stock CFDs use an MT5 broker account');
          return {
            step: parseFloat(s.lotSz) || 0.01,
            minQty: parseFloat(s.minSz) || 0.01,
            minNotional: 0,
            tick: parseFloat(s.tickSz) || 0.1
          };
        });
      });
    },
    balance: function (a) {
      return this.req(a, 'GET', '/api/v5/account/balance', {}).then(function (data) {
        var det = ((data || [])[0] || {}).details || [];
        var usdt = det.filter(function (d) { return d.ccy === 'USDT'; })[0] || {};
        return {
          online: true,
          usdt: parseFloat(usdt.eq) || 0,
          avail: parseFloat(usdt.availEq) || parseFloat(usdt.availBal) || 0
        };
      });
    },
    positions: function (a) {
      return this.req(a, 'GET', '/api/v5/account/positions', { instType: 'SWAP' }).then(function (data) {
        return (data || []).filter(function (p) { return parseFloat(p.pos) !== 0; }).map(function (p) {
          var v = parseFloat(p.pos);
          return {
            symbol: p.instId,
            type: v > 0 ? 'buy' : 'sell',
            vol: Math.abs(v),
            open: parseFloat(p.avgPx) || 0,
            profit: parseFloat(p.upl) || 0
          };
        });
      });
    },
    order: function (a, side, mkt, qty, sl, tp, info) {
      var body = {
        instId: mkt, tdMode: 'cross', side: side, posSide: 'net',
        ordType: 'market', sz: String(qty)
      };
      var algo = {};
      if (sl > 0) { algo.slTriggerPx = String(roundToTick(sl, info && info.tick)); algo.slOrdPx = '-1'; }
      if (tp > 0) { algo.tpTriggerPx = String(roundToTick(tp, info && info.tick)); algo.tpOrdPx = '-1'; }
      if (algo.slTriggerPx || algo.tpTriggerPx) body.attachAlgoOrds = [algo];
      return this.req(a, 'POST', '/api/v5/trade/order', body).then(function (data) {
        var d = (data || [])[0] || {};
        if (d.sCode && d.sCode !== '0') throw new Error('OKX: ' + (d.sMsg || 'order rejected'));
        return { orderId: d.ordId || '' };
      });
    },
    close: function (a, mkt, ptype, vol, extra, info) {
      return this.req(a, 'POST', '/api/v5/trade/close-position', { instId: mkt, mgnMode: 'cross' }).then(function (data) {
        var d = (data || [])[0] || {};
        return { orderId: d.ordId || '' };
      });
    },
    ticker: function (mkt) {
      return this.pub('/api/v5/market/ticker', { instId: mkt }).then(function (data) {
        var t = (data || [])[0] || {};
        return parseFloat(t.last) || 0;
      });
    }
  };

  /* =====================================================================
   * BITGET — v2 API, USDT-M futures (one-way position mode)
   * sign = base64 HMAC-SHA256( ms-ts + METHOD + path + body )
   * ===================================================================== */
  var bitget = {
    label: 'Bitget', unit: 'qty', sltp: true, needsPass: true, demoOpt: true,
    keysHint: 'Bitget ▸ profile ▸ API keys — enable “Futures” trade permission and note the passphrase. Demo-trading keys work with the practice checkbox.',
    toMkt: function (cs) { return usdtPerp(cs); },
    fromMkt: function (ms) { return String(ms); },
    base: function () { return 'https://api.bitget.com'; },
    time: function () {
      return jfetch('https://api.bitget.com/api/v2/public/time').then(function (j) {
        return (j && j.data && j.data.serverTime) ? parseFloat(j.data.serverTime) : Date.now();
      });
    },
    pub: function (path, params) {
      var q = qs(params || {});
      return jfetchS(this.base() + path + (q ? '?' + q : '')).then(function (res) {
        var j = res.json;
        if (!j || typeof j !== 'object' || j.code === undefined) throw httpErr('Bitget', res, 'bitget');
        if (j.code !== '00000') throw codeErr('Bitget', j.code, j.msg, 'bitget');
        return j.data;
      });
    },
    req: function (a, method, path, params) {
      var self = this;
      var body = method === 'GET' ? '' : JSON.stringify(params || {});
      var q = method === 'GET' ? qs(params || {}) : '';
      var full = path + (q ? '?' + q : '');
      return cachedOffset('bitget', function () { return bitget.time(); }).then(function (off) {
        var ts = String(Date.now() + off);
        return hmacRaw(a.apiSecret, ts + method + full + body, true).then(function (sig) {
          var h = {
            'ACCESS-KEY': a.apiKey, 'ACCESS-SIGN': sig, 'ACCESS-TIMESTAMP': ts,
            'ACCESS-PASSPHRASE': a.passphrase || '',
            'Content-Type': 'application/json', 'locale': 'en-US'
          };
          if (a.demo) h['paptrading'] = '1';
          return jfetchS(self.base() + full, {
            method: method, headers: h,
            body: method === 'GET' ? undefined : body
          });
        });
      }).then(function (res) {
        var j = res.json;
        if (!j || typeof j !== 'object' || j.code === undefined) throw httpErr('Bitget', res, 'bitget');
        if (j.code !== '00000') throw codeErr('Bitget', j.code, j.msg, 'bitget');
        return j.data;
      });
    },
    marketInfo: function (a, mkt) {
      return cachedInfo('bitget:' + mkt, function () {
        return bitget.pub('/api/v2/mix/market/contracts', { productType: 'USDT-FUTURES', symbol: mkt }).then(function (data) {
          var s = (data || [])[0];
          if (!s) throw new Error('Unknown Bitget market ' + mkt + ' — for gold, FX or stock CFDs use an MT5 broker account');
          return {
            step: pow10(parseInt(s.volumePlace, 10) || 0),
            minQty: parseFloat(s.minTradeNum) || pow10(parseInt(s.volumePlace, 10) || 0),
            minNotional: parseFloat(s.minTradeUSDT) || 5,
            tick: pow10(parseInt(s.pricePlace, 10) || 0)
          };
        });
      });
    },
    balance: function (a) {
      return this.req(a, 'GET', '/api/v2/mix/account/accounts', { productType: 'USDT-FUTURES' }).then(function (data) {
        var acc = (data || [])[0] || {};
        return {
          online: true,
          usdt: parseFloat(acc.accountEquity) || 0,
          avail: parseFloat(acc.available) || 0
        };
      });
    },
    positions: function (a) {
      return this.req(a, 'GET', '/api/v2/mix/position/all-position', { productType: 'USDT-FUTURES', marginCoin: 'USDT' }).then(function (data) {
        return (data || []).filter(function (p) { return parseFloat(p.total) > 0; }).map(function (p) {
          return {
            symbol: p.symbol,
            type: p.holdSide === 'long' ? 'buy' : 'sell',
            vol: parseFloat(p.total) || 0,
            open: parseFloat(p.openPriceAvg) || 0,
            profit: parseFloat(p.unrealizedPL) || 0
          };
        });
      });
    },
    order: function (a, side, mkt, qty, sl, tp, info) {
      var body = {
        symbol: mkt, productType: 'USDT-FUTURES', marginCoin: 'USDT',
        size: String(qty), side: side, orderType: 'market', force: 'gtc'
      };
      if (sl > 0) body.presetStopSLPrice = String(roundToTick(sl, info && info.tick));
      if (tp > 0) body.presetStopSurplusPrice = String(roundToTick(tp, info && info.tick));
      return this.req(a, 'POST', '/api/v2/mix/order/place-order', body).then(function (data) {
        return { orderId: (data && (data.orderId || data.clientOid)) || '' };
      });
    },
    close: function (a, mkt, ptype, vol, extra, info) {
      var body = {
        symbol: mkt, productType: 'USDT-FUTURES', marginCoin: 'USDT',
        size: String(vol), side: ptype === 'buy' ? 'sell' : 'buy',
        orderType: 'market', force: 'gtc', reduceOnly: 'YES'
      };
      return this.req(a, 'POST', '/api/v2/mix/order/place-order', body).then(function (data) {
        return { orderId: (data && (data.orderId || data.clientOid)) || '' };
      });
    },
    ticker: function (mkt) {
      return this.pub('/api/v2/mix/market/ticker', { symbol: mkt, productType: 'USDT-FUTURES' }).then(function (data) {
        var t = (data || [])[0] || {};
        return parseFloat(t.lastPr) || 0;
      });
    }
  };

  /* =====================================================================
   * MEXC — futures contract API v1 (no demo environment)
   * sign = HMAC-SHA256 hex( apiKey + ts + METHOD + path + qsOrBody )
   * ===================================================================== */
  var mexc = {
    label: 'MEXC', unit: 'qty', sltp: false, needsPass: false, demoOpt: false,
    keysHint: 'MEXC ▸ profile ▸ API management — create a key and enable “Futures” trading. MEXC futures has no demo environment.',
    toMkt: function (cs) { return usdtPerp(cs).replace(/USDT$/, '_USDT'); },
    fromMkt: function (ms) { return String(ms).replace(/_/g, ''); },
    base: function () { return 'https://contract.mexc.com'; },
    time: function () {
      return jfetch('https://contract.mexc.com/api/v1/contract/time').then(function (j) {
        return (j && j.data) ? parseFloat(j.data) : Date.now();
      });
    },
    pub: function (path, params) {
      var q = qs(params || {});
      return jfetchS(this.base() + path + (q ? '?' + q : '')).then(function (res) {
        var j = res.json;
        if (!j || typeof j !== 'object' || j.success === undefined) throw httpErr('MEXC', res, 'mexc');
        if (j.success === false) throw codeErr('MEXC', j.code, j.message || j.msg, 'mexc');
        return j.data;
      });
    },
    req: function (a, method, path, params) {
      var self = this;
      var body = method === 'GET' ? '' : JSON.stringify(params || {});
      var q = method === 'GET' ? qs(params || {}) : '';
      return cachedOffset('mexc', function () { return mexc.time(); }).then(function (off) {
        var ts = String(Date.now() + off);
        var signStr = a.apiKey + ts + method + path + (method === 'GET' ? q : body);
        return hmacRaw(a.apiSecret, signStr).then(function (sig) {
          return jfetchS(self.base() + path + (q ? '?' + q : ''), {
            method: method,
            headers: {
              'Content-Type': 'application/json',
              'Cdex-Api-Key': a.apiKey, 'Cdex-Api-Signature': sig, 'Cdex-Api-Timestamp': ts
            },
            body: method === 'GET' ? undefined : body
          });
        });
      }).then(function (res) {
        var j = res.json;
        if (!j || typeof j !== 'object' || j.success === undefined) throw httpErr('MEXC', res, 'mexc');
        if (j.success === false) throw codeErr('MEXC', j.code, j.message || j.msg, 'mexc');
        return j.data;
      });
    },
    marketInfo: function (a, mkt) {
      return cachedInfo('mexc:' + mkt, function () {
        return mexc.pub('/api/v1/contract/detail', { symbol: mkt }).then(function (s) {
          if (!s || !s.symbol) throw new Error('Unknown MEXC market ' + mkt + ' — for gold, FX or stock CFDs use an MT5 broker account');
          return {
            step: parseFloat(s.minVol) || 0.001,
            minQty: parseFloat(s.minVol) || 0.001,
            minNotional: 0,
            tick: parseFloat(s.priceUnit) || 0.01
          };
        });
      });
    },
    balance: function (a) {
      return this.req(a, 'GET', '/api/v1/contract/private/assets', {}).then(function (data) {
        var arr = (data && data.assets) || data || [];
        if (!arr.length) arr = [];
        var usdt = arr.filter(function (x) { return x.currency === 'USDT'; })[0] || {};
        return {
          online: true,
          usdt: parseFloat(usdt.equity) || 0,
          avail: parseFloat(usdt.available) || 0
        };
      });
    },
    positions: function (a) {
      return this.req(a, 'GET', '/api/v1/contract/private/positions', {}).then(function (data) {
        var arr = (data && data.positions) || data || [];
        return (arr || []).filter(function (p) { return parseFloat(p.holdVol) > 0; }).map(function (p) {
          return {
            symbol: p.symbol,
            type: String(p.positionType) === '1' ? 'buy' : 'sell',
            vol: parseFloat(p.holdVol) || 0,
            open: parseFloat(p.openAvgPrice) || parseFloat(p.holdAvgPrice) || 0,
            profit: parseFloat(p.unrealized) || 0,
            posId: p.positionId !== undefined ? String(p.positionId) : ''
          };
        });
      });
    },
    order: function (a, side, mkt, qty, sl, tp, info) {
      var body = {
        symbol: mkt,
        side: side === 'buy' ? 1 : 3,   /* 1 open long · 3 open short */
        type: 5,                          /* 5 = market */
        vol: Number(qty),
        openType: 2                       /* 2 = cross margin */
      };
      return this.req(a, 'POST', '/api/v1/contract/private/order/submit', body).then(function (data) {
        return { orderId: (data && (data.orderId || data.externalOid)) || '' };
      });
    },
    close: function (a, mkt, ptype, vol, extra, info) {
      var body = {
        symbol: mkt,
        side: ptype === 'buy' ? 2 : 4,  /* 2 close long · 4 close short */
        type: 5, vol: Number(vol), openType: 2
      };
      if (extra) body.positionId = extra;
      return this.req(a, 'POST', '/api/v1/contract/private/order/submit', body).then(function (data) {
        return { orderId: (data && (data.orderId || data.externalOid)) || '' };
      });
    },
    ticker: function (mkt) {
      return this.pub('/api/v1/contract/ticker', { symbol: mkt }).then(function (t) {
        return parseFloat(t && t.lastPrice) || 0;
      });
    }
  };

  C.exchanges = { bybit: bybit, okx: okx, bitget: bitget, mexc: mexc };
  C.exchangeOrder = ['bybit', 'okx', 'bitget', 'mexc'];
  C.exHelpers = { floorToStep: floorToStep, roundToTick: roundToTick, usdtPerp: usdtPerp };
})();
