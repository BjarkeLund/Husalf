// Web Push: VAPID (RFC 8292) and message encryption (RFC 8291, aes128gcm).
const utf8 = new TextEncoder();
const EC = { name: 'ECDH', namedCurve: 'P-256' };

export const b64u = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const unb64u = (text) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function hkdf(salt, secret, info, length) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const params = { name: 'HKDF', hash: 'SHA-256', salt, info };
  return new Uint8Array(await crypto.subtle.deriveBits(params, key, length * 8));
}

// `fixed` lets the tests supply the RFC's example key pair and salt.
export async function encrypt(text, keys, fixed = {}) {
  const uaPublic = unb64u(keys.p256dh);
  const pair = fixed.pair ?? (await crypto.subtle.generateKey(EC, true, ['deriveBits']));
  const salt = fixed.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const peer = await crypto.subtle.importKey('raw', uaPublic, EC, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, pair.privateKey, 256));
  const ikm = await hkdf(unb64u(keys.auth), shared, concat(utf8.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, utf8.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, utf8.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plain = concat(utf8.encode(text), new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  return concat(salt, new Uint8Array([0, 0, 16, 0, asPublic.length]), asPublic, cipher);
}

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };

export async function createVapid() {
  const pair = await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']);
  return {
    publicKey: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey),
  };
}

export async function authorization(vapid, endpoint, subject, now) {
  const part = (value) => b64u(utf8.encode(JSON.stringify(value)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject };
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`;
  const key = await crypto.subtle.importKey('jwk', vapid.privateJwk, ECDSA, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8.encode(unsigned));
  return `vapid t=${unsigned}.${b64u(signature)}, k=${vapid.publicKey}`;
}

// Only real push services, so the worker can't be used to call other addresses.
const HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

export function validSubscription(sub) {
  try {
    const url = new URL(sub.endpoint);
    return url.protocol === 'https:' && HOSTS.test(url.hostname) && sub.endpoint.length < 1000 &&
      unb64u(sub.keys.p256dh).length === 65 && unb64u(sub.keys.auth).length === 16;
  } catch {
    return false;
  }
}

// Returns 'ok', 'gone' (remove the subscription) or 'error'.
export async function send(vapid, sub, message, subject) {
  try {
    const response = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await authorization(vapid, sub.endpoint, subject, Date.now()),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '43200',
        Urgency: 'high',
      },
      body: await encrypt(JSON.stringify(message), sub.keys),
    });
    if (response.ok) return 'ok';
    console.error('push failed', response.status, (await response.text()).slice(0, 200));
    return response.status === 404 || response.status === 410 ? 'gone' : 'error';
  } catch (error) {
    console.error('push failed', String(error));
    return 'error';
  }
}
