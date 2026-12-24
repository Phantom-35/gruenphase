import { AuthError, HISTORY_MAX, classify, closeOne, createGitHub, mergeOne, rerunFailed, updateOne } from './github.js';
import { advise, claudePrompt, claudeUrl } from './advice.js';
import { createDemo } from './demo.js';
import { parsePatch } from './diff.js';
import { KEEP_DAYS, RENEW_URL, expiryText, stage } from './expiry.js';
import { play, snapshot } from './motion.js';
import { OWNER, PRIVACY_DATE, SECTIONS, STATIONS } from './privacy.js';
import * as push from './push.js';
import { dropSplash, runSplash } from './splash.js';
import { RELEASED, VERSION } from './version.js';

const TOKEN_KEY = 'gruenphase.token';
const LATER_KEY = 'gruenphase.push-spaeter';
const EXPIRES_KEY = 'gruenphase.ablauf';
const CLAUDE_OFF_KEY = 'gruenphase.claude-aus';
const BRANCH_KEEP_KEY = 'gruenphase.branch-behalten';
const HIDDEN_KEY = 'gruenphase.ausgeblendet';
const GROUPS = [
  ['ready', 'Bereit'],
  ['running', 'Tests laufen'],
  ['problem', 'Braucht dich'],
  ['untested', 'Ohne Tests'],
  ['outside', 'Von außen'],
  ['draft', 'Entwürfe'],
];

const app = document.getElementById('app');
const live = document.getElementById('live');
const state = {
  api: null, demo: false, user: null, prs: null, partial: false, error: null, loginError: null,
  repo: null, open: new Set(), failed: new Map(), merging: new Set(), merged: [], batch: null, loading: false, updated: null,
  token: null, push: null, pushBusy: false, pushError: null, expires: null,
  acting: new Map(), history: null, historyOpen: null, historyError: null,
  repos: [], hidden: new Set(), hiddenError: null, waiting: new Map(),
};
let timer = 0;
let session = 0;
let drawnDay = ''; // „Heute“, „Gestern“ und der Hinweis zum Token hängen vom Tag ab
let known = new Set(); // schon gezeigte Pull Requests, neue leuchten kurz auf

// ---------- DOM-Helfer. Texte von GitHub landen immer als Text im DOM, nie als HTML. ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}
const SHAPES = {
  ready: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M7.5 12.3l3 3 6-6.4',
  running: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6.5V12l3.5 2.2',
  problem: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M8.7 8.7l6.6 6.6M15.3 8.7l-6.6 6.6',
  outside: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4.5 20.5c1-4 4-6 7.5-6s6.5 2 7.5 6',
  untested: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M8 12h8',
  merged: 'M7 8.5v7M7 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M7 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M17 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M7 8.5c.5 2.5 3 3.5 7.5 3.5',
  down: 'M6 9l6 6 6-6',
  draft: 'M4 20l1-4.5L16.5 4 20 7.5 8.5 19 4 20',
  close: 'M6 6l12 12M18 6L6 18',
  out: 'M9 5H5v14h14v-4M13 5h6v6M19 5l-8.5 8.5',
  spark: 'M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3',
  refresh: 'M20 11a8 8 0 1 0-2.3 6.3M20 4.5V11h-6.5',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4.5 20.5c1-4 4-6 7.5-6s6.5 2 7.5 6',
  eye: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
};
SHAPES.ok = SHAPES.ready; SHAPES.failed = SHAPES.problem; SHAPES.skipped = SHAPES.untested;
const icon = (name) => svg('svg', {
  viewBox: '0 0 24 24', width: 22, height: 22, fill: 'none', stroke: 'currentColor',
  'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
}, svg('path', { d: SHAPES[name] }));

// Laufende Tests: der Ring füllt sich mit jedem fertigen Test.
function progressRing(pr) {
  const total = pr.checks.length;
  const share = total ? pr.checks.filter((c) => c.state !== 'running').length / total : 0;
  const ring = { cx: 12, cy: 12, r: 9.5, pathLength: 100 };
  return svg('svg', { viewBox: '0 0 24 24', width: 22, height: 22, fill: 'none', 'stroke-width': 3, 'aria-hidden': 'true' },
    svg('circle', { ...ring, class: 'ring-bg' }),
    svg('circle', { ...ring, class: 'ring', transform: 'rotate(-90 12 12)', 'stroke-dasharray': `${Math.max(share * 100, 6)} 100` }));
}

const plural = (n) => `${n} ${n === 1 ? 'Pull Request' : 'Pull Requests'}`;
const say = (text) => { live.textContent = text; };

// Große Rückmeldung nach jeder Aktion. Liegt außerhalb von #app, damit Neuzeichnen sie nicht wegnimmt.
let resultTimer = 0;
function hideResult(card) {
  if (!card || card.classList.contains('out')) return;
  card.classList.add('out');
  setTimeout(() => card.remove(), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 420);
}
function showResult(kind, symbol, title, lines = []) {
  document.querySelectorAll('.result').forEach(hideResult);
  clearTimeout(resultTimer);
  const card = h('section', { cls: `result ${kind}` },
    h('span', { cls: 'seal' }, icon(symbol)),
    h('div', { cls: 'words' },
      h('h2', {}, title),
      lines.slice(0, 4).map((l) => h('p', {}, l)),
      lines.length > 4 && h('p', {}, `und ${lines.length - 4} weitere`)),
    h('button', { cls: 'icon-btn', 'aria-label': 'Meldung schließen', onclick: () => hideResult(card) }, icon('close')));
  document.body.append(card);
  say([title, ...lines].join('. '));
  resultTimer = setTimeout(() => hideResult(card), kind === 'bad' ? 9000 : 6000);
}
const label = (pr) => `${pr.repoName} #${pr.number}: ${pr.title}`;

// ---------- Daten ----------
const visible = () => (state.prs ?? []).filter((p) => !state.repo || p.repo === state.repo);
const inGroup = (group, prs = visible()) => prs.filter((p) => classify(p).group === group);

// Was die Ansicht zeigt. Nur wenn sich daran etwas ändert, wird neu gezeichnet.
const shown = () => JSON.stringify([state.user, state.prs, state.partial, state.error, state.repo, [...state.failed.keys()]]);
const day = () => `${new Date().toDateString()} ${stage(state.expires)}`;
let turn = 0;
let lastFull = 0;

// quick fragt nur die gezeigten Pull Requests ab: eine Abfrage statt zwei, und in einer halben Sekunde da.
async function refresh({ quick = false } = {}) {
  if (state.loading || state.merging.size || state.batch || !state.api) return;
  clearTimeout(timer);
  const mine = session;
  const my = ++turn;
  const before = shown();
  state.loading = true;
  if (!state.prs) render();
  else if (!quick) app.querySelector('[data-key=refresh]')?.classList.add('spin');
  // Wurde inzwischen gemergt, ist die Antwort veraltet und brächte den Pull Request kurz zurück.
  const stale = () => my !== turn || state.batch;
  try {
    const answer = quick ? await state.api.peek(state.prs.map((p) => p.id)) : await state.api.list();
    if (mine !== session || stale()) return;
    const prs = answer.prs.filter((p) => !state.hidden.has(p.repo));
    if (!quick) lastFull = Date.now();
    const ids = (all) => all.map((p) => p.id).sort().join();
    const changed = state.prs && ids(state.prs) !== ids(prs);
    Object.assign(state, answer, { prs, error: null, updated: new Date() });
    if (changed && !state.acting.size && historyShown()) loadHistory();
    for (const [id, f] of state.failed) {
      const pr = prs.find((p) => p.id === id);
      if (pr ? pr.headOid !== f.oid : f.oid) state.failed.delete(id);
    }
    updateBadge();
    if (state.repo && !prs.some((p) => p.repo === state.repo)) state.repo = null;
  } catch (err) {
    if (mine !== session || stale()) return;
    if (err instanceof AuthError) return logout(err.message);
    // Ein kurzer Aussetzer ist noch keine Meldung wert. Die nächste volle Abfrage zeigt, ob es klemmt.
    if (quick) lastFull = 0;
    else state.error = err.message;
  } finally {
    if (mine === session && my === turn) state.loading = false;
  }
  if (shown() !== before || day() !== drawnDay) render();
  else {
    app.querySelector('[data-key=refresh]')?.classList.remove('spin');
    const sub = app.querySelector('.hero .sub');
    if (sub) sub.textContent = sub.textContent.replace(/Stand \d\d:\d\d/, `Stand ${clock()}`);
  }
  // Der Server mergt Vorgemerktes selbst oder gibt es auf. Einmal pro Minute nachfragen reicht.
  if (state.waiting.size && Date.now() - waitingAt > 60000) loadWaiting();
  if (state.push && Date.now() - syncedAt > 864e5) syncPush();
  schedule();
}

const clock = () => state.updated.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

// Alle 5 Sekunden schnell, alle 15 voll. Das sind rund 1.000 der 5.000 Abfragen, die GitHub pro Stunde erlaubt.
// Wird das Kontingent knapp, weil noch andere Programme es nutzen, geht es langsamer weiter.
function schedule() {
  clearTimeout(timer);
  if (document.hidden || !state.api) return;
  const slow = state.error || state.api.left?.() < 1500;
  timer = setTimeout(() => refresh({ quick: !slow && Boolean(state.api?.peek && state.prs?.length) && Date.now() - lastFull < 14000 }),
    slow ? 30000 : state.prs?.length ? 5000 : 10000);
}


async function merge(prs, options = {}) {
  if (state.merging.size || state.batch || !prs.length) return;
  const mine = session;
  const { api } = state;
  const done = [];
  const notes = [];
  let reason = null;
  let stop = null;
  state.batch = { index: 0, total: prs.length };
  for (const pr of prs) {
    state.batch.index++;
    state.merging = new Set([pr.id]);
    state.failed.delete(pr.id);
    render();
    try {
      await mergeOne(api, pr, options);
      done.push(pr);
      if (mine === session) {
        state.prs = state.prs.filter((p) => p.id !== pr.id);
        state.merged.unshift(pr);
      }
      // Der Merge ist durch. Bleibt der Branch stehen, ist das nur einen Hinweis wert.
      if (cleanupOn()) await api.removeBranch(pr).catch(() => notes.push(`Der Branch ${pr.branch} ließ sich nicht löschen.`));
    } catch (err) {
      if (err instanceof AuthError) stop = err;
      else state.failed.set(pr.id, { text: err.message, oid: pr.headOid });
      reason ??= err.message;
    }
    if (mine !== session) return;
    if (stop) break;
  }
  state.merging = new Set();
  state.batch = null;
  if (stop) return logout(stop.message);
  const left = prs.length - done.length;
  if (historyShown()) loadHistory();
  if (!done.length) showResult('bad', 'problem', 'Nicht gemergt', [left > 1 ? `${left} Pull Requests sind noch offen. Der Grund steht jeweils dabei.` : reason]);
  else {
    showResult('merged', 'merged', prs.length === 1 ? 'Erfolgreich gemergt' : left ? `${done.length} von ${prs.length} gemergt` : `${plural(done.length)} gemergt`,
      [...(left ? [`${left} ${left === 1 ? 'ist' : 'sind'} noch offen. Der Grund steht jeweils dabei.`] : []), ...notes, ...done.map(label)]);
  }
  render();
  state.loading = false;
  refresh();
}

// Schließen, wieder öffnen und Tests neu starten: ein PR, eine Aktion, danach neu laden.
async function act(pr, doing, done, run) {
  if (state.acting.has(pr.id) || state.batch) return;
  const mine = session;
  state.acting.set(pr.id, doing);
  state.failed.delete(pr.id);
  render();
  try {
    await run(state.api);
    if (mine !== session) return;
    showResult(...done, [label(pr)]);
    // Ein laufendes Laden kennt die Änderung noch nicht. Erst abwarten, dann frisch holen.
    while (state.loading && mine === session) await sleep(200);
    if (mine !== session) return;
    await refresh();
    if (mine === session && historyShown()) await loadHistory();
  } catch (err) {
    if (mine !== session) return;
    if (err instanceof AuthError) return logout(err.message);
    state.failed.set(pr.id, { text: err.message, oid: pr.headOid });
    showResult('bad', 'problem', 'Hat nicht geklappt', [err.message]);
  }
  if (mine !== session) return;
  state.acting.delete(pr.id);
  render();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Ist nichts offen, zeigt die Seite den Verlauf von selbst. Sonst entscheidet der Klick.
const historyShown = () => state.historyOpen ?? state.prs?.length === 0;
const cleanupOn = () => !localStorage.getItem(BRANCH_KEEP_KEY);
const claudeOn = () => !localStorage.getItem(CLAUDE_OFF_KEY);

async function loadHistory() {
  const mine = session;
  state.historyError = null;
  try {
    const history = await state.api.history(state.hidden);
    if (mine === session) state.history = history;
  } catch (err) {
    if (mine !== session) return;
    if (err instanceof AuthError) return logout(err.message);
    state.historyError = err.message;
  }
  if (mine === session) render();
}

// Zahl am App-Symbol: so viele sind bereit zum Mergen.
function updateBadge() {
  if (state.demo || !navigator.setAppBadge) return;
  const n = inGroup('ready', state.prs ?? []).length;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

function learnExpiry(answer) {
  if (!answer || !('expires' in answer)) return;
  state.expires = answer.expires;
  if (answer.expires) localStorage.setItem(EXPIRES_KEY, answer.expires);
  else localStorage.removeItem(EXPIRES_KEY);
}

// ---------- Mergen, sobald grün: vorgemerkt wird hier, gemergt wird vom Server ----------
let waitingAt = 0;
const waits = (pr) => state.waiting.get(pr.id) === pr.headOid;
async function loadWaiting() {
  if (!state.api || state.acting.size) return;
  const mine = session;
  waitingAt = Date.now();
  try {
    const list = state.demo ? state.api.waiting() : state.push ? await push.waiting(state.token) : [];
    if (mine !== session || state.acting.size) return;
    const before = JSON.stringify([...state.waiting]);
    state.waiting = new Map(list.map((w) => [w.id, w.oid]));
    if (JSON.stringify([...state.waiting]) !== before) render();
  } catch { /* Beim nächsten Mal wieder. Bis dahin gilt der letzte bekannte Stand. */ }
}

function setWaiting(pr, on) {
  if (on && !state.demo && !state.push) return askServer(pr);
  return act(pr, on ? 'Wird vorgemerkt …' : 'Wird abgebrochen …',
    on ? ['running', 'merged', 'Wird gemergt, sobald grün'] : ['closed', 'close', 'Merge abgebrochen'], async (api) => {
      if (state.demo) api.setWaiting(pr, on);
      else await push.setWaiting(state.token, pr, on, cleanupOn());
      on ? state.waiting.set(pr.id, pr.headOid) : state.waiting.delete(pr.id);
      waitingAt = Date.now();
    });
}

// ---------- Ausgeblendete Repos, je Gerät ----------
let syncing = Promise.resolve();
function setHidden(repo, hide) {
  hide ? state.hidden.add(repo) : state.hidden.delete(repo);
  state.hiddenError = null;
  state.prs = (state.prs ?? []).filter((p) => !state.hidden.has(p.repo));
  if (state.repo && !state.prs.some((p) => p.repo === state.repo)) state.repo = null;
  lastFull = 0;
  updateBadge();
  render();
  refresh();
  if (state.history) loadHistory();
  if (state.demo) return;
  localStorage.setItem(HIDDEN_KEY, JSON.stringify([...state.hidden]));
  // Nacheinander, damit am Ende der letzte Stand auf dem Server steht.
  const mine = session;
  syncing = syncing.then(() => push.sync(state.token, [...state.hidden])).catch(() => {
    if (mine !== session) return;
    state.hiddenError = 'Der Server ist nicht erreichbar. Mitteilungen richten sich erst danach, wenn du die App das nächste Mal öffnest.';
    updateSettings?.();
  });
}

async function setPush(on) {
  if (state.pushBusy) return;
  state.pushBusy = true;
  state.pushError = null;
  render();
  try {
    learnExpiry(on ? await push.turnOn(state.token, [...state.hidden]) : await push.turnOff(state.token));
  } catch (err) {
    state.pushError = err.message;
  }
  state.push = await push.isOn();
  state.pushBusy = false;
  render();
  loadWaiting();
  if (!state.pushError && !updateSettings) showResult('ready', 'ready', state.push ? 'Mitteilungen sind an' : 'Mitteilungen sind aus');
}

// Ein gespeicherter Token hat schon funktioniert. Lehnt GitHub ihn ab, erst zweimal nachfragen, dann abmelden.
const RETRIES = [2000, 5000];

function connect(token, retries = []) {
  const isOn = push.isOn();
  // Schon vor dem ersten Laden, sonst blitzen ausgeblendete Repos kurz auf.
  const hidden = new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]'));
  start(createGitHub(token, undefined, retries), false, isOn, hidden);
  state.token = token;
  state.expires = localStorage.getItem(EXPIRES_KEY);
  const mine = session;
  isOn.then((on) => { if (mine === session) { state.push = on; render(); loadWaiting(); } }).catch(() => {});
  syncPush();
}

// Meldet dem Server, dass die App noch benutzt wird, sonst löscht er nach KEEP_DAYS den Token.
// Beim Start und danach einmal am Tag, denn eine installierte App startet oft wochenlang nicht neu.
let syncedAt = 0;
async function syncPush() {
  const mine = session;
  syncedAt = Date.now();
  try {
    const answer = await push.sync(state.token, [...state.hidden]);
    if (!answer || mine !== session) return;
    learnExpiry(answer);
    render();
  } catch {
    syncedAt -= 23 * 36e5; // in einer Stunde noch einmal
  }
}

// Holt das Profilbild vorab, damit es nicht erst in der fertigen App auftaucht.
async function loadAvatar() {
  if (!state.user?.avatar) return;
  const img = new Image();
  img.src = state.user.avatar;
  await Promise.race([img.decode().catch(() => {}), sleep(1500)]);
}

function start(api, demo = false, isOn = null, hidden = new Set()) {
  session++;
  Object.assign(state, {
    api, demo, token: null, push: null, pushError: null, expires: null, user: null, prs: null, error: null, loginError: null, repo: null, loading: false, batch: null, updated: null,
    open: new Set(), failed: new Map(), merging: new Set(), merged: [],
    acting: new Map(), history: null, historyOpen: null, historyError: null,
    repos: [], hidden, hiddenError: null, waiting: new Map(),
  });
  // Alles gleichzeitig laden und erst dann die App zeigen.
  const prs = refresh().then(loadAvatar);
  const past = loadHistory();
  runSplash([
    ['App wird gestartet', Promise.race([isOn, sleep(1500)])],
    ['Pull Requests werden geladen', prs],
    ['Verlauf wird geladen', past],
  ]);
}
function logout(message = null) {
  session++;
  clearTimeout(timer);
  if (!state.demo) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(EXPIRES_KEY);
    navigator.clearAppBadge?.().catch(() => {});
  }
  Object.assign(state, { api: null, token: null, push: null, expires: null, prs: null, user: null, loginError: message, loading: false, batch: null, merging: new Set() });
  // Offene Dialoge gehören zum alten Konto.
  document.querySelectorAll('dialog').forEach((d) => d.close());
  render();
}

// Von Hand abmelden: Der Server soll den Token ebenfalls vergessen.
async function signOut() {
  const { token } = state;
  if (!state.demo) localStorage.removeItem(HIDDEN_KEY);
  logout();
  if (!token) return;
  try {
    await push.turnOff(token);
  } catch {
    await push.forget().catch(() => {});
    showResult('bad', 'problem', 'Auf dem Server nicht gelöscht', ['Du bist abgemeldet, aber der Server war nicht erreichbar und hat deinen Token noch. Lösch ihn am besten bei GitHub, dann ist er sofort wertlos.']);
  }
}

// ---------- Ansicht ----------
// Jeder PR ist ein Branch: grüne erreichen main, laufende sind gestrichelt, blockierte enden vorher.
function graph(prs) {
  const lanes = prs.slice(0, 6);
  const g = svg('svg', { viewBox: '0 0 340 104', class: 'graph', 'aria-hidden': 'true' });
  g.append(svg('path', { class: 'trunk', d: 'M2 92H338' }));
  const step = lanes.length > 1 ? Math.min(52, 250 / (lanes.length - 1)) : 0;
  lanes.forEach((pr, i) => {
    const x = 10 + i * step;
    const { group } = classify(pr);
    const reaches = group === 'ready' || group === 'running';
    const d = reaches ? `M${x} 14c36 0 30 78 70 78` : `M${x} 14c14 0 21 12 26 28`;
    g.append(svg('g', { 'data-lane': pr.id, 'data-x': x, class: `${group}${state.merging.has(pr.id) ? ' merging' : ''}` },
      svg('path', { class: 'lane', d }), svg('circle', { cx: x, cy: 14, r: 9 })));
  });
  return g;
}

// Das Häkchen aus der Startanimation: alles erledigt.
function mark() {
  const node = (cx, cy) => svg('circle', { cx, cy, r: 34 });
  return svg('svg', { viewBox: '80 116 352 300', class: 'mark', 'aria-hidden': 'true' },
    svg('path', { class: 'short', d: 'M136 270C170 276 200 306 218 358' }), svg('path', { d: 'M218 358C246 276 300 208 376 166' }),
    node(136, 270), node(218, 358), node(376, 166));
}

function headline(ready, running, problem, total) {
  if (state.prs === null) return state.error ? 'Keine Verbindung' : 'Pull Requests werden geladen';
  if (state.batch) return state.batch.total > 1 ? `Merge ${state.batch.index} von ${state.batch.total}` : 'Wird gemergt';
  if (ready) return `${plural(ready)} ${ready === 1 ? 'kann' : 'können'} rein`;
  if (problem) return `${plural(problem)} ${problem === 1 ? 'braucht' : 'brauchen'} dich`;
  if (running) return `${plural(running)} noch in Prüfung`;
  return total ? 'Nichts bereit zum Mergen' : 'Nichts offen';
}

const brand = () => h('span', { cls: 'name' }, h('img', { src: 'icons/logo.svg', alt: '', width: 30, height: 30 }), 'Grünphase');

function hero() {
  const prs = visible();
  const ready = inGroup('ready');
  const running = inGroup('running').length;
  const order = GROUPS.map(([k]) => k);
  const sorted = [...prs].sort((a, b) => order.indexOf(classify(a).group) - order.indexOf(classify(b).group));
  const rest = prs.length - ready.length;
  let sub = null;
  if (state.updated && !state.batch) {
    const time = clock();
    sub = ready.length && rest ? `${rest} weitere offen, Stand ${time}` : !ready.length && running && inGroup('problem').length ? `${running} noch in Prüfung, Stand ${time}` : `Stand ${time}`;
  }
  if (state.updated && !prs.length) {
    const today = (state.history ?? []).filter((p) => p.merged && when(p.closedAt) === 'Heute').length;
    sub = `${today ? `Heute schon ${today} gemergt. ` : ''}Neue erscheinen hier von selbst. ${sub}`;
  }
  if (state.batch) {
    const current = state.prs.find((p) => state.merging.has(p.id));
    if (current) sub = `${current.repoName} #${current.number}`;
  }
  const clear = state.prs?.length === 0;
  const go = ready.length > 0 || state.batch || clear;
  // Rot füllt den Kopf nur, wenn nichts bereit ist. Sonst liegt es als eigener Streifen unter dem Grün.
  const problems = inGroup('problem');
  const alert = !go && problems.length > 0;
  const strip = go && problems.length > 0 && h('button', {
    cls: 'strip', 'data-key': 'strip', onclick: () => document.getElementById('g-problem')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }),
  }, icon('problem'), h('span', {}, problems.length === 1 ? `${problems[0].repoName}: ${classify(problems[0]).text}` : `${plural(problems.length)} brauchen dich`), icon('down'));
  return [h('header', { cls: `hero${go ? ' go' : ''}${alert ? ' alert' : ''}${strip ? ' split' : ''}${clear ? ' clear' : ''}` },
    h('div', { cls: 'bar' },
      brand(),
      h('button', { cls: `icon-btn${state.loading ? ' spin' : ''}`, 'data-key': 'refresh', 'aria-label': 'Aktualisieren', onclick: refresh }, icon('refresh')),
      h('button', { cls: 'icon-btn', 'data-key': 'account', 'aria-label': 'Einstellungen', onclick: settingsPage },
        state.user?.avatar ? h('img', { src: state.user.avatar, alt: '' }) : icon('user'))),
    h('div', { cls: 'lead' },
      h('div', { cls: 'words' },
        h('h1', {}, headline(ready.length, running, inGroup('problem').length, prs.length)),
        sub && h('p', { cls: 'sub' }, sub)),
      prs.length > 0 && graph(sorted),
      clear && mark(),
      (ready.length > 0 || state.batch) && h('div', { cls: 'dock' },
        h('button', { cls: 'big', 'data-key': 'all', disabled: Boolean(state.batch), onclick: () => merge(ready) },
          state.batch ? 'Wird gemergt …' : ready.length === 1 ? 'Den grünen mergen' : `Alle ${ready.length} grünen mergen`)))), strip].filter(Boolean);
}

function openDialog(...kids) {
  const dialog = h('dialog', { 'aria-labelledby': 'dlg' }, ...kids);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

function ask(pr, { title, text, yes, danger }, go) {
  const dialog = openDialog(
    h('h2', { id: 'dlg' }, title),
    h('p', { cls: 'which' }, label(pr)),
    h('p', {}, text),
    h('button', { cls: `big${danger ? ' danger' : ''}`, onclick: () => { dialog.close(); go(); } }, yes),
    h('button', { cls: 'big dark', autofocus: true, onclick: () => dialog.close() }, 'Abbrechen'));
}

const askClose = (pr) => ask(pr, {
  title: 'Pull Request schließen?', yes: 'Schließen', danger: true,
  text: 'Er wird nicht gemergt. Der Branch bleibt erhalten, und im Verlauf kannst du ihn wieder öffnen.',
}, () => act(pr, 'Wird geschlossen …', ['closed', 'problem', 'Pull Request geschlossen'], (api) => closeOne(api, pr)));

const askRerun = (pr) => ask(pr, {
  title: 'Tests neu starten?', yes: 'Neu starten',
  text: 'Nur die fehlgeschlagenen Tests laufen noch einmal. Das verbraucht Actions-Minuten bei GitHub.',
}, () => act(pr, 'Tests starten neu …', ['running', 'refresh', 'Tests neu gestartet'], async (api) => {
  await rerunFailed(api, pr);
  await sleep(state.demo ? 0 : 4000); // GitHub meldet den neuen Lauf erst nach ein paar Sekunden.
}));

// Der Server kann nur mergen, wenn er den Token hat, und den hat er nur mit Mitteilungen.
const askServer = (pr) => (push.supported() ? ask(pr, {
  title: 'Dafür braucht es Mitteilungen', yes: 'Einschalten und vormerken',
  text: `Dein Server übernimmt den Merge, auch wenn die App zu ist, und sagt dir Bescheid. ${PUSH_INFO}`,
}, async () => {
  await setPush(true);
  if (state.push) setWaiting(pr, true);
  else showResult('bad', 'problem', 'Nicht vorgemerkt', [state.pushError ?? 'Mitteilungen ließen sich nicht einschalten.']);
}) : showResult('bad', 'problem', 'Geht hier nicht', ['Das geht nur in der installierten App. Auf dem iPhone brauchst du iOS 16.4 oder neuer.']));

const updateBranch = (pr) => act(pr, 'Branch wird aktualisiert …', ['running', 'refresh', 'Branch aktualisiert'], async (api) => {
  await updateOne(api, pr);
  await sleep(state.demo ? 0 : 3000); // GitHub legt den neuen Commit erst nach einem Moment an.
});

const askForce = (pr) => ask(pr, {
  title: 'Ohne fertige Tests mergen?', yes: 'Trotzdem mergen', danger: true,
  text: `${classify(pr).text}. Ob der Rest grün wird, weiß noch niemand. Das lässt sich nicht einfach zurücknehmen.`,
}, () => merge([pr], { force: true }));

const askReopen = (pr) => ask(pr, {
  title: 'Wieder öffnen?', yes: 'Wieder öffnen', text: 'Der Pull Request erscheint dann wieder in der Liste.',
}, () => act(pr, 'Wird geöffnet …', ['ready', 'ready', 'Wieder geöffnet'], (api) => api.reopen(pr)));

// Es wird nichts automatisch gesendet: Auftrag ansehen, bei Bedarf ändern, dann selbst bei Claude abschicken.
function claudeDialog(pr) {
  const text = h('textarea', { id: 'auftrag', rows: 9, spellcheck: 'false' });
  text.value = claudePrompt(pr);
  const link = h('a', { cls: 'big link', autofocus: true, target: '_blank', rel: 'noopener', onclick: () => dialog.close() }, 'Bei Claude öffnen');
  const update = () => { link.href = claudeUrl(pr.repo, text.value); };
  text.addEventListener('input', update);
  update();
  const copy = h('button', { cls: 'big dark', onclick: async () => {
    try {
      await navigator.clipboard.writeText(text.value);
      copy.textContent = 'Kopiert';
    } catch {
      text.select();
      copy.textContent = 'Bitte von Hand kopieren';
    }
  } }, 'Auftrag kopieren');
  const dialog = openDialog(
    h('h2', { id: 'dlg' }, 'An Claude senden'),
    h('p', {}, 'Öffnet einen neuen Chat mit diesem Auftrag. Los geht es erst, wenn du dort auf Senden tippst. Oder kopier ihn in einen Chat, der schon läuft.'),
    h('label', { for: 'auftrag' }, 'Auftrag, du kannst ihn ändern'), text,
    link, copy,
    h('button', { cls: 'big dark', onclick: () => dialog.close() }, 'Abbrechen'));
}

const ACTIONS = {
  claude: ['An Claude senden', claudeDialog, 'spark'],
  rerun: ['Tests neu starten', askRerun, 'refresh'],
  update: ['Branch aktualisieren', updateBranch, 'refresh'],
  changes: ['Änderungen ansehen', changesPage, 'eye'],
  force: ['Trotzdem mergen', askForce, 'merged'],
  close: ['Schließen', askClose, 'close'],
};
function actionButton(pr, key) {
  const [label, run, symbol] = ACTIONS[key];
  return h('button', {
    cls: `merge act ${key}`, 'data-key': `${key}-${pr.id}`, disabled: Boolean(state.batch) || state.acting.has(pr.id), onclick: () => run(pr),
  }, icon(symbol), label);
}

function row(pr) {
  const { group, text } = classify(pr);
  const open = state.open.has(pr.id);
  const busy = state.merging.has(pr.id);
  const fail = state.failed.get(pr.id);
  // Klappt nur diese Zeile auf oder zu. Ein komplettes Neuzeichnen würde die Bewegung abschneiden.
  const toggle = () => {
    const now = !state.open.has(pr.id);
    now ? state.open.add(pr.id) : state.open.delete(pr.id);
    li.classList.toggle('open', now);
    li.querySelector('.main').setAttribute('aria-expanded', String(now));
    li.querySelector('.fold').inert = !now;
  };
  const canMerge = group === 'ready' || group === 'untested';
  const tip = advise(pr, claudeOn());
  const acting = state.acting.get(pr.id);
  const canWait = group === 'running' && !state.batch;
  const li = h('li', { cls: `row pr${open ? ' open' : ''}`, 'data-flip': `p-${pr.id}` },
    h('span', { cls: `status ${group}` }, group === 'running' ? progressRing(pr) : icon(group)),
    h('button', { cls: 'main', 'data-key': `row-${pr.id}`, 'aria-expanded': String(open), onclick: toggle },
      h('span', { cls: 'repo' }, `${pr.repoName} #${pr.number}${pr.author === state.user?.login ? '' : ` von ${pr.author}`}`),
      h('span', { cls: 'title' }, pr.title),
      h('span', { cls: 'why' }, /^(main|master)$/.test(pr.base) ? text : `${text}, Ziel: ${pr.base}`, icon('down'))),
    canMerge ? h('button', {
      cls: `merge${group === 'untested' ? ' quiet' : ''}`, 'data-key': `merge-${pr.id}`, disabled: Boolean(state.batch) || Boolean(acting),
      'aria-label': `${pr.repoName} #${pr.number} mergen`, onclick: () => merge([pr], { allowUntested: group === 'untested' }),
    }, busy ? 'Läuft …' : 'Mergen') : canWait ? h('button', {
      cls: 'merge quiet', 'data-key': `wait-${pr.id}`, disabled: Boolean(acting),
      'aria-label': waits(pr) ? `Merge von ${pr.repoName} #${pr.number} abbrechen` : `${pr.repoName} #${pr.number} mergen, sobald alles grün ist`,
      onclick: () => setWaiting(pr, !waits(pr)),
    }, waits(pr) ? 'Abbrechen' : 'Sobald grün') : h('span'),
    fail && h('p', { cls: 'fail', role: 'alert' }, fail.text),
    acting ? h('p', { cls: 'tip-line' }, acting)
      : waits(pr) && (group === 'running' || group === 'ready') ? h('p', { cls: 'tip-line soon' }, icon('merged'), group === 'ready' ? 'Dein Server mergt ihn gleich.' : 'Wird gemergt, sobald alles grün ist.')
      : group === 'problem' && h('div', { cls: 'tip-line' }, h('p', {}, tip.text), tip.primary && actionButton(pr, tip.primary)),
    h('div', { cls: 'fold', inert: !open }, h('div', { cls: 'more' },
      group !== 'problem' && h('p', { cls: 'say' }, tip.text),
      h('p', { cls: 'facts' }, `${pr.branch} nach ${pr.base}`),
      h('p', { cls: 'facts' }, `${pr.files} ${pr.files === 1 ? 'Datei' : 'Dateien'}, +${pr.additions} −${pr.deletions}`),
      pr.checks.length > 0 && h('ul', {}, pr.checks.map((c) => h('li', {},
        h('span', { cls: c.state }, icon(c.state)),
        /^https:\/\//.test(c.url ?? '') ? h('a', { href: c.url, target: '_blank', rel: 'noopener' }, c.name) : c.name))),
      h('div', { cls: 'actions' }, actionButton(pr, 'changes'), tip.others.map((key) => actionButton(pr, key)),
        h('a', { cls: 'merge act', href: pr.url, target: '_blank', rel: 'noopener', 'aria-label': 'Auf GitHub öffnen' }, icon('out'), 'GitHub')))));
  return li;
}

const PUSH_INFO = `Für Mitteilungen liegt dein Token verschlüsselt auf dem Server dieser App bei Cloudflare. Der sieht jede Minute nach und mergt nur, was du mit „Sobald grün“ vormerkst. Gelöscht wird der Token dort, wenn du Mitteilungen auf deinem letzten Gerät ausschaltest oder die App ${KEEP_DAYS} Tage nicht öffnest.`;

function pushCard() {
  if (state.demo || !push.supported() || state.push !== false || Notification.permission === 'denied' || localStorage.getItem(LATER_KEY)) return null;
  return h('section', { cls: 'push-card' },
    h('h2', {}, 'Mitteilung, sobald etwas grün ist'),
    h('p', {}, PUSH_INFO),
    state.pushError && h('p', { cls: 'err', role: 'alert' }, state.pushError),
    h('div', { cls: 'actions' },
      h('button', { cls: 'merge', 'data-key': 'push-on', disabled: state.pushBusy, onclick: () => setPush(true) }, state.pushBusy ? 'Wird eingeschaltet …' : 'Einschalten'),
      h('button', { cls: 'merge quiet', onclick: () => { localStorage.setItem(LATER_KEY, '1'); render(); } }, 'Nicht jetzt')));
}

function tokenCard() {
  if (!stage(state.expires)) return null;
  return h('section', { cls: 'push-card warn', role: 'alert' },
    h('h2', {}, expiryText(state.expires)),
    h('p', {}, 'Ohne neuen Token siehst du keine Pull Requests mehr und bekommst keine Mitteilungen.'),
    h('div', { cls: 'actions' }, h('button', { cls: 'merge', 'data-key': 'renew', onclick: renewDialog }, 'Token erneuern')));
}

// Neuen Token einsetzen, ohne sich abzumelden. Mitteilungen laufen dabei weiter.
function renewDialog() {
  if (!state.api || state.demo || document.querySelector('dialog')) return;
  const input = h('input', { id: 'renew', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'ghp_…', required: true });
  const error = h('p', { cls: 'err', role: 'alert', hidden: true });
  const save = h('button', { cls: 'big', type: 'submit' }, 'Token einsetzen');
  const submit = async (e) => {
    e.preventDefault();
    const token = input.value.trim();
    error.hidden = true;
    save.disabled = true;
    try {
      if (!/^[\w-]+$/.test(token)) throw new Error('Das ist kein GitHub-Token.');
      if (token === state.token) throw new Error('Das ist noch der alte Token.');
      const login = await createGitHub(token).login();
      if (state.user && login !== state.user.login) throw new Error(`Dieser Token gehört zu ${login}, nicht zu ${state.user.login}.`);
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.removeItem(EXPIRES_KEY);
      dialog.close();
      connect(token, RETRIES);
      showResult('ready', 'ready', 'Token erneuert');
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      save.disabled = false;
    }
  };
  const dialog = h('dialog', { 'aria-labelledby': 'dlg' },
    h('h2', { id: 'dlg' }, 'Token erneuern'),
    h('p', {}, 'Wähl bei GitHub ein Ablaufdatum, klick unten auf „Generate token“ und kopier den neuen Token.'),
    h('a', { cls: 'big link', href: RENEW_URL, target: '_blank', rel: 'noopener' }, 'Bei GitHub erstellen'),
    h('form', { onsubmit: submit },
      h('label', { for: 'renew' }, 'Neuer Token'), h('div', { cls: 'field' }, input), error, save,
      h('button', { cls: 'big dark', type: 'button', onclick: () => dialog.close() }, 'Abbrechen')));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

const when = (iso) => {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5);
  return days === 0 ? 'Heute' : days === 1 ? 'Gestern' : `${new Date(iso).toLocaleDateString('de-DE', { day: 'numeric', month: 'long' })}`;
};

const versionText = () => `Version ${VERSION} vom ${new Date(`${RELEASED}T12:00:00`).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}`;
// Unter Anmeldung und Einstellungen: Version, Datenschutz und wer dahintersteckt.
const footer = () => h('footer', { cls: 'version foot' },
  h('span', {}, versionText()), h('button', { 'data-key': 'privacy', onclick: privacyPage }, 'Datenschutz'),
  h('p', {}, 'Inoffiziell, nicht von GitHub.'));
const versionLine = () => h('p', { cls: 'version', 'data-flip': 'version' }, versionText());

// Jedes Repo bekommt eine feste Farbe. Der Name bestimmt sie, bei Gleichstand rückt das nächste weiter.
const COLORS = 7;
function repoColors(names) {
  const taken = new Map();
  for (const name of [...new Set(names)].sort()) {
    let c = [...name].reduce((sum, ch) => (sum * 31 + ch.codePointAt(0)) % 9973, 7) % COLORS;
    for (let i = 0; i < COLORS && [...taken.values()].includes(c); i++) c = (c + 1) % COLORS;
    taken.set(name, c);
  }
  return taken;
}

// Ein Zweig: gemergte fließen in die Hauptlinie, geschlossene enden vorher.
const twig = (merged) => svg('svg', { viewBox: '0 0 56 58', class: 'twig', 'aria-hidden': 'true' },
  svg('path', { pathLength: 100, d: merged ? 'M44 46C44 24 13 32 13 3' : 'M44 46C44 38 39 34 32 31' }),
  svg('circle', { cx: 44, cy: 46, r: 8 }));

function historySection() {
  if (!state.prs) return null;
  const open = historyShown();
  const toggle = () => {
    state.historyOpen = !open;
    render();
    if (open) return;
    app.querySelector('.history')?.classList.add('draw');
    loadHistory();
  };
  const colors = repoColors((state.history ?? []).map((p) => p.repoName));
  const entry = (pr) => {
    const fail = state.failed.get(pr.id);
    const acting = state.acting.get(pr.id);
    return h('li', { cls: `row c${colors.get(pr.repoName)}${pr.merged ? '' : ' closed'}`, 'data-flip': `h-${pr.id}` },
      twig(pr.merged),
      h('a', { cls: 'main', href: pr.url, target: '_blank', rel: 'noopener' },
        h('span', { cls: 'repo' }, `${pr.repoName} #${pr.number}`),
        h('span', { cls: 'title' }, pr.title),
        h('span', { cls: 'why' }, `${new Date(pr.closedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} ${pr.merged ? 'gemergt' : 'geschlossen'}`)),
      pr.canReopen ? h('button', { cls: 'merge quiet', 'data-key': `reopen-${pr.id}`, disabled: Boolean(acting) || Boolean(state.batch), 'aria-label': `${pr.repoName} #${pr.number} wieder öffnen`, onclick: () => askReopen(pr) }, acting ? 'Läuft …' : 'Wieder öffnen') : h('span'),
      fail && h('p', { cls: 'fail', role: 'alert' }, fail.text));
  };
  const days = new Map();
  for (const pr of state.history ?? []) {
    const day = when(pr.closedAt);
    days.set(day, [...(days.get(day) ?? []), pr]);
  }
  const count = (prs) => {
    const merged = prs.filter((p) => p.merged).length;
    return [merged && `${merged} gemergt`, prs.length - merged && `${prs.length - merged} geschlossen`].filter(Boolean).join(', ');
  };
  return h('section', { cls: 'group history', 'data-flip': 'history' },
    h('h2', {}, h('button', { 'data-key': 'history', 'aria-expanded': String(open), onclick: toggle }, 'Verlauf', icon('down'))),
    open && state.historyError && h('p', { cls: 'note bad' }, state.historyError),
    open && !state.history && !state.historyError && h('p', { cls: 'empty' }, 'Wird geladen …'),
    open && state.history && (state.history.length
      ? [h('div', { cls: 'timeline' }, [...days].map(([day, prs]) => h('section', { 'data-flip': `day-${day}` },
        h('h3', {}, day, h('span', {}, count(prs))), h('ul', {}, prs.map(entry))))),
      state.history.length === HISTORY_MAX && h('p', { cls: 'hint' }, `Hier stehen immer die letzten ${HISTORY_MAX}.`)]
      : h('p', { cls: 'empty' }, 'Noch nichts gemergt oder geschlossen.')));
}

function list() {
  const repos = [...new Map((state.prs ?? []).map((p) => [p.repo, p.repoName])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const pill = (repo, name) => h('button', {
    'data-key': `pill-${repo}`, 'aria-pressed': String(state.repo === repo), disabled: Boolean(state.batch),
    onclick: () => { state.repo = repo; render(); },
  }, name);
  return h('main', { cls: 'sheet', 'data-flip': 'sheet' },
    tokenCard(),
    pushCard(),
    repos.length > 1 && h('div', { cls: 'pills', 'data-flip': 'pills', role: 'group', 'aria-label': 'Nach Repository filtern' },
      pill(null, 'Alle Repos'), repos.map(([id, name]) => pill(id, name))),
    state.error && h('p', { cls: 'note bad' }, state.error),
    state.partial && h('p', { cls: 'note' }, 'Einige Repos konnte GitHub mit diesem Token nicht liefern. Die Liste ist vielleicht unvollständig.'),
    GROUPS.map(([key, name]) => {
      const prs = inGroup(key);
      return prs.length > 0 && h('section', { cls: 'group', id: `g-${key}`, 'data-flip': `g-${key}` },
        h('h2', {}, name, h('span', {}, ` ${prs.length}`)), h('ul', {}, prs.map(row)));
    }),
    state.merged.length > 0 && !historyShown() && h('section', { cls: 'group', 'data-flip': 'merged' },
      h('h2', {}, 'Gerade gemergt', h('span', {}, ` ${state.merged.length}`)),
      h('ul', {}, state.merged.map((pr) => h('li', { cls: 'row', 'data-flip': `m-${pr.id}` },
        h('span', { cls: 'status merged' }, icon('merged')),
        h('a', { cls: 'main', href: pr.url, target: '_blank', rel: 'noopener' },
          h('span', { cls: 'repo' }, `${pr.repoName} #${pr.number}`),
          h('span', { cls: 'title' }, pr.title)))))),
    state.prs === null && !state.error && h('div', { cls: 'loading', 'aria-hidden': 'true' }, [1, 2, 3].map(() => h('div'))),
    historySection(),
    state.hidden.size > 0 && state.prs && h('p', { cls: 'version', 'data-flip': 'hidden' }, `${state.hidden.size} ${state.hidden.size === 1 ? 'Repo ist' : 'Repos sind'} ausgeblendet. Ändern kannst du das in den Einstellungen.`),
    versionLine());
}

// Eine installierte App hat auf dem iPhone einen eigenen Speicher: erst installieren, dann den Token eingeben.
function installHint() {
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) return null;
  if (/iPhone|iPad/.test(navigator.userAgent)) {
    return h('p', { cls: 'note tip' }, 'Zuerst installieren: in Safari auf Teilen tippen, dann „Zum Home-Bildschirm“. Danach die App von dort öffnen und den Token erst da eingeben.');
  }
  if (/Android/.test(navigator.userAgent)) {
    return h('p', { cls: 'note tip' }, 'Als App installieren: im Browser-Menü auf „App installieren“ oder „Zum Startbildschirm hinzufügen“ tippen.');
  }
  return null;
}

function login() {
  const input = h('input', { id: 'token', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'ghp_…', required: true });
  const submit = (e) => {
    e.preventDefault();
    const token = input.value.trim();
    if (!/^[\w-]+$/.test(token)) {
      state.loginError = 'Das ist kein GitHub-Token. Er beginnt meist mit ghp_ und hat keine Leerzeichen.';
      return render();
    }
    localStorage.setItem(TOKEN_KEY, token);
    connect(token);
  };
  const lanes = [0, 1, 2].map((i) => svg('g', { class: 'ready' },
    svg('path', { class: 'lane', d: `M${10 + i * 52} 14c36 0 30 78 70 78` }), svg('circle', { cx: 10 + i * 52, cy: 14, r: 9 })));
  return [
    h('header', { cls: 'hero go' },
      h('div', { cls: 'bar' }, brand()),
      h('div', { cls: 'lead' }, h('div', { cls: 'words' }, h('h1', {}, 'Alle grünen Pull Requests auf einmal mergen')),
        svg('svg', { viewBox: '0 0 340 104', class: 'graph', 'aria-hidden': 'true' }, svg('path', { class: 'trunk', d: 'M2 92H338' }), ...lanes))),
    h('main', { cls: 'sheet' },
      installHint(),
      h('ol', { cls: 'steps' },
        h('li', {}, h('a', { href: RENEW_URL, target: '_blank', rel: 'noopener' }, 'Token bei GitHub erstellen'), '. Das Recht „repo“ ist schon angehakt.'),
        h('li', {}, 'Ablaufdatum wählen und den Token kopieren.'),
        h('li', {}, 'Hier einfügen.')),
      h('form', { onsubmit: submit },
        h('label', { for: 'token' }, 'GitHub-Token'),
        h('div', { cls: 'field' }, input,
          h('button', { type: 'button', 'aria-label': 'Token anzeigen oder verbergen', onclick: () => { input.type = input.type === 'password' ? 'text' : 'password'; } }, icon('eye'))),
        state.loginError && h('p', { cls: 'err', role: 'alert' }, state.loginError),
        h('button', { cls: 'big', type: 'submit' }, 'Verbinden'),
        h('p', { cls: 'hint' }, 'Der Token wird auf diesem Gerät gespeichert und geht an GitHub. Schaltest du später Mitteilungen ein, liegt er verschlüsselt auch auf dem Server dieser App. Er kann in deinen Repos schreiben, gib ihn also niemandem.')),
      h('button', { cls: 'text-btn', onclick: () => start(createDemo(), true) }, 'Mit Beispieldaten ausprobieren'),
      footer()),
  ];
}

// Am Handy eine ganze Seite, am PC eine Spalte rechts. Schließt per X, Esc oder Klick daneben.
function openPage(cls, closed, build) {
  const leave = () => {
    dialog.classList.add('out');
    setTimeout(() => dialog.close(), 260);
  };
  const dialog = h('dialog', { cls: `settings ${cls}`, 'aria-labelledby': 'dlg' }, ...build(leave));
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); leave(); });
  dialog.addEventListener('click', (e) => { if (e.target === dialog && e.clientX < dialog.getBoundingClientRect().left) leave(); });
  dialog.addEventListener('close', () => { dialog.remove(); closed(); });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
const pageBar = (title, leave) => h('div', { cls: 'bar' }, h('span', { cls: 'name' }, title),
  h('button', { cls: 'icon-btn', 'aria-label': 'Schließen', onclick: leave }, icon('close')));

function privacyPage() {
  if (document.querySelector('dialog.privacy')) return;
  const part = (p) => {
    if (typeof p === 'string') return h('p', {}, p);
    if (Array.isArray(p)) return h('ul', {}, p.map((item) => h('li', {}, item)));
    return h('a', p.href.startsWith('mailto:') ? { href: p.href } : { href: p.href, target: '_blank', rel: 'noopener' }, p.text);
  };
  openPage('privacy', () => {}, (leave) => [
    h('header', {}, pageBar('Datenschutz', leave),
      h('h1', { id: 'dlg' }, 'Wohin deine Daten gehen')),
    h('div', { cls: 'page' },
      h('ol', { cls: 'stations' }, STATIONS.map((s) => h('li', { cls: s.optional ? 'optional' : '' }, h('b', {}, s.name), h('p', {}, s.text)))),
      SECTIONS.map(([title, parts]) => h('section', {}, h('h2', {}, title), parts.map(part))),
      h('p', { cls: 'version' }, `${OWNER.name}, Stand ${PRIVACY_DATE}`))]);
}

const STATUS = { added: 'neu', removed: 'gelöscht', renamed: 'umbenannt', copied: 'kopiert' };
const LINES_MAX = 1500;
const SIGN = { add: '+', del: '−', same: '' };

// Was der Pull Request ändert. Zeilen entstehen erst beim Aufklappen, damit große Änderungen das Handy nicht bremsen.
async function changesPage(pr) {
  if (document.querySelector('dialog')) return;
  const body = h('div', { cls: 'files' }, h('div', { cls: 'loading', 'aria-hidden': 'true' }, [1, 2, 3].map(() => h('div'))));
  const dialog = openPage('changes', () => app.querySelector(`[data-key="${CSS.escape(`changes-${pr.id}`)}"]`)?.focus({ preventScroll: true }), (leave) => [
    h('header', {}, pageBar('Änderungen', leave),
      h('h1', { id: 'dlg' }, pr.title),
      h('p', {}, `${pr.repoName} #${pr.number}, ${pr.files} ${pr.files === 1 ? 'Datei' : 'Dateien'}, +${pr.additions} −${pr.deletions}`)),
    h('div', { cls: 'page' }, body)]);

  const code = (file) => {
    if (file.patch === null) return h('p', { cls: 'hint' }, file.status === 'renamed' ? `Hieß vorher ${file.before}.` : 'Kein Text oder zu groß. Sieh sie dir auf GitHub an.');
    const lines = parsePatch(file.patch).filter((l, i) => i > 0 || l.text);
    return [h('div', { cls: 'code' }, lines.slice(0, LINES_MAX).map((l) => h('div', { cls: l.kind },
      h('span', { cls: 'no' }, l.number ?? ''), h('span', { cls: 'sign' }, SIGN[l.kind] ?? ''), h('span', { cls: 'text' }, l.text)))),
    lines.length > LINES_MAX && h('p', { cls: 'hint' }, `Noch ${lines.length - LINES_MAX} Zeilen, die stehen auf GitHub.`)].filter(Boolean);
  };
  const box = (file, open) => {
    const details = h('details', {}, h('summary', {},
      h('span', { cls: 'file' }, file.name, STATUS[file.status] && h('em', {}, ` ${STATUS[file.status]}`)),
      h('span', { cls: 'count' }, file.additions > 0 && h('b', { cls: 'plus' }, `+${file.additions}`), file.deletions > 0 && h('b', { cls: 'minus' }, `−${file.deletions}`)),
      icon('down')));
    details.addEventListener('toggle', () => { if (details.open && details.childElementCount === 1) details.append(...[code(file)].flat()); });
    details.open = open;
    return details;
  };
  try {
    const files = await state.api.files(pr);
    let shownLines = 0;
    body.replaceChildren(...files.map((f) => box(f, (shownLines += f.additions + f.deletions) <= 200)),
      files.length < pr.files ? h('p', { cls: 'hint' }, `Hier stehen ${files.length} von ${pr.files} Dateien.`) : '',
      h('a', { cls: 'merge quiet', href: `${pr.url}/files`, target: '_blank', rel: 'noopener' }, 'Auf GitHub ansehen'));
  } catch (err) {
    if (err instanceof AuthError) return dialog.isConnected && logout(err.message);
    body.replaceChildren(h('p', { cls: 'err', role: 'alert' }, err.message));
  }
}

let updateSettings = null;
function settingsPage() {
  if (document.querySelector('dialog')) return;
  const toggle = (props, title, text) => {
    const id = `s-${props['data-key']}`;
    return h('label', { cls: 'option' },
      h('span', {}, h('b', {}, title), h('span', { id }, text)),
      h('input', { type: 'checkbox', role: 'switch', 'aria-describedby': id, ...props }));
  };

  const face = h('span', { cls: 'face' });
  const name = h('h1', { id: 'dlg' });
  const about = h('p', {}, state.demo ? 'Hier wird nichts wirklich gemergt' : 'Mit GitHub verbunden');

  const canPush = push.supported();
  const pushRow = toggle({ 'data-key': 'push', disabled: !canPush, onchange: () => setPush(!state.push) }, 'Auf diesem Gerät',
    canPush ? 'Sobald ein Pull Request grün ist oder dich braucht.' : 'Das geht nur in der installierten App. Auf dem iPhone brauchst du iOS 16.4 oder neuer.');
  const pushError = h('p', { cls: 'err', role: 'alert' });

  const until = h('b');
  const left = h('span');

  const hiddenCount = h('span');
  const hiddenError = h('p', { cls: 'err', role: 'alert' });
  const known = [...new Set([...state.repos, ...state.hidden])].sort((a, b) => a.localeCompare(b));
  const names = known.map((r) => r.split('/')[1]);
  const repoRow = (repo, i) => h('label', { cls: 'option' },
    h('span', {}, h('b', {}, names[i]), names.indexOf(names[i]) !== names.lastIndexOf(names[i]) && h('span', {}, repo.split('/')[0])),
    h('input', { type: 'checkbox', role: 'switch', checked: !state.hidden.has(repo), onchange: (e) => setHidden(repo, !e.target.checked) }));

  const dialog = openPage('', () => {
    updateSettings = null;
    app.querySelector('[data-key=account]')?.focus({ preventScroll: true });
  }, (leave) => [
    h('header', {}, pageBar('Einstellungen', leave),
      h('div', { cls: 'who' }, face, h('div', {}, name, about)),
      svg('svg', { viewBox: '0 0 600 52', class: 'stem', 'aria-hidden': 'true' }, svg('path', { d: 'M44 0C44 28 58 38 92 38H620' }))),
    h('div', { cls: 'page' },
      !state.demo && h('section', {}, h('h2', {}, 'Mitteilungen'), pushRow, pushError, canPush && h('p', { cls: 'hint' }, PUSH_INFO)),
      !state.demo && h('section', {}, h('h2', {}, 'GitHub-Token'),
        h('div', { cls: 'option' }, h('span', {}, until, left),
          h('button', { cls: 'merge', 'aria-label': 'Token erneuern', onclick: () => { dialog.addEventListener('close', () => setTimeout(renewDialog)); dialog.close(); } }, 'Erneuern'))),
      h('section', {}, h('h2', {}, 'Pull Requests'),
        toggle({ 'data-key': 'claude', checked: claudeOn(), onchange: (e) => { e.target.checked ? localStorage.removeItem(CLAUDE_OFF_KEY) : localStorage.setItem(CLAUDE_OFF_KEY, '1'); render(); } },
          '„An Claude senden“ anzeigen', 'Der Knopf erscheint, wenn Claude ein Problem beheben könnte.'),
        toggle({ 'data-key': 'cleanup', checked: cleanupOn(), onchange: (e) => { e.target.checked ? localStorage.removeItem(BRANCH_KEEP_KEY) : localStorage.setItem(BRANCH_KEEP_KEY, '1'); } },
          'Branch nach dem Mergen löschen', 'Branches wie „develop“ bleiben immer stehen, ebenso solche, die ein anderer Pull Request noch braucht.')),
      known.length > 0 && h('section', {}, h('h2', {}, 'Repos'),
        h('details', { cls: 'repos' }, h('summary', {}, hiddenCount, icon('down')),
          h('p', { cls: 'hint' }, 'Ausgeblendete Repos erscheinen auf diesem Gerät nicht, werden nicht mitgemergt und schicken hierher keine Mitteilungen.'),
          known.map(repoRow)), hiddenError),
      h('section', { cls: 'end' },
        h('button', { cls: 'merge quiet', onclick: signOut }, state.demo ? 'Beispieldaten beenden' : 'Abmelden'),
        !state.demo && h('p', { cls: 'hint' }, 'Löscht den Token von diesem Gerät und schaltet hier die Mitteilungen aus. Bei GitHub bleibt er gültig, bis du ihn dort löschst.')),
      footer())]);

  updateSettings = () => {
    hiddenCount.textContent = state.hidden.size ? `${state.hidden.size} von ${known.length} ausgeblendet` : 'Alle werden angezeigt';
    hiddenError.textContent = state.hiddenError ?? '';
    hiddenError.hidden = !state.hiddenError;
    name.textContent = state.demo ? 'Beispieldaten' : state.user?.login ?? 'Dein Konto';
    if (!face.firstChild || (state.user?.avatar && face.firstChild.tagName !== 'IMG')) face.replaceChildren(state.user?.avatar ? h('img', { src: state.user.avatar, alt: '' }) : icon('user'));
    const box = pushRow.querySelector('input');
    box.checked = state.pushBusy ? !state.push : Boolean(state.push);
    box.disabled = !canPush || state.pushBusy;
    pushError.textContent = state.pushError ?? '';
    pushError.hidden = !state.pushError;
    until.textContent = state.expires ? `Gilt bis ${new Date(state.expires).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}` : 'Verbunden';
    left.textContent = state.expires ? `${expiryText(state.expires).replace('Dein GitHub-Token läuft', 'Läuft').replace('Dein GitHub-Token ist', 'Ist')}.` : 'Wann er abläuft, erfährst du hier, sobald Mitteilungen an sind.';
    left.classList.toggle('soon', Boolean(stage(state.expires)));
  };
  updateSettings();
}

// Der Rahmen um das gewählte Element hilft beim Bedienen per Tastatur. Bei Maus und Finger stört er nur.
addEventListener('keydown', () => document.documentElement.classList.add('keys'), true);
addEventListener('pointerdown', () => document.documentElement.classList.remove('keys'), true);

function render() {
  updateSettings?.();
  drawnDay = day();
  const key = document.activeElement?.dataset?.key;
  const scroll = document.querySelector('.pills')?.scrollLeft ?? 0;
  const before = state.api && !document.getElementById('splash') && !app.classList.contains('login') && app.querySelector('.hero') ? snapshot(app) : null;
  app.classList.toggle('login', !state.api);
  if (!document.getElementById('splash')) app.classList.remove('arrive'); // sonst liefe die Bewegung noch einmal
  app.replaceChildren(...(state.api ? [...hero(), list()] : login()));
  app.classList.toggle('docked', Boolean(app.querySelector('.dock')));
  const pills = document.querySelector('.pills');
  if (pills) pills.scrollLeft = scroll;
  if (key) app.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  if (before) play(app, before, (id) => !known.has(id));
  known = new Set(state.prs?.map((pr) => pr.id));
}

// ---------- Aktuell bleiben, auch als installierte App ohne Neuladen-Knopf ----------
let version = null;
async function fingerprint() {
  const files = ['./', 'app.js', 'github.js', 'advice.js', 'push.js', 'motion.js', 'diff.js', 'privacy.js', 'expiry.js', 'version.js', 'splash.js', 'styles.css'];
  try {
    const tags = await Promise.all(files.map(async (f) => {
      const res = await fetch(f, { method: 'HEAD', cache: 'no-store' });
      return res.ok ? res.headers.get('etag') : null;
    }));
    return tags.every(Boolean) ? tags.join() : null;
  } catch {
    return null;
  }
}
// Zurück im Vordergrund: Daten holen, und wenn es eine neue App-Version gibt, diese laden.
async function wake() {
  // Eine Anfrage von vor dem Einschlafen kann noch hängen. Darauf nicht warten, sondern frisch fragen.
  if (state.prs && !state.batch) state.loading = false;
  refresh();
  loadWaiting();
  await update();
}
async function update() {
  const now = await fingerprint();
  const busy = state.batch || state.acting.size || state.pushBusy || !state.api || document.querySelector('dialog');
  if (now && version && now !== version && !busy) location.reload();
  version ??= now;
}

// Ein Fenster, das am PC immer offen bleibt, wacht nie auf. Dort alle halbe Stunde nachsehen, aber niemanden beim Bedienen stören.
let touched = 0;
for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel']) addEventListener(type, () => { touched = Date.now(); }, { passive: true });
function updateWhenIdle() {
  if (!document.hidden && Date.now() - touched > 60000) update();
}

function pullToRefresh() {
  const hint = h('div', { cls: 'pull', 'aria-hidden': 'true' }, icon('refresh'));
  document.body.append(hint);
  let from = null;
  let far = 0;
  const show = (px) => { hint.style.transform = `translate(-50%, ${px}px) rotate(${px * 3}deg)`; hint.style.opacity = Math.min(px / 60, 1); };
  addEventListener('touchstart', (e) => {
    from = scrollY <= 0 && state.api && e.touches.length === 1 && !document.querySelector('dialog') ? e.touches[0].clientY : null;
    far = 0;
    hint.classList.remove('back');
  }, { passive: true });
  addEventListener('touchmove', (e) => {
    if (from === null) return;
    far = scrollY > 0 ? 0 : Math.max(0, Math.min((e.touches[0].clientY - from) * 0.5, 90));
    show(far);
  }, { passive: true });
  const end = () => {
    if (from !== null && far > 60) refresh();
    from = null;
    hint.classList.add('back');
    show(0);
  };
  addEventListener('touchend', end);
  addEventListener('touchcancel', () => { far = 0; end(); });
}

// In fremde Seiten eingebettet könnte jemand Klicks auf "Mergen" erschleichen. Dann startet die App gar nicht.
if (window.top !== window.self) {
  dropSplash();
  app.textContent = 'Grünphase läuft nicht in eingebetteten Seiten.';
} else {
  document.addEventListener('visibilitychange', () => (document.hidden ? clearTimeout(timer) : wake()));
  window.addEventListener('pageshow', (e) => { if (e.persisted) wake(); });
  window.addEventListener('online', wake);
  // Ab- oder umgemeldet in einem anderen Fenster gilt auch hier.
  window.addEventListener('storage', (e) => {
    if (e.key !== TOKEN_KEY && e.key !== null) return;
    const now = localStorage.getItem(TOKEN_KEY);
    if (state.demo && state.api) return;
    if (!now && state.api) logout();
    else if (now && now !== state.token) connect(now, RETRIES);
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data === 'refresh') refresh(); if (e.data === 'token') renewDialog(); });
  }
  pullToRefresh();
  setInterval(updateWhenIdle, 30 * 60000);
  fingerprint().then((f) => { version = f; });
  const saved = localStorage.getItem(TOKEN_KEY);
  if (saved) connect(saved, RETRIES);
  else {
    render();
    dropSplash();
  }
  if (location.hash === '#token') {
    history.replaceState(null, '', './');
    renewDialog();
  }
  if (location.hash === '#datenschutz') {
    history.replaceState(null, '', './');
    privacyPage();
  }
}
