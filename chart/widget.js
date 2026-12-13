/* =========================================================================
 * COREX Terminal — widget.js
 * TradingView-style embed loader for third-party websites.
 *
 * Usage (on ANY site):
 *   <div class="corex-widget"
 *        data-symbol="XAUUSD"
 *        data-interval="1h"
 *        data-chart-type="hollow"
 *        data-height="500"
 *        data-header="1"
 *        data-toolbar="1"></div>
 *   <script src="https://YOUR-DOMAIN/chart/widget.js" async></script>
 *
 * Every element with class "corex-widget" (or attribute data-corex-widget)
 * gets a COREX chart iframe. All attributes are optional.
 * ========================================================================= */
(function () {
  'use strict';

  function scriptBase() {
    var s = document.currentScript;
    if (!s) {
      var t = document.getElementsByTagName('script');
      s = t[t.length - 1];
    }
    var src = (s && s.src) || '';
    return src.replace(/widget\.js(\?.*)?$/, '');
  }

  function render(base) {
    var nodes = document.querySelectorAll('.corex-widget, [data-corex-widget]');
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute('data-corex-done')) return;
      el.setAttribute('data-corex-done', '1');

      var p = new URLSearchParams();
      p.set('symbol', (el.getAttribute('data-symbol') || 'XAUUSD').toUpperCase());
      if (el.getAttribute('data-interval')) p.set('interval', el.getAttribute('data-interval'));
      if (el.getAttribute('data-chart-type')) p.set('type', el.getAttribute('data-chart-type'));
      if (el.getAttribute('data-header')) p.set('header', el.getAttribute('data-header'));
      if (el.getAttribute('data-toolbar')) p.set('toolbar', el.getAttribute('data-toolbar'));
      if (el.getAttribute('data-countdown')) p.set('countdown', el.getAttribute('data-countdown'));
      if (el.getAttribute('data-brand')) p.set('brand', el.getAttribute('data-brand'));

      var h = parseInt(el.getAttribute('data-height') || '500', 10);
      if (!Number.isFinite(h) || h < 200) h = 500;

      var f = document.createElement('iframe');
      f.src = base + 'embed.html?' + p.toString();
      f.width = '100%';
      f.height = String(h);
      f.setAttribute('frameborder', '0');
      f.setAttribute('title', 'CoreX chart');
      f.setAttribute('allowtransparency', 'true');
      f.setAttribute('loading', 'lazy');
      f.style.cssText = 'border:0;border-radius:8px;width:100%;display:block;background:transparent';
      el.appendChild(f);
    });
  }

  var base = scriptBase();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { render(base); });
  } else {
    render(base);
  }
})();
