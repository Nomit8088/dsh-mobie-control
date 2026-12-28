import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  BOT_CAP_CORE,
  BOT_CAP_THREADS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  computeBotBindingId,
  parseBotPushEventRequest,
} from "@dsh-mobile/protocol";
import {
  BotAdmissionController,
  BotAppHandshakeClient,
  BotLedger,
  BotNotificationPublisher,
  createBotRuntimeServer,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  projectUserBotDescriptor,
  signBotEnvelope,
  validateBotRuntimeConfig,
} from "../lib/index.js";
import { connectWs } from "./p7-transport-fixture.mjs";
import { removeEngineFixtureDir } from "./engine-fixture-cleanup.mjs";
import { botKid, botTrustState } from "./trust-helper.mjs";

const ALLOWED_PUBLISH_KEYS = [
  "accountId",
  "action",
  "botId",
  "confirmId",
  "eventId",
  "expiresAt",
  "kind",
  "occurredAt",
  "online",
  "policyRevision",
  "requestId",
  "schemaVersion",
  "threadId",
];

function assertStrictPublishRequest(request, expectedKind, secrets = []) {
  assert.deepEqual(parseBotPushEventRequest(request), request, `invalid push request: ${JSON.stringify(request)}`);
  assert.equal(request.action, "publish");
  assert.equal(request.kind, expectedKind);
  for (const key of Object.keys(request)) {
    assert.ok(ALLOWED_PUBLISH_KEYS.includes(key), `unexpected publish key: ${key}`);
  }
  const serialized = JSON.stringify(request);
  for (const secret of secrets) {
    assert.equal(serialized.includes(secret), false, `publish payload leaked secret: ${secret}`);
  }
}

function registerUserBot(ledger, { nodeId, platformId, botId, ownerAccountId, displayName, revision = 1, now }) {
  const operationId = `op_${botId}_${revision}_${randomBytes(4).toString("hex")}`;
  const definition = ledger.beginPersonalOperation(
    {
      schemaVersion: 1,
      platformId,
      nodeId,
      botId,
      ownerAccountId,
      operationId,
      revision,
      issuedAt: now,
      expiresAt: now + 60_000,
      change: { type: "upsert", displayName, avatar: null },
    },
    operationId,
  );
  ledger.finishPersonalOperation({
    operationId,
    botId,
    revision,
    status: "applied",
    descriptor: projectUserBotDescriptor(definition, ["mock/notify"], ["core"]),
    error: null,
  });
  return definition;
}

function createPolicyFixture(t, initialPermissions = {}) {
  // Dispose clients, runtime and SQLite before removing the data directory, even on failure.
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const dir = mkdtempSync(join(tmpdir(), "cetus-bot-notifications-"));
  cleanup.defer(() => removeEngineFixtureDir(dir));

  const now = 1_780_000_000_000;
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_bot_notify";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_notify";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const modelId = "mock/notify";
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };

  const getTime = () => ({ now, lastTrustedNow: now, trusted: true });
  const sign = (purpose, payload) =>
    signBotEnvelope(
      {
        schemaVersion: 1,
        purpose,
        issuer: platformId,
        audience: { kind: "bot-node", nodeId },
        kid: botKid(gatewayKey.publicKeyB64Url),
        payload: {
          schemaVersion: 1,
          nodeId,
          issuedAt: now - 1_000,
          expiresAt: now + 3_600_000,
          ...payload,
        },
      },
      gatewayKey.privateKey,
    );

  let policyRevision = 1;
  const buildPolicy = (patch = {}) => {
    const rev = patch.policyRevision ?? policyRevision++;
    return sign("bot-policy", {
      policyRevision: rev,
      nodeEpoch: 1,
      nodeStatus: patch.nodeStatus ?? "enabled",
      nodeApproval: patch.nodeApproval ?? "approved",
      revokedLoginSessions: [],
      bots: patch.bots ?? [
        {
          botId,
          status: patch.botStatus ?? "enabled",
          definitionRevision: 1,
          allowedModels: [modelId],
          capabilityPacks: ["core"],
        },
      ],
      accountPolicies: patch.accountPolicies ?? [
        {
          accountId,
          status: patch.accountPolicyStatus ?? "enabled",
          policyRevision: rev,
          permissions: {
            search: false,
            browser: false,
            schedules: false,
            connectors: false,
            ...initialPermissions,
            ...(patch.permissions ?? {}),
          },
          allowedModels: [modelId],
          defaultModel: modelId,
          quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
        },
      ],
      grants: patch.grants ?? [
        {
          botId,
          accountId,
          role: "user",
          status: patch.grantStatus ?? "enabled",
          grantEpoch: authEpoch.botGrant,
        },
      ],
      subjectEpochs: patch.subjectEpochs ?? [
        {
          nodeId,
          botId,
          accountId,
          registrationId,
          deviceId,
          devicePublicKey: deviceKey.publicKeyB64Url,
          deviceKeyFingerprint: deviceKey.fingerprint,
          authEpoch,
          accountStatus: patch.accountStatus ?? "active",
          registrationStatus: "enabled",
          registrationApproval: "approved",
        },
      ],
    });
  };

  const config = validateBotRuntimeConfig({
    nodeId,
    platformId,
    platformOrigin,
    dataDir: dir,
    listenHost: "127.0.0.1",
    listenPort: 0,
    models: [{ id: modelId }],
  });

  return {
    cleanup,
    dir,
    now,
    getTime,
    gatewayKey,
    nodeKey,
    deviceKey,
    platformId,
    platformOrigin,
    nodeId,
    botId,
    accountId,
    registrationId,
    deviceId,
    loginSessionId,
    modelId,
    authEpoch,
    config,
    keyset: botTrustState(platformId, gatewayKey.publicKeyB64Url, now),
    buildPolicy,
    sign,
  };
}

function createUnitPublisher(t, initialPermissions = {}, publisherOverrides = {}) {
  const fx = createPolicyFixture(t, initialPermissions);
  const ledger = new BotLedger(join(fx.dir, "ledger.sqlite"), { now: () => fx.now });
  fx.cleanup.defer(() => ledger.close());
  registerUserBot(ledger, {
    nodeId: fx.nodeId,
    platformId: fx.platformId,
    botId: fx.botId,
    ownerAccountId: fx.accountId,
    displayName: "Notify Bot",
    now: fx.now,
  });
  ledger.advanceTrustedClock(fx.now, fx.now);
  ledger.saveTrustState(fx.keyset, fx.now);

  const admission = new BotAdmissionController({
    config: fx.config,
    nodeKeyPair: fx.nodeKey,
    ledger,
    getTime: fx.getTime,
  });
  admission.applySignedPolicy(fx.buildPolicy());

  const sent = [];
  const defaultPublish = async request => {
    sent.push(request);
    return {
      schemaVersion: 1,
      eventId: request.eventId,
      state: request.action === "revoke" ? "revoked" : "recorded",
      ...(request.action === "publish" ? { queued: 1, accepted: 0, invalidated: 0 } : {}),
    };
  };

  const publisher = new BotNotificationPublisher({
    nodeId: fx.nodeId,
    admission,
    now: () => fx.now,
    retryDelayMs: publisherOverrides.retryDelayMs ?? 20,
    maxRetries: publisherOverrides.maxRetries ?? 3,
    publishEvent: publisherOverrides.publishEvent
      ? req => publisherOverrides.publishEvent(req, sent)
      : defaultPublish,
  });
  fx.cleanup.defer(() => publisher.stop());

  return { fx, ledger, admission, publisher, sent };
}

test("accounts without permissions.schedules can publish turn-ended and confirm-request but not schedule-fired", async t => {
  const { fx, publisher, sent } = createUnitPublisher(t, { schedules: false });
  const secrets = [
    "SECRET_USER_PROMPT_123",
    "SECRET_MODEL_REPLY_456",
    "SECRET_TOOL_ARGS_789",
    "/Users/alice/private/key.pem",
  ];

  const turnOk = publisher.notifyTurnEnded({
    botId: fx.botId,
    accountId: fx.accountId,
    threadId: "thread_main",
    turnId: "turn_001",
    at: fx.now,
    // Decoy content fields must never escape into the publish payload.
    text: secrets[0],
    prompt: secrets[1],
    toolArgs: secrets[2],
    localPath: secrets[3],
  });
  const confirmOk = publisher.notifyConfirmRequest({
    botId: fx.botId,
    accountId: fx.accountId,
    threadId: "thread_main",
    turnId: "turn_002",
    confirmId: "cfm_001",
    expiresAt: fx.now + 60_000,
    at: fx.now,
    text: secrets[0],
    prompt: secrets[1],
    toolArgs: secrets[2],
    localPath: secrets[3],
  });
  const scheduleOk = publisher.notifyScheduleFired({
    botId: fx.botId,
    accountId: fx.accountId,
    threadId: "thread_main",
    scheduleId: "sched_001",
    runId: "run_001",
    at: fx.now,
  });

  await publisher.flush();

  assert.equal(turnOk, true);
  assert.equal(confirmOk, true);
  assert.equal(scheduleOk, false);
  assert.equal(sent.length, 2);

  assertStrictPublishRequest(sent[0], "bot/turn-ended", secrets);
  assert.equal(Object.hasOwn(sent[0], "online"), false);

  assertStrictPublishRequest(sent[1], "bot/confirm-request", secrets);
  assert.equal(sent[1].confirmId, "cfm_001");
  assert.equal(Object.hasOwn(sent[1], "online"), false);
});

test("buildPublish rejects immediately when account, bot, or grant is disabled", async t => {
  const cases = [
    { name: "account_status_disabled", patch: { accountStatus: "disabled" } },
    { name: "account_policy_disabled", patch: { accountPolicyStatus: "disabled" } },
    { name: "bot_disabled", patch: { botStatus: "disabled" } },
    { name: "grant_disabled", patch: { grantStatus: "disabled" } },
  ];

  for (const tc of cases) {
    await t.test(tc.name, async st => {
      const { fx, admission, publisher, sent } = createUnitPublisher(st, { schedules: false });
      admission.applySignedPolicy(fx.buildPolicy(tc.patch));

      assert.equal(
        publisher.notifyTurnEnded({
          botId: fx.botId,
          accountId: fx.accountId,
          threadId: "thread_main",
          turnId: "turn_denied",
          at: fx.now,
          online: false,
        }),
        false,
      );
      assert.equal(
        publisher.notifyConfirmRequest({
          botId: fx.botId,
          accountId: fx.accountId,
          threadId: "thread_main",
          turnId: "turn_denied_2",
          confirmId: "cfm_denied",
          expiresAt: fx.now + 60_000,
          at: fx.now,
          online: true,
        }),
        false,
      );
      await publisher.flush();
      assert.equal(sent.length, 0);
    });
  }
});

test("drain drops queued notifications when account, bot, or schedule access is revoked during retry backoff", async t => {
  // 1. Account revoked while turn-ended waits to retry
  await t.test("turn-ended dropped on account disable", async st => {
    let attempts = 0;
    const { fx, admission, publisher, sent } = createUnitPublisher(
      st,
      { schedules: false },
      {
        retryDelayMs: 25,
        publishEvent: async req => {
          attempts += 1;
          sent.push(req);
          if (attempts === 1) {
            admission.applySignedPolicy(fx.buildPolicy({ accountStatus: "disabled" }));
            throw new Error("transient network failure");
          }
          return { schemaVersion: 1, eventId: req.eventId, state: "recorded", queued: 1, accepted: 0, invalidated: 0 };
        },
      },
    );

    assert.equal(
      publisher.notifyTurnEnded({
        botId: fx.botId,
        accountId: fx.accountId,
        threadId: "thread_main",
        turnId: "turn_retry_revoke_acc",
        at: fx.now,
        online: false,
      }),
      true,
    );
    await publisher.flush();
    assert.equal(attempts, 1);
    assert.equal(sent.length, 1);
  });

  // 2. Bot disabled while confirm-request waits to retry
  await t.test("confirm-request dropped on bot disable", async st => {
    let attempts = 0;
    const { fx, admission, publisher, sent } = createUnitPublisher(
      st,
      { schedules: false },
      {
        retryDelayMs: 25,
        publishEvent: async req => {
          attempts += 1;
          sent.push(req);
          if (attempts === 1) {
            admission.applySignedPolicy(fx.buildPolicy({ botStatus: "disabled" }));
            throw new Error("transient network failure");
          }
          return { schemaVersion: 1, eventId: req.eventId, state: "recorded", queued: 1, accepted: 0, invalidated: 0 };
        },
      },
    );

    assert.equal(
      publisher.notifyConfirmRequest({
        botId: fx.botId,
        accountId: fx.accountId,
        threadId: "thread_main",
        turnId: "turn_retry_revoke_bot",
        confirmId: "cfm_retry_revoke_bot",
        expiresAt: fx.now + 60_000,
        at: fx.now,
        online: true,
      }),
      true,
    );
    await publisher.flush();
    assert.equal(attempts, 1);
    assert.equal(sent.length, 1);
  });

  // 3. Schedule permission revoked while schedule-fired waits to retry
  await t.test("schedule-fired dropped when permissions.schedules is revoked", async st => {
    let attempts = 0;
    const { fx, admission, publisher, sent } = createUnitPublisher(
      st,
      { schedules: true },
      {
        retryDelayMs: 25,
        publishEvent: async req => {
          attempts += 1;
          sent.push(req);
          if (attempts === 1) {
            admission.applySignedPolicy(fx.buildPolicy({ permissions: { schedules: false } }));
            throw new Error("transient network failure");
          }
          return { schemaVersion: 1, eventId: req.eventId, state: "recorded", queued: 1, accepted: 0, invalidated: 0 };
        },
      },
    );

    assert.equal(
      publisher.notifyScheduleFired({
        botId: fx.botId,
        accountId: fx.accountId,
        threadId: "thread_main",
        scheduleId: "sched_retry",
        runId: "run_retry",
        at: fx.now,
      }),
      true,
    );
    await publisher.flush();
    assert.equal(attempts, 1);
    assert.equal(sent.length, 1);
  });

  // 4. Policy revision bump keeps retrying with updated policyRevision, new requestId, and preserved online flag
  await t.test("turn-ended refreshes policyRevision and preserves online on retry", async st => {
    let attempts = 0;
    const { fx, admission, publisher, sent } = createUnitPublisher(
      st,
      { schedules: false },
      {
        retryDelayMs: 25,
        publishEvent: async req => {
          attempts += 1;
          sent.push(req);
          if (attempts === 1) {
            admission.applySignedPolicy(fx.buildPolicy({ policyRevision: 2 }));
            throw new Error("transient network failure");
          }
          return { schemaVersion: 1, eventId: req.eventId, state: "recorded", queued: 1, accepted: 0, invalidated: 0 };
        },
      },
    );

    assert.equal(
      publisher.notifyTurnEnded({
        botId: fx.botId,
        accountId: fx.accountId,
        threadId: "thread_main",
        turnId: "turn_retry_refresh",
        at: fx.now,
        online: true,
      }),
      true,
    );
    await publisher.flush();
    assert.equal(attempts, 2);
    assert.equal(sent[0].policyRevision, 1);
    assert.equal(sent[0].online, true);
    assert.equal(sent[1].policyRevision, 2);
    assert.equal(sent[1].online, true);
    assert.notEqual(sent[1].requestId, sent[0].requestId);
    assertStrictPublishRequest(sent[1], "bot/turn-ended");
  });
});

test("online boolean is faithfully passed through for turn-ended and confirm-request", async t => {
  const { fx, publisher, sent } = createUnitPublisher(t, { schedules: false });

  for (const online of [true, false, undefined]) {
    const suffix = online === undefined ? "omitted" : String(online);
    assert.equal(
      publisher.notifyTurnEnded({
        botId: fx.botId,
        accountId: fx.accountId,
        threadId: "thread_main",
        turnId: `turn_online_${suffix}`,
        at: fx.now,
        ...(online !== undefined ? { online } : {}),
      }),
      true,
    );
    assert.equal(
      publisher.notifyConfirmRequest({
        botId: fx.botId,
        accountId: fx.accountId,
        threadId: "thread_main",
        turnId: `turn_cfm_${suffix}`,
        confirmId: `cfm_online_${suffix}`,
        expiresAt: fx.now + 60_000,
        at: fx.now,
        ...(online !== undefined ? { online } : {}),
      }),
      true,
    );
  }
  await publisher.flush();

  assert.equal(sent.length, 6);
  const expected = [
    ["bot/turn-ended", true],
    ["bot/confirm-request", true],
    ["bot/turn-ended", false],
    ["bot/confirm-request", false],
    ["bot/turn-ended", undefined],
    ["bot/confirm-request", undefined],
  ];
  for (let i = 0; i < expected.length; i += 1) {
    const [kind, online] = expected[i];
    assertStrictPublishRequest(sent[i], kind);
    if (online === undefined) {
      assert.equal(Object.hasOwn(sent[i], "online"), false);
    } else {
      assert.equal(Object.hasOwn(sent[i], "online"), true);
      assert.equal(sent[i].online, online);
    }
  }
});

test("createBotRuntimeServer forwards active WS connection state as online for confirm-request and turn-ended", async t => {
  const fx = createPolicyFixture(t, { schedules: false });
  const secrets = ["TOP_SECRET_USER_TEXT", "TOP_SECRET_REPLY_TEXT", "TOP_SECRET_TOOL_ARG"];

  let callIndex = 0;
  const releaseOfflineTurnEnd = Promise.withResolvers();
  const offlineTurnEndStarted = Promise.withResolvers();
  const releaseOfflineConfirm = Promise.withResolvers();
  const offlineConfirmStarted = Promise.withResolvers();

  const mockModel = {
    specificationVersion: "v2",
    provider: "notify-mock",
    modelId: "notify",
    supportedUrls: {},
    async doStream() {
      callIndex += 1;
      const idx = callIndex;
      const stream = new ReadableStream({
        async start(controller) {
          if (idx === 1) {
            // Online turn: emits confirm-request while client WS stays connected.
            controller.enqueue({
              type: "tool-call",
              toolCallId: "tc_online_1",
              toolName: "bot_notify_probe",
              input: JSON.stringify({ note: secrets[2] }),
            });
            controller.enqueue({
              type: "finish",
              finishReason: "tool-calls",
              usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 },
            });
            controller.close();
            return;
          }
          if (idx === 2) {
            // Follow-up text after confirmation is declined (still online).
            controller.enqueue({ type: "text-start", id: "t1" });
            controller.enqueue({ type: "text-delta", id: "t1", delta: secrets[1] });
            controller.enqueue({ type: "text-end", id: "t1" });
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 },
            });
            controller.close();
            return;
          }
          if (idx === 3) {
            // Offline turn-ended: waits until client disconnects, then completes with plain text.
            offlineTurnEndStarted.resolve();
            await releaseOfflineTurnEnd.promise;
            controller.enqueue({ type: "text-start", id: "t2" });
            controller.enqueue({ type: "text-delta", id: "t2", delta: secrets[1] });
            controller.enqueue({ type: "text-end", id: "t2" });
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 },
            });
            controller.close();
            return;
          }
          // Offline confirm-request: waits until client disconnects, then emits confirm-request.
          offlineConfirmStarted.resolve();
          await releaseOfflineConfirm.promise;
          controller.enqueue({
            type: "tool-call",
            toolCallId: "tc_offline_1",
            toolName: "bot_notify_probe",
            input: JSON.stringify({ note: secrets[2] }),
          });
          controller.enqueue({
            type: "finish",
            finishReason: "tool-calls",
            usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 },
          });
          controller.close();
        },
      });
      return { stream };
    },
    async doGenerate() {
      return {
        content: [{ type: "text", text: "ok" }],
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        warnings: [],
      };
    },
  };

  const runtime = createBotRuntimeServer({
    config: fx.config,
    nodeKeyPair: fx.nodeKey,
    getTime: fx.getTime,
    modelResolver: () => mockModel,
    extraToolsProvider: () => ({
      bot_notify_probe: createTool({
        id: "bot_notify_probe",
        description: "Test-only guarded confirmation probe tool.",
        inputSchema: z.object({ note: z.string() }),
        requireApproval: true,
        execute: async () => ({ ok: true }),
      }),
    }),
    platformSync: {
      enabled: true,
      autoStart: false,
      notificationRetryDelayMs: 10,
    },
  });
  fx.cleanup.defer(async () => {
    releaseOfflineTurnEnd.resolve();
    releaseOfflineConfirm.resolve();
    await runtime.stop();
  });

  const captured = [];
  assert.ok(runtime.platformSync, "platformSync must be created when enabled");
  assert.ok(runtime.notifications, "notifications must be created when platformSync is enabled");
  runtime.platformSync.publishPushEvent = async request => {
    captured.push(request);
    return {
      schemaVersion: 1,
      eventId: request.eventId,
      state: request.action === "revoke" ? "revoked" : "recorded",
      ...(request.action === "publish" ? { queued: 1, accepted: 0, invalidated: 0 } : {}),
    };
  };

  const def = registerUserBot(runtime.ledger, {
    nodeId: fx.nodeId,
    platformId: fx.platformId,
    botId: fx.botId,
    ownerAccountId: fx.accountId,
    displayName: "Runtime Notify Bot",
    now: fx.now,
  });
  runtime.engine.loadPersonalBot(def);
  runtime.ledger.advanceTrustedClock(fx.now, fx.now);
  runtime.ledger.saveTrustState(fx.keyset, fx.now);
  runtime.admission.applySignedPolicy(fx.buildPolicy());

  const { url } = await runtime.start();

  const openClient = async () => {
    const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
    const coords = {
      platformId: fx.platformId,
      platformOrigin: fx.platformOrigin,
      nodeId: fx.nodeId,
      botId: fx.botId,
      accountId: fx.accountId,
      registrationId: fx.registrationId,
      deviceId: fx.deviceId,
      deviceKeyFingerprint: fx.deviceKey.fingerprint,
    };
    const binding = {
      ...coords,
      schemaVersion: 1,
      bindingId: computeBotBindingId(coords, nodeSha256Hex),
      transport: "public-wss",
      socketUrl: "wss://bots.example.com/bot/v1",
      tlsSpkiSha256B64: null,
      nodePublicKey: fx.nodeKey.publicKeyB64Url,
      nodeKeyFingerprint: fx.nodeKey.fingerprint,
      definitionRevision: 1,
      grantEpoch: fx.authEpoch.botGrant,
      leaseId,
      expiresAt: fx.now + 3_600_000,
    };
    const lease = fx.sign("bot-lease", {
      botId: fx.botId,
      accountId: fx.accountId,
      registrationId: fx.registrationId,
      deviceId: fx.deviceId,
      deviceKeyFingerprint: fx.deviceKey.fingerprint,
      leaseId,
      loginSessionId: fx.loginSessionId,
      authEpoch: fx.authEpoch,
      policyRevision: 1,
      loginAbsoluteExpiresAt: fx.now + 86_400_000,
    });
    const client = connectWs(url);
    fx.cleanup.defer(() => client.close());
    await client.waitOpen();
    const reply = await client.handshake(
      new BotAppHandshakeClient({
        binding,
        lease,
        deviceKeyPair: fx.deviceKey,
        time: fx.getTime,
      }),
      [BOT_CAP_CORE, BOT_CAP_THREADS],
    );
    assert.equal(reply.t, "bot/accepted", JSON.stringify(reply));
    return client;
  };

  // Scenario 1: Active WS connection stays open -> confirm-request & turn-ended both carry online: true.
  const c1 = await openClient();
  const send1 = await c1.rpc("bot/turn/send", { requestId: "req_notify_online", text: secrets[0] });
  assert.equal(send1.ok, true, JSON.stringify(send1));

  const confirmFrame = await c1.waitForFrame(f => f.t === "bot/confirm/request");
  const declineRes = await c1.rpc("bot/confirm/respond", {
    confirmId: confirmFrame.confirmation.confirmId,
    turnId: confirmFrame.turnId,
    toolCallId: confirmFrame.confirmation.toolCallId,
    argsDigest: confirmFrame.confirmation.argsDigest,
    decision: { approved: false },
  });
  assert.equal(declineRes.ok, true, JSON.stringify(declineRes));
  const term1 = await c1.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === send1.value.turnId);
  assert.equal(term1.status, "completed");
  await runtime.notifications.flush();

  const onlinePublishes = captured.filter(r => r.action === "publish");
  const onlineConfirm = onlinePublishes.find(r => r.kind === "bot/confirm-request");
  const onlineTurn = onlinePublishes.find(r => r.kind === "bot/turn-ended");
  assert.ok(onlineConfirm, `expected online confirm-request in ${JSON.stringify(captured)}`);
  assert.ok(onlineTurn, `expected online turn-ended in ${JSON.stringify(captured)}`);
  assertStrictPublishRequest(onlineConfirm, "bot/confirm-request", secrets);
  assertStrictPublishRequest(onlineTurn, "bot/turn-ended", secrets);
  assert.equal(onlineConfirm.online, true);
  assert.equal(onlineTurn.online, true);

  // Scenario 2: Client closes WS before turn-ended fires -> online: false.
  c1.close();
  const waitDisconnected = async () => {
    const deadline = Date.now() + 2_000;
    while (runtime.server.hasActiveUserConnection(fx.botId, fx.accountId) && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.equal(runtime.server.hasActiveUserConnection(fx.botId, fx.accountId), false);
  };
  await waitDisconnected();

  const c2 = await openClient();
  const send2 = await c2.rpc("bot/turn/send", { requestId: "req_notify_offline_turn", text: secrets[0] });
  assert.equal(send2.ok, true, JSON.stringify(send2));
  await offlineTurnEndStarted.promise;
  c2.close();
  await waitDisconnected();

  const beforeOfflineTurnCount = captured.length;
  releaseOfflineTurnEnd.resolve();

  const turnDeadline = Date.now() + 5_000;
  while (
    !captured.slice(beforeOfflineTurnCount).some(r => r.action === "publish" && r.kind === "bot/turn-ended") &&
    Date.now() < turnDeadline
  ) {
    await new Promise(r => setTimeout(r, 15));
  }
  await runtime.notifications.flush();

  const offlineTurn = captured
    .slice(beforeOfflineTurnCount)
    .find(r => r.action === "publish" && r.kind === "bot/turn-ended");
  assert.ok(offlineTurn, `expected offline turn-ended in ${JSON.stringify(captured.slice(beforeOfflineTurnCount))}`);
  assertStrictPublishRequest(offlineTurn, "bot/turn-ended", secrets);
  assert.equal(offlineTurn.online, false);

  // Scenario 3: Client closes WS before confirm-request fires -> online: false.
  const c3 = await openClient();
  const send3 = await c3.rpc("bot/turn/send", { requestId: "req_notify_offline_confirm", text: secrets[0] });
  assert.equal(send3.ok, true, JSON.stringify(send3));
  await offlineConfirmStarted.promise;
  c3.close();
  await waitDisconnected();

  const beforeOfflineConfirmCount = captured.length;
  releaseOfflineConfirm.resolve();

  const confirmDeadline = Date.now() + 5_000;
  while (
    !captured.slice(beforeOfflineConfirmCount).some(r => r.action === "publish" && r.kind === "bot/confirm-request") &&
    Date.now() < confirmDeadline
  ) {
    await new Promise(r => setTimeout(r, 15));
  }
  await runtime.notifications.flush();

  const offlineConfirm = captured
    .slice(beforeOfflineConfirmCount)
    .find(r => r.action === "publish" && r.kind === "bot/confirm-request");
  assert.ok(offlineConfirm, `expected offline confirm-request in ${JSON.stringify(captured.slice(beforeOfflineConfirmCount))}`);
  assertStrictPublishRequest(offlineConfirm, "bot/confirm-request", secrets);
  assert.equal(offlineConfirm.online, false);

  // Verify revoke events emitted by Scenario 1 decline stay untouched.
  assert.ok(captured.some(r => r.action === "revoke"));
});
