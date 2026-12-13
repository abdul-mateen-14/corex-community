<?php
/**
 * COREX Screener — batched candle + price proxy (standalone /screener)
 * --------------------------------------------------------------------------
 * The screener page polls ONLY this same-origin endpoint. Server-side it
 * fans out to two upstreams and caches per symbol, so N visitors share one
 * upstream call per (symbol, granularity) window:
 *
 *   · forex / commodities / indices → OANDA v20
 *   · shares (AAPL_USD … BABA_USD)  → Yahoo Finance — OANDA single-name
 *     equity CFDs are not reliably available on practice accounts, so
 *     shares are quoted from Yahoo's own chart/spark data instead.
 *
 *   GET api/candles.php?action=candles&granularity=H1&count=500&symbols=XAU_USD,AAPL_USD
 *       → { ok:true, data:{ XAU_USD:{ ok:true, candles:[[t,o,h,l,c],…] }, … } }
 *
 *   GET api/candles.php?action=prices&symbols=XAU_USD,AAPL_USD
 *       → { ok:true, prices:{ XAU_USD:{ p: 2345.67, t: 1759400000 }, … } }
 *
 * Response shapes are identical for both upstreams and screener ids keep
 * their OANDA-style suffix (AAPL_USD ↔ Yahoo ticker AAPL), so the client
 * never needs to know which upstream served a row.
 *
 * Safety model (mirrors the terminal's own proxies):
 *   · symbols are whitelisted against the screener's fixed universe —
 *     no user input is ever passed through to an upstream;
 *   · granularity/count are clamped server-side;
 *   · OANDA credentials are NOT duplicated here — the site-wide
 *     htdocs/api/quote-config.php (CXQ_OANDA_TOKEN / CXQ_OANDA_ENV, the
 *     same file the homepage quote.php uses) is preferred, with the
 *     terminal's /chart/api/config.php (OANDA_API_KEY / OANDA_ENV)
 *     as fallback — paste the token once, in either file;
 *   · 'auto' environment: practice is tried first, on 401/403 the other
 *     environment is tried once and the winner is remembered in data/.
 *
 * Yahoo mapping (shares only):
 *   · candles  GET /v8/finance/chart/<ticker>?range=…&interval=…
 *     H1 / M30 / D are native intervals; H4 does not exist on Yahoo so
 *     hourly bars are aggregated 4-into-1. Yahoo caps intraday history
 *     (30m ≤ ~60 days, 1h ≤ ~730 days) — oversized counts degrade to the
 *     newest window Yahoo still serves;
 *   · prices   GET /v8/finance/spark?symbols=… — one batched call, last
 *     1d/5m close as the live price (also valid outside market hours).
 *
 * Caches live in screener/api/data/ (web-denied via .htaccess):
 *   scr_<md5>.json     OANDA candle sets   (H1 fresh 120s · D1 fresh 300s · stale ≤ 30 min)
 *   scr_y_<md5>.json   Yahoo candle sets   (same freshness model)
 *   scrp_<md5>.json    OANDA price batches (fresh 10s)
 *   scrp_y_<md5>.json  Yahoo price batches (fresh 10s · stale ≤ 30 min)
 *   screener-env.json  remembered OANDA environment for the token hash
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const SCR_TTL_H1 = 120;    // candles considered fresh for this long
const SCR_TTL_D1 = 300;    // daily candles move slowly — cache longer
const SCR_STALE  = 1800;   // on upstream failure serve stale up to 30 min
const SCR_HTTP_T = 8;      // per-upstream timeout
const SCR_MAX_CANDLES_SYMS = 16;
const SCR_MAX_PRICES_SYMS  = 24;
const SCR_Y_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

$SCR_DATA = __DIR__ . '/data';
if (!is_dir($SCR_DATA)) @mkdir($SCR_DATA, 0775, true);

/* v52.5 — bound the disk cache. Cache keys embed client-controlled
 * `count` (2..2000) / symbol subsets, and this endpoint previously had
 * NO prune pass, so unique keys accumulated forever. Runs on ~2 % of
 * requests: drop entries older than 1 h (fresh TTLs are 10-300 s and
 * stale-serving stops at 30 min, so older files are dead weight), then
 * keep the newest 400 regardless of age. */
/* Atomic cache write: tmp file + rename so concurrent unlocked readers
 * (file_get_contents below) never observe a half-written JSON — mirrors
 * the cx_cache_write() pattern in api/quote.php. */
function scr_put(string $file, string $json): void {
    $tmp = $file . '.tmp.' . getmypid();
    if (@file_put_contents($tmp, $json) !== false) @rename($tmp, $file);
}

function scr_prune(): void {
    $dir = $GLOBALS['SCR_DATA'];
    $now = time();
    foreach ((glob($dir . '/scr*.json') ?: []) as $f) {
        $m = @filemtime($f);
        if ($m !== false && $m < $now - 3600) @unlink($f);
    }
    $files = glob($dir . '/scr*.json') ?: [];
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
if (random_int(1, 50) === 1) scr_prune();

/* ---------------- screener universe whitelist (mirrors screener.js) ----- */

$SCR_INSTRUMENTS = [
    // forex — majors / crosses / exotics
    'EUR_USD', 'GBP_USD', 'USD_JPY', 'USD_CHF', 'USD_CAD', 'AUD_USD', 'NZD_USD',
    'EUR_GBP', 'EUR_JPY', 'EUR_CHF', 'EUR_CAD', 'EUR_AUD', 'EUR_NZD',
    'GBP_JPY', 'GBP_CHF', 'GBP_CAD', 'GBP_AUD', 'GBP_NZD',
    'AUD_JPY', 'AUD_CAD', 'AUD_CHF', 'AUD_NZD',
    'NZD_JPY', 'NZD_CAD', 'NZD_CHF', 'CAD_JPY', 'CAD_CHF', 'CHF_JPY',
    'USD_CNH', 'USD_CZK', 'USD_DKK', 'USD_HKD', 'USD_HUF', 'USD_ILS',
    'USD_MXN', 'USD_NOK', 'USD_PLN', 'USD_SEK', 'USD_SGD', 'USD_THB', 'USD_TRY', 'USD_ZAR',
    'EUR_CZK', 'EUR_DKK', 'EUR_HUF', 'EUR_NOK', 'EUR_PLN', 'EUR_SEK', 'EUR_TRY', 'EUR_ZAR',
    // commodities
    'XAU_USD', 'XAG_USD', 'XPT_USD', 'XPD_USD', 'XCU_USD',
    'XAU_EUR', 'XAU_GBP', 'XAU_JPY', 'XAG_EUR',
    'BCO_USD', 'WTICO_USD', 'NATGAS_USD',
    'CORN_USD', 'WHEAT_USD', 'SOYBN_USD', 'SUGAR_USD',
    // indices
    'SPX500_USD', 'NAS100_USD', 'US30_USD', 'US2000_USD', 'DE30_EUR',
    'EU50_EUR', 'FR40_EUR', 'JP225_USD', 'HK33_HKD', 'AU200_AUD',
    // shares — served from Yahoo Finance, not OANDA
    'AAPL_USD', 'MSFT_USD', 'NVDA_USD', 'AMZN_USD', 'GOOGL_USD', 'TSLA_USD',
    'META_USD', 'NFLX_USD', 'AMD_USD', 'INTC_USD', 'QCOM_USD', 'CSCO_USD',
    'ORCL_USD', 'IBM_USD', 'BA_USD', 'CAT_USD', 'GE_USD', 'JPM_USD',
    'GS_USD', 'BAC_USD', 'V_USD', 'MA_USD', 'KO_USD', 'PEP_USD',
    'WMT_USD', 'PG_USD', 'JNJ_USD', 'PFE_USD', 'XOM_USD', 'CVX_USD',
    'DIS_USD', 'NKE_USD', 'MCD_USD', 'SBUX_USD', 'UBER_USD', 'ABNB_USD',
    'COIN_USD', 'MSTR_USD', 'PLTR_USD', 'BABA_USD',
];

/* routed to Yahoo Finance — ids still carry the _USD suffix on the wire */
$SCR_SHARES = [
    'AAPL_USD', 'MSFT_USD', 'NVDA_USD', 'AMZN_USD', 'GOOGL_USD', 'TSLA_USD',
    'META_USD', 'NFLX_USD', 'AMD_USD', 'INTC_USD', 'QCOM_USD', 'CSCO_USD',
    'ORCL_USD', 'IBM_USD', 'BA_USD', 'CAT_USD', 'GE_USD', 'JPM_USD',
    'GS_USD', 'BAC_USD', 'V_USD', 'MA_USD', 'KO_USD', 'PEP_USD',
    'WMT_USD', 'PG_USD', 'JNJ_USD', 'PFE_USD', 'XOM_USD', 'CVX_USD',
    'DIS_USD', 'NKE_USD', 'MCD_USD', 'SBUX_USD', 'UBER_USD', 'ABNB_USD',
    'COIN_USD', 'MSTR_USD', 'PLTR_USD', 'BABA_USD',
];

$SCR_GRANS = ['H1' => 'H1', 'H4' => 'H4', 'M30' => 'M30', 'D' => 'D', 'D1' => 'D'];

/* ---------------- credentials (site-wide config first) ------------------- */

function scr_creds(): ?array
{
    /* 1) htdocs/api/quote-config.php — the homepage's quote config (preferred).
     *    An empty CXQ_OANDA_TOKEN means "reuse the terminal's config" below. */
    $cfg = __DIR__ . '/../../api/quote-config.php';
    if (is_file($cfg)) {
        require_once $cfg;
        $tok = defined('CXQ_OANDA_TOKEN') ? trim((string)constant('CXQ_OANDA_TOKEN')) : '';
        if ($tok !== '' && stripos($tok, 'PASTE_YOUR') !== 0) {
            $env = defined('CXQ_OANDA_ENV') ? strtolower(trim((string)constant('CXQ_OANDA_ENV'))) : 'auto';
            return [
                'key'  => $tok,
                'mode' => ($env === 'practice' || $env === 'live') ? $env : 'auto',
            ];
        }
    }
    /* 2) the unified terminal's own config */
    foreach ([
        __DIR__ . '/../../chart/api/config.php',
    ] as $f) {
        if (is_file($f)) { require_once $f; break; }
    }
    if (!defined('OANDA_API_KEY') || OANDA_API_KEY === '') return null;
    return [
        'key' => OANDA_API_KEY,
        'mode' => defined('OANDA_ENV') ? (string)OANDA_ENV : 'auto',
    ];
}

/* ---------------- shared state ------------------------------------------ */

$GLOBALS['SCR_DATA'] = $SCR_DATA;
$GLOBALS['SCR_KEY']  = '';
$GLOBALS['SCR_ENV']  = null;     // resolved environment for this request
$GLOBALS['SCR_MODE'] = 'auto';
$GLOBALS['SCR_SWITCHED'] = false;

function scr_fail(string $msg, int $code = 400): void
{
    http_response_code($code);
    echo json_encode(['ok' => false, 'error' => $msg]);
    exit;
}

function scr_env_file(): string
{
    return $GLOBALS['SCR_DATA'] . '/screener-env.json';
}

function scr_host(): string
{
    return $GLOBALS['SCR_ENV'] === 'live'
        ? 'https://api-fxtrade.oanda.com'
        : 'https://api-fxpractice.oanda.com';
}

/** resolve the environment once per request (auto: remembered → practice) */
function scr_resolve_env(): void
{
    if ($GLOBALS['SCR_MODE'] === 'practice' || $GLOBALS['SCR_MODE'] === 'live') {
        $GLOBALS['SCR_ENV'] = $GLOBALS['SCR_MODE'];
        return;
    }
    $env = null;
    if (is_file(scr_env_file())) {
        $j = json_decode((string)file_get_contents(scr_env_file()), true);
        if (is_array($j) && ($j['key'] ?? '') === md5($GLOBALS['SCR_KEY']) && !empty($j['env'])) {
            $env = $j['env'];
        }
    }
    $GLOBALS['SCR_ENV'] = ($env === 'live' || $env === 'practice') ? $env : 'practice';
}

/** on 401/403 with mode=auto: flip environment once and remember the winner */
function scr_maybe_switch_env(int $code): bool
{
    if ($code !== 401 && $code !== 403) return false;
    if ($GLOBALS['SCR_MODE'] !== 'auto' || $GLOBALS['SCR_SWITCHED']) return false;
    $GLOBALS['SCR_SWITCHED'] = true;
    $GLOBALS['SCR_ENV'] = $GLOBALS['SCR_ENV'] === 'live' ? 'practice' : 'live';
    scr_put(scr_env_file(), json_encode([
        'key' => md5($GLOBALS['SCR_KEY']),
        'env' => $GLOBALS['SCR_ENV'],
        'ts'  => time(),
    ]));
    return true;
}

/** GET → [decoded-json|null, http-code, curl-error] */
function scr_http_json(string $url, int $timeout): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => $timeout,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_HTTPHEADER     => [
            'Authorization: Bearer ' . $GLOBALS['SCR_KEY'],
            'Accept-Datetime-Format: UNIX',
        ],
    ]);
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err  = curl_error($ch);
    curl_close($ch);
    if ($body === false || $code >= 400) return [null, $code, $err];
    $j = json_decode((string)$body, true);
    return [is_array($j) ? $j : null, $code, ''];
}

/* ---------------- OANDA candles (per-symbol cache) ----------------------- */

function scr_candles(string $inst, string $gran, int $count): array
{
    $cacheFile = $GLOBALS['SCR_DATA'] . '/scr_' . md5($inst . '|' . $gran . '|' . $count) . '.json';
    $ttl = $gran === 'D' ? SCR_TTL_D1 : SCR_TTL_H1;
    $stale = null;
    if (is_file($cacheFile)) {
        $j = json_decode((string)file_get_contents($cacheFile), true);
        if (is_array($j) && isset($j['ts'], $j['candles']) && is_array($j['candles'])) {
            if (time() - (int)$j['ts'] <= $ttl) {
                return ['ok' => true, 'candles' => $j['candles'], 'cached' => true];
            }
            $stale = $j;
        }
    }

    for ($attempt = 0; $attempt < 2; $attempt++) {
        $url = scr_host() . '/v3/instruments/' . rawurlencode($inst)
            . '/candles?granularity=' . rawurlencode($gran) . '&price=M&count=' . $count;
        [$j, $code, $err] = scr_http_json($url, SCR_HTTP_T);
        if (is_array($j) && isset($j['candles']) && is_array($j['candles'])) {
            $out = [];
            foreach ($j['candles'] as $c) {
                if (!isset($c['mid']['o'])) continue;
                $out[] = [
                    (int)$c['time'],
                    (float)$c['mid']['o'],
                    (float)$c['mid']['h'],
                    (float)$c['mid']['l'],
                    (float)$c['mid']['c'],
                ];
            }
            if ($out) {
                scr_put($cacheFile, json_encode([
                    'ts' => time(), 'candles' => $out,
                ]));
                return ['ok' => true, 'candles' => $out];
            }
        }
        if (!scr_maybe_switch_env($code)) break;
    }

    if ($stale !== null && time() - (int)$stale['ts'] <= SCR_STALE) {
        return ['ok' => true, 'candles' => $stale['candles'], 'stale' => true];
    }
    return ['ok' => false, 'error' => 'upstream (' . $code . ($err !== '' ? ' ' . $err : '') . ')'];
}

/* ---------------- OANDA prices (batched, short cache) -------------------- */

function scr_prices(array $insts): array
{
    sort($insts);
    $cacheFile = $GLOBALS['SCR_DATA'] . '/scrp_' . md5(implode(',', $insts)) . '.json';
    if (is_file($cacheFile)) {
        $j = json_decode((string)file_get_contents($cacheFile), true);
        if (is_array($j) && isset($j['ts'], $j['prices']) && time() - (int)$j['ts'] <= 10) {
            return ['ok' => true, 'prices' => $j['prices'], 'cached' => true];
        }
    }

    for ($attempt = 0; $attempt < 2; $attempt++) {
        $url = scr_host() . '/v3/prices?instruments=' . rawurlencode(implode(',', $insts));
        [$j, $code, $err] = scr_http_json($url, SCR_HTTP_T);
        if (is_array($j) && isset($j['prices']) && is_array($j['prices'])) {
            $out = [];
            foreach ($j['prices'] as $p) {
                if (!isset($p['instrument'], $p['bids'][0]['price'], $p['asks'][0]['price'])) continue;
                $bid = (float)$p['bids'][0]['price'];
                $ask = (float)$p['asks'][0]['price'];
                if ($bid <= 0 || $ask <= 0) continue;
                $out[$p['instrument']] = [
                    'p' => round(($bid + $ask) / 2, 6),
                    't' => isset($p['time']) ? (int)$p['time'] : time(),
                ];
            }
            if ($out) {
                scr_put($cacheFile, json_encode([
                    'ts' => time(), 'prices' => $out,
                ]));
                return ['ok' => true, 'prices' => $out];
            }
        }
        if (!scr_maybe_switch_env($code)) break;
    }
    return ['ok' => false, 'error' => 'upstream (' . $code . ($err !== '' ? ' ' . $err : '') . ')'];
}

/* ---------------- Yahoo Finance (shares) --------------------------------- */

/** screener id → Yahoo ticker: AAPL_USD → AAPL */
function scr_yahoo_ticker(string $id): string
{
    return preg_replace('/_USD$/', '', $id);
}

/** browser-like GET, no auth → [decoded-json|null, http-code, curl-error] */
function scr_yahoo_http(string $url, int $timeout): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => $timeout,
        CURLOPT_CONNECTTIMEOUT => 4,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_ENCODING       => '',
        CURLOPT_USERAGENT      => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36',
        CURLOPT_SSL_VERIFYPEER => true,
    ]);
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err  = curl_error($ch);
    curl_close($ch);
    if (!is_string($body) || $body === '' || $code >= 400) return [null, $code, $err];
    $j = json_decode($body, true);
    return [is_array($j) ? $j : null, $code, ''];
}

/** interval + range for a (granularity, count) pair — Yahoo has no H4
 *  (hourly bars get aggregated) and caps intraday history, so oversized
 *  counts simply degrade to the largest window the interval allows */
function scr_yahoo_gran(string $gran, int $count): array
{
    switch ($gran) {
        case 'M30':  return ['30m', '1mo'];   // Yahoo caps 30m history at ~60 days
        case 'H1':
            if ($count <= 350) return ['1h', '3mo'];
            if ($count <= 700) return ['1h', '6mo'];
            return ['1h', '2y'];
        case 'H4':   // aggregated from hourly bars: need count × 4 of them
            if ($count <= 100) return ['1h', '6mo'];
            if ($count <= 250) return ['1h', '1y'];
            return ['1h', '2y'];
        default:     // D
            if ($count <= 200) return ['1d', '1y'];
            if ($count <= 500) return ['1d', '2y'];
            if ($count <= 1200) return ['1d', '5y'];
            return ['1d', 'max'];
    }
}

/** merge hourly bars into H4 bars on UTC 4-hour boundaries (00/04/08/12/16/20).
 *  The old array_chunk approach aligned buckets to the start of the fetched
 *  range and mis-aligned every bar; a trailing partial chunk also emitted a
 *  fake "closed" H4 bar. Buckets are now keyed by floor(time/14400); the
 *  last (still-forming) bucket is kept so the live row behaves like the
 *  native OANDA H4 feed. */
function scr_agg4(array $bars): array
{
    $out = [];
    $curBucket = null;
    $cur = null;
    foreach ($bars as $b) {
        $bucket = intdiv((int)$b[0], 14400);
        if ($curBucket === null || $bucket !== $curBucket) {
            if ($cur !== null) $out[] = $cur;
            $curBucket = $bucket;
            $cur = [(int)$b[0], (float)$b[1], (float)$b[2], (float)$b[3], (float)$b[4]];
        } else {
            if ((float)$b[2] > $cur[2]) $cur[2] = (float)$b[2];
            if ((float)$b[3] < $cur[3]) $cur[3] = (float)$b[3];
            $cur[4] = (float)$b[4];
        }
    }
    if ($cur !== null) $out[] = $cur;
    return $out;
}

/** candles for a share symbol from Yahoo (per-symbol cache, same model
 *  as the OANDA path — including stale-while-down) */
function scr_yahoo_candles(string $id, string $gran, int $count): array
{
    $ticker = scr_yahoo_ticker($id);
    $cacheFile = $GLOBALS['SCR_DATA'] . '/scr_y_' . md5($ticker . '|' . $gran . '|' . $count) . '.json';
    $ttl = $gran === 'D' ? SCR_TTL_D1 : SCR_TTL_H1;
    $stale = null;
    if (is_file($cacheFile)) {
        $j = json_decode((string)file_get_contents($cacheFile), true);
        if (is_array($j) && isset($j['ts'], $j['candles']) && is_array($j['candles'])) {
            if (time() - (int)$j['ts'] <= $ttl) {
                return ['ok' => true, 'candles' => $j['candles'], 'cached' => true];
            }
            $stale = $j;
        }
    }

    [$interval, $range] = scr_yahoo_gran($gran, $count);
    $code = 0; $err = '';
    foreach (SCR_Y_HOSTS as $host) {
        $url = $host . '/v8/finance/chart/' . rawurlencode($ticker)
            . '?range=' . rawurlencode($range) . '&interval=' . rawurlencode($interval)
            . '&includePrePost=false';
        [$j, $code, $err] = scr_yahoo_http($url, SCR_HTTP_T);
        $r = is_array($j) ? ($j['chart']['result'][0] ?? null) : null;
        if (!is_array($r) || !isset($r['timestamp']) || !is_array($r['timestamp'])) continue;
        $q = (isset($r['indicators']['quote'][0]) && is_array($r['indicators']['quote'][0]))
            ? $r['indicators']['quote'][0] : [];
        $o = is_array($q['open'] ?? null) ? $q['open'] : [];
        $h = is_array($q['high'] ?? null) ? $q['high'] : [];
        $l = is_array($q['low'] ?? null) ? $q['low'] : [];
        $c = is_array($q['close'] ?? null) ? $q['close'] : [];
        $bars = [];
        foreach (array_keys($r['timestamp']) as $i) {
            if (!isset($o[$i], $h[$i], $l[$i], $c[$i])) continue;
            if ($o[$i] === null || $h[$i] === null || $l[$i] === null || $c[$i] === null) continue;
            $bars[] = [(int)$r['timestamp'][$i], (float)$o[$i], (float)$h[$i], (float)$l[$i], (float)$c[$i]];
        }
        if ($gran === 'H4' && $bars) $bars = scr_agg4($bars);
        /* Yahoo serves whole ranges, OANDA exact counts — trim the tail so
         * both upstreams hand the client the same "last N bars" contract */
        if (count($bars) > $count) $bars = array_slice($bars, -$count);
        if ($bars) {
            scr_put($cacheFile, json_encode([
                'ts' => time(), 'candles' => $bars,
            ]));
            return ['ok' => true, 'candles' => $bars];
        }
    }

    if ($stale !== null && time() - (int)$stale['ts'] <= SCR_STALE) {
        return ['ok' => true, 'candles' => $stale['candles'], 'stale' => true];
    }
    return ['ok' => false, 'error' => 'yahoo (' . $code . ($err !== '' ? ' ' . $err : '') . ')'];
}

/** batched share prices from Yahoo spark — Yahoo rejects spark calls with
 *  more than ~20 symbols (HTTP 400), so big requests are split server-side */
function scr_yahoo_prices(array $ids): array
{
    sort($ids); // stable chunking → stable per-batch cache keys
    $out = []; $err = '';
    foreach (array_chunk($ids, 20) as $part) {
        $r = scr_yahoo_prices_part($part);
        if (!empty($r['ok']) && !empty($r['prices'])) $out += $r['prices'];
        elseif (isset($r['error'])) $err = (string)$r['error'];
    }
    if ($out) return ['ok' => true, 'prices' => $out];
    return ['ok' => false, 'error' => $err !== '' ? $err : 'yahoo failed'];
}

function scr_yahoo_prices_part(array $ids): array
{
    $cacheFile = $GLOBALS['SCR_DATA'] . '/scrp_y_' . md5(implode(',', $ids)) . '.json';
    $stale = null;
    if (is_file($cacheFile)) {
        $j = json_decode((string)file_get_contents($cacheFile), true);
        if (is_array($j) && isset($j['ts'], $j['prices'])) {
            if (time() - (int)$j['ts'] <= 10) {
                return ['ok' => true, 'prices' => $j['prices'], 'cached' => true];
            }
            $stale = $j;
        }
    }

    $tickers = array_map('scr_yahoo_ticker', $ids);
    $symq = implode(',', array_map('rawurlencode', $tickers));
    $code = 0; $err = '';
    foreach (SCR_Y_HOSTS as $host) {
        $url = $host . '/v8/finance/spark?symbols=' . $symq . '&range=1d&interval=5m';
        [$j, $code, $err] = scr_yahoo_http($url, SCR_HTTP_T);
        if (!is_array($j)) continue;
        $byTicker = [];
        foreach ($j as $sym => $e) {
            if (!is_array($e)) continue;
            $closes = [];
            if (isset($e['close']) && is_array($e['close'])) {
                foreach ($e['close'] as $v) { if ($v !== null) $closes[] = (float)$v; }
            }
            if (!$closes) continue;
            $byTicker[(string)($e['symbol'] ?? $sym)] = $closes[count($closes) - 1];
        }
        $out = [];
        foreach ($ids as $k => $id) {
            if (!isset($byTicker[$tickers[$k]])) continue;
            $out[$id] = ['p' => round($byTicker[$tickers[$k]], 6), 't' => time()];
        }
        if ($out) {
            scr_put($cacheFile, json_encode([
                'ts' => time(), 'prices' => $out,
            ]));
            return ['ok' => true, 'prices' => $out];
        }
    }

    if ($stale !== null && time() - (int)$stale['ts'] <= SCR_STALE) {
        return ['ok' => true, 'prices' => $stale['prices'], 'stale' => true];
    }
    return ['ok' => false, 'error' => 'yahoo (' . $code . ($err !== '' ? ' ' . $err : '') . ')'];
}

/* ---------------- dispatcher --------------------------------------------- */

$action = isset($_GET['action']) ? (string)$_GET['action'] : 'candles';
$raw    = isset($_GET['symbols']) ? (string)$_GET['symbols'] : '';
$parts  = $raw === '' ? [] : explode(',', $raw);
$syms   = [];
foreach ($parts as $p) {
    $p = strtoupper(preg_replace('/[^A-Za-z0-9_]/', '', trim($p)));
    if ($p === '' || in_array($p, $syms, true)) continue;
    if (!in_array($p, $SCR_INSTRUMENTS, true)) continue; // whitelist — silently drop
    $syms[] = $p;
}
if (!$syms) scr_fail('No valid symbols');
if (count($syms) > SCR_MAX_PRICES_SYMS) $syms = array_slice($syms, 0, SCR_MAX_PRICES_SYMS);

if ($action === 'candles') {
    if (count($syms) > SCR_MAX_CANDLES_SYMS) $syms = array_slice($syms, 0, SCR_MAX_CANDLES_SYMS);
    $granIn = strtoupper(isset($_GET['granularity']) ? (string)$_GET['granularity'] : 'H1');
    if (!isset($SCR_GRANS[$granIn])) scr_fail('Invalid granularity');
    $gran = $SCR_GRANS[$granIn];
    $count = isset($_GET['count']) ? (int)$_GET['count'] : 500;
    $count = min(max($count, 2), 2000);
}

/* route each symbol to its upstream: shares → Yahoo, everything else → OANDA */
$oandaSyms = [];
$yahooSyms = [];
foreach ($syms as $s) {
    if (in_array($s, $SCR_SHARES, true)) $yahooSyms[] = $s;
    else $oandaSyms[] = $s;
}

$creds = scr_creds();
if (!$creds && $oandaSyms) {
    scr_fail('No OANDA credentials — paste the token into htdocs/api/quote-config.php (CXQ_OANDA_TOKEN) or /chart/api/config.php', 500);
}
if ($creds) {
    $GLOBALS['SCR_KEY']  = $creds['key'];
    $GLOBALS['SCR_MODE'] = $creds['mode'];
    scr_resolve_env();
}

if ($action === 'candles') {
    $data = [];
    foreach ($oandaSyms as $s) $data[$s] = scr_candles($s, $gran, $count);
    foreach ($yahooSyms as $s) $data[$s] = scr_yahoo_candles($s, $gran, $count);
    echo json_encode(['ok' => true, 'granularity' => $gran, 'data' => $data]);
    exit;
}

if ($action === 'prices') {
    $prices = [];
    if ($oandaSyms) {
        $r = scr_prices($oandaSyms);
        if (!empty($r['ok']) && !empty($r['prices'])) $prices += $r['prices'];
    }
    if ($yahooSyms) {
        $r = scr_yahoo_prices($yahooSyms);
        if (!empty($r['ok']) && !empty($r['prices'])) $prices += $r['prices'];
    }
    if ($prices) echo json_encode(['ok' => true, 'prices' => $prices]);
    else echo json_encode(['ok' => false, 'error' => 'upstream failed']);
    exit;
}

scr_fail('Invalid action');
