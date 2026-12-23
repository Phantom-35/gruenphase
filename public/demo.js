// Beispieldaten: gleiche Schnittstelle wie createGitHub, aber ohne Netz.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = (s) => s.split(' ').map((c) => {
  const [name, state = 'ok'] = c.split(':');
  return { name, state, url: null };
});
let n = 0;
const pr = (repo, number, title, over = {}) => ({
  id: `demo${++n}`, number, title, url: 'https://github.com/pulls', state: 'OPEN', draft: false,
  author: 'Beispieldaten', outside: false, needsApproval: false, unfinishedRuns: false,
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
    pr('mobile-app', 9, 'Anmeldung mit Passkey', { rollup: 'FAILURE', checks: checks('build test:failed') }),
    pr('shop-api', 61, 'Alte Rabattlogik entfernen', { mergeable: 'CONFLICTING', mergeState: 'DIRTY' }),
    pr('notizen', 5, 'Fix typo', { outside: true, author: 'fremde-person' }),
    pr('notizen', 3, 'README ergänzen', { rollup: null, checks: [] }),
  ];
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
      prs = prs.filter((x) => x.id !== p.id);
    },
  };
}
