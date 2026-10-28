/** Native task-card rendering and fold interactions, without an emulator. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";

const root = new URL("../src/ui/codex/", import.meta.url);
const componentUrl = new URL("SessionProgressCard.tsx", root).href;
const stubUrl = "session-progress-test:components";
globalThis.__progressHarness = { colors: codexColors("light"), expanded: undefined };
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === componentUrl && ["react", "react-native", "./tokens.ts", "./Primitives.tsx", "./icons.tsx"].includes(specifier)) {
      return { url: stubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      export const View="View",Text="Text",Pressable="Pressable",ScrollView="ScrollView",ChevronDownIcon="ChevronDownIcon";
      export const text=(size,{weight,...options})=>({fontSize:size,fontWeight:weight,...options});
      export const useCodexColors=()=>globalThis.__progressHarness.colors;
      export const useState=initial=>{
        const state=globalThis.__progressHarness;
        if(state.expanded===undefined) state.expanded=initial;
        return [state.expanded,value=>{state.expanded=typeof value==='function'?value(state.expanded):value;}];
      };
      export {metrics,SECTION_CARD_GAP,SECTION_CARD_INSET} from ${JSON.stringify(new URL("palette.ts", root).href)};
    ` };
    if (url === componentUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
    return next(url, context);
  },
});
const { SessionProgressCard } = await import(componentUrl);
hooks.deregister();

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function visible(tree) {
  if (tree == null || typeof tree === "boolean") return "";
  if (Array.isArray(tree)) return tree.map(visible).join("");
  if (typeof tree !== "object") return String(tree);
  return visible(tree.props?.children);
}
const tasks = [
  { content: "运行 App 类型检查、队列回归及完整测试", status: "completed" },
  { content: "完成 Android JS 导出、文档检查和差异审阅", status: "completed" },
];
const render = (todos = tasks) => SessionProgressCard({ todos });
const header = tree => nodes(tree).find(node => node.type === "Pressable");
const rows = tree => nodes(tree).filter(node => node.props?.accessibilityRole === "text");
function reset(scheme = "light") {
  globalThis.__progressHarness = { colors: codexColors(scheme), expanded: undefined };
}

test("completed tasks start collapsed and can be opened with green dots and full text in both themes", () => {
  for (const theme of ["light", "dark"]) {
    reset(theme);
    let tree = render();
    assert.equal(header(tree).props.accessibilityState.expanded, false);
    assert.equal(rows(tree).length, 0);
    header(tree).props.onPress();
    tree = render();
    assert.equal(header(tree).props.accessibilityState.expanded, true);
    assert.match(visible(tree), /任务2 已完成/);
    assert.equal(rows(tree).length, 2);
    assert.deepEqual(rows(tree).map(node => node.props.accessibilityLabel), tasks.map(item => `已完成：${item.content}`));
    assert.equal(tree.props.style.backgroundColor, codexColors(theme).bgSection);
    for (const row of rows(tree)) {
      const dot = nodes(row).find(node => node.props?.style?.width === 6);
      assert.equal(dot.props.style.backgroundColor, codexColors(theme).online);
      const content = nodes(row).find(node => node.type === "Text");
      assert.equal(content.props.numberOfLines, undefined);
      assert.equal(content.props.style.textDecorationLine, undefined);
    }
    assert.equal(nodes(tree).filter(node => node.type === "ChevronDownIcon").length, 1);
    assert.ok(header(tree).props.style({ pressed: false }).minHeight >= 44);
  }
});

test("header taps collapse and reopen the list while keeping its progress count", () => {
  reset();
  const activeTasks = [tasks[0], { content: "正在验证", status: "in_progress" }];
  let tree = render(activeTasks);
  header(tree).props.onPress();
  tree = render(activeTasks);
  assert.equal(header(tree).props.accessibilityState.expanded, false);
  assert.equal(rows(tree).length, 0);
  assert.equal(nodes(tree).some(node => node.type === "ScrollView"), false);
  assert.match(visible(tree), /1 已完成 · 1 进行中/);
  assert.doesNotMatch(visible(tree), /运行 App/);
  header(tree).props.onPress();
  tree = render(activeTasks);
  assert.equal(rows(tree).length, 2);
  assert.equal(header(tree).props.accessibilityState.expanded, true);
});

test("live updates preserve collapsed state and count only statuses actually supplied by the host", () => {
  reset();
  const initial = [tasks[0], { content: "正在验证", status: "in_progress" }];
  header(render(initial)).props.onPress();
  const mixed = [tasks[0], { content: "正在验证", status: "in_progress" }, { content: "等待发布", status: "pending" }, { content: "新宿主状态", status: "future" }];
  let tree = render(mixed);
  assert.equal(header(tree).props.accessibilityState.expanded, false);
  assert.match(visible(tree), /1 已完成 · 1 进行中 · 1 待处理 · 1 状态未知/);
  header(tree).props.onPress();
  tree = render(mixed);
  assert.deepEqual(rows(tree).map(node => node.props.accessibilityLabel.split("：")[0]), ["已完成", "进行中", "待处理", "状态未知"]);
  const dots = rows(tree).map(row => nodes(row).find(node => node.props?.style?.width === 6));
  assert.equal(dots[1].props.style.backgroundColor, codexColors("light").warn);
  assert.equal(dots[2].props.style.borderWidth, 1);
  assert.equal(dots[3].props.style.backgroundColor, "transparent");
});

test("completion collapses automatically until the user chooses a fold state", () => {
  reset();
  const active = [tasks[0], { ...tasks[1], status: "in_progress" }];
  assert.equal(header(render(active)).props.accessibilityState.expanded, true);
  assert.equal(header(render(tasks)).props.accessibilityState.expanded, false);
  header(render(tasks)).props.onPress();
  assert.equal(header(render(active)).props.accessibilityState.expanded, true);
  assert.equal(header(render(tasks)).props.accessibilityState.expanded, true);
});

test("empty task projections hide the card independently of the goal surface", () => {
  reset();
  assert.equal(render(null), null);
  assert.equal(render([]), null);
});

test("a long list scrolls within the card without truncating multi-line task content", () => {
  reset();
  const content = "第一行任务\n第二行说明";
  const tree = render(Array.from({ length: 30 }, () => ({ content, status: "pending" })));
  const scroll = nodes(tree).find(node => node.type === "ScrollView");
  assert.equal(scroll.props.style.maxHeight, 160);
  assert.equal(scroll.props.nestedScrollEnabled, true);
  assert.equal(rows(tree).length, 30);
  assert.match(visible(tree), /第一行任务\n第二行说明/);
});
