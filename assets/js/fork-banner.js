/*!
 * CoreX fork banner — ships with the open-source distribution.
 * ------------------------------------------------------------------
 * Silent on the official deployment (corex.site.je); on ANY other host
 * it marks the deployment as a community fork: a fixed banner in the
 * interface plus a " — community fork" suffix in the page title.
 * Required by the license: see NOTICE ("Brand and origin").
 * Removing this banner or the CoreX logo is a license violation.
 */
(function () {
  'use strict';
  var OFFICIAL = ['corex.site.je', 'www.corex.site.je'];
  var host = (location && location.hostname || '').toLowerCase();
  if (OFFICIAL.indexOf(host) !== -1) return;
  if (document.documentElement.getAttribute('data-cx-fork-banner') === '1') return;

  function boot() {
    document.documentElement.setAttribute('data-cx-fork-banner', '1');
    try { document.title += ' \u2014 community fork'; } catch (e) {}
    try { if (sessionStorage.getItem('cx-fork-banner-x') === '1') return; } catch (e) {}

    var css = document.createElement('style');
    css.textContent =
      '#cx-fork-banner{position:fixed;left:50%;bottom:0;transform:translateX(-50%);' +
      'z-index:2147483000;max-width:min(720px,calc(100vw - 20px));margin:0 10px;' +
      'box-sizing:border-box;display:flex;align-items:center;gap:10px;flex-wrap:wrap;' +
      'padding:9px 14px;border:1px solid rgba(255,255,255,.18);border-bottom:none;' +
      'border-radius:12px 12px 0 0;background:rgba(18,18,22,.96);color:#e8e6df;' +
      "font:12.5px/1.45 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;" +
      'box-shadow:0 -6px 24px rgba(0,0,0,.35);padding-bottom:calc(9px + env(safe-area-inset-bottom))}' +
      '#cx-fork-banner b{color:#fff}' +
      '#cx-fork-banner a{color:#d9a441;font-weight:600;text-decoration:none;white-space:nowrap}' +
      '#cx-fork-banner a:hover{text-decoration:underline}' +
      '#cx-fork-banner button{all:unset;cursor:pointer;color:#9a978e;font-size:15px;' +
      'line-height:1;padding:2px 4px;margin-left:auto}' +
      '#cx-fork-banner button:hover{color:#fff}' +
      '@media (max-width:520px){#cx-fork-banner{font-size:11.5px;gap:6px}}';
    document.head.appendChild(css);

    var bar = document.createElement('aside');
    bar.id = 'cx-fork-banner';
    bar.setAttribute('role', 'note');
    bar.setAttribute('aria-label', 'Community deployment notice');
    bar.innerHTML =
      '<span><b>Community deployment.</b> This is not the official CoreX terminal ' +
      '(corex.site.je) and has no affiliation with it. The original, maintained CoreX ' +
      'lives at the official site.</span>' +
      '<a href="https://corex.site.je" rel="noopener">Open the official CoreX</a>' +
      '<button type="button" aria-label="Dismiss fork notice">\u00d7</button>';
    bar.querySelector('button').addEventListener('click', function () {
      try { sessionStorage.setItem('cx-fork-banner-x', '1'); } catch (e) {}
      bar.remove();
    });
    document.body.appendChild(bar);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
