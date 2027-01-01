import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { removeEngineFixtureDir } from "./engine-fixture-cleanup.mjs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { LibSQLStore } from "@mastra/libsql";
import { MCPClient } from "@mastra/mcp";
import { createTool } from "@mastra/core/tools";
import { WebSocket } from "ws";
import { z } from "zod";
import {
  BOT_CAP_BROWSER,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_ACCOUNT_CONNECTORS,
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_CORE,
  BOT_CAP_GITLAB_CONNECTION,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_REPLY_ACTIONS,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_PRIVATE_LEGACY_LIVE,
  BOT_CAP_THREADS,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_GROUPS,
  BOT_CAP_GROUP_SENDER_NAME,
  BOT_CAP_MCP_CONNECTIONS,
  BOT_CAP_MCP_TOOL_DIRECTORY,
  BOT_CAP_SKILLS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_MANAGED_SKILLS_DISPATCH,
  BOT_CAP_MODEL_OPTIONS,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_REASONING,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_SCHEDULES,
  BOT_CAP_SEARCH,
  BOT_CAP_TURN_SOURCES,
  BOT_CAP_TURN_STATUS,
  BOT_DEFAULT_LIMITS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  base64Decode,
  base64Encode,
  botMainThreadId,
  computeBotBindingId,
  encodeBotFrame,
  parseBotServerFrame,
  parseBotModelOptions,
  parseBotGroupRpcResult,
} from "@dsh-mobile/protocol";
import {
  BotAppHandshakeClient,
  createBotRuntimeServer,
  generateBotEd25519KeyPair,
  isPublicUnicastIp,
  nodeSha256Hex,
  nodeVerifyEd25519,
  projectUserBotDescriptor,
  resolveEffectiveQuotas,
  signBotEnvelope,
  validateBotRuntimeConfig,
} from "../lib/index.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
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
    async waitOpen() {
      await openPromise;
    },
    send(frame) {
      ws.send(encodeBotFrame(frame));
    },
    waitForFrame(predicate, timeoutMs = 8_000) {
      const idx = queue.findIndex(predicate);
      if (idx !== -1) {
        return Promise.resolve(queue.splice(idx, 1)[0]);
      }
      if (closed) {
        return Promise.reject(new Error(`WebSocket already closed (${closeInfo?.code})`));
      }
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
    async handshake(appClient, caps = [BOT_CAP_CORE, BOT_CAP_SEARCH]) {
      const offer = appClient.createOffer(caps);
      this.send(offer);
      const challengeOrReject = await this.waitForFrame(
        f => f.t === "bot/challenge" || f.t === "bot/rejected",
      );
      if (challengeOrReject.t === "bot/rejected") return challengeOrReject;
      const appResp = appClient.respondToChallenge(challengeOrReject);
      assert.equal(appResp.ok, true, `App challenge check failed: ${JSON.stringify(appResp)}`);
      this.send(appResp.hello);
      return this.waitForFrame(f => f.t === "bot/accepted" || f.t === "bot/rejected");
    },
    drainQueued() {
      return queue.splice(0);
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
      if (!closed && ws.readyState === WebSocket.OPEN) {
        ws.close();
      } else if (!closed) {
        ws.terminate();
      }
    },
  };
}

function createSlowOrScriptedModel(handler) {
  return {
    specificationVersion: "v2",
    provider: "m1-e2e-mock",
    modelId: "m1-e2e",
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

function createE2eHarness(modelHandler, {
  personal = false, ownerAccountId, defaultQuotas, accountPermissions, botPatch, providers, realModels = false, platformSync, google, cli, mcp, defaultSearch, searchByBot,
  moreBots = [], memory, browserToolsProvider, managedSpaceId, p2, privateChat, connectorNetwork,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-m1-e2e-"));
  const baseNow = Date.now();
  let currentNow = baseNow;

  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_cetus_e2e";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = personal ? "bot_personal_fixture" : "bot_assistant";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;

  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, baseNow);

  const allowedModelIds = botPatch?.allowedModels ?? ["mock/model-a", "mock/model-b"];
  const defaultModelId = botPatch?.defaultModel ?? allowedModelIds[0] ?? null;
  const configModels = allowedModelIds.map(id => ({
    id,
    inputModalities: botPatch?.modelInputModalities?.[id] ?? ["text"],
    ...(botPatch?.modelReasoningEfforts?.[id] ? { reasoningEfforts: botPatch.modelReasoningEfforts[id] } : {}),
  }));
  const defaultPerms = {
    search: true,
    browser: false,
    schedules: true,
    connectors: true,
    ...(accountPermissions ?? {}),
  };
  const effectiveQuotas = { ...DEFAULT_BOT_ACCOUNT_QUOTAS, ...(defaultQuotas ?? {}) };

  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
  const bindingId = computeBotBindingId(
    {
      platformId,
      platformOrigin,
      nodeId,
      botId,
      accountId,
      registrationId,
      deviceId,
      deviceKeyFingerprint: deviceKey.fingerprint,
    },
    nodeSha256Hex,
  );

  const binding = {
    schemaVersion: 1,
    platformId,
    platformOrigin,
    nodeId,
    botId,
    accountId,
    registrationId,
    deviceId,
    deviceKeyFingerprint: deviceKey.fingerprint,
    bindingId,
    transport: "public-wss",
    socketUrl: "wss://bots.example.com/bot/v1",
    tlsSpkiSha256B64: null,
    nodePublicKey: nodeKey.publicKeyB64Url,
    nodeKeyFingerprint: nodeKey.fingerprint,
    definitionRevision: 1,
    grantEpoch: 1,
    leaseId,
    expiresAt: baseNow + 3_600_000,
  };

  const signedLease = signBotEnvelope(
    {
      schemaVersion: 1,
      purpose: "bot-lease",
      issuer: platformId,
      audience: { kind: "bot-node", nodeId },
      kid: botKid(gatewayKey.publicKeyB64Url),
      payload: {
        schemaVersion: 1,
        nodeId,
        botId,
        accountId,
        registrationId,
        deviceId,
        leaseId,
        loginSessionId,
        deviceKeyFingerprint: deviceKey.fingerprint,
        authEpoch,
        policyRevision: 1,
        issuedAt: baseNow - 1_000,
        expiresAt: baseNow + 3_600_000,
        loginAbsoluteExpiresAt: baseNow + 7 * 86_400_000,
      },
    },
    gatewayKey.privateKey,
  );

  let policyRev = 1;
  const makePolicy = (patch = {}) => {
    const rev = policyRev++;
    return signBotEnvelope(
      {
        schemaVersion: 1,
        purpose: "bot-policy",
        issuer: platformId,
        audience: { kind: "bot-node", nodeId },
        kid: botKid(gatewayKey.publicKeyB64Url),
        payload: {
          schemaVersion: 1,
          nodeId,
          policyRevision: rev,
          nodeEpoch: 1,
          nodeStatus: "enabled",
          nodeApproval: "approved",
          issuedAt: baseNow - 1_000,
          expiresAt: baseNow + 3_600_000,
          bots: [
            {
              botId,
              status: "enabled",
              definitionRevision: 1,
              allowedModels: allowedModelIds,
              capabilityPacks: ["core", ...(defaultPerms.search ? ["search"] : []), ...(defaultPerms.browser ? ["browser"] : [])],
            },
            ...moreBots.map(peer => ({ botId: peer.botId, definitionRevision: 1, status: "enabled",
              allowedModels: allowedModelIds, capabilityPacks: ["core"] })),
          ],
          accountPolicies: [
            {
              accountId,
              status: "enabled",
              permissions: defaultPerms,
              allowedModels: allowedModelIds,
              defaultModel: defaultModelId,
              quotas: effectiveQuotas,
              policyRevision: rev,
            },
            ...moreBots.filter(peer => peer.accountId && peer.accountId !== accountId).map(peer => ({
              accountId: peer.accountId, status: "enabled", permissions: defaultPerms, allowedModels: allowedModelIds,
              defaultModel: defaultModelId, quotas: effectiveQuotas, policyRevision: rev,
            })),
          ],
          grants: [
            {
              botId,
              accountId,
              role: "user",
              status: "enabled",
              grantEpoch: 1,
            },
            ...moreBots.map(peer => ({ botId: peer.botId, accountId: peer.accountId ?? accountId, role: "user", status: "enabled", grantEpoch: 1 })),
          ],
          subjectEpochs: [
            {
              nodeId,
              botId,
              accountId,
              registrationId,
              deviceId,
              devicePublicKey: deviceKey.publicKeyB64Url,
              deviceKeyFingerprint: deviceKey.fingerprint,
              authEpoch,
              accountStatus: "active",
              registrationStatus: "enabled",
              registrationApproval: "approved",
            },
            ...moreBots.map(peer => ({ nodeId, botId: peer.botId, accountId: peer.accountId ?? accountId,
              registrationId, deviceId, devicePublicKey: deviceKey.publicKeyB64Url, deviceKeyFingerprint: deviceKey.fingerprint,
              authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved" })),
          ],
          revokedLoginSessions: [],
          ...patch,
        },
      },
      gatewayKey.privateKey,
    );
  };

  const model = createSlowOrScriptedModel(modelHandler);
  const getTime = () => ({
    now: currentNow,
    lastTrustedNow: baseNow,
    trusted: true,
  });

  const runtime = createBotRuntimeServer({
    config: {
      ...(p2 ? { p2 } : {}),
      ...(privateChat ? { privateChat: { accountIds: [accountId], ...privateChat } } : {}),
      ...(connectorNetwork ? { gitlab: { enabled: true } } : {}),
      nodeId,
      platformId,
      platformOrigin,
      dataDir: dir,
      listenHost: "127.0.0.1",
      listenPort: 0,
      systemPrompt: "Helpful assistant",
      ...(providers === undefined ? {} : { providers }),
      models: configModels,
      ...(memory ? { memory } : {}),
      ...(managedSpaceId ? { skills: { managedSpaces: [{ accountId, botId, spaceId: managedSpaceId, resources: [] }] } } : {}),
      ...(browserToolsProvider ? { browser: { enabled: true } } : {}),
    },
    nodeKeyPair: nodeKey,
    getTime,
    platformSync,
    ...(connectorNetwork ? { connectorEncryptionKey: randomBytes(32), connectorNetwork } : {}),
    google,
    cli,
    mcp,
    defaultSearch,
    searchByBot,
    browserToolsProvider,
    ...(realModels ? {} : { modelResolver: () => model }),
    accessCheckIntervalMs: 100,
    schedulerTickIntervalMs: 500,
  });

  for (const entry of [{ botId, accountId: ownerAccountId ?? accountId,
    name: personal ? "Private fixture" : "E2E Assistant", avatar: personal ? "whale:blue" : null }, ...moreBots]) {
    const command = {
      schemaVersion: 1, platformId, nodeId, botId: entry.botId, ownerAccountId: entry.accountId ?? accountId,
      operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1,
      issuedAt: baseNow, expiresAt: baseNow + 60_000,
      change: { type: "upsert", displayName: entry.name, avatar: entry.avatar ?? null },
    };
    const definition = runtime.ledger.beginPersonalOperation(command, "fixture");
    runtime.engine.loadPersonalBot(definition);
    const descriptor = projectUserBotDescriptor(definition, allowedModelIds, ["core", "search"]);
    runtime.ledger.finishPersonalOperation({
      operationId: command.operationId, botId: command.botId, revision: 1, status: "applied", descriptor, error: null,
    });
  }
  runtime.ledger.advanceTrustedClock(baseNow, baseNow);
  runtime.ledger.saveTrustState(keyset, baseNow);
  runtime.admission.applySignedPolicy(makePolicy());

  const makeAppClient = (peer) => {
    if (!peer) return new BotAppHandshakeClient({ binding, lease: signedLease, deviceKeyPair: deviceKey, time: getTime });
    const coords = { ...binding, botId: peer.botId, accountId: peer.accountId ?? accountId };
    const peerBinding = { ...coords, bindingId: computeBotBindingId(coords, nodeSha256Hex) };
    const { signature: _signature, ...unsigned } = signedLease;
    const peerLease = signBotEnvelope({ ...unsigned, payload: {
      ...signedLease.payload, botId: peer.botId, accountId: peer.accountId ?? accountId,
    } }, gatewayKey.privateKey);
    return new BotAppHandshakeClient({ binding: peerBinding, lease: peerLease, deviceKeyPair: deviceKey, time: getTime });
  };

  return {
    dir,
    runtime,
    botId,
    accountId,
    signedLease,
    makePolicy,
    makeAppClient,
    advanceNow: ms => {
      currentNow += ms;
    },
    async cleanup() {
      await runtime.stop();
      await removeEngineFixtureDir(dir);
    },
  };
}

const privateCaps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL];
async function privateClient(t, url, fx, caps = privateCaps) {
  const client = createWsTestClient(url);
  t.after(() => client.close());
  await client.waitOpen();
  const accepted = await client.handshake(fx.makeAppClient(), caps);
  assert.equal(accepted.t, "bot/accepted", JSON.stringify(accepted));
  return Object.assign(client, { context: accepted.context });
}

function privateModel(handler) {
  let calls = 0;
  return (controller, options) => {
    const call = handler(++calls, options);
    controller.enqueue({ type: "stream-start", warnings: [] });
    if (call) {
      controller.enqueue({ type: "tool-call", toolCallId: `private_${calls}`, toolName: call.name,
        input: JSON.stringify(call.args), providerExecuted: false });
    } else {
      controller.enqueue({ type: "text-start", id: "reply" });
      controller.enqueue({ type: "text-delta", id: "reply", delta: "fixture answer" });
      controller.enqueue({ type: "text-end", id: "reply" });
    }
    controller.enqueue({ type: "finish", finishReason: call ? "tool-calls" : "stop",
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
  };
}

function privateDecision(card, decision) {
  const { confirmId, turnId, toolCallId, argsDigest, revision, source } = card;
  return { schemaVersion: 1, threadId: source.threadId, confirmId, turnId, toolCallId, argsDigest,
    expectedRevision: revision, operationId: `op_${b64urlEncode(randomBytes(16))}`, decision };
}

test("private rollout is fail-closed for unlisted accounts, malformed options and partial negotiation", async t => {
  const fx = createE2eHarness(privateModel(() => {}), { privateChat: { accountIds: [], records: true, approval: true } });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const denied = await privateClient(t, url, fx);
  assert.equal(denied.context.privateRecords, undefined);
  assert.equal(denied.context.privateApproval, undefined);
  assert.equal((await denied.rpc("bot/private/records", { schemaVersion: 1, threadId: botMainThreadId(fx.botId, fx.accountId),
    filter: "all" })).error.code, "capability/unavailable");
  for (const patch of [{ records: false, approval: true }, { approval: false, detachedGitlab: true }, { accountIds: ["invalid"] },
    { accountIds: [fx.accountId, fx.accountId] }, { unknown: true }]) {
    assert.throws(() => validateBotRuntimeConfig({ ...fx.runtime.config,
      privateChat: { records: true, accountIds: [fx.accountId], ...patch } }), { code: "protocol/args-invalid" });
  }
});

for (const origin of ["old", "records", "approval"]) test(`R6 ${origin} turn keeps its original confirmation route across clients`, async t => {
  const fx = createE2eHarness(privateModel(call => call === 1 && { name: "bot_schedule_create",
    args: { name: "daily", cron: "0 8 * * *", prompt: "Daily digest" } }), { privateChat: { records: true, approval: true } });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const modern = origin === "approval";
  const sender = await privateClient(t, url, fx, [...privateCaps.slice(0, modern ? 4 : origin === "records" ? 3 : 2), BOT_CAP_SCHEDULES]);
  const threadId = botMainThreadId(fx.botId, fx.accountId);
  assert.ok((await sender.rpc("bot/turn/send", { requestId: "mixed_turn", text: "Create a daily schedule" })).ok);
  const { confirmation } = await sender.waitForFrame(f => f.t === "bot/confirm/request");
  assert.equal(Object.hasOwn(confirmation, "legacyLive"), false);
  const listener = await privateClient(t, url, fx, modern ? [BOT_CAP_CORE, BOT_CAP_THREADS] : [...privateCaps, BOT_CAP_PRIVATE_LEGACY_LIVE]);
  const { turnId, confirmId, argsDigest, toolCallId } = confirmation;
  const previous = await privateClient(t, url, fx, privateCaps);
  assert.deepEqual(previous.context.pendingConfirmations, [confirmation]);
  assert.deepEqual((await previous.rpc("bot/turn/subscribe", { threadId, turnId })).value.pendingConfirmations, [confirmation]);
  const sub = await listener.rpc("bot/turn/subscribe", { threadId, turnId, afterSeq: 0 });
  const replay = await listener.waitForFrame(f => f.t === "bot/confirm/request");
  for (const item of [sub.value.pendingConfirmations[0], replay.confirmation, listener.context.pendingConfirmations[0]]) {
    assert.deepEqual(item, modern ? confirmation : { ...confirmation, legacyLive: true });
  }
  const full = modern ? sender : listener;
  const { cards } = (await full.rpc("bot/private/records", { schemaVersion: 1, threadId, filter: "pending" })).value;
  assert.equal(cards.length, modern ? 1 : 0);
  if (modern) {
    const missing = t.mock.method(fx.runtime.ledger.privateRecords, "card", () => undefined);
    const approve = await listener.rpc("bot/confirm/respond", { turnId, confirmId, argsDigest, toolCallId, decision: { approved: true } });
    assert.equal(approve.error?.code, "confirm/not-found");
    assert.equal((await sender.rpc("bot/private/decide", privateDecision(cards[0], { approved: true, grantScope: "once" }))).ok, false);
    missing.mock.restore();
  }
  const reject = listener.rpc("bot/confirm/respond", { turnId, confirmId, argsDigest, toolCallId, decision: { approved: false } });
  if (modern) {
    const results = await Promise.all([reject, sender.rpc("bot/private/decide", privateDecision(cards[0], { approved: true, grantScope: "once" }))]);
    // A losing private request can return the existing decision for reconciliation.
    assert.equal(Number(results[0].ok) + Number(results[1].value?.card.decision === "approved"), 1);
  } else assert.ok((await reject).ok);
  const closed = await sender.waitForFrame(f => f.t === "bot/confirm/closed");
  await sender.waitForFrame(f => f.t === "bot/turn/terminal");
  if (!modern) assert.equal(closed.reason, "declined");
  assert.equal((await sender.rpc("bot/schedule/list", {})).value.schedules.length, closed.reason === "approved" ? 1 : 0);
});

test("private records and live approvals respect negotiation, topic, card revision and the original waiter", async t => {
  const fx = createE2eHarness(privateModel(call => call === 1 && { name: "bot_schedule_create",
    args: { name: "daily", cron: "0 8 * * *", prompt: "Daily digest" } }),
  { privateChat: { records: true, approval: true } });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const full = await privateClient(t, url, fx, [...privateCaps, BOT_CAP_SCHEDULES]);
  const old = await privateClient(t, url, fx, [BOT_CAP_CORE, BOT_CAP_THREADS]);
  const reader = await privateClient(t, url, fx, [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS]);
  const topic = { schemaVersion: 1, threadId: botMainThreadId(fx.botId, fx.accountId) };
  const pending = { ...topic, filter: "pending" };
  assert.equal(full.context.privateApproval, true);
  assert.equal(reader.context.privateApproval, undefined);
  assert.equal((await old.rpc("bot/private/records", { ...topic, filter: "all" })).error.code, "capability/unavailable");
  assert.equal((await reader.rpc("bot/private/records", pending)).error.code, "capability/unavailable");
  const other = (await full.rpc("bot/thread/create", { title: "another" })).value.thread.threadId;
  const turn = await full.rpc("bot/turn/send", { requestId: "live_schedule", text: "Create a daily schedule" });
  assert.ok(turn.ok, JSON.stringify(turn));
  const original = await full.waitForFrame(f => f.t === "bot/confirm/request");
  const list = await full.rpc("bot/private/records", pending);
  assert.equal(list.value?.cards.length, 1, JSON.stringify(list));
  const [card] = list.value.cards;
  assert.equal(card.mode, "live");
  assert.equal(card.confirmId, original.confirmation.confirmId);
  const key = { ...topic, confirmId: card.confirmId };
  assert.equal((await full.rpc("bot/private/card", { ...key, threadId: other })).ok, false);
  const readOnly = (await reader.rpc("bot/private/records", { ...topic, filter: "all" })).value;
  assert.deepEqual(readOnly.cards, []);
  assert.equal(readOnly.operations[0]?.steps[0]?.toolCallId, card.toolCallId);
  assert.ok(!JSON.stringify(readOnly).includes(card.confirmId));
  assert.equal((await reader.rpc("bot/private/card", key)).error.code, "capability/unavailable");
  assert.equal((await full.rpc("bot/turn/cancel", { threadId: other, turnId: card.turnId })).ok, false);
  assert.equal((await full.rpc("bot/turn/cancel", { turnId: card.turnId })).ok, false);
  const args = privateDecision(card, { approved: false });
  assert.equal((await full.rpc("bot/private/decide", { ...args, expectedRevision: card.revision + 1 })).error.code, "private/stale");
  const answer = await full.rpc("bot/private/decide", args);
  assert.equal(answer.value?.card.decision, "declined", JSON.stringify(answer));
  await full.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === card.turnId);
  assert.equal((await full.rpc("bot/turn/cancel", { threadId: topic.threadId, turnId: card.turnId })).ok, false);
  assert.deepEqual((await full.rpc("bot/private/records", pending)).value.cards, []);
  assert.equal((await full.rpc("bot/schedule/list", {})).value.schedules.length, 0);
  assert.ok(!old.drainQueued().some(f => f.t === "bot/private/changed"));
  assert.ok(!reader.drainQueued().some(f => f.t === "bot/private/changed" && f.kind === "card"));
});

test("private retryRead consumes one failed public search, never replays the prompt or invokes the model", async t => {
  let modelCalls = 0;
  const queries = [];
  const fx = createE2eHarness(privateModel(call => {
    modelCalls++;
    if (call === 1) return { name: "bot_web_search", args: { query: "Quartz report" } };
  }), { privateChat: { records: true, approval: false }, defaultSearch: { backend: async ({ query }) => {
    queries.push(query);
    if (queries.length === 1) throw new Error("unavailable");
    return [{ title: "Quartz", url: "https://example.com/report", snippet: "Recovered" }];
  } } });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const client = await privateClient(t, url, fx, [...privateCaps, BOT_CAP_SEARCH]);
  assert.equal(client.context.privateApproval, undefined);
  await runTurn(client, "first_read");
  const topic = { schemaVersion: 1, threadId: botMainThreadId(fx.botId, fx.accountId) };
  const list = await client.rpc("bot/private/records", { ...topic, filter: "all" });
  assert.equal(list.value?.operations.length, 1, JSON.stringify(list));
  const [op] = list.value.operations;
  const [step] = op.steps;
  assert.equal(step.retryable, true, JSON.stringify(op));
  const retry = { ...topic, requestId: "second_read", expectedRevision: step.revision, operationId: op.operationId,
    toolCallId: step.toolCallId };
  assert.equal((await client.rpc("bot/private/retryRead", { ...retry, expectedRevision: step.revision + 1 })).error.code, "private/stale");
  const result = await client.rpc("bot/private/retryRead", retry);
  assert.ok(result.ok, JSON.stringify(result));
  const completed = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === result.value.turnId);
  assert.equal(completed.status, "completed", JSON.stringify(completed));
  assert.match(completed.text, /Recovered/);
  assert.deepEqual((await client.rpc("bot/private/retryRead", retry)).value, result.value);
  assert.equal((await client.rpc("bot/private/retryRead", { ...retry, requestId: "third_read" })).error.code, "private/stale");
  assert.equal(modelCalls, 2);
  assert.deepEqual(queries, ["Quartz report", "Quartz report"]);
});

test("reply actions: signed sessions consume a single group, recover a read and preview without writing", async t => {
  let writes = 0, reads = 0, modelCalls = 0, canWrite = false;
  const server = await startTestHttpServer((req, res) => {
    const respond = data => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.method !== "GET") writes++;
    if (req.url === "/api/v4/user") return respond({ id: 2, username: "fixture", state: "active" });
    if (req.url === "/api/v4/personal_access_tokens/self") return respond({ active: true, revoked: false, user_id: 2, scopes: ["api"] });
    if (req.url.startsWith("/api/graphql")) return respond({ data: { project: { issue: {
      id: "gid://gitlab/Issue/42", userPermissions: { createNote: canWrite } } } } });
    if (req.url === "/api/v4/projects/9") return respond({ id: 9, path_with_namespace: "fixture/project", archived: false,
      visibility: "private", issues_access_level: "enabled" });
    if (req.url === "/api/v4/projects/9/issues/4") {
      reads++;
      return respond({ id: 42, project_id: 9, iid: 4, title: "Mobile reader", state: "opened", description: "Keep the cursor",
        confidential: false, updated_at: "2026-12-01T09:00:00Z" });
    }
    res.writeHead(404); res.end();
  });
  t.after(() => server.close());
  const fx = createE2eHarness(privateModel(() => { modelCalls++; }), {
    privateChat: { records: true, approval: true, detachedGitlab: true, replyActions: true },
    connectorNetwork: {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: (url, opts, cb) => httpRequest({ hostname: "127.0.0.1", port: server.port, path: url.pathname + url.search,
        method: opts.method, headers: opts.headers, signal: opts.signal }, cb),
    },
  });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const caps = [...privateCaps, BOT_CAP_GITLAB_CONNECTION, BOT_CAP_REPLY_ACTIONS];
  const first = await privateClient(t, url, fx, caps);
  assert.equal(first.context.replyActions, true);
  const topic = { schemaVersion: 1, threadId: botMainThreadId(fx.botId, fx.accountId) };
  let generation = 0;
  const list = async (client = first, extra = {}) => {
    const page = await client.rpc("bot/action/list", { ...topic, displayGeneration: ++generation, ...extra });
    assert.ok(page.ok, JSON.stringify(page));
    return page.value.items;
  };
  const invoke = (client, item, requestId, extra = {}) => client.rpc("bot/action/invoke", { ...topic, requestId,
    actionId: item.actionId, setRevision: item.setRevision, sourceMessageId: item.source.sourceMessageId, ...extra });
  const terminal = async (client, response) => {
    assert.ok(response.ok, JSON.stringify(response));
    const frame = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === response.value.turnId);
    assert.equal(frame.status, "completed", JSON.stringify(frame));
    return frame.assistantMessageId;
  };
  const old = await privateClient(t, url, fx, privateCaps);
  assert.equal((await old.rpc("bot/action/list", { ...topic, displayGeneration: 1 })).error.code, "capability/unavailable");
  const connected = await first.rpc("bot/gitlab/connection", { action: "connect",
    baseUrl: "https://gitlab.example.com", accessToken: "local-fixture-token" });
  assert.ok(connected.ok, JSON.stringify(connected));
  const second = await privateClient(t, url, fx, caps.filter(c => c !== BOT_CAP_PRIVATE_APPROVAL));
  await runTurn(first, "ordinary_chat");
  assert.deepEqual(await list(), []);
  fx.advanceNow(1000);
  const sourceMessageId = await terminal(first, await first.rpc("bot/turn/send", { requestId: "ask_issue", text: "查询 GitLab 9#4" }));
  const [expired] = await list();
  assert.equal(expired?.kind, "query");
  assert.equal(expired.source.sourceMessageId, sourceMessageId);
  assert.deepEqual(await list(first, { sourceMessageId: "retire" }), []);
  assert.equal((await invoke(first, expired, "old_generation")).ok, false);
  const [query] = await list();
  const [other] = await list(second);
  assert.equal((await invoke(second, query, "wrong_connection")).ok, false);
  assert.equal((await invoke(first, query, "wrong_message", { sourceMessageId: "msg_other" })).ok, false);
  const result = await invoke(first, query, "read_issue");
  const message = await terminal(first, result);
  assert.equal((await invoke(second, other, "second_claim")).ok, false);
  assert.deepEqual((await invoke(first, query, "read_issue")).value, result.value);
  assert.equal((await invoke(first, other, "read_issue")).error.code, "private/conflict");
  const reconnected = await privateClient(t, url, fx, caps);
  const lookup = await reconnected.rpc("bot/private/lookup", { ...topic, namespace: "action", requestId: "read_issue" });
  assert.deepEqual(lookup.value?.ref?.value, result.value);
  assert.equal(reads, 1);
  const choices = await list();
  assert.deepEqual(choices.map(a => a.kind), ["brief", "plan"]);
  assert.equal(choices[0].source.sourceMessageId, message);
  assert.deepEqual((await invoke(first, query, "read_issue")).value, result.value);
  await terminal(first, await invoke(first, choices[0], "brief_issue"));
  assert.equal((await invoke(first, choices[1], "same_group")).ok, false);
  assert.deepEqual(await list(), []);
  canWrite = true;
  assert.deepEqual(await list(second), []);
  const [save] = await list();
  assert.equal(save?.kind, "save");
  const [preview, racing] = await Promise.all([invoke(first, save, "preview_issue"), invoke(first, save, "preview_issue")]);
  assert.deepEqual(racing.value, preview.value);
  assert.equal(preview.value?.kind, "approval", JSON.stringify(preview));
  assert.deepEqual((await invoke(first, save, "preview_issue")).value, preview.value);
  const page = await first.rpc("bot/private/card", { ...topic, confirmId: preview.value.confirmId });
  assert.equal(page.value?.card.needsSecondCheck, true);
  assert.ok(page.value.details.some(row => row.value.includes("Keep the cursor")));
  assert.equal(writes, 0);
  assert.equal(modelCalls, 2);
  const history = (await first.rpc("bot/history", { limit: 20 })).value.items;
  assert.equal(history.filter(row => row.role === "user").length, 2);
  fx.advanceNow(2000);
  await runTurn(first, "follow_up_card");
  const [locate] = await list();
  assert.equal(locate?.kind, "locateApproval");
  assert.equal((await invoke(first, locate, "locate_card")).value?.ref, preview.value.confirmId);
  const declined = await first.rpc("bot/private/decide", privateDecision(page.value.card, { approved: false }));
  assert.equal(declined.value?.card.decision, "declined");
  assert.equal(writes, 0);
});

async function replyRevisionFixture(t, maxDailyTurns = 100) {
  const state = { path: "fixture/project", visibility: "private", access: "enabled", confidential: false,
    author: 2, createNote: true, scopes: ["api"], reads: 0, writes: 0 };
  const server = await startTestHttpServer((req, res) => {
    const send = value => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.method !== "GET") { state.writes++; return res.writeHead(403).end(); }
    if (req.url === "/api/v4/user") return send({ id: state.author, username: "fixture", state: "active" });
    if (req.url === "/api/v4/personal_access_tokens/self") return send({ active: true, revoked: false, user_id: state.author, scopes: state.scopes });
    if (req.url.startsWith("/api/graphql")) {
      const snapshot = { data: { project: { issue: {
        id: "gid://gitlab/Issue/42", userPermissions: { createNote: state.createNote } } } } };
      if (state.holdPermission) return state.holdPermission(() => send(snapshot));
      return send(snapshot);
    }
    if (req.url === "/api/v4/projects/9") return send({ id: 9, path_with_namespace: state.path, visibility: state.visibility,
      archived: false, issues_access_level: state.access });
    if (req.url === "/api/v4/projects/9/issues/4") {
      state.reads++;
      return send({ id: 42, project_id: 9, iid: 4, title: "Reader", state: "opened", confidential: state.confidential,
        updated_at: "2026-12-01T09:00:00Z" });
    }
    res.writeHead(404).end();
  });
  t.after(() => server.close());
  const fx = createE2eHarness(privateModel(() => {}), { defaultQuotas: { maxDailyTurns },
    privateChat: { records: true, approval: true, detachedGitlab: true, replyActions: true },
    connectorNetwork: { resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: (url, opts, cb) => httpRequest({ hostname: "127.0.0.1", port: server.port, path: url.pathname + url.search,
        method: opts.method, headers: opts.headers, signal: opts.signal }, cb) } });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const connect = () => privateClient(t, url, fx, [...privateCaps, BOT_CAP_TURN_STATUS, BOT_CAP_GITLAB_CONNECTION, BOT_CAP_REPLY_ACTIONS]);
  const client = await connect();
  assert.ok((await client.rpc("bot/gitlab/connection", { action: "connect", baseUrl: "https://gitlab.example.com", accessToken: "fixture-only" })).ok);
  const topic = { schemaVersion: 1, threadId: botMainThreadId(fx.botId, fx.accountId) };
  let generation = 0;
  const pick = async kind => {
    const page = await client.rpc("bot/action/list", { ...topic, displayGeneration: ++generation });
    assert.ok(page.ok, JSON.stringify(page));
    return page.value.items.find(row => row.kind === kind);
  };
  const invoke = (item, requestId, peer = client) => peer.rpc("bot/action/invoke", { ...topic, requestId,
    actionId: item.actionId, setRevision: item.setRevision, sourceMessageId: item.source.sourceMessageId });
  const finish = async response => {
    assert.ok(response.ok, JSON.stringify(response));
    const end = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === response.value.turnId);
    assert.equal(end.status, "completed", JSON.stringify(end));
  };
  await finish(await client.rpc("bot/turn/send", { requestId: "question", text: "查询 GitLab 9#4" }));
  return { client, connect, topic, pick, invoke, finish, state };
}

test("reply actions: quota exhausted after issue, lost refusal and concurrent replay never acknowledge a missing turn", async t => {
  const { client, connect, topic, pick, invoke, state } = await replyRevisionFixture(t, 2);
  const query = await pick("query");
  const other = (await client.rpc("bot/thread/create", { title: "Other" })).value.thread.threadId;
  const sent = await client.rpc("bot/turn/send", { threadId: other, requestId: "last", text: "hello" });
  await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sent.value.turnId);
  const requestId = "quota";
  const replies = await Promise.all([invoke(query, requestId), invoke(query, requestId)]);
  assert.ok(replies.some(r => r.error?.code === "turn/quota-exceeded"), JSON.stringify(replies));
  assert.ok(replies.every(r => !r.ok));
  const peer = await connect();
  const lookup = await peer.rpc("bot/private/lookup", { ...topic, namespace: "action", requestId });
  assert.equal(lookup.error?.code, "turn/quota-exceeded");
  assert.equal((await invoke(query, requestId, peer)).error?.code, "turn/quota-exceeded");
  assert.equal((await peer.rpc("bot/turn/status", { threadId: topic.threadId, requestId })).value.turnId, undefined);
  assert.equal(state.reads, 0);
  assert.equal(state.writes, 0);
});

for (const mode of ["changed", "restored", "sameSlow", "sameFast", "oldDenial", "ordered"]) {
  test(`reply actions: overlapping first save checks without previous IDs · ${mode}`, { timeout: 10000 }, async t => {
    const { client, connect, topic, pick, invoke, finish, state } = await replyRevisionFixture(t);
    await finish(await invoke(await pick("query"), "first_read"));
    await finish(await invoke(await pick("plan"), "first_plan"));
    const a = await connect(), b = await connect();
    const list = (peer, displayGeneration = 1) => peer.rpc("bot/action/list", { ...topic, displayGeneration });
    const save = response => response.value?.items.find(item => item.kind === "save");
    const hold = () => {
      const gate = Promise.withResolvers();
      state.holdPermission = send => { delete state.holdPermission; gate.resolve(send); };
      return gate.promise;
    };
    const same = mode === "sameSlow" || mode === "sameFast";
    state.createNote = mode !== "oldDenial";
    const heldA = hold();
    const first = list(a);
    const releaseA = await heldA;
    state.createNote = true;
    if (!same && mode !== "oldDenial") state.visibility = "public";
    const heldB = mode === "ordered" ? hold() : undefined;
    const second = list(b);
    if (heldB) {
      const releaseB = await heldB;
      releaseA();
      assert.ok(save(await first));
      releaseB();
    } else {
      await second;
      releaseA();
    }
    const earlier = await first, fresh = save(await second);
    assert.ok(fresh);
    if (same) {
      assert.ok(save(earlier));
      assert.notEqual(save(earlier).actionId, fresh.actionId);
    } else if (!heldB) {
      assert.equal(earlier.error?.code, "private/stale");
      assert.equal(save(earlier), undefined);
    }
    const cards = async () => (await client.rpc("bot/private/records", { ...topic, filter: "pending" })).value.cards;
    let selected = mode === "sameSlow" ? save(earlier) : fresh;
    if (mode === "restored") {
      state.visibility = "private";
      assert.equal((await invoke(fresh, "changed_again", b)).error?.code, "private/stale");
      selected = save(await list(b, 2));
      assert.notEqual(selected.actionId, fresh.actionId);
    }
    assert.deepEqual(await cards(), []);
    const click = () => invoke(selected, "preview_once", mode === "sameSlow" ? a : b);
    const result = await click();
    assert.equal(result.value?.kind, "approval");
    assert.deepEqual((await click()).value, result.value);
    assert.deepEqual((await cards()).map(card => [card.confirmId, card.decision]), [[result.value.confirmId, "pending"]]);
    assert.equal(state.writes, 0);
  });
}

for (const [field, changed] of [["createNote", false], ["visibility", "public"]]) {
  test(`reply actions: ${field} change retires peer IDs, notifies peers and fences an older list`, async t => {
    const { client, connect, topic, pick, invoke, finish, state } = await replyRevisionFixture(t);
    await finish(await invoke(await pick("query"), "query_peer"));
    await finish(await invoke(await pick("plan"), "plan_peer"));
    const a = await pick("save");
    const peer = await connect();
    const list = (c, displayGeneration) => c.rpc("bot/action/list", { ...topic, displayGeneration });
    const b = (await list(peer, 1)).value.items.find(i => i.kind === "save");
    assert.notEqual(a.actionId, b.actionId);
    const slow = await connect();
    const held = Promise.withResolvers();
    state.holdPermission = send => { delete state.holdPermission; held.resolve(send); };
    const late = list(slow, 1);
    const release = await held.promise;
    const original = state[field];
    state[field] = changed;
    const refused = await invoke(a, "invalid_a");
    state[field] = original;
    release();
    assert.equal(refused.error?.code, "private/stale");
    assert.equal((await late).error?.code, "private/stale");
    const notice = await peer.waitForFrame(f => f.t === "bot/private/changed" && f.kind === "action" && f.revision === b.setRevision);
    assert.equal(notice.threadId, topic.threadId);
    assert.equal(notice.id, "retire");
    assert.equal((await invoke(b, "invalid_b", peer)).error?.code, "private/stale");
    const lookup = async (c, requestId) => (await c.rpc("bot/private/lookup", { ...topic, namespace: "action", requestId })).value;
    assert.equal((await lookup(client, "invalid_a")).state, "unknown");
    assert.equal((await lookup(peer, "invalid_b")).state, "unknown");
    const cards = async () => (await client.rpc("bot/private/records", { ...topic, filter: "pending" })).value.cards;
    assert.deepEqual(await cards(), []);
    const fresh = (await list(peer, 2)).value.items.find(i => i.kind === "save");
    assert.notEqual(fresh.actionId, b.actionId);
    assert.equal((await invoke(a, "again_a")).error?.code, "private/stale");
    const accepted = await invoke(fresh, "restored", peer);
    assert.equal(accepted.value.kind, "approval");
    assert.deepEqual((await lookup(peer, "restored")).ref.value, accepted.value);
    assert.deepEqual((await invoke(fresh, "restored", peer)).value, accepted.value);
    assert.equal((await cards()).length, 1);
    assert.equal(state.writes, 0);
  });
}

test("reply actions: a new visibility snapshot survives delayed clicks from the previous display", async t => {
  const { connect, topic, pick, invoke, finish, state } = await replyRevisionFixture(t);
  await finish(await invoke(await pick("query"), "query_old"));
  await finish(await invoke(await pick("brief"), "brief_old"));
  const old = await pick("save");
  const peer = await connect();
  const held = Promise.withResolvers();
  state.holdPermission = send => { delete state.holdPermission; held.resolve(send); };
  const late = invoke(old, "old_click");
  const release = await held.promise;
  state.visibility = "public";
  const next = await peer.rpc("bot/action/list", { ...topic, displayGeneration: 1 });
  release();
  assert.equal((await late).error?.code, "private/stale");
  const fresh = next.value.items.find(i => i.kind === "save");
  assert.equal((await invoke(fresh, "new_click", peer)).value.kind, "approval");
  assert.equal(state.writes, 0);
});

test("reply actions: every verified save target field and comment permission is bound before preview", async t => {
  const { client, topic, pick, invoke, finish, state } = await replyRevisionFixture(t);
  await finish(await invoke(await pick("query"), "read"));
  await finish(await invoke(await pick("brief"), "brief"));
  for (const [key, value] of Object.entries({ path: "moved/project", visibility: "public", access: "private",
    confidential: true, author: 7, createNote: false, scopes: ["read_api"] })) {
    const old = await pick("save");
    const previous = state[key];
    state[key] = value;
    const refused = await invoke(old, `stale_${key}`);
    assert.equal(refused.error?.code, "private/stale", `${key} ${JSON.stringify(refused)}`);
    assert.deepEqual((await client.rpc("bot/private/records", { ...topic, filter: "pending" })).value.cards, []);
    assert.equal(state.writes, 0);
    state[key] = previous;
    assert.equal((await invoke(old, `restored_${key}`)).error?.code, "private/stale");
    state[key] = value;
    const fresh = await pick("save");
    if (key === "createNote" || key === "scopes") assert.equal(fresh, undefined);
    else assert.notEqual(fresh.actionId, old.actionId);
    state[key] = previous;
  }
  assert.equal((await invoke(await pick("save"), "fresh")).value.kind, "approval");
  assert.equal(state.writes, 0);
});

test("private detached GitLab approvals release the turn, converge across devices and never repeat a write", async t => {
  const posts = [];
  const pushes = [];
  let readBack = false;
  const body = "This exact comment belongs only in the details.";
  const server = await startTestHttpServer((req, res) => {
    const respond = data => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.url === "/api/v4/user") return respond({ id: 2, username: "fixture", state: "active" });
    if (req.url === "/api/v4/projects/9") return respond({ id: 9, path_with_namespace: "fixture/project", archived: false,
      visibility: "private", issues_access_level: "enabled" });
    if (req.url === "/api/v4/projects/9/issues/4") return respond({ id: 42, project_id: 9, iid: 4,
      confidential: false, updated_at: "2026-12-01T09:00:00Z" });
    if (req.url === "/api/v4/projects/9/issues/4/notes" && req.method === "POST") {
      const chunks = [];
      req.on("data", bytes => chunks.push(bytes));
      req.on("end", () => { posts.push(JSON.parse(Buffer.concat(chunks).toString())); respond({ id: 88 }); });
      return;
    }
    if (readBack && req.url === "/api/v4/projects/9/issues/4/notes/88") return respond({ id: 88, project_id: 9,
      noteable_type: "Issue", noteable_id: 42, noteable_iid: 4, system: false, internal: false, author: { id: 2 }, body });
    res.writeHead(503); res.end();
  });
  t.after(() => server.close());
  const fx = createE2eHarness(privateModel(call => (call <= 3 || call === 7) && { name: "bot_gitlab_write",
    args: { request: { action: "comment_issue", projectId: 9, iid: 4, body } } }), {
    privateChat: { records: true, approval: true, detachedGitlab: true },
    platformSync: { enabled: true, autoStart: false },
    connectorNetwork: {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: (url, opts, cb) => httpRequest({ hostname: "127.0.0.1", port: server.port, path: url.pathname,
        method: opts.method, headers: opts.headers, signal: opts.signal }, cb),
    },
  });
  t.after(() => fx.cleanup());
  t.mock.method(fx.runtime.platformSync, "publishPushEvent", async req => {
    pushes.push(req);
    if (pushes.length === 1) throw new Error("simulated missing acknowledgement");
    return { schemaVersion: 1, eventId: req.eventId, state: req.action === "publish" ? "recorded" : "revoked" };
  });
  const { url } = await fx.runtime.start();
  const caps = [...privateCaps, BOT_CAP_GITLAB_CONNECTION];
  const first = await privateClient(t, url, fx, caps);
  const connected = await first.rpc("bot/gitlab/connection", { action: "connect",
    baseUrl: "https://gitlab.example.com", accessToken: "local-fixture-token" });
  assert.ok(connected.ok, JSON.stringify(connected));
  const second = await privateClient(t, url, fx, caps);
  const topic = { schemaVersion: 1, threadId: botMainThreadId(fx.botId, fx.accountId) };
  const pending = { ...topic, filter: "pending" };
  for (const requestId of ["first_comment", "another_comment"]) {
    const sent = await first.rpc("bot/turn/send", { requestId, text: "Post the issue comment" });
    assert.ok(sent.ok, JSON.stringify(sent));
    const frame = await first.waitForFrame(f => f.turnId === sent.value.turnId && ["bot/turn/terminal", "bot/confirm/request"].includes(f.t));
    assert.equal(frame.status, "completed", JSON.stringify(frame));
    assert.equal(frame.pushEventId, undefined);
    const notice = await second.waitForFrame(f => f.t === "bot/private/changed" && f.pushEventId);
    assert.equal(pushes.at(-1)?.privateApproval, true);
    assert.equal(pushes.at(-1)?.eventId, notice.pushEventId);
    assert.equal(pushes.at(-1)?.confirmId, notice.id);
  }
  assert.equal(posts.length, 0);
  assert.equal(pushes.length, 2);
  assert.equal(fx.runtime.ledger.privateRecords.outbox().filter(row => row.kind === "request").length, 1);
  fx.advanceNow(5001);
  for (let i = 0; i < 30 && pushes.length < 3; i++) await sleep(20);
  assert.equal(pushes[2]?.eventId, pushes[0].eventId);
  assert.equal(pushes[2]?.occurredAt, pushes[0].occurredAt);
  assert.equal(fx.runtime.ledger.privateRecords.outbox().filter(row => row.kind === "request").length, 0);
  assert.equal(posts.length, 0);
  const other = (await first.rpc("bot/thread/create", { title: "Separate issue" })).value.thread.threadId;
  const third = await first.rpc("bot/turn/send", { threadId: other, requestId: "third_comment", text: "Post another comment" });
  assert.ok(third.ok, JSON.stringify(third));
  await first.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === third.value.turnId && f.status === "completed");
  const thirdPage = await first.rpc("bot/private/records", { ...pending, threadId: other });
  assert.equal(thirdPage.value?.cards.length, 1, JSON.stringify(thirdPage));
  const [thirdCard] = thirdPage.value.cards;
  const reject = privateDecision(thirdCard, { approved: false });
  assert.equal((await first.rpc("bot/private/decide", { ...reject, threadId: topic.threadId })).ok, false);
  for (const id of ["follow_up", "follow_up_again", "last_follow_up"]) await runTurn(first, id);
  const declined = await second.rpc("bot/private/decide", reject);
  assert.equal(declined.value?.card.decision, "declined", JSON.stringify(declined));
  const tooLate = await first.rpc("bot/private/decide", privateDecision(thirdCard, { approved: true, grantScope: "once" }));
  assert.equal(tooLate.value?.card.decision, "declined", JSON.stringify(tooLate));
  assert.equal(posts.length, 0);
  const old = await privateClient(t, url, fx, [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_GITLAB_CONNECTION]);
  assert.equal(old.context.pendingConfirmations?.length ?? 0, 0);
  const page = await first.rpc("bot/private/records", { ...pending, limit: 1 });
  assert.ok(page.value?.nextCursor, JSON.stringify(page));
  const { nextCursor: cursor, cards: [card] } = page.value;
  assert.equal(card.mode, "detached");
  assert.equal((await second.rpc("bot/private/records", { ...pending, cursor })).error.code, "private/stale");
  const another = (await first.rpc("bot/private/records", { ...pending, cursor })).value.cards[0];
  assert.notEqual(card.confirmId, another.confirmId);
  assert.ok(!JSON.stringify([page, pushes]).includes(body));
  const key = { ...topic, confirmId: card.confirmId };
  const details = await second.rpc("bot/private/card", key);
  assert.equal(details.value?.complete, true, JSON.stringify(details));
  assert.ok(details.value.details.some(item => item.value === body));
  const decide = privateDecision(card, { approved: true, grantScope: "once" });
  const { turnId, toolCallId, argsDigest, confirmId } = decide;
  assert.equal((await old.rpc("bot/confirm/respond", { turnId, toolCallId, argsDigest, confirmId, decision: { approved: true } })).ok, false);
  const lookup = { ...topic, namespace: "decide", operationId: decide.operationId };
  assert.equal((await second.rpc("bot/private/lookup", lookup)).value.state, "unknown");
  const responses = await Promise.all([first.rpc("bot/private/decide", decide), second.rpc("bot/private/decide", decide)]);
  assert.ok(responses.every(r => r.value?.card.decision === "approved"), JSON.stringify(responses));
  assert.ok(responses.some(r => r.value.card.execution === "unknown"), JSON.stringify(responses));
  assert.deepEqual(posts, [{ body }]);
  assert.deepEqual((await second.rpc("bot/private/lookup", lookup)).value,
    { schemaVersion: 1, state: "recorded", ref: { kind: "card", confirmId } });
  assert.equal((await second.rpc("bot/private/decide", { ...decide, decision: { approved: false } })).error.code, "private/conflict");
  readBack = true;
  const inspected = await second.rpc("bot/private/card", key);
  assert.equal(inspected.value?.card.execution, "succeeded", JSON.stringify(inspected));
  assert.equal((await first.rpc("bot/private/decide", decide)).value.card.execution, "succeeded");
  assert.deepEqual(posts, [{ body }]);
  const eventId = pushes.find(p => p.confirmId === confirmId).eventId;
  assert.ok(pushes.some(req => req.action === "revoke" && req.eventId === eventId));
  await second.waitForFrame(f => f.t === "bot/private/changed" && f.id === confirmId && f.pushEventId === eventId && f.expiresAt === undefined);
  assert.equal((await first.rpc("bot/private/records", { ...pending, cursor })).error.code, "private/stale");
  assert.equal((await first.rpc("bot/private/records", pending)).value.cards.length, 1);
  // Exercise card expiry on live sockets. One jump past the idle deadline races the server tick.
  let remaining = BOT_DEFAULT_LIMITS.confirmationTtlMs + 1000;
  while (remaining > 0) {
    const step = Math.min(remaining, BOT_DEFAULT_LIMITS.idleTimeoutMs / 2);
    fx.advanceNow(step);
    remaining -= step;
    await Promise.all([first, second, old].map(async client => {
      client.send({ t: "ping", at: Date.now() });
      await client.waitForFrame(f => f.t === "pong");
    }));
  }
  assert.equal((await second.rpc("bot/private/records", pending)).value.cards.length, 0);
  assert.equal((await second.rpc("bot/private/card", { ...topic, confirmId: another.confirmId })).value.card.decision, "expired");
  await runTurn(first, "before_disconnect", "Post a GitLab issue comment");
  const [revoked] = (await second.rpc("bot/private/records", pending)).value.cards;
  assert.ok(revoked);
  const { revision, instanceId } = connected.value.connection;
  const disconnect = await first.rpc("bot/gitlab/connection", { action: "disconnect", instanceId, revision });
  assert.ok(disconnect.ok, JSON.stringify(disconnect));
  assert.equal((await second.rpc("bot/private/card", { ...topic, confirmId: revoked.confirmId })).ok, false);
  assert.equal((await second.rpc("bot/private/decide", privateDecision(revoked, { approved: true, grantScope: "once" }))).ok, false);
  fx.advanceNow(1001);
  const revokedId = pushes.find(p => p.confirmId === revoked.confirmId).eventId;
  for (let i = 0; i < 30 && !pushes.some(p => p.action === "revoke" && p.eventId === revokedId); i++) await sleep(20);
  assert.ok(pushes.some(p => p.action === "revoke" && p.eventId === revokedId));
  assert.equal(posts.length, 1);
  assert.ok(!old.drainQueued().some(f => f.t === "bot/private/changed"));
});

test("MCP clients are disconnected once on completion, failed discovery, and shutdown during discovery", async t => {
  const clients = [];
  const discoveryStarted = Promise.withResolvers();
  const finishDiscovery = Promise.withResolvers();
  let discovery = "ready";
  t.mock.method(MCPClient.prototype, "listTools", async function () {
    clients.push(this);
    if (discovery === "failed") throw new Error("fixture discovery failure");
    if (discovery === "waiting") {
      discoveryStarted.resolve();
      await finishDiscovery.promise;
    }
    return {};
  });
  const disconnected = [];
  t.mock.method(MCPClient.prototype, "disconnect", async function () { disconnected.push(this); });

  const fx = createE2eHarness(async controller => {
    controller.enqueue({ type: "stream-start", warnings: [] });
    controller.enqueue({ type: "text-start", id: "reply" });
    controller.enqueue({ type: "text-delta", id: "reply", delta: "Done" });
    controller.enqueue({ type: "text-end", id: "reply" });
    controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } });
  }, { defaultSearch: { publicMcpServers: [{ name: "docs", url: "https://mcp.example.com/mcp" }] } });
  t.after(() => fx.cleanup());
  await fx.runtime.start();
  const scope = {
    nodeId: fx.runtime.config.nodeId, botId: fx.botId, accountId: fx.accountId,
    threadId: botMainThreadId(fx.botId, fx.accountId), botGrantEpoch: 1, personalDefinitionRevision: 1,
    allowedModels: ["mock/model-a"], defaultModel: "mock/model-a",
    permissions: { search: true, browser: false, schedules: true, connectors: false },
    capabilityPacks: ["core", "search"], quotas: resolveEffectiveQuotas(fx.runtime.config),
  };
  async function turn(id) {
    let terminal;
    for await (const event of fx.runtime.engine.sendTurnStream({
      scope, requestId: `req_mcp_${id}`, turnId: `turn_mcp_${id}`, text: "Test", signal: new AbortController().signal,
    })) {
      if (event.type === "terminal") terminal = event.status;
    }
    return terminal;
  }

  assert.equal(await turn(1), "completed");
  assert.equal(await turn(2), "completed");
  assert.deepEqual(disconnected, clients);
  discovery = "failed";
  assert.equal(await turn(3), "failed");
  assert.deepEqual(disconnected, clients);

  discovery = "waiting";
  const unfinished = turn(4);
  await discoveryStarted.promise;
  const stopping = fx.runtime.engine.stop();
  finishDiscovery.resolve();
  assert.equal(await unfinished, "cancelled");
  await stopping;
  assert.equal(clients.length, 4);
  assert.deepEqual(disconnected, clients);
});

describe("bot/turn/status", () => {
  test("reports durable status after startup reconciliation within the authenticated scope", async t => {
    let modelCalls = 0;
    const fx = createE2eHarness(async () => { modelCalls++; });
    t.after(() => fx.cleanup());
    const { ledger } = fx.runtime;
    const threadId = botMainThreadId(fx.botId, fx.accountId);
    const seed = (requestId, scope = {}) => {
      const turnId = `turn_${requestId}`;
      const result = ledger.beginTurnIntent({
        botId: fx.botId, accountId: fx.accountId, threadId, requestId, turnId,
        argsDigest: "a".repeat(64), ...scope,
      });
      assert.equal(result.kind, "created");
      return turnId;
    };
    const incomplete = seed("ordinary_incomplete");
    ledger.markTurnDispatched(incomplete);
    ledger.settleTurn(incomplete, "incomplete", {
      errorCode: "turn/failed", errorMessage: "process restarted before turn dispatch",
    });
    const otherAccount = seed("foreign_account", {
      accountId: "acc_foreign", threadId: botMainThreadId(fx.botId, "acc_foreign"),
    });
    ledger.settleTurn(otherAccount, "completed");
    const otherBot = seed("foreign_bot", {
      botId: "bot_foreign", threadId: botMainThreadId("bot_foreign", fx.accountId),
    });
    ledger.settleTurn(otherBot, "completed");
    const otherThread = seed("foreign_thread", { threadId: "another_thread" });
    ledger.settleTurn(otherThread, "completed");
    const crashedAfterDispatch = seed("crashed_after_dispatch");
    ledger.markTurnDispatched(crashedAfterDispatch);
    ledger.reconcileCrashedTurns();
    const crashedBeforeDispatch = seed("crashed_before_dispatch");

    const { url } = await fx.runtime.start();
    const client = createWsTestClient(url);
    const legacy = createWsTestClient(url);
    t.after(() => { client.close(); legacy.close(); });
    await Promise.all([client.waitOpen(), legacy.waitOpen()]);
    const legacyAccepted = await legacy.handshake(fx.makeAppClient());
    assert.equal(Object.hasOwn(legacyAccepted.context, "turnStatus"), false);
    assert.equal((await legacy.rpc("bot/turn/status", { requestId: "missing", threadId })).error.code,
      "capability/unavailable");
    const accepted = await client.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_TURN_STATUS]);
    assert.equal(accepted.context.turnStatus, true);
    assert.equal(accepted.context.threadId, threadId);

    const lookup = async (requestId, status, turnId) => {
      const reply = await client.rpc("bot/turn/status", { requestId, threadId });
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(reply.value, { requestId, status, ...(turnId ? { turnId } : {}) });
    };
    await lookup("ordinary_incomplete", "incomplete", incomplete);
    await lookup("crashed_after_dispatch", "unknown", crashedAfterDispatch);
    await lookup("crashed_before_dispatch", "not_dispatched", crashedBeforeDispatch);
    for (const requestId of ["missing", "foreign_account", "foreign_bot", "foreign_thread"]) {
      await lookup(requestId, "unknown");
    }
    const forged = await client.rpc("bot/turn/status", {
      requestId: "foreign_account", threadId: botMainThreadId(fx.botId, "acc_foreign"),
    });
    assert.equal(forged.error.code, "permission/denied");
    assert.equal(ledger.getTurnByRequestId(fx.botId, fx.accountId, "missing"), null);
    assert.equal(modelCalls, 0);
  });

  test("reports a pending attachment send through preflight, execution, and completion", async t => {
    const preflightEntered = Promise.withResolvers();
    const finishPreflight = Promise.withResolvers();
    const finishModel = Promise.withResolvers();
    let modelCalls = 0;
    const fx = createE2eHarness(async controller => {
      modelCalls++;
      await finishModel.promise;
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "reply" });
      controller.enqueue({ type: "text-delta", id: "reply", delta: "done" });
      controller.enqueue({ type: "text-end", id: "reply" });
      controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } });
    });
    t.after(() => fx.cleanup());
    const data = Buffer.from("Attachment content");
    const ref = {
      attachmentId: "attachment_status", fileName: "note.txt", mimeType: "text/plain",
      bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"),
    };
    const read = t.mock.method(fx.runtime.sandbox, "readAttachment", async () => {
      preflightEntered.resolve();
      await finishPreflight.promise;
      return { ref, data };
    });

    const { url } = await fx.runtime.start();
    const sender = createWsTestClient(url);
    const observer = createWsTestClient(url);
    t.after(() => { sender.close(); observer.close(); });
    await Promise.all([sender.waitOpen(), observer.waitOpen()]);
    await sender.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_TURN_STATUS]);
    const accepted = await observer.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_TURN_STATUS]);
    const requestId = "attachment_preflight";
    const args = { requestId, threadId: accepted.context.threadId };
    const send = sender.rpc("bot/turn/send", { ...args, text: "Read this note", attachments: [ref] });
    try {
      await Promise.race([preflightEntered.promise, send.then(reply => assert.fail(`send finished before preflight: ${JSON.stringify(reply)}`))]);
      assert.equal(fx.runtime.ledger.getTurnByRequestId(fx.botId, fx.accountId, requestId), null);
      assert.deepEqual((await observer.rpc("bot/turn/status", args)).value, { requestId, status: "running" });
      assert.equal(read.mock.callCount(), 1);
      assert.equal(modelCalls, 0);

      finishPreflight.resolve();
      const reply = await send;
      assert.equal(reply.ok, true, JSON.stringify(reply));
      const { turnId } = reply.value;
      assert.deepEqual((await observer.rpc("bot/turn/status", args)).value, { requestId, turnId, status: "running" });
      const terminal = sender.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === turnId);
      finishModel.resolve();
      assert.equal((await terminal).status, "completed");
      assert.deepEqual((await observer.rpc("bot/turn/status", args)).value, { requestId, turnId, status: "completed" });
      assert.equal(observer.drainQueued().some(frame => frame.turnId === turnId), false);
      assert.equal(modelCalls, 1);
    } finally {
      finishPreflight.resolve();
      finishModel.resolve();
    }
  });
});

test("Bot turn sources are scoped to negotiated clients in live pushes, replay, and history", async t => {
  const fx = createE2eHarness(async () => {});
  const finish = Promise.withResolvers();
  t.after(() => { finish.resolve(); return fx.cleanup(); });
  const sources = [{ kind: "web", label: "Public document", url: `https://example.com/${"x".repeat(975)}` }];
  const connectorHints = ["google"];
  const assistantMessageId = "msg_assistant";
  const createdAt = Date.now();
  let historyText = "Answer with sources";
  t.mock.method(fx.runtime.engine, "sendTurnStream", async function* ({ turnId, requestId, scope }) {
    const { threadId } = scope;
    yield { type: "started", turnId, requestId, threadId, model: "mock/model-a", startedAt: createdAt };
    await finish.promise;
    yield {
      type: "terminal", turnId, requestId, threadId, status: "completed", text: "Answer with sources",
      finishedAt: createdAt, assistantMessageId, sources, connectorHints,
    };
  });
  t.mock.method(fx.runtime.engine, "listHistory", async scope => ({
    threadId: scope.threadId, hasMore: true, nextCursor: "next-page",
    items: [{ messageId: assistantMessageId, role: "assistant", text: historyText, createdAt, sources, connectorHints }],
  }));
  const { url } = await fx.runtime.start();
  const modern = createWsTestClient(url);
  const legacy = createWsTestClient(url);
  t.after(() => { modern.close(); legacy.close(); });
  await Promise.all([modern.waitOpen(), legacy.waitOpen()]);
  const accepted = await modern.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_TURN_SOURCES]);
  assert.equal(accepted.context.turnSources, true);
  assert.equal(Object.hasOwn((await legacy.handshake(fx.makeAppClient())).context, "turnSources"), false);

  const started = await modern.rpc("bot/turn/send", { requestId: "with_sources", text: "Show sources" });
  assert.equal(started.ok, true, JSON.stringify(started));
  const { turnId } = started.value;
  assert.equal((await legacy.rpc("bot/turn/subscribe", { turnId })).value.active, true);
  const isTerminal = frame => frame.t === "bot/turn/terminal" && frame.turnId === turnId;
  const plain = frame => {
    assert.equal(Object.hasOwn(frame, "assistantMessageId"), false);
    assert.equal(Object.hasOwn(frame, "sources"), false);
    assert.equal(Object.hasOwn(frame, "connectorHints"), false);
  };
  finish.resolve();
  const [modernTerminal, legacyTerminal] = await Promise.all([modern.waitForFrame(isTerminal), legacy.waitForFrame(isTerminal)]);
  assert.equal(modernTerminal.assistantMessageId, assistantMessageId);
  assert.deepEqual(modernTerminal.sources, sources);
  assert.deepEqual(modernTerminal.connectorHints, connectorHints);
  plain(legacyTerminal);
  assert.equal((await legacy.rpc("bot/turn/subscribe", { turnId, afterSeq: 0 })).value.replayed, 2);
  plain(await legacy.waitForFrame(isTerminal));

  const modernPage = (await modern.rpc("bot/history")).value;
  assert.deepEqual(modernPage.items[0].sources, sources);
  assert.deepEqual(modernPage.items[0].connectorHints, connectorHints);
  plain((await legacy.rpc("bot/history")).value.items[0]);
  historyText = "证".repeat(Math.floor((BOT_DEFAULT_LIMITS.maxFrameBytes - 512) / 3));
  const boundedPage = (await modern.rpc("bot/history")).value;
  assert.equal(boundedPage.items[0].text, historyText);
  assert.equal(boundedPage.nextCursor, modernPage.nextCursor);
  plain(boundedPage.items[0]);
});

test("no Google placeholder or hint reaches the model or App without a grant", async t => {
  const toolName = "bot_google_workspace";
  const usage = { inputTokens: 2, outputTokens: 2, totalTokens: 4 };
  let upstreamCalls = 0;
  let toolReply;
  const fx = createE2eHarness((controller, options) => {
    controller.enqueue({ type: "stream-start", warnings: [] });
    assert.ok(!options.tools?.some(tool => tool.name === toolName));
    toolReply = JSON.stringify(options.prompt);
    controller.enqueue({ type: "text-start", id: "reply" });
    controller.enqueue({ type: "text-delta", id: "reply", delta: "Google Drive is unavailable." });
    controller.enqueue({ type: "text-end", id: "reply" });
    controller.enqueue({ type: "finish", finishReason: "stop", usage });
  }, { google: {
    clientId: "fixture.apps.googleusercontent.com", clientSecret: "fixture-secret", publicOrigin: "https://bot.example.com",
    encryptionKey: Buffer.alloc(32, 6), fetch: async () => { upstreamCalls++; throw new Error("unexpected Google call"); },
  } });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const client = createWsTestClient(url);
  t.after(() => client.close());
  await client.waitOpen();
  await client.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_SEARCH, BOT_CAP_GOOGLE_CONNECTION, BOT_CAP_TURN_SOURCES]);
  const started = await client.rpc("bot/turn/send", { requestId: "google_first_use", text: "Find the report in my Google Drive" });
  assert.equal(started.ok, true, JSON.stringify(started));
  const terminal = await client.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === started.value.turnId);
  assert.equal(terminal.status, "completed", JSON.stringify(terminal));
  assert.doesNotMatch(toolReply, /bot_google_workspace|available_unconnected/);
  assert.equal(terminal.connectorHints, undefined);
  assert.equal(upstreamCalls, 0);
  assert.equal(fx.runtime.ledger.getDailyUsage(fx.botId, fx.accountId).searchCalls, 0);
});

test("recent Bot history paginates stable chronological windows within one thread and resource", async t => {
  const fx = createE2eHarness(async () => {});
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const client = createWsTestClient(url);
  const legacy = createWsTestClient(url);
  t.after(() => { client.close(); legacy.close(); });
  await Promise.all([client.waitOpen(), legacy.waitOpen()]);
  const accepted = await client.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_RECENT_HISTORY]);
  assert.equal(accepted.context.recentHistory, true);
  const legacyAccepted = await legacy.handshake(fx.makeAppClient());
  assert.equal(Object.hasOwn(legacyAccepted.context, "recentHistory"), false);
  assert.equal((await legacy.rpc("bot/history", { order: "recent" })).error.code, "capability/unavailable");
  const threadId = accepted.context.threadId;
  const args = { threadId, order: "recent", limit: 2 };
  const page = async (extra = {}) => {
    const reply = await client.rpc("bot/history", { ...args, ...extra });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.value;
  };
  assert.deepEqual(await page(), { threadId, items: [], nextCursor: null, hasMore: false });

  const local = await fx.runtime.engine.ensureMainThread(fx.botId, fx.accountId);
  const foreign = await fx.runtime.engine.ensureMainThread(fx.botId, "acc_foreign");
  const store = new LibSQLStore({ id: "recent-history-fixture", url: `file:${join(fx.dir, "mastra.sqlite")}`, disableInit: true });
  try {
    const memory = await store.getStore("memory");
    const timestamp = Date.UTC(2026, 0, 1);
    const message = (id, offset, coordinates = local) => ({
      id, role: "user", content: { format: 2, parts: [{ type: "text", text: `Message ${id}` }] },
      createdAt: new Date(timestamp + offset), ...coordinates,
    });
    await memory.saveMessages({ messages: [
      message("old_1", 1), message("old_2", 2), message("tie_c", 3), message("tie_a", 3),
      message("tie_b", 3), message("latest", 4), message("foreign_thread", 5, foreign),
      message("foreign_resource", 6, { threadId, resourceId: foreign.resourceId }),
    ] });
    const ids = result => result.items.map(item => item.messageId);
    const first = await page();
    assert.deepEqual(ids(first), ["tie_c", "latest"]);
    assert.equal(first.items[0].text, "Message tie_c");
    assert.equal(first.hasMore, true);
    assert.ok(first.nextCursor);

    await memory.saveMessages({ messages: [message("new_write", 7), message("tie_z", 3)] });
    const second = await page({ cursor: first.nextCursor });
    assert.deepEqual(ids(second), ["tie_a", "tie_b"]);
    assert.equal(second.hasMore, true);
    const third = await page({ cursor: second.nextCursor });
    assert.deepEqual(ids(third), ["old_1", "old_2"]);
    assert.equal(third.hasMore, false);
    assert.equal(third.nextCursor, null);
    assert.deepEqual(ids(await page()), ["latest", "new_write"]);

    for (const cursor of ["2", "before:***", `before:${Buffer.from("foreign_thread").toString("base64url")}`,
      `before:${Buffer.from("foreign_resource").toString("base64url")}`]) {
      assert.equal((await client.rpc("bot/history", { ...args, cursor })).error.code, "protocol/args-invalid");
    }
    assert.equal((await client.rpc("bot/history", { ...args, threadId: foreign.threadId })).error.code, "permission/denied");
    const legacyFirst = (await legacy.rpc("bot/history", { limit: 1 })).value;
    assert.deepEqual(ids(legacyFirst), ["old_1"]);
    assert.equal(legacyFirst.nextCursor, "1");
    assert.deepEqual(ids((await legacy.rpc("bot/history", { limit: 1, cursor: legacyFirst.nextCursor })).value), ["old_2"]);
  } finally {
    await store.close();
  }
});

test("a personal Bot searches, reads the linked source and reports its shared web quota over chat", async t => {
  const source = "https://news.example.com/announcement";
  const excerpt = "The public notice confirms Project Quartz for Friday.";
  const webCalls = [];
  let modelCalls = 0;
  const usage = { inputTokens: 5, outputTokens: 4, totalTokens: 9 };
  const fx = createE2eHarness(async (controller, options) => {
    const prompt = JSON.stringify(options.prompt);
    const step = ++modelCalls;
    assert.match(prompt, /verify current or time-sensitive facts/);
    controller.enqueue({ type: "stream-start", warnings: [] });
    if (step === 3 || step === 5) {
      if (step === 3) assert.ok(prompt.includes(excerpt));
      else assert.match(prompt, /search\/quota-exceeded/);
      controller.enqueue({ type: "text-start", id: "reply" });
      controller.enqueue({ type: "text-delta", id: "reply", delta: step === 5
        ? "Web quota reached" : `Project Quartz is on Friday. [Source](${source})` });
      controller.enqueue({ type: "text-end", id: "reply" });
      controller.enqueue({ type: "finish", finishReason: "stop", usage });
      return;
    }
    const read = step === 2;
    if (read) assert.match(prompt, /Quartz official notice/);
    controller.enqueue({ type: "tool-call", toolCallId: `web_call_${step}`,
      toolName: read ? "bot_read_public_url" : "bot_web_search",
      input: JSON.stringify(read ? { url: source } : { query: "Quartz Friday" }), providerExecuted: false });
    controller.enqueue({ type: "finish", finishReason: "tool-calls", usage });
  }, {
    personal: true,
    defaultQuotas: { maxDailySearches: 2 },
    defaultSearch: {
      backend: async ({ query }) => {
        webCalls.push(query);
        return [{ title: "Quartz official notice", url: source, snippet: "Notice for Project Quartz" }];
      },
      fetchReader: async ({ url }) => {
        webCalls.push(url);
        return { title: "Quartz official notice", url, text: excerpt, truncated: false };
      },
    },
  });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const client = createWsTestClient(url);
  t.after(() => client.close());
  await client.waitOpen();
  const accepted = await client.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_SEARCH, BOT_CAP_CHAT_FEATURES, BOT_CAP_TURN_SOURCES, BOT_CAP_RECENT_HISTORY]);
  assert.equal(accepted.context.chatFeatures.webSearch, "available");
  assert.equal(accepted.context.chatFeatures.webRead, "available");
  const first = await client.rpc("bot/turn/send", { requestId: "find_notice", text: "Check the latest official news about Quartz" });
  assert.equal(first.ok, true, JSON.stringify(first));
  const terminal = await client.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === first.value.turnId);
  assert.equal(terminal.status, "completed", JSON.stringify(terminal));
  assert.equal(terminal.text, `Project Quartz is on Friday. [Source](${source})`);
  const sources = [{ kind: "web", label: "Quartz official notice", url: source }];
  assert.deepEqual(terminal.sources, sources);
  assert.ok(terminal.assistantMessageId);
  const history = await client.rpc("bot/history", { order: "recent", limit: 10 });
  assert.equal(history.ok, true);
  const answer = history.value.items.find(item => item.messageId === terminal.assistantMessageId);
  assert.equal(answer?.role, "assistant");
  assert.deepEqual(answer?.sources, sources);
  assert.equal(JSON.stringify(answer?.sources).includes(excerpt), false);
  assert.deepEqual(webCalls, ["Quartz Friday", source]);

  const next = await client.rpc("bot/turn/send", { requestId: "next_notice", text: "Check again for new Quartz news" });
  assert.equal(next.ok, true, JSON.stringify(next));
  const quotaTerminal = await client.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === next.value.turnId);
  assert.equal(quotaTerminal.text, "Web quota reached");
  const progress = client.drainQueued().filter(frame => frame.t === "bot/tool/progress" && frame.turnId === next.value.turnId);
  assert.ok(progress.some(frame => frame.phase === "failed" && frame.summary === "今日联网查询额度已用完。"), JSON.stringify(progress));
  assert.deepEqual(webCalls, ["Quartz Friday", source]);
});

test("Node-side GitHub CLI and custom remote MCP connectors negotiate capabilities, share account auth, and execute read tools", async t => {
  const toolReplies = [];
  let stage = "github";
  const mockMcp = createHttpServer(async (req, res) => {
    if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const send = payload => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (body.method === "initialize") {
      send({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: body.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "e2e-mcp", version: "1.0.0" } } });
      return;
    }
    if (body.method === "notifications/initialized") { res.writeHead(202); res.end(); return; }
    if (body.method === "tools/list") {
      const tools = Array.from({ length: 66 }, (_, i) => ({ name: i === 0 ? "read_note" : `tool_${i}`,
        description: "Read note", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { query: { type: "string" } } } }));
      send({ jsonrpc: "2.0", id: body.id, result: { tools } });
      return;
    }
    if (body.method === "tools/call") {
      assert.equal(req.headers.authorization, "Bearer e2e-mcp-secret");
      send({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "found:" + (body.params?.arguments?.query ?? "") }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: body.id, result: {} });
  });
  await new Promise(resolve => mockMcp.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => mockMcp.close(resolve)));
  const localMcpOrigin = `http://127.0.0.1:${mockMcp.address().port}`;
  const mcpUrl = "https://notes.mcp.example/mcp";
  const readOnlyTools = [];
  const mcpFetch = (input, init) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return fetch(raw.replace("https://notes.mcp.example", localMcpOrigin), init);
  };

  const spawn = spec => {
    const args = spec.args;
    if (args[0] === "auth" && args[1] === "login") return { done: Promise.resolve({ code: 0, stdout: "", stderr: "", truncated: false }), kill() {} };
    if (args[0] === "api" && args[1] === "user") return { done: Promise.resolve({ code: 0, stdout: "octocat\n", stderr: "", truncated: false }), kill() {} };
    if (args[0] === "issue" && args[1] === "list") {
      return { done: Promise.resolve({ code: 0, stdout: "https://github.com/octocat/repo/issues/9\n", stderr: "", truncated: false }), kill() {} };
    }
    return { done: Promise.resolve({ code: 0, stdout: "", stderr: "", truncated: false }), kill() {} };
  };

  const fx = createE2eHarness((controller, options) => {
    const last = options.prompt.at(-1);
    const names = options.tools?.map(tool => tool.name) ?? [];
    controller.enqueue({ type: "stream-start", warnings: [] });
    if (last.role !== "tool") {
      if (stage === "github") {
        assert.ok(names.includes("bot_github_cli"), JSON.stringify(names));
        controller.enqueue({ type: "tool-call", toolCallId: "tc_gh_1", toolName: "bot_github_cli", providerExecuted: false,
          input: JSON.stringify({ args: ["issue", "list", "--repo", "octocat/repo"] }) });
      } else {
        assert.ok(names.includes("mcp_notes_read_note"), JSON.stringify(names));
        controller.enqueue({ type: "tool-call", toolCallId: "tc_mcp_1", toolName: "mcp_notes_read_note", providerExecuted: false,
          input: JSON.stringify({ query: "hello" }) });
      }
      controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 } });
      return;
    }
    toolReplies.push(JSON.stringify(last));
    controller.enqueue({ type: "text-start", id: "ok" });
    controller.enqueue({ type: "text-delta", id: "ok", delta: "done" });
    controller.enqueue({ type: "text-end", id: "ok" });
    controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 } });
  }, {
    cli: { github: { bin: "/usr/bin/gh" }, spawn },
    p2: { mcp: { readOnlyTools } },
    mcp: {
      encryptionKey: Buffer.alloc(32, 4),
      publicOrigin: "https://bot.example.com",
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      fetch: mcpFetch,
    },
  });
  t.after(() => fx.cleanup());
  const listening = await fx.runtime.start();

  // Verify SEP-991 client metadata endpoint
  const metaRes = await fetch(listening.url.replace(/^ws:/, "http:").replace("/bot/v1", "/oauth/mcp/client-metadata.json"));
  assert.equal(metaRes.status, 200);
  const metaDoc = await metaRes.json();
  assert.equal(metaDoc.client_id, "https://bot.example.com/oauth/mcp/client-metadata.json");

  const ws = createWsTestClient(listening.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const accepted = await ws.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_SEARCH, BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_ACCOUNT_CONNECTORS,
    BOT_CAP_CLI_CONNECTORS, BOT_CAP_MCP_CONNECTIONS, BOT_CAP_MCP_TOOL_DIRECTORY, BOT_CAP_TURN_SOURCES]);
  assert.equal(accepted.context.accountConnectors, true);
  assert.equal(accepted.context.connectorAccess, true);
  assert.deepEqual(accepted.context.cliConnectors, { github: true });
  assert.deepEqual(accepted.context.mcpConnections, { enabled: true, oauthEnabled: true, maxServers: 16 });

  // Connect GitHub via bot/connector/access preview -> apply -> PAT token
  const ghPrev = await ws.rpc("bot/connector/access", {
    schemaVersion: 1, action: "preview", target: { app: "github", instance: "default" }, expectedRevision: 1,
    change: { kind: "service", policy: { service: "github", actions: ["list", "view"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
  });
  assert.equal(ghPrev.ok, true, JSON.stringify(ghPrev));
  const ghOpId = `op_${randomBytes(16).toString("base64url")}`;
  const ghApply = await ws.rpc("bot/connector/access", {
    schemaVersion: 1, action: "apply", previewId: ghPrev.value.previewId, expectedRevision: ghPrev.value.revision, operationId: ghOpId,
  });
  assert.equal(ghApply.ok, true, JSON.stringify(ghApply));
  const ghLogin = await ws.rpc("bot/cli/connection", { action: "token", connector: "github", token: "ghp_1234567890abcdef", changeOperationId: ghOpId });
  assert.equal(ghLogin.ok, true, JSON.stringify(ghLogin));
  assert.equal(ghLogin.value.connection.label, "octocat");
  assert.equal(ghLogin.value.connection.enabledForBot, true);

  stage = "github";
  const ghSend = await ws.rpc("bot/turn/send", { requestId: "req_gh_cli", text: "List my issues" });
  assert.equal(ghSend.ok, true);
  const ghTerm = await ws.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === ghSend.value.turnId);
  assert.equal(ghTerm.status, "completed");
  assert.match(toolReplies[0], /octocat\/repo\/issues\/9/);
  assert.equal(ghTerm.sources?.some(s => s.kind === "github" && s.url === "https://github.com/octocat/repo/issues/9"), true);

  // Add custom remote MCP server, verify registration alone does NOT grant access (P1-03), then enable read via preview -> apply
  const mcpCreate = await ws.rpc("bot/mcp/connection", { action: "create", name: "Notes", url: mcpUrl, authMode: "bearer", bearerToken: "e2e-mcp-secret" });
  assert.equal(mcpCreate.ok, true, JSON.stringify(mcpCreate));
  assert.equal(mcpCreate.value.server.state, "needs_auth");
  assert.equal(mcpCreate.value.server.enabledForBot, false);
  assert.equal(mcpCreate.value.server.toolCount, null);
  readOnlyTools.push({ serverId: mcpCreate.value.server.serverId, url: mcpUrl, name: "read_note", arguments: ["query"] });
  const mcpPrev = await ws.rpc("bot/connector/access", {
    schemaVersion: 1, action: "preview", target: { app: "mcp", instance: mcpCreate.value.server.serverId }, expectedRevision: 1,
    change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
  });
  assert.equal(mcpPrev.ok, true, JSON.stringify(mcpPrev));
  const mcpApply = await ws.rpc("bot/connector/access", {
    schemaVersion: 1, action: "apply", previewId: mcpPrev.value.previewId, expectedRevision: mcpPrev.value.revision,
    operationId: `op_${randomBytes(16).toString("base64url")}`,
  });
  assert.equal(mcpApply.ok, true, JSON.stringify(mcpApply));
  assert.equal(mcpApply.value.state, "applied");
  const verifiedMcp = await ws.rpc("bot/mcp/connection", { action: "list" });
  assert.equal(verifiedMcp.value.servers[0].toolCount, 66);
  assert.equal(verifiedMcp.value.servers[0].toolNames.length, 66);
  assert.ok(verifiedMcp.value.servers[0].toolNames.includes("tool_65"));
  const legacy = createWsTestClient(listening.url);
  t.after(() => legacy.close());
  await legacy.waitOpen();
  const old = await legacy.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_MCP_CONNECTIONS]);
  assert.equal(old.context.accountConnectors, undefined);
  const original = await legacy.rpc("bot/mcp/connection", { action: "list" });
  assert.equal(original.value.servers[0].toolCount, 66);
  assert.equal(original.value.servers[0].toolNames.length, 64);

  stage = "mcp";
  const mcpSend = await ws.rpc("bot/turn/send", { requestId: "req_mcp_read", text: "查看 Notes 笔记" });
  assert.equal(mcpSend.ok, true);
  const mcpTerm = await ws.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === mcpSend.value.turnId);
  assert.equal(mcpTerm.status, "completed");
  assert.match(toolReplies[1], /found:hello/);
});

test("Google OAuth on the Bot node grants read tools explicitly and revocation fences an in-flight tool", async t => {
  const toolId = "bot_google_workspace";
  const replies = [];
  let mode = "ungranted";
  let allowSearch;
  let markSearchStarted;
  const searchStarted = new Promise(resolve => { markSearchStarted = resolve; });
  const searchGate = new Promise(resolve => { allowSearch = resolve; });
  const fetcher = async (url, init) => {
    const request = new URL(url);
    if (request.hostname === "oauth2.googleapis.com") {
      assert.equal(request.pathname, "/token");
      assert.equal(init.body.get("code"), "code-example");
      assert.equal(init.body.get("redirect_uri"), "https://bot.example.com/oauth/google/callback");
      assert.equal(init.body.get("client_secret"), "fixture-secret");
      assert.equal(createHash("sha256").update(init.body.get("code_verifier")).digest("base64url"), authorize.searchParams.get("code_challenge"));
      return Response.json({ access_token: "private-access-token", refresh_token: "private-refresh-token", expires_in: 3600,
        scope: "openid email https://www.googleapis.com/auth/drive.readonly" });
    }
    assert.equal(init.headers.authorization, "Bearer private-access-token");
    if (request.hostname === "openidconnect.googleapis.com") {
      return Response.json({ sub: "google-fixture", email: "person@example.com", email_verified: true });
    }
    assert.equal(request.href.startsWith("https://www.googleapis.com/drive/v3/files?"), true);
    assert.match(request.searchParams.get("q"), /report/);
    if (mode === "revoke") {
      markSearchStarted();
      await searchGate;
    }
    return Response.json({ files: [{ id: "file-id", name: "Quarterly report", mimeType: "text/plain" }] });
  };
  let authorize;
  const fx = createE2eHarness((controller, options) => {
    const last = options.prompt.at(-1);
    const hasTool = options.tools?.some(tool => tool.name === toolId) ?? false;
    assert.equal(hasTool, mode === "granted" || mode === "revoke");
    assert.doesNotMatch(JSON.stringify(options.prompt), /private-access-token|private-refresh-token/);
    controller.enqueue({ type: "stream-start", warnings: [] });
    if (hasTool && last.role !== "tool") {
      controller.enqueue({ type: "tool-call", toolCallId: `google_${mode}`, toolName: toolId, providerExecuted: false,
        input: JSON.stringify({ action: "search", service: "drive", query: "report" }) });
      controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 } });
      return;
    }
    if (last.role === "tool") replies.push(JSON.stringify(last));
    controller.enqueue({ type: "text-start", id: "ok" });
    controller.enqueue({ type: "text-delta", id: "ok", delta: "done" });
    controller.enqueue({ type: "text-end", id: "ok" });
    controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 } });
  }, { google: { clientId: "fixture.apps.googleusercontent.com", clientSecret: "fixture-secret",
    publicOrigin: "https://bot.example.com", encryptionKey: Buffer.alloc(32, 6), fetch: fetcher } });
  t.after(() => { allowSearch(); return fx.cleanup(); });
  const listening = await fx.runtime.start();
  const ws = createWsTestClient(listening.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const accepted = await ws.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_SEARCH, BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_GOOGLE_CONNECTION]);
  assert.equal(accepted.context.googleConnection, true);
  assert.equal(accepted.context.connectorAccess, true);
  const rpc = async args => {
    const reply = await ws.rpc("bot/google/connection", args);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.value;
  };
  const accessRpc = async args => {
    const reply = await ws.rpc("bot/connector/access", { schemaVersion: 1, ...args });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.value;
  };
  assert.deepEqual(await rpc({ action: "view" }), { action: "view", connection: null });
  const gPrev = await accessRpc({
    action: "preview", target: { app: "google", instance: "default" }, expectedRevision: 1,
    change: { kind: "service", policy: { service: "drive", actions: ["search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
  });
  const gOpId = `op_${randomBytes(16).toString("base64url")}`;
  const gApply = await accessRpc({ action: "apply", previewId: gPrev.previewId, expectedRevision: gPrev.revision, operationId: gOpId });
  assert.equal(gApply.state, "needs_auth");
  const { attemptId, authorizationUrl } = await rpc({ action: "start", changeOperationId: gOpId });
  authorize = new URL(authorizationUrl);
  assert.equal(authorize.origin, "https://accounts.google.com");
  const callback = new URL("/oauth/google/callback", listening.url.replace(/^ws:/, "http:"));
  assert.equal((await fetch(callback)).status, 400);
  callback.searchParams.set("code", "code-example");
  callback.searchParams.set("state", authorize.searchParams.get("state"));
  const result = await fetch(callback);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal((await fetch(callback)).status, 400);
  assert.deepEqual(await rpc({ action: "status", attemptId }), { action: "status", state: "connected" });
  let { connection } = await rpc({ action: "view" });
  assert.deepEqual(connection, { email: "person@example.com", revision: 2, services: ["drive"], grantedServices: ["drive"], state: "connected" });
  const sendTurn = async () => {
    const sent = await ws.rpc("bot/turn/send", { requestId: `req_${mode}`, text: `Google ${mode}` });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    return ws.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === sent.value.turnId);
  };
  mode = "granted";
  assert.equal((await sendTurn()).status, "completed");
  assert.match(replies[0], /Quarterly report/);
  mode = "revoke";
  const turn = sendTurn();
  await Promise.race([searchStarted, turn.then(() => assert.fail("Google tool never reached provider"))]);
  const listBeforeRevoke = await accessRpc({ action: "list", view: "apps" });
  const revBefore = listBeforeRevoke.items.find(i => i.target.app === "google" && i.service === "drive").revision;
  const blockPrev = await accessRpc({
    action: "preview", target: { app: "google", instance: "default" }, expectedRevision: revBefore,
    change: { kind: "service", policy: { service: "drive", actions: [], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
  });
  const blockApplied = await accessRpc({ action: "apply", previewId: blockPrev.previewId, expectedRevision: blockPrev.revision, operationId: `op_${randomBytes(16).toString("base64url")}` });
  allowSearch();
  assert.equal((await turn).status, "failed");
  assert.equal(replies.length, 1, "revoked result never sent to the model");
  assert.equal(fx.runtime.ledger.getDailyUsage(fx.botId, fx.accountId).searchCalls, 2);
  const encrypted = fx.runtime.ledger.google.get(JSON.stringify([fx.runtime.config.platformId,
    fx.runtime.config.platformOrigin, fx.runtime.config.nodeId, fx.accountId]));
  assert.doesNotMatch(encrypted.sealed, /person@example.com|private-access-token|private-refresh-token/);
  const discPrev = await accessRpc({
    action: "preview", target: { app: "google", instance: "default" }, expectedRevision: blockApplied.revision,
    change: { kind: "disconnect" },
  });
  await accessRpc({ action: "apply", previewId: discPrev.previewId, expectedRevision: discPrev.revision, operationId: `op_${randomBytes(16).toString("base64url")}` });
  assert.equal((await rpc({ action: "view" })).connection, null);
  const legacy = createWsTestClient(listening.url);
  t.after(() => legacy.close());
  await legacy.waitOpen();
  assert.equal((await legacy.handshake(fx.makeAppClient())).context.googleConnection, undefined);
  assert.equal((await legacy.rpc("bot/google/connection", { action: "view" })).error.code, "capability/unavailable");
});

test("only a negotiated personal space exposes managed settings and accepts a current revision", async t => {
  const spaceId = `space_${"1".repeat(32)}`;
  const fx = createE2eHarness(async () => {}, { personal: true, managedSpaceId: spaceId, platformSync: { enabled: true, autoStart: false } });
  t.after(() => fx.cleanup());
  const { accountId, botId, runtime } = fx;
  const skillId = `skill_${"2".repeat(32)}`;
  const target = { targetKind: "node", targetId: runtime.admission.nodeId, accountId, botId, spaceId };
  const files = ["SKILL.md", "manifest.yaml"].map(path => ({ path, digest: "a".repeat(64), bytes: 10 }));
  t.mock.method(runtime.platformSync, "managedSkills", () => [{
    delivery: { target, skillId, grantEpoch: 1, policyRevision: runtime.ledger.getSignedPolicy().payload.policyRevision },
    ownerKind: "personal", body: "Private instructions", manifest: { schema: 1, slug: "demo", name: "Demo", version: "1", description: "Read only",
      platforms: ["linux", "darwin", "windows"], executors: ["bot"], modelInvocable: true, resources: [], requiresSkills: [], requiredConnectors: [], files },
  }]);
  const listening = await runtime.start();
  const ws = createWsTestClient(listening.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const accepted = await ws.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS]);
  assert.equal(accepted.context.managedSkillSpaceId, spaceId);
  const list = await ws.rpc("bot/skill/managed/list");
  assert.equal(list.value.skills[0].skillId, skillId);
  assert.ok(!JSON.stringify(list).includes("Private instructions"));
  const change = { spaceId, skillId, enabled: false, expectedRevision: 0 };
  assert.equal((await ws.rpc("bot/skill/managed/set", change)).value.skill.revision, 1);
  assert.equal((await ws.rpc("bot/skill/managed/set", change)).error.code, "skill/conflict");
  assert.equal((await ws.rpc("bot/skill/managed/list")).value.skills[0].enabled, false);
  const old = createWsTestClient(listening.url);
  t.after(() => old.close());
  await old.waitOpen();
  const legacy = await old.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_SKILLS]);
  assert.equal(legacy.context.managedSkillSpaceId, undefined);
  assert.equal((await old.rpc("bot/skill/managed/list")).error.code, "capability/unavailable");
  assert.deepEqual((await old.rpc("bot/skill/list")).value.skills, []);
});

test("dispatch rows need the negotiated view and stay read-only next to managed skills", async t => {
  const spaceId = `space_${"1".repeat(32)}`;
  const fx = createE2eHarness(async () => {}, { personal: true, managedSpaceId: spaceId, platformSync: { enabled: true, autoStart: false } });
  t.after(() => fx.cleanup());
  const { accountId, botId, runtime } = fx;
  const skillId = `skill_${"3".repeat(32)}`;
  t.mock.method(runtime.platformSync, "skillInventory", () => ({ state: "ok", items: [{ skillId, accountId, slug: "remote", name: "Remote",
    description: "Runs on a computer", version: "p.1", requiredConnectors: [], bots: [{ botId, spaceId }], hosts: [] }] }));
  const listening = await runtime.start();
  const connect = async caps => {
    const ws = createWsTestClient(listening.url);
    t.after(() => ws.close());
    await ws.waitOpen();
    return { ws, accepted: await ws.handshake(fx.makeAppClient(), caps) };
  };
  const view = await connect([BOT_CAP_CORE, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS, BOT_CAP_MANAGED_SKILLS_DISPATCH]);
  assert.ok(view.accepted.context.negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS_DISPATCH));
  const [row] = (await view.ws.rpc("bot/skill/managed/list")).value.skills;
  assert.deepEqual([row.skillId, row.mode, row.enabled, row.available, row.missing, row.hosts], [skillId, "dispatch", false, false, ["dsh-host"], []]);
  assert.equal((await view.ws.rpc("bot/skill/managed/set", { spaceId, skillId, enabled: true, expectedRevision: 0 })).error.code, "permission/denied");
  assert.deepEqual((await view.ws.rpc("bot/skill/list")).value.skills, []);
  const managedOnly = await connect([BOT_CAP_CORE, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS]);
  assert.ok(!managedOnly.accepted.context.negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS_DISPATCH));
  assert.deepEqual((await managedOnly.ws.rpc("bot/skill/managed/list")).value.skills, []);
  assert.equal((await managedOnly.ws.rpc("bot/skill/managed/set", { spaceId, skillId, enabled: true, expectedRevision: 0 })).error.code, "skill/not-found");
  const alone = await connect([BOT_CAP_CORE, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS_DISPATCH]);
  assert.ok(!alone.accepted.context.negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS_DISPATCH));
  assert.equal((await alone.ws.rpc("bot/skill/managed/list")).error.code, "capability/unavailable");
});

test("personal Bot negotiates owner settings, enforces account permissions, and applies metered instructions", async t => {
  let providerCall;
  const fx = createE2eHarness(async (controller, options) => {
    providerCall = options;
    controller.enqueue({ type: "stream-start", warnings: [] });
    controller.enqueue({ type: "text-start", id: "t1" });
    controller.enqueue({ type: "text-delta", id: "t1", delta: "ok" });
    controller.enqueue({ type: "text-end", id: "t1" });
    controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } });
  }, {
    personal: true,
    defaultQuotas: { maxDailyTokens: 2_000 },
    accountPermissions: { search: true, browser: false, schedules: false, connectors: false },
  });
  t.after(() => fx.cleanup());
  const listening = await fx.runtime.start();
  const caps = [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_SCHEDULES, BOT_CAP_BROWSER];
  const ws = createWsTestClient(listening.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const accepted = await ws.handshake(fx.makeAppClient(), caps);
  assert.equal(accepted.t, "bot/accepted");
  assert.deepEqual(accepted.context.negotiatedCaps, [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS]);
  assert.deepEqual((await ws.rpc("bot/personal/settings/get")).value, { revision: 1, instructions: "" });
  const instructions = "Prefer compact metric measurements.";
  assert.deepEqual((await ws.rpc("bot/personal/settings/set", { expectedRevision: 1, instructions })).value,
    { revision: 2, instructions });
  assert.equal((await ws.rpc("bot/personal/settings/set", { expectedRevision: 1, instructions: "stale" })).error.code,
    "personal/settings-conflict");
  assert.equal((await ws.rpc("bot/schedule/list")).error.code, "capability/unavailable");

  const withoutOffer = createWsTestClient(listening.url);
  t.after(() => withoutOffer.close());
  await withoutOffer.waitOpen();
  const noSettings = await withoutOffer.handshake(fx.makeAppClient(), [BOT_CAP_CORE]);
  assert.deepEqual(noSettings.context.negotiatedCaps, [BOT_CAP_CORE]);
  assert.equal((await withoutOffer.rpc("bot/personal/settings/get")).error.code, "permission/denied");

  // Account policy narrows allowedModels to mock/model-b.
  fx.runtime.admission.applySignedPolicy(fx.makePolicy({
    accountPolicies: [{
      accountId: fx.accountId,
      status: "enabled",
      permissions: { search: false, browser: false, schedules: false, connectors: false },
      allowedModels: ["mock/model-b"],
      defaultModel: "mock/model-b",
      quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTokens: 2_000 },
      policyRevision: 10,
    }],
  }));
  const narrowed = createWsTestClient(listening.url);
  t.after(() => narrowed.close());
  await narrowed.waitOpen();
  assert.equal((await narrowed.handshake(fx.makeAppClient(), caps)).t, "bot/accepted");
  const sent = await narrowed.rpc("bot/turn/send", { requestId: "req_personal", text: "How far?" });
  assert.equal(sent.value.model, "mock/model-b");
  const terminal = await narrowed.waitForFrame(frame => frame.t === "bot/turn/terminal");
  assert.equal(terminal.status, "completed", JSON.stringify(terminal));
  assert.match(JSON.stringify(providerCall.prompt), new RegExp(instructions));
  assert.ok(providerCall.maxOutputTokens > 0 && providerCall.maxOutputTokens < 2_000, JSON.stringify(providerCall));
  assert.equal(fx.runtime.ledger.getPersonalDailyUsage(fx.accountId).tokensUsed, 12);

  // Account policy with no available model intersection rejects turns with turn/model-not-allowed,
  // while disabling the account rejects the handshake with permission/denied.
  fx.runtime.admission.applySignedPolicy(fx.makePolicy({
    accountPolicies: [{
      accountId: fx.accountId,
      status: "enabled",
      permissions: { search: false, browser: false, schedules: false, connectors: false },
      allowedModels: ["mock/unavailable"],
      defaultModel: null,
      quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTokens: 2_000 },
      policyRevision: 11,
    }],
  }));
  const noIntersection = createWsTestClient(listening.url);
  t.after(() => noIntersection.close());
  await noIntersection.waitOpen();
  const emptyModelAcc = await noIntersection.handshake(fx.makeAppClient(), caps);
  assert.equal(emptyModelAcc.t, "bot/accepted");
  assert.deepEqual(emptyModelAcc.context.modelCatalog, []);
  const noModelTurn = await noIntersection.rpc("bot/turn/send", { requestId: "req_no_model", text: "Hello?" });
  assert.equal(noModelTurn.error.code, "turn/model-not-allowed");

  fx.runtime.admission.applySignedPolicy(fx.makePolicy({
    accountPolicies: [{
      accountId: fx.accountId,
      status: "disabled",
      permissions: { search: false, browser: false, schedules: false, connectors: false },
      allowedModels: [],
      defaultModel: null,
      quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTokens: 2_000 },
      policyRevision: 12,
    }],
  }));
  const disabledWs = createWsTestClient(listening.url);
  t.after(() => disabledWs.close());
  await disabledWs.waitOpen();
  assert.equal((await disabledWs.handshake(fx.makeAppClient(), caps)).code, "permission/denied");
});

test("personal Bot rejects a nonowner even with a valid enabled policy grant", async t => {
  const fx = createE2eHarness(() => assert.fail("nonowner cannot reach the model"), {
    personal: true, ownerAccountId: "acc_other_owner",
  });
  t.after(() => fx.cleanup());
  const listening = await fx.runtime.start();
  const ws = createWsTestClient(listening.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  assert.equal((await ws.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS])).code, "permission/denied");
});

describe("M1 /bot/v1 WebSocket E2E closed loop", () => {
  test(
    "handshake -> streaming -> cancel -> disconnect/afterSeq recovery -> tool approval -> schedule CRUD -> attachments/deliverables -> in-flight revocation",
    { timeout: 45_000 },
    async () => {
      let releaseSlowTurn = null;
      let releaseRevokeTurn = null;
      let approvalCallSeq = 0;

      const fx = createE2eHarness(async (controller, options) => {
        const msgs = Array.isArray(options?.prompt) ? options.prompt : [];
        const lastMsg = msgs[msgs.length - 1];
        const isAfterToolResult = lastMsg?.role === "tool";
        const lastUserMsg = [...msgs].reverse().find(m => m.role === "user");
        const prompt = JSON.stringify(lastUserMsg ?? lastMsg ?? "");
        const lastToolText = isAfterToolResult ? JSON.stringify(lastMsg) : "";

        // 1. Streaming hello turn
        if (!isAfterToolResult && prompt.includes("CASE_STREAM_HELLO")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "Hello " });
          await sleep(15);
          controller.enqueue({ type: "text-delta", id: "t1", delta: "Cetus!" });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
          });
          return;
        }

        // 2. Cancellable turn
        if (!isAfterToolResult && prompt.includes("CASE_CANCEL_ME")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "Working..." });
          for (let i = 0; i < 60; i++) {
            if (options?.abortSignal?.aborted) return;
            await sleep(25);
          }
          controller.enqueue({ type: "text-delta", id: "t1", delta: "never reached" });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 },
          });
          return;
        }

        // 3. Reconnect & afterSeq recovery turn
        if (!isAfterToolResult && prompt.includes("CASE_RECONNECT_STREAM")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "chunk-1|" });
          await new Promise(resolve => {
            releaseSlowTurn = resolve;
          });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "chunk-2|" });
          await sleep(20);
          controller.enqueue({ type: "text-delta", id: "t1", delta: "chunk-3" });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 6, outputTokens: 6, totalTokens: 12 },
          });
          return;
        }

        // 4. Tool confirmation card (decline & approve)
        if (prompt.includes("CASE_APPROVAL_TOOL")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          if (!isAfterToolResult) {
            approvalCallSeq++;
            controller.enqueue({
              type: "tool-call",
              toolCallId: `tc_e2e_${approvalCallSeq}`,
              toolName: "bot_schedule_create",
              input: JSON.stringify({
                name: "e2e-sched",
                cron: "0 8 * * *",
                prompt: "Daily E2E digest",
              }),
              providerExecuted: false,
            });
            controller.enqueue({
              type: "finish",
              finishReason: "tool-calls",
              usage: { inputTokens: 5, outputTokens: 4, totalTokens: 9 },
            });
            return;
          }
          const declined = lastToolText.includes("declined") || lastToolText.includes("not approved");
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({
            type: "text-delta",
            id: "t1",
            delta: declined ? "Tool declined by user." : "Tool approved and schedule saved.",
          });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 6, outputTokens: 5, totalTokens: 11 },
          });
          return;
        }

        // 5. In-flight revocation turn
        if (!isAfterToolResult && prompt.includes("CASE_REVOKE_IN_FLIGHT")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "part-before-revoke" });
          await new Promise(resolve => {
            releaseRevokeTurn = resolve;
          });
          for (let i = 0; i < 40; i++) {
            if (options?.abortSignal?.aborted) return;
            await sleep(25);
            controller.enqueue({ type: "text-delta", id: "t1", delta: "." });
          }
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 },
          });
          return;
        }

        // Default quick response (e.g. attachment turn)
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "text-start", id: "t1" });
        controller.enqueue({
          type: "text-delta",
          id: "t1",
          delta: prompt.includes("hello-att.txt") ? "Received attachment hello-att.txt" : "ok",
        });
        controller.enqueue({ type: "text-end", id: "t1" });
        controller.enqueue({
          type: "finish",
          finishReason: "stop",
          usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 },
        });
      });

      const clients = [];
      const openClient = async url => {
        const c = createWsTestClient(url);
        clients.push(c);
        await c.waitOpen();
        return c;
      };

      try {
        const { host, port, url } = await fx.runtime.start();

        // Check /healthz
        const healthResp = await fetch(`http://${host}:${port}/healthz`);
        assert.equal(healthResp.status, 200);
        const healthBody = await healthResp.json();
        assert.equal(healthBody.ok, true);
        assert.equal(healthBody.protocol, "bot/v1");

        // Unauthenticated RPC is rejected
        const unauthClient = await openClient(url);
        unauthClient.send({ t: "req", id: "u1", method: "bot/history", args: {} });
        const unauthErr = await unauthClient.waitForFrame(f => f.t === "error");
        assert.equal(unauthErr.error.code, "protocol/not-authenticated");
        await unauthClient.waitClose();

        // --- 1. Handshake + ping/pong + model preference ---
        const c1 = await openClient(url);
        const accepted = await c1.handshake(fx.makeAppClient());
        assert.equal(accepted.t, "bot/accepted");
        assert.deepEqual(accepted.context.modelCatalog, ["mock/model-a", "mock/model-b"]);

        c1.send({ t: "ping", at: Date.now() });
        const pong = await c1.waitForFrame(f => f.t === "pong");
        assert.equal(pong.t, "pong");

        const badModelRes = await c1.rpc("bot/model/set", { model: "evil/unlisted" });
        assert.equal(badModelRes.ok, false);
        assert.equal(badModelRes.error.code, "turn/model-not-allowed");

        const goodModelRes = await c1.rpc("bot/model/set", { model: "mock/model-b" });
        assert.equal(goodModelRes.ok, true);
        assert.equal(goodModelRes.value.model, "mock/model-b");

        // --- 2. Streaming send + monotonic (turnId, seq) + history ---
        const sendRes = await c1.rpc("bot/turn/send", {
          requestId: "req_stream_1",
          text: "CASE_STREAM_HELLO",
        });
        assert.equal(sendRes.ok, true);
        const started = await c1.waitForFrame(f => f.t === "bot/turn/started");
        assert.equal(started.seq, 1);
        assert.equal(started.model, "mock/model-b");

        const deltas = [];
        let lastSeq = started.seq;
        while (true) {
          const ev = await c1.waitForFrame(
            f => f.t === "bot/turn/delta" || f.t === "bot/turn/terminal",
          );
          assert.ok(ev.seq > lastSeq, "seq must strictly increase");
          lastSeq = ev.seq;
          if (ev.t === "bot/turn/delta") {
            deltas.push(ev.delta);
          } else {
            assert.equal(ev.status, "completed");
            assert.equal(ev.text, "Hello Cetus!");
            break;
          }
        }
        assert.equal(deltas.join(""), "Hello Cetus!");

        const histRes = await c1.rpc("bot/history", { limit: 10 });
        assert.equal(histRes.ok, true);
        assert.ok(histRes.value.items.length >= 2);

        // --- 3. Turn cancellation ---
        const cancelSend = await c1.rpc("bot/turn/send", {
          requestId: "req_cancel_1",
          text: "CASE_CANCEL_ME",
        });
        assert.equal(cancelSend.ok, true);
        const cancelTurnId = cancelSend.value.turnId;
        await c1.waitForFrame(f => f.t === "bot/turn/delta" && f.turnId === cancelTurnId);
        const crossTopic = await c1.rpc("bot/turn/cancel", { turnId: cancelTurnId, threadId: "thread_other" });
        assert.equal(crossTopic.ok, false);
        assert.equal(fx.runtime.ledger.getTurnById(cancelTurnId).status, "dispatched");
        const cancelRes = await c1.rpc("bot/turn/cancel", { turnId: cancelTurnId });
        assert.equal(cancelRes.ok, true);
        const cancelTerm = await c1.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === cancelTurnId,
        );
        assert.equal(cancelTerm.status, "cancelled");

        // --- 4. Disconnect mid-turn + reconnect + afterSeq recovery ---
        const slowSend = await c1.rpc("bot/turn/send", {
          requestId: "req_reconnect_1",
          text: "CASE_RECONNECT_STREAM",
        });
        assert.equal(slowSend.ok, true);
        const slowTurnId = slowSend.value.turnId;
        const firstDelta = await c1.waitForFrame(
          f => f.t === "bot/turn/delta" && f.turnId === slowTurnId,
        );
        assert.equal(firstDelta.delta, "chunk-1|");
        const seenSeqBeforeDisconnect = firstDelta.seq;

        // Disconnect client 1 mid-turn, then let the turn finish emitting chunk-2 & chunk-3!
        c1.close();
        await c1.waitClose();
        releaseSlowTurn?.();
        await sleep(80);

        // Reconnect client 2 and subscribe from afterSeq = seenSeqBeforeDisconnect
        const c2 = await openClient(url);
        const accepted2 = await c2.handshake(fx.makeAppClient());
        assert.equal(accepted2.t, "bot/accepted");

        const subRes = await c2.rpc("bot/turn/subscribe", {
          turnId: slowTurnId,
          afterSeq: seenSeqBeforeDisconnect,
        });
        assert.equal(subRes.ok, true);
        assert.equal(subRes.value.gap, false);
        assert.ok(subRes.value.replayed >= 3);

        const replayedDeltas = [];
        let replaySeq = seenSeqBeforeDisconnect;
        while (true) {
          const ev = await c2.waitForFrame(
            f => (f.t === "bot/turn/delta" || f.t === "bot/turn/terminal") && f.turnId === slowTurnId,
          );
          assert.ok(ev.seq > replaySeq);
          replaySeq = ev.seq;
          if (ev.t === "bot/turn/delta") {
            replayedDeltas.push(ev.delta);
          } else {
            assert.equal(ev.status, "completed");
            break;
          }
        }
        assert.equal(replayedDeltas.join(""), "chunk-2|chunk-3");

        // --- 5. Tool confirmation card: decline then approve (with mismatch & replay rejection) ---
        const declineSend = await c2.rpc("bot/turn/send", {
          requestId: "req_confirm_decline",
          text: "CASE_APPROVAL_TOOL please create schedule",
        });
        assert.equal(declineSend.ok, true);
        const cfmReq1 = await c2.waitForFrame(f => f.t === "bot/confirm/request");
        const declineRpc = await c2.rpc("bot/confirm/respond", {
          confirmId: cfmReq1.confirmation.confirmId,
          turnId: cfmReq1.confirmation.turnId,
          toolCallId: cfmReq1.confirmation.toolCallId,
          argsDigest: cfmReq1.confirmation.argsDigest,
          decision: { approved: false, reason: "user declined in e2e" },
        });
        assert.equal(declineRpc.ok, true);
        const cfmClosed1 = await c2.waitForFrame(f => f.t === "bot/confirm/closed");
        assert.equal(cfmClosed1.reason, "declined");
        const declineTerm = await c2.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === declineSend.value.turnId,
        );
        assert.equal(declineTerm.status, "completed");
        assert.equal((await c2.rpc("bot/schedule/list", {})).value.schedules.length, 0);

        // Approve path
        const approveSend = await c2.rpc("bot/turn/send", {
          requestId: "req_confirm_approve",
          text: "CASE_APPROVAL_TOOL yes create the schedule",
        });
        assert.equal(approveSend.ok, true);
        const cfmReq2 = await c2.waitForFrame(f => f.t === "bot/confirm/request");

        // Tampered argsDigest rejected without consuming
        const badDigestRpc = await c2.rpc("bot/confirm/respond", {
          confirmId: cfmReq2.confirmation.confirmId,
          turnId: cfmReq2.confirmation.turnId,
          toolCallId: cfmReq2.confirmation.toolCallId,
          argsDigest: "0".repeat(64),
          decision: { approved: true },
        });
        assert.equal(badDigestRpc.ok, false);
        assert.equal(badDigestRpc.error.code, "confirm/mismatch");

        // Valid approval succeeds
        const okApproveRpc = await c2.rpc("bot/confirm/respond", {
          confirmId: cfmReq2.confirmation.confirmId,
          turnId: cfmReq2.confirmation.turnId,
          toolCallId: cfmReq2.confirmation.toolCallId,
          argsDigest: cfmReq2.confirmation.argsDigest,
          decision: { approved: true },
        });
        assert.equal(okApproveRpc.ok, true);

        // Replay rejected (single-use)
        const replayConfirmRpc = await c2.rpc("bot/confirm/respond", {
          confirmId: cfmReq2.confirmation.confirmId,
          turnId: cfmReq2.confirmation.turnId,
          toolCallId: cfmReq2.confirmation.toolCallId,
          argsDigest: cfmReq2.confirmation.argsDigest,
          decision: { approved: true },
        });
        assert.equal(replayConfirmRpc.ok, false);
        assert.equal(replayConfirmRpc.error.code, "confirm/already-consumed");

        const cfmClosed2 = await c2.waitForFrame(
          f => f.t === "bot/confirm/closed" && f.confirmId === cfmReq2.confirmation.confirmId,
        );
        assert.equal(cfmClosed2.reason, "approved");
        const approveTerm = await c2.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === approveSend.value.turnId,
        );
        assert.equal(approveTerm.status, "completed");

        // --- 6. Schedule CRUD over WS ---
        const listAfterApprove = await c2.rpc("bot/schedule/list", {});
        assert.equal(listAfterApprove.ok, true);
        assert.equal(listAfterApprove.value.schedules.length, 1);

        const createdSched = await c2.rpc("bot/schedule/create", {
          name: "rpc-created",
          cron: "0 12 * * *",
          prompt: "Noon check",
        });
        assert.equal(createdSched.ok, true);
        const rpcSchedId = createdSched.value.schedule.scheduleId;

        const updatedSched = await c2.rpc("bot/schedule/update", {
          scheduleId: rpcSchedId,
          prompt: "Noon check updated",
        });
        assert.equal(updatedSched.ok, true);
        assert.equal(updatedSched.value.schedule.prompt, "Noon check updated");

        const pausedSched = await c2.rpc("bot/schedule/pause", { scheduleId: rpcSchedId });
        assert.equal(pausedSched.ok, true);

        const deletedSched = await c2.rpc("bot/schedule/delete", { scheduleId: rpcSchedId });
        assert.equal(deletedSched.ok, true);

        // --- 7. Attachment chunked upload + turn with attachment + deliverable chunked read ---
        const attBytes = Buffer.from("Line 1 of attachment\nLine 2 of attachment", "utf8");
        const attSha = createHash("sha256").update(attBytes).digest("hex");
        const beginRes = await c2.rpc("bot/attachment/begin", {
          uploadId: "up_e2e_1",
          fileName: "hello-att.txt",
          mimeType: "text/plain",
          totalBytes: attBytes.length,
          sha256: attSha,
        });
        assert.equal(beginRes.ok, true);
        assert.equal(
          (
            await c2.rpc("bot/attachment/chunk", {
              uploadId: "up_e2e_1",
              seq: 0,
              data: base64Encode(attBytes.subarray(0, 15)),
            })
          ).ok,
          true,
        );
        assert.equal(
          (
            await c2.rpc("bot/attachment/chunk", {
              uploadId: "up_e2e_1",
              seq: 1,
              data: base64Encode(attBytes.subarray(15)),
            })
          ).ok,
          true,
        );
        const commitRes = await c2.rpc("bot/attachment/commit", {
          uploadId: "up_e2e_1",
          sha256: attSha,
        });
        assert.equal(commitRes.ok, true);
        const attRef = commitRes.value.attachment;

        const attTurnRes = await c2.rpc("bot/turn/send", {
          requestId: "req_with_att",
          text: "Summarize attachment",
          attachments: [attRef],
        });
        assert.equal(attTurnRes.ok, true);
        const attTerm = await c2.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === attTurnRes.value.turnId,
        );
        assert.equal(attTerm.status, "completed");
        assert.match(attTerm.text, /hello-att\.txt/);

        // Register a deliverable in user sandbox and read it in chunks over WS
        const dlvPayload = Buffer.from("DELIVERABLE-BYTES-".repeat(20), "utf8");
        const dlvSummary = await fx.runtime.sandbox.registerDeliverable(
          { botId: fx.botId, accountId: fx.accountId },
          { fileName: "output.txt", mimeType: "text/plain", data: dlvPayload },
        );
        const dlvBufs = [];
        let dlvOffset = 0;
        while (true) {
          const chunkRes = await c2.rpc("bot/deliverable/read", {
            deliverableId: dlvSummary.deliverableId,
            offset: dlvOffset,
            length: 100,
          });
          assert.equal(chunkRes.ok, true);
          dlvBufs.push(Buffer.from(base64Decode(chunkRes.value.data)));
          dlvOffset += chunkRes.value.length;
          if (chunkRes.value.eof) break;
        }
        assert.deepEqual(Buffer.concat(dlvBufs), dlvPayload);

        // --- 8. In-flight access revocation pushes bot/access/revoked, aborts turn, closes socket ---
        const revSend = await c2.rpc("bot/turn/send", {
          requestId: "req_revoke_mid_stream",
          text: "CASE_REVOKE_IN_FLIGHT",
        });
        assert.equal(revSend.ok, true);
        await c2.waitForFrame(f => f.t === "bot/turn/delta" && f.delta === "part-before-revoke");

        // Apply revoked BotGrant policy & enforce immediately!
        fx.runtime.admission.applySignedPolicy(
          fx.makePolicy({
            grants: [
              {
                botId: fx.botId,
                accountId: fx.accountId,
                role: "user",
                status: "revoked",
                grantEpoch: 2,
              },
            ],
          }),
        );
        releaseRevokeTurn?.();
        const revokedCount = await fx.runtime.server.enforcePolicyNow();
        assert.ok(revokedCount >= 1);

        const revokedFrame = await c2.waitForFrame(f => f.t === "bot/access/revoked");
        assert.equal(revokedFrame.botId, fx.botId);
        assert.equal(revokedFrame.accountId, fx.accountId);
        assert.equal(revokedFrame.reason, "grant_revoked");
        await c2.waitClose();

        // Reconnect attempt after revocation MUST be rejected with permission/denied
        const c3 = await openClient(url);
        const rejected = await c3.handshake(fx.makeAppClient());
        assert.equal(rejected.t, "bot/rejected");
        assert.equal(rejected.code, "permission/denied");
        await c3.waitClose();
      } finally {
        for (const c of clients) c.close();
        await fx.cleanup();
      }
    },
  );
});

async function startTestHttpServer(handler) {
  const server = createHttpServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address();
  return {
    port: addr.port,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close(err => (err ? reject(err) : resolve()));
      }),
  };
}

describe("M2 /bot/v1 WebSocket E2E: isolated browser deliverables, approval triage, and revocation/purge closed loop", () => {
  test(
    "screenshot/deliverable cross-user isolation, bot_browser_download approval vs SSRF/file fail-closed (no card), and Alice revocation+purge leaving Bob unaffected",
    { timeout: 60_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "cetus-m2-e2e-"));
      const baseNow = Date.now();
      let currentNow = baseNow;

      let secretInternalHits = 0;
      const secretServer = await startTestHttpServer((_req, res) => {
        secretInternalHits++;
        res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" });
        res.end("TOP_SECRET_INTERNAL");
      });

      const downloadPayload = Buffer.from("M2 approved external download file body\n", "utf8");
      const downloadSha = createHash("sha256").update(downloadPayload).digest("hex");

      const publicServer = await startTestHttpServer((req, res) => {
        const u = new URL(req.url ?? "/", "http://public.example.com");
        if (u.pathname === "/article") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
          res.end(`<!doctype html><html><head><title>M2 E2E Article</title></head><body>
            <h1>M2 Isolated Browser</h1>
            <p>Read-only public page rendered for screenshot.</p>
          </body></html>`);
          return;
        }
        if (u.pathname === "/report-file") {
          res.writeHead(200, {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": 'attachment; filename="../report.txt"',
            Connection: "close",
          });
          res.end(downloadPayload);
          return;
        }
        res.writeHead(404, { Connection: "close" });
        res.end("not found");
      });

      const gatewayKey = generateBotEd25519KeyPair();
      const nodeKey = generateBotEd25519KeyPair();
      const platformId = "plat_cetus_m2_e2e";
      const platformOrigin = "https://platform.example.com";
      const nodeId = "bn_11112222333344445555666677778888";

      const makeUserIdentity = botId => {
        const deviceKey = generateBotEd25519KeyPair();
        const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
        const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
        const deviceId = `d_${randomBytes(16).toString("hex")}`;
        const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
        const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
        const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
        const bindingId = computeBotBindingId(
          {
            platformId,
            platformOrigin,
            nodeId,
            botId,
            accountId,
            registrationId,
            deviceId,
            deviceKeyFingerprint: deviceKey.fingerprint,
          },
          nodeSha256Hex,
        );
        const binding = {
          schemaVersion: 1,
          platformId,
          platformOrigin,
          nodeId,
          botId,
          accountId,
          registrationId,
          deviceId,
          deviceKeyFingerprint: deviceKey.fingerprint,
          bindingId,
          transport: "public-wss",
          socketUrl: "wss://bots.example.com/bot/v1",
          tlsSpkiSha256B64: null,
          nodePublicKey: nodeKey.publicKeyB64Url,
          nodeKeyFingerprint: nodeKey.fingerprint,
          definitionRevision: 1,
          grantEpoch: 1,
          leaseId,
          expiresAt: baseNow + 3_600_000,
        };
        const signedLease = signBotEnvelope(
          {
            schemaVersion: 1,
            purpose: "bot-lease",
            issuer: platformId,
            audience: { kind: "bot-node", nodeId },
            kid: botKid(gatewayKey.publicKeyB64Url),
            payload: {
              schemaVersion: 1,
              nodeId,
              botId,
              accountId,
              registrationId,
              deviceId,
              leaseId,
              loginSessionId,
              deviceKeyFingerprint: deviceKey.fingerprint,
              authEpoch,
              policyRevision: 1,
              issuedAt: baseNow - 1_000,
              expiresAt: baseNow + 3_600_000,
              loginAbsoluteExpiresAt: baseNow + 7 * 86_400_000,
            },
          },
          gatewayKey.privateKey,
        );
        return { botId, deviceKey, accountId, registrationId, deviceId, loginSessionId, leaseId, authEpoch, binding, signedLease };
      };

      const alice = makeUserIdentity("bot_browser_alice");
      const bob = makeUserIdentity("bot_browser_bob");

      const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, baseNow);

      let policyRev = 1;
      const makePolicy = (aliceGrant = { status: "enabled", grantEpoch: 1 }) => {
        const rev = policyRev++;
        return signBotEnvelope(
          {
            schemaVersion: 1,
            purpose: "bot-policy",
            issuer: platformId,
            audience: { kind: "bot-node", nodeId },
            kid: botKid(gatewayKey.publicKeyB64Url),
            payload: {
              schemaVersion: 1,
              nodeId,
              policyRevision: rev,
              nodeEpoch: 1,
              nodeStatus: "enabled",
              nodeApproval: "approved",
              issuedAt: baseNow - 1_000,
              expiresAt: baseNow + 3_600_000,
              bots: [
                {
                  botId: alice.botId,
                  status: "enabled",
                  definitionRevision: 1,
                  allowedModels: ["mock/m2-browser"],
                  capabilityPacks: ["core", "browser"],
                },
                {
                  botId: bob.botId,
                  status: "enabled",
                  definitionRevision: 1,
                  allowedModels: ["mock/m2-browser"],
                  capabilityPacks: ["core", "browser"],
                },
              ],
              accountPolicies: [
                {
                  accountId: alice.accountId,
                  status: "enabled",
                  permissions: { search: false, browser: true, schedules: true, connectors: false },
                  allowedModels: ["mock/m2-browser"],
                  defaultModel: "mock/m2-browser",
                  quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
                  policyRevision: rev,
                },
                {
                  accountId: bob.accountId,
                  status: "enabled",
                  permissions: { search: false, browser: true, schedules: true, connectors: false },
                  allowedModels: ["mock/m2-browser"],
                  defaultModel: "mock/m2-browser",
                  quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
                  policyRevision: rev,
                },
              ],
              grants: [
                {
                  botId: alice.botId,
                  accountId: alice.accountId,
                  role: "user",
                  status: aliceGrant.status,
                  grantEpoch: aliceGrant.grantEpoch,
                },
                {
                  botId: bob.botId,
                  accountId: bob.accountId,
                  role: "user",
                  status: "enabled",
                  grantEpoch: 1,
                },
              ],
              subjectEpochs: [
                {
                  nodeId,
                  botId: alice.botId,
                  accountId: alice.accountId,
                  registrationId: alice.registrationId,
                  deviceId: alice.deviceId,
                  devicePublicKey: alice.deviceKey.publicKeyB64Url,
                  deviceKeyFingerprint: alice.deviceKey.fingerprint,
                  authEpoch: { ...alice.authEpoch, botGrant: aliceGrant.grantEpoch },
                  accountStatus: "active",
                  registrationStatus: "enabled",
                  registrationApproval: "approved",
                },
                {
                  nodeId,
                  botId: bob.botId,
                  accountId: bob.accountId,
                  registrationId: bob.registrationId,
                  deviceId: bob.deviceId,
                  devicePublicKey: bob.deviceKey.publicKeyB64Url,
                  deviceKeyFingerprint: bob.deviceKey.fingerprint,
                  authEpoch: bob.authEpoch,
                  accountStatus: "active",
                  registrationStatus: "enabled",
                  registrationApproval: "approved",
                },
              ],
              revokedLoginSessions: [],
            },
          },
          gatewayKey.privateKey,
        );
      };

      let releaseAliceRevokeTurn = null;
      let toolCallSeq = 0;

      const model = createSlowOrScriptedModel(async (controller, options) => {
        const msgs = Array.isArray(options?.prompt) ? options.prompt : [];
        const lastMsg = msgs[msgs.length - 1];
        const isAfterToolResult = lastMsg?.role === "tool";
        const lastUserMsg = [...msgs].reverse().find(m => m.role === "user");
        const prompt = JSON.stringify(lastUserMsg ?? "");
        const lastToolText = isAfterToolResult ? JSON.stringify(lastMsg) : "";

        // Case 1: Open article -> screenshot
        if (prompt.includes("CASE_OPEN_AND_SCREENSHOT")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          if (!isAfterToolResult) {
            controller.enqueue({
              type: "tool-call",
              toolCallId: `tc_open_${++toolCallSeq}`,
              toolName: "bot_browser_open",
              input: JSON.stringify({ url: "http://public.example.com/article" }),
              providerExecuted: false,
            });
            controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 } });
            return;
          }
          if (lastToolText.includes("M2 E2E Article") && !lastToolText.includes("deliverableId")) {
            controller.enqueue({
              type: "tool-call",
              toolCallId: `tc_shot_${++toolCallSeq}`,
              toolName: "bot_browser_screenshot",
              input: JSON.stringify({ format: "png", fileName: "article.png" }),
              providerExecuted: false,
            });
            controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 } });
            return;
          }
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "Screenshot captured successfully." });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 5, outputTokens: 4, totalTokens: 9 } });
          return;
        }

        // Case 2: Controlled download (approval card)
        if (prompt.includes("CASE_DOWNLOAD_PUBLIC")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          if (!isAfterToolResult) {
            controller.enqueue({
              type: "tool-call",
              toolCallId: `tc_dl_${++toolCallSeq}`,
              toolName: "bot_browser_download",
              input: JSON.stringify({ url: "http://public.example.com/report-file" }),
              providerExecuted: false,
            });
            controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 } });
            return;
          }
          const declined = lastToolText.includes("declined") || lastToolText.includes("not approved");
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({
            type: "text-delta",
            id: "t1",
            delta: declined ? "Download declined." : "Download completed.",
          });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 } });
          return;
        }

        // Case 3: SSRF / file:// attempts on BOTH open and download -> fail-closed with ZERO confirmation cards
        if (prompt.includes("CASE_SSRF_OPEN")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          if (!isAfterToolResult) {
            controller.enqueue({
              type: "tool-call",
              toolCallId: `tc_ssrf_open_${++toolCallSeq}`,
              toolName: "bot_browser_open",
              input: JSON.stringify({ url: `http://127.0.0.1:${secretServer.port}/secret` }),
              providerExecuted: false,
            });
            controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 } });
            return;
          }
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "SSRF open blocked." });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 } });
          return;
        }

        if (prompt.includes("CASE_SSRF_DOWNLOAD_FILE")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          if (!isAfterToolResult) {
            controller.enqueue({
              type: "tool-call",
              toolCallId: `tc_ssrf_dl_${++toolCallSeq}`,
              toolName: "bot_browser_download",
              input: JSON.stringify({ url: "file:///etc/hosts" }),
              providerExecuted: false,
            });
            controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 } });
            return;
          }
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "file:// download blocked without confirmation." });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 } });
          return;
        }

        if (prompt.includes("CASE_SSRF_DOWNLOAD_LOOPBACK")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          if (!isAfterToolResult) {
            controller.enqueue({
              type: "tool-call",
              toolCallId: `tc_ssrf_dl_lb_${++toolCallSeq}`,
              toolName: "bot_browser_download",
              input: JSON.stringify({ url: `http://127.0.0.1:${secretServer.port}/secret` }),
              providerExecuted: false,
            });
            controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 } });
            return;
          }
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "loopback download blocked without confirmation." });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 } });
          return;
        }

        // Case 4: In-flight browser turn for Alice while revocation hits
        if (prompt.includes("CASE_ALICE_IN_FLIGHT_BROWSER")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "alice-browsing..." });
          await new Promise(resolve => {
            releaseAliceRevokeTurn = resolve;
          });
          for (let i = 0; i < 40; i++) {
            if (options?.abortSignal?.aborted) return;
            await sleep(25);
            controller.enqueue({ type: "text-delta", id: "t1", delta: "." });
          }
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 } });
          return;
        }

        // Case 5: Bob opens public page to verify Bob is completely unaffected
        if (prompt.includes("CASE_BOB_OPEN_ARTICLE")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          if (!isAfterToolResult) {
            controller.enqueue({
              type: "tool-call",
              toolCallId: `tc_bob_open_${++toolCallSeq}`,
              toolName: "bot_browser_open",
              input: JSON.stringify({ url: "http://public.example.com/article" }),
              providerExecuted: false,
            });
            controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 } });
            return;
          }
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "Bob browsed article OK." });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 } });
          return;
        }

        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "text-start", id: "t1" });
        controller.enqueue({ type: "text-delta", id: "t1", delta: "ok" });
        controller.enqueue({ type: "text-end", id: "t1" });
        controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 } });
      });

      const getTime = () => ({ now: currentNow, lastTrustedNow: baseNow, trusted: true });
      const runtime = createBotRuntimeServer({
        config: {
          nodeId,
          platformId,
          platformOrigin,
          dataDir: dir,
          listenHost: "127.0.0.1",
          listenPort: 0,
          systemPrompt: "Browse public pages safely.",
          browser: {
            enabled: true,
            maxConcurrentContexts: 2,
            idleTimeoutMs: 60_000,
            navigationTimeoutMs: 15_000,
          },
          models: [{ id: "mock/m2-browser" }],
        },
        nodeKeyPair: nodeKey,
        getTime,
        modelResolver: () => model,
        browser: {
          resolve: async hostname => {
            if (hostname === "public.example.com") {
              return [{ address: "93.184.216.34", family: 4 }];
            }
            return [{ address: "127.0.0.1", family: 4 }];
          },
          connect: target => {
            assert.equal(isPublicUnicastIp(target.pinnedIp), true);
            return netConnect({ host: "127.0.0.1", port: publicServer.port });
          },
        },
        accessCheckIntervalMs: 100,
        schedulerTickIntervalMs: 500,
      });

      for (const user of [alice, bob]) {
        const cmd = {
          schemaVersion: 1, platformId, nodeId, botId: user.botId, ownerAccountId: user.accountId,
          operationId: `op_${user.botId}`, revision: 1,
          issuedAt: baseNow, expiresAt: baseNow + 60_000,
          change: { type: "upsert", displayName: `Browser ${user.botId}`, avatar: null },
        };
        const def = runtime.ledger.beginPersonalOperation(cmd, cmd.operationId);
        runtime.engine.loadPersonalBot(def);
        runtime.ledger.finishPersonalOperation({
          operationId: cmd.operationId, botId: user.botId, revision: 1, status: "applied",
          descriptor: projectUserBotDescriptor(def, ["mock/m2-browser"], ["core", "browser"]), error: null,
        });
      }
      runtime.ledger.advanceTrustedClock(baseNow, baseNow);
      runtime.ledger.saveTrustState(keyset, baseNow);
      runtime.admission.applySignedPolicy(makePolicy());

      const makeClientFor = user =>
        new BotAppHandshakeClient({
          binding: user.binding,
          lease: user.signedLease,
          deviceKeyPair: user.deviceKey,
          time: getTime,
        });

      const clients = [];
      const openWs = async url => {
        const c = createWsTestClient(url);
        clients.push(c);
        await c.waitOpen();
        return c;
      };

      try {
        const { url } = await runtime.start();
        assert.ok(runtime.browser, "BotBrowserManager must be initialized when browser pack is enabled");

        const aliceWs = await openWs(url);
        const aliceAcc = await aliceWs.handshake(makeClientFor(alice), [BOT_CAP_CORE, BOT_CAP_BROWSER]);
        assert.equal(aliceAcc.t, "bot/accepted");
        assert.deepEqual(aliceAcc.context.capabilityPacks, ["core", "browser"]);

        const bobWs = await openWs(url);
        const bobAcc = await bobWs.handshake(makeClientFor(bob), [BOT_CAP_CORE, BOT_CAP_BROWSER]);
        assert.equal(bobAcc.t, "bot/accepted");

        // --- 1. Alice opens public page & captures PNG screenshot -> terminal.deliverables + cross-user read defense ---
        const shotSend = await aliceWs.rpc("bot/turn/send", {
          requestId: "m2_req_shot_1",
          text: "CASE_OPEN_AND_SCREENSHOT",
        });
        assert.equal(shotSend.ok, true);

        const shotProgress = await aliceWs.waitForFrame(
          f =>
            f.t === "bot/tool/progress" &&
            f.toolName === "bot_browser_screenshot" &&
            f.phase === "completed",
          15_000,
        );
        assert.ok(Array.isArray(shotProgress.deliverableIds) && shotProgress.deliverableIds.length === 1);
        const screenshotId = shotProgress.deliverableIds[0];

        const shotTerm = await aliceWs.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === shotSend.value.turnId,
          15_000,
        );
        assert.equal(shotTerm.status, "completed");
        assert.ok(Array.isArray(shotTerm.deliverables) && shotTerm.deliverables.length === 1);
        assert.equal(shotTerm.deliverables[0].deliverableId, screenshotId);
        assert.equal(shotTerm.deliverables[0].mimeType, "image/png");

        // Alice reads back valid PNG bytes over /bot/v1 `bot/deliverable/read`
        const pngChunks = [];
        let offset = 0;
        while (true) {
          const r = await aliceWs.rpc("bot/deliverable/read", {
            deliverableId: screenshotId,
            offset,
            length: 16 * 1024,
          });
          assert.equal(r.ok, true);
          pngChunks.push(Buffer.from(base64Decode(r.value.data)));
          offset += r.value.length;
          if (r.value.eof) break;
        }
        const pngBytes = Buffer.concat(pngChunks);
        assert.deepEqual(pngBytes.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        assert.equal(createHash("sha256").update(pngBytes).digest("hex"), shotTerm.deliverables[0].sha256);

        // Bob trying to read Alice's screenshot deliverableId MUST be denied!
        const bobStealRes = await bobWs.rpc("bot/deliverable/read", {
          deliverableId: screenshotId,
          offset: 0,
          length: 1024,
        });
        assert.equal(bobStealRes.ok, false);
        assert.ok(
          bobStealRes.error.code === "deliverable/not-found" || bobStealRes.error.code === "deliverable/forbidden",
        );

        // --- 2. Approval triage: bot_browser_download triggers confirmation card (decline, mismatch, approve, replay) ---
        // 2a. Decline download
        const dlDeclineSend = await aliceWs.rpc("bot/turn/send", {
          requestId: "m2_req_dl_decline",
          text: "CASE_DOWNLOAD_PUBLIC decline",
        });
        assert.equal(dlDeclineSend.ok, true);
        const dlCfm1 = await aliceWs.waitForFrame(f => f.t === "bot/confirm/request");
        assert.equal(dlCfm1.confirmation.toolName, "bot_browser_download");
        assert.equal(
          (
            await aliceWs.rpc("bot/confirm/respond", {
              confirmId: dlCfm1.confirmation.confirmId,
              turnId: dlCfm1.confirmation.turnId,
              toolCallId: dlCfm1.confirmation.toolCallId,
              argsDigest: dlCfm1.confirmation.argsDigest,
              decision: { approved: false, reason: "user rejected download" },
            })
          ).ok,
          true,
        );
        const dlTerm1 = await aliceWs.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === dlDeclineSend.value.turnId,
        );
        assert.equal(dlTerm1.status, "completed");
        assert.equal(dlTerm1.deliverables, undefined);
        const aliceDownloadsDir = join(dir, "bots", alice.botId, "users", alice.accountId, "downloads");
        assert.equal(readdirSync(aliceDownloadsDir).length, 0, "declined download must not write to downloads/");

        // 2b. Approve download (with tampered argsDigest & replay rejection)
        const dlApproveSend = await aliceWs.rpc("bot/turn/send", {
          requestId: "m2_req_dl_approve",
          text: "CASE_DOWNLOAD_PUBLIC approve",
        });
        assert.equal(dlApproveSend.ok, true);
        const dlCfm2 = await aliceWs.waitForFrame(f => f.t === "bot/confirm/request");

        // Tampered argsDigest rejected without consuming
        const badDigest = await aliceWs.rpc("bot/confirm/respond", {
          confirmId: dlCfm2.confirmation.confirmId,
          turnId: dlCfm2.confirmation.turnId,
          toolCallId: dlCfm2.confirmation.toolCallId,
          argsDigest: "f".repeat(64),
          decision: { approved: true },
        });
        assert.equal(badDigest.ok, false);
        assert.equal(badDigest.error.code, "confirm/mismatch");

        // Valid approval executes controlled download
        const goodApprove = await aliceWs.rpc("bot/confirm/respond", {
          confirmId: dlCfm2.confirmation.confirmId,
          turnId: dlCfm2.confirmation.turnId,
          toolCallId: dlCfm2.confirmation.toolCallId,
          argsDigest: dlCfm2.confirmation.argsDigest,
          decision: { approved: true },
        });
        assert.equal(goodApprove.ok, true);

        // Replay rejected (single-use)
        const replayRes = await aliceWs.rpc("bot/confirm/respond", {
          confirmId: dlCfm2.confirmation.confirmId,
          turnId: dlCfm2.confirmation.turnId,
          toolCallId: dlCfm2.confirmation.toolCallId,
          argsDigest: dlCfm2.confirmation.argsDigest,
          decision: { approved: true },
        });
        assert.equal(replayRes.ok, false);
        assert.equal(replayRes.error.code, "confirm/already-consumed");

        const dlTerm2 = await aliceWs.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === dlApproveSend.value.turnId,
          15_000,
        );
        assert.equal(dlTerm2.status, "completed");
        assert.ok(Array.isArray(dlTerm2.deliverables) && dlTerm2.deliverables.length === 1);
        assert.equal(dlTerm2.deliverables[0].fileName, "report.txt");
        assert.equal(dlTerm2.deliverables[0].sha256, downloadSha);
        assert.equal(readdirSync(aliceDownloadsDir).length, 1);

        const dlReadRes = await aliceWs.rpc("bot/deliverable/read", {
          deliverableId: dlTerm2.deliverables[0].deliverableId,
          offset: 0,
          length: 4096,
        });
        assert.equal(dlReadRes.ok, true);
        assert.deepEqual(Buffer.from(base64Decode(dlReadRes.value.data)), downloadPayload);

        // --- 3. SSRF & file:// fail-closed directly -> ZERO confirmation cards generated ---
        aliceWs.drainQueued();
        for (const [reqId, promptCase] of [
          ["m2_req_ssrf_open", "CASE_SSRF_OPEN"],
          ["m2_req_ssrf_dl_file", "CASE_SSRF_DOWNLOAD_FILE"],
          ["m2_req_ssrf_dl_lb", "CASE_SSRF_DOWNLOAD_LOOPBACK"],
        ]) {
          const r = await aliceWs.rpc("bot/turn/send", { requestId: reqId, text: promptCase });
          assert.equal(r.ok, true);
          const seenFrames = [];
          while (true) {
            const ev = await aliceWs.waitForFrame(
              f => f.turnId === r.value.turnId || f.t === "bot/confirm/request",
              10_000,
            );
            seenFrames.push(ev);
            assert.notEqual(
              ev.t,
              "bot/confirm/request",
              `SSRF/file:// case ${promptCase} MUST NEVER emit a confirmation card!`,
            );
            if (ev.t === "bot/turn/terminal") break;
          }
          assert.equal(
            runtime.ledger.listPendingConfirmations(alice.botId, alice.accountId, currentNow).length,
            0,
          );
        }
        assert.equal(secretInternalHits, 0);

        // --- 4. Revocation suspension + Bob unaffected + purgeUserData closed loop ---
        // Create an active schedule for Alice AND open a browser context for Bob too
        const aliceSchedRes = await aliceWs.rpc("bot/schedule/create", {
          name: "alice-browser-watch",
          cron: "0 9 * * *",
          prompt: "Check public page",
        });
        assert.equal(aliceSchedRes.ok, true);
        const aliceSchedId = aliceSchedRes.value.schedule.scheduleId;

        const bobOpen1 = await bobWs.rpc("bot/turn/send", {
          requestId: "m2_req_bob_1",
          text: "CASE_BOB_OPEN_ARTICLE",
        });
        assert.equal(bobOpen1.ok, true);
        const bobTerm1 = await bobWs.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === bobOpen1.value.turnId,
          15_000,
        );
        assert.equal(bobTerm1.status, "completed");

        assert.equal(runtime.browser.hasActiveContext(alice.botId, alice.accountId), true);
        assert.equal(runtime.browser.hasActiveContext(bob.botId, bob.accountId), true);
        assert.equal(runtime.browser.proxy.hasContextCredentials(`${alice.botId}:${alice.accountId}`), true);

        // Start in-flight turn for Alice
        const aliceRevTurn = await aliceWs.rpc("bot/turn/send", {
          requestId: "m2_req_alice_inflight",
          text: "CASE_ALICE_IN_FLIGHT_BROWSER",
        });
        assert.equal(aliceRevTurn.ok, true);
        await aliceWs.waitForFrame(f => f.t === "bot/turn/delta" && f.delta === "alice-browsing...");

        // Revoke ONLY Alice's BotGrant & enforce policy immediately!
        runtime.admission.applySignedPolicy(makePolicy({ status: "revoked", grantEpoch: 2 }));
        releaseAliceRevokeTurn?.();
        const revokedCount = await runtime.server.enforcePolicyNow();
        assert.ok(revokedCount >= 1);

        const revokedFrame = await aliceWs.waitForFrame(f => f.t === "bot/access/revoked");
        assert.equal(revokedFrame.reason, "grant_revoked");
        assert.equal(revokedFrame.accountId, alice.accountId);
        await aliceWs.waitClose();

        // Alice's browser context closed, proxy credentials revoked, and schedules paused!
        assert.equal(runtime.browser.hasActiveContext(alice.botId, alice.accountId), false);
        assert.equal(runtime.browser.proxy.hasContextCredentials(`${alice.botId}:${alice.accountId}`), false);
        assert.equal(runtime.ledger.getScheduleOwner(aliceSchedId)?.status, "paused");

        // Bob's browser context, proxy credentials, and live WS session remain 100% UNAFFECTED!
        assert.equal(runtime.browser.hasActiveContext(bob.botId, bob.accountId), true);
        assert.equal(runtime.browser.proxy.hasContextCredentials(`${bob.botId}:${bob.accountId}`), true);
        const bobOpen2 = await bobWs.rpc("bot/turn/send", {
          requestId: "m2_req_bob_2",
          text: "CASE_BOB_OPEN_ARTICLE",
        });
        assert.equal(bobOpen2.ok, true);
        const bobTerm2 = await bobWs.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === bobOpen2.value.turnId,
          15_000,
        );
        assert.equal(bobTerm2.status, "completed");

        // Purge Alice's data -> browser-profile/, downloads/, and user sandbox completely deleted; Bob untouched!
        const aliceUserDir = join(dir, "bots", alice.botId, "users", alice.accountId);
        const bobUserDir = join(dir, "bots", bob.botId, "users", bob.accountId);
        assert.equal(existsSync(join(aliceUserDir, "browser-profile")), true);
        assert.equal(existsSync(aliceDownloadsDir), true);

        await runtime.engine.purgeUserData(alice.botId, alice.accountId);
        assert.equal(existsSync(aliceUserDir), false, "Alice sandbox + browser-profile + downloads must be purged");
        assert.equal(existsSync(join(bobUserDir, "browser-profile")), true, "Bob profile must stay intact");
        assert.ok(
          runtime.ledger.listAudit(100).some(a => a.event === "user.purged" && a.accountId === alice.accountId),
        );
      } finally {
        for (const c of clients) c.close();
        await runtime.stop();
        await publicServer.close();
        await secretServer.close();
        await removeEngineFixtureDir(dir);
      }
    },
  );
});

async function runTurn(client, requestId, text = "hello") {
  const sent = await client.rpc("bot/turn/send", { requestId, text });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  const terminal = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sent.value.turnId, 15_000);
  assert.equal(terminal.status, "completed");
}

test("attachment turns send image bytes and file-only facts through the actual HTTP model adapter", async t => {
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const imageUrl = `data:image/png;base64,${image.toString("base64")}`;
  const fact = "The project safe word is JASMINE-2749.";
  const bodies = [];
  const provider = createHttpServer((req, res) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      bodies.push(body);
      const wire = JSON.stringify(body.messages);
      const answer = wire.includes(fact) ? "JASMINE-2749" : wire.includes(imageUrl) ? "image received" : "plain turn";
      const chunk = (delta, finish, extra = {}) => `data: ${JSON.stringify({
        id: "chatcmpl-attachment", object: "chat.completion.chunk", created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason: finish }], ...extra,
      })}\n\n`;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const needsApproval = wire.includes("CASE_ATTACHMENT_APPROVAL") && body.messages.at(-1)?.role !== "tool";
      if (needsApproval) {
        res.write(chunk({ role: "assistant", tool_calls: [{
          index: 0, id: "attachment-approval", type: "function", function: {
            name: "bot_schedule_create",
            arguments: JSON.stringify({ name: "attachment-schedule", cron: "0 8 * * *", prompt: "Daily digest" }),
          },
        }] }, null));
      } else {
        res.write(chunk({ role: "assistant", content: answer }, null));
      }
      res.write(chunk({}, needsApproval ? "tool_calls" : "stop", { usage: { prompt_tokens: 13, completion_tokens: 2, total_tokens: 15 } }));
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
  t.after(() => provider.close());
  const textModel = "mockprov/text";
  const visionModel = "mockprov/vision";
  const models = [textModel, visionModel];
  const fx = createE2eHarness(async () => {}, {
    realModels: true,
    providers: { mockprov: { providerId: "mockprov", apiKey: "k", baseUrl: `http://127.0.0.1:${provider.address().port}/v1` } },
    botPatch: { defaultModel: textModel, allowedModels: models, modelInputModalities: { [visionModel]: ["text", "image"] } },
  });
  t.after(() => fx.cleanup());
  fx.runtime.admission.applySignedPolicy(fx.makePolicy({ bots: [{
    botId: fx.botId, status: "enabled", definitionRevision: 1, allowedModels: models, capabilityPacks: ["core", "search"],
  }] }));
  const { url } = await fx.runtime.start();
  const client = createWsTestClient(url);
  t.after(() => client.close());
  await client.waitOpen();
  await client.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_SCHEDULES, BOT_CAP_TURN_SOURCES]);

  const upload = async (uploadId, fileName, mimeType, data) => {
    const sha256 = createHash("sha256").update(data).digest("hex");
    assert.equal((await client.rpc("bot/attachment/begin", { uploadId, fileName, mimeType, totalBytes: data.length, sha256 })).ok, true);
    assert.equal((await client.rpc("bot/attachment/chunk", { uploadId, seq: 0, data: base64Encode(data) })).ok, true);
    const committed = await client.rpc("bot/attachment/commit", { uploadId, sha256 });
    assert.equal(committed.ok, true);
    return committed.value.attachment;
  };
  const send = async args => {
    const sent = await client.rpc("bot/turn/send", args);
    assert.equal(sent.ok, true, JSON.stringify(sent));
    const terminal = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sent.value.turnId);
    assert.equal(terminal.status, "completed", JSON.stringify(terminal));
    assert.equal(terminal.usage.totalTokens, 15);
    return terminal;
  };

  const picture = await upload("att_picture", "picture.png", "image/png", image);
  const unsupportedArgs = { requestId: "image_text_model", text: "Describe the picture", attachments: [picture] };
  const rejected = await client.rpc("bot/turn/send", unsupportedArgs);
  assert.equal(rejected.error.code, "capability/unavailable");
  assert.equal(fx.runtime.ledger.getTurnByRequestId(fx.botId, fx.accountId, unsupportedArgs.requestId), null);
  assert.equal(bodies.length, 0);

  const pictureArgs = { ...unsupportedArgs, modelOverride: visionModel };
  const pictureTurn = await send(pictureArgs);
  assert.equal(pictureTurn.text, "image received");
  assert.deepEqual(pictureTurn.sources, [{ kind: "attachment", label: "picture.png" }]);
  const picturePayload = bodies[0].messages.filter(message => message.role === "user").flatMap(message => message.content);
  assert.equal(picturePayload.find(part => part.type === "image_url")?.image_url.url, imageUrl);
  // A settled request is replayable even when the committed file is unavailable later.
  unlinkSync(join(fx.dir, "bots", fx.botId, "users", fx.accountId, "attachments", `${picture.attachmentId}.bin`));
  const replay = await client.rpc("bot/turn/send", pictureArgs);
  assert.equal(replay.value.replayed, true);
  assert.equal(replay.value.turnId, pictureTurn.turnId);
  assert.equal(bodies.length, 1);

  const document = await upload("att_fact", "fact.txt", "text/plain", Buffer.from(fact));
  const fileTurn = await send({ requestId: "file_only_fact", text: "", attachments: [document] });
  assert.equal(fileTurn.text, "JASMINE-2749");
  const documentWire = JSON.stringify(bodies[1].messages);
  assert.ok(documentWire.includes(fact));
  assert.equal(documentWire.includes(imageUrl), false);

  await runTurn(client, "without_attachments");
  const laterWire = JSON.stringify(bodies[2].messages);
  assert.equal(laterWire.includes(imageUrl), false);
  assert.equal(laterWire.includes(fact), false);
  assert.ok(laterWire.includes("fact.txt"));
  const history = await client.rpc("bot/history", { limit: 20 });
  assert.equal(history.ok, true);
  assert.deepEqual(history.value.items.find(item => item.messageId === fileTurn.assistantMessageId)?.sources,
    [{ kind: "attachment", label: "fact.txt" }]);
  const savedUserContent = JSON.stringify(history.value.items.filter(item => item.role === "user"));
  assert.ok(savedUserContent.includes("picture.png") && savedUserContent.includes("fact.txt"));
  assert.equal(savedUserContent.includes(image.toString("base64")), false);
  assert.equal(savedUserContent.includes(fact), false);
  const assertCleanStorage = () => {
    for (const name of readdirSync(fx.dir).filter(name => name.startsWith("mastra.sqlite"))) {
      const db = readFileSync(join(fx.dir, name));
      assert.equal(db.includes(image.toString("base64")), false, `${name} retained image bytes`);
      assert.equal(db.includes(fact), false, `${name} retained document content`);
    }
  };
  assertCleanStorage();

  const approvalPicture = await upload("att_approval_picture", "schedule.png", "image/png", image);
  const approvalTurn = await client.rpc("bot/turn/send", {
    requestId: "attachment_approval", text: "CASE_ATTACHMENT_APPROVAL please create a schedule", modelOverride: visionModel, attachments: [approvalPicture],
  });
  assert.equal(approvalTurn.ok, true);
  const { confirmation } = await client.waitForFrame(frame => frame.t === "bot/confirm/request");
  assertCleanStorage();
  assert.equal((await client.rpc("bot/confirm/respond", {
    confirmId: confirmation.confirmId, turnId: confirmation.turnId, toolCallId: confirmation.toolCallId,
    argsDigest: confirmation.argsDigest, decision: { approved: false },
  })).ok, true);
  const resumed = await client.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === approvalTurn.value.turnId);
  assert.equal(resumed.status, "completed", JSON.stringify(resumed));
  assert.equal(resumed.text, "image received");
  assert.ok(JSON.stringify(bodies[3].messages).includes(imageUrl));
  assert.ok(JSON.stringify(bodies[4].messages).includes(imageUrl));
  assertCleanStorage();
});

describe("Bot reasoning effort (bot/v1/reasoning)", () => {
  test("model/set gates the effort on the negotiated cap, validates it per model, and the turn forwards it", async t => {
    const calls = [];
    const fx = createE2eHarness(async (controller, options) => {
      calls.push(options.providerOptions);
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "t1" });
      controller.enqueue({ type: "text-delta", id: "t1", delta: "ok" });
      controller.enqueue({ type: "text-end", id: "t1" });
      controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 } });
    }, { botPatch: { modelReasoningEfforts: { "mock/model-a": ["low", "high"] } } });
    t.after(() => fx.cleanup());
    const { url } = await fx.runtime.start();
    const open = async (caps) => {
      const client = createWsTestClient(url);
      t.after(() => client.close());
      await client.waitOpen();
      const accepted = await client.handshake(fx.makeAppClient(), caps);
      assert.equal(accepted.t, "bot/accepted");
      return { client, context: accepted.context };
    };

    // Without the cap the context carries no reasoning keys and an effort is refused.
    const legacy = await open([BOT_CAP_CORE, BOT_CAP_SEARCH]);
    assert.equal("modelEfforts" in legacy.context, false);
    assert.equal("selectedReasoningEffort" in legacy.context, false);
    assert.equal("modelOptions" in legacy.context, false);
    assert.equal((await legacy.client.rpc("bot/model/options", {})).error.code, "capability/unavailable");
    const refused = await legacy.client.rpc("bot/model/set", { model: "mock/model-a", reasoningEffort: "low" });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "capability/unavailable");
    const plain = await legacy.client.rpc("bot/model/set", { model: "mock/model-a" });
    assert.deepEqual(plain.value, { model: "mock/model-a" });

    const { client, context } = await open([BOT_CAP_CORE, BOT_CAP_SEARCH, BOT_CAP_REASONING]);
    assert.ok(context.negotiatedCaps.includes(BOT_CAP_REASONING));
    assert.deepEqual(context.modelEfforts, { "mock/model-a": ["low", "high"] });
    assert.equal(context.selectedReasoningEffort, null);

    assert.equal((await client.rpc("bot/model/set", { model: "mock/model-a", reasoningEffort: "medium" })).error.code, "protocol/args-invalid");
    assert.equal((await client.rpc("bot/model/set", { model: "mock/model-b", reasoningEffort: "low" })).error.code, "protocol/args-invalid");
    assert.equal((await client.rpc("bot/model/set", { model: "evil/unlisted", reasoningEffort: "low" })).error.code, "turn/model-not-allowed");

    const high = await client.rpc("bot/model/set", { model: "mock/model-a", reasoningEffort: "high" });
    assert.deepEqual(high.value, { model: "mock/model-a", reasoningEffort: "high" });
    await runTurn(client, "req_effort_high");
    const expected = { reasoningEffort: "high" };
    assert.deepEqual(calls[0], { openai: expected, "openai-compatible": expected, mock: expected });

    // A reconnect reports the stored selection (a newer connection supersedes the older one).
    const again = await open([BOT_CAP_CORE, BOT_CAP_REASONING]);
    assert.equal(again.context.selectedModel, "mock/model-a");
    assert.equal(again.context.selectedReasoningEffort, "high");

    // Switching the model without an effort clears it, and the turn sends no provider options.
    assert.deepEqual((await again.client.rpc("bot/model/set", { model: "mock/model-b" })).value, { model: "mock/model-b" });
    await runTurn(again.client, "req_effort_cleared");
    assert.equal(calls[1], undefined);
    const cleared = await open([BOT_CAP_CORE, BOT_CAP_REASONING]);
    assert.equal(cleared.context.selectedReasoningEffort, null);

    // A value outside the protocol enum is a malformed frame: the connection gets an error frame and is closed.
    cleared.client.send({ t: "req", id: "bad_effort", method: "bot/model/set", args: { model: "mock/model-a", reasoningEffort: "bogus" } });
    const malformed = await cleared.client.waitForFrame(f => f.t === "error");
    assert.equal(malformed.error.code, "protocol/args-invalid");
  });

  test("the stored effort is re-validated against the current definition at turn time", async t => {
    const calls = [];
    const fx = createE2eHarness(async (controller, options) => {
      calls.push(options.providerOptions);
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
    }, { botPatch: { modelReasoningEfforts: { "mock/model-a": ["low", "high"] } } });
    t.after(() => fx.cleanup());
    const { url } = await fx.runtime.start();
    const client = createWsTestClient(url);
    t.after(() => client.close());
    await client.waitOpen();
    await client.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_REASONING]);
    assert.equal((await client.rpc("bot/model/set", { model: "mock/model-a", reasoningEffort: "high" })).ok, true);
    // An effort the definition no longer offers (config edited while the preference stays stored).
    fx.runtime.ledger.setUserModel(fx.botId, fx.accountId, "mock/model-a", ["mock/model-a"], Date.now(), "xhigh");
    await runTurn(client, "req_effort_stale");
    assert.equal(calls[0], undefined);
  });

  test("live model capabilities are usable on the same socket and stay within the account allowlist", async t => {
    const calls = [];
    const fx = createE2eHarness(async (controller, options) => {
      calls.push(options.providerOptions);
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
    });
    t.after(() => fx.cleanup());
    const { url } = await fx.runtime.start();
    const client = createWsTestClient(url);
    t.after(() => client.close());
    await client.waitOpen();
    const { context } = await client.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_REASONING, BOT_CAP_MODEL_OPTIONS]);
    assert.equal(context.modelOptions, true);
    assert.deepEqual(context.modelEfforts, {});
    assert.deepEqual(parseBotModelOptions((await client.rpc("bot/model/options", {})).value).imageModels, []);

    fx.runtime.modelCatalog.replaceStaticModels([
      { id: "mock/model-a", inputModalities: ["text", "image"], reasoningEfforts: ["none", "low", "high", "max"] },
      { id: "mock/model-b" },
      { id: "mock/unassigned", inputModalities: ["text", "image"], reasoningEfforts: ["high"] },
    ]);
    const options = parseBotModelOptions((await client.rpc("bot/model/options", {})).value);
    assert.deepEqual(options.modelCatalog, ["mock/model-a", "mock/model-b"]);
    assert.deepEqual(options.modelEfforts, { "mock/model-a": ["none", "low", "high", "max"] });
    assert.deepEqual(options.imageModels, ["mock/model-a"]);
    assert.ok(options.attachmentMimeTypes.includes("image/png"));
    assert.equal((await client.rpc("bot/model/set", { model: "mock/unassigned", reasoningEffort: "high" })).error.code, "turn/model-not-allowed");
    assert.equal((await client.rpc("bot/model/set", { model: "mock/model-a", reasoningEffort: "high" })).ok, true);
    assert.equal(parseBotModelOptions((await client.rpc("bot/model/options", {})).value).selectedReasoningEffort, "high");
    await runTurn(client, "req_live_effort");
    assert.equal(calls[0].openai.reasoningEffort, "high");

    fx.runtime.modelCatalog.replaceStaticModels([{ id: "mock/model-a", reasoningEfforts: ["low"] }, { id: "mock/model-b" }]);
    const changed = parseBotModelOptions((await client.rpc("bot/model/options", {})).value);
    assert.equal(changed.selectedModel, "mock/model-a");
    assert.equal(changed.selectedReasoningEffort, null);
    assert.deepEqual(changed.imageModels, []);
    assert.ok(!changed.attachmentMimeTypes.includes("image/png"));
    assert.equal((await client.rpc("bot/model/set", { model: "mock/model-a", reasoningEffort: "high" })).error.code, "protocol/args-invalid");
    await runTurn(client, "req_removed_effort");
    assert.equal(calls[1], undefined);
  });

  test("a personal Bot inherits the efforts and keeps its metered output cap alongside them", async t => {
    let call;
    const fx = createE2eHarness(async (controller, options) => {
      call = options;
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "t1" });
      controller.enqueue({ type: "text-delta", id: "t1", delta: "ok" });
      controller.enqueue({ type: "text-end", id: "t1" });
      controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } });
    }, { personal: true, defaultQuotas: { maxDailyTokens: 4_000 }, botPatch: { modelReasoningEfforts: { "mock/model-a": ["low", "high"] } } });
    t.after(() => fx.cleanup());
    const { url } = await fx.runtime.start();
    const client = createWsTestClient(url);
    t.after(() => client.close());
    await client.waitOpen();
    const accepted = await client.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_REASONING]);
    assert.deepEqual(accepted.context.negotiatedCaps, [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_REASONING]);
    assert.deepEqual(accepted.context.modelEfforts, { "mock/model-a": ["low", "high"] });
    assert.deepEqual((await client.rpc("bot/model/set", { model: "mock/model-a", reasoningEffort: "low" })).value,
      { model: "mock/model-a", reasoningEffort: "low" });
    await runTurn(client, "req_personal_effort");
    assert.equal(call.providerOptions.openai.reasoningEffort, "low");
    assert.equal(call.providerOptions["openai-compatible"].reasoningEffort, "low");
    assert.ok(Number.isInteger(call.maxOutputTokens) && call.maxOutputTokens > 0, "personal output cap must still apply");
  });

  test("an OpenAI-compatible provider receives reasoning_effort in the request body", async t => {
    const bodies = [];
    const provider = createHttpServer((req, res) => {
      const chunks = [];
      req.on("data", chunk => chunks.push(chunk));
      req.on("end", () => {
        bodies.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta, finish, extra = {}) => `data: ${JSON.stringify({
          id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "reason-1",
          choices: [{ index: 0, delta, finish_reason: finish }], ...extra,
        })}\n\n`;
        res.write(chunk({ role: "assistant", content: "ok" }, null));
        res.write(chunk({}, "stop", { usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }));
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
    t.after(() => provider.close());
    const model = "mockprov/reason-1";
    const fx = createE2eHarness(async () => {}, {
      realModels: true,
      providers: { mockprov: { providerId: "mockprov", apiKey: "k", baseUrl: `http://127.0.0.1:${provider.address().port}/v1` } },
      botPatch: { defaultModel: model, allowedModels: [model], modelReasoningEfforts: { [model]: ["low", "high"] } },
    });
    t.after(() => fx.cleanup());
    fx.runtime.admission.applySignedPolicy(fx.makePolicy({ bots: [{
      botId: fx.botId, status: "enabled", definitionRevision: 1, allowedModels: [model], capabilityPacks: ["core", "search"],
    }] }));
    const { url } = await fx.runtime.start();
    const client = createWsTestClient(url);
    t.after(() => client.close());
    await client.waitOpen();
    await client.handshake(fx.makeAppClient(), [BOT_CAP_CORE, BOT_CAP_REASONING]);
    assert.equal((await client.rpc("bot/model/set", { model, reasoningEffort: "high" })).ok, true);
    await runTurn(client, "req_http_high");
    assert.equal(bodies.length, 1);
    assert.match(bodies[0].url, /\/chat\/completions$/);
    assert.equal(bodies[0].body.reasoning_effort, "high");

    assert.equal((await client.rpc("bot/model/set", { model })).ok, true);
    await runTurn(client, "req_http_default");
    assert.equal(bodies.length, 2);
    assert.equal("reasoning_effort" in bodies[1].body, false);
  });
});

const groupCaps = [BOT_CAP_CORE, BOT_CAP_GROUPS];
const groupChainTerminal = chainId => f => f.t === "bot/group/chain/terminal" && f.chainId === chainId;

async function groupRpc(client, method, args) {
  const result = await client.rpc(method, args);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const parsed = parseBotGroupRpcResult(method, result.value);
  assert.ok(parsed, `Invalid ${method} result ${JSON.stringify(result.value)}`);
  return parsed;
}

async function groupConnect(t, url, appClient, caps = groupCaps) {
  const ws = createWsTestClient(url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const accepted = await ws.handshake(appClient, caps);
  assert.equal(accepted.t, "bot/accepted", JSON.stringify(accepted));
  assert.equal(accepted.context.groups?.enabled === true, caps.includes(BOT_CAP_GROUPS));
  return ws;
}

function finishGroupModel(controller, id) {
  controller.enqueue({ type: "text-end", id });
  controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 } });
}

test("group WSS resolves MCP with the speaker's personal group read permission", async t => {
  const speaker = { botId: "bot_atlas_reader", name: "Reader" };
  const readOnlyTools = [], writeTools = [], mounted = [], lists = [];
  const endpoint = "https://example.org/atlas";
  const fx = createE2eHarness((controller, options) => {
    mounted.push((options.tools ?? []).map(tool => tool.name).filter(name => name.startsWith("mcp_")));
    const id = `group_mcp_${mounted.length}`;
    controller.enqueue({ type: "stream-start", warnings: [] });
    controller.enqueue({ type: "text-start", id });
    controller.enqueue({ type: "text-delta", id, delta: "ok" });
    finishGroupModel(controller, id);
  }, {
    moreBots: [speaker, { botId: "bot_atlas_peer", name: "Peer" }], p2: { mcp: { readOnlyTools, writeTools } },
    mcp: { encryptionKey: randomBytes(32), allowPrivateHosts: true, async fetch(input, init) {
      const { id, method, params } = JSON.parse(init.body);
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/list") lists.push(String(input));
      const result = method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
        : { tools: ["lookup", "update"].map(name => ({ name, inputSchema: { type: "object", properties: {} } })) };
      return Response.json({ jsonrpc: "2.0", id, result });
    } },
  });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const ws = await groupConnect(t, url, fx.makeAppClient(), [...groupCaps, BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_MCP_CONNECTIONS]);
  const routing = t.mock.method(fx.runtime.connectorStatusRegistry, "collect");
  const { group: { groupId } } = await groupRpc(ws, "bot/group/create", {
    title: "Group", botIds: [speaker.botId, "bot_atlas_peer"], routingMode: "auto", maxChainReplies: 1,
  });
  const created = await ws.rpc("bot/mcp/connection", { action: "create", name: "Atlas", url: endpoint, authMode: "none" });
  assert.equal(created.ok, true, JSON.stringify(created));
  const { serverId } = created.value.server;
  readOnlyTools.push({ serverId, url: endpoint, name: "lookup", arguments: [] });
  writeTools.push({ serverId, url: endpoint, name: "update", command: "更新 Atlas 库存", arguments: [] });
  const send = async (text, mentions) => {
    const sent = await groupRpc(ws, "bot/group/turn/send", { groupId, requestId: `req_group_mcp_${mounted.length}`, text, mentions });
    assert.equal((await ws.waitForFrame(groupChainTerminal(sent.chainId))).status, "completed");
  };
  for (const [expectedRevision, groupRead] of [[1, false], [2, true], [3, false]]) {
    const preview = await ws.rpc("bot/connector/access", { schemaVersion: 1, action: "preview", target: { app: "mcp", instance: serverId },
      expectedRevision, change: { kind: "service", policy: { service: "mcp", actions: ["read", "write"], resource: { kind: "account" }, groupRead, scheduleRead: false } } });
    assert.equal(preview.ok, true, JSON.stringify(preview));
    const applied = await ws.rpc("bot/connector/access", { schemaVersion: 1, action: "apply", previewId: preview.value.previewId,
      expectedRevision, operationId: `op_${randomBytes(16).toString("base64url")}` });
    assert.equal(applied.value.state, "applied");
    lists.length = 0;
    routing.mock.resetCalls();
    await send("查看 Atlas 库存");
    assert.deepEqual(mounted.at(-1), groupRead ? ["mcp_atlas_lookup"] : []);
    assert.equal(routing.mock.calls.length, 2);
    for (const call of routing.mock.calls) {
      assert.equal(call.arguments[0].scene, "personal_group");
      assert.equal((await call.result).some(item => item.label === "MCP · Atlas"), groupRead);
    }
    await send("更新 Atlas 库存", [speaker.botId]);
    assert.deepEqual(mounted.at(-1), []);
    assert.equal(lists.length, groupRead ? 1 : 0);
  }
});

test("personal group sends carry the account display name only after the node confirms support", async t => {
  const first = { botId: "bot_name_a", name: "Name A" };
  const second = { botId: "bot_name_b", name: "Name B" };
  const prompts = [];
  const fx = createE2eHarness(async (controller, options) => {
    prompts.push(JSON.stringify(options.prompt));
    const id = `named-${prompts.length}`;
    controller.enqueue({ type: "stream-start", warnings: [] });
    controller.enqueue({ type: "text-start", id });
    controller.enqueue({ type: "text-delta", id, delta: "ok" });
    finishGroupModel(controller, id);
  }, { moreBots: [first, second] });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const named = createWsTestClient(url);
  t.after(() => named.close());
  await named.waitOpen();
  const accepted = await named.handshake(fx.makeAppClient(), [...groupCaps, BOT_CAP_GROUP_SENDER_NAME]);
  assert.equal(accepted.context.groupSenderName, true);
  assert.ok(accepted.context.negotiatedCaps.includes(BOT_CAP_GROUP_SENDER_NAME));
  const legacy = createWsTestClient(url);
  t.after(() => legacy.close());
  await legacy.waitOpen();
  assert.equal(Object.hasOwn((await legacy.handshake(fx.makeAppClient(), groupCaps)).context, "groupSenderName"), false);
  const { group: { groupId } } = await groupRpc(named, "bot/group/create", { title: "Names", botIds: [first.botId, second.botId] });
  const sent = await groupRpc(named, "bot/group/turn/send", { groupId, requestId: "req_named", text: "你是谁", mentions: [first.botId], senderName: "阿成" });
  await named.waitForFrame(groupChainTerminal(sent.chainId));
  const plain = await groupRpc(named, "bot/group/turn/send", { groupId, requestId: "req_unnamed", text: "再说一次", mentions: [first.botId] });
  await named.waitForFrame(groupChainTerminal(plain.chainId));
  const history = await groupRpc(named, "bot/group/history", { groupId });
  const accounts = history.items.filter(item => item.senderKind === "account");
  assert.deepEqual(accounts.map(item => item.senderName).sort(), ["群主", "阿成"].sort());
  assert.match(prompts.join("\n"), /阿成/);
});

test("group WSS scopes the anchor, orders mentions, resumes a peer's stream and keeps one durable timeline", async t => {
  const first = { botId: "bot_architecture", name: "Architecture", avatar: "whale:blue" };
  const second = { botId: "bot_qa", name: "Quality" };
  const other = { botId: "bot_other_account", name: "Outside", accountId: `acc_${b64urlEncode(randomBytes(16))}` };
  const delayFirst = Promise.withResolvers();
  const prompts = [];
  const fx = createE2eHarness(async (controller, options) => {
    prompts.push(JSON.stringify(options.prompt));
    const id = `group-${prompts.length}`;
    controller.enqueue({ type: "stream-start", warnings: [] });
    controller.enqueue({ type: "text-start", id });
    controller.enqueue({ type: "text-delta", id, delta: prompts.length === 1 ? "first completed reply" : "second reply" });
    if (prompts.length === 1) await delayFirst.promise;
    finishGroupModel(controller, id);
  }, { moreBots: [first, second, other] });
  t.after(() => { delayFirst.resolve(); return fx.cleanup(); });
  const { url } = await fx.runtime.start();
  const client = await groupConnect(t, url, fx.makeAppClient());
  const legacy = await groupConnect(t, url, fx.makeAppClient(), [BOT_CAP_CORE]);
  const outsider = await groupConnect(t, url, fx.makeAppClient(other));
  assert.equal((await legacy.rpc("bot/group/list")).error.code, "capability/unavailable");
  assert.equal((await client.rpc("bot/group/create", { title: "Group", botIds: [first.botId, other.botId] })).error.code, "group/member-invalid");
  const created = await groupRpc(client, "bot/group/create", { title: "Engineering group", botIds: [first.botId, second.botId], routingMode: "all" });
  const groupId = created.group.groupId;
  assert.equal((await groupRpc(outsider, "bot/group/list")).items.length, 0);
  assert.equal((await outsider.rpc("bot/group/get", { groupId })).error.code, "group/not-found");
  assert.equal((await outsider.rpc("bot/group/turn/subscribe", { groupId })).error.code, "group/not-found");
  const input = { groupId, requestId: "req_group_1", text: "Review the spec", mentions: [second.botId, first.botId] };
  const sent = await groupRpc(client, "bot/group/turn/send", input);
  assert.equal(sent.status, "running");
  const plan = await client.waitForFrame(f => f.t === "bot/group/chain/started");
  assert.deepEqual(plan.plannedBotIds, input.mentions);
  const delta = await client.waitForFrame(f => f.t === "bot/group/turn/delta");
  assert.equal(delta.speakerBotId, second.botId);
  assert.equal((await client.rpc("bot/group/turn/send", { ...input, requestId: "req_group_busy" })).error.code, "group/busy");
  assert.equal((await client.rpc("bot/group/turn/send", { ...input, text: "changed" })).error.code, "group/conflict");
  assert.equal((await groupRpc(client, "bot/group/turn/send", input)).duplicate, true);
  assert.equal((await groupRpc(client, "bot/group/list")).items[0].running, true);
  const peer = await groupConnect(t, url, fx.makeAppClient(first));
  client.close();
  const snap = (await groupRpc(peer, "bot/group/turn/subscribe", { groupId })).activeChain;
  assert.equal(snap.chainId, sent.chainId);
  assert.equal(snap.activeTurn.speakerBotId, second.botId);
  assert.equal(snap.activeTurn.text, delta.delta);
  assert.deepEqual(snap.queuedBotIds, [first.botId]);
  delayFirst.resolve();
  assert.equal((await peer.waitForFrame(groupChainTerminal(sent.chainId))).status, "completed");
  const recent = await groupRpc(peer, "bot/group/history", { groupId, order: "recent", limit: 2 });
  assert.deepEqual(recent.items.map(m => m.senderId), [second.botId, first.botId]);
  assert.equal(recent.hasMore, true);
  assert.equal((await groupRpc(peer, "bot/group/history", { groupId, order: "recent", cursor: recent.nextCursor })).items[0].senderKind, "account");
  assert.match(prompts[1], /first completed reply/);
  assert.equal(fx.runtime.ledger.getAccountDailyUsage(fx.accountId).turnsCount, 2);
  assert.equal((await legacy.rpc("bot/history")).value.items.length, 0);
  assert.equal(legacy.drainQueued().some(f => f.t.startsWith("bot/group/")), false);
  assert.equal(outsider.drainQueued().some(f => f.t.startsWith("bot/group/")), false);
  const memory = await groupRpc(peer, "bot/group/memory/upsert", { groupId, content: "团队测试计划", pinned: true });
  assert.equal((await groupRpc(peer, "bot/group/memory/search", { groupId, query: "团队" })).items[0].memoryId, memory.item.memoryId);
  const updated = await groupRpc(peer, "bot/group/update", { groupId, expectedRevision: created.group.revision, routingMode: "mention_only" });
  assert.equal((await peer.rpc("bot/group/update", { groupId, expectedRevision: created.group.revision, title: "Stale" })).error.code, "group/conflict");
  assert.equal(updated.group.routingMode, "mention_only");
  const noMention = await groupRpc(peer, "bot/group/turn/send", { groupId, requestId: "req_no_mention", text: "Waiting" });
  assert.equal((await peer.waitForFrame(groupChainTerminal(noMention.chainId))).reason, "mention_required");
  await groupRpc(peer, "bot/group/clear", { groupId });
  assert.equal((await groupRpc(peer, "bot/group/history", { groupId })).items.length, 0);
  assert.equal((await groupRpc(peer, "bot/group/memory/list", { groupId })).total, 1);
  const replay = await groupRpc(peer, "bot/group/turn/send", input);
  assert.deepEqual({ ...replay }, { chainId: sent.chainId, status: "completed", duplicate: true });
  await groupRpc(peer, "bot/group/delete", { groupId });
  assert.equal((await peer.rpc("bot/group/memory/list", { groupId })).error.code, "group/not-found");
});

test("group WSS interrupts a revoked speaker, preserves its peers, and cancels the whole next queue", async t => {
  const first = { botId: "bot_revoked_peer", name: "First" };
  const second = { botId: "bot_surviving_peer", name: "Second" };
  const third = { botId: "bot_queued_peer", name: "Third" };
  let calls = 0;
  const fx = createE2eHarness(async (controller, options) => {
    const call = ++calls;
    const id = `reply-${call}`;
    controller.enqueue({ type: "stream-start", warnings: [] });
    controller.enqueue({ type: "text-start", id });
    controller.enqueue({ type: "text-delta", id, delta: `reply ${call}` });
    if (call === 1 || call === 3 || call === 4) {
      const signal = options.abortSignal;
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      return;
    }
    finishGroupModel(controller, id);
  }, { moreBots: [first, second, third] });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const client = await groupConnect(t, url, fx.makeAppClient());
  const groupId = (await groupRpc(client, "bot/group/create", { title: "Policy group", botIds: [first.botId, second.botId, third.botId] })).group.groupId;
  const run = await groupRpc(client, "bot/group/turn/send", { groupId, requestId: "req_revoke", text: "Discuss", mentions: [first.botId, second.botId] });
  await client.waitForFrame(f => f.t === "bot/group/turn/delta" && f.speakerBotId === first.botId);
  const permission = fx.makePolicy();
  fx.runtime.admission.applySignedPolicy(fx.makePolicy({ grants: permission.payload.grants.map(grant => grant.botId === first.botId
    ? { ...grant, status: "revoked", grantEpoch: 2 } : grant) }));
  await fx.runtime.server.enforcePolicyNow();
  const completion = await client.waitForFrame(groupChainTerminal(run.chainId));
  assert.equal(completion.status, "partial");
  const detail = await groupRpc(client, "bot/group/get", { groupId });
  assert.equal(detail.members.find(m => m.botId === first.botId).status, "removed");
  assert.deepEqual((await groupRpc(client, "bot/group/history", { groupId })).items.map(m => m.senderId), [fx.accountId, second.botId]);
  const next = await groupRpc(client, "bot/group/turn/send", { groupId, requestId: "req_cancel", text: "Stop after first delta", mentions: [second.botId, third.botId] });
  await client.waitForFrame(f => f.t === "bot/group/turn/delta" && f.chainId === next.chainId);
  assert.equal((await groupRpc(client, "bot/group/turn/cancel", { groupId, chainId: next.chainId })).cancelled, true);
  assert.equal((await client.waitForFrame(groupChainTerminal(next.chainId))).status, "cancelled");
  assert.equal(calls, 3);

  const nextGroupId = (await groupRpc(client, "bot/group/create", { title: "Anchor as speaker", botIds: [fx.botId, second.botId] })).group.groupId;
  const watcher = await groupConnect(t, url, fx.makeAppClient(second));
  await groupRpc(watcher, "bot/group/turn/subscribe", { groupId: nextGroupId });
  const anchorRun = await groupRpc(client, "bot/group/turn/send", { groupId: nextGroupId, requestId: "req_anchor_revoked",
    text: "Follow up", mentions: [fx.botId, second.botId] });
  await watcher.waitForFrame(f => f.t === "bot/group/turn/delta" && f.chainId === anchorRun.chainId && f.speakerBotId === fx.botId);
  const current = fx.runtime.admission.loadFreshPolicy().policy;
  fx.runtime.admission.applySignedPolicy(fx.makePolicy({ grants: current.grants.map(grant => grant.botId === fx.botId
    ? { ...grant, status: "revoked", grantEpoch: 2 } : grant) }));
  await fx.runtime.server.enforcePolicyNow();
  assert.equal((await watcher.waitForFrame(groupChainTerminal(anchorRun.chainId))).status, "partial");
  assert.deepEqual((await groupRpc(watcher, "bot/group/history", { groupId: nextGroupId })).items.map(m => m.senderId), [fx.accountId, second.botId]);
  assert.equal(calls, 5);
});

test("group WSS routes approvals to the actual speaker and presents them only in the group", async t => {
  const writer = { botId: "bot_writer_peer", name: "Writer", avatar: "whale:blue" };
  const peer = { botId: "bot_reader_peer", name: "Reader" };
  let writes = 0;
  const fx = createE2eHarness(async (controller, options) => {
    controller.enqueue({ type: "stream-start", warnings: [] });
    if (options.prompt.at(-1)?.role !== "tool") {
      controller.enqueue({ type: "tool-call", toolName: "bot_fixture_write", toolCallId: "call:writer",
        input: JSON.stringify({ body: "approved fixture payload" }), providerExecuted: false });
      controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 2, outputTokens: 1 } });
      return;
    }
    const id = "approved";
    controller.enqueue({ type: "text-start", id });
    controller.enqueue({ type: "text-delta", id, delta: "Saved after review." });
    finishGroupModel(controller, id);
  }, { moreBots: [writer, peer], accountPermissions: { browser: true }, browserToolsProvider: scope => scope.botId === writer.botId ? {
    bot_fixture_write: createTool({ id: "bot_fixture_write", description: "Save an entry in a test fixture",
      inputSchema: z.strictObject({ body: z.string() }), requireApproval: true,
      execute: async ({ body }) => { writes++; return { saved: body === "approved fixture payload" }; } }),
  } : {} });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();
  const anchor = await groupConnect(t, url, fx.makeAppClient());
  const groupId = (await groupRpc(anchor, "bot/group/create", { title: "Review", botIds: [writer.botId, peer.botId] })).group.groupId;
  const { chainId } = await groupRpc(anchor, "bot/group/turn/send", { groupId, requestId: "req_group_approval", text: "Save this", mentions: [writer.botId] });
  const cardFrame = await anchor.waitForFrame(f => f.t === "bot/group/confirm/request");
  assert.equal(cardFrame.speakerBotId, writer.botId);
  assert.equal(cardFrame.botName, writer.name);
  assert.equal(cardFrame.botAvatar, writer.avatar);
  const { turnId, confirmation: { confirmId, toolCallId, argsDigest } } = cardFrame;
  const approval = { groupId, chainId, speakerBotId: writer.botId, turnId, confirmId, toolCallId, argsDigest, decision: { approved: true } };
  const legacyWriter = await groupConnect(t, url, fx.makeAppClient(writer), [BOT_CAP_CORE]);
  assert.deepEqual((await legacyWriter.rpc("bot/turn/subscribe")).value.pendingConfirmations, []);
  assert.equal((await legacyWriter.rpc("bot/confirm/respond", { turnId, confirmId, toolCallId, argsDigest, decision: approval.decision })).error.code, "confirm/not-found");
  assert.equal((await legacyWriter.rpc("bot/turn/cancel", { turnId })).error.code, "turn/not-found");
  const viewer = await groupConnect(t, url, fx.makeAppClient(peer));
  const resumed = (await groupRpc(viewer, "bot/group/turn/subscribe", { groupId })).activeChain.activeTurn;
  assert.equal(resumed.speakerBotId, writer.botId);
  assert.equal(resumed.confirmations[0].confirmId, confirmId);
  assert.equal((await viewer.rpc("bot/group/confirm/respond", { ...approval, speakerBotId: peer.botId })).error.code, "confirm/not-found");
  assert.equal((await viewer.rpc("bot/group/confirm/respond", { ...approval, argsDigest: "f".repeat(64) })).error.code, "confirm/mismatch");
  assert.equal(writes, 0);
  await groupRpc(viewer, "bot/group/confirm/respond", approval);
  assert.equal((await viewer.waitForFrame(groupChainTerminal(chainId))).status, "completed");
  assert.equal(writes, 1);
  assert.equal((await viewer.rpc("bot/group/confirm/respond", approval)).error.code, "confirm/not-found");
  await groupRpc(viewer, "bot/group/delete", { groupId });
  assert.equal(fx.runtime.ledger.getTurnById(turnId), null);
  assert.equal(fx.runtime.ledger.getConfirmation(confirmId), null);
});

test("CET-13: deleting personal Bots keeps history and readable names, and recreated Bots never inherit identity or permissions", async t => {
  const bot1 = { botId: "personal_del_1", name: "小助手甲" };
  const bot2 = { botId: "personal_del_2", name: "小助手乙" };
  const bot3 = { botId: "personal_del_3", name: "小助手丙" };
  const bot4 = { botId: "personal_keep_4", name: "观察员丁" };
  const recreatedSame = { botId: "personal_re_same", name: "小助手甲" };
  const recreatedDiff = { botId: "personal_re_diff", name: "全新助手戊" };
  let replyCount = 0;
  const fx = createE2eHarness(async controller => {
    const id = `cet13-${++replyCount}`;
    controller.enqueue({ type: "stream-start", warnings: [] });
    controller.enqueue({ type: "text-start", id });
    controller.enqueue({ type: "text-delta", id, delta: `第 ${replyCount} 条回复` });
    finishGroupModel(controller, id);
  }, { moreBots: [bot1, bot2, bot3, bot4, recreatedSame, recreatedDiff] });
  t.after(() => fx.cleanup());
  const { url } = await fx.runtime.start();

  // `moreBots` are already seeded in `personal_bot_definitions` at revision 1 by the E2E harness.
  const deletePersonal = (bot, revision) => {
    const op = `op_cet13_${bot.botId}_r${revision}`;
    const command = {
      schemaVersion: 1, operationId: op, botId: bot.botId, platformId: fx.runtime.config.platformId, nodeId: fx.runtime.config.nodeId,
      ownerAccountId: fx.accountId, revision, change: { type: "delete" },
    };
    return fx.runtime.ledger.beginPersonalOperation(command, createHash("sha256").update(JSON.stringify(command)).digest("hex"));
  };

  // Case 3 (control): group with bot1, bot2, bot3, bot4 — delete 1..3, keep bot4 active.
  const c4 = await groupConnect(t, url, fx.makeAppClient(bot4));
  const grpWithFourth = (await groupRpc(c4, "bot/group/create", { title: "保留第四只", botIds: [bot1.botId, bot2.botId, bot3.botId, bot4.botId] })).group.groupId;
  const sentControl = await groupRpc(c4, "bot/group/turn/send", { groupId: grpWithFourth, requestId: "req_cet13_ctrl",
    text: "请回复", mentions: [bot1.botId, bot4.botId] });
  await c4.waitForFrame(groupChainTerminal(sentControl.chainId));

  // Case 1 & 2: group with only bot1, bot2, bot3 — delete all three!
  const c1 = await groupConnect(t, url, fx.makeAppClient(bot1));
  const grpAllDeleted = (await groupRpc(c1, "bot/group/create", { title: "全删对照群", botIds: [bot1.botId, bot2.botId, bot3.botId] })).group.groupId;
  const sentAll = await groupRpc(c1, "bot/group/turn/send", { groupId: grpAllDeleted, requestId: "req_cet13_all",
    text: "删除前留痕", mentions: [bot1.botId, bot2.botId] });
  await c1.waitForFrame(groupChainTerminal(sentAll.chainId));
  c1.close();

  // Delete bot1, bot2, bot3 (mimicking real personal Bot deletion clearing display_name & revoking grants).
  for (const bot of [bot1, bot2, bot3]) {
    const del = deletePersonal(bot, 2);
    assert.ok(del);
    fx.runtime.ledger.finishPersonalOperation({
      operationId: del.operationId, botId: bot.botId, revision: 2, status: "applied", descriptor: null, error: null,
    });
  }
  const current = fx.runtime.admission.loadFreshPolicy().policy;
  const removedIds = new Set([bot1.botId, bot2.botId, bot3.botId]);
  fx.runtime.admission.applySignedPolicy(fx.makePolicy({
    grants: current.grants.map(grant => removedIds.has(grant.botId) ? { ...grant, status: "revoked", grantEpoch: 2 } : grant),
  }));
  await fx.runtime.server.enforcePolicyNow();

  // Verify Case 3: keeping 4th Bot keeps group accessible, history intact, bot1..3 removed with readable names.
  const ctrlDetail = await groupRpc(c4, "bot/group/get", { groupId: grpWithFourth });
  assert.equal(ctrlDetail.group.groupId, grpWithFourth);
  assert.equal(ctrlDetail.members.find(m => m.botId === bot4.botId)?.status, "active");
  assert.equal(ctrlDetail.members.find(m => m.botId === bot4.botId)?.ready, true);
  for (const bot of [bot1, bot2, bot3]) {
    const view = ctrlDetail.members.find(m => m.botId === bot.botId);
    assert.equal(view?.status, "removed");
    assert.equal(view?.ready, false);
    assert.equal(view?.displayName, bot.name, `deleted ${bot.botId} must not expose raw internal ID`);
    assert.doesNotMatch(view?.displayName ?? "", /^personal_/);
  }
  const ctrlHistory = await groupRpc(c4, "bot/group/history", { groupId: grpWithFourth });
  assert.deepEqual(ctrlHistory.items.filter(m => m.senderKind === "bot").map(m => m.senderName), [bot1.name, bot4.name]);

  // Verify Case 1: reconnect with same-name recreated Bot (new botId) — same groupId & history, NO membership/permission!
  const cSame = await groupConnect(t, url, fx.makeAppClient(recreatedSame));
  const sameList = (await groupRpc(cSame, "bot/group/list")).items;
  const sameSummary = sameList.find(item => item.group.groupId === grpAllDeleted);
  assert.ok(sameSummary, "preserved personal group is visible once the node regains an anchor Bot");
  assert.equal(sameSummary.members.some(m => m.botId === recreatedSame.botId), false, "same-name new Bot must NOT inherit membership");
  for (const bot of [bot1, bot2, bot3]) {
    const view = sameSummary.members.find(m => m.botId === bot.botId);
    assert.equal(view?.status, "removed");
    assert.equal(view?.ready, false);
    assert.equal(view?.displayName, bot.name);
    assert.doesNotMatch(view?.displayName ?? "", /^personal_/);
  }
  const sameHistory = await groupRpc(cSame, "bot/group/history", { groupId: grpAllDeleted });
  assert.deepEqual(sameHistory.items.filter(m => m.senderKind === "bot").map(m => m.senderName), [bot1.name, bot2.name]);
  // Mentioning the same-name new Bot does NOT let it speak before explicit addition.
  const deniedMention = await groupRpc(cSame, "bot/group/turn/send", {
    groupId: grpAllDeleted, requestId: "req_cet13_same_mention", text: "@小助手甲 回复我", mentions: [recreatedSame.botId],
  });
  const sameTerm = await cSame.waitForFrame(groupChainTerminal(deniedMention.chainId));
  assert.equal(sameTerm.status, "failed");
  assert.equal(sameTerm.error?.code, "group/member-invalid");

  // Verify Case 2: reconnect with different-name recreated Bot — identical groupId & history, NO membership/permission!
  const cDiff = await groupConnect(t, url, fx.makeAppClient(recreatedDiff));
  const diffList = (await groupRpc(cDiff, "bot/group/list")).items;
  const diffSummary = diffList.find(item => item.group.groupId === grpAllDeleted);
  assert.ok(diffSummary);
  assert.equal(diffSummary.members.some(m => m.botId === recreatedDiff.botId), false, "different-name new Bot must NOT inherit membership");
  const diffHistory = await groupRpc(cDiff, "bot/group/history", { groupId: grpAllDeleted });
  assert.deepEqual(diffHistory.items.filter(m => m.senderKind === "bot").map(m => m.senderName), [bot1.name, bot2.name]);
  // Explicit join grants permission.
  const joined = await groupRpc(cDiff, "bot/group/update", {
    groupId: grpAllDeleted, expectedRevision: diffSummary.group.revision, botIds: [recreatedSame.botId, recreatedDiff.botId],
  });
  assert.deepEqual(joined.members.filter(m => m.status === "active").map(m => m.botId), [recreatedSame.botId, recreatedDiff.botId]);
  const afterJoin = await groupRpc(cDiff, "bot/group/turn/send", {
    groupId: grpAllDeleted, requestId: "req_cet13_after_join", text: "加入后回复", mentions: [recreatedDiff.botId],
  });
  assert.equal((await cDiff.waitForFrame(groupChainTerminal(afterJoin.chainId))).status, "completed");
});
