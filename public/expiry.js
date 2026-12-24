// Wann läuft der Token ab, und wann wird daran erinnert? Genutzt von App und Server.
const DAY = 86400000;
// So lange behält der Server Token und Geräte, wenn niemand mehr die App öffnet.
export const KEEP_DAYS = 90;
export const RENEW_URL = 'https://github.com/settings/tokens/new?scopes=repo&description=Gruenphase';

// GitHub schickt z. B. "2027-01-22 12:00:00 UTC" oder "2027-01-22 13:00:00 +0100".
export function parseExpiry(header) {
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (?:UTC|([+-]\d\d):?(\d\d))$/.exec(header ?? '');
  const date = m && new Date(`${m[1]}T${m[2]}${m[3] ? `${m[3]}:${m[4]}` : 'Z'}`);
  return date && !Number.isNaN(+date) ? date.toISOString() : null;
}

// Erinnert wird 7, 3 und 1 Tag vorher. Ergebnis ist die erreichte Stufe oder null.
export function stage(expires, now = Date.now()) {
  if (!expires) return null;
  const days = (Date.parse(expires) - now) / DAY;
  return [1, 3, 7].find((s) => days <= s) ?? null;
}

export function expiryText(expires, now = Date.now()) {
  if (Date.parse(expires) <= now) return 'Dein GitHub-Token ist abgelaufen';
  const day = (t) => Math.floor(Date.parse(`${new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })}T00:00:00Z`) / DAY);
  const days = day(Date.parse(expires)) - day(now);
  return `Dein GitHub-Token läuft ${days === 0 ? 'heute' : days === 1 ? 'morgen' : `in ${days} Tagen`} ab`;
}
