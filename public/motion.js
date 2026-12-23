// Lässt die Liste gleiten, statt zu springen: Stand vor dem Neuzeichnen merken, danach von dort aus bewegen.
const EASE = 'cubic-bezier(.25, .8, .25, 1)';
const place = (el) => {
  const r = el.getBoundingClientRect();
  return { y: r.top + scrollY, height: r.height };
};

export function snapshot(root) {
  if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const hero = root.querySelector('.hero');
  return {
    boxes: new Map([...root.querySelectorAll('[data-flip]')].map((el) => [el.dataset.flip, { el, ...place(el) }])),
    lanes: new Map([...root.querySelectorAll('[data-lane]')].map((el) => [el.dataset.lane, Number(el.dataset.x)])),
    hero: { height: hero.offsetHeight, color: getComputedStyle(hero).backgroundColor, title: root.querySelector('h1').textContent },
    dock: Boolean(root.querySelector('.dock')),
  };
}

export function play(root, before, isNew) {
  // Erst alles messen, dann bewegen: Laufende Bewegungen würden die Messung verfälschen.
  const now = [...root.querySelectorAll('[data-flip]')].map((el) => ({ el, key: el.dataset.flip, ...place(el) }));
  const shift = new Map();
  const keys = new Set(now.map((n) => n.key));
  const appear = (el, from, delay = 0) => el.animate([{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }], { duration: 440, delay, easing: EASE, fill: 'backwards' });

  for (const { el, key, y } of now) {
    const outer = shift.get(el.parentElement.closest('[data-flip]')) ?? 0;
    const old = before.boxes.get(key);
    shift.set(el, old ? old.y - y : outer);
    if (old) {
      // Was der umgebende Abschnitt schon mitbewegt, zählt hier nicht noch einmal.
      const own = old.y - y - outer;
      if (Math.abs(own) > 0.5) el.animate([{ transform: `translateY(${own}px)` }, { transform: 'none' }], { duration: 480, easing: EASE });
    } else if (el.matches('.row')) {
      appear(el, 'translateY(-14px) scale(.97)', 140);
      if (key.startsWith('p-') && isNew(key.slice(2))) {
        el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], { duration: 2600, delay: 140, pseudoElement: '::after' });
      }
    } else {
      const title = el.querySelector(':scope > h2, :scope > h3');
      if (title) appear(title, 'none', 140);
    }
  }

  // Verschwundene Pull Requests blenden an ihrem alten Platz aus.
  const sheet = now.find((n) => n.key === 'sheet');
  for (const [key, old] of before.boxes) {
    if (!sheet || !key.startsWith('p-') || keys.has(key)) continue;
    const ghost = old.el;
    ghost.removeAttribute('data-flip');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.classList.add('ghost');
    ghost.style.top = `${old.y - sheet.y - shift.get(sheet.el)}px`;
    sheet.el.append(ghost);
    ghost.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(.97)' }], { duration: 240, easing: 'ease-out' }).finished.catch(() => {}).then(() => ghost.remove());
  }

  const hero = root.querySelector('.hero');
  const color = getComputedStyle(hero).backgroundColor;
  if (color !== before.hero.color) hero.animate([{ backgroundColor: before.hero.color }, { backgroundColor: color }], { duration: 480 });
  // Wird der Kopf kleiner, füllt sein Schatten die Lücke, bis die Liste nachgerückt ist.
  const gap = shift.get(sheet?.el) ?? 0;
  if (gap > 0) hero.animate([{ boxShadow: `0 ${gap}px 0 ${color}` }, { boxShadow: `0 ${gap}px 0 ${color}` }], { duration: 480 });
  const title = root.querySelector('h1');
  if (title.textContent !== before.hero.title) appear(title, 'translateY(10px)');
  const dock = root.querySelector('.dock');
  if (dock && !before.dock) appear(dock, 'translateY(24px)');

  for (const lane of root.querySelectorAll('[data-lane]')) {
    const x = before.lanes.get(lane.dataset.lane);
    if (x === undefined) lane.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, delay: 200, fill: 'backwards' });
    else if (x !== Number(lane.dataset.x)) lane.animate([{ transform: `translateX(${x - lane.dataset.x}px)` }, { transform: 'none' }], { duration: 480, easing: EASE });
  }
}
