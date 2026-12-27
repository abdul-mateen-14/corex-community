/* CoreX site — presence beacon
 * Injected by the chart entry gate (light/go.php / dark/go.php).
 * Keeps this visitor's seat alive so the site knows how many users each
 * edition slot has, and releases the seat when the tab goes away.
 * Privacy: sends ONLY the random seat id issued for this visit — no IP,
 * no fingerprint, nothing personal. */
(function () {
  var C = window.__COREX_PRESENCE__;
  if (!C || !C.api || !C.sid || !C.edition) return;

  var period = Math.max(30, (C.beat || 90)) * 1000;

  function send(action) {
    try {
      var body = JSON.stringify({ edition: C.edition, sid: C.sid });
      if (action === 'leave' && navigator.sendBeacon) {
        navigator.sendBeacon(C.api + '?action=leave', new Blob([body], { type: 'text/plain' }));
      } else {
        fetch(C.api + '?action=beat', {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: body,
          keepalive: true
        }).catch(function () {});
      }
    } catch (e) { /* presence is best-effort — never disturb the terminal */ }
  }

  send('beat');
  setInterval(function () { send('beat'); }, period);

  /* Release the seat on real departures; re-take it after bfcache restores. */
  window.addEventListener('pagehide', function () { send('leave'); });
  window.addEventListener('pageshow', function (e) { if (e && e.persisted) send('beat'); });
})();
