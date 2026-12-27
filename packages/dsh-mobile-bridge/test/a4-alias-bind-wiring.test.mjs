// A4: discovery and bind use the ledger's read-only conflict view, so a known conflict creates and prompts nothing.
// Synthetic DSH, temp directories, a synthetic fence and the real host ledger. No real DSH, account or service.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { ALL_TASK_ACTIONS, CordisTaskHost } from "../lib/task-cordis-host.js";
import { TaskResourceClaims } from "../lib/task-resource-claims.js";
import { assembleSyntheticTaskResourceClaims, createInProcessDshObserver } from "../lib/task-resource-adapter.js";
import { coordinates, taskEnvironments } from "./fixtures/task-environment.mjs";
import { idle } from "./task-resource-claims.fixture.mjs";
import { createDsh, makeFence, makeTree } from "./task-resource-adapter.fixture.mjs";

const sha = text => createHash("sha256").update(text, "utf8").digest("hex");
const MACHINE = "mac-synthetic";
const owner = {
  platformId: "plat_test", accountId: "acc_owner1", nodeId: "bn_node1", botId: "bot_1", spaceId: "sp_1",
  threadId: "main", deviceId: "dev_1", deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
};
const otherThread = { ...owner, threadId: "topic_2" };
const command = (actor, hostId, taskId, kind, payload, revision = 1) => ({
  platformId: actor.platformId, accountId: actor.accountId, nodeId: actor.nodeId, botId: actor.botId, spaceId: actor.spaceId,
  hostId, taskId, kind, commandId: taskHash([taskId, kind, payload.contextId]), revision, payloadDigest: taskHash(payload),
});

/** Workspaces: the claimed tree, a symlink, a symlinked parent, a nested directory, a shared service, a free tree. */
function world(t) {
  const tree = makeTree(t, { withGit: false });
  const alias = join(tree.root, "repo-alias"), rootLink = join(tree.root, "root-link"), nested = join(tree.wt1, "nested");
  symlinkSync(tree.wt1, alias, process.platform === 'win32' ? 'junction' : 'dir');
  symlinkSync(tree.root, rootLink, process.platform === 'win32' ? 'junction' : 'dir');
  mkdirSync(nested);
  const svc = [{ kind: "service", id: "shared-svc" }];
  const map = { version: 1, workspaces: {
    ws_1: { revision: 1, directory: tree.wt1, shared: svc },
    ws_alias: { revision: 1, directory: alias, shared: [] },
    ws_parent: { revision: 1, directory: join(rootLink, "repo"), shared: [] },
    ws_nested: { revision: 1, directory: nested, shared: [] },
    ws_shared: { revision: 1, directory: tree.other, shared: [{ kind: "service", id: "SHARED-SVC" }] },
    ws_free: { revision: 1, directory: tree.wt2, shared: [] },
  } };
  // macOS firmlink: the same directory object under another canonical path, matched only by file identity.
  const firm = join("/System/Volumes/Data", tree.wt1);
  const firmlink = process.platform === "darwin" && existsSync(firm) && realpathSync.native(firm) !== tree.wt1 ? firm : undefined;
  if (firmlink) map.workspaces.ws_firm = { revision: 1, directory: firmlink, shared: [] };
  const dsh = createDsh({ ...(firmlink ? { ws_firm: firmlink } : {}), ws_1: tree.wt1, ws_alias: alias, ws_parent: join(rootLink, "repo"), ws_nested: nested,
    ws_shared: tree.other, ws_free: tree.wt2, ws_unmapped: tree.root });
  const fence = makeFence();
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 4, hooks: [] };
  return { tree, map, dsh, fence, state, firmlink };
}

function openHost(t, { tree, dsh, fence, map, state }, { conflicts = true } = {}) {
  const hostId = "h_a4";
  let host;
  const runOf = runId => {
    const record = host?.resourceClaimRecords().find(r => r.requestId === runId);
    return record && { sessionId: record.sessionId, settled: record.releasable };
  };
  const adapter = assembleSyntheticTaskResourceClaims({
    assembly: "synthetic-test", ledgerPath: tree.ledgerPath, machineId: MACHINE, map: () => map, fence: fence.fence,
    host: dsh.host, agents: () => dsh.agentRegistry, workspaceRegistry: () => dsh.workspaceRegistry,
    observers: [createInProcessDshObserver({ host: dsh.host, workspaceRegistry: () => dsh.workspaceRegistry, agents: () => dsh.agentRegistry, runOf }),
      { worktree: () => "clean" }],
  });
  const resourceClaims = conflicts ? adapter.resourceClaims
    : { ledger: adapter.ledger, resourcesFor: adapter.resourceClaims.resourcesFor };
  host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery,
    // A test hook may run inside the host's awaited environment read, like a concurrent writer would.
    taskEnvironments: async (account, workspace) => {
      for (const hook of state.hooks.splice(0)) hook(workspace);
      return taskEnvironments(account, workspace);
    },
    dbPath: join(tree.root, "task-host.sqlite"), hostId,
    sessionController: dsh.sessionController, sessions: () => dsh.sessionStore, agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence, workspaceRegistry: () => dsh.workspaceRegistry,
    grant: (acc, node) => (acc === owner.accountId && node === owner.nodeId ? state.grantEpoch : undefined),
    controlPollAgeMs: () => 0, now: () => state.nowMs, resourceClaims,
  });
  t.after(() => { host.close(); adapter.close(); });
  const bindRequest = (workspaceId, taskId = "task_1", actor = owner) => {
    const payload = {
      scope: actor, grantId: "g_1", actions: [...ALL_TASK_ACTIONS], contextId: `ctx_bind_${workspaceId}_${taskId}`,
      contextDigest: sha(workspaceId), expiresAt: state.nowMs + 120_000, target: { ...coordinates, hostId, workspaceId, grantEpoch: state.grantEpoch },
    };
    return { actor, cmd: command(actor, hostId, taskId, "bind", payload), payload };
  };
  return {
    host, ledger: adapter.ledger,
    bindRequest,
    runBind: b => host.run(b.cmd, b.payload, false, () => {}, b.actor),
    async bind(workspaceId, taskId, actor) {
      const bound = await this.runBind(bindRequest(workspaceId, taskId, actor));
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
    status: m => host.run(m.cmd, undefined, true, () => {}, m.actor),
    record: m => host.resourceClaimRecords().find(r => r.commandId === m.cmd.commandId),
    async discover(workspaceId, actor = owner, sessionId) {
      return (await host.discover({
        taskWrites: true, accountId: owner.accountId, authorize() {},
        taskLease: { payload: { purpose: "discover", botHostGrantEpoch: state.grantEpoch,
          policyRevision: coordinates.policyRevision, expiresAt: state.nowMs + 30_000 } },
      }, { scope: actor, filter: { workspaceId, ...(sessionId ? { sessionId } : {}) }, limit: 50 }))
        .items.map(item => ({ sessionId: item.sessionId, running: item.running, actions: item.enforceableActions }));
    },
  };
}

const IDLE = { sessionId: undefined, running: false, actions: [...ALL_TASK_ACTIONS] };
const WITHHELD = { sessionId: undefined, running: undefined, actions: [] };

/** The S3 situation: a Bot turn on ws_1 completed while the fence cannot prove its descendants stopped. */
async function heldRoot(t, options) {
  const w = world(t);
  const env = openHost(t, w, options);
  assert.deepEqual(await env.host.recover(), []);
  const sid = await env.bind("ws_1");
  const agent = w.dsh.agents.get(sid);
  const m = env.message("ws_1", sid, "ctx_original");
  assert.equal((await env.submit(m)).phase, "accepted");
  agent.finishTurn(agent.startTurn());
  assert.equal((await env.status(m)).phase, "completed");
  const [claim] = env.ledger.active();
  assert.equal(env.record(m).state, "held");
  return { ...w, env, sid, agent, m, claim };
}

/** A first bind refused before any host intent: denied, no receipt for its IDs, nothing created. */
async function bindRefused(env, dsh, workspaceId, taskId, actor) {
  const before = { ...dsh.counts };
  const b = env.bindRequest(workspaceId, taskId, actor);
  await assert.rejects(env.runBind(b), { code: "permission/denied" }, workspaceId);
  assert.equal(await env.host.run(b.cmd, undefined, true, () => {}, b.actor), null, `${workspaceId}: no host intent`);
  assert.deepEqual(dsh.counts, before, `${workspaceId}: no create or prompt`);
}

test("A4 alias, parent symlink, nested and shared-service workspaces are withheld and refuse bind with zero create", async t => {
  const { env, dsh, sid, m, claim, firmlink } = await heldRoot(t);
  t.diagnostic(`firmlink workspace checked: ${!!firmlink}`);
  for (const ws of ["ws_alias", "ws_parent", "ws_nested", "ws_shared", ...(firmlink ? ["ws_firm"] : [])]) {
    assert.deepEqual(await env.discover(ws), [WITHHELD], ws);
    await bindRefused(env, dsh, ws, `task_${ws}`);
  }
  // An unrelated tree stays usable. An unmapped workspace is unknown: never shown idle, but a bind still reaches
  // submit, where the ledger records a durable unverified refusal before any prompt.
  assert.deepEqual(await env.discover("ws_free"), [IDLE]);
  assert.deepEqual(await env.discover("ws_unmapped"), [WITHHELD]);
  const free = await env.bind("ws_free", "task_free");
  const unmapped = await env.bind("ws_unmapped", "task_unmapped");
  const u = env.message("ws_unmapped", unmapped, "ctx_unmapped", { taskId: "task_unmapped" });
  assert.equal((await env.submit(u)).refusal, "unverified");
  assert.deepEqual(dsh.counts, { created: 3, prompts: 1, actions: 1 });
  // The original three IDs still reconcile, and the pinned root keeps its fingerprint.
  assert.equal((await env.status(m)).phase, "completed");
  assert.deepEqual(await env.discover("ws_1", owner, sid), [{ sessionId: sid, running: true, actions: [...ALL_TASK_ACTIONS] }]);
  assert.deepEqual(env.ledger.active().map(c => c.claimId), [claim.claimId]);
  assert.ok(free);
});

test("A4 a cold held root still blocks alias discovery and bind", async t => {
  const { env, dsh, sid, agent, m } = await heldRoot(t);
  dsh.agents.delete(sid);
  assert.deepEqual(await env.discover("ws_alias"), [WITHHELD]);
  await bindRefused(env, dsh, "ws_alias", "task_alias");
  assert.equal((await env.status(m)).phase, "completed");
  dsh.agents.set(sid, agent);
  assert.deepEqual(dsh.counts, { created: 1, prompts: 1, actions: 1 });
});

test("A4 without the optional view the earlier behaviour remains: one empty alias session, prompt still refused", async t => {
  const { env, dsh } = await heldRoot(t, { conflicts: false });
  assert.deepEqual(await env.discover("ws_alias"), [IDLE]);
  const sa = await env.bind("ws_alias", "task_alias");
  const receipt = await env.submit(env.message("ws_alias", sa, "ctx_alias", { taskId: "task_alias" }));
  assert.deepEqual([receipt.phase, receipt.refusal], ["cancelled", "busy"]);
  assert.deepEqual(dsh.counts, { created: 2, prompts: 1, actions: 1 });
});

test("A4 concurrent binds before any claim both bind; concurrent first writes prompt once; original bind IDs still reconcile", async t => {
  const w = world(t);
  const { dsh } = w;
  const env = openHost(t, w);
  await env.host.recover();
  const b1 = env.bindRequest("ws_1"), b2 = env.bindRequest("ws_alias", "task_alias");
  const results = await Promise.all([env.runBind(b1), env.runBind(b2), env.runBind(b1)]);
  assert.deepEqual(results.slice(0, 2).map(r => r?.phase), ["bound", "bound"]);
  // A duplicate racing the first delivery only reads the open intent; the original IDs then reconcile to bound.
  assert.ok(["bound", "unknown"].includes(results[2].phase), results[2].phase);
  assert.deepEqual(await env.runBind(b1), results[0]);
  assert.deepEqual(dsh.counts, { created: 2, prompts: 0, actions: 0 }, "a duplicate bind creates nothing");
  const [s1, sa] = [results[0].sessionId, results[1].sessionId];
  const m1 = env.message("ws_1", s1, "ctx_1"), ma = env.message("ws_alias", sa, "ctx_a", { taskId: "task_alias" });
  const writes = await Promise.all([env.submit(m1), env.submit(ma)]);
  const phases = writes.map(r => `${r.phase}:${r.refusal}`).sort();
  assert.deepEqual(phases, ["accepted:undefined", "cancelled:busy"]);
  assert.equal(dsh.counts.prompts, 1, "the ledger lets exactly one first write prompt");
  const loser = writes[0].refusal ? m1 : ma;
  assert.deepEqual(JSON.parse(env.record(loser).reason), { state: "waiting", reason: "claim", kind: "directory" });
  // Now known: a third bind to either alias is refused; re-sending the original bind IDs returns their receipt.
  await bindRefused(env, dsh, "ws_alias", "task_alias_late");
  await bindRefused(env, dsh, "ws_1", "task_1_late");
  assert.deepEqual(await env.runBind(b2), results[1]);
  assert.deepEqual(await env.host.run(b1.cmd, undefined, true, () => {}, owner), results[0]);
  assert.deepEqual(dsh.counts, { created: 2, prompts: 1, actions: 0 });
});

test("A4 a workspace that turns busy after discovery: stale view is refused; a claim taken during bind leaves unknown, never cancelled or retried", async t => {
  const w = world(t);
  const { dsh, tree, state } = w;
  const env = openHost(t, w);
  await env.host.recover();
  const s1 = await env.bind("ws_1");
  assert.deepEqual(await env.discover("ws_alias"), [IDLE], "idle before the claim");
  assert.equal((await env.submit(env.message("ws_1", s1, "ctx_1"))).phase, "accepted");
  await bindRefused(env, dsh, "ws_alias", "task_alias");
  assert.deepEqual(dsh.counts, { created: 1, prompts: 1, actions: 0 });

  // Another process claims the free tree while a bind to it awaits the environment read.
  const other = new TaskResourceClaims(tree.ledgerPath, MACHINE, idle);
  t.after(() => other.close());
  let foreign;
  state.hooks.push(ws => {
    assert.equal(ws, "ws_free");
    const result = other.acquire({ owner: "o2", taskId: "t2", ownerRunId: "r2", resources: [{ kind: "directory", path: tree.wt2 }] });
    assert.equal(result.state, "acquired");
    foreign = result.claim;
  });
  const b = env.bindRequest("ws_free", "task_free");
  await assert.rejects(env.runBind(b), { code: "operation/unknown" });
  assert.ok(foreign, "the claim landed inside the bind");
  assert.deepEqual(dsh.counts, { created: 1, prompts: 1, actions: 0 }, "no session created");
  const unknown = await env.host.run(b.cmd, undefined, true, () => {}, owner);
  assert.equal(unknown.phase, "unknown");
  assert.equal(unknown.refusal, undefined);
  // Re-sending the same IDs only reconciles: still unknown, no create, also after the claim goes away.
  assert.deepEqual(await env.runBind(b), unknown);
  assert.equal(other.release(foreign).state, "released");
  assert.deepEqual(await env.runBind(b), unknown);
  assert.deepEqual(await env.host.run(b.cmd, undefined, true, () => {}, owner), unknown);
  assert.deepEqual(dsh.counts, { created: 1, prompts: 1, actions: 0 });
});

test("A4 cross-session takeover: another thread is refused until the fence proves the first run stopped", async t => {
  const { env, dsh, sid, m, fence } = await heldRoot(t);
  assert.deepEqual(await env.discover("ws_alias", otherThread), [WITHHELD]);
  await bindRefused(env, dsh, "ws_alias", "task_b", otherThread);
  fence.descendants.set(env.record(m).requestId, "stopped");
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "released");
  assert.deepEqual(await env.discover("ws_alias", otherThread), [IDLE]);
  const sb = await env.bind("ws_alias", "task_b", otherThread);
  const mb = env.message("ws_alias", sb, "ctx_b", { taskId: "task_b", actor: otherThread });
  assert.equal((await env.submit(mb)).phase, "accepted");
  // The first owner now loses: a new bind is refused, its next message is busy, its original IDs still reconcile.
  assert.deepEqual(await env.discover("ws_1"), [WITHHELD, { sessionId: sid, running: undefined, actions: [] }]);
  await bindRefused(env, dsh, "ws_1", "task_a2");
  const next = env.message("ws_1", sid, "ctx_next", { revision: 2 });
  const receipt = await env.submit(next);
  assert.deepEqual([receipt.phase, receipt.refusal], ["cancelled", "busy"]);
  assert.equal((await env.status(m)).phase, "completed");
  assert.equal(env.ledger.active().length, 1);
  assert.equal(env.record(mb).state, "held");
  assert.deepEqual(dsh.counts, { created: 2, prompts: 2, actions: 1 });
});
