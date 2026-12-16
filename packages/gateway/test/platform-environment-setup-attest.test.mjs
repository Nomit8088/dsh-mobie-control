// C6 exercises signed host requests and the owner's Web session against isolated HTTPS and SQLite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SETUP_EVIDENCE_TTL, SETUP_STEP_IDS, environmentDigest } from '@dsh-mobile/protocol';
import { e2e, fail, ok, op, paths, renewPolicy } from './environment-setup-e2e-fixture.mjs';

async function active(t, withReport = true) {
  const s = await e2e(t), h = await s.addHost();
  const { hostId, instanceId } = h;
  const { runId, recipeDigest } = await h.prepare();
  const view = () => s.view(runId);
  const host = (method, body = {}) => s.hostCall(hostId, method, body);
  await h.sync();
  const apply = s.applyBody(await view());
  const { approval: { approvalId } } = ok(await s.web('apply', apply));
  const { deliverySeq } = ok(await host('plan')).items[0].payload;
  const report = { operationId: op(), runId, recipeDigest, approvalId, deliverySeq, phase: 'execute',
    journal: { state: 'running', journalSeq: 3, steps: SETUP_STEP_IDS.map(stepId => ({ stepId, state: 'pending', attempt: 0, updatedAt: 1 })) } };
  if (withReport) assert.equal(ok(await host('report', report)).control, 'continue');
  const evidence = async () => ({ operationId: op(), runId, hostId, instanceId, recipeDigest, approvalId, revision: (await view()).revision,
    evidenceId: environmentDigest(op()), journalSeq: 4, lockGeneration: 2, sealedAt: Date.now(), conclusion: 'stopped-verified' });
  const attest = async e => ({ operationId: op(), runId, hostId, instanceId, revision: (await view()).revision, evidenceId: e.evidenceId, confirmed: true });
  const held = async () => {
    assert.equal((await view()).occupied, true);
    fail(await s.web('prepare', h.prepareBody()), 409, 'revision/conflict');
  };
  return { ...s, h, host, runId, view, report, apply, evidence, attest, held };
}

function synthetic(report, state) {
  const failed = state === 'failed';
  return { ...report, operationId: op(), journal: { state, journalSeq: 1,
    steps: SETUP_STEP_IDS.map((stepId, i) => ({ stepId, state: i && failed ? 'pending' : state, attempt: 0, updatedAt: 1,
      ...(i ? {} : { reason: failed ? 'existing-environment' : 'cancelled' }) })) } };
}

test('C6 a synthetic failed receipt may only close the first execute before admission', async t => {
  const { host, report, view } = await active(t, false);
  fail(await host('report', synthetic(report, 'cancelled')), 409);
  const refused = synthetic(report, 'failed');
  assert.equal(ok(await host('report', refused)).control, 'stop');
  assert.equal(ok(await host('report', refused)).control, 'stop');
  assert.equal((await view()).state, 'failed');
});

test('C6 neither redelivery nor cancellation can settle a missing journal before the first checkpoint', async t => {
  const { host, report, runId, web, held, view } = await active(t, false);
  const again = ok(await host('plan')).items[0].payload;
  fail(await host('report', synthetic({ ...report, deliverySeq: again.deliverySeq }, 'failed')), 409);
  ok(await web('cancel', { runId, operationId: op() }));
  const cancel = ok(await host('plan')).items[0].payload;
  for (const state of ['cancelled', 'failed']) {
    const missing = synthetic({ ...report, deliverySeq: cancel.deliverySeq, phase: 'cancel' }, state);
    fail(await host('report', missing), 409);
    fail(await host('report', { ...missing, journal: { ...missing.journal, journalSeq: 2 } }), 409);
  }
  assert.equal((await view()).state, 'cancel-requested');
  await held();
});

test('C6 empty cancellation cannot erase an acknowledged attempt', async t => {
  const { host, report, runId, web, held } = await active(t, false);
  report.journal.steps[0].attempt = 1;
  ok(await host('report', report));
  ok(await web('cancel', { runId, operationId: op() }));
  const cancel = ok(await host('plan')).items[0].payload;
  const empty = synthetic({ ...report, deliverySeq: cancel.deliverySeq, phase: 'cancel' }, 'cancelled');
  empty.journal.journalSeq = 5;
  delete empty.journal.steps[0].reason;
  fail(await host('report', empty), 409);
  await held();
});

test('C6 a durable journal can cancel before step one after all initial reports were lost', async t => {
  const s = await e2e(t), h = await s.addHost();
  const { runId } = await h.prepare();
  await h.sync();
  ok(await s.web('apply', s.applyBody(await s.view(runId))));
  h.net.offline = path => path === paths.report;
  await h.sync();
  assert.equal((await h.journal(runId)).state, 'paused');
  assert.equal((await s.view(runId)).journal, undefined);
  h.net.offline = null;
  ok(await s.web('cancel', { runId, operationId: op() }));
  await h.sync();
  const v = await s.view(runId);
  assert.equal(v.state, 'cancelled');
  assert.deepEqual(v.journal, await h.hostReport(runId));
  assert.ok(v.journal.steps.every(step => step.attempt === 0));
});

test('C6 only the owner can attest a signed seal once, old deliveries and receipts cannot revive the run', async t => {
  const { gw, h, host, runId, view, report, apply, web, evidence, attest, held } = await active(t);
  const e = await evidence();
  fail(await web('attest', await attest(e)), 409);
  const receipt = { runId, evidenceId: e.evidenceId };
  for (let i = 0; i < 2; i++) assert.deepEqual(ok(await host('evidence', e)), receipt);
  fail(await host('evidence', { ...e, lockGeneration: 3 }), 409, 'operation/conflict');
  const v = await view();
  assert.deepEqual(v.evidence, { evidenceId: e.evidenceId, sealedAt: e.sealedAt, expiresAt: e.sealedAt + SETUP_EVIDENCE_TTL });
  assert.equal(v.sealed, true);
  assert.notEqual(v.revision, e.revision);
  const a = await attest(e);
  fail(await web('attest', { ...a, revision: e.revision }), 409);
  fail(await web('attest', { ...a, evidenceId: environmentDigest('other') }), 409);
  const { db } = gw.store;
  const switchWeb = db.prepare("UPDATE platform_login_sessions SET account_id=? WHERE client_type='web'");
  switchWeb.run(db.prepare('SELECT account_id FROM platform_users WHERE account_id<>?').get(gw.accountId).account_id);
  fail(await web('attest', a), 403);
  assert.equal(await view(), undefined);
  switchWeb.run(gw.accountId);
  await held();
  const fenced = async () => {
    assert.deepEqual(ok(await host('plan')).items, []);
    fail(await host('report', report), 409);
    fail(await host('report', { ...report, operationId: op(), journal: { ...report.journal, journalSeq: 5, state: 'succeeded' } }), 409);
    fail(await web('apply', apply), 409);
    for (const method of ['cancel', 'resume']) fail(await web(method, { operationId: op(), runId }), 409);
  };
  await fenced();
  const done = { runId, state: 'abandoned' };
  assert.deepEqual(ok(await web('attest', a)), done);
  await fenced();
  assert.equal((await view()).occupied, false);
  const next = await h.prepare();
  assert.notEqual(next.runId, runId);
  assert.deepEqual(ok(await web('attest', a)), done);
  fail(await web('attest', { ...a, operationId: op() }), 409);
  fail(await web('attest', { ...a, evidenceId: environmentDigest('different') }), 409, 'operation/conflict');
  const page = ok(await host('plan'));
  assert.equal(page.items[0].payload.runId, next.runId);
  assert.equal(page.items[0].payload.phase, 'preview');
  const audit = db.prepare("SELECT * FROM platform_audit WHERE subject=? AND event IN ('setup.evidence','setup.attest') ORDER BY rowid").all(runId);
  assert.deepEqual(audit.map(x => [x.event, x.actor]), [['setup.evidence', h.hostId], ['setup.attest', gw.accountId]]);
  for (const row of audit) {
    assert.equal(JSON.parse(row.detail).evidenceId, e.evidenceId);
    assert.doesNotMatch(row.detail, /projects|token|password|cookie|workspace|private/i);
  }
});

test('C6 stale host, instance, approval, journal, cancellation and reconnected revisions fail closed', async t => {
  const { gw, h, runId, host, hostCall, addHost, web, view, evidence, held, expire } = await active(t);
  const other = await addHost({ hostId: [...gw.hosts.keys()][1] });
  const e = await evidence();
  assert.equal(ok(await host('plan')).items[0].payload.journalRequired, true);
  assert.equal((await view()).revision, e.revision, 'routine polls do not invalidate owner verification');
  fail(await hostCall(other.hostId, 'evidence', e), 403);
  fail(await host('evidence', { ...e, instanceId: other.instanceId }), 403);
  for (const patch of [{ journalSeq: 2 }, { approvalId: 'ea_' + '0'.repeat(32) }, { recipeDigest: environmentDigest('other') },
    { sealedAt: Date.now() + 60_000 }, { sealedAt: Date.now() - SETUP_EVIDENCE_TTL }]) {
    fail(await host('evidence', { ...e, ...patch }), 409);
  }
  assert.equal(ok(await web('cancel', { operationId: op(), runId })).state, 'cancel-requested');
  fail(await host('evidence', e), 409);
  expire(runId);
  const before = await evidence();
  gw.control.hostContacts.set(h.hostId, Date.now() - 90_000);
  const offline = await view();
  assert.equal(offline.contact, 'offline');
  assert.ok(offline.lastContactAt && offline.offlineMs >= 90_000);
  await held();
  fail(await host('evidence', before), 409);
  assert.equal(ok(await host('plan')).items[0].payload.phase, 'cancel');
  fail(await host('evidence', before), 409);
  assert.equal((await view()).contact, 'online');
  ok(await host('evidence', await evidence()));
  await held();
});

test('C6 upgrades the previous active index and invalidates evidence on a configuration edit', async t => {
  const { gw, h, runId, host, view, web, evidence, attest, held, save } = await active(t);
  gw.store.db.exec(`DROP INDEX environment_setup_active;
    ALTER TABLE platform_environment_setup_runs DROP COLUMN evidence;
    CREATE UNIQUE INDEX environment_setup_active ON platform_environment_setup_runs(instance_id)
      WHERE state NOT IN ('succeeded','failed','rolled-back','cancelled','expired','superseded','revoked','blocked')`);
  gw.reopen();
  await held();
  ok(await host('plan'));
  const e = await evidence();
  ok(await host('evidence', e));
  const a = await attest(e);
  // Simulate drift without an instance revision bump as well as a normal configuration save.
  gw.store.db.exec("UPDATE platform_environment_templates SET body=json_set(body,'$.versionFamily','5.4.x')");
  assert.equal((await view()).evidence, undefined);
  fail(await web('attest', a), 409);
  await save('host', { ...h.host, maxParallel: 3 }, 1);
  assert.equal((await view()).evidence, undefined);
  fail(await web('attest', a), 409);
  await held();
  assert.deepEqual(ok(await host('plan')).items, []);
  const renewed = await evidence();
  ok(await host('evidence', renewed));
  assert.deepEqual(ok(await web('attest', await attest(renewed))), { runId, state: 'abandoned' });
  assert.equal((await h.prepare()).state, 'awaiting-preview');
  gw.reopen();
  assert.equal((await view()).state, 'abandoned');
});

test('C6 seal survives restart, TTL and grant changes without releasing occupancy or restoring writes', async t => {
  const { gw, h, host, view, web, evidence, attest, held, save } = await active(t);
  const e = await evidence();
  ok(await host('evidence', e));
  const stale = await attest(e);
  gw.reopen();
  const unknown = await view();
  assert.equal(unknown.lastContactAt, null);
  assert.equal(unknown.offlineMs, null);
  assert.equal(unknown.sealed, true);
  assert.equal(unknown.evidence, undefined);
  assert.deepEqual(ok(await host('plan')).items, []);
  fail(await web('attest', stale), 409);
  fail(await host('evidence', e), 409);
  await held();
  const fresh = await evidence();
  fail(await host('evidence', { ...fresh, lockGeneration: 1 }), 409);
  ok(await host('evidence', fresh));
  const a = await attest(fresh);
  gw.store.db.prepare("UPDATE platform_environment_setup_runs SET evidence=json_set(evidence,'$.sealedAt',?) WHERE id=?")
    .run(Date.now() - SETUP_EVIDENCE_TTL, e.runId);
  assert.equal((await view()).evidence, undefined);
  fail(await web('attest', await attest(fresh)), 409);
  assert.deepEqual(ok(await host('plan')).items, []);
  const replacement = await evidence();
  ok(await host('evidence', replacement));
  fail(await web('attest', a), 409);
  const current = await attest(replacement);
  renewPolicy(gw, h.hostId, 2);
  fail(await web('attest', current), 403);
  await save('host', { ...h.host, maxParallel: 3 }, 1);
  fail(await web('attest', current), 403);
  fail(await host('evidence', await evidence()), 409);
  await held();
});
