import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BOT_SHARED_GROUP_POLICY_TTL_MS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  isBotGroupPushEventId,
  makeBotGroupPushEventId,
  makeBotPushEventId,
  parseBotGroupPushEventRequest,
} from "@dsh-mobile/protocol";
import {
  BotAdmissionController,
  BotLedger,
  BotNotificationPublisher,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  projectUserBotDescriptor,
  signBotEnvelope,
  validateBotRuntimeConfig,
} from "../lib/index.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

const ALLOWED_PUBLISH_KEYS = [
  "action",
  "confirmId",
  "eventId",
  "expiresAt",
  "groupId",
  "groupKind",
  "kind",
  "mentionedAccountIds",
  "occurredAt",
  "onlineAccountIds",
  "policyRevision",
  "requestId",
  "schemaVersion",
  "senderAccountId",
];

function makeAccountId() {
  return `acc_${b64urlEncode(randomBytes(16))}`;
}

function registerBot(ledger, { nodeId, platformId, botId, ownerAccountId, now }) {
  const operationId = `op_${botId}_${randomBytes(4).toString("hex")}`;
  const def = ledger.beginPersonalOperation(
    {
      schemaVersion: 1,
      platformId,
      nodeId,
      botId,
      ownerAccountId,
      operationId,
      revision: 1,
      issuedAt: now,
      expiresAt: now + 60_000,
      change: { type: "upsert", displayName: "Secret Bot Title", avatar: null },
    },
    operationId,
  );
  ledger.finishPersonalOperation({
    operationId,
    botId,
    revision: 1,
    status: "applied",
    descriptor: projectUserBotDescriptor(def, ["mock/group"], ["core"]),
    error: null,
  });
}

function assertStrictGroupPublish(req, expectedKind, secrets = []) {
  assert.deepEqual(parseBotGroupPushEventRequest(req), req);
  assert.equal(req.action, "publish");
  assert.equal(req.kind, expectedKind);
  assert.equal(isBotGroupPushEventId(req.eventId), true);
  for (const key of Object.keys(req)) {
    assert.ok(ALLOWED_PUBLISH_KEYS.includes(key), `unexpected key: ${key}`);
  }
  const json = JSON.stringify(req);
  for (const secret of secrets) {
    assert.equal(json.includes(secret), false, `payload leaked secret: ${secret}`);
  }
}

function createGroupFixture(t, publisherOverrides = {}) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const dir = mkdtempSync(join(tmpdir(), "cetus-bot-group-notify-"));
  cleanup.defer(() => rmSync(dir, { recursive: true, force: true }));

  const now = 1_780_000_000_000;
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_group_notify";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_grp";
  const botId2 = "bot_grp_2";
  const ownerAccountId = makeAccountId();
  const memberAccountId = makeAccountId();
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const modelId = "mock/group";
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };

  const config = validateBotRuntimeConfig({
    nodeId,
    platformId,
    platformOrigin,
    dataDir: dir,
    listenHost: "127.0.0.1",
    listenPort: 0,
    models: [{ id: modelId }],
  });

  const ledger = new BotLedger(join(dir, "ledger.sqlite"), { now: () => now });
  cleanup.defer(() => ledger.close());
  registerBot(ledger, { nodeId, platformId, botId, ownerAccountId, now });
  registerBot(ledger, { nodeId, platformId, botId: botId2, ownerAccountId, now });
  ledger.advanceTrustedClock(now, now);
  ledger.saveTrustState(botTrustState(platformId, gatewayKey.publicKeyB64Url, now), now);

  const personalGroup = ledger.groups.createGroup({
    nodeId,
    ownerAccountId,
    title: "TOP_SECRET_PERSONAL_TITLE",
    routingMode: "auto",
    maxChainReplies: 2,
    botIds: [botId, botId2],
  });

  const sharedGroupId = "grp_shared_notify_01";
  const sharedPolicy = {
    groupId: sharedGroupId,
    ownerAccountId,
    title: "TOP_SECRET_SHARED_TITLE",
    groupEpoch: 1,
    membershipRevision: 2,
    botIds: [botId, botId2],
    members: [
      { accountId: ownerAccountId, role: "owner", displayName: "Owner Nickname", accountEpoch: 1, memberEpoch: 1 },
      { accountId: memberAccountId, role: "member", displayName: "Member Nickname", accountEpoch: 1, memberEpoch: 2 },
    ],
  };
  ledger.groups.applySharedGroups(nodeId, [sharedPolicy]);

  let policyRevision = 1;
  const buildPolicy = (patch = {}) => {
    const rev = patch.policyRevision ?? policyRevision++;
    return signBotEnvelope(
      {
        schemaVersion: 1,
        purpose: "bot-policy",
        issuer: platformId,
        audience: { kind: "bot-node", nodeId },
        kid: botKid(gatewayKey.publicKeyB64Url),
        payload: {
          schemaVersion: 1,
          nodeId,
          issuedAt: now - 1_000,
          expiresAt: now + 3_600_000,
          policyRevision: rev,
          nodeEpoch: 1,
          nodeStatus: patch.nodeStatus ?? "enabled",
          nodeApproval: patch.nodeApproval ?? "approved",
          revokedLoginSessions: [],
          bots: [
            {
              botId,
              status: "enabled",
              definitionRevision: 1,
              allowedModels: [modelId],
              capabilityPacks: ["core"],
            },
          ],
          accountPolicies: patch.accountPolicies ?? [
            {
              accountId: ownerAccountId,
              status: patch.ownerPolicyStatus ?? "enabled",
              policyRevision: rev,
              permissions: { search: false, browser: false, schedules: false, connectors: false, multiUserGroups: true },
              allowedModels: [modelId],
              defaultModel: modelId,
              quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
            },
            {
              accountId: memberAccountId,
              status: "enabled",
              policyRevision: rev,
              permissions: { search: false, browser: false, schedules: false, connectors: false, multiUserGroups: true },
              allowedModels: [modelId],
              defaultModel: modelId,
              quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
            },
          ],
          grants: [
            { botId, accountId: ownerAccountId, role: "user", status: "enabled", grantEpoch: 1 },
          ],
          subjectEpochs: patch.subjectEpochs ?? [
            {
              nodeId,
              botId,
              accountId: ownerAccountId,
              registrationId,
              deviceId,
              devicePublicKey: deviceKey.publicKeyB64Url,
              deviceKeyFingerprint: deviceKey.fingerprint,
              authEpoch,
              accountStatus: patch.ownerStatus ?? "active",
              registrationStatus: "enabled",
              registrationApproval: "approved",
            },
          ],
          sharedGroups: patch.sharedGroups ?? [sharedPolicy],
          sharedGroupsExpiresAt: now + Math.min(3_600_000, BOT_SHARED_GROUP_POLICY_TTL_MS - 1_000),
        },
      },
      gatewayKey.privateKey,
    );
  };

  const admission = new BotAdmissionController({
    config,
    nodeKeyPair: nodeKey,
    ledger,
    getTime: () => ({ now, lastTrustedNow: now, trusted: true }),
  });
  admission.applySignedPolicy(buildPolicy());

  const sentGroup = [];
  const publisher = new BotNotificationPublisher({
    nodeId,
    admission,
    publishEvent: async req => ({ schemaVersion: 1, eventId: req.eventId, state: "recorded" }),
    publishGroupEvent: async req => {
      sentGroup.push(req);
      return { schemaVersion: 1, eventId: req.eventId, state: req.action === "revoke" ? "revoked" : "recorded" };
    },
    now: () => now,
    retryDelayMs: 5,
    ...publisherOverrides,
  });
  cleanup.defer(() => publisher.stop());

  return {
    now,
    nodeId,
    botId,
    ownerAccountId,
    memberAccountId,
    personalGroup,
    sharedGroupId,
    sharedPolicy,
    ledger,
    admission,
    buildPolicy,
    publisher,
    sentGroup,
  };
}

test("personal group push payloads are deterministic, zero-content, and carry ownerAccountId as senderAccountId", async t => {
  const fx = createGroupFixture(t);
  const secrets = ["TOP_SECRET_PERSONAL_TITLE", "Owner Nickname", "Secret Bot Title"];

  assert.equal(
    fx.publisher.notifyGroupMessage({
      groupId: fx.personalGroup.groupId,
      groupKind: "personal",
      stableKey: "chain:ch_1",
      ownerAccountId: fx.ownerAccountId,
      onlineAccountIds: [fx.ownerAccountId, fx.ownerAccountId],
      at: fx.now,
    }),
    true,
  );
  assert.equal(
    fx.publisher.notifyGroupConfirmRequest({
      groupId: fx.personalGroup.groupId,
      ownerAccountId: fx.ownerAccountId,
      confirmId: "cfm_1",
      expiresAt: fx.now + 60_000,
      at: fx.now,
    }),
    true,
  );
  assert.equal(
    fx.publisher.revokeGroupConfirmNotification({
      groupId: fx.personalGroup.groupId,
      confirmId: "cfm_1",
      at: fx.now,
    }),
    true,
  );

  await fx.publisher.flush();
  assert.equal(fx.sentGroup.length, 3);

  const [msg, cfm, rev] = fx.sentGroup;
  assertStrictGroupPublish(msg, "bot/group-message", secrets);
  assert.equal(msg.senderAccountId, fx.ownerAccountId);
  assert.deepEqual(msg.onlineAccountIds, [fx.ownerAccountId]);
  assert.equal(
    msg.eventId,
    makeBotGroupPushEventId(fx.nodeId, fx.personalGroup.groupId, "bot/group-message", "chain:ch_1", nodeSha256Hex),
  );

  assertStrictGroupPublish(cfm, "bot/group-confirm-request", secrets);
  assert.equal(cfm.senderAccountId, fx.ownerAccountId);
  assert.equal(cfm.confirmId, "cfm_1");
  assert.equal(
    cfm.eventId,
    makeBotGroupPushEventId(fx.nodeId, fx.personalGroup.groupId, "bot/group-confirm-request", "confirm:cfm_1", nodeSha256Hex),
  );

  assert.equal(rev.action, "revoke");
  assert.equal(rev.eventId, cfm.eventId);
});

test("shared group push enforces bounded lists, rejects confirm cards, and aligns eventIds", async t => {
  const fx = createGroupFixture(t);
  const secrets = ["TOP_SECRET_SHARED_TITLE", "Owner Nickname", "Member Nickname"];

  // Confirm cards are strictly forbidden in shared collaboration groups.
  const manyIds = Array.from({ length: 20 }, () => makeAccountId());
  assert.equal(
    fx.publisher.notifyGroupMention({
      groupId: fx.sharedGroupId,
      groupKind: "shared",
      stableKey: "msg:m_1",
      senderAccountId: fx.ownerAccountId,
      mentionedAccountIds: [fx.memberAccountId, fx.memberAccountId, ...manyIds],
      onlineAccountIds: [fx.ownerAccountId, ...manyIds],
      at: fx.now,
    }),
    true,
  );
  assert.equal(
    fx.publisher.notifyGroupMessage({
      groupId: fx.sharedGroupId,
      groupKind: "shared",
      stableKey: "msg:m_1",
      senderAccountId: fx.ownerAccountId,
      mentionedAccountIds: [fx.memberAccountId],
      at: fx.now,
    }),
    true,
  );
  // Attempting confirm request with shared groupId fails access check (group_kind_mismatch).
  assert.equal(
    fx.publisher.notifyGroupConfirmRequest({
      groupId: fx.sharedGroupId,
      ownerAccountId: fx.ownerAccountId,
      confirmId: "cfm_shared",
      expiresAt: fx.now + 60_000,
      at: fx.now,
    }),
    false,
  );

  await fx.publisher.flush();
  assert.equal(fx.sentGroup.length, 2);

  const [mention, msg] = fx.sentGroup;
  assertStrictGroupPublish(mention, "bot/group-mention", secrets);
  assert.equal(mention.mentionedAccountIds.length, 16);
  assert.equal(mention.onlineAccountIds.length, 16);
  assert.equal(
    mention.eventId,
    makeBotGroupPushEventId(fx.nodeId, fx.sharedGroupId, "bot/group-mention", "msg:m_1", nodeSha256Hex),
  );

  assertStrictGroupPublish(msg, "bot/group-message", secrets);
  assert.deepEqual(msg.mentionedAccountIds, [fx.memberAccountId]);
  assert.equal(msg.senderAccountId, fx.ownerAccountId);
  assert.equal(
    msg.eventId,
    makeBotGroupPushEventId(fx.nodeId, fx.sharedGroupId, "bot/group-message", "msg:m_1", nodeSha256Hex),
  );
});

test("group push rechecks access and policyRevision before drain, and blocks revoked/dissolved groups", async t => {
  let attempt = 0;
  let fx;
  fx = createGroupFixture(t, {
    publishGroupEvent: async req => {
      attempt += 1;
      if (attempt === 1) {
        fx.admission.applySignedPolicy(fx.buildPolicy({ policyRevision: 5 }));
        const err = new Error("transient failure");
        err.status = 503;
        throw err;
      }
      fx.sentGroup.push(req);
      return { schemaVersion: 1, eventId: req.eventId, state: "recorded" };
    },
  });

  // Enqueue while authorized; first attempt fails transiently while policy advances to rev 5.
  assert.equal(
    fx.publisher.notifyGroupMessage({
      groupId: fx.sharedGroupId,
      groupKind: "shared",
      stableKey: "msg:m_rev",
      senderAccountId: fx.ownerAccountId,
      at: fx.now,
    }),
    true,
  );
  await fx.publisher.flush();
  assert.equal(fx.sentGroup.length, 1);
  assert.equal(fx.sentGroup[0].policyRevision, 5);

  // Remove shared group from policy -> blocked immediately.
  fx.admission.applySignedPolicy(fx.buildPolicy({ policyRevision: 6, sharedGroups: [] }));
  assert.equal(
    fx.publisher.notifyGroupMessage({
      groupId: fx.sharedGroupId,
      groupKind: "shared",
      stableKey: "msg:m_gone",
      senderAccountId: fx.ownerAccountId,
      at: fx.now,
    }),
    false,
  );

  // Disable owner account policy -> personal group blocked immediately.
  fx.admission.applySignedPolicy(fx.buildPolicy({ policyRevision: 7, ownerPolicyStatus: "disabled", sharedGroups: [] }));
  assert.equal(
    fx.publisher.notifyGroupMessage({
      groupId: fx.personalGroup.groupId,
      groupKind: "personal",
      stableKey: "chain:ch_blocked",
      ownerAccountId: fx.ownerAccountId,
      at: fx.now,
    }),
    false,
  );
  await fx.publisher.flush();
  assert.equal(fx.sentGroup.length, 1);
});

test("group push silently degrades on legacy Gateway 404/405/501 without retrying", async t => {
  for (const status of [404, 405, 501]) {
    let calls = 0;
    const fx = createGroupFixture(t, {
      publishGroupEvent: async () => {
        calls += 1;
        const err = new Error(`HTTP ${status}`);
        err.status = status;
        throw err;
      },
    });
    assert.equal(
      fx.publisher.notifyGroupMessage({
        groupId: fx.personalGroup.groupId,
        groupKind: "personal",
        stableKey: `chain:legacy_${status}`,
        ownerAccountId: fx.ownerAccountId,
        at: fx.now,
      }),
      true,
    );
    await fx.publisher.flush();
    assert.equal(calls, 1);
    assert.equal(
      fx.publisher.notifyGroupMessage({
        groupId: fx.personalGroup.groupId,
        groupKind: "personal",
        stableKey: `chain:legacy_after_${status}`,
        ownerAccountId: fx.ownerAccountId,
        at: fx.now,
      }),
      false,
    );
  }
});

test("makeBotPushEventId aligns 1:1 and group pushEventId algorithms", () => {
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const a = makeBotPushEventId(nodeId, "bot_1", "bot/turn-ended", "t_1", "bot_1:acc_1:turn_1", nodeSha256Hex);
  const b = makeBotPushEventId(nodeId, "bot_1", "bot/turn-ended", "t_1", "bot_1:acc_1:turn_1", nodeSha256Hex);
  assert.equal(a, b);
  assert.equal(a.startsWith("bpe_"), true);
  const g = makeBotGroupPushEventId(nodeId, "grp_1", "bot/group-message", "chain:ch_1", nodeSha256Hex);
  assert.equal(g.startsWith("bge_"), true);
});
