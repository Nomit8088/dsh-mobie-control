/**
 * Thread autonomy: deterministic auto-titles with an idempotent `bot_threads` migration, and the
 * `bot/v1/thread-suggest` topic-switch suggestion (`bot_thread_suggest_new`) with its guards, persistence
 * and capability gating for older Apps.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { WebSocket } from "ws";
import {
  BOT_CAP_CORE,
  BOT_CAP_THREADS,
  BOT_CAP_THREAD_SUGGEST,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  botCustomThreadId,
  botMainThreadId,
  computeBotBindingId,
  encodeBotFrame,
  parseBotServerFrame,
} from "@dsh-mobile/protocol";
import {
  BOT_THREAD_SUGGEST_MIN_PRIOR_MESSAGES,
  BOT_THREAD_SUGGEST_MIN_SPACING_MESSAGES,
  BotAppHandshakeClient,
  BotLedger,
  BotThreadStore,
  DEFAULT_NEW_THREAD_TITLE,
  buildAgentSystemPrompt,
  cleanThreadTitleSource,
  createBotRuntimeServer,
  deriveThreadTitle,
  generateBotEd25519KeyPair,
  isThreadSuggestionEligible,
  nodeSha256Hex,
  shortenThreadTitle,
  signBotEnvelope,
  THREAD_SUGGEST_GUIDANCE,
} from "../lib/index.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function createScriptedModel(handler) {
  return {
    specificationVersion: "v2",
    provider: "phase1-mock",
    modelId: "phase1-model",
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
        usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
        content: [{ type: "text", text: "ok" }],
        warnings: [],
      };
    },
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
    pushFrame(parseBotServerFrame(raw.toString("utf8")));
  });
  ws.on("close", (code, reason) => {
    closed = true;
    closeInfo = { code, reason: reason.toString("utf8") };
    for (const w of waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error(`WebSocket closed (${code})`));
    }
  });
  const openPromise = new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });

  let rpcSeq = 0;
  return {
    async waitOpen() {
      await openPromise;
    },
    send(frame) {
      ws.send(encodeBotFrame(frame));
    },
    waitForFrame(predicate, timeoutMs = 8_000) {
      const idx = queue.findIndex(predicate);
      if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
      if (closed) return Promise.reject(new Error(`WS closed (${closeInfo?.code})`));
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
      const id = `r_${++rpcSeq}`;
      this.send({ t: "req", id, method, args });
      return this.waitForFrame(f => f.t === "res" && f.id === id);
    },
    async handshake(appClient, caps) {
      this.send(appClient.createOffer(caps));
      const ch = await this.waitForFrame(f => f.t === "bot/challenge" || f.t === "bot/rejected");
      if (ch.t === "bot/rejected") return ch;
      const resp = appClient.respondToChallenge(ch);
      assert.equal(resp.ok, true);
      this.send(resp.hello);
      return this.waitForFrame(f => f.t === "bot/accepted" || f.t === "bot/rejected");
    },
    close() {
      if (!closed && ws.readyState === WebSocket.OPEN) ws.close();
      else if (!closed) ws.terminate();
    },
  };
}

function registerPersonalBot(ledger, { nodeId, platformId, botId, ownerAccountId, displayName }) {
  const opId = `op_${b64urlEncode(randomBytes(16))}`;
  const def = ledger.beginPersonalOperation(
    {
      schemaVersion: 1,
      platformId,
      nodeId,
      operationId: opId,
      botId,
      ownerAccountId,
      revision: 1,
      issuedAt: 1_000,
      expiresAt: 61_000,
      change: { type: "upsert", displayName, avatar: "whale:blue" },
    },
    nodeSha256Hex(Buffer.from(`${botId}:${opId}`)),
  );
  ledger.finishPersonalOperation({
    operationId: opId,
    botId,
    revision: 1,
    status: "applied",
    descriptor: {
      botId,
      displayName,
      description: "",
      avatar: "whale:blue",
      status: "enabled",
      definitionRevision: 1,
      allowedModels: ["mock/model-a"],
      capabilityPacks: ["core"],
    },
    error: null,
  });
  return ledger.getPersonalBotDefinition(botId) ?? def;
}

const LEGACY_THREADS_SCHEMA = `
  CREATE TABLE bot_threads (
    thread_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    title TEXT NOT NULL,
    is_main INTEGER NOT NULL DEFAULT 0 CHECK (is_main IN (0, 1)),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    message_count INTEGER NOT NULL DEFAULT 0,
    last_message_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
`;

function userMessage(id, content, createdAt) {
  return { messageId: id, role: "user", content, createdAt };
}

function lastUserText(options) {
  const userParts = options.prompt
    .filter(m => m.role === "user")
    .map(m => (typeof m.content === "string" ? m.content : m.content.map(p => p.text ?? "").join("")));
  return userParts[userParts.length - 1] ?? "";
}

function systemText(options) {
  return options.prompt
    .filter(m => m.role === "system")
    .map(m => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");
}

describe("Thread autonomy: auto-titles and topic-switch suggestions", () => {
  test("deterministic titles strip markdown, mentions, URLs and placeholders and fit the capsule", () => {
    assert.equal(
      cleanThreadTitleSource("## 帮我 @小王 看看 https://example.com/a?b=1 这个 **方案** [附件 报价.pdf]"),
      "帮我 看看 这个 方案",
    );
    assert.equal(cleanThreadTitleSource("[Attachment: a.png (image/png, 10 bytes, id=att_1)]\n![图](x.png)"), "");
    assert.equal(cleanThreadTitleSource("```js\nconsole.log(1)\n```\n为什么这段代码报错？"), "为什么这段代码报错？");
    assert.equal(cleanThreadTitleSource("> 引用\n- 列表项"), "引用 列表项");
    assert.equal(cleanThreadTitleSource("mail me at a@b.com"), "mail me at a@b.com");
    assert.equal(cleanThreadTitleSource("   \n\t "), "");

    // About 16 CJK characters or 28 Latin characters, ending with an ellipsis when cut.
    const cjk = deriveThreadTitle("请帮我详细规划一下日本东京和大阪的五日自由行路线与预算安排");
    assert.equal(cjk, "请帮我详细规划一下日本东京和大阪…");
    assert.equal([...cjk].length, 17, "16 CJK characters plus the ellipsis");
    const latin = deriveThreadTitle("Please summarize the quarterly sales report for the board meeting");
    assert.equal(latin, "Please summarize the…");
    assert.ok(latin.length <= 29);
    assert.equal(deriveThreadTitle("Short title"), "Short title");
    assert.equal(shortenThreadTitle("abcdefghijklmnopqrstuvwxyz0123456789"), "abcdefghijklmnopqrstuvwxyz01…");
    assert.equal(deriveThreadTitle("[图片] https://x.y @someone"), null);
  });

  test("bot_threads migration is additive and idempotent, and user renames are never overwritten", () => {
    const db = new DatabaseSync(":memory:");
    const botId = "bot_mig";
    const accountId = "acc_AAAAAAAAAAAAAAAAAAAAAA";
    const defaultId = botCustomThreadId(botId, accountId, "defaultTok1");
    const namedId = botCustomThreadId(botId, accountId, "namedToken1");
    try {
      db.exec(LEGACY_THREADS_SCHEMA);
      const insert = db.prepare(`INSERT INTO bot_threads (thread_id, bot_id, account_id, title, is_main, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, 1)`);
      insert.run(botMainThreadId(botId, accountId), botId, accountId, "默认对话", 1);
      insert.run(defaultId, botId, accountId, DEFAULT_NEW_THREAD_TITLE, 0);
      insert.run(namedId, botId, accountId, "预算", 0);

      const store = new BotThreadStore(db);
      new BotThreadStore(db); // re-running the migration is a no-op
      const columns = db.prepare("PRAGMA table_info(bot_threads)").all().map(c => c.name);
      assert.equal(columns.filter(name => name === "title_auto").length, 1);
      assert.equal(columns.filter(name => name === "suggested_at_count").length, 1);
      const flags = Object.fromEntries(db.prepare("SELECT thread_id, title_auto FROM bot_threads").all()
        .map(row => [row.thread_id, row.title_auto]));
      assert.deepEqual(flags, { [botMainThreadId(botId, accountId)]: 0, [defaultId]: 1, [namedId]: 0 });

      // Indexing alone no longer titles; the completed-turn hook does.
      store.indexHistoryMessages(botId, accountId, defaultId, [userMessage("m1", "[图片]", 10), userMessage("m2", "规划 **周末** 骑行路线", 20)], 30);
      assert.equal(store.getThread(botId, accountId, defaultId).title, DEFAULT_NEW_THREAD_TITLE);
      assert.equal(store.applyAutoTitle(botId, accountId, defaultId, 40).title, "规划 周末 骑行路线");
      assert.equal(store.applyAutoTitle(botId, accountId, defaultId, 50), null, "titles only once");

      store.indexHistoryMessages(botId, accountId, namedId, [userMessage("m3", "讨论别的事", 10)], 30);
      assert.equal(store.applyAutoTitle(botId, accountId, namedId, 40), null, "pre-existing custom titles stay");
      store.indexHistoryMessages(botId, accountId, botMainThreadId(botId, accountId), [userMessage("m4", "主话题", 10)], 30);
      assert.equal(store.applyAutoTitle(botId, accountId, botMainThreadId(botId, accountId), 40), null, "main thread is never auto-titled");

      // A new thread without a title (or with the default title) is auto; a user rename to the default stays.
      const fresh = store.createThread(botId, accountId, undefined, 100, 60);
      store.updateThread(botId, accountId, fresh.threadId, { title: DEFAULT_NEW_THREAD_TITLE }, 70);
      store.indexHistoryMessages(botId, accountId, fresh.threadId, [userMessage("m5", "新的问题", 80)], 80);
      assert.equal(store.applyAutoTitle(botId, accountId, fresh.threadId, 90), null);
      const explicitDefault = store.createThread(botId, accountId, DEFAULT_NEW_THREAD_TITLE, 100, 60);
      store.indexHistoryMessages(botId, accountId, explicitDefault.threadId, [userMessage("m6", "整理会议纪要", 80)], 80);
      assert.equal(store.applyAutoTitle(botId, accountId, explicitDefault.threadId, 90).title, "整理会议纪要");
      const named = store.createThread(botId, accountId, "旅行", 100, 60);
      store.indexHistoryMessages(botId, accountId, named.threadId, [userMessage("m7", "去哪里玩", 80)], 80);
      assert.equal(store.applyAutoTitle(botId, accountId, named.threadId, 90), null);

      // Suggestion marks reset when the thread context is cleared.
      store.markSuggestion(botId, accountId, defaultId, 8);
      assert.equal(store.getSuggestionMark(botId, accountId, defaultId), 8);
      store.clearThreadData(botId, accountId, defaultId, 100);
      assert.equal(store.getSuggestionMark(botId, accountId, defaultId), null);
    } finally {
      db.close();
    }
  });

  test("suggestion guards: minimum history and spacing", () => {
    assert.equal(BOT_THREAD_SUGGEST_MIN_PRIOR_MESSAGES, 6);
    assert.equal(BOT_THREAD_SUGGEST_MIN_SPACING_MESSAGES, 20);
    assert.equal(isThreadSuggestionEligible(5, null), false);
    assert.equal(isThreadSuggestionEligible(6, null), true);
    assert.equal(isThreadSuggestionEligible(25, 6), false);
    assert.equal(isThreadSuggestionEligible(26, 6), true);
    assert.equal(isThreadSuggestionEligible(8, 40), true, "a mark above the count (cleared history) does not block");

    const base = { baseSystemPrompt: "base", personaPreset: "default", nowMs: 0 };
    assert.match(buildAgentSystemPrompt({ ...base, threadSuggestGuidance: THREAD_SUGGEST_GUIDANCE }), /bot_thread_suggest_new/);
    assert.doesNotMatch(buildAgentSystemPrompt({ ...base, threadSuggestGuidance: THREAD_SUGGEST_GUIDANCE, unattended: true }), /bot_thread_suggest_new/);
    assert.doesNotMatch(
      buildAgentSystemPrompt({ ...base, threadSuggestGuidance: THREAD_SUGGEST_GUIDANCE, groupTurn: { hasHandoffTool: false } }),
      /bot_thread_suggest_new/,
    );
  });

  test("E2E: suggestion is mounted only when eligible, attached to the reply, persisted, and gated by capability", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bot-thread-auto-"));
    const nodeKeyPair = generateBotEd25519KeyPair();
    const deviceKeyPair = generateBotEd25519KeyPair();
    const platformId = "platform-thread-auto";
    const platformOrigin = "https://platform.example.test";
    const nodeId = `bn_${nodeSha256Hex(Buffer.from("node-thread-auto")).slice(0, 32)}`;
    const botId = "bot_threads";
    const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
    const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
    const deviceId = `d_${nodeSha256Hex(Buffer.from("dev-thread-auto")).slice(0, 32)}`;
    const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
    const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
    const now = Date.now();
    const signingKey = generateBotEd25519KeyPair();
    const observed = [];

    const model = createScriptedModel(async (controller, options) => {
      const tools = (options.tools ?? []).map(tool => tool.name);
      const text = lastUserText(options);
      const lastUserIndex = options.prompt.findLastIndex(m => m.role === "user");
      const answered = options.prompt.slice(lastUserIndex + 1)
        .some(m => m.role === "tool" && JSON.stringify(m).includes("tc_suggest_"));
      if (!answered) observed.push({ text, tools, system: systemText(options) });
      if (text.includes("SUGGEST") && tools.includes("bot_thread_suggest_new") && !answered) {
        controller.enqueue({ type: "tool-call", toolCallId: "tc_suggest_1", toolName: "bot_thread_suggest_new",
          input: JSON.stringify({ title: "**东京** 五日自由行 https://example.com/plan" }) });
        controller.enqueue({ type: "tool-call", toolCallId: "tc_suggest_2", toolName: "bot_thread_suggest_new",
          input: JSON.stringify({ title: "第二个建议" }) });
        controller.enqueue({ type: "finish", finishReason: "tool-calls", usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 } });
        return;
      }
      controller.enqueue({ type: "text-start", id: "t1" });
      controller.enqueue({ type: "text-delta", id: "t1", delta: `回复：${text.slice(0, 30)}` });
      controller.enqueue({ type: "text-end", id: "t1" });
      controller.enqueue({ type: "finish", finishReason: "stop", usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 } });
    });

    const runtime = createBotRuntimeServer({
      config: {
        nodeId, platformId, platformOrigin, dataDir: dir, listenHost: "127.0.0.1", listenPort: 0,
        models: [{ id: "mock/model-a", inputModalities: ["text"] }],
      },
      nodeKeyPair,
      modelResolver: () => model,
      getTime: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
    });
    runtime.ledger.saveTrustState(botTrustState(platformId, signingKey.publicKeyB64Url, now), now);
    registerPersonalBot(runtime.ledger, { nodeId, platformId, botId, ownerAccountId: accountId, displayName: "话题助理" });
    const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
    runtime.admission.applySignedPolicy(signBotEnvelope({
      schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
      kid: botKid(signingKey.publicKeyB64Url),
      payload: {
        schemaVersion: 1, nodeId, policyRevision: 1, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
        issuedAt: now - 1_000, expiresAt: now + 3_600_000,
        bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/model-a"], capabilityPacks: ["core"] }],
        grants: [{ botId, accountId, role: "user", status: "enabled", grantEpoch: 1 }],
        accountPolicies: [{
          accountId, status: "enabled", permissions: { search: false, browser: false, schedules: false, connectors: false },
          allowedModels: ["mock/model-a"], defaultModel: "mock/model-a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
        }],
        subjectEpochs: [{
          nodeId, botId, accountId, registrationId, deviceId, devicePublicKey: deviceKeyPair.publicKeyB64Url,
          deviceKeyFingerprint: deviceKeyPair.fingerprint, authEpoch, accountStatus: "active",
          registrationStatus: "enabled", registrationApproval: "approved",
        }],
        revokedLoginSessions: [],
      },
    }, signingKey.privateKey));

    const makeAppClient = () => {
      const bindingFields = {
        platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId,
        deviceKeyFingerprint: deviceKeyPair.fingerprint,
      };
      const bindingId = computeBotBindingId(bindingFields, nodeSha256Hex);
      const lease = signBotEnvelope({
        schemaVersion: 1, purpose: "bot-lease", issuer: platformId, audience: { kind: "bot-node", nodeId },
        kid: botKid(signingKey.publicKeyB64Url),
        payload: {
          schemaVersion: 1, nodeId, botId, accountId, registrationId, deviceId, leaseId, loginSessionId,
          deviceKeyFingerprint: deviceKeyPair.fingerprint, authEpoch, policyRevision: 1,
          issuedAt: now - 1_000, expiresAt: now + 3_600_000, loginAbsoluteExpiresAt: now + 7_200_000,
        },
      }, signingKey.privateKey);
      return new BotAppHandshakeClient({
        binding: {
          schemaVersion: 1, ...bindingFields, bindingId, transport: "public-wss",
          socketUrl: "wss://bot.example.test/bot/v1", tlsSpkiSha256B64: null,
          nodePublicKey: nodeKeyPair.publicKeyB64Url, nodeKeyFingerprint: nodeKeyPair.fingerprint,
          definitionRevision: 1, grantEpoch: 1, leaseId, expiresAt: now + 3_600_000,
        },
        lease,
        deviceKeyPair,
        time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
      });
    };

    let seq = 0;
    const turn = async (ws, text, threadId) => {
      const requestId = `req_auto_${++seq}`;
      const sent = await ws.rpc("bot/turn/send", { requestId, text, ...(threadId ? { threadId } : {}) });
      assert.equal(sent.ok, true, JSON.stringify(sent.error));
      const terminal = await ws.waitForFrame(f => f.t === "bot/turn/terminal" && f.requestId === requestId);
      assert.equal(terminal.status, "completed");
      return terminal;
    };

    const { url } = await runtime.start();
    try {
      const modern = createWsTestClient(url);
      await modern.waitOpen();
      const accepted = await modern.handshake(makeAppClient(), [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_THREAD_SUGGEST]);
      assert.equal(accepted.t, "bot/accepted");
      assert.ok(accepted.context.negotiatedCaps.includes(BOT_CAP_THREAD_SUGGEST));

      for (let i = 1; i <= 3; i++) {
        const terminal = await turn(modern, `第 ${i} 轮：继续完善季度周报`);
        assert.equal(terminal.threadSuggestion, undefined);
        assert.equal(observed.at(-1).tools.includes("bot_thread_suggest_new"), false, `turn ${i} has < 6 prior messages`);
      }

      const suggested = await turn(modern, "SUGGEST 另外帮我规划东京旅行");
      const suggestCall = observed.findLast(entry => entry.text.includes("SUGGEST"));
      assert.ok(suggestCall.tools.includes("bot_thread_suggest_new"));
      assert.match(suggestCall.system, /bot_thread_suggest_new/);
      assert.deepEqual(suggested.threadSuggestion, { title: "东京 五日自由行" }, "first call wins, title is cleaned");
      assert.ok(suggested.text.length > 0, "the reply still answers normally");

      const history = await modern.rpc("bot/history", {});
      assert.equal(history.ok, true);
      const withSuggestion = history.value.items.filter(item => item.threadSuggestion);
      assert.equal(withSuggestion.length, 1);
      assert.equal(withSuggestion[0].role, "assistant");
      assert.equal(withSuggestion[0].messageId, suggested.assistantMessageId ?? withSuggestion[0].messageId);

      const spaced = await turn(modern, "SUGGEST 再换个话题聊聊");
      assert.equal(spaced.threadSuggestion, undefined);
      assert.equal(observed.at(-1).tools.includes("bot_thread_suggest_new"), false, "spacing guard");

      // Auto-title after the first completed turn in an untitled thread.
      const created = await modern.rpc("bot/thread/create", {});
      assert.equal(created.value.thread.title, DEFAULT_NEW_THREAD_TITLE);
      const customId = created.value.thread.threadId;
      await turn(modern, "## 帮我 @小王 整理 https://example.com/r 本周销售周报", customId);
      const listed = await modern.rpc("bot/thread/list", {});
      assert.equal(listed.value.threads.find(t => t.threadId === customId).title, "帮我 整理 本周销售周报");
      const renamed = await modern.rpc("bot/thread/update", { threadId: customId, title: DEFAULT_NEW_THREAD_TITLE });
      assert.equal(renamed.ok, true);
      await turn(modern, "第二个问题", customId);
      const relisted = await modern.rpc("bot/thread/list", {});
      assert.equal(relisted.value.threads.find(t => t.threadId === customId).title, DEFAULT_NEW_THREAD_TITLE, "user rename sticks");
      modern.close();

      // An App without the capability never receives the field and never gets the tool.
      const legacy = createWsTestClient(url);
      await legacy.waitOpen();
      const legacyAccepted = await legacy.handshake(makeAppClient(), [BOT_CAP_CORE, BOT_CAP_THREADS]);
      assert.equal(legacyAccepted.t, "bot/accepted");
      assert.equal(legacyAccepted.context.negotiatedCaps.includes(BOT_CAP_THREAD_SUGGEST), false);
      const legacyHistory = await legacy.rpc("bot/history", {});
      assert.equal(legacyHistory.value.items.some(item => "threadSuggestion" in item), false);
      for (let i = 1; i <= 3; i++) await turn(legacy, `旧版第 ${i} 轮`, customId);
      const legacyTerminal = await turn(legacy, "SUGGEST 旧版另开话题", customId);
      assert.equal(legacyTerminal.threadSuggestion, undefined);
      assert.equal(observed.at(-1).tools.includes("bot_thread_suggest_new"), false);
      legacy.close();
    } finally {
      await runtime.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
