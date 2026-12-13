<?php
/**
 * COREX Terminal — market-news proxy (Forex Factory news page)
 * ------------------------------------------------------------
 * Serves the latest NON-calendar market headlines from
 * https://www.forexfactory.com/news (the "News / latest stories" blocks),
 * from the same origin, so the browser never hits a CORS wall or the
 * site's bot protection, and the upstream is hit once per user action
 * (Pip only calls this when the visitor asks for an analysis or news).
 *
 * Usage:
 *   api/news-flash.php
 *
 * Response:
 *   { ok:true, updated:<unix ts>, items:[ { t:title, u:url, s:source,
 *       a:age ("2 hr 33 min ago"), p:preview (<=240 chars) }, ... ] }
 *   up to 12 items, newest first as served by the upstream page.
 *
 * - There is no official JSON feed for the news page (only the calendar
 *   has one), so the HTML is parsed server-side; if the upstream serves
 *   a bot-check page the parser finds zero items and the endpoint fails
 *   closed (callers hide the section) — nothing stale is ever invented.
 * - No API key required. No caching (same pass-through posture as
 *   api/news.php in production).
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function fail(string $msg, int $code = 502): void {
    http_response_code($code);
    echo json_encode(['error' => $msg]);
    exit;
}

// --- fetch upstream --------------------------------------------------------
$url = 'https://www.forexfactory.com/news';
$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT        => 12,
    CURLOPT_CONNECTTIMEOUT => 8,
    CURLOPT_FOLLOWLOCATION => true,
    CURLOPT_HTTPHEADER     => [
        'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language: en-US,en;q=0.9',
        'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    ],
]);
$body = curl_exec($ch);
$err  = curl_error($ch);
$code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
curl_close($ch);

if ($body === false || $code !== 200) {
    fail('News feed unavailable' . ($err !== '' ? ' (' . $err . ')' : '') . ', try again shortly');
}

// --- parse the headline blocks ---------------------------------------------
// Each item looks like:
//   <div class="news-block__item news-block__item--headline">
//     <div class="news-block__title ..."> ... <a href="/news/ID-slug">Title</a></div>
//     <div class="news-block__details ..."> <a ...>From example.com</a> | <span class="nowrap">2 hr 33 min ago</span></div>
//     <div class="news-block__preview"> ... text ... </div>
$html = (string)$body;
$chunks = explode('<div class="news-block__item', $html);
$items = [];
$seen = [];

function clean_text(string $s): string {
    $s = preg_replace('/\xE2\x80\x8B|&#8203;/', '', $s) ?? ''; // zero-width spaces
    $s = strip_tags($s);
    $s = html_entity_decode($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
    // cp1252 0x85 = ellipsis; decoded it becomes an invisible U+0085 control
    $s = str_replace("\xC2\x85", "\u{2026}", $s);
    $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F]/u', '', $s) ?? '';
    $s = preg_replace('/\s+/u', ' ', $s) ?? '';
    return trim($s);
}

foreach ($chunks as $i => $chunk) {
    if ($i === 0) continue; // part before the first item
    if (count($items) >= 12) break;

    // title link (the /news/<id>-<slug> anchor inside the title block)
    if (!preg_match('/<div class="news-block__title[^"]*">.*?<a href="(\/news\/[^"]+)"[^>]*>\s*(.*?)\s*<\/a>/s', $chunk, $m)) continue;
    $href = $m[1];
    $title = clean_text($m[2]);
    if ($title === '' || isset($seen[$href])) continue;
    $seen[$href] = true;

    // source ("From example.com") and relative age ("2 hr 33 min ago")
    $src = '';
    if (preg_match('/>From\s+([^<]+)<\/a>/s', $chunk, $s)) $src = clean_text($s[1]);
    $age = '';
    if (preg_match('/<span class="nowrap">([^<]+)<\/span>/s', $chunk, $a)) $age = clean_text($a[1]);

    // short preview text
    $prev = '';
    if (preg_match('/<div class="news-block__preview">\s*(.*?)\s*<\/div>/s', $chunk, $p)) {
        $prev = clean_text($p[1]);
        if (mb_strlen($prev) > 240) $prev = rtrim(mb_substr($prev, 0, 240)) . "\u{2026}";
    }

    $items[] = [
        't' => $title,
        'u' => 'https://www.forexfactory.com' . $href,
        's' => $src,
        'a' => $age,
        'p' => $prev,
    ];
}

if (!count($items)) {
    fail('News feed unavailable (no items parsed), try again shortly');
}

$response = json_encode([
    'ok'      => true,
    'updated' => time(),
    'items'   => $items,
]);
if ($response === false) fail('Encode failure', 500);

echo $response;
