/* =========================================================================
 * COREX Terminal — share.js
 * Live shared charts — "Active analyzed charts" (v54)
 * ---------------------------------------------------------------------------
 * A signed-in user can publish their CURRENT chart as a live link:
 *     /chart/{light|dark}/{handle}-{asset}     (→ ?share={handle}-{asset})
 * Anyone opening the link gets the same terminal on the same asset at the
 * same timeframe — real-time prices stream in the VISITOR'S own feed (the
 * chart is never a frozen snapshot) — with the owner's drawings drawn on a
 * read-only overlay layer that stays in sync.
 *
 * Rules (enforced again server-side in the Cloudflare share worker —
 * corex-share.pages.dev, D1-backed; /api/share.php on the web host ships the
 * same contract as a fallback):
 *   - one active share per asset per handle
 *   - max 3 active shares per user — sharing a 4th asset requires closing
 *     one from the list first
 *   - a share stays published until its owner closes it; the viewer badge
 *     shows an honest "last sync" so a share whose owner left is never
 *     presented as live (prices still stream from the visitor's own feed).
 *
 * v54.3 — the pretty URL form /chart/{ed}/{slug} relied on the root
 * .htaccess rewrite and probed for it; v56 moves the whole sharing surface
 * to Cloudflare: the share worker (corex-share.pages.dev) now HOSTS the
 * viewer page for /chart/{ed}/{slug} (plus a /feed candle proxy), so every
 * link the panel copies/opened resolves on any device — no host rewrite
 * dependency, no probing, no "pages do not exist" breakage. The ?share=…
 * form keeps working inside the terminal for old links, and the site 404
 * page still rescues /chart/… paths to the viewer.
 *
 * OWNER:
 *   - the share secret is DERIVED from the cloud session key (SHA-256),
 *     so any signed-in device of the same account can update or close the
 *     share without a separate vault; the server only ever stores the hash.
 *   - while the owner has the shared asset open, edits upload within ~2.5 s
 *     and a 20 s heartbeat refreshes the "last sync" clock. Opening an
 *     asset that is already shared resumes syncing automatically.
 *
 * VIEWER:
 *   - boots straight onto the shared asset/timeframe, injects the
 *     instrument definition into the runtime catalog (never persisted on
 *     the visitor's device), and renders the owner's drawings through the
 *     read-only shared layer in drawings.js (all 17 tool types, full
 *     fidelity — it is the same renderer, minus the edit affordances).
 *
 * PRIVACY: viewers fetch nothing but the published payload; owners send
 * handle + drawings + timeframe only. No IP/UA/cookies are stored by the
 * endpoint (see share.php header).
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  if (!C || C.isEmbed) return;

  /* ------------------------------ config ------------------------------ */

  /* v58 single terminal — the THEME decides the edition-scoped bits: which
     palette key the owner settings mirror reads, the /chart/{ed}/{slug}
     link prefix the share worker routes on, and the announced edition.
     The registry is unified — one share list for both themes (theme.js
     migrates the old corexdark_shares_v1 on first run). */
  function curEd() {
    return (window.CXTheme && window.CXTheme.get()) === 'dark' ? 'dark' : 'light';
  }
  const DARK = curEd() === 'dark';            // boot-time snapshot (legacy reads below)
  const EDITION = DARK ? 'dark' : 'light';
  const REG_KEY = 'corex_shares_v1';
  const DRAW_KEY = 'corex_drawings_v1';
  /* v54.1 — the share backend lives on Cloudflare (corex-share.pages.dev,
   * D1-backed Pages worker) so sharing never depends on the web host's PHP
   * availability or bot walls. The worker accepts `action` from the query
   * string OR the JSON body — we send both, because the v54.0 PHP backend
   * read only $_GET['action'] while this file posted the action inside the
   * body, so every owner POST fell through to "unknown action". */
  const API = 'https://corex-share.pages.dev/api';
  /* v56 — the share viewer is HOSTED on the share worker; links always work */
  const CF_VIEWER = 'https://corex-share.pages.dev';
  const VIEW_MS = 10000;      // viewer poll
  const BEAT_MS = 45000;      // owner heartbeat while the shared asset is open
                              // (45 s keeps the D1 free-tier write budget
                              // comfortable; the viewer "stale" flag flips at 5 min)
  const PUSH_DEBOUNCE = 2500; // owner edit -> upload debounce
  const STALE_MS = 300000;    // mirrors CX_STALE_SEC (worker + share.php)

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }
  /* v59.3 — creator verification seal. A share is stamped `verified` when
   * its owner announced with a handle proof (HMAC from the Cloud sync
   * accounts worker) — viewers can trust @handle is that account. The gold
   * seal renders next to @handle in the sync badge, the owner panel and
   * the share list; --gold follows the theme (amber on light, bright gold
   * on dark). */
  const SEAL_SVG =
    '<svg class="v-seal" viewBox="0 0 24 24" aria-label="Verified creator" role="img">' +
    '<circle cx="12" cy="12" r="10" fill="currentColor"/>' +
    '<path d="M7.6 12.4l2.9 2.9 5.9-6.2" fill="none" stroke="#0b0d12" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function seal(on) { return on ? SEAL_SVG : ''; }
  function toast(msg, ms) {
    try { if (C.ui && C.ui.toast) C.ui.toast(msg, ms); } catch (e) { /* non-fatal */ }
  }

  /* --------------------------- slug + registry ------------------------ */

  function slugFromUrl() {
    try {
      const q = new URLSearchParams(location.search);
      let s = (q.get('share') || '').toLowerCase().trim();
      if (!s) {
        const p = location.pathname;
        let m = /^\/chart\/(light|dark)\/([a-z0-9_.-]{1,64})\/?$/.exec(p);   // legacy edition form
        if (m) s = m[2];
        else {
          m = /^\/chart\/([a-z0-9_.-]{1,64})\/?$/.exec(p);                   // v58 single form
          // v59 FIX — the slug must not be one of the terminal's own folders:
          // /chart/commodities/ is a REAL page, not a share. When the category
          // names were treated as slugs every category page booted "viewer
          // mode" and showed the "Share closed or not found" pill in its top
          // bar. The list mirrors the worker's CHART_RESERVED.
          if (m && CHART_PAGE_RESERVED.indexOf(m[1]) === -1) s = m[1];
        }
      }
      return /^[a-z0-9_.-]{1,64}$/.test(s) ? s : '';   // dash = handle-asset separator
    } catch (e) { return ''; }
  }
  /* terminal folders / files that can never be share slugs (v59) */
  const CHART_PAGE_RESERVED = [
    'light', 'dark', 'index.html', 'embed.html', 'widget.js', 'sw.js',
    'api', 'assets', 'css', 'js', 'vendor', 'docs', 'tools',
    'crypto', 'forex', 'commodities', 'stocks', 'heatmap',
  ];
  function slugFor(symId) {
    const h = handle();
    return h ? h + '-' + String(symId).toLowerCase() : '';
  }
  function shareUrl(slug) {
    return CF_VIEWER + '/chart/' + slug;   // v58 — single path; the theme rides the share payload
  }
  /* v56 — share links point at the dedicated Cloudflare viewer
   * (corex-share.pages.dev/chart/{slug}; v58 dropped the edition prefix —
   * the owner's theme travels in the share payload and the viewer boots in
   * it automatically). The viewer ships with the share worker, so links
   * always resolve. Kept async: callers already await it, and a future
   * fallback form can slot in without touching every call site. */
  function bestShareUrl(slug) {
    return Promise.resolve(shareUrl(slug));
  }
  function handle() {
    const s = session();
    return s ? String(s.handle || '') : '';
  }
  function session() {
    try { return (window.CoreXCloud && CoreXCloud.session()) || null; } catch (e) { return null; }
  }
  /* v55 — handle proof: the share worker rejects NEW share claims without a
   * short-lived HMAC proof minted by the Cloud sync accounts worker
   * (corex-relay POST /v1/share-proof, Bearer session token). The proof
   * binds the handle to a REAL account, so a viewer can trust that @handle
   * is that account and not a squatter. announce() always attaches one
   * when it can mint it; if the relay is unreachable the announce still
   * goes out proofless — refreshing an existing share keeps working and a
   * genuinely-required proof comes back as a 403 the panel explains. */
  async function mintProof() {
    const s = session();
    if (!s || !s.token) return null;
    let base = '';
    try { base = (window.CoreXCloud && CoreXCloud.relayBase) || ''; } catch (e) { base = ''; }
    if (!/^https:\/\//.test(base)) return null;
    try {
      const r = await fetch(base + '/v1/share-proof', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + String(s.token).slice(0, 512) },
      });
      const j = await r.json().catch(() => null);
      if (j && j.ok && j.proof && j.exp) return { proof: String(j.proof), exp: Number(j.exp) };
    } catch (e) { /* relay unreachable — announce may still pass pre-grace */ }
    return null;
  }
  /** Deterministic per-slug share secret — derived from the user's own
   *  cloud session AES key. Any signed-in device of the same account can
   *  recompute it; the server only ever stores SHA-256(secret). */
  async function secretFor(slug) {
    const s = session();
    if (!s || !s.k) return null;
    try {
      const h = await CoreXCloud.sha256Hex('corex-share-v1|' + s.k + '|' + slug);
      return h ? h.slice(0, 48) : null;
    } catch (e) { return null; }
  }
  function reg() {
    try { return JSON.parse(localStorage.getItem(REG_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveReg(r) {
    try { localStorage.setItem(REG_KEY, JSON.stringify(r)); } catch (e) { /* quota */ }
  }

  async function call(body) {
    // cross-origin POST — text/plain is a CORS-safelisted content type, so
    // this stays a simple request (no preflight); the worker answers with
    // Access-Control-Allow-Origin: * (auth is the per-slug secret, no cookies)
    const r = await fetch(API + '?action=' + encodeURIComponent(body.action || ''), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => null);
    if (!j) throw new Error('unreachable');
    if (!j.ok) {
      const err = new Error(j.error || ('http_' + r.status));
      err.code = j.error;
      err.data = j;
      throw err;
    }
    return j;
  }

  /* ------------------------------ owner ------------------------------- */

  function drawingsJson(symId) {
    try {
      const store = JSON.parse(localStorage.getItem(DRAW_KEY) || '{}');
      const arr = store[symId];
      return JSON.stringify(Array.isArray(arr) ? arr : []);
    } catch (e) { return '[]'; }
  }
  /* v57 — the owner's LOOK ships with the share so a viewer opens the
   * exact same terminal: candle palette (the Paint picks chart.js reads
   * at boot) + chart type + the active indicator set. Read straight from
   * the same localStorage stores the terminal itself reads at boot — no
   * new coupling, and the worker re-validates everything server-side. */
  function paletteJson() {
    try {
      const raw = localStorage.getItem((curEd() === 'dark' ? 'corexdark_' : 'corex_') + 'palette_v1');
      const p = raw ? JSON.parse(raw) : null;
      return (p && typeof p === 'object' && p.bg && p.up && p.down && p.line) ? p : null;
    } catch (e) { return null; }
  }
  function settingsJson() {
    return JSON.stringify({ chartType: C.state.chartType, palette: paletteJson() });
  }
  function indicatorsJson() {
    try { return JSON.stringify(JSON.parse(localStorage.getItem('cx.indicators.v2') || '[]')); }
    catch (e) { return '[]'; }
  }
  function payloadFor(symId) {
    const sym = C.getSymbol(symId);
    if (!sym) return null;
    return {
      slug: slugFor(symId),
      sym: sym,
      tf: C.state.tf,
      drawings: drawingsJson(symId),
      settings: settingsJson(),
      indicators: indicatorsJson(),
    };
  }
  function signature(pl) { return pl.tf + '|' + pl.drawings + '|' + pl.settings + '|' + pl.indicators; }

  let pushing = false;
  let lastSig = {};      // slug -> last accepted signature (avoids payload churn)
  let beatTimer = null;
  let editTimer = null;

  async function announceAsset(symId) {
    const s = session();
    if (!s) { openCloud(); return { ok: false, code: 'signed_out' }; }
    const pl = payloadFor(symId);
    if (!pl || !pl.slug) return { ok: false, code: 'bad_sym' };
    const secret = await secretFor(pl.slug);
    if (!secret) { toast('Sign in to Cloud sync first — the share link is named after your handle.'); openCloud(); return { ok: false, code: 'signed_out' }; }
    const pf = await mintProof();
    const j = await call(Object.assign({
      action: 'announce', handle: s.handle, secret: secret, edition: curEd(),
      sym: pl.sym, tf: pl.tf, drawings: pl.drawings,
      settings: pl.settings, indicators: pl.indicators,
    }, pf ? { proof: pf.proof, exp: pf.exp } : {}));
    const url = await bestShareUrl(pl.slug);
    const r = reg();
    r[pl.slug] = { symId: symId, tf: pl.tf, created: Date.now(), url: url };
    saveReg(r);
    lastSig[pl.slug] = signature(pl);
    return { ok: true, slug: pl.slug, url: url };
  }

  async function beatSlug(slug, withPayload) {
    const s = session();
    if (!s) return;
    const secret = await secretFor(slug);
    if (!secret) return;
    const body = { action: 'beat', handle: s.handle, secret: secret, slug: slug };
    if (withPayload) {
      const regd = reg()[slug];
      if (regd && regd.symId) {
        const pl = payloadFor(regd.symId);
        if (pl) {
          body.tf = pl.tf;
          body.drawings = pl.drawings;
          body.settings = pl.settings;
          body.indicators = pl.indicators;
          lastSig[slug] = signature(pl);
        }
      }
    }
    await call(body);
  }

  async function closeSlug(slug) {
    const s = session();
    if (!s) return;
    const secret = await secretFor(slug);
    if (!secret) return;
    try { await call({ action: 'close', handle: s.handle, secret: secret, slug: slug }); } catch (e) { /* already gone */ }
    const r = reg();
    delete r[slug];
    saveReg(r);
    delete lastSig[slug];
  }

  async function syncList() {
    const s = session();
    if (!s) return [];
    try {
      const r = await fetch(API + '?action=list&handle=' + encodeURIComponent(s.handle), { cache: 'no-store' });
      const j = await r.json().catch(() => null);
      if (j && j.ok && Array.isArray(j.shares)) {
        // v59.3 — remember whether THIS handle carries the verified seal so
        // the panel can show it before/without any row iterating
        myVerified = !!j.verified || j.shares.some((sh) => sh && sh.verified);
        return j.shares;
      }
    } catch (e) { /* offline — fall back to the registry */ }
    // graceful fallback: the local registry at least shows what THIS device shared
    const r = reg();
    return Object.keys(r).map((slug) => ({
      slug: slug, sym: String(r[slug].symId || '').toUpperCase(), tf: r[slug].tf || '',
      updated: r[slug].created || 0, stale: (Date.now() - (r[slug].created || 0)) > STALE_MS,
    }));
  }
  let myVerified = false;   // v59.3 — does the signed-in handle have the creator seal?

  function openCloud() {
    const btn = document.getElementById('cloud-btn');
    if (btn) btn.click();
  }

  function currentAssetShared() {
    const slug = slugFor(C.state.symbolId);
    if (!slug) return false;
    return !!reg()[slug];
  }

  function scheduleEditPush() {
    if (!currentAssetShared()) return;
    if (editTimer) clearTimeout(editTimer);
    editTimer = setTimeout(() => {
      editTimer = null;
      const slug = slugFor(C.state.symbolId);
      if (slug) beatSlug(slug, true).catch(() => { /* next heartbeat retries */ });
    }, PUSH_DEBOUNCE);
  }

  function beatLoopTick() {
    const slug = slugFor(C.state.symbolId);
    if (!slug || !currentAssetShared()) return;
    const pl = payloadFor(C.state.symbolId);
    const changed = !!(pl && lastSig[slug] && signature(pl) !== lastSig[slug]);
    beatSlug(slug, changed || !lastSig[slug]).catch(() => { /* unreachable — retry next tick */ });
  }

  /* ------------------------------ viewer ------------------------------ */

  const viewer = { on: false, slug: '', handle: '', v: -1, hidden: false, pollTimer: null, badge: null, verified: false };

  function injectSymbol(def) {
    if (C.getSymbol(def.id)) return true;
    // runtime-only injection — the visitor's own instrument list on disk is
    // never modified (COREX.symbols.add would persist it)
    if (!C.SYMBOLS.some((s) => s.id === def.id)) C.SYMBOLS.push(def);
    if (C.GROUPS && def.group && C.GROUPS.indexOf(def.group) === -1) C.GROUPS.push(def.group);
    try { C.emit('symbols-changed', { id: def.id, added: true, shared: true }); } catch (e) { /* ui may not care */ }
    return true;
  }

  function applyViewerPayload(j) {
    if (!j.sym || !j.sym.id) return;
    injectSymbol(j.sym);
    if (C.getSymbol(j.sym.id) && C.state.symbolId !== j.sym.id) C.setSymbol(j.sym.id);
    if (j.tf && C.getTf(j.tf) && C.state.tf !== j.tf) {
      try { C.setTf(j.tf); } catch (e) { /* spotOnly guard may refuse — 1s on non-spot */ }
    }
    applySharedDrawings(Array.isArray(j.drawings) ? j.drawings : []);
    renderBadge(j);
  }

  let sharedPending = null;
  function applySharedDrawings(list) {
    sharedPending = list;
    if (C.drawings && C.drawings.setShared) {
      if (!viewer.hidden && C.state.symbolId === sharedSymbolId) C.drawings.setShared(list);
      else C.drawings.setShared([]);
    }
  }
  let sharedSymbolId = null;

  function ensureDrawingsHook() {
    if (C.drawings && C.drawings.setShared) return;
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      if (C.drawings && C.drawings.setShared) {
        clearInterval(t);
        if (sharedPending) applySharedDrawings(sharedPending);
      } else if (tries > 80) clearInterval(t);   // drawings.js never showed up
    }, 250);
  }

  async function viewerPoll(first) {
    if (!viewer.on) return;
    try {
      const r = await fetch(API + '?action=view&slug=' + encodeURIComponent(viewer.slug), { cache: 'no-store' });
      const j = await r.json().catch(() => null);
      if (!viewer.on) return;
      if (!j || !j.ok) { renderBadge(null, true); return; }
      if (!j.live) { renderBadge({ live: false, handle: viewer.handle }); return; }
      viewer.handle = j.handle || viewer.handle;
      viewer.verified = !!j.verified;   // v59.3 — the seal rides the view payload
      if (first || j.v !== viewer.v) {
        viewer.v = j.v;
        applyViewerPayload(j);
        if (first) toast('Live shared chart — @' + esc(viewer.handle) + "'s analysis. Prices stream live; drawings stay in sync.");
      } else {
        renderBadge(j);
      }
    } catch (e) {
      renderBadge(null, true);
    }
  }

  function startViewer(slug) {
    viewer.on = true;
    viewer.slug = slug;
    // v59 — viewer mode chrome: watch + draw only. The worker injects the
    // class pre-paint for /chart/{slug} on corex-share.pages.dev; this
    // covers ?share= rescue links opened on the terminal host, so the
    // visiting trader gets the same stripped-down watch view there.
    try { document.documentElement.classList.add('cx-viewer'); } catch (e) { /* old engine */ }
    const idx = slug.indexOf('-');
    viewer.handle = idx > 0 ? slug.slice(0, idx) : '';
    sharedSymbolId = (slug.slice(idx + 1) || '').toUpperCase();
    ensureDrawingsHook();
    /* v57 — the worker injected the D1 snapshot into this page at render
     * time (the bootstrap already applied the owner's palette / chartType
     * / indicators before the app scripts ran). Sync the runtime state
     * immediately instead of waiting one poll round trip; the interval
     * poll below keeps drawings / symbol / tf fresh as usual. */
    try {
      const B = window.__CX_SHARE_BOOT;
      if (B && B.payload && B.slug === slug && B.payload.sym && B.payload.sym.id) {
        viewer.v = typeof B.payload.v === 'number' ? B.payload.v : -1;
        viewer.handle = B.payload.handle || viewer.handle;
        applyViewerPayload(B.payload);
      }
    } catch (e) { /* boot payload absent or unusable — the poll covers it */ }
    viewerPoll(true);
    viewer.pollTimer = setInterval(() => { if (document.visibilityState === 'visible') viewerPoll(false); }, VIEW_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') viewerPoll(false);
    });
    // the visitor can still analyze with their own tools — switching symbols
    // or timeframes is theirs to make; the overlay only follows the asset it
    // was opened for, so leaving the symbol just pauses the shared layer
    C.on('symbol-changed', () => {
      if (sharedPending) applySharedDrawings(sharedPending);
      if (viewer.badge) renderBadge({ live: true, handle: viewer.handle, sym: { id: sharedSymbolId }, stale: false });
    });
  }

  /* ------------------------------- badge ------------------------------ */

  const STYLE =
    '.share-panel{width:330px}' +
    '.share-panel .share-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0}' +
    '.share-panel .share-item{border:1px solid var(--border);border-radius:9px;padding:8px 9px;margin:7px 0;font-size:11.5px}' +
    '.share-panel .share-item .sh-top{display:flex;align-items:center;gap:7px;justify-content:space-between}' +
    '.share-panel .share-item .sh-sym{font-weight:700;font-size:12px}' +
    '.share-panel .share-item .sh-live{display:inline-flex;align-items:center;gap:5px;color:var(--text-2);font-size:10.5px}' +
    '.share-panel .sh-dot{width:7px;height:7px;border-radius:50%;background:#9aa3af;flex:0 0 auto}' +
    '.share-panel .sh-dot.on{background:#12b76a}' +
    '.share-panel .share-item .sh-actions{display:flex;gap:6px;margin-top:7px}' +
    '.share-panel .share-item .sh-actions button{flex:1;padding:6px 4px;border:1px solid var(--border);border-radius:7px;background:transparent;color:var(--text);font-size:10.5px;font-weight:600;cursor:pointer}' +
    '.share-panel .share-item .sh-actions button:hover{border-color:var(--accent);color:var(--accent)}' +
    '.share-panel .share-item .sh-actions button.danger{color:#e2564a;border-color:rgba(226,86,74,.5)}' +
    '.share-panel .share-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;width:100%;padding:9px 10px;margin-top:6px;border:0;border-radius:8px;background:var(--accent,#1a1f2e);color:#fff;font-size:12px;font-weight:700;cursor:pointer}' +
    '.share-panel .share-btn:hover{filter:brightness(1.12)}' +
    '.share-panel .share-btn.ghost{background:transparent;color:var(--text);border:1px solid var(--border)}' +
    '.share-panel .share-mini{font-size:10.5px;color:var(--text-2);margin:7px 0 0;line-height:1.5}' +
    '.share-panel .share-err{color:#e2564a;font-size:11px;margin:6px 0 0;min-height:13px}' +
    '#share-badge{display:flex;align-items:center;gap:7px;padding:5px 10px;border-radius:999px;background:var(--panel,#fff);border:1px solid var(--border);' +
    'box-shadow:0 4px 16px rgba(0,0,0,.14);font-size:11px;font-weight:600;color:var(--text);cursor:pointer;max-width:46vw}' +
    '#share-badge > span:last-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '#share-badge .sh-dot{width:8px;height:8px;border-radius:50%;background:#12b76a;flex:0 0 auto;animation:sharepulse 1.6s ease-in-out infinite}' +
    '#share-badge.stale .sh-dot{background:#f59e0b;animation:none}' +
    '#share-badge.off .sh-dot{background:#9aa3af;animation:none}' +
    '@keyframes sharepulse{0%,100%{opacity:.45}50%{opacity:1}}' +
    /* v54.2 — the top-bar share icon crowds the mobile top bars (it sits
       between cloud + live and wraps the row). Hide it on small screens;
       phones reach the same panel through the toolbar drawer's
       "Live shared charts" item, which clicks this button programmatically. */
    '@media (max-width:900px){#share-btn{display:none!important}}' +
    '#share-badge[hidden]{display:none}' +
    // v58 — the badge lives IN the top bar now (before the Live pill), so
    // no dock can cover it. On phones it compacts instead of wrapping the
    // top bar into a second row.
    '@media (max-width:900px){#share-badge{padding:3px 8px;font-size:10px;max-width:40vw}}' +
    '@media (max-width:520px){#share-badge{padding:2px 7px;font-size:9.5px;max-width:44vw}}' +
    /* v59.3 — the gold creator seal, wherever it renders (badge + panel).
       v59.4 — the seal sat flush against @handle (margin-left:-1px pulled
       it INTO the text); it now breathes with a 3px gap. */
    '#share-badge .v-seal,.share-panel .v-seal{width:12px;height:12px;color:var(--gold,#d9a441);flex:0 0 auto;margin-left:3px;vertical-align:-2px}' +
    '.share-panel .v-ok{color:var(--text)}' +
    '.share-panel .v-ok .v-seal{margin-left:0}' +
    /* v59.4 — PHONES: the sync badge leaves the crowded header entirely
       and takes its own full-width row UNDER the first header row (above
       the TF strip). v59.3 kept it inside .topbar-right with basis:100% —
       but the badge is a nowrap pill whose full text width then counted
       toward .topbar-right's intrinsic size, so on phones the theme icon
       + Live pill ALSO wrapped to a second header row. The badge now
       moves OUT of .topbar-right into #topbar itself (JS below, via
       matchMedia): the header row keeps brand + price + theme + live
       controls on ONE line, the badge owns row 2 (order 5 sits between
       topbar-right order 3 and the TF strip order 10), full width, no
       ellipsis, no truncation. */
    '@media (max-width:520px){' +
    '.topbar-right{flex-wrap:wrap;row-gap:6px}' +
    '#topbar > #share-badge{order:5;flex-basis:100%;max-width:none;justify-content:flex-start;padding:6px 10px;font-size:11px;box-shadow:var(--shadow,0 4px 16px rgba(0,0,0,.14))}' +
    '#share-badge > span:last-child{white-space:nowrap;overflow:visible;text-overflow:clip}' +
    '}';

  function badgeEl() {
    if (viewer.badge) return viewer.badge;
    const b = document.createElement('button');
    b.id = 'share-badge';
    b.type = 'button';
    b.title = 'Shared live chart — click to hide or show the shared drawings';
    b.addEventListener('click', () => {
      viewer.hidden = !viewer.hidden;
      if (sharedPending) applySharedDrawings(sharedPending);
      renderBadge({ live: true, handle: viewer.handle, sym: { id: sharedSymbolId } });
    });
    // v58 — the badge lives IN the top bar (before the Live pill). The old
    // bottom-left overlay was covered by the mobile dock on phones; in the
    // header it is always visible and compacts on small screens instead of
    // pushing the bar into a second row.
    // v59.4 — on PHONES the badge moves out of .topbar-right into #topbar:
    // its nowrap full-width text inflated .topbar-right's intrinsic size
    // and shoved the theme icon + Live pill onto their own header row.
    // As a direct #topbar child (order 5, basis 100%) the header's first
    // row stays intact and the badge owns a clean full-width row under it.
    const ref = document.getElementById('conn-badge');
    if (ref && ref.parentNode) ref.parentNode.insertBefore(b, ref);
    else (document.getElementById('chart-area') || document.body).appendChild(b);
    const topbarEl = document.getElementById('topbar');
    const badgeMQ = window.matchMedia('(max-width: 520px)');
    const placeBadge = () => {
      if (!b.parentNode) return;
      if (badgeMQ.matches) {
        if (topbarEl && b.parentNode !== topbarEl) topbarEl.appendChild(b);
      } else if (ref && ref.parentNode && b.parentNode !== ref.parentNode) {
        ref.parentNode.insertBefore(b, ref);
      }
    };
    if (badgeMQ.addEventListener) badgeMQ.addEventListener('change', placeBadge);
    else if (badgeMQ.addListener) badgeMQ.addListener(placeBadge);   // older Safari
    placeBadge();
    viewer.badge = b;
    return b;
  }
  function renderBadge(j, unreachable) {
    if (!viewer.on) return;
    const b = badgeEl();
    const sym = (j && j.sym && j.sym.id) || sharedSymbolId || '';
    if (unreachable) {
      b.className = 'off';
      b.innerHTML = '<span class="sh-dot"></span><span>Share service unreachable</span>';
      return;
    }
    if (!j || j.live === false) {
      b.className = 'off';
      b.innerHTML = '<span class="sh-dot"></span><span>Share closed or not found — @' + esc(viewer.handle) + '</span>';
      return;
    }
    if (j.stale) {
      const mins = j.updated ? Math.max(1, Math.round((Date.now() - j.updated * 1000) / 60000)) : null;
      b.className = 'stale';
      b.innerHTML = '<span class="sh-dot"></span><span>@' + esc(viewer.handle) + seal(viewer.verified) + ' · ' + esc(sym) +
        ' · owner away' + (mins ? ' · last sync ' + mins + 'm ago' : '') + '</span>';
    } else {
      b.className = viewer.hidden ? 'off' : '';
      b.innerHTML = '<span class="sh-dot"></span><span>Live · @' + esc(viewer.handle) + seal(viewer.verified) + ' · ' + esc(sym) +
        (viewer.hidden ? ' · drawings hidden' : ' · drawings synced') + '</span>';
    }
  }

  /* -------------------------------- UI -------------------------------- */

  let panelEl = null;
  let btnEl = null;
  let listErr = '';

  function buildUI() {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    btnEl = document.createElement('button');
    btnEl.id = 'share-btn';
    btnEl.className = 'icon-btn';
    btnEl.title = 'Live charts — share your analysis';
    btnEl.setAttribute('aria-haspopup', 'true');
    btnEl.setAttribute('aria-expanded', 'false');
    btnEl.setAttribute('aria-controls', 'share-panel');
    btnEl.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="2.2"/><path d="M7.8 7.8a6 6 0 000 8.4M16.2 7.8a6 6 0 010 8.4M5 5a10 10 0 000 14M19 5a10 10 0 010 14"/></svg>';

    const ref = document.getElementById('conn-badge') || document.getElementById('theme-btn') || document.getElementById('alerts-btn');
    if (!ref || !ref.parentNode) return;
    // v59 — the ((o)) share icon is BACK in the top bar (user ask): the
    // share panel — publish a live chart, copy the link, manage shares —
    // is one click away again. The Tools window More menu's "Live shared
    // charts" entry still clicks this same button programmatically. On the
    // shared viewer the icon is hidden by the html.cx-viewer CSS rules.
    ref.parentNode.insertBefore(btnEl, ref);

    panelEl = document.createElement('div');
    panelEl.id = 'share-panel';
    panelEl.className = 'alerts-panel share-panel';
    panelEl.hidden = true;
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-label', 'Live shared charts');
    ref.parentNode.appendChild(panelEl);

    btnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = panelEl.hidden;
      panelEl.hidden = !open;
      btnEl.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) render();
    });
    document.addEventListener('click', (e) => {
      if (!panelEl.hidden && !panelEl.contains(e.target) && e.target !== btnEl) {
        panelEl.hidden = true;
        btnEl.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panelEl.hidden) {
        panelEl.hidden = true;
        btnEl.setAttribute('aria-expanded', 'false');
      }
    });
  }

  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); toast('Link copied — anyone with it sees your live chart.'); }
    catch (e) { toast('Copy failed — long-press the link to copy it manually.'); }
  }

  function render() {
    if (!panelEl || panelEl.hidden) return;
    const s = session();
    const cur = C.getSymbol(C.state.symbolId);
    const curShared = currentAssetShared();
    let html = '<div class="panel-title">Live charts — share your analysis</div>';
    if (!s) {
      html += '<p class="share-mini">Sign in to <b>Cloud sync</b> to share — your handle names the public link and keeps it up to date.</p>' +
        '<button id="share-signin" class="share-btn" type="button">Sign in to Cloud sync</button>' +
        '<p class="share-mini">A share puts your drawings on a live chart: anyone opening the link sees real-time prices and every line you draw. One chart per asset, three at a time.</p>';
    } else {
      html +=
        '<div class="share-row"><span style="font-size:12px"><b>@' + esc(s.handle) + '</b>' +
        '<span style="color:var(--text-2)"> · ' + esc(cur ? cur.id : '—') + ' · ' + esc(C.state.tf) + '</span></span></div>' +
        '<div id="share-vrow"></div>' +
        '<button id="share-toggle" class="share-btn" type="button">' + (curShared ? 'Stop sharing ' + esc(cur ? cur.id : '') : 'Share this chart live') + '</button>' +
        '<p class="share-err" id="share-err">' + esc(listErr) + '</p>' +
        '<div id="share-list"><p class="share-mini">Loading your shares…</p></div>' +
        '<p class="share-mini">One live chart per asset · three at a time — sharing a fourth needs a free slot. The link always shows a live chart with your drawings; visitors see real-time prices from their own feed.</p>';
    }
    panelEl.innerHTML = html;

    const errEl = panelEl.querySelector('#share-err');
    const showErr = (m) => { listErr = m || ''; if (errEl) errEl.textContent = listErr; };

    if (!s) {
      const si = panelEl.querySelector('#share-signin');
      if (si) si.addEventListener('click', () => { openCloud(); panelEl.hidden = true; btnEl.setAttribute('aria-expanded', 'false'); });
      return;
    }

    panelEl.querySelector('#share-toggle').addEventListener('click', async () => {
      const btn = panelEl.querySelector('#share-toggle');
      const slug = slugFor(C.state.symbolId);
      btn.disabled = true;
      showErr('');
      try {
        if (currentAssetShared()) {
          await closeSlug(slug);
          toast('Share closed — the link no longer works.');
        } else {
          const res = await announceAsset(C.state.symbolId);
          if (res.ok) {
            await copyText(res.url);
          } else if (res.code === 'limit') {
            showErr('Limit reached — close one of your shares to free a slot.');
          }
        }
      } catch (err) {
        if (err.code === 'limit') {
          showErr('Limit reached (3) — close one of your shares below to free a slot.');
        } else if (err.code === 'unreachable') {
          showErr('Share service unreachable — try again in a moment.');
        } else if (err.code === 'proof_required' || err.code === 'bad proof') {
          showErr('New shares need a fresh handle proof — sign in to Cloud sync again, then retry.');
        } else {
          showErr(err.message || 'Share failed.');
        }
      }
      btn.disabled = false;
      render();            // render() itself refreshes the share list
    });

    renderList();
  }

  async function renderList() {
    const host = panelEl && panelEl.querySelector('#share-list');
    if (!host) return;
    // v59.3 — creator seal note: verified handles see the gold badge spelled
    // out; everyone else sees how the seal is earned (share from a signed-in
    // Cloud sync device — the announce carries an HMAC handle proof).
    const vrow = panelEl && panelEl.querySelector('#share-vrow');
    if (vrow) {
      vrow.innerHTML = myVerified
        ? '<p class="share-mini v-ok">' + SEAL_SVG + '&nbsp; Verified creator — viewers see this seal next to your handle.</p>'
        : '<p class="share-mini">Want the gold seal? Share from a signed-in Cloud sync device — your handle is then proven to every viewer.</p>';
    }
    const shares = await syncList();
    if (!panelEl || panelEl.hidden) return;
    if (vrow && myVerified) {
      // refresh (syncList may have flipped the flag)
      vrow.innerHTML = '<p class="share-mini v-ok">' + SEAL_SVG + '&nbsp; Verified creator — viewers see this seal next to your handle.</p>';
    }
    if (!shares.length) {
      host.innerHTML = '<p class="share-mini">No active shares yet — "Share this chart live" publishes the asset on screen right now.</p>';
      return;
    }
    let html = '';
    for (const sh of shares) {
      const mins = sh.updated ? Math.max(1, Math.round((Date.now() - sh.updated * 1000) / 60000)) : null;
      html += '<div class="share-item" data-slug="' + esc(sh.slug) + '">' +
        '<div class="sh-top"><span class="sh-sym">' + esc(sh.sym || sh.slug) + seal(sh.verified) + '</span>' +
        '<span class="sh-live"><span class="sh-dot' + (sh.stale ? '' : ' on') + '"></span>' +
        (sh.stale ? 'idle' + (mins ? ' ' + mins + 'm' : '') : 'live · ' + esc(sh.tf || '')) + '</span></div>' +
        '<div class="sh-actions">' +
        '<button type="button" data-act="copy">Copy link</button>' +
        '<button type="button" data-act="open">Open</button>' +
        '<button type="button" data-act="close" class="danger">Close</button>' +
        '</div></div>';
    }
    host.innerHTML = html;
    host.querySelectorAll('.share-item').forEach((item) => {
      const slug = item.getAttribute('data-slug');
      item.querySelectorAll('button').forEach((b) => {
        b.addEventListener('click', async () => {
          const act = b.getAttribute('data-act');
          if (act === 'copy') { await copyText(await bestShareUrl(slug)); return; }
          if (act === 'open') { window.open(await bestShareUrl(slug), '_blank', 'noopener'); return; }
          if (act === 'close') {
            b.disabled = true;
            await closeSlug(slug);
            toast('Share closed — the link no longer works.');
            render();            // rebuilds the panel + refreshes the list
          }
        });
      });
    });
  }

  /* ------------------------------ wiring ------------------------------ */

  function boot() {
    const slug = slugFromUrl();
    if (slug) startViewer(slug);
    buildUI();

    // owner push wiring — edits and timeframe changes upload for the shared
    // asset within ~2.5 s; a 45 s heartbeat keeps the "last sync" fresh
    C.on('drawings-changed', scheduleEditPush);
    C.on('tf-changed', scheduleEditPush);
    C.on('charttype-changed', scheduleEditPush);
    C.on('symbol-changed', () => {
      // opening an asset that is already shared resumes syncing automatically
      if (currentAssetShared()) {
        const slug2 = slugFor(C.state.symbolId);
        if (slug2) beatSlug(slug2, true).catch(() => { /* retry on heartbeat */ });
      }
    });
    beatTimer = setInterval(beatLoopTick, BEAT_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') beatLoopTick();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  /* ------------------------------ exports ----------------------------- */

  window.CoreXShare = {
    shareUrl,
    bestShareUrl,
    slugFor,
    announceAsset,
    closeSlug,
    list: syncList,
    viewerActive: () => viewer.on,
  };
})();
