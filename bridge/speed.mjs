// How fast the model writes, over time. Reads the numbers LM Studio already puts in its own log, so measuring costs nothing.
// A "reply" here is one request to the model. A chat that uses tools makes one per step.
import fs from 'node:fs';
import path from 'node:path';
import { MODELS } from './model.mjs';

const DAY = 864e5, KEEP = 7 * DAY, SAMPLES = 5000;
const files = new Map(); // full path -> { at: bytes read, rest: unfinished line }
let samples = [];        // [time, tokens per second over the last 3 seconds]
let replies = [];        // { t, model, read, readMs, wrote, writeMs, context }
let state = 'idle', since = 0, progress = null, model = null, clock = 0, cur = null;

const plain = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
// LM Studio's log gives the model's file. The longest matching model key gives the name you chose for it.
const nameOf = file => {
  const at = plain(path.basename(file)), key = Object.keys(MODELS).filter(k => at.startsWith(plain(k.split('/').pop()))).sort((a, b) => b.length - a.length)[0];
  return key ? MODELS[key].name : path.basename(file).replace(/\.gguf$/i, '');
};
function line(l) {
  let m = /^\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\]/.exec(l);
  if (m) clock = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  if (l.includes('print_timing')) {
    if ((m = /n_gen =\s*(\d+).*tg_3s =\s*([\d.]+) t\/s/.exec(l))) { if (state !== 'writing') { state = 'writing'; since = clock; } samples.push([clock, +m[2]]); if (cur) { cur.live = true; cur.tokens = +m[1]; } }
    else if ((m = /prompt processing.*progress = ([\d.]+)/.exec(l))) progress = +m[1];
    else if ((m = /prompt eval time =\s*([\d.]+) ms \/\s*(\d+) tokens/.exec(l))) cur = { ...cur, readMs: +m[1], read: +m[2] };
    else if ((m = /\|\s+eval time =\s*([\d.]+) ms \/\s*(\d+) tokens/.exec(l)) && cur) {
      const r = { t: clock, model, read: cur.read ?? 0, readMs: cur.readMs ?? 0, wrote: +m[2], writeMs: +m[1], context: null };
      replies.push(r);
      if (!cur.live && r.wrote >= 20) samples.push([clock, +rate(r).toFixed(2)]); // too short for LM Studio to have logged its speed on the way
    }
  } else if (l.includes('launch_slot_')) { if (/processing task/.test(l)) { state = 'reading'; since = clock; progress = null; cur = {}; } }
  else if ((m = /release: id .*stop processing: n_tokens = (\d+)/.exec(l))) { const r = replies.at(-1); if (r && r.context == null && cur?.readMs != null) r.context = +m[1]; state = 'idle'; cur = null; }
  else if (/Unloading model|initializing \.\.\./.test(l)) { state = 'idle'; cur = null; }
  else if ((m = /load_model: loading model '([^']+)'/.exec(l))) model = nameOf(m[1]);
}

const rate = r => r.wrote / r.writeMs * 1000;
let running = null;
async function readNew(roots) {
  const found = [];
  for (const dir of roots) for (const f of fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : []) {
    if (!f.endsWith('.log')) continue;
    const full = path.join(dir, f), s = fs.statSync(full);
    if (Date.now() - s.mtimeMs < KEEP + DAY) found.push([s.mtimeMs, full, s.size]);
  }
  for (const [, full, size] of found.sort((a, b) => a[0] - b[0])) {
    const f = files.get(full) ?? { at: 0, rest: Buffer.alloc(0) };
    files.set(full, f);
    if (size < f.at) { f.at = 0; f.rest = Buffer.alloc(0); }
    if (size === f.at) continue;
    const h = await fs.promises.open(full, 'r');
    try {
      while (f.at < size) {
        const buf = Buffer.alloc(Math.min(1 << 20, size - f.at)), { bytesRead } = await h.read(buf, 0, buf.length, f.at);
        if (!bytesRead) break;
        f.at += bytesRead;
        const all = Buffer.concat([f.rest, buf.subarray(0, bytesRead)]), end = all.lastIndexOf(10) + 1;
        f.rest = all.subarray(end); // the last line may still be on its way
        if (end) for (const l of all.toString('utf8', 0, end).split('\n')) line(l);
      }
    } finally { await h.close(); }
  }
  if (samples.length > SAMPLES) samples = samples.slice(-SAMPLES);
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

export function live() {
  const last = replies.findLast(r => r.wrote >= 20), s = nowState();
  return { state: s, progress: s === 'reading' ? progress : null, speed: s === 'writing' ? one(samples.at(-1)?.[1]) : last ? one(rate(last)) : null, tokens: s === 'writing' ? cur?.tokens ?? null : null, recent: samples.slice(-40).map(x => Math.round(x[1])) };
}
const STEP = { day: 18e5, week: 144e5 }, SPAN = { live: 3e5, day: DAY, week: KEEP };
export function speed(range) {
  const now = Date.now(), base = { range, now, model, ...live(), seconds: since && nowState() !== 'idle' ? Math.round((now - since) / 1000) : null };
  delete base.recent;
  const busy = base.state !== 'idle', newest = Math.max(samples.at(-1)?.[0] ?? 0, replies.at(-1)?.t ?? 0);
  // Live shows the last 5 minutes, or the last 5 minutes it was used.
  // Bars start on the hour or half hour (day), or on a 4-hour step of the local day (week).
  const step = STEP[range], shift = new Date(now).getTimezoneOffset() * 6e4, floor = t => Math.floor((t - shift) / step) * step + shift;
  const to = step ? floor(now) + step : !busy && now - newest > 6e4 && newest ? newest + 5000 : now, from = to - SPAN[range];
  const list = replies.filter(r => r.t > from && r.t <= to), out = { ...base, from, to, stats: stats(list) };
  const names = [...new Set(list.map(r => r.model))];
  if (names.length > 1) out.models = names.map(name => ({ name: name ?? 'Unknown', ...stats(list.filter(r => r.model === name)) }));
  if (range === 'live') out.points = samples.filter(s => s[0] > from && s[0] <= to).map(s => [s[0], one(s[1])]);
  else {
    const bins = new Map();
    for (const r of list) if (r.writeMs > 0) { const k = floor(r.t), b = bins.get(k) ?? { t: k, wrote: 0, writeMs: 0, n: 0 }; b.wrote += r.wrote; b.writeMs += r.writeMs; b.n++; bins.set(k, b); }
    out.step = step;
    out.bars = [...bins.values()].filter(b => b.wrote >= 20).map(b => [b.t, one(rate(b)), b.wrote, b.n]).sort((a, b) => a[0] - b[0]);
  }
  out.list = list.slice(-20).reverse().map(r => ({ t: r.t, speed: r.wrote >= 20 && r.writeMs > 0 ? one(rate(r)) : null, wrote: r.wrote, wait: one(r.readMs / 1000), context: r.context, model: r.model }));
  return out;
}
export const RANGES = Object.keys(SPAN);
