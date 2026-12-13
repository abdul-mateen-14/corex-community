/* CoreX site — theme, reveal animations, ticker loop
 * Zero dependencies, zero third-party requests. */
(function () {
  'use strict';

  var d = document, root = d.documentElement;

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
  if (burger && links) {
    burger.addEventListener('click', function () {
      var open = links.classList.toggle('open');
      burger.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    links.addEventListener('click', function (e) {
      if (e.target && e.target.tagName === 'A') links.classList.remove('open');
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
})();
