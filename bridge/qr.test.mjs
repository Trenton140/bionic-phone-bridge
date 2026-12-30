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
  for (const line of lines) assert.match(line, new RegExp(`^[ ▀▄█]{${rows.length + 4}}$`)); // block characters only
});

test('the same text always gives the same matrix', () => {
  assert.deepEqual(qr('deterministic'), qr('deterministic'));
});

// ---- reads a code back like a scanner does, written from the standard and not from qr.mjs ----
// For versions 1 to 10 at level M: [error correction bytes in a block, [blocks, data bytes], ...], and where the small squares are.
const PLAN = [, [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]], [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]]];
const SQUARES = [, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const MASK = [(r, c) => (r + c) % 2, r => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2, (r, c) => r * c % 2 + r * c % 3, (r, c) => (r * c % 2 + r * c % 3) % 2, (r, c) => ((r + c) % 2 + r * c % 3) % 2];
const times = (a, b) => { let p = 0; for (; b; b >>= 1) { if (b & 1) p ^= a; a = a << 1 ^ (a & 128 ? 0x11d : 0); } return p; };
function scan(rows) {
  const n = rows.length, v = (n - 17) / 4, last = SQUARES[v].at(-1);
  const taken = (r, c) => r === 6 || c === 6 || r < 9 && (c < 9 || c > n - 9) || r > n - 9 && c < 9 || v > 6 && (r < 6 && c > n - 12 || c < 6 && r > n - 12)
    || SQUARES[v].some(y => SQUARES[v].some(x => !(y === 6 && (x === 6 || x === last) || x === 6 && y === last) && Math.abs(r - y) < 3 && Math.abs(c - x) < 3));
  const mask = [2, 3, 4].reduce((m, c) => m << 1 | rows[8][c], 0) ^ 0b101, bits = [];
  let up = true;
  for (let right = n - 1; right > 0; right -= 2, up = !up) { if (right === 6) right--; for (let i = 0; i < n; i++) for (const c of [right, right - 1]) { const r = up ? n - 1 - i : i; if (!taken(r, c)) bits.push(rows[r][c] !== (MASK[mask](r, c) === 0) ? 1 : 0); } }
  const bytes = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  const [ecc, ...groups] = PLAN[v], blocks = groups.flatMap(([many, size]) => Array.from({ length: many }, () => ({ size, all: [] }))); let at = 0;
  for (let i = 0; i < Math.max(...blocks.map(b => b.size)); i++) for (const b of blocks) if (i < b.size) b.all.push(bytes[at++]);
  for (let i = 0; i < ecc; i++) for (const b of blocks) b.all.push(bytes[at++]);
  assert.equal(at, bytes.length, 'every byte is used');
  for (const b of blocks) for (let i = 0, x = 1; i < ecc; i++, x = times(x, 2)) assert.equal(b.all.reduce((s, d) => times(s, x) ^ d, 0), 0, 'the error correction fits the data');
  const data = blocks.flatMap(b => b.all.slice(0, b.size)).map(b => b.toString(2).padStart(8, '0')).join(''), long = v < 10 ? 8 : 16;
  assert.equal(data.slice(0, 4), '0100', 'byte mode');
  const count = parseInt(data.slice(4, 4 + long), 2);
  return Buffer.from(Array.from({ length: count }, (_, i) => parseInt(data.slice(4 + long + i * 8, 12 + long + i * 8), 2))).toString('utf8');
}

test('a scanner reads back exactly what was put in, at every size', () => {
  for (const text of ['BIONICPHONE:1:ABCDE12345:192.168.1.20', 'BIONICPHONE:1:ABCDE12345:192.168.1.20,10.0.0.5:8789', 'é ✓ 日本', '']) assert.equal(scan(qr(text)), text);
  for (let n = 1; n <= 213; n++) { const text = Array.from({ length: n }, (_, i) => String.fromCharCode(33 + (i * 7 + n) % 90)).join(''); assert.equal(scan(qr(text)), text); }
});
