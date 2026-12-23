import test from 'node:test';
import assert from 'node:assert/strict';
import { advise, claudePrompt, claudeUrl } from '../public/advice.js';
import { closeOne, createGitHub, rerunFailed, toPullRequest } from '../public/github.js';

function pull(conclusion = 'FAILURE', over = {}, actions = true) {
  return toPullRequest({
    id: 'A', number: 7, title: 't', url: 'https://github.com/o/r/pull/7', state: 'OPEN', isDraft: false, isCrossRepository: false, headRefName: 'claude/x', baseRefName: 'main', headRefOid: 'abc',
    mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null, repository: { name: 'r', nameWithOwner: 'o/r', viewerDefaultMergeMethod: 'MERGE' },
    commits: { nodes: [{ commit: {
      checkSuites: { nodes: [{ status: 'COMPLETED', conclusion, workflowRun: actions ? { id: 'W', databaseId: 42 } : null }] },
      statusCheckRollup: { state: conclusion === 'SUCCESS' ? 'SUCCESS' : 'FAILURE', contexts: { nodes: [{ __typename: 'CheckRun', name: 'unit\ntests', status: 'COMPLETED', conclusion, detailsUrl: 'https://github.com/o/r/runs/1' }] } },
    } }] }, ...over,
  });
}

test('Empfehlung passt zur Ursache', () => {
  assert.equal(advise(pull()).primary, 'claude');
  assert.deepEqual(advise(pull()).others, ['rerun', 'close']);
  assert.equal(advise(pull('CANCELLED')).primary, 'rerun');
  assert.equal(advise(pull('FAILURE', {}, false)).others.includes('rerun'), false);
  assert.equal(advise(pull('SUCCESS')).primary, null);
  assert.equal(advise(pull('SUCCESS', { mergeable: 'CONFLICTING' })).primary, 'claude');
  assert.equal(advise(pull('FAILURE', { isCrossRepository: true })).primary, null);
});

test('Veralteter Branch: selbst aktualisieren, auch ohne Claude', () => {
  const old = pull('SUCCESS', { mergeStateStatus: 'BEHIND' });
  assert.deepEqual([advise(old).primary, advise(old).others], ['update', ['claude', 'close']]);
  assert.equal(advise(old, false).primary, 'update');
});

test('Claude lässt sich abschalten', () => {
  const { text, primary, others } = advise(pull(), false);
  assert.equal(primary, 'rerun');
  assert.ok(!others.includes('claude') && !/Claude/.test(text));
  assert.equal(advise(pull('FAILURE', {}, false), false).primary, null);
});

test('Auftrag nennt PR, Branch und rote Tests und übersteht den Link', () => {
  const prompt = claudePrompt(pull());
  for (const part of ['https://github.com/o/r/pull/7', 'claude/x', '- unit tests (https://github.com/o/r/runs/1)', 'CLAUDE.md']) assert.ok(prompt.includes(part), part);
  const url = new URL(claudeUrl('o/r', prompt));
  assert.equal(url.origin + url.pathname, 'https://claude.ai/code');
  assert.equal(url.searchParams.get('prompt'), prompt);
  assert.equal(url.searchParams.get('repositories'), 'o/r');
  assert.match(claudePrompt(pull('SUCCESS', { mergeable: 'CONFLICTING' })), /Merge-Konflikte mit main/);
});

test('Schließen und Neustart nur beim angezeigten Stand', async () => {
  const calls = [];
  const api = (now) => ({ get: async () => now, close: async () => calls.push('zu'), rerun: async (repo, id) => calls.push(`${repo} ${id}`) });
  await closeOne(api(pull()), pull());
  await rerunFailed(api(pull()), pull());
  assert.deepEqual(calls, ['zu', 'o/r 42']);
  for (const now of [null, pull('FAILURE', { state: 'MERGED' }), pull('FAILURE', { headRefOid: 'neu' })]) {
    await assert.rejects(closeOne(api(now), pull()));
    await assert.rejects(rerunFailed(api(now), pull()));
  }
  await assert.rejects(rerunFailed(api(pull('SUCCESS')), pull()));
  assert.equal(calls.length, 2);
});

test('Neustart ruft die richtige Adresse auf und meldet Fehler', async () => {
  let seen;
  await createGitHub('x', async (url, o) => { seen = `${o.method} ${url}`; return new Response('{}', { status: 201 }); }).rerun('o/r', 42);
  assert.equal(seen, 'POST https://api.github.com/repos/o/r/actions/runs/42/rerun-failed-jobs');
  await assert.rejects(createGitHub('x', async () => new Response('{"message":"zu alt"}', { status: 403 })).rerun('o/r', 42), /zu alt/);
});

test('Verlauf: höchstens 15, neueste zuerst, nur eigene Schreibrechte', async () => {
  const repo = (name, viewerPermission, days) => ({ name, viewerPermission, pullRequests: { nodes: days.map((d) => ({ id: name + d, number: d, title: 't', url: 'u', state: d % 2 ? 'CLOSED' : 'MERGED', isCrossRepository: false, closedAt: `2026-12-${String(d).padStart(2, '0')}T00:00:00Z` })) } });
  const nodes = [repo('a', 'ADMIN', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), repo('b', 'WRITE', [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]), repo('c', 'READ', [30]), null];
  const list = await createGitHub('x', async () => new Response(JSON.stringify({ data: { viewer: { repositories: { pageInfo: { hasNextPage: false }, nodes } } } }))).history();
  assert.equal(list.length, 15);
  assert.equal(list[0].number, 20);
  assert.equal(list.at(-1).number, 6);
  assert.deepEqual([list[0].canReopen, list[1].canReopen], [false, true]);
});
