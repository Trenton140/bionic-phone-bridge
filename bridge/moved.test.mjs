import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-moved-test-'));
process.env.BIONIC_PHONE_DATA = tmp;
const moved = await import('./moved.mjs');

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('isId rejects prototype-pollution keys and invalid characters', () => {
  assert.equal(moved.isId('abc-123_XYZ'), true);
  assert.equal(moved.isId('__proto__'), false);
  assert.equal(moved.isId('constructor'), false);
  assert.equal(moved.isId('prototype'), false);
  assert.equal(moved.isId('../escape'), false);
  assert.equal(moved.isId(''), false);
});

test('check() rejects reserved thread ids and arrive() cannot pollute Object.prototype', () => {
  const payload = { v: 1, thread: '__proto__', title: 'polluted', from: 'PC', items: [], files: [], skipped: [] };
  assert.equal(moved.check(payload), false);
  assert.throws(() => moved.arrive(payload, () => false, () => []));
  assert.equal(({}).title, undefined);
});

test('arrive() stores and returns valid handoff cleanly', () => {
  const payload = {
    v: 1,
    thread: 'thread-valid-1',
    title: 'Hello world',
    from: 'Desktop',
    items: [{ who: 'you', text: 'hi', at: 1000 }],
    files: [],
    skipped: [],
  };
  assert.equal(moved.check(payload), true);
  const res = moved.arrive(payload, () => false, () => []);
  assert.equal(res.project, 'moved');
  assert.match(res.id, /^m-/);
  assert.equal(moved.waitingFor(res.id), null);
  assert.equal(moved.handoff(res.id)?.title, 'Hello world');
  assert.equal(moved.drop(res.id), true);
  assert.equal(moved.handoff(res.id), null);
});

test('goodName strips unsafe characters and defaults when empty', () => {
  assert.equal(moved.goodName('My<PC> & "Home"').replace(/\s+/g, ' '), 'My PC Home');
  assert.equal(moved.goodName('!!!'), 'Computer');
});

test('tokens, plan, and keepLatest behave predictably', () => {
  assert.ok(moved.tokens('hello world') > 0);
  const items = [
    { who: 'you', text: 'first question', at: 1 },
    { who: 'qwen', text: 'first answer', at: 2 },
  ];
  assert.equal(moved.plan({ items }, 10000), 'all');
  const cut = moved.keepLatest(items, 10000);
  assert.equal(cut, 0);
});
