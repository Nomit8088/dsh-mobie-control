import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { FixedOwnerDomain } from '../src/platform-fixed-owner.ts';

function claim(parent, id) {
  return { hostId: 'host-' + id, platformId: 'platform', ownerId: 'owner-' + id,
    authorityPath: join(parent, 'bridge-' + id, 'authority.json'), operationId: 'op-' + id };
}
function domainFiles(parent, root) {
  return [join(root, '.cetus-fixed-owner.v1'),
    join(parent, readdirSync(parent).find(name => name.startsWith('.cetus-domain-')))];
}
function rewriteDomain(path, domain) {
  const db = new DatabaseSync(path);
  try { db.prepare('UPDATE owner SET domain=?').run(domain); } finally { db.close(); }
}
/** The identity an older build wrote: it hashed st_dev too. Default: a nearby
 * mount id so only the device number differs. */
function legacyId(root, overrides = {}) {
  const st = statSync(root, { bigint: true });
  return createHash('sha256').update(JSON.stringify([
    String(overrides.dev ?? (st.dev ^ 1n)), String(overrides.ino ?? st.ino), String(overrides.birthtimeNs ?? st.birthtimeNs),
  ])).digest('hex');
}
function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'dsh-fixed-owner-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, 'sessions');
  mkdirSync(root);
  return { parent, root, domain: new FixedOwnerDomain(root), expected: claim(parent, '1') };
}

if (process.argv[2] === '--contend') {
  const [, , , parent, id, action] = process.argv;
  const domain = new FixedOwnerDomain(join(parent, 'sessions'));
  writeFileSync(join(parent, 'ready-' + id), '');
  const until = Date.now() + 6000;
  while (!existsSync(join(parent, 'go'))) {
    if (Date.now() > until) throw new Error('barrier timed out');
    await delay(10);
  }
  try {
    if (action === 'claim') domain.claim(claim(parent, id));
    else domain.advance(claim(parent, '1'), 0, Number(id));
  } catch (error) {
    if (!/fixed-owner\/|EEXIST|database is locked/.test(error.message)) throw error;
    process.exitCode = 3;
  }
} else {
  for (const action of ['claim', 'advance']) {
    test(`independent processes racing to ${action} have exactly one winner`, async t => {
      const { parent, root, domain, expected } = fixture(t);
      if (action === 'advance') domain.claim(expected);
      const children = ['1', '2'].map(id => spawn(process.execPath,
        [fileURLToPath(import.meta.url), '--contend', parent, id, action], { stdio: 'inherit', timeout: 10000 }));
      const exits = Promise.all(children.map(child => once(child, 'exit').then(([code]) => code)));
      try {
        const until = Date.now() + 6000;
        while (!['1', '2'].every(id => existsSync(join(parent, 'ready-' + id)))) {
          assert.ok(Date.now() < until, 'both contenders reached the barrier');
          await delay(10);
        }
        writeFileSync(join(parent, 'go'), '');
        const codes = await exits;
        assert.deepEqual([...codes].sort(), [0, 3]);
        const winner = String(codes.indexOf(0) + 1);
        const reboot = new FixedOwnerDomain(root);
        if (action === 'claim') {
          assert.deepEqual(reboot.read(), claim(parent, winner));
          assert.throws(() => reboot.claim(claim(parent, winner === '1' ? '2' : '1')));
        } else assert.equal(reboot.floor(expected), Number(winner));
      } finally {
        for (const child of children) if (child.exitCode === null) child.kill();
        await exits;
      }
    });
  }

  test('read before enrollment leaves history and its parent unchanged', t => {
    const { parent, root, domain } = fixture(t);
    assert.equal(domain.read(), undefined);
    assert.deepEqual(readdirSync(parent), ['sessions']);
    assert.deepEqual(readdirSync(root), []);
  });

  test('the physical domain pins every claim field across reboots', t => {
    const { root, domain, expected } = fixture(t);
    domain.claim(expected);
    new FixedOwnerDomain(root).claim(expected);
    for (const key of Object.keys(expected)) {
      const other = { ...expected, [key]: expected[key] + '-other' };
      assert.throws(() => new FixedOwnerDomain(root).claim(other), /claim-mismatch/);
    }
    domain.advance(expected, 0, 12);
    assert.equal(new FixedOwnerDomain(root).floor(expected), 12);
    assert.throws(() => domain.advance(expected, 0, 11), /generation-conflict/);
  });

  test('same-process high-water detects paired restore; cold local reads require the central floor', t => {
    const { parent, root, domain, expected } = fixture(t);
    domain.claim(expected);
    const files = [join(root, '.cetus-fixed-owner.v1'), join(parent, readdirSync(parent).find(name => name.startsWith('.cetus-domain-')))];
    const backup = files.map(path => readFileSync(path));
    domain.advance(expected, 0, 7);
    files.forEach((path, i) => writeFileSync(path, backup[i]));
    assert.throws(() => domain.read(), /invalid-record/);
    assert.equal(new FixedOwnerDomain(root).floor(expected), 0);
    files.forEach(path => rmSync(path));
    assert.throws(() => domain.read(), /missing-record/);
    assert.equal(new FixedOwnerDomain(root).read(), undefined);
  });

  for (const changed of ['marker', 'anchor']) {
    test(`restarting with a restored or deleted ${changed} blocks re-enrollment`, t => {
      const { parent, root, domain, expected } = fixture(t);
      domain.claim(expected);
      const path = changed === 'marker' ? join(root, '.cetus-fixed-owner.v1') : join(parent, readdirSync(parent).find(name => name.startsWith('.cetus-domain-')));
      const backup = readFileSync(path);
      domain.advance(expected, 0, 5);
      writeFileSync(path, backup);
      assert.throws(() => new FixedOwnerDomain(root).read(), /record-mismatch/);
      rmSync(path);
      const reboot = new FixedOwnerDomain(root);
      assert.throws(() => reboot.read(), /missing-record/);
      assert.throws(() => reboot.claim(expected), /missing-record/);
      assert.equal(existsSync(path), false);
    });
  }

  test('a claim enrolled under a legacy mount id is adopted and keeps working', t => {
    const { parent, root, domain, expected } = fixture(t);
    domain.claim(expected);
    const legacy = legacyId(root);
    for (const path of domainFiles(parent, root)) rewriteDomain(path, legacy);
    const reboot = new FixedOwnerDomain(root);
    assert.deepEqual(reboot.read(), expected);
    assert.equal(reboot.domainId, legacy);
    reboot.advance(expected, 0, 4);
    const again = new FixedOwnerDomain(root);
    assert.equal(again.read().ownerId, expected.ownerId);
    assert.equal(again.domainId, legacy);
    assert.equal(again.floor(expected), 4);
  });

  test('a legacy id for a different inode or a distant device still fails closed', t => {
    const { parent, root, domain, expected } = fixture(t);
    domain.claim(expected);
    const files = domainFiles(parent, root);
    const st = statSync(root, { bigint: true });

    for (const path of files) rewriteDomain(path, legacyId(root, { ino: st.ino + 1n }));
    assert.throws(() => new FixedOwnerDomain(root).read(), /invalid-record/);

    for (const path of files) rewriteDomain(path, legacyId(root, { dev: st.dev + 0x20000n }));
    assert.throws(() => new FixedOwnerDomain(root).read(), /invalid-record/);
  });
}
