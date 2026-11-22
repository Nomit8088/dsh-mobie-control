import test from "node:test";
import assert from "node:assert/strict";

import { createChatDemo, DEMO_FILE_MARKDOWN, DEMO_FILE_NAME } from "../src/chat/demo.ts";
import { buildChatRows } from "../src/chat/reducer.ts";
import { transcriptRows } from "../src/chat/transcript.ts";

function requestApproval(demo, prompt) {
  assert.equal(demo.send(prompt), true);
  const first = demo.getSnapshot();
  assert.equal(first.phase, "thinking");
  assert.ok(first.chat.streaming?.reasoningText);
  demo.advance();
  const second = demo.getSnapshot();
  assert.equal(second.phase, "requesting");
  assert.ok(second.chat.streaming.reasoningText.length > first.chat.streaming.reasoningText.length);
  demo.advance();
  assert.equal(demo.getSnapshot().phase, "approval");
}

function completeReport(demo, decision) {
  demo.respond(decision);
  assert.equal(demo.getSnapshot().phase, "reporting");
  assert.match(demo.getSnapshot().chat.streaming.text, /^## 巡检报告/);
  demo.advance();
  const { chat, phase } = demo.getSnapshot();
  assert.equal(phase, "idle");
  assert.equal(chat.streaming, undefined);
  assert.equal(chat.resyncRequired, 0);
  return chat.items;
}

test("offline demo uses real rows, streams reasoning and projects an approved report", () => {
  const demo = createChatDemo(() => 1000);
  const initial = buildChatRows(demo.getSnapshot().chat, []);
  assert.equal(transcriptRows(initial).find(row => row.kind === "tool-group").items.length, 2);
  assert.equal(transcriptRows(initial).at(-1).kind, "date");
  assert.equal(demo.send("   "), false);
  requestApproval(demo, "  <本地输入>  ");
  assert.equal(demo.send("重复发送"), false);
  demo.advance();
  assert.equal(demo.getSnapshot().phase, "approval", "approval waits for a local decision");
  const items = completeReport(demo, "allowed-once");
  assert.equal(items.filter(item => item.kind === "user").at(-1).text, "<本地输入>");
  assert.equal(items.filter(item => item.kind === "assistant").at(-1).text, DEMO_FILE_MARKDOWN);
  assert.equal(items.filter(item => item.kind === "tool").at(-1).status, "done");
  const deliveries = items.filter(item => item.kind === "deliverable");
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].files[0].name, DEMO_FILE_NAME);
});

test("declining approval omits the file and restarting creates clean independent state", () => {
  const demo = createChatDemo(() => 1000);
  requestApproval(demo, "先完成一次");
  completeReport(demo, "allowed-once");
  requestApproval(demo, "这次拒绝");
  const items = completeReport(demo, "rejected");
  assert.equal(items.filter(item => item.kind === "deliverable").length, 1);
  assert.match(items.filter(item => item.kind === "assistant").at(-1).text, /已拒绝/);
  assert.equal(items.filter(item => item.kind === "tool").at(-1).status, "error");

  const restarted = createChatDemo(() => 1000);
  assert.deepEqual(restarted.getSnapshot(), createChatDemo(() => 1000).getSnapshot());
  assert.equal(restarted.getSnapshot().chat.items.some(item => item.kind === "deliverable"), false);
  requestApproval(restarted, "重新运行");
  assert.equal(demo.getSnapshot().phase, "idle");
});
