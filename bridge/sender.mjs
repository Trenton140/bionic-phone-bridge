// Sends a message through Bionic's own window, using the debug port that "Bionic for phone" opens on this PC only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lmHome, readJson } from './paths.mjs';
import { localesDir } from './bionic.mjs';
import { translations } from './lang.mjs';

// APPDATA is unset when Node runs without a user profile (service, scheduled task); fall back to the usual Roaming folder.
const portFile = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Bionic', 'DevToolsActivePort');
const wait = ms => new Promise(r => setTimeout(r, ms));
export class SendError extends Error { constructor(code) { super(code); this.code = code; } }

// The approval modes that still pause for a person. From away with approvals off, any other mode (one that approves on
// its own) or a mode we could not read must not start work: the single fail-closed check used by every send/continue/edit route.
export const safeShell = shell => shell === 'Off' || shell === 'Ask every time';
export function guardShell(shell, enforce) { if (enforce && !safeShell(shell)) throw new SendError('answersoff'); }

// Bionic also offers the models of your other computers (LM Link). It marks those on the model button with " · COMPUTER", or with a long id while that computer is away.
// This computer can be in that list too, under its own name. That is still this computer.
let link = { at: 0 };
function linked() {
  if (Date.now() - link.at < 60000) return link;
  link = { at: Date.now(), others: new Set(), own: new Set() };
  for (const dir of ['apps/bionic/.internal', '.internal']) {
    const me = readJson(path.join(lmHome, dir, 'lm-link-config.json'), null)?.json, all = readJson(path.join(lmHome, dir, 'lm-link-resume-cache.json'), null);
    for (const n of [me?.deviceName, me?.deviceIdentifier]) if (n) link.own.add(String(n).toLowerCase());
    for (const net of all?.networks ?? []) for (const p of net.info?.peers ?? []) for (const n of [p.deviceName, p.hostname, p.deviceIdentifier]) if (n) link.others.add(String(n).toLowerCase());
  }
  return link;
}
/** Whether that model button names a computer: null, 'own' or 'other'. Models in the cloud and on this computer give null. */
export function remote(aria) {
  const { others, own } = linked(), id = /lmstudio:([0-9a-f]{32}):/.exec(aria ?? '')?.[1];
  if (id) return own.has(id) ? 'own' : 'other';
  const name = / · ([^·]+)$/.exec(aria ?? '')?.[1].trim().toLowerCase();
  return !name ? null : own.has(name) ? 'own' : others.has(name) ? 'other' : null;
}

async function findPage() {
  let port;
  try { port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]); } catch { throw new SendError('off'); }
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
    // With a project open, the title is "Bionic - project name".
    const all = list.filter(t => t.type === 'page' && /^Bionic( - |$)/.test(t.title) && /\/\.webpack-bionic\/renderer\/index\.html/.test(t.url));
    const page = all.find(t => /#\/agent/.test(t.url)) ?? all.find(t => t.title === 'Bionic') ?? all[0];
    if (page) return page.webSocketDebuggerUrl;
  } catch { /* port file is left over from an earlier run */ }
  throw new SendError('off');
}
export const canSend = () => findPage().then(() => true, () => false);

export async function connect(url, wsFactory = u => new WebSocket(u)) {
  const ws = wsFactory(url ?? await findPage());
  await new Promise((ok, no) => {
    let settled = false;
    const done = fn => v => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
    const timer = setTimeout(() => { try { ws.close(); } catch { /* ignore */ } done(no)(new SendError('off')); }, 10000);
    timer.unref?.();
    ws.onopen = done(ok);
    ws.onerror = () => done(no)(new SendError('off'));
    ws.onclose = () => done(no)(new SendError('off'));
  });
  const waiting = new Map();
  let id = 0;
  const failAll = err => {
    for (const [k, w] of waiting) { waiting.delete(k); clearTimeout(w.timer); w.no(err); }
  };
  ws.onclose = () => failAll(new SendError('off'));
  ws.onerror = () => failAll(new SendError('off'));
  ws.onmessage = m => {
    let d;
    try { d = JSON.parse(m.data); } catch { return; }
    const w = waiting.get(d?.id);
    if (!w) return;
    waiting.delete(d.id);
    clearTimeout(w.timer);
    d.error ? w.no(new Error(d.error.message)) : w.ok(d.result);
  };
  const cmd = (method, params = {}, timeoutMs = 20000) => new Promise((ok, no) => {
    const reqId = ++id;
    const timer = setTimeout(() => {
      const w = waiting.get(reqId);
      if (!w) return;
      waiting.delete(reqId);
      w.no(new Error('timeout'));
    }, timeoutMs);
    timer.unref?.();
    waiting.set(reqId, { ok, no, timer });
    try { ws.send(JSON.stringify({ id: reqId, method, params })); }
    catch (e) { waiting.delete(reqId); clearTimeout(timer); no(e); }
  });
  let T = null;
  // T holds the words of Bionic's window in its own language. LIB has small helpers that every script in the page can use.
  const run = async (fn, ...args) => {
    for (let again = 0; ; again++) {
      const body = T ? `if ((document.documentElement.lang || 'en') !== T.lang) return { otherLanguage: document.documentElement.lang || 'en' }; ${LIB}; return (${fn})(...${JSON.stringify(args)});` : "return { otherLanguage: document.documentElement.lang || 'en' };";
      const r = await cmd('Runtime.evaluate', { expression: `((T) => { ${body} })(${JSON.stringify(T)})`, returnByValue: true });
      if (r.exceptionDetails) throw new Error('page script failed: ' + String(r.exceptionDetails.exception?.description ?? '').slice(0, 200));
      const v = r.result.value;
      if (!v?.otherLanguage) return v;
      if (again > 2) throw new Error('language');
      T = await words(v.otherLanguage);
    }
  };
  return { cmd, run, words: () => T, close: () => ws.close(), closed: () => ws.readyState > 1 };
}

const known = new Map();
const words = async lang => { if (!known.has(lang)) known.set(lang, translations(await localesDir(), lang)); return known.get(lang); };
const LIB = `
  const is = (t, ...w) => { const x = (t ?? '').trim(); return w.some(k => T.w[k].includes(x)); };
  const starts = (t, ...w) => { const x = (t ?? '').trim().toLowerCase(); return w.some(k => T.w[k].some(s => x.startsWith(s.toLowerCase()))); };
  const fits = (t, line) => { const m = new RegExp(T.re[line]).exec((t ?? '').trim()); return m && (m.slice(1).find(x => x != null) ?? ''); };
  const seen = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }); }; // chats in the background keep their size but are invisible
  const boxOf = id => [...document.querySelectorAll('[data-bionic-session-composer]')].find(e => e.dataset.bionicComposerSessionId === id);
  const modelBtn = box => [...box?.querySelectorAll('button[aria-label]') ?? []].find(b => starts(b.ariaLabel, 'Model') && b.getAttribute('aria-haspopup'));
  const shellBtn = box => [...box?.querySelectorAll('[aria-label]') ?? []].find(e => is(e.ariaLabel, 'Shell mode'));
  const leaves = b => [...b?.querySelectorAll('span') ?? []].filter(s => !s.querySelector('span') && s.textContent.trim()).map(s => s.textContent.trim());
  const typed = e => (e?.innerText ?? '').replace(/[\\u200b\\ufeff]/g, '').trim();
  const stopping = l => starts(l, 'Interrupt', 'Stop');
`;

// Runs inside Bionic's window. Only ever looks at the message box labelled with this chat's id.
const box = (id, action) => {
  const all = [...document.querySelectorAll('[data-bionic-session-composer]')].filter(e => e.dataset.bionicComposerSessionId === id && seen(e));
  if (all.length !== 1) return { found: all.length };
  const input = all[0].querySelector('[data-bionic-rich-text-input]'), button = all[0].querySelector('[data-bionic-composer-primary-action]');
  if (!input || !button) return { found: 0 };
  const said = button.getAttribute('aria-label'), label = is(said, 'Send') ? 'Send' : stopping(said) ? 'Stop' : said, ready = label === 'Send' && button.dataset.interaction === 'enabled';
  if (action === 'focus') input.focus();
  if (action === 'send' && ready) button.click();
  if (action === 'stop' && label === 'Stop') button.click();
  // In a narrow window Bionic hides the model's name, but it is still there to read.
  const pick = modelBtn(all[0]);
  const mode = shellBtn(all[0])?.textContent.trim() ?? ''; // the approval mode shown on this open chat; '' when it can't be read
  return { found: 1, model: leaves(pick).join('\n'), title: pick?.title ?? '', aria: pick?.ariaLabel ?? '', shell: T.shells[mode] ?? mode, photos: [...all[0].querySelectorAll('button[aria-label]')].filter(b => starts(b.ariaLabel, 'Remove image', 'Remove file')).length, text: typed(input), focused: input.contains(document.activeElement), label, ready };
};
const openChat = (project, id) => {
  const b = [...document.querySelectorAll('button[data-bionic-session-id]')].find(e => e.dataset.bionicSessionLocation === `local:${project}:${id}`);
  if (b) b.click();
  return !!b;
};
export const boxIds = () => [...document.querySelectorAll('[data-bionic-session-composer]')].map(e => e.dataset.bionicComposerSessionId);
// The one empty chat in view, or null. With an id: whether that chat is empty. With alone: only when no other chat is beside it.
export const emptyChat = (id, alone) => {
  const all = [...document.querySelectorAll('[data-bionic-session-composer]')].filter(e => seen(e) && (!id || e.dataset.bionicComposerSessionId === id));
  const b = all.filter(e => { const pane = e.closest('[data-bionic-session-tab-pane]'); return pane && !pane.querySelector('[data-bionic-session-transcript-item-id]') && !typed(e.querySelector('[data-bionic-rich-text-input]')); });
  return b.length === 1 && (!alone || all.length === 1) ? b[0].dataset.bionicComposerSessionId : null;
};
// With a project's name, the chat starts in that project.
const clickNew = name => { const b = [...document.querySelectorAll('button[aria-label]')].find(b => name ? fits(b.ariaLabel, 'create') === name : is(b.ariaLabel, 'New Chat')); if (b) b.click(); return !!b; };
// Files are handed to the page in pieces, then pasted like files copied on the PC.
const piece = (part, first) => { window.__phoneFile = (first ? '' : window.__phoneFile ?? '') + part; };
const keepPiece = (name, type) => { (window.__phoneFiles ??= []).push(new File([Uint8Array.from(atob(window.__phoneFile), c => c.charCodeAt(0))], name, { type })); delete window.__phoneFile; };
const dropPieces = () => { delete window.__phoneFile; delete window.__phoneFiles; };
const paste = id => {
  const input = boxOf(id).querySelector('[data-bionic-rich-text-input]'), data = new DataTransfer();
  for (const f of window.__phoneFiles ?? []) data.items.add(f);
  delete window.__phoneFiles;
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
};
const tight = s => s.replace(/\s+/g, '');
const showMore = () => { const b = [...document.querySelectorAll('aside button')].filter(b => is(b.innerText, 'Show more')); b.forEach(x => x.click()); return b.length; };
// Takes everything out of a chat's message box.
const removeFiles = id => { const b = [...boxOf(id)?.querySelectorAll('button[aria-label]') ?? []].filter(b => starts(b.ariaLabel, 'Remove image', 'Remove file')); b[0]?.click(); return b.length; };
const selectAll = id => { const i = boxOf(id)?.querySelector('[data-bionic-rich-text-input]'); if (!i) return false; i.focus(); getSelection().selectAllChildren(i); return true; };
export async function emptyBox(c, id) {
  for (let i = 0; i < 40 && await c.run(removeFiles, id); i++) await wait(120);
  for (let i = 0; i < 3; i++) {
    const s = await c.run(box, id);
    if (s.found !== 1 || !s.text && !s.photos) return s.found === 1;
    if (await c.run(selectAll, id)) for (const type of ['keyDown', 'keyUp']) await c.cmd('Input.dispatchKeyEvent', { type, key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
    await wait(300);
  }
  const s = await c.run(box, id);
  return s.found === 1 && !s.text && !s.photos;
}
/** The unsent text in a chat's message box on this computer. With "clear" it is removed. */
export const draftOf = (project, id, clear) => withChat(project, id, async c => {
  const s = await c.run(box, id), was = { text: s.text ?? '', files: s.photos ?? 0 };
  if (clear && (was.text || was.files) && !await emptyBox(c, id)) throw new SendError('failed');
  return was;
}, true);

let queue = Promise.resolve();
// allowed(what the message box shows: model, title, text...) says whether that chat's model is the one in memory
export function sendMessage(project, id, text, photos = [], allowed = () => true, enforce = false) { return (queue = queue.catch(() => {}).then(() => deliver(project, id, text, photos, allowed, enforce))); }
// Opens a new, empty chat and gives its id, so its model and thinking level can be set before the first message.
export function newChat(name) { return (queue = queue.catch(() => {}).then(async () => { const c = await connect(); try { return await openNew(c, name); } finally { c.close(); } })); }

async function openNew(c, name) {
  const before = await c.run(boxIds);
  if (!(await c.run(clickNew, name ?? ''))) throw new SendError('notopen');
  for (let i = 0; i < 25; i++) {
    await wait(200);
    const id = (await c.run(boxIds)).find(x => !before.includes(x));
    if (id) return id;
    if (i > 3) { const empty = await c.run(emptyChat, '', i < 9); if (empty) return empty; } // Bionic goes back to an unused new chat instead of making another
  }
  throw new SendError('notopen');
}
async function reveal(c, project, id) {
  let s = await c.run(box, id);
  if (s.found !== 1) {
    let there = await c.run(openChat, project, id);
    for (let i = 0; i < 12 && !there && await c.run(showMore); i++) { await wait(350); there = await c.run(openChat, project, id); } // older chats are folded away
    if (!there) throw new SendError('notlisted');
    for (let i = 0; i < 25 && s.found !== 1; i++) { await wait(200); s = await c.run(box, id); }
    if (s.found !== 1) throw new SendError('notopen');
    await wait(400);
    s = await c.run(box, id);
  }
  return s;
}
// Runs something with one chat open in Bionic, never at the same time as sending. Refuses while the model is working in it.
export function withChat(project, id, work, whileWorking = false) {
  return (queue = queue.catch(() => {}).then(async () => {
    const c = await connect();
    try {
      await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
      const s = await reveal(c, project, id);
      if (!whileWorking && s.label === 'Stop') throw new SendError('busy');
      return await work(c, id);
    } finally {
      await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
      c.close();
    }
  }));
}
/** Runs something in Bionic's window while nothing else does, then brings the window back to where it was. */
export function exclusive(work) {
  return (queue = queue.catch(() => {}).then(async () => {
    const c = await connect();
    let was = '#/agent';
    try { was = await c.run(() => location.hash) || was; return await work(c); }
    finally { await c.run(h => { if (location.hash !== h) location.hash = h; }, was).catch(() => {}); await wait(500); c.close(); }
  }));
}
/** Runs a quick action serialized with all other Bionic window actions, without touching location.hash. */
export function queued(work) {
  return (queue = queue.catch(() => {}).then(() => work()));
}
export function stopChat(project, id) {
  return queued(async () => {
    const c = await connect();
    try {
      const s = await reveal(c, project, id);
      if (s.label !== 'Stop') throw new SendError('notrunning');
      await c.run(box, id, 'stop');
      for (let i = 0; i < 25; i++) { await wait(200); if ((await c.run(box, id)).label === 'Send') return true; }
      throw new SendError('unsure');
    } finally { c.close(); }
  });
}

async function deliver(project, id, text, photos, allowed, enforce) {
  const c = await connect();
  let mine = false; // the bridge typed something that hasn't gone out yet
  try {
    await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
    let s = await reveal(c, project, id);
    if (s.label !== 'Send') throw new SendError('busy');
    if (remote(s.aria) === 'other') throw new SendError('elsewhere'); // it would load a model on another computer
    if (!allowed(s)) throw new SendError('othermodel');
    guardShell(s.shell, enforce); // from away with approvals off: refuse a chat whose mode approves on its own, or one we can't read
    if (s.text || s.photos) throw new SendError('draft'); // never overwrite something typed on the PC
    s = await c.run(box, id, 'focus');
    if (!s.focused) throw new SendError('notopen');
    let label = ''; // Bionic shows each photo as a small name inside the message
    mine = true;
    if (photos.length) {
      const SLICE = 3e6;
      await c.run(dropPieces);
      for (const f of photos) {
        for (let at = 0; at < f.data.length; at += SLICE) await c.run(piece, f.data.slice(at, at + SLICE), at === 0);
        await c.run(keepPiece, f.name, f.type);
      }
      await c.run(paste, id);
      for (let i = 0; i < 80 && s.photos !== photos.length; i++) { await wait(150); s = await c.run(box, id); }
      if (s.photos !== photos.length) throw new SendError('photo');
      await wait(200);
      label = (await c.run(box, id)).text;
    }
    if (text) await c.cmd('Input.insertText', { text });
    for (let i = 0; i < 20 && !(s.ready && tight(s.text) === tight(label + text)); i++) { await wait(150); s = await c.run(box, id); }
    if (tight(s.text ?? '') !== tight(label + text)) throw new SendError('mismatch');
    if (!s.ready) throw new SendError('busy');
    guardShell(s.shell, enforce); // the mode may have changed while typing; re-check on the fresh read right before sending
    await c.run(box, id, 'send');
    for (let i = 0; i < 25; i++) { await wait(200); s = await c.run(box, id); if (s.found === 1 && !s.text && !s.photos) { mine = false; return id; } }
    // Everything is still in the box and the button still says Send: it certainly didn't go out.
    if (s.found === 1 && s.label === 'Send' && tight(s.text) === tight(label + text) && s.photos === photos.length) throw new SendError('failed');
    mine = false;
    throw new SendError('unsure');
  } catch (e) {
    // The box was empty before, so what is in it now came from here. Left behind, it would block every later message.
    if (mine) await emptyBox(c, id).catch(() => {});
    throw e;
  } finally {
    await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    c.close();
  }
}
