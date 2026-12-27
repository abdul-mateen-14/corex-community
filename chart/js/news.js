/* =========================================================================
 * COREX Terminal — news.js
 * Economic news sidebar powered by the Forex Factory weekly calendar
 * (proxied server-side through api/news.php — no CORS, no caching).
 *
 * - Filters events to the currencies that actually move the selected
 *   asset (XAUUSD → USD, EURUSD → EUR + USD, EURJPY → EUR + JPY …).
 * - "Today" / "This week" toggle with live event counts — Today is a
 *   STRICT device-calendar-day filter, so it can never leak the rest
 *   of the week into the daily view.
 * - Actual / Forecast / Previous chips: the Actual chip is colored
 *   green/red when it beats/misses the forecast. Note: Forex Factory's
 *   public feed no longer publishes Actual values — the chip appears
 *   automatically whenever the feed starts sending them again.
 * - For gold instruments a pinned note explains how the listed USD
 *   events typically affect XAU.
 * - Auto-refreshes every 2 minutes and on symbol change.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  const root = document.getElementById('side-news');
  if (!root) return;

  const REFRESH_MS = 120000;

  const CURRENCIES = {
    'XAUUSD': ['USD'],
    'GC1!':   ['USD'],
    'CL1!':   ['USD'],
    'EURUSD': ['EUR', 'USD'],
    'GBPUSD': ['GBP', 'USD'],
    'USDJPY': ['USD', 'JPY'],
    'BTCUSD': ['USD'],
    'ETHUSD': ['USD'],
  };

  const IMPACT = {
    High:    { cls: 'hi', label: 'High' },
    Medium:  { cls: 'md', label: 'Med' },
    Low:     { cls: 'lo', label: 'Low' },
    Holiday: { cls: 'ho', label: 'Hol' },
  };

  const GOLD_NOTE =
    '<div class="news-note">' +
    '<b>Gold &amp; the U.S. dollar — </b>' +
    'Gold is priced in dollars, so the USD events above move XAU directly: ' +
    '<b>hotter-than-expected US data (CPI, NFP, strong PMIs)</b> lifts the dollar and ' +
    'usually <b>pressures gold down</b>, while <b>weak data or rate-cut signals (FOMC)</b> ' +
    'weaken the dollar and typically <b>push gold up</b>. Geopolitical risk and central-bank ' +
    'buying can override both. Expect the biggest swings around <b>High-impact</b> releases ' +
    'marked below.' +
    '</div>';

  let events = [];
  let updated = 0;
  let view = 'today';          // 'today' | 'week'
  let loadSeq = 0;
  let failed = false;
  let failMsg = '';

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  function currenciesFor(symId) {
    if (CURRENCIES[symId]) return CURRENCIES[symId];
    // category-page symbols: EURJPY → EUR + JPY, XAGUSD → USD, NAS100 → USD
    if (/^[A-Z]{6}$/.test(symId)) return [symId.slice(0, 3), symId.slice(3)];
    return ['USD'];
  }

  function eventDate(ev) {
    if (!ev.date) return null;
    const d = new Date(ev.date);
    return isNaN(d.getTime()) ? null : d;
  }

  function isToday(d) {
    const now = new Date();
    return d.getFullYear() === now.getFullYear() &&
           d.getMonth() === now.getMonth() &&
           d.getDate() === now.getDate();
  }

  function fmtTime(d) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function fmtDay(d) {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    if (isToday(d)) return 'Today';
    if (d >= tomorrow && d < new Date(tomorrow.getTime() + 86400000)) return 'Tomorrow';
    return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  }

  /** all events for this symbol's currencies, dated + sorted */
  function relevant() {
    const cur = currenciesFor(C.state.symbolId);
    return events
      .map((ev) => ({ ev: ev, d: eventDate(ev) }))
      .filter((x) => x.d !== null)
      .filter((x) => cur.indexOf(x.ev.country) !== -1)
      .sort((a, b) => a.d - b.d);
  }

  function filtered() {
    return relevant().filter((x) => (view === 'week' ? true : isToday(x.d)));
  }

  /** "7.23M" / "0.3%" / "-1.2" → number, for actual-vs-forecast compare */
  function parseNum(s) {
    if (!s) return null;
    const m = String(s).replace(/[, ]/g, '').match(/^(-?[\d.]+)([kmbt])?/i);
    if (!m) return null;
    let v = parseFloat(m[1]);
    if (!isFinite(v)) return null;
    const mult = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[(m[2] || '').toLowerCase()];
    return mult ? v * mult : v;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  function chip(cls, k, v) {
    return '<span class="ns-chip ' + cls + '"><b>' + k + '</b> ' + escapeHtml(v) + '</span>';
  }

  function render() {
    const sym = C.getSymbol(C.state.symbolId);
    const isGold = sym && (sym.id === 'XAUUSD' || sym.id === 'GC1!');
    const cur = currenciesFor(C.state.symbolId).join(' + ');
    const rel = relevant();
    const todayN = rel.filter((x) => isToday(x.d)).length;
    const weekN = rel.length;
    const rows = filtered();

    let html =
      '<div class="tf-head">' +
        '<div><div class="tf-sym">' + sym.id + ' news</div>' +
        '<div class="tf-sub">' + cur + ' · Forex Factory calendar</div></div>' +
        '<div class="tf-updated">' + (updated ? 'Upd ' + new Date(updated * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '') + '</div>' +
      '</div>' +
      '<div class="news-toggle">' +
        '<button class="nt-btn' + (view === 'today' ? ' active' : '') + '" data-v="today">Today <span class="nt-cnt">' + todayN + '</span></button>' +
        '<button class="nt-btn' + (view === 'week' ? ' active' : '') + '" data-v="week">This week <span class="nt-cnt">' + weekN + '</span></button>' +
      '</div>';

    if (isGold) html += GOLD_NOTE;

    if (failed) {
      html += '<div class="tf-error">' + escapeHtml(failMsg || 'News feed unavailable.') + '</div>';
    } else if (!rows.length) {
      html += '<div class="news-empty">No events ' + (view === 'today' ? 'today' : 'this week') +
              ' for ' + cur + '.' +
              (view === 'today' && weekN > 0 ? '<br>' + weekN + ' events later this week — check the This week tab.' : '') +
              '<br>New events appear here automatically.</div>';
    } else {
      let lastDay = '';
      html += '<div class="news-list">';
      for (const x of rows) {
        const day = fmtDay(x.d);
        if (day !== lastDay) {
          html += '<div class="news-day">' + day + '</div>';
          lastDay = day;
        }
        const imp = IMPACT[x.ev.impact] || IMPACT.Low;
        const stats = [];
        if (x.ev.actual) {
          const a = parseNum(x.ev.actual), f = parseNum(x.ev.forecast);
          let dir = '';
          if (a !== null && f !== null) {
            if (a > f) dir = 'up';       // released above forecast
            else if (a < f) dir = 'down'; // released below forecast
          }
          stats.push(chip('act' + (dir ? ' ' + dir : ''), 'A', x.ev.actual));
        }
        if (x.ev.forecast) stats.push(chip('', 'F', x.ev.forecast));
        if (x.ev.previous) stats.push(chip('', 'P', x.ev.previous));
        html +=
          '<div class="news-row">' +
            '<div class="news-time">' + fmtTime(x.d) + '</div>' +
            '<div class="news-main">' +
              '<div class="news-title">' + escapeHtml(x.ev.title) + '</div>' +
              (stats.length ? '<div class="news-stats">' + stats.join(' ') + '</div>' : '') +
            '</div>' +
            '<div class="news-side">' +
              '<span class="news-cur">' + escapeHtml(x.ev.country) + '</span>' +
              '<span class="news-imp ' + imp.cls + '" title="' + escapeHtml(x.ev.impact) + ' impact">' + imp.label + '</span>' +
            '</div>' +
          '</div>';
      }
      html += '</div>';
    }

    html +=
      '<div class="tf-note">Source: Forex Factory weekly calendar · times shown in your local timezone · ' +
      'Today counts only today\u2019s events · auto-refreshes every 2 min. ' +
      'A = Actual (colored vs forecast when the feed publishes it), F = Forecast, P = Previous.</div>';

    root.innerHTML = html;

    root.querySelectorAll('.nt-btn').forEach((b) => {
      b.addEventListener('click', () => {
        view = b.dataset.v;
        render();
      });
    });
  }

  function renderLoading() {
    root.innerHTML =
      '<div class="tf-head"><div><div class="tf-sym">News</div>' +
      '<div class="tf-sub">Forex Factory calendar</div></div></div>' +
      '<div class="tf-skel-block"><div class="tf-skel w60"></div><div class="tf-skel w40"></div><div class="tf-skel row"></div><div class="tf-skel row"></div><div class="tf-skel row"></div></div>';
  }

  // ------------------------------------------------------------------
  // Data
  // ------------------------------------------------------------------
  async function load() {
    const mySeq = ++loadSeq;
    try {
      const r = await C.fetchJSON(C.apiBase + 'news.php', 20000);
      if (mySeq !== loadSeq) return;
      if (!r.ok || !r.json || !r.json.ok || !Array.isArray(r.json.events)) {
        throw new Error((r.json && r.json.error) || 'Feed unavailable');
      }
      events = r.json.events;
      updated = r.json.updated;
      failed = false;
      failMsg = '';
    } catch (e) {
      if (mySeq !== loadSeq) return;
      failed = true;
      failMsg = String(e.message || e);
    }
    render();
  }

  // ------------------------------------------------------------------
  // Wiring
  // ------------------------------------------------------------------
  C.on('symbol-changed', () => { render(); });   // instant re-filter
  setInterval(load, REFRESH_MS);
  renderLoading();
  load();
})();
