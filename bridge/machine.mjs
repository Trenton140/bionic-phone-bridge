// What is different about this computer: its name, its models and how they are loaded. Kept in data/machine.json, which Setup.ps1 writes.
// docs/MODELS.md explains every setting.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const file = path.join(import.meta.dirname, 'data', 'machine.json');
const usual = {
  name: os.hostname(),
  answers: false, // may a paired phone answer Bionic's questions, such as allowing a command?
  launcher: path.join(import.meta.dirname, '..', 'Load-Model.ps1'), // a model can have its own "launcher", run without settings
  models: {},
};
let own = {};
if (fs.existsSync(file)) own = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '')); // a broken file should stop the bridge, not be ignored
export const machine = { ...usual, ...own };
machine.name = String(machine.name).slice(0, 30);
if (!Object.keys(machine.models).length) {
  console.log('No models are set up yet. Download a model in LM Studio, then run Setup.ps1.');
  process.exit(0);
}
