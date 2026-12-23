// Zugriff auf GitHub und die Regeln, wann ein Pull Request gemergt werden darf.

const LIST_QUERY = `query($after: String) {
  viewer {
    login
    avatarUrl(size: 80)
    repositories(first: 100, after: $after, isArchived: false,
      affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER],
      ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]) {
      pageInfo { hasNextPage endCursor }
      nodes {
        nameWithOwner viewerPermission
        pullRequests(first: 50, states: OPEN) { nodes { id } }
      }
    }
  }
}`;

const DETAIL_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequest {
      id number title url state isDraft createdAt
      isCrossRepository author { login }
      headRefName baseRefName headRefOid
      mergeable mergeStateStatus reviewDecision
      additions deletions changedFiles
      repository { name nameWithOwner viewerDefaultMergeMethod }
      commits(last: 1) { nodes { commit {
        checkSuites(first: 100) { nodes { status conclusion workflowRun { id databaseId } } }
        statusCheckRollup {
        state
        contexts(first: 100) { nodes {
          __typename
          ... on CheckRun { name status conclusion detailsUrl }
          ... on StatusContext { context state targetUrl }
        } }
      } } } }
    }
  }
}`;

const MERGE_MUTATION = `mutation($id: ID!, $oid: GitObjectID!, $method: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $oid, mergeMethod: $method }) {
    pullRequest { state }
  }
}`;

const HISTORY_QUERY = `query($after: String) {
  viewer {
    repositories(first: 50, after: $after, affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER],
      ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER], orderBy: { field: PUSHED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        name nameWithOwner viewerPermission isArchived
        pullRequests(first: 15, states: [MERGED, CLOSED], orderBy: { field: UPDATED_AT, direction: DESC }) {
          nodes { id number title url state closedAt isCrossRepository }
        }
      }
    }
  }
}`;

const UPDATE_MUTATION = `mutation($id: ID!, $oid: GitObjectID!) {
  updatePullRequestBranch(input: { pullRequestId: $id, expectedHeadOid: $oid }) { pullRequest { id } }
}`;

const BRANCH_QUERY = `query($id: ID!, $branch: String!) {
  node(id: $id) {
    ... on PullRequest {
      state isCrossRepository headRefName headRefOid
      headRef { id target { oid } associatedPullRequests(first: 1, states: OPEN) { totalCount } }
      repository {
        defaultBranchRef { name }
        pullRequests(first: 1, states: OPEN, baseRefName: $branch) { totalCount }
      }
    }
  }
}`;
// Diese Branches leben länger als ein Pull Request und bleiben immer stehen.
const KEEP = /^(main|master|trunk|dev|develop|development|test|testing|qa|staging|stage|preview|prod|production|live|next|release|gh-pages)$|^(release|releases|env)[/-]/i;

const setState = (action) => `mutation($id: ID!) {
  ${action}PullRequest(input: { pullRequestId: $id }) { pullRequest { state } }
}`;

export const HISTORY_MAX = 15;
const RERUNNABLE = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED']);
const CAN_WRITE = new Set(['ADMIN', 'MAINTAIN', 'WRITE']);

export class AuthError extends Error {}

function checkState(node) {
  if (node.__typename === 'StatusContext') {
    if (node.state === 'SUCCESS') return 'ok';
    return node.state === 'PENDING' || node.state === 'EXPECTED' ? 'running' : 'failed';
  }
  if (node.status !== 'COMPLETED') return 'running';
  if (node.conclusion === 'SUCCESS') return 'ok';
  if (node.conclusion === 'SKIPPED' || node.conclusion === 'NEUTRAL') return 'skipped';
  return 'failed';
}

export function toPullRequest(node, unreadable = false) {
  const commit = node.commits?.nodes?.[0]?.commit;
  const rollup = commit?.statusCheckRollup ?? null;
  // Nur Actions-Läufe zählen. Manche Apps legen Suites an, die nie fertig werden.
  const runs = (commit?.checkSuites?.nodes ?? []).filter((s) => s?.workflowRun);
  return {
    id: node.id,
    number: node.number,
    title: node.title,
    url: node.url,
    state: node.state,
    draft: node.isDraft,
    author: node.author?.login ?? 'unbekannt',
    // Im Zweifel fremd: nur ein klares false zählt als Branch aus dem eigenen Repo.
    outside: node.isCrossRepository !== false,
    needsApproval: runs.some((s) => s.conclusion === 'ACTION_REQUIRED'),
    unfinishedRuns: runs.some((s) => s.status !== 'COMPLETED'),
    failedRuns: runs.filter((s) => s.status === 'COMPLETED' && RERUNNABLE.has(s.conclusion) && s.workflowRun.databaseId)
      .map((s) => s.workflowRun.databaseId),
    createdAt: node.createdAt,
    branch: node.headRefName,
    base: node.baseRefName,
    headOid: node.headRefOid,
    mergeable: node.mergeable,
    mergeState: node.mergeStateStatus,
    review: node.reviewDecision,
    additions: node.additions,
    deletions: node.deletions,
    files: node.changedFiles,
    repo: node.repository.nameWithOwner,
    repoName: node.repository.name,
    method: node.repository.viewerDefaultMergeMethod,
    rollup: rollup?.state ?? null,
    // Nicht lesbar ist etwas anderes als "hat keine Tests" und darf nie gemergt werden.
    unreadable,
    checks: (rollup?.contexts?.nodes ?? []).filter(Boolean).map((c) => ({
      name: c.name ?? c.context,
      state: checkState(c),
      aborted: c.conclusion === 'TIMED_OUT' || c.conclusion === 'CANCELLED',
      url: c.detailsUrl ?? c.targetUrl ?? null,
    })),
  };
}

// group: ready | running | problem | untested | outside | draft. Bei problem steht in cause der Grund.
export function classify(pr) {
  const failed = pr.checks.filter((c) => c.state === 'failed').length;
  const done = pr.checks.filter((c) => c.state !== 'running').length;
  const passed = pr.checks.filter((c) => c.state === 'ok').length;

  // Wer aus einem Fork kommt, bestimmt seine Tests selbst. Grün beweist dann nichts.
  if (pr.outside) return { group: 'outside', text: 'Aus einem Fork, bitte auf GitHub prüfen' };
  if (pr.draft) return { group: 'draft', text: 'Entwurf' };
  if (pr.mergeable === 'CONFLICTING') return { group: 'problem', text: `Konflikt mit ${pr.base}`, cause: 'conflict' };
  if (pr.unreadable) return { group: 'problem', text: 'Teststatus nicht lesbar, Token-Rechte prüfen', cause: 'unreadable' };
  if (pr.rollup === 'FAILURE' || pr.rollup === 'ERROR' || failed) {
    return { group: 'problem', text: failed > 1 ? `${failed} Tests fehlgeschlagen` : 'Test fehlgeschlagen', cause: 'failed' };
  }
  if (pr.needsApproval) return { group: 'problem', text: 'Tests warten auf Freigabe', cause: 'approval' };
  if (pr.review === 'CHANGES_REQUESTED') return { group: 'problem', text: 'Änderungen angefordert', cause: 'changes' };
  if (pr.rollup === 'PENDING' || pr.rollup === 'EXPECTED' || done < pr.checks.length || pr.unfinishedRuns) {
    return { group: 'running', text: done < pr.checks.length ? `${done} von ${pr.checks.length} Tests fertig` : 'Weitere Tests starten' };
  }
  if (pr.mergeable !== 'MERGEABLE' || pr.mergeState === 'UNKNOWN') {
    return { group: 'running', text: 'GitHub prüft auf Konflikte' };
  }
  if (pr.mergeState === 'BEHIND') return { group: 'problem', text: `Branch ist nicht auf dem Stand von ${pr.base}`, cause: 'behind' };
  if (pr.mergeState === 'BLOCKED') {
    return pr.review === 'REVIEW_REQUIRED' ? { group: 'problem', text: 'Review fehlt', cause: 'review' }
      : { group: 'problem', text: 'Durch Branch-Regeln blockiert', cause: 'blocked' };
  }
  if (pr.rollup === null) return { group: 'untested', text: 'Keine Tests vorhanden' };
  if (pr.rollup !== 'SUCCESS') return { group: 'problem', text: 'Unbekannter Teststatus' };
  if (!passed) return { group: 'untested', text: 'Alle Tests wurden übersprungen' };
  return { group: 'ready', text: passed === 1 ? '1 Test grün' : `${passed} Tests grün` };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// retries: Pausen in ms, nach denen ein schon bewährter Token bei einer Ablehnung noch einmal versucht wird.
export function createGitHub(token, fetchFn = (...args) => fetch(...args), retries = []) {
  let expiry = null;
  let left = Infinity;
  async function send(path, init) {
    for (const wait of [...retries, null]) {
      let res;
      try {
        res = await fetchFn(`https://api.github.com/${path}`, {
          ...init,
          headers: { Authorization: `Bearer ${token}`, ...init.headers },
          cache: 'no-store',
          // Schläft das Handy mitten in einer Anfrage ein, darf sie danach nicht ewig hängen.
          signal: AbortSignal.timeout(30000),
        });
      } catch {
        throw new Error('GitHub ist nicht erreichbar. Prüf deine Internetverbindung.');
      }
      if (res.status !== 401) return res;
      if (wait !== null) await sleep(wait);
    }
    throw new AuthError('GitHub akzeptiert den Token nicht. Er ist falsch oder abgelaufen.');
  }

  async function graphql(query, variables) {
    const res = await send('graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
    // Im Browser gibt GitHub diesen Header nicht frei, auf dem Server schon.
    expiry = res.headers.get('github-authentication-token-expiration') ?? expiry;
    left = Number(res.headers.get('x-ratelimit-remaining') ?? left);
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.data) {
      if (res.status === 403 || res.status === 429 || body?.errors?.[0]?.type === 'RATE_LIMITED') {
        throw new Error('GitHub nimmt gerade keine Anfragen an. Versuch es in ein paar Minuten erneut.');
      }
      throw new Error(body?.errors?.[0]?.message ?? `GitHub antwortet mit Fehler ${res.status}.`);
    }
    return { data: body.data, errors: body.errors ?? [] };
  }

  async function change(action, id, want) {
    const { data, errors } = await graphql(setState(action), { id });
    if (errors.length || data[`${action}PullRequest`]?.pullRequest?.state !== want) {
      throw new Error(errors[0]?.message ?? 'GitHub hat die Änderung nicht bestätigt.');
    }
  }

  async function details(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 25) {
      const { data, errors } = await graphql(DETAIL_QUERY, { ids: ids.slice(i, i + 25) });
      const broken = new Set(errors.map((e) => e.path?.[1]));
      const vague = errors.some((e) => typeof e.path?.[1] !== 'number');
      data.nodes.forEach((n, k) => {
        if (n?.id) out.push(toPullRequest(n, vague || broken.has(k)));
      });
    }
    return out;
  }

  return {
    expiry: () => expiry,
    left: () => left, // so viele Abfragen erlaubt GitHub in dieser Stunde noch

    async login() {
      return (await graphql('query { viewer { login } }')).data.viewer.login;
    },

    async list() {
      const ids = [];
      const repos = [];
      let after = null;
      let user;
      let partial = false;
      do {
        const { data, errors } = await graphql(LIST_QUERY, { after });
        partial ||= errors.length > 0;
        user = { login: data.viewer.login, avatar: data.viewer.avatarUrl };
        const page = data.viewer.repositories;
        for (const repo of page.nodes) {
          if (!repo || !CAN_WRITE.has(repo.viewerPermission)) continue;
          repos.push(repo.nameWithOwner);
          ids.push(...repo.pullRequests.nodes.map((p) => p.id));
        }
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (after);
      const prs = await details(ids);
      return { user, partial, repos, prs: prs.filter((p) => p.state === 'OPEN') };
    },

    // Schneller Blick auf bekannte Pull Requests: Was gemergt oder geschlossen ist, fehlt danach.
    async peek(ids) {
      const all = await details(ids);
      if (all.length < ids.length) throw new Error('GitHub hat nicht alles geliefert.');
      return { prs: all.filter((p) => p.state === 'OPEN') };
    },

    async get(id) {
      return (await details([id]))[0] ?? null;
    },

    async merge(pr) {
      const { data, errors } = await graphql(MERGE_MUTATION, { id: pr.id, oid: pr.headOid, method: pr.method });
      if (errors.length || data.mergePullRequest?.pullRequest?.state !== 'MERGED') {
        throw new Error(errors[0]?.message ?? 'GitHub hat den Merge nicht bestätigt.');
      }
    },

    // Holt den Stand des Zielbranches in den Branch, wie der Knopf „Update branch“ bei GitHub.
    async update(pr) {
      const { data, errors } = await graphql(UPDATE_MUTATION, { id: pr.id, oid: pr.headOid });
      if (errors.length || !data.updatePullRequestBranch?.pullRequest) throw new Error(errors[0]?.message ?? 'GitHub hat die Änderung nicht bestätigt.');
    },

    // Löscht den Branch eines gemergten Pull Requests. Im Zweifel bleibt er stehen: bei neuen Commits,
    // wenn ein anderer offener Pull Request ihn braucht und bei Branches wie "develop".
    async removeBranch(pr) {
      if (KEEP.test(pr.branch)) return false;
      const { data, errors } = await graphql(BRANCH_QUERY, { id: pr.id, branch: pr.branch });
      const now = data.node;
      if (errors.length || now?.state !== 'MERGED' || now.isCrossRepository !== false || !now.headRef) return false;
      const { headRef, repository } = now;
      if (now.headRefName !== pr.branch || headRef.target?.oid !== now.headRefOid || repository.defaultBranchRef?.name === pr.branch) return false;
      if (headRef.associatedPullRequests.totalCount || repository.pullRequests.totalCount) return false;
      const done = await graphql('mutation($id: ID!) { deleteRef(input: { refId: $id }) { clientMutationId } }', { id: headRef.id });
      if (done.errors.length) throw new Error(done.errors[0].message);
      return true;
    },

    // Geänderte Dateien mit ihren Zeilen, höchstens 100.
    async files(pr) {
      const res = await send(`repos/${pr.repo}/pulls/${pr.number}/files?per_page=100`, { headers: { Accept: 'application/vnd.github+json' } });
      const body = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(body)) throw new Error(`Änderungen nicht geladen: ${body?.message ?? `Fehler ${res.status}`}`);
      return body.map((f) => ({ name: f.filename, before: f.previous_filename ?? null, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch ?? null }));
    },

    close: (pr) => change('close', pr.id, 'CLOSED'),
    reopen: (pr) => change('reopen', pr.id, 'OPEN'),

    // Startet nur die fehlgeschlagenen Jobs eines Laufs neu. Das geht nur bei GitHub Actions.
    async rerun(repo, runId) {
      const res = await send(`repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`, { method: 'POST', headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(`Tests nicht neu gestartet: ${body?.message ?? `Fehler ${res.status}`}`);
      }
    },

    // Zuletzt gemergte und geschlossene PRs aus allen Repos, neueste zuerst.
    async history(hidden = new Set()) {
      const all = [];
      let after = null;
      do {
        const { data } = await graphql(HISTORY_QUERY, { after });
        const page = data.viewer.repositories;
        for (const repo of page.nodes) {
          if (!repo || !CAN_WRITE.has(repo.viewerPermission) || hidden.has(repo.nameWithOwner)) continue;
          all.push(...repo.pullRequests.nodes.filter(Boolean).map((p) => ({
            id: p.id, number: p.number, title: p.title, url: p.url, repoName: repo.name, closedAt: p.closedAt,
            merged: p.state === 'MERGED', canReopen: p.state === 'CLOSED' && p.isCrossRepository === false && !repo.isArchived,
          })));
        }
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (after);
      return all.sort((a, b) => b.closedAt.localeCompare(a.closedAt)).slice(0, HISTORY_MAX);
    },
  };
}

// Vorzeitig mergen geht nur, solange Tests noch laufen und bisher keiner rot ist.
export const canForce = (pr) => classify(pr).group === 'running' && pr.mergeable === 'MERGEABLE';

// Holt den PR direkt vor dem Merge neu. Wirft, wenn er nicht mehr dem entspricht, was angezeigt wurde.
export async function mergeOne(api, shown, { allowUntested = false, force = false, tries = 10, wait = 1500 } = {}) {
  let pr;
  for (let i = 0; i < tries; i++) {
    pr = await api.get(shown.id);
    // Nach einem Merge im selben Repo rechnet GitHub kurz, ob der nächste PR noch passt.
    const settling = pr?.state === 'OPEN' && (pr.mergeable === 'UNKNOWN' || pr.mergeState === 'UNKNOWN');
    if (!settling) break;
    if (i < tries - 1) await sleep(wait);
  }
  if (!pr) throw new Error('Pull Request nicht mehr gefunden.');
  if (pr.state === 'MERGED') return;
  if (pr.state !== 'OPEN') throw new Error('Pull Request wurde geschlossen.');
  if (pr.headOid !== shown.headOid) throw new Error('Es gibt einen neuen Commit. Schau ihn dir an und merge dann erneut.');
  if (pr.base !== shown.base) throw new Error(`Das Ziel ist jetzt ${pr.base}. Schau es dir an und merge dann erneut.`);
  const { group, text } = classify(pr);
  if (group !== 'ready' && !(allowUntested && group === 'untested') && !(force && canForce(pr))) throw new Error(`Nicht gemergt: ${text}.`);
  await api.merge(pr);
}

async function current(api, shown) {
  const pr = await api.get(shown.id);
  if (!pr) throw new Error('Pull Request nicht mehr gefunden.');
  if (pr.state !== 'OPEN') throw new Error('Pull Request ist nicht mehr offen.');
  if (pr.headOid !== shown.headOid) throw new Error('Es gibt einen neuen Commit. Schau ihn dir an und versuch es dann erneut.');
  return pr;
}

export async function closeOne(api, shown) {
  await api.close(await current(api, shown));
}

export async function updateOne(api, shown) {
  await api.update(await current(api, shown));
}

export async function rerunFailed(api, shown) {
  const pr = await current(api, shown);
  if (!pr.failedRuns.length) throw new Error('Es gibt keine roten Tests mehr, die sich neu starten lassen.');
  for (const run of pr.failedRuns) await api.rerun(pr.repo, run);
}
