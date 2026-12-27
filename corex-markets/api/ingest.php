<?php
/**
 * POST api/ingest.php — batch-insert real liquidation orders into MySQL.
 *
 * Body: JSON { token, events: [{ s, side, px, qty, usd, ts, oid }] }
 * Sent by the 24/7 collector (collector/collector.js) and by visitors'
 * browsers (they forward events received on the public Binance WS stream).
 * Dedup: UNIQUE KEY (sym, oid) + INSERT IGNORE — the same event can arrive
 * from many visitors simultaneously without double counting.
 * Rollups: liq_hourly / liq_daily are upserted in the same transaction, so
 * aggregates never need to scan liq_raw (keeps the 400MB free-DB budget small).
 */
require __DIR__ . "/_lib.php";

check_token();

$body = json_decode(file_get_contents("php://input"), true);
if (!is_array($body) || !isset($body["events"]) || !is_array($body["events"])) {
    json_out(array("ok" => false, "reason" => "bad-payload"), 400);
}

$events = array_slice($body["events"], 0, 500);
$now = round(microtime(true) * 1000);
$pdo = corex_db();

$inserted = 0;
$insRaw = $pdo->prepare(
    "INSERT IGNORE INTO liq_raw (sym, side, px, qty, usd, oid, ts) VALUES (?, ?, ?, ?, ?, ?, ?)"
);
$insHour = $pdo->prepare(
    "INSERT INTO liq_hourly (sym, h, long_usd, short_usd, n) VALUES (?, ?, ?, ?, 1) " .
    "ON DUPLICATE KEY UPDATE long_usd = long_usd + VALUES(long_usd), short_usd = short_usd + VALUES(short_usd), n = n + 1"
);
$insDay = $pdo->prepare(
    "INSERT INTO liq_daily (sym, d, long_usd, short_usd, n) VALUES (?, ?, ?, ?, 1) " .
    "ON DUPLICATE KEY UPDATE long_usd = long_usd + VALUES(long_usd), short_usd = short_usd + VALUES(short_usd), n = n + 1"
);

$pdo->beginTransaction();
foreach ($events as $e) {
    if (!is_array($e)) continue;
    $sym = isset($e["s"]) ? strtoupper(trim((string)$e["s"])) : "";
    if (!preg_match('/^[A-Z0-9]{1,20}$/', $sym)) continue;
    $side = (isset($e["side"]) && $e["side"] === "BUY") ? "BUY" : "SELL";
    $px = isset($e["px"]) ? (float)$e["px"] : 0;
    $qty = isset($e["qty"]) ? (float)$e["qty"] : 0;
    $usd = isset($e["usd"]) ? (float)$e["usd"] : 0;
    $ts = isset($e["ts"]) ? (int)$e["ts"] : 0;
    if ($ts <= 0 || $ts > $now + 60000 || $ts < $now - 172800000) continue; // reject >48h old / future
    if ($usd <= 0) continue;
    $oid = isset($e["oid"]) ? (string)$e["oid"] : "";
    if (!preg_match('/^[A-Za-z0-9_\-.:]{1,64}$/', $oid)) $oid = $sym . "-" . $ts;

    $insRaw->execute(array($sym, $side, $px, $qty, $usd, $oid, $ts));
    $inserted += $insRaw->rowCount();

    $hour = pct_bucket_millis($ts, 3600000);
    $day = pct_bucket_millis($ts, 86400000);
    if ($side === "SELL") { $lu = $usd; $su = 0; } else { $lu = 0; $su = $usd; }
    $insHour->execute(array($sym, $hour, $lu, $su));
    $insDay->execute(array($sym, $day, $lu, $su));
}
$pdo->commit();

/* heartbeat: remember which source (collector / browser) last fed the database,
 * surfaced as "collector active Xs ago" on the liquidations page */
$src = (isset($body["src"]) && $body["src"] === "collector") ? "collector" : "browser";
try {
    $st = $pdo->prepare("INSERT INTO settings (k, v) VALUES ('collector_seen_{$src}', ?) " .
        "ON DUPLICATE KEY UPDATE v = VALUES(v)");
    $st->execute(array((string)round(microtime(true))));
} catch (Exception $e) { /* non-fatal */ }

json_out(array("ok" => true, "received" => count($events), "inserted" => $inserted));
