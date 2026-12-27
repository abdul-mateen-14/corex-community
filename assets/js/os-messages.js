/* =========================================================================
 * COREX — Pip "Messages" (os-messages.js) — optional OS messenger bridge.
 * =========================================================================
 * Loaded LAZILY by ai.js the first time you open Messages — ai.js itself
 * still makes zero network requests of its own. This module then speaks to
 * exactly one host: https://os-cloudflare.pages.dev (the OS private
 * messenger), using YOUR own OS API key (osk_…) created in
 * OS → Settings → API access and stored only in this browser.
 *
 * What this module does
 *   - 1:1 chats: end-to-end encrypted exactly like the OS app (the official
 *     OS SDK does ECDH P-256 → HKDF-SHA-256 → AES-256-GCM, AAD = chat id).
 *     The OS relay stores ciphertext only and DELETES each message on
 *     delivery ("deliver-once"), so decoded messages are mirrored in
 *     localStorage (cx-os-t-*) — that mirror is YOUR copy, on your device.
 *   - Groups: server-issued epoch keys (rotating every 24 h, held in memory
 *     only — never persisted), 24 h retention, per-member cursors.
 *   - Unread badge on the Pip launcher while the panel is closed; a slow
 *     background poll collects 1:1 messages and group unread counts.
 *
 * What this module never does
 *   - No analytics, no third-party calls, no logging, no key material in
 *     URLs. All user content is rendered as text (esc()) — never as HTML.
 *   - Group keys and the ECDH identity never leave the device except as
 *     public keys; the API key sits in localStorage until you sign out.
 *
 * One active client per account (the OS rule, same as two OS tabs): if the
 * OS web app is open in another tab, the two fight over the same ECDH slot
 * per chat — the panel shows a notice, and the last publisher wins.
 *
 * Storage keys (all localStorage, all removable from the panel):
 *   cx-os-key       the osk_… API key          cx-os-identity  ECDH keypair (JWK)
 *   cx-os-handle    cached @handle             cx-os-unread    badge counter
 *   cx-os-t-<id>    1:1 transcript mirror      cx-os-cur-<id>  1:1 relay cursor
 *   cx-os-gt-<g>    group transcript mirror    cx-os-gcur-<g>  group cursor
 * Loaded by ai.js via dynamic import('/assets/js/os-messages.js') — a real
 * ES module exporting { mount, unmount, onPanelOpen }.
 * ========================================================================= */

var __cxOsApi = (function () {
  'use strict';

  var OS_SDK = 'https://os-cloudflare.pages.dev/assets/js/os-api-client.js';
  var OS_APP = 'https://os-cloudflare.pages.dev/app/';
  var OS_DOCS = 'https://os-cloudflare.pages.dev/docs/';

  var LS = {
    key: 'cx-os-key',
    handle: 'cx-os-handle',
    badge: 'cx-os-unread',
    identity: 'cx-os-identity',
    seen: 'cx-os-seen'
  };

  function cursK(id) { return 'cx-os-cur-' + id; }
  function gcursK(g) { return 'cx-os-gcur-' + g; }
  function trK(id) { return 'cx-os-t-' + id; }
  function gtrK(g) { return 'cx-os-gt-' + g; }

  /* ---------- tiny utils ---------- */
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
  function readJSON(k, fb) {
    var raw = store(k);
    if (!raw) return fb;
    try { return JSON.parse(raw) || fb; } catch (e) { return fb; }
  }
  function writeJSON(k, o) { try { store(k, JSON.stringify(o)); } catch (e) {} }
  function fmtTime(ts) {
    try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
    catch (e) { return ''; }
  }
  function dayLabel(ts) {
    var d = new Date(ts), n = new Date();
    var same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
    if (same) return fmtTime(ts);
    var y = new Date(n.getTime() - 86400000);
    var yest = d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate();
    return (yest ? 'Yesterday ' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ') + fmtTime(ts);
  }
  function lstore(key) {
    return { get: function () { return store(key); }, set: function (v) { store(key, v); } };
  }

  var STYLE =
    '.cx-os-root{flex:1 1 auto;display:flex;flex-direction:column;min-height:0;font-family:inherit}' +
    '.cx-os-top{display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:1px solid var(--px-b);flex:0 0 auto}' +
    '.cx-os-back{background:none;border:1px solid var(--px-b);color:var(--px-m);border-radius:9px;width:28px;height:28px;cursor:pointer;font-size:14px;line-height:1;padding:0;flex:0 0 auto}' +
    '.cx-os-back:hover{color:var(--px-t);border-color:var(--px-g)}' +
    '.cx-os-tt{min-width:0;flex:1 1 auto}.cx-os-name{font-weight:700;font-size:12.5px;line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.cx-os-sub{font-size:10.5px;color:var(--px-m);line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.cx-os-act{background:none;border:1px solid var(--px-b);color:var(--px-m);border-radius:9px;padding:5px 9px;font-size:10.5px;cursor:pointer;font-family:inherit;white-space:nowrap;flex:0 0 auto}' +
    '.cx-os-act:hover{color:var(--px-t);border-color:var(--px-g)}.cx-os-act.warn:hover{color:var(--px-d);border-color:var(--px-d)}' +
    '.cx-os-body{flex:1 1 auto;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px;scrollbar-width:thin;scrollbar-color:var(--mid,rgba(255,255,255,.18)) transparent}' +
    '.cx-os-body::-webkit-scrollbar{width:6px}.cx-os-body::-webkit-scrollbar-thumb{background:var(--mid,rgba(255,255,255,.16));border-radius:99px}' +
    '.cx-os-note{font-size:11px;color:var(--px-m);line-height:1.5;background:var(--px-c);border:1px dashed var(--px-b);border-radius:10px;padding:8px 10px}' +
    '.cx-os-note b{color:var(--px-t)}.cx-os-note a{color:var(--px-g)}' +
    '.cx-os-err{font-size:11.5px;color:var(--px-d);line-height:1.5;background:rgba(255,93,93,.08);border:1px solid rgba(255,93,93,.35);border-radius:10px;padding:8px 10px}' +
    '.cx-os-sec{font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--px-m);font-weight:700;margin:6px 0 -2px}' +
    '.cx-os-row{display:flex;align-items:center;gap:9px;padding:9px 10px;border:1px solid var(--px-b);background:var(--px-c);border-radius:12px;cursor:pointer;text-align:left;width:100%;font-family:inherit;color:var(--px-t)}' +
    '.cx-os-row:hover{border-color:var(--px-g)}' +
    '.cx-os-ava{width:30px;height:30px;border-radius:50%;background:var(--accent-soft,rgba(240,185,11,.15));color:var(--px-g);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12.5px;flex:0 0 auto;position:relative}' +
    '.cx-os-ava.on::after{content:"";position:absolute;right:-1px;bottom:-1px;width:9px;height:9px;border-radius:50%;background:var(--px-u);border:2px solid var(--panel,var(--px-c))}' +
    '.cx-os-rmain{min-width:0;flex:1 1 auto;display:flex;flex-direction:column;gap:1px}.cx-os-rname{display:block;font-weight:700;font-size:12px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.cx-os-rprev{display:block;font-size:10.5px;color:var(--px-m);line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.cx-os-rside{flex:0 0 auto;text-align:right;display:flex;flex-direction:column;gap:3px;align-items:flex-end}' +
    '.cx-os-pill{font-size:9px;font-weight:800;letter-spacing:.06em;padding:2px 7px;border-radius:999px;border:1px solid var(--px-b);color:var(--px-m);text-transform:uppercase}' +
    '.cx-os-pill.unread{background:var(--px-g);color:#14161b;border-color:transparent}' +
    '.cx-os-pill.wait{color:var(--px-g);border-color:var(--px-g)}' +
    '.cx-os-tabs{display:flex;gap:6px}.cx-os-tabs .cx-os-act.on{color:var(--px-t);border-color:var(--px-g)}' +
    '.cx-os-inrow{display:flex;gap:8px;padding:10px 12px;border-top:1px solid var(--px-b);flex:0 0 auto;align-items:stretch}' +
    '.cx-os-in{flex:1;min-width:0;background:var(--px-c);border:1px solid var(--px-b);border-radius:12px;color:var(--px-t);padding:9px 12px;font:inherit;font-size:12.5px;outline:none;min-height:38px}' +
    '.cx-os-in:focus{border-color:var(--px-g)}.cx-os-in::placeholder{color:var(--px-m)}' +
    '.cx-os-send{width:38px;height:38px;flex:0 0 auto;border-radius:12px;border:1px solid var(--px-b);background:var(--px-g);color:#14161b;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}' +
    '.cx-os-send:hover{filter:brightness(1.08)}.cx-os-send svg{width:16px;height:16px}' +
    '.cx-os-send:disabled{opacity:.45;cursor:default}' +
    '.cx-os-brow{display:flex;gap:8px;align-items:flex-end}.cx-os-brow.me{justify-content:flex-end}' +
    '.cx-os-bub{max-width:84%;padding:8px 11px;border-radius:14px;border-bottom-left-radius:5px;background:var(--px-c);border:1px solid var(--px-b);line-height:1.5;font-size:12.5px;overflow-wrap:anywhere}' +
    '.cx-os-brow.me .cx-os-bub{border-bottom-left-radius:14px;border-bottom-right-radius:5px;background:var(--accent-soft,rgba(240,185,11,.13));border-color:transparent}' +
    '.cx-os-bmeta{font-size:9.5px;color:var(--px-m);margin-top:3px}' +
    '.cx-os-bfrom{font-size:10px;font-weight:700;color:var(--px-g);margin-bottom:2px}' +
    '.cx-os-media{font-size:11px;color:var(--px-m);font-style:italic}' +
    '.cx-os-day{text-align:center;font-size:9.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--px-m);font-weight:700;margin:4px 0 -2px}' +
    '.cx-os-spin{display:inline-flex;gap:4px;padding:3px 2px}.cx-os-spin i{width:5px;height:5px;border-radius:50%;background:var(--px-m);animation:cx-os-tb 1s ease-in-out infinite}.cx-os-spin i:nth-child(2){animation-delay:.15s}.cx-os-spin i:nth-child(3){animation-delay:.3s}' +
    '@keyframes cx-os-tb{0%,100%{opacity:.35;transform:translateY(0)}50%{opacity:1;transform:translateY(-2px)}}' +
    '.cx-os-hint{font-size:10.5px;color:var(--px-m);line-height:1.5;margin-top:-4px}' +
    '.cx-os-hidden{display:none!important}';

  /* ---------- module state ---------- */
  var api = null;            /* { panel, msgs, chipsEl, inrow, setDot, onClosed } */
  var root = null, topEl = null, bodyEl = null, footEl = null;
  var styleEl = null;
  var mounted = false;
  var sdkPromise = null;
  var client = null;
  var myHandle = null;
  var chats = {};            /* chatId -> SDK open() handle (cached per session) */
  var groups = {};           /* groupId -> SDK openGroup() handle */
  var active = null;         /* { kind:'chat'|'group', id } */
  var threadTimer = null, rosterTimer = null, bgTimer = null;
  var lastRoster = null;     /* { chats:[], groups:[] } */
  var rosterTab = 'chats';
  var endedStates = {};      /* id -> 'wait'|'ended' cached from roster */
  var peerPubSeen = {};      /* chatId -> last peer_pub */
  var busy = false;

  /* ---------- badge ---------- */
  function unreadAdd(n) {
    var cur = Number(store(LS.badge) || 0) + n;
    store(LS.badge, String(cur));
    if (api && api.setDot) api.setDot(true);
  }
  function unreadReset() {
    store(LS.badge, null);
    if (api && api.setDot) api.setDot(false);
  }
  function unreadCount() { return Number(store(LS.badge) || 0); }

  /* ---------- SDK ---------- */
  function loadSDK() {
    if (!sdkPromise) {
      sdkPromise = import(OS_SDK).catch(function (e) {
        sdkPromise = null;
        throw e;
      });
    }
    return sdkPromise;
  }
  function getKey() { return (store(LS.key) || '').trim(); }
  function makeClient(key) {
    return loadSDK().then(function (mod) {
      return { mod: mod, client: new mod.OSClient({ apiKey: key, storageKey: LS.identity }) };
    });
  }
  function connect() {
    var key = getKey();
    if (!key) return Promise.reject(new Error('no_key'));
    return makeClient(key).then(function (r) {
      client = r.client;
      return client.me();
    }).then(function (me) {
      myHandle = me.user.handle;
      store(LS.handle, myHandle);
      startBackground();
      return me;
    });
  }
  function disconnect(eraseLocal) {
    if (client) {
      try { client.stopAll(); client.forgetGroupKeys(); } catch (e) {}
    }
    client = null;
    myHandle = null;
    chats = {};
    groups = {};
    lastRoster = null;
    stopTimers();
    store(LS.key, null);
    store(LS.handle, null);
    store(LS.badge, null);
    try { localStorage.removeItem(LS.identity); } catch (e) {}
    if (eraseLocal) eraseLocalCopies();
    if (api && api.setDot) api.setDot(false);
  }
  function eraseLocalCopies() {
    try {
      var kill = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && /^(cx-os-t-|cx-os-gt-|cx-os-cur-|cx-os-gcur-)/.test(k)) kill.push(k);
      }
      kill.forEach(function (k) { localStorage.removeItem(k); });
      store(LS.seen, null);
    } catch (e) {}
  }
  function stopTimers(keepBg) {
    if (threadTimer) { clearInterval(threadTimer); threadTimer = null; }
    if (rosterTimer) { clearInterval(rosterTimer); rosterTimer = null; }
    if (!keepBg && bgTimer) { clearInterval(bgTimer); bgTimer = null; }
  }

  /* ---------- transcripts ---------- */
  function transcriptFor(kind, id) {
    var key = kind === 'group' ? gtrK(id) : trK(id);
    return {
      load: function () { return readJSON(key, []); },
      append: function (m) {
        if (m && typeof m.text === 'string' && /^(OSTYPE1|OSPROF1|OSCALL1)\|/.test(m.text)) return readJSON(key, []);
        var items = readJSON(key, []);
        if (m && m.uid && items.some(function (x) { return x.uid === m.uid; })) return items;
        var from = (m.from === 'me' || !m.from) ? (myHandle || 'me') : m.from;
        items.push({ uid: m.uid, from: from, text: m.text, media: m.media || null, ts: m.ts || Date.now() });
        if (items.length > 400) items = items.slice(-400);
        writeJSON(key, items);
        return items;
      },
      clear: function () { writeJSON(key, []); }
    };
  }
  function pendingFor(kind, id) {
    var seen = readJSON(LS.seen, {});
    return Number(seen[kind + ':' + id + ':n'] || 0);
  }
  function bumpPending(kind, id, n) {
    if (!n) return;
    var seen = readJSON(LS.seen, {});
    var k = kind + ':' + id + ':n';
    seen[k] = Number(seen[k] || 0) + n;
    writeJSON(LS.seen, seen);
  }
  function clearPending(kind, id) {
    var seen = readJSON(LS.seen, {});
    delete seen[kind + ':' + id + ':n'];
    writeJSON(LS.seen, seen);
  }

  /* ---------- receive pipelines ---------- */
  function ensureChat(id, waitPeer) {
    if (chats[id]) return Promise.resolve(chats[id]);
    return client.open(id, { waitForPeer: !!waitPeer, storage: lstore(trK(id)) }).then(function (h) {
      chats[id] = h;
      return h;
    });
  }
  function recvOnce(chatId, intoPending) {
    return ensureChat(chatId, false).then(function (h) {
      var after = Number(store(cursK(chatId)) || 0);
      return client.recv(h, after).then(function (d) {
        if (d.peer_pub && peerPubSeen[chatId] && d.peer_pub !== peerPubSeen[chatId]) {
          /* peer re-keyed (app reload): re-derive once, future rows decode */
          delete chats[chatId];
          peerPubSeen[chatId] = d.peer_pub;
          return ensureChat(chatId, false).then(function (h2) {
            return client.recv(h2, after).then(process);
          });
        }
        if (d.peer_pub) peerPubSeen[chatId] = d.peer_pub;
        return process(d);
        function process(dd) {
          store(cursK(chatId), String(dd.cursor));
          var fresh = 0;
          for (var i = 0; i < dd.msgs.length; i++) {
            if (dd.msgs[i] && typeof dd.msgs[i].text === 'string' && /^(OSTYPE1|OSPROF1|OSCALL1)\|/.test(dd.msgs[i].text)) continue;
            transcriptFor('chat', chatId).append(dd.msgs[i]);
            fresh++;
          }
          if (dd.state) {
            var wasState = endedStates[chatId];
            endedStates[chatId] = dd.state === 0 ? 'wait' : (dd.state === 2 ? 'ended' : null);
            if (wasState !== endedStates[chatId] && active && active.kind === 'chat' && active.id === chatId) {
              renderThread();
              var pill2 = topEl.querySelector('#cx-os-cstate');
              if (pill2) pill2.textContent = endedStates[chatId] === 'wait' ? 'waiting' : (endedStates[chatId] === 'ended' ? 'ended' : 'e2e');
            }
          }
          if (fresh) {
            if (intoPending && !(active && active.kind === 'chat' && active.id === chatId)) {
              bumpPending('chat', chatId, fresh);
              unreadAdd(fresh);
            }
            if (active && active.kind === 'chat' && active.id === chatId) renderThread();
            else renderRosterPreserve();
          }
          return dd;
        }
      });
    });
  }
  function recvGroupOnce(g, intoPending) {
    var handleP = groups[g]
      ? Promise.resolve(groups[g])
      : client.openGroup(g, { storage: lstore(gtrK(g)) }).then(function (h) { groups[g] = h; return h; });
    return handleP.then(function (h) {
      var after = Number(store(gcursK(g)) || 0);
      return client.recvGroup(h, after).then(function (d) {
        store(gcursK(g), String(d.cursor));
        var fresh = 0;
        for (var i = 0; i < d.msgs.length; i++) {
          if (d.msgs[i] && typeof d.msgs[i].text === 'string' && /^(OSTYPE1|OSPROF1|OSCALL1)\|/.test(d.msgs[i].text)) continue;
          transcriptFor('group', g).append(d.msgs[i]);
          fresh++;
        }
        if (fresh) {
          if (intoPending && !(active && active.kind === 'group' && active.id === g)) {
            bumpPending('group', g, fresh);
            unreadAdd(fresh);
          }
          if (active && active.kind === 'group' && active.id === g) renderThread();
          else renderRosterPreserve();
        }
        return d;
      });
    });
  }
  /* group backfill on first open: pull the 24 h window page by page */
  function backfillGroup(g) {
    var stored = store(gcursK(g));
    if (stored !== null) return Promise.resolve(); /* we have a cursor already */
    var pages = 0;
    function page(after) {
      if (pages++ > 12) return Promise.resolve();
      return client.recvGroup(groups[g] || g, after).then(function (d) {
        store(gcursK(g), String(d.cursor));
        for (var i = 0; i < d.msgs.length; i++) transcriptFor('group', g).append(d.msgs[i]);
        if (d.msgs.length) return page(d.cursor);
      });
    }
    return page(0);
  }

  /* ---------- background loop ---------- */
  function startBackground() {
    if (bgTimer) return;
    bgTimer = setInterval(function () {
      if (!client || busy) return;
      bgTick();
    }, 45000);
  }
  function bgTick() {
    var panelOpen = !!(api && api.isPanelOpen && api.isPanelOpen());
    var intoPending = !panelOpen;
    /* 1:1: collect for every chat opened this session… */
    Object.keys(chats).forEach(function (id) {
      recvOnce(id, intoPending).catch(function () {});
    });
    /* …and adopt NEW state-1 chats that appeared while the panel was shut
     * (publishing our persisted key is idempotent — the peer sees no change) */
    client.listChats().then(function (d) {
      ((d && d.chats) || []).forEach(function (c) {
        if (c.state === 1 && !chats[c.id]) {
          ensureChat(c.id, false).then(function () {
            return recvOnce(c.id, intoPending);
          }).catch(function () {});
        }
      });
    }).catch(function () {});
    /* groups: the server computes unread per member — fetch when it counts */
    client.listGroups().then(function (d) {
      var gl = (d && d.groups) || [];
      gl.forEach(function (g) {
        if (g.unread > 0 && !groups[g.g]) {
          if (intoPending) {
            bumpPending('group', g.g, g.unread);
            unreadAdd(g.unread);
          }
          recvGroupOnce(g.g, false).catch(function () {});
        }
      });
    }).catch(function () {});
  }

  /* ---------- UI scaffolding ---------- */
  function buildUI() {
    if (root && root.parentNode) return;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'cx-os-style';
      styleEl.textContent = STYLE;
      document.head.appendChild(styleEl);
    }
    root = document.createElement('div');
    root.className = 'cx-os-root';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Messages — OS messenger inside Pip');
    topEl = document.createElement('div');
    topEl.className = 'cx-os-top';
    bodyEl = document.createElement('div');
    bodyEl.className = 'cx-os-body';
    footEl = document.createElement('div');
    footEl.className = 'cx-os-inrow cx-os-hidden';
    root.appendChild(topEl);
    root.appendChild(bodyEl);
    root.appendChild(footEl);
    api.panel.appendChild(root);
    api.msgs.classList.add('cx-os-hidden');
    api.chipsEl.classList.add('cx-os-hidden');
    api.inrow.classList.add('cx-os-hidden');
  }
  function destroyUI() {
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = topEl = bodyEl = footEl = null;
    if (api) {
      api.msgs.classList.remove('cx-os-hidden');
      api.chipsEl.classList.remove('cx-os-hidden');
      api.inrow.classList.remove('cx-os-hidden');
    }
    if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    styleEl = null;
    active = null;
  }
  function setTop(html) { topEl.innerHTML = html; }
  function showComposer(placeholder, onSend) {
    footEl.classList.remove('cx-os-hidden');
    footEl.innerHTML = '';
    var inp = document.createElement('input');
    inp.className = 'cx-os-in';
    inp.type = 'text';
    inp.placeholder = placeholder || 'Message…';
    inp.setAttribute('aria-label', placeholder || 'Message');
    inp.maxLength = 2000;
    inp.autocomplete = 'off';
    var send = document.createElement('button');
    send.className = 'cx-os-send';
    send.type = 'button';
    send.setAttribute('aria-label', 'Send');
    send.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 21l21-9L2 3v7l15 2-15 2v7z" fill="currentColor"/></svg>';
    function go() {
      var v = (inp.value || '').trim();
      if (!v) return;
      inp.value = '';
      onSend(v);
    }
    send.addEventListener('click', go);
    inp.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); go(); }
    });
    footEl.appendChild(inp);
    footEl.appendChild(send);
    setTimeout(function () { try { inp.focus(); } catch (e) {} }, 30);
  }
  function hideComposer() {
    footEl.classList.add('cx-os-hidden');
    footEl.innerHTML = '';
  }
  function backBtn(label) {
    return '<button class="cx-os-back" data-act="back" aria-label="Back to conversations">\u2039</button>' +
      '<div class="cx-os-tt"><div class="cx-os-name">' + esc(label) + '</div></div>';
  }
  function bindBack() {
    var b = topEl.querySelector('[data-act="back"]');
    if (b) b.addEventListener('click', function () { showRoster(); });
  }

  /* ---------- views: connect ---------- */
  function viewConnect(errText) {
    mounted = true;
    buildUI();
    active = null;
    hideComposer();
    setTop('<div class="cx-os-tt"><div class="cx-os-name">Messages</div>' +
      '<div class="cx-os-sub">connect your OS account</div></div>' +
      '<button class="cx-os-act" data-act="exit">Back to Pip</button>');
    topEl.querySelector('[data-act="exit"]').addEventListener('click', exitToPip);
    bodyEl.innerHTML =
      '<div class="cx-os-note"><b>Messages brings your OS account into Pip.</b> ' +
      'OS is an end-to-end encrypted messenger — 1:1 chats are sealed on this device ' +
      '(AES-256-GCM) and the relay only ever holds ciphertext that is deleted on delivery. ' +
      'Groups use keys the OS server issues to members and rotates every 24 hours.</div>' +
      '<div class="cx-os-sec">Connect in three steps</div>' +
      '<div class="cx-os-note">1. Open <a href="' + OS_APP + '" target="_blank" rel="noopener">OS</a> \u2192 Settings \u2192 API access.<br>' +
      '2. Create a key named <b>CoreX</b> — it is shown once (<code>osk_…</code>).<br>' +
      '3. Paste it below. It stays in this browser and you can revoke it in OS at any time.</div>' +
      (errText ? '<div class="cx-os-err">' + esc(errText) + '</div>' : '') +
      '<input class="cx-os-in" id="cx-os-key-in" type="password" placeholder="osk_…  (your OS API key)" ' +
      'aria-label="OS API key" autocomplete="off" spellcheck="false" maxlength="64">' +
      '<button class="cx-os-act" id="cx-os-go" style="padding:9px 12px;font-size:12px">Connect</button>' +
      '<p class="cx-os-hint">No OS account yet? Create one at <a href="' + OS_APP + '" target="_blank" rel="noopener">os-cloudflare.pages.dev</a> — a handle and a password, nothing else. ' +
      'Developer docs: <a href="' + OS_DOCS + '" target="_blank" rel="noopener">/docs/</a>. ' +
      'What this stores and sends: see <a href="/privacy.html" target="_blank" rel="noopener">Privacy</a>, section 6.</p>';
    var inp = bodyEl.querySelector('#cx-os-key-in');
    var go = bodyEl.querySelector('#cx-os-go');
    function attempt() {
      var v = (inp.value || '').trim();
      if (!v) { inp.focus(); return; }
      if (!/^osk_[0-9a-f]{40}$/.test(v)) {
        viewConnect('That does not look like an OS API key — it should start with osk_ followed by 40 characters. Create one in OS \u2192 Settings \u2192 API access.');
        return;
      }
      go.disabled = true;
      go.textContent = 'Connecting…';
      busy = true;
      store(LS.key, v);
      connect().then(function (me) {
        busy = false;
        showRoster();
      }).catch(function (e) {
        busy = false;
        store(LS.key, null);
        client = null;
        var msg = (e && e.body && e.body.message) || (e && e.message) || 'Could not reach the OS API.';
        if (e && e.status === 401) msg = 'That key was not accepted (invalid or revoked). Create a fresh one in OS \u2192 Settings \u2192 API access.';
        viewConnect(msg);
      });
    }
    go.addEventListener('click', attempt);
    inp.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); attempt(); }
    });
    setTimeout(function () { try { inp.focus(); } catch (e) {} }, 30);
  }

  /* ---------- views: roster ---------- */
  function refreshRoster() {
    if (!client) return Promise.reject(new Error('no_client'));
    return Promise.all([
      client.listChats().catch(function () { return { chats: [] }; }),
      client.listGroups().catch(function () { return { groups: [] }; })
    ]).then(function (res) {
      lastRoster = {
        chats: res[0].chats || [],
        groups: res[1].groups || []
      };
      (lastRoster.chats).forEach(function (c) {
        endedStates[c.id] = c.state === 0 ? 'wait' : (c.state === 2 ? 'ended' : null);
      });
      return lastRoster;
    });
  }
  function renderRosterPreserve() {
    if (active) return; /* don't stomp an open thread */
    if (root && !bodyEl.querySelector('#cx-os-key-in')) renderRoster();
  }
  function showRoster() {
    active = null;
    hideComposer();
    setTop('<div class="cx-os-tt"><div class="cx-os-name">Messages</div>' +
      '<div class="cx-os-sub">' + esc(myHandle ? '@' + myHandle : 'OS account') + ' \u00b7 encrypted via OS</div></div>' +
      '<button class="cx-os-act" data-act="exit">Back to Pip</button>' +
      '<button class="cx-os-act warn" data-act="signout" aria-label="Sign out of OS">Sign out</button>');
    topEl.querySelector('[data-act="exit"]').addEventListener('click', exitToPip);
    topEl.querySelector('[data-act="signout"]').addEventListener('click', confirmSignOut);
    bodyEl.innerHTML = '<div class="cx-os-note"><span class="cx-os-spin"><i></i><i></i><i></i></span> loading conversations…</div>';
    refreshRoster().then(renderRoster).catch(function (e) {
      var msg = (e && e.status === 401)
        ? 'Your OS key was revoked or expired — connect again.'
        : 'Could not reach the OS API. Check your connection and try again.';
      viewConnect(msg);
    });
    if (!rosterTimer) {
      rosterTimer = setInterval(function () {
        if (active || !client || busy) return;
        refreshRoster().then(renderRoster).catch(function () {});
      }, 20000);
    }
  }
  function renderRoster() {
    if (!lastRoster || active) return;
    var html = '';
    html += '<div class="cx-os-inrow" style="border:1px solid var(--px-b);border-radius:12px;padding:6px">' +
      '<input class="cx-os-in" id="cx-os-newchat" type="text" placeholder="Start a chat — @handle" aria-label="Start a chat with an OS handle" maxlength="24">' +
      '<button class="cx-os-act" id="cx-os-newgo" style="padding:8px 11px">Chat</button></div>';
    html += '<div class="cx-os-tabs"><button class="cx-os-act on" data-tab="chats">Chats (' + lastRoster.chats.length + ')</button>' +
      '<button class="cx-os-act" data-tab="groups">Groups (' + lastRoster.groups.length + ')</button></div>';
    if (rosterTab === 'chats') {
      if (!lastRoster.chats.length) {
        html += '<div class="cx-os-note">No 1:1 conversations yet. Type a handle above — the OS account gets a notification and can accept when they next open OS.</div>';
      }
      lastRoster.chats.forEach(function (c) {
        var peer = String(c.peer || '').replace(/^@/, '');
        var tail = transcriptFor('chat', c.id).load();
        for (var ti = tail.length - 1; ti >= 0; ti--) {
          if (tail[ti] && typeof tail[ti].text === 'string' && /^(OSTYPE1|OSPROF1|OSCALL1)\|/.test(tail[ti].text)) tail.splice(ti, 1);
        }
        var last = tail.length ? tail[tail.length - 1] : null;
        var prev = last ? ((last.from === myHandle ? 'You: ' : '') + (last.media ? '[attachment] ' : '') + String(last.text || '').slice(0, 60)) : (c.state === 0 ? 'Waiting for @' + peer + ' to accept…' : 'No messages yet');
        var st = c.state === 0 ? '<span class="cx-os-pill wait">waiting</span>' : '';
        var pend = pendingFor('chat', c.id);
        html += '<button class="cx-os-row" data-chat="' + esc(c.id) + '">' +
          '<span class="cx-os-ava' + (c.online ? ' on' : '') + '">' + esc((peer[0] || '?').toUpperCase()) + '</span>' +
          '<span class="cx-os-rmain"><span class="cx-os-rname">@' + esc(peer) + '</span>' +
          '<span class="cx-os-rprev">' + esc(prev) + '</span></span>' +
          '<span class="cx-os-rside">' + (pend ? '<span class="cx-os-pill unread">' + pend + ' new</span>' : '') + st + '</span></button>';
      });
    } else {
      if (!lastRoster.groups.length) {
        html += '<div class="cx-os-note">You are not in any group yet. The public <b>CoreX General Chat Group</b> is open to everyone.</div>' +
          '<button class="cx-os-act" id="cx-os-joingen" style="padding:8px 11px">Join CoreX General Chat Group</button>';
      }
      lastRoster.groups.forEach(function (g) {
        var pend = pendingFor('group', g.g) || g.unread || 0;
        html += '<button class="cx-os-row" data-group="' + esc(g.g) + '">' +
          '<span class="cx-os-ava">' + esc((g.name || 'G')[0].toUpperCase()) + '</span>' +
          '<span class="cx-os-rmain"><span class="cx-os-rname">' + esc(g.name || 'Group') + '</span>' +
          '<span class="cx-os-rprev">' + (g.is_public ? 'public group' : 'private group') + ' \u00b7 keys rotate every 24 h</span></span>' +
          '<span class="cx-os-rside">' + (pend ? '<span class="cx-os-pill unread">' + pend + ' new</span>' : '') + '</span></button>';
      });
      html += '<div class="cx-os-sec">Find public groups</div>' +
        '<div class="cx-os-inrow" style="border:1px solid var(--px-b);border-radius:12px;padding:6px">' +
        '<input class="cx-os-in" id="cx-os-gq" type="text" placeholder="Search public groups…" aria-label="Search public groups" maxlength="40">' +
        '<button class="cx-os-act" id="cx-os-ggo" style="padding:8px 11px">Find</button></div><div id="cx-os-gres"></div>';
    }
    bodyEl.innerHTML = html;
    bodyEl.scrollTop = 0;
    var newIn = bodyEl.querySelector('#cx-os-newchat');
    var newGo = bodyEl.querySelector('#cx-os-newgo');
    if (newGo) newGo.addEventListener('click', function () { startChat(newIn.value); });
    if (newIn) newIn.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); startChat(newIn.value); }
    });
    var jg = bodyEl.querySelector('#cx-os-joingen');
    if (jg) jg.addEventListener('click', function () {
      jg.disabled = true;
      client.joinGroup('corex-general').then(function () {
        return refreshRoster();
      }).then(function () { rosterTab = 'groups'; renderRoster(); }).catch(function (e) {
        jg.disabled = false;
        toastNote('Could not join: ' + ((e && e.message) || 'unknown error'));
      });
    });
    var gq = bodyEl.querySelector('#cx-os-gq');
    var ggo = bodyEl.querySelector('#cx-os-ggo');
    if (ggo) ggo.addEventListener('click', function () {
      var q = (gq.value || '').trim();
      if (!q) return;
      var res = bodyEl.querySelector('#cx-os-gres');
      res.innerHTML = '<div class="cx-os-hint">searching…</div>';
      client.discoverGroups(q).then(function (d) {
        var gl = d.groups || [];
        if (!gl.length) { res.innerHTML = '<div class="cx-os-hint">No public groups match \u201c' + esc(q) + '\u201d.</div>'; return; }
        res.innerHTML = gl.map(function (g) {
          return '<button class="cx-os-row" data-join="' + esc(g.g) + '">' +
            '<span class="cx-os-ava">' + esc((g.name || 'G')[0].toUpperCase()) + '</span>' +
            '<span class="cx-os-rmain"><span class="cx-os-rname">' + esc(g.name) + '</span>' +
            '<span class="cx-os-rprev">' + (g.members || 0) + ' members \u00b7 ' + (g.joined ? 'joined' : 'public — tap to join') + '</span></span></button>';
        }).join('');
        [].forEach.call(res.querySelectorAll('[data-join]'), function (b) {
          b.addEventListener('click', function () {
            var gid = b.getAttribute('data-join');
            b.disabled = true;
            client.joinGroup(gid).then(function () {
              return refreshRoster();
            }).then(function () { rosterTab = 'groups'; renderRoster(); }).catch(function (e) {
              b.disabled = false;
              toastNote('Could not join: ' + ((e && e.message) || 'error'));
            });
          });
        });
      }).catch(function () {
        res.innerHTML = '<div class="cx-os-hint">Search failed — try again in a moment.</div>';
      });
    });
    [].forEach.call(bodyEl.querySelectorAll('[data-tab]'), function (b) {
      b.addEventListener('click', function () {
        rosterTab = b.getAttribute('data-tab');
        renderRoster();
      });
    });
    [].forEach.call(bodyEl.querySelectorAll('[data-chat]'), function (b) {
      b.addEventListener('click', function () { openChatThread(b.getAttribute('data-chat')); });
    });
    [].forEach.call(bodyEl.querySelectorAll('[data-group]'), function (b) {
      b.addEventListener('click', function () { openGroupThread(b.getAttribute('data-group')); });
    });
  }
  function toastNote(text) {
    if (!bodyEl) return;
    var n = document.createElement('div');
    n.className = 'cx-os-note';
    n.textContent = text;
    bodyEl.insertBefore(n, bodyEl.firstChild);
    setTimeout(function () { if (n.parentNode) n.parentNode.removeChild(n); }, 5000);
  }
  function startChat(handleRaw) {
    var h = String(handleRaw || '').trim().replace(/^@/, '');
    if (!h) return;
    if (!client) { viewConnect(); return; }
    busy = true;
    client.createChat(h).then(function (d) {
      busy = false;
      var id = d.chat.id;
      lastRoster = lastRoster || { chats: [], groups: [] };
      if (!lastRoster.chats.some(function (c) { return c.id === id; })) {
        lastRoster.chats.unshift({ id: id, peer: '@' + h, state: d.chat.state, online: false });
      }
      return openChatThread(id);
    }).catch(function (e) {
      busy = false;
      var msg = (e && e.status === 404) ? 'No OS account with the handle \u201c' + esc(h) + '\u201d.' :
        ((e && e.body && e.body.message) || 'Could not create the chat.');
      toastNote(msg);
    });
  }

  /* ---------- views: 1:1 thread ---------- */
  function openChatThread(id) {
    var c = lastRoster && lastRoster.chats.filter(function (x) { return x.id === id; })[0];
    var peer = c ? String(c.peer || '').replace(/^@/, '') : 'chat';
    active = { kind: 'chat', id: id };
    clearPending('chat', id);
    unreadReset();
    setTop(backBtn('@' + peer) +
      '<span class="cx-os-pill" id="cx-os-cstate">' + (endedStates[id] === 'wait' ? 'waiting' : 'e2e') + '</span>');
    bindBack();
    renderThread();
    showComposer(endedStates[id] === 'ended' ? 'This conversation has ended' : 'Message @' + peer + '…', sendChatMsg);
    ensureChat(id, false).then(function () {
      return recvOnce(id, false);
    }).catch(function (e) {
      if (active && active.id === id && e && (e.code === 'chat_not_active' || e.status === 409)) {
        var note = bodyEl.querySelector('#cx-os-livenote');
        if (note) note.innerHTML = '<b>Waiting for @' + esc(peer) + '</b> — they have not opened OS yet. Messages you send stay sealed on the relay for one hour until they accept.';
      }
    });
    startThreadLoop();
  }
  function startThreadLoop() {
    if (threadTimer) clearInterval(threadTimer);
    threadTimer = setInterval(function () {
      if (!active || !client || busy) return;
      if (active.kind === 'chat') recvOnce(active.id, false).catch(function () {});
      else recvGroupOnce(active.id, false).catch(function () {});
    }, 2500);
  }
  function renderThread() {
    if (!active) return;
    var isChat = active.kind === 'chat';
    var items = transcriptFor(isChat ? 'chat' : 'group', active.id).load();
    var html = '';
    if (isChat && !document.querySelector('#cx-os-oneapp')) {
      html += '<div class="cx-os-note" id="cx-os-oneapp"><b>One app at a time.</b> Like two OS tabs, Pip and the OS web app share one encryption slot per chat — if OS is open elsewhere, close it here first, or messages may not decode.</div>';
    }
    if (isChat && endedStates[active.id] === 'ended') {
      html += '<div class="cx-os-note" id="cx-os-livenote"><b>This conversation has ended.</b> The relay was wiped by one of the parties — what you see is the local mirror on this device.</div>';
    } else if (isChat && endedStates[active.id] === 'wait') {
      html += '<div class="cx-os-note" id="cx-os-livenote"><b>Invitation sent.</b> The composer unlocks when the other side accepts in OS.</div>';
    } else if (!isChat) {
      html += '<div class="cx-os-note" id="cx-os-livenote"><b>Group</b> — messages are kept 24 h so offline members catch up, and the key rotates daily (issued by OS to members only). New members never see older history.</div>';
    }
    if (!items.length) {
      html += '<div class="cx-os-hint">No messages on this device yet' + (isChat ? ' — anything sent before you connected stayed on the relay only.' : '.') + '</div>';
    }
    var lastDay = '';
    for (var i = 0; i < items.length; i++) {
      var m = items[i];
      var day = new Date(m.ts || Date.now()).toDateString();
      if (day !== lastDay) { html += '<div class="cx-os-day">' + esc(dayLabel(m.ts || Date.now()).replace(/ \d{1,2}.*$/, '')) + '</div>'; lastDay = day; }
      var mine = m.from === 'me' || (myHandle && m.from === myHandle);
      if (typeof m.text === 'string' && /^(OSTYPE1|OSPROF1|OSCALL1)\|/.test(m.text)) continue;
      var body = m.media
        ? '<span class="cx-os-media">[' + esc(m.media.t === 'img' ? 'photo' : m.media.t === 'vid' ? 'video' : m.media.t === 'aud' ? 'voice note' : 'file') + ' — open in OS to view]</span>'
        : esc(m.text || '');
      html += '<div class="cx-os-brow' + (mine ? ' me' : '') + '">' +
        '<div class="cx-os-bub">' + (!mine && !isChat && m.from ? '<div class="cx-os-bfrom">@' + esc(m.from) + '</div>' : '') + body +
        '<div class="cx-os-bmeta">' + esc(fmtTime(m.ts || Date.now())) + '</div></div></div>';
    }
    bodyEl.innerHTML = html;
    bodyEl.scrollTop = bodyEl.scrollHeight;
  }
  function sendChatMsg(text) {
    if (!active || !client) return;
    var id = active.id;
    var st = endedStates[id];
    if (st === 'ended') { toastNote('This conversation has ended — the composer stays locked.'); return; }
    busy = true;
    ensureChat(id, false).then(function (h) {
      return client.send(h, text);
    }).then(function (sent) {
      busy = false;
      transcriptFor('chat', id).append(sent);
      if (active && active.id === id) renderThread();
      refreshRoster().then(function () {}).catch(function () {});
    }).catch(function (e) {
      busy = false;
      var msg = (e && e.status === 429) ? 'OS rate limit hit — wait a few seconds and send again.' :
        ((e && e.body && e.body.message) || 'The message could not be sent.');
      toastNote(msg);
      if (e && e.code === 'chat_ended') { endedStates[id] = 'ended'; renderThread(); }
    });
  }

  /* ---------- views: group thread ---------- */
  function openGroupThread(g) {
    var row = lastRoster && lastRoster.groups.filter(function (x) { return x.g === g; })[0];
    var name = row ? row.name : 'Group';
    active = { kind: 'group', id: g };
    clearPending('group', g);
    unreadReset();
    setTop(backBtn(name) + '<span class="cx-os-pill">group</span>');
    bindBack();
    bodyEl.innerHTML = '<div class="cx-os-note"><span class="cx-os-spin"><i></i><i></i><i></i></span> opening group…</div>';
    showComposer('Message ' + name + '…', sendGroupMsg);
    client.openGroup(g, { storage: lstore(gtrK(g)) }).then(function (h) {
      groups[g] = h;
      return backfillGroup(g);
    }).then(function () {
      if (active && active.id === g) { renderThread(); startThreadLoop(); }
    }).catch(function (e) {
      if (active && active.id === g) {
        bodyEl.innerHTML = '<div class="cx-os-err">' + esc((e && e.body && e.body.message) || 'Could not open the group.') + '</div>';
        hideComposer();
      }
    });
  }
  function sendGroupMsg(text) {
    if (!active || !client) return;
    var g = active.id;
    busy = true;
    var handleP = groups[g] ? Promise.resolve(groups[g]) : client.openGroup(g, { storage: lstore(gtrK(g)) });
    handleP.then(function (h) {
      groups[g] = h;
      return client.sendGroup(h, text);
    }).then(function (sent) {
      busy = false;
      transcriptFor('group', g).append(sent);
      if (active && active.id === g) renderThread();
    }).catch(function (e) {
      busy = false;
      var msg = (e && e.status === 429) ? 'OS rate limit hit — wait a few seconds.' :
        ((e && e.body && e.body.message) || 'Could not send to the group.');
      toastNote(msg);
    });
  }

  /* ---------- sign out ---------- */
  function confirmSignOut() {
    var b = topEl.querySelector('[data-act="signout"]');
    if (b && b.getAttribute('data-armed') !== '1') {
      b.setAttribute('data-armed', '1');
      b.textContent = 'Really sign out?';
      setTimeout(function () {
        if (b && b.parentNode) { b.setAttribute('data-armed', '0'); b.textContent = 'Sign out'; }
      }, 4000);
      return;
    }
    /* two-tap: plain sign out keeps the local transcript mirror; the erase
     * option lives one tap deeper so it is deliberate */
    var wipe = (store('cx-os-wipe') === '1');
    store('cx-os-wipe', null);
    disconnect(wipe);
    viewConnect(wipe ? 'Signed out — local message copies were erased from this device.' : 'Signed out. Your local message copies stayed on this device — use \u201cSign out & erase\u201d next time to remove them.');
    addWipeToggle();
  }
  function addWipeToggle() {
    /* append the erase option under the connect card */
    var go = bodyEl.querySelector('#cx-os-go');
    if (!go) return;
    var wrap = document.createElement('div');
    wrap.style.marginTop = '8px';
    var lab = document.createElement('label');
    lab.style.cssText = 'display:flex;gap:7px;align-items:center;font-size:10.5px;color:var(--px-m);cursor:pointer';
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.addEventListener('change', function () { store('cx-os-wipe', cb.checked ? '1' : null); });
    lab.appendChild(cb);
    var span = document.createElement('span');
    span.textContent = 'Also erase the message mirror when signing out';
    lab.appendChild(span);
    wrap.appendChild(lab);
    go.parentNode.insertBefore(wrap, go.nextSibling);
  }

  /* ---------- exit ---------- */
  function exitToPip() {
    unmount();
  }

  /* ---------- mount / unmount (called by ai.js) ---------- */
  function mount(host) {
    api = host;
    unreadReset();
    buildUI();
    mounted = true;
    var k = getKey();
    if (!k) {
      viewConnect();
      addWipeToggle();
    } else {
      setTop('<div class="cx-os-tt"><div class="cx-os-name">Messages</div><div class="cx-os-sub">connecting…</div></div>');
      bodyEl.innerHTML = '<div class="cx-os-note"><span class="cx-os-spin"><i></i><i></i><i></i></span> connecting to OS…</div>';
      connect().then(function () {
        showRoster();
        /* quiet catch-up for chats already open this session */
        bgTick();
      }).catch(function (e) {
        viewConnect(e && e.status === 401
          ? 'Your OS key was revoked or is no longer valid — connect again with a fresh key.'
          : 'Could not reach the OS API just now. Check your connection and try again.');
      });
    }
  }
  function unmount() {
    mounted = false;
    stopTimers(true); /* the 45 s background collector keeps running while
                         the account is connected — it feeds the badge */
    destroyUI();
    if (api && api.onClosed) api.onClosed();
    api = null;
  }
  function onPanelOpen() {
    unreadReset();
  }

  return {
    mount: mount,
    unmount: unmount,
    onPanelOpen: onPanelOpen,
    unreadCount: unreadCount
  };
})();

export var mount = __cxOsApi.mount;
export var unmount = __cxOsApi.unmount;
export var onPanelOpen = __cxOsApi.onPanelOpen;
export var unreadCount = __cxOsApi.unreadCount;
