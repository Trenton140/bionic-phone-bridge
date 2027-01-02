'use strict';
// Reading aloud, and talking with the model hands-free. Loaded before app.js, so nothing here runs by itself.

// ---- the voice that reads aloud: the phone's own, one that runs on the PC ("pc:Everly"), or one of Gemini's ----
let talking = null; // the conversation on screen: { chat, state, text, stop, muted }
const canGemini = () => !!status?.voice?.key || !!phone?.hasKey?.();
const voiceSet = () => { const v = { voice: '', read: false, ...own.get('voice', {}) }; return v.picked || v.voice ? v : { ...v, voice: canGemini() ? 'Aoede' : '' }; }; // voice '': the phone's own. Until you pick one, the most natural one there is
const setVoice = v => own.set('voice', { read: false, ...own.get('voice', {}), ...v });
let voiceRests = 0; // until when the chosen voice can't be used
const pcVoice = v => v.startsWith('pc:'), pcVoices = () => online && !unpaired ? status?.voice?.local : null; // null: an older bridge, or no PC
/** Where the chosen voice can come from now: the computer, or for Gemini also the phone's own key. Without either, the phone's own voice reads. */
const voiceFrom = () => !voiceSet().voice || Date.now() < voiceRests ? '' : pcVoice(voiceSet().voice) ? pcVoices()?.state === 'ready' ? 'pc' : '' : online && status?.voice?.key ? 'pc' : phone?.hasKey?.() ? 'phone' : '';
// The phone says "said" for a part that was read and for words you dictated. These are the parts.
const readIds = new Set(), wasRead = id => readIds.delete(id);
let nextParts = [], lateParts = [], lateTimer = 0, sentAt = 0; // nextParts: the rest of a long text. lateParts: sent a moment later
function sayPart(id, t) {
  const from = voiceFrom(); if (!phone?.say) return phone?.speak?.(t);
  readIds.add(id);
  // The PC reads what arrives first, and two requests at the same moment can overtake each other.
  const early = from === 'pc' && pcVoice(voiceSet().voice) ? sentAt + 80 - performance.now() : 0;
  if (early > 0 || lateParts.length) { lateParts.push([id, t]); lateTimer ||= setTimeout(() => { lateTimer = 0; const l = lateParts; lateParts = []; l.forEach(p => sayPart(...p)); }, Math.max(1, early)); return; }
  sentAt = performance.now(); phone.say(id, t, from ? voiceSet().voice : '', from);
}
/** Long texts go in parts that end with a sentence. The last one is called "all". */
function sayAll(t) {
  t = t.slice(0, 12000); if (!phone?.say) return sayPart('all', t);
  const most = pcVoice(voiceSet().voice) ? 700 : 3800, parts = [];
  while (t.length > most) { const at = [/^[\s\S]*[.!?…:\n]\s/, /^[\s\S]*\s/].map(r => r.exec(t.slice(0, most))?.[0].length ?? 0).find(n => n > most / 4) ?? most; parts.push(t.slice(0, at)); t = t.slice(at); }
  parts.push(t); nextParts = parts.filter((p, i) => p.trim() || i === parts.length - 1).map((p, i, all) => [i === all.length - 1 ? 'all' : 'part' + i, p]);
  sayPart(...nextParts.shift());
}
function hush() { nextParts = []; lateParts = []; clearTimeout(lateTimer); lateTimer = 0; readIds.clear(); phone?.hush ? phone.hush() : phone?.stopSpeaking?.(); }
/** Reads a new answer by itself, when you turned that on. */
function readNew(c) {
  if (!voiceSet().read || talking || !open || open !== c || document.hidden) return;
  const last = items.findLast(m => m.who === 'qwen' || m.who === 'you');
  if (last?.who !== 'qwen' || readNew.last === c.id + last.key + last.text.length) return;
  readNew.last = c.id + last.key + last.text.length; speaking = true; sayAll(plain(last.text)); views.clear(); draw();
}
const voiceSheet = () => openSheet(drawVoice);
function drawVoice() {
  const now = voiceSet(), can = canGemini(), mine = pcVoices(), g = el('div'); g.setAttribute('role', 'radiogroup'); g.setAttribute('aria-label', 'Voice');
  const row = (v, name, about, ok = true) => {
    const b = el('button', 'do choice tap'), s = el('span'); s.append(el('b', '', name), el('small', '', about)); b.append(s);
    if (now.voice === v) { const t = icon('check'); t.classList.add('tick'); b.append(t); }
    b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(now.voice === v)); b.disabled = !ok; b.classList.toggle('off', !ok);
    b.onclick = () => { setVoice({ voice: v, picked: true }); voiceRests = 0; buzz('tap'); drawVoice(); hush(); sayPart('try', "Hey! So, this is how I sound. What do you think?"); };
    return b;
  };
  const head = t => el('h3', 'group', t);
  g.append(row('', "This phone's voice", 'Works everywhere and stays on your phone'));
  if (mine) {
    g.append(head(`On ${thisPc()}`));
    if (mine.state === 'ready') { g.append(...mine.voices.map(n => row('pc:' + n, n, voiceAbout[n] ?? ''))); if (mine.more) g.append(...moreVoices(mine, now, row, head)); }
    else {
      const b = el('button', 'do choice tap'), s = el('span'), busy = mine.state === 'getting';
      s.append(el('b', '', busy ? `Downloading, ${mine.percent}%` : 'Get natural voices'), el('small', '', mine.problem ? { full: 'There is not enough room on your PC.' }[mine.problem] ?? "The download didn't work. Check your PC's internet, then tap to try again." : `English. Free, and nothing goes to Google. ${mine.mb} MB on your PC`)); b.append(s);
      b.disabled = busy; b.onclick = getVoices; g.append(b); if (busy) watchVoices();
    }
  } else if (pcVoice(now.voice)) g.append(head('On your PC'), row(now.voice, now.voice.slice(3), "Your PC can't be reached, so this phone's voice reads", false));
  g.append(head('Gemini'), ...[['Aoede', 'Light and easy'], ['Kore', 'Clear and warm'], ['Puck', 'Lively'], ['Charon', 'Calm and low']].map(([v, about]) => row(v, v, about, can)));
  const read = el('button', 'do tap' + (now.read ? ' on' : '')); read.setAttribute('role', 'switch'); read.setAttribute('aria-checked', String(now.read));
  read.append(el('span', '', 'Read new answers aloud by itself'), el('i', 'switch')); read.onclick = () => { setVoice({ read: !now.read }); buzz('tap'); drawVoice(); };
  // Smart Turn: an app from before it, and phones it can't work on, don't have the switch
  let smart = null; try { smart = JSON.parse(phone?.turnInfo?.() ?? 'null'); } catch { /* without it */ }
  const patient = smart && smart.state !== 'no' ? el('button', 'do tap' + (smart.state === 'ready' && now.turn !== false ? ' on' : '')) : null;
  if (patient && smart.state !== 'ready') { // one tap gets it, another one stops that
    const busy = smart.state === 'getting', broken = smart.state === 'broken';
    patient.append(el('span', '', busy ? `Getting it, ${smart.percent}%. Tap to stop` : broken ? 'Get it again' : `Wait while I'm thinking: get it (${smart.mb} MB)`), icon(busy ? 'x' : 'down'));
    patient.onclick = () => { buzz('tap'); if (busy) phone.dropTurn(); else { if (broken) phone.dropTurn(); setVoice({ turn: true }); phone.getTurn(); } };
  } else if (patient) {
    patient.setAttribute('role', 'switch'); patient.setAttribute('aria-checked', String(now.turn !== false));
    patient.append(el('span', '', "Wait while I'm thinking"), el('i', 'switch')); patient.onclick = () => { setVoice({ turn: now.turn === false }); phone.smartTurn(now.turn === false); buzz('tap'); drawVoice(); };
  }
  fillSheet('Voice', g, el('div', 'split'), read, ...(patient ? [patient, el('p', 'about', smart.problem === 'full' ? 'There is no room for it on this phone.' : smart.problem ? "The download didn't finish. Check your connection and try again." : smart.state === 'broken' ? "It didn't work on this phone, so only the length of a silence counts." : "In a conversation, your phone then hears from your voice if you're done or only pausing, and cuts you off less. The sound stays on your phone.")] : []), el('p', 'about', (mine?.state === 'ready' ? "The voices on your PC speak English. This phone's voice reads other languages. " : '') + (can ? 'With a Gemini voice, the text that is read aloud goes to Google.' : 'The Gemini voices need your own Gemini key, on your PC or on this phone.')),
    ...(mine?.state === 'ready' ? [action('x', `Remove the voices from ${thisPc()}`, dropVoices)] : []),
    ...(smart?.state === 'ready' ? [action('x', "Remove 'Wait while I'm thinking' from this phone", () => phone.dropTurn())] : []),
    ...(phone?.askKey ? [action('shield', phone.hasKey() ? "Change or remove this phone's Gemini key" : 'Add a Gemini key on this phone', () => phone.askKey())] : []));
}
const voiceAbout = { Everly: 'Soft and relaxed', Harper: 'Modern and friendly', Marlowe: 'Bubbly and warm', Easton: 'Crisp and lively', Trevor: 'Resonant, with energy', Miles: 'Deep and decisive', Maeve: 'British, bright and quick', Hugh: 'British, soft and close' };
async function getVoices() {
  buzz('tap'); const r = await post('/api/model', { action: 'get-voice' }, setting); if (r.error) { toast(problem(r)); return; }
  if (status?.voice) status.voice.local = r.local;
  const first = r.local?.voices?.[0];
  if (first) setVoice({ voice: 'pc:' + first, picked: true }); // you asked for it, so it reads from now on
  if (sheet.open && sheetDraw === drawVoice) drawVoice();
}
/** More voices for the PC. */
let allVoices = false;
const ownVoices = async (action, name) => { buzz('tap'); const r = await post('/api/model', { action, name }, setting); if (r.error) { toast(problem(r)); return false; } if (status?.voice) status.voice.local = r.local; if (sheet.open && sheetDraw === drawVoice) drawVoice(); return true; };
function moreVoices(mine, now, row, head) {
  const out = [], m = mine.more, trouble = p => p === 'full' ? 'There is not enough room on your PC.' : "That didn't work. Tap to try again.";
  const press = (name, about, run, busy = false) => { const b = el('button', 'do choice tap'), s = el('span'); s.append(el('b', '', name), el('small', '', about)); b.append(s); b.disabled = busy; b.onclick = run; return b; };
  const picked = Object.values(m.kinds).some(k => k.includes(now.voice.slice(3)));
  if (m.state === 'ready' && (allVoices || picked)) for (const [k, t] of [['us', 'More American voices'], ['uk', 'More British voices'], ['fun', 'Characters, for fun']]) out.push(head(t), ...m.kinds[k].map(n => row('pc:' + n, n, '')));
  else if (m.state === 'ready') out.push(press(`Show ${m.count} more voices`, 'American, British, and a few characters', () => { allVoices = true; buzz('tap'); drawVoice(); }));
  else out.push(press(m.state === 'getting' ? `Downloading, ${m.percent}%` : `Get ${m.count} more voices`, m.problem ? trouble(m.problem) : `American, British, and a few characters. ${m.mb} MB on your PC`, () => ownVoices('get-voice', 'more'), m.state === 'getting'));
  if (m.state === 'getting') watchVoices();
  return out;
}
let watching = 0;
function watchVoices() { clearTimeout(watching); watching = setTimeout(async () => { if (!sheet.open || sheetDraw !== drawVoice) return; await tick(); if (sheet.open && sheetDraw === drawVoice) { drawVoice(); if (pcVoices()?.state === 'ready' && pcVoices().more?.state !== 'getting') buzz('done'); } }, 700); }
async function dropVoices() {
  hush(); const r = await post('/api/model', { action: 'drop-voice' }, setting); if (r.error) { toast(problem(r)); return; }
  if (status?.voice) status.voice.local = r.local; if (pcVoice(voiceSet().voice)) setVoice({ voice: '', picked: true }); toast('The voices were removed from your PC');
}

// ---- conversation ----
// The microphone stays open, so you can just talk, also while it is speaking. Answers come straight from the model on the PC, which can search the web; without the PC, from Gemini when you added a key.
/** The screens under a conversation can't be reached, so nothing there can open the keyboard. */
const under = on => { for (const i of ['list', 'chat', 'speed']) $(i).inert = on; };
let bgStatus = ''; // what the notification was last told, so it is only updated when it changes
function startTalk() {
  if (talking) return;
  bgStatus = '';
  if (!phone?.listen) return toast('Conversations need the newest Bionic Phone app');
  if (sheet.open) return closeThen(startTalk);
  hush(); speaking = false; onPhone();
  const there = open?.project === 'phone' ? phoneChat(open.id) : null, from = heldFor(there) ? null : there; // a chat that waits for another computer stays as it is
  const chat = from ?? { id: 'p-' + newKey(), title: '', items: open && open.project !== 'new' ? items.filter(m => m.who === 'you' || m.who === 'qwen').slice(-12).map(m => ({ who: m.who, text: m.text.slice(0, 4000), at: m.at, before: true })) : [], updated: Date.now(), waits: false };
  talking = { chat, saved: !!from, state: 'starting', words: '', told: '', fails: 0, parts: [], at: -1, queue: 0, sources: [], single: !phone.converse };
  history.pushState({ ...history.state, over: undefined, talk: true }, ''); $('talkbox').hidden = false; under(true); roots(); phone.awake?.(true); drawTalk(); glow.start(); hear();
  if (online && canAnswer()) post('/api/talk', { action: 'warm', voice: voiceSet().voice }, { quiet: true });
}
function endTalk() {
  const t = talking; if (!t) return;
  if (t.turn) cutOff(t);
  talking = null; bgStatus = ''; clearTimeout(t.idle); hush(); phone.converse?.(false); phone.stopListening(); phone.awake?.(false); phone.talkEnded?.(); $('talkbox').hidden = true; under(false);
  const said = t.chat.items.filter(m => !m.before);
  if (!said.length || t.saved && !t.changed) return;
  if (!t.saved) { t.chat.title ||= said[0].text.slice(0, 60); phoneChats.unshift(t.chat); }
  t.chat.items = t.chat.items.map(({ before, ...m }) => m); t.chat.updated = Date.now(); t.chat.waits = false; keepPhone();
  const now = { id: t.chat.id, project: 'phone', title: t.chat.title };
  if (open?.id === now.id) loadPhoneChat(open); else setTimeout(() => { if (open) { history.replaceState({ chat: now }, ''); show(now); } else go(now); }, 60);
}
/** Ends it the way the X does, also when the list of voices is open on top. */
function hangUp(t) {
  const back = () => history.state?.talk ? history.back() : endTalk();
  if (sheet.open) closeThen(back); else back();
  setTimeout(() => { if (talking === t) endTalk(); }, 1500);
}
function hear() {
  const t = talking; if (!t || t.muted) return;
  t.state = 'listening'; t.words = ''; t.turn = null; drawTalk(); earsOpen(t);
}
/** Opens the microphone for the whole conversation. Phones that can't do that listen sentence by sentence. */
function earsOpen(t) {
  const wait = () => { clearTimeout(t.idle); t.idle = setTimeout(() => { if (talking === t && t.state === 'listening') takeBreak(t); }, 120000); }; // nobody is there anymore
  if (t.micOff) return wait();
  phone.smartTurn?.(voiceSet().turn !== false);
  if (!t.single && phone.converse(true)) return wait();
  t.single = true; if (t.state === 'listening') phone.listen();
}
function takeBreak(t) { t.muted = true; t.state = 'paused'; clearTimeout(t.idle); phone.converse?.(false); phone.stopListening(); drawTalk(); }
/** Your microphone off or on. Off means closed: nothing you say is heard, and the answer just goes on. */
const deaf = t => t.micOff && !(t.keepYou > Date.now());
function muteTalk() {
  const t = talking; if (!t || t.state === 'paused') return;
  buzz('tap'); t.micOff = !t.micOff;
  // Muting closes the microphone, not the chat: what you said before it still goes to the model. It can arrive a moment later, so until keepYou it is let through.
  const words = t.state === 'listening' && t.words.trim(); t.keepYou = 0;
  if (t.micOff) {
    glow.you = 0; $('orb').style.setProperty('--loud', 0);
    if (t.single && words) { t.keepYou = Date.now() + 5000; phone.stopListening(true); } // finish the sentence instead of cancelling it
    else if (!t.single && phone.stopConverse && t.state !== 'speaking') { t.keepYou = Date.now() + 5000; phone.stopConverse(true); }
    else { phone.converse?.(false); phone.stopListening(); if (words) reply(words); } // an older app can't finish it: these are the words on screen
  }
  earsOpen(t); drawTalk(); if (t.micOff && t.state === 'speaking') goesOn(t);
}
/** Muting never stops the answer. Version 4.3 of the app and older could stay silent when it had just heard something: then the rest is read again, from the sentence it was in. */
function goesOn(t) {
  const turn = t.turn, at = t.at, heard = t.partAt ? (performance.now() - t.partAt) / 1000 * 13 : 0; glow.zeros = 0;
  setTimeout(() => {
    if (talking !== t || t.turn !== turn || t.at !== at || at < 0 || !t.micOff || glow.zeros < 5 || performance.now() - glow.heard < 900) return; // it is on hold, not just between two sentences
    const l = t.parts.slice(at), done = /^[\s\S]*[.!?…。！？]\s/.exec(l[0].slice(0, heard))?.[0].length ?? 0; hush(); t.queue = l.length; t.partAt = 0;
    l.forEach((p, i) => sayPart(`t${at + i + 1}`, i ? p : p.slice(done)));
  }, 1100);
}
/** Ends the answer that is going on. Only what you really heard of it stays in the conversation. */
function cutOff(t) {
  t.turn = null; t.stop?.(); t.doing = '';
  const heard = t.parts.slice(0, t.at + 1).join(' ').trim();
  if (heard && t.chat.items.at(-1)?.who === 'you') t.chat.items.push({ who: 'qwen', text: heard + (t.done && t.at >= t.parts.length - 1 ? '' : ' …'), at: Date.now() });
  t.parts = []; t.at = -1; t.queue = 0;
}
const talkWhy = { empty: 'The model gave no answer. Tap to try again.', unloaded: "The model couldn't be loaded.", nolink: "Your PC can't be reached.", oldpc: 'The program on your PC is too old for conversations. Update Bionic Phone Bridge there.', nokey: "Your PC can't be reached. With a Gemini key on this phone, you can talk without it." };
async function reply(words) {
  const t = talking; if (!t) return;
  const wentOn = t.turn && !t.told && t.state !== 'speaking' && t.began >= t.asked && t.began - t.asked < 2000; // you only took a breath: nothing of an answer was there yet. Anything else is a new message
  if (t.turn) { cutOff(t); hush(); }
  clearTimeout(t.idle); t.asked = performance.now();
  const last = t.chat.items.at(-1), priorText = wentOn && last?.who === 'you' && !last.before ? last.text : null;
  if (priorText !== null) { last.text += ' ' + words; words = last.text; } else t.chat.items.push({ who: 'you', text: words, at: Date.now() }); // you went on with what you were saying
  t.changed = true; t.state = 'thinking'; t.told = ''; t.words = words; t.queue = 0; t.parts = []; t.at = -1; t.sources = []; t.doing = ''; t.done = false; const turn = t.turn = {}; drawTalk();
  let all = '', spoken = 0;
  const live = () => talking === t && t.turn === turn;
  // The first sentence is spoken at once. After that as much as there is, in one go: a voice sounds more natural when it can see where the text is going.
  const pump = t.pump = end => {
    if (!live()) return;
    const left = all.slice(spoken); let piece = '';
    if (end) piece = left;
    else if (!t.parts.length) { const m = /^[\s\S]*?[.!?…。！？]+["”')]*(?=\s)/.exec(left); if (m && m[0].trim().length >= 12) piece = m[0]; else if (m) piece = /^[\s\S]*?[.!?…。！？]+\s+[\s\S]*?[.!?…。！？]+["”')]*(?=\s)/.exec(left)?.[0] ?? ''; }
    else if (t.queue <= 1) { const m = /^[\s\S]*[.!?…。！？]["”')]*(?=\s)/.exec(left); if (m && (m[0].length > 100 || !t.queue)) piece = m[0]; }
    if (!piece) return;
    spoken += piece.length; const s = plain(piece).trim(); if (!s) return;
    t.queue++; t.parts.push(s); if (t.state !== 'speaking') { t.state = 'speaking'; drawTalk(); } sayPart(`t${t.parts.length}`, s);
  };
  const add = x => {
    if (!live()) return;
    if (typeof x === 'object') {
      if (x.doing) { pump(true); t.doing = { web_search: `Searching the web${x.about ? ` for “${x.about}”` : ''}`, read_page: 'Reading a page', weather: 'Checking the weather' }[x.doing] ?? ''; }
      if (x.sources) for (const l of x.sources) if (!t.sources.some(o => o.url === l.url)) t.sources.push(l);
      if (x.timer) phone.timer ? phone.timer(x.timer.seconds, x.timer.label) : toast('Timers need the newest Bionic Phone app');
    } else { all += x; t.told = all; if (x.trim()) t.doing = ''; pump(false); }
    drawTalk();
  };
  try {
    if (online && !unpaired && !status?.model?.none) {
      if (!canAnswer()) { t.state = 'loading'; drawTalk(); if (!await ready()) throw new Error(online ? 'unloaded' : 'nolink'); if (!live()) return; t.state = 'thinking'; drawTalk(); }
      const stop = new AbortController(); t.stop = () => stop.abort();
      await pcAnswers(t.chat.items, true, add, stop.signal);
    } else if (phone.hasKey?.()) { const a = geminiAsk(t.chat.items, true, add); t.stop = a.stop; await a.done; } else throw new Error('nokey');
    if (!live()) return; // you interrupted it
    if (!all.trim()) throw new Error('empty');
    t.doing = ''; pump(true); t.done = true; t.fails = 0; turn.text = all.replace(/[ \t]+/g, ' ').trim();
    if (!t.queue) finished(t); else drawTalk();
  } catch (e) {
    if (!live()) return;
    if (all.trim()) t.chat.items.push({ who: 'qwen', text: all.trim(), at: Date.now() });
    else if (priorText !== null) last.text = priorText;
    else t.chat.items.pop();
    t.turn = null; t.state = 'problem'; t.why = talkWhy[e.message] ?? geminiWhy[e.message]?.replace(/ The message waits for your PC\./, '') ?? why[e.message] ?? 'Something went wrong. Tap to try again.'; buzz('error'); drawTalk();
  }
}
/** All of it was spoken: your turn. */
function finished(t) { t.chat.items.push({ who: 'qwen', text: t.turn.text, at: Date.now(), ...(t.sources.length ? { sources: t.sources } : {}) }); t.parts = []; t.at = -1; hear(); }
async function pcAnswers(list, spoken, add, signal) {
  // Thinking can take long, so silence alone means nothing. When it is quiet, the PC is asked whether it is still there. Without that, a lost connection would leave you waiting forever.
  const cut = new AbortController(), quit = () => cut.abort(); let watch = 0, fails = 0, gone = false;
  const look = () => { clearTimeout(watch); watch = setTimeout(async () => { try { await get('/api/ping', { quiet: true, most: 8000 }); fails = 0; } catch { if (++fails > 1) { gone = true; return quit(); } } if (!cut.signal.aborted) look(); }, fails ? 1500 : 8000); };
  signal.addEventListener('abort', quit); look();
  try { await pcSays(list, spoken, x => { fails = 0; look(); add(x); }, cut.signal); if (gone) throw new Error('nolink'); }
  finally { clearTimeout(watch); quit(); signal.removeEventListener('abort', quit); }
}
async function pcSays(list, spoken, add, signal) {
  let r;
  const h = typeof proxyHeaders === 'function' ? proxyHeaders({ 'content-type': 'application/json' }) : { 'content-type': 'application/json' };
  try { r = await fetch('/api/talk', { method: 'POST', headers: h, body: JSON.stringify({ items: list.slice(-300).map(({ who, text }) => ({ who, text })), spoken }), signal }); } catch (e) { if (signal.aborted) return; throw new Error('nolink'); }
  if (r.status === 404 || r.status === 405) throw new Error('oldpc');
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'failed');
  const read = r.body.getReader(), d = new TextDecoder(); let rest = '';
  const handle = x => { if (!x.startsWith('data: ')) return; const m = JSON.parse(x.slice(6)); if (m.error) throw new Error(m.error); if (m.add) add(m.add); else if (spoken && (m.doing || m.sources || m.timer)) add(m); };
  try {
    for (;;) {
      const { done, value } = await read.read();
      if (done) { rest += d.decode(); if (rest.trim()) handle(rest); break; }
      rest += d.decode(value, { stream: true });
      const l = rest.split('\n'); rest = l.pop();
      for (const x of l) handle(x);
    }
  } catch (e) { if (!signal.aborted) throw e; }
}
/** One tap in the middle: pause, interrupt, or go on. */
function tapTalk() {
  const t = talking; if (!t) return; buzz('tap');
  if (t.state === 'listening' && t.micOff) return muteTalk();
  if (t.state === 'listening') return t.single ? phone.stopListening(true) : takeBreak(t);
  if (t.turn) { cutOff(t); hush(); return hear(); }
  if (t.state === 'paused') t.micOff = false; // "go on" means you want to talk
  t.muted = false; hear();
}
function drawTalk() {
  const t = talking; if (!t) return;
  const say = t.doing && t.state !== 'listening' ? t.doing : { starting: 'One moment', listening: t.micOff ? 'Your microphone is off' : t.single ? 'Listening' : t.words ? 'Listening' : 'Listening. Just talk', loading: `Loading the model${status?.model?.seconds ? `, ${status.model.seconds} s` : ''}`, thinking: 'Thinking', speaking: t.single || t.micOff ? 'Speaking. Tap to interrupt' : 'Speaking. Talk or tap to interrupt', problem: t.why, paused: 'Paused. Tap to go on' }[t.state];
  if ($('talkState').textContent !== say) $('talkState').textContent = say;
  const reported = say + '|' + !!t.micOff + '|' + (t.state !== 'paused'); if (reported !== bgStatus) { bgStatus = reported; phone.talkStatus?.(say.replace(/\. (Talk|Tap|Just) .*$|\. Just talk$/, ''), !!t.micOff, t.state !== 'paused'); } // a tap on the notification opens the app
  $('orb').className = t.state + (glow.gl ? ' drawn' : ''); $('orb').setAttribute('aria-label', { listening: t.micOff ? 'Turn your microphone on' : t.single ? 'Answer now' : 'Pause', thinking: 'Interrupt', speaking: 'Interrupt' }[t.state] ?? 'Talk');
  const m = $('talkMute'), k = String(!!t.micOff); m.style.visibility = t.state === 'paused' ? 'hidden' : '';
  if (m.dataset.off !== k) { m.dataset.off = k; m.classList.toggle('off', !!t.micOff); m.children[0].replaceChildren(icon(t.micOff ? 'micOff' : 'mic')); m.children[1].textContent = t.micOff ? 'Unmute' : 'Mute'; }
  $('talkYou').textContent = t.words; $('talkIt').textContent = plain(t.told ?? '').replace(/[ \t]+/g, ' ');
  if (t.sources.length) { const p = el('p', 'sources'); for (const l of t.sources.slice(0, 3)) { if (!/^https?:\/\//i.test(l.url ?? '')) continue; const a = el('a', '', hostOf(l.url)); a.href = l.url; a.title = l.title; a.target = '_blank'; a.rel = 'noopener noreferrer'; p.append(a); } if (p.childNodes.length) $('talkIt').append(p); }
  $('talkWho').textContent = online && !unpaired ? `${status?.model?.name ?? 'The model'} on ${thisPc()}` : 'Gemini';
}
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const nod = /^\W*(uh[ -]?huh|m+h?m+|hm+|yeah|yep|ok(ay)?|right|cool|nice|wow|oh)\W*$/i;
/** What Android tells the page about listening and speaking. Gives true when it was for here. */
function fromPhone2(kind, data) {
  const t = talking;
  if (kind === 'chat') { chatDecided(data); return true; }
  if (kind === 'bgMute') { if (t) muteTalk(); return true; } // the notification's button: exactly as if the one on screen had been tapped
  if (kind === 'bgEnd') { if (t) hangUp(t); else phone.talkEnded?.(); return true; }
  if (kind === 'gemini') { const a = asking2.get(data.id); if (a) data.add ? a.add(data.add) : data.error ? a.fail(data.error) : a.end(); return true; }
  if (kind === 'turn') { if (sheet.open && sheetDraw === drawVoice) drawVoice(); return true; }
  if (kind === 'key') { if (sheet.open && sheetDraw === drawVoice) drawVoice(); drawSend(); return true; }
  if (kind === 'loud') { if (t && !t.micOff) { $('orb').style.setProperty('--loud', data); glow.you = Number(data); } return true; }
  if (kind === 'voice') { glow.it = Number(data); if (glow.it) { glow.heard = performance.now(); glow.zeros = 0; } else glow.zeros++; glow.told = performance.now(); return true; }
  if (kind === 'speech') { if (t && data) { clearTimeout(t.idle); t.began = performance.now(); } else if (t?.state === 'listening') earsOpen(t); return true; }
  if (kind === 'hearing') { if (t && !t.muted && !deaf(t) && (t.state === 'listening' || t.state === 'problem')) { t.state = 'listening'; t.words = data; drawTalk(); } return true; }
  if (kind === 'interrupted') { if (t?.turn) { cutOff(t); hear(); } return true; }
  if (kind === 'heardYou') {
    if (!t || t.muted || deaf(t)) return true; // said while muted
    t.keepYou = 0; const said = data.trim(); if (!said && t.micOff && t.state === 'listening') { t.words = ''; drawTalk(); }
    if (t.state === 'listening' || t.state === 'problem') said ? reply(said) : quiet();
    else if (t.turn && said && !nod.test(said)) reply(said); // you added something before it began to speak
    return true;
  }
  if (kind === 'sound') { heardSound(t, data); return true; }
  if (kind === 'notHeard') { if (t && !t.muted && !t.micOff) { if (data === 'quiet') { if (t.state === 'listening') quiet(); } else if (!t.turn) { t.state = 'problem'; t.why = data; drawTalk(); } } return true; }
  if (kind === 'back') { if (t && !t.muted && !t.single) { if (t.state === 'listening') hear(); else earsOpen(t); } return true; }
  if (kind === 'saying') { if (nextParts.length && /^part/.test(data)) sayPart(...nextParts.shift()); // the next one is made while this one is heard
    if (t?.turn && /^t\d/.test(data)) { t.at = Number(data.slice(1)) - 1; t.partAt = performance.now(); if (t.micOff) goesOn(t); } return true; }
  if (kind === 'said') {
    if (!t) { if (data === 'all' && speaking) { speaking = false; views.clear(); draw(); } return true; }
    if (/^t\d/.test(data) && t.turn) { t.queue--; if (t.done) { if (t.queue <= 0) finished(t); } else { t.pump(false); if (t.queue <= 0) { t.state = 'thinking'; drawTalk(); } } }
    return true;
  }
  if (kind === 'voiceProblem' && data === 'lang') return true; // not English: the phone's voice reads this part
  if (kind === 'voiceProblem' && pcVoice(voiceSet().voice)) { voiceRests = Date.now() + 20e3; toast("The voice on your PC didn't answer, so the phone's voice reads."); return true; }
  if (kind === 'voiceProblem') { voiceRests = Date.now() + ({ limit: 30e3, google: 60e3 }[data] ?? 10 * 60e3); toast({ limit: "You've reached Google's limit for now, so the phone's voice reads.", badkey: 'Google refused the Gemini key.' }[data] ?? "Gemini's voice didn't answer, so the phone's voice reads."); return true; }
  return false;
}
/** This phone's own recognition can't work from the open microphone. The PC's voice typing can, or else the phone listens sentence by sentence. */
async function heardSound(t, audio) {
  if (!t || t.muted || deaf(t)) return;
  if (online && status?.voice?.key) { const r = await post('/api/voice', { audio, type: 'audio/wav' }, { quiet: true, most: 20000 }); if (talking !== t) return; if (r?.text?.trim()) return fromPhone2('heardYou', r.text); if (r?.text === '') return; }
  if (talking !== t) return;
  if (t.micOff) { if (t.state === 'listening' && t.words.trim() && !t.muted) reply(t.words.trim()); return; } // muted meanwhile: the words on screen will do
  t.single = true; phone.converse?.(false); if (!t.turn) hear();
}
function quiet() { const t = talking; if (!t) return; if (!t.single) return; if (++t.fails < 3) return hear(); t.fails = 0; t.state = 'paused'; drawTalk(); } // nobody says anything: don't listen forever

// ---- the moving picture of a conversation ----
// You are a band of light: your voice starts in the middle and travels outwards. The model is a ball of liquid light that its own voice pushes from inside. One turns into the other.
const glow = {
  you: 0, it: 0, told: 0, heard: 0, zeros: 0, // heard: when it last made a sound, zeros: how often it was silent since
  on: false, gl: null,
  start() {
    if (this.on) return;
    if (this.gl === null) try { this.gl = this.make($('glow')); } catch { this.gl = false; } // without it, the plain circle stays
    $('orb').classList.toggle('drawn', !!this.gl); if (!this.gl) return;
    this.on = true; const calm = matchMedia('(prefers-reduced-motion: reduce)'), dark = matchMedia('(prefers-color-scheme: dark)'), g = this.gl, past = new Float32Array(24), its = new Float32Array(24), now = { ball: 0, busy: 0, dim: 1, you: 0, it: 0 };
    let last = 0, step = 0, t = Math.random() * 50, turn = 0;
    const frame = ms => {
      const c = talking; if (!c) { this.on = false; this.you = this.it = 0; return; }
      requestAnimationFrame(frame); if (document.hidden) return;
      const dt = Math.min(.05, (ms - last) / 1000 || 0); if (c.state === 'paused' && ms - last < 60) return; last = ms;
      const to = (k, v, up, down = up) => { now[k] += (v - now[k]) * (1 - Math.exp(-dt / (v > now[k] ? up : down))); };
      const talks = c.state === 'speaking', busy = ['thinking', 'loading', 'starting'].includes(c.state) || !!c.doing && !talks;
      const own = ms - this.told < 400 ? this.it : talks && !phone.converse ? .45 + .3 * Math.sin(ms / 130) * Math.sin(ms / 47) : 0; // older apps don't tell how loud it is
      to('ball', talks || busy ? 1 : 0, .22, .3); to('busy', busy ? 1 : 0, .3); to('dim', c.state === 'paused' ? .3 : c.state === 'problem' ? .4 : 1, .3);
      to('you', talks || busy || c.state !== 'listening' ? 0 : this.you, .05, .2); to('it', talks ? own : 0, .05, .16);
      for (step += dt; step > .022; step -= .022) { past.copyWithin(1, 0); past[0] = past[0] * .55 + now.you * .45; its.copyWithin(1, 0); its[0] = its[0] * .5 + now.it * .5; }
      const slow = calm.matches ? .25 : 1; t += dt * slow * (1 + now.you * .8 + now.it * .8); turn += dt * slow * (.35 + now.busy * 2.2 + now.it * 1.3);
      g.draw(t, turn, now, past, its, dark.matches, calm.matches ? .4 : 1);
    };
    requestAnimationFrame(frame);
  },
  make(canvas) {
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' }); if (!gl) return false;
    const part = (type, code) => { const s = gl.createShader(type); gl.shaderSource(s, code); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, part(gl.VERTEX_SHADER, 'attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }'));
    gl.attachShader(p, part(gl.FRAGMENT_SHADER, `precision highp float;
uniform vec2 size; uniform float t, turn, ball, busy, dim, you, it, dark, calm; uniform float past[24]; uniform float its[24];
float at(float x, float which) { x = clamp(x, 0., 22.); float r = 0.; for (int i = 0; i < 23; i++) { float f = float(i); float w = max(0., 1. - abs(x - f)); w = w * w * (3. - 2. * w); r += w * (which < .5 ? past[i] : its[i]); } return r; }
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float clouds(vec2 p) { return noise(p) * .55 + noise(p * 2.03 + 7.1) * .3 + noise(p * 4.1 + 3.7) * .15; }
vec3 mine(float k) { return mix(mix(vec3(.05, .78, .62), vec3(.10, .55, .98), smoothstep(0., .55, k)), vec3(.42, .92, .55), smoothstep(.55, 1., k)); }
vec3 its3(float k) { return mix(mix(vec3(.43, .33, .98), vec3(.98, .33, .56), smoothstep(.15, .6, k)), vec3(1., .70, .30), smoothstep(.6, .95, k)); }
void main() {
  float s = min(size.x, size.y * 1.25); vec2 p = (gl_FragCoord.xy * 2. - size) / s; float wide = size.x / s, high = size.y / s;
  vec3 col = vec3(0.); float a = 0.;
  float band = 1. - ball;
  if (band > .01) { // you
    float x = p.x / wide, taper = pow(max(0., 1. - x * x), 1.6), v = at(abs(p.x) * 13., 0.);
    for (int i = 0; i < 6; i++) {
      float f = float(i), k = f / 5.;
      float y = sin(p.x * (2.1 + k * 1.7) + t * (1.1 + k * .9) + f * 1.3) * .55 + sin(p.x * (4.3 - k * 1.1) - t * (1.7 - k * .5) + f * 2.1) * .3;
      y *= taper * (.07 + v * (.34 + .16 * k) * calm) * mix(1., .25, ball);
      float d = abs(p.y - y), thin = .0055 + .006 * v, line = thin / (d + thin * .55), soft = exp(-d * d / (.004 + .03 * v)) * (.10 + .22 * v);
      float w = (min(line, 1.5) * .62 * smoothstep(.34, 0., d) + soft) * taper * band * mix(1., .55, k);
      col += mine(fract(k * .8 + x * .22 + .1 + t * .03)) * w; a += w;
    }
  }
  if (ball > .01) { // the model
    float r = length(p), an = atan(p.y, p.x); vec2 dir = r > 0. ? p / r : vec2(1., 0.);
    float bump = noise(dir * 1.2 + vec2(turn * .7, -turn * .5)) - .5, fine = noise(dir * 2.3 - vec2(turn * .9, turn * .4)) - .5;
    float R = mix(.12, .47, ball) * (1. - .16 * busy) * (1. + it * .20) + (bump * (.07 + .30 * it) + fine * .11 * it) * calm * ball;
    float rn = r / max(R, .01), in1 = smoothstep(R + .012, R - .012, r);
    vec2 q = p / max(R, .01); float c = cos(turn * .6), sn = sin(turn * .6); q = mat2(c, -sn, sn, c) * q; q += 1.1 * vec2(noise(q * 1.1 + turn * .5), noise(q * 1.1 - turn * .45 + 9.)); q += .5 * vec2(noise(q * 1.7 - turn * .3 + 4.), noise(q * 1.7 + turn * .35 + 13.));
    float flow = noise(q * 1.15 + vec2(turn * .35, 0.)) * .8 + noise(q * 2.4 - turn * .2) * .2, k = clamp((flow - .16) * 1.3 + it * .14, 0., 1.);
    float light = .72 + .5 * smoothstep(.45, .8, flow) + .35 * it * (1. - rn * .6), rim = pow(clamp(rn, 0., 1.), 5.) * .45;
    vec3 body = its3(k) * light + rim * mix(vec3(.5, .4, 1.), vec3(1., .6, .5), .5 + .5 * sin(an + turn)) + pow(max(0., 1. - length(p / max(R, .01) - vec2(-.32, .38)) * 1.5), 2.) * .35;
    float out1 = max(0., r - R), v = at(out1 * 34., 1.), halo = exp(-out1 * 7.) * (.20 + .45 * it) + v * exp(-out1 * 4.2) * .34 * (.6 + .4 * sin(out1 * 44. - turn * 5.));
    halo *= (1. - in1) * smoothstep(high, high * .72, abs(p.y)) * smoothstep(wide, wide * .7, abs(p.x));
    float A = max(in1 * .96, halo) * ball; vec3 C = mix(its3(clamp(.5 + .5 * sin(an + turn * .7), 0., 1.)), body, in1);
    col += C * A; a = a + A * (1. - min(a, 1.));
  }
  a = clamp(a, 0., 1.); col = min(col, vec3(1.35));
  if (dark < .5) col = min(col, vec3(a)); // on a light page, keep the colors full instead of washed out
  gl_FragColor = vec4(min(col, vec3(1.)), a) * dim;
}`));
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    gl.useProgram(p); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.bindAttribLocation(p, 0, 'a'); gl.vertexAttribPointer(gl.getAttribLocation(p, 'a'), 2, gl.FLOAT, false, 0, 0);
    const u = {}; for (const n of ['size', 't', 'turn', 'ball', 'busy', 'dim', 'you', 'it', 'dark', 'calm', 'past', 'its']) u[n] = gl.getUniformLocation(p, n);
    if (!canvas.dataset.lostHook) { canvas.dataset.lostHook = '1'; canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.gl = null; this.on = false; $('orb').classList.remove('drawn'); }); }
    let sharp = Math.min(devicePixelRatio || 1, 1.5), slow = 0, before = 0;
    return { draw(t, turn, n, past, its, dark, calm) {
      const at = performance.now(); if (before && at - before > 40 && at - before < 300) { if (++slow > 40 && sharp > .6) { sharp *= .7; slow = 0; } } else if (slow > 0) slow -= .5; before = at; // a slow phone gets fewer dots, so it stays smooth
      const w = Math.round(canvas.clientWidth * sharp), h = Math.round(canvas.clientHeight * sharp); if (!w || !h) return; if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
      gl.uniform2f(u.size, w, h); gl.uniform1f(u.t, t); gl.uniform1f(u.turn, turn); for (const k of ['ball', 'busy', 'dim', 'you', 'it']) if (u[k]) gl.uniform1f(u[k], n[k]); gl.uniform1f(u.dark, dark ? 1 : 0); gl.uniform1f(u.calm, calm); gl.uniform1fv(u.past, past); gl.uniform1fv(u.its, its); gl.drawArrays(gl.TRIANGLES, 0, 3);
    } };
  },
};
