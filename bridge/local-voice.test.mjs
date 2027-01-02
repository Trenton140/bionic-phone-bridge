import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-voice-test-'));
process.env.BIONIC_PHONE_DATA = tmp;
const lv = await import('./local-voice.mjs');

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('isLocal recognizes valid pc: speaker names only', () => {
  assert.equal(lv.isLocal('pc:Everly'), true);
  assert.equal(lv.isLocal('pc:UnknownVoice'), false);
  assert.equal(lv.isLocal('Aoede'), false);
  assert.equal(lv.isLocal(null), false);
});

test('english() accepts English and rejects other scripts/languages', () => {
  assert.equal(lv.english('The quick brown fox is going to the store with you.'), true);
  assert.equal(lv.english('Ceci est une phrase pour vous et nous avec des mots.'), false);
  assert.equal(lv.english('こんにちは世界、今日は良い天気ですね。'), false);
});

test('localVoice reports none before download', () => {
  const state = lv.localVoice();
  assert.equal(state.state, 'none');
  assert.ok(state.voices.includes('Everly'));
  assert.ok(state.mb > 0);
});

test('more voices are known by name, and only those', () => {
  for (const n of ['Zoey', 'Elodie-Rose', 'Captain Silas Blackwater']) assert.equal(lv.isLocal('pc:' + n), true, n);
  for (const n of ['../../x', 'zoey', 'Zoey ', '', 'constructor']) assert.equal(lv.isLocal('pc:' + n), false, n);
  assert.equal(lv.localVoice().more, undefined); // they need the first ones
});

test('a voice that is not here is refused, and an update does not take away the ones that are', async () => {
  const dir = path.join(tmp, 'voice'), src = fs.readFileSync(new URL('./local-voice.mjs', import.meta.url), 'utf8'), put = (n, size) => { const h = fs.openSync(path.join(dir, n), 'w'); fs.ftruncateSync(h, size); fs.closeSync(h); }; fs.mkdirSync(dir, { recursive: true });
  const names = lv.localVoice().voices; await lv.dropVoice(); fs.mkdirSync(dir, { recursive: true }); // it forgets that nothing was here
  for (const [, n, size] of src.matchAll(/\['([\w.]+)', MODEL \+ '[^']+', (\d+),/g)) put(n, +size); for (const n of names) put(n + '.safetensors', 256136); // just what 4.9 had
  const now = lv.localVoice(); assert.equal(now.state, 'ready'); assert.equal(now.more.state, 'none'); assert.equal(now.more.count, 34);
  await assert.rejects(async () => { for await (const b of lv.localSpeech('Hello there, how are you?', 'pc:Zoey')) assert.ok(b); }, { code: 'novoice' });
  await lv.dropVoice(); assert.equal(fs.existsSync(dir), false);
});
