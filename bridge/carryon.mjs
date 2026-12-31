// When a reply is cut off because the chat is full, Bionic stops and waits. The next message makes it sum the chat up and go on, so this sends one.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, writeJson } from './paths.mjs';

const file = path.join(dataDir, 'carry-on.json'), FRESH = 10 * 60000;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const WORDS = 'Automatic message from Bionic Phone: your last reply was cut off because the chat was full. Carry on from where you stopped. Save finished results as you go, and do not think for long in one step.';
const sent = Object.create(null); // chat id -> when this last sent something there
try {
  const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (loaded && typeof loaded === 'object') for (const [k, v] of Object.entries(loaded)) if (!BAD_KEYS.has(k)) sent[k] = v;
} catch { /* nothing sent yet */ }
function keep(id, at) {
  if (typeof id !== 'string' || BAD_KEYS.has(id)) return;
  if (at) sent[id] = at; else delete sent[id];
  const kept = Object.create(null);
  for (const [k, v] of Object.entries(sent).sort((a, b) => b[1] - a[1]).slice(0, 50)) kept[k] = v;
  writeJson(file, kept);
}

// True when the turn is over, its last reply ran into the limit just now, and a person has written since the last automatic message.
export function cutOff(db, head, limits, last = 0, now = Date.now()) {
  const get = db.prepare('SELECT previous_id p, entry_json j FROM chat_entries WHERE id = ?');
  let id = head, full = false;
  for (let i = 0; i < 5000 && id; i++) {
    const r = get.get(id);
    if (!r) return false;
    const e = JSON.parse(r.j);
    if (i === 0 && !(e.type === 'forkPoint' && e.forkPoint === 'assistantTurnEnd')) return false; // still working, or stopped by hand
    if (e.type === 'message' && !e.hidden) {
      if (!full) {
        const age = now - e.createdTimestamp, total = e.context?.total;
        if (e.message.role !== 'assistant' || !(age < FRESH) || !limits.some(n => total >= n - 2 && total <= n)) return false;
        full = true;
      } else if (e.message.role === 'user') {
        const text = (e.message.parts ?? []).map(p => p.text ?? '').join('');
        return !text.includes(WORDS) && e.createdTimestamp > last;
      }
    }
    id = r.p;
  }
  return full && !last;
}

const SAFE = ['off', 'busy', 'draft', 'othermodel', 'elsewhere', 'notlisted', 'notopen']; // nothing was sent, so it may be tried again
let running = false;
// chats: [{ project, id, head, db }] changed lately. open(db file, fn) reads one. send(project, id, text, still) sends unless still() says no.
// waiting(id): a message you wrote yourself is about to go out there, and that one goes first.
export async function check({ chats, open, limits, send, asking, waiting = () => false }) {
  if (running) return;
  running = true;
  try {
    for (const c of chats) {
      const is = head => open(c.db, db => cutOff(db, head, limits, sent[c.id]));
      if (!is(c.head) || await asking(c.id) || waiting(c.id)) continue;
      const still = () => !waiting(c.id) && open(c.db, db => db.prepare('SELECT committed_head_entry_id h FROM sessions WHERE session_id = ?').get(c.id)?.h) === c.head;
      const before = sent[c.id];
      keep(c.id, Date.now()); // noted first: if anything goes wrong later, it is not sent twice
      try { await send(c.project, c.id, WORDS, still); console.log(`${new Date().toLocaleTimeString()}  A chat was cut off because it was full. Sent "carry on".`); }
      catch (e) { if (SAFE.includes(e.code)) keep(c.id, before); console.error('carry on', e.code ?? e.message); }
    }
  } finally { running = false; }
}
