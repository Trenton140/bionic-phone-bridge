// Finds chats by what they are about or by what is in their pictures, not only by the words in them: EmbeddingGemma 2 by Google (Apache 2.0), on this computer's processor.
// Nothing is downloaded until someone asks for it. The work happens in meaning-worker.mjs, a process of its own, while nothing else is going on.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { dataDir, here } from './paths.mjs';
import { getFiles } from './get-files.mjs';

const dir = path.join(dataDir, 'meaning'), lib = process.env.BIONIC_PHONE_ORT || path.join(here, 'ort');
const FROM = 'https://huggingface.co/onnx-community/embeddinggemma-2-ONNX/resolve/daa72c51243991dfcaf9f9137d2c573d8f7790c0/';
const FILES = [
  ['model_q4.onnx', FROM + 'onnx/model_q4.onnx', 490742, 'f9eeba97acddf139b8ee2ddf04bc30dceafa88de93fadf74d7644e0d61a477a9'],
  ['model_q4.onnx_data', FROM + 'onnx/model_q4.onnx_data', 174028800, 'c3975f2d1ab7a1878ae31a7d7a9b7804a827aff3800b60dfceafce21cac3df49'],
  ['vision_encoder_q4.onnx', FROM + 'onnx/vision_encoder_q4.onnx', 159400, '7ea284226d4938f0ad921ab091f1d80a9ca699aa802984ef5cd5eec4f4761d96'],
  ['vision_encoder_q4.onnx_data', FROM + 'onnx/vision_encoder_q4.onnx_data', 108957696, '0a9d6c927334f152a33dd90874f65d6ea5228999abe6a450d3f7813677fa704c'],
  ['tokenizer.json', FROM + 'tokenizer.json', 32170510, '4d777ef5bdc1aa36227abdfb77c3e49e7b9c892d16e1b6bda41c393504828be4'],
];
const SIZE = FILES.reduce((n, f) => n + f[2], 0);
/** Less alike than this is usually about something else. Measured with real chats, see docs/DEVELOPMENT.md. */
export const LEAST = .105, NEAR = .08; // and a chat that is much less alike than the best one isn't worth showing
const can = process.platform === 'win32' && process.arch === 'x64' && fs.existsSync(path.join(lib, 'onnxruntime_binding.node'));

let getting = null, problem = '', here2 = null, left = null, faults = 0, broken = '';
const whole = () => here2 ??= FILES.every(([name, , size]) => { try { return fs.statSync(path.join(dir, name)).size === size; } catch { return false; } });
/** none, getting, ready, or broken with why. null: not on this computer. left: how many chats it still has to read. waiting: it hasn't looked for new ones yet. */
export const meaning = () => !can ? null : { state: getting ? 'getting' : !whole() ? 'none' : broken ? 'broken' : 'ready', mb: Math.round(SIZE / 1e6), ...(getting ? { percent: Math.floor(getting.got / SIZE * 100) } : problem || broken ? { problem: problem || broken } : {}), ...(left ? { left } : left === null ? { waiting: true } : {}) };
export function getMeaning() {
  if (!can || getting) return; broken = ''; faults = 0; if (whole()) return;
  const mine = getting = { got: 0, stop: new AbortController() }; problem = '';
  getFiles(dir, FILES, mine).then(() => { if (!mine.stop.signal.aborted) console.log(`${new Date().toLocaleTimeString()}  Search by meaning is ready`); })
    .catch(e => { if (mine.stop.signal.aborted) return; problem = e.code === 'ENOSPC' ? 'full' : 'failed'; console.error('Search by meaning could not be downloaded:', e.cause?.code ?? e.message); })
    .finally(() => { if (getting === mine) { getting = null; here2 = null; soon = 0; } });
}
/** Turns it off and forgets everything it knew. */
export async function dropMeaning() {
  getting?.stop.abort(); getting = null; problem = broken = ''; left = null;
  const w = worker; worker = up = null; if (w && w.exitCode == null) { const gone = new Promise(ok => w.once('exit', ok)); w.kill(); await gone; }
  for (let i = 0; ; i++) try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch (e) { if (i > 20) throw e; await new Promise(ok => setTimeout(ok, 100)); }
  here2 = null;
}

// ---- its process ----
let worker = null, up = null, count = 0; const asks = new Map();
function wake() {
  if (up) return up;
  const w = worker = fork(path.join(here, 'meaning-worker.mjs'), [dir, lib, path.join(here, 'Pictures.exe')], { serialization: 'advanced', windowsHide: true, execArgv: ['--no-warnings'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }); let why = '', ready = false;
  try { os.setPriority(w.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* then at the usual pace */ }
  return up = new Promise((ok, no) => {
    w.on('message', m => { if (worker !== w) return;
      if (m.ready) { ready = true; ok(w); } else if (m.stop) why = m.stop; else if ('left' in m) { left = m.left; if (!m.left) faults = 0; } else { const a = asks.get(m.id); asks.delete(m.id); a?.(m.error ? [] : m.list); } });
    const gone = code => { no(new Error('gone')); if (worker !== w) return; worker = up = null; for (const a of asks.values()) a([]); asks.clear();
      if (!ready || code) { here2 = null; if (why && why !== 'index' || ++faults >= 3) { broken = why || 'stopped'; console.error(`Search by meaning is off until the bridge starts again: ${broken}`); } } };
    w.on('error', () => gone(1)); w.on('exit', gone);
  });
}
const usable = () => can && !getting && !broken && whole();
const send = (w, m) => { try { w.send(m, () => {}); } catch { /* it just stopped */ } };
let power = true, powerAt = 0, soon = 0, last = '', held = false, retry = 0;
/**
 * Called often; does something only when chats changed. list: gives [{ project, db, chats: [{ id, head, title, updated, working }] }], all of them, because what is missing is forgotten.
 * quiet: no chat is being answered. plugged: asked only when there is work, and gives whether the computer isn't on its battery.
 */
export function keepUp(list, drop, quiet, plugged = async () => true) {
  if (!usable()) return;
  const hold = !quiet || !power; if (held !== hold) { held = hold; if (worker) send(worker, { do: 'hold', on: held }); }
  if (left && worker && Date.now() > powerAt) { powerAt = Date.now() + 60000; plugged().then(y => { power = y; }, () => {}); } // unplugged while it was reading
  if (!quiet || Date.now() < soon) return; soon = Date.now() + 60000;
  const sets = list(), now = JSON.stringify(sets.map(s => [s.project, s.chats.map(c => [c.id, c.head, c.title, c.working])]));
  if (now === last && !left && Date.now() < retry) return; if (left && worker) return; // nothing new, or still busy with it
  plugged().then(y => { power = y; if (!y) { soon = Date.now() + 5 * 60000; throw new Error('battery'); } return wake(); }).then(w => { last = now; held = false; retry = Date.now() + 30 * 60000; send(w, { do: 'hold', on: held }); send(w, { do: 'sync', sets, drop }); }, () => {});
}
/** The chats that are most about this, best first, and after them those with a picture of it: [{ id, project, score, text, picture }]. Never takes long, and never fails: then there are none. */
export async function alike(q, most = 8, patience = 6000) {
  if (!usable()) return [];
  let timer; const late = new Promise(ok => { timer = setTimeout(() => ok([]), patience); });
  const found = wake().then(w => new Promise(ok => { const id = ++count; asks.set(id, ok); send(w, { do: 'find', id, q, least: LEAST, most }); }), () => []).then(l => [l.filter(x => !x.picture), l.filter(x => x.picture)].flatMap(k => k.filter(x => x.score > k[0].score - NEAR)));
  try { return await Promise.race([found, late]); } finally { clearTimeout(timer); }
}
