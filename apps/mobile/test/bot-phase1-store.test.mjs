/**
 * Phase 1 Personal Agent mobile store, cache, and UI-helper test suite (`apps/mobile/`):
 *  - `BOT_CLIENT_CAPS` advertises all 4 Phase 1 caps (`memory`, `threads`, `agent-profile`, `skills`);
 *  - `BotCache` preserves 96 KiB Keystore budget (evicting optional thread metadata first before main history)
 *    and enforces exact 11-tuple isolation + retirement;
 *  - `BotStore` multi-thread CRUD (`list`, `create`, `select`, `update`, `clear`, `delete`), per-thread
 *    history & streaming isolation, and main-thread-only offline cache persistence;
 *  - `BotStore` `memoryEvents` projection from both `bot/turn/terminal` & `bot/history` plus `undoMemoryEvent`
 *    for `created`, `updated`, and `deleted` events (with duplicate-undo guard);
 *  - `BotStore` memory RPCs, skills RPCs, extended `personalSettings` (personaPreset, 8K instructions,
 *    memoryEnabled, inheritAccountMemory, disabledSkillIds), and strict legacy-node degradation;
 *  - `humanizeBotRpcError` for all 12 Phase 1 error codes & `humanizeBotTool` for memory/history/skill tools.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { WebSocketServer } from "ws";
import {
  BOT_CAP_AGENT_PROFILE,
  BOT_CAP_CORE,
  BOT_CAP_MEMORY,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_MANAGED_SKILLS_DISPATCH,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_SCHEDULES,
  BOT_CAP_SKILLS,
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
  utf8,
  verifyBotAppProof,
} from "@dsh-mobile/protocol";
import { platformEd25519Verify } from "../src/agent/platform-verify.ts";
import { safePlatformCode } from "../src/contracts/platform-diagnostics.ts";
import { BOT_CACHE_LIMITS, BOT_CACHE_STORAGE_KEY, BotCache } from "../src/store/bot-cache.ts";
import { BotStore, humanizeBotRpcError } from "../src/store/bot-store.ts";
import { BOT_CLIENT_CAPS } from "../src/transport/bot-connection.ts";
import { createNodePublicWssTransport } from "../src/transport/public-wss-node.ts";
import {
  BOT_PERSONA_PRESET_OPTIONS,
  formatBotMemoryCategory,
  formatPersonaPresetLabel,
  humanizeBotTool,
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

async function waitFor(predicate, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

function sampleTrustedTime() {
  const now = Date.now();
  return { now, lastTrustedNow: now, trusted: true };
}

async function createPhase1Harness(t, options = {}) {
  const platformId = "plat_phase1";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_" + "b".repeat(32);
  const botId = options.botId ?? "assistant";
  const accountId = "acc_" + b64urlEncode(randomBytes(16));
  const loginSessionId = "ls_" + b64urlEncode(randomBytes(16));
  const registrationId = "reg_" + b64urlEncode(randomBytes(16));
  const mainThreadId = `main:${botId}:${accountId}`;

  const issuerKey = generateKeyPairSync("ed25519");
  const issuerKid = sha256Hex(rawPublicKey(issuerKey.publicKey));
  const nodeKey = generateKeyPairSync("ed25519");
  const nodePub = rawPublicKey(nodeKey.publicKey);
  const nodeKeyFp = sha256Hex(nodePub);

  const crypto = createNodeDeviceCrypto();
  const identity = await crypto.ensureIdentity();
  const deviceKeyFingerprint = sha256Hex(Buffer.from(identity.publicKeyB64url, "base64url"));

  const enablePhase1 = options.enablePhase1 ?? true;
  const negotiatedCaps = enablePhase1
    ? [
        BOT_CAP_CORE,
        BOT_CAP_PERSONAL_SETTINGS,
        BOT_CAP_SCHEDULES,
        BOT_CAP_MEMORY,
        BOT_CAP_THREADS,
        BOT_CAP_AGENT_PROFILE,
        BOT_CAP_SKILLS,
        ...(options.managed ? [BOT_CAP_MANAGED_SKILLS] : []),
        ...(options.managed && options.dispatch ? [BOT_CAP_MANAGED_SKILLS_DISPATCH] : []),
      ]
    : [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_SCHEDULES];

  let observedOfferCaps = [];
  const rpcCalls = [];
  const activeSockets = new Set();

  const threads = new Map([
    [
      mainThreadId,
      {
        threadId: mainThreadId,
        title: "默认主话题",
        isMain: true,
        pinned: false,
        archived: false,
        messageCount: 1,
        lastMessageAt: 1_735_000_000_000,
        createdAt: 1_735_000_000_000,
        updatedAt: 1_735_000_000_000,
      },
    ],
  ]);
  const historyByThread = new Map([
    [
      mainThreadId,
      [
        {
          messageId: "m_main_1",
          role: "assistant",
          text: "你好，这是主话题",
          createdAt: 1_735_000_000_000,
        },
      ],
    ],
  ]);
  const scheduledThreads = new Set();
  const memories = new Map([
    [
      "account:mem_1",
      {
        memoryId: "mem_1",
        scope: "account",
        category: "profile",
        key: "preferred_name",
        content: "称呼我为阿陈",
        tags: ["称呼"],
        pinned: true,
        locked: false,
        source: "explicit",
        confidence: 100,
        createdAt: 1_735_000_000_000,
        updatedAt: 1_735_000_000_000,
      },
    ],
  ]);
  const skills = new Map([
    [
      "public:weekly-review",
      {
        skillId: "pub_weekly",
        slug: "weekly-review",
        source: "public",
        name: "周报总结",
        description: "公共周报结构指南",
        tags: ["summary"],
        requiredConnectors: [],
        version: "1.0.0",
        editable: false,
        disabledForBot: false,
        revision: 1,
        updatedAt: 1_735_000_000_000,
        content: "# 周报总结\n\n按结论、进展、风险输出。",
      },
    ],
  ]);
  let personalSettingsState = {
    revision: 1,
    instructions: "保持简洁",
    personaPreset: "default",
    memoryEnabled: true,
    inheritAccountMemory: true,
    disabledSkillIds: [],
  };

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
        const hello = parseBotHandshakeFrame(JSON.parse(text));
        assert.ok(hello && hello.t === "bot/hello");
        const ok = verifyBotAppProof(hello.proof, {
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
        assert.equal(ok.ok, true);
        phase = "ready";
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
              threadId: mainThreadId,
              authEpoch: expectedOffer.lease.payload.authEpoch,
              policyRevision: 1,
              leaseExpiresAt: Date.now() + 600_000,
              policyExpiresAt: Date.now() + 600_000,
              negotiatedCaps,
              capabilityPacks: ["core"],
              selectedModel: "openai/gpt-4o-mini",
              modelCatalog: ["openai/gpt-4o-mini"],
              limits: {
                maxFrameBytes: BOT_DEFAULT_LIMITS.maxFrameBytes,
                maxAttachmentBytes: BOT_DEFAULT_LIMITS.maxAttachmentBytes,
                maxAttachmentChunkBytes: BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
                maxDeliverableChunkBytes: BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
                confirmationTtlMs: BOT_DEFAULT_LIMITS.confirmationTtlMs,
              },
              activeTurn: null,
              pendingConfirmations: [],
              ...(enablePhase1
                ? {
                    memory: { enabled: true, maxPerScope: 500 },
                    threadsSummary: { activeThreadId: mainThreadId, totalCount: threads.size },
                    agentProfile: true,
                    ...(options.spaceId ? { managedSkillSpaceId: options.spaceId } : {}),
                    skills: { enabled: true, maxPrivateSkills: 64, publicCount: 1, privateCount: 0 },
                  }
                : {}),
            },
          }),
        );
        return;
      }

      const frame = parseBotClientFrame(text);
      assert.ok(frame, `invalid client frame: ${text}`);
      if (frame.t === "ping") {
        ws.send(encodeBotFrame({ t: "pong", at: Date.now() }));
        return;
      }
      if (frame.t !== "req") return;

      const m = frame.method;
      const a = frame.args;
      rpcCalls.push({ m, a });
      const ok = value => ws.send(encodeBotFrame({ t: "res", id: frame.id, ok: true, value }));
      const fail = (code, message) => ws.send(encodeBotFrame({ t: "res", id: frame.id, ok: false, error: { code, message, retryable: false } }));

      if (m === "bot/history") {
        const items = historyByThread.get(a.threadId) ?? [];
        ok({ threadId: a.threadId, items, nextCursor: null, hasMore: false });
        return;
      }
      if (m === "bot/schedule/list") {
        ok({ schedules: [] });
        return;
      }
      if (m === "bot/thread/list") {
        const list = [...threads.values()].filter(row => a.includeArchived || !row.archived);
        ok({ threads: list });
        return;
      }
      if (m === "bot/thread/create") {
        const tid = `t:${botId}:${accountId}:thr_${String(threads.size + 1).padStart(8, "0")}`;
        const now = Date.now();
        const created = {
          threadId: tid,
          title: a.title ?? "新话题",
          isMain: false,
          pinned: false,
          archived: false,
          messageCount: 0,
          lastMessageAt: null,
          createdAt: now,
          updatedAt: now,
        };
        threads.set(tid, created);
        historyByThread.set(tid, []);
        ok({ thread: created });
        return;
      }
      if (m === "bot/thread/update") {
        const existing = threads.get(a.threadId);
        if (!existing) { fail("thread/not-found", "not found"); return; }
        const updated = {
          ...existing,
          ...(a.title !== undefined ? { title: a.title } : {}),
          ...(a.pinned !== undefined ? { pinned: a.pinned } : {}),
          ...(a.archived !== undefined ? { archived: a.archived } : {}),
          updatedAt: Date.now(),
        };
        threads.set(existing.threadId, updated);
        ok({ thread: updated });
        return;
      }
      if (m === "bot/thread/clear") {
        const existing = threads.get(a.threadId);
        if (!existing) { fail("thread/not-found", "not found"); return; }
        const prev = historyByThread.get(existing.threadId) ?? [];
        historyByThread.set(existing.threadId, []);
        const updated = { ...existing, messageCount: 0, lastMessageAt: null, updatedAt: Date.now() };
        threads.set(existing.threadId, updated);
        ok({ thread: updated, clearedMessages: prev.length });
        return;
      }
      if (m === "bot/thread/delete") {
        const existing = threads.get(a.threadId);
        if (!existing) { fail("thread/not-found", "not found"); return; }
        if (existing.isMain) { fail("thread/cannot-delete-main", "cannot delete main"); return; }
        if (scheduledThreads.has(existing.threadId)) { fail("thread/has-active-schedules", "has active schedules"); return; }
        threads.delete(existing.threadId);
        historyByThread.delete(existing.threadId);
        ok({ threadId: existing.threadId, deleted: true });
        return;
      }
      if (m === "bot/memory/list") {
        const list = [...memories.values()].filter(mem => mem.scope === a.scope);
        ok({ scope: a.scope, items: list, total: list.length, limit: 500 });
        return;
      }
      if (m === "bot/memory/search") {
        const q = String(a.query).toLowerCase();
        const list = [...memories.values()].filter(mem =>
          (a.scope === undefined || a.scope === "all" || mem.scope === a.scope) &&
          mem.content.toLowerCase().includes(q),
        );
        ok({ items: list });
        return;
      }
      if (m === "bot/memory/upsert") {
        if (/sk-[A-Za-z0-9]{16,}/.test(a.content)) {
          fail("memory/secret-rejected", "secret detected");
          return;
        }
        const id = a.memoryId ?? `mem_${memories.size + 1}`;
        const key = `${a.scope}:${id}`;
        const created = !memories.has(key);
        const now = Date.now();
        const item = {
          memoryId: id,
          scope: a.scope,
          ...(a.scope === "bot" ? { botId } : {}),
          category: a.category ?? "fact",
          ...(a.key ? { key: a.key } : {}),
          content: a.content,
          tags: a.tags ?? [],
          pinned: a.pinned ?? false,
          locked: a.locked ?? false,
          source: "explicit",
          confidence: 100,
          createdAt: memories.get(key)?.createdAt ?? now,
          updatedAt: now,
        };
        memories.set(key, item);
        ok({ item, created });
        return;
      }
      if (m === "bot/memory/delete") {
        const key = `${a.scope}:${a.memoryId}`;
        const deleted = memories.delete(key);
        ok({ scope: a.scope, memoryId: a.memoryId, deleted });
        return;
      }
      if (m === "bot/memory/clear") {
        let deletedCount = 0;
        for (const [k, item] of [...memories.entries()]) {
          if (item.scope !== a.scope) continue;
          if (!a.includeLocked && item.locked) continue;
          memories.delete(k);
          deletedCount += 1;
        }
        ok({ scope: a.scope, deletedCount });
        return;
      }
      if (m.startsWith("bot/skill/managed/")) {
        options.managed(m, a, ok, fail);
        return;
      }
      if (m === "bot/skill/list") {
        const list = [...skills.values()].map(({ content: _c, ...summary }) => ({
          ...summary,
          disabledForBot: personalSettingsState.disabledSkillIds.includes(summary.slug),
        }));
        ok({ skills: list, maxPrivateSkills: 64 });
        return;
      }
      if (m === "bot/skill/get") {
        const found = [...skills.values()].find(
          s => s.slug === a.slug && (!a.source || s.source === a.source),
        );
        if (!found) { fail("skill/not-found", "not found"); return; }
        ok({ skill: found });
        return;
      }
      if (m === "bot/skill/upsert") {
        if (a.content.includes("#!/bin/bash")) {
          fail("skill/invalid", "shebang rejected");
          return;
        }
        const slug = a.slug ?? "my-skill";
        const key = `manual:${slug}`;
        const created = !skills.has(key);
        const detail = {
          skillId: `sk_${slug}`,
          slug,
          source: "manual",
          name: a.name ?? slug,
          description: a.description ?? "",
          tags: a.tags ?? [],
          requiredConnectors: a.requiredConnectors ?? [],
          editable: true,
          disabledForBot: false,
          revision: (skills.get(key)?.revision ?? 0) + 1,
          updatedAt: Date.now(),
          content: a.content,
        };
        skills.set(key, detail);
        ok({ skill: detail, created });
        return;
      }
      if (m === "bot/skill/delete") {
        const deleted = skills.delete(`manual:${a.slug}`);
        ok({ slug: a.slug, deleted });
        return;
      }
      if (m === "bot/personal/settings/get") {
        if (!enablePhase1) {
          ok({ revision: personalSettingsState.revision, instructions: personalSettingsState.instructions });
        } else {
          ok({ ...personalSettingsState });
        }
        return;
      }
      if (m === "bot/personal/settings/set") {
        personalSettingsState = {
          ...personalSettingsState,
          revision: personalSettingsState.revision + 1,
          instructions: a.instructions,
          ...(enablePhase1 && a.personaPreset !== undefined ? { personaPreset: a.personaPreset } : {}),
          ...(enablePhase1 && a.memoryEnabled !== undefined ? { memoryEnabled: a.memoryEnabled } : {}),
          ...(enablePhase1 && a.inheritAccountMemory !== undefined ? { inheritAccountMemory: a.inheritAccountMemory } : {}),
          ...(enablePhase1 && a.disabledSkillIds !== undefined ? { disabledSkillIds: [...a.disabledSkillIds] } : {}),
        };
        if (!enablePhase1) {
          ok({ revision: personalSettingsState.revision, instructions: personalSettingsState.instructions });
        } else {
          ok({ ...personalSettingsState });
        }
        return;
      }
      fail("protocol/unknown-method", `unexpected ${m}`);
    });
  });

  const session = {
    platformId,
    platformOrigin,
    accountId,
    loginSessionId,
    deviceId: identity.deviceId,
    deviceKeyFingerprint,
    username: "user1",
    displayName: "User One",
    role: "user",
    sessionExpiresAt: Date.now() + 3_600_000,
    absoluteExpiresAt: Date.now() + 86_400_000,
  };
  const cacheStorage = createMemoryStore();
  const cache = new BotCache(cacheStorage);
  await cache.init(session);

  const accountClient = {
    getAuthorizedSession: () => session,
    currentGeneration: () => ({ bootId: "boot-p1", connectionGeneration: 1, taskGeneration: 1 }),
    ensureBusinessTime: async () => ({ ok: true, value: sampleTrustedTime() }),
    sampleTrustedTime,
    listBots: async () => ({
      ok: true,
      value: {
        supported: true,
        bots: [
          {
            nodeId,
            nodeDisplayName: "Personal Node",
            role: "user",
            grantEpoch: 1,
            presence: "online",
            presenceValidForMs: 30_000,
            bot: {
              botId,
              displayName: "小助手",
              description: "Phase 1 bot",
              avatar: null,
              capabilityPacks: ["core"],
              allowedModels: ["openai/gpt-4o-mini"],
            },
          },
        ],
      },
    }),
    listPersonalBots: async () => ({
      ok: true,
      value: {
        supported: true,
        bots: [
          {
            nodeId,
            botId,
            displayName: "小助手",
            avatar: "orb",
            revision: 1,
            state: "ready",
            createdAt: 1_735_000_000_000,
            updatedAt: 1_735_000_000_000,
          },
        ],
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
        grantEpoch: 1,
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
            authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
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

  const store = new BotStore({
    account: accountClient,
    crypto,
    publicTransport: createNodePublicWssTransport({
      resolveTestUrl: () => `ws://127.0.0.1:${wsPort}${BOT_PROTOCOL_PATH}`,
    }),
    cache,
    sha256Hex,
    verify: platformEd25519Verify,
    heartbeatIntervalMs: 0,
  });
  store.syncSession();
  store.confirmRegistration({ registrationId, epoch: 1 });
  await store.refreshDirectory();

  return {
    store,
    cache,
    cacheStorage,
    nodeId,
    botId,
    accountId,
    mainThreadId,
    rpcCalls,
    scheduledThreads,
    memories,
    historyByThread,
    getObservedOfferCaps: () => observedOfferCaps,
    pushFrame: frame => {
      for (const sock of activeSockets) {
        sock.send(encodeBotFrame(frame));
      }
    },
  };
}

test("BotCache preserves 96 KiB cap (evicting thread metadata first) and retires on 11-tuple boundary", async () => {
  const storage = createMemoryStore();
  let now = 1_735_000_000_000;
  const cache = new BotCache(storage, () => now);
  const owner = {
    platformId: "plat_cache",
    platformOrigin: "https://platform.example.com",
    accountId: "acc_1",
    loginSessionId: "ls_1",
    deviceId: "dev_1",
    deviceKeyFingerprint: "fp_1",
  };
  await cache.init(owner);
  cache.confirmRegistration({ registrationId: "reg_1", epoch: 1 });

  const makeScope = idx => ({
    ...owner,
    registrationId: "reg_1",
    registrationEpoch: 1,
    nodeId: "bn_" + String(idx).padStart(32, "a"),
    botId: `bot_${idx}`,
    botGrantEpoch: 1,
  });

  // Record 5 bots with hefty histories + 16 threads each to trigger 96 KiB budget enforcement
  for (let i = 1; i <= 5; i++) {
    now += 1000;
    const scope = makeScope(i);
    cache.recordHistory(
      scope,
      Array.from({ length: 12 }, (_, m) => ({
        messageId: `msg_${i}_${m}`,
        role: m % 2 === 0 ? "user" : "assistant",
        text: `Bot ${i} message ${m} ` + "x".repeat(1600),
        createdAt: now + m,
      })),
      false,
    );
    cache.recordThreads(
      scope,
      Array.from({ length: 16 }, (_, tIdx) => ({
        threadId: `t:bot_${i}:acc_1:thr_${String(tIdx).padStart(8, "0")}`,
        title: `话题标题 ${i}-${tIdx} ` + "标题".repeat(20),
        isMain: tIdx === 0,
        pinned: false,
        archived: false,
        messageCount: tIdx,
        lastMessageAt: now,
        createdAt: now,
        updatedAt: now,
      })),
      `t:bot_${i}:acc_1:thr_00000000`,
    );
  }
  await cache.flush();

  const raw = await storage.get(BOT_CACHE_STORAGE_KEY);
  assert.ok(raw, "cache record should exist");
  assert.ok(utf8(raw).length <= BOT_CACHE_LIMITS.maxRecordBytes, `cache must stay <= 96 KiB (got ${utf8(raw).length})`);

  // Oldest bot's thread metadata should be evicted before its directory summary disappears
  const oldestScope = makeScope(1);
  assert.equal(cache.getActiveThreads(oldestScope.nodeId, oldestScope.botId), null);
  assert.ok(cache.getSnapshot().bots.some(b => b.botId === "bot_5"));

  // Bumping registration epoch immediately retires both history and thread metadata
  cache.confirmRegistration({ registrationId: "reg_1", epoch: 2 });
  await cache.flush();
  assert.equal(cache.getActiveThreads(makeScope(5).nodeId, "bot_5"), null);
  assert.equal(cache.getActiveHistory(makeScope(5).nodeId, "bot_5"), null);
});

test("managed Skills share one displayed revision, reject stale rows and reconcile without replay", async t => {
  const spaceId = `space_${"a".repeat(32)}`;
  const skillId = `skill_${"1".repeat(32)}`;
  let row = { skillId, spaceId, slug: "same-name", name: "Guide", description: "", version: "1.0", requiresSkills: [],
    requiredConnectors: ["gitlab"], resources: [], enabled: true, available: true, revision: 2 };
  let mode = "normal";
  let delayed;
  const h = await createPhase1Harness(t, { spaceId, managed(method, args, ok, fail) {
    if (method === "bot/skill/managed/list") {
      if (mode === "delay") { delayed = ok; return; }
      if (mode === "denied") return fail("permission/denied", "private diagnostics");
      if (mode === "empty") return ok({ skills: [] });
      if (mode === "space") return ok({ skills: [{ ...row, spaceId: `space_${"b".repeat(32)}` }] });
      return ok({ skills: [row] });
    }
    if (mode === "conflict") {
      row = { ...row, revision: row.revision + 1 };
      return fail("skill/conflict", "changed");
    }
    row = { ...row, enabled: args.enabled, available: args.enabled, revision: row.revision + 1 };
    return ok({ skill: mode === "unknown" ? { ...row, skillId: `skill_${"2".repeat(32)}` } : row });
  } });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected");
  const context = h.store.getSnapshot().active.context;
  const state = () => h.store.getSnapshot().active?.managedSkills;
  const writes = () => h.rpcCalls.filter(c => c.m === "bot/skill/managed/set");
  const refresh = change => h.store.refreshManagedSkills(context, change);
  assert.ok(h.getObservedOfferCaps().includes(BOT_CAP_MANAGED_SKILLS));
  await Promise.all([refresh(), refresh()]);
  assert.equal(h.rpcCalls.filter(c => c.m === "bot/skill/managed/list").length, 1);
  const change = { skill: state().items[0], enabled: false };
  await Promise.all([refresh(change), refresh(change)]);
  await refresh(change);
  assert.deepEqual(writes().map(c => c.a), [{ skillId, spaceId, enabled: false, expectedRevision: 2 }]);
  assert.equal(state().items[0].enabled, false);
  mode = "conflict";
  await refresh({ skill: state().items[0], enabled: true });
  assert.match(state().message, /其他位置/);
  assert.equal(state().items[0].revision, 4);
  mode = "unknown";
  await refresh({ skill: state().items[0], enabled: true });
  assert.match(state().message, /未能确认/);
  assert.equal(state().items[0].enabled, true);
  assert.equal(writes().length, 3);
  assert.ok(!h.rpcCalls.some(c => c.m === "bot/personal/settings/set"));
  mode = "space";
  await refresh();
  assert.deepEqual(state().items, []);
  assert.match(state().message, /空间/);
  mode = "empty";
  await refresh();
  assert.deepEqual(state().items, []);
  assert.equal(state().message, undefined);
  mode = "denied";
  await refresh();
  assert.equal(state().message, "授权已变化，请重新连接此 Bot。");
  mode = "delay";
  const pending = refresh();
  await waitFor(() => !!delayed);
  h.store.confirmRegistration(null);
  delayed({ skills: [row] });
  await pending;
  await refresh();
  assert.equal(state(), undefined);
  assert.equal(h.store.isCurrentManagedSkillConnection(context), false);
});

for (const negotiated of [true, false]) {
  test(`dispatch rows are read-only and need the negotiated view (negotiated: ${negotiated})`, async t => {
    const spaceId = `space_${"a".repeat(32)}`;
    const row = { skillId: `skill_${"3".repeat(32)}`, spaceId, slug: "remote", name: "Remote", description: "", version: "p.1", requiresSkills: [],
      requiredConnectors: ["gitlab"], resources: [], enabled: false, available: false, revision: 0, mode: "dispatch",
      missing: ["connector", "not-installed"], missingConnectors: ["gitlab"], hosts: [{ hostId: `h_${"1".repeat(32)}`, name: "Office Mac", installed: false }] };
    const h = await createPhase1Harness(t, { spaceId, dispatch: negotiated, managed(method, _args, ok) {
      if (method === "bot/skill/managed/list") return ok({ skills: [row] });
      assert.fail("dispatch rows never send a write");
    } });
    await h.store.openBot(h.nodeId, h.botId);
    await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected");
    const context = h.store.getSnapshot().active.context;
    assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_MANAGED_SKILLS_DISPATCH));
    assert.ok(h.getObservedOfferCaps().includes(BOT_CAP_MANAGED_SKILLS_DISPATCH));
    await h.store.refreshManagedSkills(context);
    const state = h.store.getSnapshot().active.managedSkills;
    if (!negotiated) {
      assert.deepEqual(state.items, []);
      assert.match(state.message, /格式无效/);
      return;
    }
    assert.deepEqual(state.items, [row]);
    assert.equal(state.message, undefined);
    for (const enabled of [true, false]) await h.store.refreshManagedSkills(context, { skill: state.items[0], enabled });
    assert.equal(h.rpcCalls.filter(c => c.m === "bot/skill/managed/set").length, 0);
    assert.equal(h.store.getSnapshot().active.managedSkills, state);
  });
}

test("echoing the managed capability without an explicit space never sends new RPCs", async t => {
  const h = await createPhase1Harness(t, { managed: () => assert.fail("unexpected managed RPC") });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected");
  const context = h.store.getSnapshot().active.context;
  assert.equal(h.store.isCurrentManagedSkillConnection(context), false);
  await h.store.refreshManagedSkills(context);
  assert.equal(h.store.getSnapshot().active.managedSkills, undefined);
  assert.ok((await h.store.listSkills()).skills.length > 0);
});

test("BotStore Phase 1 multi-threads, memoryEvents + undo, memory/skill RPCs, and extended personalSettings", async t => {
  const h = await createPhase1Harness(t, { enablePhase1: true });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected");
  await waitFor(() => (h.store.getSnapshot().active?.threads.length ?? 0) >= 1);

  // Client advertised all 4 Phase 1 capabilities
  for (const cap of [BOT_CAP_MEMORY, BOT_CAP_THREADS, BOT_CAP_AGENT_PROFILE, BOT_CAP_SKILLS]) {
    assert.ok(BOT_CLIENT_CAPS.includes(cap), `BOT_CLIENT_CAPS missing ${cap}`);
    assert.ok(h.getObservedOfferCaps().includes(cap), `offer caps missing ${cap}`);
  }

  // 1. Create a new thread -> switches cleanly and isolates messages without overwriting cached main history
  const created = await h.store.createThread("项目方案讨论");
  assert.equal(h.store.getSnapshot().active?.activeThreadId, created.threadId);
  assert.equal(h.store.getSnapshot().active?.messages.length, 0);

  // Push a terminal turn on the custom thread containing memoryEvents
  const evCreated = {
    eventId: "ev_create_1",
    action: "created",
    scope: "bot",
    memoryId: "mem_created_by_turn",
    summary: "项目截止日期为周五",
    at: Date.now(),
  };
  const evUpdated = {
    eventId: "ev_update_1",
    action: "updated",
    scope: "account",
    memoryId: "mem_1",
    summary: "更新称呼为陈先生",
    previousContent: "称呼我为阿陈",
    previousCategory: "profile",
    previousPinned: true,
    previousLocked: false,
    at: Date.now(),
  };
  h.memories.set("bot:mem_created_by_turn", {
    memoryId: "mem_created_by_turn",
    scope: "bot",
    botId: h.botId,
    category: "project",
    content: "项目截止日期为周五",
    tags: [],
    pinned: false,
    locked: false,
    source: "tool",
    confidence: 100,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  h.pushFrame({
    t: "bot/turn/terminal",
    turnId: "turn_p1_1",
    requestId: "req_p1_1",
    threadId: created.threadId,
    seq: 1,
    status: "completed",
    assistantMessageId: "msg_p1_1",
    text: "好的，已记住项目截止时间。",
    memoryEvents: [evCreated, evUpdated],
    threadSuggestion: { title: "项目排期" },
    finishedAt: Date.now(),
  });
  await waitFor(() => h.store.getSnapshot().active?.messages.length === 1);
  const reply = h.store.getSnapshot().active.messages[0];
  assert.equal(reply.memoryEvents?.length, 2);
  assert.deepEqual(reply.threadSuggestion, { title: "项目排期" });

  // Undo "created" -> deletes mem_created_by_turn; undo "updated" -> restores previousContent
  await h.store.undoMemoryEvent(evCreated);
  assert.equal(h.memories.has("bot:mem_created_by_turn"), false);
  assert.ok(h.store.getSnapshot().active?.undoneMemoryEventIds.includes("ev_create_1"));
  // Duplicate undo is a no-op
  const callCountBeforeDup = h.rpcCalls.length;
  await h.store.undoMemoryEvent(evCreated);
  assert.equal(h.rpcCalls.length, callCountBeforeDup);

  await h.store.undoMemoryEvent(evUpdated);
  assert.equal(h.memories.get("account:mem_1")?.content, "称呼我为阿陈");
  assert.equal(h.memories.get("account:mem_1")?.pinned, true);

  // Switch back to main thread -> main thread messages preserved and custom thread push does NOT pollute main thread
  await h.store.selectThread(h.mainThreadId);
  assert.equal(h.store.getSnapshot().active?.activeThreadId, h.mainThreadId);
  assert.equal(h.store.getSnapshot().active?.messages[0]?.text, "你好，这是主话题");

  // Push a terminal turn belonging to the OTHER (non-active) thread -> must NOT appear in main thread messages!
  h.pushFrame({
    t: "bot/turn/terminal",
    turnId: "turn_bg_1",
    requestId: "req_bg_1",
    threadId: created.threadId,
    seq: 2,
    status: "completed",
    assistantMessageId: "msg_bg_1",
    text: "后台话题回复",
    finishedAt: Date.now(),
  });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(h.store.getSnapshot().active?.messages.some(m => m.messageId === "msg_bg_1"), false);

  // Main-thread BotCache history still holds main-thread message only
  await h.cache.flush();
  const cachedMain = h.cache.getActiveHistory(h.nodeId, h.botId);
  assert.equal(cachedMain?.messages.length, 1);
  assert.equal(cachedMain?.messages[0]?.text, "你好，这是主话题");

  // Thread update, clear, and delete (with active-schedule block check)
  const renamed = await h.store.updateThread({ threadId: created.threadId, title: "重命名话题", pinned: true });
  assert.equal(renamed.title, "重命名话题");
  assert.equal(renamed.pinned, true);

  h.scheduledThreads.add(created.threadId);
  await assert.rejects(
    () => h.store.deleteThread(created.threadId),
    err => err.code === "thread/has-active-schedules" && err.message.includes("活跃定时任务"),
  );
  h.scheduledThreads.delete(created.threadId);

  await h.store.selectThread(created.threadId);
  const cleared = await h.store.clearThread(created.threadId);
  assert.equal(cleared.thread.messageCount, 0);
  assert.equal(h.store.getSnapshot().active?.messages.length, 0);

  await h.store.deleteThread(created.threadId);
  // Deleting the active thread automatically switches back to main thread
  assert.equal(h.store.getSnapshot().active?.activeThreadId, h.mainThreadId);

  // Memory CRUD & secret rejection humanization
  await assert.rejects(
    () => h.store.upsertMemory({ scope: "account", content: "token sk-1234567890abcdef123456" }),
    err => err.code === "memory/secret-rejected" && err.message.includes("疑似包含密码"),
  );
  const savedMem = await h.store.upsertMemory({ scope: "bot", content: "偏好极简输出", category: "preference", locked: true });
  assert.equal(savedMem.created, true);
  const searched = await h.store.searchMemories({ scope: "bot", query: "极简" });
  assert.equal(searched.items.length, 1);
  const clearedUnprotected = await h.store.clearMemories({ scope: "bot", includeLocked: false });
  assert.equal(clearedUnprotected.deletedCount, 0);

  // Skills CRUD & shebang rejection
  const listedSkills = await h.store.listSkills(true);
  assert.equal(listedSkills.skills.length, 1);
  await assert.rejects(
    () => h.store.upsertSkill({ slug: "bad-script", content: "#!/bin/bash\nrm -rf /" }),
    err => err.code === "skill/invalid" && err.message.includes("禁止脚本"),
  );
  const upsertedSkill = await h.store.upsertSkill({
    slug: "my-guide",
    name: "我的指南",
    description: "测试指南",
    content: "# 指南\n\n1. 先看重点",
  });
  assert.equal(upsertedSkill.created, true);
  const fetchedSkill = await h.store.getSkill("my-guide", "manual");
  assert.equal(fetchedSkill.name, "我的指南");

  // Extended personalSettings with personaPreset, 8K instructions, memory toggles, disabledSkillIds
  const longInstructions = "请严格按要点回答。".repeat(600); // > 4000 chars, <= 8000 chars
  const updatedSettings = await h.store.personalSettings(h.nodeId, h.botId, {
    expectedRevision: 1,
    instructions: longInstructions,
    personaPreset: "concise",
    memoryEnabled: false,
    inheritAccountMemory: false,
    disabledSkillIds: ["weekly-review"],
  });
  assert.equal(updatedSettings.personaPreset, "concise");
  assert.equal(updatedSettings.memoryEnabled, false);
  assert.equal(updatedSettings.inheritAccountMemory, false);
  assert.deepEqual(updatedSettings.disabledSkillIds, ["weekly-review"]);

  await h.store.deleteSkill("my-guide");
  h.store.closeBot();
});

test("BotStore gracefully degrades on legacy node without Phase 1 capabilities", async t => {
  const h = await createPhase1Harness(t, { enablePhase1: false });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected");

  // Threads/Memory/Skills RPCs fail cleanly with capability/unavailable without crashing
  await assert.rejects(() => h.store.createThread("x"), err => err.code === "capability/unavailable");
  await assert.rejects(() => h.store.listMemories({ scope: "account" }), err => err.code === "capability/unavailable");
  await assert.rejects(() => h.store.listSkills(true), err => err.code === "capability/unavailable");

  // personalSettings strips Phase 1 fields when sending to legacy node without BOT_CAP_AGENT_PROFILE
  const res = await h.store.personalSettings(h.nodeId, h.botId, {
    expectedRevision: 1,
    instructions: "旧节点兼容说明",
    personaPreset: "expert",
    memoryEnabled: false,
  });
  assert.equal(res.instructions, "旧节点兼容说明");
  const setCall = h.rpcCalls.find(c => c.m === "bot/personal/settings/set");
  assert.deepEqual(setCall?.a, { expectedRevision: 1, instructions: "旧节点兼容说明" });

  h.store.closeBot();
});

test("Phase 1 UI helpers and diagnostics whitelist cover all new tools, presets, and error codes", () => {
  assert.equal(BOT_PERSONA_PRESET_OPTIONS.length, 6);
  assert.equal(formatPersonaPresetLabel("concise"), "极简直给");
  assert.equal(formatBotMemoryCategory("workflow"), "工作流程");

  const memSave = humanizeBotTool({ toolName: "bot_memory_save", phase: "completed", summary: "记录称呼" });
  assert.equal(memSave.label, "已记录记忆");
  assert.equal(humanizeBotTool({ toolName: "bot_history_search", phase: "started" }).label, "正在回查早期对话");
  assert.equal(humanizeBotTool({ toolName: "bot_skill_read", phase: "completed" }).label, "已读取 Skill 指南");

  const phase1Codes = [
    "memory/locked",
    "memory/secret-rejected",
    "memory/limit-exceeded",
    "memory/not-found",
    "thread/has-active-schedules",
    "thread/cannot-delete-main",
    "thread/limit-exceeded",
    "thread/forbidden",
    "thread/not-found",
    "skill/invalid",
    "skill/limit-exceeded",
    "skill/not-found",
  ];
  for (const code of phase1Codes) {
    assert.equal(safePlatformCode(code), code, `diagnostics whitelist missing ${code}`);
    assert.notEqual(humanizeBotRpcError(code, "fallback"), "fallback", `missing Chinese humanization for ${code}`);
  }
});
