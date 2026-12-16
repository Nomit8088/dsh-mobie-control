import assert from 'node:assert/strict';
import { readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { SETUP_EVIDENCE_TTL } from '@dsh-mobile/protocol';
import { runSetup } from '../src/environment-setup-executor.ts';
import { commitSetupJournal, isSetupRunSealed, lockSetupRun, readSetupJournal, setupJournalPath } from '../src/environment-setup-journal.ts';
import { recoverSetupDelivery, verifySetupRunLocal, sealSetupRunLocal } from '../src/environment-setup-verification.ts';
import { setupFixture } from './fixtures/environment-setup-fixture.mjs';

const revision = '1'.repeat(64);
async function paused(t, clone = false) {
  const f = await setupFixture(t), r = f.run(), d = r.delivery;
  r.local.rootIdentity = f.ctx.mapping.roots.ext.identity;
  const answers = clone ? ['continue', 'continue', 'continue', 'offline'] : ['offline'];
  const result = await runSetup(d, f.deps(r, { answers }));
  assert.equal(result.report.state, 'paused');
  const deps = { ctx: f.ctx, journalDir: f.journalDir, localOwner: async () => d.accountId,
    inspectExecutor: async ({ runId, journalSeq, owners }) => {
      assert.equal(runId, d.runId);
      assert.equal(journalSeq, result.report.journalSeq);
      assert.ok(owners.some(o => o.pid === process.pid && o.token.startsWith(`${process.pid}:`)));
      return { executor: 'exited', descendants: 'exited' };
    } };
  const path = setupJournalPath(f.journalDir, d.runId);
  return { f, r, d, deps, path, verify: () => verifySetupRunLocal(d, deps, revision),
    seal: e => sealSetupRunLocal(d, deps, e, revision) };
}

test('owner inspection is read-only, durable fence blocks execute/cancel and survives a fresh inspection', async t => {
  const { f, r, d, deps, path, verify, seal } = await paused(t, true);
  const before = await readFile(path), calls = await f.calls(), claims = f.occupancy.claims;
  const names = await readdir(f.journalDir);
  const evidence = await verify();
  assert.equal(evidence.state, 'stopped-verified', JSON.stringify(evidence));
  assert.deepEqual(await readdir(f.journalDir), names);
  assert.deepEqual(await readFile(path), before);
  assert.equal(await sealSetupRunLocal(d, deps, evidence, '2'.repeat(64)), null);
  assert.equal(await seal({ ...evidence, evidenceId: 'a'.repeat(64) }), null);
  const result = await seal(evidence);
  assert.deepEqual(result, { runId: d.runId, hostId: d.recipe.hostId, instanceId: d.recipe.instanceId, revision,
    recipeDigest: d.recipeDigest, approvalId: r.approvalId, journalSeq: evidence.journalSeq, lockGeneration: 0,
    evidenceId: evidence.evidenceId, sealedAt: f.clock.now, conclusion: 'stopped-verified' });
  assert.equal(await isSetupRunSealed(f.journalDir, d.runId), true);
  assert.equal(await lockSetupRun(f.journalDir, d.runId), null);
  for (const phase of ['execute', 'cancel']) {
    const denied = await runSetup({ ...d, phase }, f.deps(r));
    assert.equal(denied.report, null);
    assert.equal(denied.reason, 'authority-changed');
  }
  const journal = await readSetupJournal(f.journalDir, d.runId);
  await assert.rejects(commitSetupJournal(f.journalDir, journal), /authority-changed/);
  assert.equal(f.occupancy.claims, claims);
  assert.deepEqual(await f.calls(), calls);
  assert.deepEqual(await readFile(path), before);
  f.clock.now += SETUP_EVIDENCE_TTL;
  assert.equal(await seal(evidence), null);
  const recovered = await recoverSetupDelivery(f.journalDir, d.runId);
  assert.equal(recovered?.phase, 'verify');
  assert.equal('signature' in recovered || 'deliverySeq' in recovered, false);
  const renewed = await verifySetupRunLocal(recovered, deps, revision);
  assert.equal(renewed.state, 'stopped-verified');
  assert.notEqual(renewed.evidenceId, evidence.evidenceId);
  assert.equal((await sealSetupRunLocal(recovered, deps, renewed, revision)).evidenceId, renewed.evidenceId);
  assert.equal(await lockSetupRun(f.journalDir, d.runId), null);
});

test('untrusted identity, unknown executor or descendants, and any claim including the same run retain occupancy', async t => {
  const { f, d, deps, verify, seal } = await paused(t);
  const evidence = await verify(), original = { ...deps };
  for (const patch of [
    { localOwner: async () => 'administrator' }, { localOwner: undefined }, { inspectExecutor: undefined },
    ...['executor', 'descendants'].flatMap(k => ['running', 'unknown'].map(v => ({
      inspectExecutor: async () => ({ executor: 'exited', descendants: 'exited', [k]: v }),
    }))),
  ]) {
    Object.assign(deps, original, patch);
    assert.equal((await verify()).state, 'blocked');
    assert.equal(await seal(evidence), null);
  }
  Object.assign(deps, original);
  const peek = f.occupancy.peek;
  for (const owner of [d.runId, 'another-run']) {
    f.occupancy.peek = async (resources, context) => {
      assert.equal(context.runId, d.runId);
      f.occupancy.held.set(resources[0].key, owner);
      return peek(resources);
    };
    assert.equal((await verify()).reason, 'occupancy');
    assert.equal(await seal(evidence), null);
    assert.deepEqual([...f.occupancy.held.values()], [owner]);
  }
  f.occupancy.peek = undefined;
  assert.equal((await verify()).reason, 'occupancy');
  assert.equal(await seal(evidence), null);
  assert.equal(await isSetupRunSealed(f.journalDir, d.runId), false);
});

test('binding, missing or damaged journal, writer identity, sequence and resource changes block evidence', async t => {
  const { f, d, deps, path, verify, seal } = await paused(t, true);
  const evidence = await verify(), j = JSON.parse(await readFile(path, 'utf8'));
  const stale = { ...d, grantEpoch: d.grantEpoch + 1 };
  assert.equal((await verifySetupRunLocal(stale, deps, revision)).state, 'blocked');
  assert.equal(await sealSetupRunLocal(stale, deps, evidence, revision), null);
  await rename(path, path + '.old');
  assert.equal((await verify()).reason, 'journal');
  for (const value of ['{', JSON.stringify({ ...j, writer: undefined }), JSON.stringify({ ...j, journalSeq: j.journalSeq + 1 })]) {
    await writeFile(path, value);
    assert.equal((await verify()).state, 'blocked');
    assert.equal(await seal(evidence), null);
  }
  await writeFile(path, JSON.stringify(j));
  await writeFile(join(f.targetPath, 'external.txt'), 'retain');
  assert.equal((await verify()).reason, 'resources');
  assert.equal(await seal(evidence), null);
  await rename(f.targetPath, f.targetPath + '-old');
  await symlink(f.targetPath + '-old', f.targetPath, 'dir');
  assert.equal((await verify()).reason, 'resources');
  assert.equal(await readFile(join(f.targetPath, 'external.txt'), 'utf8'), 'retain');
});

test('dead PID needs executor-tree proof, changed lock token and live lower generations block sealing', async t => {
  const { f, d, verify, seal } = await paused(t);
  const base = join(f.journalDir, `${d.runId}.lock`);
  await writeFile(base, '999999:0123456789abcdef');
  await writeFile(base + '.1', '999999:1111111111111111');
  const e = await verify();
  assert.equal(e.lockGeneration, 1);
  await writeFile(base + '.1', '999999:2222222222222222');
  assert.equal(await seal(e), null);
  await writeFile(base, `${process.pid}:0123456789abcdef`);
  assert.equal((await verify()).reason, 'executor');
  await writeFile(base, '999999');
  assert.equal((await verify()).reason, 'executor');
});

test('crash between seal and unlock only tolerates the exact dead verifier generation', async t => {
  const { f, d, verify, seal } = await paused(t);
  assert.ok(await seal(await verify()));
  const base = join(f.journalDir, `${d.runId}.lock`), marker = base + '.1';
  const token = '999999:fedcba9876543210';
  const persisted = await readFile(marker, 'utf8');
  assert.match(persisted, /^sealed:[a-f0-9]{64}:\d+:[a-f0-9]{16}$/);
  await writeFile(marker, persisted.replace(/\d+:[a-f0-9]{16}$/, token));
  await writeFile(base, token);
  const recovered = await verify();
  assert.equal(recovered.state, 'stopped-verified');
  assert.ok(await seal(recovered));
  assert.equal(await readFile(base, 'utf8'), token);
  await writeFile(base, '999999:0000000000000000');
  assert.equal((await verify()).state, 'blocked');
  assert.equal(await seal(recovered), null);
  assert.equal(await lockSetupRun(f.journalDir, d.runId), null);
});

test('seal rechecks under lock and rejects expiry or a concurrent journal change during inspection', async t => {
  const { f, d, deps, path, verify, seal } = await paused(t);
  const evidence = await verify(), original = deps.inspectExecutor;
  deps.inspectExecutor = async input => {
    assert.equal(await lockSetupRun(f.journalDir, d.runId), null);
    f.clock.now += SETUP_EVIDENCE_TTL;
    return original(input);
  };
  assert.equal(await seal(evidence), null);
  deps.inspectExecutor = original;
  const fresh = await verify();
  f.occupancy.peek = async () => {
    const j = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...j, journalSeq: j.journalSeq + 1 }));
    return 'free';
  };
  assert.equal(await seal(fresh), null);
  assert.equal(await isSetupRunSealed(f.journalDir, d.runId), false);
});
