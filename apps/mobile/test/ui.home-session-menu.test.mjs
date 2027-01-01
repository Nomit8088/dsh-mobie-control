import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as organization from "../src/ui/codex/session-organization.ts";
import * as priority from "../src/ui/codex/home-priority.ts";
import * as sessions from "../src/ui/codex/home-sessions.ts";
import * as tree from "../src/ui/codex/home-workspace-tree.ts";
import * as workspacePicker from "../src/ui/codex/workspace-picker.ts";
import * as copyText from "../src/ui/codex/copy-text.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import { visiblePlatformSessions } from "../src/store/platform-business/types.ts";
import { taskPercent } from "../src/store/home-tasks.ts";

// Render the actual panel and button separately, as FlatList does with its header.
const jsx = (type, props) => ({ type, props });
const noop = () => {};
const stub = new Proxy({}, { get: (_, name) => name });
function renderComponent(name, deps, file = name) {
  const source = readFileSync(new URL(`../src/ui/codex/${file}.tsx`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const values = [];
  let cursor;
  const modules = {
    react: { useRef: current => values[cursor++] ??= { current }, useCallback: fn => fn, useEffect: noop, useSyncExternalStore: (_, read) => read(),
      useState(initial) {
        const i = cursor++;
        if (!(i in values)) values[i] = typeof initial === "function" ? initial() : initial;
        return [values[i], next => { values[i] = typeof next === "function" ? next(values[i]) : next; }];
      } },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { AppState: { currentState: "active" }, Keyboard: { dismiss: noop }, Animated: { View: "Animated" }, StyleSheet: { create: s => s, hairlineWidth: 0.5 },
      useWindowDimensions: () => ({ width: 360, height: 720, fontScale: 1 }), View: "View", Text: "Text", TextInput: "TextInput",
      Pressable: "Pressable", FlatList: "FlatList", Modal: "Modal", RefreshControl: "RefreshControl" },
    "./tokens.ts": { metrics, useCodexColors: () => codexColors("light"), useCodexFonts: () => metrics.font },
    "./Primitives.tsx": { text: (size, style) => ({ fontSize: size, ...style }), ActionButton: "ActionButton", Hint: "Hint" },
    "./session-organization.ts": organization, "./copy-text.ts": copyText,
    "./home-priority.ts": priority, "./home-workspace-tree.ts": tree,
    "./workspace-picker.ts": workspacePicker,
    "./usePopover.ts": { usePopover: target => ({ target }) },
    "./Motion.tsx": { useHaptics: () => noop, BusyIndicator: "ActivityIndicator" }, "./HomeFeedback.tsx": { useHomeFold: () => noop },
    "./home-sessions.ts": sessions,
    "../../store/notification-prefs.ts": { hostTargetKey: id => id },
    "../../store/AppStoreProvider.tsx": { useAppStore: noop },
    "../../store/platform-business.ts": { visiblePlatformSessions },
    "../../store/home-tasks.ts": { taskPercent },
    "../hooks/useScreenInsets.ts": { useScreenInsets: () => ({ left: 16, right: 16, top: 32, bottom: 24 }) },
  };
  for (const [id, overrides] of Object.entries(deps ?? {})) modules[id] = { ...modules[id], ...overrides };
  const exports = {};
  compileFunction(outputText, ["require", "exports"])(id => modules[id] ?? stub, exports);
  return props => { cursor = 0; return exports[name](props); };
}
function nodes(node) {
  return node?.props ? [node, ...[node.props.children, node.props.trailing].flat(Infinity).flatMap(nodes)] : [];
}

const propsOf = (node, type) => nodes(node).find(n => n.type === type)?.props;
const tick = () => new Promise(resolve => setImmediate(resolve));

function workbench(overrides, methods = {}, props = {}) {
  const state = { active: { hostId: "h" }, caps: ["session/list"], pending: [], recentTurns: [],
    archivedFilter: "hide", workspaceId: "w", sessionId: null, workspaces: [{ workspaceId: "w", title: "W", sessionCount: 2 }],
    sessions: ["A", "B"].map(sessionId => ({ sessionId, workspaceId: "w", title: "同名会话" })), ...overrides };
  const business = { getSnapshot: () => state, ...methods };
  const panel = renderComponent("PlatformBusinessPanel", { "./HomeSessionDrag.tsx": {
    HomeSessionGrip: "HomeSessionGrip", HomeSessionDragContext: { Provider: "Provider" },
    useHomeSessionDrag: ({ rows }) => ({ rows, activeId: null, isDragging: () => false }),
  } });
  const screen = () => panel({ business, visible: true, renderHeader: noop, readPreferredWorkspace: noop, ...props });
  const list = () => propsOf(screen(), "FlatList");
  const row = (index = 0) => {
    const { data, renderItem } = list();
    return renderItem({ item: data[index], index }).props;
  };
  return { state, screen, list, row };
}

test("session taps, long presses and TalkBack follow independent permissions with no trailing menu", () => {
  const render = renderComponent("HomeSessionRow", {}, "HomeSessionList");
  for (const disabled of [true, false]) for (const manageDisabled of [true, false]) {
    const actions = [];
    const view = render({ title: "工作流", disabled, manageDisabled, context: "运行中", timeLabel: "09:41",
      onPress: () => actions.push("open"), onManage: () => actions.push("manage") });
    assert.equal(nodes(view).filter(n => n.type === "Pressable").length, 1);
    const target = propsOf(view, "Pressable");
    assert.equal(target.accessibilityLabel, "工作流，运行中，09:41");
    assert.equal(target.disabled, disabled && manageDisabled);
    assert.equal(target.accessibilityState.disabled, target.disabled);
    assert.deepEqual(target.accessibilityActions, manageDisabled ? undefined : [{ name: "longpress", label: "管理会话" }]);
    target.onPress?.();
    target.onLongPress?.();
    target.onAccessibilityAction?.({ nativeEvent: { actionName: "longpress" } });
    target.onAccessibilityAction?.({ nativeEvent: { actionName: "increment" } });
    assert.deepEqual(actions, [...(disabled ? [] : ["open"]), ...(manageDisabled ? [] : ["manage", "manage"])]);
  }
});

test("CET-031 the summary owns pending cards, session rows keep pending, running, unread and mute hints", () => {
  const first = { kind: "question", pendingId: "1", sessionId: "A", answerable: true, expiresAt: 20, questions: [{ question: "如何处理？" }] };
  const readOnly = { kind: "approval", pendingId: "2", sessionId: "B", answerable: false, expiresAt: 10, toolName: "写入图片" };
  const pending = [readOnly, { ...first, pendingId: "3", expiresAt: 40 }, { ...readOnly, pendingId: "4", answerable: true, expiresAt: 30 }, first];
  const recentTurns = [{ sessionId: "A", at: Date.now() - 1000, outcome: "failed" }];
  const top = jsx("HomeTaskSummary", {});
  const origin = { kind: "host", hostId: "h", expectedBindingId: "b", policyRevision: 3, sessionId: "A" };
  const task = item => ({ bucket: "todo", todoKind: item.kind, origin: { ...origin, sessionId: item.sessionId, pending: item } });
  const taskItems = pending.filter(item => item.answerable).map(task);
  for (const mismatch of [{ hostId: "other" }, { expectedBindingId: "other" }, { policyRevision: 4 }]) {
    taskItems.push({ ...task(readOnly), origin: { ...origin, ...mismatch, pending: readOnly } });
  }
  const { state, row, list } = workbench({ pending, recentTurns, caps: ["session/history"], active: { hostId: "h", bindingId: "b" }, policyRevision: 3 }, {}, {
    taskItems, renderTopSection: () => top, unread: { h: { count: 112 } }, mutedTargets: { h: { muted: true } },
  });
  state.sessions[0].running = true;
  const header = () => nodes(list().ListHeaderComponent);
  assert.equal(header().filter(n => n === top).length, 1);
  assert.ok(!header().some(n => n.type?.name === "PendingHomeRow" || n.props.accessibilityLabel?.startsWith("待处理")));
  assert.match(row(1).context, /待审批/);
  assert.match(row().context, /待回答.*运行中.*未读.*已静音/);
  assert.doesNotMatch(row().context, /待审批/);
  assert.doesNotMatch(row().context, /本轮失败/);
  taskItems.splice(0, taskItems.length, ...Array.from({ length: 101 }, (_, i) => task({ ...first, pendingId: String(i) })));
  assert.match(row().context, /101 项待处理/);
  assert.ok(nodes({ props: row() }).some(n => n.props.children?.join?.("") === "101 项"));
  assert.equal(row().stateKind, "question");
  taskItems.splice(0, taskItems.length, { ...task(first), todoKind: "check" }, { origin, bucket: "paused", state: "已暂停" });
  assert.match(row().context, /待核实.*已暂停/);
  assert.doesNotMatch(row().context, /运行中/);
  taskItems.splice(0, taskItems.length, { origin, bucket: "running", progressBps: 6400 },
    { origin: { ...origin, expectedBindingId: "other" }, bucket: "running", progressBps: 9000 });
  assert.match(row().context, /运行中.*加权进度 64%/);
  assert.ok(nodes({ props: row() }).some(n => n.props.children === "64%"));
  taskItems.length = 0;
  assert.doesNotMatch(row().context, /%/);
  assert.doesNotMatch(row().context, /本轮失败/);
  state.sessions[0].running = false;
  assert.match(row().context, /本轮失败/);
});

test("CET-031 returning to the same binding restores the measured anchor across task header changes", async () => {
  const listReaders = new Map();
  async function mount(bindingId, workspaceId = "w") {
    const state = { active: { hostId: "mac", bindingId }, mode: "exclusive", caps: ["session/list", "session/search"],
      pending: [], recentTurns: [], archivedFilter: "hide", workspaceId, sessionId: null,
      workspaces: [{ workspaceId, title: "项目", sessionCount: 2 }], sessions: ["A", "B"].map(sessionId => ({ sessionId, workspaceId })) };
    const effects = [], offsets = [];
    const panel = renderComponent("PlatformBusinessPanel", {
      react: { useEffect: action => effects.push(action) },
      "react-native": { AppState: { currentState: "active", addEventListener: () => ({ remove: noop }) } },
      "./HomeSessionDrag.tsx": { HomeSessionDragContext: { Provider: "Provider" },
        useHomeSessionDrag: ({ rows }) => ({ rows, activeId: null, isDragging: () => false, onScroll: noop }) },
    });
    const business = { getSnapshot: () => state, listSessions: noop, refreshPending: noop, loadCapabilities: noop,
      subscribeNotifications: noop, selectWorkspace: noop };
    const render = () => {
      const list = propsOf(panel({ business, listReaders, visible: true, renderHeader: noop, readPreferredWorkspace: () => workspaceId }), "FlatList");
      list.ref({ scrollToOffset: event => offsets.push(event.offset) });
      for (const effect of effects.splice(0)) effect();
      return list;
    };
    render(); await tick();
    const list = render();
    const cell = list.CellRendererComponent({ item: state.sessions[1], index: 1 });
    return { offsets, layout: (y) => cell.props.onLayout({ nativeEvent: { layout: { y, height: 71 } } }),
      scroll: y => list.onScroll({ nativeEvent: { contentOffset: { y } } }), cancel: list.onScrollBeginDrag };
  }
  const first = await mount("binding-1");
  first.layout(420); first.scroll(439);
  assert.deepEqual(listReaders.get("binding-1").anchor, { key: "B", delta: 19 });
  const next = await mount("binding-1");
  next.layout(690);
  assert.deepEqual(next.offsets, [439, 709]);
  const unrelated = await mount("binding-2");
  unrelated.layout(690); assert.deepEqual(unrelated.offsets, []);
  const cancelled = await mount("binding-1");
  cancelled.cancel(); cancelled.layout(800);
  assert.deepEqual(cancelled.offsets, [439]);
  const differentWorkspace = await mount("binding-1", "other");
  differentWorkspace.layout(200); assert.deepEqual(differentWorkspace.offsets, []);
});

test("full-width workspace picker, accessible counts and cached rows keep the original workspace and session IDs", () => {
  const title = "移动端跨团队与跨设备兼容验证项目-Android";
  const workspaces = [{ workspaceId: "w", title, sessionCount: 21 }, { workspaceId: "w2", title, sessionCount: 0 }];
  const { screen, state } = workbench({ workspaces });
  const live = propsOf(screen(), "HomeWorkspacePicker");
  assert.equal(live.detail, "21 个可见会话");
  const viewport = { width: 390, fontScale: 1 };
  const render = renderComponent("HomeWorkspacePicker", { "react-native": { useWindowDimensions: () => viewport } }, "HomeSessionList");
  for (const [width, fontScale, inline] of [[390, 1, true], [320, 1, false], [390, 2, false]]) {
    Object.assign(viewport, { width, fontScale });
    const picker = render(live);
    const style = Object.assign({}, ...picker.props.style({ pressed: false }));
    assert.equal(style.alignSelf, "stretch");
    assert.ok(style.minHeight >= 42);
    assert.equal(picker.props.accessibilityLabel, `选择工作区，${title}，21 个可见会话`);
    assert.equal(propsOf(picker, "Text").ellipsizeMode, "middle");
    assert.ok(propsOf(picker, "ChevronDownIcon"));
    const details = nodes(picker).filter(n => n.props.children === live.detail);
    assert.equal(details.length, 1);
    assert.equal(details[0].props.numberOfLines === 1, inline);
  }
  Object.assign(viewport, { width: 580, fontScale: 1 });
  render(live).props.onLayout({ nativeEvent: { layout: { width: 340 } } });
  assert.ok(nodes(render(live)).some(n => n.props.children === live.detail && n.props.numberOfLines === undefined));
  render(live).props.onPress();
  assert.equal(propsOf(screen(), "WorkspaceManagementSheet").visible, true);
  const selected = [], opened = [];
  const host = { hostId: "h", displayName: "Mac", workspaces, preferredWorkspaceId: "w", sessionList: state.sessions,
    sessions: [{ ...state.sessions[0], openedAt: 10 }, { sessionId: "outside", workspaceId: "retired", openedAt: 11 }] };
  const cached = renderComponent("CachedHomeSessions");
  const topSection = jsx("WorkbenchBotsSection", {});
  const view = () => cached({ host, visible: true, topSection, outboxCount: id => id === "B" ? 2 : 0,
    onSelectWorkspace: id => selected.push(id), onOpen: id => opened.push(id) });
  assert.equal(propsOf(view(), "HomeWorkspacePicker").detail, "2 个已缓存会话");
  const list = propsOf(view(), "FlatList");
  assert.ok(nodes(list.ListHeaderComponent).includes(topSection));
  const row = list.renderItem({ item: list.data[1] }).props;
  assert.equal(row.onManage, undefined);
  assert.equal(row.stateKind, "draft");
  assert.equal(row.context, "本机待发 · 2");
  row.onPress();
  assert.deepEqual(opened, ["B"]);
  propsOf(view(), "HomeWorkspacePicker").onPress();
  const renderCache = renderComponent("HomeWorkspaceSheet", {}, "HomeSessionList");
  const picker = () => renderCache(propsOf(view(), "HomeWorkspaceSheet"));
  const sheet = picker();
  assert.equal(sheet.props.fullScreen, true);
  assert.equal(sheet.props.headerAction, undefined);
  assert.deepEqual(nodes(sheet).filter(n => n.props.accessibilityRole === "tab").map(n => n.props.accessibilityLabel), ["全部", "最近"]);
  const options = nodes(sheet).filter(n => n.type === "SheetRow");
  assert.deepEqual(options.map(n => n.props.accessibilityLabel), ["全部工作区，2 个工作区", `${title} · w，2 个已缓存会话`, `${title} · w2，0 个已缓存会话`]);
  nodes(sheet).find(n => n.props.accessibilityLabel === "最近").props.onPress();
  assert.deepEqual(nodes(picker()).filter(n => n.type === "SheetRow").map(n => n.props.title), [`${title} · w`]);
  propsOf(picker(), "SearchField").onChangeText("missing");
  assert.equal(propsOf(picker(), "SheetRow"), undefined);
  propsOf(picker(), "SearchField").onChangeText("android");
  nodes(picker()).find(n => n.props.accessibilityLabel === "全部").props.onPress();
  nodes(picker()).filter(n => n.type === "SheetRow")[1].props.onPress();
  assert.deepEqual(selected, ["w2"]);
  host.preferredWorkspaceId = "missing";
  assert.equal(propsOf(view(), "HomeWorkspacePicker").detail, "2 个工作区");
  const all = propsOf(view(), "FlatList");
  assert.ok(nodes(all.ListHeaderComponent).includes(topSection));
  const outside = all.data.find(item => item.group?.workspaceId === "retired");
  const header = all.renderItem({ item: outside }).props;
  assert.equal(header.onFocus, undefined);
  header.onToggle();
  assert.ok(propsOf(view(), "FlatList").data.some(item => item.session?.sessionId === "outside"));
  host.workspaces = null;
  assert.equal(propsOf(view(), "HomeWorkspacePicker"), undefined);
});

test("only reorderable peers get a six-dot grip and advertised screen-reader moves", () => {
  let openSearch;
  const { state, row, list } = workbench({ caps: ["session/reorder", "session/search"], archivedFilter: "show" }, {}, {
    renderHeader: search => { openSearch = search; },
  });
  state.sessions.push({ sessionId: "pin", workspaceId: "w", pinned: true }, { sessionId: "old", workspaceId: "w", archived: true });
  assert.equal(row(2).grip, undefined);
  assert.equal(row(3).grip, undefined);
  const moves = [];
  const grip = renderComponent("HomeSessionGrip", { react: {
    createContext: noop, useContext: () => ({ step: (session, delta) => moves.push([session.sessionId, delta]) }),
  } }, "HomeSessionDrag");
  for (const index of [0, 1]) {
    const handle = grip(row(index).grip.props).props;
    assert.equal(handle.style[0].width, 44);
    assert.deepEqual(handle.accessibilityActions.map(a => a.name), [index === 0 ? "increment" : "decrement"]);
    for (const actionName of ["increment", "decrement", "longpress"]) handle.onAccessibilityAction({ nativeEvent: { actionName } });
  }
  assert.deepEqual(moves, [["A", 1], ["B", -1]]);
  const menu = () => propsOf(list().ListHeaderComponent, "HomeSessionMenu");
  menu().onSort(true);
  assert.equal(row().grip, undefined);
  menu().onSort(false);
  state.workspaceId = null;
  assert.equal(row(1).grip, undefined);
  state.workspaceId = "w";
  state.caps = ["session/search"];
  assert.equal(row().grip, undefined);
  state.caps.push("session/reorder");
  openSearch();
  assert.equal(row().grip, undefined);
});

test("management menu moves rows across the viewport only within their own group and exposes local outbox counts", async () => {
  const moves = [];
  const { state, screen, row } = workbench({ caps: ["session/reorder"], archivedFilter: "show" },
    { reorderSession: async (...args) => { moves.push(args); } }, { outboxCount: id => id === "A" ? 2 : 0 });
  state.sessions.splice(1, 0, { sessionId: "archived", workspaceId: "w", archived: true });
  assert.equal(row().stateKind, "draft");
  assert.match(row().context, /本机待发 · 2/);
  row().onManage();
  const button = title => nodes(screen()).find(n => n.props.title === title)?.props;
  assert.equal(button("向上移动").disabled, true);
  button("向下移动").onPress();
  await tick();
  assert.deepEqual(moves, [["A", undefined]]);
  row(2).onManage();
  const stale = button("向上移动");
  state.sessions = [...state.sessions];
  stale.onPress();
  await tick();
  assert.equal(moves.length, 1);
  button("向上移动").onPress();
  await tick();
  assert.deepEqual(moves.at(-1), ["B", "A"]);
});

test("a list-only shared session is manageable by ID and fork confirmation respects revocation and partial success", async () => {
  const writes = [], notices = [];
  const { row, screen, state } = workbench({ mode: "shared", canFork: true, caps: ["session/list", "session/fork", "session/rename"] }, {
    openHistory: async () => assert.fail("history is not permitted"),
    forkSession: async (...args) => { writes.push(args); return "copy"; },
    listSessions: async () => { throw new Error("offline"); },
  }, { onToast: (label, tone) => notices.push([label, tone]) });
  const render = renderComponent("HomeSessionRow", {}, "HomeSessionList");
  const target = propsOf(render(row(1)), "Pressable");
  assert.equal(target.onPress, undefined);
  assert.match(target.accessibilityHint, /无法打开历史/);
  const sheet = () => nodes(screen()).find(n => n.type === "CodexSheet" && n.props.visible);
  const item = title => nodes(sheet()).find(n => n.props.title === title && n.type === "SheetRow")?.props;
  target.onAccessibilityAction({ nativeEvent: { actionName: "longpress" } });
  assert.equal(sheet().props.title, "管理会话");
  assert.equal(propsOf(sheet(), "ActionButton").label, "重命名");
  assert.equal(item("归档"), undefined);
  item("复制 Session ID").onPress();
  await tick();
  assert.equal(nodes(sheet()).find(n => n.props.selectable)?.props.children, "B");
  item("分叉会话").onPress();
  assert.match(propsOf(sheet(), "Hint").children, /私有会话.*即使以后失去.*仍会保留/);
  assert.deepEqual(writes, []);
  state.canFork = false;
  assert.equal(item("分叉会话"), undefined);
  assert.equal(nodes(sheet()).find(n => n.props.label === "确认分叉"), undefined);
  sheet().props.onClose();
  state.canFork = true;
  target.onLongPress();
  item("分叉会话").onPress();
  nodes(sheet()).find(n => n.props.label === "确认分叉").props.onPress();
  await tick();
  assert.deepEqual(writes, [["B", "list"]]);
  assert.deepEqual(notices, [["会话已分叉，列表或历史暂时无法读取", "warn"]]);
  state.sessions = [state.sessions[0]];
  target.onLongPress();
  assert.equal(sheet(), undefined);
});

test("create-only hosts ask for a workspace before creating, selecting alone never creates", async () => {
  const created = [];
  const { list, screen, state } = workbench({ workspaceId: null, caps: ["workspace/list", "session/create"], canCreate: true }, {
    selectWorkspace: id => { state.workspaceId = id; },
    createSession: async () => { created.push(state.workspaceId); return "new"; }, listSessions: noop,
  }, { onWorkspaceChange: noop });
  const create = () => nodes(list().ListHeaderComponent).find(n => n.props.accessibilityLabel === "新建会话").props.onPress();
  create();
  const sheet = propsOf(screen(), "WorkspaceManagementSheet");
  assert.equal(sheet.visible, true);
  sheet.onClose();
  assert.equal(propsOf(screen(), "WorkspaceManagementSheet").visible, false);
  create();
  propsOf(screen(), "WorkspaceManagementSheet").onSelect("w");
  await tick();
  assert.deepEqual(created, []);
  create();
  await tick();
  assert.deepEqual(created, ["w"]);
});

test("workbench uses an overlay without inserting header rows, applies sort/filter, and gates refresh during drag", async () => {
  const state = { active: {}, caps: ["schedule/read"], pending: [], recentTurns: [], archivedFilter: "hide", workspaceId: "a", sessionId: null,
    workspaces: [{ workspaceId: "a", title: "A", sessionCount: 2 }],
    sessions: [1, 2, 3].map(updatedAt => ({ workspaceId: "a", sessionId: String(updatedAt), updatedAt, archived: updatedAt === 3 })) };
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
  assert.deepEqual(list().data.map(r => r.sessionId), ["3"]);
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
