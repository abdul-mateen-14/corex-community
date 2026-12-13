<?php
/**
 * COREX Terminal — OANDA configuration
 * ------------------------------------
 * 1. Paste your OANDA API token below (v20 REST API token from
 *    https://www.oanda.com/demo-account/tpa/personal_token  [practice]
 *    or the equivalent page on a live account).
 * 2. Set OANDA_ENV to 'practice', 'live' — or leave 'auto' and the proxy
 *    will detect which environment accepts your token automatically.
 *
 * NOTE: practice tokens work on api-fxpractice.oanda.com and live tokens
 * on api-fxtrade.oanda.com. 'auto' tries both and remembers the winner.
 */

define('OANDA_API_KEY', '');   // <- paste YOUR OWN OANDA v20 token here (never ship a real one in a repo)

define('OANDA_ENV', 'auto'); // 'practice' | 'live' | 'auto'
