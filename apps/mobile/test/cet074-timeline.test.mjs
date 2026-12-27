import assert from "node:assert/strict";
import test from "node:test";
import { codexColors, scaledCodexFonts } from "../src/ui/codex/palette.ts";
import { mount } from "./p5-loop-ui.mjs";

const task = (id, fields = {}) => ({ id, title: id, parent: null, status: "pending", done: [0, 2], timeShare: 1,
  note: "", description: "", details: "", priority: null, createdAt: 0, updatedAt: Date.now(), ...fields });
const tree = { id: "tree", title: "网站更新", description: "网站更新", createdAt: 0, tasks: [
  task("初稿", { status: "done", timeShare: 3, details: "已导出桌面图" }),
  task("适配", { priority: "P1" }),
  task("手机", { parent: "适配", status: "active", done: [1, 2], note: "检查 **安全区域**" }),
  task("平板", { parent: "适配", status: "active", done: [1, 2] }),
  task("发布", { status: "blocked", note: "等待设计确认" }), task("旧图", { status: "retired" }),
] };
const target = { kind: "task", tree: tree.id, task: "手机" };
const report = (id, level, end, children = []) => ({ id, level, start: end - 60_000, end, children, source: "model",
  summary: { progress: [`报告 ${id}`], userActions: ["选择尺寸"], uncertainties: ["渠道待确认"] } });
const view = { sessionId: "S", enabled: true, trees: [tree], activeTreeId: tree.id, annotations: [], error: null,
  periodsMs: [60_000, 3_600_000], reports: [report("手机", 0, 60_000), report("汇总", 1, 120_000, ["手机", "未加载"])] };

// Use the app's TSX loader, expanding virtualized rows as native lists would on screen.
function timeline(overrides = {}, scheme = "light", fontScale = 1) {
  const props = { view, onClose() {}, ...overrides };
  const slots = new Map();
  let state, cursor;
  function useState(initial) {
    const index = cursor++, values = state;
    if (!(index in values)) values[index] = typeof initial === "function" ? initial() : initial;
    return [values[index], value => { values[index] = typeof value === "function" ? value(values[index]) : value; }];
  }
  const TimelineModal = mount({ renderer: {
    configure(modules) {
      Object.assign(modules["react-native"], { Modal: "Modal", TextInput: "TextInput", ScrollView: "ScrollView",
        useWindowDimensions: () => ({ width: 320, height: 700, fontScale }) });
      Object.assign(modules["tokens.ts"], { useCodexColors: () => codexColors(scheme), useCodexFonts: () => scaledCodexFonts(1.2) });
      Object.assign(modules["Primitives.tsx"], { ListRow: "ListRow", text: (fontSize, options) => ({ fontSize, ...options }) });
      modules["ThemeProvider.tsx"].useTheme = () => ({ resolvedScheme: scheme, reduceMotion: true });
    },
    react: () => ({ useState, useRef: current => useState({ current })[0], useMemo: fn => fn(), useEffect() {}, useLayoutEffect() {} }),
    load(load, modules) {
      for (const name of ["TimelineTasks", "TimelineReportChart"]) modules[`${name}.tsx`] = load(`ui/codex/${name}`);
      return load("ui/codex/TimelineModal").TimelineModal;
    },
  } });
  function render(node) {
    if (Array.isArray(node)) return node.flatMap(render);
    if (!node?.props || node.props.accessibilityElementsHidden) return [];
    const { type, props: p, key } = node;
    if (typeof type === "function") {
      const id = `${type.name}:${key}`;
      if (!slots.has(id)) slots.set(id, []);
      state = slots.get(id);
      cursor = 0;
      return render(type(p));
    }
    if (type === "FlatList") return [node, ...render(p.ListHeaderComponent), ...render(p.data.length
      ? p.data.map((item, index) => p.renderItem({ item, index })) : p.ListEmptyComponent)];
    return [node, ...render(p.children)];
  }
  const nodes = () => render(TimelineModal(props));
  const get = type => nodes().find(node => node.type === type)?.props;
  const text = () => nodes().filter(n => n.type === "Text").map(n => [n.props.children].flat().join("")).join("\n");
  const button = label => nodes().find(({ props: p }) => p.onPress && label.test(p.accessibilityLabel ?? p.label ??
    [p.children].flat().find(n => n?.type === "Text")?.props.children ?? ""))?.props;
  const press = label => {
    const p = button(label);
    assert.ok(p && !p.disabled, `未找到可点按的 ${label}，页面显示 ${text()}`);
    return p.onPress();
  };
  return { nodes, get, text, button, press, props, back: () => get("Modal").onRequestClose() };
}

test("CET-074 进度只统计叶子，分开加权进度和并行数，折叠不改变统计", () => {
  const ui = timeline({}, "dark", 2);
  assert.equal(ui.get("TopBarTitle").subtitle, tree.title);
  assert.doesNotMatch(ui.text(), /网站更新|旧图/);
  assert.match(ui.text(), /已完成 1 \/ 4 项\n加权 70%/);
  assert.match(ui.text(), /2 项并行中/);
  assert.match(ui.text(), /已阻塞 1/);
  assert.match(ui.text(), /已导出桌面图/);
  assert.match(ui.text(), /检查 安全区域/);
  const meter = ui.nodes().find(n => n.props.accessibilityRole === "progressbar");
  assert.equal(meter.props.accessibilityValue.text, "70%");
  const active = ui.nodes().find(n => n.type === "Text" && n.props.children === "进行中 · 50%");
  assert.equal(active.props.style.color, codexColors("dark").replyActionInk);
  assert.equal(ui.button(/^收起适配$/).accessibilityState.expanded, true);
  ui.press(/^收起适配$/);
  assert.equal(ui.button(/第 2 层，手机/), undefined);
  assert.match(ui.text(), /2 项并行中/);
  ui.press(/^全部展开$/);
  ui.press(/第 2 层，手机，进行中，50%，P1/);
  assert.match(ui.text(), /优先级 · P1（继承）/);
  assert.match(ui.text(), /当前仅可查看/);
  assert.equal(ui.get("TextInput"), undefined);
  ui.back();
  ui.press(/，初稿，已完成，更新于/);
  assert.match(ui.text(), /任务结果/);
  assert.equal(ui.get("MarkdownBlock").source, "已导出桌面图");
});

test("CET-074 同名树和同名任务按 ID 切换，草稿隔离，优先级只提交给所选节点", async () => {
  const second = { ...tree, id: "other", tasks: [task("手机", { status: "paused" })] };
  const actions = [];
  const ui = timeline({ view: { ...view, trees: [tree, second] }, onEdit: async action => actions.push(action) });
  ui.press(/第 2 层，手机/);
  ui.get("TextInput").onChangeText("只属于原任务");
  ui.back();
  ui.press(/任务树 2，网站更新/);
  assert.equal(ui.button(/任务树 2/).accessibilityState.selected, true);
  ui.press(/第 1 层，手机，已暂停/);
  assert.equal(ui.get("TextInput").value, "");
  ui.press(/^P0$/);
  await Promise.resolve();
  assert.deepEqual(actions, [{ action: "priority", tree: "other", task: "手机", priority: "P0" }]);
  ui.back();
  ui.press(/任务树 1/);
  ui.press(/第 2 层，手机/);
  assert.equal(ui.get("TextInput").value, "只属于原任务");
  ui.props.view = { ...view, error: "刷新失败" };
  assert.equal(ui.get("TextInput"), undefined);
  assert.equal(ui.get("Button"), undefined);
});

test("CET-074 完成时不折叠已打开的分支，深层标题和待做说明保留在详情", () => {
  const title = "检查竖版布局".repeat(15);
  const tasks = Array.from({ length: 5 }, (_, i) => task(String(i), { parent: i ? String(i - 1) : null }));
  tasks[4] = task("4", { title, parent: "3", description: "导出前检查", updatedAt: 0 });
  const ui = timeline({ view: { ...view, trees: [{ ...tree, tasks }] } });
  assert.match(ui.text(), /第 5 层\n导出前检查/);
  ui.press(/第 5 层，检查竖版布局/);
  assert.ok(ui.text().includes(title));
  assert.equal(ui.get("MarkdownBlock").source, "导出前检查");
  assert.doesNotMatch(ui.text(), /更新于/);
  ui.back();
  ui.props.view = { ...view, trees: [{ ...tree, tasks: tasks.map(t => ({ ...t, status: "done", details: "已通过检查" })) }] };
  assert.match(ui.text(), /已完成 1 \/ 1 项\n加权 100%/);
  assert.match(ui.text(), /已通过检查/);
  ui.props.view = { ...view, trees: [], reports: [] };
  assert.match(ui.text(), /暂无任务/);
  assert.doesNotMatch(ui.text(), /加权/);
  ui.press(/^进展报告$/);
  assert.match(ui.text(), /暂无进展报告/);
});

test("CET-074 暂停回执区分发送、待确认、未知和实际结果，关联分支不会重复提交", async () => {
  const pending = Promise.withResolvers(), actions = [];
  const ui = timeline({ onEdit: action => { actions.push(action); return pending.promise; } });
  ui.press(/第 2 层，手机/);
  const pause = ui.button(/^请求暂停$/).onPress;
  pause(); pause();
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0].target, target);
  assert.match(ui.text(), /正在发送暂停请求/);
  pending.resolve();
  await Promise.resolve();
  const receipt = { id: "request", target, createdAt: Date.now(), text: "暂停", reply: null };
  for (const [delivery, expected] of [["sending", /正在发送/], ["accepted", /已送达，等待确认/], ["unknown", /送达结果未知/]]) {
    ui.props.view = { ...view, annotations: [{ ...receipt, control: { action: "pause", delivery, outcome: null } }] };
    assert.match(ui.text(), expected);
    assert.equal(ui.button(/^暂停请求待确认$/).disabled, true);
  }
  ui.back();
  ui.press(/，适配，由子任务汇总/);
  assert.equal(ui.button(/^关联任务的暂停请求待确认$/).disabled, true);
  ui.back();
  ui.press(/第 2 层，手机/);
  ui.props.view = { ...view, annotations: [{ ...receipt, control: { action: "pause", delivery: "accepted", outcome: { status: "applied", at: Date.now() } } }] };
  assert.match(ui.text(), /暂停 · 已生效/);
  assert.equal(actions.length, 1);
});

test("CET-074 按时间列出报告并保留分层图、缺失子报告、下钻和原目标留言", async t => {
  const actions = [];
  const ui = timeline({ onEdit: async action => actions.push(action) }, "dark", 2);
  ui.press(/第 2 层，手机/);
  ui.get("TextInput").onChangeText("任务草稿");
  ui.back();
  ui.press(/^进展报告$/);
  assert.deepEqual(ui.get("FlatList").data.map(r => r.id), ["汇总", "手机"]);
  assert.match(ui.text(), /需要你处理 1 项 · 待确认 1 项/);
  ui.props.view = { ...view, periodsMs: [...view.periodsMs, 7_200_000, 14_400_000, 86_400_000] };
  ui.press(/^查看分层图$/);
  assert.ok(ui.nodes().some(n => n.type === "AlertCircleIcon"));
  assert.match(ui.text(), /^2$/m);
  assert.ok(ui.button(/需要你处理 1 项 · 待确认 1 项，报告 汇总$/));
  const rail = ui.nodes().find(n => n.type === "ScrollView" && n.props.horizontal);
  assert.ok(rail.props.contentContainerStyle.minWidth > 320);
  ui.press(/^放大时间轴$/);
  ui.press(/^1小时$/);
  assert.match(ui.text(), /待办 2/);
  assert.equal(ui.button(/^1小时$/).accessibilityState.selected, true);
  ui.press(/^查看报告列表$/);
  ui.press(/^查看分层图$/);
  assert.equal(ui.button(/^1小时$/).accessibilityState.selected, true);
  ui.press(/，报告 汇总$/);
  assert.match(ui.text(), /需要你处理 1 项 · 待确认 1 项/);
  assert.match(ui.text(), /需要你处理\n选择尺寸/);
  assert.match(ui.text(), /有 1 份报告未加载/);
  ui.get("ListRow").onPress();
  assert.equal(ui.get("TextInput").value, "");
  ui.get("TextInput").onChangeText("  针对报告  ");
  const old = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = fn => fn();
  t.after(() => { globalThis.requestAnimationFrame = old; });
  ui.press(/^发送留言$/);
  await Promise.resolve();
  assert.deepEqual(actions, [{ action: "annotate", target: { kind: "report", report: "手机" }, text: "针对报告" }]);
  ui.props.view = { ...view, notification: "unknown" };
  assert.equal(ui.get("TextInput").value, "");
  assert.match(ui.text(), /已保存，通知智能体的结果未确认/);
  ui.back();
  assert.match(ui.text(), /报告 汇总/);
  ui.back();
  ui.press(/^任务进度$/);
  ui.press(/第 2 层，手机/);
  assert.equal(ui.get("TextInput").value, "任务草稿");
});

test("CET-029 会话待办在任务、报告列表和分层图间保留，历史报告不计入可处理事项", () => {
  let navigations = 0;
  const ui = timeline({ pending: { approvalCount: 1, questionCount: 2, locate() { navigations++; } } });
  const label = /^当前会话，待审批 1 项 · 待回答 2 项，回到会话处理$/;
  assert.ok(ui.button(label));
  ui.press(/^进展报告$/);
  assert.ok(ui.button(label));
  ui.press(/^查看分层图$/);
  assert.equal(navigations, 0);
  ui.press(label);
  assert.equal(navigations, 1);
  ui.props.pending = undefined;
  assert.equal(ui.button(label), undefined);
  assert.ok(ui.button(/需要你处理 1 项 · 待确认 1 项，报告 汇总$/));
});

test("CET-074 操作和刷新失败后原文仍在，刷新成功才可手动重试", async () => {
  let edits = 0;
  const ui = timeline({ onEdit: async () => { edits++; throw Error("timeout"); }, onRefresh: async () => { throw Error("offline"); } });
  ui.press(/第 2 层，手机/);
  ui.get("TextInput").onChangeText("原文");
  ui.press(/^发送留言$/);
  await Promise.resolve();
  assert.match(ui.text(), /操作结果未确认/);
  assert.equal(ui.button(/^发送留言$/).disabled, true);
  ui.press(/^刷新时间线$/);
  await Promise.resolve();
  assert.match(ui.text(), /暂时无法刷新/);
  assert.equal(ui.button(/^发送留言$/).disabled, true);
  ui.props.onRefresh = async () => {};
  ui.press(/^刷新时间线$/);
  await Promise.resolve();
  assert.equal(ui.get("TextInput").value, "原文");
  assert.equal(ui.button(/^发送留言$/).disabled, false);
  assert.equal(edits, 1);
});
