import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';

const uiDir = path.join(import.meta.dirname, 'ui');
const load = (ctx, file) => vm.runInContext(fs.readFileSync(path.join(uiDir, file), 'utf8'), ctx, { filename: file });

function makeNode(tag) {
  const node = {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    href: '',
    target: '',
    rel: '',
    hidden: false,
    dataset: {},
    attrs: {},
    style: { setProperty() {} },
    children: [],
    childNodes: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
    append(...items) {
      for (const x of items) {
        this.childNodes.push(x);
        if (x && typeof x === 'object') this.children.push(x);
      }
    },
    replaceChildren(...items) { this.children = []; this.childNodes = []; this.append(...items); },
    addEventListener() {},
    classList: { add() {}, remove() {}, toggle() {} },
  };
  return node;
}

function makeSandbox(extra = {}) {
  const listeners = new Map();
  const ctx = {
    console,
    performance: { now: () => Date.now() },
    AbortSignal: { timeout: () => undefined },
    AbortController,
    navigator: { onLine: true },
    TextDecoder,
    URL,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    RegExp,
    Promise,
    Error,
    Number,
    String,
    Boolean,
    setTimeout,
    clearTimeout,
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    listenerCount(type) { return listeners.get(type)?.size ?? 0; },
    document: {
      hidden: false,
      createElement: makeNode,
      createElementNS: (_, tag) => makeNode(tag),
      createDocumentFragment: () => makeNode('#fragment'),
      getElementById: () => makeNode('div'),
      addEventListener() {},
    },
    $: () => makeNode('div'),
    matchMedia: () => ({ matches: false }),
    ...extra,
  };
  return vm.createContext(ctx);
}

test('net.js keeps net.misses incremented on HTTP 503 and rejects non-JSON 500 in post()', async () => {
  const ctx = makeSandbox({
    fetch: async (url) => url.includes('503')
      ? { ok: false, status: 503, headers: { get: () => 'application/json' }, json: async () => ({ error: 'bionicdata' }) }
      : { ok: false, status: 500, headers: { get: () => 'text/plain' }, json: async () => { throw new SyntaxError('not json'); } },
  });
  load(ctx, 'text.js');
  load(ctx, 'net.js');
  await assert.rejects(() => vm.runInContext("get('/api/status?503', { quiet: true })", ctx), /http 503/);
  assert.equal(vm.runInContext('net.misses', ctx), 0); // misses incremented by caller, not reset by ask()
  vm.runInContext('net.misses = 2', ctx);
  await assert.rejects(() => vm.runInContext("get('/api/status?503', { quiet: true })", ctx), /http 503/);
  assert.equal(vm.runInContext('net.misses', ctx), 2);
  const res = await vm.runInContext("post('/api/send', {}, { quiet: true, again: false })", ctx);
  assert.equal(res.error, 'unsure');
  assert.equal(ctx.listenerCount('online'), 0);
});

test('net.js cleans up online listener after retry timer wins', async () => {
  let calls = 0;
  const ctx = makeSandbox({
    fetch: async () => {
      if (++calls === 1) throw new Error('offline');
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ ok: true }) };
    },
    setTimeout: (fn) => { queueMicrotask(fn); return 1; },
    clearTimeout() {},
  });
  load(ctx, 'text.js');
  load(ctx, 'net.js');
  const res = await vm.runInContext("post('/api/send', { key: 'k1' }, { quiet: true, again: true })", ctx);
  assert.equal(res.ok, true);
  assert.equal(ctx.listenerCount('online'), 0);
});

test('text.js blocks javascript: links and sets rel=noopener noreferrer on https links', () => {
  const ctx = makeSandbox();
  load(ctx, 'text.js');
  const frag = vm.runInContext("render('[bad](javascript:alert(1)) [ok](https://example.com)')", ctx);
  const p = frag.children[0];
  assert.equal(p.childNodes.some(n => n?.tagName === 'A' && /^javascript:/i.test(n.href)), false);
  const a = p.children.find(n => n.tagName === 'A');
  assert.equal(a.href, 'https://example.com');
  assert.equal(a.rel, 'noopener noreferrer');
  assert.equal(a.target, '_blank');
});

test('speed.js produces non-NaN SVG paths for zero speeds and equal time range', () => {
  const ctx = makeSandbox({
    status: { model: { name: 'Test' } },
    shortTime: () => 'now',
    clock: () => '12:00',
    buzz() {},
    requestAnimationFrame() {},
    speedRange: 'live',
  });
  load(ctx, 'text.js');
  load(ctx, 'speed.js');
  const row = vm.runInContext("speedRow({ state: 'idle', speed: 0, recent: [0, 0, 0] }, () => {})", ctx);
  const svg = row.children.find(c => c.tagName === 'SVG');
  assert.equal(svg.children[0].attrs.d.includes('NaN'), false);
  const ch = vm.runInContext("chart({ from: 1000, to: 1000, now: 1000, state: 'idle', points: [[1000, 10]] })", ctx);
  const chartSvg = ch.children.find(c => c.tagName === 'SVG');
  assert.equal(chartSvg.children.some(n => JSON.stringify(n.attrs).includes('NaN')), false);
});

test('more.js handOver uploads clips and toBionic preserves identical prior message when asked', async () => {
  const calls = [];
  const ctx = makeSandbox({
    online: true,
    unpaired: false,
    status: { canSend: true, model: { none: true } },
    pcs: [], thisPc: () => 'PC', own: { get: () => [{ id: 'p-1', title: 'Chat', items: [{ who: 'you', text: 'same', at: 1 }], updated: 1 }], set() {} },
    store: { get: () => [], set() {} },
    fresh: {},
    pending: null,
    open: null,
    talking: null,
    listKey: '',
    chatsTag: '',
    why: {},
    phone: {},
    pcName: () => 'PC',
    isNew: () => false,
    canAnswer: () => true,
    modelState: () => 'loaded',
    drawPending() {},
    drawSend() {},
    drawList() {},
    draw() {},
    clearPending() {},
    fetchChats: async () => {},
    upload: async (f) => { calls.push(['upload', f.id]); },
    post: async (url, body) => { calls.push([url, body]); return { ok: true, id: 'c1', project: 'p1' }; },
  });
  load(ctx, 'text.js');
  load(ctx, 'more.js');
  const p = vm.runInContext("({ chat: { id: 'p-1', project: 'phone' }, text: 'same', key: 'k1', photos: ['data'], clips: [{ id: 'u-clip1', name: 'a.txt', blob: { size: 5, type: 'text/plain' } }] })", ctx);
  ctx.pending = p;
  await ctx.handOver(p, (e, w) => assert.fail(`unexpected fail: ${e} ${w}`));
  assert.equal(calls[0][0], 'upload');
  assert.equal(calls[0][1], 'u-clip1');
  const imp = calls.find(c => c[0] === '/api/import');
  assert.equal(imp[1].items.length, 1); // prior identical message NOT dropped
  const send = calls.find(c => c[0] === '/api/send');
  assert.deepEqual([...send[1].photos], ['data']);
  assert.equal(send[1].files[0].id, 'u-clip1');
});

test('talk.js blocks javascript: source URLs, clears readIds on hush(), and flushes trailing SSE line', async () => {
  const nodes = {
    talkState: makeNode('div'),
    orb: makeNode('div'),
    talkMute: makeNode('button'),
    talkYou: makeNode('div'),
    talkIt: makeNode('div'),
    talkWho: makeNode('div'),
  };
  nodes.talkMute.append(makeNode('i'), makeNode('span'));
  const ctx = makeSandbox({
    $: id => nodes[id] ?? makeNode('div'),
    online: true,
    unpaired: false,
    status: { model: { name: 'Model' } },
    thisPc: () => 'PC',
    own: { get: () => ({}), set() {} },
    phone: { hush() {} },
    plain: s => s,
    glow: { gl: false },
    fetch: async () => {
      const enc = new TextEncoder();
      const chunks = [enc.encode('data: {"add":"Hello"}')]; // no trailing newline
      let i = 0;
      return {
        ok: true,
        status: 200,
        body: { getReader: () => ({ read: async () => i < chunks.length ? { done: false, value: chunks[i++] } : { done: true } }) },
      };
    },
  });
  load(ctx, 'text.js');
  load(ctx, 'talk.js');
  vm.runInContext("readIds.add('all'); hush();", ctx);
  assert.equal(vm.runInContext('readIds.size', ctx), 0);
  vm.runInContext("talking = { state: 'speaking', words: '', told: '', sources: [{ url: 'javascript:alert(1)', title: 'bad' }, { url: 'https://good.example', title: 'good' }] }; drawTalk();", ctx);
  const srcP = nodes.talkIt.children.find(c => c.className === 'sources');
  assert.equal(srcP.children.length, 1);
  assert.equal(srcP.children[0].href, 'https://good.example');
  const got = [];
  await ctx.pcAnswers([{ who: 'you', text: 'hi' }], false, x => got.push(x), new AbortController().signal);
  assert.deepEqual(got, ['Hello']);
});
