// Windows-only proof of the watchdog's real OS steps (bridge/watchdog.mjs winOps): stopping a running process by the
// folder it runs from, writing the "start with Windows" Run key, a real detached launch, and a full rollback against a
// real process. It is skipped off Windows (the unit tests in watchdog.test.mjs cover the OS-independent logic with
// mocks). The repository's CI runs on windows-latest, so `node --test bridge/*.test.mjs` runs this there.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { armUpgrade, check, winOps } from './watchdog.mjs';

const WIN = process.platform === 'win32';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const profileDir = pfx => fs.mkdtempSync(path.join(os.homedir(), pfx));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Start a real, detached node process whose image sits under `dir`, so stopUnder can match it by path. It just idles.
function spawnUnder(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, 'node.exe');
  fs.copyFileSync(process.execPath, exe);
  const c = spawn(exe, ['-e', 'setInterval(() => {}, 1e9)'], { detached: true, stdio: 'ignore' });
  c.unref();
  return { pid: c.pid, exe };
}
async function waitUnder(dir, want) { for (let i = 0; i < 60; i++) { if (winOps.countUnder(dir) === want) return; await sleep(250); } }

test('winOps.stopUnder stops only the processes running out of the given folder', { skip: !WIN }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-win-'));
  const programDir = path.join(root, 'program'), elsewhere = path.join(root, 'other');
  const inProg = spawnUnder(programDir), outside = spawnUnder(elsewhere);
  try {
    await waitUnder(programDir, 1);
    assert.equal(winOps.countUnder(programDir), 1, 'the in-program process is seen');
    winOps.stopUnder(programDir);
    await waitUnder(programDir, 0);
    assert.equal(winOps.countUnder(programDir), 0, 'it is stopped');
    assert.equal(alive(outside.pid), true, 'a process running from another folder is left alone');
  } finally { for (const p of [inProg.pid, outside.pid]) try { process.kill(p); } catch { /* already gone */ } }
});

test('winOps.setAutostart writes a Run value, and a real launch starts a detached process', { skip: !WIN }, async () => {
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const name = 'BionicPhoneWatchdogSelfTest'; // an INVENTED value name; this test never touches the real "BionicPhoneBridge" entry
  const cmd = '"C:\\Fake\\SelfTest.exe" --startup';
  winOps.setAutostart(cmd, name);
  try {
    const out = execFileSync('reg', ['query', key, '/v', name], { encoding: 'utf8' });
    assert.match(out, /SelfTest\.exe" --startup/);
  } finally { try { execFileSync('reg', ['delete', key, '/v', name, '/f'], { stdio: 'ignore' }); } catch { /* ignore */ } }

  // A real detached launch: the node copy writes a marker into the data folder it is given, proving spawn + env work.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-launch-'));
  const exe = path.join(root, 'node.exe'); fs.copyFileSync(process.execPath, exe);
  winOps.launch(exe, ['-e', 'require("fs").writeFileSync(require("path").join(process.env.BIONIC_PHONE_DATA, "started.mark"), "1")'], root);
  for (let i = 0; i < 40 && !fs.existsSync(path.join(root, 'started.mark')); i++) await sleep(100);
  assert.equal(fs.existsSync(path.join(root, 'started.mark')), true, 'the launched process ran and saw BIONIC_PHONE_DATA');
});

test('a full rollback against a real running program: it is stopped, the relay reverts, and start-up re-points', { skip: !WIN }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-roll-'));
  const dataDir = path.join(root, 'data'), programDir = path.join(root, 'program');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'machine.json'), JSON.stringify({ relay: 'wss://old.example' }));
  fs.writeFileSync(path.join(dataDir, 'key.pem'), 'k');
  fs.mkdirSync(programDir, { recursive: true });
  fs.writeFileSync(path.join(programDir, 'BionicPhoneBridge.exe'), 'new');
  const nodeExe = path.join(root, 'node.exe'); fs.copyFileSync(process.execPath, nodeExe);
  const copyDir = profileDir('wd-copy-'), supervisorDir = profileDir('wd-sup-');
  armUpgrade({ dataDir, programDir, copyDir, supervisorDir, nodeExe, pcDeadlineMs: 1, phoneDeadlineMs: 1 });
  // the new version changed the relay and is running out of the program folder; the PC reports healthy on the old relay
  fs.writeFileSync(path.join(dataDir, 'machine.json'), JSON.stringify({ relay: 'wss://new.example' }));
  fs.writeFileSync(path.join(dataDir, '.upgrade-health.json'), JSON.stringify({ at: Date.now(), oldRelay: true }));
  const running = spawnUnder(programDir);
  const launched = [], autostarts = [], removedTasks = [];
  try {
    await waitUnder(programDir, 1);
    // The rollback is a several-run job (stop the process, which may take a run or two; then revert the relay, re-point
    // start-up and record the launch; then confirm the copy). The copy exe here is a stub, so launch is recorded, not
    // really run, and the job settles at "confirm-start" with every OS step done. Advance `now` past both deadlines,
    // and sleep between runs so the real process can die. setAutostart and removeTask are recorded, NOT run, so the
    // test never touches the real "BionicPhoneBridge" Run value or the real "BionicPhoneWatchdog" task; only the real
    // stop-by-path and countUnder act, against the process this test started.
    let r; const ops = { ...winOps, launch: (e, a, d) => launched.push([e, a, d]), setAutostart: (c, n) => autostarts.push([c, n]), removeTask: t => removedTasks.push(t) };
    for (let i = 0; i < 25; i++) {
      r = check({ markerDir: supervisorDir, now: Date.now() + 60000, ops });
      if (r.restored || r.step === 'confirm-start') break;
      await sleep(300);
    }
    assert.ok(r.restored || r.step === 'confirm-start', 'the rollback ran its OS steps (got: ' + JSON.stringify(r) + ')');
    await waitUnder(programDir, 0);
    assert.equal(winOps.countUnder(programDir), 0, 'the new version was stopped by path');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'machine.json'), 'utf8')).relay, 'wss://old.example', 'the relay line reverted');
    assert.equal(fs.readFileSync(path.join(programDir, 'BionicPhoneBridge.exe'), 'utf8'), 'new', 'the program folder was never touched');
    assert.ok(autostarts.some(([c]) => c.includes(copyDir)), 'start-with-Windows was re-pointed at the rollback copy');
    assert.deepEqual(launched[0], [path.join(copyDir, 'BionicPhoneBridge.exe'), ['--startup'], dataDir], 'the old version would be launched from the copy');
  } finally {
    try { process.kill(running.pid); } catch { /* already stopped */ }
    for (const d of [copyDir, supervisorDir]) try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
