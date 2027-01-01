// Run with: node --test bridge/check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.BIONIC_PHONE_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-check-'));
const { keptOut } = await import('./check.mjs');
const PRIVATE = 2, PUBLIC = 4, ALL = 0x7fffffff;
const win = more => ({ on: true, guard: true, nets: 1, public: ['Home'], cover: 1 | PRIVATE, ...more });

test('a home network that Windows still calls public keeps phones out, and the setup check says so', () => {
  assert.equal(keptOut(win()), true);
});
test('nothing is said when phones can connect', () => {
  assert.equal(keptOut(win({ public: [] })), false, 'the network is private');
  assert.equal(keptOut(win({ cover: ALL })), false, 'a rule from an older version covers every network');
  assert.equal(keptOut(win({ cover: PUBLIC })), false);
  assert.equal(keptOut(win({ nets: 2 })), false, 'another card is on a private network');
  assert.equal(keptOut(win({ guard: false })), false, 'the firewall is off for public networks');
  assert.equal(keptOut(win({ on: false })), false, 'the firewall is off');
});
test('no answer from Windows is not a complaint', () => {
  for (const w of [null, undefined, {}, { on: true }]) assert.equal(keptOut(w), false);
});
