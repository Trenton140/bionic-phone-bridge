'use strict';
// Talking to the PC, also over a slow or broken connection.
// Loading signs only appear when something takes longer than WAIT, so nothing flickers on a fast connection.
const WAIT = 400, STAY = 450, LONG = 6000; // LONG: when it is time to say that the connection is slow
const net = { ms: 0, slow: false, misses: 0, turnedAway: false }; // turnedAway: the relay is there, but doesn't let this phone through to the PC
/** How long the PC may stay silent before a request counts as lost. A slow connection gets more time, a fast one notices a break sooner. Before the first answer nothing is known yet, and after a miss it gets longer, so a very slow line isn't cut off over and over. */
const patience = (least, most) => Math.min(most, Math.max(net.ms ? least : 10000, 3000 + net.ms * 5) * (1 + Math.min(net.misses, 4) / 2));
/** Nothing got through lately: one short try is enough, so nobody stares at a spinner. */
const isDown = () => net.misses > 1 || navigator.onLine === false;
const newKey = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const rest = ms => new Promise(r => setTimeout(r, ms));
function felt(ms) { net.ms = net.ms ? net.ms * .7 + ms * .3 : ms; net.slow = net.ms > (net.slow ? 700 : 1100); } // two limits, so it doesn't jump back and forth

// ---- the thin line at the top, for anything you asked for yourself ----
let waits = 0, lineTimer = 0, lineSince = 0;
const lineNode = document.getElementById('line'), toastNode = document.getElementById('toast');
/** An open sheet covers the whole page, so the line and the short messages move into it. Without this they would be hidden behind it. */
function onTop() { const host = [...document.querySelectorAll?.('dialog[open]') ?? []].at(-1) ?? document.body; for (const n of [lineNode, toastNode]) if (n && host && n.parentNode !== host) host.append(n); }
function lineOn() { if (waits++) return; clearTimeout(lineTimer); if (!lineSince) lineTimer = setTimeout(() => { lineSince = Date.now(); onTop(); lineNode.hidden = false; }, WAIT); }
function lineOff() { if (--waits) return; clearTimeout(lineTimer); if (lineSince) lineTimer = setTimeout(() => { lineSince = 0; lineNode.hidden = true; }, Math.max(0, STAY - (Date.now() - lineSince))); }
async function shown(promise) { lineOn(); try { return await promise; } finally { lineOff(); } }
/** Shows a spinner in one place, but only if the work is still going after a moment. When it takes long, it says why. */
function slowly(node, words = 'Loading') {
  const say = w => () => { if (node.isConnected) node.replaceChildren(spinner(w)); }, a = setTimeout(say(words), WAIT), b = setTimeout(say('Still loading. The connection is slow.'), LONG);
  return () => { clearTimeout(a); clearTimeout(b); };
}
const spinner = words => { const p = el('p', 'loading'); p.setAttribute('role', 'status'); p.append(el('i', 'spin'), el('span', 'num', words)); return p; };
/** Keeps a button from being pressed twice. The spinner in it only comes when it takes a while. */
async function pressing(b, work) { b.disabled = true; const t = setTimeout(() => b.classList.add('busy'), WAIT); try { return await work(); } finally { clearTimeout(t); b.classList.remove('busy'); b.disabled = false; } }

const proxyKey = () => { try { return window.Phone?.proxyKey?.() || ''; } catch { return ''; } };
const proxyUrl = url => { const k = proxyKey(); return !k || !url.startsWith('/api/') ? url : url + (url.includes('?') ? '&' : '?') + '_bp=' + encodeURIComponent(k); };
const proxyHeaders = h => { const k = proxyKey(); return k ? { ...h, 'x-bionic-proxy': k } : h; };
/** One request. "most" is how long it may be silent, not how long it may take: a big answer on a slow line is fine as long as something arrives. */
async function ask(url, options = {}, most = 20000, signal) {
  const from = performance.now(), headers = proxyHeaders(options.headers), stop = new AbortController(), quit = () => stop.abort();
  let t = setTimeout(quit, most);
  const alive = () => { clearTimeout(t); t = setTimeout(quit, most); }, done = () => { clearTimeout(t); signal?.removeEventListener('abort', quit); };
  if (signal?.aborted) quit(); else signal?.addEventListener('abort', quit);
  try {
    const r = await fetch(url, { ...options, ...(headers ? { headers } : {}), signal: stop.signal });
    if (r.status === 401) throw new Error('unpaired');
    if (r.ok) { net.misses = 0; net.turnedAway = false; }
    const took = performance.now() - from;
    alive();
    const json = async () => { // read piece by piece, so a stalled answer is noticed
      if (!r.body?.getReader) return r.json();
      const read = r.body.getReader(), d = new TextDecoder(); let all = '';
      for (;;) { const { done: end, value } = await read.read(); if (end) break; alive(); all += d.decode(value, { stream: true }); }
      return JSON.parse(all + d.decode());
    };
    return { r, took, json: () => json().finally(done), done };
  } catch (e) { done(); throw e; }
}
/** Reads something. "quiet" is for what the app does by itself: it never shows a loading sign. "signal" ends it, for example when you go to another chat. */
async function get(url, { quiet = false, most, tries = quiet ? 1 : 3, signal } = {}) {
  const go = async () => {
    const cut = new AbortController(), quit = () => cut.abort(); // the app noticed that the PC can't be reached: say so now, instead of waiting for this request to give up too
    if (!quiet) addEventListener('lost', quit); signal?.addEventListener('abort', quit); if (signal?.aborted) quit();
    try { return await load(cut.signal); } finally { removeEventListener('lost', quit); signal?.removeEventListener('abort', quit); }
  };
  const load = async signal => {
    for (let n = 1; ; n++) try {
      const { r, took, json, done } = await ask(url, { cache: 'no-store' }, isDown() && !quiet ? 6000 : most ?? patience(quiet ? 6000 : 8000, 20000), signal);
      if (!r.ok) { if (r.status === 502) net.turnedAway = (await json().catch(() => null))?.error === 'turnedaway'; done(); throw new Error('http ' + r.status); }
      if (quiet) felt(took);
      return await json();
    } catch (e) { if (n >= tries || signal?.aborted || isDown() || /^(http|unpaired)/.test(e.message)) throw e; await rest(700 * n * (.8 + Math.random() * .4)); }
  };
  return quiet ? go() : shown(go());
}
/** Asks the PC to do something. With a key the PC does it only once, so it is safe to ask again when no answer came. "again" is for things that may be done twice, such as setting a switch.
 * "most" is how long the PC may stay silent before it is asked again, "within" how long to keep trying. */
async function post(url, body, { quiet = false, again = !!body.key, onWait, signal, within = 180000, most = 60000 } = {}) {
  const go = async () => {
    const until = Date.now() + (again ? within : 0);
    for (let n = 0; ; n++) {
      const cut = new AbortController(), from = Date.now(), quit = () => cut.abort(), back = () => { if (Date.now() - from > 3000) { n = -1; quit(); } }; // back: the PC can be reached again, so what still waits on the old connection starts over
      signal?.addEventListener('abort', quit, { once: true }); if (again) addEventListener('reached', back);
      try {
        const { r, json, done } = await ask(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, most, cut.signal);
        if (!r.ok && !(r.headers.get('content-type') || '').includes('json')) { done(); throw new Error('http ' + r.status); }
        const data = await json();
        if (!r.ok && !data?.error || r.status === 502) throw new Error('http ' + r.status); // 502: the way to the PC broke, so this isn't its answer
        return data;
      } catch (e) {
        if (e.message === 'unpaired') return { error: 'unpaired' };
        if (signal?.aborted) return { error: 'stopped' };
        if (Date.now() > until) return { error: again ? 'nolink' : 'unsure' };
        if (n < 0) continue;
        onWait?.();
      } finally { signal?.removeEventListener('abort', quit); removeEventListener('reached', back); }
      let wake; const wakes = ['online', 'reached'];
      try { await Promise.race([rest(Math.min(8000, 1000 * 2 ** n) * (.8 + Math.random() * .4)), new Promise(ok => { wake = ok; for (const w of wakes) addEventListener(w, wake, { once: true }); signal?.addEventListener('abort', wake, { once: true }); })]); }
      finally { for (const w of wakes) removeEventListener(w, wake); signal?.removeEventListener('abort', wake); }
      if (signal?.aborted) return { error: 'stopped' };
    }
  };
  return quiet ? go() : shown(go());
}
/** Sends one file in pieces. After a break it goes on from what already arrived. tell(share) is called as it goes, and stop() can end it. */
async function upload(f, tell, stop = () => false) {
  let at = 0, size = net.slow ? 32768 : 131072, fails = 0;
  if (f.begun) try { at = (await (await ask(`/api/upload?id=${f.id}`, {}, 15000)).json()).got ?? 0; tell(at / f.blob.size); } catch { /* then from the start: the PC says what it already has */ }
  while (at < f.blob.size) {
    if (stop()) throw new Error('stopped');
    const from = performance.now();
    try {
      const { r, json, done } = await ask(`/api/upload?id=${f.id}&at=${at}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await f.blob.slice(at, at + size).arrayBuffer() }, 45000);
      if (!r.ok) { done(); throw new Error(r.status === 413 ? 'big' : r.status === 502 ? 'route' : 'refused'); }
      at = (await json()).got; fails = 0; tell(at / f.blob.size);
      const ms = performance.now() - from; // pieces grow and shrink with the connection
      size = Math.min(917504, Math.max(16384, ms < 700 ? size * 2 : ms > 3000 ? size / 2 : size)) | 0;
    } catch (e) {
      if (/^(big|unpaired|refused)$/.test(e.message) || ++fails > 25) throw e;
      size = Math.max(16384, size / 2) | 0; tell(at / f.blob.size, true); await rest(Math.min(8000, 700 * fails));
      try { at = (await (await ask(`/api/upload?id=${f.id}`, {}, 15000)).json()).got ?? at; } catch { /* still no connection */ }
    }
  }
}
