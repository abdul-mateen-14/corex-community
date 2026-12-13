<?php
/**
 * COREX Terminal — Yahoo Finance chart proxy
 * ------------------------------------------
 * Same-origin proxy so the browser can load forex / metals / futures data
 * (Yahoo blocks direct browser requests via CORS).
 *
 * Usage: api/yahoo.php?symbol=EURUSD=X&interval=5m&range=5d
 *
 * Notes:
 * - Symbol / interval / range are whitelisted (no arbitrary URLs).
 * - Responses are cached to disk for a few seconds to stay rate-limit friendly.
 * - On upstream failure the last cached response is served (stale-while-down).
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const UPSTREAM = 'https://query1.finance.yahoo.com/v8/finance/chart/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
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

const CACHE_TTL = 5;          // seconds
const STALE_TTL = 86400;      // serve stale up to 1 day when upstream is down

function fail(string $msg, int $code = 400): void {
    http_response_code($code);
    echo json_encode(['error' => $msg]);
    exit;
}

// --- validate params -------------------------------------------------------
$symbol   = $_GET['symbol']   ?? 'EURUSD=X';
$interval = $_GET['interval'] ?? '5m';
$range    = $_GET['range']    ?? '1d';

if (!preg_match('/^[A-Za-z0-9=\^\.\-]{1,16}$/', $symbol))   fail('Invalid symbol');
if (!in_array($interval, ['1m','2m','5m','15m','30m','60m','90m','1h','1d','1wk'], true)) fail('Invalid interval');
if (!in_array($range, ['1d','5d','1mo','3mo','6mo','1y','2y','5y','10y','max'], true)) fail('Invalid range');

// --- cache dir (works on InfinityFree: local dir first, then sys temp) -----
function cacheDir(): string {
    static $dir = null;
    if ($dir !== null) return $dir;
    $candidates = [__DIR__ . '/cache', sys_get_temp_dir() . '/corex-cache'];
    foreach ($candidates as $c) {
        if (!is_dir($c)) @mkdir($c, 0775, true);
        if (is_dir($c)) {
            // keep the runtime-created state folder web-denied (same rules
            // as the shipped data/.htaccess) — it holds instrument lists
            // that contain the OANDA accountId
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

$cacheKey   = 'y_' . md5($symbol . '|' . $interval . '|' . $range);
$cacheFile  = (CX_DISK_CACHE && cacheDir() !== '') ? cacheDir() . '/' . $cacheKey . '.json' : '';

if ($cacheFile !== '' && is_file($cacheFile)) {
    $raw = @file_get_contents($cacheFile);
    if ($raw !== false) {
        $box = json_decode($raw, true);
        if (is_array($box) && isset($box['ts'], $box['body'])) {
            $age = time() - (int)$box['ts'];
            if ($age < CACHE_TTL) {
                echo $box['body'];
                exit;
            }
            $stale = $box; // keep for fallback
        }
    }
}

// --- fetch upstream --------------------------------------------------------
$url = UPSTREAM . rawurlencode($symbol)
     . '?interval=' . rawurlencode($interval)
     . '&range='    . rawurlencode($range)
     . '&includePrePost=false';

$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT        => 12,
    CURLOPT_CONNECTTIMEOUT => 8,
    CURLOPT_USERAGENT      => UA,
    CURLOPT_HTTPHEADER     => ['Accept: application/json'],
    CURLOPT_SSL_VERIFYPEER => true,
]);
$body = curl_exec($ch);
$err  = curl_error($ch);
$code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
curl_close($ch);

$ok = is_string($body) && $body !== '' && $code === 200
      && (strpos($body, '"chart"') !== false);

if ($ok) {
    if ($cacheFile !== '') {
        @file_put_contents($cacheFile, json_encode(['ts' => time(), 'body' => $body]));
    }
    echo $body;
    exit;
}

// --- upstream failed: serve stale if we have it ----------------------------
if (isset($stale) && (time() - (int)$stale['ts']) < STALE_TTL) {
    echo $stale['body'];
    exit;
}

http_response_code(502);
echo json_encode(['error' => 'Yahoo upstream failed' . ($err !== '' ? (': ' . $err) : (' (HTTP ' . $code . ')'))]);
