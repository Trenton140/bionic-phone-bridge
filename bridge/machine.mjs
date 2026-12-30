// What you chose for this computer: its name, and what paired phones may do. Kept in machine.json in the data folder. docs/SETTINGS.md explains every setting.
import os from 'node:os';
import path from 'node:path';
import { dataDir, readJson, writeJson } from './paths.mjs';

const file = path.join(dataDir, 'machine.json');
const usual = {
  name: os.hostname(),
  answers: false,    // may a paired phone answer Bionic's questions, such as allowing a command?
  keepAwake: 'work', // 'work': while the model works or a phone is connected, 'always', or 'never'
  models: {},        // your own names and limits for models. The models themselves are found by the bridge
};
export const machine = { ...usual, ...readJson(file, {}) };
machine.name = String(machine.name || os.hostname()).slice(0, 30);
// A bad shape (array, string, ...) must not take the bridge down: fall back to no saved model settings.
if (!machine.models || typeof machine.models !== 'object' || Array.isArray(machine.models)) machine.models = {};

export function setMachine(name, value) { machine[name] = value; writeJson(file, { ...readJson(file, {}), [name]: value }, 2); }
