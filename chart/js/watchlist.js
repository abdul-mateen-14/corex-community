/* =========================================================================
 * COREX Terminal — watchlist.js
 * Persistent star-list of instruments (localStorage cx.watch.v1), shared
 * across all market pages. Rendered in the left rail of the category
 * pages; rows paint live prices through the shared data-railprice hooks.
 *
 *  COREX.watch = { all(), has(), add(), remove(), toggle(), applyToCatalog() }
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  const KEY = 'cx.watch.v1';
  const MAX = 80;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function load() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || '[]');
      if (Array.isArray(v)) {
        return v.filter((e) => e && typeof e.id === 'string' && typeof e.cat === 'string')
          .slice(0, MAX);
      }
    } catch (e) { /* ignore */ }
    return [];
  }
  let entries = load();
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(entries)); } catch (e) { /* quota */ }
  }

  function mark(id, on) {
    const s = C.getSymbol(id);
    if (s) s.watch = !!on;
  }

  C.watch = {
    all() { return entries.slice(); },
    count(cat) { return entries.filter((e) => !cat || e.cat === cat).length; },
    has(id) { return entries.some((e) => e.id === id); },
    add(id, cat) {
      if (!id || !cat || this.has(id)) return false;
      if (entries.length >= MAX) {
        if (C.ui && C.ui.toast) C.ui.toast('Watchlist is full (80) — remove one first');
        return false;
      }
      entries.push({ id: id, cat: cat });
      mark(id, true);
      save();
      C.emit('watch-changed', { id: id, added: true });
      return true;
    },
    remove(id) {
      const before = entries.length;
      entries = entries.filter((e) => e.id !== id);
      if (entries.length === before) return false;
      mark(id, false);
      save();
      C.emit('watch-changed', { id: id, added: false });
      return true;
    },
    toggle(id, cat) { return this.has(id) ? (this.remove(id), false) : this.add(id, cat); },
    /** flag catalog entries so data.js polls/streams exactly these */
    applyToCatalog() {
      const set = new Set(entries.map((e) => e.id));
      for (const s of C.SYMBOLS) s.watch = set.has(s.id);
    },
  };

  // ------------------------------------------------------------------
  // Rail panel (category pages only)
  // ------------------------------------------------------------------
  const panel = document.getElementById('watch-panel');
  if (!panel || !C.category) return;

  const cat = C.category;

  function rowHtml(e) {
    const s = C.getSymbol(e.id);
    const id = esc(e.id);
    const name = s ? s.name : e.id;
    return (
      '<div class="wl-row" role="button" tabindex="0" data-sym="' + id + '">' +
        '<span class="wl-star on">★</span>' +
        '<span class="wl-txt"><span class="wl-id">' + id + '</span>' +
        '<span class="wl-name">' + esc(name) + '</span></span>' +
        '<span class="rr-right"><span class="rr-price" data-railprice="' + id + '">—</span>' +
        '<span class="rr-chg" data-railchg="' + id + '"></span></span>' +
        '<span class="wl-x" role="button" tabindex="-1" title="Remove from watchlist">✕</span>' +
      '</div>'
    );
  }

  function render() {
    const mine = entries.filter((e) => e.cat === cat);
    const others = entries.length - mine.length;
    const addBtn = document.getElementById('watch-add');
    const activeWatched = C.watch.has(C.state.symbolId);
    if (addBtn) {
      addBtn.classList.toggle('on', activeWatched);
      addBtn.textContent = activeWatched ? '★' : '☆';
      addBtn.title = activeWatched
        ? 'Remove ' + C.state.symbolId + ' from the watchlist'
        : 'Add ' + C.state.symbolId + ' to the watchlist';
    }
    let html = '';
    if (!mine.length) {
      html = '<div class="wl-empty">★ Star instruments to pin them here — they sync across every market page.</div>';
    } else {
      html = mine.map(rowHtml).join('');
    }
    if (others > 0) {
      html += '<div class="wl-more">' + others + ' more on the other market pages</div>';
    }
    panel.innerHTML =
      '<div class="wl-head"><span class="wl-title">Watchlist</span>' +
      '<span class="wl-count"' + (mine.length >= 80 ? ' title="Watchlist limit reached — remove one to add more"' : '') + '>' + mine.length + '/80</span>' +
      '<button id="watch-add" class="wl-add' + (activeWatched ? ' on' : '') + '" type="button" aria-label="Toggle watchlist">' +
      (activeWatched ? '★' : '☆') + '</button></div>' +
      '<div class="wl-rows">' + html + '</div>';

    const rows = panel.querySelectorAll('.wl-row');
    rows.forEach((row) => {
      const id = row.dataset.sym;
      row.addEventListener('click', () => {
        if (C.getSymbol(id)) C.setSymbol(id);
        const chartTab = document.querySelector('#mobile-tabs button[data-view="chart"]');
        if (chartTab && window.innerWidth <= 900) chartTab.click();
      });
      const x = row.querySelector('.wl-x');
      if (x) x.addEventListener('click', (ev) => {
        ev.stopPropagation();
        C.watch.remove(id);
        if (C.ui && C.ui.toast) C.ui.toast(id + ' removed from watchlist');
      });
    });
    const add = document.getElementById('watch-add');
    if (add) add.addEventListener('click', () => {
      const had = C.watch.has(C.state.symbolId);
      C.watch.toggle(C.state.symbolId, cat);
      const hasNow = C.watch.has(C.state.symbolId);
      // Only toast on a real state change: toggle() is a silent no-op when
      // the list is full (add() already raises its own "full" toast), and
      // it also returns false for a successful removal — never key the
      // message off its return value.
      if (hasNow !== had && C.ui && C.ui.toast) {
        C.ui.toast(hasNow
          ? C.state.symbolId + ' added to watchlist'
          : C.state.symbolId + ' removed from watchlist');
      }
    });
  }

  // live paint handled by ui.js via [data-railprice] — nothing to do here
  C.on('watch-changed', render);
  C.on('catalog-changed', () => { C.watch.applyToCatalog(); render(); });
  C.on('symbol-changed', render);

  // boot: flag watched catalog entries (data.js reads s.watch), then draw
  C.watch.applyToCatalog();
  render();
  C.emit('watch-changed', null);
})();
