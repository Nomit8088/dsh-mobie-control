import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import {
  BOT_CAP_COMPUTER,
  BOT_CAP_CORE,
  BOT_CAP_SEARCH,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  botMainThreadId,
  computeBotBindingId,
  encodeBotFrame,
  isBotComputerSpkiPin,
  parseBotServerFrame,
} from "@dsh-mobile/protocol";
import {
  BotAppHandshakeClient,
  COMPUTER_INTERNAL_BRIDGE_PATH,
  ComputerBridgeServer,
  classifyComputerExecRisk,
  createBotRuntimeServer,
  evaluateComputerExecPrecheck,
  formatComputerToolProgressSummary,
  generateBotEd25519KeyPair,
  mountAdminComputerTools,
  nodeSha256Hex,
  projectUserBotDescriptor,
  resolveBotComputerConfig,
  sanitizeToolProgressText,
  signBotEnvelope,
  validateBotRuntimeConfig,
} from "../lib/index.js";
import {
  ControlStateMachine,
  ExecRunner,
  ReverseBridgeClient,
  SensitiveAppPolicy,
  StreamServer,
  decodeStreamVideoFrame,
  loadOrGenerateTlsMaterial,
} from "../../mac-computer-daemon/lib/index.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

const ADMIN_ACCOUNT_ID = `acc_${b64urlEncode(Buffer.alloc(16, 1))}`;
const OTHER_ACCOUNT_ID = `acc_${b64urlEncode(Buffer.alloc(16, 2))}`;
const STRONG_SECRET = b64urlEncode(randomBytes(32)); // 43-char 256-bit secret

/**
 * Generates a realistic ~150 KiB fake JPEG buffer with valid SOI/EOI markers
 * and unique marker bytes per frameSeq so we can verify zero SQLite persistence.
 */
function makeLargeFakeJpeg(frameSeq, targetBytes = 150_000) {
  const buf = Buffer.alloc(targetBytes, 0x41 + (frameSeq % 26));
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  const tag = Buffer.from(`UNIQUE_FRAME_PAYLOAD_${frameSeq}_END`);
  tag.copy(buf, 16);
  buf[buf.length - 2] = 0xff;
  buf[buf.length - 1] = 0xd9;
  return buf;
}

function makeFakeObserve(frameSeq, overrides = {}) {
  const jpeg = makeLargeFakeJpeg(frameSeq, overrides.targetBytes ?? 150_000);
  const jpegBase64 = jpeg.toString("base64");
  return {
    ok: true,
    frameSeq,
    timestampMs: Date.now(),
    width: overrides.width ?? 1280,
    height: overrides.height ?? 800,
    mimeType: "image/jpeg",
    byteLength: jpeg.length,
    jpegBase64,
    frontmostApp: overrides.frontmostApp ?? "Safari",
    botDisplayWindows: overrides.botDisplayWindows ?? [
      { app: "Safari", title: `Page ${frameSeq}`, x: 0, y: 24, width: 1280, height: 776 },
    ],
  };
}

function createWsTestClient(url) {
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
    const frame = parseBotServerFrame(raw.toString("utf8"));
    pushFrame(frame);
  });

  ws.on("close", (code, reason) => {
    closed = true;
    closeInfo = { code, reason: reason.toString("utf8") };
    for (const w of waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error(`WebSocket closed (${code}) while waiting for frame`));
    }
  });

  const openPromise = new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });

  let rpcSeq = 0;

  return {
    ws,
    waitOpen: () => openPromise,
    send: frame => ws.send(encodeBotFrame(frame)),
    waitForFrame(predicate, timeoutMs = 8_000) {
      const idx = queue.findIndex(predicate);
      if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
      if (closed) return Promise.reject(new Error(`WebSocket already closed (${closeInfo?.code})`));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const pos = waiters.findIndex(w => w.resolve === resolve);
          if (pos !== -1) waiters.splice(pos, 1);
          reject(new Error(`Timed out waiting for frame after ${timeoutMs}ms; queued=${JSON.stringify(queue.map(f => f.t))}`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    async rpc(method, args = {}) {
      const id = `rpc_${++rpcSeq}`;
      this.send({ t: "req", id, method, args });
      return this.waitForFrame(f => f.t === "res" && f.id === id);
    },
    async handshake(appClient, caps = [BOT_CAP_CORE, BOT_CAP_SEARCH, BOT_CAP_COMPUTER]) {
      this.send(appClient.createOffer(caps));
      const ch = await this.waitForFrame(f => f.t === "bot/challenge" || f.t === "bot/rejected");
      if (ch.t === "bot/rejected") return ch;
      const resp = appClient.respondToChallenge(ch);
      assert.equal(resp.ok, true);
      this.send(resp.hello);
      return this.waitForFrame(f => f.t === "bot/accepted" || f.t === "bot/rejected");
    },
    drainQueued: () => queue.splice(0),
    close() {
      if (!closed && ws.readyState === WebSocket.OPEN) ws.close();
      else if (!closed) ws.terminate();
    },
  };
}

function createScriptedModel(handler) {
  return {
    specificationVersion: "v2",
    provider: "computer-test-mock",
    modelId: "computer-test-model",
    supportedUrls: {},
    async doStream(options) {
      const stream = new ReadableStream({
        async start(controller) {
          try {
            await handler(controller, options);
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        },
      });
      return { stream };
    },
    async doGenerate() {
      return {
        finishReason: "stop",
        usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 },
        content: [{ type: "text", text: "ok" }],
        warnings: [],
      };
    },
  };
}

function emitTextTurn(controller, text, usage = { inputTokens: 100, outputTokens: 20, totalTokens: 120 }) {
  controller.enqueue({ type: "text-start", id: "t1" });
  controller.enqueue({ type: "text-delta", id: "t1", delta: text });
  controller.enqueue({ type: "text-end", id: "t1" });
  controller.enqueue({ type: "finish", finishReason: "stop", usage });
}

function emitToolCallTurn(controller, toolCallId, toolName, input, usage = { inputTokens: 100, outputTokens: 30, totalTokens: 130 }) {
  controller.enqueue({
    type: "tool-call",
    toolCallId,
    toolName,
    input: JSON.stringify(input),
  });
  controller.enqueue({ type: "finish", finishReason: "tool-calls", usage });
}

function createComputerHarness(modelHandler, {
  ownerAccountId = ADMIN_ACCOUNT_ID,
  computerEnabled = true,
  execEnabled = true,
  maxSteps = 30,
  maxImageHistorySteps = 3,
  maxDailyTokens = DEFAULT_BOT_ACCOUNT_QUOTAS.maxDailyTokens,
  adminComputerPerm = true,
  otherComputerPerm = true, // deliberately test runtime ownerAccountId hard-refusal even if policy has computer:true
  authToken = STRONG_SECRET,
  p2 = undefined,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-m2-computer-"));
  const baseNow = Date.now();
  let currentNow = baseNow;

  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const adminDeviceKey = generateBotEd25519KeyPair();
  const otherDeviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_cetus_m2";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const adminBotId = "bot_admin0123456789";
  const otherBotId = "bot_other0123456789";
  const adminRegId = `reg_${b64urlEncode(randomBytes(16))}`;
  const otherRegId = `reg_${b64urlEncode(randomBytes(16))}`;
  const adminDevId = "d_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const otherDevId = "d_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  const models = [
    {
      id: "openai/gpt-4.1-vision",
      displayName: "GPT-4.1 Vision",
      providerId: "openai",
      inputModalities: ["text", "image"],
    },
    {
      id: "deepseek/deepseek-reasoner-text",
      displayName: "Text Only",
      providerId: "deepseek",
      inputModalities: ["text"],
    },
  ];
  const allowedModels = models.map(m => m.id);

  const trust = botTrustState(platformId, gatewayKey.publicKeyB64Url, baseNow);
  let policyRevision = 1;
  const adminEpoch = { node: 1, account: 1, botGrant: 1, registration: 1 };
  const otherEpoch = { node: 1, account: 1, botGrant: 1, registration: 1 };

  const config = {
    nodeId,
    platformId,
    platformOrigin,
    dataDir: dir,
    listenHost: "127.0.0.1",
    listenPort: 0,
    models,
    ...(p2 ? { p2 } : {}),
    ...(computerEnabled
      ? {
          computer: {
            enabled: true,
            ownerAccountId,
            internalListenHost: "127.0.0.1",
            internalListenPort: 0,
            authToken,
            maxSteps,
            maxImageHistorySteps,
            execEnabled,
          },
        }
      : {}),
  };

  const runtime = createBotRuntimeServer({
    config,
    nodeKeyPair: nodeKey,
    getTime: () => ({ now: currentNow, lastTrustedNow: currentNow, trusted: true }),
    modelResolver: () => createScriptedModel(modelHandler),
    accessCheckIntervalMs: 60_000,
    confirmationTtlMs: 30_000,
  });

  runtime.ledger.advanceTrustedClock(baseNow, baseNow);
  runtime.ledger.saveTrustState(trust, currentNow);

  const registerPersonalBot = (botId, ownerId, displayName) => {
    const command = {
      schemaVersion: 1,
      platformId,
      nodeId,
      botId,
      ownerAccountId: ownerId,
      operationId: `op_${b64urlEncode(randomBytes(16))}`,
      revision: 1,
      issuedAt: currentNow,
      expiresAt: currentNow + 60_000,
      change: { type: "upsert", displayName, avatar: null },
    };
    const def = runtime.ledger.beginPersonalOperation(command, "fixture");
    runtime.engine.loadPersonalBot(def);
    const descriptor = projectUserBotDescriptor(def, allowedModels, ["core", "search"]);
    runtime.ledger.finishPersonalOperation({
      operationId: command.operationId,
      botId,
      revision: 1,
      status: "applied",
      descriptor,
      error: null,
    });
  };
  registerPersonalBot(adminBotId, ADMIN_ACCOUNT_ID, "Admin Mac Bot");
  registerPersonalBot(otherBotId, OTHER_ACCOUNT_ID, "Other User Bot");

  const signAndApplyPolicy = ({
    adminComputer = adminComputerPerm,
    otherComputer = otherComputerPerm,
    adminStatus = "enabled",
    adminRegStatus = "enabled",
    adminEpochOverride,
    extraAdminDevices = [],
    revokedLoginSessions = [],
  } = {}) => {
    const effAdminEpoch = adminEpochOverride ?? { ...adminEpoch };
    const signedPolicy = signBotEnvelope(
      {
        schemaVersion: 1,
        purpose: "bot-policy",
        issuer: platformId,
        audience: { kind: "bot-node", nodeId },
        kid: botKid(gatewayKey.publicKeyB64Url),
        payload: {
          schemaVersion: 1,
          nodeId,
          policyRevision: policyRevision++,
          nodeStatus: "enabled",
          nodeApproval: "approved",
          nodeEpoch: effAdminEpoch.node,
          issuedAt: currentNow,
          expiresAt: currentNow + 300_000,
          bots: [
            {
              botId: adminBotId,
              status: "enabled",
              definitionRevision: 1,
              allowedModels,
              capabilityPacks: ["core", "search"],
            },
            {
              botId: otherBotId,
              status: "enabled",
              definitionRevision: 1,
              allowedModels,
              capabilityPacks: ["core", "search"],
            },
          ],
          accountPolicies: [
            {
              accountId: ADMIN_ACCOUNT_ID,
              policyRevision: 1,
              status: adminStatus,
              allowedModels,
              defaultModel: allowedModels[0],
              permissions: {
                search: true,
                browser: false,
                schedules: true,
                connectors: false,
                ...(adminComputer ? { computer: true } : {}),
              },
              quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTokens },
            },
            {
              accountId: OTHER_ACCOUNT_ID,
              policyRevision: 1,
              status: "enabled",
              allowedModels,
              defaultModel: allowedModels[0],
              permissions: {
                search: true,
                browser: false,
                schedules: true,
                connectors: false,
                ...(otherComputer ? { computer: true } : {}),
              },
              quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTokens },
            },
          ],
          grants: [
            { botId: adminBotId, accountId: ADMIN_ACCOUNT_ID, role: "user", status: "enabled", grantEpoch: effAdminEpoch.botGrant },
            { botId: otherBotId, accountId: OTHER_ACCOUNT_ID, role: "user", status: "enabled", grantEpoch: otherEpoch.botGrant },
          ],
          subjectEpochs: [
            {
              nodeId,
              botId: adminBotId,
              accountId: ADMIN_ACCOUNT_ID,
              registrationId: adminRegId,
              deviceId: adminDevId,
              devicePublicKey: adminDeviceKey.publicKeyB64Url,
              deviceKeyFingerprint: adminDeviceKey.fingerprint,
              accountStatus: adminStatus === "enabled" ? "active" : "disabled",
              registrationStatus: adminRegStatus,
              registrationApproval: "approved",
              authEpoch: effAdminEpoch,
            },
            ...extraAdminDevices.map(device => ({
              nodeId, botId: adminBotId, accountId: ADMIN_ACCOUNT_ID,
              devicePublicKey: otherDeviceKey.publicKeyB64Url, deviceKeyFingerprint: otherDeviceKey.fingerprint,
              accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved", ...device,
            })),
            {
              nodeId,
              botId: otherBotId,
              accountId: OTHER_ACCOUNT_ID,
              registrationId: otherRegId,
              deviceId: otherDevId,
              devicePublicKey: otherDeviceKey.publicKeyB64Url,
              deviceKeyFingerprint: otherDeviceKey.fingerprint,
              accountStatus: "active",
              registrationStatus: "enabled",
              registrationApproval: "approved",
              authEpoch: { ...otherEpoch },
            },
          ],
          revokedLoginSessions,
        },
      },
      gatewayKey.privateKey,
    );
    return runtime.admission.applySignedPolicy(signedPolicy);
  };

  signAndApplyPolicy();

  const createAppClient = (which = "admin", loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`) => {
    const isAdmin = which === "admin";
    const botId = isAdmin ? adminBotId : otherBotId;
    const accountId = isAdmin ? ADMIN_ACCOUNT_ID : OTHER_ACCOUNT_ID;
    const registrationId = isAdmin ? adminRegId : otherRegId;
    const deviceId = isAdmin ? adminDevId : otherDevId;
    const devKey = isAdmin ? adminDeviceKey : otherDeviceKey;
    const epoch = isAdmin ? adminEpoch : otherEpoch;
    const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
    const bindingId = computeBotBindingId(
      {
        platformId,
        platformOrigin,
        nodeId,
        botId,
        accountId,
        registrationId,
        deviceId,
        deviceKeyFingerprint: devKey.fingerprint,
      },
      nodeSha256Hex,
    );
    const lease = signBotEnvelope(
      {
        schemaVersion: 1,
        purpose: "bot-lease",
        issuer: platformId,
        audience: { kind: "bot-node", nodeId },
        kid: botKid(gatewayKey.publicKeyB64Url),
        payload: {
          schemaVersion: 1,
          leaseId,
          nodeId,
          botId,
          accountId,
          registrationId,
          deviceId,
          loginSessionId,
          deviceKeyFingerprint: devKey.fingerprint,
          authEpoch: { ...epoch },
          policyRevision: 1,
          issuedAt: currentNow - 1_000,
          expiresAt: currentNow + 300_000,
          loginAbsoluteExpiresAt: currentNow + 3_600_000,
        },
      },
      gatewayKey.privateKey,
    );
    const binding = {
      schemaVersion: 1,
      bindingId,
      platformId,
      platformOrigin,
      nodeId,
      botId,
      accountId,
      registrationId,
      deviceId,
      deviceKeyFingerprint: devKey.fingerprint,
      nodePublicKey: nodeKey.publicKeyB64Url,
      nodeKeyFingerprint: nodeKey.fingerprint,
      transport: "public-wss",
      socketUrl: "wss://bots.example.com/bot/v1",
      tlsSpkiSha256B64: null,
      definitionRevision: 1,
      grantEpoch: 1,
      leaseId,
      expiresAt: currentNow + 300_000,
    };
    const appClient = new BotAppHandshakeClient({
      binding,
      lease,
      deviceKeyPair: devKey,
      time: () => ({ now: currentNow, lastTrustedNow: currentNow, trusted: true }),
    });
    return { appClient, botId, accountId, loginSessionId };
  };

  return {
    dir,
    runtime,
    adminBotId,
    otherBotId,
    adminRegId,
    adminDevId,
    adminEpoch,
    signAndApplyPolicy,
    createAppClient,
    advanceTime: ms => { currentNow += ms; },
    cleanup: async () => {
      await runtime.stop();
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** Lightweight mock daemon WS client speaking M1 wire protocol directly to ComputerBridgeServer. */
async function connectMockDaemon(bridgeUrl, authToken, onRpc, browserReady) {
  const receivedFrames = [];
  const ws = new WebSocket(bridgeUrl, {
    headers: {
      Authorization: `Bearer ${authToken}`,
      "X-Cetus-Computer-Protocol": "1",
    },
  });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  ws.on("message", async raw => {
    const msg = JSON.parse(raw.toString("utf8"));
    receivedFrames.push(msg);
    if (msg.t === "rpc") {
      try {
        const result = await onRpc(msg.method, msg.params ?? {});
        ws.send(JSON.stringify({ t: "rpc_result", id: msg.id, ok: true, result }));
      } catch (err) {
        ws.send(JSON.stringify({
          t: "rpc_result",
          id: msg.id,
          ok: false,
          error: {
            code: err?.code ?? "computer/unavailable",
            message: err?.message ?? String(err),
          },
        }));
      }
    }
  });
  ws.send(JSON.stringify({
    t: "hello",
    protocolVersion: 1,
    daemonId: "mcd_mock01",
    browserReady,
    hostName: "mac-mini-test",
    controlMode: "idle",
    state: {
      enabled: true,
      daemonOnline: true,
      displayReady: true,
      screenLocked: false,
      tccReady: true,
      execEnabled: true,
      controlMode: "idle",
      display: { width: 1280, height: 800 },
    },
  }));
  await delay(30);
  return {
    ws,
    receivedFrames,
    close: () => new Promise(resolve => {
      if (ws.readyState === WebSocket.CLOSED) return resolve();
      ws.once("close", resolve);
      ws.close();
    }),
  };
}

describe("M2 Mac mini computer control (config, bridge, isolation, vision loop, takeover, M1<->M2 e2e)", () => {
  test("config validation enforces loopback-only host, unprivileged non-conflicting port, ownerAccountId, and 256-bit secret", t => {
    const dir = mkdtempSync(join(tmpdir(), "cetus-m2-cfg-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const tokenFile = join(dir, "computer.token");
    writeFileSync(tokenFile, `${STRONG_SECRET}\n`, { mode: 0o600 });

    const base = {
      nodeId: "bn_0123456789abcdef0123456789abcdef",
      platformId: "plat_test",
      platformOrigin: "https://platform.example.com",
      dataDir: dir,
      listenPort: 8788,
    };

    // Valid with authTokenFile
    validateBotRuntimeConfig({
      ...base,
      computer: { enabled: true, ownerAccountId: ADMIN_ACCOUNT_ID, authTokenFile: tokenFile },
    });

    // Rejects non-loopback internalListenHost when allowContainerBind is omitted or false
    for (const host of ["0.0.0.0", "::", "100.102.47.126", "192.168.1.5", "example.com"]) {
      assert.throws(() =>
        validateBotRuntimeConfig({
          ...base,
          computer: { enabled: true, ownerAccountId: ADMIN_ACCOUNT_ID, internalListenHost: host, authToken: STRONG_SECRET },
        }),
      );
      assert.throws(() =>
        validateBotRuntimeConfig({
          ...base,
          computer: {
            enabled: true,
            ownerAccountId: ADMIN_ACCOUNT_ID,
            internalListenHost: host,
            allowContainerBind: false,
            authToken: STRONG_SECRET,
          },
        }),
      );
    }

    // Rejects non-boolean allowContainerBind
    assert.throws(() =>
      validateBotRuntimeConfig({
        ...base,
        computer: {
          enabled: true,
          ownerAccountId: ADMIN_ACCOUNT_ID,
          internalListenHost: "0.0.0.0",
          allowContainerBind: "true",
          authToken: STRONG_SECRET,
        },
      }),
    );

    // Explicit allowContainerBind: true permits ONLY "0.0.0.0" (plus loopback) and STILL rejects arbitrary IPs/wildcards
    const resolvedContainerBind = resolveBotComputerConfig({
      ...base,
      computer: {
        enabled: true,
        ownerAccountId: ADMIN_ACCOUNT_ID,
        internalListenHost: "0.0.0.0",
        allowContainerBind: true,
        authToken: STRONG_SECRET,
      },
    });
    assert.equal(resolvedContainerBind?.internalListenHost, "0.0.0.0");
    assert.equal(resolvedContainerBind?.allowContainerBind, true);

    for (const host of ["::", "100.102.47.126", "192.168.1.5", "10.0.0.8", "example.com"]) {
      assert.throws(() =>
        validateBotRuntimeConfig({
          ...base,
          computer: {
            enabled: true,
            ownerAccountId: ADMIN_ACCOUNT_ID,
            internalListenHost: host,
            allowContainerBind: true,
            authToken: STRONG_SECRET,
          },
        }),
      );
    }

    // Supports authTokenEnv for container-injected inner-disk secrets
    const resolvedFromEnv = resolveBotComputerConfig(
      {
        ...base,
        computer: {
          enabled: true,
          ownerAccountId: ADMIN_ACCOUNT_ID,
          authTokenEnv: "TEST_COMPUTER_BRIDGE_TOKEN",
        },
      },
      { TEST_COMPUTER_BRIDGE_TOKEN: `${STRONG_SECRET}\n` },
    );
    assert.equal(resolvedFromEnv?.authToken, STRONG_SECRET);
    assert.equal(resolvedFromEnv?.allowContainerBind, false);
    assert.throws(() =>
      resolveBotComputerConfig(
        {
          ...base,
          computer: {
            enabled: true,
            ownerAccountId: ADMIN_ACCOUNT_ID,
            authTokenEnv: "TEST_COMPUTER_BRIDGE_TOKEN",
          },
        },
        {},
      ),
    );

    // Rejects privileged port and port conflicting with main /bot/v1 listenPort
    assert.throws(() =>
      validateBotRuntimeConfig({
        ...base,
        computer: { enabled: true, ownerAccountId: ADMIN_ACCOUNT_ID, internalListenPort: 80, authToken: STRONG_SECRET },
      }),
    );
    assert.throws(() =>
      validateBotRuntimeConfig({
        ...base,
        computer: { enabled: true, ownerAccountId: ADMIN_ACCOUNT_ID, internalListenPort: 8788, authToken: STRONG_SECRET },
      }),
    );

    // Rejects weak (<43 chars) or whitespace secret
    assert.throws(() =>
      validateBotRuntimeConfig({
        ...base,
        computer: { enabled: true, ownerAccountId: ADMIN_ACCOUNT_ID, authToken: "short-secret" },
      }),
    );
    assert.throws(() =>
      validateBotRuntimeConfig({
        ...base,
        computer: { enabled: true, ownerAccountId: ADMIN_ACCOUNT_ID, authToken: `${"a".repeat(22)} ${"b".repeat(22)}` },
      }),
    );

    // Rejects invalid ownerAccountId
    assert.throws(() =>
      validateBotRuntimeConfig({
        ...base,
        computer: { enabled: true, ownerAccountId: "not-an-account", authToken: STRONG_SECRET },
      }),
    );
  });

  test("ComputerBridgeServer enforces loopback, exact path, protocol header, and constant-time Bearer auth", async t => {
    const bridge = new ComputerBridgeServer({
      config: {
        enabled: true,
        ownerAccountId: ADMIN_ACCOUNT_ID,
        internalListenHost: "127.0.0.1",
        internalListenPort: 0,
        authToken: STRONG_SECRET,
        maxSteps: 30,
        maxImageHistorySteps: 3,
        execEnabled: true,
      },
    });
    await bridge.listen();
    t.after(() => bridge.close());

    const probeUpgrade = (path, headers) =>
      new Promise((resolve, reject) => {
        const req = httpRequest({
          host: "127.0.0.1",
          port: bridge.port,
          path,
          headers: {
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
            "Sec-WebSocket-Version": "13",
            ...headers,
          },
        });
        req.on("response", res => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("upgrade", (_res, socket) => {
          socket.destroy();
          resolve(101);
        });
        req.on("error", reject);
        req.end();
      });

    assert.equal(await probeUpgrade("/wrong", {
      Authorization: `Bearer ${STRONG_SECRET}`,
      "X-Cetus-Computer-Protocol": "1",
    }), 404);
    assert.equal(await probeUpgrade(COMPUTER_INTERNAL_BRIDGE_PATH, {
      Authorization: `Bearer ${STRONG_SECRET}`,
      "X-Cetus-Computer-Protocol": "2",
    }), 400);
    assert.equal(await probeUpgrade(COMPUTER_INTERNAL_BRIDGE_PATH, {
      "X-Cetus-Computer-Protocol": "1",
    }), 401);
    assert.equal(await probeUpgrade(COMPUTER_INTERNAL_BRIDGE_PATH, {
      Authorization: `Bearer ${"x".repeat(43)}`,
      "X-Cetus-Computer-Protocol": "1",
    }), 401);
    assert.equal(await probeUpgrade(COMPUTER_INTERNAL_BRIDGE_PATH, {
      Authorization: `Bearer ${STRONG_SECRET}`,
      "X-Cetus-Computer-Protocol": "1",
      "X-Forwarded-For": "127.0.0.1",
    }), 403);
    assert.equal(await probeUpgrade(COMPUTER_INTERNAL_BRIDGE_PATH, {
      Authorization: `Bearer ${STRONG_SECRET}`,
      "X-Cetus-Computer-Protocol": "1",
      "X-Forwarded-For": "",
    }), 403);
    assert.equal(await probeUpgrade(COMPUTER_INTERNAL_BRIDGE_PATH, {
      Authorization: `Bearer ${STRONG_SECRET}`,
      "X-Cetus-Computer-Protocol": "1",
      Forwarded: "for=192.0.2.43;proto=https",
    }), 403);
    assert.equal(await probeUpgrade(COMPUTER_INTERNAL_BRIDGE_PATH, {
      Authorization: `Bearer ${STRONG_SECRET}`,
      "X-Cetus-Computer-Protocol": "1",
    }), 101);
  });

  test("ComputerBridgeServer enforces allowContainerBind opt-in for 0.0.0.0 and still blocks forwarded headers", async t => {
    const baseCfg = {
      enabled: true,
      ownerAccountId: ADMIN_ACCOUNT_ID,
      internalListenPort: 0,
      authToken: STRONG_SECRET,
      maxSteps: 30,
      maxImageHistorySteps: 3,
      execEnabled: true,
    };

    // Refuses 0.0.0.0 without explicit allowContainerBind: true
    assert.throws(() => new ComputerBridgeServer({
      config: { ...baseCfg, internalListenHost: "0.0.0.0" },
    }));
    assert.throws(() => new ComputerBridgeServer({
      config: { ...baseCfg, internalListenHost: "0.0.0.0", allowContainerBind: false },
    }));
    // Refuses arbitrary LAN/Tailnet/IPv6-wildcard hosts even with allowContainerBind: true
    for (const host of ["100.102.47.126", "192.168.1.5", "::"]) {
      assert.throws(() => new ComputerBridgeServer({
        config: { ...baseCfg, internalListenHost: host, allowContainerBind: true },
      }));
    }

    const bridge = new ComputerBridgeServer({
      config: { ...baseCfg, internalListenHost: "0.0.0.0", allowContainerBind: true },
    });
    const bound = await bridge.listen();
    t.after(() => bridge.close());
    assert.equal(bound.host, "0.0.0.0");
    assert.ok(bound.port > 0);

    const probe = headers =>
      new Promise((resolve, reject) => {
        const req = httpRequest({
          host: "127.0.0.1",
          port: bound.port,
          path: COMPUTER_INTERNAL_BRIDGE_PATH,
          headers: {
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
            "Sec-WebSocket-Version": "13",
            Authorization: `Bearer ${STRONG_SECRET}`,
            "X-Cetus-Computer-Protocol": "1",
            ...headers,
          },
        });
        req.on("response", res => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("upgrade", (_res, socket) => {
          socket.destroy();
          resolve(101);
        });
        req.on("error", reject);
        req.end();
      });

    assert.equal(await probe({ "X-Forwarded-For": "203.0.113.5" }), 403);
    assert.equal(await probe({ Forwarded: "for=203.0.113.5" }), 403);
    assert.equal(await probe({}), 101);
  });

  test("enforces double-lock ownerAccountId isolation, old-App backward compatibility, unattended zero-mount, and model vision gating", async t => {
    const observedToolsByCall = [];
    const observedSystemByCall = [];
    const harness = createComputerHarness((controller, options) => {
      const toolNames = (Array.isArray(options.tools)
        ? options.tools.map(t => t.name)
        : Object.keys(options.tools ?? {})).sort();
      observedToolsByCall.push(toolNames);
      const sysText = (options.prompt ?? [])
        .filter(m => m.role === "system")
        .map(m => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");
      observedSystemByCall.push(sysText);
      emitTextTurn(controller, "done");
    });
    t.after(() => harness.cleanup());

    const { url } = await harness.runtime.start();
    const daemon = await connectMockDaemon(harness.runtime.computerBridge.url, STRONG_SECRET, async () => ({ ok: true }));
    t.after(() => daemon.close());

    // 1. Old App (no BOT_CAP_COMPUTER offered) gets legacy BotContextV1 without `computer` key
    const oldClient = createWsTestClient(url);
    await oldClient.waitOpen();
    t.after(() => oldClient.close());
    const oldAccepted = await oldClient.handshake(harness.createAppClient("admin").appClient, [BOT_CAP_CORE, BOT_CAP_SEARCH]);
    assert.equal(oldAccepted.t, "bot/accepted");
    assert.equal(oldAccepted.context.negotiatedCaps.includes(BOT_CAP_COMPUTER), false);
    assert.equal(Object.hasOwn(oldAccepted.context, "computer"), false);

    // 2. Non-owner account (EVEN WITH permissions.computer: true in policy!) is hard-denied everywhere
    const otherClient = createWsTestClient(url);
    await otherClient.waitOpen();
    t.after(() => otherClient.close());
    const otherAccepted = await otherClient.handshake(harness.createAppClient("other").appClient);
    assert.equal(otherAccepted.t, "bot/accepted");
    assert.equal(otherAccepted.context.negotiatedCaps.includes(BOT_CAP_COMPUTER), false);
    assert.equal(Object.hasOwn(otherAccepted.context, "computer"), false);

    const otherStatus = await otherClient.rpc("bot/computer/status", {});
    assert.equal(otherStatus.ok, false);
    assert.equal(otherStatus.error.code, "permission/denied");

    const otherTurn = await otherClient.rpc("bot/turn/send", {
      requestId: "req_other_1",
      text: "hello",
    });
    assert.equal(otherTurn.ok, true);
    await otherClient.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === otherTurn.value.turnId);
    const otherTools = observedToolsByCall.pop();
    assert.equal(otherTools.some(name => name.startsWith("bot_computer_")), false, "non-owner MUST have zero bot_computer_* tools");

    // 3. Direct unattended check: mountAdminComputerTools NEVER mounts when unattended === true
    const unattendedRes = mountAdminComputerTools({
      scope: {
        nodeId: harness.runtime.config.nodeId,
        botId: harness.adminBotId,
        accountId: ADMIN_ACCOUNT_ID,
        threadId: botMainThreadId(harness.adminBotId, ADMIN_ACCOUNT_ID),
        botGrantEpoch: 1,
        personalDefinitionRevision: 1,
        allowedModels: ["openai/gpt-4.1-vision"],
        defaultModel: "openai/gpt-4.1-vision",
        permissions: { search: true, browser: false, schedules: true, connectors: false, computer: true },
        capabilityPacks: ["core"],
        quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
      },
      computerConfig: {
        enabled: true,
        ownerAccountId: ADMIN_ACCOUNT_ID,
        internalListenHost: "127.0.0.1",
        internalListenPort: 0,
        authToken: STRONG_SECRET,
        maxSteps: 30,
        maxImageHistorySteps: 3,
        execEnabled: true,
      },
      bridge: harness.runtime.computerBridge,
      ledger: harness.runtime.ledger,
      supportsImages: true,
      unattended: true,
      signal: new AbortController().signal,
      now: () => Date.now(),
      onFrame: () => {},
      waitForTakeoverRelease: async () => ({ waited: false, observe: null }),
    });
    assert.equal(unattendedRes.mounted, false);
    assert.deepEqual(Object.keys(unattendedRes.tools), []);

    // 4. Admin with BOT_CAP_COMPUTER: text-only model gets Layer 1 only + no-vision guidance; vision model gets all 6 tools
    const adminClient = createWsTestClient(url);
    await adminClient.waitOpen();
    t.after(() => adminClient.close());
    const adminAccepted = await adminClient.handshake(harness.createAppClient("admin").appClient);
    assert.equal(adminAccepted.t, "bot/accepted");
    assert.equal(adminAccepted.context.negotiatedCaps.includes(BOT_CAP_COMPUTER), true);
    assert.equal(adminAccepted.context.computer.daemonOnline, true);

    const textTurn = await adminClient.rpc("bot/turn/send", {
      requestId: "req_admin_text",
      text: "check screen",
      modelOverride: "deepseek/deepseek-reasoner-text",
    });
    assert.equal(textTurn.ok, true);
    await adminClient.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === textTurn.value.turnId);
    const textModelTools = observedToolsByCall.pop().filter(n => n.startsWith("bot_computer_"));
    const textModelSys = observedSystemByCall.pop();
    assert.deepEqual(textModelTools, ["bot_computer_exec", "bot_computer_profile"]);
    assert.match(textModelSys, /computer\/model-no-vision/);

    const visionTurn = await adminClient.rpc("bot/turn/send", {
      requestId: "req_admin_vision",
      text: "check screen",
      modelOverride: "openai/gpt-4.1-vision",
    });
    assert.equal(visionTurn.ok, true);
    await adminClient.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === visionTurn.value.turnId);
    const visionModelTools = observedToolsByCall.pop().filter(n => n.startsWith("bot_computer_"));
    assert.deepEqual(visionModelTools, [
      "bot_computer_app",
      "bot_computer_exec",
      "bot_computer_keyboard",
      "bot_computer_mouse",
      "bot_computer_observe",
      "bot_computer_profile",
    ]);

    const workspaceTurn = await adminClient.rpc("bot/turn/send", {
      requestId: "req_admin_workspace_read",
      text: "查看 DSH 工作区和未完成任务",
      modelOverride: "openai/gpt-4.1-vision",
    });
    assert.equal(workspaceTurn.ok, true);
    await adminClient.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === workspaceTurn.value.turnId);
    assert.equal(observedToolsByCall.pop().some(name => name.startsWith("bot_computer_")), false,
      "Bridge workspace and progress reads MUST NOT mount computer tools");
  });

  test("dedicated Chrome routes text interactions and binds one explicit confirmation to the original action", async t => {
    const calls = [];
    let step = 0;
    const harness = createComputerHarness((controller, options) => {
      const prompt = JSON.stringify(options.prompt);
      if (++step === 1) {
        assert.match(prompt, /Prefer bot_computer_browser/);
        emitToolCallTurn(controller, "tc_snapshot", "bot_computer_browser", { action: "snapshot" });
      } else if (step === 2) {
        emitToolCallTurn(controller, "tc_click", "bot_computer_browser", { action: "click", ref: "e12" });
      } else if (step === 3) {
        const requestId = prompt.match(/requestId.{1,10}?([a-f0-9-]{36})/)?.[1];
        assert.ok(requestId);
        emitToolCallTurn(controller, "tc_confirm", "bot_computer_browser_confirm", { requestId });
      } else {
        emitTextTurn(controller, "browser-done");
      }
    });
    t.after(() => harness.cleanup());
    const { url } = await harness.runtime.start();
    const daemon = await connectMockDaemon(harness.runtime.computerBridge.url, STRONG_SECRET, (method, params) => {
      assert.equal(method, "computer/browser");
      calls.push(params);
      return params.input.action === "click" && !params.input.approved
        ? { approvalRequired: true, reason: "Submit order", host: "shop.example", label: "Pay" } : { ok: true };
    }, true);
    t.after(() => daemon.close());
    const client = createWsTestClient(url);
    await client.waitOpen();
    t.after(() => client.close());
    await client.handshake(harness.createAppClient("admin").appClient);
    const turn = await client.rpc("bot/turn/send", {
      requestId: "req_mac_browser", text: "use Chrome", modelOverride: "deepseek/deepseek-reasoner-text",
    });
    const frame = await client.waitForFrame(f => f.t === "bot/confirm/request" || f.t === "bot/turn/terminal");
    assert.equal(frame.t, "bot/confirm/request", JSON.stringify(frame));
    const { confirmation } = frame;
    assert.equal(confirmation.toolCallId, "tc_confirm");
    assert.equal(confirmation.allowTurnGrant, undefined);
    assert.deepEqual(confirmation.argsPreview, { action: "click", ref: "e12", host: "shop.example", label: "Pay" });
    assert.match(confirmation.summary, /shop\.example.*Pay/);
    assert.doesNotMatch(JSON.stringify(confirmation), /secret/);
    assert.match(confirmation.summary, /Submit order/);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].accountId, ADMIN_ACCOUNT_ID);
    assert.equal(calls[1].botId, harness.adminBotId);
    assert.equal(calls[1].threadId, botMainThreadId(harness.adminBotId, ADMIN_ACCOUNT_ID));
    assert.equal(calls[1].input.approved, undefined);
    const response = await client.rpc("bot/confirm/respond", {
      confirmId: confirmation.confirmId, turnId: frame.turnId, toolCallId: confirmation.toolCallId,
      argsDigest: confirmation.argsDigest, decision: { approved: true },
    });
    assert.equal(response.ok, true);
    const terminal = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === turn.value.turnId);
    assert.equal(terminal.status, "completed");
    assert.deepEqual(calls[2]?.input, { action: "click", ref: "e12", approved: true });
    assert.equal(calls.length, 3);
  });

  test("Chrome denies scripts, management and forged approvals and skips stale actions", async () => {
    const calls = [], frames = [];
    let takeover = false;
    const options = {
      scope: { accountId: ADMIN_ACCOUNT_ID, botId: "bot", threadId: "thread", permissions: { computer: true } },
      computerConfig: { enabled: true, ownerAccountId: ADMIN_ACCOUNT_ID, execEnabled: false },
      bridge: { browserReady: true, browser: async params => { calls.push(params); return { result: { ok: true } }; } },
      ledger: { appendAudit() {} }, supportsImages: false, unattended: false, signal: new AbortController().signal,
      now: Date.now, onFrame: obs => frames.push(obs), consumeApproval: () => assert.fail("forged confirmation"),
      waitForTakeoverRelease: async () => ({ waited: takeover, observe: null }),
    };
    const { tools } = mountAdminComputerTools(options);
    const browser = tools.bot_computer_browser;
    for (const args of [
      { action: "settings", autoDownload: true }, { action: "clear" }, { action: "evaluate", script: "1" },
      { action: "close_tab" }, { action: "switch_tab" }, { action: "select", ref: "e1", text: "" },
      { action: "open", url: "javascript:alert(1)" }, { action: "open", url: "file:///etc/passwd" },
      { action: "open", url: "http://user:pass@example.org" }, { action: "snapshot", approved: true },
      { action: "upload", ref: "e1", fileName: "../file" }, { action: "click", x: 1, y: 2 }, { action: "screenshot" },
    ]) assert.equal((await browser.execute(args)).error, true);
    assert.equal((await tools.bot_computer_browser_confirm.beforeApproval({ requestId: "invalid" })).proceed, false);
    takeover = true;
    assert.equal((await browser.execute({ action: "click", ref: "e1" })).actionSkipped, true);
    assert.equal(calls.length, 0);
    assert.equal(frames.length, 0);
  });

  test("Chrome strips screenshot payloads, forwards rpc_cancel and revokes a Bot without a stream", async t => {
    const harness = createComputerHarness(controller => emitTextTurn(controller, "done"));
    t.after(() => harness.cleanup());
    await harness.runtime.start();
    const bridge = harness.runtime.computerBridge;
    const started = Promise.withResolvers();
    const daemon = await connectMockDaemon(bridge.url, STRONG_SECRET, async (method, params) => {
      if (params.input.action === "screenshot") return makeFakeObserve(1);
      started.resolve();
      return new Promise(() => {});
    }, true);
    t.after(() => daemon.close());
    const ac = new AbortController();
    const owner = { accountId: ADMIN_ACCOUNT_ID, botId: harness.adminBotId, threadId: "topic" };
    const screenshot = await bridge.browser({ ...owner, input: { action: "screenshot" } }, ac.signal);
    assert.ok(screenshot.observe.jpegBase64);
    assert.equal(Object.hasOwn(screenshot.result, "jpegBase64"), false);
    const task = bridge.browser({ ...owner, input: { action: "wait" } }, ac.signal);
    await started.promise;
    ac.abort();
    await assert.rejects(task, { code: "turn/cancelled" });
    await assert.rejects(bridge.callRpc("computer/browser", { ...owner, input: { action: "snapshot" } }, { timeoutMs: 20 }),
      { code: "computer/unavailable" });
    bridge.revokeForBot(owner.botId, owner.accountId);
    await delay(30);
    for (const action of ["wait", "snapshot"]) {
      const rpc = daemon.receivedFrames.find(f => f.params?.input?.action === action);
      assert.ok(daemon.receivedFrames.some(f => f.t === "rpc_cancel" && f.id === rpc.id));
    }
    assert.ok(daemon.receivedFrames.some(f => f.t === "revoke" && f.accountId === owner.accountId && f.botId === owner.botId));
    await daemon.close();
    const legacy = await connectMockDaemon(bridge.url, STRONG_SECRET, () => ({ ok: true }));
    t.after(() => legacy.close());
    assert.equal(bridge.browserReady, false);
    await assert.rejects(bridge.browser({ ...owner, input: { action: "snapshot" } }, new AbortController().signal), { code: "computer/unavailable" });
  });

  test("bot_computer_exec beforeApproval blocks privilege/TCC/Keychain/secret paths fail-closed WITHOUT confirmation card; benign command requires approval", async t => {
    // Unit-check all forbidden classes first
    for (const req of [
      { command: "sudo ls /" },
      { bin: "sudo", args: ["ls"] },
      { command: "osascript -e 'do shell script \"id\" with administrator privileges'" },
      { command: "tccutil reset All" },
      { command: "security find-generic-password -s cetus" },
      { command: "cat ~/.ssh/id_ed25519" },
      { command: "ls /Volumes/EXT-1TB/android-toolchain/keys" },
      { command: "cat /opt/cetus/bot.env" },
    ]) {
      const check = evaluateComputerExecPrecheck(req);
      assert.equal(check.allowed, false, `must deny ${JSON.stringify(req)}`);
    }

    let step = 0;
    const toolResultsSeen = [];
    const daemonExecCalls = [];
    const harness = createComputerHarness((controller, options) => {
      step++;
      // Inspect tool-result messages from previous steps
      for (const m of options.prompt ?? []) {
        if (m.role === "tool" && Array.isArray(m.content)) {
          for (const part of m.content) {
            if (part.type === "tool-result") {
              toolResultsSeen.push(part);
            }
          }
        }
      }
      if (step === 1) {
        // Forbidden command: MUST be blocked in beforeApproval -> ZERO confirmation card!
        emitToolCallTurn(controller, "tc_forbidden_1", "bot_computer_exec", {
          command: "sudo cat ~/.ssh/id_ed25519",
        });
      } else if (step === 2) {
        // Second forbidden class: Android signing keys -> ZERO confirmation card!
        emitToolCallTurn(controller, "tc_forbidden_2", "bot_computer_exec", {
          command: "ls /Volumes/EXT-1TB/android-toolchain/keys",
        });
      } else if (step === 3) {
        // Benign command: MUST emit confirmation card and only execute after approval!
        emitToolCallTurn(controller, "tc_benign_1", "bot_computer_exec", {
          bin: "echo",
          args: ["hello-mac-mini"],
        });
      } else {
        emitTextTurn(controller, "exec-done");
      }
    });
    t.after(() => harness.cleanup());

    const { url } = await harness.runtime.start();
    const daemon = await connectMockDaemon(harness.runtime.computerBridge.url, STRONG_SECRET, async (method, params) => {
      if (method === "computer/exec") {
        daemonExecCalls.push(params);
        return {
          ok: true,
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          stdout: "hello-mac-mini\n",
          stderr: "",
          truncated: false,
          durationMs: 12,
          effectiveTimeoutMs: 30_000,
        };
      }
      return { ok: true };
    });
    t.after(() => daemon.close());

    const client = createWsTestClient(url);
    await client.waitOpen();
    t.after(() => client.close());
    await client.handshake(harness.createAppClient("admin").appClient);

    const confirmRequests = [];
    const sendRes = await client.rpc("bot/turn/send", {
      requestId: "req_exec_test",
      text: "run commands",
    });
    assert.equal(sendRes.ok, true);

    // Wait for the ONLY confirmation request (for tc_benign_1)
    const confirmFrame = await client.waitForFrame(f => {
      if (f.t === "bot/confirm/request") {
        confirmRequests.push(f.confirmation);
        return true;
      }
      return false;
    });
    assert.equal(confirmFrame.confirmation.toolCallId, "tc_benign_1", "forbidden commands MUST NEVER produce confirmation cards");
    assert.equal(confirmRequests.length, 1);
    assert.equal(daemonExecCalls.length, 0, "benign command must not execute before approval");

    const approveRes = await client.rpc("bot/confirm/respond", {
      confirmId: confirmFrame.confirmation.confirmId,
      turnId: confirmFrame.turnId,
      toolCallId: confirmFrame.confirmation.toolCallId,
      argsDigest: confirmFrame.confirmation.argsDigest,
      decision: { approved: true },
    });
    assert.equal(approveRes.ok, true);

    const terminal = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sendRes.value.turnId);
    assert.equal(terminal.status, "completed");
    assert.equal(confirmRequests.length, 1, "only 1 confirmation card total across 2 forbidden + 1 benign calls");
    assert.equal(daemonExecCalls.length, 1);
    assert.equal(daemonExecCalls[0].bin, "echo");
  });

  test("10 consecutive screenshot steps respect sliding window (<=3 frames), avoid prepareStep false quota errors, and write ZERO base64 to mastra.sqlite", async t => {
    let step = 0;
    const frameCountsPerStep = [];
    const harness = createComputerHarness(
      (controller, options) => {
        step++;
        let jpegPartsInPrompt = 0;
        for (const msg of options.prompt ?? []) {
          if (Array.isArray(msg.content)) {
            for (const part of msg.content) {
              if (part && part.type === "file" && part.mediaType === "image/jpeg") {
                jpegPartsInPrompt++;
              }
            }
          }
        }
        frameCountsPerStep.push(jpegPartsInPrompt);

        if (step <= 10) {
          if (step === 1) {
            emitToolCallTurn(controller, `tc_obs_${step}`, "bot_computer_observe", {});
          } else {
            emitToolCallTurn(controller, `tc_click_${step}`, "bot_computer_mouse", {
              action: "click",
              x: 100 + step * 10,
              y: 200,
            });
          }
        } else {
          emitTextTurn(controller, "completed-10-visual-steps");
        }
      },
      {
        maxDailyTokens: 45_000, // Tight quota: old JSON.stringify on 150KB Buffer would exceed 200K tokens on step 1!
        maxImageHistorySteps: 3,
        maxSteps: 30,
      },
    );
    t.after(() => harness.cleanup());

    const { url } = await harness.runtime.start();
    let frameSeq = 0;
    const daemon = await connectMockDaemon(harness.runtime.computerBridge.url, STRONG_SECRET, async method => {
      frameSeq++;
      const obs = makeFakeObserve(frameSeq, { targetBytes: 150_000 });
      if (method === "computer/observe") return obs;
      if (method === "computer/mouse") return { ok: true, cursorRestored: true, observe: obs };
      return { ok: true };
    });
    t.after(() => daemon.close());

    const client = createWsTestClient(url);
    await client.waitOpen();
    t.after(() => client.close());
    await client.handshake(harness.createAppClient("admin").appClient);

    const sendRes = await client.rpc("bot/turn/send", {
      requestId: "req_10_steps",
      text: "perform 10 visual GUI steps",
    });
    assert.equal(sendRes.ok, true);

    const terminal = await client.waitForFrame(
      f => f.t === "bot/turn/terminal" && f.turnId === sendRes.value.turnId,
      15_000,
    );
    assert.equal(terminal.status, "completed", `expected completed, got ${JSON.stringify(terminal)}`);
    assert.equal(step, 11);
    assert.equal(frameSeq, 10);

    // Verify sliding window strictly bounded at maxImageHistorySteps = 3
    assert.equal(frameCountsPerStep[0], 0);
    assert.equal(frameCountsPerStep[1], 1);
    assert.equal(frameCountsPerStep[2], 2);
    assert.equal(frameCountsPerStep[3], 3);
    for (let i = 3; i < frameCountsPerStep.length; i++) {
      assert.equal(frameCountsPerStep[i], 3, `step ${i + 1} must see at most 3 sliding-window screenshots`);
    }

    // Inspect mastra.sqlite directly: ZERO jpegBase64 or binary image payload persisted!
    const db = new DatabaseSync(join(harness.dir, "mastra.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT id, role, content FROM mastra_messages").all();
      assert.ok(rows.length > 0, "expected persisted conversation messages");
      for (const row of rows) {
        const text = String(row.content ?? "");
        assert.equal(text.includes("jpegBase64"), false, "mastra.sqlite MUST NOT contain jpegBase64");
        assert.equal(text.includes("UNIQUE_FRAME_PAYLOAD_"), false, "mastra.sqlite MUST NOT contain raw/decoded JPEG payload");
        assert.equal(text.includes("/9j/"), false, "mastra.sqlite MUST NOT contain JPEG base64 header");
        assert.ok(text.length < 16_000, `unexpectedly bloated message row (${text.length} bytes)`);
      }
    } finally {
      db.close();
    }
  });

  test("takeover suspends before next GUI tool, release injects post-takeover frame and resumes, and estop immediately aborts active turn", async t => {
    let mouseRpcCount = 0;
    let step = 0;
    let releaseStep2Gate;
    const step2Gate = new Promise(r => { releaseStep2Gate = r; });
    let onStep2Dispatched;
    const step2Dispatched = new Promise(r => { onStep2Dispatched = r; });
    let sawPostReleaseFrame99 = false;

    const harness = createComputerHarness(async (controller, options) => {
      step++;
      const serialized = JSON.stringify(options.prompt ?? []);
      if (serialized.includes("#99")) {
        sawPostReleaseFrame99 = true;
      }
      if (step === 1) {
        emitToolCallTurn(controller, "tc_obs_1", "bot_computer_observe", {});
      } else if (step === 2) {
        // Simulates model thinking while user clicks "Takeover" on mobile
        await step2Gate;
        onStep2Dispatched();
        emitToolCallTurn(controller, "tc_mouse_2", "bot_computer_mouse", { action: "click", x: 500, y: 400 });
      } else {
        emitTextTurn(controller, "resumed-after-human-release");
      }
    });
    t.after(() => harness.cleanup());

    const { url } = await harness.runtime.start();
    const daemon = await connectMockDaemon(harness.runtime.computerBridge.url, STRONG_SECRET, async (method, params) => {
      if (method === "computer/observe") {
        return makeFakeObserve(1, { targetBytes: 4096 });
      }
      if (method === "computer/mouse") {
        mouseRpcCount++;
        return { ok: true, observe: makeFakeObserve(2, { targetBytes: 4096 }) };
      }
      if (method === "computer/control") {
        if (params.action === "takeover") {
          return { ok: true, controlMode: "human_takeover" };
        }
        if (params.action === "release") {
          return { ok: true, controlMode: "idle", observe: makeFakeObserve(99, { targetBytes: 4096 }) };
        }
        if (params.action === "estop") {
          return { ok: true, controlMode: "estop", abortedExecs: 0, releasedModifiers: 0 };
        }
      }
      return { ok: true };
    });
    t.after(() => daemon.close());

    const client = createWsTestClient(url);
    await client.waitOpen();
    t.after(() => client.close());
    await client.handshake(harness.createAppClient("admin").appClient);

    // Pre-engage takeover as soon as observe #1 finishes -> step 2 mouse must suspend without hitting daemon!
    const sendRes = await client.rpc("bot/turn/send", {
      requestId: "req_takeover_1",
      text: "inspect and click",
    });
    assert.equal(sendRes.ok, true);

    await client.waitForFrame(f => f.t === "bot/tool/progress" && f.toolName === "bot_computer_observe" && f.phase === "completed");
    const takeoverRes = await client.rpc("bot/computer/control", { action: "takeover" });
    assert.equal(takeoverRes.ok, true);
    assert.equal(takeoverRes.value.controlMode, "human_takeover");

    // Allow step 2 model output (bot_computer_mouse) to arrive while takeover is active
    releaseStep2Gate();
    await step2Dispatched;
    await delay(120);
    assert.equal(mouseRpcCount, 0, "mouse click MUST stay suspended during human takeover");

    // Release control -> daemon returns fresh frame #99 -> turn resumes without executing stale click
    const releaseRes = await client.rpc("bot/computer/control", { action: "release" });
    assert.equal(releaseRes.ok, true);
    assert.equal(releaseRes.value.controlMode, "idle");

    const terminal1 = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sendRes.value.turnId);
    assert.equal(terminal1.status, "completed");
    assert.equal(mouseRpcCount, 0, "stale pre-takeover mouse action must be skipped on resume");
    assert.equal(sawPostReleaseFrame99, true, "post-release frame #99 must be injected into model prompt");

    // Now test E-Stop aborting a suspended turn immediately!
    step = 0;
    const takeover2 = await client.rpc("bot/computer/control", { action: "takeover" });
    assert.equal(takeover2.ok, true);

    const sendRes2 = await client.rpc("bot/turn/send", {
      requestId: "req_estop_1",
      text: "try observe during takeover",
    });
    assert.equal(sendRes2.ok, true);
    await delay(100);

    const estopRes = await client.rpc("bot/computer/control", { action: "estop" });
    assert.equal(estopRes.ok, true);
    assert.equal(estopRes.value.controlMode, "estop");

    const terminal2 = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sendRes2.value.turnId);
    assert.equal(terminal2.status, "cancelled");
  });

  test("stream inventory retires unused tickets and disconnected viewers, preserving long streams and scoped revocation", async t => {
    const harness = createComputerHarness(controller => emitTextTurn(controller, "ok"));
    const bridge = harness.runtime.computerBridge;
    await harness.runtime.start();
    let now = Date.now();
    const controlState = new ControlStateMachine({ now: () => now });
    const daemon = new ReverseBridgeClient({
      url: bridge.url, authToken: STRONG_SECRET, controlState, heartbeatIntervalMs: 20,
      helper: { isConnected: false }, execEnabled: false, displayWidth: 1280, displayHeight: 800,
      streamServer: { tailnetUrl: "wss://100.64.0.1:18790/computer/v1/stream" },
      tls: { spkiFingerprint: b64urlEncode(randomBytes(32)) }, browser: { async close() {}, invalidateApprovals() {} },
    });
    t.after(async () => { await daemon.stop(); controlState.dispose(); await harness.cleanup(); });
    const until = async check => {
      for (let i = 0; i < 100 && !check(); i++) await delay(10);
      assert.ok(check());
    };
    daemon.start();
    await until(() => bridge.isDaemonOnline);
    const first = {
      accountId: ADMIN_ACCOUNT_ID, botId: harness.adminBotId, registrationId: harness.adminRegId,
      deviceId: harness.adminDevId, loginSessionId: "login1", authEpoch: harness.adminEpoch,
    };
    const second = { registrationId: `reg_${b64urlEncode(randomBytes(16))}`, deviceId: "d_cccccccccccccccccccccccccccccccc",
      authEpoch: { ...first.authEpoch, registration: 7 } };
    harness.signAndApplyPolicy({ extraAdminDevices: [second] });
    const long = await bridge.openStream({ ...first, ...second, loginSessionId: "login2" });
    controlState.consumeStreamTicket(long.sessionId, long.ticket);
    const unused = await bridge.openStream(first);
    now = unused.expiresAt + 1;
    await until(() => bridge.getTrackedSessions().length === 1);
    assert.equal(bridge.getTrackedSessions()[0].sessionId, long.sessionId);
    assert.equal(bridge.hasComputerActivity, true);

    const old = await bridge.openStream(first);
    controlState.consumeStreamTicket(old.sessionId, old.ticket);
    const diff = harness.signAndApplyPolicy({ extraAdminDevices: [second], adminEpochOverride: { ...first.authEpoch, registration: 2 } });
    assert.equal(diff.revokedRegistrations.length, 1);
    assert.equal(diff.revokedRegistrations[0].deviceId, first.deviceId);
    assert.deepEqual(diff.revokedRegistrations[0].previousAuthEpoch, first.authEpoch);
    await harness.runtime.server.enforcePolicyNow();
    await until(() => controlState.getActiveSessions().length === 1);
    assert.deepEqual(controlState.getStreamSessionIds(), [long.sessionId]);
    assert.deepEqual(bridge.getTrackedSessions().map(s => s.sessionId), [long.sessionId]);

    // The viewer disappears while the bridge is down. Only the next hello can establish idleness.
    await daemon.stop();
    await until(() => !bridge.isDaemonOnline);
    controlState.unregisterStreamSession(long.sessionId);
    assert.equal(bridge.hasComputerActivity, true);
    daemon.start();
    await until(() => bridge.isDaemonOnline && !bridge.hasComputerActivity);
  });

  test("legacy daemon and malformed or concurrent inventories do not prematurely clear stream activity", async t => {
    let now = Date.now();
    const bridge = new ComputerBridgeServer({ now: () => now, config: { ownerAccountId: ADMIN_ACCOUNT_ID,
      internalListenHost: "127.0.0.1", internalListenPort: 0, authToken: STRONG_SECRET } });
    await bridge.listen();
    const daemon = await connectMockDaemon(bridge.url, STRONG_SECRET, async () => {
      daemon.ws.send(JSON.stringify({ t: "stream_sessions", sessionIds: [] }));
      return { sessionId: `cs_${randomBytes(16).toString("hex")}`, ticket: b64urlEncode(randomBytes(32)), expiresAt: now + 30_000,
        tailnetUrl: "wss://100.64.0.1:18790/computer/v1/stream", spkiFingerprint: b64urlEncode(randomBytes(32)),
        display: { width: 1280, height: 800 }, controlMode: "idle" };
    });
    t.after(async () => { await daemon.close(); await bridge.close(); });
    const subject = { accountId: ADMIN_ACCOUNT_ID, botId: "one", deviceId: "phone", registrationId: "reg",
      loginSessionId: "login", authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 } };
    const old = await bridge.openStream(subject);
    const other = await bridge.openStream({ ...subject, botId: "two" });
    now = other.expiresAt + 1;
    daemon.ws.send(JSON.stringify({ t: "stream_sessions", sessionIds: [null] }));
    await delay(30);
    assert.equal(bridge.getTrackedSessions().length, 2);
    bridge.revokeSubject(subject, "epoch_mismatch");
    await delay(30);
    assert.deepEqual(daemon.receivedFrames.filter(f => f.t === "revoke").map(f => f.sessionId), [old.sessionId]);
    assert.deepEqual(bridge.getTrackedSessions().map(s => s.sessionId), [other.sessionId]);
    await daemon.close();
    assert.equal((await bridge.closeStream(other.sessionId, ADMIN_ACCOUNT_ID)).closed, false);
    assert.equal(bridge.hasComputerActivity, true);
    bridge.revokeAllForAccount(ADMIN_ACCOUNT_ID);
    assert.equal(bridge.getTrackedSessions().length, 0);
    assert.equal(bridge.hasComputerActivity, true, "missing revoke ACK is not evidence of idleness");
    const fresh = await connectMockDaemon(bridge.url, STRONG_SECRET, async () => ({ ok: false }));
    t.after(() => fresh.close());
    assert.equal(bridge.hasComputerActivity, true, "legacy hello does not attest that streams ended");
    await assert.rejects(bridge.closeStream(other.sessionId, ADMIN_ACCOUNT_ID), /did not confirm/);
    assert.equal(bridge.hasComputerActivity, true);
    fresh.ws.send(JSON.stringify({ t: "stream_sessions", sessionIds: [other.sessionId] }));
    await delay(30);
    assert.equal(bridge.hasComputerActivity, true);
    assert.ok(fresh.receivedFrames.some(f => f.t === "revoke" && f.sessionId === other.sessionId));
    fresh.ws.send(JSON.stringify({ t: "stream_sessions", sessionIds: [] }));
    await delay(30);
    assert.equal(bridge.hasComputerActivity, false);
  });

  test("M1<->M2 real end-to-end integration: ReverseBridgeClient + StreamServer + bot-runtime (/bot/v1 RPCs, 43-char SPKI pin, live stream, and revocation disconnect)", async t => {
    const harness = createComputerHarness(controller => {
      emitTextTurn(controller, "ok");
    });
    t.after(() => harness.cleanup());

    const { url } = await harness.runtime.start();

    // Real M1 daemon components with mock MacHelperClient
    const tls = await loadOrGenerateTlsMaterial({
      certPath: join(harness.dir, "daemon-tls", "stream.cert.pem"),
      keyPath: join(harness.dir, "daemon-tls", "stream.key.pem"),
      metaPath: join(harness.dir, "daemon-tls", "stream.tls.json"),
      tailnetAddresses: ["100.102.47.126"],
      hostName: "mac-mini-m1",
    });
    assert.equal(isBotComputerSpkiPin(tls.spkiFingerprint), true, "M1 spkiFingerprint must be 43-char base64url");

    const controlState = new ControlStateMachine({
      hidYieldSeconds: 5,
      hidWaitTimeoutMs: 5_000,
      ticketTtlMs: 30_000,
      bridgeDisconnectGraceMs: 10_000,
    });
    const sensitiveAppPolicy = new SensitiveAppPolicy();
    const execRunner = new ExecRunner({ defaultTimeoutMs: 10_000, maxTimeoutMs: 30_000 });

    const frameListeners = new Set();
    let helperFrameSeq = 0;
    const mockHelper = {
      isConnected: true,
      async getStatus() {
        return {
          helperVersion: "0.1.0-test",
          tcc: { screenCapture: true, accessibility: true, postEvent: true },
          display: {
            virtualReady: true,
            physicalDisplayCount: 1,
            primaryDisplayId: 1,
            primaryOriginX: 0,
            primaryOriginY: 0,
            primaryWidth: 1920,
            primaryHeight: 1080,
            botDisplayId: 2,
            originX: 1920,
            originY: 0,
            width: 1280,
            height: 800,
            scale: 2,
            screenLocked: false,
          },
          screenLocked: false,
          hidIdleSeconds: 30,
          humanIdleSeconds: 30,
          humanActive: false,
          frontmostApp: { bundleId: "com.apple.Safari", name: "Safari", pid: 4242 },
          botDisplayWindows: [
            { windowId: 1, pid: 4242, bundleId: "com.apple.Safari", app: "Safari", title: "Cetus", x: 0, y: 24, width: 1280, height: 776 },
          ],
          streaming: false,
        };
      },
      async captureFrame() {
        helperFrameSeq++;
        return makeFakeObserve(helperFrameSeq, { targetBytes: 8192 });
      },
      async mouse() { return { ok: true, cursorRestored: true }; },
      async keyboard() { return { ok: true }; },
      async app() { return { ok: true, movedToBotDisplay: true }; },
      async releaseModifiers() { return { ok: true, releasedModifiers: 0 }; },
      async startStream() {
        setTimeout(() => {
          const jpeg = makeLargeFakeJpeg(++helperFrameSeq, 4096);
          for (const listener of frameListeners) {
            listener({ seq: helperFrameSeq, timestampMs: Date.now(), width: 1280, height: 800, jpeg });
          }
        }, 25);
        return { ok: true };
      },
      async updateStream() { return { ok: true }; },
      async stopStream() { return { ok: true }; },
      async requestKeyframe() { return { ok: true }; },
      onFrame(listener) {
        frameListeners.add(listener);
        return () => frameListeners.delete(listener);
      },
      async close() {},
    };

    const realStreamServer = new StreamServer({
      bindHost: "127.0.0.1",
      port: 0,
      tls,
      controlState,
      helper: mockHelper,
      displayWidth: 1280,
      displayHeight: 800,
      allowTestLoopback: true,
    });
    const { port: streamPort } = await realStreamServer.start();
    t.after(() => realStreamServer.stop());

    // Expose a tailnet URL to ReverseBridgeClient so M2's strict isTailnetHost validation is exercised
    // while the test viewer connects over loopback to the real TLS StreamServer.
    const streamServerForBridge = new Proxy(realStreamServer, {
      get(target, prop, receiver) {
        if (prop === "tailnetUrl") {
          return `wss://100.102.47.126:${streamPort}/computer/v1/stream`;
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const reverseBridge = new ReverseBridgeClient({
      url: harness.runtime.computerBridge.url,
      authToken: STRONG_SECRET,
      daemonId: "mcd_real_m1_test",
      hostName: "mac-mini-m1",
      execEnabled: true,
      displayWidth: 1280,
      displayHeight: 800,
      controlState,
      helper: mockHelper,
      sensitiveAppPolicy,
      execRunner,
      streamServer: streamServerForBridge,
      tls,
      postActionCaptureDelayMs: 10,
    });
    reverseBridge.start();
    t.after(() => reverseBridge.stop());

    // Wait for real M1 ReverseBridgeClient -> M2 ComputerBridgeServer hello
    for (let i = 0; i < 50 && !harness.runtime.computerBridge.isDaemonOnline; i++) {
      await delay(20);
    }
    assert.equal(harness.runtime.computerBridge.isDaemonOnline, true, "M1 ReverseBridgeClient must complete hello");

    // 1. Admin /bot/v1 handshake receives context.computer
    const client = createWsTestClient(url);
    await client.waitOpen();
    t.after(() => client.close());
    const accepted = await client.handshake(harness.createAppClient("admin").appClient);
    assert.equal(accepted.t, "bot/accepted");
    assert.equal(accepted.context.computer.daemonOnline, true);
    assert.equal(accepted.context.computer.displayReady, true);
    assert.deepEqual(accepted.context.computer.display, { width: 1280, height: 800 });

    // 2. bot/computer/status -> real M1 MacHostProfile
    const statusRes = await client.rpc("bot/computer/status", {});
    assert.equal(statusRes.ok, true, JSON.stringify(statusRes));
    assert.equal(statusRes.value.context.daemonOnline, true);
    assert.ok(statusRes.value.profile, "expected real MacHostProfile from M1 daemon");
    assert.equal(statusRes.value.profile.display.width, 1280);
    assert.equal(statusRes.value.profile.tcc.screenCapture, true);

    // 3. bot/computer/stream/open -> verify 43-char base64url SPKI pin matches tls.spkiFingerprint!
    const openRes = await client.rpc("bot/computer/stream/open", {});
    assert.equal(openRes.ok, true, JSON.stringify(openRes));
    const ticketInfo = openRes.value;
    assert.equal(ticketInfo.tailnetUrl, `wss://100.102.47.126:${streamPort}/computer/v1/stream`);
    assert.equal(ticketInfo.tlsSpkiSha256B64.length, 43);
    assert.equal(isBotComputerSpkiPin(ticketInfo.tlsSpkiSha256B64), true);
    assert.equal(ticketInfo.tlsSpkiSha256B64, tls.spkiFingerprint);

    // 4. Connect REAL TLS viewer WebSocket to M1 StreamServer, verify cert SPKI matches, auth, and receive binary JPEG frame!
    const viewerWs = new WebSocket(`wss://127.0.0.1:${streamPort}/computer/v1/stream`, {
      rejectUnauthorized: false,
    });
    let viewerCloseCode = null;
    const viewerClosed = new Promise(resolve => {
      viewerWs.once("close", code => {
        viewerCloseCode = code;
        resolve(code);
      });
    });
    await new Promise((resolve, reject) => {
      viewerWs.once("open", resolve);
      viewerWs.once("error", reject);
    });
    t.after(() => {
      if (viewerWs.readyState === WebSocket.OPEN) viewerWs.close();
    });

    // Verify server X.509 SPKI SHA-256 base64url matches the ticket's tlsSpkiSha256B64
    const peerCert = viewerWs._socket.getPeerCertificate(true);
    const { X509Certificate } = await import("node:crypto");
    const x509 = new X509Certificate(peerCert.raw);
    const spkiDer = x509.publicKey.export({ format: "der", type: "spki" });
    const actualSpkiB64Url = createHash("sha256").update(spkiDer).digest("base64url");
    assert.equal(actualSpkiB64Url, ticketInfo.tlsSpkiSha256B64, "Live TLS cert SPKI must match 43-char base64url pin");

    const readyAndFrame = new Promise((resolve, reject) => {
      let gotReady = false;
      const timer = setTimeout(() => reject(new Error("timed out waiting for stream ready + binary frame")), 5_000);
      viewerWs.on("message", (data, isBinary) => {
        if (!isBinary) {
          const msg = JSON.parse(data.toString("utf8"));
          if (msg.t === "ready" && msg.sessionId === ticketInfo.sessionId) {
            gotReady = true;
          }
        } else if (gotReady) {
          clearTimeout(timer);
          resolve(decodeStreamVideoFrame(Buffer.from(data)));
        }
      });
    });
    viewerWs.send(JSON.stringify({ t: "auth", sessionId: ticketInfo.sessionId, ticket: ticketInfo.ticket }));
    const videoFrame = await readyAndFrame;
    assert.equal(videoFrame.width, 1280);
    assert.equal(videoFrame.height, 800);
    assert.ok(videoFrame.jpeg.length > 0);

    // 5. bot/computer/control (takeover -> release -> estop) + bot/computer/state push over /bot/v1
    const takeoverRes = await client.rpc("bot/computer/control", { action: "takeover" });
    assert.equal(takeoverRes.ok, true);
    assert.equal(takeoverRes.value.controlMode, "human_takeover");
    const stateTakeover = await client.waitForFrame(f => f.t === "bot/computer/state" && f.controlMode === "human_takeover");
    assert.equal(stateTakeover.controlMode, "human_takeover");

    const releaseRes = await client.rpc("bot/computer/control", { action: "release" });
    assert.equal(releaseRes.ok, true);
    assert.equal(releaseRes.value.controlMode, "idle");

    const estopRes = await client.rpc("bot/computer/control", { action: "estop" });
    assert.equal(estopRes.ok, true);
    assert.equal(estopRes.value.controlMode, "estop");

    // 6. An authEpoch bump revokes the stale subject -> live viewer WS disconnects with 4008!
    harness.signAndApplyPolicy({
      adminEpochOverride: { ...harness.adminEpoch, registration: harness.adminEpoch.registration + 1 },
    });
    await harness.runtime.server.enforcePolicyNow();

    const closedCode1 = await Promise.race([
      viewerClosed,
      delay(5_000).then(() => { throw new Error("viewer WS was not disconnected on authEpoch advance"); }),
    ]);
    assert.equal(closedCode1, 4008, `expected M1 StreamServer close code 4008 on authEpoch advance, got ${viewerCloseCode}`);

    // 7. Revocation linkage part B: re-open stream on fresh session, then disable permissions.computer -> pushes { t: "revoke" } -> live viewer disconnects with 4008!
    harness.adminEpoch.registration += 1;
    const client2 = createWsTestClient(url);
    await client2.waitOpen();
    t.after(() => client2.close());
    const accepted2 = await client2.handshake(harness.createAppClient("admin").appClient);
    assert.equal(accepted2.t, "bot/accepted");
    const openRes2 = await client2.rpc("bot/computer/stream/open", {});
    assert.equal(openRes2.ok, true);

    const viewerWs2 = new WebSocket(`wss://127.0.0.1:${streamPort}/computer/v1/stream`, {
      rejectUnauthorized: false,
    });
    const viewer2Closed = new Promise(resolve => viewerWs2.once("close", code => resolve(code)));
    await new Promise((resolve, reject) => {
      viewerWs2.once("open", resolve);
      viewerWs2.once("error", reject);
    });
    t.after(() => {
      if (viewerWs2.readyState === WebSocket.OPEN) viewerWs2.close();
    });
    const viewer2Ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("viewer2 ready timeout")), 5_000);
      viewerWs2.on("message", (data, isBinary) => {
        if (!isBinary) {
          const msg = JSON.parse(data.toString("utf8"));
          if (msg.t === "ready") {
            clearTimeout(timer);
            resolve();
          }
        }
      });
    });
    viewerWs2.send(JSON.stringify({ t: "auth", sessionId: openRes2.value.sessionId, ticket: openRes2.value.ticket }));
    await viewer2Ready;

    harness.signAndApplyPolicy({ adminComputer: false });
    await harness.runtime.server.enforcePolicyNow();
    const closedCode2 = await Promise.race([
      viewer2Closed,
      delay(5_000).then(() => { throw new Error("viewer2 WS was not disconnected on computer permission revoke"); }),
    ]);
    assert.equal(closedCode2, 4008, `expected M1 StreamServer close code 4008 on permission revoke, got ${closedCode2}`);
  });

  test("unattended Mastra scheduled wake NEVER mounts bot_computer_* tools even for ownerAccountId with permissions.computer=true", async t => {
    let wakeTools = null;
    let onWake;
    const woke = new Promise(r => { onWake = r; });

    const dir = mkdtempSync(join(tmpdir(), "cetus-m2-sched-"));
    const baseNow = Date.now();
    const gatewayKey = generateBotEd25519KeyPair();
    const nodeKey = generateBotEd25519KeyPair();
    const adminDeviceKey = generateBotEd25519KeyPair();
    const platformId = "plat_cetus_sched";
    const platformOrigin = "https://platform.example.com";
    const nodeId = "bn_0123456789abcdef0123456789abcdef";
    const adminBotId = "bot_sched0123456789";
    const adminRegId = `reg_${b64urlEncode(randomBytes(16))}`;
    const adminDevId = "d_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const allowedModels = ["openai/gpt-4.1-vision"];

    const runtime = createBotRuntimeServer({
      config: {
        nodeId,
        platformId,
        platformOrigin,
        dataDir: dir,
        listenHost: "127.0.0.1",
        listenPort: 0,
        models: [{ id: "openai/gpt-4.1-vision", providerId: "openai", inputModalities: ["text", "image"] }],
        computer: {
          enabled: true,
          ownerAccountId: ADMIN_ACCOUNT_ID,
          internalListenHost: "127.0.0.1",
          internalListenPort: 0,
          authToken: STRONG_SECRET,
          maxSteps: 30,
          maxImageHistorySteps: 3,
          execEnabled: true,
        },
      },
      nodeKeyPair: nodeKey,
      getTime: () => ({ now: Date.now(), lastTrustedNow: baseNow, trusted: true }),
      modelResolver: () => createScriptedModel((controller, options) => {
        wakeTools = (Array.isArray(options.tools)
          ? options.tools.map(tool => tool.name)
          : Object.keys(options.tools ?? {})).sort();
        onWake();
        emitTextTurn(controller, "scheduled-ok");
      }),
      schedulerTickIntervalMs: 100,
    });
    t.after(async () => {
      await runtime.stop();
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    });

    const trust = botTrustState(platformId, gatewayKey.publicKeyB64Url, baseNow);
    runtime.ledger.advanceTrustedClock(baseNow, baseNow);
    runtime.ledger.saveTrustState(trust, baseNow);
    const cmd = {
      schemaVersion: 1,
      platformId,
      nodeId,
      botId: adminBotId,
      ownerAccountId: ADMIN_ACCOUNT_ID,
      operationId: `op_${b64urlEncode(randomBytes(16))}`,
      revision: 1,
      issuedAt: baseNow,
      expiresAt: baseNow + 60_000,
      change: { type: "upsert", displayName: "Sched Bot", avatar: null },
    };
    const def = runtime.ledger.beginPersonalOperation(cmd, "fixture");
    runtime.engine.loadPersonalBot(def);
    runtime.ledger.finishPersonalOperation({
      operationId: cmd.operationId,
      botId: adminBotId,
      revision: 1,
      status: "applied",
      descriptor: projectUserBotDescriptor(def, allowedModels, ["core", "search"]),
      error: null,
    });
    runtime.admission.applySignedPolicy(signBotEnvelope({
      schemaVersion: 1,
      purpose: "bot-policy",
      issuer: platformId,
      audience: { kind: "bot-node", nodeId },
      kid: botKid(gatewayKey.publicKeyB64Url),
      payload: {
        schemaVersion: 1,
        nodeId,
        policyRevision: 1,
        nodeStatus: "enabled",
        nodeApproval: "approved",
        nodeEpoch: 1,
        issuedAt: baseNow - 1_000,
        expiresAt: baseNow + 300_000,
        bots: [{ botId: adminBotId, status: "enabled", definitionRevision: 1, allowedModels, capabilityPacks: ["core"] }],
        accountPolicies: [{
          accountId: ADMIN_ACCOUNT_ID,
          policyRevision: 1,
          status: "enabled",
          allowedModels,
          defaultModel: allowedModels[0],
          permissions: { search: false, browser: false, schedules: true, connectors: false, computer: true },
          quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
        }],
        grants: [{ botId: adminBotId, accountId: ADMIN_ACCOUNT_ID, role: "user", status: "enabled", grantEpoch: 1 }],
        subjectEpochs: [{
          nodeId,
          botId: adminBotId,
          accountId: ADMIN_ACCOUNT_ID,
          registrationId: adminRegId,
          deviceId: adminDevId,
          devicePublicKey: adminDeviceKey.publicKeyB64Url,
          deviceKeyFingerprint: adminDeviceKey.fingerprint,
          accountStatus: "active",
          registrationStatus: "enabled",
          registrationApproval: "approved",
          authEpoch: { node: 1, account: 1, botGrant: 1, registration: 1 },
        }],
        revokedLoginSessions: [],
      },
    }, gatewayKey.privateKey));

    await runtime.start();
    const daemon = await connectMockDaemon(runtime.computerBridge.url, STRONG_SECRET, async () => ({ ok: true }));
    t.after(() => daemon.close());

    await runtime.engine.createSchedule(
      {
        nodeId,
        botId: adminBotId,
        accountId: ADMIN_ACCOUNT_ID,
        threadId: botMainThreadId(adminBotId, ADMIN_ACCOUNT_ID),
        botGrantEpoch: 1,
        personalDefinitionRevision: 1,
        allowedModels,
        defaultModel: allowedModels[0],
        permissions: { search: false, browser: false, schedules: true, connectors: false, computer: true },
        capabilityPacks: ["core"],
        quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
      },
      {
        name: "unattended-check",
        prompt: "run unattended check",
        runAt: Date.now() + 250,
      },
    );

    await Promise.race([
      woke,
      delay(6_000).then(() => { throw new Error("scheduled wake did not fire"); }),
    ]);
    assert.ok(Array.isArray(wakeTools));
    assert.equal(
      wakeTools.some(name => name.startsWith("bot_computer_")),
      false,
      `unattended schedule MUST NEVER mount bot_computer_* tools, got: ${JSON.stringify(wakeTools)}`,
    );
  });

  test("M4.1: classifyComputerExecRisk enforces L0/L1/L2/L3 boundary matrix and fail-safe downgrades", () => {
    // L0: hard-blocked redlines
    for (const input of [
      { command: "sudo ls" },
      { bin: "cat", args: ["/Users/alice/.ssh/id_rsa"] },
      { command: "security find-generic-password -s foo" },
      { command: "tccutil reset All" },
    ]) {
      const res = classifyComputerExecRisk(input);
      assert.equal(res.level, "blocked", `expected L0 blocked for ${JSON.stringify(input)}, got ${JSON.stringify(res)}`);
    }

    // L1: strict readonly whitelist
    for (const input of [
      { bin: "ls", args: ["-la"] },
      { command: "pwd" },
      { command: "whoami" },
      { command: "uname -a" },
      { command: "sw_vers" },
      { command: "df -h" },
      { command: "du -sh ." },
      { command: "vm_stat" },
      { command: "sysctl hw.memsize" },
      { command: "ps aux" },
      { command: "top -l 1" },
      { command: "which node" },
      { command: "cat README.md" },
      { command: "head -n 20 package.json" },
      { command: "tail -n 20 package.json" },
      { command: "wc -l package.json" },
      { command: "stat package.json" },
      { command: "file package.json" },
      { command: "rg hello src" },
      { command: "grep hello package.json" },
      { command: "find . -maxdepth 2 -name '*.ts'" },
      { command: "git status" },
      { command: "git log -n 5" },
      { command: "git diff" },
      { command: "git branch" },
      { command: "git show HEAD --stat" },
      { command: "git rev-parse HEAD" },
      { command: "brew list" },
      { command: "brew --version" },
      { command: "docker ps" },
      { command: "colima status" },
      { command: "ls -la | grep package | wc -l" },
      { command: "pwd && git status" },
    ]) {
      const res = classifyComputerExecRisk(input);
      assert.equal(res.level, "readonly", `expected L1 readonly for ${JSON.stringify(input)}, got ${JSON.stringify(res)}`);
    }

    // Fail-safe downgrades: redirects, substitutions, unsafe flags/chains MUST NOT be L1
    for (const input of [
      { command: "ls > out.txt" },
      { command: "cat a >> b" },
      { command: "ls $(pwd)" },
      { command: "ls `pwd`" },
      { command: "cat $HOME/notes.txt" },
      { command: "find . -delete" },
      { command: "find . -exec rm {} \\;" },
      { command: "sysctl -w kern.maxfiles=100" },
      { command: "git -c core.sshCommand=evil status" },
      { command: "top -l 5" },
      { command: "ls | tee out.txt" },
      { command: "pwd && pnpm test" },
      { command: "env" },
      { bin: "echo", args: ["hello"] },
    ]) {
      const res = classifyComputerExecRisk(input);
      assert.notEqual(res.level, "readonly", `must NOT be L1 readonly: ${JSON.stringify(input)}`);
    }

    // L3: destructive, system, network, unsafe inline shell/code
    for (const input of [
      { command: "rm foo.txt" },
      { command: "rmdir tmp" },
      { command: "chmod 755 run.sh" },
      { command: "chown root:wheel a" },
      { command: "kill -9 12345" },
      { command: "pkill node" },
      { command: "killall Safari" },
      { command: "launchctl list" },
      { command: "pmset -g" },
      { command: "diskutil list" },
      { command: "networksetup -listallnetworkservices" },
      { command: "defaults write com.apple.dock autohide -bool true" },
      { command: "osascript -e 'beep'" },
      { command: "curl https://example.com" },
      { command: "wget https://example.com" },
      { command: "scp a.txt host:/tmp" },
      { command: "rsync -av a b" },
      { command: "ssh user@host" },
      { command: "git push origin main" },
      { command: "npm publish" },
      { command: "pnpm publish" },
      { command: "brew uninstall jq" },
      { command: "sh -c 'echo hi'" },
      { command: "node -e 'require(\"fs\").writeFileSync(\"x\",\"1\")'" },
      { command: "python3 -c 'import urllib.request'" },
    ]) {
      const res = classifyComputerExecRisk(input);
      assert.equal(res.level, "high_risk", `expected L3 high_risk for ${JSON.stringify(input)}, got ${JSON.stringify(res)}`);
    }

    // L2: standard local actions
    for (const input of [
      { bin: "echo", args: ["hello-mac-mini"] },
      { command: "git add ." },
      { command: "git commit -m 'msg'" },
      { command: "pnpm test" },
      { command: "mkdir -p tmp/work" },
      { command: "open -a Safari" },
    ]) {
      const res = classifyComputerExecRisk(input);
      assert.equal(res.level, "standard", `expected L2 standard for ${JSON.stringify(input)}, got ${JSON.stringify(res)}`);
    }
  });

  test("M4.1: formatComputerToolProgressSummary generates concise redacted summaries <= 120 chars", () => {
    const execStart = formatComputerToolProgressSummary("bot_computer_exec", "started", {
      command: "curl -H 'Authorization: Bearer sk-1234567890abcdef' https://user:secretpass@api.example.com/v1?token=abc987654321",
    });
    assert.ok(execStart && execStart.length <= 120);
    assert.equal(execStart.includes("sk-1234567890abcdef"), false);
    assert.equal(execStart.includes("secretpass"), false);
    assert.equal(execStart.includes("abc987654321"), false);

    assert.equal(
      formatComputerToolProgressSummary("bot_computer_exec", "completed", { bin: "git", args: ["status"] }, { ok: true, exitCode: 0 }),
      "git status · exit 0",
    );
    assert.equal(
      formatComputerToolProgressSummary("bot_computer_exec", "failed", { bin: "pnpm", args: ["test"] }, { ok: false, exitCode: 2 }),
      "pnpm test · exit 2",
    );
    assert.equal(
      formatComputerToolProgressSummary("bot_computer_exec", "failed", { command: "sleep 60" }, { ok: false, timedOut: true }),
      "sleep 60 · 已超时",
    );
    assert.match(
      formatComputerToolProgressSummary("bot_computer_exec", "failed", { command: "sudo ls" }, { error: true, code: "computer/exec-denied", rule: "privilege_escalation" }) ?? "",
      /已拦截\(privilege_escalation\)/,
    );
    assert.equal(
      formatComputerToolProgressSummary("bot_computer_mouse", "started", { action: "click", x: 640, y: 400 }),
      "点击 (640, 400)",
    );
    assert.equal(
      formatComputerToolProgressSummary("bot_computer_app", "started", { action: "launch", appName: "Safari" }),
      "打开 Safari",
    );
    assert.equal(
      formatComputerToolProgressSummary("bot_computer_observe", "completed", {}, { frontmostApp: "Safari" }),
      "截屏完成 · Safari",
    );

    const longSanitized = sanitizeToolProgressText(`OPENAI_API_KEY=sk-proj-supersecret ${"x".repeat(200)}`);
    assert.ok(longSanitized.length <= 120);
    assert.equal(longSanitized.includes("supersecret"), false);
  });

  test("M4.1: smart policy auto-approves L1, supports L2 turn grant expiring across turns, keeps L3 always prompted, and emits tool summaries", async t => {
    let step = 0;
    const daemonExecs = [];
    const harness = createComputerHarness(controller => {
      step++;
      if (step === 1) {
        // Turn 1, Step 1: L1 readonly -> auto-approved
        emitToolCallTurn(controller, "tc_l1", "bot_computer_exec", { bin: "ls", args: ["-la"] });
      } else if (step === 2) {
        // Turn 1, Step 2: L2 standard -> prompts with allowTurnGrant: true -> admin approves with grantScope: "turn"
        emitToolCallTurn(controller, "tc_l2_a", "bot_computer_exec", { bin: "echo", args: ["first-l2"] });
      } else if (step === 3) {
        // Turn 1, Step 3: L2 standard -> auto-approved by turn grant
        emitToolCallTurn(controller, "tc_l2_b", "bot_computer_exec", { bin: "echo", args: ["second-l2"] });
      } else if (step === 4) {
        // Turn 1, Step 4: L3 high_risk -> MUST still prompt with allowTurnGrant !== true
        emitToolCallTurn(controller, "tc_l3", "bot_computer_exec", { bin: "curl", args: ["https://example.com"] });
      } else if (step === 5) {
        emitTextTurn(controller, "turn1-done");
      } else if (step === 6) {
        // Turn 2, Step 1: L2 standard -> turn grant MUST have expired -> prompts again
        emitToolCallTurn(controller, "tc_turn2_l2", "bot_computer_exec", { bin: "echo", args: ["turn2-l2"] });
      } else {
        emitTextTurn(controller, "turn2-done");
      }
    });
    t.after(() => harness.cleanup());

    const { url } = await harness.runtime.start();
    const daemon = await connectMockDaemon(harness.runtime.computerBridge.url, STRONG_SECRET, async (method, params) => {
      if (method === "computer/exec") {
        daemonExecs.push(params);
        return { ok: true, exitCode: 0, stdout: "ok\n", stderr: "", truncated: false, timedOut: false, durationMs: 4 };
      }
      return { ok: true };
    });
    t.after(() => daemon.close());

    const client = createWsTestClient(url);
    await client.waitOpen();
    t.after(() => client.close());
    const accepted = await client.handshake(harness.createAppClient("admin").appClient);
    assert.equal(accepted.context.computer.botEnabled, true);
    assert.equal(accepted.context.computer.execPolicy, "smart");

    // Turn 1
    const send1 = await client.rpc("bot/turn/send", { requestId: "req_smart_1", text: "run tiered execs" });
    assert.equal(send1.ok, true);

    // First confirmation MUST be tc_l2_a (tc_l1 was auto-approved!) with allowTurnGrant: true
    const confirmL2 = await client.waitForFrame(f => f.t === "bot/confirm/request");
    assert.equal(confirmL2.confirmation.toolCallId, "tc_l2_a");
    assert.equal(confirmL2.confirmation.allowTurnGrant, true);

    const resL2 = await client.rpc("bot/confirm/respond", {
      confirmId: confirmL2.confirmation.confirmId,
      turnId: confirmL2.turnId,
      toolCallId: confirmL2.confirmation.toolCallId,
      argsDigest: confirmL2.confirmation.argsDigest,
      decision: { approved: true, grantScope: "turn" },
    });
    assert.equal(resL2.ok, true);

    // Second confirmation MUST skip tc_l2_b and prompt for tc_l3 with allowTurnGrant !== true
    const confirmL3 = await client.waitForFrame(
      f => f.t === "bot/confirm/request" && f.confirmation.toolCallId !== "tc_l2_a",
    );
    assert.equal(confirmL3.confirmation.toolCallId, "tc_l3");
    assert.equal(confirmL3.confirmation.allowTurnGrant, undefined);

    const resL3 = await client.rpc("bot/confirm/respond", {
      confirmId: confirmL3.confirmation.confirmId,
      turnId: confirmL3.turnId,
      toolCallId: confirmL3.confirmation.toolCallId,
      argsDigest: confirmL3.confirmation.argsDigest,
      decision: { approved: true },
    });
    assert.equal(resL3.ok, true);

    const term1 = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === send1.value.turnId);
    assert.equal(term1.status, "completed");
    assert.equal(daemonExecs.length, 4);

    // Inspect remaining queued frames from Turn 1: zero extra confirm requests, and L1 progress has summary
    const turn1Frames = client.drainQueued();
    assert.equal(
      turn1Frames.filter(f => f.t === "bot/confirm/request").length,
      0,
      "L1 and second L2 must be auto-approved without extra confirmation cards",
    );
    const completedL1 = turn1Frames.find(f => f.t === "bot/tool/progress" && f.toolCallId === "tc_l1" && f.phase === "completed");
    assert.equal(completedL1?.summary, "ls -la · exit 0");

    // Turn 2: L2 MUST prompt again because turn grant is turn-scoped
    const send2 = await client.rpc("bot/turn/send", { requestId: "req_smart_2", text: "second turn l2" });
    assert.equal(send2.ok, true);
    const confirmTurn2 = await client.waitForFrame(
      f => f.t === "bot/confirm/request" && f.turnId === send2.value.turnId,
    );
    assert.equal(confirmTurn2.confirmation.toolCallId, "tc_turn2_l2");
    assert.equal(confirmTurn2.confirmation.allowTurnGrant, true);

    await client.rpc("bot/confirm/respond", {
      confirmId: confirmTurn2.confirmation.confirmId,
      turnId: confirmTurn2.turnId,
      toolCallId: confirmTurn2.confirmation.toolCallId,
      argsDigest: confirmTurn2.confirmation.argsDigest,
      decision: { approved: true },
    });
    const term2 = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === send2.value.turnId);
    assert.equal(term2.status, "completed");

    // Verify audit records captured auto_approved:readonly and auto_approved:turn_grant
    const auditRows = harness.runtime.ledger.listAudit(50);
    assert.ok(auditRows.some(r => r.event === "capability.computer.exec_approval" && r.outcome === "auto_approved:readonly"));
    assert.ok(auditRows.some(r => r.event === "capability.computer.exec_approval" && r.outcome === "auto_approved:turn_grant"));
  });

  test("M4.1: per-Bot computer settings enforce auto_safe, always_ask, botEnabled=false isolation, and non-admin denial", async t => {
    let step = 0;
    let lastTurnToolNames = [];
    const daemonExecs = [];
    const harness = createComputerHarness((controller, options) => {
      step++;
      lastTurnToolNames = Object.keys(options.tools ?? {});
      if (step === 1) {
        // Under auto_safe: L2 auto-executes without confirmation
        emitToolCallTurn(controller, "tc_auto_l2", "bot_computer_exec", { bin: "echo", args: ["auto-safe-l2"] });
      } else if (step === 2) {
        emitTextTurn(controller, "auto-safe-done");
      } else if (step === 3) {
        // Under always_ask: L1 prompts WITHOUT allowTurnGrant
        emitToolCallTurn(controller, "tc_ask_l1", "bot_computer_exec", { bin: "ls", args: ["-la"] });
      } else if (step === 4) {
        emitTextTurn(controller, "always-ask-done");
      } else {
        // Under botEnabled = false: zero computer tools mounted
        emitTextTurn(controller, "disabled-done");
      }
    });
    t.after(() => harness.cleanup());

    const { url } = await harness.runtime.start();
    const daemon = await connectMockDaemon(harness.runtime.computerBridge.url, STRONG_SECRET, async (method, params) => {
      if (method === "computer/exec") {
        daemonExecs.push(params);
        return { ok: true, exitCode: 0, stdout: "ok\n", stderr: "", truncated: false, timedOut: false, durationMs: 3 };
      }
      if (method === "computer/stream/open") {
        return {
          sessionId: "cs_1",
          ticket: b64urlEncode(randomBytes(32)),
          expiresAt: Date.now() + 30_000,
          tailnetUrl: "wss://100.102.47.126:18790/computer/v1/stream",
          spkiFingerprint: b64urlEncode(randomBytes(32)),
          display: { width: 1280, height: 800 },
          controlMode: "idle",
        };
      }
      return { ok: true };
    });
    t.after(() => daemon.close());

    // Non-admin MUST be denied settings/get and settings/set
    const otherClient = createWsTestClient(url);
    await otherClient.waitOpen();
    t.after(() => otherClient.close());
    await otherClient.handshake(harness.createAppClient("other").appClient);
    const otherGet = await otherClient.rpc("bot/computer/settings/get", {});
    assert.equal(otherGet.ok, false);
    assert.equal(otherGet.error.code, "permission/denied");
    const otherSet = await otherClient.rpc("bot/computer/settings/set", { enabled: false });
    assert.equal(otherSet.ok, false);
    assert.equal(otherSet.error.code, "permission/denied");

    // Admin connects
    const adminClient = createWsTestClient(url);
    await adminClient.waitOpen();
    t.after(() => adminClient.close());
    await adminClient.handshake(harness.createAppClient("admin").appClient);

    // 1) Switch to auto_safe -> L2 auto-approved without confirmation card
    const setAuto = await adminClient.rpc("bot/computer/settings/set", { execPolicy: "auto_safe" });
    assert.equal(setAuto.ok, true);
    assert.equal(setAuto.value.execPolicy, "auto_safe");
    assert.equal(setAuto.value.enabled, true);

    const sendAuto = await adminClient.rpc("bot/turn/send", { requestId: "req_pol_1", text: "run auto_safe" });
    assert.equal(sendAuto.ok, true);
    const termAuto = await adminClient.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sendAuto.value.turnId);
    assert.equal(termAuto.status, "completed");
    const autoFrames = adminClient.drainQueued();
    assert.deepEqual(
      autoFrames.filter(f => f.t === "bot/confirm/request"),
      [],
      "auto_safe must auto-approve L2 without confirmation cards",
    );
    assert.equal(daemonExecs.length, 1);

    // 2) Switch to always_ask -> L1 MUST prompt with allowTurnGrant omitted
    const setAsk = await adminClient.rpc("bot/computer/settings/set", { execPolicy: "always_ask" });
    assert.equal(setAsk.ok, true);
    assert.equal(setAsk.value.execPolicy, "always_ask");

    const sendAsk = await adminClient.rpc("bot/turn/send", { requestId: "req_pol_2", text: "run always_ask" });
    assert.equal(sendAsk.ok, true);
    const confirmAsk = await adminClient.waitForFrame(f => f.t === "bot/confirm/request" && f.turnId === sendAsk.value.turnId);
    assert.equal(confirmAsk.confirmation.toolCallId, "tc_ask_l1");
    assert.equal(confirmAsk.confirmation.allowTurnGrant, undefined);
    await adminClient.rpc("bot/confirm/respond", {
      confirmId: confirmAsk.confirmation.confirmId,
      turnId: confirmAsk.turnId,
      toolCallId: confirmAsk.confirmation.toolCallId,
      argsDigest: confirmAsk.confirmation.argsDigest,
      decision: { approved: true },
    });
    const termAsk = await adminClient.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sendAsk.value.turnId);
    assert.equal(termAsk.status, "completed");

    // 3) Disable computer control for this Bot -> tools unmounted, stream/open & control rejected
    const setDisabled = await adminClient.rpc("bot/computer/settings/set", { enabled: false });
    assert.equal(setDisabled.ok, true);
    assert.equal(setDisabled.value.enabled, false);

    const statusRes = await adminClient.rpc("bot/computer/status", {});
    assert.equal(statusRes.ok, true);
    assert.equal(statusRes.value.context.botEnabled, false);
    assert.equal(statusRes.value.context.execPolicy, "always_ask");

    const streamDenied = await adminClient.rpc("bot/computer/stream/open", {});
    assert.equal(streamDenied.ok, false);
    assert.equal(streamDenied.error.code, "permission/denied");

    const ctrlDenied = await adminClient.rpc("bot/computer/control", { action: "takeover" });
    assert.equal(ctrlDenied.ok, false);
    assert.equal(ctrlDenied.error.code, "permission/denied");

    const sendDisabled = await adminClient.rpc("bot/turn/send", { requestId: "req_pol_3", text: "hello without computer" });
    assert.equal(sendDisabled.ok, true);
    const termDisabled = await adminClient.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sendDisabled.value.turnId);
    assert.equal(termDisabled.status, "completed");
    assert.equal(
      lastTurnToolNames.some(name => name.startsWith("bot_computer_")),
      false,
      `disabled Bot MUST NOT mount bot_computer_* tools, got ${JSON.stringify(lastTurnToolNames)}`,
    );
  });

  test("CET-16: distinguishes delivery_failed, delivered_no_change, delivered_changed, and surfaces capture errors", async t => {
    const scenarios = [
      { name: "blocked", mode: "throw", code: "computer/blocked-app" },
      { name: "no-change-disabled", mode: "ok", res: { ok: true, deliveryMethod: "post_to_pid", stateChanged: false, frameChanged: false, hitRole: "AXButton", hitTitle: "确定", hitEnabled: false } },
      { name: "no-change-frame-only", mode: "ok", res: { ok: true, deliveryMethod: "post_to_pid", frameChanged: false } },
      { name: "changed", mode: "ok", res: { ok: true, deliveryMethod: "ax_press", stateChanged: true, frameChanged: true, hitRole: "AXButton", hitTitle: "确定", hitEnabled: true } },
      { name: "capture-error", mode: "ok", res: { ok: true, deliveryMethod: "ax_press", stateChanged: true, postActionCaptureError: "computer/screen-locked" } },
      { name: "frame-changed-only", mode: "ok", res: { ok: true, deliveryMethod: "post_to_pid", stateChanged: false, frameChanged: true, hitRole: "AXButton", hitTitle: "1", hitEnabled: true } },
    ];
    let current = scenarios[0];
    const harness = createComputerHarness((controller) => {
      emitTextTurn(controller, "ok");
    });
    t.after(() => harness.cleanup());
    await harness.runtime.start();
    const daemon = await connectMockDaemon(harness.runtime.computerBridge.url, STRONG_SECRET, async (method) => {
      if (method === "computer/mouse") {
        if (current.mode === "throw") {
          const err = new Error("blocked");
          err.code = current.code;
          throw err;
        }
        return current.res;
      }
      return { ok: true };
    });
    t.after(() => daemon.close());

    const mounted = mountAdminComputerTools({
      scope: {
        nodeId: harness.runtime.config.nodeId,
        botId: harness.adminBotId,
        accountId: ADMIN_ACCOUNT_ID,
        threadId: botMainThreadId(harness.adminBotId, ADMIN_ACCOUNT_ID),
        botGrantEpoch: 1,
        personalDefinitionRevision: 1,
        allowedModels: ["openai/gpt-4.1-vision"],
        defaultModel: "openai/gpt-4.1-vision",
        permissions: { search: true, browser: false, schedules: true, connectors: false, computer: true },
        capabilityPacks: ["core"],
        quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
      },
      computerConfig: {
        enabled: true,
        ownerAccountId: ADMIN_ACCOUNT_ID,
        internalListenHost: "127.0.0.1",
        internalListenPort: 0,
        authToken: STRONG_SECRET,
        maxSteps: 30,
        maxImageHistorySteps: 3,
        execEnabled: true,
      },
      bridge: harness.runtime.computerBridge,
      ledger: harness.runtime.ledger,
      supportsImages: true,
      unattended: false,
      signal: new AbortController().signal,
      now: () => Date.now(),
      onFrame: () => {},
      waitForTakeoverRelease: async () => ({ waited: false, observe: null }),
    });

    const mouseTool = mounted.tools.bot_computer_mouse;
    assert.ok(mouseTool);

    current = scenarios[0];
    const rBlocked = await mouseTool.execute({ action: "click", x: 100, y: 100 });
    assert.equal(rBlocked.error, true);
    assert.equal(rBlocked.delivered, false);
    assert.equal(rBlocked.outcome, "delivery_failed");
    assert.equal(rBlocked.code, "computer/blocked-app");

    current = scenarios[1];
    const rNoChange = await mouseTool.execute({ action: "click", x: 100, y: 100 });
    assert.equal(rNoChange.ok, true);
    assert.equal(rNoChange.delivered, true);
    assert.equal(rNoChange.outcome, "delivered_no_change");
    assert.equal(rNoChange.stateChanged, false);
    assert.equal(rNoChange.hitEnabled, false);
    assert.match(rNoChange.summary, /no control or screen change/i);
    assert.match(rNoChange.summary, /disabled/i);

    current = scenarios[2];
    const rFrameOnly = await mouseTool.execute({ action: "click", x: 100, y: 100 });
    assert.equal(rFrameOnly.outcome, "delivered_no_change");
    assert.equal(rFrameOnly.frameChanged, false);

    current = scenarios[3];
    const rChanged = await mouseTool.execute({ action: "click", x: 100, y: 100 });
    assert.equal(rChanged.ok, true);
    assert.equal(rChanged.delivered, true);
    assert.equal(rChanged.outcome, "delivered_changed");
    assert.equal(rChanged.deliveryMethod, "ax_press");
    assert.equal(rChanged.stateChanged, true);

    current = scenarios[4];
    const rCapErr = await mouseTool.execute({ action: "click", x: 100, y: 100 });
    assert.equal(rCapErr.ok, true);
    assert.equal(rCapErr.postActionCaptureError, "computer/screen-locked");
    assert.match(rCapErr.summary, /screenshot failed/i);

    current = scenarios[5];
    const rFrameChanged = await mouseTool.execute({ action: "click", x: 100, y: 100 });
    assert.equal(rFrameChanged.ok, true);
    assert.equal(rFrameChanged.delivered, true);
    assert.equal(rFrameChanged.outcome, "delivered_changed");
    assert.equal(rFrameChanged.stateChanged, false);
    assert.equal(rFrameChanged.frameChanged, true);
  });

  test("CET-16: GUI-only turn without bot_computer_exec still injects COMPUTER_VISION_GUIDANCE", async t => {
    const observedToolsByCall = [];
    const observedSystemByCall = [];
    const harness = createComputerHarness((controller, options) => {
      const toolNames = (Array.isArray(options.tools)
        ? options.tools.map(t => t.name)
        : Object.keys(options.tools ?? {})).sort();
      observedToolsByCall.push(toolNames);
      const sysText = (options.prompt ?? [])
        .filter(m => m.role === "system")
        .map(m => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");
      observedSystemByCall.push(sysText);
      emitTextTurn(controller, "done");
    }, { execEnabled: false, p2: { dynamic: true } });
    t.after(() => harness.cleanup());

    const { url } = await harness.runtime.start();
    const daemon = await connectMockDaemon(harness.runtime.computerBridge.url, STRONG_SECRET, async () => ({ ok: true }));
    t.after(() => daemon.close());

    const adminClient = createWsTestClient(url);
    await adminClient.waitOpen();
    t.after(() => adminClient.close());
    const adminAccepted = await adminClient.handshake(harness.createAppClient("admin").appClient);
    assert.equal(adminAccepted.t, "bot/accepted");

    const turn = await adminClient.rpc("bot/turn/send", {
      requestId: "req_cet16_gui_only",
      text: "点击确定",
      modelOverride: "openai/gpt-4.1-vision",
    });
    assert.equal(turn.ok, true);
    await adminClient.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === turn.value.turnId);
    const tools = observedToolsByCall.pop();
    const sys = observedSystemByCall.pop();
    assert.equal(tools.includes("bot_computer_mouse"), true);
    assert.equal(tools.includes("bot_computer_observe"), true);
    assert.equal(tools.includes("bot_computer_exec"), false);
    assert.match(sys, /inspect the latest injected screenshot before clicking/i);
  });
});
