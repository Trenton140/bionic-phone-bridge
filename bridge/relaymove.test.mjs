import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { relayMove, whole } from './relaymove.mjs';
import { armUpgrade, confirm, pending } from './watchdog.mjs';

function start(ids = ['a', 'b'], config = {}) {
  config = { relay: 'https://new.example', relayOld: 'https://old.example', relayConfirmed: [], relayHome: [], relayMove: '', ...config };
  const s = { phones: ids.map(id => ({ id })), config, closed: 0, now: 1e6 };
  s.move = relayMove({ config, set: (k, v) => { config[k] = v; }, phones: () => s.phones, done: () => { s.closed++; }, now: () => s.now }); return s;
}
const moves = (s, p) => s.move.arrived(p, s.move.word(p)), waits = s => s.move.waiting().map(p => p.id).join();

test('the old relay stays until every phone showed that answers arrive over the new one, and was at home after that', () => {
  const s = start(), [a, b] = s.phones, word = s.move.word(a); assert.match(word, /^[0-9a-f]{32}$/);
  assert.equal(waits(s), 'a,b'); // asking alone counts for nothing
  for (const [phone, w] of [[a, 'x'], [a, ''], [a, undefined], [a, [word]], [b, word], [{ id: 'c' }, word], [undefined, word]]) assert.equal(s.move.arrived(phone, w), false);
  assert.equal(s.move.arrived(a, word), true); assert.equal(waits(s), 'b'); assert.equal(s.closed, 0); assert.equal(s.move.arrived(a, word), false); assert.equal(s.move.word(a), undefined);
  assert.equal(s.move.home(b), false); assert.equal(moves(s, b), true); assert.equal(waits(s), ''); // at home before it moved: that doesn't count
  assert.equal(s.move.home(a), false); assert.equal(s.move.home(undefined), false); assert.equal(s.move.home({ id: 'c' }), false); assert.equal(s.closed, 0); assert.notEqual(s.config.relayOld, '');
  assert.equal(s.move.home(b), true); assert.equal(s.closed, 1); assert.deepEqual(s.config, { relay: 'https://new.example', relayOld: '', relayConfirmed: [], relayHome: [], relayMove: '' }); assert.equal(s.move.word(a), undefined); assert.equal(waits(s), '');
});

test('a word is only good for five minutes, and only the newest one', () => {
  const s = start(['a']), old = s.move.word(s.phones[0]), word = s.move.word(s.phones[0]); assert.equal(s.move.arrived(s.phones[0], old), false);
  s.now += 300001; assert.equal(s.move.arrived(s.phones[0], word), false); assert.equal(s.move.arrived(s.phones[0], s.move.word(s.phones[0])), true);
});

test('removing the phone it waits for ends the move, also when that happened before a restart', () => {
  const s = start(); moves(s, s.phones[0]); s.move.home(s.phones[0]); assert.equal(s.move.settle(), false); s.phones.pop(); assert.equal(s.move.settle(), true); assert.equal(s.closed, 1);
  const one = { relayConfirmed: ['a', 'gone'], relayHome: ['a'], relayMove: 'https://new.example|https://old.example' }, again = start(['a'], one); assert.equal(again.move.begin(), true); assert.equal(again.config.relayOld, '');
  const bad = start(['a'], { relayConfirmed: 'a', relayHome: 7, relayMove: one.relayMove }); assert.equal(bad.move.begin(), false); assert.equal(waits(bad), 'a'); // damaged settings: it waits
});

test('a restart keeps what was noted, and a new move starts from nothing', () => {
  const s = start(); s.move.begin(); moves(s, s.phones[0]); s.move.home(s.phones[0]); s.move.begin(); assert.equal(waits(s), 'b'); assert.deepEqual(s.config.relayHome, ['a']);
  const cleared = start(['a'], { ...s.config, relayConfirmed: [] }); assert.equal(cleared.move.begin(), false); moves(cleared, cleared.phones[0]); assert.notEqual(cleared.config.relayOld, ''); // put back and tried again: it has to be at home once more
  const other = start(['a'], { ...s.config, relay: 'https://third.example' }); other.move.begin(); assert.equal(waits(other), 'a'); assert.deepEqual(other.config.relayHome, []);
});

test('an upgrade counts as working after one whole answer to a phone, over the old relay as well as the new one', () => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-whole-')), dataDir = path.join(box, 'data'), programDir = path.join(box, 'app'); let n = 0;
  for (const d of [dataDir, programDir]) fs.mkdirSync(d); fs.writeFileSync(path.join(dataDir, 'key.pem'), 'k'); fs.writeFileSync(path.join(dataDir, 'machine.json'), JSON.stringify({ relay: 'wss://old.example' })); fs.writeFileSync(path.join(programDir, 'a'), 'a');
  const copyDir = fs.mkdtempSync(path.join(os.homedir(), 'bp-copy-')), supervisorDir = fs.mkdtempSync(path.join(os.homedir(), 'bp-sup-')), nodeExe = path.join(box, 'node.exe'); fs.writeFileSync(nodeExe, 'n');
  armUpgrade({ dataDir, programDir, copyDir, supervisorDir, nodeExe });
  const answer = (code, { cut = false, stop = false } = {}) => { const got = [], sink = whole({ head: c => got.push(c), write: d => got.push(d), end: () => got.push('end'), onAbort() {}, get aborted() { return cut; } }, () => { n++; confirm(dataDir); }); sink.head(code, {}); sink.write('x'); if (!stop) sink.end(); return got; };
  assert.deepEqual(answer(401), [401, 'x', 'end']); answer(502); answer(200, { cut: true }); answer(200, { stop: true }); assert.equal(n, 0); assert.equal(pending(dataDir), true);
  assert.deepEqual(answer(200), [200, 'x', 'end']); assert.equal(n, 1); assert.equal(pending(dataDir), false); for (const d of [box, copyDir, supervisorDir]) fs.rmSync(d, { recursive: true, force: true });
  const code = fs.readFileSync(new URL('./bridge.mjs', import.meta.url), 'utf8'), relays = code.split('createTunnel({').slice(1).map(x => x.slice(0, 700)); // both connections count
  assert.match(code, /pcHealthy\(dataDir, \{ oldRelay: !!tunnelOld && oldState === 'connected' \}\)/); assert.match(code, /watchdogDone = watchdog\.confirm\(dataDir\) \|\| !watchdog\.pending\(dataDir\)/); assert.match(code, /if \(!viaTunnel && move\.home\(who\)\)/);
  assert.equal(relays.length, 2); for (const r of relays) assert.match(r, /dispatch: .*healthy\(sink\)/); assert.match(code, /whole\(sink, confirmWatchdog\)/);
});
