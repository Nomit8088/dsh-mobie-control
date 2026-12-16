import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { NO_STOP, createDsh, makeProbe, makeTree, openHost, runningBotTurn, stops } from "./fixtures/task-stop.mjs";

function check(label, { dsh, ctl }, result, removes = 0) {
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.deepEqual(result.confirmed, []);
  assert.equal(dsh.counts.inboxRemove, removes);
  console.log("T6", JSON.stringify({ label, ...stops(dsh), removes, falseConfirmations: result.confirmed.length, releaseProbes: ctl.releases() }));
}

for (const managed of [false, true]) {
  test(`T6 old database and unavailable agent preserve original stop across reopen (managed=${managed})`, async t => {
    const f = await runningBotTurn(t, { managed });
    const { env, sid, m, agent, dsh, ctl, state } = f;
    const requestId = env.requestId(m);
    const running = await env.status(m);
    assert.equal(running.phase, "running");
    state.grantEpoch++;
    check("revoke", f, await env.host.reconcileGrants());
    const [first] = env.host.stopDiagnostics();
    assert.deepEqual([first.taskId, first.commandId, first.requestId, first.hostId, first.sessionId, first.cause],
      [m.cmd.taskId, m.cmd.commandId, requestId, m.cmd.hostId, sid, "withdrawn"]);
    assert.ok(first.possiblyRunning && first.descendantsUnknown && !first.released);
    // Legacy hosts had a tombstone and could mark the claim releasable on a missing agent.
    env.host.db.exec("DROP TABLE cordis_task_stops");
    if (managed) env.host.db.exec("UPDATE cordis_task_claims SET releasable=1");
    env.close();
    dsh.simulateCrash();
    state.nowMs += 1000;
    ctl.overrides.set(requestId, "stopped");
    const second = openHost(t, { ...f, managed });
    const [restored] = second.host.stopDiagnostics();
    assert.equal(restored.firstAt, first.firstAt);
    assert.equal(restored.requestId, requestId);
    second.host.options.agents = undefined;
    await second.host.recover();
    check("cold-no-registry", f, await second.host.reconcileGrants());
    assert.equal(ctl.releases(), 0);
    assert.equal(second.host.stopDiagnostics()[0].possiblyRunning, true);
    if (managed) assert.equal(second.record(m).releasable, false);
    await assert.rejects(second.status(m), { code: "permission/denied" });
    const [beforeClose] = second.host.stopDiagnostics();
    second.close();
    const third = openHost(t, { ...f, managed });
    assert.deepEqual(third.host.stopDiagnostics(), [beforeClose]);
    await third.host.recover();
    agent.finishTurn();
    ctl.overrides.set(requestId, "unknown");
    check("turn-ended-descendants-unknown", f, await third.host.reconcileGrants());
    const [ended] = third.host.stopDiagnostics();
    assert.equal(ended.possiblyRunning, false);
    assert.equal(ended.descendantsUnknown, true);
    assert.equal(ended.releaseReady, false);
    assert.equal(ended.firstAt, first.firstAt);
    assert.ok(ended.lastAt > first.firstAt);
    if (managed) {
      assert.equal(third.record(m).state, "held");
      const probe = third.ledger.probe;
      third.ledger.probe = (...args) => ({ ...probe(...args), worktree: "unknown" });
      ctl.overrides.set(requestId, "stopped");
      check("worktree-unknown", f, await third.host.reconcileGrants());
      assert.equal(third.record(m).state, "held");
      third.ledger.probe = probe;
      check("full-proof", f, await third.host.reconcileGrants());
      assert.equal(third.record(m).state, "released");
      assert.equal(third.host.stopDiagnostics()[0].released, true);
      assert.equal(third.host.stopDiagnostics()[0].releaseReady, true);
    }
    assert.equal(dsh.counts.prompt, 1);
  });

  test(`T6 stale log and mixed queue never cancel owner, explicit owner stop remains available (managed=${managed})`, async t => {
    const f = await runningBotTurn(t, { managed });
    const { agent, state, env, dsh, sid, m } = f;
    agent.lagLog = true;
    agent.finishTurn();
    agent.enqueue("owner", "owner");
    agent.startTurn();
    agent.enqueue("owner-next", "owner again");
    agent.inbox.nextStep.push({ id: "owner-step", source: { kind: "user", rpcId: env.requestId(m) }, content: [{ type: "text", text: "different" }] });
    state.grantEpoch++;
    check("lagging-owner", f, await env.host.reconcileGrants());
    assert.equal(agent.active.rpcId, "owner");
    assert.equal(agent.inbox.nextTurn[0].source.rpcId, "owner-next");
    assert.equal(agent.inbox.nextStep[0].id, "owner-step");
    await dsh.sessionController.cancel({ sessionId: sid });
    assert.deepEqual(dsh.counts.abortedTurns, ["owner"]);
    assert.equal(dsh.counts.controllerCancel, 1);
  });

  test(`T6 stale terminal receipt cannot defeat lease expiry (managed=${managed})`, async t => {
    const f = await runningBotTurn(t, { managed, leaseWindowMs: 150 });
    const { env, m, state, ctl } = f;
    env.host.db.prepare(`UPDATE task_commands SET receipt=json_set(receipt,'$.phase','completed','$.requestId','other')
      WHERE command_id=?`).run(m.cmd.commandId);
    state.age = null;
    assert.deepEqual((await env.host.renewLeases()).renewed, []);
    await delay(400);
    assert.equal(env.host.activeLeaseCount, 0);
    assert.equal(env.host.stopUndeliveredRecords()[0].cause, "expired");
    check("stale-receipt-expired", f, await env.host.reconcileGrants());
    assert.equal(ctl.releases(), 0);
    if (managed) assert.equal(env.record(m).releasable, false);
  });

  test(`T6 remove only one verified Bot message from mixed owner queues (managed=${managed})`, async t => {
    const tree = makeTree(t), dsh = createDsh(["ws"]), ctl = makeProbe(dsh);
    const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
    const env = openHost(t, { tree, dsh, ctl, state, managed });
    await env.host.recover();
    const sid = await env.bind("ws"), m = env.message("ws", sid, "ctx_mixed");
    await env.submit(m);
    const agent = dsh.agents.get(sid);
    agent.enqueueFront("owner", "active");
    agent.startTurn();
    agent.enqueue("owner-next", "queued");
    agent.inbox.nextStep.push({ id: "owner-step" });
    state.grantEpoch++;
    const result = await env.host.reconcileGrants();
    assert.deepEqual(result.confirmed, [sid]);
    assert.deepEqual(agent.inbox.nextTurn.map(m => m.source.rpcId), ["owner-next"]);
    assert.deepEqual(agent.inbox.nextStep, [{ id: "owner-step" }]);
    assert.equal(agent.active.rpcId, "owner");
    assert.equal(dsh.counts.inboxRemove, 1);
    assert.deepEqual(stops(dsh), NO_STOP);
    assert.equal(ctl.releases(), Number(managed));
    console.log("T6 mixed", { managed, ...stops(dsh), removes: 1, falseConfirmations: 0, releaseProbes: ctl.releases() });
  });
}
