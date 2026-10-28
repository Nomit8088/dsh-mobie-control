import test from "node:test";
import assert from "node:assert/strict";
import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeSession } from "../src/store/fake-client.ts";
import { createChatReducer } from "../src/chat/index.ts";
import { parseInboxProjection } from "../src/chat/queue.ts";
import { queueRows } from "../src/ui/codex/queue-view-model.ts";
const tick = () => new Promise(resolve => setImmediate(resolve));
const msg = (id, content) => ({ id, role: "user", content, source: { kind: "user" } });
const projection = (text = "原文", seq = 10) => ({ kind: "sequenced", asOfSeq: seq, values: { inbox: { "next-turn": [msg("m1", [{ type: "text", text }])], "next-step": [] } } });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
async function fixture() {
  const deps = createFakeDeps({ sessions: [makeFakeSession({ sessionId: "main" }), makeFakeSession({ sessionId: "other" })] });
  deps.createChatReducer = createChatReducer;
  const store = createAppStore(deps), state = () => store.getState();
  await state().init(); await tick(); await state().openSession("main");
  deps.client.setSessionQueue("main", projection()); await state().refreshSessionMetrics();
  return { deps, store, state };
}
test("only confirmed text-only content qualifies for queue editing", () => {
  const inbox = parseInboxProjection({ "next-step": [], "next-turn": [
    msg("text", [{ type: "text", text: "可编辑" }]),
    msg("file", [{ type: "text", text: "附件说明" }, { type: "file", attachment: { id: "a1" } }]),
    msg("bad", [{ type: "text", text: "文本" }, null]),
  ] });
  assert.equal(inbox.items[0].textOnly, true);
  assert.equal(inbox.items[1].textOnly, undefined);
  assert.equal(inbox.items[2].textOnly, undefined);
  assert.deepEqual(queueRows(inbox, [], { canMutate: true, busy: true, busyItemId: null }).map(row => row.canEdit), [true, false, false]);
});
test("queue edit uses original item id and waits for authoritative content", async () => {
  const { deps, state } = await fixture();
  const wait = deferred();
  const original = deps.client.updateSessionQueue.bind(deps.client);
  deps.client.updateSessionQueue = async args => { await wait.promise; return original(args); };
  try {
    const saving = state().editQueuedMessage("m1", "改后\n下一行");
    assert.equal(state().queueAction, "edit");
    assert.equal(state().queueBusy, "m1");
    assert.equal(state().chat.queue.items[0].text, "原文");
    assert.equal(await state().removeQueuedMessage("m1"), false);
    deps.client.setSessionQueue("main", projection("改后\n下一行", 11));
    wait.resolve();
    assert.equal(await saving, true);
    const writes = deps.client.calls.filter(row => row.method === "updateSessionQueue");
    assert.deepEqual(writes.map(row => row.args), [{ sessionId: "main", itemId: "m1", action: { kind: "edit", content: [{ type: "text", text: "改后\n下一行" }] } }]);
    assert.equal(state().chat.queue.items[0].text, "改后\n下一行");
    assert.equal(state().queueAction, null);
    assert.equal(state().toast.text, "已保存排队消息");
    assert.equal(deps.client.calls.some(row => row.method === "stopSession" || row.method === "sendMessage"), false);
  } finally { wait.resolve(); state().dispose(); }
});
test("empty, oversize, unconfirmed and mixed-content edits never reach the host", async () => {
  const { deps, state } = await fixture();
  try {
    assert.equal(await state().editQueuedMessage("m1", "  \n"), false);
    assert.equal(await state().editQueuedMessage("m1", "x".repeat(32001)), false);
    assert.equal(await state().editQueuedMessage("local:r1", "不允许"), false);
    deps.client.setSessionQueue("main", { ...projection(), asOfSeq: 11, values: { inbox: { "next-step": [], "next-turn": [msg("m1", [{ type: "text", text: "附件" }, { type: "image", attachment: {} }])] } } });
    await state().refreshSessionMetrics();
    assert.equal(await state().editQueuedMessage("m1", "不能丢附件"), false);
    assert.equal(deps.client.calls.filter(row => row.method === "updateSessionQueue").length, 0);
  } finally { state().dispose(); }
});
test("edit failure keeps authority unchanged and old failures cannot affect the next session", async () => {
  const { deps, state } = await fixture();
  const wait = deferred();
  try {
    deps.client.setFailSessionQueue(new Error("host rejected"));
    assert.equal(await state().editQueuedMessage("m1", "失败文本"), false);
    assert.equal(state().chat.queue.items[0].text, "原文");
    assert.match(state().queueError, /host rejected/);
    deps.client.updateSessionQueue = () => wait.promise;
    const old = state().editQueuedMessage("m1", "旧编辑");
    await state().openSession("other");
    const toast = state().toast;
    wait.reject(new Error("old edit failed"));
    assert.equal(await old, false);
    assert.equal(state().queueError, undefined);
    assert.equal(state().queueAction, null);
    assert.equal(state().toast, toast);
  } finally { wait.resolve(); state().dispose(); }
});
