/**
 * M3 automated test suite for Admin Mac Computer Control (`apps/mobile/`):
 *  - `BOT_CAP_COMPUTER` negotiation and strict hiding for non-admin / older nodes;
 *  - `BotStore` 4 computer RPCs (`status`, `stream/open`, `stream/close`, `control`),
 *    strict response validation, real-time `bot/computer/state` push frames, and
 *    immediate state cleanup + `stopComputerStreams()` on switch / disconnect / logout / revoke;
 *  - `BotCache` zero-secret persistence red line (never stores ticket, tailnetUrl, SPKI, profile, or frames);
 *  - On-demand Tailnet activation via `PlatformOverlay.acquireTemporaryOverlay()`;
 *  - Older APK graceful degradation (`detectNativeBotComputerSupport`);
 *  - Chinese tool/confirmation/capsule/9 error code presentation + diagnostics whitelist;
 *  - Offline Canvas viewer HTML zero-egress/zero-secret check, 17B big-endian video header parser,
 *    WebView URL allowlist, close codes (`4001`/`4003`/`4008`/`4009`), and RN <-> WebView message validators.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { WebSocketServer } from "ws";
import {
  BOT_CAP_COMPUTER,
  BOT_CAP_CORE,
  BOT_DEFAULT_LIMITS,
  BOT_PROTOCOL_PATH,
  BOT_PROTOCOL_VERSION,
  b64urlEncode,
  botSigningBytes,
  computeBotBindingId,
  computeBotOfferDigest,
  encodeBotFrame,
  parseBotClientFrame,
  parseBotHandshakeFrame,
  randomBytes,
  verifyBotAppProof,
} from "@dsh-mobile/protocol";
import { PlatformOverlay } from "../src/agent/platform-overlay.ts";
import { platformEd25519Verify } from "../src/agent/platform-verify.ts";
import {
  BOT_COMPUTER_QUICK_KEYS,
  BOT_COMPUTER_VIDEO_FRAME_TYPE,
  BOT_COMPUTER_VIDEO_HEADER_BYTES,
  buildViewerCommandScript,
  clampDisplayCoord,
  decodeBotComputerVideoHeader,
  describeComputerStreamClose,
  detectNativeBotComputerSupport,
  isAllowedBotComputerNavigation,
  parseViewerInboundMessage,
} from "../src/computer/policy.ts";
import { buildBotComputerViewerHtml } from "../src/computer/viewer.ts";
import { safePlatformCode } from "../src/contracts/platform-diagnostics.ts";
import { BotCache } from "../src/store/bot-cache.ts";
import { BotStore, humanizeBotRpcError } from "../src/store/bot-store.ts";
import { BOT_CLIENT_CAPS } from "../src/transport/bot-connection.ts";
import { createNodePublicWssTransport } from "../src/transport/public-wss-node.ts";
import {
  describeBotComputerCapsule,
  describeBotComputerModalStatus,
  describeBotComputerStatusStrip,
  formatBotConfirmation,
  humanizeBotComputerError,
  humanizeBotTool,
  isBotComputerToolName,
  shouldShowBotComputerEntry,
} from "../src/ui/codex/bot-ui-helpers.ts";
import { createNodeDeviceCrypto } from "./support/node.ts";

function rawPublicKey(keyObject) {
  const der = keyObject.export({ type: "spki", format: "der" });
  return new Uint8Array(der.subarray(der.length - 32));
}

function sha256Hex(bytes) {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

function createMemoryStore() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async set(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

function signBotEnvelope(unsigned, privateKey) {
  const bytes = botSigningBytes(unsigned);
  const sig = nodeSign(null, Buffer.from(bytes), privateKey);
  return { ...unsigned, signature: b64urlEncode(new Uint8Array(sig)) };
}

function sampleTrustedTime() {
  // Two separate reads can cross a millisecond boundary and simulate a rollback.
  const now = Date.now();
  return { now, lastTrustedNow: now, trusted: true };
}

async function waitFor(predicate, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

const SAMPLE_PROFILE = {
  collectedAt: 1_735_000_000_000,
  osVersion: "macOS 26.6.2 (25G83)",
  chip: "Apple M4",
  cpuCores: 10,
  memoryGb: 24,
  memoryFreeGb: 12.5,
  disks: [{ mountPoint: "/", totalGb: 512, freeGb: 210.4 }],
  display: { width: 1280, height: 800, scale: 1, virtualReady: true, screenLocked: false },
  tcc: { screenCapture: true, accessibility: true, postEvent: true },
  frontmostApp: "Safari",
  botDisplayWindows: [{ app: "Safari", title: "Example Page" }],
  installedApps: ["Safari", "Terminal"],
  availableClis: ["git", "node", "pnpm"],
};

const SAMPLE_SPKI = "A".repeat(43);
const SAMPLE_TICKET = "secret_stream_ticket_0123456789abcdef0123456789";
const SAMPLE_TAILNET_URL = "wss://100.102.47.126:8790/computer/v1/stream";

async function createComputerBotHarness(t, options = {}) {
  const platformId = "plat_computer_m3";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_" + "a".repeat(32);
  const botId = options.botId ?? "assistant";
  const secondBotId = "second_bot";
  const accountId = "acc_" + b64urlEncode(randomBytes(16));
  const loginSessionId = "ls_" + b64urlEncode(randomBytes(16));
  const registrationId = "reg_" + b64urlEncode(randomBytes(16));

  const issuerKey = generateKeyPairSync("ed25519");
  const issuerKid = sha256Hex(rawPublicKey(issuerKey.publicKey));
  const nodeKey = generateKeyPairSync("ed25519");
  const nodePub = rawPublicKey(nodeKey.publicKey);
  const nodeKeyFp = sha256Hex(nodePub);

  const crypto = createNodeDeviceCrypto();
  const identity = await crypto.ensureIdentity();
  const deviceKeyFingerprint = sha256Hex(Buffer.from(identity.publicKeyB64url, "base64url"));

  let computerEnabled = options.computerEnabled ?? true;
  let advertiseCap = options.advertiseCap ?? computerEnabled;
  let computerContext = options.computerContext ?? {
    enabled: true,
    daemonOnline: true,
    displayReady: true,
    screenLocked: false,
    tccReady: true,
    execEnabled: true,
    controlMode: "idle",
    display: { width: 1280, height: 800 },
  };
  let corruptNextOpenResponse = false;
  let observedOfferCaps = [];
  const rpcCalls = [];
  const activeSockets = new Set();

  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", path: BOT_PROTOCOL_PATH });
  await new Promise(resolve => wss.once("listening", resolve));
  const wsPort = wss.address().port;
  t.after(async () => {
    for (const sock of activeSockets) {
      try { sock.terminate(); } catch { /* ignore */ }
    }
    await new Promise(resolve => wss.close(resolve));
  });

  wss.on("connection", ws => {
    activeSockets.add(ws);
    ws.on("close", () => activeSockets.delete(ws));
    let phase = "await_offer";
    let expectedOffer = null;
    let issuedChallenge = null;

    ws.on("message", raw => {
      const text = raw.toString("utf8");
      if (phase === "await_offer") {
        const frame = parseBotHandshakeFrame(JSON.parse(text));
        assert.ok(frame && frame.t === "bot/offer");
        expectedOffer = frame;
        observedOfferCaps = [...frame.caps];
        const offerDigest = computeBotOfferDigest(frame, sha256Hex);
        const now = Date.now();
        issuedChallenge = {
          schemaVersion: 1,
          challengeId: "ch_" + b64urlEncode(randomBytes(16)),
          nonce: b64urlEncode(randomBytes(32)),
          purpose: "bot-handshake",
          issuer: nodeId,
          audience: { kind: "device", deviceId: frame.binding.deviceId },
          subject: {
            nodeId,
            botId: frame.binding.botId,
            accountId: frame.binding.accountId,
            registrationId: frame.binding.registrationId,
            deviceId: frame.binding.deviceId,
          },
          origin: platformOrigin,
          path: BOT_PROTOCOL_PATH,
          offerDigest,
          connectionNonce: frame.connectionNonce,
          loginSessionId: frame.lease.payload.loginSessionId,
          leaseId: frame.binding.leaseId,
          bindingId: frame.binding.bindingId,
          issuedAt: now,
          expiresAt: now + 60_000,
        };
        const nodeProof = signBotEnvelope(
          {
            schemaVersion: 1,
            purpose: "node-proof",
            issuer: nodeId,
            audience: { kind: "device", deviceId: frame.binding.deviceId },
            kid: nodeKeyFp,
            payload: { schemaVersion: 1, challenge: issuedChallenge, keyFingerprint: nodeKeyFp },
          },
          nodeKey.privateKey,
        );
        phase = "await_hello";
        ws.send(encodeBotFrame({ t: "bot/challenge", proof: nodeProof }));
        return;
      }

      if (phase === "await_hello") {
        const frame = parseBotHandshakeFrame(JSON.parse(text));
        assert.ok(frame && frame.t === "bot/hello");
        const verified = verifyBotAppProof(frame.proof, {
          expectedChallenge: {
            ...issuedChallenge,
            audience: { kind: "bot-node", nodeId },
          },
          devicePublicKey: identity.publicKeyB64url,
          deviceKeyFingerprint,
          isChallengeConsumed: () => false,
          time: sampleTrustedTime(),
          verify: platformEd25519Verify,
          sha256Hex,
        });
        assert.equal(verified.ok, true, verified.error ?? 'app proof rejected');
        phase = "ready";
        const caps = [BOT_CAP_CORE];
        if (advertiseCap && expectedOffer.caps.includes(BOT_CAP_COMPUTER)) {
          caps.push(BOT_CAP_COMPUTER);
        }
        ws.send(
          encodeBotFrame({
            t: "bot/accepted",
            context: {
              protocolVersion: BOT_PROTOCOL_VERSION,
              schemaVersion: 1,
              nodeId,
              botId: expectedOffer.binding.botId,
              accountId,
              registrationId,
              deviceId: identity.deviceId,
              leaseId: expectedOffer.binding.leaseId,
              bindingId: expectedOffer.binding.bindingId,
              threadId: `main:${expectedOffer.binding.botId}:${accountId}`,
              authEpoch: expectedOffer.lease.payload.authEpoch,
              policyRevision: 1,
              leaseExpiresAt: Date.now() + 600_000,
              policyExpiresAt: Date.now() + 600_000,
              negotiatedCaps: caps,
              capabilityPacks: ["core"],
              selectedModel: "vision-pro",
              modelCatalog: ["vision-pro"],
              limits: {
                maxFrameBytes: BOT_DEFAULT_LIMITS.maxFrameBytes,
                maxAttachmentBytes: BOT_DEFAULT_LIMITS.maxAttachmentBytes,
                maxAttachmentChunkBytes: BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
                maxDeliverableChunkBytes: BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
                confirmationTtlMs: BOT_DEFAULT_LIMITS.confirmationTtlMs,
              },
              activeTurn: null,
              pendingConfirmations: [],
              ...(computerEnabled && expectedOffer.binding.botId === botId ? { computer: computerContext } : {}),
            },
          }),
        );
        return;
      }

      const frame = parseBotClientFrame(text);
      if (frame.t === "ping") {
        ws.send(encodeBotFrame({ t: "pong", at: Date.now() }));
        return;
      }
      if (frame.t !== "req") return;
      rpcCalls.push({ method: frame.method, args: frame.args });

      if (frame.method === "bot/history") {
        ws.send(encodeBotFrame({
          t: "res",
          id: frame.id,
          ok: true,
          value: {
            threadId: `main:${expectedOffer.binding.botId}:${accountId}`,
            items: [{ messageId: "m_1", role: "assistant", text: "你好，我可以协助操作 Mac mini。", createdAt: 1_735_000_001_000 }],
            hasMore: false,
            nextCursor: null,
          },
        }));
        return;
      }
      if (frame.method === "bot/schedule/list") {
        ws.send(encodeBotFrame({ t: "res", id: frame.id, ok: true, value: { schedules: [] } }));
        return;
      }
      if (frame.method === "bot/turn/send") {
        ws.send(encodeBotFrame({
          t: "res",
          id: frame.id,
          ok: true,
          value: { turnId: `turn_${Date.now()}`, status: "started" },
        }));
        return;
      }
      if (frame.method === "bot/computer/status") {
        ws.send(encodeBotFrame({
          t: "res",
          id: frame.id,
          ok: true,
          value: { context: computerContext, profile: SAMPLE_PROFILE },
        }));
        return;
      }
      if (frame.method === "bot/computer/stream/open") {
        if (corruptNextOpenResponse) {
          corruptNextOpenResponse = false;
          ws.send(encodeBotFrame({
            t: "res",
            id: frame.id,
            ok: true,
            value: {
              sessionId: "cs_bad",
              ticket: SAMPLE_TICKET,
              expiresAt: Date.now() + 30_000,
              tailnetUrl: "wss://evil.example.com:8790/computer/v1/stream",
              tlsSpkiSha256B64: SAMPLE_SPKI,
              display: { width: 1280, height: 800 },
              controlMode: "idle",
            },
          }));
          return;
        }
        ws.send(encodeBotFrame({
          t: "res",
          id: frame.id,
          ok: true,
          value: {
            sessionId: "cs_stream_01",
            ticket: SAMPLE_TICKET,
            expiresAt: Date.now() + 30_000,
            tailnetUrl: SAMPLE_TAILNET_URL,
            tlsSpkiSha256B64: SAMPLE_SPKI,
            display: { width: 1280, height: 800 },
            controlMode: computerContext.controlMode,
          },
        }));
        return;
      }
      if (frame.method === "bot/computer/stream/close") {
        ws.send(encodeBotFrame({
          t: "res",
          id: frame.id,
          ok: true,
          value: { closed: true, sessionId: frame.args.sessionId },
        }));
        return;
      }
      if (frame.method === "bot/computer/control") {
        const action = frame.args.action;
        const nextMode = action === "takeover" ? "human_takeover" : action === "release" ? "idle" : "estop";
        computerContext = {
          ...computerContext,
          controlMode: nextMode === "estop" ? "idle" : nextMode,
        };
        ws.send(encodeBotFrame({
          t: "res",
          id: frame.id,
          ok: true,
          value: {
            ok: true,
            action,
            controlMode: nextMode,
            ...(action === "estop" ? { abortedExecs: 1, releasedModifiers: 8 } : {}),
          },
        }));
        return;
      }
      if (frame.method === "bot/computer/settings/get") {
        ws.send(encodeBotFrame({
          t: "res",
          id: frame.id,
          ok: true,
          value: {
            enabled: computerContext.botEnabled !== false,
            execPolicy: computerContext.execPolicy ?? "smart",
            revision: 1,
          },
        }));
        return;
      }
      if (frame.method === "bot/computer/settings/set") {
        const nextEnabled = frame.args.enabled !== undefined ? frame.args.enabled : computerContext.botEnabled !== false;
        const nextPolicy = frame.args.execPolicy ?? computerContext.execPolicy ?? "smart";
        computerContext = {
          ...computerContext,
          botEnabled: nextEnabled,
          execPolicy: nextPolicy,
        };
        ws.send(encodeBotFrame({
          t: "res",
          id: frame.id,
          ok: true,
          value: {
            enabled: nextEnabled,
            execPolicy: nextPolicy,
            revision: 2,
          },
        }));
        return;
      }
      ws.send(encodeBotFrame({
        t: "res",
        id: frame.id,
        ok: false,
        error: { code: "protocol/unknown-method", message: `unhandled ${frame.method}`, retryable: false },
      }));
    });
  });

  const session = {
    platformId,
    platformOrigin,
    accountId,
    loginSessionId,
    deviceId: identity.deviceId,
    deviceKeyFingerprint,
    username: "admin",
    displayName: "Admin",
    role: "admin",
    sessionExpiresAt: Date.now() + 3_600_000,
    absoluteExpiresAt: Date.now() + 86_400_000,
  };
  let activeSession = session;
  let generation = { bootId: "boot-m3", connectionGeneration: 1, taskGeneration: 1 };
  let stopStreamsCount = 0;

  const account = {
    getAuthorizedSession: () => activeSession,
    currentGeneration: () => generation,
    ensureBusinessTime: async () => ({ ok: true, value: sampleTrustedTime() }),
    sampleTrustedTime,
    listBots: async () => ({
      ok: true,
      value: {
        supported: true,
        bots: [botId, secondBotId].map(id => ({
          nodeId,
          nodeDisplayName: "Mac mini Node",
          bot: {
            botId: id,
            displayName: id === botId ? "Mac 管理员助手" : "普通助手",
            description: "test",
            avatar: null,
            capabilityPacks: ["core"],
            allowedModels: ["vision-pro"],
          },
          role: "manager",
          grantEpoch: 3,
          presence: "online",
          presenceValidForMs: 30_000,
        })),
      },
    }),
    connectBot: async ({ nodeId: targetNodeId, botId: targetBotId, registrationId: regId }) => {
      const now = Date.now();
      const leaseId = "lease_" + b64urlEncode(randomBytes(16));
      const bindingId = computeBotBindingId(
        {
          platformId,
          platformOrigin,
          accountId,
          registrationId: regId,
          deviceId: identity.deviceId,
          deviceKeyFingerprint,
          nodeId: targetNodeId,
          nodeKeyFingerprint: nodeKeyFp,
          botId: targetBotId,
        },
        sha256Hex,
      );
      const binding = {
        schemaVersion: 1,
        nodeId: targetNodeId,
        botId: targetBotId,
        accountId,
        registrationId: regId,
        deviceId: identity.deviceId,
        platformId,
        platformOrigin,
        deviceKeyFingerprint,
        bindingId,
        transport: "public-wss",
        socketUrl: "wss://bot.example.com/bot/v1",
        tlsSpkiSha256B64: null,
        nodePublicKey: b64urlEncode(nodePub),
        nodeKeyFingerprint: nodeKeyFp,
        definitionRevision: 1,
        grantEpoch: 3,
        leaseId,
        expiresAt: now + 300_000,
      };
      const lease = signBotEnvelope(
        {
          schemaVersion: 1,
          purpose: "bot-lease",
          issuer: platformId,
          audience: { kind: "bot-node", nodeId: targetNodeId },
          kid: issuerKid,
          payload: {
            schemaVersion: 1,
            nodeId: targetNodeId,
            botId: targetBotId,
            accountId,
            registrationId: regId,
            deviceId: identity.deviceId,
            leaseId,
            loginSessionId,
            deviceKeyFingerprint,
            authEpoch: { account: 1, node: 1, registration: 1, botGrant: 3 },
            policyRevision: 1,
            issuedAt: now,
            expiresAt: now + 300_000,
            loginAbsoluteExpiresAt: session.absoluteExpiresAt,
          },
        },
        issuerKey.privateKey,
      );
      return { ok: true, value: { binding, lease } };
    },
  };

  const kvStore = createMemoryStore();
  const cache = new BotCache(kvStore);
  await cache.init(session);
  const publicTransport = createNodePublicWssTransport({
    resolveTestUrl: () => `ws://127.0.0.1:${wsPort}${BOT_PROTOCOL_PATH}`,
  });

  const store = new BotStore({
    account,
    crypto,
    publicTransport,
    cache,
    sha256Hex,
    verify: platformEd25519Verify,
    heartbeatIntervalMs: 0,
    stopComputerStreams: () => { stopStreamsCount += 1; },
  });
  store.syncSession();
  store.confirmRegistration({ registrationId, epoch: 1 });
  await store.refreshDirectory();

  return {
    nodeId,
    botId,
    secondBotId,
    accountId,
    store,
    cache,
    kvStore,
    rpcCalls,
    getObservedOfferCaps: () => observedOfferCaps,
    getStopStreamsCount: () => stopStreamsCount,
    resetStopStreamsCount: () => { stopStreamsCount = 0; },
    setCorruptNextOpenResponse: v => { corruptNextOpenResponse = v; },
    setActiveSession: s => { activeSession = s; },
    pushToClients: frame => {
      for (const sock of activeSockets) {
        sock.send(encodeBotFrame(frame));
      }
    },
    dropAllClients: () => {
      for (const sock of activeSockets) {
        sock.terminate();
      }
    },
  };
}

test("BOT_CAP_COMPUTER negotiation, non-admin / older node hiding, and RPC gating", async t => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_COMPUTER));

  // Non-admin / older node: no computer context negotiated
  const nonAdmin = await createComputerBotHarness(t, { computerEnabled: false, advertiseCap: false });
  await nonAdmin.store.openBot(nonAdmin.nodeId, nonAdmin.botId);
  const active = nonAdmin.store.getSnapshot().active;
  assert.equal(active?.connectionState, "connected");
  assert.ok(nonAdmin.getObservedOfferCaps().includes(BOT_CAP_COMPUTER));
  assert.equal(active?.computer, null);
  assert.equal(active?.computerStateMode, null);
  assert.equal(shouldShowBotComputerEntry(active?.context, active?.computer, false), false);
  assert.equal(describeBotComputerCapsule(active?.computer, active?.computerStateMode), null);

  // Computer RPCs are strictly refused when capability was not negotiated
  await assert.rejects(() => nonAdmin.store.refreshComputerStatus(), err => err.code === "capability/unavailable");
  await assert.rejects(() => nonAdmin.store.openComputerStream(), err => err.code === "capability/unavailable");
  await assert.rejects(() => nonAdmin.store.controlComputer("takeover"), err => err.code === "capability/unavailable");

  // Even an unsolicited bot/computer/state push frame cannot enable computer UI for non-admin
  nonAdmin.pushToClients({
    t: "bot/computer/state",
    daemonOnline: true,
    displayReady: true,
    screenLocked: false,
    tccReady: true,
    execEnabled: true,
    controlMode: "bot_active",
    display: { width: 1280, height: 800 },
    at: Date.now(),
  });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(nonAdmin.store.getSnapshot().active?.computer, null);
});

test("BotStore 4 computer RPCs, bot/computer/state pushes, cleanup on switch/disconnect/revoke, and BotCache zero-secret red line", async t => {
  const h = await createComputerBotHarness(t, { computerEnabled: true, advertiseCap: true });
  await h.store.openBot(h.nodeId, h.botId);
  let active = h.store.getSnapshot().active;
  assert.equal(active?.connectionState, "connected");
  assert.equal(active?.computer?.enabled, true);
  assert.equal(active?.computerStateMode, "idle");
  assert.equal(shouldShowBotComputerEntry(active?.context, active?.computer, false), true);

  // 1. status RPC hydrates profile & context in memory
  const status = await h.store.refreshComputerStatus();
  assert.equal(status.profile?.chip, "Apple M4");
  assert.equal(h.store.getSnapshot().active?.computerProfile?.osVersion, "macOS 26.6.2 (25G83)");

  // 2. stream/open validates response strictly (rejects non-Tailnet URL)
  h.setCorruptNextOpenResponse(true);
  await assert.rejects(() => h.store.openComputerStream(), err => err.code === "protocol/bad-frame");

  // Valid stream/open & stream/close
  const opened = await h.store.openComputerStream();
  assert.equal(opened.sessionId, "cs_stream_01");
  assert.equal(opened.tailnetUrl, SAMPLE_TAILNET_URL);
  assert.equal(opened.tlsSpkiSha256B64, SAMPLE_SPKI);
  const closed = await h.store.closeComputerStream(opened.sessionId);
  assert.equal(closed.closed, true);

  // 3. control RPC: takeover -> release -> estop
  const takeover = await h.store.controlComputer("takeover");
  assert.equal(takeover.controlMode, "human_takeover");
  assert.equal(h.store.getSnapshot().active?.computerStateMode, "human_takeover");
  assert.equal(h.store.getSnapshot().active?.computer?.controlMode, "human_takeover");

  const released = await h.store.controlComputer("release");
  assert.equal(released.controlMode, "idle");
  assert.equal(h.store.getSnapshot().active?.computerStateMode, "idle");

  const estop = await h.store.controlComputer("estop");
  assert.equal(estop.controlMode, "estop");
  assert.equal(estop.releasedModifiers, 8);
  assert.equal(h.store.getSnapshot().active?.computerStateMode, "estop");
  assert.equal(h.store.getSnapshot().active?.computer?.controlMode, "idle");

  // 4. Real-time bot/computer/state push frame updates live state
  h.pushToClients({
    t: "bot/computer/state",
    daemonOnline: true,
    displayReady: true,
    screenLocked: false,
    tccReady: true,
    execEnabled: true,
    controlMode: "yielding",
    display: { width: 1280, height: 800 },
    reason: "host_user_active",
    at: Date.now(),
  });
  await waitFor(() => h.store.getSnapshot().active?.computerStateMode === "yielding");
  assert.equal(h.store.getSnapshot().active?.computerStateReason, "host_user_active");

  // 5. RED LINE: BotCache must NEVER persist ticket, tailnetUrl, SPKI, MacHostProfile, or video frames
  await h.cache.flush();
  const serializedCache = [...h.kvStore.map.values()].join("\n");
  for (const forbidden of [
    SAMPLE_TICKET,
    SAMPLE_TAILNET_URL,
    SAMPLE_SPKI,
    "Apple M4",
    "macOS 26.6.2",
    "100.102.47.126",
    "cs_stream_01",
    "computerProfile",
    "tlsSpkiSha256B64",
  ]) {
    assert.equal(serializedCache.includes(forbidden), false, `BotCache must never persist "${forbidden}"`);
  }

  // 6. Switch Bot clears computer state and stops native proxy streams
  h.resetStopStreamsCount();
  await h.store.openBot(h.nodeId, h.secondBotId);
  assert.ok(h.getStopStreamsCount() >= 1, "switching Bot must stop native computer streams");
  assert.equal(h.store.getSnapshot().active?.computer, null);
  assert.equal(h.store.getSnapshot().active?.computerProfile, null);

  // 7. Re-open admin Bot, test disconnect cleans computer state & stops native streams
  await h.store.openBot(h.nodeId, h.botId);
  assert.equal(h.store.getSnapshot().active?.computer?.enabled, true);
  h.resetStopStreamsCount();
  h.dropAllClients();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  assert.ok(h.getStopStreamsCount() >= 1, "socket disconnect must stop native computer streams");
  assert.equal(h.store.getSnapshot().active?.computer, null);
  assert.equal(h.store.getSnapshot().active?.computerStateMode, null);

  // 8. Re-connect, then send `bot/access/revoked` -> immediately clears computer state & stops streams
  await h.store.reconnectActive();
  assert.equal(h.store.getSnapshot().active?.computer?.enabled, true);
  h.resetStopStreamsCount();
  h.pushToClients({
    t: "bot/access/revoked",
    nodeId: h.nodeId,
    botId: h.botId,
    accountId: h.accountId,
    reason: "grant_revoked",
    at: Date.now(),
  });
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "revoked");
  assert.ok(h.getStopStreamsCount() >= 1, "bot/access/revoked must stop native computer streams");
  assert.equal(h.store.getSnapshot().active?.computer, null);
  assert.equal(h.store.getSnapshot().active?.computerProfile, null);
  assert.equal(shouldShowBotComputerEntry(h.store.getSnapshot().active?.context, h.store.getSnapshot().active?.computer, true), false);

  // 9. Logout (`invalidate()`) stops native computer streams immediately
  h.resetStopStreamsCount();
  h.store.invalidate();
  assert.ok(h.getStopStreamsCount() >= 1, "logout/invalidate must stop native computer streams");
  assert.equal(h.store.getSnapshot().active, null);
});

test("PlatformOverlay on-demand temporary hold preserves pure-Bot zero-Tailnet startup and restores policy on release", async t => {
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const hostname = "cetus-phone-admin01";
  const session = { accountId: "acc_admin", deviceId: "dev_1", deviceKeyFingerprint: "fp_1", loginSessionId: "ls_1" };
  const phone = { ...session, registrationId: "reg_1", registrationEpoch: 1, status: "enabled", approval: "approved" };
  const running = { state: "running", online: true, hostname, tailscaleDeviceId: "ts_1", generation: 1 };
  const stopped = { state: "stopped", online: false, generation: 1 };
  let node = stopped;
  const calls = [];

  const overlay = new PlatformOverlay(
    {
      getSession: () => session,
      listRegistrations: async () => { calls.push("list"); return { ok: true, value: [phone] }; },
      enrollOverlay: async () => { calls.push("enroll"); return { ok: true, value: { authKey: "k", hostname, expiresAt: Date.now() + 30_000 } }; },
      reportOverlay: async () => {
        calls.push("report");
        Object.assign(phone, { overlayStatus: "enrolled", overlayHostname: hostname });
        return { ok: true, value: { status: "enrolled" } };
      },
    },
    {
      status: async () => node,
      startWithAuthKey: async () => { calls.push("key-start"); return (node = running); },
      start: async () => { calls.push("restore"); return (node = running); },
      stop: async () => { calls.push("stop"); return (node = stopped); },
    },
    { overlayRequired: false },
  );
  t.after(() => overlay.setForeground(false));

  // Pure-Bot startup: approved without touching Tailnet
  overlay.setForeground(true);
  await settle();
  assert.equal(overlay.getSnapshot(), "approved");
  assert.equal(overlay.isOverlayRequired(), false);
  assert.deepEqual(calls, ["list"]);

  // Admin opens BotComputerModal -> temporary hold activates Tailnet on demand
  const release = overlay.acquireTemporaryOverlay();
  assert.equal(overlay.isOverlayRequired(), true);
  await settle();
  assert.equal(overlay.getSnapshot(), "ready");
  assert.ok(calls.includes("key-start"));

  // Closing BotComputerModal releases hold -> Tailnet stops & restores "approved"
  release();
  await settle();
  assert.equal(overlay.isOverlayRequired(), false);
  assert.equal(overlay.getSnapshot(), "approved");
  assert.equal(calls.at(-1), "stop");

  // Workbench user (`setOverlayRequired(true)`): temporary hold release does NOT stop Tailnet
  overlay.setOverlayRequired(true);
  await settle();
  assert.equal(overlay.getSnapshot(), "ready");
  const hold2 = overlay.acquireTemporaryOverlay();
  const stopCountBefore = calls.filter(c => c === "stop").length;
  hold2();
  await settle();
  assert.equal(overlay.isOverlayRequired(), true);
  assert.equal(overlay.getSnapshot(), "ready");
  assert.equal(calls.filter(c => c === "stop").length, stopCountBefore);
});

test("older APK capability probe degrades cleanly without crashing", () => {
  assert.deepEqual(detectNativeBotComputerSupport(null), { streamProxySupported: false, snapshotSupported: false });
  assert.deepEqual(detectNativeBotComputerSupport({}), { streamProxySupported: false, snapshotSupported: false });
  assert.deepEqual(detectNativeBotComputerSupport({ botComputerStreamStart: async () => ({}) }), {
    streamProxySupported: false,
    snapshotSupported: false,
  });
  assert.deepEqual(
    detectNativeBotComputerSupport({
      botComputerStreamStart: async () => ({}),
      botComputerStreamStop: async () => true,
      botComputerStreamStopAll: async () => true,
    }),
    { streamProxySupported: true, snapshotSupported: false },
  );
  assert.deepEqual(
    detectNativeBotComputerSupport({
      botComputerStreamStart: async () => ({}),
      botComputerStreamStop: async () => true,
      botComputerStreamStopAll: async () => true,
      botComputerSnapshotStart: async () => ({ localSessionId: "bcs_1" }),
      botComputerSnapshotPoll: async () => ({ status: "connecting", seq: 0 }),
    }),
    { streamProxySupported: true, snapshotSupported: true },
  );
});

test("Chinese tool labels, bot_computer_exec confirmation card, capsule states, and all 9 computer/* error codes + diagnostic whitelist", () => {
  const toolCases = [
    ["bot_computer_profile", "started", "computer", "正在读取 Mac 主机配置"],
    ["bot_computer_profile", "completed", "computer", "已获取 Mac 主机配置"],
    ["bot_computer_observe", "progress", "computer", "正在查看 Mac 副屏画面"],
    ["bot_computer_mouse", "completed", "computer", "已完成 Mac 鼠标操作"],
    ["bot_computer_keyboard", "started", "computer", "正在向 Mac 输入按键或文本"],
    ["bot_computer_app", "completed", "computer", "已切换 Mac 应用窗口"],
    ["bot_computer_exec", "awaiting_confirmation", "terminal", "等待审批执行 Mac 本机命令"],
    ["bot_computer_exec", "completed", "terminal", "已完成 Mac 本机命令"],
  ];
  for (const [toolName, phase, expectedKind, expectedLabel] of toolCases) {
    const view = humanizeBotTool({ toolName, phase });
    assert.equal(view.kind, expectedKind);
    assert.equal(view.label, expectedLabel);
  }
  const blockedExec = humanizeBotTool({
    toolName: "bot_computer_exec",
    phase: "failed",
    summary: "computer/exec-denied: sudo is blocked",
  });
  assert.equal(blockedExec.blocked, true);
  assert.match(blockedExec.label, /拦截/);

  const confirm = formatBotConfirmation({
    confirmId: "cfm_exec_1",
    turnId: "turn_1",
    toolCallId: "tc_1",
    toolName: "bot_computer_exec",
    title: "",
    summary: "查看磁盘空间",
    argsDigest: "digest",
    argsPreview: { bin: "df", args: ["-h", "/"], cwd: "/tmp", timeoutMs: 15_000 },
    createdAt: 1_000,
    expiresAt: 301_000,
  });
  assert.equal(confirm.title, "确认执行 Mac 本机命令");
  assert.equal(confirm.approveLabel, "批准执行");
  assert.ok(confirm.rows.some(r => r.label === "执行命令" && r.value === "df -h /"));
  assert.ok(confirm.rows.some(r => r.label === "工作目录" && r.value === "/tmp"));
  assert.ok(confirm.rows.some(r => r.label === "超时限制" && r.value === "15 秒"));

  const allNineErrorCodes = [
    "computer/unavailable",
    "computer/permission-missing",
    "computer/screen-locked",
    "computer/host-busy",
    "computer/blocked-app",
    "computer/takeover-active",
    "computer/model-no-vision",
    "computer/exec-denied",
    "computer/exec-timeout",
  ];
  for (const code of allNineErrorCodes) {
    const msg1 = humanizeBotComputerError(code);
    const msg2 = humanizeBotRpcError(code, "fallback");
    assert.notEqual(msg1, "fallback");
    assert.notEqual(msg2, "fallback");
    assert.match(msg1, /[\u4e00-\u9fff]/, `${code} must produce Chinese copy`);
    assert.equal(safePlatformCode(code), code, `${code} must be in platform-diagnostics whitelist`);
  }
  for (const nativeCode of [
    "ERR_COMPUTER_INVALID_URL",
    "ERR_COMPUTER_INSECURE_TRANSPORT",
    "ERR_COMPUTER_STALE_GENERATION",
  ]) {
    assert.equal(safePlatformCode(nativeCode), nativeCode);
  }

  const baseCtx = {
    enabled: true,
    daemonOnline: true,
    displayReady: true,
    screenLocked: false,
    tccReady: true,
    execEnabled: true,
    controlMode: "idle",
    display: { width: 1280, height: 800 },
  };
  assert.equal(describeBotComputerCapsule({ ...baseCtx, daemonOnline: false }, "idle")?.label, "Mac 未连接");
  const activeCap = describeBotComputerCapsule({ ...baseCtx, controlMode: "bot_active" }, "bot_active");
  assert.equal(activeCap?.label, "正在操作 Mac");
  assert.equal(activeCap?.pulse, true);
  assert.equal(describeBotComputerCapsule({ ...baseCtx, controlMode: "human_takeover" }, "human_takeover")?.tone, "warn");
  assert.equal(describeBotComputerCapsule({ ...baseCtx, screenLocked: true }, "idle")?.tone, "danger");
  assert.equal(describeBotComputerCapsule({ ...baseCtx, tccReady: false }, "idle")?.tone, "danger");
  assert.equal(describeBotComputerCapsule({ ...baseCtx, controlMode: "yielding" }, "yielding")?.label, "本机使用中");
  assert.equal(describeBotComputerModalStatus(baseCtx, "idle").label, "只读观看");
  assert.equal(describeBotComputerModalStatus(baseCtx, "human_takeover").label, "接管中");

  // Sub-header slim strip appears ONLY on attention/warning states, never on idle / offline / bot_active
  assert.equal(describeBotComputerStatusStrip(baseCtx, "idle"), null);
  assert.equal(describeBotComputerStatusStrip({ ...baseCtx, daemonOnline: false }, "idle"), null);
  assert.equal(describeBotComputerStatusStrip({ ...baseCtx, controlMode: "bot_active" }, "bot_active"), null);
  assert.equal(describeBotComputerStatusStrip({ ...baseCtx, controlMode: "human_takeover" }, "human_takeover")?.tone, "warn");
  assert.equal(describeBotComputerStatusStrip({ ...baseCtx, controlMode: "yielding" }, "yielding", "鼠标移动")?.tone, "warn");
  assert.equal(describeBotComputerStatusStrip({ ...baseCtx, screenLocked: true }, "idle")?.tone, "danger");
  assert.equal(describeBotComputerStatusStrip({ ...baseCtx, tccReady: false }, "idle")?.tone, "danger");
  assert.equal(describeBotComputerStatusStrip(baseCtx, "estop")?.tone, "danger");

  assert.equal(isBotComputerToolName("bot_computer_mouse"), true);
  assert.equal(isBotComputerToolName("bot_computer_exec"), true);
  assert.equal(isBotComputerToolName("bot_read_public_url"), false);
});

test("inline 16:10 computer preview card lifecycle: live during/after turn, locked/expired on next turn, zero BotCache persistence", async t => {
  const h = await createComputerBotHarness(t, { computerEnabled: true, advertiseCap: true });
  await h.store.openBot(h.nodeId, h.botId);
  const threadId = h.store.getSnapshot().active?.context?.threadId;
  assert.ok(threadId);

  // Turn 1: Bot invokes bot_computer_observe and finishes
  h.pushToClients({
    t: "bot/turn/started",
    turnId: "turn_comp_1",
    requestId: "req_comp_1",
    threadId,
    model: "vision-pro",
    startedAt: 1_735_000_010_000,
    seq: 1,
  });
  h.pushToClients({
    t: "bot/tool/progress",
    turnId: "turn_comp_1",
    threadId,
    toolCallId: "tc_obs_1",
    toolName: "bot_computer_observe",
    phase: "completed",
    summary: "前台：Safari · 1280×800",
    at: 1_735_000_011_000,
    seq: 2,
  });
  h.pushToClients({
    t: "bot/turn/terminal",
    turnId: "turn_comp_1",
    requestId: "req_comp_1",
    threadId,
    status: "completed",
    assistantMessageId: "msg_comp_1",
    text: "已查看 Mac mini 副屏画面。",
    finishedAt: 1_735_000_012_000,
    seq: 3,
  });
  await waitFor(() => h.store.getSnapshot().active?.computerTurnRecords?.some(record => record.messageId === "msg_comp_1"));

  let records = h.store.getSnapshot().active?.computerTurnRecords ?? [];
  assert.equal(records.length, 1);
  assert.equal(records[0]?.messageId, "msg_comp_1");
  assert.equal(records[0]?.live, true, "completed latest computer turn must remain clickable until next user turn");
  assert.match(records[0]?.summary ?? "", /Safari/);

  // User sends Turn 2 -> previous turn's inline card must immediately expire (live: false)
  h.store.setForeground(true);
  t.after(() => h.store.setForeground(false));
  const sent = await h.store.sendMessage("继续整理一下桌面");
  assert.equal(sent.ok, true);
  records = h.store.getSnapshot().active?.computerTurnRecords ?? [];
  assert.equal(records.length, 1);
  assert.equal(records[0]?.messageId, "msg_comp_1");
  assert.equal(records[0]?.live, false, "starting the next turn must lock/expire the previous turn preview card");

  // BotCache must NEVER persist computerTurnRecords or screenshot frames
  await h.cache.flush();
  const persisted = [...h.kvStore.map.values()].join("\n");
  assert.equal(persisted.includes("computerTurnRecords"), false);
  assert.equal(persisted.includes("jpegBase64"), false);
});

test("viewer URL allowlist, 17B big-endian video header parser, close codes, commands, and zero-secret offline HTML", () => {
  const localOrigin = "http://127.0.0.1:49152";
  assert.equal(isAllowedBotComputerNavigation("http://127.0.0.1:49152/", localOrigin), true);
  assert.equal(isAllowedBotComputerNavigation("http://127.0.0.1:49152/__cetus_computer_auth?nonce=abc", localOrigin), true);
  for (const blocked of [
    "http://127.0.0.1:49153/",
    "http://localhost:49152/",
    "https://127.0.0.1:49152/",
    "http://127.0.0.1:49152/other",
    "https://example.com/",
    "file:///etc/passwd",
    "content://media/1",
    "intent://foo",
    "javascript:alert(1)",
    "data:text/html,hi",
    "http://u:p@127.0.0.1:49152/",
  ]) {
    assert.equal(isAllowedBotComputerNavigation(blocked, localOrigin), false, `must block ${blocked}`);
  }

  // 17B big-endian header: [1B 0x01][4B seq][8B tsMs][2B w][2B h][JPEG]
  const jpegPayload = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const packet = new Uint8Array(BOT_COMPUTER_VIDEO_HEADER_BYTES + jpegPayload.length);
  const view = new DataView(packet.buffer);
  view.setUint8(0, BOT_COMPUTER_VIDEO_FRAME_TYPE);
  view.setUint32(1, 42, false);
  view.setFloat64(5, 1_735_000_123_456, false);
  view.setUint16(13, 1280, false);
  view.setUint16(15, 800, false);
  packet.set(jpegPayload, BOT_COMPUTER_VIDEO_HEADER_BYTES);

  const decoded = decodeBotComputerVideoHeader(packet);
  assert.deepEqual(decoded, {
    seq: 42,
    timestampMs: 1_735_000_123_456,
    width: 1280,
    height: 800,
    jpegOffset: 17,
    jpegLength: 6,
  });
  assert.equal(decodeBotComputerVideoHeader(packet.subarray(0, 17)), null);
  const wrongType = new Uint8Array(packet);
  wrongType[0] = 0x02;
  assert.equal(decodeBotComputerVideoHeader(wrongType), null);

  assert.deepEqual(clampDisplayCoord(-5, 9999, 1280, 800), { x: 0, y: 800 });

  // Inbound viewer messages
  assert.deepEqual(
    parseViewerInboundMessage(JSON.stringify({ t: "viewer/ready", width: 1280, height: 800, mode: "idle", fps: 4 })),
    { t: "viewer/ready", width: 1280, height: 800, mode: "idle", fps: 4 },
  );
  assert.deepEqual(
    parseViewerInboundMessage(JSON.stringify({ t: "viewer/closed", code: 4008, reason: "revoked" })),
    { t: "viewer/closed", code: 4008, reason: "revoked" },
  );
  assert.equal(parseViewerInboundMessage("not-json"), null);
  assert.equal(parseViewerInboundMessage(JSON.stringify({ t: "viewer/ready", width: -1, height: 800, mode: "idle", fps: 4 })), null);

  // Outbound commands & quick shortcuts
  assert.equal(BOT_COMPUTER_QUICK_KEYS.length, 8);
  for (const quick of BOT_COMPUTER_QUICK_KEYS) {
    const script = buildViewerCommandScript(quick.command);
    assert.ok(script && script.includes("__cetusComputerReceive"), `quick key ${quick.id} must build valid script`);
  }
  assert.ok(buildViewerCommandScript({ t: "sendKey", action: "type", text: "你好 Mac mini" })?.includes("你好 Mac mini"));
  assert.equal(buildViewerCommandScript({ t: "sendKey", action: "type", text: "" }), null);
  assert.equal(buildViewerCommandScript({ t: "sendKey", action: "hotkey", key: "c", modifiers: ["invalid"] }), null);
  assert.equal(buildViewerCommandScript({ t: "setFps", fps: 999 }), null);

  // Close code mapping (4008 revoked must disable retry)
  const c4008 = describeComputerStreamClose(4008, "policy_disabled");
  assert.equal(c4008.revoked, true);
  assert.equal(c4008.canRetry, false);
  const c4003Pin = describeComputerStreamClose(4003, "tls-pin-mismatch");
  assert.equal(c4003Pin.authFailed, true);
  assert.match(c4003Pin.detail, /SPKI/);
  assert.equal(describeComputerStreamClose(4001).authFailed, true);
  assert.equal(describeComputerStreamClose(4009).canRetry, true);

  // Offline Canvas viewer HTML security audit: zero external URLs, zero ticket/SPKI, local WS only
  const html = buildBotComputerViewerHtml({ width: 1280, height: 800, initialControlMode: "idle" });
  assert.equal(/https?:\/\//i.test(html), false, "offline viewer HTML must have ZERO external http(s) URLs");
  assert.equal(html.includes(SAMPLE_TICKET), false);
  assert.equal(html.includes("tlsSpkiSha256B64"), false);
  assert.ok(html.includes("ws://127.0.0.1:"));
  assert.ok(html.includes("/stream"));
  assert.ok(html.includes("createImageBitmap"));
  assert.ok(html.includes("isTakeover()"));
});

test("M4.1: BotStore preserves tool summaries, updates recentPreviews immediately, and syncs per-Bot computer settings", async t => {
  const { nodeId, botId, accountId, store, pushToClients, getStopStreamsCount } = await createComputerBotHarness(t, {
    computerEnabled: true,
    advertiseCap: true,
  });

  await store.openBot(nodeId, botId);
  assert.equal(store.getSnapshot().active?.connectionState, "connected");

  const key = `${nodeId}:${botId}`;
  // 1) History load immediately populates recentPreviews
  assert.equal(store.getSnapshot().recentPreviews?.[key]?.text, "你好，我可以协助操作 Mac mini。");

  // 2) Sending a message updates recentPreviews immediately before terminal
  store.setForeground(true);
  t.after(() => store.setForeground(false));
  const sent = await store.sendMessage("帮我检查 **磁盘空间**");
  assert.equal(sent.ok, true);
  assert.equal(store.getSnapshot().recentPreviews?.[key]?.text, "帮我检查 磁盘空间");

  // 3) Tool progress retains previous summary if completion frame omits summary
  pushToClients({
    t: "bot/tool/progress",
    turnId: sent.turnId,
    threadId: `main:${botId}:${accountId}`,
    seq: 1,
    toolCallId: "tc_df",
    toolName: "bot_computer_exec",
    phase: "started",
    summary: "df -h",
    at: Date.now(),
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(store.getSnapshot().active?.streaming?.tools[0]?.summary, "df -h");

  pushToClients({
    t: "bot/tool/progress",
    turnId: sent.turnId,
    threadId: `main:${botId}:${accountId}`,
    seq: 2,
    toolCallId: "tc_df",
    toolName: "bot_computer_exec",
    phase: "completed",
    at: Date.now(),
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(store.getSnapshot().active?.streaming?.tools[0]?.phase, "completed");
  assert.equal(store.getSnapshot().active?.streaming?.tools[0]?.summary, "df -h");

  // 4) Turn terminal updates recentPreviews to assistant reply
  pushToClients({
    t: "bot/turn/terminal",
    turnId: sent.turnId,
    requestId: store.getSnapshot().active?.inFlightRequest?.requestId ?? "req_dummy",
    threadId: `main:${botId}:${accountId}`,
    seq: 3,
    status: "completed",
    text: "### 磁盘充足\n剩余 500GB。",
    assistantMessageId: "msg_df_reply",
    finishedAt: Date.now() + 100,
  });
  await new Promise(r => setTimeout(r, 25));
  assert.equal(store.getSnapshot().recentPreviews?.[key]?.text, "磁盘充足");

  // 5) Per-Bot computer settings get/set updates active.computer and stops streams when disabled
  const currentSettings = await store.getComputerSettings();
  assert.equal(currentSettings.enabled, true);
  assert.equal(currentSettings.execPolicy, "smart");

  const stopBefore = getStopStreamsCount();
  const updated = await store.setComputerSettings({ enabled: false, execPolicy: "auto_safe" });
  assert.equal(updated.enabled, false);
  assert.equal(updated.execPolicy, "auto_safe");
  assert.equal(store.getSnapshot().active?.computer?.botEnabled, false);
  assert.equal(store.getSnapshot().active?.computer?.execPolicy, "auto_safe");
  assert.ok(getStopStreamsCount() > stopBefore, "disabling Bot computer control must stop native streams");

  // 6) bot/computer/state preserves botEnabled & execPolicy and applies activeOwner fields
  pushToClients({
    t: "bot/computer/state",
    daemonOnline: true,
    displayReady: true,
    screenLocked: false,
    tccReady: true,
    execEnabled: true,
    controlMode: "bot_active",
    display: { width: 1280, height: 800 },
    activeOwnerBotId: "bot_other",
    activeOwnerBotName: "Other Bot",
    at: Date.now(),
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(store.getSnapshot().active?.computer?.botEnabled, false);
  assert.equal(store.getSnapshot().active?.computer?.execPolicy, "auto_safe");
  assert.equal(store.getSnapshot().active?.computer?.activeOwnerBotId, "bot_other");
  assert.equal(store.getSnapshot().active?.computer?.activeOwnerBotName, "Other Bot");
});
