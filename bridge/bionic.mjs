// Finds Bionic on this computer, and opens or restarts it in the way the phone needs.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

const wait = ms => new Promise(r => setTimeout(r, ms));
export const TESTED = '1.2.9'; // the newest version of Bionic this was tested with
/** Text for a PowerShell command. It takes curly quotes for quotes too, and those can be in a folder's name. */
export const quoted = s => `'${s.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
export const shell = (script, timeout = 20000) => new Promise(ok => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script], { windowsHide: true, timeout, maxBuffer: 1e7 }, (err, out) => ok(err && !out ? null : String(out).trim())));

let exe;
const good = p => p && /\\Bionic\.exe$/i.test(p) && fs.existsSync(p) ? p : null;
/** The location of Bionic.exe, or null. */
export async function findBionic(again) {
  if (exe && !again) return exe;
  exe = good(path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Bionic', 'Bionic.exe')) ?? good(path.join(process.env.ProgramFiles ?? '', 'Bionic', 'Bionic.exe'));
  if (!exe) {
    const list = await shell("Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match '^(LM Studio )?Bionic\\b' } | ForEach-Object { $_.DisplayIcon }; Get-Process Bionic -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }");
    exe = (list ?? '').split(/\r?\n/).map(l => good(l.trim().replace(/^"|"$/g, '').replace(/"?,-?\d+$/, ''))).find(Boolean) ?? null;
  }
  return exe;
}
export const localesDir = async () => { const e = await findBionic(); return e ? path.join(path.dirname(e), 'resources', 'app', '.webpack-bionic', 'main', 'bionic-locales') : ''; };
export async function bionicVersion() {
  const e = await findBionic();
  return e ? (await shell(`(Get-Item -LiteralPath ${quoted(e)}).VersionInfo.ProductVersion`))?.split(/\s/)[0] || null : null;
}
/** The running Bionic: { pid, phone: opened in phone mode }, or null when it is closed. */
export async function bionicNow() {
  const out = await shell("Get-CimInstance Win32_Process -Filter \"Name='Bionic.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -First 1 | ForEach-Object { \"$($_.ProcessId)|$($_.CommandLine -match '--remote-debugging-port')\" }");
  const m = /^(\d+)\|(\w+)/.exec(out ?? '');
  return m ? { pid: +m[1], phone: m[2] === 'True' } : null;
}
export async function openBionic(minimized = false) {
  const e = await findBionic();
  if (!e) return false;
  if (minimized) { await shell(`Start-Process -FilePath ${quoted(e)} -ArgumentList '--remote-debugging-port=0','--remote-debugging-address=127.0.0.1' -WindowStyle Minimized`); return true; }
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  spawn(e, ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'], { detached: true, stdio: 'ignore', cwd: path.dirname(e), env }).unref();
  return true;
}
const portFile = () => path.join(process.env.APPDATA ?? '', 'Bionic', 'DevToolsActivePort');
async function askToClose() { // the polite way, only possible in phone mode
  let ws;
  try {
    const [port, where] = fs.readFileSync(portFile(), 'utf8').split('\n');
    ws = new WebSocket(`ws://127.0.0.1:${+port}${where.trim()}`);
    await new Promise((ok, no) => {
      let timer;
      const done = fn => v => { clearTimeout(timer); fn(v); };
      timer = setTimeout(() => done(no)(new Error('timeout')), 3000);
      timer.unref?.();
      ws.onopen = done(ok);
      ws.onerror = done(no);
      ws.onclose = done(no);
    });
    ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    return true;
  } catch { return false; }
  finally { try { ws?.close(); } catch { /* ignore */ } }
}
/** Closes Bionic and opens it in phone mode. The caller has made sure that nothing is being written or waiting for an answer. */
export async function restartBionic() {
  let p = await bionicNow();
  if (p) {
    if (!p.phone || !await askToClose()) await shell(`Stop-Process -Id ${p.pid} -ErrorAction SilentlyContinue`);
    for (let i = 0; i < 12 && p; i++) { await wait(500); p = await bionicNow(); }
    if (p) { await shell(`taskkill /PID ${p.pid} /T /F`); await wait(1500); p = await bionicNow(); }
    if (p) return false;
    await wait(800);
  }
  return openBionic();
}
