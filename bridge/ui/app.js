'use strict';
const $ = id => document.getElementById(id), phone = window.Phone; // Phone: the Android side, absent in a plain browser
const NEW = { id: 'new', project: 'new', title: 'New chat' };
// What the app remembers. "store" is for one computer, "own" for the phone itself. The Android app keeps both, because a computer can have several addresses.
const keeps = (read, write, at) => ({ get: (k, d) => { try { return JSON.parse(phone?.[read] ? phone[read](k) : localStorage.getItem(at + k)) ?? d; } catch { return d; } }, set: (k, v) => { try { const j = JSON.stringify(v); phone?.[write] ? phone[write](k, j) : localStorage.setItem(at + k, j); } catch { /* full */ } } });
const store = keeps('load', 'save', ''), own = keeps('ownLoad', 'ownSave', 'own.');
const buzz = kind => phone?.haptic?.(kind);
let open = null, status = null, chats = store.get('chats', []), online = false, unpaired = false;

const where = (c, extra = '') => `project=${encodeURIComponent(c.project)}&id=${encodeURIComponent(c.id)}${extra}`;
const clock = t => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dayStart = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysAgo = t => Math.round((dayStart(new Date()) - dayStart(new Date(t))) / 864e5);
const shortTime = t => { const d = daysAgo(t); return d < 1 ? clock(t) : d < 7 ? new Date(t).toLocaleDateString(undefined, { weekday: 'short' }) : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
const fullTime = t => daysAgo(t) < 1 ? clock(t) : new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const group = t => { const d = daysAgo(t); return d < 1 ? 'Today' : d < 2 ? 'Yesterday' : d < 7 ? 'This week' : d < 31 ? 'This month' : 'Earlier'; };
const took = ms => ms < 1000 ? 'under 1 s' : ms < 60000 ? (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s' : ms < 3600000 ? `${Math.floor(ms / 60000)} min ${Math.round(ms % 60000 / 1000)} s` : `${Math.floor(ms / 3600000)} h ${Math.round(ms % 3600000 / 60000)} min`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const button = (text, go, cls = 'btn') => { const b = el('button', cls, text); b.onclick = go; return b; };

// ---- colours from the phone's wallpaper, when Android offers them ----
try { for (const [k, v] of Object.entries(JSON.parse(phone?.theme?.() || '{}'))) document.documentElement.style.setProperty('--' + k, v); } catch { /* keep our own */ }

// ---- bottom sheets ----
const sheet = $('sheet'), big = $('big');
let sheetDraw = null, pickPage = '';
function openSheet(draw) {
  sheetDraw = draw; draw();
  if (!sheet.open) { sheet.showModal(); history.pushState({ ...history.state, over: true }, ''); roots(); }
}
// Closing takes a moment, longer on a busy phone. What comes next waits until it is really closed.
let afterClose = null;
function closeThen(go) { if (!sheet.open && !big.open) return go(); afterClose = go; closeOver(); }
function closeOver() { pickPage = ''; if (sheet.open || big.open) history.back(); }
for (const d of [sheet, big]) { d.addEventListener('cancel', e => { e.preventDefault(); closeOver(); }); d.addEventListener('click', e => { if (e.target === d || d === big) closeOver(); }); }
const fillSheet = (title, ...nodes) => sheet.replaceChildren(el('div', 'grab'), ...(title ? [el('h2', '', title)] : []), ...nodes);
function action(name, text, go) { const b = el('button', 'do tap'); b.append(icon(name), el('span', '', text)); b.onclick = () => { closeThen(go); }; return b; }

// ---- which computer ----
let pcs = [], others = {}, moving = false; // others: what the other computers said last, by id
function readPcs() { try { pcs = JSON.parse(phone?.pcs?.() || '[]'); } catch { pcs = []; } }
readPcs();
const thisPc = () => pcs.find(p => p.current)?.name ?? status?.pc?.name ?? 'your PC';
const pcName = () => pcs.length > 1 ? thisPc() : 'your PC';
function drawPcPick() {
  const b = $('pcPick'), name = thisPc();
  b.hidden = !phone?.pcs || !!phone.offline?.();
  drawOthers();
  if (b.dataset.k === name) return;
  b.dataset.k = name; b.replaceChildren(el('span', '', name), icon('drop')); b.setAttribute('aria-label', `Using ${name}. Change computer`);
}
function pcAbout(p) {
  const s = p.current ? (online ? status : { online: false }) : others[p.id];
  if (!s || !p.current && s.online !== false && !s.model) return p.current ? 'Connecting' : 'Checking';
  if (s.unpaired) return 'Needs pairing again';
  if (s.online === false) return "Can't be reached";
  const m = s.model, bits = [m?.state === 'loaded' ? `${m.name} loaded` : m?.state === 'loading' ? `Loading ${m.name}` : `${m?.name ?? 'The model'} unloaded`];
  if (s.busy) bits[0] = `${m?.name ?? 'The model'} is working`;
  if (s.gpu) bits.push(...(s.gpu.watts != null ? [`${s.gpu.watts} W`] : []), `${s.gpu.temp} °C`);
  if (s.battery) bits.push(`battery ${batteryWords(s.battery)}`);
  return bits.join(', ');
}
function drawPcs() {
  const g = el('div'); g.setAttribute('role', 'radiogroup'); g.setAttribute('aria-label', 'Computer');
  for (const p of pcs) {
    const b = el('button', 'do choice tap'), s = el('span'); s.append(el('b', '', p.name), el('small', 'num', pcAbout(p))); b.append(icon('pc'), s);
    if (p.current) { const t = icon('check'); t.classList.add('tick'); b.append(t); }
    b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(!!p.current));
    b.onclick = () => { buzz('tap'); if (p.current) return closeOver(); phone.usePc(p.id); };
    g.append(b);
  }
  fillSheet('Computer', g, el('div', 'split'), action('plus', 'Add a computer', () => phone.addPc()), action('tune', 'Repair or remove connections', () => phone.managePcs()));
}
// The other computers stay connected too. When one is working or needs you, it shows above the chats.
let othersKey = '';
function drawOthers() {
  const rows = pcs.filter(p => !p.current).map(p => [p, others[p.id]]).filter(([, o]) => o?.asks?.length || o?.working?.length);
  const key = JSON.stringify(rows.map(([p, o]) => [p.id, p.name, o.asks?.map(c => c.id), o.working?.map(c => c.title)]));
  if (key === othersKey) return;
  othersKey = key;
  $('others').replaceChildren(...rows.map(([p, o]) => {
    const b = el('button', 'row'), l1 = el('div', 'l1'), l2 = el('div', 'l2 ' + (o.asks?.length ? 'ask' : 'on')), c = o.asks?.[0] ?? o.working[0];
    l1.append(el('strong', '', p.name)); l2.append(el('i', 'dot ' + (o.asks?.length ? 'ask' : 'on')), (o.asks?.length ? 'Needs your answer: ' : 'Working: ') + (c.title ?? 'a chat'));
    b.append(l1, l2); b.setAttribute('aria-label', `Switch to ${p.name}`); b.onclick = () => { buzz('tap'); phone.usePc(p.id); };
    return b;
  }));
}
function heardFrom(d) {
  const was = others[d.id], name = d.name;
  others[d.id] = { ...was, ...d, unpaired: !!d.unpaired };
  if (was?.asks && d.asks) for (const q of d.asks) if (!was.asks.some(x => x.key === q.key)) { buzz('ask'); toast(`${name}: The model needs your answer`); }
  if (was?.working && d.working) for (const c of was.working) if (!d.working.some(x => x.id === c.id) && !d.asks?.some(x => x.id === c.id)) toast(`${name} finished: ${c.title}`);
  readPcs(); drawPcPick();
  if (sheet.open && sheetDraw === drawPcs) drawPcs();
}
$('pcPick').onclick = () => { readPcs(); openSheet(drawPcs); phone.checkPcs(); };
// Moving a chat: first see whether it fits there, and offer to shorten it when it doesn't.
let mv = null; // { p, c, check, note }
const k = n => n < 1000 ? 'under 1K' : Math.round(n / 1000) + 'K';
function fit() { // compares this chat with the room the other computer reports
  const there = others[mv.p.id]?.pc, ch = mv.check;
  if (!there || !ch) return null;
  if (there.room == null) return { ok: true, old: true };
  const same = ch.thread != null && there.threads?.[ch.thread] != null, room = same ? there.threads[ch.thread] : there.room;
  if (same && (ch.news <= room || room >= 4000)) return { ok: ch.news <= room, need: ch.news, room, scope: 'news' };
  return { ok: ch.all <= there.room, need: ch.all, room: there.room, scope: 'all', full: same };
}
async function lookMove() {
  const m = mv;
  try { m.check = await get(`/api/move-check?${where(m.c, '&to=' + encodeURIComponent(m.p.name))}`); m.note = ''; } catch { m.note = `Can't reach ${thisPc()}.`; }
  if (mv !== m || !sheet.open || sheetDraw !== drawMove) return;
  drawMove();
  const j = m.check?.job;
  if (j && !['ready', 'failed'].includes(j.state) && !m.wanted) { m.wanted = true; drawMove(); } // started earlier and still going
  if (m.wanted && j?.state === 'ready') return carry();
  if (j && !['ready', 'failed'].includes(j.state) || !others[m.p.id]?.pc) setTimeout(() => { if (mv === m && sheet.open && sheetDraw === drawMove) lookMove(); }, 1500);
}
function carry() { mv.wanted = false; moving = true; buzz('tap'); drawMove(); phone.moveChat(mv.c.project, mv.c.id, mv.p.id); }
async function shorten(f) {
  const m = mv;
  m.wanted = true; buzz('tap');
  if (m.check.job?.state === 'ready' && m.check.job.scope === f.scope) return carry();
  const r = await post('/api/move-prepare', { project: m.c.project, id: m.c.id, room: f.room, scope: f.scope });
  if (mv !== m) return;
  if (r.error === 'nothing') return carry();
  if (r.error) { m.wanted = false; m.note = moveWhy[r.error] ?? "Couldn't start the summary. Try again."; return drawMove(); }
  lookMove();
}
function drawMove() {
  const { p, c, check: ch, note } = mv, o = others[p.id], f = fit(), j = ch?.job, say = t => el('p', 'about', t), out = [], d = el('div', 'acts');
  d.style.padding = '0 22px 10px';
  const stop = button('Cancel', () => { if (mv.wanted) post('/api/move-cancel', { id: c.id }); mv.wanted = false; closeOver(); });
  const bad = working || pending ? 'Wait until the model finishes in this chat.' : c.project === 'moved' ? 'Send a message here first.' : o?.online === false ? (o.unpaired ? moveWhy.unpaired : `${p.name} can't be reached. Check that it's on and its bridge is running.`) : note;
  const go = (text, run) => button(text, run, 'btn main');
  if (moving) { out.push(say(`Copying to ${p.name}`)); }
  else if (bad) { out.push(say(bad)); d.append(stop); }
  else if (!f) { out.push(say(`Checking whether it fits on ${p.name}`)); d.append(stop); }
  else if (mv.wanted && j && !['ready', 'failed'].includes(j.state)) {
    const t = j.seconds < 60 ? `${j.seconds} s` : `${Math.floor(j.seconds / 60)} min ${j.seconds % 60} s`;
    out.push(say(j.state === 'loading' ? `Loading the model on ${thisPc()} to write the summary, ${t}` : `The model is summarizing the older part${j.parts > 1 ? `, part ${j.part} of ${j.parts}` : ''}, ${t}`));
    if (chats.some(x => x.working && x.id !== c.id)) out.push(say('The model is also working in another chat, so this can take longer. That chat goes on.'));
    out.push(say('Keep the app open.')); d.append(stop);
  } else if (f.ok) {
    out.push(say(`This copies the conversation and the files the model made to ${p.name}, then opens it there. Nothing is deleted from ${thisPc()}. You can bring it back the same way.`));
    if (!f.old) out.push(say(`It fits: it needs about ${k(f.need)} tokens and there's room for ${k(f.room)}.`));
    d.append(stop, go('Continue there', carry));
  } else {
    const t = say(`This chat is too long for ${p.name}. It needs about ${k(f.need)} tokens and there's room for ${k(f.room)}.`); t.classList.add('warn'); out.push(t);
    if (j?.state === 'failed') out.push(say(j.error === 'unloaded' ? `The model couldn't be loaded on ${thisPc()}, so there is no summary.` : "The summary didn't work. Try again, or continue without it."));
    out.push(say(`The model can summarize the older part and keep the latest messages word for word. The whole conversation is saved as a file on ${p.name}, so the model can look things up. The chat on ${thisPc()} stays as it is.`));
    d.append(stop, go('Shorten and continue', () => shorten(f)));
    const skip = button('Continue without a summary', carry, 'link'); skip.style.margin = '0 12px'; out.last = skip;
  }
  if (f?.full && !bad && !moving) out.push(say(`The earlier copy on ${p.name} is nearly full, so this continues there in a new chat.`));
  if (ch && !bad && !moving && !mv.wanted) {
    if (ch.photos) out.push(say("Photos aren't copied."));
    if (ch.big.length) out.push(say(`Too large to copy: ${ch.big.slice(0, 3).join(', ')}${ch.big.length > 3 ? ` and ${ch.big.length - 3} more` : ''}.`));
  }
  fillSheet(`Continue on ${p.name}`, ...out, ...(d.childNodes.length ? [d] : []), ...(out.last ? [out.last] : []));
}
function moveSheet(p) { mv = { p, c: open, check: null, note: '', wanted: false }; phone.checkPcs(); openSheet(drawMove); lookMove(); }
const moveWhy = { gone: "This chat isn't on that computer any more.", working: 'The model is still working in this chat, or waiting for your answer.', waiting: 'Send a message here first.', unreachable: "One of the computers can't be reached. Check that both bridges are running.", unpaired: 'That computer no longer knows this phone. Pair it again.', old: 'That computer needs the newest bridge.' };

// ---- PC stats and loading the model ----
let asking = false, modelNote = '';
const modelState = () => status?.model?.state ?? null;
const canAnswer = () => status?.model?.canAnswer !== false;
function modelProblem(p) {
  if (p.code === 'memory') return p.low.map(l => `Free ${l.what} is ${l.free} GB and the model needs ${l.need} GB.`).join(' ') + ' Close some apps on your PC, then try again.';
  if (p.code === 'other') return 'Another model is loaded there. Unload it in LM Studio or Bionic first.';
  return p.code === 'unload' ? "The model didn't unload. Try again." : p.code === 'slow' ? 'Loading took too long. Check LM Studio on your PC.' : "The model didn't load. Check LM Studio on your PC.";
}
async function setModel(doing, force, model) {
  asking = false; modelNote = ''; buzz('tap');
  const r = await post('/api/model', { action: doing, force, model });
  if (r.error === 'working') asking = 'working';
  else if (r.error && r.error !== 'changing') modelNote = "Your PC didn't answer. Try again.";
  await tick();
}
const stripBattery = b => { const s = el('span', 'stripBattery'); s.append(icon(b.charging ? 'charging' : 'battery'), el('b', '', b.percent + '%')); s.setAttribute('aria-label', 'Battery ' + batteryWords(b)); return s; };
const batteryWords = b => `${b.percent}%, ${b.charging ? 'charging' : b.plugged ? 'plugged in' : 'on battery'}`;
function batteryRow(b) {
  const low = b.percent <= 20 && !b.plugged, d = el('div', 'batteryRow' + (low ? ' low' : ''));
  d.append(icon(b.charging ? 'charging' : 'battery'), el('b', 'num', b.percent + '%'), el('span', '', b.charging ? 'Charging' : b.plugged ? 'Plugged in, not charging' : low ? 'On battery, plug it in soon' : 'On battery'));
  return d;
}
function fanRow(f, cpu) {
  const d = el('div', 'batteryRow');
  d.append(icon('fan'), el('b', 'num', f.rpm.toLocaleString() + ' RPM'), el('span', 'num', f.percent != null && f.rpm ? `GPU fan, ${f.percent}% of maximum` : f.rpm || cpu != null ? 'GPU fan' : 'GPU fan is stopped'));
  if (cpu != null) d.append(el('b', 'num', cpu.toLocaleString() + ' RPM'), el('span', '', 'CPU fan'));
  return d;
}
function stat(name, value, unit, part, high, under, hot) {
  const d = el('div', '', name), b = el('b', 'num', String(value)), m = el('span', 'meter' + (part > high ? ' high' : '')), i = el('i');
  b.append(el('small', '', ' ' + unit)); i.style.width = Math.min(100, part * 100) + '%'; m.append(i); d.append(b, m); if (under) d.append(el('span', 'num under' + (hot ? ' bad' : ''), under));
  return d;
}
function pcCard(box, inSheet) {
  const m = status?.model, s = modelState(), top = el('div', 'pcTop'), words = el('div');
  const busy = status?.busy || chats.some(c => c.working), bad = modelNote || (m?.problem ? modelProblem(m.problem) : '');
  const say = (a, b, cls) => words.append(el('b', '', a), el('span', cls ?? '', b));
  top.append(words);
  const name = m?.name ?? 'The model';
  if (phone?.offline?.()) { say('No computer yet', 'Your chats stay on this phone'); top.append(button('Connect', () => phone.addPc(), 'btn main')); return box.replaceChildren(top); }
  if (!online && status !== null || !online && net.misses > 1) { say(`Can't reach ${pcName()}`, phone?.canWake?.() ? 'It may be asleep. New chats start on this phone.' : 'New chats start on this phone.'); top.prepend(el('i', 'dot off')); if (phone?.canWake?.()) { const w = button('Wake it', () => { buzz('tap'); w.disabled = true; setTimeout(() => { w.disabled = false; }, 8000); phone.wakePc(); }, 'btn main'); top.append(w); } return box.replaceChildren(top); }
  if (!s) say(name, 'Checking');
  else if (m.seconds != null) { say(`${s === 'loading' ? 'Loading' : 'Unloading'} ${name}`, `${m.seconds} s`); top.prepend(el('i', 'dot on')); }
  else if (asking) { say(`Unload ${name}?`, busy || asking === 'working' ? "It's working. Unloading cuts it off." : 'It has to load again before the next message.'); top.append(button('Cancel', () => { asking = false; drawPc(); }, 'link'), button('Unload', () => setModel('unload', !!(busy || asking === 'working')), 'btn main')); }
  else if (s === 'loaded') { say(`${name} is loaded`, bad || (busy ? 'Working' : 'Ready' + (m.minutesLeft ? `, unloads in ${m.minutesLeft} min` : '')), bad && 'bad'); top.prepend(el('i', 'dot' + (busy ? ' on' : ''))); top.append(button('Unload', () => { asking = true; modelNote = ''; drawPc(); })); }
  else { say(bad ? `${name} is not loaded` : `${name} is unloaded`, bad || 'Memory is free for other things', bad && 'bad'); top.prepend(el('i', 'dot off')); top.append(button('Load', () => setModel('load'), 'btn main')); }
  const g = status?.gpu, r = status?.ram, stats = el(inSheet ? 'div' : 'button', 'stats');
  if (!inSheet) { stats.onclick = pcSheet; stats.setAttribute('aria-label', 'PC details'); }
  if (g?.watts != null) stats.append(stat('GPU power', g.watts, 'W', g.limit ? g.watts / g.limit : 0, .97, `Core ${g.temp} °C`, g.temp >= 85));
  if (g) stats.append(stat('GPU memory', g.usedGB, `/ ${g.totalGB} GB`, g.usedGB / g.totalGB, .96, g.memTemp != null ? `Memory ${g.memTemp} °C` : '', g.memTemp >= 100));
  if (r) stats.append(stat('RAM', r.usedGB, `/ ${r.totalGB} GB`, r.usedGB / r.totalGB, .9, `${(r.totalGB - r.usedGB).toFixed(1)} GB free`));
  box.replaceChildren(top, stats, ...(g?.fan ? [fanRow(g.fan, status.cpuFan)] : []), ...(status?.battery ? [batteryRow(status.battery)] : []), ...(status?.speed ? [speedRow(status.speed, () => { if (!inSheet) return openSpeed(); closeThen(openSpeed); })] : []));
}
let pcKey = '';
function drawPc() {
  const key = JSON.stringify([status?.model, status?.gpu, status?.cpuFan, status?.ram, status?.busy, status?.speed, status?.battery, asking, modelNote, online, net.misses > 1, chats.some(c => c.working)]);
  if (key === pcKey) return;
  pcKey = key;
  if (!open) pcCard($('pc'));
  if (sheet.open && sheetDraw === drawPcSheet) drawPcSheet();
  $('strip').hidden = !online;
  const g = status?.gpu, r = status?.ram, bit = (a, b) => { const s = el('span', '', a + ' '); s.append(el('b', '', b)); return s; };
  $('strip').replaceChildren(...(g ? [bit('GPU', g.watts != null ? g.watts + ' W' : g.temp + ' °C'), bit(status?.battery ? 'VRAM' : 'GPU memory', g.usedGB + ' GB')] : []), ...(r ? [bit('RAM', r.usedGB + ' GB')] : []), ...(status?.battery ? [stripBattery(status.battery)] : []));
}
function drawPcSheet() {
  const card = el('div', 'pc'), dl = el('dl', 'num'), add = (a, b) => dl.append(el('dt', '', a), el('dd', '', b));
  pcCard(card, true);
  const g = status?.gpu, r = status?.ram;
  if (g) { add('GPU load', g.use + '%'); add('GPU temperature', g.temp + ' °C'); if (g.memTemp != null) add('GPU memory temperature', g.memTemp + ' °C'); if (g.hotSpot != null) add('GPU hot spot', g.hotSpot + ' °C'); if (g.fan) { g.fan.all.forEach((rpm, i, a) => add(a.length > 1 ? `GPU fan ${i + 1}` : 'GPU fan', rpm.toLocaleString() + ' RPM')); if (g.fan.max) add('GPU fan maximum', g.fan.max.toLocaleString() + ' RPM'); } else if (g.fan === null) add('GPU fan', 'Not reported'); if (g.limit) add('GPU power limit', g.limit + ' W'); }
  if (status?.cpuFan != null) add('CPU fan', status.cpuFan.toLocaleString() + ' RPM');
  if (r) add('RAM free', (r.totalGB - r.usedGB).toFixed(1) + ' GB');
  if (open && used != null) add('Context used', `${used.toLocaleString()} of ${status.context.toLocaleString()}`);
  const parts = [card, dl];
  if (typeof status?.model?.idleUnload === 'boolean') {
    const on = status.model.idleUnload, b = el('button', 'do tap' + (on ? ' on' : ''));
    b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(on));
    b.append(el('span', '', 'Unload the model after 30 minutes idle'), el('i', 'switch'));
    b.onclick = async () => { buzz('tap'); const r = await post('/api/model', { action: 'idle', on: !on }); if (r.error) toast(why[r.error] ?? why.failed); await tick(); if (sheet.open && sheetDraw === drawPcSheet) drawPcSheet(); };
    parts.push(b);
  }
  if (phone?.record && status?.voice) {
    const { key, on } = status.voice, b = el('button', 'do tap' + (key && on ? ' on' : ''));
    b.append(el('span', '', key ? 'Gemini voice typing' : 'Set up Gemini voice typing'));
    if (key) { b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(on)); b.append(el('i', 'switch')); } else b.append(icon('next'));
    b.onclick = key ? async () => { buzz('tap'); const r = await post('/api/model', { action: 'voice', on: !on }); if (r.error) toast(why[r.error] ?? why.failed); await tick(); if (sheet.open && sheetDraw === drawPcSheet) drawPcSheet(); } : () => { closeThen(voiceHelp); };
    parts.push(b);
  }
  if (phone?.notifications) {
    const on = phone.notifications(), b = el('button', 'do tap' + (on ? ' on' : ''));
    b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(on));
    b.append(el('span', '', 'Notify me when the model finishes or needs me'), el('i', 'switch'));
    b.onclick = () => { phone.setNotifications(!on); buzz('tap'); setTimeout(() => { if (sheet.open && sheetDraw === drawPcSheet) drawPcSheet(); }, 80); };
    parts.push(b);
  }
  parts.push(...moreSettings());
  if (status?.pc?.backup != null) {
    const b = el('button', 'do tap'); b.append(el('span', '', 'Backup pairing code'), el('span', 'val', status.pc.backup ? 'Made ' + shortTime(status.pc.backup) : 'None'), icon('next'));
    b.onclick = () => { closeThen(() => openSheet(drawBackup)); };
    parts.push(b);
  }
  fillSheet(pcs.length > 1 ? thisPc() : 'Your PC', ...parts);
}
// ---- a code for pairing again when nobody is at the computer. It is shown once and never kept in the app. ----
function drawBackup() {
  const name = thisPc(), has = status?.pc?.backup, d = el('div', 'acts'), say = t => el('p', 'about', t);
  d.style.padding = '0 22px 10px';
  const make = button(has ? 'Make a new one' : 'Make a code', async () => {
    make.disabled = true; buzz('tap');
    const r = await post('/api/backup-code', { action: 'make' });
    if (!r.code) { make.disabled = false; return toast(`${name} didn't answer. Try again.`); }
    tick(); showBackup(r);
  }, 'btn main');
  d.append(button('Close', closeOver), make);
  fillSheet('Backup pairing code', say(`If this phone ever loses its connection to ${name}, or you get a new phone, this code lets you pair again without anyone at the computer. It works once and doesn't expire.`),
    say('Anyone who has this code and can reach your network could pair with this computer. Keep it in your password manager.'),
    ...(has ? [say(`You made one ${fullTime(has)}. It can't be shown again. A new one replaces it.`)] : []), d,
    ...(has ? [action('x', 'Remove the backup code', async () => { const r = await post('/api/backup-code', { action: 'remove' }); toast(r.ok ? 'Backup code removed' : `${name} didn't answer. Try again.`); tick(); })] : []));
}
function showBackup(r) {
  const code = r.code.match(/.{1,5}/g).join('-'), d = el('div', 'acts'), at = r.addresses?.[0] ?? '';
  d.style.padding = '0 22px 10px';
  d.append(button('Copy', () => copy(`Bionic Phone backup code for ${thisPc()}: ${code}${at ? `\nAddress: ${at}` : ''}`)), button('I saved it', closeOver, 'btn main'));
  sheetDraw = null; // nothing may redraw over the code
  fillSheet('Save this code now', el('p', 'code10', code), el('p', 'about', "It won't be shown again. Copy it to your password manager, together with the address."), ...(at ? [el('p', 'about', 'Address: ' + at)] : []), d);
}
const pcSheet = () => openSheet(drawPcSheet);

// ---- model and thinking level, kept by Bionic for each chat ----
const LEVELS = { off: ['Off', 'Answers right away'], on: ['On', 'Thinks before answering'], low: ['Low', 'A quick think first'], medium: ['Medium', 'A balanced amount of thinking'], high: ['High', 'Thinks carefully'], xhigh: ['Extra high', 'Slowest, for hard problems'] };
let models = store.get('models', []), changing = '', swapTo = '', pickNote = '';
let fresh = store.get('fresh', {}); // what new chats start with: { model, level }
const SHELLS = { 'Ask every time': 'The model waits for your OK before each command', 'Auto Review': 'The model checks commands itself and asks about risky ones', 'Allow all': 'Every command runs without asking', Off: "The model can't run commands" };
const shellNow = () => !open ? '' : open.id === 'new' ? fresh.shell ?? '' : live?.shell || shellSaved;
let shellSaved = ''; // for a chat that isn't open on the PC
let shellAsk = false;
// Bionic gives a chat without messages a new id when its settings change.
function newId(c, id) { if (!id || id === c.id) return; c.id = id; if (open === c) { history.replaceState({ ...history.state, chat: c }, ''); listen(); } }
function drawShell() {
  const now = shellNow(), g = el('div'); g.setAttribute('role', 'radiogroup'); g.setAttribute('aria-label', 'Commands');
  const set = async want => {
    const c = open; shellAsk = false; buzz('tap');
    if (c.id === 'new') { fresh = { ...fresh, shell: want }; store.set('fresh', fresh); return closeOver(); }
    changing = want; drawShell();
    const r = await post('/api/chat-settings', { project: c.project, id: c.id, shell: want }, { again: true });
    changing = ''; newId(c, r.id); if (r.error) toast(why[r.error] ?? why.noshell); else if (live && open === c) live = { ...live, shell: r.shell };
    if (sheet.open && sheetDraw === drawShell) r.error ? drawShell() : closeOver();
  };
  for (const [name, about] of Object.entries(SHELLS)) {
    if (name === 'Allow all' && status?.pc?.answers === false && now !== name) continue; // turned off on the PC
    const b = el('button', 'do choice tap'), s = el('span'); s.append(el('b', '', name), el('small', '', changing === name ? 'Changing' : about)); b.append(s);
    if (now === name) { const t = icon('check'); t.classList.add('tick'); b.append(t); }
    b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(now === name)); b.disabled = !!changing;
    b.onclick = () => now === name ? closeOver() : name === 'Allow all' ? (shellAsk = true, drawShell()) : set(name); g.append(b);
  }
  const extra = [];
  if (shellAsk) { const d = el('div', 'acts'), t = el('p', 'about', 'In this chat, the model could then run any command on your PC without asking, including deleting files.'); t.classList.add('warn'); d.style.padding = '0 22px 10px'; d.append(button('Cancel', () => { shellAsk = false; drawShell(); }), button('Allow all', () => set('Allow all'), 'btn main')); extra.push(t, d); }
  fillSheet('Commands in this chat', ...(open?.id !== 'new' && !status?.canSend ? [bionicNote()] : [g, ...extra]));
}
const lastPick = {}; // shown while the connection is down
const byLabel = (l, title = '') => { const same = models.filter(m => m.label === l); return same.find(m => m.quant && title.includes(m.quant)) ?? same[0]; };
async function loadModels() { try { models = await get('/api/models'); store.set('models', models); } catch { /* keep the last list */ } }
const isNew = c => c?.id === 'new' || c?.project === 'moved' || c?.project === 'phone'; // not in Bionic yet
const chosen = () => !open ? {} : isNew(open) ? { model: models.find(m => m.key === fresh.model) ?? models.find(m => m.key === status?.model?.key), level: fresh.level ?? '' } : (live?.model && (lastPick[open.id] = { model: byLabel(live.model, live.title), label: live.model, level: live.level ?? '' })) || lastPick[open.id] || { level: '' };
function drawPick() {
  const b = $('pick'), c = chosen(), name = c.model?.name ?? c.label ?? '', key = name + '|' + c.level;
  b.hidden = !open || open.project === 'phone' || !name && !c.level && !isNew(open) && !status?.canSend;
  if (b.dataset.k === key) return;
  b.dataset.k = key;
  b.replaceChildren(el('b', '', name || 'Model'), ...(c.level ? [el('span', '', c.level)] : []), icon('drop'));
  b.setAttribute('aria-label', `Model ${name || 'not known'}, thinking ${c.level || 'default'}. Change`);
}
async function choose(what, name) {
  const c = open;
  pickNote = '';
  if (isNew(c)) { fresh = { ...fresh, ...what }; if (what.model) { const s = models.find(m => m.key === what.model)?.start; if (s) fresh.level = LEVELS[s][0]; else delete fresh.level; } store.set('fresh', fresh); buzz('tap'); drawPickSheet(); drawPick(); return true; }
  changing = name; buzz('tap'); drawPickSheet();
  const r = await post('/api/chat-settings', { project: c.project, id: c.id, ...what });
  changing = ''; newId(c, r.id);
  if (r.error) pickNote = r.error === 'busy' ? 'The model is working in this chat. Change it when it finishes.' : why[r.error] ?? "Bionic didn't accept the change. Try again.";
  else if (open === c) { live = { working, ...live, title: '', model: r.model, level: r.level }; if (what.level) { fresh = { ...fresh, level: r.level }; store.set('fresh', fresh); } }
  if (sheet.open && sheetDraw === drawPickSheet) drawPickSheet();
  drawPick();
  return !r.error;
}
async function swap(m) {
  if (!await choose({ model: m.key }, m.key)) return;
  swapTo = '';
  if (!(status?.model?.state === 'loaded' && status.model.key === m.key)) { await setModel('load', true, m.key); closeOver(); toast(`Loading ${m.name}`); }
}
let pickReady = null;
function drawPickSheet() {
  pickReady = !!status?.canSend;
  const c = chosen(), loadedKey = status?.model?.state === 'loaded' ? status.model.key : null, busy = status?.busy || chats.some(x => x.working);
  const row = (title, about, on, go, tag) => {
    const b = el('button', 'do choice tap'), s = el('span'), t = el('b', '', title); if (tag) t.append(el('i', 'tag', tag)); s.append(t, el('small', '', about)); b.append(s);
    if (on) { const t = icon('check'); t.classList.add('tick'); b.append(t); }
    b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(!!on)); b.disabled = !!changing; b.onclick = go; return b;
  };
  const group = (name, rows) => { const g = el('div'); g.setAttribute('role', 'radiogroup'); g.setAttribute('aria-label', name); g.append(...rows); return g; };
  if (!isNew(open) && !status?.canSend) return fillSheet('Model', bionicNote());
  const m = c.model, note = pickNote ? [el('p', 'about', pickNote)] : [], off = !isNew(open) && !c.level && live;
  if (pickPage) {
    const top = el('div', 'sheetTop'); top.append(iconButton('back', 'Back to models', () => { pickPage = ''; drawPickSheet(); }), el('h2', '', 'Thinking'));
    const levels = (m?.levels ?? ['off', 'low', 'high', 'xhigh']).filter(l => LEVELS[l]);
    if (!levels.length) return fillSheet('', top, ...note, el('p', 'about', "This model doesn't have thinking levels."));
    return fillSheet('', top, ...note, group('Thinking', levels.map(l => {
      const [name, about] = LEVELS[l], on = c.level === name || l === 'off' && off;
      return row(name, changing === name ? 'Changing' : about, on, async () => { if (on || await choose({ level: name }, name)) closeOver(); }, m?.usual === l && 'Default');
    })));
  }
  const rows = models.map(x => {
    if (swapTo !== x.key) return row(x.name, changing === x.key ? 'Changing' : x.about + (loadedKey === x.key ? ', loaded' : ''), m?.key === x.key, async () => {
      if (m?.key === x.key) return closeOver();
      if (loadedKey === x.key) { if (await choose({ model: x.key }, x.key)) closeOver(); return; }
      swapTo = x.key; drawPickSheet();
    });
    const d = el('div', 'acts'), box = el('div'), yes = button(changing ? 'Switching' : 'Switch', () => swap(x), 'btn main'), no = button('Cancel', () => { swapTo = ''; drawPickSheet(); });
    d.style.padding = '0 22px 10px'; yes.disabled = no.disabled = !!changing; d.append(no, yes);
    box.append(el('p', 'about', `Switch to ${x.name}? ` + (busy ? 'The model is working now, and switching cuts it off. ' : loadedKey ? `This unloads ${status.model.name} first. ` : '') + 'Loading can take a minute.'), d);
    return box;
  });
  const think = el('button', 'do tap'); think.disabled = !!changing;
  think.append(el('span', '', 'Thinking'), el('span', 'val', off ? 'Off' : c.level || 'Default'), icon('next'));
  think.onclick = () => { pickPage = 'thinking'; pickNote = ''; swapTo = ''; buzz('tap'); drawPickSheet(); };
  fillSheet('Model', ...note, group('Model', rows), ...(c.label && !m ? [el('p', 'about', `This chat uses ${c.label}, which can't be switched from here.`)] : []), el('div', 'split'), think, ...(open.project === 'moved' ? [] : [shellRow()]));
}
function shellRow() { const b = el('button', 'do tap'); b.append(el('span', '', 'Commands'), el('span', 'val', shellNow() || "Bionic's default"), icon('next')); b.onclick = () => { shellAsk = false; closeThen(() => openSheet(drawShell)); }; return b; }
$('pick').onclick = async () => { swapTo = ''; pickNote = ''; pickPage = ''; openSheet(drawPickSheet); await loadModels(); if (sheet.open && sheetDraw === drawPickSheet && !changing) drawPickSheet(); };

// ---- speaking a message ----
const voiceHelp = () => openSheet(() => fillSheet('Gemini voice typing', el('p', 'about', "Google's Gemini Transcribe 1 understands speech better than ordinary voice typing. It removes filler words and follows corrections as you speak."),
  el('p', 'about', "Your recordings go to Google. With a free key, Google may use them to improve its products. Your PC doesn't keep them."),
  el('p', 'about', 'To turn it on, click the Bionic Phone icon next to the clock on your PC, choose Gemini key, and paste your own key from aistudio.google.com/apikey.')));
let recording = null, recTimer = 0;
const voiceWhy = { nokey: 'Gemini voice typing has no key yet.', badkey: 'Google refused the key. Save it again on your PC.', limit: "You've reached Google's limit for now. Try again later.", silent: "Didn't hear any words.", google: "Couldn't reach Gemini. Try again.", unsure: "Your PC didn't answer. Try again.", bad: "The recording couldn't be used." };
// The voice meter: one bar for each moment, as tall as you were loud, moving left across the message box.
const BAR = 3, GAP = 3, EACH = 55; // px, px, ms per bar
function meter(canvas) {
  const c = canvas.getContext('2d'), bars = [], ink = getComputedStyle(document.documentElement), on = ink.getPropertyValue('--accent'), off = ink.getPropertyValue('--line');
  let from = performance.now(), seen = 0, loud = 0;
  const frame = now => {
    if (!canvas.isConnected || !recording || recording.busy) return; // stays on screen as it was while the words are worked out
    const v = phone.level(); // the loudest moment since the last look, up to 32767
    if (v > 0) loud = Math.max(loud, Math.min(1, Math.max(0, (20 * Math.log10(v / 32767) + 40) / 34))); // speech is about -30 to -6 dB
    for (; now - from >= EACH * (seen + 1); seen++) { bars.push(Math.max(loud, (bars.at(-1) ?? 0) * .55)); loud = 0; if (bars.length > 400) bars.shift(); }
    const w = canvas.clientWidth, h = canvas.clientHeight, r = devicePixelRatio || 1, step = BAR + GAP;
    if (canvas.width !== Math.round(w * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
    c.setTransform(r, 0, 0, r, 0, 0); c.clearRect(0, 0, w, h);
    const slide = calm.matches ? 0 : ((now - from) / EACH - seen) * step;
    for (let i = 0, x = w - BAR - slide; x > -step; i++, x -= step) {
      const b = bars[bars.length - 1 - i], tall = b == null ? BAR : BAR + b * (h - 10 - BAR);
      c.fillStyle = b == null ? off : on; c.beginPath(); c.roundRect(x, (h - tall) / 2, BAR, tall, BAR / 2); c.fill();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
function drawRec() {
  const on = !!recording, box = $('rec'); box.hidden = !on; $('tools').hidden = text.hidden = on; text.disabled = on; box.classList.toggle('busy', !!recording?.busy);
  if (!on) { clearInterval(recTimer); box.replaceChildren(); return; }
  if (recording.busy) { const l = box.querySelector('.line'); if (l) l.replaceChildren(el('span', '', recording.send ? 'Writing it down, then sending' : 'Writing it down')); return; }
  const wave = el('canvas'), line = el('div', 'line'), time = el('span', 'num', '0:00');
  wave.id = 'wave'; wave.setAttribute('role', 'img'); wave.setAttribute('aria-label', 'Listening. The bars move with your voice.');
  const done = send => { if (!recording || recording.busy) return; buzz('tap'); recording.busy = true; recording.send = send; clearInterval(recTimer); drawRec(); phone.stopRecording(true); };
  const go = el('button', 'send'); go.setAttribute('aria-label', 'Send what you said'); go.append(icon('send')); go.onclick = () => done(true); go.disabled = !status?.canSend || working;
  line.append(iconButton('x', 'Cancel recording', () => { phone.stopRecording(false); recording = null; drawRec(); drawSend(); }), time, iconButton('check', 'Put it in the message box', () => done(false)), ...(go.disabled ? [] : [go]));
  box.replaceChildren(wave, line);
  meter(wave);
  clearInterval(recTimer);
  recTimer = setInterval(() => { if (!recording || recording.busy) return; const s = Math.floor((Date.now() - recording.at) / 1000); time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; if (s >= 300) done(false); }, 250);
}
async function heard(audio) {
  const c = open, send = recording?.send, r = await post('/api/voice', { audio, type: 'audio/ogg' });
  recording = null; drawRec();
  if (r.error) { drawSend(); return toast(voiceWhy[r.error] ?? voiceWhy.google); }
  if (open !== c) { if (c) { drafts[c.id] = ((drafts[c.id] ?? '').trimEnd() + ' ' + r.text).trim(); store.set('drafts', drafts); } return; }
  setText((text.value ? text.value.trimEnd() + ' ' : '') + r.text);
  if (send && !goBtn.disabled && !goBtn.classList.contains('stop')) goBtn.click(); else text.focus();
}

// ---- chat list ----
let howMany = 30, chatsTag = '', showHidden = false;
async function fetchChats(quiet = true) { const d = await get(`/api/chats?n=${howMany}&since=${encodeURIComponent(chatsTag)}`, { quiet }); if (d.same) return; chats = d.list; chatsTag = d.tag; store.set('chats', chats.slice(0, 40)); }
async function label(c, what, words) { const r = await post('/api/label', { id: c.id, ...what }, { again: true }); if (r.error) return toast(why[r.error] ?? "It wasn't saved."); chatsTag = ''; await fetchChats().catch(() => {}); listKey = ''; if (!open) drawList(); if (words) toast(words); }
function chatSheet(c) {
  buzz('long');
  openSheet(() => fillSheet(c.title, action('pen', 'Rename', () => renameSheet(c)), action('pin', c.pin ? 'Unpin' : 'Pin to the top', () => label(c, { pin: !c.pin })), action(c.hidden ? 'eye' : 'x', c.hidden ? 'Show in the list again' : 'Hide from the list', () => label(c, { hide: !c.hidden }, c.hidden ? '' : 'Hidden. It comes back when something happens in it.')), el('p', 'about', 'Names, pins and hidden chats are only for this app. Nothing changes in Bionic.')));
}
function renameSheet(c) {
  openSheet(() => { const i = el('input', 'field'), d = el('div', 'acts'); i.value = c.title; i.maxLength = 100; i.setAttribute('aria-label', 'Name'); d.style.padding = '0 22px 10px';
    const ok = button('Save', () => { closeOver(); label(c, { name: i.value }); if (open?.id === c.id && i.value.trim()) $('title').textContent = open.title = i.value.trim(); }, 'btn main'); i.onkeydown = e => { if (e.key === 'Enter') ok.click(); };
    d.append(button('Cancel', closeOver), ok); fillSheet('Rename in this app', i, d); setTimeout(() => { i.focus(); i.select(); }, 60); });
}
let listKey = '', hits = null, searchTimer;
function drawList() {
  const q = $('find').value.trim().toLowerCase();
  const key = JSON.stringify([q, hits, onPhone().map(c => [c.id, c.updated, c.preview, c.waits]), later.length, chats.map(c => [c.id, c.updated, c.title, c.working, c.ask, c.preview, c.from, c.pin, c.hidden, c.queued, c.held]), howMany, showHidden, online]) + Math.floor(Date.now() / 60000);
  if (key === listKey) return;
  listKey = key;
  const inText = new Map((q && hits?.q === q ? hits.list : []).map(h => [h.id, h.text]));
  const listed = [...onPhone(), ...chats], found = listed.filter(c => !q || (c.title + ' ' + c.projectName).toLowerCase().includes(q) || inText.has(c.id));
  const out = [];
  let last = '';
  const pinned = c => c.pin && !q, named = c => pinned(c) ? 'Pinned' : group(c.updated);
  const put = found.filter(c => !c.hidden || q || c.ask || c.working), hiddenOnes = found.length - put.length;
  if (showHidden) put.push(...found.filter(c => !put.includes(c)));
  for (const c of [...put.filter(pinned), ...put.filter(c => !pinned(c))]) {
    if (!q && named(c) !== last) out.push(el('h2', 'when', last = named(c)));
    const b = el('button', 'row'), l1 = el('div', 'l1'), l2 = el('div', 'l2');
    l1.append(el('strong', '', c.title), el('time', 'num', shortTime(c.updated)));
    if (c.ask) { l2.className = 'l2 ask'; l2.append(el('i', 'dot ask'), 'Needs your answer'); }
    else if (c.working) { l2.className = 'l2 on'; l2.append(el('i', 'dot on'), 'Working'); }
    else if (c.waits) { l2.className = 'l2'; l2.textContent = 'Waiting for ' + pcName(); }
    else if (laterIn(c.id).length) { l2.className = 'l2'; l2.textContent = plural(laterIn(c.id).length, 'message') + ' waiting for ' + pcName(); }
    else if (c.queued) { l2.className = 'l2 ' + (c.held ? 'ask' : ''); l2.textContent = c.held ? 'A message was not sent' : plural(c.queued, 'message') + ' waiting'; }
    else l2.textContent = inText.get(c.id) ?? ((c.from ? `From ${c.from}: ` : c.projectName !== 'No Project' ? c.projectName + ': ' : '') + (c.preview || 'No messages yet'));
    b.append(l1, l2); b.onclick = () => go(c);
    b.addEventListener('contextmenu', e => { e.preventDefault(); if (c.project === 'phone') phoneChatSheet(c); else if (c.project !== 'moved') chatSheet(c); });
    out.push(b);
  }
  if (!q && (hiddenOnes || showHidden)) out.push(button(showHidden ? 'Leave out hidden chats' : `Show ${plural(hiddenOnes, 'hidden chat')}`, () => { showHidden = !showHidden; listKey = ''; drawList(); }, 'link'));
  if (!q && chats.length >= howMany) { const b = button('Show older chats', () => pressing(b, async () => { howMany = Math.min(300, howMany + 60); chatsTag = ''; try { await fetchChats(false); } catch { howMany -= 60; toast("Couldn't load older chats"); } listKey = ''; drawList(); }), 'link'); out.push(b); }
  if (!out.length) out.push(el('p', 'empty', q ? (hits?.q === q ? 'Nothing matches your search.' : 'Searching') : online || phone?.offline?.() ? 'No chats yet. Start one with the button below.' : 'Connecting'));
  $('rows').replaceChildren(...out);
}
$('find').oninput = () => {
  drawList(); clearTimeout(searchTimer);
  const q = $('find').value.trim().toLowerCase();
  if (q.length > 1) searchTimer = setTimeout(async () => { try { hits = { q, list: await get('/api/search?q=' + encodeURIComponent(q), { most: 45000 }) }; } catch { hits = { q, list: [] }; } if (!open) drawList(); }, 300);
  else hits = q ? { q, list: [] } : null;
};

// ---- one chat ----
const cache = new Map(); // chats already fetched, so they open at once
const opened = new Set(); // which thinking and step sections are open
const views = new Map(); // reuse what hasn't changed, so open sections and scrolling stay put
const log = $('log'), scroll = $('scroll');
let start = -1, queue = [], loadFailed = false;
let version = '', used = null, items = [], working = false, live = null, draft = '', draftDone = false, pending = null, since = 0, doing = '';

function fold(key, head, fill, cls) {
  const d = el('details', cls), s = el('summary');
  s.append(...head); d.append(s);
  let filled = false;
  const go = () => { if (!filled) { filled = true; fill(d); } };
  if (opened.has(key)) { d.open = true; go(); }
  d.addEventListener('toggle', () => { d.open ? (opened.add(key), go()) : opened.delete(key); });
  return d;
}
const flat = s => s.replace(/\s+/g, ' ').trim();
function stepView(c, key, s) {
  const label = (t, d) => { const x = el('span'); x.append(el('b', '', t)); if (d) x.append(el('span', 'd', d)); return x; };
  if (s.kind === 'think') return fold(key, [label('Thinking', flat(s.text).slice(0, 120)), icon('next')], d => { const b = el('div', 'in md'); d.append(b); fillThought(c, s, b); });
  const running = !s.done && !s.stopped && working;
  const head = [label(s.title + (s.done || s.stopped ? '' : running ? ', running' : ', no result'), s.detail), icon('next')];
  if (running) head.unshift(el('i', 'dot on'));
  return fold(key, head, async d => {
    const b = el('div', 'in'); d.append(b); const calmDown = slowly(b);
    try {
      const r = await get(`/api/step?${where(c, '&call=' + encodeURIComponent(s.id))}`), out = [];
      for (const p of r.input) out.push(el('h3', '', p.name), el('pre', '', p.value));
      if (r.output != null) out.push(el('h3', '', 'Result'), el('pre', '', r.output || '(empty)'));
      calmDown(); b.replaceChildren(...out);
    } catch { calmDown(); b.replaceChildren(el('p', '', "Couldn't load this step. Close it and try again.")); d.addEventListener('toggle', () => views.clear(), { once: true }); }
  });
}
// Long thinking is only fetched when you open it.
async function fillThought(c, s, box) {
  if (!s.entry) return box.append(render(s.text));
  const calmDown = slowly(box);
  try { const r = await get(`/api/step?${where(c, `&entry=${s.entry}&part=${s.part}`)}`); calmDown(); box.replaceChildren(render(r.text)); }
  catch { calmDown(); box.replaceChildren(render(s.text + '…'), button('Load the rest', () => { box.replaceChildren(); fillThought(c, s, box); }, 'link')); }
}
// ---- saving files the model made ----
const bytes = n => n < 1000 ? n + ' bytes' : n < 1e6 ? (n / 1e3).toFixed(n < 1e4 ? 1 : 0) + ' KB' : (n / 1e6).toFixed(1) + ' MB';
function save(url, name) {
  buzz('tap');
  if (phone?.download) { if (!phone.cancelDownload) toast('Saving ' + name); return phone.download(url, name); }
  if (phone || /Android/.test(navigator.userAgent)) return toast('To save files, install the newest Bionic Phone app');
  const a = el('a'); a.href = url; a.download = name; a.click();
}
const saveAll = (c, entry) => save(`/api/files-zip?${where(c, entry ? '&entry=' + entry : '')}`, (c.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 40) || 'files') + '.zip');
// ---- everything in the chat's work folder ----
async function folderSheet(path, pick) {
  const c = open, title = pick ? 'Choose a file' : path ? path.split('/').pop() : "The model's folder", draw = (...n) => fillSheet(title, ...n), token = folderSheet.t = {};
  const wait = el('div', 'about'), calmDown = slowly(wait); openSheet(() => draw(wait));
  let d;
  try { d = await get('/api/folder?' + where(c, '&path=' + encodeURIComponent(path))); } catch (e) { calmDown(); if (folderSheet.t === token && sheet.open) draw(el('p', 'about', e.message === 'http 404' ? "This folder isn't on your PC any more." : "Couldn't reach your PC."), ...(e.message === 'http 404' ? [] : [button('Try again', () => folderSheet(path, pick), 'link')])); return; }
  calmDown(); if (folderSheet.t !== token || !sheet.open) return;
  const row = (name, about, pic, go) => { const b = el('button', 'do tap'), s = el('span'); s.append(el('b', '', name)); if (about) s.append(el('small', 'num', about)); b.append(icon(pic), s); b.onclick = go; return b; };
  const out = [];
  if (path) out.push(row(path.includes('/') ? path.split('/').slice(0, -1).pop() : "The model's folder", 'Back', 'up', () => folderSheet(path.split('/').slice(0, -1).join('/'), pick)));
  for (const f of d.items) out.push(f.folder ? row(f.name, '', 'folder', () => folderSheet(f.path, pick)) : row(f.name, `${bytes(f.size)}, ${shortTime(f.at)}`, 'file', () => { if (pick) { return closeThen(() => pick(f.path)); } fileSheet(f.path); }));
  if (!d.items.length) out.push(el('p', 'about', 'This folder is empty.'));
  if (d.total > d.items.length) out.push(el('p', 'about', `Showing ${d.items.length} of ${d.total}.`));
  sheet.scrollTop = 0; draw(...out);
}
// Long files come in parts, so the first lines are there quickly.
async function readFile(f, at) {
  const box = el('div', 'free code'), more = el('div', 'about'), PART = 60000; let from = 0; const dec = new TextDecoder();
  openSheet(() => fillSheet(f.name, box, more));
  const next = async () => {
    const calmDown = slowly(more);
    try {
      const b = await shown((async () => { const r = await fetch(at, { headers: proxyHeaders(f.size > PART ? { range: `bytes=${from}-${from + PART - 1}` } : {}), signal: AbortSignal.timeout(45000) }); if (!r.ok) throw new Error(); return new Uint8Array(await r.arrayBuffer()); })());
      calmDown(); if (!from && b.subarray(0, 4000).includes(0)) { box.textContent = "This isn't a text file."; return more.replaceChildren(); }
      from += b.length; box.append(dec.decode(b, { stream: from < f.size }));
      more.replaceChildren(...(from < f.size ? [button(`Show more (${bytes(f.size - from)} left)`, next, 'link')] : []));
    } catch { calmDown(); more.replaceChildren(el('p', '', "Couldn't load it."), button('Try again', next, 'link')); }
  };
  next();
}
async function fileSheet(path) {
  if (/[\\/]$/.test(path)) return folderSheet(path.replace(/[\\/]+$/, '').replaceAll('\\', '/'));
  const tok = fileSheet.t = {}, c = open, at = '/api/file?' + where(c, '&path=' + encodeURIComponent(path));
  const wait = el('div', 'about'), calmDown = slowly(wait); openSheet(() => fillSheet('File', wait));
  let f;
  try { f = await get(at.replace('/api/file?', '/api/file-info?')); } catch (e) {
    calmDown(); if (!sheet.open || fileSheet.t !== tok) return;
    return fillSheet('File', el('p', 'about', e.message === 'http 404' ? "This file isn't in the chat's folder on your PC. It may have been moved or deleted." : "Couldn't reach your PC."), ...(e.message === 'http 404' ? [] : [button('Try again', () => fileSheet(path), 'link')]));
  }
  calmDown(); if (!sheet.open || fileSheet.t !== tok || open !== c) return;
  const list = [], picture = /^image\//.test(f.type), words = /^text\/|json|xml$/.test(f.type) || f.type === 'application/octet-stream' && f.size < 2e5;
  if (picture && f.size < 2e7) { const i = el('img', 'peek'), pSrc = proxyUrl(at); waitFor(i, pSrc); i.onclick = () => { closeThen(() => bigPicture(pSrc, f.name)); }; i.alt = f.name; list.push(i); }
  if (f.type === 'text/html') list.push(action('save', 'Save as one page', () => save(at + '&page=1', f.name)), el('p', 'about under-it', 'Its styles, scripts and pictures are built in, so it opens properly on your phone.'));
  list.push(action('save', f.type === 'text/html' ? 'Save only this file' : 'Save to phone', () => save(at, f.name)));
  if (words && !picture) list.unshift(action('eye', 'Read it here', () => readFile(f, at)));
  if (!isNew(c)) list.push(action('pen', 'Ask the model about this file', () => { setText((text.value ? text.value.trimEnd() + ' ' : '') + '`' + f.path + '` '); text.focus(); }));
  if (f.path.includes('/')) list.push(action('folder', 'Show its folder', () => folderSheet(f.path.split('/').slice(0, -1).join('/'))));
  fillSheet(f.name, el('p', 'about', `${f.path}, ${bytes(f.size)}`), ...list);
}
async function filesSheet() {
  const tok = filesSheet.t = {}, c = open;
  const wait = el('div', 'about'), calmDown = slowly(wait), whole = action('folder', "Everything in the model's folder", () => folderSheet('')); openSheet(() => fillSheet('Files in this chat', wait, whole));
  let all = [];
  try { all = await get('/api/files?' + where(c)); } catch (e) { if (e.message !== 'http 404') { calmDown(); if (sheet.open && filesSheet.t === tok) fillSheet('Files in this chat', el('p', 'about', "Couldn't reach your PC."), button('Try again', filesSheet, 'link')); return; } }
  calmDown(); if (!sheet.open || filesSheet.t !== tok || open !== c) return;
  if (!all.length) return fillSheet('Files in this chat', el('p', 'about', "The model hasn't made or changed any files here that are still on your PC."), whole);
  fillSheet('Files in this chat', whole, ...(all.length > 1 ? [action('save', `Save all ${all.length} as a .zip`, () => saveAll(c))] : []), ...all.slice(0, 200).map(f => {
    const b = el('button', 'do tap'), s = el('span'); s.append(el('b', '', f.name), el('small', '', `${f.path}, ${bytes(f.size)}`)); b.append(icon('file'), s);
    b.onclick = () => { closeThen(() => fileSheet(f.path)); };
    return b;
  }));
}
function filesView(c, m) {
  const add = m.files.reduce((n, f) => n + (f.added ?? 0), 0), del = m.files.reduce((n, f) => n + (f.removed ?? 0), 0);
  const count = (a, b) => { const s = el('span', 'num'); s.append(el('span', 'plus', '+' + a), ' ', el('span', 'minus', '−' + b)); return s; };
  return fold(c.id + m.key, [icon('next'), el('b', '', 'Changed ' + plural(m.files.length, 'file')), count(add, del)], box => { if (m.files.length > 1) box.append(button('Save all', () => saveAll(c, m.entry), 'link')); m.files.forEach((f, n) => {
    const name = f.path.split(/[\\/]/).pop();
    box.append(fold(c.id + m.key + '.' + n, [icon('next'), el('span', 'd', name), ...(f.added != null ? [count(f.added, f.removed)] : [])], async d => {
      const b = el('div', 'in'); d.append(b); const calmDown = slowly(b);
      try {
        const r = await get(`/api/diff?${where(c, `&entry=${m.entry}&n=${n}`)}`), out = [el('h3', '', r.path), button('Save or view', () => fileSheet(f.path), 'link')];
        for (const p of r.parts) {
          // hide lines that are the same at the start and end of a change
          let a = p.from, z = p.to, top = 0, end = 0;
          while (top < Math.min(a.length, z.length) && a[top] === z[top]) top++;
          while (end < Math.min(a.length, z.length) - top && a[a.length - 1 - end] === z[z.length - 1 - end]) end++;
          const pre = el('pre', 'diff');
          a.slice(Math.max(0, top - 2), top).forEach(l => pre.append(el('div', '', '  ' + l)));
          a.slice(top, a.length - end).forEach(l => pre.append(el('div', 'minus', '− ' + l)));
          z.slice(top, z.length - end).forEach(l => pre.append(el('div', 'plus', '+ ' + l)));
          a.slice(a.length - end, a.length - end + 2).forEach(l => pre.append(el('div', '', '  ' + l)));
          out.push(el('h3', '', 'Line ' + (p.line + top)), pre);
        }
        if (!r.parts.length) out.push(el('p', '', "This file's changes can't be shown as text."));
        calmDown(); b.replaceChildren(...out);
      } catch { calmDown(); b.replaceChildren(el('p', '', "Couldn't load the changes. Close this and try again.")); d.addEventListener('toggle', () => views.clear(), { once: true }); }
    }));
  }); }, 'files');
}
const iconButton = (name, label, go) => { const b = el('button', 'icon'); b.setAttribute('aria-label', label); b.append(icon(name)); b.onclick = go; return b; };
let speaking = false;
const plain = t => t.replace(/```[\s\S]*?(```|$)/g, ' Code block. ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#*`|>_]/g, '');
function speak(t) { if (speaking) { hush(); speaking = false; } else { sayAll(plain(t)); speaking = true; } views.clear(); draw(); }
function messageSheet(m) {
  buzz('long');
  const list = [action('copy', 'Copy', () => copy(m.text)), action('select', 'Select text', () => openSheet(() => fillSheet('Select text', el('div', 'free', m.text))))];
  if (phone?.share) list.push(action('share', 'Share', () => phone.share(m.text)));
  if (phone?.speak && m.who === 'qwen') list.push(action('sound', 'Read aloud', () => { speaking = false; speak(m.text); }));
  if (m.who === 'you' && m.entry && !m.fixed && status?.canSend && open.project !== 'moved') list.push(action('pen', 'Edit and send again', () => openSheet(() => { const d = el('div', 'acts'); d.style.padding = '0 22px 10px'; d.append(button('Cancel', closeOver), button('Edit', () => { closeThen(() => editMessage(m)); }, 'btn main')); fillSheet('Edit this message?', el('p', 'about', 'When you send it, every message after it is removed' + (working ? ' and the model stops what it is doing' : '') + '. Files that the model already changed are not put back.'), d); })));
  if (m.who === 'qwen' && m.entry && status?.canSend && open.project !== 'moved') list.push(action('fork', 'Continue from here in a new chat', async () => { const c = open; toast('Making a copy of the chat'); const r = await post('/api/fork', { project: c.project, id: c.id, entry: m.entry, key: newKey() }); if (r.error) return toast(why[r.error] ?? why.failed); if (open === c) { const n = { id: r.id, project: r.project, title: c.title }; history.replaceState({ chat: n }, ''); show(n); } tick(); }));
  if (m.who === 'you') list.push(action('again', 'Use this text again', () => { setText(m.text); $('text').focus(); }));
  openSheet(() => fillSheet('', ...list, ...(m.at ? [el('p', 'foot', '')] : [])));
}
const hold = (node, m) => { node.addEventListener('contextmenu', e => { if (e.target.closest('a')) return; e.preventDefault(); messageSheet(m); }); return node; };
// A picture keeps its place while it loads. If it fails, a tap tries again.
function waitFor(i, src) {
  const t = setTimeout(() => i.classList.add('coming'), WAIT), end = () => { clearTimeout(t); i.classList.remove('coming'); };
  i.onload = () => { end(); if (follow) toEnd(); }; i.onerror = () => { end(); i.classList.add('lost'); }; i.src = src;
}
const bigPicture = (src, alt) => { const x = el('img'); x.src = src; x.alt = alt; const s = spinner('Loading the picture'); big.replaceChildren(s, x); s.hidden = true; const t = setTimeout(() => { s.hidden = x.complete; }, WAIT); x.onload = x.onerror = () => { clearTimeout(t); s.hidden = x.naturalWidth > 0; if (!x.naturalWidth) s.replaceChildren(el('span', '', "Couldn't load the picture")); }; big.showModal(); history.pushState({ ...history.state, over: true }, ''); roots(); };
function pictureOnPc(path, alt) {
  const c = open, i = el('img', 'inlinePic'), src = proxyUrl('/api/file?' + where(c, '&path=' + encodeURIComponent(path))); i.alt = alt || path; i.loading = 'lazy'; waitFor(i, src);
  i.onclick = e => { e.stopPropagation(); if (i.classList.contains('lost')) { i.classList.remove('lost'); return waitFor(i, src + '&again=' + Date.now()); } fileSheet(path); };
  return i;
}
function photoRow(sources) {
  const p = el('div', 'photos');
  for (const src of sources) { const i = el('img'); i.loading = 'lazy'; waitFor(i, src); i.alt = 'Photo you sent'; i.onclick = () => { if (i.classList.contains('lost')) { i.classList.remove('lost'); return waitFor(i, src + (src.startsWith('/') ? '&again=' + Date.now() : '')); } bigPicture(src, 'Photo you sent'); }; p.append(i); }
  return p;
}
function fileChips(list) { const d = el('div', 'chips'); for (const f of list) { const b = el('button', 'chip tap'); b.append(icon('file'), el('span', '', f.name)); b.disabled = !f.go; if (f.go) b.onclick = f.go; if (f.x) { const x = iconButton('x', 'Remove ' + f.name, f.x); x.className = 'chipX'; const w = el('span', 'chipBox'); w.append(b, x); d.append(w); } else d.append(b); } return d; }
function itemView(c, m, last) {
  if (m.who === 'note') return el('p', 'item foot', m.text);
  if (m.who === 'end') { const d = el('div', 'item'); d.append(filesView(c, m)); return d; }
  if (m.who === 'work') {
    const tools = m.steps.filter(s => s.kind === 'tool'), t = tools.at(-1);
    const head = tools.length ? [el('b', '', plural(tools.length, 'step')), el('span', 'd', t.title + (t.detail ? ': ' + t.detail : ''))] : [el('b', '', m.label ?? 'Thought about it')];
    return fold(c.id + m.key, [icon('next'), ...head], box => {
      if (!tools.length) { const b = el('div', 'think md'); m.steps.forEach(s => { const p = el('div'); b.append(p); fillThought(c, s, p); }); return box.append(b); }
      const list = el('div', 'steps'); m.steps.forEach((s, i) => list.append(stepView(c, c.id + m.key + '.' + i, s))); box.append(list);
    }, 'item');
  }
  if (m.who === 'you') {
    const e = el('div', 'item you');
    if (m.photos) e.append(photoRow(Array.from({ length: m.photos }, (_, n) => proxyUrl(`/api/photo?${where(c, `&entry=${m.copy ?? m.entry}&n=${n}`)}`))));
    if (m.sent) e.append(fileChips(m.sent.map(f => ({ name: f.name, go: f.path && (() => fileSheet(f.path)) }))));
    if (m.text) { const b = el('div', 'say md'); b.append(render(m.text)); e.append(hold(b, m)); }
    if (m.at) e.append(el('div', 'foot num', fullTime(m.at)));
    return e;
  }
  const e = el('div', 'item'), b = el('div', 'md'); b.append(render(m.text)); e.append(hold(b, m));
  if (last) {
    const f = el('div', 'foot num');
    f.append(iconButton('copy', 'Copy', () => copy(m.text)));
    if (phone?.speak) f.append(iconButton(speaking ? 'stop' : 'sound', speaking ? 'Stop reading' : 'Read aloud', () => speak(m.text)));
    if (phone?.share) f.append(iconButton('share', 'Share', () => phone.share(m.text)));
    if (canRedo(m)) f.append(iconButton('again', 'Answer again', () => redoSheet(m)));
    if (m.took) f.append(el('span', '', took(m.took)));
    e.append(f);
  }
  return e;
}
const nearEnd = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 100;
let follow = true; // keep the newest text in view until you scroll up
const toEnd = smooth => scroll.scrollTo({ top: scroll.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
scroll.addEventListener('scroll', () => { follow = nearEnd(); $('jump').hidden = follow; if (scroll.scrollTop < 300 && !follow && start > 0 && online) earlier(); }, { passive: true });
$('jump').onclick = () => { follow = true; toEnd(true); };
new ResizeObserver(() => { if (follow) toEnd(); }).observe(scroll);

const draftNode = el('div', 'item md'), nowNode = el('div'); nowNode.id = 'now';
const nowWords = el('span', 'num'), nowStop = button('Stop', () => stopNow(), 'link'); nowNode.append(el('i', 'dot on'), nowWords, nowStop);
let askNode = null, pendingNode = null;
function draw() {
  if (!open) return;
  if (open.id === 'new' && !pending) return hello();
  const shown = items.filter(m => m.who !== 'end' || m.files.length);
  const lastReply = working || pending ? null : items.findLast(m => m.who === 'qwen' || m.who === 'you');
  const keep = new Set(), nodes = shown.map(m => {
    const last = m === lastReply && m.who === 'qwen';
    if (last) m.took = items.find((x, i) => x.who === 'end' && i > items.indexOf(m))?.ms;
    const sig = m.who === 'work' ? JSON.stringify([m.steps.length, m.steps.at(-1)?.done, m.steps.map(s => s.title).join(), working && !m.steps.at(-1)?.done]) : `${m.text?.length}.${last}.${m.took}.${m.entry}.${last && speaking}`;
    keep.add(m.key);
    let v = views.get(m.key);
    if (!v || v.sig !== sig) views.set(m.key, v = { sig, node: itemView(open, m, last) });
    return v.node;
  });
  for (const k of views.keys()) if (!keep.has(k)) views.delete(k);
  if (start > 0) nodes.unshift(earlierNode);
  if (pending && !pending.queue && pendingNode) nodes.push(pendingNode);
  if (draft) nodes.push(draftNode);
  if (askNode) nodes.push(askNode);
  else if (working && !(pending && !pending.queue)) nodes.push(nowNode);
  else if ((live?.stopped || !live && status?.canSend && shown.at(-1)?.who === 'note' && shown.at(-1).text === 'Stopped' && shown.at(-2)?.who === 'work') && !pending) nodes.push(stoppedNode);
  nodes.push(...queueViews(), ...laterViews());
  if (pending?.queue && pendingNode) nodes.push(pendingNode);
  if (!nodes.length) nodes.push(version ? el('p', 'empty', 'No messages yet.') : loadFailed ? lostNode : waitingNode);
  const at = scroll.scrollTop, same = nodes.length === log.childNodes.length && nodes.every((n, i) => log.childNodes[i] === n);
  if (!same) log.replaceChildren(...nodes);
  drawNow();
  if (follow) toEnd(); else if (!same) scroll.scrollTop = at;
}
// ---- while a chat loads for the first time ----
const waitingNode = el('div', 'bones'); waitingNode.setAttribute('role', 'status'); waitingNode.append(el('span', 'hush', 'Loading the chat'), ...[58, 92, 84, 40].map((w, i) => { const x = el('i'); x.style.width = w + '%'; if (!i) x.className = 'mine'; return x; }));
const lostNode = el('div', 'empty'); lostNode.append(el('p', '', "Couldn't load this chat."), button('Try again', () => { loadFailed = false; draw(); loadChat().catch(() => {}); }, 'btn'));
// ---- older messages come when you scroll up to them ----
const earlierNode = button('Show earlier messages', () => earlier(), 'earlier link');
let fetchingOlder = false;
async function earlier() {
  if (fetchingOlder || !open || start <= 0) return;
  const c = open, was = [version, start]; fetchingOlder = true;
  await pressing(earlierNode, async () => {
    try {
      const d = await get(`/api/chat?${where(c, '&since=&start=' + Math.max(0, start - 60))}`);
      if (open !== c || !d.items || version !== was[0]) return;
      const from = scroll.scrollHeight - scroll.scrollTop;
      ({ version, start, items } = d); follow = false; remember(); draw();
      scroll.scrollTop = scroll.scrollHeight - from; // what you were reading stays where it was
    } catch { toast("Couldn't load earlier messages"); }
  });
  fetchingOlder = false;
}
// ---- messages that wait until the model finishes ----
const heldWhy = { stopped: 'Not sent, because the chat was stopped.', unloaded: 'Not sent, because the model is unloaded.', unsure: 'It may have been sent. Check the chat first.' };
let queueKey = '', queueNodes = [];
function queueViews() {
  const key = JSON.stringify([queue, working, open?.id]);
  if (key === queueKey) return queueNodes;
  queueKey = key;
  const c = open;
  return queueNodes = queue.map(q => {
    const e = el('div', 'item you wait'), f = el('div', 'foot num' + (q.problem ? ' bad' : ''));
    if (q.files.length) e.append(fileChips(q.files.map(name => ({ name }))));
    if (q.text) { const b = el('div', 'say md'); b.append(render(q.text)); e.append(b); }
    const act = (word, action, then) => { const b = button(word, () => pressing(b, async () => { buzz('tap'); const r = await post('/api/queue', { key: q.key, action, project: c.project, id: c.id }, { again: action === 'remove' }); if (r.error && r.error !== 'gone') toast(why[r.error] ?? "It wasn't sent."); else then?.(r); if (open === c) { version = ''; await loadChat().catch(() => {}); } }), 'link'); return b; };
    f.append(el('span', '', q.sending ? 'Sending' : q.problem ? heldWhy[q.problem] ?? why[q.problem] ?? "It wasn't sent." : 'Waits until the model finishes'));
    if (!q.sending) f.append(act(working ? 'Send now' : 'Send', 'send'), ...(q.files.length ? [] : [act('Edit', 'remove', r => { if (open === c && r.text) { setText(r.text + (text.value ? '\n' + text.value : '')); text.focus(); } })]), act('Remove', 'remove'));
    e.append(f); return e;
  });
}
const stoppedNode = el('div', 'item stopped'); stoppedNode.append(el('span', '', 'The model was stopped before it finished.'));
{ const b = button('Continue', () => pressing(b, async () => { buzz('tap'); const c = open, r = await post('/api/continue', { project: c.project, id: c.id, key: newKey() }); if (r.error) toast(why[r.error] ?? "It didn't continue. Try again."); })); stoppedNode.append(b); }
function hello() {
  const d = el('div', 'hello'), idea = (name, text, start) => { const b = el('button', 'tap'); b.append(icon(name), el('span', '', text)); b.onclick = start; return b; };
  d.append(el('h2', '', 'What should the model do?'), idea('idea', 'Explain something simply', () => { setText('Explain this simply: '); $('text').focus(); }), idea('code', 'Write a small script', () => { setText('Write a small script that '); $('text').focus(); }));
  if (phone) d.append(idea('photo', 'Look at a photo', () => $('file').click()));
  if (places.length) {
    const g = el('div', 'places'); g.setAttribute('role', 'radiogroup'); g.setAttribute('aria-label', 'Where the model works');
    for (const p of [{ id: '', name: 'No project' }, ...places]) { const b = el('button', 'chip tap'); b.append(icon(p.id ? 'folder' : 'plus'), el('span', '', p.name)); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(place === p.id)); b.onclick = () => { place = p.id; buzz('tap'); hello(); }; g.append(b); }
    d.append(el('p', 'foot', 'Work in'), g);
  }
  log.replaceChildren(d);
}
let places = store.get('places', []), place = ''; // projects a new chat can start in
async function loadPlaces() { try { places = await get('/api/projects', { quiet: true }); store.set('places', places); if (open?.id === 'new' && !pending) hello(); } catch { /* an older bridge, or no connection */ } }
function drawNow() {
  const secs = since ? Math.floor((Date.now() - since) / 1000) : 0;
  const speed = status?.speed?.state === 'writing' && draft ? `, ${Math.round(status.speed.speed)} tokens/s` : '';
  nowWords.textContent = (doing || 'Working') + (secs > 2 && !draft ? `, ${secs} s` : '') + speed;
  nowStop.hidden = !text.value.trim() && !pics.length && !clips.length; // otherwise the big button stops it
}
setInterval(() => { if (open && working) drawNow(); }, 1000);

let loading = false, again = false;
async function loadChat() {
  const c = open;
  if (!c || c.id === 'new') return;
  if (c.project === 'phone') return loadPhoneChat(c);
  if (loading) { again = true; return; }
  loading = true;
  const had = version, hadStart = start;
  try {
    let d;
    try { d = await get(`/api/chat?${where(c, '&since=' + encodeURIComponent(had) + '&start=' + hadStart)}`, { quiet: !!had, most: 45000 }); loadFailed = false; }
    catch (e) { if (open === c && !had) { loadFailed = true; draw(); } throw e; }
    if (open !== c) return;
    if (version !== had || start !== hadStart) { again = true; return; } // older messages came in meanwhile
    if (d.goneTo) { const now = { ...c, ...d.goneTo }; history.replaceState({ ...history.state, chat: now }, ''); return show(now); } // already continued as a normal chat
    if (!live) setWorking(d.working);
    if (!d.same) {
      version = d.version; used = d.used; start = d.start ?? 0; queue = d.queue ?? []; shellSaved = d.shell ?? '';
      items = d.from ? items.slice(0, d.from).concat(d.items) : d.items; // only the end that changed is sent
      remember();
      if (pending?.state === 'sent' && pending.queued) clearPending();
      if (pending?.state === 'sent' && items.filter(m => m.who === 'you').length > pending.count) clearPending();
    }
    if (draftDone) { draft = ''; draftDone = false; }
    draw();
  } finally { loading = false; if (again) { again = false; loadChat().catch(() => {}); } }
}
// The newest chats are kept on the phone too, so they open at once, even before the PC answers.
function remember() {
  const c = open; cache.set(c.id, { version, used, items, start, queue });
  clearTimeout(remember.t); remember.t = setTimeout(() => {
    const keep = [...cache].slice(-6).map(([id, v]) => [id, { ...v, items: v.items.slice(-40), start: v.start + Math.max(0, v.items.length - 40), version: '' }]);
    while (keep.length && JSON.stringify(keep).length > 900000) keep.shift();
    store.set('kept', keep);
  }, 2000);
}
for (const [id, v] of store.get('kept', [])) cache.set(id, v);
function setWorking(on) {
  if (on === working) return;
  working = on; since = on ? Date.now() : 0; views.clear();
  if (!on) doing = '';
  drawSend(); drawState();
}

// ---- the answer as it is written ----
let source = null, paint = 0;
function drawDraft() {
  if (paint) return;
  paint = setTimeout(() => {
    paint = 0;
    if (!draft) return draw();
    draftNode.replaceChildren(render(draft));
    let tail = draftNode.lastElementChild; while (tail && /^(OL|UL|TABLE|TBODY|BLOCKQUOTE)$/.test(tail.tagName)) tail = tail.lastElementChild;
    if (tail && !/block|tbl/.test(tail.className)) tail.classList.add('caret');
    if (!draftNode.isConnected) draw(); else if (follow) toEnd();
  }, 60);
}
function listen() {
  source?.close(); source = null; live = null; clearTimeout(relisten.t);
  if (isNew(open) || !open || document.hidden || !online && !status) return;
  const c = open, es = source = new EventSource(proxyUrl('/api/live?' + where(c)));
  heardAt = Date.now();
  es.onmessage = e => {
    if (source !== es) return;
    let d; try { d = JSON.parse(e.data); } catch { return; }
    heardAt = Date.now(); relisten.n = 0;
    if ('live' in d) {
      const was = working;
      live = d.live;
      if (live) {
        if (live.doing !== doing) { if (!doing || live.doing === 'Thinking') since = Date.now(); doing = live.doing; }
        setWorking(live.working); drawAsk(live.ask);
        if (was && !live.working) { buzz('done'); loadChat().then(() => readNew(c), () => {}); }
      } else drawAsk(null);
      draw();
    }
    if (d.text === '') { if (draft) { draftDone = true; loadChat().catch(() => {}); } }
    else if (d.text != null || d.add) { draft = d.add ? draft + d.add : d.text; draftDone = false; drawDraft(); }
    if (d.version) loadChat().catch(() => {});
  };
  es.onerror = () => { if (source === es) relisten(); };
}
// The PC says something at least every 8 seconds. When it goes quiet, for example because the phone changed networks, start over.
let heardAt = 0;
function relisten() {
  source?.close(); source = null; clearTimeout(relisten.t);
  relisten.t = setTimeout(() => { if (!source) { listen(); draft = ''; draw(); } }, Math.min(10000, 500 * 2 ** (relisten.n = (relisten.n ?? 0) + 1)));
}
setInterval(() => { if (source && Date.now() - heardAt > 20000) relisten(); }, 3000);
addEventListener('online', () => { relisten.n = 0; if (open) relisten(); tick(); });

// ---- questions from Bionic ----
let askKey = '';
function drawAsk(a) {
  if ((a?.key ?? '') === askKey) return;
  askKey = a?.key ?? '';
  if (!a) { askNode = null; return draw(); }
  buzz('ask');
  const c = open, box = askNode = el('div', 'question'), cmd = a.command ? [0, a.command] : null, acts = el('div', 'acts'), say = el('p');
  box.append(el('h2', '', cmd ? 'Allow this command?' : a.title), el('pre', '', cmd ? cmd[1] : a.text));
  if (a.folder) box.append(el('p', '', 'Folder: ' + a.folder));
  const send = async (n, detail) => {
    acts.querySelectorAll('button').forEach(b => { b.disabled = true; }); buzz('tap');
    const slowNote = setTimeout(() => { say.replaceChildren(el('i', 'spin'), ' Sending your answer'); }, WAIT);
    const r = await post('/api/answer', { project: c.project, id: c.id, key: a.key, choice: n, detail }, { onWait: () => { say.replaceChildren(el('i', 'spin'), ' No connection. Your answer goes out when it is back.'); } });
    clearTimeout(slowNote);
    if (!r.error) say.textContent = 'Answer sent';
    if (r.error) { say.textContent = r.error === 'changed' ? 'This question has changed or was already answered.' : "Your PC didn't confirm the answer. Check the chat before trying again."; acts.querySelectorAll('button').forEach(b => { b.disabled = false; }); }
  };
  const no = a.no ?? -1, yes = a.yes ?? -1;
  if (status?.pc?.answers === false) say.textContent = `Answer this in Bionic on ${thisPc()}. Answering from the phone is turned off there.`;
  else if (!a.choices.length) say.textContent = 'Answer this one in Bionic on your PC.';
  else if (yes >= 0 && no >= 0 && a.choices.length === 2) {
    const t = el('textarea'); t.rows = 1; t.maxLength = 2000; t.placeholder = 'Tell the model what to do instead'; t.hidden = true; t.setAttribute('aria-label', t.placeholder);
    const deny = button("Don't allow", () => { if (t.hidden) { t.hidden = false; allow.hidden = true; deny.textContent = 'Send'; say.textContent = 'You can leave this empty.'; t.focus(); } else send(no, t.value); }), allow = button('Allow', () => send(yes), 'btn main');
    acts.append(deny, allow); box.append(t);
  } else a.choices.forEach((x, n) => acts.append(button(x, () => send(n))));
  box.append(say, acts);
  if (a.choices.length) { const s = button('Stop this task instead', () => pressing(s, stopNow), 'link'); box.append(s); }
  acts.querySelectorAll('button').forEach(b => { b.disabled = true; setTimeout(() => { b.disabled = false; }, 700); }); // so a tap meant for something else can't answer it
  follow = true; draw();
}

// ---- writing and sending ----
const text = $('text'), goBtn = $('go');
const drafts = store.get('drafts', {});
if (!store.get('draftsClean', false)) { // versions 4.0 to 4.5 could leave the names of spoken parts, such as "t1 t2", in message boxes
  for (const id in drafts) { const d = String(drafts[id]).replace(/(?:(?:^|\s+)(?:t\d+|part\d+|all|try))*(?:^|\s+)(?:t|part)\d+(?:\s+(?:t\d+|part\d+|all|try))*\s*$/, '').replace(/^(?:(?:all|try)\s*)+$/, ''); if (d) drafts[id] = d; else delete drafts[id]; }
  store.set('drafts', drafts); store.set('draftsClean', true);
}
let pics = [], clips = [], editing = null, stopping = false;
const anything = () => !!(text.value.trim() || pics.length || clips.length);
const why = {
  nochoice: "Bionic didn't offer that model. Try again.", nolevel: "This model doesn't have that thinking level.", othermodel: 'This chat uses a different model.', elsewhere: 'This chat uses a model on another computer. Tap the model name below and choose one.', bionicdata: "The bridge can't read this version of Bionic. Look for a newer bridge.", nobionic: "Bionic wasn't found on your PC.", slowbionic: "Bionic is taking long to start. Wait a moment, then try again.", nosetting: "Bionic didn't accept the change. Look in its settings on your PC.", answersoff: 'That is turned off on your PC.', empty: 'The model gave no answer. Try again.', noserver: "LM Studio's server didn't start on your PC.", gone: "It isn't there any more.", working: 'The model is working, or waiting for your answer.',
  off: "Bionic isn't ready on your PC.", busy: 'The model is still working. Try again when it finishes.', unloaded: 'The model is unloaded.',
  draft: "There's unsent text in this chat on your PC. Send or clear it there first.", notlisted: "This chat isn't in Bionic's list on your PC.", photo: "Bionic didn't accept the photo.",
  notopen: "Bionic couldn't open this chat. Try again.", mismatch: "Bionic didn't take the text correctly. Check the message box on your PC.",
  nomessage: "Bionic doesn't offer that for this message.", nofile: "A file didn't arrive completely. Add it again.", full: 'Ten messages are waiting already.', noshell: "Bionic didn't accept the change. Try again.", nolink: "There's no connection to your PC. It was not confirmed, so check the chat before sending it again.", big: 'That file is larger than 30 MB.', unpaired: 'This phone is no longer paired.', failed: "Something went wrong on your PC. Try again.",
  slow: 'Wait a moment, then try again.', unsure: 'It may not have been sent. Check the chat before sending it again.',
};
const grow = () => { text.style.height = 'auto'; text.style.height = text.scrollHeight + 'px'; };
function setText(t) { text.value = t; text.oninput(); }
text.oninput = () => {
  grow();
  if (open) { if (text.value) drafts[open.id] = text.value; else delete drafts[open.id]; store.set('drafts', drafts); }
  drawSend();
};
function drawSend() {
  if (!open) return;
  const ready = !!status?.canSend, stop = working && !anything();
  const away = !online || open.project === 'phone' && !status;
  text.placeholder = away ? phone?.hasKey?.() ? 'Message' : phone?.offline?.() ? 'Message' : `Message (goes out when ${pcName()} is back)` : !ready && status ? 'Reading only' : working ? 'Message the model (sent when it finishes)' : canAnswer() ? 'Message the model' : 'Message the model (loads it first)';
  goBtn.classList.toggle('stop', stop);
  if (goBtn.dataset.is !== String(stop)) { goBtn.dataset.is = String(stop); goBtn.replaceChildren(icon(stop ? 'stop' : 'send')); goBtn.setAttribute('aria-label', stop ? 'Stop the model' : 'Send'); }
  goBtn.disabled = !(ready || away || open.project === 'phone' && online) || unpaired && !isNew(open) || !!pending && pending.state !== 'failed' || (stop ? stopping || !online : !anything());
  goBtn.classList.toggle('busy', stopping);
  $('addPhoto').hidden = !canAttach() && (!phone && /Android/.test(navigator.userAgent) || chosen().model?.photos === false); // a model that can't see pictures
  $('editing').hidden = !editing;
  drawPick();
  const h = $('hint'), m = status?.model, msg = !online ? '' : !ready ? bionicWords() : m?.state === 'unloaded' && !m.problem && !canAnswer() ? `${m.name} is unloaded.` : m?.problem && !canAnswer() ? modelProblem(m.problem) : m?.state === 'loading' ? `Loading ${m.name}, ${m.seconds} s` : '';
  h.hidden = !msg || !!pending; h.classList.toggle('bad', !!m?.problem);
  if (h.dataset.m !== msg) { h.dataset.m = msg; h.replaceChildren(el('span', 'num', msg)); if (!ready && msg && bionicFix()) h.append(button(bionicFix(), () => fixBionic(), 'link')); if (m?.state === 'unloaded' && ready) h.append(button('Load', () => setModel('load', false, chosen().model?.key))); }
}
// ---- files that go with a message ----
const canAttach = () => !phone || !!phone.files; // version 3.0 of the Android app can only pick photos
const seesPhotos = () => chosen().model?.photos !== false;
function attachSheet() {
  if (!canAttach()) return $('file').click();
  openSheet(() => fillSheet('Add to your message', ...(seesPhotos() ? [action('photo', 'Photos', () => $('file').click()), ...(phone ? [action('camera', 'Take a photo', () => $('camera').click())] : [])] : []),
    action('clip', 'Files from this phone', () => $('anyfile').click()), ...(online && status?.version ? [action('spark', 'Use a skill', skillPick)] : []), ...(open && !isNew(open) ? [action('folder', "Point to a file in the model's folder", () => folderSheet('', path => { setText((text.value ? text.value.trimEnd() + ' ' : '') + '`' + path + '` '); text.focus(); }))] : [])));
}
function addFiles(files) {
  for (const f of files) {
    if (pics.length + clips.length >= 10) { toast('Ten files at most'); break; }
    if (f.size > 30e6) { toast(why.big); continue; }
    if (!f.size) { toast(`${f.name} is empty`); continue; }
    clips.push({ id: 'u-' + newKey(), name: f.name, size: f.size, type: f.type || 'application/octet-stream', blob: f });
  }
  drawPics(); drawSend();
}
$('anyfile').onchange = () => { addFiles([...$('anyfile').files]); $('anyfile').value = ''; };
$('camera').onchange = () => { addPhotos($('camera').files); $('camera').value = ''; };
const photoClip = (p, i) => { const b = atob(p), u = new Uint8Array(b.length); for (let k = 0; k < b.length; k++) u[k] = b.charCodeAt(k); return { id: 'u-' + newKey(), name: `phone-photo-${i + 1}.jpg`, size: u.length, type: 'image/jpeg', blob: new Blob([u], { type: 'image/jpeg' }) }; };
function drawPics() {
  $('clips').replaceChildren(...(clips.length ? [fileChips(clips.map((f, i) => ({ name: `${f.name}, ${bytes(f.size)}`, go: () => {}, x: () => { clips.splice(i, 1); drawPics(); drawSend(); } })))] : []));
  $('pics').hidden = !pics.length;
  $('pics').replaceChildren(...pics.map((p, i) => { const d = el('div'), im = el('img'), x = el('button'); im.src = 'data:image/jpeg;base64,' + p; im.alt = 'Photo to send'; x.setAttribute('aria-label', 'Remove photo'); x.append(icon('x')); x.onclick = () => { pics.splice(i, 1); drawPics(); drawSend(); }; d.append(im, x); return d; }));
}
async function addPhotos(files) {
  if (files.length > 10 - pics.length - clips.length) toast('Ten files at most');
  for (const f of [...files].slice(0, Math.max(0, 10 - pics.length - clips.length))) try {
    const b = await createImageBitmap(f, { imageOrientation: 'from-image' }), k = Math.min(1, 1600 / Math.max(b.width, b.height)), c = el('canvas');
    c.width = Math.round(b.width * k); c.height = Math.round(b.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(b, 0, 0, c.width, c.height); b.close();
    pics.push(c.toDataURL('image/jpeg', .85).split(',')[1]);
  } catch { addFiles([f]); if (f.size && f.size <= 30e6) toast('This kind of photo is sent as a file'); }
  drawPics(); drawSend();
}
$('file').onchange = () => { addPhotos($('file').files); $('file').value = ''; };
$('addPhoto').onclick = attachSheet;
$('stopEdit').onclick = () => { editing = null; setText(''); };
$('mic').onclick = () => { buzz('tap'); readIds.clear(); if (speaking) { hush(); speaking = false; views.clear(); draw(); } // or it would write down its own voice
  if (phone.record && status?.voice?.key && status.voice.on) phone.record(); else phone.dictate(); };

function clearPending() { pending = null; pendingNode = null; store.set('outgoing', null); drawSend(); }
function drawPending() {
  const p = pending;
  if (!p) return;
  const e = pendingNode = el('div', 'item you' + (p.state === 'failed' ? '' : ' wait')), f = el('div', 'foot num' + (p.state === 'failed' ? ' bad' : ''));
  if (p.clips.length) e.append(fileChips(p.clips.map(x => ({ name: x.name }))));
  if (p.photos.length) e.append(photoRow(p.photos.map(x => 'data:image/jpeg;base64,' + x)));
  if (p.text) { const b = el('div', 'say md'); b.append(render(p.text)); e.append(b); }
  if (p.state === 'failed') {
    f.append(el('span', '', p.why));
    if (p.error !== 'unsure') f.append(button('Try again', () => deliver(), 'link')); // after "nolink" the same key goes out again, so it can't arrive twice
    if (p.error === 'draft') f.append(button('See and clear it', () => draftSheet(p.chat), 'link'));
    f.append(button('Edit', () => { setText(p.text); pics = p.photos; clips = p.clips; if (p.edit) editing = p.edit; drawPics(); clearPending(); draw(); text.focus(); }, 'link'));
  } else f.textContent = p.state === 'loading' ? `Loading ${models.find(m => m.key === p.want)?.name ?? status?.model?.name ?? 'The model'} first, ${status?.model?.seconds ?? 0} s`
    : p.waiting ? 'No connection. It goes out when it is back.' : p.state === 'uploading' ? `Sending ${p.share < 1 ? Math.floor(p.share * 100) + '%' : ''}` : Date.now() - p.from < WAIT ? '' : 'Sending';
  if (p.state === 'uploading' && p.total > 1e5) { const m = el('span', 'meter upload'), i = el('i'); i.style.width = p.share * 100 + '%'; m.append(i); e.append(m); }
  if (p.state === 'uploading') f.append(button('Cancel', () => { p.cancel = true; setText(p.text); pics = p.photos; clips = p.clips; drawPics(); clearPending(); draw(); }, 'link'));
  e.append(f); draw();
}
async function deliver() {
  const p = pending, c = p.chat, fail = (error, words) => { p.state = 'failed'; p.error = error; p.why = words; buzz('error'); if (pending !== p && p.text && !drafts[c.id]) { drafts[c.id] = p.text; store.set('drafts', drafts); toast(`A message in "${c.title}" wasn't sent. It's kept in its message box.`); } if (pending === p) drawPending(); drawSend(); };
  if (await phoneSends(p, fail)) return;
  p.from = Date.now(); p.waiting = false; if (!p.clean) { p.clean = true; setTimeout(() => { p.clean = false; if (pending === p && p.state === 'sending') drawPending(); }, WAIT + 20); }
  const picked = p.want ? models.find(m => m.key === p.want) : p.chat === open ? chosen().model : null;
  const cloud = p.chat === open && !isNew(open) && live?.model && models.length > 0 && !byLabel(live.model, live.title); // its model doesn't run on this PC, so nothing has to be loaded
  const right = () => cloud || status?.model?.none || canAnswer() && (!picked || modelState() !== 'loaded' || status.model.key === picked.key);
  if (!p.queue && !right()) {
    p.state = 'loading'; drawPending(); drawSend();
    if (modelState() !== 'loading') {
      if (modelState() === 'loaded' && (status.busy || chats.some(c => c.working))) return fail('busy', `${status.model.name} is still working in another chat. Try again when it finishes.`);
      await setModel('load', false, picked?.key);
    }
    for (let i = 0; i < 200 && !right(); i++) {
      if (status?.model?.problem) return fail('load', modelProblem(status.model.problem));
      if ((modelState() === 'unloaded' || modelState() === 'loaded') && i > 3 && !right()) return fail('load', "The model didn't load.");
      await new Promise(r => setTimeout(r, 1000));
      if (document.hidden || !online) await tick();
      if (pending === p) drawPending();
    }
    if (!right()) return fail('load', 'Loading took too long.');
  }
  if (canAttach() || p.photos.length) p.files ??= [...p.photos.map(photoClip), ...p.clips];
  if (p.files?.length && !p.arrived) { // files go first, in pieces
    p.state = 'uploading'; p.total = p.files.reduce((n, f) => n + f.size, 0); let before = 0, drawn = 0; p.share = 0; drawPending(); drawSend();
    try {
      for (const f of p.files) { await upload(f, (part, stuck) => { p.share = (before + part * f.size) / p.total; p.waiting = !!stuck; if (pending === p && Date.now() - drawn > 250) { drawn = Date.now(); drawPending(); } }, () => p.cancel); before += f.size; }
      p.arrived = true;
    } catch (e) { return p.cancel ? undefined : fail(e.message === 'big' ? 'big' : 'link', e.message === 'big' ? why.big : "The files didn't arrive. Check your connection."); }
  }
  if (p.cancel) return;
  p.state = 'sending'; p.waiting = false; drawPending(); drawSend();
  store.set('outgoing', { chat: c, key: p.key, text: p.text, files: (p.files ?? []).map(({ id, name, size, type }) => ({ id, name, size, type })), queue: p.queue, edit: p.edit, at: Date.now() });
  const files = (p.files ?? []).map(({ id, name, size, type }) => ({ id, name, size, type }));
  const findNow = () => phone?.findPc?.(JSON.stringify(open && !isNew(open) ? { id: open.id, project: open.project, title: open.title } : null));
  const r = p.edit && !p.rolled ? await post('/api/edit', { project: c.project, id: c.id, key: p.key, entry: p.edit.entry, text: p.text, files }, { quiet: true, onWait: () => { p.waiting = true; findNow(); if (pending === p) drawPending(); } })
    : await post('/api/send', { project: c.project, id: p.made ?? c.id, key: p.key, queue: !!p.queue, text: p.text, files, ...(isNew(c) && !p.made ? { model: fresh.model, level: fresh.level, shell: fresh.shell, inProject: p.place || undefined } : {}) }, { quiet: true, onWait: () => { p.waiting = true; findNow(); if (pending === p) drawPending(); } });
  p.waiting = false;
  if (r.error !== 'nolink') { store.set('outgoing', null); if (r.error) p.key = newKey(); } // a definite answer: a later try is a new message
  if (r.rolled) p.rolled = true;
  if (r.error === 'nofile') { p.arrived = false; p.files.forEach(f => { f.id = 'u-' + newKey(); }); }
  if (r.error === 'othermodel' && !p.want) { p.want = r.model; if (c.id === 'new') p.made = r.id; return pending === p ? deliver() : undefined; }
  if (r.error === 'busy' && !isNew(c) && !p.queue && !p.edit) { p.queue = true; return pending === p ? deliver() : undefined; } // it started working just now, so wait for it // this chat uses the other model, so load that one first
  if (r.error) return fail(r.error, r.error === 'noshell' ? "Bionic didn't accept your choice for commands, so the message wasn't sent. Try again." : why[r.error] ?? "It wasn't sent.");
  p.state = 'sent'; p.queued = !!r.queued;
  if (phone?.sent) phone.sent();
  if (isNew(c)) {
    if (open !== c) { if (pending === p) { pending = null; pendingNode = null; } return; }
    const made = { id: r.id, project: r.project, title: c.project === 'moved' ? c.title : p.text.slice(0, 60) || 'Photo' };
    history.replaceState({ ...history.state, chat: made }, '');
    open = made; p.chat = made; p.count = 0; $('title').textContent = made.title; listen();
  }
  version = ''; loadChat().catch(() => {}); tick();
}
goBtn.onclick = async () => {
  if (goBtn.classList.contains('stop')) return stopNow();
  buzz('send');
  pending = { chat: open, key: newKey(), text: text.value.trim(), photos: pics, clips, state: 'sending', from: Date.now(), count: items.filter(m => m.who === 'you').length, queue: !editing && !isNew(open) && (working || queue.length > 0), edit: editing, place: open.id === 'new' ? place : '' };
  if (editing) { const at = items.findIndex(m => m.entry === editing.entry && m.who === 'you'); if (at >= 0) { items = items.slice(0, at); version = ''; pending.count = items.filter(m => m.who === 'you').length; } }
  pics = []; clips = []; editing = null; setText(''); drawPics(); follow = true; deliver();
};
async function stopNow() {
  const c = open; if (stopping || !c) return;
  stopping = true; buzz('tap'); drawSend();
  const r = await post('/api/stop', { project: c.project, id: c.id }, { again: true });
  stopping = false; if (r.error && r.error !== 'notrunning') toast(r.error === 'nolink' ? "No connection, so it wasn't confirmed." : "It didn't stop. Try again."); drawSend();
  return tick();
}
// ---- changing something you said, or asking for another answer ----
const canRedo = m => { const you = items.findLast(x => x.who === 'you'); return !!m.entry && you?.entry && !you.fixed && !you.photos && !you.sent && status?.canSend && open?.project !== 'moved'; };
function editMessage(m) { editing = { entry: m.entry }; setText(m.text); drawSend(); if (m.photos || m.sent) toast('Add the photos or files again if the model still needs them'); text.focus(); }
const redoSheet = m => openSheet(() => { const d = el('div', 'acts'), you = items.findLast(x => x.who === 'you'); d.style.padding = '0 22px 10px';
  d.append(button('Cancel', closeOver), button('Answer again', () => { closeThen(() => { if (pending || working) return; editing = { entry: you.entry }; const keep = text.value, keepPics = pics, keepClips = clips; pics = []; clips = []; setText(you.text); goBtn.onclick(); setText(keep); pics = keepPics; clips = keepClips; drawPics(); }); }, 'btn main'));
  fillSheet('Answer again?', el('p', 'about', 'This removes the current answer. Files that the model already changed are not put back.'), d); });
// A message that was on its way when the app closed: the PC knows whether it arrived.
async function resume() {
  const o = store.get('outgoing', null);
  if (!o?.key || pending) return;
  try { if ((await get('/api/sent?key=' + encodeURIComponent(o.key), { quiet: true })).sent) return store.set('outgoing', null); } catch { return; }
  store.set('outgoing', null);
  if (o.text && !drafts[o.chat.id]) { drafts[o.chat.id] = o.text; store.set('drafts', drafts); if (open?.id === o.chat.id && !text.value) setText(o.text); }
  toast(`Your last message in "${o.chat.title}" wasn't sent. It's back in the message box.`);
}

// ---- moving between screens ----
const calm = matchMedia('(prefers-reduced-motion: reduce)');
function roots() { phone?.canGoBack?.(!!history.state); }
function slide(kind, change) {
  if (!document.startViewTransition || calm.matches || document.hidden) return change();
  document.documentElement.className = kind;
  const t = document.startViewTransition(change); t.ready.catch(() => {}); // another one started meanwhile
  t.finished.finally(() => { document.documentElement.className = ''; }).catch(() => {});
}
let wantOpen = null;
function show(c) {
  if (c && (wantOpen?.id ?? open?.id) === c.id) return;
  if (pending?.state === 'failed') { drafts[pending.chat.id] = pending.text; store.set('drafts', drafts); }
  if (editing && open) { delete drafts[open.id]; store.set('drafts', drafts); } // half an edit isn't a draft
  if (clips.length) toast('The files you added were left out');
  wantOpen = c; pics = []; clips = []; editing = null; if (c?.id === 'new') { place = ''; loadPlaces(); }
  slide(c ? 'fwd' : 'back', () => {
    if (wantOpen !== c) return; // moved on again already
    open = c;
    phone?.viewing?.(c && !isNew(c) ? JSON.stringify({ id: c.id, project: c.project, title: c.title }) : '');
    if (speaking) { hush(); speaking = false; }
    if (recording) { phone.stopRecording(false); recording = null; drawRec(); }
    readPcs(); views.clear(); draft = ''; draftDone = false; askNode = null; askKey = ''; pendingNode = null; doing = ''; working = !!c?.working; since = 0; follow = true; pcKey = '';
    if (pending && pending.chat.id !== c?.id) pending = null;
    const old = c && cache.get(c.id);
    version = old?.version ?? ''; used = old?.used ?? null; items = old?.items ?? []; start = old?.start ?? -1; queue = old?.queue ?? []; shellSaved = ''; queueKey = ''; loadFailed = false; stopping = false;
    $('list').hidden = !!c; $('chat').hidden = !c;
    log.replaceChildren();
    if (c) { $('title').textContent = c.title; text.value = drafts[c.id] ?? ''; drawPics(); draw(); drawSend(); grow(); toEnd(); $('jump').hidden = true; } else { listKey = ''; drawList(); }
    drawPc(); drawState();
    listen(); loadChat().catch(() => {}); tick(); roots();
  });
}
function go(c) { document.activeElement?.blur(); history.pushState({ chat: { id: c.id, project: c.project, title: c.title } }, ''); show(c); }
addEventListener('popstate', e => {
  if (talking && !e.state?.talk) endTalk();
  if (pickPage && sheet.open && !e.state?.over) { pickPage = ''; history.pushState({ ...history.state, over: true }, ''); return drawPickSheet(); } // back from thinking levels to models
  if (!e.state?.over) for (const d of [sheet, big]) if (d.open) { d.close(); sheetDraw = null; }
  if ((e.state?.chat?.id ?? null) !== (open?.id ?? null)) { showSpeed(!!e.state?.speed, true); show(e.state?.chat ?? null); }
  else showSpeed(!!e.state?.speed);
  roots();
  if (afterClose && !e.state?.over) { const go = afterClose; afterClose = null; go(); }
});
$('back').onclick = () => history.back();
$('new').onclick = () => { buzz('tap'); go(NEW); };
loadModels();
$('info').onclick = pcSheet; $('strip').onclick = pcSheet;
$('menu').onclick = () => openSheet(() => {
  const c = open, list = [action('tune', 'PC details and settings', pcSheet), action('gauge', 'Speed', openSpeed), action('mic', 'Talk instead of typing', () => startTalk())];
  if (online && status?.version) list.push(action('spark', 'Skills and connections', () => addonsSheet()));
  if (items.length) {
    const all = () => items.filter(m => m.who === 'you' || m.who === 'qwen').map(m => (m.who === 'you' ? 'You:\n' : 'The model:\n') + m.text).join('\n\n');
    list.push(action('copy', 'Copy the whole chat', () => copy(all())));
    if (phone?.share) list.push(action('share', 'Share the whole chat', () => phone.share(all())));
  }
  if (c.project === 'phone') list.push(action('x', 'Delete this chat', () => { dropPhoneChat(c.id); history.back(); }));
  if (!isNew(c)) list.push(action('file', 'Files', filesSheet), action('shield', 'Commands' + (shellNow() ? ': ' + shellNow() : ''), () => { shellAsk = false; openSheet(drawShell); }), action('pen', 'Rename', () => renameSheet(c)));
  if (!isNew(c) && phone?.moveChat) for (const p of pcs) if (!p.current) list.push(action('move', `Continue on ${p.name}`, () => moveSheet(p)));
  if (c.project === 'moved') list.push(action('x', 'Remove this copy', async () => { const r = await post('/api/moved-remove', { id: c.id }); if (r?.error) { toast(why[r.error] ?? why.failed); return; } history.back(); }));
  list.push(action('plus', 'New chat', () => { history.replaceState({ chat: NEW }, ''); show(NEW); }));
  fillSheet(c.title, ...list);
});

// ---- what Android tells us ----
window.fromPhone = (kind, data) => {
  if (speedOpen && ['open', 'new', 'text', 'photo'].includes(kind)) { showSpeed(false, true); history.replaceState(open ? { chat: open } : null, ''); }
  if (kind === 'said' && open && !talking && !wasRead(data)) { setText((text.value ? text.value.trimEnd() + ' ' : '') + data); text.focus(); }
  if (kind === 'spoken' && speaking) { speaking = false; views.clear(); draw(); }
  if (kind === 'toast') toast(data);
  if (fromPhone2(kind, data)) return;
  if (kind === 'watch') heardFrom(data);
  if (kind === 'pc') { others[data.id] = { ...others[data.id], unpaired: false, online: true, ...data }; if (sheet.open && sheetDraw === drawPcs) drawPcs(); }
  if (kind === 'pcs') { readPcs(); drawPcPick(); drawState(); }
  if (kind === 'pc' && sheet.open && sheetDraw === drawMove) drawMove();
  if (kind === 'moved') { moving = false; if (sheet.open) closeOver(); toast(moveWhy[data.error] ?? "The chat wasn't copied. Try again."); } // when it works, Android opens the other computer
  if (kind === 'recording') { recording = { at: Date.now() }; drawRec(); }
  if (kind === 'recorded') heard(data);
  if (kind === 'norecording') { recording = null; drawRec(); drawSend(); if (data) toast(data); }
  if (kind === 'saving') { saving.set(data.id, data); drawSaving(); }
  if (kind === 'unsaved') { const s = saving.get(data.id); saving.delete(data.id); drawSaving(); if (data.why !== 'cancelled') toast(`${s?.name ?? 'The file'} wasn't saved. Check the connection and try again.`); }
  if (kind === 'saved') { saving.delete(data.id); drawSaving(); if (sheet.open) { toast(`${data.name} is in your Downloads folder`); return; } $('toast').hidden = true; openSheet(() => fillSheet('Saved', el('p', 'about', `${data.name} is in your Downloads folder.`), action('eye', 'Open', () => phone.openFile(data.uri, data.type)), action('share', 'Share', () => phone.shareFile(data.uri, data.type)))); }
  if (kind === 'open' && data?.id && open?.id !== data.id) { for (const d of [sheet, big]) if (d.open) { d.close(); sheetDraw = null; } if (open) { history.replaceState({ chat: data }, ''); show(data); } else go(data); }
  if (kind === 'new' || kind === 'text' || kind === 'photo') {
    for (const d of [sheet, big]) if (d.open) { d.close(); sheetDraw = null; }
    if (open?.id !== 'new') { if (open) { history.replaceState({ chat: NEW }, ''); show(NEW); } else go(NEW); }
    if (kind === 'text') setTimeout(() => setText(data), 60);
    if (kind === 'photo') setTimeout(async () => { try { addPhotos([await (await fetch('data:image/jpeg;base64,' + data)).blob()]); } catch { toast("Couldn't read that photo."); } }, 60);
  }
};

// ---- files on their way to the phone ----
const saving = new Map();
let savingTimer = 0;
function drawSaving() {
  clearTimeout(savingTimer);
  const show = () => { const list = [...saving.values()]; $('saving').hidden = !list.length; $('saving').replaceChildren(...list.map(s => {
    const d = el('div', 'saveRow'), w = el('div'), m = el('span', 'meter'), i = el('i'), part = s.total > 0 ? s.done / s.total : 0; i.style.width = part * 100 + '%'; m.append(i);
    w.append(el('b', '', s.name), el('span', 'num', s.stuck ? 'Waiting for the connection' : s.total > 0 ? `${bytes(s.done)} of ${bytes(s.total)}` : bytes(s.done)), m); d.append(w); if (phone.cancelDownload) d.append(iconButton('x', 'Cancel ' + s.name, () => phone.cancelDownload(s.id))); return d; })); };
  if (saving.size && $('saving').hidden) savingTimer = setTimeout(show, WAIT); else show(); // a small file is done before this would appear
}

// ---- keep everything current ----
function drawState() {
  const set = (id, kind, words) => { const s = $(id), key = kind + words; if (s.dataset.k === key) return; s.dataset.k = key; s.className = 'sub' + (kind === 'bad' ? ' bad' : ''); s.replaceChildren(...(kind && kind !== 'bad' ? [el('i', 'dot ' + kind)] : []), el('span', 'num', words)); };
  if (!online) { const m = phone?.offline?.() ? 'On this phone' : odd ? "This bridge can't read your version of Bionic" : unpaired ? 'This phone is no longer paired' : navigator.onLine === false ? 'Your phone is offline' : status || net.misses > 2 ? `Can't reach ${pcName()}` : 'Connecting'; set('listState', unpaired || odd ? 'bad' : '', m); return set('chatState', unpaired || odd ? 'bad' : '', open?.project === 'phone' ? 'On this phone' : m); }
  const m = modelState(), idle = m === 'loading' ? 'Loading the model' : canAnswer() ? 'Ready' : 'The model is unloaded', n = chats.filter(c => c.working).length, asks = chats.filter(c => c.ask).length;
  set('listState', asks ? 'ask' : n ? 'on' : '', asks ? `${plural(asks, 'chat')} waiting for your answer` : n ? 'The model is working' : idle);
  const full = used != null && status.context ? Math.round(used / status.context * 100) : null;
  if (open) set('chatState', askNode ? 'ask' : working ? 'on' : '', (askNode ? 'Waiting for your answer' : working ? 'Working' : status.busy && chats.some(c => c.working && c.id !== open.id) ? 'The model is busy in another chat' : idle + (pcs.length > 1 ? ` on ${thisPc()}` : '')) + (net.slow ? ', slow connection' : full != null && open.id !== 'new' ? `, ${full}% of context used` : ''));
}
let ticking = false, turns = 0, odd = '';
async function tick() {
  if (ticking || document.hidden) return;
  ticking = true;
  try {
    const before = status?.ui, s = await get('/api/status', { quiet: true, most: net.slow ? 20000 : 10000 });
    if (before && before !== s.ui && !text.value && !pending && !sheet.open && !clips.length && !pics.length && !editing && !saving.size && !recording && !talking) return phone?.refresh ? (status.ui = s.ui, phone.refresh()) : location.reload(); // the bridge was updated
    const back = !online; status = s; online = true; unpaired = false; odd = '';
    if (back) { resume(); listen(); backOnline(); }
    if (!open || turns++ % 3 === 0) { await fetchChats(); if (!open) drawList(); }
    if (open && open.id !== 'new' && open.project !== 'phone') { const c = chats.find(x => x.id === open.id); if (c && c.title !== open.title) { open.title = c.title; $('title').textContent = c.title; } if (!live || !version) await loadChat(); }
  } catch (e) { odd = e.message === 'http 503' ? 'bionicdata' : ''; unpaired = e.message === 'unpaired'; if (unpaired || ++net.misses > 1) { if (online) listKey = ''; online = false; if (!open) drawList(); if (net.misses === 2 || (net.misses > 2 && net.misses % 5 === 0)) phone?.findPc?.(JSON.stringify(open && !isNew(open) ? { id: open.id, project: open.project, title: open.title } : null)); } } // switch routes quickly when leaving Wi-Fi and keep retrying if cellular is still coming up
  finally { ticking = false; }
  try {
    drawPc(); drawState(); drawSend(); drawPcPick(); if (open && working) drawNow();
    if (sheet.open && sheetDraw === drawPcs) drawPcs();
    if (sheet.open && sheetDraw === drawPickSheet && pickReady !== !!status?.canSend && !changing) drawPickSheet();
    if (online && !talking) phone?.busy?.(JSON.stringify(chats.map(c => c.id === open?.id ? { ...c, working } : c).filter(c => c.working || c.ask).map(c => ({ id: c.id, project: c.project, title: c.title }))));
  } catch (e) { console.error('draw', e); }
}
(async function keepGoing() { for (;;) { await rest(net.slow || !online ? 4000 : 2000); await tick(); } })();
function openSpeed() { history.pushState({ ...history.state, over: undefined, speed: true }, ''); showSpeed(true); roots(); }
$('speedBack').onclick = () => history.back();
document.addEventListener('visibilitychange', () => { listen(); tick(); });
addEventListener('online', () => { if (!online) phone?.findPc?.(JSON.stringify(open && !isNew(open) ? { id: open.id, project: open.project, title: open.title } : null)); tick(); });

for (const [id, name] of Object.entries({ info: 'tune', back: 'back', menu: 'more', speedBack: 'back', jump: 'down', addPhoto: canAttach() ? 'plus' : 'photo', mic: 'mic', stopEdit: 'x', talk: 'wave', talkEnd: 'x', talkVoice: 'sound' })) $(id).append(icon(name));
$('new').append(icon('plus'), 'New chat');
if (canAttach()) $('addPhoto').setAttribute('aria-label', 'Add photos or files');
$('addPhoto').hidden = !phone && /Android/.test(navigator.userAgent); // the first version of the Android app can't pick photos
$('mic').hidden = !phone?.dictate; $('talk').hidden = !phone?.listen;
$('talk').onclick = startTalk; $('talkEnd').onclick = () => history.back(); $('orb').onclick = tapTalk; $('talkMute').onclick = muteTalk; $('talkVoice').onclick = () => { if (talking && talking.state !== 'paused') { clearTimeout(talking.idle); if (talking.turn) cutOff(talking); hush(); phone.converse?.(false); phone.stopListening(); talking.state = 'paused'; drawTalk(); } voiceSheet(); };
drawList(); drawPc(); drawState(); drawPcPick();
if (history.state?.speed) showSpeed(true, true); // after a reload
if (history.state?.chat) show(history.state.chat);
else if (history.state && !speedOpen) history.replaceState(null, '');
roots(); tick(); phone?.ready?.();
