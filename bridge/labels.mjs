// Names, pins and hidden chats, for the phone only. Bionic's own menu for these can't be opened while the PC is locked.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.mjs';

const file = path.join(dataDir, 'labels.json');
let all = {};
try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
export const of = id => Object.hasOwn(all, id) ? all[id] : {};
export function set(id, { name, pin, hide }) {
  const l = { ...of(id) };
  if (typeof name === 'string') { if (name.trim()) l.name = name.trim().slice(0, 100); else delete l.name; }
  if (typeof pin === 'boolean') { if (pin) l.pin = true; else delete l.pin; }
  if (typeof hide === 'boolean') { if (hide) l.hide = Date.now(); else delete l.hide; }
  if (Object.keys(l).length) all[id] = l; else delete all[id];
  fs.writeFileSync(file + '.new', JSON.stringify(all)); fs.renameSync(file + '.new', file);
}
