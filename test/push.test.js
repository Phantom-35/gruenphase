import test from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, fromB64, toB64, validSubscription, vapidHeader } from '../worker/webpush.js';
import { expiryText, parseExpiry, stage } from '../public/expiry.js';
import { findNews, toMessages } from '../worker/notify.js';

const ec = (name, use) => ({ algo: { name, namedCurve: 'P-256' }, use });
async function pair(pub, priv) {
  const { algo, use } = ec('ECDH', ['deriveBits']);
  const raw = fromB64(pub);
  const jwk = { kty: 'EC', crv: 'P-256', x: toB64(raw.slice(1, 33)), y: toB64(raw.slice(33)) };
  return {
    publicKey: await crypto.subtle.importKey('jwk', jwk, algo, true, []),
    privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: priv }, algo, true, use),
  };
}

test('Verschlüsselung entspricht dem Beispiel aus RFC 8291', async () => {
  const keys = await pair('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
  const out = await encrypt('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { keys, salt: fromB64('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(toB64(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('Absendernachweis ist gültig signiert', async () => {
  const { algo, use } = ec('ECDSA', ['sign', 'verify']);
  const k = await crypto.subtle.generateKey(algo, true, use);
  const header = await vapidHeader('https://web.push.apple.com/abc', await crypto.subtle.exportKey('jwk', k.privateKey), 'https://example.com');
  const [, body, claims, sig] = /t=([\w-]+\.([\w-]+))\.([\w-]+),/.exec(header);
  assert.equal(JSON.parse(new TextDecoder().decode(fromB64(claims))).aud, 'https://web.push.apple.com');
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k.publicKey, fromB64(sig), new TextEncoder().encode(body)));
});

test('Nur echte Push-Dienste sind erlaubt', () => {
  const keys = { p256dh: toB64(new Uint8Array(65)), auth: toB64(new Uint8Array(16)) };
  for (const ok of ['https://web.push.apple.com/x', 'https://fcm.googleapis.com/x']) assert.ok(validSubscription({ endpoint: ok, keys }));
  for (const bad of ['http://web.push.apple.com/x', 'https://web.push.apple.com.evil.de/x', 'https://evilpush.apple.com/x', 'https://localhost/x', 'https://web.push.apple.com:8443/x', 'https://a@web.push.apple.com/x', '']) {
    assert.ok(!validSubscription({ endpoint: bad, keys }), bad);
  }
  assert.ok(!validSubscription(null));
  assert.ok(!validSubscription({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'AA', auth: 'AA' } }));
});

const pr = (id, over = {}) => ({
  id, number: 1, title: `T${id}`, repoName: 'r', base: 'main', headOid: 'a', draft: false, outside: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN',
  rollup: 'SUCCESS', checks: [{ state: 'ok' }], ...over,
});
const running = { rollup: 'PENDING', checks: [{ state: 'running' }] };
const red = { rollup: 'FAILURE', checks: [{ state: 'failed' }] };

test('Jedes Ergebnis wird genau einmal gemeldet', () => {
  let r = findNews(null, [pr('A')]);
  assert.equal(r.news.length, 0, 'erster Lauf merkt nur');
  r = findNews(r.seen, [pr('A'), pr('B', running)]);
  assert.equal(r.news.length, 0);
  r = findNews(r.seen, [pr('A'), pr('B')]);
  assert.deepEqual(r.news.map((n) => n.pr.id), ['B']);
  assert.equal(r.ready, 2);
  r = findNews(r.seen, [pr('B', { mergeable: 'UNKNOWN' })]);
  r = findNews(r.seen, [pr('B')]);
  assert.equal(r.news.length, 0, 'kurzes Nachrechnen meldet nicht doppelt');
  r = findNews(r.seen, [], true);
  r = findNews(r.seen, [pr('B')]);
  assert.equal(r.news.length, 0, 'unvollständige Liste vergisst nichts');
  r = findNews(r.seen, [pr('B', { headOid: 'b', ...red })]);
  assert.equal(r.news[0].group, 'problem');
  r = findNews(r.seen, [pr('B', { headOid: 'b' })]);
  assert.equal(r.news[0].group, 'ready');
});

test('PRs von außen und nicht lesbare lösen nichts aus', () => {
  assert.equal(findNews([], [pr('A', { outside: true }), pr('B', { unreadable: true })]).news.length, 0);
});

test('Mehrere Ergebnisse kommen gebündelt', () => {
  const { news, ready } = findNews([], [pr('A'), pr('B'), pr('C', red)]);
  const m = toMessages(news, ready);
  assert.deepEqual(m.map((x) => x.title), ['2 Pull Requests sind grün', 'r #1: Test fehlgeschlagen']);
  assert.equal(m[0].ready, 2);
});

test('Ablauf des Tokens: Datum, Stufen und Text', () => {
  assert.equal(parseExpiry('2027-01-22 12:00:00 UTC'), '2027-01-22T12:00:00.000Z');
  assert.equal(parseExpiry('2027-01-22 13:00:00 +0100'), '2027-01-22T12:00:00.000Z');
  for (const bad of [null, '', 'morgen', '2027-99-22 12:00:00 UTC']) assert.equal(parseExpiry(bad), null);
  const end = '2027-01-22T12:00:00.000Z';
  const at = (d) => Date.parse(end) - d * 86400000;
  assert.deepEqual([30, 7.1, 7, 3, 1, 0.1, -1].map((d) => stage(end, at(d))), [null, null, 7, 3, 1, 1, 1]);
  assert.equal(stage(null), null);
  assert.deepEqual([7, 1, 0.1, -1].map((d) => expiryText(end, at(d))), [
    'Dein GitHub-Token läuft in 7 Tagen ab', 'Dein GitHub-Token läuft morgen ab', 'Dein GitHub-Token läuft heute ab', 'Dein GitHub-Token ist abgelaufen']);
});
