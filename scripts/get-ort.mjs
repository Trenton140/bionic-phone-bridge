// Gets the library that runs the search model, ONNX Runtime by Microsoft (MIT), and puts the two files the bridge needs in bridge/ort. Only for building and for running from this folder.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
const to = path.join(import.meta.dirname, '..', 'bridge', 'ort'), FROM = 'https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.23.0.tgz';
const WHOLE = 'j7QVuR4ouektZjOopKtXcIGsB3C6R9kVbgS10lc2e5SxoWMUhmCwxNl4qBslpWJaPrFxvrQrQaQLQdqku8V19w==';
const FILES = { 'onnxruntime.dll': '41c010aee10bdf2c2e3540f7a9b85ad8cc223f63ae58195a85da49fc1c0f13e5', 'onnxruntime_binding.node': '8878c86a037d6cc1f55cc0e579c325889c4c51bd5b453ff69e01d50d6d0b00eb' };
const sum = (kind, b, as) => crypto.createHash(kind).update(b).digest(as), good = () => Object.entries(FILES).every(([f, h]) => { try { return sum('sha256', fs.readFileSync(path.join(to, f)), 'hex') === h; } catch { return false; } });
if (good()) { console.log('ONNX Runtime is here'); process.exit(); }
let pack; for (let i = 0; !pack; i++) try { const r = await fetch(FROM); if (!r.ok) throw new Error(String(r.status)); pack = Buffer.from(await r.arrayBuffer()); } catch (e) { if (i === 2) throw e; await new Promise(ok => setTimeout(ok, 3000)); }
if (sum('sha512', pack, 'base64') !== WHOLE) throw new Error('This is not the ONNX Runtime it should be');
const tar = zlib.gunzipSync(pack); fs.mkdirSync(to, { recursive: true });
for (let at = 0; at + 512 <= tar.length && tar[at];) { const name = tar.toString('utf8', at, at + 100).replace(/\0.*$/s, ''), size = parseInt(tar.toString('latin1', at + 124, at + 136), 8) || 0, file = path.posix.basename(name); if (name === 'package/bin/napi-v6/win32/x64/' + file && file in FILES) fs.writeFileSync(path.join(to, file), tar.subarray(at + 512, at + 512 + size)); at += 512 + Math.ceil(size / 512) * 512; }
if (!good()) throw new Error('ONNX Runtime has other files than expected');
console.log('Got ONNX Runtime 1.23.0');
