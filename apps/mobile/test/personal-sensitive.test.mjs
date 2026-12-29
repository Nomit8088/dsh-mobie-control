import { strict as assert } from "node:assert";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import { setImmediate as tick } from "node:timers/promises";
import ts from "typescript";
import { DEFAULT_LIMITS, parsePersonalRpc } from "@dsh-mobile/protocol";
import { PersonalWorkbench } from "../src/personal/workbench.ts";
import * as logic from "../src/store/logic.ts";
import * as risk from "../src/chat/approval-risk.ts";

function setup(actions, excluded = []) {
  let journal = null, closed = false;
  const calls = [];
  const handlers = {
    "session/list/page": () => ({ total: 1, hasMore: false, items: [{ sessionId: "s1" }], actionsBySession: { s1: actions } }),
    "session/subscribe": () => ({ subId: "sub", snapshot: { header: { id: "s1" }, cursor: -1, records: [], hasMore: false, projections: {} } }),
    "session/unsubscribe": () => ({}),
  };
  const client = {
    binding: { kind: "workbench", targetId: "pc", deviceKey: "phone", keyRef: "ref", bindingId: "bind", grantRev: 2 },
    context: { kind: "workbench", ownerRef: "owner", workspaceIds: [], limits: { maxFrameBytes: 8192 } },
    native: {
      async randomBytes(n) { return randomBytes(n).toString("base64url"); },
      async personalStorageGet() { return journal; },
      async personalStorageSet(ref, key, data) { assert.equal(ref, "ref"); assert.equal(key, "operations"); journal = data; },
    },
    check() { if (closed) throw new Error("auth/binding-revoked"); },
    supports: name => !excluded.includes(name),
    async read(method, args) {
      assert.ok(parsePersonalRpc({ t: "req", id: "x", method, args }, "workbench"));
      calls.push({ method, args }); return handlers[method](args);
    },
    async dispatch(req) {
      assert.ok(parsePersonalRpc(req, "workbench"));
      assert.ok(journal.includes(req.operationId));
      calls.push(req); return handlers[req.method](req.args);
    },
  };
  const bench = new PersonalWorkbench(client);
  return { bench, client, calls, handlers, journal: () => journal, revoke: () => { closed = true; bench.dispose(); } };
}

test("A03/A04 per-session permissions intersect negotiated methods before the UI can ask for any sensitive data", async () => {
  for (const actions of [[], ["session.read", "session.read"], ["file.read"], ["session.read", "session.create"],
    ["session.read", "pending.*"], ["session.read", "bot.read"], ["session.read", "pending.question", "pending.question"]]) {
    const { bench } = setup(actions);
    await assert.rejects(bench.load());
    assert.equal(bench.getSnapshot().sessions.length, 0);
  }
  for (const [actions, excluded, expected] of [
    [[], [], [false, false, false]],
    [["pending.approval"], [], [true, false, false]],
    [["pending.question", "file.read"], [], [false, true, true]],
    [["pending.question", "file.read"], ["pending/list", "file/stat"], [false, false, false]],
    [["pending.approval", "pending.question"], ["approval/respond"], [false, true, false]],
  ]) {
    const { bench, calls } = setup(["session.read", ...actions], excluded);
    await bench.load();
    const [s] = bench.getSnapshot().sessions;
    assert.deepEqual([s.canApprove, s.canAnswer, s.canReadFiles], expected);
    assert.deepEqual(calls.map(c => c.method), ["session/list/page", "session/subscribe"]);
  }
});

const approval = { kind: "approval", toolName: "read", agentId: "s1", sessionId: "s1", pendingId: "p1", interactionKey: "k1",
  callId: "call1", createdAt: 100, answerable: true, commandText: "private command" };
const question = { kind: "question", phase: "open", answerPath: "waterfall", agentId: "s1", sessionId: "s1", pendingId: "p2",
  interactionKey: "k2", callId: "call2", createdAt: 200, answerable: true,
  questions: [{ id: "q1", question: "what?", options: [{ label: "private selection" }] }] };
const allowed = { kind: "approval", value: "allowed-once" };
const answer = { kind: "question", answers: [{ id: "q1", selected: ["private selection"] }] };

function directHome() {
  const f = setup(["session.read"]);
  f.client.binding.name = "我的电脑";
  f.client.connectionId = "direct";
  f.handlers["session/list/page"] = () => ({ total: 2, hasMore: false,
    items: [{ sessionId: "s1", title: "同名" }, { sessionId: "s2", title: "同名", running: true, updatedAt: 20 }],
    actionsBySession: { s1: ["session.read", "pending.approval"], s2: ["session.read"] } });
  f.handlers["pending/list"] = () => ({ revision: 1, items: [approval, question,
    { ...approval, pendingId: "expired", interactionKey: "old", expiresAt: 1 },
    { ...approval, agentId: "s2", sessionId: "s2", interactionKey: "readonly" },
    { ...approval, agentId: "other", sessionId: "other", interactionKey: "outside" }] });
  return f;
}

test("CET-031 个人直连独立汇总，仅取本机有权的待办和运行标记，原卡重新核权", async () => {
  const { bench, calls, journal } = directHome();
  await bench.load();
  const snapshot = await bench.readHomeTasks();
  assert.deepEqual(calls.map(c => c.method), ["session/list/page", "pending/list"]);
  assert.deepEqual(snapshot.sources.map(s => [s.label, s.status]), [["我的电脑", "partial"]]);
  assert.deepEqual(snapshot.items.map(i => [i.bucket, i.origin.sessionId, i.progressBps]), [["todo", "s1", undefined], ["running", "s2", undefined]]);
  assert.doesNotMatch(JSON.stringify(snapshot), /private command|private selection|outside|readonly|expired/);
  assert.equal(journal(), null);
  const [item] = snapshot.items;
  await assert.rejects(bench.openHomeTask({ ...item }), /permission/);
  await bench.openHomeTask(item);
  assert.deepEqual(bench.getSnapshot().initialPending, { kind: "approval", pendingId: "p1", interactionKey: "k1" });
  assert.equal(bench.getSnapshot().chat.sessionId, "s1");
  assert.deepEqual(await bench.cards(), [approval]);
  assert.equal(calls.filter(c => c.method === "pending/list").length, 2);
  bench.back();
  assert.equal(bench.getSnapshot().initialPending, undefined);
  await assert.rejects(bench.openHomeTask(item), /permission/);
  assert.ok(!calls.some(c => c.operationId));
});

test("CET-031 个人直连撤权、退后台、同号换连接和刷新后丢弃旧任务与在途结果", async () => {
  for (const revoke of [true, false]) {
    const f = directHome();
    await f.bench.load();
    const [task] = (await f.bench.readHomeTasks()).items;
    const next = directHome();
    await next.bench.load();
    await next.bench.readHomeTasks();
    await assert.rejects(next.bench.openHomeTask(task), /permission/);
    let finish;
    f.handlers["pending/list"] = () => new Promise(resolve => { finish = resolve; });
    const late = f.bench.readHomeTasks();
    await tick();
    if (revoke) f.revoke(); else f.bench.clearHomeTasks();
    finish({ revision: 2, items: [approval] });
    await assert.rejects(late, /permission|revoked/);
    await assert.rejects(f.bench.openHomeTask(task), /permission/);
    assert.ok(f.calls.every(c => ["pending/list", "session/list/page"].includes(c.method)));
  }
});

test("CET-031 个人只读不请求敏感列表，缺少待办能力不伪造进度或隐藏已知运行", async () => {
  const f = directHome();
  f.client.supports = name => name !== "pending/list";
  await f.bench.load();
  const snapshot = await f.bench.readHomeTasks();
  assert.deepEqual(snapshot.items.map(i => i.bucket), ["running"]);
  assert.equal(snapshot.items[0].progressBps, undefined);
  assert.deepEqual(f.calls.map(c => c.method), ["session/list/page"]);
});

// Keep the sheet, both actual cards, the workbench and the journal. Delay React cleanup deliberately.
function component(path) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  return compileFunction(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText, ["exports", "require"]);
}
const components = ["../src/ui/codex/ApprovalRequestCard.tsx", "../src/ui/codex/QuestionRequestCard.tsx",
  "../src/personal/sensitive/SessionActions.tsx"].map(component);

async function panel(t, card, initialPending) {
  const f = setup(["session.read", `pending.${card.kind}`]);
  await f.bench.load();
  f.handlers["pending/list"] = () => ({ revision: 1, items: [card] });
  f.handlers[`${card.kind}/respond`] = () => ({ submitted: true, settleState: "submitted" });
  const roots = new Map(), listeners = new Set(), exports = {};
  let slots, cursor;
  const jsx = (type, props) => ({ type, props });
  function effect(fn, deps) {
    const i = cursor++;
    if (slots[i] && deps?.every((d, j) => d === slots[i].deps[j])) return;
    slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() };
  }
  const AppState = { currentState: "active", addEventListener(_, fn) {
    listeners.add(fn); return { remove: () => listeners.delete(fn) };
  } };
  const mocks = { ...risk, ...logic, AppState, jsx, jsxs: jsx, text: () => ({}), metrics: { space: {}, radius: {} },
    useCodexColors: () => ({}), useCodexFonts: () => ({ small: 12 }), CodexSheet: "sheet", ActionButton: "button", TextInput: "input",
    useLayoutEffect: effect, useEffect: effect, useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useMemo(fn, deps) {
      const i = cursor++;
      if (!slots[i] || !deps.every((v, j) => v === slots[i].deps[j])) slots[i] = { deps, value: fn() };
      return slots[i].value;
    },
    useState(initial) {
      const i = cursor++, state = slots;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], next => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
    } };
  for (const load of components) load(exports, () => ({ ...mocks, ...exports }));
  function render() {
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (typeof node.type === "function") {
        if (!roots.has(node.type)) roots.set(node.type, []);
        slots = roots.get(node.type); cursor = 0;
        return visit(node.type(node.props));
      }
      nodes.push(node); visit(node.props.children);
    }
    visit(jsx(exports.SessionActions, { bench: f.bench, session: f.bench.getSnapshot().sessions[0], revision: 0, initialPending }));
    return name => nodes.find(n => n.type === name || n.props.label === name || n.props.accessibilityLabel === name)?.props;
  }
  t.after(() => {
    for (const state of roots.values()) state.forEach(s => s?.cleanup?.());
    assert.equal(listeners.size, 0);
    f.bench.dispose();
  });
  function change(state) { AppState.currentState = state; [...listeners].forEach(fn => fn(state)); }
  if (!initialPending) render()("会话待办").onPress();
  render(); await tick(); render();
  return { ...f, render, change, writes: () => f.calls.filter(c => c.operationId) };
}

const high = { ...approval, toolName: "edit_file" };
test("CET-031 从个人任务中心回跳只展示原请求，响应已替换时不打开另一笔", async t => {
  for (const interactionKey of ["k1", "replaced"]) {
    const f = await panel(t, high, { kind: "approval", pendingId: "p1", interactionKey });
    assert.equal(!!f.render()("允许一次"), interactionKey === "k1");
    assert.equal(f.writes().length, 0);
  }
});
const textQuestion = { ...question, questions: [{ id: "text", question: "reply?" }] };
function ready(f, card) {
  if (card.kind === "approval") {
    f.render()("允许一次").onPress();
    return f.render()("确认允许一次").onPress;
  }
  f.render()("input").onChangeText("  original value  ");
  return f.render()("提交回答").onPress;
}

test("A03 cancelling a high-risk confirmation retires its old allow button even after reopening", async t => {
  const f = await panel(t, high), old = ready(f, high);
  f.render()("取消").onPress();
  const fresh = ready(f, high);
  old(); await tick();
  assert.equal(f.writes().length, 0);
  fresh(); fresh(); await tick();
  assert.deepEqual(f.writes().map(w => w.args.value), ["allowed-once"]);
});

test("A03 old question submit cannot send the answer replaced by later editing", async t => {
  for (const rerender of [false, true]) {
    const f = await panel(t, textQuestion), old = ready(f, textQuestion);
    f.render()("input").onChangeText("  changed value  ");
    if (rerender) f.render();
    old(); await tick();
    assert.equal(f.writes().length, 0);
    f.render()("提交回答").onPress(); await tick();
    assert.deepEqual(f.writes().map(w => w.args.answers[0].custom), ["  changed value  "]);
    assert.doesNotMatch(f.journal(), /original value|changed value/);
  }
});

test("A03 closing or leaving the foreground invalidates approval and question before React cleanup", async t => {
  for (const card of [high, textQuestion]) for (const state of ["close", "background", "inactive"]) {
    const f = await panel(t, card), submit = ready(f, card);
    if (state === "close") f.render()("sheet").onClose();
    else { f.change(state); f.change("active"); }
    submit(); await tick();
    assert.equal(f.writes().length, 0, state);
    assert.equal(f.journal(), null);
    assert.equal(f.render()("sheet"), undefined);
  }
});

test("A03 dismissing during reservation stops dispatch and retains the unsent record", async t => {
  for (const card of [high, textQuestion]) {
    const f = await panel(t, card), submit = ready(f, card);
    const store = f.client.native.personalStorageSet;
    f.client.native.personalStorageSet = async (...args) => {
      await store(...args); f.client.native.personalStorageSet = store;
      f.change("background"); f.change("active");
    };
    submit(); await tick();
    assert.equal(f.writes().length, 0);
    assert.deepEqual(f.bench.getSnapshot().operations.map(r => r.status), ["not_dispatched"]);
    assert.equal(f.bench.pendingCount(), 0);
  }
});

test("A03 a dismissed pending response cannot repopulate card authorization after validation", async () => {
  const { bench, client, handlers } = setup(["session.read", "pending.approval"]);
  await bench.load();
  handlers["pending/list"] = () => ({ revision: 1, items: [approval] });
  const check = client.check;
  client.check = () => { check(); client.check = check; queueMicrotask(() => bench.dismissCards()); };
  await assert.rejects(bench.cards(), /permission\/denied/);
});

test("A03 one-step read approval and rejection each require a live card and dispatch once", async t => {
  for (const [card, label, value] of [[approval, "允许一次", "allowed-once"], [high, "拒绝", "rejected"]]) {
    const f = await panel(t, card), press = f.render()(label).onPress;
    press(); press(); await tick();
    assert.deepEqual(f.writes().map(w => w.args.value), [value]);
    assert.equal(f.bench.pendingCount(), 1);
  }
});

test("A03 an old choice cannot answer after reselection of the very same option", async t => {
  const f = await panel(t, question);
  f.render()("private selection").onPress();
  const old = f.render()("提交回答").onPress;
  f.render()("private selection").onPress();
  assert.equal(f.render()("提交回答").disabled, true);
  f.render()("private selection").onPress();
  const fresh = f.render()("提交回答").onPress;
  old(); await tick();
  assert.equal(f.writes().length, 0);
  fresh(); await tick();
  assert.deepEqual(f.writes().map(w => w.args.answers), [answer.answers]);
});

test("A03 closing after dispatch retains the original operation for lookup and never sends a second decision", async t => {
  for (const card of [high, textQuestion]) {
    const f = await panel(t, card), submit = ready(f, card);
    const method = `${card.kind}/respond`, pending = Promise.withResolvers();
    f.handlers[method] = () => pending.promise;
    submit(); await tick();
    assert.equal(f.writes().length, 1);
    const { operationId } = f.writes()[0];
    f.render()("sheet").onClose(); submit();
    pending.reject(Error("lost receipt")); await tick();
    assert.equal(f.bench.pendingCount(), 1);
    f.handlers["personal/operation/get"] = args => ({ ...args, method, resourceId: "s1", status: "completed" });
    await f.bench.recover();
    assert.deepEqual(f.calls.filter(c => c.method === "personal/operation/get").map(c => c.args.operationId), [operationId]);
    assert.equal(f.writes().length, 1);
    assert.equal(f.bench.pendingCount(), 0);
  }
});

test("A03 cards require exact ownership, action and live evidence. Submission does not imply settlement", async () => {
  const f = setup(["session.read", "pending.approval"]);
  await f.bench.load();
  const { bench, handlers, calls } = f;
  handlers["pending/list"] = () => ({ revision: 1, items: [approval, question, { ...approval, sessionId: "other" }] });
  handlers["approval/respond"] = () => ({ submitted: true, settleState: "submitted" });
  const list = await bench.cards();
  assert.deepEqual(list, [approval]);
  await assert.rejects(bench.respond(question, answer));
  await assert.rejects(bench.respond(approval, answer));
  const receipt = await bench.respond(list[0], allowed);
  assert.equal(receipt.status, "accepted");
  assert.equal(receipt.resourceId, "s1"); assert.equal(receipt.interactionKey, "k1");
  assert.equal(f.journal().includes("private command"), false);
  await assert.rejects(bench.respond(list[0], allowed));
  assert.equal(calls.filter(c => c.operationId).length, 1);
  assert.deepEqual(calls.find(c => c.operationId).args,
    { sessionId: "s1", pendingId: "p1", interactionKey: "k1", value: "allowed-once" });
});

test("A03 same title, different call or key, Web settlement, expiry and switching the session all invalidate the card", async () => {
  for (const patch of [{ callId: "changed" }, { interactionKey: "changed" }, { commandText: "changed" }, { expiresAt: 2 }, null]) {
    const { bench, handlers, calls } = setup(["session.read", "pending.approval"]);
    await bench.load();
    handlers["pending/list"] = () => ({ revision: 1, items: [approval] });
    const [card] = await bench.cards();
    handlers["pending/list"] = () => ({ revision: 2, items: patch ? [{ ...approval, ...patch }] : [] });
    await assert.rejects(bench.respond(card, allowed));
    assert.equal(calls.filter(c => c.operationId).length, 0);
  }
  const { bench, handlers, calls } = setup(["session.read", "pending.approval"]);
  await bench.load();
  handlers["pending/list"] = () => ({ revision: 1, items: [approval] });
  const [card] = await bench.cards();
  bench.receive({ t: "interaction/closed", subId: "sub", sessionId: "s1", kind: "approval", interactionKey: "k1", pendingId: "p1",
    reason: "settled", external: true, outcome: { value: "rejected" }, at: 2 });
  await assert.rejects(bench.respond(card, allowed));
  assert.equal(bench.getSnapshot().operations.length, 0);
  bench.back(); await assert.rejects(bench.cards());
  assert.equal(calls.filter(c => c.operationId).length, 0);
});

test("X02 validate question answers, persist no choice or free text, after restart only query the same ID", async () => {
  const f = setup(["session.read", "pending.question"]);
  const { bench, handlers, calls } = f;
  await bench.load();
  handlers["pending/list"] = () => ({ revision: 2, items: [question] });
  handlers["question/respond"] = () => { throw new Error("lost reply"); };
  const [item] = await bench.cards();
  await assert.rejects(bench.respond(item, { kind: "question", answers: [{ id: "q1", selected: ["not-a-choice"] }] }));
  const op = await bench.respond(item, answer);
  assert.equal(op.status, "unknown"); assert.ok(!f.journal().includes("private selection"));
  bench.dispose();
  const fresh = new PersonalWorkbench(f.client);
  handlers["personal/operation/get"] = args => ({ ...args, method: "question/respond", resourceId: "s1", status: "accepted" });
  await fresh.load();
  assert.equal(fresh.getSnapshot().operations[0].status, "accepted");
  handlers["pending/list"] = () => ({ revision: 3, items: [{ ...question, interactionKey: "new-connection" }] });
  assert.deepEqual(await fresh.cards(), []);
  fresh.back();
  assert.deepEqual((await fresh.readHomeTasks()).items, []);
  assert.equal(calls.filter(c => c.operationId).length, 1);
  assert.equal(calls.find(c => c.method === "personal/operation/get").args.operationId, op.operationId);
});

test("A03 a locally aborted decision after a lost journal confirmation requires a fresh card and a fresh gesture", async () => {
  for (const [card, decision] of [[approval, allowed], [question, answer]]) {
    const { bench, client, calls, handlers, journal } = setup(["session.read", `pending.${card.kind}`]);
    await bench.load();
    const method = `${card.kind}/respond`;
    handlers["pending/list"] = () => ({ revision: 2, items: [card] });
    handlers[method] = () => ({ submitted: true, settleState: "queued" });
    const [item] = await bench.cards();
    const set = client.native.personalStorageSet;
    client.native.personalStorageSet = async (...args) => {
      await set(...args);
      client.native.personalStorageSet = set;
      throw Error("storage/unavailable");
    };
    const cancelled = await bench.respond(item, decision);
    assert.equal(cancelled.status, "not_dispatched");
    await assert.rejects(bench.respond(item, decision));
    await bench.recover();
    assert.equal(calls.filter(c => c.operationId || c.method === "personal/operation/get").length, 0);
    const [fresh] = await bench.cards();
    const accepted = await bench.respond(fresh, decision);
    assert.notEqual(accepted.operationId, cancelled.operationId);
    assert.equal(accepted.status, "accepted");
    assert.equal(calls.filter(c => c.method === method).length, 1);
    assert.doesNotMatch(journal(), /private command|private selection/);
  }
});

test("A03 receipt storage failure keeps a single visible operation and blocks the original card until lookup", async () => {
  for (const [card, decision] of [[approval, allowed], [question, answer]]) {
    const { bench, client, calls, handlers, journal } = setup(["session.read", `pending.${card.kind}`]);
    await bench.load();
    const method = `${card.kind}/respond`;
    handlers["pending/list"] = () => ({ revision: 2, items: [card] });
    handlers[method] = () => ({ submitted: true, settleState: "queued" });
    const [item] = await bench.cards();
    const save = client.native.personalStorageSet;
    let writes = 0;
    client.native.personalStorageSet = async (...args) => {
      if (++writes === 2) throw new Error("storage/unavailable");
      return save(...args);
    };
    await assert.rejects(bench.respond(item, decision), /storage\/unavailable/);
    assert.equal(bench.pendingCount(), 1);
    assert.deepEqual(await bench.cards(), []);
    assert.doesNotMatch(journal(), /private command|private selection/);
    const original = calls.find(c => c.method === method);
    handlers["personal/operation/get"] = ({ operationId }) => ({ operationId, method, resourceId: "s1", status: "completed" });
    await bench.recover();
    assert.equal(bench.pendingCount(), 0);
    assert.equal(bench.getSnapshot().operations.length, 1);
    assert.equal(bench.getSnapshot().operations[0].operationId, original.operationId);
    assert.equal(bench.getSnapshot().operations[0].status, "completed");
    assert.equal(calls.filter(c => c.operationId).length, 1);
  }
});

test("A03 a settled reply is reconciled with the original operation before reporting completion", async () => {
  for (const resourceId of ["s1", "other"]) {
    const { bench, handlers, calls } = setup(["session.read", "pending.approval"]);
    await bench.load();
    handlers["pending/list"] = () => ({ revision: 2, items: [approval] });
    handlers["approval/respond"] = () => ({ submitted: true, settleState: "settled" });
    handlers["personal/operation/get"] = args => ({ ...args, method: "approval/respond", resourceId, status: "completed" });
    const [card] = await bench.cards();
    const result = await bench.respond(card, allowed);
    assert.equal(result.status, resourceId === "s1" ? "completed" : "accepted");
    assert.equal(calls.filter(c => c.method === "approval/respond").length, 1);
    assert.equal(calls.at(-1).args.operationId, result.operationId);
  }
});

function withFile(actions = ["session.read", "file.read"], bytes = Buffer.from("test".repeat(4000))) {
  const f = setup(actions);
  const meta = { name: "answer.md", bytes: bytes.length, kind: "text", inWorkspace: true, previewable: true,
    version: randomBytes(32).toString("base64url") };
  const item = { ...meta, seq: 12, index: 0 };
  f.handlers["file/list"] = () => ({ items: [item], sessionId: "s1", truncated: false });
  f.handlers["file/stat"] = () => meta;
  f.handlers["file/read/abort"] = () => ({});
  f.handlers["file/read"] = args => {
    assert.equal(args.expectedVersion, item.version); assert.deepEqual(args.target, { seq: 12, index: 0 });
    const part = bytes.subarray(args.offset, args.offset + args.length);
    return { offset: args.offset, length: part.length, data: part.toString("base64"), kind: meta.kind, version: meta.version,
      bytes: bytes.length, eof: args.offset + part.length === bytes.length };
  };
  return { ...f, item, meta, bytes };
}

function destination(f, fault = () => {}) {
  const data = Buffer.alloc(f.bytes.length), writes = [], events = [];
  const event = name => { events.push(name); fault(name); };
  const stage = {
    offset: 0, size: 0,
    async writeBytes(bytes) {
      event("stage");
      data.set(bytes, this.offset);
      this.offset += bytes.length;
      this.size = this.offset;
    },
    async readBytes(length) {
      event("read");
      const bytes = data.subarray(this.offset, this.offset + length);
      this.offset += bytes.length;
      return bytes;
    },
    close() { event("close-stage"); },
  };
  return { stage, writes, events, choose: async () => ({
    stage() { event("open-stage"); return stage; },
    create() {
      assert.equal(f.calls.at(-1).method, "file/stat");
      assert.equal(stage.size, f.bytes.length);
      event("create");
      return {
        open() { event("open"); return {
          async writeBytes(bytes) { writes.push(Buffer.from(bytes)); event("write"); },
          close() { event("close"); },
        }; },
        delete() { event("delete"); },
      };
    },
  }) };
}

test("A04 read only a listed immutable declaration, check every range and re-stat after the picker", async () => {
  const f = withFile(); await f.bench.load();
  const files = f.bench.files();
  const { items: [file] } = await files.list();
  await assert.rejects(files.preview({ ...file, seq: 4 }));
  assert.deepEqual(Buffer.from((await files.preview(file)).bytes), f.bytes);
  const saved = destination(f);
  await files.save(file, saved.choose);
  assert.deepEqual(Buffer.concat(saved.writes), f.bytes);
  assert.ok(f.calls.filter(c => c.method === "file/read").length > 2);
  assert.ok(!JSON.stringify(f.calls).includes(file.name));
  const denied = withFile(["session.read"]); await denied.bench.load();
  assert.throws(() => denied.bench.files());
});

test("A04 deny version switches, late data after revocation and malformed or cross-workspace files", async () => {
  for (const patch of [{ inWorkspace: false }, { name: "../secret" }, { path: "/private" }, { version: "" }]) {
    const f = withFile(); await f.bench.load(); Object.assign(f.item, patch);
    await assert.rejects(f.bench.files().list());
  }
  for (const kind of ["switch", "revoke", "version", "chunk"]) {
    const f = withFile(); await f.bench.load();
    const files = f.bench.files(), { items: [file] } = await files.list();
    const read = f.handlers["file/read"];
    if (kind === "chunk") f.handlers["file/read"] = args => ({ ...read(args), offset: 1 });
    const output = destination(f);
    await assert.rejects(files.save(file, async () => {
      if (kind === "switch") f.bench.back();
      if (kind === "revoke") f.revoke();
      if (kind === "version") f.meta.version = randomBytes(32).toString("base64url");
      return output.choose();
    }));
    assert.deepEqual(output.writes, []);
    assert.ok(!output.events.includes("create") && !output.events.includes("stage"), kind);
    if (kind === "switch" || kind === "revoke") assert.deepEqual(output.events, []);
    else assert.deepEqual(output.events, ["open-stage", "close-stage"]);
  }
});

test("A04 same-session resubscription replaces the sensitive panel even when React batches both snapshots", async () => {
  const { bench, calls } = withFile();
  await bench.load();
  const files = bench.files(), { items: [file] } = await files.list();
  const source = readFileSync(new URL("../src/personal/WorkbenchView.tsx", import.meta.url), "utf8");
  const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText, ["exports", "require"]);
  let panel;
  const jsx = (type, props, key) => { if (type === "sensitive") panel = key; return { type, props }; };
  const exports = {}, mocks = { jsx, jsxs: jsx, SessionActions: "sensitive", useCodexColors: () => ({}), useCodexFonts: () => ({}),
    useSyncExternalStore: (_, snapshot) => snapshot(), useEffect() {}, useRef: () => ({}), useState: value => [value],
    text: () => ({}), pendingOperation: () => false, buildChatRows: () => [], transcriptRunRole() {}, chatTurnActive: () => false };
  load(exports, () => mocks);
  const render = () => { panel = undefined; exports.WorkbenchView({ bench }); assert.ok(panel != null); return panel; };
  const before = render();
  bench.receive({ t: "pending_on_host", sessionId: "s1", subId: "sub", pending: true });
  assert.equal(render(), before);
  bench.receive({ t: "sub_end", subId: "sub" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(bench.getSnapshot().chat.sessionId, "s1");
  assert.notEqual(render(), before);
  assert.notEqual(bench.files(), files);
  const count = calls.length;
  await assert.rejects(files.preview(file));
  await assert.rejects(bench.files().preview(file));
  assert.equal(calls.length, count);
});

test("A04 only one directory selection can save, and switching sees the pending export", async () => {
  const f = withFile(); await f.bench.load();
  const files = f.bench.files(), { items: [file] } = await files.list();
  const d = destination(f), picker = Promise.withResolvers(), opened = Promise.withResolvers();
  const first = files.save(file, () => { opened.resolve(); return picker.promise; });
  await opened.promise;
  assert.equal(f.bench.pendingCount(), 1);
  let entered = false;
  await assert.rejects(files.save(file, () => { entered = true; return d.choose(); }));
  assert.equal(entered, false);
  files.cancel();
  picker.resolve(await d.choose());
  await assert.rejects(first);
  assert.equal(f.bench.pendingCount(), 0);
  assert.deepEqual(d.events, []);
});

test("A04 export stages only bounded windows and copies exact empty, single and multi-window files", async () => {
  for (const size of [0, 1, 768 * 1024 + 17]) {
    const f = withFile(undefined, randomBytes(size));
    f.client.context.limits.maxFrameBytes = 256 * 1024;
    await f.bench.load();
    const files = f.bench.files(), { items: [file] } = await files.list();
    const output = destination(f);
    await files.save(file, output.choose);
    assert.deepEqual(Buffer.concat(output.writes), f.bytes);
    assert.ok(output.writes.every(chunk => chunk.length <= 256 * 1024));
    assert.equal(output.events.filter(e => e === "stage").length, f.calls.filter(c => c.method === "file/read").length);
    assert.ok(output.events.includes("close") && output.events.includes("close-stage"));
    assert.ok(!output.events.includes("delete"));
  }
});

test("A04 interrupted or inconsistent remote chunks never produce a public file", async () => {
  for (const fault of ["disconnect", "short", "version", "disk", "last-stat"]) {
    const f = withFile(); await f.bench.load();
    const files = f.bench.files(), { items: [file] } = await files.list();
    const read = f.handlers["file/read"];
    f.handlers["file/read"] = args => {
      const part = read(args);
      if (args.offset === 0) return part;
      if (fault === "disconnect") throw Error("network");
      if (fault === "short") return { ...part, data: "YQ==", length: 1, eof: false };
      if (fault === "version") return { ...part, version: randomBytes(32).toString("base64url") };
      if (fault === "last-stat" && part.eof) f.meta.version = randomBytes(32).toString("base64url");
      return part;
    };
    const d = destination(f, step => { if (fault === "disk" && step === "stage") throw Error("disk"); });
    await assert.rejects(files.save(file, d.choose));
    assert.equal(d.events.at(-1), "close-stage");
    assert.ok(!d.events.includes("create"), fault);
    assert.ok(f.calls.filter(c => c.method === "file/read").length <= 3, fault);
  }
});

test("A04 a maximum-size save crosses both boundaries one window at a time with no whole-file buffer", async () => {
  const f = withFile(), size = DEFAULT_LIMITS.fileMaxBytes, window = DEFAULT_LIMITS.fileReadChunkBytes;
  f.client.context.limits.maxFrameBytes = 1024 * 1024;
  for (const row of [f.item, f.meta]) Object.assign(row, { bytes: size, previewable: false, kind: "binary" });
  // Generate and check each window independently. The fixture never allocates a copy of the full file.
  const part = (offset, length) => Buffer.alloc(length, (offset / window) % 251);
  f.handlers["file/read"] = ({ offset, length, purpose }) => {
    assert.equal(purpose, "download"); assert.equal(length, window);
    const bytes = part(offset, Math.min(length, size - offset));
    return { offset, length: bytes.length, bytes: size, data: bytes.toString("base64"), version: f.meta.version,
      kind: "binary", eof: offset + bytes.length === size };
  };
  let received = 0, released = false;
  const stage = { size: 0, offset: 0,
    async writeBytes(bytes) {
      assert.ok(bytes.length <= window); assert.deepEqual(Buffer.from(bytes), part(this.offset, bytes.length));
      this.offset += bytes.length; this.size = this.offset;
    },
    async readBytes(length) { assert.ok(length <= window); const bytes = part(this.offset, length); this.offset += length; return bytes; },
    close() { released = true; },
  };
  await f.bench.load();
  const files = f.bench.files(), { items: [file] } = await files.list();
  await files.save(file, async () => ({ stage: () => stage, create() {
    assert.equal(stage.size, size); assert.equal(stage.offset, 0);
    return { open: () => ({ async writeBytes(bytes) {
      assert.ok(bytes.length <= window); assert.deepEqual(bytes, part(received, bytes.length)); received += bytes.length;
    }, close() {} }), delete() { assert.fail("unexpected output cancellation"); } };
  } }));
  assert.equal(received, size);
  assert.equal(released, true);
  assert.equal(f.calls.filter(c => c.method === "file/read").length, Math.ceil(size / window));
});

test("A04 writing stops on cancellation, revocation, failed close or a changed source, with cleanup of only the new document", async () => {
  for (const fault of ["open", "read", "write", "close", "cancel", "revoke", "version", "truncated", "delete"]) {
    const f = withFile(undefined, randomBytes(300 * 1024));
    f.client.context.limits.maxFrameBytes = 256 * 1024;
    await f.bench.load();
    const files = f.bench.files(), { items: [file] } = await files.list();
    const d = destination(f, step => {
      if (fault === step || (fault === "delete" && step === "write")) throw Error("provider");
      if (step === "read" && fault === "cancel") files.cancel();
      if (step === "write" && fault === "revoke") f.revoke();
      if (step === "write" && fault === "version") f.meta.version = randomBytes(32).toString("base64url");
    });
    if (fault === "truncated") d.stage.readBytes = async () => new Uint8Array();
    await assert.rejects(files.save(file, d.choose), fault === "delete" ? /file\/cleanup-unknown/ : undefined, fault);
    assert.equal(d.events.filter(e => e === "delete").length, 1, fault);
    assert.equal(d.events.filter(e => e === "close-stage").length, 1, fault);
    if (fault === "cancel") assert.equal(d.writes.length, 0);
    if (fault === "revoke") assert.equal(d.writes.length, 1);
  }
});

test("online reminders use only an authorized current subscription and stop on disposal", async () => {
  const { bench, client } = setup(["session.read", "pending.question"]);
  const alerts = [];
  client.native.configurePersonalAlerts = async (_, __, mode) => mode;
  client.native.publishPersonalAlert = async (...args) => { alerts.push(args); };
  await bench.load();
  const frame = { ...question, t: "question/request", subId: "sub" };
  bench.receive(frame);
  assert.deepEqual(alerts, []);
  await bench.alerts.configure("online");
  bench.receive({ ...frame, subId: "old" });
  bench.receive({ ...frame, sessionId: "other" });
  bench.receive({ ...approval, t: "approval/request", subId: "sub" });
  assert.deepEqual(alerts, []);
  bench.receive(frame); bench.receive(frame);
  assert.deepEqual(alerts.map(a => a[3]), ["show"]);
  assert.equal(JSON.stringify(alerts).includes("private selection"), false);
  bench.receive({ ...frame, t: "interaction/closed", reason: "settled" });
  bench.back(); bench.dispose(); bench.receive(frame);
  assert.deepEqual(alerts.map(a => a[3]), ["show", "dismiss", "clear"]);
});
