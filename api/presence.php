<?php
/*
 * CoreX site — presence API
 * =========================
 * Counts live visitors for the chart terminal and powers the landing
 * page's live badge. There is NO seat cap: every
 * edition is open to everyone, so nothing here ever blocks or redirects a
 * visitor — the counter is informational only.
 *
 * Endpoints (same-origin):
 *   GET  ?action=status                  -> live stats for both editions (landing page badges)
 *   POST ?action=beat   {edition,sid}    -> keep a seat alive / (re)register it
 *   POST ?action=leave  {edition,sid}    -> release a seat (tab closed / navigated away)
 *
 * Bodies may be JSON sent as text/plain (skips CORS preflight) or plain
 * form/query parameters. Everything is same-origin; no CORS headers needed.
 *
 * PRIVACY: the store contains ONLY a random session id (per edition) and the
 * unix time of its last ping. No IP addresses, no user-agent, no fingerprint,
 * no cookies beyond the functional seat cookie the gate sets. Seats expire
 * automatically after $CX_TTL seconds of silence and are pruned on every write.
 *
 * TUNING: edit the values below. They are the single source of truth —
 * the entry gates (light/go.php, dark/go.php) read this file.
 */

/* Seat limits are REMOVED: 0 means unlimited. The gates never bounce a
 * visitor regardless of how high the live count climbs; the number is
 * only ever DISPLAYED on the landing page badge. Set a positive value
 * here only if a hard cap is ever wanted again (cx_stats will then
 * report 'full' and gate.php would need its forwarding block back). */
$CX_LIMITS  = array('light' => 0, 'dark' => 0);       // 0 = unlimited live seats
$CX_TTL     = 270;                                    // seconds of silence before a seat expires
$CX_BEAT    = 90;                                     // heartbeat interval hint for clients (seconds)
$CX_DATA    = __DIR__ . '/data';                      // JSON store lives here (web-denied)

/* ------------------------------------------------------------------ */

function cx_body()
{
    $raw = file_get_contents('php://input');
    if (is_string($raw) && $raw !== '' && $raw[0] === '{') {
        $j = json_decode($raw, true);
        if (is_array($j)) return $j;
    }
    return array_merge($_GET, $_POST);
}

function cx_clean_sid($s)
{
    $s = preg_replace('/[^A-Za-z0-9_-]/', '', (string)$s);
    return substr($s, 0, 64);
}

function cx_edition_of($b)
{
    $e = isset($b['edition']) ? strtolower((string)$b['edition']) : '';
    return ($e === 'light' || $e === 'dark') ? $e : '';
}

function cx_file($ed)
{
    global $CX_DATA;
    return $CX_DATA . '/presence-' . $ed . '.json';
}

/** Load + prune the seat table for one edition. */
function cx_load($ed)
{
    global $CX_DATA, $CX_TTL;
    if (!is_dir($CX_DATA)) @mkdir($CX_DATA, 0755, true);
    $f   = cx_file($ed);
    $now = time();
    $seats = array();
    if (is_file($f)) {
        $fp = @fopen($f, 'r');
        if ($fp) {
            @flock($fp, LOCK_SH);
            $raw = stream_get_contents($fp);
            @flock($fp, LOCK_UN);
            fclose($fp);
            $j = json_decode((string)$raw, true);
            if (is_array($j) && isset($j['seats']) && is_array($j['seats'])) {
                foreach ($j['seats'] as $sid => $ts) {
                    $sid = cx_clean_sid($sid);
                    $ts  = (int)$ts;
                    if ($sid !== '' && $ts > 0 && ($now - $ts) <= $CX_TTL) $seats[$sid] = $ts;
                }
            }
        }
    }
    return $seats;
}

function cx_save($ed, $seats)
{
    global $CX_DATA;
    if (!is_dir($CX_DATA)) @mkdir($CX_DATA, 0755, true);
    $f  = cx_file($ed);
    $fp = @fopen($f, 'c+');
    if (!$fp) return;
    @flock($fp, LOCK_EX);
    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, json_encode(array('v' => 1, 'seats' => $seats)));
    @flock($fp, LOCK_UN);
    fclose($fp);
    @chmod($f, 0644);
}

function cx_stats($ed)
{
    global $CX_LIMITS;
    $seats  = cx_load($ed);
    $active = count($seats);
    $limit  = (int)$CX_LIMITS[$ed];
    return array(
        'active' => $active,
        'limit'  => $limit,
        'full'   => ($limit > 0 && $active >= $limit), // 0 = unlimited → never full
    );
}

/** Atomically read-modify-write the seat table for one edition.
 *  cx_touch/cx_leave used to load (shared lock, released) and then save
 *  (new handle) — two concurrent beats for different seats could both
 *  read the same table and the second save erased the first seat. Both
 *  now run inside ONE exclusive-locked handle. */
function cx_update($ed, $apply)
{
    global $CX_DATA, $CX_TTL;
    if (!is_dir($CX_DATA)) @mkdir($CX_DATA, 0755, true);
    $f   = cx_file($ed);
    $now = time();
    $fp  = @fopen($f, 'c+');
    if (!$fp) return 0;
    @flock($fp, LOCK_EX);
    $raw = stream_get_contents($fp);
    $j = json_decode((string)$raw, true);
    $seats = array();
    if (is_array($j) && isset($j['seats']) && is_array($j['seats'])) {
        foreach ($j['seats'] as $sid => $ts) {
            $sid = cx_clean_sid($sid);
            $ts  = (int)$ts;
            if ($sid !== '' && $ts > 0 && ($now - $ts) <= $CX_TTL) $seats[$sid] = $ts;
        }
    }
    $seats = $apply($seats);
    if (count($seats) > 2000) $seats = array_slice($seats, -2000, null, true); // hard cap: abusive sid minting can't grow the file unbounded (front = oldest seats evicted first)
    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, json_encode(array('v' => 1, 'seats' => $seats)));
    @flock($fp, LOCK_UN);
    fclose($fp);
    @chmod($f, 0644);
    return count($seats);
}

function cx_touch($ed, $sid)
{
    return cx_update($ed, function ($seats) use ($sid) {
        $seats[$sid] = time();
        return $seats;
    });
}

function cx_leave($ed, $sid)
{
    return cx_update($ed, function ($seats) use ($sid) {
        unset($seats[$sid]);
        return $seats;
    });
}

/* ------------------------------------------------------------------ */
/* Router — runs ONLY when presence.php is the endpoint itself.        */
/* (The entry gates include this file in library mode and must not     */
/*  emit JSON headers, so they define CX_PRESENCE_LIB before require.) */

if (defined('CX_PRESENCE_LIB')) return;

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

$action = isset($_GET['action']) ? (string)$_GET['action'] : 'status';
$body   = cx_body();

if ($action === 'status') {
    echo json_encode(array(
        'ok'    => true,
        'beat'  => $CX_BEAT,
        'light' => cx_stats('light'),
        'dark'  => cx_stats('dark'),
    ));
    exit;
}

if ($action === 'beat' || $action === 'leave') {
    $ed  = cx_edition_of($body);
    $sid = cx_clean_sid(isset($body['sid']) ? $body['sid'] : '');
    if ($ed === '' || $sid === '') {
        http_response_code(400);
        echo json_encode(array('ok' => false, 'error' => 'bad edition/sid'));
        exit;
    }
    $active = ($action === 'beat') ? cx_touch($ed, $sid) : cx_leave($ed, $sid);
    $out    = array('ok' => true, 'active' => $active);
    if ($action === 'beat') {
        $out['limit'] = (int)$CX_LIMITS[$ed]; // 0 = unlimited
    }
    echo json_encode($out);
    exit;
}

http_response_code(400);
echo json_encode(array('ok' => false, 'error' => 'unknown action'));
