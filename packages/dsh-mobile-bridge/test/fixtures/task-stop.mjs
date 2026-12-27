// Synthetic DSH fakes, a synthetic probe, temp directories and temp SQLite files only. No real DSH, no real stop.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { ALL_TASK_ACTIONS, CordisTaskHost } from "../../lib/task-cordis-host.js";
import { TaskResourceClaims } from "../../lib/task-resource-claims.js";
import { afterTaskHandles, coordinates, taskContext, taskEnvironments, taskQuery, taskRegistry, taskSession, taskWorkspace } from "./task-environment.mjs";

const sha = text => createHash("sha256").update(text, "utf8").digest("hex");
const MACHINE = "mac-t4";

/**
 * Synthetic DSH modelled on rc.4: one active phase per agent; `cancel` aborts that phase whoever started it.
 * `lagLog` delays the log append of a finished turn so the log can still show it open while the next turn runs.
 */
function createDsh(workspaceIds) {
  const wsMap = new Map(workspaceIds.map(id => [id, taskWorkspace(id)]));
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
      ...taskSession(id),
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
    agents, runs, counts, sessionController, sessionPersistence,
    sessionStore: { get: id => sessions.get(id), async flush(session) { entryOf(session.id, true); return true; } },
    agentRegistry: { get: id => agents.get(id) },
    host: taskContext(sessions), sessionQuery: taskQuery(disk), workspaceRegistry: taskRegistry(wsMap),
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
  afterTaskHandles(t, () => {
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

/** One host process. `managed: false` composes the same host without resourceClaims. */
function openHost(t, { tree, dsh, ctl, state, name = "a", managed = true, leaseWindowMs, resources }) {
  const ledger = managed ? new TaskResourceClaims(tree.ledgerPath, MACHINE, ctl.probe) : undefined;
  const errors = [];
  const host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery,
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

export { createDsh, makeTree, makeProbe, openHost, actor, makeCommand, runningBotTurn, stops, NO_STOP, recovered };
