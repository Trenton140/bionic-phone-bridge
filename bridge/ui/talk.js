'use strict';
// Reading aloud, and talking with the model hands-free. Loaded before app.js, so nothing here runs by itself.

// ---- the voice that reads aloud: the phone's own, or one of Gemini's ----
let talking = null; // the conversation on screen: { chat, state, text, stop, muted }
const voiceSet = () => ({ voice: '', read: false, ...own.get('voice', {}) }); // voice '': the phone's own
const setVoice = v => own.set('voice', { ...voiceSet(), ...v });
/** Where a Gemini voice can come from now: the computer's key, or the phone's. Without either, the phone's own voice reads. */
const voiceFrom = () => !voiceSet().voice ? '' : online && status?.voice?.key ? 'pc' : phone?.hasKey?.() ? 'phone' : '';
function sayPart(id, t) { const from = voiceFrom(); if (phone?.say) phone.say(id, t, from ? voiceSet().voice : '', from); else phone?.speak?.(t); }
function sayAll(t) { sayPart('all', t.slice(0, 12000)); }
function hush() { phone?.hush ? phone.hush() : phone?.stopSpeaking?.(); }
/** Reads a new answer by itself, when you turned that on. */
function readNew(c) {
  if (!voiceSet().read || talking || !open || open !== c || document.hidden) return;
  const last = items.findLast(m => m.who === 'qwen' || m.who === 'you');
  if (last?.who !== 'qwen' || readNew.last === c.id + last.key + last.text.length) return;
  readNew.last = c.id + last.key + last.text.length; speaking = true; sayAll(plain(last.text)); views.clear(); draw();
}
const voiceSheet = () => openSheet(drawVoice);
function drawVoice() {
  const now = voiceSet(), can = !!status?.voice?.key || !!phone?.hasKey?.(), g = el('div'); g.setAttribute('role', 'radiogroup'); g.setAttribute('aria-label', 'Voice');
  const row = (v, name, about) => {
    const b = el('button', 'do choice tap'), s = el('span'); s.append(el('b', '', name), el('small', '', about)); b.append(s);
    if (now.voice === v) { const t = icon('check'); t.classList.add('tick'); b.append(t); }
    b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(now.voice === v)); b.disabled = !!v && !can;
    b.onclick = () => { setVoice({ voice: v }); buzz('tap'); drawVoice(); hush(); sayPart('try', 'Hi! This is how I sound.'); };
    return b;
  };
  g.append(row('', "This phone's voice", 'Works everywhere and stays on your phone'), ...[['Kore', 'Clear and warm'], ['Puck', 'Lively'], ['Aoede', 'Light and easy'], ['Charon', 'Calm and low']].map(([v, about]) => row(v, `Gemini, ${v}`, about)));
  const read = el('button', 'do tap' + (now.read ? ' on' : '')); read.setAttribute('role', 'switch'); read.setAttribute('aria-checked', String(now.read));
  read.append(el('span', '', 'Read new answers aloud by itself'), el('i', 'switch')); read.onclick = () => { setVoice({ read: !now.read }); buzz('tap'); drawVoice(); };
  fillSheet('Voice', g, el('div', 'split'), read, el('p', 'about', can ? 'With a Gemini voice, the text that is read aloud goes to Google.' : 'The Gemini voices sound more natural. They need your own Gemini key, on your PC or on this phone.'),
    ...(phone?.askKey ? [action('shield', phone.hasKey() ? "Change or remove this phone's Gemini key" : 'Add a Gemini key on this phone', () => phone.askKey())] : []));
}

// ---- conversation ----
// Listen, answer, speak, listen again. Short answers come straight from the model on the PC; without the PC, from Gemini when you added a key.
function startTalk() {
  if (talking) return;
  if (!phone?.listen) return toast('Conversations need the newest Bionic Phone app');
  if (sheet.open) return closeThen(startTalk);
  hush(); speaking = false; onPhone();
  const from = open?.project === 'phone' ? phoneChat(open.id) : null;
  const chat = from ?? { id: 'p-' + newKey(), title: '', items: open && open.id !== 'new' ? items.filter(m => m.who === 'you' || m.who === 'qwen').slice(-12).map(m => ({ who: m.who, text: m.text.slice(0, 4000), at: m.at, before: true })) : [], updated: Date.now(), waits: false };
  talking = { chat, saved: !!from, state: 'starting', words: '', told: '', parts: 0, fails: 0 };
  history.pushState({ ...history.state, over: undefined, talk: true }, ''); $('talkbox').hidden = false; roots(); phone.awake?.(true); drawTalk(); hear();
  if (online && canAnswer()) post('/api/talk', { action: 'warm' }, { quiet: true });
}
function endTalk() {
  const t = talking; if (!t) return;
  talking = null; t.turn = null; t.stop?.(); phone.stopListening(); hush(); phone.awake?.(false); $('talkbox').hidden = true;
  const said = t.chat.items.filter(m => !m.before);
  if (!said.length || t.saved && !t.changed) return;
  if (!t.saved) { t.chat.title ||= said[0].text.slice(0, 60); phoneChats.unshift(t.chat); }
  t.chat.items = t.chat.items.map(({ before, ...m }) => m); t.chat.updated = Date.now(); t.chat.waits = false; keepPhone();
  const now = { id: t.chat.id, project: 'phone', title: t.chat.title };
  if (open?.id === now.id) loadPhoneChat(open); else setTimeout(() => { if (open) { history.replaceState({ chat: now }, ''); show(now); } else go(now); }, 60);
}
function hear() {
  const t = talking; if (!t || t.muted) return;
  t.state = 'listening'; t.words = ''; t.turn = null; drawTalk(); phone.listen();
}
const talkWhy = { unloaded: "The model couldn't be loaded.", nolink: "Your PC can't be reached.", nokey: "Your PC can't be reached. With a Gemini key on this phone, you can talk without it." };
async function reply(words) {
  const t = talking; if (!t) return;
  t.chat.items.push({ who: 'you', text: words, at: Date.now() }); t.changed = true;
  t.state = 'thinking'; t.told = ''; t.words = words; t.queue = 0; t.done = false; const turn = t.turn = {}; drawTalk();
  let all = '', spoken = 0, n = 0;
  const live = () => talking === t && t.turn === turn;
  const speakUp = end => { // whole sentences, so it sounds natural and starts early
    for (;;) {
      const rest = all.slice(spoken), m = /^[\s\S]*?[.!?…。！？](?=\s|$|[^\s\d.])/.exec(rest);
      let piece = m && (end || m[0].length < rest.length) ? m[0] : end ? rest : null;
      if (piece != null && !end && piece.trim().length < 12 && n === 0 && rest.length < 60) piece = null;
      if (!piece) break;
      spoken += piece.length; const s = plain(piece).trim(); if (s) { t.queue++; t.state = 'speaking'; sayPart(`t${++n}`, s); }
      if (spoken >= all.length) break;
    }
  };
  const add = x => { if (!live()) return; all += x; t.told = all; speakUp(false); drawTalk(); };
  try {
    if (online && !unpaired && !status?.model?.none) {
      if (!canAnswer()) { t.state = 'loading'; drawTalk(); if (!await ready()) throw new Error(online ? 'unloaded' : 'nolink'); if (!live()) return; t.state = 'thinking'; drawTalk(); }
      const stop = new AbortController(); t.stop = () => stop.abort();
      await pcAnswers(t.chat.items, true, add, stop.signal);
    } else if (phone.hasKey?.()) { const a = geminiAsk(t.chat.items, true, add); t.stop = a.stop; await a.done; } else throw new Error('nokey');
    if (!live()) return; // you interrupted it
    if (!all.trim()) throw new Error('empty');
    speakUp(true); t.done = true; t.fails = 0; t.chat.items.push({ who: 'qwen', text: all.trim(), at: Date.now() });
    if (!t.queue) hear();
  } catch (e) {
    if (!live()) return;
    if (all.trim()) t.chat.items.push({ who: 'qwen', text: all.trim(), at: Date.now() }); else t.chat.items.pop();
    t.state = 'problem'; t.why = talkWhy[e.message] ?? geminiWhy[e.message]?.replace(/ The message waits for your PC\./, '') ?? why[e.message] ?? 'Something went wrong. Tap to try again.'; buzz('error'); drawTalk();
  }
}
async function pcAnswers(list, spoken, add, signal) {
  let r;
  try { r = await fetch('/api/talk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: list.map(({ who, text }) => ({ who, text })), spoken }), signal }); } catch (e) { if (signal.aborted) return; throw new Error('nolink'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'failed');
  const read = r.body.getReader(), d = new TextDecoder(); let rest = '';
  try { for (;;) { const { done, value } = await read.read(); if (done) break; rest += d.decode(value, { stream: true }); const l = rest.split('\n'); rest = l.pop(); for (const x of l) if (x.startsWith('data: ')) { const m = JSON.parse(x.slice(6)); if (m.add) add(m.add); if (m.error) throw new Error(m.error); } } } catch (e) { if (!signal.aborted) throw e; }
}
/** One tap in the middle: stop listening and answer, interrupt, or go on. */
function tapTalk() {
  const t = talking; if (!t) return; buzz('tap');
  if (t.state === 'listening') return phone.stopListening(true);
  if (t.state === 'speaking' || t.state === 'thinking') { const had = t.told; t.turn = null; t.stop?.(); hush(); if (t.chat.items.at(-1)?.who === 'you' && had.trim()) t.chat.items.push({ who: 'qwen', text: had.trim(), at: Date.now() }); return hear(); }
  t.muted = false; hear();
}
function drawTalk() {
  const t = talking; if (!t) return;
  const say = { starting: 'One moment', listening: 'Listening', loading: `Loading the model${status?.model?.seconds ? `, ${status.model.seconds} s` : ''}`, thinking: 'Thinking', speaking: 'Speaking. Tap to interrupt', problem: t.why, paused: 'Paused. Tap to go on' }[t.state];
  $('talkState').textContent = say; $('orb').className = t.state; $('orb').setAttribute('aria-label', { listening: 'Answer now', thinking: 'Interrupt', speaking: 'Interrupt' }[t.state] ?? 'Talk');
  $('talkYou').textContent = t.words; $('talkIt').textContent = plain(t.told ?? '');
  $('talkWho').textContent = online && !unpaired ? `${status?.model?.name ?? 'The model'} on ${thisPc()}` : 'Gemini';
}
/** What Android tells the page about listening and speaking. Gives true when it was for here. */
function fromPhone2(kind, data) {
  const t = talking;
  if (kind === 'gemini') { const a = asking2.get(data.id); if (a) data.add ? a.add(data.add) : data.error ? a.fail(data.error) : a.end(); return true; }
  if (kind === 'key') { if (sheet.open && sheetDraw === drawVoice) drawVoice(); drawSend(); return true; }
  if (kind === 'loud') { if (t) $('orb').style.setProperty('--loud', data); return true; }
  if (kind === 'hearing') { if (t?.state === 'listening') { t.words = data; $('talkYou').textContent = data; } return true; }
  if (kind === 'heardYou') { if (t?.state === 'listening') data.trim() ? reply(data.trim()) : quiet(); return true; }
  if (kind === 'notHeard') { if (t?.state === 'listening') { if (data === 'quiet') quiet(); else { t.state = 'problem'; t.why = data; drawTalk(); } } return true; }
  if (kind === 'said') {
    if (!t) { if (data === 'all' && speaking) { speaking = false; views.clear(); draw(); } return true; }
    if (/^t\d/.test(data) && t.turn) { t.queue--; if (t.queue <= 0 && t.done) hear(); }
    return true;
  }
  if (kind === 'voiceProblem') { toast({ limit: "You've reached Google's limit for now, so the phone's voice reads.", badkey: 'Google refused the Gemini key.' }[data] ?? "Gemini's voice didn't answer, so the phone's voice reads."); return true; }
  return false;
}
function quiet() { const t = talking; if (!t) return; if (++t.fails < 3) return hear(); t.fails = 0; t.state = 'paused'; drawTalk(); } // nobody says anything: don't listen forever
