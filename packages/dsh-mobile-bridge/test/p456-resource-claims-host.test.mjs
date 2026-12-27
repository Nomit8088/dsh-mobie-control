import { afterTaskHandles, coordinates, taskContext, taskEnvironments, taskQuery, taskRegistry, taskSession, taskWorkspace } from "./fixtures/task-environment.mjs";
// P5 × Cordis host: exclusive host resource claims on the managed `submit` path.
// Synthetic DSH fakes, a synthetic trusted probe, temp directories and temp SQLite files only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { ALL_TASK_ACTIONS, CordisTaskHost } from "../lib/task-cordis-host.js";
import { TaskResourceClaims } from "../lib/task-resource-claims.js";

const sha = text => createHash("sha256").update(text, "utf8").digest("hex");
const MACHINE = "mac-1";

/** Minimal synthetic DSH: lazy create, queued prompt, live agent turns, cancel, persistence for crash recovery. */
function createDsh(workspaceIds) {
  const wsMap = new Map(workspaceIds.map(id => [id, taskWorkspace(id)]));
  const disk = new Map();
  const agents = new Map();
  const sessions = new Map();
  /** rpcId -> queued | running | ended (what a trusted host observer could see). */
  const runs = new Map();
  const promptCalls = [];
  let failPrompts = 0;
  let nextTurn = 1;
  let clock = 1;

  const entryOf = (id, materialized = false) => {
    let entry = disk.get(id);
    if (!entry) disk.set(id, entry = { events: [], materialized, writeLocked: false });
    if (materialized) entry.materialized = true;
    return entry;
  };
  const push = (entry, type, data) => entry.events.push({ type, seq: entry.events.length, time: clock++, data });

  function makeAgent(id) {
    const entry = entryOf(id);
    const inbox = { nextTurn: [], nextStep: [] };
    let status = "idle";
    let current;
    const session = {
      ...taskSession(id),
      id,
      get seq() { return entry.events.length; },
      inheritedEventCount: 0,
      snapshotEvents(offset = 0) { return structuredClone(entry.events.slice(offset)); },
    };
    const agent = {
      id, session,
      get status() { return status; },
      inbox: {
        get nextTurn() { return inbox.nextTurn; },
        get nextStep() { return inbox.nextStep; },
        remove(messageId) {
          const idx = inbox.nextTurn.findIndex(m => m.id === messageId);
          if (idx < 0) return false;
          const [msg] = inbox.nextTurn.splice(idx, 1);
          runs.set(msg.source.rpcId, "ended");
          push(entry, "agent/inbox/spliced", { target: "next-turn", start: idx, removedCount: 1, inserted: [], outcome: "canceled" });
          return true;
        },
      },
      cancel() {
        if (status !== "running") return;
        status = "idle";
        const turn = [...entry.events].reverse().find(e => e.type === "turn/start").data.turn;
        push(entry, "turn/end", { turn, reason: { kind: "aborted" } });
        runs.set(current, "ended");
      },
      async whenIdle() {},
      enqueue(rpcId, text) {
        const msg = { id: `msg_${entry.events.length}`, role: "user", source: { kind: "user", rpcId }, content: [{ type: "text", text }] };
        push(entry, "agent/inbox/spliced", { target: "next-turn", start: inbox.nextTurn.length, inserted: [msg] });
        inbox.nextTurn.push(msg);
        runs.set(rpcId, "queued");
      },
      startTurn() {
        const msg = inbox.nextTurn.shift();
        assert.ok(msg, "expected a queued message");
        const turn = nextTurn++;
        status = "running";
        current = msg.source.rpcId;
        runs.set(current, "running");
        push(entry, "turn/start", { turn });
        push(entry, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
        push(entry, "step/start", { turn, step: 1 });
        push(entry, "user/message", msg);
        return turn;
      },
      finishTurn(turn) {
        push(entry, "step/end", { turn, step: 1 });
        push(entry, "turn/end", { turn, reason: { kind: "completed" } });
        status = "idle";
        runs.set(current, "ended");
      },
    };
    sessions.set(id, session);
    agents.set(id, agent);
    return agent;
  }

  const sessionController = {
    async create(req) {
      wsMap.get(req.workspaceId).sessionIds.push(req.sessionId);
      if (!agents.has(req.sessionId)) makeAgent(req.sessionId);
      return { sessionId: req.sessionId };
    },
    async prompt(req, signal) {
      signal?.throwIfAborted();
      promptCalls.push(req);
      if (failPrompts > 0) {
        failPrompts--;
        throw new Error("synthetic prompt transport failure");
      }
      (agents.get(req.sessionId) ?? makeAgent(req.sessionId)).enqueue(req.requestId, req.content.map(c => c.text).join(""));
      return { accepted: true };
    },
    async cancel({ sessionId }) { agents.get(sessionId)?.cancel(); },
  };

  const sessionPersistence = {
    async open(id, access) {
      const entry = disk.get(id);
      if (!entry?.materialized) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      if (access === "write") {
        if (entry.writeLocked || agents.has(id)) throw Object.assign(new Error("already owned"), { name: "SessionAlreadyOwnedError" });
        entry.writeLocked = true;
      }
      return {
        id, access, header: taskSession(id).header, inheritedEventCount: 0,
        async read(offset = 0) { return { events: structuredClone(entry.events.slice(offset)) }; },
        async append(events) { for (const ev of events) entry.events.push(structuredClone(ev)); },
        async flush() {},
        async close() { if (access === "write") entry.writeLocked = false; },
      };
    },
    async flush() {},
  };

  return {
    agents, runs, promptCalls, sessionController, sessionPersistence,
    sessionStore: { get: id => sessions.get(id), async flush(session) { entryOf(session.id, true); return true; } },
    agentRegistry: { get: id => agents.get(id) },
    host: taskContext(sessions), sessionQuery: taskQuery(disk), workspaceRegistry: taskRegistry(wsMap),
    failNextPrompts(n) { failPrompts = n; },
    simulateCrash() {
      agents.clear();
      sessions.clear();
      for (const [id, entry] of [...disk]) if (!entry.materialized) disk.delete(id);
    },
  };
}

/**
 * Synthetic trusted host probe. Defaults: everything idle; the owner run is derived from what the fake DSH shows
 * (queued/running = running, ended = stopped, never seen = unknown). `overrides` forces a run state.
 */
function makeProbeControl(fixtures) {
  const ctl = { directDsh: "idle", externalWriters: "idle", residual: "idle", overrides: new Map(), calls: [] };
  ctl.probe = (claim, phase) => {
    ctl.calls.push({ phase, ownerRunId: claim.ownerRunId });
    const base = {
      inventory: "complete", directDsh: ctl.directDsh, externalWriters: ctl.externalWriters, worktree: "clean",
      residual: ctl.residual, resources: claim.resources.map(() => "idle"),
    };
    if (phase === "acquire") return { ...base, ownerRun: "notStarted" };
    let ownerRun = ctl.overrides.get(claim.ownerRunId);
    if (!ownerRun) {
      const seen = fixtures.map(f => f.runs.get(claim.ownerRunId)).find(Boolean);
      ownerRun = seen === "ended" ? "stopped" : seen ? "running" : "unknown";
    }
    return { ...base, ownerRun };
  };
  return ctl;
}

function makeActor() {
  return {
    platformId: "plat_test", accountId: "acc_owner1", nodeId: "bn_node1", botId: "bot_1", spaceId: "sp_1",
    threadId: "main", deviceId: "dev_1", deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
  };
}

function makeCommand(actor, hostId, taskId, kind, payload, revision = 1) {
  return {
    platformId: actor.platformId, accountId: actor.accountId, nodeId: actor.nodeId, botId: actor.botId,
    spaceId: actor.spaceId, hostId, taskId, kind, commandId: taskHash([taskId, kind, payload.contextId]), revision,
    payloadDigest: taskHash(payload),
  };
}

/** Temp host tree: two worktrees of one repo, one shared test database file, the ledger file. */
function makeTree(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p456-claims-")));
  afterTaskHandles(t, () => {
    assert.equal(dirname(root), realpathSync(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  });
  const wt1 = join(root, "repo-wt1"), wt2 = join(root, "repo-wt2"), wt3 = join(root, "other-repo");
  for (const dir of [wt1, wt2, wt3]) mkdirSync(dir);
  const testDb = join(root, "shared-test.sqlite");
  writeFileSync(testDb, "synthetic");
  return { root, wt1, wt2, wt3, testDb, ledgerPath: join(root, "host-claims.sqlite") };
}

/** One CordisTaskHost + ledger connection, as one DSH process on the machine would compose it. */
function openHost(t, { tree, dsh, ctl, name = "a", hostId = "h_p456", resources, leaseWindowMs, state }) {
  const ledger = new TaskResourceClaims(tree.ledgerPath, MACHINE, ctl.probe);
  const resourceCalls = [];
  const host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery,
    taskEnvironments,
    dbPath: join(tree.root, `task-host-${name}.sqlite`),
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: (acc, node) => (acc === "acc_owner1" && node === "bn_node1" ? state.grantEpoch : undefined),
    controlPollAgeMs: () => state.age ?? 0,
    now: () => state.nowMs,
    ...(leaseWindowMs ? { leaseWindowMs } : {}),
    resourceClaims: {
      ledger,
      resourcesFor(command, target) {
        resourceCalls.push({ commandId: command.commandId, ...target });
        return typeof resources === "function" ? resources(command, target) : resources[target.workspaceId] ?? null;
      },
    },
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    host.close();
    ledger.close();
  };
  t.after(close);
  const actor = makeActor();
  const env = {
    host, ledger, dsh, actor, hostId, resourceCalls, close,
    async bind(workspaceId, taskId = "task_1") {
      const payload = {
        scope: actor, grantId: "g_1", actions: [...ALL_TASK_ACTIONS], contextId: `ctx_bind_${workspaceId}_${taskId}`,
        contextDigest: sha(workspaceId), expiresAt: state.nowMs + 120_000, target: { ...coordinates, hostId, workspaceId, grantEpoch: state.grantEpoch },
      };
      const bound = await host.run(makeCommand(actor, hostId, taskId, "bind", payload), payload, false, () => {}, actor);
      assert.equal(bound?.phase, "bound");
      return bound.sessionId;
    },
    message(workspaceId, sessionId, contextId, { taskId = "task_1", revision = 1, text = `run ${contextId}` } = {}) {
      const payload = {
        scope: actor, grantId: "g_1", actions: [...ALL_TASK_ACTIONS], contextId, contextDigest: sha(contextId),
        expiresAt: state.nowMs + 120_000, target: { ...coordinates, hostId, workspaceId, sessionId, grantEpoch: state.grantEpoch },
        messages: [{ text }],
      };
      return { sessionId, cmd: makeCommand(actor, hostId, taskId, "message", payload, revision), payload };
    },
    submit: m => host.run(m.cmd, m.payload, false, () => {}, actor),
    status: m => host.run(m.cmd, undefined, true, () => {}, actor),
    opCount: () => host.db.prepare("SELECT count(*) AS n FROM cordis_task_ops").get().n,
    record: m => host.resourceClaimRecords().find(r => r.commandId === m.cmd.commandId),
  };
  return env;
}

async function recovered(env) {
  assert.deepEqual(await env.host.recover(), []);
  assert.equal(env.host.isRecovered, true);
}

/** Assert a refused submit: durable proof, no prompt, no op row, no lease, durable `refused` record, no ledger row. */
async function assertRefused(env, m, expected, before) {
  const receipt = await env.submit(m);
  assert.equal(env.dsh.promptCalls.length, before.prompts, "no prompt while blocked");
  assert.equal(env.opCount(), before.ops, "no op row while blocked");
  assert.equal(env.host.activeLeaseCount, before.leases, "no lease while blocked");
  const record = env.record(m);
  assert.equal(record.state, "refused");
  assert.deepEqual(JSON.parse(record.reason), expected);
  assert.equal(env.ledger.active().some(c => c.ownerRunId === record.requestId), false);
  assert.equal(receipt.phase, "cancelled");
  assert.equal(receipt.refusal, expected.state === "waiting" ? "busy" : "unverified");
  assert.equal(receipt.requestId, record.requestId);
  assert.equal(receipt.sessionId, m.sessionId);
  assert.match(receipt.refusalDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(await env.status(m), receipt);
  assert.deepEqual(await env.submit(m), receipt);
  assert.equal(env.dsh.promptCalls.length, before.prompts);
}

const snapshot = env => ({ prompts: env.dsh.promptCalls.length, ops: env.opCount(), leases: env.host.activeLeaseCount });

test("P5 host claims: default config creates no claim table and keeps the submit path unchanged", async t => {
  const tree = makeTree(t);
  const dsh = createDsh(["ws_wt1"]);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery,
    taskEnvironments,
    dbPath: join(tree.root, "plain.sqlite"), hostId: "h_p456", sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore, agents: () => dsh.agentRegistry, workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => state.grantEpoch, controlPollAgeMs: () => 0, now: () => state.nowMs,
  });
  t.after(() => host.close());
  await host.recover();
  assert.equal(host.db.prepare("SELECT 1 FROM sqlite_master WHERE name='cordis_task_claims'").get(), undefined);
  assert.deepEqual(host.resourceClaimRecords(), []);
});

test("P5 host claims: two worktrees of one repo sharing a test database file serialize across two host processes", async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const dshA = createDsh(["ws_wt1"]), dshB = createDsh(["ws_wt2"]);
  const ctl = makeProbeControl([dshA, dshB]);
  const resources = {
    ws_wt1: [{ kind: "directory", path: tree.wt1 }, { kind: "databaseFile", path: tree.testDb }],
    ws_wt2: [{ kind: "directory", path: tree.wt2 }, { kind: "databaseFile", path: tree.testDb }],
  };
  // Separate host DBs and ledger connections; only the machine-wide ledger file is shared.
  const a = openHost(t, { tree, dsh: dshA, ctl, name: "a", hostId: "h_a", resources, state });
  const b = openHost(t, { tree, dsh: dshB, ctl, name: "b", hostId: "h_b", resources, state });
  await recovered(a);
  await recovered(b);

  const sa = await a.bind("ws_wt1");
  const sb = await b.bind("ws_wt2");
  const ma = a.message("ws_wt1", sa, "ctx_a1");
  assert.equal((await a.submit(ma))?.phase, "accepted");
  assert.equal(dshA.promptCalls.length, 1);
  assert.equal(a.record(ma).state, "held");
  assert.equal(a.ledger.active().length, 1);
  assert.equal(a.ledger.active()[0].ownerRunId, a.record(ma).requestId);
  // ownerRunId is the exact host requestId the prompt carried.
  assert.equal(dshA.promptCalls[0].requestId, a.record(ma).requestId);

  const mb = b.message("ws_wt2", sb, "ctx_b1");
  await assertRefused(b, mb, { state: "waiting", reason: "claim", kind: "databaseFile" }, snapshot(b));
  assert.equal(dshB.promptCalls.length, 0);

  // A's run finishes; the node's status read observes the terminal trace and the probe sees the run stopped.
  const agent = dshA.agents.get(sa);
  agent.finishTurn(agent.startTurn());
  assert.equal((await a.status(ma))?.phase, "completed");
  assert.equal(a.record(ma).state, "released");
  assert.deepEqual(b.ledger.active(), []);

  // A new command from the node now acquires.
  const mb2 = b.message("ws_wt2", sb, "ctx_b2");
  assert.equal((await b.submit(mb2))?.phase, "accepted");
  assert.equal(dshB.promptCalls.length, 1);
  assert.equal(b.record(mb2).state, "held");
});

test("P5 host claims: same port waits, direct DSH busy waits, unknown writers or inventory pause", async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const dsh = createDsh(["ws_wt1", "ws_other"]);
  const ctl = makeProbeControl([dsh]);
  const port = { kind: "port", port: 34567 };
  let inventory = "ok";
  const env = openHost(t, {
    tree, dsh, ctl, state,
    resources(command, target) {
      if (inventory === "null") return null;
      if (inventory === "throw") throw new Error("private host path");
      return target.workspaceId === "ws_wt1" ? [{ kind: "directory", path: tree.wt1 }, port] : [{ kind: "directory", path: tree.wt3 }, port];
    },
  });
  await recovered(env);
  const s1 = await env.bind("ws_wt1", "task_1");
  const s2 = await env.bind("ws_other", "task_2");
  const first = env.message("ws_wt1", s1, "ctx_1");
  assert.equal((await env.submit(first))?.phase, "accepted");

  // Independent repository, same dev server port.
  await assertRefused(env, env.message("ws_other", s2, "ctx_port", { taskId: "task_2" }),
    { state: "waiting", reason: "claim", kind: "port" }, snapshot(env));

  // Finish the holder so every later case is judged on its own gate.
  const agent = dsh.agents.get(s1);
  agent.finishTurn(agent.startTurn());
  assert.equal((await env.status(first))?.phase, "completed");
  assert.equal(env.record(first).state, "released");

  ctl.directDsh = "busy";
  await assertRefused(env, env.message("ws_other", s2, "ctx_direct", { taskId: "task_2" }),
    { state: "waiting", reason: "directDsh" }, snapshot(env));
  ctl.directDsh = "idle";

  ctl.externalWriters = "unknown";
  await assertRefused(env, env.message("ws_other", s2, "ctx_writers", { taskId: "task_2" }),
    { state: "paused", reason: "externalWriters" }, snapshot(env));
  ctl.externalWriters = "idle";

  ctl.residual = "busy";
  await assertRefused(env, env.message("ws_other", s2, "ctx_residual", { taskId: "task_2" }),
    { state: "waiting", reason: "residual" }, snapshot(env));
  ctl.residual = "idle";

  for (const mode of ["null", "throw"]) {
    inventory = mode;
    await assertRefused(env, env.message("ws_other", s2, `ctx_inventory_${mode}`, { taskId: "task_2" }),
      { state: "paused", reason: "inventory" }, snapshot(env));
  }
  inventory = "ok";

  const ok = env.message("ws_other", s2, "ctx_ok", { taskId: "task_2" });
  assert.equal((await env.submit(ok))?.phase, "accepted");
  assert.equal(dsh.promptCalls.length, 2);
  // resourcesFor saw only host-side target identifiers.
  assert.deepEqual(Object.keys(env.resourceCalls[0]).sort(), ["commandId", "hostId", "sessionId", "workspaceId"]);
});

test("P5 host claims: normal path acquire -> prompt -> terminal evidence -> release; earlier turn evidence never frees a later claim", async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const dsh = createDsh(["ws_wt1"]);
  const ctl = makeProbeControl([dsh]);
  const env = openHost(t, { tree, dsh, ctl, state, resources: { ws_wt1: [{ kind: "directory", path: tree.wt1 }] } });
  await recovered(env);
  const sid = await env.bind("ws_wt1");
  const agent = dsh.agents.get(sid);

  const m1 = env.message("ws_wt1", sid, "ctx_m1");
  assert.equal((await env.submit(m1))?.phase, "accepted");
  assert.equal((await env.status(m1))?.phase, "queued");
  assert.equal(env.record(m1).state, "held");
  const turn1 = agent.startTurn();
  assert.equal((await env.status(m1))?.phase, "running");
  assert.equal(env.record(m1).state, "held");
  assert.equal(ctl.calls.filter(c => c.phase === "release").length, 0, "no release attempt before a terminal trace");
  agent.finishTurn(turn1);
  assert.equal((await env.status(m1))?.phase, "completed");
  assert.deepEqual(env.record(m1), { ...env.record(m1), state: "released", releasable: true });
  assert.deepEqual(env.ledger.active(), []);

  // Turn 2 acquires again; re-reading turn 1's terminal status must not release turn 2's claim.
  const m2 = env.message("ws_wt1", sid, "ctx_m2", { revision: 2 });
  assert.equal((await env.submit(m2))?.phase, "accepted");
  const turn2 = agent.startTurn();
  assert.equal((await env.status(m1))?.phase, "completed");
  assert.equal(env.record(m2).state, "held");
  assert.equal(env.record(m2).releasable, false);
  assert.equal(env.ledger.active().length, 1);
  await env.host.reconcileGrants();
  assert.equal(env.record(m2).state, "held");

  // Turn 2 completes but the node never polls it: turn 3's submit closes it, releases it, then acquires.
  agent.finishTurn(turn2);
  const m3 = env.message("ws_wt1", sid, "ctx_m3", { revision: 3 });
  assert.equal((await env.submit(m3))?.phase, "accepted");
  assert.equal(env.record(m2).state, "released");
  assert.equal(env.record(m3).state, "held");
  assert.equal(env.ledger.active().length, 1);
  assert.equal(env.ledger.active()[0].ownerRunId, env.record(m3).requestId);
  assert.equal(dsh.promptCalls.length, 3);
});

test("P5 host claims: prompt failure keeps the claim until a confirmed stop and the probe prove the run stopped", async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const dsh = createDsh(["ws_wt1", "ws_other"]);
  const ctl = makeProbeControl([dsh]);
  const env = openHost(t, {
    tree, dsh, ctl, state, leaseWindowMs: 150,
    resources: { ws_wt1: [{ kind: "directory", path: tree.wt1 }], ws_other: [{ kind: "directory", path: tree.wt3 }] },
  });
  await recovered(env);
  const sid = await env.bind("ws_wt1");
  const m = env.message("ws_wt1", sid, "ctx_fail");
  dsh.failNextPrompts(1);
  await assert.rejects(env.submit(m), { code: "operation/unknown" });
  assert.equal(dsh.promptCalls.length, 1);
  assert.deepEqual([env.record(m).state, env.record(m).releasable], ["held", false]);
  // No terminal trace: status stays unknown and the periodic retry does not release.
  assert.equal((await env.status(m))?.phase, "unknown");
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "held");

  // Expiry alone cannot establish whether the prompt started.
  await delay(400);
  assert.equal(env.host.activeLeaseCount, 0);
  assert.equal(env.record(m).releasable, false);
  assert.equal(env.record(m).state, "held");
  assert.equal(env.host.stopDiagnostics()[0].possiblyRunning, true);
  // A stopped probe cannot replace the absent original trace.
  ctl.overrides.set(env.record(m).requestId, "stopped");
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, "held");
  assert.equal(env.ledger.active().length, 1);

  // Contrast: the op row write fails after the claim -> prompt never invoked -> releasable at once (probe still gates).
  const s2 = await env.bind("ws_other", "task_2");
  env.host.db.exec("CREATE TRIGGER p456_fail BEFORE INSERT ON cordis_task_ops BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  const m2 = env.message("ws_other", s2, "ctx_noop", { taskId: "task_2" });
  await assert.rejects(env.submit(m2), { code: "operation/unknown" });
  env.host.db.exec("DROP TRIGGER p456_fail");
  assert.equal(dsh.promptCalls.length, 1, "prompt never invoked");
  assert.deepEqual([env.record(m2).state, env.record(m2).releasable], ["held", true]);
  ctl.overrides.set(env.record(m2).requestId, "stopped");
  await env.host.reconcileGrants();
  assert.equal(env.record(m2).state, "released");
});

test("P5 host claims: revoked authorization refuses before acquire; revocation during a managed run keeps the claim until independent stop evidence", async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const dsh = createDsh(["ws_wt1"]);
  const ctl = makeProbeControl([dsh]);
  const env = openHost(t, { tree, dsh, ctl, state, resources: { ws_wt1: [{ kind: "directory", path: tree.wt1 }] } });
  await recovered(env);
  const sid = await env.bind("ws_wt1");
  const m1 = env.message("ws_wt1", sid, "ctx_live");
  assert.equal((await env.submit(m1))?.phase, "accepted");
  const agent = dsh.agents.get(sid);
  const turn = agent.startTurn();

  // Revoked mid-run: the stop path runs, but the probe cannot yet prove the exact run stopped.
  ctl.overrides.set(env.record(m1).requestId, "unknown");
  state.grantEpoch = 4;
  const result = await env.host.reconcileGrants();
  assert.deepEqual(result.confirmed, []);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(env.host.stopUndeliveredRecords().map(r => [r.sessionId, r.commandIds]), [[sid, [m1.cmd.commandId]]]);
  assert.equal(agent.status, "running");
  assert.deepEqual([env.record(m1).state, env.record(m1).releasable], ["held", false]);
  agent.finishTurn(turn);
  assert.deepEqual((await env.host.reconcileGrants()).confirmed, [], "natural completion is not a delivered stop");
  assert.deepEqual(env.host.stopUndeliveredRecords(), []);
  assert.deepEqual([env.record(m1).state, env.record(m1).releasable], ["held", true]);
  assert.equal(env.ledger.active().length, 1);
  // A tombstoned root's status gives no evidence and never releases.
  await assert.rejects(env.status(m1), { code: "permission/denied" });
  assert.equal(env.record(m1).state, "held");
  ctl.overrides.delete(env.record(m1).requestId); // probe now derives `stopped` from the finished turn
  await env.host.reconcileGrants();
  assert.equal(env.record(m1).state, "released");

  // Before submit: a stale epoch, and then the tombstoned session, are refused before any acquire.
  const acquires = () => ctl.calls.filter(c => c.phase === "acquire").length;
  const before = { acquires: acquires(), prompts: dsh.promptCalls.length, rows: env.host.resourceClaimRecords().length };
  const stale = env.message("ws_wt1", sid, "ctx_stale", { revision: 2 });
  stale.payload.target.grantEpoch = 3;
  stale.cmd.payloadDigest = taskHash(stale.payload);
  await assert.rejects(env.submit(stale), { code: "permission/denied" });
  await assert.rejects(env.submit(env.message("ws_wt1", sid, "ctx_tomb", { revision: 3 })), { code: "permission/denied" });
  assert.deepEqual(
    { acquires: acquires(), prompts: dsh.promptCalls.length, rows: env.host.resourceClaimRecords().length }, before);
  assert.deepEqual(env.ledger.active(), []);
});

test("P5 host claims: synthetic interrupted closure and stopped probe cannot prove the original turn ended", async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const dsh = createDsh(["ws_wt1", "ws_wt2"]);
  const ctl = makeProbeControl([dsh]);
  const resources = {
    ws_wt1: [{ kind: "directory", path: tree.wt1 }, { kind: "databaseFile", path: tree.testDb }],
    ws_wt2: [{ kind: "directory", path: tree.wt2 }, { kind: "databaseFile", path: tree.testDb }],
  };
  const first = openHost(t, { tree, dsh, ctl, state, resources });
  await recovered(first);
  const sid = await first.bind("ws_wt1");
  const m = first.message("ws_wt1", sid, "ctx_crash");
  assert.equal((await first.submit(m))?.phase, "accepted");
  dsh.agents.get(sid).startTurn();
  const requestId = first.record(m).requestId;
  const claimId = first.record(m).claimId;

  // Crash: host process, ledger connection and live agents all go away.
  first.close();
  dsh.simulateCrash();
  ctl.overrides.set(requestId, "unknown"); // residual process state cannot be verified yet

  const second = openHost(t, { tree, dsh, ctl, state, resources });
  const report = await second.host.recover();
  assert.equal(report.length, 1);
  assert.equal(report[0].closed, true); // native interrupted closers written
  assert.deepEqual(second.ledger.active().map(c => c.claimId), [claimId]);
  assert.deepEqual([second.record(m).state, second.record(m).releasable], ["held", false]);
  await second.host.reconcileGrants();
  await second.host.renewLeases();
  assert.equal(second.record(m).state, "held", "recovery and loops alone never release");

  // A competing worktree sharing the test DB still waits.
  const s2 = await second.bind("ws_wt2", "task_2");
  await assertRefused(second, second.message("ws_wt2", s2, "ctx_wait", { taskId: "task_2" }),
    { state: "waiting", reason: "claim", kind: "databaseFile" }, snapshot(second));

  // Evidence sees the interrupted (failed) trace, but the probe still cannot prove the run stopped.
  assert.equal((await second.status(m))?.phase, "failed");
  assert.deepEqual([second.record(m).state, second.record(m).releasable], ["held", false]);
  for (const run of ["running", "unknown"]) {
    ctl.overrides.set(requestId, run);
    await second.host.reconcileGrants();
    assert.equal(second.record(m).state, "held");
  }
  ctl.overrides.set(requestId, "stopped");
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "held");
  assert.deepEqual(second.ledger.active().map(c => c.claimId), [claimId]);
  const ok = second.message("ws_wt2", s2, "ctx_after", { taskId: "task_2" });
  await assertRefused(second, ok, { state: "waiting", reason: "claim", kind: "databaseFile" }, snapshot(second));
});

test("P5 host claims: a crash between ledger commit and host record is matched on restart and never looks empty", async t => {
  const tree = makeTree(t);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const dsh = createDsh(["ws_wt1", "ws_wt2"]);
  const ctl = makeProbeControl([dsh]);
  const resources = {
    ws_wt1: [{ kind: "directory", path: tree.wt1 }, { kind: "databaseFile", path: tree.testDb }],
    ws_wt2: [{ kind: "directory", path: tree.wt2 }, { kind: "databaseFile", path: tree.testDb }],
  };
  const first = openHost(t, { tree, dsh, ctl, state, resources });
  await recovered(first);
  const sid = await first.bind("ws_wt1");
  // Simulated crash right after the ledger commit: the host DB goes away before the claim row is updated.
  const realAcquire = first.ledger.acquire.bind(first.ledger);
  first.ledger.acquire = request => {
    const result = realAcquire(request);
    first.host.db.close();
    return result;
  };
  const m = first.message("ws_wt1", sid, "ctx_orphan");
  await assert.rejects(first.submit(m));
  assert.equal(dsh.promptCalls.length, 0);
  first.close();
  const leftover = new DatabaseSync(join(tree.root, "task-host-a.sqlite"));
  assert.deepEqual(leftover.prepare("SELECT state, claim FROM cordis_task_claims").all().map(r => ({ ...r })), [{ state: "acquiring", claim: null }]);
  leftover.close();

  const second = openHost(t, { tree, dsh, ctl, state, resources });
  await recovered(second);
  // Matched by ownerRunId; no op row exists, so the prompt never ran and the claim is releasable (probe-gated).
  assert.deepEqual([second.record(m).state, second.record(m).releasable], ["held", true]);
  assert.equal(second.ledger.active().length, 1);
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "held", "the probe has never seen the run: unknown");

  // A damaged ledger is never read as empty: submits pause on storage and the release cannot succeed.
  const raw = new DatabaseSync(tree.ledgerPath);
  t.after(() => raw.close());
  const body = raw.prepare("SELECT body FROM task_resource_claims").get().body;
  raw.exec("UPDATE task_resource_claims SET body='{}'");
  ctl.overrides.set(second.record(m).requestId, "stopped");
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "held");
  assert.throws(() => second.ledger.active(), /damaged/);
  const s2 = await second.bind("ws_wt2", "task_2");
  const damaged = second.message("ws_wt2", s2, "ctx_damaged", { taskId: "task_2" });
  const before = snapshot(second);
  assert.equal((await second.submit(damaged)).refusal, "unverified");
  assert.deepEqual(snapshot(second), before);
  assert.equal(second.record(damaged).state, "refused");
  assert.deepEqual(JSON.parse(second.record(damaged).reason), { state: "paused", reason: "storage" });

  raw.prepare("UPDATE task_resource_claims SET body=?").run(body);
  await second.host.reconcileGrants();
  assert.equal(second.record(m).state, "released");
  assert.deepEqual(second.ledger.active(), []);
});

test('P5 host claims: disconnect after admission never proves refusal or prompts twice', async t => {
  const tree = makeTree(t), dsh = createDsh(['ws']), ctl = makeProbeControl([dsh]);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const env = openHost(t, { tree, dsh, ctl, state, resources: { ws: [{ kind: 'directory', path: tree.wt1 }] } });
  await recovered(env);
  const m = env.message('ws', await env.bind('ws'), 'lost');
  const prompt = dsh.sessionController.prompt;
  dsh.sessionController.prompt = async (...args) => { await prompt(...args); throw new Error('lost reply'); };
  await assert.rejects(env.submit(m), { code: 'operation/unknown' });
  assert.equal(env.record(m).state, 'held');
  assert.equal((await env.status(m)).phase, 'queued');
  assert.equal((await env.submit(m)).phase, 'queued');
  assert.equal(dsh.promptCalls.length, 1);
});

for (const fault of ['concurrent recovery', 'lost ledger reply', 'grant changed', 'final fence', 'expired lease']) {
  test(`P5 host claims: ${fault} before prompt cannot strand a proven idle run`, async t => {
    const tree = makeTree(t), dsh = createDsh(['ws']), ctl = makeProbeControl([dsh]);
    const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
    const resources = () => {
      if (fault === 'concurrent recovery') other.host.reconcileAcquiringClaims();
      return [{kind:'directory', path:tree.wt1}];
    };
    const env = openHost(t, { tree, dsh, ctl, state, resources });
    const other = openHost(t, { tree, dsh, ctl, state, resources });
    await recovered(env);
    const m = env.message('ws', await env.bind('ws'), 'before');
    const acquire = env.ledger.acquire.bind(env.ledger);
    env.ledger.acquire = req => {
      const result = acquire(req);
      assert.equal(result.state, 'acquired');
      ctl.overrides.set(req.ownerRunId, 'notStarted');
      if (fault === 'lost ledger reply') throw new Error('lost');
      if (fault === 'grant changed') state.grantEpoch++;
      if (fault === 'expired lease') state.age = 35001;
      return result;
    };
    if (fault === 'final fence') {
      const arm = env.host.armLease.bind(env.host);
      env.host.armLease = (...args) => { arm(...args); state.grantEpoch++; };
    }
    if (fault === 'concurrent recovery') assert.equal((await env.submit(m)).refusal, 'unverified');
    else await assert.rejects(env.submit(m), {code: ['expired lease', 'lost ledger reply'].includes(fault) ? 'operation/unknown' : 'permission/denied'});
    state.age = 0;
    await env.host.reconcileGrants();
    assert.equal(dsh.promptCalls.length, 0);
    assert.deepEqual(env.ledger.active(), []);
    if (fault === 'grant changed' || fault === 'final fence') await assert.rejects(env.status(m), {code:'permission/denied'});
    else assert.equal((await env.status(m)).refusal, 'unverified');
  });
}

for (const closed of [false, true]) test(`P5 host claims: recover completed trace without a status RPC (closed=${closed})`, async t => {
  const tree = makeTree(t), dsh = createDsh(['ws']), ctl = makeProbeControl([dsh]);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const options = {tree, dsh, ctl, state, resources: {ws:[{kind:'directory', path:tree.wt1}]}};
  const env = openHost(t, options);
  await recovered(env);
  const m = env.message('ws', await env.bind('ws'), 'finish');
  const receipt = await env.submit(m);
  const agent = dsh.agents.get(m.sessionId);
  agent.finishTurn(agent.startTurn());
  if (closed) env.host.markOpClosedIfOpen(m.sessionId, m.cmd.commandId);
  env.close();
  dsh.simulateCrash();
  ctl.overrides.set(receipt.requestId, 'unknown');
  const next = openHost(t, options);
  await recovered(next);
  await next.host.reconcileGrants();
  assert.equal(next.ledger.active().length, 1);
  ctl.overrides.set(receipt.requestId, 'stopped');
  await next.host.reconcileGrants();
  assert.deepEqual(next.ledger.active(), []);
});

test('P5 withdrawal never cancels a direct turn that started during the log read', async t => {
  const tree = makeTree(t), dsh = createDsh(['ws']), ctl = makeProbeControl([dsh]);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const env = openHost(t, {tree, dsh, ctl, state, resources: {ws:[{kind:'directory', path:tree.wt1}]}});
  await recovered(env);
  const m = env.message('ws', await env.bind('ws'), 'swap');
  await env.submit(m);
  const agent = dsh.agents.get(m.sessionId);
  const turn = agent.startTurn();
  const stop = env.host.stopLiveSession(m.sessionId);
  queueMicrotask(() => {
    agent.finishTurn(turn);
    agent.enqueue('direct', 'local work');
    agent.startTurn();
  });
  await stop;
  assert.equal(dsh.runs.get('direct'), 'running');
});

test('P5 ledger: a previous handle cannot release a later run, even with a reused intent', t => {
  const tree = makeTree(t), ctl = makeProbeControl([]);
  let worktree = 'clean';
  const ledger = new TaskResourceClaims(tree.ledgerPath, MACHINE, (...args) => ({ ...ctl.probe(...args), worktree }));
  t.after(() => ledger.close());
  const request = {owner:'owner', taskId:'t', ownerRunId:'run', intentId:'a'.repeat(36), resources:[{kind:'directory',path:tree.wt1}]};
  const old = ledger.acquire(request).claim;
  ctl.overrides.set('run', 'stopped');
  worktree = 'dirty';
  assert.equal(ledger.release(old).reason, 'worktree');
  assert.equal(ledger.release(old, 'forged').reason, 'worktree');
  assert.equal(ledger.release(old, 'terminal').state, 'released');
  assert.equal(ledger.acquire(request).reason, 'worktree');
  worktree = 'clean';
  const current = ledger.acquire(request).claim;
  assert.notEqual(old.claimId, current.claimId);
  assert.equal(ledger.release(old, 'terminal').reason, 'identity');
  assert.deepEqual(ledger.active(), [current]);
});

test('P5 refusal must bind the original payload, revision, session and decision', async t => {
  const { isTaskReceipt, taskRefusal } = await import('@dsh-mobile/protocol/task-journal');
  const cmd = makeCommand(makeActor(), 'host', 'task', 'message', {contextId:'test'});
  const { DatabaseSync } = await import('node:sqlite');
  const { TaskJournal } = await import('@dsh-mobile/protocol/task-journal');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const journal = new TaskJournal(db);
  const { requestId } = journal.begin(cmd).receipt;
  const proof = taskRefusal(cmd, requestId, 'session', 2, 'busy');
  journal.record(cmd, {requestId, sessionId:'session', phase:'accepted'});
  assert.throws(() => journal.record(cmd, proof), /conflicting refusal/);
  assert.ok(isTaskReceipt(cmd, proof));
  for (const change of [{sessionId:'other'}, {sourceSeq:3}, {turnId:'1'}, {refusal:'unverified'}, {refusalDigest:undefined}]) {
    assert.equal(isTaskReceipt(cmd, {...proof,...change}), false);
  }
  for (const change of [{payloadDigest:'a'.repeat(64)}, {revision:2}, {kind:'bind'}]) {
    assert.equal(isTaskReceipt({...cmd,...change}, proof), false);
  }
});
