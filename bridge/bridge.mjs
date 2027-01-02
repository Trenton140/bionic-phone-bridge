// Bionic Phone bridge: shows your Bionic chats to your paired phone, and sends messages when Bionic was opened with "Bionic for phone".
//   node bridge.mjs            listen on this PC only (testing)
//   node bridge.mjs --lan      listen on the network too
//   node bridge.mjs --unpair   forget every paired phone
// Normally the tray program starts it (tray/Tray.cs) and talks to it through its input and output.
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import dgram from 'node:dgram';
import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { sendMessage, stopChat, canSend, newChat, draftOf } from './sender.mjs';
import { look, modelState, modelList, change, idleCheck, isLoaded, byLabel, contextOf, sized, settings, setSetting, findModels, MODELS } from './model.mjs';
import * as summary from './summary.mjs';
import { setChat } from './choose.mjs';
import { transcribe, hasKey, speech, VOICES } from './voice.mjs';
import { localSpeech, isLocal, localVoice, getVoice, getMore, dropVoice, warmVoice } from './local-voice.mjs';
import { talk, warm } from './talk.mjs';
import { liveChat, questions, answer } from './live.mjs';
import { remote } from './sender.mjs';
import { catchUp, speed, live as liveSpeed, lastModel, learnFile, RANGES } from './speed.mjs';
import { findFile, listFolder, onePage, PAGE_MOST, zip, typeOf } from './files.mjs';
import * as outbox from './outbox.mjs';
import * as uploads from './uploads.mjs';
import * as labels from './labels.mjs';
import { rollBack, fork, carryOn, setShell, SHELL } from './controls.mjs';
import { machine, setMachine, normalizeRelay, DEFAULT_RELAY } from './machine.mjs';
import { createTunnel } from './tunnel.mjs';
import { mailboxV2Of, mailboxOf } from './e2ee.mjs';
import * as watchdog from './watchdog.mjs';
import { relayMove, whole } from './relaymove.mjs';
import * as carry from './carryon.mjs';
import { meaning, getMeaning, dropMeaning, keepUp, alike } from './meaning.mjs';
import { VERSION, here, dataDir, lmHome, readJson, writeJson } from './paths.mjs';
import { identity } from './cert.mjs';
import { qr, asText as qrText } from './qr.mjs';
import { bionicNow, openBionic, restartBionic, bionicVersion } from './bionic.mjs';
import { checkSetup } from './check.mjs';
import * as moved from './moved.mjs';
import * as addons from './addons.mjs';

const rawPort = process.env.BIONIC_PHONE_PORT?.trim();
if (rawPort && (!Number.isInteger(Number(rawPort)) || Number(rawPort) < 1 || Number(rawPort) > 65535)) { console.error(`BIONIC_PHONE_PORT=${JSON.stringify(rawPort)} is not a port number between 1 and 65535.`); process.exit(1); }
const PORT = Number(rawPort || 8788);
const LAN = process.argv.includes('--lan');
const TRAY = process.env.BIONIC_PHONE_TRAY === '1';

// ---- identity: a certificate made on this PC, checked by the phone ----
const { key: ownKey, cert, fingerprint } = identity();

// ---- paired phones: only a hash of each phone's token is stored ----
const phonesFile = path.join(dataDir, 'phones.json');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const backupFile = path.join(dataDir, 'backup-code.json');
if (process.argv.includes('--unpair')) { fs.rmSync(phonesFile, { force: true }); fs.rmSync(backupFile, { force: true }); console.log('All phones unpaired.'); process.exit(0); }
let phones = []; // { id, hash, name, added, seen }
if (fs.existsSync(phonesFile)) {
  phones = readJson(phonesFile, null);
  if (!Array.isArray(phones)) {
    phones = [];
    const kept = path.join(dataDir, `phones-damaged-${Date.now()}.json`);
    fs.renameSync(phonesFile, kept);
    console.log(`The list of paired phones was damaged, so your phones have to be paired again. The old file is kept as ${path.basename(kept)}.`);
  }
  phones = phones.filter(p => typeof p?.hash === 'string').map(p => ({ id: p.id ?? p.hash.slice(0, 8), name: p.name ?? 'Phone', ...p }));
}
const savePhones = () => writeJson(phonesFile, phones, 2);
const phoneList = me => phones.map(p => ({ ...(move.waiting().includes(p) ? { moves: true } : {}), id: p.id, name: p.name, added: p.added ?? null, seen: p.seen ?? null, here: p === me }));
function unpair(id) {
  const n = phones.length; phones = phones.filter(p => p.id !== id);
  if (phones.length === n) return false;
  savePhones(); tunnel?.syncPhones(); tunnelOld?.syncPhones(); move.settle();
  const dropped = outbox.dropPhone(id), hadBackup = !!backup; if (hadBackup) dropBackup(); // a removed phone must not keep a queued message or a way back in
  const extra = hadBackup ? (dropped ? `, cleared ${dropped} queued and the backup code` : ', cleared the backup code') : (dropped ? `, cleared ${dropped} queued` : '');
  console.log(`${new Date().toLocaleTimeString()}  A phone was removed` + extra);
  return true;
}

// ---- pairing: a one-time 10-character code, valid for 10 minutes ----
const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
let pairing = null;
function makeCode(length = 10) {
  const code = Array.from({ length }, () => alphabet[crypto.randomInt(alphabet.length)]).join(''), salt = crypto.randomBytes(16);
  return { code, salt, key: crypto.pbkdf2Sync(code, salt, 200000, 32, 'sha256') };
}
function newCode() { pairing = { ...makeCode(), expires: Date.now() + 600000, tries: 0 }; }
// ---- a backup code for when nobody can read this window: made in the app, works once, and stays valid until it is used. Only what is needed to check it is kept. ----
let backup = null; // { salt, key, made, tries, wait }
try { const b = JSON.parse(fs.readFileSync(backupFile, 'utf8')); backup = { salt: Buffer.from(b.salt, 'hex'), key: Buffer.from(b.key, 'hex'), made: b.made, tries: 0, wait: 0 }; } catch { /* none made */ }
function makeBackup() {
  const { code, salt, key } = makeCode(20), made = Date.now(); // longer than the other one, because it stays valid
  writeJson(backupFile, { salt: salt.toString('hex'), key: key.toString('hex'), made });
  backup = { salt, key, made, tries: 0, wait: 0 };
  return code;
}
function dropBackup() { fs.rmSync(backupFile, { force: true }); backup = null; }
// The code in the window counts first. After 5 wrong tries the backup code rests for 10 minutes.
const usable = () => pairingOpen() ? pairing : backup && Date.now() >= backup.wait ? backup : null;
const proof = (p, label, nonce) => crypto.createHmac('sha256', p.key).update(`${label}|${fingerprint}|${nonce}`).digest('hex');
const same = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const pairingOpen = () => pairing && Date.now() < pairing.expires && pairing.tries < 5;
/** Everything a phone needs in one picture: the code and where this computer is. */
function pairingInfo(fresh) {
  if (fresh || !pairingOpen()) newCode();
  const where = addresses();
  // Only another port is added: version 4.2 of the app and older would take it for a part of the last address.
  return { code: pairing.code, expires: pairing.expires, name: machine.name, addresses: where, qr: qr(`BIONICPHONE:1:${pairing.code}:${where.slice(0, 4).join(',')}${PORT === 8788 ? '' : ':' + PORT}`) };
}
function showCode() {
  const p = pairingInfo(true);
  console.log(`\n${qrText(p.qr)}\n\n  Scan this with the Bionic Phone app, or type the code there.\n  Pairing code: ${p.code.slice(0, 5)}-${p.code.slice(5)}   (works once, until ${new Date(p.expires).toLocaleTimeString()})`);
}
// Real network cards first: virtual ones (Hyper-V, VirtualBox, VPNs) are rarely the way in.
const cards = () => Object.entries(os.networkInterfaces()).flatMap(([name, l]) => l.filter(a => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map(a => ({ ...a, card: name }))).sort((a, b) => virtual(a) - virtual(b));
const virtual = a => /vEthernet|virtual|vmware|docker|wsl|hyper-v|loopback/i.test(a.card) ? 2 : /vpn|tun|tap|wireguard|nord|tailscale|zerotier/i.test(a.card) || a.netmask === '255.255.255.255' ? 1 : 0;
const addresses = () => cards().map(a => a.address);
/** Where a wake-up signal has to go: the network cards' own numbers and their networks. */
const wake = () => cards().filter(a => virtual(a) === 0 && a.mac !== '00:00:00:00:00:00').slice(0, 4).map(a => ({ mac: a.mac, to: a.address.split('.').map((x, i) => +x & +a.netmask.split('.')[i] | ~a.netmask.split('.')[i] & 255).join('.') }));

// ---- reading Bionic's chats ----
const isId = s => typeof s === 'string' && /^[\w-]{1,64}$/.test(s) && s !== '__proto__' && s !== 'constructor' && s !== 'prototype';
function projects() {
  const file = path.join(lmHome, 'apps/bionic/.internal/projects-registry.json');
  if (!fs.existsSync(file)) return []; // Bionic has no projects yet
  let reg;
  try { reg = JSON.parse(fs.readFileSync(file, 'utf8')).json.projects; if (!Array.isArray(reg)) throw 0; } catch { throw Object.assign(new Error("Bionic's list of projects can't be read"), { code: 'bionicdata' }); }
  const out = []; let good = 0;
  for (const entry of reg) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !entry[1] || typeof entry[1].path !== 'string') continue;
    const [id, p] = entry;
    let name = id === 'default-project-identifier' ? 'Workspace' : null;
    try { const j = JSON.parse(fs.readFileSync(path.join(p.path, 'project.json'), 'utf8')); name ??= j.name ?? j.json?.name; } catch {}
    const db = path.join(p.path, '.internal', 'ng-sessions.sqlite');
    good++;
    if (fs.existsSync(db)) out.push({ id, name: name ?? 'Project', folder: p.projectWorkingDirectoryPath, db });
  }
  if (reg.length && !good) throw Object.assign(new Error("Bionic's list of projects looks different"), { code: 'bionicdata' }); // a Bionic update, not an empty list
  return out;
}
function withDb(file, fn) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { db.exec('PRAGMA busy_timeout=2000'); return fn(db); }
  catch (e) { if (/no such (table|column)/.test(e.message)) throw Object.assign(e, { code: 'bionicdata' }); throw e; } // a Bionic update changed how it stores chats
  finally { db.close(); }
}
const clean = s => s.replace(/\s+/g, ' ').trim();
const partText = parts => (parts ?? []).filter(p => p.type === 'text').map(p => p.text ?? '').join('\n').trim();

const CHAIN = `WITH RECURSIVE c(id, previous_id, entry_json, n) AS (
  SELECT id, previous_id, entry_json, 0 FROM chat_entries WHERE id = ?
  UNION ALL SELECT e.id, e.previous_id, e.entry_json, n + 1 FROM chat_entries e JOIN c ON e.id = c.previous_id WHERE n < ?)
  SELECT entry_json FROM c ORDER BY n DESC`;

function firstUserText(db, head) {
  for (const r of db.prepare(CHAIN).all(head, 5000)) {
    const e = JSON.parse(r.entry_json);
    if (e.type === 'message' && !e.hidden && e.message.role === 'user') { const t = clean(withoutFiles(partText(e.message.parts))); if (t) return t.slice(0, 80); }
  }
  return 'New chat';
}
// A chat is working until its last saved entry marks the end of a turn. Old unfinished ones (after a crash) don't count.
function isWorking(db, head, updated) {
  if (Date.now() - updated > 20 * 60000) return false;
  const r = db.prepare('SELECT entry_json j FROM chat_entries WHERE id = ?').get(head);
  if (!r) return false;
  const e = JSON.parse(r.j);
  return !(e.type === 'interrupted' || (e.type === 'forkPoint' && e.forkPoint === 'assistantTurnEnd'));
}
// While Bionic compacts a chat, it keeps a child session named "Compaction". One left over from an earlier, stopped turn doesn't count.
function isCompacting(db, id, turnStart) {
  const r = db.prepare("SELECT committed_head_entry_id h, updated_timestamp t FROM sessions WHERE parent_session_id = ? AND session_name = 'Compaction' ORDER BY updated_timestamp DESC LIMIT 1").get(id);
  return !!r?.h && r.t > turnStart - 2000 && isWorking(db, r.h, r.t);
}
/** The name of the model in memory, or null. */
const loadedName = () => { const k = modelState().key; return k && isLoaded(k) ? MODELS[k]?.name ?? null : null; };
function compactingWords() {
  const s = liveSpeed(); // idle when the model runs on another computer: then only the plain words show
  if (s.state === 'reading') return 'Compacting chat: reading' + (s.progress == null ? '' : ` ${Math.floor(s.progress * 100)}%`);
  if (s.state === 'writing') return 'Compacting chat: writing the summary' + (s.tokens ? `, ${s.tokens.toLocaleString('en-US')} tokens` : '');
  return 'Compacting chat';
}
const previews = new Map(); // last words of each chat, by its newest entry
function preview(db, head) {
  if (previews.has(head)) return previews.get(head);
  let id = head, out = '';
  for (let i = 0; i < 12 && id && !out; i++) {
    const r = db.prepare('SELECT previous_id p, entry_json j FROM chat_entries WHERE id = ?').get(id);
    if (!r) break;
    const e = JSON.parse(r.j);
    if (e.type === 'message' && !e.hidden && ['user', 'assistant'].includes(e.message.role)) out = clean(withoutFiles(partText(e.message.parts)).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[#*`|>]|^\s*-+\s/gm, '')).slice(0, 140);
    id = r.p;
  }
  if (previews.size > 500) previews.clear();
  previews.set(head, out);
  return out;
}
const titles = new Map();
let asked = [];
function chats(most = 30) {
  const out = [];
  for (const p of projects()) withDb(p.db, db => {
    const rows = db.prepare(`SELECT session_id id, session_name name, suggested_session_name suggested, committed_head_entry_id head, updated_timestamp t
      FROM sessions WHERE is_transient = 0 AND committed_head_entry_id IS NOT NULL ORDER BY updated_timestamp DESC LIMIT ?`).all(most);
    for (const r of rows) {
      const l = labels.of(r.id);
      let title = l.name || r.name || moved.titleOf(r.id) || (/^<moved-chat/.test(r.suggested ?? '') ? '' : r.suggested) || titles.get(r.id);
      if (!title) { title = firstUserText(db, r.head); if (title !== 'New chat') titles.set(r.id, title); }
      out.push({ project: p.id, projectName: p.name, id: r.id, title, updated: r.t, working: isWorking(db, r.head, r.t), ask: asked.some(q => q.id === r.id), preview: preview(db, r.head), ...(l.by === 'phone' || !l.by && moved.cameFrom(r.id) === 'Phone' ? { by: 'phone' } : {}), ...(l.pin ? { pin: true } : {}), ...(l.hide >= r.t ? { hidden: true } : {}), ...(outbox.waitingIn(r.id).length ? { queued: outbox.waitingIn(r.id).length, held: outbox.waitingIn(r.id).some(m => m.problem) } : {}) });
    }
  });
  for (const h of moved.waiting()) { // came from another computer and not continued yet
    const c = h.local && out.find(c => c.id === h.local.id), last = clean(h.items.findLast(i => i.who !== 'steps')?.text ?? '').slice(0, 140);
    if (c) Object.assign(c, { from: h.from, updated: Math.max(c.updated, h.at), preview: last || c.preview });
    else if (!h.local) out.push({ project: 'moved', projectName: 'No Project', id: h.id, title: h.title, updated: h.at, working: false, ask: false, preview: last, from: h.from });
  }
  return out.sort((a, b) => b.updated - a.updated);
}
// Plain names for Bionic's tools, and which setting says what each one worked on.
const TOOLS = {
  shell_command: ['Ran a command', 'command'], run_python: ['Ran Python', 'code'], read_file_lines: ['Read a file', 'path'], read_file_chars: ['Read a file', 'path'],
  edit_file_tool: ['Edited a file', 'path'], replace_file: ['Wrote a file', 'path'], list_dir: ['Looked in a folder', 'path'], find_files: ['Looked for files', 'pattern'],
  search_file_line: ['Searched in files', 'pattern'], create_folder: ['Made a folder', 'path'], copy: ['Copied a file', 'path'], view_images: ['Looked at images', 'paths'],
  attach_file: ['Attached a file', 'path'], deliver_file_to_user: ['Gave you a file', 'target_path'], delete: ['Deleted a file', 'path'], agentic_find: ['Looked for files', 'query'], web_search: ['Searched the web', 'query'], web_extract: ['Read a web page', 'url'], open_url_in_app_browser: ['Opened a web page', 'url'],
};
const asText = v => typeof v === 'string' ? v : Array.isArray(v) ? v.map(asText).join(', ') : v == null ? '' : JSON.stringify(v);
function describe(call) {
  const p = call.parameters ?? {}, [title, key] = TOOLS[call.name] ?? [call.name.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())];
  return { title, detail: clean(asText(p[key] ?? p.path ?? p.query ?? p.url ?? p.command ?? Object.values(p).find(v => typeof v === 'string'))).slice(0, 160) };
}
// A command only counts as run when it really was. Bionic says so in the result: you refused it, its reviewer held it back, or it was cut off.
// Without a result it was stopped, maybe before anyone approved it; Bionic doesn't save which.
const RUNS = { shell_command: 'Command', run_python: 'Python' };
// Changes to files: what to say when it failed (Bionic marks those as an error and leaves the file as it was), and when it was cut off.
const CHANGES = {
  edit_file_tool: ['File not edited', 'File edit not finished'], replace_file: ['File not written', 'File not finished'], create_folder: ['Folder not made', 'Folder not finished'],
  copy: ['File not copied', 'Copy not finished'], delete: ['File not deleted', 'Delete not finished'],
};
function titleAfter(name, r) {
  const what = RUNS[name], change = CHANGES[name], result = r ? resultText(r) : null, cut = /^Tool execution interrupted or canceled/.test(result ?? '');
  if (change) return !r || cut ? change[1] : r.details?.isError ? change[0] : null;
  if (!what) return null;
  if (result == null) return what + ' not finished';
  return /^(?:[\w ]{1,30} was not run because|Command auto reviewer has found a potential problem)/.test(result) ? what + ' not run' : cut ? what + ' stopped' : null;
}
const resultText = r => (r.result ?? []).map(x => x.type === 'text' ? x.text : `[${x.type}]`).join('\n');

function openSession(projectId, sessionId, fn) {
  const p = projects().find(x => x.id === projectId);
  if (!p) return null;
  return withDb(p.db, db => {
    const s = db.prepare('SELECT committed_head_entry_id head, session_json j, updated_timestamp t FROM sessions WHERE session_id = ?').get(sessionId);
    return s ? fn(db, s) : null;
  });
}
// ---- what was said on another computer ----
function movedView(h) {
  const how = !h.waiting ? h.how : moved.plan(h, h.local ? roomIn(h.local.project, h.local.id) : roomLeft());
  const short = how === 'summary' ? ". Too long to fit here, so the model gets a summary of the older part and the latest messages. It can look up the rest." : how === 'latest' ? ". Too long to fit here, so the model gets the latest messages. It can look up the rest." : '';
  const out = [{ key: h.id + '.' + how, who: 'note', text: (h.items.length ? `From ${h.from}` : `Files came from ${h.from}`) + short }];
  h.items.forEach((i, n) => {
    const key = h.id + '.' + n;
    if (i.who !== 'steps') return out.push({ key, who: i.who, text: i.text.slice(0, 20000), at: i.at });
    out.push({ key, who: 'work', at: i.at, label: `Steps on ${h.from}`, steps: [{ kind: 'think', text: i.text.slice(0, 12000) }] });
  });
  return out;
}
// Everything said in a chat, on every computer it has been on, for taking it to another one.
function everything(db, s) {
  const out = [];
  let steps = null;
  const chain = (s.head ? db.prepare(CHAIN).all(s.head, 5000) : []).map(r => JSON.parse(r.entry_json));
  const results = new Map(chain.flatMap(e => e.type === 'message' ? e.message.parts : []).filter(x => x.type === 'toolCallResult').map(x => [x.uniqueToolCallId, x]));
  const done = () => { if (steps) out.push({ who: 'steps', text: steps.list.join('\n').slice(0, 20000), at: steps.at }); steps = null; };
  for (const e of chain) {
    if (e.type !== 'message' || e.hidden) continue;
    const { role, parts } = e.message, at = e.createdTimestamp ?? null;
    if (role === 'user') {
      done();
      const raw = partText(parts), text = withoutFiles(raw), photos = parts.filter(x => x.type === 'image').length;
      for (const m of raw.matchAll(moved.BLOCK)) out.push(...moved.handoff(m[1])?.items ?? []);
      if (text || photos) out.push({ who: 'you', text: [photos ? `(${photos} photo${photos > 1 ? 's' : ''}, not copied)` : '', text].filter(Boolean).join('\n').slice(0, 200000), at });
      continue;
    }
    for (const x of parts) {
      if (x.type === 'toolCallRequest') { const d = describe(x); d.title = titleAfter(x.name, results.get(x.uniqueToolCallId)) ?? d.title; (steps ??= { at, list: [] }).list.push(d.title + (d.detail ? ': ' + d.detail : '')); }
      else if (x.type === 'text' && role === 'assistant' && x.text?.trim()) { done(); out.push({ who: 'qwen', text: x.text.trim().slice(0, 200000), at }); }
    }
  }
  done();
  return out;
}
const itemsOf = (project, id) => openSession(project, id, everything) ?? [];
// ---- does a moved chat fit? Counted in tokens, from what LM Studio and Bionic report themselves ----
const usedIn = (project, id) => openSession(project, id, (db, s) => JSON.parse(s.j).contextEstimation?.total ?? null);
let start = { at: 0, used: 8000 }; // what an empty chat already takes: Bionic's own instructions and tools
function emptyUse() {
  if (Date.now() - start.at < 10 * 60000) return start.used;
  const all = projects().flatMap(p => withDb(p.db, db => db.prepare("SELECT json_extract(session_json, '$.contextEstimation.total') n FROM sessions WHERE is_transient = 0 AND committed_head_entry_id IS NOT NULL ORDER BY updated_timestamp DESC LIMIT 60").all().map(r => r.n))).filter(n => n > 1000);
  return (start = { at: Date.now(), used: all.length ? Math.min(...all) : 8000 }).used;
}
// A quarter of the context stays free for answers and work.
const roomLeft = used => { const c = contextOf(modelState().key); return Math.max(0, Math.round(c - (used ?? emptyUse()) - Math.max(6000, c * 0.25))); };
const roomIn = (project, id) => roomLeft(usedIn(project, id));
let rooms = { at: 0, list: {} }; // for each conversation that is also on this computer
function threadRooms() {
  if (Date.now() - rooms.at > 20000) rooms = { at: Date.now(), list: Object.fromEntries(moved.localThreads().filter(t => openSession(t.project, t.id, () => true)).map(t => [t.thread, roomIn(t.project, t.id)])) };
  return rooms.list;
}
const goingTo = new Map(); // chat id -> name of the computer the phone is about to take it to
const leaving = (project, id) => openSession(project, id, (db, x) => ({ version: `${x.head}.${x.t}`, working: !!x.head && isWorking(db, x.head, x.t), items: everything(db, x) }));

const folderOf = project => projects().find(p => p.id === project)?.folder;
// A chat Bionic just made isn't always saved yet. New chats belong to "No Project".
const homeOf = id => projects().find(p => withDb(p.db, db => db.prepare('SELECT 1 FROM sessions WHERE session_id = ?').get(id)));
const newHome = id => homeOf(id) ?? projects().find(p => p.name === 'No Project');

// What the phone already has of a chat, so that only the changed end is sent again.
const sentBefore = new Map();
const mark = i => crypto.createHash('sha1').update(JSON.stringify(i)).digest('base64').slice(0, 12);
const PART = 60;
function onlyNew(id, since, askedStart, d) {
  let start = Number.isInteger(askedStart) && askedStart >= 0 && askedStart < d.items.length ? askedStart : Math.max(0, d.items.length - PART);
  if (start > 0 && d.items.length - start > 600) start = d.items.length - 600;
  const items = d.items.slice(start), marks = items.map(mark), before = sentBefore.get(`${id}|${since}|${start}`);
  let from = 0;
  if (before && start === askedStart) while (from < before.length && from < marks.length && before[from] === marks[from]) from++;
  sentBefore.set(`${id}|${d.version}|${start}`, marks);
  if (sentBefore.size > 80) sentBefore.delete(sentBefore.keys().next().value);
  return { ...d, start, from, items: items.slice(from) };
}
const queueMark = id => { const q = outbox.view(id); return q.length ? '.' + mark(q) : ''; };
function chat(projectId, sessionId, since) {
  if (projectId === 'moved') {
    const h = moved.handoff(sessionId);
    if (!h?.waiting) return h?.local ? { goneTo: h.local } : null;
    return since === h.id ? { same: true, working: false } : { version: h.id, working: false, items: movedView(h), used: null };
  }
  const arrived = moved.waitingFor(sessionId);
  return openSession(projectId, sessionId, (db, s) => {
    const version = `${s.head}.${s.t}.${arrived?.id ?? ''}${queueMark(sessionId)}`;
    const working = !!s.head && isWorking(db, s.head, s.t);
    if (since === version) return { same: true, working };
    const items = [], names = new Map(), calls = new Map(), shown = new Map(); // shown: pictures the model put in its answer, by Bionic's name for them
    const withPictures = t => t.replace(/!\[([^\]]*)\]\(bionic-attached:\/\/([\w.-]+)[^)]*\)/g, (all, alt, name) => shown.has(name) ? `![${alt}](${shown.get(name).replace(/[()]/g, c => '%' + c.charCodeAt(0).toString(16))})` : alt);
    let n = 0;
    const made = new Map(); // one entry can hold several groups of steps, and each needs its own key
    const work = at => { let w = items.at(-1); if (w?.who !== 'work') { const again = made.get(n) ?? 0; made.set(n, again + 1); items.push(w = { key: 'w' + n + (again ? '.' + again : ''), who: 'work', at, steps: [] }); } return w; };
    for (const r of s.head ? db.prepare(CHAIN).all(s.head, 3000) : []) {
      const e = JSON.parse(r.entry_json);
      n++;
      if (e.hidden) continue;
      if (e.type === 'interrupted') { for (const c of calls.values()) if (!c.done) { c.stopped = true; c.title = titleAfter(names.get(c), null) ?? c.title; } }
      if (e.type === 'interrupted') items.push({ key: 'n' + n, who: 'note', text: 'Stopped' });
      if (e.type === 'redirect') { // Bionic saves a finished copy of a message with photos
        const m = items.findLast(i => i.entry === e.from && (i.photos || i.sent)); // "entry" stays the first one: Bionic knows the message by it
        if (m) { m.copy = e.id; if (m.sent) { const t = JSON.parse(db.prepare('SELECT entry_json j FROM chat_entries WHERE id = ?').get(e.to)?.j ?? 'null'), f = sentFiles(partText(t?.message?.parts)); if (f.length) m.sent = f; } }
      }
      if (e.type === 'error') items.push({ key: 'n' + n, who: 'note', text: 'The model stopped: ' + clean(String(e.message ?? 'unknown problem')).slice(0, 300) });
      if (e.type === 'subSessionReference' && e.source?.ngModule === 'lmstudio/context-compaction-v1') items.push({ key: 'n' + n, who: 'note', text: 'Chat compacted to free up context' });
      if (e.type === 'turnSummary') {
        const files = (e.files ?? []).map(f => ({ path: f.filePath, added: f.details?.added ?? null, removed: f.details?.removed ?? null }));
        items.push({ key: 's' + n, who: 'end', ms: Math.round(e.durationMs ?? 0), entry: e.id, files });
      }
      if (e.type !== 'message') continue;
      const { role, parts } = e.message, at = e.createdTimestamp ?? null;
      if (role === 'user') {
        const raw = partText(parts), text = withoutFiles(raw), photos = parts.filter(x => x.type === 'image').length, given = [...sentFiles(raw), ...parts.filter(x => x.type === 'fileAttachment').map(x => ({ name: String(x.fileName ?? 'file') }))];
        for (const m of raw.matchAll(moved.BLOCK)) { const h = moved.handoff(m[1]); items.push(...h ? movedView(h) : [{ key: 'v' + n, who: 'note', text: 'Continued from another computer' }], { key: 'h' + n, who: 'note', text: `Continued on ${machine.name}` }); }
        if (text || photos || given.length) items.push({ key: 'm' + n, who: 'you', text: text.slice(0, 20000), at, entry: e.id, ...(photos ? { photos } : {}), ...(given.length ? { sent: given } : {}), ...(/<moved-chat /.test(raw) || text.length > 20000 ? { fixed: true } : {}) });
        continue;
      }
      for (const [part, x] of parts.entries()) {
        if (x.type === 'reasoning' && x.text?.trim()) { const t = x.text.trim(); work(at).steps.push({ kind: 'think', text: t.slice(0, 200), ...(t.length > 200 ? { entry: e.id, part } : {}) }); }
        else if (x.type === 'toolCallRequest') { const step = { kind: 'tool', id: x.uniqueToolCallId, ...describe(x), done: false, ...(x.name === 'attach_file' && typeof x.parameters?.path === 'string' ? { file: x.parameters.path } : {}) }; calls.set(x.uniqueToolCallId, step); names.set(step, x.name); work(at).steps.push(step); }
        else if (x.type === 'toolCallResult') { const step = calls.get(x.uniqueToolCallId); if (step) { step.done = true; step.title = titleAfter(names.get(step), x) ?? step.title; } const a = /bionic-attached:\/\/([\w.-]+)/.exec(resultText(x)); if (a && step?.file) shown.set(a[1], step.file); }
        else if (x.type === 'text' && role === 'assistant' && x.text?.trim()) {
          const last = items.at(-1);
          if (last?.who === 'qwen' && last.n === n) last.text += '\n' + x.text.trim();
          else items.push({ key: 'm' + n, n, who: 'qwen', text: withPictures(x.text.trim()).slice(0, 60000), at, entry: e.id });
        }
      }
    }
    if (arrived) items.push(...movedView(arrived));
    return { version, working, items, queue: outbox.view(sessionId), shell: { off: 'Off', manualReview: 'Ask every time', autoReview: 'Auto Review', allowAll: 'Allow all' }[JSON.parse(s.j).sessionConfig?.shellMode] ?? '', used: JSON.parse(s.j).contextEstimation?.total ?? null };
  });
}
// Photos: Bionic keeps a copy in its scratchpad folder and notes the path next to the picture.
const FILES = /<user-attachment>[\s\S]*?<\/user-attachment>/g;
const sentFiles = t => (t.match(FILES) ?? []).map(b => { const p = /<path>([^<]+)<\/path>/.exec(b)?.[1] ?? ''; return { path: p, name: /<(?:name|filename)>([^<]+)</.exec(b)?.[1] ?? path.basename(p) }; }).filter(f => f.path && !PICTURES[path.extname(f.path).toLowerCase()]);
const withoutFiles = t => t.replace(moved.BLOCK, '').replace(FILES, '').trim();
const scratch = path.join(lmHome, 'scratchpads') + path.sep, scratchLower = scratch.toLowerCase(), PICTURES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const inScratch = p => { const r = path.resolve(p); return (process.platform === 'win32' ? r.toLowerCase().startsWith(scratchLower) : r.startsWith(scratch)); };
function photoPaths(e) {
  if (e.type !== 'message' || e.message.role !== 'user' || !e.message.parts.some(p => p.type === 'image')) return [];
  return (partText(e.message.parts).match(FILES) ?? []).map(b => path.resolve(/<path>([^<]+)<\/path>/.exec(b)?.[1] ?? '')).filter(f => inScratch(f) && PICTURES[path.extname(f).toLowerCase()]);
}
const oneEntry = (projectId, sessionId, entry) => openSession(projectId, sessionId, (db, s) => {
  if (!s.head) return null;
  for (const r of db.prepare(CHAIN).all(s.head, 3000)) {
    if (!r.entry_json.includes(entry)) continue;
    const e = JSON.parse(r.entry_json);
    if (e?.id === entry) return e.type === 'redirect' ? JSON.parse(db.prepare('SELECT entry_json j FROM chat_entries WHERE id = ?').get(e.to)?.j ?? 'null') : e;
  }
  return null;
});
function changes(projectId, sessionId, entry, n) {
  const f = oneEntry(projectId, sessionId, entry)?.files?.[n];
  if (!f) return null;
  const lines = side => (side?.text ?? '').split('\n').slice(0, 400);
  return { path: f.filePath, parts: (f.details?.changes ?? []).slice(0, 60).map(c => ({ line: (c.to?.lineOffset ?? c.from?.lineOffset ?? 0) + 1, from: lines(c.from), to: lines(c.to) })) };
}
// Files the model changed in this chat (or in one turn of it) that are still on the PC.
function madeFiles(projectId, sessionId, entry) {
  const root = projects().find(p => p.id === projectId)?.folder;
  return root ? openSession(projectId, sessionId, (db, s) => {
    const found = new Map();
    if (!entry) for (const rel of moved.movedPaths(sessionId)) { const x = findFile(root, rel); if (x) found.set(x.rel, x); }
    for (const r of s.head ? db.prepare(CHAIN).all(s.head, 3000) : []) {
      if (!r.entry_json.includes('"turnSummary"')) continue;
      const e = JSON.parse(r.entry_json);
      if (e.type !== 'turnSummary' || (entry && e.id !== entry)) continue;
      for (const f of e.files ?? []) { const x = findFile(root, f.filePath); if (x) found.set(x.rel, x); }
    }
    return [...found.values()];
  }) : null;
}
const chatFile = (projectId, sessionId, asked) => {
  let root = projects().find(p => p.id === projectId)?.folder;
  if (!root || !openSession(projectId, sessionId, () => true)) return null;
  let f = findFile(root, asked);
  if (!f && path.isAbsolute(asked ?? '')) { // files you sent, and files the model attached to its answer, may be elsewhere. Only those exact files.
    const want = path.resolve(asked).toLowerCase();
    const kind = openSession(projectId, sessionId, (db, s) => {
      const requested = new Set(), approved = new Set(); let scratch = false;
      for (const r of db.prepare(CHAIN).all(s.head, 3000)) {
        if (!/user-attachment|attach_file|bionic-attached|"type":"redirect"/.test(r.entry_json)) continue;
        const rawE = JSON.parse(r.entry_json);
        const e = rawE.type === 'redirect' ? JSON.parse(db.prepare('SELECT entry_json j FROM chat_entries WHERE id = ?').get(rawE.to)?.j ?? 'null') : rawE;
        if (e?.type !== 'message') continue;
        for (const x of e.message.parts ?? []) {
          if (x.type === 'toolCallRequest' && x.name === 'attach_file' && typeof x.parameters?.path === 'string' && path.isAbsolute(x.parameters.path) && path.resolve(x.parameters.path).toLowerCase() === want) requested.add(x.uniqueToolCallId);
          else if (x.type === 'toolCallResult' && requested.has(x.uniqueToolCallId) && /bionic-attached:\/\//.test(resultText(x))) approved.add(x.uniqueToolCallId);
          else if (e.message.role === 'user' && x.type === 'text' && sentFiles(x.text ?? '').some(a => inScratch(a.path) && path.resolve(a.path).toLowerCase() === want)) scratch = true;
        }
      }
      return approved.size > 0 ? 'attached' : scratch ? 'scratch' : false;
    });
    // A file you sent yourself is served from where it sits. A file the model attached is served only if it is inside this chat's work folder, so a phone can't pull a file from elsewhere on the PC.
    if (kind === 'scratch') { root = path.dirname(path.resolve(asked)); f = findFile(root, path.basename(asked)); }
    else if (kind === 'attached') {
      try {
        const base = fs.realpathSync.native(root), full = fs.realpathSync.native(path.resolve(asked));
        if (full.toLowerCase() === base.toLowerCase() || full.toLowerCase().startsWith(base.toLowerCase() + path.sep)) f = findFile(path.dirname(full), path.basename(full));
      } catch { /* gone */ }
    }
  }
  return f && { root, ...f };
};
// Always sent as a download, so a page the model wrote can never run as part of this app.
function sendFile(res, name, type, body, size, extra = {}, code = 200) {
  res.writeHead(code, { ...extra, ...headers, 'content-security-policy': "default-src 'none'; sandbox", 'content-type': type, 'content-length': size, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))}` });
  if (res.req.method === 'HEAD') return res.end();
  if (Buffer.isBuffer(body)) return res.end(body);
  body.on('error', () => res.destroy()); res.on('close', () => body.destroy()); body.pipe(res);
}
// Finds chats that mention something, using the lowercase copy Bionic keeps for its own search.
function search(words) {
  const found = [], like = '%' + words.toLowerCase().replace(/[\\%_]/g, '\\$&') + '%';
  for (const p of projects()) withDb(p.db, db => {
    const q = db.prepare(`WITH RECURSIVE c(id, previous_id, rid, n) AS (
      SELECT id, previous_id, rowid, 0 FROM chat_entries WHERE id = ? UNION ALL SELECT e.id, e.previous_id, e.rowid, n + 1 FROM chat_entries e JOIN c ON e.id = c.previous_id WHERE n < 3000)
      SELECT t.text FROM c JOIN chat_entry_search_text t ON t.entry_rowid = c.rid WHERE t.text LIKE ? ESCAPE '\\' ORDER BY n LIMIT 1`);
    for (const r of db.prepare('SELECT session_id id, committed_head_entry_id head FROM sessions WHERE is_transient = 0 AND committed_head_entry_id IS NOT NULL ORDER BY updated_timestamp DESC LIMIT 60').all()) {
      const hit = q.get(r.head, like)?.text;
      if (hit) { const at = Math.max(0, hit.indexOf(words.toLowerCase()) - 40); found.push({ id: r.id, text: (at ? '…' : '') + clean(hit.slice(at, at + 150)) }); }
    }
  });
  return found;
}
// Finds chats that are about something, also when they say it in other words.
const allChats = () => projects().map(p => ({ project: p.id, db: p.db, chats: withDb(p.db, db => db.prepare(`SELECT session_id id, session_name name, suggested_session_name suggested, committed_head_entry_id head, updated_timestamp t FROM sessions
  WHERE is_transient = 0 AND committed_head_entry_id IS NOT NULL`).all().map(r => ({ id: r.id, head: r.head, updated: r.t, title: nameOf(r), working: isWorking(db, r.head, r.t) }))) }));
const nameOf = r => labels.of(r.id).name || r.name || moved.titleOf(r.id) || (/^<moved-chat/.test(r.suggested ?? '') ? '' : r.suggested) || '';
setInterval(() => { try { keepUp(allChats, [moved.BLOCK, FILES], liveSpeed().state === 'idle', plugged); } catch { /* Bionic is writing, or was just updated: the next time */ } }, 4000).unref();
/** Reading chats can wait until a laptop is plugged in. Only asked when there is something to read, so that the graphics card can sleep. */
async function plugged() {
  if (Date.now() - batteryAt > 30000) { pollGpu(); for (let i = 0; i < 24 && Date.now() - batteryAt > 30000; i++) await new Promise(ok => setTimeout(ok, 250)); }
  return !(battery && !battery.plugged);
}
async function similar(q) {
  const list = await alike(q), all = projects(), out = [];
  for (const h of list) { const p = all.find(x => x.id === h.project); if (!p) continue;
    const r = withDb(p.db, db => { const r = db.prepare('SELECT session_id id, session_name name, suggested_session_name suggested, committed_head_entry_id head, updated_timestamp t FROM sessions WHERE session_id = ? AND is_transient = 0 AND committed_head_entry_id IS NOT NULL').get(h.id); return r && { title: nameOf(r) || firstUserText(db, r.head), updated: r.t, preview: preview(db, r.head), ...(labels.of(r.id).by === 'phone' ? { by: 'phone' } : {}) }; });
    if (r) out.push({ id: h.id, project: p.id, projectName: p.name, ...r, text: clean(h.text), ...(h.picture ? { picture: h.picture } : {}) }); }
  return out;
}
const thought = (projectId, sessionId, entry, part) => { const x = oneEntry(projectId, sessionId, entry)?.message?.parts?.[part]; return x?.type === 'reasoning' ? { text: x.text.trim().slice(0, 60000) } : null; };
// One tool step in full, only fetched when it is opened.
function step(projectId, sessionId, callId) {
  return openSession(projectId, sessionId, (db, s) => {
    let input = null, output = null;
    const cut = v => v.length > 30000 ? v.slice(0, 30000) + `\n\n(${v.length - 30000} more characters are on your PC)` : v;
    for (const r of s.head ? db.prepare(CHAIN).all(s.head, 3000) : []) {
      if (!r.entry_json.includes(callId)) continue;
      const e = JSON.parse(r.entry_json);
      for (const x of e.type === 'message' ? e.message.parts : []) {
        if (x.uniqueToolCallId !== callId) continue;
        if (x.type === 'toolCallRequest') input = Object.entries(x.parameters ?? {}).map(([k, v]) => ({ name: k.replace(/_/g, ' '), value: cut(typeof v === 'string' ? v : JSON.stringify(v, null, 2)) }));
        if (x.type === 'toolCallResult') output = cut(resultText(x));
      }
    }
    return input ? { input, output } : null;
  });
}

// ---- what the model is doing, from LM Studio's log and nvidia-smi ----
const logDirs = ['server-logs', 'apps/bionic/server-logs'].map(d => path.join(lmHome, d));
function newestLog() {
  const files = [];
  for (const dir of logDirs) {
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : [])
      if (f.endsWith('.log')) { const full = path.join(dir, f); try { files.push([fs.statSync(full).mtimeMs, full]); } catch { /* rotated */ } }
  }
  return files.sort((a, b) => b[0] - a[0])[0]?.[1];
}
let logAt = 0, logFile;
function newestLogNow() { if (Date.now() - logAt > 10000 || !logFile || !fs.existsSync(logFile)) { logAt = Date.now(); logFile = newestLog(); } return logFile; }
// The fastest GPU fan, with the share of its highest speed. null when the driver lists no fans, as on many laptops.
function fanSpeed(v) {
  const all = [];
  for (let i = 0; i + 2 < v.length; i += 3) {
    const [rpm, max, driver] = v.slice(i, i + 3);
    if (!(rpm >= 0 && rpm < 20000)) continue;
    const top = max > 0 && max < 20000 ? max : null, share = top ? rpm / top * 100 : driver > 0 ? driver : null; // no share when no maximum is known
    all.push({ rpm, max: top, percent: share == null ? null : Math.min(100, Math.round(share)) });
  }
  return all.length ? { ...all.reduce((a, b) => b.rpm > a.rpm ? b : a), all: all.map(f => f.rpm) } : null;
}
// A Dell laptop's fans can only be read with administrator rights, so a small helper there writes them to a file: "unix seconds,CPU RPM,GPU RPM".
const fanFile = process.env.BIONIC_PHONE_FANS || path.join(process.env.ProgramData || 'C:\\ProgramData', 'BionicPhoneFan', 'fan.txt');
function fanFromFile() {
  try {
    if (fs.statSync(fanFile).size > 100) return null;
    const m = /^(\d{1,12}),(\d{1,5}),(\d{1,5})\s*$/.exec(fs.readFileSync(fanFile, 'utf8').replace(/^\ufeff/, ''));
    if (!m || Math.abs(Date.now() / 1000 - m[1]) > 30 || +m[2] >= 20000 || +m[3] >= 20000) return null;
    return { cpu: +m[2], gpu: +m[3] };
  } catch { return null; } // no helper on this computer
}
let gpu = null, temps = null, cpuFan = null, battery = null, batteryAt = 0; // battery stays null on a computer without one
let polling = 0;
function pollGpu() {
  if (polling) return;
  polling = 2;
  // nvidia-smi has no memory temperature on these cards, so GpuTemps.exe asks NVIDIA's driver for it.
  execFile(path.join(here, 'GpuTemps.exe'), [], { windowsHide: true, timeout: 5000 }, (err, out) => {
    polling--;
    const [hot, memory, percent, plugged, charging, ...fans] = err ? [] : out.trim().split('\n').pop().split(',').map(Number);
    batteryAt = Date.now(); battery = percent >= 0 && percent <= 100 ? { percent, plugged: !!plugged, charging: !!charging } : null;
    const real = v => v > 0 && v < 150 ? Math.round(v) : null; // a card without that sensor gives 0 or 255
    let fan = fanSpeed(fans);
    const own = fan ? null : fanFromFile();
    if (own) fan = fanSpeed([own.gpu, 0, 0]);
    cpuFan = own?.cpu ?? null;
    temps = { hotSpot: real(hot), memTemp: real(memory), fan };
  });
  execFile('nvidia-smi', ['--query-gpu=power.draw,power.limit,memory.used,memory.total,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 5000 }, (err, out) => {
    polling--;
    if (!err) {
      const [watts, limit, used, total, use, temp] = out.trim().split('\n')[0].split(',').map(s => { const n = Number(s); return Number.isFinite(n) ? n : NaN; }); /* with several cards, the first one */
      gpu = { watts: watts >= 0 ? Math.round(watts) : null, limit: limit > 0 ? Math.round(limit) : machine.gpuWatts ?? null, usedGB: Number.isFinite(used) ? +(used / 1024).toFixed(1) : null, totalGB: Number.isFinite(total) ? Math.round(total / 1024) : null, use: Number.isFinite(use) ? use : null, temp: Number.isFinite(temp) ? Math.round(temp) : null };
    }
  });
}
const SCRIPTS = ['text.js', 'net.js', 'speed.js', 'more.js', 'talk.js', 'extras.js', 'app.js'];
const uiVersion = () => ['page.html', ...SCRIPTS].map(f => fs.statSync(path.join(here, 'ui', f)).mtimeMs).join();
let sendReady = false;
let bionic = { state: null, at: 0 }; // 'ready', 'closed', or 'plain' when it is open but not in phone mode
const checkSend = async () => {
  sendReady = await canSend();
  if (sendReady) bionic = { state: 'ready', at: Date.now() };
  else if (Date.now() - bionic.at > (Date.now() - lastAsk < 60000 ? 15000 : 5 * 60000) || bionic.state === 'ready') { bionic.at = Date.now(); const p = await bionicNow(); bionic.state = !p ? 'closed' : p.phone && Date.now() - startedAt < 60000 ? 'starting' : 'plain'; }
};
let startedAt = 0; // when Bionic was last opened from here
let lastAsk = 0;
const timers = [];
const trackTimer = t => { t.unref?.(); timers.push(t); return t; };
const stopTimers = () => { for (const t of timers) clearInterval(t); timers.length = 0; };
process.on('uncaughtException', e => console.error(new Date().toISOString(), 'uncaught', e?.stack || e?.message || e));
process.on('unhandledRejection', e => console.error(new Date().toISOString(), 'unhandled', e?.stack || e?.message || e));
process.once('SIGINT', () => { tunnel?.close(); tunnelOld?.close(); stopTimers(); server.close(); process.exit(0); });
process.once('SIGTERM', () => { tunnel?.close(); tunnelOld?.close(); stopTimers(); server.close(); process.exit(0); });
trackTimer(setInterval(() => { if (Date.now() - lastAsk < 15000) pollGpu(); }, 4000));
trackTimer(setInterval(() => { if (Date.now() - lastAsk < 15000) { checkSend(); look(); } }, 5000));
// Runs whether or not the phone is connected. Anything still going on in a chat counts as use.
const watchIdle = async () => { try { await idleCheck(status(false).busy || chats().some(c => c.working) || (await questions()).length > 0); } catch (e) { console.error('idle check', e.message); } };
trackTimer(setInterval(watchIdle, Math.min(60000, (Number(process.env.BIONIC_PHONE_IDLE_MIN) || 30) * 10000)));
trackTimer(setInterval(async () => { if (Date.now() - lastAsk < 15000) asked = await questions(); }, 2000));
// Also without the phone: a chat that was cut off because it was full gets one message to carry on. Only with "carryOn": true in settings.json, because it writes by itself.
const watchFull = async () => {
  if (settings.carryOn !== true || sendingCount > 0) return;
  try {
    const lately = projects().flatMap(p => withDb(p.db, db => db.prepare('SELECT session_id id, committed_head_entry_id head FROM sessions WHERE is_transient = 0 AND parent_session_id IS NULL AND committed_head_entry_id IS NOT NULL AND updated_timestamp > ?').all(Date.now() - 600000)).map(r => ({ ...r, project: p.id, db: p.db })));
    if (lately.length) await carry.check({ chats: lately, open: withDb, limits: Object.keys(MODELS).map(contextOf), asking: async id => (await questions()).some(q => q.id === id), waiting: outbox.goesOut,
      send: (project, id, text, still) => sendMessage(project, id, text, [], s => { const m = byLabel(s.model.split('\n')[0].trim(), s.title); return still() && (!m || isLoaded(m)); }) });
  } catch (e) { console.error('carry on', e.message); }
};
trackTimer(setInterval(watchFull, 30000));
function status(asking = true) {
  if (asking && Date.now() - lastAsk > 15000) { pollGpu(); checkSend(); look(); }
  if (asking) lastAsk = Date.now();
  const model = modelState();
  let busy = false, context = contextOf(model.key);
  const file = newestLogNow();
  if (file) {
    try {
      const size = fs.statSync(file).size, len = Math.min(size, 200000), buf = Buffer.alloc(len);
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
      for (const l of buf.toString('utf8').split('\n')) {
        let m;
        if (/launch_slot_: .*processing task/.test(l)) busy = true;
        else if (/release: id .*stop processing/.test(l) || /Unloading model/.test(l)) busy = false;
        else if ((m = /n_ctx_slot = (\d+)/.exec(l))) context = +m[1];
      }
    } catch { /* log rotated */ }
  }
  return { pc: { name: machine.name, backup: backup?.made ?? 0, answers: machine.answers === true, moves: true, awake: machine.keepAwake, context: contextOf(model.key), room: roomLeft(), threads: threadRooms() }, busy, context, sized: sized(model.key), ram: { usedGB: +((os.totalmem() - os.freemem()) / 2 ** 30).toFixed(1), totalGB: Math.round(os.totalmem() / 2 ** 30) }, gpu: gpu && { ...gpu, ...temps }, cpuFan, battery, model, voice: { key: hasKey(), on: settings.geminiVoice, voices: VOICES, local: localVoice() }, speed: { ...liveSpeed(loadedName() ?? undefined), model: loadedName() ?? lastModel() }, canSend: sendReady, bionic: bionic.state, version: VERSION, ui: uiVersion() };
}

// ---- live view of one chat: the answer as it is written, sent only when something changes ----
function follow(req, res, project, id) {
  res.writeHead(200, { ...headers, 'content-type': 'text/event-stream; charset=utf-8' });
  const tell = d => res.write(`data: ${JSON.stringify(d)}\n\n`);
  let open = true, compacting = false, last = '', text = '', version = '', beat = Date.now(), n = 0;
  res.on('close', () => { open = false; });
  (async () => {
    while (open) {
      if (!whoIs(req)) { open = false; res.end(); break; } // a removed phone's stream stops at once
      const s = await liveChat(id), out = {};
      if (n++ % 3 === 0) { const v = openSession(project, id, (db, x) => { compacting = isCompacting(db, id, x.t); return `${x.head}.${x.t}.${moved.waitingFor(id)?.id ?? ''}${queueMark(id)}`; }) ?? ''; if (v !== version) out.version = version = v; }
      if (s?.working && compacting && !s.ask) { if (n % 8 === 0) catchUp(logDirs); s.doing = compactingWords(); }
      const rest = JSON.stringify(s && { working: s.working, doing: s.doing, ask: s.ask, model: s.model, level: s.level, shell: s.shell, stopped: s.stopped, draft: s.draft });
      if (rest !== last) { last = rest; out.live = s ? JSON.parse(rest) : null; }
      const now = s?.text ?? '';
      if (now !== text) { if (text && now.startsWith(text)) out.add = now.slice(text.length); else out.text = now; text = now; }
      if (Object.keys(out).length) { tell(out); beat = Date.now(); } else if (Date.now() - beat > 8000) { tell({ beat: 1 }); beat = Date.now(); } // so the phone notices a dead connection
      while (open && res.writableNeedDrain) await new Promise(r => setTimeout(r, 100)); // a slow phone gets fewer, bigger updates
      lastAsk = Date.now();
      await new Promise(r => setTimeout(r, s?.working ? 120 : 400));
    }
  })().catch(e => { console.error('live view', e.message); if (!res.writableEnded) res.end(); });
}

// ---- web server ----
const page = path.join(here, 'ui', 'page.html');
const headers = {
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' blob: data:; base-uri 'none'; form-action 'none'",
};
const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  let b = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const small = res.gzip && b.length > 700 && /^(text|application\/json)/.test(type);
  if (small) b = zlib.gzipSync(b, { level: 5 });
  res.writeHead(code, { ...headers, 'content-type': type, 'content-length': b.length, ...(res.keep ? { 'cache-control': res.keep } : {}), ...(small ? { 'content-encoding': 'gzip' } : {}) });
  res.end(b);
};
const readBody = (req, most = 40000, timeoutMs = 30000) => new Promise((ok, no) => {
  let b = '', done = false;
  const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
  const timer = setTimeout(() => { finish(no, new Error('timeout')); req.destroy(); }, timeoutMs);
  timer.unref?.();
  req.setEncoding('utf8');
  req.on('data', d => { b += d; if (b.length > most) { finish(no, new Error('too big')); req.destroy(); } });
  req.on('end', () => { let v = null; try { v = JSON.parse(b); } catch { /* not JSON */ } v && typeof v === 'object' ? finish(ok, v) : finish(no, Object.assign(new Error('not a request'), { code: 'bad' })); });
  req.on('error', e => finish(no, e));
  req.on('aborted', () => finish(no, new Error('cut off')));
});
const whoIs = req => {
  const token = /(?:^|;\s*)bp=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  if (!token) return null;
  const h = sha(token);
  return phones.find(p => same(p.hash, h)) ?? null;
};

let lastSend = 0, lastPhone = 0, bionicData = false, sendingCount = 0; // bionicData: Bionic's files don't look the way this bridge knows them
// Sends one message, from the phone's message box or from the waiting list.
async function sendNow({ project, id, text, photos = [], files = [], model, level, shell, inProject, viaTunnel }) {
  const no = (error, more = {}) => ({ code: 409, body: { error, ...more } });
  await look();
  const h = project === 'moved' ? moved.handoff(id) : moved.waitingFor(id);
  if (project === 'moved' && !h?.waiting) return no('notlisted');
  const isNew = id === 'new' || project === 'moved';
  if (isNew && !modelState().canAnswer) return no('unloaded'); // otherwise LM Studio would load it without the memory check
  // From away, without the remote-approval switch, don't feed a chat that is already set to auto-approve: that would run commands with no approval.
  const enforce = viaTunnel && !mayApprove(viaTunnel); // away with approvals off: the deliver gate refuses a chat whose mode approves on its own, or one we can't read, once it is open (new chats included: their real mode is read after creation)
  if (Date.now() - lastSend < 1500) await new Promise(r => setTimeout(r, 1500));
  if (!files.every(uploads.complete)) return no('nofile');
  lastSend = Date.now();
  sendingCount++;
  const things = [...photos.map((data, i) => ({ name: `phone-photo-${i + 1}.jpg`, type: 'image/jpeg', data })), ...files.map(uploads.take)];
  let sent = id, needs = null, home = null;
  // A chat with a model on this computer needs that model in memory. One in the cloud can always go.
  const allowed = s => { needs = byLabel(s.model.split('\n')[0].trim(), s.title) ?? null; return !needs || isLoaded(needs); };
  try {
    if (isNew) { sent = h?.made ?? await newChat(inProject && projects().find(p => p.id === inProject)?.name); const own = MODELS[MODELS[model] ? model : modelState().key]; if (own || level) sent = (await setChat(project, sent, { model: own?.label, quant: own?.quant, level })).id; /* always this computer's own model, when it has one: Bionic can start a new chat with another computer's */ const want = shell ?? (enforce ? 'Ask every time' : undefined); if (want) { try { sent = (await setShell(project, sent, want)).id; } catch (e) { if (!enforce) throw e; } } /* the chosen mode, or from away a mode that still asks; a failure from away is non-fatal because the deliver gate still refuses an unsafe mode */ if (h) h.made = sent; }
    let words = text.trim();
    if (h) { // the earlier conversation goes first, as much of it as fits
      const root = isNew ? newHome(sent)?.folder : folderOf(project);
      if (!root) throw Object.assign(new Error('no folder'), { code: 'notopen' });
      words = moved.compose(h, root, isNew ? roomLeft() : roomIn(project, id)) + words;
    }
    try { sent = await sendMessage(project, sent, words, things, allowed, enforce); } catch (e) {
      if (e.code === 'notlisted' && h) delete h.made;
      if (e.code !== 'unsure' || !h) throw e;
      await new Promise(r => setTimeout(r, 1500)); // a long message can take a moment to show up
      const at = homeOf(sent);
      if (!at || !withDb(at.db, db => db.prepare('SELECT 1 FROM chat_entries WHERE entry_json LIKE ?').get(`%${h.id}%`))) throw e;
    }
  } catch (e) {
    if (e.code === 'othermodel') { lastSend = 0; return no('othermodel', { model: needs, id: sent }); }
    console.log(`${new Date().toLocaleTimeString()}  Message not sent (${e.code ?? e.message})`);
    return no(e.code ?? 'failed');
  } finally { sendingCount--; }
  console.log(`${new Date().toLocaleTimeString()}  Message sent from your phone`);
  if (isNew && !h) labels.set(sent, { by: 'phone' }); // so the app can list it under phone chats
  uploads.drop(files);
  if (isNew) for (let i = 0; i < 20 && !(home = homeOf(sent)); i++) await new Promise(r => setTimeout(r, 150));
  if (h) moved.continued(h, home?.id ?? (isNew ? newHome(sent)?.id : project), sent);
  return { code: 200, body: { ok: true, id: sent, project: home?.id ?? inProject ?? project } };
}
// Whether this chat's model can answer now: it is loaded, or it runs in the cloud.
async function canGo(id) { await look(); if (modelState().canAnswer) return true; const s = await liveChat(id); return !!s?.model && !byLabel(s.model, s.title) && !remote(s.aria || s.title); }
const workingNow = (project, id) => openSession(project, id, (db, s) => !!s.head && isWorking(db, s.head, s.t)) ?? false;
// Messages written while the model was working go out when that chat is free again.
trackTimer(setInterval(() => { if (outbox.anyReady() && sendingCount === 0) outbox.deliverWaiting(async m => {
  if (workingNow(m.project, m.id)) return false;
  if (openSession(m.project, m.id, (db, x) => /"type":"interrupted"/.test(db.prepare('SELECT entry_json j FROM chat_entries WHERE id = ?').get(x.head)?.j ?? ''))) { outbox.hold(m.id, 'stopped'); return false; }
  const s = await liveChat(m.id); // Bionic's window knows first
  return !s?.working && !s?.ask;
}, async m => (await sendNow(m)).body).catch(e => console.error('waiting messages', e.message)); }, 2500));
const POSTS = ['/api/talk', '/api/speak', '/api/addons', '/api/pc', '/api/unpair', '/api/send', '/api/stop', '/api/model', '/api/answer', '/api/chat-settings', '/api/voice', '/api/import', '/api/moved-remove', '/api/move-prepare', '/api/move-cancel', '/api/backup-code', '/api/queue', '/api/edit', '/api/fork', '/api/continue', '/api/label', '/api/upload'];
const readRaw = (req, most, timeoutMs = 60000) => new Promise((ok, no) => {
  const all = []; let n = 0, done = false;
  const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
  const timer = setTimeout(() => { finish(no, new Error('timeout')); req.destroy(); }, timeoutMs);
  timer.unref?.();
  req.on('data', d => { all.push(d); if ((n += d.length) > most) { finish(no, new Error('too big')); req.destroy(); } });
  req.on('end', () => finish(ok, Buffer.concat(all)));
  req.on('error', e => finish(no, e));
  req.on('aborted', () => finish(no, new Error('cut off')));
});
let tunnelPort = 0;
const PC_RELAY_SECRET = crypto.createHmac('sha256', ownKey).update('bionic-relay-pc-v1|' + fingerprint).digest('hex');
// B1: the relay mailbox the phone must use. The phone learns this from /api/ping over its signed-in encrypted
// connection; it never computes it and never gets it from the relay. Stable across restarts (keyed by key.pem).
const RELAY_MAILBOX = mailboxV2Of(PC_RELAY_SECRET);
let tunnel = null, tunnelOld = null, relayState = 'off', oldState = 'off';
function dispatchTunneled(reqMeta, phone, sink, relay = '') {
  const fwdHeaders = {};
  for (const [k, v] of Object.entries(reqMeta.headers)) {
    if (['x-bionic-relay', 'host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'expect', 'te', 'trailer', 'upgrade', 'sec-websocket-key', 'x-bionic-tunnel', 'x-bionic-phone-id'].includes(k)) continue;
    fwdHeaders[k] = v;
  }
  fwdHeaders.host = `127.0.0.1:${tunnelPort}`;
  fwdHeaders['x-bionic-phone-id'] = phone.id;
  if (relay) fwdHeaders['x-bionic-relay'] = relay; // which relay it came through
  const r = https.request({
    hostname: '127.0.0.1',
    port: tunnelPort,
    path: reqMeta.path,
    method: reqMeta.method,
    headers: fwdHeaders,
    rejectUnauthorized: false, // this is our own listener, in this same process: it holds the port for as long as we run
  }, res => {
    const outHeaders = {};
    for (const [k, v] of Object.entries(res.headers)) {
      if (['transfer-encoding', 'connection', 'keep-alive'].includes(k)) continue;
      if (v != null) outHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
    }
    sink.head(res.statusCode ?? 502, outHeaders);
    res.on('data', chunk => { if (sink.write(chunk) === false) { res.pause(); sink.drained().then(() => res.resume()); } });
    res.on('end', () => sink.end());
    res.on('error', () => sink.end());
  });
  sink.onAbort(() => r.destroy());
  r.on('error', () => {
    if (!sink.aborted) {
      sink.head(502, { 'content-type': 'application/json' });
      sink.write(Buffer.from('{"error":"tunnel"}'));
      sink.end();
    }
  });
  const sendBody = !['GET', 'HEAD'].includes((reqMeta.method || 'GET').toUpperCase());
  (async () => {
    for (;;) {
      const chunk = await reqMeta.readBodyChunk();
      if (sink.aborted) break;
      if (chunk === null) { r.end(); break; }
      if (sendBody && chunk.length) r.write(chunk);
    }
  })().catch(() => r.destroy());
}
function startTunnel() {
  tunnel?.close(); tunnel = null;
  tunnelOld?.close(); tunnelOld = null; oldState = 'off';
  if (phones.length) move.begin(); // the last phone that it waited for may have been removed
  const url = normalizeRelay(process.env.BIONIC_PHONE_RELAY || machine.relay);
  if (!url) { relayState = 'off'; push(); return; }
  // The new (v2) relay: the mailbox is proven from the secret, and the phone learns it from /api/ping.
  tunnel = createTunnel({
    relayUrl: url,
    pcId: fingerprint,
    pcSecret: PC_RELAY_SECRET,
    mailbox: mailboxV2Of(PC_RELAY_SECRET),
    getPhones: () => phones,
    dispatch: (reqMeta, phone, sink) => dispatchTunneled(reqMeta, phone, healthy(sink), 'new'),
    onState: s => { relayState = s; push(); },
  });
  const old = normalizeRelay(machine.relayOld);
  if (old && old !== url) {
    // Also answer the OLD relay at the OLD (fingerprint-derived v1) mailbox, so a phone still on the pre-B1 app stays
    // connected while the user installs the new one. It bootstraps there, reads the new address + mailbox from
    // /api/ping, and moves. It closes once every paired phone has moved (relaymove.mjs).
    tunnelOld = createTunnel({
      relayUrl: old,
      pcId: fingerprint,
      pcSecret: PC_RELAY_SECRET,
      mailbox: mailboxOf(fingerprint),
      getPhones: () => phones,
      dispatch: (reqMeta, phone, sink) => dispatchTunneled(reqMeta, phone, healthy(sink)),
      onState: s => { oldState = s; showHealth(); },
    });
  }
}
// The install arms the watchdog (bridge/watchdog.mjs) just before the upgrade, leaving a pointer in our data folder. The new version works when
// a paired phone got a whole answer through a relay, whichever one: a phone may stay on the old relay for days, until its app is updated.
let watchdogDone = false;
function confirmWatchdog() { watchdogDone = watchdog.confirm(dataDir) || !watchdog.pending(dataDir); } // if it couldn't be written down, the next answer tries again
/** While an upgrade still has to prove itself, the watchdog looks here to see that the bridge runs and that a phone with the older app can reach it. */
function showHealth() { if (!watchdogDone && watchdog.pending(dataDir)) watchdog.pcHealthy(dataDir, { oldRelay: !!tunnelOld && oldState === 'connected' }); }
setInterval(showHealth, 30000).unref();
const healthy = sink => watchdogDone ? sink : whole(sink, confirmWatchdog);
const move = relayMove({ config: machine, set: setMachine, phones: () => phones, done: () => { const old = tunnelOld; tunnelOld = null; if (old) setTimeout(() => old.close(), 120000).unref(); } }); // what is still going on there may finish
/** Whether this request may answer Bionic's questions. Over the relay that needs its own switch as well. */
const mayApprove = viaTunnel => machine.answers === true && (!viaTunnel || machine.remoteAnswers === true);
// "Auto Review" and "Allow all" run commands without a per-command approval, so from away they need the same remote-approval switch.
const autoApproves = shell => shell === 'Allow all' || shell === 'Auto Review';
const pairNonces = new Map();
const seenFrom = new Set(); // addresses paired phones connected from, shown once each: useful for the firewall rule
const tlsOpts = { key: ownKey, cert, minVersion: 'TLSv1.2' };
const handleRequest = async (req, res, viaTunnel) => {
  try {
    const url = new URL(req.url, 'https://bridge');
    res.gzip = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    if (req.method === 'POST' && url.pathname === '/pair/start') {
      if (viaTunnel) return send(res, 403, { error: 'closed' });
      if (req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) return send(res, 403, { error: 'origin' });
      const { nonce } = await readBody(req);
      const p = usable();
      if (!p) return send(res, 403, { error: 'closed' });
      if (typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce)) return send(res, 400, { error: 'bad' });
      const now = Date.now();
      for (const [k, t] of pairNonces) if (now - t > 600000) pairNonces.delete(k);
      if (pairNonces.size > 64) pairNonces.delete(pairNonces.keys().next().value);
      pairNonces.set(nonce, now);
      return send(res, 200, { salt: p.salt.toString('hex'), proof: proof(p, 'pc', nonce) });
    }
    if (req.method === 'POST' && url.pathname === '/pair/finish') {
      if (viaTunnel) return send(res, 403, { error: 'closed' });
      if (req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) return send(res, 403, { error: 'origin' });
      const { nonce, proof: given, name } = await readBody(req);
      const p = usable();
      if (!p) return send(res, 403, { error: 'closed' });
      if (typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce) || !pairNonces.has(nonce) || Date.now() - pairNonces.get(nonce) > 600000) return send(res, 400, { error: 'bad' });
      pairNonces.delete(nonce);
      if (++p.tries >= 5 && p === backup) { p.tries = 0; p.wait = Date.now() + 600000; }
      if (!same(given, proof(p, 'phone', nonce))) {
        if (p === pairing && p.tries >= 5) { console.log(`${new Date().toLocaleTimeString()}  Five wrong tries: that pairing code no longer works.`); tell({ codeUsed: true }); } // the window then shows a new one
        return send(res, 403, { error: 'code' });
      }
      const token = crypto.randomBytes(32).toString('hex');
      const called = typeof name === 'string' && name.replace(/[<>\p{Cc}]/gu, '').trim().slice(0, 40) || 'Phone';
      phones.push({ id: crypto.randomBytes(4).toString('hex'), hash: sha(token), name: called, added: Date.now(), seen: Date.now() });
      savePhones();
      tunnel?.syncPhones(); tunnelOld?.syncPhones();
      if (p === backup) dropBackup(); else pairing = null;
      console.log(`${new Date().toLocaleTimeString()}  ${called} is paired` + (p.made ? ' with the backup code. That code no longer works.' : '.'));
      tell({ paired: called });
      return send(res, 200, { token });
    }
    const who = whoIs(req);
    if (!who) return send(res, 401, { error: 'not paired' });
    if (viaTunnel && !same(who.id, String(req.headers['x-bionic-phone-id'] ?? ''))) return send(res, 403, { error: 'forbidden' });
    if (Date.now() - (who.seen ?? 0) > 3600000) { who.seen = Date.now(); savePhones(); }
    lastPhone = Date.now();
    if (!viaTunnel && move.home(who)) push();
    const from = viaTunnel ? 'relay' : String(req.socket.remoteAddress).replace(/^::ffff:/, '');
    if (!seenFrom.has(from) && seenFrom.size < 200) { seenFrom.add(from); console.log(`${new Date().toLocaleTimeString()}  Your phone connected from ${from}`); }
    if (req.method === 'POST' && POSTS.includes(url.pathname)) {
      // Only the app's own page may send: other sites can't set this origin or content type.
      // The app itself brings chats, not its page. It marks them with a header that a website can't add.
      // The same goes for an answer given from a notification.
      const byApp = !req.headers.origin && (url.pathname === '/api/import' && req.headers['x-bionic-phone'] === 'move' || ['/api/answer', '/api/unpair'].includes(url.pathname) && req.headers['x-bionic-phone'] === 'answer' || url.pathname === '/api/speak' && req.headers['x-bionic-phone'] === 'speak');
      const kind = url.pathname === '/api/upload' ? /^application\/octet-stream/ : /^application\/json/;
      if ((!viaTunnel && !byApp && req.headers.origin !== `https://${req.headers.host}`) || !kind.test(req.headers['content-type'] ?? '')) return send(res, 403, { error: 'origin' });
      if (url.pathname === '/api/upload') {
        const u = url.searchParams.get('id'), from = Number(url.searchParams.get('at'));
        if (!uploads.isUpload(u) || !Number.isInteger(from) || from < 0) return send(res, 400, { error: 'bad' });
        const got = uploads.add(u, from, await readRaw(req, uploads.PIECE + 1000));
        return got < 0 ? send(res, 413, { error: 'big' }) : send(res, 200, { got });
      }
      if (url.pathname === '/api/import') { // a chat from another of your computers, brought by the phone
        const b = await readBody(req, 60e6);
        if (!moved.check(b)) return send(res, 400, { error: 'bad' });
        const r = moved.arrive(b, (p, s) => !!openSession(p, s, () => true), itemsOf, roomIn);
        rooms.at = 0;
        console.log(`${new Date().toLocaleTimeString()}  A chat arrived from ${b.from}`);
        return send(res, 200, r);
      }
      const { room, scope, project, id, text, action, force, on, value, phone, photos = [], files = [], items, spoken, voice, queue, entry, shell, name, pin, hide, by, inProject, key, choice, model, level, audio, type, detail = '' } = await readBody(req, ['/api/send', '/api/voice', '/api/edit'].includes(url.pathname) ? 12e6 : url.pathname === '/api/talk' ? 2e6 : 40000);
      if (url.pathname === '/api/talk') { // a quick exchange with the loaded model, outside Bionic
        if (action === 'warm') { warm(); if (isLocal(voice)) warmVoice(); return send(res, 200, { ok: true }); }
        if (!Array.isArray(items) || !items.length || items.length > 400 || !items.every(i => i && ['you', 'qwen'].includes(i.who) && typeof i.text === 'string' && i.text.length <= 100000)) return send(res, 400, { error: 'bad' });
        const stop = new AbortController(), say = d => res.write(`data: ${JSON.stringify(d)}\n\n`);
        res.on('close', () => stop.abort());
        try { for await (const t of talk(items, { spoken: spoken !== false, signal: stop.signal })) { if (!res.headersSent) res.writeHead(200, { ...headers, 'content-type': 'text/event-stream; charset=utf-8' }); say(typeof t === 'string' ? { add: t } : t); } }
        catch (e) { if (stop.signal.aborted) return; if (!res.headersSent) return send(res, 409, { error: e.code ?? 'failed' }); say({ error: e.code ?? 'failed' }); return res.end(); }
        if (!res.headersSent) return send(res, 409, { error: 'empty' });
        say({ end: true }); return res.end();
      }
      if (url.pathname === '/api/speak') {
        if (typeof text !== 'string' || !text.trim() || text.length > 4000 || voice != null && !VOICES.includes(voice) && !isLocal(voice)) return send(res, 400, { error: 'bad' });
        const stop = new AbortController(); res.on('close', () => stop.abort());
        try { for await (const b of (isLocal(voice) ? localSpeech : speech)(text.trim(), voice, stop.signal)) { if (!res.headersSent) res.writeHead(200, { ...headers, 'content-type': 'audio/l16;rate=24000' }); if (!res.write(b)) await new Promise(ok => { res.once('drain', ok); res.once('close', ok); }); } }
        catch (e) { if (stop.signal.aborted) return; if (!res.headersSent) return send(res, 409, { error: e.code ?? 'google' }); return res.destroy(); }
        return res.headersSent ? res.end() : send(res, 409, { error: 'silent' });
      }
      if (url.pathname === '/api/addons') { // skills and MCP connections
        if (!addons.mayChange(action, on, viaTunnel, mayApprove(viaTunnel))) return send(res, 403, { error: 'answersoff' });
        try {
          if (action === 'skill' && typeof id === 'string' && typeof on === 'boolean') { await addons.setSkill(id, on); return send(res, 200, { ok: true, ...addons.list() }); }
          if (action === 'mcp' && typeof id === 'string' && typeof on === 'boolean') { const said = await addons.setConnection(id, on); return send(res, 200, { ok: true, said, ...addons.list() }); }
          if (action === 'add-mcp' && typeof name === 'string' && name.trim() && name.length <= 60 && typeof value === 'string' && value.length <= 500 && /^https?:\/\/[^\s"<>]+$/i.test(value)) { const r = await addons.addConnection(name.trim(), value.trim()); console.log(`${new Date().toLocaleTimeString()}  An MCP connection was added from your phone`); return send(res, 200, { ok: true, said: r.said, ...addons.list() }); }
          if (action === 'remove-mcp' && typeof id === 'string') { await addons.removeConnection(id); return send(res, 200, { ok: true, ...addons.list() }); }
        } catch (e) { return send(res, 409, { error: e.code ?? 'failed' }); }
        return send(res, 400, { error: 'bad' });
      }
      if (url.pathname === '/api/unpair') { const gone = phone ?? who.id; return unpair(gone) ? send(res, 200, { ok: true, me: gone === who.id }) : send(res, 404, { error: 'gone' }); } // without a phone: the one that asks
      if (url.pathname === '/api/pc') { // putting things right on this computer, from the phone
        if (action === 'open-bionic' || action === 'restart-bionic') {
          const p = await bionicNow();
          if (action === 'open-bionic' && p?.phone) return send(res, 200, { ok: true });
          if (p && force !== true && (chats().some(c => c.working) || (await questions()).length)) return send(res, 409, { error: 'working' });
          startedAt = Date.now(); bionic = { state: 'starting', at: Date.now() };
          const ok = p ? await restartBionic() : await openBionic();
          console.log(`${new Date().toLocaleTimeString()}  Bionic ${ok ? p ? 'was restarted' : 'was opened' : "couldn't be opened"} from your phone`);
          if (!ok) { bionic.state = null; return send(res, 409, { error: 'nobionic' }); }
          for (let i = 0; i < 40 && !await canSend(); i++) await new Promise(r => setTimeout(r, 500));
          await checkSend();
          return sendReady ? send(res, 200, { ok: true }) : send(res, 409, { error: 'slowbionic' });
        }
        if (action === 'draft' || action === 'clear-draft') { // the unsent text in a chat's message box
          if (!isId(project) || !isId(id)) return send(res, 400, { error: 'bad' });
          try { const d = await draftOf(project, id, action === 'clear-draft'); return send(res, 200, { ok: true, text: d.text.slice(0, 24000), files: d.files }); } catch (e) { return send(res, 409, { error: e.code ?? 'failed' }); }
        }
        if (action === 'awake') { if (!['work', 'always', 'never'].includes(value)) return send(res, 400, { error: 'bad' }); setMachine('keepAwake', value); push(); return send(res, 200, { ok: true }); }
        return send(res, 400, { error: 'bad' });
      }
      if (url.pathname === '/api/backup-code') {
        if (action === 'remove') { dropBackup(); return send(res, 200, { ok: true }); }
        if (action !== 'make') return send(res, 400, { error: 'bad' });
        const code = makeBackup();
        console.log(`${new Date().toLocaleTimeString()}  A new backup pairing code was made from your phone`);
        return send(res, 200, { code, addresses: addresses() });
      }
      if (url.pathname === '/api/move-cancel') { if (isId(id)) summary.cancel(id); return send(res, 200, { ok: true }); }
      if (url.pathname === '/api/move-prepare') { // the chat is too long for the other computer: shorten its older part here first
        if (!isId(project) || !isId(id) || !Number.isInteger(room) || room < 0 || !['all', 'news'].includes(scope)) return send(res, 400, { error: 'bad' });
        const c = leaving(project, id);
        if (!c) return send(res, 404, { error: 'gone' });
        if (c.working) return send(res, 409, { error: 'working' });
        const items = scope === 'news' ? moved.newsFor(id, goingTo.get(id), c.items) : c.items, n = moved.keepLatest(items, room);
        if (!n) return send(res, 409, { error: 'nothing' }); // only one very long message: it is cut instead
        return send(res, 200, summary.jobView(summary.start(id, c.version, items.slice(0, n), moved.uid(items[n - 1]), room, scope)));
      }
      if (url.pathname === '/api/moved-remove') return isId(id) && moved.drop(id) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'not found' });
      if (url.pathname === '/api/answer') {
        if (!mayApprove(viaTunnel)) return send(res, 403, { error: 'answersoff' });
        if (!isId(id) || !/^[a-f0-9]{32}$/.test(key) || !Number.isInteger(choice) || choice < 0 || choice > 9 || typeof detail !== 'string' || detail.length > 4000) return send(res, 400, { error: 'bad' });
        let said; try { said = await answer(id, key, choice, detail.trim()); } catch (e) { return send(res, 409, { error: e.code ?? 'failed' }); }
        console.log(`${new Date().toLocaleTimeString()}  Question answered from your phone`);
        asked = await questions();
        return send(res, 200, { ok: true, ...(said === 'nodetail' ? { nodetail: true } : {}) });
      }
      if (url.pathname === '/api/model') {
        if (action === 'idle' || action === 'voice') {
          if (typeof on !== 'boolean') return send(res, 400, { error: 'bad' });
          setSetting(action === 'idle' ? 'idleUnload' : 'geminiVoice', on);
          return send(res, 200, { ok: true });
        }
        if (action === 'get-voice' || action === 'drop-voice') { const get = action === 'get-voice'; if (name === 'more') { if (get) getMore(); } else if (name != null) return send(res, 400, { error: 'bad' }); else get ? getVoice() : await dropVoice(); return send(res, 200, { ok: true, local: localVoice() }); }
        if (action === 'get-meaning' || action === 'drop-meaning') { action === 'get-meaning' ? getMeaning() : await dropMeaning(); return send(res, 200, { ok: true, meaning: meaning() }); }
        if (model != null && !Object.hasOwn(MODELS, model)) return send(res, 400, { error: 'bad' });
        if (action !== 'load' && action !== 'unload') return send(res, 400, { error: 'bad' });
        // Loading a different model unloads the one in use, so that needs the same care as unloading.
        const swaps = action === 'load' && modelState().state === 'loaded' && !isLoaded(model ?? settings.model);
        if ((action === 'unload' || swaps) && force !== true && (status().busy || chats().some(c => c.working))) return send(res, 409, { error: 'working' });
        return change(action, model) ? send(res, 200, { ok: true }) : send(res, 409, { error: 'changing' });
      }
      if (url.pathname === '/api/voice') {
        if (typeof audio !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(audio) || !['audio/ogg', 'audio/webm', 'audio/wav'].includes(type)) return send(res, 400, { error: 'bad' });
        if (!settings.geminiVoice) return send(res, 409, { error: 'nokey' });
        try { return send(res, 200, { text: await transcribe(audio, type) }); } catch (e) { return send(res, 409, { error: e.code ?? 'google' }); }
      }
      const goodModel = model == null || Object.hasOwn(MODELS, model), goodLevel = level == null || (typeof level === 'string' && /^[A-Z][a-z ]{1,14}$/.test(level));
      if (url.pathname === '/api/chat-settings') {
        if (!isId(project) || !isId(id) || !goodModel || !goodLevel || (!model && !level && !shell) || shell && !SHELL.includes(shell)) return send(res, 400, { error: 'bad' });
        if (shell && autoApproves(shell) && !mayApprove(viaTunnel)) return send(res, 403, { error: 'answersoff' }); // an auto-approving mode answers every question in advance
        if (shell) try { const { shell: now, id: at } = await setShell(project, id, shell); console.log(`${new Date().toLocaleTimeString()}  Command approvals set to "${now}" from your phone`); return send(res, 200, { ok: true, shell: now, id: at }); } catch (e) { return send(res, 409, { error: e.code ?? 'failed' }); }
        try { return send(res, 200, { ok: true, ...await setChat(project, id, { model: MODELS[model]?.label, quant: MODELS[model]?.quant, level }) }); } catch (e) { return send(res, 409, { error: e.code ?? 'failed' }); }
      }
      if (url.pathname === '/api/label') {
        if (!isId(id) || name != null && typeof name !== 'string' || pin != null && typeof pin !== 'boolean' || hide != null && typeof hide !== 'boolean' || by != null && !['pc', 'phone'].includes(by)) return send(res, 400, { error: 'bad' });
        labels.set(id, { name, pin, hide, by });
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/queue') {
        if (!outbox.isKey(key)) return send(res, 400, { error: 'bad' });
        if (action === 'remove') { const m = outbox.remove(key); if (m) uploads.drop(m.files); return m ? send(res, 200, { ok: true, text: m.text }) : send(res, 409, { error: 'gone' }); }
        if (action !== 'send') return send(res, 400, { error: 'bad' });
        const m = outbox.take(key);
        if (!m) return send(res, 409, { error: 'gone' });
        if (workingNow(m.project, m.id)) { // "Send now" stops the model first, in the chat that the message is for
          try { await stopChat(m.project, m.id); } catch (e) { if (e.code !== 'notrunning') { outbox.settle(m, false); return send(res, 409, { error: e.code ?? 'failed' }); } }
        }
        m.viaTunnel = viaTunnel; // the origin that matters is where THIS request came from: a message refused from away is sent on once a home request delivers it, and a home-queued message sent on from away is gated
        let r; try { r = await sendNow(m); } catch (e) { outbox.settle(m, false); outbox.hold(m.id, 'failed'); throw e; }
        outbox.settle(m, !r.body.error);
        if (r.body.error) outbox.hold(m.id, r.body.error);
        return send(res, r.code, r.body);
      }
      if (url.pathname === '/api/fork' || url.pathname === '/api/continue') {
        if (!isId(project) || !isId(id) || url.pathname === '/api/fork' && !isId(entry)) return send(res, 400, { error: 'bad' });
        const r = await outbox.once(key, async () => {
          try {
            if (url.pathname === '/api/fork') { const made = await fork(project, id, entry, viaTunnel && !mayApprove(viaTunnel)); if (labels.of(id).by) labels.set(made, { by: labels.of(id).by }); let home = null; for (let i = 0; i < 20 && !(home = homeOf(made)); i++) await new Promise(r => setTimeout(r, 150)); return { code: 200, body: { ok: true, id: made, project: home?.id ?? project } }; }
            if (!await canGo(id)) return { code: 409, body: { error: 'unloaded' } };
            await carryOn(project, id, viaTunnel && !mayApprove(viaTunnel));
            return { code: 200, body: { ok: true } };
          } catch (e) { return { code: 409, body: { error: e.code ?? 'failed' } }; }
        });
        return send(res, r.code, r.body);
      }
      if (url.pathname === '/api/stop') {
        if (!isId(project) || !isId(id)) return send(res, 400, { error: 'bad' });
        outbox.hold(id, 'stopped'); // you stopped it, so nothing may start by itself
        try { await stopChat(project, id); } catch (e) { return send(res, 409, { error: e.code ?? 'failed' }); }
        console.log(`${new Date().toLocaleTimeString()}  Stopped from your phone`);
        return send(res, 200, { ok: true });
      }
      if (!isId(project) || !isId(id) || typeof text !== 'string' || text.length > 24000 || !Array.isArray(photos) || photos.length > 4 || photos.some(p => typeof p !== 'string' || !/^\/9j\/[A-Za-z0-9+/]+=*$/.test(p)) || !Array.isArray(files) || files.length > 10 || !files.every(f => f && uploads.isUpload(f.id) && Number.isInteger(f.size) && typeof f.name === 'string' && f.name.length <= 300) || !(text.trim() || photos.length || files.length) || !goodModel || !goodLevel || inProject != null && !isId(inProject) || entry != null && !isId(entry)) return send(res, 400, { error: 'bad' });
      if (shell && autoApproves(shell) && !mayApprove(viaTunnel)) return send(res, 403, { error: 'answersoff' }); // an auto-approving mode answers every question in advance
      const message = { key: outbox.isKey(key) ? key : crypto.randomUUID(), project, id, text, photos, files: files.map(({ id, name, size, type }) => ({ id, name, size, type })), model, level, shell: SHELL.includes(shell) ? shell : undefined, inProject, viaTunnel, by: who.id };
      if (url.pathname === '/api/edit') { // takes the chat back to that message first, then sends the new one
        if (id === 'new' || project === 'moved' || !entry) return send(res, 400, { error: 'bad' });
        const r = await outbox.once(message.key, async () => {
          if (!await canGo(id)) return { code: 409, body: { error: 'unloaded' } }; // checked first, so nothing is removed for a message that can't be sent
          if (!files.every(uploads.complete)) return { code: 409, body: { error: 'nofile' } };
          try { await rollBack(project, id, entry, viaTunnel && !mayApprove(viaTunnel)); } catch (e) { return { code: e.code === 'answersoff' ? 403 : 409, body: { error: e.code ?? 'failed' } }; }
          outbox.hold(id, 'stopped');
          const r = await sendNow(message);
          return r.body.error ? { code: 409, body: { ...r.body, rolled: true } } : r;
        });
        return send(res, r.code, r.body);
      }
      if (queue === true && id !== 'new' && project !== 'moved' && (workingNow(project, id) || (await liveChat(id))?.working || outbox.waitingIn(id).length)) {
        const r = await outbox.once(message.key, async () => !files.every(uploads.complete) ? { code: 409, body: { error: 'nofile' } } : outbox.add(message) ? { code: 200, body: { ok: true, queued: true, id, project } } : { code: 409, body: { error: 'full' } });
        return send(res, r.code, r.body);
      }
      const r = await outbox.once(message.key, () => sendNow(message));
      return send(res, r.code, r.body);
    }
    if (req.method !== 'GET' && !(req.method === 'HEAD' && url.pathname.startsWith('/api/file'))) return send(res, 405, { error: 'read only' });
    if ((url.pathname === '/' || SCRIPTS.includes(url.pathname.slice(1)))) { // kept by the phone, and only sent again after an update
      const body = fs.readFileSync(url.pathname === '/' ? page : path.join(here, 'ui', url.pathname.slice(1))), tag = '"' + crypto.createHash('sha1').update(body).digest('hex').slice(0, 20) + '"';
      res.setHeader('etag', tag); res.setHeader('vary', 'accept-encoding');
      if (req.headers['if-none-match'] === tag) { res.writeHead(304, { ...headers, 'cache-control': 'private, no-cache' }); return res.end(); }
      res.keep = 'private, no-cache';
      return send(res, 200, body, url.pathname === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
    }
    // During a change-over machine.relayOld is the old address we also serve. A 4.8 phone reads `relay`, so that stays
    // the OLD address until the change-over ends; the new app reads `relayNext` (the new address) and `mailbox` (v2).
    // Normally relayOld is "" and `relay` is the single address, relayNext "". No `mailbox` field => a 4.8 PC.
    if (url.pathname === '/api/ping') {
      const servingOld = machine.relayOld || '', overNew = viaTunnel && req.headers['x-bionic-relay'] === 'new';
      if (overNew && url.searchParams.has('arrived')) { if (move.arrived(who, url.searchParams.get('arrived'))) push(); }
      return send(res, 200, { name: machine.name, host: os.hostname(), addresses: addresses(), wake: wake(), relay: servingOld || machine.relay || '', relayNext: servingOld ? (machine.relay || '') : '', mailbox: RELAY_MAILBOX, ...(overNew ? { arrived: move.word(who) } : {}), version: VERSION });
    }
    if (url.pathname === '/api/check') return send(res, 200, await checkSetup(checkWith()));
    if (url.pathname === '/api/addons') return send(res, 200, addons.list());
    if (url.pathname === '/api/phones') return send(res, 200, phoneList(who));
    if (url.pathname === '/api/move-check') {
      const [p, s, to] = ['project', 'id', 'to'].map(k => url.searchParams.get(k));
      if (!isId(p) || !isId(s) || typeof to !== 'string' || to.length > 30) return send(res, 400, { error: 'bad' });
      const c = leaving(p, s);
      if (!c) return send(res, 404, { error: 'gone' });
      goingTo.set(s, to);
      const files = madeFiles(p, s) ?? [], news = moved.newsFor(s, to, c.items);
      return send(res, 200, { thread: moved.threadOf(s) ?? null, all: moved.sizeOf(c.items), news: moved.sizeOf(news), photos: c.items.filter(i => i.who === 'you' && /^\(\d+ photos?, not copied\)/.test(i.text)).length, big: files.filter(f => f.size > moved.FILE_MOST).map(f => f.name), files: files.length, job: summary.jobView(summary.jobOf(s, c.version)) });
    }
    if (url.pathname === '/api/export') {
      const p = url.searchParams.get('project'), s = url.searchParams.get('id');
      if (!isId(p) || !isId(s)) return send(res, 400, { error: 'bad' });
      if (moved.waitingFor(s)) return send(res, 409, { error: 'waiting' });
      const c = chats().find(c => c.id === s), out = leaving(p, s);
      if (!out) return send(res, 404, { error: 'gone' });
      const now = await liveChat(s); // a long task can go quiet for a while, but Bionic's window still shows it
      if (out.working || c?.ask || now?.working || now?.ask) return send(res, 409, { error: 'working' });
      return send(res, 200, moved.pack({ name: machine.name, project: p, id: s, title: c?.title ?? 'Chat', items: out.items, files: madeFiles(p, s) ?? [], to: goingTo.get(s), summary: summary.jobOf(s, out.version)?.summary }));
    }
    if (url.pathname === '/api/status') { await catchUp(logDirs); if (loadedName()) learnFile(modelState().key); const s = status(); s.pc.answers = mayApprove(viaTunnel); if (viaTunnel) s.pc.away = true; if (machine.answers === true && !s.pc.answers) s.pc.awayOff = true; /* on at home, off from away */ return send(res, 200, s); }
    if (url.pathname === '/api/speed') {
      const range = url.searchParams.get('range');
      if (!RANGES.includes(range)) return send(res, 400, { error: 'bad' });
      await catchUp(logDirs);
      const who = url.searchParams.get('model');
      return send(res, 200, speed(range, who && who.length < 200 ? who : null, loadedName()));
    }
    if (url.pathname === '/api/models') return send(res, 200, await modelList());
    if (url.pathname === '/api/upload') { const u = url.searchParams.get('id'); return uploads.isUpload(u) ? send(res, 200, { got: uploads.has(u) }) : send(res, 400, { error: 'bad' }); }
    if (url.pathname === '/api/sent') return send(res, 200, { sent: outbox.known(url.searchParams.get('key')) });
    if (url.pathname === '/api/projects') return send(res, 200, projects().filter(p => p.name !== 'No Project' && p.name !== 'Workspace').map(p => ({ id: p.id, name: p.name })));
    if (url.pathname === '/api/chats') {
      const n = Number(url.searchParams.get('n')), list = chats(n >= 30 && n <= 300 ? n : 30), tag = mark(list), since = url.searchParams.get('since');
      return send(res, 200, since == null ? list : since === tag ? { same: true } : { tag, list });
    }
    if (url.pathname === '/api/chat') {
      const p = url.searchParams.get('project'), s = url.searchParams.get('id');
      const c = isId(p) && isId(s) ? chat(p, s, url.searchParams.get('since')) : null, part = url.searchParams.get('start');
      return c ? send(res, 200, c.items ? part == null ? { ...c, items: c.items.slice(-400) } : onlyNew(s, url.searchParams.get('since'), Number(part), c) : c) : send(res, 404, { error: 'not found' });
    }
    if (url.pathname === '/api/live') {
      const p = url.searchParams.get('project'), s = url.searchParams.get('id');
      return isId(p) && isId(s) ? follow(req, res, p, s) : send(res, 400, { error: 'bad' });
    }
    if (url.pathname === '/api/watch') { // for notifications while the app is closed
      const q = await questions(), all = chats();
      const name = id => all.find(c => c.id === id)?.title ?? 'a chat', brief = c => ({ project: c.project, id: c.id, title: c.title });
      return send(res, 200, { working: all.filter(c => c.working && !q.some(x => x.id === c.id)).map(brief), recent: all.slice(0, 12).map(c => ({ ...brief(c), working: c.working, preview: c.preview })),
        asks: q.map(x => ({ ...brief(all.find(c => c.id === x.id) ?? { id: x.id, title: name(x.id) }), key: x.ask.key, text: x.ask.text.slice(0, 1500), folder: x.ask.folder, cut: x.ask.text.length > 1500, choices: mayApprove(viaTunnel) ? x.ask.choices : [], off: mayApprove(viaTunnel) ? '' : machine.answers === true ? 'away' : 'all', yes: x.ask.yes, no: x.ask.no })) });
    }
    if (url.pathname === '/api/search') {
      const q = (url.searchParams.get('q') ?? '').trim();
      if (url.searchParams.get('like')) return send(res, 200, { like: q.length < 3 || q.length > 100 ? [] : await similar(q), meaning: meaning() });
      return q.length < 2 || q.length > 100 ? send(res, 200, []) : send(res, 200, search(q));
    }
    if (['/api/file', '/api/file-info', '/api/files', '/api/files-zip', '/api/folder'].includes(url.pathname)) {
      const [p, s, asked, entry] = ['project', 'id', 'path', 'entry'].map(k => url.searchParams.get(k));
      if (!isId(p) || !isId(s) || (entry && !isId(entry))) return send(res, 400, { error: 'bad' });
      if (url.pathname === '/api/folder') {
        const root = openSession(p, s, () => true) ? folderOf(p) : null, l = root && listFolder(root, asked ?? '');
        return l ? send(res, 200, l) : send(res, 404, { error: 'not found' });
      }
      if (url.pathname.startsWith('/api/files')) {
        const all = madeFiles(p, s, entry);
        if (!all?.length) return send(res, 404, { error: 'not found' });
        if (url.pathname === '/api/files') return send(res, 200, all.map(f => ({ path: f.rel, name: f.name, size: f.size })));
        if (all.reduce((n, f) => n + f.size, 0) > 200e6) return send(res, 413, { error: 'big' });
        const z = zip(all);
        return sendFile(res, 'files.zip', 'application/zip', z, z.length);
      }
      const f = chatFile(p, s, asked);
      if (!f) return send(res, 404, { error: 'not found' });
      if (url.pathname === '/api/file-info') return send(res, 200, { path: f.rel, name: f.name, size: f.size, type: typeOf(f.full) });
      if (url.searchParams.get('page') === '1' && typeOf(f.full) === 'text/html' && f.size <= PAGE_MOST) { const b = Buffer.from(onePage(f.root, f)); return sendFile(res, f.name, 'text/html; charset=utf-8', b, b.length); }
      // A download that was cut off goes on where it stopped, as long as the file is still the same.
      const tag = '"' + crypto.createHash('sha1').update(`${f.full}|${f.size}|${fs.statSync(f.full).mtimeMs}`).digest('hex').slice(0, 20) + '"', range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      const about = { etag: tag, 'accept-ranges': 'bytes' }, from = range ? +range[1] : 0, to = range?.[2] ? Math.min(+range[2], f.size - 1) : f.size - 1;
      if (range && from <= to && (!req.headers['if-range'] || req.headers['if-range'] === tag)) return sendFile(res, f.name, typeOf(f.full), fs.createReadStream(f.full, { start: from, end: to }), to - from + 1, { ...about, 'content-range': `bytes ${from}-${to}/${f.size}` }, 206);
      if (range && from >= f.size && f.size) { res.writeHead(416, { ...headers, 'content-range': `bytes */${f.size}` }); return res.end(); }
      return sendFile(res, f.name, typeOf(f.full), f.size ? fs.createReadStream(f.full) : Buffer.alloc(0), f.size, about);
    }
    if (url.pathname === '/api/photo' || url.pathname === '/api/diff') {
      const [p, s, e] = ['project', 'id', 'entry'].map(k => url.searchParams.get(k)), n = Number(url.searchParams.get('n'));
      if (![p, s, e].every(isId) || !Number.isInteger(n) || n < 0) return send(res, 400, { error: 'bad' });
      if (url.pathname === '/api/diff') { const d = changes(p, s, e, n); return d ? send(res, 200, d) : send(res, 404, { error: 'not found' }); }
      const entry = oneEntry(p, s, e), file = entry && photoPaths(entry)[n];
      return file && fs.existsSync(file) ? (res.keep = 'private, max-age=31536000, immutable', send(res, 200, fs.readFileSync(file), PICTURES[path.extname(file).toLowerCase()])) : send(res, 404, { error: 'not found' });
    }
    if (url.pathname === '/api/step') {
      const [p, s, c, e] = ['project', 'id', 'call', 'entry'].map(k => url.searchParams.get(k));
      if (e) { const part = Number(url.searchParams.get('part')), t = [p, s, e].every(isId) && Number.isInteger(part) && part >= 0 ? thought(p, s, e, part) : null; return t ? send(res, 200, t) : send(res, 404, { error: 'not found' }); }
      const d = [p, s, c].every(isId) ? step(p, s, c) : null;
      return d ? send(res, 200, d) : send(res, 404, { error: 'not found' });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(new Date().toISOString(), req.method, String(req.url).split('?')[0], e.message);
    if (e.code === 'bionicdata') bionicData = true;
    if (!res.headersSent) send(res, e.code === 'bionicdata' ? 503 : e.code === 'bad' ? 400 : 500, { error: ['bionicdata', 'bad'].includes(e.code) ? e.code : 'error' });
  }
};
// Two listeners share one handler. The LAN/direct one is never trusted as the relay; the loopback one only the tunnel reaches, so the relay flag can't be forged by a smuggled request.
const server = https.createServer(tlsOpts, (req, res) => handleRequest(req, res, false));
const tunnelServer = https.createServer(tlsOpts, (req, res) => handleRequest(req, res, true));
tunnelServer.on('error', e => console.error('tunnel listener', e.message));
tunnelServer.keepAliveTimeout = 75000; tunnelServer.requestTimeout = 0; tunnelServer.headersTimeout = 60000;
server.keepAliveTimeout = 75000; // a new secure connection takes several round trips on a slow network
server.requestTimeout = 0; server.headersTimeout = 60000; // a large upload over a slow connection may take long
uploads.sweep(outbox.filesInUse()); setInterval(() => uploads.sweep(outbox.filesInUse()), 3600000).unref();
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. The bridge is probably already running.` : e.message); process.exit(e.code === 'EADDRINUSE' ? 2 : 1); });

// ---- phones on the same network can find this computer without an address. It only says its name and which certificate it has ----
function listenForPhones() {
  const last = new Map();
  const onAsk = (u, m, from) => {
    if (m.length > 100 || m.toString() !== 'BIONICPHONE?1' || Date.now() - (last.get(from.address) ?? 0) < 200) return;
    if (last.size > 200) last.clear();
    last.set(from.address, Date.now());
    // The reply carries the HTTPS port, so a phone that finds this computer by asking still pairs with it on a custom port.
    u.send(JSON.stringify({ bionicphone: 1, name: machine.name, id: fingerprint.slice(0, 32), pairing: !!pairingOpen(), port: PORT }), from.port, from.address, () => {});
  };
  const bind = port => { const u = dgram.createSocket({ type: 'udp4', reuseAddr: true }); u.on('message', (m, from) => onAsk(u, m, from)); u.on('error', e => { console.error("Phones can't find this computer by themselves:", e.message); u.close(); }); u.bind(port); };
  bind(PORT);
  if (PORT !== 8788) bind(8788); // phones always ask the usual port first
}

// ---- the tray program: one JSON message on each line, marked with @@ ----
const tell = d => { if (TRAY) process.stdout.write('@@' + JSON.stringify(d) + '\n'); };
const checkWith = () => ({ port: PORT, addresses: addresses(), phones: phones.length, bionicData, lan: LAN });
let pushed = '';
function push() {
  if (!TRAY) return;
  let busy = false;
  try { busy = chats().some(c => c.working) || outbox.anyReady(); } catch { /* shown by the setup check */ }
  const near = Date.now() - lastPhone < 120000;
  const now = JSON.stringify({ state: { version: VERSION, name: machine.name, phones: phoneList(), near, busy, awake: machine.keepAwake === 'always' || machine.keepAwake !== 'never' && (busy || near), keepAwake: machine.keepAwake, answers: machine.answers === true, remoteAnswers: machine.remoteAnswers === true, relay: machine.relay || '', relayState, relayOld: machine.relayOld || '', relayWaiting: move.waiting().map(p => p.name || p.id), key: hasKey(), addresses: addresses(), bionic: bionic.state } });
  if (now !== pushed) { pushed = now; tell(JSON.parse(now)); }
}
async function command(c) {
  if (c.do === 'pair') return { pair: pairingInfo(c.fresh === true) };
  if (c.do === 'pair-done') { pairing = null; return {}; }
  if (c.do === 'check') return { check: await checkSetup(checkWith()) };
  if (c.do === 'unpair') { unpair(c.id); return {}; }
  if (c.do === 'set' && c.name === 'relay') {
    const raw = c.value === true || c.value === 'default' ? DEFAULT_RELAY : c.value === false ? '' : String(c.value ?? '');
    const clean = normalizeRelay(raw);
    if (clean === null) return { error: 'Invalid relay address. Use an https:// or wss:// address.' };
    setMachine('relay', clean);
    startTunnel();
    return {};
  }
  if (c.do === 'set' && ['name', 'answers', 'remoteAnswers', 'keepAwake'].includes(c.name)) { setMachine(c.name, c.value); return {}; }
  if (c.do === 'open-bionic') { startedAt = Date.now(); const p = await bionicNow(); return { bionic: p ? p.phone ? true : c.force === true ? await restartBionic() : 'plain' : await openBionic(c.quiet === true) }; }
  return {};
}
// A click in the window selects text, and Windows then freezes the whole bridge until the selection is gone. This turns that off for this window only.
function clicksDontPause() {
  const code = `$t = Add-Type -PassThru -Name C -Namespace BP -MemberDefinition '[DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr p, uint c, uint f, IntPtr t); [DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m); [DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);'
$h = $t::CreateFileW('CONIN$', 3221225472, 3, [IntPtr]::Zero, 3, 0, [IntPtr]::Zero); $m = [uint32]0
if ($t::GetConsoleMode($h, [ref]$m)) { [void]$t::SetConsoleMode($h, ($m -band (-bnot 64)) -bor 128) }`;
  // no windowsHide here: a hidden program gets a console of its own, and this has to reach ours
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')], { timeout: 30000 }, () => {});
}
server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`Bionic Phone bridge ${VERSION} is running${LAN ? '' : ' for this PC only (test mode)'}.`);
  if (LAN) { for (const a of cards()) console.log(`  Address: ${a.address}   (${a.card})`); listenForPhones(); }
  findModels(0).catch(() => {});
  tunnelServer.listen(0, '127.0.0.1', () => { tunnelPort = tunnelServer.address().port; startTunnel(); });
  if (TRAY) {
    let rest = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', d => { rest += d; const lines = rest.split('\n'); rest = lines.pop(); for (const l of lines) { let c; try { c = JSON.parse(l); } catch { continue; } command(c).then(r => { tell({ ...r, to: c.n }); push(); }, e => tell({ error: e.message, to: c.n })); } });
    process.stdin.on('end', () => process.exit(0)); // the tray program is gone
    setInterval(() => { checkSend().catch(() => {}); push(); }, 5000).unref();
    checkSend().then(push, push);
    return;
  }
  if (!phones.length || process.argv.includes('--pair')) showCode(); else console.log(`  ${phones.length} phone(s) paired.`);
  if (process.stdin.isTTY) {
    clicksDontPause();
    console.log('  Press Enter in this window for a new pairing code.');
    process.stdin.on('data', showCode);
  }
});
