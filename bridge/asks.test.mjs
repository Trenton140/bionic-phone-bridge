// Questions from Bionic: which choice allows, and what happens when Bionic takes the answer late or not at all.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyOf, press, press1, readAsk } from './live.mjs';
import { translations } from './lang.mjs';

const T = translations('', 'en');
const LIB = { is: (t, ...w) => w.some(k => T.w[k].includes((t ?? '').trim())), fits: (t, line) => { const m = new RegExp(T.re[line]).exec((t ?? '').trim()); return m && (m.slice(1).find(x => x != null) ?? ''); } };
/** Runs a function the way it runs in Bionic's window: with the shared helpers next to it. */
const inPage = (fn, names) => new Function(...Object.keys(names), `return (${fn})`)(...Object.values(names));

/** A question as Bionic shows it. submitAfter: how many times Submit is looked at before it can be pressed. Without it, a choice answers at once. */
function question({ title = 'Allow changes?', text = 'Allow the model to edit files in this folder: Garden?', choices, submitAfter = null, done = () => {} }) {
  let looked = 0, chosen = -1; const pressed = { submit: 0, choices: [] };
  const buttons = choices.map((name, i) => ({ innerText: name, ariaLabel: null, title: '', getAttribute: () => 'body', click() { pressed.choices.push(i); chosen = i; if (submitAfter == null) done(i); } }));
  const submit = submitAfter == null ? [] : [{ innerText: 'Submit', ariaLabel: null, title: '', getAttribute: () => null, get disabled() { return chosen < 0 || looked++ < submitAfter; }, click() { pressed.submit++; done(chosen); } }];
  const group = { innerText: text, querySelector: s => s === 'h2' ? { innerText: title } : null, querySelectorAll: () => [...buttons, ...submit] };
  return { root: { querySelector: s => s.startsWith('[role=group]') ? group : null }, pressed };
}
const document = { getElementById: () => null, activeElement: null };
const read = inPage(readAsk, { ...LIB, document });
/** Bionic's window with these questions, one after the other. late: how many looks an answered question stays on screen. */
function windowWith(list, late = 0) {
  let gone = 0, left = -1;
  const box = () => { if (left > 0) left--; else if (left === 0) { left = -1; gone++; } return list[gone]?.root ?? null; };
  let at = null; const act = inPage(press, { ...LIB, document, readAsk: read, boxOf: () => at });
  return { next: () => { left = late; }, link: async () => ({ cmd: async () => {}, run: async (code, id, ...a) => { at = box(); if (!a.length) return at && { ask: read(at) }; return at ? act(id, ...a) : 'gone'; } }) };
}

test('the allowing and the refusing choice are recognized, and never guessed', () => {
  const ask = (...choices) => { const { yes, no } = read(question({ choices }).root); return [yes, no]; };
  assert.deepEqual(ask('Yes', 'No, tell the agent to do something else'), [0, 1]);
  assert.deepEqual(ask('Allow', 'No, tell the agent to do something else'), [0, 1]);
  assert.deepEqual(ask('No', 'Allow'), [1, 0]);
  assert.deepEqual(ask('Allow this folder', 'Allow everything', 'No'), [-1, 2]); // close, but not the word itself
  assert.deepEqual(ask('Allow', 'Yes', 'No'), [-1, 2]); // two that allow: you choose by Bionic's own words
  assert.deepEqual(ask('Blue', 'Green'), [-1, -1]);
});

test('Submit that is grey at first is pressed once, as soon as it can be', async () => {
  const q = question({ choices: ['Allow', 'No, tell the agent to do something else'], submitAfter: 5, done: () => w.next() }), w = windowWith([q]);
  assert.equal(await press1('c1', keyOf(read(q.root)), 0, '', w.link), true);
  assert.deepEqual(q.pressed, { submit: 1, choices: [0] });
});

test('an answer that Bionic takes only after five seconds counts, and is given once', async () => {
  const q = question({ choices: ['Allow', 'No'], done: () => w.next() }), w = windowWith([q], 22), from = Date.now();
  assert.equal(await press1('c1', keyOf(read(q.root)), 0, '', w.link), true);
  assert.ok(Date.now() - from > 4000); assert.deepEqual(q.pressed.choices, [0]);
});

test('with two questions waiting, only the one that was on the phone is answered', async () => {
  const first = question({ choices: ['Allow', 'No'], text: 'Allow the model to edit files in this folder: Garden?', done: () => w.next() }), second = question({ choices: ['Allow', 'No'], text: 'Allow the model to read files in this folder: Recipes?' }), w = windowWith([first, second]);
  assert.equal(await press1('c1', keyOf(read(first.root)), 0, '', w.link), true);
  assert.deepEqual(first.pressed.choices, [0]); assert.deepEqual(second.pressed.choices, []);
  await assert.rejects(press1('c1', keyOf(read(first.root)), 0, '', w.link), e => e.code === 'changed'); // the old question can't answer the new one
  assert.deepEqual(second.pressed.choices, []);
});

test('the very same question asked twice needs two answers, and a late repeat of the first does not count for the second', async () => {
  const again = () => question({ choices: ['Allow', 'No'], done: () => w.next() }), first = again(), second = again(), w = windowWith([first, second]), one = read(first.root), two = read(second.root);
  assert.equal(one.text, two.text); assert.notEqual(keyOf(one), keyOf(two)); assert.equal(keyOf(read(first.root)), keyOf(one)); // the mark stays as long as the question does
  assert.equal(await press1('c1', keyOf(one), 0, '', w.link), true);
  await assert.rejects(press1('c1', keyOf(one), 0, '', w.link), e => e.code === 'changed'); assert.deepEqual(second.pressed.choices, []);
  assert.equal(await press1('c1', keyOf(two), 1, '', w.link), true); assert.deepEqual(second.pressed.choices, [1]);
});

test('a question that stays after an answer gets a new mark, so the old answer cannot be used again', async () => {
  const q = question({ choices: ['Allow', 'No'] }), w = windowWith([q]), before = read(q.root), quiet = console.error; console.error = () => {};
  try { await assert.rejects(press1('c1', keyOf(before), 0, '', w.link), e => e.code === 'unsure'); } finally { console.error = quiet; }
  const after = read(q.root); assert.equal(after.again, true); assert.notEqual(keyOf(after), keyOf(before));
  await assert.rejects(press1('c1', keyOf(before), 0, '', w.link), e => e.code === 'changed'); assert.deepEqual(q.pressed.choices, [0]);
});

test('it says apart whether nothing was answered, or whether that is not known', async () => {
  const grey = question({ choices: ['Allow', 'No'], submitAfter: Infinity }), stays = question({ choices: ['Allow', 'No'] }), quiet = console.error; console.error = () => {};
  try {
    await Promise.all([assert.rejects(press1('c1', keyOf(read(grey.root)), 0, '', windowWith([grey]).link), e => e.code === 'nosubmit'), assert.rejects(press1('c1', keyOf(read(stays.root)), 0, '', windowWith([stays]).link), e => e.code === 'unsure')]);
  } finally { console.error = quiet; }
  assert.equal(grey.pressed.submit, 0); assert.deepEqual(stays.pressed.choices, [0]);
});
