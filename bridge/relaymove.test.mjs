import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayMove } from './relaymove.mjs';

function start(ids = ['a', 'b'], config = { relayOld: 'https://old.example', relayConfirmed: [] }) {
  const s = { phones: ids.map(id => ({ id })), config, closed: 0, now: 1e6 };
  s.move = relayMove({ config, set: (k, v) => { config[k] = v; }, phones: () => s.phones, done: () => { s.closed++; }, now: () => s.now }); return s;
}
const waits = s => s.move.waiting().map(p => p.id).join();

test('the old relay stays until every phone showed that answers arrive over the new one', () => {
  const s = start(), [a, b] = s.phones, word = s.move.word(a); assert.match(word, /^[0-9a-f]{32}$/);
  assert.equal(waits(s), 'a,b'); // asking alone counts for nothing
  for (const [phone, w] of [[a, 'x'], [a, ''], [a, undefined], [a, [word]], [b, word], [{ id: 'c' }, word], [undefined, word]]) assert.equal(s.move.arrived(phone, w), false);
  assert.equal(s.move.arrived(a, word), true); assert.equal(waits(s), 'b'); assert.equal(s.closed, 0); assert.equal(s.move.arrived(a, word), false); assert.equal(s.move.word(a), undefined);
  assert.equal(s.move.arrived(b, s.move.word(b)), true); assert.equal(s.closed, 1); assert.deepEqual(s.config, { relayOld: '', relayConfirmed: [] }); assert.equal(s.move.word(a), undefined); assert.equal(waits(s), '');
});

test('a word is only good for five minutes, and only the newest one', () => {
  const s = start(['a']), old = s.move.word(s.phones[0]), word = s.move.word(s.phones[0]); assert.equal(s.move.arrived(s.phones[0], old), false);
  s.now += 300001; assert.equal(s.move.arrived(s.phones[0], word), false); assert.equal(s.move.arrived(s.phones[0], s.move.word(s.phones[0])), true);
});

test('removing the phone it waits for ends the move, also when that happened before a restart', () => {
  const s = start(); s.move.arrived(s.phones[0], s.move.word(s.phones[0])); assert.equal(s.move.settle(), false); s.phones.pop(); assert.equal(s.move.settle(), true); assert.equal(s.closed, 1);
  const again = start(['a'], { relayOld: 'https://old.example', relayConfirmed: ['a', 'gone'] }); assert.equal(again.move.settle(), true); assert.equal(again.config.relayOld, '');
  const bad = start(['a'], { relayOld: 'https://old.example', relayConfirmed: 'a' }); assert.equal(waits(bad), 'a'); // damaged settings: it waits
});
