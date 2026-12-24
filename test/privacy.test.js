// Die Datenschutzerklärung soll nicht hinter dem Code zurückbleiben.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { SECTIONS } from '../public/privacy.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Neuer Speicher auf Gerät oder Server: Datenschutzerklärung prüfen und hier nachtragen', () => {
  const keys = [...read('public/app.js').matchAll(/'(gruenphase\.[\w-]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(keys, ['gruenphase.ablauf', 'gruenphase.ausgeblendet', 'gruenphase.branch-behalten', 'gruenphase.claude-aus', 'gruenphase.push-spaeter', 'gruenphase.token']);
  assert.deepEqual(readdirSync(new URL('../worker/migrations/', import.meta.url)).sort(), ['0001_start.sql', '0002_token_ablauf.sql', '0003_vorgemerkt.sql']);
});

test('Datenschutzerklärung nennt alle Empfänger, und Links sind sicher', () => {
  const text = JSON.stringify(SECTIONS);
  for (const name of ['Cloudflare', 'GitHub', 'Apple', 'Google', 'Mozilla', 'Microsoft', 'Anthropic', '90 Tage']) assert.ok(text.includes(name), name);
  for (const { href } of SECTIONS.flatMap(([, parts]) => parts).filter((p) => p.href)) assert.match(href, /^(https:\/\/|mailto:)/);
});
