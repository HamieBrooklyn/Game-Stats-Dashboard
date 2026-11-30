// Watch tokens: the collector gives a signed-in person a short-lived token for one game, and the relay checks it
// before letting their browser watch that game. HMAC-SHA256 with the key both share (OBSERVE_VIEW_KEY on the Mac,
// VIEW_KEY on Cloudflare). WebCrypto only, so the same file runs in the Worker and in Node.
//
// A token is "<payload>.<signature>", both base64url; the payload is { g: universe id, e: expiry (unix s), w: who }.

const encoder = new TextEncoder();

function base64url(bytes) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(text) {
  const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  return Uint8Array.from(plain, (char) => char.charCodeAt(0));
}

const keys = new Map(); // secret -> CryptoKey
async function keyFor(secret) {
  if (!keys.has(secret)) {
    keys.set(secret, await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
  }
  return keys.get(secret);
}

export async function signToken(secret, { universe, who = '', seconds = 3600, now = Date.now() / 1000 }) {
  if (!secret) throw new Error('no key');
  const payload = base64url(encoder.encode(JSON.stringify({ g: String(universe), e: Math.floor(now + seconds), w: String(who).slice(0, 60) })));
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await keyFor(secret), encoder.encode(payload)));
  return `${payload}.${base64url(signature)}`;
}

// The token's payload when it's signed with `secret`, for `universe` and not expired; else null
export async function checkToken(secret, token, universe, now = Date.now() / 1000) {
  if (!secret || typeof token !== 'string' || token.length > 600) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await keyFor(secret), fromBase64url(signature), encoder.encode(payload));
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    if (String(data.g) !== String(universe) || !(data.e > now)) return null;
    return data;
  } catch {
    return null;
  }
}
