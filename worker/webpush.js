// Web Push ohne Fremdpaket: Verschlüsselung nach RFC 8291, Absendernachweis (VAPID) nach RFC 8292.
const enc = new TextEncoder();
export const toB64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}
const rawPublic = (jwk) => concat(Uint8Array.of(4), fromB64(jwk.x), fromB64(jwk.y));
export const vapidPublicKey = (jwk) => toB64(rawPublic(jwk));

export async function encrypt(text, { p256dh, auth }, { keys, salt = crypto.getRandomValues(new Uint8Array(16)) } = {}) {
  const own = keys ?? await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ownPublic = new Uint8Array(await crypto.subtle.exportKey('raw', own.publicKey));
  const theirPublic = fromB64(p256dh);
  const theirs = await crypto.subtle.importKey('raw', theirPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, own.privateKey, 256));
  const ikm = await hkdf(fromB64(auth), shared, concat(enc.encode('WebPush: info\0'), theirPublic, ownPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(text), Uint8Array.of(2))));
  return concat(salt, Uint8Array.of(0, 0, 16, 0, ownPublic.length), ownPublic, sealed);
}

export async function vapidHeader(endpoint, jwk, subject, now = Date.now()) {
  const part = (o) => toB64(enc.encode(JSON.stringify(o)));
  const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const { kty, crv, x, y, d } = jwk;
  const key = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(body));
  return `vapid t=${body}.${toB64(sig)}, k=${vapidPublicKey(jwk)}`;
}

// Nur echte Push-Dienste, damit niemand den Server an beliebige Adressen schicken kann.
const HOSTS = [/^web\.push\.apple\.com$/, /\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
export function validSubscription(s) {
  try {
    const url = new URL(s.endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && s.endpoint.length < 1000 && HOSTS.some((h) => h.test(url.hostname))
      && fromB64(s.keys.p256dh).length === 65 && fromB64(s.keys.auth).length === 16;
  } catch {
    return false;
  }
}

// Ergebnis: 'ok', 'gone' (Gerät abgemeldet) oder 'failed'
export async function sendPush(device, message, jwk, subject, fetchFn = (...a) => fetch(...a)) {
  const res = await fetchFn(device.endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Authorization: await vapidHeader(device.endpoint, jwk, subject),
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '43200', Urgency: 'high',
    },
    body: await encrypt(JSON.stringify(message), device),
    signal: AbortSignal.timeout(10000),
  });
  if (res.ok) return 'ok';
  if (res.status === 404 || res.status === 410) return 'gone';
  console.error(JSON.stringify({ event: 'push_failed', host: new URL(device.endpoint).hostname, status: res.status, reason: (await res.text()).slice(0, 200) }));
  return 'failed';
}
