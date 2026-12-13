/* CoreX blog — single source of truth for posts.
 * Adds a post: drop blog/<slug>/index.html, then append ONE entry here
 * (newest first). The listing, filters, pager and related cards all
 * derive from this file. Zero dependencies, zero third-party requests. */
(function () {
  'use strict';

  /* ---------- cover motifs (inline SVG, themed via CSS vars) ---------- */
  var SVG_OPEN = '<svg viewBox="0 0 200 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">';
  var ICONS = {
    /* cloud relay: cloud outline with an up-link arrow */
    cloud: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="2.5">' +
      '<path d="M78 70c-8 0-13-5-13-12 0-7 6-13 13-13 2-6 7-10 14-10 7 0 13 4 14 10 7 0 12 5 12 12s-5 13-12 13" fill="currentColor" fill-opacity="0.14"/>' +
      '<path d="M100 96V74" stroke-linecap="round"/>' +
      '<path d="M91 82l9-9 9 9" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</g></svg>',
    /* footprint cells cascading diagonally, one probed cell dashed */
    flow: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="2.5">' +
      '<rect x="50" y="16" width="42" height="17" rx="4" fill="currentColor" fill-opacity="0.14"/>' +
      '<rect x="96" y="16" width="42" height="17" rx="4" fill="currentColor" fill-opacity="0.42"/>' +
      '<rect x="104" y="37" width="42" height="17" rx="4" fill="currentColor" fill-opacity="0.12"/>' +
      '<rect x="58" y="37" width="42" height="17" rx="4" fill="currentColor" fill-opacity="0.62"/>' +
      '<rect x="50" y="58" width="42" height="17" rx="4" fill="currentColor" fill-opacity="0.88"/>' +
      '<rect x="96" y="58" width="42" height="17" rx="4" fill="currentColor" fill-opacity="0.22"/>' +
      '<rect x="73" y="79" width="42" height="17" rx="4" stroke-dasharray="5 5" fill="currentColor" fill-opacity="0.10"/>' +
      '</g></svg>',
    /* imbalance: central candle with stacked ask/bid ladders leaning away */
    imb: SVG_OPEN +
      '<g stroke-width="2.5">' +
      '<line x1="100" y1="8" x2="100" y2="112" stroke="currentColor" stroke-opacity="0.9"/>' +
      '<rect x="84" y="40" width="32" height="40" rx="3" stroke="currentColor" fill="currentColor" fill-opacity="0.16"/>' +
      '<g class="c-up" stroke="currentColor">' +
      '<rect x="126" y="30" width="28" height="9" rx="2" fill="currentColor" fill-opacity="0.30"/>' +
      '<rect x="136" y="45" width="28" height="9" rx="2" fill="currentColor" fill-opacity="0.55"/>' +
      '<rect x="146" y="60" width="28" height="9" rx="2" fill="currentColor" fill-opacity="0.80"/>' +
      '</g>' +
      '<g class="c-down" stroke="currentColor">' +
      '<rect x="46" y="51" width="28" height="9" rx="2" fill="currentColor" fill-opacity="0.25"/>' +
      '<rect x="36" y="66" width="28" height="9" rx="2" fill="currentColor" fill-opacity="0.50"/>' +
      '<rect x="26" y="81" width="28" height="9" rx="2" fill="currentColor" fill-opacity="0.75"/>' +
      '</g></g></svg>',
    /* trend finder: rising sparkline with pivot dots + arrow head */
    trend: SVG_OPEN +
      '<g stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M16 98 L56 76 L84 86 L120 50 L148 60 L184 22" stroke-width="4"/>' +
      '<path d="M167 20 L184 22 L180 39" stroke-width="4"/>' +
      '<circle cx="56" cy="76" r="4" fill="currentColor" stroke="none"/>' +
      '<circle cx="120" cy="50" r="4" fill="currentColor" stroke="none"/>' +
      '<circle cx="24" cy="34" r="3.5" fill="currentColor" fill-opacity="0.35" stroke="none"/>' +
      '<circle cx="44" cy="26" r="3.5" fill="currentColor" fill-opacity="0.2" stroke="none"/>' +
      '<circle cx="66" cy="30" r="3.5" fill="currentColor" fill-opacity="0.3" stroke="none"/>' +
      '</g></svg>',
    /* risk: shield with a check */
    risk: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M100 12 L154 31 V60 C154 88 130 102 100 112 C70 102 46 88 46 60 V31 Z" fill="currentColor" fill-opacity="0.10"/>' +
      '<path class="c-up" d="M82 60 l13 13 25 -28" stroke-width="5"/>' +
      '</g></svg>',
    /* alerts: bell with waves */
    bell: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M100 18 a31 31 0 0 1 31 31 v17 l11 17 H58 l11 -17 V49 a31 31 0 0 1 31 -31 Z" fill="currentColor" fill-opacity="0.10"/>' +
      '<path d="M88 95 a12 12 0 0 0 24 0"/>' +
      '<path class="c-up" d="M143 30 a55 55 0 0 1 8 22" stroke-width="3.5"/>' +
      '<path class="c-down" d="M57 30 a55 55 0 0 0 -8 22" stroke-width="3.5"/>' +
      '</g></svg>',
    /* getting started: rocket over a launchpad line */
    start: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M100 10 c17 13 25 32 25 55 l-11 15 h-28 l-11 -15 c0 -23 8 -42 25 -55 Z" fill="currentColor" fill-opacity="0.12"/>' +
      '<circle cx="100" cy="48" r="10"/>' +
      '<path d="M75 74 l-15 20 h22" />' +
      '<path d="M125 74 l15 20 h-22" />' +
      '<path class="c-gold" d="M92 88 h16 l-8 18 Z" fill="currentColor" fill-opacity="0.55"/>' +
      '<path d="M30 108 h140" stroke-opacity="0.45"/>' +
      '</g></svg>',
    /* multi-chart: 2x2 pane board, one active pane, sparkline per pane */
    grid: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="2.5">' +
      '<rect x="40" y="14" width="54" height="42" rx="5" fill="currentColor" fill-opacity="0.30"/>' +
      '<rect x="106" y="14" width="54" height="42" rx="5" fill="currentColor" fill-opacity="0.10"/>' +
      '<rect x="40" y="64" width="54" height="42" rx="5" fill="currentColor" fill-opacity="0.10"/>' +
      '<rect x="106" y="64" width="54" height="42" rx="5" fill="currentColor" fill-opacity="0.10"/>' +
      '</g>' +
      '<g stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<path class="c-up" d="M50 46 l9 -8 7 4 10 -11"/>' +
      '<path d="M116 45 l9 -11 7 5 10 -9"/>' +
      '<path d="M50 96 l10 -9 6 3 11 -10"/>' +
      '<path class="c-up" d="M116 90 l8 6 9 -13 10 7"/>' +
      '</g></svg>',
    /* chart mistakes: rally that turns, wrong-way leg + X */
    mistake: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<path d="M22 96 L58 76 L88 86 L118 48"/>' +
      '<path class="c-down" d="M118 48 L140 90 L164 66"/>' +
      '<path class="c-down" d="M148 20 l22 22 M170 20 l-22 22"/>' +
      '<circle cx="22" cy="96" r="4" fill="currentColor" stroke="none"/>' +
      '<circle cx="88" cy="86" r="4" fill="currentColor" stroke="none"/>' +
      '</g></svg>',
    /* bar replay: counterclockwise arc + arrow around a candle */
    replay: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<path d="M138 24 A44 44 0 1 0 148 32"/>' +
      '</g>' +
      '<path d="M132 10 l20 10 -12 16 z" fill="currentColor" stroke="none"/>' +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round">' +
      '<line x1="100" y1="36" x2="100" y2="48"/>' +
      '<rect x="86" y="48" width="28" height="26" rx="3" fill="currentColor" fill-opacity="0.25"/>' +
      '<line x1="100" y1="74" x2="100" y2="88"/>' +
      '</g></svg>',
    /* screener: funnel with scan lines and falling candidates */
    screener: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linejoin="round" fill="none">' +
      '<path d="M42 22 H158 L116 68 V98 L84 82 V68 Z" fill="currentColor" fill-opacity="0.12"/>' +
      '</g>' +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none">' +
      '<line x1="58" y1="36" x2="94" y2="36" stroke-opacity="0.55"/>' +
      '<line x1="58" y1="48" x2="84" y2="48" stroke-opacity="0.35"/>' +
      '</g>' +
      '<g fill="currentColor" stroke="none">' +
      '<circle cx="97" cy="108" r="3.5" class="c-up"/>' +
      '<circle cx="112" cy="113" r="3"/>' +
      '</g></svg>',
    /* trend vs noise: zigzag price around a dashed trend line */
    noise: SVG_OPEN +
      '<g stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<path class="c-up" d="M24 98 L176 34" stroke-dasharray="9 8"/>' +
      '<path stroke="currentColor" d="M24 106 L52 78 L74 98 L102 58 L122 80 L148 46 L170 64"/>' +
      '</g></svg>',
    /* formula indicator: axis + curve with plotted points */
    formula: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none">' +
      '<path d="M30 16 V98 H176" stroke-opacity="0.45"/>' +
      '<path d="M40 88 C64 30 88 106 112 60 S152 22 166 44"/>' +
      '</g>' +
      '<circle cx="112" cy="60" r="4.5" fill="currentColor" stroke="none"/>' +
      '<circle cx="86" cy="88" r="4" fill="currentColor" fill-opacity="0.4" stroke="none"/>' +
      '<circle cx="150" cy="30" r="4" fill="currentColor" fill-opacity="0.4" stroke="none"/>' +
      '</svg>',
    /* indicator literacy: magnifier over an oscillation */
    lens: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<circle cx="86" cy="54" r="34" fill="currentColor" fill-opacity="0.10"/>' +
      '<path d="M111 79 L146 110"/>' +
      '<path d="M62 60 L74 44 L86 64 L98 40 L108 54"/>' +
      '</g></svg>',
    /* routine: checklist with first box ticked */
    routine: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<rect x="40" y="20" width="120" height="82" rx="10" fill="currentColor" fill-opacity="0.08"/>' +
      '<rect x="54" y="34" width="14" height="14" rx="4"/>' +
      '<path class="c-up" d="M57 41 l4 4 6 -7"/>' +
      '<line x1="78" y1="41" x2="146" y2="41"/>' +
      '<rect x="54" y="58" width="14" height="14" rx="4"/>' +
      '<line x1="78" y1="65" x2="146" y2="65"/>' +
      '<rect x="54" y="82" width="14" height="14" rx="4"/>' +
      '<line x1="78" y1="89" x2="128" y2="89"/>' +
      '</g></svg>',
    /* snapshots: camera with lens + shutter dot */
    camera: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<rect x="38" y="40" width="124" height="62" rx="10" fill="currentColor" fill-opacity="0.10"/>' +
      '<path d="M84 40 l8 -12 h16 l8 12"/>' +
      '<circle cx="100" cy="71" r="16"/>' +
      '<circle cx="146" cy="54" r="3.5" fill="currentColor" stroke="none"/>' +
      '</g></svg>',
    /* crypto: coin with candle inside */
    coin: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none">' +
      '<circle cx="100" cy="60" r="44" fill="currentColor" fill-opacity="0.10"/>' +
      '<line x1="100" y1="28" x2="100" y2="40"/>' +
      '<rect x="88" y="40" width="24" height="32" rx="3" fill="currentColor" fill-opacity="0.25"/>' +
      '<line x1="100" y1="72" x2="100" y2="90"/>' +
      '</g></svg>',
    /* news: newspaper with headline rule and sidebar block */
    news: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<rect x="34" y="28" width="132" height="68" rx="8" fill="currentColor" fill-opacity="0.10"/>' +
      '<path d="M34 44 H166"/>' +
      '<line x1="48" y1="62" x2="104" y2="62"/>' +
      '<line x1="48" y1="74" x2="96" y2="74"/>' +
      '<rect x="116" y="56" width="36" height="28" rx="4" fill="currentColor" fill-opacity="0.2"/>' +
      '</g></svg>',
    /* terminal checklist: monitor with a check on screen */
    terminal: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<rect x="36" y="22" width="128" height="76" rx="10" fill="currentColor" fill-opacity="0.10"/>' +
      '<path d="M84 114 h32 M100 98 v16"/>' +
      '<path class="c-up" d="M78 58 l14 14 28 -30"/>' +
      '</g></svg>',
    /* vs comparison: two panels split by a dashed divider, mini-lines inside */
    vs: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="2.5" fill="none">' +
      '<rect x="22" y="30" width="64" height="60" rx="8" fill="currentColor" fill-opacity="0.14"/>' +
      '<rect x="114" y="30" width="64" height="60" rx="8" fill="currentColor" fill-opacity="0.32"/>' +
      '<path d="M100 14v92" stroke-dasharray="6 6" stroke-opacity="0.7"/>' +
      '<path class="c-up" d="M34 74l12-16 9 9 15-20" stroke-width="2.5"/>' +
      '<path class="c-down" d="M122 76l11-15 8 8 14-19" stroke-width="2.5"/>' +
      '</g></svg>',
    /* why-we-win: planted flag + rising check */
    flag: SVG_OPEN +
      '<g stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<path d="M58 12v96"/>' +
      '<path d="M58 22c12-7 24 7 40 0v32c-16 7-28-7-40 0" fill="currentColor" fill-opacity="0.16"/>' +
      '<path d="M40 108h36"/>' +
      '<path class="c-up" d="M118 62l16 14 26-34" stroke-width="4"/>' +
      '</g></svg>'
  };

  /* ---------- posts (newest first) ---------- */
  var POSTS = [
    {
      slug: 'why-corex-is-the-best-free-terminal',
      title: 'Why CoreX Is the Best Free Terminal Right Now — and Why That Lead Is Hard to Copy',
      dek: 'The whole argument in one post: the feature scoreboard at $0 — trader labels, drawing templates and live shared charts included — the five traps that make other “free” plans expensive, and the cost math that makes CoreX\u2019s position structurally hard to beat — free, full-featured and private.',
      date: '2026-12-05', read: 10, tag: 'Why CoreX', icon: 'flag', accent: 'gold'
    },
    {
      slug: 'corex-vs-tradingview',
      title: 'CoreX vs TradingView: What $0 Gets Here That a Subscription Doesn\u2019t',
      dek: 'The fair fight: what the world\u2019s default charting platform does best, what CoreX ships at $0 that the free tier gates — live shared charts and trader labels included — and an honest list of what TradingView still wins.',
      date: '2026-12-05', read: 9, tag: 'Comparisons', icon: 'vs', accent: 'accent'
    },
    {
      slug: 'corex-vs-deepcharts',
      title: 'CoreX vs DeepCharts: Live Terminal vs AI Chart Assistant',
      dek: 'One product interprets a chart you hand it; the other hands you the live market, the tools to read it, and a live link that shares your annotated chart — not an upload. Where each wins — and the privacy price of shipping your charts to an AI service.',
      date: '2026-12-05', read: 8, tag: 'Comparisons', icon: 'vs', accent: 'accent'
    },
    {
      slug: 'corex-vs-metatrader-and-the-rest',
      title: 'CoreX vs MetaTrader, Bookmap, TradingLite, ATAS and the Rest of the Field',
      dek: 'Broker terminals, desktop order-flow suites and web flow platforms — what each does best, what they cost, and what changes when a free, open-source terminal enters the frame.',
      date: '2026-12-05', read: 9, tag: 'Comparisons', icon: 'vs', accent: 'accent'
    },
    {
      slug: 'how-to-use-corex-cloud',
      title: 'How to Use CoreX Cloud: Setup, Sync, and What It\u2019s Good For',
      dek: 'The hands-on companion to the Cloud explainer: create the optional account in a minute, pull your workspace onto every device (deletions travel too), wire up push, and the everyday workflows sync makes possible \u2014 with the no-password-reset rule stated up front.',
      date: '2026-10-29', read: 7, tag: 'Guides', icon: 'cloud', accent: 'gold'
    },
    {
      slug: 'corex-cloud-sync',
      title: 'CoreX Cloud, Explained: Your Workspace on Every Device',
      dek: 'The optional account behind the toolbar\u2019s \u2601 menu: your drawings, alerts and indicator layouts on every device — deletions included — end-to-end encrypted, and push that reaches phone and desktop at once. Setup in a minute, uses explained.',
      date: '2026-10-29', read: 8, tag: 'Workflow', icon: 'cloud', accent: 'accent'
    },
    {
      slug: 'analyze-multiple-charts',
      title: 'How to Analyze Multiple Charts at the Same Time',
      dek: 'Stop tab-switching between markets. How to choose a layout, give every pane a job, and run a comparison routine that ends in a decision — not more staring.',
      date: '2026-10-18', read: 8, tag: 'Chart Analysis', icon: 'grid', accent: 'accent'
    },
    {
      slug: 'reading-order-flow',
      title: 'Reading Order Flow: A Practical Guide to Footprint Charts',
      dek: 'What the colored cells inside a candle actually mean, how delta and imbalance are computed, and a repeatable routine for spotting absorption and exhaustion — with the exact settings worth changing.',
      date: '2026-10-18', read: 9, tag: 'Order Flow', icon: 'flow', accent: 'accent'
    },
    {
      slug: 'common-chart-analysis-mistakes',
      title: 'Seven Chart-Analysis Mistakes That Quietly Cost You',
      dek: 'From indicator stacking to single-timeframe certainty — the recurring ways chart reading goes wrong, and the small habit changes that fix each one.',
      date: '2026-10-17', read: 8, tag: 'Chart Analysis', icon: 'mistake', accent: 'down'
    },
    {
      slug: 'bar-replay-practice-history',
      title: 'Bar Replay: How to Practice Trading on Market History',
      dek: 'Pick a bar in the past, step forward candle by candle, and decide without knowing what comes next — the closest thing to seat time a chart can give you.',
      date: '2026-10-15', read: 7, tag: 'Guides', icon: 'replay', accent: 'up'
    },
    {
      slug: 'imbalance-candles-exhaustion',
      title: 'Imbalance Candles: Seeing Exhaustion Before the Reversal',
      dek: 'How diagonal bid/ask imbalance turns ordinary candles into a map of aggressive orders — and how to trade stacked imbalances without chasing every flare-up.',
      date: '2026-10-14', read: 7, tag: 'Order Flow', icon: 'imb', accent: 'down'
    },
    {
      slug: 'trading-screener-find-markets',
      title: 'What Is a Trading Screener? Finding Markets Worth Your Time',
      dek: 'A screener does not find trades — it finds candidates. How filtering works, what the signal columns actually mean, and how to turn a scan into a short, honest watchlist.',
      date: '2026-10-13', read: 7, tag: 'Screener', icon: 'screener', accent: 'accent'
    },
    {
      slug: 'trend-vs-short-term-noise',
      title: 'Trend or Noise? Telling Direction from Short-Term Movement',
      dek: 'Every chart is a trend on one clock and noise on another. How to define which is which before the market decides for you — and what that changes about your tactics.',
      date: '2026-10-11', read: 7, tag: 'Strategy', icon: 'noise', accent: 'up'
    },
    {
      slug: 'multi-timeframe-trend-finder',
      title: 'The Multi-Timeframe Trend Finder: Read the Whole Board First',
      dek: 'Nine timeframes, one rating per row. How the Trend Finder scores trend quality, why cross-timeframe agreement beats any single signal, and how to turn it into an execution plan.',
      date: '2026-10-09', read: 8, tag: 'Strategy', icon: 'trend', accent: 'up'
    },
    {
      slug: 'custom-indicators-without-coding',
      title: 'Custom Indicators Without Coding: The Math Is the Code',
      dek: 'Type ema(close,20) - ema(close,50) and the terminal draws it. How formula-based indicators work, what the small language can express, and where a JS study takes over.',
      date: '2026-10-08', read: 8, tag: 'Indicators', icon: 'formula', accent: 'gold'
    },
    {
      slug: 'before-using-technical-indicators',
      title: 'Read This Before You Trust Another Indicator',
      dek: 'Indicators re-arrange what is already on the chart — they do not add information. What lag, inputs and stacking actually do to your read, and a five-step test before trusting any tool.',
      date: '2026-10-06', read: 7, tag: 'Indicators', icon: 'lens', accent: 'accent'
    },
    {
      slug: 'position-sizing-risk',
      title: 'Position Sizing: The One Formula That Keeps You in the Game',
      dek: 'Risk per trade, stop distance and contract value — the three numbers behind every position, worked through with forex, crypto and gold examples you can copy.',
      date: '2026-10-04', read: 9, tag: 'Risk', icon: 'risk', accent: 'gold'
    },
    {
      slug: 'repeatable-analysis-routine',
      title: 'The Case for a Boring, Repeatable Analysis Routine',
      dek: 'Decisions get better when the process stays the same. How to build a daily and weekly market-analysis routine you will actually keep — in about twenty minutes a day.',
      date: '2026-10-03', read: 7, tag: 'Workflow', icon: 'routine', accent: 'up'
    },
    {
      slug: 'chart-setup-snapshots',
      title: 'A Chart Setup That Sticks — and Snapshots That Remember',
      dek: 'Your layout, charts and indicators should survive the reload. Why persistence and snapshots are the quiet features that make consistent analysis — and honest reviews — possible.',
      date: '2026-10-01', read: 6, tag: 'Workflow', icon: 'camera', accent: 'accent'
    },
    {
      slug: 'alerts-without-screen-burn',
      title: 'Set Alerts, Not Alarms: Watching Less, Catching More',
      dek: 'A layered price-alert framework that watches the market so you don\u2019t have to — and how to chain alerts into a calm, repeatable execution routine.',
      date: '2026-09-30', read: 6, tag: 'Workflow', icon: 'bell', accent: 'accent'
    },
    {
      slug: 'analyze-crypto-price-charts',
      title: 'How to Analyze Cryptocurrency Price Charts',
      dek: 'Markets that never close, perpetual futures, thin weekends and a tide called Bitcoin — what actually changes when the chart you trade has no closing bell.',
      date: '2026-09-28', read: 8, tag: 'Crypto', icon: 'coin', accent: 'gold'
    },
    {
      slug: 'first-day-with-corex',
      title: 'Your First Day With CoreX: Launch to Paper Trade in 15 Minutes',
      dek: 'A guided tour from picking an edition to your first paper trade — connecting an account safely, wiring up the footprint panel, and the four tools worth pinning first.',
      date: '2026-09-26', read: 8, tag: 'Guides', icon: 'start', accent: 'accent'
    },
    {
      slug: 'news-events-volatility',
      title: 'News, Events and Volatility: Trading the Calendar, Not the Headline',
      dek: 'Scheduled releases and surprise headlines end the same way — a volatility burst. How to prepare for the moments your chart cannot predict, and trade the structure that follows.',
      date: '2026-09-24', read: 6, tag: 'Crypto', icon: 'news', accent: 'down'
    },
    {
      slug: 'free-market-terminal-checklist',
      title: 'What to Look for in a Free Market Terminal',
      dek: 'Free should still mean serious. A checklist for judging a market terminal before it becomes part of your daily routine — data, tools, privacy, costs and the exit door.',
      date: '2026-09-21', read: 7, tag: 'Guides', icon: 'terminal', accent: 'up'
    }
  ];

  /* ---------- helpers ---------- */
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(iso) {
    var p = iso.split('-');
    return MONTHS[+p[1] - 1] + ' ' + (+p[2]) + ', ' + p[0];
  }
  function cover(p) {
    return '<div class="bc-cover cov-' + (p.accent || 'accent') + '">' + (ICONS[p.icon] || '') + '</div>';
  }
  function card(p) {
    return '<a class="bc-card" href="/blog/' + p.slug + '/">' + cover(p) +
      '<div class="bc-body">' +
      '<div class="bc-meta"><span class="bc-tag">' + p.tag + '</span>' +
      '<span class="dot-sep"></span><time datetime="' + p.date + '">' + fmtDate(p.date) + '</time></div>' +
      '<h3 class="bc-title">' + p.title + '</h3>' +
      '<p class="bc-dek">' + p.dek + '</p>' +
      '<div class="bc-foot"><span>' + p.read + ' min read</span><span class="dot-sep"></span><span>Read article →</span></div>' +
      '</div></a>';
  }
  function pgCard(p, label, cls) {
    return '<a class="pg-card ' + cls + '" href="/blog/' + p.slug + '/"><span>' + label + '</span><b>' + p.title + '</b></a>';
  }
  function findBySlug(slug) {
    for (var i = 0; i < POSTS.length; i++) if (POSTS[i].slug === slug) return i;
    return -1;
  }

  /* ---------- listing page (/blog/) ---------- */
  function renderListing() {
    var grid = document.getElementById('cxGrid');
    if (!grid) return;
    var bar = document.getElementById('cxFilter');
    var feat = document.getElementById('cxF');

    var tags = ['All'];
    POSTS.forEach(function (p) { if (tags.indexOf(p.tag) < 0) tags.push(p.tag); });

    var current = 'All';
    function paint() {
      if (current === 'All') {
        if (feat) feat.innerHTML = card(POSTS[0]).replace('bc-card"', 'bc-card bc-card--feat"');
        grid.innerHTML = POSTS.slice(1).map(card).join('');
      } else {
        if (feat) feat.innerHTML = '';
        grid.innerHTML = POSTS.filter(function (p) { return p.tag === current; }).map(card).join('');
      }
    }
    if (bar) {
      bar.innerHTML = tags.map(function (t) {
        return '<button type="button" class="chip' + (t === 'All' ? ' on' : '') + '" data-tag="' + t + '">' + t + '</button>';
      }).join('');
      bar.addEventListener('click', function (e) {
        var b = e.target.closest('button.chip');
        if (!b) return;
        current = b.getAttribute('data-tag');
        [].forEach.call(bar.children, function (c) { c.classList.toggle('on', c === b); });
        paint();
      });
    }
    paint();
  }

  /* ---------- post page extras (pager + related) ---------- */
  function renderPostExtras() {
    var art = document.querySelector('article[data-slug]');
    if (!art) return;
    var i = findBySlug(art.getAttribute('data-slug'));
    if (i < 0) return;

    var pager = document.getElementById('cxPager');
    if (pager) {
      var html = '';
      html += (i > 0) ? pgCard(POSTS[i - 1], 'Previous post', 'pg-prev') : '<span aria-hidden="true"></span>';
      html += (i < POSTS.length - 1) ? pgCard(POSTS[i + 1], 'Next post', 'pg-next') : '';
      pager.innerHTML = html;
    }

    var rel = document.getElementById('cxRelated');
    if (rel) {
      var rest = POSTS.filter(function (p, j) { return j !== i; });
      rest.sort(function (a, b) {
        return (b.tag === POSTS[i].tag) - (a.tag === POSTS[i].tag); /* same tag first */
      });
      rel.innerHTML = rest.slice(0, 3).map(card).join('');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { renderListing(); renderPostExtras(); });
  } else {
    renderListing(); renderPostExtras();
  }

  window.CX_BLOG = { POSTS: POSTS, ICONS: ICONS };
})();
