// Regression tests for the relay worker's connection accounting (relay/worker.js),
// run against a small in-memory stand-in for the Durable Object runtime.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { mailboxOf, relayAuthHash, relayKeyOf } from './e2ee.mjs';

class Sock {
  constructor() { this.closed = 0; this.att = null; this.sent = []; }
  serializeAttachment(a) { this.att = structuredClone(a); }
  deserializeAttachment() { return this.att && structuredClone(this.att); }
  send(d) { if (!this.closed) this.sent.push(d); }
  close(c) { this.closed ||= c; }
}

async function load() {
  globalThis.WebSocketPair = class { constructor() { this[0] = new Sock(); this[1] = new Sock(); } };
  globalThis.Response = class { constructor(b, o = {}) { this.status = o.status ?? 200; this.body = b; this.webSocket = o.webSocket; } };
  return import('../relay/worker.js');
}

function box() {
  const socks = []; const m = new Map(); let alarm = null;
  const state = {
    storage: { get: async k => m.get(k), put: async (k, v) => { m.set(k, v); }, deleteAll: async () => m.clear(), getAlarm: async () => alarm, setAlarm: async t => { alarm = t; } },
    acceptWebSocket: (s, [t]) => { s.tag = t; socks.push(s); },
    getWebSockets: t => socks.filter(s => s.tag === t && !s.closed),
  };
  return { socks, m, state };
}

test('only authenticated phones count toward the connection limit', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const pcId = crypto.randomBytes(32).toString('hex'), hash = crypto.randomBytes(32).toString('hex');
  const accept = async role => { const r = await mb.fetch({ url: `https://r/v1/${role}/${mailboxOf(pcId)}`, headers: { get: () => 'websocket' } }); return r.status; };
  await accept('pc');
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'register', secret: crypto.randomBytes(32).toString('hex'), allow: [relayAuthHash(hash, pcId)] }));
  // Many unauthenticated phone sockets must not use up the 8 authenticated slots.
  for (let i = 0; i < 8; i++) assert.equal(await accept('phone'), 101);
  assert.equal(await accept('phone'), 101, 'the real phone can still connect past idle sockets');
});

test('waiting sockets are capped by dropping the oldest, and timed out', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const pcId = crypto.randomBytes(32).toString('hex');
  const accept = async role => { const r = await mb.fetch({ url: `https://r/v1/${role}/${mailboxOf(pcId)}`, headers: { get: () => 'websocket' } }); return r.status; };
  await accept('pc');
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'register', secret: crypto.randomBytes(32).toString('hex'), allow: [] }));
  let maxLivePending = 0;
  for (let i = 0; i < 40; i++) {
    assert.equal(await accept('phone'), 101, 'a newcomer always gets in'); // B2: drop the oldest waiting socket, never refuse the newcomer
    const live = b.socks.filter(s => s.tag === 'phone' && !s.att?.authed && !s.closed).length;
    maxLivePending = Math.max(maxLivePending, live);
  }
  assert.ok(maxLivePending <= 16, 'waiting sockets stay capped because the oldest is dropped');
  for (const s of b.socks) if (s.tag === 'phone' && !s.att?.authed && !s.closed) { const a = s.att; a.at = Date.now() - 60000; s.att = a; }
  await mb.alarm();
  assert.equal(b.socks.filter(s => s.tag === 'phone' && !s.att?.authed && !s.closed).length, 0, 'stale unauthenticated sockets are swept');
});

test('B3: an unregistered pc socket is timed out and does not keep the mailbox', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const pcId = crypto.randomBytes(32).toString('hex');
  await mb.fetch({ url: `https://r/v1/pc/${mailboxOf(pcId)}`, headers: { get: () => 'websocket' } }); // connects but never registers
  const pc = b.socks.at(-1); const a = pc.att; a.at = Date.now() - 60000; pc.att = a;
  await mb.alarm();
  assert.ok(pc.closed, 'the unregistered pc socket is closed after the register timeout');
});

test('an idle mailbox has its stored secret swept', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const pcId = crypto.randomBytes(32).toString('hex');
  const r = await mb.fetch({ url: `https://r/v1/pc/${mailboxOf(pcId)}`, headers: { get: () => 'websocket' } });
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'register', secret: crypto.randomBytes(32).toString('hex'), allow: [] }));
  assert.ok(await b.state.storage.get('secret'));
  for (const s of b.socks) s.close(1000);
  await mb.alarm();
  assert.equal(await b.state.storage.get('secret'), undefined);
});

test('A2: a null first message closes the socket cleanly instead of throwing', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const pcId = crypto.randomBytes(32).toString('hex');
  await mb.fetch({ url: `https://r/v1/pc/${mailboxOf(pcId)}`, headers: { get: () => 'websocket' } });
  const pc = b.socks.at(-1);
  await assert.doesNotReject(() => mb.webSocketMessage(pc, 'null')); // valid JSON null must not throw on msg.t
  assert.equal(pc.closed, 4400);
});
