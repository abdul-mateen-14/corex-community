<?php
/**
 * GET api/liquidations.php?range=24h|7d|30d — real accumulated liquidation data from MySQL.
 *
 * Everything is served from the hourly/daily rollup tables (liq_hourly, liq_daily),
 * so page views never scan the big raw table; only the "biggest single events" list
 * reads liq_raw, limited to its 14-day retention window. The full JSON payload is
 * cached for 20 seconds (api_cache) — 100 visitors in 20s = 1 set of queries.
 *
 * Response:
 * { ok, range, summary:{total,long,short,n,max,maxDesc,since},
 *   perSymbol:[{s,long,short,total,n}], series:[{t,long,short}], top:[{t,s,side,px,usd}],
 *   meta:{rows, mb, since, retentionDays} }
 */
require __DIR__ . "/_lib.php";

$pdo0 = corex_db();
$now0 = round(microtime(true) * 1000);

/* mode=feed — recent raw events for browsers whose Binance WS is blocked
 * (geo-blocked IPs). The page polls this instead of the websocket and keeps
 * showing real liquidations relayed through the shared database. */
if (isset($_GET["mode"]) && $_GET["mode"] === "feed") {
    $after = isset($_GET["after"]) ? (int)$_GET["after"] : 0;
    if ($after <= 0 || $after < $now0 - 600000 || $after > $now0) $after = $now0 - 300000;
    $st = $pdo0->prepare("SELECT ts, sym, side, px, qty, usd FROM liq_raw WHERE ts > ? ORDER BY ts ASC LIMIT 100");
    $st->execute(array($after));
    $out = array("ok" => true, "events" => array(), "now" => (int)$now0);
    foreach ($st->fetchAll() as $row) {
        $out["events"][] = array(
            "t" => (int)$row["ts"], "s" => $row["sym"], "side" => $row["side"],
            "px" => (float)$row["px"], "q" => (float)$row["qty"], "v" => (float)$row["usd"],
        );
    }
    json_out($out);
}

$range = isset($_GET["range"]) ? $_GET["range"] : "24h";
$ranges = array(
    "24h" => array("ms" => 86400000, "bucket" => 3600000, "src" => "hourly"),
    "7d"  => array("ms" => 7 * 86400000, "bucket" => 6 * 3600000, "src" => "hourly"),
    "30d" => array("ms" => 30 * 86400000, "bucket" => 86400000, "src" => "daily"),
);
if (!isset($ranges[$range])) $range = "24h";
$r = $ranges[$range];

$cacheKey = "liq:" . $range;
$cached = cache_get($cacheKey, 20);
if ($cached !== null) { $cached["cached"] = true; json_out($cached); }

$pdo = corex_db();
/* free hosts have no cron (and pingers are JS-challenged): piggy-back the
 * retention cleanup on real visitor requests, throttled to every 30 min */
corex_housekeeping($pdo);
$now = round(microtime(true) * 1000);
$from = $now - $r["ms"];

/* summary — from rollups (exact totals of all raw events) */
$tbl = $r["src"] === "hourly" ? "liq_hourly" : "liq_daily";
$tcol = $r["src"] === "hourly" ? "h" : "d";
$st = $pdo->prepare(
    "SELECT COALESCE(SUM(long_usd),0) lu, COALESCE(SUM(short_usd),0) su, COALESCE(SUM(n),0) n " .
    "FROM {$tbl} WHERE {$tcol} >= ?"
);
$st->execute(array($from));
$row = $st->fetch();
$summary = array(
    "total" => (float)((float)$row["lu"] + (float)$row["su"]),
    "long" => (float)$row["lu"],
    "short" => (float)$row["su"],
    "n" => (int)$row["n"],
);

/* biggest single event + its symbol */
$st = $pdo->prepare("SELECT sym, usd FROM liq_raw WHERE ts >= ? ORDER BY usd DESC LIMIT 1");
$st->execute(array(max($from, $now - 14 * 86400000)));
$mev = $st->fetch();
$summary["max"] = $mev ? (float)$mev["usd"] : 0;
$summary["maxDesc"] = $mev ? ($mev["sym"] . " · single order") : "";

/* per-symbol totals */
$st = $pdo->prepare(
    "SELECT sym, COALESCE(SUM(long_usd),0) lu, COALESCE(SUM(short_usd),0) su, COALESCE(SUM(n),0) n " .
    "FROM {$tbl} WHERE {$tcol} >= ? GROUP BY sym ORDER BY (lu + su) DESC LIMIT 25"
);
$st->execute(array($from));
$perSymbol = array();
foreach ($st->fetchAll() as $row) {
    $perSymbol[] = array(
        "s" => $row["sym"],
        "long" => (float)$row["lu"],
        "short" => (float)$row["su"],
        "total" => (float)((float)$row["lu"] + (float)$row["su"]),
        "n" => (int)$row["n"],
    );
}

/* timeline buckets (zero-filled) */
$nb = (int)ceil($r["ms"] / $r["bucket"]);
$buckets = array();
for ($i = 0; $i < $nb; $i++) {
    $t = (int)(floor($from / $r["bucket"]) * $r["bucket"]) + $i * $r["bucket"];
    $buckets[(string)$t] = array("t" => $t, "long" => 0.0, "short" => 0.0);
}
if ($r["src"] === "hourly") {
    $st = $pdo->prepare(
        "SELECT FLOOR(h / ?) * ? b, SUM(long_usd) lu, SUM(short_usd) su FROM liq_hourly " .
        "WHERE h >= ? GROUP BY b"
    );
} else {
    $st = $pdo->prepare(
        "SELECT FLOOR(d / ?) * ? b, SUM(long_usd) lu, SUM(short_usd) su FROM liq_daily " .
        "WHERE d >= ? GROUP BY b"
    );
}
$st->execute(array($r["bucket"], $r["bucket"], $from));
foreach ($st->fetchAll() as $row) {
    $b = (string)$row["b"];
    if (isset($buckets[$b])) {
        $buckets[$b]["long"] = (float)$row["lu"];
        $buckets[$b]["short"] = (float)$row["su"];
    }
}
$series = array_values($buckets);

/* biggest single orders (bounded by raw retention) */
$st = $pdo->prepare(
    "SELECT ts, sym, side, px, usd FROM liq_raw WHERE ts >= ? ORDER BY usd DESC LIMIT 10"
);
$st->execute(array(max($from, $now - 14 * 86400000)));
$top = array();
foreach ($st->fetchAll() as $row) {
    $top[] = array(
        "t" => (int)$row["ts"],
        "s" => $row["sym"],
        "side" => $row["side"],
        "px" => (float)$row["px"],
        "usd" => (float)$row["usd"],
    );
}

/* meta: storage usage + first ingested point */
$rows = 0;
$st = $pdo->query("SELECT COUNT(*) c FROM liq_raw");
$rows = (int)$st->fetchColumn();
$mb = 0;
try {
    $st = $pdo->prepare(
        "SELECT COALESCE(SUM(data_length + index_length),0) b FROM information_schema.TABLES " .
        "WHERE table_schema = ? AND table_name IN ('liq_raw','liq_hourly','liq_daily')"
    );
    $st->execute(array(corex_cfg()["db_name"]));
    $mb = round((int)$st->fetchColumn() / 1048576, 1);
} catch (Exception $e) { /* information_schema can be restricted on shared hosts */ }
$st = $pdo->query("SELECT MIN(h) FROM liq_hourly");
$sinceMs = (int)$st->fetchColumn();

/* collector heartbeat (ingest.php stores the last-seen time per source) */
$collectorSeen = null;
try {
    $st = $pdo->query("SELECT v FROM settings WHERE k = 'collector_seen_collector'");
    $v = $st->fetchColumn();
    if ($v !== false && $v !== null && (int)$v > 0) $collectorSeen = (int)$v * 1000;
} catch (Exception $e) { /* settings table may be missing on very old installs */ }

$out = array(
    "ok" => true,
    "range" => $range,
    "summary" => $summary,
    "perSymbol" => $perSymbol,
    "series" => $series,
    "top" => $top,
    "meta" => array(
        "rows" => $rows,
        "mb" => $mb,
        "since" => $sinceMs > 0 ? $sinceMs : null,
        "retentionDays" => 14,
        "generated" => (int)$now,
        "collectorLastSeen" => $collectorSeen,
    ),
);
cache_set($cacheKey, 20, $out);
$out["cached"] = false;
json_out($out);
