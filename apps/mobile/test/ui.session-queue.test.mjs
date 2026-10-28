/**
 * Queue view-model + store integration (protocol §5.13).
 *
 * Two invariants drive every assertion here:
 *  1. the UI can never be offered an action the host cannot honour (capability
 *     gating), and
 *  2. the UI can never display a queued message the host did not report (no
 *     fabricated rows), including the subtle case where the projection stops
 *     carrying `inbox` once the agent detaches.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  queueBusyLabel,
  queueRows,
  queueSendModeHint,
  queueStripCount,
  shouldShowQueueStrip,
} from "../src/ui/codex/queue-view-model.ts";
import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";
import { createChatReducer } from "../src/chat/index.ts";
import { assistantStart } from "../../../tools/reducer-fixtures/build.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const view = (items) => ({ status: "ready", items });

/** Build a projection envelope the way the bridge delivers it. */
const sequenced = (inbox) => ({ kind: "sequenced", asOfSeq: 10, values: inbox === undefined ? {} : { inbox } });
const inboxOf = (...messages) => ({
  "next-turn": messages.filter((message) => (message.target ?? "next-turn") === "next-turn"),
  "next-step": messages.filter((message) => message.target === "next-step"),
});
const userMessage = (id, text, rpcId) => ({
  id,
  role: "user",
  content: [{ type: "text", text }],
  source: { kind: "user", ...(rpcId === undefined ? {} : { rpcId }) },
});
const queued = (id, text, target = "next-turn", rpcId) => ({
  id,
  text,
  target,
  ...(rpcId === undefined ? {} : { rpcId }),
});

// ---------------------------------------------------------------------------
// view model (pure)
// ---------------------------------------------------------------------------

test("rows never offer an action the host cannot honour", () => {
  const durable = view([queued("m1", "排队一"), queued("m2", "下一步的", "next-step")]);
  const readOnly = queueRows(durable, [], { canMutate: false, busy: false, busyItemId: null });
  assert.deepEqual(readOnly.map((row) => [row.id, row.canRemove, row.canSteer]), [
    ["m1", false, false],
    ["m2", false, false],
  ]);
  // Idle: remove is allowed, steer is not (the host refuses a steer with no live turn).
  const idle = queueRows(durable, [], { canMutate: true, busy: false, busyItemId: null });
  assert.deepEqual(idle.map((row) => [row.id, row.canRemove, row.canSteer]), [
    ["m1", true, false],
    ["m2", true, false],
  ]);
  // Busy: steer only for a next-turn item, matching the host's admissibility rule.
  const busy = queueRows(durable, [], { canMutate: true, busy: true, busyItemId: null });
  assert.deepEqual(busy.map((row) => [row.id, row.canRemove, row.canSteer]), [
    ["m1", true, true],
    ["m2", true, false],
  ]);
  // One mutation in flight disables every row: no double submit.
  const inflight = queueRows(durable, [], { canMutate: true, busy: true, busyItemId: "m1" });
  assert.deepEqual(inflight.map((row) => [row.canRemove, row.canSteer]), [[false, false], [false, false]]);
});

test("an unconfirmed row is never actionable and never duplicated", () => {
  const durable = view([queued("m1", "已确认", "next-turn", "r1")]);
  const rows = queueRows(durable, [queued("local:r1", "已确认", "next-turn", "r1")], {
    canMutate: true,
    busy: true,
    busyItemId: null,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "m1");
  assert.equal(rows[0].pending, false);

  const pendingOnly = queueRows(view([]), [queued("local:r2", "等待确认", "next-turn", "r2")], {
    canMutate: true,
    busy: true,
    busyItemId: null,
  });
  assert.deepEqual(pendingOnly.map((row) => [row.id, row.pending, row.canRemove, row.canSteer]), [
    ["local:r2", true, false, false],
  ]);
});

test("the strip count is undefined rather than zero when the queue is unreadable", () => {
  assert.equal(queueStripCount({ status: "unknown", reason: "absent" }, 0), undefined);
  assert.equal(queueStripCount({ status: "unknown", reason: "malformed" }, 0), undefined);
  assert.equal(queueStripCount({ status: "unsupported" }, 0), undefined);
  // ... but a locally pending row IS a count we can honestly show.
  assert.equal(queueStripCount({ status: "unknown", reason: "absent" }, 2), 2);
  assert.equal(queueStripCount(view([]), 0), 0);
  assert.equal(queueStripCount(view([queued("m1", "x")]), 1), 2);
});

test("the strip hides only before any projection has been read", () => {
  assert.equal(shouldShowQueueStrip(undefined, true), false);
  assert.equal(shouldShowQueueStrip(undefined, false), true);
  for (const state of [view([]), { status: "unknown", reason: "absent" }, { status: "unsupported" }]) {
    assert.equal(shouldShowQueueStrip(state, true), true, JSON.stringify(state));
  }
});

test("busy/send-mode copy stays truthful in both directions", () => {
  assert.match(queueBusyLabel(true), /排队/);
  assert.match(queueBusyLabel(false), /立即开始/);
  assert.equal(queueSendModeHint(false, true), undefined);
  assert.match(queueSendModeHint(true, true), /打断/);
  assert.doesNotMatch(queueSendModeHint(true, false), /打断/);
});

// ---------------------------------------------------------------------------
// store integration
// ---------------------------------------------------------------------------

async function fixture(options = {}) {
  const deps = createFakeDeps({
    sessions: [makeFakeSession({ sessionId: "main" })],
    // `session/projections` is advertised only when the fake has a control
    // catalog; a real host always has one, so the tests get it implicitly.
    ...options,
  });
  deps.createChatReducer = createChatReducer;
  const store = createAppStore(deps);
  const state = () => store.getState();
  await state().init();
  await tick();
  await state().openSession("main");
  return { deps, store, state };
}

test("the inbox projection becomes the queue, and absent means unknown not empty", async () => {
  const { deps, state } = await fixture();
  try {
    assert.equal(state().queueViewCapability, true);
    assert.equal(state().queueCapability, true);
    deps.client.setSessionQueue("main", sequenced(inboxOf(userMessage("m1", "排队一", "r1"))));
    await state().refreshSessionMetrics();
    assert.deepEqual(state().chat.queue, {
      status: "ready",
      items: [{ id: "m1", text: "排队一", target: "next-turn", textOnly: true, rpcId: "r1" }],
    });

    // The agent detaches: the projection no longer carries `inbox`.
    deps.client.setSessionQueue("main", sequenced(undefined));
    await state().refreshSessionMetrics();
    assert.deepEqual(state().chat.queue, { status: "unknown", reason: "absent" });
    assert.equal(queueStripCount(state().chat.queue, 0), undefined);
  } finally {
    state().dispose();
  }
});

test("a real empty inbox is reported as ready and empty", async () => {
  const { deps, state } = await fixture();
  try {
    deps.client.setSessionQueue("main", sequenced(inboxOf()));
    await state().refreshSessionMetrics();
    assert.deepEqual(state().chat.queue, { status: "ready", items: [] });
    assert.equal(queueStripCount(state().chat.queue, 0), 0);
  } finally {
    state().dispose();
  }
});

test("remove and steer call the capability-gated method with the exact action", async () => {
  const { deps, state } = await fixture();
  try {
    deps.client.setSessionQueue("main", sequenced(inboxOf(userMessage("m1", "排队一"))));
    await state().refreshSessionMetrics();
    assert.equal(await state().removeQueuedMessage("m1"), true);
    assert.equal(await state().steerQueuedMessage("m1"), true);
    const calls = deps.client.calls.filter((call) => call.method === "updateSessionQueue");
    assert.deepEqual(calls.map((call) => call.args.action), [{ kind: "remove" }, { kind: "steer" }]);
    // Both carry the session + item identity; the host needs both.
    assert.deepEqual(calls.map((call) => [call.args.sessionId, call.args.itemId]), [["main", "m1"], ["main", "m1"]]);
    // The queue is re-read after each mutation instead of trusting the guess.
    assert.ok(deps.client.calls.filter((call) => call.method === "sessionProjections").length >= 3);
  } finally {
    state().dispose();
  }
});

test("queue mutations refuse locally when the host advertises no queue verb", async () => {
  const { deps, state } = await fixture({
    // Read-only host: it projects the queue but cannot mutate it.
    capabilities: ["session/list", "session/projections", "session/send", "session/stop"],
  });
  try {
    assert.equal(state().queueViewCapability, true);
    assert.equal(state().queueCapability, false);
    assert.equal(await state().removeQueuedMessage("m1"), false);
    assert.equal(await state().steerQueuedMessage("m1"), false);
    assert.equal(deps.client.calls.some((call) => call.method === "updateSessionQueue"), false);
  } finally {
    state().dispose();
  }
});

test("a stale item reconciles instead of alarming, and a real failure surfaces", async () => {
  const { deps, state } = await fixture();
  try {
    deps.client.setSessionQueue("main", sequenced(inboxOf(userMessage("m1", "排队一"))));
    await state().refreshSessionMetrics();
    // The item already left the queue host-side: a reconcile, not a failure.
    deps.client.setFailSessionQueue(Object.assign(new Error("gone"), { code: "session/queue-item-not-found" }));
    assert.equal(await state().removeQueuedMessage("m1"), false);
    assert.equal(state().queueError, undefined);
    assert.equal(state().queueBusy, null);
    // A genuine failure surfaces in the sheet's error slot.
    deps.client.setFailSessionQueue(Object.assign(new Error("boom"), { code: "internal/upstream-error" }));
    assert.equal(await state().removeQueuedMessage("m1"), false);
    assert.match(state().queueError, /队列操作失败/);
  } finally {
    deps.client.setFailSessionQueue(undefined);
    state().dispose();
  }
});

test("a queue mutation never runs twice concurrently", async () => {
  const { deps, state } = await fixture();
  try {
    deps.client.setSessionQueue("main", sequenced(inboxOf(userMessage("m1", "排队一"))));
    await state().refreshSessionMetrics();
    const first = state().removeQueuedMessage("m1");
    // The second call lands while the first is still in flight.
    const second = state().removeQueuedMessage("m1");
    const results = await Promise.all([first, second]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(deps.client.calls.filter((call) => call.method === "updateSessionQueue").length, 1);
  } finally {
    state().dispose();
  }
});

test("a local-only row cannot be mutated before the host confirms it", async () => {
  const { deps, state } = await fixture();
  try {
    assert.equal(await state().removeQueuedMessage("local:r1"), false);
    assert.equal(await state().steerQueuedMessage("local:r1"), false);
    assert.equal(deps.client.calls.some((call) => call.method === "updateSessionQueue"), false);
  } finally {
    state().dispose();
  }
});

test("switching hosts never carries optimistic queue rows across", async () => {
  const second = makeFakeHost({ hostId: "h_fedcba9876543210fedcba9876543210" });
  const { deps, state } = await fixture({ hosts: [makeFakeHost(), second] });
  try {
    deps.client.setSessionQueue("main", sequenced(inboxOf()));
    await state().refreshSessionMetrics();
    await state().selectHost(second.hostId);
    assert.deepEqual(state().pendingQueue, []);
    assert.deepEqual(state().pendingQueueAt, {});
    assert.equal(state().activeSessionId, null);
    assert.deepEqual(state().chat, null);
  } finally {
    state().dispose();
  }
});

// ---------------------------------------------------------------------------
// busy-send behaviour: optimistic rows must never become phantoms
// ---------------------------------------------------------------------------

/** Put the active session into a live generating turn. */
function markGenerating(deps, sessionId) {
  deps.client.emitAssistant(sessionId, assistantStart({ attemptId: "a1", revision: 1, startedAfterSeq: 0, turn: 1, step: 1 }));
}

test("a send during generation is reflected immediately and confirmed by the projection", async () => {
  const { deps, state } = await fixture();
  try {
    markGenerating(deps, "main");
    await tick();
    assert.notEqual(state().chat.streaming, undefined);
    assert.equal(await state().sendChatMessage("生成中的指令", "queue"), true);
    // Immediately visible, before any projection poll.
    assert.deepEqual(state().pendingQueue.map((row) => [row.text, row.target]), [["生成中的指令", "next-turn"]]);
    assert.equal(queueStripCount({ status: "ready", items: [] }, 1), 1);

    // The host reports the durable row carrying the same requestId.
    const requestId = state().pendingQueue[0].rpcId;
    assert.match(requestId, /^r_/);
    deps.client.setSessionQueue("main", sequenced(inboxOf(userMessage("m1", "生成中的指令", requestId))));
    await state().refreshSessionMetrics();
    // The optimistic copy is gone; only the authoritative row remains.
    assert.deepEqual(state().pendingQueue, []);
    assert.deepEqual(state().chat.queue.items.map((row) => row.id), ["m1"]);
  } finally {
    state().dispose();
  }
});

test("a send while idle adds no queue row at all", async () => {
  const { deps, state } = await fixture();
  try {
    // Not generating: the prompt starts a turn instead of queueing.
    assert.equal(await state().sendChatMessage("空闲时发送", "queue"), true);
    assert.deepEqual(state().pendingQueue, []);
  } finally {
    state().dispose();
  }
});

test("a steer is never recorded as a queued row", async () => {
  const { deps, state } = await fixture();
  try {
    markGenerating(deps, "main");
    await tick();
    assert.equal(await state().sendChatMessage("立即打断", "steer"), true);
    // A steer interrupts the running turn; it does not wait in the queue.
    assert.deepEqual(state().pendingQueue, []);
  } finally {
    state().dispose();
  }
});

test("an unconfirmed row is dropped after its grace window, never resurrected", async () => {
  const { deps, state } = await fixture();
  try {
    markGenerating(deps, "main");
    await tick();
    assert.equal(await state().sendChatMessage("不会确认的指令", "queue"), true);
    assert.equal(state().pendingQueue.length, 1);

    // The host keeps reporting an empty inbox: the prompt ran as a steer, was
    // removed elsewhere, or never landed. The row must not live forever.
    deps.client.setSessionQueue("main", sequenced(inboxOf()));
    const key = state().pendingQueue[0].rpcId;
    // Rewind the arrival stamp instead of waiting 15 real seconds.
    state().pendingQueueAt = { [key]: Date.now() - 20_000 };
    await state().refreshSessionMetrics();
    assert.deepEqual(state().pendingQueue, []);
    // And it stays gone across further empty polls.
    await state().refreshSessionMetrics();
    assert.deepEqual(state().pendingQueue, []);
  } finally {
    state().dispose();
  }
});

test("an accepted send stays visible while the queue projection is unavailable", async () => {
  const { deps, state } = await fixture();
  try {
    markGenerating(deps, "main");
    await tick();
    assert.equal(await state().sendChatMessage("投影不可见时的指令", "queue"), true);
    // Cold/unattached projection: no `inbox` key. The user's own accepted send is
    // the one thing we know, so it stays (dimmed, unconfirmed) inside its window.
    deps.client.setSessionQueue("main", null);
    await state().refreshSessionMetrics();
    assert.deepEqual(state().chat.queue, { status: "unknown", reason: "absent" });
    assert.equal(state().pendingQueue.length, 1);
  } finally {
    state().dispose();
  }
});
