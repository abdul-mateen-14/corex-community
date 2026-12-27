<?php
/* =========================================================================
 * COREX Terminal — api/trade/forward.php
 *
 * Relay for ALREADY-SIGNED exchange requests.
 *
 * Binance (signed endpoints), Bitget and MEXC do not send CORS headers for
 * browser requests, and some networks/host firewalls block exchange domains
 * outright — the trading panel's direct call then dies with "Failed to
 * fetch". When that happens the panel retries the identical request through
 * this relay, which forwards it server-side (curl) to the exchange.
 *
 * Security model:
 *   - Strict host whitelist below. Anything else is refused.
 *   - Only the whitelisted request headers are passed on (API keys, auth
 *     signatures, demo flags). No cookies, no arbitrary headers.
 *   - The request is forwarded byte-for-byte: it arrives at the exchange
 *     with the same signature the browser produced. The relay cannot read
 *     or alter the user's API SECRET (it never leaves the browser — only
 *     the HMAC signature travels) and stores nothing.
 *   - GET and POST only, no caching, no logging.
 * ========================================================================= */

header('Cache-Control: no-store, max-age=0');
header('Content-Type: application/json; charset=utf-8');

function out($arr, $code) {
  http_response_code($code);
  echo json_encode($arr);
  exit;
}

$ALLOWED_HOSTS = array(
  'api.binance.com', 'fapi.binance.com',
  'testnet.binance.vision', 'testnet.binancefuture.com',
  'api.bybit.com', 'api-testnet.bybit.com', 'www.okx.com', 'api.bitget.com',
  'contract.mexc.com',
);

/* lowercase header names that may pass through to the exchange */
$PASS_HEADERS = array(
  'x-mbx-apikey',                                       // Binance
  'x-bapi-api-key', 'x-bapi-timestamp', 'x-bapi-recv-window', 'x-bapi-sign', // Bybit
  'ok-access-key', 'ok-access-sign', 'ok-access-timestamp', 'ok-access-passphrase', // OKX
  'x-simulated-trading',                                // OKX demo
  'paptrading',                                         // Bitget demo
  'access-key', 'access-sign', 'access-timestamp', 'local-timestamp', // Bitget
  'locale', 'product-type',                             // Bitget
  'apikey', 'request-time', 'signature',                // MEXC spot
  'cdex-api-key', 'cdex-api-signature', 'cdex-api-timestamp', // MEXC futures (contract.mexc.com)
);

$url = isset($_GET['url']) ? (string)$_GET['url'] : '';
if ($url === '') out(array('ok' => false, 'error' => 'url parameter missing'), 400);

$parts = parse_url($url);
if (!$parts || empty($parts['scheme']) || empty($parts['host'])) {
  out(array('ok' => false, 'error' => 'malformed url'), 400);
}
if (strtolower($parts['scheme']) !== 'https') {
  out(array('ok' => false, 'error' => 'only https urls are relayed'), 400);
}
$host = strtolower($parts['host']);
if (!in_array($host, $ALLOWED_HOSTS, true)) {
  out(array('ok' => false, 'error' => 'host not allowed: ' . $host), 400);
}

/* v52.5 — per-IP rate limit. This relay is a FALLBACK for signed trading,
 * not a public amplifier: 60 requests / 5 min per IP covers any real
 * trading burst (each order = 1-3 relayed calls) while capping how much
 * of the host's daily-hit budget an abusive client can burn here.
 * File-based bucket in the web-denied data dir; fail-open if storage
 * fails so a host-side hiccup can never brick trading. */
function fwd_rate_ok() {
  $dir = __DIR__ . '/data';
  if (!is_dir($dir)) { @mkdir($dir, 0775, true); }
  if (!is_dir($dir)) return true;
  $ip = isset($_SERVER['REMOTE_ADDR']) ? (string)$_SERVER['REMOTE_ADDR'] : 'unknown';
  $f  = $dir . '/rl_' . md5($ip) . '.json';
  $now = time(); $win = 300;
  $fp = @fopen($f, 'c');
  if (!$fp) return true;
  @flock($fp, LOCK_EX);
  $hits = array();
  $raw = stream_get_contents($fp);
  $j = is_string($raw) ? json_decode($raw, true) : null;
  if (is_array($j) && isset($j['h']) && is_array($j['h'])) $hits = $j['h'];
  $hits = array_values(array_filter($hits, function ($t) use ($now, $win) { return is_int($t) && $t > $now - $win; }));
  $ok = count($hits) < 60;
  if ($ok) $hits[] = $now;
  ftruncate($fp, 0); rewind($fp);
  @fwrite($fp, json_encode(array('h' => $hits)));
  @flock($fp, LOCK_UN); fclose($fp);
  // ~2 % of requests: drop stale per-IP buckets (files idle > 1 h)
  if (random_int(1, 50) === 1) {
    foreach ((glob($dir . '/rl_*.json') ?: array()) as $old) {
      $m = @filemtime($old);
      if ($m !== false && $m < $now - 3600) @unlink($old);
    }
  }
  return $ok;
}
if (!fwd_rate_ok()) {
  header('Retry-After: 60');
  out(array('ok' => false, 'error' => 'relay rate limit reached — retry in a minute'), 429);
}

$method = isset($_SERVER['REQUEST_METHOD']) ? strtoupper($_SERVER['REQUEST_METHOD']) : 'GET';
if ($method !== 'GET' && $method !== 'POST') {
  out(array('ok' => false, 'error' => 'only GET and POST are relayed'), 405);
}

if (!function_exists('curl_init')) {
  out(array('ok' => false, 'error' => 'PHP cURL extension is missing on this host'), 500);
}

$ch = curl_init($url);
curl_setopt_array($ch, array(
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_FOLLOWLOCATION => false,
  CURLOPT_TIMEOUT        => 20,
  CURLOPT_CONNECTTIMEOUT => 10,
  CURLOPT_CUSTOMREQUEST  => $method,
  CURLOPT_USERAGENT      => 'CoreX-Terminal/1.0 (+trade relay)',
));

/* pass through the whitelisted auth headers */
$hdrs = array();
foreach ($PASS_HEADERS as $name) {
  $key = 'HTTP_' . str_replace('-', '_', strtoupper($name));
  if (isset($_SERVER[$key]) && $_SERVER[$key] !== '') {
    $hdrs[] = $name . ': ' . (string)$_SERVER[$key];
  }
}
if ($method === 'POST') {
  /* content-type is appended explicitly so the JSON body is understood */
  $ct = isset($_SERVER['HTTP_CONTENT_TYPE']) ? (string)$_SERVER['HTTP_CONTENT_TYPE'] : 'application/json';
  $hdrs[] = 'Content-Type: ' . (stripos($ct, 'application/json') === 0 ? $ct : 'application/json');
}
if ($hdrs) curl_setopt($ch, CURLOPT_HTTPHEADER, $hdrs);

if ($method === 'POST') {
  $body = file_get_contents('php://input');
  if (is_string($body) && $body !== '') curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
}

$body = curl_exec($ch);
if ($body === false) {
  $err = curl_error($ch);
  curl_close($ch);
  out(array('ok' => false, 'error' => 'relay could not reach ' . $host .
      ($err !== '' ? ' (' . $err . ')' : '')), 502);
}
$status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
$ctype  = (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
curl_close($ch);

http_response_code($status > 0 ? $status : 502);
if (stripos($ctype, 'application/json') !== false) {
  header('Content-Type: ' . $ctype);
}
echo $body;
