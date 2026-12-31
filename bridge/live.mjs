// Watches Bionic's own window: the answer being written, what the model is doing, and questions waiting for you.
import crypto from 'node:crypto';
import { connect, queued, SendError } from './sender.mjs';

let link = null, opening = null, retryAt = 0;
async function page() {
  if (link && !link.closed()) return link;
  if (Date.now() < retryAt) throw new SendError('off');
  opening ??= connect().then(c => { link = c; return c; }, e => { retryAt = Date.now() + 3000; throw e; }).finally(() => { opening = null; });
  return opening;
}

// ---- these run inside Bionic's window and only read it, except "answer" ----
export const readAsk = root => {
  const g = root?.querySelector('[role=group][aria-labelledby]');
  if (!g) return null;
  const choices = [...g.querySelectorAll('button')].filter(b => !b.ariaLabel && !b.title && b.innerText.trim() && !is(b.innerText, 'Submit')), body = choices[0]?.getAttribute('aria-describedby');
  const text = ((body && document.getElementById(body)) || g).innerText.trim(), names = choices.map(b => b.innerText.trim()), command = fits(text, 'run');
  // Which choice allows, and which refuses, in any language. Only a choice that says exactly that counts, and only when there is one of each kind: anything else is shown with its own words.
  const only = test => { const at = names.flatMap((n, i) => test(n) ? [i] : []); return at.length === 1 ? at[0] : -1; };
  const yes = only(n => is(n, 'Yes', 'Allow')), no = only(n => is(n, 'No') || fits(n, 'no') != null || /^No\b/.test(n)), clear = yes !== no;
  const it = {
    title: g.querySelector('h2')?.innerText.trim() ?? 'Bionic has a question',
    text, ...(command ? { command } : {}),
    yes: clear ? yes : -1, no: clear ? no : -1,
    folder: g.querySelector('button[title]')?.title ?? '',
    choices: !g.querySelector('input,textarea,select') && (body || choices.length < 6) ? names : [], // a form with fields is answered on the PC
  };
  // Every appearance of a question gets its own mark, so an answer only ever fits the one that was on the phone, also when the model asks the very same thing again.
  const marks = globalThis.__phoneAsks ??= new WeakMap(), words = JSON.stringify(it); let mark = marks.get(g);
  if (mark?.words !== words || mark.done) marks.set(g, mark = { words, id: Math.random().toString(36).slice(2) + Date.now().toString(36), ...(mark?.words === words ? { again: true } : {}) }); // done: it was answered, went away, and shows again
  return { ...it, turn: mark.id, ...(mark.again ? { again: true } : {}) };
};
const snap = id => {
  const box = boxOf(id);
  const pane = box?.closest('[data-bionic-session-tab-pane]');
  if (!pane) return null;
  const kids = n => [...n.childNodes].map(inline).join('');
  const inline = n => {
    if (n.nodeType === 3) return n.data.replace(/\s+/g, ' ');
    if (n.nodeType !== 1 || n.tagName === 'BUTTON' || n.tagName === 'svg' || n.getAttribute('aria-hidden') === 'true') return '';
    const t = n.tagName;
    if (t === 'BR') return '\n';
    if (t === 'CODE') return '`' + n.textContent + '`';
    if (t === 'STRONG' || t === 'B') return kids(n).trim() ? `**${kids(n)}**` : '';
    if (t === 'EM' || t === 'I') return kids(n).trim() ? `*${kids(n)}*` : '';
    if (t === 'A' && /^https:/.test(n.href)) return `[${kids(n)}](${n.href})`;
    return kids(n);
  };
  const block = (n, pad = '') => {
    if (n.nodeType === 3) return n.data.trim() ? n.data.trim() + '\n\n' : '';
    if (n.nodeType !== 1 || n.tagName === 'BUTTON' || n.tagName === 'svg') return '';
    const t = n.tagName, pre = t === 'PRE' ? n : null;
    if (pre) return '```' + (/language-([\w+#-]+)/.exec(pre.outerHTML)?.[1] ?? '') + '\n' + (pre.querySelector('code') ?? pre).textContent.replace(/\n$/, '') + '\n```\n\n';
    if (/^H[1-6]$/.test(t)) return '#'.repeat(+t[1]) + ' ' + kids(n).trim() + '\n\n';
    if (t === 'P') return pad + kids(n).trim() + '\n\n';
    if (t === 'HR') return '---\n\n';
    if (t === 'BLOCKQUOTE') return [...n.childNodes].map(c => block(c)).join('').trim().split('\n').map(l => '> ' + l).join('\n') + '\n\n';
    if (t === 'UL' || t === 'OL') return [...n.children].map((li, i) => {
      const nested = [...li.children].filter(c => /^[UO]L$/.test(c.tagName)), own = [...li.childNodes].filter(c => !nested.includes(c));
      return pad + (t === 'OL' ? `${(n.start || 1) + i}. ` : '- ') + own.map(inline).join('').trim() + '\n' + nested.map(c => block(c, pad + '  ').replace(/\n+$/, '\n')).join('');
    }).join('') + '\n';
    if (t === 'TABLE') {
      const rows = [...n.querySelectorAll('tr')].map(r => '| ' + [...r.children].map(c => kids(c).trim().replace(/\|/g, '/')).join(' | ') + ' |');
      return rows.length ? [rows[0], '|' + ' --- |'.repeat(n.querySelector('tr').children.length), ...rows.slice(1)].join('\n') + '\n\n' : '';
    }
    return [...n.childNodes].map(c => block(c, pad)).join('');
  };
  const items = [...pane.querySelectorAll('[data-bionic-session-transcript-item-id]')];
  const draft = items.filter(e => /^draft-/.test(e.dataset.bionicSessionTranscriptItemId));
  const wait = items.find(e => e.dataset.bionicSessionTranscriptItemId === 'working');
  const label = box.querySelector('[data-bionic-composer-primary-action]')?.getAttribute('aria-label') ?? '';
  const text = draft.flatMap(e => [...e.querySelectorAll('[data-markdown=root]')]).map(e => block(e)).join('').trim();
  const saying = wait?.querySelector('span:not([aria-hidden]):not([role=status])')?.innerText.trim() || '';
  const pick = modelBtn(box), words = leaves(pick), read = fits(saying, 'reading') ?? (fits(saying, 'readingPlain') != null ? '' : null), shell = shellBtn(box)?.textContent.trim() ?? '';
  return {
    model: words[0] ?? '', level: T.levels[words[1]] ?? words[1] ?? '', title: pick?.title ?? '', aria: pick?.ariaLabel ?? '',
    working: stopping(label), text,
    doing: text ? 'Writing' : read != null ? ('Reading ' + read).trim() : draft.length ? 'Thinking' : '',
    ask: readAsk(box),
    shell: T.shells[shell] ?? shell,
    stopped: [...pane.querySelectorAll('button')].some(b => is(b.innerText, 'Continue') && T.w.Interrupted.some(w => b.parentElement.innerText.includes(w))),
    draft: !!typed(box.querySelector('[data-bionic-rich-text-input]')),
  };
};
const allAsks = () => [...document.querySelectorAll('[data-bionic-session-composer]')].map(b => ({ id: b.dataset.bionicComposerSessionId, ask: readAsk(b) })).filter(x => x.ask);
// One step of an answer. Every step first checks that the very question from the phone is still there.
export const press = (id, expected, choice, step) => {
  const box = boxOf(id), g = box?.querySelector('[role=group][aria-labelledby]');
  if (step === 'done') { const m = [...globalThis.__phoneAsksNow ?? []].find(x => x.expected === expected); if (m) { m.mark.done = true; globalThis.__phoneAsksNow.delete(m); } return 'ok'; }
  if (JSON.stringify(readAsk(box)) !== expected) return 'gone';
  const label = b => (b.innerText ?? '').trim() || b.ariaLabel || b.title || '', all = [...g.querySelectorAll('button')], shown = b => !b.getBoundingClientRect || b.getBoundingClientRect().width > 0;
  const choices = all.filter(b => !b.ariaLabel && !b.title && b.innerText.trim() && !is(b.innerText, 'Submit')), wanted = choices[choice];
  // Submit is usually part of the question. It may also be next to it, in the same message area, and it may show only a sign.
  const inside = all.filter(b => is(label(b), 'Submit')), near = inside.length ? inside : [...box.querySelectorAll?.('button') ?? []].filter(b => is(label(b), 'Submit') && shown(b)), submit = near.length === 1 ? near[0] : null;
  const grey = b => !!b.disabled || b.getAttribute('aria-disabled') === 'true';
  // true or false when the choice shows whether it is selected, null when it doesn't
  const picked = b => {
    for (const a of ['aria-checked', 'aria-pressed', 'aria-selected']) { const v = b.getAttribute(a); if (v === 'true' || v === 'false') return v === 'true'; }
    const s = b.getAttribute('data-state'); if (['checked', 'on', 'unchecked', 'off'].includes(s)) return s === 'checked' || s === 'on';
    const radio = b.querySelector?.('input[type=radio],input[type=checkbox]'); return radio ? radio.checked : null;
  };
  const now = choices.map(picked), selected = now.includes(null) ? 'unknown' : !now.includes(true) ? 'none' : now[choice] && now.filter(Boolean).length === 1 ? 'this' : 'other';
  // What a finger or mouse sends, because some buttons listen for more than a click.
  const tap = b => {
    if (typeof PointerEvent === 'function' && b.dispatchEvent) for (const [E, type, buttons] of [[PointerEvent, 'pointerdown', 1], [MouseEvent, 'mousedown', 1], [PointerEvent, 'pointerup', 0], [MouseEvent, 'mouseup', 0]]) b.dispatchEvent(new E(type, { bubbles: true, cancelable: true, composed: true, button: 0, buttons, detail: 1, ...(E === PointerEvent ? { pointerId: 1, pointerType: 'mouse', isPrimary: true } : {}) }));
    b.click();
  };
  const remember = () => { const l = globalThis.__phoneAsksNow ??= new Set(); if (l.size > 50) l.clear(); l.add({ expected, mark: globalThis.__phoneAsks.get(g) }); };
  if (step === 'look') return { selected, submit: !submit ? 'none' : grey(submit) ? 'grey' : 'ready' };
  if (!wanted) return 'gone';
  if (step === 'choose') { if (grey(wanted)) return 'grey'; if (!submit) remember(); tap(wanted); return 'ok'; }
  if (step === 'submit') { if (selected !== 'this' || !submit || grey(submit)) return 'not'; remember(); tap(submit); return 'ok'; } // looked at and pressed in one go, so nothing can change in between
  if (step === 'focus') { // for the Enter key, which only counts while this choice of this question has the focus
    const only = e => { if (e.key !== 'Enter') return; removeEventListener('keydown', only, true); if (document.activeElement !== wanted || JSON.stringify(readAsk(boxOf(id))) !== expected) { e.preventDefault(); e.stopImmediatePropagation(); } };
    wanted.focus(); if (document.activeElement !== wanted) return 'nofocus';
    addEventListener('keydown', only, true); setTimeout(() => removeEventListener('keydown', only, true), 1500); if (!submit) remember(); return 'ok';
  }
  if (step === 'renew') { const marks = globalThis.__phoneAsks, was = marks.get(g); marks.set(g, { words: was.words, id: Math.random().toString(36).slice(2) + Date.now().toString(36), again: true }); return 'ok'; }
  if (step === 'detail') { const words = g.querySelector('[contenteditable=true]'); words?.focus(); return words && words.contains(document.activeElement) ? 'ok' : 'nobox'; }
  return 'gone';
};

// Each of these needs readAsk next to it in the page.
const withAsk = fn => `(...a) => { const readAsk = ${readAsk}; return (${fn})(...a); }`, SNAP = withAsk(snap), ASKS = withAsk(allAsks), PRESS = withAsk(press);
export const keyOf = ask => crypto.createHash('sha256').update(JSON.stringify(ask)).digest('hex').slice(0, 32);
const withKey = ask => ask && { ...ask, key: keyOf(ask) };

let told = '';
const oops = e => { if (e.code !== 'off' && e.message !== told) { told = e.message; console.error('reading Bionic:', e.message); } };
export async function liveChat(id) {
  try { const s = await (await page()).run(SNAP, id); return s && { ...s, ask: withKey(s.ask) }; } catch (e) { oops(e); return null; }
}
export async function questions() {
  try { return (await (await page()).run(ASKS)).map(x => ({ id: x.id, ask: withKey(x.ask) })); } catch (e) { oops(e); return []; }
}
// Answers only the exact question the phone was showing: its words and its appearance are part of the key.
// If the phone lost the connection and asks again, an answer that already went through counts as done.
const answered = new Map();
export async function answer(id, key, choice, detail = '') {
  if (answered.has(key)) { const said = await answered.get(key).done; if (said && answered.get(key).choice === choice) return said; throw new SendError('changed'); }
  const mine = { choice };
  answered.set(key, mine);
  if (answered.size > 100) answered.delete(answered.keys().next().value);
  try { mine.done = queued(() => press1(id, key, choice, detail)); mine.done.catch(() => {}); return await mine.done; }
  catch (e) { answered.delete(key); throw e; }
}
/** Gives one answer. true: Bionic took it. 'nodetail': it did, but had no place for the words. Everything else is an error:
 * changed: another question, or answered elsewhere. nosubmit: nothing was allowed or refused. unsure: it was pressed, but the question is still there. */
export async function press1(id, key, choice, detail, link = page, most = 12000) {
  const c = await link(), s = await c.run(SNAP, id);
  if (!s?.ask || keyOf(s.ask) !== key || !s.ask.choices[choice]) throw new SendError('changed');
  const expected = JSON.stringify(s.ask), go = step => c.run(PRESS, id, expected, choice, step), wait = ms => new Promise(r => setTimeout(r, ms));
  const focused = async work => { await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: true }); try { return await work(); } finally { await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {}); } };
  const typeWords = () => focused(async () => { if (await go('detail') !== 'ok') return false; await c.cmd('Input.insertText', { text: detail }); return true; });
  let look = await go('look'), chosen = false, held = false, direct = false, submitted = false, passed = !detail, missing = 0, tries = 0;
  // A choice that a press didn't move the last time, or only marked, is chosen with the Enter key this time. Each answer from the phone chooses once.
  const byKey = s.ask.again || look.selected === 'this', choose = () => !byKey ? go('choose') : focused(async () => {
    const r = await go('focus'); if (r !== 'ok') return r === 'gone' ? r : go('choose');
    for (const type of ['keyDown', 'keyUp']) await c.cmd('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
    return 'ok';
  });
  if (look === 'gone') throw new SendError('changed');
  if (look.submit !== 'none' && look.selected === 'unknown') { report('its choices cannot be read'); throw new SendError('nosubmit'); } // never submit without knowing what is selected
  if (look.selected === 'this' && look.submit !== 'none') held = true; // selected already, for example by an earlier try
  else {
    direct = look.submit === 'none'; // then the choice itself may be the answer
    const r = await choose(); if (r === 'gone') throw new SendError('changed'); if (r === 'grey') throw new SendError('nosubmit'); chosen = true;
  }
  for (const until = Date.now() + most; Date.now() < until;) {
    await wait(200); look = await go('look');
    if (look === 'gone') { // answered, unless it only blinks
      const cur = await c.run(SNAP, id);
      if (!cur?.ask && ++missing < 2) continue;
      if (cur?.ask && JSON.stringify(cur.ask) === expected) continue;
      if (!submitted && !(direct && chosen)) throw new SendError('changed'); // it went away without us
      await go('done'); return passed ? true : 'nodetail';
    }
    missing = 0;
    if (submitted) continue;
    if (look.submit !== 'none') direct = false; // it wants Submit after all
    if (look.selected === 'this') held = true;
    else if (held && look.submit !== 'none') throw new SendError('changed'); // someone chose something else meanwhile
    if (look.selected !== 'this') continue;
    if (!passed && tries++ < 8) { passed = await typeWords(); continue; } // its box may take a moment to open
    if (look.submit === 'ready' && await go('submit') === 'ok') submitted = true;
  }
  const allowsOr = choice === s.ask.yes ? 'allow' : choice === s.ask.no ? 'refuse' : `choice ${choice + 1}`;
  report(`${allowsOr} of ${s.ask.choices.length}, selected: ${look.selected}, submit: ${submitted ? 'pressed' : look.submit}`);
  if (!submitted && (look.selected === 'this' || look.submit !== 'none')) throw new SendError('nosubmit'); // at most selected, so nothing was answered
  await go('renew'); // it was pressed once. If it is still there, that takes a new answer: a late repeat of this one must not count for it
  throw new SendError('unsure');
}
const report = how => console.error(`${new Date().toLocaleTimeString()}  Bionic still shows a question that was answered from the phone (${how})`); // nothing of the question itself
