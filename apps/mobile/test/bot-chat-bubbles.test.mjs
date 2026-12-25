import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";
import { encodeQuotes } from "../src/chat/quote-cards.ts";

const bubbleUrl = new URL("../src/ui/codex/ChatBubbles.tsx", import.meta.url).href;
const prefix = "bot-bubble-test:";
const stubs = {
  react: "export const useState = value => [value, () => {}];",
  "react/jsx-runtime": "export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
  "react-native": "export const View = 'View', Text = 'Text', Pressable = 'Pressable';",
  "./ChatRows.tsx": "export const BubbleAction = 'BubbleAction', MessageTime = 'MessageTime';",
  "./MarkdownBlock.tsx": "export const MarkdownBlock = 'MarkdownBlock';",
  "./ParagraphActions.tsx": "export const ParagraphActions = 'ParagraphActions';",
  "./QuoteCards.tsx": "export const QuoteCards = 'QuoteCards';",
  "./icons.tsx": "export const FileIcon = 'FileIcon', GalleryIcon = 'GalleryIcon';",
  "./session-progress.ts": "export const formatByteSize = n => `${n} B`;",
  "./Primitives.tsx": "export const text = (fontSize, style) => ({ fontSize, ...style });",
  "./tokens.ts": `export const metrics = { space: { xs: 4, sm: 8, md: 12, xl: 20 } };
    export const useCodexColors = () => ({ bubblePeer: 'gray', bubbleMember: 'blue', bubbleSelf: '#282d43', bubbleSelfInk: '#fff' });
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

test("private user messages separate quotes from plain body while group text stays literal", () => {
  const quotes = [{ kind: "assistant", text: "*引用*" }];
  const content = encodeQuotes("*提问*", quotes);
  const user = { role: "user", avatar: null, time: 1, content };
  const [bubble] = ChatBubbleRow({ ...user, privateChat: true }).props.children;
  const children = bubble.props.children.flat().filter(Boolean);
  const cards = children.find(c => c?.type === "QuoteCards");
  const actions = children.find(c => c?.type === "ParagraphActions");
  assert.deepEqual(cards.props.quotes, quotes);
  assert.equal(actions.props.plain, true);
  assert.equal(actions.props.text, "*提问*");
  const [group] = ChatBubbleRow(user).props.children;
  const groupChildren = group.props.children.flat().filter(Boolean);
  assert.equal(groupChildren[0].props.content, content);
});

test("T19 private user bubble strips internal [Attachment: ...] marker and renders clean image attachment chip", () => {
  const raw = "这不是批准了吗\n\n[Attachment: 1000038306.jpg (image/jpeg, 96422 bytes, id=att_AMwJFKF0uiMdrfF2)]";
  const [bubble] = ChatBubbleRow({ role: "user", avatar: null, time: 1, content: raw, privateChat: true }).props.children;
  const flat = bubble.props.children.flat().filter(Boolean);
  const actions = flat.find(c => c?.type === "ParagraphActions");
  assert.equal(actions.props.text, "这不是批准了吗");
  assert.doesNotMatch(JSON.stringify(actions), /\[Attachment:/);
  const chip = flat.find(c => c?.type === "View" && Array.isArray(c.props?.children) && c.props.children.some(x => x?.type === "GalleryIcon"));
  assert.ok(chip, "expected an image attachment chip with GalleryIcon");
  assert.match(JSON.stringify(chip), /1000038306\.jpg/);
});

test("private assistant exposes separate selected text and whole-answer actions", () => {
  const results = [];
  const response = ChatBubbleRow({ ...assistant, content: "段一\n段二", privateChat: true,
    onCopyText: text => results.push(text), onQuote: text => results.push(text) });
  const menu = response.props.children.find(c => c?.type === "ParagraphActions");
  menu.props.onQuote("段二");
  response.props.footer.props.children[0].props.onPress();
  assert.deepEqual(results, ["段二", "段一\n段二"]);
});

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
