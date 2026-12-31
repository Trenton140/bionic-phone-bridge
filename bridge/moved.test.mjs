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

test('moved files land in a hidden folder and agent/editor instruction files are refused', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-moved-work-'));
  const b = {
    v: 1, thread: 'thread-place-1', title: 't', from: 'Phone',
    items: [{ who: 'you', text: 'hi', at: 1 }],
    files: [
      { path: 'AGENTS.md', data: Buffer.from('do things').toString('base64') },
      { path: '.vscode/tasks.json', data: Buffer.from('{}').toString('base64') },
      { path: '.github/workflows/x.yml', data: Buffer.from('on: push').toString('base64') },
      { path: '.cursorrules', data: Buffer.from('rules').toString('base64') },
      { path: 'src/app.js', data: Buffer.from('ok').toString('base64') },
      { path: 'notes.md', data: Buffer.from('notes').toString('base64') },
    ],
    skipped: [],
  };
  assert.equal(moved.check(b), true);
  moved.arrive(b, () => false, () => [], () => Infinity);
  const h = moved.waiting().find(x => x.thread === b.thread);
  moved.compose(h, work, 100000);
  const walk = d => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.relative(work, path.join(d, e.name))]) : [];
  const placed = walk(work).map(p => p.split(path.sep).join('/'));
  // ordinary files placed only under the hidden folder, never at the root
  assert.ok(placed.includes('.moved-in/src/app.js'), 'app.js under .moved-in');
  assert.ok(placed.includes('.moved-in/notes.md'), 'notes.md under .moved-in');
  assert.ok(!placed.some(p => p === 'AGENTS.md' || p === 'src/app.js' || p === 'notes.md'), 'nothing placed at the work-folder root');
  // instruction files refused outright
  for (const f of ['AGENTS.md', '.vscode/tasks.json', '.github/workflows/x.yml', '.cursorrules']) {
    assert.ok(h.skipped.includes(f), f + ' refused');
    assert.ok(!placed.some(p => p.endsWith(f.split('/').pop())), f + ' not written anywhere');
  }
  fs.rmSync(work, { recursive: true, force: true });
});
