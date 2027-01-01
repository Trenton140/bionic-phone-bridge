// Run with: node --test bridge/flowcontrol.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { MUX, createPhoneHello, decodeMux, encodeMux, finishPhoneHandshake } from './e2ee.mjs';
import { createTunnel } from './tunnel.mjs';

const sha = s => crypto.createHash('sha256').update(s).digest('hex'), PC = sha('pc'), HASH = sha('phone'), MB = 1024 * 1024, wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, most = 10000) => { for (const end = Date.now() + most; !what() && Date.now() < end;) await wait(10); };
/** A phone on a pretend relay. answering: whether it says what arrived. The PC sends `size` bytes as fast as it may. */
async function line({ answering, size }) {
  const s = { bufferedAmount: 0, readyState: 1, asks: [], got: 0, ended: false, held: answering === 'later', close() {} };
  let session, state;
  s.say = raw => s.onmessage({ data: raw });
  s.up = m => { const f = session.encrypt(m), b = Buffer.alloc(2 + f.length); b.writeUInt16BE(1, 0); f.copy(b, 2); s.say(new Uint8Array(b).buffer); };
  s.send = raw => {
    if (typeof raw === 'string') { const m = JSON.parse(raw); if (m.t === 'msg') session = finishPhoneHandshake(PC, HASH, state, JSON.parse(m.data)); return; }
    const m = decodeMux(session.decrypt(raw.subarray(2)));
    if (m.type === MUX.RES_BODY) s.got += m.payload.length;
    if (m.type === MUX.RES_END && m.streamId !== 3) s.ended = true; // 3 is the small one
    if (m.type === MUX.PING && answering) s.held ? s.asks.push(m.streamId) : queueMicrotask(() => s.up(encodeMux(MUX.PONG, m.streamId)));
  };
  s.release = () => { s.held = false; for (const a of s.asks.splice(0)) s.up(encodeMux(MUX.PONG, a)); };
  s.tunnel = createTunnel({
    relayUrl: 'wss://relay.test', pcId: PC, pcSecret: sha('secret'), getPhones: () => [{ id: 'p', hash: HASH }], wsFactory: () => s,
    dispatch: async (req, phone, sink) => {
      sink.onAbort(() => { s.aborted = true; }); sink.head(200, {});
      for (let n = req.path === '/small' ? 1000 : size; n > 0 && !sink.aborted; n -= 65536) if (sink.write(Buffer.alloc(Math.min(n, 65536))) === false) { s.waited = true; await sink.drained(); }
      sink.end(); if (req.path === '/small') s.small = true;
    },
  });
  const hello = createPhoneHello(PC, HASH); state = hello.state;
  s.onopen(); s.say(JSON.stringify({ t: 'ready' })); s.say(JSON.stringify({ t: 'msg', conn: 1, data: JSON.stringify(hello.hello) }));
  s.ask = (id, path) => s.up(encodeMux(MUX.REQ_HEAD, id, JSON.stringify({ method: 'GET', path, headers: {} })));
  return s;
}

test('a large file waits for a slow phone, and small answers still get through', async () => {
  const s = await line({ answering: true, size: 30 * MB }); s.ask(1, '/first'); await until(() => s.ended);
  assert.equal(s.got, 30 * MB); // a quick phone gets all of it
  s.held = true; s.got = 0; s.ended = false; s.ask(2, '/file'); await wait(80);
  assert.ok(s.got < 3 * MB, `${s.got} bytes went out to a phone that took none`);
  assert.equal(s.ended, false);
  s.ask(3, '/small'); await wait(10); assert.equal(s.small, true);
  s.release(); await until(() => s.ended);
  assert.equal(s.got, 30 * MB + 1000); assert.equal(s.ended, true); s.tunnel.close();
});
test('a phone that never answers still gets its file, as fast as this PC can send', async () => {
  const s = await line({ answering: false, size: 10 * MB });
  s.bufferedAmount = 9 * MB; s.ask(1, '/file'); await wait(60); assert.ok(s.got < MB);
  s.bufferedAmount = 0; await until(() => s.ended); assert.equal(s.got, 10 * MB); s.tunnel.close();
});
test('waiting ends when the phone is gone', async () => {
  const s = await line({ answering: false, size: 10 * MB });
  s.bufferedAmount = 9 * MB; s.ask(1, '/file'); await wait(40); s.say(JSON.stringify({ t: 'close', conn: 1 })); await wait(60);
  assert.equal(s.aborted, true); assert.ok(s.got < MB); s.tunnel.close();
});
