import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { compileFunction } from "node:vm";
import test from "node:test";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import * as computers from "../src/store/platform-computers.ts";
import * as notifications from "../src/store/notification-prefs.ts";
import { homeHosts, homeTaskSnapshot, hostTaskSource } from "../src/store/home-tasks.ts";
import { DEFAULT_BOT_HOME_PREFS, getBotHomePrefsStore } from "../src/store/bot-home-prefs.ts";
import { EMPTY_BOT_GROUPS } from "../src/store/bot-group-store.ts";
import { emptyBotStoreSnapshot } from "../src/store/bot-store.ts";
import * as createView from "../src/ui/codex/bot-create-view.ts";
import * as accountView from "../src/ui/codex/platform-account-view.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";

// Render the screen and drive its callbacks without opening a network, OS keyboard or account.
function compile(path) {
  const source = readFileSync(new URL(`../src/${path}.tsx`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const run = compileFunction(outputText, ["require", "exports"]);
  const stub = new Proxy({}, { get: (_, key) => key });
  return modules => {
    const exports = {};
    run(id => modules[id] ?? modules[id.split("/").at(-1)] ?? stub, exports);
    return exports;
  };
}
const loadHome = compile("screens/PlatformHomeScreen");
const noop = () => {};
const native = { View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", Image: "Image",
  RefreshControl: "RefreshControl", AppState: { currentState: "active" }, Keyboard: { dismiss: noop },
  StyleSheet: { create: s => s, absoluteFill: { position: "absolute" } } };
const shared = { "react/jsx-runtime": jsx, "react-native": native,
  "tokens.ts": { metrics, useCodexColors: () => codexColors("light"), useCodexFonts: () => metrics.font },
  "Primitives.tsx": { ActionButton: "ActionButton", Hint: "Hint", Card: "Card", Badge: "Badge", text: (_, style) => style } };
const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
const first = (root, type) => nodes(root).find(n => n.type === type)?.props;
const named = (root, label) => nodes(root).find(n => n.props.accessibilityLabel === label || n.props.label === label)?.props;

function fixture({ storage = true, personal = false, join = true, workbench = true, fail = false } = {}) {
  let cursor = 0;
  const slots = [];
  const hooks = {
    useEffect: noop, useCallback: fn => fn, useSyncExternalStore: (_, read) => read(),
    useRef: current => slots[cursor++] ??= { current },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
  };
  const login = { loginSessionId: "login", accountId: "user", platformOrigin: "https://example.com" };
  const store = storage ? getBotHomePrefsStore({ get: async () => null, set: async () => { if (fail) throw new Error("full"); } }, login) : null;
  const env = { login, store, routes: [], notifications: [], opened: [], workbench, landscape: false,
    taskSources: [],
    group: { ...EMPTY_BOT_GROUPS, scope: 4, canJoinShared: join },
    bots: { ...emptyBotStoreSnapshot, personal: personal ? { ...emptyBotStoreSnapshot.personal, scope: 5, status: "ready",
      directory: { bots: [], creation: { available: true } } } : emptyBotStoreSnapshot.personal },
    computers: { ...computers.emptyComputers(), rows: [{ hostId: "h", mode: "shared", status: "enabled", approval: "approved",
      pendingModeOperationId: null, displayName: "Original" }], preferences: new Map([["h", { displayNameOverride: "本机别名", iconKey: "laptop" }]]) },
    active: { hostId: "h", accountId: login.accountId },
  };
  const deps = {
    platformAccount: { getAuthorizedSession: () => env.login, getScope: () => null, getAccountDisplayName: () => "Name" },
    botStore: { getSnapshot: () => env.bots, findPersonalBot: () => personal, groups: { getSnapshot: () => env.group } },
    workbenchAvailability: { getSnapshot: () => env.workbench }, platformComputers: { getSnapshot: () => env.computers, getRegistration: () => ({ registrationId: "reg", epoch: 1 }) },
    platformOverlay: { getReadyRegistrationId: () => "reg" },
    platformBusiness: { getSnapshot: () => ({ active: env.active, caps: [] }), openHostSession: async input => { env.opened.push(input); return { ok: true }; } },
  };
  const { PlatformHomeScreen } = loadHome({ ...shared, react: hooks,
    "useHomeTasks.ts": { useHomeTasks: () => ({ snapshot: homeTaskSnapshot(env.taskSources, 1), busy: false,
      available: homeHosts(env.computers, "user"), overview: new Map(), requestRefresh: noop }) },
    "AppStoreProvider.tsx": { useAppStore: select => select({ deps, navigate: route => env.routes.push(route), showToast: msg => env.notifications.push(msg) }) },
    "platform-computers.ts": computers, "notification-prefs.ts": notifications, "bot-create-view.ts": createView,
    "platform-account-view.ts": accountView, "PlatformAccountControls.tsx": { useOverlayState: () => "ready" },
    "useBotHomePrefs.ts": { useBotHomePrefs: () => ({ store, prefs: store?.getSnapshot() ?? DEFAULT_BOT_HOME_PREFS }) },
    "BotHomeSection.tsx": { resolveDisplayBots: s => s.bots, BotHomeSection: "BotHomeSection" },
    "Motion.tsx": { useHaptics: () => noop }, "avatar-motion.ts": { requestAvatarMotion: type => ({ type }) },
    "session-avatar-status.ts": { sessionAvatarRing: () => "gray" }, "ThemeProvider.tsx": { useTheme: () => ({ resolvedScheme: "light" }) },
    "useLayoutFrame.ts": { useLayoutFrame: () => ({ landscape: env.landscape }) },
    "useScreenInsets.ts": { screenEdges: () => ({}), useScreenInsets: () => ({ bottom: 0 }) },
  });
  env.render = () => {
    cursor = 0;
    const entry = PlatformHomeScreen({ visible: true, maintainConnection: true, retryRecovery: 0, recoveryHostId: null });
    const root = entry.type(entry.props);
    const panes = first(root, "HomeSurface").children.filter(Boolean);
    const active = panes.find(p => p.props.active);
    const panel = first(active, "PlatformBusinessPanel");
    const header = panel && !env.landscape ? panel.renderHeader() : active;
    return { root, panes, panel, header, active, toggle: first(header, "WhaleModeSwitcher") };
  };
  return env;
}

test("B03 横竖屏的搜索栏固定在列表下方，顶栏可聚焦，清空搜索后恢复滚动位置", () => {
  for (const landscape of [false, true]) {
    const f = fixture({ workbench: false });
    f.landscape = landscape;
    const { active } = f.render();
    const viewport = first(active, "KeyboardViewport");
    assert.deepEqual(viewport.children.map(child => child.type), ["HomeTaskSummary", "ScrollView", "BotHomeToolbar"]);
    const list = first(active, "ScrollView"), toolbar = first(active, "BotHomeToolbar");
    assert.equal(list.style.flex, 1);
    assert.equal(list.contentContainerStyle?.paddingBottom, undefined);
    assert.equal(toolbar.bottomInset, 0);
    let focused = false;
    toolbar.inputRef.current = { focus() { focused = true; } };
    named(active, "搜索 Bot 和群聊").onPress();
    assert.ok(focused);
    const offsets = [];
    list.ref.current = { scrollTo: ({ y }) => offsets.push(y) };
    list.onScroll({ nativeEvent: { contentOffset: { y: 160 } } });
    toolbar.onQueryChange("项目");
    const results = f.render().active;
    assert.equal(first(results, "BotHomeSection").searchQuery, "项目");
    assert.deepEqual(offsets, [0]);
    first(results, "BotHomeToolbar").onOpenConnections();
    first(f.render().active, "AppConnectionsModal").onClose();
    const back = f.render().active;
    assert.equal(first(back, "AppConnectionsModal"), undefined);
    assert.equal(first(back, "BotHomeToolbar").query, "项目");
    first(back, "BotHomeToolbar").onQueryChange("");
    first(f.render().active, "ScrollView").onContentSizeChange();
    assert.deepEqual(offsets, [0, 160]);
  }
});

test("D04/B01: join-only account can switch without storage, preserves search and rechecks rights at the +", () => {
  const f = fixture({ storage: false });
  const start = f.render();
  assert.equal(start.toggle.canSwitch, true);
  assert.equal(named(start.header, "新建或加入群聊"), undefined);
  start.toggle.onToggle();
  const bots = f.render();
  assert.equal(bots.toggle.mode, "bots");
  assert.equal(first(bots.root, "PlatformBusinessPanel").visible, false);
  const add = named(bots.active, "新建或加入群聊");
  add.onPress();
  assert.deepEqual(f.routes, [{ name: "bot_create", groupScope: 4, personalScope: null }]);
  first(bots.active, "BotHomeToolbar").onQueryChange("工作群");
  bots.toggle.onToggle();
  const dsh = f.render();
  assert.equal(first(dsh.root, "BotHomeSection").visible, false);
  assert.equal(dsh.panel.visible, true);
  dsh.toggle.onToggle();
  assert.equal(first(f.render().active, "BotHomeToolbar").query, "工作群");
  f.group = EMPTY_BOT_GROUPS;
  add.onPress();
  assert.equal(f.routes.length, 1);
  assert.equal(f.render().toggle.canSwitch, false);
});

test("D04: a visited inactive pane stays mounted, out of touch and accessibility navigation", () => {
  const f = fixture({ workbench: false });
  const { active, toggle, panes } = f.render();
  assert.equal(toggle.canSwitch, false);
  assert.equal(panes.length, 1);
  const shown = active.type(active.props);
  // The same component is retained when the role of this pane changes.
  f.render();
  const hidden = active.type({ ...active.props, active: false });
  assert.equal(hidden.props.children, shown.props.children);
  assert.equal(hidden.props.accessibilityElementsHidden, true);
  assert.equal(hidden.props.importantForAccessibility, "no-hide-descendants");
  assert.equal(hidden.props.pointerEvents, "none");
  assert.equal(hidden.props.style.opacity, 0);
});

test("D04/B02: failed preference write leaves navigation usable and settings scoped to the target Bot", async () => {
  const f = fixture({ personal: true, fail: true });
  f.render().toggle.onToggle();
  await setImmediate();
  assert.match(f.notifications[0], /未能保存/);
  assert.equal(f.store.getSnapshot().homeMode, "workbench");
  const screen = f.render();
  assert.equal(screen.toggle.mode, "bots");
  const list = first(screen.active, "BotHomeSection");
  list.onOpenBot("n", "b", true);
  list.onOpenBot("n", "b");
  assert.deepEqual(f.routes[0], { name: "bot_chat", nodeId: "n", botId: "b", personalScope: 5, initialSettings: true });
  assert.ok(!("initialSettings" in f.routes[1]));
  screen.toggle.onToggle();
  assert.equal(f.render().panel.visible, true);
});

test("D01/D04/D05: online, offline and landscape retain the picker, the inbox uses original identity and rejects stale taps", () => {
  const f = fixture();
  const initial = f.render();
  const rail = nodes(initial.header).find(x => x.props.opensPicker);
  assert.equal(rail.props.title, "本机别名");
  rail.props.onPress();
  assert.equal(first(f.render().root, "CodexSheet").visible, true);
  assert.equal(named(initial.header, "全局待处理收件箱"), undefined);
  f.taskSources = [hostTaskSource(homeHosts(f.computers, "user")[0], { bindingId: "binding", policyRevision: 4, checkedAt: 1,
    pendingItems: [{ hostId: "h", sessionId: "s", kind: "approval", pendingId: "id", interactionKey: "exact", summary: "修改文件", createdAt: 1 }] }, 1)];
  first(initial.panel.renderTopSection(), "HomeTaskSummary").onOpenCenter("todo");
  const inbox = first(f.render().root, "GlobalInboxSheet");
  assert.equal(inbox.visible, true);
  assert.equal(inbox.initialBucket, "todo");
  const target = inbox.snapshot.items[0];
  inbox.onOpenItem(target);
  inbox.onOpenItem(target);
  assert.deepEqual(f.opened, [{ hostId: "h", sessionId: "s", registrationId: "reg", displayName: "Original", expectedBindingId: "binding", policyRevision: 4,
    pending: { kind: "approval", pendingId: "id", interactionKey: "exact" } }]);
  inbox.onClose();
  f.computers = { ...f.computers, denied: new Map([["h", {}]]) };
  inbox.onOpenItem(target);
  assert.equal(f.opened.length, 1);
  f.active = null;
  assert.ok(named(f.render().header, "电脑管理与任务概览"));
  f.landscape = true;
  assert.ok(named(f.render().header, "电脑管理与任务概览"));
});

test("CET-084 工作区切换电脑入口只在多台获权电脑时出现，复用原选择器", () => {
  const f = fixture();
  assert.equal(f.render().panel.onPickComputer, undefined);
  f.computers = { ...f.computers, rows: [...f.computers.rows, { ...f.computers.rows[0], hostId: "b" }] };
  f.render().panel.onPickComputer();
  assert.equal(first(f.render().root, "CodexSheet").visible, true);
  f.computers = { ...f.computers, denied: new Map([["b", {}]]) };
  assert.equal(f.render().panel.onPickComputer, undefined);
  assert.deepEqual(f.opened, []);
});

test("D05: revoked hosts do not reach the selector, and incomplete counts stay partial", () => {
  const f = fixture();
  const rows = homeHosts({ ...f.computers, rows: [...f.computers.rows, { ...f.computers.rows[0], hostId: "b" }], denied: new Map([["h", {}]]) }, "user");
  assert.deepEqual(rows.map(row => row.hostId), ["b"]);
  assert.equal(hostTaskSource(rows[0], "unavailable", 0).status, "unavailable");
  assert.equal(hostTaskSource(rows[0], { pending: 0, checkedAt: 0 }, 0).status, "partial");
});

test("CET-031: the compact Bots entry opens the same drawer and the Bot-only selector", () => {
  const f = fixture({ workbench: false });
  const entry = first(f.render().active, "HomeTaskSummary");
  assert.equal(entry.compact, true);
  entry.onOpenCenter("done");
  const drawer = first(f.render().root, "GlobalInboxSheet");
  assert.equal(drawer.botOnly, true);
  assert.equal(drawer.visible, true);
  assert.equal(drawer.initialBucket, "done");
  drawer.onClose();
  assert.equal(first(f.render().root, "GlobalInboxSheet").visible, false);
});
