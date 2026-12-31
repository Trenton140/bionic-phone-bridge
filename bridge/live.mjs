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
  if (mark?.words !== words) marks.set(g, mark = { words, id: Math.random().toString(36).slice(2) + Date.now().toString(36) });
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
export const press = (id, expected, choice, step) => {
  const box = boxOf(id);
  if (JSON.stringify(readAsk(box)) !== expected) return 'gone';
  const g = box.querySelector('[role=group][aria-labelledby]'), all = [...g.querySelectorAll('button')];
  const submit = all.find(b => is(b.innerText, 'Submit')), detail = g.querySelector('[contenteditable=true]');
  if (step === 'choose' || step === 'insist') { if (step === 'insist' || !(submit && readAsk(box).no === choice)) all.filter(b => !b.ariaLabel && !b.title && b.innerText.trim() && b !== submit)[choice].click(); return 'ok'; }
  if (step === 'renew') { const marks = globalThis.__phoneAsks, was = marks.get(g); marks.set(g, { words: was.words, id: Math.random().toString(36).slice(2) + Date.now().toString(36), again: true }); return 'ok'; }
  if (step === 'detail') { detail?.focus(); return detail && detail.contains(document.activeElement) ? 'ok' : 'nobox'; }
  if (!submit) return 'none'; // the choice itself was the answer
  if (submit.disabled || submit.getAttribute('aria-disabled') === 'true') return 'notyet';
  submit.click(); return 'pressed';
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
export async function press1(id, key, choice, detail, link = page) {
  const c = await link(), s = await c.run(SNAP, id);
  if (!s?.ask || keyOf(s.ask) !== key || !s.ask.choices[choice]) throw new SendError('changed');
  const expected = JSON.stringify(s.ask), go = step => c.run(PRESS, id, expected, choice, step), wait = () => new Promise(r => setTimeout(r, 250));
  if (await go('choose') !== 'ok') throw new SendError('changed');
  await wait();
  let passed = !detail;
  if (detail) {
    await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
    try { if (await go('detail') === 'ok') { await c.cmd('Input.insertText', { text: detail }); passed = true; await wait(); } }
    finally { await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {}); }
  }
  // Submit can stay grey for a moment after a choice, longer when Bionic's window is behind others. It is pressed once, as soon as it can be.
  let submit = 'notyet';
  for (let i = 0; i < 48; i++) { // up to 12 seconds
    if (submit === 'notyet') { if (i === 6 && choice === s.ask.no) await go('insist'); submit = await go('submit'); } // refusing usually needs only Submit, but some questions want the choice itself, too
    await wait();
    const cur = await c.run(SNAP, id);
    if (!cur?.ask || JSON.stringify(cur.ask) !== expected) return passed ? true : 'nodetail';
  }
  console.error(`${new Date().toLocaleTimeString()}  Bionic still shows a question that was answered from the phone (${choice === s.ask.yes ? 'allow' : choice === s.ask.no ? 'refuse' : 'choice ' + (choice + 1)} of ${s.ask.choices.length}, submit: ${submit})`); // nothing of the question itself
  if (submit === 'notyet') throw new SendError('nosubmit');
  await go('renew'); // it was answered once. If it is still there, or the same one came again, that takes a new answer: a late repeat of this one must not count for it
  throw new SendError('unsure');
}
