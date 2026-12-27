/**
 * P4-A UI view-model & JSX rendering tests for Task Center & Task Detail (`BotTaskCenterModal.tsx` + `bot-task-view.ts`).
 * Verifies normal, empty, no-permission/old-node, offline, revoked, and verifying states, evidence attribution,
 * explicit-only host status reconciliation gating, and BotChatScreen integration invariants.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import {
  botTaskSummaryBarView,
  buildTaskWorkbenchReceipt,
  canExplicitlyReconcileCommand,
  describeBotTaskState,
  describeCommandPhase,
  describeEvidenceMessage,
  describeTaskDegradedBanner,
  describeVerificationReason,
  extractTaskHostFilters,
  formatTaskSyncTime,
} from "../src/ui/codex/bot-task-view.ts";

const digest = "a".repeat(64);
const hostA = `h_${"1".repeat(32)}`;
const hostB = `h_${"2".repeat(32)}`;
const spaceId = `space_${"3".repeat(32)}`;

function makeTask(extra = {}) {
  return {
    taskId: "task_1",
    originThreadId: "main:bot_1:acc_1",
    spaceId,
    revision: 2,
    bindingRevision: 1,
    lastSeq: 3,
    state: "running",
    recordState: "authorized",
    title: "日志延迟分析",
    target: {
      hostId: hostA,
      hostName: "Mac mini",
      projectId: "kingeye",
      versionFamily: "4.5",
      workspaceId: "ws_1",
      sessionId: "sess_1",
      title: "日志延迟分析",
      hostOnline: true,
    },
    actions: ["inspect"],
    deniedActions: ["writeCode", "publishMR"],
    contextId: "ctx_1",
    contextDigest: digest,
    contextRevision: 1,
    latestCommand: {
      commandId: "c".repeat(64),
      requestId: `task_${"d".repeat(64)}`,
      kind: "message",
      revision: 1,
      phase: "running",
      sessionId: "sess_1",
      turnId: "turn_1",
      sourceSeq: 5,
      needsVerification: false,
    },
    needsVerification: false,
    summary: "正在分析采集链路",
    canExecute: false,
    canReconcileStatus: false,
    updatedAt: 1_700_000_000_000,
    syncedAt: 1_700_000_010_000,
    expiresAt: 1_700_000_300_000,
    ...extra,
  };
}

function makeTasksState(extra = {}) {
  return {
    supported: true,
    baseSupported: true,
    executeSupported: false,
    degradedReason: "write_disabled",
    scopeKey: "scope_1",
    hostFilter: null,
    stateFilter: "all",
    items: [],
    nextCursor: null,
    loading: false,
    loadingMore: false,
    loaded: true,
    syncedAt: 1_700_000_010_000,
    error: null,
    selectedTaskId: null,
    detail: null,
    ...extra,
  };
}

test("summary bar hides on empty, revoked, or unknown turn and summarizes active/verifying tasks", () => {
  assert.equal(botTaskSummaryBarView(makeTasksState({ items: [] }), { revoked: false, hasUnknownTurn: false }).visible, false);
  const running = makeTask({ taskId: "t1", state: "running" });
  const verifying = makeTask({
    taskId: "t2", state: "verifying", needsVerification: true, verificationReason: "receipt_unknown",
  });
  const completed = makeTask({ taskId: "t3", state: "completed" });
  const bar = botTaskSummaryBarView(makeTasksState({ items: [running, verifying, completed] }), {
    revoked: false, hasUnknownTurn: false,
  });
  assert.equal(bar.visible, true);
  assert.equal(bar.label, "1 执行中 · 1 待核实");
  assert.equal(bar.tone, "warn");
  assert.equal(bar.detail, "只读模式");

  // Revocation and unknown Bot turn always preempt the main chat entry bar (single-slot rule).
  assert.equal(botTaskSummaryBarView(makeTasksState({ items: [running] }), { revoked: true, hasUnknownTurn: false }).visible, false);
  assert.equal(botTaskSummaryBarView(makeTasksState({ items: [running] }), { revoked: false, hasUnknownTurn: true }).visible, false);
  assert.equal(botTaskSummaryBarView(makeTasksState({ items: [completed] }), { revoked: false, hasUnknownTurn: false }).visible, false);
});

test("evidence attribution strictly distinguishes human original, DSH original, Bot summary, and external refs", () => {
  const human = describeEvidenceMessage({
    messageId: "m1", threadId: "main", spaceId, sourceRevision: 1, source: "human", text: "禁止推送", replyTo: "q1",
  }, 0);
  assert.equal(human.badge, "本人原文");
  assert.equal(human.isSummaryOnly, false);
  assert.match(human.subtitle, /#1 · 版本 v1 · 回复 q1/);

  const dsh = describeEvidenceMessage({
    messageId: "q1", threadId: "main", spaceId, sourceRevision: 2, source: "dsh", text: "对比哪个版本？",
  }, 1);
  assert.equal(dsh.badge, "DSH 原文");
  assert.equal(dsh.isSummaryOnly, false);

  const bot = describeEvidenceMessage({
    messageId: "b1", threadId: "main", spaceId, sourceRevision: 1, source: "bot", text: "摘要",
  }, 2);
  assert.equal(bot.badge, "Bot 摘要 / 参考");
  assert.equal(bot.isSummaryOnly, true);
  assert.match(bot.subtitle, /不替代原会话正文/);

  const ext = describeEvidenceMessage({
    messageId: "e1", threadId: "main", spaceId, sourceRevision: 1, source: "external", text: "CTeam 列表",
  }, 3);
  assert.equal(ext.badge, "外部上下文引用");
});

test("reconcile gating, workbench receipt, host filters, and state descriptions behave strictly", () => {
  const task = makeTask({
    state: "verifying",
    needsVerification: true,
    verificationReason: "receipt_unknown",
    canExecute: true,
    canReconcileStatus: true,
    latestCommand: {
      commandId: "c".repeat(64),
      requestId: `task_${"d".repeat(64)}`,
      kind: "message",
      revision: 1,
      phase: "unknown",
      needsVerification: true,
      verificationReason: "receipt_unknown",
    },
  });
  assert.equal(canExplicitlyReconcileCommand(task, task.latestCommand, {
    executeSupported: false, connected: true, offlineReadOnly: false, revoked: false,
  }).allowed, false);
  assert.equal(canExplicitlyReconcileCommand(task, task.latestCommand, {
    executeSupported: true, connected: false, offlineReadOnly: true, revoked: false,
  }).allowed, false);
  assert.equal(canExplicitlyReconcileCommand(task, undefined, {
    executeSupported: true, connected: true, offlineReadOnly: false, revoked: false,
  }).allowed, false);
  assert.equal(canExplicitlyReconcileCommand(task, task.latestCommand, {
    executeSupported: true, connected: true, offlineReadOnly: false, revoked: false,
  }).allowed, true);
  assert.equal(canExplicitlyReconcileCommand(task, { ...task.latestCommand, phase: "completed" }, {
    executeSupported: true, connected: true, offlineReadOnly: false, revoked: false,
  }).allowed, false);

  assert.deepEqual(buildTaskWorkbenchReceipt(task), {
    hostId: hostA, hostName: "Mac mini", workspaceName: "日志延迟分析", sessionId: "sess_1",
  });
  assert.equal(buildTaskWorkbenchReceipt(makeTask({ target: { ...task.target, sessionId: undefined } })), null);

  const hosts = extractTaskHostFilters([
    makeTask({ taskId: "t1", target: { ...task.target, hostId: hostA, hostName: "Mac mini" } }),
    makeTask({ taskId: "t2", target: { ...task.target, hostId: hostB, hostName: "Windows 办公机" } }),
  ]);
  assert.deepEqual(hosts, [
    { hostId: null, label: "全部电脑" },
    { hostId: hostA, label: "Mac mini" },
    { hostId: hostB, label: "Windows 办公机" },
  ]);

  assert.equal(describeBotTaskState("completed").label, "已完成");
  assert.equal(describeBotTaskState("failed").label, "已失败");
  assert.equal(describeCommandPhase("unknown").tone, "warn");
  assert.match(describeVerificationReason("missing_coordinates") ?? "", /工作台/);
  assert.equal(formatTaskSyncTime(null), "尚未同步");
  assert.match(describeTaskDegradedBanner("old_node", null)?.title ?? "", /暂不支持任务中心/);
  assert.match(describeTaskDegradedBanner("offline", 1_700_000_010_000)?.body ?? "", /不会自动发送/);
});

// JSX render verification for BotTaskCenterOverlay across all 5 states
const modalUrl = new URL("../src/ui/codex/BotTaskCenterModal.tsx", import.meta.url).href;
const stubs = {
  react: "export const useEffect = () => {};",
  "react/jsx-runtime": "export const Fragment = 'Fragment'; export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
  "react-native": "export const ActivityIndicator = 'ActivityIndicator', BackHandler = { addEventListener: () => ({ remove() {} }) },"
    + " Keyboard = { dismiss() {} }, Pressable = 'Pressable', ScrollView = 'ScrollView', StyleSheet = { create: s => s }, Text = 'Text', View = 'View';",
  "../hooks/useScreenInsets.ts": "export const useScreenInsets = () => ({ top: 0, bottom: 0, left: 0, right: 0 }); export const screenEdges = () => ({});",
  "./icons.tsx": "export const AlertCircleIcon = 'AlertCircleIcon', ChevronRightIcon = 'ChevronRightIcon', LaptopIcon = 'LaptopIcon', RefreshIcon = 'RefreshIcon';",
  "./Motion.tsx": "export const BusyIndicator = 'BusyIndicator';",
  "./Primitives.tsx": "export const ActionButton = 'ActionButton', Card = 'Card', Hint = 'Hint', Pill = 'Pill', text = (size, opts) => ({ fontSize: size, ...opts });",
  "./tokens.ts": "export const { metrics, colors } = globalThis.__taskModalPalette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;",
  "./TopBar.tsx": "export const TopBar = 'TopBar', TopBarBackButton = 'TopBarBackButton', TopBarTitle = 'TopBarTitle';",
};
globalThis.__taskModalPalette = { colors: codexColors("light"), metrics };
const prefix = "cetus-task-modal-test:";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return context.parentURL === modalUrl && Object.hasOwn(stubs, specifier)
      ? { url: prefix + specifier, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: "module", shortCircuit: true, source: stubs[url.slice(prefix.length)] };
    if (url !== modalUrl) return next(url, context);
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
hooks.deregister();

const kids = node => [node?.props?.children].flat(Infinity).filter(child => child && typeof child === "object");
const all = node => [node, ...kids(node).flatMap(all)];
const allText = node => all(node)
  .flatMap(n => {
    if (n.type === "Text" || n.type === "Hint") return [[n.props?.children].flat(Infinity).join("")];
    if (n.type === "ActionButton") return [String(n.props?.label ?? "")];
    if (n.type === "TopBarTitle") return [String(n.props?.title ?? ""), String(n.props?.subtitle ?? "")];
    return [];
  })
  .join("\n");
const noop = () => {};

function baseProps(overrides = {}) {
  return {
    visible: true,
    botTitle: "我的助手",
    connectionState: "connected",
    offlineReadOnly: false,
    tasks: makeTasksState(),
    onClose: noop,
    onReconnect: noop,
    onRefreshList: noop,
    onLoadMoreList: noop,
    onChangeFilter: noop,
    onSelectTask: noop,
    onCloseDetail: noop,
    onRefreshDetail: noop,
    onLoadMoreEvidence: noop,
    onLoadMoreEvents: noop,
    onReconcileStatus: noop,
    onOpenWorkbench: noop,
    ...overrides,
  };
}

test("task center keeps cached rows during refresh, shows one indicator and waits for a confirmed empty result", () => {
  const view = fields => BotTaskCenterOverlay(baseProps({ tasks: makeTasksState({ items: [], loaded: false, ...fields }) }));
  const first = view({ loading: true });
  assert.equal(all(first).filter(n => n.type === "BusyIndicator").length, 1);
  assert.match(allText(first), /正在加载已关联任务/);
  assert.doesNotMatch(allText(view({})), /暂无已关联/);
  const failed = view({ error: "列表读取失败" });
  assert.match(allText(failed), /列表读取失败/);
  assert.doesNotMatch(allText(failed), /暂无已关联/);
  assert.equal(all(failed).find(n => n.props.accessibilityLabel === "刷新任务列表").props.disabled, false);
  const cached = view({ loading: true, items: [makeTask()] });
  assert.equal(all(cached).filter(n => n.type === "BusyIndicator").length, 1);
  assert.match(allText(cached), /日志延迟分析/);
});

test("BotTaskCenterOverlay renders empty, degraded/old-node, offline, revoked, list, and detail views accurately", () => {
  // 1. Empty list
  const emptyTree = BotTaskCenterOverlay(baseProps({ tasks: makeTasksState({ items: [] }) }));
  const emptyText = allText(emptyTree);
  assert.match(emptyText, /暂无已关联任务/);
  assert.match(emptyText, /节点只读模式/);

  // 2. Old node degraded
  const oldTree = BotTaskCenterOverlay(baseProps({
    tasks: makeTasksState({ supported: false, degradedReason: "old_node", items: [] }),
  }));
  assert.match(allText(oldTree), /当前节点暂不支持任务中心视图/);

  // 3. Offline snapshot
  const offlineTree = BotTaskCenterOverlay(baseProps({
    connectionState: "offline",
    offlineReadOnly: true,
    tasks: makeTasksState({ degradedReason: "offline", items: [makeTask()] }),
  }));
  const offlineText = allText(offlineTree);
  assert.match(offlineText, /当前离线 · 仅显示只读快照/);
  assert.match(offlineText, /重连并安全刷新/);
  assert.match(offlineText, /日志延迟分析/);

  // 4. Revoked hides controlled task content
  const revokedTree = BotTaskCenterOverlay(baseProps({
    connectionState: "revoked",
    tasks: makeTasksState({ degradedReason: "revoked", items: [makeTask()] }),
  }));
  const revokedText = allText(revokedTree);
  assert.match(revokedText, /权限已撤销/);
  assert.doesNotMatch(revokedText, /日志延迟分析/);

  // 5. Detail view with verifying status, evidence attribution, and write_disabled vs executeSupported button
  const verifyingTask = makeTask({
    state: "verifying",
    needsVerification: true,
    verificationReason: "receipt_unknown",
    canExecute: true,
    canReconcileStatus: true,
    latestCommand: {
      commandId: "c".repeat(64),
      requestId: `task_${"d".repeat(64)}`,
      kind: "message",
      revision: 1,
      phase: "unknown",
      sessionId: "sess_1",
      needsVerification: true,
      verificationReason: "receipt_unknown",
    },
  });
  const detailObj = {
    taskId: verifyingTask.taskId,
    task: verifyingTask,
    commands: [verifyingTask.latestCommand],
    pendingHints: [],
    files: [],
    syncedAt: 1_700_000_010_000,
    loading: false,
    reconciling: false,
    reconcileMessage: null,
    error: null,
    evidence: {
      contextId: "ctx_1",
      contextRevision: 1,
      digest,
      items: [
        { messageId: "m1", threadId: "main", spaceId, sourceRevision: 1, source: "human", text: "只分析不改代码", deniedActions: ["writeCode"] },
        { messageId: "b1", threadId: "main", spaceId, sourceRevision: 1, source: "bot", text: "模型背景摘要" },
      ],
      deniedActions: ["writeCode"],
      nextCursor: "tc_next",
      loading: false,
      error: null,
    },
    events: {
      taskId: verifyingTask.taskId,
      revision: 2,
      events: [
        { taskId: verifyingTask.taskId, seq: 1, kind: "task_prepared", source: "human", revision: 1, recordedAt: 1_700_000_000_000, summary: "已准备任务预览" },
      ],
      nextSeq: 1,
      hasMore: false,
      resetRequired: false,
      loading: false,
      error: null,
    },
  };

  // Write switch OFF -> no reconcile button!
  const readOnlyDetail = BotTaskCenterOverlay(baseProps({
    tasks: makeTasksState({
      executeSupported: false,
      degradedReason: "write_disabled",
      selectedTaskId: verifyingTask.taskId,
      detail: detailObj,
    }),
  }));
  const roText = allText(readOnlyDetail);
  assert.match(roText, /本人原文/);
  assert.match(roText, /只分析不改代码/);
  assert.match(roText, /Bot 摘要 \/ 参考/);
  assert.match(roText, /不以摘要冒充原文/);
  assert.match(roText, /在工作台打开原会话/);
  assert.match(roText, /加载更多原文依据/);
  assert.doesNotMatch(roText, /核对主机原命令状态/);

  // Write switch ON + executeSupported -> reconcile button rendered and wired!
  let reconciled = null;
  const execDetail = BotTaskCenterOverlay(baseProps({
    tasks: makeTasksState({
      executeSupported: true,
      degradedReason: "none",
      selectedTaskId: verifyingTask.taskId,
      detail: detailObj,
    }),
    onReconcileStatus: (taskId, commandId, requestId) => { reconciled = { taskId, commandId, requestId }; },
  }));
  const reconcileBtn = all(execDetail).find(n => n.type === "ActionButton" && n.props?.label === "核对主机原命令状态");
  assert.ok(reconcileBtn, "reconcile button must appear when executeSupported and command needs verification");
  reconcileBtn.props.onPress();
  assert.deepEqual(reconciled, {
    taskId: verifyingTask.taskId,
    commandId: verifyingTask.latestCommand.commandId,
    requestId: verifyingTask.latestCommand.requestId,
  });
});

test("BotChatScreen wires Task Center without unmounting chat draft or hijacking ordinary sendMessage", () => {
  const chatSource = readFileSync(new URL("../src/screens/BotChatScreen.tsx", import.meta.url), "utf8");
  assert.match(chatSource, /BotTaskCenterOverlay/);
  assert.match(chatSource, /botTaskSummaryBarView/);
  assert.match(chatSource, /display:\s*taskCenterOpen\s*\?\s*"none"\s*:\s*"flex"/);
  assert.match(chatSource, /setTaskCenterOpen\(false\)/);
  assert.match(chatSource, /botStore\.sendMessage/);
});

test("P4-A review regressions: host filter persistence, unfiltered summary bar, latest-only reconcile, no double insets, offline workbench disabled", () => {
  // 1) Active host filter stays visible when filtered items become empty (never traps user).
  const emptyFiltered = makeTasksState({
    hostFilter: hostA,
    stateFilter: "failed",
    knownHosts: [{ hostId: hostA, label: "Mac mini" }, { hostId: hostB, label: "Windows 办公机" }],
    items: [],
    summaryItems: [makeTask({ taskId: "t_active", state: "running" })],
  });
  const hostOpts = extractTaskHostFilters(emptyFiltered.items, emptyFiltered.knownHosts, emptyFiltered.hostFilter);
  assert.deepEqual(hostOpts, [
    { hostId: null, label: "全部电脑" },
    { hostId: hostA, label: "Mac mini" },
    { hostId: hostB, label: "Windows 办公机" },
  ]);
  const barWhileFiltered = botTaskSummaryBarView(emptyFiltered, { revoked: false, hasUnknownTurn: false });
  assert.equal(barWhileFiltered.visible, true);
  assert.match(barWhileFiltered.label, /1 执行中/);

  const filteredTree = BotTaskCenterOverlay(baseProps({ tasks: emptyFiltered }));
  const filteredText = allText(filteredTree);
  assert.match(filteredText, /全部电脑/);
  assert.match(filteredText, /Mac mini/);

  // 2) Multi-command [bind(bound), message(unknown)] only allows reconcile on latestCommand, NOT historical bind.
  const bindCmd = { commandId: "c_bind", requestId: "req_bind", kind: "bind", revision: 1, phase: "bound", sessionId: "sess_1", needsVerification: false };
  const msgCmd = { commandId: "c_msg", requestId: "req_msg", kind: "message", revision: 1, phase: "unknown", sessionId: "sess_1", needsVerification: true, verificationReason: "receipt_unknown" };
  const multiTask = makeTask({ state: "verifying", latestCommand: msgCmd, needsVerification: true, canExecute: true, canReconcileStatus: true });
  assert.equal(canExplicitlyReconcileCommand(multiTask, bindCmd, {
    executeSupported: true, connected: true, offlineReadOnly: false, revoked: false,
  }).allowed, false);
  assert.equal(canExplicitlyReconcileCommand(multiTask, msgCmd, {
    executeSupported: true, connected: true, offlineReadOnly: false, revoked: false,
  }).allowed, true);

  // 3) BotTaskCenterModal does not double-apply screenEdges(insets) and disables workbench buttons while offline.
  const modalSource = readFileSync(new URL("../src/ui/codex/BotTaskCenterModal.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(modalSource, /screenEdges\(/);

  const offlineListTree = BotTaskCenterOverlay(baseProps({
    connectionState: "offline",
    offlineReadOnly: true,
    tasks: makeTasksState({
      degradedReason: "offline",
      items: [makeTask({ taskId: "t_off" })],
    }),
  }));
  const offlineOpenWb = all(offlineListTree).find(n => n.type === "ActionButton" && n.props?.label === "打开工作台");
  assert.ok(offlineOpenWb);
  assert.equal(offlineOpenWb.props.disabled, true);
});
