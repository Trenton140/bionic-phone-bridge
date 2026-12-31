// Messages that wait their turn, and a memory of what was already sent.
// Every message from the phone has its own key. When the phone asks again after losing the connection, it gets the first answer instead of sending twice.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir as dir, writeJson as write } from './paths.mjs';

const file = path.join(dir, 'outbox.json'), doneFile = path.join(dir, 'sent.json');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
let list = read(file, []).map(m => ({ ...m, sending: false, problem: m.sending ? 'unsure' : m.problem })); // cut off halfway: only the person can tell whether it arrived
const done = new Map(read(doneFile, [])), going = new Map();

export const isKey = k => typeof k === 'string' && /^[\w-]{8,64}$/.test(k);
const keepDone = () => { try { write(doneFile, [...done, ...[...going.keys()].filter(k => !done.has(k)).map(k => [k, UNSURE])]); } catch (e) { console.error(`${new Date().toLocaleTimeString()}  Couldn't note which messages were sent (${e.code ?? e.message})`); } };
const UNSURE = { code: 409, body: { error: 'unsure' } };
/** Runs something once for each key, and gives the same answer to every later try. Answers that mean "nothing was sent" may be tried again.
 * The key is written down before it starts. If the bridge stops halfway, only the person can tell whether it arrived, so a later try with that key gets "unsure" and doesn't send it again. */
export async function once(key, run) {
  if (!isKey(key)) return run();
  if (done.has(key)) return done.get(key);
  if (going.has(key)) return going.get(key);
  going.set(key, null); keepDone();
  const p = (async () => run())().then(r => { if (!r.body.error || r.body.error === 'unsure') { done.set(key, r); while (done.size > 300) done.delete(done.keys().next().value); } return r; }).finally(() => { going.delete(key); keepDone(); });
  going.set(key, p);
  return p;
}
export const known = k => done.has(k) || going.has(k) || list.some(m => m.key === k);
export const waitingIn = id => list.filter(m => m.id === id);
export const goesOut = id => waitingIn(id).some(m => !m.problem); // one that failed or is held doesn't count
export const anyReady = () => list.some(m => !m.problem);
export const filesInUse = () => new Set(list.flatMap(m => m.files.map(f => f.id)));
export const view = id => waitingIn(id).map(m => ({ key: m.key, text: m.text, files: m.files.map(f => f.name), at: m.at, problem: m.problem ?? '', sending: !!m.sending }));
export function add(m) { if (list.some(x => x.key === m.key)) return true; if (waitingIn(m.id).length >= 10) return false; list.push({ ...m, at: Date.now() }); write(file, list); return true; }
export function remove(key) { const m = list.find(x => x.key === key); if (!m || m.sending) return null; list = list.filter(x => x !== m); write(file, list); return m; }
/** Takes one out to send it now. It stays on the list as "sending" until settle, so it isn't lost when the bridge stops halfway. */
export function take(key) { const m = list.find(x => x.key === key); if (!m || m.sending) return null; m.sending = true; write(file, list); return m; }
export function settle(m, sent) { m.sending = false; if (sent) list = list.filter(x => x !== m); write(file, list); }
export function dropPhone(by) { if (by == null) return 0; const n = list.length; list = list.filter(m => m.by !== by || m.sending); if (list.length !== n) write(file, list); return n - list.length; }
export function retry(key) { const m = list.find(x => x.key === key); if (!m) return false; delete m.problem; delete m.tries; write(file, list); return true; }
export function hold(id, why) { let n = 0; for (const m of waitingIn(id)) if (!m.sending) { m.problem = why; n++; } if (n) write(file, list); return n; }

const LATER = new Set(['busy', 'slow', 'notopen', 'off']); // these pass by themselves
/** Sends the first waiting message of every chat that is free. */
let busy = false;
export async function deliverWaiting(isFree, deliver) {
  if (busy) return;
  busy = true;
  try {
    for (const id of new Set(list.map(m => m.id))) {
      const m = waitingIn(id)[0];
      if (!m || m.problem || m.sending || Date.now() < (m.after ?? 0) || !await isFree(m)) continue;
      if (waitingIn(id)[0] !== m || m.problem || m.sending) continue; // while that was looked up, it was sent by a tap, removed or held
      m.sending = true; write(file, list);
      let r;
      try { r = await deliver(m); } catch { r = { error: 'failed' }; }
      m.sending = false;
      if (!r.error) list = list.filter(x => x !== m);
      else if (LATER.has(r.error) && (m.tries = (m.tries ?? 0) + 1) < 20) m.after = Date.now() + 5000;
      else m.problem = r.error;
      write(file, list);
    }
  } finally { busy = false; }
}
