/* =========================================================================
 * COREX Terminal — replay.js
 * Bar replay — practice on history: pick a start bar on the chart, then
 * step forward bar by bar or auto-play at a chosen speed. While a replay
 * runs, the live feed is frozen (chart.js ignores kline/quote + load) and
 * the chart shows history up to the replay position. Exit restores live.
 * Keyboard: ← / → step · Esc cancels picking / exits replay.
 * ========================================================================= */
(function () {
  'use strict';

  const C = window.COREX;
  const area = document.getElementById('chart-area');
  const pickBtn = document.getElementById('replay-btn');
  if (!C || !C.chartApi || !C.chartApi.replay || !area || !pickBtn) return; // embed page etc.

  const R = C.chartApi.replay;

  // ---- floating control bar -------------------------------------------
  const bar = document.createElement('div');
  bar.id = 'replay-bar';
  bar.hidden = true;
  bar.innerHTML =
    '<button class="icon-btn" id="rp-exit" title="Exit replay — back to live" type="button">' +
    '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg></button>' +
    '<button class="icon-btn" id="rp-back" title="One bar back (←)" type="button">' +
    '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
    '<button class="icon-btn" id="rp-play" title="Play / pause" type="button">' +
    '<svg id="rp-play-ico" viewBox="0 0 24 24" width="14" height="14"><path d="M8 5v14l11-7z" fill="currentColor"/></svg></button>' +
    '<button class="icon-btn" id="rp-fwd" title="One bar forward (→)" type="button">' +
    '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
    '<select id="rp-speed" title="Replay speed" aria-label="Replay speed">' +
    '<option value="3000">3s / bar</option><option value="1500">1.5s / bar</option>' +
    '<option value="800" selected>0.8s / bar</option><option value="300">0.3s / bar</option></select>' +
    '<span id="rp-label" class="replay-label">—</span>';
  area.appendChild(bar);

  const pickBanner = document.createElement('div');
  pickBanner.id = 'replay-pick';
  pickBanner.hidden = true;
  pickBanner.textContent = 'Bar replay — click a bar on the chart to start from there · Esc to cancel';
  area.appendChild(pickBanner);

  const label = bar.querySelector('#rp-label');
  const playIco = bar.querySelector('#rp-play-ico');
  let mode = 'off';           // off | pick | run
  let playing = false;
  let timer = null;

  const PLAY = '<path d="M8 5v14l11-7z" fill="currentColor"/>';
  const PAUSE = '<path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/>';

  function toast(msg) { if (C.ui && C.ui.toast) C.ui.toast(msg); }

  function fmtTime(sec) {
    const d = new Date(sec * 1000);
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' +
      d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function updateLabel() {
    const info = R.info();
    if (!info) return;
    label.textContent = (info.idx + 1) + ' / ' + info.total + '  ·  ' + fmtTime(info.bar.time);
  }

  function setPlayIcon() { playIco.innerHTML = playing ? PAUSE : PLAY; }

  function startPick() {
    if (mode !== 'off') return;
    mode = 'pick';
    pickBtn.classList.add('active');
    pickBanner.hidden = false;
    toast('Click the bar where the replay should start');
  }

  function cancelPick() {
    if (mode !== 'pick') return;
    mode = 'off';
    pickBtn.classList.remove('active');
    pickBanner.hidden = true;
  }

  function startRun(idx) {
    if (!R.begin(idx)) { cancelPick(); return; }
    mode = 'run';
    pickBtn.classList.remove('active');
    pickBtn.classList.add('replaying');
    pickBanner.hidden = true;
    bar.hidden = false;
    playing = false;
    setPlayIcon();
    updateLabel();
    toast('Replay started — → to step, play to run, × to exit');
  }

  function step(d) {
    if (mode !== 'run') return false;
    const ok = R.step(d);
    updateLabel();
    if (!ok && d > 0) pause(); // reached the end of history
    return ok;
  }

  function play() {
    if (mode !== 'run' || playing) return;
    playing = true;
    setPlayIcon();
    const ms = parseInt(bar.querySelector('#rp-speed').value, 10) || 800;
    timer = setInterval(() => { if (!step(1)) pause(); }, ms);
  }

  function pause() {
    playing = false;
    setPlayIcon();
    if (timer) { clearInterval(timer); timer = null; }
  }

  function exit(notify) {
    if (mode === 'off') return;
    pause();
    if (mode === 'run') {
      // Let paper trading settle its replay-mode positions at the LAST
      // replay bar BEFORE chart.js restores the full (live) series —
      // this is the backtesting "session end" signal.
      try {
        const inf = R.info();
        C.emit('replay-ending', inf ? { bar: inf.bar, idx: inf.idx, total: inf.total } : null);
      } catch (e) { /* listeners must never break the exit path */ }
      R.end(true); // restore full series + reload fresh data
    }
    mode = 'off';
    bar.hidden = true;
    pickBanner.hidden = true;
    pickBtn.classList.remove('active');
    pickBtn.classList.remove('replaying');
    if (notify !== false) toast('Replay ended — live feed resumed');
  }

  // ---- wiring -----------------------------------------------------------
  pickBtn.addEventListener('click', () => {
    if (mode === 'off') startPick();
    else if (mode === 'pick') cancelPick();
    else exit();
  });

  bar.querySelector('#rp-exit').addEventListener('click', () => exit());
  bar.querySelector('#rp-back').addEventListener('click', () => { pause(); step(-1); });
  bar.querySelector('#rp-fwd').addEventListener('click', () => { pause(); step(1); });
  bar.querySelector('#rp-play').addEventListener('click', () => { playing ? pause() : play(); });
  bar.querySelector('#rp-speed').addEventListener('change', () => { if (playing) { pause(); play(); } });

  // pick the start bar via a one-shot click handler on the chart
  C.chartApi.chart.subscribeClick((param) => {
    if (mode !== 'pick' || !param || !param.time) return;
    const idx = C.chartApi.timeToLogical(param.time);
    if (idx === null) { cancelPick(); return; }
    startRun(idx);
  });

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.key === 'Escape') {
      if (mode === 'pick') cancelPick();
      else if (mode === 'run') exit();
      return;
    }
    if (mode !== 'run') return;
    if (e.key === 'ArrowLeft') { pause(); step(-1); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { pause(); step(1); e.preventDefault(); }
  });

  // symbol / timeframe switch or chart reset ends the replay silently
  // (chart.js already dropped the replay state before this listener runs)
  ['symbol-changed', 'tf-changed', 'chart-reset'].forEach((ev) => {
    C.on(ev, () => exit(false));
  });
})();
