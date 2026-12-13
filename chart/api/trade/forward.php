<?php
/**
 * CoreX — order forwarder (STUB — not part of the open-source distribution)
 * -------------------------------------------------------------------------
 * The hosted deployment of CoreX runs a whitelisted order forwarder on
 * corex.site.je so signed exchange requests can cross restrictive browser
 * networks. Its server code is intentionally unpublished — cloud sync, live
 * shared charts and this forwarder stay hosted-only services (see NOTICE).
 *
 * Self-hosting this repo? The terminal's default path signs requests in your
 * browser and sends them DIRECTLY to your exchange — nothing here is needed
 * for that. This stub only answers with a clear JSON error instead of a
 * confusing 404.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
http_response_code(501);

echo json_encode([
    'ok'    => false,
    'error' => 'The order forwarder is part of the hosted CoreX service (corex.site.je) '
             . 'and is not included in the open-source distribution. The terminal sends '
             . 'signed requests directly to your exchange from the browser by default — '
             . 'no forwarder is required for self-hosted trading.',
]);
