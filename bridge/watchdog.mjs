// B1 change-over watchdog: an unattended away-upgrade is kept only if the new version proves itself; otherwise the PC
// is put back on the old version by itself, so the user who is away is never cut off.
//
// The hard part the audit found is that you cannot put files back into a program folder whose .exe and node.exe are
// running and locked. So this design never touches the program folder on a rollback:
//
//   arm     Copy the installed OLD version into a new, empty folder in the user's profile (the "rollback copy"), and
//           copy this watchdog plus its own node.exe into a second folder (the "supervisor"), so the supervisor runs
//           even if the new node is broken. Record the old relay line from machine.json. The copy carries no data
//           folder; the old version reads the real data folder through BIONIC_PHONE_DATA.
//   install The new version goes into the NORMAL program folder, so every path and the existing firewall rule stay
//           valid. (Done by the installer, not here.)
//   confirm The new bridge calls confirm(dataDir) once a phone has reached it through the new relay.
//   check   A scheduled task runs the supervisor every minute and at logon. Past the deadline and still unconfirmed it
//           rolls back: stop whatever is running out of the program folder (by path), write the old relay line back,
//           point "start with Windows" at the rollback copy, and launch the old version from the copy. Nothing in the
//           program folder is moved, so a locked file cannot stop it. It deletes nothing, ever: the leftover folders
//           are named in the report and the user clears them at home.
//
// The OS-specific steps (find-and-stop processes by path, set the Run key, launch detached) are in `winOps` below and
// are swapped for mocks in the unit tests; the Windows CI exercises the real ones against real processes.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import url from 'node:url';

const PENDING = 'pending.json';       // the marker, inside the supervisor folder
const POINTER = '.upgrade.json';      // inside dataDir, so the bridge finds the marker without an environment variable
const HEALTH = '.upgrade-health.json';// inside dataDir; the new bridge refreshes it so the supervisor can see it is alive
const LOG = 'watchdog.log';           // inside the supervisor folder; never holds the relay address or any secret
const HEALTH_STALE_MS = 3 * 60 * 1000; // the bridge refreshes health well inside this, so a stale file means it has died
const RUN_NAME = 'BionicPhoneBridge'; // the HKCU ...\Run value the tray uses for "start with Windows"
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

// ---- small helpers -------------------------------------------------------------------------------------------------
const readText = f => fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '');     // strip a BOM, as paths.mjs does
const readJson = f => JSON.parse(readText(f));
function writeJsonAtomic(f, v) {                                              // never leave a half-written machine.json
  const tmp = `${f}.${process.pid}.${Date.now()}.new`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, f); return; }
    catch (e) { if ((e.code === 'EPERM' || e.code === 'EBUSY') && i < 5) { const u = Date.now() + 25; while (Date.now() < u); continue; } try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
  }
}
const isEmptyDir = d => { try { return fs.readdirSync(d).length === 0; } catch { return true; } }; // missing counts as empty
const within = (parent, child) => { const rel = path.relative(path.resolve(parent), path.resolve(child)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
const inProfile = d => { const home = path.resolve(os.homedir()); return within(home, d) && path.resolve(d) !== home; };

function copyTree(from, to, skip = () => false) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const s = path.join(from, name), d = path.join(to, name);
    if (skip(s, name)) continue;
    const st = fs.lstatSync(s);
    if (st.isSymbolicLink()) continue;                 // a copy is plain files
    if (st.isDirectory()) copyTree(s, d, skip);
    else { fs.copyFileSync(s, d); try { fs.chmodSync(d, st.mode & 0o777); } catch { /* Windows */ } }
  }
}

function log(supervisorDir, line) { try { fs.appendFileSync(path.join(supervisorDir, LOG), `${new Date().toISOString()} ${line}\n`); } catch { /* best effort */ } }

// ---- the OS-specific steps (Windows); the unit tests pass their own ------------------------------------------------
export const winOps = {
  // Stop every process whose image lives under `dir` (the program folder): the new tray and the node it started.
  stopUnder(dir) {
    const base = path.resolve(dir).replace(/\\?$/, '\\');
    const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(${psStr(base)}, [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore' });
  },
  // How many processes are still running out of `dir`, so the supervisor can confirm they are gone before it goes on.
  countUnder(dir) {
    const base = path.resolve(dir).replace(/\\?$/, '\\');
    const ps = `@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(${psStr(base)}, [System.StringComparison]::OrdinalIgnoreCase) }).Count`;
    try { return Number(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' }).trim()) || 0; } catch { return 0; }
  },
  setAutostart(command) { execFileSync('reg', ['add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', command, '/f'], { stdio: 'ignore' }); },
  launch(exe, args, dataDir) { const c = spawn(exe, args, { detached: true, stdio: 'ignore', env: { ...process.env, BIONIC_PHONE_DATA: dataDir } }); c.unref(); },
};
const psStr = s => "'" + String(s).replace(/'/g, "''") + "'"; // a single-quoted PowerShell string literal

// ---- arm -----------------------------------------------------------------------------------------------------------
/**
 * Prepare the rollback before the upgrade. S17: machine.json must be readable and name a relay, or we refuse to arm
 * (never start the old version from an empty machine.json). copyDir and supervisorDir must be new, empty folders in the
 * user's profile. The program folder's own data subfolder, if any, is left out (S19); the copy reads the real data
 * folder at launch. Returns the marker and the exact scheduled-task command the installer should register.
 */
export function armUpgrade({ dataDir, programDir, copyDir, supervisorDir, nodeExe, exeName = 'BionicPhoneBridge.exe', pcDeadlineMs = 10 * 60 * 1000, phoneDeadlineMs = 90 * 60 * 1000, prevVersion = '', now = Date.now() }) {
  for (const [k, v] of Object.entries({ dataDir, programDir, copyDir, supervisorDir, nodeExe })) if (!v) throw new Error(`armUpgrade needs ${k}`);
  let relay;
  try { relay = readJson(path.join(dataDir, 'machine.json')).relay; } catch { throw new Error('refusing to arm: machine.json is unreadable'); }
  if (typeof relay !== 'string' || !relay) throw new Error('refusing to arm: machine.json has no relay');
  for (const d of [copyDir, supervisorDir]) {
    if (within(dataDir, d) || within(programDir, d)) throw new Error('refusing a folder inside the data or program folder');
    if (!inProfile(d)) throw new Error('refusing a folder outside the user profile: ' + d);
    if (!isEmptyDir(d)) throw new Error('refusing a folder that already has something in it: ' + d);
  }
  // The rollback copy: the whole program folder minus any data subfolder (S19).
  copyTree(programDir, copyDir, (_s, name) => name.toLowerCase() === 'data');
  // The supervisor: this watchdog and its own node, so it runs even if the new node is broken.
  fs.mkdirSync(supervisorDir, { recursive: true });
  fs.copyFileSync(url.fileURLToPath(import.meta.url), path.join(supervisorDir, 'watchdog.mjs'));
  fs.copyFileSync(nodeExe, path.join(supervisorDir, path.basename(nodeExe)));
  const marker = { at: now, pcDeadline: now + pcDeadlineMs, phoneDeadline: now + phoneDeadlineMs, confirmed: false, rolledBack: false, prevVersion, dataDir, programDir, copyDir, exeName, relay };
  writeJsonAtomic(path.join(supervisorDir, PENDING), marker);
  fs.writeFileSync(path.join(dataDir, POINTER), JSON.stringify({ markerDir: supervisorDir }, null, 2));
  const command = `"${path.join(supervisorDir, path.basename(nodeExe))}" "${path.join(supervisorDir, 'watchdog.mjs')}" check "${supervisorDir}"`;
  log(supervisorDir, 'armed: PC check in ' + Math.round(pcDeadlineMs / 60000) + 'm, phone check in ' + Math.round(phoneDeadlineMs / 60000) + 'm, prevVersion ' + (prevVersion || '?'));
  return { marker, command };
}

/**
 * The new bridge calls this on a timer while it is serving locally, passing whether its connection to the OLD relay is
 * up. The supervisor reads the file's freshness (the bridge is alive) and oldRelay flag at the PC check. No env var.
 */
export function pcHealthy(dataDir, { oldRelay = false } = {}) {
  try { fs.writeFileSync(path.join(dataDir, HEALTH), JSON.stringify({ at: Date.now(), oldRelay: !!oldRelay })); return true; } catch { return false; }
}

// ---- confirm / pending ---------------------------------------------------------------------------------------------
/** The new version proved itself. The bridge passes its OWN data folder; the marker is found through the pointer (S8). */
export function confirm(dataDir) {
  try {
    const { markerDir } = readJson(path.join(dataDir, POINTER));
    const f = path.join(markerDir, PENDING);
    const m = readJson(f);
    if (!m.confirmed) { m.confirmed = true; m.confirmedAt = Date.now(); writeJsonAtomic(f, m); log(markerDir, 'confirmed by a phone on the new relay'); }
    return true;
  } catch { return false; } // nothing pending is fine
}

/** True while an upgrade armed for this data folder is still waiting to be confirmed. */
export function pending(dataDir) {
  try { const { markerDir } = readJson(path.join(dataDir, POINTER)); const m = readJson(path.join(markerDir, PENDING)); return !m.confirmed && !m.rolledBack; } catch { return false; }
}

// ---- check (the supervisor) ----------------------------------------------------------------------------------------
/**
 * Run every minute and at logon by the scheduled task. Returns a result and never throws. `ops` defaults to the real
 * Windows steps; the unit tests pass mocks. It is idempotent and resumable: on any failure it keeps the marker and
 * returns reason 'incomplete' so the next minute's run finishes the job.
 */
export function check({ markerDir, now = Date.now(), ops = winOps } = {}) {
  const f = path.join(markerDir, PENDING);
  let m;
  try { m = readJson(f); } catch { return { restored: false, reason: 'nothing pending' }; }
  if (m.confirmed) return { restored: false, reason: 'confirmed' };           // a phone reached the new relay; delete nothing (S-delete)
  if (m.rolledBack) return { restored: false, reason: 'already rolled back' }; // the retry stops here
  if (now < m.pcDeadline) return { restored: false, reason: 'within the PC deadline' };

  // Two checks decide a rollback (the phone's background check runs every 15 min, so one 10-min deadline isn't enough):
  //  - PC, from 10 min on: the new bridge must be alive (a fresh health file) and connected to the OLD relay.
  //  - Phone, by 90 min: a phone must have completed a request (confirm()). Until then, a healthy PC is left to wait.
  let health = null;
  try { health = readJson(path.join(m.dataDir, HEALTH)); } catch { /* none written: the new bridge never came up */ }
  const pcHealthyNow = !!health && (now - (health.at || 0) <= HEALTH_STALE_MS) && health.oldRelay === true;
  let why;
  if (!pcHealthyNow) why = 'the new bridge is not healthy on the PC';       // go back at once (S: PC check)
  else if (now >= m.phoneDeadline) why = 'no phone reached the new relay in time'; // go back and say so (S: phone check)
  else return { restored: false, reason: 'PC healthy, waiting for the phone' };

  // Roll back, entirely outside the program folder.
  log(markerDir, 'rolling back: ' + why);
  try {
    // 1) Put the old relay address back, changing only that field (S9/S17). Never write an empty machine.json.
    const mj = path.join(m.dataDir, 'machine.json');
    let machine;
    try { machine = readJson(mj); } catch { log(markerDir, 'rollback deferred: machine.json unreadable'); return { restored: false, reason: 'incomplete', step: 'machine.json' }; }
    // S22: put the relay lines back as a set — the old address, and no half-finished change-over left in the file.
    if (machine.relay !== m.relay || machine.relayOld || (Array.isArray(machine.relayConfirmed) && machine.relayConfirmed.length)) {
      machine.relay = m.relay; machine.relayOld = ''; machine.relayConfirmed = [];
      writeJsonAtomic(mj, machine); log(markerDir, 'relay lines restored');
    }

    // 2) Stop whatever is running out of the program folder, by path, and make sure it is gone.
    ops.stopUnder(m.programDir);
    const left = ops.countUnder ? ops.countUnder(m.programDir) : 0;
    if (left > 0) { log(markerDir, `rollback deferred: ${left} process(es) still in the program folder`); return { restored: false, reason: 'incomplete', step: 'stop' }; }

    // 3) Point "start with Windows" at the rollback copy, and 4) launch the old version from it (reading the real data).
    const copyExe = path.join(m.copyDir, m.exeName);
    ops.setAutostart(`"${copyExe}" --startup`);
    ops.launch(copyExe, ['--startup'], m.dataDir);
    log(markerDir, 'rolled back: started the previous version from the copy');
  } catch (e) { log(markerDir, 'rollback error (will retry): ' + (e && e.message)); return { restored: false, reason: 'incomplete', step: 'os', error: String(e && e.message || e) }; }

  m.rolledBack = true; m.rolledBackAt = now; m.rollbackWhy = why;
  try { writeJsonAtomic(f, m); } catch { /* the next run would roll back again, which is harmless: same relay, same copy */ }
  return { restored: true, reason: why, prevVersion: m.prevVersion, copyDir: m.copyDir, programDir: m.programDir };
}

// ---- command line --------------------------------------------------------------------------------------------------
function isMain() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === url.fileURLToPath(import.meta.url); } // works with spaces and on Windows
  catch { return false; }
}
if (isMain() && process.argv[2] === 'check') {
  const markerDir = process.argv[3];
  if (!markerDir) { console.error('usage: node watchdog.mjs check <supervisorDir>'); process.exit(2); }
  const r = check({ markerDir });
  console.log(JSON.stringify(r));
  if (r.restored) process.exit(10);
  if (r.reason === 'nothing pending') { console.error('watchdog: no marker at ' + markerDir); process.exit(3); }
  if (r.reason === 'incomplete') process.exit(11); // the scheduled task runs again next minute
  process.exit(0);
}
