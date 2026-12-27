<?php
/**
 * COREX Terminal — broker-feed access gate (token issuer)
 * -------------------------------------------------------
 * v60.7.1 — verifies the ACCESS PASSWORD against the server-side bcrypt
 * hash in passlib.php and issues the device unlock token the chart pages
 * attach to oanda.php requests. The plaintext password never appears in
 * this repository, in any client bundle, or in any response — only this
 * endpoint ever compares it, server-side.
 *
 *   POST  { pass: "..." }            (JSON body, or pass= form field)
 *         → 200 { ok:true, token:"..." }      password accepted
 *         → 200 { ok:false, error }           wrong password (throttled)
 *
 *   GET   ?action=check  + X-CX-Unlock header
 *         → 200 { ok:true, valid:true|false } (verify a stored token)
 *
 * Brute-force throttle: per-IP failure counter in api/data/ (web-denied);
 * 5 wrong attempts within 15 minutes lock that IP out for 15 minutes.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

require_once __DIR__ . '/passlib.php';

const CX_GATE_MAX_FAILS  = 5;
const CX_GATE_FAIL_WINDOW = 900;   // 15 min
const CX_GATE_LOCKOUT     = 900;   // 15 min

/** api/data dir (same web-denied store the other endpoints use). */
function gateDir(): string {
    $d = __DIR__ . '/data';
    return is_dir($d) ? $d : '';
}

function gate_client_key(): string {
    $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    return preg_replace('/[^0-9a-fA-F:.\-]/', '', substr($ip, 0, 45)) ?: 'unknown';
}

function gate_fail_path(): string {
    $d = gateDir();
    return $d !== '' ? $d . '/passgate-fails.json' : '';
}

/** Sliding-window per-IP throttle. Returns true when the IP is locked out. */
function gate_locked_out(): bool {
    $f = gate_fail_path();
    if ($f === '' || !is_file($f)) return false;
    $box = json_decode((string)@file_get_contents($f), true);
    if (!is_array($box)) return false;
    $k = gate_client_key();
    $e = isset($box[$k]) && is_array($box[$k]) ? $box[$k] : [];
    $now = time();
    if (isset($e['lock_until']) && (int)$e['lock_until'] > $now) return true;
    $e['fails'] = array_values(array_filter(
        isset($e['fails']) && is_array($e['fails']) ? $e['fails'] : [],
        function ($ts) use ($now) { return is_int($ts) || is_numeric($ts) ? ($now - (int)$ts) < CX_GATE_FAIL_WINDOW : false; }
    ));
    $e['fails'] = array_map('intval', $e['fails']);
    return count($e['fails']) >= CX_GATE_MAX_FAILS;
}

function gate_note_fail(): void {
    $f = gate_fail_path();
    if ($f === '') return;
    $box = json_decode((string)@file_get_contents($f), true);
    if (!is_array($box)) $box = [];
    $k = gate_client_key();
    $now = time();
    $e = isset($box[$k]) && is_array($box[$k]) ? $box[$k] : [];
    $e['fails'] = array_values(array_filter(
        isset($e['fails']) && is_array($e['fails']) ? $e['fails'] : [],
        function ($ts) use ($now) { return is_numeric($ts) ? ($now - (int)$ts) < CX_GATE_FAIL_WINDOW : false; }
    ));
    $e['fails'][] = $now;
    if (count($e['fails']) >= CX_GATE_MAX_FAILS) $e['lock_until'] = $now + CX_GATE_LOCKOUT;
    $box[$k] = $e;
    @file_put_contents($f, json_encode($box), LOCK_EX);
}

function gate_clear_fails(): void {
    $f = gate_fail_path();
    if ($f === '' || !is_file($f)) return;
    $box = json_decode((string)@file_get_contents($f), true);
    if (!is_array($box)) return;
    unset($box[gate_client_key()]);
    @file_put_contents($f, json_encode($box), LOCK_EX);
}

function gate_reply(array $payload, int $code = 200): void {
    http_response_code($code);
    echo json_encode($payload);
    exit;
}

// --- routes ---------------------------------------------------------------

$action = $_GET['action'] ?? 'issue';

if ($action === 'check') {
    // Verify a stored token (settings panel "test" path, post-unlock sanity).
    $tok = cx_unlock_from_header();
    gate_reply(['ok' => true, 'valid' => $tok !== '' && cx_unlock_valid($tok)]);
}

// POST-only for the issuer (GET keeps the password out of any URL/log).
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    gate_reply(['ok' => false, 'error' => 'POST required']);
}

if (gate_locked_out()) {
    gate_reply(['ok' => false, 'error' => 'Too many attempts — try again later', 'locked' => true]);
}

$pass = '';
$raw = file_get_contents('php://input');
if ($raw !== false && $raw !== '') {
    $j = json_decode($raw, true);
    if (is_array($j) && isset($j['pass'])) $pass = (string)$j['pass'];
}
if ($pass === '' && isset($_POST['pass'])) $pass = (string)$_POST['pass'];
$pass = trim($pass);

if ($pass === '' || strlen($pass) > 128) {
    gate_reply(['ok' => false, 'error' => 'Enter the access password']);
}

// Small constant delay: wrong-guess loops cost time even before the
// counter kicks in, and the hash comparison is the only branch that
// matters to the response shape.
usleep(250000);

if (!password_verify($pass, CX_UNLOCK_HASH)) {
    gate_note_fail();
    gate_reply(['ok' => false, 'error' => 'Wrong access password']);
}

gate_clear_fails();
gate_reply(['ok' => true, 'token' => cx_unlock_token()]);
