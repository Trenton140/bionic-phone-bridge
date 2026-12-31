// Files on their way from the phone. They arrive in pieces, so a slow or dropped connection goes on where it stopped.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.mjs';

const dir = path.join(dataDir, 'uploads');
export const MOST = 30e6, PIECE = 1e6, TOTAL_MOST = 250e6;
const at = id => path.join(dir, id);
export const isUpload = id => typeof id === 'string' && /^u-[\w-]{8,60}$/.test(id);
export const has = id => { try { return fs.statSync(at(id)).size; } catch { return 0; } };
function totalSize() {
  try {
    let total = 0;
    for (const f of fs.readdirSync(dir)) try { total += fs.statSync(at(f)).size; } catch { /* removed */ }
    return total;
  } catch { return 0; }
}
/** Adds one piece. Gives how much has arrived, so the phone knows where to go on. */
export function add(id, from, piece) {
  fs.mkdirSync(dir, { recursive: true });
  const have = has(id);
  if (from !== have || !piece.length) return have; // this piece came before, or one is missing
  if (have + piece.length > MOST || totalSize() + piece.length > TOTAL_MOST) return -1;
  fs.appendFileSync(at(id), piece);
  return have + piece.length;
}
const EXT = /[\\/:*?"<>|\p{Cc}]/gu;
export const tidyName = n => String(n).replace(EXT, '_').replace(/^\.+/, '').slice(-120).trim() || 'file';
export const take = f => ({ name: tidyName(f.name), type: /^[\w.+-]+\/[\w.+-]+$/.test(f.type ?? '') ? f.type : 'application/octet-stream', data: fs.readFileSync(at(f.id)).toString('base64') });
export const complete = f => f && isUpload(f.id) && Number.isInteger(f.size) && f.size > 0 && has(f.id) === f.size && typeof f.name === 'string';
export const drop = files => { for (const f of files) fs.rmSync(at(f.id), { force: true }); };
/** Leftovers are deleted after three days, unless a message is still waiting to use them. */
export function sweep(keep) { try { for (const f of fs.readdirSync(dir)) if (!keep.has(f) && Date.now() - fs.statSync(at(f)).mtimeMs > 3 * 864e5) fs.rmSync(at(f), { force: true }); } catch { /* none yet */ } }
