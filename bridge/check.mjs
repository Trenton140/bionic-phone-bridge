// Checks everything the app depends on, and says in plain words what to do about it. Used by the tray program, the app, and "node check.mjs".
import fs from 'node:fs';
import path from 'node:path';
import { VERSION, dataDir, lmHome, lms, readJson } from './paths.mjs';
import { findBionic, bionicNow, bionicVersion, shell, TESTED } from './bionic.mjs';
import { connect } from './sender.mjs';
import { MODELS, findModels, look, modelState } from './model.mjs';
import { machine } from './machine.mjs';

const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };
// Windows: firewall rules for the bridge, sleep, and waking up. One script, because starting PowerShell is slow.
const WINDOWS = port => `$ErrorActionPreference='SilentlyContinue'
$node='${process.execPath.replaceAll("'", "''")}'
$fw=New-Object -ComObject HNetCfg.FwPolicy2
$allow=0;$cover=0;$block=@()
foreach($r in $fw.Rules){ if(-not $r.Enabled -or $r.Direction -ne 1){continue}; $app=[Environment]::ExpandEnvironmentVariables([string]$r.ApplicationName); if($app -and $app -ne $node){continue}; $ports=[string]$r.LocalPorts
 if($r.Action -eq 1){ if(($r.Protocol -in 6,256) -and ($ports -in '','*' -or ($ports -split ',') -contains '${port}') -and ($app -or $ports -notin '','*')){$allow++;$cover=$cover -bor [int]$r.Profiles} }
 elseif($app){$block+=[string]$r.Name} }
$on=($fw.FirewallEnabled(1) -or $fw.FirewallEnabled(2) -or $fw.FirewallEnabled(4))
$routes=@(Get-NetRoute -DestinationPrefix '0.0.0.0/0' | ForEach-Object { $_.InterfaceIndex }); $cards=@(Get-NetAdapter -Physical | ForEach-Object { $_.InterfaceIndex })
$nets=@(Get-NetConnectionProfile | Where-Object { $routes -contains $_.InterfaceIndex -and $cards -contains $_.InterfaceIndex })
$public=@($nets | Where-Object { [int]$_.NetworkCategory -eq 0 } | ForEach-Object { [string]$_.Name })
$shut=($fw.BlockAllInboundTraffic(1) -and $fw.BlockAllInboundTraffic(2))
$sleep=-1; $q=powercfg /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE; $h=[regex]::Matches(($q -join ' '),'0x([0-9a-fA-F]{8})'); if($h.Count -ge 2){$sleep=[Convert]::ToInt64($h[$h.Count-2].Groups[1].Value,16)}
$armed=@(powercfg /devicequery wake_armed)
$wired=@(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' -and $_.MediaType -eq '802.3' } | ForEach-Object { $_.InterfaceDescription })
$fast=(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power').HiberbootEnabled
@{allow=$allow;cover=$cover;guard=$fw.FirewallEnabled(4);nets=$nets.Count;public=$public;block=$block;on=$on;shut=$shut;sleep=$sleep;wired=$wired;wakes=@($wired | Where-Object { $armed -contains $_ }).Count;fast=$fast} | ConvertTo-Json -Compress`;

/** True when every network card here is on a network that Windows calls public, and no rule lets phones in there. New home networks start out as public. */
export const keptOut = win => !!win?.on && win.guard !== false && win.public?.length > 0 && win.public.length >= (win.nets ?? 1) && !((win.cover ?? 0) & 4);
export async function checkSetup({ port = 8788, addresses = [], phones = 0, bionicData = false, lan = true } = {}) {
  const out = [], add = (id, state, title, text, act, safe) => out.push({ id, state, title, text, ...(act ? { act } : {}), ...(safe ? { safe } : {}) }); // safe: the words for a bug report, when the others name something of yours
  const [exe, now, version, win] = await Promise.all([findBionic(true), bionicNow(), bionicVersion(), shell(WINDOWS(port), 45000).then(t => { try { return JSON.parse(t); } catch { return null; } }), look()]);
  // ---- Bionic
  if (!exe) add('bionic', 'bad', 'Bionic', "Bionic isn't installed on this PC. Get it from lmstudio.ai, open it once, then check again.");
  else if (!now) add('bionic', 'bad', 'Bionic', "Bionic is closed, so you can read your chats but not send anything.", 'open-bionic');
  else if (!now.phone) add('bionic', 'bad', 'Bionic', 'Bionic is open, but not in phone mode, so you can read your chats but not send anything. It has to restart once.', 'open-bionic');
  else {
    let c = null;
    try {
      c = await connect();
      const w = await c.run(() => { const b = document.querySelector('[data-bionic-session-composer]'); return { chats: !!b, sidebar: !!document.querySelector('button[data-bionic-session-id]'), fresh: [...document.querySelectorAll('button[aria-label]')].some(x => is(x.ariaLabel, 'New Chat')), input: !!b?.querySelector('[data-bionic-rich-text-input]'), send: !!b?.querySelector('[data-bionic-composer-primary-action]'), model: !!modelBtn(b), shell: !!shellBtn(b) }; });
      const T = c.words(), lost = Object.entries({ 'the message box': w.input, 'the Send button': w.send, 'the model button': w.model, 'the approval setting': w.shell }).filter(([, ok]) => !ok).map(([n]) => n);
      if (!T.known) add('bionic', 'warn', 'Bionic', `Bionic is open in phone mode, but its translation for "${T.lang}" couldn't be read. If sending doesn't work, switch Bionic to English in its settings.`);
      else if (!w.fresh && !w.chats) add('bionic', 'warn', 'Bionic', 'Bionic is open, but no chat is in view. Close any dialog or settings page there.');
      else if (w.chats && lost.length) add('bionic', 'bad', 'Bionic', `The bridge can't find ${lost.join(' and ')} in Bionic. This Bionic version probably looks different. Look for a newer version of the bridge.`);
      else add('bionic', 'ok', 'Bionic', `Open in phone mode${T.lang && !/^en/i.test(T.lang) ? ` (language: ${T.lang})` : ''}.`);
    } catch { add('bionic', 'warn', 'Bionic', 'Bionic is starting, or its window is closed to the tray. Open its window, then check again.', 'open-bionic'); }
    finally { c?.close(); }
  }
  if (bionicData) add('data', 'bad', "Bionic's chats", `The bridge can't read how Bionic${version ? ' ' + version : ''} stores its chats. Look for a newer version of the bridge.`);
  else if (exe && !fs.existsSync(path.join(lmHome, 'apps/bionic/.internal/projects-registry.json'))) add('data', 'warn', "Bionic's chats", "There are no chats yet. Start one in Bionic, or from the app.");
  if (version && newer(version, TESTED)) add('version', 'warn', 'Bionic version', `You have Bionic ${version}. This bridge was tested up to ${TESTED}. It will probably work. If something doesn't, look for a newer bridge.`);
  // ---- models
  if (!fs.existsSync(lms)) add('models', 'warn', 'Models', "LM Studio's tools weren't found, so the app can't load models. Chats with cloud models still work. To use models on this PC, install LM Studio and open it once.");
  else {
    await findModels(0);
    const n = Object.keys(MODELS).length, m = modelState();
    if (!n) add('models', 'warn', 'Models', 'No models are downloaded on this PC. Chats with cloud models work. To use your own, download one in LM Studio or Bionic.');
    else add('models', 'ok', 'Models', `${n === 1 ? 'One model' : n + ' models'} found. ${m.state === 'loaded' ? `${m.name} is loaded.` : 'None is loaded now; the app can load one.'}`);
  }
  // ---- reaching this computer
  if (!addresses.length) add('network', 'bad', 'Network', "This PC isn't connected to a network.");
  else add('network', 'ok', 'Network', `This PC is at ${addresses.slice(0, 3).join(' or ')}.`);
  if (!lan) add('firewall', 'warn', 'Windows Firewall', 'The bridge is in test mode, so only this PC can connect.');
  else if (!win) add('firewall', 'warn', 'Windows Firewall', "Windows didn't say whether phones may connect. Try the check again.");
  else if (win.shut) add('firewall', 'bad', 'Windows Firewall', 'Windows blocks all incoming connections. Turn off "Block all incoming connections" in Windows Security, under Firewall.');
  else if (win.block?.length) add('firewall', 'bad', 'Windows Firewall', 'A Windows rule blocks the bridge. This happens when someone chose Cancel in a Windows firewall message.', 'firewall');
  else if (win.on && !win.allow) add('firewall', 'bad', 'Windows Firewall', "Windows doesn't let phones reach the bridge yet.", 'firewall');
  else if (keptOut(win)) add('firewall', 'bad', 'Your network', `Windows treats your network${win.public[0] ? ` "${win.public[0]}"` : ''} as a public place, so phones on it can't connect. Is it your home, or another network you trust? Then make it private. Never do that in a cafe or hotel.`, 'network', "Windows treats the network as a public place, so phones on it can't connect.");
  else add('firewall', 'ok', 'Windows Firewall', 'Phones on your network can reach the bridge.');
  add('phones', phones ? 'ok' : 'warn', 'Phones', phones ? `${phones === 1 ? 'One phone is' : phones + ' phones are'} paired.` : 'No phone is paired yet.', phones ? undefined : 'pair');
  // ---- staying reachable
  if (win?.sleep > 0) {
    const m = Math.round(win.sleep / 60), t = m >= 60 ? `${Math.round(m / 6) / 10} hours` : `${m} minutes`;
    if (machine.keepAwake === 'always') add('sleep', 'ok', 'Sleep', 'The bridge keeps this PC awake.');
    else add('sleep', 'warn', 'Sleep', `This PC goes to sleep after ${t} without use${machine.keepAwake === 'work' ? ', except while the model works or a phone is connected' : ''}. The app can't reach it while it sleeps.`, 'awake');
  } else if (win) add('sleep', 'ok', 'Sleep', "This PC doesn't go to sleep by itself.");
  if (win && win.sleep !== 0) {
    if (win.wakes > 0) add('wake', 'ok', 'Waking up', `Windows lets your network cable wake this PC.${win.fast ? ' That works from sleep. After a shutdown, Windows Fast Startup can prevent it.' : ''}`);
    else add('wake', 'info', 'Waking up', win.wired?.length ? "The app can't wake this PC, because its network card isn't allowed to. The guide explains how to turn on Wake on LAN." : 'The app can only wake a PC that is connected with a network cable.');
  }
  try { const f = path.join(dataDir, '.check'); fs.writeFileSync(f, ''); fs.rmSync(f); } catch { add('files', 'bad', 'Settings folder', `The bridge can't save its settings in ${dataDir}.`, undefined, "The bridge can't save its settings."); }
  const worst = out.some(x => x.state === 'bad') ? 'bad' : out.some(x => x.state === 'warn') ? 'warn' : 'ok';
  return { worst, version: VERSION, bionic: version, node: process.version, list: out };
}
/** How many phones are paired, for when the check runs by itself. It counts as the bridge does, and only reads. */
export const pairedPhones = () => { const l = readJson(path.join(dataDir, 'phones.json'), []); return Array.isArray(l) ? l.filter(p => typeof p?.hash === 'string').length : 0; };
/** The same as plain text, for a bug report. It has no names, addresses or chats in it. */
export const asReport = r => [`Bionic Phone Bridge ${r.version}, Bionic ${r.bionic ?? 'not found'}, Node ${r.node}`, ...r.list.map(x => `[${x.state}] ${x.title}: ${(x.safe ?? x.text).replace(/\d{1,3}(\.\d{1,3}){3}/g, '(address)')}`)].join('\n');

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const os = await import('node:os');
  console.log(asReport(await checkSetup({ phones: pairedPhones(), addresses: Object.values(os.networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal).map(a => a.address) })));
  process.exit(0);
}
