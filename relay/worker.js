// Cloudflare Worker + Durable Object (SQLite + WebSocket Hibernation) blind E2EE relay for Bionic Phone.
// Works on Cloudflare's Workers Free plan: idle PC connections hibernate at 0 GB-seconds.
// Deploy with: cd relay && npx wrangler deploy
// It never sees pairing tokens, chats, files, or keys: only SHA-256 auth hashes and opaque ciphertext.

const MAX_PHONES = 8;        // authenticated phones
const PER_PHONE = 3;         // connections one phone may hold, so it can't use up the others' slots
const MAX_PENDING = 16;      // sockets still waiting to authenticate
const AUTH_TIMEOUT_MS = 10000; // close a socket that never authenticates
const CLEANUP_MS = 600000;   // sweep an idle mailbox so its secret doesn't linger
const MAX_FRAME = 2 * 1024 * 1024;
const isHex64 = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'content-type': 'application/json' },
      });
    }
    const m = /^\/v1\/(pc|phone)\/([a-f0-9]{64})$/.exec(url.pathname);
    if (!m || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('{"error":"not found"}', { status: 404, headers: { 'content-type': 'application/json' } });
    }
    const id = env.MAILBOX.idFromName(m[2]);
    const stub = env.MAILBOX.get(id);
    return stub.fetch(request);
  },
};

export class Mailbox {
  constructor(state) {
    this.state = state;
  }

  async armSweep(ms) {
    if (!this.state.storage.setAlarm) return;
    const when = Date.now() + ms;
    const cur = await this.state.storage.getAlarm?.();
    if (cur == null || cur > when) await this.state.storage.setAlarm(when);
  }

  async alarm() {
    const now = Date.now();
    let pending = 0, phones = 0;
    for (const w of this.state.getWebSockets('phone')) {
      const a = w.deserializeAttachment();
      if (a && !a.authed) {
        if (now - (a.at || 0) >= AUTH_TIMEOUT_MS) { try { w.close(4408, 'auth timeout'); } catch { /* ignore */ } continue; }
        pending++;
      }
      phones++;
    }
    let pcPending = 0, pcs = 0;
    for (const w of this.state.getWebSockets('pc')) {
      const a = w.deserializeAttachment();
      if (a && !a.registered) {
        if (now - (a.at || 0) >= AUTH_TIMEOUT_MS) { try { w.close(4408, 'register timeout'); } catch { /* ignore */ } continue; }
        pcPending++;
      } else if (a?.registered) pcs++;
    }
    if (pending > 0 || pcPending > 0) { await this.state.storage.setAlarm(now + AUTH_TIMEOUT_MS); return; }
    if (phones === 0 && pcs === 0) { try { await this.state.storage.deleteAll(); } catch { /* ignore */ } } // only a registered pc or an authed phone keeps the mailbox
  }

  getPcSocket() {
    for (const ws of this.state.getWebSockets('pc')) {
      const att = ws.deserializeAttachment();
      if (att?.registered) return ws;
    }
    return null;
  }

  getPhoneSocket(connId) {
    for (const ws of this.state.getWebSockets('phone')) {
      const att = ws.deserializeAttachment();
      if (att?.authed && att.connId === connId) return ws;
    }
    return null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const m = /^\/v1\/(pc|phone)\/([a-f0-9]{64})$/.exec(url.pathname);
    if (!m) return new Response('not found', { status: 404 });
    const role = m[1];

    if (role === 'pc') { // an unregistered pc socket is swept like a pending phone; cap how many may wait
      let pcPending = 0, oldest = null, oldestAt = Infinity;
      for (const w of this.state.getWebSockets('pc')) { const a = w.deserializeAttachment(); if (a && !a.registered) { pcPending++; if ((a.at || 0) < oldestAt) { oldest = w; oldestAt = a.at || 0; } } }
      if (pcPending >= 4) { try { oldest?.close(4429, 'replaced by a newer connection'); } catch { /* ignore */ } }
    }
    if (role === 'phone') {
      if (!this.getPcSocket()) return new Response('pc offline', { status: 503 });
      let authed = 0, pending = 0;
      for (const w of this.state.getWebSockets('phone')) { const a = w.deserializeAttachment(); if (a?.authed) authed++; else pending++; }
      // Only authenticated phones count toward the limit, so idle unauthenticated sockets can't lock the real phone out.
      if (authed >= MAX_PHONES) return new Response('too many connections', { status: 429 });
      if (pending >= MAX_PENDING) { // a real phone authenticates within a second, so drop the oldest waiting socket rather than lock the newcomer out
        let oldest = null, oldestAt = Infinity;
        for (const w of this.state.getWebSockets('phone')) { const a = w.deserializeAttachment(); if (a && !a.authed && (a.at || 0) < oldestAt) { oldest = w; oldestAt = a.at || 0; } }
        try { oldest?.close(4429, 'replaced by a newer connection'); } catch { /* ignore */ }
      }
    }

    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server, [role]);
    server.serializeAttachment(role === 'pc'
      ? { role: 'pc', registered: false, at: Date.now(), mbox: m[2] }
      : { role: 'phone', authed: false, connId: 0, authHash: '', at: Date.now() });
    await this.armSweep(AUTH_TIMEOUT_MS); // both a pending phone and an unregistered pc get the register/auth timeout

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, data) {
    const isText = typeof data === 'string';
    const size = isText ? data.length : data.byteLength;
    if (size > MAX_FRAME) { ws.close(1009, 'too big'); return; }

    const att = ws.deserializeAttachment();
    if (!att) { ws.close(1011, 'missing state'); return; }

    if (att.role === 'pc') {
      if (!att.registered) {
        if (!isText) { ws.close(4401, 'register first'); return; }
        let msg;
        try { msg = JSON.parse(data); } catch { ws.close(4400, 'bad json'); return; }
        if (!msg || typeof msg !== 'object') { ws.close(4400, 'bad json'); return; }
        if (msg.t !== 'register' || !isHex64(msg.secret) || !Array.isArray(msg.allow)) {
          ws.close(4401, 'bad register');
          return;
        }
        // B1: ownership is proven, never stored. The mailbox must equal sha256("bionic-mailbox-v2|"+secret), so only
        // the PC that holds the secret can register here, and the idle sweep no longer leaves a secret to take over.
        if ((await sha256Hex('bionic-mailbox-v2|' + msg.secret)) !== att.mbox) {
          ws.close(4403, 'mailbox mismatch');
          return;
        }
        const allow = msg.allow.filter(isHex64);
        await this.state.storage.put('allow', allow);
        for (const other of this.state.getWebSockets('pc')) {
          if (other !== ws) try { other.close(4000, 'replaced'); } catch { /* ignore */ }
        }
        ws.serializeAttachment({ role: 'pc', registered: true });
        ws.send(JSON.stringify({ t: 'ready' }));
        return;
      }

      if (isText) {
        let msg;
        try { msg = JSON.parse(data); } catch { return; }
        if (!msg || typeof msg !== 'object') return;
        if (msg.t === 'allow' && Array.isArray(msg.allow)) {
          const allow = msg.allow.filter(isHex64);
          await this.state.storage.put('allow', allow);
          const allowSet = new Set(allow);
          for (const pws of this.state.getWebSockets('phone')) {
            const pa = pws.deserializeAttachment();
            if (pa?.authed && !allowSet.has(pa.authHash)) {
              try { pws.close(4403, 'revoked'); } catch { /* ignore */ }
            }
          }
        } else if (msg.t === 'msg' && Number.isInteger(msg.conn) && typeof msg.data === 'string') {
          this.getPhoneSocket(msg.conn)?.send(msg.data);
        } else if (msg.t === 'kick' && Number.isInteger(msg.conn)) {
          try { this.getPhoneSocket(msg.conn)?.close(4403, 'kicked'); } catch { /* ignore */ }
        }
        return;
      }

      const bytes = new Uint8Array(data);
      if (bytes.length < 3) return;
      const cid = (bytes[0] << 8) | bytes[1];
      this.getPhoneSocket(cid)?.send(bytes.subarray(2));
      return;
    }

    // Phone message
    const pc = this.getPcSocket();
    if (!pc) { ws.close(4503, 'pc offline'); return; }

    if (!att.authed) {
      if (!isText) { ws.close(4401, 'auth first'); return; }
      let msg;
      try { msg = JSON.parse(data); } catch { ws.close(4400, 'bad json'); return; }
      if (!msg || typeof msg !== 'object') { ws.close(4400, 'bad json'); return; }
      if (msg.t !== 'auth' || !isHex64(msg.key)) { ws.close(4401, 'bad auth'); return; }
      const h = await sha256Hex(msg.key);
      const allow = (await this.state.storage.get('allow')) || [];
      if (!allow.includes(h)) { ws.close(4403, 'forbidden'); return; }
      // Finding 2: cap connections per phone, evicting that phone's oldest, so one phone (or one being removed,
      // still holding sockets) can't use up the places of the others.
      const mine = [];
      for (const pws of this.state.getWebSockets('phone')) { const pa = pws.deserializeAttachment(); if (pa?.authed && pa.authHash === h) mine.push([pa.connId || 0, pws]); }
      if (mine.length >= PER_PHONE) { mine.sort((a, b) => a[0] - b[0]); try { mine[0][1].close(4429, 'replaced by a newer connection'); } catch { /* ignore */ } }
      let nextConn = (await this.state.storage.get('nextConn')) || 1;
      const connId = nextConn;
      nextConn = nextConn >= 0xffff ? 1 : nextConn + 1;
      await this.state.storage.put('nextConn', nextConn);
      ws.serializeAttachment({ role: 'phone', authed: true, connId, authHash: h });
      pc.send(JSON.stringify({ t: 'open', conn: connId }));
      return;
    }

    if (isText) {
      pc.send(JSON.stringify({ t: 'msg', conn: att.connId, data }));
    } else {
      const bytes = new Uint8Array(data);
      const out = new Uint8Array(2 + bytes.length);
      out[0] = (att.connId >> 8) & 0xff;
      out[1] = att.connId & 0xff;
      out.set(bytes, 2);
      pc.send(out);
    }
  }

  async webSocketClose(ws) {
    this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    this.handleDisconnect(ws);
  }

  handleDisconnect(ws) {
    const att = ws.deserializeAttachment();
    if (!att) return;
    if (att.role === 'pc' && att.registered) {
      if (!this.getPcSocket()) {
        for (const pws of this.state.getWebSockets('phone')) {
          try { pws.close(4503, 'pc offline'); } catch { /* ignore */ }
        }
      }
    } else if (att.role === 'phone' && att.authed && att.connId) {
      try { this.getPcSocket()?.send(JSON.stringify({ t: 'close', conn: att.connId })); } catch { /* ignore */ }
    }
    this.armSweep(CLEANUP_MS).catch(() => {}); // an idle mailbox is swept so its stored secret doesn't linger
  }
}
