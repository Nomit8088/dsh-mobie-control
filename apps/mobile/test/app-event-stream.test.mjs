import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  APP_EVENTS_CAPABILITY,
  APP_EVENTS_CAPABILITY_HEADER,
  APP_EVENT_STREAM_PATH,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_APP_BOT_GROUPS_PATH,
  PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH,
  PLATFORM_APP_PROFILE_PASSWORD_PATH,
  PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
  PLATFORM_BOT_NODE_CONTROL_PATH,
  PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH,
  PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
  PLATFORM_BOT_NODE_PUSH_EVENTS_PATH,
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
  PLATFORM_BRIDGE_PUSH_EVENTS_PATH,
  PLATFORM_TRUST_KEYS_PATH,
  bootstrapTrust,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  botNodeHttpProofSigningBytes,
  makeBotGroupPushEventId,
  makeBotPushEventId,
  makePushEventId,
  parseBotNodeControlPollResponse,
  platformCanonicalJson,
  platformSigningBytes,
  trustEffectiveKeyset,
  verifyBotSigned,
} from "@dsh-mobile/protocol";
import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";
import { createPlatformAccountClient } from "../src/agent/platform-account.ts";
import { assertAppEventsWssRoute } from "../src/native/business-route.ts";
import { createNotificationCenter } from "../src/store/notification-center.ts";
import {
  botTargetKey,
  createNotificationPrefsStore,
  groupTargetKey,
  hostTargetKey,
} from "../src/store/notification-prefs.ts";
import { AppEventStream } from "../src/transport/app-event-stream.ts";
import { createNodePublicWssTransport } from "../src/transport/public-wss-node.ts";
import { startPlatform } from "../../../packages/gateway/src/platform-server.ts";
import { platformId, sha256 } from "../../../packages/gateway/src/platform-common.ts";
import { controlAckResultDigest } from "../../../packages/gateway/src/platform-control.ts";
import { ed25519Fingerprint, verifyEd25519 } from "../../../packages/gateway/src/platform-signing.ts";
import { wholeDomainConsent } from "../../../packages/gateway/src/platform-fixed-domain.ts";

const origin = "https://loopback-events.fixture.example.com";
const hostHeader = new URL(origin).host;
const cliPath = fileURLToPath(new URL("../../../packages/gateway/src/cli.ts", import.meta.url));
const rawKey = (key) => key.export({ format: "der", type: "spki" }).subarray(-32).toString("base64url");
const pemKey = (key) => key.privateKey.export({ type: "pkcs8", format: "pem" });
const b64Header = (value) => Buffer.from(botCanonicalJson(value), "utf8").toString("base64url");
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

function makeMemoryStore() {
  const map = new Map();
  return {
    get: async (key) => map.get(key) ?? null,
    set: async (key, value) => { map.set(key, value); },
    delete: async (key) => { map.delete(key); },
    keys: async (prefix = "") => [...map.keys()].filter((k) => k.startsWith(prefix)),
  };
}

function makeDeviceCrypto(keyPair, deviceId) {
  return {
    ensureIdentity: async () => ({ deviceId, publicKeyB64url: rawKey(keyPair.publicKey) }),
    getIdentity: async () => ({ deviceId, publicKeyB64url: rawKey(keyPair.publicKey) }),
    deleteIdentity: async () => {},
    signText: async (text) => sign(null, Buffer.from(text, "utf8"), keyPair.privateKey).toString("base64url"),
    verifyText: async (pub, text, sig) => verifyEd25519(Buffer.from(text, "utf8"), sig, pub),
    randomBytes: async (len) => new Uint8Array(randomBytes(len)),
  };
}

function makeLoopbackPlatformTransport(port) {
  let gen = { bootId: "boot-loop", connectionGeneration: 0, taskGeneration: 0 };
  return {
    kind: "node",
    origin,
    authenticatedHttps: true,
    setGeneration: (next) => { gen = next; },
    currentGeneration: () => gen,
    request: (req) => new Promise((resolve, reject) => {
      const headers = {
        Host: hostHeader,
        ...(req.headers ?? {}),
        ...(req.credential ? { Authorization: `Bearer ${req.credential.token}` } : {}),
        ...(req.body !== undefined ? {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(req.body),
        } : {}),
      };
      const httpReq = request({
        host: "127.0.0.1",
        port,
        method: req.method,
        path: req.path,
        headers,
      }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            origin,
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            generation: req.generation,
            headers: Object.fromEntries(Object.entries(res.headers).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : []))),
          });
        });
      });
      httpReq.on("error", reject);
      if (req.signal) {
        req.signal.addEventListener("abort", () => { httpReq.destroy(); reject(new Error("aborted")); }, { once: true });
      }
      if (req.body !== undefined) httpReq.write(req.body);
      httpReq.end();
    }),
  };
}

function sendHttp(port, method, path, body = undefined, headers = {}) {
  const payload = body === undefined ? undefined : typeof body === "string" ? body : botCanonicalJson(body);
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      method,
      path,
      headers: {
        Host: hostHeader,
        ...(payload === undefined ? {} : {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(payload),
        }),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function runCli(root, label, args) {
  const stdoutPath = join(root, `${label}.stdout`);
  const stderrPath = join(root, `${label}.stderr`);
  const stdout = openSync(stdoutPath, "wx", 0o600);
  const stderr = openSync(stderrPath, "wx", 0o600);
  let child;
  try {
    child = spawn(process.execPath, [cliPath, ...args], { stdio: ["ignore", stdout, stderr] });
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      resolve({
        code,
        stdout: readFileSync(stdoutPath, "utf8"),
        stderr: readFileSync(stderrPath, "utf8"),
      });
    });
  });
}

async function hostRequest(port, method, path, { hostId, hostKey, includePublicKey = false, body = undefined }) {
  const bodyStr = method === "GET" ? "" : platformCanonicalJson(body ?? {});
  const bodyDigest = sha256(bodyStr);
  const chRes = await sendHttp(port, "POST", "/api/v1/auth/challenges", {
    path, bodyDigest, deviceId: null, publicKey: includePublicKey ? rawKey(hostKey.publicKey) : null, hostId, registrationId: null,
  });
  if (chRes.status !== 201) return chRes;
  const challenge = chRes.json;
  const keyFp = ed25519Fingerprint(rawKey(hostKey.publicKey));
  const unsigned = {
    schemaVersion: 1, purpose: "host-proof", issuer: hostId, audience: challenge.audience, kid: keyFp,
    payload: { schemaVersion: 1, challenge, keyFingerprint: keyFp },
  };
  const signature = sign(null, platformSigningBytes(unsigned), hostKey.privateKey).toString("base64url");
  return sendHttp(port, method, path, method === "GET" ? undefined : bodyStr, {
    "X-Platform-Proof": Buffer.from(platformCanonicalJson({ ...unsigned, signature }), "utf8").toString("base64url"),
    "X-Platform-Identity": Buffer.from(platformCanonicalJson({
      deviceId: null, publicKey: includePublicKey ? rawKey(hostKey.publicKey) : null, hostId, registrationId: null,
    }), "utf8").toString("base64url"),
  });
}

async function botNodeRequest(port, method, path, { nodeId, nodeKey, includePublicKey = false, body = undefined, poll = undefined }) {
  const pubB64 = rawKey(nodeKey.publicKey);
  const fp = ed25519Fingerprint(pubB64);
  const payloadStr = method === "GET" ? botCanonicalJson(poll) : botCanonicalJson(body);
  const bodyDigest = sha256(payloadStr);
  const chRes = await sendHttp(port, "POST", PLATFORM_BOT_NODE_CHALLENGES_PATH, {
    path, bodyDigest, nodeId, publicKey: includePublicKey ? pubB64 : null,
  });
  if (chRes.status !== 201) return chRes;
  const challenge = chRes.json;
  const unsigned = {
    schemaVersion: 1, purpose: "bot-node-http-proof", issuer: nodeId, audience: challenge.audience, kid: fp,
    payload: { schemaVersion: 1, challenge, keyFingerprint: fp },
  };
  const signature = sign(null, botNodeHttpProofSigningBytes(unsigned), nodeKey.privateKey).toString("base64url");
  return sendHttp(port, method, path, method === "GET" ? undefined : payloadStr, {
    "X-Bot-Node-Proof": b64Header({ ...unsigned, signature }),
    "X-Bot-Node-Identity": b64Header({ nodeId, publicKey: includePublicKey ? pubB64 : null }),
    ...(method === "GET" ? { "X-Bot-Node-Poll": b64Header(poll) } : {}),
  });
}

async function waitFor(predicate, label, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(20);
  }
  throw new Error(`timed out waiting for: ${label}`);
}

test("assertAppEventsWssRoute locks path and authority strictly to configured platformOrigin", () => {
  assert.equal(
    assertAppEventsWssRoute("wss://platform.example.com/api/v1/app/events", "https://platform.example.com"),
    "wss://platform.example.com/api/v1/app/events",
  );
  assert.equal(
    assertAppEventsWssRoute("wss://platform.example.com/api/v1/app/events", "https://platform.example.com:443"),
    "wss://platform.example.com/api/v1/app/events",
  );
  for (const bad of [
    "ws://platform.example.com/api/v1/app/events",
    "wss://evil.example.com/api/v1/app/events",
    "wss://platform.example.com:9443/api/v1/app/events",
    "wss://platform.example.com:443/api/v1/app/events",
    "wss://platform.example.com/api/v1/app/events?token=1",
    "wss://platform.example.com/api/v1/app/events#frag",
    "wss://platform.example.com/bot/v1",
    "wss://127.0.0.1:8443/api/v1/app/events",
    "wss://host.ts.net/api/v1/app/events",
  ]) {
    assert.throws(() => assertAppEventsWssRoute(bad, "https://platform.example.com"), `expected reject for ${bad}`);
  }
});

test("AppEventStream gracefully downgrades to unsupported when legacy Gateway lacks app-events/v1", async () => {
  const prefs = createNotificationPrefsStore(makeMemoryStore());
  await prefs.setScope({ platformOrigin: origin, accountId: `acc_${"A".repeat(22)}` });
  const center = createNotificationCenter({ prefs });
  const stream = new AppEventStream({
    account: {
      getAuthorizedSession: () => ({
        accountId: `acc_${"A".repeat(22)}`,
        loginSessionId: `ls_${"B".repeat(22)}`,
        deviceId: `d_${"1".repeat(32)}`,
        deviceKeyFingerprint: "c".repeat(64),
        accessToken: "t".repeat(43),
        refreshToken: "r".repeat(43),
        platformId: "plat_legacy",
        platformOrigin: origin,
        absoluteExpiresAt: Date.now() + 60_000,
        accessExpiresAt: Date.now() + 60_000,
        rotation: 1,
      }),
      getPlatformOrigin: () => origin,
      currentGeneration: () => ({ bootId: "b", connectionGeneration: 0, taskGeneration: 0 }),
      getAppEventsCapabilities: async () => ({ ok: true, value: false }),
      createAppEventAuthFrame: async () => { throw new Error("must not request auth when unsupported"); },
    },
    transport: { kind: "node", openSocket: () => { throw new Error("must not open socket"); } },
    notificationCenter: center,
    getRegistrationId: () => `reg_${"C".repeat(22)}`,
    resolveSourceLabel: { host: () => "电脑", bot: () => "Bot", group: () => "群" },
    initialForeground: true,
    initialNetworkState: "online",
  });
  stream.start();
  await waitFor(() => stream.getSnapshot().status === "unsupported", "unsupported status");
  assert.equal(stream.getSnapshot().lastError, undefined);
  stream.stop();
});

test("Gateway <-> App loopback: off-page delivery, 605s dedup, D6 replay aggregation, and revocation disconnect", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cetus-loopback-events-"));
  let server, stopStream;
  t.after(() => stopStream?.());
  t.after(() => server?.close());
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const dataDir = join(root, "authority");
  const dbPath = join(dataDir, "platform.sqlite");
  const witnessPath = join(root, "witness", "witness.sqlite");
  const signingKey = generateKeyPairSync("ed25519");
  const keyPath = join(root, "signer.pem");
  writeFileSync(keyPath, pemKey(signingKey), { mode: 0o600 });
  assert.equal((await runCli(root, "init", ["platform-init", "--data-dir", dataDir, "--origin", origin, "--witness", witnessPath, "--signing-key-file", keyPath])).code, 0);
  const bootRes = await runCli(root, "bootstrap", ["platform-bootstrap", "--data-dir", dataDir, "--origin", origin, "--witness", witnessPath, "--username", "admin", "--display-name", "Admin"]);
  assert.equal(bootRes.code, 0);
  const { token: adminToken } = JSON.parse(bootRes.stdout);

  const baseNow = Date.now();
  let now = baseNow;
  const clock = { wall: () => now, monotonic: () => now - baseNow };
  // Zero FCM provider and zero webhooks: proves unified app-events stream works standalone!
  server = await startPlatform({
    dbPath, witnessPath, origin, signingKey: pemKey(signingKey), port: 0, clock,
    pushProvider: null, webhookPush: { enabled: false }, trustPlannerIntervalMs: 0,
  });

  const keysetRes = await sendHttp(server.port, "GET", PLATFORM_TRUST_KEYS_PATH);
  const platformIdValue = keysetRes.json.keyset.issuer;

  // Activate admin & login web
  const csrfPre = await sendHttp(server.port, "GET", "/api/v1/auth/web-csrf");
  const preCookie = csrfPre.headers["set-cookie"][0].split(";")[0];
  assert.equal((await sendHttp(server.port, "POST", "/api/v1/auth/activate", {
    token: adminToken, password: "AdminPassword123!",
  }, { Origin: origin, Cookie: preCookie, "X-CSRF-Token": csrfPre.json.csrf })).status, 200);
  const webLogin = await sendHttp(server.port, "POST", "/api/v1/auth/login", {
    clientType: "web", username: "admin", password: "AdminPassword123!",
  }, { Origin: origin, Cookie: preCookie, "X-CSRF-Token": csrfPre.json.csrf });
  const adminCookie = webLogin.headers["set-cookie"][0].split(";")[0];
  const adminCsrf = (await sendHttp(server.port, "GET", "/api/v1/auth/web-csrf", undefined, { Cookie: adminCookie })).json.csrf;
  const adminHeaders = { Origin: origin, Cookie: adminCookie, "X-CSRF-Token": adminCsrf };

  // Create Alice via admin and login via real App PlatformAccountClient
  const aliceCreate = await sendHttp(server.port, "POST", "/api/v1/admin/users", {
    operationId: platformId("op_"), username: "alice", displayName: "Alice", role: "user",
  }, adminHeaders);
  const aliceAccountId = aliceCreate.json.account.accountId;
  const aliceCsrf = await sendHttp(server.port, "GET", "/api/v1/auth/web-csrf");
  const alicePreCookie = aliceCsrf.headers["set-cookie"][0].split(";")[0];
  assert.equal((await sendHttp(server.port, "POST", "/api/v1/auth/activate", {
    token: aliceCreate.json.token, password: "AlicePassword123!",
  }, { Origin: origin, Cookie: alicePreCookie, "X-CSRF-Token": aliceCsrf.json.csrf })).status, 200);

  const aliceKey = generateKeyPairSync("ed25519");
  const aliceDeviceId = `d_${randomBytes(16).toString("hex")}`;
  const aliceStore = makeMemoryStore();
  const aliceAccount = createPlatformAccountClient({
    transport: makeLoopbackPlatformTransport(server.port),
    crypto: makeDeviceCrypto(aliceKey, aliceDeviceId),
    store: aliceStore,
    origin,
    platformId: platformIdValue,
    bootId: "boot-loop",
    sha256: async (bytes) => nobleSha256(bytes),
    now: () => now,
    monotonic: () => now - baseNow,
  });
  assert.equal((await aliceAccount.init()).ok, true);
  const loginResult = await aliceAccount.login({ username: "alice", password: "AlicePassword123!" });
  assert.equal(loginResult.ok, true);
  const regResult = await aliceAccount.registerPhone();
  assert.equal(regResult.ok, true);
  const aliceRegId = regResult.value.registrationId;
  assert.equal((await sendHttp(server.port, "POST", "/api/v1/admin/control-operations", {
    operationId: platformId("op_"), type: "registration.approval.set", expectedRevision: 0,
    payload: { registrationId: aliceRegId, approved: true },
  }, adminHeaders)).status, 200);

  // Setup DSH host for Alice
  const hostKey = generateKeyPairSync("ed25519");
  const hostId = `h_${"4".repeat(32)}`;
  const domainId = "b".repeat(64);
  assert.equal((await hostRequest(server.port, "POST", "/api/v1/bridge/registrations", {
    hostId, hostKey, includePublicKey: true,
    body: {
      hostId, publicKey: rawKey(hostKey.publicKey), displayName: "Office Mac", description: "",
      osVersion: "15.0", dshVersion: "0.3.0-rc.4", bridgeVersion: "0.2.0", fixedOwnerDomainId: domainId,
    },
  })).status, 202);
  assert.equal((await sendHttp(server.port, "POST", "/api/v1/admin/control-operations", {
    operationId: platformId("op_"), type: "instance.approval.set", expectedRevision: 0,
    payload: { hostId, approved: true },
  }, adminHeaders)).status, 200);
  assert.equal((await sendHttp(server.port, "POST", "/api/v1/admin/control-operations", {
    type: "fixed-owner.claim",
    operationId: platformId("op_"),
    expectedRevision: 1,
    hostId,
    domainId,
    ownerAccountId: aliceAccountId,
    consent: wholeDomainConsent,
  }, adminHeaders)).status, 202);
  const pollObj = { afterCursor: 0, reconcileOperationIds: [], waitMs: 0 };
  const pollDigest = sha256(platformCanonicalJson(pollObj));
  const pollCh = (await sendHttp(server.port, "POST", "/api/v1/auth/challenges", {
    path: "/api/v1/bridge/control", bodyDigest: pollDigest, deviceId: null, publicKey: null, hostId, registrationId: null,
  })).json;
  const hostFp = ed25519Fingerprint(rawKey(hostKey.publicKey));
  const pollUnsigned = {
    schemaVersion: 1, purpose: "host-proof", issuer: hostId, audience: pollCh.audience, kid: hostFp,
    payload: { schemaVersion: 1, keyFingerprint: hostFp, challenge: pollCh },
  };
  const pollSig = sign(null, platformSigningBytes(pollUnsigned), hostKey.privateKey).toString("base64url");
  const ctrlPoll = await sendHttp(server.port, "GET", "/api/v1/bridge/control", undefined, {
    "x-platform-proof": Buffer.from(platformCanonicalJson({ ...pollUnsigned, signature: pollSig })).toString("base64url"),
    "x-platform-identity": Buffer.from(platformCanonicalJson({ deviceId: null, publicKey: null, hostId, registrationId: null })).toString("base64url"),
    "x-platform-poll": Buffer.from(platformCanonicalJson(pollObj)).toString("base64url"),
  });
  assert.equal(ctrlPoll.status, 200, ctrlPoll.text);
  const hostDelivery = ctrlPoll.json.deliveries[0];
  const hostPolicyRev = hostDelivery.desiredRevision;
  const hostAckBase = {
    operationId: hostDelivery.operationId,
    controlCursor: hostDelivery.cursor,
    status: "applied",
    resultRevision: hostPolicyRev,
    error: null,
  };
  assert.equal((await hostRequest(server.port, "POST", "/api/v1/bridge/control-acks", {
    hostId, hostKey,
    body: { ...hostAckBase, resultDigest: controlAckResultDigest(hostId, hostDelivery, hostAckBase) },
  })).status, 200);
  // Enable Alice's host membership (required after fixed-owner.claim) and ack policy snapshot.
  assert.equal((await sendHttp(server.port, "POST", "/api/v1/admin/control-operations", {
    operationId: platformId("op_"),
    type: "instance.member.set",
    expectedRevision: hostPolicyRev,
    payload: { hostId, accountId: aliceAccountId, status: "enabled" },
  }, adminHeaders)).status, 202);
  const pollObj2 = { afterCursor: hostDelivery.cursor, reconcileOperationIds: [], waitMs: 0 };
  const pollCh2 = (await sendHttp(server.port, "POST", "/api/v1/auth/challenges", {
    path: "/api/v1/bridge/control", bodyDigest: sha256(platformCanonicalJson(pollObj2)), deviceId: null, publicKey: null, hostId, registrationId: null,
  })).json;
  const pollUnsigned2 = {
    schemaVersion: 1, purpose: "host-proof", issuer: hostId, audience: pollCh2.audience, kid: hostFp,
    payload: { schemaVersion: 1, keyFingerprint: hostFp, challenge: pollCh2 },
  };
  const pollSig2 = sign(null, platformSigningBytes(pollUnsigned2), hostKey.privateKey).toString("base64url");
  const ctrlPoll2 = await sendHttp(server.port, "GET", "/api/v1/bridge/control", undefined, {
    "x-platform-proof": Buffer.from(platformCanonicalJson({ ...pollUnsigned2, signature: pollSig2 })).toString("base64url"),
    "x-platform-identity": Buffer.from(platformCanonicalJson({ deviceId: null, publicKey: null, hostId, registrationId: null })).toString("base64url"),
    "x-platform-poll": Buffer.from(platformCanonicalJson(pollObj2)).toString("base64url"),
  });
  assert.equal(ctrlPoll2.status, 200, ctrlPoll2.text);
  const memberDelivery = ctrlPoll2.json.deliveries[0];
  const finalHostPolicyRev = memberDelivery.desiredRevision;
  const memberAckBase = {
    operationId: memberDelivery.operationId,
    controlCursor: memberDelivery.cursor,
    status: "applied",
    resultRevision: finalHostPolicyRev,
    error: null,
  };
  assert.equal((await hostRequest(server.port, "POST", "/api/v1/bridge/control-acks", {
    hostId, hostKey,
    body: { ...memberAckBase, resultDigest: controlAckResultDigest(hostId, memberDelivery, memberAckBase) },
  })).status, 200);

  // Setup Bot node and Alice Bot
  const nodeKey = generateKeyPairSync("ed25519");
  const nodeId = `bn_${"5".repeat(32)}`;
  assert.equal((await botNodeRequest(server.port, "POST", PLATFORM_BOT_NODE_REGISTER_PATH, {
    nodeId, nodeKey, includePublicKey: true,
    body: {
      schemaVersion: 1, nodeId, publicKey: rawKey(nodeKey.publicKey), displayName: "Bot Node",
      transport: "public-wss", endpoint: "wss://bots.example.com/bot/v1", tlsSpkiSha256B64: null, runtimeVersion: "0.1.0",
    },
  })).status, 202);
  assert.equal((await sendHttp(server.port, "POST", "/api/v1/admin/bot-operations", {
    operationId: platformId("op_"), type: "bot.node.approval.set", nodeId, approved: true, expectedRevision: 0,
  }, adminHeaders)).status, 202);
  assert.equal((await botNodeRequest(server.port, "POST", PLATFORM_BOT_NODE_REPORT_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, reportRevision: 1,
      capabilities: { webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, multiUserGroups: true },
      models: [{ id: "mock/m1", displayName: "M1", providerId: "mock", inputModalities: ["text"], source: "config" }],
    },
  })).status, 200);
  assert.equal((await sendHttp(server.port, "POST", `/api/v1/admin/bot-accounts/${aliceAccountId}`, {
    nodeId, status: "enabled", canCreate: true, limit: 3, expectedRevision: 0,
    permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, multiUserGroups: true },
    allowedModels: ["mock/m1"], defaultModel: "mock/m1", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
  }, adminHeaders)).status, 200);
  const createBotRes = await aliceAccount.mutatePersonalBot(aliceRegId, {
    operationId: platformId("op_"),
    type: "create",
    displayName: "Code Helper",
    avatar: "star:teal",
  });
  assert.equal(createBotRes.ok, true);
  const botId = createBotRes.value.botId;
  const opId = createBotRes.value.operationId;
  assert.equal((await botNodeRequest(server.port, "POST", PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1,
      acknowledgements: [{
        operationId: opId, botId, revision: 1, status: "applied",
        descriptor: { botId, displayName: "Code Helper", description: "", avatar: "star:teal", status: "enabled", definitionRevision: 1, allowedModels: ["mock/m1"], capabilityPacks: ["core"] },
        error: null,
      }],
    },
  })).status, 200);
  const botKeyset = trustEffectiveKeyset(bootstrapTrust(keysetRes.json, { issuer: platformIdValue, verify: verifyEd25519 }).value);
  let nodeCursor = 0;
  let botPolicyRev = 0;
  for (let i = 0; i < 6; i++) {
    const p = await botNodeRequest(server.port, "GET", PLATFORM_BOT_NODE_CONTROL_PATH, {
      nodeId, nodeKey, poll: { afterCursor: nodeCursor, reconcileOperationIds: [], waitMs: 0 },
    });
    const parsed = parseBotNodeControlPollResponse(p.json);
    if (!parsed.deliveries.length) break;
    const d = parsed.deliveries[0];
    if (d.snapshot) {
      botPolicyRev = verifyBotSigned(d.snapshot, {
        purpose: "bot-policy", issuer: platformIdValue, audience: { kind: "bot-node", nodeId },
        keyset: botKeyset, time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519,
      }).value.payload.policyRevision;
    }
    const ackFields = { operationId: d.operationId, status: "applied", resultRevision: d.desiredRevision, controlCursor: d.cursor, error: null };
    assert.equal((await botNodeRequest(server.port, "POST", PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
      nodeId, nodeKey,
      body: { ...ackFields, resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, d.desiredRevision, ackFields)) },
    })).status, 200);
    nodeCursor = d.cursor;
  }

  // Wire real App NotificationPrefsStore, NotificationCenter, NodePublicWssTransport, and AppEventStream!
  const prefs = createNotificationPrefsStore(aliceStore, { now: () => now });
  await prefs.setScope({ platformOrigin: origin, accountId: aliceAccountId });
  const claimedNative = new Set();
  const center = createNotificationCenter({
    prefs,
    now: () => now,
    claimEventId: (eventId, targetKey) => {
      const nativeKey = targetKey?.startsWith("host:") ? targetKey.slice(5) : targetKey;
      const k = `${nativeKey}:${eventId}`;
      if (claimedNative.has(k)) return false;
      claimedNative.add(k);
      return true;
    },
  });
  center.setAppForeground(true);
  center.setActiveSurface({ kind: "home" });

  const baseWssTransport = createNodePublicWssTransport({
    getGeneration: () => aliceAccount.currentGeneration(),
    allowLoopback: true,
  });
  const wssTransport = {
    ...baseWssTransport,
    openSocket: (url, opts, handlers) =>
      baseWssTransport.openSocket(url, { ...opts, headers: { ...(opts.headers ?? {}), Host: hostHeader } }, handlers),
  };
  const stream = new AppEventStream({
    account: aliceAccount,
    transport: wssTransport,
    notificationCenter: center,
    getRegistrationId: () => aliceRegId,
    resolveSourceLabel: {
      host: () => "Office Mac",
      bot: () => "Code Helper",
      group: (_n, _g, shared) => (shared ? "研发协作群" : "个人讨论群"),
    },
    resolveStreamUrl: () => `ws://127.0.0.1:${server.port}${APP_EVENT_STREAM_PATH}`,
    initialForeground: true,
    initialNetworkState: "online",
    storage: aliceStore,
    now: () => now,
    minBackoffMs: 50,
    maxBackoffMs: 200,
  });
  stopStream = () => stream.stop();
  stream.start();
  await waitFor(() => stream.getSnapshot().status === "connected", "AppEventStream connected");

  // Scenario 1: Off-page live Bot, DSH, and Personal Group delivery (zero /bot/v1 WS, zero FCM!)
  const liveBotEvt = makeBotPushEventId(nodeId, botId, "bot/turn-ended", "main:1", 10, sha256Hex);
  assert.equal((await botNodeRequest(server.port, "POST", PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: "publish", requestId: `req_${randomBytes(8).toString("hex")}`,
      eventId: liveBotEvt, botId, accountId: aliceAccountId, threadId: "main:1",
      kind: "bot/turn-ended", policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 120_000,
    },
  })).status, 200);
  await waitFor(() => center.getSnapshot().banners.some((b) => b.eventId === liveBotEvt), "live bot banner");
  assert.equal(prefs.getSnapshot().unread[botTargetKey(nodeId, botId)]?.count, 1);
  assert.equal(center.getSnapshot().banners[0].title, "Code Helper");

  // Scenario 2: Cross-channel 605s atomic dedup (duplicate via WS/FCM ignored!)
  const dupRes = center.ingest({
    eventId: liveBotEvt,
    domain: "bot",
    kind: "bot/turn-ended",
    targetKey: botTargetKey(nodeId, botId),
    sourceLabel: "Code Helper",
    urgent: false,
    occurredAt: now,
    destination: { kind: "bot-chat", nodeId, botId, threadId: "main:1" },
  });
  assert.equal(dupRes.action, "dropped");
  assert.equal(dupRes.reason, "duplicate");
  assert.equal(prefs.getSnapshot().unread[botTargetKey(nodeId, botId)]?.count, 1);

  // Scenario 3: D6 offline disconnect + afterSeq replay (ordinary silent unread + 2 unexpired urgent aggregated into 1 + 1 expired skipped!)
  center.clearAll();
  prefs.markRead(botTargetKey(nodeId, botId), { at: now });
  stream.setNetworkState("offline");
  await waitFor(() => stream.getSnapshot().status === "idle", "disconnected offline");
  aliceAccount.bumpConnection();

  // 2 ordinary messages
  for (const seq of [11, 12]) {
    const id = makeBotPushEventId(nodeId, botId, "bot/turn-ended", "main:1", seq, sha256Hex);
    assert.equal((await botNodeRequest(server.port, "POST", PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
      nodeId, nodeKey,
      body: {
        schemaVersion: 1, action: "publish", requestId: `req_${randomBytes(8).toString("hex")}`,
        eventId: id, botId, accountId: aliceAccountId, threadId: "main:1",
        kind: "bot/turn-ended", policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 120_000,
      },
    })).status, 200);
  }
  // 1 soon-to-expire urgent card
  const expiringUrgent = makeBotPushEventId(nodeId, botId, "bot/confirm-request", "main:1", "cfm_exp", sha256Hex);
  assert.equal((await botNodeRequest(server.port, "POST", PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: "publish", requestId: `req_${randomBytes(8).toString("hex")}`,
      eventId: expiringUrgent, botId, accountId: aliceAccountId, threadId: "main:1",
      kind: "bot/confirm-request", confirmId: "cfm_exp", policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 5_000,
    },
  })).status, 200);
  // 2 unexpired urgent cards (1 DSH approval + 1 personal group confirm)
  const urgentDsh = await makePushEventId(hostId, "approval/request", "sess_r1", "pend_r1");
  assert.equal((await hostRequest(server.port, "POST", PLATFORM_BRIDGE_PUSH_EVENTS_PATH, {
    hostId, hostKey,
    body: {
      schemaVersion: 1, action: "publish", requestId: `req_${randomBytes(8).toString("hex")}`,
      eventId: urgentDsh, kind: "approval/request", sessionId: "sess_r1", pendingId: "pend_r1",
      occurredAt: now, expiresAt: now + 120_000,
      authorization: {
        revision: 1, policyRevision: finalHostPolicyRev, aclRevision: null, checkedAt: now, expiresAt: now + 30_000,
        subscriptionIds: [], accountAuthorizations: [],
      },
    },
  })).status, 200);
  const urgentGroup = makeBotGroupPushEventId(nodeId, "grp_personal_r", "bot/group-confirm-request", "cfm:gr", sha256Hex);
  assert.equal((await botNodeRequest(server.port, "POST", PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: "publish", requestId: `req_${randomBytes(8).toString("hex")}`,
      eventId: urgentGroup, groupId: "grp_personal_r", groupKind: "personal",
      kind: "bot/group-confirm-request", senderAccountId: aliceAccountId, confirmId: "cfm_gr",
      policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 120_000,
    },
  })).status, 200);

  // Advance clock past the expiring urgent card (10s), keep the other 2 urgent cards alive!
  now += 10_000;
  stream.setNetworkState("online");
  await waitFor(() => center.getSnapshot().banners.length === 1, "single aggregated replay banner");
  const banners = center.getSnapshot().banners;
  assert.equal(banners.length, 1);
  assert.equal(banners[0].aggregated, true);
  assert.equal(banners[0].count, 2);
  assert.equal(banners[0].title, "有 2 项待审批/确认待处理");
  // Ordinary bot messages incremented unread silently with zero individual banners
  assert.equal(prefs.getSnapshot().unread[botTargetKey(nodeId, botId)]?.count, 2);
  assert.equal(prefs.getSnapshot().unread[hostTargetKey(hostId)]?.count, 1);
  assert.equal(prefs.getSnapshot().unread[groupTargetKey(nodeId, "grp_personal_r", false)]?.count, 1);

  // A15. Reconnect under a new transport generation, then deliver a detached card before a normal sentinel.
  center.clearAll();
  const id = makeBotPushEventId(nodeId, botId, "bot/confirm-request", "main:1", "cfm_private", sha256Hex);
  const sentinel = makeBotPushEventId(nodeId, botId, "bot/turn-ended", "main:1", 13, sha256Hex);
  for (const event of [
    { eventId: id, kind: "bot/confirm-request", confirmId: "cfm_private", privateApproval: true, online: false },
    { eventId: sentinel, kind: "bot/turn-ended" },
  ]) {
    assert.equal((await botNodeRequest(server.port, "POST", PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
      nodeId, nodeKey, body: { schemaVersion: 1, action: "publish", requestId: `req_${randomBytes(8).toString("hex")}`,
        botId, accountId: aliceAccountId, threadId: "main:1", ...event, policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 120_000 },
    })).status, 200);
  }
  const { PRIVATE_CHAT_V2: privateEnabled } = await import("../src/chat/private-chat-variant.ts");
  await waitFor(() => prefs.getSnapshot().unread[botTargetKey(nodeId, botId)]?.count === (privateEnabled ? 4 : 3), "post-reconnect delivery");
  const privateBanner = center.getSnapshot().banners.find(b => b.destination.confirmId === "cfm_private");
  assert.equal(!!privateBanner, privateEnabled);
  if (privateEnabled) assert.deepEqual(privateBanner.destination, { kind: "bot-confirm", nodeId, botId, threadId: "main:1", confirmId: "cfm_private" });

  // Scenario 4: Server-initiated revocation disconnect on logout stops stream and clears cursor
  assert.equal((await aliceAccount.logout()).ok, true);
  await waitFor(() => stream.getSnapshot().status === "stopped", "server-initiated logout disconnect");
  assert.equal(stream.getSnapshot().lastSeq, 0);
  stream.invalidate();
  assert.equal(stream.getSnapshot().status, "idle");
  assert.equal(stream.getSnapshot().lastSeq, 0);
});
