// What you chose for this computer: its name, and what paired phones may do. Kept in machine.json in the data folder. docs/SETTINGS.md explains every setting.
import os from 'node:os';
import path from 'node:path';
import { dataDir, readJson, writeJson } from './paths.mjs';

const file = path.join(dataDir, 'machine.json');
export const DEFAULT_RELAY = ''; // no relay ships by default: deploy your own worker (docs/REMOTE.md) and set it as a custom relay
const usual = {
  name: os.hostname(),
  answers: false,       // may a paired phone answer Bionic's questions, such as allowing a command?
  remoteAnswers: false, // may a paired phone answer Bionic's questions over the remote relay?
  relay: '',            // optional blind E2EE relay URL (e.g. https://your-relay.workers.dev)
  relayOld: '',         // during a relay change-over, an old relay to also answer (at the old v1 mailbox) so a pre-B1 phone stays connected ('' otherwise)
  relayConfirmed: [],   // ids of paired phones already seen on the new relay
  relayHome: [],        // and of those, the ones seen at home since; the old relay is retired once every paired phone is in both
  relayMove: '',        // which change-over these two lists are about
  keepAwake: 'work',    // 'work': while the model works or a phone is connected, 'always', or 'never'
  models: {},           // your own names and limits for models. The models themselves are found by the bridge
};
export function normalizeRelay(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { return null; }
  const isLocal = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol === 'https:') u.protocol = 'wss:';
  else if (u.protocol === 'http:' && isLocal) u.protocol = 'ws:';
  else if (u.protocol !== 'wss:' && !(u.protocol === 'ws:' && isLocal)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return u.origin + u.pathname.replace(/\/+$/, '');
}
export const machine = { ...usual, ...readJson(file, {}) };
machine.name = String(machine.name || os.hostname()).slice(0, 30);
machine.relay = normalizeRelay(machine.relay) || '';
machine.relayOld = normalizeRelay(machine.relayOld) || '';
if (!Array.isArray(machine.relayConfirmed)) machine.relayConfirmed = [];
// A bad shape (array, string, ...) must not take the bridge down: fall back to no saved model settings.
if (!machine.models || typeof machine.models !== 'object' || Array.isArray(machine.models)) machine.models = {};
export function setMachine(name, value) { machine[name] = value; writeJson(file, { ...readJson(file, {}), [name]: value }, 2); }
