<?php
/**
 * CoreX — legacy share backend (STUB — not part of the open-source distribution)
 * ------------------------------------------------------------------------------
 * Live shared charts are served by the hosted share worker on
 * corex-share.pages.dev (Cloudflare Pages + D1). The PHP share backend that
 * ran here before v56 is retired on the hosted site, and share-server code
 * is intentionally unpublished (see NOTICE). This stub answers with a clear
 * JSON error instead of a confusing 404.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
http_response_code(501);

echo json_encode([
    'ok'    => false,
    'error' => 'Shared charts are hosted on corex-share.pages.dev. This endpoint is '
             . 'not part of the open-source distribution — open shared chart links '
             . 'normally, they are served by the hosted worker.',
]);
