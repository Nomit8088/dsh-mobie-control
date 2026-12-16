import assert from 'node:assert/strict';
import test from 'node:test';
import { crash, e2e, fail, ok, op, paths } from './environment-setup-e2e-fixture.mjs';
import { recoverSetupDelivery, verifySetupRunLocal } from '../../dsh-mobile-bridge/src/environment-setup-verification.ts';
import { inspectSetupOnHost } from '../../dsh-mobile-bridge/src/platform-environment-setup.ts';

test('owner inspection, signed seal with lost reply, separate web settlement and late delivery isolation', async t => {
  const s = await e2e(t), h = await s.addHost();
  const { runId } = await h.prepare();
  await h.sync();
  ok(await s.web('apply', s.applyBody(await s.view(runId))));
  await assert.rejects(h.sync({ hooks: { afterApplied: id => id === 'repository' && crash() } }), /simulated crash/);
  const delivery = h.plans().at(-1).json.items[0].payload;
  const late = h.reports().at(-1).body;
  const before = await s.view(runId);
  assert.ok(before.occupied && !before.sealed);
  const deps = { ctx: h.ctx, journalDir: h.sf.journalDir, localOwner: async () => s.gw.accountId,
    inspectExecutor: async () => ({ executor: 'exited', descendants: 'exited' }) };
  const snapshot = await h.snapshot();
  const recovered = await recoverSetupDelivery(h.sf.journalDir, runId);
  assert.equal(recovered?.phase, 'verify');
  assert.equal((await h.executor().run(recovered, async () => assert.fail('read-only plan executed'))).report, null);
  const evidence = await verifySetupRunLocal(recovered, deps, before.revision);
  assert.equal(evidence.state, 'stopped-verified', evidence.reason);
  assert.deepEqual(await h.snapshot(), snapshot);
  const body = { operationId: op(), runId, instanceId: h.instanceId, hostId: h.hostId,
    evidenceId: evidence.evidenceId, revision: before.revision, confirmed: true };
  fail(await s.web('attest', body), 409);
  fail(await s.web('attest', body, { 'x-csrf-token': 'invalid' }), 403);
  assert.equal(s.gw.store.db.prepare("SELECT count(*) n FROM platform_audit WHERE event='setup.attest.denied'").get().n, 1);
  h.net.drop = path => path === paths.evidence && !h.net.log.some(e => e.path === path && e.lost);
  const dialog = answer => ({ question: async prompt => {
    assert.ok(prompt.includes(runId) && !prompt.includes(h.sf.home));
    return answer;
  } });
  assert.match(await inspectSetupOnHost(h.channel, deps, runId, before.revision, dialog('')), /仅核实/);
  assert.deepEqual(await h.snapshot(), snapshot);
  assert.ok(!h.net.log.some(e => e.path === paths.evidence));
  assert.match(await inspectSetupOnHost(h.channel, deps, runId, before.revision, dialog(runId)), /已封存/);
  const calls = h.net.log.filter(e => e.path === paths.evidence);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body, calls[1].body);
  assert.ok(!JSON.stringify(calls).includes(h.sf.home));
  const sealed = await s.view(runId);
  assert.ok(sealed.occupied && sealed.sealed);
  assert.equal(sealed.evidence.evidenceId, calls[0].body.evidenceId);
  fail(await s.web('prepare', h.prepareBody()), 409);
  fail(await s.web('attest', body), 409);
  const confirmation = { ...body, operationId: op(), evidenceId: sealed.evidence.evidenceId, revision: sealed.revision };
  const result = ok(await s.web('attest', confirmation));
  assert.equal(result.state, 'abandoned');
  assert.deepEqual(ok(await s.web('attest', confirmation)), result);
  assert.equal((await s.view(runId)).occupied, false);
  fail(await s.hostCall(h.hostId, 'report', late), 409);
  const tally = await h.tally();
  const next = await h.prepare();
  assert.notEqual(next.runId, runId);
  await h.sync();
  assert.equal((await s.view(next.runId)).state, 'previewed');
  const old = await h.executor().run(delivery, async () => assert.fail('sealed run entered checkpoint'));
  assert.equal(old.report, null);
  assert.deepEqual(await h.tally(), tally);
});

test('no initial receipt and no local journal cannot acknowledge cancellation', async t => {
  const s = await e2e(t), h = await s.addHost();
  const { runId } = await h.prepare();
  await h.sync();
  ok(await s.web('apply', s.applyBody(await s.view(runId))));
  const plan = ok(await s.hostCall(h.hostId, 'plan', {}));
  assert.equal(plan.items[0].payload.phase, 'execute');
  ok(await s.web('cancel', { runId, operationId: op() }));
  await h.sync();
  const v = await s.view(runId);
  assert.equal(v.state, 'cancel-requested');
  assert.equal(v.occupied, true);
  fail(await s.web('prepare', h.prepareBody()), 409);
  assert.deepEqual(await h.tally(), {});
});
