// Regression tests for the follow-up audit fixes:
//  - the away-approval mode gate (guardShell) that every send/continue/edit route shares
//  - the self-hosted relay surviving a malformed request path and a connection reset
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { test } from 'node:test';
import { safeShell, guardShell, SendError } from './sender.mjs';
import { createRelay } from '../relay/server.mjs';

test('guardShell: from away with approvals off, only a mode that still asks is allowed', () => {
  // enforce = true means away with approvals off
  for (const ok of ['Off', 'Ask every time']) {
    assert.equal(safeShell(ok), true);
    assert.doesNotThrow(() => guardShell(ok, true), `${ok} should be allowed`);
  }
  for (const bad of ['Allow all', 'Auto Review', '', undefined, 'anything else']) {
    assert.equal(safeShell(bad), false);
    assert.throws(() => guardShell(bad, true), e => e instanceof SendError && e.code === 'answersoff', `${bad} should be refused`);
  }
  // enforce = false (at home, or remote approvals on): never refuses, whatever the mode
  for (const any of ['Allow all', 'Auto Review', '', undefined]) assert.doesNotThrow(() => guardShell(any, false));
});

const health = port => new Promise(ok => http.get({ host: '127.0.0.1', port, path: '/health' }, r => { r.resume(); ok(r.statusCode); }).on('error', () => ok(0)));
const raw = (port, bytes, reset = false) => new Promise(ok => {
  const s = net.connect(port, '127.0.0.1'); s.on('error', () => ok());
  s.on('connect', () => { s.write(bytes); setTimeout(() => { reset ? s.resetAndDestroy() : s.destroy(); ok(); }, 60); });
});

test('A2: a malformed request path does not end the relay', async () => {
  const relay = createRelay(); const a = await relay.listen(0, '127.0.0.1');
  try {
    await raw(a.port, 'GET // HTTP/1.1\r\nHost: x\r\n\r\n');                 // new URL("//") used to throw
    await raw(a.port, 'GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'); // in the upgrade handler too
    assert.equal(await health(a.port), 200, 'relay still answers /health');
  } finally { relay.close?.(); }
});

test('A2: a reset during a refused upgrade does not end the relay', async () => {
  const relay = createRelay(); const a = await relay.listen(0, '127.0.0.1');
  try {
    await raw(a.port, 'GET /v1/x HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: a\r\n\r\n', true);
    assert.equal(await health(a.port), 200, 'relay still answers /health');
  } finally { relay.close?.(); }
});

test('B6: a phone that half-closes without a WebSocket goodbye frees its slot', async () => {
  const relay = createRelay(); const a = await relay.listen(0, '127.0.0.1');
  const sha = s => crypto.createHash('sha256').update(s).digest('hex'), secret = sha('s'), id = sha('bionic-mailbox-v2|' + secret), key = sha('k');
  try {
    const pc = new WebSocket(`ws://127.0.0.1:${a.port}/v1/pc/${id}`);
    await new Promise((ok, no) => { pc.onopen = () => pc.send(JSON.stringify({ t: 'register', secret, allow: [sha(key)] })); pc.onmessage = ok; pc.onerror = no; });
    const authFrame = () => { const b = Buffer.from(JSON.stringify({ t: 'auth', key })); const hd = Buffer.from([0x81, 0x80 | b.length, 0, 0, 0, 0]); return Buffer.concat([hd, b]); }; // masked (zero mask)
    for (let i = 0; i < 8; i++) await new Promise(ok => { const s = net.connect(a.port, '127.0.0.1', () => { s.write(`GET /v1/phone/${id} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: a\r\n\r\n`); s.write(authFrame()); setTimeout(() => { s.end(); setTimeout(ok, 120); }, 60); }); s.on('error', ok); s.resume(); });
    await new Promise(r => setTimeout(r, 500));
    assert.equal(relay.stats().connectedPhones, 0, 'half-open phone connections are not left counted');
    pc.close();
  } finally { relay.close?.(); }
});

test('finding 3: a half-open phone that stops answering pings is reaped and frees its slot', async () => {
  const relay = createRelay({ heartbeatMs: 80 }); const a = await relay.listen(0, '127.0.0.1');
  const sha = s => crypto.createHash('sha256').update(s).digest('hex'), secret = sha('s2'), id = sha('bionic-mailbox-v2|' + secret), key = sha('k2');
  try {
    const pc = new WebSocket(`ws://127.0.0.1:${a.port}/v1/pc/${id}`);
    await new Promise((ok, no) => { pc.onopen = () => pc.send(JSON.stringify({ t: 'register', secret, allow: [sha(key)] })); pc.onmessage = ok; pc.onerror = no; });
    const authFrame = () => { const b = Buffer.from(JSON.stringify({ t: 'auth', key })); const hd = Buffer.from([0x81, 0x80 | b.length, 0, 0, 0, 0]); return Buffer.concat([hd, b]); };
    // A phone that authenticates, then goes silent without a goodbye: it keeps the socket open but never answers the relay's pings.
    const s = await new Promise(ok => { const c = net.connect(a.port, '127.0.0.1', () => { c.write(`GET /v1/phone/${id} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: a\r\n\r\n`); c.write(authFrame()); ok(c); }); c.on('error', () => {}); c.resume(); });
    await new Promise(r => setTimeout(r, 150));
    assert.equal(relay.stats().connectedPhones, 1, 'the phone authenticated');
    assert.equal(relay.stats().connectedPcs, 1, 'the PC is connected');
    await new Promise(r => setTimeout(r, 400)); // two heartbeat rounds pass with no pong from the phone
    assert.equal(relay.stats().connectedPhones, 0, 'the silent phone is reaped by the ping timeout');
    assert.equal(relay.stats().connectedPcs, 1, 'the PC, which answers pings, stays connected');
    s.destroy(); pc.close();
  } finally { relay.close?.(); }
});
