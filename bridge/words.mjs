// Cuts text into the pieces EmbeddingGemma knows, just like its own tokenizer.json says. That file takes long to read, so it is turned into a small one once.
import fs from 'node:fs';
import v8 from 'node:v8';
const WIDE = 2 ** 20; // more than the number of pieces

export function pack(from, to) {
  const { vocab, merges } = JSON.parse(fs.readFileSync(from, 'utf8')).model, n = merges.length, all = [];
  for (let i = 0; i < n; i++) { const [a, b] = merges[i], x = vocab[a], y = vocab[b], z = vocab[a + b]; if (x === undefined || y === undefined || z === undefined) throw new Error('tokenizer.json looks different'); all.push([x * WIDE + y, i, z]); }
  all.sort((a, b) => a[0] - b[0]);
  const keys = new Float64Array(n), rank = new Int32Array(n), into = new Int32Array(n); all.forEach(([k, r, z], i) => { keys[i] = k; rank[i] = r; into[i] = z; });
  const chars = Object.entries(vocab).filter(([t]) => t.length <= 2 && [...t].length === 1), bytes = Int32Array.from({ length: 256 }, (_, i) => vocab[`<0x${i.toString(16).toUpperCase().padStart(2, '0')}>`]);
  fs.writeFileSync(to + '.new', v8.serialize({ keys, rank, into, chars, bytes })); fs.renameSync(to + '.new', to);
}
export function openWords(file) {
  const { keys, rank, into, chars, bytes } = v8.deserialize(fs.readFileSync(file)), one = new Map(chars);
  const find = (a, b) => { const k = a * WIDE + b; let lo = 0, hi = keys.length - 1; while (lo <= hi) { const m = lo + hi >> 1, v = keys[m]; if (v === k) return m; if (v < k) lo = m + 1; else hi = m - 1; } return -1; };
  /** Text to numbers, without the marks for its beginning and end. Made for pieces of a few thousand characters at most. */
  return text => {
    const ids = []; for (const c of text.replace(/ /g, '▁')) { const id = one.get(c); if (id !== undefined) ids.push(id); else for (const b of Buffer.from(c)) ids.push(bytes[b]); }
    const pair = ids.map((a, i) => i + 1 < ids.length ? find(a, ids[i + 1]) : -1);
    for (;;) {
      let at = -1, best = Infinity; for (let i = 0; i < pair.length; i++) if (pair[i] >= 0 && rank[pair[i]] < best) { best = rank[pair[i]]; at = i; }
      if (at < 0) return ids;
      ids.splice(at, 2, into[pair[at]]); pair.splice(at, 1);
      pair[at] = at + 1 < ids.length ? find(ids[at], ids[at + 1]) : -1; if (at) pair[at - 1] = find(ids[at - 1], ids[at]);
    }
  };
}
/** Pieces of a text that are short enough to have one subject, cut at the end of a paragraph or sentence where there is one. Gives [from, to]. */
export function pieces(t, size = 900, most = 8) {
  const out = [];
  for (let at = 0; at < t.length && out.length < most;) {
    while (/\s/.test(t[at] ?? '')) at++;
    let end = Math.min(t.length, at + size);
    if (end < t.length) { const s = t.slice(at, end), cut = [s.lastIndexOf('\n\n'), s.lastIndexOf('\n'), Math.max(s.lastIndexOf('. '), s.lastIndexOf('? '), s.lastIndexOf('! '), s.lastIndexOf('。')), s.lastIndexOf(' ')].find(x => x > size * .5); if (cut > 0) end = at + cut + 1; else if (/[\ud800-\udbff]/.test(t[end - 1])) end--; }
    if ((t.slice(at, end).match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 12) out.push([at, end]); // "ok, thanks" says nothing about a chat
    at = end;
  }
  return out;
}
