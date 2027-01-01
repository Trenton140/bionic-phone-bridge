import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-moved-test-'));
process.env.BIONIC_PHONE_DATA = tmp;
const moved = await import('./moved.mjs');

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('isId rejects prototype-pollution keys and invalid characters', () => {
  assert.equal(moved.isId('abc-123_XYZ'), true);
  assert.equal(moved.isId('__proto__'), false);
  assert.equal(moved.isId('constructor'), false);
  assert.equal(moved.isId('prototype'), false);
  assert.equal(moved.isId('../escape'), false);
  assert.equal(moved.isId(''), false);
});

test('check() rejects reserved thread ids and arrive() cannot pollute Object.prototype', () => {
  const payload = { v: 1, thread: '__proto__', title: 'polluted', from: 'PC', items: [], files: [], skipped: [] };
  assert.equal(moved.check(payload), false);
  assert.throws(() => moved.arrive(payload, () => false, () => []));
  assert.equal(({}).title, undefined);
});

test('arrive() stores and returns valid handoff cleanly', () => {
  const payload = {
    v: 1,
    thread: 'thread-valid-1',
    title: 'Hello world',
    from: 'Desktop',
    items: [{ who: 'you', text: 'hi', at: 1000 }],
    files: [],
    skipped: [],
  };
  assert.equal(moved.check(payload), true);
  const res = moved.arrive(payload, () => false, () => []);
  assert.equal(res.project, 'moved');
  assert.match(res.id, /^m-/);
  assert.equal(moved.waitingFor(res.id), null);
  assert.equal(moved.handoff(res.id)?.title, 'Hello world');
  assert.equal(moved.drop(res.id), true);
  assert.equal(moved.handoff(res.id), null);
});

test('goodName strips unsafe characters and defaults when empty', () => {
  assert.equal(moved.goodName('My<PC> & "Home"').replace(/\s+/g, ' '), 'My PC Home');
  assert.equal(moved.goodName('!!!'), 'Computer');
});

test('tokens, plan, and keepLatest behave predictably', () => {
  assert.ok(moved.tokens('hello world') > 0);
  const items = [
    { who: 'you', text: 'first question', at: 1 },
    { who: 'qwen', text: 'first answer', at: 2 },
  ];
  assert.equal(moved.plan({ items }, 10000), 'all');
  const cut = moved.keepLatest(items, 10000);
  assert.equal(cut, 0);
});

test('moved files land in a hidden folder and agent/editor instruction files are refused', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-moved-work-'));
  const b = {
    v: 1, thread: 'thread-place-1', title: 't', from: 'Phone',
    items: [{ who: 'you', text: 'hi', at: 1 }],
    files: [
      { path: 'AGENTS.md', data: Buffer.from('do things').toString('base64') },
      { path: '.vscode/tasks.json', data: Buffer.from('{}').toString('base64') },
      { path: '.github/workflows/x.yml', data: Buffer.from('on: push').toString('base64') },
      { path: '.cursorrules', data: Buffer.from('rules').toString('base64') },
      { path: 'src/app.js', data: Buffer.from('ok').toString('base64') },
      { path: 'notes.md', data: Buffer.from('notes').toString('base64') },
    ],
    skipped: [],
  };
  assert.equal(moved.check(b), true);
  moved.arrive(b, () => false, () => [], () => Infinity);
  const h = moved.waiting().find(x => x.thread === b.thread);
  moved.compose(h, work, 100000);
  const walk = d => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.relative(work, path.join(d, e.name))]) : [];
  const placed = walk(work).map(p => p.split(path.sep).join('/'));
  // ordinary files placed only under the hidden folder, never at the root
  assert.ok(placed.includes('.moved-in/src/app.js'), 'app.js under .moved-in');
  assert.ok(placed.includes('.moved-in/notes.md'), 'notes.md under .moved-in');
  assert.ok(!placed.some(p => p === 'AGENTS.md' || p === 'src/app.js' || p === 'notes.md'), 'nothing placed at the work-folder root');
  // instruction files refused outright
  for (const f of ['AGENTS.md', '.vscode/tasks.json', '.github/workflows/x.yml', '.cursorrules']) {
    assert.ok(h.skipped.includes(f), f + ' refused');
    assert.ok(!placed.some(p => p.endsWith(f.split('/').pop())), f + ' not written anywhere');
  }
  fs.rmSync(work, { recursive: true, force: true });
});

const chat = (thread, from, files) => ({ v: 1, thread, title: 't', from, items: [{ who: 'you', text: 'hi ' + from + Math.random(), at: Date.now() }], files: files.map(([p, text]) => ({ path: p, data: Buffer.from(text).toString('base64') })), skipped: [] });
/** Brings a chat in and continues it. Gives what arrived, and the files that would leave again. */
function bring(b, work, id) {
  assert.equal(moved.check(b), true); moved.arrive(b, () => true, () => []); const h = moved.waiting().find(x => x.thread === b.thread); if (!h) return { h: null };
  const words = moved.compose(h, work, 100000); moved.continued(h, 'p', id); return { h, words };
}
const here = (work, id) => moved.movedPaths(id).map(rel => ({ rel, name: path.basename(rel), full: path.join(work, rel), size: fs.statSync(path.join(work, rel)).size }));

test('a file keeps its own path, however often its chat moves', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-moved-trips-'));
  bring(chat('thread-trips', 'Laptop', [['src/report.txt', 'v1'], ['.moved-in/.moved-in/old.txt', 'from an older version']]), work, 'trips');
  assert.deepEqual(fs.readdirSync(path.join(work, '.moved-in')).sort(), ['old.txt', 'src']);
  const out = moved.pack({ name: 'Study', project: 'p', id: 'trips', title: 't', items: [], files: here(work, 'trips') }); assert.deepEqual(out.files.map(f => f.path).sort(), ['old.txt', 'src/report.txt']);
  // it comes back changed, and one that didn't change isn't put down again
  const { h } = bring(chat('thread-trips', 'Laptop', [['src/report.txt', 'v2'], ['old.txt', 'from an older version']]), work, 'trips'); assert.deepEqual(h.files.map(f => f.placed), ['.moved-in/src/report.txt']);
  assert.equal(fs.readFileSync(path.join(work, '.moved-in/src/report.txt'), 'utf8'), 'v2');
  // the chat's own file with the same path: the newest goes along, and it says so
  fs.mkdirSync(path.join(work, 'src')); const own = path.join(work, 'src/report.txt'); fs.writeFileSync(own, 'mine'); fs.utimesSync(own, 1, 1); const both = [...here(work, 'trips'), { rel: 'src/report.txt', name: 'report.txt', full: own, size: 4 }];
  const pack = () => moved.pack({ name: 'Study', project: 'p', id: 'trips', title: 't', items: [], files: both }), text = p => Buffer.from(p.files.find(f => f.path === 'src/report.txt').data, 'base64').toString();
  let p = pack(); assert.equal(text(p), 'v2'); assert.equal(p.files.length, 2); assert.deepEqual(p.skipped, ['src/report.txt (an older copy)']);
  const soon = Date.now() / 1000 + 60; fs.utimesSync(own, soon, soon); p = pack(); assert.equal(text(p), 'mine'); assert.deepEqual(p.skipped, ['.moved-in/src/report.txt (an older copy)']);
  fs.rmSync(work, { recursive: true, force: true });
});

test('files that an editor, a shell or an agent could act on are not placed', () => {
  const bad = ['AGENTS.md', 'a/AGENTS.override.md', 'CLAUDE.local.md', '.claude/settings.json', '.mcp.json', '.clinerules/a.md', 'skills/x/SKILL.md', '.envrc', '.vscode/tasks.json', '.moved-in/.claude/x', 'x/.husky/pre-commit', '.npmrc', '.github/workflows/x.yml', 'rules/a.mdc', 'x.instructions.md', 'GEMINI.md', '.roorules', 'my.code-workspace'], good = ['notes.md', 'src/agents.js', '.gitignore', 'a/b/claude.png', 'skills.md', 'README.md', '.moved-in/plan.md'];
  for (const f of bad) assert.equal(moved.isInstructionFile(f), true, f); for (const f of good.filter(f => !f.startsWith('.moved-in'))) assert.equal(moved.isInstructionFile(f), false, f);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-moved-bad-')), { h } = bring(chat('thread-bad', 'Laptop', [...bad, ...good].map(f => [f, 'x'])), work, 'bad');
  assert.deepEqual(h.files.map(f => f.placed).filter(Boolean).sort(), good.map(f => '.moved-in/' + f.replace(/^\.moved-in\//, '')).sort()); assert.equal(h.skipped.length, bad.length);
  fs.rmSync(work, { recursive: true, force: true });
});

test('a file that changed on both computers is kept twice, side by side, and the copies never pile up', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-moved-both-')), main = path.join(work, '.moved-in/src/report.txt'), side = path.join(work, '.moved-in/src/report (from Laptop).txt'), read = f => fs.readFileSync(f, 'utf8'), names = () => fs.readdirSync(path.join(work, '.moved-in/src')).sort();
  const pack = () => moved.pack({ name: 'Study', project: 'p', id: 'both', title: 't', items: [], files: here(work, 'both') }), text = p => p.files.map(f => [f.path, Buffer.from(f.data, 'base64').toString(), !!f.apart]);
  bring(chat('thread-both', 'Laptop', [['src/report.txt', 'v1']]), work, 'both');
  for (let n = 1; n <= 5; n++) {
    fs.writeFileSync(main, 'study ' + n); const { words } = bring(chat('thread-both', 'Laptop', [['src/report.txt', 'laptop ' + n]]), work, 'both');
    assert.deepEqual([read(main), read(side), names().length], ['study ' + n, 'laptop ' + n, 2]); assert.match(words, /changed on both computers/);
    const p = pack(); assert.deepEqual(text(p), [['src/report.txt', 'study ' + n, true]]); assert.deepEqual(p.skipped, ['.moved-in/src/report (from Laptop).txt']); // the laptop has its own version
  }
  // worked on in the copy beside it: that one goes along, under the file's own name, and is never overwritten
  fs.writeFileSync(side, 'both together'); const soon = Date.now() / 1000 + 60; fs.utimesSync(side, soon, soon); let p = pack(); assert.deepEqual(text(p), [['src/report.txt', 'both together', true]]); assert.deepEqual(p.skipped, ['.moved-in/src/report.txt (an older copy)']);
  bring(chat('thread-both', 'Laptop', [['src/report.txt', 'laptop 9']]), work, 'both'); assert.deepEqual([names().length, read(side), read(main)], [2, 'both together', 'laptop 9']); // it had the one it replaces
  fs.writeFileSync(main, 'x'); fs.writeFileSync(side, 'y'); bring(chat('thread-both', 'Laptop', [['src/report.txt', 'laptop 10']]), work, 'both'); assert.deepEqual(names(), ['report (from Laptop 2).txt', 'report (from Laptop).txt', 'report.txt']); assert.deepEqual([read(main), read(side)], ['x', 'y']);
  // two versions over there: this computer keeps its own as well
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-moved-other-')); bring(chat('thread-apart', 'Laptop', [['a.txt', 'same']]), other, 'apart'); const b = chat('thread-apart', 'Laptop', [['a.txt', 'theirs']]); b.files[0].apart = true; bring(b, other, 'apart');
  assert.deepEqual(fs.readdirSync(path.join(other, '.moved-in')).sort(), ['a (from Laptop).txt', 'a.txt']); assert.equal(read(path.join(other, '.moved-in/a.txt')), 'same');
  // copies from an older version of the bridge are not carried on
  const { h } = bring(chat('thread-old', 'Laptop', [['.moved-in/from-Study-PC-42de19/from-A-aaaaaa/a.txt', 'x'], ['b.txt', 'y']]), other, 'old'); assert.deepEqual(h.files.map(f => f.placed), ['.moved-in/b.txt']); assert.equal(h.skipped.length, 1);
  for (const d of [work, other]) fs.rmSync(d, { recursive: true, force: true });
});

test('files with secrets, and files that start something, stay on their computer and are listed', () => {
  const bad = ['.env', '.env.local', 'config/prod.env', 'server.pem', 'keys/id_rsa', 'id_ed25519.pub', 'app.jks', 'credentials.json', 'secrets.yaml', 'client_secret_1.json', 'terraform.tfstate', '.npmrc', 'Notes.lnk', 'site.URL', 'x.scf', 'a.library-ms', 'sub/desktop.ini', 'setup.exe', 'run.bat', 'x.hta', 'x.reg', 'a.vbs', 'AGENTS.md', '.claude/settings.json'], good = ['environment.md', 'src/secrets.js', 'keyboard.txt', 'src/tokens.css', 'main.py', 'run.js', 'key.md', 'package.json'];
  for (const f of bad) assert.equal(moved.staysBehind(f), true, f); for (const f of good) assert.equal(moved.staysBehind(f), false, f);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-moved-secret-')), files = [...bad, ...good].map(rel => { const full = path.join(work, rel); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, 'top secret'); return { rel, name: path.basename(rel), full, size: 10 }; });
  const p = moved.pack({ name: 'Study', project: 'p', id: 'secret', title: 't', items: [], files }); assert.deepEqual(p.files.map(f => f.path).sort(), [...good].sort()); assert.deepEqual(p.skipped, bad); // they don't leave this computer
  const { h, words } = bring(chat('thread-secret', 'Laptop', [...bad, ...good].map(f => [f, 'x'])), path.join(work, 'src'), 'secret2'); assert.equal(h.skipped.length, bad.length); assert.equal(h.files.filter(f => f.placed).length, good.length); assert.match(words, /stayed on Laptop/); // and none is put down here
  fs.rmSync(work, { recursive: true, force: true });
});
