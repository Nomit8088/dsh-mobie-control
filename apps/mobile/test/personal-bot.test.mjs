import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { parsePersonalRpc, PERSONAL_METHODS } from "@dsh-mobile/protocol";
import { PersonalBot, pendingBotCount } from "../src/personal/bot/bot.ts";
import { renderBot } from "./personal-bot-render.mjs";

const bytes = n => randomBytes(n).toString("base64url");
const thread = id => ({ threadId: id, title: id, isMain: id === "main", pinned: false, archived: false,
  messageCount: 1, lastMessageAt: 1, createdAt: 1, updatedAt: 1 });
const message = (id, text = id) => ({ messageId: id, role: "assistant", turnId: id, text, createdAt: 1 });
const options = { modelCatalog: ["local/test", "local/other"], selectedModel: "local/test", modelEfforts: {},
  selectedReasoningEffort: null, imageModels: [], attachmentMimeTypes: [] };
const delta = (seq, value, threadId = "main") => ({ t: "bot/turn/delta", seq, at: 100, kind: "text", delta: value, threadId, turnId: "turn1" });
const terminal = (requestId, seq = 2) => ({ t: "bot/turn/terminal", requestId, turnId: "turn1", threadId: "main", seq,
  status: "completed", text: "controlled answer", assistantMessageId: "a1", finishedAt: 101 });

function fixture() {
  const calls = [], writes = [], store = new Map();
  const binding = { kind: "bot", keyRef: "1".repeat(32), grantRev: 1, bindingId: bytes(16), name: "本地 Bot", targetId: bytes(16),
    signKey: bytes(32), pin: bytes(32), scopeHash: bytes(32), deviceKey: bytes(32), endpoint: "wss://192.168.1.2:5000/personal/pair/v1" };
  const context = { kind: "bot", targetId: binding.targetId, ownerRef: bytes(16), botId: "myBot", activeThreadId: "main",
    definitionRev: 1, policyRev: 1, features: { turnStatus: true, threadsSummary: true, modelOptions: true, recentHistory: true },
    limits: { maxFrameBytes: 65536 } };
  const native = {
    getPersonalBinding: async () => JSON.stringify(binding), randomBytes: async n => bytes(n),
    personalStorageGet: async (ref, key) => store.get(`${ref}/${key}`) ?? null,
    personalStorageSet: async (ref, key, value) => { store.set(`${ref}/${key}`, value); },
  };
  const replies = {
    "bot/thread/list": () => ({ threads: [thread("second"), thread("main")] }),
    "bot/history": ({ threadId }) => ({ threadId, items: [message(threadId)], hasMore: false, nextCursor: null }),
    "bot/model/options": () => options,
    "bot/turn/send": ({ requestId, threadId }) => ({ requestId, threadId, turnId: "turn1", status: "started", model: "local/test" }),
    "bot/turn/subscribe": ({ turnId }) => ({ subscribed: true, active: true, gap: false, turnId, lastSeq: 0, replayed: 0 }),
    "bot/turn/status": ({ requestId }) => ({ requestId, status: "unknown" }),
    "personal/operation/get": ({ operationId }) => ({ operationId, status: "unknown" }),
    "bot/thread/create": () => ({ thread: thread("created") }),
    "bot/model/set": ({ model }) => ({ model }),
  };
  const caps = new Set(PERSONAL_METHODS.bot);
  const client = { native, binding, context, connectionId: bytes(16), supports: m => caps.has(m), check() {},
    async read(method, args) { calls.push({ method, args }); return replies[method](args); },
    async dispatch(req) {
      assert.ok(parsePersonalRpc(req, "bot"));
      const saved = store.get(`${binding.keyRef}/bot-operations`);
      assert.ok(saved?.includes(req.operationId));
      writes.push(req);
      return replies[req.method](req.args);
    } };
  return { client, native, caps, context, binding, store, calls, writes, replies, bot: new PersonalBot(client) };
}

test("B01 selects only the authenticated thread, buffers pre-ack text and accepts one matching terminal", async () => {
  const f = fixture();
  await f.bot.load();
  assert.equal(f.bot.getSnapshot().threadId, "main");
  assert.equal(f.calls.find(r => r.method === "bot/history").args.order, "recent");
  const accepted = f.replies["bot/turn/send"];
  f.replies["bot/turn/send"] = args => { f.bot.receive(delta(1, "visible")); return accepted(args); };
  const row = await f.bot.send("private prompt");
  assert.equal(row.status, "running");
  assert.equal(f.writes[0].args.requestId, row.operationId);
  f.bot.receive(delta(1, "duplicate"));
  f.bot.receive(delta(2, "foreign", "second"));
  f.bot.receive(terminal("0".repeat(32)));
  assert.equal(f.bot.getSnapshot().stream.text, "visible");
  assert.equal(f.bot.pendingCount(), 1);
  f.bot.receive(terminal(row.operationId));
  await tick();
  assert.equal(f.bot.pendingCount(), 0);
  assert.equal(f.bot.getSnapshot().messages.at(-1).text, "controlled answer");
  assert.equal(f.bot.getSnapshot().usage, undefined);
  assert.doesNotMatch([...f.store.values()].join(""), /private prompt|controlled answer/);
  assert.equal(f.writes.length, 1);
});

test("B02 missing capabilities, unapproved model and a changed catalog cannot trigger a write", async () => {
  const f = fixture();
  f.caps.delete("bot/model/set");
  await f.bot.load();
  await assert.rejects(f.bot.setModel("local/other"));
  f.caps.add("bot/model/set");
  await assert.rejects(f.bot.setModel("hidden"));
  f.replies["bot/model/options"] = () => ({ ...options, modelCatalog: ["local/test"] });
  await assert.rejects(f.bot.setModel("local/other"));
  f.caps.delete("bot/turn/status");
  await assert.rejects(f.bot.send("no evidence"));
  await assert.rejects(f.bot.createThread("blocked"));
  assert.equal(f.writes.length, 0);
});

test("B03 lost reply persists the original id and never duplicates a turn after restart or missing evidence", async () => {
  const f = fixture();
  f.replies["bot/turn/send"] = () => { throw new Error("closed"); };
  await f.bot.load();
  const old = await f.bot.send("not persisted");
  assert.equal(old.status, "unknown");
  f.bot.dispose();
  assert.equal(await pendingBotCount(f.native, f.binding.keyRef), 1);
  const next = new PersonalBot({ ...f.client, connectionId: bytes(16) });
  await next.load();
  const queried = f.calls.find(x => x.method === "bot/turn/status");
  assert.deepEqual(queried.args, { requestId: old.operationId, threadId: "main" });
  await assert.rejects(next.send("not persisted"));
  f.replies["bot/turn/status"] = () => ({ requestId: "different", status: "completed", turnId: "forged" });
  await next.recover();
  assert.equal(next.pendingCount(), 1);
  f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "completed", turnId: "turn1" });
  await next.recover();
  assert.equal(next.pendingCount(), 0);
  assert.equal(f.writes.length, 1);
});

test("X02 two Bot screens sharing a binding cannot both reserve the same pending action", async () => {
  for (const [method, action] of [
    ["bot/turn/send", bot => bot.send("same")], ["bot/thread/create", bot => bot.createThread("same")],
    ["bot/model/set", bot => bot.setModel("local/other")],
  ]) {
    const f = fixture();
    const other = new PersonalBot({ ...f.client, connectionId: bytes(16) });
    await Promise.all([f.bot.load(), other.load()]);
    f.replies[method] = () => { throw new Error("lost"); };
    const attempts = await Promise.allSettled([action(f.bot), action(other)]);
    assert.equal(f.writes.length, 1, method);
    assert.equal(attempts.filter(a => a.status === "fulfilled").length, 1);
    assert.match(attempts.find(a => a.status === "rejected").reason.message, /operation\/conflict/);
    for (const bot of [f.bot, other]) {
      assert.equal(bot.pendingCount(), 1);
      assert.equal(bot.getSnapshot().operations[0].operationId, f.writes[0].operationId);
      assert.equal(bot.canWrite(method), false);
      await bot.recover();
    }
    assert.equal(f.writes.length, 1);
    assert.equal(await pendingBotCount(f.native, f.binding.keyRef), 1);
  }
});

test("B02 a pending model selection blocks a stale Bot send but independent threads remain usable", async () => {
  const f = fixture();
  const other = new PersonalBot({ ...f.client, connectionId: bytes(16) });
  await Promise.all([f.bot.load(), other.load("second")]);
  f.replies["bot/turn/send"] = f.replies["bot/model/set"] = () => { throw new Error("lost"); };
  await f.bot.send("first");
  await other.send("second");
  await f.bot.setModel("local/other");
  await other.open("main");
  assert.equal(other.pendingCount(), 3);
  const g = fixture();
  const stale = new PersonalBot({ ...g.client, connectionId: bytes(16) });
  await Promise.all([g.bot.load(), stale.load("second")]);
  g.replies["bot/model/set"] = f.replies["bot/model/set"];
  await g.bot.setModel("local/other");
  await assert.rejects(stale.send("blocked"), /operation\/conflict/);
  assert.deepEqual(g.writes.map(w => w.method), ["bot/model/set"]);
  assert.equal(stale.canWrite("bot/turn/send"), false);
});

test("X01 reopening a Bot topic invalidates its old input even between reservation and dispatch", async () => {
  const f = fixture();
  await f.bot.load();
  const original = f.bot.getSnapshot().subscriptionKey;
  let switched;
  const unsubscribe = f.bot.subscribe(() => {
    if (!f.bot.pendingCount()) return;
    unsubscribe();
    switched = f.bot.open("main");
  });
  const result = await f.bot.send("old input");
  await switched;
  await tick();
  assert.equal(f.writes.length, 0);
  assert.equal(result.status, "not_dispatched");
  assert.notEqual(f.bot.getSnapshot().subscriptionKey, original);
  assert.equal(f.bot.pendingCount(), 0);
  assert.equal(await pendingBotCount(f.native, f.binding.keyRef), 0);
});

test("X02 Bot reservation readback faults never dispatch or strand the original action after restart", async () => {
  for (const action of [bot => bot.send("private draft", assert.fail), bot => bot.createThread("private title"), bot => bot.setModel("local/other")]) {
    for (const fault of ["set", "read"]) {
      const f = fixture();
      await f.bot.load();
      const { personalStorageSet: set, personalStorageGet: get } = f.native;
      f.native.personalStorageSet = async (...args) => {
        await set(...args);
        f.native.personalStorageSet = set;
        if (fault === "set") throw Error("lost storage acknowledgement");
        f.native.personalStorageGet = async () => { f.native.personalStorageGet = get; throw Error("locked"); };
      };
      const result = await action(f.bot);
      assert.equal(result.status, "not_dispatched");
      assert.equal(f.bot.pendingCount(), 0);
      assert.equal(f.bot.getSnapshot().operations[0].status, "not_dispatched");
      f.bot.dispose();
      const next = new PersonalBot({ ...f.client, connectionId: bytes(16) });
      await next.load();
      assert.deepEqual(next.getSnapshot().operations, [result]);
      assert.equal(next.canWrite(result.method), true);
      assert.equal(f.calls.filter(c => ["bot/turn/status", "personal/operation/get"].includes(c.method)).length, 0);
      assert.equal(f.writes.length, 0);
      assert.doesNotMatch([...f.store.values()].join(""), /private draft|private title|local\/other/);
    }
  }
});

test("P04 a Bot grant change during a confirmation read cannot rewrite the original grant's journal", async () => {
  const f = fixture();
  await f.bot.load();
  const { personalStorageSet: set, personalStorageGet: get } = f.native;
  let writes = 0;
  f.native.personalStorageSet = async (...args) => {
    await set(...args); writes++;
    f.native.personalStorageGet = async (...args) => {
      const raw = await get(...args);
      f.binding.grantRev++;
      f.native.personalStorageGet = get;
      return raw;
    };
    throw Error("storage/unavailable");
  };
  await assert.rejects(f.bot.send("private"), /permission\/denied/);
  assert.equal(writes, 1);
  assert.equal(f.writes.length, 0);
  const [old] = JSON.parse(await get(f.binding.keyRef, "bot-operations")).rows;
  assert.deepEqual([old.grantRev, old.status], [1, "unknown"]);
  const next = new PersonalBot({ ...f.client, connectionId: bytes(16) });
  await next.load();
  assert.deepEqual(next.getSnapshot().operations, []);
  assert.equal(f.calls.filter(r => r.method === "bot/turn/status").length, 0);
});

test("X02 a Bot model receipt committed before storage failure remains completed with one dispatch", async () => {
  const f = fixture();
  await f.bot.load();
  const set = f.native.personalStorageSet;
  let writes = 0;
  f.native.personalStorageSet = async (...args) => {
    await set(...args);
    if (++writes === 2) throw Error("lost acknowledgement");
  };
  const row = await f.bot.setModel("local/other");
  assert.equal(row.status, "completed");
  assert.equal(f.bot.getSnapshot().models.selectedModel, "local/other");
  assert.equal(writes, 2);
  assert.equal(f.writes.length, 1);
});

test("B03 a Bot receipt storage fault retains the reserved id and recovery never replays it", async () => {
  const f = fixture();
  await f.bot.load();
  const store = f.native.personalStorageSet;
  let held;
  f.native.personalStorageSet = async (...args) => {
    if (f.writes.length) throw new Error("storage/unavailable");
    return store(...args);
  };
  await assert.rejects(f.bot.send("original", id => { held = id; }), /storage\/unavailable/);
  assert.equal(held, f.writes[0].operationId);
  assert.equal(f.bot.pendingCount(), 1);
  f.native.personalStorageSet = store;
  f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "completed", turnId: "turn1" });
  await f.bot.recover();
  assert.equal(f.bot.getSnapshot().operations[0].status, "completed");
  assert.deepEqual(f.calls.filter(c => c.method === "bot/turn/status").map(c => c.args.requestId), [held]);
  assert.equal(f.writes.length, 1);
});

test("B03 real Bot view holds the original draft across receipt faults and releases it only on proven non-dispatch", async () => {
  for (const status of ["completed", "not_dispatched"]) {
    const f = fixture();
    await f.bot.load();
    const { field, render } = renderBot(f.bot);
    const store = f.native.personalStorageSet;
    f.native.personalStorageSet = async (...args) => {
      if (f.writes.length) throw new Error("storage/unavailable");
      return store(...args);
    };
    field("输入消息").onChangeText("private draft");
    const oldSend = field("发送").onPress;
    oldSend(); await tick();
    assert.match(JSON.stringify(render()), /无法保存或核实/);
    assert.equal(field("发送"), undefined);
    f.native.personalStorageSet = store;
    field("核对 1 项原操作").onPress(); await tick();
    assert.equal(field("发送"), undefined);
    f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status, turnId: "turn1" });
    field("核对 1 项原操作").onPress(); await tick();
    render();
    assert.equal(field("输入消息").value, status === "not_dispatched" ? "private draft" : "");
    oldSend(); await tick();
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.calls.filter(c => c.method === "bot/turn/status").map(c => c.args.requestId),
      [f.writes[0].operationId, f.writes[0].operationId]);
    assert.doesNotMatch([...f.store.values()].join(""), /private draft/);
  }
});

test("B03 seq gaps read back the original turn and history without applying partial text or resending", async () => {
  const f = fixture();
  await f.bot.load();
  await f.bot.send("once");
  f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "running", turnId: "turn1" });
  f.replies["bot/turn/subscribe"] = () => ({ subscribed: true, active: true, turnId: "turn1", gap: true, replayed: 0, lastSeq: 9 });
  f.bot.receive(delta(3, "gap text"));
  await tick(); await tick();
  assert.ok(f.calls.some(x => x.method === "bot/turn/status"));
  assert.ok(f.calls.filter(x => x.method === "bot/history").length >= 2);
  assert.ok(!JSON.stringify(f.bot.getSnapshot()).includes("gap text"));
  assert.equal(f.bot.pendingCount(), 1);
  assert.equal(f.writes.length, 1);
});

test("B03 a terminal after an unreplayable active gap only triggers a fresh lookup and history read", async () => {
  for (const during of [false, true]) {
    const f = fixture();
    await f.bot.load();
    const row = await f.bot.send("once");
    let finished = false;
    const finish = () => {
      finished = true;
      f.bot.receive(terminal(row.operationId, 302));
      f.bot.receive(terminal(row.operationId, 302));
    };
    f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: finished ? "completed" : "running", turnId: "turn1" });
    f.replies["bot/turn/subscribe"] = () => ({ subscribed: true, active: true, turnId: "turn1", gap: true, replayed: 0, lastSeq: 300 });
    f.replies["bot/history"] = ({ threadId }) => {
      const items = [message(finished ? "durable" : "earlier")];
      if (during && !finished) finish();
      return { threadId, items, hasMore: false, nextCursor: null };
    };
    f.bot.receive(delta(300, "partial"));
    await tick();
    if (!during) {
      f.bot.receive(terminal("0".repeat(32), 302));
      f.bot.receive({ ...terminal(row.operationId, 302), turnId: "wrong" });
      f.bot.receive({ ...terminal(row.operationId, 302), threadId: "second" });
      f.bot.receive(delta(301, "partial"));
      assert.equal(f.bot.pendingCount(), 1);
      assert.equal(f.calls.filter(c => c.method === "bot/turn/status").length, 2);
      finish();
    }
    await tick();
    assert.equal(f.bot.pendingCount(), 0);
    assert.equal(f.bot.getSnapshot().operations[0].status, "completed");
    assert.deepEqual(f.bot.getSnapshot().messages.map(m => m.text), ["durable"]);
    assert.equal(f.calls.filter(c => c.method === "bot/turn/status").length, 3);
    assert.equal(f.writes.length, 1);
  }
});

test("B03 a gap terminal cannot manufacture success, cross topics or revive an old subscription", async () => {
  for (const switched of [false, true]) {
    const f = fixture();
    await f.bot.load();
    const row = await f.bot.send("once");
    f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "running", turnId: "turn1" });
    f.replies["bot/turn/subscribe"] = () => ({ subscribed: true, active: true, turnId: "turn1", gap: true, replayed: 0, lastSeq: 300 });
    f.bot.receive(delta(300, "partial"));
    await tick();
    if (switched) await f.bot.open("second");
    const before = f.calls.length;
    f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "unknown" });
    f.bot.receive(terminal(row.operationId, 300));
    assert.equal(f.calls.length, before);
    f.bot.receive(terminal(row.operationId, 302));
    await tick();
    assert.equal(f.bot.pendingCount(), 1);
    assert.equal(f.bot.getSnapshot().operations[0].status, switched ? "running" : "unknown");
    assert.deepEqual(f.bot.getSnapshot().messages.map(m => m.text), [switched ? "second" : "main"]);
    assert.deepEqual(f.calls.slice(before).map(c => c.method), switched ? [] : ["bot/turn/status", "bot/history"]);
    assert.equal(f.writes.length, 1);
  }
});

test("B02 late pages and events cannot alter another thread or a revoked connection", async () => {
  const f = fixture();
  await f.bot.load();
  let release;
  const history = f.replies["bot/history"];
  f.replies["bot/history"] = args => args.threadId === "second" ? new Promise(resolve => { release = () => resolve(history(args)); }) : history(args);
  const old = f.bot.open("second");
  await tick();
  await f.bot.open("main");
  release(); await old.catch(() => {});
  assert.deepEqual(f.bot.getSnapshot().messages.map(m => m.text), ["main"]);
  f.bot.dispose();
  f.bot.receive(delta(1, "late"));
  assert.deepEqual(f.bot.getSnapshot().messages, []);
  await assert.rejects(f.bot.send("revoked"));
  assert.equal(f.writes.length, 0);
});

test("B04 model changes and new threads require exact receipts and an operation record before dispatch", async () => {
  const f = fixture();
  await f.bot.load();
  assert.equal((await f.bot.setModel("local/other")).status, "completed");
  assert.equal(f.bot.getSnapshot().models.selectedModel, "local/other");
  assert.equal((await f.bot.createThread("new")).status, "completed");
  assert.equal(f.bot.getSnapshot().threadId, "created");
  f.replies["bot/model/options"] = () => ({ ...options, selectedModel: "local/other" });
  f.native.personalStorageSet = async () => {};
  await assert.rejects(f.bot.send("unstored"), /storage\/unavailable/);
  assert.deepEqual(f.writes.map(r => r.method), ["bot/model/set", "bot/thread/create"]);
  assert.ok(f.calls.every(r => !/memory|tool|dispatch|search|connector|schedule|approval|platform/.test(r.method)));
});

test("B03 paginates the negotiated direction and rejects cursors that cannot advance", async () => {
  for (const recent of [false, true]) {
    const f = fixture();
    f.context.features.recentHistory = recent;
    f.replies["bot/history"] = ({ threadId, cursor, order }) => {
      assert.equal(order, recent ? "recent" : undefined);
      return { threadId, items: [message(!!cursor === recent ? "first" : "last")], nextCursor: cursor ? null : "cursor", hasMore: !cursor };
    };
    await f.bot.load();
    await f.bot.older();
    assert.deepEqual(f.bot.getSnapshot().messages.map(m => m.text), ["first", "last"]);
    f.replies["bot/history"] = ({ threadId }) => ({ threadId, items: [], nextCursor: "more", hasMore: true });
    await assert.rejects(f.bot.open("main"));
  }
});

test("B02 a changed or removed active model stops the next message without losing history", async () => {
  const f = fixture();
  await f.bot.load();
  f.replies["bot/model/options"] = () => ({ ...options, modelCatalog: ["local/other"], selectedModel: null });
  await assert.rejects(f.bot.send("do not substitute"));
  assert.equal(f.bot.getSnapshot().models.selectedModel, null);
  assert.equal(f.bot.canWrite("bot/turn/send"), false);
  assert.equal(f.bot.getSnapshot().messages.length, 1);
  assert.equal(f.writes.length, 0);
});

test("B02 changed selection requires explicit refresh, even if the catalog still allows both models", async () => {
  for (const atDispatch of [false, true]) {
    const f = fixture();
    await f.bot.load();
    const changed = { ...options, selectedModel: "local/other" };
    if (atDispatch) {
      f.replies["bot/turn/send"] = () => { throw new Error("turn/model-not-allowed"); };
      f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "not_dispatched" });
      assert.equal((await f.bot.send("stop")).status, "not_dispatched");
    } else {
      f.replies["bot/model/options"] = () => changed;
      await assert.rejects(f.bot.send("stop"), /turn\/model-not-allowed/);
    }
    assert.match(f.bot.getSnapshot().issue, /刷新模型/);
    await assert.rejects(f.bot.send("second tap"));
    const preview = Promise.withResolvers();
    f.replies["bot/model/options"] = () => preview.promise;
    const refresh = f.bot.refreshSettings();
    await assert.rejects(f.bot.refreshSettings());
    await assert.rejects(f.bot.send("before refresh"));
    preview.resolve(changed);
    await refresh;
    assert.equal(f.bot.getSnapshot().models.selectedModel, changed.selectedModel);
    assert.equal(f.bot.canWrite("bot/turn/send"), true);
    assert.equal(f.writes.length, Number(atDispatch));
  }
});

test("B02 chat-only phone cannot accept an external selection by refreshing topics or switching threads", async () => {
  const f = fixture();
  f.context.features.modelOptions = false;
  f.caps.delete("bot/model/options");
  f.caps.delete("bot/model/set");
  await f.bot.load();
  f.replies["bot/turn/send"] = () => { throw new Error("turn/model-not-allowed"); };
  f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "not_dispatched" });
  assert.equal((await f.bot.send("stop")).status, "not_dispatched");
  await f.bot.refreshSettings();
  await f.bot.open("second");
  assert.match(f.bot.getSnapshot().issue, /重新连接/);
  await assert.rejects(f.bot.send("stop again"));
  assert.equal(f.writes.length, 1);
  assert.equal(f.calls.some(c => c.method.startsWith("bot/model/")), false);
});

test("B03 an unconfirmed or mismatched turn after reconnect cannot resume stale output", async () => {
  for (const reply of [{ status: "unknown" }, { status: "completed", turnId: "wrong" }]) {
    const f = fixture();
    await f.bot.load();
    await f.bot.send("original");
    f.bot.dispose();
    f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, ...reply });
    const next = new PersonalBot({ ...f.client, connectionId: bytes(16) });
    await next.load();
    assert.equal(next.getSnapshot().operations[0].status, "unknown");
    assert.equal(next.getSnapshot().operations[0].resultId, "turn1");
    assert.equal(next.getSnapshot().stream, null);
    assert.equal(f.calls.filter(x => x.method === "bot/turn/subscribe").length, 0);
    assert.equal(f.writes.length, 1);
  }
});

test("B03 lost create receipt restores the title only for the original proven unsent operation", async () => {
  for (const status of ["completed", "not_dispatched"]) {
    const f = fixture();
    f.replies["bot/thread/create"] = () => { throw new Error("lost"); };
    await f.bot.load();
    const { field, render } = renderBot(f.bot);
    field("话题与设置").onPress();
    field("新话题标题").onChangeText("private title");
    const create = field("新建话题").onPress;
    create(); await tick();
    assert.equal(f.bot.pendingCount(), 1);
    assert.equal(field("新话题标题"), undefined);
    const [{ operationId, method, resourceId }] = f.bot.getSnapshot().operations;
    f.replies["personal/operation/get"] = () => ({ operationId, method, resourceId, status,
      ...(status === "completed" && { resultId: "created" }) });
    await f.bot.recover();
    render();
    create(); await tick();
    assert.equal(f.writes.length, 1);
    assert.equal(field("新话题标题").value, status === "completed" ? "" : "private title");
  }
});

test("B03 only matching personal operation evidence settles a lost thread or model receipt", async () => {
  for (const method of ["bot/thread/create", "bot/model/set"]) {
    const f = fixture();
    f.replies[method] = () => { throw new Error("lost"); };
    await f.bot.load();
    const create = method === "bot/thread/create";
    const row = await (create ? f.bot.createThread("new") : f.bot.setModel("local/other"));
    assert.equal(row.status, "unknown");
    const proof = { operationId: row.operationId, method, resourceId: "other", status: "completed", ...(create && { resultId: "created" }) };
    f.replies["personal/operation/get"] = () => proof;
    await f.bot.recover();
    assert.equal(f.bot.pendingCount(), 1);
    proof.resourceId = f.context.botId;
    f.replies["bot/thread/list"] = () => ({ threads: [thread("main"), thread("created")] });
    f.replies["bot/model/options"] = () => ({ ...options, selectedModel: "local/other" });
    await f.bot.recover();
    assert.equal(f.bot.pendingCount(), 0);
    assert.equal(f.bot.getSnapshot().threadId, "main");
    if (create) assert.equal(f.bot.getSnapshot().threads.at(-1).threadId, "created");
    else assert.equal(f.bot.getSnapshot().models.selectedModel, "local/other");
    assert.equal(f.writes.length, 1);
  }
});

test("B03 gaps without replay support reload history, a terminal unknown keeps its identity", async () => {
  const f = fixture();
  f.caps.delete("bot/turn/subscribe");
  await f.bot.load();
  f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "running", turnId: "turn1" });
  await f.bot.send("once");
  f.bot.receive(delta(2, "gap"));
  await tick();
  assert.ok(f.calls.filter(r => r.method === "bot/history").length >= 2);
  assert.equal(f.bot.getSnapshot().stream, null);
  const g = fixture();
  await g.bot.load();
  const row = await g.bot.send("once");
  const { text, assistantMessageId, ...event } = terminal(row.operationId, 1);
  g.bot.receive({ ...event, status: "unknown" });
  await tick();
  assert.equal(g.bot.getSnapshot().operations[0].status, "unknown");
  assert.equal(g.bot.getSnapshot().operations[0].resultId, "turn1");
});

test("B04 unnegotiated terminal fields and stale grants cannot display output or alert", async () => {
  const f = fixture(), shown = [];
  f.native.configurePersonalAlerts = async (_, __, mode) => mode;
  f.native.publishPersonalAlert = async (...args) => { shown.push(args); };
  await f.bot.load();
  await f.bot.alerts.configure("online");
  const row = await f.bot.send("once");
  const frame = terminal(row.operationId, 1);
  assert.throws(() => f.bot.receive({ ...frame, threadSuggestion: { title: "unapproved topic" } }));
  assert.throws(() => f.bot.receive({ ...frame, status: "failed" }));
  f.binding.grantRev++;
  assert.throws(() => f.bot.receive(frame));
  assert.equal(shown.length, 0);
  assert.ok(!JSON.stringify(f.bot.getSnapshot()).includes(frame.text));
  assert.equal(f.bot.pendingCount(), 1);
  const next = new PersonalBot({ ...f.client, connectionId: bytes(16) });
  await next.load();
  assert.equal(next.pendingCount(), 0);
  assert.equal(f.calls.filter(x => x.method === "bot/turn/status").length, 0);
});

test("B03 only a matching preflight receipt can prove a reserved turn was not dispatched", async () => {
  const f = fixture();
  await f.bot.load();
  const row = await f.bot.send("once");
  for (const turnId of [undefined, "wrong", row.resultId]) {
    f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "not_dispatched", ...(turnId && { turnId }) });
    await f.bot.recover();
    assert.equal(f.bot.getSnapshot().operations[0].status, turnId === row.resultId ? "not_dispatched" : "unknown");
  }
  assert.equal(f.bot.pendingCount(), 0);
  assert.equal(f.bot.canWrite("bot/turn/send"), true);
  assert.equal(f.writes.length, 1);
});

test("B03 full early replay accepts 256 ordered deltas plus its terminal only for the current request", async () => {
  const f = fixture();
  await f.bot.load();
  const row = await f.bot.send("once");
  f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "running", turnId: "turn1" });
  f.replies["bot/turn/subscribe"] = () => {
    for (let i = 1; i <= 256; i++) {
      f.bot.receive({ ...delta(i, "other"), turnId: "other" });
      f.bot.receive(delta(i, "a"));
    }
    f.bot.receive(terminal("0".repeat(32), 257));
    f.bot.receive(terminal(row.operationId, 257));
    return { subscribed: true, active: true, turnId: "turn1", gap: false, replayed: 256, lastSeq: 256 };
  };
  await f.bot.recover(); await tick();
  assert.equal(f.bot.pendingCount(), 0);
  assert.equal(f.bot.getSnapshot().messages.at(-1).text, "controlled answer");
  assert.equal(f.calls.filter(c => c.method === "bot/turn/status").length, 1);
  assert.equal(f.writes.length, 1);
});

test("B03 an early replay gap checks once more, stays bounded and only accepts durable history", async () => {
  for (const reason of ["sequence", "overflow", "size"]) {
    const f = fixture();
    await f.bot.load();
    const row = await f.bot.send("once");
    let reads = 0;
    f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: ++reads > 2 ? "completed" : "running", turnId: "turn1" });
    f.replies["bot/history"] = ({ threadId }) => ({ threadId, items: [message(reads > 2 ? "confirmed" : "prior")], hasMore: false, nextCursor: null });
    f.replies["bot/turn/subscribe"] = () => {
      if (reason === "sequence") f.bot.receive(delta(2, "fragment"));
      else if (reason === "overflow") for (let i = 1; i <= 270; i++) f.bot.receive(delta(i, "fragment"));
      else for (let i = 1; i <= 18; i++) f.bot.receive(delta(i, "x".repeat(60000)));
      return { subscribed: true, active: true, turnId: "turn1", gap: false, replayed: 2, lastSeq: 2 };
    };
    await f.bot.recover(); await tick();
    assert.equal(reads, 2, reason);
    assert.equal(f.bot.getSnapshot().stream, null);
    assert.equal(f.bot.pendingCount(), 1);
    assert.deepEqual(f.bot.getSnapshot().messages.map(m => m.text), ["prior"]);
    f.bot.receive(terminal("0".repeat(32), 280));
    assert.equal(reads, 2);
    f.bot.receive(terminal(row.operationId, 280));
    f.bot.receive(terminal(row.operationId, 280));
    await tick();
    assert.equal(reads, 3);
    assert.equal(f.bot.pendingCount(), 0);
    assert.deepEqual(f.bot.getSnapshot().messages.map(m => m.text), ["confirmed"]);
    assert.equal(f.calls.filter(c => c.method === "bot/turn/subscribe").length, 1);
    assert.equal(f.writes.length, 1);
  }
});

test("B03 a pre-ack overflow cannot use a buffered terminal to manufacture completion", async () => {
  const f = fixture();
  await f.bot.load();
  const reply = f.replies["bot/turn/send"];
  f.replies["bot/turn/send"] = args => {
    for (let i = 1; i <= 300; i++) f.bot.receive(delta(i, "fragment"));
    f.bot.receive(terminal(args.requestId, 301));
    return reply(args);
  };
  const row = await f.bot.send("once"); await tick();
  assert.equal(f.bot.getSnapshot().stream, null);
  assert.equal(f.bot.pendingCount(), 1);
  assert.deepEqual(f.calls.filter(c => c.method === "bot/turn/status").map(c => c.args.requestId), [row.operationId]);
  assert.doesNotMatch(JSON.stringify(f.bot.getSnapshot()), /fragment|controlled answer/);
  assert.equal(f.writes.length, 1);
});

test("B03 a live gap during another lookup defers only the interrupted turn and never repeats the write", async () => {
  const f = fixture();
  await f.bot.load();
  const row = await f.bot.send("original");
  f.replies["bot/thread/create"] = () => { throw new Error("lost"); };
  await f.bot.createThread("unconfirmed");
  let reads = 0;
  f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: ++reads === 1 ? "running" : "completed", turnId: "turn1" });
  f.replies["personal/operation/get"] = ({ operationId }) => {
    f.bot.receive(delta(2, "partial"));
    f.bot.receive(terminal(row.operationId, 3));
    return { operationId, status: "unknown" };
  };
  await f.bot.recover(); await tick();
  assert.equal(reads, 2);
  assert.equal(f.calls.filter(c => c.method === "personal/operation/get").length, 1);
  assert.deepEqual(f.bot.getSnapshot().operations.map(r => r.status), ["completed", "unknown"]);
  assert.deepEqual(f.bot.getSnapshot().messages.map(m => m.text), ["main"]);
  assert.equal(f.writes.length, 2);
});

test("B03 switching topics during an early replay cannot publish or settle the old buffer", async () => {
  const f = fixture();
  await f.bot.load();
  const row = await f.bot.send("once");
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "running", turnId: "turn1" });
  f.replies["bot/turn/subscribe"] = async () => {
    for (let i = 1; i <= 256; i++) f.bot.receive(delta(i, "old"));
    f.bot.receive(terminal(row.operationId, 257));
    started.resolve(); await release.promise;
    return { subscribed: true, active: true, turnId: "turn1", gap: false, replayed: 256, lastSeq: 256 };
  };
  const check = f.bot.recover();
  await started.promise;
  await f.bot.open("second");
  release.resolve();
  await assert.rejects(check, /permission\/denied/);
  assert.equal(f.bot.pendingCount(), 1);
  assert.equal(f.bot.getSnapshot().stream, null);
  assert.deepEqual(f.bot.getSnapshot().messages.map(m => m.text), ["second"]);
  assert.equal(f.writes.length, 1);
});

test("B03 exact replay resumes the saved turn and inactive subscription only triggers a new lookup", async () => {
  for (const active of [false, true]) {
    const f = fixture();
    await f.bot.load();
    const row = await f.bot.send("once");
    f.bot.dispose();
    let statusCount = 0;
    f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: ++statusCount === 1 ? "running" : "unknown", turnId: "turn1" });
    const next = new PersonalBot({ ...f.client, connectionId: bytes(16) });
    f.replies["bot/turn/subscribe"] = args => {
      assert.deepEqual(args, { turnId: "turn1", threadId: "main", afterSeq: 0 });
      next.receive(delta(1, "replay"));
      return { subscribed: true, active, turnId: "turn1", gap: false, replayed: 1, lastSeq: 1 };
    };
    await next.load();
    assert.equal(next.getSnapshot().stream?.text, active ? "replay" : undefined);
    assert.equal(statusCount, active ? 1 : 2);
    next.receive(terminal(row.operationId));
    await tick();
    assert.equal(next.getSnapshot().operations[0].status, active ? "completed" : "unknown");
    assert.equal(f.writes.length, 1);
  }
});

test("B02 unavailable model keeps history readable, explicit refresh never selects or sends", async () => {
  const f = fixture();
  f.replies["bot/model/options"] = () => { throw new Error("sensitive provider detail"); };
  await f.bot.load();
  assert.equal(f.bot.canWrite("bot/turn/send"), false);
  assert.equal(f.bot.getSnapshot().messages.length, 1);
  f.replies["bot/model/options"] = () => options;
  await f.bot.refreshSettings();
  assert.equal(f.bot.canWrite("bot/turn/send"), true);
  assert.doesNotMatch(JSON.stringify(f.bot.getSnapshot()), /sensitive/);
  assert.equal(f.writes.length, 0);
});

test("B02 a quota rejection is explained, only the exact turn lookup proves non-dispatch", async () => {
  const f = fixture();
  await f.bot.load();
  f.replies["bot/turn/send"] = () => { throw new Error("quota/exceeded"); };
  f.replies["bot/turn/status"] = ({ requestId }) => ({ requestId, status: "not_dispatched" });
  const row = await f.bot.send("unavailable");
  assert.equal(row.status, "not_dispatched");
  assert.match(f.bot.getSnapshot().issue, /额度/);
  assert.equal(f.calls.find(c => c.method === "bot/turn/status").args.requestId, row.operationId);
  assert.equal(f.writes.length, 1);
});
