import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { pack, openWords, pieces } from './words.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-meaning-test-')), lib = path.join(tmp, 'ort');
process.env.BIONIC_PHONE_DATA = path.join(tmp, 'data'); process.env.BIONIC_PHONE_ORT = lib; fs.mkdirSync(lib); fs.writeFileSync(path.join(lib, 'onnxruntime_binding.node'), 'not a library');
const m = await import('./meaning.mjs'), dir = path.join(tmp, 'data', 'meaning');
after(async () => { await m.dropMeaning(); fs.rmSync(tmp, { recursive: true, force: true }); });

const exe = path.join(import.meta.dirname, 'Pictures.exe'); // made by build.ps1
const windows = process.platform === 'win32' && process.arch === 'x64';
test('words are cut by the order of the rules, and unknown signs become bytes', () => {
  const vocab = { a: 1, b: 2, c: 3, '▁': 4, ab: 5, bc: 6, abc: 7, '▁a': 8 }; for (let i = 0; i < 256; i++) vocab[`<0x${i.toString(16).toUpperCase().padStart(2, '0')}>`] = 100 + i;
  const from = path.join(tmp, 't.json'), to = path.join(tmp, 'w.bin'); fs.writeFileSync(from, JSON.stringify({ model: { vocab, merges: [['b', 'c'], ['a', 'b'], ['a', 'bc'], ['▁', 'a']] } }));
  pack(from, to); const w = openWords(to);
  assert.deepEqual(w('abc'), [7]); assert.deepEqual(w('abab'), [5, 5]); assert.deepEqual(w(' a b'), [8, 4, 2]); assert.deepEqual(w(''), []); assert.deepEqual(w('é'), [100 + 0xc3, 100 + 0xa9]); assert.deepEqual(w('bcbc'), [6, 6]);
});
test('long texts are cut where a sentence ends, short ones are left out', () => {
  assert.deepEqual(pieces('ok, thanks'), []); assert.deepEqual(pieces(''), []); assert.deepEqual(pieces('🎉'.repeat(50)), []);
  const t = 'This is a sentence about something. '.repeat(60), p = pieces(t); assert.ok(p.length >= 2); for (const [a, b] of p) { assert.ok(b - a <= 900); assert.match(t.slice(a, b), /^This/); }
  assert.equal(pieces('x'.repeat(50000)).length, 8); // one enormous text can't keep it busy forever
  for (const [a, b] of pieces('😀abcdefg'.repeat(900))) assert.ok(!/^[\udc00-\udfff]|[\ud800-\udbff]$/.test('😀abcdefg'.repeat(900).slice(a, b))); // never through the middle of a sign
});
test('without the model, a search gives nothing and nothing starts', { skip: !windows }, async () => {
  assert.equal(m.meaning().state, 'none'); assert.ok(m.meaning().mb > 100); assert.deepEqual(await m.alike('router'), []);
  m.keepUp(() => { throw new Error('should not be asked'); }, [], true);
});
test('a library that does not load turns it off, and the bridge goes on', { skip: !windows }, async () => {
  await m.dropMeaning(); fs.mkdirSync(dir, { recursive: true }); // files of the right size, so that it believes they are there
  for (const [f, n] of [['model_q4.onnx', 490742], ['model_q4.onnx_data', 174028800], ['vision_encoder_q4.onnx', 159400], ['vision_encoder_q4.onnx_data', 108957696], ['tokenizer.json', 32170510]]) { const h = fs.openSync(path.join(dir, f), 'w'); fs.ftruncateSync(h, n); fs.closeSync(h); }
  assert.equal(m.meaning().state, 'ready'); assert.deepEqual(await m.alike('router'), []);
  assert.equal(m.meaning().state, 'broken'); assert.equal(m.meaning().problem, 'library'); assert.deepEqual(await m.alike('router'), []);
  m.getMeaning(); assert.equal(m.meaning().state, 'ready'); // "Try again"
  await m.dropMeaning(); assert.equal(fs.existsSync(dir), false); assert.equal(m.meaning().state, 'none');
});

// The real model, where it is: BIONIC_TEST_MEANING=<folder with the five files>. It is too large to download for every check.
const real = process.env.BIONIC_TEST_MEANING;
test('it learns, finds, notices changes, and forgets deleted chats', { skip: !real || !windows, timeout: 110000 }, async () => {
  const { fork } = await import('node:child_process'), d = path.join(tmp, 'real'); fs.mkdirSync(d); for (const f of ['model_q4.onnx', 'model_q4.onnx_data', 'vision_encoder_q4.onnx', 'vision_encoder_q4.onnx_data', 'tokenizer.json']) fs.copyFileSync(path.join(real, f), path.join(d, f));
  const file = path.join(tmp, 'chats.sqlite'), db = new DatabaseSync(file); db.exec('CREATE TABLE chat_entries(id TEXT, previous_id TEXT, entry_json TEXT)');
  const say = (id, prev, text, more = {}) => db.prepare('INSERT INTO chat_entries VALUES(?, ?, ?)').run(id, prev, JSON.stringify({ type: 'message', message: { role: 'user', parts: [{ type: 'text', text }] }, ...more }));
  say('a1', null, 'When I brake there is a squeaking sound from the front wheels of my car'); say('b1', null, 'How long should the dough of my sourdough bread rise?'); say('c1', null, 'secret elephants in the basement', { hidden: true }); db.prepare('INSERT INTO chat_entries VALUES(?, ?, ?)').run('e1', null, '{broken');
  const start = async () => { const w = fork(new URL('./meaning-worker.mjs', import.meta.url), [d, path.join(import.meta.dirname, 'ort'), exe], { serialization: 'advanced', execArgv: ['--no-warnings'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }); const waits = []; w.on('message', x => { for (const y of [...waits]) if (y.is(x)) { waits.splice(waits.indexOf(y), 1); y.ok(x); } }); w.next = is => new Promise(ok => waits.push({ is, ok })); await w.next(x => x.ready); return w; };
  const chat = (id, head, title = '') => ({ id, head, title, updated: 1, working: false });
  const sync = async (w, chats) => { const end = w.next(x => x.left === 0), t = setTimeout(() => {}, 60000); w.send({ do: 'sync', drop: [/<x>.*?<\/x>/g], sets: [{ project: 'p', db: file, chats }] }); await end; await new Promise(ok => setTimeout(ok, 1500)); clearTimeout(t); };
  let n = 0; const find = async (w, q) => { const id = ++n, got = w.next(x => x.id === id); w.send({ do: 'find', id, q, least: .07, most: 9 }); return (await got).list; };
  let w = await start(); await sync(w, [chat('a', 'a1'), chat('b', 'b1'), chat('c', 'c1'), chat('e', 'e1'), chat('gone', 'nothing')]);
  assert.equal((await find(w, 'vehicle repair'))[0].id, 'a'); assert.match((await find(w, 'vehicle repair'))[0].text, /squeaking/); assert.equal((await find(w, 'baking'))[0].id, 'b');
  assert.ok(!(await find(w, 'animals in the cellar')).some(x => x.id === 'c')); // hidden messages stay hidden
  say('a2', 'a1', 'Something else: which telescope is good to look at Saturn?'); await sync(w, [chat('a', 'a2'), chat('b', 'b1')]); assert.equal((await find(w, 'astronomy'))[0].id, 'a'); assert.equal((await find(w, 'vehicle repair'))[0].id, 'a');
  await sync(w, [chat('b', 'b1')]); assert.ok(!(await find(w, 'vehicle repair')).some(x => x.id === 'a')); // deleted
  w.kill('SIGKILL'); await new Promise(ok => w.once('exit', ok)); w = await start(); assert.equal((await find(w, 'baking'))[0].id, 'b'); // it was killed, and still knows
  w.kill(); await new Promise(ok => w.once('exit', ok)); for (const x of ['', '-wal', '-shm']) fs.rmSync(path.join(d, 'index.sqlite' + x), { force: true }); fs.writeFileSync(path.join(d, 'index.sqlite'), 'this is not a database, but it is long enough to look at'.repeat(50)); w = await start(); await sync(w, [chat('b', 'b1')]); assert.equal((await find(w, 'baking'))[0].id, 'b'); // damaged, made again
  if (fs.existsSync(exe)) { // pictures: one you sent, one the model looked at, one that is damaged, one whose file is gone, and a name that tries to leave the folder
    const { execFileSync } = await import('node:child_process'), box = path.join(tmp, 'p'); fs.mkdirSync(path.join(box, 'files', 'ab'), { recursive: true }); const file2 = path.join(box, 'ng-sessions.sqlite'), d2 = new DatabaseSync(file2); d2.exec('CREATE TABLE chat_entries(id TEXT, previous_id TEXT, entry_json TEXT); CREATE TABLE file_references(source_kind TEXT, source_id TEXT, file_sha256_base64 TEXT, file_store_key TEXT)');
    const draw = (f, back, shape) => execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Drawing; $b=New-Object Drawing.Bitmap 400,300; $g=[Drawing.Graphics]::FromImage($b); $g.Clear([Drawing.Color]::${back}); ${shape}; $b.Save('${f}')`]);
    draw(path.join(box, 'sun.png'), 'DeepSkyBlue', "$g.FillEllipse([Drawing.Brushes]::Yellow,240,20,90,90); $g.FillRectangle([Drawing.Brushes]::ForestGreen,0,220,400,80)"); draw(path.join(box, 'word.png'), 'White', "$g.DrawString('INVOICE  Total 250 euro', (New-Object Drawing.Font 'Arial',22), [Drawing.Brushes]::Black, 10, 120)");
    const keep = (k, b) => { if (b) fs.writeFileSync(path.join(box, 'files', k.slice(0, 2), k.slice(2)), b); d2.prepare("INSERT INTO file_references VALUES('chatEntry', 'x', ?, ?)").run('sum' + k, k); }, pic = (id, sum, tool) => d2.prepare('INSERT INTO chat_entries VALUES(?, NULL, ?)').run(id, JSON.stringify({ type: 'message', message: { role: tool ? 'tool' : 'user', parts: [tool ? { type: 'toolCallResult', result: [{ type: 'image', fileSha256Base64: sum }] } : { type: 'image', fileSha256Base64: sum + '=' }] } }));
    keep('ab0000000001', fs.readFileSync(path.join(box, 'sun.png'))); keep('ab0000000002', fs.readFileSync(path.join(box, 'word.png'))); keep('ab0000000003', Buffer.from('not a picture')); keep('ab0000000004'); keep('../../../etc/x');
    pic('s', 'sumab0000000001'); pic('t', 'sumab0000000002', true); pic('x', 'sumab0000000003'); pic('g', 'sumab0000000004'); pic('o', 'sum../../../etc/x'); pic('u', 'unknown');
    const sync2 = async () => { const end = w.next(x => x.left === 0), t = setTimeout(() => {}, 60000); w.send({ do: 'sync', drop: [], sets: [{ project: 'q', db: file2, chats: ['s', 't', 'x', 'g', 'o', 'u'].map(k => chat(k, k)) }] }); await end; await new Promise(ok => setTimeout(ok, 3000)); clearTimeout(t); };
    await sync2(); const all = async q => (await find(w, q)).filter(x => x.picture); assert.equal((await all('a sunny landscape'))[0]?.id, 's'); assert.equal((await all('invoice'))[0]?.id, 't'); assert.equal(Buffer.from((await all('invoice'))[0].picture, 'base64').readUInt16BE(0), 0xffd8);
    for (const q of ['a sunny landscape', 'invoice', 'anything']) for (const x of await all(q)) assert.ok(['s', 't'].includes(x.id)); d2.close();
  }
  const off = new Promise(ok => w.once('exit', ok)); w.disconnect(); await off; db.close(); // the bridge is gone, so it goes too
});
