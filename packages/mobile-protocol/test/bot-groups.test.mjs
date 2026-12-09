import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  BOT_CAP_GROUPS, BOT_CAP_GROUP_SENDER_NAME, BOT_DEFAULT_LIMITS, BOT_ERROR_CODES, BOT_GROUP_RPC_METHODS, BOT_PROTOCOL_VERSION,
  BOT_CAP_MULTI_USER_GROUPS, BOT_SHARED_GROUP_ANCHOR, BOT_SHARED_GROUP_POLICY_TTL_MS,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS,
  botBindingIdInput, isBotSharedGroupInviteToken, parseAppBotGroupsResponse, parseBotNodePolicySnapshot,
  parseBotClientFrame, parseBotContextV1, parseBotGroupRpcArgs, parseBotGroupRpcResult, parseBotServerFrame,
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
  const shared = { ...context, botId: BOT_SHARED_GROUP_ANCHOR, multiUserGroups: true };
  assert.equal(parseBotContextV1(shared), null);
  assert.equal(parseBotContextV1({ ...shared,
    negotiatedCaps: [...shared.negotiatedCaps, BOT_CAP_MULTI_USER_GROUPS] })?.multiUserGroups, true);
  // The sender-name marker needs the negotiated capability and the groups context.
  assert.equal(parseBotContextV1({ ...context, groupSenderName: true }), null);
  const named = { ...context, negotiatedCaps: [...context.negotiatedCaps, BOT_CAP_GROUP_SENDER_NAME], groupSenderName: true };
  assert.equal(parseBotContextV1(named)?.groupSenderName, true);
  assert.equal(parseBotContextV1({ ...named, groups: undefined }), null);
  assert.equal(parseBotContextV1({ ...named, groupSenderName: false }), null);
});

test("group sends accept an optional single-line sender name", () => {
  const base = { groupId, requestId: "req_one", text: "你好" };
  assert.equal(parseBotGroupRpcArgs("bot/group/turn/send", { ...base, senderName: "阿成" })?.senderName, "阿成");
  for (const senderName of ["", " 阿成", "阿\n成", "名".repeat(81), 7]) {
    assert.equal(parseBotGroupRpcArgs("bot/group/turn/send", { ...base, senderName }), null, String(senderName));
  }
});

test("shared group snapshots bind eligible members and bounded freshness", () => {
  const nodeId = `bn_${"a".repeat(32)}`;
  const policy = {
    schemaVersion: 1, nodeId, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved", policyRevision: 1,
    issuedAt: 1000, expiresAt: 61_000, subjectEpochs: [], revokedLoginSessions: [], bots: [], grants: [],
    accountPolicies: [{ accountId, status: "enabled", allowedModels: [], defaultModel: null, policyRevision: 1,
      permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, multiUserGroups: true }, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS }],
  };
  const owner = { accountId, role: "owner", displayName: "Alice", accountEpoch: 1, memberEpoch: 1 };
  const group = { groupId, ownerAccountId: accountId, title: "Shared project", groupEpoch: 1,
    membershipRevision: 2, members: [owner], botIds: ["first"] };
  const shared = { ...policy, sharedGroups: [group], sharedGroupsExpiresAt: policy.issuedAt + BOT_SHARED_GROUP_POLICY_TTL_MS };
  assert.ok(parseBotNodePolicySnapshot(policy));
  assert.ok(parseBotNodePolicySnapshot(shared));
  assert.ok(parseBotNodePolicySnapshot({ ...shared, sharedGroups: [] }));
  assert.equal(parseBotNodePolicySnapshot({ ...shared, sharedGroupsExpiresAt: shared.sharedGroupsExpiresAt + 1 }), null);
  assert.equal(parseBotNodePolicySnapshot({ ...shared, sharedGroupsExpiresAt: policy.issuedAt }), null);
  assert.equal(parseBotNodePolicySnapshot({ ...shared, accountPolicies: [] }), null);
  for (const members of [[], [{ ...owner, role: "member" }], [{ ...owner, memberEpoch: 3 }], [owner, owner]]) {
    assert.equal(parseBotNodePolicySnapshot({ ...shared, sharedGroups: [{ ...group, members }] }), null);
  }
  const directory = { schemaVersion: 1, canCreate: false, canJoin: true, groups: [{ ...group, nodeId, revision: 3,
    bots: [{ botId: "first", displayName: "First", status: "active", ready: true }] }] };
  assert.equal(parseAppBotGroupsResponse(directory)?.groups[0].members[0].displayName, "Alice");
  assert.equal(parseAppBotGroupsResponse({ ...directory, groups: [{ ...directory.groups[0], bots: [] }] }), null);
  assert.ok(isBotSharedGroupInviteToken(`bgi_${Buffer.alloc(32, 83).toString("base64url")}`));
  assert.equal(isBotSharedGroupInviteToken(`bgi_${Buffer.alloc(16, 83).toString("base64url")}`), false);
});

test("group binding input commits to group and membership epochs", () => {
  const subject = { platformId: "plat_fixture", platformOrigin: "https://platform.example.com", nodeId: `bn_${"a".repeat(32)}`,
    accountId, deviceId: `d_${"b".repeat(32)}`, registrationId: "reg_BBBBBBBBBBBBBBBBBBBBBA",
    deviceKeyFingerprint: "a".repeat(64), botId: BOT_SHARED_GROUP_ANCHOR };
  const groupScope = { groupId, groupEpoch: 1, memberEpoch: 2 };
  const baseline = botBindingIdInput({ ...subject, groupScope });
  assert.notDeepEqual(baseline, botBindingIdInput(subject));
  for (const patch of [{ groupId: "grp_other" }, { groupEpoch: 2 }, { memberEpoch: 3 }]) {
    assert.notDeepEqual(baseline, botBindingIdInput({ ...subject, groupScope: { ...groupScope, ...patch } }));
  }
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
