import { coordinates, taskEnvironments } from "./fixtures/task-environment.mjs";
// R9 / R2 re-review regressions for CordisTaskHost (N-1, N-2, N-3, N-4, N-7, N-8, N-9).
// Uses the same DSH 0.2.2-rc.4-faithful in-memory fixture as task-cordis-host.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { CordisTaskHost } from "../lib/task-cordis-host.js";

const sha = text => createHash("sha256").update(text, "utf8").digest("hex");

/** Minimal DSH 0.2.2-rc.4-faithful fixture: lazy create, live agents, real backward `page()` semantics. */
function createDsh() {
  const ws = { id: "ws_1", path: "/srv/repo", title: "Repo", sessionIds: [] };
  const workspaces = new Map([[ws.id, ws]]);
  const archived = new Set();
  const disk = new Map();
  const agents = new Map();
  const sessions = new Map();
  const pageCalls = [];
  const forked = new Map();
  let nextTurn = 1;
  let clock = 1_700_000_000_000;
  let flushFails = 0;

  const entryFor = (sid, materialized = false) => {
    let e = disk.get(sid);
    if (!e) { e = { events: [], materialized, appends: [] }; disk.set(sid, e); }
    if (materialized) e.materialized = true;
    return e;
  };
  const push = (e, type, data) => e.events.push({ type, seq: e.events.length, time: clock++, data });

  function makeAgent(sid) {
    const e = entryFor(sid);
    const inbox = { nextTurn: [], nextStep: [] };
    let status = "idle";
    const cancelCalls = [];
    const session = { id: sid, get seq() { return e.events.length; }, inheritedEventCount: 0, snapshotEvents: (o = 0) => structuredClone(e.events.slice(o)) };
    const agent = {
      id: sid, session, cancelCalls,
      get status() { return status; },
      whenIdle: () => Promise.resolve(),
      inbox: {
        get nextTurn() { return inbox.nextTurn; },
        get nextStep() { return inbox.nextStep; },
        remove(id) {
          const idx = inbox.nextTurn.findIndex(m => m.id === id);
          if (idx < 0) return false;
          inbox.nextTurn.splice(idx, 1);
          push(e, "agent/inbox/spliced", { target: "next-turn", start: idx, removedCount: 1, inserted: [], outcome: "canceled" });
          return true;
        },
      },
      cancel(cause, options) {
        cancelCalls.push({ cause, options });
        if (!options?.keepInbox && inbox.nextTurn.length) {
          const n = inbox.nextTurn.length;
          inbox.nextTurn.length = 0;
          push(e, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: n, inserted: [], outcome: "canceled" });
        }
        if (status === "running") {
          status = "idle";
          const turn = [...e.events].reverse().find(x => x.type === "turn/start")?.data.turn;
          push(e, "turn/end", { turn, reason: { kind: "aborted", reason: cause } });
        }
      },
      enqueue(rpcId, text, kind = "user") {
        const msg = { id: `msg_${e.events.length}`, role: "user", source: { kind, rpcId }, content: [{ type: "text", text }] };
        const idx = inbox.nextTurn.length;
        inbox.nextTurn.push(msg);
        push(e, "agent/inbox/spliced", { target: "next-turn", start: idx, inserted: [msg] });
        return msg;
      },
      startTurn() {
        const msg = inbox.nextTurn.shift();
        // Reattached agents continue the persisted turn counter, including seeded long histories.
        const lastTurn = e.events.findLast(event => event.type === "turn/start")?.data.turn ?? 0;
        nextTurn = Math.max(nextTurn, lastTurn + 1);
        const turn = nextTurn++;
        status = "running";
        push(e, "turn/start", { turn });
        push(e, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
        push(e, "step/start", { turn, step: 1 });
        push(e, "user/message", msg);
        return turn;
      },
      finishTurn(turn) {
        push(e, "step/end", { turn, step: 1 });
        push(e, "turn/end", { turn, reason: { kind: "completed" } });
        status = "idle";
      },
    };
    sessions.set(sid, session);
    agents.set(sid, agent);
    return agent;
  }

  const sessionController = {
    async create({ workspaceId, sessionId }) {
      const ws = workspaces.get(workspaceId);
      assert.ok(ws);
      if (!ws.sessionIds.includes(sessionId)) ws.sessionIds.push(sessionId);
      if (!agents.has(sessionId)) makeAgent(sessionId);
      return { sessionId };
    },
    async prompt(req, signal) {
      signal?.throwIfAborted();
      const agent = agents.get(req.sessionId) ?? makeAgent(req.sessionId);
      const seen = agent.session.snapshotEvents(0).some(ev =>
        (ev.type === "agent/inbox/spliced" && ev.data.inserted.some(m => m.source?.rpcId === req.requestId))
        || (ev.type === "user/message" && ev.data.source?.rpcId === req.requestId));
      if (!seen) agent.enqueue(req.requestId, req.content.map(c => c.text).join(""));
      return { accepted: true };
    },
    async cancel({ sessionId }) {
      const err = new Error(`Session not found: ${sessionId}`);
      err.code = "session/not-found";
      throw err;
    },
    async list() { return { items: ws.sessionIds.map(sessionId => ({ sessionId, ...(forked.has(sessionId) ? { parentSessionId: forked.get(sessionId) } : {}), projections: { values: { title: sessionId } } })) }; },
    // Real DSH 0.2.2-rc.4 `paginate()` semantics (history.ts): backwards and message-aligned; numeric `cursor`.
    async page(req) {
      pageCalls.push(structuredClone(req));
      const e = disk.get(req.address.sessionId);
      if (!e || !e.materialized) { const err = new Error("session/not-found"); err.code = "session/not-found"; throw err; }
      const cursor = req.throughSeq ?? e.events.length - 1;
      const end = Math.min(cursor + 1, req.beforeSeq ?? cursor + 1);
      let count = 0, cut = 0;
      for (let i = end - 1; i >= 0; i--) {
        if (e.events[i].type !== "user/message" && e.events[i].type !== "assistant/message") continue;
        if (++count >= (req.maxMessages ?? 50)) { cut = i; break; }
      }
      return { cursor, records: e.events.slice(cut, end).map(event => ({ type: "event", event: structuredClone(event) })), hasMore: cut > 0 };
    },
  };
  const sessionStore = {
    get: id => sessions.get(id),
    async flush(session) {
      if (flushFails > 0) { flushFails--; const err = new Error("flush on a closed handle"); err.name = "SessionHandleClosedError"; throw err; }
      entryFor(session.id, true);
      return true;
    },
  };
  return {
    ws, workspaces, archived, disk, agents, sessions, pageCalls, forked, makeAgent, entryFor, push,
    sessionController, sessionStore,
    agentRegistry: { get: id => agents.get(id) },
    workspaceRegistry: { list: () => [...workspaces.values()], get: id => workspaces.get(id), get archivedSessionIds() { return [...archived]; } },
    setFlushFails(n) { flushFails = n; },
    crash() { agents.clear(); sessions.clear(); for (const [k, v] of [...disk]) if (!v.materialized) disk.delete(k); },
  };
}

const actor = (o = {}) => ({ platformId: "p", accountId: "acc_1", nodeId: "bn_1", botId: "bot", spaceId: "sp", threadId: "main",
  deviceId: "dev", deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, ...o });
const cmd = (a, hostId, taskId, kind, payload, revision = 1) => ({ platformId: a.platformId, accountId: a.accountId, nodeId: a.nodeId,
  botId: a.botId, spaceId: a.spaceId, hostId, taskId, kind, commandId: taskHash([taskId, kind, payload.contextId]), revision, payloadDigest: taskHash(payload) });

function world(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cordis-r2-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dsh = createDsh();
  const s = { count:0, workspaces: dsh.workspaces, now: 1_700_000_000_000, mono: 1_000, ready: true, trusted: true, grant: { state: "granted", epoch: 5 }, errors: [], pollAge: 0 };
  const make = (extra = {}) => new CordisTaskHost({
    taskEnvironments,
    dbPath: join(dir, "host.sqlite"), hostId: "h_r2",
    sessionController: dsh.sessionController,
    sessions: () => dsh.sessionStore,
    agents: () => dsh.agentRegistry,
    workspaceRegistry: () => dsh.workspaceRegistry,
    authorityReady: () => s.ready,
    time: () => ({ now: s.now, trusted: s.trusted }),
    grant: () => (s.grant.state === "granted" ? s.grant.epoch : undefined),
    grantState: () => s.grant,
    controlPollAgeMs: () => s.pollAge,
    monoNow: () => s.mono,
    onError: (phase, sessionId, error) => s.errors.push({ phase, sessionId, name: error?.name }),
    ...overrides, ...extra,
  });
  return { dsh, s, make };
}

async function bindAndSubmit(host, a, s, taskId, text, { expires = 120_000 } = {}) {
  const workspaceId = `ws_${++s.count}`;
  if (s.count > 1) s.workspaces.set(workspaceId, { id: workspaceId, path: `/srv/${workspaceId}`, title: workspaceId, sessionIds: [] });
  const bp = { scope: a, grantId: "g", actions: ["writeCode"], contextId: `b_${taskId}`, contextDigest: sha(`b_${taskId}`),
    expiresAt: s.now + expires, target: { ...coordinates, hostId: "h_r2", workspaceId, grantEpoch: 5 } };
  const bound = await host.run(cmd(a, "h_r2", taskId, "bind", bp), bp, false, () => {}, a);
  const mp = { ...bp, contextId: `m_${taskId}`, contextDigest: sha(`m_${taskId}`), target: { ...bp.target, sessionId: bound.sessionId }, messages: [{ text }] };
  const mcmd = cmd(a, "h_r2", taskId, "message", mp);
  const accepted = await host.run(mcmd, mp, false, () => {}, a);
  return { bound, mp, mcmd, accepted };
}

test("R11 fence: a temporary authority fence takes no active step; work is refused and Turn N+1 works after it clears within the lease", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const { bound, mp, mcmd } = await bindAndSubmit(host, a, s, "t_fence", "turn 1");
  const agent = dsh.agents.get(bound.sessionId);
  const turn1 = agent.startTurn();

  // Pending restriction / halted trust: grant is temporarily unavailable.
  s.grant = { state: "unavailable" };
  for (let i = 0; i < 3; i++) assert.deepEqual(await host.reconcileGrants(), { confirmed: [], failed: [] });
  const ren = await host.renewLeases();
  assert.deepEqual(ren.skipped, [{ sessionId: bound.sessionId, reason: "authority-unavailable" }]);
  assert.deepEqual(ren.renewed, [], "the lease is not renewed during the fence");
  assert.equal(agent.status, "running", "no active stop: the execution lease bounds the Bot turn");
  assert.equal(agent.cancelCalls.length, 0);
  assert.equal(host.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones").get().n, 0, "no tombstone on a temporary fence");
  assert.deepEqual({ ...host.db.prepare("SELECT withdrawn, expired, failed FROM cordis_task_roots WHERE session_id=?").get(bound.sessionId) },
    { withdrawn: 0, expired: 0, failed: 0 });
  // While fenced, status and new submits fail closed.
  await assert.rejects(host.run(mcmd, undefined, true, () => {}, a), { code: "permission/denied" });
  const mpF = { ...mp, contextId: "m_fence_f", contextDigest: sha("m_fence_f"), messages: [{ text: "during fence" }] };
  await assert.rejects(host.run(cmd(a, "h_r2", "t_fence", "message", mpF, 2), mpF, false, () => {}, a), { code: "permission/denied" });

  // Fence clears with the SAME grant epoch before the lease ends: renewal resumes, the turn finishes, Turn N+1 works.
  s.grant = { state: "granted", epoch: 5 };
  const ren2 = await host.renewLeases();
  assert.equal(ren2.renewed.length, 1);
  agent.finishTurn(turn1);
  const st = await host.run(mcmd, undefined, true, () => {}, a);
  assert.equal(st?.phase, "completed");
  assert.equal(st?.turnId, String(turn1));
  const mp2 = { ...mp, contextId: "m_fence_2", contextDigest: sha("m_fence_2"), messages: [{ text: "turn 2 after fence" }] };
  const acc2 = await host.run(cmd(a, "h_r2", "t_fence", "message", mp2, 2), mp2, false, () => {}, a);
  assert.equal(acc2?.phase, "accepted");
  assert.equal(acc2?.sessionId, bound.sessionId);
});

test("R11 fence: a fence that outlasts the execution lease expires the Bot turn exactly once and leaves idle roots alone", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const { bound, mcmd } = await bindAndSubmit(host, a, s, "t_fence_long", "bot turn");
  const agent = dsh.agents.get(bound.sessionId);
  agent.startTurn();
  s.grant = { state: "unavailable" };
  await host.reconcileGrants();
  assert.equal(agent.cancelCalls.length, 0);
  s.mono += 60_000; // lease deadline passed on the monotonic clock
  await host["onLeaseExpired"](bound.sessionId); // the armed timer's callback, invoked directly
  for (let i = 0; i < 3; i++) await host.reconcileGrants();
  await host.renewLeases();
  assert.equal(agent.status, "running");
  assert.equal(agent.cancelCalls.length, 0, "expiry freezes the root without cancelling the active phase");
  assert.equal(host.db.prepare("SELECT reason FROM cordis_task_tombstones WHERE session_id=?").get(bound.sessionId)?.reason, "expired");
  assert.equal(host.activeLeaseCount, 0);
  // The expired root stays closed even after the grant comes back.
  s.grant = { state: "granted", epoch: 5 };
  const mp2 = { scope: a, grantId: "g", actions: ["writeCode"], contextId: "m_long_2", contextDigest: sha("m_long_2"), expiresAt: s.now + 120_000,
    target: { ...coordinates, hostId: "h_r2", workspaceId: "ws_1", grantEpoch: 5, sessionId: bound.sessionId }, messages: [{ text: "after expiry" }] };
  await assert.rejects(host.run(cmd(a, "h_r2", "t_fence_long", "message", mp2, 2), mp2, false, () => {}, a), { code: "permission/denied" });
  void mcmd;
});
test("R2 N-1: a definite revocation (committed policy without the grant) still tombstones permanently", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const { bound, mcmd } = await bindAndSubmit(host, a, s, "t_revoke", "turn 1");
  dsh.agents.get(bound.sessionId).startTurn();
  s.grant = { state: "revoked" };
  const rec = await host.reconcileGrants();
  assert.deepEqual(rec.confirmed, []);
  assert.equal(host.stopUndeliveredRecords()[0].sessionId, bound.sessionId);
  assert.equal(host.db.prepare("SELECT reason FROM cordis_task_tombstones WHERE session_id=?").get(bound.sessionId)?.reason, "withdrawn");
  s.grant = { state: "granted", epoch: 5 };
  await assert.rejects(host.run(mcmd, undefined, true, () => {}, a), { code: "permission/denied" });
});

test("R2 N-1: restart while authority is fenced defers recovery without tombstoning; recovery completes after the fence clears", async t => {
  const { dsh, s, make } = world(t);
  const h1 = make();
  await h1.recover();
  const a = actor();
  const { bound } = await bindAndSubmit(h1, a, s, "t_boot", "turn 1");
  dsh.agents.get(bound.sessionId).startTurn();
  h1.close();
  dsh.crash();

  s.grant = { state: "unavailable" };
  const h2 = make();
  t.after(() => h2.close());
  const report = await h2.recover();
  assert.equal(h2.isRecovered, false);
  assert.deepEqual(report.map(r => r.reason), ["authority-unready"]);
  assert.equal(h2.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones").get().n, 0);
  s.grant = { state: "granted", epoch: 5 };
  await h2.renewLeases();
  assert.equal(h2.isRecovered, true);
});

test("R2 N-2: a restart after op.expires_at still closes a completed turn read-only, so a fresh Turn N+1 is accepted", async t => {
  const { dsh, s, make } = world(t);
  const h1 = make();
  await h1.recover();
  const a = actor();
  const { bound, mp } = await bindAndSubmit(h1, a, s, "t_n2", "turn 1", { expires: 60_000 });
  const agent = dsh.agents.get(bound.sessionId);
  agent.finishTurn(agent.startTurn());
  h1.close();
  dsh.crash();

  s.now += 120_000; // past the first op's authorization expiry
  const h2 = make();
  t.after(() => h2.close());
  assert.deepEqual(await h2.recover(), []);
  assert.equal(h2.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones").get().n, 0);
  assert.equal(dsh.disk.get(bound.sessionId).appends.length, 0, "zero log writes (V-8)");
  dsh.makeAgent(bound.sessionId);
  const mp2 = { ...mp, expiresAt: s.now + 120_000, contextId: "m_n2_b", contextDigest: sha("m_n2_b"), messages: [{ text: "fresh turn 2" }] };
  const acc2 = await h2.run(cmd(a, "h_r2", "t_n2", "message", mp2, 2), mp2, false, () => {}, a);
  assert.equal(acc2?.phase, "accepted");
});

test("R2 N-3: a lease re-armed by renewLeases while onLeaseExpired waits for the lock does not terminate the session", async t => {
  const { dsh, s, make } = world(t, { leaseWindowMs: 40 });
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const { bound } = await bindAndSubmit(host, a, s, "t_n3", "long turn");
  const agent = dsh.agents.get(bound.sessionId);
  agent.startTurn();
  // Hold the session lock (as a renew would) across the timer firing, and re-arm the lease while held.
  let release;
  const gate = new Promise(r => { release = r; });
  const held = host["withSessionLock"](bound.sessionId, () => gate);
  s.mono += 1_000; // the old entry's monotonic deadline has passed when the timer fires
  await new Promise(r => setTimeout(r, 80));
  host["armLease"](bound.sessionId, 30_000, s.now + 120_000, a.accountId, a.nodeId, 5);
  release();
  await held;
  await new Promise(r => setTimeout(r, 20));
  assert.equal(agent.status, "running", "re-armed lease must keep the turn alive");
  assert.equal(host.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones").get().n, 0);
  assert.equal(host.activeLeaseCount, 1);
});

test("R2 N-4: page() fallback walks real DSH backward pages (>1000 messages) and returns the full contiguous log", async t => {
  const { dsh, s, make } = world(t, { sessions: () => undefined });
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  // Seed a native session with 2,300 earlier completed turns (2,300 user messages), then our op.
  const sid = "s_long_native";
  dsh.ws.sessionIds.push(sid);
  const e = dsh.entryFor(sid, true);
  for (let i = 0; i < 2_300; i++) {
    const msg = { id: `old_${i}`, role: "user", source: { kind: "user", rpcId: `old_${i}` }, content: [{ type: "text", text: `old ${i}` }] };
    dsh.push(e, "agent/inbox/spliced", { target: "next-turn", start: 0, inserted: [msg] });
    dsh.push(e, "turn/start", { turn: 10_000 + i });
    dsh.push(e, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
    dsh.push(e, "step/start", { turn: 10_000 + i, step: 1 });
    dsh.push(e, "user/message", msg);
    dsh.push(e, "step/end", { turn: 10_000 + i, step: 1 });
    dsh.push(e, "turn/end", { turn: 10_000 + i, reason: { kind: "completed" } });
  }
  const mp = { scope: a, grantId: "g", actions: ["inspect"], contextId: "m_long", contextDigest: sha("m_long"), expiresAt: s.now + 120_000,
    target: { ...coordinates, hostId: "h_r2", workspaceId: "ws_1", sessionId: sid, grantEpoch: 5 }, messages: [{ text: "after long history" }] };
  const mcmd = cmd(a, "h_r2", "t_long", "message", mp);
  // A live agent accepts the prompt; afterwards the host only has the cold page() path.
  const agent = dsh.makeAgent(sid);
  await dsh.sessionController.prompt({ sessionId: sid, requestId: "seed", mode: "queue", content: [{ type: "text", text: "x" }] });
  agent.inbox.remove(agent.inbox.nextTurn[0].id);
  const accepted = await host.run(mcmd, mp, false, () => {}, a);
  assert.equal(accepted?.phase, "accepted");
  const turn = agent.startTurn();
  agent.finishTurn(turn);
  dsh.agents.clear();
  dsh.sessions.clear();

  dsh.pageCalls.length = 0;
  const st = await host.run(mcmd, undefined, true, () => {}, a);
  assert.equal(st?.phase, "completed", JSON.stringify(st));
  assert.equal(st?.turnId, String(turn));
  assert.ok(dsh.pageCalls.length >= 3, `expected backward paging, got ${dsh.pageCalls.length} page call(s)`);
  assert.equal(dsh.pageCalls[0].throughSeq, undefined);
  assert.ok(dsh.pageCalls.slice(1).every(c => Number.isSafeInteger(c.throughSeq) && Number.isSafeInteger(c.beforeSeq)));
  assert.ok(dsh.pageCalls.every(c => !("cursor" in c)), "real DSH has no string pagination cursor");
});

test("R2 N-7: a SQLite failure while marking one target does not skip the remaining targets", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const one = await bindAndSubmit(host, a, s, "t_n7a", "a");
  const two = await bindAndSubmit(host, a, s, "t_n7b", "b");
  dsh.agents.get(one.bound.sessionId).startTurn();
  dsh.agents.get(two.bound.sessionId).startTurn();
  const orig = host["markTerminatedImmediate"].bind(host);
  let thrown = false;
  host["markTerminatedImmediate"] = (sid, ...rest) => {
    if (!thrown) { thrown = true; throw new Error("SQLITE_BUSY: database is locked"); }
    return orig(sid, ...rest);
  };
  s.grant = { state: "revoked" };
  await host.reconcileGrants();
  assert.equal(thrown, true);
  // A failed mark is retried without cancelling either live phase.
  assert.equal(dsh.agents.get(one.bound.sessionId).status, "running");
  assert.equal(dsh.agents.get(two.bound.sessionId).status, "running");
  host["markTerminatedImmediate"] = orig;
  await host.reconcileGrants();
  assert.equal(host.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones").get().n, 2);
  assert.deepEqual(host.pendingWithdrawalSessions(), []);
});

test("R2 N-8: withdrawal removes only Bot-tracked inbox items and keeps the owner's own queued prompt", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const { bound } = await bindAndSubmit(host, a, s, "t_n8", "bot prompt");
  const agent = dsh.agents.get(bound.sessionId);
  agent.enqueue("owner_ui_rpc", "owner's own queued prompt");
  s.grant = { state: "revoked" };
  await host.reconcileGrants();
  assert.deepEqual(agent.inbox.nextTurn.map(m => m.source.rpcId), ["owner_ui_rpc"]);
  // N5-3 (R11): the Bot item was only queued, so removing it is enough. No active phase is cancelled.
  assert.equal(agent.cancelCalls.length, 0);
});

test("R2 N-9: a root skipped for missing persistence is reported and retried until recovery can process it", async t => {
  const { dsh, s, make } = world(t);
  const h1 = make();
  await h1.recover();
  const a = actor();
  const { bound } = await bindAndSubmit(h1, a, s, "t_n9", "turn");
  dsh.agents.get(bound.sessionId).startTurn();
  h1.close();
  dsh.crash();
  let persistence;
  const h2 = make({ sessionPersistence: () => persistence });
  t.after(() => h2.close());
  const report = await h2.recover();
  assert.deepEqual(report.map(r => r.reason), ["no-persistence"]);
  assert.deepEqual(h2.unrecoveredRootSessions(), [bound.sessionId]);
  assert.ok(s.errors.some(e => e.phase === "recover-skipped" && e.sessionId === bound.sessionId));
  // Persistence appears (e.g. a later-mounted DSH service): once the backoff elapses the renew tick retries and closes the root.
  s.mono += 5_000;
  const e = dsh.disk.get(bound.sessionId);
  persistence = {
    async open(_sid, access) {
      return {
        id: _sid, access, inheritedEventCount: 0,
        async read() { return { events: structuredClone(e.events) }; },
        async append(events) { assert.equal(access, "write"); for (const ev of events) e.events.push(structuredClone(ev)); e.appends.push(events); },
        async flush() {}, async close() {},
      };
    },
  };
  await h2.renewLeases();
  assert.deepEqual(h2.unrecoveredRootSessions(), []);
  assert.equal(e.appends.length, 1, "native interrupted closer appended once on retry");
  assert.equal(e.events.at(-1).data.reason.kind, "interrupted");
});

test("R3 N3-1 (R11): a temporary fence never cancels the owner's own turn or a running Bot turn before the lease ends", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();

  // Session A: a Bot task that completed Turn 1 (idle bound root). The owner then starts their own turn from the desktop.
  const A = await bindAndSubmit(host, a, s, "t_owner", "bot turn 1");
  const agentA = dsh.agents.get(A.bound.sessionId);
  agentA.finishTurn(agentA.startTurn());
  await host.run(A.mcmd, undefined, true, () => {}, a); // close the op via evidence
  agentA.enqueue("owner_desktop_rpc", "owner's own desktop prompt");
  agentA.startTurn();

  // Session B: a Bot turn currently running.
  const B = await bindAndSubmit(host, a, s, "t_bot", "bot running turn");
  const agentB = dsh.agents.get(B.bound.sessionId);
  agentB.startTurn();

  s.grant = { state: "unavailable" }; // pending restriction fence
  for (let i = 0; i < 5; i++) await host.reconcileGrants(); // five 1 s retry ticks
  await host.renewLeases();

  assert.equal(agentA.status, "running", "owner-started turn on an idle bound root must survive the fence");
  assert.equal(agentA.cancelCalls.length, 0);
  assert.equal(agentB.status, "running", "the Bot turn is bounded by its lease, not stopped by the fence");
  assert.equal(agentB.cancelCalls.length, 0);
  assert.equal(host.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones").get().n, 0);
});
test("R3 N3-2: an unrecoverable root is logged once and retried with exponential backoff", async t => {
  const { dsh, s, make } = world(t);
  const h1 = make();
  await h1.recover();
  const a = actor();
  const { bound } = await bindAndSubmit(h1, a, s, "t_n32", "turn");
  dsh.agents.get(bound.sessionId).startTurn();
  h1.close();
  dsh.crash();

  let opens = 0;
  let writeOpens = 0; // one write-open per recovery pass (the read-only N-2 pre-check opens for read first)
  const owned = {
    async open(_sid, access) {
      opens++;
      if (access === "write") writeOpens++;
      const err = new Error("already owned"); err.name = "SessionAlreadyOwnedError"; throw err;
    },
  };
  const h2 = make({ sessionPersistence: () => owned });
  t.after(() => h2.close());
  const report = await h2.recover();
  assert.equal(writeOpens, 1, `report=${JSON.stringify(report)}`);
  for (let i = 0; i < 10; i++) { s.mono += 1_000; await h2.renewLeases(); } // 10 renew ticks, 10 s total
  const skippedLogs = s.errors.filter(e => e.phase === "recover-skipped").length;
  assert.equal(skippedLogs, 1, "logged once per state change, not every tick");
  assert.ok(writeOpens <= 3, `recovery passes back off (5 s, 10 s, ...), got ${writeOpens} passes in 10 s`);
  assert.ok(writeOpens >= 2, "still retried");
  assert.ok(opens >= writeOpens);
  assert.deepEqual(h2.unrecoveredRootSessions(), [bound.sessionId]);
});

test("R3 N3-5: the page() fallback fails closed for a forked session instead of counting inherited events as own", async t => {
  const { dsh, s, make } = world(t, { sessions: () => undefined });
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const sid = "s_forked_native";
  dsh.ws.sessionIds.push(sid);
  dsh.forked.set(sid, "s_parent");
  const e = dsh.entryFor(sid, true);
  const mp = { scope: a, grantId: "g", actions: ["inspect"], contextId: "m_fk", contextDigest: sha("m_fk"), expiresAt: s.now + 120_000,
    target: { ...coordinates, hostId: "h_r2", workspaceId: "ws_1", sessionId: sid, grantEpoch: 5 }, messages: [{ text: "on forked" }] };
  const mcmd = cmd(a, "h_r2", "t_fk", "message", mp);
  const agent = dsh.makeAgent(sid);
  const accepted = await host.run(mcmd, mp, false, () => {}, a);
  assert.equal(accepted?.phase, "accepted");
  agent.finishTurn(agent.startTurn());
  dsh.agents.clear();
  dsh.sessions.clear();
  dsh.pageCalls.length = 0;
  const st = await host.run(mcmd, undefined, true, () => {}, a);
  assert.equal(dsh.pageCalls.length, 0, "page() is not trusted for a forked session");
  assert.notEqual(st?.phase, "completed");
  // The same session without a parent is read through page() normally.
  dsh.forked.delete(sid);
  assert.equal(e.materialized, true);
  const st2 = await host.run(mcmd, undefined, true, () => {}, a);
  assert.equal(st2?.phase, "completed");
  assert.ok(dsh.pageCalls.length >= 1);
});

/** Bot turn N runs; the owner queues a desktop prompt that DSH starts right after, so the agent never goes idle. */
async function ownerFollowsBotTurn(host, dsh, s, a, taskId) {
  const r = await bindAndSubmit(host, a, s, taskId, "bot turn");
  const agent = dsh.agents.get(r.bound.sessionId);
  const botTurn = agent.startTurn();
  agent.enqueue("owner_follow_rpc", "owner follow-up typed during the Bot turn");
  agent.finishTurn(botTurn);
  agent.startTurn(); // DSH immediately starts the owner's queued turn
  assert.equal(agent.status, "running");
  return { ...r, agent, botTurn };
}

test("R4 N4-1(a): a fence never cancels the owner's turn that DSH started right after a Bot turn (no stale Bot lease)", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const { bound, agent, mcmd, botTurn } = await ownerFollowsBotTurn(host, dsh, s, a, "t_n41a");

  // A normal renew tick must recognise the Bot op as terminal and drop the Bot lease, although the agent is running.
  const ren = await host.renewLeases();
  assert.deepEqual(ren.skipped, [{ sessionId: bound.sessionId, reason: "idle" }]);
  assert.equal(host.activeLeaseCount, 0);

  s.grant = { state: "unavailable" };
  for (let i = 0; i < 3; i++) await host.reconcileGrants();
  await host.renewLeases();
  assert.equal(agent.status, "running", "owner turn survives the fence");
  assert.equal(agent.cancelCalls.length, 0);
  s.grant = { state: "granted", epoch: 5 };
  const st = await host.run(mcmd, undefined, true, () => {}, a);
  assert.equal(st?.phase, "completed");
  assert.equal(st?.turnId, String(botTurn));
});

test("R4 N4-1(b): a stale control poll during the owner's follow-up turn writes no tombstone and does not cancel it", async t => {
  const { dsh, s, make } = world(t, { leaseWindowMs: 40 });
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const { bound, agent, mp } = await ownerFollowsBotTurn(host, dsh, s, a, "t_n41b");

  s.pollAge = 100; // Gateway control poll stale beyond the lease window
  s.mono += 1_000; // lease deadline passed
  await new Promise(r => setTimeout(r, 80)); // let the monotonic lease timer fire
  await host.renewLeases();
  assert.equal(agent.status, "running", "owner turn is not cancelled by a Bot lease that should already be gone");
  assert.equal(agent.cancelCalls.length, 0);
  assert.equal(host.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones").get().n, 0);

  // Control plane back: the Bot can submit Turn N+1 on the same session.
  s.pollAge = 0;
  agent.finishTurn(2);
  const mp2 = { ...mp, contextId: "m_n41b_2", contextDigest: sha("m_n41b_2"), messages: [{ text: "bot turn 2" }] };
  const acc2 = await host.run(cmd(a, "h_r2", "t_n41b", "message", mp2, 2), mp2, false, () => {}, a);
  assert.equal(acc2?.phase, "accepted");
  assert.equal(acc2?.sessionId, bound.sessionId);
});

test("R4 N4-4 (R11): a definite revocation is tombstoned and stopped while a fenced root's Bot turn is left to its lease", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const revokedActor = actor({ accountId: "acc_revoked" });
  const fencedActor = actor({ accountId: "acc_fenced" });
  const R = await bindAndSubmit(host, revokedActor, s, "t_n44r", "revoked");
  const F = await bindAndSubmit(host, fencedActor, s, "t_n44f", "fenced");
  const agentR = dsh.agents.get(R.bound.sessionId), agentF = dsh.agents.get(F.bound.sessionId);
  agentR.startTurn();
  agentF.startTurn();
  const byAccount = { acc_revoked: { state: "revoked" }, acc_fenced: { state: "unavailable" } };
  const host2 = make({ grantState: acc => byAccount[acc] ?? { state: "granted", epoch: 5 } });
  t.after(() => host2.close());
  host.close();
  await host2.recover();
  const rec = await host2.reconcileGrants();
  assert.deepEqual(rec.failed, []);
  assert.equal(host2.db.prepare("SELECT reason FROM cordis_task_tombstones WHERE session_id=?").get(R.bound.sessionId)?.reason, "withdrawn");
  assert.equal(host2.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones WHERE session_id=?").get(F.bound.sessionId).n, 0);
});
test("R4 N4-5: a DSH ordinary fork (no parentSessionId, `session/end-seed {inherited:true}`) never matches an inherited request", async t => {
  const { dsh, s, make } = world(t, { sessions: () => undefined });
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const sid = "s_ordinary_fork";
  dsh.ws.sessionIds.push(sid);
  const e = dsh.entryFor(sid, true);
  const mp = { scope: a, grantId: "g", actions: ["inspect"], contextId: "m_of", contextDigest: sha("m_of"), expiresAt: s.now + 120_000,
    target: { ...coordinates, hostId: "h_r2", workspaceId: "ws_1", sessionId: sid, grantEpoch: 5 }, messages: [{ text: "copied prompt" }] };
  const mcmd = cmd(a, "h_r2", "t_of", "message", mp);
  // Submit on the parent copy first so the op and request id are recorded, then rebuild the log as a forked child whose
  // INHERITED prefix contains that same request completing, followed by DSH's inherited cut marker.
  const agent = dsh.makeAgent(sid);
  await host.run(mcmd, mp, false, () => {}, a);
  agent.finishTurn(agent.startTurn());
  dsh.push(e, "session/end-seed", { inherited: true }); // fork cut: everything above is inherited
  dsh.agents.clear();
  dsh.sessions.clear();
  const st = await host.run(mcmd, undefined, true, () => {}, a);
  assert.notEqual(st?.phase, "completed", "an inherited completion must not be reported as this session's own");
  assert.ok(dsh.pageCalls.length >= 1, "page() was consulted (no parentSessionId on an ordinary fork)");
});

test("R11 N5-3: a queued Bot input whose lease expires is removed without cancelling the owner's running turn", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const bp = { scope: a, grantId: "g", actions: ["writeCode"], contextId: "b_n53", contextDigest: sha("b_n53"),
    expiresAt: s.now + 120_000, target: { ...coordinates, hostId: "h_r2", workspaceId: "ws_1", grantEpoch: 5 } };
  const bound = await host.run(cmd(a, "h_r2", "t_n53", "bind", bp), bp, false, () => {}, a);
  const agent = dsh.agents.get(bound.sessionId);
  // The owner wins the race inside prompt(), after the host's last idle check.
  const prompt = dsh.sessionController.prompt.bind(dsh.sessionController);
  dsh.sessionController.prompt = (...args) => {
    agent.enqueue("owner_rpc", "owner turn");
    agent.startTurn();
    return prompt(...args);
  };
  const mp = { ...bp, contextId: "m_n53", contextDigest: sha("m_n53"), target: { ...bp.target, sessionId: bound.sessionId }, messages: [{ text: "bot input" }] };
  const accepted = await host.run(cmd(a, "h_r2", "t_n53", "message", mp), mp, false, () => {}, a);
  assert.equal(accepted?.phase, "accepted");
  assert.equal(agent.inbox.nextTurn.length, 1);
  s.mono += 60_000; // the Bot lease runs out while its input is still queued
  await host["onLeaseExpired"](bound.sessionId);
  await host.renewLeases();
  assert.equal(host.db.prepare("SELECT reason FROM cordis_task_tombstones WHERE session_id=?").get(bound.sessionId)?.reason, "expired");
  assert.deepEqual(agent.inbox.nextTurn, [], "the Bot input is removed");
  assert.equal(agent.status, "running", "the owner's turn keeps running");
  assert.equal(agent.cancelCalls.length, 0);
});

test("R11: a status read for a finished turn keeps the lease of the next open Bot turn", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const { bound, mp, mcmd } = await bindAndSubmit(host, a, s, "t_keep", "turn 1");
  const agent = dsh.agents.get(bound.sessionId);
  agent.finishTurn(agent.startTurn());
  assert.equal((await host.run(mcmd, undefined, true, () => {}, a))?.phase, "completed");
  const mp2 = { ...mp, contextId: "m_keep_2", contextDigest: sha("m_keep_2"), messages: [{ text: "turn 2" }] };
  assert.equal((await host.run(cmd(a, "h_r2", "t_keep", "message", mp2, 2), mp2, false, () => {}, a))?.phase, "accepted");
  agent.startTurn();
  assert.equal(host.activeLeaseCount, 1);
  // Re-reading Turn 1 must not clear Turn 2's execution lease.
  assert.equal((await host.run(mcmd, undefined, true, () => {}, a))?.phase, "completed");
  assert.equal(host.activeLeaseCount, 1, "the open turn keeps its lease, so a later fence stays bounded");
});

test("R11 P2-A: a Bot input that never reached the live log does not make a revocation cancel the owner's turn", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const bp = { scope: a, grantId: "g", actions: ["writeCode"], contextId: "b_p2a", contextDigest: sha("b_p2a"),
    expiresAt: s.now + 120_000, target: { ...coordinates, hostId: "h_r2", workspaceId: "ws_1", grantEpoch: 5 } };
  const bound = await host.run(cmd(a, "h_r2", "t_p2a", "bind", bp), bp, false, () => {}, a);
  const agent = dsh.agents.get(bound.sessionId);
  agent.enqueue("owner_rpc", "owner turn");
  agent.startTurn();
  const prompt = dsh.sessionController.prompt;
  dsh.sessionController.prompt = async () => { throw new Error("prompt failed before enqueue"); };
  const mp = { ...bp, contextId: "m_p2a", contextDigest: sha("m_p2a"), target: { ...bp.target, sessionId: bound.sessionId }, messages: [{ text: "bot input" }] };
  await assert.rejects(host.run(cmd(a, "h_r2", "t_p2a", "message", mp), mp, false, () => {}, a));
  dsh.sessionController.prompt = prompt;
  s.grant = { state: "revoked" };
  await host.reconcileGrants();
  assert.equal(host.db.prepare("SELECT reason FROM cordis_task_tombstones WHERE session_id=?").get(bound.sessionId)?.reason, "withdrawn");
  assert.equal(agent.status, "running", "the owner's turn keeps running");
  assert.equal(agent.cancelCalls.length, 0);
});

test("R11 P2-B: a Bridge restart during a fence re-arms one lease for a live Bot turn, which then expires", async t => {
  const { dsh, s, make } = world(t);
  const h1 = make();
  await h1.recover();
  const a = actor();
  const { bound } = await bindAndSubmit(h1, a, s, "t_p2b", "bot turn");
  const agent = dsh.agents.get(bound.sessionId);
  agent.startTurn();
  h1.close(); // plugin stop: leases are dropped, the DSH process and its agent keep running
  s.grant = { state: "unavailable" };
  const h2 = make();
  t.after(() => h2.close());
  assert.deepEqual((await h2.recover()).filter(r => r.closed), []);
  assert.equal(h2.isRecovered, false, "recovery stays deferred while fenced");
  assert.equal(h2.activeLeaseCount, 1, "one lease bounds the surviving Bot turn");
  const armed = h2["leases"].get(bound.sessionId);
  await h2.recover();
  assert.equal(h2["leases"].get(bound.sessionId), armed, "a deferred pass never re-arms or extends the lease");
  s.mono += 60_000;
  await h2["onLeaseExpired"](bound.sessionId);
  assert.equal(agent.status, "running");
  assert.equal(agent.cancelCalls.length, 0);
  assert.equal(h2.db.prepare("SELECT reason FROM cordis_task_tombstones WHERE session_id=?").get(bound.sessionId)?.reason, "expired");
});

test("R11: a fence that starts during the submit's log read leaves no op row and no lease", async t => {
  const { dsh, s, make } = world(t);
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const a = actor();
  const { bound, mp } = await bindAndSubmit(host, a, s, "t_chk", "turn 1");
  const agent = dsh.agents.get(bound.sessionId);
  agent.finishTurn(agent.startTurn()); // turn 1 completed, its op still open: the next submit reads the log first
  const leaseBefore = host["leases"].get(bound.sessionId);
  const read = host["readSessionEvents"].bind(host);
  host["readSessionEvents"] = async sid => { s.grant = { state: "unavailable" }; return read(sid); };
  const mp2 = { ...mp, contextId: "m_chk_2", contextDigest: sha("m_chk_2"), messages: [{ text: "turn 2" }] };
  const c2 = cmd(a, "h_r2", "t_chk", "message", mp2, 2);
  await assert.rejects(host.run(c2, mp2, false, () => {}, a), { code: "permission/denied" });
  host["readSessionEvents"] = read;
  assert.equal(host.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_ops WHERE command_id=?").get(c2.commandId).n, 0);
  assert.equal(host["leases"].get(bound.sessionId), leaseBefore, "no new lease was armed for the refused turn");
});

test("R11 P2-B: deferred recovery with authority unready arms a lease only for live roots with open Bot work", async t => {
  const { dsh, s, make } = world(t);
  const h1 = make();
  await h1.recover();
  const a = actor();
  const live = await bindAndSubmit(h1, a, s, "t_p2b_live", "bot turn");
  dsh.agents.get(live.bound.sessionId).startTurn();
  const idle = await bindAndSubmit(h1, a, s, "t_p2b_idle", "finished turn");
  const idleAgent = dsh.agents.get(idle.bound.sessionId);
  idleAgent.finishTurn(idleAgent.startTurn());
  await h1.run(idle.mcmd, undefined, true, () => {}, a); // closes the finished op
  const cold = await bindAndSubmit(h1, a, s, "t_p2b_cold", "cold turn");
  dsh.agents.get(cold.bound.sessionId).startTurn();
  h1.close();
  dsh.agents.delete(cold.bound.sessionId); // this session is no longer live in the DSH process
  dsh.sessions.delete(cold.bound.sessionId);
  s.ready = false; // authority store not loaded: recovery defers at its entry
  const h2 = make();
  t.after(() => h2.close());
  assert.deepEqual(await h2.recover(), []);
  assert.deepEqual([...h2["leases"].keys()], [live.bound.sessionId], "only the live root with open Bot work gets a lease");
  s.mono += 60_000;
  await h2["onLeaseExpired"](live.bound.sessionId);
  assert.equal(h2.db.prepare("SELECT reason FROM cordis_task_tombstones WHERE session_id=?").get(live.bound.sessionId)?.reason, "expired");
  for (const sid of [idle.bound.sessionId, cold.bound.sessionId]) {
    assert.equal(h2.db.prepare("SELECT COUNT(*) AS n FROM cordis_task_tombstones WHERE session_id=?").get(sid).n, 0);
  }
});

test("R11 P2-B: with trusted time the re-armed lease keeps only what is left of the persisted lease", async t => {
  for (const [label, advance, expected] of [["5 s left", 30_000, 5_000], ["already elapsed", 120_000, 1]]) {
    const { dsh, s, make } = world(t);
    const h1 = make();
    await h1.recover();
    const a = actor();
    const { bound } = await bindAndSubmit(h1, a, s, "t_rem", "bot turn");
    dsh.agents.get(bound.sessionId).startTurn();
    const persisted = h1.db.prepare("SELECT lease_expires FROM cordis_task_roots WHERE session_id=?").get(bound.sessionId).lease_expires;
    h1.close();
    s.now = persisted - 35_000 + advance; // trusted time moved on while the Bridge was down
    s.grant = { state: "unavailable" };
    const h2 = make();
    t.after(() => h2.close());
    await h2.recover();
    const left = h2["leases"].get(bound.sessionId).deadlineMono - s.mono;
    assert.equal(left, expected, `${label}: lease ${left} ms`);
  }
});

test("R11 P2-B: without an agent registry the live check falls back to the session store", async t => {
  const { dsh, s, make } = world(t);
  const h1 = make();
  await h1.recover();
  const a = actor();
  const live = await bindAndSubmit(h1, a, s, "t_sess_live", "bot turn");
  dsh.agents.get(live.bound.sessionId).startTurn();
  const cold = await bindAndSubmit(h1, a, s, "t_sess_cold", "cold turn");
  dsh.agents.get(cold.bound.sessionId).startTurn();
  h1.close();
  dsh.sessions.delete(cold.bound.sessionId);
  s.grant = { state: "unavailable" };
  const h2 = make({ agents: () => undefined });
  t.after(() => h2.close());
  await h2.recover();
  assert.deepEqual([...h2["leases"].keys()], [live.bound.sessionId]);
});

test('R12 Cordis guard rejects questions only during the Bot turn and disposes on close', async t => {
  let guard;
  const { dsh, s, make } = world(t, { tools: { guard(fn) { guard = fn; return () => { guard = undefined; }; } } });
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const { bound } = await bindAndSubmit(host, actor(), s, 't_question', 'inspect');
  const agent = dsh.agents.get(bound.sessionId);
  const ask = () => guard({ name: 'ask_user_question', agent });
  assert.equal(ask(), undefined);
  const turn = agent.startTurn();
  assert.match(ask(), /Bot/);
  assert.equal(guard({ name: 'read', agent }), undefined);
  agent.finishTurn(turn);
  agent.enqueue('owner_rpc', 'owner');
  agent.startTurn();
  assert.equal(ask(), undefined);
  host.close();
  assert.equal(guard, undefined);
});

test('R12 guard uses live registry fallback and never infers a Bot turn from an open op alone', async t => {
  let guard;
  const { dsh, s, make } = world(t, { tools: { guard(fn) { guard = fn; return () => {}; } } });
  const host = make();
  t.after(() => host.close());
  await host.recover();
  const { bound } = await bindAndSubmit(host, actor(), s, 't_guard', 'inspect');
  const session = { id: bound.sessionId };
  const ask = () => guard({ name: 'request_user_input_async', agent: { session } });
  assert.equal(ask(), undefined);
  const agent = dsh.agents.get(session.id);
  agent.startTurn();
  assert.match(ask(), /Bot/);
  delete agent.session.snapshotEvents;
  assert.equal(ask(), undefined);
});
