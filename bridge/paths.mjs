// Where everything is on this computer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VERSION = '4.10.0';
export const here = import.meta.dirname;
const beside = path.join(here, 'data');
/** Pairings, keys and settings. They live outside the program's folder, so an update can never delete them. */
export const dataDir = process.env.BIONIC_PHONE_DATA || (fs.existsSync(beside) ? beside : path.join(process.env.LOCALAPPDATA || os.homedir(), 'Bionic Phone Bridge', 'data'));
fs.mkdirSync(dataDir, { recursive: true });

// LM Studio's folder can be moved. It leaves a note in the home folder that says where it is.
function findLmHome() {
  try { const p = fs.readFileSync(path.join(os.homedir(), '.lmstudio-home-pointer'), 'utf8').replace(/^\ufeff/, '').trim(); if (p && fs.existsSync(p)) return p; } catch { /* the usual place */ }
  return path.join(os.homedir(), '.lmstudio');
}
export const lmHome = findLmHome();
export const lms = path.join(lmHome, 'bin', 'lms.exe');
/** The address of LM Studio's local server. The port can be changed in LM Studio. */
export function lmServer() {
  try { const p = Number(JSON.parse(fs.readFileSync(path.join(lmHome, '.internal', 'http-server-config.json'), 'utf8')).port); if (p > 0 && p < 65536) return `http://127.0.0.1:${p}`; } catch { /* never started */ }
  return 'http://127.0.0.1:1234';
}
export const lmPort = () => Number(new URL(lmServer()).port);

export const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '')); } catch { return d; } };
/** Never leaves a half-written file behind, whatever happens to the computer. */
export const writeJson = (f, v, space) => {
  const tmp = `${f}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.new`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, space));
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, f); return; }
    catch (e) {
      if ((e.code === 'EPERM' || e.code === 'EBUSY') && i < 5) {
        const until = Date.now() + 25;
        while (Date.now() < until) { /* brief retry for Windows AV/indexer */ }
        continue;
      }
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw e;
    }
  }
};
