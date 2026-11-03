import test from "node:test";
import assert from "node:assert/strict";
import { conversationExportPreview, createConversationExportRuntime } from "../src/chat/conversation-export.ts";
import { messageQuote, appendMessageQuote } from "../src/chat/message-quote.ts";
import { createAppConversationExport } from "../src/native/conversation-export.ts";
import { CONVERSATION_EXPORT_MAX_BYTES, CONVERSATION_EXPORT_MAX_MESSAGES } from "../src/contracts/conversation-export.ts";

const row = (kind, text, extra = {}) => ({ kind, id: "private-id", seq: 1, time: 1, text, ...extra });
const input = (items, hasMore = false) => ({ items, hasMore });
const prepare = async () => ({ supported: true, schemaVersion: 1, maxBytes: CONVERSATION_EXPORT_MAX_BYTES });
const secret = "PRIVATE-HOST-PATH-IDENTITY";

test("quotes whole persistent human/assistant text, preserving newlines, draft and truncation notice", () => {
  const message = row("assistant", "first\r\n\r\n> nested\n```js\ncode\n```", { truncated: true });
  const quote = messageQuote(message);
  assert.equal(quote, "> 助手（已加载正文已截断）\n>\n> first\n> \n> > nested\n> ```js\n> code\n> ```\n\n");
  assert.equal(appendMessageQuote("draft", message), `draft\n\n${quote}`);
  assert.equal(appendMessageQuote("draft\n", message), `draft\n\n${quote}`);
  assert.equal(appendMessageQuote("draft\n\n", message), `draft\n\n${quote}`);
  assert.equal(appendMessageQuote("", message), quote);
  assert.match(messageQuote(row("user", "hello")), /^> 用户\n/);
  for (const kind of ["tool", "notice", "unknown", "command", "deliverable", undefined]) {
    assert.equal(messageQuote(row(kind, "must not quote")), null);
    assert.equal(appendMessageQuote("draft", row(kind, "must not quote")), null);
  }
  for (const text of ["", " \n ", null, 1]) assert.equal(messageQuote(row("user", text)), null);
  assert.equal(messageQuote({ text: "transient stream", attemptId: "a" }), null);
});

test("exports loaded persistent visible text only, in existing order, without reading other fields", () => {
  let getters = 0;
  const item = row("user", "hello 中文😀", { attachments: [{ name: secret, path: secret }], hostId: secret });
  Object.defineProperty(item, "unused", { get() { getters++; throw Error(secret); } });
  const preview = conversationExportPreview({ ...input([
    item, row("tool", secret, { argsText: secret, resultText: secret }), row("notice", secret),
    row("assistant", "final answer", { truncated: true }), row("deliverable", secret), row("command", secret),
  ], true), streaming: { text: secret, reasoningText: secret }, projections: { goal: secret }, sessionId: secret, title: secret });
  assert.equal(preview.status, "ready");
  assert.deepEqual(preview.summary, { bytes: Buffer.byteLength(preview.markdown), messageCount: 2, truncatedMessageCount: 1, hasMore: true });
  assert.ok(preview.markdown.indexOf("hello 中文😀") < preview.markdown.indexOf("final answer"));
  assert.match(preview.markdown, /当前已加载/);
  assert.match(preview.markdown, /未加载的更早历史/);
  assert.match(preview.markdown, /已截断/);
  assert.equal(preview.markdown.includes(secret), false);
  assert.equal(getters, 0);
  assert.ok(Object.isFrozen(preview)); assert.ok(Object.isFrozen(preview.summary));
});

test("does not invoke getters or inherited message fields", () => {
  let inspected = 0;
  const getter = row("assistant", "");
  Object.defineProperty(getter, "text", { get() { inspected++; return secret; } });
  assert.equal(messageQuote(getter), null);
  const inherited = Object.create(row("user", secret));
  assert.equal(messageQuote(inherited), null);
  assert.deepEqual(conversationExportPreview(input([getter, inherited, row("user", " \n")])), { status: "empty" });
  assert.equal(inspected, 0);
});

test("enforces exact UTF-8 byte budget and message count without partial silent exports", () => {
  const base = conversationExportPreview(input([row("user", "a")]));
  const exactText = "a".repeat(CONVERSATION_EXPORT_MAX_BYTES - base.summary.bytes + 1);
  const exact = conversationExportPreview(input([row("user", exactText)]));
  assert.equal(exact.status, "ready");
  assert.equal(exact.summary.bytes, CONVERSATION_EXPORT_MAX_BYTES);
  assert.deepEqual(conversationExportPreview(input([row("user", exactText + "a")])), { status: "limit_exceeded", limit: "bytes" });
  assert.deepEqual(conversationExportPreview(input([row("user", "中".repeat(CONVERSATION_EXPORT_MAX_BYTES / 2))])), { status: "limit_exceeded", limit: "bytes" });
  const messages = Array.from({ length: CONVERSATION_EXPORT_MAX_MESSAGES }, () => row("user", "x"));
  assert.equal(conversationExportPreview(input(messages)).summary.messageCount, CONVERSATION_EXPORT_MAX_MESSAGES);
  assert.deepEqual(conversationExportPreview(input([...messages, row("assistant", "x")])), { status: "limit_exceeded", limit: "messages" });
});

test("exports exact reviewed immutable snapshot once, strips native paths and rejects fabricated previews", async () => {
  const calls = [];
  const runtime = createConversationExportRuntime({ native: { prepare, export: async markdown => { calls.push(markdown); return { status: "saved", uri: secret, path: secret }; } } });
  const message = row("user", "reviewed");
  const preview = runtime.collect(input([message]));
  message.text = "changed after preview";
  assert.deepEqual(await runtime.export({ ...preview }), { status: "error" });
  assert.deepEqual(await runtime.export({ ...preview, markdown: secret }), { status: "error" });
  assert.deepEqual(await runtime.export(preview), { status: "saved" });
  assert.deepEqual(calls, [preview.markdown]);
  assert.equal(calls[0].includes("changed after preview"), false);
  assert.deepEqual(await runtime.export(preview), { status: "error" });
  assert.deepEqual(await runtime.export(runtime.collect(input([]))), { status: "error" });
});

test("new preview retires prior approval including while prepare is in flight", async () => {
  let resolvePrepare, calls = 0;
  const runtime = createConversationExportRuntime({ native: { prepare: () => new Promise(resolve => { resolvePrepare = resolve; }), export: async () => { calls++; return { status: "saved" }; } } });
  const first = runtime.collect(input([row("user", "first")]));
  const pending = runtime.export(first);
  await Promise.resolve();
  const second = runtime.collect(input([row("user", "second")]));
  resolvePrepare(await prepare());
  assert.deepEqual(await pending, { status: "error" });
  assert.equal(calls, 0);
  assert.deepEqual(await runtime.export(first), { status: "error" });
  // A fresh immediate native reader for the independent duplicate-click scenario below.
  runtime.dispose();
  assert.deepEqual(await runtime.export(second), { status: "unavailable" });
});

test("suppresses overlapping picker requests and consumes preview even when user cancels", async () => {
  let complete, calls = 0;
  const runtime = createConversationExportRuntime({ native: { prepare, export: () => { calls++; return new Promise(resolve => { complete = resolve; }); } } });
  const preview = runtime.collect(input([row("assistant", "review")]));
  const pending = runtime.export(preview);
  assert.deepEqual(await runtime.export(preview), { status: "error" });
  for (let i = 0; i < 10 && !complete; i++) await Promise.resolve();
  complete({ status: "cancelled" });
  assert.deepEqual(await pending, { status: "cancelled" });
  assert.equal(calls, 1);
  assert.deepEqual(await runtime.export(preview), { status: "error" });
});

test("old APK and invalid capability preserve preview while reporting unavailable save", async () => {
  for (const native of [{}, { conversationExportPrepare: prepare }, { conversationExport: async () => ({ status: "saved" }) }]) {
    const runtime = createAppConversationExport(native);
    const preview = runtime.collect(input([row("user", "still previewable")]));
    assert.equal(preview.status, "ready");
    assert.deepEqual(await runtime.availability(), { supported: false, reason: "unavailable" });
    assert.deepEqual(await runtime.export(preview), { status: "unavailable" });
  }
  for (const capability of [{ supported: false }, { supported: true, schemaVersion: 2, maxBytes: CONVERSATION_EXPORT_MAX_BYTES }, { supported: true, schemaVersion: 1, maxBytes: 1 }]) {
    let exports = 0;
    const runtime = createConversationExportRuntime({ native: { prepare: async () => capability, export: async () => { exports++; return { status: "saved" }; } } });
    assert.deepEqual(await runtime.export(runtime.collect(input([row("user", "text")]))), { status: "unavailable" });
    assert.equal(exports, 0);
  }
});

test("prepare timeout retains only one hung read, failures and native results remain fixed statuses", async () => {
  let calls = 0;
  const hung = createConversationExportRuntime({ prepareTimeoutMs: 5, native: { prepare: () => { calls++; return new Promise(() => {}); }, export: async () => ({ status: "saved" }) } });
  assert.deepEqual(await hung.availability(), { supported: false, reason: "timeout" });
  assert.deepEqual(await hung.availability(), { supported: false, reason: "timeout" });
  assert.equal(calls, 1); hung.dispose();
  const failed = createConversationExportRuntime({ native: { prepare: async () => { throw Error(secret); }, export: async () => ({ status: "saved" }) } });
  assert.deepEqual(await failed.availability(), { supported: false, reason: "error" });
  for (const status of ["saved", "cancelled", "unavailable", "error", secret]) {
    const runtime = createAppConversationExport({ conversationExportPrepare: prepare, conversationExport: async () => ({ status, uri: secret }) });
    assert.deepEqual(await runtime.export(runtime.collect(input([row("user", "text")]))), { status: ["saved", "cancelled", "unavailable"].includes(status) ? status : "error" });
  }
  const rejected = createConversationExportRuntime({ native: { prepare, export: async () => { throw Error(secret); } } });
  assert.deepEqual(await rejected.export(rejected.collect(input([row("user", "text")]))), { status: "error" });
});

test("dispose during a picker never reports saved or permits later exports", async () => {
  let complete;
  const runtime = createConversationExportRuntime({ native: { prepare, export: () => new Promise(resolve => { complete = resolve; }) } });
  const preview = runtime.collect(input([row("user", "text")]));
  const pending = runtime.export(preview);
  for (let i = 0; i < 10 && !complete; i++) await Promise.resolve();
  runtime.dispose();
  complete({ status: "saved" });
  assert.deepEqual(await pending, { status: "cancelled" });
  assert.deepEqual(await runtime.availability(), { supported: false, reason: "unavailable" });
  assert.deepEqual(await runtime.export(preview), { status: "unavailable" });
});
