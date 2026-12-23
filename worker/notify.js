import { classify } from '../public/github.js';

// Vergleicht mit dem, was schon gemeldet wurde. seen === null heißt: erster Lauf, nur merken.
// Ein Schlüssel ist PR + Commit + Gruppe, damit jedes Ergebnis genau einmal gemeldet wird.
export function findNews(seen, prs, partial = false) {
  const open = new Set(prs.map((p) => `${p.id}:${p.headOid}`));
  const known = new Set((seen ?? []).filter((k) => partial || open.has(k.slice(0, k.lastIndexOf(':')))));
  const news = [];
  let ready = 0;
  for (const pr of prs) {
    const { group, text } = classify(pr);
    if (group === 'ready') ready++;
    if (group !== 'ready' && (group !== 'problem' || pr.unreadable)) continue;
    const key = `${pr.id}:${pr.headOid}:${group}`;
    if (known.has(key)) continue;
    known.add(key);
    news.push({ pr, group, text });
  }
  return { news: seen === null ? [] : news, seen: [...known], ready };
}

const short = (s, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const list = (items) => items.slice(0, 4).map(({ pr }) => `${pr.repoName}: ${short(pr.title, 60)}`)
  .concat(items.length > 4 ? [`und ${items.length - 4} weitere`] : []).join('\n');

export function toMessages(news, ready) {
  const out = [];
  const green = news.filter((n) => n.group === 'ready');
  const bad = news.filter((n) => n.group === 'problem');
  if (green.length === 1) out.push({ title: `${green[0].pr.repoName} #${green[0].pr.number} ist grün`, body: short(green[0].pr.title), tag: 'ready' });
  if (green.length > 1) out.push({ title: `${green.length} Pull Requests sind grün`, body: list(green), tag: 'ready' });
  if (bad.length === 1) out.push({ title: `${bad[0].pr.repoName} #${bad[0].pr.number}: ${bad[0].text}`, body: short(bad[0].pr.title), tag: 'problem' });
  if (bad.length > 1) out.push({ title: `${bad.length} Pull Requests brauchen dich`, body: list(bad), tag: 'problem' });
  return out.map((m) => ({ ...m, ready }));
}
