// Mitteilungen auf diesem Gerät ein- und ausschalten.
export const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
// Konnte der Service Worker nicht starten, würde "ready" ewig warten.
const ready = () => Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => {
  setTimeout(() => no(new Error('Mitteilungen starten auf diesem Gerät gerade nicht. Öffne die App neu.')), 8000);
})]);
const current = async () => (await ready()).pushManager.getSubscription();

async function call(method, token, body, path = '/api/push') {
  const res = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error('Der Server ist nicht erreichbar.'); });
  const answer = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(answer?.error ?? 'Der Server hat einen Fehler gemeldet.'), { status: res.status });
  return answer;
}

export async function isOn() {
  return supported() && Notification.permission === 'granted' && Boolean(await current().catch(() => null));
}

// muted: Repos, die auf diesem Gerät ausgeblendet sind und deshalb nichts melden.
export async function turnOn(token, muted) {
  // iOS fragt nur direkt nach einem Tipp, deshalb steht das vor allem anderen.
  if (await Notification.requestPermission() !== 'granted') {
    throw new Error('Mitteilungen sind blockiert. Erlaube sie in den Einstellungen deines Geräts unter Mitteilungen, Grünphase.');
  }
  const reg = await ready();
  const { key } = await fetch('/api/push/key').then((res) => res.json()).catch(() => { throw new Error('Der Server ist nicht erreichbar.'); });
  const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  try {
    return await call('POST', token, { subscription: sub.toJSON(), hello: true, muted });
  } catch (err) {
    // Vielleicht hat der Server den Token schon gespeichert, dann soll er ihn auch wieder löschen.
    await call('DELETE', token, { subscription: sub.toJSON() }).catch(() => {});
    await sub.unsubscribe();
    throw err;
  }
}

// Beim App-Start: hält Token und Gerät auf dem Server aktuell und erfährt den Ablauf des Tokens.
export async function sync(token, muted) {
  return (await isOn()) ? call('POST', token, { subscription: (await current()).toJSON(), muted }) : null;
}

// Vorgemerkte Pull Requests mergt der Server, sobald sie grün sind.
export const waiting = async (token) => (await call('GET', token, undefined, '/api/waiting')).waiting;
export const setWaiting = (token, pr, on, cleanup) => call(on ? 'POST' : 'DELETE', token, { id: pr.id, oid: pr.headOid, base: pr.base, cleanup }, '/api/waiting');

// Erst löscht der Server Gerät und Token, dann meldet sich das Gerät ab. Klappt das Löschen nicht,
// bleiben die Mitteilungen an und man kann es noch einmal versuchen.
export async function turnOff(token) {
  if (!supported()) return;
  const sub = await current();
  if (!sub) return;
  try {
    await call('DELETE', token, { subscription: sub.toJSON() });
  } catch (err) {
    // Mit einem ungültigen Token geht es nicht. Den löscht der Server bei der nächsten Prüfung selbst.
    if (err.status !== 401) throw err;
  }
  await sub.unsubscribe();
}

// Nur dieses Gerät abmelden, ohne den Server. Der merkt es bei der nächsten Mitteilung und räumt dann auf.
export const forget = async () => (await current())?.unsubscribe();
