// What the model can do during a conversation: search the web, read a page it found, look up the weather, and set a timer on the phone.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, VERSION } from './paths.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
const text = (type, about) => ({ type, description: about });
const tool = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
export const TOOLS = [
  tool('web_search', 'Searches the web. Use it for news, sports, prices, opening hours, recent events, and any fact you are not sure about.', { query: text('string', 'What to search for, in a few words. Include the date or place when that matters.') }, ['query']),
  tool('read_page', 'Reads one web page from the search results, when the results themselves do not answer the question.', { url: text('string', 'The address, exactly as it is in the search results.') }, ['url']),
  tool('weather', 'The weather now and for the next days.', { place: text('string', 'The city, such as "Toronto" or "Paris, France".') }, ['place']),
  tool('set_timer', "Starts a timer on the user's phone.", { seconds: text('number', 'How long, in seconds.'), label: text('string', 'What it is for, in one or two words.') }, ['seconds']),
];

// ---- the web, through Exa (exa.ai). It is open for programs without an account, with a limit. A key of your own in web-search-key.txt raises that ----
const HOST = 'https://mcp.exa.ai/mcp';
let session = null, last = 0;
async function rpc(body, signal) {
  const key = readKey();
  const r = await fetch(HOST, { method: 'POST', signal: AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'BionicPhoneBridge/' + VERSION, ...(session ? { 'mcp-session-id': session } : {}), ...(key ? { 'x-api-key': key } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', ...body }) });
  session = r.headers.get('mcp-session-id') ?? session;
  const t = await r.text(), m = /^data: (.*)$/m.exec(t);
  if (!r.ok) { session = null; throw new Error('search ' + r.status); }
  return t ? JSON.parse(m ? m[1] : t) : {};
}
const readKey = () => { try { return fs.readFileSync(path.join(dataDir, 'web-search-key.txt'), 'utf8').trim(); } catch { return ''; } };
async function exa(name, args, signal) {
  for (let n = 0; n < 3; n++) {
    await wait(Math.max(0, last + 700 - Date.now())); last = Date.now(); // several at the same moment are refused
    if (!session) await rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bionic-phone', version: VERSION } } }, signal);
    const r = (await rpc({ id: 2, method: 'tools/call', params: { name, arguments: args } }, signal)).result;
    if (r && !r.isError) return (r.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    if (!r?._meta?.['ai.exa/rateLimited']) throw new Error('search failed');
    await wait(900 * (n + 1));
  }
  throw new Error('limit');
}
async function wikipedia(q, signal) {
  const get = async p => (await (await fetch('https://en.wikipedia.org/w/api.php?format=json&' + new URLSearchParams(p), { headers: { 'user-agent': 'BionicPhoneBridge/' + VERSION }, signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]) })).json()).query;
  const s = (await get({ action: 'query', list: 'search', srsearch: q, srlimit: '2' })).search ?? [];
  if (!s.length) return '';
  const p = Object.values((await get({ action: 'query', prop: 'extracts', exintro: '1', explaintext: '1', titles: s.map(x => x.title).join('|') })).pages ?? {});
  return p.map(x => `Title: ${x.title}\nURL: https://en.wikipedia.org/wiki/${encodeURIComponent(x.title.replaceAll(' ', '_'))}\n${(x.extract ?? '').slice(0, 1500)}`).join('\n\n');
}
const SKY = [[0, 'clear'], [1, 'mostly clear'], [2, 'partly cloudy'], [3, 'cloudy'], [48, 'fog'], [57, 'drizzle'], [67, 'rain'], [77, 'snow'], [82, 'rain showers'], [86, 'snow showers'], [99, 'thunderstorms']];
const sky = c => SKY.find(([most]) => c <= most)?.[1] ?? 'unknown';
async function weather(place, signal) {
  const get = async u => (await fetch(u, { signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]) })).json(), [name, ...rest] = place.split(','), more = rest.join(' ').trim().toLowerCase();
  const all = (await get('https://geocoding-api.open-meteo.com/v1/search?count=8&name=' + encodeURIComponent(name.trim()))).results ?? [], at = all.find(p => more && [p.country, p.admin1, p.country_code].some(x => x?.toLowerCase().includes(more) || more.includes(x?.toLowerCase() ?? '\0'))) ?? all[0];
  if (!at) return `No place called "${place}" was found.`;
  const f = /^(US|LR|MM)$/.test(at.country_code), w = await get(`https://api.open-meteo.com/v1/forecast?latitude=${at.latitude}&longitude=${at.longitude}&timezone=auto&forecast_days=4&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max${f ? '&temperature_unit=fahrenheit&wind_speed_unit=mph' : ''}`), c = w.current, d = w.daily, u = f ? '°F' : '°C';
  return `Weather in ${at.name}, ${at.admin1 ?? ''} ${at.country ?? ''}. Now: ${Math.round(c.temperature_2m)}${u}, feels like ${Math.round(c.apparent_temperature)}, ${sky(c.weather_code)}, wind ${Math.round(c.wind_speed_10m)} ${f ? 'mph' : 'km/h'}.\n` + d.time.map((t, i) => `${i ? new Date(t + 'T12:00').toLocaleDateString('en', { weekday: 'long' }) : 'Today'}: ${sky(d.weather_code[i])}, ${Math.round(d.temperature_2m_min[i])} to ${Math.round(d.temperature_2m_max[i])}${u}, chance of rain or snow ${d.precipitation_probability_max[i]}%`).join('\n');
}

/** One conversation turn's tools. known: addresses the model may open, so a web page can't send it anywhere else. */
export function toolbox(said, signal) {
  const known = new Set(said.match(/https?:\/\/[^\s<>")\]]+/g) ?? []);
  return async (name, args) => { // gives { out: for the model, show: for the phone }
    try {
      if (name === 'web_search') {
        const q = String(args.query ?? '').slice(0, 200).trim(); if (!q) return { out: 'No query was given.' };
        let r; try { r = await exa('web_search_exa', { query: q, numResults: 5 }, signal); } catch (e) { if (signal?.aborted) throw e; r = await wikipedia(q, signal).catch(() => ''); if (!r) return { out: e.message === 'limit' ? 'The search service has reached its limit for now. Say so, and answer from what you know.' : "The search didn't work. Say so, and answer from what you know." }; }
        const sources = [...r.matchAll(/^Title: (.*)\n+URL: (\S+)/gm)].map(m => ({ title: m[1].trim().slice(0, 120), url: m[2] }));
        for (const s of sources) known.add(s.url);
        return { out: r.slice(0, 7000), show: { sources: sources.slice(0, 5) } };
      }
      if (name === 'read_page') { const u = String(args.url ?? ''); return known.has(u) ? { out: (await exa('web_fetch_exa', { urls: [u], maxCharacters: 6000 }, signal)).slice(0, 7000) } : { out: 'Only pages from the search results can be opened.' }; }
      if (name === 'weather') return { out: await weather(String(args.place ?? '').slice(0, 80), signal) };
      if (name === 'set_timer') { const s = Math.round(Number(args.seconds)); return s >= 1 && s <= 86400 ? { out: 'The timer is started.', show: { timer: { seconds: s, label: String(args.label ?? '').slice(0, 40) } } } : { out: 'A timer can run from one second to 24 hours.' }; }
      return { out: 'There is no such tool.' };
    } catch (e) { if (signal?.aborted) throw e; return { out: "That didn't work. Say so briefly." }; }
  };
}
