// Zero-dependency blind E2EE relay server (Node.js 24 built-in http + crypto).
// It never sees pairing tokens, chats, files, or keys: it checks SHA-256 hashes of
// derived relay capability tokens and forwards opaque WebSocket frames between PC and phone.
import crypto from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const isMailbox = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const sha256Hex = s => crypto.createHash('sha256').update(s).digest('hex');
const safeEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

function encodeWsFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let head;
  if (data.length < 126) {
    head = Buffer.allocUnsafe(2);
    head[1] = data.length;
  } else if (data.length < 65536) {
    head = Buffer.allocUnsafe(4);
    head[1] = 126;
    head.writeUInt16BE(data.length, 2);
  } else {
    head = Buffer.allocUnsafe(10);
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(data.length), 2);
  }
  head[0] = 0x80 | (opcode & 0x0f);
  return Buffer.concat([head, data]);
}

function makeWsConn(socket, headBuf, maxFrame, onMessage, onClose) {
  // maxFrame may be a number or a getter, so the limit can be tightened before sign-in (B4) and raised afterwards.
  const capOf = () => (typeof maxFrame === 'function' ? maxFrame() : maxFrame);
  let buf = headBuf && headBuf.length ? Buffer.from(headBuf) : Buffer.alloc(0);
  let closed = false;
  let alive = true; // any byte from the peer (data, ping or pong) proves it is still there; the heartbeat reaps the rest
  let fragOp = 0;
  let fragParts = [];
  let fragLen = 0;

  const close = (code = 1000, reason = '') => {
    if (closed) return;
    closed = true;
    try {
      const r = Buffer.from(reason, 'utf8').subarray(0, 100);
      const p = Buffer.allocUnsafe(2 + r.length);
      p.writeUInt16BE(code, 0);
      r.copy(p, 2);
      socket.end(encodeWsFrame(0x8, p));
    } catch { /* already gone */ }
    setTimeout(() => socket.destroy(), 250).unref?.();
    onClose?.();
  };

  const send = (opcode, data) => {
    if (closed || socket.destroyed) return;
    try { socket.write(encodeWsFrame(opcode, data)); } catch { close(1011); }
  };

  const sendText = str => send(0x1, Buffer.from(str, 'utf8'));
  const sendBinary = b => send(0x2, b);

  const drain = () => {
    while (!closed) {
      if (buf.length < 2) return;
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (!masked) return close(1002, 'mask required');
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(capOf())) return close(1009, 'too big');
        len = Number(big);
        off = 10;
      }
      if (len > capOf()) return close(1009, 'too big');
      const total = off + 4 + len;
      if (buf.length < total) return;
      const mask = buf.subarray(off, off + 4);
      const raw = Buffer.from(buf.subarray(off + 4, total));
      buf = buf.subarray(total);
      for (let i = 0; i < raw.length; i++) raw[i] ^= mask[i & 3];

      if (op === 0x8) return close(1000);
      if (op === 0x9) { send(0xA, raw); continue; }
      if (op === 0xA) continue;

      if (op === 0x0) {
        if (!fragOp) return close(1002, 'bad continuation');
        fragLen += raw.length;
        if (fragLen > capOf()) return close(1009, 'too big');
        fragParts.push(raw);
        if (fin) {
          const full = Buffer.concat(fragParts);
          const kind = fragOp;
          fragOp = 0; fragParts = []; fragLen = 0;
          deliver(kind === 0x1, full);
        }
      } else if (op === 0x1 || op === 0x2) {
        if (!fin) {
          fragOp = op;
          fragParts = [raw];
          fragLen = raw.length;
        } else {
          deliver(op === 0x1, raw);
        }
      } else {
        return close(1003, 'unsupported opcode');
      }
    }
  };

  const deliver = (isText, raw) => { try { onMessage(isText, raw); } catch { close(1011, 'handler error'); } }; // a bad message closes only this connection, never the process
  socket.on('data', chunk => {
    if (closed) return;
    alive = true;
    buf = Buffer.concat([buf, chunk]);
    drain();
  });
  socket.on('error', () => close(1011));
  socket.on('end', () => close(1000)); // a phone that hangs up without a WebSocket goodbye half-closes; free the slot instead of leaving it taken
  socket.on('close', () => {
    if (!closed) { closed = true; onClose?.(); }
  });

  if (buf.length) queueMicrotask(drain);
  // B6/finding 3: the heartbeat sends ping() each round after beat(); a peer that vanished without a goodbye
  // never sets alive again and is reaped, so a half-open socket can't keep its slot forever.
  return {
    sendText, sendBinary, close,
    ping: () => send(0x9, Buffer.alloc(0)),
    beat: () => { alive = false; },
    get alive() { return alive; },
    get closed() { return closed; },
  };
}

export function createRelay({ maxPhones = 32, perPhone = 3, maxFrame = 2 * 1024 * 1024, heartbeatMs = 30000, preAuthFrame = 4096, maxPending = 256, maxPendingPerAddr = 16, onFrame = null } = {}) {
  const boxes = new Map(); // mailbox -> { secret, pc, allow: Set<string>, nextConn, phones: Map<connId, { ws, authHash }> }

  const getBox = id => {
    let b = boxes.get(id);
    if (!b) {
      b = { secret: '', pc: null, allow: new Set(), nextConn: 1, phones: new Map() };
      boxes.set(id, b);
    }
    return b;
  };
  // B4: a mailbox entry is kept only while a PC or a phone holds it, so visits to made-up mailboxes leave nothing behind.
  const dropIfEmpty = id => { const b = boxes.get(id); if (b && (!b.pc || b.pc.closed) && b.phones.size === 0) boxes.delete(id); };

  // B4: bound connections accepted but not yet registered/authed, per source and in total, so made-up visits (each
  // holding a small buffer and, for a PC, an empty box for up to the auth timeout) can't pile up into a memory drain.
  let pendingTotal = 0;
  const pendingByAddr = new Map();
  const incPending = addr => { pendingTotal++; pendingByAddr.set(addr, (pendingByAddr.get(addr) || 0) + 1); };
  const decPending = addr => { pendingTotal = Math.max(0, pendingTotal - 1); const n = (pendingByAddr.get(addr) || 0) - 1; if (n > 0) pendingByAddr.set(addr, n); else pendingByAddr.delete(addr); };

  const server = http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url || '/', 'http://relay'); } catch { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"error":"bad request"}'); }
    if (req.method === 'GET' && url.pathname === '/health') {
      const body = JSON.stringify({ ok: true });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
      return res.end(body);
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"not found"}');
  });
  server.on('clientError', (err, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); } catch { try { socket.destroy(); } catch { /* ignore */ } } });

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => { try { socket.destroy(); } catch { /* ignore */ } }); // a reset during or after a refused upgrade must not end the process
    const reject = code => {
      try { socket.end(`HTTP/1.1 ${code} Rejected\r\nConnection: close\r\n\r\n`); } catch { socket.destroy(); }
    };
    const key = req.headers['sec-websocket-key'];
    let url;
    try { url = new URL(req.url || '/', 'http://relay'); } catch { return reject(400); }
    const m = /^\/v1\/(pc|phone)\/([a-f0-9]{64})$/.exec(url.pathname);
    if (!m || !key || !isMailbox(m[2])) return reject(404);
    const [, role, id] = m;
    const addr = socket.remoteAddress || '';
    // B4: refuse before the handshake when too many connections from this source, or in all, have yet to sign in.
    if (pendingTotal >= maxPending || (pendingByAddr.get(addr) || 0) >= maxPendingPerAddr) return reject(429);
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    if (role === 'pc') {
      const box = getBox(id); // a PC may open its box; it is dropped again if it never registers (dropIfEmpty)
      let registered = false, cap = preAuthFrame, counted = true;
      incPending(addr);
      const unpend = () => { if (counted) { counted = false; decPending(addr); } };
      const authTimer = setTimeout(() => { if (!registered) ws.close(4401, 'auth timeout'); }, 5000);
      authTimer.unref?.();

      const ws = makeWsConn(socket, head, () => cap, (isText, data) => {
        onFrame?.({ role: 'pc', mailbox: id, isText, data });
        if (!registered) {
          if (!isText) return ws.close(4401, 'register first');
          let msg;
          try { msg = JSON.parse(data.toString('utf8')); } catch { return ws.close(4400, 'bad json'); }
          if (!msg || typeof msg !== 'object') return ws.close(4400, 'bad json');
          if (msg.t !== 'register' || typeof msg.secret !== 'string' || !/^[a-f0-9]{64}$/.test(msg.secret) || !Array.isArray(msg.allow)) {
            return ws.close(4401, 'bad register');
          }
          // B1: ownership is proven, never stored. The mailbox in the URL must equal sha256("bionic-mailbox-v2|"+secret),
          // so only the PC that holds the secret can register here. An idle sweep no longer leaves a secret to take over.
          if (sha256Hex('bionic-mailbox-v2|' + msg.secret) !== id) return ws.close(4403, 'mailbox mismatch');
          box.secret = msg.secret;
          if (box.pc && box.pc !== ws) box.pc.close(4000, 'replaced');
          box.pc = ws;
          box.allow = new Set(msg.allow.filter(h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)));
          registered = true;
          cap = maxFrame; // a registered PC may now send full-size tunnelled frames
          unpend();
          clearTimeout(authTimer);
          ws.sendText(JSON.stringify({ t: 'ready' }));
          return;
        }
        if (isText) {
          let msg;
          try { msg = JSON.parse(data.toString('utf8')); } catch { return; }
          if (!msg || typeof msg !== 'object') return;
          if (msg.t === 'allow' && Array.isArray(msg.allow)) {
            box.allow = new Set(msg.allow.filter(h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)));
            for (const [cid, p] of [...box.phones]) {
              if (!box.allow.has(p.authHash)) {
                p.ws.close(4403, 'revoked');
                box.phones.delete(cid);
              }
            }
          } else if (msg.t === 'msg' && Number.isInteger(msg.conn) && typeof msg.data === 'string') {
            box.phones.get(msg.conn)?.ws.sendText(msg.data);
          } else if (msg.t === 'kick' && Number.isInteger(msg.conn)) {
            const p = box.phones.get(msg.conn);
            if (p) { p.ws.close(4403, 'kicked'); box.phones.delete(msg.conn); }
          }
          return;
        }
        // Binary envelope from PC: [2B connId][opaque E2EE frame]
        if (data.length < 3) return;
        const cid = data.readUInt16BE(0);
        const p = box.phones.get(cid);
        if (p) p.ws.sendBinary(data.subarray(2));
      }, () => {
        clearTimeout(authTimer);
        unpend();
        if (box.pc === ws) {
          box.pc = null;
          for (const [, p] of [...box.phones]) p.ws.close(4503, 'pc offline');
          box.phones.clear();
        }
        dropIfEmpty(id);
      });
    } else {
      const box = boxes.get(id); // B4: never create an entry for a phone; an unknown mailbox simply has no PC to reach
      if (!box || !box.pc || box.pc.closed) {
        const ws = makeWsConn(socket, head, preAuthFrame, () => {}, () => {});
        return ws.close(4503, 'pc offline');
      }
      if (box.phones.size >= maxPhones) {
        const ws = makeWsConn(socket, head, preAuthFrame, () => {}, () => {});
        return ws.close(4429, 'too many connections');
      }
      let authed = false, connId = 0, cap = preAuthFrame, counted = true;
      incPending(addr);
      const unpend = () => { if (counted) { counted = false; decPending(addr); } };
      const authTimer = setTimeout(() => { if (!authed) ws.close(4401, 'auth timeout'); }, 5000);
      authTimer.unref?.();

      const ws = makeWsConn(socket, head, () => cap, (isText, data) => {
        onFrame?.({ role: 'phone', mailbox: id, isText, data });
        if (!authed) {
          if (!isText) return ws.close(4401, 'auth first');
          let msg;
          try { msg = JSON.parse(data.toString('utf8')); } catch { return ws.close(4400, 'bad json'); }
          if (!msg || typeof msg !== 'object') return ws.close(4400, 'bad json');
          if (msg.t !== 'auth' || typeof msg.key !== 'string' || !/^[a-f0-9]{64}$/.test(msg.key)) {
            return ws.close(4401, 'bad auth');
          }
          const h = sha256Hex(msg.key);
          if (!box.allow.has(h) || !box.pc || box.pc.closed) return ws.close(4403, 'forbidden');
          authed = true;
          cap = maxFrame; // an authed phone may now send full-size tunnelled frames
          unpend();
          clearTimeout(authTimer);
          // Finding 2: cap connections per phone, evicting that phone's oldest, so one phone (or one being
          // removed, still holding sockets) can't use up the places of the others.
          let mine = 0, oldestId = 0, oldestWs = null;
          for (const [cid2, p2] of box.phones) if (p2.authHash === h) { mine++; if (!oldestId || cid2 < oldestId) { oldestId = cid2; oldestWs = p2.ws; } }
          if (mine >= perPhone) { oldestWs?.close(4429, 'replaced by a newer connection'); box.phones.delete(oldestId); }
          connId = box.nextConn++;
          if (box.nextConn > 0xffff) box.nextConn = 1;
          box.phones.set(connId, { ws, authHash: h });
          box.pc.sendText(JSON.stringify({ t: 'open', conn: connId }));
          return;
        }
        if (!box.pc || box.pc.closed) return ws.close(4503, 'pc offline');
        if (isText) {
          box.pc.sendText(JSON.stringify({ t: 'msg', conn: connId, data: data.toString('utf8') }));
        } else {
          const out = Buffer.allocUnsafe(2 + data.length);
          out.writeUInt16BE(connId, 0);
          data.copy(out, 2);
          box.pc.sendBinary(out);
        }
      }, () => {
        clearTimeout(authTimer);
        unpend();
        if (connId && box.phones.delete(connId) && box.pc && !box.pc.closed) {
          box.pc.sendText(JSON.stringify({ t: 'close', conn: connId }));
        }
        dropIfEmpty(id);
      });
    }
  });

  // Finding 3: a WebSocket ping each round; a connection that sent nothing back since the last round has gone
  // half-open and is closed, freeing its slot. Covers phones and the PC alike.
  const heartbeat = setInterval(() => {
    for (const b of boxes.values()) {
      const conns = b.pc ? [b.pc] : [];
      for (const p of b.phones.values()) conns.push(p.ws);
      for (const c of conns) {
        if (c.closed) continue;
        if (!c.alive) { c.close(4000, 'ping timeout'); continue; }
        c.beat();
        c.ping();
      }
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  return {
    server,
    listen: (port = 8790, host = '127.0.0.1') => new Promise((ok, no) => {
      server.once('error', no);
      server.listen(port, host, () => { server.off('error', no); ok(server.address()); });
    }),
    close: () => new Promise(ok => {
      clearInterval(heartbeat);
      for (const b of boxes.values()) {
        b.pc?.close(1001, 'shutdown');
        for (const p of b.phones.values()) p.ws.close(1001, 'shutdown');
      }
      boxes.clear();
      server.close(() => ok());
    }),
    stats: () => ({
      mailboxes: boxes.size,
      connectedPcs: [...boxes.values()].filter(b => b.pc && !b.pc.closed).length,
      connectedPhones: [...boxes.values()].reduce((n, b) => n + b.phones.size, 0),
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8790);
  const host = process.env.HOST || '0.0.0.0';
  const relay = createRelay();
  relay.listen(port, host).then(addr => {
    console.log(`Bionic Phone blind relay listening on ${addr.address}:${addr.port}`);
  });
}
