import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import * as logic from "../src/store/logic.ts";

function fixture(file) {
  const slots = [];
  let cursor;
  const jsx = (type, props) => ({ type, props });
  const noop = () => {};
  const stub = new Proxy({}, { get: (_, key) => key });
  const modules = {
    react: {
      useState(initial) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
        return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
      },
      useRef: value => slots[cursor++] ??= { current: value },
      useEffect: noop,
      useMemo(fn, deps) {
        const i = cursor++;
        if (!slots[i] || !deps.every((v, j) => v === slots[i].deps[j])) slots[i] = { deps, value: fn() };
        return slots[i].value;
      },
      useLayoutEffect(fn, deps) {
        const i = cursor++;
        if (slots[i] && deps.every((v, j) => slots[i].deps[j] === v)) return;
        slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() };
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "./Motion.tsx": { useHaptics: () => noop, RotatingChevron: "RotatingChevron" },
    "../../store/platform-outbox.ts": { OFFLINE_OUTBOX_LIMITS: { maxTextChars: 4000 } },
    "../../chat/approval-risk.ts": { classifyApprovalRisk: () => "high", REJECTION_REASON_PRESETS: [] },
    "../../store/logic.ts": logic,
    "tokens.ts": { metrics, useCodexColors: () => codexColors("dark"), useCodexFonts: () => metrics.font },
    "Primitives.tsx": { text: (fontSize, style) => ({ fontSize, ...style }), ActionButton: "ActionButton", Badge: "Badge" },
  };
  const { outputText } = ts.transpileModule(readFileSync(new URL(`../src/${file}.tsx`, import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  compileFunction(outputText, ["require", "exports"])(id => modules[id] ?? modules[id.split("/").at(-1)] ?? stub, exports);
  const all = node => [node, ...[node.props.children].flat(Infinity).filter(c => c && typeof c === "object").flatMap(all)];
  return (props, name = file.split("/").at(-1)) => {
    cursor = 0;
    const tree = all(exports[name](props));
    return {
      nodes: type => tree.filter(n => n.type === type).map(n => n.props),
      byLabel: label => tree.find(n => n.props.label === label || n.props.accessibilityLabel === label)?.props,
      text: tree.filter(n => n.type === "Text").map(n => [n.props.children].flat().join("")).join("\n"),
    };
  };
}

test("cached reads use a single progress track, while a cache miss uses the centered indicator only during a read", () => {
  const render = fixture("screens/platform-chat/SessionSync");
  let retries = 0, details = 0;
  const callbacks = { onRetry: () => retries++, onDetails: () => details++ };
  for (const status of ["syncing", "connecting"]) {
    const blank = render({ status, ...callbacks });
    assert.equal(blank.nodes("BusyIndicator").length, 1);
    assert.equal(blank.nodes("BusyIndicator")[0].sync, true);
    assert.equal(blank.nodes("IndeterminateBar").length, 0);
    assert.match(blank.text, /本机暂无可读记录/);
    assert.equal(blank.nodes("ScrollView")[0].contentContainerStyle.justifyContent, "center");
    blank.byLabel("查看连接详情").onPress();
    const cached = render({ status, cached: true, ...callbacks });
    assert.equal(cached.nodes("BusyIndicator").length, 0);
    assert.equal(cached.nodes("IndeterminateBar").length, 1);
    assert.match(cached.text, /以下是本机记录/);
    assert.equal(cached.byLabel("重试同步"), undefined);
  }
  for (const [status, message] of [["failed", "同步失败"], ["offline", "电脑已离线"], ["phoneOffline", "手机未联网"], ["disconnected", "实时更新已断开"]]) {
    for (const cached of [true, false]) {
      const ui = render({ status, cached, ...callbacks });
      assert.ok(ui.text.includes(message));
      assert.equal(ui.nodes("BusyIndicator").length + ui.nodes("IndeterminateBar").length, 0);
      (ui.byLabel("重试同步") ?? ui.byLabel("重新连接")).onPress();
      assert.doesNotMatch(ui.text, /KB|60 条/);
    }
  }
  assert.deepEqual([retries, details], [8, 2]);
  assert.match(render({ status: "syncing", context: "电脑", partial: true }, "SessionConnectionDetails").text, /48 KB/);
  const empty = render({ status: "empty", ...callbacks });
  assert.match(empty.text, /还没有消息/);
  assert.doesNotMatch(empty.text, /本机|离线/);
  assert.equal(empty.nodes("ActionButton").length + empty.nodes("BusyIndicator").length, 0);
  assert.doesNotMatch(render({ status: "empty", readOnly: true }).text, /发出第一条/);
});

test("local draft order uses measured rows and TalkBack, reconnect waits for one deliberate confirmation", () => {
  const render = fixture("ui/codex/OfflineOutboxBar");
  const [a, b, c] = ["甲", "乙", "丙"].map(text => ({ id: text, text }));
  const sent = [], moves = [];
  const props = { items: [a, b, c], mode: "offline", onConfirmSend: item => sent.push(item),
    onMove: (from, to) => { moves.push([from, to]); return true; } };
  const rows = render(props);
  rows.nodes("View").filter(n => n.onLayout).forEach((n, i) => n.onLayout({ nativeEvent: { layout: { y: i * 48, height: 48 } } }));
  const grip = rows.nodes("View").find(n => n.accessibilityRole === "adjustable");
  assert.deepEqual(grip.accessibilityActions.map(a => a.name), ["increment"]);
  grip.onAccessibilityAction({ nativeEvent: { actionName: "increment" } });
  grip.onResponderGrant({ nativeEvent: { pageY: 100 } });
  grip.onResponderRelease({ nativeEvent: { pageY: 195 } });
  assert.deepEqual(moves, [[a.id, b.id], [a.id, c.id]]);
  rows.byLabel("第 2 条，乙，查看").onPress();
  assert.equal(render(props).byLabel("确认发送"), undefined);
  props.mode = "confirm";
  props.canSend = true;
  const live = render(props);
  assert.deepEqual(sent, []);
  assert.equal(live.nodes("Text").find(n => n.selectable).children, b.text);
  live.byLabel("确认发送").onPress();
  assert.deepEqual(sent, [b]);
  assert.equal(render(props).nodes("CodexSheet")[0].visible, false);
  props.unknownIds = new Set([a.id]);
  render(props).byLabel("第 1 条，甲，待核实").onPress();
  assert.ok(render(props).byLabel("已核对，确认重发"));
  assert.equal(render({ ...props, items: [{ ...a, text: "更改" }, b, c] }).byLabel("已核对，确认重发").disabled, true);
  assert.deepEqual(sent, [b]);
});

test("a pending decision keeps its entered reason or answer visible without a false read-only prompt", () => {
  const approval = fixture("ui/codex/ApprovalRequestCard");
  const props = { toolName: "命令", answerable: true, confirming: false, canRejectWithReason: true, onConfirmChange() {}, onRejectWithReason() {} };
  approval(props).byLabel("拒绝并说明").onPress();
  approval(props).byLabel("拒绝原因").onChangeText("先核对路径");
  const waiting = { answerable: false, busy: true, statusLabel: "已排队" };
  const held = approval({ ...props, ...waiting });
  assert.match(held.text, /先核对路径/);
  assert.doesNotMatch(held.text, /仅可查看/);
  assert.ok(held.byLabel("已排队"));
  const question = fixture("ui/codex/QuestionRequestCard");
  const base = { pendingId: "q", questions: [{ id: "A", question: "选哪一版？" }], answerable: true };
  question(base).nodes("TextInput")[0].onChangeText("第一版");
  const later = question({ ...base, ...waiting });
  assert.equal(later.nodes("TextInput")[0].value, "第一版");
  assert.equal(later.nodes("TextInput")[0].editable, false);
  assert.doesNotMatch(later.text, /仅可查看/);
  assert.match(question({ ...base, answerable: false }).text, /仅可查看/);
});

test("shared question card retires old submit actions while retaining the draft across a busy interval", () => {
  const render = fixture("ui/codex/QuestionRequestCard"), sent = [];
  const props = { pendingId: "one", phase: "open", questions: [{ id: "A", question: "回答" }], answerable: true,
    onAnswer: answers => sent.push(answers[0].custom) };
  render(props).nodes("TextInput")[0].onChangeText("  内容  ");
  const old = render(props).byLabel("提交回答");
  const waiting = render({ ...props, busy: true });
  assert.equal(waiting.nodes("TextInput")[0].value, "  内容  ");
  old.onPress();
  const current = render(props).byLabel("提交回答");
  old.onPress();
  assert.deepEqual(sent, []);
  current.onPress();
  assert.deepEqual(sent, ["  内容  "]);
});
