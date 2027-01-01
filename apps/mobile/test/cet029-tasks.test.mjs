import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DSH_DISPATCH, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_THREADS, BotError } from "@dsh-mobile/protocol";
import { DISPATCH_CONFIG } from "../src/chat/private-chat-variant.ts";
import { dispatchTaskStatus, PrivateDispatchController } from "../src/store/private-dispatch.ts";
import { mount } from "./p5-loop-ui.mjs";

const choice = { provider: "test", model: "A", effortMode: "explicit", reasoningEffort: "low" };
const target = { hostId: "host", workspaceId: "web", mode: "create", route: "ordinary" };
const task = { dispatchId: "d", attemptId: "a", title: "导出图片", hostName: "电脑", workspaceName: "站点", target,
  requested: choice, files: [], revision: 1, updatedAt: 1000, freshness: "current", delivery: "accepted", result: "running" };
const model = { provider: "test", model: "B", name: "B", effortSupport: "supported", efforts: ["low", "high"] };
const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
const label = rows => rows.filter(row => row.type === "Text").flatMap(row => row.props.children).join(" ");

// Exercise production TSX with the repository's native component stubs, including when react-test-renderer is absent.
function screen(name, configure = () => {}) {
  const hooks = [];
  let cursor;
  const useState = initial => {
    const index = cursor++;
    if (!(index in hooks)) hooks[index] = typeof initial === "function" ? initial() : initial;
    return [hooks[index], next => { hooks[index] = typeof next === "function" ? next(hooks[index]) : next; }];
  };
  const component = mount({ renderer: {
    configure(modules) {
      modules["Motion.tsx"].BusyIndicator = "BusyIndicator";
      modules["ThemeProvider.tsx"].useTheme = () => ({ reduceMotion: true });
      modules["react-native"].ScrollView = "ScrollView";
      configure(modules);
    },
    react: () => ({ useState, useMemo: fn => fn(), useEffect() {}, useRef: current => useState({ current })[0] }),
    load: load => load(`ui/codex/${name}`)[name],
  } });
  return props => { cursor = 0; return nodes(component(props)); };
}

function dispatch() {
  const context = { botId: "bot", threadId: "main", threadsSummary: {}, privateRecords: true, privateApproval: true,
    dshDispatch: true, dispatchConfig: true, negotiatedCaps: [BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS,
      BOT_CAP_THREADS, BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DSH_DISPATCH] };
  const calls = [], journal = [];
  const preview = { previewId: "pv", originRef: "origin", confirmId: "check", bindingDigest: "binding", revision: 1,
    target, choice, pick: choice, instruction: "导出图片", needsSecondCheck: true, ready: true, expiresAt: Date.now() + 60_000,
    catalog: { catalogRevision: 1, models: [{ ...model, model: "A", name: "A" }], nextCursor: "next" } };
  const conn = { context, isOpen: () => true, async rpc(method, args) {
    calls.push({ method, args });
    switch (method) {
      case "bot/dispatch/preview": return { preview: { ...preview } };
      case "bot/dispatch/models": return { catalog: { ...preview.catalog, models: [model], nextCursor: undefined } };
      case "bot/dispatch/revise": {
        const { pick } = args;
        Object.assign(preview, { revision: preview.revision + 1, pick, choice: pick.choice ?? { ...choice, model: pick.model } });
        return { preview: { ...preview } };
      }
      case "bot/dispatch/confirm": throw new BotError("transport/idle-timeout");
      case "bot/private/lookup": return { state: "recorded", ref: { kind: "task", dispatchId: "d", attemptId: "a" } };
      case "bot/dispatch/inspect": return { task };
      default: assert.fail(`Unexpected RPC ${method}`);
    }
  } };
  const controller = new PrivateDispatchController({ getConnection: () => conn, getTopic: () => ({ threadId: "main" }),
    getOwnerKeys: () => ({ scope: "scope", login: "login" }), requests: {
      reserveDispatch: async entry => !!journal.push(entry), listDispatch: async () => journal,
      retireDispatch: async match => { const i = journal.findIndex(match); if (i >= 0) journal.splice(i, 1); },
    } });
  const open = () => controller.openFromActionResult({ previewId: "pv", originRef: "origin", originRevision: 1 });
  return { controller, open, preview, calls, journal, sheet: () => controller.getSnapshot().sheet };
}

test("CET-029 原文展开和模型分页保留勾选，换模型、强度或收到新预览必须再核对", { skip: !DISPATCH_CONFIG }, async () => {
  const { controller, open, preview, calls, sheet } = dispatch();
  const draw = screen("DispatchSheet");
  const controls = () => draw({ controller, state: sheet(), bottomInset: 0 });
  const checkbox = () => controls().find(n => n.props.accessibilityRole === "checkbox").props;
  const confirm = () => controls().find(n => n.props.accessibilityLabel === "确认派发").props;
  await open();
  assert.ok(confirm().disabled);
  checkbox().onPress();
  controller.setInstructionExpanded(true);
  await controller.loadMoreModels();
  assert.equal(checkbox().accessibilityState.checked, true);
  assert.equal(confirm().disabled, false);
  for (const effort of [undefined, { ...choice, model: "B", reasoningEffort: "high" }]) {
    const old = sheet().preview;
    const request = controller.reviseModel(model, effort);
    assert.equal(sheet().secondCheckConfirmed, false);
    assert.ok(checkbox().disabled && confirm().disabled);
    await request;
    assert.equal(sheet().instructionExpanded, true);
    controller.setSecondCheckConfirmed(true, old);
    assert.equal(sheet().secondCheckConfirmed, false);
    assert.equal(await controller.confirm(), null);
    checkbox().onPress();
    assert.equal(await controller.confirm(old), null);
  }
  for (const change of [{ revision: 9 }, { instruction: "替换原图" }, { target: { ...target, hostId: "other" } }, { bindingDigest: "changed" },
    { catalog: { ...preview.catalog, catalogRevision: 4 } }]) {
    Object.assign(preview, change);
    await controller.reconcilePending();
    assert.equal(sheet().secondCheckConfirmed, false);
    checkbox().onPress();
  }
  assert.equal(calls.filter(c => c.method === "bot/dispatch/confirm").length, 0);
  preview.catalog = { ...preview.catalog, catalogRevision: 5 };
  await controller.loadMoreModels();
  assert.equal(sheet().needsRefresh, true);
  assert.equal(sheet().secondCheckConfirmed, false);
  assert.equal(await controller.confirm(), null);
});

test("CET-029 长模型列表定位到强度选项，减少动画时直接定位并移交读屏焦点", { skip: !DISPATCH_CONFIG }, async t => {
  const events = [];
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = fn => fn();
  t.after(() => { globalThis.requestAnimationFrame = original; });
  const { controller, open, sheet } = dispatch();
  await open();
  const draw = screen("DispatchSheet", modules => {
    modules["react-native"].AccessibilityInfo = { sendAccessibilityEvent: (node, action) => events.push([node, action]) };
  });
  const tree = draw({ controller, state: { ...sheet(), needsEffortScroll: true }, bottomInset: 0 });
  tree.find(n => n.type === "ScrollView").props.ref.current = { scrollTo: options => events.push(options) };
  tree.find(n => n.props.accessibilityRole === "header" && n.props.children === "思考强度").props.ref.current = "强度标题";
  tree.filter(n => n.props.onLayout).forEach((n, index) => n.props.onLayout({ nativeEvent: { layout: { y: [230, 48, 1300][index] } } }));
  tree.find(n => n.props.label === "定位到思考强度").props.onPress();
  assert.deepEqual(events, [{ y: 1578, animated: false }, ["强度标题", "focus"]]);
});

test("CET-029 派发超时只读查证原操作，收起再打开不能重发", { skip: !DISPATCH_CONFIG }, async () => {
  const { controller, open, sheet, calls, journal } = dispatch();
  await open();
  controller.setSecondCheckConfirmed(true);
  await controller.confirm();
  const id = sheet().unverifiedOperationId;
  assert.ok(id);
  assert.equal(id, calls.at(-1).args.operationId);
  assert.equal(calls.at(-1).args.secondCheckConfirmed, true);
  controller.minimize();
  await controller.reopen();
  await controller.confirm();
  await controller.refreshPreview();
  const draw = screen("DispatchSheet")({ state: sheet(), controller, bottomInset: 0 });
  assert.ok(!draw.some(n => n.props.accessibilityLabel === "确认派发"));
  assert.ok(draw.some(n => n.props.operationId === id));
  await controller.reconcilePending(id);
  assert.equal(calls.at(-2).args.operationId, id);
  assert.deepEqual(calls.map(c => c.method), ["bot/dispatch/preview", "bot/dispatch/confirm", "bot/private/lookup", "bot/dispatch/inspect"]);
  assert.equal(sheet().open, false);
  assert.equal(journal.length, 0);
  assert.equal(controller.getSnapshot().tasks.a, task);
});

test("CET-030 进度只使用已核实分母，步骤展开与只读刷新各自独立", () => {
  const actions = [];
  const controller = { toggleTaskExpanded: id => actions.push(["expand", id]), inspectTask: (...args) => actions.push(["inspect", ...args]) };
  const draw = screen("TaskReceipt");
  const rows = patch => draw({ task: { ...task, ...patch }, expanded: false, controller });
  const meter = tree => tree.find(n => n.props.accessibilityRole === "progressbar");
  for (const done of [0, 4, 10]) {
    const tree = rows({ progress: { leaves: { done, total: 10 } } });
    const bar = meter(tree);
    assert.equal(bar.props.accessibilityValue.now, done);
    assert.equal(bar.props.accessibilityValue.max, 10);
    assert.equal(bar.props.children.props.style.width, `${done * 10}%`);
    assert.match(label(tree), new RegExp(`${done} / 10`));
  }
  assert.equal(meter(rows({ result: "needs_user", progress: { leaves: { done: 2, total: 4 } } })).props.accessibilityValue.now, 2);
  for (const [fields, expected] of [[{}, /执行/], [{ result: "pending" }, /已受理，等待执行/], [{ result: "unknown" }, /待核实/],
    [{ freshness: "offline" }, /断线/], [{ result: "failed" }, /失败/], [{ result: "paused" }, /暂停/], [{ result: "needs_user" }, /需要你/]]) {
    const tree = rows(fields);
    assert.equal(meter(tree), undefined);
    assert.match(label(tree), expected);
    assert.ok(label(tree).includes(dispatchTaskStatus({ ...task, ...fields }).liveLabel));
  }
  const unknown = rows({ result: "unknown", progress: { leaves: { done: 3, total: 10 } } });
  assert.equal(meter(unknown), undefined);
  unknown.find(n => n.props.accessibilityLabel === "展开步骤").props.onPress();
  unknown.find(n => n.props.accessibilityLabel === "刷新任务状态").props.onPress();
  assert.deepEqual(actions, [["expand", "a"], ["inspect", "d", "a"]]);
});

test("B04 普通派发折叠、详情和朗读只报本轮成功，文件仅为声明，保留打开与核对入口", () => {
  const draw = screen("TaskReceipt"), opened = [];
  const controller = { openFile: (...args) => opened.push(args), resolveWorkbench: (...args) => opened.push(args),
    toggleTaskExpanded: id => opened.push([id]) };
  const success = { ...task, statusText: "已完成（证据已核实）", result: "succeeded", verification: "matched", runId: "run",
    boundSessionId: "s1", evidenceRef: "ev", progress: { leaves: { done: 5, total: 5 } }, canOpenWorkbench: true,
    workbenchRef: "wb_a", files: [{ name: "report.md", ref: "f1" }] };
  const render = (expanded, fields = {}) => draw({ task: { ...success, ...fields }, expanded, controller });
  const spoken = tree => tree.map(n => n.props.accessibilityLabel).join(" ");
  for (const expanded of [false, true]) {
    const tree = render(expanded);
    assert.match(label(tree), /本轮执行成功.*整项任务待核实/);
    assert.match(label(tree), /声明/);
    assert.doesNotMatch(label(tree) + spoken(tree), /已完成|已核实交付|已可读|已交付/);
    const live = tree.find(n => n.props.accessibilityLiveRegion === "polite");
    assert.match(expanded ? live.props.children : spoken(tree), /本轮执行成功.*待核实/);
  }
  const compact = render(false);
  compact.find(n => n.props.accessibilityLabel?.includes("report.md")).props.onPress();
  compact.find(n => n.props.accessibilityLabel === "打开工作台").props.onPress();
  const many = render(false, { files: [...success.files, { name: "draft", ref: "f2" }] });
  many.find(n => n.props.accessibilityLabel === "查看 2 个文件声明").props.onPress();
  assert.deepEqual(opened, [["d", "a", "f1"], ["a", "wb_a"], ["a"]]);
  for (const patch of [{ files: [] }, { freshness: "offline" }, { freshness: "stale" }, { canOpenWorkbench: false }, { runId: undefined }]) {
    assert.doesNotMatch(JSON.stringify(render(true, patch)), /report.md|文件声明/);
  }
  for (const delivery of ["accepted", "queued"]) {
    const tree = render(true, { delivery, result: "cancelled", statusText: delivery === "accepted" ? "未投递" : "排队中" });
    assert.match(label(tree), delivery === "accepted" ? /已受理.*已取消/ : /已取消/);
    assert.doesNotMatch(label(tree) + spoken(tree), /未投递|排队|等待电脑受理/);
  }
});

test("CET-029 群聊仅当前请求显示忙碌，其他卡保留待确认状态", () => {
  const card = screen("BotConfirmationCard");
  const props = { answerable: true, confirmation: { confirmId: "one", toolName: "bot_dsh_dispatch", argsDigest: "first",
    expiresAt: Date.now() + 60_000, argsPreview: { action: "send_to_session", instruction: "导出图片" } } };
  const blocked = card({ ...props, blocked: true, busy: false });
  assert.match(label(blocked), /待你确认/);
  assert.doesNotMatch(label(blocked), /正在提交/);
  assert.ok(blocked.filter(n => n.type === "Button").every(n => n.props.disabled));
  const busy = card({ ...props, busy: true });
  assert.equal(busy.filter(n => n.type === "BusyIndicator").length, 1);
  assert.match(label(busy), /正在提交决定/);
});
