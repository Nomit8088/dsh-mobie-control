/**
 * Gateway Skill resources in the managed-skill entry: list projection, preview → confirm → commit,
 * single in-flight operation, expiry, permission loss, stale results and lost-response reconciliation.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { isSkillListResponse, parseSkillRequest } from "@dsh-mobile/protocol";
import { SkillResourcesStore } from "../src/store/skill-resources.ts";
import { skillActionAllowed, skillConfirmationSummary, skillResourceRow } from "../src/store/skill-resources-view.ts";
import { parseSkillListResponse, parseSkillResult } from "../src/agent/skill-resources.ts";

const hex = c => c.repeat(32);
const ACCOUNT = "acc_AAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "acc_BBBBBBBBBBBBBBBBBBBBBA";
const NODE = `bn_${hex("1")}`;
const SKILL = `skill_${hex("a")}`;
const FORK = `skill_${hex("b")}`;
const R1 = `release_${hex("1")}`, R2 = `release_${hex("2")}`, UP = `release_${hex("9")}`;
const CONFIRM = `confirmation_${hex("c")}`;
const own = { targetKind: "node", targetId: NODE, accountId: ACCOUNT, botId: "research", spaceId: `space_${hex("5")}` };
const foreign = { ...own, accountId: OTHER, botId: "support" };

function skill(overrides = {}) {
  return {
    skillId: SKILL, slug: "plan", name: "Roadmap", description: "Plans work", ownerKind: "shared", ownerId: OTHER,
    revision: 7, publishMode: "confirm", role: "use", currentReleaseId: R2, currentVersion: "2.0", canFork: false, removals: [],
    targets: [own], installs: [{ target: own, desiredReleaseId: R2, desiredVersion: "2.0", desiredRevision: 3, state: "applied", action: "install",
      appliedReleaseId: R2, appliedVersion: "2.0", appliedRevision: 3 }],
    ...overrides,
  };
}

const diff = { files: [], scopeChanges: ["targets"], targets: [own] };
const previewReply = (expiresAt = 2_000_000) => ({ revision: 7, changeDigest: "d".repeat(64), diff, confirmationId: CONFIRM, expiresAt });

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

function harness({ items = [skill()], supported = true, nowValue = 1_000_000 } = {}) {
  const clock = { value: nowValue };
  let session = { platformOrigin: "https://cetus.example", platformId: "platform", accountId: ACCOUNT, loginSessionId: "login",
    deviceId: "device", deviceKeyFingerprint: "key" };
  let generation = { bootId: "boot", connectionGeneration: 1, taskGeneration: 1 };
  const calls = [];
  const state = { items };
  let counter = 0;
  const handlers = {
    list: () => supported ? { ok: true, value: { supported: true, value: { items: state.items } } } : { ok: true, value: { supported: false } },
    preview: () => ({ ok: true, value: { supported: true, value: previewReply() } }),
    remove: () => ({ ok: true, value: { supported: true, value: { revision: 8, state: "uninstalled" } } }),
    restore: () => ({ ok: true, value: { supported: true, value: { revision: 8, state: "restored" } } }),
    rollback: () => ({ ok: true, value: { supported: true, value: { revision: 8 } } }),
    track: () => ({ ok: true, value: { supported: true, value: { revision: 8, state: "ignored" } } }),
    status: () => ({ ok: true, value: { supported: true, value: { state: "unknown" } } }),
  };
  const account = {
    getAuthorizedSession: () => session,
    currentGeneration: () => generation,
    async skillResource(method, registrationId, body, options) {
      // Every body sent must already be a valid App-channel request.
      assert.ok(parseSkillRequest("app", method, body), `${method} body is invalid: ${JSON.stringify(body)}`);
      calls.push({ method, registrationId, body, signal: options.signal, timeoutMs: options.timeoutMs });
      return handlers[method](body, options);
    },
  };
  const crypto = { randomBytes: async n => Uint8Array.from({ length: n }, () => ++counter % 256) };
  const store = new SkillResourcesStore({ account, crypto, now: () => clock.value });
  store.reset({ registrationId: "reg_1", epoch: 1 });
  return {
    store, calls, handlers, clock, state,
    snapshot: () => store.getSnapshot(),
    setSession: next => { session = next; },
    bumpGeneration: () => { generation = { ...generation, connectionGeneration: generation.connectionGeneration + 1 }; },
    methods: () => calls.map(call => call.method),
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("rows show upstream, conflict, retired and per-target install states; actions follow role", () => {
  const removedAt = 5;
  const fork = skill({
    skillId: FORK, role: "maintain", ownerKind: "personal", ownerId: ACCOUNT, upstreamId: SKILL, baseReleaseId: R1,
    upstream: { state: "available", releaseId: UP, version: "3.0", modified: true },
    candidates: [{ candidateId: `candidate_${hex("e")}`, state: "conflict", version: "2.1", baseReleaseId: R1 }],
    releases: [{ releaseId: R2, version: "2.0", createdAt: 2 }, { releaseId: R1, version: "1.0", createdAt: 1 }],
    targets: [own, foreign],
    installs: [
      { target: own, desiredReleaseId: R2, desiredVersion: "2.0", desiredRevision: 4, state: "applied", action: "rollback", appliedReleaseId: R2, appliedVersion: "2.0" },
      { target: foreign, desiredRevision: 5, state: "pending", action: "remove" },
    ],
  });
  const row = skillResourceRow(fork, ACCOUNT, true);
  assert.equal(row.title, "Roadmap · v2.0");
  assert.deepEqual(row.notices, ["上游有更新 v3.0，本地已修改", "候选 v2.1 与当前版本冲突，需在管理端三方核对"]);
  // A maintainer sees every target, but only its own appear as this account's install rows.
  assert.deepEqual(row.targets.map(t => [t.label, t.state]), [["Bot research", "已回退 · v2.0"]]);
  assert.deepEqual(row.versions.map(v => v.label), ["切换到 v1.0"]);
  assert.deepEqual(row.track.map(v => v.label), ["忽略本次更新", "采用上游 v3.0"]);

  const used = skillResourceRow(skill({ upstream: { state: "available", releaseId: UP, version: "3.0", modified: false },
    releases: [{ releaseId: R1, version: "1.0", createdAt: 1 }] }), ACCOUNT, true);
  assert.equal(used.versions.length, 0, "rollback needs maintain");
  assert.equal(used.track.length, 0, "tracking needs maintain");
  assert.ok(used.targets[0].remove, "local uninstall is allowed with role use");

  const ignored = skillResourceRow(skill({ upstream: { state: "ignored", releaseId: UP, version: "3.0", modified: false } }), ACCOUNT, true);
  assert.deepEqual(ignored.notices, ["已忽略上游 v3.0"]);
  assert.deepEqual(skillResourceRow(skill({ upstream: { state: "unavailable", modified: false } }), ACCOUNT, true).notices, ["上游已不可用"]);

  const removing = skillResourceRow(skill({ installs: [{ target: own, desiredRevision: 9, state: "pending", action: "remove" }] }), ACCOUNT, true);
  assert.equal(removing.targets[0].state, "卸载中");
  assert.equal(removing.targets[0].remove, undefined);
  const removed = skillResourceRow(skill({ installs: [{ target: own, desiredRevision: 9, state: "removed", action: "remove" }],
    removals: [{ mode: "local", target: own, revision: 8, removedAt }] }), ACCOUNT, true);
  assert.equal(removed.targets[0].state, "已卸载");
  assert.deepEqual(removed.targets[0].restore, { kind: "restore", skillId: SKILL, targetId: NODE });
  const failed = skillResourceRow(skill({ installs: [{ target: own, desiredReleaseId: R2, desiredVersion: "2.0", desiredRevision: 9, state: "failed", error: "install-failed" }] }), ACCOUNT, true);
  assert.equal(failed.targets[0].state, "安装失败");

  const retired = skillResourceRow(skill({ retiredRevision: 9, role: "maintain", releases: [{ releaseId: R1, version: "1.0", createdAt: 1 }],
    removals: [{ mode: "retire", revision: 9, removedAt }, { mode: "local", target: own, revision: 8, removedAt }],
    installs: [{ target: own, desiredRevision: 9, state: "removed", action: "remove" }] }), ACCOUNT, true);
  assert.equal(retired.retired, true);
  assert.equal(retired.notices[0], "已停用，不再分发");
  assert.equal(retired.targets[0].restoreBlocked, true);
  assert.equal(retired.versions.length, 0);
  assert.equal(skillActionAllowed(skill({ retiredRevision: 9, removals: [{ mode: "local", target: own, revision: 8, removedAt }] }), ACCOUNT,
    { kind: "restore", skillId: SKILL, targetId: NODE }), false);

  // A pre-lifecycle Gateway shows states but offers no action.
  const legacy = skillResourceRow(skill(), ACCOUNT, false);
  assert.equal(legacy.targets[0].remove, undefined);
});

test("confirmation summary reports targets, versions, three-way counts and expiry", () => {
  const summary = skillConfirmationSummary({ kind: "track", skillId: FORK, upstreamReleaseId: UP, decision: "adopt" }, "Roadmap", {
    files: [{ path: "SKILL.md", change: "modified" }], scopeChanges: [], targets: [own],
    before: { version: "2.0" }, after: { version: "3.0" },
    threeWay: { baseId: R1, theirsId: UP, oursId: R2, theirs: [{ path: "SKILL.md", change: "modified" }, { path: "references/a.md", change: "added" }], ours: [{ path: "SKILL.md", change: "modified" }] },
  }, new Date(2026, 0, 1, 9, 5, 7).getTime());
  assert.equal(summary.title, "采用上游 · Roadmap");
  assert.deepEqual(summary.lines, ["影响目标 · Bot research", "版本 · v2.0 → v3.0", "文件变更 · 1 个", "三方比较 · 上游 2 个文件，本地 1 个文件", "有效至 09:05:07"]);
});

test("local uninstall previews, then commits once with a new operationId, the same revision and the confirmation", async () => {
  const h = harness();
  const release = h.store.attach({});
  await settle();
  assert.equal(h.snapshot().status, "ready");
  assert.equal(h.snapshot().lifecycle, true);
  const action = { kind: "remove", skillId: SKILL, targetId: NODE };
  const first = h.store.preview(action);
  void h.store.preview(action); // duplicate tap while busy
  await first;
  assert.deepEqual(h.methods(), ["list", "preview"]);
  const preview = h.calls[1].body;
  assert.deepEqual({ ...preview, operationId: "x" }, { operationId: "x", expectedRevision: 7, action: "remove", change: { skillId: SKILL, mode: "local", targetId: NODE } });
  assert.equal(h.calls[1].registrationId, "reg_1");
  assert.equal(h.snapshot().confirmation.confirmationId, CONFIRM);

  const commit = h.store.confirm();
  void h.store.confirm();
  await commit;
  assert.deepEqual(h.methods(), ["list", "preview", "remove", "list"]);
  const body = h.calls[2].body;
  assert.match(body.operationId, /^operation_[0-9a-f]{32}$/);
  assert.notEqual(body.operationId, preview.operationId);
  assert.deepEqual({ ...body, operationId: "x" }, { operationId: "x", expectedRevision: 7, skillId: SKILL, mode: "local", targetId: NODE, confirmationId: CONFIRM });
  assert.equal(h.snapshot().confirmation, null);
  assert.equal(h.snapshot().notice, "已在本机卸载");
  assert.ok(h.calls.every(call => call.timeoutMs > 0 && call.signal instanceof AbortSignal));
  release();
});

test("restore and maintainer rollback commit the previewed change; non-maintainers cannot roll back", async () => {
  const removed = skill({ role: "maintain", releases: [{ releaseId: R2, version: "2.0", createdAt: 2 }, { releaseId: R1, version: "1.0", createdAt: 1 }],
    installs: [{ target: own, desiredRevision: 9, state: "removed", action: "remove" }], removals: [{ mode: "local", target: own, revision: 8, removedAt: 1 }] });
  const h = harness({ items: [removed] });
  h.store.attach({});
  await settle();
  await h.store.preview({ kind: "restore", skillId: SKILL, targetId: NODE });
  await h.store.confirm();
  assert.deepEqual({ ...h.calls[2].body, operationId: "x" }, { operationId: "x", expectedRevision: 7, skillId: SKILL, mode: "local", targetId: NODE, confirmationId: CONFIRM });
  assert.equal(h.calls[2].method, "restore");

  await h.store.preview({ kind: "rollback", skillId: SKILL, releaseId: R1 });
  assert.deepEqual(h.calls.at(-1).body.change, { skillId: SKILL, releaseId: R1 });
  await h.store.confirm();
  assert.equal(h.calls.at(-2).method, "rollback");
  assert.deepEqual({ ...h.calls.at(-2).body, operationId: "x" }, { operationId: "x", expectedRevision: 7, skillId: SKILL, releaseId: R1, confirmationId: CONFIRM });

  // The current release and a role without maintenance are never sent.
  const count = h.calls.length;
  await h.store.preview({ kind: "rollback", skillId: SKILL, releaseId: R2 });
  h.state.items = [{ ...removed, role: "use" }];
  await h.store.refresh();
  await h.store.preview({ kind: "rollback", skillId: SKILL, releaseId: R1 });
  assert.deepEqual(h.methods().slice(count), ["list"]);
});

test("an expired confirmation is never sent and needs a new preview", async () => {
  const h = harness();
  h.store.attach({});
  await settle();
  const action = { kind: "remove", skillId: SKILL, targetId: NODE };
  await h.store.preview(action);
  h.clock.value = 2_000_000;
  await h.store.confirm();
  assert.equal(h.snapshot().confirmation.expired, true);
  assert.equal(h.snapshot().message, "确认已过期，请重新预览。");
  await h.store.confirm();
  assert.deepEqual(h.methods(), ["list", "preview"]);
  h.handlers.preview = () => ({ ok: true, value: { supported: true, value: { ...previewReply(3_000_000), confirmationId: `confirmation_${hex("f")}` } } });
  await h.store.preview(action);
  assert.equal(h.snapshot().confirmation.expired, false);
  assert.notEqual(h.calls[2].body.operationId, h.calls[1].body.operationId);
  await h.store.confirm();
  assert.equal(h.calls[3].body.confirmationId, `confirmation_${hex("f")}`);
});

test("403 clears stale rows and the confirmation, then reloads; 409 asks for a new preview", async () => {
  const h = harness();
  h.store.attach({});
  await settle();
  await h.store.preview({ kind: "remove", skillId: SKILL, targetId: NODE });
  h.handlers.remove = () => ({ ok: false, error: "server", recoverable: false, status: 403, code: "permission/denied" });
  h.handlers.list = () => ({ ok: false, error: "server", recoverable: false, status: 403, code: "permission/denied" });
  await h.store.confirm();
  assert.deepEqual(h.methods(), ["list", "preview", "remove", "list"]);
  assert.deepEqual(h.snapshot().items, []);
  assert.equal(h.snapshot().confirmation, null);
  assert.equal(h.snapshot().pendingCheck, null, "a 403 is a definite rejection");
  assert.equal(h.snapshot().message, "当前账号无权读取技能。");

  const g = harness();
  g.store.attach({});
  await settle();
  g.handlers.preview = () => ({ ok: false, error: "conflict", recoverable: false, status: 409, code: "revision/conflict" });
  await g.store.preview({ kind: "remove", skillId: SKILL, targetId: NODE });
  assert.deepEqual(g.methods(), ["list", "preview", "list"]);
  assert.equal(g.snapshot().message, "技能已更新，请重新预览。");
  assert.equal(g.snapshot().items.length, 1);
});

test("late results after a view, login or generation change are dropped", async () => {
  const h = harness();
  const first = {};
  h.store.attach(first);
  await settle();
  const late = deferred();
  h.handlers.preview = () => late.promise;
  const pending = h.store.preview({ kind: "remove", skillId: SKILL, targetId: NODE });
  await settle();
  h.store.attach({}); // the managed-skill entry switched to another Bot context
  assert.equal(h.calls[1].signal.aborted, true);
  late.resolve({ ok: true, value: { supported: true, value: previewReply() } });
  await pending;
  await settle();
  assert.equal(h.snapshot().confirmation, null);

  // A list started before a login change never fills the new account.
  await settle();
  const slow = deferred();
  h.handlers.list = () => slow.promise;
  const refresh = h.store.refresh();
  await settle();
  h.setSession({ platformOrigin: "https://cetus.example", platformId: "platform", accountId: OTHER,
    loginSessionId: "login-2", deviceId: "device", deviceKeyFingerprint: "key" });
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: [] } } });
  h.store.reset({ registrationId: "reg_2", epoch: 1 });
  slow.resolve({ ok: true, value: { supported: true, value: { items: [skill()] } } });
  await refresh;
  await settle();
  assert.equal(h.snapshot().accountId, OTHER);
  assert.equal(h.calls.at(-1).registrationId, "reg_2");
  assert.deepEqual(h.snapshot().items, [], "the previous login's page was dropped");

  const g = harness();
  g.store.attach({});
  await settle();
  const stale = deferred();
  g.handlers.list = () => stale.promise;
  const reload = g.store.refresh();
  await settle();
  g.bumpGeneration();
  stale.resolve({ ok: true, value: { supported: true, value: { items: [] } } });
  await reload;
  assert.equal(g.snapshot().items.length, 1, "the stale empty page was ignored");
  assert.equal(g.snapshot().busy, false);
});

test("a lost commit keeps its method and operationId and settles only through status", async () => {
  const h = harness();
  h.store.attach({});
  await settle();
  await h.store.preview({ kind: "remove", skillId: SKILL, targetId: NODE });
  h.handlers.remove = () => ({ ok: false, error: "timeout", recoverable: true });
  await h.store.confirm();
  const operationId = h.calls[2].body.operationId;
  assert.deepEqual(h.snapshot().pendingCheck, { method: "remove", operationId, skillName: "Roadmap" });
  assert.equal(h.snapshot().message, "结果未知，请核对原操作。");
  // New writes stay blocked while the original result is unknown.
  await h.store.preview({ kind: "remove", skillId: SKILL, targetId: NODE });
  await h.store.confirm();
  assert.deepEqual(h.methods(), ["list", "preview", "remove"]);

  h.handlers.status = () => ({ ok: false, error: "network", recoverable: true });
  await h.store.reconcile();
  assert.equal(h.snapshot().pendingCheck.operationId, operationId);
  h.handlers.status = body => ({ ok: true, value: { supported: true, value: { state: "succeeded",
    receipt: { method: body.method, operationId: body.operationId, parameterDigest: "0".repeat(64), result: { revision: 8, state: "uninstalled" } } } } });
  await h.store.reconcile();
  assert.deepEqual(h.methods(), ["list", "preview", "remove", "status", "status", "list"]);
  for (const call of h.calls.filter(call => call.method === "status")) assert.deepEqual(call.body, { method: "remove", operationId });
  assert.equal(h.snapshot().pendingCheck, null);
  assert.equal(h.snapshot().notice, "原操作已完成：已在本机卸载");
  assert.equal(h.calls.filter(call => call.method === "remove").length, 1, "never resubmitted");
});

test("a commit interrupted by a context switch becomes a pending check; a login change discards it", async () => {
  const h = harness();
  h.store.attach({});
  await settle();
  await h.store.preview({ kind: "remove", skillId: SKILL, targetId: NODE });
  const lost = deferred();
  h.handlers.remove = () => lost.promise;
  const commit = h.store.confirm();
  await settle();
  h.store.attach({});
  lost.resolve({ ok: true, value: { supported: true, value: { revision: 8, state: "uninstalled" } } });
  await commit;
  await settle();
  assert.equal(h.snapshot().pendingCheck?.method, "remove");
  assert.equal(h.snapshot().pendingCheck.operationId, h.calls[2].body.operationId);
  assert.equal(h.snapshot().notice, null, "the late success was not applied");
  h.handlers.status = () => ({ ok: true, value: { supported: true, value: { state: "unknown" } } });
  await h.store.reconcile();
  assert.equal(h.snapshot().pendingCheck, null);
  assert.equal(h.snapshot().notice, "原操作未生效，可重新操作。");

  const g = harness();
  g.store.attach({});
  await settle();
  await g.store.preview({ kind: "remove", skillId: SKILL, targetId: NODE });
  const never = deferred();
  g.handlers.remove = () => never.promise;
  const interrupted = g.store.confirm();
  await settle();
  g.store.reset(null);
  never.resolve({ ok: false, error: "timeout", recoverable: true });
  await interrupted;
  assert.equal(g.snapshot().pendingCheck, null);
  assert.equal(g.snapshot().accountId, null);
});

test("an unsupported Gateway hides the section, and an unsupported write hides lifecycle actions", async () => {
  const h = harness({ supported: false });
  h.store.attach({});
  await settle();
  assert.equal(h.snapshot().status, "unsupported");
  assert.deepEqual(h.snapshot().items, []);

  const legacy = harness({ items: [(({ removals, canFork, ...rest }) => rest)(skill())] });
  legacy.store.attach({});
  await settle();
  assert.equal(legacy.snapshot().lifecycle, false);
  await legacy.store.preview({ kind: "remove", skillId: SKILL, targetId: NODE });
  assert.deepEqual(legacy.methods(), ["list"]);

  const g = harness();
  g.store.attach({});
  await settle();
  g.handlers.preview = () => ({ ok: true, value: { supported: false } });
  await g.store.preview({ kind: "remove", skillId: SKILL, targetId: NODE });
  assert.equal(g.snapshot().lifecycle, false);
  await g.store.refresh();
  assert.equal(g.snapshot().lifecycle, false, "stays hidden for this login");
});

test("response parsers accept the Gateway shapes and reject unknown fields", () => {
  const page = { items: [skill({ releases: [{ releaseId: R1, version: "1.0", createdAt: 1 }],
    upstream: { state: "unavailable", modified: false }, removals: [{ mode: "local", target: own, revision: 8, removedAt: 1, restoredAt: 2, restoreRevision: 9 }] })],
  nextCursor: "abc_DEF-1" };
  assert.deepEqual(parseSkillListResponse(page), page);
  assert.equal(parseSkillListResponse({ items: [{ ...skill(), extra: true }] }), null);
  assert.equal(parseSkillListResponse({ items: [skill({ upstream: { state: "unavailable", modified: false, releaseId: UP } })] }), null);
  const preview = { operationId: `operation_${hex("7")}`, expectedRevision: 7, action: "remove", change: { skillId: SKILL, mode: "local", targetId: NODE } };
  assert.deepEqual(parseSkillResult("preview", preview, previewReply()), previewReply());
  assert.equal(parseSkillResult("preview", preview, { ...previewReply(), extra: 1 }), null);
  const remove = { operationId: `operation_${hex("8")}`, expectedRevision: 7, skillId: SKILL, mode: "local", targetId: NODE, confirmationId: CONFIRM };
  assert.ok(parseSkillResult("remove", remove, { revision: 8, state: "uninstalled" }));
  assert.equal(parseSkillResult("remove", remove, { revision: 8, state: "restored" }), null);
  const track = { operationId: `operation_${hex("8")}`, expectedRevision: 7, skillId: SKILL, upstreamReleaseId: R1, decision: "adopt", confirmationId: CONFIRM };
  assert.deepEqual(parseSkillResult("track", track, { revision: 8, state: "adopted", releaseId: R1 }), { revision: 8, state: "adopted", releaseId: R1 });
  assert.equal(parseSkillResult("track", track, { revision: 8, state: "adopted", releaseId: SKILL }), null);
  assert.equal(parseSkillResult("rollback", { ...track, releaseId: R1 }, { revision: 8, state: "ignored" }), null, "another method's result is rejected");
  const status = { method: "remove", operationId: remove.operationId };
  assert.ok(parseSkillResult("status", status, { state: "pending" }));
  assert.equal(parseSkillResult("status", status, { state: "succeeded", receipt: { method: "remove", operationId: `operation_${hex("9")}`,
    parameterDigest: "0".repeat(64), result: { revision: 8, state: "uninstalled" } } }), null, "a receipt for another operation is rejected");
});

test("library mode lists only personal skills and hides copies, upstream, tracking and version switches", async () => {
  const removedAt = 5;
  const personal = skill({
    skillId: FORK, role: "maintain", ownerKind: "personal", ownerId: ACCOUNT, upstreamId: SKILL, baseReleaseId: R1,
    upstream: { state: "available", releaseId: UP, version: "3.0", modified: false },
    candidates: [{ candidateId: `candidate_${hex("e")}`, state: "conflict", version: "2.1", baseReleaseId: R1 }],
    releases: [{ releaseId: R2, version: "2.0", createdAt: 2 }, { releaseId: R1, version: "1.0", createdAt: 1 }],
    removals: [{ mode: "local", target: own, revision: 8, removedAt }],
  });
  const shared = skill();
  const h = harness({ items: [shared, personal] });
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: h.state.items, library: true } } });
  const release = h.store.attach({});
  await settle();
  const snap = h.snapshot();
  assert.equal(snap.library, true);
  assert.deepEqual(snap.items.map(item => item.skillId), [FORK]);
  const row = skillResourceRow(snap.items[0], ACCOUNT, snap.lifecycle, snap.library);
  assert.deepEqual(row.notices, ["候选 v2.1 与当前版本冲突，需在管理端三方核对"]);
  assert.deepEqual(row.targets.map(t => [t.label, t.state, !!t.remove, !!t.restore]), [["Bot research", "已安装 · v2.0", false, false]]);
  assert.deepEqual([row.versions, row.track], [[], []]);
  // The same row in the multi-user view still offers them; the store refuses them in library mode.
  assert.ok(skillResourceRow(personal, ACCOUNT, true).versions.length);
  for (const action of [{ kind: "rollback", skillId: FORK, releaseId: R1 }, { kind: "restore", skillId: FORK, targetId: NODE },
    { kind: "track", skillId: FORK, upstreamReleaseId: UP, decision: "adopt" }]) {
    assert.equal(skillActionAllowed(personal, ACCOUNT, action), true);
    assert.equal(skillActionAllowed(personal, ACCOUNT, action, true), false);
    await h.store.preview(action);
  }
  assert.deepEqual(h.methods(), ["list"]);
  release();
});

test("without the library flag the snapshot and rows keep the multi-user shape", async () => {
  const personal = skill({ skillId: FORK, ownerKind: "personal", ownerId: ACCOUNT });
  const h = harness({ items: [skill(), personal] });
  const release = h.store.attach({});
  await settle();
  assert.equal(Object.hasOwn(h.snapshot(), "library"), false);
  assert.deepEqual(h.snapshot().items.map(item => item.skillId), [SKILL, FORK]);
  // A later reply without the flag leaves library mode.
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: h.state.items, library: true } } });
  await h.store.refresh();
  assert.equal(h.snapshot().library, true);
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: h.state.items } } });
  await h.store.refresh();
  assert.equal(Object.hasOwn(h.snapshot(), "library"), false);
  assert.deepEqual(h.snapshot().items.map(item => item.skillId), [SKILL, FORK]);
  release();
});

const HOST_1 = `h_${hex("1")}`;
const HOST_2 = `h_${hex("2")}`;

function hostHealth(overrides = {}) {
  return {
    hostId: HOST_1,
    enabled: true,
    configState: "valid",
    platformControlEnabled: true,
    takenOver: true,
    gateway: "supported",
    revoked: false,
    toolRegistered: true,
    approvalHookRegistered: true,
    nextAction: "none",
    skillsCount: { managed: 2, conflict: 0, unmanaged: 0, excluded: 0 },
    reportedAt: 1_000_000,
    ...overrides,
  };
}

test("hostsHealth is captured only in library mode, replaced by the latest page that provides it, and cleared on downgrade, error or reset", async () => {
  const healthy = hostHealth({ hostId: HOST_1 });
  const paused = hostHealth({ hostId: HOST_2, paused: "mass-missing", reportedAt: 1_000_500 });
  const personal = skill({ skillId: FORK, ownerKind: "personal", ownerId: ACCOUNT });
  const h = harness({ items: [personal] });
  let pageCall = 0;
  // Page 2 explicitly includes hostsHealth, replacing page 1's list so a reassigned host (HOST_1) does not linger.
  h.handlers.list = () => {
    pageCall++;
    if (pageCall === 1) {
      return { ok: true, value: { supported: true, value: { items: [personal], library: true, nextCursor: "page_2", hostsHealth: [healthy] } } };
    }
    return { ok: true, value: { supported: true, value: { items: [], library: true, hostsHealth: [paused] } } };
  };
  const release = h.store.attach({});
  await settle();
  assert.equal(h.snapshot().library, true);
  assert.deepEqual(h.snapshot().hostsHealth, [paused]);

  // Page 2 omitting hostsHealth keeps page 1's hostsHealth.
  pageCall = 0;
  h.handlers.list = () => {
    pageCall++;
    if (pageCall === 1) {
      return { ok: true, value: { supported: true, value: { items: [personal], library: true, nextCursor: "page_2", hostsHealth: [healthy] } } };
    }
    return { ok: true, value: { supported: true, value: { items: [], library: true } } };
  };
  await h.store.refresh();
  assert.deepEqual(h.snapshot().hostsHealth, [healthy]);

  // Page 2 explicitly sending an empty hostsHealth array clears page 1's hostsHealth.
  pageCall = 0;
  h.handlers.list = () => {
    pageCall++;
    if (pageCall === 1) {
      return { ok: true, value: { supported: true, value: { items: [personal], library: true, nextCursor: "page_2", hostsHealth: [healthy] } } };
    }
    return { ok: true, value: { supported: true, value: { items: [], library: true, hostsHealth: [] } } };
  };
  await h.store.refresh();
  assert.equal(Object.hasOwn(h.snapshot(), "hostsHealth"), false);

  // Old Gateway in library mode omitting hostsHealth clears previous health data.
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: [personal], library: true, hostsHealth: [healthy] } } });
  await h.store.refresh();
  assert.deepEqual(h.snapshot().hostsHealth, [healthy]);
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: [personal], library: true } } });
  await h.store.refresh();
  assert.equal(h.snapshot().library, true);
  assert.equal(Object.hasOwn(h.snapshot(), "hostsHealth"), false);

  // Restore health, then confirm multi-user reply without library flag omits/clears hostsHealth.
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: [personal], library: true, hostsHealth: [paused] } } });
  await h.store.refresh();
  assert.deepEqual(h.snapshot().hostsHealth, [paused]);
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: [personal], hostsHealth: [paused] } } });
  await h.store.refresh();
  assert.equal(Object.hasOwn(h.snapshot(), "library"), false);
  assert.equal(Object.hasOwn(h.snapshot(), "hostsHealth"), false);

  // Mixed pagination (page 1 library: true with hostsHealth, page 2 missing library) drops hostsHealth.
  pageCall = 0;
  h.handlers.list = () => {
    pageCall++;
    return pageCall === 1
      ? { ok: true, value: { supported: true, value: { items: [personal], library: true, nextCursor: "page_2", hostsHealth: [paused] } } }
      : { ok: true, value: { supported: true, value: { items: [] } } };
  };
  await h.store.refresh();
  assert.equal(Object.hasOwn(h.snapshot(), "library"), false);
  assert.equal(Object.hasOwn(h.snapshot(), "hostsHealth"), false);

  // Non-403 failure when items are empty transitions to "error" and clears stale hostsHealth.
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: [], library: true, hostsHealth: [paused] } } });
  await h.store.refresh();
  assert.equal(h.snapshot().status, "ready");
  assert.deepEqual(h.snapshot().hostsHealth, [paused]);
  h.handlers.list = () => ({ ok: false, error: "network", recoverable: true, status: 503 });
  await h.store.refresh();
  assert.equal(h.snapshot().status, "error");
  assert.equal(Object.hasOwn(h.snapshot(), "hostsHealth"), false);

  // Non-403 failure when items are already loaded keeps "ready" and existing hostsHealth.
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: [personal], library: true, hostsHealth: [paused] } } });
  await h.store.refresh();
  assert.equal(h.snapshot().status, "ready");
  assert.deepEqual(h.snapshot().hostsHealth, [paused]);
  h.handlers.list = () => ({ ok: false, error: "network", recoverable: true, status: 503 });
  await h.store.refresh();
  assert.equal(h.snapshot().status, "ready");
  assert.deepEqual(h.snapshot().hostsHealth, [paused]);

  // Account switch / reset clears hostsHealth.
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: [personal], library: true, hostsHealth: [paused] } } });
  await h.store.refresh();
  assert.deepEqual(h.snapshot().hostsHealth, [paused]);
  h.setSession({ platformOrigin: "https://cetus.example", platformId: "platform", accountId: OTHER,
    loginSessionId: "login-2", deviceId: "device", deviceKeyFingerprint: "key" });
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: { items: [], library: true } } });
  h.store.reset({ registrationId: "reg_2", epoch: 1 });
  assert.equal(Object.hasOwn(h.snapshot(), "hostsHealth"), false);
  await settle();
  assert.equal(h.snapshot().accountId, OTHER);
  assert.equal(Object.hasOwn(h.snapshot(), "hostsHealth"), false);
  release();
  assert.equal(Object.hasOwn(h.snapshot(), "hostsHealth"), false);
});

test("host health helpers localize paused codes, flag all attention states, and display hostId suffix", async () => {
  const source = readFileSync(new URL("../src/screens/BotManagedSkills.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const exports = {};
  const jsx = (type, props, key) => ({ type, props, key });
  const modules = {
    react: { useEffect() {}, useSyncExternalStore: (_, getSnapshot) => getSnapshot() },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { Text: "Text", View: "View" },
    "../store/skill-resources-view.ts": { skillConfirmationSummary, skillResourceRow },
    "../ui/codex/Controls.tsx": { CodexSwitch: "CodexSwitch" },
    "../ui/codex/Primitives.tsx": { ActionButton: "ActionButton", Badge: "Badge", Card: "Card", Hint: "Hint", text: (_, opts) => opts },
    "../ui/codex/tokens.ts": { metrics: { space: { xs: 4, sm: 8 } }, useCodexColors: () => ({}), useCodexFonts: () => ({ body: 14, small: 12 }) },
  };
  compileFunction(outputText, ["require", "exports"])(name => modules[name], exports);
  const { hostNeedsAttention, hostHealthStatus, GatewaySkillResources } = exports;

  const healthy = hostHealth();
  assert.equal(hostNeedsAttention(healthy), false);
  assert.deepEqual(hostHealthStatus(healthy), { label: "正常", tone: "online" });

  const pausedCases = [
    ["mass-missing", "批量缺失"],
    ["root-unavailable", "目录不可达"],
    ["root-changed", "目录已变更"],
    ["root-overlap", "目录重叠"],
    ["state-missing", "状态缺失"],
    ["state-unavailable", "状态不可达"],
    ["state-unreadable", "状态损坏"],
    ["custom-pause", "custom-pause"],
  ];
  for (const [code, label] of pausedCases) {
    const entry = hostHealth({ paused: code });
    assert.equal(hostNeedsAttention(entry), true);
    assert.deepEqual(hostHealthStatus(entry), { label: `已暂停（${label}）`, tone: "warn" });
  }

  const attentionCases = [
    [hostHealth({ platformControlEnabled: false }), { label: "控制未启动", tone: "warn" }],
    [hostHealth({ takenOver: false }), { label: "待接管", tone: "warn" }],
    [hostHealth({ gateway: "unknown" }), { label: "待核实", tone: "warn" }],
    [hostHealth({ skillsCount: { managed: 2, conflict: 3, unmanaged: 0, excluded: 0 } }), { label: "有冲突 · 3 项", tone: "warn" }],
    [hostHealth({ revoked: true }), { label: "授权失效", tone: "danger" }],
    [hostHealth({ configState: "invalid" }), { label: "配置错误", tone: "danger" }],
    [hostHealth({ enabled: false }), { label: "未启用", tone: "idle" }],
    [hostHealth({ gateway: "unsupported" }), { label: "Gateway 不支持", tone: "danger" }],
    [hostHealth({ gateway: "offline" }), { label: "离线", tone: "offline" }],
    [hostHealth({ toolRegistered: false }), { label: "工具缺失", tone: "warn" }],
    [hostHealth({ approvalHookRegistered: false }), { label: "审批钩子缺失", tone: "warn" }],
  ];
  for (const [entry, expected] of attentionCases) {
    assert.equal(hostNeedsAttention(entry), true);
    assert.deepEqual(hostHealthStatus(entry), expected);
  }

  const distinctHost = `h_${"a".repeat(26)}bcdef0`;
  const h = harness({ items: [] });
  h.handlers.list = () => ({ ok: true, value: { supported: true, value: {
    items: [],
    library: true,
    hostsHealth: [healthy, hostHealth({ hostId: distinctHost, skillsCount: { managed: 1, conflict: 2, unmanaged: 0, excluded: 0 } })],
  } } });
  h.store.attach({});
  await settle();
  const flatten = node => {
    if (!node) return [];
    if (Array.isArray(node)) return node.flatMap(flatten);
    if (typeof node === "object" && "type" in node) {
      const resolved = typeof node.type === "function" ? node.type(node.props ?? {}) : node;
      return [resolved, ...(resolved?.props ? flatten(resolved.props.children) : [])];
    }
    return [];
  };
  const nodes = flatten(GatewaySkillResources({ store: h.store, viewKey: {} }));
  const labels = nodes.filter(n => n?.type === "Text").map(n => [n.props.children].flat().join(""));
  assert.ok(labels.includes("电脑 bcdef0"));
  assert.equal(labels.includes("电脑 aaaaaa"), false);
  assert.ok(labels.indexOf("电脑 bcdef0") < labels.indexOf(`电脑 ${HOST_1.slice(-6)}`));
  assert.ok(nodes.some(n => n?.type === "Badge" && n.props.label === "有冲突 · 2 项"));
  assert.equal(nodes.some(n => n?.type === "CodexSwitch"), false);
});

test("list response parsers accept valid hostsHealth and reject paths, bad hostIds and malformed entries", () => {
  const validPage = { items: [skill()], library: true, hostsHealth: [hostHealth({ paused: "mass-missing" })] };
  assert.equal(isSkillListResponse(validPage), true);
  assert.deepEqual(parseSkillListResponse(validPage), validPage);

  const invalidCases = [
    { items: [skill()], library: true, hostsHealth: [{ ...hostHealth(), userRoot: "/Users/alice/skills" }] },
    { items: [skill()], library: true, hostsHealth: [hostHealth({ hostId: "host_bad" })] },
    { items: [skill()], library: true, hostsHealth: [hostHealth({ paused: "/tmp/leak" })] },
    { items: [skill()], library: true, hostsHealth: [hostHealth(), hostHealth()] },
  ];
  for (const invalid of invalidCases) {
    assert.equal(isSkillListResponse(invalid), false);
    assert.equal(parseSkillListResponse(invalid), null);
  }
});
