'use strict';
// Talking to the PC, also over a slow or broken connection.
// Loading signs only appear when something takes longer than WAIT, so nothing flickers on a fast connection.
const WAIT = 400, STAY = 450;
const net = { ms: 0, slow: false, misses: 0 };
const newKey = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const rest = ms => new Promise(r => setTimeout(r, ms));
function felt(ms) { net.ms = net.ms ? net.ms * .7 + ms * .3 : ms; net.slow = net.ms > (net.slow ? 700 : 1100); } // two limits, so it doesn't jump back and forth

// ---- the thin line at the top, for anything you asked for yourself ----
let waits = 0, lineTimer = 0, lineSince = 0;
function lineOn() { if (waits++) return; clearTimeout(lineTimer); if (!lineSince) lineTimer = setTimeout(() => { lineSince = Date.now(); document.getElementById('line').hidden = false; }, WAIT); }
function lineOff() { if (--waits) return; clearTimeout(lineTimer); if (lineSince) lineTimer = setTimeout(() => { lineSince = 0; document.getElementById('line').hidden = true; }, Math.max(0, STAY - (Date.now() - lineSince))); }
async function shown(promise) { lineOn(); try { return await promise; } finally { lineOff(); } }
/** Shows a spinner in one place, but only if the work is still going after a moment. */
function slowly(node, words = 'Loading') { const t = setTimeout(() => { if (node.isConnected) node.replaceChildren(spinner(words)); }, WAIT); return () => clearTimeout(t); }
const spinner = words => { const p = el('p', 'loading'); p.setAttribute('role', 'status'); p.append(el('i', 'spin'), el('span', 'num', words)); return p; };
/** Keeps a button from being pressed twice. The spinner in it only comes when it takes a while. */
async function pressing(b, work) { b.disabled = true; const t = setTimeout(() => b.classList.add('busy'), WAIT); try { return await work(); } finally { clearTimeout(t); b.classList.remove('busy'); b.disabled = false; } }

const proxyKey = () => { try { return window.Phone?.proxyKey?.() || ''; } catch { return ''; } };
const proxyUrl = url => { const k = proxyKey(); return !k || !url.startsWith('/api/') ? url : url + (url.includes('?') ? '&' : '?') + '_bp=' + encodeURIComponent(k); };
const proxyHeaders = h => { const k = proxyKey(); return k ? { ...h, 'x-bionic-proxy': k } : h; };
async function ask(url, options = {}, most = 20000) {
  const from = performance.now(), headers = proxyHeaders(options.headers);
  const r = await fetch(url, { ...options, ...(headers ? { headers } : {}), signal: AbortSignal.timeout(most) });
  if (r.status === 401) throw new Error('unpaired');
  if (r.ok) net.misses = 0;
  return { r, took: performance.now() - from };
}
/** Reads something. "quiet" is for what the app does by itself: it never shows a loading sign. */
async function get(url, { quiet = false, most = 20000, tries = quiet ? 1 : 3 } = {}) {
  const go = async () => {
    for (let n = 1; ; n++) try {
      const { r, took } = await ask(url, { cache: 'no-store' }, most);
      if (!r.ok) throw new Error('http ' + r.status);
      if (quiet) felt(took);
      return await r.json();
    } catch (e) { if (n >= tries || /^(http|unpaired)/.test(e.message)) throw e; await rest(700 * n); }
  };
  return quiet ? go() : shown(go());
}
/** Asks the PC to do something. With a key the PC does it only once, so it is safe to ask again when no answer came. */
async function post(url, body, { quiet = false, again = !!body.key, onWait } = {}) {
  const go = async () => {
    const until = Date.now() + (again ? 180000 : 0);
    for (let n = 0; ; n++) try {
      const { r } = await ask(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, 60000);
      if (!r.ok && !(r.headers.get('content-type') || '').includes('json')) throw new Error('http ' + r.status);
      const data = await r.json();
      if (!r.ok && !data?.error) throw new Error('http ' + r.status);
      return data;
    } catch (e) {
      if (e.message === 'unpaired') return { error: 'unpaired' };
      if (Date.now() > until) return { error: again ? 'nolink' : 'unsure' };
      onWait?.();
      let onLine;
      try { await Promise.race([rest(Math.min(8000, 1000 * 2 ** n)), new Promise(ok => { onLine = ok; addEventListener('online', onLine, { once: true }); })]); }
      finally { if (onLine) removeEventListener('online', onLine); }
    }
  };
  return quiet ? go() : shown(go());
}
/** Sends one file in pieces. After a break it goes on from what already arrived. tell(share) is called as it goes, and stop() can end it. */
async function upload(f, tell, stop = () => false) {
  let at = 0, size = 131072, fails = 0;
  while (at < f.blob.size) {
    if (stop()) throw new Error('stopped');
    const from = performance.now();
    try {
      const { r } = await ask(`/api/upload?id=${f.id}&at=${at}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await f.blob.slice(at, at + size).arrayBuffer() }, 45000);
      if (!r.ok) throw new Error(r.status === 413 ? 'big' : 'refused');
      at = (await r.json()).got; fails = 0; tell(at / f.blob.size);
      const ms = performance.now() - from; // pieces grow and shrink with the connection
      size = Math.min(917504, Math.max(16384, ms < 700 ? size * 2 : ms > 3000 ? size / 2 : size)) | 0;
    } catch (e) {
      if (/^(big|unpaired|refused)$/.test(e.message) || ++fails > 25) throw e;
      size = Math.max(16384, size / 2) | 0; tell(at / f.blob.size, true); await rest(Math.min(8000, 700 * fails));
      try { at = (await (await ask(`/api/upload?id=${f.id}`, {}, 15000)).r.json()).got ?? at; } catch { /* still no connection */ }
    }
  }
}
