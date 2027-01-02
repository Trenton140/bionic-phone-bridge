// Run with: node --test bridge/check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.BIONIC_PHONE_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-check-'));
const { keptOut, asReport, pairedPhones } = await import('./check.mjs');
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
test('a bug report has no network name, folder or address in it', () => {
  const r = asReport({ version: '1', bionic: null, node: 'v24', list: [
    { state: 'bad', title: 'Your network', text: 'Windows treats your network "MyHouse" as a public place.', safe: 'Windows treats the network as a public place.' },
    { state: 'bad', title: 'Settings folder', text: "can't save in C:\\Users\\someone\\data", safe: "The bridge can't save its settings." },
    { state: 'ok', title: 'Network', text: 'This PC is at 192.168.1.20.' }] });
  assert.doesNotMatch(r, /MyHouse|someone|192\.168/);
  assert.match(r, /as a public place/);
});
test('a check run by itself counts the paired phones, and leaves their file alone', () => {
  const f = path.join(process.env.BIONIC_PHONE_DATA, 'phones.json');
  assert.equal(pairedPhones(), 0, 'no file yet');
  for (const [text, n] of [['[]', 0], ['[{"hash":"a"}]', 1], ['\ufeff[{"hash":"a"},{"hash":"b"}]', 2], ['["old",null,{"name":"x"},{"hash":"a"}]', 1], ['{"hash":"a"}', 0], ['null', 0], ['[{"ha', 0]]) {
    fs.writeFileSync(f, text);
    assert.equal(pairedPhones(), n, text);
    assert.equal(fs.readFileSync(f, 'utf8'), text);
  }
  fs.rmSync(f);
});
