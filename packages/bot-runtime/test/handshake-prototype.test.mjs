import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";
import { b64urlEncode } from "@dsh-mobile/protocol";
import {
  BotAppHandshakeClient,
  BotNodeHandshakeSession,
  deriveBotBindingId,
  generateEd25519KeyPair,
  isValidBotSocketUrl,
  signEnvelope,
} from "../lib/index.js";

function createTestFixture(overrides = {}) {
  const baseNow = overrides.baseNow ?? 1_780_000_000_000;
  let currentNow = baseNow;
  let trustedTime = true;

  const gatewayKey = generateEd25519KeyPair();
  const nodeKey = generateEd25519KeyPair();
  const deviceKey = generateEd25519KeyPair();

  const platformId = "plat_cetus_test";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_research";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;

  const keyset = {
    schemaVersion: 1,
    issuer: platformId,
    version: 2,
    issuedAt: baseNow - 60_000,
    expiresAt: baseNow + 6 * 86_400_000,
    keys: [
      {
        kid: "gw_bot_k1",
        algorithm: "Ed25519",
        publicKey: gatewayKey.publicKeyB64Url,
        purposes: ["bot-lease", "bot-policy"],
        notBefore: baseNow - 60_000,
        expiresAt: baseNow + 6 * 86_400_000,
      },
    ],
  };

  const authEpoch = overrides.leaseEpoch ?? {
    account: 1,
    node: 1,
    registration: 1,
    botGrant: 1,
  };

  const policyEpoch = overrides.policyEpoch ?? { ...authEpoch };
  const leaseIssuedAt = baseNow - 1_000;
  const leaseExpiresAt = overrides.leaseExpiresAt ?? baseNow + 3_600_000;
  const policyIssuedAt = baseNow - 1_000;
  const policyExpiresAt = overrides.policyExpiresAt ?? baseNow + 3_600_000;

  const leasePayload = {
    schemaVersion: 1,
    leaseId,
    nodeId,
    botId,
    accountId,
    loginSessionId,
    registrationId,
    deviceId,
    deviceKeyFingerprint: deviceKey.fingerprint,
    authEpoch,
    policyRevision: 10,
    issuedAt: leaseIssuedAt,
    expiresAt: leaseExpiresAt,
    loginAbsoluteExpiresAt: baseNow + 7 * 86_400_000,
  };

  const signedLease = signEnvelope(
    {
      schemaVersion: 1,
      purpose: "bot-lease",
      issuer: platformId,
      audience: { kind: "bot-node", nodeId },
      kid: "gw_bot_k1",
      payload: leasePayload,
    },
    gatewayKey.privateKey,
  );

  const bindingId = deriveBotBindingId({
    platformId,
    platformOrigin,
    nodeId,
    botId,
    accountId,
    registrationId,
    deviceId,
    deviceKeyFingerprint: deviceKey.fingerprint,
  });

  const binding = {
    schemaVersion: 1,
    platformId,
    platformOrigin,
    nodeId,
    botId,
    accountId,
    registrationId,
    deviceId,
    deviceKeyFingerprint: deviceKey.fingerprint,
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
    ...(overrides.bindingPatch ?? {}),
  };

  const makeSignedPolicy = (patch = {}) => {
    const policyPayload = {
      schemaVersion: 1,
      nodeId,
      policyRevision: 10,
      nodeEpoch: policyEpoch.node,
      nodeStatus: "enabled",
      nodeApproval: "approved",
      issuedAt: policyIssuedAt,
      expiresAt: policyExpiresAt,
      bots: [
        {
          botId,
          status: "enabled",
          definitionRevision: 3,
          allowedModels: ["openai/gpt-4.1-mini", "ollama/qwen3:8b"],
        },
      ],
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
          registrationId,
          deviceId,
          devicePublicKey: deviceKey.publicKeyB64Url,
          deviceKeyFingerprint: deviceKey.fingerprint,
          authEpoch: policyEpoch,
          accountStatus: "active",
          registrationStatus: "enabled",
          registrationApproval: "approved",
        },
      ],
      revokedLoginSessions: [],
      ...patch,
    };

    return signEnvelope(
      {
        schemaVersion: 1,
        purpose: "bot-policy",
        issuer: platformId,
        audience: { kind: "bot-node", nodeId },
        kid: "gw_bot_k1",
        payload: policyPayload,
      },
      gatewayKey.privateKey,
    );
  };

  let currentSignedPolicy = makeSignedPolicy();
  const consumedChallengeIds = new Set();

  const time = () => ({
    now: currentNow,
    lastTrustedNow: baseNow,
    trusted: trustedTime,
  });

  const createNodeSession = (customNodeKey = nodeKey) =>
    new BotNodeHandshakeSession({
      nodeId,
      nodeKeyPair: customNodeKey,
      platformId,
      platformOrigin,
      keyset,
      getSignedPolicy: () => currentSignedPolicy,
      time,
      consumedChallengeIds,
    });

  const createAppClient = (customBinding = binding) =>
    new BotAppHandshakeClient({
      binding: customBinding,
      lease: signedLease,
      deviceKeyPair: deviceKey,
      time,
    });

  return {
    baseNow,
    setNow: next => {
      currentNow = next;
    },
    setTrustedTime: val => {
      trustedTime = val;
    },
    setSignedPolicy: next => {
      currentSignedPolicy = next;
    },
    makeSignedPolicy,
    gatewayKey,
    nodeKey,
    deviceKey,
    binding,
    signedLease,
    consumedChallengeIds,
    createNodeSession,
    createAppClient,
  };
}

describe("M0-5: /bot/v1 mutual Ed25519 handshake prototype", () => {
  test("completes full 4-step mutual Ed25519 handshake (Gateway BotLease -> offer -> node-proof -> app-proof -> accepted)", () => {
    const fx = createTestFixture();
    const app = fx.createAppClient();
    const node = fx.createNodeSession();

    const offer = app.createOffer(["bot/v1/core", "bot/v1/browser"]);
    const challengeStep = node.handleOffer(offer);
    assert.equal(challengeStep.ok, true);
    assert.equal(challengeStep.state, "awaiting-hello");
    assert.equal(challengeStep.frame.t, "bot/challenge");

    const appResp = app.respondToChallenge(challengeStep.frame);
    assert.equal(appResp.ok, true);
    assert.equal(appResp.hello.t, "bot/hello");

    const acceptStep = node.handleHello(appResp.hello);
    assert.equal(acceptStep.ok, true);
    assert.equal(acceptStep.state, "accepted");
    assert.equal(acceptStep.frame.t, "bot/accepted");
    assert.equal(acceptStep.context.threadId, "main:bot_research:" + fx.binding.accountId);
    assert.deepEqual(acceptStep.context.negotiatedCaps, ["bot/v1/core", "bot/v1/browser"]);
    assert.deepEqual(acceptStep.context.modelCatalog, ["openai/gpt-4.1-mini", "ollama/qwen3:8b"]);
  });

  test("rejects rogue node / MITM with mismatched or tampered nodePublicKey", () => {
    const fx = createTestFixture();
    const attackerNodeKey = generateEd25519KeyPair();

    // Case A: Rogue MITM node signs challenge with attacker key while App holds genuine Gateway binding.nodePublicKey
    const appA = fx.createAppClient();
    const rogueNode = fx.createNodeSession(attackerNodeKey);
    const offerA = appA.createOffer();
    const challengeA = rogueNode.handleOffer(offerA);
    assert.equal(challengeA.ok, true);

    const verifyA = appA.respondToChallenge(challengeA.frame);
    assert.equal(verifyA.ok, false);
    assert.equal(verifyA.code, "auth/node-key-mismatch");

    // Case B: Tampered nodePublicKey inside binding (mismatched against fingerprint / node signature)
    const tamperedBinding = {
      ...fx.binding,
      nodePublicKey: attackerNodeKey.publicKeyB64Url,
    };
    const appB = fx.createAppClient(tamperedBinding);
    const genuineNode = fx.createNodeSession();
    const offerB = appB.createOffer();
    const challengeB = genuineNode.handleOffer(offerB);
    assert.equal(challengeB.ok, true);

    const verifyB = appB.respondToChallenge(challengeB.frame);
    assert.equal(verifyB.ok, false);
    assert.equal(verifyB.code, "auth/node-key-mismatch");
  });

  test("rejects expired BotLease with auth/expired", () => {
    const fx = createTestFixture();
    fx.setNow(fx.baseNow + 3_600_000); // exact expiry boundary (zero grace)

    const app = fx.createAppClient();
    const node = fx.createNodeSession();
    const res = node.handleOffer(app.createOffer());
    assert.equal(res.ok, false);
    assert.equal(res.code, "auth/expired");
    assert.equal(res.frame.t, "bot/rejected");
  });

  test("rejects challenge replay on same session and across sessions with auth/replay", () => {
    const fx = createTestFixture();
    const app = fx.createAppClient();
    const node = fx.createNodeSession();

    const ch = node.handleOffer(app.createOffer());
    assert.equal(ch.ok, true);
    const appResp = app.respondToChallenge(ch.frame);
    assert.equal(appResp.ok, true);

    const firstAccept = node.handleHello(appResp.hello);
    assert.equal(firstAccept.ok, true);

    // Replay same bot/hello on the already-completed session
    const replaySameSession = node.handleHello(appResp.hello);
    assert.equal(replaySameSession.ok, false);
    assert.equal(replaySameSession.code, "auth/replay");

    // Replay the already-consumed challengeId on a fresh node session sharing consumedChallengeIds
    const node2 = fx.createNodeSession();
    const replayOtherSession = node2.handleHello(appResp.hello);
    assert.equal(replayOtherSession.ok, false);
    assert.equal(replayOtherSession.code, "auth/replay");
  });

  test("rejects authEpoch mismatch across all 4 dimensions (account, node, registration, botGrant)", () => {
    for (const dim of ["account", "node", "registration", "botGrant"]) {
      const fx = createTestFixture({
        policyEpoch: {
          account: 1,
          node: 1,
          registration: 1,
          botGrant: 1,
          [dim]: 2,
        },
      });
      const app = fx.createAppClient();
      const node = fx.createNodeSession();
      const res = node.handleOffer(app.createOffer());
      assert.equal(res.ok, false, `epoch mismatch on ${dim} must be rejected`);
      assert.equal(res.code, "permission/denied");
    }

    // Also verify revocation / epoch bump occurring MID-HANDSHAKE (between offer and hello)
    const fxMid = createTestFixture();
    const appMid = fxMid.createAppClient();
    const nodeMid = fxMid.createNodeSession();
    const chMid = nodeMid.handleOffer(appMid.createOffer());
    assert.equal(chMid.ok, true);
    const helloMid = appMid.respondToChallenge(chMid.frame);
    assert.equal(helloMid.ok, true);

    fxMid.setSignedPolicy(
      fxMid.makeSignedPolicy({
        grants: [
          {
            botId: fxMid.binding.botId,
            accountId: fxMid.binding.accountId,
            role: "user",
            status: "revoked",
            grantEpoch: 2,
          },
        ],
      }),
    );

    const resMid = nodeMid.handleHello(helloMid.hello);
    assert.equal(resMid.ok, false);
    assert.equal(resMid.code, "permission/denied");
  });

  test("fails closed with authority/unavailable when local policy snapshot is expired, missing, or time is untrusted", () => {
    // Case A: Policy snapshot expired while BotLease is still valid
    const fxExp = createTestFixture({
      policyExpiresAt: 1_780_000_000_000 + 60_000,
      leaseExpiresAt: 1_780_000_000_000 + 3_600_000,
    });
    fxExp.setNow(1_780_000_000_000 + 60_000); // policy expired, lease still has 59m left
    const resExp = fxExp.createNodeSession().handleOffer(fxExp.createAppClient().createOffer());
    assert.equal(resExp.ok, false);
    assert.equal(resExp.code, "authority/unavailable");

    // Case B: Policy expires between offer and hello -> fails closed at hello
    const fxExpMid = createTestFixture({
      policyExpiresAt: 1_780_000_000_000 + 30_000,
      leaseExpiresAt: 1_780_000_000_000 + 3_600_000,
    });
    const appExpMid = fxExpMid.createAppClient();
    const nodeExpMid = fxExpMid.createNodeSession();
    const ch = nodeExpMid.handleOffer(appExpMid.createOffer());
    assert.equal(ch.ok, true);
    const hello = appExpMid.respondToChallenge(ch.frame);
    assert.equal(hello.ok, true);
    fxExpMid.setNow(1_780_000_000_000 + 30_000);
    const resExpMid = nodeExpMid.handleHello(hello.hello);
    assert.equal(resExpMid.ok, false);
    assert.equal(resExpMid.code, "authority/unavailable");

    // Case C: Missing local policy snapshot -> fail-closed
    const fxMissing = createTestFixture();
    fxMissing.setSignedPolicy(null);
    const resMissing = fxMissing.createNodeSession().handleOffer(fxMissing.createAppClient().createOffer());
    assert.equal(resMissing.ok, false);
    assert.equal(resMissing.code, "authority/unavailable");

    // Case D: Untrusted node clock -> fail-closed
    const fxUntrusted = createTestFixture();
    fxUntrusted.setTrustedTime(false);
    const resUntrusted = fxUntrusted.createNodeSession().handleOffer(fxUntrusted.createAppClient().createOffer());
    assert.equal(resUntrusted.ok, false);
    assert.equal(resUntrusted.code, "authority/unavailable");
  });

  test("enforces public-wss vs tailnet-wss socketUrl rules per ADR-1", () => {
    assert.equal(isValidBotSocketUrl("wss://bots.example.com/bot/v1", "public-wss"), true);
    assert.equal(isValidBotSocketUrl("wss://127.0.0.1/bot/v1", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://my-node.tail123.ts.net/bot/v1", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://bots.example.com/bot/v1?x=1", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://bots.example.com/mobile/v3", "public-wss"), false);
    assert.equal(isValidBotSocketUrl("wss://my-node.tail123.ts.net/bot/v1", "tailnet-wss"), true);
  });
});
