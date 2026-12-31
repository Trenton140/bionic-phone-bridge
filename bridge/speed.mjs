// How fast the model writes, over time. Reads the numbers LM Studio already puts in its own log, so measuring costs nothing.
// A "reply" here is one request to the model. A chat that uses tools makes one per step.
import fs from 'node:fs';
import path from 'node:path';
import { MODELS } from './model.mjs';
import { dataDir, readJson, writeJson } from './paths.mjs';

const DAY = 864e5, KEEP = 7 * DAY, SAMPLES = 5000;
const files = new Map(); // full path -> { at: bytes read, rest: unfinished line, model, clock, state, cur }
let samples = [];        // [time, tokens per second over the last 3 seconds, model file]
let replies = [];        // { t, model: its file, read, readMs, wrote, writeMs, context }
let state = 'idle', since = 0, progress = null, model = null, cur = null; // model: the file of the one that wrote last

const plain = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
// LM Studio's log only gives the model's file. It belongs to the model with exactly that file, to the one it was seen with in memory, or to the longest model key it starts with.
const seenFile = path.join(dataDir, 'model-files.json'), seenWith = readJson(seenFile, {}); // file -> model key
const known = new Map(); let knownFor = '', knownAt = 0;
const keyOf = file => {
  if (Date.now() - knownAt > 1000) { knownAt = Date.now(); const sign = Object.entries(MODELS).map(([k, m]) => k + m.name + m.file).join(); if (sign !== knownFor) { known.clear(); knownFor = sign; } } // a new download, or a name you changed
  if (known.has(file)) return known.get(file);
  const keys = Object.keys(MODELS);
  const at = plain(file), key = keys.find(k => MODELS[k].file === file) ?? (MODELS[seenWith[file]] ? seenWith[file] : null) ?? keys.filter(k => at.startsWith(plain(k.split('/').pop()))).sort((a, b) => b.length - a.length)[0] ?? null;
  known.set(file, key);
  return key;
};
const nameOf = file => !file ? 'Unknown model' : MODELS[keyOf(file)] ? MODELS[keyOf(file)].name : file.replace(/\.gguf$/i, '');
let guess = null, loading = null; // loading: the file that was loaded last
/** Remembers which file belongs to the model in memory, when their names don't match. Only when it looks the same for 10 seconds. */
export function learnFile(key) {
  if (!key || !loading || keyOf(loading) || /embed/i.test(loading) || replies.concat({ model: loading }).some(r => r.model && r.model !== loading && keyOf(r.model) === key)) { guess = null; return; }
  if (guess?.key !== key || guess.file !== loading) { guess = { key, file: loading, at: Date.now() }; return; }
  if (Date.now() - guess.at < 10000) return;
  seenWith[loading] = key; writeJson(seenFile, seenWith); known.clear(); guess = null;
}
function line(l, f) {
  let m = /^\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\]/.exec(l);
  if (m) f.clock = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  const clock = f.clock ?? 0;
  if (l.includes('print_timing')) {
    if ((m = /n_gen =\s*(\d+).*tg_3s =\s*([\d.]+) t\/s/.exec(l))) { f.state = 'writing'; state = 'writing'; since = clock; model = f.model; samples.push([clock, +m[2], f.model]); if (f.cur) { f.cur.live = true; f.cur.tokens = +m[1]; cur = f.cur; } }
    else if ((m = /prompt processing.*progress = ([\d.]+)/.exec(l))) progress = +m[1];
    else if ((m = /prompt eval time =\s*([\d.]+) ms \/\s*(\d+) tokens/.exec(l))) { f.cur = { ...f.cur, readMs: +m[1], read: +m[2] }; cur = f.cur; }
    else if ((m = /\|\s+eval time =\s*([\d.]+) ms \/\s*(\d+) tokens/.exec(l)) && f.cur) {
      model = f.model; const r = { t: clock, model: f.model, read: f.cur.read ?? 0, readMs: f.cur.readMs ?? 0, wrote: +m[2], writeMs: +m[1], context: null };
      replies.push(r);
      if (!f.cur.live && r.wrote >= 20) samples.push([clock, +rate(r).toFixed(2), f.model]); // too short for LM Studio to have logged its speed on the way
    }
  } else if (l.includes('launch_slot_')) { if (/processing task/.test(l)) { model = f.model; f.state = state = 'reading'; since = clock; progress = null; f.cur = cur = {}; } }
  else if ((m = /release: id .*stop processing: n_tokens = (\d+)/.exec(l))) { const r = replies.at(-1); if (r && r.context == null && f.cur?.readMs != null) r.context = +m[1]; f.state = state = 'idle'; f.cur = cur = null; }
  else if (/Unloading model|initializing \.\.\./.test(l)) { f.state = state = 'idle'; f.cur = cur = null; }
  else if ((m = /load_model: loading model '([^']+)'/.exec(l))) f.model = loading = path.basename(m[1].replaceAll('\\', '/'));
}

const rate = r => r.wrote / r.writeMs * 1000;
let running = null;
const lastIn = new Map(); // folder with logs -> the model file its newest log ended with
async function readNew(roots) {
  const found = [];
  for (const dir of roots) for (const f of fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : []) {
    if (!f.endsWith('.log')) continue;
    const full = path.join(dir, f);
    let s; try { s = fs.statSync(full); } catch { continue; }
    if (Date.now() - s.mtimeMs < KEEP + DAY) found.push([s.mtimeMs, full, s.size]);
  }
  for (const [, full, size] of found.sort((a, b) => a[0] - b[0])) {
    const dir = path.dirname(path.dirname(full)), f = files.get(full) ?? { at: 0, rest: Buffer.alloc(0), model: lastIn.get(dir) ?? null, clock: 0, state: 'idle', cur: null }; // each program has its own logs. A new file goes on with the model of the one before
    files.set(full, f);
    if (size < f.at) { f.at = 0; f.rest = Buffer.alloc(0); }
    if (size === f.at) continue;
    let h; try { h = await fs.promises.open(full, 'r'); } catch { continue; }
    try {
      while (f.at < size) {
        const buf = Buffer.alloc(Math.min(1 << 20, size - f.at)), { bytesRead } = await h.read(buf, 0, buf.length, f.at);
        if (!bytesRead) break;
        f.at += bytesRead;
        const all = Buffer.concat([f.rest, buf.subarray(0, bytesRead)]), end = all.lastIndexOf(10) + 1;
        f.rest = all.subarray(end); // the last line may still be on its way
        if (end) for (const l of all.toString('utf8', 0, end).split('\n')) line(l, f);
        lastIn.set(dir, f.model);
      }
    } finally { await h.close(); }
  }
  if (samples.length > SAMPLES * 1.2) { const left = new Map(); samples = samples.toReversed().filter((x, n) => { const had = left.get(x[2]) ?? 0; left.set(x[2], had + 1); return n < SAMPLES || had < 200; }).reverse(); } // a model you rarely use keeps its newest ones
  if (replies.length && replies[0].t < Date.now() - KEEP - DAY) replies = replies.filter(r => r.t >= Date.now() - KEEP - DAY);
}
export const catchUp = roots => running ??= readNew(roots).catch(e => console.error('speed log', e.message)).finally(() => { running = null; });

// ---- summaries ----
const at = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;
const one = v => v == null ? null : +v.toFixed(1);
const sum = (list, k) => list.reduce((n, r) => n + r[k], 0);
function stats(list) {
  const long = list.filter(r => r.wrote >= 20 && r.writeMs > 0), speeds = long.map(rate).sort((a, b) => a - b); // a few words say nothing about speed
  const waits = list.map(r => r.readMs).sort((a, b) => a - b), readMs = sum(list, 'readMs');
  return { replies: list.length, wrote: sum(list, 'wrote'), typical: one(at(speeds, .5)), slow: one(at(speeds, .05)), wait: one(at(waits, .5) / 1000), waitLong: one(at(waits, .95) / 1000), reading: readMs ? Math.round(sum(list, 'read') / readMs * 1000) : null };
}
// LM Studio writes a line every 3 s while it answers. A long silence means it was cut off.
const nowState = () => state === 'writing' && Date.now() - (samples.at(-1)?.[0] ?? 0) > 12000 ? 'idle' : state;

/** The model that was used last, or null. */
export const lastModel = () => model ? nameOf(model) : replies.length ? nameOf(replies.at(-1).model) : null;
/** What one model is doing, and its newest speeds. Without a name: whichever model is in use. */
export function live(name = lastModel()) {
  if (!name) return { state: 'idle', progress: null, speed: null, tokens: null, recent: [] };
  const same = file => nameOf(file) === name, last = replies.findLast(r => r.wrote >= 20 && same(r.model)), mine = samples.filter(x => same(x[2])), s = same(model) ? nowState() : 'idle';
  return { state: s, progress: s === 'reading' ? progress : null, speed: s === 'writing' ? one(mine.at(-1)?.[1]) : last ? one(rate(last)) : null, tokens: s === 'writing' ? cur?.tokens ?? null : null, recent: mine.slice(-40).map(x => Math.round(x[1])) };
}
const STEP = { day: 18e5, week: 144e5 }, SPAN = { live: 3e5, day: DAY, week: KEEP };
/** Everything about one model. who: its name, or "*" to compare them all. loaded: the name of the one in memory, which is shown first. */
export function speed(range, who, loaded = null) {
  const now = Date.now(), lastUse = new Map();
  for (const r of replies) lastUse.set(nameOf(r.model), r.t);
  if (loaded && !lastUse.has(loaded)) lastUse.set(loaded, 0);
  const names = [...lastUse].sort((a, b) => (b[0] === loaded) - (a[0] === loaded) || b[1] - a[1]).map(x => x[0]);
  const step = STEP[range], shift = new Date(now).getTimezoneOffset() * 6e4, floor = t => Math.floor((t - shift) / step) * step + shift; // bars start on the hour or half hour (day), or on a 4-hour step of the local day (week)
  if (who === '*') {
    const to = step ? floor(now) + step : now, from = to - SPAN[range], list = replies.filter(r => r.t > from && r.t <= to);
    return { range, now, who, names, loaded, from, to, state: 'idle', compare: names.map(name => ({ name, ...stats(list.filter(r => nameOf(r.model) === name)) })).filter(m => m.replies) };
  }
  if (!names.includes(who)) who = names[0] ?? null; // nothing was used yet
  const own = new Map(), mine = file => { let v = own.get(file); if (v == null) own.set(file, v = nameOf(file) === who); return v; }; // only this model's numbers from here on
  const base = { range, now, who, names, loaded, model: who, ...live(who) }; base.seconds = since && base.state !== 'idle' ? Math.round((now - since) / 1000) : null; delete base.recent;
  const points = samples.filter(x => mine(x[2])), all = replies.filter(r => mine(r.model)), busy = base.state !== 'idle', newest = Math.max(points.at(-1)?.[0] ?? 0, all.at(-1)?.t ?? 0);
  // Live shows the last 5 minutes, or the last 5 minutes this model was used.
  const to = step ? floor(now) + step : !busy && now - newest > 6e4 && newest ? newest + 5000 : now, from = to - SPAN[range];
  const list = all.filter(r => r.t > from && r.t <= to), out = { ...base, from, to, stats: stats(list) };
  if (range === 'live') out.points = points.filter(s => s[0] > from && s[0] <= to).map(s => [s[0], one(s[1])]);
  else {
    const bins = new Map();
    for (const r of list) if (r.writeMs > 0) { const k = floor(r.t), b = bins.get(k) ?? { t: k, wrote: 0, writeMs: 0, n: 0 }; b.wrote += r.wrote; b.writeMs += r.writeMs; b.n++; bins.set(k, b); }
    out.step = step;
    out.bars = [...bins.values()].filter(b => b.wrote >= 20).map(b => [b.t, one(rate(b)), b.wrote, b.n]).sort((a, b) => a[0] - b[0]);
  }
  out.list = list.slice(-20).reverse().map(r => ({ t: r.t, speed: r.wrote >= 20 && r.writeMs > 0 ? one(rate(r)) : null, wrote: r.wrote, wait: one(r.readMs / 1000), context: r.context }));
  return out;
}
export const RANGES = Object.keys(SPAN);
