<?php
/*
 * CoreX site — chart entry gate
 * =============================
 * Included by light/go.php and dark/go.php (which define CX_EDITION).
 *
 * What it does:
 *   1. Registers/refreshes this visit's seat (random id in a functional
 *      cookie) in the presence store — CX_EDITION decides WHICH edition's
 *      store (presence-light.json / presence-dark.json) is touched, so the
 *      landing page badge keeps counting legacy entries per edition.
 *   2. Redirects to the single unified terminal. The two editions were
 *      merged into /chart/, so the gate now hands off there instead of
 *      serving the edition HTML:
 *        light -> /chart/                     (or /chart/<page>/ for ?page=)
 *        dark  -> /chart/?theme=dark          (or /chart/<page>/?theme=dark)
 *      The static stubs under the legacy /light and /dark edition paths
 *      carry the theme the same way (localStorage corex_theme + ?theme=).
 */

if (!defined('CX_EDITION')) { http_response_code(403); exit('no edition'); }

/* library mode: load the config/functions only — presence.php's HTTP router
 * must NOT run while we are building the chart page */
if (!defined('CX_PRESENCE_LIB')) define('CX_PRESENCE_LIB', 1);
require_once __DIR__ . '/presence.php';

/* Whitelisted chart entry pages (the four market pages + the 8-instrument root). */
$CX_PAGES = array('' => true, 'crypto' => true, 'forex' => true, 'stocks' => true, 'commodities' => true);

$page = isset($_GET['page']) ? strtolower((string)$_GET['page']) : '';
if (!isset($CX_PAGES[$page])) $page = '';

/* 1 — seat: reuse the visit's cookie id or mint a fresh one. */
$cookieName = 'cx_seat_' . CX_EDITION;
$sid = cx_clean_sid(isset($_COOKIE[$cookieName]) ? $_COOKIE[$cookieName] : '');
if ($sid === '' || strlen($sid) < 8) {
    try { $sid = bin2hex(random_bytes(12)); }
    catch (Exception $e) { $sid = substr(bin2hex((string)mt_rand()), 0, 24); }
}
cx_touch(CX_EDITION, $sid);
if (!headers_sent()) {
    setcookie($cookieName, $sid, array(
        'expires'  => 0,
        'path'     => '/',
        'samesite' => 'Lax',
    ));
}

/* 2 — redirect to the unified /chart/ terminal (edition -> theme param). */
header('Location: /chart/' . ($page === '' ? '' : $page . '/') . (CX_EDITION === 'dark' ? '?theme=dark' : ''), true, 302);
exit;
