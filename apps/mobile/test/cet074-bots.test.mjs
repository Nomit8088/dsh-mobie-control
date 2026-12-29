import assert from "node:assert/strict";
import test from "node:test";
import { createBotHomePrefsStore, DEFAULT_BOT_HOME_PREFS } from "../src/store/bot-home-prefs.ts";
import { botTargetKey, groupTargetKey } from "../src/store/notification-prefs.ts";
import { mount } from "./p5-loop-ui.mjs";
import { createTaskHarness } from "./support/bot-task-harness.mjs";

const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
const find = (rows, type) => rows.find(node => node.type === type)?.props;
const label = (rows, prefix) => rows.find(node => node.props.accessibilityLabel?.startsWith(prefix))?.props;
const longPress = { nativeEvent: { actionName: "longpress" } };

// Reuse the private-chat transpiler and native stubs. Each mounted component owns its hook slots.
function render(path, name, options = {}) {
  let cursor;
  const slots = [];
  const useState = initial => {
    const i = cursor++;
    if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
    return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
  };
  const Component = mount({ variant: options.variant, renderer: {
    configure(modules) {
      Object.assign(modules["react-native"], { Animated: { View: "Animated.View" }, ScrollView: "ScrollView", Modal: "Modal" });
      modules["HomeFeedback.tsx"] = { useHomeFold: () => () => {} };
      modules["usePopover.ts"] = { usePopover: target => ({ target }) };
      modules["ThemeProvider.tsx"] = { useTheme: () => ({ settings: {}, reduceMotion: options.reduceMotion }) };
      modules["AppStoreProvider.tsx"] = { useAppStore: select => select({ back: options.back, deps: { botStore: options.store, pluginClipboard: options.clipboard } }) };
      if (options.width) modules["react-native"].useWindowDimensions = () => ({ width: options.width, height: 692, fontScale: options.fontScale ?? 1 });
      if (options.reading) {
        modules["BotReading.tsx"] = { useBotReading: () => options.reading, BotLatestButton: "BotLatestButton" };
      }
    },
    react: () => ({ useState, useRef: current => useState({ current })[0], useCallback: fn => fn, useMemo: fn => fn(),
      useSyncExternalStore: (_, read) => read(), useLayoutEffect(fn) { fn(); }, useEffect(fn) { if (name !== "BotChatScreen") fn(); } }),
    load(component, modules) {
      if (name === "WorkbenchBotsSection") modules["BotHomeSection.tsx"] = component("ui/codex/BotHomeSection");
      return component(`${path}/${options.file ?? name}`)[name];
    },
  } });
  return props => { cursor = 0; return nodes(Component(props)); };
}

const own = (state = "ready") => ({ nodeId: "bn_a", botId: "a", displayName: "阿团", avatar: "whale:blue", state });
const granted = botId => ({ nodeId: "bn_b", nodeDisplayName: "授权节点", presence: "online", bot: { botId, displayName: botId, capabilityPacks: [] } });
const snapshot = (state = "ready") => ({ directoryStatus: "ready", bots: [granted("Beta"), granted("Gamma")], cachedBots: [],
  personal: { scope: 7, directory: { bots: [own(state)], creation: { limit: 2, used: 1, available: true } } } });
const groups = { groups: [{ group: { nodeId: "bn_a", groupId: "g", title: "项目群" }, members: [] }],
  sharedGroups: [{ nodeId: "bn_a", groupId: "g", title: "协作", bots: [], members: [] }] };
const pins = ["bn_a:a", "shared:bn_a:g", "bn_b:Beta", "group:bn_a:g", "bn_b:Gamma"];
const botUnread = botTargetKey("bn_a", "a");
const sharedUnread = groupTargetKey("bn_a", "g", true);
const entries = { [botUnread]: { count: 120 }, [sharedUnread]: { count: 3 } };
const muted = { [botUnread]: { muted: true } };
const home = render("ui/codex", "BotHomeSection");
const groupTile = render("ui/codex", "BotGroupPinnedTile", { file: "BotGroupHomeSection" });
const workbench = () => render("ui/codex", "WorkbenchBotsSection");
const menu = render("ui/codex", "BotContextMenu");
const actions = rows => menu(find(rows, "BotContextMenu")).filter(n => n.props.label).map(n => n.props.label);

function fixture() {
  const map = new Map();
  const storage = { get: async key => map.get(key) ?? null, set: async (key, value) => map.set(key, value) };
  const prefsStore = createBotHomePrefsStore(storage, { platformOrigin: "https://p.example", accountId: "account" });
  const opened = [], toasts = [];
  const props = { visible: true, snapshot: snapshot(), groups, prefsStore, hasWorkbench: true, unread: entries, mutedTargets: muted,
    botStore: { getSnapshot: () => props.snapshot, findPersonalBot: () => props.snapshot.personal.directory.bots[0] },
    onOpenBot: (...args) => opened.push(args), onOpenGroup: target => opened.push(target), onToast: (...args) => toasts.push(args) };
  const draw = component => component({ ...props, prefs: prefsStore.getSnapshot() });
  return { draw, props, opened, toasts, storage, prefsStore };
}

test("CET-074 横竖屏 0/1/2/3/5 个混合置顶按时间居中换行，搜索与普通群聊不重复", () => {
  const { props, opened } = fixture();
  const tile = render("ui/codex", "BotGroupHomeSection");
  for (const compact of [true, false]) for (const count of [0, 1, 2, 3, 5]) {
    const pinnedKeys = pins.slice(0, count);
    const rows = home({ ...props, compact, prefs: { ...DEFAULT_BOT_HOME_PREFS, pinnedKeys } });
    const stage = rows.find(row => row.key === "pinned");
    assert.equal(!!stage, count > 0);
    assert.equal(find(rows, "BotGroupHomeSection")?.rows.length ?? 0, 2 - pinnedKeys.filter(k => k.includes(":g")).length);
    if (!stage) continue;
    assert.deepEqual(stage.props.children.map(item => item.key), pinnedKeys);
    assert.equal(stage.props.style.maxWidth, 364);
    assert.equal(stage.props.style.flexWrap, "wrap");
    assert.equal(stage.props.style.justifyContent, "center");
    for (const item of stage.props.children) {
      if (item.type === "BotGroupPinnedTile") continue;
      assert.equal(item.props.style({ pressed: false })[0].width, "50%");
      assert.equal(find(nodes(item), "BotAvatar").size, 74);
      assert.ok(find(nodes(item), "BotAvatar").presence);
      assert.equal(typeof find(nodes(item), "BotPinBadge").onUnpin, "function");
    }
    assert.match(stage.props.children[0].props.accessibilityLabel, /120 条未读（已静音）/);
    assert.equal(find(rows, "BotAvatar").unreadCount, 120);
    assert.equal(find(rows, "BotAvatar").muted, true);
    const shared = find(rows, "BotGroupPinnedTile");
    if (shared) {
      assert.equal(shared.unread[sharedUnread].count, 3);
      assert.equal(shared.entry.kind, "shared");
      label(groupTile(shared), "置顶协作群 协作，3 条未读").onPress();
      assert.deepEqual(opened.at(-1), { nodeId: "bn_a", groupId: "g", shared: true });
    }
  }
  const matches = home({ ...props, searchQuery: "协作", prefs: { ...DEFAULT_BOT_HOME_PREFS, pinnedKeys: pins } });
  assert.equal(matches.some(row => row.key === "pinned"), false);
  assert.ok(label(tile(find(matches, "BotGroupHomeSection")), "协作，协作群"));
});

test("CET-074 普通和置顶 Bot 长按按身份管理，撤权和隐藏后收起菜单", async () => {
  const { draw, props, prefsStore, opened } = fixture();
  const bot = render("ui/codex", "BotHomeSection");
  for (const pinned of [false, true]) {
    await prefsStore.togglePinned(pins[0], pinned);
    const row = label(draw(bot), pinned ? "置顶 Bot 阿团" : "阿团，");
    row.onPress();
    assert.deepEqual(opened.at(-1), ["bn_a", "a"]);
    row.onAccessibilityAction(longPress);
    assert.deepEqual(actions(draw(bot)), [pinned ? "取消置顶" : "置顶", "移动到", "添加到工作台", "Bot 设置", "名称与头像", "删除 Bot"]);
    find(draw(bot), "BotContextMenu").onOpenSettings();
    assert.deepEqual(opened.at(-1), ["bn_a", "a", true]);
    row.onLongPress();
    find(draw(bot), "BotContextMenu").onEditIdentity();
    assert.equal(find(draw(bot), "PersonalBotSettings").initialPage, "identity");
    props.visible = false;
    assert.equal(find(draw(bot), "PersonalBotSettings"), undefined);
    props.visible = true;
    assert.equal(find(draw(bot), "PersonalBotSettings"), undefined);
  }
  props.hasWorkbench = false;
  label(draw(bot), "Beta，").onLongPress();
  assert.deepEqual(actions(draw(bot)), ["置顶", "移动到", "Bot 设置"]);
  find(draw(bot), "BotContextMenu").onOpenSettings();
  assert.deepEqual(opened.at(-1), ["bn_b", "Beta", true]);
  for (const state of ["disabled", "failed", "deleting", "preparing"]) {
    props.snapshot = snapshot(state);
    label(draw(bot), "置顶 Bot 阿团").onLongPress();
    const expected = ["disabled", "failed"].includes(state) ? ["Bot 设置", "删除 Bot"] : [];
    assert.deepEqual(actions(draw(bot)), ["取消置顶", "移动到", ...expected]);
  }
  props.snapshot = snapshot("deleted");
  assert.equal(find(draw(bot), "BotContextMenu").target, null);
  label(draw(bot), "Beta，").onLongPress();
  props.snapshot.active = { nodeId: "bn_b", botId: "Beta", connectionState: "revoked" };
  assert.equal(find(draw(bot), "BotContextMenu").target, null);
});

test("CET-074 分组、目录失败重试与已创建 Bot 的未完成设置保持可达", async () => {
  const { draw, props, prefsStore } = fixture();
  const bot = render("ui/codex", "BotHomeSection");
  let retries = 0, resumes = 0;
  props.onRefresh = () => retries++;
  props.onCreateBot = () => resumes++;
  props.groups = { ...groups, directoryError: "群聊目录暂不可用" };
  props.snapshot.personal.createIntent = { displayName: "阿团", target: { nodeId: "bn_a", botId: "a", retryAccessory: true } };
  const button = text => draw(bot).find(n => n.props.label === text).props;
  button("重新加载群聊").onPress();
  assert.equal(retries, 1);
  assert.ok(draw(bot).some(n => n.props.children === "Bot 已创建，继续保存设置"));
  button("继续保存").onPress();
  assert.equal(resumes, 1);
  props.snapshot.directoryError = { error: "network", recoverable: true };
  button("重新加载").onPress();
  assert.equal(retries, 2);
  const { id } = await prefsStore.createFolder("空分组");
  const empty = draw(bot).find(n => n.props.title === "空分组");
  empty.props.onLongPress();
  assert.equal(find(draw(bot), "BotFolderMenu").target.id, id);
  props.visible = false;
  assert.equal(find(draw(bot), "BotFolderMenu"), undefined);
  props.visible = true;
  assert.equal(find(draw(bot), "BotFolderMenu").target, null);
  const list = find(draw(bot), "BotGroupHomeSection");
  list.onMenu(list.rows[0]);
  const groupMenu = find(draw(bot), "BotGroupContextMenu");
  assert.equal(groupMenu.onToggleWorkbench, undefined);
  groupMenu.onTogglePin();
  await prefsStore.load();
  assert.deepEqual(prefsStore.getSnapshot().pinnedKeys, ["group:bn_a:g"]);
});

test("CET-074 工作台仅列已添加的 Bot，可折叠、私聊、移除，重复回调不重新加入", async () => {
  const { draw, props, prefsStore, opened, storage, toasts } = fixture();
  const bot = render("ui/codex", "BotHomeSection"), desk = workbench();
  await prefsStore.togglePinned(pins[0], true);
  assert.deepEqual(draw(desk), []);
  label(draw(bot), "置顶 Bot 阿团").onLongPress();
  find(draw(bot), "BotContextMenu").onToggleWorkbench();
  await prefsStore.load();
  assert.equal(label(draw(desk), "创建个人 Bot"), undefined);
  label(draw(desk), "常用 Bot").onPress();
  await prefsStore.load();
  assert.equal(label(draw(desk), "阿团"), undefined);
  assert.equal(find(draw(desk), "BotAvatar").name, "阿团");
  label(draw(desk), "常用 Bot").onPress();
  await prefsStore.load();
  label(draw(desk), "阿团").onPress();
  assert.deepEqual(opened.at(-1), ["bn_a", "a"]);
  label(draw(desk), "阿团").onAccessibilityAction(longPress);
  assert.deepEqual(actions(draw(desk)), ["取消置顶", "移动到", "从工作台移除", "Bot 设置"]);
  const remove = find(draw(desk), "BotContextMenu").onToggleWorkbench;
  remove(); remove();
  await prefsStore.load();
  assert.deepEqual(draw(desk), []);
  assert.deepEqual(prefsStore.getSnapshot().pinnedKeys, [pins[0]]);
  storage.set = async () => { throw new Error("disk full"); };
  label(draw(bot), "Beta，").onLongPress();
  find(draw(bot), "BotContextMenu").onToggleWorkbench();
  await prefsStore.load();
  assert.deepEqual(toasts.at(-1), ["常用 Bot 设置未保存，请重试", "error"]);
  assert.deepEqual(draw(desk), []);
  props.visible = false;
  assert.equal(find(draw(bot), "BotContextMenu"), undefined);
});

test("CET-031 整理沿用群聊和私聊的逐项菜单，收起时最多显示四个常用头像", async () => {
  const { draw, props, prefsStore, opened } = fixture();
  props.snapshot.bots = Array.from({ length: 5 }, (_, i) => granted(`Bot${i}`));
  props.organizing = true;
  const bot = render("ui/codex", "BotHomeSection");
  label(draw(bot), "Bot1，").onPress();
  assert.ok(actions(draw(bot)).includes("置顶"));
  const groups = find(draw(bot), "BotGroupHomeSection");
  groups.onOpen(groups.rows[0].target);
  assert.ok(find(draw(bot), "BotGroupContextMenu").target);
  assert.deepEqual(opened, []);
  for (let i = 0; i < 5; i++) await prefsStore.toggleWorkbench(`bn_b:Bot${i}`, true);
  await prefsStore.setWorkbenchBotsCollapsed(true);
  assert.equal(draw(workbench()).filter(n => n.type === "BotAvatar").length, 4);
});

test("CET-031 常用 Bot 单排横滑、头像下方单行名称，撤权后菜单与折叠预览同步移除", async () => {
  const { draw, props, prefsStore, opened } = fixture();
  let all = 0;
  props.onShowAll = () => all++;
  const names = ["阿团", "Gamma", "Beta", "一个很长很长的名字", "Delta"];
  props.snapshot.bots.push(granted(names[3]), granted(names[4]));
  await prefsStore.togglePinned(pins[0], true);
  for (const key of [pins[0], ...names.slice(1).map(name => `bn_b:${name}`)]) await prefsStore.toggleWorkbench(key, true);
  const desk = render("ui/codex", "WorkbenchBotsSection", { width: 403 });
  const rows = draw(desk), strip = find(rows, "ScrollView");
  assert.equal(strip.horizontal, true);
  assert.equal(strip.showsHorizontalScrollIndicator, false);
  assert.deepEqual(strip.children.map(tile => tile.props.children[0].props.name), names);
  for (const tile of strip.children) {
    const [face, caption] = tile.props.children;
    const style = tile.props.style({ pressed: false })[0];
    assert.equal(style.alignItems, "center");
    assert.notEqual(style.flexDirection, "row");
    assert.ok(style.minWidth >= 44 && style.minHeight >= 44);
    assert.equal(face.props.size, 42);
    assert.equal(find(nodes(caption), "Text").children, face.props.name);
    assert.equal(find(nodes(caption), "Text").numberOfLines, 1);
  }
  assert.equal(find(rows, "BotAvatar").unreadCount, 120);
  assert.equal(find(rows, "BotAvatar").muted, true);
  assert.equal(find(rows, "BotPinBadge").name, names[0]);
  label(rows, names[3]).onPress();
  assert.deepEqual(opened, [["bn_b", names[3]]]);
  label(rows, "Gamma").onLongPress();
  assert.ok(actions(draw(desk)).includes("从工作台移除"));
  props.snapshot.active = { nodeId: "bn_b", botId: "Gamma", connectionState: "revoked" };
  assert.equal(find(draw(desk), "BotContextMenu").target, null);
  label(draw(desk), "常用 Bot").onPress();
  await prefsStore.load();
  for (const [width, fontScale, count, size] of [[403, 1, 4, 24], [330, 1, 4, 20], [320, 1.4, 3, 20]]) {
    const folded = draw(render("ui/codex", "WorkbenchBotsSection", { width, fontScale }));
    const faces = folded.filter(node => node.type === "BotAvatar");
    assert.equal(find(folded, "ScrollView"), undefined);
    assert.equal(label(folded, "常用 Bot，4 个，展开").accessibilityState.expanded, false);
    assert.deepEqual(faces.map(node => node.props.name), names.filter(name => name !== "Gamma").slice(0, count));
    assert.ok(faces.every(node => node.props.size === size));
    label(folded, "查看全部 Bot").onPress();
  }
  assert.equal(all, 3);
});

test("CET-031 底栏左侧独立显示应用，搜索与整理同行并保留查询，避开底部安全区", () => {
  for (const [width, bottomInset] of [[320, 0], [403, 24]]) {
    const toolbar = render("ui/codex", "BotHomeToolbar", { width });
    const inputRef = { current: null };
    let query = "", connections = 0, organizing = false;
    const draw = () => toolbar({ inputRef, query, organizing, bottomInset, onQueryChange: value => { query = value; },
      onOrganize: () => { organizing = !organizing; }, onOpenConnections: () => connections++ });
    const start = draw(), field = find(start, "SearchField");
    assert.equal(start[0].props.style.flexDirection, "row");
    assert.equal(start[0].props.style.paddingHorizontal, width <= 360 ? 16 : 20);
    assert.equal(start[0].props.style.paddingBottom, Math.max(8, bottomInset));
    const [apps, search, organize] = start[0].props.children;
    assert.equal(apps.props.accessibilityLabel, "连接应用");
    assert.equal(find(nodes(apps), "Text").children, "应用");
    assert.equal(find(nodes(search), "SearchField"), field);
    assert.equal(organize.props.accessibilityLabel, "整理");
    assert.equal(field.inputRef, inputRef);
    assert.equal(field.label, "搜索 Bot 和群聊");
    field.onChangeText("项目");
    const connect = label(draw(), "连接应用"), edit = label(draw(), "整理");
    for (const button of [connect, edit]) {
      const style = button.style({ pressed: false });
      assert.ok((style.width ?? style.minWidth) >= 44 && style.minHeight >= 44);
    }
    connect.onPress();
    assert.equal(connections, 1);
    assert.equal(organizing, false);
    edit.onPress();
    assert.equal(find(draw(), "SearchField").value, "项目");
    const finish = label(draw(), "完成整理");
    assert.equal(finish.accessibilityState.selected, true);
    finish.onPress();
    assert.equal(organizing, false);
  }
});

test("CET-074 私聊头像减少动效时仍支持长按和读屏，非私聊保持原用途", () => {
  let opened = 0;
  for (const reduceMotion of [false, true]) {
    const avatar = render("ui/brand", "ChatAvatar", { reduceMotion });
    const base = { signals: { idle: false }, children() {} };
    const old = find(avatar(base), "Pressable");
    assert.equal(old.disabled, reduceMotion);
    assert.equal(old.onLongPress, undefined);
    const current = find(avatar({ ...base, onOpenSettings: () => opened++ }), "Pressable");
    assert.equal(current.disabled, false);
    assert.equal(current.accessibilityActions[0].label, "打开 Bot 设置");
    current.onPress?.();
    current.onLongPress();
    current.onAccessibilityAction(longPress);
  }
  assert.equal(opened, 4);
});

test("CET-074 窄屏私聊回底热区避开复制、引用、更多和右侧时间，点击恢复跟随", async t => {
  const h = await createTaskHarness(t);
  await h.store.openBot(h.nodeId, h.botId);
  for (const width of [320, 360, 390, 412]) for (const available of [false, true]) {
    const reading = { showLatest: true, scrollToLatest: () => { reading.showLatest = false; } };
    const renderChat = render("screens", "BotChatScreen", { variant: true, store: h.store, width, reading, clipboard: { available } });
    const chat = () => renderChat({ nodeId: h.nodeId, botId: h.botId });
    const content = chat();
    const row = content.find(n => n.props.pointerEvents === "box-none" && nodes(n.props.children).some(child => child.type === "BotLatestButton"));
    const style = Object.assign({}, ...row.props.style);
    assert.equal(style.justifyContent, "center");
    const x = (style.left + style.paddingLeft + width - style.right) / 2;
    const start = width <= 370 ? 12 + 32 + 8 : 16 + 34 + 9;
    assert.ok(x - 24 >= start + (available ? 3 : 2) * 44, `menu ${width} ${available}`);
    assert.ok(x + 24 <= width - 64, `timestamp ${width} ${available}`);
    find(content, "BotLatestButton").onPress();
    assert.equal(find(chat(), "BotLatestButton"), undefined);
  }
});

test("CET-074 从列表直达授权设置后返回原列表，新旧私聊头像均回到原聊天，撤权后设置不可用", async t => {
  const h = await createTaskHarness(t);
  await h.store.openBot(h.nodeId, h.botId);
  const reconnect = t.mock.method(h.store, "reconnectActive", async () => {});
  for (const variant of [true, false]) {
    let backs = 0, shown = 0;
    const options = { variant, store: h.store, back: () => backs++ };
    const chat = render("screens", "BotChatScreen", options);
    const props = { nodeId: h.nodeId, botId: h.botId, onShowChat: () => shown++ };
    const header = () => find(chat(props), variant ? "PrivateChatHeader" : "ChatAvatar");
    const settings = () => find(chat(props), "ConnectorPage");
    const homePage = find(chat({ ...props, initialSettings: true }), "ConnectorPage");
    assert.equal(homePage.title, "Bot 设置");
    homePage.onBack();
    assert.equal(backs, 1);
    assert.equal(shown, 0, "关闭设置不把私聊标为已读");
    assert.equal(settings(), undefined);
    assert.equal(find(chat({ ...props, initialSettings: true }), "ConnectorPage").title, "Bot 设置");
    assert.equal(settings(), undefined, "同一 Bot 的提醒替换详情路由后不再遮挡聊天");
    homePage.onBack();
    assert.equal(backs, 1, "上一个设置页的迟到回调不会退出新打开的聊天");
    header().onOpenSettings();
    settings().onBack();
    assert.equal(backs, 1);
    header().onOpenSettings();
    const original = h.store.getSnapshot().active;
    h.store.updateActive(active => ({ ...active, connectionState: "revoked" }));
    assert.equal(settings(), undefined);
    assert.equal(header().onOpenSettings, undefined);
    assert.equal(shown, 0);
    h.store.updateActive(active => ({ ...active, connectionState: "offline" }));
    const offline = render("screens", "BotChatScreen", options);
    const page = find(offline({ ...props, initialSettings: true }), "ConnectorPage");
    nodes(page.children).find(n => n.props.label === "重连").props.onPress();
    assert.equal(shown, 1, "明确进入私聊重连后才切换通知范围");
    assert.equal(backs, 1);
    h.store.updateActive(() => original);
  }
  assert.equal(reconnect.mock.callCount(), 2);
});
