// Draws a QR code: bytes, error correction M, versions 1 to 10. Gives rows of true (dark) and false.
const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26], BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x = x << 1 ^ (x & 128 ? 0x11d : 0); }
const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;
const raw = v => { let n = (16 * v + 128) * v + 64; if (v >= 2) { const a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v >= 7) n -= 36; } return n >> 3; };
function remainder(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) { const next = new Array(gen.length + 1).fill(0); gen.forEach((g, k) => { next[k] ^= g; next[k + 1] ^= mul(g, EXP[i]); }); gen = next; }
  const out = new Array(n).fill(0);
  for (const b of data) { const f = b ^ out.shift(); out.push(0); for (let k = 0; k < n; k++) out[k] ^= mul(gen[k + 1], f); }
  return out;
}
export function qr(text) {
  const bytes = [...Buffer.from(text, 'utf8')];
  let v = 1;
  const room = v => raw(v) - ECC[v] * BLOCKS[v];
  while (v <= 10 && room(v) * 8 < 4 + (v < 10 ? 8 : 16) + bytes.length * 8) v++;
  if (v > 10) throw new Error('too long for a QR code');
  const bits = [], put = (x, n) => { for (let i = n - 1; i >= 0; i--) bits.push(x >> i & 1); };
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach(b => put(b, 8));
  put(0, Math.min(4, room(v) * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < room(v); pad ^= 0xec ^ 0x11) data.push(pad);
  const count = BLOCKS[v], short = count - raw(v) % count, size = Math.floor(raw(v) / count) - ECC[v], blocks = [];
  for (let i = 0, at = 0; i < count; i++) { const n = size + (i < short ? 0 : 1), d = data.slice(at, at += n); blocks.push({ d, e: remainder(d, ECC[v]) }); }
  const all = [];
  for (let i = 0; i <= size; i++) for (const b of blocks) if (i < b.d.length) all.push(b.d[i]);
  for (let i = 0; i < ECC[v]; i++) for (const b of blocks) all.push(b.e[i]);
  const n = v * 4 + 17, dark = Array.from({ length: n }, () => new Array(n).fill(false)), fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, on) => { dark[y][x] = !!on; fixed[y][x] = true; };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const x = cx + dx, y = cy + dy, far = Math.max(Math.abs(dx), Math.abs(dy)); if (x >= 0 && y >= 0 && x < n && y < n) set(x, y, far !== 2 && far !== 4); }
  const spots = v === 1 ? [] : (() => { const c = Math.floor(v / 7) + 2, step = Math.ceil((v * 4 + 4) / (c * 2 - 2)) * 2, r = [6]; for (let p = n - 7; r.length < c; p -= step) r.splice(1, 0, p); return r; })();
  spots.forEach((x, i) => spots.forEach((y, j) => { if (i === 0 && j === 0 || i === 0 && j === spots.length - 1 || i === spots.length - 1 && j === 0) return; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
  const format = mask => {
    let r = mask; for (let i = 0; i < 10; i++) r = r << 1 ^ (r >> 9) * 0x537; // error correction M is 00
    const f = (mask << 10 | r) ^ 0x5412, bit = i => f >> i & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i)); set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8)); for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i)); for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i)); set(8, n - 8, 1);
  };
  format(0);
  if (v >= 7) { let r = v; for (let i = 0; i < 12; i++) r = r << 1 ^ (r >> 11) * 0x1f25; const f = v << 12 | r; for (let i = 0; i < 18; i++) { const a = n - 11 + i % 3, b = Math.floor(i / 3); set(a, b, f >> i & 1); set(b, a, f >> i & 1); } }
  let at = 0;
  for (let right = n - 1; right >= 1; right -= 2) { if (right === 6) right = 5; for (let k = 0; k < n; k++) for (let j = 0; j < 2; j++) { const x = right - j, y = (right + 1 & 2) === 0 ? n - 1 - k : k; if (!fixed[y][x] && at < all.length * 8) { dark[y][x] = !!(all[at >> 3] >> 7 - (at & 7) & 1); at++; } } }
  const MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => x * y % 2 + x * y % 3, (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2];
  const flip = m => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && MASKS[m](x, y) === 0) dark[y][x] = !dark[y][x]; };
  const ugly = () => { // fewer long runs, blocks and look-alikes of the corner squares read more easily
    let s = 0, on = 0;
    for (const line of [...dark, ...dark.map((_, x) => dark.map(r => r[x]))]) { let run = 1; for (let i = 1; i <= n; i++) { if (i < n && line[i] === line[i - 1]) run++; else { if (run >= 5) s += run - 2; run = 1; } } const t = line.map(b => b ? 1 : 0).join(''); for (const p of ['10111010000', '00001011101']) for (let i = t.indexOf(p); i >= 0; i = t.indexOf(p, i + 1)) s += 40; }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { if (dark[y][x]) on++; if (x && y && dark[y][x] === dark[y - 1][x] && dark[y][x] === dark[y][x - 1] && dark[y][x] === dark[y - 1][x - 1]) s += 3; }
    return s + Math.floor(Math.abs(on * 20 - n * n * 10) / (n * n)) * 10;
  };
  let best = 0, least = Infinity;
  for (let m = 0; m < 8; m++) { format(m); flip(m); const u = ugly(); if (u < least) { least = u; best = m; } flip(m); }
  format(best); flip(best);
  return dark;
}
/** For a console window: two rows of squares in each line of text. */
export const asText = rows => { const at = (x, y) => rows[y]?.[x] ?? false, n = rows.length, out = []; for (let y = -2; y < n + 2; y += 2) { let l = ''; for (let x = -2; x < n + 2; x++) l += at(x, y) ? at(x, y + 1) ? ' ' : '▄' : at(x, y + 1) ? '▀' : '█'; out.push(l); } return out.join('\n'); };
