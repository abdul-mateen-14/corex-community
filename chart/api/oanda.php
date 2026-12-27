<?php
/**
 * COREX Terminal — OANDA v20 candle proxy
 * ---------------------------------------
 * Same-origin proxy for gold + forex instruments served by OANDA:
 *   XAU_USD, EUR_USD, GBP_USD, USD_JPY
 *
 * Usage:
 *   api/oanda.php?instrument=XAU_USD&granularity=H1&count=500
 *
 * Notes:
 * - Requires api/config.php with a valid OANDA_API_KEY (see that file).
 * - Instrument / granularity are whitelisted (no arbitrary requests).
 * - Responses are cached on disk for a few seconds to stay rate-limit
 *   friendly; on upstream failure the last cached response is served
 *   (stale-while-down, up to 24h).
 * - v52.9: history loads (count >= 100) ride a longer fresh window
 *   (HIST_TTL = 60 s) — the live edge is bridged client-side; polls keep
 *   the short CACHE_TTL. See the HIST_TTL constant below.
 * - With OANDA_ENV = 'auto' the proxy detects whether the token belongs
 *   to a practice or live account and remembers the working environment.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

/* ---------------------------------------------------------------------------
 * CX_DISK_CACHE - master switch for disk caching of LIVE data.
 *
 *   true (TASK 76 default): response reuse (CACHE_TTL seconds fresh +
 *       STALE_TTL stale-while-down) is ON. SAFE on InfinityFree because the
 *       cache only ever stores bodies THIS proxy BUILT: $body is the
 *       normalized candle JSON assembled by fetchCandles() from a parsed,
 *       validated upstream response — a host security-layer page or an
 *       upstream error body can never enter the disk cache (the TASK 60
 *       "store only what we parsed" hardening, extended to the long cache).
 *       The cache dir is web-denied via .htaccess (cacheDir()).
 *   false : clean pass-through — no long-cache read or write (the flow
 *       micro-caches and the outage fast-fail below stay on regardless).
 *
 * TASK 76 — adopted as the OANDA coalescing lever: with the weekend gate
 * below, N visitors share one upstream call per instrument/granularity
 * instead of each paying their own, which is what keeps the proxy inside
 * the host's daily-hit budget.
 * ------------------------------------------------------------------------- */
const CX_DISK_CACHE = true;

const CACHE_TTL   = 5;       // seconds a fresh response is reused
const HIST_TTL    = 60;      // v52.9 — history loads (count >= 100) may reuse a
                             // fresh body for up to 60 s: the live edge is bridged
                             // client-side (quote stream + 6 s polls keep updating
                             // the last bar), so a 60 s-old history body renders an
                             // identical chart while sparing most first-paint
                             // visitors the full upstream round trip on slow hosts.
                             // Polls (count <= 10) keep CACHE_TTL so outages and
                             // fresh-market data stay instantly visible to them.
const STALE_TTL   = 86400;   // serve stale up to 1 day when upstream is down
// TASK 65 — polls must SEE the outage so the client's 30 s grace can engage
// its bridged fallback: a 6 s poll (count<=10) rides the cd micro-cache for
// POLL_STALE_TTL seconds only and never the long disk stale. History loads
// (count 500+) keep the full stale-while-down windows — an old history is
// better than an error, and the live edge is bridged client-side.
const POLL_STALE_TTL = 20;
const ENV_TTL     = 86400;   // remember detected practice/live env for 1 day
const LIST_TTL    = 43200;   // account instrument list cache (12h)

const GRANULARITIES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H2', 'H4', 'D', 'W'];

/* ---------------------------------------------------------------------------
 * TASK 60 — flow micro-cache + outage fast-fail (independent of CX_DISK_CACHE:
 * only responses THIS proxy successfully parsed are ever stored, never a
 * host security page or an upstream error body).
 *   - pricing  reused for 3 s, order book for 30 s, candles for 2 s
 *   - on upstream failure the last good body is served stale for up to
 *     120 s (an honest "last known" ladder beats an empty one)
 *   - when OANDA is unreachable the failure is remembered for 20 s and
 *     further requests answer INSTANTLY with 200 {ok:false} — no curl
 *     pile-up on the host, and (combined with the 200 responses below)
 *     no more 502 spam in the browser console
 * ------------------------------------------------------------------------- */
const FLOW_PX_TTL   = 3;
const FLOW_BOOK_TTL = 30;
const FLOW_CD_TTL   = 2;
const FLOW_STALE_TTL = 120;
const DOWN_WINDOW    = 20;

/* ---------------------------------------------------------------------------
 * TASK 76 — weekend gate. OANDA FX, metals and the commodity / index /
 * share CFDs all halt for the weekend: Friday 17:00 America/New_York →
 * Sunday 17:00 (the FX week's open). Crypto CFDs (BTC_USD …) trade 24/7
 * and are excluded. While the gate is closed a good response body is
 * FINAL for CLOSED_FRESH_TTL seconds — identical requests from any number
 * of visitors are answered from the cache instead of re-asking OANDA for
 * data that cannot move. Combined with the client's own weekend gate
 * (data.js v52.2) this is what makes a closed market cost ~zero hits.
 * The daily ~17:00-18:00 ET maintenance hour is deliberately NOT modeled:
 * a few instruments break at different minutes and a wrong "closed" would
 * serve stale prices into an open market — the always-on flow micro-caches
 * already cover that hour.
 * ------------------------------------------------------------------------- */
const CLOSED_FRESH_TTL = 600;   // 10 min — candle/book/pricing bodies are final while closed

function oandaCryptoCfd(string $inst): bool {
    return (bool)preg_match('/^(BTC|ETH|XRP|LTC|BCH|EOS|NEO|XLM|IOT|DOT|ADA|DOGE)_/', $inst);
}

function oandaWeekendClosed(): bool {
    static $closed = null;
    if ($closed !== null) return $closed;
    try {
        $et = new DateTime('now', new DateTimeZone('America/New_York'));
    } catch (Exception $e) {
        $et = new DateTime('now', new DateTimeZone('UTC'));
    }
    $wd = (int)$et->format('N');   // 1=Mon … 5=Fri, 6=Sat, 7=Sun
    $hm = (int)$et->format('Gi');  // 1659 = 16:59
    $closed = ($wd === 6) || ($wd === 5 && $hm >= 1700) || ($wd === 7 && $hm < 1700);
    return $closed;
}

/** Fresh window for one instrument's body: CLOSED_FRESH_TTL while the
 *  weekend gate is closed (and the instrument is not a 24/7 crypto CFD),
 *  else the normal open-market TTL. */
function closedAwareTtl(int $openTtl, string $inst): int {
    return (!oandaCryptoCfd($inst) && oandaWeekendClosed()) ? CLOSED_FRESH_TTL : $openTtl;
}

function downMarkerFile(): string {
    // v54 — own-token requests keep their OWN outage marker: a rejected
    // personal token can never mark the SHARED proxy down for everyone.
    return cacheDir() !== '' ? ownCacheDir() . '/o_down.json' : '';
}
function oandaIsDown(): bool {
    $f = downMarkerFile();
    if ($f === '' || !is_file($f)) return false;
    $box = json_decode((string)@file_get_contents($f), true);
    return is_array($box) && isset($box['ts']) && (time() - (int)$box['ts']) < DOWN_WINDOW;
}
function noteOandaDown(): void {
    $f = downMarkerFile();
    if ($f !== '') @file_put_contents($f, json_encode(['ts' => time()]));
}
function clearOandaDown(): void {
    $f = downMarkerFile();
    if ($f !== '' && is_file($f)) @unlink($f);
}
function flowCacheFile(string $key): string {
    // v54 — own-token namespace: personal micro-cache never serves shared
    // traffic and vice versa.
    return cacheDir() !== '' ? ownCacheDir() . '/f_' . $key . '.json' : '';
}
/** Returns ['ts'=>int, 'body'=>string] or null. */
function flowCacheGet(string $key): ?array {
    $f = flowCacheFile($key);
    if ($f === '' || !is_file($f)) return null;
    $box = json_decode((string)@file_get_contents($f), true);
    if (!is_array($box) || !isset($box['ts'], $box['body'])) return null;
    return $box;
}
function flowCacheSet(string $key, string $body): void {
    $f = flowCacheFile($key);
    if ($f !== '') @file_put_contents($f, json_encode(['ts' => time(), 'body' => $body]));
}
/** Upstream failure — HTTP 200 + ok:false so the browser console stays
 *  clean (the client-side fallback chain treats this exactly like the
 *  "not configured" answer) and the outage is remembered briefly. */
function upstreamDown(string $what, string $detail = ''): void {
    noteOandaDown();
    http_response_code(200);
    echo json_encode(['ok' => false, 'down' => true, 'error' => $what . ($detail !== '' ? ' — ' . $detail : '')]);
    exit;
}

/**
 * Curated base whitelist — the standard OANDA practice offering (FX,
 * precious metals and the common commodity / index / share CFDs).
 * The dynamic part: whatever /v3/instruments reports for the configured
 * account is merged in (cached 12h), so every instrument the account
 * really supports becomes chartable.
 */
const BASE_INSTRUMENTS = [
    // FX majors + crosses
    'EUR_USD', 'GBP_USD', 'USD_JPY', 'USD_CHF', 'USD_CAD', 'AUD_USD', 'NZD_USD',
    'EUR_GBP', 'EUR_JPY', 'EUR_CHF', 'EUR_CAD', 'EUR_AUD', 'EUR_NZD',
    'GBP_JPY', 'GBP_CHF', 'GBP_CAD', 'GBP_AUD', 'GBP_NZD',
    'AUD_JPY', 'AUD_CAD', 'AUD_CHF', 'AUD_NZD', 'NZD_JPY', 'NZD_CAD',
    'NZD_CHF', 'CAD_JPY', 'CAD_CHF', 'CHF_JPY',
    // FX exotics
    'USD_CNH', 'USD_CZK', 'USD_DKK', 'USD_HKD', 'USD_HUF', 'USD_ILS',
    'USD_MXN', 'USD_NOK', 'USD_PLN', 'USD_SEK', 'USD_SGD', 'USD_THB',
    'USD_TRY', 'USD_ZAR', 'EUR_CZK', 'EUR_DKK', 'EUR_HUF', 'EUR_NOK',
    'EUR_PLN', 'EUR_SEK', 'EUR_TRY', 'EUR_ZAR',
    // Metals
    'XAU_USD', 'XAG_USD', 'XPT_USD', 'XPD_USD', 'XCU_USD', 'XAU_EUR', 'XAU_GBP',
    'XAU_JPY', 'XAG_EUR', 'XAG_GBP', 'XAG_JPY',
    // Commodity CFDs — OANDA v20 names: WTICO_USD, NATGAS_USD, SOYBN_USD
    'BCO_USD', 'WTICO_USD', 'NATGAS_USD', 'CORN_USD', 'WHEAT_USD', 'SOYBN_USD',
    'SUGAR_USD', 'COFFEE_USD', 'COCOA_USD', 'COTTON_USD',
    // Index CFDs
    'SPX500_USD', 'NAS100_USD', 'US30_USD', 'US2000_USD', 'UK100_USD',
    'DE30_EUR', 'EU50_EUR', 'FR40_EUR', 'JP225_USD', 'HK33_HKD', 'AU200_AUD',
    // Popular share CFDs (division-dependent; Yahoo-backed when absent)
    'AAPL_USD', 'MSFT_USD', 'NVDA_USD', 'AMZN_USD', 'GOOGL_USD', 'TSLA_USD',
    'META_USD', 'NFLX_USD', 'AMD_USD', 'INTC_USD', 'QCOM_USD', 'CSCO_USD',
    'ORCL_USD', 'IBM_USD', 'BA_USD', 'CAT_USD', 'GE_USD', 'JPM_USD',
    'GS_USD', 'BAC_USD', 'V_USD', 'MA_USD', 'KO_USD', 'PEP_USD',
    'WMT_USD', 'PG_USD', 'JNJ_USD', 'PFE_USD', 'XOM_USD', 'CVX_USD',
    'DIS_USD', 'NKE_USD', 'MCD_USD', 'SBUX_USD', 'UBER_USD', 'ABNB_USD',
    'COIN_USD', 'MSTR_USD', 'PLTR_USD', 'BABA_USD',
];

function fail(string $msg, int $code = 400): void {
    http_response_code($code);
    echo json_encode(['error' => $msg]);
    exit;
}

// --- config ---------------------------------------------------------------
$configFile = __DIR__ . '/config.php';
if (!is_file($configFile)) {
    fail('api/config.php is missing — see README.md (OANDA setup)', 500);
}
require $configFile;
require_once __DIR__ . '/passlib.php';   // v60.7.1 — broker-feed access gate helpers

/* ---------------------------------------------------------------------------
 * v54 — bring-your-own OANDA token (chart settings → Data source).
 * A signed-in user can store a PERSONAL OANDA v20 token (+ account id) in
 * this browser; every oanda.php request then carries it in request headers
 * and the proxy rides the USER's API quota instead of the site's shared
 * token. The token is never written to disk, never logged, never echoed —
 * only its SHA-256 prefixes namespace the caches so responses can never
 * leak between the shared pool and a personal pool.
 * ------------------------------------------------------------------------- */
$CX_OWN = false;
$CX_OWN_KEY = '';
$CX_OWN_NS = '';
if (isset($_SERVER['HTTP_X_CX_OWN_ON']) && $_SERVER['HTTP_X_CX_OWN_ON'] === '1'
    && isset($_SERVER['HTTP_X_CX_OWN_KEY'])) {
    $k = (string)$_SERVER['HTTP_X_CX_OWN_KEY'];
    if (preg_match('/^[A-Za-z0-9_-]{16,96}$/', $k)) {
        $CX_OWN = true;
        $CX_OWN_KEY = $k;
        $CX_OWN_NS = 'own_' . substr(hash('sha256', $k), 0, 10);
    }
}
function ownOn(): bool {
    global $CX_OWN;
    return $CX_OWN;
}
function ownNs(): string {
    global $CX_OWN_NS;
    return $CX_OWN_NS;
}
/** The Authorization bearer that reaches OANDA: the visitor's own token
 *  when provided, otherwise the site's shared config token. */
function bearerToken(): string {
    global $CX_OWN, $CX_OWN_KEY;
    return $CX_OWN ? $CX_OWN_KEY : OANDA_API_KEY;
}
/** Own requests cache under a per-token sub-directory of the main cache
 *  dir (the parent .htaccess denies the whole tree recursively). */
function ownCacheDir(): string {
    global $CX_OWN;
    if (!$CX_OWN) return cacheDir();
    $base = cacheDir();
    if ($base === '') return '';
    $d = $base . '/' . ownNs();
    if (!is_dir($d)) @mkdir($d, 0775, true);
    return is_dir($d) ? $d : $base;
}

/* ---------------------------------------------------------------------------
 * v60.7.1 — broker-feed access gate. Chart pages only run the broker feed
 * when the device holds a valid unlock token (issued by api/passgate.php
 * after the owner's access password) or the user's own key. The proxy
 * VALIDATES the X-CX-Unlock header whenever it is present, so a tampered
 * client-side store can never ride the shared key with a forged token —
 * while header-less requests (homepage hero + markets, widgets, embed
 * charts, the heatmap, the forex catalog) keep working exactly as they
 * always have, no unlock required.
 * ------------------------------------------------------------------------- */
if (!ownOn() && cx_unlock_from_header() !== '' && !cx_unlock_ok()) {
    fail('Invalid access token — remove it in Chart settings → Data source or re-enter the access password', 401);
}

if (!ownOn() && (!defined('OANDA_API_KEY') || OANDA_API_KEY === '' || strpos(OANDA_API_KEY, 'PASTE_YOUR') === 0)) {
    // Not configured (placeholder key): answer 200 + ok:false instead of an
    // HTTP error so deployments without an OANDA account keep a clean
    // browser console. The client-side fallback chain (mapped Binance pair,
    // then Yahoo) and the 5-minute circuit breaker pick this up silently.
    echo json_encode([
        'ok'    => false,
        'error' => 'OANDA not configured — edit api/config.php (fallback feeds active)',
    ]);
    exit;
}

// --- params ---------------------------------------------------------------
$action = $_GET['action'] ?? 'candles';

/** cached account instrument ids (merged with the base whitelist) */
function accountInstrumentIds(): array {
    $f = cacheDir() !== '' ? ownCacheDir() . '/o_instruments.json' : '';
    if ($f === '' || !is_file($f)) return [];
    $box = json_decode((string)@file_get_contents($f), true);
    if (!is_array($box) || !isset($box['ts']) || (time() - (int)$box['ts']) > LIST_TTL) return [];
    // the writer (action=instruments) stores { ts, body } where body is the
    // JSON-encoded catalog string — decode it before reading instruments[]
    $body = isset($box['body']) ? json_decode((string)$box['body'], true) : null;
    if (!is_array($body) || !isset($body['instruments']) || !is_array($body['instruments'])) return [];
    $ids = [];
    foreach ($body['instruments'] as $i) {
        if (is_array($i) && isset($i['n']) && is_string($i['n'])) $ids[] = $i['n'];
    }
    return $ids;
}

function allowedInstruments(): array {
    return array_values(array_unique(array_merge(BASE_INSTRUMENTS, accountInstrumentIds())));
}

if ($action === 'instruments') {
    // ---- account instrument list for the catalog pages -------------------
    $f = cacheDir() !== '' ? cacheDir() . '/o_instruments.json' : '';
    if ($f !== '' && is_file($f)) {
        $box = json_decode((string)@file_get_contents($f), true);
        if (is_array($box) && isset($box['ts'], $box['body']) && (time() - (int)$box['ts']) < LIST_TTL) {
            echo $box['body'];
            exit;
        }
    }
    oandaInstrumentsRequest();
    exit;
}
if ($action === 'pricing') {
    // ---- top-of-book bid/ask + real liquidity levels (Task 52) ----------
    // Powers the spread chip, the HUD and the DOM ladder for gold /
    // forex / CFD charts: OANDA publishes executable liquidity at the
    // top of book, so this is REAL broker depth, not an estimate.
    $instrument = strtoupper($_GET['instrument'] ?? 'XAU_USD');
    if (!in_array($instrument, allowedInstruments(), true)) fail('Invalid instrument');
    $fkey = 'px_' . preg_replace('/[^A-Z0-9_]/', '', $instrument);
    $cache = flowCacheGet($fkey);
    if ($cache !== null && (time() - (int)$cache['ts']) < closedAwareTtl(FLOW_PX_TTL, $instrument)) {
        echo $cache['body'];
        exit;
    }
    if (oandaIsDown()) {
        // outage fast-fail: no curl, answer instantly (stale if we have it)
        if ($cache !== null && (time() - (int)$cache['ts']) < FLOW_STALE_TTL) { echo $cache['body']; exit; }
        upstreamDown('OANDA pricing unavailable — the proxy is in its short outage window');
    }
    $body = null; $lastCode = 0; $lastErr = '';
    foreach (desiredEnvs() as $env) {
        [$b, $code, $err] = oandaGet($env, '/v3/instruments/' . rawurlencode($instrument) . '/pricing?instruments=' . rawurlencode($instrument));
        if ($b !== null) { $body = $b; break; }
        $lastCode = $code; $lastErr = $err;
        if ($code !== 401 && $code !== 403) break;
    }
    if ($body === null) {
        if ($cache !== null && (time() - (int)$cache['ts']) < FLOW_STALE_TTL) { echo $cache['body']; exit; }
        upstreamDown('pricing failed (HTTP ' . $lastCode . ')' . ($lastErr !== '' ? ' ' . $lastErr : ''));
    }
    $data = json_decode($body, true);
    $px = is_array($data) && isset($data['prices'][0]) ? $data['prices'][0] : null;
    if (!$px) {
        if ($cache !== null && (time() - (int)$cache['ts']) < FLOW_STALE_TTL) { echo $cache['body']; exit; }
        upstreamDown('No pricing in response');
    }
    clearOandaDown();
    $bids = []; $asks = [];
    foreach (($px['bids'] ?? []) as $lv) {
        if (isset($lv['price'], $lv['liquidity'])) $bids[] = ['p' => (float)$lv['price'], 'v' => (float)$lv['liquidity']];
    }
    foreach (($px['asks'] ?? []) as $lv) {
        if (isset($lv['price'], $lv['liquidity'])) $asks[] = ['p' => (float)$lv['price'], 'v' => (float)$lv['liquidity']];
    }
    $bid = isset($px['closeoutBid']) ? (float)$px['closeoutBid'] : ($bids ? $bids[0]['p'] : null);
    $ask = isset($px['closeoutAsk']) ? (float)$px['closeoutAsk'] : ($asks ? $asks[0]['p'] : null);
    $out = [
        'ok'     => true,
        'time'   => isset($px['time']) ? (string)$px['time'] : gmdate('c'),
        'bid'    => $bid,
        'ask'    => $ask,
        'spread' => ($bid !== null && $ask !== null) ? round($ask - $bid, 8) : null,
        'bids'   => array_slice($bids, 0, 8),
        'asks'   => array_slice($asks, 0, 8),
        'status' => isset($px['status']) ? (string)$px['status'] : 'non-tradeable',
    ];
    $outJson = json_encode($out);
    flowCacheSet($fkey, $outJson);
    echo $outJson;
    exit;
}
if ($action === 'book') {
    // ---- order-book volume distribution (Task 52) -----------------------
    // OANDA aggregates resting order interest per price across its book —
    // the closest thing to a public liquidity heatmap for gold & forex.
    $instrument = strtoupper($_GET['instrument'] ?? 'XAU_USD');
    if (!in_array($instrument, allowedInstruments(), true)) fail('Invalid instrument');
    $fkey = 'book_' . preg_replace('/[^A-Z0-9_]/', '', $instrument);
    $cache = flowCacheGet($fkey);
    if ($cache !== null && (time() - (int)$cache['ts']) < closedAwareTtl(FLOW_BOOK_TTL, $instrument)) {
        echo $cache['body'];
        exit;
    }
    if (oandaIsDown()) {
        if ($cache !== null && (time() - (int)$cache['ts']) < FLOW_STALE_TTL) { echo $cache['body']; exit; }
        upstreamDown('OANDA order book unavailable — the proxy is in its short outage window');
    }
    $body = null; $lastCode = 0; $lastErr = '';
    foreach (desiredEnvs() as $env) {
        [$b, $code, $err] = oandaGet($env, '/v3/instruments/' . rawurlencode($instrument) . '/orderBook');
        if ($b !== null) { $body = $b; break; }
        $lastCode = $code; $lastErr = $err;
        if ($code !== 401 && $code !== 403) break;
    }
    if ($body === null) {
        if ($cache !== null && (time() - (int)$cache['ts']) < FLOW_STALE_TTL) { echo $cache['body']; exit; }
        upstreamDown('order book failed (HTTP ' . $lastCode . ')' . ($lastErr !== '' ? ' ' . $lastErr : ''));
    }
    $data = json_decode($body, true);
    $ob = is_array($data) && isset($data['orderBook']['buckets']) ? $data['orderBook']['buckets'] : null;
    if (!$ob) {
        if ($cache !== null && (time() - (int)$cache['ts']) < FLOW_STALE_TTL) { echo $cache['body']; exit; }
        upstreamDown('No order book in response');
    }
    clearOandaDown();
    $out = [];
    foreach ($ob as $bk) {
        if (!isset($bk['price'])) continue;
        $out[] = [
            'p'  => (float)$bk['price'],
            'lp' => (float)($bk['longVolumePercent'] ?? 0),
            'sp' => (float)($bk['shortVolumePercent'] ?? 0),
        ];
    }
    $outJson = json_encode([
        'ok'   => true,
        'time' => isset($data['orderBook']['time']) ? (string)$data['orderBook']['time'] : gmdate('c'),
        'ob'   => $out,
    ]);
    flowCacheSet($fkey, $outJson);
    echo $outJson;
    exit;
}
if ($action !== 'candles') fail('Invalid action');

$instrument = strtoupper($_GET['instrument'] ?? 'XAU_USD');
$granularity = strtoupper($_GET['granularity'] ?? 'H1');
$count = (int)($_GET['count'] ?? 500);
// Optional "older history" window: unix-seconds end bound — the proxy then
// returns up to $count candles that CLOSE at or before this timestamp
// (progressive back-loading; the JS client prepends them on pan-left).
$to = (int)($_GET['to'] ?? 0);
if ($to <= 0) $to = 0;

if (!in_array($instrument, allowedInstruments(), true)) fail('Invalid instrument');
if (!in_array($granularity, GRANULARITIES, true))  fail('Invalid granularity');
$count = max(2, min($count, 5000));
if ($to > 0 && $to < 1000000000) fail('Invalid to'); // sanity: unix seconds

// --- cache dir (works on InfinityFree: local dir first, then sys temp) -----
function cacheDir(): string {
    static $dir = null;
    if ($dir !== null) return $dir;
    $candidates = [__DIR__ . '/cache', sys_get_temp_dir() . '/corex-cache'];
    foreach ($candidates as $c) {
        if (!is_dir($c)) @mkdir($c, 0775, true);
        if (is_dir($c)) {
            // keep the runtime-created state folder web-denied (same rules
            // as the shipped data/.htaccess) — o_instruments.json contains
            // the OANDA accountId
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

/** TASK 76 — bound the disk cache: long-cache entries are never served
 *  past STALE_TTL, so anything older is dead weight (unique `to=` history
 *  pages accumulate keys over time). Runs on ~5 % of writes — a glob plus
 *  a few unlinks is negligible next to the write it accompanies. */
function pruneCacheDir(): void {
    $dir = cacheDir();
    if ($dir === '') return;
    $cut = time() - STALE_TTL - 60;
    foreach ((glob($dir . '/o_*.json') ?: []) as $f) {
        $m = @filemtime($f);
        if ($m !== false && $m < $cut) @unlink($f);
    }
    // v52.5 — cap the key SPACE too (age alone doesn't): `count`/`to` are
    // client-controlled and land in the md5 key, so a hostile client can
    // mint unlimited fresh entries within one TTL. Keep the 400 newest.
    $files = glob($dir . '/o_*.json') ?: [];
    if (count($files) > 400) {
        $mt = [];
        foreach ($files as $f) { $m = @filemtime($f); $mt[$f] = $m === false ? 0 : $m; }
        asort($mt);
        $excess = count($files) - 400;
        foreach (array_keys($mt) as $f) {
            if ($excess-- <= 0) break;
            @unlink($f);
        }
    }
}

$cacheKey  = (ownOn() ? 'ow_' . ownNs() . '_' : 'o_') . md5($instrument . '|' . $granularity . '|' . $count . '|' . $to);
$cacheFile = (CX_DISK_CACHE && cacheDir() !== '') ? cacheDir() . '/' . $cacheKey . '.json' : '';
$stale = null;

// TASK 60 — flow micro-cache (always-on, 2 s) + outage fast-fail. Candles
// are polled every 6 s; when OANDA is unreachable this returns instantly
// instead of parking a PHP worker on a dead curl for every poll.
$cdKey = (ownOn() ? 'cdw' : 'cd') . '_' . md5($instrument . '|' . $granularity . '|' . $count . '|' . $to);
$cdCache = flowCacheGet($cdKey);
if ($cdCache !== null && (time() - (int)$cdCache['ts']) < closedAwareTtl(FLOW_CD_TTL, $instrument)) {
    echo $cdCache['body'];
    exit;
}
if (oandaIsDown()) {
    $isPoll = $count <= 10;
    if ($cdCache !== null && (time() - (int)$cdCache['ts']) < ($isPoll ? POLL_STALE_TTL : FLOW_STALE_TTL)) { echo $cdCache['body']; exit; }
    if (!$isPoll && $cacheFile !== '' && is_file($cacheFile)) {
        $raw = @file_get_contents($cacheFile);
        $box = $raw !== false ? json_decode($raw, true) : null;
        if (is_array($box) && isset($box['ts'], $box['body']) && (time() - (int)$box['ts']) < STALE_TTL) { echo $box['body']; exit; }
    }
    upstreamDown('OANDA candles unavailable — the proxy is in its short outage window');
}

if ($cacheFile !== '' && is_file($cacheFile)) {
    $raw = @file_get_contents($cacheFile);
    if ($raw !== false) {
        $box = json_decode($raw, true);
        if (is_array($box) && isset($box['ts'], $box['body'])) {
            if ((time() - (int)$box['ts']) < closedAwareTtl($count >= 100 ? HIST_TTL : CACHE_TTL, $instrument)) {
                echo $box['body'];
                exit;
            }
            $stale = $box; // keep for fallback
        }
    }
}

// --- environment detection (practice vs live) ------------------------------
function envCacheFile(): string {
    return cacheDir() !== '' ? ownCacheDir() . '/oanda_env.json' : '';
}

function desiredEnvs(): array {
    $env = defined('OANDA_ENV') ? strtolower((string)OANDA_ENV) : 'auto';
    if ($env === 'practice' || $env === 'live') return [$env];
    // auto: reuse a previously detected env, else try practice then live
    $f = envCacheFile();
    if ($f !== '' && is_file($f)) {
        $box = json_decode((string)@file_get_contents($f), true);
        if (is_array($box) && !empty($box['env']) && (time() - (int)($box['ts'] ?? 0)) < ENV_TTL) {
            return [$box['env']];
        }
    }
    return ['practice', 'live'];
}

function rememberEnv(string $env): void {
    $f = envCacheFile();
    if ($f !== '') @file_put_contents($f, json_encode(['ts' => time(), 'env' => $env]));
}

/**
 * GET {host}/v3/... with the Bearer token → [body|null, httpCode, err].
 */
function oandaGet(string $env, string $path): array {
    $host = $env === 'live' ? 'https://api-fxtrade.oanda.com' : 'https://api-fxpractice.oanda.com';
    $ch = curl_init($host . $path);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 15,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_HTTPHEADER     => [
            'Authorization: Bearer ' . bearerToken(),
            'Accept: application/json',
        ],
        CURLOPT_SSL_VERIFYPEER => true,
    ]);
    $body = curl_exec($ch);
    $err  = curl_error($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    if (!is_string($body) || $body === '' || $code !== 200) return [null, $code, $err];
    return [$body, $code, ''];
}

/**
 * action=instruments — the account's own tradable instrument list,
 * compacted for the catalog pages:
 *   { ok, env, count, instruments: [ {n:"BCO_USD", t:"CFD", d:"Brent Crude Oil - US Dollar", p:2}, … ] }
 * Cached 12h (o_instruments.json); the candle validator merges these ids
 * into its whitelist, so every account instrument becomes chartable.
 */
function oandaInstrumentsRequest(): void {
    $body = null; $workingEnv = null; $lastCode = 0; $lastErr = '';
    foreach (desiredEnvs() as $env) {
        // 1) pick the first account of this token (required by /v3/instruments)
        [$accBody, $code, $err] = oandaGet($env, '/v3/accounts');
        $accountId = null;
        if ($accBody !== null) {
            $acc = json_decode($accBody, true);
            if (is_array($acc) && isset($acc['accounts'][0]['id'])) {
                $accountId = $acc['accounts'][0]['id'];
            }
        }
        if ($accountId === null) { $lastCode = $code; $lastErr = $err !== '' ? $err : 'no account'; continue; }

        // 2) the full instrument list of that account
        [$listBody, $code2, $err2] = oandaGet($env, '/v3/instruments?accountId=' . rawurlencode($accountId));
        if ($listBody === null) { $lastCode = $code2; $lastErr = $err2; continue; }
        $data = json_decode($listBody, true);
        if (!is_array($data) || !isset($data['instruments']) || !is_array($data['instruments'])) {
            $lastCode = $code2; $lastErr = 'unexpected instruments response';
            continue;
        }

        $out = [];
        foreach ($data['instruments'] as $i) {
            if (!isset($i['name'], $i['type'])) continue;
            $out[] = [
                'n' => (string)$i['name'],
                't' => (string)$i['type'],
                'd' => isset($i['displayName']) ? (string)$i['displayName'] : (string)$i['name'],
                'p' => isset($i['displayPrecision']) ? (int)$i['displayPrecision'] : 2,
            ];
        }
        $body = json_encode([
            'ok'          => true,
            'env'         => $env,
            'accountId'   => $accountId,
            'count'       => count($out),
            'instruments' => $out,
        ]);
        $workingEnv = $env;
        if (defined('OANDA_ENV') && OANDA_ENV === 'auto' && count(desiredEnvs()) > 1) rememberEnv($env);
        break;
    }

    if ($body !== null) {
        $f = cacheDir() !== '' ? ownCacheDir() . '/o_instruments.json' : '';
        if ($f !== '') @file_put_contents($f, json_encode(['ts' => time(), 'body' => $body]));
        echo $body;
        exit;
    }

    $msg = 'OANDA instruments failed';
    if ($lastCode === 0 && $lastErr !== '') {
        $msg .= ' — could not reach OANDA (' . $lastErr . ')';
    } elseif ($lastCode === 401 || $lastCode === 403) {
        $msg .= ' — token rejected (HTTP ' . $lastCode . ')';
    } elseif ($lastErr !== '') {
        $msg .= ': ' . $lastErr;
    } else {
        $msg .= ' (HTTP ' . $lastCode . ')';
    }
    // TASK 60 — 200 + ok:false (was 502): the catalog page handles the
    // fallback list itself and the browser console stays clean.
    upstreamDown($msg);
}

/**
 * Fetch candles from one environment.
 * Returns [body|null, httpCode, errString]. body is normalized JSON.
 */
function fetchCandles(string $env, string $instrument, string $granularity, int $count, int $to): array {
    $host = $env === 'live' ? 'https://api-fxtrade.oanda.com' : 'https://api-fxpractice.oanda.com';
    $url  = $host . '/v3/instruments/' . rawurlencode($instrument)
          . '/candles?granularity=' . rawurlencode($granularity)
          . '&price=M&count=' . $count;
    if ($to > 0) $url .= '&to=' . $to; // OANDA accepts RFC3339 or UNIX epoch

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 12,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_HTTPHEADER     => [
            'Authorization: Bearer ' . OANDA_API_KEY,
            'Accept: application/json',
            'Accept-Datetime-Format: RFC3339',
        ],
        CURLOPT_SSL_VERIFYPEER => true,
    ]);
    $body = curl_exec($ch);
    $err  = curl_error($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);

    if (!is_string($body) || $body === '' || $code !== 200) {
        // Surface OANDA's own errorCode (e.g. INVALID_INSTRUMENT) instead of
        // discarding the body: the browser classifies "this instrument is not
        // carried by THIS account" (INVALID_INSTRUMENT / HTTP 404) as a
        // SYMBOL-level failure and degrades only that symbol to its fallback
        // feed — it must NOT open the global 5-minute circuit breaker that
        // parks every other symbol on Binance/Yahoo.
        if ($code >= 400 && is_string($body) && $body !== '') {
            $j = json_decode($body, true);
            if (is_array($j) && !empty($j['errorCode'])) {
                $extra = 'HTTP ' . $code . ' ' . $j['errorCode'];
                if (!empty($j['errorMessage'])) $extra .= ' — ' . $j['errorMessage'];
                return [null, $code, $extra];
            }
        }
        return [null, $code, $err];
    }
    $data = json_decode($body, true);
    if (!is_array($data) || !isset($data['candles']) || !is_array($data['candles'])) {
        return [null, $code, 'unexpected response'];
    }

    $out = ['ok' => true, 'own' => ownOn(), 'instrument' => $instrument, 'granularity' => $granularity, 'candles' => []];
    foreach ($data['candles'] as $c) {
        if (!isset($c['time'], $c['mid']['o'])) continue;
        // OANDA time = RFC3339 with up to 9 fractional digits → trim to seconds
        $t = preg_replace('/\.\d+/', '', (string)$c['time']);
        $ts = strtotime($t); // 'Z' suffix already denotes UTC
        if ($ts === false) continue;
        $out['candles'][] = [
            'time'    => (int)$ts,
            'open'    => (float)$c['mid']['o'],
            'high'    => (float)$c['mid']['h'],
            'low'     => (float)$c['mid']['l'],
            'close'   => (float)$c['mid']['c'],
            'volume'  => (int)($c['volume'] ?? 0),
            'complete' => (bool)($c['complete'] ?? true),
        ];
    }
    $out['candles'] = array_values(array_slice($out['candles'], -$count));
    return [json_encode($out), $code, ''];
}

$body = null; $lastErr = ''; $lastCode = 0; $workingEnv = null;
foreach (desiredEnvs() as $env) {
    [$b, $code, $err] = fetchCandles($env, $instrument, $granularity, $count, $to);
    if ($b !== null) {
        $body = $b;
        $workingEnv = $env;
        if (defined('OANDA_ENV') && OANDA_ENV === 'auto' && count(desiredEnvs()) > 1) rememberEnv($env);
        break;
    }
    $lastCode = $code;
    $lastErr  = $err;
    // 401/403 → token rejected by this environment, try the next one.
    // Other errors (network/5xx/429) → no point trying the other env.
    if ($code !== 401 && $code !== 403) break;
}

if ($body !== null) {
    if ($cacheFile !== '') {
        @file_put_contents($cacheFile, json_encode(['ts' => time(), 'body' => $body]));
        if (random_int(1, 20) === 1) pruneCacheDir();
    }
    clearOandaDown();
    flowCacheSet($cdKey, $body);
    echo $body;
    exit;
}

// --- upstream failed: serve stale if we have it ----------------------------
if (isset($stale) && (time() - (int)$stale['ts']) < STALE_TTL) {
    echo $stale['body'];
    exit;
}
if ($cdCache !== null && (time() - (int)$cdCache['ts']) < FLOW_STALE_TTL) {
    echo $cdCache['body'];
    exit;
}

$msg = 'OANDA upstream failed';
if ($lastCode === 401 || $lastCode === 403) {
    $msg .= ' — token rejected (HTTP ' . $lastCode . '). ' . (ownOn()
        ? 'Check your own token / account id in chart settings → Data source.'
        : 'Check OANDA_API_KEY / OANDA_ENV in api/config.php');
} elseif ($lastErr !== '') {
    $msg .= ': ' . $lastErr;
} else {
    $msg .= ' (HTTP ' . $lastCode . ')';
}
// TASK 60 — 200 + ok:false (was 502): no console spam; the JS fallback
// chain (mapped Binance pair → Yahoo) treats this like "not configured".
upstreamDown($msg);
