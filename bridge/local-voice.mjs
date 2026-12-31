// Natural voices that are made on this computer: Phonon 31M by Gradium (Apache 2.0). It runs on the processor and needs no graphics memory.
// Nothing is downloaded until someone asks for it. Every file has a fixed version and is checked before it is used.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { dataDir } from './paths.mjs';

const dir = path.join(dataDir, 'voice');
const MODEL = 'https://huggingface.co/gradium/phonon-31m-en/resolve/a924866d9e6e2ad91fc3c797d3ef28587f021026/';
const SPEAKERS = 'https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/';
const speaker = (name, id, hash) => [`${name}.safetensors`, `${SPEAKERS}${id}.safetensors`, 256136, hash];
const FILES = [
  ['config.json', MODEL + 'config.json', 4634, 'b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85'],
  ['tokenizer.json', MODEL + 'tokenizer.json', 277967, '691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936'],
  speaker('Everly', 'vjFyp2BcCyTlUmYb', '958ea94da14f46dd48c7f64adac11ed2ad2aa45f7ccd165dfebab5272664402e'),
  speaker('Harper', '4SZHfMpw-p46Ywgs', '6b3da6e2d796a20c51af892c482bd6509fb88267a221aff83c870843dee2a123'),
  speaker('Marlowe', 'Bla6SbVMczYnOhfK', 'f739e8c4c76ee7f92e7c94a82002748c8cd22e99582ac49f7b9b94cd63786e18'),
  speaker('Easton', 'LMDIYE0Oa377Qh6Z', '45c582673cb20edb04ddcca2b5a8865ddfb0a82599efadb269021e87d20fbdd4'),
  speaker('Trevor', '0zLApsZfVLLNaEGl', 'dc1341c8937af5534e6bbcc5c0fc5e7c10312229b59061228074f93683fe2261'),
  speaker('Miles', 'd9XCyhjo4JhkHF1d', 'eab20e4f159b48cfbc01b1885804e24f681f80e7a64f909182763a4e3361bee8'),
  speaker('Maeve', '6PWnV0Nq4wu7RVBT', '56494ee67d533ad227ff0dfd0b1c13ff5aa91f1ad6e596e66c2986ba3005e844'),
  speaker('Hugh', 'YyKcxPG7iIgS3jsK', '3169d74b47a54d1eb15e4c243f56393abe9fe90c7e1c308ecf96ee67618b152a'),
  ['model.q8.gguf', MODEL + 'model.q8.gguf', 64512352, 'a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae'],
];
const SIZE = FILES.reduce((n, f) => n + f[2], 0);
const NAMES = FILES.filter(f => f[0].endsWith('.safetensors')).map(f => f[0].slice(0, -12));
const fail = code => Object.assign(new Error(code), { code });
/** In the app and in requests, these voices are called "pc:Everly" and so on. */
export const isLocal = v => typeof v === 'string' && v.startsWith('pc:') && NAMES.includes(v.slice(3));

// ---- getting it, and removing it ----
let getting = null, problem = '', here = null; // getting: { got, stop }
const whole = () => here ??= FILES.every(([name, , size]) => { try { return fs.statSync(path.join(dir, name)).size === size; } catch { return false; } });
export const localVoice = () => ({ state: getting ? 'getting' : whole() ? 'ready' : 'none', voices: NAMES, mb: Math.round(SIZE / 1e6), ...(getting ? { percent: Math.floor(getting.got / SIZE * 100) } : problem ? { problem } : {}) });
export function getVoice() {
  if (getting || whole()) return;
  const mine = getting = { got: 0, stop: new AbortController() }; problem = '';
  (async () => {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, url, size, hash] of FILES) {
      if (mine.stop.signal.aborted) return;
      const to = path.join(dir, name), part = to + '.part';
      if (fs.existsSync(to) && fs.statSync(to).size === size) { mine.got += size; continue; }
      const quiet = new AbortController(); let timer; const heard = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), 45000); }; heard();
      const sum = crypto.createHash('sha256'), f = fs.openSync(part, 'w'); let n = 0;
      try {
        const r = await fetch(url, { signal: AbortSignal.any([mine.stop.signal, quiet.signal]) });
        if (!r.ok) throw new Error(`${name}: ${r.status}`);
        for await (const b of r.body) { heard(); n += b.length; if (n > size) break; sum.update(b); fs.writeSync(f, b); mine.got += b.length; }
      } finally { clearTimeout(timer); fs.closeSync(f); }
      if (n !== size || sum.digest('hex') !== hash) { fs.rmSync(part, { force: true }); throw new Error(`${name} is not the file it should be`); }
      fs.renameSync(part, to);
    }
    console.log(`${new Date().toLocaleTimeString()}  The voices for this PC are ready`);
  })().catch(e => { if (mine.stop.signal.aborted) return; problem = e.code === 'ENOSPC' ? 'full' : 'failed'; console.error('The voices could not be downloaded:', e.cause?.code ?? e.message); })
    .finally(() => { if (getting === mine) getting = null; here = null; });
}
export async function dropVoice() {
  const was = getting; was?.stop.abort(); getting = null; problem = '';
  await sleepNow();
  for (let i = 0; ; i++) try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch (e) { if (i > 20) throw e; await new Promise(ok => setTimeout(ok, 100)); }
  here = null;
}

// ---- speaking ----
let worker = null, up = null, idle = null, count = 0;
const jobs = new Map(); // id -> { put, over }
function wake() {
  if (up) return up;
  const w = worker = new Worker(new URL('./voice-worker.mjs', import.meta.url), { workerData: dir });
  const gone = why => { here = null; if (worker === w) { worker = up = null; } for (const [id, j] of jobs) if (j.on === w) { jobs.delete(id); j.over(fail('novoice')); } if (why) console.error('Voice on this PC:', why); };
  return up = new Promise((ok, no) => {
    w.on('message', m => {
      if (m.ready) return ok(w);
      const j = jobs.get(m.id); if (!j) return;
      if (m.sound) return j.put(Buffer.from(m.sound.buffer, m.sound.byteOffset, m.sound.byteLength));
      jobs.delete(m.id); if (m.error) console.error('Voice on this PC:', m.error); j.over(m.error ? fail('novoice') : null);
    });
    w.on('error', e => { gone(e.message); no(fail('novoice')); }); w.on('exit', () => { gone(''); no(fail('novoice')); });
  });
}
const sleepNow = async () => { clearTimeout(idle); const w = worker; worker = up = null; await w?.terminate(); };
/** Loading takes a moment, so a conversation does it before the first answer. */
export function warmVoice() { if (whole()) { wake().catch(() => {}); rest(); } }
function rest() { clearTimeout(idle); idle = setTimeout(() => { if (jobs.size) rest(); else sleepNow(); }, 5 * 60000); idle.unref?.(); } // gives the memory back

const EN = new Set('the and is are was were you that this it of to in for with on not have has be can will what how your my they there from or if but do does just about would could which an at as we i'.split(' '));
const OTHER = new Set('le la les des est une un et que qui pour dans sur pas vous nous avec je il elle der die das und ist nicht ein eine ich sie mit auf zu den von für el los las una es por con para como pero está não uma com você são il di che è per sono non het een van dat niet en zijn ik je och att det som inte jag är og ikke på'.split(' '));
/** This voice only speaks English. Something else is better read by the phone. */
export function english(text) {
  const letters = text.match(/\p{L}/gu)?.length ?? 0, latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (letters && latin < letters * .8) return false;
  let en = 0, other = 0; for (const w of text.toLowerCase().match(/[\p{L}']+/gu) ?? []) { if (EN.has(w)) en++; if (OTHER.has(w)) other++; }
  return !(other >= 2 && other > en);
}
const HUSH = Buffer.alloc(960); // 20 ms of silence
/** Gives sound as it is made: 16-bit samples, 24,000 a second, one channel. The first text that comes is read first. */
export async function* localSpeech(text, voice, signal) {
  if (!whole()) throw fail('novoice');
  if (!english(text)) throw fail('lang');
  const say = text.replace(/[\p{Extended_Pictographic}\u200d\ufe0f\u{1f3fb}-\u{1f3ff}]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(say)) { yield HUSH; return; }
  const w = await wake(); rest();
  const id = ++count, ready = []; let done = false, sent = false, error = null, call = () => {};
  jobs.set(id, { on: w, put: b => { ready.push(b); call(); }, over: e => { done = true; error = e; call(); } });
  const drop = () => {
    if (!done && sent) w.postMessage({ drop: id });
    if (!sent) jobs.delete(id);
    done = true;
    call();
  };
  signal?.addEventListener('abort', drop, { once: true }); if (signal?.aborted) drop();
  try {
    if (!done) { sent = true; w.postMessage({ id, text: say, voice: voice.slice(3) }); }
    for (;;) {
      if (ready.length) { yield ready.shift(); continue; }
      if (done) break;
      let timer; const late = await new Promise(ok => { call = () => ok(false); timer = setTimeout(() => ok(true), 10000); }); clearTimeout(timer);
      if (late) yield HUSH; // another text is being read first: the phone should know that this one is still coming
    }
    if (error) throw error;
  } finally { drop(); jobs.delete(id); signal?.removeEventListener('abort', drop); rest(); }
}
