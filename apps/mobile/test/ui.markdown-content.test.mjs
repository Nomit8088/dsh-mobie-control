/** Exercise the actual TSX element tree with native host primitives stubbed. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";

const root = new URL("../src/ui/codex/", import.meta.url);
const componentUrl = new URL("MarkdownContent.tsx", root).href;
const primitivesUrl = new URL("Primitives.tsx", root).href;
const stubUrl = "markdown-test:native";
const state = { colors: codexColors("dark"), opened: [], reject: false };
globalThis.__markdownNativeTest = state;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === componentUrl || context.parentURL === primitivesUrl) {
      if (specifier === "react-native" || specifier === "./tokens.ts" || specifier === "react") return { url: stubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return {
      format: "module", shortCircuit: true,
      source: `export const View = "View", Text = "Text", ScrollView = "ScrollView", Pressable = "Pressable";
        export const Linking = { openURL(url) { const state = globalThis.__markdownNativeTest; state.opened.push(url); return state.reject ? Promise.reject(new Error("No handler")) : Promise.resolve(); } };
        export const useMemo = (callback) => callback();
        export const useCodexColors = () => globalThis.__markdownNativeTest.colors;
        export { metrics } from ${JSON.stringify(new URL("palette.ts", root).href)};`,
    };
    if (url === componentUrl || url === primitivesUrl) {
      return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true } }).outputText };
    }
    return next(url, context);
  },
});
const { MarkdownContent } = await import(componentUrl);
// All imports are resolved now; avoid affecting other test module loading.
hooks.deregister();

function elements(tree) {
  if (tree == null || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(elements);
  return [tree, ...elements(tree.props?.children)];
}
function visible(tree) {
  if (tree == null || typeof tree === "boolean") return "";
  if (typeof tree !== "object") return String(tree);
  if (Array.isArray(tree)) return tree.map(visible).join("");
  return visible(tree.props?.children);
}
function styles(element) {
  return Object.assign({}, ...[element.props.style].flat(Infinity).filter(Boolean));
}

test("MarkdownContent renders formatted native text and safe pressable links", async () => {
  state.opened.length = 0;
  const tree = MarkdownContent({ content: "# Hello **world**\n\n*italic* ~~old~~ `x` [docs](https://example.com) [local](/tmp/a) [bad](javascript:alert(1))" });
  const nodes = elements(tree);
  assert.equal(tree.type, "View");
  assert.equal(nodes.filter((node) => node.props.accessibilityRole === "header").length, 1);
  assert.ok(nodes.some((node) => styles(node).fontWeight === "700" && visible(node) === "world"));
  assert.ok(nodes.some((node) => styles(node).fontStyle === "italic" && visible(node) === "italic"));
  assert.ok(nodes.some((node) => styles(node).textDecorationLine === "line-through" && visible(node) === "old"));
  assert.ok(nodes.some((node) => styles(node).fontFamily === "monospace" && visible(node) === "x"));
  const links = nodes.filter((node) => node.props.accessibilityRole === "link");
  assert.equal(links.length, 1);
  links[0].props.onPress();
  await Promise.resolve();
  assert.deepEqual(state.opened, ["https://example.com"]);
  for (const label of ["local", "bad"]) {
    const node = nodes.find((node) => node.type === "Text" && visible(node) === label);
    assert.equal(node.props.onPress, undefined);
    assert.equal(node.props.accessibilityRole, undefined);
  }
  state.reject = true;
  links[0].props.onPress();
  await Promise.resolve();
  state.reject = false;
});

test("code has capped vertical scrolling and horizontal scrolling, including streaming fences", () => {
  for (const suffix of ["", "\n```\n\nDone"]) {
    const tree = MarkdownContent({ content: "```ts\nconst answer = 42;" + suffix });
    const nodes = elements(tree);
    const vertical = nodes.find((node) => node.type === "ScrollView" && !node.props.horizontal);
    assert.equal(styles(vertical).maxHeight, 220);
    assert.equal(vertical.props.nestedScrollEnabled, true);
    const horizontal = elements(vertical).find((node) => node.type === "ScrollView" && node.props.horizontal);
    assert.equal(horizontal.props.nestedScrollEnabled, true);
    assert.equal(visible(horizontal), "const answer = 42;");
    assert.ok(nodes.some((node) => node.type === "Text" && visible(node) === "ts"));
  }
});

test("tables scroll horizontally and render aligned formatted cells", () => {
  const tree = MarkdownContent({ content: "| Name | Value |\n| --- | ---: |\n| **answer** | `42` |" });
  const horizontal = elements(tree).find((node) => node.type === "ScrollView");
  assert.equal(horizontal.props.horizontal, true);
  assert.equal(horizontal.props.nestedScrollEnabled, true);
  const cells = elements(horizontal).filter((node) => node.type === "Text" && ["Name", "Value", "answer", "42"].includes(visible(node)) && node.props.selectable);
  assert.equal(cells.length, 4);
  assert.equal(styles(cells[1]).textAlign, "right");
  assert.equal(styles(cells[3]).textAlign, "right");
});

test("lists and quotes render real children and every text node resolves theme ink", () => {
  for (const scheme of ["light", "dark"]) {
    state.colors = codexColors(scheme);
    const tree = MarkdownContent({ content: "> quote **bold**\n> - child\n\n2. *item*\n3. [x] done\n\n`code` [link](https://example.com)" });
    const nodes = elements(tree);
    assert.match(visible(tree), /quote bold•child2\.item☑done/);
    assert.ok(nodes.some((node) => styles(node).borderLeftWidth === 3));
    for (const node of nodes.filter((node) => node.type === "Text")) {
      assert.ok(Object.values(state.colors).includes(styles(node).color), `${scheme}: ${visible(node)}`);
    }
  }
  assert.equal(visible(MarkdownContent({ content: "" })), "");
});
