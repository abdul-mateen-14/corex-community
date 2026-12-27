/* =========================================================================
 * COREX — "Pip" (ai.js) — tiny rule-based assistant for every CoreX page.
 * One IIFE, no dependencies, no eval. Zero network of its own BY DEFAULT:
 * the only requests it can trigger are, on chart pages, CoreX's own
 * api/news.php (via COREX.fetchJSON when present) and only when you
 * explicitly ask for an analysis or the calendar. Everything else is
 * computed locally from the DOM and CoreX state. Deterministic: page
 * summaries, a small CoreX knowledge base, and an honest scrape of the
 * on-page Smart Trend Finder (#side-trend) + Forex Factory calendar.
 * Never invents numbers.
 * ONE deliberate exception, strictly opt-in: the "Messages" mode. When you
 * open it, Pip lazily loads assets/js/os-messages.js (a separate ES module,
 * nothing runs until then) which talks to YOUR OS messenger account at
 * os-cloudflare.pages.dev with your own osk_ API key — end-to-end
 * encrypted, transcripts mirrored on-device. Close the mode and Pip goes
 * back to silence. See privacy.html section 6 for the exact data flows.
 * Storage: sessionStorage 'cx-pip-hello-1' (greeting per session) and
 * localStorage 'cx-pip-min' (closed via x) + 'cx-pip-pos' (dragged launcher
 * position, {x,y} viewport px) — nothing else. Conversation stays in memory
 * (last ~50). All UI classes are prefixed cx-pip- (Messages uses cx-os-).
 * The launcher is draggable (pointer events, works with mouse + touch, drag
 * threshold 6px so a plain tap still opens); the panel and the minimized
 * tip anchor themselves to the launcher wherever it sits. On chart pages
 * the launcher and its "tap to chat" tip fade to a barely-there GHOST
 * (15% opacity — a sharp eye can still spot it, so its location is never
 * lost) after 5s without interaction, and come straight back on hover or
 * touch — the ghosted launcher keeps receiving pointer events precisely
 * so that hover-wake works; the open panel never fades.
 * Released calendar
 * events are never listed — the calendar section is strictly upcoming, with
 * Today/Tmrw/weekday tags so nothing can read like old news; a Latest-news
 * section carries fresh non-calendar headlines from CoreX's news proxy.
 * ========================================================================= */
(function () {
  'use strict';

  if (window.__cxPipLoaded) return;
  window.__cxPipLoaded = true;

  var REDUCED = false;
  try { REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  function normPath() {
    var p = location.pathname || '/';
    try { p = decodeURIComponent(p); } catch (e) {}
    var i = p.lastIndexOf('/htdocs/');
    if (i > -1) p = p.slice(i + 7);
    else { i = p.lastIndexOf('/public/'); if (i > -1) p = p.slice(i + 6); }
    if (p.length > 1) p = p.replace(/\/index\.html$/i, '/');
    if (p.charAt(0) !== '/') p = '/' + p;
    return p.toLowerCase();
  }
  function canon(p) { return (p !== '/' && p.charAt(p.length - 1) === '/') ? p.slice(0, -1) : p; }

  var PATH = normPath();
  var PATHC = canon(PATH);
  var IS_CHART = /^\/(light|dark)\/chart(\/|$)/.test(PATHC);
  var IS_EMBED = /embed\.html$/.test(PATHC);
  var HAS_COREX = false;
  try { HAS_COREX = IS_CHART && !!window.COREX && !!window.COREX.state; } catch (e) {}

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) { localStorage.removeItem(k); return null; }
      localStorage.setItem(k, String(v)); return String(v);
    } catch (e) { return null; }
  }
  function sess(k, v) {
    try {
      if (v === undefined) return sessionStorage.getItem(k);
      if (v === null) { sessionStorage.removeItem(k); return null; }
      sessionStorage.setItem(k, String(v)); return String(v);
    } catch (e) { return null; }
  }
  function isToday(d) {
    var n = new Date();
    return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  }
  function fmtTime(d) {
    try { return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
    catch (e) { return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  }
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }
  /* day-aware stamp — a bare "06:30 PM" can read as this morning's released
   * news when it is actually tomorrow's event; the tag kills that ambiguity */
  function dayTag(d) {
    var n = new Date();
    if (sameDay(d, n)) return 'Today';
    if (sameDay(d, new Date(n.getTime() + 86400000))) return 'Tmrw';
    return DAYS[d.getDay()];
  }
  function fmtWhen(d) { return dayTag(d) + ' ' + fmtTime(d); }

  /* mascot — a tiny candlestick buddy; ink follows each theme's vars */
  function mascot(w, h) {
    return '<svg viewBox="0 0 24 30" width="' + w + '" height="' + h + '" aria-hidden="true" focusable="false">' +
      '<circle class="cx-pip-g" cx="12" cy="3.3" r="2"/>' +
      '<line class="cx-pip-w" x1="12" y1="4.6" x2="12" y2="8.6"/>' +
      '<rect class="cx-pip-b" x="4.5" y="8.6" width="15" height="18" rx="5.2"/>' +
      '<circle class="cx-pip-f" cx="9.5" cy="15.4" r="1.45"/>' +
      '<circle class="cx-pip-f" cx="14.5" cy="15.4" r="1.45"/>' +
      '<path class="cx-pip-s" d="M9.3 19.1 Q12 21.5 14.7 19.1"/></svg>';
  }

  /* ------------------------------------------------------------------ */
  /*  Page index — hand-written, accurate                                */
  /* ------------------------------------------------------------------ */
  var PAGE_INDEX = [
    { k: '/', h: 'CoreX — your market terminal', s: 'CoreX is a free, one-person market terminal: live charts for crypto, forex, commodities, indices and stocks, plus a screener, a heatmap, order-flow tools and a trend finder — no ads, no paywalls, no tracking. This page carries the live markets strip, the full feature list, the OS encrypted-messaging integration, the Live Action Charts sharing story and a straight-talking FAQ.',
      p: [['See the features', '/#features'], ['See Live Action Charts', '/#live-action'], ['Open the screener', '/screener/']] },
    { k: '/chart', h: 'The terminal — one chart, two themes', s: 'The CoreX terminal is one chart with a light/dark toggle in the top bar: hollow or filled candles and line views, the full indicator and drawing toolkit, the Smart Trend Finder sidebar, a Forex Factory news tab, alerts, watchlist, paper trading and bar replay. Your colors follow the theme — nothing turns invisible when you switch.',
      p: [['Read the trend now', 'act:analyze'], ['Try bar replay', '/blog/bar-replay-practice-history/'], ['Scan the markets', '/screener/']] },
    { k: '/chart/crypto', h: 'Crypto room', s: 'The crypto room: a symbol grid of every Binance spot pair with live prices and 24h change. Tap a row and the full chart takes over; star pairs to pin them to your watchlist rail.',
      p: [['Open the main chart', '#'], ['Scan crypto in the screener', '/screener/'], ['See the heatmap', '/heatmap/']] },
    { k: '/chart/forex', h: 'Forex room', s: 'The forex room: a live grid of the currency pairs OANDA supports — majors, crosses and exotics. Pick a pair to open the chart, or star it for the watchlist rail.',
      p: [['Open the main chart', '#'], ['Scan forex in the screener', '/screener/'], ['See the heatmap', '/heatmap/']] },
    { k: '/chart/commodities', h: 'Commodities room', s: 'The commodities room: gold, silver, oil, gas and agriculture CFDs on one live grid. Tap a symbol for the full chart with trend finder and flow tools.',
      p: [['Open the main chart', '#'], ['Scan commodities in the screener', '/screener/'], ['See the heatmap', '/heatmap/']] },
    { k: '/chart/stocks', h: 'Stocks & indices room', s: 'The stocks room: index CFDs and share CFDs on one live grid, fed through OANDA with a Yahoo fallback. Tap through to the full chart whenever a row looks interesting.',
      p: [['Open the main chart', '#'], ['Scan stocks in the screener', '/screener/'], ['See the heatmap', '/heatmap/']] },
    { k: '/screener', h: 'The screener', s: 'The screener scans every CoreX market in one pass — crypto, perpetuals, forex, commodities, indices and shares — with sortable columns, quick filters and funding rates for perps. The fastest way to find what is moving right now.',
      p: [['Open the heatmap', '/heatmap/'], ['Screener guide', '/blog/trading-screener-find-markets/']] },
    { k: '/heatmap', h: 'The heatmap', s: 'A live 24h treemap of the whole market on one map: tile size tracks size, color tracks the 24h change, across crypto, forex, commodities and stocks. Hover for numbers, click through to a chart.',
      p: [['Open the screener', '/screener/'], ['Trend guide', '/blog/multi-timeframe-trend-finder/']] },
    { k: '/app', h: 'CoreX for Android', s: 'The full terminal as an Android app — v1.3.7: home-screen widgets, always-on background alerts (Firebase push), app lock, an auto update checker and multi-source live prices. The APK sideloads in four taps, and the page answers the usual sideloading worries.',
      p: [['Meet the beta', '/app/beta'], ['Not on Android?', '/#features']] },
    { k: '/app/beta', h: 'CoreX Beta for Android', s: 'CoreX Beta is the mobile sibling: candlestick, line and area charts, the full indicator stack, a live order book and trade tape, candle-close alerts, and it works offline and auto-recovers. Your data never leaves the device.',
      p: [['Stable app instead', '/app']] },
    { k: '/blog', h: 'Market notes & trading guides', s: 'The CoreX blog: short, practical write-ups on order flow, footprint reading, multi-timeframe trend work, position sizing and analysis routines — every technique runs on tools already built into the terminal.',
      p: [['First day with CoreX', '/blog/first-day-with-corex/'], ['Read order flow', '/blog/reading-order-flow/'], ['Position sizing', '/blog/position-sizing-risk/']] },
    { k: '/docs/security.html', h: 'Security & your data', s: 'How CoreX handles your data: no accounts, no tracking, no telemetry. API keys stay in your browser and cross the server only as stateless proxies; storage locations and the trade bridge are documented item by item.',
      p: [['Read the policy', '/privacy.html'], ['Audit the code', '/transparency.html']] },
    { k: '/docs/trading-guide.html', h: 'Trading tutorial', s: 'The hands-on tutorial: connecting MT5 accounts (Exness, Vantage, OANDA…), account permissions and why orders get rejected, sizing by risk instead of lots, and seeing your trades drawn on the chart.',
      p: [['Security doc', '/docs/security.html'], ['Practise first', '/blog/bar-replay-practice-history/']] },
    { k: '/privacy.html', h: 'Privacy policy', s: 'The short version: CoreX has no accounts, no tracking and no telemetry. Your trading data and keys live in your browser. This page explains exactly what is stored, where, and why — in plain words.',
      p: [['What leaves the device?', '/docs/security.html'], ['Audit the code', '/transparency.html']] },
    { k: '/terms.html', h: 'Terms of service', s: 'The ground rules in plain language: nothing on CoreX — charts, ratings, news or any output — is financial advice; you alone decide what to trade; data can lag or break; and liability is limited to the maximum the law allows.',
      p: [['Privacy policy', '/privacy.html']] },
    { k: '/donate.html', h: 'Support CoreX', s: 'Donations keep the data feeds, hosting and development alive: Binance UID 738889588, on-chain USDT/USDC wallets with QR codes, or nsave. The page itself collects nothing — giving is voluntary and unlocks nothing.',
      p: [['Transparency', '/transparency.html']] },
    { k: '/transparency.html', h: 'Gated transparency', s: 'Do not trust the words — audit the code. Anyone can review the full CoreX source under an identity-verified MOU with a publication duty: find a leak and it is yours to publish; find nothing and the clean review costs $100. Both outcomes get published.',
      p: [['Security doc', '/docs/security.html']] },
    { k: '/widgets', h: 'Widget catalog', s: 'The embeddable widgets catalog — live prices tiles and chart embeds you can drop into any site. This page is on its way; the chart\u2019s Share dialog already builds embed codes today.',
      p: [['Embed a chart now', '/chart'], ['See the landing', '/']] },
    { k: '/403.html', h: 'Access denied', s: 'The server\u2019s security check or a permission rule stopped this request — usually a stale cookie that a refresh or clearing site data fixes. The page explains it and hands you ways back.',
      p: [['Back to safety', '/'], ['Open the terminal', '/chart']] },
    { k: '/404.html', h: 'This chart does not exist', s: 'You followed a dead link or mistyped a path — this chart was never drawn. The page offers the ways back: the terminal, the screener or the blog.',
      p: [['Open the terminal', '/chart'], ['Back to the blog', '/blog/']] }
  ];

  function stripSuffix(t) { return (t || '').replace(/\s*[|\u2014\u2013-]\s*CoreX(\s*Blog)?\s*$/i, '').trim(); }

  function pageIndexFor(p) {
    var pc = canon(p), i, e;
    for (i = 0; i < PAGE_INDEX.length; i++) { if (canon(PAGE_INDEX[i].k) === pc) return PAGE_INDEX[i]; }
    if (/^\/blog\/.+/.test(pc)) {
      var t = stripSuffix(document.title);
      return { h: t || 'Blog guide', s: t + ' — a guide from the CoreX blog: short, practical, and every technique runs on tools already in the terminal.', p: [['All guides', '/blog/']] };
    }
    var best = null, blen = 0;
    for (i = 0; i < PAGE_INDEX.length; i++) {
      var k = canon(PAGE_INDEX[i].k);
      if (k !== '/' && (pc === k || pc.indexOf(k + '/') === 0) && k.length > blen) { best = PAGE_INDEX[i]; blen = k.length; }
    }
    if (best) return best;
    var t2 = stripSuffix(document.title) || 'This page';
    return { h: t2, s: t2 + ' — a page on the official CoreX site. Ask me what CoreX is, whether it is private, or where the guides live.', p: [['What is CoreX?', 'kb:corex'], ['All guides', '/blog/']] };
  }

  /* ------------------------------------------------------------------ */
  /*  Knowledge base — grounded intents                                  */
  /* ------------------------------------------------------------------ */
  var KB = [
    { id: 'corex', k: ['what is corex', 'about corex', 'what is core x', 'whats corex', 'what corex does', 'tell me about corex', 'corex'],
      a: 'CoreX is a one-person market terminal: live charts for crypto, forex, commodities, indices and stocks, plus a screener, a heatmap, order-flow tools, alerts, paper trading and a trend finder — free, no ads, no paywalls, no tracking.',
      c: [['Take the tour', '/#features'], ['Who built it?', 'kb:who']] },
    { id: 'free', k: ['free', 'cost', 'paywall', 'subscription', 'pricing', 'is it paid', 'do i have to pay', 'price of corex', 'charge'],
      a: 'Everything on CoreX is free — no ads, no paywalls, no accounts. The data feeds and hosting are paid out of one person\u2019s pocket; donations are what keep it that way.',
      c: [['Donate page', '/donate.html']] },
    { id: 'privacy', k: ['privacy', 'private', 'tracking', 'telemetry', 'track me', 'spy', 'my data', 'data collect', 'gdpr', 'cookies'],
      a: 'CoreX has no accounts, no tracking, no telemetry. Your settings, alerts and API keys live in your browser only. And I run entirely inside this tab — my only network calls, on chart pages, are CoreX\u2019s own data endpoints, and only when you ask. The one opt-in exception is Messages: open it and I load a module that speaks to your own OS account, end-to-end encrypted.',
      c: [['Read the policy', '/privacy.html'], ['Open Messages', 'act:os']] },
    { id: 'os', k: ['os', 'messages', 'message', 'messenger', 'messaging', 'text someone', 'chat with', 'send a message', 'dm', 'open messages', 'os messages'],
      a: 'Messages connects Pip to your OS messenger account — end-to-end encrypted 1:1 chats and groups, sealed on this device.',
      c: [['Open Messages', 'act:os']] },
    { id: 'sources', k: ['data source', 'where does the data', 'where do prices', 'which exchange', 'which broker', 'feeds come', 'where prices come', 'data from'],
      a: 'Gold and forex stream from OANDA, crypto from Binance (spot pairs use spot, .P pairs use perpetuals), stocks and indices from Yahoo, and the economic calendar is Forex Factory\u2019s weekly feed — all arriving through CoreX\u2019s own proxies.' },
    { id: 'theme', k: ['light edition', 'dark edition', 'light or dark', 'light vs dark', 'difference between the editions', 'two editions', 'which edition', 'editions', 'light theme', 'dark theme', 'switch theme', 'theme toggle', 'change theme', 'dark mode', 'light mode'],
      a: 'One terminal, two themes: hit the sun/moon button in the top bar (or any chart page) and the whole chrome cross-fades between the classic paper look and the moto canvas — even the favicon follows. Your drawings and labels re-ink automatically so nothing turns invisible; candle colors keep each theme\u2019s own defaults unless you customized them.',
      c: [['Open the terminal', '/chart']] },
    { id: 'symbols', k: ['add symbol', 'add instrument', 'add pair', 'add coin', 'add market', 'custom symbol', 'instrument list', 'symbol list', 'watchlist', 'watch list', 'star a symbol'],
      a: 'Open the symbol picker in the top bar and press Add — any OANDA, Binance or Yahoo instrument can join, up to 24. Star the ones you follow and your watchlist follows you across every market page.',
      c: [['First-day guide', '/blog/first-day-with-corex/']] },
    { id: 'alerts', k: ['alert', 'notification', 'notify', 'alarm', 'ping me', 'price alert'],
      a: 'Alerts watch price crosses, 24h moves and perp funding. They are stored in your browser, checked on every quote tick, and fire a loud alarm with a toast plus an optional browser notification — one-shot or repeating.',
      c: [['Alert guide', '/blog/alerts-without-screen-burn/']] },
    { id: 'paper', k: ['paper', 'demo', 'practice account', 'simulated', 'backtest', 'backtesting'],
      a: 'The paper panel runs simulated market orders on live prices — balance, margin, liquidation, the works. Paired with bar replay it becomes a backtester: orders fill at each replayed candle and P&L advances bar by bar. All in localStorage, no backend.',
      c: [['Try it on the chart', '/chart']] },
    { id: 'flow', k: ['order flow', 'footprint', 'depth', 'imbalance', 'delta', 'volume profile', 'liquidity'],
      a: 'The flow tools turn raw trades into a footprint: per-price delta, imbalances, exhaustion, stacked profiles. It is the deep-dive layer under the chart.',
      c: [['Read the guide', '/blog/reading-order-flow/']] },
    { id: 'replay', k: ['replay', 'rewind', 'practice history', 'bar by bar'],
      a: 'Bar replay rewinds the chart to any candle and plays history forward one bar at a time — arrows step, Esc exits. Combined with paper orders you can practise like it is live, without the risk.',
      c: [['Replay guide', '/blog/bar-replay-practice-history/']] },
    { id: 'multichart', k: ['multi chart', 'multi-chart', 'multichart', 'multiple charts', 'several charts', 'grid layout', 'two charts', '4 charts', '6 charts', 'layout'],
      a: 'Multi-chart goes up to a 6-grid: each pane gets its own instrument and timeframe, and pane one stays fully interactive. Open it from the Multi button in the top bar.',
      c: [['Multi-chart guide', '/blog/analyze-multiple-charts/']] },
    { id: 'trendfinder', k: ['trend finder', 'smart trend', 'trend panel', 'trend rating', 'trend gauge', 'side trend', 'trend'],
      a: 'The Smart Trend Finder scores EMA20/50, RSI(14) and MACD on every timeframe and averages them into one gauge. It is the sidebar on the right of the chart — tap any row to jump to that timeframe; it refreshes every 90 seconds.',
      c: [['How it works', '/blog/multi-timeframe-trend-finder/'], ['Read it live', 'act:analyze']] },
    { id: 'screener', k: ['screener', 'screen markets', 'scan', 'scanner', 'find markets', 'which coin', 'which pair'],
      a: 'The screener scans every CoreX market in one pass — crypto, perpetuals, forex, commodities, indices and shares — with sortable columns, quick filters and funding rates for perps.',
      c: [['Open the screener', '/screener/']] },
    { id: 'heatmap', k: ['heatmap', 'heat map', 'treemap', 'market map'],
      a: 'The heatmap is a live 24h treemap of the whole market — tile size tracks size, color tracks the 24h change, across crypto, forex, commodities and stocks.',
      c: [['Open the heatmap', '/heatmap/']] },
    { id: 'app', k: ['android', 'apk', 'sideload', 'install the app', 'mobile app', 'phone', 'v1.2'],
      a: 'CoreX for Android is the full terminal as an app — v1.3.7: home-screen widgets, background alerts (push via Firebase), app lock, offline-friendly charts and an auto update checker. The APK sideloads in four taps straight from the app page.',
      c: [['Get the APK', '/app']] },
    { id: 'beta', k: ['beta'],
      a: 'CoreX Beta is the mobile sibling: candlestick, line and area charts, the full indicator stack, a live order book and trade tape, candle-close alerts, and it works offline and auto-recovers — built for thumbs, not desks.',
      c: [['See the beta', '/app/beta']] },
    { id: 'transparency', k: ['transparency', 'audit', 'mou', 'source code', 'open source', 'review the code', 'gate', 'verify', 'prove', 'trust'],
      a: 'Trust is verifiable here: anyone can audit the full CoreX source under a signed MOU — verified identity, a publication duty, and a $100 clause if the review comes back clean. Both outcomes get published.',
      c: [['The gate, explained', '/transparency.html']] },
    { id: 'donate', k: ['donate', 'donation', 'support corex', 'sponsor', 'tip jar'],
      a: 'Donations pay for market-data feeds, hosting and development time. Binance UID 738889588, on-chain USDT/USDC wallets with QR codes, or nsave — the page itself collects nothing.',
      c: [['Donate page', '/donate.html']] },
    { id: 'widgets', k: ['widget', 'embed', 'iframe', 'put corex on', 'my site', 'my website', 'embed code'],
      a: 'Every chart embeds: the chart\u2019s Share dialog builds an embed.html URL and a live prices widget for your own site. A proper widget catalog is coming to /widgets.',
      c: [['Widget catalog', '/widgets/']] },
    { id: 'blog', k: ['blog', 'guide', 'tutorial', 'article', 'read', 'learn', 'education'],
      a: 'The blog is a shelf of short, practical guides — order flow, multi-timeframe trend work, position sizing, bar replay, indicator hygiene — every technique runs on tools already in the terminal.',
      c: [['All guides', '/blog/']] },
    { id: 'security', k: ['security', 'api key', 'my keys', 'keys stored', 'is my key', 'key safe', 'secure'],
      a: 'Security & Your Data documents it plainly: no accounts, no server-side storage of your stuff; API keys stay in your browser and cross the server only as stateless proxies; the trade bridge is documented too.',
      c: [['Security doc', '/docs/security.html']] },
    { id: 'tradingguide', k: ['connect broker', 'mt5', 'exness', 'vantage', 'oanda account', 'connect account', 'broker account', 'trading tutorial', 'how do i trade', 'real account'],
      a: 'The trading tutorial covers it: connecting MT5 accounts (Exness, Vantage, OANDA…), account permissions and why orders get rejected, sizing by risk instead of lots, and your trades drawn on the chart.',
      c: [['Trading tutorial', '/docs/trading-guide.html']] },
    { id: 'shortcuts', k: ['shortcut', 'keyboard', 'hotkey', 'key press', 'type a timeframe', 'keybind'],
      a: 'On the charts: type a timeframe to switch — 15m, 1h, 1d, or d/w/h alone. Press / on a category page to search symbols, Esc cancels a drawing or exits replay, Delete removes a selected drawing, and the arrow keys step bar replay.' },
    { id: 'delayed', k: ['delayed', 'delay', 'stale', 'no data', 'not updating', 'frozen', 'outage', 'feed down', 'missing data', 'blank chart', 'wrong price'],
      a: 'Quotes ride OANDA (gold, forex), Binance (crypto) and Yahoo (stocks, indices). When a feed stumbles, CoreX holds the last real bars and keeps probing — it never invents prices. The trend panel and news tab mark degraded states honestly too.' },
    { id: 'who', k: ['who built', 'who made', 'who created', 'who is behind', 'author', 'developer', 'mateen', 'creator', 'who owns'],
      a: 'CoreX is built and run by one person: Abdul Mateen. He only posts on Binance Square (Abdul_Mateen), X (@Abdul_MateenXAU) and Instagram (Abdul_Mateen.XAU) — anything else is not him.',
      c: [['Official channels', '/#official']] },
    { id: 'bug', k: ['bug', 'report', 'broken', 'not working', 'contact', 'feedback', 'complaint', 'suggestion'],
      a: 'Found something off? Message Abdul Mateen on his verified channels — Binance Square (Abdul_Mateen) or X (@Abdul_MateenXAU). A screenshot and the page URL make fixes much faster.',
      c: [['Message on X', 'https://x.com/Abdul_MateenXAU']] },
    { id: 'ai', k: ['are you ai', 'are you an ai', 'are you a bot', 'are you a robot', 'are you chatgpt', 'are you human', 'are you real', 'chatgpt', 'what are you', 'who are you'],
      a: 'I\u2019m Pip — a tiny rule-based helper baked into the site. Everything I say is computed in your browser and nothing is sent anywhere. No large language model in here, just honest little rules.' },
    { id: 'price', k: ['price of', 'current price', 'how much is', 'what is the price', 'bitcoin price', 'btc price', 'gold price', 'eth price', 'price now', 'quote for'], a: null },
    { id: 'funding', k: ['funding rate', 'funding', 'perp', 'perpetual'],
      a: 'Perp funding is built in: the screener carries funding rates for every perpetual, and alerts can watch funding directly. The chart\u2019s futures pairs (.P) price the perpetual, not spot.' },
    { id: 'draw', k: ['draw', 'drawing', 'trendline', 'trend line', 'fib', 'fibonacci', 'rectangle', 'pitchfork', 'measure tool', 'ruler', 'position box'],
      a: 'The toolkit covers trendlines, rays, channels, horizontal and vertical lines, Fibonacci retracements, rectangles, ellipses, pitchforks, freehand paths, text and long/short position boxes. Drawings persist per symbol; Delete clears a selected one.' },
    { id: 'indicators', k: ['indicator', 'rsi', 'macd', 'ema', 'bollinger', 'study', 'custom indicator', 'moving average'],
      a: 'The full stack ships in-terminal — moving averages, RSI, MACD, bands and friends — plus a no-code custom indicator editor where the math is the code.',
      c: [['Custom indicators guide', '/blog/custom-indicators-without-coding/']] },
    { id: 'snapshot', k: ['snapshot', 'screenshot', 'export image', 'share chart', 'png'],
      a: 'The camera button exports a polished PNG snapshot styled exactly like your chart, and the Share dialog generates embed links. No account, no upload — the image is built in your browser.' },
    { id: 'trade', k: ['trade from the chart', 'place order', 'buy button', 'sell button', 'live trading', 'real trading', 'order panel'],
      a: 'With an MT5 account connected from the terminal, orders go straight from the chart panel — market orders with SL/TP. The tutorial strongly suggests demo-practising first, and sizing by risk, not lots.',
      c: [['Tutorial', '/docs/trading-guide.html']] },
    { id: 'markets', k: ['which markets', 'what markets', 'markets covered', 'assets covered', 'what can i chart', 'what to trade'],
      a: 'Five families out of the box: crypto (spot and perpetuals), forex, metals, energy, and stocks & indices — and you can add any OANDA, Binance or Yahoo symbol by hand, up to 24.' },
    { id: 'features', k: ['features', 'what can corex do', 'what does corex offer', 'capabilities', 'tools included', 'what do you have'],
      a: 'Charts with a full indicator and drawing toolkit, multi-chart grids, order flow and footprint, bar replay, paper trading and backtesting, alerts and watchlists, the Smart Trend Finder, a screener, a heatmap, news, embeds and snapshots — plus an Android app.',
      c: [['Feature tour', '/#features']] },
    { id: 'hello', k: ['hi', 'hello', 'hey', 'hiya', 'yo', 'good morning', 'good afternoon', 'good evening', 'hola'],
      a: 'Hey! I\u2019m Pip, resident candlestick. Ask me about CoreX, its tools, the page you\u2019re on — or, on any chart, the trend.',
      c: [['Summarize this page', 'act:summarize']] },
    { id: 'thanks', k: ['thank', 'thanks', 'thx', 'appreciated', 'great job', 'nice work'],
      a: 'Anytime. I\u2019m a candlestick, but I\u2019m your candlestick.' },
    { id: 'news', k: ['calendar', 'economic calendar', 'news', 'nfp', 'cpi', 'fomc', 'event', 'what moves', 'events today', 'high impact'], a: null },
    { id: 'official', k: ['official', 'impersonat', 'fake', 'scam', 'legit', 'real site', 'copycat'],
      a: 'This is the only official CoreX website, and Abdul Mateen has exactly three official accounts — Binance Square (Abdul_Mateen), X (@Abdul_MateenXAU) and Instagram (Abdul_Mateen.XAU). Anything else, no matter how similar it looks, is not him.',
      c: [['Verification section', '/#official']] }
  ];

  var KBMAP = {};
  for (var _i = 0; _i < KB.length; _i++) KBMAP[KB[_i].id] = KB[_i];

  var ANA_RE = /analy|predict|outlook|forecast|trend|read the (chart|market)|what do you see/;

  function normInput(s) { return ' ' + String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim() + ' '; }

  function matchKB(t) {
    var best = null, bestScore = 0;
    for (var i = 0; i < KB.length; i++) {
      var sc = 0, kws = KB[i].k;
      for (var j = 0; j < kws.length; j++) {
        var kw = kws[j];
        if (kw.indexOf(' ') > -1) { if (t.indexOf(kw) > -1) sc += kw.length + 4; }
        else { try { if (new RegExp('\\b' + kw + '\\b').test(t)) sc += kw.length + (kw.length > 3 ? 2 : 0); } catch (e) {} }
      }
      if (sc > bestScore) { bestScore = sc; best = KB[i]; }
    }
    return bestScore >= 2 ? best : null;
  }

  function assetMatch(t) {
    if (/bitcoin|\bbtc\b/.test(t)) return 'BTCUSD';
    if (/ethereum|\beth\b/.test(t)) return 'ETHUSD';
    if (/\bgold\b|xau/.test(t)) return 'XAUUSD';
    if (/\boil\b|wti|crude/.test(t)) return 'CL1!';
    if (/\bsilver\b|xag/.test(t)) return 'XAGUSD';
    if (/eur\s*\/\s*usd|eurusd/.test(t)) return 'EURUSD';
    if (/gbp\s*\/\s*usd|gbpusd/.test(t)) return 'GBPUSD';
    if (/usd\s*\/\s*jpy|usdjpy/.test(t)) return 'USDJPY';
    return null;
  }

  function answerPrice(t) {
    var C = window.COREX, id = assetMatch(t);
    var cur = HAS_COREX && C.getSymbol ? C.getSymbol(C.state.symbolId) : null;
    if (HAS_COREX && id && cur && cur.id === id) {
      return { html: '<p>It\u2019s right in front of us — the ' + esc(cur.name || cur.id) + ' chart is live. Want the full read on it?</p>', chips: [['Analyze ' + cur.id, 'act:analyze']] };
    }
    var html = '<p>' + (id ? 'Live ' + id + ' prices live on the charts and the screener — I don\u2019t carry quotes on this page myself.' : 'Live prices live on the charts and the screener — I don\u2019t carry quotes on this page myself.') + '</p>';
    var chips = [];
    if (HAS_COREX && cur) chips.push(['Analyze ' + cur.id, 'act:analyze']);
    chips.push(['Open the chart', '/chart'], ['Scan the markets', '/screener/']);
    return { html: html, chips: chips };
  }

  function answerNews() {
    if (HAS_COREX) return { act: 'news' };
    return { html: '<p>The economic calendar lives in the chart sidebar\u2019s News tab — Forex Factory\u2019s weekly feed, filtered to your asset\u2019s currencies. Run an analysis on a chart and I\u2019ll also pull the latest Forex Factory headlines with it.</p>', chips: [['Open the chart', '/chart']] };
  }

  /* ------------------------------------------------------------------ */
  /*  Chart analysis — from the on-page DOM + CoreX's own calendar       */
  /* ------------------------------------------------------------------ */

  function scrapeTrend() {
    try {
      var root = document.getElementById('side-trend');
      if (!root) return null;
      var v = root.querySelector('.gauge-verdict');
      var rows = root.querySelectorAll('.tf-row[data-tf]');
      if (!v || !rows || !rows.length) return null;
      var out = { verdict: '', vcls: 'n', rows: [], any: false };
      out.verdict = (v.textContent || '').trim();
      var vc = (v.className || '').split(/\s+/).filter(function (x) { return x && x !== 'gauge-verdict'; });
      out.vcls = vc.length ? vc[vc.length - 1] : 'n';
      for (var i = 0; i < rows.length; i++) {
        var nm = rows[i].querySelector('.tfr-name'), rt = rows[i].querySelector('.tfr-rating');
        var label = nm ? (nm.textContent || '').trim() : '';
        var rating = rt ? (rt.textContent || '').trim() : '';
        var rc = rt ? (rt.className || '').split(/\s+/).filter(function (x) { return x && x !== 'tfr-rating'; }) : [];
        rc = rc.length ? rc[rc.length - 1] : 'na';
        if (label) out.rows.push({ tf: label, r: rating, cls: rc });
        if (rating && rating !== '\u2014' && rc !== 'na') out.any = true;
      }
      return (out.verdict || out.any) ? out : null;
    } catch (e) { return null; }
  }

  function verdictClass(cls) {
    if (cls === 'sb' || cls === 'b') return 'up';
    if (cls === 's' || cls === 'ss') return 'down';
    return 'n';
  }

  function biasLine(rows) {
    var pos = 0, neg = 0, tot = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r.r || r.r === '\u2014' || r.cls === 'na') continue;
      tot++;
      if (r.r.indexOf('Buy') > -1) pos++;
      else if (r.r.indexOf('Sell') > -1) neg++;
    }
    if (!tot) return null;
    if (pos > neg) return 'Bias: bullish — ' + pos + ' of ' + tot + ' timeframes in buy territory. Momentum favors buyers while price holds the higher-timeframe structure; a flip in the higher timeframes would weaken that read.';
    if (neg > pos) return 'Bias: bearish — ' + neg + ' of ' + tot + ' timeframes in sell territory. Sellers hold the wider board; buyers need the higher timeframes to turn before this read flips.';
    return 'Bias: split — the board disagrees (' + pos + ' buy vs ' + neg + ' sell of ' + tot + '), which usually means range conditions. Waiting for alignment beats guessing.';
  }

  function currenciesFor(id) {
    var s = String(id || '').toUpperCase();
    if (/^(XAU|XAG|WTI|NATGAS|XBR|XTI|GC|CL)/.test(s)) return ['USD'];
    if (/^(BTC|ETH|SOL|XRP)/.test(s)) return ['USD'];
    if (/^[A-Z]{6}$/.test(s)) {
      var base = s.slice(0, 3), q3 = s.slice(3);
      var real = ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD'];
      if (real.indexOf(base) > -1 && real.indexOf(q3) > -1) return [base, q3];
      return ['USD'];
    }
    return ['USD'];
  }

  function proxyJSON(file) {
    var C = window.COREX;
    var url = ((C && typeof C.apiBase === 'string') ? C.apiBase : '/chart/api/') + file; // root-relative fallback: news feeds are public and theme-independent
    var p = (C && typeof C.fetchJSON === 'function')
      ? C.fetchJSON(url, 20000)
      : fetch(url).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, json: j }; }); });
    return p.then(function (r) { return r && r.json; });
  }
  function fetchCalendar() {
    return proxyJSON('news.php').then(function (j) {
      if (!j || !j.ok || !Array.isArray(j.events)) throw new Error('feed unavailable');
      return j.events;
    });
  }
  /* latest NON-calendar headlines — served by CoreX's own news proxy
   * (Forex Factory's news page scraped server-side, same-origin) */
  function fetchNewsFlash() {
    return proxyJSON('news-flash.php').then(function (j) {
      if (!j || !j.ok || !Array.isArray(j.items)) throw new Error('news unavailable');
      return j.items;
    });
  }
  function newsSection(items) {
    var head = '<div class="cx-pip-lab">Latest news</div>';
    if (!items) return head + '<p>The headline feed isn\u2019t reachable right now — the calendar above is still live.</p>';
    if (!items.length) return '';
    var h = head, i;
    for (i = 0; i < items.length && i < 5; i++) {
      var it = items[i];
      var u = /^https?:\/\//i.test(String(it.u || '')) ? String(it.u) : '#'; // scheme allow-list: only http(s) ever reaches href
      var tip = esc(it.t || '') + (it.s ? ' \u2014 ' + esc(it.s) : '');
      h += '<div class="cx-pip-nw"><span class="cx-pip-nwa">' + esc(it.a || 'recent') + '</span>' +
        '<a class="cx-pip-nwt" href="' + esc(u) + '" target="_blank" rel="noopener nofollow" title="' + tip + '">' + esc(it.t || '') + '</a></div>';
    }
    return h;
  }

  /* strictly-upcoming picker: anything whose time has passed is dropped —
   * released calendar items never reach the panel */
  function pickEvents(events, curs) {
    var now = Date.now(), todays = [], next = [];
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (!ev) continue;
      var d = new Date(ev.date || '');
      if (isNaN(d.getTime())) continue;
      if (!ev.country || curs.indexOf(String(ev.country).toUpperCase()) === -1) continue;
      var imp = String(ev.impact || '');
      if (imp !== 'High' && imp !== 'Medium') continue;
      if (d.getTime() <= now) continue;
      if (isToday(d)) todays.push({ d: d, ev: ev }); else next.push({ d: d, ev: ev });
    }
    todays.sort(function (a, b) { return a.d - b.d; });
    next.sort(function (a, b) { return a.d - b.d; });
    return { todays: todays.slice(0, 6), next: next.slice(0, 3) };
  }

  function evLine(x) {
    var hi = String(x.ev.impact) === 'High';
    return '<div class="cx-pip-ev"><span class="cx-pip-evt">' + fmtWhen(x.d) + '</span>' +
      '<span class="cx-pip-evc">' + esc(x.ev.country) + '</span>' +
      '<span class="cx-pip-evi ' + (hi ? 'hi' : 'md') + '">' + (hi ? 'High' : 'Med') + '</span>' +
      '<span class="cx-pip-evn" title="' + esc(x.ev.title) + '">' + esc(x.ev.title) + '</span></div>';
  }

  function calSection(events, curs) {
    var head = '<div class="cx-pip-lab">Upcoming calendar</div>';
    if (!events) return head + '<p>The calendar feed isn\u2019t reachable right now — the chart\u2019s News tab will show it live when it\u2019s back. Everything above was computed locally.</p>';
    var pk = pickEvents(events, curs), h = head, i;
    if (!pk.todays.length && !pk.next.length) return head + '<p>No upcoming High/Medium events for ' + esc(curs.join(' + ')) + ' in the feed right now — already-released items are never listed.</p>';
    for (i = 0; i < pk.todays.length; i++) h += evLine(pk.todays[i]);
    if (pk.next.length) {
      h += '<div class="cx-pip-upnext">Up next</div>';
      for (i = 0; i < pk.next.length; i++) h += evLine(pk.next[i]);
    }
    return h;
  }

  function quoteLine(C, sym) {
    try {
      var q = C.state.quotes && C.state.quotes[sym.id];
      if (q && isFinite(q.price)) {
        var prec = isFinite(sym.precision) ? sym.precision : 2;
        var price = C.fmtPrice ? C.fmtPrice(q.price, prec) : q.price;
        var ch = isFinite(q.changePct) ? '<span class="cx-pip-chg ' + (q.changePct >= 0 ? 'up' : 'down') + '">' + (q.changePct > 0 ? '+' : '') + Number(q.changePct).toFixed(2) + '%</span>' : '';
        return '<p class="cx-pip-px"><b>' + price + '</b>' + ch + '</p>';
      }
      if (q && isFinite(q.changePct)) return '<p class="cx-pip-px">Live quote not in yet — but 24h change is <b>' + (q.changePct > 0 ? '+' : '') + Number(q.changePct).toFixed(2) + '%</b>.</p>';
      return '<p class="cx-pip-px">Live quote hasn\u2019t arrived yet — the top bar shows it the moment the feed connects.</p>';
    } catch (e) { return ''; }
  }

  function fallBackLine(C, sym) {
    try {
      var q = C.state.quotes && C.state.quotes[sym.id];
      if (q && isFinite(q.changePct)) return 'What I can honestly say right now: 24h change ' + (q.changePct > 0 ? '+' : '') + Number(q.changePct).toFixed(2) + '% — that\u2019s all, no invented numbers.';
    } catch (e) {}
    return 'What I can honestly say right now: not much yet — I never invent numbers I don\u2019t have.';
  }

  function analysisHTML(C, sym, trend, cal, news) {
    var h = '<div class="cx-pip-lab">Read</div>';
    h += '<p><b>' + esc(sym.id) + '</b>' + (sym.name ? ' · ' + esc(sym.name) : '') + '</p>';
    h += quoteLine(C, sym);
    h += '<div class="cx-pip-lab">Trend</div>';
    var bias = trend ? biasLine(trend.rows) : null;
    if (trend && (trend.verdict || trend.any)) {
      if (trend.verdict) h += '<p><span class="cx-pip-verd ' + verdictClass(trend.vcls) + '">' + esc(trend.verdict) + '</span> <span class="cx-pip-mut">overall, across all timeframes</span></p>';
      if (trend.rows.length) {
        h += '<div class="cx-pip-tfs">';
        for (var i = 0; i < trend.rows.length; i++) {
          var r = trend.rows[i], k = verdictClass(r.cls);
          if (r.cls === 'na' || !r.r || r.r === '\u2014') k = 'na';
          h += '<span class="cx-pip-tf ' + k + '">' + esc(r.tf) + ' ' + esc(r.r || '\u2014') + '</span>';
        }
        h += '</div>';
      }
      if (bias) h += '<p>' + esc(bias) + '</p>';
    } else {
      h += '<p>The Trend Finder panel is still crunching (or its feed is quiet) — give it a moment and hit Re-run.</p>';
      h += '<p>' + esc(fallBackLine(C, sym)) + '</p>';
    }
    h += calSection(cal, currenciesFor(sym.id));
    h += newsSection(news);
    h += '<div class="cx-pip-disc">Deterministic read from CoreX\u2019s own trend finder + calendar + news feed — not financial advice.</div>';
    return h;
  }

  function newsHTML(C, sym, cal, news) {
    var h = '<p><b>' + esc(sym.id) + '</b>' + (sym.name ? ' · ' + esc(sym.name) : '') + ' — what could move it next:</p>';
    h += calSection(cal, currenciesFor(sym.id));
    h += newsSection(news);
    h += '<div class="cx-pip-disc">Calendar + headlines straight from Forex Factory via CoreX\u2019s own proxy — upcoming events only, times in your timezone.</div>';
    return h;
  }

  function runAnalysis() {
    if (!HAS_COREX) return refuseOffChart();
    var C = window.COREX;
    var sym = C.getSymbol ? C.getSymbol(C.state.symbolId) : null;
    if (!sym) return refuseOffChart();
    showTyping();
    return Promise.all([
      fetchCalendar().catch(function () { return null; }),
      fetchNewsFlash().catch(function () { return null; })
    ]).then(function (res) {
      var trend = scrapeTrend(); /* scrape after the await — freshest DOM */
      hideTyping();
      addPip(analysisHTML(C, sym, trend, res[0], res[1]), [['Re-run', 'act:rerun'], ['What moves it today?', 'act:news']]);
    });
  }

  function runAssetNews() {
    if (!HAS_COREX) return refuseOffChart();
    var C = window.COREX;
    var sym = C.getSymbol ? C.getSymbol(C.state.symbolId) : null;
    if (!sym) return refuseOffChart();
    showTyping();
    return Promise.all([
      fetchCalendar().catch(function () { return null; }),
      fetchNewsFlash().catch(function () { return null; })
    ]).then(function (res) {
      hideTyping();
      addPip(newsHTML(C, sym, res[0], res[1]), [['Re-run', 'act:news'], ['Full trend read', 'act:rerun']]);
    });
  }

  /* ------------------------------------------------------------------ */
  /*  Replies                                                            */
  /* ------------------------------------------------------------------ */

  var GENERIC_CHIPS = [['What is CoreX?', 'kb:corex'], ['Show the features', 'kb:features'], ['Messages (OS)', 'act:os'], ['All guides', 'nav:/blog/']];

  function refuseOffChart() {
    addPip('<p>That read needs a live chart under me — open one and ask again, I\u2019ll scrape the Trend Finder honestly.</p>', [['Open the chart', 'nav:/chart'], ['What is CoreX?', 'kb:corex']]);
    return Promise.resolve();
  }

  function intentChips(it) {
    if (!it.c) return null;
    return it.c.map(function (c) { return [c[0], /^\/|^https?:/.test(c[1]) ? 'nav:' + c[1] : c[1]]; });
  }

  function answerIntent(it, t) {
    if (it.id === 'price') return answerPrice(t);
    if (it.id === 'news') return answerNews();
    if (it.id === 'os') return { act: 'os' };
    return { html: '<p>' + it.a + '</p>', chips: intentChips(it) };
  }

  function route(raw) {
    var t = normInput(raw);
    if (!t) return Promise.resolve();
    if (HAS_COREX && ANA_RE.test(t) && t.indexOf('finder') === -1) return runAnalysis();
    var it = matchKB(t);
    if (it) {
      var res = answerIntent(it, t);
      if (res && res.act === 'news') return runAssetNews();
      if (res && res.act === 'os') return enterOs();
      addPip(res.html, res.chips);
      return Promise.resolve();
    }
    if (ANA_RE.test(t) && !HAS_COREX) return refuseOffChart();
    addPip('<p>That\u2019s outside my little brain — I only know CoreX. Try one of these:</p>', GENERIC_CHIPS);
    return Promise.resolve();
  }

  /* ------------------------------------------------------------------ */
  /*  Messages mode — the one opt-in door to the OS messenger            */
  /* ------------------------------------------------------------------ */
  function enterOs() {
    if (osLoading) return Promise.resolve();
    showTyping();
    osLoading = true;
    return import('/assets/js/os-messages.js?v=20261220a').then(function (mod) {
      osMod = mod;
      osLoading = false;
      hideTyping();
      S.os = true;
      mod.mount({
        panel: panel,
        msgs: msgs,
        chipsEl: chipsEl,
        inrow: inrow,
        setDot: function (on) { if (laun) laun.classList.toggle('cx-pip-has-dot', !!on); },
        isPanelOpen: function () { return S.open; },
        onClosed: function () {
          S.os = false;
          renderChips();
          if (sess('cx-pip-hello-1') === null && laun) laun.classList.add('cx-pip-has-dot');
        }
      });
    }).catch(function () {
      osLoading = false;
      hideTyping();
      S.os = false;
      addPip('<p>Messages could not load just now — I need one fetch to os-cloudflare.pages.dev and it did not answer. Check the connection and try again.</p>', [['Try again', 'act:os'], ['What is Messages?', 'kb:os']]);
    });
  }

  /* ------------------------------------------------------------------ */
  /*  UI                                                                 */
  /* ------------------------------------------------------------------ */

  var STYLE = '.cx-pip-panel,.cx-pip-launcher,.cx-pip-tip{box-sizing:border-box;--px-t:var(--text,#e8ebf0);--px-m:var(--muted,var(--text-2,#9aa3b2));--px-b:var(--border,rgba(255,255,255,.09));--px-c:var(--chip,rgba(255,255,255,.05));--px-g:var(--gold,#f0b90b);--px-u:var(--up,#2ecc71);--px-d:var(--down,#ff5d5d);font-family:var(--font,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif)}[hidden]{display:none!important}' +
  '.cx-pip-launcher{position:fixed;right:18px;bottom:calc(18px + env(safe-area-inset-bottom,0px));width:46px;height:46px;border-radius:50%;z-index:2147483000;border:1px solid var(--px-b);background:var(--px-c);-webkit-backdrop-filter:blur(10px) saturate(1.3);backdrop-filter:blur(10px) saturate(1.3);display:flex;align-items:center;justify-content:center;cursor:grab;touch-action:none;-webkit-tap-highlight-color:transparent;padding:0;color:var(--px-t);box-shadow:0 12px 32px -14px rgba(0,0,0,.55);transition:transform .18s ease,border-color .18s ease,opacity .4s ease}' +
  '.cx-pip-launcher:hover{transform:translateY(-2px);border-color:var(--px-g)}.cx-pip-launcher:focus-visible{outline:2px solid var(--px-g);outline-offset:2px}' +
  '.cx-pip-launcher.cx-pip-drag{cursor:grabbing;transform:none;transition:none}.cx-pip-launcher.cx-pip-drag .cx-pip-bob{animation:none}' +
  '.cx-pip-launcher.cx-pip-fade,.cx-pip-tip.cx-pip-fade{opacity:.15}' +
  '.cx-pip-launcher svg{width:25px;height:31px;display:block}.cx-pip-bob{animation:cx-pip-bob 3s ease-in-out infinite}' +
  '@keyframes cx-pip-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-2.5px)}}' +
  '.cx-pip-dot{position:absolute;top:0;right:0;width:12px;height:12px;border-radius:50%;background:var(--px-g);border:2px solid var(--bg,#10131a);display:none;animation:cx-pip-pulse 2.2s ease-in-out infinite}' +
  '.cx-pip-has-dot .cx-pip-dot{display:block}@keyframes cx-pip-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.18)}}' +
  '.cx-pip-ink .cx-pip-b{fill:var(--px-t)}.cx-pip-ink .cx-pip-w{stroke:var(--px-t);stroke-width:1.6;stroke-linecap:round}.cx-pip-ink .cx-pip-g{fill:var(--px-g)}.cx-pip-ink .cx-pip-f{fill:var(--bg,#10131a)}.cx-pip-ink .cx-pip-s{stroke:var(--bg,#10131a);stroke-width:1.5;fill:none;stroke-linecap:round}' +
  '.cx-pip-tip{position:fixed;right:74px;bottom:calc(26px + env(safe-area-inset-bottom,0px));z-index:2147483000;background:var(--glass-bg,rgba(18,21,27,.92));border:1px solid var(--px-b);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);color:var(--px-t);font-size:12px;line-height:1.4;padding:8px 12px;border-radius:12px 12px 3px 12px;display:none;max-width:220px;box-shadow:0 12px 30px -16px rgba(0,0,0,.5);transition:opacity .4s ease}.cx-pip-tip.on{display:block}' +
  '.cx-pip-panel{position:fixed;right:18px;bottom:calc(74px + env(safe-area-inset-bottom,0px));width:350px;max-width:92vw;max-height:min(72vh,560px);z-index:2147483001;display:flex;flex-direction:column;border-radius:18px;border:1px solid var(--px-b);background-color:var(--glass-bg,rgba(18,21,27,.92));background-image:linear-gradient(0deg,var(--panel-2,var(--panel,rgba(22,26,34,.82))),var(--panel-2,var(--panel,rgba(22,26,34,.82))));-webkit-backdrop-filter:blur(14px) saturate(1.35);backdrop-filter:blur(14px) saturate(1.35);box-shadow:0 24px 64px -18px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.06);color:var(--px-t);overflow:hidden;font-size:13px;animation:cx-pip-in .22s ease}' +
  '@keyframes cx-pip-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}' +
  '.cx-pip-head{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--px-b);flex:0 0 auto}.cx-pip-head svg{width:20px;height:25px;flex:0 0 auto}.cx-pip-tt{min-width:0}.cx-pip-title{font-weight:700;font-size:14px;letter-spacing:.2px;line-height:1.2}.cx-pip-sub{font-size:10.5px;color:var(--px-m);line-height:1.3}.cx-pip-status{width:8px;height:8px;border-radius:50%;background:var(--px-g);margin-left:auto;flex:0 0 auto}' +
  '.cx-pip-x{background:none;border:0;color:var(--px-m);width:30px;height:30px;border-radius:9px;cursor:pointer;font-size:17px;line-height:1;flex:0 0 auto;padding:0}.cx-pip-x:hover{background:var(--px-c);color:var(--px-t)}' +
  '.cx-pip-msgs{flex:1 1 auto;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px;scrollbar-width:thin;scrollbar-color:var(--mid,rgba(255,255,255,.18)) transparent}.cx-pip-msgs::-webkit-scrollbar{width:6px}.cx-pip-msgs::-webkit-scrollbar-thumb{background:var(--mid,rgba(255,255,255,.16));border-radius:99px}' +
  '.cx-pip-row{display:flex;gap:8px;align-items:flex-end}.cx-pip-row.me{justify-content:flex-end}.cx-pip-ava{width:18px;height:22px;flex:0 0 auto;margin-bottom:2px}' +
  '.cx-pip-bub{max-width:84%;padding:9px 12px;border-radius:14px;border-bottom-left-radius:5px;background:var(--px-c);border:1px solid var(--px-b);line-height:1.55;font-size:12.5px;overflow-wrap:anywhere}.cx-pip-row.me .cx-pip-bub{border-bottom-left-radius:14px;border-bottom-right-radius:5px;background:var(--accent-soft,rgba(240,185,11,.13));border-color:transparent}' +
  '.cx-pip-bub p{margin:0 0 6px}.cx-pip-bub p:last-child{margin-bottom:0}.cx-pip-bub b{font-weight:700}.cx-pip-mut{color:var(--px-m);font-size:11.5px}' +
  '.cx-pip-tdots{display:inline-flex;gap:4px;padding:3px 2px}.cx-pip-tdots i{width:5px;height:5px;border-radius:50%;background:var(--px-m);animation:cx-pip-tb 1s ease-in-out infinite}.cx-pip-tdots i:nth-child(2){animation-delay:.15s}.cx-pip-tdots i:nth-child(3){animation-delay:.3s}' +
  '@keyframes cx-pip-tb{0%,100%{opacity:.35;transform:translateY(0)}50%{opacity:1;transform:translateY(-2px)}}' +
  '.cx-pip-chips{display:flex;gap:6px;overflow-x:auto;padding:9px 12px;border-top:1px solid var(--px-b);flex:0 0 auto;scrollbar-width:none}.cx-pip-chips::-webkit-scrollbar{display:none}' +
  '.cx-pip-chip,.cx-pip-mchip{flex:0 0 auto;border:1px solid var(--px-b);background:var(--px-c);color:var(--px-t);border-radius:999px;padding:6px 11px;font-size:11.5px;cursor:pointer;font-family:inherit;white-space:nowrap;min-height:28px;line-height:1.3;transition:border-color .15s ease,background .15s ease}' +
  '.cx-pip-chip:hover,.cx-pip-mchip:hover{border-color:var(--px-g)}.cx-pip-chip:focus-visible,.cx-pip-mchip:focus-visible{outline:2px solid var(--px-g);outline-offset:1px}.cx-pip-mchips{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}' +
  '.cx-pip-lab{font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--px-m);margin:9px 0 5px;font-weight:700}.cx-pip-lab:first-child{margin-top:0}' +
  '.cx-pip-px{font-size:13px}.cx-pip-chg{font-weight:700;margin-left:4px}.cx-pip-chg.up{color:var(--px-u)}.cx-pip-chg.down{color:var(--px-d)}' +
  '.cx-pip-verd{display:inline-block;padding:2px 10px;border-radius:999px;font-size:11px;font-weight:800;border:1px solid currentColor}.cx-pip-verd.up{color:var(--px-u)}.cx-pip-verd.down{color:var(--px-d)}.cx-pip-verd.n{color:var(--px-m)}' +
  '.cx-pip-tfs{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px}.cx-pip-tf{font-size:10.5px;padding:2px 7px;border-radius:7px;border:1px solid var(--px-b);color:var(--px-m);font-weight:600}.cx-pip-tf.up{color:var(--px-u)}.cx-pip-tf.down{color:var(--px-d)}' +
  '.cx-pip-ev{display:flex;gap:6px;align-items:baseline;font-size:11.5px;min-width:0}.cx-pip-evt{font-variant-numeric:tabular-nums;color:var(--px-m);flex:0 0 auto;white-space:nowrap}.cx-pip-evc{color:var(--px-t);font-weight:700;flex:0 0 auto}' +
  '.cx-pip-nw{display:flex;gap:7px;align-items:baseline;font-size:11.5px;min-width:0}.cx-pip-nwa{color:var(--px-m);flex:0 0 auto;font-variant-numeric:tabular-nums;font-size:10.5px}.cx-pip-nwt{color:var(--px-t);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-decoration:none}.cx-pip-nwt:hover{text-decoration:underline}' +
  '.cx-pip-evi{font-size:9px;padding:1px 5px;border-radius:5px;font-weight:700;border:1px solid currentColor;flex:0 0 auto}.cx-pip-evi.hi{color:var(--px-d)}.cx-pip-evi.md{color:var(--px-g)}' +
  '.cx-pip-evn{color:var(--px-t);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cx-pip-upnext{font-size:9.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--px-m);margin:7px 0 3px;font-weight:700;border-top:1px dashed var(--px-b);padding-top:7px}' +
  '.cx-pip-disc{margin-top:9px;padding-top:7px;border-top:1px dashed var(--px-b);font-size:10.5px;color:var(--px-m)}' +
  '.cx-pip-inrow{display:flex;gap:8px;padding:10px 12px;border-top:1px solid var(--px-b);flex:0 0 auto}' +
  '.cx-pip-in{flex:1;min-width:0;background:var(--px-c);border:1px solid var(--px-b);border-radius:12px;color:var(--px-t);padding:9px 12px;font:inherit;font-size:12.5px;outline:none;min-height:38px}.cx-pip-in:focus{border-color:var(--px-g)}.cx-pip-in::placeholder{color:var(--px-m)}' +
  '.cx-pip-send{width:38px;height:38px;flex:0 0 auto;border-radius:12px;border:1px solid var(--px-b);background:var(--px-g);color:#14161b;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}.cx-pip-send:hover{filter:brightness(1.08)}.cx-pip-send svg{width:16px;height:16px}' +
  '@media (max-width:480px){.cx-pip-launcher{right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px))}.cx-pip-tip{right:64px;bottom:calc(18px + env(safe-area-inset-bottom,0px))}.cx-pip-panel{right:8px;bottom:calc(66px + env(safe-area-inset-bottom,0px));max-width:min(94vw,350px)}}' +
  '@media (max-width:980px){.cx-pip-launcher.cx-pip-on-chart{bottom:calc(78px + env(safe-area-inset-bottom,0px))}.cx-pip-tip.cx-pip-on-chart{bottom:calc(88px + env(safe-area-inset-bottom,0px))}.cx-pip-panel.cx-pip-on-chart{bottom:calc(136px + env(safe-area-inset-bottom,0px))}}' +
  '@media (prefers-reduced-motion:reduce){.cx-pip-bob{animation:none}.cx-pip-dot{animation:none}.cx-pip-tdots i{animation:none;opacity:.7}.cx-pip-panel{animation:none}.cx-pip-launcher{transition:none}.cx-pip-tip{transition:none}}';

  var laun = null, tip = null, panel = null, msgs = null, chipsEl = null, input = null, inrow = null, typingRow = null;
  var osMod = null, osLoading = false;
  var S = { open: false, dragged: false, dragging: false, os: false };
  var dragPos = null; /* launcher position when dragged out of its corner */

  /* ---- draggable launcher: saved position + smart anchoring ------------- */
  function readPos() {
    var raw = store('cx-pip-pos');
    if (!raw) return null;
    try {
      var o = JSON.parse(raw);
      if (!o || !isFinite(o.x) || !isFinite(o.y)) return null;
      return { x: Math.round(o.x), y: Math.round(o.y) };
    } catch (e) { return null; }
  }
  function clampPos(p) {
    var vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
    var w = laun ? laun.offsetWidth : 46, h = laun ? laun.offsetHeight : 46;
    return {
      x: Math.min(Math.max(p.x, 8), Math.max(8, vw - w - 8)),
      y: Math.min(Math.max(p.y, 8), Math.max(8, vh - h - 8))
    };
  }
  function placeLauncher(p) {
    if (!laun) return;
    laun.style.left = p.x + 'px';
    laun.style.top = p.y + 'px';
    laun.style.right = 'auto';
    laun.style.bottom = 'auto';
  }
  function applySavedPos() {
    dragPos = readPos();
    if (dragPos) placeLauncher(clampPos(dragPos));
  }
  /* panel anchors to the launcher: centered above it when the launcher sits
   * in the lower half of the viewport, below it otherwise. Above-placement
   * pins the panel's BOTTOM (it grows upward, never over the launcher) and
   * the height is capped to the free space; clamped on-screen throughout. */
  function placePanel() {
    if (!panel || !dragPos || !laun || panel.hidden) return;
    var r = laun.getBoundingClientRect();
    var vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
    var gap = 10;
    var pw = panel.offsetWidth || 350;
    var left = Math.round(r.left + r.width / 2 - pw / 2);
    left = Math.min(Math.max(left, 8), Math.max(8, vw - pw - 8));
    var spaceAbove = r.top - gap - 8, spaceBelow = vh - r.bottom - gap - 8;
    var above = r.top + r.height / 2 > vh / 2;
    if (above && spaceAbove < 240 && spaceBelow >= spaceAbove) above = false;
    if (!above && spaceBelow < 240 && spaceAbove >= spaceBelow) above = true;
    var cap = Math.min(560, above ? spaceAbove : spaceBelow, vh * 0.72);
    panel.style.maxHeight = Math.round(Math.max(cap, 180)) + 'px';
    panel.style.left = left + 'px';
    panel.style.right = 'auto';
    if (above) {
      panel.style.top = 'auto';
      panel.style.bottom = Math.round(vh - r.top + gap) + 'px';
    } else {
      panel.style.bottom = 'auto';
      panel.style.top = Math.round(r.bottom + gap) + 'px';
    }
  }
  /* minimized tip hugs the launcher: to its left, or right when near the edge */
  function placeTip() {
    if (!tip || !dragPos || !laun || !tip.classList.contains('on')) return;
    var r = laun.getBoundingClientRect();
    var vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
    var tw = tip.offsetWidth || 200, th = tip.offsetHeight || 36;
    var left = r.left - tw - 10;
    if (left < 8) left = r.right + 10;
    left = Math.min(Math.max(left, 8), Math.max(8, vw - tw - 8));
    var top = Math.min(Math.max(r.top + (r.height - th) / 2, 8), Math.max(8, vh - th - 8));
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
    tip.style.right = 'auto';
    tip.style.bottom = 'auto';
  }

  /* ---- chart-page idle fade: after 5s without touching Pip, the launcher
   * and its "tap to chat" tip melt to full transparency so the chart stays
   * clean; hovering or touching the same spot brings Pip straight back.
   * The faded launcher keeps its pointer events (that is what makes the
   * hover wake-up possible) and keyboard focus reveals it too. The open
   * panel and an in-flight drag never fade. Non-chart pages keep the
   * always-visible behaviour. */
  var fadeT = null, hoverPtr = ''; /* pointerType most recently over Pip */
  function setFaded(f) {
    if (laun) laun.classList.toggle('cx-pip-fade', f);
    if (tip) tip.classList.toggle('cx-pip-fade', f);
  }
  /* a mouse cursor resting ON Pip counts as attention: never melt under it.
   * touch/pen have no parked hover (their pointer dies on release), so the
   * check only honours real mouse pointers */
  function pointerBusy() {
    try {
      if (laun && laun === document.activeElement) return true;
      if (hoverPtr && hoverPtr !== 'mouse') return false;
      if (laun && laun.matches(':hover')) return true;
      if (tip && tip.matches(':hover')) return true;
    } catch (e) {}
    return false;
  }
  function wake() {
    if (!IS_CHART || !laun) return;
    setFaded(false);
    if (fadeT) clearTimeout(fadeT);
    fadeT = setTimeout(function () {
      fadeT = null;
      if (S.open || S.dragging || pointerBusy()) return;
      setFaded(true);
    }, 5000);
  }

  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  function buildLauncher() {
    laun = el('button', 'cx-pip-launcher cx-pip-ink' + (IS_CHART ? ' cx-pip-on-chart' : ''));
    laun.type = 'button';
    laun.setAttribute('aria-label', 'Open Pip — CoreX assistant');
    laun.setAttribute('aria-expanded', 'false');
    laun.title = 'Ask Pip (drag to move me)';
    laun.innerHTML = mascot(25, 31) + '<span class="cx-pip-dot" aria-hidden="true"></span>';
    laun.addEventListener('click', function () {
      if (S.dragged) { S.dragged = false; return; } /* tap was the end of a drag */
      if (S.open) closePanel(false); else openPanel();
    });
    /* drag to move — pointer events cover mouse + touch; the 6px threshold
     * keeps a plain tap opening the panel, and pointer capture keeps the
     * gesture smooth even when the cursor slips off the button */
    var drag = { on: false, moved: false, id: null, dx: 0, dy: 0, sx: 0, sy: 0 };
    /* idle fade: any hover, touch or focus counts as interaction */
    laun.addEventListener('pointerenter', function (e) { hoverPtr = e.pointerType || 'mouse'; wake(); });
    laun.addEventListener('pointermove', function (e) { if (e.pointerType) hoverPtr = e.pointerType; wake(); });
    laun.addEventListener('pointerleave', function () { hoverPtr = ''; wake(); }); /* left it → re-arm the 5s */
    laun.addEventListener('blur', wake);
    laun.addEventListener('focus', wake);
    laun.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      S.dragging = true;
      wake();
      drag.on = true; drag.moved = false; drag.id = e.pointerId;
      drag.sx = e.clientX; drag.sy = e.clientY;
      var r = laun.getBoundingClientRect();
      drag.dx = e.clientX - r.left; drag.dy = e.clientY - r.top;
      try { laun.setPointerCapture(e.pointerId); } catch (e2) {}
      e.preventDefault();
    });
    laun.addEventListener('pointermove', function (e) {
      if (!drag.on || e.pointerId !== drag.id) return;
      if (!drag.moved) {
        if (Math.abs(e.clientX - drag.sx) < 6 && Math.abs(e.clientY - drag.sy) < 6) return;
        drag.moved = true;
        laun.classList.add('cx-pip-drag');
      }
      dragPos = clampPos({ x: e.clientX - drag.dx, y: e.clientY - drag.dy });
      placeLauncher(dragPos);
      if (S.open) placePanel();
    });
    function endDrag() {
      if (!drag.on) return;
      drag.on = false;
      S.dragging = false;
      laun.classList.remove('cx-pip-drag');
      wake(); /* drag finished → re-arm the 5s fade from this point */
      if (drag.moved) {
        drag.moved = false;
        S.dragged = true;
        if (dragPos) store('cx-pip-pos', JSON.stringify(dragPos));
        if (S.open) placePanel();
        if (tip && tip.classList.contains('on')) placeTip();
      }
    }
    laun.addEventListener('pointerup', endDrag);
    laun.addEventListener('pointercancel', endDrag);
    (document.body || document.documentElement).appendChild(laun);
  }

  function buildTip() {
    tip = el('div', 'cx-pip-tip cx-pip-ink' + (IS_CHART ? ' cx-pip-on-chart' : ''), 'Pip tucked in — tap to chat.');
    (document.body || document.documentElement).appendChild(tip);
    if (store('cx-pip-min') === '1') tip.classList.add('on');
    /* the tucked-in tip fades with the launcher and wakes it on hover */
    tip.addEventListener('pointerenter', function (e) { hoverPtr = e.pointerType || 'mouse'; wake(); });
    tip.addEventListener('pointermove', function (e) { if (e.pointerType) hoverPtr = e.pointerType; wake(); });
    tip.addEventListener('pointerleave', function () { hoverPtr = ''; wake(); });
    tip.addEventListener('pointerdown', wake);
  }

  function buildPanel() {
    panel = el('div', 'cx-pip-panel cx-pip-ink' + (IS_CHART ? ' cx-pip-on-chart' : ''));
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Pip — CoreX assistant');
    var head = el('div', 'cx-pip-head', mascot(20, 25) +
      '<div class="cx-pip-tt"><div class="cx-pip-title">Pip</div>' +
      '<div class="cx-pip-sub">CoreX assistant · runs in your browser</div></div>' +
      '<span class="cx-pip-status" title="Ready" aria-hidden="true"></span>');
    var x = el('button', 'cx-pip-x', '\u00d7');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close Pip');
    x.addEventListener('click', function () { closePanel(true); });
    head.appendChild(x);
    panel.appendChild(head);
    msgs = el('div', 'cx-pip-msgs');
    msgs.setAttribute('aria-live', 'polite');
    panel.appendChild(msgs);
    chipsEl = el('div', 'cx-pip-chips');
    chipsEl.setAttribute('aria-label', 'Suggestions');
    panel.appendChild(chipsEl);
    var row = el('div', 'cx-pip-inrow');
    inrow = row;
    input = el('input', 'cx-pip-in');
    input.type = 'text';
    input.placeholder = 'Ask Pip about CoreX\u2026';
    input.setAttribute('aria-label', 'Ask Pip about CoreX');
    input.autocomplete = 'off';
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
    });
    var send = el('button', 'cx-pip-send');
    send.type = 'button';
    send.setAttribute('aria-label', 'Send');
    send.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 21l21-9L2 3v7l15 2-15 2v7z" fill="currentColor"/></svg>';
    send.addEventListener('click', submit);
    row.appendChild(input); row.appendChild(send);
    panel.appendChild(row);
    (document.body || document.documentElement).appendChild(panel);
    renderChips();
  }

  /* chips */
  function symLabel() {
    try {
      var s = window.COREX.getSymbol(window.COREX.state.symbolId);
      return s ? ((s.name && s.name.length <= 20) ? s.name : s.id) : '';
    } catch (e) { return ''; }
  }

  function navVal(v) {
    if (v === '#') return 'nav:' + (HAS_COREX ? '/chart' : '/');
    if (/^(act|kb|nav):/.test(v)) return v;
    return 'nav:' + v;
  }

  function contextChips() {
    var out = [];
    if (HAS_COREX) {
      out.push(['Summarize this page', 'act:summarize'], ['Analyze ' + (symLabel() || 'this chart'), 'act:analyze'], ['What moves this asset today?', 'act:news'], ['How do alerts work?', 'ask:How do alerts work?']);
      return out;
    }
    var pg = pageIndexFor(PATH);
    out.push(['Summarize this page', 'act:summarize'], ['Messages · OS', 'act:os']);
    if (pg.p && pg.p[0]) out.push([pg.p[0][0], navVal(pg.p[0][1])]);
    out.push(['What is CoreX?', 'kb:corex'], ['Is it really private?', 'kb:privacy']);
    if (pg.p && pg.p[1]) out.push([pg.p[1][0], navVal(pg.p[1][1])]);
    return out;
  }

  function renderChips() {
    if (!chipsEl) return;
    chipsEl.innerHTML = '';
    var list = contextChips();
    for (var i = 0; i < list.length; i++) chipsEl.appendChild(makeChip(list[i][0], list[i][1], 'cx-pip-chip'));
  }

  function makeChip(label, val, cls) {
    var b = el('button', cls || 'cx-pip-mchip', esc(label));
    b.type = 'button';
    b.addEventListener('click', function () { runChip(val); });
    return b;
  }

  function runChip(val) {
    if (val.indexOf('act:') === 0) {
      var a = val.slice(4);
      if (a === 'summarize') return summarizePage();
      if (a === 'analyze' || a === 'rerun') return sendFn(runAnalysis);
      if (a === 'news') return sendFn(runAssetNews);
      if (a === 'os') return sendFn(enterOs);
    }
    if (val.indexOf('kb:') === 0) {
      var it = KBMAP[val.slice(3)];
      if (it) return sendFn(function () {
        var res = answerIntent(it, ' ');
        addPip(res.html, res.chips);
        return Promise.resolve();
      });
    }
    if (val.indexOf('nav:') === 0) return chipNav(val.slice(4));
    if (val.indexOf('ask:') === 0) return submitText(val.slice(4));
  }

  function chipNav(href) {
    try {
      if (/^https?:/i.test(href)) { window.open(href, '_blank', 'noopener'); return; }
      var hi = href.indexOf('#');
      if (hi > -1) {
        var pathPart = canon(href.slice(0, hi) || '/');
        var hash = href.slice(hi + 1);
        var same = (pathPart === '/' && (PATHC === '/' || PATHC === '/index.html')) || pathPart === PATHC;
        if (same && hash) {
          var t = document.getElementById(hash);
          if (t) { t.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' }); return; }
        }
        location.href = href; return;
      }
      location.href = href;
    } catch (e) { try { location.href = href; } catch (e2) {} }
  }

  /* messages */
  function addMsgRow(cls, html) {
    var row = el('div', 'cx-pip-row ' + cls);
    if (cls !== 'me') row.appendChild(el('span', 'cx-pip-ava', mascot(18, 22)));
    var bub = el('div', 'cx-pip-bub', html);
    row.appendChild(bub);
    msgs.appendChild(row);
    while (msgs.children.length > 52) msgs.removeChild(msgs.firstChild);
    try { msgs.scrollTop = msgs.scrollHeight; } catch (e) {}
    return bub;
  }

  function addPip(html, chips) {
    var bub = addMsgRow('pip', html);
    if (chips && chips.length) {
      var wrap = el('div', 'cx-pip-mchips');
      for (var i = 0; i < chips.length; i++) wrap.appendChild(makeChip(chips[i][0], navVal(chips[i][1])));
      bub.appendChild(wrap);
    }
  }

  function showTyping() {
    if (typingRow) return;
    var row = el('div', 'cx-pip-row pip');
    row.appendChild(el('span', 'cx-pip-ava', mascot(18, 22)));
    row.appendChild(el('div', 'cx-pip-bub', '<span class="cx-pip-tdots" aria-label="Pip is thinking"><i></i><i></i><i></i></span>'));
    msgs.appendChild(row);
    typingRow = row;
    try { msgs.scrollTop = msgs.scrollHeight; } catch (e) {}
  }

  function hideTyping() {
    if (typingRow && typingRow.parentNode) typingRow.parentNode.removeChild(typingRow);
    typingRow = null;
  }

  function summarizePage() {
    var pg = pageIndexFor(PATH);
    var chips = [];
    if (pg.p) for (var i = 0; i < pg.p.length && i < 3; i++) chips.push([pg.p[i][0], pg.p[i][1]]);
    if (HAS_COREX) chips.push(['Full trend read', 'act:analyze']);
    addPip('<div class="cx-pip-lab">This page</div><p><b>' + esc(pg.h) + '</b></p><p>' + esc(pg.s) + '</p>', chips.length ? chips : null);
  }

  /* send pipeline */
  function submit() {
    var v = (input.value || '').trim();
    if (!v) return;
    input.value = '';
    submitText(v);
  }

  function submitText(v) { sendFn(function () { return route(v); }, v); }

  function sendFn(fn, userText) {
    if (userText) addMsgRow('me', '<p>' + esc(userText) + '</p>');
    showTyping();
    var t0 = Date.now();
    var minWait = REDUCED ? 150 : 350 + Math.round(Math.random() * 450);
    var done = false;
    var guard = setTimeout(function () { done = true; hideTyping(); }, 22000);
    Promise.resolve().then(fn).catch(function () {
      hideTyping();
      addPip('<p>Something tripped me up in there — try that once more?</p>', null);
    }).then(function () {
      var left = Math.max(0, minWait - (Date.now() - t0));
      setTimeout(function () { clearTimeout(guard); if (!done) { done = true; hideTyping(); } }, left);
    });
  }

  /* open/close/greeting */
  function timeHi() {
    var h = new Date().getHours();
    return h < 5 ? 'Up late?' : h < 12 ? 'Morning!' : h < 18 ? 'Afternoon!' : 'Evening!';
  }

  function contextLine() {
    if (HAS_COREX) return 'You\u2019re on the ' + (symLabel() ? symLabel() + ' chart' : 'chart') + ' — want the trend read?';
    var pc = PATHC;
    if (pc === '/' || pc === '/index.html') return 'Welcome to CoreX — I can tour you around, or just answer questions.';
    if (/^\/(light|dark)\/chart/.test(pc)) return 'You\u2019re in the chart rooms — pick a market and dive in.';
    if (/^\/screener/.test(pc)) return 'You\u2019re on the screener — the whole market, one scan.';
    if (/^\/heatmap/.test(pc)) return 'You\u2019re on the heatmap — the whole market on one map.';
    if (/^\/blog/.test(pc)) return 'You\u2019re in the guides — want a starting point?';
    if (/^\/donate/.test(pc)) return 'You\u2019re on the donate page — every coin goes to feeds and hosting.';
    if (/^\/transparency/.test(pc)) return 'You\u2019re on the transparency page — the gate, explained.';
    if (/^\/app/.test(pc)) return 'You\u2019re on the app page — Android, four taps from APK to chart.';
    var t = stripSuffix(document.title);
    return t ? 'You\u2019re on \u201c' + t + '\u201d — ask me anything about CoreX.' : 'Ask me anything about CoreX.';
  }

  function openPanel() {
    if (!panel) return;
    panel.hidden = false;
    S.open = true;
    if (laun) { laun.setAttribute('aria-expanded', 'true'); laun.classList.remove('cx-pip-has-dot'); }
    if (tip) tip.classList.remove('on');
    store('cx-pip-min', null);
    if (S.os && osMod && osMod.onPanelOpen) { osMod.onPanelOpen(); }
    else renderChips();
    if (dragPos) placePanel();
    if (!S.os && sess('cx-pip-hello-1') === null) {
      sess('cx-pip-hello-1', '1');
      addPip('<p>' + timeHi() + ' ' + esc(contextLine()) + '</p>', null);
    }
    if (!S.os && window.innerWidth > 640) { try { input.focus(); } catch (e) {} }
    try { msgs.scrollTop = msgs.scrollHeight; } catch (e) {}
  }

  function closePanel(viaX) {
    if (!panel) return;
    panel.hidden = true;
    S.open = false;
    if (laun) laun.setAttribute('aria-expanded', 'false');
    wake(); /* panel gone → Pip re-arms its 5s fade on chart pages */
    if (viaX) {
      store('cx-pip-min', '1');
      if (tip) { tip.classList.add('on'); placeTip(); }
    }
  }

  function escCapture(e) {
    if (S.open && e.key === 'Escape') { e.stopPropagation(); closePanel(false); }
  }

  function boot() {
    if (IS_EMBED) return;
    /* Assistant off-switch (chart settings → Assistant → Show Pip).
     * 'cx-pip-off' = '1' keeps Pip unmounted; window event 'corex-pip-toggle'
     * (dispatched by the settings panel) mounts/unmounts it live. */
    var off = false;
    try { off = localStorage.getItem('cx-pip-off') === '1'; } catch (e) {}
    if (off) return;
    bootNow();
  }

  function bootNow() {
    if (booted) return;
    booted = true;
    var st = document.createElement('style');
    st.className = 'cx-pip-style';
    st.textContent = STYLE;
    document.head.appendChild(st);
    buildLauncher();
    buildTip();
    buildPanel();
    applySavedPos();
    if (tip && tip.classList.contains('on')) placeTip();
    wake(); /* chart pages: start the first 5s idle countdown right away */
    window.addEventListener('resize', function () {
      if (!dragPos) return;
      dragPos = clampPos(dragPos);
      placeLauncher(dragPos);
      if (S.open) placePanel();
      if (tip && tip.classList.contains('on')) placeTip();
    });
    document.addEventListener('keydown', escCapture, true);
    if (sess('cx-pip-hello-1') === null && laun) laun.classList.add('cx-pip-has-dot');
    /* dormant Messages badge: an unread counter left by os-messages.js in a
     * previous visit — no network, just the number it stored */
    if (laun) {
      try {
        if (Number(localStorage.getItem('cx-os-unread') || 0) > 0) laun.classList.add('cx-pip-has-dot');
      } catch (e) {}
    }
    if (HAS_COREX) {
      try { window.COREX.on('symbol-changed', function () { renderChips(); }); } catch (e) {}
    }
  }

  var booted = false; /* Pip mount state — see boot/bootNow */

  function hardFail() {
    try {
      if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
      if (laun && laun.parentNode) laun.parentNode.removeChild(laun);
      if (tip && tip.parentNode) tip.parentNode.removeChild(tip);
      var n = document.querySelector('style.cx-pip-style');
      if (n && n.parentNode) n.parentNode.removeChild(n);
    } catch (e) {}
  }

  /* live toggle from the chart settings panel (ui.js):
   * off → tear down everything; on → mount fresh from live state */
  window.addEventListener('corex-pip-toggle', function () {
    var off = false;
    try { off = localStorage.getItem('cx-pip-off') === '1'; } catch (e) {}
    if (off) {
      if (booted) { hardFail(); booted = false; }
    } else if (!booted) {
      boot();
    }
  });

  try {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  } catch (e) { try { hardFail(); } catch (e2) {} }
})();
