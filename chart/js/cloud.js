/* =========================================================================
 * COREX Terminal — cloud.js
 * Small-cloud client: handle + password account, end-to-end encrypted sync
 * of drawings / alerts / indicator layouts, and the swarm alert relay.
 * ---------------------------------------------------------------------------
 * PRIVACY (by construction):
 *   - The password NEVER leaves this file's scope. PBKDF2-SHA256 (600k)
 *     derives a master key; HKDF splits it into:
 *       auth  = HKDF(master, "corex-auth-v1")  → sent as SHA-256 hex only
 *       aes   = HKDF(master, "corex-storage-v1") → AES-256-GCM, never sent
 *   - Everything uploaded is ciphertext. The relay stores opaque bytes.
 *   - No email, no trading APIs, no trading-account data — ever.
 * RELAY: https://corex-relay.agis-soc.workers.dev (Cloudflare Worker + D1).
 *   window.COREX_PUSH_API = { base, vapidPublicKey } overrides the baked-in
 *   defaults (Capacitor shell / self-hosted relays).
 * SYNC MODEL: merge-on-pull never destroys local data — cloud fills gaps,
 *   drawings/alerts merge by id. Deletions are tracked as TOMBSTONES
 *   ({id, at, alive} ops in a synced collection): a deleted drawing/alert
 *   stays deleted on every device, and re-adding the same id (undo) flips
 *   the tombstone to alive:false — newest op timestamp wins.
 *   Push is monotonic (version+1, 409 → merge → retry once). Lost password
 *   = lost cloud copy (local data unaffected).
 * RETENTION (v60.7): the relay keeps the encrypted blob until the user
 *   deletes it — there is NO age-based pruning of drawings anywhere in the
 *   chain, so non-deleted drawings are retained indefinitely (a month is
 *   the floor, not the limit). The client never turns a local DATA LOSS
 *   into a cloud deletion: detectTombstones() only records deletions it
 *   can vouch for — single/small diffs, or an explicit bulk-delete marker
 *   written by drawings.js clearAll(). A vanished store (quota eviction,
 *   partial wipe, an emptied-store read after pagehide) is treated as a
 *   loss: no tombstones, baseline kept, the next pull refills from the
 *   cloud union. Tombstone ops themselves still age out after 90 days,
 *   which is safe because push() purges deleted items from the uploaded
 *   union itself.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  if (!C) return;

  /* ------------------------------ config ------------------------------ */

  const CFG = Object.assign({
    base: 'https://corex-relay.agis-soc.workers.dev',
    vapidPublicKey: 'BPxL6KPuwPQNikZ3JiAGes2_Qnwvgh2IxHTzEl0fPZTsPH6vGgUBaA99I-urnWROxYDahxnwfr-pssBofjrRwLI',
    iterations: 600000,
  }, window.COREX_PUSH_API || {});
  CFG.base = String(CFG.base || '').replace(/\/+$/, '');
  if (!CFG.base || !/^https:\/\//.test(CFG.base)) return;   // no relay → stay inert

  const DARK = location.pathname.split('/').indexOf('dark') > -1;
  const P = DARK ? 'corexdark' : 'corex';
  const SESSION_KEY = P + '_cloud_session_v1';
  const META_KEY = P + '_cloud_meta_v1';
  const EP_KEY = P + '_cloud_push_endpoint_hash';
  const FCM_KEY = P + '_fcm_token_v1';   // Android app (Capacitor) FCM token
  const AUTO_KEY = P + '_cloud_autosync_v1';

  /* Synced collections. kind:
   *   tombstones — { pid: {at, alive} } deletion ops, per-pid newest wins
   *   map-union   — { symbolId: [ {id…} ] }  → per-symbol union by id
   *   array-union — [ {id…} ]                → union by id, newer wins
   *   fill        — cloud only fills a missing/empty local value            */
  const COLLECTIONS = [
    { key: P + '_cloud_tombstones_v1', kind: 'tombstones', name: 'tombstones' },
    { key: P + '_drawings_v1',       kind: 'map-union',  name: 'drawings' },
    { key: P + '_drawings_v1_fib',   kind: 'fill',       name: 'fib levels' },
    { key: P + '_drawings_v1_lock',  kind: 'fill',       name: 'drawing lock' },
    // v57.1 — trader label templates (drawings.js label store): personal
    // labels + built-in overrides/hidden set. fill-kind like fib defaults,
    // so the whole template set travels with the account to every device
    // (a device that already has its own set keeps it — no clobber).
    { key: P + '_drawings_v1_labels_v1', kind: 'fill',   name: 'label templates' },
    // v52.5 — alerts.js stores under 'corex_alerts_v1' in BOTH editions
    // (its STORE_KEY has no DARK prefix, unlike drawings.js), so deriving
    // the key from P made dark-edition alert sync write/read a key the
    // alerts panel never touches — cloud alerts were silently dead on dark.
    { key: 'corex_alerts_v1',       kind: 'array-union', name: 'alerts' },
    { key: 'cx.indicators.v2',       kind: 'fill',       name: 'indicator layout' },
    { key: 'cx.ind.custom.v1',       kind: 'fill',       name: 'custom indicators' },
    { key: 'cx.ind.jslib.v1',        kind: 'fill',       name: 'indicator scripts' },
  ];
  const TBC = COLLECTIONS[0];
  const TB_MAX_AGE = 90 * 86400000;   // prune deletion ops older than 90 days
                                      // (v54: SAFE now — push() purges deleted
                                      // items out of the uploaded union itself,
                                      // so an old tombstone can never resurrect)

  // v54 — the id baseline is PERSISTED across reloads. Before this, a
  // drawing deleted while the device was offline (or with auto-sync off)
  // silently lost its tombstone: on the next boot the baseline was rebuilt
  // from the already-deleted state, the deletion was never recorded, and
  // the cloud union merged the drawing back in — the classic "I deleted it
  // on my phone but it is still here" report. A persisted baseline records
  // the pre-deletion id set, so the deletion becomes a tombstone on the
  // next successful sync no matter when it happened.
  // v60.7 — freshness window 14 → 35 days (owner request: retention at
  // least one month). A device that sleeps longer than the window simply
  // rebuilds its baseline — that can only MISS an old deletion (drawings
  // come back), never invent one, so the wider window is strictly safer
  // for user data.

  /* ------------------------------ helpers ----------------------------- */

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const utf8 = (s) => enc.encode(s);

  function b64uFromU8(u8) {
    let bin = '';
    for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function u8FromB64u(s) {
    s = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = atob(s);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  function hex(u8) {
    let out = '';
    for (let i = 0; i < u8.length; i++) out += u8[i].toString(16).padStart(2, '0');
    return out;
  }
  async function sha256Hex(str) {
    return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(str))));
  }
  async function hkdf(ikm, info, bytes) {
    const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: utf8('corex'), info: utf8(info) }, key, bytes * 8));
  }
  /** PBKDF2 → { authHash (hex, safe to send), aesRaw (never leaves) } */
  async function deriveKeys(password, saltB64u) {
    const base = await crypto.subtle.importKey('raw', utf8(password), 'PBKDF2', false, ['deriveBits']);
    const master = new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: u8FromB64u(saltB64u), iterations: CFG.iterations }, base, 256));
    const auth = await hkdf(master, 'corex-auth-v1', 32);
    const aesRaw = await hkdf(master, 'corex-storage-v1', 32);
    const aesKey = await crypto.subtle.importKey('raw', aesRaw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return { authHash: await sha256Hex(hex(auth)), aesRaw };
  }
  function randomB64u(bytes) {
    return b64uFromU8(crypto.getRandomValues(new Uint8Array(bytes)));
  }

  function toast(msg, ms) {
    try { if (C.ui && C.ui.toast) C.ui.toast(msg, ms || 4200); } catch (e) { /* non-fatal */ }
  }

  function deviceLabel() {
    const ua = navigator.userAgent || '';
    const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android'
      : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Mac/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Web';
    const br = /Edg\//i.test(ua) ? 'Edge' : /Chrome/i.test(ua) ? 'Chrome' : /Firefox/i.test(ua) ? 'Firefox'
      : /Safari/i.test(ua) ? 'Safari' : 'Browser';
    return br + ' · ' + os;
  }

  /* ---------------------------- session/meta -------------------------- */

  function session() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; }
  }
  function setSession(s) {
    try { if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s)); else localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }
  function meta() {
    try { return JSON.parse(localStorage.getItem(META_KEY) || 'null') || { version: 0, uploaded: 0, pulled: 0 }; } catch (e) { return { version: 0, uploaded: 0, pulled: 0 }; }
  }
  function setMeta(m) {
    try { localStorage.setItem(META_KEY, JSON.stringify(m)); } catch (e) {}
  }

  function url(path) { return CFG.base + '/' + String(path).replace(/^\/+/, ''); }

  async function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    const r = await fetch(url(path), opts);
    let j = null;
    try { j = await r.json(); } catch (e) { /* non-JSON */ }
    if (!r.ok) {
      const err = new Error((j && j.error) || ('http_' + r.status));
      err.code = (j && j.error) || ('http_' + r.status);
      err.status = r.status;
      err.data = j;
      throw err;
    }
    return j || {};
  }

  /* --------------------------- local snapshot ------------------------- */

  function readCollection(c) {
    try {
      const raw = localStorage.getItem(c.key);
      if (raw === null) return null;
      return JSON.parse(raw);
    } catch (e) { return null; }
  }
  function writeCollection(c, v) {
    try {
      if (v === null || v === undefined) localStorage.removeItem(c.key);
      else localStorage.setItem(c.key, JSON.stringify(v));
    } catch (e) { /* quota — drop silently */ }
  }
  function snapshot() {
    const parts = [];
    for (const c of COLLECTIONS) {
      const v = readCollection(c);
      parts.push(v === null ? '\u0000' : JSON.stringify(v));
    }
    return parts.join('\u0001');
  }

  /* ------------------------------- merge ------------------------------ */

  let pushedSnap = null;   // v59.4 — snapshot as of the last SUCCESSFUL push
                           // (the wipe-on-close rail compares against this,
                           // not lastSnap, because lastSnap marks "seen", not
                           // "uploaded")

  function isEmpty(v) {
    if (v === null || v === undefined) return true;
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === 'object') return Object.keys(v).length === 0;
    return v === '';
  }

  /* ---------------------------- tombstones ---------------------------- */

  function tbMap() {
    const v = readCollection(TBC);
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  }
  function tbAlive(tb, pid) {
    const r = tb && tb[pid];
    return !!(r && typeof r === 'object' && typeof r.at === 'number' && r.alive);
  }
  function tbPrune(tb) {
    const cutoff = Date.now() - TB_MAX_AGE;
    for (const pid of Object.keys(tb)) {
      const r = tb[pid];
      if (!r || typeof r !== 'object' || typeof r.at !== 'number' || r.at < cutoff) delete tb[pid];
    }
    return tb;
  }

  /** Diff the previous local id-set against the current one. Disappeared
   *  drawing/alert ids become alive tombstones (deletion ops that sync to
   *  every device); re-appearing ids with an alive tombstone (undo of a
   *  delete) flip it to alive:false — newest `at` wins on merge. Fill-type
   *  collections get a per-key marker so a local full wipe is not refilled
   *  from an older cloud copy. */
  function collectIds() {
    const res = { d: new Set(), a: new Set(), f: {} };
    for (const c of COLLECTIONS) {
      if (c.kind === 'map-union') {
        const m = readCollection(c);
        if (m && typeof m === 'object' && !Array.isArray(m)) {
          for (const sym of Object.keys(m)) {
            const arr = Array.isArray(m[sym]) ? m[sym] : [];
            for (const d of arr) if (d && d.id != null) res.d.add('d:' + d.id);
          }
        }
      } else if (c.kind === 'array-union') {
        const arr = readCollection(c);
        if (Array.isArray(arr)) for (const a of arr) if (a && a.id != null) res.a.add('a:' + a.id);
      } else if (c.kind === 'fill') {
        res.f[c.key] = !isEmpty(readCollection(c));
      }
    }
    return res;
  }
  let lastIds = null;

  // v54 — persisted baseline (see the TBC note above)
  const BASE_KEY = P + '_cloud_baseline_v1';
  const BASE_MAX_AGE = 35 * 86400000;
  function saveBaseline() {
    if (!lastIds) return;
    try {
      localStorage.setItem(BASE_KEY, JSON.stringify({
        at: Date.now(), d: Array.from(lastIds.d), a: Array.from(lastIds.a), f: lastIds.f,
      }));
    } catch (e) { /* quota — non-fatal */ }
  }
  function loadBaseline() {
    try {
      const b = JSON.parse(localStorage.getItem(BASE_KEY) || 'null');
      if (!b || typeof b !== 'object' || !b.at || (Date.now() - b.at) > BASE_MAX_AGE) return null;
      return { d: new Set(b.d || []), a: new Set(b.a || []), f: (b.f && typeof b.f === 'object') ? b.f : {} };
    } catch (e) { return null; }
  }
  lastIds = loadBaseline();

  /* ---------------------------------------------------------------------
   * v59.4 — CLOUD-EPHEMERAL drawings ("the cloud copy is the truth").
   * Signed-out devices keep the classic persistent localStorage model.
   * While a cloud session is OPEN, everything drawing-related becomes
   * EPHEMERAL on the device: the tab still works against localStorage as
   * usual (renderers, merges and the push pipeline are untouched), but
   * the stores are cleared the moment the tab closes (pagehide). The
   * encrypted cloud blob is then the ONLY copy, so:
   *   - opening the chart on a NEW device syncs the exact state the
   *     closed device pushed — no stale local union to fight the merge;
   *   - reopening a device after a long time boots with an empty store
   *     and receives the cloud drawings on the boot sync directly;
   *   - deletions stay fast and can never resurrect from an old local
   *     snapshot.
   * Safety rails:
   *   - wipe only when auto-sync is ON;
   *   - wipe only when every local change is already pushed (snapshot
   *     unchanged since the last successful push) — unsynced work keeps
   *     its local copy and uploads on the next boot instead;
   *   - the wipe records a marker; the next boot RESETS the deletion
   *     baseline instead of mistaking the wipe for "the user deleted
   *     every drawing" (which would tombstone the whole cloud union);
   *   - sync-initiated reloads raise a flag so the pagehide wipe never
   *     fires mid-reload (no pull → wipe → pull loop).
   * ------------------------------------------------------------------ */
  const WIPE_KEY = P + '_cloud_ephemeral_v1';
  // v60.7 — explicit bulk-deletion marker (drawings.js clearAll): the only
  // mass disappearance the tombstone diff may trust.
  const MASSDEL_KEY = P + '_cloud_massdel_v1';
  const WIPE_KEYS = [
    TBC.key,                        // deletion ops also live in the cloud blob
    P + '_drawings_v1',             // the drawings map (drawings.js STORE_KEY)
    P + '_drawings_v1_fib',         // fib level defaults
    P + '_drawings_v1_lock',        // drawing lock
    P + '_drawings_v1_labels_v1',   // trader label templates
  ];
  let suppressWipe = false;   // true while a sync-driven reload is pending
  let wipedNow = false;       // v59.4 — a pagehide wipe RAN on this page: no further
                              // syncs may start or continue (see doSync guards)

  function wipeEphemeralDrawings() {
    if (suppressWipe) return;
    let s = null;
    try { s = session(); } catch (e) { /* ignore */ }
    if (!s || !autoEnabled()) return;               // no cloud session → classic persistent model
    try {
      // Unsynced changes → keep the local copy (it uploads on the next
      // boot). Only a fully-pushed store may be cleared.
      if (snapshot() !== pushedSnap) return;
      /* From here on this page must NEVER sync again: a doSync that was
         already in flight when the unload began (the visibilitychange
         hidden handler fires BEFORE pagehide) would otherwise re-run
         detectTombstones against the now-empty store and tombstone the
         entire cloud union — wiping the device must never look like a
         mass deletion. Real-world race caught in v59.4 E2E testing. */
      wipedNow = true;
      localStorage.setItem(WIPE_KEY, '1');
      for (const k of WIPE_KEYS) localStorage.removeItem(k);
    } catch (e) { /* private mode — nothing to wipe */ }
  }

  function detectTombstones() {
    if (!session()) { lastIds = null; return; }
    if (wipedNow || suppressWipe) return;   // v60.7 — never diff against a wiped/transitioning store
    const cur = collectIds();
    if (!lastIds) { lastIds = cur; saveBaseline(); return; }
    const tb = tbPrune(Object.assign({}, tbMap()));
    const now = Date.now();
    /* v60.7 — EXPLICIT bulk deletion: drawings.js clearAll() records the
       deleted ids in a marker before persisting, so a real "Delete all"
       still propagates to every device even though the diff below would
       classify it as a mass loss. One-shot: consumed here. */
    let bulk = null;
    try {
      bulk = JSON.parse(localStorage.getItem(MASSDEL_KEY) || 'null');
      if (bulk) localStorage.removeItem(MASSDEL_KEY);
    } catch (e) { bulk = null; }
    if (bulk && Array.isArray(bulk.ids) && bulk.ids.length) {
      for (const pid of bulk.ids) {
        if (typeof pid !== 'string' && typeof pid !== 'number') continue;
        tb['d:' + pid] = { at: now, alive: true };
      }
      writeCollection(TBC, tb);
    }
    /* v60.7 — MASS-LOSS RAIL (the "drawings delete themselves from cloud
       sync" bug). A tombstone is a deletion OPINION that syncs everywhere
       and push() purges the cloud union by it — so it must only be issued
       when the local disappearance is credible. A store that loses MOST
       of its ids in one diff is not a deletion, it is a local loss:
       quota eviction, a corrupted/partial save, a pagehide wipe read by
       another tab or a stale timer. Recording those as deletions wiped
       non-deleted drawings from the cloud far too early. Rail: when the
       drawing set loses >= 3 ids AND >= 60% of the baseline in one diff
       (same for alerts), record NOTHING — keep the old baseline so the
       lost ids stay "known", and let the pull that follows in doSync
       refill the store from the cloud union. Small, human-scale diffs
       (deleting one or two drawings) still tombstone normally. */
    let lostD = 0, lostA = 0;
    for (const pid of lastIds.d) if (!cur.d.has(pid)) lostD++;
    for (const pid of lastIds.a) if (!cur.a.has(pid)) lostA++;
    const massLoss = (lastIds.d.size > 0 && lostD >= Math.max(3, Math.ceil(lastIds.d.size * 0.6))) ||
                     (lastIds.a.size > 0 && lostA >= Math.max(3, Math.ceil(lastIds.a.size * 0.6)));
    if (massLoss) {
      saveBaseline();          // keep the pre-loss baseline intact (no tombstones, no drift)
      return;
    }
    let changed = bulk && Array.isArray(bulk.ids) && bulk.ids.length > 0;
    for (const pid of lastIds.d) if (!cur.d.has(pid)) { tb[pid] = { at: now, alive: true }; changed = true; }
    for (const pid of lastIds.a) if (!cur.a.has(pid)) { tb[pid] = { at: now, alive: true }; changed = true; }
    for (const pid of cur.d) if (!lastIds.d.has(pid) && tbAlive(tb, pid)) { tb[pid] = { at: now, alive: false }; changed = true; }
    for (const pid of cur.a) if (!lastIds.a.has(pid) && tbAlive(tb, pid)) { tb[pid] = { at: now, alive: false }; changed = true; }
    for (const key of Object.keys(cur.f)) {
      const was = lastIds.f[key], is = cur.f[key], fpid = 'f:' + key;
      if (was && !is) { tb[fpid] = { at: now, alive: true }; changed = true; }        // wiped locally
      else if (!was && is && tbAlive(tb, fpid)) { tb[fpid] = { at: now, alive: false }; changed = true; } // re-added
    }
    if (changed) writeCollection(TBC, tb);
    lastIds = cur;
    saveBaseline();
  }

  function mergeCollection(c, cloudVal) {
    const local = readCollection(c);
    if (cloudVal === null || cloudVal === undefined || isEmpty(cloudVal)) {
      if (c.kind === 'map-union' || c.kind === 'array-union') {
        // even with an empty cloud value, local deletions must propagate
        return applyTombstoneRemovals(c);
      }
      return false;
    }
    if (c.kind === 'fill') {
      if (isEmpty(local)) {
        if (tbAlive(tbMap(), 'f:' + c.key)) return false;   // wiped on purpose — don't refill
        writeCollection(c, cloudVal); return true;
      }
      return false;
    }
    if (c.kind === 'tombstones') {
      const base = (local && typeof local === 'object' && !Array.isArray(local)) ? local : {};
      const cloud = (cloudVal && typeof cloudVal === 'object' && !Array.isArray(cloudVal)) ? cloudVal : {};
      const out = Object.assign({}, base);
      for (const pid of Object.keys(cloud)) {
        const cv = cloud[pid];
        if (!cv || typeof cv !== 'object' || typeof cv.at !== 'number') continue;
        const lv = out[pid];
        if (!lv || typeof lv !== 'object' || typeof lv.at !== 'number' || cv.at > lv.at) out[pid] = cv;
      }
      tbPrune(out);
      if (JSON.stringify(out) !== JSON.stringify(base)) { writeCollection(c, out); return true; }
      return false;
    }
    if (c.kind === 'map-union') {
      const base = (local && typeof local === 'object' && !Array.isArray(local)) ? local : {};
      const cloud = (cloudVal && typeof cloudVal === 'object' && !Array.isArray(cloudVal)) ? cloudVal : {};
      let changed = false;
      const out = Object.assign({}, base);
      const tb = tbMap();
      for (const sym of Object.keys(cloud)) {
        const cl = Array.isArray(cloud[sym]) ? cloud[sym] : [];
        const lo = Array.isArray(base[sym]) ? base[sym] : [];
        // v54 — same-id CONFLICT resolution: the copy with the newer `u`
        // (updated-ms, stamped by drawings.js on every persist) wins, in
        // BOTH directions. Previously "local wins" meant an edit made on
        // device A never reached device B — B kept its stale copy and its
        // next push overwrote the cloud (and A) back to the stale version:
        // the "deleted/edited drawings keep coming back" buzz.
        const byId = {};
        const order = [];
        for (const d of lo) {
          if (d && d.id != null) { byId[d.id] = d; order.push(d.id); }
        }
        let bucketChanged = false;
        for (const d of cl) {
          if (!d || d.id == null) continue;
          if (tbAlive(tb, 'd:' + d.id)) {              // deleted on some device
            if (byId[d.id]) { delete byId[d.id]; bucketChanged = true; }
            continue;
          }
          const cur = byId[d.id];
          if (!cur) { byId[d.id] = d; order.push(d.id); bucketChanged = true; }
          else if (((d.u || 0) > (cur.u || 0)) && JSON.stringify(d) !== JSON.stringify(cur)) {
            byId[d.id] = d;                            // cloud edited later — take it
            bucketChanged = true;
          }
        }
        if (bucketChanged) {
          out[sym] = order.map((id) => byId[id]).filter(Boolean);
          changed = true;
        }
      }
      if (applyTombstoneRemovals(c, out, tb)) changed = true;
      if (changed) writeCollection(c, out);
      return changed;
    }
    if (c.kind === 'array-union') {
      const base = Array.isArray(local) ? local : [];
      const cloud = Array.isArray(cloudVal) ? cloudVal : [];
      const byId = {};
      const stamp = (a) => a && (a.lastFired || a.triggeredAt || 0) || (a && a.created) || 0;
      const tb = tbMap();
      for (const a of base) if (a && a.id != null) byId[a.id] = a;
      for (const a of cloud) {
        if (!a || a.id == null) continue;
        if (!byId[a.id]) { byId[a.id] = a; }
        else if (stamp(a) > stamp(byId[a.id])) { byId[a.id] = a; }
      }
      let changed = false;
      for (const id of Object.keys(byId)) {
        if (tbAlive(tb, 'a:' + id)) { delete byId[id]; changed = true; }   // deleted on some device
      }
      if (changed) writeCollection(c, Object.keys(byId).map((k) => byId[k]));
      return changed;
    }
    return false;
  }

  /** Remove local items whose id carries an alive tombstone — this is how a
   *  deletion on one device reaches the others (union alone never removes).
   *  Optionally operates on a merge-in-progress `out` map (map-union). */
  function applyTombstoneRemovals(c, outMap, tbMapArg) {
    const tb = tbMapArg || tbMap();
    if (c.kind === 'map-union') {
      const target = outMap || readCollection(c);
      if (!target || typeof target !== 'object' || Array.isArray(target)) return false;
      let removed = false;
      for (const sym of Object.keys(target)) {
        const arr = Array.isArray(target[sym]) ? target[sym] : [];
        const kept = arr.filter((d) => !(d && d.id != null && tbAlive(tb, 'd:' + d.id)));
        if (kept.length !== arr.length) {
          if (kept.length) target[sym] = kept; else delete target[sym];
          removed = true;
        }
      }
      if (!outMap && removed) writeCollection(c, target);
      return removed;
    }
    if (c.kind === 'array-union') {
      const arr = readCollection(c);
      if (!Array.isArray(arr)) return false;
      const kept = arr.filter((a) => !(a && a.id != null && tbAlive(tb, 'a:' + a.id)));
      if (kept.length !== arr.length) { writeCollection(c, kept); return true; }
      return false;
    }
    return false;
  }

  /** Pull cloud blob → merge locally. Returns { status: 'merged' | 'same' |
   *  'empty', drawingsChanged } — drawingsChanged lets doSync repaint the
   *  chart in place (drawings.js refreshFromStore) instead of reloading. */
  async function pull(aesKey) {
    const s = session();
    if (!s) return { status: 'empty', drawingsChanged: false };
    const blob = await api('v1/blob', { headers: { 'Authorization': 'Bearer ' + s.token } });
    if (!blob.ct) { setMeta(Object.assign(meta(), { version: blob.version || 0 })); return { status: 'empty', drawingsChanged: false }; }
    setMeta(Object.assign(meta(), { version: blob.version || 0 }));
    const raw = u8FromB64u(blob.ct);
    const iv = raw.slice(0, 12);
    const pt = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv }, aesKey, raw.slice(12)));
    let env;
    try { env = JSON.parse(dec.decode(pt)); } catch (e) { throw new Error('corrupt_cloud'); }
    if (!env || typeof env !== 'object' || !env.data || typeof env.data !== 'object') throw new Error('corrupt_cloud');
    let changed = false;
    let drawingsChanged = false;
    for (const c of COLLECTIONS) {
      if (Object.prototype.hasOwnProperty.call(env.data, c.name)) {
        if (mergeCollection(c, env.data[c.name])) {
          changed = true;
          if (c.name === 'drawings') drawingsChanged = true;   // includes tombstone removals
        }
      }
    }
    setMeta(Object.assign(meta(), { pulled: Date.now() }));
    return { status: changed ? 'merged' : 'same', drawingsChanged: drawingsChanged };
  }

  /** Snapshot local → encrypt → PUT (version+1). On 409: merge cloud, retry once.
   *  v54 — map-union / array-union payloads are PURGED of alive-tombstoned
   *  ids before upload: the cloud union stops holding deleted items, so a
   *  pruned tombstone can never resurrect one (previously a deletion only
   *  "skipped" an item during merge while the item sat in the cloud blob
   *  forever — 90 days later the tombstone aged out and the drawing came
   *  back on every device). */
  async function push(aesKey) {
    const s = session();
    if (!s) return false;
    const tb = tbMap();
    const data = {};
    for (const c of COLLECTIONS) {
      let v = readCollection(c);
      if (v === null) continue;
      if (c.kind === 'map-union' && v && typeof v === 'object' && !Array.isArray(v)) {
        const cleaned = {};
        let purged = false;
        for (const sym of Object.keys(v)) {
          const arr = Array.isArray(v[sym]) ? v[sym] : [];
          const kept = arr.filter((d) => !(d && d.id != null && tbAlive(tb, 'd:' + d.id)));
          if (kept.length !== arr.length) purged = true;
          cleaned[sym] = kept;
        }
        if (purged) { writeCollection(c, cleaned); v = cleaned; }   // local copy too
      } else if (c.kind === 'array-union' && Array.isArray(v)) {
        const kept = v.filter((a) => !(a && a.id != null && tbAlive(tb, 'a:' + a.id)));
        if (kept.length !== v.length) { writeCollection(c, kept); v = kept; }
      }
      data[c.name] = v;
    }
    const env = JSON.stringify({ v: 1, saved: Date.now(), device: deviceLabel(), data });
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, utf8(env)));
    const m = meta();
    let tries = 0;
    while (tries++ < 2) {
      try {
        await api('v1/blob', {
          method: 'PUT',
          headers: { 'Authorization': 'Bearer ' + s.token },
          body: JSON.stringify({ version: m.version + 1, ct: b64uFromU8(concatU8(iv, ct)) }),
        });
        setMeta(Object.assign(m, { version: m.version + 1, uploaded: Date.now() }));
        return true;
      } catch (err) {
        if (err.status === 409 && tries < 2 && err.data && err.data.version) {
          // another device uploaded first — merge it in, then push the union
          m.version = err.data.version;
          try { await pull(aesKey); } catch (e) { /* merge best-effort */ }
          continue;
        }
        throw err;
      }
    }
    return false;
  }

  function concatU8(a, b) {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0); out.set(b, a.length);
    return out;
  }

  /* ----------------------------- sync flows --------------------------- */

  let syncing = false;
  let lastSnap = snapshot();
  let pushTimer = null;

  /** The password-derived AES key is cached INSIDE the session record.
   *  Rationale: the synced data already exists in plaintext in this same
   *  localStorage (drawings/alerts/layouts), so caching the key adds zero
   *  new exposure on the device — while the relay/cloud side stays 100%
   *  ciphertext. It lets sync survive page reloads without re-asking the
   *  password. The password itself is never stored anywhere. */
  async function aesFromSession(s) {
    if (!s || !s.k) return null;
    try {
      return await crypto.subtle.importKey('raw', u8FromB64u(s.k), 'AES-GCM', false, ['encrypt', 'decrypt']);
    } catch (e) { return null; }
  }

  async function doSync(silent) {
    const s = session();
    if (!s || syncing || wipedNow) return;   // v59.4 — wipedNow: the stores were cleared at unload
    if (s.exp && s.exp < Date.now()) { signOut(true); return; }
    syncing = true;
    setStatus('syncing');
    try {
      const aesKey = await aesFromSession(s);
      if (!aesKey) throw new Error('locked');
      if (wipedNow) { syncing = false; return; }   // v59.4 — pagehide wiped the stores while the key was derived
      detectTombstones();            // capture deletions/undos since the last baseline BEFORE pull
      const pulled = await pull(aesKey);
      if (wipedNow) { syncing = false; return; }   // v59.4 — pagehide wiped the stores during the pull
      if (pulled.status === 'merged') {
        if (!silent) {
          toast('Cloud data merged into this device — reloading…');
          syncing = false;            // v52.5 — the reload path returned early
                                      // with the flag stuck true
          suppressWipe = true;        // v59.4 — never wipe on a sync-driven reload
          setTimeout(() => location.reload(), 900);
          return;
        }
        if (pulled.drawingsChanged && C.drawings && typeof C.drawings.refreshFromStore === 'function') {
          /* v59.4 — a silent (boot / interval / background) merge changed the
             drawings: repaint in place instead of waiting for the next
             reload. This is what makes the cloud-ephemeral boot seamless —
             the wiped device receives the exact cloud state and the overlay
             appears right away, no reload needed. */
          try { C.drawings.refreshFromStore(); } catch (e) { /* non-fatal */ }
        }
      }
      await push(aesKey);
      lastSnap = snapshot();
      pushedSnap = lastSnap;          // v59.4 — everything local is now in the cloud
      lastIds = collectIds();        // fresh baseline — pulled items are not "new deletions"
      saveBaseline();
      setStatus('ok');
      // alerts.js keeps the relay's price-watch mirror fresh on this tick
      try { if (C.emit) C.emit('cloud-synced', true); } catch (e) { /* non-fatal */ }
    } catch (err) {
      setStatus(err.code === 'corrupt_cloud' ? 'corrupt' : 'error');
      if (!silent) {
        if (err.code === 'corrupt_cloud') toast('Cloud copy unreadable with this password — sign in again or delete the cloud copy.');
        else if (err.code === 'token_expired' || err.status === 401) { signOut(true); toast('Cloud session expired — sign in again.'); }
        else toast('Cloud sync failed (' + (err.message || 'network') + ').');
      } else if (err.code === 'token_expired' || err.status === 401) {
        signOut(true);
      }
    }
    syncing = false;
    render();
  }

  function queuePush() {
    if (!session()) return;
    if (wipedNow || suppressWipe) return;   // v60.7 — a wiped store must never re-enter the diff/push path
    detectTombstones();              // deleted/undone ids → tombstone ops, then let the diff see them
    const now = snapshot();
    if (now === lastSnap) return;
    lastSnap = now;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { doSync(true).catch(() => {}); }, 4000);
  }

  /* --------------------------- auth flows ----------------------------- */

  const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

  async function register(handle, password, repeat) {
    handle = String(handle || '').trim().toLowerCase();
    if (!HANDLE_RE.test(handle)) throw new Error('Handle: 3–20 chars, a-z 0-9 _ only.');
    if (!password || password.length < 8) throw new Error('Password: at least 8 characters.');
    if (password !== repeat) throw new Error('Passwords do not match.');
    setStatus('deriving');
    const salt = randomB64u(16);
    const { authHash, aesRaw } = await deriveKeys(password, salt);
    try {
      const res = await api('v1/register', {
        method: 'POST',
        body: JSON.stringify({ handle, auth_hash: authHash, kdf_salt: salt }),
      });
      setSession({ handle, token: res.token, salt, k: b64uFromU8(aesRaw), t: Date.now(), exp: Date.now() + 90 * 86400000 });
      setMeta({ version: 0, uploaded: 0, pulled: 0 });
      await doSync(true);
      toast('Cloud account created — this device is now syncing.');
    } catch (err) {
      setStatus('error');
      if (err.code === 'handle_taken') throw new Error('That handle is taken — pick another.');
      if (err.code === 'rate_limited') throw new Error('Too many attempts — try again in a bit.');
      throw new Error('Relay unreachable (' + (err.message || 'network') + ').');
    }
  }

  async function login(handle, password) {
    handle = String(handle || '').trim().toLowerCase();
    if (!handle || !password) throw new Error('Handle and password required.');
    setStatus('deriving');
    let saltRes;
    try { saltRes = await api('v1/salt?handle=' + encodeURIComponent(handle)); } catch (e) {
      throw new Error('Relay unreachable — check your connection.');
    }
    const { authHash, aesRaw } = await deriveKeys(password, saltRes.kdf_salt);
    setStatus('syncing');
    try {
      const res = await api('v1/login', { method: 'POST', body: JSON.stringify({ handle, auth_hash: authHash }) });
      setSession({ handle, token: res.token, salt: saltRes.kdf_salt, k: b64uFromU8(aesRaw), t: Date.now(), exp: Date.now() + 90 * 86400000 });
      const aesKey = await aesFromSession(session());
      const pulled = await pull(aesKey).catch((e) => {
        if (e && (e.name === 'OperationError' || e.message === 'corrupt_cloud')) {
          const wrong = new Error('Cloud copy was encrypted with a DIFFERENT password. Local data is untouched — sign in with the original password or create a new account.');
          wrong.wrongPassword = true;
          throw wrong;
        }
        throw e;
      });
      await push(aesKey).catch(() => {});
      lastSnap = snapshot();
      pushedSnap = lastSnap;         // v59.4 — fresh account state fully pushed
      lastIds = collectIds();        // fresh baseline after login pull/push
      saveBaseline();
      setStatus('ok');
      if (pulled.status === 'merged') {
        suppressWipe = true;         // v59.4 — the reload must not wipe the fresh pull
        toast('Cloud data merged — reloading…');
        setTimeout(() => location.reload(), 900);
      } else {
        toast('Signed in — cloud sync is on.');
      }
      render();
    } catch (err) {
      setStatus('error');
      if (err.code === 'bad_credentials') throw new Error('Wrong handle or password.');
      if (err.wrongPassword) throw err;
      throw new Error(err.message || 'Sign-in failed.');
    }
  }

  function signOut(silent) {
    setSession(null);
    setMeta({ version: 0, uploaded: 0, pulled: 0 });
    lastIds = null;
    try { localStorage.removeItem(BASE_KEY); } catch (e) { /* ignore */ }
    try { localStorage.removeItem(WIPE_KEY); } catch (e) { /* v59.4 — back to the classic persistent model */ }
    setStatus('out');
    render();
    if (!silent) toast('Signed out of cloud sync. Local data stays on this device.');
  }

  async function deleteAccount() {
    const s = session();
    if (!s) return;
    await api('v1/account', { method: 'DELETE', headers: { 'Authorization': 'Bearer ' + s.token, 'X-Confirm': 'DELETE' } });
    signOut(true);
    toast('Cloud account deleted — every stored row erased. Local data untouched.');
  }

  /* ------------------------------ push relay -------------------------- */

  /** Swarm fan-out: called by alerts.js when a local alert fires. */
  async function fired(alertId, title, body) {
    const s = session();
    if (!s) return;
    try {
      await api('v1/fired', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + s.token },
        body: JSON.stringify({
          alert_id: String(alertId).slice(0, 64),
          title: title ? String(title).slice(0, 120) : undefined,
          body: body ? String(body).slice(0, 200) : undefined,
          exclude: localStorage.getItem(EP_KEY) || '',
        }),
      });
    } catch (e) { /* fire-and-forget — local alarm already ran */ }
  }

  /** Per-user push subscription (alerts.js calls after a successful
   *  browser subscription so /v1/fired can reach THIS account's devices). */
  async function pushSub(subJson) {
    const s = session();
    if (!s || !subJson || !subJson.endpoint) return;
    try {
      await api('v1/push-sub', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + s.token },
        body: JSON.stringify({ endpoint: subJson.endpoint, keys: subJson.keys, label: deviceLabel() }),
      });
    } catch (e) { /* anonymous pool still catches it via /api/push/subscribe */ }
  }
  async function pushSubRemove(endpoint) {
    const s = session();
    if (!s || !endpoint) return;
    try {
      await api('v1/push-sub', {
        method: 'DELETE',
        headers: { 'Authorization': 'Bearer ' + s.token },
        body: JSON.stringify({ endpoint }),
      });
    } catch (e) { /* ignore */ }
  }

  /** Android app (Capacitor) push: the WebView has NO Web Push, so the APK
   *  registers an FCM token instead. The relay stores it per ACCOUNT and
   *  fans alert notifications out through Firebase. Throws on relay failure
   *  so alerts.js can surface it. The token is cached under FCM_KEY so
   *  fcmSubRemove() can clear it later without passing it around. */
  async function fcmSub(token) {
    const s = session();
    if (!s || !token) return;
    await api('v1/fcm-sub', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + s.token },
      body: JSON.stringify({ token: String(token).slice(0, 512), platform: 'android', label: deviceLabel() }),
    });
    try { localStorage.setItem(FCM_KEY, token); } catch (e) { /* private mode */ }
  }
  async function fcmSubRemove(token) {
    const s = session();
    let tok = token || null;
    if (!tok) { try { tok = localStorage.getItem(FCM_KEY); } catch (e) { /* ignore */ } }
    if (!s || !tok) return;
    try {
      await api('v1/fcm-sub', {
        method: 'DELETE',
        headers: { 'Authorization': 'Bearer ' + s.token },
        body: JSON.stringify({ token: tok }),
      });
    } catch (e) { /* relay may be gone — clear locally anyway */ }
    try { localStorage.removeItem(FCM_KEY); } catch (e) { /* ignore */ }
  }

  /* -------- server-side price watch (app-closed alerts) ----------------
   * While a screen is open the chart evaluates alerts locally. With every
   * screen closed there is no quote stream, so each push-enabled signed-in
   * device mirrors its active BINANCE alert rules to the relay (full
   * replace — the upload IS the account's active watch set) and the
   * relay's cron job evaluates them every minute against Binance public
   * market data, delivering hits through the same push pipeline as
   * /v1/fired. The response carries recent fired events so a one-shot
   * fired in the cloud is marked triggered here too (no double-fire:
   * both legs share the relay's 10-minute per-alert dedupe). */
  async function watchSync(list) {
    const s = session();
    if (!s) return null;
    return api('v1/watch', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + s.token },
      body: JSON.stringify({ alerts: Array.isArray(list) ? list.slice(0, 40) : [] }),
    });
  }
  /** Best-effort clear (push turned off on this device). Other devices with
   *  push still on re-upload their mirror within their next sync tick. */
  async function watchClear() {
    const s = session();
    if (!s) return;
    try {
      await api('v1/watch', {
        method: 'DELETE',
        headers: { 'Authorization': 'Bearer ' + s.token },
        body: '{}',
      });
    } catch (e) { /* ignore */ }
  }

  /* --------------------------------- UI ------------------------------- */

  let status = session() ? 'ok' : 'out';

  function setStatus(s) {
    status = s;
    const el = document.getElementById('cloud-status-dot');
    if (el) el.dataset.s = s;
    // Toolbar at-a-glance dot: visible only while signed in. Signed out
    // (or a failed sign-in attempt with no session) hides it entirely.
    const live = document.getElementById('cloud-live-dot');
    if (live) {
      live.hidden = (s === 'out' || !session());
      live.dataset.s = s;
    }
  }

  const STYLE =
    '.cloud-panel{width:322px}' +
    '.cloud-panel .cloud-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:6px 0}' +
    '.cloud-panel .cloud-status{display:flex;align-items:center;gap:7px;font-size:11px;color:var(--text-2);margin:2px 0 10px}' +
    '.cloud-panel .cloud-dot{width:8px;height:8px;border-radius:50%;background:#9aa3af;flex:0 0 auto}' +
    '.cloud-panel .cloud-dot[data-s="ok"]{background:#12b76a}' +
    '.cloud-panel .cloud-dot[data-s="syncing"]{background:#f59e0b;animation:cloudpulse 1s infinite alternate}' +
    '.cloud-panel .cloud-dot[data-s="error"],.cloud-panel .cloud-dot[data-s="corrupt"]{background:#e2564a}' +
    '@keyframes cloudpulse{from{opacity:.35}to{opacity:1}}' +
    '.cloud-panel input{width:100%;box-sizing:border-box;margin:4px 0;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg,#fff);color:var(--text);font-size:12px}' +
    '.cloud-panel .cloud-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;width:100%;padding:9px 10px;margin-top:8px;border:0;border-radius:8px;background:var(--accent,#1a1f2e);color:#fff;font-size:12px;font-weight:700;cursor:pointer}' +
    '.cloud-panel .cloud-btn:hover{filter:brightness(1.12)}' +
    '.cloud-panel .cloud-btn[disabled]{opacity:.55;cursor:default}' +
    '.cloud-panel .cloud-btn.ghost{background:transparent;color:var(--text);border:1px solid var(--border)}' +
    '.cloud-panel .cloud-btn.danger{background:transparent;color:#e2564a;border:1px solid #e2564a}' +
    '.cloud-panel .cloud-err{color:#e2564a;font-size:11px;margin:6px 0 0;min-height:13px}' +
    '.cloud-panel .cloud-mini{font-size:10.5px;color:var(--text-2);margin:6px 0 0}' +
    '.cloud-panel .cloud-switch{font-size:11px;color:var(--accent,#1a1f2e);background:none;border:0;padding:0;cursor:pointer;font-weight:700}' +
    '.cloud-panel .cloud-inline{display:flex;gap:8px}.cloud-panel .cloud-inline>*{flex:1}' +
    '.cloud-panel label.cloud-check{display:flex;align-items:center;gap:7px;font-size:11.5px;color:var(--text);cursor:pointer;margin:8px 0 2px}' +
    '.cloud-panel hr{border:0;border-top:1px solid var(--border);margin:10px 0}' +
    /* toolbar at-a-glance sync dot (on the cloud icon-btn) */
    '#cloud-btn .cloud-live{position:absolute;top:-2px;right:-2px;width:8px;height:8px;border-radius:50%;background:#9aa3af;box-shadow:0 0 0 2px var(--panel,#fff);pointer-events:none}' +
    '#cloud-btn .cloud-live[data-s="ok"]{background:#12b76a}' +
    '#cloud-btn .cloud-live[data-s="syncing"],#cloud-btn .cloud-live[data-s="deriving"]{background:#f59e0b;animation:cloudpulse 1s infinite alternate}' +
    '#cloud-btn .cloud-live[data-s="error"],#cloud-btn .cloud-live[data-s="corrupt"]{background:#e2564a}' +
    '#cloud-btn .cloud-live[hidden]{display:none}';

  function svgIcon(d, extra) {
    return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' + (extra || '') + '>' + d + '</svg>';
  }
  const CLOUD_SVG = '<path d="M17.5 19a4.5 4.5 0 0 0 .42-8.98 6.5 6.5 0 0 0-12.6 1.74A4 4 0 0 0 6 19.5h11.5z"/>';

  function buildUI() {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    /* v59 — the cloud icon is BACK in the top bar (user ask): accounts,
       sync state and the encrypted workspace panel are one click away
       again. The engine below never stopped running; only the header
       entry point was hidden in v58. On the shared viewer the icon is
       hidden again by the html.cx-viewer CSS rules. */
    const btn = document.createElement('button');
    btn.id = 'cloud-btn';
    btn.className = 'icon-btn';
    btn.title = 'Cloud sync (encrypted)';
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'cloud-panel');
    btn.innerHTML = svgIcon(CLOUD_SVG) + '<span id="cloud-live-dot" class="cloud-live" hidden></span>';

    const ref = document.getElementById('conn-badge') || document.getElementById('theme-btn') || document.getElementById('alerts-btn');
    if (!ref || !ref.parentNode) return;
    ref.parentNode.insertBefore(btn, ref);
    setStatus(status); // sync the live dot with the current state (hidden target, still live)

    const panel = document.createElement('div');
    panel.id = 'cloud-panel';
    panel.className = 'alerts-panel cloud-panel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Cloud sync');
    ref.parentNode.appendChild(panel);

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) render();
    });
    document.addEventListener('click', (e) => {
      if (!panel.hidden && !panel.contains(e.target) && e.target !== btn) {
        panel.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.hidden) { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    });
    render();
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function render() {
    const panel = document.getElementById('cloud-panel');
    if (!panel || panel.hidden) return;
    const s = session();
    const m = meta();
    const dot = '<span class="cloud-dot" id="cloud-status-dot" data-s="' + status + '"></span>';
    let html = '<div class="panel-title">Cloud sync</div>' +
      '<div class="cloud-status">' + dot + '<span>' + ({
        out: 'Signed out — data stays on this device',
        ok: 'Synced' + (m.uploaded ? ' · ' + new Date(m.uploaded).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''),
        syncing: 'Syncing…',
        deriving: 'Deriving keys… (1–2 s)',
        error: 'Sync error — will retry',
        corrupt: 'Cloud copy unreadable',
      })[status] + '</span></div>';
    if (!s) {
      html +=
        '<input id="cloud-handle" autocomplete="username" inputmode="latin" placeholder="Handle (a-z, 0-9, _)" maxlength="20" spellcheck="false">' +
        '<input id="cloud-pass" type="password" autocomplete="current-password" placeholder="Password (min 8 chars)">' +
        '<input id="cloud-pass2" type="password" autocomplete="new-password" placeholder="Repeat password (create mode)" style="display:none">' +
        '<button id="cloud-go" class="cloud-btn" type="button">Sign in</button>' +
        '<button id="cloud-alt" class="cloud-switch" type="button" style="display:block;margin:10px auto 0">New here? Create an encrypted cloud account</button>' +
        '<p class="cloud-mini">Handle + password only — no email. Your password derives the encryption key in this browser and is never sent anywhere, so a lost password means the cloud copy cannot be decrypted.</p>' +
        '<p class="cloud-err" id="cloud-err"></p>';
    } else {
      html +=
        '<div class="cloud-row"><strong style="font-size:12px">@' + esc(s.handle) + '</strong><span style="font-size:10.5px;color:var(--text-2)">' + esc(deviceLabel()) + '</span></div>' +
        '<label class="cloud-check"><input type="checkbox" id="cloud-auto" checked style="width:auto;margin:0"> Auto-sync (edits &amp; deletions upload automatically)</label>' +
        '<div class="cloud-inline">' +
          '<button id="cloud-sync" class="cloud-btn" type="button">Sync now</button>' +
          '<button id="cloud-out" class="cloud-btn ghost" type="button">Sign out</button>' +
        '</div>' +
        '<p class="cloud-mini">Syncs: drawings · fib levels · lock · alerts · indicator layout &amp; libraries. Cloud v' + (m.version || 0) + '.</p>' +
        '<hr>' +
        '<button id="cloud-del" class="cloud-btn danger" type="button">Delete cloud account</button>' +
        '<p class="cloud-mini">Erases the encrypted cloud copy for @' + esc(s.handle) + ' and this session. This device\'s data is kept.</p>' +
        '<p class="cloud-err" id="cloud-err"></p>';
    }
    panel.innerHTML = html;

    const errEl = panel.querySelector('#cloud-err');
    const showErr = (msg) => { if (errEl) errEl.textContent = msg || ''; };

    if (!s) {
      let create = false;
      const pass2 = panel.querySelector('#cloud-pass2');
      const go = panel.querySelector('#cloud-go');
      const alt = panel.querySelector('#cloud-alt');
      alt.addEventListener('click', () => {
        create = !create;
        pass2.style.display = create ? '' : 'none';
        go.textContent = create ? 'Create account' : 'Sign in';
        alt.textContent = create ? 'Already have an account? Sign in' : 'New here? Create an encrypted cloud account';
        showErr('');
      });
      go.addEventListener('click', async () => {
        go.disabled = true;
        showErr('');
        const handle = panel.querySelector('#cloud-handle').value;
        const pass = panel.querySelector('#cloud-pass').value;
        try {
          if (create) await register(handle, pass, pass2.value);
          else await login(handle, pass);
        } catch (err) {
          // NB: no render() here — it would rebuild the panel and wipe the message
          showErr(err.message || 'Something went wrong.');
          go.disabled = false;      // v52.5 — re-arm the button or sign-in is
                                    // dead until the panel is reopened
          setStatus(session() ? 'ok' : 'error');
        }
      });
      panel.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.target.id === 'cloud-pass' || e.target.id === 'cloud-pass2' || e.target.id === 'cloud-handle')) {
          e.preventDefault();
          go.click();
        }
      });
    } else {
      panel.querySelector('#cloud-sync').addEventListener('click', () => doSync(false).catch(() => {}));
      panel.querySelector('#cloud-out').addEventListener('click', () => signOut(false));
      panel.querySelector('#cloud-auto').addEventListener('change', (e) => {
        try { localStorage.setItem(AUTO_KEY, e.target.checked ? '1' : '0'); } catch (err) {}
        toast(e.target.checked ? 'Auto-sync on — edits & deletions upload automatically.' : 'Auto-sync off — use “Sync now” to upload.');
      });
      const del = panel.querySelector('#cloud-del');
      let armed = null;
      del.addEventListener('click', () => {
        if (armed) {
          clearTimeout(armed);
          deleteAccount().catch((e) => { showErr(e.message || 'Delete failed.'); render(); });
          return;
        }
        del.textContent = 'Really delete? Click again — this cannot be undone';
        armed = setTimeout(() => { armed = null; render(); }, 6000);
      });
      try {
        const auto = localStorage.getItem(AUTO_KEY);
        if (auto === '0') panel.querySelector('#cloud-auto').checked = false;
      } catch (e) {}
    }
  }

  /* ------------------------------- wiring ----------------------------- */

  function autoEnabled() {
    try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch (e) { return true; }
  }

  function boot() {
    buildUI();
    /* v59.4 — the previous tab close may have wiped the drawing stores
       (cloud-ephemeral mode). That wipe was US, not the user: consume the
       marker and RESET the deletion baseline to the current (post-wipe)
       state BEFORE any sync runs — otherwise detectTombstones would read
       the stale baseline and tombstone the entire cloud union. */
    try {
      if (session()) {
        if (localStorage.getItem(WIPE_KEY) === '1') {
          localStorage.removeItem(WIPE_KEY);
          /* v59.4 — any tombstones still here are RACE ARTIFACTS of the
             wipe itself (a doSync that ran into the just-cleared store,
             caught in E2E testing): drop them. Real deletion ops are
             authoritative in the cloud and come back on the pull below. */
          localStorage.removeItem(TBC.key);
          lastIds = collectIds();
          saveBaseline();
        }
      } else {
        localStorage.removeItem(WIPE_KEY);
      }
    } catch (e) { /* private mode */ }
    if (session()) {
      setStatus('ok');
      // catch up right away (another device may have uploaded), then periodically
      doSync(true).catch(() => {});
      setInterval(() => {
        const s = session();
        if (!s || !autoEnabled() || document.visibilityState !== 'visible' || syncing) return;
        doSync(true).catch(() => {});
      }, 150000);
    }
    setInterval(() => { if (session() && autoEnabled()) queuePush(); }, 12000);
    /* v59.4 — cloud-ephemeral drawings: clear the drawing stores the moment
       the tab goes away. pagehide fires on close, navigation AND reload;
       suppressWipe guards the sync's own reloads. */
    window.addEventListener('pagehide', wipeEphemeralDrawings);
    /* v60.7 — bfcache restores must re-run boot(): the JS state behind a
       restored page may have wipedNow = true (its stores were cleared at
       pagehide), which silently disables sync for that page instance and
       leaves it staring at an emptied drawing layer. A hard reload heals
       both (boot consumes the wipe marker, drops race tombstones, resets
       the baseline, and pulls the cloud union back in). */
    window.addEventListener('pageshow', (e) => { if (e && e.persisted) location.reload(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && session() && autoEnabled()) {
        const now = snapshot();
        if (now !== lastSnap && session()) {
          // best-effort upload on tab close (keepalive only for small blobs)
          doSync(true).catch(() => {});
        }
      }
    });
    if (C.on) {
      // v54 — record deletions for BOTH collections even with auto-sync off
      // (the tombstone is created locally now and uploads on the next sync)
      C.on('alert-symbols-changed', () => { if (session()) detectTombstones(); if (autoEnabled()) queuePush(); });
      C.on('drawings-changed', () => { if (session()) detectTombstones(); if (autoEnabled()) queuePush(); });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  /* ------------------------------ exports ----------------------------- */

  window.CoreXCloud = {
    url, session, fired, pushSub, pushSubRemove, fcmSub, fcmSubRemove,
    watchSync, watchClear, deviceLabel, sha256Hex,
    vapidPublicKey: CFG.vapidPublicKey,
    relayBase: CFG.base,   // v54.3 — share.js mints its handle proof here
    syncNow: () => doSync(false),
    signOut: () => signOut(false),
  };
})();
