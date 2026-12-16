import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createDsh, makeProbe, makeTree, openHost, runningBotTurn, stops, NO_STOP, recovered } from "./fixtures/task-stop.mjs";

function log(label, value) {
  console.log(`T4-COUNTS ${JSON.stringify({ label, ...value })}`);
}

test("T4 revocation of a running managed Bot turn sends no stop, keeps it frozen and held, then frees only after the original turn ends", async t => {
  const { dsh, ctl, state, env, sid, m, agent } = await runningBotTurn(t);
  const botRun = env.requestId(m);
  state.grantEpoch = 4;
  for (let i = 1; i <= 3; i++) {
    const result = await env.host.reconcileGrants();
    assert.deepEqual(result, { confirmed: [], failed: [] }, "an undelivered stop is neither confirmed nor a retry error");
    assert.deepEqual(stops(dsh), NO_STOP);
    assert.equal(agent.active?.rpcId, botRun, "the Bot turn keeps running: nothing was sent to DSH");
    assert.deepEqual([env.record(m).state, env.record(m).releasable], ["held", false]);
    const [rec] = env.host.stopUndeliveredRecords();
    // The first tick checks in the withdrawal phase and again in the claim settle; later ticks only settle.
    assert.deepEqual({ ...rec, firstAt: 0, lastAt: 0 }, { sessionId: sid, commandIds: [m.cmd.commandId], cause: "withdrawn", attempts: i + 1, firstAt: 0, lastAt: 0 });
  }
  assert.equal(ctl.releases(), 0, "no release attempt while the original turn may run");
  assert.deepEqual(env.host.pendingWithdrawalSessions(), []);
  assert.equal(env.errors.filter(e => e.phase === "stop-undelivered").length, 1, "reported once per state change");
  await assert.rejects(env.status(m), { code: "permission/denied" });
  // Frozen: a new command on the root is refused before any prompt.
  await assert.rejects(env.submit(env.message("ws", sid, "ctx_next", { revision: 2 })), { code: "permission/denied" });
  assert.equal(dsh.counts.prompt, 1);

  // The original turn ends by itself; the owner then starts a new turn and queues another prompt in the same session.
  agent.finishTurn();
  agent.enqueue("owner_turn", "owner work");
  agent.startTurn();
  agent.enqueue("owner_queue", "owner later");
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "released");
  assert.equal(ctl.releases(), 1, "one release attempt, after the end");
  assert.deepEqual(env.host.stopUndeliveredRecords(), []);
  assert.deepEqual(stops(dsh), NO_STOP, "the owner's turn is never aborted");
  assert.equal(agent.active?.rpcId, "owner_turn");
  assert.deepEqual(agent.inbox.nextTurn.map(x => x.source.rpcId), ["owner_queue"], "the owner's queue is kept");
  assert.equal(dsh.counts.inboxRemove, 0);
  for (let i = 0; i < 2; i++) await env.host.reconcileGrants();
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(ctl.releases(), 1, "a released claim is not retried");
  log("revoke-running", { ...stops(dsh), releases: ctl.releases(), removes: dsh.counts.inboxRemove, prompts: dsh.counts.prompt });
});

test("T4 counterexample E: log lags the next turn; neither host aborts the owner's turn", async t => {
  for (const managed of [true, false]) {
    const { dsh, ctl, state, env, m, agent } = await runningBotTurn(t, { managed });
    // The Bot turn D ends in memory; its turn/end and the start of the owner's turn E are still unwritten.
    agent.lagLog = true;
    agent.finishTurn();
    agent.enqueue("owner_E", "owner work");
    agent.startTurn();
    state.grantEpoch = 4;
    const result = await env.host.reconcileGrants();
    if (managed) {
      assert.deepEqual(stops(dsh), NO_STOP);
      assert.equal(agent.active?.rpcId, "owner_E");
      assert.deepEqual(result.confirmed, []);
      assert.equal(env.record(m).state, "held");
      assert.equal(env.host.stopUndeliveredRecords().length, 1);
      agent.flushLog();
      await env.host.reconcileGrants();
      assert.equal(env.record(m).state, "released");
      assert.deepEqual(stops(dsh), NO_STOP);
      log("E-managed", { ...stops(dsh), releases: ctl.releases() });
    } else {
      // Before T6 this aborted owner_E once while its start was still buffered.
      assert.deepEqual(stops(dsh), NO_STOP);
      assert.deepEqual(result.confirmed, []);
      assert.equal(env.host.stopUndeliveredRecords().length, 1);
      log("E-unmanaged", stops(dsh));
    }
  }
});

test("T6 non-managed host freezes the Bot root on revocation without cancelling a session", async t => {
  const { dsh, state, env, sid, m, agent } = await runningBotTurn(t, { managed: false });
  const botRun = env.requestId(m);
  state.grantEpoch = 4;
  assert.deepEqual(await env.host.reconcileGrants(), { confirmed: [], failed: [] });
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(agent.active.rpcId, botRun);
  await env.host.reconcileGrants();
  assert.equal(env.host.stopUndeliveredRecords()[0].sessionId, sid);
});

test("T4 lease renewal failure and expiry of a running managed turn: tombstone, no stop, claim held, freed after the end", async t => {
  const { dsh, ctl, state, env, sid, m, agent } = await runningBotTurn(t, { leaseWindowMs: 150 });
  // Renewal fails (control plane stale) and the 150 ms lease runs out.
  state.age = null;
  const renewed = await env.host.renewLeases();
  assert.deepEqual(renewed.renewed, []);
  await delay(400);
  assert.equal(env.host.activeLeaseCount, 0);
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(agent.active?.rpcId, env.requestId(m));
  assert.equal(env.host.stopUndeliveredRecords()[0]?.cause, "expired");
  assert.deepEqual([env.record(m).state, env.record(m).releasable], ["held", false]);
  state.age = 0;
  await env.host.renewLeases();
  await env.host.reconcileGrants();
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(env.record(m).state, "held");
  assert.equal(ctl.releases(), 0);
  agent.finishTurn();
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "released");
  assert.deepEqual(env.host.stopUndeliveredRecords(), []);
  assert.equal(ctl.releases(), 1);
  // The expired root stays frozen.
  await assert.rejects(env.submit(env.message("ws", sid, "ctx_after", { revision: 2 })), { code: "permission/denied" });
  log("lease-expired", { ...stops(dsh), releases: ctl.releases() });
});

test("T4 a queued Bot input behind the owner's running turn is removed by id; the owner's turn and queue stay", async t => {
  const tree = makeTree(t), dsh = createDsh(["ws"]), ctl = makeProbe(dsh);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const env = openHost(t, { tree, dsh, ctl, state });
  await recovered(env);
  const sid = await env.bind("ws");
  const agent = dsh.agents.get(sid);
  const m = env.message("ws", sid, "ctx_queued");
  assert.equal((await env.submit(m))?.phase, "accepted");
  // The owner's turn takes the agent first; the Bot input waits in the queue between two owner items.
  agent.enqueueFront("owner_turn", "owner first");
  agent.startTurn();
  agent.enqueue("owner_queue", "owner later");
  state.grantEpoch = 4;
  const result = await env.host.reconcileGrants();
  assert.deepEqual(result.confirmed, [sid], "removing a pending Bot input is a delivered, exact stop");
  assert.equal(dsh.counts.inboxRemove, 1);
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(agent.active?.rpcId, "owner_turn");
  assert.deepEqual(agent.inbox.nextTurn.map(x => x.source.rpcId), ["owner_queue"]);
  assert.equal(env.record(m).state, "released");
  assert.equal(ctl.releases(), 1);
  assert.deepEqual(env.host.stopUndeliveredRecords(), []);
  log("bot-queued", { ...stops(dsh), removes: dsh.counts.inboxRemove, releases: ctl.releases() });
});

test("T4 in-flight receipt: a prompt admitted before revocation and answered after it sends no stop", async t => {
  for (const started of [true, false]) {
    const tree = makeTree(t), dsh = createDsh(["ws"]), ctl = makeProbe(dsh);
    const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
    const env = openHost(t, { tree, dsh, ctl, state });
    await recovered(env);
    const sid = await env.bind("ws");
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let admitted;
    const seen = new Promise(resolve => { admitted = resolve; });
    dsh.onPrompt(async agent => {
      if (started) agent.startTurn();
      admitted();
      await gate; // the receipt is in flight; DSH ignores the caller's abort after admission
    });
    const m = env.message("ws", sid, `ctx_inflight_${started}`);
    const pending = env.submit(m);
    await seen;
    state.grantEpoch = 4;
    // The withdrawal mark is synchronous; its stop phase waits for the session lock the submit holds.
    const reconciling = env.host.reconcileGrants();
    await delay(10);
    release();
    await assert.rejects(pending);
    await reconciling;
    assert.equal(dsh.counts.prompt, 1);
    assert.deepEqual(stops(dsh), NO_STOP);
    if (started) {
      assert.equal(dsh.agents.get(sid).active?.rpcId, env.requestId(m));
      assert.deepEqual([env.record(m).state, env.record(m).releasable], ["held", false]);
      assert.equal(env.host.stopUndeliveredRecords().length, 1);
      dsh.agents.get(sid).finishTurn();
      await env.host.reconcileGrants();
    } else {
      assert.equal(dsh.counts.inboxRemove, 1, "the still pending Bot input is removed by id");
    }
    assert.equal(env.record(m).state, "released");
    assert.deepEqual(stops(dsh), NO_STOP);
    log(`in-flight-${started ? "started" : "queued"}`, { ...stops(dsh), removes: dsh.counts.inboxRemove, releases: ctl.releases(), prompts: dsh.counts.prompt });
  }
});

test("T4 revocation then re-grant: the root stays frozen and held, competing work waits, nothing is stopped", async t => {
  const { dsh, ctl, state, env, sid, m, agent } = await runningBotTurn(t, {
    resources: tree => ({
      ws: [{ kind: "directory", path: tree.wt1 }, { kind: "databaseFile", path: tree.sharedDb }],
      ws2: [{ kind: "directory", path: tree.wt2 }, { kind: "databaseFile", path: tree.sharedDb }],
    }),
  });
  state.grantEpoch = 4;
  await env.host.reconcileGrants();
  state.grantEpoch = 3; // the same grant epoch is applied again
  for (let i = 0; i < 2; i++) await env.host.reconcileGrants();
  await env.host.renewLeases();
  assert.deepEqual(stops(dsh), NO_STOP);
  await assert.rejects(env.status(m), { code: "permission/denied" });
  await assert.rejects(env.submit(env.message("ws", sid, "ctx_reentry", { revision: 2 })), { code: "permission/denied" });
  state.grantEpoch = 5; // or a new epoch
  const s2 = await env.bind("ws2", "task_2");
  const other = env.message("ws2", s2, "ctx_other", { taskId: "task_2" });
  const refused = await env.submit(other);
  assert.deepEqual([refused.phase, refused.refusal], ["cancelled", "busy"], "the held claim still blocks shared resources");
  assert.equal(dsh.counts.prompt, 1);
  assert.equal(env.record(m).state, "held");
  agent.finishTurn();
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "released");
  const next = env.message("ws2", s2, "ctx_other2", { taskId: "task_2", revision: 2 });
  assert.equal((await env.submit(next))?.phase, "accepted");
  assert.deepEqual(stops(dsh), NO_STOP);
  log("revoke-regrant", { ...stops(dsh), releases: ctl.releases(), prompts: dsh.counts.prompt });
});

test("T4 shutdown and reopen with the DSH turn still live: no stop on close or recovery, the new process records undelivered", async t => {
  const { tree, dsh, ctl, state, env, sid, m, agent } = await runningBotTurn(t);
  const botRun = env.requestId(m);
  state.grantEpoch = 4;
  await env.host.reconcileGrants();
  env.close(); // Bridge shutdown: in-flight work is not stopped
  assert.deepEqual(stops(dsh), NO_STOP);
  const second = openHost(t, { tree, dsh, ctl, state, name: "a" });
  await second.host.recover();
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(agent.active?.rpcId, botRun);
  assert.deepEqual(second.host.stopUndeliveredRecords().map(r => [r.sessionId, r.cause]), [[sid, "withdrawn"]]);
  assert.deepEqual([second.record(m).state, second.record(m).releasable], ["held", false]);
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "held");
  agent.finishTurn();
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "released");
  assert.deepEqual(stops(dsh), NO_STOP);
  log("reopen-live", { ...stops(dsh), releases: ctl.releases() });
});

test("T4 cold reopen after a crash and unknown descendants: no stop, every release attempt is probe-gated and counted", async t => {
  const { tree, dsh, ctl, state, env, m, agent } = await runningBotTurn(t);
  const botRun = env.requestId(m);
  state.grantEpoch = 4;
  await env.host.reconcileGrants();
  env.close();
  dsh.simulateCrash();
  ctl.overrides.set(botRun, "unknown"); // descendants of the run cannot be verified
  const second = openHost(t, { tree, dsh, ctl, state, name: "a" });
  await second.host.recover();
  let prev = ctl.releases();
  for (let i = 1; i <= 3; i++) {
    await second.host.reconcileGrants();
    assert.equal(second.record(m).state, "held");
    assert.equal(ctl.releases(), prev, "no probe before the original trace ends");
    prev = ctl.releases();
    assert.equal(second.record(m).releasable, false);
  }
  assert.deepEqual(stops(dsh), NO_STOP);
  ctl.overrides.set(botRun, "stopped");
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "held");
  agent.finishTurn(); // Original terminal event finally reaches durable storage.
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "released");
  const total = ctl.releases();
  await second.host.reconcileGrants();
  assert.equal(ctl.releases(), total, "a released claim is not retried");
  log("cold-reopen-descendants", { ...stops(dsh), releases: ctl.releases() });
});

test("T4 a completed Bot turn with unknown descendants stays held through status, revocation and loops without a stop", async t => {
  const { dsh, ctl, state, env, m, agent } = await runningBotTurn(t);
  const botRun = env.requestId(m);
  agent.finishTurn();
  ctl.overrides.set(botRun, "unknown");
  assert.equal((await env.status(m))?.phase, "completed");
  assert.deepEqual([env.record(m).state, env.record(m).releasable], ["held", true]);
  const afterStatus = ctl.releases();
  assert.equal(afterStatus, 1);
  state.grantEpoch = 4;
  for (let i = 0; i < 3; i++) await env.host.reconcileGrants();
  await env.host.renewLeases();
  assert.equal(env.record(m).state, "held");
  assert.ok(ctl.releases() > afterStatus);
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.deepEqual(env.host.stopUndeliveredRecords(), [], "a finished original turn needs no stop");
  ctl.overrides.set(botRun, "stopped");
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "released");
  log("descendants-unknown", { ...stops(dsh), releases: ctl.releases() });
});
