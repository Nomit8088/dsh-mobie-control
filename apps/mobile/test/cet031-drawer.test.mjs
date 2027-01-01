import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { compileFunction } from "node:vm";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import * as p from "@dsh-mobile/protocol";
import { DISPATCH_CONFIG } from "../src/chat/private-chat-variant.ts";
import { readBotHomeSource } from "../src/store/bot-home-tasks.ts";
import { homeTaskSnapshot, taskPercent, taskSourceLabel } from "../src/store/home-tasks.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import * as gesture from "../src/ui/codex/sheet-gesture.ts";

const noop = () => {};
const stub = new Proxy({}, { get: (_, key) => key });
const files = new Map();
function compile(file, modules) {
  if (!files.has(file)) {
    const source = readFileSync(new URL(`../src/ui/codex/${file}.tsx`, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, { compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    } });
    files.set(file, compileFunction(outputText, ["require", "exports"]));
  }
  const exports = {};
  files.get(file)(id => modules[id.split("/").at(-1)] ?? stub, exports);
  return exports;
}

// Drive the production components with inert native leaves. No session, RPC, or approval handler is created.
function harness() {
  const slots = [];
  let cursor = 0;
  const useRef = current => slots[cursor++] ??= { current };
  function useMemo(factory, deps) {
    const slot = useRef({}).current;
    if (!slot.deps || deps.some((v, i) => !Object.is(slot.deps[i], v))) {
      slot.deps = deps;
      slot.value = factory();
    }
    return slot.value;
  }
  function effect(fn, deps) {
    const prev = useRef();
    useMemo(() => { prev.current?.(); prev.current = fn(); }, deps);
  }
  const f = { width: 390, height: 844, fontScale: 1, resolvedScheme: "light", motionPaused: false, calls: [], offsets: [], focus: [], timings: [] };
  const AppState = { currentState: "active", addEventListener(_, listener) {
    f.phase = state => { AppState.currentState = state; listener(state); };
    return { remove: noop };
  } };
  const modules = {
    react: { useMemo, useRef, useEffect: effect, useLayoutEffect: effect, Fragment: "Fragment",
      useState(value) { const ref = useRef(value); return [ref.current, next => { ref.current = typeof next === "function" ? next(ref.current) : next; }]; } },
    "jsx-runtime": jsx,
    "home-tasks.ts": { taskPercent, taskSourceLabel },
    "react-native": { AppState, View: "View", Text: "Text", FlatList: "FlatList", ScrollView: "ScrollView", Pressable: "Pressable", Modal: "Modal",
      StyleSheet: { create: styles => styles, hairlineWidth: 1, absoluteFill: { position: "absolute" } }, useWindowDimensions: () => f,
      AccessibilityInfo: { sendAccessibilityEvent: target => f.focus.push(target) }, PanResponder: { create: config => ({ panHandlers: { config } }) },
      Easing: { out: noop, in: noop }, Animated: { View: "Animated", add: noop, multiply: noop,
        Value: class { setValue() {} stopAnimation() {} interpolate() {} },
        timing: (_, { duration }) => ({ stop: noop, start: callback => { f.timings.push(duration); callback?.({ finished: true }); } }),
        spring: () => ({ start: noop }) } },
    "ThemeProvider.tsx": { useTheme: () => f }, "useScreenInsets.ts": { useScreenInsets: () => ({ top: 24, bottom: 12, left: 0, right: 0 }) },
    "tokens.ts": { metrics, useCodexColors: () => codexColors(f.resolvedScheme), useCodexFonts: () => metrics.font },
    "Primitives.tsx": { ActionButton: "ActionButton", text: (fontSize, opts) => ({ ...opts, fontSize }) },
    "Motion.tsx": { useHaptics: () => noop, PulseView: "PulseView", motion: { page: 240, normal: 180 } },
    "sheet-gesture.ts": gesture,
  };
  const summary = compile("HomeTaskSummary", modules);
  const { GlobalInboxSheet } = compile("GlobalInboxSheet", { ...modules, "HomeTaskSummary.tsx": summary });
  const { PersonalTaskHome } = compile("../../personal/PersonalTaskHome", { ...modules, "HomeTaskSummary.tsx": summary });
  const { CodexSheet } = compile("Sheet", modules);
  const props = { snapshot: sample(), visible: true, bottomInset: 12, busy: false, openingKey: null, botOnly: false,
    onOpenCenter: (...args) => f.calls.push(["center", ...args]), onOpenItem: item => f.calls.push(["open", item]),
    onDetailChange: item => f.calls.push(["detail", item?.key]), onClose: () => f.calls.push(["close"]), onRefresh: () => f.calls.push(["refresh"]) };
  function render(Component) { cursor = 0; return Component(props); }
  return Object.assign(f, summary, { props, home: () => render(summary.HomeTaskSummary), personal: () => render(PersonalTaskHome), sheet() {
      const panel = render(CodexSheet);
      return panel.type(panel.props);
    },
    drawer() {
      const panel = render(GlobalInboxSheet).props;
      const list = nodes(panel.children).find(n => n.type === "FlatList").props;
      list.ref.current = { scrollToOffset: value => f.offsets.push(value.offset), scrollToIndex: value => list.onScrollToIndexFailed(value) };
      const rows = list.data.map(item => list.renderItem({ item }));
      return { panel, list, rows, visible: [panel.headerAction, panel.children, list.ListHeaderComponent, rows,
        !rows.length && list.ListEmptyComponent, list.ListFooterComponent] };
    } });
}
function nodes(n) {
  if (Array.isArray(n)) return n.flatMap(nodes);
  if (!n?.props) return [];
  if (typeof n.type === "function") return nodes(n.type(n.props));
  return [n, ...nodes(n.props.children)];
}
const text = root => nodes(root).filter(node => node.type === "Text").map(n => [n.props.children].flat().filter(v => typeof v === "string").join("")).join(" ");
const button = (root, regex) => nodes(root).find(n => typeof n.props.onPress === "function" && regex.test(n.props.accessibilityLabel ?? n.props.label ?? n.props.children ?? ""))?.props;
const sample = (approvals = 2, tasks = 3) => {
  const sources = ["Mac", "Windows", "Bot"].map(label => ({ key: `${label === "Bot" ? "bot" : "host"}:${label}`, label, items: [], status: "complete" }));
  const add = (bucket, i, props = {}) => {
    const source = sources[i % 3];
    source.items.push({ bucket, key: `${bucket}${i}`, title: `${bucket}${i}`, source: source.label, sourceKey: source.key, updatedAt: 100 - i,
      state: bucket === "running" ? "执行中" : bucket, origin: { kind: source.label === "Bot" ? "bot" : "host", sessionId: `s${i}` }, ...props });
  };
  for (let i = 0; i < approvals; i++) add("todo", i, { todoKind: "approval" });
  for (let i = 0; i < tasks; i++) add("running", i, { progressBps: [6400, 3600][i], step: `步骤${i}`, completed: 3, total: 5 });
  add("waiting", 0); add("paused", 1); add("done", 1); add("done", 2);
  return homeTaskSnapshot(sources, 0);
};

test("CET-031 个人电脑入口只把当前直连快照传给抽屉，回到原会话和退后台时撤下摘要", async t => {
  const f = harness();
  const source = { ...sample().sources[0], status: "partial", checkedAt: Date.now() };
  const snapshot = homeTaskSnapshot([source], Date.now());
  let reads = 0;
  const bench = { client: { binding: { name: source.label } }, clearHomeTasks: noop,
    readHomeTasks: async () => { reads++; return snapshot; }, openHomeTask: item => f.calls.push(item) };
  Object.assign(f.props, { bench, sessions: [{ sessionId: "s0", title: "原会话" }], operations: [], run: job => job() });
  t.after(() => { f.props.visible = false; f.personal(); });
  f.personal(); await tick();
  assert.match(text(f.personal()), /我的电脑.*个人直连.*需要你处理.*todo0.*授权会话.*原会话.*执行中/);
  button(f.personal(), /^全部任务$/).onPress();
  const inbox = () => nodes(f.personal()).find(node => node.type === "GlobalInboxSheet").props;
  assert.equal(inbox().visible, true);
  assert.deepEqual(inbox().snapshot.items, snapshot.items);
  assert.equal(reads, 1);
  inbox().onOpenItem(snapshot.items[0]);
  assert.deepEqual(f.calls, [snapshot.items[0]]);
  f.props.visible = false;
  assert.equal(inbox().visible, false);
  assert.equal(inbox().snapshot.items.length, 0);
  f.props.visible = true; f.personal(); await tick();
  assert.equal(inbox().visible, true);
  f.phase("background");
  assert.equal(inbox().visible, false);
  assert.equal(inbox().snapshot.items.length, 0);
});

test("CET-031 首屏两笔独立审批、三项并行与真实权重，点整卡进入详情，Bot 入口紧凑", () => {
  const f = harness();
  const home = f.home();
  assert.match(text(home), /待审批\s+2.*todo0.*todo1.*正在执行\s+3.*64%.*36%.*running2.*等待 1.*暂停 1.*已完成 2/);
  assert.equal(nodes(home).filter(n => n.type === "Circle").length, 4);
  assert.equal(nodes(home).filter(n => n.type === "BotAvatar").length, 1);
  assert.equal(nodes(home).filter(n => n.type === "PulseView")[0].props.active, true);
  assert.equal(nodes(home).find(n => n.type === "PulseView").props.iterations, 3);
  button(home, /Mac，todo0/).onPress();
  button(home, /Windows，running1/).onPress();
  button(home, /^全部任务$/).onPress();
  assert.deepEqual(f.calls, [["open", f.props.snapshot.items[0]], ["center", undefined, "running1"], ["center", undefined]]);
  f.props.visible = false;
  assert.equal(nodes(f.home()).find(n => n.type === "PulseView").props.active, false);
  assert.equal(taskPercent({ bucket: "running", progressBps: 9999 }), 99);
  assert.equal(taskPercent({ bucket: "running", progressBps: 10000 }), 99);
  for (const progressBps of [undefined, null, NaN, -1, 1.3, 10001]) assert.equal(taskPercent({ progressBps }), undefined);
});

test("V3 Bots 首页只显示待处理 N 或离线提示，无待办不占行", () => {
  const f = harness();
  f.props.compact = true;
  assert.equal(text(f.home()), "待处理 2");
  f.props.snapshot.sources[0].status = "partial";
  assert.equal(text(f.home()), "待处理 2");
  button(f.home(), /待处理 2/).onPress();
  assert.deepEqual(f.calls, [["center", "todo"]]);
  f.props.snapshot = sample(0, 4);
  assert.deepEqual(nodes(f.home()), []);
  f.props.offline = true;
  assert.equal(text(f.home()), "离线 · 仅读本机记录");
});

test("B04 首页和抽屉只汇总有依据的完成项，普通派发本轮成功在待核实区展示和朗读", { skip: !DISPATCH_CONFIG }, async () => {
  const threadId = "thr_main";
  const context = { nodeId: "n", botId: "b", accountId: "me", authEpoch: { botGrant: 1 }, threadId, leaseExpiresAt: 1000, policyExpiresAt: 1000,
    negotiatedCaps: [p.BOT_CAP_CORE, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_PRIVATE_APPROVAL, p.BOT_CAP_THREADS, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_DISPATCH_CONFIG],
    threadsSummary: { activeThreadId: threadId, totalCount: 1 }, privateRecords: true, privateApproval: true, dshDispatch: true, dispatchConfig: true };
  const task = { dispatchId: "dp", attemptId: "att", sendRequestId: `bot_${"0".repeat(32)}`, runId: "run", revision: 1, verifiedAt: 1,
    source: { threadId, turnId: "t", sourceKind: "user", sourceMessageId: "m", sourceRevision: 1, requestId: "r" },
    target: { hostId: `h_${"a".repeat(32)}`, workspaceId: "w", route: "ordinary", mode: "continue", sessionId: "s" }, boundSessionId: "s",
    title: "生成报表", hostName: "Mac", workspaceName: "项目", origin: "session", statusText: "电脑任务已完成（证据已核实）", actualTruncated: false,
    requested: { provider: "openai", model: "model", effortMode: "explicit", reasoningEffort: "high" }, delivery: "accepted", result: "succeeded",
    verification: "matched", freshness: "current", evidenceRef: "ev", updatedAt: 1, files: [], canOpenWorkbench: true };
  const { result } = await readBotHomeSource({ conn: { context, rpc: () => ({ schemaVersion: 1, serverTime: 1, cards: [], operations: [],
    tasks: [task], snapshotRevision: 1 }) }, now: () => 2, signal: new AbortController().signal, current: () => true, checking: new Set(),
    entry: { nodeId: "n", bot: { botId: "b", displayName: "助手" }, grantEpoch: 1 } });
  const host = sample(0, 0).sources[1];
  const snapshot = homeTaskSnapshot([result, { ...host, items: host.items.filter(i => i.bucket === "done") }], 2);
  for (const view of ["home", "drawer"]) {
    const f = harness();
    f.props.snapshot = snapshot;
    const rendered = view === "home" ? f.home() : f.drawer().visible;
    assert.match(text(rendered), /生成报表.*本轮执行成功.*待核实/);
    assert.doesNotMatch(text(rendered), /电脑任务已完成|证据已核实|已完成 2/);
    assert.ok(button(rendered, /已完成，至少 1 项/));
    button(rendered, /助手，生成报表，本轮执行成功.*待核实，打开原始请求/).onPress();
    assert.equal(f.calls.at(-1)[1], result.items[0]);
  }
});

test("CET-031 单项执行卡仅展示标题和来源，读屏及详情保留当前步骤", () => {
  const f = harness();
  f.props.snapshot = sample(1, 1);
  const home = f.home();
  assert.match(text(home), /64% running0 Mac/);
  assert.doesNotMatch(text(home), /步骤0/);
  button(home, /Mac，running0，执行中，步骤0/).onPress();
  assert.deepEqual(f.calls, [["center", undefined, "running0"]]);
});

test("CET-031 拥挤和窄屏大字，展开与收起互不影响，提问不混入审批数", () => {
  const f = harness();
  f.width = 320; f.fontScale = 1.7; f.resolvedScheme = "dark";
  f.props.snapshot = sample(4, 6);
  f.props.snapshot.items.push({ ...f.props.snapshot.items[0], key: "q", todoKind: "question", title: "待回答" });
  f.props.snapshot.items.push({ ...f.props.snapshot.items[0], key: "check", todoKind: "check", title: "待核实" });
  assert.match(text(f.home()), /待审批\s+4.*全部待办 6.*再看 2 项审批.*正在执行\s+6.*再看 3 项执行中任务/);
  assert.doesNotMatch(text(f.home()), /todo2|running3|待回答/);
  button(f.home(), /再看 2 项/).onPress();
  button(f.home(), /再看 3 项/).onPress();
  assert.match(text(f.home()), /todo3.*running5/);
  button(f.home(), /收起/).onPress();
  assert.doesNotMatch(text(f.home()), /todo3/);
  assert.match(text(f.home()), /running5/);
  button(f.home(), /全部待办/).onPress();
  assert.deepEqual(f.calls, [["center", "todo"]]);
});

test("CET-031 弱网区分部分、离线、未知、确认为空，撤权来源不泄漏标题与数量", () => {
  const f = harness();
  f.props.snapshot.sources[1].status = "offline";
  f.props.snapshot.sources[2].status = "unavailable";
  const partial = text(f.home());
  assert.match(partial, /已核实 1\/2 台电脑 · Windows 离线.*待审批\s+1\+.*等待 1\+/);
  assert.doesNotMatch(partial, /todo1|running1|running2|暂停|已完成|Bot/);
  const drawer = harness();
  drawer.props.snapshot = f.props.snapshot;
  assert.match(text(drawer.drawer().visible), /等待 1\+.*暂停 —.*已完成 —.*Windows 离线/);
  f.props.snapshot = { ...f.props.snapshot, sources: f.props.snapshot.sources.map(s => ({ ...s, status: "offline" })) };
  assert.match(text(f.home()), /全部离线.*全部任务/);
  assert.doesNotMatch(text(f.home()), /已完成 0|待审批|正在执行/);
  f.props.snapshot = { sources: [{ key: "a", status: "complete", items: [] }], items: [] };
  assert.equal(text(f.home()), "全部任务");
  drawer.props.snapshot = f.props.snapshot;
  assert.match(text(drawer.drawer().visible), /等待 0.*暂停 0.*已完成 0/);
});

test("CET-031 弱网按电脑计数，手机离线仅标示本机目录时间，不拿旧任务当成可操作项", () => {
  const f = harness();
  f.props.snapshot.sources.push({ key: "host:air", label: "MacBook Air", items: [], status: "offline" });
  f.props.onShowComputers = () => f.calls.push("computers");
  assert.match(text(f.home()), /已核实 2\/3 台电脑 · MacBook Air 离线.*待审批/);
  f.props.snapshot = { ...f.props.snapshot, sources: f.props.snapshot.sources.map(s => s.key === "host:Windows" ? { ...s, status: "partial" } : s) };
  assert.match(text(f.home()), /已读取 2\/3 台电脑 · MacBook Air 离线 · 部分可用，已加载 9 项/);
  button(f.home(), /MacBook Air 离线/).onPress();
  assert.deepEqual(f.calls, ["computers"]);
  f.props.offline = true;
  assert.equal(text(f.home()), "离线 · 仅读本机记录 全部任务");
  f.props.listSyncedAt = 1760000000000;
  assert.ok(text(f.home()).includes(new Date(f.props.listSyncedAt).toLocaleString()));
  const drawer = harness();
  drawer.props.offline = true;
  const d = drawer.drawer();
  assert.equal(d.list.onRefresh, undefined);
  assert.match(text(d.visible), /等待 —.*暂时无法核实任务/);
  assert.doesNotMatch(text(d.visible), /todo0|64%|刷新任务/);
});

test("V3 同委托跨电脑折叠为一行，保留独立待办、其他话题和原行定位，按电脑筛选展开", () => {
  const f = harness();
  const [mac, win, bot] = sample(0, 0).sources.map(source => ({ ...source, items: [] }));
  const row = (key, hostId, extra = {}) => ({ key, title: key, source: bot.label, sourceKey: bot.key, bucket: "running", state: "执行中",
    targetHost: { hostId, label: hostId }, origin: { kind: "bot", threadId: "t", taskId: key }, planKey: "t:1", topicTitle: "官网改版",
    updatedAt: 3, ...extra });
  const first = row("1", "Mac"), pending = row("配置", "Windows", { bucket: "todo", state: "待核对配置", todoKind: "approval" });
  bot.items.push(first, row("2", "Windows"), row("3", "Mac", { bucket: "waiting" }), pending,
    row("其他话题", "Windows", { planKey: "other:1", origin: { kind: "bot", threadId: "other" } }));
  f.props.snapshot = homeTaskSnapshot([mac, win, bot], 0);
  f.props.onOpenItem = (...args) => f.calls.push(args);
  const d = f.drawer();
  assert.equal(d.list.data.filter(row => row.kind === "plan").length, 1);
  assert.match(text(d.visible), /待我处理\s+1.*配置.*正在执行\s+3.*官网改版.*2 项正在执行.*Bot · 2 台电脑 · 4 项工作.*其他话题/);
  button(d.visible, /Bot，官网改版/).onPress();
  assert.equal(f.calls[0][0], first);
  assert.deepEqual(f.calls[0].slice(1), ["sheet", true]);
  button(d.visible, /Bot，配置/).onPress();
  assert.deepEqual(f.calls[1], [pending, "sheet", false]);
  button(d.visible, /筛选来源/).onPress();
  button(f.drawer().visible, /Mac，已核实/).onPress();
  const filtered = f.drawer();
  assert.deepEqual(filtered.list.data.map(row => row.kind), ["heading", "task"]);
  assert.equal(filtered.list.data[1].item, first);
  assert.doesNotMatch(text(filtered.visible), /Windows|其他话题|官网改版|配置/);
});

test("CET-031 同一抽屉筛选、固定底栏、原卡与返回，隐藏后保留分组和高度", () => {
  const f = harness();
  const modal = harness();
  const nativeHeight = panel => {
    Object.assign(modal.props, panel);
    return nodes(modal.sheet()).find(n => n.type === "Animated" && n.props.style.height)?.props.style.height;
  };
  let d = f.drawer();
  assert.equal(d.panel.placement, "bottom");
  assert.equal(d.panel.scroll, false);
  assert.equal(d.panel.snap.height, 808 * 0.805 + 12);
  assert.equal(nativeHeight(d.panel), 808 * 0.805 + 12);
  assert.match(text(d.visible), /待我处理\s+2.*正在执行\s+3/);
  assert.equal(nodes(d.visible).filter(n => n.type === "FlatList").length, 1);
  d.panel.snap.onExpand(true);
  const original = d.list.data;
  d.panel.headerAction.props.ref.current = "trigger";
  button(d.visible, /筛选来源，全部设备/).onPress();
  d = f.drawer();
  assert.equal(d.panel.title, "任务中心");
  assert.equal(d.panel.snap.menuOpen, true);
  assert.equal(d.list.data, original);
  assert.ok(nodes(d.visible).some(n => n.type === "ScrollView" && n.props.accessibilityLabel === "筛选任务来源"));
  assert.ok(nodes(d.visible).some(n => n.props.pointerEvents === "none" && n.props.importantForAccessibility === "no-hide-descendants"));
  assert.equal(nodes(d.visible).find(n => n.type === "PulseView").props.active, false);
  d.panel.onClose();
  assert.equal(f.drawer().list.data, original);
  assert.deepEqual(f.focus, ["trigger"]);
  assert.deepEqual(f.calls, []);
  button(f.drawer().visible, /筛选来源/).onPress();
  button(f.drawer().visible, /Windows，已核实/).onPress();
  d = f.drawer();
  assert.match(text(d.visible), /Windows.*已完成 1.*待我处理\s+1.*正在执行\s+1/);
  assert.doesNotMatch(text(d.visible), /Mac|Bot/);
  button(d.visible, /暂停，1/).onPress();
  assert.match(text(f.drawer().visible), /paused1/);
  button(f.drawer().visible, /暂停，1/).onPress();
  button(f.drawer().visible, /已完成，1/).onPress();
  button(f.drawer().visible, /Windows，done1/).onPress();
  d = f.drawer();
  assert.equal(d.panel.title, "任务详情");
  assert.equal(nativeHeight(d.panel), 808 * 0.97 + 12);
  button(d.visible, /打开原会话/).onPress();
  assert.deepEqual(f.calls, [["detail", "done1"], ["open", f.props.snapshot.items.find(i => i.key === "done1")]]);
  f.props.visible = false; nativeHeight(f.drawer().panel);
  const snapshot = f.props.snapshot;
  f.props.visible = true; f.props.busy = true; f.props.snapshot = { sources: [], items: [] };
  assert.doesNotMatch(text(f.drawer().visible), /done1|Windows/);
  f.props.busy = false; f.props.snapshot = snapshot;
  d = f.drawer();
  assert.match(text(d.visible), /done1/);
  assert.equal(d.panel.snap.expanded, true);
  assert.equal(nativeHeight(d.panel), 808 * 0.97 + 12);
  d.panel.onBack();
  assert.equal(f.drawer().panel.title, "任务中心");
  assert.match(text(f.drawer().visible), /已完成\s+1.*done1/);
  f.drawer().panel.onBack();
  assert.equal(f.drawer().panel.title, "任务中心");
  f.drawer().panel.onClose();
  assert.deepEqual(f.calls.at(-1), ["close"]);
});

test("CET-031 分类中先取消菜单，筛选后空列表只能主动切回全部来源", () => {
  const f = harness();
  const modal = harness();
  button(f.drawer().visible, /等待，1/).onPress();
  button(f.drawer().visible, /筛选来源/).onPress();
  Object.assign(modal.props, f.drawer().panel);
  const sheet = modal.sheet();
  assert.ok(nodes(sheet).filter(n => n.props.config).every(n => !n.props.config.onMoveShouldSetPanResponderCapture(null, { dx: 0, dy: -65, numberActiveTouches: 1 })));
  sheet.props.onRequestClose();
  assert.equal(f.drawer().panel.snap.menuOpen, false);
  assert.match(text(f.drawer().visible), /等待执行.*waiting0/);
  button(f.drawer().visible, /筛选来源/).onPress();
  button(f.drawer().visible, /Windows，已核实/).onPress();
  const empty = f.drawer();
  assert.match(text(empty.visible), /Windows.*等待 0.*暂无等待执行任务/);
  button(empty.visible, /查看全部来源/).onPress();
  assert.match(text(f.drawer().visible), /全部设备.*等待执行.*waiting0/);
  assert.deepEqual(f.calls, []);
});

test("CET-031 设备被移除后必须主动重新选择，不自动落入同名设备或恢复失效详情", () => {
  const f = harness();
  button(f.drawer().visible, /筛选来源/).onPress();
  button(f.drawer().visible, /Windows，已核实/).onPress();
  button(f.drawer().visible, /Windows，running1/).onPress();
  assert.match(text(f.drawer().visible), /步骤1/);
  const replacement = { ...f.props.snapshot.sources[1], key: "other", items: [] };
  f.props.snapshot = { sources: [replacement], items: [] };
  f.drawer();
  f.props.snapshot = sample();
  const d = f.drawer();
  assert.match(text(d.visible), /重新选择/);
  assert.doesNotMatch(text(d.visible), /步骤1|打开原会话/);
  button(d.visible, /筛选来源/).onPress();
  button(f.drawer().visible, /^全部设备$/).onPress();
  assert.match(text(f.drawer().visible), /步骤1/);
});

test("CET-031 仅详情触发读取，未核实不展示旧数据，横屏和字号变化调整高度", () => {
  const f = harness();
  f.props.initialItemKey = "running0";
  f.props.botOnly = true;
  f.width = 320;
  f.drawer();
  let d = f.drawer();
  assert.equal(d.panel.snap.height, 808 * 0.85 + 12);
  assert.match(text(d.visible), /加权进度 64%.*3 \/ 5 项.*步骤0/);
  f.fontScale = 1.6;
  f.props.snapshot = sample();
  assert.equal(f.drawer().panel.snap.height, 808 * 0.87 + 12);
  f.width = 844; f.height = 390;
  assert.equal(f.drawer().panel.snap.height, 354 * 0.91 + 12);
  assert.deepEqual(f.calls, [["detail", "running0"]]);
  f.props.snapshot = sample(2, 0);
  d = f.drawer();
  assert.match(text(d.visible), /原任务暂时无法核实/);
  assert.doesNotMatch(text(d.visible), /64%|打开原会话/);
  assert.deepEqual(f.calls.at(-1), ["detail", undefined]);
  d.panel.onBack();
  assert.match(text(f.drawer().visible), /全部 Bot/);
});

test("CET-031 从原卡返回时根据仍存活行和偏移还原，滚动后进度更新不重新抢焦点", () => {
  const f = harness();
  const d = f.drawer();
  const { list } = d;
  list.onLayout({ nativeEvent: { layout: { height: 240 } } });
  const measure = (l, row, y) => l.CellRendererComponent({ item: row }).props.onLayout({ nativeEvent: { layout: { y, height: 60 } } });
  measure(list, list.data[1], 44);
  measure(list, list.data[2], 104);
  list.onScroll({ nativeEvent: { contentOffset: { y: 72 } } });
  button(d.visible, /Mac，todo0/).onPress();
  f.props.visible = false; f.drawer();
  f.props.visible = true;
  f.props.snapshot = { ...f.props.snapshot, items: f.props.snapshot.items.filter(i => i.key !== "todo0") };
  const restored = f.drawer();
  button(restored.visible, /Windows，todo1/).ref("next");
  measure(restored.list, restored.list.data[1], 44);
  assert.equal(f.offsets.at(-1), 12);
  assert.deepEqual(f.focus, []);
  restored.panel.onShown();
  assert.deepEqual(f.focus, ["next"]);
  const n = f.offsets.length;
  f.drawer();
  assert.equal(f.offsets.length, n);
});

test("CET-031 返回后仅标明另一笔有效审批，待核实的原请求仍可见，须再次手动选择", () => {
  const f = harness();
  button(f.drawer().visible, /Mac，todo0/).onPress();
  f.props.visible = false; f.drawer();
  f.props.visible = true;
  const snapshot = sample();
  snapshot.items[0] = { ...snapshot.items[0], state: "结果待核实", todoKind: "check" };
  f.props.snapshot = snapshot;
  const view = f.drawer().visible;
  assert.match(text(view), /结果待核实/);
  assert.equal(f.calls.length, 1);
  button(view, /下一项审批，Windows，todo1/).onPress();
  assert.deepEqual(f.calls.map(([, i]) => i.key), ["todo0", "todo1"]);
});

test("CET-031 原生横条和标题可拖动，列表与筛选不接管，普通弹层手势与动画时长保持原样", () => {
  const f = harness();
  const expanded = [];
  f.props.snap = { expanded: false, height: 500, expandedHeight: 610, leftInset: 200, onExpand: value => expanded.push(value) };
  Object.assign(f.props, { title: "任务中心", scroll: false, children: "任务列表", headerAction: jsx.jsx("Filter", {}) });
  const body = nodes(f.sheet());
  const handlers = body.filter(n => n.props.config);
  assert.equal(handlers.length, 2);
  assert.ok(handlers.every(n => !nodes(n).some(node => node.type === "Filter" || node.props.children === "任务列表")));
  const gesture = handlers[0].props.config;
  assert.equal(gesture.onMoveShouldSetPanResponderCapture(null, { dx: 3, dy: -60, numberActiveTouches: 1 }), true);
  gesture.onPanResponderRelease(null, { dy: -60, vy: 0 });
  button(body, /^收起任务中心$/).onLongPress();
  assert.deepEqual(expanded, [true, true]);
  button(body, /^收起任务中心$/).onPress();
  assert.deepEqual(f.calls, [["close"]]);
  assert.ok(body.some(n => n.props.style?.height === 500 && n.props.style.marginLeft === 200));
  f.props.visible = false; f.sheet();
  assert.deepEqual(f.timings, [300, 190]);
  const normal = harness();
  normal.sheet();
  assert.deepEqual(normal.timings, [240]);
  const still = harness();
  still.motionPaused = true;
  still.props.snap = f.props.snap;
  still.sheet();
  assert.deepEqual(still.timings, []);
});

test("CET-031 抽屉拖动阈值在窄屏和高位均使用实际面板高度", () => {
  assert.equal(gesture.taskSheetAction(-38, 600), "restore");
  assert.equal(gesture.taskSheetAction(-39, 600), "expand");
  assert.equal(gesture.taskSheetAction(80, 780), "restore");
  assert.equal(gesture.taskSheetAction(81, 780), "close");
  assert.equal(gesture.taskSheetAction(49, 300), "close");
});

test("CET-084 全屏工作区导航居中，系统返回和左上角共用上一级，避免干扰列表排序", () => {
  const f = harness();
  Object.assign(f.props, { fullScreen: true, scroll: false, avoidKeyboard: true, title: "管理工作区", onBack: () => f.calls.push("back"),
    children: jsx.jsx("WorkspaceList", {}), headerAction: jsx.jsx("Done", {}) });
  const sheet = f.sheet();
  const tree = nodes(sheet);
  assert.equal(tree.find(n => n.props.accessibilityRole === "header").props.style.textAlign, "center");
  assert.ok(tree.some(n => n.type === "Done") && tree.some(n => n.type === "WorkspaceList"));
  assert.ok(tree.some(n => n.props.style?.paddingTop === 24 && n.props.style.paddingBottom === 12));
  assert.equal(tree.some(n => n.props.config || n.type === "ScrollView"), false);
  sheet.props.onRequestClose();
  button(sheet, /返回上一级/).onPress();
  assert.deepEqual(f.calls, ["back", "back"]);
});
