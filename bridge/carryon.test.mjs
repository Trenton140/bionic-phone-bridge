import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-carry-test-'));
process.env.BIONIC_PHONE_DATA = tmp;
const carry = await import('./carryon.mjs');

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function makeDb(entries) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE chat_entries (id TEXT PRIMARY KEY, previous_id TEXT, entry_json TEXT)');
  db.exec('CREATE TABLE sessions (session_id TEXT PRIMARY KEY, committed_head_entry_id TEXT)');
  const ins = db.prepare('INSERT INTO chat_entries (id, previous_id, entry_json) VALUES (?, ?, ?)');
  let prev = null;
  for (const [id, obj] of entries) {
    ins.run(id, prev, JSON.stringify(obj));
    prev = id;
  }
  db.prepare('INSERT INTO sessions (session_id, committed_head_entry_id) VALUES (?, ?)').run('c1', prev);
  return { db, head: prev };
}

test('cutOff detects fresh context-limit turn ended after user message', () => {
  const now = 1_700_000_000_000;
  const { db, head } = makeDb([
    ['e1', { type: 'message', createdTimestamp: now - 5000, message: { role: 'user', parts: [{ text: 'go on' }] } }],
    ['e2', { type: 'message', createdTimestamp: now - 1000, context: { total: 32767 }, message: { role: 'assistant', parts: [{ text: 'partial' }] } }],
    ['e3', { type: 'forkPoint', forkPoint: 'assistantTurnEnd' }],
  ]);
  assert.equal(carry.cutOff(db, head, [32768], 0, now), true);
  assert.equal(carry.cutOff(db, head, [32768], now - 2000, now), false);
  assert.equal(carry.cutOff(db, head, [32768], 0, now + 20 * 60000), false);
  db.close();
});

test('check() sends once and does not leave a non-atomic temp file behind', async () => {
  const now = Date.now();
  const { db, head } = makeDb([
    ['e1', { type: 'message', createdTimestamp: now - 5000, message: { role: 'user', parts: [{ text: 'hi' }] } }],
    ['e2', { type: 'message', createdTimestamp: now - 1000, context: { total: 32768 }, message: { role: 'assistant', parts: [{ text: 'cut' }] } }],
    ['e3', { type: 'forkPoint', forkPoint: 'assistantTurnEnd' }],
  ]);
  const sent = [];
  await carry.check({
    chats: [{ project: 'p1', id: 'c1', head, db: 'mem' }],
    open: (_, fn) => fn(db),
    limits: [32768],
    asking: async () => false,
    send: async (project, id, text, still) => {
      assert.equal(still(), true);
      sent.push({ project, id, text });
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, carry.WORDS);
  assert.equal(fs.existsSync(path.join(tmp, 'carry-on.json')), true);
  assert.equal(fs.readdirSync(tmp).some(f => f.endsWith('.new')), false);
  db.close();
});
