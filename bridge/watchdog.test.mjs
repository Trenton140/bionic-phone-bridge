// Tests for the change-over watchdog (bridge/watchdog.mjs). The rollback never touches the program folder: from the PC
// deadline it needs several bad health checks in a row (not one), then it stops what runs out of the program folder,
// restores the relay lines, re-points "start with Windows", launches the old copy, and only counts as done once the
// copy is really running. Driven here with mock OS steps (the real stop/Run-key/launch are proven on the Windows CI).
// Covers S17, S19, S7, the two checks, the streak, resumability (S4), delete-nothing, idempotence, S22, and S2.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { armUpgrade, cancelUpgrade, check, confirm, pcHealthy, pending, TASK_NAME } from './watchdog.mjs';

const WATCHDOG = path.join(import.meta.dirname, 'watchdog.mjs');
const profileDir = () => fs.mkdtempSync(path.join(os.homedir(), 'wd-profile-'));
const PAST = 10000;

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
// A stateful mock: stopUnder empties the program folder (unless stubborn), launch makes the copy "run". countUnder can
// be made to return null (PowerShell failed) for the program folder.
function mockOps(s, { program = 0, stubborn = false, programNull = false } = {}) {
  const calls = [], state = { program, copy: 0 };
  const isCopy = d => s && path.resolve(d) === path.resolve(s.copyDir);
  return {
    calls, state,
    stopUnder(d) { calls.push(['stop', d]); if (!stubborn) state.program = 0; },
    countUnder(d) { return isCopy(d) ? state.copy : (programNull ? null : state.program); },
    setAutostart(c) { calls.push(['autostart', c]); },
    launch(e, a, dd) { calls.push(['launch', e, a, dd]); state.copy = 1; },
  };
}
const terminal = r => r.restored || ['confirmed', 'already rolled back', 'within the PC deadline', 'PC healthy, waiting for the phone'].includes(r.reason);
function runToEnd(markerDir, now, ops, max = 20) { let r; for (let i = 0; i < max; i++) { r = check({ markerDir, now, ops }); if (terminal(r)) break; } return r; }

const arm = s => armUpgrade({ dataDir: s.dataDir, programDir: s.programDir, copyDir: s.copyDir, supervisorDir: s.supervisorDir, nodeExe: s.nodeExe, pcDeadlineMs: 1000, phoneDeadlineMs: 5000, prevVersion: '4.8' });
const setHealthy = s => fs.writeFileSync(path.join(s.dataDir, '.upgrade-health.json'), JSON.stringify({ at: Date.now() + PAST, oldRelay: true }));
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
  const s2 = scene(); s2.copyDir = path.join(path.parse(os.homedir()).root, 'outside-profile-' + Date.now()) /* on Windows the temp folder is inside the profile. Nothing is made there: it is refused first */;
  assert.throws(() => arm(s2), /outside the user profile/);
  const s3 = scene(); s3.supervisorDir = path.join(s3.programDir, 'sup');
  assert.throws(() => arm(s3), /inside the data or program folder/);
});

test('S19: the copy holds the program but not the program\'s own bridge/data; any other "data" is kept', () => {
  const s = scene();
  fs.mkdirSync(path.join(s.programDir, 'bridge')); fs.mkdirSync(path.join(s.programDir, 'bridge', 'data'));
  fs.writeFileSync(path.join(s.programDir, 'bridge', 'data', 'secret.pem'), 'SECRET');
  fs.mkdirSync(path.join(s.programDir, 'assets', 'data'), { recursive: true }); fs.writeFileSync(path.join(s.programDir, 'assets', 'data', 'keep.txt'), 'keep');
  arm(s);
  assert.equal(fs.existsSync(path.join(s.copyDir, 'bridge', 'data')), false, 'the program\'s own data is not copied (S19)');
  assert.equal(fs.existsSync(path.join(s.copyDir, 'assets', 'data', 'keep.txt')), true, 'an unrelated "data" folder is kept');
  assert.equal(fs.existsSync(path.join(s.supervisorDir, 'watchdog.mjs')), true);
  assert.equal(fs.existsSync(path.join(s.supervisorDir, 'node.exe')), true);
});

test('S8 + delete-nothing: a phone confirming makes check stand down and remove nothing', () => {
  const s = scene(); arm(s);
  assert.equal(pending(s.dataDir), true);
  assert.equal(confirm(s.dataDir), true);
  assert.equal(pending(s.dataDir), false);
  const ops = mockOps(s);
  const r = check({ markerDir: s.supervisorDir, now: Date.now() + PAST, ops });
  assert.equal(r.reason, 'confirmed, still watching'); // S31: keep watching for 6 h, delete nothing, stop nothing
  assert.deepEqual(ops.calls, []);
  assert.equal(fs.existsSync(s.copyDir), true);
  assert.equal(fs.existsSync(s.supervisorDir), true);
});

test('before the PC deadline, nothing happens', () => {
  const s = scene(); arm(s);
  const ops = mockOps(s);
  assert.equal(check({ markerDir: s.supervisorDir, now: Date.now(), ops }).reason, 'within the PC deadline');
  assert.deepEqual(ops.calls, []);
});

test('fix 3: one bad health check does not roll back; it takes several in a row', () => {
  const s = scene(); arm(s); newRelayInstalled(s); // no health file -> unhealthy
  const ops = mockOps(s);
  const r = check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops });
  assert.equal(r.restored, false);
  assert.match(r.reason, /PC check failed 1\//);
  assert.deepEqual(ops.calls, [], 'nothing is stopped on the first bad check');
});

test('fix 3: a gap between checks (a sleep or restart) starts the count over', () => {
  const s = scene(); arm(s); newRelayInstalled(s);
  const f = path.join(s.supervisorDir, 'pending.json');
  const m = JSON.parse(fs.readFileSync(f, 'utf8')); m.badStreak = 2; m.lastCheckAt = Date.now() - 20 * 60 * 1000; fs.writeFileSync(f, JSON.stringify(m));
  const r = check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops: mockOps(s) });
  assert.match(r.reason, /PC check failed 1\//, 'the long gap reset the streak to 1');
});

test('PC check: enough bad checks in a row roll back, stop the program, and confirm the copy runs', () => {
  const s = scene(); arm(s); newRelayInstalled(s);
  const ops = mockOps(s, { program: 1 }); // the new bridge is running out of the program folder
  const r = runToEnd(s.supervisorDir, Date.now() + 2000, ops); // before the phone deadline: this is the PC check
  assert.equal(r.restored, true);
  assert.match(r.reason, /not healthy on the PC/);
  assert.equal(ops.state.program, 0, 'the new version was stopped');
  assert.equal(ops.state.copy, 1, 'the old copy is running');
  const machine = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'machine.json'), 'utf8'));
  assert.equal(machine.relay, 'wss://old.example');
  assert.equal(machine.relayOld, '', 'relayOld cleared (S22)');
  assert.deepEqual(machine.relayConfirmed, [], 'relayConfirmed cleared (S22)');
  assert.equal(fs.readFileSync(path.join(s.programDir, 'BionicPhoneBridge.exe'), 'utf8'), 'v4.8-exe', 'the program folder was never touched');
  const order = ops.calls.map(c => c[0]);
  assert.ok(order.indexOf('stop') < order.indexOf('autostart'), 'stop happens before the relay/start-up changes (fix 1)');
  assert.ok(ops.calls.find(c => c[0] === 'autostart')[1].includes(s.copyDir));
  assert.deepEqual(ops.calls.find(c => c[0] === 'launch'), ['launch', path.join(s.copyDir, 'BionicPhoneBridge.exe'), ['--startup'], s.dataDir]);
});

test('fix 1: the relay line is written only after the new bridge is stopped', () => {
  const s = scene(); arm(s); newRelayInstalled(s);
  // a stubborn process that never stops: the relay must NOT be reverted while it is still running
  const ops = mockOps(s, { program: 1, stubborn: true });
  const r = runToEnd(s.supervisorDir, Date.now() + 2000, ops);
  assert.equal(r.reason, 'incomplete');
  assert.equal(r.step, 'stop');
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dataDir, 'machine.json'), 'utf8')).relay, 'wss://new.example', 'the relay is left alone until the new bridge is gone');
});

test('fix 2: when the process count cannot be read, the rollback waits rather than assume the program is gone', () => {
  const s = scene(); arm(s); newRelayInstalled(s);
  const ops = mockOps(s, { program: 1, stubborn: true, programNull: true });
  const r = runToEnd(s.supervisorDir, Date.now() + 2000, ops);
  assert.equal(r.reason, 'incomplete');
  assert.equal(r.step, 'stop');
});

test('PC healthy but no phone yet: wait until the phone deadline, then roll back', () => {
  const s = scene(); arm(s); newRelayInstalled(s); setHealthy(s);
  assert.equal(check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops: mockOps(s) }).reason, 'PC healthy, waiting for the phone');
  const ops = mockOps(s, { program: 1 });
  const r = runToEnd(s.supervisorDir, Date.now() + PAST, ops); // past the phone deadline, still no confirm
  assert.equal(r.restored, true);
  assert.match(r.reason, /no phone/);
  assert.equal(ops.state.program, 0);
  assert.equal(ops.state.copy, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dataDir, 'machine.json'), 'utf8')).relay, 'wss://old.example');
});

test('S17 on rollback: an unreadable machine.json defers instead of starting from an empty one', () => {
  const s = scene(); arm(s);
  fs.writeFileSync(path.join(s.dataDir, 'machine.json'), '{ broken'); // unhealthy AND unreadable
  const ops = mockOps(s);
  const r = runToEnd(s.supervisorDir, Date.now() + 2000, ops);
  assert.equal(r.reason, 'incomplete');
  assert.equal(r.step, 'not ready'); // S30 gate: an unreadable machine.json defers BEFORE anything is stopped
  assert.ok(!ops.calls.some(c => c[0] === 'stop' || c[0] === 'launch'), 'nothing is stopped or launched until machine.json can be read');
});

test('fix 5: the rollback is not done until the copy is confirmed running', () => {
  const s = scene(); arm(s); newRelayInstalled(s);
  const ops = mockOps(s, { program: 1 });
  // drive past the streak and the stop, but make the copy look not-yet-running by overriding countUnder for the copy
  ops.state.copy = 0;
  const realLaunch = ops.launch; ops.launch = (e, a, d) => { ops.calls.push(['launch', e, a, d]); /* copy does NOT come up */ };
  let r; for (let i = 0; i < 6; i++) { r = check({ markerDir: s.supervisorDir, now: Date.now() + 2000, ops }); }
  assert.equal(r.restored, false);
  assert.equal(r.step, 'confirm-start', 'it keeps waiting for the copy to come up');
});

test('idempotent: once rolled back, a later run stands down', () => {
  const s = scene(); arm(s); newRelayInstalled(s);
  const ops = mockOps(s, { program: 1 });
  assert.equal(runToEnd(s.supervisorDir, Date.now() + 2000, ops).restored, true);
  const again = mockOps(s, { program: 1 });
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

test('S31: after a confirm the task keeps watching for 6 h, restarts the new version on two empty looks, then removes itself', () => {
  const s = scene(); arm(s); confirm(s.dataDir);
  const removed = [], launched = [];
  const ops = { ...mockOps(s, { program: 0 }), removeTask: t => removed.push(t), launch: (...a) => launched.push(a) };
  const at = t => check({ markerDir: s.supervisorDir, now: t, ops });
  const t0 = Date.now();
  assert.equal(at(t0 + 1000).reason, 'confirmed, still watching');
  assert.deepEqual(launched, [], 'one empty look does not restart anything');
  assert.equal(at(t0 + 2000).reason, 'confirmed, still watching');
  assert.equal(launched.length, 1, 'two empty looks in a row restart the new version');
  assert.equal(launched[0][0], path.join(s.programDir, 'BionicPhoneBridge.exe'));
  assert.deepEqual(removed, [], 'the task is not removed while still watching');
  assert.equal(at(t0 + 6 * 60 * 60 * 1000 + 1000).reason, 'confirmed');
  assert.deepEqual(removed, [TASK_NAME], 'the task removes itself after 6 h');
});

test('the scheduled task removes itself after a rollback (point 8)', () => {
  const s = scene(); arm(s); setHealthy(s); newRelayInstalled(s);
  const removed = []; const ops = { ...mockOps(s), removeTask: t => removed.push(t) };
  const r = runToEnd(s.supervisorDir, Date.now() + 10 * 60 * 1000, ops);
  assert.equal(r.restored, true, 'it rolled back');
  assert.ok(removed.includes(TASK_NAME), 'the task was deleted after the rollback');
});

test('cancelUpgrade disarms: the task is removed and the marker, pointer and copy are gone (point 4)', () => {
  const s = scene(); arm(s);
  assert.equal(pending(s.dataDir), true, 'armed');
  const removed = []; const ok = cancelUpgrade(s.dataDir, { ops: { removeTask: t => removed.push(t) } });
  assert.equal(ok, true);
  assert.deepEqual(removed, [TASK_NAME], 'the task was removed');
  assert.equal(pending(s.dataDir), false, 'nothing is pending after cancel');
  assert.equal(fs.existsSync(s.copyDir), false, 'the rollback copy is gone');
});

test('rollback reverts the relay lines but keeps relayHome/relayMove; a second arm starts cleanly', () => {
  const s = scene(); arm(s); // marker.relay = 'wss://old.example'
  fs.writeFileSync(path.join(s.dataDir, 'machine.json'), JSON.stringify({ relay: 'wss://new.example', relayOld: 'wss://old.example', relayConfirmed: ['p1'], relayHome: ['p1'], relayMove: 'to-new', name: 'PC' }));
  setHealthy(s);
  const r = runToEnd(s.supervisorDir, Date.now() + 10 * 60 * 1000, mockOps(s));
  assert.equal(r.restored, true, 'it rolled back');
  const mc = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'machine.json'), 'utf8'));
  assert.equal(mc.relay, 'wss://old.example', 'relay reverted');
  assert.equal(mc.relayOld, '', 'relayOld cleared');
  assert.deepEqual(mc.relayConfirmed, [], 'relayConfirmed cleared');
  assert.deepEqual(mc.relayHome, ['p1'], 'relayHome preserved across the rollback');
  assert.equal(mc.relayMove, 'to-new', 'relayMove preserved across the rollback');
  const s2 = { ...s, copyDir: profileDir(), supervisorDir: profileDir() };
  const again = armUpgrade({ dataDir: s2.dataDir, programDir: s2.programDir, copyDir: s2.copyDir, supervisorDir: s2.supervisorDir, nodeExe: s2.nodeExe, pcDeadlineMs: 1000, phoneDeadlineMs: 5000, prevVersion: '4.8' });
  assert.ok(again.taskName, 'the second arm returned a task name');
  assert.equal(pending(s2.dataDir), true, 'the second arm is pending and ready');
});
