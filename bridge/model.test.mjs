// Run with: node --test bridge/model.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// A pretend LM Studio in its own home folder: "big" has saved settings, "other" has none.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-model-')), inner = path.join(home, '.lmstudio', '.internal'), data = path.join(home, 'data');
fs.mkdirSync(path.join(inner, 'user-concrete-model-default-config', 'maker'), { recursive: true }); fs.mkdirSync(data);
fs.writeFileSync(path.join(inner, 'user-concrete-model-default-config', 'maker', 'big.json'), JSON.stringify({ load: { fields: [{ key: 'llm.load.contextLength', value: 204800 }] } }));
fs.writeFileSync(path.join(data, 'models.json'), JSON.stringify([{ key: 'maker/big', label: 'Big' }, { key: 'maker/other', label: 'Other' }]));
let loaded = [];
const studio = http.createServer((q, r) => r.end(JSON.stringify({ data: loaded.map(([id, n]) => ({ id, state: 'loaded', type: 'llm', loaded_context_length: n })) }))).listen(0, '127.0.0.1');
await new Promise(ok => studio.once('listening', ok));
fs.writeFileSync(path.join(inner, 'http-server-config.json'), JSON.stringify({ port: studio.address().port }));
Object.assign(process.env, { USERPROFILE: home, HOME: home, BIONIC_PHONE_DATA: data });
const { look, contextOf, sized, change, isLoaded, modelState } = await import('./model.mjs');
const see = async l => { loaded = l; await look(); };
test.after(() => studio.close());

test('the size in LM Studio\'s saved settings counts before a model was ever loaded', async () => {
  await see([]);
  assert.equal(contextOf('maker/big'), 204800);
  assert.equal(sized('maker/big'), true);
});
test('without settings it is only a guess, and says so', async () => {
  await see([]);
  assert.equal(sized('maker/other'), false);
  assert.ok(contextOf('maker/other') > 0);
  assert.equal(sized(null), false);
});
test('a tool that loads it smaller for a moment changes the size only for that moment', async () => {
  await see([['maker/big', 8192]]); assert.equal(contextOf('maker/big'), 8192);
  await see([]); assert.equal(contextOf('maker/big'), 204800);
});
test('a model without saved settings keeps the last size it had', async () => {
  await see([['maker/other', 65536]]); await see([]);
  assert.equal(contextOf('maker/other'), 65536);
  assert.equal(sized('maker/other'), true);
});
test('asking for a model that is already loaded does nothing, so there is never a second copy', async () => {
  await see([['maker/big', 204800]]);
  assert.equal(change('load', 'maker/big'), true);
  for (let i = 0; i < 100 && !isLoaded('maker/big'); i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(isLoaded('maker/big'), true);
  assert.equal(modelState().problem, null);
});
