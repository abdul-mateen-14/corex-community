<?php
/**
 * Corex Markets — one-page installer for InfinityFree (PHP + MySQL).
 *
 * 1. Checks PHP version + PDO/MySQL driver.
 * 2. Tests the DB credentials from the form.
 * 3. Creates the tables (sql/schema.sql).
 * 4. Writes ../config.php and ../api/config.js.
 * 5. Locks itself (install/.installed) and shows the collector + cron URLs.
 */
error_reporting(E_ALL);
ini_set("display_errors", "0");

function h($s) { return htmlspecialchars((string)$s, ENT_QUOTES, "UTF-8"); }
$lockFile = __DIR__ . "/.installed";
$alreadyInstalled = is_file($lockFile);
$reRun = $alreadyInstalled && isset($_GET["upgrade"]) && $_GET["upgrade"] === "1";
if ($alreadyInstalled && !$reRun) {
    echo "<h2>Corex Markets — already installed</h2>"
       . "<p>Your database is live and the page is already connected. For security, delete the <code>install/</code> folder from your hosting now.</p>"
       . "<p>Schema updates for a new package version are safe to re-apply (all tables use <code>CREATE TABLE IF NOT EXISTS</code>): "
       . "open <a href=\"?upgrade=1\">?upgrade=1</a>, enter the same database credentials, and press Install.</p>";
    exit;
}
$checks = array();
$checks["PHP >= 7.4"] = version_compare(PHP_VERSION, "7.4.0", ">=") ? "ok" : "fail";
$checks["PDO extension"] = extension_loaded("pdo") ? "ok" : "fail";
$checks["PDO MySQL driver"] = extension_loaded("pdo_mysql") ? "ok" : "fail";
$ready = !in_array("fail", $checks, true);

$rand = function ($n = 24) {
    try { return bin2hex(random_bytes($n)); } catch (Exception $e) { return md5(uniqid("", true)); }
};
$existing = array();
if (is_file(dirname(__DIR__) . "/config.php")) {
    $loaded = require dirname(__DIR__) . "/config.php";
    if (is_array($loaded)) $existing = $loaded;
}
$form = array(
    "db_host" => isset($_POST["db_host"]) ? trim($_POST["db_host"]) : (isset($existing["db_host"]) ? $existing["db_host"] : "localhost"),
    "db_port" => isset($_POST["db_port"]) ? (int)$_POST["db_port"] : (isset($existing["db_port"]) ? (int)$existing["db_port"] : 3306),
    "db_name" => isset($_POST["db_name"]) ? trim($_POST["db_name"]) : (isset($existing["db_name"]) ? $existing["db_name"] : ""),
    "db_user" => isset($_POST["db_user"]) ? trim($_POST["db_user"]) : (isset($existing["db_user"]) ? $existing["db_user"] : ""),
    "db_pass" => isset($_POST["db_pass"]) ? (string)$_POST["db_pass"] : "",
    "token" => isset($_POST["token"]) && $_POST["token"] !== "" ? trim($_POST["token"]) : (isset($existing["token"]) ? $existing["token"] : $rand()),
    "cron_key" => isset($_POST["cron_key"]) && $_POST["cron_key"] !== "" ? trim($_POST["cron_key"]) : (isset($existing["cron_key"]) ? $existing["cron_key"] : $rand()),
);
$error = ""; $done = false; $base = "";
if ($_SERVER["REQUEST_METHOD"] === "POST" && $ready) {
    foreach (array("db_name", "db_user") as $f) {
        if ($form[$f] === "") { $error = "Database name and user are required (see VistaPanel → MySQL Databases)."; break; }
    }
    if ($error === "") {
        try {
            $pdo = new PDO("mysql:host={$form["db_host"]};port={$form["db_port"]};dbname={$form["db_name"]};charset=utf8mb4",
                $form["db_user"], $form["db_pass"], array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 12));
            $sql = file_get_contents(dirname(__DIR__) . "/sql/schema.sql");
            foreach (preg_split('/;[ \t\r]*\n/', $sql) as $stmt) {
                $stmt = trim($stmt);
                if ($stmt !== "") $pdo->exec($stmt);
            }
            $cfg = "<?php\n/* Corex Markets config — written by the installer " . date("c") . " */\nreturn " . var_export(array(
                "db_host" => $form["db_host"], "db_port" => $form["db_port"], "db_name" => $form["db_name"],
                "db_user" => $form["db_user"], "db_pass" => $form["db_pass"],
                "token" => $form["token"], "cron_key" => $form["cron_key"],
            ), true) . ";\n";
            if (@file_put_contents(dirname(__DIR__) . "/config.php", $cfg) === false) throw new Exception("Cannot write config.php — check folder permissions.");
            $js = "window.COREX = { api: \"api\", token: " . json_encode($form["token"]) . " };\n";
            if (@file_put_contents(dirname(__DIR__) . "/api/config.js", $js) === false) throw new Exception("Cannot write api/config.js.");
            @file_put_contents($lockFile, date("c"));
            $done = true;
            $base = (isset($_SERVER["HTTPS"]) && $_SERVER["HTTPS"] !== "" ? "https" : "http") . "://" . $_SERVER["HTTP_HOST"] . preg_replace('#/install/index\.php$#', "", $_SERVER["SCRIPT_NAME"]);
        } catch (Exception $e) {
            $error = $e->getMessage();
        }
    }
}
?>
<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Corex Markets — install</title>
<style>
body{background:#0b0b0e;color:#e8e8ec;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;padding:40px 16px}
main{max-width:640px;margin:0 auto}
h1{font-size:22px} h2{font-size:16px;color:#18ffc3}
.card{background:#141419;border:1px solid #26262e;border-radius:14px;padding:20px;margin:14px 0}
label{display:block;font-size:12px;color:#9a9aa5;margin:10px 0 4px}
input{width:100%;box-sizing:border-box;background:#0e0e12;border:1px solid #2a2a33;color:#e8e8ec;border-radius:9px;padding:9px 11px;font-size:14px}
button{background:#18ffc3;color:#0b0b0e;border:0;border-radius:9px;padding:10px 18px;font-weight:700;font-size:14px;cursor:pointer;margin-top:14px}
.ok{color:#18ffc3} .fail{color:#ff5c5c} code{background:#0e0e12;border-radius:6px;padding:2px 6px;font-size:12px;word-break:break-all}
.small{font-size:12px;color:#9a9aa5;line-height:1.6}
</style></head><body><main>
<h1>Corex Markets — installer</h1>
<div class="card"><h2>Environment</h2>
<?php foreach ($checks as $k => $v) echo h($k) . ': <b class="' . $v . '">' . $v . "</b><br>"; ?>
<p class="small">InfinityFree runs PHP 8.x with PDO MySQL — if any check fails on their free plan, contact their support.</p></div>
<?php if ($done) { ?>
<div class="card"><h2>Installed ✓</h2>
<p>The liquidation database is live. Remaining steps:</p>
<ol class="small">
<li><b>Delete the <code>install/</code> folder</b> from your hosting (important).</li>
<li>Start data collection 24/7 with the collector on any always-on computer:<br>
<code>node collector/collector.js --url <?= h($base) ?>/api/ingest.php --token <?= h($form["token"]) ?></code></li>
<li>Even without the collector, every visitor with the page open forwards live liquidations into the database.</li>
<li>Add an hourly cron at cron-job.org (free): <code><?= h($base) ?>/api/cron.php?key=<?= h($form["cron_key"]) ?></code> — it purges data older than 14 days and keeps the DB far below its size cap.</li>
<li>Open <a href="<?= h($base) ?>/index.html#liquidations">your terminal → Liquidations</a> — totals now come from MySQL and accumulate permanently.</li>
</ol></div>
<?php } elseif ($ready) { ?>
<div class="card"><h2>Database credentials</h2>
<p class="small">From VistaPanel → <b>MySQL Databases</b>: copy the database name, the user, and the password. Host is usually <code>localhost</code> on InfinityFree (if listed differently, use that host).</p>
<?php if ($error) echo '<p class="fail"><b>' . h($error) . "</b></p>"; ?>
<form method="post">
<label>DB host</label><input name="db_host" value="<?= h($form["db_host"]) ?>">
<label>DB port</label><input name="db_port" value="<?= h($form["db_port"]) ?>">
<label>DB name</label><input name="db_name" value="<?= h($form["db_name"]) ?>" placeholder="epiz_XXXXX_corex">
<label>DB user</label><input name="db_user" value="<?= h($form["db_user"]) ?>" placeholder="epiz_XXXXX">
<label>DB password</label><input name="db_pass" type="password" value="<?= h($form["db_pass"]) ?>">
<label>Ingest token (browsers + collector authenticate with it)</label><input name="token" value="<?= h($form["token"]) ?>">
<label>Cron key</label><input name="cron_key" value="<?= h($form["cron_key"]) ?>">
<button>Install</button>
</form></div>
<?php } else { ?>
<div class="card"><p class="fail">PHP requirements not met on this server.</p></div>
<?php } ?>
</main></body></html>
