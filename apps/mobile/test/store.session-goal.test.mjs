import test from "node:test";
import assert from "node:assert/strict";
import { createSessionGoalController, INITIAL_GOAL } from "../src/store/session-goal.ts";
import { parseGoalProjection } from "../src/chat/goal.ts";
import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps } from "../src/store/fake-client.ts";
import { createChatReducer } from "../src/chat/index.ts";
const goal = (revision = 1, extra = {}) => ({ id: "g1", revision, objective: "完成目标", phase: "active", maxGoalRounds: 8, roundsStarted: 2, createdAt: 1, updatedAt: 2, activation: "disarmed", ...extra });
const facts = (value = goal()) => parseGoalProjection({ goal: value, roundsStarted: value.roundsStarted });
const ref = { id: "g1", revision: 1 };
const defer = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const reads = [], writes = [], toasts = [];
  let target = {}, disposed = false;
  let live = goal();
  const state = { ...INITIAL_GOAL, currentHostId: "h1", activeSessionId: "main", phase: { kind: "ready", generation: 1, hostBootId: "b1" }, chat: { sessionId: "main", lastSeq: 10, goalAsOfSeq: 10, goal: facts() }, showToast: (...args) => toasts.push(args) };
  const client = { capabilities: ["session/goal/get", "session/goal/update"],
    sessionGoal: async id => { reads.push(id); return { goal: live }; },
    updateSessionGoal: async args => { writes.push(args); return args.action.kind === "clear" ? { goal: null, cleared: { id: args.ref.id, revision: args.ref.revision + 1 } } : { goal: goal(args.ref.revision + 1, args.action.kind === "edit" ? { objective: args.action.objective ?? live.objective, maxGoalRounds: args.action.maxGoalRounds ?? live.maxGoalRounds } : { phase: args.action.kind === "pause" ? "paused" : "active", activation: args.action.kind === "resume" ? "armed" : "disarmed" }) }; },
  };
  const set = patch => Object.assign(state, patch);
  const c = createSessionGoalController({ client }, set, () => state, () => target, () => disposed);
  c.capabilities(); c.reconcile(state.chat);
  return { state, client, c, reads, writes, toasts, setLive: value => { live = value; },
    emit(value, seq) { state.chat = { ...state.chat, lastSeq: seq, goalAsOfSeq: seq, goal: value === null ? null : facts(value) }; c.reconcile(state.chat); },
    replaceTarget() { target = {}; }, dispose() { disposed = true; } };
}
test("goal get keeps activation separate and merges it only into its matching reference", async () => {
  const f = fixture();
  assert.equal(f.state.goalState.activation, undefined);
  await f.c.actions.refreshGoal();
  assert.equal(f.state.goalState.activation, "disarmed");
  f.emit(goal(1, { roundsStarted: 3 }), 11);
  assert.equal(f.state.goalState.activation, "disarmed");
  f.emit(goal(2, { phase: "paused" }), 12);
  assert.equal(f.state.goalState.activation, undefined);
});
test("old flat projection is visible read-only and no optional RPC is called without capabilities", async () => {
  const f = fixture(); f.c.reset(); f.client.capabilities = []; f.c.capabilities();
  f.state.chat = { sessionId: "main", lastSeq: 10, goal: { objective: "旧目标", phase: "active" } }; f.c.reconcile(f.state.chat);
  assert.deepEqual(f.state.goalState, { objective: "旧目标", phase: "active", readOnly: true });
  await f.c.actions.refreshGoal();
  assert.equal(await f.c.actions.mutateGoal({ action: "pause", ref }), false);
  assert.equal(f.reads.length + f.writes.length, 0);
});
test("explicit CAS is copied from the draft; current state never silently replaces it", async () => {
  const f = fixture(); f.emit(goal(3), 12);
  assert.equal(await f.c.actions.mutateGoal({ action: "edit", ref, objective: "修改目标", maxGoalRounds: 1 }), true);
  assert.deepEqual(f.writes[0], { sessionId: "main", ref: { id: "g1", revision: 1 }, action: { kind: "edit", objective: "修改目标", maxGoalRounds: 1 } });
  assert.equal(f.state.goalState.revision, 3);
});
test("mutation is single-flight and invalid empty or unsafe budget never reaches host", async () => {
  const f = fixture(); const waiting = defer(); f.client.updateSessionGoal = args => { f.writes.push(args); return waiting.promise; };
  for (const input of [{ objective: " " }, { maxGoalRounds: 0 }, { maxGoalRounds: Number.MAX_SAFE_INTEGER + 1 }]) assert.equal(await f.c.actions.mutateGoal({ action: "edit", ref, ...input }), false);
  assert.equal(f.writes.length, 0);
  const one = f.c.actions.mutateGoal({ action: "pause", ref });
  assert.equal(f.state.goalBusy, true); assert.equal(f.state.goalAction, "pause");
  assert.equal(await f.c.actions.mutateGoal({ action: "clear", ref }), false);
  await f.c.actions.refreshGoal(); assert.equal(f.reads.length, 0);
  waiting.resolve({ goal: goal(2, { phase: "paused" }) });
  assert.equal(await one, true); assert.equal(f.state.goalBusy, false);
});
test("CAS conflict reads the latest goal exactly once without replaying the mutation", async () => {
  const f = fixture(); f.setLive(goal(4));
  f.client.updateSessionGoal = async args => { f.writes.push(args); throw Object.assign(new Error("stale"), { code: "goal/stale-revision" }); };
  assert.equal(await f.c.actions.mutateGoal({ action: "pause", ref }), false);
  assert.equal(f.writes.length, 1); assert.equal(f.reads.length, 1);
  assert.equal(f.state.goalState.revision, 4); assert.match(f.state.goalError, /目标已变化/);
});
test("failed reads preserve known facts instead of claiming absence", async () => {
  const f = fixture(); f.client.sessionGoal = async () => { throw new Error("offline"); };
  await f.c.actions.refreshGoal();
  assert.equal(f.state.goalState.id, "g1"); assert.match(f.state.goalError, /offline/);
});
for (const mode of ["host", "generation", "session", "reopen", "reducer", "dispose"]) {
  test(`old goal responses cannot affect scope after ${mode} changes`, async () => {
    const f = fixture(); const waiting = defer();
    f.client.updateSessionGoal = () => waiting.promise;
    const saving = f.c.actions.mutateGoal({ action: "pause", ref });
    if (mode === "host") f.state.currentHostId = "h2";
    if (mode === "generation") f.state.phase = { ...f.state.phase, generation: 2 };
    if (mode === "session") f.state.activeSessionId = "other";
    if (mode === "reducer") f.replaceTarget();
    if (mode === "dispose") f.dispose();
    f.c.reset();
    waiting.resolve({ goal: goal(2, { phase: "paused" }) });
    assert.equal(await saving, false); assert.equal(f.state.goalState, null); assert.equal(f.toasts.length, 0);
  });
}
for (const replacement of [goal(1, { id: "g2" }), goal(4)]) {
  test(`delayed clear of g1 cannot erase newer ${replacement.id} revision ${replacement.revision}`, async () => {
    const f = fixture(); const waiting = defer(); f.client.updateSessionGoal = () => waiting.promise;
    const clearing = f.c.actions.mutateGoal({ action: "clear", ref });
    f.emit(replacement, 12);
    waiting.resolve({ goal: null, cleared: { id: "g1", revision: 2 } });
    assert.equal(await clearing, true);
    assert.equal(f.state.goalState.id, replacement.id); assert.equal(f.state.goalState.revision, replacement.revision);
  });
}
test("mutation reply and old poll cannot overwrite a newer durable goal", async () => {
  const f = fixture(); const waiting = defer(); f.client.updateSessionGoal = () => waiting.promise;
  const saving = f.c.actions.mutateGoal({ action: "pause", ref });
  f.emit(goal(3), 13);
  waiting.resolve({ goal: goal(2, { phase: "paused" }) }); await saving;
  f.c.reconcile({ ...f.state.chat, goalAsOfSeq: 11, goal: facts(goal(1)) });
  assert.equal(f.state.goalState.revision, 3);
});
test("clear tombstone and read fences block stale projection resurrection", async () => {
  const f = fixture(); await f.c.actions.mutateGoal({ action: "clear", ref });
  f.c.reconcile({ ...f.state.chat, goalAsOfSeq: 10, goal: facts(goal(1)) });
  f.c.reconcile({ ...f.state.chat, goalAsOfSeq: 11, goal: facts(goal(1)) });
  assert.equal(f.state.goalState, null);
  f.emit(goal(1, { id: "g2" }), 12); assert.equal(f.state.goalState.id, "g2");
});
test("a read started before mutation is ignored after mutation returns", async () => {
  const f = fixture(); const waiting = defer(); f.client.sessionGoal = () => waiting.promise;
  const old = f.c.actions.refreshGoal();
  await f.c.actions.mutateGoal({ action: "pause", ref });
  waiting.resolve({ goal: goal(1) }); await old;
  assert.equal(f.state.goalState.revision, 2); assert.equal(f.state.goalState.phase, "paused");
});
test("store wires legacy projection fallback and optional goal service without changing queue state", async () => {
  const deps = createFakeDeps(); deps.createChatReducer = createChatReducer;
  const store = createAppStore(deps); const s = () => store.getState();
  try {
    await s().init(); await tick(); await s().openSession("main");
    deps.client.setSessionQueue("main", { kind: "sequenced", asOfSeq: 10, values: { goal: { objective: "旧展示", phase: "active" }, inbox: { "next-turn": [], "next-step": [] } } });
    await s().refreshSessionMetrics();
    assert.equal(s().goalState.objective, "旧展示"); assert.equal(s().goalState.readOnly, true);
    assert.equal(s().goalCapability, false);
    await s().closeSession(); assert.equal(s().goalState, null);
  } finally { s().dispose(); }
});
