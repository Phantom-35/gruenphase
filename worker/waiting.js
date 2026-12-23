// „Mergen, sobald grün“: Pull Requests, die in der App vorgemerkt wurden. Gemergt wird nur genau der vorgemerkte Commit.
import { AuthError, classify, mergeOne } from '../public/github.js';

const PER_RUN = 3; // der Gratis-Tarif erlaubt nur wenige Abfragen pro Lauf, der Rest kommt eine Minute später
const TRIES = 5;
const MAX_AGE = 3 * 864e5;
export const WAITING_MAX = 20;
const HOPELESS = new Set(['failed', 'conflict', 'changes', 'behind']);

export const validWaiting = (b) => /^[\w=-]{1,120}$/.test(b?.id ?? '') && /^[0-9a-f]{40,64}$/.test(b.oid ?? '') && typeof b.base === 'string' && b.base.length > 0 && b.base.length <= 250;

export async function listWaiting(env, login) {
  return (await env.DB.prepare('SELECT id, oid, base, cleanup, tries, created FROM waiting WHERE login = ? ORDER BY created').bind(login).all()).results;
}

export async function addWaiting(env, login, { id, oid, base, cleanup }) {
  await env.DB.prepare('INSERT INTO waiting (id, login, oid, base, cleanup, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (id) DO UPDATE SET login = ?2, oid = ?3, base = ?4, cleanup = ?5, created = ?6, tries = 0')
    .bind(id, login, oid, base, cleanup ? 1 : 0, new Date().toISOString()).run();
}

export const dropWaiting = (env, login, id) => env.DB.prepare('DELETE FROM waiting WHERE login = ? AND id = ?').bind(login, id).run();

// Liefert { messages, merged, told }. told: für diese Pull Requests braucht es keine weitere Mitteilung.
export async function mergeWaiting(env, gh, login, prs) {
  const messages = [];
  const merged = new Set();
  const told = new Set();
  const repos = new Set();
  const say = (pr, title, body) => messages.push({ title: `${pr.repoName} #${pr.number} ${title}`, body: body.slice(0, 200), tag: `auto-${pr.id}` });

  for (const row of await listWaiting(env, login)) {
    const pr = prs.find((p) => p.id === row.id) ?? await gh.get(row.id);
    if (pr?.state !== 'OPEN') {
      await dropWaiting(env, login, row.id);
      continue;
    }
    const giveUp = async (why) => {
      await dropWaiting(env, login, row.id);
      told.add(pr.id);
      say(pr, 'nicht gemergt', why);
    };
    const { group, cause, text } = classify(pr);
    if (pr.headOid !== row.oid) await giveUp('Es gibt einen neuen Commit. Schau ihn dir an und merk ihn neu vor.');
    else if (pr.base !== row.base) await giveUp(`Das Ziel ist jetzt ${pr.base}.`);
    else if (group === 'outside' || HOPELESS.has(cause)) await giveUp(`${text}.`);
    else if (group === 'ready') {
      told.add(pr.id);
      // Nach einem Merge rechnet GitHub die anderen im selben Repo neu. Die kommen im nächsten Lauf dran.
      if (repos.has(pr.repo) || repos.size >= PER_RUN) continue;
      repos.add(pr.repo);
      // Vielleicht wurde es gerade eben in der App abgebrochen.
      if (!(await listWaiting(env, login)).some((w) => w.id === row.id && w.oid === row.oid)) continue;
      try {
        await mergeOne(gh, { id: row.id, headOid: row.oid, base: row.base }, { tries: 3 });
      } catch (err) {
        if (err instanceof AuthError) throw err;
        if (row.tries + 1 >= TRIES) await giveUp(err.message);
        else await env.DB.prepare('UPDATE waiting SET tries = tries + 1 WHERE login = ? AND id = ?').bind(login, row.id).run();
        continue;
      }
      merged.add(pr.id);
      await dropWaiting(env, login, row.id);
      say(pr, 'ist gemergt', pr.title);
      if (row.cleanup) await gh.removeBranch(pr).catch((err) => console.error(JSON.stringify({ event: 'branch_error', message: err.message })));
    } else if (Date.now() - Date.parse(row.created) > MAX_AGE) await giveUp('Er ist seit drei Tagen nicht grün geworden.');
  }
  return { messages, merged, told };
}
