// Outbound E2EE tunnel client from this bridge to a blind relay.
// Opens a single outbound WebSocket, registers the PC mailbox and allowed phone auth hashes,
// and demultiplexes end-to-end encrypted HTTP/SSE streams to the local bridge HTTPS server.
import {
  MUX,
  acceptPhoneHello,
  decodeMux,
  encodeMux,
  mailboxV2Of,
  relayAuthHash,
} from './e2ee.mjs';

const WINDOW = 2 * 1024 * 1024; // how much may be under way to one phone before a large answer waits
const ASK_EVERY = 256 * 1024; // and how often the phone is asked whether it all arrived

export function createTunnel({
  relayUrl,
  pcId,
  pcSecret,
  mailbox,
  getPhones,
  dispatch,
  onState = () => {},
  wsFactory = url => new WebSocket(url),
}) {
  // B1: the mailbox is derived from the PC's secret (v2), so the relay can prove we own it. pcId still keys the phone
  // auth and E2EE below; only the relay address changes. The phone learns this mailbox from /api/ping, never computes it.
  // A caller may pass an explicit mailbox (e.g. the old fingerprint-derived v1 mailbox) to serve an old relay in parallel.
  const mb = mailbox || mailboxV2Of(pcSecret);
  const endpoint = `${relayUrl.replace(/\/+$/, '')}/v1/pc/${mb}`;
  let ws = null;
  let closed = false;
  let retryTimer = null;
  let backoff = 2000;
  let state = 'connecting';
  const conns = new Map(); // connId -> { phone, session, streams: Map<streamId, { pushBody, endBody, abort }> }

  const setState = s => { if (state !== s) { state = s; onState(s); } };
  const allowList = () => getPhones()
    .filter(p => typeof p?.hash === 'string' && /^[a-f0-9]{64}$/.test(p.hash))
    .map(p => relayAuthHash(p.hash, pcId));

  const sendControl = obj => {
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify(obj)); } catch { /* closing */ }
    }
  };

  const sendEncrypted = (connId, c, plaintext) => {
    if (!ws || ws.readyState !== 1) return;
    const frame = c.session.encrypt(plaintext);
    const out = Buffer.allocUnsafe(2 + frame.length);
    out.writeUInt16BE(connId, 0);
    frame.copy(out, 2);
    try { ws.send(out); } catch { /* closing */ }
  };

  // A file is read from the disk much faster than a phone far away can take it. Without this, all of it would pile up in memory, here and at
  // the relay. Every version of the app answers a PING once it has read everything before it, so that tells how much really arrived.
  // For one that never answers, only what still waits on this PC counts.
  const full = c => (ws?.bufferedAmount ?? 0) > WINDOW || c.answers && c.out - c.arrived > WINDOW;
  const sentTo = (connId, c, n) => {
    c.out += n;
    if (c.out - c.askedAt < ASK_EVERY) return;
    c.askedAt = c.out; c.asks.set(c.ask = c.ask % 0x7fffffff + 1, c.out);
    if (c.asks.size > 1000) c.asks.delete(c.asks.keys().next().value);
    sendEncrypted(connId, c, encodeMux(MUX.PING, c.ask));
  };

  const dropConn = connId => {
    const c = conns.get(connId);
    if (!c) return;
    conns.delete(connId);
    for (const s of c.streams.values()) s.abort?.();
    c.streams.clear();
  };

  const handleMux = (connId, c, plaintext) => {
    let f;
    try { f = decodeMux(plaintext); } catch { return; }
    const { type, streamId, payload } = f;
    if (type === MUX.PING) {
      sendEncrypted(connId, c, encodeMux(MUX.PONG, streamId, payload));
      return;
    }
    if (type === MUX.PONG) {
      const n = c.asks.get(streamId);
      if (n != null) { c.asks.delete(streamId); c.answers = true; c.arrived = Math.max(c.arrived, n); }
      return;
    }
    if (type === MUX.RST) {
      const s = c.streams.get(streamId);
      if (s) { c.streams.delete(streamId); s.abort?.(); }
      return;
    }
    if (type === MUX.REQ_HEAD) {
      if (c.streams.size >= 128) { sendEncrypted(connId, c, encodeMux(MUX.RST, streamId)); return; } // one phone connection can't open unlimited streams
      let meta;
      try { meta = JSON.parse(payload.toString('utf8')); } catch { return; }
      if (!meta || typeof meta !== 'object') return;
      const method = typeof meta?.method === 'string' ? meta.method.toUpperCase() : 'GET';
      const reqPath = typeof meta?.path === 'string' ? meta.path : '/';
      if (!reqPath.startsWith('/') || reqPath.startsWith('/pair/')) {
        sendEncrypted(connId, c, encodeMux(MUX.RES_HEAD, streamId, JSON.stringify({ status: 403, headers: { 'content-type': 'application/json' } })));
        sendEncrypted(connId, c, encodeMux(MUX.RES_BODY, streamId, Buffer.from('{"error":"closed"}')));
        sendEncrypted(connId, c, encodeMux(MUX.RES_END, streamId));
        return;
      }
      const reqHeaders = {};
      if (meta.headers && typeof meta.headers === 'object') {
        for (const [k, v] of Object.entries(meta.headers)) {
          if (typeof v === 'string') reqHeaders[k.toLowerCase()] = v;
        }
      }
      let aborted = false, mine = 0;
      const bodyChunks = [];
      let bodyWaiters = [];
      let bodyEnded = false;
      const stream = {
        pushBody(chunk) {
          if (aborted || bodyEnded) return;
          if (bodyWaiters.length) bodyWaiters.shift()(chunk);
          else bodyChunks.push(chunk);
        },
        endBody() {
          if (bodyEnded) return;
          bodyEnded = true;
          while (bodyWaiters.length) bodyWaiters.shift()(null);
        },
        abort() {
          if (aborted) return;
          aborted = true;
          stream.endBody();
          onAbort?.();
        },
      };
      let onAbort = null;
      c.streams.set(streamId, stream);

      const sink = {
        get aborted() { return aborted; },
        onAbort(fn) { onAbort = fn; if (aborted) fn(); },
        head(status, headers) {
          if (aborted) return;
          sendEncrypted(connId, c, encodeMux(MUX.RES_HEAD, streamId, JSON.stringify({ status, headers })));
        },
        /** Gives false when the phone can't keep up: then wait for drained() before the next piece. Small answers never wait. */
        write(chunk) {
          if (aborted || !chunk?.length) return true;
          const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          for (let off = 0; off < b.length; off += 32768) {
            if (aborted) return true;
            const part = b.subarray(off, Math.min(b.length, off + 32768));
            sendEncrypted(connId, c, encodeMux(MUX.RES_BODY, streamId, part));
            sentTo(connId, c, part.length);
          }
          mine += b.length;
          return mine < ASK_EVERY || !full(c);
        },
        async drained() { while (!aborted && conns.get(connId) === c && full(c)) await new Promise(ok => setTimeout(ok, 20)); },
        end() {
          if (aborted) return;
          c.streams.delete(streamId);
          sendEncrypted(connId, c, encodeMux(MUX.RES_END, streamId));
        },
      };

      const readBodyChunk = () => {
        if (bodyChunks.length) return Promise.resolve(bodyChunks.shift());
        if (bodyEnded) return Promise.resolve(null);
        return new Promise(ok => bodyWaiters.push(ok));
      };

      Promise.resolve().then(() => dispatch({ method, path: reqPath, headers: reqHeaders, readBodyChunk }, c.phone, sink)).catch(() => {
        if (!aborted) {
          try {
            sink.head(502, { 'content-type': 'application/json' });
            sink.write(Buffer.from('{"error":"tunnel"}'));
            sink.end();
          } catch { /* ignore */ }
        }
      });
      return;
    }
    if (type === MUX.REQ_BODY) {
      c.streams.get(streamId)?.pushBody(payload);
    } else if (type === MUX.REQ_END) {
      c.streams.get(streamId)?.endBody();
    }
  };

  const handleText = raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'ready') {
      backoff = 2000;
      setState('connected');
      return;
    }
    if (msg.t === 'open') return;
    if (msg.t === 'close' && Number.isInteger(msg.conn)) {
      dropConn(msg.conn);
      return;
    }
    if (msg.t === 'msg' && Number.isInteger(msg.conn) && typeof msg.data === 'string') {
      if (conns.has(msg.conn)) return; // already established
      let hello;
      try { hello = JSON.parse(msg.data); } catch { sendControl({ t: 'kick', conn: msg.conn }); return; }
      const accepted = acceptPhoneHello(pcId, getPhones(), hello);
      if (!accepted) {
        sendControl({ t: 'kick', conn: msg.conn });
        return;
      }
      conns.set(msg.conn, { phone: accepted.phone, session: accepted.session, streams: new Map(), out: 0, arrived: 0, askedAt: 0, ask: 0, asks: new Map(), answers: false });
      sendControl({ t: 'msg', conn: msg.conn, data: JSON.stringify(accepted.welcome) });
    }
  };

  const handleBinary = raw => {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    if (buf.length < 3) return;
    const connId = buf.readUInt16BE(0);
    const c = conns.get(connId);
    if (!c) { sendControl({ t: 'kick', conn: connId }); return; }
    let plain;
    try { plain = c.session.decrypt(buf.subarray(2)); } catch {
      dropConn(connId);
      sendControl({ t: 'kick', conn: connId });
      return;
    }
    try { handleMux(connId, c, plain); } catch { dropConn(connId); sendControl({ t: 'kick', conn: connId }); }
  };

  const scheduleReconnect = () => {
    if (closed) return;
    setState('offline');
    clearTimeout(retryTimer);
    retryTimer = setTimeout(open, backoff);
    retryTimer.unref?.();
    backoff = Math.min(30000, Math.round(backoff * 1.8));
  };

  const open = () => {
    if (closed) return;
    setState('connecting');
    let socket;
    try { socket = wsFactory(endpoint); } catch { scheduleReconnect(); return; }
    ws = socket;
    if ('binaryType' in socket) socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      if (ws !== socket) return;
      sendControl({ t: 'register', secret: pcSecret, allow: allowList() });
    };
    socket.onmessage = ev => {
      if (ws !== socket) return;
      try {
        if (typeof ev.data === 'string') handleText(ev.data);
        else if (ev.data instanceof ArrayBuffer) handleBinary(Buffer.from(ev.data));
        else if (ArrayBuffer.isView(ev.data)) handleBinary(Buffer.from(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength));
      } catch (e) { console.error('relay frame', e.message); }
    };
    const onDown = () => {
      if (ws !== socket) return;
      ws = null;
      for (const cid of [...conns.keys()]) dropConn(cid);
      scheduleReconnect();
    };
    socket.onclose = onDown;
    socket.onerror = () => { try { socket.close(); } catch { /* ignore */ } };
  };

  open();

  return {
    get state() { return state; },
    syncPhones() {
      const currentIds = new Set(getPhones().map(p => p.id));
      for (const [cid, c] of [...conns]) {
        if (!currentIds.has(c.phone.id)) {
          dropConn(cid);
          sendControl({ t: 'kick', conn: cid });
        }
      }
      sendControl({ t: 'allow', allow: allowList() });
    },
    close() {
      closed = true;
      clearTimeout(retryTimer);
      for (const cid of [...conns.keys()]) dropConn(cid);
      const cur = ws;
      ws = null;
      try { cur?.close(); } catch { /* ignore */ }
      setState('off');
    },
  };
}
