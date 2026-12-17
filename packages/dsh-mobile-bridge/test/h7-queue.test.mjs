import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDsh, makeProbe, makeTree, openHost, NO_STOP, stops } from './fixtures/task-stop.mjs';
import { buildCanceledInboxClosers } from '../lib/task-cordis-host.js';

for (const managed of [false, true]) for (const variant of ['extra-file', 'log-only', 'duplicate', 'wrong-lane']) {
  test(`H7 keep ambiguous queued input ${variant}, managed=${managed}`, async t => {
    const tree = makeTree(t), dsh = createDsh(['ws']), ctl = makeProbe(dsh);
    const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
    const env = openHost(t, { tree, dsh, ctl, state, managed });
    await env.host.recover();
    const sid = await env.bind('ws'), m = env.message('ws', sid, 'ctx_mixed');
    await env.submit(m);
    const agent = dsh.agents.get(sid);
    const msg = agent.inbox.nextTurn[0];
    const events = agent.session.snapshotEvents(0);
    const splice = events.find(e => e.type === 'agent/inbox/spliced');
    const file = { type: 'file', attachment: { attachmentId: 'sha256:' + 'a'.repeat(64), bytes: 1, name: 'x' } };
    if (variant === 'extra-file') msg.content.push(file);
    if (variant === 'log-only') splice.data.inserted[0].content.push(file);
    if (variant === 'duplicate') splice.data.inserted.push(structuredClone(msg));
    if (variant === 'wrong-lane') agent.inbox.nextStep.push(agent.inbox.nextTurn.shift());
    agent.session.snapshotEvents = () => structuredClone(events);
    let attempts = 0;
    const remove = agent.inbox.remove;
    agent.inbox.remove = id => { attempts++; return remove(id); };
    state.grantEpoch++;
    await env.host.reconcileGrants();
    console.log(JSON.stringify({ managed, variant, ...dsh.counts, probes: ctl.releases() }));
    assert.deepEqual(stops(dsh), NO_STOP);
    assert.equal(dsh.counts.inboxRemove, 0);
    assert.equal(attempts, 0);
    assert.equal(ctl.releases(), 0);
    if (variant === 'log-only' || variant === 'duplicate') {
      const row = env.host.db.prepare('SELECT text_digest FROM cordis_task_ops WHERE command_id=?').get(m.cmd.commandId);
      assert.equal(buildCanceledInboxClosers(events, env.requestId(m), row.text_digest), null);
    }
  });
}
