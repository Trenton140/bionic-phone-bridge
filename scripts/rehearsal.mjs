// CI-ONLY rehearsal of scripts/switch.mjs on a throwaway GitHub runner. It REFUSES to run anywhere else, so it can
// never touch a real machine. Each scenario is its own job on a fresh runner that GitHub discards afterwards, so the
// rehearsal itself tears nothing down: it deletes no real task, key or folder, and the only process it stops is its
// OWN stand-in relay (to prove a relay drop). Only switch.mjs and the watchdog stop the bridge, re-point start-up, or
// remove the scheduled task. Real 4.8 is built from 4e1b860 and really installed; the real new build is installed by
// switch.mjs; one real relay (relay/server.mjs, local, no secret) stands in for Cloudflare, and the NEW address is a
// dead port, exactly the case the audit cleared.
//   node scripts/rehearsal.mjs <healthy|dies>
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { confirm } from '../bridge/watchdog.mjs';

if (!process.env.GITHUB_ACTIONS) { console.error('rehearsal.mjs runs ONLY on a GitHub Actions runner'); process.exit(2); }
if (process.platform !== 'win32') { console.error('Windows runner only'); process.exit(2); }
const scenario = process.argv[2];
if (!['healthy', 'dies'].includes(scenario)) { console.error('usage: rehearsal.mjs <healthy|dies>'); process.exit(2); }

const REPO = path.resolve(path.join(import.meta.dirname, '..'));
const LOCALAPPDATA = process.env.LOCALAPPDATA;
const PROGRAM = path.join(LOCALAPPDATA, 'Programs', 'Bionic Phone Bridge');
const DATA = path.join(LOCALAPPDATA, 'Bionic Phone Bridge', 'data');
const MARKER = path.join(LOCALAPPDATA, 'Bionic Phone Bridge', 'upgrade', 'supervisor', 'pending.json');
const TASK = 'BionicPhoneWatchdog';
const BASELINE = '4e1b860';
const NODE = process.execPath;
const V48 = path.join(os.tmpdir(), 'v48-' + process.pid);               // the 4.8 worktree
const OLD_SERVER = path.join(V48, 'relay', 'server.mjs');               // the 4.8 relay: it accepts the PC's OLD mailbox
const log = (...a) => console.log('[rehearsal]', ...a);
const sleep = ms => { const u = Date.now() + ms; while (Date.now() < u); };
function sh(cmd, args, opts = {}) { const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts }); if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} -> ${r.status}: ${(r.stderr || r.stdout || '').slice(-400)}`); return r.stdout || ''; }
const ps = a => ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...a];
const healthOf = port => spawnSync(NODE, ['-e', `require('http').get('http://127.0.0.1:${port}/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))`]).status === 0;
function startRelay(port, serverPath) { const c = spawn(NODE, [serverPath], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' }); c.unref(); return c; }
function waitRelay(port, up) { for (let i = 0; i < 40; i++) { if (healthOf(port) === up) return true; sleep(500); } return false; }
function countUnder(dir) { const base = path.resolve(dir).replace(/\\?$/, '\\').replace(/'/g, "''"); const r = spawnSync('powershell', ps(['-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${base}', [System.StringComparison]::OrdinalIgnoreCase) }).Count`]), { encoding: 'utf8' }); return Number((r.stdout || '0').trim()) || 0; }
const marker = () => { try { return JSON.parse(fs.readFileSync(MARKER, 'utf8')); } catch { return null; } }
const relayLine = () => JSON.parse(fs.readFileSync(path.join(DATA, 'machine.json'), 'utf8')).relay;
const fireTask = () => spawnSync('schtasks', ['/run', '/tn', TASK], { stdio: 'ignore' });
const taskGone = () => spawnSync('schtasks', ['/query', '/tn', TASK], { stdio: 'ignore' }).status !== 0;

function buildAndInstall48() {
  sh('git', ['worktree', 'add', '--detach', V48, BASELINE], { cwd: REPO });
  sh('pwsh', ps(['-File', path.join(V48, 'build.ps1')]), { cwd: V48 });
  sh(path.join(V48, 'build', 'BionicPhoneSetup.exe'), ['/quiet', '/nofirewall'], { timeout: 5 * 60 * 1000 });
  log('installed 4.8 from', BASELINE, '-> countUnder(program)=', countUnder(PROGRAM));
}
function buildNew() { sh('pwsh', ps(['-File', path.join(REPO, 'build.ps1')]), { cwd: REPO }); log('built the new installer'); }
function seedData(oldPort) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'machine.json'), JSON.stringify({ relay: `http://127.0.0.1:${oldPort}`, name: 'PC' }));
  fs.writeFileSync(path.join(DATA, 'phones.json'), JSON.stringify(['p1']));
}
function runSwitch(oldPort, deadPort, extra) {
  const args = [path.join(REPO, 'scripts', 'switch.mjs'), '--new-name', 'bionic-phone-relay-v2',
    '--relay-base', `http://127.0.0.1:${deadPort}`, '--baseline', BASELINE, ...extra];
  const r = spawnSync(NODE, args, { encoding: 'utf8', timeout: 10 * 60 * 1000 });
  log('switch.mjs exit', r.status); log((r.stdout || '').split('\n').filter(Boolean).map(l => '  | ' + l).join('\n'));
  if (r.stderr) log('switch stderr:', r.stderr.slice(-400));
  return r;
}

const rand = () => 20000 + Math.floor(Math.random() * 20000);

function healthy() {
  const oldPort = rand(), deadPort = rand();
  buildAndInstall48();                                    // creates the 4.8 worktree, then the old relay runs from it
  const relay = startRelay(oldPort, OLD_SERVER);
  assert.ok(waitRelay(oldPort, true), 'the stand-in old relay (4.8) came up');
  buildNew(); seedData(oldPort);
  // pc-deadline 30 s: comfortably past switch.mjs's own S29 trial run (~3 s after arming), so the trial is never a bad
  // look; the S24 checks below run well over a minute after arming, so they are still evaluated past the deadline.
  const r = runSwitch(oldPort, deadPort, ['--pc-deadline-ms', '30000', '--phone-deadline-ms', '3600000', '--health-tries', '90', '--health-gap-ms', '1000']);
  assert.equal(r.status, 0, 'switch.mjs exited cleanly');
  assert.match(r.stdout, /running and healthy/, 'the new version came up healthy on the old relay');
  assert.equal(relayLine(), `http://127.0.0.1:${deadPort}`, 'the relay line was moved to the new address, old relay kept as relayOld');
  // S24: drop the old relay once (stop our own stand-in), let the bridge report a bad look, fire the task once, and
  // see the watchdog HOLD (one bad check is not three). Then bring the relay back.
  log('S24: dropping the old relay to force one bad look');
  relay.kill(); waitRelay(oldPort, false);
  sleep(40000); // the bridge refreshes health within 30s, now with oldRelay:false
  fireTask(); sleep(4000);
  assert.notEqual(marker() && marker().rolledBack, true, 'one bad look did not roll back (the streak held)');
  log('held after one bad look; streak=', marker() && marker().badStreak);
  const relay2 = startRelay(oldPort, OLD_SERVER); assert.ok(waitRelay(oldPort, true), 'the old relay is back');
  sleep(40000); // the bridge reconnects; oldRelay true again
  // A phone got a whole answer on the new relay: confirm, then the task must stand down and remove itself.
  // After a confirm the task now KEEPS WATCHING for 6 h (S31) instead of removing itself at once, so it can restart the
  // new version if it ever stops. Fire it a few times: it must stay, stay confirmed, never roll back, and the new
  // version must still be running. (The 6 h self-removal can't be waited out in CI; the unit tests cover it.)
  confirm(DATA);
  for (let i = 0; i < 5; i++) { fireTask(); sleep(2500); }
  assert.equal(marker() && marker().confirmed, true, 'the confirm was recorded');
  assert.notEqual(marker() && marker().rolledBack, true, 'no rollback happened on the healthy path');
  assert.ok(!taskGone(), 'the task keeps watching after a confirm (it removes itself only after 6 h)');
  assert.ok(countUnder(PROGRAM) > 0, 'the new version is still running after the confirm');
  relay2.kill();
  log('PASS: healthy switch confirmed, streak held, task keeps watching');
}

function dies() {
  const oldPort = rand(), deadPort = rand();
  buildAndInstall48();
  const relay = startRelay(oldPort, OLD_SERVER);
  assert.ok(waitRelay(oldPort, true), 'the stand-in old relay (4.8) came up');
  buildNew(); seedData(oldPort);
  // --install-cmd is the test seam the prompt never uses: here it installs NOTHING, so the new version never comes up.
  const noop = `"${NODE}" -e process.exit(0)`;
  // pc-deadline 15 s: past switch.mjs's S29 trial run (so it isn't a bad look), but the firing loop below runs for over
  // a minute, so the real rollback (three bad looks past the deadline) still happens.
  const r = runSwitch(oldPort, deadPort, ['--install-cmd', noop, '--pc-deadline-ms', '15000', '--phone-deadline-ms', '1', '--health-tries', '4', '--health-gap-ms', '500']);
  assert.equal(r.status, 0, 'switch.mjs exited cleanly');
  assert.match(r.stdout, /did not come up healthy|watchdog/, 'switch saw the new version fail to come up');
  assert.equal(relayLine(), `http://127.0.0.1:${deadPort}`, 'the relay line was moved to the new address before the rollback');
  // The real scheduled task must roll back to the 4.8 copy (a few bad looks in a row).
  let m;
  for (let i = 0; i < 25; i++) { fireTask(); sleep(2500); m = marker(); if (m && m.rolledBack) break; }
  assert.ok(m && m.rolledBack, 'the watchdog rolled back to 4.8');
  assert.equal(relayLine(), `http://127.0.0.1:${oldPort}`, 'the relay line was reverted to the old address');
  assert.ok(waitForCopy(m.copyDir), '4.8 is running from its rollback copy');
  relay.kill();
  log('PASS: a dead new version was rolled back to 4.8 with the old relay lines');
}
function waitForCopy(copyDir) { for (let i = 0; i < 20; i++) { if (countUnder(copyDir) > 0) return true; sleep(1000); } return false; }

try { (scenario === 'healthy' ? healthy : dies)(); process.exit(0); }
catch (e) { log('FAIL:', e && e.message); log('marker:', JSON.stringify(marker())); process.exit(1); }
