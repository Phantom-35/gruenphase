import test from 'node:test';
import assert from 'node:assert/strict';
import { checksum } from '../version.mjs';
import { CHECKSUM, RELEASED, VERSION } from '../public/version.js';

test('Versionsanzeige passt zum Stand der App', () => {
  assert.equal(CHECKSUM, checksum(), 'public/ hat sich geändert: npm run version ausführen');
  assert.match(VERSION, /^\d+\.\d+$/);
  assert.match(RELEASED, /^\d{4}-\d\d-\d\d$/);
});
