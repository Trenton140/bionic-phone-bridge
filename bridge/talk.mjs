// Conversation: short exchanges straight with the model in LM Studio, without Bionic's tools and long instructions in between. That is what makes it quick.
import { look, modelState, isLoaded, leastThinking, startServer } from './model.mjs';
import { lmServer } from './paths.mjs';

const SPOKEN = 'You are having a spoken conversation. Answer the way a person talks: usually one to three short sentences, in the language of the other person. Ask a question back when that is natural. Never use lists, headings, markdown, emoji or code, because your words are read aloud. If something needs a long answer, give the short version and offer more. You cannot use tools or see files here.';
const WRITTEN = 'You are a helpful assistant in a chat app on a phone. Keep answers clear and to the point.';
const fail = code => Object.assign(new Error(code), { code });
/** items: [{ who: 'you' | 'qwen', text }]. Gives the answer piece by piece. */
export async function* talk(items, { spoken = true, signal, most } = {}) {
  await look();
  const key = modelState().key;
  if (!key || !isLoaded(key)) throw fail('unloaded'); // LM Studio would load it by itself, without the memory check
  const think = await leastThinking(key), messages = [{ role: 'system', content: spoken ? SPOKEN : WRITTEN }];
  let room = 24000;
  const last = [];
  for (const i of items.toReversed()) { room -= i.text.length; if (room < 0 && last.length) break; last.unshift({ role: i.who === 'you' ? 'user' : 'assistant', content: i.text.slice(0, 24000) }); }
  while (last[0]?.role === 'assistant') last.shift();
  if (!last.length) throw fail('bad');
  const body = JSON.stringify({ model: key, messages: [...messages, ...last], stream: true, max_tokens: most ?? (spoken ? 700 : 4000), ...(think ? { reasoning_effort: think === 'off' ? 'none' : think } : {}) });
  const go = () => fetch(lmServer() + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.any([AbortSignal.timeout(180000), ...(signal ? [signal] : [])]) });
  let r;
  try { r = await go(); } catch (e) { if (signal?.aborted) return; if (!await startServer()) throw fail('noserver'); try { r = await go(); } catch { throw fail('noserver'); } }
  if (!r.ok) { console.error('talk', r.status, (await r.text()).slice(0, 200)); throw fail('failed'); }
  const d = new TextDecoder();
  let rest = '';
  for await (const c of r.body) {
    rest += d.decode(c, { stream: true });
    const lines = rest.split('\n'); rest = lines.pop();
    for (const l of lines) { if (!l.startsWith('data: {')) continue; let o; try { o = JSON.parse(l.slice(6)); } catch { continue; } if (o.error) throw fail('failed'); const t = o.choices?.[0]?.delta?.content; if (t) yield t; }
  }
}
/** Lets the model read the instructions before you say anything, so the first answer comes as quickly as the next ones. */
export async function warm() { try { for await (const _ of talk([{ who: 'you', text: 'Hi' }], { most: 1 })) break; } catch { /* the first question says what is wrong */ } }
