// The app's screens against a pretend computer: what happens on a bad connection, and when the app is closed in the middle of something.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';

const ui = path.join(import.meta.dirname, 'ui'), FILES = ['text.js', 'net.js', 'speed.js', 'more.js', 'talk.js', 'extras.js', 'app.js'];
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (is, most = 5000) => { for (const from = Date.now(); Date.now() - from < most; await wait(5)) if (is()) return true; return false; };

/** Just enough of a web page to run the screens' code. It draws nothing. */
class Node {
  constructor(tag) { Object.assign(this, { tagName: tag.toUpperCase(), nodes: [], parentNode: null, attrs: {}, dataset: {}, style: { setProperty() {} }, hidden: false, className: '', value: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0, on: {} }); }
  get childNodes() { return this.nodes; } get children() { return this.nodes.filter(n => n instanceof Node); } get firstChild() { return this.nodes[0] ?? null; } get lastChild() { return this.nodes.at(-1) ?? null; } get lastElementChild() { return this.children.at(-1) ?? null; } get firstElementChild() { return this.children[0] ?? null; }
  get isConnected() { for (let n = this; n; n = n.parentNode) if (n.root) return true; return false; }
  get textContent() { return this.nodes.map(n => n instanceof Node ? n.textContent : n).join(''); } set textContent(t) { this.replaceChildren(...(t === '' ? [] : [String(t)])); }
  get classList() { const list = () => this.className.split(' ').filter(Boolean), set = l => { this.className = [...new Set(l)].join(' '); }; return { add: c => set([...list(), c]), remove: c => set(list().filter(x => x !== c)), contains: c => list().includes(c), toggle: (c, on = !list().includes(c)) => set(on ? [...list(), c] : list().filter(x => x !== c)) }; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; }
  remove() { if (this.parentNode) this.parentNode.nodes = this.parentNode.nodes.filter(n => n !== this); this.parentNode = null; }
  append(...l) { for (const n of l) { if (n instanceof Node) { if (n.tagName === '#FRAGMENT') { this.append(...n.nodes.slice()); continue; } n.remove(); n.parentNode = this; } this.nodes.push(n instanceof Node ? n : String(n)); } }
  prepend(...l) { const was = this.nodes; this.nodes = []; this.append(...l); this.nodes.push(...was); }
  replaceChildren(...l) { for (const n of this.children) n.parentNode = null; this.nodes = []; this.append(...l); }
  addEventListener(k, f) { (this.on[k] ??= []).push(f); } removeEventListener() {}
  all() { return this.children.flatMap(n => [n, ...n.all()]); }
  querySelectorAll(s) { return this.all().filter(n => s === 'button' ? n.tagName === 'BUTTON' : s.startsWith('.') && n.classList.contains(s.slice(1))); } querySelector(s) { return this.querySelectorAll(s)[0] ?? null; }
  contains(n) { return n === this || this.all().includes(n); }
  click() { if (!this.disabled) this.onclick?.({ target: this, preventDefault() {} }); } focus() {} select() {} blur() {} scrollTo() {} getContext() { return null; }
  showModal() { this.open = true; } close() { this.open = false; }
}

/** One start of the app. saved: what the phone kept from the time before. pc(path, body, signal): what the computer answers. */
function start(pc, saved = {}, { own = {}, pcs = [], more = {} } = {}) {
  const ids = {}, listeners = {}, calls = [], timers = new Set(), body = new Node('body'); body.root = true;
  const byId = id => ids[id] ??= (() => { const n = new Node(['text', 'find'].includes(id) ? 'textarea' : ['sheet', 'big'].includes(id) ? 'dialog' : 'div'); n.id = id; body.append(n); return n; })();
  byId('chat').hidden = true;
  const keep = f => (...a) => { const t = f(...a); timers.add(t); t.unref?.(); return t; };
  const ctx = vm.createContext({
    console, performance, TextDecoder, TextEncoder, URL, AbortController, AbortSignal, Blob, Event, atob, btoa, crypto: globalThis.crypto, queueMicrotask, structuredClone, devicePixelRatio: 1,
    setTimeout: keep(setTimeout), setInterval: keep(setInterval), clearTimeout, clearInterval, requestAnimationFrame: () => 0, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: true, addEventListener() {} }),
    ResizeObserver: class { observe() {} }, EventSource: class { close() {} }, navigator: { onLine: true, userAgent: 'test' }, location: { reload() {} },
    history: { state: null, replaceState(s) { this.state = s; }, pushState(s) { this.state = s; }, back() {} },
    addEventListener: (k, f) => { (listeners[k] ??= new Set()).add(f); }, removeEventListener: (k, f) => { listeners[k]?.delete(f); }, dispatchEvent: e => { for (const f of [...listeners[e.type] ?? []]) f(e); },
    document: { hidden: false, body, documentElement: new Node('html'), activeElement: null, createElement: t => new Node(t), createElementNS: (_, t) => new Node(t), createDocumentFragment: () => new Node('#fragment'), getElementById: byId, addEventListener() {}, querySelectorAll: () => [] },
    fetch: async (url, o = {}) => {
      const sent = o.body && typeof o.body === 'string' ? JSON.parse(o.body) : null; calls.push({ url, body: sent });
      const out = await Promise.race([pc(url, sent, o.signal), new Promise((_, no) => { o.signal?.addEventListener('abort', () => no(new Error('aborted'))); if (o.signal?.aborted) no(new Error('aborted')); })]);
      if (out === undefined) throw new Error('no connection');
      return { ok: !out.status, status: out.status ?? 200, headers: { get: () => 'application/json' }, json: async () => out };
    },
  });
  ctx.window = ctx; ctx.Phone = { load: k => saved[k] ?? '', save: (k, v) => { saved[k] = v; }, ownLoad: k => own[k] ?? '', ownSave: (k, v) => { own[k] = v; }, files: () => true, pcs: () => JSON.stringify(pcs), ...more };
  for (const f of FILES) vm.runInContext(fs.readFileSync(path.join(ui, f), 'utf8'), ctx, { filename: f });
  return { run: code => vm.runInContext(code, ctx), $: byId, saved, calls, list: () => byId('rows').querySelectorAll('.row'), log: () => byId('log').textContent, open: title => byId('rows').querySelectorAll('.row').find(r => r.textContent.includes(title)).click(), write(t) { byId('text').value = t; byId('text').oninput(); }, send: () => byId('go').click(), fire: k => ctx.dispatchEvent(new Event(k)), close() { for (const t of timers) clearTimeout(t); } };
}
const now = Date.now(), CHATS = [
  { project: 'p1', projectName: 'No Project', id: 'c1', title: 'Garden plan', updated: now - 1000, preview: 'Hello' },
  { project: 'p1', projectName: 'No Project', id: 'c2', title: 'Bike lights', updated: now - 2000, preview: 'Hello', by: 'phone' },
];
/** A computer that works. "said" holds what arrived, once for each key. */
function computer(more = {}) {
  const said = new Map(), items = { c1: [{ key: 'a', entry: 'e1', who: 'you', text: 'First question', at: now }, { key: 'b', who: 'qwen', text: 'First answer' }], c2: [{ key: 'c', entry: 'e2', who: 'you', text: 'Which lights?', at: now }] };
  const pc = async (url, body, signal) => {
    const at = new URL(url, 'https://pc'), special = await more[at.pathname]?.(at, body, signal);
    if (special !== undefined) return special === 'lost' ? undefined : special;
    if (at.pathname === '/api/status') return { version: 'x', ui: 'u', canSend: true, bionic: 'ready', context: 1000, model: { state: 'loaded', canAnswer: true, name: 'Test', key: 'm' }, pc: { name: 'PC' } };
    if (at.pathname === '/api/chats') return { list: CHATS, tag: 't' };
    if (at.pathname === '/api/models' || at.pathname === '/api/projects') return [];
    if (at.pathname === '/api/chat') { const id = at.searchParams.get('id'); return { version: id + items[id]?.length, items: [...items[id] ?? []], start: 0, working: false }; }
    if (at.pathname === '/api/sent') return { sent: said.has(at.searchParams.get('key')) };
    if (at.pathname === '/api/send') {
      const id = body.id === 'new' ? 'c9' : body.id;
      if (!said.has(body.key)) { said.set(body.key, body.text); (items[id] ??= []).push({ key: body.key, entry: 'n' + said.size, who: 'you', text: body.text, at: Date.now() }); }
      return { ok: true, id, project: 'p1' };
    }
    return {};
  };
  return { pc, said, times: t => [...said.values()].filter(x => x === t).length };
}

test('chats are listed by where they began, and "All" shows both', async () => {
  const { pc } = computer(), app = start(pc);
  assert.ok(await until(() => app.list().length === 2));
  const [, onPc, onPhone] = app.$('tabs').children;
  onPhone.click(); assert.deepEqual(app.list().map(r => /Bike lights/.test(r.textContent)), [true]);
  onPc.click(); assert.deepEqual(app.list().map(r => /Garden plan/.test(r.textContent)), [true]);
  app.close();
  const again = start(pc, app.saved); // the choice is remembered
  assert.ok(await until(() => again.list().length === 1)); again.close();
});

test('a message shows at once, stays while it is on its way, and is never shown as sent too early', async () => {
  let let1; const gate = new Promise(r => { let1 = r; }), c = computer({ '/api/send': async () => { await gate; } }), app = start(c.pc);
  await until(() => app.list().length === 2); app.open('Garden plan'); await until(() => /First answer/.test(app.log()));
  app.write('Second question'); app.send();
  assert.match(app.log(), /Second question/);
  assert.equal(app.$('log').querySelectorAll('.wait').length, 1);
  assert.match(app.saved.outgoing, /Second question/);
  app.run('show(null)'); assert.match(app.$('rows').textContent, /Working now.*Garden plan.*Sending/); // you can leave the chat meanwhile
  app.run("show({ id: 'c1', project: 'p1', title: 'Garden plan' })"); assert.match(app.log(), /Second question/);
  let1(); assert.ok(await until(() => app.$('log').querySelectorAll('.wait').length === 0 && c.times('Second question') === 1));
  assert.ok(await until(() => app.saved.outgoing === '[]')); app.close();
});

test('an answer that got lost on the way does not send a message twice', async () => {
  let lost = 2; const c = computer(), real = c.pc, app = start(async (url, body, s) => { const r = await real(url, body, s); return url.startsWith('/api/send') && lost-- > 0 ? undefined : r; });
  await until(() => app.list().length === 2); app.open('Garden plan'); await until(() => /First answer/.test(app.log()));
  app.write('Only once'); app.send();
  assert.ok(await until(() => app.calls.filter(x => x.url === '/api/send').length >= 1 && app.saved.outgoing === '[]', 9000));
  assert.equal(c.times('Only once'), 1); app.close();
});

test('the app was closed while sending: the message is there again and goes out once', async () => {
  const dead = computer({ '/api/send': () => new Promise(() => {}) }), first = start(dead.pc);
  await until(() => first.list().length === 2); first.open('Garden plan'); await until(() => /First answer/.test(first.log()));
  first.write('Do not lose me'); first.send(); await wait(20); first.close();
  const c = computer(), app = start(c.pc, first.saved);
  assert.ok(await until(() => c.times('Do not lose me') === 1)); await wait(50);
  assert.equal(c.times('Do not lose me'), 1); assert.ok(await until(() => app.saved.outgoing === '[]')); app.close();
});

test('an old message, or one whose files are gone, is kept and waits for you', async () => {
  const saved = { outgoing: JSON.stringify([{ key: 'key-old-1', chat: { id: 'c1', project: 'p1', title: 'Garden plan' }, text: 'From this morning', files: [], arrived: false, at: Date.now() - 36e5 }, { key: 'key-file-1', chat: { id: 'c2', project: 'p1', title: 'Bike lights' }, text: 'See this photo', files: [{ id: 'u-12345678', name: 'a.jpg', size: 5, type: 'image/jpeg' }], arrived: false, at: Date.now() }]) };
  const c = computer(), app = start(c.pc, saved);
  assert.ok(await until(() => /Needs you/.test(app.$('rows').textContent))); await wait(30);
  assert.equal(c.said.size, 0); app.open('Garden plan'); assert.match(app.log(), /From this morning/); assert.match(app.log(), /Try again/);
  app.run('show(null)'); app.open('Bike lights'); assert.match(app.log(), /See this photo/); assert.match(app.log(), /Add them again/); app.close();
});

test('a message that the PC refuses is kept with the reason, and is not tried again by itself', async () => {
  let tries = 0, allowed = false; const c = computer({ '/api/status': async () => ({ version: 'x', ui: 'u', canSend: true, bionic: 'ready', context: 1000, model: { state: 'loaded', canAnswer: true, name: 'Test', key: 'm' }, pc: { name: 'PC', away: true } }), '/api/send': async () => { if (allowed) return; tries++; return { status: 403, error: 'answersoff' }; } }), app = start(c.pc);
  await until(() => app.list().length === 2); app.open('Garden plan'); await until(() => /First answer/.test(app.log()));
  app.run("setText('Tidy my folder'); goBtn.onclick()"); assert.ok(await until(() => /run commands without asking/.test(app.log())));
  assert.match(app.log(), /Tidy my folder/); assert.match(app.log(), /Change/); assert.match(app.log(), /Try again/);
  app.run('resume(); backOnline()'); app.fire('reached'); await wait(60); assert.equal(tries, 1);
  const kept = { outgoing: app.saved.outgoing }; app.close();
  const next = start(c.pc, kept); await until(() => next.list().length === 2); await wait(60); assert.equal(tries, 1); // also after the app was closed
  next.open('Garden plan'); assert.match(next.log(), /run commands without asking/);
  allowed = true; next.$('log').querySelectorAll('button').find(b => b.textContent === 'Try again').click();
  assert.ok(await until(() => c.times('Tidy my folder') === 1)); assert.ok(await until(() => next.saved.outgoing === '[]')); next.close();
});

test('a message refused from away waits until you are home, and goes out from there with one tap', async () => {
  let away = true, tries = 0; // away: connected through the relay
  const status = async () => ({ version: 'x', ui: 'u', canSend: true, bionic: 'ready', context: 1000, model: { state: 'loaded', canAnswer: true, name: 'Test', key: 'm' }, pc: { name: 'PC', answers: !away, ...(away ? { away: true, awayOff: true } : {}) } });
  const c = computer({ '/api/status': status, '/api/send': async () => { if (!away) return; tries++; return { status: 403, error: 'answersoff' }; } }), app = start(c.pc), names = () => app.$('log').querySelectorAll('button').map(b => b.textContent);
  await until(() => app.list().length === 2); app.open('Garden plan'); await until(() => /First answer/.test(app.log()));
  app.run("setText('Tidy my folder'); goBtn.onclick()"); assert.ok(await until(() => /Waiting until you're home/.test(app.log()))); assert.ok(names().includes('Change')); assert.ok(!names().includes('Send now'));
  app.run('show(null)'); assert.match(app.$('rows').textContent, /A message waits until you're home/); app.open('Garden plan');
  away = false; await app.run('tick()'); await app.run('tick()'); await wait(40); assert.equal(c.said.size, 0); // being home doesn't send it by itself
  assert.match(app.log(), /Ready to send/); assert.ok(!names().includes('Change')); app.run('show(null)'); await until(() => /A message is ready to send/.test(app.$('rows').textContent)); assert.match(app.$('rows').textContent, /A message is ready to send/); app.open('Garden plan');
  app.$('log').querySelectorAll('button').find(b => b.textContent === 'Send now').click(); assert.ok(await until(() => c.times('Tidy my folder') === 1)); assert.equal(tries, 1); app.close();
});

test('a refusal also stops messages and new chats that waited for the PC, and keeps them', async () => {
  let tries = 0; const c = computer({ '/api/send': async () => { tries++; return { status: 403, error: 'something new' }; } });
  const app = start(c.pc, { later: JSON.stringify([{ key: 'key-wait-1', chat: { id: 'c1', project: 'p1', title: 'Garden plan' }, text: 'It waited here', at: Date.now() }]) });
  await until(() => app.list().length === 2 && tries === 1); await until(() => /was not sent/.test(app.$('rows').textContent));
  app.run("{ const p = newPhoneChat('A new idea'); p.items.push({ who: 'you', text: 'A new idea', at: Date.now() }); waitHere(p); keepPhone(); }");
  await app.run('backOnline()'); assert.equal(tries, 2); await app.run('backOnline()'); assert.equal(tries, 2);
  app.open('Garden plan'); assert.match(app.log(), /It waited here/); assert.match(app.log(), /refused this message/);
  app.run('show(null)'); app.open('A new idea'); assert.ok(await until(() => /refused this message/.test(app.log()))); assert.match(app.log(), /A new idea/); assert.match(app.log(), /Try again/); app.close();
});

const ASK = "{ key: 'k1', title: 'Allow changes?', text: 'Allow the model to edit files in this folder: Garden?', folder: '', yes: 0, no: 1, choices: ['Allow', 'No, tell the agent to do something else'] }";
const buttonsOf = app => app.$('log').querySelectorAll('.question')[0]?.querySelectorAll('button').map(b => b.textContent) ?? [];
test('a question has no answer buttons while this phone may not answer, and says what to do', async () => {
  let off = true; const pc = () => ({ name: 'PC', ...(off ? { answers: false, awayOff: true } : { answers: true }) });
  const c = computer({ '/api/status': async () => ({ version: 'x', ui: 'u', canSend: true, bionic: 'ready', context: 1000, model: { state: 'loaded', canAnswer: true, name: 'Test', key: 'm' }, pc: pc() }) }), app = start(c.pc);
  await until(() => app.list().length === 2); app.open('Garden plan'); await until(() => /First answer/.test(app.log())); app.run(`drawAsk(${ASK})`);
  assert.deepEqual(buttonsOf(app), ['Stop this task instead']);
  for (const words of [/Approvals from away are off/, /still waiting/, /Allow command approvals away from home/]) assert.match(app.log(), words);
  off = false; await app.run('tick()'); assert.deepEqual(buttonsOf(app), ["Don't allow", 'Allow', 'Stop this task instead']); // turned on meanwhile
  off = true; await app.run('tick()'); assert.deepEqual(buttonsOf(app), ['Stop this task instead']); app.close();
});

test('a refused answer takes the buttons away and keeps the reason, and other problems have their own words', async () => {
  let error = 'unsure', off = false; const c = computer({ '/api/answer': async () => { if (error === 'answersoff') off = true; return { status: error === 'answersoff' ? 403 : 409, error }; }, '/api/status': async () => ({ version: 'x', ui: 'u', canSend: true, bionic: 'ready', context: 1000, model: { state: 'loaded', canAnswer: true, name: 'Test', key: 'm' }, pc: { name: 'PC', answers: !off, ...(off ? { awayOff: true } : {}) } }) }), app = start(c.pc);
  await until(() => app.list().length === 2); app.open('Garden plan'); await until(() => /First answer/.test(app.log())); app.run(`drawAsk(${ASK})`); await wait(720);
  const allow = () => app.$('log').querySelectorAll('button').find(b => b.textContent === 'Allow');
  allow().click(); assert.ok(await until(() => /Bionic still shows the question/.test(app.log()))); assert.ok(!allow().disabled); assert.doesNotMatch(app.log(), /Answer sent/);
  error = 'nosubmit'; allow().click(); assert.ok(await until(() => /nothing was allowed or refused/.test(app.log())));
  error = 'answersoff'; allow().click(); assert.ok(await until(() => /Approvals from away are off/.test(app.log())));
  assert.deepEqual(buttonsOf(app), ['Stop this task instead']); await app.run('tick()'); assert.match(app.log(), /still waiting/); app.close();
});

test('choices that are not clearly yes or no keep their own words', async () => {
  const c = computer(), app = start(c.pc); await until(() => app.list().length === 2); app.open('Garden plan'); await until(() => /First answer/.test(app.log()));
  app.run("drawAsk({ key: 'k2', title: 'Which one?', text: 'Which folder?', folder: '', yes: -1, no: -1, choices: ['Garden', 'Recipes'] })");
  assert.deepEqual(buttonsOf(app), ['Garden', 'Recipes', 'Stop this task instead']); app.close();
});

test('a relay that cannot pass you on is explained, and the phones that still have to move are named', async () => {
  let mode = 'ok'; const c = computer({ '/api/phones': () => [{ id: 'a', name: 'Pixel', seen: 1, here: true, moves: true }, { id: 'b', name: 'Tablet', seen: 1, moves: true }, { id: 'c', name: 'Old one', seen: 1 }] }), app = start(async (...x) => mode === 'ok' ? c.pc(...x) : { status: 502, error: mode }); await until(() => app.list().length === 2);
  app.run('phonesSheet()'); await until(() => /Tablet/.test(app.$('sheet').textContent)); const rows = app.$('sheet').querySelectorAll('button').map(b => b.textContent); assert.match(rows[0], /moves to the new relay/); assert.match(rows[1], /Still uses the old relay/); assert.doesNotMatch(rows[2], /relay/);
  mode = 'turnedaway'; for (let i = 0; i < 3; i++) await app.run('tick(true)'); assert.match(app.$('pc').textContent + app.$('rows').textContent, /The relay answers, but it can't pass you on/);
  mode = 'relay'; await app.run('tick(true)'); assert.doesNotMatch(app.$('pc').textContent, /can't pass you on/); mode = 'ok'; await app.run('tick(true)'); assert.equal(app.run('online'), true); app.close();
});

test('the screens never call something that the 4.8 app does not have without asking first', () => {
  for (const f of ['app.js', 'more.js', 'net.js', 'extras.js', 'talk.js', 'speed.js', 'text.js']) for (const line of fs.readFileSync(new URL('./ui/' + f, import.meta.url), 'utf8').split('\n')) {
    for (const [, name] of line.matchAll(/phone\.(keepFile|keptFile|pairAgain)\(/g)) assert.match(line, new RegExp(`phone\\??\\.${name}\\b(?!\\()`), f + ': ' + line.trim().slice(0, 80));
    if (/phone\.askChat\(/.test(line)) assert.match(line, /heldFor\(|if \(held\)/);
  }
  const app = start(computer().pc); assert.equal(app.run('heldFor({ id: "n-1", waits: true, pc: { id: "other" } })'), false); app.close();
});

test('a new chat waits for the computer it was written for, and goes to another only when you say so', async () => {
  const own = {}, pcs = now => [{ id: 'work', name: 'Work PC', current: now === 'work' }, { id: 'home', name: 'Home PC', current: now === 'home' }], away = start(async () => undefined, {}, { own, pcs: pcs('work') });
  away.run("{ const c = newPhoneChat('Tidy the build folder'); c.items.push({ who: 'you', text: 'Tidy the build folder', at: Date.now() }); waitHere(c); c.home = { project: 'p1', id: 'c1', pc: 'work' }; keepPhone(); }"); away.close();
  const home = computer(), app = start(home.pc, {}, { own, pcs: pcs('home') }); await until(() => app.list().length === 3); await app.run('backOnline()'); await wait(40);
  assert.equal(home.said.size, 0); assert.match(app.$('rows').textContent, /Waiting for Work PC/);
  app.open('Tidy the build folder'); assert.ok(await until(() => /This waits for Work PC/.test(app.log())));
  app.run("setText('And the test folder'); goBtn.onclick()"); await wait(60); assert.equal(home.said.size, 0); assert.match(app.log(), /Send it to Home PC first/); // writing in it doesn't move it either
  app.$('log').querySelectorAll('button').find(b => b.textContent === 'Send to Home PC').click();
  assert.ok(await until(() => home.times('Tidy the build folder') === 1)); app.close();
});

test('a chat that waits for another computer is only moved or deleted by the app itself', async () => {
  const at = Date.now(), chat = { id: 'p-1', title: 'For work', items: [{ who: 'you', text: 'For work', at }], updated: at, waits: true, since: at, pc: { id: 'work', name: 'Work PC' } }, pcs = [{ id: 'work', name: 'Work PC', current: false }, { id: 'home', name: 'Home PC', current: true }];
  const own = { chats: JSON.stringify([chat]) }, asked = [], c = computer(), app = start(c.pc, {}, { own, pcs, more: { askChat: (...x) => { asked.push(x); } } }); await until(() => app.list().length === 3);
  app.open('For work'); assert.ok(await until(() => /This waits for Work PC/.test(app.log()))); app.$('log').querySelectorAll('button').find(b => b.textContent === 'Send to Home PC').click(); await wait(40);
  assert.deepEqual(asked, [['p-1', false]]); assert.equal(c.said.size, 0); assert.equal(JSON.parse(own.chats)[0].pc.id, 'work'); // nothing happens before the app's own question is answered
  app.run("phoneChatSheet({ id: 'p-1', title: 'For work' })"); const words = () => app.$('sheet').querySelectorAll('button').map(b => b.textContent); assert.ok(!words().includes('Rename'));
  app.$('sheet').querySelectorAll('button').find(b => b.textContent.includes('Delete')).click(); app.fire('popstate'); assert.ok(await until(() => asked.length === 2)); assert.deepEqual(asked[1], ['p-1', true]); assert.equal(app.run("phoneChats.length"), 1);
  app.run("fromPhone('chat', { id: 'p-1', drop: false })"); assert.ok(await until(() => c.times('For work') === 1)); app.close();
  const two = start(computer().pc, {}, { own: { chats: JSON.stringify([chat]) }, pcs, more: { askChat() {} } }); await until(() => two.list().length === 3); two.run("fromPhone('chat', { id: 'p-1', drop: true })"); assert.equal(two.run('phoneChats.length'), 0); two.close();
});

test('the computer it was written for gets it by itself', async () => {
  const own = {}, pcs = [{ id: 'work', name: 'Work PC', current: true }], c = computer(), app = start(c.pc, {}, { own, pcs });
  await until(() => app.list().length === 2); app.run("{ const c = newPhoneChat('Hello there'); c.items.push({ who: 'you', text: 'Hello there', at: Date.now() }); waitHere(c); keepPhone(); }");
  await app.run('backOnline()'); assert.equal(c.times('Hello there'), 1); app.close();
});

test('what waited for more than a day asks before it goes out', async () => {
  const old = Date.now() - 2 * 864e5, own = { chats: JSON.stringify([{ id: 'p-old', title: 'Old idea', items: [{ who: 'you', text: 'Old idea', at: old }], updated: old, waits: true, since: old, pc: { id: 'work', name: 'Work PC' } }]) };
  const c = computer(), app = start(c.pc, { later: JSON.stringify([{ key: 'key-old-9', chat: { id: 'c1', project: 'p1', title: 'Garden plan' }, text: 'Two days ago', at: old }]) }, { own, pcs: [{ id: 'work', name: 'Work PC', current: true }] });
  await until(() => app.list().length === 3); await app.run('backOnline()'); await wait(40); assert.equal(c.said.size, 0); assert.match(app.$('rows').textContent, /Needs you/);
  app.open('Garden plan'); assert.match(app.log(), /Two days ago/); assert.match(app.log(), /more than a day/);
  app.$('log').querySelectorAll('button').find(b => b.textContent === 'Send now').click(); assert.ok(await until(() => c.times('Two days ago') === 1));
  app.run('show(null)'); app.open('Old idea'); assert.ok(await until(() => /more than a day/.test(app.log())));
  app.$('log').querySelectorAll('button').find(b => b.textContent === 'Send now').click(); assert.ok(await until(() => c.times('Old idea') === 1)); app.close();
});

test('a chat that hangs does not hold up the next one', async () => {
  const c = computer({ '/api/chat': at => at.searchParams.get('id') === 'c1' ? new Promise(() => {}) : undefined }), app = start(c.pc);
  await until(() => app.list().length === 2); app.open('Garden plan'); await wait(20); app.run('show(null)'); app.open('Bike lights');
  assert.ok(await until(() => /Which lights/.test(app.log()), 3000)); app.close();
});

test('without a connection a chat that is not on the phone says so, and opens by itself later', async () => {
  let there = true; const c = computer(), app = start((...a) => there ? c.pc(...a) : Promise.resolve(undefined));
  await until(() => app.list().length === 2); there = false; app.open('Garden plan');
  assert.ok(await until(() => /can't be reached/.test(app.log()), 9000)); there = true; app.fire('online');
  assert.ok(await until(() => /First answer/.test(app.log()), 9000)); app.close();
});

test('a slow answer is fine as long as something arrives, and a silent one is given up', async () => {
  const listeners = {}, ctx = vm.createContext({ performance, TextDecoder, AbortController, navigator: { onLine: true }, setTimeout, clearTimeout, crypto: globalThis.crypto, document: { getElementById: () => ({ hidden: true }) }, addEventListener: (k, f) => { (listeners[k] ??= new Set()).add(f); }, removeEventListener: (k, f) => listeners[k]?.delete(f), URL, fetch: null });
  vm.runInContext(fs.readFileSync(path.join(ui, 'net.js'), 'utf8'), ctx);
  const pieces = ms => async (_, o) => { let i = 0; return { ok: true, status: 200, headers: { get: () => 'application/json' }, body: { getReader: () => ({ read: () => new Promise((ok, no) => { o.signal.addEventListener('abort', () => no(new Error('aborted'))); setTimeout(() => ok(i < 6 ? { done: false, value: new TextEncoder().encode('{"a":1}'[i++] + (i === 6 ? '}' : '')) } : { done: true }), ms); }) }) } }; };
  ctx.fetch = pieces(30); assert.equal((await vm.runInContext("get('/x', { quiet: true, most: 120 })", ctx)).a, 1); // 210 ms in all, but never 120 ms of silence
  ctx.fetch = pieces(400); await assert.rejects(vm.runInContext("get('/x', { quiet: true, most: 120 })", ctx));
  ctx.fetch = (_, o) => new Promise((ok, no) => o.signal.addEventListener('abort', () => no(new Error('aborted'))));
  const going = vm.runInContext("get('/x', { most: 60000, tries: 1 })", ctx); await wait(10); for (const f of listeners.lost) f(); await assert.rejects(going); // the app noticed that the PC is gone
  assert.equal([...Object.values(listeners)].reduce((n, s) => n + s.size, 0), 0);
});

test('a file goes on from what already arrived', async () => {
  const got = []; let have = 40000, broken = 1;
  const ctx = vm.createContext({ performance, TextDecoder, AbortController, navigator: { onLine: true }, setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 20000) / 50), clearTimeout, crypto: globalThis.crypto, document: { getElementById: () => ({}) }, addEventListener() {}, removeEventListener() {}, URL, fetch: async (u, o) => {
    if (o.method !== 'POST') return { ok: true, status: 200, json: async () => ({ got: have }) };
    if (broken-- > 0) return { ok: false, status: 502, json: async () => ({ error: 'relay' }) }; // the way to the PC broke for a moment
    const at = +new URL(u, 'https://x').searchParams.get('at'); got.push(at); assert.equal(at, have); have += o.body.byteLength; return { ok: true, status: 200, json: async () => ({ got: have }) };
  } });
  vm.runInContext(fs.readFileSync(path.join(ui, 'net.js'), 'utf8'), ctx);
  await ctx.upload({ id: 'u-1', begun: true, blob: new Blob([Buffer.alloc(200000)]) }, () => {});
  assert.equal(got[0], 40000); assert.equal(have, 200000);
});

test('a conversation notices that the PC is gone, instead of thinking forever', async () => {
  const fake = () => new Node('div'), ctx = vm.createContext({ console, performance, TextDecoder, AbortController, URL, Set, setTimeout: (f, ms) => setTimeout(f, ms / 100), clearTimeout, document: { createElement: t => new Node(t) }, fetch: (_, o) => new Promise((ok, no) => o.signal.addEventListener('abort', () => no(new Error('aborted')))), get: async () => { throw new Error('no connection'); } });
  ctx.$ = fake; vm.runInContext(fs.readFileSync(path.join(ui, 'talk.js'), 'utf8'), ctx);
  await assert.rejects(ctx.pcAnswers([{ who: 'you', text: 'Hi' }], true, () => {}, new AbortController().signal), /nolink/);
  const stop = new AbortController(); ctx.get = async () => ({}); // the PC is there and the model just takes long: keep waiting, until you interrupt it
  let ended = false; const going = ctx.pcAnswers([{ who: 'you', text: 'Hi' }], true, () => {}, stop.signal).then(() => { ended = true; }); await wait(400); assert.equal(ended, false); stop.abort(); await going;
});
