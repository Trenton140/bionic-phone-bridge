import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-uploads-test-'));
process.env.BIONIC_PHONE_DATA = tmp;
const uploads = await import('./uploads.mjs');

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('isUpload validates format and rejects traversal', () => {
  assert.equal(uploads.isUpload('u-12345678'), true);
  assert.equal(uploads.isUpload('u-../../etc/passwd'), false);
  assert.equal(uploads.isUpload('bad'), false);
});

test('add, complete, take, drop, and sweep work as expected', () => {
  const id = 'u-testfile01';
  assert.equal(uploads.add(id, 0, Buffer.from('hello ')), 6);
  assert.equal(uploads.add(id, 0, Buffer.from('dup')), 6); // duplicate chunk ignored
  assert.equal(uploads.add(id, 6, Buffer.from('world')), 11);
  assert.equal(uploads.complete({ id, size: 11, name: '../evil:name.txt' }), true);
  const taken = uploads.take({ id, name: '../evil:name.txt', type: 'text/plain' });
  assert.equal(taken.name, '_evil_name.txt');
  assert.equal(Buffer.from(taken.data, 'base64').toString('utf8'), 'hello world');

  // Sweep keeps files in use and deletes old unused ones
  const filePath = path.join(tmp, 'uploads', id);
  const old = new Date(Date.now() - 4 * 864e5);
  fs.utimesSync(filePath, old, old);
  uploads.sweep(new Set([id]));
  assert.equal(uploads.has(id), 11);
  uploads.sweep(new Set());
  assert.equal(uploads.has(id), 0);
});

test('add rejects chunk exceeding single-file cap', () => {
  const id = 'u-toobig0001';
  const res = uploads.add(id, 0, Buffer.alloc(uploads.MOST + 1));
  assert.equal(res, -1);
});

test('add enforces aggregate disk cap', () => {
  const dir = path.join(tmp, 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  const filler = path.join(dir, 'u-filler0001');
  fs.writeFileSync(filler, Buffer.alloc(0));
  fs.truncateSync(filler, uploads.TOTAL_MOST);
  const res = uploads.add('u-overcap001', 0, Buffer.from('x'));
  assert.equal(res, -1);
  fs.rmSync(filler, { force: true });
});
