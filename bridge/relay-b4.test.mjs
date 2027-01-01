// B4 regression tests for the self-hosted relay (relay/server.mjs): a visit to a made-up mailbox must leave no entry,
// an oversized frame before sign-in is refused, and an empty mailbox is dropped once its PC leaves.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, test } from 'node:test';
import { createRelay } from '../relay/server.mjs';
import { mailboxV2Of } from './e2ee.mjs';

let relay, base;
before(async () => { relay = createRelay(); const a = await relay.listen(0, '127.0.0.1'); base = `ws://127.0.0.1:${a.port}`; });
after(async () => { await relay.close(); });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const newId = () => crypto.randomBytes(32).toString('hex');

function conn(path) {
  const ws = new WebSocket(`${base}${path}`);
  const ev = { closeCode: null, messages: [], opened: false };
  ws.addEventListener('open', () => { ev.opened = true; });
  ws.addEventListener('message', e => { ev.messages.push(typeof e.data === 'string' ? e.data : ''); });
  ws.addEventListener('error', () => { /* a close follows */ });
  const closed = new Promise(res => ws.addEventListener('close', e => { ev.closeCode = e.code; res(); }));
  const opened = new Promise(res => { if (ev.opened) res(); else ws.addEventListener('open', res); });
  return { ws, ev, closed, opened };
}

test('B4: a phone to a made-up mailbox is refused and leaves no entry behind', async () => {
  const c = conn(`/v1/phone/${newId()}`);
  await c.closed; // the relay closes it almost at once: an unknown mailbox has no PC to reach
  assert.equal(c.ev.closeCode, 4503, 'an unknown mailbox is answered with pc offline');
  await sleep(50);
  assert.equal(relay.stats().mailboxes, 0, 'no mailbox entry was created for the made-up address');
});

test('B4: an oversized frame before sign-in is refused', async () => {
  const c = conn(`/v1/pc/${newId()}`);
  await c.opened;
  c.ws.send('x'.repeat(5000)); // > the 4 KB pre-sign-in cap, before any register
  await c.closed;
  assert.equal(c.ev.closeCode, 1009, 'a pre-sign-in frame over the cap is refused');
  await sleep(50);
  assert.equal(relay.stats().mailboxes, 0, 'the refused PC leaves no entry');
});

test('B4: an empty mailbox is dropped once its PC disconnects', async () => {
  const secret = newId(), id = mailboxV2Of(secret);
  const c = conn(`/v1/pc/${id}`);
  await c.opened;
  c.ws.send(JSON.stringify({ t: 'register', secret, allow: [] }));
  for (let i = 0; i < 100 && !c.ev.messages.some(m => m.includes('ready')); i++) await sleep(20);
  assert.ok(c.ev.messages.some(m => m.includes('ready')), 'the PC registered');
  assert.equal(relay.stats().mailboxes, 1, 'the registered mailbox is held while the PC is connected');
  c.ws.close();
  await c.closed;
  await sleep(50);
  assert.equal(relay.stats().mailboxes, 0, 'the empty mailbox is dropped when the PC leaves');
});
