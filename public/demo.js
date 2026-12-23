// Beispieldaten: gleiche Schnittstelle wie createGitHub, aber ohne Netz.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = (s) => s.split(' ').map((c) => {
  const [name, state = 'ok'] = c.split(':');
  return { name, state: state === 'aborted' ? 'failed' : state, aborted: state === 'aborted', url: null };
});
let n = 0;
const pr = (repo, number, title, over = {}) => ({
  id: `demo${++n}`, number, title, url: 'https://github.com/pulls', state: 'OPEN', draft: false,
  author: 'Beispieldaten', outside: false, needsApproval: false, unfinishedRuns: false, failedRuns: [],
  branch: `claude/pr-${number}`, base: 'main', headOid: `sha${n}`, mergeable: 'MERGEABLE', mergeState: 'CLEAN', review: null,
  additions: 40 * n, deletions: 7 * n, files: n + 1, repo: `demo/${repo}`, repoName: repo, method: 'MERGE',
  rollup: 'SUCCESS', unreadable: false, checks: checks('build lint test'), ...over,
});

export function createDemo() {
  let prs = [
    pr('shop-frontend', 128, 'Warenkorb behält Artikel nach dem Neuladen'),
    pr('shop-api', 64, 'Endpunkt für gespeicherte Warenkörbe'),
    pr('landingpage', 17, 'Neue Preistabelle mit Jahresabo', { checks: checks('build') }),
    pr('shop-frontend', 131, 'Bestellübersicht lädt schneller', { rollup: 'PENDING', checks: checks('build lint test:running') }),
    pr('mobile-app', 9, 'Anmeldung mit Passkey', { rollup: 'FAILURE', failedRuns: [1], checks: checks('build test:failed') }),
    pr('landingpage', 19, 'Bilder kleiner ausliefern', { rollup: 'FAILURE', failedRuns: [2], checks: checks('build test:aborted') }),
    pr('shop-api', 61, 'Alte Rabattlogik entfernen', { mergeable: 'CONFLICTING', mergeState: 'DIRTY' }),
    pr('notizen', 5, 'Fix typo', { outside: true, author: 'fremde-person' }),
    pr('notizen', 3, 'README ergänzen', { rollup: null, checks: [] }),
  ];
  const day = 864e5;
  const old = (repo, number, title, days, merged = true) => ({
    id: `alt${number}`, number, title, url: 'https://github.com/pulls', repoName: repo, merged, canReopen: !merged, closedAt: new Date(Date.now() - days * day).toISOString(),
  });
  let past = [
    old('shop-api', 60, 'Bestellungen schneller speichern', 0.1),
    old('mobile-app', 8, 'Dunkles Design ausprobieren', 1, false),
    old('landingpage', 16, 'Impressum aktualisiert', 3),
  ];
  const file = (p, merged) => {
    prs = prs.filter((x) => x.id !== p.id);
    past.unshift({ ...p, merged, canReopen: !merged, closedAt: new Date().toISOString() });
  };
  return {
    async list() {
      await sleep(300);
      return { user: { login: 'Beispieldaten', avatar: null }, partial: false, prs: structuredClone(prs) };
    },
    async get(id) {
      await sleep(400);
      return structuredClone(prs.find((p) => p.id === id) ?? null);
    },
    async merge(p) {
      await sleep(500);
      file(p, true);
    },
    async close(p) {
      await sleep(400);
      file(p, false);
    },
    async reopen(p) {
      await sleep(400);
      past = past.filter((x) => x.id !== p.id);
      prs.push(p.checks ? structuredClone(p) : pr(p.repoName, p.number, p.title, { id: p.id }));
    },
    async rerun(_, run) {
      await sleep(400);
      const p = prs.find((x) => x.failedRuns.includes(run));
      Object.assign(p, { rollup: 'PENDING', failedRuns: [], checks: p.checks.map((c) => (c.state === 'failed' ? { ...c, state: 'running', aborted: false } : c)) });
    },
    async history() {
      await sleep(300);
      return structuredClone(past.slice(0, 15));
    },
  };
}
