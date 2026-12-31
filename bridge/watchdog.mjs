// B1 change-over watchdog: an unattended upgrade is only kept if the new version proves itself. Before the swap we
// back up the whole data folder (key.pem and cert.pem included, so the relay secret and mailbox survive a rollback)
// and the old program folder, and write a pending marker with a deadline. The new bridge calls confirm() once a phone
// got a whole answer from it through a relay, the old one or the new one. A separate supervisor (set up by the install, so it survives the bridge
// restarting or failing to start) runs check() at the deadline: if still unconfirmed, it restores the backup.
//
// This module does the file-level backup/confirm/restore, which is the same on every OS and is what the rehearsal
// exercises. Starting the supervisor on a schedule, and restarting the service after a restore, are the OS-specific
// steps the install plan sets up (on Windows, a one-shot Task Scheduler task at the deadline).
import fs from 'node:fs';
import path from 'node:path';

const PENDING = 'pending.json';

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const s = path.join(from, name), d = path.join(to, name);
    const st = fs.statSync(s);
    if (st.isDirectory()) copyTree(s, d);
    else { fs.copyFileSync(s, d); fs.chmodSync(d, st.mode & 0o777); } // keep key.pem's 0600
  }
}

// Make `to` an exact copy of `from`: copy everything over, then remove anything in `to` that `from` no longer has.
// Used for a rollback, so files the new version added don't linger and confuse the restored old version.
function mirrorTree(from, to) {
  copyTree(from, to);
  const keep = new Set(fs.readdirSync(from));
  for (const name of fs.readdirSync(to)) {
    if (!keep.has(name)) fs.rmSync(path.join(to, name), { recursive: true, force: true });
    else if (fs.statSync(path.join(from, name)).isDirectory()) mirrorTree(path.join(from, name), path.join(to, name));
  }
}

/** Back up the data (and, if given, the program) folder and arm the deadline. Call this just before the upgrade. */
export function armUpgrade({ dataDir, programDir = '', backupDir, deadlineMs = 10 * 60 * 1000, prevVersion = '', now = Date.now() }) {
  fs.mkdirSync(backupDir, { recursive: true });
  copyTree(dataDir, path.join(backupDir, 'data'));
  if (programDir) copyTree(programDir, path.join(backupDir, 'program'));
  const marker = { at: now, deadline: now + deadlineMs, confirmed: false, prevVersion, dataDir, programDir };
  fs.writeFileSync(path.join(backupDir, PENDING), JSON.stringify(marker, null, 2));
  return marker;
}

/** The new version proved itself (a phone got a whole answer through a relay). Persist it so the supervisor stands down. */
export function confirm(backupDir) {
  try {
    const f = path.join(backupDir, PENDING);
    const m = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (m.confirmed) return true;
    m.confirmed = true; m.confirmedAt = Date.now();
    fs.writeFileSync(f, JSON.stringify(m, null, 2));
    return true;
  } catch { return false; } // nothing pending (no change-over in progress) is fine
}

/** True while an upgrade is still waiting to be confirmed. */
export function pending(backupDir) {
  try { return !JSON.parse(fs.readFileSync(path.join(backupDir, PENDING), 'utf8')).confirmed; } catch { return false; }
}

/**
 * Run by the supervisor at (or after) the deadline. If the upgrade is still unconfirmed, restore the backed-up data
 * (and program, if it was backed up) and return { restored: true }. Otherwise clear the marker and return
 * { restored: false }. `restart` is an optional callback for the OS step of relaunching the restored bridge.
 */
export function check({ backupDir, now = Date.now(), restart = null } = {}) {
  const f = path.join(backupDir, PENDING);
  let m;
  try { m = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return { restored: false, reason: 'nothing pending' }; }
  if (m.confirmed) { fs.rmSync(f, { force: true }); return { restored: false, reason: 'confirmed' }; }
  if (now < m.deadline) return { restored: false, reason: 'still within the deadline' };
  // Unconfirmed past the deadline: roll back. A rollback would otherwise clobber any chats, settings or pairings the
  // new version wrote after the backup, so set the current data aside first (recoverable), never silently destroyed.
  // Then mirror the backup so the data (key.pem/cert.pem included) and program match the old version exactly.
  const supersededTo = path.join(backupDir, 'superseded-' + now);
  copyTree(m.dataDir, path.join(supersededTo, 'data'));
  mirrorTree(path.join(backupDir, 'data'), m.dataDir);
  if (m.programDir && fs.existsSync(path.join(backupDir, 'program'))) mirrorTree(path.join(backupDir, 'program'), m.programDir);
  fs.rmSync(f, { force: true });
  if (restart) try { restart(m); } catch { /* the supervisor logs its own failure */ }
  // supersededTo holds whatever the new version wrote after the backup; the supervisor reports it so nothing is lost silently.
  return { restored: true, reason: 'unconfirmed past the deadline', prevVersion: m.prevVersion, supersededTo };
}

// Supervisor entry point: `node watchdog.mjs check <backupDir>` — what the scheduled task runs at the deadline.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}` && process.argv[2] === 'check') {
  const r = check({ backupDir: process.argv[3] });
  console.log(JSON.stringify(r));
  process.exit(r.restored ? 10 : 0); // exit 10 lets the scheduled task's next step relaunch the restored service
}
