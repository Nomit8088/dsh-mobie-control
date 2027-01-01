import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import ts from "typescript";

const target = new URL("../src/ui/codex/QuoteCards.tsx", import.meta.url).href;
const mocks = {
  react: "export const useState = () => [globalThis.quoteOpen, value => globalThis.quoteOpen = value]",
  "react/jsx-runtime": "export const Fragment=Symbol(), jsx=(type,props)=>({type,props}), jsxs=jsx",
  "react-native": 'export const View="View", Text="Text", Pressable="Pressable"',
  "./Sheet.tsx": 'export const CodexSheet="Sheet"',
  "./icons.tsx": 'export const CloseIcon="Close", ChevronRightIcon="Chevron", QuoteIcon="Quote"',
  "./Primitives.tsx": "export const text=()=>({})",
  "./tokens.ts": "export const metrics={space:{},radius:{}}, useCodexColors=()=>({}), useCodexFonts=()=>({})",
};
const hooks = registerHooks({
  resolve(name, context, next) {
    return context.parentURL === target && Object.hasOwn(mocks, name)
      ? { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(mocks[name])}` } : next(name, context);
  },
  load(url, context, next) {
    if (url !== target) return next(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    return { format: "module", shortCircuit: true, source };
  },
});
const { QuoteCards } = await import(target);
hooks.deregister();

function nodes(element) {
  if (typeof element?.type === "function") return nodes(element.type(element.props));
  return [element, ...[element?.props?.children].flat(Infinity).filter(Boolean).flatMap(nodes)];
}

test("multi-quote preview expands, removes by original index and closes without modifying sent messages", () => {
  const quotes = [{ kind: "user", text: "  本人\n" }, { kind: "assistant", text: "回复", truncated: true }];
  const removed = [];
  const render = (onRemove = i => removed.push(i)) => nodes(QuoteCards({ quotes, onRemove }));
  assert.equal(QuoteCards({ quotes: [] }), null);
  const collapsed = render();
  assert.ok(collapsed.includes("已引用 2 段"));
  assert.equal(collapsed.some(el => el.type === "Sheet"), false);
  collapsed.find(el => el.type === "Pressable").props.onPress();
  const opened = render();
  assert.ok(opened.includes(quotes[0].text));
  assert.ok(opened.includes("助手 · 已截断"));
  opened.find(el => el.props?.accessibilityLabel === "删除第 2 段引用").props.onPress();
  assert.deepEqual(removed, [1]);
  assert.equal(render(null).some(el => el.type === "Close"), false);
  opened.find(el => el.type === "Sheet").props.onClose();
  quotes.pop();
  render().find(el => el.props?.accessibilityLabel === "删除第 1 段引用").props.onPress();
  assert.deepEqual(removed, [1, 0]);
});

test("单段草稿轻触定位原文，长按或原文不可用时只展开快照", () => {
  const quotes = [{ kind: "assistant", text: "原文快照" }];
  const jumps = [];
  const render = canLocate => nodes(QuoteCards({ quotes, compact: true, onRemove: () => {},
    onJump(index) { jumps.push(index); return canLocate; } }));
  const preview = tree => tree.find(el => el.type === "Pressable" && el.props.onLongPress).props;
  const sheet = () => render(true).find(el => el.type === "Sheet");
  assert.ok(render(true).some(el => el.type === "Quote"));
  preview(render(true)).onPress();
  assert.equal(sheet(), undefined);
  preview(render(true)).onLongPress();
  sheet().props.onClose();
  preview(render(false)).onPress();
  assert.deepEqual(jumps, [0, 0]);
  sheet().props.onClose();
});
