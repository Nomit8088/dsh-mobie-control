import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as organization from "../src/ui/codex/session-organization.ts";
import * as priority from "../src/ui/codex/home-priority.ts";
import * as tree from "../src/ui/codex/home-workspace-tree.ts";
import { metrics } from "../src/ui/codex/palette.ts";

// Render the actual panel and button separately, as FlatList does with its header.
const jsx = (type, props) => ({ type, props });
const noop = () => {};
const stub = new Proxy({}, { get: (_, name) => name });
function renderComponent(name, deps) {
  const source = readFileSync(new URL(`../src/ui/codex/${name}.tsx`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const values = [];
  let cursor;
  const modules = {
    react: { useRef: current => ({ current }), useCallback: fn => fn, useEffect: noop, useSyncExternalStore: (_, read) => read(),
      useState(initial) {
        const i = cursor++;
        if (!(i in values)) values[i] = typeof initial === "function" ? initial() : initial;
        return [values[i], next => { values[i] = typeof next === "function" ? next(values[i]) : next; }];
      } },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { AppState: { currentState: "active" }, Keyboard: { dismiss: noop }, Animated: { View: "Animated" }, StyleSheet: { create: s => s }, useWindowDimensions: () => ({ width: 360, height: 720 }),
      Pressable: "Pressable", FlatList: "FlatList", Modal: "Modal", RefreshControl: "RefreshControl" },
    "./tokens.ts": { metrics, useCodexColors: () => ({}), useCodexFonts: () => metrics.font },
    "./Primitives.tsx": { text: noop }, "./session-organization.ts": organization,
    "./home-priority.ts": priority, "./home-workspace-tree.ts": tree,
    "./usePopover.ts": { usePopover: target => ({ target }) },
    "./Motion.tsx": { useHaptics: () => noop }, "./HomeFeedback.tsx": { useHomeFold: () => noop },
    "./home-sessions.ts": { recentTurnLabels: () => ({ labels: new Map(), tones: new Map() }), formatRelativeTime: () => "" },
    "../../store/notification-prefs.ts": { hostTargetKey: id => id },
    "../../store/AppStoreProvider.tsx": { useAppStore: noop },
    "../../store/platform-business.ts": { visiblePlatformSessions: state => state.sessions },
    "../hooks/useScreenInsets.ts": { useScreenInsets: () => ({ left: 16, right: 16, top: 32, bottom: 24 }) },
    ...deps,
  };
  const exports = {};
  compileFunction(outputText, ["require", "exports"])(id => modules[id] ?? stub, exports);
  return props => { cursor = 0; return exports[name](props); };
}
function nodes(node) {
  return node?.props ? [node, ...[node.props.children, node.props.trailing].flat(Infinity).flatMap(nodes)] : [];
}

test("workbench uses an overlay without inserting header rows, applies sort/filter, and gates refresh during drag", async () => {
  const state = { active: {}, caps: ["schedule/read"], pending: [], archivedFilter: "hide", workspaceId: "a", sessionId: null,
    workspaces: [{ workspaceId: "a", title: "A" }], sessions: [1, 2].map(updatedAt => ({ workspaceId: "a", sessionId: String(updatedAt), updatedAt })) };
  const calls = [];
  const business = { getSnapshot: () => state, setArchivedFilter: mode => { state.archivedFilter = mode; },
    loadCapabilities: noop, listSessions: () => calls.push("list"), refreshPending: noop, subscribeNotifications: noop };
  let activeId = null;
  const panel = renderComponent("PlatformBusinessPanel", { "./HomeSessionDrag.tsx": {
    HomeSessionDragContext: { Provider: "Provider" }, useHomeSessionDrag: ({ rows }) => ({ rows, activeId, isDragging: () => !!activeId }),
  } });
  const render = renderComponent("HomeSessionMenu");
  const list = () => nodes(panel({ business, visible: true, renderHeader: noop, readPreferredWorkspace: noop })).find(n => n.type === "FlatList").props;
  const menu = () => render(nodes(list().ListHeaderComponent).find(n => n.type === "HomeSessionMenu").props);
  const find = label => nodes(menu()).find(n => n.props.accessibilityLabel === label)?.props;
  const modal = () => nodes(menu()).find(n => n.type === "Modal");
  function open(x = 230, y = 200) {
    const button = find("会话排序、筛选与更多操作");
    button.ref.current = { measureInWindow: cb => cb(x, y, 44, 44) };
    button.onPress();
    assert.ok(modal());
    return Object.assign({}, ...nodes(menu()).find(n => n.type === "Animated").props.style);
  }
  assert.deepEqual(list().data.map(r => r.updatedAt), [1, 2]);
  const header = nodes(list().ListHeaderComponent).map(n => n.type);
  assert.equal(open().top, 248);
  assert.deepEqual(nodes(list().ListHeaderComponent).map(n => n.type), header);
  assert.deepEqual(menu().props.children.map(n => n.type), ["Pressable", "Modal"]);
  assert.ok(find("定时计划"));
  find("排序方式，默认排序").onPress();
  assert.ok(find("默认排序").accessibilityState.selected);
  find("最近更新优先").onPress();
  assert.equal(modal(), undefined);
  assert.deepEqual(list().data.map(r => r.updatedAt), [2, 1]);
  const edge = open(315, 620);
  assert.equal(edge.left + edge.width, 336);
  assert.equal(edge.bottom, 104);
  find("归档筛选，隐藏已归档").onPress();
  find("仅显示已归档").onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.archivedFilter, "only");
  assert.equal(modal(), undefined);
  activeId = "1";
  assert.equal(list().refreshControl.props.enabled, false);
  activeId = null;
  await list().refreshControl.props.onRefresh();
  state.workspaceId = null;
  open();
  const toggle = find("全部展开") ? "全部展开" : "全部收起";
  find(toggle).onPress();
  open();
  assert.ok(find(toggle === "全部展开" ? "全部收起" : "全部展开"));
  modal().props.onRequestClose();
  assert.equal(modal(), undefined);
  open();
  find("关闭会话菜单").onPress();
  assert.equal(modal(), undefined);
  await list().refreshControl.props.onRefresh();
  open();
  find("刷新会话").onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["list", "list", "list"]);
});

test("a slow directory refresh never disables an existing session or queues its tap", async () => {
  const rows = ["A", "B"].map(sessionId => ({ sessionId, workspaceId: "w", updatedAt: 0 }));
  const state = { active: { hostId: "h" }, caps: ["session/list", "session/subscribe"], pending: [], recentTurns: [],
    archivedFilter: "hide", workspaceId: "w", sessionId: null, workspaces: [], sessions: rows };
  const panel = renderComponent("PlatformBusinessPanel", { "./HomeSessionDrag.tsx": {
    HomeSessionDragContext: { Provider: "Provider" }, useHomeSessionDrag: ({ rows }) => ({ rows, activeId: null, isDragging: () => false }),
  } });
  const directory = Promise.withResolvers();
  const opened = [];
  const business = { getSnapshot: () => state, loadCapabilities: noop, listSessions: homeOnly => {
    assert.equal(homeOnly, true);
    return directory.promise;
  }, refreshPending: noop, subscribeNotifications: noop, openHistory: async id => { state.sessionId = id; opened.push(id); } };
  const list = () => nodes(panel({ business, visible: true, renderHeader: noop, readPreferredWorkspace: noop })).find(n => n.type === "FlatList").props;
  const refreshing = list().refreshControl.props.onRefresh();
  await Promise.resolve();
  const view = list();
  assert.equal(view.refreshControl.props.refreshing, true);
  const target = view.renderItem({ item: rows[1] }).props;
  assert.equal(target.disabled, false);
  target.onPress();
  assert.deepEqual(opened, ["B"]);
  directory.resolve();
  await refreshing;
  assert.equal(state.sessionId, "B");
});

test("receipt list shows short labels but opens the exact session and returns to the list", () => {
  const render = renderComponent("PersonalSessionSheet");
  const targets = ["a", "b"].map(id => ({ hostId: `h_${id.repeat(32)}`, hostName: "Mac mini",
    workspaceName: "Cetus", sessionId: `session-${id.repeat(32)}` }));
  const screen = () => render({ targets });
  const rows = () => nodes(screen()).filter(n => n.type === "ManagementRow");
  assert.equal(rows().length, 2);
  assert.equal(rows()[1].props.subtitle, "Mac mini · 会话 bbbbbbbb");
  assert.ok(!JSON.stringify(rows()).includes(targets[1].hostId));
  rows()[1].props.onPress();
  assert.equal(nodes(screen()).find(n => n.props.target)?.props.target, targets[1]);
  screen().props.onBack();
  assert.equal(rows().length, 2);
});
