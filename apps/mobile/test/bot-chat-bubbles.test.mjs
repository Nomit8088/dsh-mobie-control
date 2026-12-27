import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";
import { encodeQuotes } from "../src/chat/quote-cards.ts";
import { codexColors } from "../src/ui/codex/palette.ts";

const bubbleUrl = new URL("../src/ui/codex/ChatBubbles.tsx", import.meta.url).href;
const rowsUrl = new URL("./ChatRows.tsx", bubbleUrl).href;
const modules = new Set([bubbleUrl, rowsUrl]);
const prefix = "bot-bubble-test:";
const stubs = {
  react: "export const useState = value => [value, () => {}], useEffect = () => {}, useRef = current => ({current});",
  "react/jsx-runtime": "export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
  "react-native": "export const View = 'View', Text = 'Text', Pressable = 'Pressable', Animated = {}, Easing = {};",
  "./ChatEffects.tsx": "export const ChatReveal = 'ChatReveal';",
  "./Motion.tsx": "export const PulseView = 'PulseView', RotatingChevron = 'RotatingChevron';",
  "./FileTypeBadge.tsx": "export const CardIconTile = 'CardIconTile', FileTypeBadge = 'FileTypeBadge';",
  "./icons.tsx": "export const ChevronRightIcon = 'Chevron', CopyIcon = 'Copy', ForkIcon = 'Fork', QuoteIcon = 'Quote', SlashIcon = 'Slash', ThinkIcon = 'Think';",
  "./ToolCallViews.tsx": "export const ToolCallGroup = 'ToolCallGroup';",
  "../brand/SessionAvatar.tsx": "export const SessionAvatar = 'SessionAvatar';",
  "../../theme/ThemeProvider.tsx": "export const useTheme = () => ({ settings: {} });",
  "./MarkdownBlock.tsx": "export const MarkdownBlock = 'MarkdownBlock';",
  "./ParagraphActions.tsx": "export const ParagraphActions = 'ParagraphActions';",
  "./QuoteCards.tsx": "export const QuoteCards = 'QuoteCards';",
  "./MessageAttachments.tsx": "export const MessageAttachmentGroup = 'MessageAttachmentGroup';",
  "./Primitives.tsx": "export const text = (fontSize, style) => ({ fontSize, ...style });",
  "./tokens.ts": `import { metrics, codexColors } from "${new URL("./palette.ts", bubbleUrl)}";
    export { metrics }; export const useCodexColors = () => codexColors('light'), useCodexFonts = () => metrics.font;`,
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return modules.has(context.parentURL) && Object.hasOwn(stubs, specifier)
      ? { url: prefix + specifier, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: "module", source: stubs[url.slice(prefix.length)], shortCircuit: true };
    if (!modules.has(url)) return next(url, context);
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText };
  },
});
const { ChatBubbleRow, PeerBubbleFrame } = await import(bubbleUrl);
const { ChatMessageRow } = await import(rowsUrl);
hooks.deregister();

const assistant = { role: "assistant", avatar: "avatar", time: 1 };
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];

test("Bot and workbench use the same right-aligned self bubble and quote insets", () => {
  const content = encodeQuotes("继续", [{ kind: "assistant", text: "上文" }]);
  const dsh = ChatMessageRow({ item: { kind: "user", text: content, time: 1 } });
  const bot = ChatBubbleRow({ role: "user", content, time: 1, privateChat: true });
  const palette = codexColors("light");
  for (const row of [dsh.type(dsh.props), bot]) {
    assert.equal(row.props.style.alignSelf, "flex-end");
    const bubble = nodes(row).find(n => n.props.style?.backgroundColor === palette.bubbleSelf);
    const { paddingHorizontal, paddingVertical, borderRadius, borderBottomRightRadius, alignSelf } = bubble.props.style;
    assert.deepEqual([paddingHorizontal, paddingVertical, borderRadius, borderBottomRightRadius, alignSelf], [14, 10, 20, 5, "stretch"]);
    const body = nodes(bubble).find(n => n.type === "ParagraphActions").props.children;
    const { style } = (body.type === "Text" ? body : body.type(body.props)).props;
    assert.deepEqual([style.fontSize, style.lineHeight, style.color], [16, 26, palette.bubbleSelfInk]);
  }
});

test("workbench keeps whole-answer copy, paragraph quote and fork alongside full-width replies", () => {
  const calls = [];
  const item = { kind: "assistant", text: "第二段", time: 1 };
  const row = ChatMessageRow({ item, fullAnswer: "第一段\n第二段", onCopyText: text => calls.push(text),
    onQuoteText: (value, kind) => calls.push([value, kind]), onQuoteMessage: message => calls.push(message), onFork: () => calls.push("fork") });
  const tree = row.type(row.props);
  const list = nodes(tree);
  assert.equal(tree.props.style.width, "100%");
  assert.ok(!list.some(n => n.props.style?.borderWidth || n.props.style?.paddingHorizontal));
  list.find(n => n.type === "ParagraphActions").props.onQuote("二");
  for (const label of ["复制本轮完整回答", "引用助手回复", "从此轮分叉"]) list.find(n => n.props.accessibilityLabel === label).props.onPress();
  assert.deepEqual(calls, [["二", "assistant"], "第一段\n第二段", item, "fork"]);
});

test("private user messages separate quotes from plain body while group text stays literal", () => {
  const quotes = [{ kind: "assistant", text: "*引用*" }];
  const content = encodeQuotes("*提问*", quotes);
  const user = { role: "user", avatar: null, time: 1, content };
  const bubble = ChatBubbleRow({ ...user, privateChat: true }).props.children.flat().find(c => c?.type === "View");
  const children = bubble.props.children.flat().filter(Boolean);
  const cards = children.find(c => c?.type === "QuoteCards");
  const actions = children.find(c => c?.type === "ParagraphActions");
  assert.deepEqual(cards.props.quotes, quotes);
  assert.equal(actions.props.plain, true);
  assert.equal(actions.props.text, "*提问*");
  const group = ChatBubbleRow(user).props.children.flat().find(c => c?.type === "View");
  const groupChildren = group.props.children.flat().filter(Boolean);
  assert.equal(groupChildren[0].props.content, content);
});

test("T19 private user bubble strips internal [Attachment: ...] marker and renders unified MessageAttachmentGroup above bubble", () => {
  const raw = "这不是批准了吗\n\n[Attachment: 1000038306.jpg (image/jpeg, 96422 bytes, id=att_AMwJFKF0uiMdrfF2)]";
  const children = ChatBubbleRow({ role: "user", avatar: null, time: 1, content: raw, privateChat: true }).props.children.flat().filter(Boolean);
  const groupIdx = children.findIndex(c => c?.type === "MessageAttachmentGroup");
  const bubbleIdx = children.findIndex(c => c?.type === "View");
  assert.ok(groupIdx >= 0, "expected MessageAttachmentGroup");
  assert.ok(bubbleIdx > groupIdx, "expected attachments placed above the text bubble");
  const group = children[groupIdx];
  assert.equal(group.props.align, "end");
  assert.deepEqual(group.props.items, [{
    key: "att_AMwJFKF0uiMdrfF2",
    kind: "image",
    name: "1000038306.jpg",
    attachmentId: "att_AMwJFKF0uiMdrfF2",
    mimeType: "image/jpeg",
    bytes: 96422,
    canPreview: false,
  }]);
  const bubbleChildren = children[bubbleIdx].props.children.flat().filter(Boolean);
  const actions = bubbleChildren.find(c => c?.type === "ParagraphActions");
  assert.equal(actions.props.text, "这不是批准了吗");
  assert.doesNotMatch(JSON.stringify(actions), /\[Attachment:/);
});

test("private user attachment-only message omits empty text bubble and honors preview callback", () => {
  const raw = "[Attachment: shot.png (image/png, 4096 bytes, id=att_only123)]";
  const onPressAttachment = () => {};
  const children = ChatBubbleRow({
    role: "user",
    avatar: null,
    time: 1,
    content: raw,
    privateChat: true,
    onPressAttachment,
    canPreviewAttachment: id => id === "att_only123",
  }).props.children.flat().filter(Boolean);
  const group = children.find(c => c?.type === "MessageAttachmentGroup");
  assert.ok(group);
  assert.equal(group.props.items[0].canPreview, true);
  assert.equal(children.some(c => c?.type === "View"), false, "expected no empty text bubble");
});

test("private user keeps !files guard so legacy files never duplicate inline [Attachment: ...] cards", () => {
  const raw = "看图\n\n[Attachment: dup.png (image/png, 1024 bytes, id=att_dup1)]";
  const children = ChatBubbleRow({
    role: "user",
    avatar: null,
    time: 1,
    content: raw,
    privateChat: true,
    files: "legacy-file-node",
  }).props.children.flat().filter(Boolean);
  assert.equal(children.some(c => c?.type === "MessageAttachmentGroup"), false);
  const bubble = children.find(c => c?.type === "View");
  assert.ok(bubble.props.children.flat().includes("legacy-file-node"));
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
