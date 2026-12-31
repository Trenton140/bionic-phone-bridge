import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-outbox-test-'));
process.env.BIONIC_PHONE_DATA = tmp;
const outbox = await import('./outbox.mjs');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const mk = (key, id, by) => ({ key, id, by, text: 't', files: [], photos: [] });

test('dropPhone removes only the named phone\u2019s queued messages', () => {
  assert.equal(outbox.add(mk('k1', 'c1', 'phoneA')), true);
  assert.equal(outbox.add(mk('k2', 'c1', 'phoneB')), true);
  assert.equal(outbox.add(mk('k3', 'c2', 'phoneA')), true);
  assert.equal(outbox.dropPhone('phoneA'), 2);
  assert.equal(outbox.known('k1'), false);
  assert.equal(outbox.known('k3'), false);
  assert.equal(outbox.known('k2'), true);
});

test('dropPhone with no phone id removes nothing', () => {
  assert.equal(outbox.add(mk('k4', 'c3', 'phoneC')), true);
  assert.equal(outbox.dropPhone(null), 0);
  assert.equal(outbox.dropPhone(undefined), 0);
  assert.equal(outbox.known('k4'), true);
});
