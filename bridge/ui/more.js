'use strict';
// Chats that live on the phone, messages that wait for the computer, and putting things right there. Loaded before app.js, so nothing here runs by itself.

// ---- chats on this phone ----
// A chat starts here when the computer can't be reached, or when you talk instead of typing. With a Gemini key it gets answers right away.
// As soon as the computer is back, it can go on in Bionic with everything that was said.
let phoneChats = null, later = [];
// A chat that waits belongs to the computer it was written for. It goes to another one only when you say so, and after a day it asks first.
const DAY = 864e5, herePc = () => pcs.find(p => p.current)?.id ?? '';
const waitHere = c => { c.waits = true; if (c.pc?.id !== herePc()) { c.key = null; delete c.home; } c.pc = { id: herePc(), name: thisPc() }; c.since = Date.now(); };
const waitsHere = c => !!c.waits && c.pc?.id === herePc(), tooOld = c => !!c.waits && Date.now() - (c.since ?? 0) > DAY, goesNow = c => waitsHere(c) && !tooOld(c);
/** This chat waits for another computer. The app lets no page change it, so moving or deleting it is asked by the app itself. */
const heldFor = c => !!(c?.waits || c?.refused) && !!c.pc?.id && c.pc.id !== herePc() && !!phone?.askChat;
function sendHere(p) { if (heldFor(p)) return phone.askChat(p.id, false); delete p.refused; waitHere(p); keepPhone(); draw(); backOnline(); }
function chatDecided({ id, drop }) { const p = phoneChat(id); if (!p) return; if (!drop) { p.pc = null; return sendHere(p); } dropPhoneChat(id); toast('Deleted'); if (open?.id === id) history.back(); }
function onPhone() {
  if (!phoneChats) { phoneChats = own.get('chats', []); later = store.get('later', []); }
  return phoneChats.map(c => ({ ...c, held: !!c.refused || waitsHere(c) && tooOld(c), project: 'phone', projectName: 'On this phone', preview: c.items.at(-1)?.text.replace(/\s+/g, ' ').slice(0, 140) ?? '' }));
}
const phoneChat = id => (onPhone(), phoneChats.find(c => c.id === id));
function keepPhone() {
  phoneChats.sort((a, b) => b.updated - a.updated); phoneChats = phoneChats.filter((c, i) => i < 200 || c.waits || c.refused); // one that wasn't sent yet is never dropped
  own.set('chats', phoneChats); listKey = ''; if (!open) drawList();
}
function newPhoneChat(first) {
  onPhone();
  const c = { id: 'p-' + newKey(), title: first.replace(/\s+/g, ' ').slice(0, 60) || 'New chat', items: [], updated: Date.now(), waits: false };
  phoneChats.unshift(c); return c;
}
function dropPhoneChat(id) { onPhone(); phoneChats = phoneChats.filter(c => c.id !== id); keepPhone(); }
const showsAs = c => c.items.map((m, i) => ({ key: 'p' + i, who: m.who, text: m.text, at: m.at }));
async function loadPhoneChat(c) {
  const p = phoneChat(c.id);
  version = 'phone'; items = p ? showsAs(p) : []; start = 0; queue = []; used = null; loadFailed = false;
  draw(); drawState();
}
function phoneChatSheet(c) {
  buzz('long');
  const held = heldFor(phoneChat(c.id));
  openSheet(() => fillSheet(c.title, ...held ? [] : [action('pen', 'Rename', () => openSheet(() => { const i = el('input', 'field'), d = el('div', 'acts'); i.value = c.title; i.maxLength = 100; i.setAttribute('aria-label', 'Name'); d.style.padding = '0 22px 10px';
    d.append(button('Cancel', closeOver), button('Save', () => { const p = phoneChat(c.id); if (p && i.value.trim()) { p.title = i.value.trim(); keepPhone(); } closeOver(); }, 'btn main')); fillSheet('Rename', i, d); }))],
  action('x', 'Delete', () => { if (held) return phone.askChat(c.id, true); dropPhoneChat(c.id); toast('Deleted'); }), el('p', 'about', 'This chat is only on this phone.')));
}

/** Takes over sending when it doesn't go to Bionic right now. Gives false when it does. */
async function phoneSends(p, fail) {
  const c = p.chat;
  if (online && !unpaired && (c.project === 'phone' ? status?.canSend : true) && c.project !== 'phone') return false;
  const kept = c.project === 'phone' ? phoneChat(c.id) : null, elsewhere = !!(kept?.waits || kept?.refused) && kept.pc?.id !== herePc(); // it waits for another computer, so writing in it here doesn't move it
  if (online && !unpaired && c.project === 'phone' && status?.canSend && !p.stay && !elsewhere) return handOver(p, fail);
  if (elsewhere) { fail('elsewhere', `This chat waits for ${kept.pc?.name ?? 'another computer'}. Send it to ${thisPc()} first, or open the app with that computer.`); return true; }
  if (p.photos.length || p.clips.length) { if (phone?.offline?.()) fail('files', 'Photos and files need a computer. Connect one first.'); else { p.state = 'held'; drawPending(p); drawSend(); } return true; } // they go out by themselves when the PC is back
  if (!isNew(c) || c.project === 'moved') { // an existing Bionic chat: it waits here
    if (p.edit) { fail('nolink', `Editing needs a connection to ${pcName()}.`); return true; }
    onPhone(); later.push({ key: p.key, chat: { id: c.id, project: c.project, title: c.title }, text: p.text, at: Date.now() }); store.set('later', later);
    clearPending(p); if (open) draw(); else drawList(); return true;
  }
  // a new chat, or one that is already on this phone
  let mine = c.project === 'phone' ? phoneChat(c.id) : null;
  if (!mine) { mine = newPhoneChat(p.text); mine.place = p.place; }
  mine.items.push({ who: 'you', text: p.text, at: Date.now() }); mine.updated = Date.now(); delete mine.refused; if (phone?.hasKey?.()) mine.waits = false; else waitHere(mine); keepPhone();
  clearPending(p);
  if (open?.id === c.id) { const now = { id: mine.id, project: 'phone', title: mine.title }; if (c.project !== 'phone') becomes(now); await loadPhoneChat(open); follow = true; }
  if (!mine.waits) await geminiAnswers(mine, false).catch(() => { waitHere(mine); keepPhone(); draw(); });
  return true;
}
// ---- answers from Gemini while the computer is away. Only with your own key, kept on the phone ----
const asking2 = new Map(); // id -> { add, end, fail }
function geminiAsk(list, spoken, add) {
  const id = newKey();
  return { stop: () => { phone.stopGemini?.(id); asking2.get(id)?.end(); }, done: new Promise((ok, no) => { asking2.set(id, { add, end: () => { asking2.delete(id); ok(); }, fail: w => { asking2.delete(id); no(new Error(w)); } }); phone.gemini(id, JSON.stringify(list.slice(-60)), spoken); }) };
}
async function geminiAnswers(c, spoken) {
  const mine = () => open?.id === c.id;
  if (mine()) { setWorking(true); doing = 'Gemini is answering'; draw(); }
  let text = '';
  try {
    await geminiAsk(c.items, spoken, t => { text += t; if (mine()) { draft = text; drawDraft(); } }).done;
    if (!text.trim()) throw new Error('empty');
    c.items.push({ who: 'qwen', text: text.trim(), at: Date.now(), by: 'Gemini' }); c.updated = Date.now(); c.waits = false; keepPhone(); buzz('done');
  } catch (e) { toast(geminiWhy[e.message] ?? geminiWhy.google); throw e; }
  finally { if (mine()) { setWorking(false); draft = ''; await loadPhoneChat(open); } }
  if (mine()) readNew(open);
}
const geminiWhy = { badkey: 'Google refused the Gemini key on this phone.', limit: "You've reached Google's limit for now. The message waits for your PC.", google: "Couldn't reach Gemini. The message waits for your PC.", empty: 'Gemini gave no answer. The message waits for your PC.', nokey: 'There is no Gemini key on this phone.' };

// ---- the computer is back ----
/** Moves a chat from the phone into Bionic, with everything that was said, and sends the newest message there. */
async function handOver(p, fail) {
  const c = phoneChat(p.chat.id);
  if (!c) { fail('gone', 'This chat was deleted.'); return true; }
  p.state = 'sending'; p.from = Date.now(); drawPending(p); drawSend();
  const uploaded = [];
  if (p.clips?.length) {
    try {
      for (const f of p.clips) {
        if (!f.done) { await upload(f, () => {}, () => !!p.stop?.signal.aborted); f.done = true; }
        uploaded.push({ id: f.id, name: f.name, size: f.blob.size, type: f.blob.type });
      }
    } catch (e) { fail(e.message, why[e.message] ?? "Couldn't send that file."); return true; }
  }
  const r = await toBionic(c, p.text, p.key, { photos: (p.photos ?? []).map(x => x.data ?? x), files: uploaded, dropLastIfSame: false });
  if (r.error) { fail(r.error, refusedFor(r.error)); return true; }
  clearPending(p); finishMove(c, r, p.chat);
  return true;
}
async function ready() { // a model has to be loaded, unless there are only cloud models
  if (status?.model?.none || canAnswer()) return true;
  if (modelState() !== 'loading') await setModel('load', false, fresh.model);
  for (let i = 0; i < 200; i++) { if (canAnswer()) return true; if (status?.model?.problem || !online) return false; await rest(1000); await tick(); }
  return false;
}
async function toBionic(c, text, key, { photos = [], files = [], dropLastIfSame = true } = {}) {
  if (!await ready()) return { error: online ? 'unloaded' : 'nolink' };
  const said = dropLastIfSame ? c.items.filter(m => m.text !== text || m !== c.items.at(-1)) : c.items;
  if (!said.length) return post('/api/send', { project: 'new', id: 'new', key, text, photos, files, model: fresh.model, level: fresh.level, shell: fresh.shell, inProject: c.place || undefined }, { quiet: true });
  if (c.home && c.home.pc !== herePc()) { delete c.home; c.key = null; } // that was on another computer
  if (!c.home) { // the same way chats move between computers
    const r = await post('/api/import', { v: 1, thread: c.id.replace(/^p-/, ''), title: c.title, from: 'Phone', items: said.map(m => ({ who: m.who, text: m.text, at: m.at })), files: [], skipped: [] }, { quiet: true });
    if (r.error) return r;
    c.home = { project: r.project, id: r.id, pc: herePc() }; keepPhone();
  }
  return post('/api/send', { project: c.home.project, id: c.home.id, key, text, photos, files, model: fresh.model, level: fresh.level, shell: fresh.shell }, { quiet: true });
}
function finishMove(c, r, was) {
  dropPhoneChat(c.id);
  if (open && open.id === (was?.id ?? c.id)) { const now = { id: r.id, project: r.project, title: c.title }; history.replaceState({ ...history.state, chat: now }, ''); open = null; show(now); }
  chatsTag = ''; fetchChats().then(() => { listKey = ''; if (!open) drawList(); }, () => {});
}
let bringing = false, broughtAt = 0;
const oldWords = () => `This waited for more than a day, so it isn't sent to ${pcName()} by itself.`;
const laterWaits = () => (onPhone(), later.length > 0 || phoneChats.some(goesNow)) && !!status?.canSend;
const PASSING = ['unpaired', 'nolink', 'unloaded', 'off', 'slow', 'notopen', 'busy', 'full']; // these pass by themselves, so the message just keeps waiting
async function backOnline() {
  if (bringing || talking) return;
  bringing = true; broughtAt = Date.now();
  try {
    onPhone();
    for (const m of [...later]) {
      if (!online || !status?.canSend) break;
      if (Date.now() - m.at > DAY) { // too long ago to send by itself
        later = later.filter(x => x !== m); store.set('later', later);
        sendings.push({ key: m.key, chat: m.chat, text: m.text, photos: [], clips: [], files: [], at: m.at, from: 0, state: 'sending' }); sendFailed(sendings.at(-1), 'old', oldWords()); continue;
      }
      let r = await post('/api/send', { project: m.chat.project, id: m.chat.id, key: m.key, queue: true, text: m.text, files: [] }, { quiet: true });
      if (PASSING.includes(r.error)) { if (['notopen', 'full'].includes(r.error)) continue; break; }
      if (r.error === 'othermodel' && !m.tried) { // that chat needs its own model
        if (chats.some(c => c.working)) break;
        m.tried = true;
        await setModel('load', false, r.model); for (let i = 0; i < 180 && online && !(modelState() === 'loaded' && status.model.key === r.model) && !status?.model?.problem; i++) { await rest(1000); await tick(); }
        r = await post('/api/send', { project: m.chat.project, id: m.chat.id, key: m.key + 'b', queue: true, text: m.text, files: [] }, { quiet: true });
      }
      if (r.error === 'nolink') break;
      later = later.filter(x => x !== m); store.set('later', later);
      if (r.error) { sendings.push({ key: newKey(), chat: m.chat, text: m.text, photos: [], clips: [], files: [], at: m.at, from: 0, state: 'sending' }); sendFailed(sendings.at(-1), r.error, refusedFor(r.error)); }
      if (open?.id === m.chat.id) { version = ''; loadChat().catch(() => {}); }
    }
    for (const c of phoneChats.filter(goesNow)) {
      if (!online || !status?.canSend) break;
      const last = c.items.at(-1);
      if (last?.who !== 'you') { c.waits = false; keepPhone(); continue; }
      c.key ??= newKey(); keepPhone();
      const r = await toBionic(c, last.text, c.key);
      if (r.error === 'unsure') { c.waits = false; keepPhone(); toast(`"${c.title}" may have reached ${pcName()} already. Check your chats.`); continue; }
      if (r.error) {
        if (!['nolink', 'unpaired'].includes(r.error)) c.key = null; // a definite answer: a later try is a new message
        const passes = PASSING.includes(r.error);
        if (!passes) { c.waits = false; c.refused = r.error; toast(`"${c.title}" wasn't sent. It's kept on this phone.`); } // the PC said no, so it waits for the person and isn't tried again by itself
        keepPhone(); if (passes) break; else continue;
      }
      toast(`"${c.title}" went to ${pcName()}`); finishMove(c, r);
    }
  } finally { bringing = false; listKey = ''; if (!open) drawList(); else draw(); }
}
const laterIn = id => (onPhone(), later.filter(m => m.chat.id === id));
function laterViews() {
  if (!open) return [];
  const p = open.project === 'phone' ? phoneChat(open.id) : null;
  if (p?.waits && !working) {
    if (phone?.offline?.()) return [el('p', 'item foot', 'To get answers, connect your computer, or add your own Gemini key under Settings, Voice.')];
    if (goesNow(p)) return [el('p', 'item foot', `This goes to ${pcName()} as soon as it can be reached.`)];
    const mine = waitsHere(p), e = el('p', 'item foot bad long');
    e.append(el('span', '', mine ? oldWords() : p.pc?.name ? `This waits for ${p.pc.name}. It goes out when you open the app with that computer.` : "This isn't sent yet, because it wasn't written for a particular computer."),
      button(mine ? 'Send now' : `Send to ${thisPc()}`, () => sendHere(p), 'link'));
    return [e];
  }
  if (p?.refused && !working) {
    const mine = p.pc?.id === herePc(), e = el('p', 'item foot bad long');
    e.append(el('span', '', mine ? refusedFor(p.refused) : `${p.pc?.name ?? 'Another computer'} refused this, so it is kept here.`), ...(mine && p.refused === 'answersoff' && isAway() ? [button('Change', changeCommands, 'link')] : []),
      button(!mine ? `Send to ${thisPc()}` : p.refused === 'answersoff' && !isAway() ? 'Send now' : 'Try again', () => sendHere(p), 'link'));
    return [e];
  }
  return laterIn(open.id).map(m => { const e = el('div', 'item you wait'), b = el('div', 'say md'), f = el('div', 'foot num'); b.append(render(m.text)); f.append(el('span', '', `Waiting for ${pcName()}`), button('Remove', () => { later = later.filter(x => x !== m); store.set('later', later); setText(text.value || m.text); draw(); }, 'link')); e.append(b, f); return e; });
}

// ---- putting things right on the computer ----
const bionicWords = () => ({ closed: 'Bionic is closed on your PC, so nothing can be sent.', plain: 'Bionic has to restart once before your phone can send messages.', starting: 'Bionic is starting.' })[status?.bionic] ?? why.off;
const bionicFix = () => status?.version ? { closed: 'Open Bionic', plain: 'Restart Bionic' }[status.bionic] : null;
function bionicNote() { const d = el('div'); d.append(el('p', 'about', bionicWords())); if (bionicFix()) { const b = button(bionicFix(), () => pressing(b, () => fixBionic()), 'btn main'); b.style.margin = '0 22px 14px'; d.append(b); } return d; }
async function fixBionic(force) {
  toast(status?.bionic === 'plain' || force ? 'Restarting Bionic' : 'Opening Bionic');
  const r = await post('/api/pc', { action: status?.bionic === 'closed' ? 'open-bionic' : 'restart-bionic', force: !!force });
  if (r.error === 'working') return openSheet(() => sure('Restart Bionic?', 'A chat is still working or waiting for your answer. Restarting stops it.', 'Restart', () => fixBionic(true)));
  toast(r.error ? problem(r) : 'Bionic is ready'); await tick(); if (sheet.open && sheetDraw) sheetDraw();
}
function sure(title, words, yes, go) { const d = el('div', 'acts'); d.style.padding = '0 22px 10px'; d.append(button('Cancel', closeOver), button(yes, () => closeThen(go), 'btn main')); fillSheet(title, el('p', 'about', words), d); }
async function draftSheet(c) {
  const tok = draftSheet.t = {}, wait = el('div', 'about'), calm2 = slowly(wait); openSheet(() => fillSheet('Unsent text on your PC', wait));
  const r = await post('/api/pc', { action: 'draft', project: c.project, id: c.id }); calm2();
  if (!sheet.open || draftSheet.t !== tok) return;
  if (r.error) return fillSheet('Unsent text on your PC', el('p', 'about', problem(r)), button('Try again', () => draftSheet(c), 'link inSheet'));
  if (!r.text && !r.files) return fillSheet('Unsent text on your PC', el('p', 'about', 'The message box is empty now. Try sending again.'));
  const d = el('div', 'acts'); d.style.padding = '0 22px 10px';
  const go = button('Remove it', () => pressing(go, async () => { const x = await post('/api/pc', { action: 'clear-draft', project: c.project, id: c.id }); closeOver(); toast(x.error ? problem(x) : 'Removed. You can send now.'); const p = sendingIn(c.id).find(p => p.error === 'draft'); if (!x.error && p) deliver(p); }), 'btn main');
  d.append(...(r.text ? [button('Copy', () => copy(r.text))] : [button('Cancel', closeOver)]), go);
  fillSheet('Unsent text on your PC', el('p', 'about', `This is in the chat's message box in Bionic${r.files ? `, with ${plural(r.files, 'file')}` : ''}:`), ...(r.text ? [el('div', 'free', r.text.slice(0, 3000))] : []), d);
}
