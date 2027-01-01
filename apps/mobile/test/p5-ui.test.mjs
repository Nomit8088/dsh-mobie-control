import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as protocol from "@dsh-mobile/protocol";
import { createEmptyBotTasksState } from "../src/store/bot-tasks.ts";
import * as taskView from "../src/ui/codex/bot-task-view.ts";
import { metrics } from "../src/ui/codex/palette.ts";

const read = name => readFileSync(new URL(`../src/${name}.tsx`, import.meta.url), "utf8");
const screen = read("screens/BotChatScreen");
const noop = () => {};
const jsx = (type, props) => ({ type, props });
const stub = new Proxy({}, { get: (_, name) => name });
const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
const text = tree => nodes(tree).filter(n => ["Text", "Hint"].includes(n.type)).flatMap(n => n.props.children).join("");
const buttons = (tree, label) => nodes(tree).filter(n => n.props.label === label).map(n => n.props);
const button = (tree, label) => buttons(tree, label)[0];

// 运行实际 JSX 与回调。保留 hook 状态，以检查二次确认和切换后的旧入口。
function mount(name, source = read(`ui/codex/${name}`), env = {}) {
  const state = [], exports = {};
  let cursor;
  const modules = {
    react: { useEffect: noop, useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], value => { state[i] = value; }];
    } },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { View: "View", Text: "Text", Pressable: "Pressable", Keyboard: { dismiss: noop }, StyleSheet: { create: x => x } },
    "@dsh-mobile/protocol": protocol,
    "./tokens.ts": { metrics, useCodexColors: () => ({}), useCodexFonts: () => metrics.font },
    "./Primitives.tsx": { ActionButton: "Button", Card: "Card", Hint: "Hint", Badge: "Badge", text: noop },
    "../hooks/useScreenInsets.ts": { useScreenInsets: () => ({ bottom: 0 }) },
    "./bot-task-view.ts": taskView,
    "./Sheet.tsx": { CodexSheet: "Sheet" },
    "./BotCoordCard.tsx": name === "BotCoordTopics" ? card.exports : undefined,
  };
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  compileFunction(outputText, ["require", "exports", ...Object.keys(env)])(id => modules[id] ?? stub, exports, ...Object.values(env));
  return Object.assign(props => { cursor = 0; return exports[name](props); }, { exports });
}

const card = mount("BotCoordCard");
const goal = { goalId: "goal-a", originThreadId: "origin-a", title: "检查大字号", updatedAt: 1 };
const detail = { goal, syncedAt: 10, items: [{ itemId: "one", route: "ordinary", pending: "approval", delivery: "accepted",
  execution: "unknown", freshness: "stale", updatedAt: 9 }], events: [{ eventId: "e", seq: 1, kind: "milestone", summary: "找到列宽问题", occurredAt: 9 }] };

test("T09 原话题的同名目标按目标 ID 跳转，保留原事件和旧端入口", () => {
  const calls = [];
  const snapshot = { online: true, goals: [detail, { ...detail, goal: { ...goal, goalId: "goal-b" } }] };
  const render = (onOpenTopic = id => calls.push(id)) => card({ snapshot, pending: [], store: { refresh: noop }, onOpenTopic });
  const entry = button(render(), "阶段成果 · 找到列宽问题");
  assert.equal(entry.accessibilityLabel, entry.label);
  entry.onPress();
  assert.match(text(render(null)), /找到列宽问题/);
  assert.equal(button(render(null), "查看任务话题"), undefined);
  const links = buttons(render(), "查看任务话题");
  assert.equal(links.length, 2);
  links[1].onPress();
  assert.deepEqual(calls, ["goal-b"]);
  assert.equal(nodes(render()).find(n => n.type === "Sheet").props.visible, false);
});

test("T09 任务中心保留受管任务，已连接且获权时才可查看跨话题跟进", () => {
  const overlay = mount("BotTaskCenterOverlay", read("ui/codex/BotTaskCenterModal"));
  let calls = 0;
  const render = props => overlay({ visible: true, connectionState: "connected", tasks: { ...createEmptyBotTasksState(), supported: true, loaded: true },
    onOpenCoordCenter: () => calls++, ...props });
  assert.match(text(render()), /暂无已关联受管任务/);
  assert.doesNotMatch(text(render()), /仅保留普通聊天|暂不支持任务中心/);
  assert.match(text(render({ onOpenCoordCenter: undefined })), /暂无已关联任务/);
  for (const props of [{ connectionState: "revoked" }, { offlineReadOnly: true }, { onOpenCoordCenter: undefined }]) {
    assert.equal(button(render(props), "跨话题跟进"), undefined);
  }
  assert.equal(calls, 0);
  button(render(), "跨话题跟进").onPress();
  assert.equal(calls, 1);
});

test("T09/T31 聊天发送回调只截获纯文本追问，加载授权时保留草稿，引用和附件走原路径", async () => {
  const body = screen.slice(screen.indexOf("const handleSend ="), screen.indexOf("const uploadDrafts ="));
  const calls = [], draft = "检查大字号任务进度如何？", composer = { text: draft, quotes: [] }, attachments = [];
  const draftRef = { current: { scope: "scope" } };
  let granted = false;
  const send = mount("Send", `export function Send() { ${body} return handleSend(); }`, {
    useCallback: fn => fn, canSend: true, needsImageModel: false, sendingDraft: { current: false },
    botStore: { supportsCoordTopics: () => granted, tryCoordQuery: text => { calls.push(["query", text]); return true; },
      sendMessage: async (...args) => { calls.push(["send", ...structuredClone(args)]); return { ok: true }; } },
    Keyboard: { dismiss: noop }, speechSession: { cancel: noop }, draft, draftScope: "scope", draftRevision: { current: 0 },
    draftRef, mounted: { current: true }, composer, attachments, attachmentDrafts: attachments,
    updateDraft: value => calls.push(["draft", value]), setAttachmentDrafts: noop, showToast: noop,
  });
  await send();
  assert.deepEqual(calls.splice(0), [["query", draft]]);
  granted = true;
  await send();
  assert.deepEqual(calls, [["query", draft], ["draft", ""]]);
  composer.quotes.push({ text: "原文" });
  await send();
  composer.quotes.length = 0;
  attachments.push({ attachmentId: "img" });
  await send();
  assert.deepEqual(calls.filter(c => c[0] === "send"), [["send", draft, { attachments: [] }], ["send", draft, { attachments }]]);
  assert.equal(calls.filter(c => c[0] === "query").length, 1);
  draftRef.current.scope = "other-thread";
  calls.length = 0;
  await send();
  assert.deepEqual(calls, []);
});

test("T09/T13 只有已协商且无空间路由的新连接首次加载主机授权，切换话题或重新授权后旧回调失效", () => {
  const body = screen.slice(screen.indexOf("const canManageDsh ="), screen.indexOf("const eligibleConfirmations ="));
  const context = { threadId: "origin" }, requests = [];
  const active = { context, connectionState: "connected", tasks: createEmptyBotTasksState(), messages: [], pendingConfirmations: [] };
  const spacesSnapshot = { items: [], turnRoutes: {}, threadRoutes: {} };
  const gate = mount("Gate", `export function Gate() { ${body} return { coordTopics, currentTopics }; }`, {
    privateDispatchSnap: null,
    useSyncExternalStore: (_, get) => get(), useMemo: fn => fn(), useEffect: fn => fn(), useState: () => [null],
    botStore: { getSnapshot: () => ({ active }), spaces: { sendTarget: noop }, coordCenter: { getSnapshot: () => null },
      isCurrentDshConnection: () => true, supportsCoordTopics: () => !!active.dshAccess?.hosts.size,
      dshConnection: async (_, request) => requests.push(request) },
    appForeground: true, active, spacesSnapshot, detailsOpen: false, taskCenterRequested: false, revoked: false, PRIVATE_CHAT_V2: false,
    noSubscription: noop, nodeId: "n", botId: "b", platformAccount: null, setTaskCenterOpen: noop,
  });
  assert.equal(gate().coordTopics, false);
  context.coordTopics = true;
  spacesSnapshot.threadRoutes.origin = { spaceId: "s" };
  assert.equal(gate().coordTopics, false);
  assert.deepEqual(requests, []);
  delete spacesSnapshot.threadRoutes.origin;
  assert.equal(gate().coordTopics, false);
  active.dshAccess = { context, hosts: new Set(["host"]) };
  const { currentTopics } = gate();
  assert.equal(currentTopics(), true);
  assert.deepEqual(requests, [{ action: "list" }]);
  active.activeThreadId = "other";
  assert.equal(currentTopics(), false);
  active.activeThreadId = context.threadId;
  active.dshAccess = { context, hosts: new Set(["another"]) };
  assert.equal(currentTopics(), false);
});

const topicThreadId = `t:bot:account:ct_${"a".repeat(32)}`;
const topic = { threadId: topicThreadId, title: "任务甲", archived: true, pinned: false, isMain: false, messageCount: 0 };
const tick = () => new Promise(resolve => setImmediate(resolve));

test("V3 话题列表优先摘要，保留当前和主话题，其他话题可归档和删除", () => {
  const sheet = mount("BotThreadsSheet");
  const item = { threadId: "t:bot:account:manual123", title: "官网改版", messageCount: 5, summary: "窄屏导航的三个断点", lastMessageAt: 50 };
  const main = { threadId: "main", title: "主话题", isMain: true, messageCount: 0 };
  const render = (activeThreadId, canMutate = true) => sheet({ visible: true, canMutate, activeThreadId, threads: [item, main] });
  const current = render(item.threadId);
  assert.equal(button(current, "新话题").variant, "brand");
  assert.match(text(current), /话题列表.*官网改版5 条记录 · 窄屏导航的三个断点.*主话题0 条记录 · 暂无消息/);
  assert.doesNotMatch(text(current), /删除|最近|置顶归档/);
  assert.match(text(render(main.threadId)), /重命名置顶归档删除/);
  assert.doesNotMatch(text(render(main.threadId, false)), /重命名|删除|置顶/);
});

test("T09/T10 任务话题不会当作普通聊天，隐藏时不泄露标题或计数，继续、置顶、确认删除各做一次", async () => {
  const sheet = mount("BotThreadsSheet");
  const calls = [];
  const props = { visible: true, canMutate: true, threads: [topic], onClose: noop, onToast: noop,
    onSelect: id => calls.push(["select", id]), onOpenTopic: id => calls.push(["open", id]),
    onUpdate: args => calls.push(["update", args]), onDelete: id => calls.push(["delete", id]) };
  const render = overrides => sheet({ ...props, ...overrides });
  const hidden = text(render({ onOpenTopic: undefined }));
  assert.doesNotMatch(hidden, /任务甲/);
  assert.match(hidden, /共 0 个话题/);
  assert.match(text(render()), /任务甲.*只读/);
  assert.doesNotMatch(text(render()), /重命名|0 条消息|取消归档|置顶/);
  const press = label => {
    const handler = nodes(render()).find(n => n.props.onPress && [n.props.accessibilityLabel, n.props.label, text(n)].includes(label));
    assert.ok(handler, label);
    handler.props.onPress();
  };
  press("查看任务话题 任务甲");
  press("继续跟进");
  await tick();
  props.threads = [{ ...topic, archived: false }];
  press("置顶");
  await tick();
  press("删除");
  assert.match(text(render()), /无法恢复此入口.*记录和待办会保留.*不会停止/);
  assert.deepEqual(calls, [["open", topicThreadId], ["update", { threadId: topicThreadId, archived: false }],
    ["update", { threadId: topicThreadId, pinned: true }]]);
  press("确认删除");
  await tick();
  assert.deepEqual(calls.at(-1), ["delete", topicThreadId]);
  props.threads = [{ ...topic, threadId: "t:bot:account:manual123" }];
  press("切换到话题 任务甲");
  await tick();
  assert.deepEqual(calls.at(-1), ["select", props.threads[0].threadId]);
  assert.match(text(render()), /重命名.*取消归档/);
});

test("T09/T10 只读面板按来源和目标消歧，展示原事件且只在显式继续时恢复原话题", async () => {
  const panel = mount("BotCoordTopics");
  const calls = [];
  const center = { busy: false, goals: [goal, { ...goal, goalId: "goal-b", originThreadId: "origin-b" }] };
  const store = { openCoordTopic: (...args) => calls.push(args), updateThread: args => calls.push(args),
    closeCoordCenter: () => calls.push("close"), coordCenter: { getSnapshot: () => center } };
  const render = () => panel({ store, center, bottomInset: 0 });
  buttons(render(), "查看进度")[1].onPress();
  assert.deepEqual(calls, [["origin-b", "goal-b"]]);
  const link = { originThreadId: goal.originThreadId, goalId: goal.goalId, revision: 2 };
  Object.assign(center, { detail, goals: [], link });
  assert.match(text(render()), /发起话题/);
  assert.equal(button(render(), "继续跟进"), undefined);
  Object.assign(link, { topicThreadId, archived: true });
  const tree = render();
  assert.match(text(tree), /已归档.*已受理.*结果待核实.*信息可能过期.*找到列宽问题/);
  assert.doesNotMatch(text(tree), /执行成功|任务已完成/);
  assert.equal(nodes(tree).some(n => /审批通过|允许|重试派发|暂存|拒绝|发送|打开交付物/.test(n.props.label)), false);
  assert.equal(calls.length, 1);
  await button(tree, "继续跟进").onPress();
  assert.deepEqual(calls.at(-1), { threadId: topicThreadId, archived: false });
  link.archived = false;
  assert.equal(button(render(), "继续跟进"), undefined);
  render().props.onClose();
  assert.equal(calls.at(-1), "close");
});

test("T09 只读详情显式返回原入口，阻止未获授权、草稿、引用、附件、流式回复和失效的切题操作", async () => {
  const panel = mount("BotCoordTopics");
  const body = screen.slice(screen.indexOf("const originThreadId ="), screen.indexOf("const connectionGuide ="));
  const calls = [], origin = goal.originThreadId, composer = { text: "", quotes: [] }, attachmentDrafts = [];
  const active = { context: { threadId: "main" }, activeThreadId: "other", threads: [{ threadId: origin }] };
  const center = { busy: false, goals: [], detail, link: { originThreadId: origin, goalId: goal.goalId, revision: 3 } };
  const store = { getSnapshot: () => ({ active }), closeCoordCenter: () => calls.push("close"),
    coordCenter: { getSnapshot: () => center }, spaces: { threadSpace: noop },
    selectThread: async id => { calls.push(id); return true; } };
  let authorized = true;
  const action = mount("Origin", `export function Origin({ dshThread, coordTopics, taskCenterOpen }) { ${body} return originAction; }`, {
    active, botStore: store, coordCenter: center, composer, attachmentDrafts, uploadingAttachment: false, voiceBusy: false,
    draftRef: { current: { scope: "s", composer } }, draftScope: "s", sendingDraft: { current: false }, attachmentUpload: { current: null },
    attachmentPickerOpen: { current: false }, dshContext: active.context, currentTopics: () => authorized,
    mounted: { current: true }, showToast: noop, isBotCoordTopicId: protocol.isBotCoordTopicId,
    setTaskCenterOpen: () => calls.push("center"), showChat: () => calls.push("showChat"),
  });
  const render = () => panel({ center, store, origins: new Map([[origin, "项目讨论"]]), originAction: action({
    dshThread: active.activeThreadId, coordTopics: authorized, taskCenterOpen: true,
  }) });
  const back = () => button(render(), "回到发起话题");
  const blocked = reason => {
    assert.equal(back().disabled, true);
    assert.match(text(render()), reason);
    back().onPress();
    assert.deepEqual(calls, []);
  };
  assert.match(text(render()), /发起话题 · 项目讨论/);
  const previous = back();
  authorized = false;
  blocked(/权限/);
  previous.onPress();
  authorized = true;
  active.threads = [];
  blocked(/权限/);
  previous.onPress();
  active.threads = [{ threadId: origin }];
  active.streaming = {};
  blocked(/回复/);
  active.streaming = null;
  attachmentDrafts.push({});
  blocked(/附件/);
  attachmentDrafts.length = 0;
  composer.quotes.push({ text: "引用" });
  blocked(/引用/);
  composer.quotes.length = 0;
  composer.text = "尚未发送";
  blocked(/草稿/);
  previous.onPress();
  assert.deepEqual(calls, []);
  active.activeThreadId = origin;
  await back().onPress();
  assert.deepEqual(calls, ["close", "center", "showChat"]);
  active.activeThreadId = "other";
  composer.text = "";
  calls.length = 0;
  await back().onPress();
  assert.deepEqual(calls, ["close", "center", "showChat", origin]);
});
