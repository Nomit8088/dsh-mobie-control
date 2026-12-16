import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { localLogin, setupFixture } from './fixtures/environment-setup-fixture.mjs';
import { beginSetupLogin, runSetup } from '../src/environment-setup-executor.ts';
import { SetupLoginBroker } from '../src/environment-setup-login.ts';
import { processToolbox } from '../src/environment-setup-toolbox.ts';

const scope = { accountId: 'owner', hostId: 'host', hostEpoch: 1, grantEpoch: 1, runId: 'run', resume: 1,
  approvalId: 'approval', recipeDigest: 'recipe', previewDigest: 'preview', stepId: 'repository', purpose: 'git',
  commandDigest: 'a'.repeat(64), toolDigest: 'b'.repeat(64), source: 'https://repo.invalid/demo.git' };
const owner = { role: 'owner', accountId: 'owner', hostId: 'host' };
const guard = { live: async () => true };
function broker(t, provider = {}, ttlMs = 4000) {
  const b = new SetupLoginBroker({ ttlMs, provider: { supports: () => true, immutableHelper: () => true,
    login: async () => owner, use: async () => true, ...provider } });
  t.after(() => b.revoke(scope.runId));
  return b;
}
async function request({ port, ticket, source }, digest = scope.commandDigest) {
  return fetch(`http://127.0.0.1:${port}/${digest}`, { method: 'POST', redirect: 'error',
    headers: { Authorization: 'Bearer ' + ticket, 'x-setup-source': source } }).then(r => r.status, () => 0);
}

test('only a local owner with a supported helper may open a reservation', async t => {
  for (const account of [null, { ...owner, role: 'admin' }, { ...owner, hostId: 'foreign' }, { ...owner, accountId: 'other' }]) {
    assert.equal(await broker(t, { login: async () => account }).begin(scope, guard), false);
  }
  assert.equal(await broker(t, { supports: () => false }).begin(scope, guard), false);
  assert.equal(await broker(t, { login: async () => { throw Error('synthetic-secret'); } }).begin(scope, guard), false);
  assert.equal(await broker(t).begin({ ...scope, source: 'https://user:pass@repo.invalid/' }, guard), false);
});

test('field binding, concurrent reservation and single-use loopback admission', async t => {
  let uses = 0, ticket, statuses;
  const b = broker(t, { use: async () => { uses++; await delay(10); return true; } });
  assert.deepEqual(await Promise.all([b.begin(scope, guard), b.begin(scope, guard)]), [true, false]);
  for (const k of Object.keys(scope)) {
    assert.equal(await b.run({ ...scope, [k]: 'other' }, guard, async () => true), false, k);
  }
  const launch = async input => {
    ticket = JSON.parse(input);
    statuses = [await request({ ...ticket, ticket: '0'.repeat(64) }), await request({ ...ticket, source: 'https://other.invalid/' }), await request(ticket, 'wrong')];
    const pair = await Promise.all([request(ticket), request(ticket)]);
    return pair.filter(v => v === 204).length === 1;
  };
  assert.deepEqual(await Promise.all([b.run(scope, guard, launch), b.run(scope, guard, launch)]), [true, false]);
  assert.deepEqual(statuses, [403, 403, 403]);
  assert.equal(uses, 1);
  assert.equal(await request(ticket), 0);
  assert.equal(await b.run(scope, guard, launch), false);
});

test('TTL bounds hung owner, authority, active provider and launch, and revocation closes a pending reservation', { timeout: 4000 }, async t => {
  const hang = () => new Promise(() => {});
  assert.equal(await broker(t, {}, 20).begin(scope, { live: hang }), false);
  assert.equal(await broker(t, { login: hang }, 20).begin(scope, guard), false);
  for (const mode of ['live', 'use', 'launch', 'revoke', 'abort']) {
    const b = broker(t, { use: hang }, 150);
    const c = new AbortController();
    assert.equal(await b.begin(scope, { ...guard, signal: c.signal }), true);
    if (mode === 'revoke') b.revoke(scope.runId);
    if (mode === 'abort') c.abort();
    assert.equal(await b.run(scope, mode === 'live' ? { live: hang } : guard,
      mode === 'use' ? async input => await request(JSON.parse(input)) === 204 : hang), false);
    assert.equal(b.ready(scope), false);
  }
});

test('SSH and SCP stop before spawning a process, even with no executable present', async t => {
  const f = await setupFixture(t);
  for (const remote of ['ssh://git@example.invalid/team/demo.git', 'git@example.invalid:team/demo.git']) {
    assert.equal(await processToolbox().clone({ git: f.run().local.tools.git, remote, home: f.home, target: f.volume }), 'login-required');
  }
  assert.deepEqual(await f.calls(), []);
});

for (const [name, purpose, platform] of [['git-clone', 'git', 'darwin'], ['uv-sync', 'uv', 'darwin'], ['poetry-install', 'poetry', 'win32']]) {
  test(`${purpose} keeps authentication required, refuses unsigned retries, consumes one owner approval and leaks no reference`, async t => {
    const f = await setupFixture(t, { platform }), r = f.run(), d = r.delivery;
    await f.control(name, 'login');
    const execute = resume => runSetup({ ...d, resume }, f.deps(r));
    assert.equal((await runSetup(d, f.deps(r))).report.state, 'waiting-login');
    const initial = (await f.calls()).length;
    assert.equal((await execute(1)).report.state, 'waiting-login');
    assert.equal((await f.calls()).length, initial);
    let uses = 0, seen;
    assert.equal(await localLogin(f, d, 2, { provider: { use: async s => { seen = s; return ++uses > 1; } } }), true);
    assert.equal((await execute(2)).report.state, 'waiting-login');
    assert.equal((await execute(2)).report.state, 'waiting-login');
    assert.equal(uses, 1);
    assert.equal(await localLogin(f, d, 2), false);
    assert.equal(await localLogin(f, d, 3), true);
    assert.equal((await execute(3)).report.state, 'succeeded');
    assert.equal(uses, 2);
    assert.equal(seen.purpose, purpose);
    assert.equal(seen.source, purpose === 'git' ? r.local.remote : 'https://index.invalid/simple/');
    assert.equal(seen.resume, 3);
    const journal = await readFile(join(f.journalDir, r.runId + '.json'), 'utf8');
    assert.doesNotMatch(journal + JSON.stringify([await f.calls(), f.checkpoints]), /Bearer |ticket|index\.invalid|secret-token-xyz|127\.0\.0\.1/);
    assert.ok(!JSON.stringify(f.checkpoints).includes(f.home));
  });
}

test('cancel, authority loss and an expired approval block a pending grant', async t => {
  for (const mode of ['cancel', 'revoke', 'expired', 'abort']) {
    const f = await setupFixture(t), r = f.run(), d = r.delivery;
    const c = new AbortController();
    await f.control('git-clone', 'login');
    await runSetup(d, f.deps(r));
    let signal;
    assert.equal(await localLogin(f, d, 1, { provider: { login: async (s, a) => {
      signal = a; return { role: 'owner', accountId: s.accountId, hostId: s.hostId };
    } } }, f.deps(r, { signal: c.signal })), true);
    if (mode === 'expired') f.clock.now = d.approval.expiresAt;
    if (mode === 'revoke') f.state.authority = false;
    if (mode === 'abort') c.abort();
    await runSetup(mode === 'cancel' ? { ...d, phase: 'cancel' } : { ...d, resume: 1 }, f.deps(r));
    assert.equal(signal.aborted, true, mode);
    assert.equal((await f.calls()).length, 1, mode);
  }
});

test('revocation during scoped use closes the direct helper before releasing the resource claim', async t => {
  const f = await setupFixture(t), r = f.run(), d = r.delivery;
  await f.control('git-clone', 'login');
  await runSetup(d, f.deps(r));
  const events = [], spawn = ChildProcess.prototype.spawn;
  t.mock.method(ChildProcess.prototype, 'spawn', function (...args) {
    this.once('close', () => events.push('close'));
    return spawn.apply(this, args);
  });
  const acquire = f.occupancy.acquire;
  f.occupancy.acquire = async input => {
    const claim = await acquire(input);
    return { ...claim, release: async () => { events.push('release'); await claim.release(); } };
  };
  assert.equal(await localLogin(f, d, 1, { provider: { use: async () => {
    events.push('use'); f.ctx.loginBroker.revoke(r.runId); return true;
  } } }), true);
  assert.equal((await runSetup({ ...d, resume: 1 }, f.deps(r))).report.state, 'waiting-login');
  assert.deepEqual(events, ['use', 'close', 'release']);
});

test('crash after login failure and after retry intent cannot trigger an anonymous retry', async t => {
  const f = await setupFixture(t), r = f.run(), d = r.delivery;
  await f.control('git-clone', 'login');
  const crash = step => { if (step === 'repository') throw Error('crash'); };
  await assert.rejects(runSetup(d, f.deps(r, { hooks: { afterAction: crash } })), /crash/);
  assert.equal((await runSetup(d, f.deps(r))).report.state, 'waiting-login');
  assert.equal(await localLogin(f, d), true);
  const resumed = { ...d, resume: 1 };
  await assert.rejects(runSetup(resumed, f.deps(r, { hooks: { afterIntent: crash } })), /crash/);
  assert.equal((await runSetup(resumed, f.deps(r))).report.state, 'waiting-login');
  assert.equal((await f.calls()).length, 1);
});

test('helper changed while awaiting launch, missing immutable guarantee, or incorrect host never receives a ticket', async t => {
  for (const mode of ['changed', 'mutable']) {
    const f = await setupFixture(t), r = f.run(), d = r.delivery;
    await f.control('git-clone', 'login');
    await runSetup(d, f.deps(r));
    let checks = 0;
    assert.equal(await localLogin(f, d, 1, { provider: {
      immutableHelper: () => mode !== 'mutable',
      supports: () => {
        if (++checks === 2 && mode === 'changed') appendFileSync(r.local.tools.git.path, '\n');
        return true;
      },
    } }), true);
    assert.equal(await beginSetupLogin({ ...d, hostEpoch: 9 }, f.deps(r), 1), false);
    await runSetup({ ...d, resume: 1 }, f.deps(r));
    assert.equal((await f.calls()).length, 1, mode);
  }
});
