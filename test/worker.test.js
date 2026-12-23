// Der ganze Server mit echter SQLite-Datenbank, nachgestellt sind nur GitHub und der Push-Dienst.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { check } from '../worker/index.js';
import { toB64 } from '../worker/webpush.js';

const green = {
  id: 'PR_1', number: 7, title: 'Neue Suche', state: 'OPEN', isDraft: false, isCrossRepository: false, headRefOid: 'a'.repeat(40), headRefName: 'claude/suche', baseRefName: 'main',
  mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null, repository: { name: 'r', nameWithOwner: 'o/r', viewerDefaultMergeMethod: 'MERGE' },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }] } } } }] },
};

function d1() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../worker/migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const prepare = (sql) => {
    let args = [];
    const self = {
      bind(...a) { args = a; return self; },
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      first: async () => db.prepare(sql).get(...args) ?? null,
      run: async () => db.prepare(sql).run(...args),
    };
    return self;
  };
  return { prepare, batch: async (all) => { for (const s of all) await s.run(); }, row: () => db.prepare('SELECT * FROM account').get(), devices: () => db.prepare('SELECT * FROM device').all().length };
}

async function setup(t, now) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const device = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const world = { login: 'Ich', expiry: null, status: 200, pushStatus: 201, pushes: 0, prs: [] };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith('https://web.push.apple.com/')) { world.pushes++; return new Response('', { status: world.pushStatus }); }
    assert.equal(url, 'https://api.github.com/graphql');
    if (world.status !== 200) return new Response('{}', { status: world.status });
    const { variables } = JSON.parse(init.body);
    if (variables?.ids) return Response.json({ data: { nodes: variables.ids.map((id) => world.prs.find((p) => p.id === id) ?? null) } });
    const nodes = [{ nameWithOwner: 'o/r', viewerPermission: 'ADMIN', pullRequests: { nodes: world.prs.filter((p) => p.state === 'OPEN').map(({ id }) => ({ id })) } }];
    return Response.json({ data: { viewer: { login: world.login, avatarUrl: '', repositories: { pageInfo: { hasNextPage: false }, nodes } } } },
      { headers: world.expiry ? { 'github-authentication-token-expiration': world.expiry } : {} });
  });
  t.mock.method(console, 'log', () => {});
  const env = { DB: d1(), ALLOWED_LOGIN: 'ich', VAPID_KEY: JSON.stringify({ kty, crv, x, y, d }), TOKEN_KEY: toB64(new Uint8Array(32).fill(7)) };
  const subscription = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: toB64(await crypto.subtle.exportKey('raw', device.publicKey)), auth: toB64(new Uint8Array(16)) } };
  const call = async (method, extra = {}) => {
    const body = JSON.stringify({ subscription, ...extra });
    const res = await worker.fetch(new Request('https://app/api/push', { method, body, headers: { Authorization: 'Bearer ghp_geheimgeheim', 'Content-Length': String(body.length) } }), env);
    return { status: res.status, ...(await res.json()) };
  };
  const run = async (at) => { t.mock.timers.setTime(+new Date(at)); const before = world.pushes; await check(env); return world.pushes - before; };
  return { env, world, call, run };
}

test('Erinnerung 7, 3 und 1 Tag vorher, je einmal und nur tagsüber', async (t) => {
  const { env, world, call, run } = await setup(t, '2027-01-01T10:00:00Z');
  world.expiry = '2027-01-31 12:00:00 UTC';
  assert.deepEqual(await call('POST'), { status: 200, ok: true, expires: '2027-01-31T12:00:00.000Z' });
  assert.ok(!env.DB.row().token.includes('geheim'));
  assert.equal(await run('2027-01-20T10:00:00Z'), 0);
  assert.equal(await run('2027-01-25T02:00:00Z'), 0, 'nachts nicht');
  assert.equal(await run('2027-01-25T08:00:00Z'), 1, 'morgens nachgeholt');
  assert.equal(await run('2027-01-25T08:01:00Z'), 0);
  assert.equal(await run('2027-01-28T12:30:00Z'), 1);
  assert.equal(await run('2027-01-30T12:30:00Z'), 1);
  assert.equal(await run('2027-01-31T10:00:00Z'), 0);
  world.expiry = '2027-04-30 12:00:00 UTC';
  await call('POST');
  assert.equal(await run('2027-01-31T10:05:00Z'), 0, 'neuer Token, Ruhe');
  assert.equal(await run('2027-04-24T10:00:00Z'), 1);
});

test('Abgelaufener Token: eine Mitteilung, Token gelöscht, Gerät bleibt', async (t) => {
  const { env, world, call, run } = await setup(t, '2027-01-01T10:00:00Z');
  await call('POST');
  world.status = 401;
  for (let i = 0; i < 4; i++) assert.equal(await run(`2027-01-31T12:5${i}:00Z`), 0, 'ein Aussetzer zählt noch nicht');
  assert.equal(await run('2027-01-31T13:00:00Z'), 1);
  assert.equal(env.DB.row(), undefined);
  assert.equal(env.DB.devices(), 1);
  assert.equal(await run('2027-01-31T13:01:00Z'), 0);
  world.status = 200;
  assert.equal((await call('POST')).status, 200);
});

test('Token ohne Ablauf wird nie angemahnt, fremde Konten werden abgelehnt, Ausschalten löscht alles', async (t) => {
  const { env, world, call, run } = await setup(t, '2027-01-01T10:00:00Z');
  assert.equal((await call('POST', { hello: true })).expires, null);
  assert.equal(world.pushes, 1);
  assert.equal(await run('2030-01-01T10:00:00Z'), 0);
  world.login = 'fremd';
  assert.equal((await call('POST')).status, 403);
  assert.equal((await call('DELETE')).status, 403);
  world.login = 'Ich';
  assert.equal((await call('DELETE')).status, 200);
  assert.deepEqual([env.DB.row(), env.DB.devices()], [undefined, 0]);
});

test('Abgemeldetes Gerät wird samt Token entfernt', async (t) => {
  const { env, world, call } = await setup(t, '2027-01-01T10:00:00Z');
  world.pushStatus = 410;
  assert.equal((await call('POST', { hello: true })).status, 502);
  assert.deepEqual([env.DB.row(), env.DB.devices()], [undefined, 0]);
});

test('Scheitert die Testmitteilung, bleibt kein Token auf dem Server', async (t) => {
  const { env, world, call } = await setup(t, '2027-01-01T10:00:00Z');
  t.mock.method(console, 'error', () => {});
  world.pushStatus = 503;
  assert.equal((await call('POST', { hello: true })).status, 502);
  assert.equal(env.DB.row(), undefined);
  assert.equal(env.DB.devices(), 0);
});

test('Kurze Ablehnungen durch GitHub löschen den Token nicht, ein erreichtes Ablaufdatum sofort', async (t) => {
  const { env, world, call, run } = await setup(t, '2027-01-01T10:00:00Z');
  world.expiry = '2027-03-31 12:00:00 UTC';
  await call('POST');
  for (let round = 0; round < 3; round++) {
    world.status = 401;
    for (let i = 0; i < 4; i++) assert.equal(await run('2027-01-02T10:00:00Z'), 0);
    world.status = 200;
    await run('2027-01-02T10:10:00Z');
    assert.equal(env.DB.row().denied, 0);
  }
  world.status = 401;
  assert.equal(await run('2027-03-31T12:01:00Z'), 1);
  assert.equal(env.DB.row(), undefined);
});

test('Kommt eine Mitteilung nicht an, versucht es die nächste Prüfung noch einmal', async (t) => {
  const { world, call, run } = await setup(t, '2027-01-01T10:00:00Z');
  t.mock.method(console, 'error', () => {});
  await call('POST');
  await run('2027-01-01T10:01:00Z');
  world.prs = [green];
  world.pushStatus = 503;
  assert.equal(await run('2027-01-01T10:02:00Z'), 1);
  assert.equal(await run('2027-01-01T10:03:00Z'), 1, 'noch ein Versuch');
  world.pushStatus = 201;
  assert.equal(await run('2027-01-01T10:04:00Z'), 1);
  assert.equal(await run('2027-01-01T10:05:00Z'), 0, 'angekommen, Ruhe');
});
