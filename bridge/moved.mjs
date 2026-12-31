// Chats that move between your computers. The phone carries them: it asks one bridge for a chat and hands it to the other.
// Bionic's own database is never written to. The conversation goes in front of your next message, through Bionic's normal message box.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, writeJson as atomicWriteJson } from './paths.mjs';

const dir = path.join(dataDir, 'moved');
const threadsFile = path.join(dir, 'threads.json');
fs.mkdirSync(dir, { recursive: true });
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => atomicWriteJson(f, v);
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const nullMap = obj => { const m = Object.create(null); if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (!BAD_KEYS.has(k)) m[k] = v; return m; };

// A thread is one conversation, whichever computer it is on: { title, project, id: this computer's chat, sent: { file: hash when both computers last had the same copy } }
const threads = nullMap(readJson(threadsFile, {}));
const save = () => writeJson(threadsFile, threads);
export const threadOf = id => Object.keys(threads).find(t => threads[t].id === id);
export const localThreads = () => Object.entries(threads).filter(([, t]) => t.id).map(([thread, t]) => ({ thread, project: t.project, id: t.id })).slice(-60);
export const titleOf = id => { const t = threadOf(id); return t && Object.hasOwn(threads, t) ? threads[t].title ?? null : null; };
/** The computer a chat first came from. A chat that began in the phone app came from "Phone". */
let phoneOnes = null; // from before this was written down
export const cameFrom = id => {
  const t = threadOf(id);
  if (!t || !Object.hasOwn(threads, t)) return null;
  phoneOnes ??= new Set(fs.readdirSync(dir).filter(f => /^m-[\w-]+\.json$/.test(f)).map(f => handoff(f.slice(0, -5))).filter(h => h?.from === 'Phone').map(h => h.thread));
  return threads[t].first ?? (phoneOnes.has(t) ? 'Phone' : null);
};
export const movedPaths = id => { const t = threadOf(id); return t && Object.hasOwn(threads, t) ? Object.keys(threads[t].sent ?? {}) : []; };

export const FILE_MOST = 10e6, ALL_MOST = 25e6, COUNT_MOST = 300;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
export const uid = i => sha(`${i.who}|${i.at ?? ''}|${i.text}`).slice(0, 16);
export const isId = s => typeof s === 'string' && /^[\w-]{1,64}$/.test(s) && !BAD_KEYS.has(s);

// ---- the block in front of a message ----
export const BLOCK = /<moved-chat id="([\w-]+)"[^>]*>[\s\S]*?<\/moved-chat>\s*/g;
const plain = s => s.replace(/<(\/?)moved-chat/gi, '<$1moved chat');
// A careful guess at the number of tokens. Measured on this user's chats: about 3 characters each for English and code, about one each for Chinese and emoji.
export const tokens = s => { let other = 0; for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x2ff) other++; return Math.ceil((s.length - other) / 2.8 + other * 1.1); };
export const sizeOf = items => items.reduce((n, i) => n + tokens(written(i, Infinity)) + 4, 0);
const INLINE = 24000; // characters. Bionic's message box takes 5 s for 30,000 and freezes for 20 s at 100,000, so longer chats go in a file
const LATEST = 16000;
// The newest messages that are kept word for word when a chat has to be shortened. Gives how many older ones come before them.
export function keepLatest(items, room) {
  let left = Math.min(LATEST, room * 0.4 * 2.8), n = items.length;
  while (n > 0) { const s = written(items[n - 1], LATEST / 2).length; if (s > left && n < items.length) break; left -= s; n--; }
  return n;
}
// How a chat will be handed to the model: all of it, all of it with the older part in a file, a summary, or only the latest part.
export function plan(h, room) {
  const chars = h.items.reduce((n, i) => n + written(i, Infinity).length + 2, 0);
  if (sizeOf(h.items) <= room) return chars <= INLINE ? 'all' : 'file';
  return h.summary && h.items.some(i => uid(i) === h.summary.upto) ? 'summary' : 'latest';
}
const shorter = (s, most) => s.length <= most ? s : s.slice(0, most * .7 | 0) + `\n(${s.length - most} characters left out)\n` + s.slice(-(most * .3 | 0));
export const written = (i, most) => i.who === 'you' ? `[User]\n${shorter(i.text, most)}` : i.who === 'qwen' ? `[Assistant]\n${shorter(i.text, most)}` : `[Assistant's steps]\n${shorter(i.text, 1200)}`;

// ---- handoffs: chats that arrived here ----
const known = new Map();
const fileOf = id => path.join(dir, id + '.json');
export function handoff(id) {
  if (!isId(id)) return null;
  if (!known.has(id)) known.set(id, readJson(fileOf(id), null));
  return known.get(id);
}
let waitingIds = null; // arrived, but not continued yet
export function waiting() {
  waitingIds ??= fs.readdirSync(dir).filter(f => /^m-[\w-]+\.json$/.test(f)).map(f => f.slice(0, -5)).filter(id => handoff(id)?.waiting);
  return waitingIds.map(handoff);
}
export const waitingFor = id => waiting().find(h => h.local?.id === id) ?? null;
function keep(h) { known.set(h.id, h); writeJson(fileOf(h.id), h); waitingIds = null; }
export function drop(id) { const h = handoff(id); if (!h?.waiting) return false; fs.rmSync(fileOf(id), { force: true }); fs.rmSync(path.join(dir, id), { recursive: true, force: true }); known.delete(id); waitingIds = null; return true; }

// Older bridges only accept simple names.
export const goodName = n => String(n).replace(/[^\p{L}\p{N} ._'-]+/gu, ' ').trim().slice(0, 30) || 'Computer';
// ---- leaving this computer ----
// Which messages the other computer already has: those it sent, and those it was sent before.
const from = (id, name) => new Set([...threads[threadOf(id)]?.gave?.[name] ?? [], ...fs.readdirSync(dir).filter(f => /^m-[\w-]+\.json$/.test(f)).map(f => handoff(f.slice(0, -5))).filter(h => h && h.from === name && threads[h.thread]?.id === id).flatMap(h => h.items.map(uid))]);
export const newsFor = (id, name, items) => { const had = from(id, name); return items.filter(i => !had.has(uid(i))); };
const MOVED_DIR = '.moved-in'; // moved files land in a hidden folder, never at the work-folder root where an editor or agent would pick them up
const plainPath = p => { while (p.toLowerCase().startsWith(MOVED_DIR + '/')) p = p.slice(MOVED_DIR.length + 1); return p; }; // a file keeps its own path on its way, however often it moves
const OLD_COPY = /^(?:\.moved-in\/)+from-[\p{L}\p{N}_-]+-[0-9a-f]{6}\//iu; // where versions up to 4.8.1 put a second copy
// Files that hold secrets, and files that start something, or reach out, when they are opened or only shown in a folder.
const SECRET = /^(\.env.*|.*\.env|\.?(secrets?|credentials?|passwords?|passwd)(\.(json|ya?ml|toml|ini|txt|csv|xml|conf|cfg|properties))?|client[_-]secret.*\.json|service[_-]?account.*\.json|id_(rsa|dsa|ecdsa|ed25519).*|.*\.(pem|key|pfx|p12|p8|ppk|jks|keystore|kdbx?|ovpn|tfstate|tfvars|asc|gpg)|\.?(netrc|npmrc|pypirc|pgpass|htpasswd))$/;
const STARTS = /^(desktop\.ini|autorun\.inf|.*\.(lnk|url|website|scf|(library|searchconnector|search|settingcontent|appref|appcontent)-ms|exe|com|scr|pif|cpl|msi|msp|msix|msixbundle|appx|appxbundle|appinstaller|application|bat|cmd|vbs?|vbe|jse|wsf|wsh|wsc|sct|hta|reg|msc|psc1|gadget|jar|jnlp|chm|rdp|theme|themepack|deskthemepack|diagcab|xll|iso|img|vhdx?|webloc|desktop))$/;
/** Files that stay on the computer they are on when a chat moves. */
export const staysBehind = p => { const base = String(p).toLowerCase().split('/').pop(); return isInstructionFile(p) || SECRET.test(base) || STARTS.test(base); };
/** The files that go along. With the same path twice that is the newest: the chat's own file, one that arrived, or the other computer's version beside it once it was worked on. */
function going(t, files) {
  const by = new Map(), left = [], changed = f => fs.statSync(f.full).mtimeMs, sides = t.sides ?? {};
  for (const f of files) {
    const beside = Object.hasOwn(sides, f.rel), p = beside ? sides[f.rel] : plainPath(f.rel) || f.rel;
    if (OLD_COPY.test(f.rel) || staysBehind(p) || beside && sha(fs.readFileSync(f.full)) === t.sent[f.rel]) { left.push(f.rel); continue; }
    const k = p.toLowerCase(), was = by.get(k); if (was) left.push((changed(f) > changed(was.f) ? was.f : f).rel + ' (an older copy)');
    if (!was || changed(f) > changed(was.f)) by.set(k, { f, p });
  }
  const open = new Set(files.filter(f => Object.hasOwn(sides, f.rel)).map(f => sides[f.rel].toLowerCase())); // two versions are still here
  return { go: [...by.values()].map(x => ({ ...x, apart: open.has(x.p.toLowerCase()) })), left };
}
export function pack({ name, project, id, title, items, files, to, summary }) {
  let t = threadOf(id);
  if (!t) threads[t = crypto.randomUUID()] = { title, project, id, sent: {} };
  const { go, left } = going(threads[t], files), out = [], skipped = left;
  let total = 0;
  for (const { f, p, apart } of go) {
    if (f.size > FILE_MOST || total + f.size > ALL_MOST || out.length >= COUNT_MOST) { skipped.push(f.rel); continue; }
    const b = fs.readFileSync(f.full);
    total += b.length;
    out.push({ path: p, sha: sha(b), data: b.toString('base64'), ...(apart ? { apart: true } : {}) });
    threads[t].sent[f.rel] = sha(b); (threads[t].same ??= {})[p] = sha(b);
  }
  save();
  let size = 0;
  const last = [];
  for (const i of items.toReversed()) { size += i.text.length; if (size > 3e6 || last.length >= 3000) break; last.push(i); }
  last.reverse();
  if (to) { threads[t].gave = { ...threads[t].gave, [to]: last.map(uid) }; save(); }
  return { v: 1, thread: t, title: threads[t].title ?? title, from: goodName(name), items: last, files: out, skipped, ...(summary ? { summary } : {}) };
}

// ---- arriving here ----
const goodPath = p => typeof p === 'string' && p.length > 0 && p.length < 400 && !/[\0-\x1f<>:"|?*\\]/.test(p) && p.split('/').every(s => s && s !== '..' && s !== '.' && !/[. ]$/.test(s) && !/^(\.git|\.internal|con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s));
export function check(b) {
  const text = (s, most) => typeof s === 'string' && s.length <= most;
  return !!b && b.v === 1 && isId(b.thread) && text(b.title, 300) && text(b.from, 30) && !/[<>"&\p{Cc}]/u.test(b.from) && Array.isArray(b.items) && b.items.length <= 3000 && Array.isArray(b.files) && b.files.length <= COUNT_MOST && Array.isArray(b.skipped) && b.skipped.length <= 5000 && b.skipped.every(s => text(s, 1000))
    && b.items.every(i => i && ['you', 'qwen', 'steps'].includes(i.who) && text(i.text, 1e6) && (i.at == null || Number.isFinite(i.at)))
    && (b.summary == null || text(b.summary.text, 60000) && /^[a-f0-9]{16}$/.test(b.summary.upto))
    && b.files.every(f => f && goodPath(f.path) && typeof f.data === 'string' && /^[A-Za-z0-9+/]*=*$/.test(f.data));
}
// exists(project, id) says whether that chat is still here; itemsOf gives everything said in it; roomIn says how many tokens still fit in it.
export function arrive(b, exists, itemsOf, roomIn = () => Infinity) {
  if (!isId(b?.thread)) throw new Error('bad thread id');
  let t = Object.hasOwn(threads, b.thread) ? threads[b.thread] : undefined;
  let local = t?.id && exists(t.project, t.id) ? { project: t.project, id: t.id } : null;
  for (const h of waiting()) if (h.thread === b.thread) drop(h.id); // the newer copy replaces one that was never continued
  const newer = () => { const have = new Set(local ? itemsOf(local.project, local.id).map(uid) : []); return b.items.filter(i => !have.has(uid(i))).map(({ who, text, at }) => ({ who, text, at: at ?? null })); };
  let items = newer();
  // The chat that is already here has no room left for the news: go on in a new chat instead of overfilling it.
  if (local && items.length) { const room = roomIn(local.project, local.id); if (room < 4000 && sizeOf(items) > room) { local = null; items = newer(); } }
  const files = b.files.filter(f => !OLD_COPY.test(f.path)).map(f => ({ path: plainPath(f.path) || f.path, body: Buffer.from(f.data, 'base64'), ...(f.apart === true ? { apart: true } : {}) })).map(f => ({ ...f, sha: sha(f.body) })).filter(f => !local || (t.same?.[f.path] ?? t.sent?.[f.path]) !== f.sha);
  t ??= threads[b.thread] = { project: null, id: null, sent: {}, first: b.from };
  t.title = b.title;
  save();
  if (local && !items.some(i => i.who !== 'steps') && !files.length) return { ...local, title: b.title }; // nothing new happened on the other computer
  const id = 'm-' + crypto.randomUUID();
  fs.mkdirSync(path.join(dir, id), { recursive: true });
  files.forEach((f, n) => fs.writeFileSync(path.join(dir, id, String(n)), f.body));
  keep({ id, thread: b.thread, title: b.title, from: b.from, at: Date.now(), waiting: true, local, items, files: files.map(({ path, sha, apart }) => ({ path, sha, ...(apart ? { apart } : {}) })), skipped: [...b.skipped, ...b.files.filter(f => OLD_COPY.test(f.path)).map(f => f.path)], ...(b.summary ? { summary: { text: b.summary.text, upto: b.summary.upto } } : {}) });
  return { ...(local ?? { project: 'moved', id }), title: b.title };
}

// Files that an editor, a shell or an agent could act on by themselves. New tools keep adding names, and nearly all start with a dot, so of those only the harmless ones pass.
const DOTS = ['.gitignore', '.gitattributes', '.editorconfig', '.nojekyll', '.prettierrc', '.prettierignore', '.dockerignore'];
export const isInstructionFile = p => {
  const parts = String(p).toLowerCase().split('/'), base = parts.pop();
  return parts.some(d => d.startsWith('.')) || base.startsWith('.') && !DOTS.includes(base)
    || /^(agents?|claude|gemini|qwen|codex|copilot-instructions|cursorrules|skill)([._-][^/]*)?\.(md|mdx|mdc|txt)$/.test(base) || /\.(mdc|(instructions|prompt|chatmode|agent)\.md|code-workspace)$/.test(base);
};
// Puts the moved files into a hidden folder inside the chat's work folder. Files that something could act on are refused.
function placeFiles(h, root) {
  const t = threads[h.thread], placed = [], base = fs.realpathSync.native(root), under = base.toLowerCase().replace(/\\+$/, '') + path.sep;
  const put = (rel, body) => {
    const full = path.resolve(base, rel);
    let up = path.dirname(full);
    while (!fs.existsSync(up) && path.dirname(up) !== up) up = path.dirname(up);
    if (!fs.existsSync(up)) return false;
    const real = fs.realpathSync.native(up).toLowerCase(); // a link in the way must not lead out of the folder
    if (!full.toLowerCase().startsWith(under) || (real !== base.toLowerCase() && !real.startsWith(under))) return false;
    if (fs.existsSync(full) && !(fs.lstatSync(full).isFile())) return false;
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
    return true;
  };
  h.files.forEach((f, n) => {
    const stored = path.join(dir, h.id, String(n));
    if (!fs.existsSync(stored)) { if (f.placed) placed.push(f.placed); return; } // already placed by an earlier try
    if (staysBehind(f.path)) { h.skipped.push(f.path); fs.rmSync(stored, { force: true }); return; } // not placed: something could act on it
    const body = fs.readFileSync(stored);
    const at = rel => { const x = path.resolve(base, rel); return !fs.existsSync(x) ? '' : fs.lstatSync(x).isFile() ? sha(fs.readFileSync(x)) : 'other'; };
    const noted = rel => { f.placed = rel; t.sent[rel] = f.sha; (t.same ??= {})[f.path] = f.sha; fs.rmSync(stored); placed.push(rel); };
    // Free, or unchanged here since both computers had the same copy. Otherwise it changed on both: this version goes beside it, under its own name.
    const may = rel => { const now = at(rel); return !now || now === f.sha || now === t.sent[rel]; };
    const plain = `${MOVED_DIR}/${f.path}`, { dir: folder, name, ext } = path.posix.parse(f.path);
    let rel = plain;
    for (let n = 1; !may(rel) || f.apart && rel === plain && !['', f.sha].includes(at(rel)); n++) { if (n > 99) { h.skipped.push(f.path); return; } rel = `${MOVED_DIR}/${folder && folder + '/'}${name} (from ${h.from}${n > 1 ? ' ' + n : ''})${ext}`; }
    if (rel !== plain) (t.sides ??= {})[rel] = f.path;
    const now = at(rel);
    if (now === f.sha) return noted(rel);
    if (now) { const old = path.join(dir, h.id, 'replaced', rel.slice(MOVED_DIR.length + 1)); fs.mkdirSync(path.dirname(old), { recursive: true }); fs.copyFileSync(path.resolve(base, rel), old); } // the one it replaces is kept
    if (!put(rel, body)) { h.skipped.push(f.path); return; }
    noted(rel);
  });
  save(); keep(h);
  return placed;
}

// The text that goes in front of your message. room: how many tokens still fit in the chat, next to space for the model's own work.
export function compose(h, root, room) {
  const placed = placeFiles(h, root), how = h.how = plan(h, room), // kept with the chat, so the phone can say how it was moved
    rel = `moved-chats/${h.id}.md`;
  const whole = h.items.map(i => written(i, Infinity)).join('\n\n') + '\n';
  if (how !== 'all') { const full = path.join(root, rel); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, whole); }
  const cut = how === 'all' ? 0 : how === 'summary' ? h.items.findIndex(i => uid(i) === h.summary.upto) + 1 : keepLatest(h.items, room);
  const parts = h.items.slice(cut).map(i => plain(written(i, how === 'all' ? Infinity : LATEST / 2)));
  while (parts.length > 1 && parts.join('').length > INLINE) parts.shift(); // more was said since the summary was made
  const intro = {
    all: '',
    file: `Only the latest messages are below. The whole conversation is in the file ${rel} (${whole.split('\n').length} lines) and fits in your context. Read all of it before you answer.\n`,
    summary: `It was too long to fit here, so the older part is summarized, followed by the latest messages word for word. The whole conversation is in the file ${rel}. Don't read all of it, because it doesn't fit: search it when you need a detail.\n\n[Summary of the older part]\n${plain(h.summary?.text ?? '')}\n\n[Latest messages]\n`,
    latest: `It was too long to fit here, so only the latest messages are below. The whole conversation is in the file ${rel}. Don't read all of it, because it doesn't fit: search it when you need a detail.\n`,
  }[how];
  const names = (list, most = 40) => list.slice(0, most).join(', ') + (list.length > most ? ` and ${list.length - most} more` : '');
  return `<moved-chat id="${h.id}" from="${h.from}">\n`
    + (h.local ? `This same conversation continued on another computer (${h.from}) for a while. What was said there, oldest first:\n` : `This conversation began on another computer (${h.from}) and continues here. What was said so far, oldest first:\n`)
    + intro + '\n' + parts.join('\n\n') + '\n\n'
    + (placed.length ? `Files copied into your work folder: ${plain(names(placed))}\n` : '')
    + (placed.some(p => Object.hasOwn(threads[h.thread].sides ?? {}, p)) ? `A name with (from ${h.from}) is the version from there. The file changed on both computers, so both are kept.\n` : '')
    + (h.skipped.length ? `Files that stayed on ${h.from}, because they are too large, may hold secrets, could start something, or are another version: ${plain(names(h.skipped))}\n` : '')
    + 'Paths, programs and running processes from the other computer may not exist here. Continue the conversation with the message below.\n</moved-chat>\n\n';
}
export function continued(h, project, id) {
  Object.assign(threads[h.thread], { project, id });
  save();
  keep({ ...h, waiting: false, local: { project, id } });
}
