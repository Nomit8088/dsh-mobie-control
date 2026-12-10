import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";

const bubbleUrl = new URL("../src/ui/codex/ChatBubbles.tsx", import.meta.url).href;
const prefix = "bot-bubble-test:";
const stubs = {
  react: "export const useState = value => [value, () => {}];",
  "react/jsx-runtime": "export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
  "react-native": "export const View = 'View', Text = 'Text', Pressable = 'Pressable';",
  "./ChatRows.tsx": "export const BubbleAction = 'BubbleAction', MessageTime = 'MessageTime';",
  "./MarkdownBlock.tsx": "export const MarkdownBlock = 'MarkdownBlock';",
  "./Primitives.tsx": "export const text = (fontSize, style) => ({ fontSize, ...style });",
  "./tokens.ts": `export const metrics = { space: { xs: 4, sm: 8, md: 12, xl: 20 } };
    export const useCodexColors = () => ({ bubblePeer: 'gray', bubbleMember: 'blue' });
    export const useCodexFonts = () => ({ body: 15, small: 13, tiny: 12 });`,
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return context.parentURL === bubbleUrl && Object.hasOwn(stubs, specifier)
      ? { url: prefix + specifier, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: "module", source: stubs[url.slice(prefix.length)], shortCircuit: true };
    if (url !== bubbleUrl) return next(url, context);
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText };
  },
});
const { ChatBubbleRow, PeerBubbleFrame } = await import(bubbleUrl);
hooks.deregister();

const assistant = { role: "assistant", avatar: "avatar", time: 1 };

function bubbleWrapper(frame) {
  const [, column] = frame.props.children;
  return column.props.children[2];
}

test("empty Bot records omit the bubble, while a visible truncation notice keeps one", () => {
  for (const content of ["", " \n\t\u3000"]) {
    assert.equal(ChatBubbleRow({ ...assistant, content }), null);
  }
  const truncated = ChatBubbleRow({ ...assistant, content: "", truncated: true });
  assert.ok(truncated.props.children.some(child => child?.props.children === "内容过长 · 已截断"));
});

test("nested Markdown has a definite column width in history and during streaming", () => {
  const content = `- ${"长篇中文回复".repeat(75)}\n  - 子列表\n\n| 列 | 值 |\n| --- | --- |\n| 一 | 二 |`;
  for (const onCopyText of [undefined, () => {}]) {
    const reply = ChatBubbleRow({ ...assistant, content, onCopyText });
    const markdown = reply.props.children.find(child => child?.type === "MarkdownBlock");
    assert.equal(markdown.props.source, content);
    const wrapper = bubbleWrapper(PeerBubbleFrame(reply.props));
    const style = onCopyText ? wrapper.props.style({ pressed: false }) : wrapper.props.style;
    assert.equal(style.alignSelf, "stretch");
  }
  const streaming = bubbleWrapper(PeerBubbleFrame({ avatar: null, stretchBody: true, children: "正在组织回答…" }));
  assert.equal(streaming.props.style.alignSelf, "stretch");
  const member = ChatBubbleRow({ ...assistant, content: "收到", tone: "member", plain: true });
  const memberWrapper = bubbleWrapper(PeerBubbleFrame(member.props));
  assert.deepEqual(memberWrapper.props.style, { maxWidth: "100%" });
});
