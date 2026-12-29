import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as protocol from "@dsh-mobile/protocol";
import * as picker from "../src/ui/codex/workspace-picker.ts";
import * as organization from "../src/ui/codex/session-organization.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import * as management from "../src/store/workspace-management.ts";

const source = readFileSync(new URL("../src/ui/codex/WorkspaceManagementSheet.tsx", import.meta.url), "utf8");
const compiled = compileFunction(ts.transpileModule(source, { compilerOptions: {
  jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText, ["require", "exports", "requestAnimationFrame", "cancelAnimationFrame"]);
const noop = () => {};
const stub = new Proxy({}, { get: (_, key) => key });
const jsx = (type, props, key) => ({ type, props, key });
const rows = [
  { workspaceId: "a", title: "官网改版", sessionCount: 126, runningCount: 1 },
  { workspaceId: "b", title: "官网改版", sessionCount: 0, runningCount: 0 },
  { workspaceId: "c", title: "其他", sessionCount: 2 },
];
const recentHosts = [
  { hostId: "mac", displayName: "Mac", sessions: [{ workspaceId: "a", openedAt: 1 }],
    recentWorkspaces: [{ workspaceId: "a", selectedAt: 3 }, { workspaceId: "hidden", selectedAt: 10 }] },
  { hostId: "windows", displayName: "Windows", sessions: [{ workspaceId: "a", openedAt: 5 }], workspaces: [rows[0]] },
];

// Mount the actual sheets with native leaves and a disposable controller. Never touch a paired device.
async function fixture(overrides = {}, stateOverrides = {}) {
  const writes = [], selected = [], reads = [];
  const state = { active: { hostId: "mac" }, mode: "exclusive", workspaceId: "a", workspaces: [...rows], ...stateOverrides };
  const manager = {
    isEnabled: () => true, canManage: async () => true, recover: async () => null, now: Date.now,
    async get(workspaceId) {
      reads.push(workspaceId);
      return { workspaceId, title: state.workspaces.find(item => item.workspaceId === workspaceId).title,
        workspaceIds: state.workspaces.map(item => item.workspaceId), revision: "v", orderRevision: "order",
        actions: { rename: true, remove: true, preview: true, archive: true, reorder: true },
        removeImpact: { complete: true, blockedBy: [], total: 140, unarchived: 126 } };
    },
    async reorder(info, before, current) { assert.ok(current()); writes.push(["move", info.workspaceId, before]); },
    async rename(info, name, current) { assert.ok(current()); writes.push(["name", info.workspaceId, name]); },
    async remove(info, current) { assert.ok(current()); writes.push(["remove", info.workspaceId]); },
    async preview(workspaceId, includePinned) {
      reads.push(["preview", workspaceId, includePinned]);
      return { workspaceId, includePinned, complete: true, revision: "v", unarchived: 126, eligible: includePinned ? 110 : 109,
        skippedByReason: { active: 1, pending: 1, unknown: 12, worktree: 2, pinned: includePinned ? 0 : 1 },
        previewId: includePinned ? "with-pins" : "safe", expiresAt: Date.now() + 10_000 };
    },
    ...overrides,
  };
  const props = { business: { getSnapshot: () => state, workspaceManagement: manager, listSessions: async () => reads.push("refresh") },
    state, visible: true, computerTitle: "Mac", recentHosts, bottomInset: 22, onClose: noop,
    onSelect: id => selected.push(["mac", id]), onSelectRecent: (...args) => selected.push(args) };
  let change, cursor = 0;
  const slots = [], cleanup = [];
  const useRef = current => slots[cursor++] ??= { current };
  const react = { useRef, useState(initial) {
    const ref = useRef(initial);
    return [ref.current, next => { ref.current = typeof next === "function" ? next(ref.current) : next; }];
  }, useEffect(effect, deps) {
    const ref = useRef({}).current;
    if (ref.deps && deps.every((arg, i) => Object.is(arg, ref.deps[i]))) return;
    ref.stop?.();
    ref.stop = effect(); ref.deps = deps;
    cleanup.push(() => ref.stop?.());
  } };
  const app = { currentState: "active", addEventListener: (_, listener) => { change = listener; return { remove: noop }; } };
  const modules = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" }, "@dsh-mobile/protocol": protocol,
    "react-native": { AppState: app, Keyboard: { dismiss: noop }, StyleSheet: { create: s => s, hairlineWidth: 1 }, View: "View",
      FlatList: "FlatList", ScrollView: "ScrollView", Pressable: "Pressable", Text: "Text", TextInput: "TextInput" },
    "./Primitives.tsx": { text: (size, style) => ({ fontSize: size, ...style }), Hint: "Hint" },
    "./Motion.tsx": { useHaptics: () => noop }, "./tokens.ts": { metrics, useCodexColors: () => codexColors("dark"), useCodexFonts: () => metrics.font },
    "./workspace-picker.ts": picker, "./session-organization.ts": organization, "../../store/workspace-management.ts": management,
  };
  const exports = {}, frames = new Map();
  let frameId = 0;
  compiled(id => modules[id] ?? stub, exports, fn => { frames.set(++frameId, fn); return frameId; }, id => frames.delete(id));
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (!node?.props) return [];
    if (typeof node.type === "function") return nodes(node.type(node.props));
    const { headerAction, children, ListHeaderComponent, data, renderItem } = node.props;
    return [node, ...nodes([headerAction, children, ListHeaderComponent, data?.map((item, index) => renderItem({ item, index }))])];
  }
  function draw() {
    cursor = 0;
    const all = nodes(exports.WorkspaceManagementSheet(props));
    return { all, sheet: all.find(item => item.type === "CodexSheet")?.props, rows: all.find(item => item.type === "FlatList")?.props.data,
      text: all.filter(item => ["Text", "Hint"].includes(item.type)).map(item => item.props.children).join(" "),
      find: name => all.find(n => name.test(n.props.accessibilityLabel ?? n.props.label ?? n.props.title ?? ""))?.props };
  }
  async function press(name) {
    const button = draw().find(name);
    assert.ok(button && !button.disabled, String(name));
    button.onPress(); await setImmediate();
  }
  draw(); await setImmediate();
  return { state, manager, draw, press, selected, writes, reads, props, frames, cleanup: () => cleanup.forEach(f => f()),
    background: () => { app.currentState = "background"; change("background"); } };
}

test("CET-084 选择器按原顺序、同名 ID、跨电脑最近与运行证据筛选，共享与旧端不开放管理", async () => {
  const f = await fixture({}, { mode: "shared" });
  assert.equal(f.draw().find(/^管理$/), undefined);
  assert.deepEqual(f.draw().rows.map(row => row.workspaceId), ["a", "b", "c"]);
  await f.press(/官网改版，Mac · b/);
  await f.press(/^进行中$/);
  assert.deepEqual(f.draw().rows.map(row => row.workspaceId), ["a"]);
  assert.match(f.draw().text, /尚未核实/);
  await f.press(/^最近$/);
  assert.deepEqual(f.draw().rows.map(row => row.hostId), ["windows", "mac"]);
  f.draw().find(/搜索工作区/).onChangeText(" winDOWS ");
  assert.equal(f.draw().rows.length, 1);
  await f.press(/官网改版，Windows/);
  assert.deepEqual(f.selected, [["mac", "b"], ["windows", "a"]]);
  assert.deepEqual(f.reads, []);
  assert.equal((await fixture({ isEnabled: () => false })).draw().find(/^管理$/), undefined);
  assert.equal((await fixture({ canManage: async () => false })).draw().find(/^管理$/), undefined);
});

test("CET-084 全屏选择页按授权显示切机，管理完成后可按原 ID 进入同名工作区", async () => {
  const f = await fixture();
  const start = f.draw();
  assert.ok(start.sheet.fullScreen && start.sheet.onBack);
  assert.equal(start.sheet.title, "工作区");
  assert.equal(start.find(/^选择电脑/), undefined);
  assert.equal(start.find(/搜索工作区/).placeholder, "搜索工作区");
  assert.equal(start.find(/^全部$/).accessibilityState.selected, true);
  assert.match(start.text, /官网改版 · a 126 个会话 · 1 个任务未结束.*官网改版 · b 0 个会话/);
  await f.press(/^管理$/);
  assert.equal(f.draw().sheet.title, "管理工作区");
  assert.match(f.draw().text, /Mac · 3 个工作区.*拖动左侧把手排序/);
  assert.equal(f.draw().all.filter(n => n.type === "MoreIcon").length, 3);
  await f.press(/^完成$/);
  assert.equal(f.draw().sheet.title, "工作区");
  await f.press(/^管理$/); await f.press(/^管理，官网改版，Mac · b/);
  const detail = f.draw();
  assert.equal(detail.sheet.title, "工作区操作");
  assert.match(detail.text, /Mac · b 官网改版 0 个可见会话 · 排在第 2 位/);
  assert.deepEqual(detail.all.filter(n => n.type === "Pressable").map(n => n.props.accessibilityLabel),
    ["进入工作区", "重命名", "上移", "下移", "归档可归档会话", "从此电脑移除工作区"]);
  await f.press(/^进入工作区$/);
  assert.deepEqual(f.selected, [["mac", "b"]]);
  f.state.workspaces = [rows[1], rows[0], rows[2]];
  detail.find(/^进入工作区$/).onPress();
  assert.deepEqual(f.selected, [["mac", "b"]]);
  assert.deepEqual(f.writes, []);
  const other = await fixture();
  const events = [];
  other.props.onClose = () => events.push("close");
  other.props.onPickComputer = () => events.push("pick");
  await other.press(/^选择电脑，Mac$/);
  assert.deepEqual(events, ["close", "pick"]);
});

test("CET-084 进入管理恢复全序，拖动、移至顶部及读屏动作都按后继 ID 排序", async () => {
  const f = await fixture();
  await f.press(/^进行中$/);
  await f.press(/^管理$/);
  assert.equal(f.draw().rows.length, 3);
  assert.equal(f.draw().find(/全部工作区/), undefined);
  const handle = f.draw().find(/拖动排序，官网改版，Mac · a/);
  assert.deepEqual(handle.accessibilityActions.map(item => item.name), ["increment"]);
  handle.onResponderGrant({ nativeEvent: { pageY: 0 } });
  handle.onResponderMove({ nativeEvent: { pageY: 140 } });
  handle.onResponderRelease({ nativeEvent: { pageY: 140 } });
  await setImmediate();
  f.draw().find(/拖动排序，官网改版，Mac · a/).onAccessibilityAction({ nativeEvent: { actionName: "increment" } });
  await setImmediate();
  await f.press(/^管理，其他/);
  assert.equal(f.draw().find(/^下移$/), undefined);
  await f.press(/^移至顶部$/);
  assert.deepEqual(f.writes, [["move", "a", undefined], ["move", "a", "c"], ["move", "c", "a"]]);
});

test("CET-084 拖至边缘可移到第十二个工作区，撤销手势不会提交", async () => {
  const workspaces = Array.from({ length: 12 }, (_, index) => ({ workspaceId: `w${index}`, title: `项目${index}`, sessionCount: 0 }));
  const f = await fixture({}, { workspaces });
  await f.press(/^管理$/);
  const page = f.draw();
  const list = page.all.find(n => n.type === "FlatList").props;
  const offsets = [];
  list.ref.current = { getNativeScrollRef: () => ({ measureInWindow: fn => fn(0, 80, 320, 240) }),
    scrollToOffset: ({ offset }) => offsets.push(offset) };
  list.onContentSizeChange(320, 900);
  const handle = page.find(/拖动排序，项目0/);
  const drag = () => {
    handle.onResponderGrant({ nativeEvent: { pageY: 120 } });
    handle.onResponderMove({ nativeEvent: { pageY: 315 } });
  };
  drag(); handle.onResponderTerminate();
  assert.deepEqual(f.writes, []);
  assert.equal(f.frames.size, 0);
  drag();
  for (let i = 0; i < 150 && f.frames.size; i++) {
    const [id, fn] = f.frames.entries().next().value;
    f.frames.delete(id); fn();
  }
  assert.equal(offsets.at(-1), 660);
  handle.onResponderRelease({ nativeEvent: { pageY: 315 } });
  await setImmediate();
  assert.deepEqual(f.writes, [["move", "w0", undefined]]);
});

test("CET-084 编辑只传名称，过期目标失效，移除明确提示影响且二次确认", async () => {
  const f = await fixture();
  await f.press(/^管理$/); await f.press(/^管理，官网改版，Mac · b/); await f.press(/^重命名$/);
  const input = f.draw().find(/^工作区名称$/);
  assert.equal(input.maxLength, 256);
  for (const value of ["", " 首空", "控制\u0001", "超".repeat(257)]) {
    input.onChangeText(value); assert.ok(f.draw().find(/^保存$/).disabled);
  }
  input.onChangeText("改名");
  await f.press(/^保存$/);
  await f.press(/^管理$/); await f.press(/^管理，官网改版，Mac · a/); await f.press(/^从此电脑移除工作区$/);
  assert.match(f.draw().text, /140.*126.*目录.*历史.*不会自动复组.*授权/);
  assert.deepEqual(f.writes, [["name", "b", "改名"]]);
  const stale = f.draw().find(/^确认移除登记$/);
  f.state.workspaces = f.state.workspaces.slice(1);
  stale.onPress(); await setImmediate();
  assert.equal(f.writes.length, 1);
  assert.ok(!f.draw().find(/^确认移除登记$/));
  f.state.workspaces = [...rows];
  assert.ok(!f.draw().find(/^确认移除登记$/));
  await f.press(/^管理，官网改版，Mac · a/); await f.press(/^从此电脑移除工作区$/);
  await f.press(/^取消$/);
  assert.equal(f.draw().sheet.title, "工作区操作");
  assert.equal(f.writes.length, 1);
  await f.press(/^从此电脑移除工作区$/); await f.press(/^确认移除登记$/);
  assert.deepEqual(f.writes.at(-1), ["remove", "a"]);
});

test("CET-084 权限拒绝即退出管理，旧操作和已关闭面板的按钮失效", async () => {
  const f = await fixture({ preview: async () => { throw { code: "permission/denied" }; } });
  await f.press(/^管理$/); await f.press(/^管理，官网改版，Mac · a/);
  const old = f.draw().find(/^下移$/);
  await f.press(/^归档可归档会话$/);
  assert.equal(f.draw().find(/^管理$/), undefined);
  assert.match(f.draw().text, /未获准/);
  old.onPress(); await setImmediate();
  assert.deepEqual(f.writes, []);
  const g = await fixture();
  await g.press(/^管理$/); await g.press(/^管理，官网改版，Mac · a/); await g.press(/^从此电脑移除工作区$/);
  const frame = g.draw();
  frame.all.find(node => node.type === "CodexSheet").props.onClose();
  frame.find(/^确认移除登记$/).onPress(); await setImmediate();
  assert.deepEqual(g.writes, []);
});

test("CET-084 归档预览发现修订变化时返回管理列表，旧操作失效", async () => {
  const f = await fixture({ preview: async () => { throw { code: "revision/conflict" }; } });
  await f.press(/^管理$/); await f.press(/^管理，官网改版，Mac · a/);
  const move = f.draw().find(/^下移$/);
  await f.press(/^归档可归档会话$/);
  const page = f.draw();
  assert.ok(page.find(/^管理，官网改版，Mac · a/));
  assert.match(page.text, /工作区或预览已变化/);
  assert.equal(page.find(/^归档 \d+/), undefined);
  move.onPress(); await setImmediate();
  assert.deepEqual(f.writes, []);
});

test("CET-084 有活动或没有条件写时显示阻断原因，不提供移除及归档提交", async () => {
  const f = await fixture();
  const get = f.manager.get;
  f.manager.get = async id => ({ ...await get(id), actions: { preview: true }, removeImpact: { complete: true, blockedBy: ["active"] } });
  await f.press(/^管理$/); await f.press(/^管理，官网改版，Mac · a/);
  assert.match(f.draw().text, /仍有活动/);
  assert.equal(f.draw().find(/^从此电脑移除工作区$/), undefined);
  await f.press(/^归档可归档会话$/);
  assert.match(f.draw().text, /仅支持预览/);
  assert.equal(f.draw().find(/^归档 \d+/), undefined);
  assert.deepEqual(f.writes, []);
  f.cleanup();
});

test("CET-084 分页不完整时不推断全区计数，不允许提交，只能重新预览或取消", async () => {
  const f = await fixture({ preview: async workspaceId => ({ workspaceId, includePinned: false, complete: false,
    unarchived: 3, revision: "incomplete", eligible: 1, skippedByReason: { access: 2 } }) });
  await f.press(/^管理$/); await f.press(/^管理，官网改版，Mac · a/); await f.press(/^归档可归档会话$/);
  const page = f.draw();
  assert.match(page.text, /目前查到 3.*已检查范围内的候选会话 1.*权限或归属变化，跳过 2/);
  assert.doesNotMatch(page.text, /已核对所有分页|跳过 0|本次可归档|模拟结果/);
  assert.equal(page.find(/^归档 \d+/), undefined);
  assert.ok(page.find(/^重新预览$/));
  await f.press(/^取消$/);
  assert.deepEqual(f.writes, []);
});

test("CET-084 全区预览勾选置顶重新计算，提交只用新凭据，回执不明只查原操作", async () => {
  const op = { action: "archive", operationId: "op", workspaceId: "a" };
  let pending = null;
  const f = await fixture({
    recover: async () => pending,
    async archive(plan) {
      pending = op; f.writes.push(plan.previewId);
      throw { code: "operation/unknown" };
    },
    async status(original) {
      assert.equal(original, op); pending = null;
      return { state: "partial", operationId: "op", workspaceId: "a", unarchivedAtPreview: 126,
        counts: { archived: 108, skipped: 16, failed: 2, unknown: 0, remaining: 0 },
        items: [{ sessionId: "s1", result: "failed", reason: "changed" }], nextCursor: "p2" };
    },
    async archivePage(receipt) {
      assert.equal(receipt.nextCursor, "p2");
      return { ...receipt, items: [{ sessionId: "s2", result: "failed", reason: "failed" }], nextCursor: undefined };
    },
  });
  await f.press(/^管理$/); await f.press(/^管理，官网改版，Mac · a/); await f.press(/^归档可归档会话$/);
  assert.equal(f.draw().sheet.title, "归档预览");
  assert.match(f.draw().text, /Mac · a 官网改版.*所有分页，共 126.*本次可归档 109.*进行中，跳过 1.*有审批或提问，跳过 1.*可能回收工作树，跳过 2.*历史状态未知，跳过 12/);
  const old = f.draw().find(/^归档 109/);
  await f.press(/^包含 1 个置顶会话$/);
  assert.match(f.draw().text, /本次可归档 110.*不会自动重新置顶/);
  assert.equal(f.draw().find(/^包含 1 个置顶会话$/).accessibilityState.checked, true);
  old.onPress(); await setImmediate();
  assert.deepEqual(f.writes, []);
  const commit = f.draw().find(/^归档 110/);
  commit.onPress(); commit.onPress(); await setImmediate();
  assert.deepEqual(f.writes, ["with-pins"]);
  assert.equal(f.draw().sheet.title, "归档结果");
  assert.match(f.draw().text, /待核实.*只查询原操作，不重复归档/);
  assert.doesNotMatch(f.draw().text, /已归档 \d|重新预览/);
  assert.equal(f.draw().find(/^管理，官网改版/), undefined);
  await f.press(/^核对原操作$/);
  assert.match(f.draw().text, /已归档 108.*保护并跳过 16.*归档失败 2.*结果待核实 0.*未开始 0.*部分完成.*s1.*范围已变化/);
  await f.press(/^下一页明细$/);
  assert.match(f.draw().text, /s2.*执行失败/);
  assert.deepEqual(f.writes, ["with-pins"]);
  const get = f.manager.get, preview = f.manager.preview;
  f.manager.get = async id => {
    const info = await get(id);
    return { ...info, revision: "next", removeImpact: { ...info.removeImpact, unarchived: 18 } };
  };
  f.manager.preview = async (id, pinned) => ({ ...await preview(id, pinned), revision: "next", unarchived: 18,
    eligible: 2, skippedByReason: { active: 1, pending: 1, unknown: 12, worktree: 2 }, previewId: "next-plan" });
  await f.press(/^重新预览未归档会话$/);
  assert.deepEqual(f.reads.slice(-2), ["a", ["preview", "a", false]]);
  assert.equal(f.draw().sheet.title, "归档预览");
  assert.ok(f.draw().find(/^归档 2/));
  assert.equal(f.draw().find(/包含.*置顶会话/), undefined);
  assert.deepEqual(f.writes, ["with-pins"]);
  await f.press(/^取消$/);
  assert.equal(f.draw().sheet.title, "工作区操作");
  f.cleanup();
});

test("CET-084 归档回执五项独立显示，未核实前只查询同一操作号，核实后不重发", async () => {
  const op = { action: "archive", workspaceId: "a", operationId: "original" };
  const receipt = { workspaceId: "a", operationId: "original", unarchivedAtPreview: 126, items: [] };
  const checked = [];
  const f = await fixture({
    recover: async () => op,
    async status(target, current) {
      assert.ok(current()); checked.push(target);
      return checked.length === 1 ? { ...receipt, state: "needs_check",
        counts: { archived: 40, skipped: 17, failed: 2, unknown: 60, remaining: 7 } }
        : { ...receipt, state: "partial", counts: { archived: 100, skipped: 17, failed: 2, unknown: 0, remaining: 7 } };
    },
  });
  await f.press(/^管理$/); await f.press(/^核对原操作$/);
  const unresolved = f.draw();
  assert.match(unresolved.text, /Mac · a 官网改版 已归档 40 保护并跳过 17 归档失败 2 结果待核实 60 未开始 7/);
  assert.equal(unresolved.find(/^重新预览/), undefined);
  assert.equal(unresolved.find(/^归档 \d+/), undefined);
  await f.press(/^核对原操作$/);
  assert.deepEqual(checked, [op, op]);
  assert.ok(f.draw().find(/^重新预览未归档会话$/));
  const pending = { action: "archive", workspaceId: "b", operationId: "other" };
  f.manager.recover = async () => pending;
  await f.press(/^重新预览未归档会话$/);
  assert.match(f.draw().text, /Mac · b.*只查询原操作/);
  assert.equal(f.draw().find(/^重新预览/), undefined);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.writes, []);
});

test("CET-084 重新预览必须核对最新授权和修订，冲突或拒绝后作废旧入口", async () => {
  for (const code of ["revision/conflict", "permission/denied"]) {
    const op = { action: "archive", workspaceId: "a", operationId: "original" };
    let pending = op;
    const f = await fixture({
      recover: async () => pending,
      async status() {
        pending = null;
        return { workspaceId: "a", operationId: "original", unarchivedAtPreview: 2, items: [], state: "partial",
          counts: { archived: 1, skipped: 0, failed: 1, unknown: 0, remaining: 0 } };
      },
      async get() { throw { code }; },
    });
    await f.press(/^管理$/); await f.press(/^核对原操作$/);
    const retry = f.draw().find(/^重新预览未归档会话$/);
    retry.onPress(); await setImmediate();
    const result = f.draw();
    assert.equal(result.sheet.title, code === "revision/conflict" ? "管理工作区" : "工作区");
    assert.equal(result.find(/^重新预览/), undefined);
    retry.onPress(); await setImmediate();
    assert.deepEqual(f.reads, []); assert.deepEqual(f.writes, []);
  }
});

test("CET-084 重启后工作区消失仍能核实原操作，退后台和错误预览都不能写", async () => {
  const pending = { action: "remove", operationId: "old", workspaceId: "gone" };
  const f = await fixture({ recover: async () => pending, status: async op => { assert.equal(op, pending); return { ...op, state: "completed" }; } }, { workspaces: [] });
  await f.press(/^管理$/); await f.press(/^核对原操作$/);
  assert.match(f.draw().text, /移除已完成/);
  assert.deepEqual(f.writes, []);
  const g = await fixture();
  await g.press(/^管理$/); await g.press(/^管理，官网改版，Mac · a/); await g.press(/^从此电脑移除工作区$/);
  const old = g.draw().find(/^确认移除登记$/);
  g.background(); old.onPress(); await setImmediate();
  assert.deepEqual(g.writes, []);
  const info = await g.manager.get("a"), plan = await g.manager.preview("a", false);
  for (const change of [{ complete: false }, { eligible: 0 }, { expiresAt: Date.now() }, { workspaceId: "b" }, { previewId: undefined },
    { revision: "changed" }, { unarchived: 127 }]) {
    assert.equal(management.archiveReady(info, { ...plan, ...change }, Date.now()), false);
  }
});
