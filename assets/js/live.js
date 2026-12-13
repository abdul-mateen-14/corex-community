/* CoreX site — live market layer (hero XAU terminal + Live Markets slideshow)
 * ---------------------------------------------------------------------------
 * Data source: same-origin api/quote.php — the server fans out to OANDA
 * (gold/silver/FX, same token as the terminal), Binance (crypto) and Yahoo
 * (indices, stocks, energy, fallbacks) and caches one small JSON payload for
 * every visitor. The browser itself talks ONLY to corex.site.je, so the
 * site's zero-third-party-request promise stays true.
 *
 * Zero dependencies. Honours prefers-reduced-motion. Pauses when hidden.
 */
(function () {
  'use strict';

  var d = document;
  var POLL_MS = 30000;
  var SLIDE_MS = 6500;

  /* ---------- symbol metadata ---------- */
  var META = {
    XAUUSD: { label: 'XAU/USD', name: 'Gold spot', dec: 2 },
    XAGUSD: { label: 'XAG/USD', name: 'Silver spot', dec: 3 },
    WTI:    { label: 'WTI Crude', name: 'Crude oil', dec: 2 },
    NATGAS: { label: 'NatGas', name: 'Natural gas', dec: 3 },
    BTCUSD: { label: 'BTC/USDT', name: 'Bitcoin', dec: 0 },
    ETHUSD: { label: 'ETH/USDT', name: 'Ethereum', dec: 2 },
    SOLUSD: { label: 'SOL/USDT', name: 'Solana', dec: 2 },
    XRPUSD: { label: 'XRP/USDT', name: 'XRP', dec: 4 },
    EURUSD: { label: 'EUR/USD', name: 'Euro', dec: 4 },
    GBPUSD: { label: 'GBP/USD', name: 'British pound', dec: 4 },
    USDJPY: { label: 'USD/JPY', name: 'Japanese yen', dec: 3 },
    AUDUSD: { label: 'AUD/USD', name: 'Australian dollar', dec: 4 },
    SPX:    { label: 'S&P 500', name: 'US 500 index', dec: 2 },
    NDX:    { label: 'Nasdaq 100', name: 'US tech index', dec: 2 },
    DJI:    { label: 'Dow 30', name: 'US blue chips', dec: 2 },
    DAX:    { label: 'DAX 40', name: 'German index', dec: 2 },
    AAPL:   { label: 'AAPL', name: 'Apple', dec: 2 },
    NVDA:   { label: 'NVDA', name: 'NVIDIA', dec: 2 },
    TSLA:   { label: 'TSLA', name: 'Tesla', dec: 2 },
    MSFT:   { label: 'MSFT', name: 'Microsoft', dec: 2 }
  };

  var SLIDES = [
    { key: 'metals',  title: 'Metals & Energy', ids: ['XAUUSD', 'XAGUSD', 'WTI', 'NATGAS'] },
    { key: 'crypto',  title: 'Crypto',          ids: ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'] },
    { key: 'forex',   title: 'Forex majors',    ids: ['EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD'] },
    { key: 'indices', title: 'Indices',         ids: ['SPX', 'NDX', 'DJI', 'DAX'] },
    { key: 'stocks',  title: 'US stocks',       ids: ['AAPL', 'NVDA', 'TSLA', 'MSFT'] }
  ];

  /* ---------- formatting ---------- */
  function nf(dec) {
    return new Intl.NumberFormat('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  function fmt(v, dec) { try { return nf(dec).format(v); } catch (e) { return v.toFixed(dec); } }
  function fmtPct(v) { return (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%'; }
  function dir(v) { return v > 0 ? 'up' : v < 0 ? 'down' : 'flat'; }

  /* ---------- theme-aware canvas colors ---------- */
  function cssVar(name, fallback) {
    var v = getComputedStyle(d.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  /* ---------- state ---------- */
  var DATA = null;        /* latest payload */
  var DATA_AT = 0;        /* Date.now() when payload arrived */
  var FETCH_OK = false;   /* last fetch succeeded */
  var lastPrice = {};     /* for tick flash */
  var cards = {};         /* id -> element refs */
  var heroRefs = null;

  /* ================= hero ================= */
  function initHero() {
    var price = d.getElementById('heroPrice');
    if (!price) return null;
    return {
      price: price,
      delta: d.getElementById('heroDelta'),
      src: d.getElementById('heroSrc'),
      cd: d.getElementById('heroCd'),
      wrap: d.getElementById('heroChartWrap'),
      cv: d.getElementById('heroChart'),
      svg: d.getElementById('heroStatic'),
      card: d.querySelector('.term-card'),
      tipHi: d.getElementById('heroHi'),
      tipLo: d.getElementById('heroLo'),
      tipChg: d.getElementById('heroChg'),
      tipPos: d.getElementById('heroPos')
    };
  }

  function drawHero() {
    if (!heroRefs || !DATA || !DATA.s || !DATA.s.XAUUSD) return;
    var cv = heroRefs.cv;
    var w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    var dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var s = DATA.s.XAUUSD;
    var q = DATA.q && DATA.q.XAUUSD;
    var accent = cssVar('--accent', '#c9d1da');
    var line = q && q.pc < 0 ? cssVar('--down', '#f23645') : cssVar('--up', '#0db387');
    var text = cssVar('--faint', '#5c6577');

    var hi = -Infinity, lo = Infinity, i;
    for (i = 0; i < s.length; i++) { if (s[i] > hi) hi = s[i]; if (s[i] < lo) lo = s[i]; }
    if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
    var padT = 10, padB = 16, padR = 46;
    var X = function (idx) { return (idx / (s.length - 1)) * (w - padR); };
    var Y = function (v) { return padT + (1 - (v - lo) / (hi - lo)) * (h - padT - padB); };

    /* golden pocket: 0.70 / 0.79 retracement of the visible swing */
    var up = s[s.length - 1] >= s[0];
    var f1 = up ? hi - (hi - lo) * 0.70 : lo + (hi - lo) * 0.70;
    var f2 = up ? hi - (hi - lo) * 0.79 : lo + (hi - lo) * 0.79;
    var y1 = Y(f1), y2 = Y(f2);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.12;
    ctx.fillRect(0, Math.min(y1, y2), w - padR, Math.abs(y2 - y1) || 2);
    ctx.globalAlpha = 0.75;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    [[y1, '0.70'], [y2, '0.79']].forEach(function (p) {
      ctx.beginPath(); ctx.moveTo(0, p[0]); ctx.lineTo(w - padR, p[0]); ctx.stroke();
      ctx.fillStyle = accent;
      ctx.font = '700 9px -apple-system,Segoe UI,Roboto,sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(p[1], w - padR - 4, p[0] - 3);
    });
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    /* area + line */
    var grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, line + '38');
    grad.addColorStop(1, line + '00');
    ctx.beginPath();
    ctx.moveTo(X(0), Y(s[0]));
    for (i = 1; i < s.length; i++) ctx.lineTo(X(i), Y(s[i]));
    ctx.strokeStyle = line;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.lineTo(X(s.length - 1), h);
    ctx.lineTo(X(0), h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    /* last price dot + right price tag */
    var lx = X(s.length - 1), ly = Y(s[s.length - 1]);
    ctx.beginPath(); ctx.arc(lx, ly, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = line; ctx.fill();
    ctx.beginPath(); ctx.arc(lx, ly, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = line; ctx.globalAlpha = 0.25; ctx.fill(); ctx.globalAlpha = 1;

    var tag = q ? fmt(q.p, META.XAUUSD.dec) : fmt(s[s.length - 1], 2);
    ctx.font = '700 10px -apple-system,Segoe UI,Roboto,sans-serif';
    var tw = ctx.measureText(tag).width + 10;
    var ty = Math.max(9, Math.min(h - 9, ly));
    ctx.fillStyle = line;
    ctx.globalAlpha = 0.16;
    ctx.fillRect(w - tw - 2, ty - 8, tw, 16);
    ctx.globalAlpha = 1;
    ctx.fillStyle = line;
    ctx.textAlign = 'right';
    ctx.fillText(tag, w - 7, ty + 3.5);

    /* faint right axis label of the swing low */
    ctx.fillStyle = text;
    ctx.font = '600 8.5px -apple-system,Segoe UI,Roboto,sans-serif';
    ctx.fillText('24h', w - 26, h - 3);
  }

  function updateHero() {
    if (!heroRefs || !DATA || !DATA.q) return;
    var q = DATA.q.XAUUSD;
    if (!q) return;
    var m = META.XAUUSD;
    var el = heroRefs.price;
    el.textContent = fmt(q.p, m.dec);
    if (heroRefs.delta) {
      var pc = q.pc == null ? 0 : q.pc;
      heroRefs.delta.textContent = fmtPct(pc);
      heroRefs.delta.classList.remove('up', 'down');
      heroRefs.delta.classList.add(dir(pc) === 'down' ? 'down' : 'up');
    }
    /* session range card — same series the spark draws, no extra fetch */
    if (DATA.s && DATA.s.XAUUSD) {
      var sr = DATA.s.XAUUSD, thi = -Infinity, tlo = Infinity, ti;
      for (ti = 0; ti < sr.length; ti++) { if (sr[ti] > thi) thi = sr[ti]; if (sr[ti] < tlo) tlo = sr[ti]; }
      if (thi > tlo && heroRefs.tipHi) {
        heroRefs.tipHi.textContent = fmt(thi, m.dec);
        if (heroRefs.tipLo) heroRefs.tipLo.textContent = fmt(tlo, m.dec);
        if (heroRefs.tipPos) {
          var tp = Math.max(0, Math.min(100, ((q.p - tlo) / (thi - tlo)) * 100));
          heroRefs.tipPos.style.left = tp.toFixed(1) + '%';
        }
      }
    }
    if (heroRefs.tipChg) {
      var tpc = q.pc == null ? 0 : q.pc;
      heroRefs.tipChg.textContent = fmtPct(tpc);
      heroRefs.tipChg.className = 'num ' + dir(tpc);
    }
    /* tick flash */
    var prev = lastPrice.XAUUSD;
    if (prev != null && q.p !== prev && heroRefs.card) {
      var cl = q.p > prev ? 'tick-up' : 'tick-down';
      heroRefs.card.classList.remove('tick-up', 'tick-down');
      void heroRefs.card.offsetWidth; /* restart animation */
      heroRefs.card.classList.add(cl);
    }
    lastPrice.XAUUSD = q.p;
    if (heroRefs.src) heroRefs.src.textContent = q.ds || '';
    if (DATA.s && DATA.s.XAUUSD && DATA.s.XAUUSD.length > 5) {
      if (heroRefs.wrap) heroRefs.wrap.classList.add('live');
      drawHero();
    }
  }

  /* countdown to the H1 close (cosmetic, client-side) */
  function tickCd() {
    if (!heroRefs || !heroRefs.cd) return;
    var now = new Date();
    var secs = 3600 - (now.getMinutes() * 60 + now.getSeconds());
    var mm = String(Math.floor(secs / 60)).padStart(2, '0');
    var ss = String(secs % 60).padStart(2, '0');
    heroRefs.cd.textContent = mm + ':' + ss;
  }

  /* ================= slideshow ================= */
  function buildSlideshow() {
    var root = d.getElementById('mkRoot');
    if (!root) return;
    var track = d.getElementById('mkTrack');
    var tabs = d.getElementById('mkTabs');
    if (!track || !tabs) return;

    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    if (reduced) root.classList.add('no-anim');

    SLIDES.forEach(function (sl, si) {
      var tab = d.createElement('button');
      tab.className = 'mk-tab' + (si === 0 ? ' active' : '');
      tab.type = 'button';
      tab.textContent = sl.title;
      tab.setAttribute('role', 'tab');
      tab.addEventListener('click', function () { go(si, true); });
      tabs.appendChild(tab);

      var slide = d.createElement('div');
      slide.className = 'mk-slide';
      slide.setAttribute('role', 'group');
      slide.setAttribute('aria-label', sl.title);
      var grid = d.createElement('div');
      grid.className = 'mk-grid';
      sl.ids.forEach(function (id) { grid.appendChild(makeCard(id)); });
      slide.appendChild(grid);
      track.appendChild(slide);
    });

    var idx = 0, timer = null, hold = false;
    var tabEls = [].slice.call(tabs.children);

    function go(i, user) {
      idx = (i + SLIDES.length) % SLIDES.length;
      track.style.transform = 'translateX(-' + (idx * 100) + '%)';
      tabEls.forEach(function (t, ti) { t.classList.toggle('active', ti === idx); });
      if (user) restart();
    }
    function restart() {
      if (timer) { clearInterval(timer); timer = null; }
      if (reduced) return;
      timer = setInterval(function () { if (!hold && !d.hidden) go(idx + 1); }, SLIDE_MS);
    }

    d.getElementById('mkPrev').addEventListener('click', function () { go(idx - 1, true); });
    d.getElementById('mkNext').addEventListener('click', function () { go(idx + 1, true); });

    /* pause on hover / focus / touch */
    ['mouseenter', 'focusin'].forEach(function (ev) { root.addEventListener(ev, function () { hold = true; }); });
    ['mouseleave', 'focusout'].forEach(function (ev) { root.addEventListener(ev, function () { hold = false; }); });
    root.addEventListener('touchstart', function () { hold = true; }, { passive: true });
    root.addEventListener('touchend', function () { hold = false; });

    /* swipe */
    var sx = null;
    root.addEventListener('pointerdown', function (e) { sx = e.clientX; });
    root.addEventListener('pointerup', function (e) {
      if (sx == null) return;
      var dx = e.clientX - sx; sx = null;
      if (Math.abs(dx) > 40) go(idx + (dx < 0 ? 1 : -1), true);
    });

    restart();
  }

  function makeCard(id) {
    var m = META[id];
    var card = d.createElement('div');
    card.className = 'mk-card';
    card.setAttribute('data-id', id);
    card.innerHTML =
      '<div class="mk-c-top"><span class="mk-sym">' + m.label + '</span>' +
      '<span class="mk-src" data-role="src">…</span></div>' +
      '<div class="mk-name">' + m.name + '</div>' +
      '<canvas class="mk-spark" data-role="spark" aria-hidden="true"></canvas>' +
      '<div class="mk-c-bot"><span class="mk-price num" data-role="price">—</span>' +
      '<span class="mk-chg num" data-role="chg">—</span>' +
      '<span class="mk-pop" aria-hidden="true">' +
      '<span class="mk-pop-row"><span>Session high</span><b class="num up" data-role="phi">—</b></span>' +
      '<span class="mk-pop-row"><span>Session low</span><b class="num down" data-role="plo">—</b></span>' +
      '<span class="mk-pop-bar"><i data-role="ppos"></i></span>' +
      '</span></div>';
    cards[id] = {
      el: card,
      src: card.querySelector('[data-role="src"]'),
      price: card.querySelector('[data-role="price"]'),
      chg: card.querySelector('[data-role="chg"]'),
      spark: card.querySelector('[data-role="spark"]'),
      phi: card.querySelector('[data-role="phi"]'),
      plo: card.querySelector('[data-role="plo"]'),
      ppos: card.querySelector('[data-role="ppos"]')
    };
    return card;
  }

  function drawSpark(id) {
    var c = cards[id];
    if (!c || !DATA || !DATA.s || !DATA.s[id]) return;
    var s = DATA.s[id];
    var cv = c.spark;
    var w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    var dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var q = DATA.q[id] || {};
    var col = q.pc < 0 ? cssVar('--down', '#f23645') : cssVar('--up', '#0db387');
    var hi = -Infinity, lo = Infinity, i;
    for (i = 0; i < s.length; i++) { if (s[i] > hi) hi = s[i]; if (s[i] < lo) lo = s[i]; }
    if (!(hi > lo)) { hi = lo + 1; }
    var pad = 3;
    var X = function (x) { return (x / (s.length - 1)) * w; };
    var Y = function (v) { return pad + (1 - (v - lo) / (hi - lo)) * (h - pad * 2); };

    var grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, col + '30');
    grad.addColorStop(1, col + '00');
    ctx.beginPath();
    ctx.moveTo(X(0), Y(s[0]));
    for (i = 1; i < s.length; i++) ctx.lineTo(X(i), Y(s[i]));
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.4;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.lineTo(X(s.length - 1), h);
    ctx.lineTo(X(0), h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }

  function updateCards() {
    if (!DATA || !DATA.q) return;
    Object.keys(cards).forEach(function (id) {
      var q = DATA.q[id], c = cards[id], m = META[id];
      if (!q) { c.src.textContent = 'delayed'; c.src.className = 'mk-src delayed'; return; }
      c.src.textContent = (q.src === 'oanda' ? 'OANDA' : q.src === 'binance' ? 'BINANCE' : 'YAHOO');
      c.src.className = 'mk-src src-' + q.src;
      c.price.textContent = fmt(q.p, m.dec);
      var pc = q.pc == null ? 0 : q.pc;
      c.chg.textContent = (pc > 0 ? '▲ ' : pc < 0 ? '▼ ' : '') + fmtPct(pc);
      c.chg.className = 'mk-chg num ' + dir(pc);
      /* tick flash */
      var prev = lastPrice[id];
      if (prev != null && q.p !== prev) {
        c.el.classList.remove('tick-up', 'tick-down');
        void c.el.offsetWidth;
        c.el.classList.add(q.p > prev ? 'tick-up' : 'tick-down');
      }
      lastPrice[id] = q.p;
      if (DATA.s && DATA.s[id]) {
        c.spark.style.display = '';
        drawSpark(id);
        /* session range popover — same series, no extra fetch */
        var sr = DATA.s[id], phi = -Infinity, plo = Infinity, si;
        for (si = 0; si < sr.length; si++) { if (sr[si] > phi) phi = sr[si]; if (sr[si] < plo) plo = sr[si]; }
        if (phi > plo) {
          if (c.phi) c.phi.textContent = fmt(phi, m.dec);
          if (c.plo) c.plo.textContent = fmt(plo, m.dec);
          if (c.ppos) c.ppos.style.left = Math.max(0, Math.min(100, ((q.p - plo) / (phi - plo)) * 100)).toFixed(1) + '%';
        }
      }
      else { c.spark.style.display = 'none'; }
    });
  }

  /* ================= edition mini prices ================= */
  function updateMinis() {
    if (!DATA || !DATA.q) return;
    [].slice.call(d.querySelectorAll('[data-live]')).forEach(function (el) {
      var id = el.getAttribute('data-live');
      var q = DATA.q[id], m = META[id];
      if (!q) return;
      var pc = q.pc == null ? 0 : q.pc;
      var arrow = pc > 0 ? '▲' : pc < 0 ? '▼' : '';
      el.innerHTML = fmt(q.p, m.dec) +
        ' <span class="mini-delta ' + dir(pc) + '">' + arrow + ' ' + fmtPct(pc) + '</span>';
    });
  }

  /* ================= screener mini preview (live, same payload) ================= */
  function updateScrViz() {
    if (!DATA || !DATA.q) return;
    [].slice.call(d.querySelectorAll('.sv-row')).forEach(function (row) {
      var id = row.getAttribute('data-sv');
      var q = DATA.q[id], m = META[id];
      /* a row whose feed is missing (locally or transiently) steps aside —
         only live values are shown */
      row.style.display = (q && m) ? '' : 'none';
      if (!q || !m) return;
      var px = row.querySelector('.sv-px');
      var chg = row.querySelector('.sv-chg');
      if (px) px.textContent = fmt(q.p, m.dec);
      if (chg) {
        var pc = q.pc == null ? 0 : q.pc;
        chg.textContent = fmtPct(pc);
        chg.className = 'sv-chg num ' + dir(pc);
      }
    });
  }

  /* ================= note / status ================= */
  function updateNote() {
    var txt = d.getElementById('mkNoteTxt');
    if (!txt) return;
    var dot = d.querySelector('#mkNote .live-dot');
    if (!FETCH_OK && !DATA) { txt.textContent = 'connecting to the feeds…'; return; }
    if (!FETCH_OK && DATA) {
      txt.textContent = 'feed hiccup — retrying, last prices below';
      if (dot) dot.classList.add('amber');
      return;
    }
    if (dot) dot.classList.remove('amber');
    var age = Math.round((Date.now() - DATA_AT) / 1000);
    if (age > 120) {
      txt.textContent = 'prices delayed — catching up automatically';
      if (dot) dot.classList.add('amber');
    } else {
      var src = DATA && DATA.q && DATA.q.XAUUSD ? DATA.q.XAUUSD.ds : '';
      txt.textContent = 'live · updated ' + age + 's ago' + (src ? ' · gold via ' + src.split(' · ')[0] : '');
    }
  }

  /* ================= polling ================= */
  function load() {
    if (d.hidden) { schedule(); return; }
    fetch('api/quote.php', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (j) {
        if (!j || !j.ok || !j.q) throw 0;
        DATA = j;
        DATA_AT = Date.now();
        FETCH_OK = true;
        updateHero(); updateCards(); updateMinis(); updateScrViz(); updateNote();
        schedule();
      })
      .catch(function () {
        FETCH_OK = false;
        updateNote();
        setTimeout(load, 15000);
      });
  }
  function schedule() {
    /* re-fetch after POLL_MS, plus a small jitter so visitors don't sync up */
    setTimeout(load, POLL_MS + Math.floor(Math.random() * 3000));
  }

  /* ================= boot ================= */
  heroRefs = initHero();
  buildSlideshow();
  tickCd();
  setInterval(tickCd, 1000);
  load();
  setInterval(updateNote, 5000);
  d.addEventListener('visibilitychange', function () {
    if (!d.hidden && DATA && Date.now() - DATA_AT > 15000) load();
  });

  /* redraw canvases when the theme flips or the viewport changes */
  try {
    new MutationObserver(function () {
      drawHero();
      Object.keys(cards).forEach(drawSpark);
    }).observe(d.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  } catch (e) {}
  var rT = null;
  window.addEventListener('resize', function () {
    clearTimeout(rT);
    rT = setTimeout(function () { drawHero(); Object.keys(cards).forEach(drawSpark); }, 150);
  });
})();
