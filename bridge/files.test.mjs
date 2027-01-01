import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { findFile, listFolder, onePage, PAGE_MOST, typeOf, zip } from './files.mjs';

let root;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-files-test-'));
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git', 'config'), 'secret');
  fs.writeFileSync(path.join(root, 'hello.txt'), 'hello');
  fs.writeFileSync(path.join(root, 'sub', 'a.txt'), 'alpha');
  fs.writeFileSync(path.join(root, 'icon.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  fs.writeFileSync(path.join(root, 'index.html'), '<link rel="icon" data-name="icon.png" href="icon.png">');
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('typeOf maps known extensions and defaults to octet-stream', () => {
  assert.equal(typeOf('a.HTML'), 'text/html');
  assert.equal(typeOf('b.mjs'), 'text/javascript');
  assert.equal(typeOf('c.unknown'), 'application/octet-stream');
});

test('findFile blocks path traversal and .git files', () => {
  assert.equal(findFile(root, '../outside.txt'), null);
  assert.equal(findFile(root, '.git/config'), null);
  assert.equal(findFile(root, 'hello.txt\0.png'), null);
  const hit = findFile(root, 'sub/a.txt');
  assert.equal(hit?.rel, 'sub/a.txt');
  assert.equal(hit?.size, 5);
});

test('listFolder hides .git and sorts folders before files', () => {
  const res = listFolder(root, '');
  assert.ok(res);
  assert.equal(res.items[0].folder, true);
  assert.equal(res.items[0].name, 'sub');
  assert.equal(res.items.some(i => i.name === '.git'), false);
  assert.equal(listFolder(root, '.git'), null);
  assert.equal(listFolder(root, '..'), null);
});

test('onePage only replaces the href attribute value on non-stylesheet links', () => {
  const file = findFile(root, 'index.html');
  const html = onePage(root, file);
  assert.match(html, /data-name="icon\.png"/);
  assert.match(html, /href="data:image\/png;base64,/);
});

test('onePage builds in styles, scripts and pictures', () => {
  fs.writeFileSync(path.join(root, 'look.css'), `a { background: url(icon.png) } b { background: url( "icon.png" ) } c { background: url('https://x.example/a.png') }`); fs.writeFileSync(path.join(root, 'run.js'), 'go()');
  fs.writeFileSync(path.join(root, 'whole.html'), '<link rel="stylesheet" href="look.css"><script src="run.js"></script><img alt="x" src="icon.png">');
  const html = onePage(root, findFile(root, 'whole.html')); assert.equal(html.match(/data:image\/png;base64,/g).length, 3); assert.match(html, /go\(\)/); assert.match(html, /https:\/\/x\.example/); assert.doesNotMatch(html, /<link|src="run/);
});

test('onePage stays quick, whatever is in the file', () => {
  fs.writeFileSync(path.join(root, 'one.css'), 'a{}');
  const n = 2e6, slow = { link: '<link ', script: '<script ', img: '<img ', both: '<script>  ', src: '<img src=', local: '<img src="icon.png">', sheet: '<link rel="stylesheet" href="one.css">' };
  for (const [name, part] of Object.entries(slow)) { fs.writeFileSync(path.join(root, 'slow.html'), part.repeat(n / part.length)); const at = performance.now(); onePage(root, findFile(root, 'slow.html')); assert.ok(performance.now() - at < 10000, name); }
  for (const part of ['url(', "url('", 'url("a', 'url(a ', 'url( ' + ' '.repeat(5000), 'url(a' + ' '.repeat(5000)]) { fs.writeFileSync(path.join(root, 'slow.css'), part.repeat(n / part.length)); fs.writeFileSync(path.join(root, 'slow.html'), '<link rel="stylesheet" href="slow.css">'); const at = performance.now(); onePage(root, findFile(root, 'slow.html')); assert.ok(performance.now() - at < 10000, part.trim()); }
  const big = '<img src="icon.png">'.repeat(PAGE_MOST / 20 + 1); fs.writeFileSync(path.join(root, 'big.html'), big); assert.equal(onePage(root, findFile(root, 'big.html')), big); // too large to build: as it is
});

test('zip creates a valid PK archive containing entries', () => {
  const f1 = findFile(root, 'hello.txt');
  const f2 = findFile(root, 'sub/a.txt');
  const buf = zip([f1, f2]);
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  const endOffset = buf.length - 22;
  assert.equal(buf.readUInt32LE(endOffset), 0x06054b50);
  assert.equal(buf.readUInt16LE(endOffset + 8), 2);
});

test('a folder on another computer is refused without looking it up', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-list-')), real = fs.realpathSync.native, seen = [];
  fs.realpathSync.native = p => { seen.push(String(p)); return real(p); };
  try { for (const p of ['\\\\192.0.2.1\\share', '//192.0.2.1/share', '..', 'C:\\Windows']) assert.equal(listFolder(root, p), null); } finally { fs.realpathSync.native = real; }
  assert.ok(seen.every(p => p === root), seen.join());
  assert.equal(listFolder(root, '').total, 0);
});
