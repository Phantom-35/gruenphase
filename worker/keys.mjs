// Erzeugt die beiden Secrets. Nur einmal beim Einrichten, siehe README.
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
console.log(JSON.stringify({
  VAPID_KEY: JSON.stringify({ kty, crv, x, y, d }),
  TOKEN_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
}));
