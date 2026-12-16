// T4: stop boundary of managed roots (CordisTaskHost with resourceClaims).
// DSH 0.2.2-rc.4 `Agent.cancel` and `SessionController.cancel({ sessionId })` abort whatever turn is active and have no
// turn selector. For a managed root the host must never send either on its own; it keeps the root frozen, the claim
// held, records the stop as undelivered, and frees the claim only after the original Bot trace ends and the probe says
// the exact run stopped. Non-managed hosts keep their existing cancel of the Bot's own running turn.
// Synthetic DSH fakes, a synthetic probe, temp directories and temp SQLite files only. No real DSH, no real stop.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { ALL_TASK_ACTIONS, CordisTaskHost } from "../lib/task-cordis-host.js";
import { TaskResourceClaims } from "../lib/task-resource-claims.js";
import { coordinates, taskEnvironments } from "./fixtures/task-environment.mjs";

const sha = text => createHash("sha256").update(text, "utf8").digest("hex");
const MACHINE = "mac-t4";

/**
 * Synthetic DSH modelled on rc.4: one active phase per agent; `cancel` aborts that phase whoever started it.
 * `lagLog` delays the log append of a finished turn so the log can still show it open while the next turn runs.
 */
function createDsh(workspaceIds) {
  const wsMap = new Map(workspaceIds.map(id => [id, { id, title: id, path: `/synthetic/${id}`, sessionIds: [] }]));
  const disk = new Map();
  const agents = new Map();
  const sessions = new Map();
  const runs = new Map();
  const counts = { create: 0, prompt: 0, agentCancel: 0, controllerCancel: 0, inboxRemove: 0, abortedTurns: [] };
  let nextTurn = 1;
  let clock = 1;
  let promptHook;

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
    let active; // { turn, rpcId }
    const deferred = [];
    const session = {
      id,
      get seq() { return entry.events.length; },
      inheritedEventCount: 0,
      snapshotEvents(offset = 0) { return structuredClone(entry.events.slice(offset)); },
    };
    const agent = {
      id, session, lagLog: false,
      get status() { return active ? "running" : "idle"; },
      get active() { return active; },
      inbox: {
        get nextTurn() { return inbox.nextTurn; },
        get nextStep() { return inbox.nextStep; },
        remove(messageId) {
          const idx = inbox.nextTurn.findIndex(m => m.id === messageId);
          if (idx < 0) return false;
          counts.inboxRemove++;
          const [msg] = inbox.nextTurn.splice(idx, 1);
          runs.set(msg.source.rpcId, "ended");
          push(entry, "agent/inbox/spliced", { target: "next-turn", start: idx, removedCount: 1, inserted: [], outcome: "canceled" });
          return true;
        },
      },
      cancel() {
        counts.agentCancel++;
        if (!active) return;
        counts.abortedTurns.push(active.rpcId);
        push(entry, "turn/end", { turn: active.turn, reason: { kind: "aborted" } });
        runs.set(active.rpcId, "ended");
        active = undefined;
      },
      async whenIdle() {},
      enqueue(rpcId, text) {
        const msg = { id: `msg_${entry.events.length}_${rpcId}`, role: "user", source: { kind: "user", rpcId }, content: [{ type: "text", text }] };
        push(entry, "agent/inbox/spliced", { target: "next-turn", start: inbox.nextTurn.length, inserted: [msg] });
        inbox.nextTurn.push(msg);
        runs.set(rpcId, "queued");
      },
      /** Owner input placed ahead of pending work (logged as a splice at 0). */
      enqueueFront(rpcId, text) {
        const msg = { id: `msg_${entry.events.length}_${rpcId}`, role: "user", source: { kind: "user", rpcId }, content: [{ type: "text", text }] };
        push(entry, "agent/inbox/spliced", { target: "next-turn", start: 0, inserted: [msg] });
        inbox.nextTurn.unshift(msg);
        runs.set(rpcId, "queued");
      },
      startTurn() {
        assert.equal(active, undefined, "one active phase");
        const msg = inbox.nextTurn.shift();
        assert.ok(msg, "expected a queued message");
        const turn = nextTurn++;
        active = { turn, rpcId: msg.source.rpcId };
        runs.set(msg.source.rpcId, "running");
        const write = () => {
          push(entry, "turn/start", { turn });
          push(entry, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
          push(entry, "step/start", { turn, step: 1 });
          push(entry, "user/message", msg);
        };
        if (agent.lagLog) deferred.push(write); else write();
        return turn;
      },
      finishTurn() {
        const { turn, rpcId } = active;
        active = undefined;
        runs.set(rpcId, "ended");
        const write = () => {
          push(entry, "step/end", { turn, step: 1 });
          push(entry, "turn/end", { turn, reason: { kind: "completed" } });
        };
        if (agent.lagLog) deferred.push(write); else write();
      },
      flushLog() { for (const write of deferred.splice(0)) write(); },
    };
    sessions.set(id, session);
    agents.set(id, agent);
    return agent;
  }

  const sessionController = {
    async create(req) {
      counts.create++;
      wsMap.get(req.workspaceId).sessionIds.push(req.sessionId);
      if (!agents.has(req.sessionId)) makeAgent(req.sessionId);
      return { sessionId: req.sessionId };
    },
    async prompt(req, signal) {
      signal?.throwIfAborted();
      counts.prompt++;
      const agent = agents.get(req.sessionId) ?? makeAgent(req.sessionId);
      agent.enqueue(req.requestId, req.content.map(c => c.text).join(""));
      if (promptHook) await promptHook(agent, req);
      return { accepted: true };
    },
    async cancel({ sessionId }) {
      counts.controllerCancel++;
      const agent = agents.get(sessionId);
      if (!agent) throw Object.assign(new Error("not attached"), { code: "session/not-found" });
      // rc.4 `SessionController.cancel` calls `agent.cancel({ kind: 'user' }, { keepInbox: true })` internally.
      counts.agentCancel--;
      agent.cancel();
      return { accepted: true };
    },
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
        id, access, inheritedEventCount: 0,
        async read(offset = 0) { return { events: structuredClone(entry.events.slice(offset)) }; },
        async append(events) { for (const ev of events) entry.events.push(structuredClone(ev)); },
        async flush() {},
        async close() { if (access === "write") entry.writeLocked = false; },
      };
    },
    async flush() {},
  };

  return {
    agents, runs, counts, sessionController, sessionPersistence,
    sessionStore: { get: id => sessions.get(id), async flush(session) { entryOf(session.id, true); return true; } },
    agentRegistry: { get: id => agents.get(id) },
    workspaceRegistry: { list: () => [...wsMap.values()], get: id => wsMap.get(id), archivedSessionIds: [] },
    onPrompt(fn) { promptHook = fn; },
    simulateCrash() {
      agents.clear();
      sessions.clear();
      for (const [id, entry] of [...disk]) if (!entry.materialized) disk.delete(id);
    },
  };
}

/** Synthetic trusted probe: the owner run follows what the fake DSH shows unless overridden (e.g. descendants unknown). */
function makeProbe(dsh) {
  const ctl = { overrides: new Map(), calls: [] };
  ctl.probe = (claim, phase) => {
    ctl.calls.push({ phase, ownerRunId: claim.ownerRunId });
    const base = { inventory: "complete", directDsh: "idle", externalWriters: "idle", worktree: "clean", residual: "idle", resources: claim.resources.map(() => "idle") };
    if (phase === "acquire") return { ...base, ownerRun: "notStarted" };
    let ownerRun = ctl.overrides.get(claim.ownerRunId);
    if (!ownerRun) {
      const seen = dsh.runs.get(claim.ownerRunId);
      ownerRun = seen === "ended" ? "stopped" : seen ? "running" : "unknown";
    }
    return { ...base, ownerRun };
  };
  ctl.releases = () => ctl.calls.filter(c => c.phase === "release").length;
  return ctl;
}

function makeTree(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "t4-stop-")));
  t.after(() => {
    assert.equal(dirname(root), realpathSync(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  });
  const wt1 = join(root, "repo-wt1"), wt2 = join(root, "repo-wt2");
  mkdirSync(wt1);
  mkdirSync(wt2);
  const sharedDb = join(root, "shared.sqlite");
  writeFileSync(sharedDb, "synthetic");
  return { root, wt1, wt2, sharedDb, ledgerPath: join(root, "host-claims.sqlite") };
}

const actor = {
  platformId: "plat_t4", accountId: "acc_owner1", nodeId: "bn_node1", botId: "bot_1", spaceId: "sp_1",
  threadId: "main", deviceId: "dev_1", deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
};

function makeCommand(hostId, taskId, kind, payload, revision = 1) {
  return {
    platformId: actor.platformId, accountId: actor.accountId, nodeId: actor.nodeId, botId: actor.botId,
    spaceId: actor.spaceId, hostId, taskId, kind, commandId: taskHash([taskId, kind, payload.contextId]), revision,
    payloadDigest: taskHash(payload),
  };
}

/** One host process. `managed: false` composes the same host without resourceClaims (pre-existing semantics). */
function openHost(t, { tree, dsh, ctl, state, name = "a", managed = true, leaseWindowMs, resources }) {
  const ledger = managed ? new TaskResourceClaims(tree.ledgerPath, MACHINE, ctl.probe) : undefined;
  const errors = [];
  const host = new CordisTaskHost({
    taskEnvironments,
    dbPath: join(tree.root, `task-host-${name}.sqlite`),
    hostId: "h_t4",
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: (acc, node) => (acc === "acc_owner1" && node === "bn_node1" ? state.grantEpoch : undefined),
    controlPollAgeMs: () => (state.age === undefined ? 0 : state.age),
    now: () => state.nowMs,
    onError: (phase, sessionId) => errors.push({ phase, sessionId }),
    ...(leaseWindowMs ? { leaseWindowMs } : {}),
    ...(managed ? {
      resourceClaims: {
        ledger,
        resourcesFor: (_command, target) => (typeof resources === "function" ? resources(tree) : resources)?.[target.workspaceId]
          ?? [{ kind: "directory", path: target.workspaceId === "ws2" ? tree.wt2 : tree.wt1 }],
      },
    } : {}),
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    host.close();
    ledger?.close();
  };
  t.after(close);
  return {
    host, ledger, errors, close,
    async bind(workspaceId, taskId = "task_1") {
      const payload = {
        scope: actor, grantId: "g_1", actions: [...ALL_TASK_ACTIONS], contextId: `ctx_bind_${workspaceId}_${taskId}`,
        contextDigest: sha(workspaceId), expiresAt: state.nowMs + 120_000,
        target: { ...coordinates, hostId: "h_t4", workspaceId, grantEpoch: state.grantEpoch },
      };
      const bound = await host.run(makeCommand("h_t4", taskId, "bind", payload), payload, false, () => {}, actor);
      assert.equal(bound?.phase, "bound");
      return bound.sessionId;
    },
    message(workspaceId, sessionId, contextId, { taskId = "task_1", revision = 1 } = {}) {
      const payload = {
        scope: actor, grantId: "g_1", actions: [...ALL_TASK_ACTIONS], contextId, contextDigest: sha(contextId),
        expiresAt: state.nowMs + 120_000, target: { ...coordinates, hostId: "h_t4", workspaceId, sessionId, grantEpoch: state.grantEpoch },
        messages: [{ text: `run ${contextId}` }],
      };
      return { sessionId, cmd: makeCommand("h_t4", taskId, "message", payload, revision), payload };
    },
    submit: m => host.run(m.cmd, m.payload, false, () => {}, actor),
    status: m => host.run(m.cmd, undefined, true, () => {}, actor),
    record: m => host.resourceClaimRecords().find(r => r.commandId === m.cmd.commandId),
    requestId: m => host.db.prepare("SELECT request_id FROM cordis_task_ops WHERE command_id=?").get(m.cmd.commandId)?.request_id,
  };
}

async function recovered(env) {
  assert.deepEqual(await env.host.recover(), []);
  assert.equal(env.host.isRecovered, true);
}

const stops = dsh => ({ agentCancel: dsh.counts.agentCancel, controllerCancel: dsh.counts.controllerCancel, aborted: [...dsh.counts.abortedTurns] });
const NO_STOP = { agentCancel: 0, controllerCancel: 0, aborted: [] };

/** Start one managed Bot turn and return its handles. */
async function runningBotTurn(t, opts = {}) {
  const tree = makeTree(t), dsh = createDsh(["ws", "ws2"]), ctl = makeProbe(dsh);
  const state = { nowMs: 1_700_000_000_000, grantEpoch: 3 };
  const env = openHost(t, { tree, dsh, ctl, state, ...opts });
  await recovered(env);
  const sid = await env.bind("ws");
  const m = env.message("ws", sid, "ctx_bot");
  assert.equal((await env.submit(m))?.phase, "accepted");
  const agent = dsh.agents.get(sid);
  agent.startTurn();
  return { tree, dsh, ctl, state, env, sid, m, agent };
}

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

test("T4 counterexample E: log lags the next turn; managed host never aborts the owner's turn, non-managed host keeps its old cancel", async t => {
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
      // Existing non-managed semantics are kept unchanged. They still abort the active turn, which here is the owner's.
      assert.deepEqual(stops(dsh), { agentCancel: 1, controllerCancel: 0, aborted: ["owner_E"] });
      assert.deepEqual(result.confirmed.length, 1);
      assert.deepEqual(env.host.stopUndeliveredRecords(), []);
      log("E-unmanaged", stops(dsh));
    }
  }
});

test("T4 non-managed host keeps cancelling the Bot's own running turn on revocation", async t => {
  const { dsh, state, env, sid, m, agent } = await runningBotTurn(t, { managed: false });
  const botRun = env.requestId(m);
  state.grantEpoch = 4;
  assert.deepEqual(await env.host.reconcileGrants(), { confirmed: [sid], failed: [] });
  assert.deepEqual(stops(dsh), { agentCancel: 1, controllerCancel: 0, aborted: [botRun] });
  assert.equal(agent.active, undefined);
  await env.host.reconcileGrants();
  assert.equal(dsh.counts.agentCancel, 1, "a confirmed stop is not repeated");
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
  const { tree, dsh, ctl, state, env, m } = await runningBotTurn(t);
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
    assert.ok(ctl.releases() > prev, "each tick retries the probe-gated release");
    prev = ctl.releases();
    assert.equal(JSON.parse(second.record(m).reason).reason, "ownerRun");
  }
  assert.deepEqual(stops(dsh), NO_STOP);
  ctl.overrides.set(botRun, "stopped");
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
