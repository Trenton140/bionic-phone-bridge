// Moving to another relay while phones are away. The old relay stays open until every paired phone has shown that it gets answers over the new one, and was seen at home once after that. So a new relay that fails on the same day can't cut anyone off.
import crypto from 'node:crypto';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** config: { relay, relayOld, relayConfirmed, relayHome, relayMove }, set(name, value) stores one of them, phones() gives the paired phones, done() closes the connection to the old relay. */
export function relayMove({ config, set, phones, done, now = Date.now }) {
  const words = new Map(); // phone id -> { word, at }
  const ids = name => Array.isArray(config[name]) ? config[name] : [], add = (name, id) => set(name, [...new Set([...ids(name), id])]);
  const move = {
    /** For each start. What was noted for another move, or before the list of moved phones was emptied, doesn't count for this one. */
    begin() {
      const which = config.relayOld ? `${config.relay}|${config.relayOld}` : '';
      if (config.relayMove !== which) { set('relayMove', which); if (ids('relayConfirmed').length) set('relayConfirmed', []); }
      if (ids('relayHome').some(id => !ids('relayConfirmed').includes(id))) set('relayHome', ids('relayHome').filter(id => ids('relayConfirmed').includes(id)));
      return move.settle();
    },
    /** The phones that still have to show up. */
    waiting() { if (!config.relayOld) return []; const seen = new Set(ids('relayConfirmed')); return phones().filter(p => !seen.has(p.id)); },
    /** A word for a phone that still has to move, in an answer over the new relay. Giving it back over that relay shows that answers do arrive there. A request alone doesn't. */
    word(phone) { if (!move.waiting().some(p => p.id === phone?.id)) return undefined; const word = crypto.randomBytes(16).toString('hex'); words.set(phone.id, { word, at: now() }); return word; },
    arrived(phone, word) {
      const w = words.get(phone?.id); if (!w || now() - w.at > 300000 || !same(w.word, word) || !move.waiting().some(p => p.id === phone.id)) return false;
      words.delete(phone.id); add('relayConfirmed', phone.id); return true;
    },
    /** A phone that was reached directly, without any relay. */
    home(phone) { if (!config.relayOld || !ids('relayConfirmed').includes(phone?.id) || ids('relayHome').includes(phone.id)) return false; add('relayHome', phone.id); return move.settle(); },
    /** Ends the move once no phone is left to wait for: all of them moved and were at home, or the others were removed. */
    settle() { if (!config.relayOld || move.waiting().length || phones().some(p => !ids('relayHome').includes(p.id))) return false; set('relayOld', ''); set('relayConfirmed', []); set('relayHome', []); /* in this order, so a stop halfway can't make them wait again */ done(); return true; },
  };
  return move;
}

/** An answer on its way to a phone that says so once all of it was sent. One that failed or was cut off doesn't count. */
export function whole(sink, then) {
  let code = 0;
  return { head: (c, h) => { code = c; sink.head(c, h); }, write: d => sink.write(d), drained: () => sink.drained(), end: () => { const cut = sink.aborted; sink.end(); if (code === 200 && !cut) then(); }, onAbort: f => sink.onAbort(f), get aborted() { return sink.aborted; } };
}
