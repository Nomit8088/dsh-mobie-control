// P8 regression: an exact report replay keeps the same receipt (runId, journalSeq) but is never a cached
// permission to continue. The continuation decision is re-read from the current delivery, the bound
// authority epochs, the approval, cancellation, the configuration and any newer delivery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { platformCanonicalJson } from '@dsh-mobile/protocol';
import { crash, e2e, ok, op, renewPolicy } from './environment-setup-e2e-fixture.mjs';

/** prepare → one sweep (preview) → apply with every acknowledgement the view asks for. */
async function approved(s, h) {
  const prepared = await h.prepare();
  await h.sync();
  const view = await s.view(prepared.runId);
  ok(await s.web('apply', s.applyBody(view)));
  return prepared;
}

/**
 * A run frozen after the repository step applied: the last report the Gateway accepted is the boundary
 * before the repository step — a `continue` receipt whose journalSeq still equals the Gateway's journalSeq.
 */
async function frozen(t) {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  await assert.rejects(h.sync({ hooks: { afterApplied: id => id === 'repository' && crash() } }));
  const report = h.reports().filter(r => r.status === 200 && r.body.phase === 'execute' && r.json?.control === 'continue').at(-1);
  assert.ok(report, 'a continue report was accepted before the freeze');
  assert.equal(report.body.journal.journalSeq, (await s.view(runId)).journal.journalSeq);
  return { s, h, runId, report };
}

const control = async response => response.status === 200 ? JSON.parse(response.text).control : undefined;

test('P8 replay after a lost response and a cancel answers cancel, not continue, and never enters repository', async t => {
  const s = await e2e(t);
  const h = await s.addHost();
  const { runId } = await approved(s, h);
  const send = h.channel.transport.send.bind(h.channel.transport);
  const actions = [];
  let cancel, seq;
  h.channel.transport.send = async (...args) => {
    const response = await send(...args);
    const j = h.reports().at(-1)?.body.journal;
    if (!cancel && j?.steps[1].state === 'done' && j.steps[2].state === 'pending') {
      seq = j.journalSeq;
      cancel = ok(await s.web('cancel', { operationId: op(), runId }));
      throw new Error('lost response');
    }
    return response;
  };
  await h.sync({ hooks: { afterAction: async id => { if (cancel) actions.push(id); } } });
  assert.equal(cancel?.state, 'cancel-requested');
  assert.ok(!actions.includes('repository'), `repository action ran after the cancel: ${JSON.stringify(actions)}`);
  const replies = h.reports().filter(x => x.body.journal?.journalSeq === seq).map(x => x.json);
  assert.deepEqual(replies.map(x => x.control), ['continue', 'cancel'], 'the replayed receipt recomputes control from the current state');
  assert.equal(replies[0].runId, replies[1].runId);
  assert.equal(replies[0].journalSeq, replies[1].journalSeq, 'the replayed receipt keeps its journalSeq');
  assert.equal((await s.view(runId)).state, 'cancelled');
  assert.equal((await h.tally())['git:clone'] ?? 0, 0, 'no repository step after the cancel');
});

test('P8 replay of an unchanged continue receipt returns the same receipt and repeats no action', async t => {
  const { s, h, runId, report } = await frozen(t);
  const before = await h.tally();
  const response = await s.hostCall(h.hostId, 'report', report.body);
  assert.equal(response.status, 200);
  const json = JSON.parse(response.text);
  assert.deepEqual(json, report.json, 'same receipt while the state did not change');
  assert.equal(json.control, 'continue');
  assert.deepEqual(await h.tally(), before, 'a replay runs no action');
  assert.equal((await s.view(runId)).state, 'running');
});

test('P8 replay after a grant epoch change must not continue', async t => {
  const { s, h, report } = await frozen(t);
  renewPolicy(s.gw, h.hostId, 2);
  const response = await s.hostCall(h.hostId, 'report', report.body);
  assert.notEqual(response.status, 200, 'the old grant epoch no longer carries authority');
  // Re-binding the host makes the gateway reach the delivery check again: the old epochs still must not continue.
  await s.save('host', { ...h.host, maxParallel: 3 }, 1);
  const rebound = await s.hostCall(h.hostId, 'report', report.body);
  assert.equal(rebound.status, 409);
  assert.notEqual(await control(rebound), 'continue');
});

test('P8 replay after a host epoch change must not continue', async t => {
  const { s, h, report } = await frozen(t);
  const { db } = s.gw.store;
  const row = db.prepare('SELECT body FROM platform_control_policies WHERE host_id=? ORDER BY revision DESC LIMIT 1').get(h.hostId);
  const policy = JSON.parse(row.body), revision = policy.policyRevision + 1;
  db.prepare("UPDATE platform_control_hosts SET entity=json_set(entity,'$.appliedRevision',?,'$.desiredRevision',?,'$.hostEpoch',2) WHERE host_id=?")
    .run(revision, revision, h.hostId);
  db.prepare('INSERT INTO platform_control_policies(host_id,revision,body) VALUES (?,?,?)')
    .run(h.hostId, revision, platformCanonicalJson({ ...policy, policyRevision: revision, hostEpoch: 2 }));
  const response = await s.hostCall(h.hostId, 'report', report.body);
  assert.notEqual(response.status, 200, 'the old host epoch no longer carries authority');
  await s.save('host', { ...h.host, maxParallel: 3 }, 1);
  const rebound = await s.hostCall(h.hostId, 'report', report.body);
  assert.equal(rebound.status, 409);
  assert.notEqual(await control(rebound), 'continue');
});

test('P8 replay after the approval expired must not continue', async t => {
  const { s, h, runId, report } = await frozen(t);
  s.expire(runId);
  const response = await s.hostCall(h.hostId, 'report', report.body);
  assert.equal(response.status, 200);
  const json = JSON.parse(response.text);
  assert.equal(json.control, 'stop', 'an expired approval turns the replayed receipt into stop');
  assert.equal(json.journalSeq, report.json.journalSeq, 'the replay still answers the same receipt');
});

test('P8 replay after a configuration change must not continue', async t => {
  const { s, h, report } = await frozen(t);
  await s.save('host', { ...h.host, maxParallel: 3 }, 1);
  const response = await s.hostCall(h.hostId, 'report', report.body);
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.text).control, 'stop');
});

test('P8 replay after a newer delivery was issued must not continue', async t => {
  const { s, h, report } = await frozen(t);
  const page = ok(await s.hostCall(h.hostId, 'plan', {}));
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].payload.deliverySeq, report.body.deliverySeq + 1, 'a newer delivery has a new deliverySeq');
  const response = await s.hostCall(h.hostId, 'report', report.body);
  assert.equal(response.status, 409, 'the old deliverySeq no longer matches the current delivery');
  assert.notEqual(await control(response), 'continue');
});
