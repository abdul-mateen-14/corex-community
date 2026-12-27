<?php
/**
 * Corex Markets — shared helpers (PDO connection, config, JSON output).
 *
 * config.php (written by install/index.php) must return:
 *   array(
 *     "db_host"  => "localhost",       // InfinityFree: sqlXXX.infinityfree.com style host shown in MySQL Databases
 *     "db_port"  => 3306,
 *     "db_name"  => "epiz_XXXX_corex",
 *     "db_user"  => "epiz_XXXX",
 *     "db_pass"  => "…",
 *     "token"    => "random-ingest-token",
 *     "cron_key" => "random-cron-key",
 *   )
 */

if (!defined("COREX_INIT")) {
    $cfgFile = dirname(__DIR__) . "/config.php";
    if (!is_file($cfgFile)) {
        json_out(array("ok" => false, "reason" => "not-installed"), 200);
    }
    $GLOBALS["COREX_CONFIG"] = require $cfgFile;
    define("COREX_INIT", 1);
}

function corex_cfg() { return $GLOBALS["COREX_CONFIG"]; }

function corex_db() {
    static $pdo = null;
    if ($pdo !== null) return $pdo;
    $c = corex_cfg();
    try {
        $pdo = new PDO(
            "mysql:host={$c["db_host"]};port={$c["db_port"]};dbname={$c["db_name"]};charset=utf8mb4",
            $c["db_user"],
            $c["db_pass"],
            array(
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_TIMEOUT => 8,
            )
        );
    } catch (Exception $e) {
        json_out(array("ok" => false, "reason" => "db-unreachable"), 200);
    }
    return $pdo;
}

function json_out($arr, $code = 200) {
    http_response_code($code);
    header("Content-Type: application/json; charset=utf-8");
    header("Access-Control-Allow-Origin: *");
    header("Cache-Control: no-store");
    echo json_encode($arr);
    exit;
}

function check_token() {
    $c = corex_cfg();
    $tok = "";
    if (isset($_POST["token"])) $tok = (string)$_POST["token"];
    else {
        $body = json_decode(file_get_contents("php://input"), true);
        if (is_array($body) && isset($body["token"])) $tok = (string)$body["token"];
    }
    if ($tok === "" || !hash_equals((string)$c["token"], $tok)) {
        json_out(array("ok" => false, "reason" => "bad-token"), 403);
    }
}

/** store a payload in the api_cache table (read-through cache shared by all visitors) */
function cache_get($key, $ttl) {
    $pdo = corex_db();
    $st = $pdo->prepare("SELECT payload FROM api_cache WHERE k = ? AND expires > ?");
    $st->execute(array($key, time()));
    $row = $st->fetch();
    return $row ? json_decode($row["payload"], true) : null;
}

function cache_set($key, $ttl, $payload) {
    $pdo = corex_db();
    $st = $pdo->prepare("REPLACE INTO api_cache (k, payload, expires) VALUES (?, ?, ?)");
    $st->execute(array($key, json_encode($payload), time() + $ttl));
}

function pct_bucket_millis($ts_ms, $bucket_ms) {
    return (int)(floor($ts_ms / $bucket_ms) * $bucket_ms);
}

/**
 * Visitor-triggered housekeeping for free hosts without cron.
 * InfinityFree disabled cron jobs and JS-challenges external pingers
 * (cron-job.org & co. never reach the PHP), so retention cleanup runs
 * inside a real page request instead: liquidations.php calls this at
 * most once every 30 minutes while serving actual visitors. Chunked
 * deletes keep it fast; every failure is swallowed — it must never
 * break the page. api/cron.php still exists for paid hosts with cron.
 */
function corex_housekeeping($pdo) {
    try {
        $st = $pdo->query("SELECT v FROM settings WHERE k = 'last_housekeeping'");
        $v = $st ? (int)$st->fetchColumn() : 0;
        if (time() - $v < 1800) return false;
        $nowMs = round(microtime(true) * 1000);
        $st = $pdo->prepare("DELETE FROM liq_raw WHERE ts < ? LIMIT 20000");
        $st->execute(array($nowMs - 14 * 86400000));
        $st = $pdo->prepare("DELETE FROM liq_hourly WHERE h < ? LIMIT 20000");
        $st->execute(array($nowMs - 180 * 86400000));
        $st = $pdo->prepare("DELETE FROM liq_daily WHERE d < ? LIMIT 20000");
        $st->execute(array($nowMs - 400 * 86400000));
        $pdo->query("DELETE FROM api_cache WHERE expires < " . time());
        $st = $pdo->prepare("INSERT INTO settings (k, v) VALUES ('last_housekeeping', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)");
        $st->execute(array((string)time()));
        return true;
    } catch (Exception $e) {
        return false;
    }
}
