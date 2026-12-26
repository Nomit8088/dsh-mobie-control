import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  BOT_CAP_BROWSER,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_CORE,
  BOT_CAP_GROUPS,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_REPLY_ACTIONS,
  BOT_CAP_THREAD_SUGGEST,
  BOT_CAP_THREADS,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_REASONING,
  BOT_CAP_SCHEDULES,
  BOT_CAP_SEARCH,
  BotError,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  computeBotBindingId,
} from "@dsh-mobile/protocol";
import {
  BotAdmissionController,
  BotAppHandshakeClient,
  BotLedger,
  BotModelCatalogManager,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  signBotEnvelope,
  validateBotRuntimeConfig,
} from "../lib/index.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

function registerUserBot(ledger, { nodeId, platformId, botId, ownerAccountId, displayName, revision = 3, now }) {
  const cmd = {
    schemaVersion: 1,
    platformId,
    nodeId,
    ownerAccountId,
    botId,
    operationId: `op_${botId}_${revision}`,
    revision,
    issuedAt: now,
    expiresAt: now + 60_000,
    change: { type: "upsert", displayName, avatar: null },
  };
  ledger.beginPersonalOperation(cmd, cmd.operationId);
  ledger.finishPersonalOperation({
    operationId: cmd.operationId,
    botId,
    revision,
    status: "applied",
    descriptor: {
      botId,
      displayName,
      description: "",
      avatar: null,
      status: "enabled",
      definitionRevision: revision,
      allowedModels: [],
      capabilityPacks: ["core"],
    },
    error: null,
  });
}

function createAdmissionFixture(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-m1-admission-"));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  const baseNow = overrides.baseNow ?? 1_780_000_000_000;
  let currentNow = baseNow;
  let trustedTime = true;

  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey1 = generateBotEd25519KeyPair();
  const deviceKey2 = generateBotEd25519KeyPair();

  const platformId = "plat_cetus_m1";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_research";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId1 = `reg_${b64urlEncode(randomBytes(16))}`;
  const registrationId2 = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId1 = "d_0123456789abcdef0123456789abcdef";
  const deviceId2 = "d_fedcba9876543210fedcba9876543210";
  const loginSessionId1 = `ls_${b64urlEncode(randomBytes(16))}`;
  const loginSessionId2 = `ls_${b64urlEncode(randomBytes(16))}`;

  const config = validateBotRuntimeConfig({
    nodeId,
    platformId,
    platformOrigin,
    dataDir: dir,
    ...(overrides.privateChat ? { privateChat: overrides.privateChat(accountId) } : {}),
    systemPrompt: "LOCAL_SECRET_SYSTEM_PROMPT_DO_NOT_LEAK",
    providers: {
      openai: { providerId: "openai", apiKey: "sk-secret-must-never-leak" },
    },
    models: overrides.models ?? [
      {
        id: "openai/gpt-4.1-mini",
        inputModalities: overrides.modelInputModalities?.["openai/gpt-4.1-mini"] ?? ["text"],
        ...(overrides.modelReasoningEfforts?.["openai/gpt-4.1-mini"]
          ? { reasoningEfforts: overrides.modelReasoningEfforts["openai/gpt-4.1-mini"] }
          : {}),
      },
      {
        id: "ollama/qwen3:8b",
        inputModalities: overrides.modelInputModalities?.["ollama/qwen3:8b"] ?? ["text"],
        ...(overrides.modelReasoningEfforts?.["ollama/qwen3:8b"]
          ? { reasoningEfforts: overrides.modelReasoningEfforts["ollama/qwen3:8b"] }
          : {}),
      },
    ],
  });

  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, baseNow);

  ledger.advanceTrustedClock(baseNow, baseNow);
  ledger.saveTrustState(keyset, baseNow);
  registerUserBot(ledger, {
    nodeId,
    platformId,
    botId,
    ownerAccountId: accountId,
    displayName: "Research Bot",
    revision: 3,
    now: baseNow,
  });

  const defaultEpoch = overrides.leaseEpoch ?? {
    account: 1,
    node: 1,
    registration: 1,
    botGrant: 1,
  };
  const policyEpoch = overrides.policyEpoch ?? { ...defaultEpoch };

  const makeDeviceBundle = (which = 1, custom = {}) => {
    const devKey = which === 1 ? deviceKey1 : deviceKey2;
    const regId = which === 1 ? registrationId1 : registrationId2;
    const devId = which === 1 ? deviceId1 : deviceId2;
    const loginId = which === 1 ? loginSessionId1 : loginSessionId2;
    const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
    const leaseIssuedAt = baseNow - 1_000;
    const leaseExpiresAt = custom.leaseExpiresAt ?? overrides.leaseExpiresAt ?? baseNow + 3_600_000;
    const loginAbsoluteExpiresAt = custom.loginAbsoluteExpiresAt ?? baseNow + 7 * 86_400_000;
    const authEpoch = custom.authEpoch ?? defaultEpoch;

    const leasePayload = {
      schemaVersion: 1,
      nodeId,
      botId,
      accountId,
      registrationId: regId,
      deviceId: devId,
      leaseId,
      loginSessionId: loginId,
      deviceKeyFingerprint: devKey.fingerprint,
      authEpoch,
      policyRevision: 10,
      issuedAt: leaseIssuedAt,
      expiresAt: leaseExpiresAt,
      loginAbsoluteExpiresAt,
    };

    const signedLease = signBotEnvelope(
      {
        schemaVersion: 1,
        purpose: "bot-lease",
        issuer: platformId,
        audience: { kind: "bot-node", nodeId },
        kid: botKid(gatewayKey.publicKeyB64Url),
        payload: leasePayload,
      },
      gatewayKey.privateKey,
    );

    const bindingId = computeBotBindingId(
      {
        platformId,
        platformOrigin,
        nodeId,
        botId,
        accountId,
        registrationId: regId,
        deviceId: devId,
        deviceKeyFingerprint: devKey.fingerprint,
      },
      nodeSha256Hex,
    );

    const binding = {
      schemaVersion: 1,
      platformId,
      platformOrigin,
      nodeId,
      botId,
      accountId,
      registrationId: regId,
      deviceId: devId,
      deviceKeyFingerprint: devKey.fingerprint,
      bindingId,
      transport: "public-wss",
      socketUrl: "wss://bots.example.com/bot/v1",
      tlsSpkiSha256B64: null,
      nodePublicKey: nodeKey.publicKeyB64Url,
      nodeKeyFingerprint: nodeKey.fingerprint,
      definitionRevision: 3,
      grantEpoch: authEpoch.botGrant,
      leaseId,
      expiresAt: leaseExpiresAt,
      ...(custom.bindingPatch ?? {}),
    };

    return { devKey, regId, devId, loginId, leaseId, binding, signedLease };
  };

  let policyRevision = 10;
  const makeSignedPolicy = (patch = {}) => {
    const rev = patch.policyRevision ?? policyRevision++;
    const defaultAccountPolicies = [
      {
        accountId,
        status: "enabled",
        permissions: {
          search: true,
          browser: false,
          schedules: true,
          connectors: false,
          ...(overrides.accountPermissions ?? {}),
        },
        allowedModels: ["openai/gpt-4.1-mini", "ollama/qwen3:8b"],
        defaultModel: "openai/gpt-4.1-mini",
        quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS, ...(overrides.accountQuotas ?? {}) },
        policyRevision: rev,
      },
    ];
    const policyPayload = {
      schemaVersion: 1,
      nodeId,
      policyRevision: rev,
      nodeEpoch: policyEpoch.node,
      nodeStatus: "enabled",
      nodeApproval: "approved",
      issuedAt: baseNow - 1_000,
      expiresAt: overrides.policyExpiresAt ?? baseNow + 3_600_000,
      bots: [
        {
          botId,
          status: "enabled",
          definitionRevision: 3,
          allowedModels: ["openai/gpt-4.1-mini", "ollama/qwen3:8b"],
          capabilityPacks: ["core", "search"],
        },
      ],
      accountPolicies: defaultAccountPolicies,
      grants: [
        {
          botId,
          accountId,
          role: "user",
          status: "enabled",
          grantEpoch: policyEpoch.botGrant,
        },
      ],
      subjectEpochs: [
        {
          nodeId,
          botId,
          accountId,
          registrationId: registrationId1,
          deviceId: deviceId1,
          devicePublicKey: deviceKey1.publicKeyB64Url,
          deviceKeyFingerprint: deviceKey1.fingerprint,
          authEpoch: policyEpoch,
          accountStatus: "active",
          registrationStatus: "enabled",
          registrationApproval: "approved",
        },
        {
          nodeId,
          botId,
          accountId,
          registrationId: registrationId2,
          deviceId: deviceId2,
          devicePublicKey: deviceKey2.publicKeyB64Url,
          deviceKeyFingerprint: deviceKey2.fingerprint,
          authEpoch: policyEpoch,
          accountStatus: "active",
          registrationStatus: "enabled",
          registrationApproval: "approved",
        },
      ],
      revokedLoginSessions: [],
      ...patch,
    };

    return signBotEnvelope(
      {
        schemaVersion: 1,
        purpose: "bot-policy",
        issuer: platformId,
        audience: { kind: "bot-node", nodeId },
        kid: botKid(gatewayKey.publicKeyB64Url),
        payload: policyPayload,
      },
      gatewayKey.privateKey,
    );
  };

  const getTime = () => ({
    now: currentNow,
    lastTrustedNow: baseNow,
    trusted: trustedTime,
  });

  const modelCatalog = new BotModelCatalogManager({ config });
  const controller = new BotAdmissionController({
    config,
    nodeKeyPair: nodeKey,
    ledger,
    modelCatalog,
    getNodeCapabilities: overrides.getNodeCapabilities,
    getTime,
    getPublicWebReadiness: overrides.getPublicWebReadiness,
    allowedAttachmentMimeTypes: overrides.allowedAttachmentMimeTypes,
  });

  if (overrides.skipInitialPolicy !== true) {
    controller.applySignedPolicy(makeSignedPolicy());
  }

  const device1 = makeDeviceBundle(1);
  const device2 = makeDeviceBundle(2);

  const createAppClient = (bundle = device1, customBinding = bundle.binding) =>
    new BotAppHandshakeClient({
      binding: customBinding,
      lease: bundle.signedLease,
      deviceKeyPair: bundle.devKey,
      time: getTime,
    });

  const createCustomNodeController = customKey =>
    new BotAdmissionController({
      config,
      nodeKeyPair: customKey,
      ledger,
      getTime,
    });

  return {
    dir,
    config,
    ledger,
    controller,
    baseNow,
    nodeId,
    botId,
    accountId,
    nodeKey,
    gatewayKey,
    device1,
    device2,
    setNow: next => {
      currentNow = next;
    },
    setTrustedTime: val => {
      trustedTime = val;
    },
    makeSignedPolicy,
    makeDeviceBundle,
    createAppClient,
    createCustomNodeController,
    cleanup() {
      ledger.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("M1 admission & config: mutual Ed25519 handshake, runtime fence, and isolation", () => {
  test("model catalog strips local secrets/prompts and config validation rejects malformed models/quotas", () => {
    const fx = createAdmissionFixture();
    try {
      const models = fx.controller.modelCatalog.listModels();
      assert.equal(models.length, 2);
      const json = JSON.stringify(models);
      assert.equal(json.includes("LOCAL_SECRET_SYSTEM_PROMPT"), false);
      assert.equal(json.includes("sk-secret-must-never-leak"), false);

      assert.throws(
        () =>
          validateBotRuntimeConfig({
            ...fx.config,
            models: [{ id: "openai/gpt-4.1-mini", reasoningEfforts: ["turbo"] }],
          }),
        err => err instanceof BotError && err.code === "protocol/args-invalid",
      );
      assert.throws(
        () =>
          validateBotRuntimeConfig({
            ...fx.config,
            maxQuotas: { maxDailyTokens: 0 },
          }),
        err => err instanceof BotError && err.code === "protocol/args-invalid",
      );
    } finally {
      fx.cleanup();
    }
  });

  test("completes full 4-step mutual Ed25519 handshake and builds BotContextV1", () => {
    const fx = createAdmissionFixture();
    try {
      const app = fx.createAppClient();
      const node = fx.controller.createHandshakeSession();

      const offer = app.createOffer([BOT_CAP_CORE, BOT_CAP_SEARCH]);
      const step1 = node.handleOffer(offer);
      assert.equal(step1.ok, true);
      assert.equal(step1.state, "awaiting-hello");
      assert.equal(step1.frame.t, "bot/challenge");

      const appRes = app.respondToChallenge(step1.frame);
      assert.equal(appRes.ok, true);
      assert.equal(appRes.hello.t, "bot/hello");

      const step2 = node.handleHello(appRes.hello);
      assert.equal(step2.ok, true);
      assert.equal(step2.state, "accepted");
      assert.equal(step2.frame.t, "bot/accepted");
      assert.equal(step2.session.context.protocolVersion, "bot/v1");
      assert.equal(step2.session.context.threadId, `main:${fx.botId}:${fx.accountId}`);
      assert.deepEqual(step2.session.context.negotiatedCaps, [BOT_CAP_CORE, BOT_CAP_SEARCH]);
      assert.deepEqual(step2.session.context.modelCatalog, ["openai/gpt-4.1-mini", "ollama/qwen3:8b"]);
    } finally {
      fx.cleanup();
    }
  });

  test("rejects rogue MITM node key and tampered nodePublicKey with auth/node-key-mismatch", () => {
    const fx = createAdmissionFixture();
    try {
      const attackerKey = generateBotEd25519KeyPair();

      // Case A: Rogue node signs node-proof with attacker private key
      const appA = fx.createAppClient();
      const rogueNode = fx.createCustomNodeController(attackerKey).createHandshakeSession();
      const chA = rogueNode.handleOffer(appA.createOffer());
      assert.equal(chA.ok, true);
      const respA = appA.respondToChallenge(chA.frame);
      assert.equal(respA.ok, false);
      assert.equal(respA.code, "auth/node-key-mismatch");

      // Case B: Tampered nodePublicKey inside client binding
      const tamperedBinding = {
        ...fx.device1.binding,
        nodePublicKey: attackerKey.publicKeyB64Url,
      };
      const appB = fx.createAppClient(fx.device1, tamperedBinding);
      const genuineNode = fx.controller.createHandshakeSession();
      const chB = genuineNode.handleOffer(appB.createOffer());
      assert.equal(chB.ok, true);
      const respB = appB.respondToChallenge(chB.frame);
      assert.equal(respB.ok, false);
      assert.equal(respB.code, "auth/node-key-mismatch");
    } finally {
      fx.cleanup();
    }
  });

  test("rejects expired lease, challenge replay across sessions, and all 4 authEpoch mismatches", () => {
    // Expired lease
    const fxExp = createAdmissionFixture();
    try {
      fxExp.setNow(fxExp.baseNow + 3_600_000);
      const res = fxExp.controller.createHandshakeSession().handleOffer(fxExp.createAppClient().createOffer());
      assert.equal(res.ok, false);
      assert.equal(res.code, "auth/expired");
    } finally {
      fxExp.cleanup();
    }

    // Replay on same & fresh session (persisted in ledger.sqlite)
    const fxReplay = createAdmissionFixture();
    try {
      const app = fxReplay.createAppClient();
      const node1 = fxReplay.controller.createHandshakeSession();
      const ch = node1.handleOffer(app.createOffer());
      assert.equal(ch.ok, true);
      const hello = app.respondToChallenge(ch.frame);
      assert.equal(hello.ok, true);
      assert.equal(node1.handleHello(hello.hello).ok, true);

      const replaySame = node1.handleHello(hello.hello);
      assert.equal(replaySame.ok, false);
      assert.equal(replaySame.code, "auth/replay");

      const node2 = fxReplay.controller.createHandshakeSession();
      const replayOther = node2.handleHello(hello.hello);
      assert.equal(replayOther.ok, false);
      assert.equal(replayOther.code, "auth/replay");
    } finally {
      fxReplay.cleanup();
    }

    // All 4 authEpoch dimensions
    for (const dim of ["account", "node", "registration", "botGrant"]) {
      const fx = createAdmissionFixture({
        policyEpoch: { account: 1, node: 1, registration: 1, botGrant: 1, [dim]: 2 },
      });
      try {
        const res = fx.controller.createHandshakeSession().handleOffer(fx.createAppClient().createOffer());
        assert.equal(res.ok, false, `epoch mismatch on ${dim} must fail`);
        assert.equal(res.code, "permission/denied");
      } finally {
        fx.cleanup();
      }
    }
  });

  test("isolates single-phone revocation from 2nd phone and account-level grant/schedules (ADR-2)", () => {
    const fx = createAdmissionFixture();
    try {
      // Authenticate both phones for the SAME account
      const authPhone = bundle => {
        const app = fx.createAppClient(bundle);
        const hs = fx.controller.createHandshakeSession();
        const c = hs.handleOffer(app.createOffer());
        assert.equal(c.ok, true);
        const h = app.respondToChallenge(c.frame);
        assert.equal(h.ok, true);
        const acc = hs.handleHello(h.hello);
        assert.equal(acc.ok, true);
        return acc.session;
      };

      const sessionPhone1 = authPhone(fx.device1);
      const sessionPhone2 = authPhone(fx.device2);
      assert.equal(fx.controller.checkRuntimeAccess(sessionPhone1).allowed, true);
      assert.equal(fx.controller.checkRuntimeAccess(sessionPhone2).allowed, true);
      assert.equal(fx.controller.checkScheduleAccess(fx.botId, fx.accountId).allowed, true);

      // Revoke ONLY phone 1's registration & bump phone 1's registrationEpoch
      const basePolicy = fx.ledger.getSignedPolicy().payload;
      const updatedSubjectEpochs = basePolicy.subjectEpochs.map(se =>
        se.registrationId === fx.device1.regId
          ? {
              ...se,
              registrationStatus: "revoked",
              authEpoch: { ...se.authEpoch, registration: 2 },
            }
          : se,
      );
      fx.controller.applySignedPolicy(
        fx.makeSignedPolicy({ subjectEpochs: updatedSubjectEpochs }),
      );

      // Phone 1 is immediately denied
      const p1Fence = fx.controller.checkRuntimeAccess(sessionPhone1);
      assert.equal(p1Fence.allowed, false);
      assert.equal(p1Fence.revokeReason, "registration_revoked");

      // Phone 2 AND account-level schedule trigger remain ALLOWED!
      assert.equal(fx.controller.checkRuntimeAccess(sessionPhone2).allowed, true);
      assert.equal(fx.controller.checkScheduleAccess(fx.botId, fx.accountId).allowed, true);

      // Revoking loginSessionId2 kicks ONLY Phone 2 while account schedules remain ALLOWED
      fx.controller.applySignedPolicy(
        fx.makeSignedPolicy({
          subjectEpochs: updatedSubjectEpochs,
          revokedLoginSessions: [
            {
              schemaVersion: 1,
              nodeId: fx.nodeId,
              accountId: fx.accountId,
              loginSessionId: fx.device2.loginId,
              operationId: `op_${b64urlEncode(randomBytes(16))}`,
              revokedAt: fx.baseNow,
              maxIssuedLeaseExpiresAt: fx.baseNow + 3_600_000,
              retainUntil: fx.baseNow + 3_600_000 + 300_000,
            },
          ],
        }),
      );
      const p2Fence = fx.controller.checkRuntimeAccess(sessionPhone2);
      assert.equal(p2Fence.allowed, false);
      assert.equal(p2Fence.revokeReason, "login_revoked");
      assert.equal(fx.controller.checkScheduleAccess(fx.botId, fx.accountId).allowed, true);

      // Revoking account-level BotGrant blocks account schedules too!
      fx.controller.applySignedPolicy(
        fx.makeSignedPolicy({
          grants: [
            {
              botId: fx.botId,
              accountId: fx.accountId,
              role: "user",
              status: "revoked",
              grantEpoch: 2,
            },
          ],
          subjectEpochs: updatedSubjectEpochs,
        }),
      );
      const schedFence = fx.controller.checkScheduleAccess(fx.botId, fx.accountId);
      assert.equal(schedFence.allowed, false);
      assert.equal(schedFence.reason, "grant_revoked");
    } finally {
      fx.cleanup();
    }
  });

  test("fails closed when policy snapshot is expired, missing, or trusted clock is untrusted/rolled back", () => {
    // Expired policy while lease still valid
    const fxExp = createAdmissionFixture({
      policyExpiresAt: 1_780_000_000_000 + 60_000,
      leaseExpiresAt: 1_780_000_000_000 + 3_600_000,
    });
    try {
      const app = fxExp.createAppClient();
      const hs = fxExp.controller.createHandshakeSession();
      const ch = hs.handleOffer(app.createOffer());
      assert.equal(ch.ok, true);
      const hello = app.respondToChallenge(ch.frame);
      assert.equal(hello.ok, true);
      const accepted = hs.handleHello(hello.hello);
      assert.equal(accepted.ok, true);

      // Advance clock past policy expiry (lease still valid for 59m)
      fxExp.setNow(fxExp.baseNow + 60_000);
      const fence = fxExp.controller.checkRuntimeAccess(accepted.session);
      assert.equal(fence.allowed, false);
      assert.equal(fence.code, "authority/unavailable");
      assert.equal(fence.revokeReason, "policy_expired");
      assert.equal(fxExp.controller.checkScheduleAccess(fxExp.botId, fxExp.accountId).allowed, false);

      // New handshake also rejected with authority/unavailable
      const resNew = fxExp.controller.createHandshakeSession().handleOffer(fxExp.createAppClient().createOffer());
      assert.equal(resNew.ok, false);
      assert.equal(resNew.code, "authority/unavailable");
    } finally {
      fxExp.cleanup();
    }

    // Clock rollback below persisted monotonic high-water fails closed
    const fxClock = createAdmissionFixture();
    try {
      fxClock.ledger.advanceTrustedClock(fxClock.baseNow + 50_000);
      fxClock.setNow(fxClock.baseNow + 10_000); // rolled back!
      const resRollback = fxClock.controller.createHandshakeSession().handleOffer(fxClock.createAppClient().createOffer());
      assert.equal(resRollback.ok, false);
      assert.equal(resRollback.code, "authority/unavailable");

      fxClock.setNow(fxClock.baseNow + 60_000);
      fxClock.setTrustedTime(false);
      const resUntrusted = fxClock.controller.createHandshakeSession().handleOffer(fxClock.createAppClient().createOffer());
      assert.equal(resUntrusted.ok, false);
      assert.equal(resUntrusted.code, "authority/unavailable");
    } finally {
      fxClock.cleanup();
    }

    // Missing policy snapshot fails closed
    const fxMissing = createAdmissionFixture({ skipInitialPolicy: true });
    try {
      const res = fxMissing.controller.createHandshakeSession().handleOffer(fxMissing.createAppClient().createOffer());
      assert.equal(res.ok, false);
      assert.equal(res.code, "authority/unavailable");
    } finally {
      fxMissing.cleanup();
    }
  });
});

describe("reasoning effort config and handshake context", () => {
  const configWith = models => ({
    nodeId: "bn_0123456789abcdef0123456789abcdef",
    platformId: "plat_cetus_m1",
    platformOrigin: "https://platform.example.com",
    dataDir: "/tmp/unused",
    models,
  });

  test("validates model reasoningEfforts in node model pool and keeps configs without efforts valid", () => {
    assert.doesNotThrow(() => validateBotRuntimeConfig(configWith([{ id: "openai/gpt-4.1-mini" }])));
    assert.doesNotThrow(() => validateBotRuntimeConfig(configWith([
      { id: "openai/gpt-4.1-mini", reasoningEfforts: ["low", "medium", "high"] },
      { id: "ollama/qwen3:8b", reasoningEfforts: ["none", "max"] },
    ])));
    const code = models => {
      try {
        validateBotRuntimeConfig(configWith(models));
      } catch (error) {
        return error instanceof BotError ? error.code : String(error);
      }
      return "accepted";
    };
    assert.equal(code([{ id: "openai/gpt-4.1-mini", reasoningEfforts: [] }]), "protocol/args-invalid");
    assert.equal(code([{ id: "openai/gpt-4.1-mini", reasoningEfforts: ["low", "low"] }]), "protocol/args-invalid");
    assert.equal(code([{ id: "openai/gpt-4.1-mini", reasoningEfforts: ["turbo"] }]), "protocol/args-invalid");
    assert.equal(code([{ id: "openai/gpt-4.1-mini", reasoningEfforts: "low" }]), "protocol/args-invalid");
  });

  const signedSession = (fx, caps) => {
    const app = fx.createAppClient();
    const node = fx.controller.createHandshakeSession();
    const step1 = node.handleOffer(app.createOffer(caps));
    const appRes = app.respondToChallenge(step1.frame);
    const step2 = node.handleHello(appRes.hello);
    assert.equal(step2.ok, true, JSON.stringify(step2));
    return step2.session;
  };
  const handshake = (fx, caps) => signedSession(fx, caps).context;
  test("A08 signed private offers default on for authorized accounts and still require peer prerequisites", t => {
    const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL];
    const setup = privateChat => {
      const fx = createAdmissionFixture({ privateChat });
      t.after(fx.cleanup);
      return fx;
    };
    const expect = (ctx, records, approval) => {
      for (const [enabled, marker, cap] of [[records, "privateRecords", BOT_CAP_PRIVATE_RECORDS], [approval, "privateApproval", BOT_CAP_PRIVATE_APPROVAL]]) {
        assert.equal(Object.hasOwn(ctx, marker), enabled);
        assert.equal(ctx[marker] === true, enabled);
        assert.equal(ctx.negotiatedCaps.includes(cap), enabled);
      }
    };
    expect(handshake(setup(), caps), true, true);
    expect(handshake(setup(() => ({ records: false })), caps), false, false);
    expect(handshake(setup(() => ({ accountIds: [], records: true, approval: true })), caps), false, false);
    expect(handshake(setup(id => ({ accountIds: [id], records: true, approval: false })), caps), true, false);
    const full = setup(id => ({ accountIds: [id], records: true, approval: true }));
    expect(handshake(full, [BOT_CAP_CORE, BOT_CAP_THREADS]), false, false);
    expect(handshake(full, caps.filter(c => c !== BOT_CAP_THREADS)), false, false);
    expect(handshake(full, caps.filter(c => c !== BOT_CAP_PRIVATE_RECORDS)), false, false);
    expect(handshake(full, caps.filter(c => c !== BOT_CAP_PRIVATE_APPROVAL)), true, false);
    expect(handshake(full, caps), true, true);
    const anchor = signedSession(full, [...caps, BOT_CAP_GROUPS]);
    expect(anchor.context, true, true);
    const speaker = full.controller.resolveGroupSpeaker(anchor, full.botId);
    assert.ok(speaker);
    expect(speaker.context, false, false);
    expect(anchor.context, true, true);
  });
  test("B01 signed reply-action negotiation requires both switches, records and the account, independently of thread suggestions", t => {
    const setup = privateChat => {
      const fx = createAdmissionFixture({ privateChat });
      t.after(fx.cleanup);
      return fx;
    };
    const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_REPLY_ACTIONS, BOT_CAP_THREAD_SUGGEST];
    const check = (ctx, enabled, suggest) => {
      assert.equal(Object.hasOwn(ctx, "replyActions"), enabled);
      assert.equal(ctx.replyActions === true, enabled);
      assert.equal(ctx.negotiatedCaps.includes(BOT_CAP_REPLY_ACTIONS), enabled);
      assert.equal(ctx.negotiatedCaps.includes(BOT_CAP_THREAD_SUGGEST), suggest);
    };
    check(handshake(setup(), caps), true, true);
    check(handshake(setup(id => ({ accountIds: [id] })), caps), true, true);
    for (const patch of [{ replyActions: false }, { accountIds: [], replyActions: true }]) {
      check(handshake(setup(id => ({ records: true, accountIds: [id], ...patch })), caps), false, true);
    }
    const fx = setup(id => ({ records: true, accountIds: [id], replyActions: true }));
    for (const patch of [{ records: false }, { replyActions: "true" }, { replyActions: 1 }]) {
      assert.throws(() => validateBotRuntimeConfig({ ...fx.config, privateChat: { ...fx.config.privateChat, ...patch } }),
        { code: "protocol/args-invalid" });
    }
    for (const cap of [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_REPLY_ACTIONS, BOT_CAP_THREAD_SUGGEST]) {
      check(handshake(fx, caps.filter(c => c !== cap)), cap === BOT_CAP_THREAD_SUGGEST, cap !== BOT_CAP_THREADS && cap !== BOT_CAP_THREAD_SUGGEST);
    }
    const anchor = signedSession(fx, [...caps, BOT_CAP_GROUPS]);
    check(anchor.context, true, true);
    assert.equal(anchor.context.privateApproval, undefined);
    check(fx.controller.resolveGroupSpeaker(anchor, fx.botId).context, false, true);
    check(anchor.context, true, true);
  });
  test("chat features describe actual public web wiring and supported attachments only for an offering client", () => {
    const vision = "openai/gpt-4.1-mini";
    const fx = createAdmissionFixture({
      modelInputModalities: { [vision]: ["text", "image"] },
      getPublicWebReadiness: () => ({ search: false, read: true }),
      allowedAttachmentMimeTypes: ["image/png", "application/pdf", "image/gif"],
    });
    try {
      assert.equal(handshake(fx, [BOT_CAP_CORE]).chatFeatures, undefined);
      const { chatFeatures } = handshake(fx, [BOT_CAP_CORE, BOT_CAP_CHAT_FEATURES]);
      assert.deepEqual(chatFeatures, {
        webSearch: "unconfigured", webRead: "available", defaultModel: vision,
        imageModels: [vision], attachmentMimeTypes: ["image/png", "application/pdf"],
      });
    } finally {
      fx.cleanup();
    }
  });

  const efforts = { "openai/gpt-4.1-mini": ["low", "medium", "high"], "ollama/qwen3:8b": ["low"] };

  test("the context carries efforts only when the cap was offered, and the cap-less context is unchanged", () => {
    const fx = createAdmissionFixture({ modelReasoningEfforts: efforts });
    try {
      const allowed = ["openai/gpt-4.1-mini", "ollama/qwen3:8b"];
      fx.ledger.setUserModel(fx.botId, fx.accountId, allowed[0], allowed, fx.baseNow, "high");

      const legacy = handshake(fx, [BOT_CAP_CORE, BOT_CAP_SEARCH]);
      assert.deepEqual(Object.keys(legacy).sort(), [
        "accountId", "activeTurn", "authEpoch", "bindingId", "botId", "capabilityPacks", "deviceId", "leaseExpiresAt", "leaseId",
        "limits", "modelCatalog", "negotiatedCaps", "nodeId", "pendingConfirmations", "policyExpiresAt", "policyRevision",
        "protocolVersion", "registrationId", "schemaVersion", "selectedModel", "threadId",
      ]);
      assert.equal(legacy.selectedModel, allowed[0]);

      const withCap = handshake(fx, [BOT_CAP_CORE, BOT_CAP_REASONING]);
      assert.deepEqual(withCap.negotiatedCaps, [BOT_CAP_CORE, BOT_CAP_REASONING]);
      assert.deepEqual(withCap.modelEfforts, efforts);
      assert.equal(withCap.selectedReasoningEffort, "high");
      const { modelEfforts: _a, selectedReasoningEffort: _b, ...rest } = withCap;
      assert.deepEqual(Object.keys(rest).sort(), Object.keys(legacy).sort());

      // An effort the model no longer offers reads as the model default.
      fx.ledger.setUserModel(fx.botId, fx.accountId, allowed[1], allowed, fx.baseNow + 1, "high");
      assert.equal(handshake(fx, [BOT_CAP_CORE, BOT_CAP_REASONING]).selectedReasoningEffort, null);
    } finally {
      fx.cleanup();
    }
  });

  test("with the cap but no configured efforts the context has an empty map and a null selection", () => {
    const fx = createAdmissionFixture();
    try {
      const context = handshake(fx, [BOT_CAP_CORE, BOT_CAP_REASONING]);
      assert.deepEqual(context.modelEfforts, {});
      assert.equal(context.selectedReasoningEffort, null);
    } finally {
      fx.cleanup();
    }
  });

  test("account policy controls allowed models, permissions, and live quota updates", () => {
    const fx = createAdmissionFixture({
      modelReasoningEfforts: efforts,
      accountPermissions: { search: true, browser: true, schedules: true, connectors: false },
      getNodeCapabilities: () => ({ webSearch: true, webRead: true, browser: true, schedules: true, googleConnector: false }),
    });
    try {
      const fullCtx = handshake(fx, [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_SEARCH, BOT_CAP_BROWSER, BOT_CAP_SCHEDULES, BOT_CAP_REASONING]);
      assert.deepEqual(fullCtx.negotiatedCaps, [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_SEARCH, BOT_CAP_BROWSER, BOT_CAP_SCHEDULES, BOT_CAP_REASONING]);

      // Shrink account allowedModels & raise daily token quota
      fx.controller.applySignedPolicy(fx.makeSignedPolicy({
        accountPolicies: [{
          accountId: fx.accountId,
          status: "enabled",
          permissions: { search: false, browser: false, schedules: false, connectors: false },
          allowedModels: ["ollama/qwen3:8b"],
          defaultModel: "ollama/qwen3:8b",
          quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTokens: 2_000_000, maxDailySearches: 120 },
          policyRevision: 20,
        }],
      }));
      const context = handshake(fx, [BOT_CAP_CORE, BOT_CAP_SEARCH, BOT_CAP_BROWSER, BOT_CAP_SCHEDULES, BOT_CAP_REASONING]);
      assert.deepEqual(context.modelCatalog, ["ollama/qwen3:8b"]);
      assert.deepEqual(context.modelEfforts, { "ollama/qwen3:8b": ["low"] });
      assert.deepEqual(context.negotiatedCaps, [BOT_CAP_CORE, BOT_CAP_REASONING]);
      assert.equal(fx.controller.getLiveAccountQuotas(fx.accountId).maxDailyTokens, 2_000_000);
      assert.equal(fx.controller.getLiveAccountQuotas(fx.accountId).maxDailySearches, 120);
      assert.equal(fx.controller.checkScheduleAccess(fx.botId, fx.accountId).allowed, false);
    } finally {
      fx.cleanup();
    }
  });
});
