/* =========================================================================
 * COREX Terminal — category.js
 * Boot for the market category pages (crypto / forex / commodities /
 * stocks): topbar category tabs, "All symbols" browser with search in
 * the left rail, star toggles wired to the shared watchlist.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  if (!C.category) return;
  const cat = C.category;
  const label = C.catalog ? C.catalog.label : cat;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  // Tab title — mirrors the curated static <title> in each category
  // page's head so the title a visitor ends up with matches the one a
  // search engine indexed. Falls back to the old pattern for any
  // category without a curated title.
  const TITLE_BY_CAT = {
    crypto: 'Live Crypto Charts',
    forex: 'Live Forex Charts',
    commodities: 'Live Commodities Charts',
    stocks: 'Live Stocks & Indices Charts'
  };
  document.title = 'CoreX — ' + (TITLE_BY_CAT[cat] || label + ' Charts');

  const catLabelEl = document.getElementById('bp-cat');
  if (catLabelEl) catLabelEl.textContent = label;

  // ------------------------------------------------------------------
  // Category tabs (top bar) — Terminal + the four market pages.
  // Links are relative: with <base href="../"> they resolve against the
  // app root (/chart/), no matter which page we are on.
  // ------------------------------------------------------------------
  const tabsHost = document.getElementById('cat-tabs');
  if (tabsHost) {
    let html = '<a class="cat-tab cat-home" href="" title="Back to the trading terminal">' +
      '<svg viewBox="0 0 24 24" width="13" height="13"><path d="M4 11l8-7 8 7M6.5 9.5V20h11V9.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '<span>Terminal</span></a>';
    for (const k of C.CATEGORIES) {
      html += '<a class="cat-tab' + (k.id === cat ? ' active' : '') + '" href="' + k.id + '/">' + k.label + '</a>';
    }
    tabsHost.innerHTML = html;
  }

  // ------------------------------------------------------------------
  // Symbol browser (rail) — search + grouped list of the full catalog
  // ------------------------------------------------------------------
  const rowsEl = document.getElementById('bp-rows');
  const searchEl = document.getElementById('bp-search');
  const countEl = document.getElementById('bp-count');
  const RENDER_CAP = 200;

  function renderRows() {
    if (!rowsEl) return;
    const q = (searchEl && searchEl.value ? searchEl.value : '').trim().toLowerCase();
    const list = C.SYMBOLS;
    if (countEl) {
      countEl.textContent = list.length.toLocaleString('en-US') +
        (cat === 'crypto' ? ' pairs' : ' symbols');
    }

    // match on id + base-asset name ("Ethereum / TetherUS" → "Ethereum")
    // so the quote leg (TetherUS contains "eth"!) never floods results
    const baseName = (s) => String(s.name || '').split(' / ')[0].toLowerCase();
    const rank = (s) => {
      const id = s.id.toLowerCase();
      if (id.indexOf(q) === 0) return 0;
      if (id.indexOf(q) !== -1) return 1;
      return 2;
    };

    const groups = [];
    const byGroup = new Map();
    let matched = 0;
    for (const s of list) {
      if (q && s.id.toLowerCase().indexOf(q) === -1 && baseName(s).indexOf(q) === -1) continue;
      matched++;
      if (!byGroup.has(s.group)) {
        const arr = [];
        byGroup.set(s.group, arr);
        groups.push(s.group);
        arr.push(s);
      } else {
        byGroup.get(s.group).push(s);
      }
    }
    // prefix matches first inside every group
    for (const g of groups) byGroup.get(g).sort((a, b) => rank(a) - rank(b));

    if (!matched) {
      rowsEl.innerHTML = '<div class="bp-empty">No match for “' + esc(q) + '”</div>';
      return;
    }

    let html = '';
    let shown = 0;
    outer:
    for (const g of groups) {
      const arr = byGroup.get(g);
      html += '<div class="bp-group">' + esc(g) + '</div>';
      for (const s of arr) {
        if (shown >= RENDER_CAP) {
          html += '<div class="bp-more">Refine the search to see the remaining ' +
            (matched - shown).toLocaleString('en-US') + '</div>';
          break outer;
        }
        const id = esc(s.id);
        const on = C.watch && C.watch.has(s.id);
        html +=
          '<div class="bp-row" role="button" tabindex="0" data-sym="' + id + '">' +
            '<span class="bp-txt"><span class="bp-id">' + id + '</span>' +
            '<span class="bp-name">' + esc(s.name) + '</span></span>' +
            '<span class="bp-star' + (on ? ' on' : '') + '" role="button" tabindex="-1" ' +
            'title="' + (on ? 'Remove from watchlist' : 'Add to watchlist') + '">' + (on ? '★' : '☆') + '</span>' +
          '</div>';
        shown++;
      }
    }
    rowsEl.innerHTML = html;

    rowsEl.querySelectorAll('.bp-row').forEach((row) => {
      const id = row.dataset.sym;
      row.addEventListener('click', () => {
        if (C.getSymbol(id)) C.setSymbol(id);
        const chartTab = document.querySelector('#mobile-tabs button[data-view="chart"]');
        if (chartTab && window.innerWidth <= 900) chartTab.click();
      });
      const star = row.querySelector('.bp-star');
      if (star) star.addEventListener('click', (ev) => {
        ev.stopPropagation();
        C.watch.toggle(id, cat);
        const on = C.watch.has(id);
        // full-list no-op: add() already toasted "full" — star just stays
        star.classList.toggle('on', on);
        star.textContent = on ? '★' : '☆';
      });
    });
  }

  if (rowsEl) {
    let deb = null;
    if (searchEl) {
      searchEl.addEventListener('input', () => {
        if (deb) clearTimeout(deb);
        deb = setTimeout(renderRows, 90);
      });
      searchEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          // open the first match directly from the search box
          const first = rowsEl.querySelector('.bp-row');
          if (first) { first.click(); searchEl.blur(); }
        } else if (e.key === 'Escape') { searchEl.value = ''; renderRows(); searchEl.blur(); }
      });
    }
    C.on('catalog-changed', renderRows);
    C.on('watch-changed', renderRows);
    renderRows();
  }

  // ------------------------------------------------------------------
  // Symbol button (top bar) — opens a real dropdown so assets can be
  // switched directly from the header even when the left rail is closed
  // (previously the button only focused the rail search, which looked
  // broken whenever the sidebar was collapsed). On mobile the
  // full-screen Symbols browser stays the better picker.
  // ------------------------------------------------------------------
  const symbolBtn = document.getElementById('symbol-btn');
  const symbolMenu = document.getElementById('symbol-menu');
  const MENU_CAP = 120;

  function focusSearch() {
    if (window.innerWidth <= 900) {
      const tab = document.querySelector('#mobile-tabs button[data-view="symbols"]');
      if (tab) tab.click();
    }
    if (searchEl) {
      setTimeout(() => { try { searchEl.focus(); } catch (e) { /* ignore */ } }, 60);
    }
  }

  function baseName(s) {
    return String(s.name || '').split(' / ')[0].toLowerCase();
  }

  function renderMenuRows() {
    if (!symbolMenu) return;
    const rowsEl = symbolMenu.querySelector('.menu-rows');
    const searchElM = symbolMenu.querySelector('.menu-search input');
    if (!rowsEl) return;
    const q = (searchElM && searchElM.value ? searchElM.value : '').trim().toLowerCase();
    const groups = [];
    const byGroup = new Map();
    let matched = 0;
    for (const s of C.SYMBOLS) {
      if (q && s.id.toLowerCase().indexOf(q) === -1 && baseName(s).indexOf(q) === -1) continue;
      matched++;
      if (!byGroup.has(s.group)) {
        const arr = [];
        byGroup.set(s.group, arr);
        groups.push(s.group);
        arr.push(s);
      } else {
        byGroup.get(s.group).push(s);
      }
    }
    if (!matched) {
      rowsEl.innerHTML = '<div class="bp-empty">No match for \u201C' + esc(q) + '\u201D</div>';
      return;
    }
    let html = '';
    let shown = 0;
    let capped = false;
    outer:
    for (const g of groups) {
      html += '<div class="menu-group"><div class="menu-group-title">' + esc(g) + '</div>';
      for (const s of byGroup.get(g)) {
        if (shown >= MENU_CAP) { capped = true; break outer; }
        const on = s.id === C.state.symbolId;
        html += '<button class="menu-item' + (on ? ' active' : '') + '" role="option" data-sym="' + esc(s.id) + '">' +
          '<span class="mi-id">' + esc(s.id) + '</span>' +
          '<span class="mi-name">' + esc(s.name) + '</span></button>';
        shown++;
      }
      html += '</div>';
    }
    if (capped) {
      html += '<div class="bp-more">Refine the search to see the remaining ' +
        (matched - shown).toLocaleString('en-US') + '</div>';
    }
    rowsEl.innerHTML = html;
  }

  function buildMenuSkeleton() {
    if (!symbolMenu || symbolMenu.dataset.built) return;
    symbolMenu.innerHTML =
      '<div class="menu-search">' +
        '<svg viewBox="0 0 24 24" width="13" height="13"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
        '<input type="text" placeholder="Search ' + esc(label) + '\u2026" autocomplete="off" spellcheck="false" aria-label="Search symbols" />' +
      '</div>' +
      '<div class="menu-rows"></div>';
    symbolMenu.dataset.built = '1';
    const searchElM = symbolMenu.querySelector('.menu-search input');
    let deb = null;
    searchElM.addEventListener('input', () => {
      if (deb) clearTimeout(deb);
      deb = setTimeout(renderMenuRows, 90);
    });
    searchElM.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        // open the first match directly from the search box
        const first = symbolMenu.querySelector('.menu-rows .menu-item');
        if (first) first.click();
      } else if (e.key === 'Escape') toggleMenu(false);
    });
    symbolMenu.querySelector('.menu-rows').addEventListener('click', (e) => {
      const item = e.target.closest('.menu-item');
      if (!item) return;
      if (C.getSymbol(item.dataset.sym)) C.setSymbol(item.dataset.sym);
      toggleMenu(false);
    });
  }

  function toggleMenu(force) {
    if (!symbolMenu) return;
    const show = force !== undefined ? force : symbolMenu.hidden;
    if (show) {
      buildMenuSkeleton();
      renderMenuRows();
      const searchElM = symbolMenu.querySelector('.menu-search input');
      if (searchElM) setTimeout(() => { try { searchElM.focus(); } catch (e) { /* ignore */ } }, 50);
    }
    symbolMenu.hidden = !show;
    symbolBtn.setAttribute('aria-expanded', String(show));
  }

  if (symbolBtn && symbolMenu) {
    symbolBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.innerWidth <= 900) { focusSearch(); return; }
      toggleMenu();
    });
    document.addEventListener('click', (e) => {
      if (!symbolMenu.hidden && !symbolMenu.contains(e.target) && !symbolBtn.contains(e.target)) toggleMenu(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !symbolMenu.hidden) toggleMenu(false);
    });
  }
  C.on('catalog-changed', () => { if (symbolMenu && !symbolMenu.hidden) renderMenuRows(); });

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    // v59 — shared-viewer pages never offer asset switching (the worker
    // marks them with html.cx-viewer; the chrome is hidden there too)
    if (document.documentElement.classList.contains('cx-viewer')) return;
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      // desktop: the dropdown (with its own search) · mobile: the browser
      if (window.innerWidth > 900 && symbolMenu) toggleMenu(true);
      else focusSearch();
    }
  });

  // brief pulse of the watchlist add-button when the symbol changes
  C.on('symbol-changed', () => {
    const add = document.getElementById('watch-add');
    if (!add) return;
    add.classList.remove('pulse');
    void add.offsetWidth; // restart animation
    add.classList.add('pulse');
  });
})();
