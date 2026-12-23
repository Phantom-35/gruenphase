// Server für Mitteilungen. Die App selbst kommt als statische Dateien aus public/.
import { AuthError, createGitHub } from '../public/github.js';
import { expiryText, parseExpiry, stage } from '../public/expiry.js';
import { findNews, toMessages } from './notify.js';
import { fromB64, sendPush, toB64, validSubscription, vapidPublicKey } from './webpush.js';

// So oft hintereinander muss GitHub den Token ablehnen, bevor er als abgelaufen gilt. Einmal kann ein Aussetzer sein.
const DENIED_MAX = 5;
const SUBJECT = 'https://github.com/Phantom-35/gruenphase';
// GitHub verlangt einen User-Agent, im Browser setzt ihn der Browser.
const github = (token) => createGitHub(token, (url, init) => fetch(url, { ...init, headers: { ...init.headers, 'User-Agent': 'gruenphase' } }));
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

const tokenKey = (env) => crypto.subtle.importKey('raw', fromB64(env.TOKEN_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
const aad = (login) => new TextEncoder().encode(login);
async function seal(env, login, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(login) }, await tokenKey(env), new TextEncoder().encode(token));
  return `${toB64(iv)}.${toB64(data)}`;
}
async function unseal(env, login, sealed) {
  const [iv, data] = sealed.split('.').map(fromB64);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(login) }, await tokenKey(env), data));
}

const reminderKey = (expires) => (stage(expires) ? `${expires}|${stage(expires)}` : null);
// Nicht nachts wecken: Erinnerungen kommen nur zwischen 9 und 21 Uhr.
function daytime(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Berlin' }).format(now));
  return hour >= 9 && hour < 21;
}

async function sendAll(env, login, messages, endpoint = null) {
  const { results } = await env.DB.prepare('SELECT endpoint, p256dh, auth FROM device WHERE login = ? AND (? IS NULL OR endpoint = ?)').bind(login, endpoint, endpoint).all();
  const outcomes = [];
  for (const device of results) {
    for (const message of messages) {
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
]);

async function api(request, env, path) {
  if (path === '/api/push/key' && request.method === 'GET') return json({ key: vapidPublicKey(JSON.parse(env.VAPID_KEY)) });
  if (path !== '/api/push') return json({ error: 'Nicht gefunden' }, 404);
  if (request.method !== 'POST' && request.method !== 'DELETE') return json({ error: 'Nicht erlaubt' }, 405);

  const token = /^Bearer ([\w-]{10,300})$/.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token) return json({ error: 'Token fehlt' }, 401);
  if (Number(request.headers.get('Content-Length') ?? Infinity) > 4000) return json({ error: 'Anfrage zu groß' }, 413);
  const body = await request.json().catch(() => null);
  if (!validSubscription(body?.subscription)) return json({ error: 'Dieses Gerät wird nicht unterstützt' }, 400);

  let login;
  let expires;
  try {
    const gh = github(token);
    login = await gh.login();
    expires = parseExpiry(gh.expiry());
  } catch (err) {
    return err instanceof AuthError ? json({ error: err.message }, 401) : json({ error: err.message }, 502);
  }
  if (!same(login, env.ALLOWED_LOGIN)) return json({ error: 'Mitteilungen gibt es hier nur für das Konto, dem diese App gehört' }, 403);

  const { endpoint, keys } = body.subscription;
  if (request.method === 'DELETE') {
    await removeDevice(env, login, endpoint);
    return json({ ok: true });
  }
  await env.DB.batch([
    env.DB.prepare('INSERT INTO account (login, token, expires, reminded) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (login) DO UPDATE SET token = ?2, expires = ?3, reminded = ?4, denied = 0')
      // Wer die App gerade offen hat, sieht den Hinweis dort. Diese Stufe braucht dann keine Mitteilung mehr.
      .bind(login, await seal(env, login, token), expires, reminderKey(expires)),
    env.DB.prepare('INSERT INTO device (endpoint, login, p256dh, auth) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (endpoint) DO UPDATE SET login = ?2, p256dh = ?3, auth = ?4').bind(endpoint, login, keys.p256dh, keys.auth),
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

export async function check(env) {
  const account = await env.DB.prepare('SELECT login, token, seen, expires, reminded, denied FROM account WHERE login = ? COLLATE NOCASE').bind(env.ALLOWED_LOGIN).first();
  if (!account) return;
  let result;
  let expires;
  try {
    const gh = github(await unseal(env, account.login, account.token));
    result = await gh.list();
    expires = parseExpiry(gh.expiry());
  } catch (err) {
    if (!(err instanceof AuthError)) throw err;
    const denied = account.denied + 1;
    const over = account.expires && new Date(account.expires) <= new Date();
    if (denied < DENIED_MAX && !over) {
      await env.DB.prepare('UPDATE account SET denied = ? WHERE login = ? AND token = ?').bind(denied, account.login, account.token).run();
      return;
    }
    const outcomes = await sendAll(env, account.login, [{ title: 'GitHub-Token abgelaufen', body: 'Tippe hier und erstelle einen neuen, dann kommen wieder Mitteilungen.', tag: 'token', open: 'token' }]);
    if (lost(outcomes)) return;
    // Nur löschen, wenn nicht gerade ein neuer Token eingetragen wurde.
    await env.DB.prepare('DELETE FROM account WHERE login = ? AND token = ?').bind(account.login, account.token).run();
    return;
  }
  if (account.denied) await env.DB.prepare('UPDATE account SET denied = 0 WHERE login = ?').bind(account.login).run();
  const { news, seen, ready } = findNews(account.seen === null ? null : JSON.parse(account.seen), result.prs, result.partial);
  let next = JSON.stringify(seen);
  if (news.length) {
    const outcomes = await sendAll(env, account.login, toMessages(news, ready));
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
