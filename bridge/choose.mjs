// Changes a chat's model or thinking level by using Bionic's own menu, then checks that the change stuck.
import { withChat, SendError, boxIds, emptyChat, remote } from './sender.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
const state = id => { const b = modelBtn(boxOf(id)), w = leaves(b); return { model: w[0] ?? '', level: T.levels[w[1]] ?? w[1] ?? '', title: b?.title ?? '', aria: b?.ariaLabel ?? '' }; };
const spot = (kind, id, want, quant) => {
  const menu = [...document.querySelectorAll('[role=dialog]')].find(d => is(d.ariaLabel, 'Choose a model')), text = e => e.innerText.trim();
  const e = kind === 'button' ? modelBtn(boxOf(id))
    : kind === 'local' ? [...menu?.querySelectorAll('[role=tab]') ?? []].find(t => is(t.ariaLabel || t.innerText, 'Local'))
    : kind === 'model' ? (all => all.find(x => quant && text(x).split('\n').slice(1).includes(quant)) ?? all[0])([...menu?.querySelectorAll('[data-bionic-model-picker-option]') ?? []].filter(x => !starts(x.ariaLabel, 'Remote') && text(x).split('\n')[0] === want))
    : kind === 'levels' ? menu?.querySelector('[data-bionic-reasoning-trigger]')
    : [...document.querySelectorAll('[data-bionic-reasoning-content] [role=menuitem]')].find(x => is(text(x).split('\n')[0], want));
  if (!e) return null;
  e.scrollIntoView({ block: 'nearest' });
  const r = e.getBoundingClientRect();
  return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null;
};
const menuOpen = () => !!document.querySelector('[data-bionic-reasoning-content]') || [...document.querySelectorAll('[role=dialog]')].some(d => is(d.ariaLabel, 'Choose a model'));

/** model: the name in Bionic's menu. quant: tells two downloads of the same model apart. */
export const setChat = (project, id, { model, quant, level }) => withChat(project, id, async (c, first) => {
  let chatId = first;
  // Bionic can swap an empty chat for a new one, with a new id, when its settings change. Only an empty chat may be followed this way.
  const wasEmpty = await c.run(emptyChat, first) === first;
  const now = async () => {
    if (wasEmpty && !(await c.run(boxIds)).includes(chatId)) chatId = await c.run(emptyChat) ?? chatId;
    return c.run(state, chatId);
  };
  const click = async (kind, want, quant) => {
    let p;
    for (let i = 0; i < 12 && !(p = await c.run(spot, kind, chatId, want, quant)); i++) await wait(120);
    if (!p) return false;
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await c.cmd('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
    await wait(200);
    return true;
  };
  // The same name can also be offered by another computer, or in another size, so that is checked too.
  const right = s => s.model === model && !remote(s.aria) && (!quant || s.title.includes(quant));
  const until = async test => { for (let i = 0; i < 15; i++) { if (test(await now())) return true; await wait(120); } return false; };
  try {
    if (model && !right(await now())) {
      if (!await click('button') || !await click('local') || !await click('model', model, quant) || !await until(right)) throw new SendError('nochoice');
    }
    if (level && (await now()).level !== level) {
      if (!await c.run(menuOpen)) await click('button');
      if (!await click('levels') || !await click('level', level)) throw new SendError('nolevel');
      if (!await until(s => s.level === level) && !(level === 'Off' && !(await now()).level)) throw new SendError('nolevel');
    }
    const { model: m, level: l } = await now();
    return { model: m, level: l, id: chatId };
  } finally {
    for (let i = 0; i < 4 && await c.run(menuOpen).catch(() => false); i++) {
      for (const type of ['keyDown', 'keyUp']) await c.cmd('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => {});
      await wait(200);
    }
  }
});
