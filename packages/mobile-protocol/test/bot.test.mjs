import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { trustKey, trustKeyset } from "./trust-fixtures.mjs";
import {
  PLATFORM_TRUST_KEYS_PATH,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_CORE,
  BOT_CAP_THREADS,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_REPLY_ACTIONS,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_MAIL_CONNECTION,
  BOT_CAP_MODEL_OPTIONS,
  BOT_CAP_REASONING,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_TURN_SOURCES,
  BOT_CAP_TURN_STATUS,
  BOT_REASONING_EFFORTS,
  parseBotContextV1,
  parseBotGoogleConnectionRequest,
  parseBotGoogleConnectionResponse,
  parseBotCliConnectionRequest,
  parseBotCliConnectionResponse,
  parseBotMcpConnectionRequest,
  parseBotMcpConnectionResponse,
  parseBotMailConnectionRequest,
  parseBotMailConnectionResponse,
  BOT_DEFAULT_LIMITS,
  BOT_NODE_PROOF_PURPOSES,
  BOT_PROTOCOL_PATH,
  BOT_PROTOCOL_VERSION,
  BOT_PUSH_KINDS,
  BotError,
  PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_BOT_PUSH_RESOLVE_PATH,
  PLATFORM_APP_BOT_PUSH_STATUS_PATH,
  PLATFORM_APP_BOTS_PATH,
  PLATFORM_APP_PERSONAL_BOTS_PATH,
  PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH,
  PLATFORM_BOT_CONNECT_PATH,
  PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
  PLATFORM_BOT_NODE_CONTROL_PATH,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_BOT_NODE_PUSH_EVENTS_PATH,
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
  PLATFORM_BOT_NODE_USAGE_PATH,
  PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
  b64urlEncode,
  base64Encode,
  botAuthEpochsEqual,
  botBindingIdFromDigest,
  botBindingIdInput,
  botCanonicalJson,
  botMainThreadId,
  botNodeControlAckDigestBytes,
  botNodeHttpProofSigningBytes,
  botPersonalCommandSigningBytes,
  botResourceId,
  botSigningBytes,
  botValueCanonicalJson,
  computeBotBindingId,
  computeBotOfferDigest,
  encodeBotFrame,
  isBotPublicDnsHostname,
  isBotPushDeliveryId,
  isBotPushEventId,
  isBotPersonalAvatar,
  isBotPushSubscriptionId,
  isValidBotSocketUrl,
  makeBotPushEventId,
  parseAppBotsResponse,
  parseBotPersonalAppDirectory,
  parseBotPersonalMutation,
  parseBotPersonalNodeSyncRequest,
  parseBotPersonalNodeSyncResponse,
  parseBotPersonalSettings,
  parseBotBinding,
  parseBotClientFrame,
  parseBotConnectRequest,
  parseBotConnectResponse,
  parseBotDescriptor,
  parseBotHandshakeFrame,
  parseBotNodeChallengeRequest,
  parseBotNodeControlAckRequest,
  parseBotNodeControlPollRequest,
  parseBotNodeControlPollResponse,
  parseBotNodeHttpChallenge,
  parseBotNodeHttpSignedProof,
  parseBotNodePolicySnapshot,
  parseBotNodeRegisterRequest,
  parseBotNodeRegisterResponse,
  parseBotAccountPermissions,
  parseBotAccountPolicyEntry,
  parseBotAccountQuotas,
  parseBotModelMetadata,
  parseBotModelOptions,
  parseBotNodeCapabilitiesReport,
  parseBotNodeReportRequest,
  parseBotNodeReportResponse,
  parseBotNodeUsageReportRequest,
  parseBotNodeUsageReportResponse,
  parseBotPushEventRequest,
  parseBotPushEventResponse,
  parseBotPushPreferencesRequest,
  parseBotPushPreferencesResponse,
  parseBotPushProviderData,
  parseBotPushResolveRequest,
  parseBotPushResolveResponse,
  parseBotPushStatusRequest,
  parseBotPushStatusResponse,
  parseBotRpcArgs,
  parseBotServerFrame,
  parseBotSocketUrl,
  parseBotTurnStatusResponse,
  verifyBotAppProof,
  verifyBotNodeHttpProof,
  verifyBotNodeProof,
  verifyBotSigned,
} from "../src/index.ts";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function verifyEd25519(rawPublicKey, message, signature) {
  const der = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(rawPublicKey)]);
  const key = createPublicKey({ key: der, format: "der", type: "spki" });
  return cryptoVerify(null, Buffer.from(message), key, Buffer.from(signature));
}

function genKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const raw = spki.subarray(spki.length - 32);
  return {
    publicKey: b64urlEncode(raw),
    fingerprint: sha256Hex(raw),
    privateKey,
  };
}

function signBot(unsigned, privateKey) {
  const bytes = botSigningBytes(unsigned);
  const sig = cryptoSign(null, Buffer.from(bytes), privateKey);
  return { ...unsigned, signature: b64urlEncode(sig) };
}

function makeFixture() {
  const now = 1_780_000_000_000;
  const gw = genKey();
  const node = genKey();
  const device = genKey();
  const platformId = "plat_cetus_test";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_research";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const opId = `op_${b64urlEncode(randomBytes(16))}`;

  const keyset = trustKeyset(platformId, [trustKey(gw.publicKey, { domain: "bot", notBefore: now - 60_000 })], {
    issuedAt: now - 60_000,
    version: 3,
  });

  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
  const bindingSubject = {
    platformId,
    platformOrigin,
    nodeId,
    botId,
    accountId,
    registrationId,
    deviceId,
    deviceKeyFingerprint: device.fingerprint,
  };
  const bindingId = computeBotBindingId(bindingSubject, sha256Hex);

  const binding = {
    schemaVersion: 1,
    ...bindingSubject,
    bindingId,
    transport: "public-wss",
    socketUrl: "wss://bots.example.com/bot/v1",
    tlsSpkiSha256B64: null,
    nodePublicKey: node.publicKey,
    nodeKeyFingerprint: node.fingerprint,
    definitionRevision: 2,
    grantEpoch: 1,
    leaseId,
    expiresAt: now + 3_600_000,
  };

  const leasePayload = {
    schemaVersion: 1,
    nodeId,
    botId,
    accountId,
    registrationId,
    deviceId,
    leaseId,
    loginSessionId,
    deviceKeyFingerprint: device.fingerprint,
    authEpoch,
    policyRevision: 10,
    issuedAt: now - 1_000,
    expiresAt: now + 3_600_000,
    loginAbsoluteExpiresAt: now + 7 * 86_400_000,
  };
  const signedLease = signBot(
    {
      schemaVersion: 1,
      purpose: "bot-lease",
      issuer: platformId,
      audience: { kind: "bot-node", nodeId },
      kid: keyset.keys[0].kid,
      payload: leasePayload,
    },
    gw.privateKey,
  );

  const policyPayload = {
    schemaVersion: 1,
    nodeId,
    policyRevision: 10,
    nodeEpoch: 1,
    nodeStatus: "enabled",
    nodeApproval: "approved",
    issuedAt: now - 1_000,
    expiresAt: now + 3_600_000,
    bots: [
      {
        botId,
        status: "enabled",
        definitionRevision: 2,
        allowedModels: ["openai/gpt-4.1-mini", "ollama/qwen3:8b"],
        capabilityPacks: ["core", "search"],
      },
    ],
    grants: [
      {
        botId,
        accountId,
        role: "user",
        status: "enabled",
        grantEpoch: 1,
      },
    ],
    accountPolicies: [
      {
        accountId,
        status: "enabled",
        permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, browser: true, connectors: true },
        allowedModels: ["openai/gpt-4.1-mini", "ollama/qwen3:8b"],
        defaultModel: "openai/gpt-4.1-mini",
        quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
        policyRevision: 1,
      },
    ],
    subjectEpochs: [
      {
        nodeId,
        botId,
        accountId,
        registrationId,
        deviceId,
        devicePublicKey: device.publicKey,
        deviceKeyFingerprint: device.fingerprint,
        authEpoch,
        accountStatus: "active",
        registrationStatus: "enabled",
        registrationApproval: "approved",
      },
    ],
    revokedLoginSessions: [
      {
        schemaVersion: 1,
        nodeId,
        accountId,
        loginSessionId: `ls_${b64urlEncode(randomBytes(16))}`,
        operationId: opId,
        revokedAt: now - 5_000,
        maxIssuedLeaseExpiresAt: now + 60_000,
        retainUntil: now + 60_000 + 300_000,
      },
    ],
  };
  const signedPolicy = signBot(
    {
      schemaVersion: 1,
      purpose: "bot-policy",
      issuer: platformId,
      audience: { kind: "bot-node", nodeId },
      kid: keyset.keys[0].kid,
      payload: policyPayload,
    },
    gw.privateKey,
  );

  const time = { now, lastTrustedNow: now, trusted: true };
  return {
    now,
    gw,
    node,
    device,
    platformId,
    platformOrigin,
    nodeId,
    botId,
    accountId,
    registrationId,
    deviceId,
    loginSessionId,
    leaseId,
    keyset,
    bindingSubject,
    binding,
    signedLease,
    policyPayload,
    signedPolicy,
    time,
  };
}

describe("bot/v1 cross-platform wire protocol", () => {
  test("Bot protocol modules remain portable to React Native and Hermes", () => {
    const dir = new URL("../src/", import.meta.url);
    for (const file of readdirSync(dir).filter(name => /^bot(?:-.+)?\.ts$/.test(name))) {
      const source = readFileSync(new URL(file, dir), "utf8");
      assert.doesNotMatch(source, /(?:\bfrom\s+|\bimport\s*(?:\(\s*)?)["']node:/, file);
      assert.doesNotMatch(source, /\bBuffer\b/, file);
    }
    assert.equal(BOT_PROTOCOL_VERSION, "bot/v1");
    assert.equal(BOT_PROTOCOL_PATH, "/bot/v1");
    assert.equal(botResourceId("bot_a", "acc_1"), "bot_a:acc_1");
    assert.equal(botMainThreadId("bot_a", "acc_1"), "main:bot_a:acc_1");
  });

  test("validates public-wss and tailnet-wss socketUrl and BotBinding strictly", () => {
    assert.equal(isBotPublicDnsHostname("bots.example.com"), true);
    assert.equal(isBotPublicDnsHostname("127.0.0.1"), false);
    assert.equal(isBotPublicDnsHostname("localhost"), false);
    assert.equal(isBotPublicDnsHostname("a.internal"), false);
    assert.equal(isBotPublicDnsHostname("node.tail123.ts.net"), false);

    assert.equal(parseBotSocketUrl("wss://bots.example.com/bot/v1", "public-wss"), "wss://bots.example.com/bot/v1");
    assert.equal(parseBotSocketUrl("wss://bots.example.com:8443/bot/v1", "public-wss"), "wss://bots.example.com:8443/bot/v1");
    assert.equal(isValidBotSocketUrl("wss://bots.example.com:443/bot/v1", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("https://bots.example.com/bot/v1", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("ws://bots.example.com/bot/v1", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://user:pass@bots.example.com/bot/v1", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://bots.example.com/bot/v1?x=1", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://bots.example.com/bot/v1#frag", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://bots.example.com/mobile/v3", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://127.0.0.1/bot/v1", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://my-node.tail123.ts.net/bot/v1", "public-wss"), false);

    assert.equal(isValidBotSocketUrl("wss://my-node.tail123.ts.net/bot/v1", "tailnet-wss"), true);
    assert.equal(isValidBotSocketUrl("wss://100.80.10.2/bot/v1", "tailnet-wss"), true);
    assert.equal(isValidBotSocketUrl("wss://bots.example.com/bot/v1", "tailnet-wss"), false);

    const fx = makeFixture();
    assert.deepEqual(parseBotBinding(fx.binding), fx.binding);
    // public-wss must have tlsSpkiSha256B64 === null
    const validSpki = `${"A".repeat(42)}A=`;
    assert.equal(parseBotBinding({ ...fx.binding, tlsSpkiSha256B64: validSpki }), null);
    // tailnet-wss requires tlsSpkiSha256B64
    assert.equal(
      parseBotBinding({
        ...fx.binding,
        transport: "tailnet-wss",
        socketUrl: "wss://node.tail123.ts.net/bot/v1",
        tlsSpkiSha256B64: null,
      }),
      null,
    );
    assert.ok(
      parseBotBinding({
        ...fx.binding,
        transport: "tailnet-wss",
        socketUrl: "wss://node.tail123.ts.net/bot/v1",
        tlsSpkiSha256B64: validSpki,
      }),
    );

    // Deterministic bindingId domain separation
    const rawTuple = botBindingIdInput(fx.bindingSubject);
    assert.ok(rawTuple.includes("dsh-mobile/bot-binding/v1"));
    assert.equal(botBindingIdFromDigest(sha256Hex(Buffer.from(rawTuple))), fx.binding.bindingId);
  });

  test("alternate WSS route requires the exact public binding, node key, pin and Tailnet target", () => {
    const { binding, signedLease: lease } = makeFixture();
    const { nodeId, nodeKeyFingerprint } = binding;
    const tailnetRoute = { nodeId, nodeKeyFingerprint, socketUrl: "wss://bot.tail123.ts.net:8443/bot/v1",
      tlsSpkiSha256B64: base64Encode(randomBytes(32)) };
    const response = { schemaVersion: 1, binding, lease, presence: { nodeId, state: "online", validForMs: 5_000 }, tailnetRoute };
    assert.deepEqual(parseBotConnectResponse(response), response);
    assert.equal(parseBotBinding({ ...binding, tailnetRoute }), null);
    assert.equal(parseBotConnectRequest({ nodeId, botId: binding.botId, registrationId: binding.registrationId, tailnetRoute }), null);
    for (const socketUrl of ["ws://100.64.0.1/bot/v1", binding.socketUrl, "wss://127.0.0.1/bot/v1", "wss://10.0.0.1/bot/v1",
      "wss://100.64.0.1:0/bot/v1", "wss://100.64.0.1/mobile/v3", "wss://user@100.64.0.1/bot/v1", `${tailnetRoute.socketUrl}?key=token`]) {
      assert.equal(parseBotConnectResponse({ ...response, tailnetRoute: { ...tailnetRoute, socketUrl } }), null, socketUrl);
    }
    for (const patch of [{ nodeId: "bn_" + "9".repeat(32) }, { nodeKeyFingerprint: "9".repeat(64) },
      { tlsSpkiSha256B64: null }, { tlsSpkiSha256B64: "A".repeat(43) }, { tlsSpkiSha256B64: "A".repeat(42) + "B=" }, { extra: true }]) {
      assert.equal(parseBotConnectResponse({ ...response, tailnetRoute: { ...tailnetRoute, ...patch } }), null);
    }
    assert.equal(parseBotConnectResponse({ ...response, tailnetRoute: null }), null);
    assert.equal(parseBotConnectResponse({ ...response, binding: { ...binding, ...tailnetRoute, transport: "tailnet-wss" } }), null);
    assert.equal(parseBotConnectResponse({ ...response, binding: { ...binding, grantEpoch: binding.grantEpoch + 1 } }), null);
    assert.equal(parseBotConnectResponse({ ...response, presence: { ...response.presence, nodeId: "bn_" + "9".repeat(32) } }), null);
  });

  test("verifies Gateway-signed BotLease, BotNodePolicySnapshot, and channel-bound node-proof/app-proof", () => {
    const fx = makeFixture();

    const leaseRes = verifyBotSigned(fx.signedLease, {
      purpose: "bot-lease",
      issuer: fx.platformId,
      audience: { kind: "bot-node", nodeId: fx.nodeId },
      keyset: fx.keyset,
      time: fx.time,
      verify: verifyEd25519,
    });
    assert.equal(leaseRes.ok, true);

    const policyRes = verifyBotSigned(fx.signedPolicy, {
      purpose: "bot-policy",
      issuer: fx.platformId,
      audience: { kind: "bot-node", nodeId: fx.nodeId },
      keyset: fx.keyset,
      time: fx.time,
      verify: verifyEd25519,
    });
    assert.equal(policyRes.ok, true);
    assert.deepEqual(parseBotNodePolicySnapshot(fx.policyPayload), fx.policyPayload);
    const [account] = fx.policyPayload.accountPolicies;
    const localReview = { revision: 1, enabled: true, reviewerKey: `lr_${"a".repeat(32)}`, accountIds: [account.accountId] };
    const extended = { ...fx.policyPayload, localReview };
    assert.equal(parseBotNodePolicySnapshot(extended), null);
    extended.accountPolicies = [{ ...account, permissions: { ...account.permissions, computer: true } }];
    assert.deepEqual(parseBotNodePolicySnapshot(extended), extended);
    assert.equal(parseBotNodePolicySnapshot({ ...extended, nodeStatus: "disabled" }), null);
    for (const change of [{ revision: 0 }, { accountIds: [] }, { reviewerKey: null }, { endpoint: "external" },
      { accountIds: [account.accountId, account.accountId] }]) {
      assert.equal(parseBotNodePolicySnapshot({ ...extended, localReview: { ...localReview, ...change } }), null);
    }

    // Tampered lease fails signature check
    const tamperedLease = {
      ...fx.signedLease,
      payload: { ...fx.signedLease.payload, policyRevision: 999 },
    };
    const tamperedRes = verifyBotSigned(tamperedLease, {
      purpose: "bot-lease",
      issuer: fx.platformId,
      audience: { kind: "bot-node", nodeId: fx.nodeId },
      keyset: fx.keyset,
      time: fx.time,
      verify: verifyEd25519,
    });
    assert.equal(tamperedRes.ok, false);
    assert.equal(tamperedRes.error, "auth/invalid");

    // Full handshake proof channel binding check
    const offer = {
      t: "bot/offer",
      schemaVersion: 1,
      caps: [BOT_CAP_CORE],
      binding: fx.binding,
      connectionNonce: b64urlEncode(randomBytes(32)),
      lease: fx.signedLease,
    };
    assert.deepEqual(parseBotHandshakeFrame(offer), offer);

    const offerDigest = computeBotOfferDigest(offer, sha256Hex);
    const baseChallenge = {
      schemaVersion: 1,
      challengeId: `ch_${b64urlEncode(randomBytes(16))}`,
      nonce: b64urlEncode(randomBytes(32)),
      purpose: "bot-handshake",
      issuer: fx.nodeId,
      subject: {
        nodeId: fx.nodeId,
        botId: fx.botId,
        accountId: fx.accountId,
        registrationId: fx.registrationId,
        deviceId: fx.deviceId,
      },
      origin: fx.platformOrigin,
      path: BOT_PROTOCOL_PATH,
      offerDigest,
      connectionNonce: offer.connectionNonce,
      loginSessionId: fx.loginSessionId,
      leaseId: fx.leaseId,
      bindingId: fx.binding.bindingId,
      issuedAt: fx.now,
      expiresAt: fx.now + 60_000,
    };

    const nodeChallenge = { ...baseChallenge, audience: { kind: "device", deviceId: fx.deviceId } };
    const nodeProof = signBot(
      {
        schemaVersion: 1,
        purpose: "node-proof",
        issuer: fx.nodeId,
        audience: { kind: "device", deviceId: fx.deviceId },
        kid: fx.node.fingerprint,
        payload: { schemaVersion: 1, challenge: nodeChallenge, keyFingerprint: fx.node.fingerprint },
      },
      fx.node.privateKey,
    );
    assert.deepEqual(parseBotHandshakeFrame({ t: "bot/challenge", proof: nodeProof }), {
      t: "bot/challenge",
      proof: nodeProof,
    });

    const verifiedNode = verifyBotNodeProof(nodeProof, {
      binding: fx.binding,
      offer,
      time: fx.time,
      verify: verifyEd25519,
      sha256Hex,
    });
    assert.equal(verifiedNode.ok, true);

    // Wrong node key yields auth/node-key-mismatch
    const rogue = genKey();
    const rogueProof = signBot(
      {
        schemaVersion: 1,
        purpose: "node-proof",
        issuer: fx.nodeId,
        audience: { kind: "device", deviceId: fx.deviceId },
        kid: rogue.fingerprint,
        payload: { schemaVersion: 1, challenge: nodeChallenge, keyFingerprint: rogue.fingerprint },
      },
      rogue.privateKey,
    );
    const rogueCheck = verifyBotNodeProof(rogueProof, {
      binding: fx.binding,
      offer,
      time: fx.time,
      verify: verifyEd25519,
      sha256Hex,
    });
    assert.equal(rogueCheck.ok, false);
    assert.equal(rogueCheck.error, "auth/node-key-mismatch");

    // App proof verification & single-use replay rejection
    const appChallenge = { ...baseChallenge, audience: { kind: "bot-node", nodeId: fx.nodeId } };
    const appProof = signBot(
      {
        schemaVersion: 1,
        purpose: "app-proof",
        issuer: fx.deviceId,
        audience: { kind: "bot-node", nodeId: fx.nodeId },
        kid: fx.device.fingerprint,
        payload: { schemaVersion: 1, challenge: appChallenge, keyFingerprint: fx.device.fingerprint },
      },
      fx.device.privateKey,
    );
    const consumed = new Set();
    const appOk = verifyBotAppProof(appProof, {
      expectedChallenge: appChallenge,
      devicePublicKey: fx.device.publicKey,
      deviceKeyFingerprint: fx.device.fingerprint,
      isChallengeConsumed: id => consumed.has(id),
      time: fx.time,
      verify: verifyEd25519,
      sha256Hex,
    });
    assert.equal(appOk.ok, true);

    consumed.add(appChallenge.challengeId);
    const appReplay = verifyBotAppProof(appProof, {
      expectedChallenge: appChallenge,
      devicePublicKey: fx.device.publicKey,
      deviceKeyFingerprint: fx.device.fingerprint,
      isChallengeConsumed: id => consumed.has(id),
      time: fx.time,
      verify: verifyEd25519,
      sha256Hex,
    });
    assert.equal(appReplay.ok, false);
    assert.equal(appReplay.error, "auth/replay");
  });

  test("rejects accessor traps and canonicalizes arbitrary tool args deterministically", () => {
    let getterCalled = 0;
    const hostile = {};
    Object.defineProperty(hostile, "t", {
      enumerable: true,
      get() {
        getterCalled++;
        return "bot/rejected";
      },
    });
    assert.equal(parseBotHandshakeFrame(hostile), null);
    assert.equal(getterCalled, 0);

    assert.equal(
      botValueCanonicalJson({ b_key: 2, a_key: -1, nested: { z: true, a: null } }),
      '{"a_key":-1,"b_key":2,"nested":{"a":null,"z":true}}',
    );
    assert.equal(botCanonicalJson({ b: 2, a: 1 }), '{"a":1,"b":2}');
    assert.equal(
      botAuthEpochsEqual({ account: 1, node: 2, registration: 3, botGrant: 4 }, { account: 1, node: 2, registration: 3, botGrant: 4 }),
      true,
    );
    assert.equal(
      botAuthEpochsEqual({ account: 1, node: 2, registration: 3, botGrant: 4 }, { account: 1, node: 2, registration: 3, botGrant: 5 }),
      false,
    );
  });

  test("parses all RPC methods, server push frames, and rejects malformed/oversized frames", () => {
    const digest = "a".repeat(64);
    const validReqs = [
      { t: "req", id: "rstatus", method: "bot/turn/status", args: { requestId: "req_1", threadId: "main:bot_research:acc_1" } },
      {
        t: "req",
        id: "r1",
        method: "bot/turn/send",
        args: {
          requestId: "req_1",
          text: "hello",
          modelOverride: "openai/gpt-4.1-mini",
          attachments: [
            {
              attachmentId: "att_1",
              fileName: "note.txt",
              mimeType: "text/plain",
              bytes: 12,
              sha256: digest,
            },
          ],
        },
      },
      { t: "req", id: "r2", method: "bot/turn/cancel", args: { turnId: "turn_1", reason: "user" } },
      { t: "req", id: "r3", method: "bot/turn/subscribe", args: { afterSeq: 3 } },
      { t: "req", id: "r4", method: "bot/history", args: { limit: 20, cursor: "c_1" } },
      {
        t: "req",
        id: "r5",
        method: "bot/confirm/respond",
        args: {
          confirmId: "cfm_1",
          turnId: "turn_1",
          toolCallId: "tc_1",
          argsDigest: digest,
          decision: { approved: true },
        },
      },
      { t: "req", id: "r6a", method: "bot/model/options", args: {} },
      { t: "req", id: "r6", method: "bot/model/set", args: { model: "ollama/qwen3:8b" } },
      { t: "req", id: "r6b", method: "bot/model/set", args: { model: "ollama/qwen3:8b", reasoningEffort: "high" } },
      { t: "req", id: "r7", method: "bot/schedule/list", args: {} },
      {
        t: "req",
        id: "r8",
        method: "bot/schedule/create",
        args: { name: "daily", prompt: "summarize news", cron: "0 9 * * *" },
      },
      {
        t: "req",
        id: "r9",
        method: "bot/schedule/update",
        args: { scheduleId: "agent_1", prompt: "updated prompt", status: "paused" },
      },
      { t: "req", id: "r10", method: "bot/schedule/pause", args: { scheduleId: "agent_1" } },
      { t: "req", id: "r11", method: "bot/schedule/delete", args: { scheduleId: "agent_1" } },
      {
        t: "req",
        id: "r12",
        method: "bot/attachment/begin",
        args: { uploadId: "up_1", fileName: "pic.png", mimeType: "image/png", totalBytes: 100 },
      },
      {
        t: "req",
        id: "r13",
        method: "bot/attachment/chunk",
        args: { uploadId: "up_1", seq: 0, data: base64Encode(new TextEncoder().encode("hello")) },
      },
      { t: "req", id: "r14", method: "bot/attachment/commit", args: { uploadId: "up_1", sha256: digest } },
      { t: "req", id: "r15", method: "bot/attachment/abort", args: { uploadId: "up_1" } },
      { t: "req", id: "r16", method: "bot/deliverable/read", args: { deliverableId: "dlv_1", offset: 0, length: 1024 } },
    ];

    for (const req of validReqs) {
      const parsed = parseBotClientFrame(encodeBotFrame(req));
      assert.deepEqual(parsed, req);
    }

    // Reject unknown method, bad args, path traversal in fileName, oversized frame
    assert.throws(
      () => parseBotClientFrame(JSON.stringify({ t: "req", id: "x", method: "bot/shell/exec", args: {} })),
      err => err instanceof BotError && err.code === "protocol/unknown-method",
    );
    assert.throws(
      () => parseBotRpcArgs("bot/turn/send", { requestId: "req_2", text: "   " }),
      err => err instanceof BotError && err.code === "protocol/args-invalid",
    );
    assert.throws(
      () => parseBotRpcArgs("bot/schedule/create", { prompt: "hi", cron: "0 9 * * *", runAt: 12345 }),
      err => err instanceof BotError && err.code === "protocol/args-invalid",
    );
    assert.throws(
      () =>
        parseBotRpcArgs("bot/attachment/begin", {
          uploadId: "up_bad",
          fileName: "../etc/passwd",
          mimeType: "text/plain",
          totalBytes: 10,
        }),
      err => err instanceof BotError && err.code === "protocol/args-invalid",
    );
    for (const reasoningEffort of ["turbo", "", 3, null]) {
      assert.throws(
        () => parseBotRpcArgs("bot/model/set", { model: "ollama/qwen3:8b", reasoningEffort }),
        err => err instanceof BotError && err.code === "protocol/args-invalid",
      );
    }
    assert.throws(
      () => parseBotClientFrame("x".repeat(BOT_DEFAULT_LIMITS.maxFrameBytes + 1)),
      err => err instanceof BotError && err.code === "transport/frame-too-large",
    );

    // Validate all server push frames + terminal statuses
    const fx = makeFixture();
    const serverFrames = [
      {
        t: "bot/turn/started",
        turnId: "turn_1",
        requestId: "req_1",
        threadId: "main:bot_research:acc_1",
        seq: 1,
        model: "openai/gpt-4.1-mini",
        startedAt: fx.now,
      },
      {
        t: "bot/turn/delta",
        turnId: "turn_1",
        threadId: "main:bot_research:acc_1",
        seq: 2,
        kind: "text",
        delta: "Hi!",
        at: fx.now + 10,
      },
      {
        t: "bot/tool/progress",
        turnId: "turn_1",
        threadId: "main:bot_research:acc_1",
        seq: 3,
        toolCallId: "tc_1",
        toolName: "bot_schedule_create",
        phase: "awaiting_confirmation",
        at: fx.now + 20,
      },
      {
        t: "bot/confirm/request",
        turnId: "turn_1",
        threadId: "main:bot_research:acc_1",
        seq: 4,
        confirmation: {
          confirmId: "cfm_1",
          turnId: "turn_1",
          toolCallId: "tc_1",
          toolName: "bot_schedule_create",
          title: "Create Schedule",
          summary: "Daily news",
          argsDigest: digest,
          argsPreview: { cron: "0 9 * * *" },
          createdAt: fx.now + 20,
          expiresAt: fx.now + 320_000,
        },
      },
      {
        t: "bot/confirm/closed",
        confirmId: "cfm_1",
        turnId: "turn_1",
        threadId: "main:bot_research:acc_1",
        seq: 5,
        reason: "approved",
        at: fx.now + 30,
      },
      ...["completed", "cancelled", "failed", "incomplete", "unknown"].map((status, idx) => ({
        t: "bot/turn/terminal",
        turnId: `turn_${idx + 1}`,
        requestId: `req_${idx + 1}`,
        threadId: "main:bot_research:acc_1",
        seq: 6 + idx,
        status,
        finishedAt: fx.now + 40,
      })),
      {
        t: "bot/access/revoked",
        nodeId: fx.nodeId,
        botId: fx.botId,
        accountId: fx.accountId,
        reason: "grant_revoked",
        authEpoch: { account: 1, node: 1, registration: 1, botGrant: 2 },
        at: fx.now + 50,
      },
    ];

    for (const frame of serverFrames) {
      assert.deepEqual(parseBotServerFrame(encodeBotFrame(frame)), frame);
    }

    // Invalid terminal status rejected
    assert.throws(
      () =>
        parseBotServerFrame(
          JSON.stringify({
            t: "bot/turn/terminal",
            turnId: "t1",
            requestId: "r1",
            threadId: "th1",
            seq: 1,
            status: "bogus",
            finishedAt: fx.now,
          }),
        ),
      err => err instanceof BotError && err.code === "protocol/bad-frame",
    );
  });

  test("M3 control-plane path constants, Bot node HTTP challenge/proof and keyset trust rotation", () => {
    assert.equal(PLATFORM_TRUST_KEYS_PATH, "/api/v1/trust/keys");
    assert.equal(PLATFORM_BOT_NODE_CHALLENGES_PATH, "/api/v1/bot-nodes/challenges");
    assert.equal(PLATFORM_BOT_NODE_REGISTER_PATH, "/api/v1/bot-nodes/register");
    assert.equal(PLATFORM_BOT_NODE_REPORT_PATH, "/api/v1/bot-nodes/report");
    assert.equal(PLATFORM_BOT_NODE_CONTROL_PATH, "/api/v1/bot-nodes/control");
    assert.equal(PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, "/api/v1/bot-nodes/control-acks");
    assert.equal(PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, "/api/v1/bot-nodes/push/events");
    assert.equal(PLATFORM_APP_BOTS_PATH, "/api/v1/app/bots");
    assert.equal(PLATFORM_BOT_CONNECT_PATH, "/api/v1/bot-connect");
    assert.equal(PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH, "/api/v1/app/bot-push/preferences");
    assert.equal(PLATFORM_APP_BOT_PUSH_STATUS_PATH, "/api/v1/app/bot-push/status");
    assert.equal(PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, "/api/v1/app/bot-push/resolve");
    assert.deepEqual(BOT_NODE_PROOF_PURPOSES, [
      "bot-node-register",
      "bot-node-control",
      "bot-node-control-ack",
      "bot-node-push",
    ]);

    const fx = makeFixture();
    const challengeReq = {
      path: PLATFORM_BOT_NODE_REGISTER_PATH,
      bodyDigest: sha256Hex(Buffer.from("{}", "utf8")),
      nodeId: fx.nodeId,
      publicKey: fx.node.publicKey,
    };
    assert.deepEqual(parseBotNodeChallengeRequest(challengeReq), challengeReq);
    assert.equal(parseBotNodeChallengeRequest({ ...challengeReq, path: "/api/v1/auth/login" }), null);

    const challenge = {
      schemaVersion: 1,
      challengeId: `ch_${b64urlEncode(randomBytes(16))}`,
      nonce: b64urlEncode(randomBytes(32)),
      purpose: "bot-node-register",
      issuer: fx.nodeId,
      audience: { kind: "platform", platformId: fx.platformId },
      origin: fx.platformOrigin,
      method: "POST",
      path: PLATFORM_BOT_NODE_REGISTER_PATH,
      bodyDigest: challengeReq.bodyDigest,
      issuedAt: fx.now,
      expiresAt: fx.now + 60_000,
    };
    assert.deepEqual(parseBotNodeHttpChallenge(challenge), challenge);
    const unsignedProof = {
      schemaVersion: 1,
      purpose: "bot-node-http-proof",
      issuer: fx.nodeId,
      audience: challenge.audience,
      kid: fx.node.fingerprint,
      payload: {
        schemaVersion: 1,
        challenge,
        keyFingerprint: fx.node.fingerprint,
      },
    };
    const sig = cryptoSign(null, Buffer.from(botNodeHttpProofSigningBytes(unsignedProof)), fx.node.privateKey);
    const signedProof = { ...unsignedProof, signature: b64urlEncode(sig) };
    assert.deepEqual(parseBotNodeHttpSignedProof(signedProof), signedProof);
    assert.equal(
      verifyBotNodeHttpProof(signedProof, {
        nodeId: fx.nodeId,
        publicKey: fx.node.publicKey,
        keyFingerprint: fx.node.fingerprint,
        expectedChallenge: challenge,
        time: fx.time,
        verify: verifyEd25519,
      }).ok,
      true,
    );
    // Tampered bodyDigest rejected
    assert.equal(
      verifyBotNodeHttpProof(signedProof, {
        nodeId: fx.nodeId,
        publicKey: fx.node.publicKey,
        keyFingerprint: fx.node.fingerprint,
        expectedChallenge: { ...challenge, bodyDigest: "0".repeat(64) },
        time: fx.time,
        verify: verifyEd25519,
      }).ok,
      false,
    );

    // Bot objects verify against the unified trust keyset: bot-domain keys only, explicit revocation honored.
    const dshOnly = { ...fx.keyset, keys: [{ ...fx.keyset.keys[0], domain: "dsh", purposes: ["business-lease"] }] };
    const leaseContext = { purpose: "bot-lease", issuer: fx.platformId, audience: { kind: "bot-node", nodeId: fx.nodeId }, time: fx.time, verify: verifyEd25519 };
    assert.equal(verifyBotSigned(fx.signedLease, { ...leaseContext, keyset: fx.keyset }).ok, true);
    assert.equal(verifyBotSigned(fx.signedLease, { ...leaseContext, keyset: dshOnly }).error, "auth/invalid");
    assert.equal(verifyBotSigned(fx.signedLease, { ...leaseContext, keyset: { ...fx.keyset, revokedKeys: [fx.keyset.keys[0].kid] } }).error, "auth/invalid");
    assert.equal(verifyBotSigned(fx.signedLease, { ...leaseContext, keyset: fx.keyset, time: { ...fx.time, now: fx.keyset.expiresAt, lastTrustedNow: fx.keyset.expiresAt } }).error, "authority/unavailable");
  });

  test("M3 register/report/control/ack, App directory/connect and Bot push parsers enforce exact schemas", () => {
    const fx = makeFixture();
    const regReq = {
      schemaVersion: 1,
      nodeId: fx.nodeId,
      publicKey: fx.node.publicKey,
      displayName: "Primary Bot Node",
      transport: "public-wss",
      endpoint: "wss://bots.example.com/bot/v1",
      tlsSpkiSha256B64: null,
      runtimeVersion: "0.0.0",
    };
    assert.deepEqual(parseBotNodeRegisterRequest(regReq), regReq);
    assert.equal(parseBotNodeRegisterRequest({ ...regReq, endpoint: "wss://127.0.0.1/bot/v1" }), null);

    const regRes = {
      schemaVersion: 1,
      nodeId: fx.nodeId,
      publicKey: fx.node.publicKey,
      keyFingerprint: fx.node.fingerprint,
      displayName: "Primary Bot Node",
      transport: "public-wss",
      endpoint: "wss://bots.example.com/bot/v1",
      tlsSpkiSha256B64: null,
      approval: "pending",
      status: "enabled",
      nodeEpoch: 1,
      desiredRevision: 0,
      appliedRevision: 0,
      runtimeVersion: "0.0.0",
      createdAt: fx.now,
      updatedAt: fx.now,
    };
    assert.deepEqual(parseBotNodeRegisterResponse(regRes), regRes);

    const descriptor = {
      botId: fx.botId,
      displayName: "Research Bot",
      description: "Web research assistant",
      avatar: null,
      status: "enabled",
      definitionRevision: 2,
      allowedModels: ["openai/gpt-4.1-mini"],
      capabilityPacks: ["core", "search"],
    };
    assert.deepEqual(parseBotDescriptor(descriptor), descriptor);
    // Sensitive fields like systemPrompt / apiKey MUST be rejected
    assert.equal(parseBotDescriptor({ ...descriptor, systemPrompt: "secret" }), null);
    assert.equal(parseBotDescriptor({ ...descriptor, apiKey: "sk-123" }), null);

    const reportReq = {
      schemaVersion: 1,
      reportRevision: 1,
      capabilities: { webSearch: true, webRead: true, browser: false, schedules: true, googleConnector: false },
      models: [
        {
          id: "magpie/gpt-5",
          displayName: "GPT-5",
          providerId: "magpie",
          inputModalities: ["text", "image"],
          reasoningEfforts: ["low", "medium", "high"],
          source: "discovered",
        },
      ],
    };
    assert.deepEqual(parseBotNodeReportRequest(reportReq), reportReq);
    // Sensitive fields like apiKey MUST be rejected
    assert.equal(parseBotNodeReportRequest({ ...reportReq, models: [{ ...reportReq.models[0], apiKey: "leak" }] }), null);
    assert.equal(parseBotNodeReportRequest({ ...reportReq, models: [{ ...reportReq.models[0], inputModalities: ["image"] }] }), null);
    assert.deepEqual(
      parseBotNodeReportResponse({ schemaVersion: 1, nodeId: fx.nodeId, reportRevision: 1, acceptedCount: 1, reportedAt: fx.now }),
      { schemaVersion: 1, nodeId: fx.nodeId, reportRevision: 1, acceptedCount: 1, reportedAt: fx.now },
    );

    // Node daily usage report (UTC dayKey)
    assert.equal(PLATFORM_BOT_NODE_USAGE_PATH, "/api/v1/bot-nodes/usage");
    const usageReq = {
      schemaVersion: 1,
      dayKey: "2026-12-04",
      accounts: [
        {
          accountId: fx.accountId,
          turnsCount: 12,
          tokensUsed: 42_100,
          searchCalls: 5,
          browserPages: 3,
          activeSchedules: 2,
          updatedAt: fx.now,
        },
      ],
    };
    assert.deepEqual(parseBotNodeUsageReportRequest(usageReq), usageReq);
    assert.equal(parseBotNodeUsageReportRequest({ ...usageReq, dayKey: "2026-02-30" }), null);
    assert.equal(parseBotNodeUsageReportRequest({ ...usageReq, accounts: [{ ...usageReq.accounts[0], tokensUsed: -1 }] }), null);
    assert.deepEqual(
      parseBotNodeUsageReportResponse({ schemaVersion: 1, nodeId: fx.nodeId, dayKey: "2026-12-04", acceptedCount: 1, reportedAt: fx.now }),
      { schemaVersion: 1, nodeId: fx.nodeId, dayKey: "2026-12-04", acceptedCount: 1, reportedAt: fx.now },
    );

    // Account policy parsers
    assert.deepEqual(parseBotAccountPermissions(DEFAULT_BOT_ACCOUNT_PERMISSIONS), DEFAULT_BOT_ACCOUNT_PERMISSIONS);
    assert.deepEqual(parseBotAccountQuotas(DEFAULT_BOT_ACCOUNT_QUOTAS), DEFAULT_BOT_ACCOUNT_QUOTAS);
    assert.equal(parseBotAccountQuotas({ ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTokens: 0 }), null);
    assert.deepEqual(parseBotModelMetadata(reportReq.models[0]), reportReq.models[0]);
    assert.deepEqual(parseBotNodeCapabilitiesReport(reportReq.capabilities), reportReq.capabilities);
    assert.equal(
      parseBotAccountPolicyEntry({
        accountId: fx.accountId,
        status: "enabled",
        permissions: DEFAULT_BOT_ACCOUNT_PERMISSIONS,
        allowedModels: ["magpie/gpt-5"],
        defaultModel: "magpie/other",
        quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
        policyRevision: 1,
      }),
      null,
    );

    const pollReq = { afterCursor: 0, reconcileOperationIds: [], waitMs: 25_000 };
    assert.deepEqual(parseBotNodeControlPollRequest(pollReq), pollReq);
    assert.equal(parseBotNodeControlPollRequest({ ...pollReq, waitMs: 30_000 }), null);

    const opId = `op_${b64urlEncode(randomBytes(16))}`;
    const ackBody = {
      operationId: opId,
      status: "applied",
      resultRevision: 10,
      controlCursor: 1,
      error: null,
    };
    const ack = {
      ...ackBody,
      resultDigest: sha256Hex(botNodeControlAckDigestBytes(fx.nodeId, 10, ackBody)),
    };
    assert.deepEqual(parseBotNodeControlAckRequest(ack), ack);
    assert.equal(parseBotNodeControlAckRequest({ ...ack, resultRevision: null }), null);

    const pollRes = {
      schemaVersion: 1,
      nodeId: fx.nodeId,
      desiredRevision: 10,
      appliedRevision: 0,
      controlCursor: 0,
      restrictionPendingRevision: null,
      deliveries: [
        {
          cursor: 1,
          operationId: opId,
          kind: "policy",
          desiredRevision: 10,
          baseAppliedRevision: 0,
          snapshot: fx.signedPolicy,
          revocation: null,
        },
      ],
      reconciliation: [],
    };
    assert.deepEqual(parseBotNodeControlPollResponse(pollRes), pollRes);

    const appBots = {
      schemaVersion: 1,
      bots: [
        {
          nodeId: fx.nodeId,
          nodeDisplayName: "Primary Bot Node",
          bot: descriptor,
          role: "user",
          grantEpoch: 1,
          presence: "online",
          presenceValidForMs: 55_000,
        },
      ],
    };
    assert.deepEqual(parseAppBotsResponse(appBots), appBots);

    const connectReq = { nodeId: fx.nodeId, botId: fx.botId, registrationId: fx.registrationId };
    assert.deepEqual(parseBotConnectRequest(connectReq), connectReq);
    const connectRes = {
      schemaVersion: 1,
      binding: fx.binding,
      lease: fx.signedLease,
      presence: { nodeId: fx.nodeId, state: "online", validForMs: 50_000 },
    };
    assert.deepEqual(parseBotConnectResponse(connectRes), connectRes);

    // Bot push contracts
    assert.deepEqual(BOT_PUSH_KINDS, ["bot/turn-ended", "bot/confirm-request", "bot/schedule-fired",
      "bot/task-milestone", "bot/task-attention", "bot/task-result"]);
    const bpe = makeBotPushEventId(fx.nodeId, fx.botId, "bot/confirm-request", "main:bot_research:acc_1", "cfm_1", sha256Hex);
    assert.equal(isBotPushEventId(bpe), true);
    const bpd = `bpd_${b64urlEncode(randomBytes(24))}`;
    const bps = `bps_${b64urlEncode(randomBytes(24))}`;
    assert.equal(isBotPushDeliveryId(bpd), true);
    assert.equal(isBotPushSubscriptionId(bps), true);
    assert.equal(isBotPushDeliveryId(`pd_${b64urlEncode(randomBytes(24))}`), false);

    const pushPub = {
      schemaVersion: 1,
      action: "publish",
      requestId: "req_push_12345",
      eventId: bpe,
      botId: fx.botId,
      accountId: fx.accountId,
      threadId: "main:bot_research:acc_1",
      kind: "bot/confirm-request",
      confirmId: "cfm_1",
      policyRevision: 10,
      occurredAt: fx.now,
      expiresAt: fx.now + 60_000,
      online: false,
    };
    assert.deepEqual(parseBotPushEventRequest(pushPub), pushPub);
    const detached = { ...pushPub, privateApproval: true };
    assert.deepEqual(parseBotPushEventRequest(detached), detached);
    assert.equal(parseBotPushEventRequest({ ...pushPub, privateApproval: false }), null);
    // Reject extra content field (zero content leakage)
    assert.equal(parseBotPushEventRequest({ ...pushPub, text: "secret chat message" }), null);
    // Confirm event without confirmId rejected
    const { confirmId: _c, ...missingConfirm } = pushPub;
    assert.equal(parseBotPushEventRequest(missingConfirm), null);
    assert.equal(parseBotPushEventRequest({ ...missingConfirm, kind: "bot/turn-ended", privateApproval: true }), null);

    const pushRevoke = {
      schemaVersion: 1,
      action: "revoke",
      requestId: "req_revoke_12345",
      eventId: bpe,
      expiresAt: fx.now + 60_000,
    };
    assert.deepEqual(parseBotPushEventRequest(pushRevoke), pushRevoke);
    assert.deepEqual(
      parseBotPushEventResponse({ schemaVersion: 1, eventId: bpe, state: "recorded", queued: 1, accepted: 0, invalidated: 0 }),
      { schemaVersion: 1, eventId: bpe, state: "recorded", queued: 1, accepted: 0, invalidated: 0 },
    );

    const prefsReq = {
      schemaVersion: 1,
      requestId: "req_prefs_12345",
      registrationId: fx.registrationId,
      channelGeneration: 1,
      nodeId: fx.nodeId,
      botId: fx.botId,
      revision: 1,
      kinds: ["bot/turn-ended", "bot/confirm-request"],
    };
    assert.deepEqual(parseBotPushPreferencesRequest(prefsReq), prefsReq);
    assert.deepEqual(
      parseBotPushPreferencesResponse({ schemaVersion: 1, revision: 1, subscriptions: [{ kind: "bot/turn-ended", subscriptionId: bps }] }),
      { schemaVersion: 1, revision: 1, subscriptions: [{ kind: "bot/turn-ended", subscriptionId: bps }] },
    );

    const statusReq = { schemaVersion: 1, registrationId: fx.registrationId, nodeId: fx.nodeId, botId: fx.botId };
    assert.deepEqual(parseBotPushStatusRequest(statusReq), statusReq);
    assert.deepEqual(
      parseBotPushStatusResponse({ schemaVersion: 1, nodeAvailable: true, channelGeneration: 1, channelActive: true, channelState: "active" }),
      { schemaVersion: 1, nodeAvailable: true, channelGeneration: 1, channelActive: true, channelState: "active" },
    );

    const resolveReq = { schemaVersion: 1, registrationId: fx.registrationId, deliveryId: bpd };
    assert.deepEqual(parseBotPushResolveRequest(resolveReq), resolveReq);
    const resolveRes = {
      schemaVersion: 1,
      targetKind: "bot",
      nodeId: fx.nodeId,
      botId: fx.botId,
      threadId: "main:bot_research:acc_1",
      kind: "bot/confirm-request",
      confirmId: "cfm_1",
      eventId: bpe,
      expiresAt: fx.now + 60_000,
    };
    assert.deepEqual(parseBotPushResolveResponse(resolveRes), resolveRes);

    const providerData = {
      v: "1",
      deliveryId: bpd,
      subscriptionId: bps,
      eventId: bpe,
      channelGeneration: "1",
      expiresAt: String(fx.now + 60_000),
    };
    assert.deepEqual(parseBotPushProviderData(providerData), providerData);
  });
});


describe("personal Bot protocol", () => {
  test("validates the app directory, typed mutations and owner-only settings", () => {
    assert.equal(PLATFORM_APP_PERSONAL_BOTS_PATH, "/api/v1/app/bots/personal");
    assert.equal(PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, "/api/v1/app/bots/personal/operations");
    assert.equal(PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, "/api/v1/bot-nodes/personal/sync");
    assert.equal(isBotPersonalAvatar("whale:blue"), true);
    assert.equal(isBotPersonalAvatar("whale"), false);
    assert.equal(isBotPersonalAvatar("dragon:blue"), false);
    const item = {
      nodeId: `bn_${"a".repeat(32)}`,
      botId: "personal_abc",
      displayName: "私人助手",
      avatar: "whale:blue",
      revision: 2,
      operationId: `op_${b64urlEncode(randomBytes(16))}`,
      state: "ready",
    };
    assert.deepEqual(parseBotPersonalAppDirectory({
      schemaVersion: 1, creation: { limit: 5, used: 1, available: true }, bots: [item],
    }), { schemaVersion: 1, creation: { limit: 5, used: 1, available: true }, bots: [item] });
    assert.equal(parseBotPersonalAppDirectory({ schemaVersion: 1, creation: null, bots: [item] }).creation, null);
    assert.equal(parseBotPersonalAppDirectory({
      schemaVersion: 1, creation: { limit: 5, used: 1, available: true }, bots: [{ ...item, avatar: "bad" }],
    }), null);

    const create = { operationId: `op_${b64urlEncode(randomBytes(16))}`, type: "create", displayName: "新 Bot", avatar: "star:teal" };
    assert.deepEqual(parseBotPersonalMutation(create), create);
    const update = { ...create, type: "update", nodeId: item.nodeId, botId: item.botId, expectedRevision: 2 };
    assert.deepEqual(parseBotPersonalMutation(update), update);
    assert.equal(parseBotPersonalMutation({ ...update, expectedRevision: 0 }), null);
    assert.equal(parseBotPersonalMutation({ ...create, displayName: " x " }), null);
    assert.deepEqual(parseBotPersonalSettings({ revision: 3, instructions: "简洁一些" }), { revision: 3, instructions: "简洁一些" });
    assert.equal(parseBotPersonalSettings({ revision: 3, instructions: "\u0001bad" }), null);
  });

  test("parses signed personal commands and ACKs and keeps the signing domain stable", () => {
    const payload = {
      schemaVersion: 1, platformId: "platform_fixture", nodeId: `bn_${"d".repeat(32)}`,
      operationId: `op_${b64urlEncode(randomBytes(16))}`, botId: "personal_x", ownerAccountId: `acc_${b64urlEncode(randomBytes(16))}`,
      revision: 1, issuedAt: 1_800_000_000_000, expiresAt: 1_800_000_000_000 + 120_000,
      change: { type: "upsert", displayName: "X", avatar: "wave:teal" },
    };
    const first = Buffer.from(botPersonalCommandSigningBytes(payload));
    const second = Buffer.from(botPersonalCommandSigningBytes({ ...payload, change: { ...payload.change } }));
    assert.deepEqual(first, second);
    assert.match(first.toString("utf8"), /^dshmobile-bot-personal-command\/v1\n/);
    const response = {
      schemaVersion: 1,
      commands: [{ payload, keyId: "a".repeat(64), signature: b64urlEncode(randomBytes(64)) }],
    };
    assert.deepEqual(parseBotPersonalNodeSyncResponse(response), response);
    assert.equal(parseBotPersonalNodeSyncResponse({ ...response, commands: [{ ...response.commands[0], signature: "short" }] }), null);
    const request = {
      schemaVersion: 1,
      acknowledgements: [{ operationId: payload.operationId, botId: payload.botId, revision: 1,
        status: "applied", descriptor: {
          botId: payload.botId, displayName: "X", description: "", avatar: "wave:teal", status: "enabled",
          definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"],
        }, error: null }],
    };
    assert.deepEqual(parseBotPersonalNodeSyncRequest(request), request);
    assert.equal(parseBotPersonalNodeSyncRequest({ ...request, acknowledgements: [{ ...request.acknowledgements[0], error: "apply-failed" }] }), null);
  });
});


describe("optional bot context fields", () => {
  const sha = "a".repeat(64);
  const base = () => ({
    schemaVersion: 1, protocolVersion: BOT_PROTOCOL_VERSION,
    nodeId: "bn_" + "1".repeat(32), botId: "assistant", accountId: "acc_" + "A".repeat(22),
    registrationId: "reg_" + "A".repeat(22), deviceId: "d_" + "2".repeat(32), leaseId: "lease_" + "A".repeat(22),
    bindingId: "bb_" + sha.slice(0, 32), threadId: "main:assistant:acc", negotiatedCaps: [BOT_CAP_CORE],
    limits: { maxFrameBytes: 1, maxAttachmentBytes: 1, maxAttachmentChunkBytes: 1, maxDeliverableChunkBytes: 1, confirmationTtlMs: 1 },
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    policyRevision: 1, leaseExpiresAt: 2, policyExpiresAt: 2, selectedModel: "a/b", modelCatalog: ["a/b", "a/c"],
    capabilityPacks: ["core"], activeTurn: null, pendingConfirmations: [],
  });
  test("constants exist", () => {
    assert.equal(BOT_CAP_REASONING, "bot/v1/reasoning");
    assert.ok(BOT_REASONING_EFFORTS.includes("high"));
  });
  test("B01 reply actions require an explicit personal context, even if a legacy node echoes every cap", () => {
    const echo = { ...base(), negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_REPLY_ACTIONS] };
    assert.deepEqual(parseBotContextV1(echo), echo);
    assert.equal(parseBotContextV1({ ...echo, replyActions: true }), null);
    const records = { ...echo, threadsSummary: { activeThreadId: echo.threadId, totalCount: 1 }, privateRecords: true };
    assert.equal(parseBotContextV1(records).replyActions, undefined);
    const accepted = { ...records, replyActions: true };
    assert.deepEqual(parseBotContextV1(accepted), accepted);
    for (const cap of [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_REPLY_ACTIONS]) {
      assert.equal(parseBotContextV1({ ...accepted, negotiatedCaps: accepted.negotiatedCaps.filter(x => x !== cap) }), null);
    }
    for (const replyActions of [false, 1, "true", null]) assert.equal(parseBotContextV1({ ...accepted, replyActions }), null);
    assert.equal(parseBotContextV1({ ...accepted, threadId: `t:bot:user:ct_${"1".repeat(32)}` }), null);
    const { privateRecords, ...missing } = accepted;
    assert.equal(parseBotContextV1(missing), null);
  });
  test("private markers require negotiated records and topics on personal connections, never a cap echo alone", () => {
    const echoed = { ...base(), negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL] };
    assert.deepEqual(parseBotContextV1(echoed), echoed);
    const records = { ...echoed, threadsSummary: { activeThreadId: echoed.threadId, totalCount: 1 }, privateRecords: true };
    assert.deepEqual(parseBotContextV1(records), records);
    const accepted = { ...records, privateApproval: true };
    assert.deepEqual(parseBotContextV1(accepted), accepted);
    for (const cap of [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL]) {
      assert.equal(parseBotContextV1({ ...accepted, negotiatedCaps: accepted.negotiatedCaps.filter(x => x !== cap) }), null);
    }
    for (const patch of [{ privateRecords: false }, { privateApproval: false }, { threadId: "group:1" }]) {
      assert.equal(parseBotContextV1({ ...accepted, ...patch }), null);
    }
    const { threadsSummary, ...noThreads } = accepted;
    const { privateRecords, ...noRecords } = accepted;
    assert.equal(parseBotContextV1(noThreads), null);
    assert.equal(parseBotContextV1(noRecords), null);
  });
  test("optional keys are validated when present and the base stays exact", () => {
    const ok = (extra) => parseBotContextV1({ ...base(), ...extra }) !== null;
    assert.equal(ok({}), true, "the base context itself must be valid");
    assert.equal(ok({ modelEfforts: { "a/b": ["low", "high"] }, selectedReasoningEffort: "high" }), true);
    assert.equal(ok({ modelEfforts: { "a/b": ["low"] }, selectedReasoningEffort: null }), true);
    assert.equal(ok({ modelEfforts: { "a/b": ["low"] }, selectedReasoningEffort: "high" }), false);
    assert.equal(ok({ selectedReasoningEffort: "high" }), false);
    assert.equal(ok({ modelEfforts: { "a/b": [] } }), false);
    assert.equal(ok({ modelEfforts: { "a/b": ["turbo"] } }), false);
    assert.equal(ok({ unknown: 1 }), false);
  });
  test("chat features require negotiation and can only advertise supported formats and catalog models", () => {
    const chatFeatures = {
      webSearch: "unconfigured", webRead: "available", defaultModel: "a/b",
      imageModels: ["a/c"], attachmentMimeTypes: ["image/png", "text/plain"],
    };
    const context = { ...base(), negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_CHAT_FEATURES] };
    assert.equal(parseBotContextV1(context).chatFeatures, undefined);
    assert.deepEqual(parseBotContextV1({ ...context, chatFeatures }).chatFeatures, chatFeatures);
    assert.equal(parseBotContextV1({ ...base(), chatFeatures }), null);
    for (const patch of [
      { webSearch: true }, { imageModels: ["a/unknown"] }, { defaultModel: "a/unknown" },
      { attachmentMimeTypes: ["image/gif"] }, { attachmentMimeTypes: ["image/png", "image/png"] },
    ]) {
      assert.equal(parseBotContextV1({ ...context, chatFeatures: { ...chatFeatures, ...patch } }), null);
    }
  });
  test("live model options require explicit support and reference only catalog models", () => {
    const context = { ...base(), negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_MODEL_OPTIONS] };
    assert.equal(parseBotContextV1(context).modelOptions, undefined);
    assert.equal(parseBotContextV1({ ...context, modelOptions: true }).modelOptions, true);
    assert.equal(parseBotContextV1({ ...base(), modelOptions: true }), null);
    assert.throws(() => parseBotRpcArgs("bot/model/options", { accountId: "other" }), { code: "protocol/args-invalid" });
    const options = {
      modelCatalog: ["a/b", "a/c"], selectedModel: "a/b", modelEfforts: { "a/b": ["high"] },
      selectedReasoningEffort: "high", imageModels: ["a/c"], attachmentMimeTypes: ["image/png", "text/plain"],
    };
    assert.deepEqual(parseBotModelOptions(options), options);
    for (const patch of [
      { imageModels: ["a/unknown"] }, { selectedModel: "a/unknown" },
      { selectedReasoningEffort: "low" }, { modelEfforts: { "a/b": ["high"], "a/unknown": ["low"] } },
      { attachmentMimeTypes: ["image/gif"] },
    ]) {
      assert.equal(parseBotModelOptions({ ...options, ...patch }), null);
    }
  });
  test("Google's explicit support marker requires a negotiated capability and accepts legacy context", () => {
    const legacy = { ...base(), negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_GOOGLE_CONNECTION] };
    assert.equal(parseBotContextV1(legacy).googleConnection, undefined);
    assert.equal(parseBotContextV1({ ...legacy, googleConnection: true }).googleConnection, true);
    assert.equal(parseBotContextV1({ ...legacy, googleConnection: false }), null);
    assert.equal(parseBotContextV1({ ...base(), googleConnection: true }), null);
  });
  test("turn sources require explicit node support and capability negotiation", () => {
    assert.equal(BOT_CAP_TURN_SOURCES, "bot/v1/turn-sources");
    const echoed = { ...base(), negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_TURN_SOURCES] };
    assert.equal(Object.hasOwn(parseBotContextV1(echoed), "turnSources"), false);
    assert.equal(parseBotContextV1({ ...echoed, turnSources: true }).turnSources, true);
    assert.equal(parseBotContextV1({ ...echoed, turnSources: false }), null);
    assert.equal(parseBotContextV1({ ...base(), turnSources: true }), null);
  });
  test("recent history requires explicit node support and capability negotiation", () => {
    assert.equal(BOT_CAP_RECENT_HISTORY, "bot/v1/recent-history");
    const echoed = { ...base(), negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_RECENT_HISTORY] };
    assert.equal(Object.hasOwn(parseBotContextV1(echoed), "recentHistory"), false);
    assert.equal(parseBotContextV1({ ...echoed, recentHistory: true }).recentHistory, true);
    assert.equal(parseBotContextV1({ ...echoed, recentHistory: false }), null);
    assert.equal(parseBotContextV1({ ...base(), recentHistory: true }), null);
  });
  test("turn status requires both the negotiated capability and explicit node support", () => {
    assert.equal(BOT_CAP_TURN_STATUS, "bot/v1/turn-status");
    const echoed = { ...base(), negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_TURN_STATUS] };
    assert.equal(Object.hasOwn(parseBotContextV1(base()), "turnStatus"), false);
    assert.equal(Object.hasOwn(parseBotContextV1(echoed), "turnStatus"), false);
    assert.equal(parseBotContextV1({ ...echoed, turnStatus: true }).turnStatus, true);
    assert.equal(parseBotContextV1({ ...echoed, turnStatus: false }), null);
    assert.equal(parseBotContextV1({ ...base(), turnStatus: true }), null);
  });
});

test("terminal Bot turn metadata validates attachment, connector, and public source records", () => {
  const terminal = {
    t: "bot/turn/terminal", turnId: "turn_1", requestId: "req_1", threadId: "main:bot_research:acc_1",
    seq: 2, status: "completed", finishedAt: 42,
  };
  const evidence = {
    assistantMessageId: "msg_1",
    connectorHints: ["github", "google"],
    sources: [
      { kind: "web", label: "Public document", url: "https://example.com/document" },
      { kind: "attachment", label: "notes.pdf" },
      { kind: "github", label: "Issue", url: "https://github.com/org/repo/issues/42" },
    ],
  };
  assert.deepEqual(parseBotServerFrame(encodeBotFrame(terminal)), terminal);
  assert.deepEqual(parseBotServerFrame(encodeBotFrame({ ...terminal, ...evidence })), { ...terminal, ...evidence });
  for (const patch of [
    { assistantMessageId: "" }, { assistantMessageId: " ".repeat(129) },
    { connectorHints: ["github", "github"] }, { connectorHints: ["unknown_connector"] },
    { sources: [{ kind: "web", label: "Public document", url: "https://example.com/document?token=secret" }] },
    { sources: [{ kind: "attachment", label: "notes.pdf", url: "https://example.com/document" }] },
    { sources: [{ kind: "github", label: "Issue", url: "https://github.com/apps/example/installations/new" }] },
  ]) {
    assert.throws(() => parseBotServerFrame(encodeBotFrame({ ...terminal, ...evidence, ...patch })), { code: "protocol/bad-frame" });
  }
});

test("Bot history parses the optional recent order and leaves legacy requests valid", () => {
  const legacy = { limit: 10, cursor: "10" };
  assert.deepEqual(parseBotRpcArgs("bot/history", legacy), legacy);
  const recent = { limit: 10, cursor: "before:bXNnXzE", order: "recent" };
  assert.deepEqual(parseBotRpcArgs("bot/history", recent), recent);
  for (const order of ["oldest", "", null, true]) {
    assert.throws(() => parseBotRpcArgs("bot/history", { order }), { code: "protocol/args-invalid" });
  }
});

test("turn status validates exact query arguments and response records", () => {
  const requestId = "req_1";
  const threadId = "main:bot_research:acc_1";
  const turnId = "turn_1";
  for (const args of [
    { requestId }, { threadId }, { requestId: "bad id", threadId }, { requestId, threadId: "" },
    { requestId, threadId: "x".repeat(257) }, { requestId, threadId, turnId },
  ]) {
    assert.throws(() => parseBotRpcArgs("bot/turn/status", args), { code: "protocol/args-invalid" });
  }
  for (const status of ["running", "completed", "cancelled", "failed", "incomplete", "unknown", "not_dispatched"]) {
    const response = { requestId, status, turnId };
    const parsed = parseBotTurnStatusResponse(response);
    assert.deepEqual(parsed, response);
    assert.notEqual(parsed, response);
  }
  assert.deepEqual(parseBotTurnStatusResponse({ requestId, status: "unknown" }), { requestId, status: "unknown" });
  assert.deepEqual(parseBotTurnStatusResponse({ requestId, status: "running" }), { requestId, status: "running" });
  let accessed = false;
  for (const response of [
    null, [], { status: "unknown" }, { requestId }, { requestId: "bad id", status: "unknown" },
    { requestId, status: "dispatched" }, { requestId, status: "running", turnId: null },
    { requestId, status: "running", turnId: "" }, { requestId, status: "running", threadId },
    { requestId, status: "running", get turnId() { accessed = true; return turnId; } },
  ]) {
    assert.equal(parseBotTurnStatusResponse(response), null);
  }
  assert.equal(accessed, false);
});

test("Google authorization binds changeOperationId, exact response records and browser destination", () => {
  const changeOperationId = `op_${"A".repeat(22)}`;
  const start = { action: "start", changeOperationId };
  assert.deepEqual(parseBotRpcArgs("bot/google/connection", start), start);
  assert.equal(parseBotGoogleConnectionRequest({ action: "start", services: ["gmail", "calendar"] }), null);
  assert.equal(parseBotGoogleConnectionRequest({ action: "start", changeOperationId: "bad" }), null);
  assert.equal(parseBotGoogleConnectionRequest({ ...start, accountId: "different-account" }), null);
  assert.equal(parseBotGoogleConnectionRequest({ action: "grant", revision: 1, services: ["calendar"] }), null);
  assert.equal(parseBotGoogleConnectionRequest({ action: "disconnect", revision: 1 }), null);
  const reply = { action: "start", attemptId: "A".repeat(22), expiresAt: 2000,
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=fixture" };
  assert.deepEqual(parseBotGoogleConnectionResponse(reply), reply);
  for (const address of [reply.authorizationUrl.replace(".com/", ".com.example/"), reply.authorizationUrl + "#bad",
    reply.authorizationUrl.replace(".com/", ".com@elsewhere.example/"), reply.authorizationUrl.replace("v2/auth", "v2/token")]) {
    assert.equal(parseBotGoogleConnectionResponse({ ...reply, authorizationUrl: address }), null);
  }
  const connected = { action: "view", connection: { email: "person@example.com", revision: 1, state: "connected",
    services: ["drive"], grantedServices: ["drive"] } };
  assert.deepEqual(parseBotGoogleConnectionResponse(connected), connected);
  assert.equal(parseBotGoogleConnectionResponse({ ...connected, connection: { ...connected.connection, grantedServices: ["gmail"] } }), null);
  assert.equal(parseBotGoogleConnectionResponse({ ...connected, connection: { ...connected.connection, refreshToken: "secret" } }), null);
});

test("CLI connector authorization binds changeOperationId and validates GitHub device codes, Feishu URLs and WeCom QR payloads", () => {
  const changeOperationId = `op_${"B".repeat(21)}A`;
  const githubStart = { action: "start", connector: "github", changeOperationId };
  assert.deepEqual(parseBotRpcArgs("bot/cli/connection", githubStart), githubStart);
  assert.deepEqual(parseBotCliConnectionRequest({ action: "list" }), { action: "list" });
  assert.deepEqual(parseBotCliConnectionRequest({ action: "token", connector: "github", token: "ghp_1234567890abcdef", changeOperationId }),
    { action: "token", connector: "github", token: "ghp_1234567890abcdef", changeOperationId });
  assert.equal(parseBotCliConnectionRequest({ action: "token", connector: "feishu", token: "ghp_1234567890abcdef", changeOperationId }), null);
  assert.equal(parseBotCliConnectionRequest({ action: "start", connector: "github" }), null);
  assert.equal(parseBotCliConnectionRequest({ action: "toggle", connector: "github", revision: 1, enabled: false }), null);
  assert.equal(parseBotCliConnectionRequest({ action: "disconnect", connector: "github", revision: 1 }), null);
  const attemptId = "A".repeat(22);
  const githubReply = {
    action: "start", connector: "github", attemptId, expiresAt: 2_000,
    challenge: { kind: "device_code", userCode: "ABCD-1234", verificationUrl: "https://github.com/login/device" },
  };
  assert.deepEqual(parseBotCliConnectionResponse(githubReply), githubReply);
  assert.equal(parseBotCliConnectionResponse({
    ...githubReply, challenge: { kind: "device_code", userCode: "ABCD-1234", verificationUrl: "https://evil.example/device" },
  }), null);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const feishuReply = {
    action: "start", connector: "feishu", attemptId, expiresAt: 2_000,
    challenge: { kind: "url", url: "https://accounts.feishu.cn/oauth/v2/authorize?user_code=ABCD", qrPngBase64: png },
  };
  assert.deepEqual(parseBotCliConnectionResponse(feishuReply), feishuReply);
  assert.equal(parseBotCliConnectionResponse({ ...feishuReply, challenge: { ...feishuReply.challenge, url: "https://evil.example/login" } }), null);
  assert.equal(parseBotCliConnectionResponse({ ...feishuReply, challenge: { kind: "qr", qrPngBase64: png }, connector: "feishu" }), null);
  const wecomReply = {
    action: "start", connector: "wecom", attemptId, expiresAt: 2_000,
    challenge: { kind: "qr", qrPngBase64: png },
  };
  assert.deepEqual(parseBotCliConnectionResponse(wecomReply), wecomReply);
  assert.equal(parseBotCliConnectionResponse({ ...wecomReply, deviceCode: "secret" }), null);
});

test("custom remote MCP connector contracts validate HTTPS URLs, auth modes, changeOperationId, and responses", () => {
  const createOAuth = { action: "create", name: "Notion", url: "https://mcp.notion.com/mcp", authMode: "oauth" };
  assert.deepEqual(parseBotRpcArgs("bot/mcp/connection", createOAuth), createOAuth);
  assert.equal(parseBotMcpConnectionRequest({ ...createOAuth, url: "http://mcp.notion.com/mcp" }), null);
  assert.equal(parseBotMcpConnectionRequest({ ...createOAuth, url: "https://localhost/mcp" }), null);
  assert.equal(parseBotMcpConnectionRequest({ action: "create", name: "API", url: "https://mcp.example.com/mcp", authMode: "bearer" }), null);
  const createBearer = {
    action: "create", name: "GitHub MCP", url: "https://api.githubcopilot.com/mcp/", authMode: "bearer", bearerToken: "ghp_secret_token",
  };
  assert.deepEqual(parseBotMcpConnectionRequest(createBearer), createBearer);
  const createHeaders = {
    action: "create", name: "Custom", url: "https://mcp.example.com/v1", authMode: "headers",
    headers: [{ name: "X-API-Key", value: "key-123" }],
  };
  assert.deepEqual(parseBotMcpConnectionRequest(createHeaders), createHeaders);
  assert.equal(parseBotMcpConnectionRequest({ ...createHeaders, headers: [{ name: "Host", value: "evil" }] }), null);
  const serverId = `mcp_${"A".repeat(22)}`;
  const changeOperationId = `op_${"C".repeat(21)}A`;
  assert.deepEqual(
    parseBotRpcArgs("bot/mcp/connection", { action: "oauth_start", serverId, revision: 1, changeOperationId }),
    { action: "oauth_start", serverId, revision: 1, changeOperationId },
  );
  assert.equal(parseBotMcpConnectionRequest({ action: "oauth_start", serverId, revision: 1 }), null);
  assert.equal(parseBotMcpConnectionRequest({ action: "toggle", serverId, revision: 1, enabled: false }), null);
  assert.equal(parseBotMcpConnectionRequest({ action: "delete", serverId, revision: 1 }), null);
  const server = {
    serverId, name: "Notion", url: "https://mcp.notion.com/mcp", authMode: "oauth",
    revision: 1, state: "needs_auth", enabledForBot: true, toolCount: null,
  };
  assert.deepEqual(parseBotMcpConnectionResponse({ action: "create", server }), { action: "create", server });
  assert.equal(parseBotMcpConnectionResponse({ action: "create", server: { ...server, bearerToken: "leaked" } }), null);
  const list = toolNames => ({ action: "list", servers: [{ ...server, state: "ready", toolCount: 66, toolNames }] });
  const names = Array.from({ length: 66 }, (_, i) => `notion-tool-${i}`);
  assert.equal(parseBotMcpConnectionResponse(list(names)), null);
  assert.deepEqual(parseBotMcpConnectionResponse(list(names), true), list(names));
  assert.deepEqual(parseBotMcpConnectionResponse(list(names.slice(0, 64))), list(names.slice(0, 64)));
  for (const invalid of [["  "], ["a\nb"], Array(1025).fill("x")]) {
    assert.equal(parseBotMcpConnectionResponse(list(invalid), true), null);
  }
});

test("mail connector contracts validate QQ Mail connect with changeOperationId, view/test and reject legacy disconnect", () => {
  const changeOperationId = `op_${"D".repeat(21)}A`;
  const connect = { action: "connect", provider: "qq", email: "123456@qq.com", authCode: "abcd1234efgh5678", changeOperationId };
  assert.deepEqual(parseBotRpcArgs("bot/mail/connection", connect), connect);
  assert.equal(parseBotMailConnectionRequest({ action: "connect", provider: "qq", email: "123456@qq.com", authCode: "abcd1234efgh5678" }), null);
  assert.equal(parseBotMailConnectionRequest({ ...connect, email: "not-an-email" }), null);
  assert.equal(parseBotMailConnectionRequest({ ...connect, authCode: "bad code with spaces" }), null);
  assert.equal(parseBotMailConnectionRequest({ ...connect, provider: "other" }), null);
  assert.deepEqual(parseBotRpcArgs("bot/mail/connection", { action: "list" }), { action: "list" });
  assert.deepEqual(parseBotRpcArgs("bot/mail/connection", { action: "test", provider: "qq" }), { action: "test", provider: "qq" });
  assert.equal(parseBotMailConnectionRequest({ action: "disconnect", provider: "qq", revision: 2 }), null);
  const conn = { provider: "qq", email: "123456@qq.com", revision: 1, state: "connected" };
  assert.deepEqual(parseBotMailConnectionResponse({ action: "connect", connection: conn }), { action: "connect", connection: conn });
  assert.deepEqual(parseBotMailConnectionResponse({ action: "list", connections: [conn] }), { action: "list", connections: [conn] });
  assert.equal(parseBotMailConnectionResponse({ action: "connect", connection: { ...conn, authCode: "secret" } }), null);
  assert.equal(BOT_CAP_MAIL_CONNECTION, "bot/v1/mail-connection");
});
