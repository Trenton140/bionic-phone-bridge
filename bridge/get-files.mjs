// Downloads files that are checked before they are used. What is already here isn't fetched again.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** files: [name, url, size, sha256]. mine: { got, stop }, so it can show how far it is and be stopped. */
export async function getFiles(dir, files, mine) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, url, size, hash] of files) {
    if (mine.stop.signal.aborted) return;
    const to = path.join(dir, name), part = to + '.part';
    if (fs.existsSync(to) && fs.statSync(to).size === size) { mine.got += size; continue; }
    const quiet = new AbortController(); let timer; const heard = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), 45000); }; heard();
    const sum = crypto.createHash('sha256'), f = fs.openSync(part, 'w'); let n = 0;
    try {
      const r = await fetch(url, { signal: AbortSignal.any([mine.stop.signal, quiet.signal]) });
      if (!r.ok) throw new Error(`${name}: ${r.status}`);
      for await (const b of r.body) { heard(); n += b.length; if (n > size) break; sum.update(b); fs.writeSync(f, b); mine.got += b.length; }
    } finally { clearTimeout(timer); fs.closeSync(f); }
    if (n !== size || sum.digest('hex') !== hash) { fs.rmSync(part, { force: true }); throw new Error(`${name} is not the file it should be`); }
    fs.renameSync(part, to);
  }
}
