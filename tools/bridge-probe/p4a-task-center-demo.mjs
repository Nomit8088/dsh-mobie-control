#!/usr/bin/env node
/**
 * P4-A End-to-End Isolated Demo & Verification Runner.
 *
 * Uses REAL `@dsh-mobile/protocol`, REAL `packages/bot-runtime` (`BotWssServer`, `BotAdmissionController`,
 * `BotLedger`, `TaskService`, `TaskCommands`, `BotDshDispatch`), and REAL `apps/mobile` (`BotStore`,
 * `connectBotSession`, `BotCache`, `createNodePublicWssTransport`, `bot-task-view` view helpers) over loopback WSS
 * with synthetic Ed25519 keys and temporary SQLite storage.
 *
 * Usage:
 *   node tools/bridge-probe/p4a-task-center-demo.mjs [--scenario=all|empty|normal|offline|verifying|no-permission]
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { removeEngineFixtureDir } from "../../packages/bot-runtime/test/engine-fixture-cleanup.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASKS_VIEW,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  botMainThreadId,
  computeBotBindingId,
} from "../../packages/mobile-protocol/lib/index.js";
import {
  BotAdmissionController,
  BotLedger,
  BotWssServer,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  projectUserBotDescriptor,
  signBotEnvelope,
} from "../../packages/bot-runtime/lib/index.js";
import { BotDshDispatch } from "../../packages/bot-runtime/lib/dsh-dispatch.js";
import { ALL_DSH_TASK_ACTIONS, dshTaskActions, validateBotRuntimeConfig } from "../../packages/bot-runtime/lib/config.js";
import { botKid, botTrustState } from "../../packages/bot-runtime/test/trust-helper.mjs";
import { BotCache } from "../../apps/mobile/src/store/bot-cache.ts";
import { BotStore } from "../../apps/mobile/src/store/bot-store.ts";
import { createNodePublicWssTransport } from "../../apps/mobile/src/transport/public-wss-node.ts";
import { createNodeDeviceCrypto } from "../../apps/mobile/test/support/node.ts";
import {
  botTaskSummaryBarView,
  buildTaskWorkbenchReceipt,
  canExplicitlyReconcileCommand,
  describeBotTaskState,
  describeEvidenceMessage,
  describeTaskDegradedBanner,
  extractTaskHostFilters,
} from "../../apps/mobile/src/ui/codex/bot-task-view.ts";

function sha256Hex(bytes) {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

function createMemoryStore() {
  const map = new Map();
  return {
    map,
    async get(k) { return map.has(k) ? map.get(k) : null; },
    async set(k, v) { map.set(k, v); },
    async delete(k) { map.delete(k); },
  };
}

async function waitFor(predicate, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

export async function createP4aIsolatedStack({ taskWrites = false, seedHosts = true, taskQueue = false, history = null, managed = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-p4a-e2e-"));
  let now = managed?.now ?? Date.now();
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = managed?.nodeKey ?? generateBotEd25519KeyPair();
  const deviceCrypto = createNodeDeviceCrypto();
  const deviceIdentity = await deviceCrypto.ensureIdentity();
  const devicePubB64 = deviceIdentity.publicKeyB64url;
  const deviceKeyFingerprint = sha256Hex(Buffer.from(devicePubB64, "base64url"));
  const deviceId = deviceIdentity.deviceId;

  const platformId = managed?.platformId ?? "plat_p4a_demo";
  const platformOrigin = "https://platform.example.com";
  const nodeId = managed?.nodeId ?? "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_p4a";
  const accountId = managed?.accountId ?? `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const spaceId = `space_${randomBytes(16).toString("hex")}`;
  const hostMac = managed?.hostId ?? "h_11111111111111111111111111111111";
  const hostWin = "h_22222222222222222222222222222222";
  const threadId = botMainThreadId(botId, accountId);

  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, now).keyset;
  const authEpoch = { account: managed?.authEpoch.account ?? 1, node: managed?.authEpoch.node ?? 1, registration: 1, botGrant: 1 };
  let policyRevision = 1;
  let hostMacEnabled = seedHosts;
  let hostWinEnabled = !managed && seedHosts;
  let hostMacGrantEpoch = managed?.grantEpoch ?? 3;
  let hostWinGrantEpoch = 4;
  let botGrantStatus = "enabled";

  const buildPolicy = () => {
    const dshHosts = [
      ...(hostMacEnabled ? [{
        hostId: hostMac, displayName: "Mac mini", displayAlias: "Mac mini",
        tailnetEndpoint: "wss://mac.ts.net:3780/mobile/bot-v1", tlsSpkiSha256B64: b64urlEncode(Buffer.alloc(32, 0x11)), grantEpoch: hostMacGrantEpoch,
      }] : []),
      ...(hostWinEnabled ? [{
        hostId: hostWin, displayName: "Windows 办公机", displayAlias: "Windows 办公机",
        tailnetEndpoint: "wss://win.ts.net:3780/mobile/bot-v1", tlsSpkiSha256B64: b64urlEncode(Buffer.alloc(32, 0x22)), grantEpoch: hostWinGrantEpoch,
      }] : []),
    ];
    return signBotEnvelope({
      schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
      kid: botKid(gatewayKey.publicKeyB64Url),
      payload: {
        schemaVersion: 1, nodeId, policyRevision: policyRevision++, nodeEpoch: authEpoch.node, nodeStatus: "enabled", nodeApproval: "approved",
        issuedAt: now - 1_000, expiresAt: now + 3_600_000,
        bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] }],
        accountPolicies: [{
          accountId, status: "enabled",
          permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: dshHosts.length > 0 },
          allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
          ...(dshHosts.length > 0 ? { dshHosts } : {}),
        }],
        grants: [{ botId, accountId, role: "user", status: botGrantStatus, grantEpoch: 1 }],
        subjectEpochs: [{
          nodeId, botId, accountId, registrationId, deviceId,
          devicePublicKey: devicePubB64, deviceKeyFingerprint,
          authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved",
        }],
        revokedLoginSessions: [],
      },
    }, gatewayKey.privateKey);
  };

  let currentPolicy = buildPolicy();
  const ledger = new BotLedger(join(dir, "ledger.sqlite"), { now: () => now });
  const seedCmd = {
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1,
    issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "Cetus 研发助手", avatar: null },
  };
  const botDef = ledger.beginPersonalOperation(seedCmd, "p4a-demo");
  ledger.finishPersonalOperation({
    operationId: seedCmd.operationId, botId, revision: 1, status: "applied",
    descriptor: projectUserBotDescriptor(botDef, ["mock/a"], ["core"]), error: null,
  });
  ledger.setDshDispatchEnabled(botId, accountId, true);

  const texts = new Map();
  const botTurns = [];
  const engine = {
    readTaskText: (_scope, id) => texts.get(id) ?? null,
    async *sendTurnStream(input) {
      botTurns.push({ turnId: input.turnId, threadId: input.threadId, text: input.text });
      yield { type: "started", turnId: input.turnId, requestId: input.requestId, threadId: input.threadId, model: "mock/a", startedAt: now };
      yield {
        type: "terminal", turnId: input.turnId, requestId: input.requestId, threadId: input.threadId,
        status: "completed", text: `普通 Bot 回复：收到「${input.text.trim()}」`, finishedAt: now + 5,
      };
    },
    async getHistoryPage() { return { threadId, items: [], nextCursor: null, hasMore: false }; },
    ...(history ? {
      // P4 × P5 joint runs: the owner's own sent messages, readable by the node as task sources.
      async listHistory(scope) { return { threadId: scope.threadId, items: history(), nextCursor: null, hasMore: false }; },
    } : {}),
    async cancelTurn() {},
    async suspendAllForUser() {},
  };

  let currentTaskWrites = taskWrites;
  const counters = { discoverCalls: 0, sendCalls: 0, statusLookupCalls: 0 };
  // Synthetic host presence for P4 × P5 joint runs; defaults keep the P4 scenarios unchanged.
  const hostState = { macOnline: true, macRunning: false };
  const boundSessions = new Map();
  let callImpl = async (command, _payload, statusOnly) => {
    if (statusOnly) counters.statusLookupCalls++;
    else counters.sendCalls++;
    const stored = ledger.tasks.journal.status(command);
    const reqId = stored.requestId;
    const sessionId = `sess_${command.taskId}`;
    if (command.kind === "bind") {
      boundSessions.set(command.taskId, { hostId: command.hostId, sessionId });
      return { requestId: reqId, phase: "bound", sessionId };
    }
    return { requestId: reqId, phase: "running", sessionId, turnId: `turn_${command.taskId}`, sourceSeq: 12 };
  };
  let lookupImpl = async (command, requestId) => {
    counters.statusLookupCalls++;
    return { requestId, phase: "completed", sessionId: `sess_${command.taskId}`, turnId: `turn_${command.taskId}`, sourceSeq: 24 };
  };

  let server;
  let serverPort = 0;

  async function startServer(writesFlag = currentTaskWrites) {
    if (server) await server.close();
    currentTaskWrites = writesFlag;
    const config = validateBotRuntimeConfig({
      nodeId, platformId, platformOrigin, dataDir: dir, listenPort: 0,
      models: [{ id: "mock/a", inputModalities: ["text"] }],
      bots: [{ botId, displayName: "Cetus 研发助手", ownerAccountId: accountId }],
      dshDispatch: { enabled: true, taskWrites: currentTaskWrites, ...(taskQueue ? { taskQueue: true } : {}) },
      skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] },
    });
    const admission = new BotAdmissionController({
      config, nodeKeyPair: nodeKey, ledger,
      getNodeCapabilities: () => ({ webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, dshDispatch: true }),
      getTime: () => ({ now, trusted: true, lastTrustedNow: now }),
      getKeyset: () => keyset,
      getSignedPolicy: () => currentPolicy,
      managedSkillsEnabled: true,
      getSkillContext: () => ({ maxPrivateSkills: 5, publicCount: 0, privateCount: 0 }),
    });
    const fakeSync = { getTrustedTime: () => ({ now, trusted: true, lastTrustedNow: now }) };
    server = managed ? await managed.createServer({ config, admission, ledger, nodeKey, now }) : demoServer(config, admission, fakeSync);
    const addr = await server.listen();
    serverPort = addr.port;
    return server;
  }

  function demoServer(config, admission, fakeSync) {
    const dshDispatch = new BotDshDispatch({
      admission, ledger, nodeKeyPair: nodeKey,
      dial: async () => { throw new Error("unexpected raw dial"); },
      issueLease: async () => { throw new Error("unexpected v1 lease"); },
      taskSync: () => fakeSync,
      taskWrites: currentTaskWrites,
      taskActions: dshTaskActions(config),
    });
    dshDispatch.discoverTasks = async (session, _scope, filter, authorize) => {
      authorize();
      counters.discoverCalls++;
      const rev = ledger.getDshDispatchSettings(session.botId, session.accountId).revision;
      const baseMac = {
        hostId: hostMac, projectId: "kingeye", versionFamily: "4.5", workspaceId: "ws_mac",
        title: "日志延迟分析", registered: true, archived: false, online: true,
        environmentRevision: 0, catalogRevision: 0, grantEpoch: hostMacGrantEpoch, policyRevision: 1, switchRevision: rev,
        enforceableActions: currentTaskWrites ? [...ALL_DSH_TASK_ACTIONS] : [],
        skillIds: [], connectorRevisions: {}, expiresAt: now + 300_000,
      };
      const baseWin = {
        hostId: hostWin, projectId: "kingeye", versionFamily: "5.3", workspaceId: "ws_win",
        title: "接口回归审查", registered: true, archived: false, online: true,
        environmentRevision: 0, catalogRevision: 0, grantEpoch: hostWinGrantEpoch, policyRevision: 1, switchRevision: rev,
        enforceableActions: currentTaskWrites ? [...ALL_DSH_TASK_ACTIONS] : [],
        skillIds: [], connectorRevisions: {}, expiresAt: now + 300_000,
      };
      if (!hostState.macOnline) baseMac.online = false;
      const all = [
        ...(hostMacEnabled ? [baseMac] : []),
        ...(hostWinEnabled ? [baseWin] : []),
      ];
      for (const bound of boundSessions.values()) {
        if (bound.hostId === hostMac && hostMacEnabled) {
          all.push({ ...baseMac, sessionId: bound.sessionId, running: hostState.macRunning });
        } else if (bound.hostId === hostWin && hostWinEnabled) {
          all.push({ ...baseWin, sessionId: bound.sessionId, running: false });
        }
      }
      return all.filter(c =>
        (!filter.hostId || c.hostId === filter.hostId)
        && (!filter.workspaceId || c.workspaceId === filter.workspaceId)
        && (!filter.sessionId || c.sessionId === filter.sessionId));
    };

    return new BotWssServer({
      admission, engine, ledger, sandbox: {}, host: "127.0.0.1", port: 0, now: () => now,
      dshDispatch,
      dshTaskWrites: currentTaskWrites,
      ...(taskQueue ? { dshTaskQueue: true } : {}),
      ...(currentTaskWrites ? {
        createTaskCall: ({ authorize, signal }) => async (command, payload, statusOnly) => {
          authorize();
          signal.throwIfAborted();
          return callImpl(command, payload, statusOnly);
        },
        createTaskLookup: ({ authorize, signal }) => async (command, requestId) => {
          authorize();
          signal.throwIfAborted();
          return lookupImpl(command, requestId);
        },
      } : {}),
    });
  }

  await startServer(taskWrites);

  let connectOffline = false;
  let connectionGeneration = 1;
  const session = {
    platformId, platformOrigin, accountId, loginSessionId, deviceId, deviceKeyFingerprint,
    username: "p4a_demo", displayName: "Demo User", role: "user",
    accessExpiresAt: now + 900_000, absoluteExpiresAt: now + 86_400_000,
  };
  const cache = new BotCache(createMemoryStore(), () => now);
  await cache.init(session);
  cache.confirmRegistration({ registrationId, epoch: 1 });

  const accountClient = {
    getAuthorizedSession: () => session,
    currentGeneration: () => ({ bootId: "boot_p4a_demo", connectionGeneration, taskGeneration: 1 }),
    ensureBusinessTime: async () => ({ ok: true, value: { now, lastTrustedNow: now, trusted: true } }),
    sampleTrustedTime: () => ({ now, lastTrustedNow: now, trusted: true }),
    listBots: async () => ({
      ok: true,
      value: {
        supported: true,
        bots: [{
          nodeId, nodeDisplayName: "Cetus Node",
          bot: {
            botId, displayName: "Cetus 研发助手", description: "隔离演示助手", avatar: null,
            capabilityPacks: ["core"], allowedModels: ["mock/a"],
          },
          role: "user", grantEpoch: 1, presence: "online", presenceValidForMs: 30_000,
        }],
      },
    }),
    connectBot: async () => {
      if (connectOffline) return { ok: false, error: { code: "network/unreachable", message: "offline" }, recoverable: true };
      const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
      const bindingId = computeBotBindingId(
        { platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint },
        nodeSha256Hex,
      );
      const binding = {
        schemaVersion: 1, platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId,
        deviceKeyFingerprint, bindingId, transport: "public-wss",
        socketUrl: "wss://bots.example.com/bot/v1", tlsSpkiSha256B64: null,
        nodePublicKey: nodeKey.publicKeyB64Url, nodeKeyFingerprint: nodeKey.fingerprint,
        definitionRevision: 1, grantEpoch: 1, leaseId, expiresAt: now + 3_600_000,
      };
      const lease = signBotEnvelope({
        schemaVersion: 1, purpose: "bot-lease", issuer: platformId, audience: { kind: "bot-node", nodeId },
        kid: botKid(gatewayKey.publicKeyB64Url),
        payload: {
          schemaVersion: 1, nodeId, botId, accountId, registrationId, deviceId, leaseId, loginSessionId,
          deviceKeyFingerprint, authEpoch, policyRevision: 1,
          issuedAt: now - 1_000, expiresAt: now + 3_600_000, loginAbsoluteExpiresAt: session.absoluteExpiresAt,
        },
      }, gatewayKey.privateKey);
      return { ok: true, value: { schemaVersion: 1, binding, lease } };
    },
  };

  const publicTransport = createNodePublicWssTransport({
    resolveTestUrl: () => `ws://127.0.0.1:${serverPort}/bot/v1`,
  });

  const store = new BotStore({
    account: accountClient,
    crypto: deviceCrypto,
    publicTransport,
    cache,
    now: () => now,
    heartbeatIntervalMs: 60_000,
    ...(managed ? { spacesReconnectDelaysMs: [0] } : {}),
  });
  store.syncSession();
  store.confirmRegistration({ registrationId, epoch: 1 });
  store.setForeground(true);

  async function seedLegitP3Task({ hostId, msgId, text, dispatch = false, loseMessageResponse = false }) {
    const scope = {
      platformId, nodeId, accountId, botId, spaceId, threadId,
      deviceId, deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
    };
    texts.set(msgId, text);
    ledger.rememberTaskInput(scope, msgId, text);
    const ctx = store.getSnapshot().active?.context;
    assert.ok(ctx, "active Bot context required to seed P3 task");
    const resolved = await store.taskRequest(ctx, "bot/task/resolve", { messageIds: [msgId], hostId });
    const routeId = resolved.routes[0].routeId;
    const built = await store.taskRequest(ctx, "bot/task/context/build", { operationId: `op_b_${msgId}`, routeId, messageIds: [msgId] });
    const prepared = await store.taskRequest(ctx, "bot/task/prepare", {
      operationId: `op_p_${msgId}`, routeId, contextId: built.contextId, actions: ["inspect"],
    });
    await store.taskRequest(ctx, "bot/task/confirm", {
      operationId: `op_c_${msgId}`, taskId: prepared.taskId, previewId: prepared.previewId, digest: prepared.digest, decision: "allow",
    });
    if (dispatch) {
      const prevCall = callImpl;
      if (loseMessageResponse) {
        callImpl = async (command, payload, statusOnly) => {
          if (command.kind === "message" && !statusOnly) {
            counters.sendCalls++;
            throw new Error("simulated network drop after host submit");
          }
          return prevCall(command, payload, statusOnly);
        };
      }
      try {
        await store.taskRequest(ctx, "bot/task/send", { taskId: prepared.taskId });
      } catch (err) {
        if (!loseMessageResponse) throw err;
        // Expected when loseMessageResponse === true (`dsh/result-unknown`).
      } finally {
        callImpl = prevCall;
      }
    }
    return prepared.taskId;
  }

  return {
    dir, nodeId, botId, hostMac, hostWin, spaceId, threadId, ledger, store, counters, botTurns, hostState, texts,
    setCallImpl: fn => { callImpl = fn; },
    rememberInput: (msgId, text) => {
      texts.set(msgId, text);
      ledger.rememberTaskInput({
        platformId, nodeId, accountId, botId, spaceId, threadId,
        deviceId, deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
      }, msgId, text);
    },
    advance: ms => { now += ms; },
    get server() { return server; },
    startServer,
    setConnectOffline: flag => { connectOffline = flag; },
    setLookupImpl: fn => { lookupImpl = fn; },
    seedLegitP3Task,
    revokeHostMac: async () => {
      hostMacEnabled = false;
      currentPolicy = buildPolicy();
      await server.enforcePolicyNow();
    },
    revokeBotGrant: async () => {
      botGrantStatus = "revoked";
      currentPolicy = buildPolicy();
      await server.enforcePolicyNow();
    },
    close: async () => {
      store.setForeground(false);
      store.closeBot();
      if (server) await server.close();
      await managed?.stop();
      ledger.close();
      try { await managed?.afterClose?.(); }
      finally { await removeEngineFixtureDir(dir); }
    },
  };
}

export async function runP4aDemo(scenario = "all") {
  const report = [];
  const run = name => scenario === "all" || scenario === name;

  if (run("empty")) {
    const stack = await createP4aIsolatedStack({ taskWrites: false });
    try {
      await stack.store.openBot(stack.nodeId, stack.botId);
      await waitFor(() => stack.store.getSnapshot().active?.tasks.loaded === true);
      const active = stack.store.getSnapshot().active;
      assert.equal(active.context.tasksView, true);
      assert.equal(active.context.tasksExecute, undefined);
      assert.equal(active.tasks.degradedReason, "write_disabled");
      assert.equal(active.tasks.items.length, 0);
      assert.equal(botTaskSummaryBarView(active.tasks, { revoked: false, hasUnknownTurn: false }).visible, false);
      assert.equal(stack.counters.sendCalls, 0);
      assert.equal(stack.counters.statusLookupCalls, 0);
      report.push({ scenario: "empty", ok: true, detail: "空列表正常显示，主聊天计数条隐藏，写开关默认关闭，0 发送" });
    } finally {
      await stack.close();
    }
  }

  if (run("normal")) {
    const stack = await createP4aIsolatedStack({ taskWrites: true });
    try {
      await stack.store.openBot(stack.nodeId, stack.botId);
      await waitFor(() => stack.store.getSnapshot().active?.connectionState === "connected");
      const macTaskId = await stack.seedLegitP3Task({
        hostId: stack.hostMac,
        msgId: "user:p4a_mac_1",
        text: "  分析 Kingeye 4.5 日志延迟\n```\nselect * from slow_log\n```\n禁止改代码  ",
        dispatch: true,
      });
      const winTaskId = await stack.seedLegitP3Task({
        hostId: stack.hostWin,
        msgId: "user:p4a_win_1",
        text: "审查 5.3 接口兼容性，只读分析",
        dispatch: false,
      });
      // Switch to production-default read-only node (dshTaskWrites: false) over the SAME SQLite ledger!
      stack.store.closeBot();
      await stack.startServer(false);
      stack.counters.discoverCalls = 0;
      stack.counters.sendCalls = 0;
      stack.counters.statusLookupCalls = 0;

      await stack.store.openBot(stack.nodeId, stack.botId);
      await waitFor(() => stack.store.getSnapshot().active?.tasks.items.length === 2);
      const active = stack.store.getSnapshot().active;
      assert.equal(active.tasks.degradedReason, "write_disabled");
      assert.equal(active.tasks.executeSupported, false);
      const bar = botTaskSummaryBarView(active.tasks, { revoked: false, hasUnknownTurn: false });
      assert.equal(bar.visible, true);
      assert.equal(extractTaskHostFilters(active.tasks.items).length, 3);

      // Filter by Mac mini
      await stack.store.setTaskFilters({ hostId: stack.hostMac });
      assert.equal(stack.store.getSnapshot().active.tasks.items.length, 1);
      assert.equal(stack.store.getSnapshot().active.tasks.items[0].taskId, macTaskId);

      // Open detail -> reads task, events, and original evidence
      await stack.store.openTaskDetail(macTaskId);
      const detail = stack.store.getSnapshot().active.tasks.detail;
      assert.equal(detail.task.taskId, macTaskId);
      assert.equal(describeBotTaskState(detail.task.state).label, "执行中");
      assert.equal(detail.evidence.items.length, 1);
      assert.equal(detail.evidence.items[0].text, "  分析 Kingeye 4.5 日志延迟\n```\nselect * from slow_log\n```\n禁止改代码  ");
      assert.equal(describeEvidenceMessage(detail.evidence.items[0], 0).badge, "本人原文");
      assert.ok(detail.events.events.length >= 1);
      assert.deepEqual(buildTaskWorkbenchReceipt(detail.task), {
        hostId: stack.hostMac, hostName: "Mac mini", workspaceName: "日志延迟分析", sessionId: `sess_${macTaskId}`,
      });

      // Return to origin thread & send ordinary chat -> goes to Bot, NOT DSH!
      stack.store.closeTaskDetail();
      assert.equal(stack.store.getSnapshot().active.tasks.detail, null);
      assert.equal(stack.store.getSnapshot().active.activeThreadId, stack.threadId);
      const chatRes = await stack.store.sendMessage("今天天气怎么样？");
      assert.equal(chatRes.ok, true);
      assert.equal(stack.botTurns.length, 1);
      assert.equal(stack.counters.discoverCalls, 0);
      assert.equal(stack.counters.sendCalls, 0);
      assert.equal(stack.counters.statusLookupCalls, 0);
      report.push({
        scenario: "normal",
        ok: true,
        detail: `已从真实 SQLite 读出 2 个任务(${macTaskId}, ${winTaskId})、按电脑筛选、查看详情/原文/事件并回原话题发普通 Bot 消息；零发送/零发现`,
      });
    } finally {
      await stack.close();
    }
  }

  if (run("offline")) {
    const stack = await createP4aIsolatedStack({ taskWrites: true });
    try {
      await stack.store.openBot(stack.nodeId, stack.botId);
      await waitFor(() => stack.store.getSnapshot().active?.connectionState === "connected");
      const taskId = await stack.seedLegitP3Task({
        hostId: stack.hostMac, msgId: "user:p4a_off_1", text: "离线快照验证任务", dispatch: true,
      });
      stack.store.closeBot();
      await stack.startServer(false);
      await stack.store.openBot(stack.nodeId, stack.botId);
      await waitFor(() => stack.store.getSnapshot().active?.tasks.items.length === 1);
      await stack.store.openTaskDetail(taskId);
      stack.counters.sendCalls = 0;
      stack.counters.statusLookupCalls = 0;

      // Simulate disconnect & offline
      stack.setConnectOffline(true);
      await stack.server.close();
      await waitFor(() => stack.store.getSnapshot().active?.connectionState !== "connected");
      await stack.store.reconnectActive();
      const offlineActive = stack.store.getSnapshot().active;
      assert.equal(offlineActive.tasks.degradedReason, "offline");
      assert.equal(offlineActive.tasks.items.length, 1);
      assert.ok(describeTaskDegradedBanner("offline", offlineActive.tasks.syncedAt)?.title.includes("离线"));

      // Reconnect -> safe read-only refresh, ZERO sends!
      stack.setConnectOffline(false);
      await stack.startServer(false);
      await stack.store.reconnectActive();
      await waitFor(() => stack.store.getSnapshot().active?.connectionState === "connected" && stack.store.getSnapshot().active?.tasks.loading === false);
      assert.equal(stack.counters.sendCalls, 0);
      assert.equal(stack.counters.statusLookupCalls, 0);
      report.push({ scenario: "offline", ok: true, detail: "断线保留只读快照与同步时间，重连后仅安全刷新，0 发送 / 0 查证" });
    } finally {
      await stack.close();
    }
  }

  if (run("verifying")) {
    const stack = await createP4aIsolatedStack({ taskWrites: true });
    try {
      await stack.store.openBot(stack.nodeId, stack.botId);
      await waitFor(() => stack.store.getSnapshot().active?.connectionState === "connected");
      const taskId = await stack.seedLegitP3Task({
        hostId: stack.hostMac, msgId: "user:p4a_ver_1", text: "回执丢失核对任务", dispatch: true, loseMessageResponse: true,
      });
      await stack.store.openTaskDetail(taskId);
      const before = stack.store.getSnapshot().active.tasks.detail;
      assert.equal(before.task.state, "verifying");
      assert.equal(before.task.needsVerification, true);
      assert.equal(before.task.verificationReason, "receipt_unknown");
      const cmd = before.task.latestCommand;
      assert.equal(cmd.phase, "unknown");
      assert.equal(canExplicitlyReconcileCommand(before.task, cmd, {
        executeSupported: true, connected: true, offlineReadOnly: false, revoked: false,
      }).allowed, true);

      stack.counters.sendCalls = 0;
      stack.counters.statusLookupCalls = 0;
      stack.setLookupImpl(async (command, requestId) => {
        stack.counters.statusLookupCalls++;
        return { requestId, phase: "completed", sessionId: `sess_${command.taskId}`, turnId: "turn_verified_1", sourceSeq: 33 };
      });
      const receipt = await stack.store.reconcileTaskStatus(taskId, cmd.commandId, cmd.requestId);
      assert.equal(receipt?.phase, "completed");
      assert.equal(receipt?.turnId, "turn_verified_1");
      assert.equal(receipt?.sourceSeq, 33);
      assert.equal(stack.counters.sendCalls, 0);
      assert.equal(stack.counters.statusLookupCalls, 1);
      const after = stack.store.getSnapshot().active.tasks.detail;
      assert.equal(after.task.state, "completed");
      assert.equal(after.task.needsVerification, false);
      report.push({ scenario: "verifying", ok: true, detail: "丢回执显示待核实，显式查证 1 次核实 completed（turnId/sourceSeq 对齐），0 重发" });
    } finally {
      await stack.close();
    }
  }

  if (run("no-permission")) {
    const stack = await createP4aIsolatedStack({ taskWrites: true });
    try {
      await stack.store.openBot(stack.nodeId, stack.botId);
      await waitFor(() => stack.store.getSnapshot().active?.connectionState === "connected");
      const macTaskId = await stack.seedLegitP3Task({
        hostId: stack.hostMac, msgId: "user:p4a_rev_mac", text: "Mac 受控任务", dispatch: false,
      });
      await stack.seedLegitP3Task({
        hostId: stack.hostWin, msgId: "user:p4a_rev_win", text: "Windows 受控任务", dispatch: false,
      });
      await stack.store.refreshTasks();
      assert.equal(stack.store.getSnapshot().active.tasks.items.length, 2);

      // Partial host revocation hides Mac task immediately while keeping Windows task
      await stack.revokeHostMac();
      await stack.store.refreshTasks();
      assert.equal(stack.store.getSnapshot().active.tasks.items.length, 1);
      assert.equal(stack.store.getSnapshot().active.tasks.items[0].target.hostId, stack.hostWin);
      await stack.store.openTaskDetail(macTaskId);
      assert.equal(stack.store.getSnapshot().active.tasks.detail, null);

      // Full Bot grant revocation wipes all controlled task content immediately
      await stack.revokeBotGrant();
      await waitFor(() => stack.store.getSnapshot().active?.connectionState === "revoked");
      const revoked = stack.store.getSnapshot().active;
      assert.equal(revoked.tasks.degradedReason, "revoked");
      assert.equal(revoked.tasks.items.length, 0);
      assert.equal(revoked.tasks.detail, null);
      report.push({ scenario: "no-permission", ok: true, detail: "单机撤权即时隐藏受控任务，全撤权立即清空任务列表与正文" });
    } finally {
      await stack.close();
    }
  }

  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = process.argv.find(a => a.startsWith("--scenario="));
  const scenario = arg ? arg.slice("--scenario=".length) : "all";
  const results = await runP4aDemo(scenario);
  for (const row of results) {
    console.log(`[P4-A ${row.scenario}] OK — ${row.detail}`);
  }
}
