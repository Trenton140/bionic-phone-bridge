// Lets the phone save files the model made. Only files inside the chat's own work folder can be read, never the rest of the PC.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const TYPES = { html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', xml: 'application/xml', pdf: 'application/pdf', zip: 'application/zip',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', mp4: 'video/mp4', mp3: 'audio/mpeg', apk: 'application/vnd.android.package-archive' };
export const typeOf = f => TYPES[path.extname(f).slice(1).toLowerCase()] ?? 'application/octet-stream';
const inside = (root, f) => f.toLowerCase().startsWith(root.toLowerCase().replace(/\\+$/, '') + path.sep); // a project can also be a whole drive, such as D:\

// Turns a path from a chat into a real file, or null. Links that lead out of the folder are followed first, then refused.
export function findFile(root, asked) {
  if (typeof asked !== 'string' || !asked || asked.length > 1000 || asked.includes('\0')) return null;
  const tidy = asked.replace(/^file:\/\/\/?/i, '').replace(/#.*$/, ''), tries = [tidy, tidy.replace(/:\d+(?:[:-]\d+)?$/, '')];
  try { tries.push(decodeURIComponent(tries[1])); } catch { /* not encoded */ }
  try {
    const base = fs.realpathSync.native(root);
    for (const t of tries) {
      const full = path.resolve(base, t);
      if (!inside(base, full) || !fs.existsSync(full)) continue;
      const real = fs.realpathSync.native(full), s = fs.statSync(real);
      const parts = path.relative(base, real).toLowerCase().split(path.sep);
      if (inside(base, real) && s.isFile() && !parts.includes('.git') && !parts.includes('.internal')) return { full: real, rel: path.relative(base, real).replaceAll('\\', '/'), name: path.basename(real), size: s.size };
    }
  } catch { /* the folder is gone */ }
  return null;
}

// What is in one folder of the chat's work folder. The same rules apply as for opening a file.
export function listFolder(root, asked) {
  if (typeof asked !== 'string' || asked.length > 1000 || asked.includes('\0')) return null;
  try {
    const base = fs.realpathSync.native(root), want = path.resolve(base, asked || '.');
    if (want.toLowerCase() !== base.toLowerCase() && !inside(base, want)) return null; // before anything is looked up: just looking at \\\\server\\share would already sign in there
    const full = fs.realpathSync.native(want), parts = path.relative(base, full).toLowerCase().split(path.sep);
    if (full.toLowerCase() !== base.toLowerCase() && !inside(base, full) || parts.includes('.git') || parts.includes('.internal')) return null;
    const out = [];
    for (const d of fs.readdirSync(full, { withFileTypes: true })) {
      if (['.git', '.internal'].includes(d.name.toLowerCase()) || d.isSymbolicLink()) continue;
      const rel = path.relative(base, path.join(full, d.name)).replaceAll('\\', '/');
      if (d.isDirectory()) out.push({ name: d.name, path: rel, folder: true });
      else if (d.isFile()) try { const s = fs.statSync(path.join(full, d.name)); out.push({ name: d.name, path: rel, size: s.size, at: s.mtimeMs }); } catch { /* just deleted */ }
    }
    out.sort((a, b) => !!b.folder - !!a.folder || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    return { path: path.relative(base, full).replaceAll('\\', '/'), total: out.length, items: out.slice(0, 1000) };
  } catch { return null; }
}

// ---- a web page with its styles, scripts and pictures built in, so it works as a single file ----
// The file can come from anywhere, so every pattern here takes time in line with its length, and there is a limit to how much is looked up and built in.
const LIMIT = 40e6, REFS = 2000;
export const PAGE_MOST = 5e6; // a larger page is shown as it is
export function onePage(root, file) {
  if (file.size > PAGE_MOST) return fs.readFileSync(file.full, 'utf8');
  let total = file.size, refs = 0; const looked = new Map();
  const local = (from, ref) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref) || ref.length > 1000 || ++refs > REFS) return null; // on the web, already built in, or too much
    const clean = ref.replace(/[?#].*$/, ''), at = path.join(path.dirname(from), clean);
    if (!looked.has(at)) looked.set(at, findFile(root, at) ?? (clean.startsWith('/') ? findFile(root, path.join(path.dirname(file.full), clean)) : null));
    const f = looked.get(at);
    if (!f || (total += f.size) > LIMIT) return null;
    return f;
  };
  const data = f => `data:${typeOf(f.full)};base64,${fs.readFileSync(f.full).toString('base64')}`;
  const css = (text, from) => text.replace(/url\(\s{0,20}(?:"([^"\n]{1,1000})"|'([^'\n]{1,1000})'|([^'"()\s]{1,1000}))\s{0,20}\)/gi, (all, a, b, c) => { const f = local(from, a ?? b ?? c); return f ? `url("${data(f)}")` : all; });
  const attr = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find(v => v != null);
  const last = []; // scripts marked "defer" run once the page is read, so they go at its end
  const page = fs.readFileSync(file.full, 'utf8')
    .replace(/<link\b[^<>]*>/gi, tag => {
      const f = attr(tag, 'href') && local(file.full, attr(tag, 'href'));
      if (!f) return tag;
      return /stylesheet/i.test(attr(tag, 'rel') ?? '') ? `<style>\n${css(fs.readFileSync(f.full, 'utf8'), f.full).replace(/<\/style/gi, '<\\/style')}\n</style>` : tag.replace(/(\bhref\s*=\s*)(?:"[^"]*"|'[^']*')/i, (_, k) => `${k}"${data(f)}"`);
    })
    .replace(/<script\b([^<>]*)>\s*<\/script>/gi, (tag, rest) => {
      const src = attr(tag, 'src'), f = src && local(file.full, src);
      if (!f) return tag;
      const code = fs.readFileSync(f.full, 'utf8').replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
      const built = `<script${attr(tag, 'type') ? ` type="${attr(tag, 'type')}"` : ''}>\n${code}\n</script>`;
      if (!/\bdefer\b/i.test(rest) || attr(tag, 'type') === 'module') return built;
      last.push(built);
      return '';
    })
    .replace(/<(?:img|source|video|audio)\b[^<>]*>/gi, tag => tag.replace(/\b(src|poster)\s*=\s*(["'])([^"']+)\2/gi, (all, name, q, ref) => { const f = local(file.full, ref); return f ? `${name}="${data(f)}"` : all; }));
  const end = page.toLowerCase().lastIndexOf('</body>');
  return !last.length ? page : end < 0 ? page + last.join('\n') : page.slice(0, end) + last.join('\n') + page.slice(end);
}

// ---- several files as one .zip ----
export function zip(files) {
  const parts = [], index = [];
  let at = 0;
  for (const f of files) {
    const raw = fs.readFileSync(f.full), packed = zlib.deflateRawSync(raw), name = Buffer.from(f.rel, 'utf8'), d = fs.statSync(f.full).mtime;
    const small = packed.length < raw.length, body = small ? packed : raw, head = Buffer.alloc(30), dir = Buffer.alloc(46);
    const time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, date = Math.max(0, d.getFullYear() - 1980) << 9 | d.getMonth() + 1 << 5 | d.getDate(), crc = zlib.crc32(raw);
    head.writeUInt32LE(0x04034b50, 0); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4);
    for (const [b, o] of [[head, 4], [dir, 6]]) { b.writeUInt16LE(20, o); b.writeUInt16LE(0x800, o + 2); b.writeUInt16LE(small ? 8 : 0, o + 4); b.writeUInt16LE(time, o + 6); b.writeUInt16LE(date, o + 8); b.writeUInt32LE(crc, o + 10); b.writeUInt32LE(body.length, o + 14); b.writeUInt32LE(raw.length, o + 18); b.writeUInt16LE(name.length, o + 22); }
    dir.writeUInt32LE(at, 42);
    parts.push(head, name, body); index.push(dir, name); at += 30 + name.length + body.length;
  }
  const size = index.reduce((n, b) => n + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...index, end]);
}
