// End-to-end encryption and stream multiplexing for remote connections through a blind relay.
// Both sides authenticate with the phone's token hash and the PC's certificate fingerprint,
// then negotiate fresh ephemeral P-256 ECDH keys per session with AES-256-GCM framing.
import crypto from 'node:crypto';

export const MUX = Object.freeze({
  REQ_HEAD: 1,
  REQ_BODY: 2,
  REQ_END: 3,
  RES_HEAD: 4,
  RES_BODY: 5,
  RES_END: 6,
  RST: 7,
  PING: 8,
  PONG: 9,
});

const DIR_P2C = Buffer.from('P2C\0', 'ascii');
const DIR_C2P = Buffer.from('C2P\0', 'ascii');
const TAG_LEN = 16;

const sha256Hex = s => crypto.createHash('sha256').update(s).digest('hex');
const hmacHex = (key, data) => crypto.createHmac('sha256', Buffer.from(key, 'utf8')).update(data).digest('hex');
const timingSafeEq = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
};

export const mailboxOf = pcId => sha256Hex(`bionic-mailbox-v1|${pcId}`);
// v2: the mailbox is derived from the PC's private relay secret, not its public fingerprint, so the relay can
// prove ownership by re-hashing the secret on every register (no stored secret, no sweep-then-takeover window).
export const mailboxV2Of = pcSecret => sha256Hex(`bionic-mailbox-v2|${pcSecret}`);
export const relayKeyOf = (tokenHash, pcId) => hmacHex(tokenHash, `bionic-relay-auth-v1|${pcId}`);
export const relayAuthHash = (tokenHash, pcId) => sha256Hex(relayKeyOf(tokenHash, pcId));

function deriveKeys(sharedSecret, tokenHash, nonceP, nonceC, pcId) {
  const ikm = Buffer.concat([sharedSecret, Buffer.from(tokenHash, 'utf8')]);
  const salt = Buffer.concat([nonceP, nonceC]);
  const info = Buffer.from(`bionic-phone-e2ee-v1|${pcId}`, 'utf8');
  const okm = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 64));
  return {
    keyP2C: okm.subarray(0, 32),
    keyC2P: okm.subarray(32, 64),
  };
}

function makeIv(dir, seq) {
  const iv = Buffer.allocUnsafe(12);
  dir.copy(iv, 0);
  iv.writeBigUInt64BE(BigInt(seq), 4);
  return iv;
}

function makeSession(sendKey, sendDir, recvKey, recvDir) {
  let sendSeq = 0;
  let recvSeq = 0;
  return {
    encrypt(plaintext) {
      const data = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext);
      const seq = ++sendSeq;
      if (seq > 0xffffffff) throw new Error('sequence exhausted');
      const aad = Buffer.allocUnsafe(4);
      aad.writeUInt32BE(seq, 0);
      const cipher = crypto.createCipheriv('aes-256-gcm', sendKey, makeIv(sendDir, seq));
      cipher.setAAD(aad);
      const enc = Buffer.concat([cipher.update(data), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([aad, enc, tag]);
    },
    decrypt(frame) {
      const buf = Buffer.isBuffer(frame) ? frame : Buffer.from(frame);
      if (buf.length < 4 + TAG_LEN) throw new Error('frame too short');
      const seq = buf.readUInt32BE(0);
      if (seq !== recvSeq + 1) throw new Error('bad sequence');
      const aad = buf.subarray(0, 4);
      const enc = buf.subarray(4, buf.length - TAG_LEN);
      const tag = buf.subarray(buf.length - TAG_LEN);
      const decipher = crypto.createDecipheriv('aes-256-gcm', recvKey, makeIv(recvDir, seq));
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(enc), decipher.final()]);
      recvSeq = seq;
      return plain;
    },
  };
}

function isUncompressedP256(buf) {
  return Buffer.isBuffer(buf) && buf.length === 65 && buf[0] === 0x04;
}

export function createPhoneHello(pcId, tokenHash) {
  const ecdh = crypto.createECDH('prime256v1');
  const pub = ecdh.generateKeys();
  const nonce = crypto.randomBytes(16);
  const auth = hmacHex(tokenHash, `p2c|${pcId}|${pub.toString('hex')}|${nonce.toString('hex')}`);
  return {
    hello: { t: 'hello', pub: pub.toString('base64'), nonce: nonce.toString('hex'), auth },
    state: { ecdh, pub, nonce },
  };
}

export function acceptPhoneHello(pcId, phones, hello) {
  if (!hello || hello.t !== 'hello' || typeof hello.pub !== 'string' || typeof hello.nonce !== 'string' || typeof hello.auth !== 'string') return null;
  if (!/^[a-f0-9]{32}$/.test(hello.nonce) || !/^[a-f0-9]{64}$/.test(hello.auth)) return null;
  const pubP = Buffer.from(hello.pub, 'base64');
  if (!isUncompressedP256(pubP)) return null;
  const nonceP = Buffer.from(hello.nonce, 'hex');
  const expectedMsg = `p2c|${pcId}|${pubP.toString('hex')}|${hello.nonce}`;
  let matched = null;
  for (const p of phones) {
    if (typeof p?.hash !== 'string' || !/^[a-f0-9]{64}$/.test(p.hash)) continue;
    const expected = hmacHex(p.hash, expectedMsg);
    if (timingSafeEq(hello.auth, expected)) matched = p;
  }
  if (!matched) return null;
  const ecdh = crypto.createECDH('prime256v1');
  const pubC = ecdh.generateKeys();
  let shared;
  try { shared = ecdh.computeSecret(pubP); } catch { return null; }
  const nonceC = crypto.randomBytes(16);
  const auth = hmacHex(matched.hash, `c2p|${pcId}|${pubP.toString('hex')}|${pubC.toString('hex')}|${hello.nonce}|${nonceC.toString('hex')}`);
  const { keyP2C, keyC2P } = deriveKeys(shared, matched.hash, nonceP, nonceC, pcId);
  return {
    phone: matched,
    welcome: { t: 'welcome', pub: pubC.toString('base64'), nonce: nonceC.toString('hex'), auth },
    session: makeSession(keyC2P, DIR_C2P, keyP2C, DIR_P2C),
  };
}

export function finishPhoneHandshake(pcId, tokenHash, state, welcome) {
  if (!welcome || welcome.t !== 'welcome' || typeof welcome.pub !== 'string' || typeof welcome.nonce !== 'string' || typeof welcome.auth !== 'string') {
    throw new Error('bad welcome');
  }
  if (!/^[a-f0-9]{32}$/.test(welcome.nonce) || !/^[a-f0-9]{64}$/.test(welcome.auth)) {
    throw new Error('bad welcome format');
  }
  const pubC = Buffer.from(welcome.pub, 'base64');
  if (!isUncompressedP256(pubC)) throw new Error('bad server key');
  const expected = hmacHex(tokenHash, `c2p|${pcId}|${state.pub.toString('hex')}|${pubC.toString('hex')}|${state.nonce.toString('hex')}|${welcome.nonce}`);
  if (!timingSafeEq(welcome.auth, expected)) throw new Error('bad server auth');
  const shared = state.ecdh.computeSecret(pubC);
  const nonceC = Buffer.from(welcome.nonce, 'hex');
  const { keyP2C, keyC2P } = deriveKeys(shared, tokenHash, state.nonce, nonceC, pcId);
  return makeSession(keyP2C, DIR_P2C, keyC2P, DIR_C2P);
}

export function encodeMux(type, streamId, payload) {
  const body = payload ? (Buffer.isBuffer(payload) ? payload : Buffer.from(payload)) : Buffer.alloc(0);
  const out = Buffer.allocUnsafe(5 + body.length);
  out.writeUInt8(type, 0);
  out.writeUInt32BE(streamId >>> 0, 1);
  if (body.length) body.copy(out, 5);
  return out;
}

export function decodeMux(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length < 5) throw new Error('mux frame too short');
  return {
    type: b.readUInt8(0),
    streamId: b.readUInt32BE(1),
    payload: b.subarray(5),
  };
}
