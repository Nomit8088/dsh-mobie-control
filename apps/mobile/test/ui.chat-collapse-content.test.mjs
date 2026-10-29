/** Check the actual native component trees and callbacks without an emulator. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";

const root = new URL("../src/ui/codex/", import.meta.url);
const componentUrl = new URL("ChatMessageViews.tsx", root).href;
const stubUrl = "chat-collapse-test:components";
globalThis.__chatCollapseColors = codexColors("dark");
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === componentUrl && ["react", "react-native", "../brand/WhaleAvatar.tsx", "./Sheet.tsx", "./icons.tsx", "./Primitives.tsx", "./tokens.ts", "./MarkdownContent.tsx", "./MessageAttachments.tsx"].includes(specifier)) {
      return { url: stubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      export const View = "View", Text = "Text", ScrollView = "ScrollView", Pressable = "Pressable";
      export const Animated = { Text: "Animated.Text" }, Easing = {};
      export const useEffect = () => {}, useRef = value => ({ current: value });
      export const ReplySignature = "ReplySignature", CodexSheet = "CodexSheet";
      export const ChevronRightIcon = "ChevronRightIcon", FileIcon = "FileIcon", GalleryIcon = "GalleryIcon", GearIcon = "GearIcon", StopIcon = "StopIcon";
      export const ActionButton = "ActionButton", Badge = "Badge", Card = "Card", MarkdownContent = "MarkdownContent", MessageAttachments = "MessageAttachments";
      export const text = (size, {weight, mono, ...rest}) => ({fontSize: size, fontWeight: weight, fontFamily: mono ? "monospace" : undefined, ...rest});
      export const useCodexColors = () => globalThis.__chatCollapseColors;
      export const useState = () => { throw new Error("Controlled folds must not hold hidden local state"); };
      export { metrics } from ${JSON.stringify(new URL("palette.ts", root).href)};
    ` };
    if (url === componentUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true } }).outputText };
    return next(url, context);
  },
});
const { CompactionNotice, ToolCallGroup, ToolCallPill, AssistantBubble, StreamingBubble } = await import(componentUrl);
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
const items = [
  { kind: "tool", id: "a", seq: 1, callId: "a", toolName: "read", status: "done" },
  { kind: "tool", id: "b", seq: 2, callId: "b", toolName: "grep", status: "error" },
  { kind: "tool", id: "c", seq: 3, callId: "c", toolName: "pwsh", status: "running" },
];

test("tool run starts collapsed, exposes errors/running work, expands each original call and collapses again", () => {
  let expanded = false;
  let opened;
  const props = { items, onToggle: () => { expanded = !expanded; }, onOpenTool: (item) => { opened = item; } };
  const render = () => ToolCallGroup({ ...props, expanded });
  let tree = render();
  let header = nodes(tree).find((node) => node.type === "Pressable");
  assert.equal(header.props.accessibilityState.expanded, false);
  assert.match(visible(tree), /工具调用 · 3 次/);
  assert.match(visible(tree), /1 项执行中.*1 项失败.*1 项完成/);
  assert.equal(nodes(tree).filter((node) => node.type === ToolCallPill).length, 0);
  header.props.onPress();
  tree = render();
  const children = nodes(tree).filter((node) => node.type === ToolCallPill);
  assert.deepEqual(children.map((node) => node.props.item.id), ["a", "b", "c"]);
  const pill = ToolCallPill(children[1].props);
  pill.props.onPress();
  assert.equal(opened, items[1]);
  header = nodes(tree).find((node) => node.type === "Pressable");
  assert.equal(header.props.accessibilityState.expanded, true);
  header.props.onPress();
  assert.equal(nodes(render()).filter((node) => node.type === ToolCallPill).length, 0);
});

test("compact mounts no summary until expanded, preserves Markdown and truncation, and can collapse", () => {
  for (const scheme of ["dark", "light"]) {
    globalThis.__chatCollapseColors = codexColors(scheme);
    let expanded = false;
    const props = { content: "## Summary\n\n**full details**", stats: { recordCount: 164, tokenCount: 122634 }, truncated: true, onToggle: () => { expanded = !expanded; } };
    const render = () => CompactionNotice({ ...props, expanded });
    let tree = render();
    assert.match(visible(tree), /compact · 已压缩 164 条历史记录（约 122634 tokens）/);
    assert.equal(nodes(tree).filter((node) => node.type === "MarkdownContent").length, 0);
    nodes(tree).find((node) => node.type === "Pressable").props.onPress();
    tree = render();
    assert.equal(nodes(tree).find((node) => node.type === "MarkdownContent").props.content, props.content);
    assert.equal(nodes(tree).find((node) => node.type === "ScrollView").props.style.maxHeight, 360);
    assert.match(visible(tree), /内容过长 · 已截断/);
    nodes(tree).find((node) => node.type === "Pressable").props.onPress();
    assert.equal(nodes(render()).filter((node) => node.type === "MarkdownContent").length, 0);
  }
});

test("durable and streaming assistant bubbles share the Markdown renderer", () => {
  const content = "## Reply\n\n| Name | Status |\n| --- | --- |\n| **mobile** | yes |";
  for (const tree of [AssistantBubble({ text: content }), StreamingBubble({ text: content, onStop() {} })]) {
    const markdown = nodes(tree).filter((node) => node.type === "MarkdownContent");
    assert.equal(markdown.length, 1);
    assert.equal(markdown[0].props.content, content);
  }
});
