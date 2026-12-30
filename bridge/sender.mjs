// Sends a message through Bionic's own window, using the debug port that "Bionic for phone" opens on this PC only.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const portFile = path.join(process.env.APPDATA, 'Bionic', 'DevToolsActivePort');
const wait = ms => new Promise(r => setTimeout(r, ms));
export class SendError extends Error { constructor(code) { super(code); this.code = code; } }

// Bionic also offers the models of your other computers. It marks those on the model button with " · COMPUTER", or with a long id while that computer is away.
export const remote = aria => /lmstudio:[0-9a-f]{32}:/.test(aria ?? '') || / · (?!via )[^·]+$/.test(aria ?? '');
// This computer can be in that list too, under its own name. That is still this computer.
const elsewhere = aria => remote(aria) && !(aria.split(' · ').at(-1).trim().toLowerCase() === os.hostname().toLowerCase());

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

export async function connect() {
  const ws = new WebSocket(await findPage());
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new SendError('off')); });
  const waiting = new Map();
  let id = 0;
  ws.onmessage = m => {
    const d = JSON.parse(m.data), w = waiting.get(d.id);
    if (!w) return;
    waiting.delete(d.id);
    d.error ? w.no(new Error(d.error.message)) : w.ok(d.result);
  };
  const cmd = (method, params = {}) => new Promise((ok, no) => {
    waiting.set(++id, { ok, no });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => no(new Error('timeout')), 20000).unref();
  });
  const run = async (fn, ...args) => {
    const r = await cmd('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true });
    if (r.exceptionDetails) throw new Error('page script failed');
    return r.result.value;
  };
  return { cmd, run, close: () => ws.close(), closed: () => ws.readyState > 1 };
}

// Runs inside Bionic's window. Only ever looks at the message box labelled with this chat's id.
const box = (id, action) => {
  // background chats keep their size but are invisible
  const seen = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }); };
  const all = [...document.querySelectorAll('[data-bionic-session-composer]')].filter(e => e.dataset.bionicComposerSessionId === id && seen(e));
  if (all.length !== 1) return { found: all.length };
  const input = all[0].querySelector('[data-bionic-rich-text-input]'), button = all[0].querySelector('[data-bionic-composer-primary-action]');
  if (!input || !button) return { found: 0 };
  const label = button.getAttribute('aria-label'), ready = label === 'Send' && button.dataset.interaction === 'enabled';
  if (action === 'focus') input.focus();
  if (action === 'send' && ready) button.click();
  if (action === 'stop' && /^(interrupt|stop)/i.test(label ?? '')) button.click();
  // In a narrow window Bionic hides the model's name, but it is still there to read.
  const pick = all[0].querySelector('button[aria-label^="Model"]'), model = pick?.innerText.trim() || [...pick?.querySelectorAll('span') ?? []].filter(s => !s.querySelector('span') && s.textContent.trim()).map(s => s.textContent.trim()).join('\n');
  return { found: 1, model, aria: pick?.ariaLabel ?? '', photos: all[0].querySelectorAll('button[aria-label^="Remove image"],button[aria-label^="Remove file"]').length, text: input.innerText.replace(/\u200b|\ufeff/g, '').trim(), focused: input.contains(document.activeElement), label, ready };
};
const openChat = (project, id) => {
  const b = [...document.querySelectorAll('button[data-bionic-session-id]')].find(e => e.dataset.bionicSessionLocation === `local:${project}:${id}`);
  if (b) b.click();
  return !!b;
};
export const boxIds = () => [...document.querySelectorAll('[data-bionic-session-composer]')].map(e => e.dataset.bionicComposerSessionId);
// The one empty chat in view, or null. With an id: whether that chat is empty. With alone: only when no other chat is beside it.
export const emptyChat = (id, alone) => {
  const seen = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }); };
  const all = [...document.querySelectorAll('[data-bionic-session-composer]')].filter(e => seen(e) && (!id || e.dataset.bionicComposerSessionId === id));
  const b = all.filter(e => { const pane = e.closest('[data-bionic-session-tab-pane]'); return pane && !pane.querySelector('[data-bionic-session-transcript-item-id]') && !e.querySelector('[data-bionic-rich-text-input]')?.innerText.replace(/[\u200b\ufeff]/g, '').trim(); });
  return b.length === 1 && (!alone || all.length === 1) ? b[0].dataset.bionicComposerSessionId : null;
};
// With a project's name, the chat starts in that project.
const clickNew = name => { const b = name ? [...document.querySelectorAll('button')].find(b => b.ariaLabel === 'Create session in ' + name) : document.querySelector('button[aria-label="New Chat"]'); if (b) b.click(); return !!b; };
// Files are handed to the page in pieces, then pasted like files copied on the PC.
const piece = (part, first) => { window.__phoneFile = (first ? '' : window.__phoneFile ?? '') + part; };
const keepPiece = (name, type) => { (window.__phoneFiles ??= []).push(new File([Uint8Array.from(atob(window.__phoneFile), c => c.charCodeAt(0))], name, { type })); delete window.__phoneFile; };
const dropPieces = () => { delete window.__phoneFile; delete window.__phoneFiles; };
const paste = id => {
  const input = [...document.querySelectorAll('[data-bionic-session-composer]')].find(e => e.dataset.bionicComposerSessionId === id).querySelector('[data-bionic-rich-text-input]');
  const data = new DataTransfer();
  for (const f of window.__phoneFiles ?? []) data.items.add(f);
  delete window.__phoneFiles;
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
};
const tight = s => s.replace(/\s+/g, '');
const showMore = () => { const b = [...document.querySelectorAll('aside[aria-label="Projects and chats"] button')].filter(b => b.innerText.trim() === 'Show more'); b.forEach(x => x.click()); return b.length; };

let queue = Promise.resolve();
// allowed(model text) says whether that chat's model is the one in memory
export function sendMessage(project, id, text, photos = [], allowed = () => true) { return (queue = queue.catch(() => {}).then(() => deliver(project, id, text, photos, allowed))); }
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
      if (!whileWorking && /^(interrupt|stop)/i.test(s.label ?? '')) throw new SendError('busy');
      return await work(c, id);
    } finally {
      await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
      c.close();
    }
  }));
}
export async function stopChat(project, id) {
  const c = await connect();
  try {
    const s = await reveal(c, project, id);
    if (!/^(interrupt|stop)/i.test(s.label ?? '')) throw new SendError('notrunning');
    await c.run(box, id, 'stop');
    for (let i = 0; i < 25; i++) { await wait(200); if ((await c.run(box, id)).label === 'Send') return true; }
    throw new SendError('unsure');
  } finally { c.close(); }
}

async function deliver(project, id, text, photos, allowed) {
  const c = await connect();
  try {
    if (id === 'new') { id = await openNew(c); await wait(500); }
    await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
    let s = await reveal(c, project, id);
    if (s.label !== 'Send') throw new SendError('busy');
    if (elsewhere(s.aria)) throw new SendError('elsewhere'); // it would load a model on another computer
    if (!allowed(s.model)) throw new SendError('othermodel');
    if (s.text || s.photos) throw new SendError('draft'); // never overwrite something typed on the PC
    s = await c.run(box, id, 'focus');
    if (!s.focused) throw new SendError('notopen');
    let label = ''; // Bionic shows each photo as a small name inside the message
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
    if (tight(s.text ?? '') !== tight(label + text)) throw new SendError('mismatch'); // leave it for the person to look at
    if (!s.ready) throw new SendError('busy');
    await c.run(box, id, 'send');
    for (let i = 0; i < 25; i++) { await wait(200); s = await c.run(box, id); if (s.found === 1 && !s.text && !s.photos) return id; }
    throw new SendError('unsure');
  } finally {
    await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    c.close();
  }
}
