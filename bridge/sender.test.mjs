import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect, queued, SendError } from './sender.mjs';

test('connect() rejects promptly when socket closes mid-command', async () => {
  let fakeWs;
  const conn = await connect('ws://mock/page', () => {
    fakeWs = {
      readyState: 1,
      send() { /* simulate pending reply */ },
      close() { this.readyState = 3; this.onclose?.(); },
    };
    queueMicrotask(() => fakeWs.onopen?.());
    return fakeWs;
  });
  const p = conn.cmd('Runtime.evaluate', {}, 5000);
  fakeWs.onmessage({ data: 'not json at all' }); // must not throw
  fakeWs.close();
  await assert.rejects(p, e => e instanceof SendError && e.code === 'off');
});

test('connect() rejects timed-out command and handles synchronous send error', async () => {
  let failSend = false;
  let fakeWs;
  const conn = await connect('ws://mock/page', () => {
    fakeWs = {
      readyState: 1,
      send() { if (failSend) throw new Error('boom'); },
      close() { this.readyState = 3; },
    };
    queueMicrotask(() => fakeWs.onopen?.());
    return fakeWs;
  });
  await assert.rejects(conn.cmd('Test.timeout', {}, 30), /timeout/);
  failSend = true;
  await assert.rejects(conn.cmd('Test.sendFail', {}, 5000), /boom/);
  conn.close();
});

test('queued() serializes concurrent window tasks in FIFO order', async () => {
  const order = [];
  const p1 = queued(async () => { order.push('1-start'); await new Promise(r => setTimeout(r, 30)); order.push('1-end'); });
  const p2 = queued(async () => { order.push('2-start'); order.push('2-end'); });
  await Promise.all([p1, p2]);
  assert.deepEqual(order, ['1-start', '1-end', '2-start', '2-end']);
});
