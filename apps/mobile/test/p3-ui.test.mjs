import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_ROUTE_OPTIONS, BOT_CAP_THREADS,
  encodeBotFrame, parseBotRouteListResponse } from "@dsh-mobile/protocol";
import { createTaskHarness, HOST_1, waitFor } from "./support/bot-task-harness.mjs";
import { allowsChange } from "../src/store/personal-queue.ts";
import { supportsBotRouteOptions } from "../src/transport/bot-connection.ts";
import * as helpers from "../src/ui/codex/bot-ui-helpers.ts";
import { metrics } from "../src/ui/codex/palette.ts";

const read = path => readFileSync(new URL(`../src/${path}.tsx`, import.meta.url), "utf8");
const screen = read("screens/BotChatScreen");
const jsx = (type, props) => ({ type, props });
const noop = () => {};
const stub = new Proxy({}, { get: (_, key) => key });
function render(name, source = read(`ui/codex/${name}`), environment = {}) {
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const state = [];
  let cursor;
  const modules = {
    react: { useMemo: fn => fn(), useEffect: noop, useRef: current => ({ current: current ?? state.queue }), useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], next => { state[i] = next; }];
    } },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { ...environment.native, Text: "Text", View: "View", TextInput: "TextInput", StyleSheet: { create: s => s } },
    "./tokens.ts": { metrics, useCodexColors: () => ({}), useCodexFonts: () => metrics.font },
    "./Primitives.tsx": { ActionButton: "Button", Hint: "Hint", text: noop },
    "./Motion.tsx": { useHaptics: () => noop }, "./bot-ui-helpers.ts": helpers,
    "./bot-task-view.ts": { formatTaskActionLabel: () => "只分析" }, "../../store/personal-queue.ts": { allowsChange },
  };
  const exports = {};
  compileFunction(outputText, ["require", "exports", ...Object.keys(environment)])(id => modules[id] ?? stub, exports, ...Object.values(environment));
  return Object.assign(props => { cursor = 0; return exports[name](props); }, { state });
}
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
const button = (tree, label) => nodes(tree).find(n => n.props.label === label)?.props;
const text = tree => nodes(tree).filter(n => ["Text", "Hint"].includes(n.type)).map(n => n.props.children).flat().join("");
const receipt = { hostId: `h_${"1".repeat(32)}`, hostName: "Mac", workspaceName: "Cetus", sessionId: "session-12345678" };

test("T05/T12 历史四字段只显示关联会话，打开原工作台，撤权后无入口", () => {
  const part = screen.slice(screen.indexOf("{dshAuthorized && (!botStore.spaces.messageRoute"), screen.indexOf("{msg.sources?.length ||"));
  const calls = [], hosts = new Set([receipt.hostId]);
  const renderReceipt = render("Receipt", `export const Receipt = msg => <>${part}</>`, {
    dshAuthorized: true, botStore: { spaces: { messageRoute: noop } }, dshHosts: hosts, Keyboard: { dismiss: noop },
    onOpenDshReceipt: r => calls.push(r), Pressable: "Pressable", LaptopIcon: "Laptop", Text: "Text", View: "View", Hint: "Hint",
    colors: {}, fonts: {}, text: noop, ChevronRightIcon: "Arrow",
  });
  const tree = () => renderReceipt({ dshDispatches: [receipt] });
  assert.match(text(tree()), /关联会话.*Mac.*Cetus.*12345678/);
  assert.doesNotMatch(text(tree()), /成功|完成|已派发|受理/);
  nodes(tree()).find(n => n.type === "Pressable").props.onPress();
  assert.deepEqual(calls, [receipt]);
  const declared = () => renderReceipt({ dispatchReceipt: { ...receipt, milestone: "succeeded", files: [{ ref: "f", name: "report.md" }] } });
  assert.match(text(declared()), /声明了 1 个文件/);
  assert.doesNotMatch(text(declared()), /已核实|可读|交付|已完成/);
  const open = nodes(declared()).find(n => n.type === "Pressable").props;
  assert.match(open.accessibilityLabel, /声明了 1 个文件/);
  open.onPress();
  assert.deepEqual(calls, [receipt, receipt]);
  hosts.clear();
  assert.equal(text(tree()), "");
  assert.equal(text(declared()), "");
});

test("B05 指定会话停止要确认执行时的当前回合，仍可拒绝，目标准确才允许逐次批准", () => {
  const card = render("BotConfirmationCard"), calls = [];
  const argsPreview = { ...receipt, action: "stop" };
  const confirmation = { toolName: "bot_dsh_stop", allowTurnGrant: true, expiresAt: Date.now() + 60000, argsPreview };
  const tree = () => card({ confirmation, answerable: true, busy: false, onRespond: d => calls.push(d) });
  assert.match(text(tree()), /执行时.*当前回合.*可能与预览时不同/);
  assert.equal(button(tree(), "本回合免再问"), undefined);
  button(tree(), "允许停止").onPress();
  assert.deepEqual(calls, []);
  button(tree(), "再次点击 · 确认停止").onPress();
  assert.deepEqual(calls, [{ approved: true }]);
  delete argsPreview.sessionId;
  assert.equal(button(tree(), "确认操作").disabled, true);
  button(tree(), "拒绝").onPress();
  assert.deepEqual(calls.at(-1), { approved: false });
});

test("T04/T05 普通派发说明预览边界，仅二次确认后响应，缺失指令禁止批准", () => {
  const card = render("BotConfirmationCard");
  const calls = [];
  const argsPreview = { ...receipt, action: "send_to_session", instruction: "查看首页" };
  const confirmation = { toolName: "bot_dsh_dispatch", expiresAt: Date.now() + 60000, argsPreview };
  const tree = () => card({ confirmation, answerable: true, busy: false, onRespond: d => calls.push(d) });
  assert.match(text(tree()), /脱敏.*截短/);
  assert.match(text(tree()), /尾号 12345678/);
  const actions = helpers.getBotConfirmationActions(confirmation);
  button(tree(), actions.approveOnceLabel).onPress();
  assert.deepEqual(calls, []);
  button(tree(), actions.confirmOnceAgainLabel).onPress();
  assert.deepEqual(calls, [{ approved: true }]);
  button(tree(), actions.rejectLabel).onPress();
  assert.deepEqual(calls.at(-1), { approved: false });
  delete argsPreview.instruction;
  assert.equal(button(tree(), actions.approveOnceLabel).disabled, true);
});

test("T05/T06 选定后的个人确认只允许本人原文单次入队，区分新建和接续", () => {
  const card = render("BotConfirmationCard");
  const calls = [];
  const argsPreview = { ...receipt, action: "enqueue", instruction: "查看首页" };
  const confirmation = { toolName: "bot_dsh_personal", allowTurnGrant: true, expiresAt: Date.now() + 60000, argsPreview };
  const tree = () => card({ confirmation, answerable: true, busy: false, onRespond: d => calls.push(d) });
  assert.match(text(tree()), /接续.*个人队列.*本人原文.*查看首页/);
  assert.equal(button(tree(), "本回合免再问"), undefined);
  button(tree(), "允许入队").onPress();
  assert.deepEqual(calls, []);
  button(tree(), "再次点击 · 确认入队").onPress();
  assert.deepEqual(calls, [{ approved: true }]);
  delete argsPreview.sessionId;
  assert.match(text(tree()), /新建.*个人队列/);
  assert.doesNotMatch(text(tree()), /已受理|已发送|已完成/);
});

test("T06 个人队列仅待发可改撤，开始发送后立即收起编辑，暂停和远端停止分别操作", () => {
  const calls = [], alerts = [];
  const panel = render("SessionQueue", `${read("ui/codex/PersonalSessionSheet")}\nexport { SessionQueue };`, {
    native: { Alert: { alert: (...args) => alerts.push(args) } },
  });
  const items = ["waiting", "sending", "accepted", "unknown"].map((state, i) => ({ id: String(i), state, text: `原文${i}` }));
  const tree = () => panel({ target: receipt });
  tree();
  panel.state[0] = { view: { revision: 6, items, state: "running" } };
  const queue = { run: (...args) => calls.push(args) };
  // 模拟挂载后由 effect 创建的队列。
  panel.state.queue = queue;
  assert.match(text(tree()), /待发送.*发送中.*已受理.*待核实/);
  for (const label of ["编辑", "删除"]) assert.equal(nodes(tree()).filter(n => n.props.label === label).length, 1);
  button(tree(), "编辑").onPress();
  assert.ok(button(tree(), "保存"));
  items[0].state = "sending";
  assert.equal(button(tree(), "保存"), undefined);
  button(tree(), "暂停队列").onPress();
  button(tree(), "停止电脑当前运行").onPress();
  assert.deepEqual(calls, [[{ action: "pause" }, 6]]);
  alerts[0][2][1].onPress();
  assert.deepEqual(calls.at(-1), [{ action: "stop" }, 6]);
});

test("T06 聊天停止只取消 Bot 本轮，不改个人队列和远端任务", () => {
  const props = screen.slice(screen.indexOf("onStop={isStreaming"), screen.indexOf("onAttachments={", screen.indexOf("onStop={isStreaming")));
  const calls = [];
  const composer = render("Composer", `export const Composer = isStreaming => <ComposerStub ${props} />`, {
    ComposerStub: "Composer", paint: { flush: noop }, botStore: { cancelActiveTurn: reason => calls.push(reason) },
  });
  assert.equal(composer(false).props.onStop, undefined);
  assert.equal(composer(true).props.stopLabel, "停止 Bot 回复");
  composer(true).props.onStop();
  assert.deepEqual(calls, ["user_cancelled"]);
});

test("T04/T06 受管授权与发送分开，过期目标不提供投递", () => {
  const panel = render("BotTaskDispatchPanel");
  const calls = [], items = [{ messageId: "m", source: "human", text: "本人原文" }];
  const state = { selected: items, evidence: { items, deniedActions: [] }, preview: { taskId: "task" },
    route: { expiresAt: Date.now() + 60000, target: { ...receipt, projectId: "project", versionFamily: "v1", workspaceId: "workspace", title: "首页", environmentRevision: 1 } } };
  const store = { getSnapshot: () => ({}), taskDispatchContext: () => ({}), taskDispatch: { state, run: (_, action) => calls.push(action) } };
  const tree = () => panel({ store });
  assert.match(text(tree()), /沙箱.*本人原文/);
  button(tree(), "已核对完整原文、目标和有效期，确认授权").onPress();
  assert.deepEqual(calls, ["allow"]);
  assert.equal(button(tree(), "发送到上述电脑"), undefined);
  state.authorized = true;
  button(tree(), "发送到上述电脑").onPress();
  assert.deepEqual(calls, ["allow", "send"]);
  state.route.expiresAt = 1;
  assert.equal(button(tree(), "发送到上述电脑").disabled, true);
  state.authorized = false;
  assert.equal(button(tree(), "已核对完整原文、目标和有效期，确认授权").disabled, true);
  button(tree(), "拒绝授权，不投递").onPress();
  assert.deepEqual(calls, ["allow", "send", "deny"]);
});

test("T04/T14 二次确认前改选，旧预览消失且仅能拒绝", () => {
  const card = render("BotConfirmationCard");
  const calls = [];
  const confirmation = { toolName: "bot_dsh_dispatch", expiresAt: Date.now() + 60000,
    argsPreview: { ...receipt, action: "send_to_session", instruction: "旧指令" } };
  const tree = routeChanged => card({ confirmation, routeChanged, answerable: true, busy: false, onRespond: d => calls.push(d) });
  const actions = helpers.getBotConfirmationActions(confirmation);
  button(tree(false), actions.approveOnceLabel).onPress();
  const invalid = tree(true);
  assert.doesNotMatch(text(invalid), /旧指令|Mac|Cetus/);
  assert.match(text(invalid), /改选.*失效.*等待新预览/);
  assert.deepEqual(nodes(invalid).filter(n => n.type === "Button").map(n => n.props.label), ["拒绝旧请求"]);
  button(invalid, "拒绝旧请求").onPress();
  assert.deepEqual(calls, [{ approved: false }]);
});

test("T04/T12/T13 仅在前台有权且收到当前选择时显示，进度不触发额外探测", () => {
  const body = screen.match(/const revoked = [^;]+;/)[0] + screen.slice(screen.indexOf("const isConnected = active?"), screen.indexOf("const taskCenterOpen ="));
  const context = { threadId: "thread" }, choice = { intentId: "intent" };
  const spacesSnapshot = { items: [], turnRoutes: {}, threadRoutes: {} };
  const active = { context, connectionState: "connected", tasks: { items: [], summaryItems: [] }, messages: [], pendingConfirmations: [],
    streaming: { tools: [{ toolName: "bot_resolve_execution_target" }] } };
  const run = render("Gate", `export const Gate = appForeground => { ${body} return { routeChoice, needsDsh }; }`, {
    useSyncExternalStore: (_, read) => read(), noSubscription: noop, privateDispatchSnap: null,
    active, useState: () => [null], useMemo: fn => fn(), useEffect: noop, botStore: { isCurrentDshConnection: () => true, spaces: { sendTarget: noop } },
    spacesSnapshot, isBotDshTool: () => true, taskCenterRequested: false, supportsBotRouteOptions, BOT_CAP_PERSONAL,
    detailsOpen: false, platformAccount: null, nodeId: "node", botId: "bot", PRIVATE_CHAT_V2: false,
  });
  assert.ok(!run(true).routeChoice);
  active.routeChoice = choice;
  assert.deepEqual(run(true), { routeChoice: choice, needsDsh: false });
  active.pendingConfirmations.push({ confirmation: { toolName: "bot_dsh_personal" } });
  assert.equal(run(true).needsDsh, false);
  Object.assign(context, { personal: true, routeOptions: true, dshDispatch: true, negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_ROUTE_OPTIONS] });
  assert.equal(run(true).needsDsh, false);
  context.negotiatedCaps.push(BOT_CAP_PERSONAL);
  assert.equal(run(true).needsDsh, true);
  assert.ok(!run(false).routeChoice);
  active.connectionState = "revoked";
  assert.ok(!run(true).routeChoice);
  active.connectionState = "disconnected";
  assert.ok(!run(true).routeChoice);
  active.connectionState = "connected";
  active.dshAccess = { context, hosts: new Set() };
  assert.ok(!run(true).routeChoice);
  active.dshAccess.hosts.add(receipt.hostId);
  spacesSnapshot.threadRoutes.thread = { spaceId: "unverified" };
  assert.ok(!run(true).routeChoice);
  assert.equal(helpers.humanizeBotTool({ toolName: "bot_resolve_execution_target", phase: "progress" }).label, "正在核对委托目标");
});

test("T04/T05/T28 本人选择只传原选项，显示两类目标、原文和未核实状态，支持翻页与改选", () => {
  const panel = render("BotRouteChoicePanel", undefined, { native: { Keyboard: { dismiss: noop } } });
  const page = parseBotRouteListResponse({ revision: 2, complete: true, expiresAt: Date.now() + 60000, nextCursor: "next", options: [
    { hostLabel: "Mac", workspaceLabel: "Cetus v1", sessionLabel: "首页 · 尾号 12345678", mode: "continue", optionId: "existing", available: true },
    { hostLabel: "Mac", workspaceLabel: "Cetus v2", mode: "new", optionId: "create", available: true },
    { hostLabel: "其他电脑", workspaceLabel: "另一个项目", mode: "continue", optionId: "offline", available: false },
  ] });
  assert.ok(page);
  const choice = { ...page, sourceMessageId: "source", text: "  核实首页\n", intentId: "intent", busy: false };
  const calls = [];
  const store = { selectRoute: (snapshot, id) => calls.push([snapshot, id]), loadMoreRoutes: snapshot => calls.push([snapshot]) };
  const tree = (approvalVisible = true) => panel({ store, choice, approvalVisible });
  button(tree(), "选择本条委托的目标").onPress();
  assert.ok(text(tree()).includes(choice.text));
  assert.match(text(tree()), /新建会话.*Mac.*Cetus v2/s);
  assert.match(text(tree()), /接续会话.*Mac.*Cetus v1.*尾号 12345678/s);
  assert.match(text(tree()), /下一条.*Bot/);
  assert.equal(button(tree(), "暂不可用").disabled, true);
  choice.complete = false;
  assert.equal(button(tree(), "选择目标 #1").disabled, true);
  button(tree(), "加载更多目标").onPress();
  assert.deepEqual(calls, [[choice]]);
  choice.complete = true;
  choice.busy = true;
  assert.equal(button(tree(), "选择目标 #1").disabled, true);
  choice.busy = false;
  button(tree(), "选择目标 #1").onPress();
  assert.deepEqual(calls.at(-1), [choice, "existing"]);
  choice.selectedOptionId = "existing";
  button(tree(), "查看本条委托的目标").onPress();
  assert.equal(button(tree(), "改选目标 #2").disabled, true);
  choice.canReselect = true;
  assert.equal(button(tree(false), "改选目标 #2").disabled, true);
  button(tree(), "改选本条委托的目标").onPress();
  assert.equal(button(tree(), "已选择").disabled, true);
  assert.equal(button(tree(), "改选目标 #2").disabled, false);
  assert.equal(button(tree(), "重新核对目标"), undefined);
  button(tree(), "加载更多目标").onPress();
  assert.deepEqual(calls.at(-1), [choice]);
  button(tree(), "改选目标 #2").onPress();
  assert.deepEqual(calls.at(-1), [choice, "create"]);
  choice.expiresAt = 1;
  assert.equal(tree(), null);
});

test("T04/T05/T14 组件经真实 store 双击只选一次，原卡到达才可改选，改选后只拒绝旧卡", async t => {
  const h = await createTaskHarness(t, { caps: [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_ROUTE_OPTIONS],
    markers: { dshDispatch: true, routeOptions: true } });
  const { store } = h;
  await store.openBot(h.nodeId, h.botId);
  const active = () => store.getSnapshot().active;
  const turnId = "test_turn", intentId = "target_options", expiresAt = Date.now() + 60000;
  const push = frame => [...h.activeSockets][0].send(encodeBotFrame({ turnId, threadId: "thr_main", ...frame }));
  const options = ["v1", "v2"].map(optionId => ({ optionId, mode: "new", hostLabel: "Mac", workspaceLabel: `Cetus ${optionId}`, available: true }));
  let revision = 1;
  h.setHandler((frame, reply) => {
    switch (frame.method) {
      case "bot/turn/send":
        reply({ turnId, status: "started" });
        push({ t: "bot/turn/started", seq: 1, model: "deepseek-chat", startedAt: Date.now(), requestId: frame.args.requestId });
        break;
      case "bot/dsh/connection": reply({ botEnabled: true, hosts: [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, online: true }] }); break;
      case "bot/route/current": reply({ intentId, revision, expiresAt }); break;
      case "bot/route/list": reply({ revision, expiresAt, options, complete: true }); break;
      case "bot/route/select": reply({ intentId, revision: ++revision, selectionRef: `selection_${revision}`, expiresAt }); break;
      case "bot/confirm/respond": reply({}); break;
      default: return false;
    }
    return true;
  });
  await store.dshConnection(active().context, { action: "list" });
  assert.equal((await store.sendMessage("修改首页")).ok, true);
  await waitFor(() => active().streaming?.turnId === turnId);
  push({ t: "bot/tool/progress", toolName: "bot_resolve_execution_target", phase: "progress", toolCallId: intentId, seq: 2, at: Date.now() });
  await waitFor(() => active().routeChoice);
  const panel = render("BotRouteChoicePanel", undefined, { native: { Keyboard: { dismiss: noop } } });
  const tree = () => panel({ store, choice: active().routeChoice, approvalVisible: active().pendingConfirmations.length > 0 });
  button(tree(), "选择本条委托的目标").onPress();
  const select = button(tree(), "选择目标 #1").onPress;
  select(); select();
  await waitFor(() => active().routeChoice?.selectedOptionId === "v1");
  button(tree(), "查看本条委托的目标").onPress();
  assert.equal(button(tree(), "改选目标 #2").disabled, true);
  push({ t: "bot/confirm/request", seq: 3, confirmation: { confirmId: "c1", toolName: "bot_dsh_dispatch", toolCallId: "call1", turnId,
    title: "确认", summary: "Mac", argsDigest: "a".repeat(64), argsPreview: { action: "create_and_send", hostId: HOST_1, hostName: "Mac",
      workspaceName: "Cetus v1", instruction: "修改首页" }, createdAt: Date.now(), expiresAt } });
  await waitFor(() => active().pendingConfirmations.length === 1);
  const change = button(tree(), "改选目标 #2");
  assert.equal(change.disabled, false);
  change.onPress();
  await waitFor(() => active().routeChoice?.selectedOptionId === "v2");
  assert.deepEqual(h.rpcCalls.filter(c => c.method === "bot/route/select").map(c => c.args.optionId), ["v1", "v2"]);
  assert.equal(h.rpcCalls.filter(c => /send|respond/.test(c.method)).length, 1);
  const card = render("BotConfirmationCard")({ ...active().pendingConfirmations[0], answerable: true,
    onRespond: decision => store.respondConfirmation("c1", decision) });
  assert.equal(await button(card, "拒绝旧请求").onPress(), true);
  assert.deepEqual(h.rpcCalls.filter(c => c.method === "bot/confirm/respond").map(c => c.args.decision), [{ approved: false }]);
});
