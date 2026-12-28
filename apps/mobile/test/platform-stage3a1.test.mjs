import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import {
  CAP_WORKSPACE_GIT_DIFF,
  CAP_WORKSPACE_TREE,
  PLATFORM_BUSINESS_BINDINGS_PATH,
  PLATFORM_BUSINESS_CONNECT_PATH,
  platformBindingIdFromDigest,
  platformBindingIdInput,
  platformCanonicalJson,
  platformSigningBytes,
} from "@dsh-mobile/protocol";
import { PlatformAccountClient } from "../src/agent/platform-account.ts";
import { connectExclusive, fakeTransport, fixture, HISTORY, ok } from "./platform-business-harness.mjs";
import { trustBundleFor, trustLeaf } from "../../../packages/dsh-mobile-bridge/test/trust-fixture.mjs";

const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");

function makeKeypair() {
  const pair = generateKeyPairSync("ed25519");
  const raw = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  return { pair, raw, b64: raw.toString("base64url"), fp: sha256Hex(raw) };
}

function signEnv(unsigned, privateKey) {
  return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), privateKey).toString("base64url") };
}

async function createAccountFixture(t, { supportConnect = true, connectStatus = 400, connectError = "request/invalid", denyLease = false } = {}) {
  const origin = "https://gateway.example.com";
  const platformId = "plat_stage3a1";
  const now = 1_760_000_000_000;
  const day = 86_400_000;
  const platformKey = makeKeypair();
  const deviceKey = makeKeypair();
  const hostKey = makeKeypair();
  const accountId = `acc_${Buffer.alloc(16, 1).toString("base64url")}`;
  const registrationId = `reg_${Buffer.alloc(16, 2).toString("base64url")}`;
  const loginSessionId = `ls_${Buffer.alloc(16, 3).toString("base64url")}`;
  const deviceId = `d_${"2".repeat(32)}`;
  const hostId = `h_${"1".repeat(32)}`;
  const bindingId = platformBindingIdFromDigest(
    sha256Hex(
      platformBindingIdInput({
        platformId,
        platformOrigin: origin,
        accountId,
        hostId,
        registrationId,
        deviceId,
        deviceKeyFingerprint: deviceKey.fp,
      }),
    ),
  );
  const binding = {
    platformId,
    platformOrigin: origin,
    accountId,
    hostId,
    registrationId,
    deviceId,
    deviceKeyFingerprint: deviceKey.fp,
    bindingId,
    socketUrl: "wss://100.64.0.10:3780/mobile/v3",
    tlsSpkiSha256B64: Buffer.alloc(32, 9).toString("base64"),
    hostPublicKey: hostKey.b64,
    hostKeyFingerprint: hostKey.fp,
    expiresAt: now + day,
  };
  const trustBundle = trustBundleFor(platformId, trustLeaf(platformKey.b64, { notBefore: now - 1000 }), { now });
  let connectFault = null;
  const makeLease = () => {
    const leasePayload = {
      schemaVersion: 1,
      accountId,
      hostId,
      registrationId,
      deviceId,
      leaseId: `lease_${Buffer.alloc(16, 4).toString("base64url")}`,
      loginSessionId,
      deviceKeyFingerprint: deviceKey.fp,
      authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 },
      policyRevision: 1,
      issuedAt: now,
      expiresAt: now + day,
      loginAbsoluteExpiresAt: now + 30 * day,
    };
    if (connectFault === "expired") Object.assign(leasePayload, { issuedAt: now - 1000, expiresAt: now });
    const signed = signEnv(
      { schemaVersion: 1, purpose: "business-lease", issuer: platformId, audience: { kind: "host", hostId }, kid: platformKey.fp, payload: leasePayload },
      platformKey.pair.privateKey,
    );
    if (connectFault === "signature") signed.signature = Buffer.alloc(64).toString("base64url");
    return signed;
  };

  const requests = [];
  let gen = { bootId: "b1", connectionGeneration: 0, taskGeneration: 0 };
  const storeData = new Map();
  const storage = {
    get: async (k) => storeData.get(k) ?? null,
    set: async (k, v) => { storeData.set(k, v); },
    delete: async (k) => { storeData.delete(k); },
  };
  const transport = {
    kind: "node",
    origin,
    authenticatedHttps: true,
    setGeneration: (g) => { gen = g; },
    currentGeneration: () => gen,
    request: async (req) => {
      requests.push({ path: req.path, body: req.body ? JSON.parse(req.body) : null });
      const respond = (status, payload) => ({
        origin,
        status,
        body: platformCanonicalJson(payload),
        generation: req.generation,
      });
      if (req.path === "/api/v1/trust/keys") return respond(200, trustBundle);
      if (req.path === "/api/v1/trust/time") {
        const body = JSON.parse(req.body);
        return respond(
          200,
          signEnv(
            {
              schemaVersion: 1,
              purpose: "platform-time",
              issuer: platformId,
              audience: body.audience,
              kid: platformKey.fp,
              payload: { schemaVersion: 1, request: body, serverTime: now, issuedAt: now, expiresAt: now + 60_000 },
            },
            platformKey.pair.privateKey,
          ),
        );
      }
      if (req.path === "/api/v1/auth/challenges") {
        const target = JSON.parse(req.body);
        if (target.path === PLATFORM_BUSINESS_CONNECT_PATH && !supportConnect) {
          return respond(connectStatus, { error: connectError });
        }
        return respond(201, {
          schemaVersion: 1,
          challengeId: `ch_${Buffer.alloc(16, 5).toString("base64url")}`,
          nonce: Buffer.alloc(32, 3).toString("base64url"),
          purpose: target.path === "/api/v1/auth/login" ? "app-login" : "lease-request",
          issuer: deviceId,
          audience: { kind: "platform", platformId },
          subject: null,
          origin,
          method: "POST",
          path: target.path,
          bodyDigest: target.bodyDigest,
          connectionNonce: null,
          loginSessionId: target.path === "/api/v1/auth/login" ? null : loginSessionId,
          leaseId: null,
          bindingId: null,
          issuedAt: now,
          expiresAt: now + 60_000,
        });
      }
      if (req.path === "/api/v1/auth/login") {
        return respond(200, {
          accessToken: Buffer.alloc(32, 7).toString("base64url"),
          refreshToken: Buffer.alloc(32, 8).toString("base64url"),
          rotation: 1,
          principal: {
            account: {
              schemaVersion: 1,
              accountId,
              username: "alice",
              displayName: "Alice",
              role: "user",
              status: "active",
              accountEpoch: 1,
              accountRevision: 1,
              createdAt: now,
              updatedAt: now,
            },
            loginSessionId,
            clientType: "app",
            deviceKeyFingerprint: deviceKey.fp,
            accessExpiresAt: now + 900_000,
            absoluteExpiresAt: now + 30 * day,
            rotation: 1,
          },
        });
      }
      if (req.path === PLATFORM_BUSINESS_CONNECT_PATH) {
        if (connectFault === "offline") throw Error("unreachable");
        if (connectFault === 503) return respond(503, { error: "authority/unavailable" });
        if (connectFault === 404) return respond(404, { error: "resource/not-found" });
        return respond(200, {
          schemaVersion: 1,
          binding,
          lease: makeLease(),
          presence: { hostId, state: "online", validForMs: 45_000 },
        });
      }
      if (req.path === PLATFORM_BUSINESS_BINDINGS_PATH) {
        return respond(200, { binding });
      }
      if (req.path === "/api/v1/business-leases") {
        if (denyLease) return respond(403, { error: "permission/denied", reason: "missing-phone-grant" });
        return respond(200, makeLease());
      }
      return respond(404, { error: "resource/not-found" });
    },
  };
  const crypto = {
    ensureIdentity: async () => ({ deviceId, publicKeyB64url: deviceKey.b64 }),
    signText: async (text) => sign(null, Buffer.from(text, "utf8"), deviceKey.pair.privateKey).toString("base64url"),
    randomBytes: async (n) => Buffer.alloc(n, 5),
  };
  const client = new PlatformAccountClient({
    transport,
    crypto,
    store: storage,
    origin,
    platformId,
    bootId: "b1",
    now: () => now,
    monotonic: () => 1000,
  });
  await client.init();
  assert.equal((await client.bootstrapTrustKeys()).ok, true);
  assert.equal((await client.syncTime()).ok, true);
  const loginRes = await client.login({ username: "alice", password: "password123" });
  assert.equal(loginRes.ok, true, JSON.stringify(loginRes));
  requests.length = 0;
  return { client, hostId, registrationId, requests, fault(value) { connectFault = value; } };
}

test("prepareBusinessConnect uses single batched endpoint when supported and falls back seamlessly on legacy gateway", async (t) => {
  // 1) Batched path on modern gateway
  const modern = await createAccountFixture(t, { supportConnect: true });
  const batched = await modern.client.prepareBusinessConnect({
    hostId: modern.hostId,
    registrationId: modern.registrationId,
  });
  assert.equal(batched.ok, true);
  assert.equal(batched.value.binding.hostId, modern.hostId);
  assert.equal(batched.value.activation.lease.hostId, modern.hostId);
  assert.equal(modern.client.canRetryBusinessLease(batched.value.activation.lease, modern), true);
  assert.equal(modern.client.canRetryBusinessLease(batched.value.activation.lease, { ...modern, hostId: "other" }), false);
  assert.equal(modern.client.canRetryBusinessLease({ ...batched.value.activation.lease, expiresAt: 0 }, modern), false);
  assert.equal(batched.value.presence?.state, "online");
  assert.deepEqual(
    modern.requests.map((r) => r.path),
    ["/api/v1/auth/challenges", PLATFORM_BUSINESS_CONNECT_PATH],
  );

  // 2) Legacy gateway returning 400 request/invalid on unknown challenge path falls back and caches unsupported flag
  const legacy = await createAccountFixture(t, { supportConnect: false, connectStatus: 400, connectError: "request/invalid" });
  const first = await legacy.client.prepareBusinessConnect({
    hostId: legacy.hostId,
    registrationId: legacy.registrationId,
  });
  assert.equal(first.ok, true);
  assert.equal(first.value.binding.hostId, legacy.hostId);
  assert.equal(first.value.presence, null);
  assert.ok(legacy.requests.some((r) => r.path === PLATFORM_BUSINESS_BINDINGS_PATH));
  assert.ok(legacy.requests.some((r) => r.path === "/api/v1/business-leases"));

  // Second call skips /api/v1/business-connect probe completely
  legacy.requests.length = 0;
  const second = await legacy.client.prepareBusinessConnect({
    hostId: legacy.hostId,
    registrationId: legacy.registrationId,
  });
  assert.equal(second.ok, true);
  assert.equal(
    legacy.requests.some((r) => r.body?.path === PLATFORM_BUSINESS_CONNECT_PATH),
    false,
  );
});

test("business preparation never downgrades on denial and preserves a legacy lease denial", async t => {
  const modern = await createAccountFixture(t, { supportConnect: false, connectStatus: 403, connectError: "permission/denied" });
  const denied = await modern.client.prepareBusinessConnect({ hostId: modern.hostId, registrationId: modern.registrationId });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  assert.deepEqual(modern.requests.map(r => r.path), ["/api/v1/auth/challenges"]);

  const legacy = await createAccountFixture(t, { supportConnect: false, denyLease: true });
  const failure = await legacy.client.prepareBusinessConnect({ hostId: legacy.hostId, registrationId: legacy.registrationId });
  assert.equal(failure.ok, false);
  assert.equal(failure.stage, "activate");
  assert.equal(failure.status, 403);
  assert.equal(failure.detail, "missing-phone-grant");
  assert.equal(legacy.requests.filter(r => r.path === "/api/v1/business-leases").length, 1);
});

test("U04 only a missing combined route falls back to the two original platform APIs", async t => {
  const f = await createAccountFixture(t);
  f.fault(404);
  const result = await f.client.prepareBusinessConnect({ hostId: f.hostId, registrationId: f.registrationId });
  assert.equal(result.ok, true);
  assert.equal(result.value.presence, null);
  assert.equal(result.value.binding.socketUrl, "wss://100.64.0.10:3780/mobile/v3");
  assert.deepEqual(f.requests.filter(r => r.path !== "/api/v1/auth/challenges").map(r => r.path).sort(),
    [PLATFORM_BUSINESS_CONNECT_PATH, PLATFORM_BUSINESS_BINDINGS_PATH, "/api/v1/business-leases"].sort());
});

for (const fault of [503, "offline", "signature", "expired"]) {
  test(`U04 platform failure ${fault} never opens a personal route or caches a legacy fallback`, async t => {
    const f = await createAccountFixture(t);
    const input = { hostId: f.hostId, registrationId: f.registrationId };
    const login = f.client.getAuthorizedSession();
    assert.ok(login);
    f.fault(fault);
    const failed = await f.client.prepareBusinessConnect(input);
    assert.equal(failed.ok, false);
    if (fault === 503) assert.equal(failed.status, 503);
    if (fault === "signature" || fault === "expired") assert.equal(failed.error, "lease-invalid");
    assert.deepEqual(f.requests.filter(r => r.path !== "/api/v1/trust/keys").map(r => r.path),
      ["/api/v1/auth/challenges", PLATFORM_BUSINESS_CONNECT_PATH]);
    assert.equal(f.client.getScope(), null);
    assert.equal(f.client.getAuthorizedSession(), login);
    f.requests.length = 0;
    f.fault(null);
    const recovered = await f.client.prepareBusinessConnect(input);
    assert.equal(recovered.ok, true);
    assert.deepEqual(f.requests.map(r => r.path), ["/api/v1/auth/challenges", PLATFORM_BUSINESS_CONNECT_PATH]);
    assert.equal(recovered.value.binding.socketUrl, "wss://100.64.0.10:3780/mobile/v3");
  });
}

test("Global Inbox aggregates rich pending cards & running sessions across hosts and openHostSession switches and focuses pending", async (t) => {
  const primary = fixture({ shared: false });
  const secondary = fixture({
    shared: false,
    identity: primary.identity,
    hostId: `h_${"4".repeat(32)}`,
    socketUrl: "wss://second.fixture.ts.net/mobile/v3",
  });
  const caps = ["session/list", "session/history", "pending/list"];
  const primaryTransport = fakeTransport(primary, ({ method }) => {
    if (method === "host/info") return ok({ caps });
    if (method === "session/list") return ok({ items: [{ sessionId: "s_main", title: "主会话", running: false }] });
    if (method === "session/history") return ok(HISTORY);
    if (method === "pending/list") return ok({ items: [] });
    throw new Error(method);
  });
  const secondaryTransport = fakeTransport(secondary, ({ method }) => {
    if (method === "host/info") return ok({ caps });
    if (method === "session/list") {
      return ok({
        items: [
          { sessionId: "s_remote", title: "部署脚本", running: true, updatedAt: 500 },
          { sessionId: "s_idle", title: "空闲会话", running: false, updatedAt: 200 },
        ],
      });
    }
    if (method === "session/history") return ok(HISTORY);
    if (method === "pending/list") {
      return ok({
        items: [
          {
            kind: "approval",
            pendingId: "p_hi",
            sessionId: "s_remote",
            agentId: "a1",
            toolName: "bash",
            commandText: "rm -rf /tmp/build",
            answerable: true,
            createdAt: 300,
          },
          {
            kind: "question",
            pendingId: "p_q",
            sessionId: "s_idle",
            agentId: "a1",
            callId: "c1",
            phase: "open",
            answerPath: "waterfall",
            questions: [{ id: "q1", question: "是否发布到生产环境？" }],
            answerable: true,
            createdAt: 400,
          },
        ],
      });
    }
    throw new Error(method);
  });
  const transport = {
    ...primaryTransport,
    openSocket(url, pin, callbacks) {
      return (url === secondary.verifiedBinding.socketUrl ? secondaryTransport : primaryTransport).openSocket(url, pin, callbacks);
    },
  };
  const findHost = ({ hostId }) => (hostId === secondary.verifiedBinding.hostId ? secondary : primary);
  let connectBundleCalls = 0;
  const { store } = await connectExclusive(t, primary, {
    transport,
    accountOptions: {
      binding: (input) => ok(findHost(input).verifiedBinding),
      activation: (input) => {
        const host = findHost(input);
        return ok({ signedLease: host.leaseEnvelope, lease: host.leasePayload });
      },
    },
  });
  // Inject prepareBusinessConnect on the harness account to verify openHost prefers it
  store.options.account.prepareBusinessConnect = async (input) => {
    connectBundleCalls++;
    const host = findHost(input);
    return ok({
      binding: host.verifiedBinding,
      activation: { signedLease: host.leaseEnvelope, lease: host.leasePayload },
      presence: { hostId: host.verifiedBinding.hostId, state: "online", validForMs: 30_000 },
    });
  };

  // Concurrent multi-host overview reads work without conflicting
  const [ov1, ov2] = await Promise.all([
    store.readHostOverview({ hostId: primary.verifiedBinding.hostId, registrationId: primary.registrationId, signal: new AbortController().signal }),
    store.readHostOverview({ hostId: secondary.verifiedBinding.hostId, registrationId: primary.registrationId, signal: new AbortController().signal }),
  ]);
  assert.equal(ov1.pending, 0);
  assert.equal(ov2.pending, 2);
  assert.equal(ov2.running, 1);
  assert.equal(ov2.pendingItems?.length, 2);
  // Sorted newest first
  assert.equal(ov2.pendingItems[0].pendingId, "p_q");
  assert.equal(ov2.pendingItems[0].sessionTitle, "空闲会话");
  assert.equal(ov2.pendingItems[1].pendingId, "p_hi");
  assert.equal(ov2.pendingItems[1].risk, "high");
  assert.equal(ov2.pendingItems[1].sessionTitle, "部署脚本");
  assert.equal(ov2.runningSessions?.[0]?.sessionId, "s_remote");
  assert.ok(connectBundleCalls >= 1);

  // Jump directly from inbox to secondary host's session & pending card
  const opened = await store.openHostSession(
    {
      hostId: secondary.verifiedBinding.hostId,
      registrationId: primary.registrationId,
      displayName: "远程主机",
      sessionId: "s_remote",
      pending: { kind: "approval", pendingId: "p_hi" },
    },
    () => true,
  );
  assert.equal(opened.ok, true);
  assert.equal(store.getSnapshot().active?.hostId, secondary.verifiedBinding.hostId);
  assert.equal(store.getSnapshot().sessionId, "s_remote");
  assert.deepEqual(store.getSnapshot().pendingFocus, {
    sessionId: "s_remote",
    kind: "approval",
    pendingId: "p_hi",
  });
});

test("PlatformBusinessStore workspace review RPCs enforce capabilities and validate responses", async (t) => {
  const f = fixture({ shared: false });
  const rpcTransport = fakeTransport(f, ({ method, args }) => {
    switch (method) {
      case "host/info":
        return ok({ caps: ["session/list", "session/history", CAP_WORKSPACE_GIT_DIFF, CAP_WORKSPACE_TREE] });
      case "session/list":
        return ok({ items: [{ sessionId: "s_ws", title: "工作区测试" }] });
      case "session/history":
        return ok(HISTORY);
      case "workspace/git-diff/summary":
        return ok({
          isGitRepo: true,
          branch: "feat/3a1",
          files: [{ index: 0, path: "src/app.ts", added: 3, deleted: 1, status: "modified", unstaged: true }],
          total: 1,
          added: 3,
          deleted: 1,
          limited: false,
        });
      case "workspace/git-diff/patch":
        assert.equal(args.path, "src/app.ts");
        return ok({
          kind: "text",
          coarse: false,
          before: true,
          after: true,
          hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-old", "+new"] }],
        });
      case "workspace/tree":
        return ok({
          path: args.path ?? "",
          entries: [{ name: "src", path: "src", kind: "dir" }],
          hasMore: false,
        });
      case "workspace/file/read":
        return ok({ path: args.path, name: "app.ts", bytes: 11, content: "const x=1;\n" });
      default:
        throw new Error(`unexpected ${method}`);
    }
  });
  const { store } = await connectExclusive(t, f, { transport: rpcTransport });
  await store.openHistory("s_ws");

  const summary = await store.readWorkspaceGitDiffSummary("s_ws", new AbortController().signal);
  assert.equal(summary?.branch, "feat/3a1");
  assert.equal(summary?.files[0]?.path, "src/app.ts");

  const patch = await store.readWorkspaceGitDiffPatch("s_ws", "src/app.ts", new AbortController().signal);
  assert.equal(patch?.kind, "text");

  const tree = await store.readWorkspaceTree("s_ws", { path: "" });
  assert.equal(tree.entries[0]?.path, "src");

  const file = await store.readWorkspaceFile("s_ws", "src/app.ts");
  assert.equal(file.content, "const x=1;\n");
});
