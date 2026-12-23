// Zählt die Version hoch, sobald sich etwas in public/ geändert hat. Läuft vor jedem Veröffentlichen.
// Ein Test vergleicht die Prüfsumme, deshalb kann keine Änderung mit alter Version online gehen.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./public', import.meta.url));
const target = join(root, 'version.js');

export function checksum() {
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name)).filter((f) => f !== target)
    .map((f) => [relative(root, f).replaceAll('\\', '/'), f]).sort(([a], [b]) => (a < b ? -1 : 1));
  const hash = createHash('sha256');
  for (const [name, file] of files) hash.update(`${name}\n`).update(readFileSync(file));
  return hash.digest('hex').slice(0, 16);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { VERSION, CHECKSUM } = await import('./public/version.js');
  const now = checksum();
  if (now === CHECKSUM) console.log(`Version ${VERSION} ist aktuell.`);
  else {
    const [major, minor] = VERSION.split('.').map(Number);
    const next = `${major}.${minor + 1}`;
    writeFileSync(target, `// Wird von version.mjs geschrieben, nicht von Hand ändern.
export const VERSION = '${next}';
export const RELEASED = '${new Date().toISOString().slice(0, 10)}';
export const CHECKSUM = '${now}';
`);
    console.log(`Version ${VERSION} -> ${next}`);
  }
}
