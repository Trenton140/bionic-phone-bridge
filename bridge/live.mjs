// Watches Bionic's own window: the answer being written, what the model is doing, and questions waiting for you.
import crypto from 'node:crypto';
import { connect, SendError } from './sender.mjs';

let link = null, opening = null, retryAt = 0;
async function page() {
  if (link && !link.closed()) return link;
  if (Date.now() < retryAt) throw new SendError('off');
  opening ??= connect().then(c => { link = c; return c; }, e => { retryAt = Date.now() + 3000; throw e; }).finally(() => { opening = null; });
  return opening;
}

// ---- these run inside Bionic's window and only read it, except "answer" ----
const readAsk = root => {
  const g = root?.querySelector('[role=group][aria-labelledby]');
  if (!g) return null;
  const choices = [...g.querySelectorAll('button')].filter(b => !b.ariaLabel && !b.title && b.innerText.trim() && b.innerText.trim() !== 'Submit'), body = choices[0]?.getAttribute('aria-describedby');
  return {
    title: g.querySelector('h2')?.innerText.trim() ?? 'Bionic has a question',
    text: ((body && document.getElementById(body)) || g).innerText.trim(),
    folder: g.querySelector('button[title]')?.title ?? '',
    choices: !g.querySelector('input,textarea,select') && (body || choices.length < 6) ? choices.map(b => b.innerText.trim()).filter(Boolean) : [], // a form with fields is answered on the PC
  };
};
const snap = (id, readAskSource) => {
  const readAsk = (0, eval)(`(${readAskSource})`);
  const box = [...document.querySelectorAll('[data-bionic-session-composer]')].find(e => e.dataset.bionicComposerSessionId === id);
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
  const words = [...box.querySelector('button[aria-label^="Model"]')?.querySelectorAll('span') ?? []].filter(s => !s.querySelector('span') && s.innerText.trim()).map(s => s.innerText.trim());
  return {
    model: words[0] ?? '', level: words[1] ?? '',
    working: /^(interrupt|stop)/i.test(label), text,
    doing: text ? 'Writing' : /^Processing prompt/.test(saying) ? saying.replace('Processing prompt', 'Reading') : draft.length ? 'Thinking' : '',
    ask: readAsk(box),
    shell: box.querySelector('[aria-label="Shell mode"]')?.textContent.trim() ?? '',
    stopped: [...pane.querySelectorAll('button')].some(b => b.innerText.trim() === 'Continue' && /Interrupted/.test(b.parentElement.innerText)),
    draft: !!box.querySelector('[data-bionic-rich-text-input]')?.innerText.replace(/[\u200b\ufeff]/g, '').trim(),
  };
};
const allAsks = readAskSource => {
  const readAsk = (0, eval)(`(${readAskSource})`);
  return [...document.querySelectorAll('[data-bionic-session-composer]')].map(b => ({ id: b.dataset.bionicComposerSessionId, ask: readAsk(b) })).filter(x => x.ask);
};
const press = (id, expected, choice, step, readAskSource) => {
  const readAsk = (0, eval)(`(${readAskSource})`);
  const box = [...document.querySelectorAll('[data-bionic-session-composer]')].find(e => e.dataset.bionicComposerSessionId === id);
  if (JSON.stringify(readAsk(box)) !== expected) return 'gone';
  const g = box.querySelector('[role=group][aria-labelledby]'), all = [...g.querySelectorAll('button')];
  const submit = all.find(b => b.innerText.trim() === 'Submit'), detail = g.querySelector('[contenteditable=true]');
  if (step === 'choose') { if (!(submit && /^No/.test(readAsk(box).choices[choice]))) all.filter(b => !b.ariaLabel && !b.title && b.innerText.trim() && b !== submit)[choice].click(); return 'ok'; }
  if (step === 'detail') { detail?.focus(); return detail && detail.contains(document.activeElement) ? 'ok' : 'nobox'; }
  if (submit && !submit.disabled) submit.click();
  return 'waiting';
};

const source = String(readAsk);
const keyOf = ask => crypto.createHash('sha256').update(JSON.stringify(ask)).digest('hex').slice(0, 32);
const withKey = ask => ask && { ...ask, key: keyOf(ask) };

export async function liveChat(id) {
  try { const s = await (await page()).run(snap, id, source); return s && { ...s, ask: withKey(s.ask) }; } catch { return null; }
}
export async function questions() {
  try { return (await (await page()).run(allAsks, source)).map(x => ({ id: x.id, ask: withKey(x.ask) })); } catch { return []; }
}
// Answers only the exact question the phone was showing: the command text is part of the key.
// If the phone lost the connection and asks again, an answer that already went through counts as done.
const answered = new Map();
export async function answer(id, key, choice, detail = '') {
  if (answered.has(key)) { if (await answered.get(key).done && answered.get(key).choice === choice) return true; throw new SendError('changed'); }
  const mine = { choice };
  answered.set(key, mine);
  if (answered.size > 100) answered.delete(answered.keys().next().value);
  try { mine.done = press1(id, key, choice, detail); mine.done.catch(() => {}); return await mine.done; }
  catch (e) { answered.delete(key); throw e; }
}
async function press1(id, key, choice, detail) {
  const c = await page(), s = await c.run(snap, id, source);
  if (!s?.ask || keyOf(s.ask) !== key || !s.ask.choices[choice]) throw new SendError('changed');
  const expected = JSON.stringify(s.ask), go = step => c.run(press, id, expected, choice, step, source), wait = () => new Promise(r => setTimeout(r, 250));
  if (await go('choose') !== 'ok') throw new SendError('changed');
  await wait();
  if (detail) {
    await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
    try { if (await go('detail') === 'ok') { await c.cmd('Input.insertText', { text: detail }); await wait(); } }
    finally { await c.cmd('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {}); }
  }
  for (let i = 0; i < 16; i++) { if (await go('submit') === 'gone') return true; await wait(); }
  throw new SendError('unsure');
}
