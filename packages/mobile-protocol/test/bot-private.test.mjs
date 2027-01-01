import assert from "node:assert/strict";
import { test } from "node:test";
import * as p from "../src/index.ts";

const threadId = "main:research:acc_1";
const topic = { schemaVersion: 1, threadId, spaceId: "space_1", contextId: "ctx_2" };
const source = { threadId, spaceId: "space_1", contextId: "ctx_2", requestId: "r0", turnId: "t1",
  sourceMessageId: "m1", sourceRevision: 1, sourceKind: "operation" };
const operationId = "op_AAECAwQFBgcICQoLDA0ODw";
const step = { toolCallId: "call_read", order: 7, revision: 3, state: "stopped", retryable: true, label: "读取议题" };
const operation = { source, operationId, revision: 3, at: 100, label: "查询", steps: [step], total: 1, truncated: false };
const key = { turnId: "t1", toolCallId: "call_write", confirmId: "cf1", argsDigest: "a".repeat(64) };
const card = { ...key, source, mode: "detached", revision: 8, title: "评论", target: "项目 #7", impact: "新增一条评论",
  risk: "可见范围为项目成员", needsSecondCheck: true, allowTurnGrant: false, expiresAt: 300, updatedAt: 20,
  decision: "pending", execution: "not_started" };
const args = {
  records: { ...topic, filter: "all", cursor: "p1", limit: 50 },
  card: { ...topic, confirmId: key.confirmId },
  decide: { ...topic, ...key, expectedRevision: 8, operationId, decision: { approved: true, grantScope: "once" } },
  lookup: { ...topic, namespace: "decide", operationId },
  retryRead: { ...topic, operationId, toolCallId: step.toolCallId, expectedRevision: step.revision, requestId: "r1" },
  trust: { ...topic, turnId: key.turnId, action: "get" },
  revise: { ...topic, ...key, expectedRevision: 8, changes: [{ key: "body", value: "修订后的评论" }] },
};
const results = {
  records: { schemaVersion: 1, operations: [operation], cards: [card], tasks: [], snapshotRevision: 3, serverTime: 100 },
  card: { schemaVersion: 1, card, details: [{ label: "评论全文", value: "a".repeat(8000) }], complete: true },
  decide: { schemaVersion: 1, operationId, card: { ...card, decision: "approved", execution: "waiting" } },
  lookup: { schemaVersion: 1, state: "recorded", ref: { kind: "card", confirmId: key.confirmId } },
  retryRead: { schemaVersion: 1, requestId: "r1", turnId: "t2" },
  trust: { schemaVersion: 1, turnId: key.turnId },
  revise: { schemaVersion: 1, card: { ...card, revision: 9, argsDigest: "b".repeat(64) }, complete: true,
    details: [{ label: "评论全文", value: "修订后的评论" }], editable: args.revise.changes },
};

test("V3 host previews must identify one complete command and working directory when present", () => {
  for (const preview of [{ command: "npm run test" }, { bin: "npm", args: ["run", "test"], cwd: "~/app", timeoutMs: 1000 }]) {
    assert.equal(p.isCompleteComputerExecPreview(preview), true);
  }
  for (const preview of [null, {}, { command: " " }, { command: "cmd…" }, { command: "cmd... " }, { command: "cmd", bin: "cmd" },
    { command: "cmd", args: ["ignored"] }, { bin: "npm", args: ["run", "test…"] }, { bin: "npm", args: [42] },
    { command: "cmd", cwd: "[REDACTED]" }, { bin: "cmd", args: "run" }, { command: "cmd", extra: true }]) {
    assert.equal(p.isCompleteComputerExecPreview(preview), false);
  }
});

test("V3 edits carry no execution rights, no authority fields and no ambiguous replacements", () => {
  const method = "bot/private/revise";
  const { changes, ...base } = args.revise;
  assert.ok(p.parseBotPrivateRpcArgs(method, { ...base, prompt: "再简短一点" }));
  for (const patch of [{}, { prompt: "" }, { changes, prompt: "重写" }, { prompt: "a".repeat(241) }, { changes: [] },
    { changes: [...changes, ...changes] }, { changes, decision: { approved: true } }, { changes, expectedRevision: 0 },
    ...["__proto__", "projectId", "action", "ifMatch", "sendUpdates", "eventId", "parentId"].map(key => ({ changes: [{ key, value: "x" }] }))]) {
    assert.equal(p.parseBotPrivateRpcArgs(method, { ...base, ...patch }), null);
  }
  for (const patch of [{ complete: false }, { card: results.decide.card }, { card: { ...card, mode: "dispatch" } }, { editable: [] }]) {
    assert.equal(p.parseBotPrivateResult(method, { ...results.revise, ...patch }), null);
  }
});

test("turn trust can only grant or revoke a server-defined scope, independently of pending decisions", () => {
  const trust = { scopeId: "s1", active: false, hostId: "mac1", project: "group/repo", origin: "https://gitlab.com",
    projectHash: "a".repeat(64), tabId: "01234567-89ab-4cde-8012-3456789abcde", targetHash: "b".repeat(64),
    target: "议题列表翻页", kind: "paginate", expiresAt: 1_900_000_000_000 };
  const method = "bot/private/trust";
  for (const action of ["grant", "revoke"]) {
    const request = { ...args.trust, action, scopeId: trust.scopeId };
    assert.deepEqual(p.parseBotRpcArgs(method, request), request);
    assert.equal(p.parseBotPrivateRpcArgs(method, { ...args.trust, action }), null);
    for (const patch of [{ action: "get" }, { action: "approve" }, { scopeId: "*" }, { turnId: "" },
      { origin: trust.origin }, { trust }, { decision: args.decide.decision }, { botId: "other" }]) {
      assert.equal(p.parseBotPrivateRpcArgs(method, { ...request, ...patch }), null);
    }
  }
  assert.equal(p.parseBotPrivateRpcArgs("bot/private/decide", { ...args.decide, scopeId: trust.scopeId }), null);
  const parse = patch => p.parseBotPrivateResult(method, { ...results.trust, trust: { ...trust, ...patch } });
  assert.deepEqual(parse({}).trust, trust);
  assert.equal(parse({ active: true }).trust.active, true);
  for (const field of Object.keys(trust)) {
    const partial = { ...trust };
    delete partial[field];
    assert.equal(p.parseBotPrivateResult(method, { ...results.trust, trust: partial }), null);
  }
  for (const patch of [{ active: 1 }, { scopeId: "" }, { target: "\u202ehidden" }, { project: "a/*" },
    { hostId: "*" }, { expiresAt: -1 }, { token: "leak" }, { kind: "submit" }]) assert.equal(parse(patch), null);
});

test("private review attribution preserves human fallback, separates execution and rejects contradictory automatic approvals", () => {
  const live = { ...card, mode: "live", needsSecondCheck: false };
  const ai = { source: "ai", stage: "enforce", mode: "smart", reason: "low_risk", kind: "paginate", reviewModelId: "provider/model", elapsedMs: 24 };
  const parse = (review, patch = {}) => p.parseBotPrivateResult("bot/private/card", { ...results.card,
    card: { ...live, decision: "approved", execution: "waiting", review, ...patch } });
  for (const execution of ["waiting", "running", "failed", "succeeded", "not_executed", "unknown"]) assert.ok(parse(ai, { execution }));
  assert.ok(parse({ source: "rule", mode: "smart", reason: "low_risk", kind: "query" }));
  const trusted = { source: "trust", mode: "trust", reason: "low_risk", kind: "filter" };
  assert.equal(parse(trusted), null);
  assert.ok(parse({ ...trusted, scopeId: "scope1" }));
  assert.ok(parse({ source: "human", mode: "smart", reason: "timeout" }, live));
  assert.ok(parse({ ...ai, source: "human", stage: "shadow", suggestion: "allow" }, live));
  for (const patch of [live, { needsSecondCheck: true }, { allowTurnGrant: true }, { mode: "dispatch" },
    { decision: "declined", execution: "not_executed" }]) assert.equal(parse(ai, patch), null);
  for (const patch of [{ mode: "manual" }, { stage: "shadow" }, { suggestion: "manual" }, { source: "forged" },
    { reason: "timeout" }, { reason: "unknown" }, { reviewModelId: "" }, { kind: "download" }, { elapsedMs: -1 },
    { token: "never persist" }, { rawReason: "page text" }]) assert.equal(parse({ ...ai, ...patch }), null);
});

test("R6 legacy evidence is true-only, server-only and optional on live requests", () => {
  const confirmation = { ...key, toolName: "bot_browser_download", title: "下载", summary: "下载文件",
    argsPreview: {}, createdAt: 10, expiresAt: 20 };
  const frame = { t: "bot/confirm/request", turnId: key.turnId, threadId, seq: 1, confirmation };
  assert.deepEqual(p.parseBotServerFrame(JSON.stringify(frame)), frame);
  const parse = legacyLive => p.parseBotServerFrame(JSON.stringify({ ...frame, confirmation: { ...confirmation, legacyLive } }));
  assert.equal(parse(true).confirmation.legacyLive, true);
  for (const value of [false, "true", 1, null]) assert.throws(() => parse(value), { code: "protocol/bad-frame" });
  assert.throws(() => p.parseBotRpcArgs("bot/confirm/respond", { ...key, legacyLive: true, decision: { approved: true } }),
    { code: "protocol/args-invalid" });
});

test("A08 exact private RPC registration, envelope routing and versioned results", () => {
  assert.deepEqual(p.BOT_RPC_METHODS.filter(m => m.startsWith("bot/private/")), [...Object.keys(args).map(k => `bot/private/${k}`), "bot/private/resolve", "bot/private/toolTrace"]);
  for (const [name, value] of Object.entries(args)) {
    const method = `bot/private/${name}`;
    const req = { t: "req", id: "rpc1", method, args: value };
    assert.deepEqual(p.parseBotClientFrame(JSON.stringify(req)), req);
    assert.deepEqual(p.parseBotPrivateResult(method, results[name]), results[name]);
    for (const patch of [{ schemaVersion: 2 }, { rawArgs: "leak" }, { accountId: "spoof" }]) {
      assert.throws(() => p.parseBotRpcArgs(method, { ...value, ...patch }), { code: "protocol/args-invalid" });
      assert.equal(p.parseBotPrivateResult(method, { ...results[name], ...patch }), null);
    }
    for (const threadId of ["group:a", " ", "a".repeat(257), `t:bot:user:ct_${"1".repeat(32)}`]) {
      assert.equal(p.parseBotPrivateRpcArgs(method, { ...value, threadId }), null);
    }
  }
  assert.equal(p.isBotPrivateMethod("bot/private/execute"), false);
  assert.throws(() => p.parseBotRpcArgs("bot/confirm/respond", args.decide), { code: "protocol/args-invalid" });
  for (const code of ["private/stale", "private/conflict", "private/result-unknown"]) assert.equal(new p.BotError(code).retryable, false);
});

test("A08 rejects injected identities, command payloads, unsafe operation IDs and conflicting decision keys", () => {
  const parse = patch => p.parseBotPrivateRpcArgs("bot/private/decide", { ...args.decide, ...patch });
  assert.ok(parse({ decision: { approved: false, reason: "拒".repeat(512) } }));
  assert.ok(parse({ decision: { approved: true, grantScope: "turn" } }));
  for (const decision of [{ approved: true }, { approved: false, grantScope: "once" }, { approved: true, grantScope: "all" },
    { approved: false, reason: "拒".repeat(513) }, { approved: true, grantScope: "once", reason: "no" }]) assert.equal(parse({ decision }), null);
  for (const operationId of ["op_1", `op_${"a".repeat(22)}`, "rpc_123"]) assert.equal(parse({ operationId }), null);
  for (const patch of [{ argsDigest: "a".repeat(63) }, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, { expectedRevision: -1 },
    { toolCallId: "not a token" }, { spaceId: "bad/path" }]) assert.equal(parse(patch), null);
  assert.equal(p.parseBotPrivateRpcArgs("bot/private/retryRead", { ...args.retryRead, text: "replay" }), null);
  assert.equal(p.parseBotPrivateRpcArgs("bot/private/lookup", { ...args.lookup, namespace: "action" }), null);
  for (const limit of [0, 51, 1.25]) assert.equal(p.parseBotPrivateRpcArgs("bot/private/records", { ...args.records, limit }), null);
  let accessed = false;
  const hostile = { ...args.decide, get decision() { accessed = true; return args.decide.decision; } };
  assert.equal(p.parseBotPrivateRpcArgs("bot/private/decide", hostile), null);
  assert.equal(accessed, false);
});

test("A08 decision is independent of execution and bound to the source turn", () => {
  const parse = patch => p.parseBotPrivateResult("bot/private/card", { ...results.card, card: { ...card, ...patch } });
  const approved = { decision: "approved", execution: "waiting", grantScope: "turn" };
  assert.equal(parse(approved), null);
  assert.equal(parse({ grantScope: "once" }), null);
  assert.ok(parse({ ...approved, mode: "live", needsSecondCheck: false, allowTurnGrant: true }));
  for (const decision of ["declined", "expired", "revoked", "cancelled"]) {
    assert.ok(parse({ decision, execution: "not_executed" }));
    assert.equal(parse({ decision, execution: "succeeded" }), null);
  }
  for (const execution of ["waiting", "running", "succeeded", "failed", "not_executed", "unknown"]) {
    assert.ok(parse({ decision: "approved", execution }));
    assert.equal(parse({ execution }), null);
  }
  for (const patch of [{ source: { ...source, turnId: "wrong" } }, { source: { ...source, payload: 1 } }, { allowTurnGrant: true },
    { risk: " " }, { target: "x".repeat(513) }, { argsPreview: {} }, { decision: "approved" }]) assert.equal(parse(patch), null);
  assert.equal(p.parseBotPrivateResult("bot/private/decide", { ...results.decide, card }), null);
  assert.equal(p.parseBotPrivateResult("bot/private/lookup", { ...results.lookup, state: "unknown" }), null);
  assert.ok(p.parseBotPrivateResult("bot/private/lookup", { schemaVersion: 1, state: "unknown" }));
});

test("A08 snapshots bound steps, truncation, duplicate cards and UTF-8 page size", () => {
  const parse = patch => p.parseBotPrivateResult("bot/private/records", { ...results.records, ...patch });
  for (const steps of [[step, step], [{ ...step, state: "running" }], [{ ...step, text: "raw" }],
    Array.from({ length: 33 }, (_, i) => ({ ...step, order: i, toolCallId: `call_${i}` }))]) {
    assert.equal(parse({ operations: [{ ...operation, steps, total: steps.length }] }), null);
  }
  assert.ok(parse({ operations: [{ ...operation, total: 33, truncated: true }] }));
  assert.equal(parse({ operations: [{ ...operation, total: 33 }] }), null);
  assert.equal(parse({ cards: [card, card] }), null);
  assert.equal(parse({ tasks: ["forged"] }), null);
  assert.equal(p.parseBotPrivateResult("bot/private/card", { ...results.card, details: Array(2).fill({ label: "内容", value: "内".repeat(64_000) }) }), null);
});

test("A08 invalidation is a content-free signal, only card notifications carry a push identity", () => {
  const frame = { t: "bot/private/changed", schemaVersion: 1, threadId, kind: "card", id: card.confirmId, revision: 4 };
  const pushed = { ...frame, pushEventId: `bpe_${"b".repeat(64)}`, expiresAt: 900 };
  for (const v of [frame, pushed, { ...frame, kind: "operation", id: operationId }]) assert.deepEqual(p.parseBotServerFrame(JSON.stringify(v)), v);
  for (const v of [{ ...frame, expiresAt: 20 }, { ...frame, title: "secret" }, { ...pushed, kind: "action" },
    { ...pushed, kind: "operation", id: operationId }, { ...pushed, pushEventId: "forged" }]) {
    assert.throws(() => p.parseBotServerFrame(JSON.stringify(v)), { code: "protocol/bad-frame" });
  }
});
