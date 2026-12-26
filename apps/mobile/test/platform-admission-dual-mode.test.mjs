/**
 * M4 two-layer admission decoupling (Tailnet-free pure Bot mode + dual-mode upgrade)
 * and `PlatformAccountClient` Bot endpoints (`listBots`, `connectBot`, old-Gateway degradation).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createPublicKey, generateKeyPairSync, sign as nodeSign, verify as nodeVerify } from "node:crypto";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import {
  PLATFORM_APP_BOTS_PATH,
  PLATFORM_BOT_CONNECT_PATH,
  BOT_TAILNET_HEADER,
  BOT_TAILNET_VERSION,
  PLATFORM_APP_BOT_GROUPS_PATH,
  PLATFORM_BOT_GROUP_CONNECT_PATH,
  BOT_SHARED_GROUP_ANCHOR,
  TRUST_DOMAIN_PURPOSES,
  trustSigningBytes,
  trustKeyWindows,
  b64urlDecode,
  b64urlEncode,
  botSigningBytes,
  computeBotBindingId,
  fromUtf8,
  parsePlatformChallenge,
  parsePlatformSigned,
  platformCanonicalJson,
  platformSigningBytes,
  randomBytes,
  utf8,
} from "@dsh-mobile/protocol";
import {
  canResumePlatformHome,
  platformStartupProgress,
  shouldActivateWorkbenchOverlay,
} from "../src/agent/platform-admission-policy.ts";
import { PlatformOverlay } from "../src/agent/platform-overlay.ts";
import { createPlatformAccountClient } from "../src/agent/platform-account.ts";
import { platformEd25519Verify, platformSha256 } from "../src/agent/platform-verify.ts";
import {
  PLATFORM_CHALLENGE_PATH,
  PLATFORM_LOGIN_PATH,
  PLATFORM_LOGOUT_PATH,
  PLATFORM_TRUST_KEYS_PATH,
  PLATFORM_TRUST_TIME_PATH,
} from "../src/contracts/platform-transport.ts";
import { createNodeDeviceCrypto } from "./support/node.ts";

const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function rawPublicKey(keyObject) {
  const der = keyObject.export({ type: "spki", format: "der" });
  return new Uint8Array(der.subarray(der.length - 32));
}

function sha256Hex(bytes) {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

function verifyEd25519(rawPub, message, signature) {
  const spki = Buffer.concat([SPKI_PREFIX, Buffer.from(rawPub)]);
  const key = createPublicKey({ key: spki, format: "der", type: "spki" });
  return nodeVerify(null, Buffer.from(message), key, Buffer.from(signature));
}

function createMemoryStore() {
  const map = new Map();
  return {
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async set(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

test("admission policy admits pure Bot users on Layer-1 approval without Tailscale", () => {
  assert.equal(
    shouldActivateWorkbenchOverlay({ authorizedHostCount: 0, cachedHostCount: 0, hasActiveScope: false }),
    false,
  );
  assert.equal(
    shouldActivateWorkbenchOverlay({ authorizedHostCount: 1, cachedHostCount: 0, hasActiveScope: false }),
    true,
  );
  assert.equal(
    shouldActivateWorkbenchOverlay({ authorizedHostCount: 0, cachedHostCount: 1, hasActiveScope: false }),
    true,
  );
  assert.equal(
    shouldActivateWorkbenchOverlay({ authorizedHostCount: 0, cachedHostCount: 0, hasActiveScope: true }),
    true,
  );

  // Layer 1 approved immediately admits home and dismisses BootSplash.
  assert.equal(canResumePlatformHome("approved", false, true), true);
  assert.equal(platformStartupProgress("approved", false, true), null);

  // Dual-mode background Tailscale startup NEVER kicks an approved user out of home or blocks BootSplash.
  assert.equal(canResumePlatformHome("enrolling", false, true), true);
  assert.equal(canResumePlatformHome("reporting", false, true), true);
  assert.equal(canResumePlatformHome("retrying", false, true), true);
  assert.equal(platformStartupProgress("enrolling", false, true), null);

  // Pending / unregistered / blocked remain gated even if previously cached.
  assert.equal(canResumePlatformHome("pending", true, false), false);
  assert.equal(canResumePlatformHome("unregistered", true, false), false);
  assert.equal(canResumePlatformHome("blocked", true, false), false);
});

test("pure Bot PlatformOverlay never calls enrollOverlay or Tailscale methods", async t => {
  const session = { accountId: "acc_pure_bot", deviceId: "dev_pure", deviceKeyFingerprint: "fp_pure", loginSessionId: "login_pure" };
  const phone = {
    ...session,
    registrationId: "reg_pure",
    registrationEpoch: 3,
    status: "enabled",
    approval: "approved",
  };
  const calls = [];
  const checked = [];
  const account = {
    getSession: () => session,
    listRegistrations: async () => { calls.push("list"); return { ok: true, value: [phone] }; },
    enrollOverlay: async () => { calls.push("enroll"); throw new Error("must not enroll"); },
    reportOverlay: async () => { calls.push("report"); throw new Error("must not report"); },
  };
  const tailnet = {
    status: async () => { calls.push("tailnet.status"); throw new Error("must not touch tailnet"); },
    startWithAuthKey: async () => { calls.push("tailnet.startWithAuthKey"); throw new Error("must not start tailnet"); },
    start: async () => { calls.push("tailnet.start"); throw new Error("must not start tailnet"); },
    stop: async () => { calls.push("tailnet.stop"); return { state: "stopped", online: false, generation: 1 }; },
  };
  const overlay = new PlatformOverlay(account, tailnet, {
    overlayRequired: false,
    onRegistrationChecked: reg => checked.push(reg),
  });
  t.after(() => overlay.setForeground(false));

  overlay.setForeground(true);
  await yieldImmediate();
  await yieldImmediate();

  assert.equal(overlay.getSnapshot(), "approved");
  assert.deepEqual(overlay.getApprovedRegistration(), { registrationId: "reg_pure", epoch: 3 });
  assert.equal(overlay.getReadyRegistrationId(), null);
  assert.deepEqual(checked, [{ registrationId: "reg_pure", epoch: 3 }]);
  assert.deepEqual(calls, ["list"]);
});

test("dual-mode PlatformOverlay upgrades seamlessly from Layer-1 approved to Layer-2 ready", async t => {
  const session = { accountId: "acc_dual", deviceId: "dev_dual", deviceKeyFingerprint: "fp_dual", loginSessionId: "login_dual" };
  const hostname = "cetus-phone-dual1234";
  const phone = {
    ...session,
    registrationId: "reg_dual",
    registrationEpoch: 2,
    status: "enabled",
    approval: "approved",
  };
  const stopped = { state: "stopped", online: false, generation: 1 };
  const running = { state: "running", online: true, hostname, tailscaleDeviceId: "ts_dual", generation: 1 };
  let node = stopped;
  const calls = [];
  const account = {
    getSession: () => session,
    listRegistrations: async () => { calls.push("list"); return { ok: true, value: [phone] }; },
    enrollOverlay: async () => { calls.push("enroll"); return { ok: true, value: { authKey: "tskey-auth-1", hostname, expiresAt: Date.now() + 60_000 } }; },
    reportOverlay: async () => {
      calls.push("report");
      Object.assign(phone, { overlayStatus: "enrolled", overlayHostname: hostname });
      return { ok: true, value: { status: "enrolled" } };
    },
  };
  const tailnet = {
    status: async () => { calls.push("status"); return node; },
    startWithAuthKey: async () => { calls.push("startWithAuthKey"); return (node = running); },
    start: async () => { calls.push("start"); return (node = running); },
    stop: async () => { calls.push("stop"); return (node = stopped); },
  };
  const overlay = new PlatformOverlay(account, tailnet, { overlayRequired: false });
  t.after(() => overlay.setForeground(false));

  overlay.setForeground(true);
  await yieldImmediate();
  await yieldImmediate();
  assert.equal(overlay.getSnapshot(), "approved");
  assert.deepEqual(calls, ["list"]);

  overlay.setOverlayRequired(true);
  await yieldImmediate();
  await yieldImmediate();
  await yieldImmediate();

  assert.equal(overlay.getSnapshot(), "ready");
  assert.equal(overlay.getReadyRegistrationId(), "reg_dual");
  assert.deepEqual(overlay.getApprovedRegistration(), { registrationId: "reg_dual", epoch: 2 });
  assert.ok(calls.includes("enroll"));
  assert.ok(calls.includes("startWithAuthKey"));
  assert.ok(calls.includes("report"));
});

// -------------------------------------------------------------------------------------------------
// In-memory public-origin (`https://platform.example.com`) Gateway fixture for `PlatformAccountClient`
// -------------------------------------------------------------------------------------------------

function createInMemoryGateway() {
  const origin = "https://platform.example.com";
  const platformId = "plat_test_m4";
  const issuer = generateKeyPairSync("ed25519");
  const issuerPub = rawPublicKey(issuer.publicKey);
  const issuerKid = sha256Hex(issuerPub);
  const root = generateKeyPairSync("ed25519");
  const rootPub = rawPublicKey(root.publicKey);
  const trustRoot = { kid: sha256Hex(rootPub), publicKey: b64urlEncode(rootPub) };
  const botLeaf = generateKeyPairSync("ed25519");
  const botPub = rawPublicKey(botLeaf.publicKey);
  const botKid = sha256Hex(botPub);
  const issuedAt = Date.now() - 1_000;
  const sharedScope = { groupId: "grp_test", groupEpoch: 4, memberEpoch: 7 };
  const nodeKey = generateKeyPairSync("ed25519");
  const nodePub = rawPublicKey(nodeKey.publicKey);
  const nodeKeyFp = sha256Hex(nodePub);
  const nodeId = "bn_" + "a".repeat(32);

  let botsBehavior = "ok";
  let connectBehavior = "ok";
  let groupsBehavior = "ok";
  let session = null;
  let gen = { bootId: "boot_m4", connectionGeneration: 1, taskGeneration: 1 };
  const challenges = new Map();
  const requests = [];

  const routeMap = new Map([
    [PLATFORM_LOGIN_PATH, ["app-login", "POST"]],
    [PLATFORM_LOGOUT_PATH, ["app-logout", "POST"]],
    [PLATFORM_APP_BOTS_PATH, ["app-register", "GET"]],
    [PLATFORM_BOT_CONNECT_PATH, ["lease-request", "POST"]],
    [PLATFORM_BOT_GROUP_CONNECT_PATH, ["lease-request", "POST"]],
    [PLATFORM_APP_BOT_GROUPS_PATH, ["app-register", "GET"]],
    [`${PLATFORM_APP_BOT_GROUPS_PATH}/invites`, ["app-register", "POST"]],
  ]);

  function signPlatform(unsigned, key = issuer.privateKey) {
    const bytes = platformSigningBytes(unsigned);
    const sig = nodeSign(null, Buffer.from(bytes), key);
    return { ...unsigned, signature: b64urlEncode(new Uint8Array(sig)) };
  }

  function signBot(unsigned, key = issuer.privateKey) {
    const bytes = botSigningBytes(unsigned);
    const sig = nodeSign(null, Buffer.from(bytes), key);
    return { ...unsigned, signature: b64urlEncode(new Uint8Array(sig)) };
  }

  function jsonResp(status, data, generation = gen) {
    const body = JSON.stringify(data);
    return {
      status,
      origin,
      headers: { "content-type": "application/json" },
      body,
      generation: { ...generation },
    };
  }

  function verifyAppProof(headers, path, bodyText) {
    const idB64 = headers["x-platform-identity"];
    const proofB64 = headers["x-platform-proof"];
    assert.equal(typeof idB64, "string");
    assert.equal(typeof proofB64, "string");
    const proof = parsePlatformSigned(JSON.parse(fromUtf8(b64urlDecode(proofB64))));
    assert.ok(proof && proof.purpose === "app-proof");
    const ch = proof.payload.challenge;
    const stored = challenges.get(ch.challengeId);
    assert.ok(stored, "challenge must exist");
    assert.equal(platformCanonicalJson(stored.challenge), platformCanonicalJson(ch));
    const identity = JSON.parse(fromUtf8(b64urlDecode(idB64)));
    assert.equal(platformCanonicalJson(identity), platformCanonicalJson(stored.identity));
    assert.equal(stored.path, path);
    const pubB64 = stored.purpose === "app-login" ? identity.publicKey : session.publicKey;
    const rawPub = b64urlDecode(pubB64);
    assert.equal(verifyEd25519(rawPub, platformSigningBytes(proof), b64urlDecode(proof.signature)), true);
    const bodyDigest = sha256Hex(Buffer.from(bodyText ?? "", "utf8"));
    assert.equal(ch.bodyDigest, bodyDigest);
    challenges.delete(ch.challengeId);
    return { stored, identity };
  }

  const transport = {
    kind: "node",
    origin,
    currentGeneration: () => ({ ...gen }),
    setGeneration: next => { gen = { ...next }; },
    bumpConnection: () => { gen = { ...gen, connectionGeneration: gen.connectionGeneration + 1 }; return { ...gen }; },
    bumpTask: () => { gen = { ...gen, taskGeneration: gen.taskGeneration + 1 }; return { ...gen }; },
    bumpAll: () => { gen = { ...gen, connectionGeneration: gen.connectionGeneration + 1, taskGeneration: gen.taskGeneration + 1 }; return { ...gen }; },
    cancelAll: () => {},
    async request(req) {
      const headers = {};
      for (const [k, v] of Object.entries(req.headers ?? {})) headers[k.toLowerCase()] = v;
      const bodyText = req.body ?? "";
      requests.push({ method: req.method, path: req.path, headers, body: bodyText });
      const now = Date.now();

      if (req.method === "GET" && req.path === PLATFORM_TRUST_KEYS_PATH) {
        const payload = { schemaVersion: 2, issuer: platformId, version: 1, issuedAt, expiresAt: issuedAt + 86_400_000,
          root: trustRoot, revokedKeys: [], keys: [
            { kid: issuerKid, algorithm: "Ed25519", publicKey: b64urlEncode(issuerPub), domain: "dsh",
              purposes: TRUST_DOMAIN_PURPOSES.dsh, ...trustKeyWindows(issuedAt) },
            { kid: botKid, algorithm: "Ed25519", publicKey: b64urlEncode(botPub), domain: "bot",
              purposes: TRUST_DOMAIN_PURPOSES.bot, ...trustKeyWindows(issuedAt) },
          ] };
        const unsigned = { schemaVersion: 1, purpose: "trust-keyset", issuer: platformId, kid: trustRoot.kid, payload };
        const signature = nodeSign(null, Buffer.from(trustSigningBytes(unsigned)), root.privateKey);
        return jsonResp(200, { keyset: { ...unsigned, signature: b64urlEncode(signature) }, rootChain: [] });
      }

      if (req.method === "POST" && req.path === PLATFORM_TRUST_TIME_PATH) {
        const request = JSON.parse(bodyText);
        return jsonResp(200, signPlatform({
          schemaVersion: 1,
          purpose: "platform-time",
          issuer: platformId,
          audience: { kind: "platform", platformId },
          kid: issuerKid,
          payload: { schemaVersion: 1, request, serverTime: now, issuedAt: now, expiresAt: now + 60_000 },
        }));
      }

      if (req.method === "POST" && req.path === PLATFORM_CHALLENGE_PATH) {
        const body = JSON.parse(bodyText);
        if (body.path === PLATFORM_APP_BOTS_PATH && botsBehavior === "challenge-invalid") {
          return jsonResp(400, { code: "request/invalid", message: "Unsupported path" });
        }
        const route = routeMap.get(body.path);
        if (!route) return jsonResp(400, { code: "request/invalid", message: "Unknown route" });
        const [purpose, defaultMethod] = route;
        const method = body.path === PLATFORM_APP_BOT_GROUPS_PATH && body.bodyDigest !== sha256Hex(utf8("")) ? "POST" : defaultMethod;
        const challenge = {
          schemaVersion: 1,
          challengeId: "ch_" + b64urlEncode(randomBytes(16)),
          nonce: b64urlEncode(randomBytes(32)),
          purpose,
          issuer: body.deviceId,
          audience: { kind: "platform", platformId },
          subject: null,
          origin,
          method,
          path: body.path,
          bodyDigest: body.bodyDigest,
          connectionNonce: null,
          loginSessionId: purpose === "app-login" ? null : session?.loginSessionId ?? null,
          leaseId: null,
          bindingId: null,
          issuedAt: now,
          expiresAt: now + 60_000,
        };
        assert.ok(parsePlatformChallenge(challenge));
        challenges.set(challenge.challengeId, {
          challenge,
          identity: { deviceId: body.deviceId, publicKey: body.publicKey, hostId: body.hostId, registrationId: body.registrationId },
          purpose,
          path: body.path,
        });
        return jsonResp(200, challenge);
      }

      if (req.method === "POST" && req.path === PLATFORM_LOGIN_PATH) {
        const { identity } = verifyAppProof(headers, req.path, bodyText);
        const rawPub = b64urlDecode(identity.publicKey);
        const fp = sha256Hex(rawPub);
        session = {
          accountId: "acc_" + b64urlEncode(randomBytes(16)),
          loginSessionId: "ls_" + b64urlEncode(randomBytes(16)),
          deviceId: identity.deviceId,
          publicKey: identity.publicKey,
          fingerprint: fp,
          accessToken: b64urlEncode(randomBytes(32)),
          refreshToken: b64urlEncode(randomBytes(32)),
          rotation: 1,
          accessExpiresAt: now + 900_000,
          absoluteExpiresAt: now + 86_400_000,
        };
        return jsonResp(200, {
          principal: {
            account: {
              schemaVersion: 1,
              accountId: session.accountId,
              username: "m4user",
              displayName: "M4 User",
              role: "user",
              status: "active",
              accountEpoch: 1,
              accountRevision: 1,
              createdAt: now - 1000,
              updatedAt: now,
            },
            loginSessionId: session.loginSessionId,
            clientType: "app",
            deviceKeyFingerprint: fp,
            accessExpiresAt: session.accessExpiresAt,
            absoluteExpiresAt: session.absoluteExpiresAt,
            rotation: 1,
          },
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
          rotation: 1,
        });
      }

      if (req.method === "POST" && req.path === PLATFORM_LOGOUT_PATH) {
        verifyAppProof(headers, req.path, bodyText);
        session = null;
        return jsonResp(200, { ok: true });
      }

      if (req.method === "GET" && req.path === PLATFORM_APP_BOTS_PATH) {
        verifyAppProof(headers, req.path, bodyText);
        if (botsBehavior === "404") return jsonResp(404, { code: "not/found", message: "Not found" });
        if (botsBehavior === "503") return jsonResp(503, { code: "authority/unavailable", message: "Unavailable" });
        return jsonResp(200, {
          schemaVersion: 1,
          bots: [
            {
              nodeId,
              nodeDisplayName: "Alpha Bot Node",
              bot: {
                botId: "research",
                displayName: "Research Bot",
                description: "Web research & notes",
                avatar: null,
                status: "enabled",
                definitionRevision: 1,
                capabilityPacks: ["core", "search"],
                allowedModels: ["deepseek-chat", "deepseek-reasoner"],
              },
              role: "user",
              grantEpoch: 5,
              presence: "online",
              presenceValidForMs: 30_000,
            },
          ],
        });
      }

      if (req.path === PLATFORM_APP_BOT_GROUPS_PATH || req.path === `${PLATFORM_APP_BOT_GROUPS_PATH}/invites`) {
        const { identity, stored } = verifyAppProof(headers, req.path, bodyText);
        assert.equal(stored.purpose, "app-register");
        assert.equal(identity.hostId, null);
        assert.ok(identity.registrationId);
        if (req.method === "GET") {
          if (groupsBehavior === "404") return jsonResp(404, { code: "request/not-found" });
          if (groupsBehavior === "403") return jsonResp(403, { code: "permission/denied" });
          return jsonResp(200, { schemaVersion: 1, canCreate: true, canJoin: true, groups: [] });
        }
        const body = JSON.parse(bodyText);
        assert.equal(identity.registrationId, body.registrationId);
        if (req.path.endsWith("/invites")) {
          assert.deepEqual(body, { action: "list", groupId: sharedScope.groupId, registrationId: identity.registrationId });
          return jsonResp(200, { revision: 1, invites: [] });
        }
        assert.deepEqual(body, { nodeId, botIds: ["research"], registrationId: identity.registrationId, title: "小组" });
        return jsonResp(200, { group: { groupId: sharedScope.groupId, groupEpoch: sharedScope.groupEpoch, nodeId, ownerAccountId: session.accountId, title: body.title,
          revision: 1, membershipRevision: sharedScope.memberEpoch, botIds: body.botIds,
          members: [{ accountId: session.accountId, role: "owner", displayName: "小组成员", accountEpoch: 1, memberEpoch: sharedScope.memberEpoch }],
          bots: [{ botId: "research", displayName: "Research Bot", avatar: "whale:blue", status: "active", ready: true }],
          } });
      }

      if (req.method === "POST" && (req.path === PLATFORM_BOT_CONNECT_PATH || req.path === PLATFORM_BOT_GROUP_CONNECT_PATH)) {
        const { identity, stored } = verifyAppProof(headers, req.path, bodyText);
        const body = JSON.parse(bodyText);
        assert.equal(stored.purpose, "lease-request");
        assert.equal(identity.hostId, null, "bot-connect PoP must keep hostId null");
        assert.equal(identity.registrationId, body.registrationId, "bot-connect PoP must bind registrationId");
        const shared = req.path === PLATFORM_BOT_GROUP_CONNECT_PATH;
        if (shared) assert.deepEqual(body, { groupId: sharedScope.groupId, registrationId: identity.registrationId });
        const botId = shared ? BOT_SHARED_GROUP_ANCHOR : body.botId;
        const targetNodeId = connectBehavior === "mismatch-node" ? "bn_" + "b".repeat(32) : shared ? nodeId : body.nodeId;
        const leaseId = "lease_" + b64urlEncode(randomBytes(16));
        const bindingId = computeBotBindingId(
          {
            platformId,
            platformOrigin: origin,
            accountId: session.accountId,
            registrationId: body.registrationId,
            deviceId: session.deviceId,
            deviceKeyFingerprint: session.fingerprint,
            nodeId: targetNodeId,
            nodeKeyFingerprint: nodeKeyFp,
            botId,
            ...(shared ? { groupScope: sharedScope } : {}),
          },
          sha256Hex,
        );
        const binding = {
          schemaVersion: 1,
          nodeId: targetNodeId,
          botId,
          ...(shared ? { groupScope: sharedScope } : {}),
          accountId: session.accountId,
          registrationId: body.registrationId,
          deviceId: session.deviceId,
          platformId,
          platformOrigin: origin,
          deviceKeyFingerprint: session.fingerprint,
          bindingId,
          transport: "public-wss",
          socketUrl: "wss://bot.example.com/bot/v1",
          tlsSpkiSha256B64: null,
          nodePublicKey: b64urlEncode(nodePub),
          nodeKeyFingerprint: nodeKeyFp,
          definitionRevision: 1,
          grantEpoch: 5,
          leaseId,
          expiresAt: now + 300_000,
        };
        const leasePayload = {
          schemaVersion: 1,
          nodeId: targetNodeId,
          botId,
          ...(shared ? { groupScope: connectBehavior === "mismatch-scope" ? { ...sharedScope, memberEpoch: sharedScope.memberEpoch + 1 } : sharedScope } : {}),
          accountId: session.accountId,
          registrationId: body.registrationId,
          deviceId: session.deviceId,
          leaseId,
          loginSessionId: session.loginSessionId,
          deviceKeyFingerprint: session.fingerprint,
          authEpoch: { account: 1, node: 1, registration: 2, botGrant: 5 },
          policyRevision: 1,
          issuedAt: now,
          expiresAt: now + 300_000,
          loginAbsoluteExpiresAt: session.absoluteExpiresAt,
        };
        const routed = connectBehavior.startsWith("tailnet");
        const leaseKey = connectBehavior.endsWith("bad-sig") ? generateKeyPairSync("ed25519").privateKey : shared || routed ? botLeaf.privateKey : issuer.privateKey;
        const lease = signBot(
          {
            schemaVersion: 1,
            purpose: "bot-lease",
            issuer: platformId,
            audience: { kind: "bot-node", nodeId: targetNodeId },
            kid: shared || routed ? botKid : issuerKid,
            payload: leasePayload,
          },
          leaseKey,
        );
        return jsonResp(200, {
          schemaVersion: 1,
          binding,
          lease,
          presence: { nodeId: targetNodeId, state: "online", validForMs: 30_000 },
          ...(routed ? { tailnetRoute: { nodeId, nodeKeyFingerprint: nodeKeyFp, socketUrl: "wss://100.64.0.12/bot/v1",
            tlsSpkiSha256B64: "A".repeat(43) + "=" } } : {}),
        });
      }

      return jsonResp(404, { code: "not/found", message: req.path });
    },
  };

  return {
    origin,
    platformId,
    nodeId,
    sharedScope,
    transport,
    requests,
    setGroupsBehavior(next) { groupsBehavior = next; },
    setBotsBehavior(next) { botsBehavior = next; },
    setConnectBehavior(next) { connectBehavior = next; },
  };
}

test("PlatformAccountClient.listBots handles success, 404 login-scoped cache, challenge-400, and 503 keyset upgrade", async () => {
  const gw = createInMemoryGateway();
  const crypto = createNodeDeviceCrypto();
  await crypto.ensureIdentity();
  const store = createMemoryStore();
  const client = createPlatformAccountClient({
    transport: gw.transport,
    crypto,
    store,
    origin: gw.origin,
    platformId: gw.platformId,
    bootId: "boot_m4",
    verify: platformEd25519Verify,
    sha256: platformSha256,
  });
  assert.equal((await client.init()).ok, true);
  const loginRes = await client.login({ username: "m4user", password: "secret" });
  assert.equal(loginRes.ok, true, `login failed: ${JSON.stringify(loginRes)}`);

  // 1) Normal directory load
  const listed = await client.listBots();
  assert.equal(listed.ok, true, `listBots failed: ${JSON.stringify(listed)}`);
  assert.equal(listed.value.supported, true);
  assert.equal(listed.value.bots.length, 1);
  assert.equal(listed.value.bots[0].bot.botId, "research");
  assert.equal(client.isBotsUnsupported(), false);

  // 2) A transient 503 is a retryable failure, not a "Gateway has no Bots" result
  gw.setBotsBehavior("503");
  const unavailable = await client.listBots();
  assert.equal(unavailable.ok, false);
  assert.equal(client.isBotsUnsupported(), false);

  // 3) 404 caches botsUnsupported for current login session (second call makes 0 network requests)
  gw.setBotsBehavior("404");
  const beforeCount = gw.requests.length;
  const unsupported1 = await client.listBots();
  assert.equal(unsupported1.ok, true);
  assert.equal(unsupported1.value.supported, false);
  assert.equal(unsupported1.value.reason, "gateway-unsupported");
  assert.equal(client.isBotsUnsupported(), true);
  const afterFirstCount = gw.requests.length;
  assert.ok(afterFirstCount > beforeCount);
  const unsupported2 = await client.listBots();
  assert.equal(unsupported2.ok, true);
  assert.equal(unsupported2.value.supported, false);
  assert.equal(unsupported2.value.reason, "gateway-unsupported");
  assert.equal(gw.requests.length, afterFirstCount, "cached unsupported flag must suppress repeat requests");

  // 4) Logout + re-login resets cached botsUnsupported; challenge 400 request/invalid also sets it
  await client.logout();
  assert.equal(client.isBotsUnsupported(), false);
  assert.equal((await client.login({ username: "m4user", password: "secret" })).ok, true);
  gw.setBotsBehavior("challenge-invalid");
  const challengeUnsupported = await client.listBots();
  assert.equal(challengeUnsupported.ok, true);
  assert.equal(challengeUnsupported.value.supported, false);
  assert.equal(challengeUnsupported.value.reason, "gateway-unsupported");
  assert.equal(client.isBotsUnsupported(), true);
});

test("PlatformAccountClient.connectBot sends registration-bound lease-request PoP and verifies binding/lease", async () => {
  const gw = createInMemoryGateway();
  const crypto = createNodeDeviceCrypto();
  await crypto.ensureIdentity();
  const store = createMemoryStore();
  const client = createPlatformAccountClient({
    transport: gw.transport,
    crypto,
    store,
    origin: gw.origin,
    platformId: gw.platformId,
    bootId: "boot_m4",
    verify: platformEd25519Verify,
    sha256: platformSha256,
  });
  assert.equal((await client.init()).ok, true);
  const loginRes = await client.login({ username: "m4user", password: "secret" });
  assert.equal(loginRes.ok, true, `login failed: ${JSON.stringify(loginRes)}`);

  const registrationId = "reg_" + b64urlEncode(randomBytes(16));
  const okConnect = await client.connectBot({ nodeId: gw.nodeId, botId: "research", registrationId });
  assert.equal(okConnect.ok, true, `connectBot failed: ${JSON.stringify(okConnect)}`);
  assert.equal(okConnect.value.binding.nodeId, gw.nodeId);
  assert.equal(okConnect.value.binding.botId, "research");
  assert.equal(okConnect.value.binding.transport, "public-wss");

  // Mismatched nodeId in binding must be rejected locally.
  gw.setConnectBehavior("mismatch-node");
  const badNode = await client.connectBot({ nodeId: gw.nodeId, botId: "research", registrationId });
  assert.equal(badNode.ok, false);
  assert.equal(badNode.error, "invalid-response");

  // Tampered lease signature is passed through to node / verified if parse fails or bad structure —
  // check our client validates lease structure & subject/binding consistency!
  gw.setConnectBehavior("ok");
  const okAgain = await client.connectBot({ nodeId: gw.nodeId, botId: "research", registrationId });
  assert.equal(okAgain.ok, true);
});


test("Tailnet negotiation requires a ready registration, the configured origin and a verified Bot lease", async () => {
  const gw = createInMemoryGateway();
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const input = { nodeId: gw.nodeId, botId: "research", registrationId };
  let ready = null;
  let drop = false;
  const client = createPlatformAccountClient({ transport: gw.transport, crypto: createNodeDeviceCrypto(), store: createMemoryStore(),
    origin: gw.origin, platformId: gw.platformId, sha256: platformSha256,
    isBotTailnetReady: id => { const active = id === ready; if (drop) ready = null; return active; } });
  assert.equal((await client.init()).ok, true);
  assert.equal((await client.login({ username: "m4user", password: "secret" })).ok, true);
  assert.equal((await client.ensureBusinessTime()).ok, true);
  const header = () => gw.requests.findLast(r => r.path === PLATFORM_BOT_CONNECT_PATH).headers[BOT_TAILNET_HEADER];
  assert.equal((await client.connectBot(input)).ok, true);
  assert.equal(header(), undefined);
  ready = `reg_${b64urlEncode(randomBytes(16))}`;
  gw.setConnectBehavior("tailnet");
  assert.equal((await client.connectBot(input)).error, "invalid-response", "reject an unsolicited route");
  assert.equal(header(), undefined);
  ready = registrationId;
  gw.setConnectBehavior("ok");
  assert.equal((await client.connectBot(input)).ok, true, "legacy Gateway still works");
  assert.equal(header(), BOT_TAILNET_VERSION);
  gw.setConnectBehavior("tailnet");
  const result = await client.connectBot(input);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.value.tailnetRoute.nodeId, gw.nodeId);
  assert.equal((await client.connectSharedBotGroup({ nodeId: gw.nodeId, registrationId, groupScope: gw.sharedScope })).value.tailnetRoute.nodeId, gw.nodeId);
  gw.setConnectBehavior("tailnet-bad-sig");
  assert.equal((await client.connectBot(input)).error, "lease-invalid");
  gw.setConnectBehavior("tailnet");
  drop = true;
  const retired = await client.connectBot(input);
  assert.equal(retired.value.binding.transport, "public-wss");
  assert.equal(retired.value.tailnetRoute, undefined);
});

test("collaboration uses registration-bound app proof and verifies the exact group lease signature", async () => {
  const gw = createInMemoryGateway();
  const client = createPlatformAccountClient({ transport: gw.transport, crypto: createNodeDeviceCrypto(), store: createMemoryStore(),
    origin: gw.origin, platformId: gw.platformId, bootId: "boot_m4", verify: platformEd25519Verify, sha256: platformSha256 });
  assert.equal((await client.init()).ok, true);
  assert.equal((await client.login({ username: "m4user", password: "secret" })).ok, true);
  const time = await client.ensureBusinessTime();
  assert.equal(time.ok, true, JSON.stringify(time));
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const input = { nodeId: gw.nodeId, registrationId, groupScope: gw.sharedScope };
  assert.deepEqual(await client.listSharedBotGroups(registrationId), { ok: true, value: { schemaVersion: 1, canCreate: true, canJoin: true, groups: [] } });
  for (const status of ["403", "404"]) {
    gw.setGroupsBehavior(status);
    assert.deepEqual(await client.listSharedBotGroups(registrationId), { ok: true, value: null });
  }
  const created = await client.saveSharedBotGroup(registrationId, { action: "create", nodeId: gw.nodeId, title: "小组", botIds: ["research"] });
  assert.equal(created.ok, true);
  assert.equal(created.value.groupId, gw.sharedScope.groupId);
  assert.deepEqual(await client.sharedBotGroupInvites(registrationId, { action: "list", groupId: gw.sharedScope.groupId }),
    { ok: true, value: { revision: 1, invites: [] } });
  const connected = await client.connectSharedBotGroup(input);
  assert.equal(connected.ok, true, JSON.stringify(connected));
  assert.equal(connected.value.binding.botId, BOT_SHARED_GROUP_ANCHOR);
  assert.deepEqual(connected.value.binding.groupScope, gw.sharedScope);
  assert.deepEqual(connected.value.lease.payload.groupScope, gw.sharedScope);
  for (const behavior of ["mismatch-scope", "bad-sig"]) {
    gw.setConnectBehavior(behavior);
    const rejected = await client.connectSharedBotGroup(input);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.error, behavior === "mismatch-scope" ? "invalid-response" : "lease-invalid");
  }
});
