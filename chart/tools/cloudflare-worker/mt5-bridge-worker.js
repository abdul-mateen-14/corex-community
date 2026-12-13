/**
 * COREX — MT5 bridge relay for hosts that challenge non-browser requests
 * (Cloudflare Worker, free plan)
 * ---------------------------------------------------------------------
 * Some free hosts (InfinityFree and friends) wrap EVERY request in a
 * JavaScript challenge: the browser solves it silently (aes.js sets a
 * __test cookie and reloads), but server-to-server clients — like the
 * MetaTrader 5 Expert Advisor — cannot execute JavaScript and are not
 * allowed to set Cookie/User-Agent headers, so the bridge API answers
 * them with an HTML challenge page and the account never links.
 *
 * This worker stands in the middle and solves the challenge for the EA:
 *
 *   MT5 EA  ⇄  mt5-bridge.<you>.workers.dev  ⇄  your-host/api/trade/bridge.php
 *
 * It forwards the EA's requests byte-for-byte (query string + JSON body)
 * to the ONE bridge URL configured below, attaches the solved __test
 * cookie, and passes the JSON answer back unchanged. It stores nothing
 * except the short-lived cookie in memory; the bridge's own per-account
 * Access-Key auth is completely unchanged.
 *
 * ── Deploy (2 minutes, free) ─────────────────────────────────────
 * 1. Create a free account at dash.cloudflare.com → Workers & Pages →
 *    Create application → Create Worker → name it (e.g. "mt5-bridge").
 * 2. Click Edit code → replace everything with THIS file's contents.
 * 3. At the top of the file set BRIDGE_URL to your site's bridge.php,
 *    e.g.  const BRIDGE_URL = 'https://am.infy.uk/chart/api/trade/bridge.php';
 * 4. Deploy → copy your worker URL: https://mt5-bridge.<you>.workers.dev
 * 5. Quick test: open that URL in a browser — you should see
 *    "CoreX MT5 bridge relay — OK".
 * 6. In MT5: Tools ▸ Options ▸ Expert Advisors ▸ Allow WebRequest for
 *    listed URL — add  https://mt5-bridge.<you>.workers.dev
 * 7. In the EA inputs set  BridgeURL = https://mt5-bridge.<you>.workers.dev
 *    (keep AccountID / AccessKey as before). The panel shows Online
 *    within a few seconds.
 */

/* The ONLY upstream this worker will talk to. SET IT BEFORE DEPLOYING. */
const BRIDGE_URL = ''; // e.g. 'https://am.infy.uk/chart/api/trade/bridge.php'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
/* InfinityFree's __test cookie is valid for 6h; re-solve a bit earlier. */
const COOKIE_TTL_MS = 5 * 60 * 60 * 1000;

/* isolate-local challenge cookie cache (per Cloudflare isolate) */
let cached = { cookie: null, at: 0 };

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* InfinityFree challenge: cookie = hex(AES-128-CBC-decrypt(c, key=a, iv=b))
 * where a/b/c are the three hex strings embedded in the challenge page.
 * WebCrypto's AES-CBC decrypt insists on PKCS#7 padding, so append one
 * extra block whose plaintext ends in valid padding (0x01) and keep only
 * the first decrypted block (the one we actually need). */
async function solveChallenge(html) {
  const nums = [...html.matchAll(/toNumbers\("([0-9a-fA-F]{32})"\)/g)].map((m) => m[1]);
  if (nums.length < 3) return null;
  const key = hexToBytes(nums[0]);
  const iv = hexToBytes(nums[1]);
  const ct = hexToBytes(nums[2]);
  const padPlain = new Uint8Array(16);
  padPlain[15] = 1;
  const keyImp = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt', 'decrypt']);
  const c2 = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ct }, keyImp, padPlain)).slice(0, 16);
  const full = new Uint8Array(32);
  full.set(ct, 0);
  full.set(c2, 16);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, keyImp, full));
  return bytesToHex(plain.slice(0, 16));
}

async function upstream(query, body, method, cookie) {
  const headers = { 'User-Agent': UA, Accept: '*/*' };
  if (cookie) headers.Cookie = '__test=' + cookie;
  if (method === 'POST') headers['Content-Type'] = 'application/json';
  return fetch(BRIDGE_URL + (query || ''), {
    method,
    headers,
    body: method === 'POST' && body ? body : undefined,
  });
}

export default {
  async fetch(request) {
    if (!BRIDGE_URL) {
      return new Response(
        'CoreX MT5 bridge relay — set BRIDGE_URL at the top of this worker first (see the deploy steps in the file header).\n',
        { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
      );
    }
    const url = new URL(request.url);
    const method = request.method === 'POST' ? 'POST' : 'GET';
    const query = url.search || '';

    /* friendly health check so the deploy test step works from a browser */
    if (method === 'GET' && !query) {
      return new Response('CoreX MT5 bridge relay — OK. The EA uses this URL as its BridgeURL.\n', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    const body = method === 'POST' ? await request.text() : null;

    let res = null;
    let text = '';
    /* try up to 3 times: challenge → solve → retry (cookie may expire mid-TTL) */
    for (let attempt = 0; attempt < 3; attempt++) {
      const fresh = cached.cookie && Date.now() - cached.at < COOKIE_TTL_MS ? cached.cookie : null;
      res = await upstream(query, body, method, fresh);
      text = await res.text();
      if (!(text.includes('/aes.js') && text.includes('toNumbers('))) break; // real answer
      const cookie = await solveChallenge(text);
      if (!cookie) break; // challenge format changed — pass it through as-is
      cached = { cookie, at: Date.now() };
    }

    const headers = new Headers();
    const ctype = res.headers.get('Content-Type') || 'application/json; charset=utf-8';
    headers.set('Content-Type', ctype.split(';')[0] + '; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    return new Response(text, { status: res.status, headers });
  },
};
