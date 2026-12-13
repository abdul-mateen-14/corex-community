<?php
/**
 * CoreX Terminal — MT5 trade bridge
 * ---------------------------------
 * JSON API used by BOTH sides of the trading feature:
 *  - the browser trading panel (js/trade.js)  → status / order
 *  - the MetaTrader 5 Expert Advisor (api/trade/mt5-bridge-ea.mq5)
 *    which runs inside the user's MT5 terminal and polls this endpoint
 *    every few seconds → poll / report
 *
 * How it works: each MT5 account connected through the panel has a random
 * Access Key. The EA is configured with the account ID + key. On every poll
 * the EA posts an account snapshot (balance, equity, open positions) and
 * receives the next queued order (or nothing). It executes it with OrderSend
 * and reports the result back. The panel reads status + results here.
 *
 * State lives in one JSON file per account under data/ (blocked from the
 * web by data/.htaccess). No database required.
 *
 * v1.2: status on a not-yet-registered account answers 200 + waiting:true
 *       so the panel shows "Waiting for EA" without 404 noise in the console.
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Content-Type-Options: nosniff');

define('DATA_DIR', __DIR__ . '/data');
define('MAX_QUEUE', 10);
define('MAX_RESULTS', 20);
define('ONLINE_SECS', 20);

function out($arr, $code = 200) {
    http_response_code($code);
    echo json_encode($arr, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}
function fail($msg, $code = 400) { out(array('ok' => false, 'error' => $msg), $code); }

/** request body: JSON (POST) or query string (GET) */
function req_body() {
    $raw = file_get_contents('php://input');
    if (is_string($raw) && $raw !== '') {
        $j = json_decode($raw, true);
        if (is_array($j)) return $j;
    }
    return $_GET;
}

function valid_id($id) {
    return is_string($id) && preg_match('/^[a-z0-9][a-z0-9-]{2,40}$/', $id);
}

function acct_file($id) { return DATA_DIR . '/' . $id . '.json'; }

function load_acct($id) {
    $f = acct_file($id);
    if (!is_file($f)) return null;
    $j = json_decode((string)file_get_contents($f), true);
    return is_array($j) ? $j : null;
}

function save_acct($id, $acct) {
    if (!is_dir(DATA_DIR)) { @mkdir(DATA_DIR, 0775, true); }
    // atomic write (tmp + rename) so a concurrent reader can never catch a
    // half-written file — a torn read used to reset the account (queue and
    // results wiped, EA forced to re-register)
    $tmp = acct_file($id) . '.' . getmypid() . '.tmp';
    if (@file_put_contents($tmp, json_encode($acct, JSON_UNESCAPED_SLASHES), LOCK_EX) === false) {
        @unlink($tmp);
        // fall back to the old in-place write rather than losing the update
        file_put_contents(acct_file($id), json_encode($acct, JSON_UNESCAPED_SLASHES), LOCK_EX);
        return;
    }
    @rename($tmp, acct_file($id));
}

/* -------------------------------------------------------------------------
 * input
 * ---------------------------------------------------------------------- */
$action = isset($_GET['action']) ? $_GET['action'] : '';
$in = req_body();
if ($action === '' && isset($in['action'])) $action = (string)$in['action'];
$action = strtolower(trim($action));

/* ping — lets the panel verify the bridge is deployed and reachable */
if ($action === 'ping') {
    out(array('ok' => true, 'bridge' => 'CoreX MT5 bridge', 'version' => 1));
}

$id  = isset($in['id']) ? $in['id'] : '';
$key = isset($in['key']) ? $in['key'] : '';

if (!valid_id($id)) fail('bad account id');
if (!is_string($key) || strlen($key) < 16 || strlen($key) > 128) fail('bad key');

/* v52.5 — serialize each account's read-modify-write. The EA poll and the
 * panel's order/close/report used to interleave between load_acct() and
 * save_acct(); save_acct is atomic per write, but last-rename-wins still
 * silently dropped a just-queued order or an execution result. One
 * exclusive lock file per account is held for the rest of the request
 * (released automatically at script exit, including out()/fail() exits).
 * $id is already regex-validated, so the lock name is traversal-safe. */
if (!is_dir(DATA_DIR)) { @mkdir(DATA_DIR, 0775, true); }
$lockFh = @fopen(DATA_DIR . '/' . $id . '.lk', 'c');
if ($lockFh) { @flock($lockFh, LOCK_EX); }

$acct = load_acct($id);
if ($acct === null) {
    // The EA has not registered this account yet. The panel polls status
    // every few seconds while it waits, so answer 200 with an empty
    // snapshot (the UI shows "Waiting for EA") instead of a 404 that
    // spams the browser console on every refresh.
    if ($action === 'status') {
        out(array(
            'ok' => true,
            'id' => $id,
            'waiting' => true,
            'online' => false,
            'last_seen_ago' => null,
            'balance' => null,
            'equity' => null,
            'broker' => '',
            'login' => '',
            'positions' => array(),
            'flags' => null,
            'results' => array(),
            'queued' => 0,
        ));
    }
    // first contact from the EA registers the account with the given key
    if ($action !== 'poll') fail('unknown account — attach the EA once so it can register', 404);
    /* v52.5 — bound the mailbox key-space: registration is implicit on the
     * first EA poll, so cap how many mailboxes may exist to keep an
     * abusive client from minting unbounded data/<id>.json files. */
    $existing = glob(DATA_DIR . '/*.json');
    if ($existing !== false && count($existing) >= 500) {
        fail('bridge at capacity — remove unused accounts or try again later', 503);
    }
    $acct = array(
        'key' => $key,
        'created' => time(),
        'last_seen' => 0,
        'meta' => array('balance' => null, 'equity' => null, 'broker' => '', 'login' => '', 'positions' => array()),
        'queue' => array(),
        'results' => array(),
    );
} else {
    if (!isset($acct['key']) || !hash_equals((string)$acct['key'], $key)) fail('key mismatch', 403);
}

/* -------------------------------------------------------------------------
 * actions
 * ---------------------------------------------------------------------- */
switch ($action) {

    case 'poll': // EA: post snapshot, receive next queued order (flat fields)
        $acct['last_seen'] = time();
        $acct['meta'] = array(
            'balance' => isset($in['balance']) && is_numeric($in['balance']) ? (float)$in['balance'] : null,
            'equity' => isset($in['equity']) && is_numeric($in['equity']) ? (float)$in['equity'] : null,
            'broker' => isset($in['broker']) ? substr(strip_tags((string)$in['broker']), 0, 80) : '',
            'login' => isset($in['login']) ? substr(strip_tags((string)$in['login']), 0, 40) : '',
            'positions' => array(),
        );
        if (isset($in['positions']) && is_array($in['positions'])) {
            $pos = array();
            foreach (array_slice($in['positions'], 0, 50) as $p) {
                if (!is_array($p)) continue;
                $pos[] = array(
                    'ticket' => isset($p['ticket']) ? (string)$p['ticket'] : '',
                    'symbol' => isset($p['symbol']) ? (string)$p['symbol'] : '',
                    'type' => (isset($p['type']) && $p['type'] === 'buy') ? 'buy' : 'sell',
                    'vol' => isset($p['vol']) && is_numeric($p['vol']) ? (float)$p['vol'] : 0,
                    'open' => isset($p['open']) && is_numeric($p['open']) ? (float)$p['open'] : 0,
                    // v1.13: SL/TP prices so the chart can draw the lines
                    'sl' => isset($p['sl']) && is_numeric($p['sl']) ? (float)$p['sl'] : 0,
                    'tp' => isset($p['tp']) && is_numeric($p['tp']) ? (float)$p['tp'] : 0,
                    'profit' => isset($p['profit']) && is_numeric($p['profit']) ? (float)$p['profit'] : 0,
                );
            }
            $acct['meta']['positions'] = $pos;
        }
        // trading-permission flags reported by EA v1.12+ (1 = allowed, 0 = blocked)
        $flags = array('mode' => -1, 'acct' => -1, 'expert' => -1, 'term' => -1, 'mql' => -1);
        if (isset($in['flags']) && is_array($in['flags'])) {
            foreach ($flags as $fk => $fv) {
                if (isset($in['flags'][$fk]) && is_numeric($in['flags'][$fk])) $flags[$fk] = (int)$in['flags'][$fk];
            }
        }
        $acct['meta']['flags'] = $flags;
        $cmd = array_shift($acct['queue']);
        save_acct($id, $acct);
        if (!is_array($cmd)) out(array('ok' => true, 'side' => null));
        out(array_merge(array('ok' => true), $cmd));
        break;

    case 'report': // EA: execution result for a queued order
        $res = array(
            'ref' => isset($in['ref']) ? substr(strip_tags((string)$in['ref']), 0, 40) : '',
            'ok' => !empty($in['ok']),
            'ticket' => isset($in['ticket']) && is_numeric($in['ticket']) ? (string)$in['ticket'] : '',
            'price' => isset($in['price']) && is_numeric($in['price']) ? (float)$in['price'] : null,
            // v1.13: realized P/L of a closed position (close reports)
            'profit' => isset($in['profit']) && is_numeric($in['profit']) ? (float)$in['profit'] : null,
            'error' => isset($in['error']) ? substr(strip_tags((string)$in['error']), 0, 200) : '',
            'ts' => time(),
        );
        array_unshift($acct['results'], $res);
        if (count($acct['results']) > MAX_RESULTS) $acct['results'] = array_slice($acct['results'], 0, MAX_RESULTS);
        save_acct($id, $acct);
        out(array('ok' => true));
        break;

    case 'order': // panel: queue a market order for the EA
        $side = isset($in['side']) ? strtolower((string)$in['side']) : '';
        // symbol case is preserved: MT5 broker symbols are case-sensitive
        // (Exness "EURUSDm"), and the EA resolves them verbatim
        $symbol = isset($in['symbol']) ? trim((string)$in['symbol']) : '';
        $lots = isset($in['lots']) ? $in['lots'] : 0;
        $sl = isset($in['sl']) && is_numeric($in['sl']) ? (float)$in['sl'] : 0;
        $tp = isset($in['tp']) && is_numeric($in['tp']) ? (float)$in['tp'] : 0;
        if ($side !== 'buy' && $side !== 'sell') fail('side must be buy or sell');
        if (!preg_match('/^[A-Za-z0-9.#_^]{2,24}$/', $symbol)) fail('bad symbol');
        if (!is_numeric($lots) || (float)$lots <= 0 || (float)$lots > 100000) fail('bad lots');
        if ($sl < 0 || $tp < 0) fail('bad sl/tp price');
        if (count($acct['queue']) >= MAX_QUEUE) fail('queue full — waiting for the terminal to catch up', 429);
        $ref = 't' . base_convert((string)time(), 10, 36) . substr(bin2hex(random_bytes(2)), 0, 4);
        $acct['queue'][] = array(
            'ref' => $ref,
            'side' => $side,
            'symbol' => $symbol,
            'lots' => round((float)$lots, 8),
            'sl' => $sl > 0 ? round($sl, 8) : 0,
            'tp' => $tp > 0 ? round($tp, 8) : 0,
            'ts' => time(),
        );
        save_acct($id, $acct);
        out(array('ok' => true, 'queued' => true, 'ref' => $ref, 'position' => count($acct['queue'])));
        break;

    case 'close': // panel: queue a position close (by ticket) for the EA
        $ticket = isset($in['ticket']) ? $in['ticket'] : '';
        if (!is_numeric($ticket) || (float)$ticket <= 0) fail('bad ticket');
        if (count($acct['queue']) >= MAX_QUEUE) fail('queue full — waiting for the terminal to catch up', 429);
        $ref = 'c' . base_convert((string)time(), 10, 36) . substr(bin2hex(random_bytes(2)), 0, 4);
        $acct['queue'][] = array(
            'type' => 'close',
            'ref' => $ref,
            'ticket' => (string)$ticket,
            'ts' => time(),
        );
        save_acct($id, $acct);
        out(array('ok' => true, 'queued' => true, 'ref' => $ref, 'position' => count($acct['queue'])));
        break;

    case 'status': // panel: account snapshot
        $ago = max(0, time() - (int)$acct['last_seen']);
        out(array(
            'ok' => true,
            'id' => $id,
            'online' => $acct['last_seen'] > 0 && $ago <= ONLINE_SECS,
            'last_seen_ago' => $ago,
            'balance' => isset($acct['meta']['balance']) ? $acct['meta']['balance'] : null,
            'equity' => isset($acct['meta']['equity']) ? $acct['meta']['equity'] : null,
            'broker' => isset($acct['meta']['broker']) ? $acct['meta']['broker'] : '',
            'login' => isset($acct['meta']['login']) ? $acct['meta']['login'] : '',
            'positions' => isset($acct['meta']['positions']) ? $acct['meta']['positions'] : array(),
            'flags' => isset($acct['meta']['flags']) ? $acct['meta']['flags'] : null,
            'results' => isset($acct['results']) ? array_slice($acct['results'], 0, 5) : array(),
            'queued' => count($acct['queue']),
        ));
        break;

    default:
        fail('unknown action');
}
