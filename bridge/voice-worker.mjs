// Runs the voice model in its own thread, so the bridge keeps answering. One text at a time.
import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import init, { Model } from './phonon/phonon_tts.js';

const read = f => new Uint8Array(fs.readFileSync(path.join(workerData, f)));
await init({ module_or_path: fs.readFileSync(new URL('./phonon/phonon_tts_bg.wasm', import.meta.url)) });
const model = await Model.load(read('model.q8.gguf'), read('tokenizer.json'), read('config.json'), 'q8', 'en', 'default', [], 'cpu');
const voices = new Map(), dropped = new Set();
const turn = () => new Promise(ok => setImmediate(ok)); // lets a "drop" come in between two pieces

async function speak({ id, text, voice }) {
  try {
    if (!voices.has(voice)) voices.set(voice, model.add_voice(read(voice + '.safetensors')));
    model.start_generation(voices.get(voice), text, 0.3, 4242424242424242n);
    while (!dropped.has(id) && model.next_chunk() !== undefined) {
      for (let f; !dropped.has(id) && (f = await model.generation_step()) !== undefined; await turn()) {
        const out = new Int16Array(f.length); // 24,000 samples a second, one channel
        for (let i = 0; i < f.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
        parentPort.postMessage({ id, sound: out }, [out.buffer]);
      }
    }
    parentPort.postMessage({ id, end: true });
  } catch (e) { parentPort.postMessage({ id, error: String(e?.message ?? e) }); }
  finally { dropped.delete(id); try { model.stop_generation(); } catch { /* it had stopped */ } }
}
let last = Promise.resolve();
parentPort.on('message', m => { if (m.drop) dropped.add(m.drop); else last = last.then(() => speak(m)); });
parentPort.postMessage({ ready: true });
