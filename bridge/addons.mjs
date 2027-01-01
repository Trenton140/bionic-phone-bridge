// Skills and MCP connections: which there are, switching them on and off, and adding or removing a connection.
// The lists are read from Bionic's own files. Changes go through its Settings pages, which open for a moment on the PC.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exclusive, SendError } from './sender.mjs';
import { lmHome, readJson } from './paths.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
const inner = path.join(lmHome, 'apps', 'bionic', '.internal');
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const idOf = f => crypto.createHash('sha1').update(f.toLowerCase()).digest('hex').slice(0, 16);

function about(file) { // the lines between the --- marks at the top of a SKILL.md
  let head = '';
  try { const fd = fs.openSync(file, 'r'); try { const b = Buffer.alloc(16000); head = b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0)); } finally { fs.closeSync(fd); } } catch { return null; }
  const m = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---/.exec(head);
  if (!m) return null;
  const lines = m[1].split(/\r?\n/), get = k => { const i = lines.findIndex(l => new RegExp(`^${k}\\s*:`, 'i').test(l)); if (i < 0) return ''; let v = lines[i].replace(/^[^:]*:\s*/, '').trim(); if (/^[|>][+-]?$/.test(v)) { v = ''; for (let n = i + 1; n < lines.length && /^\s+|^$/.test(lines[n]); n++) v += ' ' + lines[n].trim(); } return v.trim().replace(/^(["'])([\s\S]*)\1$/, '$2'); };
  return { name: get('display-name') || get('name'), tag: get('name'), about: get('description'), user: get('user-invocable') !== 'false' };
}
/** Every skill you can choose, in the order of Bionic's own list. */
export function skills() {
  const set = readJson(path.join(inner, 'settings.json'), {}), s = set.skills ?? set.json?.skills ?? {}, off = f => (s.globalSkillOverrides ?? []).some(o => o?.path && same(o.path, f) && o.enabled === false);
  const places = [{ dir: path.join(lmHome, 'skills'), from: '' }, ...(s.enabledOtherHarnessDirectories ?? []).filter(d => typeof d === 'string').map(dir => ({ dir, from: /\.claude/i.test(dir) ? 'Claude Code' : /\.codex/i.test(dir) ? 'Codex' : 'Other apps' }))];
  const out = [];
  for (const { dir, from } of places) {
    const found = [];
    const walk = (d, deep) => { // other apps keep them in folders inside folders
      let names; try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const n of names) { if (n.name.startsWith('.') || !n.isDirectory() && !n.isSymbolicLink()) continue; const file = path.join(d, n.name, 'SKILL.md'), a = fs.existsSync(file) ? about(file) : null; if (a?.name) found.push({ id: idOf(file), file, name: a.name.slice(0, 80), tag: a.tag, about: a.about.slice(0, 300), on: !off(file), from, user: a.user }); else if (deep < 3) walk(path.join(d, n.name), deep + 1); }
    };
    walk(dir, 0);
    out.push(...found.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200));
  }
  return out;
}
const where = c => c?.type === 'stdio' || c?.command ? 'On the PC' : (() => { try { return new URL(c.url).host; } catch { return ''; } })();
export const connections = () => (readJson(path.join(inner, 'ng-mcp.json'), {}).servers ?? []).filter(s => s?.id && s.name).map(s => ({ id: s.id, name: String(s.name).slice(0, 80), about: String(s.description ?? '').slice(0, 200), on: s.enabled !== false, where: where(s.connection) }));
/** Away from home with approvals off, a phone may only turn things off. Adding, turning on and removing wait for home, and adding or turning on a connection needs the approvals switch at home too. */
export const mayChange = (action, on, away, approves) => approves || !['add-mcp', 'remove-mcp'].includes(action) && on === false || !away && (action === 'skill' || action === 'remove-mcp');
export const list = () => ({ skills: skills().map(({ file, tag, user, ...s }) => s), mcp: connections() });

// ---- these run in Bionic's window ----
const spot = (kind, name, n) => {
  const all = [...document.querySelectorAll(kind === 'enable' ? '[role=menuitemcheckbox]' : kind === 'web' || kind === 'tab' ? '[role=tab]' : 'button')].filter(seen), t = e => (e.ariaLabel || e.innerText).trim();
  const hit = kind === 'more' ? all.filter(b => fits(b.ariaLabel, 'more') === name) : kind === 'enable' ? all.filter(b => is(t(b), 'Enable this skill')) : kind === 'switch' ? all.filter(b => b.getAttribute('role') === 'switch' && [fits(b.ariaLabel, 'turnOn'), fits(b.ariaLabel, 'turnOff')].includes(name)) : kind === 'web' ? all.filter(b => is(t(b), 'Web address')) : all.filter(b => is(t(b), name));
  const e = hit[n ?? 0];
  if (!e) return null;
  e.scrollIntoView({ block: 'center' });
  const r = e.getBoundingClientRect();
  return { at: [r.x + r.width / 2, r.y + r.height / 2], on: e.ariaChecked ?? null, off: !!e.disabled || e.ariaDisabled === 'true' };
};
const goTo = h => { location.hash = h; };
const field = n => { const f = [...document.querySelectorAll('input[type=text],input[type=url],input:not([type])')].filter(seen).filter(i => !i.closest('aside') && !i.closest('[data-bionic-project-file-import-drop-region]')); const i = n < 0 ? f.find(x => x.type === 'url') : f[n]; i?.focus(); i?.select(); return i ? i.value : null; };
const row = name => { const b = [...document.querySelectorAll('button[role=switch]')].find(b => [fits(b.ariaLabel, 'turnOn'), fits(b.ariaLabel, 'turnOff')].includes(name)); let e = b; for (let i = 0; i < 5 && e?.parentElement && e.innerText.trim().length < name.length + 3; i++) e = e.parentElement; return e?.innerText.replace(/\s*\n\s*/g, ' ').replace(name, '').trim().slice(0, 160) ?? ''; };

const inSettings = (page, work) => exclusive(async c => {
  const find = async (kind, name, n) => { for (let i = 0; i < 25; i++) { const s = await c.run(spot, kind, name ?? '', n ?? 0); if (s) return s; await wait(160); } return null; };
  const click = async s => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await c.cmd('Input.dispatchMouseEvent', { type, x: s.at[0], y: s.at[1], button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }); await wait(350); };
  const key = async k => { for (const type of ['keyDown', 'keyUp']) await c.cmd('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 13 }); await wait(200); };
  await c.run(goTo, '#/settings/' + page);
  await wait(700);
  return work({ c, find, click, key });
});
export async function setSkill(id, on) {
  const all = skills(), s = all.find(x => x.id === id);
  if (!s) throw new SendError('gone');
  const n = all.filter(x => x.name === s.name).indexOf(s); // the same skill can come from two apps
  await inSettings('skills', async ({ find, click, key }) => {
    const b = await find('more', s.name, n);
    if (!b) throw new SendError('nosetting');
    await click(b);
    const e = await find('enable');
    if (!e) throw new SendError('nosetting');
    if ((e.on === 'true') !== on) await click(e); else await key('Escape');
  });
  for (let i = 0; i < 15; i++) { if (skills().find(x => x.id === id)?.on === on) return true; await wait(200); }
  throw new SendError('nosetting');
}
export async function setConnection(id, on) {
  const s = connections().find(x => x.id === id);
  if (!s) throw new SendError('gone');
  return inSettings('connected-apps', async ({ c, find, click }) => {
    const n = connections().filter(x => x.name === s.name).findIndex(x => x.id === id), b = await find('switch', s.name, n);
    if (!b || b.off) throw new SendError('nosetting');
    if ((b.on === 'true') !== on) await click(b);
    for (let i = 0; i < 20 && connections().find(x => x.id === id)?.on !== on; i++) await wait(200);
    if (connections().find(x => x.id === id)?.on !== on) throw new SendError('nosetting');
    if (on) await wait(2500); // time to connect, so the phone can say how that went
    return await c.run(row, s.name);
  });
}
/** Only web addresses: a connection that starts a program on the PC is set up at the PC. */
export async function addConnection(name, url) {
  const had = new Set(connections().map(x => x.id));
  return inSettings('connected-apps/new', async ({ c, find, click }) => {
    const web = await find('web');
    if (!web) throw new SendError('nosetting');
    await click(web);
    for (const [n, t] of [[0, name], [-1, url]]) { if (await c.run(field, n) == null) throw new SendError('nosetting'); await c.cmd('Input.insertText', { text: t }); await wait(200); }
    const add = await find('button', 'Add MCP');
    if (!add || add.off) throw new SendError('nosetting');
    await click(add);
    let made;
    for (let i = 0; i < 25 && !(made = connections().find(x => !had.has(x.id))); i++) await wait(200);
    if (!made) throw new SendError('nosetting');
    await wait(2500);
    return { id: made.id, said: await c.run(row, made.name) };
  });
}
export async function removeConnection(id) {
  if (!connections().some(x => x.id === id)) throw new SendError('gone');
  await inSettings('connected-apps/' + encodeURIComponent(id), async ({ find, click }) => {
    const b = await find('button', 'Remove MCP');
    if (!b) throw new SendError('nosetting');
    await click(b);
    for (let i = 0; i < 6 && connections().some(x => x.id === id); i++) { const sure = await find('button', i % 2 ? 'Remove' : 'Remove MCP', 1) ?? await find('button', 'Remove'); if (sure) await click(sure); await wait(400); } // Bionic may ask once more
  });
  if (connections().some(x => x.id === id)) throw new SendError('nosetting');
  return true;
}
