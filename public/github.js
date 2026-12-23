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
        viewerPermission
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
        checkSuites(first: 100) { nodes { status conclusion workflowRun { id } } }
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
      url: c.detailsUrl ?? c.targetUrl ?? null,
    })),
  };
}

// group: ready | running | problem | untested | outside | draft
export function classify(pr) {
  const failed = pr.checks.filter((c) => c.state === 'failed').length;
  const done = pr.checks.filter((c) => c.state !== 'running').length;
  const passed = pr.checks.filter((c) => c.state === 'ok').length;

  // Wer aus einem Fork kommt, bestimmt seine Tests selbst. Grün beweist dann nichts.
  if (pr.outside) return { group: 'outside', text: 'Aus einem Fork, bitte auf GitHub prüfen' };
  if (pr.draft) return { group: 'draft', text: 'Entwurf' };
  if (pr.mergeable === 'CONFLICTING') return { group: 'problem', text: `Konflikt mit ${pr.base}` };
  if (pr.unreadable) return { group: 'problem', text: 'Teststatus nicht lesbar, Token-Rechte prüfen' };
  if (pr.rollup === 'FAILURE' || pr.rollup === 'ERROR' || failed) {
    return { group: 'problem', text: failed > 1 ? `${failed} Tests fehlgeschlagen` : 'Test fehlgeschlagen' };
  }
  if (pr.needsApproval) return { group: 'problem', text: 'Tests warten auf Freigabe' };
  if (pr.review === 'CHANGES_REQUESTED') return { group: 'problem', text: 'Änderungen angefordert' };
  if (pr.rollup === 'PENDING' || pr.rollup === 'EXPECTED' || done < pr.checks.length || pr.unfinishedRuns) {
    return { group: 'running', text: done < pr.checks.length ? `${done} von ${pr.checks.length} Tests fertig` : 'Weitere Tests starten' };
  }
  if (pr.mergeable !== 'MERGEABLE' || pr.mergeState === 'UNKNOWN') {
    return { group: 'running', text: 'GitHub prüft auf Konflikte' };
  }
  if (pr.mergeState === 'BEHIND') return { group: 'problem', text: `Branch ist nicht auf dem Stand von ${pr.base}` };
  if (pr.mergeState === 'BLOCKED') {
    return { group: 'problem', text: pr.review === 'REVIEW_REQUIRED' ? 'Review fehlt' : 'Durch Branch-Regeln blockiert' };
  }
  if (pr.rollup === null) return { group: 'untested', text: 'Keine Tests vorhanden' };
  if (pr.rollup !== 'SUCCESS') return { group: 'problem', text: 'Unbekannter Teststatus' };
  if (!passed) return { group: 'untested', text: 'Alle Tests wurden übersprungen' };
  return { group: 'ready', text: passed === 1 ? '1 Test grün' : `${passed} Tests grün` };
}

export function createGitHub(token, fetchFn = (...args) => fetch(...args)) {
  let expiry = null;
  async function graphql(query, variables) {
    let res;
    try {
      res = await fetchFn('https://api.github.com/graphql', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables }),
        cache: 'no-store',
        // Schläft das Handy mitten in einer Anfrage ein, darf sie danach nicht ewig hängen.
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new Error('GitHub ist nicht erreichbar. Prüf deine Internetverbindung.');
    }
    if (res.status === 401) throw new AuthError('GitHub akzeptiert den Token nicht. Er ist falsch oder abgelaufen.');
    // Im Browser gibt GitHub diesen Header nicht frei, auf dem Server schon.
    expiry = res.headers.get('github-authentication-token-expiration') ?? expiry;
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.data) {
      if (res.status === 403 || res.status === 429 || body?.errors?.[0]?.type === 'RATE_LIMITED') {
        throw new Error('GitHub nimmt gerade keine Anfragen an. Versuch es in ein paar Minuten erneut.');
      }
      throw new Error(body?.errors?.[0]?.message ?? `GitHub antwortet mit Fehler ${res.status}.`);
    }
    return { data: body.data, errors: body.errors ?? [] };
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

    async login() {
      return (await graphql('query { viewer { login } }')).data.viewer.login;
    },

    async list() {
      const ids = [];
      let after = null;
      let user;
      let partial = false;
      do {
        const { data, errors } = await graphql(LIST_QUERY, { after });
        partial ||= errors.length > 0;
        user = { login: data.viewer.login, avatar: data.viewer.avatarUrl };
        const page = data.viewer.repositories;
        for (const repo of page.nodes) {
          if (repo && CAN_WRITE.has(repo.viewerPermission)) ids.push(...repo.pullRequests.nodes.map((p) => p.id));
        }
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (after);
      const prs = await details(ids);
      return { user, partial, prs: prs.filter((p) => p.state === 'OPEN') };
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
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Holt den PR direkt vor dem Merge neu. Wirft, wenn er nicht mehr dem entspricht, was angezeigt wurde.
export async function mergeOne(api, shown, { allowUntested = false, tries = 10, wait = 1500 } = {}) {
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
  if (group !== 'ready' && !(allowUntested && group === 'untested')) throw new Error(`Nicht gemergt: ${text}.`);
  await api.merge(pr);
}
