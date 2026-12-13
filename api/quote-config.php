<?php
/**
 * CoreX site — live-quotes configuration (homepage hero + "Live Markets")
 * ----------------------------------------------------------------------
 * Read by api/quote.php. This file is COMPLETELY INDEPENDENT from the
 * terminal's own /chart/api/config.php, so the landing page prices
 * work no matter how the terminal folders are arranged or renamed.
 *
 * ── OANDA setup (gold, silver and forex prices on the homepage) ─────────
 * 1. Paste a v20 REST API token below — get one at
 *      https://www.oanda.com/demo-account/tpa/personal_token   [practice]
 *    or the equivalent page on a live account.
 * 2. Leave CXQ_OANDA_ENV = 'auto' and the quote feed detects whether the
 *    token belongs to a practice or live account, then remembers it
 *    (api/data/quote-env.json).
 *
 * If CXQ_OANDA_TOKEN is left '', quote.php automatically reuses the token
 * configured for the terminal in /chart/api/config.php — so you only
 * ever need to paste the token once, in either file.
 */

define('CXQ_OANDA_TOKEN', '');   // '' = reuse /chart/api/config.php (paste YOUR OWN token; never ship a real one)

define('CXQ_OANDA_ENV', 'auto'); // 'practice' | 'live' | 'auto'
