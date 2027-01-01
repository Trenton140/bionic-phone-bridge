// Bionic's window can be in many languages. The bridge finds buttons by their words, so it looks those words up in Bionic's own translations.
import fs from 'node:fs';
import path from 'node:path';

// Buttons and labels, by their English words.
export const WORDS = ['Send', 'New Chat', 'Show more', 'Rollback and Edit', 'Rollback', 'Fork', 'Continue', 'Interrupted', 'Interrupt', 'Stop', 'Shell mode', 'Ask every time', 'Auto Review', 'Allow all', 'Off', 'On', 'Low', 'Medium', 'High', 'Extra high', 'Submit', 'Yes', 'Allow', 'No', 'Cancel', 'Choose a model', 'Model', 'Local', 'Remote', 'Remove image', 'Remove file', 'Remove file attachment', 'Rollback to this message?', 'Projects and chats', 'Enable this skill', 'Web address', 'Add MCP', 'Remove MCP', 'Remove'];
// Sentences with something filled in. {} stands for that part.
const LINES = { create: 'Create session in {}', reading: 'Processing prompt {}', readingPlain: 'Processing prompt', run: 'Do you want to run {}?', model: 'Model: {}', no: 'No, tell the agent to do something else', more: 'More actions for {}', turnOn: 'Turn on {}', turnOff: 'Turn off {}' };
const LEVELS = ['Off', 'On', 'Low', 'Medium', 'High', 'Extra high'], SHELL = ['Off', 'Ask every time', 'Auto Review', 'Allow all'];
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const whole = m => Array.isArray(m) ? m.map(p => typeof p?.value !== 'string' ? null : p.type === 0 || p.type === 'literal' || p.type == null ? p.value : '{}') : typeof m === 'string' ? [m] : [null];
const text = m => { const p = whole(m); return p.includes(null) ? null : p.join(''); };

/** T.w: every way to write each word. T.re: the sentences as patterns. T.lang: the language. T.known: whether the translations were found. */
export function translations(dir, lang) {
  const T = { lang, known: true, w: Object.fromEntries(WORDS.map(w => [w, [w]])), re: {} };
  let en = null, own = null;
  const names = [lang, lang?.split('-')[0]].filter(Boolean);
  if (/^zh/i.test(lang ?? '')) names.push(/hant|tw|hk|mo/i.test(lang) ? 'zh-Hant' : 'zh-Hans');
  if (/^es/i.test(lang ?? '')) names.push('es-419'); if (/^pt/i.test(lang ?? '')) names.push('pt-BR');
  const plain = /^en\b/i.test(lang ?? 'en');
  if (!plain) try { en = JSON.parse(fs.readFileSync(path.join(dir, 'en.json'), 'utf8')); for (const n of names) if (fs.existsSync(path.join(dir, n + '.json'))) { own = JSON.parse(fs.readFileSync(path.join(dir, n + '.json'), 'utf8')); break; } } catch { /* not where it used to be */ }
  const lines = Object.fromEntries(Object.keys(LINES).map(k => [k, [LINES[k]]]));
  if (en && own) {
    const byWords = new Map();
    for (const [id, m] of Object.entries(en)) { const t = text(m); if (t == null) continue; const k = t.trim(); byWords.has(k) ? byWords.get(k).push(id) : byWords.set(k, [id]); }
    const get = t => [...new Set((byWords.get(t) ?? []).map(id => text(own[id])?.trim()).filter(Boolean))];
    for (const w of WORDS) { const l = get(w); if (l.length) T.w[w] = [...new Set([...l, w])]; else if (['Send', 'New Chat', 'Shell mode', 'Choose a model'].includes(w)) T.known = false; }
    for (const [k, t] of Object.entries(LINES)) lines[k] = [...new Set([...get(t), t])];
  } else if (!plain) T.known = false;
  for (const [k, list] of Object.entries(lines)) T.re[k] = '^(?:' + list.map(t => esc(t).replaceAll('\\{\\}', '([\\s\\S]*)')).join('|') + ')$';
  T.levels = Object.fromEntries(LEVELS.flatMap(l => T.w[l].map(t => [t, l]))); T.shells = Object.fromEntries(SHELL.flatMap(l => T.w[l].map(t => [t, l])));
  return T;
}
