// Natural voices that are made on this computer: Phonon 31M by Gradium (Apache 2.0). It runs on the processor and needs no graphics memory.
// Nothing is downloaded until someone asks for it. Every file has a fixed version and is checked before it is used.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { dataDir } from './paths.mjs';
import { getFiles } from './get-files.mjs';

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
// More of them, for who wants to choose. They need the model above.
const MORE = [
  speaker('Zoey', 'NbpkqMVS3CJeq2j8', '97c7f8c253413574406ab80dd23f49c3ebb2517163b00a9bf86b9c4cf43e7e23'),
  speaker('Juniper', 'NIWIOv5vTi5eRMj8', '444378eb06b7c492b86e8fc7d13e4db1a3c0cf3e68891a960bf6f0a41a13ef35'),
  speaker('Hadley', 'bXwrkHhURL1VFJdG', 'a879938aa9a2df0a8220bdadef88137929f71e887bd91e7db205bd5fa11661d2'),
  speaker('Delia', 'nGzMHMPAWGaJFHOo', 'a0c3dcb91b2247eca56536be9ae8e8becc1c807b1136c5fe101552d6a155b24a'),
  speaker('Brooklyn', 'D6COLz20Hw7uh3UK', 'b7bf782fc1bc8b4f6200becee34d2b40f97a11bdcea0d0385e0880a3d70fda8f'),
  speaker('Micah', '40QrMVgAxFiUnP9f', '0de1098d1051686a138d068e83ff09deb5053328bc74ec9541a1fdb90bfc24da'),
  speaker('Russell', '_6Aslh2DxfmnRLmP', 'beae9e4030efce0a935fcb0f807dc0784d598bcaa87ad4aacb047436b1eaa411'),
  speaker('Preston', 'qIxlZ7Ei8KvWlyQH', '6e04b84d3ae8751b22bca0a4f63936f9cb648f4f2182b2d0788071ea1c0b68a1'),
  speaker('Sterling', '6MFfc37kq0sBjBjy', '0447c106505097813fd0101518973934e288341b187adbfb2d0bf9b4c9a0c02e'),
  speaker('Freya', 'GgfEkEJtxZR7gnpy', 'eb3cd47418349e618408c16bea7153988b3ad04b41a6033039dd474a9a4dcd23'),
  speaker('Pippa', 'uem82D50GRv2Dwma', 'd41a8f01d6e33450f1ce062d332914da10beee99e585dab531750706f187c48a'),
  speaker('Elodie-Rose', 'y9bQqIDnyxwqK01t', '21eade9d83b2e66b9364e1b6cd999a3a6704c000a71f27f34e05ace5cdfd58bb'),
  speaker('Imogen', 'gDT1nz7Ie36ZhL-C', '1980ab3c35fa98a25b5f3b5e643fd852e14ca8a12a4a26b06aaf1abf2a8c68b1'),
  speaker('Lottie', 'm9MxpY6IUGXtWp76', 'a906ebf17e43fded12b3d6bd077abb2df33bc86eff51c1beeb82e5d416527db3'),
  speaker('Bryony', 'gfP44RlHwr2kEwk7', 'bcc207a73b7885e45b49ab633d3377a10158292e3a7cef9cd6764ad107f1cb9b'),
  speaker('Tilly', '4rdlkbxRv4m3UQTW', '1825368996affd46d115dc77a8e3b0b07dbc375e86109f8e3db44897d842c079'),
  speaker('Alfie', 'X6NceqF285Gr04gb', '4de75497fff3030168e8aa6dca23ffeb332b1bc8c25d0bf3507ceadac953ae9c'),
  speaker('Edwin', 'zUCxzrOrugTSis03', 'ff1d0735b8b45710462b1d1f846da040f970c6eb62c7c2f36dbfb8e5bde74f1e'),
  speaker('Spencer', 'JOW0vchyswkQUMDS', 'cc9ac1107b0ffce282374a19beb7bfa95847724e6b7afbac991b4ae4277d5e6d'),
  speaker('Toby', 'dME3IWyZBvmh1n1q', '09ab315c7f4b72b4d71e66cb756184cedfb1f14d222d096e115bf95bfe7b29dc'),
  speaker('Teddy', 'Zn7g6NxLqXlJb7Qi', 'baea0ea9506f3237a5ebfc61afb7c72dbd189c5603b199ef42fbb00dbda379e0'),
  speaker('Reuben', 'CF0NgaMwHMMrHZn0', 'dc537478eaadc1a5257fcda2e3501ab81e14c111a5d95a5838f350db2afd0f1a'),
  speaker('Captain Silas Blackwater', 'xPDpsV3F592srkjA', 'a09f615b0084980ebc4076d71550bf73ccd8d4df076bbbee4a9beb523a1379d9'),
  speaker('Morwenna of the Deep', 'nOykTmcH9ydsGGIc', '2ff2db91e70648623df8d42c0dcd7c336b2f14cb4362d602a20f292a4d862154'),
  speaker('Old Mortlake', 'lX3LavMNdlIbgEHH', 'd3f9429205e5906dcd3c78edaf7c9d5148c7e389e34c82c86f72f154adb5d923'),
  speaker('Azgorath', 'dGyGDKo2osj7h3s7', '83900e020c14946426614c6553c5a138ba6277e1aaa69832223bd0f0f8b73893'),
  speaker('Fennick the Young Elf', 'cXoIXJ2llS8S0WOW', 'a05944e4c69d61d10d66f689175ba0b081930df2d77b22f04d00ac40d3d69ecb'),
  speaker('The Thing Under the Stairs', 'GXaSqMEmOg12OIYb', 'bfa37bac98aefbb9de80f792c47d01a0f9e3b94e73776169040c249c8b722759'),
  speaker('Vyrmathrax the Ancient', 'xO8xQo3BrB8FuI6J', '63ab4b15427844a804480a1603774262e8903dee33cb279e2749860dbfaedd10'),
  speaker('Grub the Ogre', 'cYtsRSxV5q9IMehn', 'b30fa847686ec1eb6be8c5bea4b6a5c5076ea66c3ff053cf98210a155d8aad1e'),
  speaker('Master Aldric', 'gSgG5Tor0GPEnqzC', 'a83430cc022b85c83753f859f9e44f406651646dab994fced8ef7a9a88005971'),
  speaker('The Snow Queen', 'NIWoEurJHMJjyUTe', 'bc8a8fcb95bb4f32d2d4376aa69d81b186b3ba2f8e9b6cb6a403b2b194590e85'),
  speaker('Sir Bramwell', 'y2eiKxtQo2B67deU', 'b3cea6789aeb58822af16ba08c4e5105d7febb840dcb67b47f426c19d1a8f209'),
  speaker('Fairy Godmother', 'QXNr0SvkukLB4wPq', 'f390c09f5e279c0f2171995a534b92f5ca5c83443906879da68fc27445f89d89'),
];
const KINDS = { us: ['Zoey', 'Juniper', 'Hadley', 'Delia', 'Brooklyn', 'Micah', 'Russell', 'Preston', 'Sterling'], uk: ['Freya', 'Pippa', 'Elodie-Rose', 'Imogen', 'Lottie', 'Bryony', 'Tilly', 'Alfie', 'Edwin', 'Spencer', 'Toby', 'Teddy', 'Reuben'], fun: ['Captain Silas Blackwater', 'Morwenna of the Deep', 'Old Mortlake', 'Azgorath', 'Fennick the Young Elf', 'The Thing Under the Stairs', 'Vyrmathrax the Ancient', 'Grub the Ogre', 'Master Aldric', 'The Snow Queen', 'Sir Bramwell', 'Fairy Godmother'] };
const SIZE = FILES.reduce((n, f) => n + f[2], 0);
const NAMES = FILES.filter(f => f[0].endsWith('.safetensors')).map(f => f[0].slice(0, -12)), OTHERS = MORE.map(f => f[0].slice(0, -12));
const fail = code => Object.assign(new Error(code), { code });
/** In the app and in requests, these voices are called "pc:Everly" and so on. */
export const isLocal = v => typeof v === 'string' && v.startsWith('pc:') && (NAMES.includes(v.slice(3)) || OTHERS.includes(v.slice(3)));
const hereIs = name => { try { return fs.statSync(path.join(dir, name + '.safetensors')).size === 256136; } catch { return false; } };

// ---- getting it, and removing it ----
let getting = null, problem = '', here = null; // getting: { got, stop }
const whole = () => here ??= FILES.every(([name, , size]) => { try { return fs.statSync(path.join(dir, name)).size === size; } catch { return false; } });
export const localVoice = () => ({ state: getting ? 'getting' : whole() ? 'ready' : 'none', voices: NAMES, mb: Math.round(SIZE / 1e6), ...(getting ? { percent: Math.floor(getting.got / SIZE * 100) } : problem ? { problem } : {}), ...(whole() ? { more: { state: moreGetting ? 'getting' : moreHere() ? 'ready' : 'none', kinds: KINDS, count: OTHERS.length, mb: Math.round(MORE.length * .256), ...(moreGetting ? { percent: Math.floor(moreGetting.got / (MORE.length * 256136) * 100) } : moreProblem ? { problem: moreProblem } : {}) } } : {}) });
let moreGetting = null, moreProblem = ''; let moreIs = null; const moreHere = () => moreIs ??= OTHERS.every(hereIs);
export function getMore() {
  if (moreGetting || !whole() || moreHere()) return; const mine = moreGetting = { got: 0, stop: new AbortController() }; moreProblem = '';
  getFiles(dir, MORE, mine).catch(e => { if (mine.stop.signal.aborted) return; moreProblem = e.code === 'ENOSPC' ? 'full' : 'failed'; console.error('More voices could not be downloaded:', e.cause?.code ?? e.message); }).finally(() => { if (moreGetting === mine) moreGetting = null; moreIs = null; });
}
export function getVoice() {
  if (getting || whole()) return;
  const mine = getting = { got: 0, stop: new AbortController() }; problem = '';
  (async () => {
    await getFiles(dir, FILES, mine); if (mine.stop.signal.aborted) return;
    console.log(`${new Date().toLocaleTimeString()}  The voices for this PC are ready`);
  })().catch(e => { if (mine.stop.signal.aborted) return; problem = e.code === 'ENOSPC' ? 'full' : 'failed'; console.error('The voices could not be downloaded:', e.cause?.code ?? e.message); })
    .finally(() => { if (getting === mine) getting = null; here = null; });
}
export async function dropVoice() {
  const was = getting; was?.stop.abort(); getting = null; problem = ''; moreGetting?.stop.abort(); moreGetting = null; moreProblem = ''; moreIs = null;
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
  if (!hereIs(voice.slice(3))) throw fail('novoice');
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
