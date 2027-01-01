import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { metrics } from "../src/ui/codex/palette.ts";

// Run actual JSX handlers with the same lightweight native stand-ins as the route/confirmation tests.
function mount() {
  const source = readFileSync(new URL("../src/ui/codex/BotCoordCard.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const state = [], calls = [], effects = [], exports = {};
  const jsx = (type, props) => ({ type, props });
  let cursor;
  const modules = {
    react: { useEffect(effect) { effects.push(effect); }, useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], next => { state[i] = next; }];
    } },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { Text: "Text", View: "View", Keyboard: { dismiss() {} } },
    "./tokens.ts": { metrics, useCodexColors: () => ({}), useCodexFonts: () => metrics.font },
    "./Primitives.tsx": { ActionButton: "Button", Card: "Card", Hint: "Hint", text() {} },
    "./Sheet.tsx": { CodexSheet: "Sheet" },
  };
  compileFunction(outputText, ["require", "exports"])(name => modules[name], exports);
  const store = { refresh: page => calls.push(["refresh", page]), decide: (...args) => calls.push(["decide", ...args]) };
  const entry = { confirmId: "one", expiresAt: Date.now() + 60_000,
    preview: { title: "检查项目", summary: "核对", action: "send_to_session", sessionName: "开发", sessionId: "session-12345678",
      hostName: "Mac", workspaceName: "项目", instruction: "看首页" } };
  const snapshot = { online: true, busy: false, goals: [], pending: [entry] };
  const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
  const render = () => {
    cursor = 0;
    const tree = nodes(exports.BotCoordCard({ store, snapshot, pending: snapshot.pending, bottomInset: 0 }));
    for (const effect of effects.splice(0)) effect()?.();
    return tree;
  };
  return { snapshot, calls, entry, render, sheet: () => render().find(n => n.type === "Sheet")?.props,
    button: label => render().find(n => n.props.label === label)?.props,
    text: () => render().filter(n => ["Text", "Hint"].includes(n.type)).flatMap(n => n.props.children).join("") };
}

test("暂缓单项的原入口只核对指定项，不用取消或整组暂停替代", () => {
  const { snapshot, calls, button, text, sheet } = mount();
  snapshot.pending = [];
  snapshot.goals = [{ goal: { goalId: "g", title: "日常任务" }, items: [], events: [] }];
  snapshot.plan = { goalId: "g", summary: { received: 1, total: 2, successful: 0, failed: 0 }, items: [
    { itemId: "run", label: "运行中的任务", route: "ordinary", delivery: "accepted", execution: "running" },
    { itemId: "next", label: "核对库存", route: "ordinary", delivery: "prepared", execution: "unknown", freshness: "current", ready: true },
  ] };
  snapshot.focusItemId = "next";
  assert.equal(sheet().visible, true);
  assert.match(text(), /第2项.*核对库存.*待投递.*无法单独暂停/);
  assert.doesNotMatch(text(), /运行中的任务|可按原入口执行/);
  assert.equal(button("取消此事项"), undefined);
  assert.equal(button("暂停未发事项"), undefined);
  assert.deepEqual(calls, []);
});

test("T29 查看和关闭不作决定，二次确认绑定当前预览，换卡或关面板后重新核对", () => {
  const { entry, snapshot, calls, button, text, sheet } = mount();
  button("普通派发待确认 · 1").onPress();
  assert.equal(sheet().visible, true);
  assert.match(text(), /普通派发.*Mac.*项目.*接续.*12345678.*脱敏.*看首页/);
  button("允许本次派发").onPress();
  assert.ok(button("再次点击 · 确认派发"));
  snapshot.pending = [{ ...entry, revision: 2 }];
  assert.equal(button("再次点击 · 确认派发"), undefined);
  button("允许本次派发").onPress();
  sheet().onClose();
  assert.equal(button("再次点击 · 确认派发"), undefined);
  assert.deepEqual(calls, [["refresh", undefined]]);
  button("普通派发待确认 · 1").onPress();
  button("允许本次派发").onPress();
  button("再次点击 · 确认派发").onPress();
  assert.deepEqual(calls.at(-1), ["decide", snapshot.pending[0], true]);
  button("拒绝派发").onPress();
  assert.deepEqual(calls.at(-1), ["decide", snapshot.pending[0], false]);
});

test("B 清空后即使复用原对象也必须重新点两次才允许派发", () => {
  const { entry, snapshot, calls, button, render, text } = mount();
  button("普通派发待确认 · 1").onPress();
  button("允许本次派发").onPress();
  assert.ok(button("再次点击 · 确认派发"));
  snapshot.pending = [];
  render();
  assert.doesNotMatch(text(), /看首页/);
  snapshot.pending = [entry];
  assert.equal(button("再次点击 · 确认派发"), undefined);
  button("允许本次派发").onPress();
  assert.deepEqual(calls, [["refresh", undefined]]);
});

test("T07 收起时保留最新重要摘要，普通进度不覆盖异常，终态更新原入口，不弹窗不发请求", () => {
  const { snapshot, button, sheet, calls } = mount();
  const events = [{ eventId: "a", occurredAt: 1, kind: "failure", summary: "检查失败" }];
  snapshot.goals = [{ goal: { title: "甲" }, items: [], events, syncedAt: 1 }];
  assert.ok(button("普通派发待确认 · 1"));
  snapshot.pending = [];
  assert.ok(button("异常 · 检查失败"));
  events.push({ eventId: "b", occurredAt: 2, kind: "progress", summary: "仍在处理" });
  assert.ok(button("异常 · 检查失败"));
  events.push({ eventId: "c", occurredAt: 3, kind: "final", summary: "核实结束" });
  assert.ok(button("最终结果 · 核实结束"));
  assert.equal(sheet().visible, false);
  assert.deepEqual(calls, []);
});

test("T07 同事项后续受理运行才解除投递异常，收起和读屏一致，历史不变", () => {
  const { snapshot, render, calls, text, sheet } = mount();
  const item = { itemId: "i", route: "ordinary", delivery: "accepted", execution: "running", pending: "none",
    revision: 4, freshness: "current", updatedAt: 10 };
  const failure = { itemId: "i", eventId: "f", seq: 3, revision: 3, occurredAt: 10, kind: "failure", summary: "回执未到" };
  const progress = { ...failure, eventId: "p", seq: 4, revision: 4, kind: "progress", summary: "新的运行证据" };
  const goal = { goal: { goalId: "g", title: "甲" }, items: [item], events: [
    { ...failure, seq: 2, revision: 2, kind: "closed", summary: "等待投递结果" }, failure, progress], lastSeq: 4, syncedAt: 10 };
  snapshot.goals = [goal];
  const entry = expected => {
    const { label, accessibilityLabel } = render().find(n => n.type === "Button").props;
    assert.equal(label, expected);
    assert.equal(accessibilityLabel, expected);
  };
  entry("普通派发待确认 · 1");
  snapshot.pending = [];
  const original = structuredClone(goal);
  entry("已受理 · 运行中");
  snapshot.online = false;
  entry("本话题跟进 · 离线只读");
  snapshot.online = true;
  entry("已受理 · 运行中");
  assert.deepEqual(calls, []);
  render().find(n => n.type === "Button").props.onPress();
  assert.match(text(), /已受理 · 运行中.*回执未到.*新的运行证据/);
  sheet().onClose();
  entry("已受理 · 运行中");
  assert.deepEqual(goal, original);
  assert.deepEqual(calls, [["refresh", undefined]]);
});

test("T07 异常不能被别的事项、别的目标、旧快照或无对应修订的进度解除", () => {
  const { snapshot, render, calls } = mount();
  snapshot.pending = [];
  const running = { route: "ordinary", itemId: "a", delivery: "accepted", execution: "running", freshness: "current", revision: 4 };
  const failure = { itemId: "a", seq: 5, revision: 3, kind: "failure", occurredAt: 10, summary: "未核实" };
  const progress = { itemId: "a", seq: 6, revision: 4, kind: "progress", occurredAt: 10, summary: "进度" };
  const goal = { goal: { goalId: "g" }, items: [running], events: [failure, progress], lastSeq: 6 };
  const check = () => {
    const { label, accessibilityLabel } = render().find(n => n.type === "Button").props;
    assert.equal(label, "异常 · 未核实");
    assert.equal(accessibilityLabel, label);
  };
  for (const patch of [{ execution: "failed" }, { delivery: "unknown" }, { revision: 3 }, { revision: 5 }, { route: "managed" }]) {
    snapshot.goals = [{ ...goal, items: [{ ...running, ...patch }] }];
    check();
  }
  for (const patch of [{ seq: 4 }, { revision: 3 }, { itemId: "b" }]) {
    snapshot.goals = [{ ...goal, events: [failure, { ...progress, ...patch }] }];
    check();
  }
  const other = { ...running, itemId: "b", execution: "failed" };
  const unresolved = { ...failure, seq: 1, itemId: "b", occurredAt: 1 };
  const recovered = { ...failure, summary: "已过时的投递异常" };
  snapshot.goals = [{ ...goal, items: [other, running], events: [unresolved, recovered, progress] }];
  check();
  snapshot.goals = [{ ...goal, events: [recovered, progress] }, { goal: { goalId: "other" }, items: [other], events: [unresolved] }];
  check();
  assert.deepEqual(calls, []);
});

test("T07 同目标同一时刻的多事项按事件序号显示最新失败", () => {
  const { snapshot, render, calls } = mount();
  snapshot.pending = [];
  snapshot.goals = [{ goal: { goalId: "g" }, lastSeq: 3,
    items: [{ itemId: "a", route: "ordinary", delivery: "accepted", execution: "failed", revision: 2 }],
    events: [
      { itemId: "a", seq: 1, revision: 1, occurredAt: 200, kind: "closed", summary: "已认领" },
      { itemId: "b", seq: 2, revision: 1, occurredAt: 200, kind: "closed", summary: "已受理" },
      { itemId: "a", seq: 3, revision: 2, occurredAt: 200, kind: "failure", summary: "本轮执行失败" },
    ] }];
  const { label, accessibilityLabel } = render().find(n => n.type === "Button").props;
  assert.equal(label, "异常 · 本轮执行失败");
  assert.equal(accessibilityLabel, label);
  assert.deepEqual(calls, []);
});

test("T07/T30 离线、忙碌和过期只读，个人/受管与工作台审批不共用普通派发决定", () => {
  const { entry, snapshot, calls, button, text, render, sheet } = mount();
  snapshot.online = false;
  button("普通派发待确认 · 1 · 离线只读").onPress();
  for (const patch of [{ online: false }, { online: true, busy: true }, { busy: false, pending: [{ ...entry, expiresAt: 1 }] }]) {
    Object.assign(snapshot, patch);
    for (const label of ["允许本次派发", "拒绝派发"]) {
      assert.equal(button(label).disabled, true);
      button(label).onPress();
    }
  }
  assert.deepEqual(calls, []);
  sheet().onClose();
  snapshot.pending = [];
  assert.equal(render().length, 0);
  snapshot.goals = [{ goal: { title: "原话题目标" }, items: ["ordinary", "personal", "managed"].map(route => ({
    itemId: route, route, delivery: "accepted", execution: "unknown", freshness: "stale", pending: "approval", updatedAt: 20,
  })), events: [{ eventId: "event", occurredAt: 10, kind: "milestone", summary: "已找到问题" }], syncedAt: 100 }];
  assert.equal(text(), "");
  snapshot.online = false;
  button("本话题跟进 · 离线只读").onPress();
  assert.match(text(), /原话题目标.*普通派发.*已受理.*结果待核实.*可能过期.*原工作台.*个人队列.*受管任务.*阶段成果.*已找到问题/);
  assert.doesNotMatch(text(), /已完成|执行成功/);
  assert.equal(button("允许本次派发"), undefined);
  assert.equal(button("拒绝派发"), undefined);
  assert.match(text(), /离线只读/);
  assert.equal(button("刷新"), undefined);
  assert.deepEqual(calls, []);
});

for (const [delivery, execution, summary] of [["accepted", "running", "原请求执行中"], ["denied", "unknown", "绑定已失效，请重新预览"],
  ["unknown", "unknown", "投递结果待核实，请在原电脑查证"], ["sending", "unknown", "正在投递"]]) {
  test(`C ${delivery} 仅展示能核实的认领事实，失效不冒充本人拒绝`, () => {
    const { snapshot, button, calls, text } = mount();
    snapshot.pending = [];
    snapshot.decision = { confirmId: "one", state: "claimed" };
    snapshot.goals = [{ goal: { title: "电脑任务" }, items: [{ route: "ordinary", itemId: "other", delivery,
      execution, pending: "none", freshness: "current", updatedAt: 20 }], events: [{ eventId: "e", kind: "progress", occurredAt: 20, summary }], syncedAt: 20 }];
    button("本话题跟进").onPress();
    assert.ok(text().includes(summary));
    if (delivery === "sending") assert.match(text(), /发送中/);
    else assert.doesNotMatch(text(), /等待投递回执/);
    if (delivery === "denied") assert.doesNotMatch(text(), /已拒绝/);
    assert.deepEqual(calls, [["refresh", undefined]]);
  });
}
