// Der ganze Server mit echter SQLite-Datenbank, nachgestellt sind nur GitHub und der Push-Dienst.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { check } from '../worker/index.js';
import { toB64 } from '../worker/webpush.js';

const running = { statusCheckRollup: { state: 'PENDING', contexts: { nodes: [{ __typename: 'CheckRun', name: 'ci', status: 'IN_PROGRESS', conclusion: null }] } } };
const red = { statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }] } } };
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
  return { prepare, batch: async (all) => { for (const s of all) await s.run(); }, row: () => db.prepare('SELECT * FROM account').get(), devices: () => db.prepare('SELECT * FROM device').all().length, waiting: () => db.prepare('SELECT * FROM waiting').all() };
}

async function setup(t, now) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const device = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const world = { login: 'Ich', expiry: null, status: 200, pushStatus: 201, pushes: 0, prs: [], deny: 0, merges: [], deleted: [], sent: [], refuse: false };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith('https://web.push.apple.com/')) { world.pushes++; return new Response('', { status: world.pushStatus }); }
    assert.equal(url, 'https://api.github.com/graphql');
    if (world.deny > 0) { world.deny--; return new Response('{}', { status: 401 }); }
    if (world.status !== 200) return new Response('{}', { status: world.status });
    const { query, variables } = JSON.parse(init.body);
    if (query.includes('mergePullRequest')) {
      const pr = world.prs.find((p) => p.id === variables.id);
      if (world.refuse || pr.headRefOid !== variables.oid) return Response.json({ data: { mergePullRequest: null }, errors: [{ message: 'nein' }] });
      pr.state = 'MERGED';
      world.merges.push(pr.id);
      return Response.json({ data: { mergePullRequest: { pullRequest: { state: 'MERGED' } } } });
    }
    if (query.includes('deleteRef')) { world.deleted.push(variables.id); return Response.json({ data: { deleteRef: {} } }); }
    if (query.includes('headRef {')) {
      const pr = world.prs.find((p) => p.id === variables.id);
      return Response.json({ data: { node: { ...pr, headRef: { id: `ref-${pr.id}`, target: { oid: pr.headRefOid }, associatedPullRequests: { totalCount: 0 } }, repository: { defaultBranchRef: { name: 'main' }, pullRequests: { totalCount: 0 } } } } });
    }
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
  const run = async (at) => { t.mock.timers.setTime(+new Date(at)); const before = world.pushes; await check(env, [0, 0, 0]); return world.pushes - before; };
  const wait = async (method, body) => {
    const text = JSON.stringify(body);
    const res = await worker.fetch(new Request('https://app/api/waiting', { method, body: text, headers: { Authorization: 'Bearer ghp_geheimgeheim', ...(text && { 'Content-Length': String(text.length) }) } }), env);
    return { status: res.status, ...(await res.json()) };
  };
  return { env, world, call, run, wait };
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
  assert.equal(await run('2027-01-31T13:00:00Z'), 1);
  assert.match(env.DB.row().token, /^\.\.\d+$/, 'vom Token bleibt nichts übrig');
  assert.equal(env.DB.devices(), 1);
  assert.equal(await run('2027-01-31T13:01:00Z'), 0);
  world.status = 200;
  assert.equal((await call('POST')).status, 200);
});

test('Token ohne Ablauf wird nie angemahnt, fremde Konten werden abgelehnt, Ausschalten löscht alles', async (t) => {
  const { env, world, call, run } = await setup(t, '2027-01-01T10:00:00Z');
  assert.equal((await call('POST', { hello: true })).expires, null);
  assert.equal(world.pushes, 1);
  assert.equal(await run('2027-03-31T10:00:00Z'), 0);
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

test('Eine kurze Ablehnung durch GitHub löscht den Token nicht', async (t) => {
  const { env, world, call, run } = await setup(t, '2027-01-01T10:00:00Z');
  await call('POST');
  world.deny = 3;
  assert.equal(await run('2027-01-02T10:00:00Z'), 0);
  assert.equal(world.deny, 0);
  assert.ok(env.DB.row());
  world.deny = 4;
  assert.equal(await run('2027-01-02T10:01:00Z'), 1);
  assert.match(env.DB.row().token, /^\.\./);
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

const pull = (over = {}, commit = null) => ({ ...structuredClone(green), ...over, ...(commit && { commits: { nodes: [{ commit }] } }) });
const mark = (pr, over = {}) => ({ id: pr.id, oid: pr.headRefOid, base: pr.baseRefName, cleanup: true, ...over });

test('Vorgemerkt: wartet auf Grün, mergt dann genau einmal und räumt den Branch weg', async (t) => {
  const { env, world, call, run, wait } = await setup(t, '2027-01-01T10:00:00Z');
  await call('POST');
  world.prs = [pull({}, running)];
  await run('2027-01-01T10:01:00Z');
  assert.equal((await wait('POST', mark(green))).status, 200);
  assert.deepEqual((await wait('GET')).waiting, [{ id: 'PR_1', oid: green.headRefOid }]);
  assert.equal(await run('2027-01-01T10:02:00Z'), 0);
  assert.deepEqual(world.merges, []);
  world.prs = [pull()];
  assert.equal(await run('2027-01-01T10:03:00Z'), 1, 'nur „ist gemergt“, nicht auch „ist grün“');
  assert.deepEqual([world.merges, world.deleted, env.DB.waiting()], [['PR_1'], ['ref-PR_1'], []]);
  assert.equal(await run('2027-01-01T10:04:00Z'), 0);
});

test('Vorgemerkt: neuer Commit, anderes Ziel, Rot, Konflikt und Fork werden nie gemergt', async (t) => {
  const { env, world, call, run, wait } = await setup(t, '2027-01-01T10:00:00Z');
  await call('POST');
  await run('2027-01-01T10:00:30Z');
  const cases = [pull({ headRefOid: 'b'.repeat(40) }), pull({ baseRefName: 'live' }), pull({}, red), pull({ mergeable: 'CONFLICTING' }), pull({ isCrossRepository: true })];
  for (const [i, pr] of cases.entries()) {
    world.prs = [pr];
    await wait('POST', mark(green));
    assert.equal(await run(`2027-01-01T10:0${i + 1}:00Z`), 1, `Fall ${i}`);
    assert.deepEqual([world.merges, env.DB.waiting()], [[], []], `Fall ${i}`);
    world.prs = [];
    await run(`2027-01-01T10:0${i + 1}:30Z`);
  }
});

test('Vorgemerkt: abbrechen, aufgeben und mit den Mitteilungen löschen', async (t) => {
  const { env, world, call, run, wait } = await setup(t, '2027-01-01T10:00:00Z');
  assert.equal((await wait('POST', mark(green))).status, 409, 'ohne Mitteilungen hat der Server keinen Token');
  await call('POST');
  await run('2027-01-01T10:00:30Z');
  assert.equal((await wait('POST', { id: 'x', oid: 'kurz', base: 'main' })).status, 400);
  world.login = 'fremd';
  for (const m of ['GET', 'POST', 'DELETE']) assert.equal((await wait(m, m === 'GET' ? undefined : mark(green))).status, 403);
  world.login = 'Ich';
  await wait('POST', mark(green));
  await wait('DELETE', mark(green));
  world.prs = [pull()];
  await run('2027-01-01T10:01:00Z');
  assert.deepEqual(world.merges, []);
  world.refuse = true;
  await wait('POST', mark(green));
  let pushes = 0;
  for (let i = 2; i < 9; i++) pushes += await run(`2027-01-01T10:0${i}:00Z`);
  assert.deepEqual([pushes, env.DB.waiting(), world.merges], [1, [], []], 'gibt nach fünf Versuchen auf und sagt es');
  world.prs = [pull({}, running)];
  await wait('POST', mark(green));
  assert.equal(await run('2027-01-05T10:00:00Z'), 1, 'nach drei Tagen');
  await wait('POST', mark(green));
  await call('DELETE');
  assert.deepEqual(env.DB.waiting(), []);
});

test('Im selben Repo wird pro Minute nur einer gemergt', async (t) => {
  const { world, call, run, wait } = await setup(t, '2027-01-01T10:00:00Z');
  await call('POST');
  world.prs = [pull(), pull({ id: 'PR_2', number: 8 })];
  for (const pr of world.prs) await wait('POST', mark(pr, { cleanup: false }));
  await run('2027-01-01T10:01:00Z');
  assert.deepEqual(world.merges, ['PR_1']);
  await run('2027-01-01T10:02:00Z');
  assert.deepEqual([world.merges, world.deleted], [['PR_1', 'PR_2'], []]);
});

test('Ausgeblendete Repos melden auf diesem Gerät nichts', async (t) => {
  const { world, call, run } = await setup(t, '2027-01-01T10:00:00Z');
  await call('POST', { muted: ['o/r'] });
  await run('2027-01-01T10:01:00Z');
  world.prs = [pull()];
  assert.equal(await run('2027-01-01T10:02:00Z'), 0);
  await call('POST');
  world.prs = [pull({ id: 'PR_2' })];
  assert.equal(await run('2027-01-01T10:03:00Z'), 0, 'eine alte App ohne die Angabe ändert nichts');
  await call('POST', { muted: [] });
  world.prs = [pull({ id: 'PR_3' })];
  assert.equal(await run('2027-01-01T10:04:00Z'), 1);
});

test('Löschfrist: 90 Tage nach dem letzten Öffnen ist alles weg, vorher nichts', async (t) => {
  const { env, world, call, run, wait } = await setup(t, '2027-01-01T10:00:00Z');
  await call('POST');
  await wait('POST', mark(green));
  world.prs = [pull({}, running)];
  await run('2027-03-01T10:00:00Z');
  await wait('POST', mark(green));
  t.mock.timers.setTime(+new Date('2027-03-20T10:00:00Z'));
  await call('POST'); // App geöffnet, die Frist beginnt neu
  assert.equal(env.DB.devices(), 1);
  await wait('POST', mark(green));
  await run('2027-03-21T10:00:00Z');
  world.prs = [];
  await run('2027-06-18T09:59:00Z');
  assert.ok(env.DB.row().token.length > 40, 'am letzten Tag läuft noch alles');
  assert.equal(await run('2027-06-18T10:01:00Z'), 1, 'sagt einmal Bescheid');
  assert.deepEqual([env.DB.row(), env.DB.devices(), env.DB.waiting()], [undefined, 0, []]);
  assert.equal(await run('2027-06-18T10:02:00Z'), 0);
  await call('POST');
  world.prs = [pull({ id: 'PR_9' }, running)];
  await run('2027-06-19T10:00:00Z');
  world.prs = [pull({ id: 'PR_9' })];
  assert.equal(await run('2027-06-19T10:01:00Z'), 1, 'nach dem Öffnen kommen wieder Mitteilungen');
});

test('Löschfrist: gilt auch für Geräte, deren Token abgelaufen ist, dann ohne Mitteilung', async (t) => {
  const { env, world, call, run, wait } = await setup(t, '2027-01-01T10:00:00Z');
  await call('POST');
  world.status = 401;
  await run('2027-02-01T10:00:00Z');
  assert.equal(env.DB.devices(), 1);
  world.status = 200;
  assert.equal((await wait('POST', mark(green))).status, 409, 'ohne Token lässt sich nichts vormerken');
  assert.equal(await run('2027-04-02T10:00:00Z'), 0);
  assert.deepEqual([env.DB.row(), env.DB.devices()], [undefined, 0]);
});

test('Löschfrist: ein Token von vor der Umstellung bekommt ab jetzt 90 Tage', async (t) => {
  const { env, call, run } = await setup(t, '2027-01-01T10:00:00Z');
  await call('POST');
  const [iv, data] = env.DB.row().token.split('.');
  await env.DB.prepare('UPDATE account SET token = ?').bind(`${iv}.${data}`).run();
  await run('2027-06-01T10:00:00Z');
  assert.equal(env.DB.row().token, `${iv}.${data}.${Date.parse('2027-06-01T10:00:00Z')}`);
  await run('2027-08-29T10:00:00Z');
  assert.ok(env.DB.row());
  await run('2027-08-30T10:01:00Z');
  assert.equal(env.DB.row(), undefined);
});
