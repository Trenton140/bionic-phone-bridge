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

const QUESTION = '[role=group][aria-labelledby]', document = { getElementById: () => null, activeElement: null, execCommand: (_, __, words) => { if (!document.activeElement?.write) return false; document.activeElement.write(words); return true; } };
/** A button or text field: which question it is in (of), and whether it belongs to the message box. */
const make = (o, attrs = {}) => ({ ariaLabel: null, title: '', disabled: false, isConnected: true, of: null, composer: false, getAttribute: k => attrs[k]?.() ?? null, dispatchEvent(e) { this.got?.(e.type); }, focus() { document.activeElement = this; }, querySelector: () => null, contains(x) { return x === this; }, closest(s) { return s === QUESTION ? this.of : s.includes('composer-primary-action') && this.composer ? this : null; }, ...o });
/** A question as Bionic shows it: a Cancel sign, choices that show whether they are selected, and sometimes Submit.
 * by: what a choice reacts to ('click', 'pointer', 'both' or 'nothing'). submit: 'none', 'inside', 'sign' (inside, without words), 'beside', 'twice', 'later' (after a choice). grey: how long Submit stays grey, in ms. shows: whether the choices show what is selected. */
function question({ text = 'Allow the model to edit files in this folder: Garden?', choices = ['Allow', 'No, tell the agent to do something else'], by = 'click', submit = 'none', grey = 0, shows = true, selected = -1, field = false } = {}) {
  const q = { selected, given: null, presses: 0, words: '', open: true, at: 0 }, give = i => { q.given = { choice: i, words: q.words }; if (q.gone) q.gone(); else q.open = false; };
  const choose = i => { q.presses++; if (by === 'nothing') return; if (submit === 'none' && !q.twice) return give(i); if (q.twice && q.selected === i) return give(i); q.selected = i; q.at = Date.now(); };
  const group = { innerText: text, querySelector: s => s === 'h2' ? { innerText: 'Allow changes?' } : null, querySelectorAll: s => s === 'button' ? [cancel, ...buttons, ...inside()] : field && q.selected === 1 ? [editor] : [] };
  const buttons = choices.map((name, i) => make({ of: group, innerText: name, click() { if (['click', 'both'].includes(by)) choose(i); else if (by === 'nothing') q.presses++; }, got(t) { if (['pointer', 'both'].includes(by) && t === 'pointerdown') choose(i); } }, { ...(shows ? { 'aria-pressed': () => String(q.selected === i) } : {}), 'data-state': () => 'closed' }));
  const press = () => { const s = make({ of: submit === 'beside' ? null : group, innerText: submit === 'sign' ? '' : 'Submit', ariaLabel: submit === 'sign' ? 'Submit' : null, click() { if (!this.disabled) give(q.selected); } }); Object.defineProperty(s, 'disabled', { get: () => q.selected < 0 || Date.now() - q.at < grey }); return s; }, sends = [press(), press()];
  const cancel = make({ of: group, innerText: '', ariaLabel: 'Cancel', click() { throw new Error('Cancel was pressed'); } }), editor = Object.defineProperty(make({ of: group, write(x) { q.words += x; } }), 'innerText', { get: () => q.words });
  const inside = () => ['inside', 'sign'].includes(submit) || submit === 'later' && q.selected >= 0 ? sends.slice(0, 1) : submit === 'twice' ? sends : [];
  return Object.assign(q, { group, all: () => [cancel, ...buttons, ...inside(), ...(submit === 'beside' ? sends.slice(0, 1) : [])] });
}
/** The message area of a chat with these questions, one above the other, and its message box with a draft. */
function area(...list) {
  const a = { sent: 0, items: ['one', 'working'] }, open = () => list.filter(q => q.open), send = make({ composer: true, innerText: a.word ?? '', ariaLabel: 'Send', click() { a.sent++; } });
  return Object.assign(a, { list, send, root: { querySelector: s => s === QUESTION ? open()[0]?.group ?? null : null, querySelectorAll: () => [...open().flatMap(q => q.all()), send], closest: () => ({ querySelectorAll: () => a.items.map(x => ({ dataset: { bionicSessionTranscriptItemId: x } })) }) } });
}
const readWith = lib => inPage(readAsk, { ...lib, document }), read = readWith(LIB);
/** Bionic's window with these questions in one chat. Runs what the bridge runs. */
function show(...list) {
  const a = area(...list), w = { a, lib: LIB, before: null, ask: () => readWith(w.lib)(a.root), next: x => { a.list.splice(0, a.list.length, x); }, link: async () => ({ cmd: async what => { if (/key|insertText/i.test(what)) throw new Error('nothing may be typed without a target'); }, run: async (code, id, ...x) => { w.before?.(x[2]); return x.length ? inPage(press, { ...w.lib, document, readAsk: readWith(w.lib), boxOf: () => a.root, PointerEvent: Ev, MouseEvent: Ev })(id, ...x) : { ask: w.ask() }; } }) };
  return w;
}
const quietly = async run => { const was = console.error; console.error = () => {}; try { return await run(); } finally { console.error = was; } };
const answer = (w, choice, words = '', key = keyOf(w.ask())) => quietly(() => press1('c1', key, choice, words, w.link, 4500).catch(e => e.code ?? Promise.reject(e)));

test('the allowing and the refusing choice are recognized, and never guessed', () => {
  const ask = (...choices) => { const { yes, no } = read(area(question({ choices })).root); return [yes, no]; };
  assert.deepEqual(ask('Yes', 'No, tell the agent to do something else'), [0, 1]);
  assert.deepEqual(ask('Allow', 'No, tell the agent to do something else'), [0, 1]);
  assert.deepEqual(ask('No', 'Allow'), [1, 0]);
  assert.deepEqual(ask('Allow this folder', 'Allow everything', 'No'), [-1, 2]); // close, but not the word itself
  assert.deepEqual(ask('Allow', 'Yes', 'No'), [-1, 2]); // two that allow: you choose by Bionic's own words
  assert.deepEqual(ask('Blue', 'Green'), [-1, -1]);
});

for (const [name, how] of Object.entries({ 'the choice is the answer': {}, 'the choice listens for the pointer': { by: 'pointer' }, 'Submit is in the question': { submit: 'inside' }, 'Submit is only a sign': { submit: 'sign' }, 'Submit comes after the choice': { submit: 'later' }, 'Submit is grey for three seconds': { submit: 'inside', grey: 3000 } }))
  test('allowing and refusing give exactly that: ' + name, async () => {
    await Promise.all([0, 1].map(async choice => { const q = question(how), w = show(q); assert.equal(await answer(w, choice), true); assert.deepEqual([q.given.choice, q.presses], [choice, 1]); }));
  });

test('refusing refuses, also when the allowing choice was selected already', async () => {
  for (const submit of ['inside', 'sign']) for (const words of ['', 'Use the other folder']) {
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

test('Submit counts only when it is in the question itself', async () => {
  for (const submit of ['beside', 'twice']) for (const choice of [0, 1]) { const q = question({ submit, selected: 0 }); assert.equal(await answer(show(q), choice), 'nosubmit'); assert.deepEqual([q.given, q.presses], [null, 0]); }
});

test('answering one of two questions in a chat never touches the other', async () => {
  for (const submit of ['none', 'inside']) for (const other of ['none', 'inside']) for (const choice of [0, 1]) {
    const first = question({ submit }), second = question({ submit: other, selected: 1 - choice, text: 'Do you want to run npm test?' }), w = show(first, second);
    assert.equal(await answer(w, choice), true); assert.equal(first.given.choice, choice); assert.deepEqual([second.given, second.presses, second.selected, w.a.sent], [null, 0, 1 - choice, 0]);
  }
  const stuck = question({ by: 'nothing' }), second = question({ submit: 'inside', selected: 0 }); assert.equal(await answer(show(stuck, second), 1), 'unsure'); assert.equal(second.given, null);
});

test('the message box is never sent, also in a language where Send and Submit are the same word', async () => {
  const lib = { ...LIB, is: (t, ...x) => x.some(k => (['Send', 'Submit'].includes(k) ? ['Envoyer'] : T.w[k]).includes((t ?? '').trim())) };
  for (const by of ['click', 'nothing']) for (const choice of [0, 1]) { const q = question({ by }), w = show(q); w.lib = lib; w.a.send.innerText = w.a.send.ariaLabel = 'Envoyer'; assert.equal(await answer(w, choice), by === 'click' ? true : 'unsure'); assert.equal(w.a.sent, 0); }
});

test('a press that did nothing is not called an answer, and a refusal after it still refuses', async () => {
  const q = question({ by: 'nothing' }), w = show(q), first = keyOf(w.ask());
  assert.equal(await answer(w, 0), 'unsure'); assert.equal(w.ask().again, true); assert.equal(q.given, null);
  assert.equal(await answer(w, 0, '', first), 'changed'); assert.equal(q.presses, 1); // a late repeat of the first answer
  const marked = question({ submit: 'inside', grey: 6000 }), m = show(marked); assert.equal(await answer(m, 0), 'nosubmit'); assert.equal(marked.selected, 0); marked.at = 0; // Allow is marked now, but wasn't given
  const later = question({ submit: 'inside', selected: 0 }); assert.equal(await answer(show(later), 1), true); assert.equal(later.given.choice, 1);
});

test('a choice that wants a second press gets it with your next answer, not by itself', async () => {
  const q = question(); q.twice = true; const w = show(q);
  assert.equal(await answer(w, 0), 'unsure'); assert.deepEqual([q.given, q.presses], [null, 1]);
  assert.equal(await answer(w, 0), true); assert.equal(q.given.choice, 0);
});

test('words for a refusal go into the box of the question, or back to you', async () => {
  const none = question({ submit: 'inside' }); assert.equal(await answer(show(none), 1, 'Use the other folder'), 'nodetail'); assert.deepEqual(none.given, { choice: 1, words: '' });
  const full = question({ submit: 'inside', field: true }); full.words = 'something else'; assert.equal(await answer(show(full), 1, 'Use the other folder'), 'nosubmit'); assert.equal(full.given, null);
});

test('a choice that reacts to the press and to the click never answers the next question as well', async () => {
  for (const choice of [0, 1]) { // the next question is there the moment the first one is answered, in a new place or with new words in the old one
    const first = question({ by: 'both' }), next = question({ by: 'both', text: 'Do you want to run npm test?' }), w = show(first); first.gone = () => { first.open = false; first.group.innerText = 'Do you want to run npm test?'; w.next(next); };
    assert.equal(await answer(w, choice), true); assert.deepEqual([first.given.choice, first.presses, next.presses, next.given], [choice, 1, 0, null]);
    const same = question({ by: 'both' }), s = show(same); same.gone = () => { same.group.innerText = 'Do you want to run npm test?'; }; assert.equal(await answer(s, choice), true); assert.equal(same.presses, 1);
  }
});

test('the same question in the same box, after something was added to the chat, is a new one', async () => {
  const q = question({ submit: 'inside' }), w = show(q), key = keyOf(w.ask()); w.a.items.splice(-1, 0, 'its result'); assert.notEqual(keyOf(w.ask()), key);
  assert.equal(await answer(w, 0, '', key), 'changed'); assert.deepEqual([q.given, q.presses], [null, 0]);
  const deaf = question({ by: 'nothing' }), d = show(deaf); setTimeout(() => d.a.items.splice(-1, 0, 'more'), 600); assert.equal(await answer(d, 0), 'unsure'); // the chat went on, but the question is still there
  const slow = question({ by: 'nothing' }), s = show(slow); setTimeout(() => s.a.items.splice(-1, 0, 'its result'), 300); setTimeout(() => { slow.open = false; }, 900); assert.equal(await answer(s, 0), true); // the chat went on just before the question left
  w.before = step => { if (step === 'submit') w.a.items.splice(-1, 0, 'another'); }; assert.equal(await answer(w, 0), 'changed'); assert.equal(q.given, null); // also right before Submit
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
