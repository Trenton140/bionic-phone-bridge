import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-labels-test-'));
process.env.BIONIC_PHONE_DATA = tmp;
const labels = await import('./labels.mjs'), moved = await import('./moved.mjs');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('where a chat began is kept next to its other labels', () => {
  labels.set('c1', { by: 'phone' }); labels.set('c1', { name: 'Garden', pin: true });
  assert.deepEqual({ ...labels.of('c1') }, { by: 'phone', name: 'Garden', pin: true });
  labels.set('c1', { by: 'somewhere' }); assert.equal(labels.of('c1').by, 'phone');
  labels.set('c1', { by: 'pc' }); assert.equal(labels.of('c1').by, 'pc');
  labels.set('__proto__', { by: 'phone' }); assert.equal(({}).by, undefined);
});

test('a chat that began in the phone app is still known as one after it moved into Bionic', () => {
  const bring = (thread, from) => { const r = moved.arrive({ v: 1, thread, title: 'Chat', from, items: [{ who: 'you', text: 'Hello', at: 1 }], files: [], skipped: [] }, () => false, () => []); moved.continued(moved.handoff(r.id), 'p1', 'chat-' + thread); return moved.cameFrom('chat-' + thread); };
  assert.equal(bring('t1', 'Phone'), 'Phone'); assert.equal(bring('t2', 'Laptop'), 'Laptop'); assert.equal(moved.cameFrom('unknown'), null);
});
