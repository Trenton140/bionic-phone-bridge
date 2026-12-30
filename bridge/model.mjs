// Loads, unloads and switches models. Loading goes through Load-Model.ps1, so its memory check always applies.
// Only one model is ever in memory: two together overfill this PC.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { machine } from './machine.mjs';

export const MODELS = machine.models; // models with tested settings on this computer
const FIRST = Object.keys(MODELS)[0];
export const byLabel = label => Object.keys(MODELS).find(k => MODELS[k].label === label);
const lms = path.join(os.homedir(), '.lmstudio', 'bin', 'lms.exe');
const run = (file, args, timeout) => new Promise(ok => execFile(file, args, { windowsHide: true, timeout, maxBuffer: 1e7 }, (err, out, bad) => ok({ err, out: String(out), bad: String(bad) })));

// LM Link also lists the models of your other computers. Those must never count as loaded here, or be unloaded from here.
const localOnly = out => JSON.parse(out).filter(m => m.deviceIdentifier == null && m.type === 'llm');
let strangers = { ids: '', at: 0, here: [] };
async function mineOf(ids) {
  const other = ids.filter(k => !MODELS[k]).sort().join();
  if (other && (strangers.ids !== other || Date.now() - strangers.at > 30000)) {
    const { err, out } = await run(lms, ['ps', '--json'], 20000);
    if (!err) strangers = { ids: other, at: Date.now(), here: localOnly(out).map(m => m.modelKey) };
  }
  return ids.filter(k => MODELS[k] || strangers.ids === other && strangers.here.includes(k));
}

let seen = null;   // what is in memory: { loaded: [keys], server }, or null before the first look
let job = null;    // { doing: 'loading' | 'unloading', key, since }
let problem = null; // why the last load or unload failed

// ---- unloading by itself when nobody uses it ----
const IDLE_MS = (Number(process.env.BIONIC_PHONE_IDLE_MIN) || 30) * 60000;
const settingsFile = path.join(import.meta.dirname, 'data', 'settings.json');
export const settings = { idleUnload: true, geminiVoice: true, model: FIRST };
try { Object.assign(settings, JSON.parse(fs.readFileSync(settingsFile, 'utf8'))); } catch { /* first run */ }
if (!MODELS[settings.model]) settings.model = FIRST;
export function setSetting(name, value) { settings[name] = value; fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); }
// How much the loaded model really holds, as LM Studio reports it. Remembered for when it isn't loaded.
export const contextOf = key => settings.contexts?.[key] ?? MODELS[key]?.context ?? 32768;
function learn(key, n) { if (MODELS[key] && Number.isInteger(n) && n > 0 && settings.contexts?.[key] !== n) setSetting('contexts', { ...settings.contexts, [key]: n }); }
const current = () => seen?.loaded.find(k => MODELS[k]);
let idleSince = 0; // 0 while it is in use or not loaded
// inUse: a chat is still running, or a question is waiting for an answer
export async function idleCheck(inUse) {
  if (job) return;
  await look();
  if (!current() || !seen.server) { idleSince = 0; return; } // with LM Studio's server off, asking "lms" could start it
  const { err, out } = await run(lms, ['ps', '--json'], 20000);
  if (err || job) return;
  const m = localOnly(out).find(x => x.modelKey === current());
  if (!m || inUse || m.status !== 'idle' || m.queued) { idleSince = 0; return; }
  idleSince = Math.max(idleSince || (m.lastUsedTime ?? Date.now()), m.lastUsedTime ?? 0);
  if (settings.idleUnload && Date.now() - idleSince >= IDLE_MS) change('unload', null, 'after being idle');
}

export async function look() {
  try {
    const { data } = await (await fetch('http://127.0.0.1:1234/api/v0/models', { signal: AbortSignal.timeout(3000) })).json();
    for (const m of data) if (m.state === 'loaded') learn(m.id, m.loaded_context_length);
    seen = { loaded: await mineOf(data.filter(m => m.state === 'loaded' && m.type !== 'embeddings').map(m => m.id.split(':')[0])), server: true };
  } catch {
    // LM Studio's server is off. Look for its engine instead: "lms" would start LM Studio just to answer.
    const { err, out } = await run('tasklist', ['/FI', 'IMAGENAME eq llama-server.exe', '/NH', '/FO', 'CSV'], 5000);
    if (!err) seen = { loaded: /llama-server/i.test(out) ? [settings.model] : [], server: false };
  }
}
export const isLoaded = key => !job && !!seen?.loaded.includes(key);
export const modelState = () => {
  const on = current(), key = job?.key ?? on ?? settings.model;
  return {
    key, name: MODELS[key].name, idleUnload: settings.idleUnload,
    minutesLeft: !job && on && settings.idleUnload && idleSince ? Math.max(1, Math.ceil((idleSince + IDLE_MS - Date.now()) / 60000)) : null,
    state: job?.doing ?? (seen ? (on ? 'loaded' : 'unloaded') : null),
    seconds: job ? Math.round((Date.now() - job.since) / 1000) : null,
    canAnswer: !job && (seen ? seen.loaded.length > 0 : true),
    problem: on && problem?.code !== 'unload' ? null : problem, // a load that failed no longer matters once a model is loaded
  };
};
// null: not known, because LM Studio's server is off. An empty list: this model has no thinking levels.
const levelsOf = m => m ? m.capabilities?.reasoning?.allowed_options?.filter((o, i, all) => o !== 'on' || all.every(x => x === 'on' || x === 'off')) ?? [] : null;
export async function modelList() {
  let info = [];
  try { info = (await (await fetch('http://127.0.0.1:1234/api/v1/models', { signal: AbortSignal.timeout(4000) })).json()).models; } catch { /* server off: names still work */ }
  return Object.entries(MODELS).map(([key, m]) => ({ key, name: m.name, label: m.label, about: (m.about ?? '').replace(/\d+K context/, `${Math.round(contextOf(key) / 1024)}K context`), loaded: isLoaded(key), start: m.start ?? null, usual: m.start ?? info.find(x => x.key === key)?.capabilities?.reasoning?.default ?? null, levels: levelsOf(info.find(x => x.key === key)), photos: m.photos !== false }));
}

async function load(key) {
  if (seen?.loaded.some(k => k !== key)) { const p = await unload(); if (p) return p; }
  const m = MODELS[key], [ram, commit, gpu] = m.need ?? [];
  const own = m.launcher ? [m.launcher] : [machine.launcher, '-Model', key, ...[['-SizeGB', m.sizeGB], ['-Context', m.context], ['-NeedRam', ram], ['-NeedCommit', commit], ['-NeedGpu', gpu]].filter(([, v]) => v != null).flat()];
  const { err, out } = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ...own].map(String), 300000);
  if (!err) { setSetting('model', key); return null; }
  const low = [...out.matchAll(/^Free (RAM|virtual memory|GPU memory)\s+([\d.]+)\s+([\d.]+)\s+TOO LOW/gm)].map(([, what, free, need]) => ({ what, free: +free, need: +need }));
  const few = /Only ([\d.,]+) GB of RAM is free and .* needs about ([\d.]+)/.exec(out); // a launcher of your own may say it this way
  if (few) low.push({ what: 'RAM', free: +few[1].replace(',', '.'), need: +few[2] });
  if (/different model is loaded/i.test(out)) return { code: 'other' };
  return low.length ? { code: 'memory', low } : { code: err.killed ? 'slow' : 'load' };
}
async function unload() {
  const list = async () => localOnly((await run(lms, ['ps', '--json'], 20000)).out);
  for (const m of await list()) await run(lms, ['unload', m.identifier], 60000);
  return (await list()).length ? { code: 'unload' } : null;
}
// Starts the change and returns at once; the phone follows it through modelState().
export function change(action, key, why = 'from your phone') {
  if (job) return false;
  key ??= action === 'unload' ? current() ?? settings.model : settings.model;
  job = { doing: action === 'load' ? 'loading' : 'unloading', key, since: Date.now() };
  problem = null;
  (action === 'load' ? load(key) : unload()).catch(e => { console.error(action, e.message); return { code: action }; }).then(async p => {
    await look();
    idleSince = 0;
    problem = p; job = null;
    console.log(`${new Date().toLocaleTimeString()}  ${MODELS[key].name} ${action} ${why}: ${p ? 'failed (' + p.code + ')' : 'done'}`);
  });
  return true;
}
