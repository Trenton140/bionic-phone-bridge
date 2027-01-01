'use strict';
// The speed screen: how fast the model writes, live and over time.
let speedWho = null; // the model you picked. null: the one in memory
let speedOpen = false, speedRange = 'live', speedData = null, speedTimer = 0, speedLost = false;
const SVG = (tag, at, text) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in at) e.setAttribute(k, at[k]); if (text != null) e.textContent = text; return e; };
const secs = s => s == null ? '–' : s < 10 ? s.toFixed(1) : String(Math.round(s));
const many = n => n == null ? '–' : n.toLocaleString();
const replyCount = n => `${many(n)} ${n === 1 ? 'reply' : 'replies'}`;
const doingNow = s => s.state === 'writing' ? 'Writing now' : s.state === 'reading' ? 'Reading the chat' + (s.progress ? `, ${Math.round(s.progress * 100)}%` : '') : 'Last reply';

// The row on the PC card: the newest speed and its recent shape.
function speedRow(s, go) {
  const b = el('button', 'speedRow tap'), words = el('span', '', (s.state === 'writing' ? 'Speed now' : 'Last speed') + (s.model && s.model !== status?.model?.name ? `, ${s.model}` : '')), v = el('b', 'num', s.speed == null ? 'Not measured yet' : String(Math.round(s.speed)));
  if (s.speed != null) v.append(el('small', '', ' tokens/s')); words.append(v); b.append(words);
  const r = s.recent, box = SVG('svg', { class: 'spark', viewBox: '0 0 100 34', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  if (r.length > 1) { const top = (Math.max(...r) * 1.08) || 1; box.append(SVG('path', { class: 'plot', d: 'M' + r.map((y, i) => `${(i / (r.length - 1) * 100).toFixed(1)} ${(33 - y / top * 31).toFixed(1)}`).join('L') })); }
  b.append(box, icon('next')); b.setAttribute('aria-label', `Speed, ${s.speed == null ? 'not measured yet' : Math.round(s.speed) + ' tokens per second'}. Open the speed screen`);
  b.onclick = go;
  return b;
}

function showSpeed(on, now) {
  if (on === speedOpen) return;
  speedOpen = on; if (on) { speedWho = null; speedData = null; }
  const swap = () => { $('speed').hidden = !speedOpen; if (speedOpen) { drawSpeed(); $('speedBody').scrollTop = 0; } };
  if (now) swap(); else slide(on ? 'fwd' : 'back', swap);
  clearTimeout(speedTimer);
  if (on) loadSpeed();
}
async function loadSpeed() {
  clearTimeout(speedTimer);
  const range = speedRange, who = speedWho;
  if (!document.hidden) {
    try { const d = await get('/api/speed?range=' + range + (who ? '&model=' + encodeURIComponent(who) : ''), { quiet: !!speedData }); if (range !== speedRange || who !== speedWho) return; speedData = d; speedLost = false; } catch { if (range !== speedRange || who !== speedWho) return; speedLost = true; }
    if (speedOpen) drawSpeed();
  }
  clearTimeout(speedTimer);
  if (speedOpen) speedTimer = setTimeout(loadSpeed, speedRange === 'live' ? 1500 : 5000);
}

const RANGE = { live: ['Live', 'Speed over 5 minutes'], day: ['24 hours', 'Average speed each half hour'], week: ['7 days', 'Average speed every 4 hours'] };
let picked = null, holding = false; // the time under the finger, on the chart
function drawSpeed() {
  const d = speedData?.range === speedRange && (!speedWho || !speedData.who || speedData.who === speedWho) ? speedData : null, box = $('speedBody'), keep = box.scrollTop;
  const state = $('speedState'), say = speedLost ? "Can't reach your PC, trying again" : !d ? 'Loading' : d.who === '*' ? 'All models' : (d.model ?? 'The model') + (d.state !== 'idle' ? '' : d.loaded && d.loaded !== d.who ? ', not loaded' : ', not working now');
  state.className = 'sub' + (speedLost ? ' bad' : ''); if (state.textContent !== say) state.textContent = say;
  if (!box.firstChild) {
    const tabs = el('div', 'tabs'); tabs.setAttribute('role', 'radiogroup'); tabs.setAttribute('aria-label', 'Time shown');
    for (const [k, [name]] of Object.entries(RANGE)) { const b = button(name, () => { if (speedRange === k) return; buzz('tap'); speedRange = k; picked = null; drawSpeed(); loadSpeed(); }, ''); b.dataset.k = k; b.setAttribute('role', 'radio'); tabs.append(b); }
    const who = el('div', 'who'); who.setAttribute('role', 'radiogroup'); who.setAttribute('aria-label', 'Model'); who.hidden = true;
    box.append(tabs, who, el('div'));
  }
  for (const b of box.firstChild.children) b.setAttribute('aria-checked', String(b.dataset.k === speedRange));
  if (speedData?.names) drawWho(box.children[1], speedData);
  const body = box.lastChild;
  if (holding && d) return; // a finger is on the chart: don't swap it out from under it
  const focused = document.activeElement?.className === 'chart';
  if (!d && !speedData) { // the first time
    if (speedLost) { const e = el('div', 'empty'); e.append(el('p', '', `Can't reach ${pcName()}.`), button('Try again', loadSpeed, 'btn')); body.replaceChildren(e); }
    else if (!body.firstChild) { const b = el('div', 'bones speedBones'); b.append(el('i'), el('i'), el('i')); body.append(b); }
    return;
  }
  if (!d) { body.style.opacity = '.5'; return; } // keep the last drawing until the new one is here
  body.style.opacity = speedLost ? '.5' : '';
  if (d.compare) { body.replaceChildren(compare(d)); box.scrollTop = keep; return; }
  const lead = el('div', 'lead'), hero = el('div', 'hero', d.speed == null ? '–' : String(Math.round(d.speed))), panel = el('div', 'panel');
  hero.append(el('small', '', ' tokens/s'));
  if (d.state !== 'idle') lead.append(el('i', 'dot on'));
  lead.append(el('span', 'num', d.state === 'reading' ? doingNow(d) + (d.speed == null ? '' : '. Last reply:') : doingNow(d)));
  panel.append(lead, hero);
  const s = d.stats, parts = [panel];
  if (!s.replies && !d.points?.length) { panel.append(el('p', 'about', speedRange === 'live' ? 'Send the model a message and its speed shows up here.' : d.names && !d.model ? 'Once you use a model, its speed shows up here.' : `${d.model ?? 'The model'} has not been used in this time.`)); body.replaceChildren(...parts); return; }
  panel.append(chart(d));
  const tile = (name, value, unit, note) => { const t = el('div'), b = el('b', '', value); if (value !== '–') b.append(el('small', '', ' ' + unit)); t.append(el('i', '', name), b, el('span', '', note)); return t; };
  const tiles = el('div', 'tiles'), n = v => v == null ? '–' : String(Math.round(v));
  tiles.append(tile('Typical speed', n(s.typical), 'tokens/s', 'Half of replies are faster'), tile('Slow replies', n(s.slow), 'tokens/s', '95% are faster than this'),
    tile('Typical wait', secs(s.wait), 's', 'Until it starts replying'), tile('Long waits', secs(s.waitLong), 's', '95% start sooner than this'),
    tile('Reading speed', many(s.reading), 'tokens/s', 'How fast it takes in the chat'), tile('Written', many(s.wrote), 'tokens', `In ${replyCount(s.replies)}`));
  parts.push(tiles);
  const table = (title, heads, rows) => {
    const p = el('div', 'panel'), t = el('table', 'log num'), tr = (cells, tag) => { const r = el('tr'); r.append(...cells.map(c => el(tag, '', c))); return r; };
    t.append(tr(heads, 'th'), ...rows.map(r => tr(r, 'td'))); p.append(el('h2', '', title), t); return p;
  };
  if (d.list.length) parts.push(table('Latest replies', ['Time', 'Tokens/s', 'Wait', 'Tokens'], d.list.map(r => [speedRange === 'week' ? shortTime(r.t) : clock(r.t), n(r.speed), secs(r.wait) + ' s', many(r.wrote)])));
  parts.push(el('p', 'note', 'Each step the model takes in a chat counts as a reply. Everything it writes counts, including its thinking. Waits are measured on your PC, so the trip to your phone is extra.'));
  body.replaceChildren(...parts);
  box.scrollTop = keep;
  if (focused) body.querySelector('.chart')?.focus({ preventScroll: true });
}

/** One button for each model that was used lately, and one to compare them. */
function drawWho(box, d) {
  const now = speedWho ?? d.who, list = d.names.length > 1 ? [...d.names, '*'] : [], key = JSON.stringify(list);
  if (box.dataset.key !== key) {
    box.dataset.key = key; box.hidden = !list.length;
    box.replaceChildren(...list.map(name => { const b = button(name === '*' ? 'Compare' : name, () => pickModel(name), ''); b.dataset.k = name; b.setAttribute('role', 'radio'); return b; }));
  }
  for (const b of box.children) b.setAttribute('aria-checked', String(b.dataset.k === now));
}
function pickModel(name) {
  if ((speedWho ?? speedData?.who) === name) return;
  buzz('tap'); speedWho = name; picked = null; drawSpeed(); loadSpeed();
  [...document.querySelectorAll('.who button')].find(b => b.dataset.k === name)?.scrollIntoView({ inline: 'center', block: 'nearest' });
}
function compare(d) {
  const p = el('div', 'panel'), t = el('table', 'log num side'), head = el('tr'), when = { live: 'the last 5 minutes', day: 'the last 24 hours', week: 'the last 7 days' }[d.range];
  if (!d.compare.length) { p.append(el('p', 'about', `No model was used in ${when}.`)); return p; }
  head.append(...['Model', 'Writes', 'Reads', 'Wait'].map(x => el('th', '', x))); t.append(head);
  for (const m of d.compare) {
    const r = el('tr'), name = el('td'), b = button(m.name, () => pickModel(m.name), 'link'); b.append(el('small', '', replyCount(m.replies))); name.append(b);
    r.append(name, el('td', '', m.typical == null ? '–' : String(Math.round(m.typical))), el('td', '', many(m.reading)), el('td', '', secs(m.wait) + ' s')); t.append(r);
  }
  const all = el('div'); p.append(el('h2', '', 'Models side by side'), t); all.append(p, el('p', 'note', `Typical tokens per second in ${when}, and how long it takes to start replying. Long chats make every model slower. Tap a model to see its history.`));
  return all;
}

function chart(d) {
  const box = el('div', 'chart'), W = Math.max(240, ($('speedBody').clientWidth || 0) - 24 - 32), H = 190, L = 30, R = 8, T = 10, B = 24;
  const marks = d.points ?? d.bars.map(b => [b[0] + d.step / 2, b[1], b]);
  const max = Math.max(10, ...marks.map(p => p[1])), step = [5, 10, 20, 25, 50, 100, 200, 500].find(s => max / s <= 4.2) ?? 1000, top = Math.ceil(max / step) * step;
  const span = Math.max(1, d.to - d.from);
  const x = t => L + (t - d.from) / span * (W - L - R), y = v => T + (1 - v / top) * (H - T - B);
  const svg = SVG('svg', { viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' });
  for (let v = 0; v <= top; v += step) svg.append(SVG('line', { x1: L, x2: W - R, y1: y(v), y2: y(v) }), SVG('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, v));
  // times along the bottom
  const day = t => new Date(t).toLocaleDateString(undefined, { weekday: 'short' }), hour = t => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric' });
  if (d.points) { svg.append(SVG('text', { x: L, y: H - 4 }, clock(d.from)), SVG('text', { x: W - R, y: H - 4, 'text-anchor': 'end' }, d.now - d.to < 2000 ? 'Now' : clock(d.to))); }
  else if (speedRange === 'day') for (let t = d.from; t < d.to; t += 36e5 / 2) { const h = new Date(t); if (h.getMinutes() === 0 && h.getHours() % 6 === 0 && x(t) > L + 12 && x(t) < W - 24) svg.append(SVG('text', { x: x(t), y: H - 4, 'text-anchor': 'middle' }, hour(t))); }
  else for (let i = 0; i < 8; i++) { const a = new Date(d.from); a.setHours(12, 0, 0, 0); a.setDate(a.getDate() + i); if (x(+a) > L + 10 && x(+a) < W - 12) svg.append(SVG('text', { x: x(+a), y: H - 4, 'text-anchor': 'middle' }, day(a))); }
  if (d.points) {
    // A gap of more than 10 s means it wasn't writing, so the line stops there.
    const runs = []; for (const p of marks) { const r = runs.at(-1); if (r && p[0] - r.at(-1)[0] <= 10000) r.push(p); else runs.push([p]); }
    for (const r of runs) {
      if (r.length === 1) { svg.append(SVG('circle', { class: 'mark', cx: x(r[0][0]), cy: y(r[0][1]), r: 2.5 })); continue; }
      const path = r.map(p => `${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('L');
      svg.append(SVG('path', { class: 'wash', d: `M${x(r[0][0]).toFixed(1)} ${y(0)}L${path}L${x(r.at(-1)[0]).toFixed(1)} ${y(0)}Z` }), SVG('path', { class: 'plot', d: 'M' + path, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
    const e = marks.at(-1); if (e && d.state === 'writing') svg.append(SVG('circle', { class: 'end', cx: x(e[0]), cy: y(e[1]), r: 5 }));
  } else {
    const w = Math.min(24, (W - L - R) / ((d.to - d.from) / d.step) - 2);
    for (const [t, v] of marks) { const a = x(t) - w / 2, h = y(0) - y(v), c = Math.min(4, w / 2, h); svg.append(SVG('path', { class: 'mark', 'data-t': t, d: `M${a} ${y(0)}v${-(h - c)}q0 ${-c} ${c} ${-c}h${w - 2 * c}q${c} 0 ${c} ${c}v${h - c}z` })); }
  }
  // Touch the chart to read a value. The arrow keys work too.
  const layer = SVG('g', {}), tip = el('div', 'tip num'); tip.hidden = true; svg.append(layer); box.append(svg, tip);
  const point = t => {
    picked = t; layer.replaceChildren();
    for (const m of svg.querySelectorAll('.mark[data-t]')) m.classList.toggle('dim', t != null && +m.dataset.t !== t);
    const p = t != null && marks.find(m => m[0] === t); tip.hidden = !p; if (!p) return;
    if (d.points) layer.append(SVG('line', { class: 'cross', x1: x(t), x2: x(t), y1: T, y2: y(0) }), SVG('circle', { class: 'end', cx: x(t), cy: y(p[1]), r: 5 }));
    const more = p[2], f = more && more[0], when = !more ? new Date(t).toLocaleTimeString() : (speedRange === 'week' ? day(f) + ' ' : '') + `${clock(f)} to ${clock(f + d.step)}`;
    tip.replaceChildren(el('b', '', `${Math.round(p[1])} tokens/s`), el('div', '', when), ...(more ? [el('div', '', `${many(more[2])} tokens, ${replyCount(more[3])}`)] : []));
    tip.style.left = Math.max(0, Math.min(W - tip.offsetWidth, x(t) - tip.offsetWidth / 2)) + 'px';
  };
  const near = e => { if (!marks.length) return; const r = svg.getBoundingClientRect(), at = (e.clientX - r.left) / r.width * W; point(marks.reduce((a, b) => Math.abs(x(b[0]) - at) < Math.abs(x(a[0]) - at) ? b : a)[0]); };
  box.onpointerdown = e => { holding = true; near(e); };
  box.onpointermove = near;
  box.onpointerleave = e => { if (e.pointerType === 'mouse') point(null); };
  box.tabIndex = 0; box.setAttribute('role', 'img');
  box.setAttribute('aria-label', `${RANGE[speedRange][1]}. ${marks.length ? `From ${Math.round(Math.min(...marks.map(m => m[1])))} to ${Math.round(max)} tokens per second.` : 'Nothing in this time.'} The table below lists the latest replies.`);
  box.onkeydown = e => { const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!step || !marks.length) return; e.preventDefault(); const i = marks.findIndex(m => m[0] === picked); point(marks[i < 0 ? marks.length - 1 : Math.max(0, Math.min(marks.length - 1, i + step))][0]); };
  if (picked != null) requestAnimationFrame(() => { if (box.isConnected) point(marks.some(m => m[0] === picked) ? picked : null); });
  return box;
}
document.addEventListener('visibilitychange', () => { if (speedOpen && !document.hidden) loadSpeed(); });
for (const k of ['pointerup', 'pointercancel']) document.addEventListener(k, () => { holding = false; });
document.addEventListener('pointerdown', e => { if (picked != null && !e.target.closest('.chart')) { picked = null; if (speedOpen) drawSpeed(); } });
