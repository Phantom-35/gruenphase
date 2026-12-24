// Server für Mitteilungen und vorgemerkte Merges. Die App selbst kommt als statische Dateien aus public/.
import { AuthError, classify, createGitHub } from '../public/github.js';
import { KEEP_DAYS, expiryText, parseExpiry, stage } from '../public/expiry.js';
import { findNews, toMessages } from './notify.js';
import { WAITING_MAX, addWaiting, dropWaiting, listWaiting, mergeWaiting, validWaiting } from './waiting.js';
import { fromB64, sendPush, toB64, validSubscription, vapidPublicKey } from './webpush.js';

// Lehnt GitHub den gespeicherten Token ab, kann das ein Aussetzer sein. Nach diesen Pausen (ms) noch einmal fragen, erst dann gilt er als abgelaufen.
const RETRIES = [5000, 10000, 20000];
const SUBJECT = 'https://github.com/Phantom-35/gruenphase';
// GitHub verlangt einen User-Agent, im Browser setzt ihn der Browser.
const github = (token, retries) => createGitHub(token, (url, init) => fetch(url, { ...init, headers: { ...init.headers, 'User-Agent': 'gruenphase' } }), retries);
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

const tokenKey = (env) => crypto.subtle.importKey('raw', fromB64(env.TOKEN_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
const aad = (login) => new TextEncoder().encode(login);
async function seal(env, login, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(login) }, await tokenKey(env), new TextEncoder().encode(token));
  return `${toB64(iv)}.${toB64(data)}.${Date.now()}`;
}
// Hinter dem Token steht, wann die App ihn zuletzt geschickt hat. Das tut sie bei jedem Öffnen. Davor fehlte die Angabe.
const lastUsed = (sealed) => Number(sealed.split('.')[2]) || null;
// Ein abgelaufener Token wird gelöscht, das Datum bleibt. So bekommen auch die Geräte ohne Token eine Frist.
const emptied = (sealed) => `..${lastUsed(sealed) ?? Date.now()}`;
const HAS_TOKEN = "token NOT LIKE '..%'";
async function unseal(env, login, sealed) {
  const [iv, data] = sealed.split('.').slice(0, 2).map(fromB64);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(login) }, await tokenKey(env), data));
}

const reminderKey = (expires) => (stage(expires) ? `${expires}|${stage(expires)}` : null);
// Nicht nachts wecken: Erinnerungen kommen nur zwischen 9 und 21 Uhr.
function daytime(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Berlin' }).format(now));
  return hour >= 9 && hour < 21;
}

// messages: für alle Geräte gleich, oder eine Funktion, die sie je nach ausgeblendeten Repos liefert.
async function sendAll(env, login, messages, endpoint = null) {
  const { results } = await env.DB.prepare('SELECT endpoint, p256dh, auth, muted FROM device WHERE login = ? AND (? IS NULL OR endpoint = ?)').bind(login, endpoint, endpoint).all();
  const outcomes = [];
  for (const device of results) {
    for (const message of typeof messages === 'function' ? messages(new Set(JSON.parse(device.muted))) : messages) {
      const outcome = await sendPush(device, message, JSON.parse(env.VAPID_KEY), SUBJECT).catch((err) => {
        console.error(JSON.stringify({ event: 'push_error', message: err.message }));
        return 'failed';
      });
      outcomes.push(outcome);
      if (outcome === 'gone') {
        await removeDevice(env, login, device.endpoint);
        break;
      }
    }
  }
  return outcomes;
}

// Kam die Mitteilung nirgends an, versucht es die nächste Prüfung noch einmal.
const lost = (outcomes) => outcomes.includes('failed') && !outcomes.includes('ok');

// Ohne Geräte wird auch der Token nicht mehr gebraucht.
const removeDevice = (env, login, endpoint) => env.DB.batch([
  env.DB.prepare('DELETE FROM device WHERE login = ? AND endpoint = ?').bind(login, endpoint),
  env.DB.prepare('DELETE FROM account WHERE login = ?1 AND NOT EXISTS (SELECT 1 FROM device WHERE login = ?1)').bind(login),
  forgetWaiting(env, login),
]);
// Ohne Token kann der Server nichts mehr mergen.
const forgetWaiting = (env, login) => env.DB.prepare(`DELETE FROM waiting WHERE login = ?1 AND NOT EXISTS (SELECT 1 FROM account WHERE login = ?1 AND ${HAS_TOKEN})`).bind(login);
const validMuted = (m) => Array.isArray(m) && m.length <= 300 && m.every((r) => typeof r === 'string' && /^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(r));

async function api(request, env, path) {
  if (path === '/api/push/key' && request.method === 'GET') return json({ key: vapidPublicKey(JSON.parse(env.VAPID_KEY)) });
  const waiting = path === '/api/waiting';
  if (path !== '/api/push' && !waiting) return json({ error: 'Nicht gefunden' }, 404);
  const reading = waiting && request.method === 'GET';
  if (!reading && request.method !== 'POST' && request.method !== 'DELETE') return json({ error: 'Nicht erlaubt' }, 405);

  const token = /^Bearer ([\w-]{10,300})$/.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token) return json({ error: 'Token fehlt' }, 401);
  if (!reading && Number(request.headers.get('Content-Length') ?? Infinity) > 20000) return json({ error: 'Anfrage zu groß' }, 413);
  const body = reading ? null : await request.json().catch(() => null);
  if (waiting && !reading && !validWaiting(body)) return json({ error: 'Ungültige Anfrage' }, 400);
  if (!waiting && !validSubscription(body?.subscription)) return json({ error: 'Dieses Gerät wird nicht unterstützt' }, 400);

  let login;
  let expires;
  try {
    const gh = github(token);
    login = await gh.login();
    expires = parseExpiry(gh.expiry());
  } catch (err) {
    return err instanceof AuthError ? json({ error: err.message }, 401) : json({ error: err.message }, 502);
  }
  if (!same(login, env.ALLOWED_LOGIN)) return json({ error: 'Das geht hier nur mit dem Konto, dem diese App gehört' }, 403);
  if (waiting) return waitingApi(request.method, env, login, body);

  const { endpoint, keys } = body.subscription;
  if (request.method === 'DELETE') {
    await removeDevice(env, login, endpoint);
    return json({ ok: true });
  }
  await env.DB.batch([
    env.DB.prepare('INSERT INTO account (login, token, expires, reminded) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (login) DO UPDATE SET token = ?2, expires = ?3, reminded = ?4')
      // Wer die App gerade offen hat, sieht den Hinweis dort. Diese Stufe braucht dann keine Mitteilung mehr.
      .bind(login, await seal(env, login, token), expires, reminderKey(expires)),
    env.DB.prepare(`INSERT INTO device (endpoint, login, p256dh, auth, muted) VALUES (?1, ?2, ?3, ?4, COALESCE(?5, '[]')) ON CONFLICT (endpoint) DO UPDATE SET login = ?2, p256dh = ?3, auth = ?4, muted = COALESCE(?5, muted)`)
      .bind(endpoint, login, keys.p256dh, keys.auth, validMuted(body.muted) ? JSON.stringify(body.muted) : null),
  ]);
  if (body.hello) {
    const [outcome] = await sendAll(env, login, [{ title: 'Mitteilungen sind an', body: 'Du hörst von Grünphase, sobald ein Pull Request grün ist oder dich braucht.', tag: 'hello' }], endpoint);
    if (outcome !== 'ok') {
      // Die App schaltet die Mitteilungen dann wieder aus, also darf hier nichts liegen bleiben.
      await removeDevice(env, login, endpoint);
      return json({ error: 'Der Push-Dienst hat die Testmitteilung nicht angenommen' }, 502);
    }
  }
  return json({ ok: true, expires });
}

async function waitingApi(method, env, login, body) {
  const now = await listWaiting(env, login);
  if (method === 'GET') return json({ waiting: now.map(({ id, oid }) => ({ id, oid })) });
  if (method === 'DELETE') {
    await dropWaiting(env, login, body.id);
    return json({ ok: true });
  }
  if (!await env.DB.prepare(`SELECT 1 AS ok FROM account WHERE login = ? AND ${HAS_TOKEN}`).bind(login).first()) return json({ error: 'Schalte zuerst die Mitteilungen ein.' }, 409);
  if (now.length >= WAITING_MAX && !now.some((w) => w.id === body.id)) return json({ error: `Mehr als ${WAITING_MAX} gehen nicht gleichzeitig.` }, 409);
  await addWaiting(env, login, body);
  return json({ ok: true });
}

export async function check(env, retries = RETRIES) {
  const account = await env.DB.prepare('SELECT login, token, seen, expires, reminded FROM account WHERE login = ? COLLATE NOCASE').bind(env.ALLOWED_LOGIN).first();
  const dropDevices = env.DB.prepare('DELETE FROM device WHERE login NOT IN (SELECT login FROM account)');
  if (!account) {
    await dropDevices.run();
    return;
  }
  const used = lastUsed(account.token);
  if (!used) {
    const dated = `${account.token}.${Date.now()}`;
    await env.DB.prepare('UPDATE account SET token = ? WHERE login = ? AND token = ?').bind(dated, account.login, account.token).run();
    account.token = dated;
  } else if (Date.now() - used > KEEP_DAYS * 864e5) {
    // Das Gerät bleibt beim Browser angemeldet. Wer die Mitteilung antippt, öffnet die App, und alles läuft wieder.
    if (!account.token.startsWith('..')) {
      await sendAll(env, account.login, [{ title: 'Mitteilungen pausieren', body: `Du hast Grünphase ${KEEP_DAYS} Tage nicht geöffnet, deshalb ist dein Token auf dem Server gelöscht. Öffne die App, dann geht es weiter.`, tag: 'token' }]);
    }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM account WHERE login = ? AND token = ?').bind(account.login, account.token),
      dropDevices,
      forgetWaiting(env, account.login),
    ]);
    return;
  }
  if (account.token.startsWith('..')) return;
  let result;
  let expires;
  let auto;
  try {
    const gh = github(await unseal(env, account.login, account.token), retries);
    result = await gh.list();
    expires = parseExpiry(gh.expiry());
    auto = await mergeWaiting(env, gh, account.login, result.prs);
  } catch (err) {
    if (!(err instanceof AuthError)) throw err;
    const outcomes = await sendAll(env, account.login, [{ title: 'GitHub-Token abgelaufen', body: 'Tippe hier und erstelle einen neuen, dann kommen wieder Mitteilungen.', tag: 'token', open: 'token' }]);
    if (lost(outcomes)) return;
    // Nur löschen, wenn nicht gerade ein neuer Token eingetragen wurde.
    await env.DB.prepare('UPDATE account SET token = ?, seen = NULL, expires = NULL, reminded = NULL WHERE login = ? AND token = ?').bind(emptied(account.token), account.login, account.token).run();
    await forgetWaiting(env, account.login).run();
    return;
  }
  if (auto.messages.length) {
    const outcomes = await sendAll(env, account.login, auto.messages);
    console.log(JSON.stringify({ event: 'auto', merged: auto.merged.size, outcomes }));
  }
  const prs = result.prs.filter((p) => !auto.merged.has(p.id));
  const { news: all, seen } = findNews(account.seen === null ? null : JSON.parse(account.seen), prs, result.partial);
  const news = all.filter((n) => !auto.told.has(n.pr.id));
  let next = JSON.stringify(seen);
  if (news.length) {
    const outcomes = await sendAll(env, account.login, (muted) => toMessages(
      news.filter((n) => !muted.has(n.pr.repo)), prs.filter((p) => !muted.has(p.repo) && classify(p).group === 'ready').length));
    console.log(JSON.stringify({ event: 'sent', news: news.length, outcomes }));
    if (lost(outcomes)) next = account.seen;
  }
  let { reminded } = account;
  const due = reminderKey(expires);
  if (due && due !== reminded && daytime()) {
    const outcomes = await sendAll(env, account.login, [{ title: expiryText(expires), body: 'Tippe hier, um einen neuen zu erstellen. Das dauert eine Minute.', tag: 'token', open: 'token' }]);
    console.log(JSON.stringify({ event: 'token_reminder', outcomes }));
    if (!lost(outcomes)) reminded = due;
  }
  if (next !== account.seen) await env.DB.prepare('UPDATE account SET seen = ? WHERE login = ?').bind(next, account.login).run();
  if (expires !== account.expires || reminded !== account.reminded) {
    // Nur wenn inzwischen kein neuer Token eingetragen wurde, sonst gälte dessen Ablauf nicht mehr.
    await env.DB.prepare('UPDATE account SET expires = ?, reminded = ? WHERE login = ? AND token = ?').bind(expires, reminded, account.login, account.token).run();
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    try {
      return await api(request, env, pathname);
    } catch (err) {
      console.error(JSON.stringify({ event: 'api_error', message: err.message }));
      return json({ error: 'Der Server hat einen Fehler. Versuch es später erneut.' }, 500);
    }
  },
  async scheduled(_event, env) {
    await check(env);
  },
};
