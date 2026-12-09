import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  BOT_CAP_GROUPS, BOT_DEFAULT_LIMITS, BOT_ERROR_CODES, BOT_GROUP_RPC_METHODS, BOT_PROTOCOL_VERSION,
  parseBotClientFrame, parseBotContextV1, parseBotGroupRpcResult, parseBotServerFrame,
} from "../lib/index.js";

const groupId = "grp_one";
const accountId = "acc_AAAAAAAAAAAAAAAAAAAAAA";
const message = { groupId, seq: 1, messageId: "msg_one", senderKind: "account", senderId: accountId,
  senderName: "Alice", text: "讨论测试方案", chainId: "chain_one", createdAt: 10 };
const send = (method, args) => parseBotClientFrame(JSON.stringify({ t: "req", id: "rpc_1", method, args }));

test("groups is portable and must be offered before its context is accepted", () => {
  assert.doesNotMatch(readFileSync(new URL("../src/bot-groups.ts", import.meta.url), "utf8"), /from\s+["']node:/);
  const legacy = {
    schemaVersion: 1, protocolVersion: BOT_PROTOCOL_VERSION,
    nodeId: `bn_${"a".repeat(32)}`, botId: "first", accountId,
    registrationId: "reg_BBBBBBBBBBBBBBBBBBBBBA", deviceId: `d_${"b".repeat(32)}`,
    leaseId: "lease_CCCCCCCCCCCCCCCCCCCCCA", bindingId: `bb_${"c".repeat(32)}`,
    threadId: `main:first:${accountId}`, negotiatedCaps: ["bot/v1/core"],
    limits: Object.fromEntries(["maxFrameBytes", "maxAttachmentBytes", "maxAttachmentChunkBytes", "maxDeliverableChunkBytes", "confirmationTtlMs"].map(key => [key, BOT_DEFAULT_LIMITS[key]])),
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 }, policyRevision: 1,
    leaseExpiresAt: 2000000000000, policyExpiresAt: 2000000000000, selectedModel: null,
    modelCatalog: ["openai/gpt-4o"], capabilityPacks: ["core"], activeTurn: null, pendingConfirmations: [],
  };
  const groups = { enabled: true, maxGroupsPerAccount: 32, maxBotsPerGroup: 8, maxChainReplies: 5 };
  assert.deepEqual(JSON.parse(JSON.stringify(parseBotContextV1(legacy))), legacy);
  assert.equal(parseBotContextV1({ ...legacy, groups }), null);
  const context = { ...legacy, negotiatedCaps: [...legacy.negotiatedCaps, BOT_CAP_GROUPS], groups };
  assert.equal(parseBotContextV1(context)?.groups.maxBotsPerGroup, 8);
  assert.equal(parseBotContextV1({ ...context, groups: { ...groups, maxChainReplies: 6 } }), null);
});

test("group RPCs validate ordered mentions, limits, tenant fields and approval coordinates", () => {
  assert.equal(BOT_GROUP_RPC_METHODS.length, 16);
  assert.ok(BOT_ERROR_CODES.includes("group/member-invalid"));
  const create = { title: "研发讨论", botIds: ["first", "second"], routingMode: "mention_only" };
  assert.equal(send("bot/group/create", create).args.botIds[1], "second");
  for (const patch of [{ botIds: ["first", "first"] }, { maxChainReplies: 6 }, { visibilityMode: "multi_account" }, { ownerAccountId: accountId }]) {
    assert.throws(() => send("bot/group/create", { ...create, ...patch }), { code: "protocol/args-invalid" });
  }
  assert.throws(() => send("bot/group/update", { groupId, expectedRevision: 1 }), { code: "protocol/args-invalid" });
  const turn = { groupId, requestId: "req_one", text: "@第二位 @第一位", mentions: ["second", "first"] };
  assert.deepEqual(send("bot/group/turn/send", turn).args.mentions, ["second", "first"]);
  assert.throws(() => send("bot/group/turn/send", { ...turn, text: "\ud800" }), { code: "protocol/args-invalid" });
  assert.throws(() => send("bot/group/turn/send", { ...turn, attachments: [{ attachmentId: "att_missing_bytes" }] }), { code: "protocol/args-invalid" });
  assert.throws(() => send("bot/group/memory/upsert", { groupId, scope: "account", content: "test" }), { code: "protocol/args-invalid" });
  assert.throws(() => send("bot/group/turn/cancel", { groupId }), { code: "protocol/args-invalid" });
  const approval = { groupId, chainId: "chain_one", speakerBotId: "second", turnId: "turn_one", confirmId: "confirm_one", toolCallId: "call_one", argsDigest: "a".repeat(64), decision: { approved: true } };
  assert.equal(send("bot/group/confirm/respond", approval).args.speakerBotId, "second");
  assert.throws(() => send("bot/group/confirm/respond", { ...approval, argsDigest: "a" }), { code: "protocol/args-invalid" });
});

test("group event and history readers reject mismatched durable coordinates", () => {
  const start = { t: "bot/group/chain/started", groupId, seq: 1, chainId: "chain_one", requestId: "req_one", plannedBotIds: ["second", "first"], message, startedAt: 11 };
  assert.deepEqual(JSON.parse(JSON.stringify(parseBotServerFrame(JSON.stringify(start)))), start);
  const invalid = { ...start, message: { ...message, groupId: "grp_other" } };
  assert.throws(() => parseBotServerFrame(JSON.stringify(invalid)), { code: "protocol/bad-frame" });
  const page = { groupId, items: [message], hasMore: true, nextCursor: "opaque" };
  assert.equal(parseBotGroupRpcResult("bot/group/history", page)?.items[0].seq, 1);
  assert.equal(parseBotGroupRpcResult("bot/group/history", { ...page, items: [message, message] }), null);
  assert.equal(parseBotGroupRpcResult("bot/group/history", { ...page, nextCursor: null }), null);
});
