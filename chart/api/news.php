<?php
/**
 * COREX Terminal — economic-news proxy (Forex Factory calendar)
 * ------------------------------------------------------------
 * Serves the weekly Forex Factory economic calendar
 * (https://nfs.faireconomy.media/ff_calendar_thisweek.json) from the
 * same origin, so the browser never hits a CORS wall and the upstream
 * is polled at most once every few minutes no matter how many clients
 * are open.
 *
 * Usage:
 *   api/news.php
 *
 * Response:
 *   { ok:true, updated:<unix ts>, events:[ {title, country, date,
 *     impact, forecast, previous, actual}, ... ] }
 *
 * - Shipped default (CX_DISK_CACHE = false): every request is a clean
 *   pass-through — no cache file is read or written. The 5-min cache +
 *   serve-stale-24h scheme applies only when CX_DISK_CACHE is re-enabled
 *   (recommended off InfinityFree only; see the switch notes below).
 * - No API key required.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

/* ---------------------------------------------------------------------------
 * CX_DISK_CACHE - master switch for disk caching of LIVE data.
 *
 *   false (shipped default): clean pass-through. No cache file is read or
 *       written, so nothing a host security layer (e.g. InfinityFree browser
 *       check) or a bad upstream response ever produced can be re-served
 *       later. This matches the configuration that proved stable in
 *       production after the caching system was removed.
 *   true : re-enable response reuse (CACHE_TTL seconds) + stale-while-down.
 *       Recommended only off InfinityFree (e.g. a VPS), or when upstream
 *       call coalescing is explicitly wanted again.
 * ------------------------------------------------------------------------- */
const CX_DISK_CACHE = false;

const CACHE_TTL = 300;      // seconds a fresh copy is reused
const STALE_TTL = 86400;    // serve stale up to 1 day when upstream is down

function fail(string $msg, int $code = 502): void {
    http_response_code($code);
    echo json_encode(['error' => $msg]);
    exit;
}

// --- cache dir (works on InfinityFree: local dir first, then sys temp) -----
function cacheDir(): string {
    static $dir = null;
    if ($dir !== null) return $dir;
    $candidates = [__DIR__ . '/cache', sys_get_temp_dir() . '/corex-cache'];
    foreach ($candidates as $c) {
        if (!is_dir($c)) @mkdir($c, 0775, true);
        if (is_dir($c)) {
            // keep the runtime-created state folder web-denied (same rules
            // as the shipped data/.htaccess)
            $ht = $c . '/.htaccess';
            if (!is_file($ht)) {
                @file_put_contents($ht,
                    "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n    Order deny,allow\n    Deny from all\n</IfModule>\n");
            }
        }
        if (is_dir($c) && is_writable($c)) { $dir = $c; return $dir; }
    }
    $dir = ''; // caching unavailable
    return $dir;
}

$cacheFile = (CX_DISK_CACHE && cacheDir() !== '') ? cacheDir() . '/n_ff_week.json' : '';
$stale = null;

if ($cacheFile !== '' && is_file($cacheFile)) {
    $raw = @file_get_contents($cacheFile);
    if ($raw !== false) {
        $box = json_decode($raw, true);
        if (is_array($box) && isset($box['ts'], $box['body'])) {
            if ((time() - (int)$box['ts']) < CACHE_TTL) {
                echo $box['body'];
                exit;
            }
            $stale = $box; // keep for fallback
        }
    }
}

// --- fetch upstream --------------------------------------------------------
$url = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT        => 12,
    CURLOPT_CONNECTTIMEOUT => 8,
    CURLOPT_FOLLOWLOCATION => true,
    CURLOPT_HTTPHEADER     => [
        'Accept: application/json, text/plain, */*',
        'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    ],
]);
$body = curl_exec($ch);
$err  = curl_error($ch);
$code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
curl_close($ch);

if ($body === false || $code !== 200) {
    // stale-while-down
    if ($stale !== null && (time() - (int)$stale['ts']) < STALE_TTL) {
        echo $stale['body'];
        exit;
    }
    fail('News feed unavailable' . ($err !== '' ? ' (' . $err . ')' : '') . ', try again shortly');
}

$events = json_decode((string)$body, true);
if (!is_array($events)) {
    if ($stale !== null && (time() - (int)$stale['ts']) < STALE_TTL) {
        echo $stale['body'];
        exit;
    }
    fail('Unexpected news feed payload');
}

// --- normalize to a small, stable schema -----------------------------------
$out = [];
foreach ($events as $e) {
    if (!is_array($e)) continue;
    $out[] = [
        'title'    => (string)($e['title'] ?? ''),
        'country'  => (string)($e['country'] ?? ''),
        'date'     => (string)($e['date'] ?? ''),
        'impact'   => (string)($e['impact'] ?? ''),
        'forecast' => (string)($e['forecast'] ?? ''),
        'previous' => (string)($e['previous'] ?? ''),
        'actual'   => (string)($e['actual'] ?? ''),
    ];
}

$response = json_encode([
    'ok'      => true,
    'updated' => time(),
    'events'  => $out,
]);
if ($response === false) fail('Encode failure', 500);

if ($cacheFile !== '') {
    @file_put_contents($cacheFile, json_encode(['ts' => time(), 'body' => $response]));
}

echo $response;
