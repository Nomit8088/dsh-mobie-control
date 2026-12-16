import assert from "node:assert/strict";
import test from "node:test";
import { runningBotTurn, openHost, stops, NO_STOP } from "./fixtures/task-stop.mjs";

test("revocation fences a competing workspace request until the whole run is accounted for", async t => {
  const { env, state, dsh, agent, m, ctl } = await runningBotTurn(t, {
    resources: tree => ({ ws2: [{ kind: "directory", path: tree.wt1 }] }),
  });
  state.grantEpoch++;
  await env.host.reconcileGrants();
  const taskId = "task_competing";
  await assert.rejects(env.bind("ws", "task_direct"));
  const sid = await env.bind("ws2", taskId);
  let revision = 0;
  const submit = id => env.submit(env.message("ws2", sid, id, { taskId, revision: ++revision }));
  assert.equal((await submit("ctx_busy"))?.refusal, "busy");
  assert.equal(env.record(m).state, "held");
  assert.equal(dsh.counts.prompt, 1);
  const original = env.requestId(m);
  assert.ok(original);
  ctl.overrides.set(original, "unknown");
  agent.finishTurn();
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "held");
  assert.equal((await submit("ctx_unverified"))?.refusal, "busy");
  assert.equal(dsh.counts.prompt, 1);
  ctl.overrides.clear();
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "released");
  assert.equal((await submit("ctx_clear"))?.phase, "accepted");
  assert.equal(dsh.counts.prompt, 2);
  assert.deepEqual(stops(dsh), NO_STOP);
  console.log("workspace competition", dsh.counts, ctl.calls);
});

test("reopening a legacy root during owner continuation preserves the owner queue", async t => {
  const f = await runningBotTurn(t, { managed: false });
  f.env.close();
  f.agent.lagLog = true;
  f.agent.finishTurn();
  f.agent.enqueue("owner_next", "current");
  f.agent.startTurn();
  f.agent.enqueue("owner_waiting", "later");
  f.state.grantEpoch++;
  const reopened = openHost(t, { ...f, managed: false });
  await reopened.host.recover();
  await reopened.host.reconcileGrants();
  assert.deepEqual(stops(f.dsh), NO_STOP);
  assert.equal(f.agent.active?.rpcId, "owner_next");
  assert.deepEqual(f.agent.inbox.nextTurn.map(x => x.source.rpcId), ["owner_waiting"]);
  assert.equal(f.dsh.counts.inboxRemove, 0);
  assert.ok(reopened.host.stopUndeliveredRecords().some(r => r.sessionId === f.sid));
  console.log("legacy reopen", f.dsh.counts);
});
