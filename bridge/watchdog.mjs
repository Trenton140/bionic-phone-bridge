// B1 change-over watchdog: an unattended upgrade is kept only if the new version proves itself. Before the swap the
// installer backs up the OLD program folder and records the OLD relay address, then arms a deadline. The new bridge
// calls confirm() once a phone got a whole answer from it through a relay, the old or the new one. A supervisor (a one-shot scheduled task the install
// sets up, so it survives the bridge restarting or failing to start) runs check() at the deadline: if still unconfirmed,
// it rolls back.
//
// A rollback restores only the program and the relay address, never the chats, outbox, sent list or paired phones
// (S9): the old version reads the data the new one left, so a message isn't sent twice and a removed phone isn't paired
// again. key.pem and cert.pem never change, so the relay secret and mailbox survive a rollback untouched; they are not
// copied into the backup, so the backup holds no private key, phone list or chats (S5/S6).
//
// This module does the OS-independent file work and decides when to roll back. Stopping the running tray and bridge,
// and the final program-folder swap across a locked node.exe, are Windows steps the supervisor passes in as callbacks
// (stop, swapProgram, restart); without them it falls back to a plain copy, which is what the rehearsal exercises on a
// system where nothing is locked.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const PENDING = 'pending.json';
const POINTER = '.upgrade.json'; // written inside dataDir so the bridge finds its backup without an environment variable (S8)

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const s = path.join(from, name), d = path.join(to, name);
    const st = fs.lstatSync(s);
    if (st.isDirectory()) copyTree(s, d);
    else if (st.isSymbolicLink()) { /* skip links: a backup is plain files */ }
    else { fs.copyFileSync(s, d); try { fs.chmodSync(d, st.mode & 0o777); } catch { /* Windows */ } }
  }
}

// Make `to` an exact copy of `from`, removing anything in `to` that `from` no longer has. Used only for the program
// folder on a rollback, so files the new version added don't linger beside the restored old binary.
function mirrorTree(from, to) {
  copyTree(from, to);
  const keep = new Set(fs.readdirSync(from));
  for (const name of fs.readdirSync(to)) {
    if (!keep.has(name)) fs.rmSync(path.join(to, name), { recursive: true, force: true });
    else if (fs.statSync(path.join(from, name)).isDirectory()) mirrorTree(path.join(from, name), path.join(to, name));
  }
}

const within = (parent, child) => { // is child inside parent (or the same)? used to refuse a backup inside data/program
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));

/**
 * Back up the OLD program folder and record the OLD relay address, then arm the deadline. Call just before the upgrade,
 * while machine.json still holds the old relay.
 * S7: refuses a backup folder inside the data or program folder, or one that already holds a marker, so it can't nest
 *     endlessly or clobber a good backup when the installer is run twice.
 * S5/S6: the data folder must hold key.pem (so a stray path can't be restored over), and the backup is made 0700.
 */
export function armUpgrade({ dataDir, programDir, backupDir, deadlineMs = 10 * 60 * 1000, prevVersion = '', now = Date.now() }) {
  if (!dataDir || !programDir || !backupDir) throw new Error('armUpgrade needs dataDir, programDir and backupDir');
  if (!fs.existsSync(path.join(dataDir, 'key.pem'))) throw new Error('refusing to arm: dataDir has no key.pem');
  if (within(dataDir, backupDir) || within(programDir, backupDir)) throw new Error('refusing a backup folder inside the data or program folder');
  if (fs.existsSync(path.join(backupDir, PENDING)) || fs.existsSync(path.join(backupDir, 'program'))) {
    throw new Error('refusing to overwrite an existing backup; confirm or clear it first');
  }
  fs.mkdirSync(backupDir, { recursive: true });
  try { fs.chmodSync(backupDir, 0o700); } catch { /* Windows: the install places the backup inside the user profile */ }
  mirrorTree(programDir, path.join(backupDir, 'program'));
  let relay = '';
  try { relay = String(readJson(path.join(dataDir, 'machine.json')).relay || ''); } catch { /* no machine.json yet: relay was off */ }
  const marker = { at: now, deadline: now + deadlineMs, confirmed: false, prevVersion, dataDir, programDir, relay };
  fs.writeFileSync(path.join(backupDir, PENDING), JSON.stringify(marker, null, 2));
  fs.writeFileSync(path.join(dataDir, POINTER), JSON.stringify({ backupDir }, null, 2)); // so confirm(dataDir) can find it
  return marker;
}

/**
 * The new version proved itself (a phone got a whole answer through a relay). The bridge calls this with its OWN data
 * folder; the backup is found through the pointer written at arm time, so no environment variable is needed (S8).
 */
export function confirm(dataDir) {
  try {
    const { backupDir } = readJson(path.join(dataDir, POINTER));
    const f = path.join(backupDir, PENDING);
    const m = readJson(f);
    if (!m.confirmed) { m.confirmed = true; m.confirmedAt = Date.now(); fs.writeFileSync(f, JSON.stringify(m, null, 2)); }
    return true;
  } catch { return false; } // no change-over in progress is fine
}

/** True while an upgrade armed for this data folder is still waiting to be confirmed. */
export function pending(dataDir) {
  try {
    const { backupDir } = readJson(path.join(dataDir, POINTER));
    return !readJson(path.join(backupDir, PENDING)).confirmed;
  } catch { return false; }
}

// Restore the old relay address into the current machine.json, changing ONLY that field so the new version's chats,
// outbox, sent list and paired phones are left exactly as they are (S9). Refuses a data folder with no key.pem (S5).
function restoreRelay(dataDir, relay) {
  if (!fs.existsSync(path.join(dataDir, 'key.pem'))) throw new Error('refusing to restore into a data folder with no key.pem');
  const f = path.join(dataDir, 'machine.json');
  let m = {};
  try { m = readJson(f); } catch { /* start from empty if unreadable */ }
  m.relay = relay;
  fs.writeFileSync(f, JSON.stringify(m, null, 2));
}

/**
 * Run by the supervisor at or after the deadline: `node watchdog.mjs check <backupDir>`.
 * - confirmed  -> stand down, delete the backup (no private key or chats are left lying around, S6), exit 0.
 * - unconfirmed, past the deadline -> roll back: stop the services, restore the old relay line and the old program,
 *   restart. The marker and backup are kept until the rollback fully succeeds, so a run interrupted by a locked file
 *   (S4) can be finished by the next run; a half-finished rollback returns restored:false with reason 'incomplete'.
 * stop(), swapProgram(fromDir, toDir) and restart() are OS steps the supervisor supplies; without swapProgram the
 * program is mirrored in place (fine where nothing is locked, e.g. the rehearsal).
 */
export function check({ backupDir, now = Date.now(), stop = null, swapProgram = null, restart = null } = {}) {
  const f = path.join(backupDir, PENDING);
  let m;
  try { m = readJson(f); } catch { return { restored: false, reason: 'nothing pending' }; }
  if (m.confirmed) { fs.rmSync(backupDir, { recursive: true, force: true }); try { fs.rmSync(path.join(m.dataDir, POINTER), { force: true }); } catch { /* ignore */ } return { restored: false, reason: 'confirmed' }; }
  if (now < m.deadline) return { restored: false, reason: 'within the deadline' };

  // Unconfirmed past the deadline: roll back.
  if (stop) try { stop(m); } catch { return { restored: false, reason: 'incomplete', step: 'stop' }; } // services must be gone before files move
  try { restoreRelay(m.dataDir, m.relay); } catch (e) { return { restored: false, reason: 'incomplete', step: 'relay', error: String(e.message || e) }; }
  const backupProgram = path.join(backupDir, 'program');
  if (fs.existsSync(backupProgram) && m.programDir) {
    try {
      if (swapProgram) swapProgram(backupProgram, m.programDir); // OS handles a locked node.exe by rename/retry
      else mirrorTree(backupProgram, m.programDir);
    } catch (e) { return { restored: false, reason: 'incomplete', step: 'program', error: String(e.message || e) }; }
  }
  // Only now that every step has succeeded do we clear the marker and backup, so an interrupted run can be retried.
  fs.rmSync(backupDir, { recursive: true, force: true });
  try { fs.rmSync(path.join(m.dataDir, POINTER), { force: true }); } catch { /* ignore */ }
  if (restart) try { restart(m); } catch { /* the supervisor logs its own restart failure */ }
  return { restored: true, reason: 'unconfirmed past the deadline', prevVersion: m.prevVersion };
}

// Supervisor entry point. Distinct exit codes let the scheduled task tell the cases apart, and it never exits 0 in
// silence when it did nothing (S2): 10 rolled back, 0 stood down (confirmed or too early), 3 no marker, 11 incomplete.
function isMain() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === url.fileURLToPath(import.meta.url); } // works with spaces and on Windows, unlike a file:// string compare
  catch { return false; }
}
if (isMain() && process.argv[2] === 'check') {
  const backupDir = process.argv[3];
  if (!backupDir) { console.error('usage: node watchdog.mjs check <backupDir>'); process.exit(2); }
  const r = check({ backupDir });
  console.log(JSON.stringify(r));
  if (r.restored) process.exit(10);
  if (r.reason === 'nothing pending') { console.error('watchdog: no upgrade marker at ' + backupDir); process.exit(3); }
  if (r.reason === 'incomplete') process.exit(11);
  process.exit(0);
}
