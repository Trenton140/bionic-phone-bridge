// Names, pins and hidden chats, for the phone only. Bionic's own menu for these can't be opened while the PC is locked.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, writeJson } from './paths.mjs';

const file = path.join(dataDir, 'labels.json');
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const all = Object.create(null);
try {
  const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (loaded && typeof loaded === 'object') for (const [k, v] of Object.entries(loaded)) if (!BAD_KEYS.has(k)) all[k] = v;
} catch { /* none yet */ }
export const of = id => typeof id === 'string' && !BAD_KEYS.has(id) && Object.hasOwn(all, id) ? all[id] : {};
/** by: where the chat began, "phone" or "pc". It only says on which list the app shows it. */
export function set(id, { name, pin, hide, by }) {
  if (typeof id !== 'string' || BAD_KEYS.has(id)) return;
  const l = { ...of(id) };
  if (typeof name === 'string') { if (name.trim()) l.name = name.trim().slice(0, 100); else delete l.name; }
  if (typeof pin === 'boolean') { if (pin) l.pin = true; else delete l.pin; }
  if (typeof hide === 'boolean') { if (hide) l.hide = Date.now(); else delete l.hide; }
  if (by === 'phone' || by === 'pc') l.by = by;
  if (Object.keys(l).length) all[id] = l; else delete all[id];
  writeJson(file, all);
}
