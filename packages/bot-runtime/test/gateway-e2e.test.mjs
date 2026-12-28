import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { removeEngineFixtureDir } from "./engine-fixture-cleanup.mjs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as connectTls } from "node:tls";
import { openDirectDshSocket } from "../lib/dsh-transport.js";
import { startDshBridgeFixture } from "./dsh-bridge-fixture.mjs";
import { wholeDomainConsent } from "../../gateway/lib/platform-fixed-domain.js";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import {
  BOT_CAP_CORE,
  BOT_CAP_GROUPS,
  BOT_CAP_MULTI_USER_GROUPS,
  BOT_SHARED_GROUP_ANCHOR,
  BOT_SHARED_GROUP_POLICY_TTL_MS,
  PLATFORM_APP_BOT_GROUPS_PATH,
  PLATFORM_BOT_GROUP_CONNECT_PATH,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PERSONAL,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_SCHEDULES,
  BOT_CAP_SEARCH,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_APP_BOT_DSH_GRANTS_PATH,
  PLATFORM_APP_BOT_DSH_HOSTS_PATH,
  PLATFORM_APP_BOTS_PATH,
  PLATFORM_APP_PERSONAL_BOTS_PATH,
  PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH,
  PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_BOT_PUSH_RESOLVE_PATH,
  PLATFORM_APP_PUSH_CHANNEL_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH,
  PLATFORM_BOT_CONNECT_PATH,
  botCanonicalJson,
  encodeBotFrame,
  parseBotServerFrame,
  platformCanonicalJson,
  platformSigningBytes,
} from "@dsh-mobile/protocol";
import {
  BOT_RUNTIME_VERSION,
  BotAppHandshakeClient,
  createBotRuntimeServer,
  generateBotEd25519KeyPair,
} from "../lib/index.js";
import { platformId, sha256 } from "../../gateway/lib/platform-common.js";
import { startPlatform } from "../../gateway/lib/platform-server.js";
import { PlatformSigning, ed25519Fingerprint } from "../../gateway/lib/platform-signing.js";
import { PlatformStore } from "../../gateway/lib/platform-store.js";
import { PlatformAuth } from "../../gateway/lib/platform-auth.js";
import { backupBotRuntimeDatabases } from "../../../deploy/bot-runtime/backup-sqlite.mjs";

const ORIGIN = "https://gateway-bot-e2e.fixture.example.com";
const HOST_HEADER = new URL(ORIGIN).host;
const BASE_EPOCH = Date.now();

const rawPub = key => key.export({ format: "der", type: "spki" }).subarray(-32).toString("base64url");
const pemPrivate = key => key.privateKey.export({ type: "pkcs8", format: "pem" });

function httpJson(port, method, path, body = undefined, headers = {}) {
  const payload = body === undefined ? undefined : typeof body === "string" ? body : botCanonicalJson(body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          Host: HOST_HEADER,
          ...(payload === undefined
            ? {}
            : {
                "Content-Type": headers["Content-Type"] ?? "application/json; charset=utf-8",
                "Content-Length": Buffer.byteLength(payload),
              }),
          ...headers,
        },
      },
      res => {
        const chunks = [];
        res.on("data", c => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function appCall(port, method, path, { accessToken, deviceId, deviceKey, publicKey = null, hostId = null, registrationId = null, body = undefined }) {
  const bodyStr = method === "GET" ? "" : platformCanonicalJson(body ?? {});
  const bodyDigest = sha256(bodyStr);
  const authHeaders = accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  const chRes = await httpJson(
    port,
    "POST",
    "/api/v1/auth/challenges",
    { path, bodyDigest, deviceId, publicKey, hostId, registrationId },
    authHeaders,
  );
  if (chRes.status !== 201) return chRes;
  const challenge = chRes.json;
  const fp = ed25519Fingerprint(rawPub(deviceKey.publicKey));
  const unsigned = {
    schemaVersion: 1,
    purpose: "app-proof",
    issuer: deviceId,
    audience: challenge.audience,
    kid: fp,
    payload: { schemaVersion: 1, challenge, keyFingerprint: fp },
  };
  const signature = sign(null, platformSigningBytes(unsigned), deviceKey.privateKey).toString("base64url");
  const proof = { ...unsigned, signature };
  return httpJson(port, method, path, method === "GET" ? undefined : bodyStr, {
    ...authHeaders,
    "X-Platform-Proof": Buffer.from(platformCanonicalJson(proof), "utf8").toString("base64url"),
    "X-Platform-Identity": Buffer.from(
      platformCanonicalJson({ deviceId, publicKey, hostId, registrationId }),
      "utf8",
    ).toString("base64url"),
  });
}

async function loginAdminWeb(port, username, password) {
  const csrfPre = await httpJson(port, "GET", "/api/v1/auth/web-csrf");
  assert.equal(csrfPre.status, 200);
  const preCookie = csrfPre.headers["set-cookie"][0].split(";")[0];
  const loginRes = await httpJson(
    port,
    "POST",
    "/api/v1/auth/login",
    { clientType: "web", username, password },
    { Origin: ORIGIN, Cookie: preCookie, "X-CSRF-Token": csrfPre.json.csrf },
  );
  assert.equal(loginRes.status, 200);
  const sessionCookie = loginRes.headers["set-cookie"][0].split(";")[0];
  const csrfRes = await httpJson(port, "GET", "/api/v1/auth/web-csrf", undefined, { Cookie: sessionCookie });
  assert.equal(csrfRes.status, 200);
  return {
    cookie: sessionCookie,
    csrf: csrfRes.json.csrf,
    accountId: loginRes.json.account.accountId,
    headers: { Origin: ORIGIN, Cookie: sessionCookie, "X-CSRF-Token": csrfRes.json.csrf },
  };
}

async function registerAndApprovePhone(port, adminWeb, username, password) {
  const deviceKey = generateKeyPairSync("ed25519");
  const deviceId = `d_${randomBytes(16).toString("hex")}`;
  const loginRes = await appCall(port, "POST", "/api/v1/auth/login", {
    deviceId,
    deviceKey,
    publicKey: rawPub(deviceKey.publicKey),
    body: { clientType: "app", username, password },
  });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.json));
  const accessToken = loginRes.json.accessToken;
  const regRes = await appCall(port, "POST", "/api/v1/registrations/phones", {
    accessToken,
    deviceId,
    deviceKey,
    body: { deviceId, publicKey: rawPub(deviceKey.publicKey) },
  });
  assert.equal(regRes.status, 202);
  const registrationId = regRes.json.registrationId;
  const appvRes = await httpJson(
    port,
    "POST",
    "/api/v1/admin/control-operations",
    {
      operationId: platformId("op_"),
      type: "registration.approval.set",
      expectedRevision: 0,
      payload: { registrationId, approved: true },
    },
    adminWeb.headers,
  );
  assert.equal(appvRes.status, 200);
  return {
    accountId: loginRes.json.principal.account.accountId,
    loginSessionId: loginRes.json.principal.loginSessionId,
    deviceId,
    deviceKey,
    deviceKeyPair: {
      publicKeyB64Url: rawPub(deviceKey.publicKey),
      fingerprint: ed25519Fingerprint(rawPub(deviceKey.publicKey)),
      privateKey: deviceKey.privateKey,
      publicKey: deviceKey.publicKey,
    },
    accessToken,
    registrationId,
  };
}

function createWsClient(url) {
  const ws = new WebSocket(url);
  const queue = [];
  const waiters = [];
  let closed = false;
  let closeInfo = null;

  const pushFrame = frame => {
    const idx = waiters.findIndex(w => w.predicate(frame));
    if (idx !== -1) {
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(frame);
    } else {
      queue.push(frame);
    }
  };

  ws.on("message", raw => {
    pushFrame(parseBotServerFrame(raw.toString("utf8")));
  });
  ws.on("close", (code, reason) => {
    closed = true;
    closeInfo = { code, reason: reason.toString("utf8") };
    for (const w of waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error(`WS closed (${code}: ${closeInfo.reason}) while waiting; queued=${JSON.stringify(queue)}`));
    }
  });

  const openPromise = new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });

  let seq = 0;
  return {
    get closed() {
      return closed;
    },
    async waitOpen() {
      await openPromise;
    },
    send(frame) {
      ws.send(encodeBotFrame(frame));
    },
    waitForFrame(predicate, timeoutMs = 8_000) {
      const idx = queue.findIndex(predicate);
      if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
      if (closed) return Promise.reject(new Error(`WS already closed (${closeInfo?.code})`));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const pos = waiters.findIndex(w => w.resolve === resolve);
          if (pos !== -1) waiters.splice(pos, 1);
          reject(new Error(`Timed out waiting for frame; queued=${JSON.stringify(queue.map(f => f.t))}`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    async rpc(method, args = {}) {
      const id = `rpc_${++seq}`;
      this.send({ t: "req", id, method, args });
      return this.waitForFrame(f => f.t === "res" && f.id === id);
    },
    async handshake(appClient, caps = [BOT_CAP_CORE, BOT_CAP_SEARCH, BOT_CAP_SCHEDULES, BOT_CAP_PERSONAL_SETTINGS]) {
      const offer = appClient.createOffer(caps);
      this.send(offer);
      const step1 = await this.waitForFrame(f => f.t === "bot/challenge" || f.t === "bot/rejected");
      if (step1.t === "bot/rejected") return step1;
      const resp = appClient.respondToChallenge(step1);
      assert.equal(resp.ok, true, `App challenge check failed: ${JSON.stringify(resp)}`);
      this.send(resp.hello);
      return this.waitForFrame(f => f.t === "bot/accepted" || f.t === "bot/rejected");
    },
    async waitClose(timeoutMs = 5_000) {
      if (closed) return closeInfo;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("waitClose timed out")), timeoutMs);
        ws.once("close", (code, reason) => {
          clearTimeout(timer);
          resolve({ code, reason: reason.toString("utf8") });
        });
      });
    },
    close() {
      if (!closed && ws.readyState === WebSocket.OPEN) ws.close();
      else if (!closed) ws.terminate();
    },
  };
}

async function waitUntil(predicate, timeoutMs = 6_000, label = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await delay(25);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

test("Real loopback Gateway <-> bot-runtime E2E: full lifecycle, revocation closure, 2-phone isolation, outage fail-closed/recovery, desensitized push & live WAL backup, plus personal Bot provisioning and restart", async t => {
  const root = mkdtempSync(join(tmpdir(), "cetus-m3-gateway-bot-e2e-"));
  let gateway, runtime;
  t.after(async () => {
    try { await runtime?.stop(); }
    finally {
      try { await gateway?.close(); }
      finally { await removeEngineFixtureDir(root); }
    }
  });

  const gwDataDir = join(root, "gateway");
  const dbPath = join(gwDataDir, "platform.sqlite");
  const witnessPath = join(root, "witness", "witness.sqlite");
  const botDataDir = join(root, "bot-data");

  // Controlled synchronized virtual clock shared across Gateway & bot-runtime
  let virtualNow = BASE_EPOCH;
  let virtualMono = 1_000;
  const advanceClock = ms => {
    virtualNow += ms;
    virtualMono += ms;
  };
  const gwClock = { wall: () => virtualNow, monotonic: () => virtualMono };

  // 1. Bootstrap Gateway authority (root + dsh/bot leaf keys + admin + Alice)
  const gwSigningKey = generateKeyPairSync("ed25519");
  let platformIdStr;
  let adminToken;
  {
    const store = new PlatformStore({ dbPath, witnessPath, origin: ORIGIN, initialize: true, clock: gwClock });
    platformIdStr = store.issuer;
    const signing = new PlatformSigning(store, pemPrivate(gwSigningKey));
    signing.initialize();
    const auth = new PlatformAuth(store);
    const boot = auth.bootstrap("admin", "Admin");
    adminToken = boot.token;
    store.close();
  }

  const sentFcm = [];
  const mockFcm = {
    name: "fcm",
    async prepare() {
      return {
        async send(msg) {
          sentFcm.push(msg);
          return { status: "accepted" };
        },
      };
    },
  };
  const sentWebhooks = [];
  const mockWebhookTransport = {
    async send(req) {
      sentWebhooks.push(req);
      return { status: 200, body: '{"ok":true}', errorCode: null };
    },
  };

  gateway = await startPlatform({
    dbPath,
    witnessPath,
    origin: ORIGIN,
    signingKey: pemPrivate(gwSigningKey),
    port: 0,
    clock: gwClock,
    pushProvider: mockFcm,
    webhookPush: {
      enabled: true,
      transport: mockWebhookTransport,
      resolveUrl: async () => ["93.184.216.34"],
    },
  });
  const gatewayPort = gateway.port;

  // Activate admin & create Alice
  {
    const csrfPre = await httpJson(gatewayPort, "GET", "/api/v1/auth/web-csrf");
    const preCookie = csrfPre.headers["set-cookie"][0].split(";")[0];
    const actRes = await httpJson(
      gatewayPort,
      "POST",
      "/api/v1/auth/activate",
      { token: adminToken, password: "AdminPassword123!" },
      { Origin: ORIGIN, Cookie: preCookie, "X-CSRF-Token": csrfPre.json.csrf },
    );
    assert.equal(actRes.status, 200);
  }
  const adminWeb = await loginAdminWeb(gatewayPort, "admin", "AdminPassword123!");

  let aliceAccountId;
  {
    const createRes = await httpJson(
      gatewayPort,
      "POST",
      "/api/v1/admin/users",
      { operationId: platformId("op_"), username: "alice", displayName: "Alice", role: "user" },
      adminWeb.headers,
    );
    assert.equal(createRes.status, 201);
    aliceAccountId = createRes.json.account.accountId;
    const csrfPre = await httpJson(gatewayPort, "GET", "/api/v1/auth/web-csrf");
    const preCookie = csrfPre.headers["set-cookie"][0].split(";")[0];
    const actRes = await httpJson(
      gatewayPort,
      "POST",
      "/api/v1/auth/activate",
      { token: createRes.json.token, password: "AlicePassword123!" },
      { Origin: ORIGIN, Cookie: preCookie, "X-CSRF-Token": csrfPre.json.csrf },
    );
    assert.equal(actRes.status, 200);
  }

  const phone1 = await registerAndApprovePhone(gatewayPort, adminWeb, "alice", "AlicePassword123!");
  const phone2 = await registerAndApprovePhone(gatewayPort, adminWeb, "alice", "AlicePassword123!");

  // 2. Start real bot-runtime with BotPlatformSync + BotNotificationPublisher + BrowserManager stub + scripted model
  const nodeKeyPair = generateBotEd25519KeyPair();
  const nodeId = `bn_${"a".repeat(32)}`;

  // Lightweight browser context tracker (verifies closeUserContext on revocation without leaking Chromium)
  const activeBrowserContexts = new Set();
  const closedBrowserContexts = [];
  const browserManagerStub = {
    config: { enabled: false },
    listActiveContextUsers() {
      return [...activeBrowserContexts].map(key => {
        const [botId, accountId] = key.split("\0");
        return { botId, accountId };
      });
    },
    async closeUserContext(botId, accountId) {
      const key = `${botId}\0${accountId}`;
      if (activeBrowserContexts.delete(key)) {
        closedBrowserContexts.push({ botId, accountId });
        return true;
      }
      return false;
    },
    async closeAll() {
      activeBrowserContexts.clear();
    },
  };

  let streamMode = "fast";
  let slowStreamAborted = false;
  let slowStreamStartedResolve = null;
  let confirmToolTriggered = false;
  const scheduleFinishes = [];
  const schedulePrepareDecisions = [];

  const mockModel = {
    specificationVersion: "v2",
    provider: "m3-e2e-mock",
    modelId: "m3-e2e",
    supportedUrls: {},
    async doStream(options) {
      const stream = new ReadableStream({
        async start(controller) {
          if (streamMode === "slow") {
            controller.enqueue({ type: "text-start", id: "t1" });
            controller.enqueue({ type: "text-delta", id: "t1", delta: "Starting slow stream..." });
            slowStreamStartedResolve?.();
            await new Promise((resolve, reject) => {
              const onAbort = () => {
                slowStreamAborted = true;
                reject(new Error("aborted"));
              };
              if (options.abortSignal?.aborted) {
                onAbort();
                return;
              }
              options.abortSignal?.addEventListener("abort", onAbort, { once: true });
            }).catch(() => {});
            controller.close();
            return;
          }
          if (streamMode === "confirm-tool" && !confirmToolTriggered) {
            confirmToolTriggered = true;
            controller.enqueue({
              type: "tool-call",
              toolCallId: "tc_sched_1",
              toolName: "bot_schedule_create",
              input: JSON.stringify({
                name: "Secret Cron",
                prompt: "SECRET_CRON_PROMPT_DO_NOT_LEAK",
                cron: "0 * * * *",
              }),
            });
            controller.enqueue({
              type: "finish",
              finishReason: "tool-calls",
              usage: { inputTokens: 4, outputTokens: 4, totalTokens: 8 },
            });
            controller.close();
            return;
          }
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "SUPER_SECRET_REPLY_ABC" });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
          });
          controller.close();
        },
      });
      return { stream };
    },
    async doGenerate() {
      return {
        content: [{ type: "text", text: "SCHEDULED_SECRET_RUN_OUTPUT" }],
        finishReason: "stop",
        usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 },
        warnings: [],
      };
    },
  };

  const runtimeOptions = {
    config: {
      nodeId,
      nodeDisplayName: "M3 E2E Bot Node",
      platformId: platformIdStr,
      platformOrigin: ORIGIN,
      dataDir: botDataDir,
      listenHost: "127.0.0.1",
      listenPort: 0,
      transport: "public-wss",
      publicEndpoint: "wss://m3-bots.example.com/bot/v1",
      tlsSpkiSha256B64: null,
      systemPrompt: "LOCAL_ONLY_SYSTEM_PROMPT_SECRET",
      providers: {
        magpie: {
          providerId: "magpie",
          baseUrl: "https://magpie.fixture.local/v1",
          apiKey: "sk-local-only-secret-never-upload",
          discoverModels: true,
        },
      },
      models: [
        {
          id: "magpie/deepseek-r1",
          displayName: "DeepSeek R1",
          reasoningEfforts: ["low", "medium", "high"],
        },
      ],
    },
    nodeKeyPair,
    modelResolver: () => mockModel,
    modelCatalogFetch: async url => {
      assert.equal(String(url), "https://magpie.fixture.local/v1/models");
      return Response.json({
        object: "list",
        data: [
          { id: "gpt-4o-mini", name: "GPT-4o Mini" },
          { id: "deepseek-r1" },
        ],
      });
    },
    browserManager: browserManagerStub,
    schedulerTickIntervalMs: 120,
    accessCheckIntervalMs: 150,
    idleTimeoutMs: 48 * 60 * 60_000,
    platformSync: {
      enabled: true,
      autoStart: true,
      pollWaitMs: 500,
      initialRetryMs: 100,
      maxRetryMs: 400,
      trustRefreshIntervalMs: 60_000,
      usageReportDebounceMs: 50,
      gatewayLoopbackUrl: `http://127.0.0.1:${gatewayPort}`,
      getWallClockMs: () => virtualNow,
      getMonotonicMs: () => virtualMono,
      notificationRetryDelayMs: 50,
    },
    onSchedulePrepareDecision: evt => schedulePrepareDecisions.push(evt),
    onScheduleFinish: evt => scheduleFinishes.push(evt),
  };
  runtime = createBotRuntimeServer(runtimeOptions);
  let listening = await runtime.start();

  // -------------------------------------------------------------------------
  // Scenario 1: Auto-register -> Admin approve -> Magpie /v1/models discovery & report -> Account policy -> User creates Bot -> Connect, Chat, Usage Report & Push
  // -------------------------------------------------------------------------
  const readRegisteredNode = async (cookie = adminWeb.cookie) => {
    const res = await httpJson(gatewayPort, "GET", "/api/v1/admin/bot-nodes", undefined, { Cookie: cookie });
    assert.equal(res.status, 200);
    return res.json.find(node => node.nodeId === nodeId);
  };
  await waitUntil(async () => (await readRegisteredNode())?.approval === "pending", 6_000, "node registration");
  assert.equal((await readRegisteredNode()).runtimeVersion, BOT_RUNTIME_VERSION);

  const approveNodeRes = await httpJson(
    gatewayPort,
    "POST",
    "/api/v1/admin/bot-operations",
    {
      type: "bot.node.approval.set",
      operationId: platformId("op_"),
      nodeId,
      approved: true,
      expectedRevision: 0,
    },
    adminWeb.headers,
  );
  assert.equal(approveNodeRes.status, 202);

  // Wait until bot-runtime automatically receives approval and reports its discovered Magpie model pool + capabilities
  await waitUntil(async () => {
    const node = await readRegisteredNode();
    return node && node.approval === "approved"
      && node.models.some(m => m.id === "magpie/gpt-4o-mini" && m.source === "discovered")
      && node.models.some(m => m.id === "magpie/deepseek-r1");
  }, 6_000, "sanitized model catalog & capabilities report");

  await t.test("Gateway stores the approved node's signed runtime observation", async () => {
    const inventory = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const sample = inventory.prepare("SELECT report FROM platform_version_observations WHERE target_id=?");
      await waitUntil(() => sample.get(nodeId)?.report, 6_000, "signed runtime observation");
      const report = JSON.parse(sample.get(nodeId).report);
      assert.match(report.actualReference, /^sha256:[0-9a-f]{64}$/);
      assert.equal(report.health, "healthy");
      assert.equal(report.busy, false);
      assert.deepEqual(report.upgradeCapabilities, []);
    } finally { inventory.close(); }
  });

  // Assign Alice an account-level Bot policy with full permissions & discovered models
  const policyRes = await httpJson(
    gatewayPort,
    "POST",
    `/api/v1/admin/bot-accounts/${aliceAccountId}`,
    {
      nodeId,
      status: "enabled",
      canCreate: true,
      limit: 2,
      permissions: { search: true, browser: true, schedules: true, connectors: true },
      allowedModels: ["magpie/gpt-4o-mini", "magpie/deepseek-r1"],
      defaultModel: "magpie/gpt-4o-mini",
      quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
      expectedRevision: 0,
    },
    adminWeb.headers,
  );
  assert.equal(policyRes.status, 200, JSON.stringify(policyRes.json));
  assert.equal(policyRes.json.isFirstEnableForAccount, true);

  // Wait until bot-runtime receives and ACKs Alice's account policy
  const appliedAlicePolicy = () =>
    runtime.admission.getSignedPolicyEnvelope()?.payload.accountPolicies.find(a => a.accountId === aliceAccountId);
  await waitUntil(
    () => appliedAlicePolicy()?.status === "enabled",
    6_000,
    "account policy sync & ACK",
  );

  // Alice creates her first Bot via App personal Bot API -> auto-provisioned on bot-runtime
  const createBotOp = await appCall(gatewayPort, "POST", PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    accessToken: phone1.accessToken,
    deviceId: phone1.deviceId,
    deviceKey: phone1.deviceKey,
    registrationId: phone1.registrationId,
    body: { operationId: platformId("op_"), type: "create", displayName: "Research Bot", avatar: "kit-t:teal" },
  });
  assert.equal(createBotOp.status, 200, JSON.stringify(createBotOp.json));
  assert.equal(createBotOp.json.avatar, "kit-t:teal");
  const primaryBotId = createBotOp.json.botId;

  await waitUntil(async () => {
    const dir = await appCall(gatewayPort, "GET", PLATFORM_APP_PERSONAL_BOTS_PATH, {
      accessToken: phone1.accessToken,
      deviceId: phone1.deviceId,
      deviceKey: phone1.deviceKey,
      registrationId: phone1.registrationId,
    });
    return dir.status === 200 && dir.json.bots.some(b => b.botId === primaryBotId && b.state === "ready");
  }, 8_000, "primary user Bot ready");

  // Alice's App discovers her Bot online & connects via /api/v1/bot-connect
  const appBots = await appCall(gatewayPort, "GET", PLATFORM_APP_BOTS_PATH, {
    accessToken: phone1.accessToken,
    deviceId: phone1.deviceId,
    deviceKey: phone1.deviceKey,
  });
  assert.equal(appBots.status, 200);
  assert.equal(appBots.json.bots.length, 1);
  assert.equal(appBots.json.bots[0].bot.botId, primaryBotId);
  assert.equal(appBots.json.bots[0].bot.avatar, "kit-t:teal");
  assert.equal(appBots.json.bots[0].presence, "online");

  const connectPhone = async (phone, botId = primaryBotId, caps) => {
    const connRes = await appCall(gatewayPort, "POST", PLATFORM_BOT_CONNECT_PATH, {
      accessToken: phone.accessToken,
      deviceId: phone.deviceId,
      deviceKey: phone.deviceKey,
      registrationId: phone.registrationId,
      body: { nodeId, botId, registrationId: phone.registrationId },
    });
    assert.equal(connRes.status, 200, JSON.stringify(connRes.json));
    const appClient = new BotAppHandshakeClient({
      binding: connRes.json.binding,
      lease: connRes.json.lease,
      deviceKeyPair: phone.deviceKeyPair,
      time: () => ({ now: virtualNow, lastTrustedNow: virtualNow, trusted: true }),
    });
    const ws = createWsClient(listening.url);
    await ws.waitOpen();
    const accepted = await ws.handshake(appClient, caps);
    assert.equal(accepted.t, "bot/accepted", JSON.stringify(accepted));
    return { ws, accepted, connect: connRes.json };
  };

  // Configure Alice's FCM channel + Bot push prefs + Generic Webhook BEFORE chat turns
  assert.equal(
    (
      await appCall(gatewayPort, "POST", PLATFORM_APP_PUSH_CHANNEL_PATH, {
        accessToken: phone1.accessToken,
        deviceId: phone1.deviceId,
        deviceKey: phone1.deviceKey,
        registrationId: phone1.registrationId,
        body: {
          schemaVersion: 1,
          requestId: `req_chan_${randomBytes(8).toString("hex")}`,
          registrationId: phone1.registrationId,
          channelGeneration: 1,
          action: "bind",
          provider: "fcm",
          token: "fcm-token-alice-p1",
        },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await appCall(gatewayPort, "POST", PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH, {
        accessToken: phone1.accessToken,
        deviceId: phone1.deviceId,
        deviceKey: phone1.deviceKey,
        registrationId: phone1.registrationId,
        body: {
          schemaVersion: 1,
          requestId: `req_pref_${randomBytes(8).toString("hex")}`,
          registrationId: phone1.registrationId,
          channelGeneration: 1,
          nodeId,
          botId: primaryBotId,
          revision: 1,
          kinds: ["bot/turn-ended", "bot/confirm-request", "bot/schedule-fired"],
        },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await appCall(gatewayPort, "POST", PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, {
        accessToken: phone1.accessToken,
        deviceId: phone1.deviceId,
        deviceKey: phone1.deviceKey,
        body: {
          schemaVersion: 1,
          webhookId: null,
          name: "E2E Webhook",
          channel: "generic",
          url: "https://hooks.example.com/e2e-bot",
          secret: "e2e-secret",
          clearSecret: false,
          enabled: true,
          hostIds: [],
          kinds: ["approval/request", "session/turn-ended"],
          whenOfflineOnly: false,
          cooldownSeconds: 0,
        },
      })
    ).status,
    200,
  );

  // Handshake & send a real turn (also verifies desensitized push wiring)
  const conn1 = await connectPhone(phone1);
  const turn1Res = await conn1.ws.rpc("bot/turn/send", {
    requestId: "req_turn_1",
    text: "SUPER_SECRET_USER_MESSAGE_XYZ",
  });
  assert.equal(turn1Res.ok, true);
  const term1 = await conn1.ws.waitForFrame(f => f.t === "bot/turn/terminal");
  assert.equal(term1.status, "completed");

  // Verify bot-runtime automatically reports sanitized UTC usage counters to Gateway!
  await waitUntil(async () => {
    const res = await httpJson(gatewayPort, "GET", `/api/v1/admin/bot-accounts/${aliceAccountId}`, undefined, { Cookie: adminWeb.cookie });
    return res.status === 200 && res.json.usageToday && res.json.usageToday.tokensUsed >= 12 && res.json.usageToday.turnsCount >= 1;
  }, 6_000, "UTC daily usage reported to Gateway");

  // Trigger a confirmation card turn (`bot/confirm-request`) and decline it
  streamMode = "confirm-tool";
  const turnConfirmRes = await conn1.ws.rpc("bot/turn/send", {
    requestId: "req_turn_confirm",
    text: "Schedule something sensitive",
  });
  assert.equal(turnConfirmRes.ok, true);
  const confirmFrame = await conn1.ws.waitForFrame(f => f.t === "bot/confirm/request");
  assert.ok(confirmFrame.confirmation.confirmId);
  await runtime.notifications.flush();
  await waitUntil(() => sentFcm.length >= 2 && sentWebhooks.length >= 2, 5_000, "turn-ended + confirm-request push");

  // Verify App resolves BOTH bpd_ push deliveries cleanly BEFORE confirmation closes
  const resolvedList = [];
  for (const fcm of sentFcm) {
    const res = await appCall(gatewayPort, "POST", PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, {
      accessToken: phone1.accessToken,
      deviceId: phone1.deviceId,
      deviceKey: phone1.deviceKey,
      registrationId: phone1.registrationId,
      body: { schemaVersion: 1, registrationId: phone1.registrationId, deliveryId: fcm.data.deliveryId },
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.targetKind, "bot");
    assert.equal(res.json.botId, primaryBotId);
    resolvedList.push({ deliveryId: fcm.data.deliveryId, ...res.json });
  }
  const confirmDelivery = resolvedList.find(r => r.kind === "bot/confirm-request");
  assert.ok(confirmDelivery && confirmDelivery.confirmId === confirmFrame.confirmation.confirmId);

  const declineRes = await conn1.ws.rpc("bot/confirm/respond", {
    confirmId: confirmFrame.confirmation.confirmId,
    turnId: confirmFrame.turnId,
    toolCallId: confirmFrame.confirmation.toolCallId,
    argsDigest: confirmFrame.confirmation.argsDigest,
    decision: { approved: false },
  });
  assert.equal(declineRes.ok, true);
  await conn1.ws.waitForFrame(f => f.t === "bot/turn/terminal");
  await runtime.notifications.flush();
  streamMode = "fast";

  // Once confirmation closes, its pending push delivery is revoked (resolve returns 404)
  const revokedConfirmResolve = await appCall(gatewayPort, "POST", PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, {
    accessToken: phone1.accessToken,
    deviceId: phone1.deviceId,
    deviceKey: phone1.deviceKey,
    registrationId: phone1.registrationId,
    body: { schemaVersion: 1, registrationId: phone1.registrationId, deliveryId: confirmDelivery.deliveryId },
  });
  assert.equal(revokedConfirmResolve.status, 404);

  // Verify ZERO content leakage across FCM, Webhook, and Gateway SQLite!
  const allFcmStr = JSON.stringify(sentFcm);
  const allWebhookStr = JSON.stringify(sentWebhooks);
  const gwDbBytes = readFileSync(dbPath).toString("utf8");
  for (const secret of [
    "LOCAL_ONLY_SYSTEM_PROMPT_SECRET",
    "sk-local-only-secret-never-upload",
    "SUPER_SECRET_USER_MESSAGE_XYZ",
    "SUPER_SECRET_REPLY_ABC",
    "SECRET_CRON_PROMPT_DO_NOT_LEAK",
  ]) {
    assert.equal(allFcmStr.includes(secret), false, `FCM leaked secret: ${secret}`);
    assert.equal(allWebhookStr.includes(secret), false, `Webhook leaked secret: ${secret}`);
    assert.equal(gwDbBytes.includes(secret), false, `Gateway SQLite leaked secret: ${secret}`);
  }

  // -------------------------------------------------------------------------
  // Scenario 2: Revocation SLA closure (in-flight stream + browser context + active schedule)
  // -------------------------------------------------------------------------
  const schedCreateRes = await conn1.ws.rpc("bot/schedule/create", {
    name: "Alice Hourly",
    prompt: "Check status",
    cron: "0 * * * *",
  });
  assert.equal(schedCreateRes.ok, true);
  const aliceScheduleId = schedCreateRes.value.schedule.scheduleId;

  // Mark an active browser context for Alice
  activeBrowserContexts.add(`${primaryBotId}\0${aliceAccountId}`);

  // Start slow streaming turn
  streamMode = "slow";
  slowStreamAborted = false;
  const slowStarted = new Promise(r => {
    slowStreamStartedResolve = r;
  });
  const slowTurnRes = await conn1.ws.rpc("bot/turn/send", {
    requestId: "req_slow_revoke",
    text: "Run long job",
  });
  assert.equal(slowTurnRes.ok, true);
  await slowStarted;

  // Disable Alice's account-level Bot policy on Gateway!
  const revokeStart = Date.now();
  const revokeOp = await httpJson(
    gatewayPort,
    "POST",
    `/api/v1/admin/bot-accounts/${aliceAccountId}`,
    {
      nodeId,
      status: "disabled",
      canCreate: false,
      limit: 2,
      permissions: { search: true, browser: true, schedules: true, connectors: true },
      allowedModels: ["magpie/gpt-4o-mini", "magpie/deepseek-r1"],
      defaultModel: "magpie/gpt-4o-mini",
      quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
      expectedRevision: 1,
    },
    adminWeb.headers,
  );
  assert.equal(revokeOp.status, 200, JSON.stringify(revokeOp.json));

  // Assert full revocation closure: WS receives bot/access/revoked, stream aborts, browser closes, schedule pauses!
  const revokedFrame = await conn1.ws.waitForFrame(f => f.t === "bot/access/revoked", 5_000);
  assert.ok(revokedFrame.reason === "grant_revoked" || revokedFrame.reason === "bot_disabled" || revokedFrame.reason === "account_disabled",
    `unexpected revoke reason: ${revokedFrame.reason}`);
  await conn1.ws.waitClose(5_000);
  await waitUntil(() => slowStreamAborted, 5_000, "in-flight stream abort");
  assert.equal(activeBrowserContexts.size, 0, "Alice's browser context must be closed on account policy disable");
  assert.ok(closedBrowserContexts.some(c => c.botId === primaryBotId && c.accountId === aliceAccountId));
  const schedOwnerAfterRevoke = runtime.ledger.getScheduleOwner(aliceScheduleId);
  assert.ok(
    schedOwnerAfterRevoke.status === "paused" || schedOwnerAfterRevoke.status === "revoked",
    `expected schedule paused/revoked, got ${schedOwnerAfterRevoke.status}`,
  );
  assert.ok(Date.now() - revokeStart < 5_000, "Revocation SLA must close promptly");
  streamMode = "fast";

  // -------------------------------------------------------------------------
  // Scenario 3: 2-Phone Granular Isolation (ADR-2)
  // -------------------------------------------------------------------------
  // Re-enable Alice's account-level Bot policy
  assert.equal(
    (
      await httpJson(
        gatewayPort,
        "POST",
        `/api/v1/admin/bot-accounts/${aliceAccountId}`,
        {
          nodeId,
          status: "enabled",
          canCreate: true,
          limit: 2,
          permissions: { search: true, browser: true, schedules: true, connectors: true },
          allowedModels: ["magpie/gpt-4o-mini", "magpie/deepseek-r1"],
          defaultModel: "magpie/gpt-4o-mini",
          quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
          expectedRevision: 2,
        },
        adminWeb.headers,
      )
    ).status,
    200,
  );
  await waitUntil(
    () => appliedAlicePolicy()?.status === "enabled"
      && appliedAlicePolicy()?.policyRevision === 3,
    6_000,
    "re-enabled account policy sync",
  );

  // Connect BOTH phone1 and phone2 simultaneously
  const p1Conn = await connectPhone(phone1);
  const p2Conn = await connectPhone(phone2);

  // Create a one-shot schedule that will fire right after phone1 is disabled!
  const oneShotFireAt = Date.now() + 900;
  const oneShotRes = await p2Conn.ws.rpc("bot/schedule/create", {
    name: "Survives Single Phone Disable",
    prompt: "Run account-level task",
    runAt: oneShotFireAt,
  });
  assert.equal(oneShotRes.ok, true);
  const survivingScheduleId = oneShotRes.value.schedule.scheduleId;

  // Disable ONLY phone1 on Gateway!
  const disableP1Res = await httpJson(
    gatewayPort,
    "POST",
    "/api/v1/admin/control-operations",
    {
      operationId: platformId("op_"),
      type: "registration.status.set",
      expectedRevision: 1,
      payload: { registrationId: phone1.registrationId, status: "disabled" },
    },
    adminWeb.headers,
  );
  assert.equal(disableP1Res.status, 200);

  // phone1 MUST be kicked with registration_revoked; phone2 MUST stay connected and chat!
  const p1Revoked = await p1Conn.ws.waitForFrame(f => f.t === "bot/access/revoked", 5_000);
  assert.equal(p1Revoked.reason, "registration_revoked");
  await p1Conn.ws.waitClose(5_000);

  assert.equal(p2Conn.ws.closed, false, "Phone 2 must remain connected when only Phone 1 is disabled");
  const p2Turn = await p2Conn.ws.rpc("bot/turn/send", {
    requestId: "req_phone2_ok",
    text: "Hello from Phone 2",
  });
  assert.equal(p2Turn.ok, true);
  const p2Term = await p2Conn.ws.waitForFrame(f => f.t === "bot/turn/terminal");
  assert.equal(p2Term.status, "completed");

  // Account-level schedule MUST still fire even though phone1 was disabled!
  await waitUntil(
    () =>
      schedulePrepareDecisions.some(d => d.scheduleId === survivingScheduleId && d.allowed === true) &&
      scheduleFinishes.some(e => e.scheduleId === survivingScheduleId && e.outcome !== "skipped"),
    6_000,
    "account-level schedule firing after single-phone disable",
  );
  await runtime.notifications.flush();
  await waitUntil(
    () => sentWebhooks.some(req => JSON.parse(req.body).event === "bot/schedule-fired"),
    5_000,
    "bot/schedule-fired webhook notification",
  );

  // -------------------------------------------------------------------------
  // Scenario 4: Live Online WAL Backup while runtime is running & actively writing
  // -------------------------------------------------------------------------
  const backupOutDir = join(root, "backups", "snap-1");
  runtime.ledger.appendAudit({
    at: virtualNow,
    event: "backup.marker",
    nodeId,
    accountId: aliceAccountId,
    subject: "live-wal-check",
    outcome: "ok",
  });
  const backupResult = await backupBotRuntimeDatabases({
    dataDir: botDataDir,
    outputDir: backupOutDir,
    now: virtualNow,
  });
  assert.equal(existsSync(backupResult.manifestPath), true);
  assert.equal(backupResult.manifest.databases.length, 2);
  for (const entry of backupResult.manifest.databases) {
    assert.equal(entry.integrityCheck, "ok");
    const actualHash = createHash("sha256").update(readFileSync(join(backupOutDir, entry.file))).digest("hex");
    assert.equal(actualHash, entry.sha256);
  }
  const verifyLedgerSnap = new DatabaseSync(join(backupOutDir, "ledger.sqlite"), { readOnly: true });
  try {
    const marker = verifyLedgerSnap
      .prepare("SELECT subject FROM audit_log WHERE event = 'backup.marker'")
      .get();
    assert.equal(marker?.subject, "live-wal-check");
  } finally {
    verifyLedgerSnap.close();
  }

  // -------------------------------------------------------------------------
  // Scenario 5: Gateway Outage Fail-Closed & Automatic Recovery
  // -------------------------------------------------------------------------
  await gateway.close();
  gateway = null;

  // Advance clock past policy TTL (24h + 1m) while Gateway is unreachable
  advanceClock(24 * 60 * 60_000 + 60_000);

  // Active WS (phone2) must be kicked with policy_expired
  const p2Expired = await p2Conn.ws.waitForFrame(f => f.t === "bot/access/revoked", 5_000);
  assert.equal(p2Expired.reason, "policy_expired");
  await p2Conn.ws.waitClose(5_000);

  // New connection during outage must fail closed with authority/unavailable
  {
    const staleClient = new BotAppHandshakeClient({
      binding: p2Conn.connect.binding,
      lease: p2Conn.connect.lease,
      deviceKeyPair: phone2.deviceKeyPair,
      time: () => ({ now: virtualNow, lastTrustedNow: virtualNow, trusted: true }),
    });
    const wsOutage = createWsClient(listening.url);
    await wsOutage.waitOpen();
    const res = await wsOutage.handshake(staleClient);
    assert.equal(res.t, "bot/rejected");
    assert.ok(res.code === "authority/unavailable" || res.code === "auth/expired", `unexpected outage reject: ${res.code}`);
    wsOutage.close();
  }

  // Schedule access must fail closed during outage
  assert.equal(runtime.admission.checkScheduleAccess(primaryBotId, aliceAccountId).allowed, false);

  // Restart Gateway on the SAME loopback port -> bot-runtime auto-recovers time & renewed policy!
  gateway = await startPlatform({
    dbPath,
    witnessPath,
    origin: ORIGIN,
    signingKey: pemPrivate(gwSigningKey),
    port: gatewayPort,
    clock: gwClock,
    pushProvider: mockFcm,
    webhookPush: {
      enabled: true,
      transport: mockWebhookTransport,
      resolveUrl: async () => ["93.184.216.34"],
    },
  });

  await waitUntil(() => runtime.admission.isPolicyFresh(), 8_000, "bot-runtime automatic policy recovery after Gateway restart");

  // Re-login phone2 (since 17m passed > 15m access token TTL) & reconnect cleanly!
  const p2Relogin = await appCall(gatewayPort, "POST", "/api/v1/auth/login", {
    deviceId: phone2.deviceId,
    deviceKey: phone2.deviceKey,
    publicKey: rawPub(phone2.deviceKey.publicKey),
    body: { clientType: "app", username: "alice", password: "AlicePassword123!" },
  });
  assert.equal(p2Relogin.status, 200);
  const phone2Fresh = { ...phone2, accessToken: p2Relogin.json.accessToken };
  const p2Recovered = await connectPhone(phone2Fresh);
  const p2RecoveredTurn = await p2Recovered.ws.rpc("bot/turn/send", {
    requestId: "req_recovered_ok",
    text: "Back online after Gateway outage!",
  });
  assert.equal(p2RecoveredTurn.ok, true);
  const p2RecoveredTerm = await p2Recovered.ws.waitForFrame(f => f.t === "bot/turn/terminal");
  assert.equal(p2RecoveredTerm.status, "completed");
  p2Recovered.ws.close();

  // Second user Bot provisioning, custom instructions, reload persistence, account-wide usage accounting, and delete.
  const freshAdmin = await loginAdminWeb(gatewayPort, "admin", "AdminPassword123!");
  const personalCall = (method, path, body) => appCall(gatewayPort, method, path, {
    accessToken: phone2Fresh.accessToken, deviceId: phone2Fresh.deviceId, deviceKey: phone2Fresh.deviceKey,
    registrationId: phone2Fresh.registrationId, body,
  });
  const created = await personalCall("POST", PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId: platformId("op_"), type: "create", displayName: "Private Research", avatar: "star:teal",
  });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  assert.equal(created.json.state, "preparing");
  const { botId: personalBotId } = created.json;
  const waitForPersonalState = state => waitUntil(async () => {
    const directory = await personalCall("GET", PLATFORM_APP_PERSONAL_BOTS_PATH);
    assert.equal(directory.status, 200, JSON.stringify(directory.json));
    return directory.json.bots.some(bot => bot.botId === personalBotId && bot.state === state);
  }, 8_000, `personal Bot ${state}`);
  await waitForPersonalState("ready");
  const personalCaps = [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS];
  const personalConnection = await connectPhone(phone2Fresh, personalBotId, personalCaps);
  assert.deepEqual(personalConnection.accepted.context.negotiatedCaps, personalCaps);
  const settings = { revision: 2, instructions: "Prefer short summaries." };
  const setSettings = await personalConnection.ws.rpc("bot/personal/settings/set", {
    expectedRevision: 1, instructions: settings.instructions,
  });
  assert.deepEqual(setSettings.value, settings);
  const usageBeforeSecondBotTurn = runtime.ledger.getAccountDailyUsage(aliceAccountId, virtualNow).tokensUsed;
  const first = await personalConnection.ws.rpc("bot/turn/send", { requestId: "req_personal_first", text: "First private message" });
  assert.equal(first.ok, true, JSON.stringify(first));
  const firstTerminal = await personalConnection.ws.waitForFrame(frame => frame.t === "bot/turn/terminal");
  assert.equal(firstTerminal.status, "completed", JSON.stringify(firstTerminal));
  const usageAfterSecondBotTurn = runtime.ledger.getAccountDailyUsage(aliceAccountId, virtualNow).tokensUsed;
  assert.equal(usageAfterSecondBotTurn, usageBeforeSecondBotTurn + 12);
  personalConnection.ws.close();

  await runtime.stop();
  const runtimeVersion = "1.2.3-fixture";
  runtime = createBotRuntimeServer({ ...runtimeOptions, platformSync: { ...runtimeOptions.platformSync, runtimeVersion } });
  listening = await runtime.start();
  await waitUntil(async () => (await readRegisteredNode(freshAdmin.cookie))?.runtimeVersion === runtimeVersion, 8_000, "overridden node version");
  await waitUntil(() => runtime.admission.isPolicyFresh(), 8_000, "restarted node's trusted policy");
  const restarted = await connectPhone(phone2Fresh, personalBotId, personalCaps);
  assert.deepEqual((await restarted.ws.rpc("bot/personal/settings/get")).value, settings);
  const retained = await restarted.ws.rpc("bot/history");
  assert.ok(JSON.stringify(retained.value).includes("First private message"));
  assert.equal(runtime.ledger.getAccountDailyUsage(aliceAccountId, virtualNow).tokensUsed, usageAfterSecondBotTurn);
  restarted.ws.close();

  const removed = await personalCall("POST", PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId: platformId("op_"), type: "delete", nodeId, botId: personalBotId, expectedRevision: 1,
  });
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  assert.equal(removed.json.state, "deleting");
  await waitForPersonalState("deleted");
  assert.equal(runtime.admission.getBotConfig(personalBotId), undefined);
  assert.equal(await runtime.engine.memory.getThreadById({ threadId: personalConnection.accepted.context.threadId }), null);
  assert.equal(runtime.ledger.getAccountDailyUsage(aliceAccountId, virtualNow).tokensUsed, usageAfterSecondBotTurn);
});

test("Gateway, Bot and Bridge enforce fixed-owner grants, exact fallback approval and live revocation", { timeout: 40_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "cetus-dsh-dispatch-e2e-"));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => removeEngineFixtureDir(root));
  const signingKey = pemPrivate(generateKeyPairSync("ed25519"));
  const dbPath = join(root, "gateway", "platform.sqlite");
  const witnessPath = join(root, "witness", "platform.sqlite");
  const store = new PlatformStore({ dbPath, witnessPath, origin: ORIGIN, initialize: true });
  const platformIdForTest = store.issuer;
  new PlatformSigning(store, signingKey).initialize();
  const { token } = new PlatformAuth(store).bootstrap("admin", "Administrator");
  store.close();
  const gw = await startPlatform({ dbPath, witnessPath, origin: ORIGIN, port: 0, signingKey });
  const port = gw.port;
  cleanup.defer(() => gw.close());
  const password = "fixture test password 123";
  const activate = async token => {
    const pre = await httpJson(port, "GET", "/api/v1/auth/web-csrf");
    const result = await httpJson(port, "POST", "/api/v1/auth/activate", { token, password }, {
      Origin: ORIGIN, Cookie: pre.headers["set-cookie"][0].split(";")[0], "X-CSRF-Token": pre.json.csrf,
    });
    assert.equal(result.status, 200, result.text);
  };
  await activate(token);
  const admin = await loginAdminWeb(port, "admin", password);
  const ownerInvite = await httpJson(port, "POST", "/api/v1/admin/users", {
    operationId: platformId("op_"), username: "owner", displayName: "Owner", role: "user",
  }, admin.headers);
  assert.equal(ownerInvite.status, 201, ownerInvite.text);
  await activate(ownerInvite.json.token);
  const owner = await registerAndApprovePhone(port, admin, "owner", password);
  const outsider = await registerAndApprovePhone(port, admin, "admin", password);

  let promptStarted;
  const promptEntered = new Promise(resolve => { promptStarted = resolve; });
  let releasePrompt;
  const heldPrompt = new Promise(resolve => { releasePrompt = resolve; });
  const bridgeOptions = { origin: ORIGIN, gatewayPort: port, platformId: platformIdForTest };
  const intended = await startDshBridgeFixture(t, { ...bridgeOptions, title: "Office", startOffline: true });
  const personal = 'bot_dsh_personal';
  const spare = await startDshBridgeFixture(t, { ...bridgeOptions, title: "Spare", tailnetIp: "100.64.1.3", onPrompt: async () => {
    if (spare.calls.prompt.length === 3) {
      promptStarted();
      await heldPrompt;
    }
  } });
  const privateHost = await startDshBridgeFixture(t, { ...bridgeOptions, title: "Private", tailnetIp: "100.64.1.4" });
  for (const bridge of [intended, spare, privateHost]) {
    const control = (body) => httpJson(port, "POST", "/api/v1/admin/control-operations", {
      operationId: platformId("op_"), ...body,
    }, admin.headers);
    const approved = await control({ type: "instance.approval.set", expectedRevision: 0, payload: { hostId: bridge.hostId, approved: true } });
    assert.equal(approved.status, 200, approved.text);
    const claimed = await control({ type: "fixed-owner.claim", expectedRevision: 1, hostId: bridge.hostId,
      domainId: bridge.domainId, ownerAccountId: owner.accountId, consent: wholeDomainConsent });
    assert.equal(claimed.status, 202, claimed.text);
    await bridge.plane.pollOnce(0);
    await bridge.plane.pollOnce(0);
    const member = await control({ type: "instance.member.set", expectedRevision: bridge.plane.authority.current.policyRevision,
      payload: { hostId: bridge.hostId, accountId: owner.accountId, status: "enabled" } });
    assert.equal(member.status, 202, member.text);
    await bridge.plane.pollOnce(0);
    await bridge.plane.pollOnce(0);
  }

  const nodeKeyPair = generateBotEd25519KeyPair();
  const nodeId = `bn_${"b".repeat(32)}`;
  const modelId = "fixture/dispatch";
  const requests = [];
  const tools = [];
  let scheduledCalls = 0;
  let serial = 0;
  const usage = { inputTokens: 4, outputTokens: 4, totalTokens: 8 };
  const model = { specificationVersion: "v2", provider: "fixture", modelId: "dispatch", supportedUrls: {},
    async doGenerate(options) {
      scheduledCalls++;
      tools.push({ scheduled: true, names: options.tools?.map(tool => tool.name) ?? [] });
      return { content: [{ type: "text", text: "Daily check complete." }], finishReason: "stop", usage, warnings: [] };
    },
    async doStream(options) {
      const names = options.tools?.map(tool => tool.name) ?? [];
      tools.push({ scheduled: false, names });
      const lastTool = options.prompt.at(-1)?.role === "tool";
      const personalContinuation = lastTool && requests.length > 0
        && (requests[0]?.tool === personal || typeof requests[0] === 'function');
      const step = personalContinuation ? requests.shift() : lastTool ? null : requests.shift();
      const call = typeof step === 'function' ? step(options.prompt.at(-1)?.content?.[0]?.output?.value) : step;
      const chunks = call ? [{ type: "tool-call", toolName: call.tool, toolCallId: `dsh_${++serial}`, input: JSON.stringify(call.args) }]
        : [{ type: "text-start", id: "text" }, { type: "text-delta", id: "text", delta: "DSH step checked." }, { type: "text-end", id: "text" }];
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.enqueue({ type: "finish", finishReason: call ? "tool-calls" : "stop", usage });
        controller.close();
      } }) };
    },
  };
  let proxyClosed = 0;
  const dialer = (target, signal) => openDirectDshSocket(target, signal, {
    connectTls: options => {
      // The signed dial address on the wire is Tailnet. Use loopback as the test socket only.
      assert.match(options.host, /^100\.64\.1\.[234]$/);
      const socket = connectTls({ ...options, host: "127.0.0.1" });
      socket.on("close", () => proxyClosed++);
      return socket;
    },
  });
  const runtime = createBotRuntimeServer({ config: { nodeId, platformId: platformIdForTest, platformOrigin: ORIGIN,
    dataDir: join(root, "runtime"), publicEndpoint: "wss://bots.dispatch.example.com/bot/v1", models: [{ id: modelId }],
    privateChat: { records: false },
    dshDispatch: { enabled: true, mode: "direct", personalQueue: true }, systemPrompt: "Coordinate approved development tasks." }, nodeKeyPair,
    modelResolver: () => model, dshDialer: dialer, schedulerTickIntervalMs: 100,
    platformSync: { enabled: true, gatewayLoopbackUrl: `http://127.0.0.1:${port}`, pollWaitMs: 250, initialRetryMs: 50, maxRetryMs: 200 },
  });
  const listening = await runtime.start();
  cleanup.defer(() => { releasePrompt(); return runtime.stop(); });
  const nodeRecord = async () => (await httpJson(port, "GET", "/api/v1/admin/bot-nodes", undefined, admin.headers)).json.find(n => n.nodeId === nodeId);
  await waitUntil(async () => (await nodeRecord())?.approval === "pending");
  const approvedNode = await httpJson(port, "POST", "/api/v1/admin/bot-operations", {
    type: "bot.node.approval.set", operationId: platformId("op_"), nodeId, approved: true, expectedRevision: 0,
  }, admin.headers);
  assert.equal(approvedNode.status, 202, approvedNode.text);
  await waitUntil(async () => (await nodeRecord())?.capabilities?.dshDispatch === true);
  const setPolicy = accountId => httpJson(port, "POST", `/api/v1/admin/bot-accounts/${accountId}`, {
    nodeId, status: "enabled", canCreate: true, limit: 2, expectedRevision: 0,
    permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, dshDispatch: true }, allowedModels: [modelId], defaultModel: modelId,
    quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
  }, admin.headers);
  for (const account of [owner, outsider]) {
    const result = await setPolicy(account.accountId);
    assert.equal(result.status, 200, result.text);
  }
  const accountPolicy = account => runtime.admission.getSignedPolicyEnvelope()?.payload.accountPolicies.find(a => a.accountId === account.accountId);
  await waitUntil(() => accountPolicy(owner)?.permissions.dshDispatch === true && accountPolicy(outsider)?.status === "enabled");
  assert.equal(accountPolicy(outsider).permissions.dshDispatch, undefined);
  const setGrant = (account, bridge, enabled, expectedRevision) => appCall(port, "POST", PLATFORM_APP_BOT_DSH_GRANTS_PATH, {
    ...account, body: { nodeId, hostId: bridge.hostId, registrationId: account.registrationId, enabled, expectedRevision },
  });
  assert.equal((await appCall(port, "GET", PLATFORM_APP_BOT_DSH_HOSTS_PATH, outsider)).json.hosts.length, 0);
  assert.equal((await setGrant(outsider, spare, true, 0)).status, 403, "administrator cannot grant another owner's host");
  for (const bridge of [intended, spare]) {
    const granted = await setGrant(owner, bridge, true, 0);
    assert.equal(granted.status, 200, granted.text);
    await bridge.plane.pollOnce(0);
    await bridge.plane.pollOnce(0);
  }
  await waitUntil(() => accountPolicy(owner)?.dshHosts?.length === 2);
  const connect = async (account, caps) => {
    const create = await appCall(port, "POST", PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, { ...account,
      body: { operationId: platformId("op_"), type: "create", displayName: "Dispatch Agent", avatar: "star:teal" } });
    assert.equal(create.status, 200, create.text);
    const botId = create.json.botId;
    await waitUntil(async () => (await appCall(port, "GET", PLATFORM_APP_PERSONAL_BOTS_PATH, account)).json.bots?.some(bot => bot.botId === botId && bot.state === "ready"));
    const result = await appCall(port, "POST", PLATFORM_BOT_CONNECT_PATH, { ...account, body: { nodeId, botId, registrationId: account.registrationId } });
    assert.equal(result.status, 200, result.text);
    const client = createWsClient(listening.url);
    cleanup.defer(() => client.close());
    await client.waitOpen();
    const accepted = await client.handshake(new BotAppHandshakeClient({ binding: result.json.binding, lease: result.json.lease,
      deviceKeyPair: account.deviceKeyPair, time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }) }), caps);
    assert.equal(accepted.t, "bot/accepted", JSON.stringify(accepted));
    return { client, context: accepted.context, botId };
  };
  const caps = [BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_SCHEDULES, BOT_CAP_PERSONAL];
  const { client, botId: ownerBotId, context: ownerContext } = await connect(owner, caps);
  assert.equal(ownerContext.dshDispatch, true);
  const other = await connect(outsider, caps);
  assert.equal(other.context.dshDispatch, undefined);
  assert.equal((await other.client.rpc("bot/dsh/connection", { action: "list" })).error.code, "permission/denied");
  const initial = await client.rpc("bot/dsh/connection", { action: "list" });
  assert.equal(initial.ok, true, JSON.stringify(initial));
  assert.equal(initial.value.botEnabled, false);
  assert.deepEqual(initial.value.hosts, [], "disabled Bot does not probe any hosts");
  assert.equal(JSON.stringify(initial).includes(privateHost.hostId), false);
  assert.equal(JSON.stringify(initial).includes(spare.botEndpoint), false);
  const enabled = await client.rpc("bot/dsh/connection", { action: "toggle", botEnabled: true });
  assert.equal(enabled.value.botEnabled, true);
  assert.deepEqual(Object.fromEntries(enabled.value.hosts.map(host => [host.hostId, host.online])), { [intended.hostId]: false, [spare.hostId]: true });

  async function sendTool(requestId, tool, args) {
    requests.push({ tool, args });
    const text = args.action === "create_and_send"
      ? `请用普通派发新建 DSH 会话并运行测试，主机 ${args.hostId}，workspaceId=${args.workspaceId}`
      : `请用普通派发继续指定的 DSH 会话，主机 ${args.hostId}，sessionId=${args.sessionId}`;
    const sent = await client.rpc("bot/turn/send", { requestId, text });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    return sent.value.turnId;
  }
  const terminal = turnId => client.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === turnId);
  const card = turnId => client.waitForFrame(frame => frame.t === "bot/confirm/request" && frame.turnId === turnId).then(frame => frame.confirmation);
  const approve = (confirmation, digest = confirmation.argsDigest) => client.rpc("bot/confirm/respond", {
    confirmId: confirmation.confirmId, toolCallId: confirmation.toolCallId, turnId: confirmation.turnId,
    argsDigest: digest, decision: { approved: true },
  });
  const args = { action: "create_and_send", hostId: intended.hostId, workspaceId: intended.workspaceId, instruction: "Run the project unit tests." };
  const offlineTurn = await sendTool("dsh_office", "bot_dsh_dispatch", args);
  await terminal(offlineTurn);
  assert.equal(runtime.ledger.listPendingConfirmations(ownerBotId, owner.accountId, Date.now()).length, 0,
    "an offline host never yields a confirmation card");
  assert.deepEqual(spare.calls.create, []);
  const fallbackTurn = await sendTool("dsh_spare", "bot_dsh_dispatch", { ...args, hostId: spare.hostId, workspaceId: spare.workspaceId });
  const confirmation = await card(fallbackTurn);
  assert.equal(confirmation.argsPreview.hostId, spare.hostId);
  assert.equal(confirmation.argsPreview.hostName, "Spare");
  assert.equal(confirmation.argsPreview.workspaceName, "Spare workspace");
  assert.equal(confirmation.argsPreview.instruction, args.instruction);
  assert.equal(confirmation.allowTurnGrant, undefined);
  assert.deepEqual(spare.calls.prompt, []);
  assert.equal((await approve(confirmation, "0".repeat(64))).error.code, "confirm/mismatch");
  assert.equal((await approve(confirmation)).ok, true);
  assert.equal((await approve(confirmation)).error.code, "confirm/already-consumed");
  const result = await terminal(fallbackTurn);
  assert.deepEqual(result.dshDispatches, [{ hostId: spare.hostId, hostName: "Spare", sessionId: "fixture-created-1", workspaceName: "Spare workspace" }]);
  assert.equal(spare.calls.create.length, 1);
  assert.equal(spare.calls.prompt.length, 1);
  assert.deepEqual(intended.calls.prompt, []);
  assert.deepEqual(privateHost.calls.prompt, []);
  assert.ok(tools.find(call => call.names.includes("bot_dsh_read")));

  assert.equal(ownerContext.personal, true);
  const disablePersonal = spare.enablePersonal({ accountId: owner.accountId, nodeId, botId: ownerBotId,
    grantEpoch: accountPolicy(owner).dshHosts.find(h => h.hostId === spare.hostId).grantEpoch });
  const target = { hostId: spare.hostId, workspaceId: spare.workspaceId };
  const text = `继续 Project 5.3 会话，检查测试结果。主机 ${spare.hostId}，workspaceId=${spare.workspaceId}`;

  requests.push({ tool: 'bot_dsh_read', args: { action: 'list_hosts' } },
    { tool: personal, args: { action: 'inspect', hostId: spare.hostId } },
    { tool: personal, args: { action: 'sessions', ...target } },
    result => {
      const page = typeof result === 'string' ? JSON.parse(result) : result;
      assert.equal(page.hasMore, false);
      assert.deepEqual(page.requestedVersions, ['5.3']);
      const index = page.sessions.findIndex(s => s.title === 'Project 5.3');
      assert.ok(index >= 50, `Expected a match beyond the first page, got ${index}`);
      return { tool: personal, args: { action: 'route', ...target, sessionId: page.sessions[index].sessionId, choice: 'only_match' } };
    });
  const routed = await client.rpc('bot/turn/send', { requestId: 'personal_route', text });
  assert.equal(routed.ok, true);
  const receipt = await terminal(routed.value.turnId);
  assert.equal(receipt.dshDispatches?.[0]?.sessionId, spare.sessionId, JSON.stringify(receipt));
  await waitUntil(async () => {
    const view = await client.rpc('bot/personal', { action: 'list', hostId: spare.hostId, sessionId: spare.sessionId });
    return view.value?.state === 'completed' && view.value.items.length === 0;
  }, 8000, 'Bridge traced the exact input through turn/end');
  assert.equal(spare.calls.prompt.length, 2);
  assert.equal(spare.calls.prompt[1].sessionId, spare.sessionId);
  assert.deepEqual(spare.calls.prompt[1].content, [{ type: 'text', text }]);
  disablePersonal();

  const again = await sendTool("dsh_revoke", "bot_dsh_dispatch", { action: "send_to_session", hostId: spare.hostId,
    sessionId: "fixture-created-1", instruction: "Summarize the unit test results." });
  assert.equal((await approve(await card(again))).ok, true);
  await promptEntered;
  const beforeRevoke = Date.now();
  const closures = proxyClosed;
  assert.equal((await setGrant(owner, spare, false, 1)).status, 200);
  await spare.plane.pollOnce(0);
  await waitUntil(() => proxyClosed > closures, 3_000, "DSH socket revoked during a request");
  assert.ok(Date.now() - beforeRevoke <= 30_000);
  releasePrompt();
  const interrupted = await terminal(again);
  assert.equal(interrupted.dshDispatches, undefined);
  await waitUntil(() => !accountPolicy(owner)?.dshHosts?.some(host => host.hostId === spare.hostId));
  const current = await client.rpc("bot/dsh/connection", { action: "list" });
  assert.deepEqual(current.value.hosts.map(host => host.hostId), [intended.hostId]);
  assert.equal(JSON.stringify((await client.rpc("bot/history")).value).includes('"dshDispatches"'), false);
});

test("two independent Gateway accounts share chat without sharing private data, tools, models or quotas", { timeout: 50_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "cetus-shared-group-e2e-"));
  const dbPath = join(root, "gateway", "platform.sqlite");
  const witnessPath = join(root, "witness", "platform.sqlite");
  const store = new PlatformStore({ dbPath, witnessPath, origin: ORIGIN, initialize: true });
  const platform = store.issuer;
  const signingKey = pemPrivate(generateKeyPairSync("ed25519"));
  new PlatformSigning(store, signingKey).initialize();
  const auth = new PlatformAuth(store);
  const { token } = auth.bootstrap("admin", "Administrator");
  store.close();
  const gw = await startPlatform({ dbPath, witnessPath, origin: ORIGIN, port: 0, signingKey });
  let runtime;
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.close();
    await runtime?.stop();
    await gw.close();
    await removeEngineFixtureDir(root);
  });
  const port = gw.port;
  const password = "shared group fixture password 123";
  const activate = async activationToken => {
    const pre = await httpJson(port, "GET", "/api/v1/auth/web-csrf");
    const result = await httpJson(port, "POST", "/api/v1/auth/activate", { token: activationToken, password }, {
      Origin: ORIGIN, Cookie: pre.headers["set-cookie"][0].split(";")[0], "X-CSRF-Token": pre.json.csrf,
    });
    assert.equal(result.status, 200, result.text);
  };
  await activate(token);
  const admin = await loginAdminWeb(port, "admin", password);
  async function createAccount(username, displayName) {
    const result = await httpJson(port, "POST", "/api/v1/admin/users", {
      operationId: platformId("op_"), username, displayName, role: "user",
    }, admin.headers);
    assert.equal(result.status, 201, result.text);
    await activate(result.json.token);
    return registerAndApprovePhone(port, admin, username, password);
  }
  const owner = await createAccount("owner", "Quinn Owner");
  const member = await createAccount("member", "Robin Member");
  const dataDir = join(root, "runtime");
  const publicDir = join(root, "skills");
  mkdirSync(publicDir);
  writeFileSync(join(publicDir, "public-checklist.md"), "---\nname: Public Checklist\ndescription: Public Checklist Marker\n---\nPublic guidance");
  writeFileSync(join(publicDir, "private-dependent.md"), "---\nname: Connector Skill Marker\nrequiredConnectors: [gitlab]\n---\nConnector-only guidance");
  const ownerModel = "fixture/advanced";
  const memberModel = "fixture/basic";
  const nodeId = `bn_${"4".repeat(32)}`;
  const calls = [];
  const usage = { inputTokens: 4, outputTokens: 4, totalTokens: 8 };
  let holdNext = false;
  let heldSignal;
  let clockOffset = 0;
  runtime = createBotRuntimeServer({ getTime: () => ({ now: Date.now() + clockOffset, lastTrustedNow: 0, trusted: true }),
    config: { nodeId, platformId: platform, platformOrigin: ORIGIN, dataDir,
    publicEndpoint: "wss://shared-bots.example.com/bot/v1", models: [{ id: ownerModel }, { id: memberModel }],
    systemPrompt: "Node Private Baseline Marker", skills: { publicDir },
  }, nodeKeyPair: generateBotEd25519KeyPair(),
  defaultSearch: { backend: async () => [], fetchReader: { async read() { throw new Error("unexpected web read"); } } },
  modelResolver: modelId => ({ specificationVersion: "v2", provider: "fixture", modelId, supportedUrls: {},
    async doStream(options) {
      calls.push({ modelId, prompt: options.prompt, tools: options.tools?.map(tool => tool.name) ?? [] });
      const hold = holdNext;
      holdNext = false;
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "text-start", id: "reply" });
        controller.enqueue({ type: "text-delta", id: "reply", delta: "Shared reply" });
        if (hold) {
          heldSignal = options.abortSignal;
          options.abortSignal.addEventListener("abort", () => controller.close(), { once: true });
          return;
        }
        controller.enqueue({ type: "text-end", id: "reply" });
        controller.enqueue({ type: "finish", finishReason: "stop", usage });
        controller.close();
      } }) };
    },
  }),
  platformSync: { enabled: true, gatewayLoopbackUrl: `http://127.0.0.1:${port}`, pollWaitMs: 200, initialRetryMs: 50, maxRetryMs: 200 } });
  const listening = await runtime.start();
  const node = async () => (await httpJson(port, "GET", "/api/v1/admin/bot-nodes", undefined, admin.headers)).json.find(n => n.nodeId === nodeId);
  await waitUntil(async () => (await node())?.approval === "pending");
  const approval = await httpJson(port, "POST", "/api/v1/admin/bot-operations", {
    type: "bot.node.approval.set", operationId: platformId("op_"), nodeId, approved: true, expectedRevision: 0,
  }, admin.headers);
  assert.equal(approval.status, 202, approval.text);
  await waitUntil(async () => (await node())?.capabilities?.multiUserGroups === true);
  const setAccount = (account, body) => httpJson(port, "POST", `/api/v1/admin/bot-accounts/${account.accountId}`,
    { nodeId, status: "enabled", ...body }, admin.headers);
  const memberPolicy = { canCreate: false, limit: 1, permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, search: false, multiUserGroups: true },
    allowedModels: [memberModel], defaultModel: memberModel, quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTurns: 5 } };
  const ownerPolicy = { canCreate: true, limit: 2, permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS,
    search: true, browser: true, connectors: true, enterpriseConnectors: true, intranetConnectors: true, multiUserGroups: true },
    allowedModels: [ownerModel], defaultModel: ownerModel, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS };
  for (const [account, policy] of [[owner, ownerPolicy], [member, memberPolicy]]) {
    const result = await setAccount(account, { ...policy, expectedRevision: 0 });
    assert.equal(result.status, 200, result.text);
  }
  const signedPolicy = () => runtime.admission.getSignedPolicyEnvelope()?.payload;
  await waitUntil(() => signedPolicy()?.accountPolicies.filter(account => account.permissions.multiUserGroups).length === 2);
  const createBot = await appCall(port, "POST", PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, { ...owner,
    body: { operationId: platformId("op_"), type: "create", displayName: "Shared Speaker", avatar: "star:teal" } });
  assert.equal(createBot.status, 200, createBot.text);
  const { botId } = createBot.json;
  await waitUntil(async () => (await appCall(port, "GET", PLATFORM_APP_PERSONAL_BOTS_PATH, owner)).json.bots?.some(bot => bot.botId === botId && bot.state === "ready"));
  runtime.ledger.setPersonalSettingsProfile(botId, owner.accountId, { expectedRevision: 1,
    instructions: "Owner Private Instructions Marker", personaPreset: "concise", memoryEnabled: true, inheritAccountMemory: true });
  for (const [scope, content] of [["account", "Owner L1 Marker"], ["bot", "Owner L2 Marker"]]) {
    runtime.ledger.memories.upsert({ scope, accountId: owner.accountId, botId, category: "preference",
      content, pinned: true, source: "explicit", actor: "user" });
  }
  runtime.ledger.setUserModel(botId, owner.accountId, ownerModel, [ownerModel]);
  const privateRead = () => assert.fail("shared execution read a private store");
  runtime.ledger.getPersonalSettingsProfile = privateRead;
  runtime.ledger.memories.selectForPrompt = privateRead;
  runtime.ledger.skills.listByAccount = privateRead;
  runtime.ledger.skills.getBySlug = privateRead;
  const groupCall = (account, suffix, body) => appCall(port, body ? "POST" : "GET", `${PLATFORM_APP_BOT_GROUPS_PATH}${suffix}`,
    { ...account, ...(body ? { body: { ...body, registrationId: account.registrationId } } : {}) });
  const mustSucceed = result => {
    assert.ok(result.status >= 200 && result.status < 300, result.text);
    return result.json;
  };
  let { group } = mustSucceed(await groupCall(owner, "", { nodeId, title: "Collaboration fixture", botIds: [botId] }));
  let { groupId } = group;
  const issueInvite = async () => {
    const result = mustSucceed(await groupCall(owner, "/invites", { action: "create", groupId, expectedRevision: group.revision, maxUses: 4 }));
    group = { ...group, revision: result.revision };
    return result.token;
  };
  const joinGroup = async invite => {
    const joined = mustSucceed(await groupCall(member, "/join", { token: invite }));
    group = joined.group;
    const memberEpoch = group.members.find(row => row.accountId === member.accountId)?.memberEpoch;
    await waitUntil(() => signedPolicy()?.sharedGroups?.find(row => row.groupId === groupId)?.members
      .some(row => row.accountId === member.accountId && row.memberEpoch === memberEpoch));
  };
  const groupCaps = [BOT_CAP_CORE, BOT_CAP_GROUPS, BOT_CAP_MULTI_USER_GROUPS, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_DSH_DISPATCH];
  const connect = async (account, connectResult) => {
    const client = createWsClient(listening.url);
    sockets.push(client);
    await client.waitOpen();
    const reply = await client.handshake(new BotAppHandshakeClient({ binding: connectResult.binding, lease: connectResult.lease,
      deviceKeyPair: account.deviceKeyPair, time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }) }), groupCaps);
    return { client, reply };
  };
  const mint = account => appCall(port, "POST", PLATFORM_BOT_GROUP_CONNECT_PATH, { ...account, body: { groupId, registrationId: account.registrationId } });
  const connectGroup = async account => {
    let issued;
    await waitUntil(async () => (issued = await mint(account)).status === 200);
    const { client, reply } = await connect(account, issued.json);
    assert.equal(reply.t, "bot/accepted", JSON.stringify(reply));
    assert.equal(reply.context.botId, BOT_SHARED_GROUP_ANCHOR);
    assert.equal(reply.context.multiUserGroups, true);
    assert.deepEqual(reply.context.negotiatedCaps, [BOT_CAP_CORE, BOT_CAP_GROUPS, BOT_CAP_MULTI_USER_GROUPS]);
    return { client, issued: issued.json };
  };
  assert.equal((await mint(member)).status, 403);
  const invite = await issueInvite();
  await joinGroup(invite);
  assert.equal(mustSucceed(await groupCall(member, "")).groups[0].members.find(row => row.accountId === member.accountId).displayName, "Robin Member");
  const A = (await connectGroup(owner)).client;
  let B = await connectGroup(member);
  const rpc = async (client, method, args = {}) => {
    const result = await client.rpc(`bot/group/${method}`, { groupId, ...args });
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.value;
  };
  const detail = await rpc(B.client, "get");
  assert.equal(detail.group.routingMode, "mention_only");
  for (const [method, args] of [["bot/history", {}], ["bot/memory/list", { scope: "account" }],
    ["bot/memory/list", { scope: "bot" }], ["bot/personal/settings/get", {}], ["bot/skill/list", {}],
    ["bot/dsh/connection", { action: "list" }], ["bot/google/connection", { action: "view" }],
    ["bot/cli/connection", { action: "view", connector: "github" }], ["bot/mcp/connection", { action: "list" }],
    ["bot/mail/connection", { action: "view", provider: "qq" }], ["bot/computer/status", {}],
    ["bot/gitlab/connection", { action: "list" }], ["bot/cteam/connection", { action: "view" }],
    ["bot/obsidian/connection", { action: "view" }], ["bot/group/update", { groupId, expectedRevision: detail.group.revision, routingMode: "all" }],
    ["bot/group/clear", { groupId }], ["bot/group/delete", { groupId }]]) {
    const denied = await B.client.rpc(method, args);
    assert.equal(denied.error?.code, "group/forbidden", JSON.stringify({ method, denied }));
  }
  const forged = await B.client.rpc("bot/group/history", { groupId: "grp_foreign" });
  assert.equal(forged.error?.code, "group/not-found");
  const locked = await rpc(A, "memory/upsert", { content: "Group Locked Marker", locked: true, pinned: true });
  const shared = await rpc(B.client, "memory/upsert", { content: "Group Working Marker", pinned: true });
  assert.equal((await B.client.rpc("bot/group/memory/delete", { groupId, memoryId: locked.item.memoryId })).ok, false);
  assert.equal((await rpc(B.client, "memory/list")).items.some(item => item.memoryId === shared.item.memoryId), true);
  const human = await rpc(B.client, "turn/send", { requestId: "plain", text: "Human-only greeting" });
  const packet = await A.waitForFrame(frame => frame.t === "bot/group/message/created");
  assert.equal(packet.message.senderId, member.accountId);
  assert.equal(packet.message.senderName, "Robin Member");
  assert.equal(packet.message.text, "Human-only greeting");
  assert.equal((await rpc(B.client, "turn/send", { requestId: "plain", text: "Human-only greeting" })).message.messageId, human.message.messageId);
  assert.equal(calls.length, 0);
  assert.equal(runtime.ledger.getAccountDailyUsage(member.accountId).turnsCount, 0);
  const turn = await rpc(B.client, "turn/send", { requestId: "assistant", text: "Please summarize our plans", mentions: [botId] });
  const seen = ["chain/started", "turn/started", "turn/delta", "turn/terminal", "chain/terminal"];
  for (const viewer of [A, B.client]) {
    for (const type of seen) {
      const event = await viewer.waitForFrame(frame => frame.chainId === turn.chainId && frame.t === `bot/group/${type}`);
      if (type === "turn/started") assert.equal(event.model, memberModel);
      if (type.endsWith("terminal")) assert.equal(event.status, "completed", JSON.stringify(event));
    }
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].modelId, memberModel);
  assert.deepEqual(calls[0].tools, ["bot_skill_read"]);
  const prompt = JSON.stringify(calls[0].prompt);
  assert.match(prompt, /Shared Speaker/);
  assert.match(prompt, /Group Working Marker/);
  assert.match(prompt, /Human-only greeting/);
  assert.match(prompt, /Public Checklist Marker/);
  assert.doesNotMatch(prompt, /Owner Private Instructions Marker|Owner L[12] Marker|Connector Skill Marker|Node Private Baseline Marker/);
  assert.equal(runtime.ledger.getAccountDailyUsage(owner.accountId).turnsCount, 0);
  assert.equal(runtime.ledger.getAccountDailyUsage(owner.accountId).tokensUsed, 0);
  assert.equal(runtime.ledger.getAccountDailyUsage(member.accountId).turnsCount, 1);
  assert.equal(runtime.ledger.getAccountDailyUsage(member.accountId).tokensUsed, 8);
  assert.equal(runtime.ledger.getAccountDailyUsage(member.accountId).searchCalls, 0);

  const holdChain = async (viewer, requestId) => {
    heldSignal = undefined;
    holdNext = true;
    const started = await rpc(viewer, "turn/send", { requestId, text: "Keep this response open", mentions: [botId] });
    await viewer.waitForFrame(frame => frame.t === "bot/group/turn/delta" && frame.chainId === started.chainId);
    assert.ok(heldSignal && !heldSignal.aborted);
    return started.chainId;
  };
  const awaitRetire = async viewer => {
    await viewer.waitForFrame(frame => frame.t === "bot/group/changed" && frame.change === "deleted", 4_000);
    assert.equal((await viewer.waitClose()).code, 1008);
  };
  const assertOldLeaseDenied = async (account, issued) => {
    const { reply } = await connect(account, issued);
    assert.equal(reply.t, "bot/rejected", JSON.stringify(reply));
    assert.equal(reply.code, "permission/denied");
  };
  const leftChain = await holdChain(B.client, "leave_while_streaming");
  const startedLeaveAt = Date.now();
  mustSucceed(await groupCall(member, "/leave", { groupId, expectedRevision: group.revision }));
  await awaitRetire(B.client);
  assert.ok(Date.now() - startedLeaveAt < 4000);
  assert.equal(heldSignal.aborted, true);
  const stopped = await A.waitForFrame(frame => frame.t === "bot/group/chain/terminal" && frame.chainId === leftChain);
  assert.notEqual(stopped.status, "completed");
  assert.equal((await mint(member)).status, 403);
  await assertOldLeaseDenied(member, B.issued);
  await joinGroup(invite);
  await assertOldLeaseDenied(member, B.issued);
  B = await connectGroup(member);
  const ownerChain = await holdChain(A, "owner_stream");
  const forbiddenCancel = await B.client.rpc("bot/group/turn/cancel", { groupId, chainId: ownerChain });
  assert.ok(forbiddenCancel.ok === false || forbiddenCancel.value.cancelled === false);
  assert.equal(heldSignal.aborted, false);
  assert.equal((await rpc(A, "turn/cancel", { chainId: ownerChain })).cancelled, true);
  await A.waitForFrame(frame => frame.t === "bot/group/chain/terminal" && frame.chainId === ownerChain);
  await holdChain(B.client, "remove_while_streaming");
  ({ group } = mustSucceed(await groupCall(owner, "/members/remove", { groupId, accountId: member.accountId, expectedRevision: group.revision })));
  await awaitRetire(B.client);
  assert.equal(heldSignal.aborted, true);
  await assertOldLeaseDenied(member, B.issued);
  await joinGroup(await issueInvite());
  B = await connectGroup(member);
  await holdChain(B.client, "dissolve_while_streaming");
  mustSucceed(await groupCall(owner, "/dissolve", { groupId, expectedRevision: group.revision }));
  await Promise.all([awaitRetire(A), awaitRetire(B.client)]);
  assert.equal(heldSignal.aborted, true);
  assert.equal(runtime.ledger.groups.getGroup(groupId), null);
  assert.equal(runtime.ledger.groups.listMessages(groupId, {}).items.length, 0);
  assert.equal(runtime.ledger.groups.getSummary(groupId), null);
  assert.equal(runtime.ledger.groups.listMemories({ groupId }).items.length, 0);
  assert.equal((await mint(member)).status, 403);
  await assertOldLeaseDenied(member, B.issued);
  assert.equal(signedPolicy().sharedGroupsExpiresAt - signedPolicy().issuedAt, BOT_SHARED_GROUP_POLICY_TTL_MS);

  ({ group } = mustSucceed(await groupCall(owner, "", { nodeId, title: "Policy fixture", botIds: [botId] })));
  groupId = group.groupId;
  const policyInvite = await issueInvite();
  await joinGroup(policyInvite);
  const ownerNew = (await connectGroup(owner)).client;
  B = await connectGroup(member);
  mustSucceed(await setAccount(member, { ...memberPolicy, expectedRevision: 1, allowedModels: [], defaultModel: null }));
  await waitUntil(() => signedPolicy()?.accountPolicies.find(row => row.accountId === member.accountId)?.allowedModels.length === 0);
  B = await connectGroup(member);
  const callsBeforeNoModel = calls.length;
  const modelRejected = await rpc(B.client, "turn/send", { requestId: "no_model", text: "Use the owner's model", mentions: [botId] });
  const deniedModel = await B.client.waitForFrame(frame => frame.t === "bot/group/chain/terminal" && frame.chainId === modelRejected.chainId);
  assert.equal(deniedModel.error?.code, "turn/model-not-allowed");
  assert.equal(calls.length, callsBeforeNoModel);
  mustSucceed(await setAccount(member, { ...memberPolicy, expectedRevision: 2 }));
  await waitUntil(() => signedPolicy()?.accountPolicies.find(row => row.accountId === member.accountId)?.allowedModels.length === 1);
  await holdChain(B.client, "policy_revoked_while_streaming");
  mustSucceed(await setAccount(member, { ...memberPolicy, expectedRevision: 3, permissions: { ...memberPolicy.permissions, multiUserGroups: false } }));
  await awaitRetire(B.client);
  assert.equal(heldSignal.aborted, true);
  assert.equal((await mint(member)).status, 403);
  await assertOldLeaseDenied(member, B.issued);

  const retiringBotChain = await holdChain(ownerNew, "bot_disabled_while_streaming");
  assert.ok(calls.at(-1).tools.includes("bot_web_search"));
  assert.ok(calls.at(-1).tools.includes("bot_read_public_url"));
  const disableBot = await httpJson(port, "POST", `/admin/users/${owner.accountId}/personal-bots`, new URLSearchParams({
    csrf: admin.csrf, type: "disable", nodeId, botId, expectedRevision: "1", operationId: platformId("op_"),
  }).toString(), { ...admin.headers, "Content-Type": "application/x-www-form-urlencoded" });
  assert.equal(disableBot.status, 303, disableBot.text);
  await ownerNew.waitForFrame(frame => frame.t === "bot/group/chain/terminal" && frame.chainId === retiringBotChain);
  assert.equal(heldSignal.aborted, true);
  assert.equal((await rpc(ownerNew, "get")).members.length, 0);
  const beforeNoBotChat = calls.length;
  await rpc(ownerNew, "turn/send", { requestId: "after_bot_removal", text: "Human chat continues" });
  assert.equal(calls.length, beforeNoBotChat);
  assert.ok((await rpc(ownerNew, "history")).items.some(message => message.text === "Human chat continues"));

  // Keep the general node policy valid and advance only past the signed group deadline during a control outage.
  await runtime.platformSync.stop();
  const now = Date.now();
  const expiry = signedPolicy().sharedGroupsExpiresAt;
  assert.ok(expiry > now && expiry < signedPolicy().expiresAt);
  clockOffset = expiry - now + 1;
  await runtime.server.enforcePolicyNow();
  const outage = await ownerNew.waitForFrame(frame => frame.t === "bot/access/revoked");
  assert.equal(outage.reason, "policy_expired");
  assert.equal((await ownerNew.waitClose()).code, 1008);
  assert.equal(runtime.admission.isPolicyFresh(), true, "shared outage leaves the general signed policy valid");
});
