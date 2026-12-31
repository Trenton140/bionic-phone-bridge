import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { findFile, listFolder, onePage, typeOf, zip } from './files.mjs';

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

test('zip creates a valid PK archive containing entries', () => {
  const f1 = findFile(root, 'hello.txt');
  const f2 = findFile(root, 'sub/a.txt');
  const buf = zip([f1, f2]);
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  const endOffset = buf.length - 22;
  assert.equal(buf.readUInt32LE(endOffset), 0x06054b50);
  assert.equal(buf.readUInt16LE(endOffset + 8), 2);
});
