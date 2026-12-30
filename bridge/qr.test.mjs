// Run with: node --test bridge/qr.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qr, asText } from './qr.mjs';

const sizeFor = text => qr(text).length; // qr() gives the rows of dark/light squares

test('picks the smallest version that fits, in byte mode at level M', () => {
  assert.equal(sizeFor('A'), 21); // version 1
  assert.equal(sizeFor('A'.repeat(14)), 21);
  assert.equal(sizeFor('A'.repeat(15)), 25); // version 2
  assert.equal(sizeFor('A'.repeat(26)), 25);
  assert.equal(sizeFor('A'.repeat(27)), 29); // version 3
  assert.equal(sizeFor('Bionic Phone pairing\nAddress: 192.168.1.20\nCode: AB12C-DE34F'), 33); // version 4
  assert.equal(sizeFor('A'.repeat(213)), 57); // version 10, the largest supported
  assert.throws(() => qr('A'.repeat(214))); // past version 10
  assert.equal(sizeFor(''), 21); // an empty payload still makes a valid version 1 code
});

test('finder patterns, timing and dark module are in place', () => {
  const modules = qr('HELLO WORLD'), size = modules.length;
  assert.equal(size, 21);
  for (const [r, c] of [[0, 0], [0, 6], [6, 0], [6, 6], [0, 14], [0, 20], [6, 14], [6, 20], [14, 0], [20, 0], [20, 6]]) assert.equal(modules[r][c], true, `finder corner (${r},${c})`);
  for (const [r, c] of [[1, 1], [5, 5], [1, 15], [19, 1]]) assert.equal(modules[r][c], false, `finder ring (${r},${c})`);
  // Timing: alternating, starting and ending dark.
  assert.deepEqual([8, 9, 10, 11, 12].map(c => modules[6][c]), [true, false, true, false, true]);
  assert.equal(modules[size - 8][8], true); // the dark module
});

test('both copies of the format information agree and are valid BCH codewords for level M', () => {
  const modules = qr('pairing test'), size = modules.length;
  const readFirst = () => {
    const bits = new Array(15);
    for (let i = 0; i <= 5; i++) bits[i] = modules[i][8];
    bits[6] = modules[7][8]; bits[7] = modules[8][8]; bits[8] = modules[8][7];
    for (let i = 9; i < 15; i++) bits[i] = modules[8][14 - i];
    return bits.reduce((v, b, i) => v | (b ? 1 << i : 0), 0);
  };
  const readSecond = () => {
    const bits = new Array(15);
    for (let i = 0; i <= 7; i++) bits[i] = modules[8][size - 1 - i];
    for (let i = 8; i < 15; i++) bits[i] = modules[size - 15 + i][8];
    return bits.reduce((v, b, i) => v | (b ? 1 << i : 0), 0);
  };
  const unmasked = readFirst() ^ 0x5412;
  assert.equal(readSecond(), readFirst());
  // The top two bits of the format data are the error-correction level: 00 for M.
  assert.equal(unmasked >>> 13, 0b00);
  // Dividing the 5-bit data by the generator polynomial must give back the stored remainder.
  let rem = unmasked >>> 10;
  for (let i = 0; i < 10; i++) rem = ((rem << 1) ^ (((rem >>> 9) & 1) * 0x537)) & 0x3ff;
  assert.equal(rem, unmasked & 0x3ff);
});

test('asText renders two rows of squares in each line, with a quiet zone', () => {
  const rows = qr('Bionic Phone pairing\nAddress: 192.168.1.20\nCode: AB12C-DE34F');
  const text = asText(rows);
  const lines = text.split('\n');
  assert.equal(lines.length, Math.ceil((rows.length + 4) / 2));
  for (const line of lines) assert.equal(line.length, rows.length + 4);
  assert.match(text, /^[ ▀▄█]+$/m); // block characters only, per line
});

test('the same text always gives the same matrix', () => {
  assert.deepEqual(qr('deterministic'), qr('deterministic'));
});
