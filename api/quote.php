<?php
/**
 * CoreX site — same-origin live market quotes (homepage hero + "Live Markets" slideshow)
 * --------------------------------------------------------------------------------------
 * The visitor's browser talks ONLY to this endpoint (keeps the site's
 * zero-third-party-request privacy promise). Server-side this file fans out to:
 *
 *   1. OANDA  (primary for XAU/XAG + FX majors)
 *      Token source: api/quote-config.php (CXQ_OANDA_TOKEN / CXQ_OANDA_ENV).
 *      If that file is empty/absent, the terminal's own /chart/api/config.php
 *      (OANDA_API_KEY / OANDA_ENV) is reused — paste the token once, in either file.
 *      One batched /v3/prices call per refresh for all six instruments; if that
 *      endpoint is unavailable on the host, the feed falls back to the same
 *      per-instrument candle calls the terminal's api/oanda.php uses (proven
 *      shape), then adds one M15 candle call for the gold hero chart.
 *      Practice/live detection mirrors the terminal's api/oanda.php and is
 *      remembered in api/data/quote-env.json (the chart's own env hint is
 *      read-only consulted first).
 *   2. Binance public data mirror (crypto spot tickers + PAXG/USDT as a
 *      spot-gold fallback series).
 *   3. Yahoo Finance spark endpoint — ONE call for every remaining symbol and
 *      for 1-day series (sparklines) + previous close (change % reference).
 *
 * Everything is cached in api/data/quote-cache.json (web-denied directory,
 * same protection as the presence store): fresh for CX_TTL seconds for ALL
 * visitors, stale-while-down up to CX_STALE. Fixed symbol whitelist — no
 * user input, nothing proxied on demand.
 *
 * Response: { ok, ts, age, srcs:{oanda,binance,yahoo},
 *             q:{ ID:{p, pc, src, ds} },            // price, change%, source
 *             s:{ ID:[close, ...] } }               // series for sparklines
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const CX_TTL    = 30;    // payload considered fresh for this many seconds
const CX_STALE  = 3600;  // on total upstream failure serve stale up to 1 h
const CX_HTTP_T = 8;     // per-upstream timeout

$CX_CACHE = __DIR__ . '/data/quote-cache.json';
$CX_LOCK  = __DIR__ . '/data/quote-cache.lock';
$CX_ENVF  = __DIR__ . '/data/quote-env.json';

/* dedicated configuration for the landing-page quotes — see quote-config.php.
 * Defines CXQ_OANDA_TOKEN / CXQ_OANDA_ENV; both optional (terminal config is
 * consulted as a fallback inside cx_oanda_creds()). */
if (is_file(__DIR__ . '/quote-config.php')) require_once __DIR__ . '/quote-config.php';

/* client id => OANDA instrument (fx + metals; the homepage's primary feed) */
$CX_OANDA = [
    'XAUUSD' => 'XAU_USD',
    'XAGUSD' => 'XAG_USD',
    'EURUSD' => 'EUR_USD',
    'GBPUSD' => 'GBP_USD',
    'USDJPY' => 'USD_JPY',
    'AUDUSD' => 'AUD_USD',
];

/* client id => Binance spot symbol (crypto; plus PAXG as gold fallback) */
$CX_BINANCE = [
    'BTCUSD' => 'BTCUSDT',
    'ETHUSD' => 'ETHUSDT',
    'SOLUSD' => 'SOLUSDT',
    'XRPUSD' => 'XRPUSDT',
    'XAUUSD' => 'PAXGUSDT', // fallback price + 1m series for the hero chart
];

/* client id => Yahoo symbol: 1-day series (sparklines), previous close and
 * fallback pricing for everything not covered by OANDA/Binance above */
$CX_YAHOO = [
    'XAUUSD' => 'GC=F',     'XAGUSD' => 'SI=F',     'WTI' => 'CL=F',    'NATGAS' => 'NG=F',
    'EURUSD' => 'EURUSD=X', 'GBPUSD' => 'GBPUSD=X', 'USDJPY' => 'USDJPY=X', 'AUDUSD' => 'AUDUSD=X',
    'BTCUSD' => 'BTC-USD',  'ETHUSD' => 'ETH-USD',  'SOLUSD' => 'SOL-USD',  'XRPUSD' => 'XRP-USD',
    'SPX' => '^GSPC', 'NDX' => '^NDX', 'DJI' => '^DJI', 'DAX' => '^GDAXI',
    'AAPL' => 'AAPL', 'NVDA' => 'NVDA', 'TSLA' => 'TSLA', 'MSFT' => 'MSFT',
];

function cx_out(array $payload): void {
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function cx_cache_read(string $file): ?array {
    if (!is_file($file)) return null;
    $raw = @file_get_contents($file);
    if ($raw === false || $raw === '') return null;
    $j = json_decode($raw, true);
    return is_array($j) ? $j : null;
}

function cx_cache_write(string $file, array $payload): void {
    $tmp = $file . '.tmp.' . getmypid();
    if (@file_put_contents($tmp, json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)) !== false) {
        @rename($tmp, $file);
    }
}

/** GET $url → [body|null, httpCode, errString] */
function cx_http(string $url, array $headers = [], int $timeout = CX_HTTP_T): array {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_TIMEOUT        => $timeout,
        CURLOPT_CONNECTTIMEOUT => 4,
        CURLOPT_ENCODING       => '',
        CURLOPT_USERAGENT      => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36',
        CURLOPT_SSL_VERIFYPEER => true,
    ]);
    if ($headers) curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    $body = curl_exec($ch);
    $err  = curl_error($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    if (!is_string($body) || $body === '' || $code !== 200) return [null, $code, $err];
    return [$body, $code, ''];
}

/* ============================ OANDA ====================================== */

function cx_oanda_env(array $envCandidates): ?string {
    global $CX_ENVF;
    /* hint 1: the terminal's own detection result (read-only) */
    foreach ($envCandidates as $dir) {
        $f = rtrim($dir, '/') . '/oanda_env.json';
        if (is_file($f)) {
            $b = json_decode((string)@file_get_contents($f), true);
            if (is_array($b) && !empty($b['env']) && (time() - (int)($b['ts'] ?? 0)) < 86400) {
                return (string)$b['env'];
            }
        }
    }
    /* hint 2: our own memory */
    if (is_file($CX_ENVF)) {
        $b = json_decode((string)@file_get_contents($CX_ENVF), true);
        if (is_array($b) && !empty($b['env']) && (time() - (int)($b['ts'] ?? 0)) < 86400) {
            return (string)$b['env'];
        }
    }
    return null; // caller probes practice → live
}

function cx_oanda_remember(string $env): void {
    global $CX_ENVF;
    @file_put_contents($CX_ENVF, json_encode(['ts' => time(), 'env' => $env]));
}

/**
 * Resolve OANDA credentials for the quote feed.
 * Priority: api/quote-config.php (CXQ_*) → the terminal's /chart/api/config.php.
 * Returns [token|null, envSetting] where envSetting is practice|live|auto.
 */
function cx_oanda_creds(): array {
    $token = null; $env = 'auto';
    if (defined('CXQ_OANDA_TOKEN')) {
        $t = trim((string)constant('CXQ_OANDA_TOKEN'));
        if ($t !== '' && stripos($t, 'PASTE_YOUR') !== 0) $token = $t;
    }
    if (defined('CXQ_OANDA_ENV')) {
        $e = strtolower(trim((string)constant('CXQ_OANDA_ENV')));
        if ($e === 'practice' || $e === 'live' || $e === 'auto') $env = $e;
    }
    if ($token !== null && $env !== 'auto') return [$token, $env]; // fully explicit
    /* fall back to the terminal's own config (sits beside this api/ folder) */
    $cfgFile = __DIR__ . '/../chart/api/config.php';
    if (is_file($cfgFile)) {
        $include = function () use ($cfgFile) { require $cfgFile; };
        $include();
        if ($token === null && defined('OANDA_API_KEY')) {
            $t = trim((string)constant('OANDA_API_KEY'));
            if ($t !== '' && stripos($t, 'PASTE_YOUR') !== 0) $token = $t;
        }
        if ($env === 'auto' && defined('OANDA_ENV')) {
            $e = strtolower(trim((string)constant('OANDA_ENV')));
            if ($e === 'practice' || $e === 'live') $env = $e;
        }
    }
    return [$token, $env];
}

/** one batched pricing call → [instrument => mid] (empty on any failure) */
function cx_oanda_prices(string $host, string $token, string $instruments): array {
    [$body, , ] = cx_http($host . '/v3/prices?instruments=' . rawurlencode($instruments), [
        'Authorization: Bearer ' . $token,
        'Accept: application/json',
    ]);
    if ($body === null) return [];
    $j = json_decode($body, true);
    if (!is_array($j) || !isset($j['prices']) || !is_array($j['prices'])) return [];
    $prices = [];
    foreach ($j['prices'] as $p) {
        if (!isset($p['instrument'], $p['bid'], $p['ask'])) continue;
        if (isset($p['status']) && $p['status'] !== 'tradeable') continue;
        $prices[(string)$p['instrument']] = ((float)$p['bid'] + (float)$p['ask']) / 2.0;
    }
    return $prices;
}

/**
 * Fallback quoting: one M15 candle per instrument — the exact call shape the
 * terminal's api/oanda.php uses (proven to work on restrictive hosts where
 * /v3/prices may be unavailable). Last mid close = current quote.
 */
function cx_oanda_quote_candles(string $host, string $token, array $map): array {
    $prices = [];
    foreach ($map as $inst) {
        [$cb, , ] = cx_http($host . '/v3/instruments/' . rawurlencode($inst)
            . '/candles?granularity=M15&price=M&count=1', [
            'Authorization: Bearer ' . $token,
            'Accept: application/json',
            'Accept-Datetime-Format: RFC3339',
        ], 6);
        if ($cb === null) continue;
        $c = json_decode($cb, true);
        if (!is_array($c) || !isset($c['candles']) || !is_array($c['candles'])) continue;
        $last = end($c['candles']);
        if (!is_array($last) || !isset($last['mid']['c'])) continue;
        $prices[(string)$inst] = (float)$last['mid']['c'];
    }
    return $prices;
}

/**
 * Batched OANDA pricing for all mapped instruments + M15 mid candles for gold.
 * Returns ['prices'=>[inst=>mid], 'xau'=>[closes], 'env'=>string] or null.
 */
function cx_oanda(array $map, array $envCandidates): ?array {
    [$token, $envCfg] = cx_oanda_creds();
    if ($token === null) return null; // not configured — silently fall back to Yahoo

    $testHost = (string)getenv('CX_OANDA_TEST_HOST');
    $hosts = [];
    if ($testHost !== '' && (strpos($testHost, 'http://127.0.0.1') === 0 || strpos($testHost, 'http://localhost') === 0)) {
        $hosts[] = $testHost; // local testing hook only
    } else {
        if ($envCfg !== 'auto') {
            $order = [$envCfg];
        } else {
            $detected = cx_oanda_env($envCandidates);
            $order = $detected ? [$detected] : ['practice', 'live'];
        }
        $hosts = array_map(function ($e) {
            return $e === 'live' ? 'https://api-fxtrade.oanda.com' : 'https://api-fxpractice.oanda.com';
        }, $order);
    }

    $instruments = implode(',', array_values($map));
    foreach ($hosts as $host) {
        /* 1) one batched pricing call for all instruments … */
        $prices = cx_oanda_prices($host, $token, $instruments);
        /* 2) … or the terminal-proven per-instrument candle quotes */
        if (!$prices) $prices = cx_oanda_quote_candles($host, $token, $map);
        if (!$prices) continue;
        if (count($hosts) > 1) cx_oanda_remember(strpos($host, 'fxtrade') !== false ? 'live' : 'practice');

        /* 3) gold M15 mid closes for the hero chart (24 h of context) */
        $xau = [];
        [$cb, , ] = cx_http($host . '/v3/instruments/' . rawurlencode($map['XAUUSD'])
            . '/candles?granularity=M15&price=M&count=96', [
            'Authorization: Bearer ' . $token,
            'Accept: application/json',
            'Accept-Datetime-Format: RFC3339',
        ]);
        if ($cb !== null) {
            $c = json_decode($cb, true);
            if (is_array($c) && isset($c['candles']) && is_array($c['candles'])) {
                foreach ($c['candles'] as $k) {
                    if (empty($k['complete']) || !isset($k['mid']['c'])) continue;
                    $xau[] = (float)$k['mid']['c'];
                }
            }
        }
        return ['prices' => $prices, 'xau' => $xau, 'env' => $host];
    }
    return null;
}

/* ============================ Binance ==================================== */

function cx_binance(array $map): array {
    $hosts = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api-gcp.binance.com'];
    $syms = array_values($map);
    $param = rawurlencode((string)json_encode($syms));
    $tick = null; $host = '';
    foreach ($hosts as $h) {
        [$body, , ] = cx_http($h . '/api/v3/ticker/24hr?symbols=' . $param, [], 6);
        if ($body === null) continue;
        $j = json_decode($body, true);
        if (!is_array($j)) continue;
        $tick = []; $host = $h;
        foreach ($j as $t) {
            if (!isset($t['symbol'], $t['lastPrice'])) continue;
            $tick[(string)$t['symbol']] = [
                'p' => (float)$t['lastPrice'],
                'pc' => isset($t['priceChangePercent']) ? (float)$t['priceChangePercent'] : null,
            ];
        }
        if ($tick) break;
        $tick = null;
    }
    /* PAXG 1m closes → fallback series for the gold hero chart */
    $xau = [];
    if ($host !== '') {
        [$kb, , ] = cx_http($host . '/api/v3/klines?symbol=' . $map['XAUUSD'] . '&interval=1m&limit=96', [], 6);
        if ($kb !== null) {
            $k = json_decode($kb, true);
            if (is_array($k)) {
                foreach ($k as $row) { if (isset($row[4])) $xau[] = (float)$row[4]; }
            }
        }
    }
    return ['tick' => $tick ?: [], 'xau' => $xau];
}

/* ============================ Yahoo ====================================== */

function cx_yahoo(array $map): array {
    $symbols = implode(',', array_map('rawurlencode', array_values(array_unique($map))));
    foreach (['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'] as $host) {
        [$body, , ] = cx_http($host . '/v8/finance/spark?symbols=' . $symbols . '&range=1d&interval=5m', [], 8);
        if ($body === null) continue;
        $j = json_decode($body, true);
        if (!is_array($j)) continue;
        $out = [];
        /* spark is keyed by the yahoo symbol; invert our map to find it */
        foreach ($map as $cid => $ysym) {
            if (!isset($j[$ysym]) || !is_array($j[$ysym])) continue;
            $e = $j[$ysym];
            $closes = [];
            if (isset($e['close']) && is_array($e['close'])) {
                foreach ($e['close'] as $v) { if ($v !== null) $closes[] = (float)$v; }
            }
            if (!$closes) continue;
            $out[$cid] = [
                'p'    => $closes[count($closes) - 1],
                'prev' => isset($e['previousClose']) ? (float)$e['previousClose']
                        : (isset($e['chartPreviousClose']) ? (float)$e['chartPreviousClose'] : null),
                's'    => count($closes) > 90 ? array_values(array_slice($closes, -90)) : $closes,
            ];
        }
        if ($out) return $out;
    }
    return [];
}

/* ============================ build ====================================== */

function cx_build(array $oandaMap, array $binanceMap, array $yahooMap, array $envCandidates): array {
    $q = []; $s = []; $srcs = ['oanda' => false, 'binance' => false, 'yahoo' => false];
    $o = cx_oanda($oandaMap, $envCandidates);
    if ($o) {
        $srcs['oanda'] = true;
        foreach ($oandaMap as $cid => $inst) {
            if (isset($o['prices'][$inst])) {
                $q[$cid] = ['p' => $o['prices'][$inst], 'pc' => null, 'src' => 'oanda', 'ds' => 'OANDA · ' . $inst];
            }
        }
        if ($o['xau'] && count($o['xau']) > 5) $s['XAUUSD'] = array_values(array_slice($o['xau'], -96));
    }

    $b = cx_binance($binanceMap);
    if ($b['tick']) $srcs['binance'] = true;
    foreach ($binanceMap as $cid => $sym) {
        if (isset($q[$cid]) || !isset($b['tick'][$sym])) continue;
        $t = $b['tick'][$sym];
        $q[$cid] = ['p' => $t['p'], 'pc' => $t['pc'], 'src' => 'binance', 'ds' => 'BINANCE · ' . $sym];
    }
    if (empty($s['XAUUSD']) && $b['xau'] && count($b['xau']) > 5) {
        $s['XAUUSD'] = array_values(array_slice($b['xau'], -96));
    }

    $y = cx_yahoo($yahooMap);
    if ($y) $srcs['yahoo'] = true;
    foreach ($yahooMap as $cid => $ysym) {
        if (!isset($y[$cid])) continue;
        $e = $y[$cid];
        if (isset($s[$cid]) === false && $e['s']) $s[$cid] = $e['s'];
        /* change % reference: prefer the quote's own source (Binance sends it),
         * else compute against Yahoo's previous close (works for OANDA mids) */
        if (isset($q[$cid])) {
            if ($q[$cid]['pc'] === null && $e['prev']) {
                $q[$cid]['pc'] = round(($q[$cid]['p'] - $e['prev']) / $e['prev'] * 100.0, 2);
            }
        } else {
            $pc = $e['prev'] ? round(($e['p'] - $e['prev']) / $e['prev'] * 100.0, 2) : null;
            $q[$cid] = ['p' => $e['p'], 'pc' => $pc, 'src' => 'yahoo', 'ds' => 'YAHOO · ' . $ysym];
        }
    }

    /* clean series: round + cap length */
    $s2 = [];
    foreach ($s as $cid => $arr) {
        $arr = array_slice($arr, -96);
        $s2[$cid] = array_map(function ($v) { return round((float)$v, 6); }, $arr);
    }

    return ['ok' => (bool)$q, 'ts' => time(), 'age' => 0, 'srcs' => $srcs, 'q' => $q, 's' => $s2];
}

/* ============================ serve ====================================== */

$age = null;
if (is_file($CX_CACHE)) {
    $age = time() - (int)filemtime($CX_CACHE);
}
if ($age !== null && $age < CX_TTL) {
    $cached = cx_cache_read($CX_CACHE);
    if ($cached) { $cached['age'] = $age; cx_out($cached); }
}

$lock = @fopen($CX_LOCK, 'c');
$haveLock = $lock ? @flock($lock, LOCK_EX | LOCK_NB) : false;

if ($haveLock) {
    $re = is_file($CX_CACHE) ? time() - (int)filemtime($CX_CACHE) : null; // re-check inside lock
    if ($re !== null && $re < CX_TTL) {
        $cached = cx_cache_read($CX_CACHE);
        if ($cached) { $cached['age'] = $re; if ($lock) @flock($lock, LOCK_UN); cx_out($cached); }
    }
    $envCandidates = [
        __DIR__ . '/../chart/api/cache',
        sys_get_temp_dir() . '/corex-cache',
    ];
    $fresh = cx_build($CX_OANDA, $CX_BINANCE, $CX_YAHOO, $envCandidates);
    if ($fresh['ok']) {
        cx_cache_write($CX_CACHE, $fresh);
        if ($lock) @flock($lock, LOCK_UN);
        cx_out($fresh);
    }
    /* upstreams failed → stale-while-down */
    $stale = cx_cache_read($CX_CACHE);
    if ($lock) @flock($lock, LOCK_UN);
    if ($stale && (time() - (int)filemtime($CX_CACHE)) < CX_STALE) {
        $stale['age'] = time() - (int)filemtime($CX_CACHE);
        $stale['stale'] = true;
        cx_out($stale);
    }
    cx_out($fresh); // ok:false shape
} else {
    /* another request is already refreshing — wait briefly, then serve cache */
    $t0 = microtime(true);
    while (microtime(true) - $t0 < 3.0) {
        usleep(250000);
        if (is_file($CX_CACHE) && (time() - (int)filemtime($CX_CACHE)) < CX_TTL) {
            $c = cx_cache_read($CX_CACHE);
            if ($c) { $c['age'] = time() - (int)filemtime($CX_CACHE); cx_out($c); }
        }
    }
    $c = cx_cache_read($CX_CACHE);
    if ($c) { $c['age'] = is_file($CX_CACHE) ? time() - (int)filemtime($CX_CACHE) : 0; cx_out($c); }
    $envCandidates = [__DIR__ . '/../chart/api/cache', sys_get_temp_dir() . '/corex-cache'];
    cx_out(cx_build($CX_OANDA, $CX_BINANCE, $CX_YAHOO, $envCandidates)); // last resort, no lock
}
