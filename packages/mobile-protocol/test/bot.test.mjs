import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  BOT_CAP_CORE,
  BOT_DEFAULT_LIMITS,
  BOT_PROTOCOL_PATH,
  BOT_PROTOCOL_VERSION,
  BotError,
  b64urlEncode,
  base64Encode,
  botAuthEpochsEqual,
  botBindingIdFromDigest,
  botBindingIdInput,
  botCanonicalJson,
  botMainThreadId,
  botResourceId,
  botSigningBytes,
  botValueCanonicalJson,
  computeBotBindingId,
  computeBotOfferDigest,
  encodeBotFrame,
  isBotPublicDnsHostname,
  isValidBotSocketUrl,
  parseBotBinding,
  parseBotClientFrame,
  parseBotHandshakeFrame,
  parseBotNodePolicySnapshot,
  parseBotRpcArgs,
  parseBotServerFrame,
  parseBotSocketUrl,
  verifyBotAppProof,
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

  const keyset = {
    schemaVersion: 1,
    issuer: platformId,
    version: 3,
    issuedAt: now - 60_000,
    expiresAt: now + 6 * 86_400_000,
    keys: [
      {
        kid: "gw_k1",
        algorithm: "Ed25519",
        publicKey: gw.publicKey,
        purposes: ["bot-lease", "bot-policy", "bot-login-revocation"],
        notBefore: now - 60_000,
        expiresAt: now + 6 * 86_400_000,
      },
    ],
  };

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
      kid: "gw_k1",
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
      kid: "gw_k1",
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
  test("bot.ts has zero node:* imports (React Native / Hermes safe)", () => {
    const source = readFileSync(new URL("../src/bot.ts", import.meta.url), "utf8");
    assert.equal(/\bfrom\s+["']node:/.test(source), false, "bot.ts must never import node:*");
    assert.equal(/\bBuffer\b/.test(source), false, "bot.ts must never reference Node Buffer");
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
      { t: "req", id: "r6", method: "bot/model/set", args: { model: "ollama/qwen3:8b" } },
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
});
