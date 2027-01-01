// One command to move THIS PC to the new bridge from away, unattended. Antigravity runs it after the tests pass; it
// improvises nothing. It pushes, publishes and deletes nothing, and writes no relay address, key or token into the
// repo or the report. Windows only.
//
//   node scripts/switch.mjs --new-relay <https-url-on-the-same-subdomain> [--baseline <commit>] [--deploy]
//
// Order (the 10-minute PC window starts at the stop, so arming is right before it):
//   1. the installed version matches the baseline 4.8 commit   2. exactly one paired phone   3. machine.json readable
//   4. arm the watchdog   5. register the scheduled task   6. stop the old tray and node   7. write the relay lines
//   while nothing runs   8. install the new version   9. wait for it to come up   10. (optional) deploy the new
//   worker, only if wrangler is already signed in and the PC is healthy   11. print a secret-free report.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { armUpgrade } from '../bridge/watchdog.mjs';

const BASELINE = '4e1b860';             // the known-good 4.8 this PC should currently be running (override with --baseline)
const REPO = path.resolve(path.join(import.meta.dirname, '..'));
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const PROGRAM = path.join(LOCALAPPDATA, 'Programs', 'Bionic Phone Bridge');
const DATA = process.env.BIONIC_PHONE_DATA || path.join(LOCALAPPDATA, 'Bionic Phone Bridge', 'data');
const NODE = path.join(PROGRAM, 'node', 'node.exe');
const EXE = path.join(PROGRAM, 'BionicPhoneBridge.exe');
const SETUP = path.join(REPO, 'build', 'BionicPhoneSetup.exe');

const report = [];
const say = line => { report.push(line); console.log(line); };
const stop = (why) => { say('STOPPED: ' + why); say('Nothing on the running bridge was changed.'); printReport(); process.exit(1); };
const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const readText = f => fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', ...opts });

function printReport() {
  console.log('\n----- paste this back (no secrets) -----');
  for (const l of report) console.log(l);
}

const newRelay = arg('--new-relay');
const baseline = arg('--baseline') || BASELINE;
if (!newRelay || !/^(https|wss):\/\//.test(newRelay)) stop('give --new-relay as the planned https:// relay URL on the same subdomain');
if (process.platform !== 'win32') stop('this runs on the Windows PC only');

// 1. The installed version must match the baseline 4.8, so we know what we are upgrading from.
for (const rel of installedFilesToCheck()) {
  let repoBytes, haveBytes;
  try { repoBytes = run('git', ['show', `${baseline}:${rel}`], { cwd: REPO }); } catch { stop(`cannot read ${rel} at ${baseline}; is ${baseline} fetched?`); }
  const installed = path.join(PROGRAM, rel.startsWith('bridge/') ? rel : path.basename(rel));
  try { haveBytes = readText(installed); } catch { stop(`the installed build is missing ${rel}; it does not look like the baseline 4.8`); }
  if (haveBytes !== repoBytes) stop(`the installed ${rel} differs from the baseline 4.8 (${baseline}); not safe to switch`);
}
say(`Installed version matches the baseline 4.8 (${baseline}).`);

// 2. Exactly one paired phone (the switch was only proven for one).
let phones;
try { phones = JSON.parse(readText(path.join(DATA, 'phones.json'))); } catch { phones = []; }
if (!Array.isArray(phones)) phones = [];
if (phones.length !== 1) stop(`this switch was proven for one paired phone; this PC has ${phones.length}`);
say('Exactly one paired phone.');

// 3. machine.json readable and names a relay (the current relay becomes relayOld).
let machine;
try { machine = JSON.parse(readText(path.join(DATA, 'machine.json'))); } catch { stop('machine.json is unreadable'); }
const oldRelay = machine.relay;
if (typeof oldRelay !== 'string' || !oldRelay) stop('machine.json names no current relay');
say('machine.json is readable.');

// 4. Arm the watchdog (right before the stop: the 10-minute PC window starts at the stop).
const upgradeRoot = path.join(LOCALAPPDATA, 'Bionic Phone Bridge', 'upgrade');
const copyDir = path.join(upgradeRoot, 'rollback-copy');
const supervisorDir = path.join(upgradeRoot, 'supervisor');
for (const d of [copyDir, supervisorDir]) if (fs.existsSync(d) && fs.readdirSync(d).length) stop(`${d} is not empty; clear the old upgrade folder first`);
fs.mkdirSync(copyDir, { recursive: true }); fs.mkdirSync(supervisorDir, { recursive: true });
let armed;
try { armed = armUpgrade({ dataDir: DATA, programDir: PROGRAM, copyDir, supervisorDir, nodeExe: NODE, prevVersion: baseline }); }
catch (e) { stop('could not arm the rollback: ' + e.message); }
say('Armed the rollback (copy of the current version kept in your profile).');

// 5. Register the scheduled task: every minute and at logon, so it runs even after a restart.
try {
  run('schtasks', ['/create', '/tn', 'BionicPhoneWatchdog', '/tr', armed.command, '/sc', 'minute', '/mo', '1', '/f']);
  run('schtasks', ['/create', '/tn', 'BionicPhoneWatchdogLogon', '/tr', armed.command, '/sc', 'onlogon', '/f']);
} catch (e) { stop('could not register the watchdog task: ' + e.message); }
say('Registered the watchdog (runs every minute and at logon).');

// ---- From here the running bridge is touched. On any failure, do NOT undo by hand: the watchdog restores 4.8. ----

// 6. Stop the old tray and node, by path, and wait until they are gone.
stopUnder(PROGRAM);
say('Stopped the running bridge.');

// 7. Write the relay lines while nothing runs: keep the old relay as relayOld for the 4.8 phone, aim at the planned
//    new address, and clear relayConfirmed (S22). The new relay need not answer yet.
machine = JSON.parse(readText(path.join(DATA, 'machine.json')));
machine.relayOld = oldRelay; machine.relay = newRelay; machine.relayConfirmed = [];
writeJsonAtomic(path.join(DATA, 'machine.json'), machine);
say('Set the relay lines (old relay kept for the phone; new address is the target).');

// 8. Install the new version into the same program folder (/nofirewall: the 4.8 rule already exists).
if (!fs.existsSync(SETUP)) stop('build\\BionicPhoneSetup.exe is missing; run ./build.ps1 first');
try { run(SETUP, ['/quiet', '/nofirewall']); } catch (e) { say('Install reported an error: ' + e.message + ' (the watchdog will restore 4.8 if the new version does not come up)'); }
say('Installed the new version.');

// 9. Wait for the new bridge to come up (up to ~2 minutes). It should answer locally and keep the old relay up.
let healthy = false;
for (let i = 0; i < 24; i++) { if (countUnder(PROGRAM) > 0 && fresh(path.join(DATA, '.upgrade-health.json'))) { healthy = true; break; } sleep(5000); }
say(healthy ? 'The new bridge is running and healthy on the PC.' : 'The new bridge did not come up healthy in time; the watchdog will restore 4.8. Reporting and stopping.');

// 10. Deploy the new worker, only if wrangler is already signed in and the PC is healthy. Never sign in here.
if (healthy && process.argv.includes('--deploy')) {
  let signedIn = false;
  try { run('npx', ['wrangler', 'whoami'], { cwd: path.join(REPO, 'relay') }); signedIn = true; } catch { signedIn = false; }
  if (!signedIn) say('Wrangler is not signed in, so the new relay was NOT deployed. Deploy it later (the phone stays on the old relay meanwhile).');
  else { try { run('npx', ['wrangler', 'deploy', '--name', workerNameFrom(newRelay)], { cwd: path.join(REPO, 'relay') }); say('Deployed the new relay worker under its new name (the old one is untouched).'); } catch (e) { say('New-relay deploy failed: ' + e.message + ' (the phone stays on the old relay).'); } }
} else if (healthy) { say('New relay not deployed (no --deploy). The phone stays on the old relay until it is deployed and the app is opened at home.'); }

// 11. Report.
say('Version now installed: see the tray About (a version number only).');
say('At home: open the app to move the phone to the new relay and install the new app; then clear the upgrade folder in your profile.');
printReport();
process.exit(0);

// ---- helpers --------------------------------------------------------------------------------------------------------
function installedFilesToCheck() {
  // the bridge .mjs and the relay files the running version is made of, as named in the repo at the baseline
  const files = run('git', ['ls-tree', '-r', '--name-only', baseline], { cwd: REPO }).split(/\r?\n/);
  return files.filter(f => (f.startsWith('bridge/') && f.endsWith('.mjs') && !f.endsWith('.test.mjs')) || f.startsWith('relay/'));
}
function writeJsonAtomic(f, v) {
  const tmp = `${f}.${process.pid}.${Date.now()}.new`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  for (let i = 0; ; i++) { try { fs.renameSync(tmp, f); return; } catch (e) { if ((e.code === 'EPERM' || e.code === 'EBUSY') && i < 5) { sleep(25); continue; } try { fs.rmSync(tmp, { force: true }); } catch { /* */ } throw e; } }
}
function stopUnder(dir) {
  const base = path.resolve(dir).replace(/\\?$/, '\\').replace(/'/g, "''");
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${base}', [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  try { run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps]); } catch { /* the installer also stops it */ }
  for (let i = 0; i < 20 && countUnder(dir) > 0; i++) sleep(500);
}
function countUnder(dir) {
  const base = path.resolve(dir).replace(/\\?$/, '\\').replace(/'/g, "''");
  const ps = `@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${base}', [System.StringComparison]::OrdinalIgnoreCase) }).Count`;
  try { const n = Number(run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps]).trim()); return Number.isFinite(n) ? n : 0; } catch { return 0; }
}
function fresh(f) { try { return Date.now() - JSON.parse(readText(f)).at <= 3 * 60 * 1000; } catch { return false; } }
function workerNameFrom(url) { try { return new URL(url.replace(/^wss:/, 'https:')).hostname.split('.')[0]; } catch { return ''; } }
function sleep(ms) { const u = Date.now() + ms; while (Date.now() < u); }
