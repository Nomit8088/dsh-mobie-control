import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_REVISE } from "@dsh-mobile/protocol";
import { BotAppConnectionStore } from "../lib/app-connection-store.js";
import { BotAppConnections } from "../lib/app-connections.js";
import { gitlabReadActionSchema } from "../lib/gitlab-api.js";
import { digestApproval } from "../lib/pending-action.js";
import { PrivateGitlab } from "../lib/private-gitlab.js";
import { PrivateService } from "../lib/private-service.js";
import { BotLedger, MastraEngine, validateBotRuntimeConfig } from "../lib/index.js";
import { setup } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

const key = randomBytes(32);
const token = "gitlab-credential-for-unit-test";
const body = "仅用于回环验证\n" + "测".repeat(7990) + "尾";
const api = "/forge/api/v4";
const issuePath = `${api}/projects/23/issues/7`;
const notes = `${issuePath}/notes`;
const args = { request: { action: "comment_issue", projectId: "group/repo", iid: 7, body } };

async function fixture(t) {
  const db = new DatabaseSync(":memory:");
  const store = new BotAppConnectionStore(db);
  const actor = {
    nodeId: "bn_0123456789abcdef0123456789abcdef", accountId: `acc_${randomBytes(16).toString("base64url")}`,
    botId: "bot_fixture", authEpoch: { node: 1, account: 2, botGrant: 1, registration: 4 },
    negotiated: ["gitlab"], permissions: () => ({ connectors: true }),
  };
  const ctx = { actor, signal: new AbortController().signal, assertAccess: () => {},
    threadId: "topic1", turnId: "turn1", confirmId: "card1", argsDigest: digestApproval(args) };
  const state = {
    user: { id: 9, username: "tester", state: "active" },
    project: { id: 23, path_with_namespace: "group/repo", visibility: "private", archived: false, issues_access_level: "enabled" },
    issue: { project_id: 23, id: 42, iid: 7, confidential: false, updated_at: "2026-12-20T10:00:00Z" },
    note: { project_id: 23, noteable_id: 42, noteable_iid: 7, noteable_type: "Issue", system: false, internal: false,
      id: 52, body, author: { id: 9 } },
    post: { id: 52 }, calls: [], writes: 0, starts: 0, receipts: [],
  };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    state.calls.push(`${req.method} ${req.url}`);
    if (req.headers["private-token"] !== token) return res.writeHead(401).end();
    if (req.method === "POST") {
      state.writes++;
      assert.equal(req.url, state.expectedPath ?? notes);
      assert.ok(state.hasPermit ? state.hasPermit() : state.starts > 0);
      assert.deepEqual(JSON.parse(Buffer.concat(chunks)), { body: state.expectedBody ?? body });
      state.afterPost?.();
      if (state.lost) return res.destroy();
      return res.writeHead(state.status ?? 201).end(JSON.stringify(state.post));
    }
    assert.equal(req.method, "GET");
    if (req.url === state.denied) return res.writeHead(403).end();
    if (req.url.startsWith("/forge/api/graphql?")) {
      const query = new URL(req.url, "https://example.test").searchParams.get("query");
      assert.equal(query, '{project(fullPath:"group/repo"){issue(iid:"7"){id userPermissions{createNote}}}}');
      return res.end(JSON.stringify({ data: { project: { issue: { id: "gid://gitlab/Issue/42", userPermissions: { createNote: state.createNote } } } } }));
    }
    const response = new Map([
      [`${api}/personal_access_tokens/self`, { active: true, revoked: false, user_id: 9, scopes: state.scopes }],
      [`${api}/user`, state.user], [`${api}/projects/group%2Frepo`, state.project], [`${api}/projects/23`, state.project],
      [issuePath, state.issue], [`${notes}/52`, state.note],
    ]).get(req.url);
    if (!response) return res.writeHead(404).end();
    res.end(JSON.stringify(response));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const network = {
    resolve: async () => { state.resolving?.(); return [{ address: "93.184.215.14", family: 4 }]; },
    dial: (url, opts, reply) => request({
      hostname: "127.0.0.1", port: server.address().port, path: url.pathname + url.search,
      method: opts.method, headers: opts.headers, signal: opts.signal,
    }, reply),
  };
  const service = new BotAppConnections({ nodeId: actor.nodeId, platformId: "platform", platformOrigin: "https://platform.example.com",
    gitlab: { enabled: true } }, store, undefined, 10, randomBytes(32), network);
  t.after(async () => {
    await service.close();
    db.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const connect = { action: "connect", baseUrl: "https://gitlab.example.test/forge", accessToken: token };
  const { connection } = await service.gitlab(actor, connect);
  const adapter = new PrivateGitlab(service, key);
  db.exec("CREATE TABLE permit (id TEXT PRIMARY KEY)");
  function consume() {
    db.prepare("INSERT INTO permit VALUES (?)").run(ctx.confirmId);
    state.starts++;
  }
  function execute(sealed, context = ctx) {
    return adapter.executeOnce(context, sealed, consume, receipt => state.receipts.push(receipt));
  }
  return { service, connect, connection, ctx, actor, adapter, state, execute, consume };
}

for (const outcome of ["declined", "cancelled", "expired", "revoked", "changed", "deleted", "approved"]) {
  test(`reply save uses the verified GitLab issue and a single detached approval · ${outcome}`, async t => {
    const { actor, adapter, service, state, connection } = await fixture(t);
    Object.assign(state.issue, { title: "需求一", state: "opened", description: "整理测试路径" });
    const issue = { instanceId: connection.instanceId, revision: connection.revision, projectId: 23, iid: 7,
      issueId: 42, updatedAt: state.issue.updated_at };
    const replyAction = { kind: "brief", issue, operationId: `op_${randomBytes(16).toString("base64url")}`, originRef: "origin" };
    const { f, engine, turn, scope, threadId } = await gitlabEngine(t, actor, service, adapter, { replyActions: true, replyAction });
    const controller = new AbortController();
    const ctx = { actor, scope: scope(threadId), signal: controller.signal, assertAccess() {} };
    const { terminal } = await turn(threadId, "查看简报");
    assert.equal(terminal.status, "completed");
    state.expectedBody = state.note.body = terminal.text;
    issue.messageDigest = createHash("sha256").update(terminal.text).digest("hex");
    const records = f.ledger.privateRecords;
    const list = () => records.records(ctx.scope, { schemaVersion: 1, threadId, filter: "all" }, () => true, "peer1", Date.now());
    const { source } = list().operations[0];
    assert.equal(source.sourceMessageId, terminal.assistantMessageId);
    const prepare = () => engine.prepareSave(ctx, source, issue);
    if (outcome === "approved") {
      state.scopes = ["read_api"];
      await assert.rejects(prepare, { code: "private/stale" });
      state.scopes = ["api"];
      state.createNote = false;
      await assert.rejects(prepare, { code: "private/stale" });
      await assert.rejects(engine.prepareSave(ctx, { ...source, sourceRevision: 99 }, issue));
      state.createNote = true;
      for (const change of [{ issueId: 99 }, { revision: 99 }, { updatedAt: "other" }, { messageDigest: "other" }]) {
        await assert.rejects(engine.prepareSave(ctx, source, { ...issue, ...change }));
      }
    }
    state.scopes = ["api"];
    state.createNote = true;
    const { register } = await prepare();
    assert.deepEqual(list().cards, []);
    if (outcome === "cancelled") {
      controller.abort();
      assert.throws(register);
      assert.deepEqual(list().cards, []);
      assert.equal(state.writes, 0);
      return;
    }
    assert.throws(() => f.ledger.coord.atomic(() => { register(); throw new Error("rollback"); }), /rollback/);
    assert.deepEqual(list().cards, []);
    const card = f.ledger.coord.atomic(register);
    const { confirmId, turnId, toolCallId, argsDigest, revision } = card;
    const lookup = { schemaVersion: 1, threadId, confirmId };
    assert.equal(card.needsSecondCheck, true);
    assert.equal(card.allowTurnGrant, false);
    assert.equal((await engine.privateDetails(ctx, lookup)).details.at(-1).value, terminal.text);
    assert.equal(state.writes, 0);
    state.hasPermit = () => records.card(ctx.scope, confirmId).execution === "running";
    if (outcome === "expired") records.sweep(card.expiresAt);
    if (outcome === "revoked") state.createNote = false;
    if (outcome === "changed") state.issue.updated_at = "2026-12-21T10:00:00Z";
    const decision = { ...lookup, turnId, toolCallId, argsDigest, expectedRevision: revision,
      operationId: `op_${randomBytes(16).toString("base64url")}`,
      decision: outcome === "declined" ? { approved: false } : { approved: true, grantScope: "once" } };
    if (outcome === "deleted") {
      const db = new DatabaseSync(join(f.dir, "ledger.sqlite"));
      try { assert.equal(db.prepare("DELETE FROM thread_history_index WHERE message_id=?").run(source.sourceMessageId).changes, 1); }
      finally { db.close(); }
      await assert.rejects(engine.decidePrivate(ctx, decision), { code: "confirm/mismatch" });
      assert.equal(state.writes, 0);
      return;
    }
    const result = await engine.decidePrivate(ctx, decision);
    assert.equal(result.card.execution, outcome === "approved" ? "succeeded" : "not_executed");
    assert.deepEqual(await engine.decidePrivate(ctx, decision), result);
    assert.equal(state.writes, outcome === "approved" ? 1 : 0);
  });
}

test("GitLab approval freezes an authorized comment, consumes one permit and verifies the original full note", async t => {
  const { ctx, actor, adapter, service, execute, state, connection } = await fixture(t);
  const input = structuredClone(args);
  const card = await adapter.prepare(ctx, input);
  assert.equal(card.instanceId, connection.instanceId);
  assert.equal(card.connectorRevision, connection.revision);
  assert.match(card.target, /group\/repo #7/);
  assert.match(card.impact, /私有/);
  assert.doesNotMatch(JSON.stringify(card), /仅用于|gitlab-credential/);
  input.request.body = "substitution";
  assert.equal(adapter.details(ctx, card.sealed).at(-1).value, body);
  assert.equal(state.writes, 0);
  const device = { ...ctx, actor: { ...actor, authEpoch: { ...actor.authEpoch, registration: 6 } } };
  assert.equal(adapter.canSee(device.actor, card.sealed, ctx), true);
  state.afterPost = () => { state.issue.updated_at = "2026-12-21T00:00:00Z"; };
  const results = await Promise.all([execute(card.sealed), execute(card.sealed, device)]);
  assert.deepEqual(results.sort(), ["not_executed", "succeeded"]);
  assert.equal(state.writes, 1);
  assert.equal(state.starts, 1);
  assert.equal(state.receipts.length, 1);
  const [receipt] = state.receipts;
  const restarted = new PrivateGitlab(service, key);
  assert.equal(restarted.details(ctx, receipt).at(-1).value, "52");
  assert.ok(receipt.length < card.sealed.length / 2);
  assert.equal(await execute(receipt), "not_executed");
  assert.equal(await restarted.inspect(ctx, receipt), "succeeded");
  assert.equal(state.calls.at(-1), `GET ${notes}/52`);
  assert.equal(state.writes, 1);
  assert.equal(gitlabReadActionSchema.safeParse({ action: "get_issue_note", projectId: 23, iid: 7, noteId: 52 }).success, false);
});

for (const [field, change] of [
  ["project", { visibility: "public" }], ["project", { issues_access_level: "enabled" }],
  ["project", { path_with_namespace: "group/moved" }], ["project", { id: 24 }],
  ["issue", { confidential: false }], ["issue", { id: 43 }], ["issue", { project_id: 24 }], ["issue", { iid: 8 }],
  ["issue", { confidential: undefined }], ["project", { issues_access_level: undefined }],
  ["user", { id: 10 }], ["request", { denied: issuePath }],
]) {
  test(`GitLab immediate readback requires ${field} evidence (${Object.keys(change)[0]}=${Object.values(change)[0]})`, async t => {
    const { ctx, adapter, execute, state } = await fixture(t);
    state.project.issues_access_level = "private";
    state.issue.confidential = true;
    const { sealed } = await adapter.prepare(ctx, args);
    state.afterPost = () => {
      Object.assign(field === "request" ? state : state[field], change);
    };
    assert.equal(await execute(sealed), "unknown");
    assert.equal(state.receipts.length, 1);
    assert.equal(state.writes, 1);
  });
}

async function gitlabEngine(t, actor, service, adapter, options = {}) {
  const { f, engine, turn, scope, model } = await setup(t, { spaces: false,
    engineOptions: { appConnections: service, privateGitlab: adapter },
    scopeOptions: { botId: actor.botId, accountId: actor.accountId, permissions: { connectors: true } },
    turnOptions: { privateRecords: true, privateApproval: true, appConnectorActor: actor, assertAccess() {}, ...options } });
  const registration = { botId: actor.botId, operationId: "op_gitlab", revision: 1 };
  f.ledger.beginPersonalOperation({ ...registration, schemaVersion: 1, platformId: IDS.platformId, nodeId: actor.nodeId,
    ownerAccountId: actor.accountId, issuedAt: Date.now(), expiresAt: Date.now() + 60_000,
    change: { type: "upsert", displayName: "GitLab", avatar: null } }, registration.operationId);
  f.ledger.finishPersonalOperation({ ...registration, status: "applied", error: null,
    descriptor: { botId: actor.botId, displayName: "GitLab", description: "", avatar: null, status: "enabled",
      definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"] } });
  f.ledger.setGrantStatus(actor.botId, actor.accountId, "enabled", 1);
  engine.loadPersonalBot(f.ledger.listPersonalBotDefinitions().find(bot => bot.botId === actor.botId));
  const threadId = f.ledger.threads.createThread(actor.botId, actor.accountId, "test").threadId;
  return { f, engine, turn, scope, model, threadId };
}

test("V3 GitLab 合并请求评论完整核对，旧端无法批准截断版本，只发送人工修订内容", async t => {
  const { actor, service, adapter, state } = await fixture(t);
  const { f, engine, turn, scope, threadId } = await gitlabEngine(t, actor, service, adapter);
  const ctx = { actor, scope: scope(threadId), revisions: true, signal: new AbortController().signal, assertAccess() {} };
  const request = { action: "comment_merge_request", projectId: 23, iid: 7, body };
  const session = { ...actor, scope: ctx.scope, context: { privateRecords: true, privateApproval: true, gitlabConnection: true,
    negotiatedCaps: [BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_REVISE] } };
  const peer = { session, id: "gitlab", closed: false, closedSignal: new AbortController() };
  const admission = { nodeId: actor.nodeId, checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1 } }),
    checkAccountBotAccess: () => ({ allowed: true }), getAccountPolicy: () => ({ status: "enabled", permissions: ctx.scope.permissions }),
    privateChatEnabled: () => true };
  const svc = new PrivateService({ ledger: f.ledger, engine, admission, appConnections: service, privateGitlab: adapter },
    { peers: [], visible: () => true, send: assert.fail });
  t.after(() => svc.close());
  state.expectedBody = "请核对。".repeat(150);
  state.expectedPath = `${api}/projects/23/merge_requests/7/notes`;
  const result = await turn(threadId, "请给 GitLab MR 添加评论", { steps: [[["bot_gitlab_write", { request }]]], onApproval: async ({ confirmation }) => {
    const { confirmId, turnId, toolCallId, argsDigest } = confirmation;
    const topic = { schemaVersion: 1, threadId, confirmId };
    const original = { ...topic, turnId, toolCallId, argsDigest, expectedRevision: 1 };
    const old = { ...ctx, revisions: false };
    assert.equal((await engine.privateDetails(old, topic)).complete, false);
    assert.equal((await engine.privateDetails(ctx, topic)).editable.find(field => field.key === "body").value, body);
    const revise = () => svc.rpc(peer, session, "bot/private/revise", { ...original, changes: [{ key: "body", value: state.expectedBody }] });
    await assert.rejects(revise(), { code: "capability/unavailable" });
    session.context.privateRevise = true;
    const latest = await revise();
    assert.equal(latest.details.find(field => field.label === "body").value, state.expectedBody);
    assert.equal(f.ledger.getConfirmation(confirmId).argsPreview.request.body.length, 513);
    const permit = { ...original, argsDigest: latest.card.argsDigest, expectedRevision: 2, operationId: `op_${randomBytes(16).toString("base64url")}`,
      decision: { approved: true, grantScope: "once" } };
    await assert.rejects(engine.decidePrivate(old, permit), { code: "private/stale" });
    assert.equal(state.writes, 0);
    state.hasPermit = () => f.ledger.privateRecords.card(ctx.scope, confirmId).execution === "running";
    assert.equal((await engine.decidePrivate(ctx, permit)).card.decision, "approved");
    return true;
  } });
  assert.equal(state.writes, 1, JSON.stringify(result.events).slice(-1300));
});

test("V3 GitLab 改稿使用独立无工具模型，仍只允许同对象、同权限、最新版评论出站一次", async t => {
  const { actor, service, adapter, state } = await fixture(t);
  const { f, engine, turn, scope, model, threadId } = await gitlabEngine(t, actor, service, adapter);
  const ctx = { actor, scope: scope(threadId), revisions: true, signal: new AbortController().signal, assertAccess() {} };
  await turn(threadId, "添加评论", { plan: [["bot_gitlab_write", args]], onApproval: () => assert.fail("expected detached approval") });
  const { confirmId, turnId, toolCallId, argsDigest, revision } = f.ledger.privateRecords.records(ctx.scope,
    { schemaVersion: 1, threadId, filter: "pending" }, () => true, "peer1", Date.now()).cards[0];
  const input = { schemaVersion: 1, threadId, confirmId, turnId, toolCallId, argsDigest, expectedRevision: revision };
  const operationId = `op_${randomBytes(16).toString("base64url")}`;
  const decision = { ...input, operationId, decision: { approved: true, grantScope: "once" } };
  state.hasPermit = () => f.ledger.privateRecords.card(ctx.scope, confirmId).execution === "running";
  await assert.rejects(engine.revisePrivate(ctx, { ...input, changes: [{ key: "body", value: "/close" }] }));
  const next = await engine.revisePrivate(ctx, { ...input, changes: [{ key: "body", value: "请核对原稿。" }] });
  assert.equal(next.card.revision, 2);
  await assert.rejects(engine.decidePrivate(ctx, decision), { code: "confirm/mismatch" });
  let generated = 0;
  state.expectedBody = state.note.body = "烦请核对。";
  model.doGenerate = async opts => {
    generated++;
    assert.equal(opts.tools?.length ?? 0, 0);
    assert.doesNotMatch(JSON.stringify(opts.prompt), /仅用于回环验证|gitlab-credential-for-unit-test/);
    assert.match(JSON.stringify(opts.prompt), /请核对原稿/);
    return { content: [{ type: "text", text: JSON.stringify([{ key: "body", value: state.note.body }]) }], finishReason: "stop",
      usage: { inputTokens: 123, outputTokens: 4, totalTokens: 127 }, warnings: [] };
  };
  const before = f.ledger.getAccountDailyUsage(actor.accountId);
  const prompt = { ...input, argsDigest: next.card.argsDigest, expectedRevision: 2, prompt: "再简短一点" };
  await assert.rejects(engine.revisePrivate(ctx, { ...prompt, prompt: "password unsafe-value" }), { code: "protocol/args-invalid" });
  assert.equal(generated, 0);
  const result = await engine.revisePrivate(ctx, prompt);
  assert.equal(generated, 1);
  assert.equal(f.ledger.getAccountDailyUsage(actor.accountId).tokensUsed, before.tokensUsed + 127);
  assert.equal(result.card.revision, 3);
  assert.equal(result.card.decision, "pending");
  assert.equal(result.details.at(-1).value, state.note.body);
  assert.equal(state.writes, 0);
  await assert.rejects(engine.revisePrivate(ctx, prompt), { code: "private/stale" });
  assert.equal(generated, 1);
  const permit = { ...decision, argsDigest: result.card.argsDigest, expectedRevision: 3 };
  const settled = await engine.decidePrivate(ctx, permit);
  assert.equal(settled.card.execution, "succeeded");
  assert.deepEqual(await engine.decidePrivate(ctx, permit), settled);
  assert.equal(state.writes, 1);
});

test("V3 GitLab 授权在改稿期间撤销，迟到结果和并发改稿均不得替换原文", async t => {
  const { actor, service, adapter, state } = await fixture(t);
  const { f, engine, turn, scope, model, threadId } = await gitlabEngine(t, actor, service, adapter);
  const signal = new AbortController().signal;
  let authorized = true;
  const ctx = { actor, scope: scope(threadId), revisions: true, signal, assertAccess() { if (!authorized) throw new Error("revoked"); } };
  await turn(threadId, "添加评论", { plan: [["bot_gitlab_write", args]], onApproval: () => assert.fail("expected detached approval") });
  const { confirmId, turnId, toolCallId, argsDigest, revision } = f.ledger.privateRecords.records(ctx.scope,
    { schemaVersion: 1, threadId, filter: "pending" }, () => true, "peer1", Date.now()).cards[0];
  const input = { schemaVersion: 1, threadId, confirmId, turnId, toolCallId, argsDigest, expectedRevision: revision };
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  model.doGenerate = async () => {
    started.resolve();
    await finish.promise;
    return { content: [{ type: "text", text: JSON.stringify([{ key: "body", value: "不应保存" }]) }], finishReason: "stop",
      usage: { inputTokens: 1000, outputTokens: 4, totalTokens: 1004 }, warnings: [] };
  };
  const result = engine.revisePrivate(ctx, { ...input, prompt: "缩短评论" });
  await Promise.race([started.promise, result]);
  await assert.rejects(engine.revisePrivate(ctx, { ...input, changes: [{ key: "body", value: "并发" }] }), { code: "turn/busy" });
  authorized = false;
  finish.resolve();
  await assert.rejects(result, /revoked/);
  const saved = f.ledger.privateRecords.card(ctx.scope, confirmId);
  assert.equal(saved.revision, revision);
  assert.equal(saved.argsDigest, argsDigest);
  assert.equal(saved.decision, "pending");
  assert.equal(state.writes, 0);
});

test("GitLab restarted engine only upgrades a receipt with the approved visibility and identity", async t => {
  const { actor, service, adapter, state } = await fixture(t);
  state.project.issues_access_level = "private";
  state.issue.confidential = true;
  state.afterPost = () => { state.denied = `${notes}/52`; };
  const { f, engine, turn, scope, model, threadId } = await gitlabEngine(t, actor, service, adapter);
  const ctx = { actor, scope: scope(threadId), signal: new AbortController().signal, assertAccess() {} };
  await turn(threadId, "添加评论", { plan: [["bot_gitlab_write", args]], onApproval: () => assert.fail("expected detached approval") });
  const { confirmId, turnId, toolCallId, argsDigest, revision } = f.ledger.privateRecords.records(ctx.scope,
    { schemaVersion: 1, threadId, filter: "pending" }, () => true, "peer1", Date.now()).cards[0];
  const lookup = { schemaVersion: 1, threadId, confirmId };
  state.hasPermit = () => f.ledger.privateRecords.card(ctx.scope, confirmId).execution === "running";
  const decision = await engine.decidePrivate(ctx, { ...lookup, turnId, toolCallId, argsDigest, expectedRevision: revision,
    operationId: `op_${randomBytes(16).toString("base64url")}`, decision: { approved: true, grantScope: "once" } });
  assert.equal(decision.card.execution, "unknown");
  const dataDir = join(f.dir, "restart");
  mkdirSync(dataDir);
  f.ledger.backupTo(join(dataDir, "ledger.sqlite"));
  const messages = new DatabaseSync(join(f.dir, "mastra.sqlite"));
  try { messages.prepare("VACUUM INTO ?").run(join(dataDir, "mastra.sqlite")); }
  finally { messages.close(); }
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  const config = validateBotRuntimeConfig({ dataDir, nodeId: actor.nodeId, platformId: IDS.platformId,
    platformOrigin: "https://platform.example.com", models: [{ id: ctx.scope.defaultModel }], systemPrompt: "test" });
  const restarted = new MastraEngine({ config, ledger, modelResolver: () => model, appConnections: service,
    privateGitlab: new PrivateGitlab(service, key) });
  try {
    await restarted.start();
    state.denied = undefined;
    state.issue.updated_at = "2026-12-21T00:00:00Z";
    for (const [field, change] of [["project", { visibility: "public" }], ["project", { issues_access_level: "enabled" }],
      ["issue", { confidential: false }], ["issue", { id: 43 }], ["issue", { confidential: undefined }]]) {
      const original = state[field];
      state[field] = { ...original, ...change };
      assert.equal((await restarted.privateDetails(ctx, lookup)).card.execution, "unknown");
      assert.equal(ledger.privateRecords.card(ctx.scope, confirmId).execution, "unknown");
      state[field] = original;
    }
    state.denied = `${api}/projects/23`;
    assert.equal((await restarted.privateDetails(ctx, lookup)).card.execution, "unknown");
    state.denied = undefined;
    assert.equal((await restarted.privateDetails(ctx, lookup)).card.execution, "succeeded");
    assert.equal(state.writes, 1);
  } finally { await restarted.stop(); ledger.close(); }
});

test("GitLab readback rejects the same 1200-character excerpt, wrong author, note, issue and project", async t => {
  const { ctx, adapter, execute, state } = await fixture(t);
  const { sealed } = await adapter.prepare(ctx, args);
  const original = state.note;
  state.note = { ...original, body: body.slice(0, -1) + "差" };
  assert.equal(await execute(sealed), "unknown");
  const [receipt] = state.receipts;
  for (const change of [{ author: { id: 10 } }, { id: 51 }, { project_id: 5 }, { noteable_id: 1 },
    { noteable_iid: 2 }, { noteable_type: "MergeRequest" }, { internal: true }, { system: true }, { body: undefined }]) {
    state.note = { ...original, ...change };
    assert.equal(await adapter.inspect(ctx, receipt), "unknown");
  }
  state.note = original;
  assert.equal(await adapter.inspect(ctx, receipt), "succeeded");
  assert.equal(state.writes, 1);
});

test("GitLab approval rejects tampering, cross-card access and changed grants without dispatch", async t => {
  const { ctx, actor, adapter, service, execute, state, connection } = await fixture(t);
  assert.throws(() => new PrivateGitlab(service), /encryption key/);
  assert.throws(() => new PrivateGitlab(service, Buffer.alloc(8)), /encryption key/);
  const { sealed } = await adapter.prepare(ctx, args);
  const count = state.calls.length;
  assert.equal(new PrivateGitlab(service, randomBytes(32)).canSee(actor, sealed), false);
  assert.equal(adapter.canSee(actor, sealed, { ...ctx, confirmId: "other" }), false);
  const tampered = (sealed[0] === "a" ? "b" : "a") + sealed.slice(1);
  assert.equal(await execute(tampered), "not_executed");
  for (const change of [{ turnId: "other" }, { threadId: "other" }, { argsDigest: "0".repeat(64) }, { confirmId: "other" },
    { signal: AbortSignal.abort() }, { assertAccess: () => { throw new Error("expired"); } }]) {
    assert.equal(await execute(sealed, { ...ctx, ...change }), "not_executed");
  }
  for (const change of [{ botId: "other" }, { accountId: "other" }, { nodeId: "other" }, { negotiated: [] },
    { permissions: () => ({ connectors: false }) }, { authEpoch: { ...actor.authEpoch, botGrant: 5 } }]) {
    const other = { ...actor, ...change };
    assert.equal(adapter.canSee(other, sealed), false);
    assert.throws(() => adapter.details({ ...ctx, actor: other }, sealed), { code: "permission/denied" });
    assert.equal(await execute(sealed, { ...ctx, actor: other }), "not_executed");
  }
  await service.gitlab({ ...actor, botId: "other" }, { action: "disconnect", instanceId: connection.instanceId, revision: connection.revision });
  assert.equal(adapter.canSee(actor, sealed), false);
  assert.equal(await execute(sealed), "not_executed");
  assert.equal(state.calls.length, count);
  assert.equal(state.starts, 0);
});

test("GitLab approval refuses ambiguous instances, unapproved actions, credentials, overrides and quick actions", async t => {
  const { ctx, adapter, actor, service, state, connect, connection } = await fixture(t);
  for (const change of [{ action: "comment_merge_request" }, { body: "ok\n /close" }, { body: token },
    { body: "password=secret" }, { path: "/other" }, { iid: 0 }, { body: "text\n" }, { body: "a\r\nb" }]) {
    const input = { request: { ...args.request, ...change } };
    assert.equal(await adapter.prepare({ ...ctx, argsDigest: digestApproval(input) }, input), undefined);
  }
  assert.equal(await adapter.prepare({ ...ctx, argsDigest: "x" }, args), undefined);
  assert.equal(await adapter.prepare({ ...ctx, actor: { ...actor, negotiated: undefined } }, args), undefined);
  await service.gitlab(actor, { ...connect, baseUrl: "https://second.example.test/forge" });
  assert.equal(await adapter.prepare(ctx, args), undefined);
  const selected = { request: { ...args.request, instanceId: connection.instanceId } };
  assert.ok(await adapter.prepare({ ...ctx, argsDigest: digestApproval(selected) }, selected));
  assert.equal(state.writes, 0);
});

test("GitLab revalidation fences changed targets and revocation while resolving POST", async t => {
  const { ctx, adapter, execute, state } = await fixture(t);
  const { sealed } = await adapter.prepare(ctx, args);
  for (const [field, change] of [["user", { id: 25 }], ["project", { visibility: "public" }],
    ["project", { issues_access_level: "private" }], ["project", { path_with_namespace: "group/other" }],
    ["issue", { updated_at: "2026-12-21T00:00:00Z" }], ["issue", { confidential: true }], ["issue", { id: 41 }]]) {
    const original = state[field];
    state[field] = { ...original, ...change };
    assert.equal(await execute(sealed), "not_executed");
    state[field] = original;
  }
  let reads = 0;
  state.resolving = () => { reads++; };
  const assertAccess = () => { if (reads === 4) throw new Error("revoked while resolving POST"); };
  assert.equal(await execute(sealed, { ...ctx, assertAccess }), "not_executed");
  assert.equal(reads, 4);
  assert.equal(state.starts, 0);
  assert.equal(state.writes, 0);
});

test("GitLab writes require a successful synchronous permit, failed receipt persistence cannot trigger replay", async t => {
  const { ctx, adapter, state, consume, execute } = await fixture(t);
  const { sealed } = await adapter.prepare(ctx, args);
  const unavailable = () => { throw new Error("database unavailable"); };
  for (const claim of [unavailable, () => false, () => Promise.resolve(true)]) {
    assert.equal(await adapter.executeOnce(ctx, sealed, claim, unavailable), "not_executed");
  }
  assert.equal(state.writes, 0);
  assert.equal(await adapter.executeOnce(ctx, sealed, consume, unavailable), "unknown");
  assert.equal(state.calls.some(call => call.startsWith(`GET ${notes}`)), false);
  assert.equal(await execute(sealed), "not_executed");
  assert.equal(state.writes, 1);
});

test("GitLab receipts allow only readback on the original grant and connector revision", async t => {
  const { ctx, actor, adapter, service, state, connection, execute } = await fixture(t);
  const { sealed } = await adapter.prepare(ctx, args);
  state.note = undefined;
  assert.equal(await execute(sealed), "unknown");
  const [receipt] = state.receipts;
  const count = state.calls.length;
  assert.equal(await adapter.inspect({ ...ctx, confirmId: "other" }, receipt), "unknown");
  assert.equal(await adapter.inspect({ ...ctx, actor: { ...actor, permissions: () => ({ connectors: false }) } }, receipt), "unknown");
  await service.gitlab(actor, { action: "disconnect", instanceId: connection.instanceId, revision: connection.revision });
  assert.equal(await adapter.inspect(ctx, receipt), "unknown");
  assert.equal(state.calls.length, count);
  assert.equal(state.writes, 1);
});

for (const [label, change, outcome] of [
  ["lost POST response", { lost: true }, "unknown"], ["missing note ID", { post: {} }, "unknown"],
  ["server error", { status: 500 }, "unknown"], ["explicit denial", { status: 403 }, "failed"],
]) {
  test(`GitLab ${label} never replays or searches by text`, async t => {
    const { ctx, adapter, state, execute } = await fixture(t);
    const { sealed } = await adapter.prepare(ctx, args);
    Object.assign(state, change);
    assert.equal(await execute(sealed), outcome);
    assert.equal(state.receipts.length, 0);
    const count = state.calls.length;
    assert.equal(await adapter.inspect(ctx, sealed), "unknown");
    assert.equal(await adapter.inspect(ctx, "52"), "unknown");
    assert.equal(state.calls.length, count);
    assert.equal(await execute(sealed), "not_executed");
    assert.equal(state.calls.some(call => call.startsWith(`GET ${notes}`)), false);
    assert.equal(state.writes, 1);
  });
}
