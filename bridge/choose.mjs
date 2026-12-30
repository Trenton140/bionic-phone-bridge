// Changes a chat's model or thinking level by using Bionic's own menu, then checks that the change stuck.
import { withChat, SendError, boxIds, emptyChat, remote } from './sender.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
const state = id => {
  const b = [...document.querySelectorAll('[data-bionic-session-composer]')].find(e => e.dataset.bionicComposerSessionId === id)?.querySelector('button[aria-label^="Model"]');
  const words = b ? [...b.querySelectorAll('span')].filter(s => !s.querySelector('span') && s.innerText.trim()).map(s => s.innerText.trim()) : [];
  return { model: words[0] ?? '', level: words[1] ?? '', aria: b?.ariaLabel ?? '' };
};
const spot = (kind, id, want) => {
  const menu = document.querySelector('[role=dialog][aria-label="Choose a model"]'), text = e => e.innerText.trim();
  const e = kind === 'button' ? [...document.querySelectorAll('[data-bionic-session-composer]')].find(x => x.dataset.bionicComposerSessionId === id)?.querySelector('button[aria-label^="Model"]')
    : kind === 'local' ? menu?.querySelector('[role=tab][aria-label="Local"]')
    : kind === 'model' ? [...menu?.querySelectorAll('[data-bionic-model-picker-option]') ?? []].find(x => !/^Remote/.test(x.ariaLabel ?? '') && text(x).split('\n')[0] === want)
    : kind === 'levels' ? menu?.querySelector('[data-bionic-reasoning-trigger]')
    : [...document.querySelectorAll('[data-bionic-reasoning-content] [role=menuitem]')].find(x => text(x) === want);
  if (!e) return null;
  e.scrollIntoView({ block: 'nearest' });
  const r = e.getBoundingClientRect();
  return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null;
};
const menuOpen = () => !!document.querySelector('[role=dialog][aria-label="Choose a model"],[data-bionic-reasoning-content]');

export const setChat = (project, id, { model, level }) => withChat(project, id, async (c, first) => {
  let chatId = first;
  // Bionic can swap an empty chat for a new one, with a new id, when its settings change. Only an empty chat may be followed this way.
  const wasEmpty = await c.run(emptyChat, first) === first;
  const now = async () => {
    if (wasEmpty && !(await c.run(boxIds)).includes(chatId)) chatId = await c.run(emptyChat) ?? chatId;
    return c.run(state, chatId);
  };
  const click = async (kind, want) => {
    let p;
    for (let i = 0; i < 12 && !(p = await c.run(spot, kind, chatId, want)); i++) await wait(120);
    if (!p) return false;
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await c.cmd('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
    await wait(200);
    return true;
  };
  const settled = async (what, want) => { for (let i = 0; i < 15; i++) { if ((await now())[what] === want) return true; await wait(120); } return false; };
  try {
    // the same name can also be offered by another computer, so that is checked too
    const right = s => s.model === model && !remote(s.aria);
    if (model && !right(await now())) {
      if (!await click('button') || !await click('local') || !await click('model', model)) throw new SendError('nochoice');
      if (!await settled('model', model) || remote((await now()).aria)) throw new SendError('nochoice');
    }
    if (level && (await now()).level !== level) {
      if (!await c.run(menuOpen)) await click('button');
      if (!await click('levels') || !await click('level', level)) throw new SendError('nolevel');
      if (!await settled('level', level) && !(level === 'Off' && !(await now()).level)) throw new SendError('nolevel');
    }
    const { aria, ...is } = await now();
    return { ...is, id: chatId };
  } finally {
    for (let i = 0; i < 4 && await c.run(menuOpen).catch(() => false); i++) {
      for (const type of ['keyDown', 'keyUp']) await c.cmd('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => {});
      await wait(200);
    }
  }
});
