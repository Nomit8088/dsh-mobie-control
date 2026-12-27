import { coordinates, taskEnvironments } from './fixtures/task-environment.mjs';
// M1-C: P5 resource adapter (trusted host map, observers, synthetic fence) composed into CordisTaskHost.
// Temp directories, temp Git repositories, loopback listeners and temp SQLite only. The fence is synthetic.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, openSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { ALL_TASK_ACTIONS, CordisTaskHost } from "../lib/task-cordis-host.js";
import {
  TASK_RESOURCE_OBSERVER_PLATFORMS, assembleSyntheticTaskResourceClaims, createGitWorktreeObserver, createInProcessDshObserver,
  createOpenFileObserver, createTaskResourceInventory, createTaskResourceProbe, parseTaskResourceMap,
} from "../lib/task-resource-adapter.js";
import { GIT, LSOF, createDsh, makeFence, makeTree } from "./task-resource-adapter.fixture.mjs";

const sha = text => createHash("sha256").update(text, "utf8").digest("hex");
const MACHINE = "mac-synthetic";
const onMac = process.platform === "darwin";
const gitSkip = !GIT || !onMac ? "requires git on macOS" : false;
const lsofSkip = !onMac || !existsSync(LSOF) ? "requires /usr/sbin/lsof on macOS" : false;

const mapOf = entries => ({ version: 1, workspaces: entries });
const entry = (directory, shared = [], revision = 1) => ({ revision, directory, shared });

const actor = {
  platformId: "plat_test", accountId: "acc_owner1", nodeId: "bn_node1", botId: "bot_1", spaceId: "sp_1",
  threadId: "main", deviceId: "dev_1", deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
};
const makeCommand = (hostId, taskId, kind, payload, revision = 1) => ({
  platformId: actor.platformId, accountId: actor.accountId, nodeId: actor.nodeId, botId: actor.botId, spaceId: actor.spaceId,
  hostId, taskId, kind, commandId: taskHash([taskId, kind, payload.contextId]), revision, payloadDigest: taskHash(payload),
});

/** One DSH process: CordisTaskHost + adapter-composed ledger connection on the shared host ledger file. */
function openHost(t, { tree, dsh, fence, map, name = "a", hostId = `h_${name}`, state, observers = [], leaseWindowMs }) {
  let host;
  const runOf = runId => {
    const record = host?.resourceClaimRecords().find(r => r.requestId === runId);
    return record && { sessionId: record.sessionId, settled: record.releasable };
  };
  const adapter = assembleSyntheticTaskResourceClaims({
    assembly: "synthetic-test", ledgerPath: tree.ledgerPath, machineId: MACHINE, map: () => map.value, fence: fence.fence,
    host: dsh.host, agents: () => dsh.agentRegistry, workspaceRegistry: () => dsh.workspaceRegistry,
    observers: [createInProcessDshObserver({ host: dsh.host, workspaceRegistry: () => dsh.workspaceRegistry, agents: () => dsh.agentRegistry, runOf }), ...observers],
  });
  host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery,
    taskEnvironments,
    dbPath: join(tree.root, `task-host-${name}.sqlite`), hostId,
    sessionController: dsh.sessionController, sessions: () => dsh.sessionStore, agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence, workspaceRegistry: () => dsh.workspaceRegistry,
    grant: (acc, node) => (acc === actor.accountId && node === actor.nodeId ? state.grantEpoch : undefined),
    controlPollAgeMs: () => state.age ?? 0, now: () => state.nowMs,
    ...(leaseWindowMs ? { leaseWindowMs } : {}),
    resourceClaims: adapter.resourceClaims,
  });
  let closed = false;
  const close = () => { if (!closed) { closed = true; host.close(); adapter.close(); } };
  t.after(close);
  return {
    host, ledger: adapter.ledger, dsh, close,
    async bind(workspaceId, taskId = "task_1") {
      const payload = {
        scope: actor, grantId: "g_1", actions: [...ALL_TASK_ACTIONS], contextId: `ctx_bind_${workspaceId}_${taskId}`,
        contextDigest: sha(workspaceId), expiresAt: state.nowMs + 120_000, target: { ...coordinates, hostId, workspaceId, grantEpoch: state.grantEpoch },
      };
      const bound = await host.run(makeCommand(hostId, taskId, "bind", payload), payload, false, () => {}, actor);
      assert.equal(bound?.phase, "bound");
      return bound.sessionId;
    },
    message(workspaceId, sessionId, contextId, { taskId = "task_1", revision = 1 } = {}) {
      const payload = {
        scope: actor, grantId: "g_1", actions: [...ALL_TASK_ACTIONS], contextId, contextDigest: sha(contextId),
        expiresAt: state.nowMs + 120_000, target: { ...coordinates, hostId, workspaceId, sessionId, grantEpoch: state.grantEpoch },
        messages: [{ text: `run ${contextId}` }],
      };
      return { sessionId, cmd: makeCommand(hostId, taskId, "message", payload, revision), payload };
    },
    submit: m => host.run(m.cmd, m.payload, false, () => {}, actor),
    status: m => host.run(m.cmd, undefined, true, () => {}, actor),
    record: m => host.resourceClaimRecords().find(r => r.commandId === m.cmd.commandId),
  };
}

const counts = env => ({ ...env.dsh.counts });

/** A4: a first bind to a workspace overlapping an active claim is denied before any host intent or session exists. */
async function assertBindRefused(env, workspaceId, taskId) {
  const before = counts(env);
  await assert.rejects(env.bind(workspaceId, taskId), { code: "permission/denied" });
  assert.deepEqual(counts(env), before, "no create, prompt or business action");
}

/** Trusted refusal: zero prompts and zero business actions; the lost reply is answered by the original command only. */
async function assertRefusal(env, m, refusal, reason) {
  const before = counts(env);
  const receipt = await env.submit(m);
  assert.equal(receipt.phase, "cancelled");
  assert.equal(receipt.refusal, refusal);
  assert.deepEqual(JSON.parse(env.record(m).reason), reason);
  assert.deepEqual(counts(env), before, "no create, prompt or business action");
  // Reply lost: only the original command is queried, and it returns the same durable receipt.
  assert.deepEqual(await env.status(m), receipt);
  assert.deepEqual(await env.submit(m), receipt);
  assert.deepEqual(counts(env), before);
  return receipt;
}

// -------------------------------------------------------------------------------------------------------------
// Assembly and probe composition

test("M1-C assembly is refused outside the test runner, without the synthetic acknowledgement or without a fence", t => {
  const tree = makeTree(t, { withGit: false });
  const base = { ledgerPath: tree.ledgerPath, machineId: MACHINE, map: () => mapOf({}), workspaceRegistry: () => undefined };
  const fence = makeFence().fence;
  for (const options of [{ ...base, fence }, { ...base, assembly: "production", fence }, { ...base, assembly: "synthetic-test" }]) {
    assert.throws(() => assembleSyntheticTaskResourceClaims(options), /only to synthetic tests/);
  }
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    assert.throws(() => assembleSyntheticTaskResourceClaims({ ...base, assembly: "synthetic-test", fence }), /only to synthetic tests/);
  } finally { process.env.NODE_TEST_CONTEXT = saved; }
  assert.equal(existsSync(tree.ledgerPath), false, "no ledger file was created");
  assert.deepEqual(TASK_RESOURCE_OBSERVER_PLATFORMS, ["darwin"]);
});

test("M1-C probe: observers never prove idle; without a fence every gate is unknown and the ledger pauses", t => {
  const tree = makeTree(t, { withGit: false });
  const claim = { owner: "o", taskId: "t", ownerRunId: "r", hostId: MACHINE, claimId: "c",
    resources: [{ kind: "directory", path: tree.wt1 }, { kind: "port", port: 40123 }] };
  const optimistic = {
    directDsh: () => "idle", externalWriters: () => "idle", residual: () => "idle", worktree: () => "clean",
    run: () => "notStarted", resource: () => "idle",
  };
  const probe = createTaskResourceProbe({ inventory: () => "complete", observers: [optimistic] });
  assert.deepEqual(probe(claim, "acquire"), {
    inventory: "complete", directDsh: "unknown", externalWriters: "unknown", worktree: "clean", residual: "unknown",
    ownerRun: "unknown", resources: ["unknown", "unknown"],
  });
  // Busy observations dominate even a fence that says idle; malformed or async answers are unknown.
  const fence = makeFence();
  const noisy = createTaskResourceProbe({
    inventory: () => "complete", fence: fence.fence,
    observers: [{ ...optimistic, directDsh: () => "busy", residual: async () => "idle", externalWriters: () => { throw new Error("x"); },
      resource: r => (r.kind === "port" ? "busy" : "weird"), run: () => "running" }],
  });
  assert.deepEqual(noisy(claim, "release"), {
    inventory: "complete", directDsh: "busy", externalWriters: "idle", worktree: "clean", residual: "idle",
    ownerRun: "running", resources: ["idle", "busy"],
  });
  // No worktree observer: unknown, never clean.
  assert.equal(createTaskResourceProbe({ inventory: () => "complete", fence: fence.fence })(claim, "acquire").worktree, "unknown");
});

test("M1-C host map: strict parsing; inventory follows the DSH workspace directory, aliases and map changes", t => {
  const tree = makeTree(t, { withGit: false });
  for (const bad of [
    null, { version: 2, workspaces: {} }, { version: 1, workspaces: {}, extra: 1 },
    mapOf({ ws: entry("relative") }), mapOf({ ws: { ...entry(tree.wt1), extra: 1 } }),
    mapOf({ ws: entry(tree.wt1, [{ kind: "directory", path: tree.wt2 }]) }),
    mapOf({ ws: entry(tree.wt1, [{ kind: "port", port: 1 }, { kind: "port", port: 1 }]) }),
    mapOf({ ws: entry(tree.wt1, [{ kind: "databaseFile", path: "db.sqlite" }]) }),
    mapOf({ "bad id": entry(tree.wt1) }),
  ]) assert.throws(() => parseTaskResourceMap(bad));

  const alias = join(tree.root, "alias");
  symlinkSync(tree.wt1, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const dsh = createDsh({ws:alias,other:tree.other});
  dsh.addSession('ws','s1');
  dsh.addSession('other','s2');
  let raw = mapOf({ ws: entry(tree.wt1, [{ kind: "databaseFile", path: tree.testDb }, { kind: "port", port: 40124 }]), other: entry(tree.wt1) });
  const inv = createTaskResourceInventory({ host:dsh.host,agents:()=>dsh.agentRegistry,
    map: () => (typeof raw === "function" ? raw() : raw), workspaceRegistry: () => dsh.workspaceRegistry });
  const target = (workspaceId, sessionId) => ({ hostId: "h", workspaceId, sessionId });
  const resources = inv.resourcesFor({}, target("ws", "s1"));
  assert.deepEqual(resources, [{ kind: "directory", path: tree.wt1 }, { kind: "databaseFile", path: tree.testDb }, { kind: "port", port: 40124 }]);
  assert.equal(inv.resourcesFor({}, target("ws", "s_foreign")), null, "session outside the workspace");
  assert.equal(inv.resourcesFor({}, target("other", "s2")), null, "map points at another directory than DSH");
  assert.equal(inv.resourcesFor({}, target("missing", "s1")), null);
  const claim = { owner: "o", taskId: "t", ownerRunId: "r", hostId: MACHINE, claimId: "c",
    resources: [{ kind: "databaseFile", path: tree.testDb }, { kind: "directory", path: tree.wt1 }, { kind: "port", port: 40124 }] };
  assert.equal(inv.inventory(claim), "complete");
  // A map revision that adds a resource, an unreadable map or a moved workspace turns the held inventory unknown.
  const saved = raw;
  raw = mapOf({ ws: entry(tree.wt1, [{ kind: "databaseFile", path: tree.testDb }, { kind: "port", port: 40124 }, { kind: "service", id: "redis" }], 2) });
  assert.equal(inv.inventory(claim), "unknown");
  raw = () => { throw new Error("unreadable"); };
  assert.equal(inv.inventory(claim), "unknown");
  assert.equal(inv.resourcesFor({}, target("ws", "s1")), null);
  raw = saved;
  dsh.workspaceRegistry.get('ws').resources[0].path = tree.wt2;
  assert.equal(inv.inventory(claim), "unknown");
  assert.equal(inv.resourcesFor({}, target("ws", "s1")), null);
});

test("M1-C Git observer: clean, dirty, in-progress operation, subdirectory and unverified platform", { skip: gitSkip }, t => {
  const tree = makeTree(t);
  const obs = createGitWorktreeObserver({ git: GIT });
  const claim = (...dirs) => ({ resources: dirs.map(path => ({ kind: "directory", path })) });
  assert.equal(obs.worktree(claim(tree.wt1, tree.wt2), "acquire"), "clean");
  writeFileSync(join(tree.wt2, "untracked.txt"), "x");
  assert.equal(obs.worktree(claim(tree.wt1), "acquire"), "clean", "sibling worktree changes stay with that worktree");
  assert.equal(obs.worktree(claim(tree.wt1, tree.wt2), "acquire"), "dirty");
  const sub = join(tree.wt1, "sub");
  mkdirSync(sub);
  assert.equal(obs.worktree(claim(sub), "acquire"), "unknown", "must be the worktree top level");
  writeFileSync(join(tree.wt1, ".git", "index.lock"), "");
  assert.equal(obs.worktree(claim(tree.wt1), "acquire"), "unknown", "a running Git operation is not clean");
  assert.equal(obs.worktree(claim(tree.root), "acquire"), "unknown", "not a repository");
  assert.equal(createGitWorktreeObserver({ git: GIT, platform: "win32" }).worktree(claim(tree.other), "acquire"), "unknown");
  assert.equal(createGitWorktreeObserver({ git: "git" }).worktree(claim(tree.other), "acquire"), "unknown", "relative binary");
  assert.equal(obs.worktree(claim(tree.other), "acquire"), "clean");
});

test("M1-C open-file observer: a loopback listener or an open shared database file is busy; nothing visible stays unknown", { skip: lsofSkip }, async t => {
  const tree = makeTree(t, { withGit: false });
  const obs = createOpenFileObserver({ lsof: LSOF });
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  t.after(() => server.close());
  assert.equal(obs.resource({ kind: "port", port }), "busy");
  const fd = openSync(tree.testDb, "r");
  assert.equal(obs.resource({ kind: "databaseFile", path: tree.testDb }), "busy");
  closeSync(fd);
  assert.equal(obs.resource({ kind: "databaseFile", path: tree.testDb }), "unknown");
  server.close();
  await once(server, "close");
  assert.equal(obs.resource({ kind: "port", port }), "unknown");
  assert.equal(obs.resource({ kind: "database", id: "db" }), "unknown");
  assert.equal(createOpenFileObserver({ lsof: LSOF, platform: "win32" }).resource({ kind: "port", port }), "unknown");
});

test("M1-C in-process DSH observer: direct turns and queued input in aliased or nested workspaces are busy; run view", t => {
  const tree = makeTree(t, { withGit: false });
  const nested = join(tree.wt1, "pkg");
  mkdirSync(nested);
  const alias = join(tree.root, "alias");
  symlinkSync(tree.wt1, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const dsh = createDsh({ ws: tree.wt1, viaAlias: alias, inner: nested, other: tree.other });
  const bot = dsh.addSession("ws", "s_bot");
  const runs = { run_1: { sessionId: "s_bot", settled: false } };
  const obs = createInProcessDshObserver({ host: dsh.host, workspaceRegistry: () => dsh.workspaceRegistry, agents: () => dsh.agentRegistry, runOf: id => runs[id] });
  const claim = { ownerRunId: "run_1", resources: [{ kind: "directory", path: tree.wt1 }] };
  assert.equal(obs.directDsh(claim, "acquire"), "unknown", "idle here proves nothing about other DSH processes");
  assert.equal(obs.run(claim, "acquire"), "notStarted");
  for (const ws of ["viaAlias", "inner"]) {
    const agent = dsh.addSession(ws, `s_${ws}`);
    agent.startDirect();
    assert.equal(obs.directDsh(claim, "acquire"), "busy", ws);
    agent.cancel();
    agent.enqueue("owner_rpc", "direct input");
    assert.equal(obs.directDsh(claim, "acquire"), "busy", `${ws} queued`);
    agent.inbox.remove(agent.inbox.nextTurn[0].id);
  }
  const unrelated = dsh.addSession("other", "s_other");
  unrelated.startDirect();
  assert.equal(obs.directDsh(claim, "acquire"), "unknown");
  bot.enqueue("run_1", "bot");
  assert.equal(obs.directDsh(claim, "acquire"), "unknown", "the run's own queued input is not a direct writer");
  assert.equal(obs.run(claim, "release"), "running");
  bot.finishTurn(bot.startTurn());
  assert.equal(obs.run(claim, "release"), "unknown", "idle alone is not a terminal trace");
  runs.run_1.settled = true;
  assert.equal(obs.run(claim, "release"), "ended");
  assert.equal(obs.run({ ...claim, ownerRunId: "run_unknown" }, "release"), "unknown");
  dsh.simulateCrash();
  assert.equal(obs.run(claim, "release"), "unknown", "a saved terminal flag cannot substitute for the agent");
  runs.run_1.settled = false;
  assert.equal(obs.run(claim, "release"), "unknown", "no live agent after a crash");
});

// -------------------------------------------------------------------------------------------------------------
// Composed CordisTaskHost

test("M1-C two worktrees sharing one SQLite file and one port: busy refusal with zero prompts and actions; release needs the fence", { skip: gitSkip }, async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const shared = [{ kind: "databaseFile", path: tree.testDb }, { kind: "port", port: 40125 }];
  const map = { value: mapOf({ ws1: entry(tree.wt1, shared), ws2: entry(tree.wt2, shared) }) };
  const fence = makeFence();
  const observers = [createGitWorktreeObserver({ git: GIT })];
  const a = openHost(t, { tree, dsh: createDsh({ ws1: tree.wt1 }), fence, map, name: "a", state, observers });
  const b = openHost(t, { tree, dsh: createDsh({ ws2: tree.wt2 }), fence, map, name: "b", state, observers });
  for (const env of [a, b]) assert.deepEqual(await env.host.recover(), []);
  const sa = await a.bind("ws1");
  const sb = await b.bind("ws2");
  assert.deepEqual([a.dsh.counts.created, b.dsh.counts.created], [1, 1], "creation is counted apart from delivery");

  const ma = a.message("ws1", sa, "ctx_a");
  assert.equal((await a.submit(ma)).phase, "accepted");
  assert.equal(a.dsh.counts.prompts, 1);
  const receipt = await assertRefusal(b, b.message("ws2", sb, "ctx_b"), "busy", { state: "waiting", reason: "claim", kind: "databaseFile" });
  assert.match(receipt.refusalDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(b.dsh.counts, { created: 1, prompts: 0, actions: 0 });

  // A's turn runs one action and ends; DSH shows it ended, but the fence has not proven descendants stopped.
  const agent = a.dsh.agents.get(sa);
  agent.finishTurn(agent.startTurn());
  const requestId = a.record(ma).requestId;
  const directory = async () => (await a.host.discover({
    taskWrites: true, accountId: actor.accountId, authorize() {},
    taskLease: { payload: { purpose: "discover", botHostGrantEpoch: state.grantEpoch,
      policyRevision: coordinates.policyRevision, expiresAt: state.nowMs + 30_000 } },
  }, { scope: actor, filter: { workspaceId: "ws1" } })).items;
  for (const d of [undefined, "running", "unknown"]) {
    if (d) fence.descendants.set(requestId, d);
    assert.equal((await a.status(ma)).phase, "completed");
    await a.host.reconcileGrants();
    assert.equal(a.record(ma).state, "held", `descendants ${d ?? "default"}`);
    assert.deepEqual((await directory()).map(item => [item.running, item.enforceableActions]), [[undefined, []], [undefined, []]]);
  }
  fence.descendants.set(requestId, "stopped");
  await a.host.reconcileGrants();
  assert.equal(a.record(ma).state, "released");
  assert.deepEqual(b.ledger.active(), []);

  assert.ok((await directory()).every(item => item.running === false && item.enforceableActions.length));
  // A new command from B now acquires. A stale handle of A cannot release it.
  const mb2 = b.message("ws2", sb, "ctx_b2");
  assert.equal((await b.submit(mb2)).phase, "accepted");
  assert.deepEqual(b.dsh.counts, { created: 1, prompts: 1, actions: 0 });
  const stale = JSON.parse(JSON.stringify(a.ledger.active()[0]));
  assert.equal(a.ledger.release({ ...stale, ownerRunId: requestId }).reason, "identity");
  assert.equal(b.ledger.active().length, 1);
});

test("M1-C unverified refusals: unknown writers, dirty tree, direct DSH busy, alias and unmapped workspace", { skip: gitSkip }, async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const alias = join(tree.root, "repo-alias");
  symlinkSync(tree.wt1, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const map = { value: mapOf({ ws: entry(tree.wt1), aliased: entry(alias), loose: entry(tree.other) }) };
  const fence = makeFence();
  const dsh = createDsh({ ws: tree.wt1, aliased: alias, loose: tree.other, unmapped: tree.wt2 });
  const env = openHost(t, { tree, dsh, fence, map, state, observers: [createGitWorktreeObserver({ git: GIT })] });
  await env.host.recover();
  const s1 = await env.bind("ws");
  // A4: bound before any claim exists. Binding the alias after the claim is refused below without a session.
  const sa = await env.bind("aliased", "task_alias");
  let n = 0;
  const next = (workspaceId = "ws", sessionId = s1) => env.message(workspaceId, sessionId, `ctx_${n++}`, { revision: n });

  fence.externalWriters = "unknown";
  await assertRefusal(env, next(), "unverified", { state: "paused", reason: "externalWriters" });
  fence.externalWriters = "busy";
  await assertRefusal(env, next(), "busy", { state: "waiting", reason: "externalWriters" });
  fence.externalWriters = "idle";

  writeFileSync(join(tree.wt1, "scratch.txt"), "dirty");
  await assertRefusal(env, next(), "unverified", { state: "paused", reason: "worktree" });
  renameSync(join(tree.wt1, "scratch.txt"), join(tree.root, "scratch.txt"));

  const direct = dsh.addSession("ws", "s_direct");
  direct.startDirect();
  await assertRefusal(env, next(), "busy", { state: "waiting", reason: "directDsh" });
  direct.cancel();

  fence.residual = "unknown";
  await assertRefusal(env, next(), "unverified", { state: "paused", reason: "residual" });
  fence.residual = "idle";

  const su = await env.bind("unmapped", "task_u");
  await assertRefusal(env, env.message("unmapped", su, "ctx_unmapped", { taskId: "task_u" }), "unverified", { state: "paused", reason: "inventory" });

  // The happy path, then the same directory reached through an alias workspace waits on the held claim.
  const ok = next();
  assert.equal((await env.submit(ok)).phase, "accepted");
  await assertBindRefused(env, "aliased", "task_alias_late");
  await assertRefusal(env, env.message("aliased", sa, "ctx_alias", { taskId: "task_alias" }), "busy", { state: "waiting", reason: "claim", kind: "directory" });
  assert.deepEqual(dsh.counts, { created: 3, prompts: 1, actions: 0 });
  // Duplicate delivery of the accepted command does not prompt again.
  assert.notEqual((await env.submit(ok)).phase, "cancelled");
  assert.equal(dsh.counts.prompts, 1);
});

test("M1-C residual listener on a claimed port waits even when the fence says idle", { skip: lsofSkip }, async t => {
  const tree = makeTree(t, { withGit: false });
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { port } = server.address();
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const map = { value: mapOf({ ws: entry(tree.wt1, [{ kind: "port", port }]) }) };
  const fence = makeFence();
  const dsh = createDsh({ ws: tree.wt1 });
  // Worktree evidence comes from a synthetic observer because this tree is not a Git repository.
  const env = openHost(t, { tree, dsh, fence, map, state, observers: [createOpenFileObserver({ lsof: LSOF }), { worktree: () => "clean" }] });
  await env.host.recover();
  const sid = await env.bind("ws");
  await assertRefusal(env, env.message("ws", sid, "ctx_port"), "busy", { state: "waiting", reason: "resource", kind: "port" });
  server.close();
  await once(server, "close");
  assert.equal((await env.submit(env.message("ws", sid, "ctx_port2", { revision: 2 }))).phase, "accepted");
});

for (const completed of [false, true]) test(`M1-C reopen, long offline (C6), missing volume and missing agent keep the claim (${completed ? 'completed' : 'interrupted'})`, { skip: gitSkip }, async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const shared = [{ kind: "databaseFile", path: tree.testDb }];
  const map = { value: mapOf({ ws1: entry(tree.wt1, shared), ws2: entry(tree.wt2, shared) }) };
  const fence = makeFence();
  const observers = [createGitWorktreeObserver({ git: GIT })];
  const dsh = createDsh({ ws1: tree.wt1, ws2: tree.wt2 });
  const first = openHost(t, { tree, dsh, fence, map, state, observers, leaseWindowMs: 150 });
  await first.host.recover();
  const sid = await first.bind("ws1");
  // A4: bound before the claim on the shared file. A bind after it is refused below without a session.
  const s2 = await first.bind("ws2", "task_2");
  const m = first.message("ws1", sid, "ctx_long");
  assert.equal((await first.submit(m)).phase, "accepted");
  const agent = dsh.agents.get(sid);
  const turn = agent.startTurn();
  if (completed) agent.finishTurn(turn);
  const { requestId, claimId } = first.record(m);
  first.close();
  dsh.simulateCrash();
  dsh.makeAgent(s2); // DSH reloads the idle, persisted session of the other worktree.

  // Reopen in a new process view; then thirty days pass with control polls stale.
  const second = openHost(t, { tree, dsh, fence, map, state, observers, leaseWindowMs: 150 });
  await second.host.recover();
  assert.deepEqual(second.ledger.active().map(c => c.claimId), [claimId]);
  assert.equal((await second.status(m)).phase, completed ? "completed" : "failed");
  if (completed) assert.equal(second.record(m).releasable, true);
  assert.equal(second.record(m).state, "held");
  state.nowMs += 30 * 24 * 3600_000;
  state.age = 30 * 24 * 3600_000;
  await delay(300);
  await second.host.reconcileGrants();
  await second.host.renewLeases();
  state.age = 0;
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "held", "time, reopen and an interrupted trace do not release");
  await assertBindRefused(second, "ws2", "task_3");
  await assertRefusal(second, second.message("ws2", s2, "ctx_wait", { taskId: "task_2" }), "busy", { state: "waiting", reason: "claim", kind: "databaseFile" });

  // The worktree's volume goes away: the ledger cannot verify identities, so nothing is acquired or released.
  const parked = join(tree.root, "parked");
  renameSync(tree.wt1, parked);
  fence.descendants.set(requestId, "stopped");
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "held");
  assert.throws(() => second.ledger.active());
  await assertRefusal(second, second.message("ws2", s2, "ctx_offline", { taskId: "task_2", revision: 2 }), "unverified", { state: "paused", reason: "storage" });
  renameSync(parked, tree.wt1);

  // Descendant proof cannot replace a missing agent. Re-observe the original session first.
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "held");
  if (!completed) {
    assert.deepEqual(second.ledger.active().map(c => c.claimId), [claimId]);
    await assertBindRefused(second, "ws2", "task_4");
    return;
  }
  dsh.makeAgent(sid);
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "released");
  assert.equal((await second.submit(second.message("ws2", s2, "ctx_after", { taskId: "task_2", revision: 3 }))).phase, "accepted");
});

test("M1-C killed host process keeps its claim; a second claimant waits; duplicate run ids are refused", { skip: gitSkip }, async t => {
  const tree = makeTree(t);
  const child = fork(new URL("./task-resource-adapter.fixture.mjs", import.meta.url),
    ["m1c-child", tree.ledgerPath, tree.wt1, tree.testDb, "run_child"]);
  let held;
  try {
    [held] = await once(child, "message", { signal: AbortSignal.timeout(15_000) });
  } finally {
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  }
  assert.equal(held.state, "acquired", JSON.stringify(held));
  const fence = makeFence();
  const map = { value: mapOf({ ws1: entry(tree.wt1, [{ kind: "databaseFile", path: tree.testDb }]), ws2: entry(tree.wt2, [{ kind: "databaseFile", path: tree.testDb }]) }) };
  const dsh = createDsh({ ws1: tree.wt1, ws2: tree.wt2 });
  dsh.addSession("ws2", "s2");
  const adapter = assembleSyntheticTaskResourceClaims({
    assembly: "synthetic-test", ledgerPath: tree.ledgerPath, machineId: MACHINE, map: () => map.value, fence: fence.fence,
    host: dsh.host, agents: () => dsh.agentRegistry, workspaceRegistry: () => dsh.workspaceRegistry,
    observers: [createInProcessDshObserver({ host: dsh.host, workspaceRegistry: () => dsh.workspaceRegistry, agents: () => dsh.agentRegistry, runOf: () => ({ sessionId: "s2", settled: false }) }),
      createGitWorktreeObserver({ git: GIT })],
  });
  t.after(() => adapter.close());
  assert.deepEqual(adapter.ledger.active(), [held.claim]);
  const resources = adapter.resourceClaims.resourcesFor({}, { hostId: "h", workspaceId: "ws2", sessionId: "s2" });
  assert.deepEqual(adapter.ledger.acquire({ owner: "o", taskId: "t", ownerRunId: "run_2", resources }), { state: "waiting", reason: "claim", kind: "databaseFile" });
  assert.equal(adapter.ledger.acquire({ owner: "o", taskId: "t", ownerRunId: "run_child", resources }).reason, "ownerRun");
  // The dead process's run is not visible here (no agent, descendants unknown): its claim stays.
  assert.equal(adapter.ledger.release(held.claim).reason, "ownerRun");
  assert.deepEqual(adapter.ledger.active(), [held.claim]);
});

for (const scenario of ["missed running sibling", "missed cold sibling", "unknown descendants", "new without agent", "persisted without agent"]) {
  test(`M1-H ${scenario} cannot reach prompt`, async t => {
    const tree = makeTree(t, { withGit: false });
    const dsh = createDsh({ ws: tree.wt1 });
    const fence = makeFence();
    const state = { nowMs: 1700000000000, grantEpoch: 5 };
    const env = openHost(t, { tree, dsh, fence, state, map: { value: mapOf({ ws: entry(tree.wt1) }) },
      observers: [{ worktree: () => "clean" }] });
    await env.host.recover();
    const persisted = scenario === "persisted without agent";
    const sid = persisted ? dsh.addSession("ws", "native").id : await env.bind("ws");
    if (persisted) {
      await dsh.sessionStore.flush(dsh.sessionStore.get(sid));
      dsh.simulateCrash();
      const reader = await dsh.sessionPersistence.open(sid, "read");
      assert.deepEqual((await reader.read()).events, []);
      await reader.close();
    }
    if (scenario === "new without agent") dsh.agents.delete(sid);
    if (scenario.startsWith("missed")) {
      const sibling = dsh.addSession("ws", "sibling");
      if (scenario === "missed running sibling") sibling.startDirect();
      else dsh.agents.delete(sibling.id);
      // The observer enumerates list(), the independent host check reads get(workspaceId).
      dsh.workspaceRegistry.list = () => [{ ...dsh.workspaceRegistry.get("ws"), sessionIds: [sid] }];
    }
    const m = env.message("ws", sid, "attempt");
    if (!scenario.startsWith("missed")) {
      if (scenario === "unknown descendants") fence.fence.descendants = () => "unknown";
      // A fully detached session has no synchronous environment proof for the inventory.
      await assertRefusal(env, m, "unverified", { state: "paused", reason: persisted ? "inventory" : "ownerRun" });
    } else {
      const acquire = t.mock.method(env.ledger, "acquire");
      await assert.rejects(env.submit(m), { code: "operation/unknown" });
      assert.equal(acquire.mock.calls[0].result.state, "acquired");
      assert.equal(env.host.db.prepare("SELECT count(*) AS n FROM cordis_task_ops").get().n, 0);
      const receipt = await env.status(m);
      assert.deepEqual([receipt.phase, receipt.refusal], ["cancelled", "unverified"]);
      assert.deepEqual(await env.submit(m), receipt);
      assert.equal(acquire.mock.callCount(), 1);
    }
    assert.deepEqual(counts(env), { created: persisted ? 0 : 1, prompts: 0, actions: 0 });
  });
}
