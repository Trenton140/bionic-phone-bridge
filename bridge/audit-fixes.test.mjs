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
