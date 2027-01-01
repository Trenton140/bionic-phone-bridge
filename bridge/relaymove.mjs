// Moving to another relay while phones are away. The old relay stays open until every paired phone has shown that it gets answers over the new one.
import crypto from 'node:crypto';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** config: { relayOld, relayConfirmed }, set(name, value) stores one of them, phones() gives the paired phones, done() closes the connection to the old relay. */
export function relayMove({ config, set, phones, done, now = Date.now }) {
  const words = new Map(); // phone id -> { word, at }
  const move = {
    /** The phones that still have to show up. */
    waiting() { if (!config.relayOld) return []; const seen = new Set(Array.isArray(config.relayConfirmed) ? config.relayConfirmed : []); return phones().filter(p => !seen.has(p.id)); },
    /** A word for a phone that still has to move, in an answer over the new relay. Giving it back over that relay shows that answers do arrive there. A request alone doesn't. */
    word(phone) { if (!move.waiting().some(p => p.id === phone?.id)) return undefined; const word = crypto.randomBytes(16).toString('hex'); words.set(phone.id, { word, at: now() }); return word; },
    arrived(phone, word) {
      const w = words.get(phone?.id); if (!w || now() - w.at > 300000 || !same(w.word, word) || !move.waiting().some(p => p.id === phone.id)) return false;
      words.delete(phone.id); set('relayConfirmed', [...new Set([...(Array.isArray(config.relayConfirmed) ? config.relayConfirmed : []), phone.id])]); move.settle(); return true;
    },
    /** Ends the move once no phone is left to wait for: all of them showed up, or the ones that didn't were removed. */
    settle() { if (!config.relayOld || move.waiting().length) return false; set('relayOld', ''); set('relayConfirmed', []); /* in this order, so a stop halfway can't make them wait again */ done(); return true; },
  };
  return move;
}

/** An answer on its way to a phone that says so once all of it was sent. One that failed or was cut off doesn't count. */
export function whole(sink, then) {
  let code = 0;
  return { head: (c, h) => { code = c; sink.head(c, h); }, write: d => sink.write(d), end: () => { const cut = sink.aborted; sink.end(); if (code === 200 && !cut) then(); }, onAbort: f => sink.onAbort(f), get aborted() { return sink.aborted; } };
}
