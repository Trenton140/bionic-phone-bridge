// The other things you can do with a chat in Bionic: go back to a message, copy the chat up to an answer, continue one that was stopped, and choose how commands are approved.
import { withChat, SendError, boxIds, emptyChat } from './sender.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
// ---- these run inside Bionic's window ----
const inChat = (id, what, entry, last) => {
  const box = [...document.querySelectorAll('[data-bionic-session-composer]')].find(e => e.dataset.bionicComposerSessionId === id), pane = box?.closest('[data-bionic-session-tab-pane]');
  if (!pane) return 'nopane';
  if (what === 'text') return box.querySelector('[data-bionic-rich-text-input]').innerText.replace(/[\u200b\ufeff]/g, '').trim();
  if (what === 'count') return pane.querySelectorAll('[data-bionic-session-transcript-item-id]').length;
  if (what === 'top') { const i = pane.querySelector('[data-bionic-session-transcript-item-id]'); i?.scrollIntoView({ block: 'end' }); return i?.dataset.bionicSessionTranscriptItemId ?? ''; }
  const items = [...pane.querySelectorAll('[data-bionic-session-transcript-item-id]')].filter(e => e.dataset.bionicSessionTranscriptItemId.split(':')[0] === entry);
  const b = what === 'continue' ? [...pane.querySelectorAll('button')].filter(b => b.innerText.trim() === 'Continue' && /Interrupted/.test(b.parentElement.innerText)).at(-1)
    : items.map(e => e.querySelector(`button[aria-label="${what}"]`)).filter(Boolean).at(-1);
  if (!b) return 'missing';
  b.click();
  return 'ok';
};
const confirmRollback = yes => {
  const d = [...document.querySelectorAll('[role=dialog]')].find(d => /^Rollback to this message/.test(d.querySelector('h2')?.innerText ?? ''));
  if (!d) return 'none';
  const b = [...d.querySelectorAll('button')].find(b => b.innerText.trim() === (yes ? 'Rollback' : 'Cancel'));
  if (!b) return 'none';
  b.click();
  return 'ok';
};
const clearBox = id => {
  const i = [...document.querySelectorAll('[data-bionic-session-composer]')].find(e => e.dataset.bionicComposerSessionId === id)?.querySelector('[data-bionic-rich-text-input]');
  if (!i) return false;
  i.focus(); getSelection().selectAllChildren(i); return true;
};
const shellSpot = (id, want) => {
  const e = want ? [...document.querySelectorAll('[role=option]')].find(o => o.innerText.trim().split('\n')[0] === want)
    : [...document.querySelectorAll('[data-bionic-session-composer]')].find(e => e.dataset.bionicComposerSessionId === id)?.querySelector('[aria-label="Shell mode"]');
  if (!e) return null;
  e.scrollIntoView({ block: 'nearest' });
  const r = e.getBoundingClientRect();
  return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null;
};
const shellNow = id => [...document.querySelectorAll('[data-bionic-session-composer]')].find(e => e.dataset.bionicComposerSessionId === id)?.querySelector('[aria-label="Shell mode"]')?.textContent.trim() ?? '';

// Older messages aren't drawn until you scroll up to them.
async function pressOn(c, id, what, entry) {
  let r = await c.run(inChat, id, what, entry), top = '';
  for (let i = 0; i < 60 && r === 'missing'; i++) {
    const now = await c.run(inChat, id, 'top');
    await wait(250);
    r = await c.run(inChat, id, what, entry);
    if (now === top && i > 2) break; // reached the start
    top = now;
  }
  if (r !== 'ok') throw new SendError('nomessage');
}
// Takes the chat back to just before one of your messages. Bionic puts that message in its box; it is cleared, because the phone sends the new one.
export const rollBack = (project, id, entry) => withChat(project, id, async c => {
  if (await c.run(inChat, id, 'text')) throw new SendError('draft');
  await pressOn(c, id, 'Rollback and Edit', entry);
  let r = 'none';
  for (let i = 0; i < 20 && r === 'none'; i++) { await wait(150); r = await c.run(confirmRollback, true); }
  if (r !== 'ok') throw new SendError('nomessage');
  let words = '';
  for (let i = 0; i < 30 && !words; i++) { await wait(200); words = await c.run(inChat, id, 'text'); }
  await wait(300);
  if (await c.run(clearBox, id)) for (const type of ['keyDown', 'keyUp']) await c.cmd('Input.dispatchKeyEvent', { type, key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await wait(300);
  if (await c.run(inChat, id, 'text')) throw new SendError('draft');
  return words;
}, true);
// A new chat that has everything up to that answer. Gives its id.
export const fork = (project, id, entry) => withChat(project, id, async c => {
  const before = await c.run(boxIds);
  await pressOn(c, id, 'Fork', entry);
  for (let i = 0; i < 40; i++) { await wait(200); const made = (await c.run(boxIds)).find(x => !before.includes(x)); if (made) return made; }
  throw new SendError('unsure');
}, true);
export const carryOn = (project, id) => withChat(project, id, async c => { if (await c.run(inChat, id, 'continue') !== 'ok') throw new SendError('nomessage'); return true; });

export const SHELL = ['Off', 'Ask every time', 'Auto Review', 'Allow all'];
// Gives the chat's id too: Bionic swaps an empty chat for a new one, with a new id, when this changes.
export const setShell = (project, first, want) => withChat(project, first, async c => {
  let id = first;
  if (await c.run(shellNow, id) === want) return { shell: want, id };
  const before = await c.run(boxIds), wasEmpty = await c.run(emptyChat, first) === first;
  const now = async () => {
    const ids = await c.run(boxIds);
    if (wasEmpty && !ids.includes(id)) { const made = ids.filter(x => !before.includes(x)); id = made.length === 1 ? made[0] : await c.run(emptyChat) ?? id; }
    return c.run(shellNow, id);
  };
  const click = async p => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await c.cmd('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }); await wait(300); };
  const p = await c.run(shellSpot, id, '');
  if (!p) throw new SendError('notopen');
  await click(p);
  let o = null;
  for (let i = 0; i < 10 && !(o = await c.run(shellSpot, id, want)); i++) await wait(120);
  if (o) await click(o); else for (const type of ['keyDown', 'keyUp']) await c.cmd('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  for (let i = 0; i < 12; i++) { if (await now() === want) return { shell: want, id }; await wait(150); }
  throw new SendError('noshell');
}, true);
