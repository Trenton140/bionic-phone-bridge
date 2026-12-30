// Makes the bridge's own certificate, so nothing else has to be installed for it. The phone remembers exactly this one when it pairs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.mjs';

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts), n = body.length;
  const size = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const seq = (...p) => der(0x30, ...p), oid = hex => der(0x06, Buffer.from(hex, 'hex'));
const time = d => der(0x18, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'));
export function makeCertificate(name = 'bionic-phone', years = 20) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signedBy = seq(oid('2a8648ce3d040302')); // ECDSA with SHA-256
  const who = seq(der(0x31, seq(oid('550403'), der(0x0c, Buffer.from(name)))));
  const serial = crypto.randomBytes(16); serial[0] = serial[0] & 0x7f | 0x40;
  const from = new Date(Date.now() - 2 * 864e5), to = new Date(from); to.setUTCFullYear(to.getUTCFullYear() + years); // two days back, for a phone whose clock is behind
  const body = seq(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), signedBy, who, seq(time(from), time(to)), who, publicKey.export({ type: 'spki', format: 'der' }));
  const sign = crypto.sign('sha256', body, privateKey);
  const cert = seq(body, signedBy, der(0x03, Buffer.from([0]), sign));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n` };
}
export function identity() {
  const keyFile = path.join(dataDir, 'key.pem'), certFile = path.join(dataDir, 'cert.pem');
  let key, cert;
  try { key = fs.readFileSync(keyFile, 'utf8'); cert = fs.readFileSync(certFile, 'utf8'); if (!new crypto.X509Certificate(cert).checkPrivateKey(crypto.createPrivateKey(key))) throw new Error('not a pair'); } catch {
    ({ key, cert } = makeCertificate());
    fs.writeFileSync(keyFile, key, { mode: 0o600 }); fs.writeFileSync(certFile, cert);
  }
  return { key, cert, fingerprint: crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('hex') };
}
