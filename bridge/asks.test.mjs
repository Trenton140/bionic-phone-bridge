// Questions from Bionic: which choice allows, that only the chosen one is ever given, and what happens when Bionic takes it late or not at all.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyOf, press, press1, readAsk } from './live.mjs';
import { translations } from './lang.mjs';

const T = translations('', 'en');
const LIB = { is: (t, ...w) => w.some(k => T.w[k].includes((t ?? '').trim())), fits: (t, line) => { const m = new RegExp(T.re[line]).exec((t ?? '').trim()); return m && (m.slice(1).find(x => x != null) ?? ''); } };
/** Runs a function the way it runs in Bionic's window: with the shared helpers next to it. */
const inPage = (fn, names) => new Function(...Object.keys(names), `return (${fn})`)(...Object.values(names));
class Ev { constructor(type) { this.type = type; } }

const keys = new Set(), document = { getElementById: () => null, activeElement: null };
/** A question as Bionic shows it: a Cancel sign, choices that show whether they are selected, and sometimes Submit.
 * by: what a choice reacts to ('click', 'pointer', 'key', or 'nothing'). submit: 'none', 'inside', 'beside', 'later' (after a choice). grey: how long Submit stays grey, in ms. shows: whether the choices show what is selected. */
function question({ text = 'Allow the model to edit files in this folder: Garden?', choices = ['Allow', 'No, tell the agent to do something else'], by = 'click', submit = 'none', grey = 0, shows = true, selected = -1, field = false } = {}) {
  const q = { selected, given: null, presses: 0, words: '', open: true, at: 0 }, make = (o, attrs = {}) => ({ ariaLabel: null, title: '', disabled: false, getAttribute: k => attrs[k]?.() ?? null, dispatchEvent(e) { this.got?.(e.type); }, focus() { document.activeElement = this; }, ...o });
  const give = i => { q.given = { choice: i, words: q.words }; if (q.gone) q.gone(); else q.open = false; };
  const choose = i => { q.presses++; if (by === 'nothing') return; if (submit === 'none' && !q.twice) return give(i); if (q.twice && q.selected === i) return give(i); q.selected = i; q.at = Date.now(); };
  const buttons = choices.map((name, i) => make({ innerText: name, click() { if (by === 'click') choose(i); else if (by !== 'pointer') q.presses++; }, got(t) { if (by === 'pointer' && t === 'pointerdown') choose(i); }, enter() { choose(i); } }, { ...(shows ? { 'aria-pressed': () => String(q.selected === i) } : {}), 'data-state': () => 'closed' }));
  const send = make({ innerText: submit === 'beside' ? '' : 'Submit', ariaLabel: submit === 'beside' ? 'Submit' : null, click() { if (!this.disabled) give(q.selected); } });
  Object.defineProperty(send, 'disabled', { get: () => q.selected < 0 || Date.now() - q.at < grey });
  const cancel = make({ innerText: '', ariaLabel: 'Cancel', click() { throw new Error('Cancel was pressed'); } }), editor = { focus() { document.activeElement = editor; }, contains: x => x === editor };
  const has = () => submit === 'inside' || submit === 'later' && q.selected >= 0, group = { innerText: text, querySelector: s => s === 'h2' ? { innerText: 'Allow changes?' } : s.startsWith('[contenteditable') && field && q.selected === 1 ? editor : null, querySelectorAll: () => [cancel, ...buttons, ...(has() ? [send] : [])] };
  q.root = { querySelector: s => s.startsWith('[role=group]') && q.open ? group : null, querySelectorAll: () => [cancel, ...buttons, ...(has() || submit === 'beside' ? [send] : [])] };
  return q;
}
const read = inPage(readAsk, { ...LIB, document });
/** Bionic's window with this question in the chat. Runs what the bridge runs, and passes on keys to what has the focus. */
function show(q) {
  let now = q; const act = inPage(press, { ...LIB, document, readAsk: read, boxOf: () => now.root, PointerEvent: Ev, MouseEvent: Ev, addEventListener: (_, f) => keys.add(f), removeEventListener: (_, f) => keys.delete(f) });
  const cmd = async (what, a) => {
    if (what === 'Input.insertText') now.words += a.text;
    if (what !== 'Input.dispatchKeyEvent' || a.type !== 'keyDown') return;
    let stopped = false; for (const f of [...keys]) f({ key: 'Enter', preventDefault() { stopped = true; }, stopImmediatePropagation() {} }); if (!stopped) document.activeElement?.enter?.();
  };
  return { ask: () => read(now.root), next: x => { now = x; }, link: async () => ({ cmd, run: async (code, id, ...a) => a.length ? act(id, ...a) : { ask: read(now.root) } }) };
}
const quietly = async run => { const was = console.error; console.error = () => {}; try { return await run(); } finally { console.error = was; } };
const answer = (w, choice, words = '', key = keyOf(w.ask())) => quietly(() => press1('c1', key, choice, words, w.link, 4500).catch(e => e.code ?? Promise.reject(e)));

test('the allowing and the refusing choice are recognized, and never guessed', () => {
  const ask = (...choices) => { const { yes, no } = read(question({ choices }).root); return [yes, no]; };
  assert.deepEqual(ask('Yes', 'No, tell the agent to do something else'), [0, 1]);
  assert.deepEqual(ask('Allow', 'No, tell the agent to do something else'), [0, 1]);
  assert.deepEqual(ask('No', 'Allow'), [1, 0]);
  assert.deepEqual(ask('Allow this folder', 'Allow everything', 'No'), [-1, 2]); // close, but not the word itself
  assert.deepEqual(ask('Allow', 'Yes', 'No'), [-1, 2]); // two that allow: you choose by Bionic's own words
  assert.deepEqual(ask('Blue', 'Green'), [-1, -1]);
});

for (const [name, how] of Object.entries({ 'the choice is the answer': {}, 'the choice listens for the pointer': { by: 'pointer' }, 'Submit is in the question': { submit: 'inside' }, 'Submit is a sign beside the question': { submit: 'beside' }, 'Submit comes after the choice': { submit: 'later' }, 'Submit is grey for three seconds': { submit: 'inside', grey: 3000 } }))
  test('allowing and refusing give exactly that: ' + name, async () => {
    await Promise.all([0, 1].map(async choice => { const q = question(how), w = show(q); assert.equal(await answer(w, choice), true); assert.deepEqual([q.given.choice, q.presses], [choice, 1]); }));
  });

test('refusing refuses, also when the allowing choice was selected already', async () => {
  for (const submit of ['inside', 'beside']) for (const words of ['', 'Use the other folder']) {
    const q = question({ submit, selected: 0, field: true }), w = show(q);
    assert.equal(await answer(w, 1, words), true); assert.deepEqual(q.given, { choice: 1, words });
  }
});

test('nothing is submitted when the selection cannot be read, or is not the wanted one', async () => {
  const blind = question({ submit: 'inside', shows: false, selected: 0 }); assert.equal(await answer(show(blind), 1), 'nosubmit'); assert.deepEqual([blind.given, blind.presses], [null, 0]);
  const stuck = question({ submit: 'inside', by: 'nothing', selected: 0 }); assert.equal(await answer(show(stuck), 1), 'nosubmit'); assert.equal(stuck.given, null);
  const changed = question({ submit: 'inside', grey: 1500 }), w = show(changed), going = answer(w, 1); setTimeout(() => { changed.selected = 0; }, 700); // someone clicks Allow on the PC meanwhile
  assert.equal(await going, 'changed'); assert.equal(changed.given, null);
});

test('a press that did nothing is not called an answer, and the next one uses the Enter key', async () => {
  const q = question({ by: 'key' }), w = show(q), first = keyOf(w.ask());
  assert.equal(await answer(w, 0), 'unsure'); assert.equal(w.ask().again, true); assert.equal(q.given, null);
  assert.equal(await answer(w, 0, '', first), 'changed'); assert.equal(q.given, null); // a late repeat of the first answer
  assert.equal(await answer(w, 0), true); assert.equal(q.given.choice, 0);
});

test('a choice that wants a second press gets it with your next answer, not by itself', async () => {
  const q = question(); q.twice = true; const w = show(q);
  assert.equal(await answer(w, 0), 'nosubmit'); assert.deepEqual([q.given, q.presses], [null, 1]);
  assert.equal(await answer(w, 0), true); assert.equal(q.given.choice, 0);
});

test('with two questions waiting, only the one that was on the phone is answered', async () => {
  const first = question(), second = question({ text: 'Allow the model to read files in this folder: Recipes?' }), w = show(first), key = keyOf(w.ask()); first.gone = () => w.next(second);
  assert.equal(await answer(w, 0, '', key), true); assert.equal(await answer(w, 0, '', key), 'changed'); assert.deepEqual([second.given, second.presses], [null, 0]);
});

test('the very same question asked twice needs two answers', async () => {
  const first = question({ submit: 'inside' }), second = question({ submit: 'inside' }), w = show(first), one = w.ask(); first.gone = () => w.next(second);
  assert.equal(await answer(w, 0), true); const two = w.ask(); assert.equal(one.text, two.text); assert.notEqual(keyOf(one), keyOf(two));
  assert.equal(await answer(w, 0, '', keyOf(one)), 'changed'); assert.equal(second.presses, 0); assert.equal(await answer(w, 1), true); assert.equal(second.given.choice, 1);
});

test('a question that goes away and comes back can be answered again, and only counts as answered when it was', async () => {
  const q = question(), w = show(q), key = keyOf(w.ask()); assert.equal(await answer(w, 0), true);
  Object.assign(q, { open: true, given: null }); assert.notEqual(keyOf(w.ask()), key); assert.equal(await answer(w, 0, '', key), 'changed'); assert.equal(q.given, null);
  assert.equal(await answer(w, 1), true); assert.equal(q.given.choice, 1);
  const other = question({ submit: 'inside', grey: 5000 }), o = show(other), going = answer(o, 0); setTimeout(() => { other.open = false; }, 800); // answered on the PC before Submit could be pressed
  assert.equal(await going, 'changed'); assert.equal(other.given, null);
});

test('the Enter key does nothing when another question took the place meanwhile', async () => {
  const q = question({ by: 'key' }), w = show(q); assert.equal(await answer(w, 0), 'unsure');
  const newer = question({ by: 'key' }), key = keyOf(w.ask()), link = await w.link();
  const swapped = async () => ({ ...link, cmd: async (what, a) => { if (what === 'Input.dispatchKeyEvent' && a.type === 'keyDown') { w.next(newer); newer.root.querySelectorAll()[1].focus(); } return link.cmd(what, a); } });
  await quietly(() => press1('c1', key, 0, '', swapped, 1500).catch(() => {})); assert.equal(newer.given, null);
});
