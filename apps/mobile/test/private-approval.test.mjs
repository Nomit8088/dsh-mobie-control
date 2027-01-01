import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as selectors from "../src/chat/private-approval.ts";
import { createNotificationCenter } from "../src/store/notification-center.ts";
import * as navigation from "../src/store/notification-navigation.ts";
import { metrics } from "../src/ui/codex/palette.ts";
import * as helpers from "../src/ui/codex/bot-ui-helpers.ts";
const { formatRemainingTtl } = helpers;

const noop = () => {};
const target = { nodeId: "n", botId: "bot" };
const destination = { ...target, kind: "bot-confirm", threadId: "original", confirmId: "third" };
const key = navigation.targetKeyForDestination(destination);
const signal = { destination, eventId: "evt", kind: "bot/confirm-request", urgent: true, domain: "bot", targetKey: key,
  sourceLabel: "Bot", occurredAt: Date.now() };
const context = { ...target, threadId: "main", leaseExpiresAt: Date.now() + 90_000, policyExpiresAt: Date.now() + 90_000 };
const snapshot = () => ({ ...target, connectionState: "connected", context, activeThreadId: "original", connectionSerial: 1,
  pendingConfirmations: [], privateCards: [card("first", 10), card("third", 30), card("second", 20)] });
function card(confirmId, updatedAt) {
  return { confirmId, updatedAt, turnId: "turn", toolCallId: "tool", argsDigest: "digest", source: { threadId: "original" },
    title: "添加评论", target: `项目 / ${confirmId}`, risk: "成员可见", impact: "新增一条评论", decision: "pending",
    mode: "detached", execution: "not_started", needsSecondCheck: true, revision: 1, expiresAt: Date.now() + 60_000 };
}

test("当前题内仅保留获权、未过期且未处理的卡，最早的在前，旧快照不能复活旧卡", () => {
  const active = snapshot();
  const old = { confirmation: { ...card("old", 1), createdAt: 15 } };
  const expired = { ...card("expiring", 2), expiresAt: 110 };
  active.privateServerOffset = 10;
  active.privateCards.push({ ...card("other", 1), source: { threadId: "elsewhere" } }, expired,
    { ...card("done", 1), decision: "declined", execution: "not_executed" });
  const legacy = [old, { confirmation: card("done", 1) }, { confirmation: card("second", 0) }];
  assert.deepEqual(selectors.pendingApprovalIds(active, legacy, 100), ["first", "old", "second", "third"]);
  assert.deepEqual(selectors.pendingApprovalIds({ ...active, revokedReason: "lost" }, legacy), []);
  assert.deepEqual(selectors.pendingApprovalIds({ ...active, offlineReadOnly: true }, legacy), []);
  assert.equal(selectors.currentApproval(active, "other"), undefined);
});

test("审批决定与执行状态保持独立，未执行、失败和未知不表示成功", () => {
  const outputs = ["waiting", "running", "succeeded", "failed", "not_executed", "unknown"].map(execution =>
    selectors.approvalStatus({ decision: "approved", execution }));
  assert.ok(outputs.every(item => item.decision === "已允许一次"));
  assert.equal(selectors.approvalStatus({ decision: "approved", allowTurnGrant: true, grantScope: "turn", execution: "failed" }).decision, "已允许本回合");
  assert.equal(selectors.approvalStatus({ decision: "approved", allowTurnGrant: true, execution: "unknown" }).decision, "已允许");
  assert.deepEqual(outputs.map(item => item.execution), ["等待开始", "正在执行", "执行成功", "执行失败", "未执行", "执行结果待核实"]);
  assert.equal(selectors.approvalStatus({ decision: "declined", execution: "not_executed" }).decision, "已拒绝");
});

test("只有完整详情、当前题当前修订可批准，本回合授权还要求原现场命令许可", () => {
  const active = snapshot();
  const current = active.privateCards[0];
  const loaded = { card: current, details: [{ label: "命令", value: "运行测试" }], complete: true };
  const options = patch => selectors.approvalOptions(active, { ...loaded, ...patch });
  assert.equal(options().canApprove, true);
  active.privateChecking = [current.confirmId];
  assert.equal(options().canApprove, false);
  assert.equal(options().canReject, false);
  assert.ok(!selectors.pendingApprovalIds(active, []).includes(current.confirmId));
  active.privateChecking = [];
  assert.equal(options({ complete: false }).canApprove, false);
  assert.equal(options({ complete: false }).canReject, true);
  assert.equal(options({ details: [] }).canApprove, false);
  assert.equal(options({ card: { ...current, revision: 2 } }).canReject, false);
  for (const patch of [{ target: "另一项目" }, { risk: "另一风险" }, { needsSecondCheck: false }, { mode: "live" }, { argsDigest: "stale" }]) {
    assert.equal(options({ card: { ...current, ...patch } }).canApprove, false);
  }
  Object.assign(current, { allowTurnGrant: true, needsSecondCheck: false });
  active.pendingConfirmations = [{ confirmation: { ...current, toolName: "bot_computer_exec" } }];
  assert.equal(options().canGrantTurn, false);
  current.mode = "live";
  assert.equal(options().canGrantTurn, true);
  active.pendingConfirmations[0].confirmation.toolName = "bot_dsh_dispatch";
  assert.equal(options().canGrantTurn, false);
  current.mode = "dispatch";
  assert.equal(options().canApprove, false);
  active.activeThreadId = "elsewhere";
  assert.equal(options().canReject, false);
});

// Exercise the production TSX and effects. Native widgets are leaves, as in p5-loop-ui.
const compiled = new Map();
const nodes = root => Array.isArray(root) ? root.flatMap(nodes) : root?.props ? [root, ...nodes(root.props.children)] : [];
const jsx = (type, props, key) => ({ type, props, key });
const stub = new Proxy({}, { get: (_, name) => name });
function mount(t, file, name, modules = {}, onStoreChange) {
  if (!compiled.has(file)) {
    const source = readFileSync(new URL(`../src/${file}.tsx`, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, { compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    } });
    compiled.set(file, compileFunction(outputText, ["require", "exports"]));
  }
  const components = new Map(), effects = [];
  let hooks;
  let cursor = 0;
  function useState(value) {
    const i = cursor++;
    // An async preview may resolve after a child rendered. Keep its setter on the original component.
    const owner = hooks;
    if (!(i in owner)) owner[i] = typeof value === "function" ? value() : value;
    return [owner[i], next => { owner[i] = typeof next === "function" ? next(owner[i]) : next; }];
  }
  function useMemo(factory, deps) {
    const [slot] = useState({});
    if (!slot.deps || !deps || deps.some((value, i) => value !== slot.deps[i])) {
      slot.deps = deps;
      slot.value = factory();
    }
    return slot.value;
  }
  function useEffect(fn, deps) {
    const [effect] = useState({});
    useMemo(() => effects.push(() => { effect.cleanup?.(); effect.cleanup = fn(); }), deps);
  }
  const imports = {
    react: { memo: f => f, useState, useRef: current => useState({ current })[0], useMemo, useCallback: (fn, deps) => useMemo(() => fn, deps),
      useEffect, useLayoutEffect: useEffect, useSyncExternalStore: (subscribe, read) => {
        if (onStoreChange) useEffect(() => typeof subscribe === "function" ? subscribe(onStoreChange) : undefined, [subscribe]);
        return read();
      } },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { Text: "Text", View: "View", TextInput: "Input", AppState: { currentState: "active" },
      StyleSheet: { create: style => style }, BackHandler: { addEventListener: () => ({ remove: noop }) } },
    "tokens.ts": { metrics, useCodexColors: () => ({}), useCodexFonts: () => metrics.font },
    "Primitives.tsx": { ActionButton: "Button", text: noop }, "private-approval.ts": selectors,
    "bot-ui-helpers.ts": { formatRemainingTtl }, "notification-navigation.ts": navigation,
    "useScreenInsets.ts": { useScreenInsets: () => ({ bottom: 0 }) }, "platform-session-recovery.ts": { recoveryDraftText: () => "" },
    ...modules,
  };
  const exports = {};
  compiled.get(file)(id => imports[id] ?? imports[id.split("/").at(-1)] ?? stub, exports);
  t.after(() => { for (const component of components.values()) for (const hook of component) hook?.cleanup?.(); });
  return (props, render = exports[name]) => {
    if (!components.has(render)) components.set(render, []);
    hooks = components.get(render);
    cursor = 0;
    const raw = render(props);
    for (const effect of effects.splice(0)) effect();
    return name === "usePrivateApprovalLocation" ? raw : nodes(raw);
  };
}

test("待办列表可选非首项，只有详情真实打开才确认可见，单击决定与连点共用锁", async t => {
  const active = snapshot(), events = [], writes = [];
  const store = { getSnapshot: () => ({ active }), loadPrivateCard: async id => ({ card: selectors.currentApproval(active, id),
    details: [{ label: "全文", value: "内容" }], complete: true }),
    decidePrivateCard: async (item, decision) => { writes.push([item.confirmId, decision]); return true; } };
  const list = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalList");
  const rows = list({ store, visible: true, history: false, onClose: noop, onSelect: id => events.push(id) });
  rows.filter(row => row.type === "SheetRow")[2].props.onPress();
  assert.deepEqual(events, ["third"]);
  const render = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalDetails");
  const props = { store, confirmId: "third", onClose: noop, onShown: () => events.push("shown") };
  render(props);
  await Promise.resolve();
  const loaded = render(props);
  assert.deepEqual(events, ["third"]);
  loaded.find(row => row.type === "CodexSheet").props.onShown();
  render(props);
  assert.deepEqual(events, ["third"]);
  loaded.find(row => row.props.onLayout).props.onLayout({ nativeEvent: { layout: { width: 280, height: 100 } } });
  const control = render(props).find(row => row.type?.name === "DecisionControls");
  assert.deepEqual(events, ["third", "shown"]);
  const buttons = () => render(control.props, control.type);
  assert.equal(buttons().find(row => row.type === "Input"), undefined);
  assert.equal(writes.length, 0);
  const submit = buttons().find(row => row.props.label === "允许").props.onPress;
  await Promise.all([submit(), submit()]);
  assert.deepEqual(writes, [["third", { approved: true, grantScope: "once" }]]);
});

test("V3 兼容审批复杂项先展开核对，允许无二次确认，不完整或未知时不能提交", t => {
  const submitted = [];
  const render = mount(t, "ui/codex/BotConfirmationCard", "BotConfirmationCard", {
    "Motion.tsx": { useHaptics: () => noop }, "bot-ui-helpers.ts": helpers,
  });
  const confirmation = { ...card("old", 1), toolName: "bot_google_gmail_write", argsPreview: { 收件人: "a@example.org", 主题: "变更", 正文全文: "验收" } };
  const draw = patch => render({ privateChat: true, confirmation, answerable: true, busy: false, onRespond: d => submitted.push(d), ...patch });
  const button = (label, patch) => draw(patch).find(row => row.props.label === label)?.props;
  assert.equal(button("允许"), undefined);
  button("核对操作").onPress();
  assert.deepEqual(submitted, []);
  assert.equal(button("允许").disabled, false);
  button("允许").onPress();
  assert.deepEqual(submitted, [{ approved: true }]);
  assert.equal(button("允许", { error: "未知" }), undefined);
  assert.equal(button("允许", { confirmation: { ...confirmation, argsDigest: "new" } }), undefined);
  assert.equal(button("允许", { confirmation: { ...confirmation, argsPreview: { 正文全文: "节选…" } } }).disabled, true);
});

test("V3 简单卡完整加载后单击允许，快速连点即使落到邻项也只提交一次", async t => {
  const active = snapshot(), submitted = [];
  for (const card of active.privateCards) card.needsSecondCheck = false;
  const store = { getSnapshot: () => ({ active }), loadPrivateCard: async id => ({ card: selectors.currentApproval(active, id),
    details: [{ label: "操作", value: "查看" }], complete: true }),
    decidePrivateCard: async (item, choice) => { submitted.push([item.confirmId, choice]); return true; } };
  const draw = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalCard");
  const controls = id => draw({ store, confirmId: id }).find(row => row.type?.name === "DecisionControls");
  const buttons = node => draw(node.props, node.type).filter(row => row.type === "Button").map(row => row.props);
  const first = controls("first");
  assert.equal(buttons(first).find(b => b.label === "允许").disabled, true);
  await Promise.resolve();
  const approve = buttons(controls("first")).find(b => b.label === "允许");
  assert.equal(approve.disabled, false);
  await Promise.all([approve.onPress(), approve.onPress()]);
  const reject = buttons(controls("second")).find(b => b.label === "拒绝");
  await reject.onPress();
  assert.deepEqual(submitted, [["first", { approved: true, grantScope: "once" }]]);
});

for (const mode of ["edit", "ask"]) test(`V3 详情改稿 ${mode} 只更新预览，连点不重复提交`, async t => {
  const active = snapshot(), edits = [], current = active.privateCards[0];
  const detail = { card: current, details: [{ label: "评论全文", value: "原文" }], editable: [{ key: "body", value: "原文" }], complete: true };
  const store = { getSnapshot: () => ({ active }), loadPrivateCard: async () => detail,
    revisePrivateCard: async (card, changes) => { edits.push([card.confirmId, changes]); return null; },
    decidePrivateCard: () => assert.fail("改稿不得代为审批") };
  const draw = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalDetails");
  const props = { store, confirmId: "first", initialEdit: { mode, revision: current.revision }, onClose: noop };
  draw(props);
  await Promise.resolve();
  const editor = draw(props).find(row => row.type?.name === "EditPreview");
  const form = () => draw(editor.props, editor.type);
  assert.equal(form().find(row => row.type === "Button").props.disabled, true);
  form().find(row => row.type === "Input").props.onChangeText("修改内容");
  const save = form().find(row => row.type === "Button").props;
  assert.equal(save.disabled, false);
  await Promise.all([save.onPress(), save.onPress()]);
  assert.deepEqual(edits, [["first", mode === "ask" ? { prompt: "修改内容" } : { changes: [{ key: "body", value: "修改内容" }] }]]);
});

test("现场预览不完整时禁止同意，要求重新生成只填写拒因，单击拒绝才提交", async t => {
  const active = snapshot(), decisions = [];
  const item = { ...active.privateCards[1], mode: "live" };
  active.privateCards = [item];
  const store = { getSnapshot: () => ({ active }), loadPrivateCard: async () => ({ card: item, details: [], complete: false }),
    decidePrivateCard: async (_, decision) => { decisions.push(decision); return true; } };
  const render = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalDetails");
  const props = { store, confirmId: item.confirmId, initialApproval: item, onClose: noop };
  render(props);
  await Promise.resolve();
  const control = render(props).find(row => row.type?.name === "DecisionControls");
  const buttons = () => render(control.props, control.type);
  const button = label => buttons().find(row => row.props.label === label)?.props;
  assert.equal(button("允许").disabled, true);
  assert.equal(button("再次确认 · 允许一次"), undefined);
  assert.ok(button("填写重新生成请求"));
  button("填写重新生成请求").onPress();
  assert.deepEqual(decisions, []);
  const input = buttons().find(row => row.type === "Input").props;
  assert.match(input.value, /重新生成/);
  input.onChangeText("请重新生成预览，并说明具体选项");
  assert.equal(button("填写重新生成请求"), undefined);
  await button("拒绝").onPress();
  assert.deepEqual(decisions, [{ approved: false, reason: "请重新生成预览，并说明具体选项" }]);
});

test("用户接管后跳过的现场操作在历史行和详情同时显示已允许、未执行", async t => {
  const active = snapshot();
  const item = { ...card("skipped", 1), mode: "live", decision: "approved", grantScope: "once", execution: "not_executed" };
  active.privateCards = [item];
  const store = { getSnapshot: () => ({ active }), loadPrivateCard: async () => ({ card: item, details: [], complete: false }) };
  const list = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalList");
  assert.match(list({ store, visible: true, history: true }).find(row => row.type === "SheetRow").props.note, /已允许一次 · 未执行/);
  const render = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalDetails");
  const props = { store, confirmId: item.confirmId, onClose: noop };
  render(props);
  await Promise.resolve();
  const result = render(props).find(row => row.type?.name === "Result");
  const text = render(result.props, result.type).filter(row => row.type === "Text").map(row => row.props.children).flat();
  assert.ok(text.includes("已允许一次") && text.includes("未执行") && !text.includes("执行成功"));
});

test("回包丢失时只能查证原卡，不能点按批准或拒绝", async t => {
  const active = snapshot();
  active.privateChecking = ["third"];
  const refreshed = [];
  const store = { getSnapshot: () => ({ active }), verifyPrivateDecision: async id => { refreshed.push(id); } };
  const render = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalCard");
  const cardView = render({ store, confirmId: "third" });
  const checking = cardView.find(row => row.type?.name === "CheckDecision");
  assert.ok(checking);
  assert.ok(!cardView.some(row => row.type?.name === "DecisionControls" || row.props.label === "允许" || row.props.label === "拒绝"));
  render(checking.props, checking.type).find(row => row.props.label === "核实原请求").props.onPress();
  assert.deepEqual(refreshed, ["third"]);
});

test("仅历史列表可选已拒绝记录，详情晚到时撤权不露出正文或报告可见", async t => {
  const active = snapshot();
  const done = { ...card("resolved", 1), decision: "declined", execution: "not_executed" };
  active.privateCards.push(done);
  let resolve, shown = 0, unavailable = 0;
  const store = { getSnapshot: () => ({ active }), loadPrivateCard: () => new Promise(done => { resolve = done; }) };
  const list = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalList");
  const entries = history => list({ store, visible: true, history, onClose: noop, onSelect: noop }).filter(row => row.type === "SheetRow");
  assert.equal(entries(false).length, 3);
  assert.match(entries(true)[3].props.note, /已拒绝 · 未执行/);
  const detail = mount(t, "ui/codex/PrivateApproval", "PrivateApprovalDetails");
  const props = { store, confirmId: done.confirmId, onClose: noop, onShown: () => shown++, onUnavailable: () => unavailable++ };
  detail(props).find(row => row.type === "CodexSheet").props.onShown();
  active.revokedReason = "revoked";
  assert.deepEqual(detail(props), []);
  resolve({ card: done, details: [{ label: "全文", value: "晚到的正文" }], complete: true });
  await Promise.resolve();
  assert.deepEqual(detail(props), []);
  assert.equal(shown, 0);
  assert.equal(unavailable, 1);
});

test("CET-070 交付文件重试须重新解析，失权关闭预览并拒绝旧重试", async t => {
  const active = snapshot();
  const registration = { registrationId: "reg" };
  const coord = { hostId: "h1", sessionId: "s1", name: "report.md", seq: 11, index: 0 };
  let granted = true, reads = 0, retries = 0, closed = 0;
  const listeners = new Set();
  const dispatch = { subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
  const pending = Promise.withResolvers();
  let visible;
  const business = {
    getSnapshot: () => ({ active: { hostId: "h1" }, sessionId: "s1", caps: ["file/resource"], preview: { name: "report.md" } }),
    readFile: async ({ seq }) => {
      if (++reads === 1) throw new Error("offline");
      if (seq === 12) await pending.promise;
    },
    readPreviewResources: async () => assert.fail("revoked preview must not request linked files"),
    closeFile: () => closed++,
  };
  const state = { routes: [{ name: "bot_chat", ...target }], deps: {
    botStore: { getSnapshot: () => ({ active, personal: {} }), isCurrentDshConnection: ctx => ctx === active.context,
      subscribe: () => noop, spaces: { subscribe: () => noop }, privateDispatch: dispatch },
    platformAccount: { getAuthorizedSession: noop, currentGeneration: () => 1 },
    platformOverlay: { getApprovedRegistration: () => registration, getReadyRegistrationId: () => registration.registrationId },
    platformBusiness: business,
  } };
  const render = mount(t, "screens/AppNavigator", "AppNavigator", {
    "AppStoreProvider.tsx": { useAppStoreApi: () => ({ getState: () => state }), useAppStore: selector => selector(state) },
    "react-native": { AppState: { currentState: "active", addEventListener: () => ({ remove: noop }) }, BackHandler: { addEventListener: () => ({ remove: noop }) } },
    "platform-computers.ts": { computerPresentation: () => ({ title: "电脑" }), emptyComputers: noop },
    "platform-transport.ts": { platformGenerationMatches: (a, b) => a === b },
    "bot-dsh-view.ts": { openBotDshReceipt: async () => "opened" },
  }, () => { visible = preview(); });
  const open = render().find(row => row.type === "BotChatScreen").props.onOpenDshFile;
  const preview = () => render().find(row => row.type === "DeliverablePreviewModal")?.props;
  const retry = async () => { retries++; };
  open(coord, () => granted, retry);
  await new Promise(resolve => setImmediate(resolve));
  const failed = preview();
  assert.equal(failed.error.message, "offline");
  assert.equal(failed.subtitle, "文件声明");
  assert.equal(failed.textPreview, null);
  failed.onRetry();
  assert.equal(retries, 1);
  assert.equal(reads, 1);
  assert.equal(preview(), undefined);
  open(coord, () => granted, retry);
  await new Promise(resolve => setImmediate(resolve));
  const shown = preview();
  assert.equal(shown.textPreview.name, "report.md");
  assert.equal(shown.subtitle, "交付文件");
  assert.equal(listeners.size, 1);
  visible = shown;
  granted = false;
  for (const notify of [...listeners]) notify();
  assert.equal(visible, undefined);
  assert.deepEqual(await shown.loadResources(["image.png"]), {});
  assert.equal(preview(), undefined);
  assert.equal(listeners.size, 0);
  assert.equal(closed, 2);
  shown.onRetry();
  assert.equal(retries, 1);

  granted = true;
  open({ ...coord, seq: 12 }, () => granted, retry);
  await new Promise(resolve => setImmediate(resolve));
  visible = preview();
  assert.equal(visible.loading, true);
  assert.equal(visible.subtitle, "文件声明");
  granted = false;
  for (const notify of [...listeners]) notify();
  assert.equal(visible, undefined);
  assert.equal(closed, 3);
  open({ ...coord, seq: 13 }, () => true, retry);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(preview().textPreview.name, "report.md");
  pending.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(preview().textPreview.name, "report.md");
  assert.equal(closed, 3, "the old read must not close the new authorized preview");
  preview().onClose();
  assert.equal(preview(), undefined);
  assert.equal(listeners.size, 0);
});

function fixture(t, cold = false, hint = false) {
  const active = snapshot();
  active.connectionState = cold ? "connecting" : "connected";
  active.activeThreadId = "main";
  let reads = 0, push, native, login = "me";
  const prefs = { getSnapshot: () => ({ unread: { [key]: { urgentCount: 1 } }, dnd: {}, mutedTargets: {} }),
    recordUnread: noop, decrementUrgent: noop, markRead: k => { assert.equal(k, key); reads++; } };
  const center = createNotificationCenter({ prefs });
  const listeners = new Set(), stateListeners = new Set();
  const lookups = [];
  const AppState = { currentState: "active", addEventListener(_, fn) { stateListeners.add(fn); return { remove: () => stateListeners.delete(fn) }; } };
  const botStore = { getSnapshot: () => ({ active, personal: {} }), subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    findPersonalBot: noop, coord: { getSnapshot: () => null, subscribe: () => noop },
    loadPrivateCard: async id => {
      lookups.push([active.activeThreadId, id]);
      const card = active.privateCards.find(row => row.confirmId === id);
      return card ? { card } : null;
    },
    refreshPushThread: async (id, current) => { if (!current() || id !== "original") return false; active.activeThreadId = id; return true; } };
  const state = { routes: [{ name: "home" }], showToast: noop, deps: { botStore, notificationCenter: center, notificationPrefs: prefs,
    platformAccount: { getAuthorizedSession: () => ({ loginSessionId: login }) },
    platformPush: { observeBotOpens: listener => { push = listener; return noop; }, canReadBotOpen: () => true },
    observePlatformNotificationTaps: (_, listener) => { native = listener; return noop; } } };
  if (hint) {
    const source = readFileSync(new URL("../src/native/platform-notification-taps.ts", import.meta.url), "utf8");
    const taps = {};
    compileFunction(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
      ["require", "exports"])(name => name === "react-native" ? { AppState } : name.endsWith("notification-navigation.ts")
        ? navigation : { PRIVATE_CHAT_V2: true }, taps);
    let queue = [];
    state.deps.observePlatformNotificationTaps = taps.createPlatformNotificationTaps({
      addListener(_, refresh) {
        native = (eventDestination, expiresAt) => {
          queue = [{ eventId: "nonce", id: signal.eventId, actionId: "open-hint", eventDestination, expiresAt }];
          refresh();
        };
        return { remove: noop };
      },
      drainNotificationActions: async () => queue,
      ackNotificationActions: async ids => { assert.deepEqual(ids, ["nonce"]); queue = []; },
    }, () => login);
  }
  const store = { getState: () => state, setState: patch => Object.assign(state, patch) };
  const render = mount(t, "screens/AppNavigator", "AppNavigator", {
    "AppStoreProvider.tsx": { useAppStoreApi: () => store, useAppStore: selector => selector(state) },
    "react-native": { AppState, View: "View", Text: "Text", BackHandler: { addEventListener: () => ({ remove: noop }) } },
  });
  render();
  center.ingest(signal);
  return {
    active, center, botStore, lookups, reads: () => reads, switchLogin: () => { login = "other"; },
    open: async (path, item = destination, expiresAt = Date.now() + 60_000) => {
      if (path === "cold") push({ ...item, expiresAt: Date.now() + 60_000 }, () => true);
      else if (path === "warm") native(item, expiresAt);
      else if (path === "hint") { native(item, expiresAt); await new Promise(resolve => setImmediate(resolve)); }
      else render().find(row => row.type === "NotificationBannerHost").props.onPress({ ...signal, destination: item, expiresAt });
      render();
      if (cold) {
        assert.equal(reads, 0);
        active.connectionState = "connected";
        for (const fn of listeners) fn();
      }
      if (hint) await new Promise(resolve => setImmediate(resolve));
      else await Promise.resolve();
      return render().find(row => row.type === "BotChatScreen").props.approvalNavigation;
    },
  };
}

for (const path of ["cold", "warm", "banner", "hint"]) test(`真实导航 ${path} 切题和回到前台均不清读，第三张可见后只清一次`, async t => {
  const f = fixture(t, path === "cold" || path === "hint", path === "hint");
  const intent = await f.open(path);
  if (path === "hint") assert.deepEqual(f.lookups, [["original", "third"]]);
  assert.equal(f.active.activeThreadId, "original");
  assert.equal(intent.confirmId, "third");
  f.center.setAppForeground(false);
  f.center.setAppForeground(true);
  assert.equal(f.center.getSnapshot().banners.length, 1);
  assert.equal(f.reads(), 0);
  intent.finish("visible");
  intent.finish("visible");
  await Promise.resolve();
  assert.equal(f.reads(), 1);
  assert.equal(f.center.getSnapshot().banners.length, 0);
});

test("跨进程点击必须重新查询原题原卡，失权、错卡和定位途中撤销均不清读", async t => {
  for (const detail of [null, { card: card("first", 10) }, { card: { ...card("third", 30), source: { threadId: "elsewhere" } } }]) {
    const f = fixture(t, true, true);
    f.botStore.loadPrivateCard = async () => detail;
    assert.equal(await f.open("hint"), undefined);
    assert.equal(f.reads(), 0);
  }
  const f = fixture(t, true, true);
  const intent = await f.open("hint");
  f.center.revoke(signal.eventId, key);
  intent.finish("visible");
  await Promise.resolve();
  assert.equal(f.reads(), 0);
});

test("原生与横幅点击后过期，即使随后可见也不清读", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = fixture(t);
  for (const path of ["warm", "banner"]) {
    const intent = await f.open(path, destination, Date.now() + 500);
    t.mock.timers.tick(501);
    intent.finish("visible");
    await Promise.resolve();
    assert.equal(f.reads(), 0);
  }
});

test("较新定位、切号、撤权、失效、取消及缺少原题拒绝迟到清读", async t => {
  const f = fixture(t);
  const first = await f.open("banner");
  const second = await f.open("banner", { ...destination, confirmId: "second" });
  first.finish("visible");
  second.finish("unavailable");
  (await f.open("warm")).finish("cancelled");
  (await f.open("banner", { ...target, kind: "bot-chat" })).finish("visible");
  const revoked = await f.open("warm");
  f.active.revokedReason = "revoked";
  revoked.finish("visible");
  delete f.active.revokedReason;
  const switched = await f.open("banner");
  f.switchLogin();
  switched.finish("visible");
  await Promise.resolve();
  assert.equal(f.reads(), 0);
});

for (const timeout of [false, true]) test(`导航与倒序列表实测回调，视口外不清读，${timeout ? "超时丢弃" : "滚入视口后清读"}`, async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const f = fixture(t);
  const intent = await f.open("cold");
  const render = mount(t, "ui/codex/PrivateApprovalLocation", "usePrivateApprovalLocation", {
    "react-native": { Keyboard: { dismiss: noop }, AppState: { currentState: "active" } },
  });
  const rows = ["after3", "after2", "after1", "first", "second", "third"].map((id, i) => ({
    key: `k${i}`, kind: i < 3 ? "message" : "confirmation", confirmId: i < 3 ? undefined : id,
  }));
  const indices = [];
  const location = render({ store: f.botStore, navigation: intent, scope: "a", threadId: "original", foreground: true,
    rows, blocked: false, allowLookup: true, unavailable: noop,
    reading: { capture: () => ({ key: "after1" }), gesture: () => 1, scrollToIndex: index => indices.push(index), alignCard: () => true } });
  location.viewport.current = { measureInWindow: cb => cb(0, 100, 360, 400) };
  let y = 600;
  location.bind("first", { measureInWindow: () => assert.fail("不能定位首卡") });
  location.bind("third", { measureInWindow: cb => cb(12, y, 336, 100) });
  for (let i = 0; i < 8; i++) t.mock.timers.tick(100);
  assert.deepEqual(indices, [5]);
  assert.equal(f.reads(), 0);
  if (timeout) t.mock.timers.tick(9000);
  y = 150;
  for (let i = 0; i < 4; i++) t.mock.timers.tick(100);
  await Promise.resolve();
  assert.equal(f.reads(), timeout ? 0 : 1);
});

test("同号 FCM 和事件流只记一次未读，并补齐精确话题与审批坐标", () => {
  let count = 0;
  const center = createNotificationCenter({ prefs: { recordUnread: () => count++, getSnapshot: () => ({ dnd: {}, mutedTargets: {} }) } });
  center.ingest({ ...signal, alreadyClaimedByNative: true, destination: { ...target, kind: "bot-chat" } });
  assert.equal(center.ingest(signal).reason, "duplicate");
  assert.equal(count, 1);
  assert.deepEqual(center.getSnapshot().banners[0].destination, destination);
});

test("打开父会话、只读缓存、已处理提示或回退均不能替代审批可见", async () => {
  let count = 0;
  for (const outcome of ["opened", "offline-cache", "thread-missing", "confirm-settled", "dropped", "denied"]) {
    await navigation.executeNotificationNavigation(destination, { isScopeCurrent: () => true, openBotConfirm: async () => outcome,
      onOpened: () => count++ });
  }
  assert.equal(count, 0);
});
