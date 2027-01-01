/**
 * Shared real-WSS BotStore harness for managed task tests (P4-A/P4-C).
 * Ed25519 4-step handshake + BotStore; `bot/task/*` and `bot/dsh/connection` go to `handleTask`.
 * Options: caps, markers, handleTask, spaceId, grantEpoch, storage, taskCache, taskFileCache, history(threadId),
 * handle(frame, replyOk, replyErr, ws) → true when it answered (runs first; used by the P6/P7 space tests),
 * storeOptions (extra BotStore options).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { WebSocketServer } from "ws";
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_THREADS,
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
import { platformEd25519Verify } from "../../src/agent/platform-verify.ts";
import { BotCache } from "../../src/store/bot-cache.ts";
import { BotStore } from "../../src/store/bot-store.ts";
import {
  botTaskScopeKey,
  createEmptyBotTasksState,
  deriveTaskDegradedReason,
  mergeEvidenceMessages,
  mergeTaskEvents,
  mergeTaskViewIntoList,
  reconcileTaskCommandView,
} from "../../src/store/bot-tasks.ts";
import {
  BOT_CLIENT_CAPS,
  supportsBotTasks,
  supportsBotTasksExecute,
  supportsBotTasksView,
} from "../../src/transport/bot-connection.ts";
import { createNodePublicWssTransport } from "../../src/transport/public-wss-node.ts";
import { createNodeDeviceCrypto } from "./node.ts";


export const DIGEST_A = "a".repeat(64);
export const DIGEST_B = "b".repeat(64);
export const SPACE_1 = `space_${"a".repeat(32)}`;
export const SPACE_2 = `space_${"b".repeat(32)}`;
export const HOST_1 = `h_${"1".repeat(32)}`;
export const HOST_2 = `h_${"2".repeat(32)}`;
export const CMD_1 = "c".repeat(64);
export const REQ_1 = `task_${"d".repeat(64)}`;
export const CMD_2 = "e".repeat(64);
export const REQ_2 = `task_${"f".repeat(64)}`;

export function rawPublicKey(keyObject) {
  const der = keyObject.export({ type: "spki", format: "der" });
  return new Uint8Array(der.subarray(der.length - 32));
}

export function sha256Hex(bytes) {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

export function sampleTrustedTime() {
  const now = Date.now();
  return { now, lastTrustedNow: now, trusted: true };
}

export function createMemoryStore() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async commitDispatchLocks(oldRaw, oldGuard, raw, digest) {
      const key='bot.dispatch.locks.v1', guard='bot.dispatch.locks.guard.v1';
      if ((await this.get(key)) !== oldRaw || (await this.get(guard)) !== oldGuard) throw Error('stale');
      // Simulate interrupted persistence for the existing fault-injection tests.
      await this.set(guard,`writing:${digest}`);
      await this.set(key,raw);
      await this.set(guard,digest);
    },
    async set(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

export function signBotEnvelope(unsigned, privateKey) {
  const bytes = botSigningBytes(unsigned);
  const sig = nodeSign(null, Buffer.from(bytes), privateKey);
  return { ...unsigned, signature: b64urlEncode(new Uint8Array(sig)) };
}

export async function waitFor(predicate, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

export function makeTaskView(extra = {}) {
  const latestCommand = "latestCommand" in extra
    ? extra.latestCommand
    : {
        commandId: CMD_1,
        requestId: REQ_1,
        kind: "message",
        revision: 1,
        phase: "unknown",
        sessionId: "sess_1",
        needsVerification: true,
        verificationReason: "receipt_unknown",
      };
  return {
    taskId: "task_1",
    originThreadId: "thr_main",
    spaceId: SPACE_1,
    revision: 2,
    bindingRevision: 1,
    lastSeq: 2,
    state: "verifying",
    recordState: "authorized",
    title: "Demo Workspace",
    target: {
      hostId: HOST_1,
      hostName: "Mac Studio",
      projectId: "proj_1",
      versionFamily: "4.5",
      workspaceId: "ws_1",
      sessionId: "sess_1",
      title: "Demo Workspace",
      hostOnline: true,
    },
    actions: ["discuss", "inspect"],
    deniedActions: ["publishMR"],
    contextId: "ctx_1",
    contextDigest: DIGEST_A,
    contextRevision: 1,
    ...(latestCommand ? { latestCommand } : {}),
    needsVerification: true,
    verificationReason: "receipt_unknown",
    summary: "等待核实回执",
    canExecute: false,
    canReconcileStatus: true,
    updatedAt: 1_000,
    syncedAt: 1_200,
    expiresAt: 9_000,
    ...extra,
  };
}

export function makeEvent(seq, extra = {}) {
  return {
    taskId: "task_1",
    seq,
    kind: "command_recorded",
    source: "bot",
    revision: 2,
    recordedAt: 1_000 + seq * 10,
    summary: `event #${seq}`,
    ...extra,
  };
}

export function makeEvidence(messageId, extra = {}) {
  return {
    messageId,
    threadId: "thr_main",
    spaceId: SPACE_1,
    sourceRevision: 1,
    source: "human",
    text: `message ${messageId}`,
    ...extra,
  };
}

export async function createTaskHarness(t, options = {}) {
  const platformId = "plat_tasks_e2e";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_" + "a".repeat(32);
  const botId = "research";
  const accountId = options.accountId ?? "acc_" + b64urlEncode(randomBytes(16));
  const loginSessionId = "ls_" + b64urlEncode(randomBytes(16));
  const registrationId = "reg_" + b64urlEncode(randomBytes(16));

  const issuerKey = generateKeyPairSync("ed25519");
  const issuerKid = sha256Hex(rawPublicKey(issuerKey.publicKey));
  const nodes = new Map([nodeId, ...(options.additionalNodes ?? [])].map(id => {
    const nodeKey = generateKeyPairSync("ed25519");
    const nodePub = rawPublicKey(nodeKey.publicKey);
    return [id, { nodeKey, nodePub, nodeKeyFp: sha256Hex(nodePub) }];
  }));

  const crypto = createNodeDeviceCrypto();
  const identity = await crypto.ensureIdentity();
  const deviceKeyFingerprint = sha256Hex(Buffer.from(identity.publicKeyB64url, "base64url"));

  let spaceId = options.spaceId ?? SPACE_1;
  let grantEpoch = options.grantEpoch ?? 3;
  let regEpoch = 1;
  let connectionGeneration = 1;
  let capsConfig = options.caps ?? [
    BOT_CAP_CORE,
    BOT_CAP_DSH_DISPATCH,
    BOT_CAP_MANAGED_SKILLS,
    BOT_CAP_THREADS,
    BOT_CAP_TASKS,
    BOT_CAP_TASKS_VIEW,
    BOT_CAP_TASKS_EXECUTE,
  ];
  let markersConfig = options.markers ?? {
    dshDispatch: true,
    managedSkillSpaceId: spaceId,
    tasks: true,
    tasksView: true,
    tasksExecute: true,
  };
  let genericHandler = options.handle ?? null;
  let taskHandler = options.handleTask ?? ((_frame, _replyOk, replyErr) => replyErr("protocol/unknown-method", "unhandled"));
  const threads = [
    {
      threadId: "thr_main",
      title: "主话题",
      isMain: true,
      pinned: true,
      archived: false,
      messageCount: 1,
      lastMessageAt: 1_000,
      createdAt: 1_000,
      updatedAt: 1_000,
    },
    {
      threadId: "thr_second",
      title: "第二话题",
      isMain: false,
      pinned: false,
      archived: false,
      messageCount: 0,
      lastMessageAt: 1_000,
      createdAt: 1_000,
      updatedAt: 1_000,
    },
  ];
  let nextThreadSeq = 3;

  const rpcCalls = [];
  const activeSockets = new Set();
  const observedOffers = [];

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
        const { nodeId } = frame.binding;
        const { nodeKey, nodeKeyFp } = nodes.get(nodeId);
        expectedOffer = frame;
        observedOffers.push(frame);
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
          nodeKey.privateKey,
        );
        phase = "await_hello";
        ws.send(encodeBotFrame({ t: "bot/challenge", proof }));
        return;
      }

      if (phase === "await_hello") {
        const { nodeId } = expectedOffer.binding;
        const frame = parseBotHandshakeFrame(JSON.parse(text));
        assert.ok(frame && frame.t === "bot/hello");
        const verified = verifyBotAppProof(frame.proof, {
          expectedChallenge: { ...issuedChallenge, audience: { kind: "bot-node", nodeId } },
          devicePublicKey: identity.publicKeyB64url,
          deviceKeyFingerprint,
          isChallengeConsumed: () => false,
          time: sampleTrustedTime(),
          verify: platformEd25519Verify,
          sha256Hex,
        });
        assert.equal(verified.ok, true);
        phase = "ready";
        const now = Date.now();
        const dynamicMarkers = {
          ...markersConfig,
          ...(markersConfig.managedSkillSpaceId !== undefined ? { managedSkillSpaceId: spaceId } : {}),
        };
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
            threadId: "thr_main",
            negotiatedCaps: capsConfig,
            ...dynamicMarkers,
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
            selectedModel: "deepseek-chat",
            modelCatalog: ["deepseek-chat"],
            capabilityPacks: ["core"],
            activeTurn: null,
            pendingConfirmations: [],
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

      const replyOk = value => ws.send(encodeBotFrame({ t: "res", id: clientFrame.id, ok: true, value }));
      const replyErr = (code, message) => ws.send(encodeBotFrame({
        t: "res",
        id: clientFrame.id,
        ok: false,
        error: { code, message, retryable: false },
      }));

      if (genericHandler?.(clientFrame, replyOk, replyErr, ws) === true) return;
      if (clientFrame.method.startsWith("bot/task/") || clientFrame.method === "bot/dsh/connection") {
        return taskHandler(clientFrame, replyOk, replyErr, ws);
      }
      switch (clientFrame.method) {
        case "bot/history":
          return replyOk({
            threadId: clientFrame.args.threadId ?? "thr_main",
            items: options.history?.(clientFrame.args.threadId ?? "thr_main")
              ?? [{ messageId: `h_${clientFrame.args.threadId ?? "thr_main"}`, role: "user", text: "hi", createdAt: 1_000 }],
            nextCursor: null,
            hasMore: false,
          });
        case "bot/schedule/list":
          return replyOk({ schedules: [] });
        case "bot/thread/list":
          return replyOk({ threads });
        case "bot/thread/create": {
          const created = {
            threadId: `thr_created_${nextThreadSeq++}`,
            title: clientFrame.args.title ?? "新话题",
            isMain: false,
            pinned: false,
            archived: false,
            messageCount: 0,
            lastMessageAt: Date.now(),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          threads.unshift(created);
          return replyOk({ thread: created });
        }
        case "bot/thread/clear": {
          const thr = threads.find(item => item.threadId === clientFrame.args.threadId) ?? threads[0];
          return replyOk({ thread: { ...thr, messageCount: 0 }, clearedMessages: 1 });
        }
        case "bot/thread/delete": {
          const idx = threads.findIndex(item => item.threadId === clientFrame.args.threadId);
          if (idx >= 0) threads.splice(idx, 1);
          return replyOk({ deleted: true, threadId: clientFrame.args.threadId });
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
    username: "tasks_e2e",
    displayName: "Tasks E2E",
    role: "user",
    accessExpiresAt: Date.now() + 900_000,
    absoluteExpiresAt: Date.now() + 86_400_000,
  };
  let authorizedSession = session;

  const account = {
    getAuthorizedSession: () => authorizedSession,
    currentGeneration: () => ({ bootId: "boot_tasks", connectionGeneration, taskGeneration: 1 }),
    sampleTrustedTime,
    ensureBusinessTime: async () => ({ ok: true, value: sampleTrustedTime() }),
    listBots: async () => ({
      ok: true,
      value: {
        supported: true,
        bots: [{
          nodeId,
          nodeDisplayName: "Tasks Node",
          bot: {
            botId,
            displayName: "Research Bot",
            description: "Task capable bot",
            avatar: null,
            capabilityPacks: ["core"],
            allowedModels: ["deepseek-chat"],
          },
          role: "user",
          grantEpoch,
          presence: "online",
          presenceValidForMs: 30_000,
        }],
      },
    }),
    connectBot: async ({ nodeId: targetNodeId, botId: targetBotId, registrationId: regId }) => {
      const { nodePub, nodeKeyFp } = nodes.get(targetNodeId) ?? nodes.get(nodeId);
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
        grantEpoch,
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
            authEpoch: { account: 1, node: 1, registration: regEpoch, botGrant: grantEpoch },
            policyRevision: 1,
            issuedAt: now,
            expiresAt: now + 300_000,
            loginAbsoluteExpiresAt: session.absoluteExpiresAt,
          },
        },
        issuerKey.privateKey,
      );
      return { ok: true, value: { schemaVersion: 1, binding, lease } };
    },
  };

  const storage = options.storage ?? createMemoryStore();
  const cache = new BotCache(storage);
  await cache.init(session);
  const taskCache = typeof options.taskCache === "function" ? options.taskCache(storage) : options.taskCache;
  if (taskCache) await taskCache.init(session);
  const publicTransport = createNodePublicWssTransport({
    resolveTestUrl: () => `ws://127.0.0.1:${wsPort}${BOT_PROTOCOL_PATH}`,
  });

  const store = new BotStore({
    account,
    crypto,
    publicTransport,
    cache,
    ...(taskCache ? { taskCache } : {}),
    ...(options.taskFileCache ? { taskFileCache: options.taskFileCache } : {}),
    heartbeatIntervalMs: 60_000,
    ...(options.storeOptions ?? {}),
  });
  store.syncSession();
  store.confirmRegistration({ registrationId, epoch: regEpoch });
  store.setForeground(true);
  t.after(() => {
    store.setForeground(false);
    store.closeBot();
  });

  return {
    nodeId,
    botId,
    accountId,
    registrationId,
    store,
    storage,
    taskCache,
    session,
    account,
    crypto,
    publicTransport,
    cache,
    regEpoch: () => regEpoch,
    closeServer: async () => {
      for (const sock of [...activeSockets]) {
        try { sock.terminate(); } catch { /* ignore */ }
      }
      await new Promise(resolve => wss.close(resolve));
    },
    rpcCalls,
    activeSockets,
    observedOffers,
    setTaskHandler: fn => { taskHandler = fn; },
    setHandler: fn => { genericHandler = fn; },
    setSpaceId: next => { spaceId = next; },
    setGrantEpoch: next => { grantEpoch = next; },
    setRegEpoch: next => { regEpoch = next; },
    setCaps: next => { capsConfig = next; },
    setMarkers: next => { markersConfig = next; },
    bumpGeneration: () => { connectionGeneration++; },
    replaceLogin: () => { authorizedSession = { ...session, loginSessionId: `ls_${b64urlEncode(randomBytes(16))}` }; },
    dropSockets: () => {
      for (const sock of [...activeSockets]) {
        try { sock.terminate(); } catch { /* ignore */ }
      }
    },
  };
}
