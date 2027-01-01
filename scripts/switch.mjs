// One command to move THIS PC to the new bridge from away, unattended. Antigravity runs it after the tests pass; it
// improvises nothing on the running bridge. It writes no relay address, key or token into the repo or the report, and
// pushes nothing to git (it does deploy the new relay worker to Cloudflare, under a new name). Windows only.
//
//   node scripts/switch.mjs --new-name <new-worker-name> --deploy [--baseline <commit>]
//
// Only the NEW worker's name is given; the address is built from the subdomain already in machine.json, so no relay
// address passes through the prompt. Order (S25): every check that can fail runs first; then the NEW relay is deployed
// while 4.8 still runs untouched (if that can't be done the PC step goes on anyway, and the report names the worker to
// deploy later); it stops before arming only if the relay it is KEEPING is down, or the new host equals the old. Then
// the watchdog is armed and the PC switched. If a step fails after arming, the arming is undone or the watchdog
// restores 4.8, so a healthy 4.8 is never left rolled back.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { armUpgrade, cancelUpgrade } from '../bridge/watchdog.mjs';

const BASELINE = '4e1b860';             // the known-good 4.8 this PC should be running (override with --baseline)
const REPO = path.resolve(path.join(import.meta.dirname, '..'));
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const PROGRAM = process.env.BIONIC_PHONE_PROGRAM || path.join(LOCALAPPDATA, 'Programs', 'Bionic Phone Bridge');
const DATA = process.env.BIONIC_PHONE_DATA || path.join(LOCALAPPDATA, 'Bionic Phone Bridge', 'data');
const NODE = path.join(PROGRAM, 'node', 'node.exe');
const RELAY_DIR = path.join(REPO, 'relay');

const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const SETUP = arg('--setup') || path.join(REPO, 'build', 'BionicPhoneSetup.exe');
const HEALTH_TRIES = Number(arg('--health-tries')) || 24;
const HEALTH_GAP_MS = Number(arg('--health-gap-ms')) || 5000;

const report = [];
const say = line => { report.push(line); console.log(line); };
let armed = false;
function stop(why) {
  say('STOPPED: ' + why);
  if (armed) { try { cancelUpgrade(DATA); say('Undid the arming, so the watchdog will not touch the running version.'); } catch { /* best effort */ } }
  say('The running bridge was not replaced.');
  printReport();
  process.exit(1);
}
const readText = f => fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '');
function printReport() { console.log('\n----- paste this back (no secrets) -----'); for (const l of report) console.log(l); }

if (process.platform !== 'win32') stop('this runs on the Windows PC only');
// Don't run with the bridge's OWN node: stopping the bridge would stop this script mid-switch.
if ((path.resolve(process.execPath).toLowerCase() + path.sep).startsWith(path.resolve(PROGRAM).toLowerCase() + path.sep)) stop("run this with a separate node, not the bridge's own");

// ---- work out the addresses (point 7): the prompt gives only the new worker's name; the address is built from the
// subdomain in machine.json. --relay-base is a test-only override (the prompt never uses it) that accepts a stand-in.
const relayBase = arg('--relay-base');
const newName = arg('--new-name');
const baseline = arg('--baseline') || BASELINE;

// ---- CHECKS THAT CAN FAIL — all before arming (point 5) ------------------------------------------------------------

// 1. The installed version must match the baseline 4.8, comparing only the bridge code the installer ships (point 1:
//    relay/* is not installed on the PC). Name every file that differs.
const bridgeFiles = gitList(baseline).filter(f => f.startsWith('bridge/') && f.endsWith('.mjs') && !f.endsWith('.test.mjs'));
if (!bridgeFiles.length) stop(`cannot list the baseline's bridge files; is ${baseline} fetched?`);
const differ = [];
for (const rel of bridgeFiles) {
  let repoBytes, haveBytes;
  try { repoBytes = gitShow(baseline, rel); } catch { stop(`cannot read ${rel} at ${baseline}`); }
  try { haveBytes = readText(path.join(PROGRAM, rel)); } catch { differ.push(rel + ' (missing)'); continue; }
  // S32: compare by content, not by line endings — a Windows checkout may store these files with CRLF.
  const norm = t => t.replace(/\r\n/g, '\n');
  if (norm(haveBytes) !== norm(repoBytes)) differ.push(rel);
}
if (differ.length) stop(`the installed build is not the baseline 4.8 (${baseline}); these differ: ${differ.join(', ')}`);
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

// 4. Build the new address (point 7). Real run: require --new-name and a current relay on workers.dev, then swap the
//    first label for the new name. Test run: --relay-base is used as-is and the workers.dev rule is skipped.
let newRelay;
if (relayBase) { newRelay = relayBase; }
else {
  if (!newName) stop('give --new-name as the new worker name');
  let host; try { host = new URL(oldRelay.replace(/^wss:/, 'https:')).host; } catch { stop('the current relay is not a URL'); }
  if (!/\.workers\.dev$/i.test(host)) stop('the current relay is not on workers.dev, so I cannot build the new address safely');
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(newName)) stop('the new worker name has unexpected characters');
  const subdomain = host.split('.').slice(1).join('.');
  const proto = oldRelay.startsWith('wss') ? 'wss' : 'https';
  newRelay = `${proto}://${newName}.${subdomain}`;
}
// The new address must be a DIFFERENT host, or a deploy would replace the live relay.
const hostOf = u => { try { return new URL(u.replace(/^wss:/, 'https:')).host.toLowerCase(); } catch { return ''; } };
if (hostOf(newRelay) && hostOf(newRelay) === hostOf(oldRelay)) stop('the new relay is the same host as the current one; that would replace your live relay');
say('Worked out the new relay address from machine.json (not shown).');

// 5. The new installer must be present (point 5: before arming).
if (!fs.existsSync(SETUP)) stop('the new BionicPhoneSetup.exe is missing; run ./build.ps1 first');
say('The new installer is present.');

// 6. The relay we are keeping must answer /health now (point 6), so the phone keeps working through the switch.
if (!health(oldRelay)) stop('the current relay did not answer /health, so I am not changing anything');
say('The current relay answered /health.');

// 7. The upgrade folders must be new and empty (checked here, before the deploy, with the other checks).
const upgradeRoot = path.join(LOCALAPPDATA, 'Bionic Phone Bridge', 'upgrade');
const copyDir = path.join(upgradeRoot, 'rollback-copy');
const supervisorDir = path.join(upgradeRoot, 'supervisor');
for (const d of [copyDir, supervisorDir]) if (fs.existsSync(d) && fs.readdirSync(d).length) stop('an earlier switch is still being settled; change nothing and report this');
fs.mkdirSync(copyDir, { recursive: true }); fs.mkdirSync(supervisorDir, { recursive: true });

// S30: the rollback keeps a whole copy of the bridge and writes small marker files. If the disk is nearly full the
// copy or a later write can fail with nothing running, so require a clear 2 GB before arming. If the free space
// cannot be read, stop rather than guess.
try {
  const st = fs.statfsSync(DATA);
  const freeGb = (st.bavail * st.bsize) / (1024 ** 3);
  if (freeGb < 2) stop(`only ${freeGb.toFixed(1)} GB free on the disk; at least 2 GB is needed before switching`);
  say(`Free disk space is fine (${freeGb.toFixed(1)} GB).`);
} catch (e) { stop('could not read the free disk space (' + (e && e.code) + '); nothing changed'); }

// 8. NEW RELAY (S25): try to put the new worker up BEFORE touching the PC, while 4.8 still runs. The audit proved
// the PC step is safe even if the new relay is not up yet (the 4.8 phone keeps the old relay; the new app moves once
// the relay is there), so if the deploy can't be done, say which reason and GO ON with the PC step. --relay-base
// (test) means the new relay is already provided, so no wrangler.
let relayUp = false;
if (relayBase) {
  relayUp = health(newRelay);
  say(relayUp ? 'The new relay is up.' : 'The new relay did not answer; going on with the PC step.');
} else if (!process.argv.includes('--deploy')) {
  say('No --deploy given, so the new relay was not put up; going on with the PC step.');
} else if (!wranglerSignedIn()) {
  say('This PC is not signed in to Cloudflare, so the new relay was not put up; going on with the PC step.');
} else if (!runCmd(`npx wrangler deploy --name ${newName}`, RELAY_DIR, 3 * 60 * 1000).ok) {
  say('The new relay deploy did not succeed; going on with the PC step.');
} else {
  say('Deployed the new relay worker under its new name (the old worker is untouched).');
  for (let i = 0; i < 24; i++) { if (health(newRelay)) { relayUp = true; break; } sleep(5000); } // a fresh worker can be slow
  say(relayUp ? 'The new relay answered /health.' : 'The new relay did not answer /health in time; going on with the PC step.');
}
if (!relayUp && newName) say(`IMPORTANT: the new relay is not up. Later, deploy a Cloudflare worker named exactly "${newName}" (that name, no other), or the phone can never move to it.`);
// Stop only if the relay we are KEEPING is down (the same-host case was already refused above).
if (!health(oldRelay)) stop('the relay I must keep is not answering /health; nothing changed on the PC');
say('The relay being kept is up.');

// ---- ARM (last thing before the stop) ------------------------------------------------------------------------------
let info;
try {
  info = armUpgrade({ dataDir: DATA, programDir: PROGRAM, copyDir, supervisorDir, nodeExe: NODE, prevVersion: baseline,
    pcDeadlineMs: Number(arg('--pc-deadline-ms')) || undefined, phoneDeadlineMs: Number(arg('--phone-deadline-ms')) || undefined });
} catch (e) { stop('could not arm the rollback: ' + e.message); }
armed = true;
say('Armed the rollback (a copy of the current version is kept in your profile).');

// Register ONE scheduled task that runs every minute (point 3: onlogon needs admin; the minute task resumes after a
// restart anyway). Point its action at a short launcher file, so schtasks' /tr length limit is never hit.
const launcher = path.join(supervisorDir, 'watchdog-run.cmd');
fs.writeFileSync(launcher, `@echo off\r\n${info.command}\r\n`);
const reg = spawnSync('schtasks', ['/create', '/tn', info.taskName, '/tr', `"${launcher}"`, '/sc', 'minute', '/mo', '1', '/f'], { encoding: 'utf8' });
if (reg.status !== 0) stop('could not register the watchdog task: ' + ((reg.stderr || reg.stdout || '').trim() || reg.status));
say('Registered the watchdog (it runs every minute and removes itself once the switch is settled).');

// S29: prove the task actually runs before 4.8 is touched. A scanner or a machine policy can register a task yet block
// it from running; if that is only found after 4.8 is stopped, nothing comes back. Fire it once and wait for the
// watchdog to note a check in its marker (this happens well inside the PC deadline, so it is not a bad look). If it
// never runs, undo the arming and stop, with the running bridge untouched.
spawnSync('schtasks', ['/run', '/tn', info.taskName], { encoding: 'utf8' });
const markerFile = path.join(supervisorDir, 'pending.json');
let taskRan = false;
for (let i = 0; i < 30; i++) { try { if (JSON.parse(readText(markerFile)).lastCheckAt) { taskRan = true; break; } } catch { /* not yet */ } sleep(1000); }
if (!taskRan) stop('the watchdog task was registered but did not run when triggered (a scanner or policy may block it); nothing was changed on the running bridge');
say('Confirmed the watchdog task runs.');

// ---- From here the running bridge is replaced. Everything is wrapped so that an error after the stop (a busy
// machine.json, a failed install) still brings 4.8 back and prints a report, instead of ending silently. ------------
try {
  // Stop the old tray and node by path, then make SURE they are gone before writing anything. countUnder returns null
  // if it could not tell; treat anything but a clean 0 as "still there": undo the arming, start 4.8 again, and stop,
  // so a half-applied switch with nothing running can never happen.
  stopUnder(PROGRAM);
  const left = countUnder(PROGRAM);
  if (left !== 0) {
    say('Could not confirm the old bridge stopped (' + (left === null ? 'could not check' : left + ' still running') + '), so I did not change the relay lines.');
    relaunchOld();
    stop('the old bridge did not stop cleanly; I started it again and changed nothing');
  }
  say('Stopped the running bridge.');

  // Write the relay lines while nothing runs: keep the old relay as relayOld for the 4.8 phone, aim at the new address,
  // clear relayConfirmed (S22). The new relay need not answer yet.
  machine = JSON.parse(readText(path.join(DATA, 'machine.json')));
  machine.relayOld = oldRelay; machine.relay = newRelay; machine.relayConfirmed = [];
  writeJsonAtomic(path.join(DATA, 'machine.json'), machine);
  say('Set the relay lines (old relay kept for the phone; new address is the target).');

  // Install the new version into the same program folder (/nofirewall: the 4.8 rule already exists). --install-cmd is a
  // test-only seam the prompt never uses; the real run goes straight to the installer.
  const installCmd = arg('--install-cmd');
  let installStatus;
  if (installCmd) installStatus = runCmd(installCmd, REPO, 5 * 60 * 1000).ok ? 0 : 1;
  else installStatus = spawnSync(SETUP, ['/quiet', '/nofirewall'], { encoding: 'utf8', timeout: 5 * 60 * 1000 }).status;
  if (installStatus !== 0) say('The installer reported a problem (' + installStatus + '); the watchdog will restore 4.8 if the new version does not come up.');
  else say('Installed the new version.');

  // Wait for the new bridge to come up AND report healthy ON THE OLD RELAY (a fresh health file with oldRelay true).
  let healthy = false;
  for (let i = 0; i < HEALTH_TRIES; i++) { if (countUnder(PROGRAM) > 0 && healthyOnOldRelay()) { healthy = true; break; } sleep(HEALTH_GAP_MS); }
  if (!healthy) { say('The new version did not come up healthy in time. The watchdog restores 4.8 on its own within about ten minutes; nothing for you to do.'); printReport(); process.exit(0); }
  say('The new version is running and healthy on the PC, with the old relay up.');
  say(health(newRelay) ? 'The new relay still answers /health.' : 'Warning: the new relay stopped answering /health.');
  say(health(oldRelay) ? 'The old relay still answers /health (the phone keeps working).' : 'Warning: the old relay stopped answering /health.');

  say('On the phone: open the app once within the next 90 minutes, on any network. Your current app is enough; that one answer tells the PC the switch is healthy. If it never hears from the phone, the PC returns to the old version on its own.');
  printReport();
  process.exit(0);
} catch (e) {
  say('Something went wrong after the old version was stopped (' + (e && e.message) + '). You do not need to do anything: the watchdog brings the old version back on its own within about ten minutes.');
  printReport();
  process.exit(0);
}

// ---- helpers --------------------------------------------------------------------------------------------------------
function gitList(commit) { try { return execFileSync('git', ['ls-tree', '-r', '--name-only', commit], { cwd: REPO, encoding: 'utf8' }).split(/\r?\n/); } catch { return []; } }
function gitShow(commit, rel) { return execFileSync('git', ['show', `${commit}:${rel}`], { cwd: REPO, encoding: 'utf8' }); }
function writeJsonAtomic(f, v) {
  const tmp = `${f}.${process.pid}.${Date.now()}.new`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  for (let i = 0; ; i++) { try { fs.renameSync(tmp, f); return; } catch (e) { if ((e.code === 'EPERM' || e.code === 'EBUSY') && i < 5) { sleep(25); continue; } try { fs.rmSync(tmp, { force: true }); } catch { /* */ } throw e; } }
}
function psUnder(dir, count) {
  const base = path.resolve(dir).replace(/\\?$/, '\\').replace(/'/g, "''");
  const where = `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${base}', [System.StringComparison]::OrdinalIgnoreCase) }`;
  return count ? `@(${where}).Count` : `${where} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
}
function stopUnder(dir) {
  try { spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psUnder(dir, false)], { stdio: 'ignore', timeout: 60000 }); } catch { /* the installer also stops it */ }
  for (let i = 0; i < 20 && countUnder(dir) > 0; i++) sleep(500);
}
function countUnder(dir) {
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psUnder(dir, true)], { encoding: 'utf8', timeout: 60000 });
  const out = (r.stdout || '').trim();
  if (r.status !== 0 || out === '') return null; // could not tell — never mistaken for "gone"
  const n = Number(out);
  return Number.isFinite(n) ? n : null;
}
// Healthy means the new bridge wrote a fresh health file AND reported its link to the OLD relay is up.
function healthyOnOldRelay() { try { const h = JSON.parse(readText(path.join(DATA, '.upgrade-health.json'))); return Date.now() - h.at <= 3 * 60 * 1000 && h.oldRelay === true; } catch { return false; } }
// Start the old version again from the program folder, for the abort path before any change was written.
function relaunchOld() { try { const c = spawn(path.join(PROGRAM, 'BionicPhoneBridge.exe'), ['--startup'], { detached: true, stdio: 'ignore', env: { ...process.env, BIONIC_PHONE_DATA: DATA } }); c.unref(); } catch { /* the watchdog is the backstop */ } }
// /health with a short timeout; wss:// is read over https://. No address is printed. Returns true on HTTP 200.
function health(relay) {
  const url = relay.replace(/^wss:/, 'https:').replace(/\/$/, '') + '/health';
  const code = `const u=process.argv[1];const m=u.startsWith('https')?require('https'):require('http');` +
    `const r=m.get(u,{timeout:8000},res=>{res.resume();process.exit(res.statusCode===200?0:1)});` +
    `r.on('timeout',()=>{r.destroy();process.exit(1)});r.on('error',()=>process.exit(1));`;
  const res = spawnSync(process.execPath, ['-e', code, url], { timeout: 12000, stdio: 'ignore' });
  return res.status === 0;
}
function wranglerSignedIn() {
  const r = runCmd('npx wrangler whoami', RELAY_DIR, 3 * 60 * 1000); // npx may have to download wrangler first
  return r.ok && /logged in|associated with the email|account id/i.test(r.out);
}
// Run a command string through cmd.exe (so npx.cmd works), with no input and a time limit (point 2).
function runCmd(cmdString, cwd, timeout) {
  const shell = process.env.ComSpec || 'cmd.exe';
  const r = spawnSync(shell, ['/d', '/s', '/c', cmdString], { cwd, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') };
}
function sleep(ms) { const u = Date.now() + ms; while (Date.now() < u); }
