// Tests for the change-over watchdog (bridge/watchdog.mjs): the rollback restores only the program and the relay line,
// leaves the new version's data in place (S9), finds its marker without an environment variable (S8), refuses unsafe
// backup locations (S5/S7), can be resumed after a locked-file failure (S4), and actually runs from its command line
// on a path with a space (S2). The Windows-only steps (stopping the services, swapping a locked node.exe) are supplied
// as callbacks and are not exercised here; this proves the OS-independent logic.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { armUpgrade, check, confirm, pending } from './watchdog.mjs';

const WATCHDOG = path.join(import.meta.dirname, 'watchdog.mjs');

function scene() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-'));
  const dataDir = path.join(root, 'data'), programDir = path.join(root, 'program'), backupDir = path.join(root, 'backup');
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(programDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'key.pem'), 'KEY'); fs.chmodSync(path.join(dataDir, 'key.pem'), 0o600);
  fs.writeFileSync(path.join(dataDir, 'cert.pem'), 'CERT');
  fs.writeFileSync(path.join(dataDir, 'machine.json'), JSON.stringify({ relay: 'wss://old.example', name: 'PC' }));
  fs.writeFileSync(path.join(dataDir, 'phones.json'), '["old-phone"]');
  fs.writeFileSync(path.join(programDir, 'app.js'), 'v4.8');
  return { root, dataDir, programDir, backupDir };
}
// Pretend the new version installed: change the relay, add fields, and rewrite the data the old version must not lose.
function installNewVersion(s) {
  fs.writeFileSync(path.join(s.dataDir, 'machine.json'), JSON.stringify({ relay: 'wss://new.example', relayOld: 'wss://old.example', name: 'PC' }));
  fs.writeFileSync(path.join(s.dataDir, 'phones.json'), '["old-phone","new-phone"]');
  fs.writeFileSync(path.join(s.dataDir, 'sent.json'), '["msg-after-backup"]');
  fs.writeFileSync(path.join(s.programDir, 'app.js'), 'v4.9');
  fs.writeFileSync(path.join(s.programDir, 'added.js'), 'new');
}

test('S7: a backup folder inside the data or program folder is refused', () => {
  const s = scene();
  assert.throws(() => armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, backupDir: path.join(s.dataDir, 'backup') }), /inside the data or program/);
});

test('S5: arming is refused when the data folder has no key.pem', () => {
  const s = scene();
  fs.rmSync(path.join(s.dataDir, 'key.pem'));
  assert.throws(() => armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, backupDir: s.backupDir }), /key\.pem/);
});

test('S7: arming twice does not overwrite a good backup', () => {
  const s = scene();
  armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, backupDir: s.backupDir });
  assert.throws(() => armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, backupDir: s.backupDir }), /existing backup/);
});

test('S8: the bridge confirms through its own data folder, with no environment variable, and the backup is then cleared', () => {
  const s = scene();
  armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, backupDir: s.backupDir, deadlineMs: 1000 });
  assert.equal(pending(s.dataDir), true);
  assert.equal(confirm(s.dataDir), true); // finds the backup via the pointer in dataDir
  assert.equal(pending(s.dataDir), false);
  const r = check({ backupDir: s.backupDir, now: Date.now() + 10000 }); // the supervisor still fires at the deadline
  assert.equal(r.restored, false);
  assert.equal(r.reason, 'confirmed');
  assert.equal(fs.existsSync(s.backupDir), false, 'the backup (no key, phones or chats left behind) is deleted once confirmed');
});

test('S9: a rollback restores the program and the old relay but keeps the new version\'s data', () => {
  const s = scene();
  armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, backupDir: s.backupDir, deadlineMs: 1000, prevVersion: '4.8' });
  installNewVersion(s);
  const r = check({ backupDir: s.backupDir, now: Date.now() + 10000 });
  assert.equal(r.restored, true);
  assert.equal(r.prevVersion, '4.8');
  const machine = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'machine.json'), 'utf8'));
  assert.equal(machine.relay, 'wss://old.example', 'the old relay address is restored');
  assert.equal(machine.relayOld, 'wss://old.example', 'other machine.json fields are left as the new version wrote them');
  assert.equal(fs.readFileSync(path.join(s.dataDir, 'phones.json'), 'utf8'), '["old-phone","new-phone"]', 'paired phones are not rolled back (no removed phone re-paired)');
  assert.equal(fs.readFileSync(path.join(s.dataDir, 'sent.json'), 'utf8'), '["msg-after-backup"]', 'the sent list is not rolled back (no message sent twice)');
  assert.equal(fs.readFileSync(path.join(s.programDir, 'app.js'), 'utf8'), 'v4.8', 'the old program is restored');
  assert.equal(fs.existsSync(path.join(s.programDir, 'added.js')), false, 'files the new version added are gone');
  assert.equal(fs.readFileSync(path.join(s.dataDir, 'key.pem'), 'utf8'), 'KEY', 'key.pem is untouched');
});

test('before the deadline nothing is restored', () => {
  const s = scene();
  armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, backupDir: s.backupDir, deadlineMs: 60000 });
  installNewVersion(s);
  const r = check({ backupDir: s.backupDir, now: Date.now() });
  assert.equal(r.restored, false);
  assert.equal(r.reason, 'within the deadline');
  assert.equal(fs.existsSync(path.join(s.backupDir, 'pending.json')), true, 'the marker is kept');
});

test('S4: a rollback interrupted by a locked file keeps the marker and is finished by the next run', () => {
  const s = scene();
  armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, backupDir: s.backupDir, deadlineMs: 1000 });
  installNewVersion(s);
  const past = Date.now() + 10000;
  let first = check({ backupDir: s.backupDir, now: past, swapProgram: () => { throw new Error('program is locked'); } });
  assert.equal(first.restored, false);
  assert.equal(first.reason, 'incomplete');
  assert.equal(first.step, 'program');
  assert.equal(fs.existsSync(path.join(s.backupDir, 'pending.json')), true, 'the marker is kept so a second run can finish');
  // The relay line was already restored; the next run (services now stopped) completes the program swap.
  const second = check({ backupDir: s.backupDir, now: past });
  assert.equal(second.restored, true);
  assert.equal(fs.readFileSync(path.join(s.programDir, 'app.js'), 'utf8'), 'v4.8');
});

test('S2: the command line runs the check even from a path with a space', () => {
  // A folder with a space, where the old `file://${argv[1]}` compare was never equal, so the check ran silently as a no-op.
  const spaced = fs.mkdtempSync(path.join(os.tmpdir(), 'Bionic Phone ')); // note the space
  const wd = path.join(spaced, 'watchdog.mjs');
  fs.copyFileSync(WATCHDOG, wd);

  // No marker: it must say so and exit non-zero, not exit 0 in silence.
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-'));
  let code = 0;
  try { execFileSync(process.execPath, [wd, 'check', empty], { stdio: 'pipe' }); } catch (e) { code = e.status; }
  assert.equal(code, 3, 'no marker exits 3');

  // An armed, expired, unconfirmed upgrade: the command actually rolls back and exits 10.
  const s = scene();
  armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, backupDir: s.backupDir, deadlineMs: -1 }); // already past
  installNewVersion(s);
  let out = '', code2 = 0;
  try { out = execFileSync(process.execPath, [wd, 'check', s.backupDir], { stdio: 'pipe' }).toString(); } catch (e) { code2 = e.status; out = (e.stdout || '').toString(); } // a non-zero exit throws; its stdout is on the error
  assert.equal(code2, 10, 'an expired, unconfirmed upgrade rolls back and exits 10');
  assert.match(out, /"restored":true/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dataDir, 'machine.json'), 'utf8')).relay, 'wss://old.example');
});
