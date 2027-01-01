import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { setup } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

const repo = "acme/cetus";
const issue = { action: "create_issue", repo, title: "Fix", body: "Details" };
const pull = { ...issue, action: "create_pr", head: "fix", base: "main" };
const comment = { action: "comment_issue", repo, number: 42, body: "Reviewed" };
const prComment = { ...comment, action: "comment_pr" };
const message = { action: "im_send", receiveId: "ou_123", text: "Hello" };
const calendar = { action: "calendar_create", summary: "Review", start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z" };
const issueUrl = `https://github.com/${repo}/issues/42`;
const pullUrl = `https://github.com/${repo}/pull/42`;

test("CET-079 R3 CLI receipts must match the approved action and target in the private ledger", async t => {
  let receipt;
  let writes = 0;
  const executeWrite = async (_args, options) => {
    options.beforeOutbound();
    writes++;
    return receipt;
  };
  const resolveSnapshot = (service, action) => ({
    slotRevision: 1, generation: "gen_1", service, policyRev: 1, exceptionRev: 0, appExceptionRev: 0,
    accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, effectiveActions: [action], resource: { kind: "account" },
  });
  const { turn, scope, f: { ledger } } = await setup(t, {
    spaces: false,
    engineOptions: { mastraDbPath: ":memory:" },
    scopeOptions: { permissions: { connectors: true } },
    turnOptions: {
      privateRecords: true, privateApproval: true, assertAccess() {},
      cli: {
        connectors: ["github", "feishu"], isAvailable: () => true, execute: assert.fail,
        githubWrite: {
          allowedActions: ["create_issue", "comment_issue", "create_pr", "comment_pr"],
          resolveSnapshot: action => resolveSnapshot("github", action), executeWrite,
        },
        feishuWrite: { allowedCalendarActions: ["create_event"], allowedImActions: ["send"], resolveSnapshot, executeWrite },
      },
    },
  });

  for (const [args, stdout, expected, truncated = false] of [
    [issue, `${issueUrl}\n`, "succeeded"],
    [issue, `${issueUrl}#issuecomment-1`, "unknown"],
    [issue, `see existing ${issueUrl}`, "unknown"],
    [issue, issueUrl, "unknown", true],
    [pull, pullUrl, "succeeded"],
    [pull, issueUrl, "unknown"],
    [comment, `${issueUrl}#issuecomment-1`, "succeeded"],
    [comment, issueUrl, "unknown"],
    [comment, `https://github.com/${repo}/issues/99#issuecomment-1`, "unknown"],
    [comment, "https://github.com/other/cetus/issues/42#issuecomment-1", "unknown"],
    [prComment, `${pullUrl}#issuecomment-2`, "succeeded"],
    [prComment, `${issueUrl}#issuecomment-2`, "unknown"],
    [message, "message_id missing", "unknown"],
    [message, '{"code":0,"data":{"event_id":"evt_1"}}', "unknown"],
    [message, '{"code":0,"data":{"message_id":"om_1"}}', "succeeded"],
    [message, '{"message_id":"missing"}', "unknown"],
    [message, '{"message_id":"om_1","receive_id":"ou_456"}', "unknown"],
    [{ ...message, receiveId: "oc_1" }, '{"data":{"message_id":"om_1","chat_id":"oc_2"}}', "unknown"],
    [message, '{"code":123,"data":{"message_id":"om_1"}}', "failed"],
    [calendar, '{"code":0,"data":{"event":{"event_id":"evt_1"}}}', "succeeded"],
    [calendar, '{"id":"evt_1"}', "unknown"],
    [calendar, '{"message_id":"om_1"}', "unknown"],
    [calendar, '{"event_id":"___"}', "unknown"],
    [calendar, '{"ok":false,"event_id":"evt_1"}', "failed"],
  ]) {
    await t.test(`${args.action} ${stdout.trim()}${truncated ? " (truncated)" : ""} → ${expected}`, async () => {
      // Production extracts display URLs from stdout without the #issuecomment fragment.
      const urls = stdout.match(/https:\/\/github\.com\/[^\s#]+/gu) ?? [];
      receipt = { exitCode: 0, stdout, stderr: "", truncated, urls };
      const before = writes;
      const tool = args.repo ? "bot_github_write" : "bot_feishu_write";
      const threadId = ledger.threads.createThread(IDS.botId, IDS.accountId, tool).threadId;
      const threadScope = scope(threadId);
      const actor = { ...threadScope, authEpoch: { account: 1, node: 1, botGrant: 1 } };
      let confirmId;
      const text = args.repo ? `在 GitHub ${args.repo} ${args.action.startsWith("create_") ? "创建" : "评论"} ${args.action.endsWith("_pr") ? "PR" : "issue"}`
        : args.action === "im_send" ? "在飞书发送消息" : "在飞书创建日程";
      await turn(threadId, text, {
        steps: [[[tool, args]]],
        onApproval: async (event, engine) => {
          confirmId = event.confirmation.confirmId;
          const { turnId, toolCallId, argsDigest, revision } = ledger.privateRecords.card(threadScope, confirmId);
          await engine.decidePrivate({ actor, scope: threadScope, signal: new AbortController().signal, assertAccess() {} }, {
            schemaVersion: 1, threadId, confirmId, turnId, toolCallId, argsDigest, expectedRevision: revision,
            operationId: `op_${randomBytes(16).toString("base64url")}`, decision: { approved: true, grantScope: "once" },
          });
          return true;
        },
      });
      assert.ok(confirmId);
      assert.equal(writes - before, 1);
      assert.equal(ledger.privateRecords.card(threadScope, confirmId).execution, expected);
    });
  }
});
