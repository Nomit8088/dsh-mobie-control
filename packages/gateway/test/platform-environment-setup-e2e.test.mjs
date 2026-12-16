// P8 cross-host end-to-end fault drills: real Gateway over the loopback HTTPS fixture with temporary SQLite, the real
import { preSetupGateway } from './baseline-build.mjs';
// Bridge sync layer, the real read-only preview and the real executor; every tool is a fake node script in mkdtemp.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SETUP_STEP_IDS } from '@dsh-mobile/protocol';
import { crash, e2e, fail, names, ok, op } from './environment-setup-e2e-fixture.mjs';
import { localLogin } from '../../dsh-mobile-bridge/test/fixtures/environment-setup-fixture.mjs';

const states = steps => Object.fromEntries(steps.map(s => [s.stepId, s.state ?? s.status]));
const allDone = Object.fromEntries(SETUP_STEP_IDS.map(id => [id, 'done']));

/** prepare → one sweep (preview) → status view. */
async function previewed(s, h, extra = {}) {
  const prepared = await h.prepare(extra);
  await h.sync();
  return { prepared, view: await s.view(prepared.runId) };
}
/** previewed → apply with every acknowledgement the view asks for. */
async function approved(s, h, extra = {}) {
  const p = await previewed(s, h, extra);
  const applied = ok(await s.web('apply', s.applyBody(p.view)));
  return { ...p, applied, runId: p.prepared.runId };
}
/** The Gateway journal equals the host's own durable journal. */
async function consistent(s, h, runId) {
  const v = await s.view(runId), local = await h.hostReport(runId);
  assert.deepEqual(v.journal, local, 'Gateway receipt equals the host journal');
  return v;
}

test('1 full flow: prepare and preview write nothing, apply, one execution sweep, every receipt in order', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const before = await h.snapshot();
  const prepared = await h.prepare();
  assert.equal(prepared.state, 'awaiting-preview');
  assert.deepEqual(await h.snapshot(), before, 'prepare never reaches the host');
  assert.equal(s.row(prepared.runId).delivery_seq, 0);

  await h.sync();
  assert.deepEqual(await h.snapshot(), before, 'preview is read-only');
  assert.deepEqual(await h.tally(), {}, 'preview starts no tool');
  assert.equal(existsSync(h.sf.journalDir), false);
  assert.deepEqual(h.previews, [prepared.runId]);
  const [previewReport] = h.reports();
  assert.equal(previewReport.body.phase, 'preview');
  assert.deepEqual(previewReport.json, { runId: prepared.runId, state: 'previewed' });
  assert.doesNotMatch(JSON.stringify(previewReport.body), new RegExp(h.sf.home.replace(/[/\\.]/g, '\\$&')), 'no local path leaves the host');
  assert.doesNotMatch(JSON.stringify(previewReport.body), /example\.invalid/, 'no remote leaves the host');

  const v = await s.view(prepared.runId);
  assert.equal(v.state, 'previewed');
  assert.deepEqual(v.derived, { authority: 'active', approvable: true });
  assert.deepEqual(v.preview.acknowledgements, ['network-access', 'shared-registry']);
  assert.deepEqual(v.preview.blocking, []);
  assert.deepEqual(states(v.preview.steps), { precheck: 'present', tools: 'present', repository: 'absent', runtime: 'absent', dependencies: 'absent', workspace: 'absent', selfcheck: 'absent' });
  fail(await s.web('apply', s.applyBody(v, { acknowledgements: ['network-access'] })), 400, 'request/invalid');
  const applied = ok(await s.web('apply', s.applyBody(v)));
  assert.equal(applied.state, 'approved');
  assert.deepEqual(await h.snapshot(), before, 'approval alone writes nothing');

  await h.sync();
  const done = await consistent(s, h, prepared.runId);
  assert.equal(done.state, 'succeeded');
  assert.deepEqual(states(done.journal.steps), allDone);
  assert.equal(done.journal.steps.find(x => x.stepId === 'workspace').workspaceId, 'ws1');
  assert.equal(done.journal.steps.find(x => x.stepId === 'runtime').version, '3.11.9');
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  assert.ok(existsSync(join(h.sf.targetPath, '.git', 'HEAD')) && existsSync(join(h.sf.venvPath, 'bin', 'python')) && existsSync(join(h.sf.venvPath, 'deps-installed')));
  assert.equal(h.sf.registry.get('ws1'), h.sf.targetPath);
  assert.equal(existsSync(join(h.sf.volume, '.cetus-setup')), false, 'host tools are used in place');

  // Receipts: one boundary report per step, then the terminal one; journalSeq strictly increases and every answer was accepted.
  const exec = h.reports().filter(r => r.body.phase === 'execute');
  assert.ok(exec.every(r => r.status === 200 && r.body.approvalId === applied.approval.approvalId));
  const seqs = exec.map(r => r.body.journal.journalSeq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(new Set(seqs).size, seqs.length);
  assert.deepEqual(exec.map(r => r.json.control), [...Array(exec.length - 1).fill('continue'), 'stop']);
  assert.equal(exec.length, SETUP_STEP_IDS.length + 1);
  assert.deepEqual(exec.map(r => r.body.journal.state), [...Array(SETUP_STEP_IDS.length).fill('running'), 'succeeded']);
  // Before step n the host reports steps 1..n-1 done and the rest pending.
  for (const [n, r] of exec.slice(0, -1).entries()) {
    assert.deepEqual(r.body.journal.steps.map(x => x.state), SETUP_STEP_IDS.map((_, k) => k < n ? 'done' : 'pending'));
  }
  assert.doesNotMatch(JSON.stringify(exec.map(r => r.body)), new RegExp(h.sf.home.replace(/[/\\.]/g, '\\$&')));
});

test('2 replay: the same apply operation, a repeated sweep and a lost report response never repeat an action', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const p = await previewed(s, h);
  const body = s.applyBody(p.view), first = ok(await s.web('apply', body));
  assert.deepEqual(ok(await s.web('apply', body)), first, 'same operation, same approval');
  fail(await s.web('apply', { ...body, operationId: op() }), 409, 'revision/conflict');

  // The response of the first execute report is lost once: the Bridge replays the same operation with a fresh proof.
  let lost = 0;
  h.net.drop = (path, b) => path.endsWith('/setup/report') && b.phase === 'execute' && b.journal.journalSeq === 1 && lost++ === 0;
  await h.sync();
  const sent = h.reports().filter(r => r.body.phase === 'execute' && r.body.journal.journalSeq === 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].lost, 'response');
  assert.equal(sent[1].body.operationId, sent[0].body.operationId, 'retry keeps the operation id');
  assert.deepEqual(sent[1].json, sent[0].json, 'Gateway answers the replay with the original receipt');
  const v = await consistent(s, h, p.prepared.runId);
  assert.equal(v.state, 'succeeded');
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });

  // A further sweep receives nothing and runs nothing.
  const reports = h.reports().length;
  await h.sync();
  assert.equal(h.reports().length, reports);
  assert.deepEqual(h.plans().at(-1).json, { items: [] });
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('2b a report whose response is lost twice pauses the host, the paused receipt follows, the next sweep resumes without repeating a step', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  // Lose both attempts of the report before the runtime step (the Gateway did process them).
  h.net.drop = (path, b) => path.endsWith('/setup/report') && b.phase === 'execute' && b.journal.state === 'running'
    && b.journal.steps[2].state === 'done' && b.journal.steps[3].state === 'pending';
  await h.sync();
  assert.equal((await h.journal(runId)).state, 'paused');
  assert.equal((await h.journal(runId)).reason, 'offline');
  assert.equal(h.reports().filter(r => r.lost === 'response').length, 2);
  assert.equal(h.reports().at(-1).body.journal.state, 'paused', 'the sync layer reports the paused journal');
  assert.equal((await consistent(s, h, runId)).state, 'paused');
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  h.net.drop = null;
  await h.sync();
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'succeeded');
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  assert.ok(v.journal.steps.every(x => x.attempt === 1), JSON.stringify(v.journal.steps));
});

for (const [hook, expect] of [
  ['afterAction', { clones: 1, attempt: 1, note: 'clone ran, applied never written: reconciled from facts' }],
  ['afterIntent', { clones: 1, attempt: 2, note: 'intent written, clone never ran: redone once' }],
  ['afterApplied', { clones: 1, attempt: 1, note: 'applied written, not reported: only reported again' }],
]) test(`3 host restart: crash ${hook} on the repository step (${expect.note})`, async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  await assert.rejects(h.sync({ hooks: { [hook]: id => id === 'repository' && crash() } }), /simulated crash/);
  const crashed = await s.view(runId);
  assert.equal(crashed.state, 'running');
  assert.deepEqual(states(crashed.journal.steps).repository, 'pending', 'Gateway saw only the boundary before the repository step');
  // A new executor and sync instance over the same journal directory: a fresh process after the restart.
  await h.sync();
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'succeeded');
  const tally = await h.tally();
  assert.equal(tally['git:clone'], expect.clones);
  assert.deepEqual(tally, { 'git:clone': expect.clones, 'uv:venv': 1, 'uv:sync': 1 });
  assert.equal(v.journal.steps.find(x => x.stepId === 'repository').attempt, expect.attempt);
  assert.equal(h.sf.registry.get('ws1'), h.sf.targetPath);
});

test('4 Gateway restart: an approved run continues within its approval; an unapproved run must be previewed again', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  // Restart the Gateway right after the repository step: the next report belongs to a stale delivery.
  let restarted = false;
  const exec = h.executor({ afterApplied: id => { if (id === 'repository' && !restarted) { restarted = true; s.gw.reopen(); } } });
  await h.sync({ executor: exec });
  assert.ok(restarted);
  const paused = await s.view(runId);
  assert.equal((await h.journal(runId)).state, 'paused');
  assert.equal(paused.state, 'running');
  assert.equal(h.reports().at(-1).status, 409, 'the pre-restart delivery is refused');
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  await h.sync();
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'succeeded');
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });

  const s2 = await e2e(t);
  const h2 = await s2.addHost();
  const p = await previewed(s2, h2);
  s2.gw.reopen();
  fail(await s2.web('apply', s2.applyBody(p.view)), 409, 'revision/conflict');
  assert.equal((await s2.view(p.prepared.runId)).derived.reason, 'preview-expired');
  await h2.sync();
  const again = await s2.view(p.prepared.runId);
  assert.equal(again.state, 'previewed');
  assert.equal(again.derived.approvable, true);
  ok(await s2.web('apply', s2.applyBody(again)));
  await h2.sync();
  assert.equal((await s2.view(p.prepared.runId)).state, 'succeeded');
});

const disableMember = (s, hostId, status = 'disabled') =>
  s.gw.store.db.prepare("UPDATE platform_control_members SET entity=json_set(entity,'$.status',?) WHERE host_id=?").run(status, hostId);

test('5 revocation mid-run (membership disabled): report 403, the host pauses at the next boundary and writes nothing more', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  await h.sync({ hooks: { afterApplied: id => { if (id === 'repository') disableMember(s, h.hostId); } } });
  const j = await h.journal(runId);
  assert.equal(j.state, 'paused');
  assert.equal(j.reason, 'authority-changed');
  assert.deepEqual(await h.tally(), { 'git:clone': 1 }, 'no step after the revocation');
  assert.equal(h.reports().at(-1).status, 403);
  assert.ok(h.reports().filter(r => r.body.phase === 'execute').every(r => r.status === 403 || r.body.journal.state === 'running'),
    'the paused receipt cannot reach the Gateway while revoked');
  const v = await s.view(runId);
  assert.equal(v.derived.authority, 'revoked');
  assert.equal(v.derived.reason, 'revoked');
  const frozen = await h.snapshot();
  await assert.rejects(h.sync(), /invalid page/, 'plan is refused while revoked');
  const stop = h.start();
  await stop();
  assert.deepEqual(await h.snapshot(), frozen, 'no write after revocation');
});

test('5b revocation by a new grant epoch mid-run: host pauses, Gateway shows the authority as revoked', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  const { renewPolicy } = await import('./environment-setup-e2e-fixture.mjs');
  await h.sync({ hooks: { afterApplied: id => { if (id === 'repository') renewPolicy(s.gw, h.hostId, 2); } } });
  const j = await h.journal(runId);
  assert.equal(j.state, 'paused');
  assert.equal(j.reason, 'authority-changed');
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  const v = await s.view(runId);
  assert.equal(v.derived.authority, 'revoked');
  const frozen = await h.snapshot();
  await h.sync().catch(() => undefined);
  assert.deepEqual(await h.snapshot(), frozen);
});

test('6 owner cancels before the runtime step: only what this run created is rolled back', async t => {
  const s = await e2e(t);
  // Pre-existing empty target and a pre-existing .cetus-setup holding someone else's file; uv is staged into .cetus-setup/tools.
  const h = await s.addHost({ fixture: { target: 'empty', cetus: true, staged: 'uv' } });
  const p = await previewed(s, h);
  assert.deepEqual(p.view.preview.acknowledgements, ['network-access', 'shared-registry', 'staged-tool']);
  const before = await names(h.sf.volume);
  ok(await s.web('apply', s.applyBody(p.view)));
  const runId = p.prepared.runId;
  let cancel;
  await h.sync({ hooks: { afterApplied: async id => { if (id === 'repository') cancel = ok(await s.web('cancel', { operationId: op(), runId })); } } });
  assert.deepEqual(cancel, { runId, state: 'cancel-requested' });
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'cancelled');
  assert.deepEqual(states(v.journal.steps), { precheck: 'done', tools: 'rolled-back', repository: 'rolled-back', runtime: 'cancelled', dependencies: 'cancelled', workspace: 'cancelled', selfcheck: 'cancelled' });
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  assert.deepEqual(await names(h.sf.volume), before, 'pre-existing empty target and .cetus-setup survive, everything created is gone');
  assert.deepEqual(await readdir(h.sf.targetPath), []);
  assert.equal(await readFile(join(h.sf.volume, '.cetus-setup', 'other.txt'), 'utf8'), 'foreign');
  assert.equal(h.sf.registry.size, 0);
  fail(await s.web('cancel', { operationId: op(), runId }), 409, 'revision/conflict');
  await h.sync();
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
});

test('6b cancel after the approval expired still reaches the host and rolls back', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  const before = await names(h.sf.volume);
  // The Gateway becomes unreachable for reports after the repository step: the host pauses locally.
  h.net.offline = (path, b) => path.endsWith('/setup/report') && b.journal?.steps[2].state === 'done';
  await h.sync();
  assert.equal((await h.journal(runId)).state, 'paused');
  h.net.offline = null;
  s.expire(runId);
  assert.equal((await s.view(runId)).derived.reason, 'approval-expired');
  assert.deepEqual(ok(await s.web('cancel', { operationId: op(), runId })), { runId, state: 'cancel-requested' });
  await h.sync();
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'cancelled');
  assert.deepEqual(await names(h.sf.volume), before, 'clone and the created parent directory are removed');
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
});

for (const kind of ['template', 'host', 'instance', 'approved']) test(`7 configuration change after preview supersedes the run: ${kind}`, async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const p = await previewed(s, h);
  const before = await h.snapshot();
  if (kind === 'approved') ok(await s.web('apply', s.applyBody(p.view)));
  if (kind === 'template') await s.save('template', { ...s.template, templateId: s.templateId, versionFamily: '5.4.x' }, 1);
  if (kind === 'host' || kind === 'approved') await s.save('host', { ...h.host, maxParallel: 3 }, 1);
  if (kind === 'instance') await s.save('instance', { ...h.instance, instanceId: h.instanceId, branch: 'develop/5.3.1' }, 1);
  if (kind !== 'approved') fail(await s.web('apply', s.applyBody(p.view)), 409, 'revision/conflict');
  await h.sync();
  assert.deepEqual(h.plans().at(-1).json, { items: [] }, 'a superseded run is never delivered');
  assert.equal((await s.view(p.prepared.runId)).state, 'superseded');
  assert.deepEqual(await h.snapshot(), before);
  assert.deepEqual(await h.tally(), {});
  fail(await s.web('prepare', h.prepareBody({ expectedRevision: 1 })), 409, 'revision/conflict');
  // A new prepare against the new revision, a new preview and a new approval complete the setup.
  const again = await approved(s, h);
  await h.sync();
  assert.equal((await consistent(s, h, again.runId)).state, 'succeeded');
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('8 cross-host isolation: deliveries, signatures and reports never cross hosts', async t => {
  const s = await e2e(t);
  const a = await s.addHost();
  const b = await s.addHost({ hostId: s.gw.targets[1].targetId });
  assert.notEqual(a.hostId, b.hostId);
  const bBefore = await b.snapshot();
  const runA = await a.prepare();
  await b.sync();
  assert.deepEqual(b.plans().at(-1).json, { items: [] }, "A's run is never planned for B");
  assert.deepEqual(b.previews, []);
  // B's own run is not touched by A's sweep.
  const runB = await b.prepare();
  await a.sync();
  assert.deepEqual(a.previews, [runA.runId]);
  assert.equal((await s.view(runB.runId)).state, 'awaiting-preview');
  const vA = await s.view(runA.runId);

  // A's signed preview delivery, checked in B's verify context: refused. In A's context: accepted.
  const { verifyEnvironmentSetupDelivery } = await import('@dsh-mobile/protocol');
  const item = ok(await s.hostCall(a.hostId, 'plan', {})).items[0];
  assert.ok(verifyEnvironmentSetupDelivery(item, a.channel.authority()));
  assert.equal(verifyEnvironmentSetupDelivery(item, b.channel.authority()), null);
  const d = verifyEnvironmentSetupDelivery(item, a.channel.authority());
  const foreignPreview = { operationId: op(), runId: d.runId, deliverySeq: d.deliverySeq, recipeDigest: d.recipeDigest, phase: 'preview',
    preview: { ...a.reports()[0].body.preview, observedAt: Date.now() } };
  fail(await s.hostCall(b.hostId, 'report', foreignPreview), 403, 'permission/denied');
  await a.sync();
  const fresh = await s.view(runA.runId);
  const applied = ok(await s.web('apply', s.applyBody(fresh)));
  const exec = ok(await s.hostCall(a.hostId, 'plan', {})).items[0];
  assert.equal(verifyEnvironmentSetupDelivery(exec, b.channel.authority()), null);
  const x = verifyEnvironmentSetupDelivery(exec, a.channel.authority());
  assert.equal(x.phase, 'execute');
  const journal = { journalSeq: 1, state: 'running', steps: SETUP_STEP_IDS.map(stepId => ({ stepId, state: 'pending', attempt: 0, updatedAt: Date.now() })) };
  fail(await s.hostCall(b.hostId, 'report', { operationId: op(), runId: x.runId, deliverySeq: x.deliverySeq, recipeDigest: x.recipeDigest, phase: 'execute',
    approvalId: applied.approval.approvalId, journal }), 403, 'permission/denied');
  fail(await s.hostCall(b.hostId, 'report', { operationId: op(), runId: x.runId, deliverySeq: x.deliverySeq, recipeDigest: x.recipeDigest, phase: 'cancel',
    approvalId: applied.approval.approvalId, journal }), 403, 'permission/denied');
  assert.equal(vA.hostId, a.hostId);

  // B sweeps with an executor while A is approved: it previews only its own run and writes nothing of A's.
  await b.sync();
  assert.deepEqual(b.previews, [runB.runId]);
  assert.deepEqual(await b.tally(), {});
  assert.deepEqual(await b.snapshot(), bBefore, "B's preview writes nothing");
  await a.sync();
  assert.equal((await consistent(s, a, runA.runId)).state, 'succeeded');
  assert.deepEqual(await b.tally(), {});
  assert.equal(existsSync(b.sf.targetPath), false);
  assert.equal((await s.view(runB.runId)).state, 'previewed');
});

test('9 old Gateway: missing capability header or missing setup routes leave the host untouched and quiet', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const prepared = await h.prepare();
  const before = await h.snapshot();
  h.net.strip = true;
  await assert.rejects(h.sync(), /invalid resource challenge|unsupported/);
  const stop = h.start();
  await stop();
  assert.deepEqual(h.previews, []);
  assert.equal(s.row(prepared.runId).delivery_seq, 0);
  h.net.strip = false;

  // The tracked older Gateway build has no setup routes at all.
  const lib = await preSetupGateway(t);
  if (!lib) return t.skip('pre-setup build not in this clone');
  s.gw.reopen(lib);
  const error = await h.sync().then(() => null, e => e);
  assert.ok(error, 'a sweep against the old Gateway fails closed');
  const stopOld = h.start();
  await stopOld();
  assert.deepEqual(h.previews, []);
  assert.deepEqual(await h.snapshot(), before);
  s.gw.reopen();
  await h.sync();
  assert.deepEqual(h.previews, [prepared.runId]);
  assert.equal((await s.view(prepared.runId)).state, 'previewed');
});

test('9b preview-only host: executor disabled, apply refused, nothing written', async t => {
  const s = await e2e(t);
  const h = await s.addHost({ executor: false });
  const before = await h.snapshot();
  const p = await previewed(s, h);
  assert.equal(p.view.preview.executor, 'disabled');
  assert.deepEqual(p.view.derived, { authority: 'active', approvable: false, reason: 'executor-disabled' });
  fail(await s.web('apply', s.applyBody(p.view)), 400, 'request/invalid');
  await h.sync();
  assert.deepEqual(await h.snapshot(), before);
  assert.deepEqual(await h.tally(), {});
});

test('10 occupancy: busy or unknown at preview blocks; busy before execution waits without a write, then completes', async t => {
  for (const mode of ['busy', 'unknown']) {
    const s = await e2e(t);
    const h = await s.addHost();
    h.sf.occupancy.mode = mode;
    const before = await h.snapshot();
    const p = await previewed(s, h);
    assert.equal(p.view.state, 'blocked');
    assert.deepEqual(p.view.preview.blocking, [mode === 'busy' ? 'resource-busy' : 'occupancy-unknown']);
    assert.equal(p.view.preview.steps[0].reason, mode === 'busy' ? 'resource-busy' : 'occupancy-unknown');
    fail(await s.web('apply', s.applyBody(p.view)), 409, 'revision/conflict');
    assert.deepEqual(await h.snapshot(), before);
    assert.equal(h.sf.occupancy.claims, 0, 'preview never acquires');
  }
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  const volume = await names(h.sf.volume);
  h.sf.occupancy.mode = 'busy';
  const reports = h.reports().length;
  await h.sync();
  assert.equal(h.reports().length, reports, 'a transient resource-busy refusal is not reported');
  assert.equal((await s.view(runId)).state, 'approved');
  assert.deepEqual(await names(h.sf.volume), volume);
  assert.deepEqual(await h.tally(), {});
  assert.equal(await h.journal(runId), null, 'no journal: nothing was written');
  h.sf.occupancy.mode = 'normal';
  await h.sync();
  assert.equal((await consistent(s, h, runId)).state, 'succeeded');
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('10b two instances on one host targeting the same path: only one initializes', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { id: other } = await s.save('instance', { ...h.instance, workspaceId: 'ws2', preferred: false });
  const first = await h.prepare();
  const second = await h.prepare({ instanceId: other, expectedRevision: s.revision(other) });
  await h.sync();
  assert.deepEqual(new Set(h.previews), new Set([first.runId, second.runId]));
  for (const runId of [first.runId, second.runId]) ok(await s.web('apply', s.applyBody(await s.view(runId))));
  await h.sync();
  const result = Object.fromEntries(await Promise.all([first.runId, second.runId].map(async id => [id, (await s.view(id)).state])));
  assert.deepEqual(Object.values(result).sort(), ['failed', 'succeeded']);
  const loser = Object.keys(result).find(id => result[id] === 'failed');
  assert.equal((await s.view(loser)).journal.steps[0].reason, 'existing-environment');
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('10c a resumed run that finds its resources busy pauses without writing, then completes once free', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  await assert.rejects(h.sync({ hooks: { afterApplied: id => id === 'repository' && crash() } }));
  h.sf.occupancy.mode = 'busy';
  const frozen = await names(h.sf.volume);
  await h.sync();
  const j = await h.journal(runId);
  assert.equal(j.state, 'paused');
  assert.equal(j.reason, 'resource-busy');
  assert.deepEqual(await names(h.sf.volume), frozen);
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  h.sf.occupancy.mode = 'normal';
  await h.sync();
  assert.equal((await consistent(s, h, runId)).state, 'succeeded');
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('11 missing login: waiting-login until the owner signs in, then the next sweep completes', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  await h.sf.control('git-clone', 'login');
  await h.sync();
  const waiting = await consistent(s, h, runId);
  assert.equal(waiting.state, 'waiting-login');
  assert.deepEqual(waiting.journal.steps[2], { ...waiting.journal.steps[2], state: 'waiting-login', reason: 'login-required' });
  assert.doesNotMatch(JSON.stringify(h.reports().map(r => r.body)), /Username|example\.invalid|terminal prompts/);
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  assert.equal(waiting.journal.steps[2].attempt, 1);
  await h.sf.control('git-clone');
  const delivery = h.plans().at(-1).json.items[0].payload;
  assert.equal(await localLogin(h.sf, delivery, 1, {}, { ctx: h.ctx, journalDir: h.sf.journalDir, authority: () => !!h.channel.authority() }), true);
  // The host never retries on its own: without an explicit resume a sweep runs nothing.
  await h.sync();
  await h.sync();
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  assert.equal((await s.view(runId)).state, 'waiting-login');
  const resumed = ok(await s.web('resume', { operationId: op(), runId }));
  assert.equal(resumed.runId, runId);
  await h.sync();
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'succeeded');
  assert.equal(v.journal.steps[2].attempt, 2);
  assert.deepEqual(await h.tally(), { 'git:clone': 2, 'uv:venv': 1, 'uv:sync': 1 });
  fail(await s.web('resume', { operationId: op(), runId }), 409, 'revision/conflict');
});

test('11b no registration capability: waiting-manual, then the owner registers by hand and the next sweep completes', async t => {
  const s = await e2e(t);
  const h = await s.addHost({ fixture: { register: false } });
  const p = await previewed(s, h);
  assert.ok(p.view.preview.risks.includes('manual-registration'));
  assert.equal(p.view.preview.steps.find(x => x.stepId === 'workspace').status, 'manual');
  ok(await s.web('apply', s.applyBody(p.view)));
  const runId = p.prepared.runId;
  await h.sync();
  const waiting = await consistent(s, h, runId);
  assert.equal(waiting.state, 'waiting-manual');
  assert.equal(waiting.journal.steps[5].reason, 'registration-unavailable');
  h.sf.registry.set('ws1', h.sf.targetPath);
  const reports = h.reports().length;
  await h.sync();
  assert.equal((await s.view(runId)).state, 'waiting-manual', 'no retry without an explicit resume');
  // A sweep may only replay the unchanged waiting-manual receipt.
  assert.ok(h.reports().slice(reports).every(r => r.status === 200 && JSON.stringify(r.body.journal) === JSON.stringify(waiting.journal)),
    JSON.stringify(h.reports().slice(reports).map(r => [r.status, r.body.journal?.journalSeq, r.body.journal?.state])));
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  ok(await s.web('resume', { operationId: op(), runId }));
  await h.sync();
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'succeeded');
  assert.equal(v.journal.steps[5].workspaceId, 'ws1');
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  fail(await s.web('resume', { operationId: op(), runId }), 409, 'revision/conflict');
});

test('7b configuration change during execution: the host stops, the owner cancels, rollback and a new prepare work', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const before = await names(h.sf.volume);
  const { runId } = await approved(s, h);
  await h.sync({ hooks: { afterApplied: async id => { if (id === 'repository') await s.save('host', { ...h.host, maxParallel: 3 }, 1); } } });
  assert.equal(h.reports().at(-1).json.control, 'stop');
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  const v = await s.view(runId);
  assert.equal(v.derived.reason, 'environment-changed');
  fail(await s.web('prepare', h.prepareBody()), 409, 'revision/conflict');
  ok(await s.web('cancel', { operationId: op(), runId }));
  await h.sync();
  assert.equal((await consistent(s, h, runId)).state, 'cancelled');
  assert.deepEqual(await names(h.sf.volume), before);
  const again = await approved(s, h);
  await h.sync();
  assert.equal((await s.view(again.runId)).state, 'succeeded');
});

// --- Regressions for defects found by these drills (fixed in the implementation). ------------------------------

test('D1 cancel while a step is still in intent (crash after its action) removes what it created', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const before = await names(h.sf.volume);
  const { runId } = await approved(s, h);
  await assert.rejects(h.sync({ hooks: { afterAction: id => id === 'repository' && crash() } }));
  ok(await s.web('cancel', { operationId: op(), runId }));
  await h.sync();
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'cancelled');
  // Either everything this run created is gone, or the receipt must not claim a clean cancel.
  const repository = v.journal.steps[2];
  assert.ok(JSON.stringify(await names(h.sf.volume)) === JSON.stringify(before) || ['rollback-skipped', 'needs-verification'].includes(repository.state),
    `left ${JSON.stringify(await names(h.sf.volume))} while the receipt says ${repository.state}`);
});

for (const step of ['repository', 'tools']) test(`D2 crash recovery adopts the parent directories its interrupted ${step} step created`, async t => {
  const s = await e2e(t);
  const h = await s.addHost({ fixture: { staged: 'uv' } });
  const before = await names(h.sf.volume);
  const { runId } = await approved(s, h);
  await assert.rejects(h.sync({ hooks: { afterAction: id => id === step && crash() } }));
  // Resume (reconcile adopts the step), then cancel before the dependencies step.
  await h.sync({ hooks: { afterApplied: async id => { if (id === 'runtime') ok(await s.web('cancel', { operationId: op(), runId })); } } });
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'cancelled');
  assert.deepEqual(await names(h.sf.volume), before, 'a created parent directory survived the rollback');
});

test('D3 routine policy renewal during execution (policyRevision only) pauses or continues, then succeeds without repeating a step', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { renewPolicy } = await import('./environment-setup-e2e-fixture.mjs');
  const { runId } = await approved(s, h);
  await h.sync({ hooks: { afterApplied: id => { if (id === 'repository') renewPolicy(s.gw, h.hostId); } } });
  assert.ok(['paused', 'running', 'succeeded'].includes((await h.journal(runId)).state), (await h.journal(runId)).state);
  await h.sync();
  assert.equal((await h.journal(runId)).state, 'succeeded', `host journal ${(await h.journal(runId)).state}`);
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'succeeded');
  assert.ok(v.journal.steps.every(x => x.attempt === 1), JSON.stringify(v.journal.steps));
  assert.deepEqual(await h.tally(), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('D4a configuration change during execution: Gateway answers stop, host pauses and reports it, no more execute deliveries, cancel reclaims', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const before = await names(h.sf.volume);
  const { runId } = await approved(s, h);
  await h.sync({ hooks: { afterApplied: async id => { if (id === 'repository') await s.save('host', { ...h.host, maxParallel: 3 }, 1); } } });
  assert.ok(h.reports().some(r => r.json?.control === 'stop'));
  const j = await h.journal(runId);
  assert.equal(j.state, 'paused');
  assert.equal(j.reason, 'authority-changed');
  const v = await consistent(s, h, runId);
  assert.equal(v.state, 'paused');
  assert.equal(v.derived.reason, 'environment-changed');
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  const seq = Number(s.row(runId).delivery_seq);
  await h.sync();
  await h.sync();
  assert.equal(Number(s.row(runId).delivery_seq), seq, 'no execute delivery after the configuration changed');
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  ok(await s.web('cancel', { operationId: op(), runId }));
  await h.sync();
  assert.equal((await consistent(s, h, runId)).state, 'cancelled');
  assert.deepEqual(await names(h.sf.volume), before);
  const again = await approved(s, h);
  await h.sync();
  assert.equal((await s.view(again.runId)).state, 'succeeded');
});

test('D4b revocation by a new grant epoch and re-binding during execution: host pauses, cancel is signed with the new epochs and reclaims', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { renewPolicy } = await import('./environment-setup-e2e-fixture.mjs');
  const before = await names(h.sf.volume);
  const { runId } = await approved(s, h);
  await h.sync({ hooks: { afterApplied: id => { if (id === 'repository') renewPolicy(s.gw, h.hostId, 2); } } });
  const j = await h.journal(runId);
  assert.equal(j.state, 'paused');
  assert.equal(j.reason, 'authority-changed');
  assert.equal((await s.view(runId)).derived.authority, 'revoked');
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  // Re-binding the host is a configuration save; the old approval never executes again.
  await s.save('host', { ...h.host, maxParallel: 3 }, 1);
  const seq = Number(s.row(runId).delivery_seq);
  await h.sync();
  assert.equal(Number(s.row(runId).delivery_seq), seq);
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
  ok(await s.web('cancel', { operationId: op(), runId }));
  await h.sync();
  const cancel = h.plans().map(p => p.json?.items?.[0]).filter(Boolean).at(-1);
  assert.equal(cancel.payload.phase, 'cancel');
  assert.equal(cancel.payload.grantEpoch, 2, 'cancel delivery carries the new epochs');
  assert.equal((await consistent(s, h, runId)).state, 'cancelled');
  assert.deepEqual(await names(h.sf.volume), before);
  assert.deepEqual(await h.tally(), { 'git:clone': 1 });
});
