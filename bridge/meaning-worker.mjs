// Understands what chats are about, with EmbeddingGemma 2 on the processor. It is a process of its own: whatever goes wrong in here, the bridge keeps running.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { openWords, pack, pieces } from './words.mjs';

const [dir, lib, pictures] = process.argv.slice(2), SIZE = 256, VERSION = 'embeddinggemma-2 q4 3';
process.on('disconnect', () => process.exit()); // the bridge stopped
const tell = m => { if (process.connected) process.send(m, () => {}); };
const stop = why => { process.send({ stop: why }, () => process.exit(1)); setTimeout(() => process.exit(1), 2000); };
const turn = () => new Promise(ok => setImmediate(ok)); // lets a question come in between two pieces

// ---- the model ----
let ort, model, words, eyes;
class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; this.location = 'cpu'; } }
function load() {
  try { ort = createRequire(import.meta.url)(path.join(lib, 'onnxruntime_binding.node')); } catch (e) { console.error('Search by meaning:', e.message); stop('library'); return false; }
  try {
    const small = path.join(dir, 'words.bin'); let fresh = false; if (!fs.existsSync(small)) { pack(path.join(dir, 'tokenizer.json'), small); fresh = true; }
    try { words = openWords(small); } catch (e) { if (fresh) throw e; pack(path.join(dir, 'tokenizer.json'), small); words = openWords(small); }
    ort.initOrtOnce(3, Tensor); model = session('model_q4.onnx');
    const [a, b, c] = ['task: search result | query: a pet that is ill', 'title: none | text: My cat has a fever', 'title: none | text: The train leaves at nine'].map(vector), same = (x, y) => x.reduce((n, v, i) => n + v * y[i], 0);
    if (!(same(a, b) > same(a, c) + .05)) throw new Error('the model gives strange answers'); // on a processor it can't work with, for example
    return true;
  } catch (e) { console.error('Search by meaning:', e.message); stop('model'); return false; }
}
function session(file) { const m = new ort.InferenceSession(); m.loadModel(path.join(dir, file), { intraOpNumThreads: 2, interOpNumThreads: 1, enableCpuMemArena: false, executionMode: 'sequential', graphOptimizationLevel: 'all', extra: { session: { intra_op: { allow_spinning: '0' } } } }); return m; }
const none = () => new Tensor('float32', new Float32Array(0), [0, 512]);
const vector = text => meant([2, ...words(text).slice(0, 1000), 1], none());
function meant(ids, seen) {
  const n = ids.length;
  // Both results are asked for: with only one, this library gives it the name of the other.
  const v = model.run({ input_ids: new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, n]), attention_mask: new Tensor('int64', new BigInt64Array(n).fill(1n), [1, n]), image_features: seen, video_features: none(), audio_features: none() }, { last_hidden_state: null, sentence_embedding: null }, {}).sentence_embedding.data;
  const out = new Float32Array(SIZE); let sum = 0; for (let i = 0; i < SIZE; i++) sum += v[i] * v[i]; // made so that its first numbers also work alone
  const by = 1 / Math.sqrt(sum); if (!Number.isFinite(by)) throw new Error('no vector'); for (let i = 0; i < SIZE; i++) out[i] = v[i] * by; return out;
}

// ---- pictures: Windows opens them (Pictures.exe), the model's eyes turn them into pieces that go where words would ----
const MOST = 630, EACH = 16; // small pieces. With four times as many it took five times as long and found no more
/** { v, small } for a picture. null: it can't be read, and never will be. */
function look(file) {
  const r = spawnSync(pictures, [file, String(MOST)], { timeout: 20000, maxBuffer: 64 << 20, windowsHide: true });
  if (r.error) throw new Error('Pictures.exe: ' + r.error.code); /* missing, or too slow just now: another time */ if (r.status !== 0 || r.stdout.length < 12) return null;
  const b = r.stdout, [w, h, n] = [0, 4, 8].map(i => b.readInt32LE(i)), W = w / EACH, H = h / EACH, count = W * H; if (b.length !== 12 + w * h * 3 + n || count % 9) return null;
  const px = new Float32Array(count * 768), at = new BigInt64Array(count * 2); let o = 0;
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) { at[2 * i] = BigInt(x); at[2 * i + 1] = BigInt(y); for (let dy = 0; dy < EACH; dy++) for (let k = 0, from = 12 + ((y * EACH + dy) * w + x * EACH) * 3; k < EACH * 3; k++) px[o++] = b[from + k] / 255; }
  eyes ??= session('vision_encoder_q4.onnx');
  const seen = eyes.run({ pixel_values: new Tensor('float32', px, [1, count, 768]), pixel_position_ids: new Tensor('int64', at, [1, count, 2]) }, { image_features: null }, {}).image_features;
  return { v: meant([2, 255999, ...new Array(seen.dims[0]).fill(258880), 258882, 1], seen), small: b.subarray(12 + w * h * 3) };
}

// Short, vague messages ("tell me now") look a little like everything, and would come up at every search. So how much a piece looks like these is taken off.
const ANY = ['cooking dinner', 'football match', 'fixing a computer', 'history of Rome', 'holiday by the sea', 'tax forms', 'a sick dog', 'learning piano', 'python program', 'buying a car', 'weather tomorrow', 'love letter', 'space and planets', 'gardening', 'job interview', 'math homework', 'movie recommendation', 'headache medicine', 'painting a wall', 'stock market', 'baby names', 'train tickets', 'philosophy', 'phone settings'];
let any;
function usual() {
  if (any) return any; const q = 'task: search result | query: ', get = db.prepare('SELECT v FROM base WHERE text = ?'), put = db.prepare('INSERT OR REPLACE INTO base VALUES(?, ?)'); any = new Float32Array(SIZE);
  for (const t of ANY) { const was = get.get(t)?.v, v = was ? new Float32Array(Uint8Array.from(was).buffer) : vector(q + t); if (!was) put.run(t, Buffer.from(v.buffer)); for (let i = 0; i < SIZE; i++) any[i] += v[i] / ANY.length; }
  return any;
}

// ---- what it knows. Only numbers and where they belong, and a small copy of each picture to show. The words themselves stay in Bionic's own files ----
let db;
function open() {
  const file = path.join(dir, 'index.sqlite');
  for (let again = false; ; again = true) try {
    db = new DatabaseSync(file); db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE IF NOT EXISTS about(version TEXT)');
    const v = db.prepare('SELECT version v FROM about').get()?.v;
    if (v !== VERSION) { db.exec('DROP TABLE IF EXISTS chat; DROP TABLE IF EXISTS part; DROP TABLE IF EXISTS vec; DROP TABLE IF EXISTS base; DELETE FROM about; CREATE TABLE chat(id TEXT, project TEXT, head TEXT, title TEXT, PRIMARY KEY(id, project)); CREATE TABLE part(chat TEXT, project TEXT, entry TEXT, start INT, hash TEXT); CREATE INDEX part_chat ON part(chat, project); CREATE TABLE IF NOT EXISTS base(text TEXT PRIMARY KEY, v BLOB); CREATE TABLE vec(hash TEXT PRIMARY KEY, v BLOB, small BLOB)'); db.prepare('INSERT INTO about VALUES(?)').run(VERSION); }
    db.prepare('SELECT count(*) n FROM part p JOIN vec v ON v.hash = p.hash JOIN chat c ON c.id = p.chat').get(); return;
  } catch (e) { try { db?.close(); } catch { /* it never opened */ } if (again) throw e; for (const x of ['', '-wal', '-shm']) fs.rmSync(file + x, { force: true }); } // damaged: it can be made again
}
let strip = [];
const read = file => { const d = new DatabaseSync(file, { readOnly: true }); d.exec('PRAGMA busy_timeout=2000'); return d; };
const said = json => { const e = JSON.parse(json); return e.type === 'message' && !e.hidden && ['user', 'assistant'].includes(e.message?.role) ? strip.reduce((t, r) => t.replace(r, ''), (e.message.parts ?? []).filter(p => p.type === 'text').map(p => p.text ?? '').join('\n')).trim() : ''; };
/** The pictures in a message: the ones you sent, and the ones the model looked at. */
function shown(json) {
  const e = JSON.parse(json), out = []; if (e.type !== 'message' || e.hidden) return out;
  const go = (x, deep) => { if (!x || typeof x !== 'object' || deep > 6) return; if (Array.isArray(x)) { for (const y of x) go(y, deep + 1); return; } if (x.type === 'image' && typeof x.fileSha256Base64 === 'string') out.push(x.fileSha256Base64); else for (const y of Object.values(x)) go(y, deep + 1); };
  go(e.message?.parts, 0); return [...new Set(out)];
}
/** Bionic keeps files under a name of its own, with a list of which is which. */
function fileOf(d, folder, sum) {
  let key; try { key = d.prepare('SELECT file_store_key k FROM file_references WHERE file_sha256_base64 IN (?, ?) AND file_store_key IS NOT NULL LIMIT 1').get(sum, sum.replace(/=+$/, ''))?.k; } catch { return null; } // another version of Bionic: then without pictures
  if (!/^[\w-]{10,200}$/.test(key ?? '')) return null; const f = path.join(folder, 'files', key.slice(0, 2), key.slice(2)); return fs.existsSync(f) ? f : null;
}
const CHAIN = `WITH RECURSIVE c(id, previous_id, n) AS (SELECT id, previous_id, 0 FROM chat_entries WHERE id = ? UNION ALL SELECT e.id, e.previous_id, n + 1 FROM chat_entries e JOIN c ON e.id = c.previous_id WHERE n < 5000)
  SELECT c.id, e.entry_json j FROM c JOIN chat_entries e ON e.id = c.id ORDER BY n`;
let queue = [], known = null, held = false, busy = false, quit, files = new Map();
function rest() { clearTimeout(quit); quit = setTimeout(() => { if (!busy) process.exit(); }, 60000); } // gives the memory back

async function learn(c) {
  const parts = [], seen = [], d = read(c.db); let n = 0;
  try { for (const r of d.prepare(CHAIN).iterate(c.head)) { if (r.j.includes('"image"') && seen.length < 60) for (const sum of shown(r.j)) { const f = seen.length < 60 && fileOf(d, path.dirname(c.db), sum); if (f) seen.push([r.id, f, sum]); }
    const t = said(r.j); for (const [a, b] of t ? pieces(t) : []) { parts.push([r.id, a, t.slice(a, b)]); n++; } if (n >= 400) break; } } finally { d.close(); } // the newest 400 pieces of a very long chat
  parts.push([null, 0, '']); // the title alone
  const has = db.prepare('SELECT 1 FROM vec WHERE hash = ?'), put = db.prepare('INSERT OR REPLACE INTO vec VALUES(?, ?, ?)'), rows = [];
  for (const [entry, at, text] of parts) {
    const all = `title: ${c.title.slice(0, 200) || 'none'} | text: ${text || c.title.slice(0, 200)}`, hash = crypto.createHash('sha256').update(all).digest('base64url').slice(0, 24);
    if (!has.get(hash)) { while (held) await new Promise(ok => setTimeout(ok, 500)); const v = vector(all); put.run(hash, Buffer.from(v.buffer), null); await turn(); }
    rows.push([entry, at, hash]);
  }
  for (const [entry, file, sum] of seen) {
    const hash = 'picture ' + sum; if (!has.get(hash)) { while (held) await new Promise(ok => setTimeout(ok, 500)); const p = look(file); put.run(hash, p && Buffer.from(p.v.buffer), p?.small ?? null); await turn(); } // one that can't be read is remembered too, so it isn't tried again every time
    rows.push([entry, -1, hash]);
  }
  db.exec('BEGIN'); try {
    db.prepare('DELETE FROM part WHERE chat = ? AND project = ?').run(c.id, c.project); const add = db.prepare('INSERT INTO part VALUES(?, ?, ?, ?, ?)'); for (const [e, a, h] of rows) add.run(c.id, c.project, e, a, h);
    db.prepare('INSERT OR REPLACE INTO chat VALUES(?, ?, ?, ?)').run(c.id, c.project, c.head, c.title); db.exec('COMMIT'); known = null;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
async function work() {
  if (busy) return; busy = true; clearTimeout(quit); let bad = 0;
  try { while (queue.length) { const c = queue.shift(); try { await learn(c); } catch (e) { console.error('Search by meaning, one chat was left out:', e.message); if (++bad > 5) break; } tell({ left: queue.length }); await turn(); } // a chat that was deleted meanwhile, or one Bionic is writing to: next time
    db.exec('DELETE FROM vec WHERE hash NOT IN (SELECT hash FROM part)'); tell({ left: 0 });
  } finally { busy = false; rest(); }
}
function sync({ sets, drop }) {
  strip = drop; files = new Map(sets.map(s => [s.project, s.db]));
  const old = new Map(db.prepare('SELECT id, project, head, title FROM chat').all().map(r => [r.project + '|' + r.id, r])), todo = [];
  for (const s of sets) for (const c of s.chats) { const k = s.project + '|' + c.id, was = old.get(k); old.delete(k); if (was?.head !== c.head || was.title !== c.title) { if (!c.working) todo.push({ ...c, project: s.project, db: s.db }); } }
  for (const r of old.values()) { db.prepare('DELETE FROM part WHERE chat = ? AND project = ?').run(r.id, r.project); db.prepare('DELETE FROM chat WHERE id = ? AND project = ?').run(r.id, r.project); known = null; } // deleted in Bionic, so forgotten here
  queue = todo.sort((a, b) => b.updated - a.updated); tell({ left: queue.length }); work();
}
function find({ id, q, least, most }) {
  if (!known) { const rows = db.prepare('SELECT chat, project, entry, start, hash, v FROM part JOIN vec USING(hash) WHERE v IS NOT NULL').all(), all = new Float32Array(rows.length * SIZE); rows.forEach((r, i) => { all.set(new Float32Array(Uint8Array.from(r.v).buffer), i * SIZE); delete r.v; }); const u = usual(), off = new Float32Array(rows.length); for (let i = 0; i < rows.length; i++) for (let k = 0, o = i * SIZE; k < SIZE; k++) off[i] += u[k] * all[o + k]; known = { rows, all, off }; }
  const v = vector('task: search result | query: ' + q), best = new Map(), seen = new Map(); // the best piece of text of each chat, and the best picture
  known.rows.forEach((r, i) => { let s = -known.off[i]; for (let k = 0, o = i * SIZE; k < SIZE; k++) s += v[k] * known.all[o + k]; const key = r.project + '|' + r.chat, into = r.start < 0 ? seen : best, was = into.get(key); if (!was || s > was.score) into.set(key, { score: s, r }); });
  const top = [best, seen].flatMap((m, i) => [...m.values()].filter(x => x.score >= least).sort((a, b) => b.score - a.score).slice(0, i ? Math.ceil(most / 2) : most)); // pictures apart: there are few of them, and text would crowd them out
  tell({ id, list: top.map(({ score, r }) => { let text = ''; if (r.entry && files.has(r.project)) try { const d = read(files.get(r.project)); try { text = said(d.prepare('SELECT entry_json j FROM chat_entries WHERE id = ?').get(r.entry)?.j ?? '{}').slice(Math.max(0, r.start), Math.max(0, r.start) + 150); } finally { d.close(); } } catch { /* without a line of it, then */ } const small = r.start < 0 ? db.prepare('SELECT small s FROM vec WHERE hash = ?').get(r.hash)?.s : null;
    return { id: r.chat, project: r.project, score: +score.toFixed(4), text, ...(small ? { picture: Buffer.from(small).toString('base64') } : {}) }; }) });
}
if (load()) try {
  open(); rest(); tell({ ready: true });
  process.on('message', m => { rest(); try { if (m.do === 'sync') sync(m); else if (m.do === 'hold') held = m.on; else if (m.do === 'find') find(m); } catch (e) { console.error('Search by meaning:', e.message); tell({ id: m.id, error: true }); } });
} catch (e) { console.error('Search by meaning:', e.message); stop(e.code === 'ENOSPC' || /full/.test(e.message) ? 'full' : 'index'); }
