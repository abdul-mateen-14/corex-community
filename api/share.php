<?php
/*
 * CoreX site — live shared charts API ("Active analyzed charts")
 * ==============================================================
 * Lets a signed-in CoreX user publish ONE live chart per asset (max 3
 * active at a time) so anyone opening the share link sees the SAME live
 * chart — real-time prices stream in the visitor's own terminal — with
 * the owner's drawings overlaid and kept in sync.
 *
 *   Share URL:  /chart/{light|dark}/{handle}-{asset}
 *     (the root .htaccess rewrites it to /{ed}/chart/index.html?share=…)
 *
 * v54.1 NOTE: the PRIMARY share backend now lives on Cloudflare —
 * corex-share.pages.dev (D1-backed Pages worker, same contract, CORS
 * enabled). share.js calls the worker directly. THIS FILE remains shipped
 * as a same-contract FALLBACK for hosts that can serve PHP; it is no
 * longer called by the terminal by default.
 *
 * v54.1 FIX: the action is now read from the QUERY STRING or the JSON
 * BODY. The v54.0 backend read only $_GET['action'] while share.js posted
 * the action inside the body — every owner POST therefore answered
 * {"ok":false,"error":"unknown action"} (the bug seen on the testing
 * domain). The Cloudflare worker carries the same fix.
 *
 * Endpoints (same-origin, JSON):
 *   GET  ?action=view&slug=…                 -> public read (no secrets)
 *   GET  ?action=list&handle=…               -> public list for a handle
 *   POST {action:"announce", handle, secret, edition, sym, tf, drawings}
 *   POST {action:"beat",     handle, secret, slug, tf?, drawings?}
 *   POST {action:"close",    handle, secret, slug}
 *
 * Bodies may be JSON sent as text/plain (skips CORS preflight) or plain
 * form/query parameters — same convention as presence.php.
 *
 * RULES (enforced server-side):
 *   - 1 share per asset per handle (the slug IS handle-asset)
 *   - max 3 active shares per handle (close one to free a slot)
 *   - shares persist until the owner closes them; the `ts` heartbeat is
 *     surfaced to viewers as an honest "last synced" (stale flag) so an
 *     owner who walked away is not presented as live.
 *
 * PRIVACY: the store contains ONLY the handle (it is in the public link
 * by design), a SHA-256 of the client-side share secret (derived from
 * the user's own cloud session — the secret itself is never sent twice:
 * it arrives once per write and is compared hashed), the instrument
 * definition, timeframe, drawings and timestamps. No IP, no UA, no
 * cookies, no email.
 *
 * ABUSE: drawings are re-serialized through a strict field whitelist
 * (never stored raw), payloads are size-capped, slugs/handles/tf are
 * regex-validated, and every store file lives in a web-denied directory.
 */

/* ------------------------------ tuning ------------------------------ */

$CX_DATA        = __DIR__ . '/data/chart-shares';
$CX_MAX_PER     = 3;                       // active shares per handle
$CX_DRAWING_MAX = 400;                     // drawing items per share
$CX_POINTS_MAX  = 24;                      // points per drawing
$CX_DRAW_BYTES  = 180000;                  // serialized drawings budget
$CX_STALE_SEC   = 300;                     // "owner away" threshold for viewers
$CX_HANDLE_RE   = '/^[a-z0-9_]{3,20}$/';
$CX_SECRET_RE   = '/^[0-9a-f]{32,64}$/';
$CX_SLUG_RE     = '/^[a-z0-9_.]{1,40}$/';  // asset part (after the first dash)
$CX_TFS = ['1s','1m','5m','15m','30m','1h','2h','4h','1d','1w'];
$CX_TYPES = ['trendline','ray','hline','vline','arrow','rect','ellipse','triangle',
             'channel','pitchfork','path','fib','text','textbox','long','short'];

/* ------------------------------ helpers ----------------------------- */

function cxj_body()
{
    $raw = file_get_contents('php://input');
    if (is_string($raw) && $raw !== '' && $raw[0] === '{') {
        $j = json_decode($raw, true);
        if (is_array($j)) return $j;
    }
    return array_merge($_GET, $_POST);
}

function cxj_dir()
{
    global $CX_DATA;
    if (!is_dir($CX_DATA)) {
        @mkdir($CX_DATA, 0755, true);
        // the store directory is created at runtime — never web-readable
        // (same lesson as the v52.8 cache-dir audit)
        $guard = $CX_DATA . '/.htaccess';
        if (!is_file($guard)) {
            @file_put_contents($guard,
                "<IfModule mod_authz_core.c>\nRequire all denied\n</IfModule>\n" .
                "<IfModule !mod_authz_core.c>\nOrder deny,allow\nDeny from all\n</IfModule>\n" .
                "<IfModule mod_rewrite.c>\nRewriteEngine On\nRewriteRule .* - [F,L]\n</IfModule>\n");
        }
        $idx = $CX_DATA . '/index.html';
        if (!is_file($idx)) @file_put_contents($idx, '');
    }
    return $CX_DATA;
}

function cxj_file($slug)
{
    return cxj_dir() . '/' . preg_replace('/[^a-z0-9_.-]/', '', (string)$slug) . '.json';
}

function cxj_clean($s, $max)
{
    $s = trim((string)$s);
    if (function_exists('mb_substr')) $s = mb_substr($s, 0, $max);
    else $s = substr($s, 0, $max);
    return strip_tags($s);
}

function cxj_num($v)
{
    return is_int($v) || is_float($v) ? (float)$v : null;
}

/** Strict instrument definition — mirrors cxSymOk in app.js. */
function cxj_sym($in)
{
    if (!is_array($in)) return null;
    $id = strtoupper(cxj_clean(isset($in['id']) ? $in['id'] : '', 16));
    if (!preg_match('/^[A-Z0-9^!=._]{2,16}$/', $id)) return null;
    $name  = cxj_clean(isset($in['name']) ? $in['name'] : '', 60);
    $group = cxj_clean(isset($in['group']) ? $in['group'] : '', 24);
    if ($name === '' || $group === '') return null;
    $src = (string)(isset($in['source']) ? $in['source'] : '');
    if (!in_array($src, ['oanda', 'binance-spot', 'binance-fut', 'yahoo'], true)) return null;
    $p = cxj_num(isset($in['precision']) ? $in['precision'] : null);
    if ($p === null || $p < 0 || $p > 8) return null;
    $out = ['id' => $id, 'name' => $name, 'group' => $group, 'source' => $src,
            'precision' => (int)$p];
    $feedField = null;
    if ($src === 'oanda') $feedField = 'oandaSymbol';
    elseif ($src === 'yahoo') $feedField = 'yahooSymbol';
    else $feedField = 'binanceSymbol';
    $feed = strtoupper(cxj_clean(isset($in[$feedField]) ? $in[$feedField] : '', 24));
    if (!preg_match('/^[A-Z0-9._^!=-]{1,24}$/', $feed)) return null;
    $out[$feedField] = $feed;
    return $out;
}

/** Strict drawing normalization — arbitrary fields never reach disk. */
function cxj_drawing($d)
{
    global $CX_POINTS_MAX;
    if (!is_array($d)) return null;
    $id = cxj_clean(isset($d['id']) ? $d['id'] : '', 24);
    if (!preg_match('/^[A-Za-z0-9_-]{1,24}$/', $id)) return null;
    $type = (string)(isset($d['type']) ? $d['type'] : '');
    if (!in_array($type, $GLOBALS['CX_TYPES'], true)) return null;
    $pts = isset($d['points']) && is_array($d['points']) ? $d['points'] : [];
    if (count($pts) < 1 || count($pts) > $CX_POINTS_MAX) return null;
    $np = [];
    foreach ($pts as $p) {
        if (!is_array($p)) return null;
        $t = cxj_num(isset($p['time']) ? $p['time'] : null);
        $pr = cxj_num(isset($p['price']) ? $p['price'] : null);
        if ($t === null || $pr === null || abs($t) > 4.0e12 || abs($pr) > 1.0e12) return null;
        $np[] = ['time' => $t, 'price' => $pr];
    }
    $out = ['id' => $id, 'type' => $type, 'points' => $np];
    if (isset($d['color'])) {
        $col = cxj_clean($d['color'], 32);
        if (preg_match('/^#[0-9a-fA-F]{3,8}$/', $col) || preg_match('/^rgba?\([0-9, .]+\)$/', $col)) {
            $out['color'] = $col;
        }
    }
    // v54.2 — multiline text (cap raised), line width/dash, shape labels
    // (labels were stripped before, so shared charts lost every shape label)
    if (isset($d['text']) && $d['text'] !== '') $out['text'] = cxj_clean($d['text'], 2000);
    $wn = isset($d['width']) ? (int)$d['width'] : 0;
    if ($wn >= 1 && $wn <= 3) $out['width'] = $wn;
    if (isset($d['dash']) && in_array($d['dash'], ['dashed', 'dotted'], true)) $out['dash'] = $d['dash'];
    if (isset($d['size']) && in_array($d['size'], ['s', 'm', 'l', 'xl'], true)) $out['size'] = $d['size'];
    if (isset($d['labelSize']) && in_array($d['labelSize'], ['s', 'm', 'l', 'xl'], true)) $out['labelSize'] = $d['labelSize'];
    if (isset($d['label']) && is_array($d['label'])) {
        $lt = cxj_clean(isset($d['label']['text']) ? $d['label']['text'] : '', 200);
        $lp = isset($d['label']['pos']) ? (string)$d['label']['pos'] : '';
        if ($lt !== '' && in_array($lp, ['tl','tc','tr','ml','mc','mr','bl','bc','br'], true)) {
            $out['label'] = ['text' => $lt, 'pos' => $lp];
        }
    }
    if (array_key_exists('target', $d) && $d['target'] !== null) {
        $tg = cxj_num($d['target']);
        if ($tg !== null && abs($tg) <= 1.0e12) $out['target'] = $tg;
    }
    if (isset($d['levels']) && is_array($d['levels']) && count($d['levels']) <= 20) {
        $lv = [];
        foreach ($d['levels'] as $l) { $n = cxj_num($l); if ($n !== null) $lv[] = $n; }
        if (count($lv) === count($d['levels'])) $out['levels'] = $lv;
    }
    return $out;
}

function cxj_drawings($raw, &$count)
{
    global $CX_DRAWING_MAX, $CX_DRAW_BYTES;
    $count = 0;
    // the client sends the drawings array pre-serialized (keeps the POST body
    // compact); accept either a JSON string or an already-decoded array
    $arr = null;
    if (is_string($raw)) {
        if (strlen($raw) > $CX_DRAW_BYTES) return null;
        $arr = json_decode($raw, true);
    } elseif (is_array($raw)) {
        $arr = $raw;
    }
    if (!is_array($arr)) return null;
    if (count($arr) > $CX_DRAWING_MAX) return null;
    $out = [];
    foreach ($arr as $d) {
        $n = cxj_drawing($d);
        if ($n === null) return null;
        $out[] = $n;
    }
    $enc = json_encode($out);
    if ($enc === false || strlen($enc) > $CX_DRAW_BYTES) return null;
    $count = count($out);
    return $out;
}

/** Load a share record. Shares persist until closed — no TTL pruning. */
function cxj_load($slug)
{
    $f = cxj_file($slug);
    if (!is_file($f)) return null;
    $fp = @fopen($f, 'r');
    if (!$fp) return null;
    @flock($fp, LOCK_SH);
    $raw = stream_get_contents($fp);
    @flock($fp, LOCK_UN);
    fclose($fp);
    $j = json_decode((string)$raw, true);
    return (is_array($j) && isset($j['slug'])) ? $j : null;
}

function cxj_save($rec)
{
    $f = cxj_file($rec['slug']);
    $fp = @fopen($f, 'c+');
    if (!$fp) return false;
    @flock($fp, LOCK_EX);
    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, json_encode($rec));
    @flock($fp, LOCK_UN);
    fclose($fp);
    @chmod($f, 0644);
    return true;
}

function cxj_secret_ok($rec, $secret)
{
    return isset($rec['secret_hash']) && is_string($rec['secret_hash'])
        && preg_match('/^[0-9a-f]{64}$/', (string)$secret)
        && hash_equals((string)$rec['secret_hash'], hash('sha256', (string)$secret));
}

function cxj_active_for($handle)
{
    $rows = [];
    foreach ((array)glob(cxj_dir() . '/' . preg_replace('/[^a-z0-9_]/', '', $handle) . '-*.json') ?: [] as $f) {
        $base = basename($f, '.json');
        $rec = cxj_load($base);
        if ($rec && isset($rec['handle']) && $rec['handle'] === $handle) $rows[] = $base;
    }
    return $rows;
}

function cxj_public_row($rec)
{
    global $CX_STALE_SEC;
    $stale = !isset($rec['ts']) || (time() - (int)$rec['ts']) > $CX_STALE_SEC;
    return ['slug' => $rec['slug'],
            'sym' => (isset($rec['sym']['id']) ? $rec['sym']['id'] : ''),
            'tf' => (isset($rec['tf']) ? $rec['tf'] : ''),
            'updated' => (int)(isset($rec['ts']) ? $rec['ts'] : 0),
            'stale' => $stale];
}

/* ------------------------------- router ------------------------------ */

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

$body   = cxj_body();
/* v54.1 fix: read the action from the QUERY STRING or the JSON BODY —
 * share.js posts the action inside the body; the v54.0 backend read only
 * $_GET['action'] and answered "unknown action" to every owner POST. */
$action = isset($_GET['action']) && $_GET['action'] !== ''
    ? (string)$_GET['action']
    : (isset($body['action']) ? (string)$body['action'] : '');

/* public read — powers the viewer page */
if ($action === 'view') {
    $slug = isset($_GET['slug']) ? strtolower(cxj_clean($_GET['slug'], 64)) : '';
    $rec = $slug !== '' ? cxj_load($slug) : null;
    if (!$rec) {
        echo json_encode(['ok' => true, 'live' => false, 'error' => 'not_found']);
        exit;
    }
    global $CX_STALE_SEC;
    $row = cxj_public_row($rec);
    echo json_encode([
        'ok'       => true,
        'live'     => true,
        'slug'     => $rec['slug'],
        'handle'   => $rec['handle'],
        'edition'  => (isset($rec['edition']) ? $rec['edition'] : ''),
        'sym'      => $rec['sym'],
        'tf'       => $rec['tf'],
        'v'        => (int)(isset($rec['gen']) ? $rec['gen'] : 0),
        'drawings' => (isset($rec['drawings']) ? $rec['drawings'] : []),
        'updated'  => $row['updated'],
        'stale'    => $row['stale'],
    ]);
    exit;
}

/* public list — the owner's manage panel (no secrets in the response) */
if ($action === 'list') {
    $handle = strtolower(cxj_clean(isset($_GET['handle']) ? $_GET['handle'] : '', 20));
    if (!preg_match($GLOBALS['CX_HANDLE_RE'], $handle)) {
        echo json_encode(['ok' => false, 'error' => 'bad handle']);
        exit;
    }
    $rows = [];
    foreach (cxj_active_for($handle) as $slug) {
        $rec = cxj_load($slug);
        if ($rec) $rows[] = cxj_public_row($rec);
    }
    usort($rows, function ($a, $b) { return $b['updated'] - $a['updated']; });
    echo json_encode(['ok' => true, 'max' => $GLOBALS['CX_MAX_PER'], 'shares' => $rows]);
    exit;
}

/* everything below mutates and needs handle + secret */
$handle = strtolower(cxj_clean(isset($body['handle']) ? $body['handle'] : '', 20));
$secret = cxj_clean(isset($body['secret']) ? $body['secret'] : '', 64);
if (!preg_match($GLOBALS['CX_HANDLE_RE'], $handle) || !preg_match($GLOBALS['CX_SECRET_RE'], $secret)) {
    http_response_code(400);
    echo json_encode(['ok' => false, 'error' => 'bad handle/secret']);
    exit;
}

if ($action === 'announce') {
    $edition = strtolower(cxj_clean(isset($body['edition']) ? $body['edition'] : '', 8));
    if ($edition !== 'light' && $edition !== 'dark') $edition = 'light';
    $sym = cxj_sym(isset($body['sym']) ? $body['sym'] : null);
    $tf  = strtolower(cxj_clean(isset($body['tf']) ? $body['tf'] : '', 4));
    if (!$sym || !in_array($tf, $GLOBALS['CX_TFS'], true)) {
        http_response_code(400);
        echo json_encode(['ok' => false, 'error' => 'bad sym/tf']);
        exit;
    }
    $drawings = cxj_drawings(isset($body['drawings']) ? $body['drawings'] : '', $cnt);
    if ($drawings === null) {
        http_response_code(400);
        echo json_encode(['ok' => false, 'error' => 'bad drawings']);
        exit;
    }
    $asset = strtolower($sym['id']);
    if (!preg_match($GLOBALS['CX_SLUG_RE'], $asset)) {
        http_response_code(400);
        echo json_encode(['ok' => false, 'error' => 'bad asset slug']);
        exit;
    }
    $slug = $handle . '-' . $asset;
    $rec = cxj_load($slug);
    if ($rec && !cxj_secret_ok($rec, $secret)) {
        // one chart per asset: the slot belongs to the same handle — a
        // valid secret for THIS handle is required to refresh it
        http_response_code(403);
        echo json_encode(['ok' => false, 'error' => 'asset slot owned by your handle — sign in with the sharing account']);
        exit;
    }
    if (!$rec) {
        $mine = cxj_active_for($handle);
        if (count($mine) >= $GLOBALS['CX_MAX_PER'] && !in_array($slug, $mine, true)) {
            http_response_code(429);
            $rows = [];
            foreach ($mine as $s2) { $r2 = cxj_load($s2); if ($r2) $rows[] = cxj_public_row($r2); }
            echo json_encode(['ok' => false, 'error' => 'limit', 'max' => $GLOBALS['CX_MAX_PER'], 'shares' => $rows]);
            exit;
        }
        $rec = ['slug' => $slug, 'handle' => $handle, 'gen' => 0];
    }
    $rec['secret_hash'] = hash('sha256', $secret);
    $rec['edition']  = $edition;
    $rec['sym']      = $sym;
    $rec['tf']       = $tf;
    $rec['drawings'] = $drawings;
    $rec['ts']       = time();
    $rec['gen']      = (int)(isset($rec['gen']) ? $rec['gen'] : 0) + 1;
    cxj_save($rec);
    echo json_encode(['ok' => true, 'slug' => $slug, 'gen' => $rec['gen'], 'max' => $GLOBALS['CX_MAX_PER']]);
    exit;
}

if ($action === 'beat') {
    $slug = strtolower(cxj_clean(isset($body['slug']) ? $body['slug'] : '', 64));
    $rec = $slug !== '' ? cxj_load($slug) : null;
    if (!$rec || $rec['handle'] !== $handle || !cxj_secret_ok($rec, $secret)) {
        http_response_code($rec ? 403 : 404);
        echo json_encode(['ok' => false, 'error' => $rec ? 'bad secret' : 'not_found']);
        exit;
    }
    $changed = false;
    if (isset($body['tf'])) {
        $tf = strtolower(cxj_clean($body['tf'], 4));
        if (in_array($tf, $GLOBALS['CX_TFS'], true) && $tf !== $rec['tf']) { $rec['tf'] = $tf; $changed = true; }
    }
    if (array_key_exists('drawings', $body) && $body['drawings'] !== '') {
        $drawings = cxj_drawings($body['drawings'], $cnt);
        if ($drawings === null) {
            http_response_code(400);
            echo json_encode(['ok' => false, 'error' => 'bad drawings']);
            exit;
        }
        if (json_encode($drawings) !== json_encode($rec['drawings'])) {
            $rec['drawings'] = $drawings;
            $changed = true;
        }
    }
    if ($changed) $rec['gen'] = (int)(isset($rec['gen']) ? $rec['gen'] : 0) + 1;
    $rec['ts'] = time();
    cxj_save($rec);
    echo json_encode(['ok' => true, 'gen' => (int)$rec['gen']]);
    exit;
}

if ($action === 'close') {
    $slug = strtolower(cxj_clean(isset($body['slug']) ? $body['slug'] : '', 64));
    $rec = $slug !== '' ? cxj_load($slug) : null;
    if (!$rec || $rec['handle'] !== $handle || !cxj_secret_ok($rec, $secret)) {
        http_response_code($rec ? 403 : 404);
        echo json_encode(['ok' => false, 'error' => $rec ? 'bad secret' : 'not_found']);
        exit;
    }
    @unlink(cxj_file($slug));
    echo json_encode(['ok' => true, 'closed' => $slug]);
    exit;
}

http_response_code(400);
echo json_encode(['ok' => false, 'error' => 'unknown action']);
