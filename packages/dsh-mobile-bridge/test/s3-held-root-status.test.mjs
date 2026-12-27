// S3: an exact-sessionId lookup of a held managed root keeps its fingerprint for the original command only.
// Synthetic DSH, temp directories, a synthetic fence and the real host ledger. No real DSH, account or service.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { ALL_TASK_ACTIONS, CordisTaskHost } from "../lib/task-cordis-host.js";
import { assembleSyntheticTaskResourceClaims, createInProcessDshObserver } from "../lib/task-resource-adapter.js";
import { coordinates, taskEnvironments } from "./fixtures/task-environment.mjs";
import { createDsh, makeFence, makeTree } from "./task-resource-adapter.fixture.mjs";

const sha = text => createHash("sha256").update(text, "utf8").digest("hex");
const DAY = 24 * 3600_000;
const owner = {
  platformId: "plat_test", accountId: "acc_owner1", nodeId: "bn_node1", botId: "bot_1", spaceId: "sp_1",
  threadId: "main", deviceId: "dev_1", deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
};
const otherThread = { ...owner, threadId: "topic_2" };
const command = (actor, hostId, taskId, kind, payload, revision = 1) => ({
  platformId: actor.platformId, accountId: actor.accountId, nodeId: actor.nodeId, botId: actor.botId, spaceId: actor.spaceId,
  hostId, taskId, kind, commandId: taskHash([taskId, kind, payload.contextId]), revision, payloadDigest: taskHash(payload),
});

function openHost(t, { tree, dsh, fence, map, state, name = "a" }) {
  const hostId = "h_s3";
  let host;
  const runOf = runId => {
    const record = host?.resourceClaimRecords().find(r => r.requestId === runId);
    return record && { sessionId: record.sessionId, settled: record.releasable };
  };
  const adapter = assembleSyntheticTaskResourceClaims({
    assembly: "synthetic-test", ledgerPath: tree.ledgerPath, machineId: "mac-synthetic", map: () => map, fence: fence.fence,
    host: dsh.host, agents: () => dsh.agentRegistry, workspaceRegistry: () => dsh.workspaceRegistry,
    observers: [createInProcessDshObserver({ host: dsh.host, workspaceRegistry: () => dsh.workspaceRegistry, agents: () => dsh.agentRegistry, runOf }),
      { worktree: () => "clean" }],
  });
  host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery,
    taskEnvironments, dbPath: join(tree.root, `task-host-${name}.sqlite`), hostId,
    sessionController: dsh.sessionController, sessions: () => dsh.sessionStore, agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence, workspaceRegistry: () => dsh.workspaceRegistry,
    grant: (acc, node) => (acc === owner.accountId && node === owner.nodeId ? state.grantEpoch : undefined),
    controlPollAgeMs: () => state.age ?? 0, now: () => state.nowMs, resourceClaims: adapter.resourceClaims,
  });
  let closed = false;
  const close = () => { if (!closed) { closed = true; host.close(); adapter.close(); } };
  t.after(close);
  const env = {
    host, ledger: adapter.ledger, close,
    async bind(workspaceId, taskId = "task_1", actor = owner) {
      const payload = {
        scope: actor, grantId: "g_1", actions: [...ALL_TASK_ACTIONS], contextId: `ctx_bind_${workspaceId}_${taskId}`,
        contextDigest: sha(workspaceId), expiresAt: state.nowMs + 120_000, target: { ...coordinates, hostId, workspaceId, grantEpoch: state.grantEpoch },
      };
      const bound = await host.run(command(actor, hostId, taskId, "bind", payload), payload, false, () => {}, actor);
      assert.equal(bound?.phase, "bound");
      return bound.sessionId;
    },
    message(workspaceId, sessionId, contextId, { taskId = "task_1", revision = 1, actor = owner } = {}) {
      const payload = {
        scope: actor, grantId: "g_1", actions: [...ALL_TASK_ACTIONS], contextId, contextDigest: sha(contextId),
        expiresAt: state.nowMs + 120_000, target: { ...coordinates, hostId, workspaceId, sessionId, grantEpoch: state.grantEpoch },
        messages: [{ text: `run ${contextId}` }],
      };
      return { actor, cmd: command(actor, hostId, taskId, "message", payload, revision), payload };
    },
    submit: m => host.run(m.cmd, m.payload, false, () => {}, m.actor),
    // Digest-only status (task/status without payload) and status with the original payload.
    status: (m, actor = m.actor) => host.run(m.cmd, undefined, true, () => {}, actor),
    replayStatus: m => host.run(m.cmd, m.payload, true, () => {}, m.actor),
    record: m => host.resourceClaimRecords().find(r => r.commandId === m.cmd.commandId),
    async discover(filter, actor = owner) {
      return (await host.discover({
        taskWrites: true, accountId: owner.accountId, authorize() {},
        taskLease: { payload: { purpose: "discover", botHostGrantEpoch: state.grantEpoch,
          policyRevision: coordinates.policyRevision, expiresAt: state.nowMs + 30_000 } },
      }, { scope: actor, filter, limit: 50 })).items.map(item => ({ sessionId: item.sessionId, running: item.running, actions: item.enforceableActions }));
    },
  };
  return env;
}

/** One root whose Bot turn completed while the fence cannot prove its descendants stopped. */
test("managed live revocation leaves stop undelivered without cancelling the session", async t => {
  const { env, m, sid, state, cancels } = await runningRoot(t);
  state.grantEpoch++;
  for (let i = 0; i < 2; i++) {
    const result = await env.host.reconcileGrants();
    assert.deepEqual(result.confirmed, []);
    assert.deepEqual(result.failed, []);
    assert.deepEqual(env.host.stopUndeliveredRecords().map(r => [r.sessionId, r.commandIds]), [[sid, [m.cmd.commandId]]]);
    assert.deepEqual(cancels, []);
    assert.equal(env.record(m).state, "held");
    assert.equal(env.ledger.active().length, 1);
  }
});

async function runningRoot(t) {
  const tree = makeTree(t, { withGit: false });
  const alias = join(tree.root, "repo-alias");
  symlinkSync(tree.wt1, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const map = { version: 1, workspaces: { ws_1: { revision: 1, directory: tree.wt1, shared: [] }, ws_alias: { revision: 1, directory: alias, shared: [] } } };
  const dsh = createDsh({ ws_1: tree.wt1, ws_alias: alias });
  const cancels = [];
  dsh.sessionController.cancel = async req => { cancels.push(["controller", req.sessionId]); };
  const fence = makeFence();
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 4 };
  const ctx = { tree, map, dsh, fence, state, cancels };
  ctx.env = openHost(t, ctx);
  assert.deepEqual(await ctx.env.host.recover(), []);
  const sid = await ctx.env.bind("ws_1");
  const agent = dsh.agents.get(sid);
  const cancel = agent.cancel;
  agent.cancel = (...args) => { cancels.push(["agent", sid]); return cancel.apply(agent, args); };
  const m = ctx.env.message("ws_1", sid, "ctx_original");
  assert.equal((await ctx.env.submit(m)).phase, "accepted");
  return Object.assign(ctx, { sid, m, agent, turn: agent.startTurn() });
}

async function heldRoot(t) {
  const ctx = await runningRoot(t);
  const { sid, m, agent, dsh, cancels } = ctx;
  agent.finishTurn(ctx.turn);
  assert.equal((await ctx.env.status(m)).phase, "completed");
  assert.equal(ctx.env.record(m).state, "held");
  const [claim] = ctx.env.ledger.active();
  assert.ok(claim);
  Object.assign(ctx, { sid, m, agent, claim });
  // Nothing on this path may submit, release, stop or create anything beyond `extraCreated`.
  ctx.frozen = (label, extraCreated = 0) => {
    assert.deepEqual(dsh.counts, { created: 1 + extraCreated, prompts: 1, actions: 1 }, `${label}: create/prompt/effect`);
    assert.deepEqual(ctx.env.ledger.active(), [claim], `${label}: ledger`);
    assert.equal(ctx.env.record(m).state, "held", `${label}: original claim`);
    assert.deepEqual(cancels, [], `${label}: no automatic session stop`);
  };
  ctx.frozen("setup");
  return ctx;
}

async function refusedBusy(ctx, m) {
  const receipt = await ctx.env.submit(m);
  assert.deepEqual([receipt.phase, receipt.refusal], ["cancelled", "busy"]);
  assert.deepEqual(JSON.parse(ctx.env.record(m).reason), { state: "waiting", reason: "claim", kind: "directory" });
  // The lost reply is answered by the original command only, never by a new submission.
  assert.deepEqual(await ctx.env.status(m), receipt);
  assert.deepEqual(await ctx.env.replayStatus(m), receipt);
  assert.deepEqual(await ctx.env.submit(m), receipt);
  return receipt;
}

test("S3 pinned lookup: only the exact held root is pinned running; the rest of the workspace is withheld", async t => {
  const ctx = await heldRoot(t);
  const { env, sid } = ctx;
  assert.deepEqual(await env.discover({ workspaceId: "ws_1", sessionId: sid }), [{ sessionId: sid, running: true, actions: [...ALL_TASK_ACTIONS] }]);
  // Without the exact session the root and the workspace are unknown, never idle, and expose no action.
  assert.deepEqual(await env.discover({ workspaceId: "ws_1" }), [
    { sessionId: undefined, running: undefined, actions: [] }, { sessionId: sid, running: undefined, actions: [] }]);
  // Repeated lookups of the original command never release a claim whose descendants are unknown.
  for (let i = 0; i < 3; i++) {
    assert.equal((await env.status(ctx.m)).phase, "completed");
    assert.equal((await env.replayStatus(ctx.m)).phase, "completed");
    await env.host.reconcileGrants();
  }
  ctx.frozen("repeated lookups");
});

test("S3 another task, another thread and altered original IDs cannot submit or release through status", async t => {
  const ctx = await heldRoot(t);
  const { env, sid, m } = ctx;
  // Same account and thread, another task: the root's owner key includes the task.
  const other = env.message("ws_1", sid, "ctx_other_task", { taskId: "task_2" });
  await assert.rejects(env.submit(other), { code: "permission/denied" });
  await assert.rejects(env.replayStatus(other), { code: "permission/denied" });
  assert.equal(await env.status(other), null, "no receipt exists for a command never journaled");
  // Another thread of the same account: the root is invisible and its commands are denied.
  assert.deepEqual(await env.discover({ workspaceId: "ws_1", sessionId: sid }, otherThread), []);
  const thread = env.message("ws_1", sid, "ctx_original", { actor: otherThread });
  await assert.rejects(env.submit(thread), { code: "permission/denied" });
  await assert.rejects(env.status(m, otherThread), { code: "permission/denied" });
  // The original command with one ID changed.
  await assert.rejects(env.status({ ...m, cmd: { ...m.cmd, taskId: "task_2" } }), { code: "permission/denied" });
  await assert.rejects(env.status({ ...m, cmd: { ...m.cmd, payloadDigest: "0".repeat(64) } }), { code: "permission/denied" });
  assert.equal(await env.status({ ...m, cmd: { ...m.cmd, commandId: taskHash(["task_1", "message", "forged"]) } }), null);
  await assert.rejects(env.replayStatus({ ...m, payload: { ...m.payload, messages: [{ text: "other" }] } }), { code: "permission/denied" });
  ctx.frozen("other task/thread/ids");
});

test("S3 the owner's next command, concurrent first writes and a same-directory alias are refused before prompt", async t => {
  const ctx = await heldRoot(t);
  const { env, sid, m } = ctx;
  await refusedBusy(ctx, env.message("ws_1", sid, "ctx_next", { revision: 2 }));
  // Concurrent first writes of one new command, another new command and original lookups.
  const twin = env.message("ws_1", sid, "ctx_twin", { revision: 3 });
  const third = env.message("ws_1", sid, "ctx_third", { revision: 4 });
  const results = await Promise.allSettled([env.submit(twin), env.submit(twin), env.submit(third), env.status(m), env.replayStatus(m)]);
  for (const [i, r] of results.slice(0, 3).entries()) {
    assert.equal(r.status, "fulfilled", `writer ${i}`);
    // A duplicate racing the first writer only reads the still-open intent: unknown, never a second claim attempt.
    assert.ok(["cancelled:busy", "unknown:undefined"].includes(`${r.value.phase}:${r.value.refusal}`), `writer ${i}`);
  }
  for (const w of [twin, third]) assert.deepEqual([(await env.status(w)).refusal, (await env.replayStatus(w)).refusal], ["busy", "busy"]);
  assert.deepEqual(results.slice(3).map(r => r.value?.phase), ["completed", "completed"]);
  assert.equal(env.host.resourceClaimRecords().filter(r => r.commandId === twin.cmd.commandId).length, 1);
  ctx.frozen("concurrent first writes");
  // The alias reaches the same directory. A4: discovery uses the ledger's file identity and never shows the alias
  // workspace idle, and a first bind is denied before any intent or session (was: one extra empty session).
  // A message on an alias session bound before the claim is refused busy in a4-alias-bind-wiring.test.mjs.
  assert.deepEqual(await env.discover({ workspaceId: "ws_alias" }), [{ sessionId: undefined, running: undefined, actions: [] }]);
  await assert.rejects(env.bind("ws_alias", "task_alias"), { code: "permission/denied" });
  ctx.frozen("alias", 0);
});

test("S3 cold root, restart and long unknown descendants never release or advertise idle", async t => {
  const ctx = await heldRoot(t);
  const { sid, m, agent, dsh } = ctx;
  dsh.agents.delete(sid);
  assert.deepEqual(await ctx.env.discover({ workspaceId: "ws_1", sessionId: sid }), [{ sessionId: sid, running: undefined, actions: [] }]);
  assert.equal((await ctx.env.status(m)).phase, "completed");
  await refusedBusy(ctx, ctx.env.message("ws_1", sid, "ctx_cold", { revision: 2 }));
  ctx.frozen("cold");
  dsh.agents.set(sid, agent);

  // Restart: a new host instance over the same files.
  ctx.env.close();
  ctx.env = openHost(t, { ...ctx, name: "a" });
  await ctx.env.host.recover();
  assert.deepEqual(await ctx.env.discover({ workspaceId: "ws_1", sessionId: sid }), [{ sessionId: sid, running: true, actions: [...ALL_TASK_ACTIONS] }]);
  assert.equal((await ctx.env.status(m)).phase, "completed");
  ctx.frozen("restart");

  // Thirty days with descendants unknown: the original authorization expires, its lookup is denied, nothing is released.
  ctx.state.nowMs += 30 * DAY;
  await assert.rejects(ctx.env.status(m), { code: "permission/denied" });
  await assert.rejects(ctx.env.replayStatus(m), { code: "permission/denied" });
  await ctx.env.host.reconcileGrants();
  await ctx.env.host.renewLeases();
  assert.deepEqual(await ctx.env.discover({ workspaceId: "ws_1", sessionId: sid }), [{ sessionId: sid, running: true, actions: [...ALL_TASK_ACTIONS] }]);
  await refusedBusy(ctx, ctx.env.message("ws_1", sid, "ctx_month", { revision: 3 }));
  ctx.frozen("long occupancy");
});

test("S3 revocation denies lookups, keeps the claim and stops no session", async t => {
  const ctx = await heldRoot(t);
  const { env, sid, m } = ctx;
  ctx.state.grantEpoch += 1;
  await assert.rejects(env.status(m), { code: "permission/denied" });
  await env.host.reconcileGrants();
  await env.host.reconcileGrants();
  await assert.rejects(env.status(m), { code: "permission/denied" });
  await assert.rejects(env.replayStatus(m), { code: "permission/denied" });
  await assert.rejects(env.submit(env.message("ws_1", sid, "ctx_revoked", { revision: 2 })), { code: "permission/denied" });
  // The withdrawn root is releasable in principle, but the fence still reports unknown descendants.
  assert.equal(env.host.resourceClaimRecords().find(r => r.commandId === m.cmd.commandId).releasable, true);
  ctx.frozen("revoked");
});

test("S3 late receipts of the original command cannot release or replace a later run", async t => {
  const ctx = await heldRoot(t);
  const { env, sid, m, fence, dsh } = ctx;
  fence.descendants.set(env.record(m).requestId, "stopped");
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "released");
  const next = env.message("ws_1", sid, "ctx_after", { revision: 2 });
  assert.equal((await env.submit(next)).phase, "accepted");
  const [later] = env.ledger.active();
  assert.equal(env.record(next).state, "held");
  for (let i = 0; i < 2; i++) {
    assert.equal((await env.status(m)).phase, "completed");
    assert.equal((await env.replayStatus(m)).phase, "completed");
    assert.equal((await env.submit(m)).phase, "completed");
  }
  await env.host.reconcileGrants();
  assert.deepEqual(env.ledger.active(), [later]);
  assert.equal(env.record(next).state, "held");
  assert.deepEqual(dsh.counts, { created: 1, prompts: 2, actions: 1 });
  assert.deepEqual(ctx.cancels, []);
});
