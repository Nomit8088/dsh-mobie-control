/** Queue store regressions: tool-only busy turns, scoped writes and action lifetime. */
import test from "node:test";
import assert from "node:assert/strict";
import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";
import { createChatReducer } from "../src/chat/index.ts";
import { toolCall } from "../../../tools/reducer-fixtures/build.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const sequenced = (messages = []) => ({ kind: "sequenced", asOfSeq: 10, values: { inbox: { "next-turn": messages, "next-step": [] } } });
const queued = (id, text, rpcId) => ({ id, text, target: "next-turn", rpcId });
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function fixture(options = {}) {
  const deps = createFakeDeps({ sessions: [makeFakeSession({ sessionId: "main" }), makeFakeSession({ sessionId: "other" })], ...options });
  deps.createChatReducer = createChatReducer;
  const store = createAppStore(deps);
  const state = () => store.getState();
  await state().init();
  await tick();
  await state().openSession("main");
  return { deps, store, state };
}
function assertQueueCleared(state) {
  assert.deepEqual(state.pendingQueue, []);
  assert.deepEqual(state.pendingQueueAt, {});
  assert.equal(state.queueBusy, null);
  assert.equal(state.queueAction, null);
  assert.equal(state.queueError, undefined);
}

test("a queued send during tool execution is remembered without an assistant stream", async () => {
  const { deps, state } = await fixture();
  try {
    deps.client.emitEvent("main", toolCall(3, Date.now(), { callId: "tool-running", name: "pwsh" }));
    assert.equal(state().chat.streaming, undefined);
    assert.ok(state().chat.items.some((item) => item.kind === "tool" && item.status === "running"));
    assert.equal(await state().sendChatMessage("工具执行中追加", "queue"), true);
    assert.deepEqual(state().pendingQueue.map((row) => row.text), ["工具执行中追加"]);
  } finally { state().dispose(); }
});

test("opening and closing sessions clear pending queue and action state even with no pending rows", async () => {
  const { store, state } = await fixture();
  try {
    store.setState({
      pendingQueue: [queued("local:old", "旧会话待确认", "old")], pendingQueueAt: { old: Date.now() },
      queueBusy: "old-item", queueAction: "remove", queueError: "旧错误",
    });
    const opening = state().openSession("other");
    assertQueueCleared(state());
    await opening;
    assert.equal(state().activeSessionId, "other");
    assertQueueCleared(state());
    // Clearing actions must not depend on an optimistic row being present.
    store.setState({ pendingQueue: [], pendingQueueAt: {}, queueBusy: "m2", queueAction: "steer", queueError: "旧错误" });
    const closing = state().closeSession();
    assertQueueCleared(state());
    await closing;
    assert.equal(state().activeSessionId, null);
    assertQueueCleared(state());
  } finally { state().dispose(); }
});

for (const action of ["remove", "steer"]) {
  test(`${action} keeps action state through projection refresh and admits only one mutation`, async () => {
    const { deps, state } = await fixture();
    const update = deferred(), reading = deferred(), enteredRead = deferred();
    let mutations = 0;
    deps.client.updateSessionQueue = (args) => {
      mutations += 1;
      assert.deepEqual(args, { sessionId: "main", itemId: "m1", action: { kind: action } });
      return update.promise;
    };
    deps.client.sessionProjections = () => { enteredRead.resolve(); return reading.promise; };
    try {
      const first = action === "remove" ? state().removeQueuedMessage("m1") : state().steerQueuedMessage("m1");
      assert.equal(state().queueBusy, "m1");
      assert.equal(state().queueAction, action);
      assert.equal(await state().removeQueuedMessage("m2"), false);
      assert.equal(await state().steerQueuedMessage("m2"), false);
      update.resolve({ accepted: true });
      await enteredRead.promise;
      assert.equal(state().queueBusy, "m1");
      assert.equal(state().queueAction, action);
      reading.resolve(sequenced());
      assert.equal(await first, true);
      assert.equal(mutations, 1);
      assert.equal(state().queueBusy, null);
      assert.equal(state().queueAction, null);
      assert.deepEqual(state().chat.queue, { status: "ready", items: [] });
      assert.equal(state().toast.text, action === "remove" ? "已取消排队" : "已提交立即发送");
      assert.equal(deps.client.calls.some((call) => call.method === "stopSession" || call.method === "sendMessage"), false);
    } finally {
      update.resolve({ accepted: true }); reading.resolve(sequenced()); state().dispose();
    }
  });
}

for (const transition of ["session", "reopen", "connection", "host"]) {
  for (const result of ["accepted", "failure", "stale-item"]) {
    test(`an old ${result} result cannot overwrite a new queue action after ${transition} changes`, async () => {
      const secondHost = makeFakeHost({ hostId: "h_fedcba9876543210fedcba9876543210" });
      const { deps, store, state } = await fixture({ hosts: [makeFakeHost(), secondHost] });
      const old = deferred(), current = deferred();
      let calls = 0;
      deps.client.updateSessionQueue = () => (++calls === 1 ? old.promise : current.promise);
      try {
        const oldAction = state().removeQueuedMessage("old-item");
        assert.equal(state().queueAction, "remove");
        if (transition === "session") await state().openSession("other");
        else if (transition === "reopen") { await state().closeSession(); await state().openSession("main"); }
        else if (transition === "connection") {
          deps.client.emitPhase({ kind: "ready", generation: state().phase.generation + 1, hostBootId: "boot-1", since: Date.now() });
          await tick();
        } else { await state().selectHost(secondHost.hostId); await state().openSession("main"); }
        assertQueueCleared(state());
        store.setState({ pendingQueue: [queued("local:new", "新消息", "new")], pendingQueueAt: { new: Date.now() }, queueError: "新错误" });
        const newAction = state().steerQueuedMessage("new-item");
        assert.equal(state().queueBusy, "new-item");
        assert.equal(state().queueAction, "steer");
        const projectionReads = deps.client.calls.filter((call) => call.method === "sessionProjections").length;
        const newToast = state().toast;
        if (result === "accepted") old.resolve({ accepted: true });
        else old.reject(Object.assign(new Error("old failure"), { code: result === "stale-item" ? "session/queue-item-not-found" : "internal/upstream-error" }));
        assert.equal(await oldAction, false);
        assert.equal(state().queueBusy, "new-item");
        assert.equal(state().queueAction, "steer");
        assert.equal(state().queueError, undefined);
        assert.deepEqual(state().pendingQueue.map((row) => row.rpcId), ["new"]);
        assert.equal(state().toast, newToast);
        assert.equal(deps.client.calls.filter((call) => call.method === "sessionProjections").length, projectionReads);
        current.resolve({ accepted: true });
        assert.equal(await newAction, true);
        assert.equal(calls, 2);
        assert.equal(state().queueBusy, null);
        assert.equal(state().queueAction, null);
      } finally {
        old.resolve({ accepted: true }); current.resolve({ accepted: true }); state().dispose();
      }
    });
  }
}

test("switching sessions during queue refresh cannot release a new operation", async () => {
  const { deps, state } = await fixture();
  const read = deferred(), enteredRead = deferred(), newUpdate = deferred();
  const originalRead = deps.client.sessionProjections.bind(deps.client);
  deps.client.sessionProjections = (sessionId) => {
    if (sessionId === "main") { enteredRead.resolve(); return read.promise; }
    return originalRead(sessionId);
  };
  try {
    const oldAction = state().removeQueuedMessage("old-item");
    await enteredRead.promise;
    await state().openSession("other");
    deps.client.updateSessionQueue = () => newUpdate.promise;
    const newAction = state().steerQueuedMessage("new-item");
    const newToast = state().toast;
    read.reject(new Error("old projection failed"));
    assert.equal(await oldAction, false);
    assert.equal(state().queueBusy, "new-item");
    assert.equal(state().queueAction, "steer");
    assert.equal(state().queueError, undefined);
    assert.equal(state().toast, newToast);
    newUpdate.resolve({ accepted: true });
    assert.equal(await newAction, true);
  } finally {
    read.resolve(sequenced()); newUpdate.resolve({ accepted: true }); state().dispose();
  }
});

test("a mutation reads fresh queue state despite an older metrics poll in flight", async () => {
  const { deps, state } = await fixture();
  const message = { id: "m1", role: "user", content: [{ type: "text", text: "排队内容" }], source: { kind: "user" } };
  const before = sequenced([message]);
  const after = { ...sequenced(), asOfSeq: 11 };
  const oldPoll = deferred();
  try {
    deps.client.setSessionQueue("main", before);
    await state().refreshSessionMetrics();
    assert.equal(state().chat.queue.items.length, 1);
    let reads = 0;
    deps.client.sessionProjections = () => (++reads === 1 ? oldPoll.promise : Promise.resolve(after));
    const metrics = state().refreshSessionMetrics();
    assert.equal(await state().removeQueuedMessage("m1"), true);
    assert.equal(reads, 2);
    assert.deepEqual(state().chat.queue, { status: "ready", items: [] });
    assert.equal(state().queueBusy, null);
    assert.equal(state().queueAction, null);
    oldPoll.resolve(before);
    await metrics;
    // The older poll cannot put an accepted cancellation back on the screen.
    assert.deepEqual(state().chat.queue, { status: "ready", items: [] });
  } finally { oldPoll.resolve(before); state().dispose(); }
});

test("a failed post-write refresh reports uncertainty without replaying the mutation", async () => {
  const { deps, state } = await fixture();
  let updates = 0;
  deps.client.updateSessionQueue = async () => { updates += 1; return { accepted: true }; };
  deps.client.sessionProjections = async () => { throw new Error("projection offline"); };
  try {
    assert.equal(await state().steerQueuedMessage("m1"), true);
    assert.equal(updates, 1);
    assert.equal(state().queueBusy, null);
    assert.equal(state().queueAction, null);
    assert.match(state().queueError, /刷新失败.*确认结果/);
    assert.equal(state().toast.text, "已提交立即发送");
    await tick();
    assert.equal(updates, 1);
  } finally { state().dispose(); }
});

test("an old accepted send does not create a pending queue row in the next session", async () => {
  const { deps, state } = await fixture();
  const send = deferred();
  deps.client.sendMessage = () => send.promise;
  try {
    deps.client.emitEvent("main", toolCall(3, Date.now(), { callId: "tool-main" }));
    const oldSend = state().sendChatMessage("旧会话消息", "queue");
    await state().openSession("other");
    deps.client.emitEvent("other", toolCall(3, Date.now(), { callId: "tool-other" }));
    send.resolve({ accepted: true });
    // The old computer may have accepted it, but the current composer must not
    // treat an obsolete session's result as its own successful send.
    assert.equal(await oldSend, false);
    assert.deepEqual(state().pendingQueue, []);
  } finally { send.resolve({ accepted: true }); state().dispose(); }
});
