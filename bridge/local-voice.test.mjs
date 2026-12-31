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
