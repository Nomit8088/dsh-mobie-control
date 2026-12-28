import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { PersonalWorkbench } from "../src/personal/workbench.ts";
import { pendingOperation, PersonalOperations } from "../src/personal/operations.ts";
import { streamingDisplayText } from "../src/chat/index.ts";

const event = (seq, text) => ({ type: "user/message", seq, time: 1, surfaceOp: "append",
  data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text }] } });
const record = (seq, text) => ({ type: "event", event: event(seq, text) });
const page = (id, send = true) => ({ items: [{ sessionId: id, title: "同名" }], total: 1, hasMore: false,
  actionsBySession: { [id]: send ? ["session.read", "session.send"] : ["session.read"] } });
const snapshot = (sessionId, subId = "sub") => ({ subId, snapshot: { header: { id: sessionId }, cursor: -1, records: [], hasMore: false,
  projections: { pendingOnHost: false }, assistantStream: { revision: 0 } } });

function fixture() {
  const calls = [], storage = new Map();
  const reply = { "session/list/page": () => page("one"), "session/unsubscribe": () => ({}),
    "session/subscribe": ({ sessionId }) => snapshot(sessionId), "session/send": () => ({ accepted: true }),
    "session/create": () => ({ sessionId: "new", workspaceId: "w1" }) };
  const client = {
    binding: { kind: "workbench", targetId: "pc", deviceKey: "key", keyRef: "device", bindingId: "binding", grantRev: 1 },
    context: { kind: "workbench", ownerRef: "owner", workspaceIds: ["w1"], limits: { maxFrameBytes: 65536 } },
    native: { async randomBytes(length) { return randomBytes(length).toString("base64url"); },
      async personalStorageGet(ref, key) { return storage.get(key) ?? null; },
      async personalStorageSet(ref, key, value) { storage.set(key, value); } },
    check() {}, supports: () => true,
    async read(method, args) { calls.push({ method, args }); return reply[method](args); },
    async dispatch(req) { calls.push(req); return reply[req.method](req.args); },
  };
  const bench = new PersonalWorkbench(client);
  return { bench, calls, client, reply, state: bench.getSnapshot };
}

test("A01 auto-open a sole grant, buffer early events, project assistant stream and expose only the pending flag", async () => {
  const { bench, reply, state } = fixture();
  reply["session/subscribe"] = () => {
    bench.receive({ t: "event", sessionId: "one", subId: "sub", seq: 0, event: event(0, "hi") });
    return snapshot("one");
  };
  await bench.load();
  assert.equal(state().chat.items[0].text, "hi");
  bench.receive({ t: "event", sessionId: "other", subId: "sub", seq: 1, event: event(1, "wrong") });
  bench.receive({ t: "event", sessionId: "one", subId: "other", seq: 1, event: event(1, "wrong") });
  assert.equal(state().chat.items.length, 1);
  bench.receive({ t: "pending_on_host", sessionId: "one", subId: "sub", pending: true });
  assert.equal(state().pending, true);
  for (const frame of [{ type: "start", revision: 1, startedAfterSeq: 0, step: 1, turn: 1 },
    { type: "chunk", index: 0, time: 2, revision: 2, chunk: { type: "text-delta", text: "ok" } }]) {
    bench.receive({ t: "assistant", sessionId: "one", subId: "sub", frame: { ...frame, attemptId: "a" } });
  }
  assert.equal(streamingDisplayText(state().chat), "ok");
  const sent = await bench.send("continue"); assert.equal(sent.status, "accepted");
  bench.dispose(); assert.equal(state().chat, undefined); assert.equal(state().sessions.length, 0);
});

test("A02 list permission never grants sending to another session, and create requires the exact workspace", async () => {
  const { bench, reply, calls } = fixture();
  reply["session/list/page"] = () => page("one", false);
  await bench.load();
  await assert.rejects(bench.open("other")); await assert.rejects(bench.send("read only"));
  await assert.rejects(bench.create("w2")); assert.equal(calls.filter(c => c.operationId).length, 0);
  reply["session/list/page"] = () => page("new");
  await bench.create("w1");
  assert.equal(bench.getSnapshot().chat.sessionId, "new");
  assert.deepEqual(calls.filter(c => c.operationId).map(c => c.method), ["session/create"]);
});

test("A01 reject mixed authority pages, page older records contiguously and re-read a gap without sending", async () => {
  const { bench, reply, state, calls } = fixture();
  reply["session/list/page"] = () => ({ ...page("one"), actionsBySession: { other: ["session.read"] } });
  await assert.rejects(bench.load()); assert.equal(state().sessions.length, 0);
  reply["session/list/page"] = () => page("one");
  reply["session/subscribe"] = () => {
    const data = snapshot("one");
    Object.assign(data.snapshot, { cursor: 1, hasMore: true, records: [record(1, "new")] });
    return data;
  };
  reply["session/history"] = ({ beforeSeq, throughSeq }) => {
    assert.equal(beforeSeq, 1); assert.equal(throughSeq, 1);
    return { hasMore: false, records: [record(0, "old")] };
  };
  await bench.load(); await bench.older();
  assert.deepEqual(state().chat.items.map(item => item.text), ["old", "new"]);
  bench.receive({ t: "event", sessionId: "one", subId: "sub", seq: 3, event: event(3, "gap") });
  await new Promise(r => setImmediate(r));
  assert.equal(calls.filter(c => c.method === "session/subscribe").length, 2);
  assert.equal(calls.filter(c => c.operationId).length, 0);
});

test("X01 stale subscribe releases its own handle without replacing the new session", async () => {
  const { bench, reply, calls, state } = fixture();
  const a = page("one"), b = page("two");
  reply["session/list/page"] = () => ({ ...a, total: 2, items: [...a.items, ...b.items], actionsBySession: { ...a.actionsBySession, ...b.actionsBySession } });
  await bench.load(); assert.equal(state().chat, undefined);
  let finish;
  reply["session/subscribe"] = ({ sessionId }) => sessionId === "one" ? new Promise(r => { finish = r; }) : snapshot("two", "current");
  const old = bench.open("one"); await new Promise(r => setImmediate(r));
  await bench.open("two"); finish(snapshot("one", "old")); await old;
  assert.equal(state().chat.sessionId, "two");
  assert.ok(calls.some(c => c.method === "session/unsubscribe" && c.args.subId === "old"));
});

test("A01 subscription end reopens without retiring an already closed host handle", async () => {
  const { bench, reply, calls, state } = fixture();
  await bench.load();
  reply["session/subscribe"] = () => snapshot("one", "next");
  bench.receive({ t: "sub_end", subId: "sub", reason: "error" });
  await new Promise(r => setImmediate(r));
  assert.equal(calls.filter(c => c.method === "session/unsubscribe").length, 0);
  assert.equal(state().chat.sessionId, "one");
});

test("X01 switching away while the journal is being persisted prevents dispatch", async () => {
  const { bench, client, calls } = fixture();
  await bench.load();
  const save = client.native.personalStorageSet;
  client.native.personalStorageSet = async (...args) => { await save(...args); bench.back(); };
  const record = await bench.send("discard");
  assert.equal(record.status, "not_dispatched");
  assert.equal(calls.filter(c => c.operationId).length, 0);
});

test("X02 a committed reservation with a lost storage acknowledgement stays unsent across workbench restart", async () => {
  for (const method of ["session/send", "session/create"]) {
    for (const fault of ["set", "read"]) {
      const { bench, client, calls } = fixture();
      await bench.load();
      const { personalStorageSet: set, personalStorageGet: get } = client.native;
      let initial;
      client.native.personalStorageSet = async (...args) => {
        await set(...args);
        if (initial || args[1] !== "operations") return;
        initial = JSON.parse(args[2]).rows[0];
        if (fault === "set") throw Error("lost storage acknowledgement");
        client.native.personalStorageGet = async () => { client.native.personalStorageGet = get; throw Error("locked"); };
      };
      const action = target => method === "session/send" ? target.send("private draft") : target.create("w1");
      const result = await action(bench);
      assert.equal(result.status, "not_dispatched");
      assert.equal(result.operationId, initial.operationId);
      assert.equal(bench.pendingCount(), 0);
      const raw = await get("device", "operations");
      assert.deepEqual(JSON.parse(raw).rows, [result]);
      assert.doesNotMatch(raw, /private draft/);
      bench.dispose();
      const restored = new PersonalWorkbench(client);
      await restored.load();
      assert.equal(restored.getSnapshot().operations[0].status, "not_dispatched");
      assert.equal(calls.filter(c => c.operationId || c.method === "personal/operation/get").length, 0);
      const next = await action(restored);
      assert.notEqual(next.operationId, initial.operationId);
      assert.deepEqual(calls.filter(c => c.operationId).map(c => c.operationId), [next.operationId]);
    }
  }
});

test("X02 lost receipt readback after dispatch never changes an accepted workbench send to unsent", async () => {
  const { bench, client, calls } = fixture();
  await bench.load();
  const set = client.native.personalStorageSet;
  let writes = 0;
  client.native.personalStorageSet = async (...args) => {
    await set(...args);
    if (args[1] === "operations" && ++writes === 2) throw Error("lost after commit");
  };
  assert.equal((await bench.send("once")).status, "accepted");
  assert.equal(writes, 2);
  assert.equal(bench.pendingCount(), 0);
  assert.equal(calls.filter(c => c.operationId).length, 1);
});

test("X02 uncertain reservations never overwrite a changed ledger, survive revocation or trigger automatic dispatch", async () => {
  for (const fault of ["changed", "revoked", "unreadable", "repair refused"]) {
    const { bench, client, calls } = fixture();
    await bench.load();
    const { personalStorageSet: set, personalStorageGet: get } = client.native;
    let writes = 0, expected;
    client.native.personalStorageSet = async (ref, key, raw) => {
      if (++writes > 1) throw Error("storage/unavailable");
      expected = fault === "changed" ? raw.replace('"unknown"', '"accepted"') : raw;
      await set(ref, key, expected);
      if (fault === "revoked") client.check = () => { throw Error("auth/binding-revoked"); };
      if (fault === "unreadable") client.native.personalStorageGet = async () => { throw Error("storage/unavailable"); };
      throw Error("storage/unavailable");
    };
    await assert.rejects(bench.send("once"));
    assert.equal(writes, fault === "repair refused" ? 2 : 1);
    assert.equal(await get("device", "operations"), expected);
    assert.equal(calls.filter(c => c.operationId).length, 0);
  }
});

for (const method of ["session/send", "session/create"]) {
  test(`X02 ${method} receipt storage failure keeps the original reservation visible and prevents a second write`, async () => {
    const { bench, calls, client, reply, state } = fixture();
    const send = method === "session/send", resourceId = send ? "one" : "w1";
    const action = () => send ? bench.send("private text") : bench.create("w1");
    const save = client.native.personalStorageSet;
    await bench.load();
    let writes = 0;
    client.native.personalStorageSet = async (...args) => {
      if (args[1] === "operations" && ++writes === 2) throw new Error("storage/unavailable");
      return save(...args);
    };
    await assert.rejects(action(), /storage\/unavailable/);
    const original = calls.find(c => c.method === method);
    assert.equal(bench.pendingCount(), 1);
    assert.equal(state().operations[0].operationId, original.operationId);
    assert.equal(state().operations[0].status, "unknown");
    assert.doesNotMatch(await client.native.personalStorageGet("device", "operations"), /private text/);
    await assert.rejects(action(), /operation\/conflict/);
    const second = new PersonalOperations(client);
    await assert.rejects(send ? second.send("one", "other") : second.create("w1"), /operation\/conflict/);
    reply["personal/operation/get"] = ({ operationId }) => ({ operationId, method, resourceId,
      ...(send ? { status: "accepted" } : { status: "completed", resultId: "new" }) });
    await bench.recover();
    assert.equal(bench.pendingCount(), 0);
    assert.equal(state().operations.length, 1);
    assert.equal(state().operations[0].status, send ? "accepted" : "completed");
    assert.deepEqual(calls.filter(c => c.method === "personal/operation/get").map(c => c.args.operationId), [original.operationId]);
    assert.equal(calls.filter(c => c.operationId).length, 1);
  });
}

test("X01 a stale composer cannot send into another session or its replacement subscription", async () => {
  const { bench, reply, calls, state } = fixture();
  const a = page("one"), b = page("two");
  reply["session/list/page"] = () => ({ ...a, total: 2, items: [...a.items, ...b.items], actionsBySession: { ...a.actionsBySession, ...b.actionsBySession } });
  await bench.load("one");
  const key = state().subscriptionKey;
  await bench.open("two");
  await assert.rejects(bench.send("old draft", key), /permission\/denied/);
  await bench.open("one");
  await assert.rejects(bench.send("old draft", key), /permission\/denied/);
  assert.equal(calls.filter(c => c.operationId).length, 0);
});

function composer(bench, alert = assert.fail) {
  const source = readFileSync(new URL("../src/personal/WorkbenchView.tsx", import.meta.url), "utf8");
  const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText, ["exports", "require"]);
  const slots = [], fields = new Map(), exports = {};
  let cursor;
  function jsx(type, props) {
    const label = props.label ?? props.accessibilityLabel ?? (props.onDraft ? "cache" : undefined);
    if (label) fields.set(label, props);
    return { type, props };
  }
  const mocks = { jsx, jsxs: jsx, Alert: { alert }, useCodexColors: () => ({}), useCodexFonts: () => ({}), text: () => ({}),
    buildChatRows: () => [], transcriptRunRole() {}, chatTurnActive: () => false, pendingOperation,
    useSyncExternalStore: (_, snapshot) => snapshot(), useEffect(fn, deps) { if (deps) fn(); },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
    } };
  load(exports, () => mocks);
  return label => { cursor = 0; fields.clear(); exports.WorkbenchView({ bench }); return fields.get(label); };
}

test("X01 draft replacement confirmation cannot outlive its original workbench subscription", async () => {
  const { bench, calls } = fixture();
  await bench.load();
  const confirmations = [];
  const field = composer(bench, (_title, _body, actions) => confirmations.push(actions[1].onPress));
  field("输入会话消息").onChangeText("online");
  field("cache").onDraft("saved");
  await bench.open("one");
  confirmations.shift()();
  assert.equal(field("输入会话消息").value, "online");
  field("cache").onDraft("saved");
  confirmations.shift()();
  assert.equal(field("输入会话消息").value, "saved");
  assert.equal(calls.filter(c => c.operationId).length, 0);
});

test("X01 reopened workbench rejects old input and stale draft replacement even after identical edits", async () => {
  const { bench, calls } = fixture();
  await bench.load();
  let confirm;
  const field = composer(bench, (_, __, actions) => { confirm = actions[1].onPress; });
  const edit = field("输入会话消息").onChangeText;
  edit("first");
  await bench.open("one");
  edit("late");
  assert.equal(field("输入会话消息").value, "first");
  field("cache").onDraft("offline");
  field("输入会话消息").onChangeText("first");
  confirm();
  assert.equal(field("输入会话消息").value, "first");
  assert.equal(calls.filter(c => c.operationId).length, 0);
});

test("X02 retired session list cannot create another session after returning or losing a receipt", async () => {
  const { bench, calls, reply } = fixture();
  await bench.load();
  bench.back();
  const field = composer(bench);
  const stale = field("在 w1 新建会话").onPress;
  await bench.open("one");
  bench.back();
  stale(); await tick();
  assert.equal(calls.filter(c => c.operationId).length, 0);
  reply["session/create"] = () => { throw new Error("lost"); };
  const create = field("在 w1 新建会话").onPress;
  create(); await tick();
  reply["personal/operation/get"] = ({ operationId }) => ({ operationId, method: "session/create", resourceId: "w1",
    status: "completed", resultId: "new" });
  await bench.recover();
  assert.equal(bench.pendingCount(), 0);
  create(); await tick();
  assert.equal(calls.filter(c => c.operationId).length, 1);
});

test("X02 old workbench send cannot dispatch an edited or already accepted draft", async () => {
  const { bench, calls } = fixture();
  await bench.load();
  const field = composer(bench);
  field("输入会话消息").onChangeText("first");
  const stale = field("发送").onPress;
  field("输入会话消息").onChangeText("first");
  stale(); await tick();
  assert.equal(calls.filter(c => c.operationId).length, 0);
  const send = field("发送").onPress;
  send(); await tick();
  send(); await tick();
  assert.equal(calls.filter(c => c.operationId).length, 1);
});

test("X02 late acceptance clears only its untouched draft, never a later edit or a proven unsent message", async () => {
  for (const mode of ["accepted", "not_dispatched", "edited", "same-text", "saving", "storage"]) {
    const { bench, reply, calls, client } = fixture();
    await bench.load();
    const field = composer(bench), save = client.native.personalStorageSet;
    if (mode === "storage") {
      let count = 0;
      client.native.personalStorageSet = async (...args) => {
        if (++count === 2) throw new Error("storage/unavailable");
        return save(...args);
      };
    } else reply["session/send"] = () => { throw new Error("lost receipt"); };
    field("输入会话消息").onChangeText("original");
    const press = field("发送").onPress;
    press(); press();
    if (mode === "saving") field("输入会话消息").onChangeText("new");
    await tick();
    assert.equal(field("发送").disabled, true);
    assert.ok(field("核对 1 项原操作"));
    if (mode === "edited" || mode === "same-text") field("输入会话消息").onChangeText(mode === "edited" ? "new" : "original");
    reply["personal/operation/get"] = ({ operationId }) => ({ operationId, method: "session/send", resourceId: "one",
      status: mode === "not_dispatched" ? mode : "accepted" });
    field("核对 1 项原操作").onPress();
    await tick();
    field("发送"); // render the effect and then its state update
    const expected = ["accepted", "storage"].includes(mode) ? "" : ["same-text", "not_dispatched"].includes(mode) ? "original" : "new";
    assert.equal(field("输入会话消息").value, expected, mode);
    assert.equal(calls.filter(c => c.operationId).length, 1);
    assert.equal(bench.pendingCount(), 0);
  }
});

test("X02 concurrent reservations serialize per session and pending requests do not block a different session", async () => {
  const { client, calls, reply } = fixture();
  const a = new PersonalOperations(client), b = new PersonalOperations(client);
  const block = Promise.withResolvers(), started = Promise.withResolvers();
  reply["session/send"] = ({ sessionId }) => {
    if (sessionId === "two") return { accepted: true };
    started.resolve(); return block.promise;
  };
  const first = a.send("one", "original");
  await started.promise;
  await assert.rejects(b.send("one", "duplicate"), /operation\/conflict/);
  assert.equal((await b.send("two", "distinct")).status, "accepted");
  block.resolve({ accepted: true });
  assert.equal((await first).status, "accepted");
  assert.deepEqual(calls.map(c => c.args.sessionId), ["one", "two"]);
});

test("X02 after another decision the message button still identifies only the original session send", async () => {
  const { bench, state } = fixture();
  await bench.load();
  const send = await bench.send("once");
  const decision = { ...send, method: "approval/respond", operationId: "a".repeat(32), interactionKey: "call", pendingId: "pending" };
  const other = { ...send, resourceId: "two", operationId: "b".repeat(32) };
  const shown = [];
  const field = composer({ client: bench.client, getSnapshot: () => ({ ...state(), operations: [send, decision, other] }) },
    (_title, content) => shown.push(content.split("\n")[0]));
  field("查看消息请求号").onPress();
  assert.deepEqual(shown, [send.operationId]);
});

test("X02 a full journal refuses a fresh reservation, leaves room for lookup and preserves pending and terminal records", async () => {
  const { client, calls, reply } = fixture(), ops = new PersonalOperations(client);
  reply["session/send"] = () => { throw new Error("lost"); };
  const first = await ops.send("one", "only once");
  const rows = [first];
  const row = { ...first, status: "accepted", resourceId: "two" };
  const size = Buffer.byteLength(JSON.stringify(row)) + 1;
  for (let i = 1; i < Math.floor((1024 * 1024 - 512) / size); i++) rows.push({ ...row, operationId: i.toString(16).padStart(32, "0") });
  const raw = JSON.stringify({ schema: 1, rows });
  assert.ok(Buffer.byteLength(raw) > 1024 * 1024 - 4096 && Buffer.byteLength(raw) < 1024 * 1024);
  await client.native.personalStorageSet("device", "operations", raw);
  await assert.rejects(ops.send("two", "do not send"), /storage\/unavailable/);
  assert.equal(await client.native.personalStorageGet("device", "operations"), raw);
  reply["personal/operation/get"] = ({ operationId }) => ({ operationId, method: "session/send", resourceId: "one", status: "accepted" });
  const after = await ops.recover();
  assert.equal(after.length, rows.length);
  assert.equal(after[0].status, "accepted");
  assert.equal(after[0].operationId, first.operationId);
  assert.deepEqual(after.slice(1), rows.slice(1));
  assert.deepEqual(calls.map(c => c.method), ["session/send", "personal/operation/get"]);
});
