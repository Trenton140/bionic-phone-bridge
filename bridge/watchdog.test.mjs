// Tests for the B1 change-over watchdog: back up, confirm or restore, and above all keep key.pem across a rollback.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { armUpgrade, confirm, pending, check } from './watchdog.mjs';

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-'));
  const dataDir = path.join(root, 'data'); fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'key.pem'), 'PRIVATE-KEY-v1', { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'cert.pem'), 'CERT-v1');
  fs.writeFileSync(path.join(dataDir, 'machine.json'), JSON.stringify({ relay: 'old', relayOld: '' }));
  return { root, dataDir, backupDir: path.join(root, 'backup') };
}

test('a confirmed upgrade is kept: no restore, and the marker is cleared', () => {
  const { dataDir, backupDir } = scratch();
  armUpgrade({ dataDir, backupDir, deadlineMs: 1000, prevVersion: '4.8.1', now: 0 });
  assert.equal(pending(backupDir), true, 'armed and pending');
  // the new version writes a new key/relay, then a phone reaches it on the new relay
  fs.writeFileSync(path.join(dataDir, 'key.pem'), 'PRIVATE-KEY-v1', { mode: 0o600 }); // same key (identity() kept it)
  fs.writeFileSync(path.join(dataDir, 'machine.json'), JSON.stringify({ relay: 'new', relayOld: '' }));
  assert.equal(confirm(backupDir), true);
  assert.equal(pending(backupDir), false, 'no longer pending once confirmed');
  const r = check({ backupDir, now: 10_000 }); // well past the deadline, but confirmed
  assert.equal(r.restored, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'machine.json'))).relay, 'new', 'the new version is kept');
});

test('an unconfirmed upgrade past the deadline is rolled back, and key.pem is preserved', () => {
  const { dataDir, backupDir } = scratch();
  armUpgrade({ dataDir, backupDir, deadlineMs: 1000, prevVersion: '4.8.1', now: 0 });
  // the new version changes data but the phone never confirms
  fs.writeFileSync(path.join(dataDir, 'machine.json'), JSON.stringify({ relay: 'new', relayOld: 'old' }));
  fs.writeFileSync(path.join(dataDir, 'extra-new-file'), 'should be gone after rollback');
  let restarted = null;
  const r = check({ backupDir, now: 5000, restart: m => { restarted = m.prevVersion; } });
  assert.equal(r.restored, true);
  assert.equal(restarted, '4.8.1', 'the supervisor is asked to relaunch the restored version');
  assert.equal(fs.readFileSync(path.join(dataDir, 'key.pem'), 'utf8'), 'PRIVATE-KEY-v1', 'the private key survives the rollback (mailbox stays the same)');
  assert.equal((fs.statSync(path.join(dataDir, 'key.pem')).mode & 0o777), 0o600, 'key.pem keeps its 0600 mode');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'machine.json'))).relay, 'old', 'the old config is back');
  assert.equal(fs.existsSync(path.join(dataDir, 'extra-new-file')), false, 'files the new version added are gone');
});

test('a rollback sets aside data the new version wrote after the backup, instead of destroying it', () => {
  const { dataDir, backupDir } = scratch();
  armUpgrade({ dataDir, backupDir, deadlineMs: 1000, prevVersion: '4.8.1', now: 0 });
  // the new version runs and writes a new chat + a new pairing before the deadline, then never confirms
  fs.writeFileSync(path.join(dataDir, 'chats.json'), 'NEW CHAT written after the backup');
  fs.writeFileSync(path.join(dataDir, 'phones.json'), 'NEW PAIRING after the backup');
  const r = check({ backupDir, now: 5000 });
  assert.equal(r.restored, true);
  assert.ok(r.supersededTo && fs.existsSync(r.supersededTo), 'the newer data is kept, not destroyed');
  assert.equal(fs.readFileSync(path.join(r.supersededTo, 'data', 'chats.json'), 'utf8'), 'NEW CHAT written after the backup', 'the post-backup chat is recoverable');
  assert.equal(fs.readFileSync(path.join(r.supersededTo, 'data', 'phones.json'), 'utf8'), 'NEW PAIRING after the backup', 'the post-backup pairing is recoverable');
});

test('check before the deadline does nothing', () => {
  const { dataDir, backupDir } = scratch();
  armUpgrade({ dataDir, backupDir, deadlineMs: 1000, now: 0 });
  assert.equal(check({ backupDir, now: 500 }).restored, false);
  assert.equal(pending(backupDir), true, 'still pending, still watched');
});

test('with nothing pending, confirm and check are safe no-ops', () => {
  const { backupDir } = scratch();
  assert.equal(confirm(backupDir), false);
  assert.equal(check({ backupDir }).restored, false);
});
