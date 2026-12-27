<?php
/**
 * COREX Terminal — broker-feed access gate (shared helpers)
 * ---------------------------------------------------------
 * v60.7.1 — the default (shared) OANDA key can be enabled on a visitor's
 * device with an ACCESS PASSWORD the owner hands out privately. The
 * plaintext is stored NOWHERE: not in this tree, not in the client bundle.
 * This file holds only a bcrypt hash (password_verify on passgate.php)
 * and an HMAC secret used to mint stateless unlock tokens.
 *
 *   passgate.php  POST {pass} → { ok, token }      (issues the token)
 *   oanda.php     X-CX-Unlock header validated when present — an invalid
 *                 token can never ride the shared key, while header-less
 *                 requests (homepage hero, widgets, embed charts, the
 *                 heatmap, the forex catalog) keep working exactly as
 *                 they always have.
 *
 * The client stores the token in localStorage (cx.oanda.unlock.v1,
 * device-local, excluded from settings backups) and attaches it to every
 * oanda.php request; data.js runs the broker feed only when a token (or
 * the user's own API key) is present.
 *
 * PUBLIC REPO - this copy ships UNCONFIGURED on purpose (same rule as the
 * blank OANDA_API_KEY in chart/api/config.php: never ship a real
 * hash/secret pair in a repo). Paste your own two values on deploy:
 *   CX_UNLOCK_HASH   -> php -r "echo password_hash('YOUR-PASSWORD', PASSWORD_DEFAULT);"
 *   CX_UNLOCK_SECRET -> php -r "echo bin2hex(random_bytes(32));"
 * With either value empty the gate is DISABLED: passgate.php never issues
 * a token and every unlock header is rejected, so all devices simply ride
 * the public feeds.
 *
 * Rotating the access password: replace CX_UNLOCK_HASH with a fresh
 * bcrypt hash of the new password (php -r "echo password_hash('NEW',
 * PASSWORD_DEFAULT);") — issued tokens stay valid until CX_UNLOCK_SECRET
 * is rotated too, so rotate BOTH when you mean to lock everyone out.
 */

declare(strict_types=1);

/** bcrypt hash of the access password — the plaintext lives only with
 *  the owner. passgate.php is the only reader (password_verify there). */
const CX_UNLOCK_HASH = '';

/** HMAC-SHA256 secret for the stateless unlock tokens. Rotate it to
 *  revoke every issued token at once (all devices re-enter the password). */
const CX_UNLOCK_SECRET = '';

/** Domain-separation prefix for the token MAC. */
const CX_UNLOCK_CONTEXT = 'cx-oanda-unlock-v1';

/** The stateless unlock token: HMAC(secret, context), url-safe base64.
 *  No expiry by design — the password gate is a device-level enable, and
 *  the owner can revoke everything by rotating CX_UNLOCK_SECRET. */
function cx_unlock_token(): string {
    if (CX_UNLOCK_SECRET === '' || CX_UNLOCK_HASH === '') return '';
    $mac = hash_hmac('sha256', CX_UNLOCK_CONTEXT, CX_UNLOCK_SECRET, true);
    return rtrim(strtr(base64_encode($mac), '+/', '-_'), '=');
}

/** Constant-time token check. */
function cx_unlock_valid(string $tok): bool {
    if (CX_UNLOCK_SECRET === '' || CX_UNLOCK_HASH === '') return false;
    if ($tok === '' || strlen($tok) > 128) return false;
    return hash_equals(cx_unlock_token(), $tok);
}

/** The token exactly as the client sends it (X-CX-Unlock header). */
function cx_unlock_from_header(): string {
    return isset($_SERVER['HTTP_X_CX_UNLOCK'])
        ? trim((string)$_SERVER['HTTP_X_CX_UNLOCK']) : '';
}

/** True when the request carries a VALID unlock token. */
function cx_unlock_ok(): bool {
    $t = cx_unlock_from_header();
    return $t !== '' && cx_unlock_valid($t);
}
