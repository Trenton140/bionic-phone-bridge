'use strict';
// Turns the model's text into page elements. Text is only ever added as text, never as HTML.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const ICONS = {
  back: 'M15 5l-7 7 7 7', more: 'M12 5h.01M12 12h.01M12 19h.01', plus: 'M12 5v14M5 12h14', send: 'M12 19V5M6 11l6-6 6 6', stop: 'M6 6h12v12H6z', down: 'M12 5v14M6 13l6 6 6-6', next: 'M9 6l6 6-6 6', x: 'M6 6l12 12M18 6L6 18',
  file: 'M6 3h8l5 5v13H6zM14 3v5h5', save: 'M12 4v11M7 11l5 5 5-5M5 20h14', eye: 'M2 12s4-6.5 10-6.5S22 12 22 12s-4 6.5-10 6.5S2 12 2 12zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  photo: 'M4 5h16v14H4zM4 16l4.5-4.5 4 4L16 12l4 4M9 9h.01', mic: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4', micOff: 'M9 4.2A3 3 0 0 1 12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-.6 1.7M6 11a6 6 0 0 0 10.5 3.8M12 17v4M4 4l16 16', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', share: 'M12 15V4M8 8l4-4 4 4M5 13v7h14v-7',
  sound: 'M5 10v4h3l5 4V6L8 10zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11', select: 'M9 4H6a2 2 0 0 0-2 2v3M15 4h3a2 2 0 0 1 2 2v3M9 20H6a2 2 0 0 1-2-2v-3M15 20h3a2 2 0 0 0 2-2v-3M9 12h6', again: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v4.5h4.5',
  drop: 'M7 10l5 5 5-5', gauge: 'M4.5 18a9 9 0 1 1 15 0M12 14l4-5',
  battery: 'M3 8h15v8H3zM21 11v2', fan: 'M12 10a2 2 0 100 4 2 2 0 000-4M12 10c-3.500-1.500-3.500-7 .500-7 3.500 0 3.500 4 1.200 7.900M13.700 13c3-2.300 7.800.500 5.800 3.900-1.800 3-5.200 1.300-7.500-2.900M10.300 13c-.500 3.800-5.300 6.500-7.300 3.100-1.700-3 1.500-5.100 7.300-5.100', charging: 'M3 8h15v8H3zM21 11v2M11.5 6.5L8.5 12h4l-3 5.5',
  clip: 'M20 11.5l-8 8a5 5 0 0 1-7-7l8.500-8.500a3.300 3.300 0 0 1 4.700 4.700L9.700 17.200a1.600 1.600 0 0 1-2.300-2.300L15 7.300', pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7', pen: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3', fork: 'M7 4v7a4 4 0 0 0 4 4h6M13 11l4 4-4 4M7 11v9', folder: 'M3 6h6l2 2h10v11H3z', shield: 'M12 3l7 3v5c0 4.500-3 8-7 10-4-2-7-5.500-7-10V6z', camera: 'M4 8h4l1.500-3h5L16 8h4v11H4zM12 16.500a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2', up: 'M12 19V6M6 11l6-6 6 6', play: 'M8 5l11 7-11 7z',
  pc: 'M4 5h16v11H4zM9 20h6M12 16v4', move: 'M4 8h13M13 4l4 4-4 4M20 16H7M11 12l-4 4 4 4',
  phone: 'M7 3h10v18H7zM11 18h2', spark: 'M12 3l2.200 6.800L21 12l-6.800 2.200L12 21l-2.200-6.800L3 12l6.800-2.200z', wave: 'M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4',
  check: 'M5 12.5l4.5 4.5L19 7.5', cpu: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  tune: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4', code: 'M8 7l-5 5 5 5M16 7l5 5-5 5', idea: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5.9 1.2.9 2h5.2c0-.8.3-1.5.9-2A6 6 0 0 0 12 3z',
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICONS[name]); s.append(p);
  return s;
}
function inline(to, s) {
  for (const part of s.split(/(`[^`]+`|!\[[^\]]*\]\([^()\n]+\)|\*\*[^*]+\*\*|\[[^\]]+\]\([^()\n]+\)|https:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?])/)) {
    const pic = /^!\[([^\]]*)\]\(([^()\n]+)\)$/.exec(part);
    if (pic) { // a picture on the PC. Pictures on the web stay links, so nothing is fetched from elsewhere by itself.
      if (/^https:\/\//i.test(pic[2])) { const a = el('a', '', pic[1] || 'Picture'); a.href = pic[2]; a.rel = 'noopener noreferrer'; a.target = '_blank'; to.append(a); }
      else if (/\.(png|jpe?g|gif|webp|svg)$/i.test(pic[2]) && typeof pictureOnPc === 'function') to.append(pictureOnPc(pic[2], pic[1]));
      else { const b = el('button', 'file', pic[1] || pic[2]); b.onclick = () => fileSheet(pic[2]); to.append(b); }
      continue;
    }
    const any = /^\[([^\]]+)\]\(([^()\n]+)\)$/.exec(part), link = any && /^https:\/\/\S+$/.test(any[2]) ? any : null;
    if (any && !link) { // a file on the PC, unless it is some other kind of link
      if (/^(?!file:|[a-z]:[\\/])[a-z][a-z0-9+.-]*:|^#/i.test(any[2])) { to.append(part); continue; }
      const b = el('button', 'file', any[1].replace(/`/g, '')); b.onclick = () => fileSheet(any[2]); to.append(b); continue;
    }
    if (link || /^https:\/\//i.test(part)) { const a = el('a', '', link ? link[1].replace(/`/g, '') : part); a.href = link ? link[2] : part; a.rel = 'noopener noreferrer'; a.target = '_blank'; to.append(a); }
    else if (/^`.+`$/.test(part)) to.append(el('code', '', part.slice(1, -1)));
    else if (/^\*\*.+\*\*$/.test(part)) to.append(inline(el('strong'), part.slice(2, -2)));
    else if (part) to.append(part.replace(/(^|[\s(])\*([^\s*][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1$2'));
  }
  return to;
}
const HASH = /^(py|python|sh|bash|zsh|shell|ps1|powershell|yaml|yml|toml|ruby|rb|r|dockerfile|makefile)$/i;
const WORDS = /^(?:abstract|and|as|async|await|break|case|catch|class|const|continue|def|default|del|do|elif|else|enum|except|export|extends|false|final|finally|fn|for|from|fun|func|function|if|implements|import|in|interface|is|lambda|let|match|new|nil|none|not|null|object|or|override|package|pass|private|protected|public|raise|return|select|self|static|struct|super|switch|this|throw|true|try|type|val|var|void|when|where|while|with|yield)$/i;
function colour(to, code, lang) {
  if (code.length > 12000 || /^(text|txt|plaintext|output)$/i.test(lang)) { to.append(code); return to; }
  const comment = HASH.test(lang) ? '#[^\\n]*' : /^(sql|lua|haskell)$/i.test(lang) ? '--[^\\n]*' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|<!--[\\s\\S]*?-->';
  const re = new RegExp(`(${comment})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d[\\w.]*)|([A-Za-z_]\\w*)`, 'g');
  let at = 0;
  for (const m of code.matchAll(re)) {
    const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'n' : WORDS.test(m[4]) ? 'k' : '';
    if (!cls) continue;
    if (m.index > at) to.append(code.slice(at, m.index));
    to.append(el('span', cls, m[0])); at = m.index + m[0].length;
  }
  to.append(code.slice(at));
  return to;
}
function codeBlock(chunk) {
  const lang = /^([\w+#-]*)[ \t]*\n/.exec(chunk), name = lang?.[1] ?? '', code = (lang ? chunk.slice(lang[0].length) : chunk).trimEnd();
  const box = el('div', 'block'), head = el('header'), b = el('button', '', 'Copy'), pre = el('pre');
  b.onclick = () => copy(code, b);
  head.append(el('span', '', name || 'Text'), b); pre.append(colour(el('code'), code, name)); box.append(head, pre);
  return box;
}
const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
function render(text) {
  const box = document.createDocumentFragment();
  text.split(/^[ \t]*```/m).forEach((chunk, i) => {
    if (i % 2) return box.append(codeBlock(chunk));
    const lines = chunk.split('\n');
    for (let k = 0; k < lines.length; k++) {
      const line = lines[k]; let m;
      if (!line.trim()) continue;
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { box.append(el('hr')); continue; }
      if (line.includes('|') && /^\s*\|?[\s:|-]*-[\s:|-]*$/.test(lines[k + 1] ?? '') && lines[k + 1].includes('|')) {
        const t = el('table'), add = (l, tag) => { const r = el('tr'); for (const c of cells(l)) r.append(inline(el(tag), c)); t.append(r); };
        add(line, 'th');
        for (k += 2; k < lines.length && lines[k].includes('|'); k++) add(lines[k], 'td');
        k--;
        const w = el('div', 'tbl'); w.append(t); box.append(w);
      } else if ((m = /^\s*(#{1,6})\s+(.*)/.exec(line))) box.append(inline(el(m[1].length < 3 ? 'h2' : 'h3'), m[2]));
      else if ((m = /^(\s*)([-*+]|\d+[.)])\s+(.*)/.exec(line))) {
        const d = el('div', 'li'), deep = Math.min(3, Math.floor(m[1].replace(/\t/g, '  ').length / 2)), mark = /\d/.test(m[2]) ? m[2].replace(')', '.') : '•';
        d.style.marginLeft = deep * 18 + 'px'; if (mark.length > 2) d.style.paddingLeft = '30px';
        d.append(el('i', 'num', mark)); box.append(inline(d, m[3]));
      } else if ((m = /^\s*>\s?(.*)/.exec(line))) {
        const q = el('blockquote');
        for (; k < lines.length && (m = /^\s*>\s?(.*)/.exec(lines[k])); k++) if (m[1].trim()) q.append(inline(el('p'), m[1]));
        k--; box.append(q);
      } else box.append(inline(el('p'), line));
    }
  });
  return box;
}
async function copy(text, button) {
  let ok = false;
  if (window.Phone) { Phone.copy(text); ok = true; }
  else try { await navigator.clipboard.writeText(text); ok = true; } catch {
    const t = el('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.append(t); t.select();
    try { ok = document.execCommand('copy'); } catch { /* not allowed here */ } t.remove();
  }
  if (!button) return toast(ok ? 'Copied' : "Couldn't copy");
  button.textContent = ok ? 'Copied' : "Couldn't copy";
  setTimeout(() => { button.textContent = 'Copy'; }, 1800);
}
let toastTimer;
function toast(m) { const t = document.getElementById('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, Math.max(2200, m.length * 75)); }
