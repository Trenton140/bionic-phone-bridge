// Finds, loads, unloads and switches models in LM Studio. Only one model is ever in memory: two together can overfill a computer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { machine } from './machine.mjs';
import { dataDir, lmHome, lms, lmServer, lmPort, readJson, writeJson } from './paths.mjs';

const run = (file, args, timeout) => new Promise(ok => execFile(file, args, { windowsHide: true, timeout, maxBuffer: 1e7 }, (err, out, bad) => ok({ err, out: String(out), bad: String(bad) })));
const parse = s => { try { return JSON.parse(s); } catch { return null; } };
// LM Link also lists the models of your other computers. Those must never count as loaded here, or be unloaded from here.
const localOnly = out => (parse(out) ?? []).filter(m => m.deviceIdentifier == null && m.type === 'llm');

// ---- the models on this computer ----
export const MODELS = {}; // key -> { name, label, quant, about, sizeGB, photos, ...your own settings }
const listFile = path.join(dataDir, 'models.json');
function use(found) {
  const twice = l => found.filter(m => m.label === l).length > 1;
  for (const k of Object.keys(MODELS)) delete MODELS[k];
  for (const m of found) MODELS[m.key] = { name: twice(m.label) && m.quant ? `${m.label} ${m.quant}` : m.label, ...m, quant: twice(m.label) ? m.quant : null, ...machine.models[m.key] };
}
use(readJson(listFile, []));
let listed = 0, listing = null;
/** Asks LM Studio which models there are. New downloads show up by themselves. */
export function findModels(most = 60000) {
  if (Date.now() - listed < most || !fs.existsSync(lms)) return listing ?? Promise.resolve();
  return listing ??= run(lms, ['ls', '--json'], 45000).then(({ err, out }) => {
    listed = Date.now();
    if (err || !Array.isArray(parse(out))) return;
    const found = localOnly(out).map(m => { const size = Math.round((m.sizeBytes ?? 0) / 2 ** 30 * 10) / 10; return { key: m.modelKey, label: m.displayName ?? m.modelKey, quant: m.quantization?.name ?? null, about: [m.paramsString, m.quantization?.name, size && `${size} GB`].filter(Boolean).join(', '), sizeGB: size, photos: !!m.vision, ...(/\.gguf$/i.test(m.path ?? '') ? { file: path.basename(m.path) } : {}) }; });
    use(found); writeJson(listFile, found);
  }).finally(() => { listing = null; });
}
/** The model a chat uses, by the name Bionic shows for it. The title also has the size, for two downloads of the same model. */
export const byLabel = (label, title = '') => { const k = Object.keys(MODELS).filter(k => MODELS[k].label === label); return k.find(x => MODELS[x].quant && title.includes(MODELS[x].quant)) ?? k[0]; };

let seen = null;   // what is in memory: { loaded: [keys] }, or null before the first look
let job = null;    // { doing: 'loading' | 'unloading', key, since }
let problem = null; // why the last load or unload failed
const mine = new Set(); // loaded by the bridge, so it may also unload them

// ---- unloading by itself when nobody uses it ----
const IDLE_MS = (Number(process.env.BIONIC_PHONE_IDLE_MIN) || 30) * 60000;
const settingsFile = path.join(dataDir, 'settings.json');
export const settings = { idleUnload: true, geminiVoice: true, model: null, ...readJson(settingsFile, {}) };
export function setSetting(name, value) { settings[name] = value; writeJson(settingsFile, settings, 2); }
const first = () => MODELS[settings.model] ? settings.model : Object.keys(MODELS)[0] ?? null;
// How much the loaded model really holds, as LM Studio reports it. What it will hold the next time is in LM Studio's saved settings for it. Without those, the last size is remembered.
// A tool may load it smaller for a moment, for itself: that says nothing about the next time.
let live = {};
function savedSize(key) { try { const n = JSON.parse(fs.readFileSync(path.join(lmHome, '.internal', 'user-concrete-model-default-config', ...key.split('/')) + '.json', 'utf8')).load.fields.find(f => f.key === 'llm.load.contextLength')?.value; return Number.isInteger(n) && n > 0 ? n : null; } catch { return null; } }
const saved = new Map(); // key -> [when it was read, size]. The phone asks every few seconds
const savedNow = key => { let s = saved.get(key); if (!s || Date.now() - s[0] > 10000) saved.set(key, s = [Date.now(), savedSize(key)]); return s[1]; };
const known = key => live[key] ?? (key ? savedNow(key) : null) ?? settings.contexts?.[key] ?? MODELS[key]?.context;
export const contextOf = key => known(key) ?? 32768; // a careful guess
/** False while the size is only that guess, so nobody is told how full a chat is. */
export const sized = key => known(key) != null;
function learn(list) {
  live = {};
  for (const [key, now] of list) {
    if (!MODELS[key] || !Number.isInteger(now) || now <= 0) continue;
    live[key] = now; const n = savedSize(key) ?? now;
    if (settings.contexts?.[key] !== n) setSetting('contexts', { ...settings.contexts, [key]: n });
  }
}
const current = () => seen?.loaded.find(k => MODELS[k]) ?? null;
let idleSince = 0; // 0 while it is in use or not loaded
// inUse: a chat is still running, or a question is waiting for an answer
export async function idleCheck(inUse) {
  if (job) return;
  await look();
  const key = current();
  // A model that someone loaded in LM Studio or Bionic may be for something else, so it stays, unless you chose otherwise.
  if (!key || !settings.idleUnload || !mine.has(key) && !settings.idleAll) { idleSince = 0; return; }
  const { err, out } = await run(lms, ['ps', '--json'], 20000);
  if (err || job) return;
  const m = localOnly(out).find(x => x.modelKey === key);
  if (!m || inUse || m.status && m.status !== 'idle' || m.queued) { idleSince = 0; return; }
  idleSince = Math.max(idleSince || (m.lastUsedTime ?? Date.now()), m.lastUsedTime ?? 0);
  if (Date.now() - idleSince >= IDLE_MS) change('unload', null, 'after being idle');
}

let psAt = 0, looking = null;
const strip = id => id.split(':')[0];
async function look0() {
  try {
    const { data } = await (await fetch(lmServer() + '/api/v0/models', { signal: AbortSignal.timeout(3000) })).json();
    const loaded = data.filter(m => m.state === 'loaded');
    learn(loaded.map(m => [strip(m.id), m.loaded_context_length]));
    let ids = loaded.filter(m => m.type !== 'embeddings').map(m => strip(m.id));
    // One that isn't in the list is new here, or belongs to another computer.
    if (ids.some(k => !MODELS[k])) { await findModels(); ids = ids.filter(k => MODELS[k]); }
    seen = { loaded: ids };
  } catch {
    // LM Studio's server is off, as it is after every restart. Its engine shows whether anything is loaded at all; only then is "lms" asked, because it would start LM Studio.
    const { err, out } = await run('tasklist', ['/FI', 'IMAGENAME eq llama-server.exe', '/NH', '/FO', 'CSV'], 5000);
    if (err) return;
    if (!/llama-server/i.test(out)) { live = {}; seen = { loaded: [] }; return; }
    if (seen && Date.now() - psAt < 10000) return;
    psAt = Date.now();
    const ps = await run(lms, ['ps', '--json'], 20000);
    if (ps.err) return;
    const list = localOnly(ps.out);
    learn(list.map(m => [m.modelKey, m.contextLength]));
    if (list.some(m => !MODELS[m.modelKey])) await findModels();
    seen = { loaded: list.map(m => m.modelKey) };
  }
  for (const k of mine) if (!seen.loaded.includes(k)) mine.delete(k);
}
export const look = () => looking ??= look0().catch(() => {}).finally(() => { looking = null; });
export const isLoaded = key => !job && !!seen?.loaded.includes(key);
export const modelState = () => {
  const on = current(), key = job?.key ?? on ?? first();
  return {
    key, name: MODELS[key]?.name ?? (on == null && seen?.loaded.length ? seen.loaded[0] : 'The model'), idleUnload: settings.idleUnload, none: !key, // none: there are no models on this computer, only in the cloud
    minutesLeft: !job && on && settings.idleUnload && idleSince ? Math.max(1, Math.ceil((idleSince + IDLE_MS - Date.now()) / 60000)) : null,
    state: job?.doing ?? (!key ? 'none' : seen ? (on ? 'loaded' : 'unloaded') : null),
    seconds: job ? Math.round((Date.now() - job.since) / 1000) : null,
    canAnswer: !job && (!key || !seen || seen.loaded.length > 0),
    problem: on && problem?.code !== 'unload' ? null : problem, // a load that failed no longer matters once a model is loaded
  };
};
// null: not known, because LM Studio's server is off. An empty list: this model has no thinking levels.
const levelsOf = m => m ? m.capabilities?.reasoning?.allowed_options?.filter((o, i, all) => o !== 'on' || all.every(x => x === 'on' || x === 'off')) ?? [] : null;
let info = [];
export async function details() { try { info = (await (await fetch(lmServer() + '/api/v1/models', { signal: AbortSignal.timeout(4000) })).json()).models ?? info; } catch { /* server off: what was known stays */ } return info; }
/** The least thinking a model can do, for jobs that don't need any. */
export const leastThinking = async key => { const l = levelsOf((await details()).find(x => x.key === key)); return !l?.length ? null : ['off', 'low', 'medium', 'high', 'xhigh'].find(x => l.includes(x)) ?? null; };
export async function modelList() {
  await Promise.all([details(), Object.keys(MODELS).length ? (findModels(), null) : findModels()]);
  return Object.entries(MODELS).map(([key, m]) => { const i = info.find(x => x.key === key); return { key, name: m.name, label: m.label, quant: m.quant ?? null, about: [m.about, settings.contexts?.[key] && `${Math.round(settings.contexts[key] / 1024)}K context`].filter(Boolean).join(', '), loaded: isLoaded(key), start: m.start ?? null, usual: m.start ?? i?.capabilities?.reasoning?.default ?? null, levels: levelsOf(i), photos: m.photos !== false }; });
}

// ---- loading ----
async function freeGpu() { const { err, out } = await run('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], 6000); return err ? null : out.trim().split('\n').reduce((n, l) => n + (+l || 0), 0) / 1024; }
const gb = n => Math.round(n * 10) / 10;
/** Whether a model fits. Loading one that doesn't can freeze a computer. */
export async function fits(key, freed = 0) { // freed: what unloading the current model gives back, in GB
  const m = MODELS[key], low = [], ram = os.freemem() / 2 ** 30, [needRam, needAll, needGpu] = m.need ?? [];
  const [{ out }, gpu] = await Promise.all([run(lms, ['load', key, '--estimate-only', '-y'], 45000), freeGpu()]);
  const total = +(/Total Memory:\s*([\d.]+)\s*GiB/i.exec(out)?.[1] ?? m.sizeGB ?? 0);
  if (gpu != null) { const rest = Math.max(0, total + 1.5 - gpu); if (rest > ram + freed) low.push({ what: 'memory', free: gb(ram + gpu + freed), need: gb(total + 1.5) }); } // what doesn't fit on the graphics card goes to RAM
  else if (/\b(may not|will not|cannot|can't|unlikely|exceed|not enough|insufficient)/i.test(/Estimate:([^\n]*)/i.exec(out)?.[1] ?? '')) low.push({ what: 'memory', free: gb(ram), need: gb(total + 1.5) }); // AMD and Intel: LM Studio knows those cards
  if (needRam > ram) low.push({ what: 'RAM', free: gb(ram), need: needRam });
  if (needGpu > (gpu ?? Infinity)) low.push({ what: 'GPU memory', free: gb(gpu), need: needGpu });
  if (needAll) { const { out } = await run('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory'], 15000); if (+out > 0 && +out / 2 ** 20 < needAll) low.push({ what: 'virtual memory', free: gb(+out / 2 ** 20), need: needAll }); }
  return low;
}
export const startServer = async () => !(await run(lms, ['server', 'start', '--port', String(lmPort()), '--bind', '127.0.0.1'], 30000)).err;
async function load(key) {
  await look();
  if (seen?.loaded.length === 1 && seen.loaded[0] === key) { setSetting('model', key); return null; } // loaded meanwhile, for example from another phone or in LM Studio. A second copy could fill the memory
  const m = MODELS[key], others = seen?.loaded.filter(k => k !== key) ?? [];
  // Checked before anything is unloaded, so you never end up without a model for nothing.
  if (others.length) { if (!m.launcher && !machine.launcher) { const low = await fits(key, others.reduce((n, k) => n + (MODELS[k]?.sizeGB ?? 0), 0)); if (low.length) return { code: 'memory', low }; } const p = await unload(); if (p) return p; }
  const launcher = m.launcher ?? machine.launcher;
  if (launcher) { // a PowerShell script of your own
    const { err, out } = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher, ...(m.launcher ? [] : ['-Model', key])], 300000);
    if (err) return { code: err.killed ? 'slow' : 'load', detail: out.trim().split('\n').pop().slice(0, 200) };
  } else {
    const low = await fits(key);
    if (low.length) return { code: 'memory', low };
    const { err, out, bad } = await run(lms, ['load', key, '--identifier', key, '-y'], 300000);
    if (err) return { code: err.killed ? 'slow' : 'load', detail: (bad || out).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().split(/[\r\n]+/).pop().slice(0, 200) };
    const now = localOnly((await run(lms, ['ps', '--json'], 20000)).out).find(x => x.modelKey === key);
    if (m.context && now?.contextLength && now.contextLength !== m.context) { await unload(); return { code: 'context' }; }
  }
  await startServer(); // for speeds and thinking levels. Bionic doesn't need it
  mine.add(key); setSetting('model', key);
  return null;
}
async function unload() {
  const list = async () => localOnly((await run(lms, ['ps', '--json'], 20000)).out);
  for (const m of await list()) await run(lms, ['unload', m.identifier], 60000);
  return (await list()).length ? { code: 'unload' } : null;
}
// Starts the change and returns at once; the phone follows it through modelState().
export function change(action, key, why = 'from your phone') {
  if (job) return false;
  key ??= action === 'unload' ? current() ?? first() : first();
  if (!MODELS[key]) return false;
  job = { doing: action === 'load' ? 'loading' : 'unloading', key, since: Date.now() };
  problem = null;
  (action === 'load' ? load(key) : unload()).catch(e => { console.error(action, e.message); return { code: action }; }).then(async p => {
    psAt = 0; await look();
    idleSince = 0;
    problem = p; job = null;
    console.log(`${new Date().toLocaleTimeString()}  ${MODELS[key]?.name ?? key}: ${action} ${why} ${p ? 'failed (' + p.code + (p.detail ? ': ' + p.detail : '') + ')' : 'done'}`);
  });
  return true;
}
