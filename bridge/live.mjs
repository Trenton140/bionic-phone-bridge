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
  const choices = [...g.querySelectorAll('button')].filter(b => b.closest('[role=group][aria-labelledby]') === g && !b.ariaLabel && !b.title && b.innerText.trim() && !is(b.innerText, 'Submit')), body = choices[0]?.getAttribute('aria-describedby');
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
  // A new question comes after the result of the one before it, so the mark also changes when something is added to the chat.
  const last = [...root.closest('[data-bionic-session-tab-pane]')?.querySelectorAll('[data-bionic-session-transcript-item-id]') ?? []].map(e => e.dataset.bionicSessionTranscriptItemId).filter(x => x !== 'working').at(-1) ?? '';
  const marks = globalThis.__phoneAsks ??= new WeakMap(), words = JSON.stringify(it); let mark = marks.get(g);
  if (mark?.words !== words || mark.last !== last || mark.done) marks.set(g, mark = { words, last, id: Math.random().toString(36).slice(2) + Date.now().toString(36), ...(mark?.words === words && (mark.done || mark.again) ? { again: true } : {}) }); // done: it was answered, went away, and shows again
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
/** One step of an answer, looked at and done in one go, so nothing can change in between.
 * The rule for every press: it is still the very question from the phone, the button is part of that question and of no other, and Submit is only pressed while the wanted choice, and no other, is selected. Otherwise nothing is pressed. */
export const press = (id, expected, choice, step, words) => {
  const box = boxOf(id), QUESTION = '[role=group][aria-labelledby]', g = box?.querySelector(QUESTION);
  if (step === 'done') { const l = globalThis.__phoneAsksNow, m = l?.get(expected); if (m) { m.done = true; l.delete(expected); } return 'ok'; }
  if (JSON.stringify(readAsk(box)) !== expected) { // 'still': only the chat went on, and the question that was pressed is still in its place
    const was = globalThis.__phoneAsksNow?.get(expected); return g && was?.g === g && globalThis.__phoneAsks.get(g)?.words === was.words ? 'still' : 'gone';
  }
  const own = b => b.closest(QUESTION) === g && !b.closest('[data-bionic-composer-primary-action],[data-bionic-rich-text-input]'); // in this question, and never the message box or its Send
  const says = b => is(b.innerText, 'Submit') || is(b.ariaLabel, 'Submit') || is(b.title, 'Submit'), all = [...g.querySelectorAll('button')].filter(own);
  const choices = all.filter(b => !b.ariaLabel && !b.title && b.innerText.trim() && !is(b.innerText, 'Submit')), wanted = choices[choice], submits = all.filter(says);
  // A Submit that is near but not in the question can't be shown to belong to it.
  const stray = [...box.querySelectorAll('button')].some(b => says(b) && !b.closest(QUESTION) && !b.closest('[data-bionic-composer-primary-action]'));
  const grey = b => !!b.disabled || b.getAttribute('aria-disabled') === 'true';
  // true or false when the choice shows whether it is selected, null when it doesn't
  const picked = b => {
    const said = ['aria-checked', 'aria-pressed', 'aria-selected'].map(a => b.getAttribute(a)).filter(v => v === 'true' || v === 'false').map(v => v === 'true');
    const s = b.getAttribute('data-state'); if (['checked', 'on', 'unchecked', 'off'].includes(s)) said.push(s === 'checked' || s === 'on');
    const radio = b.querySelector('input[type=radio],input[type=checkbox]'); if (radio) said.push(radio.checked);
    return said.length && said.every(x => x === said[0]) ? said[0] : null; // signs that contradict each other say nothing
  };
  const now = choices.map(picked), selected = now.includes(null) ? 'unknown' : !now.includes(true) ? 'none' : now[choice] && now.filter(Boolean).length === 1 ? 'this' : 'other';
  const submit = submits.length > 1 || !submits.length && stray ? 'unclear' : !submits.length ? 'none' : grey(submits[0]) ? 'grey' : 'ready';
  // What a finger or mouse sends, because some buttons listen for more than a click.
  const tap = b => {
    const l = globalThis.__phoneAsksNow ??= new Map(); if (l.size > 50) l.clear(); l.set(expected, Object.assign(globalThis.__phoneAsks.get(g), { g }));
    const same = () => b.isConnected && JSON.stringify(readAsk(boxOf(id))) === expected; // looked at before each of them: the first may have answered it already, and the next question can be in its place at once
    if (typeof PointerEvent === 'function') for (const [E, type, buttons] of [[PointerEvent, 'pointerdown', 1], [MouseEvent, 'mousedown', 1], [PointerEvent, 'pointerup', 0], [MouseEvent, 'mouseup', 0]]) if (!same()) return 'ok'; else b.dispatchEvent(new E(type, { bubbles: true, cancelable: true, composed: true, button: 0, buttons, detail: 1, ...(E === PointerEvent ? { pointerId: 1, pointerType: 'mouse', isPrimary: true } : {}) }));
    if (same()) b.click(); return 'ok';
  };
  if (step === 'look') return { selected, submit };
  if (step === 'renew') { const marks = globalThis.__phoneAsks, was = marks.get(g); marks.set(g, { ...was, id: Math.random().toString(36).slice(2) + Date.now().toString(36), again: true }); return 'ok'; }
  if (!wanted || wanted.innerText.trim() !== JSON.parse(expected).choices[choice]) return 'gone';
  if (step === 'choose') return submit === 'unclear' || submit !== 'none' && selected === 'unknown' || grey(wanted) ? 'not' : tap(wanted);
  if (step === 'submit') return submit === 'ready' && selected === 'this' ? tap(submits[0]) : 'not';
  if (step === 'words') { // typed in the same go, and read back from the question's own box
    const own1 = [...g.querySelectorAll('[contenteditable=true]')].filter(own), room = own1.length === 1 ? own1[0] : null, plain = x => (x ?? '').replace(/[\s\u200b\ufeff]+/g, ' ').trim();
    if (selected !== 'this' && submit !== 'none' || !room) return 'nobox';
    if (plain(room.innerText)) return plain(room.innerText) === plain(words) ? 'ok' : 'full'; // something is written there already
    room.focus(); if (document.activeElement !== room) return 'nobox';
    try { document.execCommand('insertText', false, words); } catch { return 'nobox'; }
    return plain(room.innerText) === plain(words) ? 'ok' : plain(room.innerText) ? 'full' : 'nobox';
  }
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
/** Gives one answer. true: Bionic took it. 'nodetail': it did, but without the words, because their place couldn't be found. Everything else is an error:
 * changed: another question, or answered elsewhere. nosubmit: nothing was allowed or refused. unsure: it was pressed, but the question is still there. */
export async function press1(id, key, choice, detail, link = page, most = 12000) {
  const c = await link(), s = await c.run(SNAP, id);
  if (!s?.ask || keyOf(s.ask) !== key || !s.ask.choices[choice]) throw new SendError('changed');
  const expected = JSON.stringify(s.ask), go = (step, words) => c.run(PRESS, id, expected, choice, step, words), wait = ms => new Promise(r => setTimeout(r, ms));
  const type = async () => { await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: true }); try { return await go('words', detail); } finally { await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {}); } };
  const stop = (code, how) => { report(`${choice === s.ask.yes ? 'allow' : choice === s.ask.no ? 'refuse' : `choice ${choice + 1}`} of ${s.ask.choices.length}, ${how}`); throw new SendError(code); };
  let seen; const state = l => `selected: ${l.selected}, submit: ${l.submit}`;
  let look = await go('look'), tapped = 0, held = false, submitted = false, passed = !detail, missing = 0, tries = 0;
  if (typeof look === 'string') throw new SendError('changed');
  if (look.submit !== 'none' && look.selected === 'this') held = true; // selected already, for example by an earlier try
  else { // the choice, once. Without a Submit it may be the answer itself
    const r = await go('choose'); if (r === 'gone') throw new SendError('changed'); if (r !== 'ok') stop('nosubmit', state(look));
    tapped = Date.now();
  }
  let direct = look.submit === 'none';
  for (const until = Date.now() + most; Date.now() < until;) {
    await wait(200); look = await go('look');
    if (look === 'gone') { // answered, unless it only blinks
      const cur = await c.run(SNAP, id);
      if (!cur?.ask && ++missing < 2) continue;
      if (cur?.ask && JSON.stringify(cur.ask) === expected) continue;
      if (!submitted && !(direct && Date.now() - tapped < 6000)) throw new SendError('changed'); // it went away without us, or too long after the tap to say so
      await go('done'); return passed ? true : 'nodetail';
    }
    missing = 0;
    if (look === 'still') { if (submitted || direct) continue; throw new SendError('changed'); }
    seen = look; if (submitted) continue;
    if (look.submit !== 'none') direct = false; // it wants Submit after all
    if (look.selected === 'this') held = true;
    else if (held && !direct) throw new SendError('changed'); // someone chose something else meanwhile
    if (look.submit === 'unclear') stop('nosubmit', state(look));
    if (look.selected !== 'this') continue;
    if (!passed && tries < 8) { // the place for the words may take a moment to open
      tries++; const r = await type(); if (r === 'full') stop('nosubmit', 'other words are in its box'); if (r === 'ok') passed = true; continue;
    }
    if (look.submit === 'ready' && await go('submit') === 'ok') submitted = true;
  }
  if (!submitted && !direct) stop('nosubmit', state(seen)); // at most selected, so nothing was answered
  seen ??= { selected: 'unknown', submit: 'unknown' };
  await go('renew'); // it was pressed once. If it is still there, that takes a new answer: a late repeat of this one must not count for it
  stop('unsure', state(seen) + (submitted ? ', pressed' : ''));
}
const report = how => console.error(`${new Date().toLocaleTimeString()}  Bionic still shows a question that was answered from the phone (${how})`); // nothing of the question itself
