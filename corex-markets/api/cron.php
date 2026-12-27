<?php
/**
 * GET api/cron.php?key=CRON_KEY — hourly housekeeping, meant for cron-job.org.
 *
 *  - deletes liquidation orders older than 14 days (chunked, lock-friendly)
 *  - prunes expired entries from api_cache
 *  - hard storage guard: if liq_raw exceeds ~280MB (of the 400MB free-DB cap),
 *    deletes the oldest rows until it is back under ~240MB
 */
require __DIR__ . "/_lib.php";

$c = corex_cfg();
$key = isset($_GET["key"]) ? (string)$_GET["key"] : "";
if ($key === "" || !hash_equals((string)$c["cron_key"], $key)) {
    json_out(array("ok" => false, "reason" => "bad-key"), 403);
}

$pdo = corex_db();
$nowMs = round(microtime(true) * 1000);
$cutoff = $nowMs - 14 * 86400000;
$actions = array();

$st = $pdo->prepare("DELETE FROM liq_raw WHERE ts < ? LIMIT 20000");
$st->execute(array($cutoff));
$actions["purged_old_raw"] = $st->rowCount();

$st = $pdo->query("DELETE FROM api_cache WHERE expires < " . time());
$actions["pruned_cache"] = $st->rowCount();

/* rollup retention: hourly 180 days, daily 400 days (keeps 30d charts alive forever) */
$hCutoff = $nowMs - 180 * 86400000;
$st = $pdo->prepare("DELETE FROM liq_hourly WHERE h < ? LIMIT 50000");
$st->execute(array($hCutoff));
$actions["purged_old_hourly"] = $st->rowCount();
$dCutoff = $nowMs - 400 * 86400000;
$st = $pdo->prepare("DELETE FROM liq_daily WHERE d < ? LIMIT 50000");
$st->execute(array($dCutoff));
$actions["purged_old_daily"] = $st->rowCount();

$mb = 0;
try {
    $st = $pdo->prepare(
        "SELECT data_length + index_length FROM information_schema.TABLES " .
        "WHERE table_schema = ? AND table_name = 'liq_raw'"
    );
    $st->execute(array($c["db_name"]));
    $bytes = (int)$st->fetchColumn();
    $mb = round($bytes / 1048576, 1);
    if ($bytes > 280 * 1048576) {
        $deleted = 0;
        $dst = $pdo->query("DELETE FROM liq_raw ORDER BY id ASC LIMIT 20000");
        while ($bytes > 240 * 1048576 && $dst->rowCount() > 0) {
            $deleted += $dst->rowCount();
            $st->execute(array($c["db_name"]));
            $bytes = (int)$st->fetchColumn();
            if ($deleted > 2000000) break; // safety
        }
        $actions["storage_guard_deleted"] = $deleted;
    }
} catch (Exception $e) { /* information_schema restricted — purge above still ran */ }

$st = $pdo->query("SELECT COALESCE(MIN(h),0) FROM liq_hourly");
$since = (int)$st->fetchColumn();

json_out(array(
    "ok" => true,
    "raw_mb" => $mb,
    "history_since" => $since > 0 ? $since : null,
    "actions" => $actions,
));
