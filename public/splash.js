// Startanimation: Das Logo zeichnet sich, während wirklich geladen wird. Ein Punkt pro Ladeschritt,
// danach öffnet sich die fertige App. Liegt schon in index.html, damit sie ohne Verzögerung da ist.
const blank = document.getElementById('splash')?.cloneNode(true);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LONGEST = 10000; // Hängt das Netz, geht es trotzdem in die App. Dort steht dann, was los ist.

export const dropSplash = () => document.getElementById('splash')?.remove();

// steps: genau drei [Text, Promise]
export async function runSplash(steps) {
  let el = document.getElementById('splash');
  if (!el || el.dataset.used) {
    el?.remove();
    el = blank.cloneNode(true);
    document.body.append(el);
  }
  el.dataset.used = '1';
  const app = document.getElementById('app');
  app.inert = true;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const text = el.querySelector('.status');
  const limit = sleep(LONGEST);
  for (const [i, [label, job]] of steps.entries()) {
    text.textContent = label;
    await Promise.all([Promise.race([Promise.resolve(job).catch(() => {}), limit]), sleep(calm ? 0 : 320)]);
    el.classList.add(`s${i + 1}`);
  }
  if (!calm) {
    await sleep(380);
    el.classList.add('open');
    await sleep(520);
  }
  // Inzwischen kann eine neue Animation laufen, etwa nach einer Neuanmeldung. Die räumt dann selbst auf.
  if (!el.isConnected) return;
  app.inert = false;
  el.classList.add('gone');
  if (!calm) {
    app.classList.add('arrive');
    setTimeout(() => app.classList.remove('arrive'), 1500);
  }
  await sleep(calm ? 0 : 320);
  el.remove();
}
