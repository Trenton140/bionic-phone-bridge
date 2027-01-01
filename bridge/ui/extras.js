'use strict';
// Skills and connections, the setup check, paired phones, and the settings that go with them. Loaded before app.js, so nothing here runs by itself.

const go2 = (name, value, go) => { const b = el('button', 'do tap'); b.append(el('span', '', name), el('span', 'val', value), icon('next')); b.onclick = () => closeThen(go); return b; };
const AWAKE = { work: ['While it works or a phone is connected', 'The PC may sleep the rest of the time'], always: ['Always', 'The app can always reach it'], never: ['Never', "Follows Windows' own sleep settings"] };
/** Rows for the settings sheet: what is kept on the phone, and what is kept on the PC. */
function phoneSettings() { const v = voiceSet().voice; return [go2('Voice', !v ? "Phone's voice" : v.startsWith('pc:') ? v.slice(3) || 'This PC' : 'Gemini', voiceSheet)]; }
function moreSettings() { return online && status?.version ? [go2('Skills and connections', '', addonsSheet), go2('Keep the PC awake', { work: 'When needed', always: 'Always', never: 'Never' }[status.pc?.awake] ?? '', awakeSheet), go2('Paired phones', '', phonesSheet), go2('Check my setup', '', checkSheet)] : []; }
const lostSheet = (title, again) => fillSheet(title, el('p', 'about', `Can't reach ${pcName()}.`), button('Try again', again, 'link inSheet'));
function awakeSheet() {
  openSheet(() => { const g = el('div'); g.setAttribute('role', 'radiogroup');
    for (const [v, [name, about]] of Object.entries(AWAKE)) { const b = el('button', 'do choice tap'), s = el('span'); s.append(el('b', '', name), el('small', '', about)); b.append(s); const on = status?.pc?.awake === v; if (on) { const t = icon('check'); t.classList.add('tick'); b.append(t); } b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(on)); b.onclick = async () => { buzz('tap'); if (on) return closeOver(); for (const o of g.children) o.disabled = true; const say = s.lastChild, t = setTimeout(() => { say.textContent = `Waiting for ${pcName()}`; }, WAIT), r = await post('/api/pc', { action: 'awake', value: v }, setting); clearTimeout(t); if (r.error) { toast(problem(r)); say.textContent = about; for (const o of g.children) o.disabled = false; return; } if (status?.pc) status.pc.awake = v; tick(); closeOver(); }; g.append(b); }
    fillSheet('Keep the PC awake', g, el('p', 'about', "A PC that sleeps can't be reached by the app.")); });
}

// ---- skills and MCP connections ----
let addons = null;
async function addonsSheet(tab = 'skills') {
  const tok = addonsSheet.t = {}, wait = el('div', 'about'), done = slowly(wait); addonsSheet.tab = tab; openSheet(() => fillSheet('Skills and connections', wait));
  try { addons = await get('/api/addons'); } catch { done(); if (sheet.open && addonsSheet.t === tok) lostSheet('Skills and connections', () => addonsSheet(tab)); return; }
  done(); if (sheet.open && addonsSheet.t === tok) { sheetDraw = drawAddons; drawAddons(); }
}
function drawAddons() {
  const tab = addonsSheet.tab, chips = el('div', 'places'); chips.setAttribute('role', 'tablist'); chips.style.padding = '0 22px 8px';
  for (const [k, n] of [['skills', `Skills (${addons.skills.length})`], ['mcp', `MCP connections (${addons.mcp.length})`]]) { const b = el('button', 'chip tap'); b.append(el('span', '', n)); b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(tab === k)); b.setAttribute('aria-checked', String(tab === k)); b.onclick = () => { addonsSheet.tab = k; buzz('tap'); drawAddons(); }; chips.append(b); }
  const out = [chips], note = el('p', 'about'), change = async (b, body) => {
    b.disabled = true; note.replaceChildren(el('i', 'spin'), ' Changing it in Bionic');
    const r = await post('/api/addons', body, setting); if (r.skills) addons = r;
    if (sheet.open && sheetDraw === drawAddons) { drawAddons(); if (r.said) toast(r.said); }
    if (r.error) toast(problem(r)); return r;
  };
  const row = (x, body) => { const b = el('button', 'do choice tap' + (x.on ? ' on' : '')), s = el('span'); s.append(el('b', '', x.name), el('small', '', x.about || x.where || '')); b.append(s, el('i', 'switch')); b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(x.on)); b.onclick = () => { buzz('tap'); change(b, body); }; return b; };
  if (tab === 'skills') {
    let from = null;
    if (!addons.skills.length) out.push(el('p', 'about', 'There are no skills yet. Ask the model to make or install one, for example: "Make a skill from what we just did."'));
    else out.push(el('p', 'about', 'The model uses a skill by itself when it fits. To ask for one, use the plus button in a chat.'));
    out.push(note);
    for (const x of addons.skills) { if (x.from !== from) { from = x.from; if (from) out.push(el('h2', 'when', 'From ' + from)); } out.push(row(x, { action: 'skill', id: x.id, on: !x.on })); }
  } else {
    if (!addons.mcp.length) out.push(el('p', 'about', 'MCP connections give the model extra tools, such as a calendar or a website. There are none yet.'));
    out.push(note);
    for (const x of addons.mcp) { const r = row(x, { action: 'mcp', id: x.id, on: !x.on }); r.addEventListener('contextmenu', e => { e.preventDefault(); mcpSheet(x); }); out.push(r); }
    if (addons.mcp.length) out.push(el('p', 'about', 'Hold a connection to remove it.'));
    out.push(action('plus', 'Add a connection', addMcpSheet));
  }
  fillSheet('Skills and connections', ...out);
}
const mcpSheet = x => { buzz('long'); closeThen(() => openSheet(() => sure(`Remove ${x.name}?`, 'The model can no longer use it. Its sign-in on the PC is removed too.', 'Remove', async () => { toast('Removing it in Bionic'); const r = await post('/api/addons', { action: 'remove-mcp', id: x.id }, { most: 60000 }); toast(r.error ? problem(r) : 'Removed'); }))); };
function addMcpSheet() {
  openSheet(() => {
    const n = el('input', 'field'), u = el('input', 'field'), d = el('div', 'acts'), note = el('p', 'about', 'Only add connections you trust. The model can use their tools, and they see what it sends them. If it needs a sign-in, finish that in Bionic on your PC.');
    n.placeholder = 'Name'; n.maxLength = 60; n.setAttribute('aria-label', 'Name'); u.placeholder = 'https://example.com/mcp'; u.type = 'url'; u.maxLength = 500; u.setAttribute('aria-label', 'Web address'); u.autocapitalize = 'off';
    d.style.padding = '0 22px 10px';
    const ok = button('Add', () => {
      if (!n.value.trim() || !/^https?:\/\/[^\s"<>]+$/i.test(u.value.trim())) { note.textContent = 'Fill in a name and a web address that starts with https://'; return; }
      pressing(ok, async () => { const r = await post('/api/addons', { action: 'add-mcp', name: n.value.trim(), value: u.value.trim() }); if (r.error) { note.textContent = problem(r); return; } addons = r; toast(r.said || 'Added'); closeThen(() => addonsSheet('mcp')); });
    }, 'btn main');
    d.append(button('Cancel', closeOver), ok); fillSheet('Add an MCP connection', n, u, note, d); sheetDraw = null;
  });
}
/** Names a skill in the message box. */
async function skillPick() {
  const tok = skillPick.t = {}, wait = el('div', 'about'), done = slowly(wait); openSheet(() => fillSheet('Use a skill', wait));
  try { addons = await get('/api/addons'); } catch { done(); if (sheet.open && skillPick.t === tok) lostSheet('Use a skill', skillPick); return; }
  done(); if (!sheet.open || skillPick.t !== tok) return;
  const list = addons.skills.filter(s => s.on), names = [...new Set(list.map(s => s.name))];
  fillSheet('Use a skill', ...(names.length ? names.map(n => { const s = list.find(x => x.name === n), b = el('button', 'do choice tap'), w = el('span'); w.append(el('b', '', n), el('small', '', s.about)); b.append(w); b.onclick = () => closeThen(() => { setText(`Use the skill "${n}". ` + text.value); text.focus(); }); return b; }) : [el('p', 'about', 'No skill is switched on.')]));
}

// ---- check my setup ----
async function checkSheet() {
  const tok = checkSheet.t = {}, p = el('p', 'loading'); p.append(el('i', 'spin'), el('span', '', `Checking ${pcName()}`)); openSheet(() => fillSheet('Check my setup', p)); sheetDraw = null;
  let r; try { r = await get('/api/check', { most: 60000 }); } catch { return sheet.open && checkSheet.t === tok && lostSheet('Check my setup', checkSheet); }
  if (!sheet.open || checkSheet.t !== tok) return;
  const fix = { 'open-bionic': ['Fix it', () => closeThen(() => fixBionic())], awake: ['Change', () => closeThen(awakeSheet)] };
  const rows = r.list.map(x => { const d = el('div', 'found'), w = el('div'); d.append(el('i', 'state ' + x.state)); w.append(el('b', '', x.title), el('small', '', x.text)); if (fix[x.act]) { const b = button(fix[x.act][0], fix[x.act][1], 'link'); b.style.display = 'block'; w.append(b); } d.append(w); return d; });
  const report = [`Bionic Phone app ${phone?.version?.() ?? 'in a browser'}, bridge ${r.version}, Bionic ${r.bionic ?? 'not found'}`, ...r.list.map(x => `[${x.state}] ${x.title}: ${(x.safe ?? x.text).replace(/\d{1,3}(\.\d{1,3}){3}/g, '(address)')}`)].join('\n');
  fillSheet({ ok: 'Everything is ready', warn: 'Ready, with a few notes', bad: 'Something needs fixing' }[r.worst], ...rows, action('copy', 'Copy this for a bug report', () => copy(report)), el('p', 'foot', ''));
}

// ---- paired phones ----
async function phonesSheet() {
  const tok = phonesSheet.t = {}, wait = el('div', 'about'), done = slowly(wait); openSheet(() => fillSheet('Paired phones', wait));
  let all; try { all = await get('/api/phones'); } catch { done(); if (sheet.open && phonesSheet.t === tok) lostSheet('Paired phones', phonesSheet); return; }
  done(); if (!sheet.open || phonesSheet.t !== tok) return;
  fillSheet('Paired phones', el('p', 'about', `These phones can use ${thisPc()}. Remove one that you lost or gave away.`), ...all.map(p => {
    const b = el('button', 'do choice tap'), s = el('span'); s.append(el('b', '', p.name + (p.here ? ' (this phone)' : '')), el('small', 'num', p.seen ? 'Last used ' + fullTime(p.seen) : 'Not used since the update'), ...(p.moves ? [el('small', '', p.here ? 'Still moves to the new relay. That happens by itself while the app is open.' : 'Still uses the old relay. Open the app on it, or remove it if you no longer use it.')] : [])); b.append(icon('phone'), s);
    b.onclick = () => closeThen(() => openSheet(() => sure(`Remove ${p.name}?`, p.here ? 'This phone then needs a new pairing code to connect again.' : 'It can no longer connect until you pair it again.', 'Remove', async () => { const r = await post('/api/unpair', { phone: p.id }); toast(r.error ? problem(r) : 'Removed'); if (r.me) tick(); })));
    return b;
  }));
}
