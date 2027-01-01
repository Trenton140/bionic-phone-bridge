// Tests for the change-over watchdog (bridge/watchdog.mjs). The rollback never touches the program folder: it stops
// what runs there, restores the relay line, re-points "start with Windows" and launches the old copy. Two checks decide
// a rollback: the PC must be healthy (a fresh health file, connected to the old relay) from 10 min on, and a phone must
// confirm by 90 min. These tests drive that with mock OS steps (the real stop/Run-key/launch are proven on the Windows
// CI against real processes). Covered: S17 (machine.json), S19 (no data in the copy), S7 (unsafe folders), the two
// checks, resumability (S4), delete-nothing, idempotence, and S2 (runs from a path with a space).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { armUpgrade, check, confirm, pcHealthy, pending } from './watchdog.mjs';

const WATCHDOG = path.join(import.meta.dirname, 'watchdog.mjs');
const profileDir = () => fs.mkdtempSync(path.join(os.homedir(), 'wd-profile-')); // inside the user profile, as arm requires
const PAST = 10000; // ms past arm: beyond both the 1s PC and 5s phone deadlines used below

function scene({ relay = 'wss://old.example' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-'));
  const dataDir = path.join(root, 'data'), programDir = path.join(root, 'program');
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(programDir, { recursive: true });
  if (relay !== null) fs.writeFileSync(path.join(dataDir, 'machine.json'), JSON.stringify({ relay, name: 'PC' }));
  fs.writeFileSync(path.join(dataDir, 'phones.json'), '["old-phone"]');
  fs.writeFileSync(path.join(programDir, 'BionicPhoneBridge.exe'), 'v4.8-exe');
  fs.mkdirSync(path.join(programDir, 'node')); fs.writeFileSync(path.join(programDir, 'node', 'node.exe'), 'NODE');
  const nodeExe = path.join(root, 'node.exe'); fs.writeFileSync(nodeExe, 'NODE');
  return { root, dataDir, programDir, copyDir: profileDir(), supervisorDir: profileDir(), nodeExe };
}
function mockOps(left = 0) {
  const calls = [];
  return { calls, _left: left, stopUnder(d) { calls.push(['stop', d]); }, countUnder() { return this._left; }, setAutostart(c) { calls.push(['autostart', c]); }, launch(e, a, dd) { calls.push(['launch', e, a, dd]); } };
}
const arm = s => armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, copyDir: s.copyDir, supervisorDir: s.supervisorDir, nodeExe: s.nodeExe, pcDeadlineMs: 1000, phoneDeadlineMs: 5000, prevVersion: '4.8' });
const setHealthy = s => fs.writeFileSync(path.join(s.dataDir, '.upgrade-health.json'), JSON.stringify({ at: Date.now() + PAST, oldRelay: true })); // fresh relative to the PAST check time
const newRelayInstalled = s => fs.writeFileSync(path.join(s.dataDir, 'machine.json'), JSON.stringify({ relay: 'wss://new.example', relayOld: 'wss://old.example', relayConfirmed: ['p1'], name: 'PC' }));

test('S17: arming is refused when machine.json has no relay or cannot be read', () => {
  const a = scene({ relay: null }); fs.writeFileSync(path.join(a.dataDir, 'machine.json'), JSON.stringify({ name: 'PC' }));
  assert.throws(() => arm(a), /no relay/);
  const b = scene({ relay: null }); fs.writeFileSync(path.join(b.dataDir, 'machine.json'), '{ not json');
  assert.throws(() => arm(b), /unreadable/);
});

test('S7: arming refuses a non-empty folder, one outside the profile, or one inside data/program', () => {
  const s = scene(); fs.writeFileSync(path.join(s.copyDir, 'stuff'), 'x');
  assert.throws(() => arm(s), /already has something/);
  const s2 = scene(); s2.copyDir = path.join(os.tmpdir(), 'outside-profile-' + Date.now());
  assert.throws(() => arm(s2), /outside the user profile/);
  const s3 = scene(); s3.supervisorDir = path.join(s3.programDir, 'sup');
  assert.throws(() => arm(s3), /inside the data or program folder/);
});

test('S19: the copy holds the program but no data folder; the supervisor gets its own watchdog and node', () => {
  const s = scene();
  fs.mkdirSync(path.join(s.programDir, 'data')); fs.writeFileSync(path.join(s.programDir, 'data', 'secret.pem'), 'SECRET');
  arm(s);
  assert.equal(fs.readFileSync(path.join(s.copyDir, 'BionicPhoneBridge.exe'), 'utf8'), 'v4.8-exe');
  assert.equal(fs.existsSync(path.join(s.copyDir, 'data')), false, 'no data folder copied (S19)');
  assert.equal(fs.existsSync(path.join(s.supervisorDir, 'watchdog.mjs')), true);
  assert.equal(fs.existsSync(path.join(s.supervisorDir, 'node.exe')), true);
});

test('S8 + delete-nothing: a phone confirming makes check stand down and remove nothing', () => {
  const s = scene(); arm(s);
  assert.equal(pending(s.dataDir), true);
  assert.equal(confirm(s.dataDir), true);
  assert.equal(pending(s.dataDir), false);
  const ops = mockOps();
  const r = check({ markerDir: s.supervisorDir, now: Date.now() + PAST, ops });
  assert.equal(r.reason, 'confirmed');
  assert.deepEqual(ops.calls, []);
  assert.equal(fs.existsSync(s.copyDir), true, 'the copy is left for the user to clear at home');
  assert.equal(fs.existsSync(s.supervisorDir), true);
});

test('before the PC deadline, nothing happens', () => {
  const s = scene(); arm(s);
  const ops = mockOps();
  assert.equal(check({ markerDir: s.supervisorDir, now: Date.now(), ops }).reason, 'within the PC deadline');
  assert.deepEqual(ops.calls, []);
});

test('PC check: an unhealthy new bridge rolls back at once, before the phone deadline', () => {
  const s = scene(); arm(s); newRelayInstalled(s); // no health file written: the new bridge never came up
  const ops = mockOps();
  const r = check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops }); // past the 1s PC deadline, before the 5s phone one
  assert.equal(r.restored, true);
  assert.match(r.reason, /not healthy on the PC/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dataDir, 'machine.json'), 'utf8')).relay, 'wss://old.example');
  assert.deepEqual(ops.calls[0], ['stop', s.programDir]);
});

test('PC check requires a FRESH health file that says the old relay is connected', () => {
  for (const health of [{ at: Date.now() - 5 * 60 * 1000, oldRelay: true }, { at: Date.now() + PAST, oldRelay: false }]) {
    const s = scene(); arm(s); newRelayInstalled(s);
    fs.writeFileSync(path.join(s.dataDir, '.upgrade-health.json'), JSON.stringify(health));
    const r = check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops: mockOps() });
    assert.equal(r.restored, true, 'a stale health file, or one without the old relay, is not healthy');
  }
});

test('PC healthy but no phone yet: wait until the phone deadline, then roll back', () => {
  const s = scene(); arm(s); newRelayInstalled(s); setHealthy(s);
  let r = check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops: mockOps() }); // past PC, before phone
  assert.equal(r.restored, false);
  assert.equal(r.reason, 'PC healthy, waiting for the phone');
  const ops = mockOps();
  r = check({ markerDir: s.supervisorDir, now: Date.now() + PAST, ops }); // past the phone deadline, still no confirm
  assert.equal(r.restored, true);
  assert.match(r.reason, /no phone reached/);
  const machine = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'machine.json'), 'utf8'));
  assert.equal(machine.relay, 'wss://old.example', 'the old relay is restored');
  assert.equal(machine.relayOld, '', 'relayOld is cleared (S22)');
  assert.deepEqual(machine.relayConfirmed, [], 'relayConfirmed is cleared (S22)');
  assert.equal(fs.readFileSync(path.join(s.programDir, 'BionicPhoneBridge.exe'), 'utf8'), 'v4.8-exe', 'the program folder is never restored over');
  assert.equal(ops.calls[1][0], 'autostart');
  assert.ok(ops.calls[1][1].includes(s.copyDir) && /--startup"?$/.test(ops.calls[1][1]));
  assert.deepEqual(ops.calls[2], ['launch', path.join(s.copyDir, 'BionicPhoneBridge.exe'), ['--startup'], s.dataDir]);
});

test('S17 on rollback: an unreadable machine.json defers instead of starting from an empty one', () => {
  const s = scene(); arm(s);
  fs.writeFileSync(path.join(s.dataDir, 'machine.json'), '{ broken'); // unhealthy (no health) AND unreadable machine.json
  const ops = mockOps();
  const r = check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops });
  assert.equal(r.reason, 'incomplete');
  assert.equal(r.step, 'machine.json');
  assert.deepEqual(ops.calls, [], 'nothing is stopped or launched until the relay can be restored');
});

test('S4: a rollback that cannot stop the program yet is retried and finished next run', () => {
  const s = scene(); arm(s); newRelayInstalled(s);
  const stuck = mockOps(1);
  let r = check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops: stuck });
  assert.equal(r.reason, 'incomplete');
  assert.equal(r.step, 'stop');
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dataDir, 'machine.json'), 'utf8')).relay, 'wss://old.example', 'relay already restored');
  assert.equal(pending(s.dataDir), true);
  const freed = mockOps(0);
  r = check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops: freed });
  assert.equal(r.restored, true);
  assert.ok(freed.calls.some(c => c[0] === 'launch'));
});

test('idempotent: once rolled back, a later run stands down', () => {
  const s = scene(); arm(s); newRelayInstalled(s);
  assert.equal(check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops: mockOps() }).restored, true);
  const again = mockOps();
  assert.equal(check({ markerDir: s.supervisorDir, now: Date.now() + PAST, ops: again }).reason, 'already rolled back');
  assert.deepEqual(again.calls, []);
});

test('S2: the command line runs from a path with a space (no marker exits 3)', () => {
  const spaced = fs.mkdtempSync(path.join(os.tmpdir(), 'Bionic Phone '));
  const wd = path.join(spaced, 'watchdog.mjs'); fs.copyFileSync(WATCHDOG, wd);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-'));
  let code = 0;
  try { execFileSync(process.execPath, [wd, 'check', empty], { stdio: 'pipe' }); } catch (e) { code = e.status; }
  assert.equal(code, 3);
});

test('pcHealthy writes a fresh health file the supervisor can read', () => {
  const s = scene(); arm(s);
  assert.equal(pcHealthy(s.dataDir, { oldRelay: true }), true);
  const h = JSON.parse(fs.readFileSync(path.join(s.dataDir, '.upgrade-health.json'), 'utf8'));
  assert.equal(h.oldRelay, true);
  assert.ok(Date.now() - h.at < 5000);
});
