import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, test } from 'node:test';
import {
  MUX,
  acceptPhoneHello,
  createPhoneHello,
  decodeMux,
  encodeMux,
  finishPhoneHandshake,
  mailboxOf,
  mailboxV2Of,
  relayAuthHash,
  relayKeyOf,
} from './e2ee.mjs';
import { normalizeRelay } from './machine.mjs';
import { createTunnel } from './tunnel.mjs';
import { createRelay } from '../relay/server.mjs';

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

const PC_ID = sha256('test-pc-certificate');
const PC_SECRET = crypto.randomBytes(32).toString('hex');
const MAILBOX = mailboxV2Of(PC_SECRET); // B1: the relay address the PC registers at and the phone learns from /api/ping
const PHONE_TOKEN = crypto.randomBytes(32).toString('hex');
const PHONE_HASH = sha256(PHONE_TOKEN);
const OTHER_TOKEN = crypto.randomBytes(32).toString('hex');
const OTHER_HASH = sha256(OTHER_TOKEN);

test('normalizeRelay validates schemes and rejects unsafe URLs', () => {
  assert.equal(normalizeRelay('https://relay.example.com/'), 'wss://relay.example.com');
  assert.equal(normalizeRelay('wss://relay.example.com/sub/'), 'wss://relay.example.com/sub');
  assert.equal(normalizeRelay('http://127.0.0.1:8790/'), 'ws://127.0.0.1:8790');
  assert.equal(normalizeRelay('http://evil.example.com'), null);
  assert.equal(normalizeRelay('wss://user:pass@relay.example.com'), null);
  assert.equal(normalizeRelay('wss://relay.example.com/?x=1'), null);
  assert.equal(normalizeRelay(''), '');
});

test('E2EE handshake, AES-256-GCM roundtrip, tamper and replay protection', () => {
  const phones = [{ id: 'p1', hash: PHONE_HASH }];
  const { hello, state } = createPhoneHello(PC_ID, PHONE_HASH);
  const accepted = acceptPhoneHello(PC_ID, phones, hello);
  assert.ok(accepted);
  assert.equal(accepted.phone.id, 'p1');
  const phoneSession = finishPhoneHandshake(PC_ID, PHONE_HASH, state, accepted.welcome);

  // Bidirectional encrypt/decrypt
  const msg1 = Buffer.from('top secret prompt');
  const f1 = phoneSession.encrypt(msg1);
  assert.equal(f1.includes(msg1), false);
  assert.deepEqual(accepted.session.decrypt(f1), msg1);

  const msg2 = Buffer.from('top secret answer');
  const f2 = accepted.session.encrypt(msg2);
  assert.deepEqual(phoneSession.decrypt(f2), msg2);

  // Replay rejected
  assert.throws(() => accepted.session.decrypt(f1), /bad sequence/);

  // Tampered ciphertext rejected
  const f3 = phoneSession.encrypt(Buffer.from('integrity check'));
  const tampered = Buffer.from(f3);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => accepted.session.decrypt(tampered));

  // Wrong tokenHash rejected at handshake
  const bad = createPhoneHello(PC_ID, OTHER_HASH);
  assert.equal(acceptPhoneHello(PC_ID, phones, bad.hello), null);

  // Mux encode/decode roundtrip
  const mux = encodeMux(MUX.REQ_HEAD, 42, '{"method":"GET"}');
  const dec = decodeMux(mux);
  assert.equal(dec.type, MUX.REQ_HEAD);
  assert.equal(dec.streamId, 42);
  assert.equal(dec.payload.toString('utf8'), '{"method":"GET"}');

  // Relay capability derivation is deterministic and distinct per phone
  assert.match(MAILBOX, /^[a-f0-9]{64}$/);
  assert.notEqual(MAILBOX, mailboxOf(PC_ID), 'B1: the mailbox is derived from the secret, not the public fingerprint');
  assert.notEqual(relayKeyOf(PHONE_HASH, PC_ID), relayKeyOf(OTHER_HASH, PC_ID));
  assert.notEqual(relayAuthHash(PHONE_HASH, PC_ID), relayKeyOf(PHONE_HASH, PC_ID));
});

// Helper: simulated phone E2EE client over WebSocket to the blind relay
function connectPhoneClient(relayUrl, pcId, tokenHash, token, mailbox = MAILBOX) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${relayUrl}/v1/phone/${mailbox}`);
    ws.binaryType = 'arraybuffer';
    const { hello, state } = createPhoneHello(pcId, tokenHash);
    let session = null;
    let nextSid = 1;
    const streams = new Map();

    const fail = err => { try { ws.close(); } catch { /* ignore */ } reject(err); };
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'auth', key: relayKeyOf(tokenHash, pcId) }));
      ws.send(JSON.stringify(hello));
    };
    ws.onerror = () => fail(new Error('ws error'));
    ws.onclose = ev => {
      if (!session) fail(new Error(`closed ${ev.code}`));
      for (const s of streams.values()) s.onEnd?.();
      streams.clear();
    };
    ws.onmessage = ev => {
      if (typeof ev.data === 'string') {
        if (session) return;
        try {
          session = finishPhoneHandshake(pcId, tokenHash, state, JSON.parse(ev.data));
          resolve({
            ws,
            closed: new Promise(ok => {
              if (ws.readyState >= 2) ok(0);
              else ws.addEventListener('close', e => ok(e.code), { once: true });
            }),
            request(method, path, headers = {}, body = null) {
              const sid = nextSid++;
              let headResolve;
              const chunks = [];
              let ended = false;
              let onChunk = null;
              let onEnd = null;
              const stream = {
                head: new Promise(ok => { headResolve = ok; }),
                chunks,
                get ended() { return ended; },
                onChunk(fn) { onChunk = fn; },
                onEnd(fn) { onEnd = fn; },
                cancel() {
                  streams.delete(sid);
                  ws.send(session.encrypt(encodeMux(MUX.RST, sid)));
                },
                async text() {
                  await stream.head;
                  if (!ended) await new Promise(ok => { onEnd = ok; });
                  return Buffer.concat(chunks).toString('utf8');
                },
              };
              streams.set(sid, {
                onHead(h) { headResolve(h); },
                onBody(b) { chunks.push(b); onChunk?.(b); },
                onEnd() { ended = true; streams.delete(sid); onEnd?.(); },
              });
              const reqHeaders = { cookie: `bp=${token}`, ...headers };
              ws.send(session.encrypt(encodeMux(MUX.REQ_HEAD, sid, JSON.stringify({ method, path, headers: reqHeaders }))));
              if (body) ws.send(session.encrypt(encodeMux(MUX.REQ_BODY, sid, Buffer.from(body))));
              ws.send(session.encrypt(encodeMux(MUX.REQ_END, sid)));
              return stream;
            },
            close() { ws.close(); },
          });
        } catch (e) { fail(e); }
        return;
      }
      const plain = session.decrypt(Buffer.from(ev.data));
      const { type, streamId, payload } = decodeMux(plain);
      const st = streams.get(streamId);
      if (!st) return;
      if (type === MUX.RES_HEAD) st.onHead(JSON.parse(payload.toString('utf8')));
      else if (type === MUX.RES_BODY) st.onBody(payload);
      else if (type === MUX.RES_END) st.onEnd();
    };
  });
}

let relay, relayUrl, capturedFrames, phones, remoteAnswers, tunnel, streamAborted;

before(async () => {
  capturedFrames = [];
  phones = [{ id: 'p1', hash: PHONE_HASH }];
  remoteAnswers = false;
  streamAborted = false;

  relay = createRelay({
    onFrame: f => capturedFrames.push(Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data)),
  });
  const addr = await relay.listen(0, '127.0.0.1');
  relayUrl = `ws://127.0.0.1:${addr.port}`;

  await new Promise(resolve => {
    tunnel = createTunnel({
      relayUrl,
      pcId: PC_ID,
      pcSecret: PC_SECRET,
      getPhones: () => phones,
      onState: s => { if (s === 'connected') resolve(); },
      dispatch: async (req, phone, sink) => {
        if (req.path === '/api/ping') {
          sink.head(200, { 'content-type': 'application/json' });
          sink.write(Buffer.from(JSON.stringify({ ok: true, phone: phone.id })));
          sink.end();
          return;
        }
        if (req.path === '/api/echo' && req.method === 'POST') {
          const parts = [];
          for (;;) {
            const c = await req.readBodyChunk();
            if (c === null) break;
            parts.push(c);
          }
          const body = Buffer.concat(parts).toString('utf8');
          sink.head(200, { 'content-type': 'application/json' });
          sink.write(Buffer.from(JSON.stringify({ echoed: body, secretReply: 'SUPER_SECRET_REPLY_98765' })));
          sink.end();
          return;
        }
        if (req.path === '/api/answer') {
          const status = remoteAnswers ? 200 : 403;
          sink.head(status, { 'content-type': 'application/json' });
          sink.write(Buffer.from(JSON.stringify(remoteAnswers ? { ok: true } : { error: 'answersoff' })));
          sink.end();
          return;
        }
        if (req.path === '/api/live') {
          sink.head(200, { 'content-type': 'text/event-stream' });
          sink.write(Buffer.from('data: {"chunk":1}\n\n'));
          const timer = setInterval(() => {
            if (!sink.aborted) sink.write(Buffer.from('data: {"chunk":2}\n\n'));
          }, 25);
          sink.onAbort(() => { streamAborted = true; clearInterval(timer); });
          return;
        }
        sink.head(404, { 'content-type': 'application/json' });
        sink.write(Buffer.from('{"error":"not found"}'));
        sink.end();
      },
    });
  });
});

after(async () => {
  tunnel?.close();
  await relay?.close();
});

test('E2E blind relay: GET, POST, SSE cancel, pairing block, remoteAnswers policy, and zero plaintext leak', async () => {
  const client = await connectPhoneClient(relayUrl, PC_ID, PHONE_HASH, PHONE_TOKEN);

  // GET /api/ping
  const ping = client.request('GET', '/api/ping');
  const pingHead = await ping.head;
  assert.equal(pingHead.status, 200);
  assert.deepEqual(JSON.parse(await ping.text()), { ok: true, phone: 'p1' });

  // POST /api/echo with secret prompt & reply
  const SECRET_PROMPT = 'MY_ULTRA_SECRET_PROMPT_12345';
  const echo = client.request('POST', '/api/echo', { 'content-type': 'application/json' }, JSON.stringify({ text: SECRET_PROMPT }));
  const echoBody = JSON.parse(await echo.text());
  assert.equal(echoBody.secretReply, 'SUPER_SECRET_REPLY_98765');
  assert.ok(echoBody.echoed.includes(SECRET_PROMPT));

  // /pair/* blocked at tunnel
  const pair = client.request('POST', '/pair/start', { 'content-type': 'application/json' }, '{}');
  assert.equal((await pair.head).status, 403);

  // /api/answer blocked while remoteAnswers is false
  const ans1 = client.request('POST', '/api/answer', { 'content-type': 'application/json' }, '{}');
  assert.equal((await ans1.head).status, 403);

  // SSE streaming + RST cancellation
  const sse = client.request('GET', '/api/live');
  assert.equal((await sse.head).status, 200);
  await new Promise(ok => setTimeout(ok, 60));
  assert.ok(Buffer.concat(sse.chunks).toString('utf8').includes('"chunk":1'));
  sse.cancel();
  await new Promise(ok => setTimeout(ok, 60));
  assert.equal(streamAborted, true);

  // Blind relay confidentiality audit: relay MUST NEVER see tokens, prompts, or replies
  const allSeen = Buffer.concat(capturedFrames).toString('utf8');
  assert.equal(allSeen.includes(PHONE_TOKEN), false, 'raw phone token leaked to relay');
  assert.equal(allSeen.includes(PHONE_HASH), false, 'phone tokenHash leaked to relay');
  assert.equal(allSeen.includes(SECRET_PROMPT), false, 'prompt plaintext leaked to relay');
  assert.equal(allSeen.includes('SUPER_SECRET_REPLY_98765'), false, 'reply plaintext leaked to relay');

  client.close();
});

test('E2E blind relay: unpaired phone is rejected at relay edge with 4403', async () => {
  await assert.rejects(
    () => connectPhoneClient(relayUrl, PC_ID, OTHER_HASH, OTHER_TOKEN),
    /closed 4403/
  );
});

test('E2E blind relay: revoking a paired phone disconnects it immediately and blocks reconnect', async () => {
  const client = await connectPhoneClient(relayUrl, PC_ID, PHONE_HASH, PHONE_TOKEN);
  const ping = client.request('GET', '/api/ping');
  assert.equal((await ping.head).status, 200);
  await ping.text();

  // Revoke phone on PC side and sync allowlist
  phones = [];
  tunnel.syncPhones();
  const code = await client.closed;
  assert.equal(code, 4403);

  // Reconnect must also be rejected with 4403
  await assert.rejects(
    () => connectPhoneClient(relayUrl, PC_ID, PHONE_HASH, PHONE_TOKEN),
    /closed 4403/
  );
});

test('relay client ignores malformed frames without crashing', () => {
  let sock;
  const tunnel = createTunnel({
    relayUrl: 'wss://example.invalid', pcId: 'a'.repeat(64), pcSecret: 'b'.repeat(64),
    getPhones: () => [], dispatch: () => {},
    wsFactory: () => (sock = { readyState: 1, send() {}, close() {} }),
  });
  const feed = d => assert.doesNotThrow(() => sock.onmessage({ data: d }));
  for (const d of ['null', '5', '"x"', 'not json', JSON.stringify({ t: 'msg', conn: 1, data: 'null' }), JSON.stringify({ t: 'msg', conn: 2, data: '{bad' })]) feed(d);
  feed(new ArrayBuffer(1));
  feed(new Uint8Array([0, 0, 1]).buffer);
  tunnel.close();
});
