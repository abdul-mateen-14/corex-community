/* CoreX site — theme, reveal animations, ticker loop
 * Zero dependencies, zero third-party requests. */
(function () {
  'use strict';

  var d = document, root = d.documentElement;

  /* flags JS as available — CSS keys the .reveal fallback off this class
     (html:not(.js) shows everything when this never runs) */
  root.classList.add('js');

  /* ---------- theme toggle ---------- */
  function setTheme(t, persist) {
    root.setAttribute('data-theme', t);
    if (persist) { try { localStorage.setItem('cx-site-theme', t); } catch (e) {} }
    var b = d.getElementById('themeBtn');
    if (b) {
      b.setAttribute('aria-label', t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
      var sun = b.querySelector('.i-sun'), moon = b.querySelector('.i-moon');
      if (sun && moon) { sun.style.display = t === 'dark' ? '' : 'none'; moon.style.display = t === 'dark' ? 'none' : ''; }
    }
  }
  var btn = d.getElementById('themeBtn');
  if (btn) {
    btn.addEventListener('click', function () {
      setTheme(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark', true);
    });
  }
  /* keep OS-level changes in sync when the user hasn't chosen manually */
  try {
    var mq = window.matchMedia('(prefers-color-scheme: light)');
    var stored = localStorage.getItem('cx-site-theme');
    if (mq.addEventListener && !stored) {
      mq.addEventListener('change', function (e) {
        setTheme(e.matches ? 'light' : 'dark', false);
      });
    }
  } catch (e) {}

  /* ---------- mobile nav ---------- */
  var burger = d.getElementById('navBurger');
  var links = d.getElementById('navLinks');
  /* one closer shared by every dismiss path so aria-expanded stays in sync */
  function closeMenu() {
    if (!burger || !links) return;
    links.classList.remove('open');
    burger.setAttribute('aria-expanded', 'false');
  }
  if (burger && links) {
    burger.addEventListener('click', function () {
      var open = links.classList.toggle('open');
      burger.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    links.addEventListener('click', function (e) {
      if (e.target && e.target.tagName === 'A') links.classList.remove('open');
    });
    /* a11y: Escape closes the open menu */
    d.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && links.classList.contains('open')) closeMenu();
    });
    /* a tap or click outside the capsule closes it too */
    d.addEventListener('click', function (e) {
      if (!links.classList.contains('open')) return;
      if (links.contains(e.target) || burger.contains(e.target)) return;
      closeMenu();
    });
  }

  /* ---------- nav shadow on scroll ---------- */
  var nav = d.getElementById('siteNav');
  function onScroll() { if (nav) nav.classList.toggle('scrolled', window.scrollY > 8); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ---------- reveal on scroll (softer trigger + sibling stagger) ---------- */
  var revealEls = [].slice.call(d.querySelectorAll('.reveal'));
  if ('IntersectionObserver' in window && revealEls.length) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var el = en.target;
        /* tiles that share a grid reveal in a quick cascade (70ms steps) */
        var delay = 0;
        if (el.parentNode) {
          var group = [].filter.call(el.parentNode.children, function (c) {
            return c.classList && c.classList.contains('reveal');
          });
          delay = Math.min(group.indexOf(el) * 70, 420);
        }
        if (delay > 0) {
          el.style.transitionDelay = delay + 'ms';
          el.addEventListener('transitionend', function done(e) {
            if (e.target !== el) return;
            el.style.transitionDelay = '';
            el.removeEventListener('transitionend', done);
          });
        }
        el.classList.add('in');
        io.unobserve(el);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    revealEls.forEach(function (el) { io.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add('in'); });
  }

  /* ---------- ticker: duplicate content for a seamless loop ---------- */
  var tick = d.getElementById('tickerTrack');
  if (tick) tick.innerHTML += tick.innerHTML;

  /* ---------- footer year ---------- */
  var y = d.getElementById('yearNow');
  if (y) y.textContent = String(new Date().getFullYear());

  /* ---------- touch: hover-only popovers become tap toggles ---------- */
  /* the market-card session popover (.mk-pop) and the hero price tip
     (.hero-tip) show on hover only — on touch there is no hover, so a tap
     on the card / price toggles them (CSS mirrors the visible state);
     a second tap or a tap anywhere else closes. */
  try {
    var touchOnly = window.matchMedia && window.matchMedia('(hover: none)').matches;
    if (touchOnly && d.addEventListener) {
      var POPSEL = '.mk-card, .term-price';
      var popOpen = null;
      d.addEventListener('click', function (e) {
        var el = e.target && e.target.closest ? e.target.closest(POPSEL) : null;
        if (el) {
          if (popOpen && popOpen !== el) popOpen.classList.remove('mk-pop-open');
          var willOpen = !el.classList.contains('mk-pop-open');
          el.classList.toggle('mk-pop-open', willOpen);
          popOpen = willOpen ? el : null;
        } else if (popOpen) {
          popOpen.classList.remove('mk-pop-open');
          popOpen = null;
        }
      });
    }
  } catch (e) { /* never block the page */ }

  /* ---------- PWA install chip ---------- */
  /* Chrome fires beforeinstallprompt instead of auto-prompting; without
     this the site is installable but nothing ever offers it. A small
     dismissable chip (localStorage 'cx.pwa-chip' = '0' = never again)
     calls prompt() on the stored event. Defensive throughout — a broken
     chip must never break the page. */
  try {
    var bxPrompt = null, bxChip = null;
    function bxHide() { if (bxChip && bxChip.parentNode) bxChip.parentNode.removeChild(bxChip); bxChip = null; }
    function bxSeen() { try { return localStorage.getItem('cx.pwa-chip') === '0'; } catch (err) { return false; } }
    if (!bxSeen() && !d.getElementById('cxPwaChipStyle')) {
      var st = d.createElement('style');
      st.id = 'cxPwaChipStyle';
      st.textContent =
        '.cx-pwa-chip{position:fixed;left:14px;bottom:14px;z-index:60;display:flex;align-items:center;gap:7px;' +
        'font-size:13px;font-weight:600;font-family:inherit;color:var(--text,#f4f6f7);' +
        'background:var(--popover,#16181d);border:1px solid var(--border-2,rgba(255,255,255,.16));' +
        'border-radius:999px;padding:5px 6px 5px 14px;box-shadow:0 12px 30px -12px rgba(0,0,0,.6)}' +
        '.cx-pwa-chip button{appearance:none;border:0;cursor:pointer;font:inherit;font-size:13px;margin:0}' +
        '.cx-pwa-chip .cx-pwa-go{color:var(--bg,#0b0b0e);background:var(--text,#f4f6f7);border-radius:999px;padding:7px 13px;font-weight:700}' +
        '.cx-pwa-chip .cx-pwa-x{background:transparent;color:var(--muted,#9ba1a8);padding:7px 9px;line-height:1;font-size:15px}';
      d.head.appendChild(st);
    }
    window.addEventListener('beforeinstallprompt', function (e) {
      try {
        if (e && e.preventDefault) e.preventDefault();
        bxPrompt = e;
        if (bxSeen() || bxChip || !d.body) return;
        bxChip = d.createElement('div');
        bxChip.className = 'cx-pwa-chip';
        bxChip.id = 'cxPwaChip';
        bxChip.setAttribute('role', 'group');
        bxChip.setAttribute('aria-label', 'Install the CoreX app');
        var go = d.createElement('button');
        go.type = 'button'; go.className = 'cx-pwa-go'; go.textContent = 'Install CoreX app';
        go.addEventListener('click', function () {
          bxHide();
          try { if (bxPrompt && bxPrompt.prompt) bxPrompt.prompt(); } catch (err) {}
          bxPrompt = null;
        });
        var x = d.createElement('button');
        x.type = 'button'; x.className = 'cx-pwa-x'; x.setAttribute('aria-label', 'Dismiss');
        x.textContent = '\u00d7';
        x.addEventListener('click', function () {
          bxHide();
          try { localStorage.setItem('cx.pwa-chip', '0'); } catch (err) {}
        });
        bxChip.appendChild(go); bxChip.appendChild(x);
        d.body.appendChild(bxChip);
      } catch (err) { /* chip is optional */ }
    });
    window.addEventListener('appinstalled', bxHide);
  } catch (e) { /* chip is optional */ }
})();
