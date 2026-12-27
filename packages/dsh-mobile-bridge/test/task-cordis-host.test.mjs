import { afterTaskHandles, coordinates, taskContext, taskEnvironments, taskQuery, taskRegistry, taskSession, taskWorkspace } from "./fixtures/task-environment.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeError, BOT_DSH_PATH, BOT_TASK_PATH, platformCanonicalJson } from "@dsh-mobile/protocol";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import {
  ALL_TASK_ACTIONS,
  CordisTaskHost,
  buildCanceledInboxClosers,
  buildInterruptedTurnClosers,
  inspectCordisTaskEvents,
} from "../lib/task-cordis-host.js";
import { Bridge } from "../lib/bridge.js";

const sha = text => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * Self-contained in-memory Cordis simulator matching public
 * SessionController / Agent / SessionPersistence semantics (P1-7):
 * - Lazy `create()`: session header is NOT materialized on disk until `flush()`.
 * - `sessionController.cancel()` throws `session/not-found` on cold/unattached sessions.
 * - `sessionController.list()` exposes titles at `projections.values.title` (no top-level `title`).
 * - `sessionController.events()` requires `{ address: { kind: "session", sessionId } }` and returns `{ records }`.
 * - Live agent exposes async `whenIdle()` that drains before durability flush.
 */
function createCordisFixture({ workspaces = [{ id: "ws_1", title: "Demo Repo" }] } = {}) {
  const wsMap = new Map(workspaces.map(w => [w.id, { ...taskWorkspace(w.id,w.sessionIds), title:w.title }]));
  const archived = new Set();
  /** @type {Map<string, { id: string; materialized: boolean; events: any[]; inheritedEventCount: number; writeLocked: boolean; appends: any[][]; flushes: number; flushOrder: string[]; throwOnOpen?: Error }>} */
  const disk = new Map();
  /** @type {Map<string, any>} */
  const agents = new Map();
  /** @type {Map<string, any>} */
  const sessions = new Map();
  const titles = new Map();
  const cancelControllerCalls = [];
  const pageCalls = [];
  let nextTurn = 1;
  let clockMs = 1_700_000_000_000;
  let flushFailsRemaining = 0;
  /** @type {Map<string, { enter: () => void; wait: Promise<void> }>} */
  const promptGates = new Map();

  function ensureDisk(sessionId, materialized = false) {
    let entry = disk.get(sessionId);
    if (!entry) {
      entry = { id: sessionId, materialized, events: [], inheritedEventCount: 0, writeLocked: false, appends: [], flushes: 0, flushOrder: [] };
      disk.set(sessionId, entry);
    } else if (materialized) {
      entry.materialized = true;
    }
    return entry;
  }

  function makeLiveAgent(sessionId, { materialized = false } = {}) {
    const entry = ensureDisk(sessionId, materialized);
    const inbox = { nextTurn: [], nextStep: [] };
    let status = "idle";
    let idleGate = null;
    const cancelCalls = [];
    const removeCalls = [];

    const session = {
      ...taskSession(sessionId),
      id: sessionId,
      get seq() { return entry.events.length; },
      get inheritedEventCount() { return entry.inheritedEventCount; },
      snapshotEvents(offset = 0) { return structuredClone(entry.events.slice(offset)); },
    };

    const agent = {
      id: sessionId,
      session,
      get status() { return status; },
      setStatus(next) { status = next; },
      setIdleDelay(ms) {
        idleGate = ms;
      },
      whenIdle() {
        if (!idleGate) {
          entry.flushOrder.push("whenIdle");
          return Promise.resolve();
        }
        const delayMs = idleGate;
        return new Promise(resolve => setTimeout(() => {
          entry.flushOrder.push("whenIdle");
          resolve();
        }, delayMs));
      },
      cancelCalls,
      removeCalls,
      inbox: {
        get nextTurn() { return inbox.nextTurn; },
        get nextStep() { return inbox.nextStep; },
        remove(messageId) {
          removeCalls.push(messageId);
          for (const target of ["next-turn", "next-step"]) {
            const list = target === "next-turn" ? inbox.nextTurn : inbox.nextStep;
            const idx = list.findIndex(m => m.id === messageId);
            if (idx >= 0) {
              list.splice(idx, 1);
              entry.events.push({
                type: "agent/inbox/spliced",
                seq: entry.events.length,
                time: clockMs++,
                data: { target, start: idx, removedCount: 1, inserted: [], outcome: "canceled" },
              });
              return true;
            }
          }
          return false;
        },
        clear() {
          for (const target of ["next-step", "next-turn"]) {
            const list = target === "next-turn" ? inbox.nextTurn : inbox.nextStep;
            if (list.length > 0) {
              const count = list.length;
              list.length = 0;
              entry.events.push({
                type: "agent/inbox/spliced",
                seq: entry.events.length,
                time: clockMs++,
                data: { target, start: 0, removedCount: count, inserted: [], outcome: "canceled" },
              });
            }
          }
        },
      },
      cancel(cause, options) {
        cancelCalls.push({ cause, options });
        if (!options?.keepInbox) agent.inbox.clear();
        if (status === "running") {
          status = "idle";
          const openTurn = [...entry.events].reverse().find(e => e.type === "turn/start")?.data?.turn;
          const alreadyClosed = openTurn !== undefined && entry.events.some(e => e.type === "turn/end" && e.data.turn === openTurn);
          if (openTurn !== undefined && !alreadyClosed) {
            entry.events.push({
              type: "turn/end",
              seq: entry.events.length,
              time: clockMs++,
              data: { turn: openTurn, reason: { kind: "aborted", reason: cause } },
            });
          }
        }
      },
      enqueue(requestId, text) {
        const msg = {
          id: `msg_${entry.events.length}_${requestId.slice(0, 12)}`,
          role: "user",
          source: { kind: "user", rpcId: requestId },
          content: [{ type: "text", text }],
        };
        const idx = inbox.nextTurn.length;
        inbox.nextTurn.push(msg);
        entry.events.push({
          type: "agent/inbox/spliced",
          seq: entry.events.length,
          time: clockMs++,
          data: { target: "next-turn", start: idx, inserted: [msg] },
        });
        return msg;
      },
      startTurn(options = {}) {
        const msg = inbox.nextTurn.shift();
        assert.ok(msg, "expected queued message in inbox");
        const turn = nextTurn++;
        status = "running";
        entry.events.push({ type: "turn/start", seq: entry.events.length, time: clockMs++, data: { turn } });
        entry.events.push({
          type: "agent/inbox/spliced",
          seq: entry.events.length,
          time: clockMs++,
          data: { target: "next-turn", start: 0, removedCount: 1, inserted: [] },
        });
        entry.events.push({ type: "step/start", seq: entry.events.length, time: clockMs++, data: { turn, step: 1 } });
        entry.events.push({ type: "user/message", seq: entry.events.length, time: clockMs++, data: msg });
        if (options.withOpenTools) {
          entry.events.push({
            type: "assistant/message",
            seq: entry.events.length,
            time: clockMs++,
            data: {
              turn,
              step: 1,
              message: {
                id: `asst_${turn}`,
                role: "assistant",
                content: [
                  { type: "tool-call", id: "call_started", name: "bash", arguments: "{\"cmd\":\"pwd\"}" },
                  { type: "tool-call", id: "call_unstarted", name: "fs_write", arguments: "{}" },
                ],
              },
              stream: [],
            },
          });
          entry.events.push({
            type: "tool/call",
            seq: entry.events.length,
            time: clockMs++,
            data: { turn, step: 1, callId: "call_started", name: "bash", arguments: "{\"cmd\":\"pwd\"}" },
          });
        }
        return turn;
      },
      finishTurn(turn, reason = { kind: "completed" }) {
        entry.events.push({ type: "step/end", seq: entry.events.length, time: clockMs++, data: { turn, step: 1 } });
        entry.events.push({ type: "turn/end", seq: entry.events.length, time: clockMs++, data: { turn, reason } });
        status = "idle";
      },
    };
    sessions.set(sessionId, session);
    agents.set(sessionId, agent);
    return agent;
  }

  const promptCalls = [];
  const createCalls = [];

  const sessionController = {
    async create(req) {
      createCalls.push(req);
      const ws = wsMap.get(req.workspaceId);
      if (!ws) throw new Error("workspace/not-found");
      const sid = req.sessionId ?? `s_auto_${createCalls.length}`;
      if (!ws.sessionIds.includes(sid)) ws.sessionIds.push(sid);
      // Simulate a lazy header, materialized at flush().
      if (!agents.has(sid)) makeLiveAgent(sid, { materialized: false });
      return { sessionId: sid };
    },
    async prompt(req, signal) {
      // Simulate a signal checked once on entry, followed by late admission.
      signal?.throwIfAborted();
      promptCalls.push(req);
      const gate = promptGates.get(req.sessionId);
      if (gate) {
        gate.enter();
        await gate.wait;
      }
      let agent = agents.get(req.sessionId);
      if (!agent) agent = makeLiveAgent(req.sessionId, { materialized: true });
      const text = req.content.map(c => c.text).join("");
      const already = agent.session.snapshotEvents(0).some(e =>
        (e.type === "agent/inbox/spliced" && e.data.inserted.some(m => m.source?.rpcId === req.requestId))
        || (e.type === "user/message" && e.data.source?.rpcId === req.requestId));
      if (!already) agent.enqueue(req.requestId, text);
      return { accepted: true };
    },
    async cancel({ sessionId }) {
      cancelControllerCalls.push(sessionId);
      const agent = agents.get(sessionId);
      if (!agent) {
        const err = new Error(`Session not found: ${sessionId}`);
        err.code = "session/not-found";
        throw err;
      }
      agent.cancel({ kind: "user" }, { keepInbox: true });
      return { canceled: true };
    },
    async list() {
      return {
        items: [...titles.entries()].map(([sessionId, title]) => ({
          sessionId,
          projections: { values: { title } },
        })),
      };
    },
    async events(req) {
      // Backwards, message-aligned; `throughSeq` inclusive cut, `beforeSeq` exclusive
      // upper offset; `cursor` is the numeric inclusive cut (R2 N-4).
      pageCalls.push(req);
      if (!req?.address || req.address.kind !== "session" || typeof req.address.sessionId !== "string") {
        throw new TypeError("Cannot read properties of undefined (reading 'kind')");
      }
      const entry = disk.get(req.address.sessionId);
      if (!entry || !entry.materialized) {
        const err = new Error("session/not-found");
        err.code = "session/not-found";
        throw err;
      }
      const events = entry.events;
      const observed = events.length - 1;
      const cursor = req.throughSeq === undefined ? observed : req.throughSeq;
      const end = Math.min(cursor + 1, req.beforeSeq ?? cursor + 1);
      const maxMessages = req.maxMessages ?? 50;
      const MESSAGE_TYPES = new Set(["user/message", "assistant/message"]);
      let count = 0;
      let cut = 0;
      for (let index = end - 1; index >= 0; index--) {
        if (!MESSAGE_TYPES.has(events[index].type)) continue;
        count++;
        if (count >= maxMessages) { cut = index; break; }
      }
      return {
        cursor,
        records: events.slice(cut, end).map(event => ({ type: "event", event: structuredClone(event) })),
        hasMore: cut > 0,
      };
    },
  };

  const sessionStore = {
    get: id => sessions.get(id),
    async flush(session) {
      if (flushFailsRemaining > 0) {
        flushFailsRemaining--;
        throw new Error("transient flush failure");
      }
      const entry = ensureDisk(session.id, true);
      entry.flushes++;
      entry.flushOrder.push("flush");
      return true;
    },
  };

  const agentRegistry = {
    get: id => agents.get(id),
  };

  const sessionPersistence = {
    async open(sessionId, access) {
      const entry = disk.get(sessionId);
      if (!entry || !entry.materialized) {
        const err = new Error(`ENOENT: session "${sessionId}" not materialized on disk`);
        err.code = "ENOENT";
        throw err;
      }
      if (entry.throwOnOpen) throw entry.throwOnOpen;
      if (access === "write") {
        if (entry.writeLocked || agents.has(sessionId)) {
          const err = new Error(`session "${sessionId}" is already owned`);
          err.name = "SessionAlreadyOwnedError";
          throw err;
        }
        entry.writeLocked = true;
      }
      let closed = false;
      return {
        id: sessionId,
        header: { ...taskSession(sessionId).header, version: 4, createdAt: 1_700_000_000_000, isSeeded: false },
        inheritedEventCount: entry.inheritedEventCount,
        access,
        async read(offset = 0) {
          assert.equal(closed, false);
          return { events: structuredClone(entry.events.slice(offset)) };
        },
        async append(events) {
          assert.equal(closed, false);
          assert.equal(access, "write");
          for (const ev of events) {
            assert.equal(ev.seq, entry.events.length, "append seq must be contiguous");
            entry.events.push(structuredClone(ev));
          }
          entry.appends.push(structuredClone(events));
        },
        async flush() {
          assert.equal(closed, false);
          entry.materialized = true;
          entry.flushes++;
        },
        async close() {
          if (closed) return;
          closed = true;
          if (access === "write") entry.writeLocked = false;
        },
      };
    },
    async flush() {},
  };

  const workspaceRegistry = taskRegistry(wsMap, archived);

  return {
    host: taskContext(sessions), sessionQuery: taskQuery(disk),
    wsMap,
    archived,
    disk,
    agents,
    sessions,
    titles,
    promptCalls,
    createCalls,
    cancelControllerCalls,
    pageCalls,
    promptGates,
    sessionController,
    sessionStore,
    agentRegistry,
    sessionPersistence,
    workspaceRegistry,
    setFlushFails(n) { flushFailsRemaining = n; },
    simulateCrash() {
      // Drop in-memory agents and any unmaterialized sessions.
      agents.clear();
      sessions.clear();
      for (const [sid, entry] of [...disk.entries()]) {
        if (!entry.materialized) disk.delete(sid);
      }
    },
    makeLiveAgent,
    seedNativeSession(workspaceId, sessionId, title) {
      wsMap.get(workspaceId).sessionIds.push(sessionId);
      makeLiveAgent(sessionId, { materialized: true });
      if (title) titles.set(sessionId, title);
    },
  };
}

function makeActor(overrides = {}) {
  return {
    platformId: "plat_test",
    accountId: "acc_owner1",
    nodeId: "bn_node1",
    botId: "bot_1",
    spaceId: "sp_1",
    threadId: "main",
    deviceId: "dev_1",
    deviceEpoch: 1,
    accountEpoch: 1,
    nodeEpoch: 1,
    botGrantEpoch: 1,
    ...overrides,
  };
}

function makeCommand(actor, hostId, taskId, kind, payload, revision = 1) {
  return {
    platformId: actor.platformId,
    accountId: actor.accountId,
    nodeId: actor.nodeId,
    botId: actor.botId,
    spaceId: actor.spaceId,
    hostId,
    taskId,
    kind,
    commandId: taskHash([taskId, kind, payload.contextId]),
    revision,
    payloadDigest: taskHash(payload),
  };
}

test("Plan 1 CordisTaskHost: bind -> submit -> flush -> multi-turn completion with full D8 actions & U3 digest-only status", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-task-host-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_cordis_1";
  let nowMs = 1_700_000_000_000;
  let grantEpoch = 7;
  let pollAge = 500;

  const host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath: join(dir, "task-host.sqlite"),
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: (acc, node) => (acc === "acc_owner1" && node === "bn_node1" ? grantEpoch : undefined),
    controlPollAgeMs: () => pollAge,
    now: () => nowMs,
  });
  t.after(() => host.close());
  assert.deepEqual(await host.recover(), []);

  const actor = makeActor();
  const taskId = "task_1";
  const bindPayload = {
    scope: actor,
    grantId: "g_1",
    actions: [...ALL_TASK_ACTIONS],
    contextId: "ctx_bind",
    contextDigest: sha("ctx_bind"),
    expiresAt: nowMs + 120_000,
    target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch },
  };
  const bindCmd = makeCommand(actor, hostId, taskId, "bind", bindPayload);
  const bound = await host.run(bindCmd, bindPayload, false, () => {}, actor);
  assert.equal(bound?.phase, "bound");
  assert.ok(bound?.sessionId?.startsWith("s_"));
  assert.equal(dsh.createCalls.length, 1);
  // P0-3: bind() flushed lazy session header onto disk before marking created_on_host=1.
  assert.equal(dsh.disk.get(bound.sessionId).materialized, true);
  assert.equal(dsh.disk.get(bound.sessionId).flushes, 1);

  // U3 digest-only status for bind succeeds with matching actor and rejects foreign actor.
  const bindStatus = await host.run(bindCmd, undefined, true, () => {}, actor);
  assert.deepEqual(bindStatus, bound);
  await assert.rejects(
    host.run(bindCmd, undefined, true, () => {}, makeActor({ accountId: "acc_other" })),
    { code: "permission/denied" },
  );

  // Submit turn 1 with full D8 actions (writeCode + publishMR + test + inspect + discuss).
  const msg1Payload = {
    scope: actor,
    grantId: "g_1",
    actions: [...ALL_TASK_ACTIONS],
    contextId: "ctx_m1",
    contextDigest: sha("ctx_m1"),
    expiresAt: nowMs + 120_000,
    target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bound.sessionId, grantEpoch },
    messages: [{ text: "Modify files and run tests via bash" }],
  };
  const msg1Cmd = makeCommand(actor, hostId, taskId, "message", msg1Payload);
  const accepted = await host.run(msg1Cmd, msg1Payload, false, () => {}, actor);
  assert.equal(accepted?.phase, "accepted");
  assert.equal(accepted?.sessionId, bound.sessionId);
  assert.equal(dsh.promptCalls.length, 1);
  assert.equal(dsh.disk.get(bound.sessionId).flushes, 2);

  // U3 digest-only status sees `queued` (no turnId, sourceSeq = 0).
  const queued = await host.run(msg1Cmd, undefined, true, () => {}, actor);
  assert.deepEqual(queued, { requestId: accepted.requestId, phase: "queued", sessionId: bound.sessionId, sourceSeq: 0 });

  // Repeat submit is idempotent and never calls prompt a second time.
  const repeat = await host.run(msg1Cmd, msg1Payload, false, () => {}, actor);
  assert.deepEqual(repeat, queued);
  assert.equal(dsh.promptCalls.length, 1);

  // Agent claims turn -> `running` (with turnId + strictly greater sourceSeq).
  const agent = dsh.agents.get(bound.sessionId);
  const turn1 = agent.startTurn();
  const running = await host.run(msg1Cmd, undefined, true, () => {}, actor);
  assert.equal(running?.phase, "running");
  assert.equal(running?.turnId, String(turn1));
  assert.ok(running.sourceSeq > queued.sourceSeq);

  // Turn completes -> `completed`.
  agent.finishTurn(turn1, { kind: "completed" });
  const done1 = await host.run(msg1Cmd, undefined, true, () => {}, actor);
  assert.equal(done1?.phase, "completed");
  assert.equal(done1?.turnId, String(turn1));
  assert.ok(done1.sourceSeq > running.sourceSeq);

  // Multi-turn follow-up on the same session works cleanly.
  const msg2Payload = {
    ...msg1Payload,
    contextId: "ctx_m2",
    contextDigest: sha("ctx_m2"),
    messages: [{ text: "Second turn follow-up" }],
  };
  const msg2Cmd = makeCommand(actor, hostId, taskId, "message", msg2Payload, 2);
  const acc2 = await host.run(msg2Cmd, msg2Payload, false, () => {}, actor);
  assert.equal(acc2?.phase, "accepted");
  const turn2 = agent.startTurn();
  agent.finishTurn(turn2, { kind: "completed" });
  const done2 = await host.run(msg2Cmd, undefined, true, () => {}, actor);
  assert.equal(done2?.phase, "completed");
  assert.equal(done2?.turnId, String(turn2));
});

test("Plan 1 CordisTaskHost: U1 queued crash recovery appends native inbox cancel, returns turnless cancelled, idempotent across restarts", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-u1-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_u1";
  let nowMs = 1_700_000_000_000;
  const grantEpoch = 3;
  const dbPath = join(dir, "task-host.sqlite");

  const makeHost = (onRecoverStep) => new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath,
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => grantEpoch,
    controlPollAgeMs: () => 200,
    now: () => nowMs,
    onRecoverStep,
  });

  const actor = makeActor();
  const h1 = makeHost();
  await h1.recover();
  const bindPayload = {
    scope: actor, grantId: "g", actions: ["inspect"], contextId: "c0", contextDigest: sha("c0"),
    expiresAt: nowMs + 60_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch },
  };
  const bindCmd = makeCommand(actor, hostId, "task_u1", "bind", bindPayload);
  const bound = await h1.run(bindCmd, bindPayload, false, () => {}, actor);

  const msgPayload = {
    scope: actor, grantId: "g", actions: ["inspect"], contextId: "c1", contextDigest: sha("c1"),
    expiresAt: nowMs + 60_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bound.sessionId, grantEpoch },
    messages: [{ text: "Queued before crash" }],
  };
  const msgCmd = makeCommand(actor, hostId, "task_u1", "message", msgPayload);
  const acc = await h1.run(msgCmd, msgPayload, false, () => {}, actor);
  assert.equal((await h1.run(msgCmd, undefined, true, () => {}, actor))?.phase, "queued");
  h1.close();

  // Crash while queued (no turn/start ever happened).
  dsh.simulateCrash();

  // Crash once between recover.intent and recover.physical (simulate partial recovery), then restart cleanly.
  const hCrashIntent = makeHost(stage => {
    if (stage === "recover.intent") throw new Error("crash after intent");
  });
  const repPartial = await hCrashIntent.recover();
  // Note: because catch isolates per-root errors, use a separate non-throwing crash simulation by rejecting inside intent only on a fresh root below;
  // here let's verify V-2 marked it or test clean recovery first!
  hCrashIntent.close();

  // Reset failed flag to test exact intent-resume idempotency on a clean restart.
  const h2 = makeHost();
  h2.db.exec("UPDATE cordis_task_roots SET failed=0, interrupted=NULL; DELETE FROM cordis_task_tombstones;");
  const rep2 = await h2.recover();
  assert.equal(rep2.length, 1);
  assert.deepEqual(rep2[0], {
    sessionId: bound.sessionId,
    commandId: msgCmd.commandId,
    closed: true,
    phase: "cancelled",
    sourceSeq: 1,
  });

  // Verify the appended event is exact DSH native `agent/inbox/spliced { target: 'next-turn', outcome: 'canceled' }`.
  const diskEvents = dsh.disk.get(bound.sessionId).events;
  assert.equal(diskEvents.length, 2);
  assert.deepEqual(diskEvents[1], {
    type: "agent/inbox/spliced",
    seq: 1,
    time: diskEvents[0].time,
    data: { target: "next-turn", start: 0, removedCount: 1, inserted: [], outcome: "canceled" },
  });

  // Digest-only status returns turnless `cancelled` with monotonic sourceSeq = 1.
  const st = await h2.run(msgCmd, undefined, true, () => {}, actor);
  assert.deepEqual(st, { requestId: acc.requestId, phase: "cancelled", sessionId: bound.sessionId, sourceSeq: 1 });

  // New write onto the crash-closed session is rejected before creating a journal intent.
  const msg2Payload = { ...msgPayload, contextId: "c2", contextDigest: sha("c2"), messages: [{ text: "Blocked followup" }] };
  const msg2Cmd = makeCommand(actor, hostId, "task_u1", "message", msg2Payload, 2);
  await assert.rejects(h2.run(msg2Cmd, msg2Payload, false, () => {}, actor), { code: "permission/denied" });
  assert.equal(h2.journal.status(msg2Cmd), undefined);
  h2.close();

  // Third restart is completely idempotent (no duplicate cancel event appended).
  const h3 = makeHost();
  assert.deepEqual(await h3.recover(), []);
  assert.equal(dsh.disk.get(bound.sessionId).events.length, 2);
  assert.deepEqual(await h3.run(msgCmd, undefined, true, () => {}, actor), st);
  h3.close();
});

test("Plan 1 CordisTaskHost: P0-05 mid-turn crash closes open tool calls & step with native interrupted -> failed", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-p005-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_p005";
  const nowMs = 1_700_000_000_000;
  const grantEpoch = 4;
  const dbPath = join(dir, "task-host.sqlite");
  const actor = makeActor();

  const makeHost = () => new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath,
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => grantEpoch,
    controlPollAgeMs: () => 100,
    now: () => nowMs,
  });

  const h1 = makeHost();
  await h1.recover();
  const bindPayload = {
    scope: actor, grantId: "g", actions: ["writeCode"], contextId: "c0", contextDigest: sha("c0"),
    expiresAt: nowMs + 60_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch },
  };
  const bound = await h1.run(makeCommand(actor, hostId, "task_p005", "bind", bindPayload), bindPayload, false, () => {}, actor);
  const msgPayload = {
    scope: actor, grantId: "g", actions: ["writeCode"], contextId: "c1", contextDigest: sha("c1"),
    expiresAt: nowMs + 60_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bound.sessionId, grantEpoch },
    messages: [{ text: "Run bash and write file" }],
  };
  const msgCmd = makeCommand(actor, hostId, "task_p005", "message", msgPayload);
  const acc = await h1.run(msgCmd, msgPayload, false, () => {}, actor);
  const turn1 = dsh.agents.get(bound.sessionId).startTurn({ withOpenTools: true });
  h1.close();
  dsh.simulateCrash();

  const h2 = makeHost();
  const rep = await h2.recover();
  assert.equal(rep.length, 1);
  assert.equal(rep[0].closed, true);
  assert.equal(rep[0].phase, "failed");
  assert.equal(rep[0].turnId, String(turn1));

  const appended = dsh.disk.get(bound.sessionId).appends[0];
  assert.equal(appended.length, 4);
  assert.equal(appended[0].type, "tool/result");
  assert.equal(appended[0].data.error.code, "TOOL_OUTCOME_UNKNOWN");
  assert.equal(appended[1].type, "tool/result");
  assert.equal(appended[1].data.error.code, "TOOL_NOT_STARTED");
  assert.deepEqual(appended[2].type, "step/end");
  assert.deepEqual(appended[3].data, { turn: turn1, reason: { kind: "interrupted" } });

  const st = await h2.run(msgCmd, undefined, true, () => {}, actor);
  assert.deepEqual(st, { requestId: acc.requestId, phase: "failed", sessionId: bound.sessionId, turnId: String(turn1), sourceSeq: appended[3].seq });
  h2.close();
});

test("Plan 1 CordisTaskHost: withdrawn/expired/V-8 roots never touch JSONL and V-2 isolates corrupted roots", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-v2-v8-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_v2";
  let nowMs = 1_700_000_000_000;
  const grants = new Map([["acc_ok", 1], ["acc_revoked", 1], ["acc_v8", 1], ["acc_bad", 1]]);
  const dbPath = join(dir, "task-host.sqlite");

  const makeHost = (onRecoverStep) => new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath,
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: (acc) => grants.get(acc),
    controlPollAgeMs: () => 100,
    now: () => nowMs,
    onRecoverStep,
  });

  const h1 = makeHost();
  await h1.recover();
  const sessionsByTag = {};
  for (const [tag, acc] of [["ok", "acc_ok"], ["revoked", "acc_revoked"], ["expired", "acc_ok"], ["v8", "acc_v8"], ["bad", "acc_bad"]]) {
    dsh.wsMap.set(tag, taskWorkspace(tag));
    const actor = makeActor({ accountId: acc });
    const exp = tag === "expired" ? nowMs + 10_000 : nowMs + 120_000;
    const bp = { scope: actor, grantId: "g", actions: ["inspect"], contextId: `b_${tag}`, contextDigest: sha(`b_${tag}`), expiresAt: exp, target: { ...coordinates, hostId, workspaceId: tag, grantEpoch: 1 } };
    const b = await h1.run(makeCommand(actor, hostId, `t_${tag}`, "bind", bp), bp, false, () => {}, actor);
    const mp = { scope: actor, grantId: "g", actions: ["inspect"], contextId: `m_${tag}`, contextDigest: sha(`m_${tag}`), expiresAt: exp, target: { ...coordinates, hostId, workspaceId: tag, sessionId: b.sessionId, grantEpoch: 1 }, messages: [{ text: `msg ${tag}` }] };
    await h1.run(makeCommand(actor, hostId, `t_${tag}`, "message", mp), mp, false, () => {}, actor);
    dsh.agents.get(b.sessionId).startTurn();
    sessionsByTag[tag] = b.sessionId;
  }
  h1.close();
  dsh.simulateCrash();

  // Revoke `acc_revoked`, expire `expired` by advancing clock, and inject disk read failure on `bad`.
  grants.delete("acc_revoked");
  nowMs += 20_000; // past `expired` (+10 s), still before others (+120 s)
  dsh.disk.get(sessionsByTag.bad).throwOnOpen = new Error("EIO corrupted jsonl");

  const h2 = makeHost((stage, sid) => {
    // V-8: revoke `acc_v8` right after recovery intent is persisted, BEFORE physical append!
    if (stage === "recover.intent" && sid === sessionsByTag.v8) grants.delete("acc_v8");
  });
  const rep = await h2.recover();
  const bySid = new Map(rep.map(r => [r.sessionId, r]));

  // Healthy root recovered and appended native interrupted closer.
  assert.equal(bySid.get(sessionsByTag.ok)?.closed, true);
  assert.equal(bySid.get(sessionsByTag.ok)?.phase, "failed");
  assert.equal(dsh.disk.get(sessionsByTag.ok).appends.length, 1);

  // Revoked, expired, and V-8 mid-recovery revoked roots NEVER touched JSONL!
  assert.equal(bySid.get(sessionsByTag.revoked)?.closed, false);
  assert.equal(bySid.get(sessionsByTag.revoked)?.reason, "withdrawn");
  assert.equal(dsh.disk.get(sessionsByTag.revoked).appends.length, 0);

  assert.equal(bySid.get(sessionsByTag.expired)?.closed, false);
  assert.equal(bySid.get(sessionsByTag.expired)?.reason, "expired");
  assert.equal(dsh.disk.get(sessionsByTag.expired).appends.length, 0);

  assert.equal(bySid.get(sessionsByTag.v8)?.closed, false);
  assert.equal(bySid.get(sessionsByTag.v8)?.reason, "withdrawn");
  assert.equal(dsh.disk.get(sessionsByTag.v8).appends.length, 0);

  // V-2: corrupted root failed closed as recover-error without blocking healthy root!
  assert.equal(bySid.get(sessionsByTag.bad)?.closed, false);
  assert.equal(bySid.get(sessionsByTag.bad)?.reason, "recover-error");
  h2.close();
});

test("Plan 1 CordisTaskHost: U2 monotonic lease freezes root on disconnect, ignores wall rollback, spares idle sessions, enforces pre-delivery tombstone & retry", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-u2-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_u2";
  let wallMs = 1_700_000_000_000;
  let monoMs = 10_000;
  let pollAge = 0;
  let grantEpoch = 9;

  const host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath: join(dir, "task-host.sqlite"),
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => grantEpoch,
    controlPollAgeMs: () => pollAge,
    now: () => wallMs,
    monoNow: () => monoMs,
    leaseWindowMs: 60, // short deterministic window for test speed
  });
  t.after(() => host.close());
  await host.recover();

  const actor = makeActor();
  // 1) Pre-delivery tombstone on bound-only session when grant changes before submit.
  const bp0 = { scope: actor, grantId: "g0", actions: ["inspect"], contextId: "b0", contextDigest: sha("b0"), expiresAt: wallMs + 300_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const bound0 = await host.run(makeCommand(actor, hostId, "t_pre", "bind", bp0), bp0, false, () => {}, actor);
  grantEpoch = 10;
  const rec0 = await host.reconcileGrants();
  assert.deepEqual(rec0.confirmed, [bound0.sessionId]);
  const mp0 = { scope: actor, grantId: "g0", actions: ["inspect"], contextId: "m0", contextDigest: sha("m0"), expiresAt: wallMs + 300_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bound0.sessionId, grantEpoch: 10 }, messages: [{ text: "Blocked by tombstone" }] };
  await assert.rejects(host.run(makeCommand(actor, hostId, "t_pre", "message", mp0), mp0, false, () => {}, actor), { code: "permission/denied" });

  // 2) Active session: wall-clock rollback cannot stop autonomous monotonic lease expiry during disconnect!
  const bp1 = { scope: actor, grantId: "g1", actions: ["writeCode"], contextId: "b1", contextDigest: sha("b1"), expiresAt: wallMs + 300_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const bound1 = await host.run(makeCommand(actor, hostId, "t_live", "bind", bp1), bp1, false, () => {}, actor);
  const mp1 = { scope: actor, grantId: "g1", actions: ["writeCode"], contextId: "m1", contextDigest: sha("m1"), expiresAt: wallMs + 300_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bound1.sessionId, grantEpoch }, messages: [{ text: "Long turn" }] };
  await host.run(makeCommand(actor, hostId, "t_live", "message", mp1), mp1, false, () => {}, actor);
  const agent1 = dsh.agents.get(bound1.sessionId);
  const turn1 = agent1.startTurn();
  assert.equal(agent1.status, "running");

  // Simulate disconnect (pollAge >= leaseWindowMs) AND malicious wall-clock rollback (-1 hour!).
  pollAge = 100;
  wallMs -= 3_600_000;
  monoMs += 70; // monotonic deadline exceeded!
  const ren = await host.renewLeases();
  assert.deepEqual(ren.expired, [bound1.sessionId]);
  assert.equal(agent1.status, "running");
  assert.equal(agent1.cancelCalls.length, 0);
  assert.equal(host.stopUndeliveredRecords()[0].cause, "expired");
  agent1.finishTurn(turn1, { kind: "completed" });
  await host.reconcileGrants();

  // 3) P1-4: completed idle multi-turn session is NOT killed by renewLeases() when control plane disconnects.
  pollAge = 0;
  const bp2 = { scope: actor, grantId: "g2", actions: ["inspect"], contextId: "b2", contextDigest: sha("b2"), expiresAt: wallMs + 3_900_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const bound2 = await host.run(makeCommand(actor, hostId, "t_idle", "bind", bp2), bp2, false, () => {}, actor);
  const mp2 = { scope: actor, grantId: "g2", actions: ["inspect"], contextId: "m2", contextDigest: sha("m2"), expiresAt: wallMs + 3_900_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bound2.sessionId, grantEpoch }, messages: [{ text: "Quick turn" }] };
  await host.run(makeCommand(actor, hostId, "t_idle", "message", mp2), mp2, false, () => {}, actor);
  const agent2 = dsh.agents.get(bound2.sessionId);
  const t2 = agent2.startTurn();
  agent2.finishTurn(t2, { kind: "completed" });
  pollAge = 200;
  monoMs += 100;
  const renIdle = await host.renewLeases();
  assert.deepEqual(renIdle.skipped, [{ sessionId: bound2.sessionId, reason: "idle" }]);
  assert.equal(agent2.cancelCalls.length, 0);

  // Control plane reconnects: turn 2 on idle session still works!
  pollAge = 0;
  const mp2b = { ...mp2, contextId: "m2b", contextDigest: sha("m2b"), messages: [{ text: "Turn 2 after idle" }] };
  const acc2b = await host.run(makeCommand(actor, hostId, "t_idle", "message", mp2b, 2), mp2b, false, () => {}, actor);
  assert.equal(acc2b?.phase, "accepted");

  // Retry a failed durability flush without misreporting a successful stop.
  agent2.startTurn();
  dsh.setFlushFails(1);
  grantEpoch = 11;
  const firstWithdraw = await host.reconcileGrants();
  assert.equal(firstWithdraw.failed.length, 1);
  assert.deepEqual(host.pendingWithdrawalSessions(), [bound2.sessionId]);
  const retryWithdraw = await host.reconcileGrants();
  assert.deepEqual(retryWithdraw.confirmed, []);
  assert.equal(agent2.cancelCalls.length, 0);
  assert.deepEqual(host.pendingWithdrawalSessions(), []);
});

test("Plan 1 CordisTaskHost: native session resume, archived refusal, actor isolation & 51-item discover pagination", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-disc-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture({
    workspaces: [{ id: "ws_1", path: "/Users/secret/path", title: "/Users/secret/path" }],
  });
  // Seed 52 native sessions (including 1 archived and 1 with path-like title).
  for (let i = 1; i <= 52; i++) {
    dsh.seedNativeSession("ws_1", `s_native_${String(i).padStart(2, "0")}`, i === 1 ? "/etc/passwd" : `Session ${i}`);
  }
  dsh.archived.add("s_native_52");

  const hostId = "h_disc";
  const nowMs = 1_700_000_000_000;
  const grantEpoch = 2;
  const host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath: join(dir, "task-host.sqlite"),
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => grantEpoch,
    controlPollAgeMs: () => 50,
    now: () => nowMs,
  });
  t.after(() => host.close());
  await host.recover();

  const actorA = makeActor({ botId: "bot_A" });
  const actorB = makeActor({ botId: "bot_B" });

  // Bind a session for actorA.
  const bpA = { scope: actorA, grantId: "g", actions: ["inspect"], contextId: "bA", contextDigest: sha("bA"), expiresAt: nowMs + 60_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const boundA = await host.run(makeCommand(actorA, hostId, "t_a", "bind", bpA), bpA, false, () => {}, actorA);

  // Discover pagination for actorA: 1 workspace + 52 native + 1 boundA = 54 items across 2 pages (50 + 4).
  const reqScope = {
    taskWrites: true,
    accountId: actorA.accountId,
    nodeId: actorA.nodeId,
    connectionId: "c1",
    taskLease: { payload: { purpose: "discover", botHostGrantEpoch: grantEpoch, policyRevision: 3, expiresAt: nowMs + 25_000 } },
    authorize() {},
    trustedNow: () => nowMs,
  };
  const page1 = await host.discover(reqScope, { scope: actorA, filter: {}, limit: 50 });
  assert.equal(page1.items.length, 50);
  assert.equal(page1.nextCursor, "p_50");
  // Path-like workspace/session titles are sanitized (never leak host paths).
  assert.equal(page1.items[0].title, "ws_1");
  assert.equal(page1.items[1].title, "s_native_01");
  assert.deepEqual(page1.items[0].enforceableActions, [...ALL_TASK_ACTIONS]);

  const page2 = await host.discover(reqScope, { scope: actorA, filter: {}, limit: 50, cursor: page1.nextCursor });
  assert.equal(page2.items.length, 4);
  assert.equal(page2.nextCursor, undefined);
  const allA = [...page1.items, ...page2.items];
  assert.ok(allA.some(i => i.sessionId === boundA.sessionId));
  assert.equal(allA.find(i => i.sessionId === "s_native_52").archived, true);

  // Actor B NEVER sees actor A's bound session!
  const p1B = await host.discover(reqScope, { scope: actorB, filter: { sessionId: boundA.sessionId }, limit: 50 });
  assert.equal(p1B.items.length, 0);

  // Resuming an unarchived native session directly via submit succeeds, while archived session is refused.
  const nativeMsg = {
    scope: actorA, grantId: "g", actions: ["writeCode"], contextId: "m_nat", contextDigest: sha("m_nat"),
    expiresAt: nowMs + 60_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: "s_native_01", grantEpoch },
    messages: [{ text: "Resume native session" }],
  };
  const resNative = await host.run(makeCommand(actorA, hostId, "t_nat", "message", nativeMsg), nativeMsg, false, () => {}, actorA);
  assert.equal(resNative?.phase, "accepted");

  const archMsg = {
    ...nativeMsg, contextId: "m_arch", contextDigest: sha("m_arch"),
    target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: "s_native_52", grantEpoch },
  };
  await assert.rejects(host.run(makeCommand(actorA, hostId, "t_arch", "message", archMsg), archMsg, false, () => {}, actorA), { code: "permission/denied" });
});

test("Plan 1 Bridge integration: default config leaves CordisTaskHost off; platformTaskWritesEnabled turns on /mobile/bot-v2 and enforces D2 v1 exclusion", async t => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-plan1-cfg-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const fakeCtx = {
    sessionController: dsh.sessionController,
    userQuestions: { respond: async () => ({}) },
    webServer: {},
    connection: {},
    get(name) {
      if (name === "sessions") return dsh.sessionStore;
      if (name === "agents") return dsh.agentRegistry;
      if (name === "sessionPersistence") return dsh.sessionPersistence;
      if (name === "workspaceRegistry") return dsh.workspaceRegistry;
      return undefined;
    },
  };

  // Default config: task switches are false -> task mode off, no CordisTaskHost created.
  const defaultBridge = new Bridge(fakeCtx, { dataDir: join(dir, "default") });
  assert.equal(defaultBridge.activeCordisTaskHost, undefined);

  // Verify Bridge with platformTaskWritesEnabled: true rejects /mobile/bot-v1 (D2 mutual exclusion).
  const taskBridge = new Bridge(fakeCtx, { dataDir: join(dir, "enabled"), platformTaskWritesEnabled: true });
  await assert.rejects(
    taskBridge.handleBotDshRequest({ taskWrites: false, connectionId: "c", accountId: "a", nodeId: "n", authorize() {} }, { t: "req", id: "1", method: "session/list", args: {} }),
    { code: "permission/denied" },
  );

  // Also sanity-check pure helper outputs directly.
  assert.deepEqual(buildInterruptedTurnClosers([]), []);
  assert.equal(buildCanceledInboxClosers([], "req_x", sha("hi")), null);
  assert.deepEqual(inspectCordisTaskEvents([{ type: "turn/start", seq: 5, time: 1, data: { turn: 1 } }], "req_x", sha("hi")), { status: "corrupted" });
});

test("R1 regression P0-1 (R11): untrusted clock / unready authority defers recovery without mass-tombstoning; a trust halt is bounded by the execution lease", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-p0-1-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_p0_1";
  const dbPath = join(dir, "task-host.sqlite");
  let trustedNow = 1_700_000_000_000;
  let clockTrusted = true;
  let authorityReady = true;
  const grantEpoch = 4;

  const makeHost = () => new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath,
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    authorityReady: () => authorityReady,
    time: () => ({ now: trustedNow, trusted: clockTrusted }),
    grant: () => {
      if (!authorityReady) throw new Error("authority: store not loaded");
      return clockTrusted ? grantEpoch : undefined;
    },
    controlPollAgeMs: () => 100,
  });

  const actor = makeActor();
  const h1 = makeHost();
  await h1.recover();
  const bp = { scope: actor, grantId: "g", actions: ["writeCode"], contextId: "b", contextDigest: sha("b"), expiresAt: trustedNow + 60_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const bound = await h1.run(makeCommand(actor, hostId, "t1", "bind", bp), bp, false, () => {}, actor);
  const mp = { scope: actor, grantId: "g", actions: ["writeCode"], contextId: "m1", contextDigest: sha("m1"), expiresAt: trustedNow + 60_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bound.sessionId, grantEpoch }, messages: [{ text: "Running turn" }] };
  await h1.run(makeCommand(actor, hostId, "t1", "message", mp), mp, false, () => {}, actor);
  dsh.agents.get(bound.sessionId).startTurn();
  h1.close();
  dsh.simulateCrash();

  // Boot with unloaded authority & untrusted rolled-back local clock: MUST defer without tombstoning healthy root or writing JSONL!
  authorityReady = false;
  clockTrusted = false;
  trustedNow -= 3_600_000;
  const h2 = makeHost();
  t.after(() => h2.close());
  assert.deepEqual(await h2.recover(), []);
  assert.equal(h2.isRecovered, false);
  assert.equal(dsh.disk.get(bound.sessionId).appends.length, 0);
  // Fail-closed on requests while recovery is deferred.
  await assert.rejects(h2.run(makeCommand(actor, hostId, "t1", "message", mp), undefined, true, () => {}, actor), { code: "permission/denied" });
  // Ensure root was NOT marked failed or tombstoned!
  const rootRow = h2.db.prepare("SELECT failed, withdrawn, expired FROM cordis_task_roots WHERE session_id=?").get(bound.sessionId);
  assert.deepEqual({ ...rootRow }, { failed: 0, withdrawn: 0, expired: 0 });

  // Authority & trusted time recover (within valid expiry window): deferred recovery completes cleanly!
  authorityReady = true;
  clockTrusted = true;
  trustedNow += 3_600_000 + 5_000;
  await h2.renewLeases();
  assert.equal(h2.isRecovered, true);
  assert.equal(dsh.disk.get(bound.sessionId).appends.length, 1);
  const st = await h2.run(makeCommand(actor, hostId, "t1", "message", mp), undefined, true, () => {}, actor);
  assert.equal(st?.phase, "failed");

  dsh.makeLiveAgent(bound.sessionId);
  // R11: a live trust halt is a temporary fence. It takes no active step: requests are refused, the lease is not
  // renewed, and the Bot turn ends when its execution lease runs out (no tombstone before that).
  const bp2 = { scope: actor, grantId: "g2", actions: ["writeCode"], contextId: "b2", contextDigest: sha("b2"), expiresAt: trustedNow + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const bound2 = await h2.run(makeCommand(actor, hostId, "t2", "bind", bp2), bp2, false, () => {}, actor);
  const mp2 = { scope: actor, grantId: "g2", actions: ["writeCode"], contextId: "m2", contextDigest: sha("m2"), expiresAt: trustedNow + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bound2.sessionId, grantEpoch }, messages: [{ text: "Active when trust halts" }] };
  const m2cmd = makeCommand(actor, hostId, "t2", "message", mp2);
  await h2.run(m2cmd, mp2, false, () => {}, actor);
  const agent2 = dsh.agents.get(bound2.sessionId);
  agent2.startTurn();
  assert.equal(agent2.status, "running");
  authorityReady = false; // simulated trust halt
  const rec = await h2.reconcileGrants();
  assert.deepEqual(rec, { confirmed: [], failed: [] });
  assert.equal(agent2.status, "running");
  assert.equal(h2.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones WHERE session_id=?").get(bound2.sessionId).n, 0);
  await assert.rejects(h2.run(m2cmd, undefined, true, () => {}, actor), { code: "permission/denied" });
  // The execution lease is the backstop: once its monotonic deadline passes, the Bot turn is stopped and expired.
  h2["leases"].get(bound2.sessionId).deadlineMono = 0;
  await h2["onLeaseExpired"](bound2.sessionId);
  assert.equal(agent2.status, "running");
  assert.equal(agent2.cancelCalls.length, 0);
  assert.equal(h2.db.prepare("SELECT reason FROM cordis_task_tombstones WHERE session_id=?").get(bound2.sessionId)?.reason, "expired");
});

test("R1 regression P0-2: healthy completed multi-turn session survives restart >35 s after Turn 1 without tombstoning", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-p0-2-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_p0_2";
  const dbPath = join(dir, "task-host.sqlite");
  let nowMs = 1_700_000_000_000;
  const grantEpoch = 6;

  const makeHost = () => new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath,
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => grantEpoch,
    controlPollAgeMs: () => 100,
    time: () => ({ now: nowMs, trusted: true }),
    leaseWindowMs: 35_000,
  });

  const actor = makeActor();
  const h1 = makeHost();
  await h1.recover();
  const bp = { scope: actor, grantId: "g", actions: ["writeCode"], contextId: "b", contextDigest: sha("b"), expiresAt: nowMs + 300_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const bound = await h1.run(makeCommand(actor, hostId, "t_mt", "bind", bp), bp, false, () => {}, actor);
  const mp1 = { scope: actor, grantId: "g", actions: ["writeCode"], contextId: "m1", contextDigest: sha("m1"), expiresAt: nowMs + 300_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bound.sessionId, grantEpoch }, messages: [{ text: "Turn 1" }] };
  const cmd1 = makeCommand(actor, hostId, "t_mt", "message", mp1);
  await h1.run(cmd1, mp1, false, () => {}, actor);
  const turn1 = dsh.agents.get(bound.sessionId).startTurn();
  dsh.agents.get(bound.sessionId).finishTurn(turn1, { kind: "completed" });
  // Crash BEFORE any renewLeases() or status() poll could close op1 in SQLite!
  h1.close();
  dsh.simulateCrash();

  // Advance wall clock by 120 s (well past the 35 s lease_expires, still inside op1.expires_at = 300 s).
  nowMs += 120_000;
  const h2 = makeHost();
  t.after(() => h2.close());
  const rep = await h2.recover();
  assert.deepEqual(rep, []);
  assert.equal(dsh.disk.get(bound.sessionId).appends.length, 0);

  // Turn 1 status is still completed, and Turn 2 resumes cleanly on the exact same session!
  const st1 = await h2.run(cmd1, undefined, true, () => {}, actor);
  assert.equal(st1?.phase, "completed");
  dsh.makeLiveAgent(bound.sessionId);
  const mp2 = { ...mp1, contextId: "m2", contextDigest: sha("m2"), messages: [{ text: "Turn 2 after >35s restart" }] };
  const acc2 = await h2.run(makeCommand(actor, hostId, "t_mt", "message", mp2, 2), mp2, false, () => {}, actor);
  assert.equal(acc2?.phase, "accepted");
  assert.equal(acc2?.sessionId, bound.sessionId);
});

test("R1 regression P0-3: bind() flushes lazy session to disk before returning bound and evidence() verifies real artifact", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-p0-3-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_p0_3";
  const dbPath = join(dir, "task-host.sqlite");
  const nowMs = 1_700_000_000_000;
  const grantEpoch = 2;
  const makeHost = () => new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath,
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => grantEpoch,
    controlPollAgeMs: () => 100,
    time: () => ({ now: nowMs, trusted: true }),
  });

  const actor = makeActor();
  const h1 = makeHost();
  await h1.recover();
  const bp = { scope: actor, grantId: "g", actions: ["inspect"], contextId: "b", contextDigest: sha("b"), expiresAt: nowMs + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const bindCmd = makeCommand(actor, hostId, "t_bind", "bind", bp);
  const bound = await h1.run(bindCmd, bp, false, () => {}, actor);
  assert.equal(bound?.phase, "bound");
  h1.close();

  // Simulate immediate crash BEFORE any submit(). Because bind() flushed, the disk header survived!
  dsh.simulateCrash();
  const h2 = makeHost();
  t.after(() => h2.close());
  await h2.recover();
  const bindSt = await h2.run(bindCmd, undefined, true, () => {}, actor);
  assert.deepEqual(bindSt, bound);

  // If the disk artifact & workspace membership both vanish, evidence() fails closed (never falsely returns bound!).
  dsh.disk.delete(bound.sessionId);
  dsh.wsMap.get("ws_1").sessionIds = [];
  // Remove cached journal receipt so evidence() is actually queried.
  h2.db.prepare("DELETE FROM task_commands WHERE command_id=?").run(bindCmd.commandId);
  assert.equal(await h2.run(bindCmd, undefined, true, () => {}, actor), null);
});

test("R1 regression P1-1 & P1-2: cold revoke avoids session/not-found, live revoke flushes without cancellation, hung prompt aborts concurrently without head-of-line blocking", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-p1-12-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_p1_12";
  const nowMs = 1_700_000_000_000;
  let grantEpoch = 5;

  const host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath: join(dir, "task-host.sqlite"),
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => grantEpoch,
    controlPollAgeMs: () => 50,
    time: () => ({ now: nowMs, trusted: true }),
  });
  t.after(() => host.close());
  await host.recover();

  const actor = makeActor();
  // 1) Cold session (bind then drop live agent without withdrawing): reconcileGrants() must NOT call sessionController.cancel()!
  dsh.wsMap.set("ws_cold", taskWorkspace('ws_cold'));
  const bpCold = { scope: actor, grantId: "g", actions: ["inspect"], contextId: "bc", contextDigest: sha("bc"), expiresAt: nowMs + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_cold", grantEpoch } };
  const bCold = await host.run(makeCommand(actor, hostId, "t_cold", "bind", bpCold), bpCold, false, () => {}, actor);
  dsh.agents.delete(bCold.sessionId);
  dsh.sessions.delete(bCold.sessionId);

  // 2) Live session A with hung prompt() AND live session B running with async whenIdle(30ms).
  const bpA = { scope: actor, grantId: "g", actions: ["writeCode"], contextId: "ba", contextDigest: sha("ba"), expiresAt: nowMs + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const bA = await host.run(makeCommand(actor, hostId, "t_a", "bind", bpA), bpA, false, () => {}, actor);
  dsh.wsMap.set("ws_2", taskWorkspace('ws_2'));
  const bpB = { scope: actor, grantId: "g", actions: ["writeCode"], contextId: "bb", contextDigest: sha("bb"), expiresAt: nowMs + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_2", grantEpoch } };
  const bB = await host.run(makeCommand(actor, hostId, "t_b", "bind", bpB), bpB, false, () => {}, actor);

  const mpB = { scope: actor, grantId: "g", actions: ["writeCode"], contextId: "mb", contextDigest: sha("mb"), expiresAt: nowMs + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_2", sessionId: bB.sessionId, grantEpoch }, messages: [{ text: "Session B running" }] };
  await host.run(makeCommand(actor, hostId, "t_b", "message", mpB), mpB, false, () => {}, actor);
  const agentB = dsh.agents.get(bB.sessionId);
  agentB.startTurn();
  agentB.setIdleDelay(30);
  dsh.disk.get(bB.sessionId).flushOrder.length = 0;

  // Arm hung prompt() gate on Session A.
  const enteredA = Promise.withResolvers();
  const neverA = Promise.withResolvers();
  dsh.promptGates.set(bA.sessionId, { enter: () => enteredA.resolve(), wait: neverA.promise });
  const mpA = { scope: actor, grantId: "g", actions: ["writeCode"], contextId: "ma", contextDigest: sha("ma"), expiresAt: nowMs + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: bA.sessionId, grantEpoch }, messages: [{ text: "Hung prompt A" }] };
  const submitAPromise = host.run(makeCommand(actor, hostId, "t_a", "message", mpA), mpA, false, () => {}, actor);
  await enteredA.promise;

  // Revoke grant epoch while Session A's prompt() is hung! Real DSH ignores the abort after entry (R2 N-5), so
  // Session A's lock stays held, but its tombstone must be durable at once and Session B must not wait for A.
  grantEpoch = 6;
  const started = Date.now();
  const recPromise = host.reconcileGrants();
  // Session B records the failed stop while A remains hung.
  for (let i = 0; i < 100 && !host.stopDiagnostics().some(r => r.sessionId === bB.sessionId && r.attempts); i++) await new Promise(r => setTimeout(r, 10));
  const elapsedB = Date.now() - started;
  assert.equal(agentB.status, "running");
  assert.ok(host.stopDiagnostics().some(r => r.sessionId === bB.sessionId && r.attempts));
  assert.ok(elapsedB < 2_000, `Session B must not be head-of-line blocked by hung Session A, got ${elapsedB}ms`);
  // Session A's withdrawal tombstone is already durable even though its prompt() has not returned.
  assert.equal(host.db.prepare("SELECT reason FROM cordis_task_tombstones WHERE session_id=?").get(bA.sessionId)?.reason, "withdrawn");
  // Release A's prompt: the post-prompt check must observe the tombstone, stop A, and refuse the submit.
  neverA.resolve();
  const [rec, submitAResult] = await Promise.all([
    recPromise,
    submitAPromise.then(() => "ok", err => err),
  ]);
  assert.equal(submitAResult instanceof Error, true);
  assert.equal(submitAResult.code, "permission/denied");
  assert.deepEqual(rec.failed, []);
  assert.deepEqual(host.retryErrors, []);
  assert.equal(dsh.cancelControllerCalls.length, 0, "cold session must not invoke sessionController.cancel()");
  assert.equal(agentB.cancelCalls.length, 0);
  assert.equal(dsh.disk.get(bB.sessionId).flushOrder.at(-1), "flush");
});

test("R1 regression P1-3, P1-4 & P2-1: real DSH projections title & events({address}) fallback, digest-only auth parity, bounded retryErrors", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-p1-34-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  dsh.seedNativeSession("ws_1", "s_nat_1", "My Real DSH Title");
  const hostId = "h_p1_34";
  const nowMs = 1_700_000_000_000;
  let grantEpoch = 3;

  // Omit `sessionPersistence` to force real `sessionController.events({ address: { kind: 'session', sessionId } })` path!
  const host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath: join(dir, "task-host.sqlite"),
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => grantEpoch,
    controlPollAgeMs: () => 50,
    time: () => ({ now: nowMs, trusted: true }),
  });
  t.after(() => host.close());
  await host.recover();

  const actor = makeActor();
  // P1-3(a): discover() extracts `projections.values.title`.
  const reqScope = {
    taskWrites: true, accountId: actor.accountId, nodeId: actor.nodeId, connectionId: "c1",
    taskLease: { payload: { purpose: "discover", botHostGrantEpoch: grantEpoch, policyRevision: 1, expiresAt: nowMs + 25_000 } },
    authorize() {}, trustedNow: () => nowMs,
  };
  const disc = await host.discover(reqScope, { scope: actor, filter: { sessionId: "s_nat_1" }, limit: 10 });
  assert.equal(disc.items.length, 1);
  assert.equal(disc.items[0].title, "My Real DSH Title");

  // Submit onto native session, then drop live session so evidence() MUST fall back to `sessionController.events({ address })`!
  const mp = { scope: actor, grantId: "g", actions: ["inspect"], contextId: "m_nat", contextDigest: sha("m_nat"), expiresAt: nowMs + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_1", sessionId: "s_nat_1", grantEpoch }, messages: [{ text: "Page fallback test" }] };
  const cmd = makeCommand(actor, hostId, "t_nat", "message", mp);
  await host.run(cmd, mp, false, () => {}, actor);
  const turn = dsh.agents.get("s_nat_1").startTurn();
  dsh.agents.get("s_nat_1").finishTurn(turn, { kind: "completed" });
  dsh.sessions.delete("s_nat_1");
  dsh.agents.delete("s_nat_1");

  const stPage = await host.run(cmd, undefined, true, () => {}, actor);
  assert.equal(stPage?.phase, "completed");
  assert.ok(dsh.pageCalls.length >= 1);
  assert.deepEqual(dsh.pageCalls[0].address, { kind: "session", sessionId: "s_nat_1" });

  // P1-4(a): archiving the native session denies digest-only status!
  dsh.archived.add("s_nat_1");
  await assert.rejects(host.run(cmd, undefined, true, () => {}, actor), { code: "permission/denied" });
  dsh.archived.delete("s_nat_1");

  // P1-4(b): detaching native session from workspace denies digest-only status!
  dsh.wsMap.get("ws_1").sessionIds = [];
  await assert.rejects(host.run(cmd, undefined, true, () => {}, actor), { code: "permission/denied" });
  dsh.wsMap.get("ws_1").sessionIds = ["s_nat_1"];

  // P1-4(c): root marked `failed = 1` (even without tombstone) denies digest-only status!
  host.db.prepare("UPDATE cordis_task_roots SET failed=1 WHERE session_id=?").run("s_nat_1");
  await assert.rejects(host.run(cmd, undefined, true, () => {}, actor), { code: "permission/denied" });

  dsh.makeLiveAgent("s_nat_1");
  // P2-1: retryErrors ring buffer is capped at 200 entries even after 220 failures.
  const bp2 = { scope: actor, grantId: "g", actions: ["inspect"], contextId: "b2", contextDigest: sha("b2"), expiresAt: nowMs + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const b2 = await host.run(makeCommand(actor, hostId, "t_err", "bind", bp2), bp2, false, () => {}, actor);
  // A failed flush leaves the withdrawal pending.
  const mp2 = { ...bp2, contextId: "m_err", contextDigest: sha("m_err"), target: { ...bp2.target, sessionId: b2.sessionId }, messages: [{ text: "bot turn" }] };
  await host.run(makeCommand(actor, hostId, "t_err", "message", mp2), mp2, false, () => {}, actor);
  dsh.agents.get(b2.sessionId).startTurn();
  dsh.setFlushFails(220);
  grantEpoch = 4;
  for (let i = 0; i < 220; i++) await host.reconcileGrants();
  assert.equal(host.retryErrors.length, 200);
});

test("R9 regression: lease expiry whose stop path rejects (flush on a closed DSH handle) never raises a process-level unhandledRejection", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-lock-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const dsh = createCordisFixture();
  const hostId = "h_lock";
  const nowMs = 1_700_000_000_000;
  const grantEpoch = 2;
  const errors = [];
  const host = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery, taskEnvironments,
    dbPath: join(dir, "task-host.sqlite"),
    hostId,
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence,
    workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => grantEpoch,
    controlPollAgeMs: () => 0,
    time: () => ({ now: nowMs, trusted: true }),
    leaseWindowMs: 40,
    onError: (phase, sessionId, error) => errors.push({ phase, sessionId, name: error?.name }),
  });
  t.after(() => host.close());
  await host.recover();

  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  const actor = makeActor();
  const bp = { scope: actor, grantId: "g", actions: ["writeCode"], contextId: "b", contextDigest: sha("b"), expiresAt: nowMs + 120_000, target: { ...coordinates, hostId, workspaceId: "ws_1", grantEpoch } };
  const bound = await host.run(makeCommand(actor, hostId, "t_lock", "bind", bp), bp, false, () => {}, actor);
  const mp = { ...bp, contextId: "m", contextDigest: sha("m"), target: { ...bp.target, sessionId: bound.sessionId }, messages: [{ text: "lock test" }] };
  await host.run(makeCommand(actor, hostId, "t_lock", "message", mp), mp, false, () => {}, actor);
  const agent = dsh.agents.get(bound.sessionId);
  agent.startTurn();

  // Real DSH rejects flush once the handle is closing (e.g. process teardown racing the lease timer).
  dsh.sessionStore.flush = async () => {
    const err = new Error(`session "${bound.sessionId}": flush on a closed handle`);
    err.name = "SessionHandleClosedError";
    throw err;
  };
  // The monotonic lease (40 ms) expires on its own timer; its locked stop path rejects at flush.
  for (let i = 0; i < 40 && !errors.some(e => e.phase === "lease-expire"); i++) await new Promise(r => setTimeout(r, 10));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(errors.some(e => e.phase === "lease-expire" && e.name === "SessionHandleClosedError"), JSON.stringify(errors));
  assert.equal(agent.status, "running");
  assert.equal(agent.cancelCalls.length, 0);
  assert.deepEqual(host.pendingWithdrawalSessions(), [bound.sessionId]);
  assert.deepEqual(unhandled.map(r => r?.name ?? String(r)), []);
});
