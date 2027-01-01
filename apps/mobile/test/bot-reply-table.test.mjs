import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { planReply } from "../src/chat/bot-reply-plan.ts";
import * as markdown from "../src/ui/codex/markdown.ts";
import * as highlight from "../src/ui/codex/diff-highlight.ts";
import { metrics, scaledCodexFonts, codexColors } from "../src/ui/codex/palette.ts";

const jsx = (type, props, key) => ({ type, props, key });
const components = ["MarkdownScroll", "CodeBlock", "ReplyTable", "MarkdownBlock"].map(name => {
  const url = new URL(`../src/ui/codex/${name}.tsx`, import.meta.url);
  return [name, ts.transpileModule(readFileSync(url, "utf8"), { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText];
});
function all(tree, type) {
  if (Array.isArray(tree)) return tree.flatMap(child => all(child, type));
  if (!tree?.props) return [];
  return [...(tree.type === type ? [tree.props] : []), ...all(tree.props.children, type)];
}
function fixture() {
  const window = { width: 390, height: 844, fontScale: 1 }, shared = [], slots = [];
  let cursor, scale = 1;
  const react = {
    memo: f => f,
    useMemo(factory, deps) {
      const i = cursor++;
      if (!slots[i] || deps.some((v, j) => slots[i].deps[j] !== v)) slots[i] = { value: factory(), deps };
      return slots[i].value;
    },
    useRef: current => react.useMemo(() => ({ current }), []),
    useState(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof value === "function" ? value() : value;
      return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useEffect(effect, deps) {
      const i = cursor++;
      if (!slots[i] || deps.some((v, j) => slots[i].deps[j] !== v)) {
        slots[i]?.cleanup?.();
        slots[i] = { cleanup: effect(), deps };
      }
    },
  };
  const modules = { react, "react/jsx-runtime": { jsx, jsxs: jsx }, "./markdown.ts": markdown, "./icons.tsx": { CopyIcon: 'CopyIcon' },
    "./diff-highlight.ts": highlight,
    "../hooks/useScreenInsets.ts": { useScreenInsets: () => ({ bottom: 0 }), screenEdges: () => ({}) },
    "react-native": { View: "View", Text: "Text", Modal: "Modal", ScrollView: "ScrollView", Pressable: "Pressable",
      useWindowDimensions: () => window, Share: { share: async data => shared.push(data.message) } },
    "./tokens.ts": { metrics, useCodexColors: () => codexColors("dark"), useCodexFontScale: () => scale,
      useCodexFonts: () => scaledCodexFonts(scale) },
    "./Primitives.tsx": { text: (fontSize, style) => ({ fontSize, ...style }) } };
  for (const [name, source] of components) {
    const exports = {};
    runInNewContext(source, { exports, require: id => modules[id], setTimeout: () => 1, clearTimeout() {} });
    modules[`./${name}.tsx`] = exports;
  }
  function render(props) {
    cursor = 0;
    const tree = modules["./MarkdownBlock.tsx"].MarkdownBlock({ selectable: false, linksEnabled: false, ...props });
    const [child] = tree.props.children;
    return typeof child.type === "function" ? child.type(child.props) : child;
  }
  function preview(table) {
    const active = table.props.children.find(child => typeof child?.type === "function");
    const start = cursor;
    return () => { cursor = start; return active.type(active.props); };
  }
  return { render, window, shared, preview, setScale(value) { scale = value; } };
}
const layout = width => ({ nativeEvent: { layout: { width } } });
const probes = tree => all(tree, "Text").filter(t => t.onLayout);
const cells = tree => all(tree, "View").filter(v => typeof v.style?.width === "number" && v.style?.paddingHorizontal);
const widths = tree => cells(tree).map(v => v.style.width);
const displayed = item => typeof item === 'string' ? item : Array.isArray(item) ? item.map(displayed).join('') : displayed(item.props.children);
const sample = "|序号|工作区名称|\n|---:|:---|\n|1|`kingeye`|";
function renderTable(f, source = sample, partialRow = false) {
  const [node] = markdown.parseMarkdown(source);
  return f.render({ nodes: [{ ...node, partialRow }] });
}
function measure(render, width, values) {
  const box = all(render(), "View").find(v => v.onLayout);
  assert.ok(box, "表格应测量自身容器");
  box.onLayout(layout(width));
  const samples = probes(render());
  assert.equal(samples.length, values.length);
  samples.forEach((t, i) => t.onLayout(layout(values[i])));
  return render();
}

test("表格按表头与首行原生字形锁宽，后续长路径换行，读屏给出行号和列名", () => {
  const f = fixture();
  const tree = measure(() => renderTable(f), 358, [28, 70, 8, 53]);
  assert.deepEqual(widths(tree), [42, 316, 42, 316]);
  assert.equal(button(tree, "全屏查看表格"), undefined);
  assert.equal(typeof all(tree, "Text").find(n => n.accessibilityHint === "全屏查看表格").onPress, "function");
  assert.equal(probes(tree).length, 0);
  assert.equal(all(tree, "ScrollView").length, 0);
  const path = "/a/" + "任意路径_".repeat(50);
  const next = renderTable(f, `${sample}\n|99999999|${path}|`);
  assert.deepEqual(widths(next), [42, 316, 42, 316, 42, 316]);
  assert.equal(probes(next).length, 0);
  const value = all(next, "Text").find(t => t.accessibilityLabel?.includes(path));
  assert.match(value.accessibilityLabel, /第2行.*工作区名称/);
  assert.equal(value.numberOfLines, undefined);
  assert.equal(all(next, "Text").find(t => t.accessibilityLabel === "第1行，序号，1").style.textAlign, "right");
});

test("首行残片只预览，测量视图不参与点击和朗读，完整首行的实测值改变列宽", () => {
  const f = fixture();
  renderTable(f, sample, true).props.onLayout(layout(358));
  const preview = renderTable(f, sample, true);
  assert.equal(probes(preview).length, 0);
  assert.ok(all(preview, "Text").some(t => t.children.includes("1")));
  const tree = renderTable(f);
  const hidden = all(tree, "View").find(v => v.importantForAccessibility === "no-hide-descendants");
  assert.equal(hidden.pointerEvents, "none");
  assert.equal(probes(tree).length, 4);
  assert.ok(all(probes(tree)[3].children, "Text")[0].style.mono);
  const ready = measure(() => renderTable(f), 358, [31, 70, 42, 53]);
  assert.deepEqual(widths(ready), [56, 302, 56, 302]);
});

test("旋转、分屏和应用或系统字号变化重测，忽略过期回调，只有最小列宽超限才横滑", () => {
  const f = fixture(), render = () => renderTable(f);
  const old = render();
  old.props.onLayout(layout(358));
  const stale = probes(render());
  for (const width of [288, 328, 358, 380, 720]) {
    const tree = measure(render, width, [28, 70, 8, 53]);
    assert.deepEqual(widths(tree).slice(0, 2), [42, width - 42]);
  }
  stale.forEach(t => t.onLayout(layout(123)));
  assert.deepEqual(widths(render()).slice(0, 2), [42, 678]);
  f.window.width = 844;
  assert.equal(probes(render()).length, 4);
  for (const factor of [1.3, 2]) {
    f.window.fontScale = factor;
    const [probe] = probes(render());
    assert.equal(probe.style.fontSize, 13);
    assert.equal(probe.style.lineHeight, 23);
    assert.notEqual(probe.allowFontScaling, false);
    measure(render, 288, [28, 70, 8, 53].map(w => w * factor));
  }
  f.setScale(1.3);
  assert.equal(probes(render())[0].style.fontSize, 17);
  const narrow = measure(render, 110, [73, 182, 21, 138]);
  assert.ok(all(narrow, "ScrollView").some(v => v.horizontal && v.nestedScrollEnabled));
  assert.ok(widths(narrow)[0] + widths(narrow)[1] > 108);
});

test("长表分批展开，旧 source 保留原列宽", () => {
  const f = fixture(), source = sample + "\n|2|数据|".repeat(499);
  const render = () => renderTable(f, source);
  const ready = measure(render, 358, [28, 70, 8, 53]);
  const count = cells(ready).length;
  assert.ok(count < 1002);
  all(ready, "Pressable")[0].onPress();
  assert.ok(cells(render()).length > count);
  const legacy = fixture().render({ source: sample });
  assert.ok(all(legacy, "View").some(v => v.style?.width === 168));
});

const touch = (...coords) => ({ nativeEvent: { touches: coords.map(([pageX, pageY]) => ({ pageX, pageY })) } });
const area = tree => all(tree, "View").find(v => v.onResponderStart);
const button = (tree, name) => all(tree, "Pressable").find(p => p.accessibilityLabel === name);

test("长表格与代码接管双向拖动，边界处不让渡手势，短内容保留外层滚动", () => {
  for (const source of [sample, "```js\nconst msg = 1;\n``` "]) {
    const f = fixture(), render = () => f.render({ source });
    const short = render();
    assert.equal(area(short).onStartShouldSetResponder(), false);
    const content = all(short, "ScrollView").find(v => v.onContentSizeChange);
    if (content) content.onContentSizeChange(500, 600);
    else all(short, "View").filter(v => v.onLayout).at(-1).onLayout({ nativeEvent: { layout: { width: 500, height: 600 } } });
    const long = render(), region = area(long), [vertical, horizontal] = all(long, "ScrollView");
    assert.equal(region.onStartShouldSetResponder(), true);
    assert.equal(region.onResponderGrant(), true);
    region.onLayout({ nativeEvent: { layout: { width: 320, height: 180 } } });
    const x = [], y = [];
    horizontal.ref.current = { scrollTo: p => x.push(p.x) };
    vertical.ref.current = { scrollTo: p => y.push(p.y) };
    region.onResponderStart(touch([200, 550]));
    region.onResponderMove(touch([0, 0]));
    region.onResponderMove(touch([-30, -10]));
    assert.equal(region.onResponderTerminationRequest(), false);
    region.onResponderMove(touch([200, 550]));
    assert.deepEqual(x, [180, 180, 0]);
    assert.deepEqual(y, [420, 420, 0]);
  }
});

test("表格预览独立捏合缩放、复原、适宽，复制未展开的 Markdown 原文后返回", async () => {
  const f = fixture(), copied = [];
  const source = sample.replaceAll("\n", "\r\n") + "\r\n|2|**说明** 丨 \\| |".repeat(60);
  const render = () => f.render({ source, onCopyCode: value => copied.push(value) });
  button(render(), "全屏查看表格").onPress();
  const preview = f.preview(render());
  area(preview()).onLayout({ nativeEvent: { layout: { width: 252, height: 500 } } });
  const ready = preview(), region = area(ready);
  assert.equal(widths(ready)[0], 126);
  region.onResponderStart(touch([0, 0], [50, 0]));
  region.onResponderMove(touch([0, 0], [100, 0]));
  assert.equal(widths(preview())[0], 252);
  button(preview(), "恢复原始大小").onPress();
  assert.equal(widths(preview())[0], 168);
  button(preview(), "适应宽度").onPress();
  assert.equal(widths(preview())[0], 126);
  await button(preview(), "复制原始 Markdown 表格").onPress();
  assert.deepEqual(copied, [source]);
  all(preview(), "Modal")[0].onRequestClose();
  assert.equal(render().props.children.some(child => typeof child?.type === "function"), false);
});

test("多列乱序回调只收一次，短状态和数字收紧，空间不足时优先名称", () => {
  const f = fixture();
  const render = () => renderTable(f, "|序号|名称|备注|状态|\n|---|---|---|---|\n|3|**工作区**|附注|在线|");
  render().props.onLayout(layout(358));
  const samples = probes(render());
  const measured = [28, 28, 28, 28, 8, 190, 190, 28];
  for (const i of [2, 3, 3, 5, 6, 0, 7, 4]) samples[i].onLayout(layout(measured[i]));
  assert.equal(probes(render()).length, 8);
  samples[1].onLayout(layout(28));
  const [idx, name, note, state] = widths(render());
  assert.equal(idx + name + note + state, 358);
  assert.deepEqual([idx, state], [40, 40]);
  assert.deepEqual([name, note], [204, 74]);
});

test("窄屏大字的多列表头和首行残片不挤扁，首行就绪前仅表内横滑", () => {
  const f = fixture();
  f.window.fontScale = 2;
  const header = "|序号|名称|状态|备注|工作区|路径|\n|---|---|---|---|---|---|";
  renderTable(f, header).props.onLayout(layout(288));
  for (const body of ["", "\n|1|项目"]) {
    const tree = renderTable(f, header + body, !!body);
    assert.equal(probes(tree).length, 0);
    assert.equal(cells(tree).length, body ? 12 : 6);
    assert.ok(widths(tree).every(w => w >= 2 * 13 * 2 + 14));
    assert.ok(all(tree, "ScrollView").some(v => v.horizontal && v.nestedScrollEnabled));
  }
});

test("私聊 2000 行代码首屏限行、逐批展开，复制分享始终取完整代码，旧布局不变", async () => {
  const f = fixture(), copied = [];
  const lines = Array.from({ length: 2000 }, (_, i) => `行${i}🐋  `);
  const raw = lines.join("\r\n"), source = "```ts\r\n" + raw + "\r\n```";
  const nodes = planReply({ text: source, scope: "a", sourceRevision: 1, messageId: "m" }).parts[0].nodes;
  const render = () => f.render({ nodes });
  const visible = tree => displayed(all(tree, "Text").find(t => t.style.mono).children);
  assert.equal(visible(render()).split("\r\n").length, 100);
  await all(render(), "Pressable")[0].onPress();
  assert.deepEqual(f.shared, [raw]);
  const copy = f.render({ nodes, onCopyCode: async code => copied.push(code) });
  await all(copy, "Pressable")[0].onPress();
  assert.deepEqual(copied, [raw]);
  for (let n = 200; n <= 2000; n += 100) {
    const expand = all(render(), "Pressable")[1];
    assert.equal(expand.accessibilityRole, "button");
    expand.onPress();
    assert.equal(visible(render()), lines.slice(0, n).join("\r\n"));
  }
  assert.equal(all(render(), "Pressable").length, 1);
  const old = fixture().render({ source });
  assert.equal(visible(old), raw);
  assert.equal(all(old, "Pressable").length, 1);
});

for (const mode of ["两段", "逐字", "随机"]) test(`B6 ${mode}围栏流中、同文终帧、静态历史的真实 TSX 展示、复制和主动分享`, async () => {
  const f = fixture();
  let seed = 7;
  for (const marker of ["~~~", "```"]) for (const count of [2, 0, 1, 3]) for (const newline of ["\n", "\r\n", "\r"]) {
    const indent = " ".repeat(count);
    for (const body of [["a", "b"], ["🐋  ", "", "b\t", ""]]) {
      const before = [marker + "js", ...body, ""].map(line => indent + line).join(newline);
      const text = before + marker;
      const source = { text, scope: "b6", turnId: "turn", sourceRevision: text.length };
      let previous;
      for (let i = 0; i < text.length;) {
        seed = Math.imul(seed, 1664525) + 1013904223 >>> 0;
        i += mode === "两段" ? (i ? marker.length : before.length) : mode === "逐字" ? 1 : 1 + seed % 5;
        previous = planReply({ ...source, text: text.slice(0, i), sourceRevision: i }, previous, "append");
      }
      const values = [];
      const expected = body.join(newline);
      const rewrite = { ...source, text: before + "改写🐋\t" + newline + marker };
      for (const plan of [previous, planReply(source, previous, "final"), planReply(source),
        planReply({ ...source, text: before }, undefined, "append"), planReply(rewrite, previous, "final")]) {
        const nodes = plan.parts[0].nodes, copied = [];
        const tree = f.render({ nodes, onCopyCode: async code => copied.push(code) });
        const display = displayed(all(tree, "Text").find(t => t.style.mono).children);
        await all(tree, "Pressable")[0].onPress();
        const [share] = all(f.render({ nodes }), "Pressable");
        assert.equal(share.accessibilityLabel, "分享代码");
        assert.deepEqual(f.shared, []);
        await share.onPress();
        values.push([nodes[0].rawContent, display, ...copied, f.shared.pop()]);
      }
      const open = expected + newline;
      assert.deepEqual(values, [expected, expected, expected, open, open + "改写🐋\t"].map(value => Array(4).fill(value)), JSON.stringify(text));
      assert.deepEqual(planReply({ ...source, text: "" }, previous, "final").parts, []);
    }
  }
});

test("V3 CSS 高亮保留完整字符和可复制的原始代码", async () => {
  const f = fixture(), copied = [];
  assert.equal(highlight.fencedCodeLanguage("Python"), "python");
  assert.equal(highlight.fencedCodeLanguage("ts"), "typescript");
  assert.equal(highlight.fencedCodeLanguage("constructor"), null);
  const raw = "@media (max-width: 360px) {\n  .links { display: none; }\n}";
  const nodes = markdown.parseMarkdown("```css\n" + raw + "\n```");
  const tree = f.render({ nodes, onCopyCode: value => copied.push(value) });
  const spans = all(tree, "Text");
  assert.equal(displayed(spans.find(t => t.style.mono).children), raw);
  assert.ok(spans.some(t => t.style.color === codexColors('dark').v2Green));
  assert.ok(spans.some(t => t.style.color === codexColors('dark').replyActionInk));
  await button(tree, '复制代码').onPress();
  assert.deepEqual(copied, [raw]);
});

test("旧复制迟到成功不能覆盖最近拒绝或其他代码内容", async () => {
  const f = fixture(), pending = Promise.withResolvers();
  const button = (code, onCopyCode) => all(f.render({ source: "```\n" + code + "\n```", onCopyCode }), "Pressable")[0];
  const first = button("a", () => pending.promise).onPress();
  await button("a", async () => { throw Error(); }).onPress();
  pending.resolve();
  await first;
  assert.equal(button("a", async () => {}).accessibilityLabel, "复制代码");
  await button("a", async () => false).onPress();
  assert.equal(button("a", async () => {}).accessibilityLabel, "复制代码");
  await button("a", async () => {}).onPress();
  assert.equal(button("b", async () => {}).accessibilityLabel, "复制代码");
  assert.deepEqual(f.shared, []);
});

for (const legacy of [true, false]) test(`${legacy ? "旧入口" : "私聊组"}代码只在点击后分享，精确保留 CRLF、空行与尾空白`, async () => {
  const f = fixture(), raw = "  甲  \r\n\t乙🐋 \r\n", source = "```ts\r\n" + raw + "\r\n```";
  const props = legacy ? { source } : { nodes: planReply({ text: source, scope: "a", sourceRevision: 1, messageId: "m" }).parts[0].nodes };
  const tree = f.render(props), [share] = all(tree, "Pressable");
  assert.deepEqual(f.shared, []);
  assert.equal(share.accessibilityLabel, "分享代码");
  assert.ok(all(tree, "ScrollView").some(v => v.horizontal));
  assert.equal(all(tree, "Text")[0].children, "ts");
  await share.onPress();
  assert.deepEqual(f.shared, [raw]);
  const copied = [];
  const button = () => all(f.render({ ...props, onCopyCode: async value => { copied.push(value); if (copied.length > 1) throw Error(); } }), "Pressable")[0];
  await button().onPress();
  assert.equal(button().accessibilityLabel, "已复制代码");
  await button().onPress();
  assert.equal(button().accessibilityLabel, "复制代码");
  assert.deepEqual(copied, [raw, raw]);
  assert.deepEqual(f.shared, [raw]);
});
