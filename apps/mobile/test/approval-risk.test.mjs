import assert from "node:assert/strict";
import test from "node:test";
import { classifyApprovalRisk, formatRejectionFollowUp, MAX_REJECTION_REASON_CHARS } from "../src/chat/approval-risk.ts";
import { draftKey } from "../src/chat/draft.ts";
import { platformScopeKey } from "../src/store/platform-scope.ts";
import { connectShared, fixture, HISTORY, ok } from "./platform-business-harness.mjs";

function memoryStore() {
  const values = new Map();
  return {
    async get(key) { return values.get(key) ?? null; },
    async set(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
    async keys(prefix = "") { return [...values.keys()].filter((key) => key.startsWith(prefix)); },
  };
}

test("classifyApprovalRisk separates read-only operations from mutating or ambiguous commands", () => {
  assert.equal(classifyApprovalRisk({ toolName: "read_file" }), "low");
  assert.equal(classifyApprovalRisk({ toolName: "Grep_Search" }), "low");
  assert.equal(classifyApprovalRisk({ toolName: "bash", commandText: "git status" }), "low");
  assert.equal(classifyApprovalRisk({ toolName: "run_command", commandText: "pnpm test:app" }), "low");
  assert.equal(classifyApprovalRisk({ toolName: "shell", commandText: "git branch --list" }), "low");
  assert.equal(classifyApprovalRisk({ toolName: "shell", commandText: "find src -name '*.ts'" }), "low");

  // Fail-closed on diffs, chaining, redirection, destructive flags, or unknown tools.
  assert.equal(classifyApprovalRisk({ toolName: "read_file", diffText: "--- a/x\n+++ b/x" }), "high");
  assert.equal(classifyApprovalRisk({ toolName: "bash", commandText: "git status && rm -rf /tmp/x" }), "high");
  assert.equal(classifyApprovalRisk({ toolName: "bash", commandText: "cat file > out.txt" }), "high");
  assert.equal(classifyApprovalRisk({ toolName: "bash", commandText: "git branch -D feature" }), "high");
  assert.equal(classifyApprovalRisk({ toolName: "bash", commandText: "find . -delete" }), "high");
  assert.equal(classifyApprovalRisk({ toolName: "bash", commandText: "rm -rf build" }), "high");
  assert.equal(classifyApprovalRisk({ toolName: "edit_file" }), "high");
  assert.equal(classifyApprovalRisk({ toolName: "unknown_tool" }), "high");
});

test("formatRejectionFollowUp sanitizes control characters and clamps long reasons", () => {
  assert.equal(
    formatRejectionFollowUp("run_command\n", "请先跑\n单测\x00确认"),
    "已拒绝工具「run_command」的审批请求。原因：请先跑 单测 确认",
  );
  const longReason = "x".repeat(MAX_REJECTION_REASON_CHARS + 50);
  const formatted = formatRejectionFollowUp("bash", longReason);
  assert.equal(formatted, `已拒绝工具「bash」的审批请求。原因：${"x".repeat(MAX_REJECTION_REASON_CHARS)}`);
});

test("sendMessage with clearDraft: false preserves the user's saved composer draft", async (t) => {
  const subject = fixture({ shared: true });
  const settings = memoryStore();
  const sentMessages = [];
  const context = await connectShared(t, subject, {
    settings,
    rpc: (frame) => {
      switch (frame.method) {
        case "host/info": return ok({ caps: ["session/list", "session/history", "session/send"] });
        case "session/list": return ok({ items: [{ sessionId: "S" }] });
        case "session/history": return ok(HISTORY);
        case "session/send":
          sentMessages.push(frame.args);
          return ok({ accepted: true });
        default: throw new Error(frame.method);
      }
    },
  });
  await context.store.openHistory("S");
  await context.store.saveDraft("S", "待会继续写的需求");
  const key = draftKey(platformScopeKey(context.store.getSnapshot().active), "S");
  assert.ok(await settings.get(key));

  await context.store.sendMessage("已拒绝工具「bash」的审批请求。原因：请先说明原因", "queue", { clearDraft: false });
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].mode, "queue");
  assert.equal((await context.store.loadDraft())?.text, "待会继续写的需求");
});
