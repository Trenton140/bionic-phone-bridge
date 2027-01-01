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
const BAD_CHECKS_TO_ROLL_BACK = 3;     // consecutive failed PC checks before rolling back, so a sleep or brief drop doesn't
const SLEEP_GAP_MS = 5 * 60 * 1000;    // a longer gap between checks means the task didn't run (sleep/restart): count anew
const RELAUNCH_AFTER_MS = 45 * 1000;   // give a launched copy this long to appear before trying to start it again
const RUN_NAME = 'BionicPhoneBridge'; // the HKCU ...\Run value the tray uses for "start with Windows"
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const TASK_NAME = 'BionicPhoneWatchdog'; // the scheduled task that runs check() every minute; it removes itself when done
export { TASK_NAME };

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
  // How many processes are still running out of `dir`. Returns null when it could not tell (PowerShell failed), so the
  // supervisor never mistakes "don't know" for "gone" (fix: a 0 on failure used to let a rollback proceed too early).
  countUnder(dir) {
    const base = path.resolve(dir).replace(/\\?$/, '\\');
    const ps = `@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(${psStr(base)}, [System.StringComparison]::OrdinalIgnoreCase) }).Count`;
    try { const n = Number(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' }).trim()); return Number.isFinite(n) ? n : null; } catch { return null; }
  },
  setAutostart(command, name = RUN_NAME) { execFileSync('reg', ['add', RUN_KEY, '/v', name, '/t', 'REG_SZ', '/d', command, '/f'], { stdio: 'ignore' }); },
  launch(exe, args, dataDir) { const c = spawn(exe, args, { detached: true, stdio: 'ignore', env: { ...process.env, BIONIC_PHONE_DATA: dataDir } }); c.unref(); },
  // Delete the scheduled task so it stops running once the upgrade is confirmed or rolled back. Harmless if it is gone.
  removeTask(taskName = TASK_NAME) { try { execFileSync('schtasks', ['/delete', '/tn', taskName, '/f'], { stdio: 'ignore' }); } catch { /* may not exist */ } },
};
const psStr = s => "'" + String(s).replace(/'/g, "''") + "'"; // a single-quoted PowerShell string literal

// ---- arm -----------------------------------------------------------------------------------------------------------
/**
 * Prepare the rollback before the upgrade. S17: machine.json must be readable and name a relay, or we refuse to arm
 * (never start the old version from an empty machine.json). copyDir and supervisorDir must be new, empty folders in the
 * user's profile. The program folder's own data subfolder, if any, is left out (S19); the copy reads the real data
 * folder at launch. Returns the marker and the exact scheduled-task command the installer should register.
 */
export function armUpgrade({ dataDir, programDir, copyDir, supervisorDir, nodeExe, exeName = 'BionicPhoneBridge.exe', taskName = TASK_NAME, pcDeadlineMs = 10 * 60 * 1000, phoneDeadlineMs = 90 * 60 * 1000, prevVersion = '', now = Date.now() }) {
  for (const [k, v] of Object.entries({ dataDir, programDir, copyDir, supervisorDir, nodeExe })) if (!v) throw new Error(`armUpgrade needs ${k}`);
  let relay;
  try { relay = readJson(path.join(dataDir, 'machine.json')).relay; } catch { throw new Error('refusing to arm: machine.json is unreadable'); }
  if (typeof relay !== 'string' || !relay) throw new Error('refusing to arm: machine.json has no relay');
  for (const d of [copyDir, supervisorDir]) {
    if (within(dataDir, d) || within(programDir, d)) throw new Error('refusing a folder inside the data or program folder');
    if (!inProfile(d)) throw new Error('refusing a folder outside the user profile: ' + d);
    if (!isEmptyDir(d)) throw new Error('refusing a folder that already has something in it: ' + d);
  }
  // The rollback copy: the whole program folder, minus only the program's OWN data folder (a portable build keeps it
  // at bridge/data) so the copy carries no key, phones or chats (S19); any other folder called "data" is kept.
  const skipData = path.resolve(path.join(programDir, 'bridge', 'data'));
  copyTree(programDir, copyDir, s => path.resolve(s) === skipData);
  // The supervisor: this watchdog and its own node, so it runs even if the new node is broken.
  fs.mkdirSync(supervisorDir, { recursive: true });
  fs.copyFileSync(url.fileURLToPath(import.meta.url), path.join(supervisorDir, 'watchdog.mjs'));
  fs.copyFileSync(nodeExe, path.join(supervisorDir, path.basename(nodeExe)));
  const marker = { at: now, pcDeadline: now + pcDeadlineMs, phoneDeadline: now + phoneDeadlineMs, confirmed: false, rolledBack: false, prevVersion, dataDir, programDir, copyDir, exeName, relay, taskName };
  writeJsonAtomic(path.join(supervisorDir, PENDING), marker);
  fs.writeFileSync(path.join(dataDir, POINTER), JSON.stringify({ markerDir: supervisorDir }, null, 2));
  const command = `"${path.join(supervisorDir, path.basename(nodeExe))}" "${path.join(supervisorDir, 'watchdog.mjs')}" check "${supervisorDir}"`;
  log(supervisorDir, 'armed: PC check in ' + Math.round(pcDeadlineMs / 60000) + 'm, phone check in ' + Math.round(phoneDeadlineMs / 60000) + 'm, prevVersion ' + (prevVersion || '?'));
  return { marker, command, taskName };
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

function removeTask(ops, m) { if (ops && ops.removeTask) { try { ops.removeTask(m && m.taskName); } catch { /* best effort */ } } }

/**
 * Undo an arming that has not taken effect: remove the scheduled task and delete the marker, pointer and rollback copy,
 * so the supervisor stands down. The installer calls this when a step fails AFTER arming but BEFORE the new version is
 * running, so a healthy old version is never rolled back by a watchdog that has nothing to confirm it.
 */
export function cancelUpgrade(dataDir, { ops = winOps } = {}) {
  const ptr = path.join(dataDir, POINTER);
  let markerDir, m = null;
  try { markerDir = readJson(ptr).markerDir; } catch { return false; } // nothing armed
  try { m = readJson(path.join(markerDir, PENDING)); } catch { /* marker already gone */ }
  removeTask(ops, m);
  try { fs.rmSync(ptr, { force: true }); } catch { /* best effort */ }
  try { fs.rmSync(markerDir, { recursive: true, force: true }); } catch { /* best effort */ }
  if (m && m.copyDir) { try { fs.rmSync(m.copyDir, { recursive: true, force: true }); } catch { /* best effort */ } }
  return true;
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
  if (m.confirmed && !m.going) { // S31: a phone answered. Keep watching for a while, because the terminal that started
    if (now - (m.confirmedAt || 0) < 6 * 60 * 60 * 1000) { // the new version may close it; for 6 h, start it again if nothing runs
      const n = ops.countUnder ? ops.countUnder(m.programDir) : 1;
      if (n === 0) { m.emptyLooks = (m.emptyLooks || 0) + 1; if (m.emptyLooks >= 2) { try { ops.launch(path.join(m.programDir, m.exeName), ['--startup'], m.dataDir); log(markerDir, 'the new version was not running; started it again'); } catch { /* next minute */ } m.emptyLooks = 0; } }
      else m.emptyLooks = 0; // only two empty looks in a row act, so a by-hand reinstall is left alone
      try { writeJsonAtomic(f, m); } catch { /* best effort */ }
      return { restored: false, reason: 'confirmed, still watching' };
    }
    removeTask(ops, m); return { restored: false, reason: 'confirmed' }; // after 6 h the task removes itself
  }
  if (m.rolledBack) { removeTask(ops, m); return { restored: false, reason: 'already rolled back' }; }
  // Once a rollback has begun (the new bridge is stopped and the copy launched), only finish it: confirm the copy runs
  // before the job counts as done (fix 5). There is no returning to "wait" once the new bridge has been stopped.
  if (m.stopped) return finishRollback(markerDir, f, m, now, ops);
  if (now < m.pcDeadline) { m.lastCheckAt = now; try { writeJsonAtomic(f, m); } catch { /* best effort */ } return { restored: false, reason: 'within the PC deadline' }; }

  // From the PC deadline on, two checks decide a rollback:
  //  - PC: the new bridge must be alive (a fresh health file) and connected to the OLD relay. One bad check can be a
  //    sleep or a brief drop, so require several in a row (fix 3), and count anew after a gap that means the minutely
  //    task didn't run at all (a sleep or restart).
  //  - Phone: by the phone deadline a phone must have got a whole answer over either relay (confirm()). A healthy PC
  //    waits until then.
  const gap = m.lastCheckAt ? now - m.lastCheckAt : 0;
  let streak = gap > SLEEP_GAP_MS ? 0 : (m.badStreak || 0);
  let health = null;
  try { health = readJson(path.join(m.dataDir, HEALTH)); } catch { /* none written: the new bridge never came up */ }
  const pcHealthyNow = !!health && (now - (health.at || 0) <= HEALTH_STALE_MS) && health.oldRelay === true;

  let why = m.why;
  if (m.going) { /* a rollback was already decided; only finish it (a late phone answer no longer counts) */ }
  else if (pcHealthyNow) {
    if (now < m.phoneDeadline) { m.badStreak = 0; m.lastCheckAt = now; try { writeJsonAtomic(f, m); } catch { /* best effort */ } return { restored: false, reason: 'PC healthy, waiting for the phone' }; }
    why = 'no phone got a whole answer in time'; // a hard deadline with a healthy PC, not a streak
  } else {
    streak += 1;
    if (streak < BAD_CHECKS_TO_ROLL_BACK) { m.badStreak = streak; m.lastCheckAt = now; try { writeJsonAtomic(f, m); } catch { /* best effort */ } return { restored: false, reason: `PC check failed ${streak}/${BAD_CHECKS_TO_ROLL_BACK}, waiting` }; }
    why = 'the new bridge is not healthy on the PC';
  }

  // Begin the rollback, entirely outside the program folder.
  log(markerDir, 'rolling back: ' + why);
  try {
    // S30: before anything is stopped, make sure machine.json can be read and there is room to write it, and record
    // that we are going back (so a late phone answer no longer flips it). If not, stop nothing and retry next minute.
    const mj0 = path.join(m.dataDir, 'machine.json'), probe = mj0 + '.probe';
    try { readJson(mj0); fs.writeFileSync(probe, ' '.repeat(65536)); fs.rmSync(probe, { force: true }); m.going = true; m.why = why; m.lastCheckAt = now; writeJsonAtomic(f, m); }
    catch (e) { m.going = false; log(markerDir, 'going back has to wait, nothing was stopped: ' + (e && e.code)); return { restored: false, reason: 'incomplete', step: 'not ready' }; }
    // Fix 1: stop the new bridge FIRST, so it can't write machine.json from memory after we restore the relay line.
    ops.stopUnder(m.programDir);
    const left = ops.countUnder ? ops.countUnder(m.programDir) : 0;
    if (left !== 0) { log(markerDir, 'rollback deferred: the program is still running, or could not be checked (' + left + ')'); return { restored: false, reason: 'incomplete', step: 'stop' }; } // fix 2: null (unknown) or >0 → retry

    // Restore the relay lines as a set (S9/S17/S22), never from an empty machine.json.
    const mj = path.join(m.dataDir, 'machine.json');
    let machine;
    try { machine = readJson(mj); } catch { log(markerDir, 'rollback deferred: machine.json unreadable'); return { restored: false, reason: 'incomplete', step: 'machine.json' }; }
    if (machine.relay !== m.relay || machine.relayOld || (Array.isArray(machine.relayConfirmed) && machine.relayConfirmed.length)) {
      machine.relay = m.relay; machine.relayOld = ''; machine.relayConfirmed = [];
      try { writeJsonAtomic(mj, machine); } catch { ops.launch(path.join(m.programDir, m.exeName), ['--startup'], m.dataDir); log(markerDir, 'could not write the relay lines; ran the new version again until the next try'); return { restored: false, reason: 'incomplete', step: 'machine.json' }; }
      log(markerDir, 'relay lines restored');
    }

    // Point "start with Windows" at the rollback copy and launch the old version from it (reading the real data).
    const copyExe = path.join(m.copyDir, m.exeName);
    ops.setAutostart(`"${copyExe}" --startup`);
    ops.launch(copyExe, ['--startup'], m.dataDir);
    m.stopped = true; m.why = why; m.stoppedAt = now;
    try { writeJsonAtomic(f, m); } catch { /* the next run re-enters here; stop is idempotent */ }
    log(markerDir, 'stopped the new version and started the copy; confirming it runs');
  } catch (e) { log(markerDir, 'rollback error (will retry): ' + (e && e.message)); return { restored: false, reason: 'incomplete', step: 'os', error: String(e && e.message || e) }; }
  return { restored: false, reason: 'incomplete', step: 'confirm-start' }; // next run confirms the copy is up (fix 5)
}

// Confirm the old version is really running from the copy before the rollback counts as done (fix 5). If it is not up
// yet, wait; only after RELAUNCH_AFTER_MS try starting it once more, so we never launch two copies at once.
function finishRollback(markerDir, f, m, now, ops) {
  const running = ops.countUnder ? ops.countUnder(m.copyDir) : null;
  if (running === 0 || (running === null && (m.unknown = (m.unknown || 0) + 1) < 10)) { // S28: keep trying while PowerShell can't tell, not "done"
    if (now - (m.stoppedAt || 0) >= RELAUNCH_AFTER_MS) {
      try { ops.launch(path.join(m.copyDir, m.exeName), ['--startup'], m.dataDir); m.stoppedAt = now; try { writeJsonAtomic(f, m); } catch { /* best effort */ } log(markerDir, 'the copy was not running; launched it again'); }
      catch (e) { log(markerDir, 'relaunch error: ' + (e && e.message)); }
    }
    return { restored: false, reason: 'incomplete', step: 'confirm-start' };
  }
  // running > 0 (up), or null (PowerShell couldn't tell): it was launched, so count it done rather than loop forever.
  m.rolledBack = true; m.rolledBackAt = now;
  try { writeJsonAtomic(f, m); } catch { /* best effort */ }
  removeTask(ops, m); // the job is done; the scheduled task removes itself
  log(markerDir, running === null ? 'rolled back (could not verify the copy is running)' : 'rolled back: the previous version is running from the copy');
  return { restored: true, reason: m.why, prevVersion: m.prevVersion, copyDir: m.copyDir, programDir: m.programDir };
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
