// Mitteilungen auf diesem Gerät ein- und ausschalten.
export const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const current = async () => (await navigator.serviceWorker.ready).pushManager.getSubscription();

async function call(method, token, body) {
  const res = await fetch('/api/push', {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => { throw new Error('Der Server ist nicht erreichbar.'); });
  const answer = await res.json().catch(() => null);
  if (!res.ok) throw new Error(answer?.error ?? 'Der Server hat einen Fehler gemeldet.');
  return answer;
}

export async function isOn() {
  return supported() && Notification.permission === 'granted' && Boolean(await current());
}

export async function turnOn(token) {
  // iOS fragt nur direkt nach einem Tipp, deshalb steht das vor allem anderen.
  if (await Notification.requestPermission() !== 'granted') {
    throw new Error('Mitteilungen sind blockiert. Erlaube sie in den Einstellungen deines Geräts unter Mitteilungen, Grünphase.');
  }
  const reg = await navigator.serviceWorker.ready;
  const { key } = await (await fetch('/api/push/key')).json();
  const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  try {
    return await call('POST', token, { subscription: sub.toJSON(), hello: true });
  } catch (err) {
    await sub.unsubscribe();
    throw err;
  }
}

// Beim App-Start: hält Token und Gerät auf dem Server aktuell und erfährt den Ablauf des Tokens.
export async function sync(token) {
  return (await isOn()) ? call('POST', token, { subscription: (await current()).toJSON() }) : null;
}

export async function turnOff(token) {
  if (!supported()) return;
  const sub = await current();
  if (!sub) return;
  const body = { subscription: sub.toJSON() };
  await sub.unsubscribe();
  await call('DELETE', token, body);
}
