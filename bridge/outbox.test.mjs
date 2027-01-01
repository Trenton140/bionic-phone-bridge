import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

const later = code => JSON.parse(execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', `const o = await import(${JSON.stringify(new URL('./outbox.mjs', import.meta.url).href)}); ${code}`], { env: { ...process.env, BIONIC_PHONE_DATA: tmp }, encoding: 'utf8' })); // a bridge that starts anew

test('a message that was on its way when the bridge stopped is not sent again', async () => {
  let finish; const first = outbox.once('key-half-way', () => new Promise(r => { finish = r; }));
  const after = later(`let ran = 0; const r = await o.once('key-half-way', async () => { ran++; return { code: 200, body: { ok: true } }; }); console.log(JSON.stringify({ r, ran, known: o.known('key-half-way') }))`);
  assert.deepEqual(after, { r: { code: 409, body: { error: 'unsure' } }, ran: 0, known: true });
  finish({ code: 200, body: { ok: true, id: 'c1' } }); assert.deepEqual((await first).body, { ok: true, id: 'c1' });
});

test('one that was finished keeps its answer, and one that was not sent may be tried again', async () => {
  await outbox.once('key-finished', async () => ({ code: 200, body: { ok: true, id: 'c2' } })); await outbox.once('key-refused', async () => ({ code: 409, body: { error: 'busy' } }));
  await assert.rejects(outbox.once('key-broken', async () => { throw new Error('x'); })); await assert.rejects(outbox.once('key-broken2', () => { throw new Error('x'); }));
  const again = later(`const out = {}; for (const k of ['key-finished', 'key-refused', 'key-broken', 'key-broken2']) out[k] = (await o.once(k, async () => ({ code: 200, body: { again: true } }))).body; console.log(JSON.stringify(out))`);
  assert.deepEqual(again, { 'key-finished': { ok: true, id: 'c2' }, 'key-refused': { again: true }, 'key-broken': { again: true }, 'key-broken2': { again: true } });
  let ran = 0; const run = async () => { ran++; return { code: 200, body: {} }; }; await Promise.all([outbox.once('key-at-once', run), outbox.once('key-at-once', run)]); assert.equal(ran, 1);
});

test('a waiting message that you send now stays on the list until it went out', () => {
  assert.equal(outbox.add(mk('k5-send-now', 'c5', 'phoneD')), true); const m = outbox.take('k5-send-now'); assert.ok(m); assert.equal(outbox.take('k5-send-now'), null); assert.equal(outbox.remove('k5-send-now'), null);
  const after = later("console.log(JSON.stringify(o.view('c5').map(({ problem, sending }) => ({ problem, sending }))))"); assert.deepEqual(after, [{ problem: 'unsure', sending: false }]); // the bridge stopped halfway: you decide
  outbox.settle(m, false); assert.equal(outbox.view('c5').length, 1); outbox.settle(outbox.take('k5-send-now'), true); assert.equal(outbox.view('c5').length, 0);
});

test('a waiting message goes out once, also when you tap, remove or stop just as it goes out by itself', async () => {
  const sent = [], during = async (key, act) => { outbox.add(mk(key, 'c6', 'phoneE')); await outbox.deliverWaiting(async m => { if (m.key === key) { await new Promise(r => setTimeout(r, 10)); act(key); } return m.key === key; }, async m => { sent.push(m.key); return {}; }); };
  let taken; await during('k6-tapped', k => { taken = outbox.take(k); }); assert.deepEqual(sent, []); outbox.settle(taken, true);
  await during('k6-removed', k => outbox.remove(k)); await during('k6-unpaired', () => outbox.dropPhone('phoneE')); await during('k6-stopped', () => outbox.hold('c6', 'stopped')); assert.deepEqual(sent, []); outbox.remove('k6-stopped');
  await during('k6-plain', () => {}); assert.deepEqual(sent, ['k6-plain']); assert.equal(outbox.view('c6').length, 0);
});
