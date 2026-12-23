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

const FILES = [
  { name: 'src/warenkorb.js', before: null, status: 'modified', additions: 4, deletions: 2, patch: "@@ -12,7 +12,9 @@ export function ladeWarenkorb() {\n   const kunde = aktuellerKunde();\n-  const artikel = [];\n-  return artikel;\n+  const gespeichert = localStorage.getItem('warenkorb');\n+  const artikel = gespeichert ? JSON.parse(gespeichert) : [];\n+  // Was es nicht mehr gibt, fliegt raus.\n+  return artikel.filter((a) => a.lieferbar);\n }\n \n export function leeren() {" },
  { name: 'test/warenkorb.test.js', before: null, status: 'added', additions: 3, deletions: 0, patch: "@@ -0,0 +1,3 @@\n+test('Artikel bleiben nach dem Neuladen', () => {\n+  assert.equal(ladeWarenkorb().length, 2);\n+});" },
  { name: 'public/korb.png', before: null, status: 'added', additions: 0, deletions: 0, patch: null },
];

export function createDemo() {
  let prs = [
    pr('shop-frontend', 128, 'Warenkorb behält Artikel nach dem Neuladen'),
    pr('shop-api', 64, 'Endpunkt für gespeicherte Warenkörbe'),
    pr('landingpage', 17, 'Neue Preistabelle mit Jahresabo', { checks: checks('build') }),
    pr('shop-frontend', 131, 'Bestellübersicht lädt schneller', { rollup: 'PENDING', checks: checks('build lint test:running') }),
    pr('mobile-app', 9, 'Anmeldung mit Passkey', { rollup: 'FAILURE', failedRuns: [1], checks: checks('build test:failed') }),
    pr('landingpage', 19, 'Bilder kleiner ausliefern', { rollup: 'FAILURE', failedRuns: [2], checks: checks('build test:aborted') }),
    pr('notizen', 6, 'Suche findet auch Umlaute', { mergeState: 'BEHIND' }),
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
  const waiting = new Map();
  // Spielt den Server: Der letzte Test wird grün, dann ist der Pull Request drin.
  const later = async (id) => {
    await sleep(6000);
    const p = prs.find((x) => x.id === id);
    if (!p || !waiting.has(id)) return;
    waiting.delete(id);
    file(p, true);
  };
  return {
    waiting: () => [...waiting].map(([id, oid]) => ({ id, oid })),
    setWaiting(p, on) {
      on ? waiting.set(p.id, p.headOid) : waiting.delete(p.id);
      if (on) later(p.id);
    },
    async files(p) {
      await sleep(400);
      return structuredClone(FILES.slice(0, p.files));
    },
    async update(p) {
      await sleep(600);
      Object.assign(prs.find((x) => x.id === p.id), { mergeState: 'CLEAN', rollup: 'PENDING', headOid: `${p.headOid}b`, checks: checks('build lint:running test:running') });
    },
    async removeBranch() { return true; },
    async list() {
      await sleep(300);
      return { user: { login: 'Beispieldaten', avatar: null }, partial: false, repos: ['landingpage', 'mobile-app', 'notizen', 'shop-api', 'shop-frontend'].map((r) => `demo/${r}`), prs: structuredClone(prs) };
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
    async history(hidden = new Set()) {
      await sleep(300);
      return structuredClone(past.filter((p) => !hidden.has(`demo/${p.repoName}`)).slice(0, 15));
    },
  };
}
