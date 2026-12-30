// Turns a recording into text with Google's Gemini Transcribe 1. Off until you add your own key in the bridge's menu next to the clock.
// The recording goes phone -> this PC -> Google, is not saved here, and Google is asked not to store it (store: false).
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.mjs';
import { execFile } from 'node:child_process';

const keyFile = path.join(dataDir, 'gemini-key.txt'); // encrypted by Windows for this account only
const test = /^http:\/\/127\.0\.0\.1:\d+$/.exec(process.env.BIONIC_PHONE_GEMINI_TEST ?? '')?.[0];
const site = test ?? 'https://generativelanguage.googleapis.com';
let cached = null; // { at, key }
export const hasKey = () => fs.existsSync(keyFile);
async function key() {
  if (!hasKey()) return null;
  const at = fs.statSync(keyFile).mtimeMs;
  if (cached?.at === at) return cached.key;
  const script = "$s = ConvertTo-SecureString (Get-Content -LiteralPath $env:BP_KEY -Raw).Trim(); [Console]::Out.Write([Net.NetworkCredential]::new('', $s).Password)";
  const k = await new Promise(ok => execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 15000, env: { ...process.env, BP_KEY: keyFile } }, (err, out) => ok(err ? null : out.trim())));
  if (k) cached = { at, key: k };
  return k || null;
}
const fail = code => Object.assign(new Error(code), { code });

export async function transcribe(audio, type) {
  const k = await key();
  if (!k) throw fail('nokey');
  let r;
  try {
    r = await fetch(site + '/v1beta/interactions', {
      method: 'POST', signal: AbortSignal.timeout(45000),
      headers: { 'content-type': 'application/json', 'x-goog-api-key': k },
      body: JSON.stringify({
        model: 'gemini-transcribe-1', store: false, input: [{ type: 'audio', data: audio, mime_type: type }],
        generation_config: { transcription_config: { mode: 'smart', custom_vocabulary: ['Bionic', 'LM Studio', 'PowerShell', 'GitHub', 'Kotlin', 'Gradle', 'TypeScript', 'JSON'] } },
      }),
    });
  } catch { throw fail('google'); }
  if (!r.ok) {
    const why = await r.text().catch(() => '');
    console.error(`${new Date().toLocaleTimeString()}  Gemini voice: ${r.status} ${why.replace(/\s+/g, ' ').slice(0, 200)}`);
    throw fail(r.status === 429 ? 'limit' : r.status === 401 || r.status === 403 || /api.?key/i.test(why) ? 'badkey' : 'google');
  }
  const d = await r.json();
  const text = d.output_text ?? (d.steps ?? d.outputs ?? []).flatMap(s => s.content ?? [s]).filter(c => c.type === 'text' && typeof c.text === 'string').map(c => c.text).join('');
  if (!text.trim()) throw fail('silent');
  return text.trim();
}

// ---- reading aloud with one of Gemini's voices. Gives sound as it is made: 16-bit samples, 24,000 a second, one channel ----
export const VOICES = ['Kore', 'Puck', 'Charon', 'Aoede', 'Leda', 'Orus', 'Zephyr', 'Fenrir'];
export async function* speech(text, voice, signal) {
  const k = await key();
  if (!k) throw fail('nokey');
  let r;
  try {
    r = await fetch(site + '/v1beta/interactions', {
      method: 'POST', signal: AbortSignal.any([AbortSignal.timeout(120000), ...(signal ? [signal] : [])]), headers: { 'content-type': 'application/json', 'x-goog-api-key': k },
      body: JSON.stringify({ model: 'gemini-3.8-flash-lite-tts', store: false, stream: true, input: [{ type: 'user_input', content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style: 'relaxed and natural, like chatting with a friend on the phone, at an easy everyday pace, not like reading aloud' }] }] }], response_format: { type: 'audio' }, generation_config: { speech_config: [{ voice: VOICES.includes(voice) ? voice : VOICES[0] }] } }),
    });
  } catch { throw fail('google'); }
  if (!r.ok) {
    const why = await r.text().catch(() => '');
    console.error(`${new Date().toLocaleTimeString()}  Gemini speech: ${r.status} ${why.replace(/\s+/g, ' ').slice(0, 200)}`);
    throw fail(r.status === 429 ? 'limit' : r.status === 401 || r.status === 403 || /api.?key/i.test(why) ? 'badkey' : 'google');
  }
  let rest = '';
  const d = new TextDecoder();
  for await (const c of r.body) {
    rest += d.decode(c, { stream: true });
    const lines = rest.split('\n'); rest = lines.pop();
    for (const l of lines) { if (!l.startsWith('data:')) continue; let e; try { e = JSON.parse(l.slice(5)); } catch { continue; } const x = e.delta; if (x?.type === 'audio' && x.data) yield Buffer.from(x.data, 'base64'); if (e.error) throw fail('google'); }
  }
}
