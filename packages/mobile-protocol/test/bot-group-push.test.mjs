import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  BOT_GROUP_PUSH_KINDS,
  BOT_GROUP_PUSH_MAX_ACCOUNTS,
  BOT_PUSH_EVENT_LIFETIME_MS,
  PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH,
  PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH,
  isAnyBotPushDeliveryId,
  isBotGroupPushDeliveryId,
  isBotGroupPushEventId,
  isBotGroupPushKind,
  isBotGroupPushSubscriptionId,
  isBotPushBotResolveResponse,
  isBotPushGroupResolveResponse,
  makeBotGroupPushEventId,
  makeBotPushEventId,
  parseBotGroupPushEventRequest,
  parseBotGroupPushEventResponse,
  parseBotGroupPushPreferencesRequest,
  parseBotGroupPushPreferencesResponse,
  parseBotGroupPushProviderData,
  parseBotGroupPushStatusRequest,
  parseBotGroupPushStatusResponse,
  parseBotPushProviderData,
  parseBotPushResolveRequest,
  parseBotPushResolveResponse,
  parseBotServerFrame,
} from "../lib/index.js";

const sha256Hex = bytes => createHash("sha256").update(bytes).digest("hex");

const nodeId = `bn_${"12".repeat(16)}`;
const botId = "bot_alpha";
const groupId = "grp_alpha123";
const accountA = `acc_${"A".repeat(22)}`;
const accountB = `acc_${"B".repeat(21)}Q`;
const registrationId = `reg_${"A".repeat(22)}`;
const requestId = "req_0123456789";

const groupEventId = makeBotGroupPushEventId(nodeId, groupId, "bot/group-message", "msg_1", sha256Hex);
const botEventId = makeBotPushEventId(nodeId, botId, "bot/turn-ended", "thread_1", "turn_1", sha256Hex);
const groupDeliveryId = `bgd_${"g".repeat(32)}`;
const groupSubscriptionId = `bgs_${"s".repeat(32)}`;
const botDeliveryId = `bpd_${"b".repeat(32)}`;
const botSubscriptionId = `bps_${"p".repeat(32)}`;

test("group push paths, kinds, ID prefixes, and deterministic eventId hashing", () => {
  assert.equal(PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, "/api/v1/bot-nodes/group-push/events");
  assert.equal(PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH, "/api/v1/app/bot-group-push/preferences");
  assert.equal(PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH, "/api/v1/app/bot-group-push/status");
  assert.deepEqual(BOT_GROUP_PUSH_KINDS, [
    "bot/group-message",
    "bot/group-mention",
    "bot/group-confirm-request",
  ]);
  for (const kind of BOT_GROUP_PUSH_KINDS) assert.equal(isBotGroupPushKind(kind), true);
  assert.equal(isBotGroupPushKind("bot/turn-ended"), false);

  assert.equal(isBotGroupPushEventId(groupEventId), true);
  assert.equal(isBotGroupPushEventId(botEventId), false);
  assert.equal(isBotGroupPushDeliveryId(groupDeliveryId), true);
  assert.equal(isBotGroupPushDeliveryId(botDeliveryId), false);
  assert.equal(isBotGroupPushSubscriptionId(groupSubscriptionId), true);
  assert.equal(isBotGroupPushSubscriptionId(botSubscriptionId), false);
  assert.equal(isAnyBotPushDeliveryId(groupDeliveryId), true);
  assert.equal(isAnyBotPushDeliveryId(botDeliveryId), true);
  assert.equal(isAnyBotPushDeliveryId(`pd_${"d".repeat(32)}`), false);

  // Deterministic and sensitive to kind/stableKey/groupId
  const same = makeBotGroupPushEventId(nodeId, groupId, "bot/group-message", "msg_1", sha256Hex);
  const diffKind = makeBotGroupPushEventId(nodeId, groupId, "bot/group-mention", "msg_1", sha256Hex);
  assert.equal(same, groupEventId);
  assert.notEqual(diffKind, groupEventId);
});

test("group push event request enforces zero body, confirmId, shared boundary, and 16-account cap", () => {
  const now = 1_780_000_000_000;
  const basePublish = {
    schemaVersion: 1,
    action: "publish",
    requestId,
    eventId: groupEventId,
    groupId,
    groupKind: "shared",
    kind: "bot/group-message",
    senderAccountId: accountA,
    mentionedAccountIds: [accountB],
    policyRevision: 3,
    occurredAt: now,
    expiresAt: now + BOT_PUSH_EVENT_LIFETIME_MS,
    onlineAccountIds: [accountA],
  };
  assert.deepEqual(parseBotGroupPushEventRequest(basePublish), basePublish);

  // Reject any body / title / nickname leakage
  for (const leaked of [
    { text: "hello" },
    { title: "group title" },
    { senderName: "Alice" },
    { body: "secret" },
    { confirmId: "cf_1" },
  ]) {
    assert.equal(parseBotGroupPushEventRequest({ ...basePublish, ...leaked }), null);
  }

  // Reject bot/group-confirm-request on shared group
  const confirmId = makeBotGroupPushEventId(nodeId, groupId, "bot/group-confirm-request", "cf_1", sha256Hex);
  assert.equal(
    parseBotGroupPushEventRequest({
      ...basePublish,
      eventId: confirmId,
      kind: "bot/group-confirm-request",
      confirmId: "cf_1",
    }),
    null,
  );

  // Personal group confirm requires confirmId
  const personalConfirm = {
    ...basePublish,
    eventId: confirmId,
    groupKind: "personal",
    kind: "bot/group-confirm-request",
    confirmId: "cf_1",
  };
  assert.deepEqual(parseBotGroupPushEventRequest(personalConfirm), personalConfirm);
  const { confirmId: _omit, ...missingConfirm } = personalConfirm;
  assert.equal(parseBotGroupPushEventRequest(missingConfirm), null);

  // Enforce 16-account cap and uniqueness
  const tooMany = Array.from({ length: BOT_GROUP_PUSH_MAX_ACCOUNTS + 1 }, (_, i) =>
    `acc_${String(i).padStart(2, "0")}${"A".repeat(20)}`,
  );
  assert.equal(parseBotGroupPushEventRequest({ ...basePublish, mentionedAccountIds: tooMany }), null);
  assert.equal(parseBotGroupPushEventRequest({ ...basePublish, onlineAccountIds: tooMany }), null);
  assert.equal(parseBotGroupPushEventRequest({ ...basePublish, mentionedAccountIds: [accountB, accountB] }), null);

  // Reject bpe_ eventId on group endpoint
  assert.equal(parseBotGroupPushEventRequest({ ...basePublish, eventId: botEventId }), null);

  // Reject excessive lifetime
  assert.equal(
    parseBotGroupPushEventRequest({ ...basePublish, expiresAt: now + BOT_PUSH_EVENT_LIFETIME_MS + 1 }),
    null,
  );

  // Revoke contract
  const revoke = {
    schemaVersion: 1,
    action: "revoke",
    requestId,
    eventId: groupEventId,
    expiresAt: now + 60_000,
  };
  assert.deepEqual(parseBotGroupPushEventRequest(revoke), revoke);
  assert.equal(parseBotGroupPushEventRequest({ ...revoke, eventId: botEventId }), null);

  const recorded = { schemaVersion: 1, eventId: groupEventId, state: "recorded", queued: 2, accepted: 0, invalidated: 0 };
  const revoked = { schemaVersion: 1, eventId: groupEventId, state: "revoked" };
  assert.deepEqual(parseBotGroupPushEventResponse(recorded), recorded);
  assert.deepEqual(parseBotGroupPushEventResponse(revoked), revoked);
  assert.equal(parseBotGroupPushEventResponse({ ...revoked, eventId: botEventId }), null);
});

test("group push preferences, status, provider data, and mixed-prefix rejection", () => {
  const prefsReq = {
    schemaVersion: 1,
    requestId,
    registrationId,
    channelGeneration: 2,
    nodeId,
    groupId,
    shared: true,
    revision: 1,
    kinds: ["bot/group-message", "bot/group-mention"],
  };
  assert.deepEqual(parseBotGroupPushPreferencesRequest(prefsReq), prefsReq);
  assert.equal(
    parseBotGroupPushPreferencesRequest({
      ...prefsReq,
      kinds: ["bot/group-confirm-request"],
    }),
    null,
  );
  assert.ok(
    parseBotGroupPushPreferencesRequest({
      ...prefsReq,
      shared: false,
      kinds: ["bot/group-message", "bot/group-confirm-request"],
    }),
  );

  const prefsRes = {
    schemaVersion: 1,
    revision: 1,
    subscriptions: [{ kind: "bot/group-message", subscriptionId: groupSubscriptionId }],
  };
  assert.deepEqual(parseBotGroupPushPreferencesResponse(prefsRes), prefsRes);
  assert.equal(
    parseBotGroupPushPreferencesResponse({
      ...prefsRes,
      subscriptions: [{ kind: "bot/group-message", subscriptionId: botSubscriptionId }],
    }),
    null,
  );

  const statusReq = { schemaVersion: 1, registrationId, nodeId, groupId, shared: false };
  assert.deepEqual(parseBotGroupPushStatusRequest(statusReq), statusReq);
  const statusRes = {
    schemaVersion: 1,
    nodeAvailable: true,
    channelGeneration: 2,
    channelActive: true,
    channelState: "active",
  };
  assert.deepEqual(parseBotGroupPushStatusResponse(statusRes), statusRes);

  const groupWire = {
    v: "1",
    deliveryId: groupDeliveryId,
    subscriptionId: groupSubscriptionId,
    eventId: groupEventId,
    channelGeneration: "2",
    expiresAt: "1780000030000",
  };
  assert.deepEqual(parseBotGroupPushProviderData(groupWire), groupWire);
  assert.equal(parseBotPushProviderData(groupWire), null);
  assert.equal(parseBotGroupPushProviderData({ ...groupWire, deliveryId: botDeliveryId }), null);
  assert.equal(parseBotGroupPushProviderData({ ...groupWire, subscriptionId: botSubscriptionId }), null);
  assert.equal(parseBotGroupPushProviderData({ ...groupWire, eventId: botEventId }), null);
});

test("resolve request and response support both bot (bpd_) and group (bgd_) targets", () => {
  const botReq = { schemaVersion: 1, registrationId, deliveryId: botDeliveryId };
  const groupReq = { schemaVersion: 1, registrationId, deliveryId: groupDeliveryId };
  assert.deepEqual(parseBotPushResolveRequest(botReq), botReq);
  assert.deepEqual(parseBotPushResolveRequest(groupReq), groupReq);
  assert.equal(parseBotPushResolveRequest({ ...botReq, deliveryId: `pd_${"d".repeat(32)}` }), null);

  const botRes = {
    schemaVersion: 1,
    targetKind: "bot",
    nodeId,
    botId,
    threadId: "thread_1",
    kind: "bot/turn-ended",
    eventId: botEventId,
    expiresAt: 1_780_000_030_000,
  };
  const parsedBot = parseBotPushResolveResponse(botRes);
  assert.ok(parsedBot && isBotPushBotResolveResponse(parsedBot));

  const groupRes = {
    schemaVersion: 1,
    targetKind: "group",
    nodeId,
    groupId,
    shared: true,
    kind: "bot/group-mention",
    eventId: groupEventId,
    expiresAt: 1_780_000_030_000,
  };
  const parsedGroup = parseBotPushResolveResponse(groupRes);
  assert.ok(parsedGroup && isBotPushGroupResolveResponse(parsedGroup));
  assert.equal(parseBotPushResolveResponse({ ...groupRes, eventId: botEventId }), null);
  assert.equal(parseBotPushResolveResponse({ ...groupRes, kind: "bot/group-confirm-request", confirmId: "cf_1" }), null);
});

test("real-time bot and group frames accept optional pushEventId and reject wrong prefix", () => {
  const confirm = {
    confirmId: "cf_1",
    turnId: "turn_1",
    toolCallId: "tc_1",
    toolName: "web_fetch",
    title: "Fetch",
    summary: "Fetch page",
    argsDigest: "a".repeat(64),
    argsPreview: {},
    createdAt: 1000,
    expiresAt: 2000,
  };
  const terminalFrame = {
    t: "bot/turn/terminal",
    turnId: "turn_1",
    requestId: "req_1",
    threadId: "thread_1",
    seq: 2,
    status: "completed",
    finishedAt: 2000,
    pushEventId: botEventId,
  };
  assert.equal(parseBotServerFrame(JSON.stringify(terminalFrame)).pushEventId, botEventId);
  assert.throws(() => parseBotServerFrame(JSON.stringify({ ...terminalFrame, pushEventId: groupEventId })));

  const confirmFrame = {
    t: "bot/confirm/request",
    turnId: "turn_1",
    threadId: "thread_1",
    seq: 1,
    confirmation: confirm,
    pushEventId: botEventId,
  };
  assert.equal(parseBotServerFrame(JSON.stringify(confirmFrame)).pushEventId, botEventId);
  assert.throws(() => parseBotServerFrame(JSON.stringify({ ...confirmFrame, pushEventId: groupEventId })));

  const groupMsg = {
    groupId,
    seq: 1,
    messageId: "msg_1",
    senderKind: "account",
    senderId: accountA,
    senderName: "Alice",
    text: "hi",
    createdAt: 1000,
  };
  const createdFrame = {
    t: "bot/group/message/created",
    groupId,
    message: groupMsg,
    pushEventId: groupEventId,
  };
  assert.equal(parseBotServerFrame(JSON.stringify(createdFrame)).pushEventId, groupEventId);
  assert.throws(() => parseBotServerFrame(JSON.stringify({ ...createdFrame, pushEventId: botEventId })));

  const chainTerminalFrame = {
    t: "bot/group/chain/terminal",
    groupId,
    chainId: "chain_1",
    seq: 3,
    status: "completed",
    finishedAt: 2000,
    pushEventId: groupEventId,
  };
  assert.equal(parseBotServerFrame(JSON.stringify(chainTerminalFrame)).pushEventId, groupEventId);
  assert.throws(() => parseBotServerFrame(JSON.stringify({ ...chainTerminalFrame, pushEventId: botEventId })));

  const groupConfirmFrame = {
    t: "bot/group/confirm/request",
    groupId,
    chainId: "chain_1",
    seq: 2,
    speakerBotId: botId,
    botName: "Alpha",
    turnId: "turn_1",
    confirmation: confirm,
    pushEventId: makeBotGroupPushEventId(nodeId, groupId, "bot/group-confirm-request", "cf_1", sha256Hex),
  };
  assert.ok(parseBotServerFrame(JSON.stringify(groupConfirmFrame)).pushEventId.startsWith("bge_"));
  assert.throws(() => parseBotServerFrame(JSON.stringify({ ...groupConfirmFrame, pushEventId: botEventId })));
});
