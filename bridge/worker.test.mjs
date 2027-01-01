// Regression tests for the relay worker's connection accounting (relay/worker.js),
// run against a small in-memory stand-in for the Durable Object runtime.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { mailboxV2Of, relayAuthHash, relayKeyOf } from './e2ee.mjs';

const newSecret = () => crypto.randomBytes(32).toString('hex');
const PER_PHONE = 3, MAX_PHONES = 32; // mirror relay/worker.js for the assertions below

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

function box(linger = false) {
  // linger models Cloudflare's runtime: a socket stays in getWebSockets() after close() until the peer answers the close.
  const socks = []; const m = new Map(); let alarm = null;
  const state = {
    storage: { get: async k => m.get(k), put: async (k, v) => { m.set(k, v); }, deleteAll: async () => m.clear(), getAlarm: async () => alarm, setAlarm: async t => { alarm = t; } },
    acceptWebSocket: (s, [t]) => { s.tag = t; socks.push(s); },
    getWebSockets: t => socks.filter(s => s.tag === t && (linger || !s.closed)),
  };
  return { socks, m, state };
}

test('only authenticated phones count toward the connection limit', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const secret = newSecret(), mbox = mailboxV2Of(secret);
  const pcId = crypto.randomBytes(32).toString('hex'), hash = crypto.randomBytes(32).toString('hex');
  const accept = async role => { const r = await mb.fetch({ url: `https://r/v1/${role}/${mbox}`, headers: { get: () => 'websocket' } }); return r.status; };
  await accept('pc');
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'register', secret, allow: [relayAuthHash(hash, pcId)] }));
  // Many unauthenticated phone sockets must not use up the 8 authenticated slots.
  for (let i = 0; i < 8; i++) assert.equal(await accept('phone'), 101);
  assert.equal(await accept('phone'), 101, 'the real phone can still connect past idle sockets');
});

test('waiting sockets are capped by dropping the oldest, and timed out', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const secret = newSecret(), mbox = mailboxV2Of(secret);
  const accept = async role => { const r = await mb.fetch({ url: `https://r/v1/${role}/${mbox}`, headers: { get: () => 'websocket' } }); return r.status; };
  await accept('pc');
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'register', secret, allow: [] }));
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
  const mbox = mailboxV2Of(newSecret());
  await mb.fetch({ url: `https://r/v1/pc/${mbox}`, headers: { get: () => 'websocket' } }); // connects but never registers
  const pc = b.socks.at(-1); const a = pc.att; a.at = Date.now() - 60000; pc.att = a;
  await mb.alarm();
  assert.ok(pc.closed, 'the unregistered pc socket is closed after the register timeout');
});

test('B1: only the holder of the secret can register; knowing the address is not enough to take the mailbox', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const secret = newSecret(), mbox = mailboxV2Of(secret);
  // A stranger who knows the mailbox address — e.g. the PC went offline and the idle socket was swept — but not the secret.
  await mb.fetch({ url: `https://r/v1/pc/${mbox}`, headers: { get: () => 'websocket' } });
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'register', secret: newSecret(), allow: [] }));
  assert.equal(b.socks.at(-1).closed, 4403, 'a wrong secret is refused: the mailbox cannot be taken over');
  // The real PC, holding the secret, registers fine — the takeover window is closed without blocking the owner.
  await mb.fetch({ url: `https://r/v1/pc/${mbox}`, headers: { get: () => 'websocket' } });
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'register', secret, allow: [] }));
  assert.equal(b.socks.at(-1).closed, 0, 'the holder of the secret registers');
  assert.ok(b.socks.at(-1).sent.some(s => String(s).includes('ready')), 'the real PC gets ready');
  // The secret is never written to storage, so there is nothing for a sweep to leave behind.
  assert.equal(await b.state.storage.get('secret'), undefined, 'ownership is proven, not stored');
});

test('finding 2: one phone is capped to PER_PHONE connections so it cannot use up the others\' slots', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const secret = newSecret(), mbox = mailboxV2Of(secret);
  const pcId = crypto.randomBytes(32).toString('hex'), hash = crypto.randomBytes(32).toString('hex');
  const key = relayKeyOf(hash, pcId), authHash = relayAuthHash(hash, pcId);
  await mb.fetch({ url: `https://r/v1/pc/${mbox}`, headers: { get: () => 'websocket' } });
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'register', secret, allow: [authHash] }));
  const phoneSocks = [];
  for (let i = 0; i < 6; i++) { // the same phone opens six connections
    await mb.fetch({ url: `https://r/v1/phone/${mbox}`, headers: { get: () => 'websocket' } });
    const s = b.socks.at(-1); phoneSocks.push(s);
    await mb.webSocketMessage(s, JSON.stringify({ t: 'auth', key }));
  }
  const authedLive = b.socks.filter(s => s.tag === 'phone' && s.att?.authed && !s.closed).length;
  assert.ok(authedLive <= 3, `one phone holds at most PER_PHONE connections, not ${authedLive}`);
  assert.ok(phoneSocks.slice(0, 3).some(s => s.closed === 4429), 'the phone\'s oldest connections are evicted as newer ones arrive');
});

test('B7/B6: a socket the relay closed stops counting at once, so a silent or removed phone cannot hold every slot', async () => {
  const { Mailbox } = await load();
  const b = box(true), mb = new Mailbox(b.state); // closed sockets linger, as on Cloudflare's runtime
  const secret = newSecret(), mbox = mailboxV2Of(secret);
  const pcId = crypto.randomBytes(32).toString('hex');
  const hA = crypto.randomBytes(32).toString('hex'), hB = crypto.randomBytes(32).toString('hex');
  const keyA = relayKeyOf(hA, pcId), keyB = relayKeyOf(hB, pcId);
  const authHashA = relayAuthHash(hA, pcId);
  const accept = async role => { const r = await mb.fetch({ url: `https://r/v1/${role}/${mbox}`, headers: { get: () => 'websocket' } }); return r.status; };
  await accept('pc');
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'register', secret, allow: [authHashA, relayAuthHash(hB, pcId)] }));
  const pc = b.socks.find(s => s.tag === 'pc');
  // Phone A opens far more connections than its share and never answers the eviction closes, so the closed sockets linger.
  for (let i = 0; i < 12; i++) {
    if (await accept('phone') !== 101) break;
    await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'auth', key: keyA }));
  }
  const liveAuthed = () => b.socks.filter(s => s.tag === 'phone' && s.att?.authed && !s.att?.gone).length;
  assert.ok(liveAuthed() <= PER_PHONE, `phone A holds at most its share of live slots, not ${liveAuthed()}`);
  // A second allowed phone is not locked out by phone A's dead-but-lingering sockets.
  assert.equal(await accept('phone'), 101, 'a second allowed phone still gets in');
  await mb.webSocketMessage(b.socks.at(-1), JSON.stringify({ t: 'auth', key: keyB }));
  assert.ok(liveAuthed() <= MAX_PHONES, 'the mailbox never counts more live phones than the cap');
  // When the PC removes phone A, its slots free at once even though the closed sockets still linger.
  await mb.webSocketMessage(pc, JSON.stringify({ t: 'allow', allow: [relayAuthHash(hB, pcId)] }));
  const stillA = b.socks.filter(s => s.tag === 'phone' && s.att?.authed && !s.att?.gone && s.att?.authHash === authHashA).length;
  assert.equal(stillA, 0, 'a removed phone keeps no live slots');
});

test('A2: a null first message closes the socket cleanly instead of throwing', async () => {
  const { Mailbox } = await load();
  const b = box(), mb = new Mailbox(b.state);
  const mbox = mailboxV2Of(newSecret());
  await mb.fetch({ url: `https://r/v1/pc/${mbox}`, headers: { get: () => 'websocket' } });
  const pc = b.socks.at(-1);
  await assert.doesNotReject(() => mb.webSocketMessage(pc, 'null')); // valid JSON null must not throw on msg.t
  assert.equal(pc.closed, 4400);
});
