import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BOT_CAP_CORE,
  BOT_CAP_THREADS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  botMainThreadId,
  computeBotBindingId,
  parseBotServerFrame,
} from "@dsh-mobile/protocol";
import {
  BotAppHandshakeClient,
  BotLedger,
  MastraEngine,
  createBotRuntimeServer,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  projectUserBotDescriptor,
  signBotEnvelope,
  validateBotRuntimeConfig,
} from "../lib/index.js";
import { connectWs } from "./p7-transport-fixture.mjs";
import { botKid, botTrustState } from "./trust-helper.mjs";

const id = prefix => `${prefix}_${randomBytes(16).toString("base64url")}`;
const nodeId = "bn_0123456789abcdef0123456789abcdef";
const platformId = "plat_cet18";
const modelId = "mock/cet18";
const botId = "bot_cet18";
const accountId = "acc_cet18";

function baseScope(threadId = botMainThreadId(botId, accountId), permissions = {}) {
  return {
    nodeId,
    botId,
    accountId,
    threadId,
    botGrantEpoch: 1,
    personalDefinitionRevision: 1,
    allowedModels: [modelId],
    defaultModel: modelId,
    quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    permissions: {
      search: true,
      browser: false,
      schedules: false,
      connectors: false,
      computer: false,
      dshDispatch: false,
      ...permissions,
    },
    capabilityPacks: ["core", "search"],
  };
}

function registerBot(ledger) {
  const now = Date.now();
  ledger.beginPersonalOperation(
    {
      schemaVersion: 1,
      platformId,
      nodeId,
      botId,
      ownerAccountId: accountId,
      operationId: "op_cet18",
      revision: 1,
      issuedAt: now,
      expiresAt: now + 60_000,
      change: { type: "upsert", displayName: "CET18 Bot", avatar: null },
    },
    "op_cet18",
  );
  ledger.finishPersonalOperation({
    operationId: "op_cet18",
    botId,
    revision: 1,
    status: "applied",
    error: null,
    descriptor: {
      botId,
      displayName: "CET18 Bot",
      description: "",
      avatar: null,
      status: "enabled",
      definitionRevision: 1,
      allowedModels: [],
      capabilityPacks: ["core", "search"],
    },
  });
  ledger.setGrantStatus(botId, accountId, "enabled", 1);
}

function chunkStream(chunks, finishReason = "stop") {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "stream-start", warnings: [] });
      for (const ch of chunks) controller.enqueue(ch);
      controller.enqueue({
        type: "finish",
        finishReason,
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      });
      controller.close();
    },
  });
}

async function createEngineFixture(t, model, extras = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "cetus-cet18-"));
  const config = validateBotRuntimeConfig({
    nodeId,
    platformId,
    platformOrigin: "https://platform.example.com",
    dataDir,
    systemPrompt: "Test",
    models: [{ id: modelId }],
    memory: { autoExtract: false },
  });
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  registerBot(ledger);
  const engine = new MastraEngine({
    config,
    ledger,
    modelResolver: () => model,
    ...extras,
  });
  await engine.start();
  t.after(async () => {
    try {
      await engine.stop();
    } finally {
      ledger.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
  return { engine, ledger };
}

test("CET-18: first-turn normal and multi-step tool calls match delta concat, terminal text, and persisted history", { timeout: 20_000 }, async t => {
  let turnIndex = 0;
  let step = 0;
  const model = {
    specificationVersion: "v2",
    provider: "mock",
    modelId,
    supportedUrls: {},
    async doStream() {
      if (turnIndex === 0) {
        return {
          stream: chunkStream([
            { type: "text-start", id: "n1" },
            { type: "text-delta", id: "n1", delta: "你好，" },
            { type: "text-delta", id: "n1", delta: "这是首轮" },
            { type: "text-delta", id: "n1", delta: "正常回复。" },
            { type: "text-end", id: "n1" },
          ]),
        };
      }
      const s = ++step;
      if (s === 1) {
        return {
          stream: chunkStream(
            [
              { type: "text-start", id: "m1" },
              { type: "text-delta", id: "m1", delta: "先查一下。" },
              { type: "text-end", id: "m1" },
              {
                type: "tool-call",
                toolCallId: "tc1",
                toolName: "bot_web_search",
                input: JSON.stringify({ query: "alpha" }),
                providerExecuted: false,
              },
            ],
            "tool-calls",
          ),
        };
      }
      if (s === 2) {
        return {
          stream: chunkStream(
            [
              { type: "text-start", id: "m2" },
              { type: "text-delta", id: "m2", delta: "再核对一次。" },
              { type: "text-end", id: "m2" },
              {
                type: "tool-call",
                toolCallId: "tc2",
                toolName: "bot_web_search",
                input: JSON.stringify({ query: "beta" }),
                providerExecuted: false,
              },
            ],
            "tool-calls",
          ),
        };
      }
      return {
        stream: chunkStream([
          { type: "text-start", id: "m3" },
          { type: "text-delta", id: "m3", delta: "查好了，结论如下。" },
          { type: "text-end", id: "m3" },
        ]),
      };
    },
  };

  const { engine } = await createEngineFixture(t, model, {
    defaultSearch: { backend: async () => [{ title: "R", url: "https://example.com", snippet: "ok" }] },
  });
  const scope = baseScope();

  // Turn 1: normal streaming
  let normalJoined = "";
  let normalTerm;
  for await (const ev of engine.sendTurnStream({
    scope,
    turnId: "cet18_normal",
    requestId: "req_cet18_normal",
    text: "打个招呼",
    signal: new AbortController().signal,
  })) {
    if (ev.type === "delta" && ev.kind === "text") normalJoined += ev.delta;
    if (ev.type === "terminal") normalTerm = ev;
  }
  assert.equal(normalTerm.status, "completed");
  assert.equal(normalJoined, "你好，这是首轮正常回复。");
  assert.equal(normalTerm.text, normalJoined);

  // Turn 2: multi-step tool call (Mastra writes all steps in `parts`, only last step in `content`)
  turnIndex = 1;
  let multiJoined = "";
  let multiTerm;
  for await (const ev of engine.sendTurnStream({
    scope,
    turnId: "cet18_multi",
    requestId: "req_cet18_multi",
    text: "帮我查两轮",
    signal: new AbortController().signal,
  })) {
    if (ev.type === "delta" && ev.kind === "text") multiJoined += ev.delta;
    if (ev.type === "terminal") multiTerm = ev;
  }
  assert.equal(multiTerm.status, "completed");
  assert.equal(multiJoined, "先查一下。再核对一次。查好了，结论如下。");
  assert.equal(multiTerm.text, multiJoined);

  // Verify BOTH `order: "recent"` and default offset pagination return the full multi-step text.
  const histRecent = await engine.listHistory(scope, undefined, 20, "recent");
  const histOffset = await engine.listHistory(scope, undefined, 20);
  for (const [label, page] of [
    ["recent", histRecent],
    ["offset", histOffset],
  ]) {
    const assistantItems = page.items.filter(item => item.role === "assistant");
    assert.equal(assistantItems.length, 2, `${label} assistant count`);
    assert.equal(assistantItems[0].text, normalJoined, `${label} normal reply mismatch`);
    assert.equal(assistantItems[1].text, multiJoined, `${label} multi-step reply mismatch`);
    assert.equal(assistantItems[1].messageId, multiTerm.assistantMessageId);
  }
});

test("CET-18: approval-resumed turn preserves combined text across persisted assistant boundary rows", { timeout: 20_000 }, async t => {
  let step = 0;
  const model = {
    specificationVersion: "v2",
    provider: "mock",
    modelId,
    supportedUrls: {},
    async doStream() {
      const s = ++step;
      if (s === 1) {
        return {
          stream: chunkStream(
            [
              { type: "text-start", id: "a1" },
              { type: "text-delta", id: "a1", delta: "我先准备创建定时任务。" },
              { type: "text-end", id: "a1" },
              {
                type: "tool-call",
                toolCallId: "tc_sched",
                toolName: "bot_schedule_create",
                input: JSON.stringify({ name: "daily", prompt: "hi", cron: "0 9 * * *" }),
                providerExecuted: false,
              },
            ],
            "tool-calls",
          ),
        };
      }
      return {
        stream: chunkStream([
          { type: "text-start", id: "a2" },
          { type: "text-delta", id: "a2", delta: "定时任务已创建完成。" },
          { type: "text-end", id: "a2" },
        ]),
      };
    },
  };

  const { engine } = await createEngineFixture(t, model, {
    scheduleCallbacks: { createSchedule: async () => ({ scheduleId: "sch_cet18" }) },
  });
  const scope = baseScope(undefined, { schedules: true });
  let joined = "";
  let term;
  for await (const ev of engine.sendTurnStream({
    scope,
    turnId: "cet18_approve",
    requestId: "req_cet18_approve",
    text: "创建定时任务",
    signal: new AbortController().signal,
  })) {
    if (ev.type === "delta" && ev.kind === "text") joined += ev.delta;
    if (ev.type === "confirm_request") {
      const c = ev.confirmation;
      await engine.respondConfirmation({
        scope,
        turnId: "cet18_approve",
        confirmId: c.confirmId,
        toolCallId: c.toolCallId,
        argsDigest: c.argsDigest,
        decision: { approved: true },
      });
    }
    if (ev.type === "terminal") term = ev;
  }
  assert.equal(term.status, "completed");
  assert.equal(joined, "我先准备创建定时任务。定时任务已创建完成。");
  assert.equal(term.text, joined);

  // Mastra splits pre-approval and post-approval assistant messages at responseBoundary;
  // verify zero dropped or duplicated characters when reading persisted history back.
  const hist = await engine.listHistory(scope, undefined, 20, "recent");
  const assistantText = hist.items
    .filter(item => item.role === "assistant")
    .map(item => item.text)
    .join("");
  assert.equal(assistantText, joined);
});

test("CET-18: transport bot/turn/subscribe replays buffered frames strictly in seq order before live fanout", { timeout: 20_000 }, async t => {
  const dataDir = mkdtempSync(join(tmpdir(), "cetus-cet18-ws-"));
  const now = Date.now();
  const getTime = () => ({ now, lastTrustedNow: now, trusted: true });
  const gateway = generateBotEd25519KeyPair();
  const node = generateBotEd25519KeyPair();
  const platformOrigin = "https://platform.example.com";
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
  const wsAccountId = id("acc");
  const registrationId = id("reg");
  const deviceId = `d_${randomBytes(16).toString("hex")}`;
  const deviceKey = generateBotEd25519KeyPair();
  const subject = {
    nodeId,
    botId,
    accountId: wsAccountId,
    registrationId,
    deviceId,
    deviceKeyFingerprint: deviceKey.fingerprint,
  };
  const signed = (purpose, payload, audience = { kind: "bot-node", nodeId }) =>
    signBotEnvelope(
      {
        schemaVersion: 1,
        purpose,
        issuer: platformId,
        audience,
        kid: botKid(gateway.publicKeyB64Url),
        payload: {
          schemaVersion: 1,
          nodeId,
          policyRevision: 1,
          issuedAt: now - 1000,
          expiresAt: now + 3600_000,
          ...payload,
        },
      },
      gateway.privateKey,
    );

  const releaseTail = Promise.withResolvers();
  const firstTwoSent = Promise.withResolvers();
  const tailSent = Promise.withResolvers();
  const model = {
    specificationVersion: "v2",
    provider: "mock",
    modelId,
    supportedUrls: {},
    async doStream() {
      return {
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "r" });
            controller.enqueue({ type: "text-delta", id: "r", delta: "A1" });
            controller.enqueue({ type: "text-delta", id: "r", delta: "B2" });
            firstTwoSent.resolve();
            await releaseTail.promise;
            controller.enqueue({ type: "text-delta", id: "r", delta: "C3" });
            controller.enqueue({ type: "text-delta", id: "r", delta: "D4" });
            controller.enqueue({ type: "text-end", id: "r" });
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 10, outputTokens: 8, totalTokens: 18 },
            });
            controller.close();
            tailSent.resolve();
          },
        }),
      };
    },
  };

  const runtime = createBotRuntimeServer({
    config: {
      nodeId,
      platformId,
      platformOrigin,
      dataDir,
      listenHost: "127.0.0.1",
      listenPort: 0,
      models: [{ id: modelId }],
    },
    nodeKeyPair: node,
    getTime,
    modelResolver: () => model,
  });
  t.after(async () => {
    releaseTail.resolve();
    try {
      await runtime.stop();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const opId = id("op");
  const definition = runtime.ledger.beginPersonalOperation(
    {
      schemaVersion: 1,
      platformId,
      nodeId,
      botId,
      ownerAccountId: wsAccountId,
      operationId: opId,
      revision: 1,
      issuedAt: now,
      expiresAt: now + 60_000,
      change: { type: "upsert", displayName: "CET18 WS Bot", avatar: null },
    },
    opId,
  );
  runtime.engine.loadPersonalBot(definition);
  runtime.ledger.finishPersonalOperation({
    operationId: opId,
    botId,
    revision: 1,
    status: "applied",
    error: null,
    descriptor: projectUserBotDescriptor(definition, [modelId], ["core"]),
  });
  runtime.ledger.advanceTrustedClock(now, now);
  runtime.ledger.saveTrustState(botTrustState(platformId, gateway.publicKeyB64Url, now), now);
  runtime.admission.applySignedPolicy(
    signed("bot-policy", {
      policyRevision: 1,
      nodeEpoch: 1,
      nodeStatus: "enabled",
      nodeApproval: "approved",
      revokedLoginSessions: [],
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: [modelId], capabilityPacks: ["core"] }],
      accountPolicies: [
        {
          accountId: wsAccountId,
          status: "enabled",
          policyRevision: 1,
          permissions: { search: false, browser: false, schedules: false, connectors: false },
          allowedModels: [modelId],
          defaultModel: modelId,
          quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
        },
      ],
      grants: [{ botId, accountId: wsAccountId, role: "user", status: "enabled", grantEpoch: 1 }],
      subjectEpochs: [
        {
          ...subject,
          devicePublicKey: deviceKey.publicKeyB64Url,
          authEpoch,
          accountStatus: "active",
          registrationStatus: "enabled",
          registrationApproval: "approved",
        },
      ],
    }),
  );

  const { url } = await runtime.start();
  const openClient = async () => {
    const leaseId = id("lease");
    const coords = { platformId, platformOrigin, ...subject };
    const binding = {
      ...coords,
      schemaVersion: 1,
      bindingId: computeBotBindingId(coords, nodeSha256Hex),
      transport: "public-wss",
      socketUrl: "wss://bots.example.com/bot/v1",
      tlsSpkiSha256B64: null,
      nodePublicKey: node.publicKeyB64Url,
      nodeKeyFingerprint: node.fingerprint,
      definitionRevision: 1,
      grantEpoch: 1,
      leaseId,
      expiresAt: now + 3600_000,
    };
    const lease = signed("bot-lease", {
      ...subject,
      leaseId,
      loginSessionId: id("ls"),
      authEpoch,
      loginAbsoluteExpiresAt: now + 86_400_000,
    });
    const client = connectWs(url);
    t.after(() => client.close());
    await client.waitOpen();
    const reply = await client.handshake(
      new BotAppHandshakeClient({
        binding,
        lease,
        deviceKeyPair: deviceKey,
        time: getTime,
      }),
      [BOT_CAP_CORE, BOT_CAP_THREADS],
    );
    assert.equal(reply.t, "bot/accepted", JSON.stringify(reply));
    return client;
  };

  // Client 1 starts the turn and disconnects right after A1/B2 are emitted into buffer.
  const c1 = await openClient();
  const sendRes = await c1.rpc("bot/turn/send", { requestId: "req_ws_replay", text: "hi" });
  assert.equal(sendRes.ok, true, JSON.stringify(sendRes));
  const turnId = sendRes.value.turnId;
  await firstTwoSent.promise;
  await new Promise(resolve => setTimeout(resolve, 30));
  c1.close();

  // Client 2 reconnects and subscribes from afterSeq=0, releasing tail right away
  // to trigger the pre-setImmediate live-fanout vs replay ordering race.
  const c2 = await openClient();
  const seqs = [];
  let replayedText = "";
  const terminalReceived = Promise.withResolvers();
  c2.ws.on("message", raw => {
    const frame = parseBotServerFrame(raw.toString("utf8"));
    if (!frame || frame.turnId !== turnId || !("seq" in frame)) return;
    seqs.push(frame.seq);
    if (frame.t === "bot/turn/delta" && frame.kind === "text") replayedText += frame.delta;
    if (frame.t === "bot/turn/terminal") terminalReceived.resolve(frame);
  });
  const subRes = await c2.rpc("bot/turn/subscribe", { turnId, afterSeq: 0 });
  assert.equal(subRes.ok, true, JSON.stringify(subRes));
  releaseTail.resolve();
  await tailSent.promise;
  const terminal = await terminalReceived.promise;

  // Sequences MUST be strictly increasing (zero out-of-order, zero duplicates, zero dropped deltas).
  for (let i = 1; i < seqs.length; i++) {
    assert.ok(seqs[i] > seqs[i - 1], `non-monotonic seq order: ${JSON.stringify(seqs)}`);
  }
  assert.equal(replayedText, "A1B2C3D4");
  assert.equal(terminal.text, "A1B2C3D4");
  c2.close();
});
