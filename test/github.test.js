import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePatch } from '../public/diff.js';
import { AuthError, classify, createGitHub, mergeOne, toPullRequest } from '../public/github.js';

const run = (conclusion, status = 'COMPLETED') => ({ __typename: 'CheckRun', name: 'ci', status, conclusion });
function node(over = {}, rollup = { state: 'SUCCESS', contexts: { nodes: [run('SUCCESS')] } }) {
  return {
    id: 'A', number: 1, title: 't', state: 'OPEN', isDraft: false, isCrossRepository: false, author: { login: 'ich' }, headRefOid: 'abc', baseRefName: 'main',
    mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null,
    repository: { name: 'r', nameWithOwner: 'o/r', viewerDefaultMergeMethod: 'MERGE' },
    commits: { nodes: [{ commit: { statusCheckRollup: rollup } }] }, ...over,
  };
}
const group = (...a) => classify(toPullRequest(node(...a))).group;

test('Einordnung', () => {
  assert.equal(group(), 'ready');
  assert.equal(group({}, null), 'untested');
  assert.equal(group({ isDraft: true }), 'draft');
  assert.equal(group({ mergeable: 'CONFLICTING' }), 'problem');
  assert.equal(group({ mergeable: 'UNKNOWN' }), 'running');
  assert.equal(group({ mergeStateStatus: 'BLOCKED' }), 'problem');
  assert.equal(group({ mergeStateStatus: 'BEHIND' }), 'problem');
  assert.equal(group({}, { state: 'PENDING', contexts: { nodes: [run(null, 'IN_PROGRESS')] } }), 'running');
  assert.equal(group({}, { state: 'FAILURE', contexts: { nodes: [run('FAILURE')] } }), 'problem');
  assert.equal(group({}, { state: 'WASNEUES', contexts: { nodes: [] } }), 'problem');
});

const suites = (...nodes) => ({ commits: { nodes: [{ commit: {
  statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [run('SUCCESS')] } }, checkSuites: { nodes },
} }] } });

test('PRs aus Forks sind nie bereit, auch nicht bei fehlender Angabe', () => {
  assert.equal(group({ isCrossRepository: true }), 'outside');
  assert.equal(group({ isCrossRepository: undefined }), 'outside');
  assert.equal(group({ isCrossRepository: true }, null), 'outside');
});

test('Grün heißt: wirklich gelaufen und nichts steht mehr aus', () => {
  assert.equal(group({}, { state: 'SUCCESS', contexts: { nodes: [run('SKIPPED')] } }), 'untested');
  assert.equal(group(suites({ status: 'QUEUED', workflowRun: { id: 1 } })), 'running');
  assert.equal(group(suites({ status: 'COMPLETED', conclusion: 'ACTION_REQUIRED', workflowRun: { id: 1 } })), 'problem');
  assert.equal(group(suites({ status: 'QUEUED', workflowRun: null })), 'ready');
  assert.equal(group({ reviewDecision: 'CHANGES_REQUESTED' }), 'problem');
});

test('Nicht lesbarer Teststatus gilt nie als "keine Tests"', async () => {
  const body = { data: { nodes: [node({}, null)] }, errors: [{ message: 'nope', path: ['nodes', 0, 'commits'] }] };
  const api = createGitHub('x', async () => new Response(JSON.stringify(body)));
  assert.equal(classify(await api.get('A')).group, 'problem');
});

function fake(...states) {
  const merged = [];
  return { merged, get: async () => toPullRequest(states.length > 1 ? states.shift() : states[0]), merge: async (p) => merged.push(p.id) };
}
const shown = toPullRequest(node());

test('Grün wird gemergt, auch wenn GitHub erst noch rechnet', async () => {
  const api = fake(node({ mergeable: 'UNKNOWN' }), node());
  await mergeOne(api, shown, { wait: 0 });
  assert.deepEqual(api.merged, ['A']);
});

test('Was sich seit der Anzeige geändert hat, wird nicht gemergt', async () => {
  for (const now of [
    node({ headRefOid: 'neu' }), node({ baseRefName: 'anders' }), node({ isCrossRepository: true }), node({ mergeable: 'CONFLICTING' }), node({ state: 'CLOSED' }),
    node({ mergeable: 'UNKNOWN' }), node({}, null), node({}, { state: 'PENDING', contexts: { nodes: [] } }),
  ]) {
    const api = fake(now);
    await assert.rejects(mergeOne(api, shown, { wait: 0, tries: 2 }));
    assert.deepEqual(api.merged, []);
  }
});

test('Ohne Tests nur mit ausdrücklicher Erlaubnis', async () => {
  const api = fake(node({}, null));
  await mergeOne(api, shown, { allowUntested: true });
  assert.deepEqual(api.merged, ['A']);
});

test('Merge schickt den geprüften Commit mit', async () => {
  let sent;
  const api = createGitHub('x', async (_, o) => {
    sent = JSON.parse(o.body).variables;
    return new Response(JSON.stringify({ data: { mergePullRequest: { pullRequest: { state: 'MERGED' } } } }));
  });
  await api.merge(shown);
  assert.deepEqual(sent, { id: 'A', oid: 'abc', method: 'MERGE' });
});

test('Trotzdem mergen geht bei laufenden Tests, aber nie bei roten, Konflikt oder neuem Commit', async () => {
  const running = { state: 'PENDING', contexts: { nodes: [run('SUCCESS'), run(null, 'IN_PROGRESS')] } };
  const ok = fake(node({}, running));
  await mergeOne(ok, shown, { force: true });
  assert.deepEqual(ok.merged, ['A']);
  for (const now of [
    node({}, { state: 'FAILURE', contexts: { nodes: [run('FAILURE'), run(null, 'IN_PROGRESS')] } }),
    node({}, { state: 'PENDING', contexts: { nodes: [run('FAILURE'), run(null, 'IN_PROGRESS')] } }),
    node({ mergeable: 'CONFLICTING' }, running), node({ headRefOid: 'neu' }, running), node({ isDraft: true }, running),
    node({ isCrossRepository: true }, running), node({ mergeable: 'UNKNOWN' }, running), node({}, null),
  ]) {
    const api = fake(now);
    await assert.rejects(mergeOne(api, shown, { force: true, wait: 0, tries: 2 }));
    assert.deepEqual(api.merged, []);
  }
});

test('Der schnelle Blick lässt Gemergtes weg und meldet eine lückenhafte Antwort als Fehler', async () => {
  const api = (...nodes) => createGitHub('x', async () => new Response(JSON.stringify({ data: { nodes } }), { headers: { 'x-ratelimit-remaining': '1200' } }));
  const good = api(node(), node({ id: 'B', state: 'MERGED' }));
  assert.equal(good.left(), Infinity);
  assert.deepEqual((await good.peek(['A', 'B'])).prs.map((p) => p.id), ['A']);
  assert.equal(good.left(), 1200);
  await assert.rejects(api(node(), null).peek(['A', 'B']), /nicht alles/);
});

test('Ein bewährter Token übersteht eine kurze Ablehnung, ein neuer wird sofort abgelehnt', async () => {
  let calls = 0;
  const api = (ok, retries) => createGitHub('x', async () => (++calls >= ok ? Response.json({ data: { viewer: { login: 'ich' } } }) : new Response('{}', { status: 401 })), retries);
  assert.equal(await api(3, [0, 0]).login(), 'ich');
  calls = 0;
  await assert.rejects(api(4, [0, 0]).login(), AuthError);
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(api(2).login(), AuthError);
  assert.equal(calls, 1);
});

test('Branch wird nur gelöscht, wenn ihn wirklich niemand mehr braucht', async () => {
  const gone = async (over = {}, branch = 'claude/x') => {
    let deleted = false;
    const now = {
      state: 'MERGED', isCrossRepository: false, headRefName: branch, headRefOid: 'abc',
      headRef: { id: 'REF', target: { oid: 'abc' }, associatedPullRequests: { totalCount: 0 } },
      repository: { defaultBranchRef: { name: 'main' }, pullRequests: { totalCount: 0 } }, ...over,
    };
    const api = createGitHub('x', async (_, o) => {
      if (JSON.parse(o.body).query.includes('deleteRef')) { deleted = true; return Response.json({ data: { deleteRef: {} } }); }
      return Response.json({ data: { node: now } });
    });
    assert.equal(await api.removeBranch({ id: 'A', branch }), deleted);
    return deleted;
  };
  const ref = { id: 'REF', target: { oid: 'abc' }, associatedPullRequests: { totalCount: 0 } };
  const repository = { defaultBranchRef: { name: 'main' }, pullRequests: { totalCount: 0 } };
  assert.equal(await gone(), true);
  for (const over of [
    { state: 'OPEN' }, { state: 'CLOSED' }, { isCrossRepository: true }, { headRef: null }, { headRefName: 'anders' },
    { headRef: { ...ref, target: { oid: 'neu' } } }, { headRef: { ...ref, associatedPullRequests: { totalCount: 1 } } },
    { repository: { ...repository, pullRequests: { totalCount: 1 } } }, { repository: { ...repository, defaultBranchRef: { name: 'claude/x' } } },
  ]) assert.equal(await gone(over), false, JSON.stringify(over));
  for (const branch of ['main', 'develop', 'staging', 'release/2.0']) assert.equal(await gone({}, branch), false, branch);
});

test('Änderungen einer Datei bekommen die richtigen Zeilennummern', () => {
  const lines = parsePatch('@@ -10,3 +10,3 @@ function a() {\n gleich\n-alt\n+neu\n+-- mehr\n ende\n\\ No newline at end of file');
  assert.deepEqual(lines.map((l) => [l.kind, l.number, l.text]), [
    ['hunk', null, 'function a() {'], ['same', 10, 'gleich'], ['del', 11, 'alt'], ['add', 11, 'neu'], ['add', 12, '-- mehr'], ['same', 13, 'ende'],
    ['note', null, 'Kein Zeilenumbruch am Ende der Datei'],
  ]);
});
