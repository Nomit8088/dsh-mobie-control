/** Real-reducer/store integration: only display publication is coalesced, never protocol input. */
import test from "node:test";
import assert from "node:assert/strict";
import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";
import { createChatReducer } from "../src/chat/index.ts";
import { assistantChunk, assistantEnd, assistantMessage, assistantStart, snapshot, stepEnd } from "../../../tools/reducer-fixtures/build.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));

// Capture only this feature's timer. Force cancelled callbacks too: some runtimes
// may already have queued them, so clearTimeout must not be the only protection.
function captureTimers(t) {
  const jobs = [], realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
  t.mock.method(globalThis, "setTimeout", (run, delay, ...args) => {
    if (delay !== 32) return realSet(run, delay, ...args);
    const job = { run: () => run(...args), cancelled: false };
    jobs.push(job);
    return job;
  });
  t.mock.method(globalThis, "clearTimeout", (job) => {
    if (jobs.includes(job)) job.cancelled = true;
    else realClear(job);
  });
  return jobs;
}

async function fixture(t) {
  const secondHost = makeFakeHost({ hostId: "h_fedcba9876543210fedcba9876543210", bindingId: "binding-other" });
  const snapshots = { main: snapshot(), other: snapshot() };
  const deps = createFakeDeps({
    hosts: [makeFakeHost(), secondHost],
    sessions: [makeFakeSession({ sessionId: "main" }), makeFakeSession({ sessionId: "other" })], snapshots,
  });
  const reducers = [], frames = [];
  deps.createChatReducer = (id) => {
    const reducer = createChatReducer(id);
    const apply = reducer.applyAssistant.bind(reducer);
    reducer.applyAssistant = (frame) => { frames.push(frame); apply(frame); };
    reducers.push(reducer);
    return reducer;
  };
  const store = createAppStore(deps), state = () => store.getState();
  t.after(() => state().dispose());
  await state().init();
  await tick();
  await state().openSession("main");
  await tick();
  const jobs = captureTimers(t);
  const latest = () => reducers.at(-1);
  const emit = (frame) => deps.client.emitAssistant("main", frame);
  const start = () => {
    emit(assistantStart());
    assert.equal(state().chat.streaming?.text, "", "start is visible immediately");
  };
  const chunk = (text = "tail", index = 0, revision = index + 2) => emit(assistantChunk({ text, index, revision }));
  return { deps, store, state, jobs, latest, frames, emit, start, chunk, secondHost, snapshots };
}

function chatChanges(store) {
  const changes = [];
  store.subscribe((next, before) => { if (next.chat !== before.chat) changes.push(next.chat); });
  return changes;
}

test("100 chunks reach the real reducer in order but publish one complete display state", async (t) => {
  const { store, state, jobs, latest, frames, emit, start, chunk } = await fixture(t);
  start();
  const changes = chatChanges(store), reducerEmissions = [];
  latest().subscribe((value) => reducerEmissions.push(value));
  let text = "";
  for (let index = 0; index < 100; index += 1) {
    const part = `${index}🙂`;
    text += part;
    chunk(part, index);
  }
  emit(assistantChunk({ revision: 102, index: 100, chunk: { type: "reasoning-delta", index: 1, text: "reasoning" } }));
  assert.equal(frames.length, 102, "start plus every individual chunk were processed");
  assert.equal(reducerEmissions.length, 101, "business subscribers still see each reducer emission");
  assert.equal(latest().getState().streaming.text, text);
  assert.equal(latest().getState().streaming.reasoningText, "reasoning");
  assert.equal(latest().getState().streaming.nextIndex, 101);
  assert.equal(latest().getState().resyncRequired, 0);
  assert.equal(state().chat.streaming.text, "", "UI waits while the reducer already owns the full text");
  assert.equal(changes.length, 0);
  assert.equal(jobs.length, 1);
  jobs[0].run();
  assert.equal(changes.length, 1);
  assert.equal(state().chat.streaming.text, text);
  assert.equal(state().chat.streaming.reasoningText, "reasoning");
  chunk("!", 101);
  assert.equal(jobs.length, 2);
  assert.equal(changes.length, 1);
  jobs[1].run();
  assert.equal(state().chat.streaming.text, `${text}!`);
});

test("end in the same tick supersedes pending text without a later ghost bubble", async (t) => {
  const { store, state, jobs, emit, start, chunk } = await fixture(t);
  start(); chunk();
  const changes = chatChanges(store);
  emit(assistantEnd({ revision: 3, index: 1 }));
  assert.equal(state().chat.streaming, undefined);
  assert.equal(jobs[0].cancelled, true);
  assert.equal(changes.length, 1);
  jobs[0].run();
  assert.equal(changes.length, 1);
});

test("durable settlement and step/end immediately supersede a pending chunk", async (t) => {
  const { deps, store, state, jobs, emit, start, chunk } = await fixture(t);
  start(); chunk("transient");
  const changes = chatChanges(store);
  deps.client.emitEvent("main", assistantMessage(1, 1, "canonical"));
  assert.equal(changes.length, 1, "a durable frame is not deferred even while settlement is staged");
  emit(assistantEnd({ revision: 3, index: 1, outcome: { kind: "committed", eventType: "assistant/message", seq: 1 } }));
  deps.client.emitEvent("main", stepEnd(2, 2, 1, 1));
  assert.equal(state().chat.streaming, undefined);
  assert.equal(state().chat.items.find((item) => item.kind === "assistant").text, "canonical");
  const settled = state().chat, count = changes.length;
  jobs[0].run();
  assert.equal(state().chat, settled);
  assert.equal(changes.length, count);
});

test("a replacement snapshot immediately clears the pending tail", async (t) => {
  const { state, jobs, latest, start, chunk } = await fixture(t);
  start(); chunk();
  latest().applySnapshot(snapshot({ cursor: 1, records: [assistantMessage(1, 1, "snapshot")] }), "main");
  const replaced = state().chat;
  assert.equal(replaced.streaming, undefined);
  assert.equal(replaced.items[0].text, "snapshot");
  jobs[0].run();
  assert.equal(state().chat, replaced);
});

for (const gap of ["revision", "index"]) {
  test(`${gap} gap is processed immediately and publishes resyncRequired instead of buffered text`, async (t) => {
    const { state, jobs, latest, emit, start, chunk } = await fixture(t);
    start(); chunk("accepted");
    emit(assistantChunk({ text: "invalid", revision: gap === "revision" ? 4 : 3, index: gap === "index" ? 5 : 1 }));
    assert.equal(latest().getState().resyncRequired, 1);
    assert.equal(state().chat.resyncRequired, 1);
    assert.equal(state().chat.streaming, undefined);
    assert.match(state().chat.lastError, /assistant/);
    const failed = state().chat;
    jobs[0].run();
    assert.equal(state().chat, failed);
  });
}

test("queue and goal projections reconcile immediately while a text tail is pending", async (t) => {
  const { store, state, jobs, latest, start, chunk } = await fixture(t);
  start(); chunk();
  store.setState({ pendingQueue: [{ id: "local:queued", rpcId: "queued", text: "queued", target: "next-turn" }], pendingQueueAt: { queued: Date.now() } });
  latest().applyProjections({
    inbox: { "next-turn": [{ id: "persisted", role: "user", source: { kind: "user", rpcId: "queued" }, content: [{ type: "text", text: "queued" }] }], "next-step": [] },
    goal: { objective: "current objective", phase: "paused" },
  });
  assert.equal(state().chat.streaming.text, "tail");
  assert.equal(state().chat.goal.objective, "current objective");
  assert.equal(state().chat.queue.status, "ready");
  assert.equal(state().pendingQueue.length, 0);
  const projected = state().chat;
  jobs[0].run();
  assert.equal(state().chat, projected);
});

test("a lifecycle start replaces a buffered old attempt immediately", async (t) => {
  const { state, jobs, emit, start, chunk } = await fixture(t);
  start(); chunk("old attempt");
  emit(assistantStart({ attemptId: "new-attempt", revision: 1 }));
  assert.equal(state().chat.streaming.attemptId, "new-attempt");
  assert.equal(state().chat.streaming.text, "");
  const replaced = state().chat;
  jobs[0].run();
  assert.equal(state().chat, replaced);
});

test("queue reconciliation still runs on each chunk before display publication", async (t) => {
  const { store, state, jobs, latest, start, chunk } = await fixture(t);
  latest().applyProjections({ inbox: { "next-turn": [{ id: "persisted", role: "user", source: { kind: "user", rpcId: "queued" }, content: [{ type: "text", text: "queued" }] }], "next-step": [] } });
  start();
  for (let index = 0; index < 2; index += 1) {
    store.setState({ pendingQueue: [{ id: `local:${index}`, rpcId: "queued", text: "queued", target: "next-turn" }], pendingQueueAt: { queued: Date.now() } });
    chunk("part", index);
    assert.equal(state().pendingQueue.length, 0, "authoritative queue retires the optimistic row immediately");
    assert.equal(state().chat.streaming.text, "", "text still waits for the display window");
  }
  assert.equal(jobs.length, 1);
  jobs[0].run();
  assert.equal(state().chat.streaming.text, "partpart");
});

test("approval and stop flush the current display without waiting for its timer", async (t) => {
  const { deps, state, jobs, start, chunk } = await fixture(t);
  start(); chunk("before approval");
  deps.client.emitApproval({ t: "approval/request", pendingId: "p1", sessionId: "main", agentId: "a1", toolName: "test", createdAt: Date.now(), answerable: true });
  assert.equal(state().chat.streaming.text, "before approval");
  assert.ok(state().pending.p1);
  chunk(" before stop", 1);
  const stopping = state().stopCurrentSession();
  assert.equal(state().stopping, true);
  assert.equal(state().chat.streaming.text, "before approval before stop");
  const flushed = state().chat;
  for (const job of jobs) job.run();
  assert.equal(state().chat, flushed);
  await stopping;
  chunk(" stop-tail", 2);
  assert.equal(state().chat.streaming.text, "before approval before stop stop-tail");
  assert.equal(jobs.length, 2, "chunks received while stopping publish immediately");
});

for (const transition of ["session", "reopen", "close", "host", "disconnect", "generation", "boot", "binding", "resync", "dispose"]) {
  test(`a pending callback cannot publish after ${transition} changes`, async (t) => {
    const { deps, store, state, jobs, latest, start, chunk, secondHost, snapshots } = await fixture(t);
    start(); chunk("old tail");
    const oldJob = jobs[0], oldReducer = latest();
    if (transition === "session" || transition === "reopen") await state().openSession(transition === "session" ? "other" : "main");
    else if (transition === "close") await state().closeSession();
    else if (transition === "host") { await state().selectHost(secondHost.hostId); await state().openSession("main"); }
    else if (transition === "disconnect") deps.client.emitPhase({ kind: "offline" });
    else if (transition === "generation" || transition === "boot") {
      deps.client.emitPhase({ kind: "ready", generation: state().phase.generation + (transition === "generation" ? 1 : 0), hostBootId: transition === "boot" ? "boot-new" : state().phase.hostBootId, since: Date.now() });
    } else if (transition === "binding") {
      store.setState({ hosts: state().hosts.map((host) => host.binding.hostId === state().currentHostId ? { ...host, binding: { ...host.binding, bindingId: "replacement" } } : host) });
    } else if (transition === "resync") {
      snapshots.main = snapshot({ cursor: 1, records: [assistantMessage(1, 1, "recovered")] });
      deps.client.emitResyncRequired("main", "test");
      await tick();
      assert.equal(state().chat.items[0].text, "recovered");
    } else state().dispose();
    await tick();
    const after = state().chat, changes = chatChanges(store);
    oldJob.run();
    assert.equal(state().chat, after);
    assert.equal(changes.length, 0);
    if (transition !== "binding") assert.equal(oldJob.cancelled, true);
    if (["generation", "boot", "disconnect"].includes(transition)) {
      // The old reducer itself also cannot publish into a new connection scope.
      oldReducer.applyProjections({ goal: { objective: "old generation", phase: "paused" } });
      assert.equal(state().chat, after);
    }
  });
}

test("resync cancels its pending display before the replacement snapshot arrives", async (t) => {
  const { deps, state, jobs, start, chunk } = await fixture(t);
  start(); chunk();
  let resolve;
  deps.client.openSession = () => new Promise((done) => { resolve = done; });
  deps.client.emitResyncRequired("main", "test-delayed");
  const waiting = state().chat;
  assert.equal(waiting.resyncRequired, 1);
  assert.equal(jobs[0].cancelled, true);
  jobs[0].run();
  assert.equal(state().chat, waiting);
  resolve({ subId: "replacement", snapshot: snapshot({ cursor: 1, records: [assistantMessage(1, 1, "recovered")] }) });
  await tick();
  assert.equal(state().chat.items[0].text, "recovered");
  jobs[0].run();
  assert.equal(state().chat.items[0].text, "recovered");
});
