import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-cert-test-'));
process.env.BIONIC_PHONE_DATA = tmp;
const { makeCertificate, identity } = await import('./cert.mjs');

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('makeCertificate returns a matching self-signed EC keypair and cert', () => {
  const { key, cert } = makeCertificate('test-pc', 2);
  const x509 = new crypto.X509Certificate(cert);
  assert.equal(x509.checkPrivateKey(crypto.createPrivateKey(key)), true);
  assert.match(x509.subject, /CN=test-pc/);
});

test('identity persists and returns a consistent SHA-256 fingerprint', () => {
  const first = identity();
  const second = identity();
  assert.match(first.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(first.fingerprint, second.fingerprint);
});
