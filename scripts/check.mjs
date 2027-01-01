// Zero-dependency static consistency and syntax check.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const fail = msg => { console.error(`FAIL: ${msg}`); errors++; };
let errors = 0;

function match(rel, re, label) {
  const m = read(rel).match(re);
  if (!m) { fail(`Could not find ${label} in ${rel}`); return null; }
  return m[1];
}

// 1. Version sync across all layers.
const vBridge = match('bridge/paths.mjs', /export const VERSION = '([^']+)';/, 'VERSION');
const vCsVer = match('tray/Version.cs', /AssemblyVersion\("([^"]+)"\)/, 'AssemblyVersion');
const vCsFile = match('tray/Version.cs', /AssemblyFileVersion\("([^"]+)"\)/, 'AssemblyFileVersion');
const vCsInfo = match('tray/Version.cs', /AssemblyInformationalVersion\("([^"]+)"\)/, 'AssemblyInformationalVersion');
const vManifest = match('tray/app.manifest', /<assemblyIdentity[^>]*version="([^"]+)"/, 'assemblyIdentity version');
const vAndroid = match('app/AndroidManifest.xml', /android:versionName="([^"]+)"/, 'android:versionName');
const vApp = match('app/src/app/bionicphone/MainActivity.java', /static final String VERSION = "([^"]+)"/, 'VERSION');

const norm = v => v ? v.replace(/\.0\.0$/, '') : v;
const pad4 = v => { const p = v.split('.'); while (p.length < 4) p.push('0'); return p.join('.'); };
const expected4 = vBridge ? pad4(vBridge) : null;
for (const [label, got, exp] of [
  ['tray/Version.cs AssemblyInformationalVersion', vCsInfo, vBridge],
  ['tray/Version.cs AssemblyVersion', vCsVer, expected4],
  ['tray/Version.cs AssemblyFileVersion', vCsFile, expected4],
  ['tray/app.manifest version', vManifest, expected4],
  ['app/AndroidManifest.xml versionName', norm(vAndroid), norm(vBridge)],
  ['MainActivity.java VERSION', vApp, vBridge],
]) {
  if (got && exp && got !== exp) fail(`${label} is "${got}", expected "${exp}"`);
}
if (!errors) console.log(`Versions aligned at ${vBridge} (${expected4}).`);

// 2. UI file list sync across page.html, app/build.sh, Screens.java, and bridge/ui/.
const uiDir = path.join(root, 'bridge', 'ui');
const uiFilesOnDisk = fs.readdirSync(uiDir).filter(f => !f.startsWith('.')).sort();
const pageScripts = [...read('bridge/ui/page.html').matchAll(/<script src="\/([^"]+)"><\/script>/g)].map(m => m[1]);
const pageList = ['page.html', ...pageScripts].sort();

const buildShMatch = read('app/build.sh').match(/cat ([^)]+)\) > build\/all\.js/);
const buildShScripts = buildShMatch ? buildShMatch[1].trim().split(/\s+/) : [];
const buildShList = ['page.html', ...buildShScripts].sort();

const screensMatch = read('app/src/app/bionicphone/Screens.java').match(/FILES = \{([^}]+)\}/);
const screensList = screensMatch ? [...screensMatch[1].matchAll(/"([^"]+)"/g)].map(m => m[1]).sort() : [];

for (const [label, list] of [
  ['bridge/ui/page.html', pageList],
  ['app/build.sh', buildShList],
  ['app/src/app/bionicphone/Screens.java', screensList],
]) {
  if (JSON.stringify(list) !== JSON.stringify(uiFilesOnDisk)) {
    fail(`${label} UI file list mismatch:\n  got:      ${list.join(', ')}\n  expected: ${uiFilesOnDisk.join(', ')}`);
  }
}
if (!errors) console.log(`UI file list aligned (${uiFilesOnDisk.join(', ')}).`);

// 3. Syntax check every bridge/*.mjs and relay/*.{mjs,js} file.
const mjsFiles = fs.readdirSync(path.join(root, 'bridge')).filter(f => f.endsWith('.mjs')).sort();
for (const f of mjsFiles) {
  try {
    execFileSync(process.execPath, ['--check', path.join(root, 'bridge', f)], { stdio: 'pipe' });
  } catch (e) {
    fail(`node --check bridge/${f} failed:\n${e.stderr?.toString() || e.message}`);
  }
}
const relayDir = path.join(root, 'relay');
const relayFiles = fs.existsSync(relayDir) ? fs.readdirSync(relayDir).filter(f => /\.(mjs|js)$/.test(f)).sort() : [];
for (const f of relayFiles) {
  try {
    execFileSync(process.execPath, ['--check', path.join(relayDir, f)], { stdio: 'pipe' });
  } catch (e) {
    fail(`node --check relay/${f} failed:\n${e.stderr?.toString() || e.message}`);
  }
}

// 4. Concatenate UI scripts in load order and syntax-check (catches duplicate top-level names).
const tmpAll = path.join(os.tmpdir(), `bionic-ui-check-${process.pid}.js`);
try {
  const combined = pageScripts.map(f => fs.readFileSync(path.join(uiDir, f), 'utf8')).join('\n;\n');
  fs.writeFileSync(tmpAll, combined);
  execFileSync(process.execPath, ['--check', tmpAll], { stdio: 'pipe' });
} catch (e) {
  fail(`node --check concatenated bridge/ui/*.js failed:\n${e.stderr?.toString() || e.message}`);
} finally {
  try { fs.unlinkSync(tmpAll); } catch { /* ignore */ }
}

if (errors) {
  console.error(`\n${errors} check(s) failed.`);
  process.exit(1);
}
console.log(`Checked ${mjsFiles.length} bridge .mjs, ${relayFiles.length} relay files, and ${pageScripts.length} UI scripts successfully.`);
