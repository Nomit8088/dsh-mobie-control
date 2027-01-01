/**
 * M4 end-to-end `/bot/v1` WebSocket client (`bot-connection.ts`) and pure-TS `BotStore` tests:
 *  - Real `ws` WebSocketServer + `createNodePublicWssTransport({ resolveTestUrl })` + real Ed25519
 *    mutual handshake (`bot/offer` -> `bot/challenge` -> `bot/hello` -> `bot/accepted`);
 *  - Spoofed node key rejection (`auth/node-key-mismatch`);
 *  - Streaming deltas, tool progress, turn cancellation, and `BotCache` persistence + offline fallback;
 *  - Disconnect + reconnect resuming via `bot/turn/subscribe({ afterSeq })`;
 *  - Strict NO auto-replay on `unknown` turn + explicit `reconcileUnknownTurn()`;
 *  - Whitelist model switching (`bot/model/set`) + non-whitelist rejection;
 *  - Confirmation card approve / reject / single-submit guard / `bot/confirm/closed`;
 *  - Personal schedules CRUD (`list`, `create`, `update`, `pause`, `resume`, `delete`);
 *  - Chunked attachment upload (`begin` / `chunk` / `commit`) + MIME rejection;
 *  - Chunked deliverable read + SHA-256 verification + corruption rejection;
 *  - In-flight `bot/access/revoked` immediate disconnect + cache retirement.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import { WebSocketServer } from "ws";
import {
  BOT_CAP_ACCOUNT_CONNECTORS,
  BOT_CAP_ATTACHMENTS,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_CONFIRMATIONS,
  BOT_CAP_CORE,
  BOT_CAP_CTEAM_CONNECTION,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_GITLAB_CONNECTION,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_GROUPS,
  BOT_CAP_MAIL_CONNECTION,
  BOT_CAP_MCP_CONNECTIONS,
  BOT_CAP_MCP_TOOL_DIRECTORY,
  BOT_CAP_MULTI_USER_GROUPS,
  BOT_SHARED_GROUP_ANCHOR,
  BOT_CAP_MODEL_OPTIONS,
  BOT_CAP_OBSIDIAN_CONNECTION,
  BOT_CAP_REASONING,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_SCHEDULES,
  BOT_CAP_SEARCH,
  BOT_CAP_TURN_STATUS,
  BOT_DEFAULT_LIMITS,
  BOT_MAX_GITLAB_INSTANCES,
  BOT_MCP_MAX_TOOL_NAMES,
  BOT_PROTOCOL_PATH,
  BOT_PROTOCOL_VERSION,
  b64urlEncode,
  botCanonicalJson,
  botSigningBytes,
  computeBotBindingId,
  computeBotOfferDigest,
  encodeBotFrame,
  parseBotClientFrame,
  parseBotHandshakeFrame,
  randomBytes,
  utf8,
  verifyBotAppProof,
} from "@dsh-mobile/protocol";
import { platformEd25519Verify } from "../src/agent/platform-verify.ts";
import { BOT_CACHE_STORAGE_KEY, BotCache } from "../src/store/bot-cache.ts";
import { canCancelGroupChain } from "../src/store/bot-group-store.ts";
import { BotStore, humanizeBotRpcError } from "../src/store/bot-store.ts";
import { BOT_CLIENT_CAPS } from "../src/transport/bot-connection.ts";
import { visibleBotAppConnectors } from "../src/screens/bot-app-connector-catalog.ts";
import { getBotConfirmationActions, formatBotConfirmation } from "../src/ui/codex/bot-ui-helpers.ts";
import { createNodePublicWssTransport } from "../src/transport/public-wss-node.ts";
import { createNodeDeviceCrypto } from "./support/node.ts";
import { mount } from "./p5-loop-ui.mjs";

function rawPublicKey(keyObject) {
  const der = keyObject.export({ type: "spki", format: "der" });
  return new Uint8Array(der.subarray(der.length - 32));
}

function sha256Hex(bytes) {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

function sampleTrustedTime() {
  const now = Date.now();
  return { now, lastTrustedNow: now, trusted: true };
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

async function waitFor(predicate, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

async function createBotTestHarness(t, options = {}) {
  const platformId = "plat_bot_e2e";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_" + "c".repeat(32);
  const botId = "research";
  const accountId = "acc_" + b64urlEncode(randomBytes(16));
  const loginSessionId = "ls_" + b64urlEncode(randomBytes(16));
  const registrationId = "reg_" + b64urlEncode(randomBytes(16));

  const issuerKey = generateKeyPairSync("ed25519");
  const issuerKid = sha256Hex(rawPublicKey(issuerKey.publicKey));
  const nodeKey = generateKeyPairSync("ed25519");
  const nodePub = rawPublicKey(nodeKey.publicKey);
  const nodeKeyFp = sha256Hex(nodePub);
  const forgedNodeKey = generateKeyPairSync("ed25519");

  const crypto = createNodeDeviceCrypto();
  const identity = await crypto.ensureIdentity();
  const deviceKeyFingerprint = sha256Hex(Buffer.from(identity.publicKeyB64url, "base64url"));

  let spoofNodeProof = false;
  let connectOffline = false;
  let selectedModel = "deepseek-chat";
  // `reasoning: { cap, fields }` makes the runtime echo the cap and/or send the effort fields in the context.
  const reasoning = options.reasoning ?? { cap: false, fields: false };
  const recentHistory = options.historyPages && !options.legacyHistory;
  const google = options.google ?? { cap: false, marker: false };
  let handleGoogle = ({ action }, reply) => reply({ action, connection: null });
  const modelEfforts = { "deepseek-reasoner": ["low", "medium", "high"] };
  let selectedEffort = null;
  const modelCatalog = ["deepseek-chat", "deepseek-reasoner"];
  const history = [
    { messageId: "h_1", role: "user", text: "之前聊过什么？", createdAt: 1_700_000_000_000 },
    { messageId: "h_2", role: "assistant", text: "我们之前整理了市场调研。", createdAt: 1_700_000_005_000 },
  ];
  let schedules = [
    {
      scheduleId: "sch_1",
      botId,
      threadId: "thr_main",
      name: "每日早报",
      prompt: "整理今日要点",
      cron: "0 9 * * *",
      timezone: "Asia/Shanghai",
      status: "active",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
  ];
  const deliverables = new Map();
  const uploads = new Map();
  const rpcCalls = [];
  const activeSockets = new Set();
  let activeTurnSnapshot = null;
  let pendingConfirmations = [];
  let turnHandler = null;
  let turnStatus = "unknown";
  let subscribeReplay = { active: false, events: [], liveEvents: [] };

  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", path: BOT_PROTOCOL_PATH });
  await new Promise(resolve => wss.once("listening", resolve));
  const wsPort = wss.address().port;
  t.after(async () => {
    for (const sock of activeSockets) {
      try { sock.terminate(); } catch { /* ignore */ }
    }
    await new Promise(resolve => wss.close(resolve));
  });

  wss.on("connection", (ws, request) => {
    activeSockets.add(ws);
    ws.on("close", () => activeSockets.delete(ws));
    let phase = "await_offer";
    let expectedOffer = null;
    let issuedChallenge = null;

    ws.on("message", raw => {
      const text = raw.toString("utf8");
      if (phase === "await_offer") {
        const frame = parseBotHandshakeFrame(JSON.parse(text));
        assert.ok(frame && frame.t === "bot/offer", "first frame must be valid bot/offer");
        expectedOffer = frame;
        if (google.cap) assert.ok(frame.caps.includes(BOT_CAP_GOOGLE_CONNECTION));
        if (options.modelOptions) assert.ok(frame.caps.includes(BOT_CAP_MODEL_OPTIONS));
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
        const proof = signBotEnvelope(
          {
            schemaVersion: 1,
            purpose: "node-proof",
            issuer: nodeId,
            audience: { kind: "device", deviceId: frame.binding.deviceId },
            kid: nodeKeyFp,
            payload: {
              schemaVersion: 1,
              challenge: issuedChallenge,
              keyFingerprint: nodeKeyFp,
            },
          },
          spoofNodeProof ? forgedNodeKey.privateKey : nodeKey.privateKey,
        );
        phase = "await_hello";
        ws.send(encodeBotFrame({ t: "bot/challenge", proof }));
        return;
      }

      if (phase === "await_hello") {
        const frame = parseBotHandshakeFrame(JSON.parse(text));
        assert.ok(frame && frame.t === "bot/hello", "second client frame must be bot/hello");
        const verifiedApp = verifyBotAppProof(frame.proof, {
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
        assert.equal(verifiedApp.ok, true, `server must accept real Ed25519 app-proof: ${JSON.stringify(verifiedApp)}`);
        phase = "ready";
        const now = Date.now();
        const shared = expectedOffer.binding.groupScope !== undefined;
        const groups = expectedOffer.caps.includes(BOT_CAP_GROUPS) ? (shared ? options.shared : options.groups)?.context : undefined;
        if (shared) assert.deepEqual(expectedOffer.caps, [BOT_CAP_CORE, BOT_CAP_GROUPS, BOT_CAP_MULTI_USER_GROUPS]);
        ws.send(encodeBotFrame({
          t: "bot/accepted",
          context: {
            schemaVersion: 1,
            protocolVersion: BOT_PROTOCOL_VERSION,
            nodeId,
            botId: expectedOffer.binding.botId,
            accountId,
            registrationId,
            deviceId: identity.deviceId,
            leaseId: expectedOffer.binding.leaseId,
            bindingId: expectedOffer.binding.bindingId,
            threadId: shared ? `group:${expectedOffer.binding.groupScope.groupId}` : "thr_main",
            negotiatedCaps: shared ? [BOT_CAP_CORE, BOT_CAP_GROUPS, BOT_CAP_MULTI_USER_GROUPS] : [BOT_CAP_CORE, BOT_CAP_SEARCH, BOT_CAP_SCHEDULES, BOT_CAP_ATTACHMENTS, BOT_CAP_CONFIRMATIONS,
              ...(reasoning.cap ? [BOT_CAP_REASONING] : []), ...(google.cap ? [BOT_CAP_GOOGLE_CONNECTION] : []),
              ...(options.chatFeatures ? [BOT_CAP_CHAT_FEATURES] : []),
              ...(options.modelOptions ? [BOT_CAP_MODEL_OPTIONS] : []),
               ...(options.turnStatus ? [BOT_CAP_TURN_STATUS] : []),
               ...(recentHistory ? [BOT_CAP_RECENT_HISTORY] : []), ...(options.appConnections?.caps ?? []),
                ...(groups ? [BOT_CAP_GROUPS] : [])],
              ...(groups ? { groups } : {}),
               ...(shared && options.shared.marker !== false ? { multiUserGroups: true } : {}),
             ...options.appConnections?.markers,
             ...(recentHistory ? { recentHistory: true } : {}),
             ...(options.turnStatus === "supported" ? { turnStatus: true } : {}),
            ...(google.marker ? { googleConnection: true } : {}),
            ...(options.modelOptions?.marker ? { modelOptions: true } : {}),
            ...(options.chatFeatures ? { chatFeatures: options.chatFeatures } : {}),
            limits: {
              maxFrameBytes: BOT_DEFAULT_LIMITS.maxFrameBytes,
              maxAttachmentBytes: BOT_DEFAULT_LIMITS.maxAttachmentBytes,
              maxAttachmentChunkBytes: BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
              maxDeliverableChunkBytes: BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
              confirmationTtlMs: BOT_DEFAULT_LIMITS.confirmationTtlMs,
            },
            authEpoch: expectedOffer.lease.payload.authEpoch,
            policyRevision: 1,
            leaseExpiresAt: now + 300_000,
            policyExpiresAt: now + 300_000,
             selectedModel: shared ? null : selectedModel,
             modelCatalog: shared ? [] : modelCatalog,
            ...(reasoning.fields ? { modelEfforts, selectedReasoningEffort: selectedEffort } : {}),
            capabilityPacks: ["core", "search"],
            activeTurn: activeTurnSnapshot,
            pendingConfirmations,
          },
        }));
        return;
      }

      const clientFrame = parseBotClientFrame(text);
      if (clientFrame.t === "ping") {
        ws.send(encodeBotFrame({ t: "pong", at: clientFrame.at }));
        return;
      }
      if (clientFrame.t !== "req") return;
      rpcCalls.push({ method: clientFrame.method, args: clientFrame.args });

      const replyOk = result => ws.send(encodeBotFrame({ t: "res", id: clientFrame.id, ok: true, value: result }));
      const replyErr = (code, message) => ws.send(encodeBotFrame({ t: "res", id: clientFrame.id, ok: false, error: { code, message, retryable: false } }));

      if (clientFrame.method.startsWith("bot/group/")) {
        assert.ok(expectedOffer.caps.includes(BOT_CAP_GROUPS));
        const fixture = expectedOffer.binding.groupScope ? options.shared : options.groups;
        return fixture.handle(ws, clientFrame, replyOk, replyErr);
      }
      switch (clientFrame.method) {
        case "bot/history":
          return replyOk(options.historyPages?.(clientFrame.args) ?? { threadId: "thr_main", items: history, nextCursor: null, hasMore: false });
        case "bot/google/connection":
          return handleGoogle(clientFrame.args, replyOk);
        case "bot/mcp/connection":
        case "bot/connector/access":
        case "bot/mail/connection":
        case "bot/cli/connection":
        case "bot/gitlab/connection":
        case "bot/cteam/connection":
        case "bot/obsidian/connection":
        case "bot/task/resolve":
        case "bot/dsh/connection":
          return options.appConnections?.handle(clientFrame, replyOk, replyErr, expectedOffer.binding.botId);
        case "bot/schedule/list":
          return replyOk({ schedules });
        case "bot/schedule/create": {
          const item = {
            scheduleId: `sch_${schedules.length + 1}`,
            botId,
            threadId: "thr_main",
            name: clientFrame.args.name ?? "新任务",
            prompt: clientFrame.args.prompt,
            ...(clientFrame.args.cron ? { cron: clientFrame.args.cron } : {}),
            ...(clientFrame.args.runAt !== undefined ? { runAt: clientFrame.args.runAt } : {}),
            timezone: clientFrame.args.timezone ?? "Asia/Shanghai",
            status: "active",
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          schedules = [...schedules, item];
          return replyOk({ schedule: item });
        }
        case "bot/schedule/update": {
          schedules = schedules.map(s =>
            s.scheduleId === clientFrame.args.scheduleId
              ? { ...s, ...clientFrame.args, updatedAt: Date.now() }
              : s,
          );
          const updated = schedules.find(s => s.scheduleId === clientFrame.args.scheduleId);
          return replyOk({ schedule: updated });
        }
        case "bot/schedule/pause":
          schedules = schedules.map(s => s.scheduleId === clientFrame.args.scheduleId ? { ...s, status: "paused" } : s);
          return replyOk({ ok: true });
        case "bot/schedule/delete":
          schedules = schedules.filter(s => s.scheduleId !== clientFrame.args.scheduleId);
          return replyOk({ ok: true });
        case "bot/model/options":
          return options.modelOptions?.handle
            ? options.modelOptions.handle(replyOk)
            : replyErr("protocol/unknown-method", "model options unavailable");
        case "bot/model/set":
          if (!modelCatalog.includes(clientFrame.args.model)) {
            return replyErr("model/not-allowed", "模型不在白名单中");
          }
          selectedModel = clientFrame.args.model;
          selectedEffort = clientFrame.args.reasoningEffort ?? null;
          return replyOk({ model: selectedModel, ...(selectedEffort ? { reasoningEffort: selectedEffort } : {}) });
        case "bot/turn/send":
          if (turnHandler) return turnHandler(ws, clientFrame, replyOk, replyErr);
          return replyOk({ turnId: "turn_default", status: "started" });
        case "bot/turn/status":
          return replyOk({ requestId: clientFrame.args.requestId, status: turnStatus,
            ...(turnStatus === "unknown" || turnStatus === "running" ? {} : { turnId: "turn_recovery" }) });
        case "bot/turn/cancel":
          activeTurnSnapshot = null;
          return replyOk({ cancelled: true });
        case "bot/turn/subscribe": {
          const { turnId, afterSeq = 0 } = clientFrame.args;
          const { active, events, liveEvents } = subscribeReplay;
          const turnEvents = events.filter(evt => evt.turnId === turnId);
          const replay = turnEvents.filter(evt => evt.seq > afterSeq);
          const lastSeq = turnEvents.at(-1)?.seq ?? 0;
          // TCP can deliver the subscribe response and pushes in one read.
          request.socket.cork();
          replyOk({ subscribed: true, turnId, active, lastSeq, replayed: replay.length, gap: false });
          for (const evt of [...replay, ...liveEvents]) ws.send(encodeBotFrame(evt));
          request.socket.uncork();
          return;
        }
        case "bot/confirm/respond": {
          const confirmId = clientFrame.args.confirmId;
          pendingConfirmations = pendingConfirmations.filter(c => c.confirmId !== confirmId);
          replyOk({ accepted: true, confirmId });
          ws.send(encodeBotFrame({
            t: "bot/confirm/closed",
            confirmId,
            turnId: "turn_confirm",
            threadId: "thr_main",
            reason: clientFrame.args.decision.approved ? "approved" : "declined",
            at: Date.now(),
          }));
          return;
        }
        case "bot/attachment/begin":
          uploads.set(clientFrame.args.uploadId, { ...clientFrame.args, chunks: [] });
          return replyOk({ uploadId: clientFrame.args.uploadId });
        case "bot/attachment/chunk": {
          const st = uploads.get(clientFrame.args.uploadId);
          st.chunks.push(Buffer.from(clientFrame.args.data, "base64"));
          return replyOk({ seq: clientFrame.args.seq });
        }
        case "bot/attachment/commit": {
          const st = uploads.get(clientFrame.args.uploadId);
          const full = Buffer.concat(st.chunks);
          assert.equal(sha256Hex(full), clientFrame.args.sha256);
          return replyOk({
            attachment: {
              attachmentId: `att_${clientFrame.args.uploadId}`,
              fileName: st.fileName,
              mimeType: st.mimeType,
              bytes: full.length,
              sha256: clientFrame.args.sha256,
            },
          });
        }
        case "bot/deliverable/read": {
          const item = deliverables.get(clientFrame.args.deliverableId);
          if (!item) return replyErr("deliverable/not-found", "not found");
          const offset = clientFrame.args.offset ?? 0;
          const maxBytes = clientFrame.args.maxBytes ?? item.chunkSize ?? 8;
          const slice = item.bytes.subarray(offset, Math.min(offset + maxBytes, item.bytes.length));
          const eof = offset + slice.length >= item.bytes.length;
          return replyOk({
            deliverableId: item.deliverableId,
            fileName: item.fileName,
            mimeType: item.mimeType,
            bytes: item.bytes.length,
            sha256: item.sha256,
            offset,
            length: slice.length,
            data: Buffer.from(slice).toString("base64"),
            eof,
          });
        }
        default:
          return replyErr("protocol/unknown-method", `unknown ${clientFrame.method}`);
      }
    });
  });

  const session = {
    platformId,
    platformOrigin,
    accountId,
    loginSessionId,
    deviceId: identity.deviceId,
    deviceKeyFingerprint,
    username: "e2e",
    displayName: "E2E User",
    role: "user",
    accessExpiresAt: Date.now() + 900_000,
    absoluteExpiresAt: Date.now() + 86_400_000,
  };

  const botDirItem = {
    nodeId,
    nodeDisplayName: "E2E Bot Node",
    bot: {
      botId,
      displayName: "Research Bot",
      description: "Deep research assistant",
      avatar: null,
      capabilityPacks: ["core", "search"],
      allowedModels: modelCatalog,
    },
    role: "user",
    grantEpoch: 3,
    presence: "online",
    presenceValidForMs: 30_000,
  };

  const writerDirItem = { ...botDirItem, bot: { ...botDirItem.bot, botId: "writer", displayName: "Writer Bot" }, grantEpoch: 7 };
  let authorizedSession = session;
  let connectionGeneration = 1;
  const connectionRequests = [];
  const account = {
    getAuthorizedSession: () => authorizedSession,
    currentGeneration: () => ({ bootId: "boot_e2e", connectionGeneration, taskGeneration: 1 }),
    sampleTrustedTime,
    ensureBusinessTime: async () => ({ ok: true, value: sampleTrustedTime() }),
    listBots: async () => ({ ok: true, value: { supported: true, bots: options.noPersonalGrants ? [] : [botDirItem, ...(options.groups ? [writerDirItem] : [])] } }),
    ...(options.groups ? {
      listPersonalBots: async () => ({ ok: true, value: { schemaVersion: 1, creation: null, bots: [botId, "writer"].map((id, index) => ({
        nodeId, botId: id, displayName: index === 0 ? "Research Bot" : "Writer Bot", avatar: "cetus", revision: 1,
        operationId: `op_${id}`, state: "ready",
      })) } }),
    } : {}),
    ...(options.shared ? {
      listSharedBotGroups: (...args) => options.shared.directory?.(...args) ?? Promise.resolve({ ok: true,
        value: { schemaVersion: 1, groups: options.shared.views ?? [], canCreate: true, canJoin: true } }),
      saveSharedBotGroup: (...args) => options.shared.save(...args),
      retireSharedBotGroup: (...args) => options.shared.retire(...args),
      sharedBotGroupInvites: (...args) => options.shared.invites(...args),
      connectSharedBotGroup: input => connect({ ...input, botId: BOT_SHARED_GROUP_ANCHOR }),
    } : {}),
    connectBot: input => connect(input),
  };

  async function connect({ nodeId: targetNodeId, botId: targetBotId, registrationId: regId, groupScope }) {
    connectionRequests.push({ targetNodeId, targetBotId, groupScope });
    if (connectOffline) return { ok: false, error: "network", retryable: true };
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
        ...(groupScope ? { groupScope } : {}),
      },
      sha256Hex,
    );
    const binding = {
      schemaVersion: 1,
      nodeId: targetNodeId,
      botId: targetBotId,
      ...(groupScope ? { groupScope: options.shared.bindingScope?.(groupScope) ?? groupScope } : {}),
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
      grantEpoch: targetBotId === "writer" ? writerDirItem.grantEpoch : botDirItem.grantEpoch,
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
          ...(groupScope ? { groupScope: options.shared.leaseScope?.(groupScope) ?? groupScope } : {}),
          accountId,
          registrationId: regId,
          deviceId: identity.deviceId,
          leaseId,
          loginSessionId,
          deviceKeyFingerprint,
          authEpoch: { account: 1, node: 1, registration: 1, botGrant: binding.grantEpoch },
          policyRevision: 1,
          issuedAt: now,
          expiresAt: now + 300_000,
          loginAbsoluteExpiresAt: session.absoluteExpiresAt,
        },
      },
      issuerKey.privateKey,
    );
    return { ok: true, value: { schemaVersion: 1, binding, lease } };
  }

  const storage = createMemoryStore();
  const cache = new BotCache(storage);
  await cache.init(session);
  const publicTransport = createNodePublicWssTransport({
    resolveTestUrl: () => `ws://127.0.0.1:${wsPort}${BOT_PROTOCOL_PATH}`,
  });
  const revokedEvents = [];
  const startStore = cache => {
    const store = new BotStore({
      account,
      crypto,
      publicTransport,
      cache,
      now: options.now,
      heartbeatIntervalMs: 60_000,
      onBotRevoked: evt => revokedEvents.push(evt),
    });
    store.syncSession();
    t.after(() => {
      store.groups.setHomeVisible(false);
      store.setForeground(false);
      store.closeBot();
    });
    return store;
  };
  const store = startStore(cache);
  store.confirmRegistration({ registrationId, epoch: 1 });
  store.setForeground(true);

  return {
    nodeId,
    botId,
    accountId,
    registrationId,
    store,
    cache,
    async coldStart() {
      const reloaded = new BotCache(storage);
      await reloaded.init(authorizedSession);
      return startStore(reloaded);
    },
    history,
    deliverables,
    rpcCalls,
    connectionRequests,
    storedValues: storage.map,
    activeSockets,
    revokedEvents,
    setSpoofNodeProof: v => { spoofNodeProof = v; },
    setConnectOffline: v => { connectOffline = v; },
    setDirectoryGrantEpoch: epoch => { botDirItem.grantEpoch = epoch; },
    setWriterGrantEpoch: epoch => { writerDirItem.grantEpoch = epoch; },
    setTurnHandler: fn => { turnHandler = fn; },
    setTurnStatus: status => { turnStatus = status; },
    setActiveTurnSnapshot: snap => { activeTurnSnapshot = snap; },
    setSubscribeReplayEvents: (events, { active = false, liveEvents = [] } = {}) => {
      subscribeReplay = { active, events, liveEvents };
    },
    setPendingConfirmations: list => { pendingConfirmations = list; },
    setGoogleHandler: handler => { handleGoogle = handler; },
    bumpGeneration: () => { connectionGeneration++; },
    replaceLogin: () => { authorizedSession = { ...session, loginSessionId: `ls_${b64urlEncode(randomBytes(16))}` }; },
  };
}

test("Bot DSH needs the negotiated marker and uses the current Bot socket for its own switch", async t => {
  const legacy = await createBotTestHarness(t, { appConnections: { caps: [BOT_CAP_DSH_DISPATCH] } });
  await legacy.store.openBot(legacy.nodeId, legacy.botId);
  const oldContext = legacy.store.getSnapshot().active.context;
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_DSH_DISPATCH));
  assert.equal(legacy.store.isCurrentDshConnection(oldContext), false);
  await assert.rejects(legacy.store.dshConnection(oldContext, { action: "list" }), { code: "capability/unavailable" });
  assert.equal(legacy.rpcCalls.some(call => call.method === "bot/dsh/connection"), false);

  const hosts = [{ hostId: "h_" + "c".repeat(32), displayName: "Studio", displayAlias: null, online: true }];
  let botEnabled = false;
  let replyLater;
  let defer = false;
  const current = await createBotTestHarness(t, { appConnections: {
    caps: [BOT_CAP_DSH_DISPATCH], markers: { dshDispatch: true },
    handle: ({ args }, reply) => {
      if (args.action === "toggle") botEnabled = args.botEnabled;
      const response = { botEnabled, hosts };
      if (defer) replyLater = () => reply(response);
      else reply(response);
    },
  } });
  await current.store.openBot(current.nodeId, current.botId);
  const context = current.store.getSnapshot().active.context;
  assert.equal(current.store.isCurrentDshConnection(context), true);
  assert.equal(current.store.getSnapshot().active.dshAccess, null);
  assert.deepEqual(await current.store.dshConnection(context, { action: "list" }), { botEnabled: false, hosts });
  assert.equal(current.store.getSnapshot().active.dshAccess.hosts.size, 0);
  assert.deepEqual(await current.store.dshConnection(context, { action: "toggle", botEnabled: true }), { botEnabled: true, hosts });
  assert.deepEqual([...current.store.getSnapshot().active.dshAccess.hosts], [hosts[0].hostId]);
  assert.deepEqual(current.rpcCalls.filter(call => call.method === "bot/dsh/connection").map(call => call.args),
    [{ action: "list" }, { action: "toggle", botEnabled: true }]);
  defer = true;
  const late = current.store.dshConnection(context, { action: "list" });
  await waitFor(() => !!replyLater);
  current.bumpGeneration();
  replyLater();
  await assert.rejects(late);
  assert.equal(current.store.isCurrentDshConnection(context), false);
});

test("Bot DSH confirmations are one-shot and receipts project from terminal and history without entering cache", async t => {
  const receipt = { hostId: "h_" + "c".repeat(32), hostName: "Studio", workspaceName: "Repo", sessionId: "session-42" };
  let allowed = false;
  const h = await createBotTestHarness(t, { appConnections: {
    caps: [BOT_CAP_DSH_DISPATCH], markers: { dshDispatch: true },
    handle(_frame, reply, deny) {
      if (!allowed) return deny("permission/denied", "revoked");
      reply({ botEnabled: true, hosts: [{ hostId: receipt.hostId, displayName: "Studio", displayAlias: null, online: true }] });
    },
  } });
  await h.store.openBot(h.nodeId, h.botId);
  const now = Date.now();
  const confirmation = { confirmId: "c_dsh", turnId: "turn_dsh", toolCallId: "call_dsh", toolName: "bot_dsh_dispatch",
    title: "Confirm", summary: "Studio", argsDigest: "c".repeat(64), createdAt: now, expiresAt: now + 60_000,
    argsPreview: { ...receipt, action: "send_to_session", sessionName: "Tests", instruction: "Run the tests" } };
  for (const sock of h.activeSockets) {
    sock.send(encodeBotFrame({ t: "bot/confirm/request", turnId: "turn_dsh", threadId: "thr_main", seq: 1, confirmation }));
  }
  await waitFor(() => h.store.getSnapshot().active?.pendingConfirmations.length === 1);
  const refresh = () => h.store.dshConnection(h.store.getSnapshot().active.context, { action: "list" });
  assert.equal(await h.store.respondConfirmation("c_dsh", { approved: true }), false);
  allowed = true;
  await refresh();
  allowed = false;
  await assert.rejects(refresh(), { code: "permission/denied" });
  assert.equal(h.store.getSnapshot().active.dshAccess, null);
  assert.equal(await h.store.respondConfirmation("c_dsh", { approved: true }), false);
  allowed = true;
  await refresh();
  assert.equal(await h.store.respondConfirmation("c_dsh", { approved: true, grantScope: "turn" }), false);
  assert.equal(h.rpcCalls.some(call => call.method === "bot/confirm/respond"), false);
  assert.equal(await h.store.respondConfirmation("c_dsh", { approved: true }), true);
  for (const sock of h.activeSockets) {
    sock.send(encodeBotFrame({ t: "bot/turn/terminal", turnId: "turn_dsh", requestId: "req_dsh", threadId: "thr_main",
      seq: 2, status: "completed", dshDispatches: [receipt], finishedAt: now + 1 }));
  }
  await waitFor(() => h.store.getSnapshot().active?.messages.some(message => message.dshDispatches?.length));
  assert.deepEqual(h.store.getSnapshot().active.messages.at(-1).dshDispatches, [receipt]);
  await h.cache.flush();
  assert.equal(JSON.stringify(h.cache.getActiveHistory(h.nodeId, h.botId)).includes(receipt.sessionId), false);

  h.history[0].dshDispatches = [receipt];
  await h.store.reconnectActive();
  assert.deepEqual(h.store.getSnapshot().active.messages[0].dshDispatches, [receipt]);
  delete h.history[0].dshDispatches;
  await h.store.reconnectActive();
  assert.equal(h.store.getSnapshot().active.messages[0].dshDispatches, undefined);
});

test("Google RPC requires the configured node marker even when an old node echoes the capability", async t => {
  const h = await createBotTestHarness(t, { google: { cap: true, marker: false } });
  await h.store.openBot(h.nodeId, h.botId);
  const context = h.store.getSnapshot().active.context;
  assert.ok(context.negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION));
  await assert.rejects(h.store.googleConnection(context, { action: "view" }), { code: "capability/unavailable" });
  assert.equal(h.rpcCalls.some(call => call.method === "bot/google/connection"), false);
  assert.equal(h.store.getSnapshot().active.connectionState, "connected");
});

test("all connector RPCs require current policy and validate arguments before dispatch", async t => {
  let now = Date.now();
  const h = await createBotTestHarness(t, {
    now: () => now,
    google: { cap: true, marker: true },
    appConnections: {
      caps: [BOT_CAP_CLI_CONNECTORS, BOT_CAP_MAIL_CONNECTION, BOT_CAP_MCP_CONNECTIONS,
        BOT_CAP_GITLAB_CONNECTION, BOT_CAP_CTEAM_CONNECTION, BOT_CAP_OBSIDIAN_CONNECTION],
      markers: {
        cliConnectors: { github: true }, mailConnection: { providers: ["qq"] },
        mcpConnections: { enabled: true, oauthEnabled: false, maxServers: 5 },
        gitlabConnection: true, cteamConnection: true, obsidianConnection: true,
      },
      handle: ({ method }, reply) => reply(method === "bot/mcp/connection"
        ? { action: "list", servers: [] } : { action: "list", connections: [] }),
    },
  });
  await h.store.openBot(h.nodeId, h.botId);
  const context = h.store.getSnapshot().active.context;
  const kinds = ["google", "mail", "cli", "mcp", "cteam", "gitlab", "obsidian"];
  for (const kind of kinds) {
    assert.equal(h.store.isCurrentAppConnection(kind, context), true, kind);
    await assert.rejects(h.store[`${kind}Connection`](context, { action: "invalid" }), { code: "protocol/args-invalid" });
  }
  for (const kind of ["mail", "cli", "mcp"]) {
    assert.equal((await h.store[`${kind}Connection`](context, { action: "list" })).action, "list");
    assert.equal(h.rpcCalls.at(-1).method, `bot/${kind}/connection`);
  }
  const before = h.rpcCalls.length;
  now = context.policyExpiresAt;
  for (const kind of kinds) {
    assert.equal(h.store.isCurrentAppConnection(kind, context), false, kind);
    await assert.rejects(h.store[`${kind}Connection`](context, { action: "list" }), { code: "capability/unavailable" });
  }
  assert.equal(h.rpcCalls.length, before);
});

test("Google RPC verifies response shape and action on the authenticated Bot socket", async t => {
  const h = await createBotTestHarness(t, { google: { cap: true, marker: true } });
  await h.store.openBot(h.nodeId, h.botId);
  const context = h.store.getSnapshot().active.context;
  const view = { action: "view" };
  assert.equal(h.store.isCurrentGoogleConnection(context), true);
  assert.deepEqual(await h.store.googleConnection(context, view), { action: "view", connection: null });
  assert.deepEqual(h.rpcCalls.at(-1), { method: "bot/google/connection", args: view });
  h.setGoogleHandler((_, reply) => reply({ action: "disconnect", connection: null }));
  await assert.rejects(h.store.googleConnection(context, view), /Invalid Google connection response/);
  h.setGoogleHandler(({ action }, reply) => reply({ action, attemptId: b64urlEncode(randomBytes(16)),
    authorizationUrl: "https://accounts.google.com.evil.test/o/oauth2/v2/auth?state=demo", expiresAt: Date.now() + 60_000 }));
  await assert.rejects(h.store.googleConnection(context, { action: "start", changeOperationId: `op_${"A".repeat(22)}` }), /Invalid Google connection response/);
  await h.store.reconnectActive();
  await assert.rejects(h.store.googleConnection(context, view), { code: "capability/unavailable" });
});

test("Google discards late results after platform generation or login changes", async t => {
  const h = await createBotTestHarness(t, { google: { cap: true, marker: true } });
  const view = { action: "view" };
  for (const [invalidate, code] of [[h.bumpGeneration, "turn/cancelled"], [h.replaceLogin, "authority/unavailable"]]) {
    await h.store.openBot(h.nodeId, h.botId);
    const context = h.store.getSnapshot().active.context;
    const dispatched = Promise.withResolvers();
    h.setGoogleHandler((_, reply) => dispatched.resolve(reply));
    const pending = h.store.googleConnection(context, view);
    const reply = await dispatched.promise;
    invalidate();
    reply({ action: "view", connection: null });
    await assert.rejects(pending, { code });
    assert.equal(h.store.isCurrentGoogleConnection(context), false);
    const rpcCount = h.rpcCalls.length;
    await assert.rejects(h.store.googleConnection(context, view), { code: "capability/unavailable" });
    assert.equal(h.rpcCalls.length, rpcCount);
    h.store.closeBot();
  }
});

test("Phase 2 caps are advertised and CTeam stays out of the app catalog until the live context authorizes it", async t => {
  const caps = [BOT_CAP_GITLAB_CONNECTION, BOT_CAP_CTEAM_CONNECTION, BOT_CAP_OBSIDIAN_CONNECTION];
  for (const cap of caps) assert.ok(BOT_CLIENT_CAPS.includes(cap));
  assert.deepEqual(visibleBotAppConnectors(false), ["gitlab", "obsidian"]);
  const h = await createBotTestHarness(t, { appConnections: { caps, markers: { gitlabConnection: true, obsidianConnection: true } } });
  await h.store.openBot(h.nodeId, h.botId);
  const context = h.store.getSnapshot().active.context;
  assert.ok(context.negotiatedCaps.includes(BOT_CAP_CTEAM_CONNECTION));
  const showCTeam = h.store.isCurrentAppConnection("cteam", context);
  assert.equal(showCTeam, false);
  assert.equal(visibleBotAppConnectors(showCTeam).includes("cteam"), false);
  await assert.rejects(h.store.cteamConnection(context, { action: "view" }), { code: "capability/unavailable" });
  assert.equal(h.rpcCalls.some(call => call.method === "bot/cteam/connection"), false);
});

test("BotStore accepts extended MCP directories only after negotiation on the authenticated connection", async t => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_MCP_TOOL_DIRECTORY));
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_ACCOUNT_CONNECTORS));
  const names = Array.from({ length: BOT_MCP_MAX_TOOL_NAMES + 2 }, (_, index) => `tool_${index}`);
  for (const extended of [false, true]) {
    let toolNames = names.slice(0, BOT_MCP_MAX_TOOL_NAMES);
    const h = await createBotTestHarness(t, { appConnections: {
      caps: [BOT_CAP_MCP_CONNECTIONS, BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_ACCOUNT_CONNECTORS, ...(extended ? [BOT_CAP_MCP_TOOL_DIRECTORY] : [])],
      markers: { mcpConnections: { enabled: true, oauthEnabled: true, maxServers: 16 }, connectorAccess: true,
        ...(extended ? { accountConnectors: true } : {}) },
      handle: (_frame, reply) => reply({ action: "list", servers: [{ serverId: `mcp_${"A".repeat(22)}`, name: "Notion",
        url: "https://mcp.notion.com/mcp", state: "ready", authMode: "oauth", revision: 1, enabledForBot: true,
        toolCount: names.length, toolNames }] }),
    } });
    await h.store.openBot(h.nodeId, h.botId);
    const context = h.store.getSnapshot().active.context;
    assert.equal(context.negotiatedCaps.includes(BOT_CAP_MCP_TOOL_DIRECTORY), extended);
    assert.equal(context.accountConnectors === true, extended);
    const list = () => h.store.mcpConnection(context, { action: "list" });
    const [limited] = (await list()).servers;
    assert.equal(limited.toolCount, names.length);
    assert.deepEqual(limited.toolNames, toolNames);
    toolNames = names;
    if (extended) assert.deepEqual((await list()).servers[0].toolNames, names);
    else await assert.rejects(list(), /Invalid MCP connector response/);
  }
});

test("even on legacy nodes, connector settings never request a Bot roster, exception, reverse lookup or toggle", async t => {
  const h = await createBotTestHarness(t, { appConnections: {
    caps: [BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_GITLAB_CONNECTION, BOT_CAP_CTEAM_CONNECTION, BOT_CAP_OBSIDIAN_CONNECTION],
    markers: { connectorAccess: true, gitlabConnection: true, cteamConnection: true, obsidianConnection: true },
    handle: (_frame, _reply, fail) => fail("permission/denied", "Unexpected request"),
  } });
  await h.store.openBot(h.nodeId, h.botId);
  const context = h.store.getSnapshot().active.context;
  const before = h.rpcCalls.length;
  const target = { app: "google", instance: "default" };
  for (const request of [
    { action: "list", view: "members", target, service: "calendar" },
    { action: "list", view: "bot", botId: h.botId },
    ...["*", "calendar"].map(service => ({ action: "preview", target, expectedRevision: 1,
      change: { kind: "exception", service, botId: h.botId, blocked: true } })),
  ]) {
    await assert.rejects(h.store.connectorAccess(context, { schemaVersion: 1, ...request }), { code: "protocol/args-invalid" });
  }
  for (const kind of ["gitlab", "cteam", "obsidian"]) {
    const request = { action: "toggle", revision: 1, botEnabled: false, ...(kind === "gitlab" ? { instanceId: "a".repeat(32) } : {}) };
    await assert.rejects(h.store[`${kind}Connection`](context, request), { code: "protocol/args-invalid" });
  }
  assert.equal(h.rpcCalls.length, before);
});

test("Phase 2 RPCs validate arguments, full GitLab lists, requested action and instance, and Obsidian outcomes", async t => {
  const view = { revision: 1, botEnabled: true, state: "connected" };
  const gitlab = { ...view, instanceId: "a".repeat(32), baseUrl: "https://gitlab.example.com", alias: null };
  const cteam = { ...view, userId: "test-team-user" };
  const obsidian = { ...view, remoteUrl: "https://git.example.com/notes.git", branch: "main", notesSubdir: "notes",
    skillsSubdir: "skills", writePolicy: "always_ask" };
  const connections = Array.from({ length: BOT_MAX_GITLAB_INSTANCES }, (_, index) => ({
    ...gitlab, instanceId: index.toString(16).padStart(32, "0"), alias: index === 0 ? "Personal" : null,
  }));
  let result;
  const h = await createBotTestHarness(t, { appConnections: {
    caps: [BOT_CAP_GITLAB_CONNECTION, BOT_CAP_CTEAM_CONNECTION, BOT_CAP_OBSIDIAN_CONNECTION],
    markers: { gitlabConnection: true, cteamConnection: true, obsidianConnection: true },
    handle: (_frame, reply) => reply(result),
  } });
  await h.store.openBot(h.nodeId, h.botId);
  const context = h.store.getSnapshot().active.context;
  assert.ok(visibleBotAppConnectors(h.store.isCurrentAppConnection("cteam", context)).includes("cteam"));

  result = { action: "list", connections };
  assert.deepEqual(await h.store.gitlabConnection(context, { action: "list" }), result);
  result = { action: "list", connections: [...connections, gitlab] };
  await assert.rejects(h.store.gitlabConnection(context, { action: "list" }), /Invalid connector response/);
  const request = { action: "test", instanceId: gitlab.instanceId };
  result = { action: "test", connection: { ...gitlab, instanceId: "b".repeat(32) } };
  await assert.rejects(h.store.gitlabConnection(context, request), /Invalid GitLab connection instance/);
  result = { action: "view", connection: gitlab };
  await assert.rejects(h.store.gitlabConnection(context, request), /Invalid connector response/);
  result = { action: "test", connection: gitlab };
  assert.deepEqual(await h.store.gitlabConnection(context, request), result);
  assert.deepEqual(h.rpcCalls.at(-1), { method: "bot/gitlab/connection", args: request });

  result = { action: "connect", connection: cteam };
  assert.deepEqual(await h.store.cteamConnection(context, { action: "connect", userId: cteam.userId, accessToken: "test-token" }), result);
  const prior = h.rpcCalls.length;
  await assert.rejects(h.store.cteamConnection(context, { action: "connect", userId: "a b", accessToken: "test-token" }),
    { code: "protocol/args-invalid" });
  assert.equal(h.rpcCalls.length, prior);
  result = { action: "view", connection: { ...cteam, accessToken: "unexpected-secret" } };
  await assert.rejects(h.store.cteamConnection(context, { action: "view" }), /Invalid connector response/);

  result = { action: "sync", connection: obsidian, status: "conflict" };
  assert.deepEqual(await h.store.obsidianConnection(context, { action: "sync" }), result);
  result = { ...result, status: "unknown" };
  await assert.rejects(h.store.obsidianConnection(context, { action: "sync" }), /Invalid connector response/);
  result = { action: "update_policy", connection: { ...obsidian, writePolicy: "auto_notes" } };
  assert.deepEqual(await h.store.obsidianConnection(context, { action: "update_policy", writePolicy: "auto_notes", revision: 1 }), result);
});

test("Phase 2 RPCs and CTeam catalog authorization retire on generation, login, and socket changes", async t => {
  const dispatched = Promise.withResolvers();
  const h = await createBotTestHarness(t, { appConnections: {
    caps: [BOT_CAP_CTEAM_CONNECTION], markers: { cteamConnection: true },
    handle: (_frame, reply) => dispatched.resolve(reply),
  } });
  await h.store.openBot(h.nodeId, h.botId);
  const context = h.store.getSnapshot().active.context;
  const pending = h.store.cteamConnection(context, { action: "test" });
  const reply = await dispatched.promise;
  h.bumpGeneration();
  reply({ action: "test", connection: { userId: "team-user", revision: 1, botEnabled: true, state: "connected" } });
  await assert.rejects(pending, { code: "turn/cancelled" });
  assert.equal(visibleBotAppConnectors(h.store.isCurrentAppConnection("cteam", context)).includes("cteam"), false);
  await h.store.reconnectActive();
  const reconnected = h.store.getSnapshot().active.context;
  assert.notEqual(reconnected, context);
  assert.equal(h.store.isCurrentAppConnection("cteam", reconnected), true);
  await assert.rejects(h.store.cteamConnection(context, { action: "view" }), { code: "capability/unavailable" });
  h.replaceLogin();
  assert.equal(h.store.isCurrentAppConnection("cteam", reconnected), false);
});

test("Phase 2 connection errors and connector write confirmations render native text", () => {
  const codes = ["connector/target-blocked", "connector/auth-failed", "connector/connect-failed", "connector/not-connected",
    "connector/conflict", "connector/limit-exceeded", "obsidian/unsafe-path", "obsidian/quota-exceeded", "obsidian/sync-failed"];
  for (const code of codes) assert.match(humanizeBotRpcError(code, "unexpected"), /[\u3400-\u9fff]/u);

  const gitlab = { toolName: "bot_gitlab_write", argsPreview: { request: { action: "create_merge_request",
    projectId: "group/project", sourceBranch: "topic", targetBranch: "main", title: "Fix tests" } } };
  const gitlabView = formatBotConfirmation(gitlab);
  assert.equal(gitlabView.title, "确认写入 GitLab");
  assert.deepEqual(gitlabView.rows.slice(0, 2), [{ label: "操作", value: "创建合并请求" }, { label: "项目", value: "group/project" }]);
  assert.ok(gitlabView.rows.some(row => row.label === "目标分支" && row.value === "main"));
  assert.equal(getBotConfirmationActions(gitlab).allowTurnGrant, false);

  const obsidian = formatBotConfirmation({ toolName: "bot_obsidian_write", argsPreview: { action: "append_note",
    path: "notes/today.md", content: "x".repeat(350) } });
  assert.equal(obsidian.title, "确认写入 Obsidian");
  assert.deepEqual(obsidian.rows.slice(0, 2), [{ label: "操作", value: "追加笔记内容" }, { label: "笔记路径", value: "notes/today.md" }]);
  assert.equal(obsidian.rows[2].value.length, 281);
  assert.equal(JSON.parse(obsidian.rawJson).content.length, 350);
});

test("BotStore completes 4-step Ed25519 handshake, streams turns, persists BotCache, and falls back to offline read-only", async t => {
  const h = await createBotTestHarness(t);
  await h.store.refreshDirectory();
  assert.equal(h.store.getSnapshot().bots.length, 1);

  h.setTurnHandler((ws, frame, replyOk) => {
    const turnId = "turn_stream_1";
    const now = Date.now();
    replyOk({ turnId, status: "started" });
    setTimeout(() => {
      ws.send(encodeBotFrame({
        t: "bot/turn/started",
        turnId,
        requestId: frame.args.requestId,
        threadId: "thr_main",
        seq: 1,
        model: "deepseek-chat",
        startedAt: now,
      }));
      ws.send(encodeBotFrame({
        t: "bot/tool/progress",
        turnId,
        threadId: "thr_main",
        seq: 2,
        toolCallId: "tc_1",
        toolName: "web_search",
        phase: "started",
        summary: "正在搜索",
        at: now + 1,
      }));
      ws.send(encodeBotFrame({
        t: "bot/turn/delta",
        turnId,
        threadId: "thr_main",
        seq: 3,
        kind: "text",
        delta: "调研结果：",
        at: now + 2,
      }));
      ws.send(encodeBotFrame({
        t: "bot/turn/delta",
        turnId,
        threadId: "thr_main",
        seq: 4,
        kind: "text",
        delta: "一切顺利。",
        at: now + 3,
      }));
      h.history.push(
        { messageId: "h_3", role: "user", text: frame.args.text, createdAt: now + 4 },
        { messageId: "h_4", role: "assistant", text: "调研结果：一切顺利。", createdAt: now + 5 },
      );
      ws.send(encodeBotFrame({
        t: "bot/turn/terminal",
        turnId,
        requestId: frame.args.requestId,
        threadId: "thr_main",
        seq: 5,
        status: "completed",
        text: "调研结果：一切顺利。",
        deliverables: [],
        finishedAt: now + 6,
      }));
    }, 10);
  });

  await h.store.openBot(h.nodeId, h.botId);
  assert.equal(h.store.getSnapshot().active?.connectionState, "connected", `lastError: ${h.store.getSnapshot().active?.lastError}`);
  assert.equal(h.store.getSnapshot().active?.messages.length, 2);
  assert.equal(h.store.getSnapshot().active?.completedTurnId, null);

  const sent = await h.store.sendMessage("帮我查一下最新进展");
  assert.equal(sent.ok, true);
  await waitFor(() => h.store.getSnapshot().active?.streaming === null && h.store.getSnapshot().active?.messages.some(m => m.text.includes("一切顺利")));
  assert.equal(h.store.getSnapshot().active?.completedTurnId, "turn_stream_1");
  await h.cache.flush();

  // Close and reopen while offline -> must show encrypted BotCache in offlineReadOnly mode!
  h.store.closeBot();
  h.setConnectOffline(true);
  await h.store.openBot(h.nodeId, h.botId);
  const offlineActive = h.store.getSnapshot().active;
  assert.equal(offlineActive?.offlineReadOnly, true);
  assert.equal(offlineActive?.connectionState, "offline");
  assert.ok(offlineActive?.messages.some(m => m.text.includes("一切顺利")));
  assert.equal(offlineActive?.completedTurnId, null);
});

test("task-capable chat preserves exact bytes only with explicit server support", async t => {
  for (const supported of [false,true]) {
    const h = await createBotTestHarness(t, {appConnections:{caps:[BOT_CAP_DSH_DISPATCH,"bot/v1/tasks","bot/v1/managed-skills"],
      handle: ({args},reply) => {
        assert.deepEqual(args,{threadId:'thr_main',messageIds:['user:turn']});
        reply({routes:[],reason:'unavailable'});
      },
      markers:{dshDispatch:true,managedSkillSpaceId:`space_${"a".repeat(32)}`,...(supported ? {tasks:true} : {})}}});
    await h.store.openBot(h.nodeId,h.botId);
    let value;
    h.setTurnHandler((_ws,frame,reply) => { value=frame.args.text; reply({turnId:"task_test",status:"completed"}); });
    const text = "  分析\r\n`e\u0301`\n禁止推送  ";
    assert.equal((await h.store.sendMessage(text)).ok,true);
    assert.equal(value,supported ? text : text.trim());
    const context = h.store.getSnapshot().active.context;
    const resolve = () => h.store.taskRequest(context,'bot/task/resolve',{messageIds:['user:turn'],threadId:'other'});
    if (supported) assert.deepEqual(await resolve(),{routes:[],reason:'unavailable'});
    else await assert.rejects(resolve(),{code:'capability/unavailable'});
    h.bumpGeneration();
    await assert.rejects(resolve(),{code:'capability/unavailable'});
  }
});

test("BotStore sends a visual attachment only on an advertised image route", async t => {
  const h = await createBotTestHarness(t, { chatFeatures: {
    webSearch: "unconfigured", webRead: "available", defaultModel: "deepseek-chat",
    imageModels: ["deepseek-reasoner"], attachmentMimeTypes: ["image/png"],
  } });
  await h.store.openBot(h.nodeId, h.botId);
  assert.ok(h.store.getSnapshot().active?.context?.chatFeatures);
  const bytes = new Uint8Array([1, 2, 3]);
  await assert.rejects(() => h.store.uploadAttachment({ fileName: "legacy.gif", mimeType: "image/gif", bytes }),
    error => error.code === "attachment/mime-not-allowed");
  const attachment = await h.store.uploadAttachment({ fileName: "image.png", mimeType: "image/png", bytes });
  assert.equal((await h.store.sendMessage("What is in the image?", { attachments: [attachment] })).code, "capability/unavailable");
  assert.equal(h.rpcCalls.some(call => call.method === "bot/turn/send"), false);
  h.setTurnHandler((_ws, _frame, replyOk) => replyOk({ turnId: "image_turn", status: "completed" }));
  const result = await h.store.sendMessage("What is in the image?", { attachments: [attachment], modelOverride: "deepseek-reasoner" });
  assert.equal(result.ok, true);
  assert.equal(h.rpcCalls.find(call => call.method === "bot/turn/send")?.args.modelOverride, "deepseek-reasoner");
  assert.equal(h.store.getSnapshot().active?.selectedModel, "deepseek-chat");
});

test("BotStore signals each successful live turn once and preserves it through history updates", async t => {
  const h = await createBotTestHarness(t);
  await h.store.openBot(h.nodeId, h.botId);
  const completedTurnId = () => h.store.getSnapshot().active?.completedTurnId;
  assert.equal(completedTurnId(), null);

  h.setTurnHandler((_ws, _frame, replyOk) => {
    replyOk({ turnId: "turn_ledger", status: "completed", replayed: true });
  });
  assert.equal((await h.store.sendMessage("ledger replay")).status, "completed");
  assert.equal(completedTurnId(), null);

  function sendTerminal(turnId, status, text = turnId) {
    const frame = {
      t: "bot/turn/terminal", turnId, status, text, threadId: "thr_main",
      requestId: `req_${turnId}`, seq: 1, finishedAt: Date.now(),
    };
    for (const sock of h.activeSockets) sock.send(encodeBotFrame(frame));
  }
  async function pushTerminal(turnId, status) {
    sendTerminal(turnId, status);
    await waitFor(() => h.store.getSnapshot().active?.messages.some(m => m.text === turnId));
  }

  await pushTerminal("turn_failed", "failed");
  assert.equal(completedTurnId(), null);
  await pushTerminal("turn_live_1", "completed");
  assert.equal(completedTurnId(), "turn_live_1");
  for (const status of ["cancelled", "incomplete", "unknown"]) {
    await pushTerminal(`turn_${status}`, status);
    assert.equal(completedTurnId(), "turn_live_1");
  }
  await h.store.reconcileUnknownTurn();
  assert.equal(completedTurnId(), "turn_live_1");
  await pushTerminal("turn_live_2", "completed");
  assert.equal(completedTurnId(), "turn_live_2");
  sendTerminal("turn_live_2", "completed", "duplicate of latest turn");
  sendTerminal("turn_live_1", "completed", "duplicate of older turn");
  // Wait for the next ordered event, without requiring a replay to overwrite the body.
  await pushTerminal("turn_barrier", "cancelled");
  const bodies = h.store.getSnapshot().active.messages.map(m => m.text);
  assert.deepEqual(bodies.filter(text => text.startsWith("turn_live_") || text.startsWith("duplicate of")), ["turn_live_1", "turn_live_2"]);
  assert.equal(completedTurnId(), "turn_live_2");
});

test("BotStore queries the original request after reopening and never resends automatically", async t => {
  const h = await createBotTestHarness(t, { turnStatus: "supported" });
  await h.store.openBot(h.nodeId, h.botId);
  h.setTurnHandler((_ws, _frame, replyOk) => replyOk({ status: "unknown" }));
  const result = await h.store.sendMessage("durable request ID only");
  assert.equal(result.code, "turn/result-unknown");
  const requestId = h.store.getSnapshot().active.inFlightRequest.requestId;
  h.store.closeBot();
  h.setTurnStatus("running");
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.turnRecovery?.status === "running");
  const recovery = h.store.getSnapshot().active.turnRecovery;
  assert.equal(recovery.request.requestId, requestId);
  assert.equal(recovery.request.text, undefined, "the cache stores only the request ID and time");
  h.setTurnStatus("completed");
  await h.store.reconcileUnknownTurn();
  assert.equal(h.store.getSnapshot().active.turnRecovery.status, "completed");
  assert.equal(h.store.getSnapshot().active.inFlightRequest, null);
  assert.deepEqual(h.rpcCalls.filter(call => call.method === "bot/turn/status").map(call => call.args.requestId), [requestId, requestId]);
  assert.equal(h.rpcCalls.filter(call => call.method === "bot/turn/send").length, 1);
});

test("BotStore prepends recent history and preserves the loaded prefix on reconnect", async t => {
  const row = n => ({ messageId: `msg${n}`, text: `message ${n}`, role: "user", createdAt: n });
  let latest = [row(3), row(4)];
  const h = await createBotTestHarness(t, { historyPages: args => {
    assert.equal(args.order, "recent");
    if (args.cursor) assert.equal(args.cursor, "before:msg3");
    return { threadId: "thr_main", items: args.cursor ? [row(1), row(2)] : latest,
      hasMore: !args.cursor, nextCursor: args.cursor ? null : "before:msg3" };
  } });
  const ids = () => h.store.getSnapshot().active.messages.map(message => message.messageId);
  await h.store.openBot(h.nodeId, h.botId);
  assert.deepEqual(ids(), ["msg3", "msg4"]);
  await h.store.loadMoreHistory();
  assert.deepEqual(ids(), ["msg1", "msg2", "msg3", "msg4"]);
  latest = [row(4), row(5)];
  await h.store.reconnectActive();
  assert.deepEqual(ids(), ["msg1", "msg2", "msg3", "msg4", "msg5"]);
  assert.equal(h.store.getSnapshot().active.hasMoreHistory, false);
});

const oldReceipt = "电脑任务已完成（已核实执行证据）：旧主机 · 旧工作区，已核实交付文件：旧文件.md。";
const receipt = (milestone, createdAt) => ({ messageId: `drec:att_${createdAt}:${milestone}`, role: "assistant", text: oldReceipt, createdAt });
const safeReceipt = (message, expected) => {
  assert.match(message, expected);
  assert.doesNotMatch(message, /已完成|已核实|已可读|旧主机|旧工作区|旧文件/);
};

for (const legacyHistory of [false, true]) test(`B04 ${legacyHistory ? "旧" : "新"}分页和重连只投影受控助手回执，保留同文对话与合法入口`, async t => {
  const ordinary = [
    { ...receipt("succeeded", 1), role: "user" },
    ...["reply", "drec::succeeded", "drec:att:x:turn_end", "drec:a:constructor", "drec:a:succeeded:extra"].map((messageId, i) =>
      ({ ...receipt("succeeded", i + 2), messageId })),
  ];
  const meta = { dispatchId: "dp", attemptId: "att_8", milestone: "succeeded", hostId: "h_" + "a".repeat(32),
    hostName: "电脑", workspaceName: "项目", sessionId: "session", files: [{ ref: "ref", name: "report.md" }] };
  const before = [...ordinary, receipt("turn_end", 7)];
  const after = [{ ...receipt("succeeded", 8), dispatchReceipt: meta }, receipt("succeeded", 9)];
  const h = await createBotTestHarness(t, { legacyHistory, historyPages: args => {
    assert.equal(args.order, legacyHistory ? undefined : "recent");
    return { threadId: "thr_main", items: Boolean(args.cursor) === legacyHistory ? after : before,
      hasMore: !args.cursor, nextCursor: args.cursor ? null : "page2" };
  } });
  const messages = () => h.store.getSnapshot().active.messages;
  await h.store.openBot(h.nodeId, h.botId);
  safeReceipt(messages().at(-1).text, legacyHistory ? /本轮已结束/ : /本轮执行成功/);
  await h.store.loadMoreHistory();
  assert.deepEqual(messages().slice(0, ordinary.length), ordinary);
  safeReceipt(messages().at(-3).text, /本轮已结束.*待核实/);
  safeReceipt(messages().at(-2).text, /本轮执行成功.*待核实/);
  assert.deepEqual(messages().at(-2).dispatchReceipt, meta);
  assert.equal(messages().at(-1).dispatchReceipt, undefined);
  delete after[0].dispatchReceipt;
  await h.store.reconnectActive();
  if (legacyHistory) await h.store.loadMoreHistory();
  assert.equal(messages().at(-2).dispatchReceipt, undefined);
  assert.equal(messages().length, 9);
  safeReceipt(messages().at(-1).text, /本轮执行成功.*待核实/);
  assert.ok(h.rpcCalls.every(c => c.method !== "bot/turn/send"));
});

test("B04 旧缓存离线冷启与会话列表不复述回执坐标，不为展示改写存储，重连后只用新授权", async t => {
  const milestones = ["needs_user", "failed", "interrupted", "cancelled", "turn_end", "succeeded"];
  const items = milestones.map((milestone, i) => receipt(milestone, i + 1));
  const h = await createBotTestHarness(t, { historyPages: () => ({ threadId: "thr_main", items, nextCursor: null, hasMore: false }) });
  const { resolveDisplayBots } = mount({ renderer: { configure() {}, react() {}, load: component => component("ui/codex/BotHomeSection") } });
  const list = store => resolveDisplayBots(store.getSnapshot()).find(row => row.botId === h.botId);
  await h.store.openBot(h.nodeId, h.botId);
  await h.cache.flush();
  safeReceipt(list(h.store).lastMessagePreview, /本轮执行成功/);
  const record = JSON.parse(h.storedValues.get(BOT_CACHE_STORAGE_KEY));
  assert.doesNotMatch(JSON.stringify(record.bots[0].history), /旧主机|旧工作区|旧文件/);
  h.store.closeBot();
  h.store.setForeground(false);
  for (const [i, expected] of [/审批或提问/, /本轮执行失败/, /本轮已中断/, /已受理.*本轮已取消/, /本轮已结束/, /本轮执行成功/].entries()) {
    record.bots[0].history.messages = [{ ...items[i], role: "user", messageId: "drec:user:succeeded" },
      { ...items[i], messageId: "regular" }, items[i]];
    const saved = JSON.stringify(record);
    h.storedValues.set(BOT_CACHE_STORAGE_KEY, saved);
    const cold = await h.coldStart();
    safeReceipt(list(cold).lastMessagePreview, expected);
    await cold.openBot(h.nodeId, h.botId);
    const { messages, offlineReadOnly } = cold.getSnapshot().active;
    assert.equal(offlineReadOnly, true);
    assert.deepEqual(messages.slice(0, 2).map(m => m.text), [oldReceipt, oldReceipt]);
    safeReceipt(messages.at(-1).text, expected);
    assert.equal(h.storedValues.get(BOT_CACHE_STORAGE_KEY), saved);
    if (i < items.length - 1) { cold.closeBot(); continue; }
    cold.confirmRegistration({ registrationId: h.registrationId, epoch: 1 });
    await cold.reconnectActive();
    assert.equal(cold.getSnapshot().active.offlineReadOnly, false);
    safeReceipt(list(cold).lastMessagePreview, /本轮执行成功/);
    assert.equal(cold.getSnapshot().active.messages.length, items.length);
    cold.confirmRegistration(null);
    assert.deepEqual(cold.getSnapshot().active.messages, []);
    assert.equal(list(cold), undefined);
  }
});

test("BotStore cold start shows scoped history before dialing and refreshes it in place", async t => {
  const text = "x".repeat(8_300);
  const saved = { messageId: "cached", text, role: "assistant", createdAt: 1 };
  const newer = { messageId: "newer", text: "new reply", role: "assistant", createdAt: 2 };
  let items = [saved];
  const h = await createBotTestHarness(t, { historyPages: () => ({ threadId: "thr_main", items, nextCursor: null, hasMore: false }) });
  await h.store.openBot(h.nodeId, h.botId);
  await h.cache.flush();
  h.store.closeBot();
  h.store.setForeground(false);
  const historyCalls = h.rpcCalls.filter(call => call.method === "bot/history").length;

  const cold = await h.coldStart();
  assert.equal(cold.getSnapshot().cachedBots.length, 1);
  const open = cold.openBot(h.nodeId, h.botId);
  assert.equal(cold.getSnapshot().active.messages[0]?.messageId, saved.messageId);
  assert.equal(cold.getSnapshot().active.messages[0]?.truncated, true);
  assert.equal(cold.getSnapshot().active.offlineReadOnly, true);
  await open;
  assert.equal(cold.getSnapshot().active.connectionState, "offline");
  assert.equal(h.rpcCalls.filter(call => call.method === "bot/history").length, historyCalls);

  items = [saved, newer];
  cold.confirmRegistration({ registrationId: h.registrationId, epoch: 1 });
  await cold.reconnectActive();
  assert.deepEqual(cold.getSnapshot().active.messages, items);
  assert.equal(cold.getSnapshot().active.offlineReadOnly, false);
  assert.equal(h.rpcCalls.filter(call => call.method === "bot/history").length, historyCalls + 1);

  cold.confirmRegistration(null);
  assert.deepEqual(cold.getSnapshot().active.messages, []);
  assert.equal(cold.getSnapshot().cachedBots.length, 0);
});

test("BotStore drops a cold-start preview when the first verified registration has a new epoch", async t => {
  const h = await createBotTestHarness(t);
  await h.store.openBot(h.nodeId, h.botId);
  await h.cache.flush();
  h.store.closeBot();
  h.store.setForeground(false);
  const cold = await h.coldStart();
  await cold.openBot(h.nodeId, h.botId);
  assert.ok(cold.getSnapshot().active.messages.length > 0);

  cold.confirmRegistration({ registrationId: h.registrationId, epoch: 2 });
  assert.deepEqual(cold.getSnapshot().active.messages, []);
  assert.equal(cold.getSnapshot().cachedBots.length, 0);
});

test("BotStore drops cold-start history when a verified directory reports a different grant", async t => {
  const h = await createBotTestHarness(t);
  await h.store.openBot(h.nodeId, h.botId);
  await h.cache.flush();
  h.store.closeBot();
  h.store.setForeground(false);
  const cold = await h.coldStart();
  await cold.openBot(h.nodeId, h.botId);
  cold.confirmRegistration({ registrationId: h.registrationId, epoch: 1 });
  assert.ok(cold.getSnapshot().active.messages.length > 0);

  h.setDirectoryGrantEpoch(4);
  await cold.refreshDirectory();
  assert.equal(cold.getSnapshot().active.connectionState, "revoked");
  assert.deepEqual(cold.getSnapshot().active.messages, []);
});

test("BotStore restores a draft only when the node confirms it never dispatched", async t => {
  const h = await createBotTestHarness(t, { turnStatus: "supported" });
  await h.store.openBot(h.nodeId, h.botId);
  h.setTurnHandler((_ws, _frame, replyOk) => replyOk({ status: "unknown" }));
  await h.store.sendMessage("recover this draft");
  await h.store.reconcileUnknownTurn();
  assert.equal(h.store.getSnapshot().active.turnRecovery.status, "unknown");
  assert.equal(h.store.takeUnsentDraft(), null);
  h.setTurnStatus("not_dispatched");
  await h.store.reconcileUnknownTurn();
  assert.equal(h.store.takeUnsentDraft()?.text, "recover this draft");
  assert.equal(h.store.takeUnsentDraft(), null);
  assert.equal(h.rpcCalls.filter(call => call.method === "bot/turn/send").length, 1);
});

test("BotStore distinguishes buffered completion from a live completion after reconnect", async t => {
  const h = await createBotTestHarness(t);
  const snapshotTurn = turnId => ({
    turnId, requestId: `req_${turnId}`, threadId: "thr_main", status: "running",
    model: "deepseek-chat", startedAt: Date.now(), lastSeq: 1,
  });
  const terminal = turnId => ({
    t: "bot/turn/terminal", turnId, requestId: `req_${turnId}`, threadId: "thr_main",
    seq: 2, status: "completed", text: turnId, finishedAt: Date.now(),
  });
  let projectedReplay = false;
  const completions = new Set();
  t.after(h.store.subscribe(() => {
    const active = h.store.getSnapshot().active;
    if (!active) return;
    completions.add(active.completedTurnId);
    projectedReplay ||= active.messages.some(m => m.text === "turn_buffered");
  }));

  h.setActiveTurnSnapshot(snapshotTurn("turn_buffered"));
  h.setSubscribeReplayEvents([terminal("turn_buffered")]);
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => projectedReplay);
  assert.deepEqual([...completions], [null]);

  h.setActiveTurnSnapshot(snapshotTurn("turn_resumed"));
  h.setSubscribeReplayEvents([
    { t: "bot/turn/delta", turnId: "turn_resumed", threadId: "thr_main", seq: 1, kind: "text", delta: "partial", at: Date.now() },
  ], { active: true, liveEvents: [terminal("turn_resumed")] });
  await h.store.reconnectActive();
  await waitFor(() => h.store.getSnapshot().active?.completedTurnId === "turn_resumed");
  assert.deepEqual([...completions], [null, "turn_resumed"]);

  h.setActiveTurnSnapshot(null);
  h.setSubscribeReplayEvents([terminal("turn_resumed")]);
  await h.store.reconnectActive();
  assert.equal(h.rpcCalls.filter(c => c.method === "bot/turn/subscribe").at(-1)?.args.afterSeq, 2);
  assert.equal(h.store.getSnapshot().active?.completedTurnId, "turn_resumed");
});

test("B6 handshake cursor and pending approval are authoritative across devices and retired on login/generation change", async t => {
  const h = await createBotTestHarness(t);
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  const push = frame => [...h.activeSockets].at(-1).send(encodeBotFrame(frame));
  const at = Date.now();
  const old = { turnId: "turn_old", threadId: "thr_main" };
  const turn = { turnId: "turn_current", threadId: "thr_main" };
  const confirmation = { turnId: turn.turnId, confirmId: "cfm_current", toolCallId: "tc_current", toolName: "browser_submit",
    title: "提交", summary: "确认", argsDigest: "a".repeat(64), argsPreview: {}, createdAt: at, expiresAt: at + 60_000 };
  push({ ...old, t: "bot/turn/delta", seq: 9, kind: "text", delta: "old", at });
  await waitFor(() => active().streaming?.text === "old");
  h.setActiveTurnSnapshot({ ...turn, requestId: "req_current", status: "awaiting_confirmation", model: "deepseek-chat", startedAt: at, lastSeq: 3 });
  h.setPendingConfirmations([confirmation]);
  h.setSubscribeReplayEvents([{ ...turn, t: "bot/turn/delta", seq: 2, kind: "text", delta: "current", at },
    { ...turn, t: "bot/confirm/request", seq: 3, confirmation }], { active: true });
  await h.store.reconnectActive();
  await waitFor(() => active().streaming?.text === "current");
  assert.deepEqual(h.rpcCalls.filter(c => c.method === "bot/turn/subscribe").at(-1).args, { ...turn, afterSeq: 0 });
  assert.deepEqual(active().pendingConfirmations.map(e => e.confirmation), [confirmation]);
  const close = { ...turn, t: "bot/confirm/closed", seq: 4, confirmId: confirmation.confirmId, reason: "declined", at };
  h.bumpGeneration();
  push(close);
  const start = h.rpcCalls.length;
  await h.store.refreshSchedules();
  assert.ok(h.rpcCalls.slice(start).some(c => c.method === "bot/schedule/list"));
  assert.equal(active().pendingConfirmations.length, 1);
  h.replaceLogin();
  h.store.syncSession();
  assert.equal(active(), null);
});

test("B6 first replay after a fresh live start cannot steal the new stream even at cursor zero", async t => {
  const h = await createBotTestHarness(t);
  const start = turnId => ({ t: "bot/turn/started", threadId: "thr_main", turnId, seq: 1, requestId: `req_${turnId}`,
    model: "deepseek-chat", startedAt: Date.now() });
  const delta = turnId => ({ t: "bot/turn/delta", threadId: "thr_main", turnId, seq: 2, kind: "text", delta: turnId, at: Date.now() });
  h.setActiveTurnSnapshot({ turnId: "turn_a", threadId: "thr_main", requestId: "req_turn_a", model: "deepseek-chat",
    status: "running", lastSeq: 3, startedAt: Date.now() });
  h.setSubscribeReplayEvents([], { active: true, liveEvents: [start("turn_b"), delta("turn_b"), start("turn_a"), delta("turn_a")] });
  await h.store.openBot(h.nodeId, h.botId);
  await h.store.refreshSchedules();
  assert.equal(h.store.getSnapshot().active.streaming?.text, "turn_b");
  h.setActiveTurnSnapshot(null);
  h.setSubscribeReplayEvents([], { active: true });
  await h.store.reconnectActive();
  assert.deepEqual(h.rpcCalls.filter(c => c.method === "bot/turn/subscribe").map(c => [c.args.turnId, c.args.afterSeq]),
    [["turn_a", 0], ["turn_b", 2]]);
});

test("BotStore rejects spoofed node-proof with auth/node-key-mismatch", async t => {
  const h = await createBotTestHarness(t);
  h.setSpoofNodeProof(true);
  await h.store.openBot(h.nodeId, h.botId);
  const active = h.store.getSnapshot().active;
  assert.notEqual(active?.connectionState, "connected");
  assert.equal(h.rpcCalls.length, 0, "no RPC may be sent after failed node-proof verification");
});

test("BotStore enforces NO auto-replay on unknown turns, supports reconnect subscribe afterSeq, models, confirmations, schedules, attachments, deliverables, and revocation", async t => {
  const h = await createBotTestHarness(t);
  await h.store.refreshDirectory();
  await h.store.openBot(h.nodeId, h.botId);
  assert.equal(h.store.getSnapshot().active?.connectionState, "connected", `lastError: ${h.store.getSnapshot().active?.lastError}`);

  // 1) Whitelist model switch succeeds; non-whitelist fails.
  assert.equal(await h.store.setModel("deepseek-reasoner"), true);
  assert.equal(h.store.getSnapshot().active?.selectedModel, "deepseek-reasoner");
  assert.equal(await h.store.setModel("evil-unlisted-model"), false);
  assert.equal(h.store.getSnapshot().active?.selectedModel, "deepseek-reasoner");

  // 2) Unknown turn outcome blocks duplicate sends and NEVER auto-replays.
  let sendCount = 0;
  h.setTurnHandler((_ws, _frame, replyOk) => {
    sendCount++;
    replyOk({ turnId: "turn_unk", status: "unknown" });
  });
  const unkRes = await h.store.sendMessage("请发邮件");
  assert.equal(unkRes.ok, false);
  assert.equal(unkRes.code, "turn/result-unknown");
  assert.equal(h.store.getSnapshot().active?.inFlightRequest?.outcome, "unknown");
  const blocked = await h.store.sendMessage("再次尝试");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "turn/result-unknown");
  assert.equal(sendCount, 1, "unknown turn must NEVER auto-replay or allow un-reconciled re-send");
  await h.store.reconcileUnknownTurn();
  assert.equal(h.store.getSnapshot().active?.turnRecovery?.status, "legacy");
  assert.equal(h.store.getSnapshot().active?.inFlightRequest?.outcome, "unknown");
  h.store.acknowledgeUnconfirmedTurn();
  assert.equal(h.store.getSnapshot().active?.inFlightRequest, null);
  assert.equal(sendCount, 1);

  // 3) Reconnect mid-turn uses `bot/turn/subscribe({ afterSeq })`.
  h.setActiveTurnSnapshot({
    turnId: "turn_resume_1",
    requestId: "req_r1",
    threadId: "thr_main",
    status: "running",
    model: "deepseek-reasoner",
    startedAt: Date.now() - 1000,
    lastSeq: 5,
  });
  h.setSubscribeReplayEvents([
    { t: "bot/turn/delta", turnId: "turn_resume_1", threadId: "thr_main", seq: 6, kind: "text", delta: "断线恢复续传成功", at: Date.now() },
    { t: "bot/turn/terminal", turnId: "turn_resume_1", requestId: "req_r1", threadId: "thr_main", seq: 7, status: "completed", text: "断线恢复续传成功", deliverables: [], finishedAt: Date.now() + 1 },
  ]);
  await h.store.reconnectActive();
  await waitFor(() => h.rpcCalls.some(c => c.method === "bot/turn/subscribe"));
  assert.ok(h.rpcCalls.some(c => c.method === "bot/turn/subscribe" && c.args.turnId === "turn_resume_1"));
  h.setActiveTurnSnapshot(null);

  // 4) Confirmation card: single-submit + bot/confirm/closed synchronization.
  const confirmPayload = {
    confirmId: "cfm_42",
    turnId: "turn_confirm",
    toolCallId: "tc_42",
    toolName: "browser_submit",
    title: "提交表单",
    summary: "确认提交公开表单",
    argsDigest: "a".repeat(64),
    argsPreview: { url: "https://example.org/form" },
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  };
  for (const sock of h.activeSockets) {
    sock.send(encodeBotFrame({ t: "bot/confirm/request", turnId: "turn_confirm", threadId: "thr_main", seq: 10, confirmation: confirmPayload }));
  }
  await waitFor(() => h.store.getSnapshot().active?.pendingConfirmations.length === 1);
  const [firstResp, secondResp] = await Promise.all([
    h.store.respondConfirmation("cfm_42", { approved: true }),
    h.store.respondConfirmation("cfm_42", { approved: true }),
  ]);
  assert.equal(firstResp, true);
  assert.equal(secondResp, false, "single-submit guard must block concurrent duplicate confirmation");
  await waitFor(() => h.store.getSnapshot().active?.pendingConfirmations.length === 0);

  // 5) Personal schedules CRUD.
  const created = await h.store.createSchedule({ name: "晚报", prompt: "汇总", cron: "0 20 * * *", timezone: "Asia/Shanghai" });
  assert.equal(created.name, "晚报");
  await h.store.pauseSchedule(created.scheduleId);
  assert.equal(h.store.getSnapshot().active?.schedules.find(s => s.scheduleId === created.scheduleId)?.status, "paused");
  await h.store.resumeSchedule(created.scheduleId);
  assert.equal(h.store.getSnapshot().active?.schedules.find(s => s.scheduleId === created.scheduleId)?.status, "active");
  await h.store.deleteSchedule(created.scheduleId);
  assert.equal(h.store.getSnapshot().active?.schedules.some(s => s.scheduleId === created.scheduleId), false);

  // 6) Chunked attachment upload + disallowed MIME rejection.
  await assert.rejects(
    () => h.store.uploadAttachment({ fileName: "bad.exe", mimeType: "application/x-msdownload", bytes: new Uint8Array([1, 2, 3]) }),
    err => err.code === "attachment/mime-not-allowed",
  );
  const uploaded = await h.store.uploadAttachment({
    fileName: "notes.md",
    mimeType: "text/markdown",
    bytes: utf8("# Hello Bot\nThis is a test attachment."),
  });
  assert.equal(uploaded.fileName, "notes.md");
  assert.equal(uploaded.mimeType, "text/markdown");

  // 7) Chunked deliverable read with SHA-256 verification + corrupted digest rejection.
  const reportBytes = utf8("# Final Report\nLine 1\nLine 2\nLine 3");
  h.deliverables.set("deliv_ok", {
    deliverableId: "deliv_ok",
    fileName: "report.md",
    mimeType: "text/markdown",
    bytes: reportBytes,
    sha256: sha256Hex(reportBytes),
    chunkSize: 10,
  });
  const loaded = await h.store.readDeliverable("deliv_ok");
  assert.equal(Buffer.from(loaded.bytes).toString("utf8"), "# Final Report\nLine 1\nLine 2\nLine 3");

  h.deliverables.set("deliv_bad", {
    deliverableId: "deliv_bad",
    fileName: "tampered.md",
    mimeType: "text/markdown",
    bytes: reportBytes,
    sha256: "0".repeat(64),
    chunkSize: 16,
  });
  await assert.rejects(() => h.store.readDeliverable("deliv_bad"));

  // 8) In-flight `bot/access/revoked` disconnects immediately and retires BotCache!
  await h.cache.flush();
  assert.ok(h.cache.getActiveHistory(h.nodeId, h.botId), "cache should hold history before revocation");
  for (const sock of h.activeSockets) {
    sock.send(encodeBotFrame({
      t: "bot/access/revoked",
      nodeId: h.nodeId,
      botId: h.botId,
      accountId: h.accountId,
      reason: "grant_revoked",
      at: Date.now(),
    }));
  }
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "revoked");
  assert.equal(h.revokedEvents.length, 1);
  assert.equal(h.revokedEvents[0].reason, "grant_revoked");
  assert.equal(h.cache.getActiveHistory(h.nodeId, h.botId), null, "revocation must immediately retire cached history");
});

test("BotStore keeps reasoning efforts only when the cap is negotiated and the fields are present", async t => {
  const none = await createBotTestHarness(t);
  await none.store.openBot(none.nodeId, none.botId);
  assert.equal(none.store.getSnapshot().active?.connectionState, "connected");
  assert.deepEqual(none.store.getSnapshot().active?.modelEfforts, {});
  assert.equal(none.store.getSnapshot().active?.selectedReasoningEffort, null);

  // An older runtime may echo the cap without the fields: no effort UI, and an effort is never sent.
  const capOnly = await createBotTestHarness(t, {
    reasoning: { cap: true, fields: false }, modelOptions: { marker: false },
  });
  await capOnly.store.openBot(capOnly.nodeId, capOnly.botId);
  assert.equal(capOnly.store.getSnapshot().active?.connectionState, "connected");
  assert.ok(capOnly.store.getSnapshot().active?.context?.negotiatedCaps.includes(BOT_CAP_MODEL_OPTIONS));
  await capOnly.store.refreshModelOptions();
  assert.equal(capOnly.rpcCalls.some(call => call.method === "bot/model/options"), false);
  assert.deepEqual(capOnly.store.getSnapshot().active?.modelEfforts, {});
  assert.equal(await capOnly.store.setModel("deepseek-reasoner", "high"), false);
  assert.equal(capOnly.rpcCalls.filter(call => call.method === "bot/model/set").length, 0);
  assert.equal(await capOnly.store.setModel("deepseek-reasoner"), true);
  assert.deepEqual(capOnly.rpcCalls.find(call => call.method === "bot/model/set")?.args, { model: "deepseek-reasoner" });
  assert.equal(capOnly.store.getSnapshot().active?.selectedReasoningEffort, null);

  // Fields without the negotiated cap are ignored as well.
  const fieldsOnly = await createBotTestHarness(t, { reasoning: { cap: false, fields: true } });
  await fieldsOnly.store.openBot(fieldsOnly.nodeId, fieldsOnly.botId);
  assert.equal(fieldsOnly.store.getSnapshot().active?.connectionState, "connected");
  assert.deepEqual(fieldsOnly.store.getSnapshot().active?.modelEfforts, {});
  assert.equal(await fieldsOnly.store.setModel("deepseek-reasoner", "high"), false);
});

test("BotStore sends reasoningEffort when negotiated, tracks the response, and rejects invalid efforts locally", async t => {
  const h = await createBotTestHarness(t, { reasoning: { cap: true, fields: true } });
  await h.store.openBot(h.nodeId, h.botId);
  const connected = h.store.getSnapshot().active;
  assert.equal(connected?.connectionState, "connected", `lastError: ${connected?.lastError}`);
  assert.deepEqual(connected?.modelEfforts, { "deepseek-reasoner": ["low", "medium", "high"] });
  assert.equal(connected?.selectedReasoningEffort, null);

  assert.equal(await h.store.setModel("deepseek-reasoner", "high"), true);
  assert.deepEqual(h.rpcCalls.filter(call => call.method === "bot/model/set").at(-1)?.args, { model: "deepseek-reasoner", reasoningEffort: "high" });
  assert.equal(h.store.getSnapshot().active?.selectedModel, "deepseek-reasoner");
  assert.equal(h.store.getSnapshot().active?.selectedReasoningEffort, "high");

  // Omitting the effort selects the model default; the runtime answers without it.
  assert.equal(await h.store.setModel("deepseek-reasoner"), true);
  assert.deepEqual(h.rpcCalls.filter(call => call.method === "bot/model/set").at(-1)?.args, { model: "deepseek-reasoner" });
  assert.equal(h.store.getSnapshot().active?.selectedReasoningEffort, null);

  // Unknown strings, efforts the model does not offer, and models without efforts never reach the wire.
  const sent = h.rpcCalls.filter(call => call.method === "bot/model/set").length;
  assert.equal(await h.store.setModel("deepseek-reasoner", "ludicrous"), false);
  assert.equal(await h.store.setModel("deepseek-reasoner", "max"), false);
  assert.equal(await h.store.setModel("deepseek-chat", "low"), false);
  assert.equal(h.rpcCalls.filter(call => call.method === "bot/model/set").length, sent);
  assert.equal(h.store.getSnapshot().active?.selectedModel, "deepseek-reasoner");
  assert.equal(h.store.getSnapshot().active?.savingModel, false);

  // Switching to a model without efforts clears the stored effort.
  assert.equal(await h.store.setModel("deepseek-reasoner", "low"), true);
  assert.equal(await h.store.setModel("deepseek-chat"), true);
  assert.equal(h.store.getSnapshot().active?.selectedReasoningEffort, null);
});

test("BotStore refreshes model choices and attachment capabilities on the active socket", async t => {
  const refreshed = {
    modelCatalog: ["deepseek-reasoner"], selectedModel: "deepseek-reasoner",
    modelEfforts: { "deepseek-reasoner": ["none", "max"] }, selectedReasoningEffort: "none",
    imageModels: ["deepseek-reasoner"], attachmentMimeTypes: ["text/plain", "image/png"],
  };
  let reply = { ...refreshed, imageModels: ["unknown-model"] };
  const h = await createBotTestHarness(t, {
    reasoning: { cap: true, fields: true },
    chatFeatures: {
      webSearch: "unconfigured", webRead: "available", defaultModel: "deepseek-chat",
      imageModels: [], attachmentMimeTypes: ["text/plain"],
    },
    modelOptions: { marker: true, handle: send => send(reply) },
  });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  const context = active().context;
  const image = { fileName: "image.png", mimeType: "image/png", bytes: new Uint8Array([1, 2, 3]) };
  await assert.rejects(h.store.uploadAttachment(image), { code: "attachment/mime-not-allowed" });

  await h.store.refreshModelOptions();
  assert.equal(active().loadingModelOptions, false);
  assert.ok(active().modelOptionsError);
  assert.equal(active().selectedModel, "deepseek-chat");
  assert.deepEqual(active().attachmentMimeTypes, ["text/plain"]);

  reply = refreshed;
  await h.store.refreshModelOptions();
  assert.equal(active().modelOptionsError, null);
  assert.equal(active().context, context, "the authenticated context and its chat defaults should remain intact");
  for (const [key, value] of Object.entries(refreshed)) assert.deepEqual(active()[key], value, key);
  assert.deepEqual(h.rpcCalls.filter(call => call.method === "bot/model/options").map(call => call.args), [{}, {}]);
  assert.equal(await h.store.setModel("deepseek-reasoner", "max"), true);
  const attachment = await h.store.uploadAttachment(image);
  h.setTurnHandler((_ws, _frame, send) => send({ turnId: "image_refresh", status: "completed" }));
  assert.equal((await h.store.sendMessage("Read this image", { attachments: [attachment] })).ok, true);
});

test("BotStore discards model option replies superseded by a refresh, model save, or generation change", async t => {
  const sendReplies = [];
  const h = await createBotTestHarness(t, {
    reasoning: { cap: true, fields: true },
    modelOptions: { marker: true, handle: send => sendReplies.push(send) },
  });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  const initialOptions = {
    modelCatalog: ["deepseek-chat", "deepseek-reasoner"], selectedModel: "deepseek-chat",
    modelEfforts: {}, selectedReasoningEffort: null, imageModels: [], attachmentMimeTypes: [],
  };
  const older = h.store.refreshModelOptions();
  await waitFor(() => sendReplies.length === 1);
  assert.equal(active().loadingModelOptions, true);
  assert.equal(await h.store.setModel("deepseek-reasoner", "high"), false);
  assert.equal(h.rpcCalls.some(call => call.method === "bot/model/set"), false);

  const newer = h.store.refreshModelOptions();
  await waitFor(() => sendReplies.length === 2);
  sendReplies[1]({ ...initialOptions, modelEfforts: { "deepseek-reasoner": ["max"] } });
  await newer;
  assert.equal(active().loadingModelOptions, false);
  assert.equal(await h.store.setModel("deepseek-reasoner", "max"), true);
  sendReplies[0](initialOptions);
  await older;
  assert.equal(active().selectedModel, "deepseek-reasoner");
  assert.equal(active().selectedReasoningEffort, "max");
  assert.deepEqual(active().modelEfforts, { "deepseek-reasoner": ["max"] });

  const retired = h.store.refreshModelOptions();
  await waitFor(() => sendReplies.length === 3);
  h.bumpGeneration();
  sendReplies[2](initialOptions);
  await retired;
  assert.equal(active().selectedModel, "deepseek-reasoner");
  assert.deepEqual(active().modelEfforts, { "deepseek-reasoner": ["max"] });
  await h.store.reconnectActive();
  assert.equal(active().loadingModelOptions, false);
});

test("T19 personal group checks actual speaker, exact DSH host and current switch without consuming approvals", async t => {
  const groupId = "grp_dsh", createdAt = Date.now(), hostId = `h_${"d".repeat(32)}`;
  const members = ["research", "writer"].map(botId => ({ botId, displayName: botId, status: "active", ready: true }));
  const confirmation = { confirmId: "confirm_writer", turnId: "turn_writer", toolCallId: "tool_writer", toolName: "bot_dsh_stop",
    title: "Stop", summary: "Review", argsDigest: "a".repeat(64), createdAt, expiresAt: createdAt + 60_000,
    argsPreview: { action: "stop", hostId, hostName: "Studio", workspaceName: "Work", sessionId: "s_1" } };
  const activeChain = { chainId: "chain_test", requestId: "req_test", seq: 3, plannedBotIds: ["writer"], queuedBotIds: [], startedAt: createdAt,
    activeTurn: { speakerBotId: "writer", botName: "Writer", turnId: "turn_writer", text: "", confirmations: [confirmation] } };
  let enabled = false;
  const reads = [];
  const h = await createBotTestHarness(t, {
    appConnections: { caps: [BOT_CAP_DSH_DISPATCH], markers: { dshDispatch: true }, handle(frame, reply, _error, botId) {
      reads.push(botId);
      assert.deepEqual(frame.args, { action: "list" });
      reply({ botEnabled: enabled, hosts: [{ hostId, displayName: "Studio", displayAlias: null, online: true }] });
    } },
    groups: { context: { enabled: true, maxGroupsPerAccount: 32, maxBotsPerGroup: 8, maxChainReplies: 5 }, handle(_ws, frame, reply) {
      const summary = { group: { groupId, nodeId: h.nodeId, ownerAccountId: h.accountId, title: "Projects", visibilityMode: "single_account",
        routingMode: "auto", maxChainReplies: 3, quotaMode: "trigger_account", status: "active", revision: 1, createdAt, updatedAt: createdAt }, members, latestMessage: null, running: true };
      switch (frame.method) {
        case "bot/group/list": return reply({ items: [summary] });
        case "bot/group/get": return reply({ ...summary, activeChain });
        case "bot/group/history": return reply({ groupId, items: [], nextCursor: null, hasMore: false });
        case "bot/group/turn/subscribe": return reply({ activeChain });
        default: assert.fail(frame.method);
      }
    } },
  });
  const target = { nodeId: h.nodeId, groupId };
  const groups = h.store.groups;
  await h.store.openBot(h.nodeId, h.botId);
  groups.setHomeVisible(true);
  await waitFor(() => groups.getSnapshot().groups.length === 1);
  groups.setHomeVisible(false);
  groups.open(target, groups.getSnapshot().scope);
  await waitFor(() => groups.getSnapshot().active?.dshAccess?.has("writer"));
  assert.equal(groups.canShowDshActivity(target, hostId), false);
  await assert.rejects(groups.confirm(target, confirmation.confirmId, { approved: true }), { code: "permission/denied" });
  assert.equal(groups.getSnapshot().active.chain.activeTurn.confirmations.length, 1);
  enabled = true;
  groups.reconnect();
  await waitFor(() => groups.canShowDshActivity(target, hostId));
  assert.equal(groups.canShowDshActivity(target, `h_${"e".repeat(32)}`), false);
  assert.deepEqual(reads, ["writer", "writer"]);
  h.bumpGeneration();
  assert.equal(groups.canShowDshActivity(target, hostId), false);
});

test("group route recovers snapshot and speaker approval without replacing personal Bot or replaying sends", async t => {
  const groupId = "grp_test";
  const groupCaps = { enabled: true, maxGroupsPerAccount: 32, maxBotsPerGroup: 8, maxChainReplies: 5 };
  const createdAt = Date.now();
  const members = [
    { botId: "research", displayName: "Research", status: "active", ready: true },
    { botId: "writer", displayName: "Writer", status: "active", ready: true },
  ];
  const speaker = { speakerBotId: "writer", botName: "Writer", turnId: "turn_writer" };
  const confirmation = {
    confirmId: "confirm_writer", turnId: speaker.turnId, toolCallId: "tool_writer", toolName: "approved_fixture",
    title: "Confirm fixture", summary: "Review fixture", argsDigest: "a".repeat(64), argsPreview: {},
    createdAt, expiresAt: createdAt + 60_000,
  };
  let history = [];
  let chain = null;
  let groupSocket;
  let group;
  const summary = () => ({ group, members, latestMessage: history.at(-1) ?? null, running: chain !== null });
  const h = await createBotTestHarness(t, { groups: { context: groupCaps, handle(ws, frame, reply) {
    switch (frame.method) {
      case "bot/group/list": return reply({ items: [summary()] });
      case "bot/group/get": return reply({ ...summary(), activeChain: chain });
      case "bot/group/history": return reply({ groupId, items: history, nextCursor: null, hasMore: false });
      case "bot/group/turn/subscribe": {
        groupSocket = ws;
        reply({ activeChain: chain });
        if (chain) ws.send(encodeBotFrame({ t: "bot/group/turn/delta", groupId, chainId: chain.chainId, seq: 4,
          ...speaker, delta: " + after snapshot", at: createdAt }));
        return;
      }
      case "bot/group/turn/send": {
        assert.deepEqual(frame.args.mentions, ["writer", "research"]);
        // The node did not confirm `groupSenderName`, so the App keeps the default sender label.
        assert.equal(Object.hasOwn(frame.args, "senderName"), false);
        const message = { groupId, seq: 1, messageId: "m_group_user", senderKind: "account", senderId: group.ownerAccountId,
          senderName: "Owner", chainId: "chain_test", text: frame.args.text, createdAt };
        history = [message];
        chain = { chainId: "chain_test", requestId: frame.args.requestId, seq: 3, plannedBotIds: ["writer", "research"],
          queuedBotIds: ["research"], startedAt: createdAt, activeTurn: { ...speaker, text: "snapshot", confirmations: [confirmation] } };
        // The user message is committed but the initiating phone never receives the send result.
        return ws.terminate();
      }
      case "bot/group/confirm/respond": {
        assert.deepEqual(frame.args, { groupId, chainId: "chain_test", ...{ speakerBotId: speaker.speakerBotId, turnId: speaker.turnId },
          confirmId: confirmation.confirmId, toolCallId: confirmation.toolCallId, argsDigest: confirmation.argsDigest, decision: { approved: true } });
        return reply({ accepted: true });
      }
      default: assert.fail(`Unexpected group method ${frame.method}`);
    }
  } } });
  group = { groupId, nodeId: h.nodeId, ownerAccountId: h.accountId, title: "Projects", visibilityMode: "single_account", routingMode: "auto",
    maxChainReplies: 3, quotaMode: "trigger_account", status: "active", revision: 1, createdAt, updatedAt: createdAt };
  const controller = h.store.groups;
  const target = { nodeId: h.nodeId, groupId };
  await h.store.openBot(h.nodeId, h.botId);
  const personal = h.store.getSnapshot().active;
  assert.ok(personal.context);
  assert.equal(personal.context.negotiatedCaps.includes(BOT_CAP_GROUPS), false);
  controller.setHomeVisible(true);
  await waitFor(() => controller.getSnapshot().groups.length === 1);
  assert.equal(controller.getSnapshot().nodes[0].candidates.length, 2);
  controller.setHomeVisible(false);
  controller.open(target, controller.getSnapshot().scope);
  await waitFor(() => controller.getSnapshot().active?.state === "online");
  assert.equal(await controller.send(target, "Group message", ["writer", "research"]), false);
  assert.equal(controller.getSnapshot().active.pending.status, "unknown");
  controller.reconnect();
  await waitFor(() => controller.getSnapshot().active?.state === "online");
  const recovered = controller.getSnapshot().active;
  assert.equal(recovered.pending, null);
  assert.equal(recovered.chain.activeTurn.text, "snapshot + after snapshot");
  assert.deepEqual(recovered.chain.queuedBotIds, ["research"]);
  assert.equal(recovered.messages[0].senderName, "Owner");
  assert.equal(h.rpcCalls.filter(call => call.method === "bot/group/turn/send").length, 1);
  assert.equal(h.store.getSnapshot().active.context, personal.context);
  await controller.confirm(target, confirmation.confirmId, { approved: true });
  assert.deepEqual(controller.getSnapshot().active.chain.activeTurn.confirmations, []);
  assert.equal(h.cache.getGroups()[0].history.messages[0].text, "Group message");
  history = [];
  chain = null;
  groupSocket.send(encodeBotFrame({ t: "bot/group/changed", groupId, change: "cleared" }));
  await waitFor(() => controller.getSnapshot().active?.state === "online" && !controller.getSnapshot().active.messages.length);
  assert.deepEqual(h.cache.getGroups()[0].history.messages, []);
});

function sharedGroupFixture(h, { owner = false, groupId = "grp_collaboration" } = {}) {
  const otherId = "acc_" + b64urlEncode(randomBytes(16));
  const ownerAccountId = owner ? h.accountId : otherId;
  const bots = [{ botId: h.botId, displayName: "研究 Bot", avatar: "whale:blue", status: "active", ready: true }];
  const members = [
    { accountId: ownerAccountId, role: "owner", displayName: "群主阿晴", accountEpoch: 1, memberEpoch: 1 },
    { accountId: owner ? otherId : h.accountId, role: "member", displayName: "成员小林", accountEpoch: 1, memberEpoch: 2 },
  ];
  const view = { groupId, nodeId: h.nodeId, ownerAccountId, title: "协作群测试", groupEpoch: 1, membershipRevision: 2, revision: 2,
    members, botIds: bots.map(bot => bot.botId), bots };
  const record = { groupId, nodeId: h.nodeId, ownerAccountId, title: view.title, visibilityMode: "multi_account", routingMode: "mention_only",
    maxChainReplies: 3, quotaMode: "trigger_account", status: "active", revision: 5, createdAt: Date.now(), updatedAt: Date.now() };
  return { view, record, otherId, target: { nodeId: h.nodeId, groupId, shared: true }, otherName: owner ? "成员小林" : "群主阿晴" };
}

const sharedContext = { enabled: true, maxGroupsPerAccount: 16, maxBotsPerGroup: 8, maxChainReplies: 5 };

function directoryWith(...groups) {
  return { ok: true, value: { schemaVersion: 1, canCreate: true, canJoin: true, groups } };
}

test("shared group joins without a personal grant, receives real-time messages and clears history before reauthorization", async t => {
  let fixture;
  let socket;
  let history = [];
  let releaseHistory;
  let holdHistory = false;
  let chain = null;
  const shared = { context: sharedContext, views: [], handle(ws, frame, reply) {
    const { record, view } = fixture;
    switch (frame.method) {
      case "bot/group/get": return reply({ group: record, members: view.bots, latestMessage: history.at(-1) ?? null, running: !!chain, activeChain: chain });
      case "bot/group/turn/subscribe": socket = ws; return reply({ activeChain: chain });
      case "bot/group/history": {
        const result = { groupId: record.groupId, items: history, nextCursor: null, hasMore: false };
        if (holdHistory) { releaseHistory = () => reply(result); return; }
        return reply(result);
      }
      case "bot/group/turn/send": {
        assert.deepEqual(frame.args.mentions, []);
        const message = { groupId: record.groupId, seq: 3, messageId: "msg_plain", senderKind: "account", senderId: h.accountId,
          senderName: "成员小林", text: frame.args.text, createdAt: Date.now() };
        history.push(message);
        ws.send(encodeBotFrame({ t: "bot/group/message/created", groupId: record.groupId, message }));
        return reply({ chainId: "plain_send", status: "completed", duplicate: false, message });
      }
      case "bot/group/turn/cancel": return reply({ cancelled: true });
      default: assert.fail(`Unexpected shared group method ${frame.method}`);
    }
  } };
  const h = await createBotTestHarness(t, { shared, noPersonalGrants: true });
  fixture = sharedGroupFixture(h);
  shared.save = async (_registration, input) => {
    assert.equal(input.action, "join");
    shared.views = [fixture.view];
    return { ok: true, value: fixture.view };
  };
  const groups = h.store.groups;
  const active = () => groups.getSnapshot().active;
  assert.equal(groups.getSnapshot().canJoinShared, true);
  assert.deepEqual(await groups.saveShared({ action: "join", token: `bgi_${b64urlEncode(randomBytes(32))}` }, groups.getSnapshot().scope), fixture.view);
  const target = fixture.target;
  groups.open(target, groups.getSnapshot().scope);
  await waitFor(() => active()?.state === "online");
  const { record, otherId, otherName } = fixture;
  assert.deepEqual(h.connectionRequests, [{ targetNodeId: h.nodeId, targetBotId: BOT_SHARED_GROUP_ANCHOR,
    groupScope: { groupId: record.groupId, groupEpoch: 1, memberEpoch: 2 } }]);
  assert.equal(h.store.getSnapshot().active, null);
  assert.equal(active().sharedRole, "member");
  const send = frame => socket.send(encodeBotFrame({ groupId: record.groupId, ...frame }));
  const human = { groupId: record.groupId, seq: 1, messageId: "msg_other", senderKind: "account", senderId: otherId,
    senderName: otherName, text: "敏感群历史样例", createdAt: Date.now() };
  history.push(human);
  send({ t: "bot/group/message/created", message: human });
  await waitFor(() => active()?.messages[0]?.senderName === otherName);
  const chainMessage = { ...human, seq: 2, messageId: "msg_chain", chainId: "chain_other", text: "@研究 Bot" };
  history.push(chainMessage);
  chain = { chainId: "chain_other", requestId: "r_other", seq: 1, plannedBotIds: [h.botId], queuedBotIds: [h.botId],
    triggerAccountId: otherId, startedAt: Date.now() };
  send({ t: "bot/group/chain/started", chainId: chain.chainId, seq: 1, requestId: chain.requestId,
    plannedBotIds: chain.plannedBotIds, message: chainMessage, startedAt: chain.startedAt });
  await waitFor(() => Boolean(active()?.chain));
  assert.equal(canCancelGroupChain(active()), false);
  await groups.cancel(target);
  await assert.rejects(groups.memory(target, "bot/group/memory/clear", {}), { code: "permission/denied" });
  await assert.rejects(groups.memory(target, "bot/group/memory/upsert", { locked: false }), { code: "permission/denied" });
  assert.equal(await groups.send(target, "继续真人聊天", []), true);
  await waitFor(() => active().messages.length === 3);
  assert.equal(active().messages.filter(item => item.messageId === "msg_plain").length, 1);
  assert.equal(h.rpcCalls.some(call => call.method === "bot/group/turn/cancel"), false);
  assert.deepEqual(h.cache.getGroups(), []);
  assert.equal([...h.storedValues.values()].some(value => value.includes(human.text)), false);

  holdHistory = true;
  socket.terminate();
  await waitFor(() => active()?.state === "offline");
  assert.deepEqual(active().messages, []);
  groups.reconnect();
  await waitFor(() => !!releaseHistory);
  assert.equal(active().state, "connecting");
  assert.deepEqual(active().messages, []);
  send({ t: "bot/group/changed", change: "deleted" });
  await waitFor(() => active()?.retired === true);
  releaseHistory();
  await yieldImmediate();
  assert.deepEqual(active().messages, []);
  assert.equal(active().sharedView, null);
  assert.deepEqual(groups.getSnapshot().sharedGroups, []);
  await groups.refreshSharedDirectory();
  assert.deepEqual(groups.getSnapshot().sharedGroups, [], "same membership epoch from a stale directory must stay retired");
});

test("collaboration requires matching binding and lease scopes plus explicit runtime capability", async t => {
  let fixture;
  const shared = { context: sharedContext, views: [], marker: false,
    handle: () => assert.fail("unnegotiated collaboration must not request group content") };
  const h = await createBotTestHarness(t, { shared });
  fixture = sharedGroupFixture(h, { owner: true });
  shared.views = [fixture.view];
  const groups = h.store.groups;
  await groups.refreshSharedDirectory();
  const scope = groups.getSnapshot().scope;
  shared.leaseScope = groupScope => ({ ...groupScope, memberEpoch: groupScope.memberEpoch + 1 });
  groups.open(fixture.target, scope);
  await waitFor(() => groups.getSnapshot().active?.state === "offline");
  assert.equal(h.activeSockets.size, 0, "mismatched lease must fail before opening WSS");
  delete shared.leaseScope;
  groups.reconnect();
  await waitFor(() => h.connectionRequests.length >= 2 && groups.getSnapshot().active?.state === "offline");
  assert.deepEqual(h.rpcCalls, []);
});


test("owner invitation mutations use Gateway revisions and discard a token returned after login retirement", async t => {
  let fixture;
  let resolveInvitation;
  const invitation = { inviteId: `bgi_${b64urlEncode(randomBytes(16))}`, usedCount: 0, maxUses: 3,
    expiresAt: Date.now() + 86_400_000, status: "active" };
  const token = `bgi_${b64urlEncode(randomBytes(32))}`;
  let revision = 2;
  let invitations = [];
  const shared = { context: sharedContext, views: [], handle(_socket, frame, reply) {
    switch (frame.method) {
      case "bot/group/get": return reply({ group: fixture.record, members: fixture.view.bots, latestMessage: null, running: false, activeChain: null });
      case "bot/group/turn/subscribe": return reply({ activeChain: null });
      case "bot/group/history": return reply({ groupId: fixture.target.groupId, items: [], nextCursor: null, hasMore: false });
      default: assert.fail(`Unexpected shared group method ${frame.method}`);
    }
  }, async invites(_registration, input) {
    assert.equal(input.groupId, fixture.target.groupId);
    if (input.action === "list") return { ok: true, value: { revision, invites: invitations } };
    assert.equal(input.expectedRevision, revision);
    if (input.action === "revoke") {
      assert.equal(input.inviteId, invitation.inviteId);
      invitations = [{ ...invitation, status: "revoked" }];
      return { ok: true, value: { revision: ++revision, invites: invitations } };
    }
    if (revision === 4) return new Promise(resolve => { resolveInvitation = resolve; });
    assert.equal(input.maxUses, 3);
    invitations = [invitation];
    return { ok: true, value: { revision: ++revision, invites: invitations, token } };
  } };
  const h = await createBotTestHarness(t, { shared });
  fixture = sharedGroupFixture(h, { owner: true });
  shared.views = [fixture.view];
  const groups = h.store.groups;
  await groups.refreshSharedDirectory();
  const scope = groups.getSnapshot().scope;
  const groupId = fixture.target.groupId;
  h.setConnectOffline(true);
  groups.open(fixture.target, scope);
  await waitFor(() => groups.getSnapshot().active?.state === "offline");
  assert.equal(groups.getSnapshot().active.sharedRole, "owner");
  assert.deepEqual(await groups.invites({ action: "list", groupId }, scope), { revision: 2, invites: [] });
  const created = await groups.invites({ action: "create", groupId, expectedRevision: 2, maxUses: 3 }, scope);
  assert.equal(created.token, token);
  assert.equal(created.invites[0].maxUses, 3);
  assert.equal(groups.getSnapshot().active.sharedView.revision, 3);
  h.setConnectOffline(false);
  groups.reconnect();
  await waitFor(() => groups.getSnapshot().active?.state === "online");
  assert.equal(groups.getSnapshot().active.summary.group.revision, fixture.record.revision, "Gateway revision must stay separate from runtime revision");
  assert.equal(JSON.stringify(groups.getSnapshot()).includes(token), false);
  assert.equal([...h.storedValues.values()].some(value => value.includes(token)), false);
  await assert.rejects(groups.invites({ action: "revoke", groupId, inviteId: invitation.inviteId, expectedRevision: 2 }, scope), { code: "group/conflict" });
  const revoked = await groups.invites({ action: "revoke", groupId, inviteId: invitation.inviteId, expectedRevision: 3 }, scope);
  assert.equal(revoked.invites[0].status, "revoked");
  const stale = groups.invites({ action: "create", groupId, expectedRevision: 4 }, scope);
  await waitFor(() => Boolean(resolveInvitation));
  h.store.invalidate();
  resolveInvitation({ ok: true, value: { revision: 5, invites: [invitation], token } });
  await assert.rejects(stale, { code: "authority/unavailable" });
  assert.equal(groups.getSnapshot().scope, null);
  assert.equal(groups.getSnapshot().active, null);
  assert.deepEqual(groups.getSnapshot().sharedGroups, []);
});
