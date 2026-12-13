<?php
/**
 * COREX Terminal — Binance catalog proxy (spot + USDⓈ-M perps)
 * -----------------------------------------------------------
 * Serves every TRADING spot pair currently listed on Binance PLUS every
 * TRADING USDⓈ-M PERPETUAL contract (fapi) in a tiny compact form for
 * the Crypto page:
 *
 *   { ok: true, ts, count, symbols: [ {s:"BTCUSDT", b:"BTC", q:"USDT", p:2}, … ],
 *     perps:                       [ {s:"BTCUSDT", b:"BTC", q:"USDT", p:2}, … ] }
 *
 * The frontend lists the perps as SEPARATE ".P" instruments (BTCUSDT.P)
 * right next to their spot twins — futures prices differ from spot, so
 * the two are never merged. p = price decimals, derived from the
 * PRICE_FILTER tickSize.
 * Both upstream exchangeInfo payloads are large and change a few times
 * a week, so they are fetched server-side and cached to disk for 6h —
 * the browser then downloads only ~150 KB. A futures outage never
 * fails the response: spot is served with perps: [].
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const UPSTREAM  = 'https://api.binance.com/api/v3/exchangeInfo';
const FAPI_UPSTREAM = 'https://fapi.binance.com/fapi/v1/exchangeInfo';
const UA        = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const CACHE_TTL = 21600;     // 6h

function fail(string $msg, int $code = 502): void {
    http_response_code($code);
    echo json_encode(['ok' => false, 'error' => $msg]);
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
    $dir = '';
    return $dir;
}

$cacheFile = cacheDir() !== '' ? cacheDir() . '/b_symbols_v2.json' : '';
if ($cacheFile !== '' && is_file($cacheFile)) {
    $raw = @file_get_contents($cacheFile);
    if ($raw !== false) {
        $box = json_decode($raw, true);
        if (is_array($box) && isset($box['ts'], $box['body']) && (time() - (int)$box['ts']) < CACHE_TTL) {
            echo $box['body'];
            exit;
        }
    }
}

// --- fetch upstream --------------------------------------------------------
$ch = curl_init(UPSTREAM);
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT        => 30,
    CURLOPT_CONNECTTIMEOUT => 10,
    CURLOPT_USERAGENT      => UA,
    CURLOPT_HTTPHEADER     => ['Accept: application/json'],
    CURLOPT_SSL_VERIFYPEER => true,
]);
$body = curl_exec($ch);
$err  = curl_error($ch);
$code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
curl_close($ch);

if (!is_string($body) || $body === '' || $code !== 200) {
    // serve the previous list (up to 7 days old) rather than nothing
    if ($cacheFile !== '' && is_file($cacheFile)) {
        $raw = @file_get_contents($cacheFile);
        $box = $raw !== false ? json_decode($raw, true) : null;
        if (is_array($box) && isset($box['ts'], $box['body']) && (time() - (int)$box['ts']) < 7 * 86400) {
            echo $box['body'];
            exit;
        }
    }
    fail('Binance upstream failed' . ($err !== '' ? (': ' . $err) : (' (HTTP ' . $code . ')')));
}

$data = json_decode($body, true);
if (!is_array($data) || !isset($data['symbols']) || !is_array($data['symbols'])) {
    fail('Unexpected Binance response');
}

/** decimals implied by a tickSize like "0.01000000" */
function decimalsFromTick(string $tick): int {
    if ($tick === '' || $tick === '0') return 2;
    $t = rtrim($tick, '0');
    $dot = strpos($t, '.');
    if ($dot === false) return 0;
    $d = strlen($t) - $dot - 1;
    if ($d < 0) $d = 0;
    if ($d > 8) $d = 8;
    return $d;
}

/** single JSON GET (browser UA) — decoded array or null on any failure */
function fetchJson(string $url): ?array {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 30,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_USERAGENT      => UA,
        CURLOPT_HTTPHEADER     => ['Accept: application/json'],
        CURLOPT_SSL_VERIFYPEER => true,
    ]);
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    if (!is_string($body) || $body === '' || $code !== 200) return null;
    $d = json_decode($body, true);
    return is_array($d) ? $d : null;
}

$out = [];
foreach ($data['symbols'] as $s) {
    if (!isset($s['symbol'], $s['status'], $s['baseAsset'], $s['quoteAsset'])) continue;
    if ($s['status'] !== 'TRADING') continue;
    $tick = '';
    if (isset($s['filters']) && is_array($s['filters'])) {
        foreach ($s['filters'] as $f) {
            if (isset($f['filterType'], $f['tickSize']) && $f['filterType'] === 'PRICE_FILTER') {
                $tick = (string)$f['tickSize'];
                break;
            }
        }
    }
    $out[] = [
        's' => (string)$s['symbol'],
        'b' => (string)$s['baseAsset'],
        'q' => (string)$s['quoteAsset'],
        'p' => decimalsFromTick($tick),
    ];
}
if (!count($out)) fail('No trading symbols returned by Binance');

// --- USDⓈ-M perpetual contracts (fapi) — the frontend lists these as
// separate ".P" instruments. Tolerant: a futures outage must never
// fail the spot catalog, so on any problem we simply serve perps: [].
$perps = [];
$fut = fetchJson(FAPI_UPSTREAM);
if (is_array($fut) && isset($fut['symbols']) && is_array($fut['symbols'])) {
    foreach ($fut['symbols'] as $s) {
        if (!isset($s['symbol'], $s['status'], $s['baseAsset'], $s['quoteAsset'], $s['contractType'])) continue;
        if ($s['status'] !== 'TRADING' || $s['contractType'] !== 'PERPETUAL') continue;
        $tick = '';
        if (isset($s['filters']) && is_array($s['filters'])) {
            foreach ($s['filters'] as $f) {
                if (isset($f['filterType'], $f['tickSize']) && $f['filterType'] === 'PRICE_FILTER') {
                    $tick = (string)$f['tickSize'];
                    break;
                }
            }
        }
        $perps[] = [
            's' => (string)$s['symbol'],
            'b' => (string)$s['baseAsset'],
            'q' => (string)$s['quoteAsset'],
            'p' => decimalsFromTick($tick),
        ];
    }
}

$json = json_encode([
    'ok'      => true,
    'ts'      => time(),
    'count'   => count($out),
    'symbols' => $out,
    'perps'   => $perps,
]);
if ($cacheFile !== '') @file_put_contents($cacheFile, json_encode(['ts' => time(), 'body' => $json]));
echo $json;
