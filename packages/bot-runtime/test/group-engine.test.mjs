import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotError, DEFAULT_BOT_ACCOUNT_QUOTAS, botMainThreadId, botValueCanonicalJson } from "@dsh-mobile/protocol";
import { validateBotRuntimeConfig } from "../lib/config.js";
import { MastraEngine } from "../lib/engine/mastra-engine.js";
import { BotLedger } from "../lib/ledger.js";
import { BotSkillManager } from "../lib/skills.js";

const nodeId = "bn_0123456789abcdef0123456789abcdef";
const modelId = "mock/group-engine";
const platformId = "plat_test";
const botId = "speaker_bot";
const accountId = "acc_speaker";
const groupId = "grp_engine_test";
const scope = {
  nodeId, botId, accountId, threadId: botMainThreadId(botId, accountId),
  botGrantEpoch: 1, personalDefinitionRevision: 1,
  allowedModels: [modelId], defaultModel: modelId, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
  permissions: { search: true, browser: true, schedules: true, connectors: true, computer: true, dshDispatch: true },
  capabilityPacks: ["core", "search", "browser"],
};
const fullPrivacy = {
  personalMemory: true, personalInstructions: true, privateConnectors: true, privateSkills: true,
  dshDispatch: true, computer: true, browser: true, quotaAccountId: accountId,
};

function groupContext(overrides) {
  return {
    groupId, title: "Design discussion", visibilityMode: "single_account", quotaMode: "trigger_account",
    triggerAccountId: accountId, ownerAccountId: accountId, speakerBotId: botId, speakerName: "Group Speaker",
    members: [{ botId, name: "Group Speaker" }, { botId: "peer_bot", name: "Review Bot", specialty: "Testing" }],
    messages: [{ groupId, seq: 1, messageId: "previous", senderKind: "bot", senderId: "peer_bot", senderName: "Review Bot",
      text: "Prior group reply", metadata: { connectorHints: [{ label: "Private history connector" }] }, createdAt: 1 }],
    memories: [{ groupId, memoryId: "group_memory", category: "fact", content: "Shared group memory" },
      { groupId: "grp_foreign", memoryId: "foreign_memory", category: "fact", content: "Foreign group secret" }],
    summary: "Shared group summary",
    privacy: fullPrivacy,
    ...overrides,
  };
}

function toolCall(toolName, args, toolCallId = toolName) {
  return { type: "tool-call", toolCallId, toolName, input: JSON.stringify(args), providerExecuted: false };
}

function scriptedModel(prompts, onFirstStep, usage) {
  return {
    specificationVersion: "v2", provider: "group-test", modelId, supportedUrls: {},
    async doStream({ prompt, tools }) {
      const first = prompt.at(-1)?.role !== "tool";
      prompts.push({ prompt, names: tools?.map(tool => tool.name) ?? [] });
      const calls = first ? onFirstStep() : [];
      const chunks = calls.length ? calls : [
        { type: "text-start", id: "reply" },
        { type: "text-delta", id: "reply", delta: "Group response" },
        { type: "text-end", id: "reply" },
      ];
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.enqueue({ type: "finish", finishReason: calls.length ? "tool-calls" : "stop", usage });
            controller.close();
          },
        }),
      };
    },
  };
}

async function fixture(t, model, options) {
  const dataDir = mkdtempSync(join(tmpdir(), "cetus-group-engine-"));
  const config = validateBotRuntimeConfig({
    nodeId, platformId, platformOrigin: "https://platform.example.com", dataDir,
    systemPrompt: "Public node baseline", models: [{ id: modelId }], memory: { autoExtract: true },
  });
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  let engine;
  t.after(async () => {
    try { await engine?.stop(); }
    finally {
      ledger.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
  const now = Date.now();
  ledger.beginPersonalOperation({
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId, operationId: "op_group_engine",
    revision: 1, issuedAt: now, expiresAt: now + 60_000, change: { type: "upsert", displayName: "Speaker Bot", avatar: null },
  }, "op_group_engine");
  ledger.finishPersonalOperation({
    operationId: "op_group_engine", botId, revision: 1, status: "applied", error: null,
    descriptor: { botId, displayName: "Speaker Bot", description: "", avatar: null, status: "enabled",
      definitionRevision: 1, allowedModels: [], capabilityPacks: scope.capabilityPacks },
  });
  ledger.setGrantStatus(botId, accountId, "enabled", 1);
  ledger.setPersonalSettingsProfile(botId, accountId, {
    expectedRevision: ledger.getPersonalSettingsProfile(botId, accountId).revision,
    instructions: "Private profile text", personaPreset: "concise", memoryEnabled: true, inheritAccountMemory: true,
  });
  engine = new MastraEngine({ config, ledger, modelResolver: () => model, ...options({ dataDir, ledger }) });
  await engine.start();
  return { ledger, engine };
}

async function runTurn(engine, turnId, group, options, confirm) {
  const events = [];
  const input = Object.defineProperties({
    scope, turnId, requestId: `group/${turnId}`, groupContext: group,
    text: "Please consider the group discussion.", signal: new AbortController().signal,
    assertAccess: () => {},
  }, Object.getOwnPropertyDescriptors(options ?? {}));
  for await (const event of engine.sendTurnStream(input)) {
    events.push(event);
    if (event.type === "confirm_request") await confirm?.(event.confirmation);
  }
  return events;
}

function forbidPersonalThreads(ledger, engine, unexpected) {
  for (const name of ["resolveOwnedThread", "getSummary", "indexHistoryMessages", "searchHistory"]) ledger.threads[name] = unexpected;
  for (const name of ["getThreadById", "createThread", "query", "saveMessages"]) engine.memory[name] = unexpected;
}

const unexpected = () => { assert.fail("Group execution touched a disallowed capability"); };

test("startup loads active Bots alongside acknowledged deletion records", async t => {
  const deletedBotId = "deleted_bot";
  const operationId = "op_group_engine_delete";
  const model = scriptedModel([], () => [], { inputTokens: 15, outputTokens: 5, totalTokens: 20 });
  const { ledger, engine } = await fixture(t, model, ({ ledger }) => {
    const now = Date.now();
    ledger.beginPersonalOperation({
      schemaVersion: 1, platformId, nodeId, botId: deletedBotId, ownerAccountId: accountId, operationId,
      revision: 2, issuedAt: now, expiresAt: now + 60_000, change: { type: "delete" },
    }, operationId);
    ledger.finishPersonalOperation({
      operationId, botId: deletedBotId, revision: 2, status: "applied", error: null, descriptor: null,
    });
    return {};
  });
  const deleted = ledger.getPersonalBotDefinition(deletedBotId);
  assert.equal(deleted.ready, true);
  assert.equal(deleted.deleted, true);
  assert.throws(() => engine.loadPersonalBot(deleted), error => error instanceof BotError && error.code === "permission/denied");
  const events = await runTurn(engine, "startup-active-bot", groupContext());
  const terminal = events.at(-1);
  assert.equal(terminal.type, "terminal");
  assert.equal(terminal.status, "completed");
  assert.equal(terminal.text, "Group response");
});

test("group model requests retry transient HTTP failures once and audit only their safe classifications", { timeout: 15_000 }, async t => {
  const scenarios = [503, 200, 401, 429, 503, 503];
  const requests = [];
  const server = createServer((req, res) => {
    req.resume();
    const status = scenarios.shift();
    requests.push(status);
    if (status !== 200) {
      res.writeHead(status ?? 500, { "content-type": "application/json", ...(status === 429 ? { "retry-after": "60" } : {}) });
      res.end(JSON.stringify({ error: { message: "private provider payload" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const choices = [{ index: 0, delta: { content: "Recovered" }, finish_reason: "stop" }];
    res.end(`data: ${JSON.stringify({ id: "diagnostic", model: modelId, choices })}\n\ndata: [DONE]\n\n`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const { engine, ledger } = await fixture(t, {
    id: modelId, url: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "fixture-api-key",
  }, () => ({}));

  const recovered = await runTurn(engine, "http_recovered", groupContext());
  assert.equal(recovered.at(-1).status, "completed");
  assert.equal(recovered.at(-1).text, "Recovered");
  const unauthorized = await runTurn(engine, "http_unauthorized", groupContext());
  const throttled = await runTurn(engine, "http_long_retry_after", groupContext());
  const unavailable = await runTurn(engine, "http_unavailable", groupContext());
  for (const events of [unauthorized, throttled, unavailable]) {
    assert.equal(events.at(-1).status, "failed");
    assert.equal(events.at(-1).error.code, "turn/failed");
    assert.doesNotMatch(JSON.stringify(events), /private provider payload|fixture-api-key/u);
  }
  assert.deepEqual(requests, [503, 200, 401, 429, 503, 503]);
  assert.deepEqual(ledger.listAudit().filter(row => row.event.startsWith("turn.model_")).reverse()
    .map(({ subject, event, outcome }) => [subject, event, outcome]), [
    ["http_recovered", "turn.model_retry", "http:503"],
    ["http_unauthorized", "turn.model_error", "request:http:401"],
    ["http_long_retry_after", "turn.model_error", "request:http:429"],
    ["http_unavailable", "turn.model_retry", "http:503"],
    ["http_unavailable", "turn.model_error", "request:http:503"],
  ]);
  assert.equal(ledger.getAccountDailyUsage(accountId).turnsCount, 4);
});

test("group model recovery leaves an open stream alone and respects cancellation during backoff", { timeout: 15_000 }, async t => {
  let requests = 0;
  const abort = new AbortController();
  const networkError = () => Object.assign(new Error("private input"), { code: "EAI_AGAIN" });
  const model = {
    ...scriptedModel([], () => [], {}),
    async doStream() {
      requests++;
      if (requests === 1) {
        return { stream: new ReadableStream({ start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "reply" });
          controller.enqueue({ type: "text-delta", id: "reply", delta: "Interrupted" });
          controller.enqueue({ type: "error", error: networkError() });
          controller.close();
        } }) };
      }
      setImmediate(() => abort.abort(new BotError("turn/cancelled")));
      throw networkError();
    },
  };
  const { engine, ledger } = await fixture(t, model, () => ({}));
  const failed = await runTurn(engine, "stream_interrupted", groupContext());
  assert.equal(failed.at(-1).status, "failed");
  assert.ok(failed.some(event => event.type === "delta" && event.delta === "Interrupted"));
  assert.equal(requests, 1);
  const cancelled = await runTurn(engine, "retry_cancelled", groupContext(), { signal: abort.signal });
  assert.equal(cancelled.at(-1).status, "cancelled");
  assert.equal(requests, 2);
  const audit = ledger.listAudit().filter(row => row.event.startsWith("turn.model_"));
  assert.deepEqual(audit.map(row => [row.event, row.outcome]), [["turn.model_error", "stream:network:EAI_AGAIN"]]);
});

test("shared group mounts only public capabilities even if caller privacy allows private access", { timeout: 15_000 }, async t => {
  const triggerAccountId = "acc_trigger";
  const calls = [];
  const handoffs = [];
  const searched = [];
  const accessChecks = [];
  const modelCalls = [];
  const quotaAccounts = [];
  const model = scriptedModel(calls, () => [
    toolCall("bot_skill_read", { slug: "public-checklist" }),
    toolCall("bot_skill_read", { slug: "private-dependent" }, "restricted-skill"),
    toolCall("bot_group_handoff", { botId: "peer_bot" }),
    toolCall("bot_group_handoff", { botId: "peer_bot" }, "duplicate-handoff"),
    toolCall("bot_web_search", { query: "public query" }),
  ], { inputTokens: 15, outputTokens: 5, totalTokens: 20 });
  const { engine, ledger } = await fixture(t, model, ({ dataDir }) => {
    const publicDir = join(dataDir, "skills");
    mkdirSync(publicDir);
    writeFileSync(join(publicDir, "public-checklist.md"), "---\nname: Public Checklist\ndescription: Openly available checklist\n---\n# Public Checklist\nPublic skill body.");
    writeFileSync(join(publicDir, "private-dependent.md"), "---\nname: Private Connector Skill\nrequiredConnectors: [gitlab]\n---\nPrivate dependent body.");
    return {
      sandbox: { readAttachment: unexpected, getDeliverableSummary: unexpected },
      skillManager: new BotSkillManager({ publicDir, store: { listByAccount: unexpected, getBySlug: unexpected }, placeholderResolver: unexpected }),
      admission: { getLiveAccountQuotas: account => { quotaAccounts.push(account); return DEFAULT_BOT_ACCOUNT_QUOTAS; } },
      modelResolver: (id, identity) => { modelCalls.push({ id, ...identity }); return model; },
      browserToolsProvider: unexpected, extraToolsProvider: unexpected,
      appConnections: { status: unexpected }, dshDispatch: { usable: unexpected },
      searchByBot: { get [botId]() { return unexpected(); } },
      defaultSearch: {
        get publicMcpServers() { return unexpected(); },
        backend: async ({ query }) => {
          searched.push(query);
          return [{ title: "Public reference", url: "https://public.example.com/reference", snippet: "Public facts" }];
        },
        fetchReader: unexpected,
      },
    };
  });
  forbidPersonalThreads(ledger, engine, unexpected);
  for (const name of ["selectForPrompt", "search", "upsert", "delete"]) ledger.memories[name] = unexpected;
  ledger.getBotComputerSettings = unexpected;
  ledger.getPersonalBotDefinition = unexpected;
  ledger.getPersonalSettingsProfile = unexpected;
  ledger.getUserModel = unexpected;
  ledger.getUserModelSelection = unexpected;
  ledger.recordTurnEvidence = unexpected;
  const group = groupContext({
    visibilityMode: "multi_account", triggerAccountId, sharedPersona: "concise",
    handoff: { allowedBotIds: [botId, "peer_bot", "not_a_member"], request: id => { handoffs.push(id); return true; } },
  });
  const triggerScope = { ...scope, accountId: triggerAccountId, threadId: `group:${groupId}` };
  await assert.rejects(runTurn(engine, "wrong_trigger", group), { code: "permission/denied" });
  await assert.rejects(runTurn(engine, "shared_attachment", group, {
    scope: triggerScope, attachments: [{ attachmentId: "private_attachment" }],
  }), { code: "permission/denied" });
  ledger.beginTurnIntent({ botId, accountId: triggerAccountId, turnId: "personal_namespace", requestId: "group/shared",
    threadId: botMainThreadId(botId, triggerAccountId), argsDigest: "different", model: modelId });
  const events = await runTurn(engine, "shared", group, {
    scope: triggerScope,
    assertAccess: permission => accessChecks.push(permission),
    loadUserMcpTools: unexpected,
    get google() { return unexpected(); },
    get cli() { return unexpected(); },
    get mail() { return unexpected(); },
    get dshSession() { return unexpected(); },
    get appConnectorActor() { return unexpected(); },
    get skillPermissionContext() { return unexpected(); },
    connectorStatuses: [{ id: "gitlab", label: "Private account connector", detail: "secret.example", status: "connected" }],
  });
  assert.deepEqual(calls[0].names.sort(), ["bot_group_handoff", "bot_read_public_url", "bot_skill_read", "bot_web_search"]);
  assert.match(JSON.stringify(calls[0].prompt), /Group discussion.*Group Speaker/);
  for (const text of ["You are a helpful, concise personal AI assistant", "Ultra-concise", "Design discussion", "Shared group memory", "Shared group summary",
    "Prior group reply", "Openly available checklist", "Please consider the group discussion"]) {
    assert.ok(JSON.stringify(calls[0].prompt).toLowerCase().includes(text.toLowerCase()), text);
  }
  assert.doesNotMatch(JSON.stringify(calls), /Public node baseline|Private profile text|Private account connector|Private history connector|Private Connector Skill|Private dependent body|Foreign group secret|secret\.example|acc_speaker|acc_trigger/);
  assert.match(JSON.stringify(calls.at(-1).prompt), /Public skill body/);
  assert.deepEqual(handoffs, ["peer_bot"]);
  assert.deepEqual(searched, ["public query"]);
  assert.ok(accessChecks.includes("search"));
  assert.equal(events.at(-1).status, "completed");
  assert.deepEqual(events.at(-1).sources, [{ kind: "web", label: "Public reference", url: "https://public.example.com/reference" }]);
  assert.ok(events.every(event => event.threadId === `group:${groupId}`));
  assert.ok(modelCalls.length > 0);
  assert.ok(modelCalls.every(call => call.id === modelId && call.botId === botId && call.accountId === triggerAccountId));
  assert.ok(quotaAccounts.length > 0 && quotaAccounts.every(id => id === triggerAccountId));
  assert.equal(ledger.getTurnById("personal_namespace").status, "intent");
  assert.equal(ledger.getTurnById("shared").accountId, triggerAccountId);
  assert.equal(ledger.getAccountDailyUsage(triggerAccountId).turnsCount, 1);
  assert.equal(ledger.getAccountDailyUsage(triggerAccountId).searchCalls, 1);
  assert.equal(ledger.getAccountDailyUsage(accountId).turnsCount, 0);
});

test("single-account group resumes an approved connector write with group context and anchor attachments", { timeout: 15_000 }, async t => {
  const calls = [];
  const writes = [];
  const attachmentReads = [];
  const text = Buffer.from("Prepared attachment for this group only.");
  const ref = { attachmentId: "shared-note", fileName: "note.txt", mimeType: "text/plain", bytes: text.length,
    sha256: createHash("sha256").update(text).digest("hex") };
  const args = { request: { action: "create_issue", projectId: "example/project", title: "Track group decision" } };
  const actor = { nodeId, botId, accountId, authEpoch: { account: 1, node: 1, botGrant: 1 }, permissions: () => scope.permissions };
  const providerUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const model = scriptedModel(calls, () => [toolCall("bot_gitlab_write", args)], providerUsage);
  const sendModelStream = model.doStream;
  let dropContinuation = true;
  model.doStream = async options => {
    if (dropContinuation && options.prompt.at(-1)?.role === "tool") {
      dropContinuation = false;
      throw new Error("temporary transport failure", { cause: { code: "EAI_AGAIN" } });
    }
    return sendModelStream(options);
  };
  const { engine, ledger } = await fixture(t, model, () => ({
    sandbox: { readAttachment: async (actorScope, id) => {
      attachmentReads.push({ ...actorScope, id });
      return { ref, data: text };
    } },
    appConnections: {
      turnVersion: () => "v1",
      status: (_, kind) => kind === "gitlab" ? { id: "gitlab", label: "GitLab", status: "connected" } : undefined,
      listGitlabForTools: () => ({ revision: 7, instances: [{ instanceId: "a".repeat(32), alias: null, host: "gitlab.example.com" }] }),
      async useGitlab(target, request, signal, approval) {
        signal.throwIfAborted();
        writes.push({ target, request, approval });
        return { iid: 1, title: request.title };
      },
    },
  }));
  forbidPersonalThreads(ledger, engine, unexpected);
  for (const [memoryScope, content] of [["account", "Personal account prefers UK spelling"], ["bot", "Personal Bot prefers Markdown"]]) {
    ledger.memories.upsert({ scope: memoryScope, accountId, botId, category: "preference", content, pinned: true,
      source: "explicit", actor: "user", maxPerScope: 10 });
  }
  ledger.memories.upsert = unexpected;
  const anchor = { botId: "anchor_bot", accountId };
  const group = groupContext({ attachmentScope: anchor });
  await assert.rejects(runTurn(engine, "wrong_anchor", groupContext({ attachmentScope: { ...anchor, accountId: "acc_foreign" } }), {
    attachments: [ref],
  }), { code: "permission/denied" });

  const workflowStore = await engine.mastra.getStorage().getStore("workflows");
  const turnId = "single_account";
  const events = await runTurn(engine, turnId, group, { attachments: [ref], appConnectorActor: actor }, async confirmation => {
    assert.deepEqual(writes, []);
    assert.equal(confirmation.toolName, "bot_gitlab_write");
    assert.equal(confirmation.argsDigest, createHash("sha256").update(botValueCanonicalJson(args)).digest("hex"));
    assert.equal((await workflowStore.listWorkflowRuns({ workflowName: "agentic-loop" })).runs.length, 0);
    const decision = { scope, turnId, confirmId: confirmation.confirmId, toolCallId: confirmation.toolCallId,
      argsDigest: confirmation.argsDigest, decision: { approved: true } };
    await assert.rejects(engine.respondConfirmation({ ...decision, argsDigest: "f".repeat(64) }), { code: "confirm/mismatch" });
    await engine.respondConfirmation(decision);
    await assert.rejects(engine.respondConfirmation(decision), { code: "confirm/already-consumed" });
  });
  assert.equal(events.at(-1).status, "completed", JSON.stringify(events.at(-1)));
  assert.ok(events.some(event => event.type === "confirm_closed" && event.reason === "approved"));
  assert.equal(dropContinuation, false);
  assert.ok(ledger.listAudit().some(row => row.event === "turn.model_retry" && row.outcome === "network:EAI_AGAIN"));
  assert.deepEqual(writes, [{ target: actor, request: args.request, approval: { revision: 7 } }]);
  assert.deepEqual(attachmentReads, [{ ...anchor, id: ref.attachmentId }]);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].names.includes("bot_memory_search"));
  assert.ok(calls[0].names.includes("bot_gitlab_write"));
  assert.ok(calls[0].names.every(name => !/bot_history_search|bot_memory_(save|update|delete)|bot_schedule_/.test(name)));
  for (const call of calls) {
    const serialized = JSON.stringify(call.prompt);
    for (const context of ["Private profile text", "Personal account prefers UK spelling", "Personal Bot prefers Markdown",
      "Shared group memory", "Prior group reply", "Prepared attachment for this group only"]) assert.ok(serialized.includes(context), context);
  }
  assert.ok(ledger.getAccountDailyUsage(accountId).tokensUsed > 300);

  ledger.setPersonalSettingsProfile(botId, accountId, {
    expectedRevision: ledger.getPersonalSettingsProfile(botId, accountId).revision, memoryEnabled: false,
  });
  ledger.memories.selectForPrompt = unexpected;
  Object.assign(providerUsage, { inputTokens: 11, outputTokens: 5, totalTokens: 16 });
  const usageBeforeDecline = ledger.getAccountDailyUsage(accountId).tokensUsed;
  const declinedTurnId = "declined_group";
  const declined = await runTurn(engine, declinedTurnId, group, { appConnectorActor: actor }, confirmation => engine.respondConfirmation({
    scope, turnId: declinedTurnId, confirmId: confirmation.confirmId, toolCallId: confirmation.toolCallId,
    argsDigest: confirmation.argsDigest, decision: { approved: false },
  }));
  assert.ok(declined.some(event => event.type === "confirm_closed" && event.reason === "declined"));
  assert.equal(declined.at(-1).status, "completed");
  assert.equal(writes.length, 1);
  assert.ok(!calls.at(-1).names.includes("bot_memory_search"));
  assert.doesNotMatch(JSON.stringify(calls.at(-1).prompt), /Personal account prefers|Personal Bot prefers/);
  assert.equal(ledger.getAccountDailyUsage(accountId).tokensUsed - usageBeforeDecline, 32);

  const abandonedTurnId = "abandoned_group";
  const abandoned = engine.sendTurnStream({
    scope, groupContext: group, appConnectorActor: actor, turnId: abandonedTurnId, requestId: `group/${abandonedTurnId}`,
    text: "Please consider the group discussion.", signal: new AbortController().signal, assertAccess: () => {},
  });
  let confirmId;
  for await (const event of abandoned) {
    if (event.type !== "confirm_request") continue;
    confirmId = event.confirmation.confirmId;
    assert.equal(ledger.getConfirmation(confirmId).status, "pending");
    break;
  }
  assert.ok(confirmId);
  assert.notEqual(ledger.getConfirmation(confirmId).status, "pending");
  assert.equal(ledger.getTurnById(abandonedTurnId).status, "unknown");
  assert.equal(writes.length, 1);
});

test("a known DSH receipt survives explicit group cancellation and stays private on revocation", { timeout: 15_000 }, async t => {
  const hostId = `h_${"a".repeat(32)}`;
  const receipt = { hostId, hostName: "Dev host", sessionId: "dev_session", workspaceName: "Project" };
  const target = { host: { hostId, displayName: receipt.hostName, grantEpoch: 1 }, switchRevision: 1,
    workspaceId: "workspace", workspaceName: receipt.workspaceName, sessionId: receipt.sessionId, sessionName: "Dev session" };
  const args = { action: "send_to_session", hostId, sessionId: receipt.sessionId, instruction: "Update project documentation" };
  const model = scriptedModel([], () => [toolCall("bot_dsh_dispatch", args)], { inputTokens: 20, outputTokens: 5, totalTokens: 25 });
  const dispatches = [];
  const { engine, ledger } = await fixture(t, model, () => ({
    sandbox: {},
    dshDispatch: {
      usable: () => true,
      turnGrant: () => ({ revision: 1, hosts: [{ hostId, grantEpoch: 1 }] }),
      read: async (_, { action }) => {
        if (action === "list_hosts") return { hosts: [{ ...target.host, online: true }] };
        if (action === "list_workspaces") return { workspaces: [{ workspaceId: target.workspaceId, title: target.workspaceName }] };
        if (action === "list_sessions") return { sessions: [{ workspaceId: target.workspaceId, sessionId: target.sessionId, title: target.sessionName }], hasMore: false };
        throw new Error("unexpected read");
      },
      prepare: async () => target,
      recordDispatchAttempt: () => null, // Group turns have no private Timeline projection.
      async execute(_actor, request, _target, signal, consumeApproval) {
        signal.throwIfAborted();
        consumeApproval();
        dispatches.push(request);
        return receipt;
      },
    },
  }));
  ledger.recordTurnEvidence = unexpected;

  for (const status of ["cancelled", "revoked"]) {
    const controller = new AbortController();
    const turnId = `dsh_${status}`;
    const events = [];
    for await (const event of engine.sendTurnStream({
      scope, turnId, requestId: `group/${turnId}`, groupContext: groupContext(), dshSession: { botId, accountId, nodeId, context: { dshDispatch: true } },
      text: "Please ask DSH to update the docs", signal: controller.signal,
      assertAccess: () => controller.signal.throwIfAborted(),
    })) {
      events.push(event);
      if (event.type === "confirm_request") {
        const { confirmId, toolCallId, argsDigest } = event.confirmation;
        await engine.respondConfirmation({ scope, turnId, confirmId, toolCallId, argsDigest, decision: { approved: true } });
      }
      if (event.type === "tool_progress" && event.toolName === "bot_dsh_dispatch" && event.phase === "completed") {
        controller.abort(new BotError(status === "cancelled" ? "turn/cancelled" : "permission/denied"));
      }
    }
    assert.ok(events.some(event => event.type === "confirm_closed" && event.reason === "approved"));
    const terminal = events.at(-1);
    assert.equal(terminal.status, status === "cancelled" ? "cancelled" : "failed");
    assert.deepEqual(terminal.dshDispatches, status === "cancelled" ? [receipt] : undefined);
  }
  assert.deepEqual(dispatches, [args, args]);
});

test('task evidence matches the persisted private Mastra row and the original bytes', async t => {
  const model = scriptedModel([], () => [], { inputTokens: 15, outputTokens: 5, totalTokens: 20 });
  const {ledger,engine} = await fixture(t,model,()=>({}));
  const actor = {...scope,platformId,spaceId:'dev',deviceEpoch:1,deviceId:'phone',accountEpoch:1,nodeEpoch:1};
  const text = '  只读\r\n```\n</turn> & e\u0301\n```\n禁止推送  ';
  const turnId = 'task-evidence', id = `user:${turnId}`;
  ledger.rememberTaskInput(actor,id,text);
  const events = await runTurn(engine,turnId,undefined,{text});
  assert.equal(events.at(-1).status,'completed');
  const persisted = engine.readTaskText(scope,id);
  assert.equal(persisted,text);
  assert.equal(ledger.taskInput(actor,id,persisted).text,text);
  assert.equal(engine.readTaskText({...scope,threadId:'wrong'},id),null);
  assert.equal(engine.readTaskText({...scope,accountId:'other'},id),null);
  assert.equal(ledger.taskInput({...actor,spaceId:'other'},id,text),null);
  assert.equal(ledger.taskInput(actor,id,text.trim()),null);
  assert.equal(ledger.taskInput({...actor,botGrantEpoch:2},id,text),null);
});
