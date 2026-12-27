import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { mount } from "./p5-loop-ui.mjs";
import { createTaskHarness } from "./support/bot-task-harness.mjs";
import { createSpeechInput } from "../src/speech/runtime.ts";
import * as botConnection from "../src/transport/bot-connection.ts";
import { codexColors } from "../src/ui/codex/palette.ts";

const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
const get = (n, type) => nodes(n).find(row => row.type === type)?.props;
const noOp = () => {};
const colors = codexColors("light");
function load(path, configure = noOp) {
  const slots = [];
  let cursor;
  function useState(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
    return [slots[index], next => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
  }
  const ui = mount({ renderer: {
    configure(modules) {
      modules["tokens.ts"].useCodexColors = () => colors;
      modules["react-native"].AppState.addEventListener = () => ({ remove: noOp });
      modules["react-native"].TextInput = "TextInput";
      configure(modules);
    },
    react: () => ({ useState, useRef: current => useState({ current })[0], useMemo: fn => fn(), useCallback: fn => useState(() => fn)[0],
      useSyncExternalStore: (_, read) => read(), useLayoutEffect: (fn, deps) => {
        const [before, save] = useState(null);
        if (!before || deps.some((d, i) => d !== before[i])) { save(deps); fn(); }
      }, useEffect: noOp }),
    load: component => component(path),
  } });
  return { ...ui, render: (component, props) => { cursor = 0; return component(props); } };
}

test("置顶星标不占用在线点或未读角标，静音与离线状态分别表达", () => {
  const { BotAvatar, BotPinBadge, BotUnreadBadge } = load("ui/codex/BotAvatar");
  const { homeBotStatus } = load("ui/codex/BotHomeSection");
  const target = { nodeId: "n", botId: "b", status: "offline", hasCache: true };
  const active = { ...target, connectionState: "connected" };
  assert.equal(homeBotStatus(target, active).presence, "online");
  assert.match(homeBotStatus(target, { ...active, botId: "other" }).label, /离线缓存.*只读/);
  assert.equal(homeBotStatus({ ...target, personalState: "preparing" }, active).presence, "preparing");
  assert.equal(homeBotStatus({ ...target, personalState: "disabled", status: "online" }, active).presence, "muted");
  const avatar = BotAvatar({ name: "鲸", size: 74, unreadCount: 110, muted: true, presence: "online" });
  const dot = nodes(avatar).find(n => n.props.style?.backgroundColor === colors.online);
  assert.equal(dot.props.style.bottom, -1);
  const badge = BotUnreadBadge(get(avatar, BotUnreadBadge));
  assert.equal(badge.props.style.backgroundColor, colors.bgPill);
  assert.ok(badge.props.style.top < 0);
  assert.equal(get(badge, "Text").children, "99+");
  assert.equal(BotUnreadBadge({ count: 0 }), null);
  const events = [];
  const star = BotPinBadge({ name: "鲸", onUnpin: () => events.push("unpin") });
  star.props.onPress({ stopPropagation: () => events.push("stop") });
  assert.deepEqual(events, ["stop", "unpin"]);
});

test("附件上传中、失败、已上传独立显示，重试只处理失败文件", () => {
  const { AttachmentDock } = load("ui/codex/AttachmentDock");
  const drafts = ["a", "b", "c"].map(localId => ({ localId, name: `${localId}.pdf`, kind: "file" }));
  const uploads = { a: { status: "uploading", progress: 0.41 }, b: { status: "failed" }, c: { status: "uploaded" } };
  const retries = [];
  const view = AttachmentDock({ drafts, uploads, onRetry: file => retries.push(file.localId) });
  assert.equal(nodes(view).find(n => n.props.accessibilityRole === "progressbar").props.accessibilityValue.now, 41);
  assert.ok(nodes(view).some(n => n.props.accessibilityLabel === "c.pdf，已上传"));
  const retry = nodes(view).filter(n => n.props.label?.startsWith("重试上传"));
  assert.equal(retry.length, 1);
  retry[0].props.onPress();
  assert.deepEqual(retries, ["b"]);
});

test("听写完成只进入识别，识别和启动时可取消，不显示完成或发送", () => {
  const { DictationBar } = load("ui/codex/DictationBar");
  const events = [];
  const session = { stop: () => events.push("stop"), cancel: () => events.push("cancel") };
  const bar = phase => DictationBar({ phase, session });
  assert.equal(bar("idle"), null);
  const listening = bar("listening");
  assert.ok(get(listening, "MicIcon"));
  nodes(listening).find(n => n.props.label === "完成").props.onPress();
  assert.ok(get(bar("transcribing"), "WaveIcon"));
  for (const phase of ["starting", "transcribing"]) {
    const buttons = nodes(bar(phase)).filter(n => n.type === "Button");
    assert.deepEqual(buttons.map(n => n.props.label), ["取消听写"]);
    buttons[0].props.onPress();
  }
  assert.deepEqual(events, ["stop", "cancel", "cancel"]);
});

function groupFixture() {
  let requestId, onEvent, sync, rejectCopy;
  const speech = createSpeechInput({
    capabilities: async () => ({ available: true }), requestPermission: async () => "granted",
    start: async id => { requestId = id; }, stop: async () => {}, cancel: async () => {},
    subscribe: listener => { onEvent = listener; return noOp; },
  });
  const target = { nodeId: "n", groupId: "g", shared: false };
  const member = id => ({ botId: id, displayName: "同名", status: "active", ready: true });
  const message = { messageId: "m", senderKind: "bot", senderId: "bot_1111", senderName: "同名", text: "回复" };
  const active = { ...target, contentGeneration: 1, state: "online", messages: [message], accountId: "account",
    summary: { group: { title: "群聊" }, members: [member("bot_1111"), member("bot_2222")] } };
  const snapshot = { scope: 1, active };
  const groupController = { getSnapshot: () => snapshot, subscribe: fn => { sync = fn; return noOp; }, canShowDshActivity: () => false };
  const notices = [];
  const store = { showToast: msg => notices.push(msg), deps: { pluginClipboard: { copy: () => new Promise((_, reject) => { rejectCopy = reject; }) } } };
  const ui = load("screens/BotGroupChatScreen", modules => {
    modules["AppStoreProvider.tsx"] = { useAppStore: selector => selector(store) };
    modules["UserAvatar.tsx"] = { useAccountAvatar: noOp };
    modules["../speech/native.ts"] = { createNativeSpeechInput: () => speech };
    modules["useGroupAttachments.ts"] = { useGroupAttachments: () => ({ refs: [], items: [] }) };
  });
  const draw = () => {
    const root = ui.render(ui.BotGroupChatScreen, { groupController, target });
    return ui.render(root.type, root.props);
  };
  draw();
  const start = async () => {
    await tick();
    nodes(draw()).find(n => n.props.label === "群聊语音听写").props.onPress();
    await tick();
    onEvent({ kind: "listening", requestId });
    assert.equal(get(draw(), "DictationBar").phase, "listening");
  };
  return { active, snapshot, draw, start, sync: () => sync(), result: () => onEvent({ kind: "result", requestId, text: "识别结果" }),
    notices, rejectCopy: () => rejectCopy(new Error("denied")) };
}

test("群聊听写只填回同一账号、群、任务与未编辑的草稿，不能跨端重放", async () => {
  for (const change of [null, { groupId: "other" }, { state: "offline" }, { accountId: "another" }, { contentGeneration: 2 }, { chain: { chainId: "new" } }]) {
    const f = groupFixture();
    await f.start();
    if (change) {
      const original = f.snapshot.active;
      f.snapshot.active = { ...original, ...change };
      f.sync();
      f.snapshot.active = original;
    }
    f.result();
    assert.equal(get(f.draw(), "TextInput").value, change ? "" : "识别结果");
  }
  const f = groupFixture();
  await f.start();
  get(f.draw(), "TextInput").onChangeText("手动修改");
  f.result();
  assert.equal(get(f.draw(), "TextInput").value, "手动修改");
});

test("群聊只标记实际提交中的确认卡，区分同名头像，复制失败返回 false", async () => {
  const f = groupFixture();
  f.active.confirming = "b";
  f.active.chain = { chainId: "task", queuedBotIds: [], activeTurn: { turnId: "t", text: "", speakerBotId: "bot_1111", botName: "同名",
    confirmations: ["a", "b"].map(confirmId => ({ confirmId, toolName: "calendar" })) } };
  const screen = f.draw();
  assert.equal(get(screen, "TopBarTitle").subtitle, "待你确认 2 项");
  const list = get(screen, "FlatList");
  const cards = nodes(list.ListFooterComponent).filter(n => n.type === "BotConfirmationCard");
  assert.deepEqual(cards.map(n => [n.props.busy, n.props.blocked]), [[false, true], [true, false]]);
  const message = list.renderItem({ item: list.data[0], index: 0 }).props.children.props;
  assert.match(message.botLabel, /尾号 1111/);
  const copy = message.onCopyText("复制内容");
  assert.deepEqual(f.notices, []);
  f.rejectCopy();
  assert.equal(await copy, false);
  assert.deepEqual(f.notices, ["复制失败"]);
});

test("手动派发在点击时读取本话题正文，保留引用、换行和附件，切题后拒绝旧回调", async t => {
  const h = await createTaskHarness(t);
  await h.store.openBot(h.nodeId, h.botId);
  const calls = [];
  const requests = [];
  const draft = { text: "初始文字", quotes: [{ text: "引用" }], attachments: [{ localId: "a" }] };
  let live = true;
  const ui = load("screens/BotChatScreen", modules => {
    modules["AppStoreProvider.tsx"] = { useAppStore: fn => fn({ showToast: message => requests.push(message), deps: { botStore: h.store } }) };
    modules["bot-connection.ts"] = { ...botConnection, supportsBotDispatchConfig: () => true };
    modules["private-chat-variant.ts"] = { PRIVATE_CHAT_V2: true, DISPATCH_CONFIG: true };
    modules["PrivateComposer.tsx"].usePrivateDrafts = () => ({ subscribe: noOp, hasContent: () => true, current: () => draft, live: () => live });
  });
  t.mock.method(h.store.privateDispatch, "openFromOrigin", (...args) => { calls.push(args); });
  const draw = () => ui.render(ui.BotChatScreen, { nodeId: h.nodeId, botId: h.botId });
  get(draw(), "PrivateChatHeader").onMore();
  const first = nodes(draw()).find(n => n.props.title === "派发到电脑（选模型与强度）");
  draft.text = "  保留\n正文 ";
  first.props.onPress();
  assert.deepEqual(calls, [[{ kind: "direct", text: draft.text }, { draftSnapshot: draft.text }]]);
  assert.equal(draft.quotes.length, 1);
  assert.equal(draft.attachments.length, 1);
  live = false;
  first.props.onPress();
  assert.equal(calls.length, 1);
  assert.match(requests.at(-1), /话题或连接已变化/);
});
