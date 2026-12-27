/**
 * P5 node-held follow-ups: labels, reason texts and button rules (`bot-task-queue-view.ts`) plus the
 * 「节点暂存」 section of `BotTaskCenterModal.tsx` and its BotChatScreen wiring.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";
import { BOT_TASK_QUEUE_REASONS } from "@dsh-mobile/protocol";
import { TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT, TASK_QUEUE_UNSUPPORTED_TEXT, taskQueueStateKey } from "../src/store/bot-task-queue.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import {
  TASK_QUEUE_LOCAL_DRAFT_LABEL,
  TASK_QUEUE_TEXT_UNAVAILABLE,
  describeTaskQueueItem,
  describeTaskQueueReason,
  taskQueueItemActions,
} from "../src/ui/codex/bot-task-queue-view.ts";
import { CMD_2, HOST_1, REQ_2, makeTaskView } from "./support/bot-task-harness.mjs";
import { makeQueueItem } from "./support/p456-queue-node.mjs";

function cmd(extra = {}) {
  return { commandId: CMD_2, requestId: REQ_2, kind: "message", revision: 2, phase: "accepted", sessionId: "sess_1", needsVerification: false, ...extra };
}
const submitted = makeQueueItem({ state: "submitted", reason: undefined, commandId: CMD_2 });
delete submitted.reason;

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

test("every state and reason has a distinct plain Chinese label", () => {
  for (const reason of BOT_TASK_QUEUE_REASONS) {
    const text = describeTaskQueueReason(reason, makeQueueItem({ reason }));
    assert.ok(text && /[\u4e00-\u9fa5]/.test(text), reason);
  }
  const staged = reason => describeTaskQueueItem(makeQueueItem({ reason }), []);
  assert.equal(staged("await-host").label, "节点暂存");
  assert.match(staged("await-host").reason, /等待目标电脑上线/);
  assert.match(staged("confirm").reason, /由你确认后提交/);
  assert.match(staged("earlier-item").reason, /更早的暂存项/);
  assert.match(staged("host-busy").reason, /仍在运行/);
  assert.match(staged("context-changed").reason, /只能撤回/);
  assert.match(staged("revoked").reason, /失去授权.*只能撤回/);
  assert.equal(staged("stop-undelivered").label, "未送达停止");
  const verify = describeTaskQueueItem(makeQueueItem({ reason: "verify-original", original: { requestId: REQ_2, phase: "unknown" } }), []);
  assert.match(verify.reason, /待核实（原命令：回执未知/);
  assert.equal(describeTaskQueueItem(makeQueueItem({ state: "claimed", reason: "confirm" }), []).label, "已领取");
  const withdrawn = makeQueueItem({ state: "withdrawn" });
  delete withdrawn.reason;
  assert.equal(describeTaskQueueItem(withdrawn, []).label, "已撤回");
  const expired = makeQueueItem({ state: "expired" });
  delete expired.reason;
  assert.equal(describeTaskQueueItem(expired, []).label, "已过期");
  assert.equal(TASK_QUEUE_LOCAL_DRAFT_LABEL, "手机草稿");
});

test("submitted items take their label from the task command view for commandId", () => {
  const label = c => describeTaskQueueItem(submitted, c ? [c] : []).label;
  assert.equal(label(cmd({ phase: "accepted" })), "宿主已受理");
  assert.equal(label(cmd({ phase: "queued" })), "宿主已受理");
  assert.equal(label(cmd({ phase: "running", turnId: "turn_2", sourceSeq: 9 })), "运行中");
  assert.equal(label(cmd({ phase: "unknown" })), "结果待核实");
  assert.equal(label(cmd({ phase: "running", needsVerification: true, verificationReason: "receipt_unknown" })), "结果待核实");
  assert.equal(label(cmd({ phase: "completed" })), "已完成");
  assert.equal(label(cmd({ phase: "failed" })), "已失败");
  assert.equal(label(null), "结果待核实", "no command view yet: never assumed running");
  assert.equal(label(cmd({ commandId: "x".repeat(64) })), "结果待核实", "other command ignored");
  // latestCommand fallback.
  assert.equal(describeTaskQueueItem(submitted, [], cmd({ phase: "running" })).label, "运行中");
  for (const phase of ["accepted", "running", "unknown", "completed"]) {
    assert.equal(describeTaskQueueItem(submitted, [cmd({ phase })]).terminal, true);
  }
});

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

const LIVE = { connected: true, supported: true, submitSupported: true, stale: false, reviewed: false };
const flags = (item, opts = {}) => {
  const a = taskQueueItemActions(item, { ...LIVE, ...opts });
  return ["edit", "withdraw", "submit", "review"].filter(k => a[k]);
};

test("buttons per state: edit/withdraw for staged, withdraw only when revoked, submit only for confirm + execute", () => {
  assert.deepEqual(flags(makeQueueItem({ reason: "await-host" })), ["edit", "withdraw", "review"]);
  assert.deepEqual(flags(makeQueueItem({ reason: "host-busy" })), ["edit", "withdraw", "review"]);
  assert.deepEqual(flags(makeQueueItem({ reason: "revoked" })), ["withdraw", "review"]);
  assert.deepEqual(flags(makeQueueItem({ reason: "context-changed" })), ["withdraw", "review"]);
  assert.deepEqual(flags(makeQueueItem({ reason: "confirm" })), ["edit", "withdraw", "submit", "review"]);
  const noExec = taskQueueItemActions(makeQueueItem({ reason: "confirm" }), { ...LIVE, submitSupported: false });
  assert.equal(noExec.submit, false);
  assert.equal(noExec.note, TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT);
  // An unconsumed claim can be withdrawn (it blocks task changes on the node); never edited.
  assert.deepEqual(flags(makeQueueItem({ state: "claimed", reason: "confirm" })), ["withdraw", "submit", "review"]);
  assert.deepEqual(flags(makeQueueItem({ state: "claimed", reason: "host-busy" })), ["withdraw", "review"]);
  assert.deepEqual(flags(makeQueueItem({ state: "claimed", reason: "revoked" })), ["withdraw", "review"]);
  // Terminal: no buttons at all.
  assert.deepEqual(flags(submitted), []);
  const withdrawn = makeQueueItem({ state: "withdrawn" });
  delete withdrawn.reason;
  assert.deepEqual(flags(withdrawn), []);
  // Offline / unsupported: nothing. After reconnect: only 复核 until reviewed.
  assert.deepEqual(flags(makeQueueItem({ reason: "confirm" }), { connected: false }), []);
  assert.deepEqual(flags(makeQueueItem({ reason: "confirm" }), { supported: false }), []);
  assert.deepEqual(flags(makeQueueItem({ reason: "confirm" }), { stale: true }), ["review"]);
  assert.deepEqual(flags(makeQueueItem({ reason: "confirm" }), { stale: true, reviewed: true }), ["edit", "withdraw", "submit", "review"]);
});

// ---------------------------------------------------------------------------
// Modal rendering
// ---------------------------------------------------------------------------

const modalUrl = new URL("../src/ui/codex/BotTaskCenterModal.tsx", import.meta.url).href;
const panelUrl = new URL("./BotTaskDispatchPanel.tsx", modalUrl).href;
const alerts = [];
globalThis.__p456Alerts = alerts;
const stubs = {
  react: "export const useEffect = () => {};",
  "react/jsx-runtime": "export const Fragment = 'Fragment'; export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
  "react-native": "export const ActivityIndicator = 'ActivityIndicator', BackHandler = { addEventListener: () => ({ remove() {} }) },"
    + " Keyboard = { dismiss() {} }, Pressable = 'Pressable', ScrollView = 'ScrollView', StyleSheet = { create: s => s }, Text = 'Text', View = 'View',"
    + " Alert = { alert: (...args) => globalThis.__p456Alerts.push(args) };",
  "../hooks/useScreenInsets.ts": "export const useScreenInsets = () => ({ top: 0, bottom: 0, left: 0, right: 0 });",
  "./icons.tsx": "export const AlertCircleIcon = 'AlertCircleIcon', ChevronRightIcon = 'ChevronRightIcon', LaptopIcon = 'LaptopIcon', RefreshIcon = 'RefreshIcon';",
  "./Motion.tsx": "export const BusyIndicator = 'BusyIndicator';",
  "./Primitives.tsx": "export const ActionButton = 'ActionButton', Card = 'Card', Hint = 'Hint', Pill = 'Pill', text = (size, opts) => ({ fontSize: size, ...opts });",
  "./tokens.ts": "export const { metrics, colors } = globalThis.__p456Palette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;",
  "./TopBar.tsx": "export const TopBar = 'TopBar', TopBarBackButton = 'TopBarBackButton', TopBarTitle = 'TopBarTitle';",
};
globalThis.__p456Palette = { colors: codexColors("dark"), metrics };
const prefix = "cetus-p456-ui-test:";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return [modalUrl, panelUrl].includes(context.parentURL) && Object.hasOwn(stubs, specifier)
      ? { url: prefix + specifier, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: "module", shortCircuit: true, source: stubs[url.slice(prefix.length)] };
    if (url !== modalUrl && url !== panelUrl) return next(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
  },
});
const { BotTaskCenterOverlay } = await import(modalUrl);
const { BotTaskDispatchPanel } = await import(panelUrl);
hooks.deregister();

const expand = node => (node && typeof node.type === "function" ? expand(node.type(node.props)) : node);
const kids = node => [expand(node)?.props?.children].flat(Infinity).map(expand).filter(child => child && typeof child === "object");
const all = node => { const n = expand(node); return n ? [n, ...kids(n).flatMap(all)] : []; };
const allText = node => all(node).flatMap(n => {
  if (n.type === "Text" || n.type === "Hint") return [[n.props?.children].flat(Infinity).join("")];
  if (n.type === "ActionButton") return [String(n.props?.label ?? "")];
  return [];
}).join("\n");
const buttons = (tree, label) => all(tree).filter(n => n.type === "ActionButton" && n.props?.label === label);
const noop = () => {};
const SCOPE = "scope_k";

function render({ items = [], queuePatch = {}, connected = true, props = {}, task = makeTaskView({ state: "completed" }), commands = [], localDrafts = {} } = {}) {
  const detail = {
    taskId: task.taskId, task, commands, pendingHints: [], files: [], syncedAt: 1_700_000_000_000,
    loading: false, reconciling: false, reconcileMessage: null, error: null, evidence: null, events: null,
  };
  const queue = {
    taskId: task.taskId, key: taskQueueStateKey(SCOPE, task), items, syncedAt: 2_000, loaded: true, loading: false,
    stale: false, reviewed: {}, busy: {}, unknown: {}, error: null, notice: null, lastEventSeq: 0, ...queuePatch,
  };
  return BotTaskCenterOverlay({
    visible: true, botTitle: "助手", connectionState: connected ? "connected" : "offline", offlineReadOnly: !connected,
    tasks: {
      supported: true, baseSupported: true, executeSupported: true, degradedReason: connected ? "none" : "offline",
      snapshotSource: "live", scopeKey: SCOPE, hostFilter: null, stateFilter: "all", knownHosts: [], items: [task],
      summaryItems: [task], nextCursor: null, loading: false, loadingMore: false, loaded: true, syncedAt: 1, error: null,
      selectedTaskId: task.taskId, detail, localDrafts, files: null, queue,
    },
    onClose: noop, onReconnect: noop, onRefreshList: noop, onLoadMoreList: noop, onChangeFilter: noop, onSelectTask: noop,
    onCloseDetail: noop, onRefreshDetail: noop, onLoadMoreEvidence: noop, onLoadMoreEvents: noop, onReconcileStatus: noop,
    onOpenWorkbench: noop,
    taskQueueSupported: true,
    taskQueueSubmitSupported: true,
    queueMessages: [
      { messageId: "m_follow_1", role: "user", text: "顺便检查一下采集端的时钟", createdAt: 1 },
      { messageId: "m_follow_2", role: "user", text: "再看看最近一次发布的变更", createdAt: 2 },
    ],
    queueCandidates: [{ messageId: "m_follow_2", text: "再看看最近一次发布的变更", createdAt: 2 }],
    onRefreshQueue: noop, onStageQueueItem: noop, onEditQueueItem: noop, onWithdrawQueueItem: noop,
    onReviewQueueItem: noop, onSubmitQueueItem: noop,
    ...props,
  });
}

test("task and queue distinguish explicit pre-turn refusal from cancellation or missing receipt", () => {
  const cancelled = cmd({ phase: "cancelled", sourceSeq: 1 });
  for (const [refusal, reason] of [["busy", /资源已被占用/], ["unverified", /资源核验未通过/]]) {
    const command = { ...cancelled, refusal };
    const task = makeTaskView({ state: "cancelled", latestCommand: command, needsVerification: false,
      verificationReason: undefined, summary: "", canReconcileStatus: false });
    const tree = render({ items: [submitted], task, commands: [command] });
    assert.match(allText(tree), reason);
    assert.doesNotMatch(allText(tree), /已取消|确认取消|待核实/);
    assert.equal(all(tree).filter(n => n.props?.children === "未执行").length, 3);
    assert.equal(buttons(tree, "核对主机原命令状态").length, 0);
    assert.equal(describeTaskQueueItem(submitted, [], command).label, "未执行");
    assert.equal(describeTaskQueueItem(submitted, [{ ...command, turnId: "turn_2" }]).label, "已取消");
  }
  assert.equal(describeTaskQueueItem(submitted, [cancelled]).label, "已取消");
  assert.equal(describeTaskQueueItem(submitted, []).label, "结果待核实");
});

test("queue section shows labels, the user's own local text, and never node text or ids as content", () => {
  const tree = render({
    items: [
      makeQueueItem({ itemId: "qi_1", ordinal: 1, reason: "confirm", messageId: "m_follow_1" }),
      makeQueueItem({ itemId: "qi_2", ordinal: 2, reason: "earlier-item", messageId: "m_from_other_phone" }),
      { ...submitted, itemId: "qi_3", ordinal: 3, messageId: "m_follow_2" },
    ],
    commands: [cmd({ phase: "running", turnId: "turn_2", sourceSeq: 9 })],
    localDrafts: { task_1: { taskId: "task_1", hostId: HOST_1, expectedRevision: 2, contextId: "ctx_1", contextDigest: "a".repeat(64), text: "本机草稿正文", savedAt: 1, status: "local_draft", statusDetail: "x" } },
  });
  const out = allText(tree);
  assert.match(out, /节点暂存/);
  assert.match(out, /手机草稿/);
  assert.match(out, /顺便检查一下采集端的时钟/);
  assert.match(out, new RegExp(TASK_QUEUE_TEXT_UNAVAILABLE.replace(/[()（）]/g, ".")));
  assert.doesNotMatch(out, /m_from_other_phone/);
  assert.match(out, /运行中/);
  assert.match(out, /排在更早的暂存项之后/);
  assert.doesNotMatch(out, /节点队列/);
  // qi_1 (confirm): 提交 + 复核 + 编辑 + 撤回; qi_2: no 提交; qi_3 submitted: none.
  assert.equal(buttons(tree, "提交").length, 1);
  assert.equal(buttons(tree, "撤回").length, 2);
  assert.equal(buttons(tree, "编辑").length, 2);
  assert.equal(buttons(tree, "复核").length, 2);
  for (const node of all(tree).filter(n => n.type === "ActionButton")) {
    assert.ok(node.props.style?.minHeight >= 44, node.props.label);
    assert.ok(node.props.accessibilityLabel || node.props.label, "TalkBack label");
  }
});

test("提交 and 撤回 need an explicit confirmation; 编辑 picks one of the user's own messages; 暂存 is explicit", () => {
  alerts.length = 0;
  const calls = [];
  const tree = render({
    items: [makeQueueItem({ itemId: "qi_1", reason: "confirm" })],
    props: {
      onSubmitQueueItem: (...args) => calls.push(["submit", ...args]),
      onWithdrawQueueItem: (...args) => calls.push(["withdraw", ...args]),
      onEditQueueItem: (...args) => calls.push(["edit", ...args]),
      onStageQueueItem: (...args) => calls.push(["stage", ...args]),
      onReviewQueueItem: (...args) => calls.push(["review", ...args]),
    },
  });
  buttons(tree, "提交")[0].props.onPress();
  assert.deepEqual(calls, [], "no submit before confirmation");
  const [title, , actions] = alerts.at(-1);
  assert.match(title, /提交这条跟进/);
  actions.find(a => a.style === "cancel").onPress?.();
  assert.deepEqual(calls, []);
  actions.find(a => a.style !== "cancel").onPress();
  assert.deepEqual(calls.at(-1), ["submit", "task_1", "qi_1"]);

  buttons(tree, "撤回")[0].props.onPress();
  assert.equal(calls.length, 1);
  alerts.at(-1)[2].find(a => a.style === "destructive").onPress();
  assert.deepEqual(calls.at(-1), ["withdraw", "task_1", "qi_1"]);

  buttons(tree, "编辑")[0].props.onPress();
  const editChoices = alerts.at(-1)[2].filter(a => a.style !== "cancel");
  assert.equal(editChoices.length, 1);
  assert.match(editChoices[0].text, /改为：再看看最近一次发布的变更/);
  editChoices[0].onPress();
  assert.deepEqual(calls.at(-1), ["edit", "task_1", "qi_1", "m_follow_2"]);

  buttons(tree, "暂存这条")[0].props.onPress();
  assert.deepEqual(calls.at(-1), ["stage", "task_1", "m_follow_2"]);
  buttons(tree, "复核")[0].props.onPress();
  assert.deepEqual(calls.at(-1), ["review", "task_1", "qi_1"]);
});

test("submit warns before changing the context of remaining follow-ups and explains withdrawal afterwards", () => {
  const next = makeQueueItem({ itemId: "qi_2", ordinal: 2, reason: "earlier-item" });
  const tree = render({ items: [makeQueueItem({ reason: "confirm" }), next] });
  buttons(tree, "提交")[0].props.onPress();
  assert.match(alerts.at(-1)[1], /其余.*上下文.*只能撤回/);
  const changed = render({ items: [submitted, { ...next, reason: "context-changed" }] });
  assert.match(allText(changed), /上下文.*只能撤回/);
  assert.equal(buttons(changed, "撤回").length, 1);
  assert.equal(buttons(changed, "编辑").length + buttons(changed, "提交").length, 0);
});

test("regression M4: a claimed + revoked item says 只能撤回 and offers a confirmed 撤回", () => {
  alerts.length = 0;
  const calls = [];
  const claimed = makeQueueItem({ itemId: "qi_c", state: "claimed", reason: "revoked", queueRevision: 2 });
  assert.match(describeTaskQueueItem(claimed, []).reason, /只能撤回/);
  const tree = render({ items: [claimed], props: { onWithdrawQueueItem: (...args) => calls.push(args) } });
  assert.equal(buttons(tree, "编辑").length, 0);
  assert.equal(buttons(tree, "提交").length, 0);
  const [withdraw] = buttons(tree, "撤回");
  assert.ok(withdraw, "withdraw offered for the unconsumed claim");
  withdraw.props.onPress();
  assert.deepEqual(calls, [], "needs confirmation");
  alerts.at(-1)[2].find(a => a.style === "destructive").onPress();
  assert.deepEqual(calls, [["task_1", "qi_c"]]);
});

test("view-only states: offline, stale after reconnect, terminal items and unknown results", () => {
  const offline = render({ connected: false, items: [makeQueueItem({ reason: "confirm" })] });
  assert.equal(all(offline).filter(n => n.type === "ActionButton" && /提交|撤回|编辑|复核|暂存这条|刷新暂存/.test(n.props.label)).length, 0);
  assert.match(allText(offline), /当前未连接节点/);

  const stale = render({ items: [makeQueueItem({ reason: "confirm" })], queuePatch: { stale: true } });
  assert.equal(buttons(stale, "复核").length, 1);
  assert.equal(buttons(stale, "提交").length, 0);
  assert.match(allText(stale), /已重新连接/);

  const unknown = render({ items: [makeQueueItem({ reason: "confirm" })], queuePatch: { unknown: { qi_1: "submit" } } });
  assert.match(allText(unknown), /只核对原命令/);
  assert.equal(buttons(unknown, "提交").length, 0);

  const noExec = render({ items: [makeQueueItem({ reason: "confirm" })], props: { taskQueueSubmitSupported: false } });
  assert.equal(buttons(noExec, "提交").length, 0);
  assert.match(allText(noExec), new RegExp(TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT));
});

test("no capability: plain explanation, no queue controls; old screens without the prop are unchanged", () => {
  const unsupported = render({ props: { taskQueueSupported: false }, queuePatch: { key: "other" } });
  const out = allText(unsupported);
  assert.match(out, new RegExp(TASK_QUEUE_UNSUPPORTED_TEXT));
  assert.equal(all(unsupported).filter(n => n.type === "ActionButton" && /暂存|提交|撤回|编辑|复核/.test(n.props.label)).length, 0);

  const legacy = render({ props: { taskQueueSupported: undefined }, items: [makeQueueItem({ reason: "confirm" })] });
  assert.doesNotMatch(allText(legacy), /节点暂存/);
});

test("BotChatScreen wires queue actions, confirmed submit and no node-queue wording", () => {
  const chat = readFileSync(new URL("../src/screens/BotChatScreen.tsx", import.meta.url), "utf8");
  const modal = readFileSync(new URL("../src/ui/codex/BotTaskCenterModal.tsx", import.meta.url), "utf8");
  const store = readFileSync(new URL("../src/store/bot-store.ts", import.meta.url), "utf8");
  assert.match(chat, /taskQueueSupported=\{taskState\.supported \? taskQueueSupported : undefined\}/);
  assert.match(chat, /submitTaskQueueItem\(taskId, itemId, \{ confirmed: true \}\)/);
  assert.match(chat, /botStore\.taskQueueStageCandidates\(openTaskQueueKey\)/);
  for (const src of [chat, modal, store]) {
    assert.doesNotMatch(src, /节点队列/);
    assert.equal(src.includes("已存入节点队列"), false);
  }
  // Read paths never write: detail open/refresh only list.
  const openToList = store.slice(store.indexOf("async openTaskDetail("), store.indexOf("private async fetchTaskEventsIntoDetail("));
  assert.doesNotMatch(openToList, /taskQueue\.(stage|edit|withdraw|submit|review)\(/);
});

test("dispatch card shows full original and separates authorization from send", () => {
  const taskDispatch = { state: null };
  const store = { taskDispatch, taskDispatchContext: () => ({}), getSnapshot: () => ({}) };
  const panel = () => BotTaskDispatchPanel({ store });
  assert.match(allText(panel()), /选择本人消息/);
  const original = "\n原文".repeat(400) + "最后一行  ";
  const items = [{ source: "human", messageId: "m1", text: original }];
  taskDispatch.state = { preview: { taskId: "task_1" }, selected: items, sources: [], routes: [],
    evidence: { items, deniedActions: [] }, route: { target: makeTaskView().target, expiresAt: Date.now() + 60000 } };
  const text = allText(panel());
  assert.ok(text.includes(original));
  assert.match(text, /确认授权/);
  assert.match(text, /拒绝授权/);
  assert.doesNotMatch(text, /发送到上述电脑/);
  taskDispatch.state.authorized = true;
  assert.equal(buttons(panel(), "发送到上述电脑").length, 1);
  assert.equal(BotTaskDispatchPanel({ store: { ...store, taskDispatchContext: () => null } }), null);
});
