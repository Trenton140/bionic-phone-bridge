// Where everything is on this computer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VERSION = '4.2';
export const here = import.meta.dirname;
const beside = path.join(here, 'data');
/** Pairings, keys and settings. They live outside the program's folder, so an update can never delete them. */
export const dataDir = process.env.BIONIC_PHONE_DATA || (fs.existsSync(beside) ? beside : path.join(process.env.LOCALAPPDATA || os.homedir(), 'Bionic Phone Bridge', 'data'));
fs.mkdirSync(dataDir, { recursive: true });

// LM Studio's folder can be moved. It leaves a note in the home folder that says where it is.
// BIONIC_PHONE_LM_HOME (the .lmstudio folder itself) wins over both, for installs kept elsewhere.
function findLmHome() {
  if (process.env.BIONIC_PHONE_LM_HOME?.trim()) return process.env.BIONIC_PHONE_LM_HOME.trim();
  try { const p = fs.readFileSync(path.join(os.homedir(), '.lmstudio-home-pointer'), 'utf8').replace(/^\ufeff/, '').trim(); if (p && fs.existsSync(p)) return p; } catch { /* the usual place */ }
  return path.join(os.homedir(), '.lmstudio');
}
export const lmHome = findLmHome();
/** The lms command: BIONIC_PHONE_LMS if set, otherwise the CLI in LM Studio's folder. */
export const lms = process.env.BIONIC_PHONE_LMS?.trim() || path.join(lmHome, 'bin', 'lms.exe');
/** The address of LM Studio's local server. The port can be changed in LM Studio.
 *  BIONIC_PHONE_LM_PORT wins over the config file, for a server started on another port. */
export function lmServer() {
  const env = Number(process.env.BIONIC_PHONE_LM_PORT);
  if (Number.isInteger(env) && env >= 1 && env <= 65535) return `http://127.0.0.1:${env}`;
  try { const p = Number(JSON.parse(fs.readFileSync(path.join(lmHome, '.internal', 'http-server-config.json'), 'utf8')).port); if (p > 0 && p < 65536) return `http://127.0.0.1:${p}`; } catch { /* never started */ }
  return 'http://127.0.0.1:1234';
}
export const lmPort = () => Number(new URL(lmServer()).port);

export const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '')); } catch { return d; } };
/** Never leaves a half-written file behind, whatever happens to the computer. */
export const writeJson = (f, v, space) => { fs.writeFileSync(f + '.new', JSON.stringify(v, null, space)); fs.renameSync(f + '.new', f); };
