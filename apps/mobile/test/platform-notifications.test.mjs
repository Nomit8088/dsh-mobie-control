/**
 * Pure-logic unit tests for the Phase C item 19 platform notification runtime
 * (apps/mobile/src/native/platform-notification-runtime.ts).
 *
 * These exercise the security-critical policy WITHOUT Android:
 *  - stale scope / stale generation actions are dropped
 *  - a retired scope is dropped
 *  - the current scope is allowed
 *  - retirement marks the scope durably retired BEFORE cancelling visible
 *  - a crash mid-logout still leaves the scope retired
 *  - a future persisted schema is rejected (fail closed)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
  createPlatformNotificationRuntime,
  decideHeadlessStartFromTaskData,
  envelopeFromAction,
  executeNotificationRetirement,
  mayExecute,
  parseNotificationEnvelope,
  planNotificationRetirement,
  PLATFORM_NOTIFICATION_ENVELOPE_SCHEMA_VERSION,
  ALLOW,
} from "../src/native/platform-notification-runtime.ts";
import { createPlatformScope, platformScopeKey } from "../src/store/platform-scope.ts";

const nativeIndexSource = new URL("../src/native/index.ts", import.meta.url).href;
const nativeStub = "platform-notification-native-test:module";
const nativeHooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === nativeIndexSource && (specifier === "react-native" || specifier.endsWith("modules/dsh-mobile-native/index.ts"))) {
      return { url: nativeStub, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === nativeStub) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          export const Platform = { OS: "android", Version: 34 };
          export const PermissionsAndroid = {};
          export const getNativeModule = () => globalThis.__platformNotificationNative;
          export const isNativeModuleLinked = () => true;
        `,
      };
    }
    return next(url, context);
  },
});
let createNativePlatformNotificationBridge;
try {
  ({ createNativePlatformNotificationBridge } = await import(nativeIndexSource));
} finally {
  nativeHooks.deregister();
}

const NOW = 1_790_000_000_000;

const scopeA = createPlatformScope({
  accountId: "acc_1234567890abcdef",
  hostId: "h_0123456789abcdef0123456789abcdef",
  registrationId: "reg_1234567890abcdef",
  bindingId: "b_fedcba9876543210fedcba9876543210",
});
const scopeB = createPlatformScope({
  accountId: "acc_fedcba9876543210",
  hostId: "h_0123456789abcdef0123456789abcdef",
  registrationId: "reg_1234567890abcdef",
  bindingId: "b_fedcba9876543210fedcba9876543210",
});
const fence = (bootId = "boot-1", connectionGeneration = 1, taskGeneration = 1) => ({
  bootId,
  connectionGeneration,
  taskGeneration,
});

const envelope = (over = {}) => ({
  schemaVersion: PLATFORM_NOTIFICATION_ENVELOPE_SCHEMA_VERSION,
  scope: scopeA,
  fence: fence(),
  recordId: "rec_1",
  actionId: "allow",
  ...over,
});

test("current scope + matching generation is allowed", () => {
  const decision = mayExecute(scopeA, fence(), scopeA, fence(), { now: NOW });
  assert.deepEqual(decision, ALLOW);
});

test("stale scope (different account) is dropped even with identical generation", () => {
  const decision = mayExecute(scopeB, fence(), scopeA, fence(), { now: NOW });
  assert.deepEqual(decision, { decision: "drop", reason: "scope-mismatch" });
});

test("stale connection generation is dropped", () => {
  const decision = mayExecute(scopeA, fence("boot-1", 2, 1), scopeA, fence("boot-1", 1, 1), { now: NOW });
  assert.deepEqual(decision, { decision: "drop", reason: "generation-mismatch" });
});

test("stale task generation is dropped", () => {
  const decision = mayExecute(scopeA, fence("boot-1", 1, 9), scopeA, fence("boot-1", 1, 1), { now: NOW });
  assert.deepEqual(decision, { decision: "drop", reason: "generation-mismatch" });
});

test("boot id change fences a same-account action", () => {
  const decision = mayExecute(scopeA, fence("boot-2", 1, 1), scopeA, fence("boot-1", 1, 1), { now: NOW });
  assert.deepEqual(decision, { decision: "drop", reason: "generation-mismatch" });
});

test("no active scope drops (business not up yet)", () => {
  assert.deepEqual(mayExecute(null, null, scopeA, fence(), { now: NOW }), {
    decision: "drop",
    reason: "no-active-scope",
  });
});

test("missing incoming envelope is dropped as invalid", () => {
  assert.deepEqual(mayExecute(scopeA, fence(), null, null, { now: NOW }), {
    decision: "drop",
    reason: "invalid",
  });
});

test("retired scope is dropped even when the durable scope/generation still match", () => {
  const retiredScopeKeys = new Set([platformScopeKey(scopeA)]);
  const decision = mayExecute(scopeA, fence(), scopeA, fence(), { retiredScopeKeys, now: NOW });
  assert.deepEqual(decision, { decision: "drop", reason: "retired" });
});

test("expired action is dropped", () => {
  const decision = mayExecute(scopeA, fence(), scopeA, fence(), { now: NOW, expiresAt: NOW - 1 });
  assert.deepEqual(decision, { decision: "drop", reason: "expired" });
});

test("future-schema envelope is rejected before any field is interpreted", () => {
  const parsed = parseNotificationEnvelope(envelope({ schemaVersion: 2, scope: { broken: true } }));
  assert.deepEqual(parsed, { ok: false, reason: "future-schema" });
  // The runtime fails closed: an unparseable envelope yields null, never a record.
  const runtime = createPlatformNotificationRuntime({ now: () => NOW });
  assert.equal(runtime.ingestEnvelope(envelope({ schemaVersion: 99 })), null);
  assert.equal(runtime.ingestEnvelope({ nothing: true }), null);
});

test("valid envelope parses and preserves scope + generation", () => {
  const parsed = parseNotificationEnvelope(envelope({ expiresAt: NOW + 60_000 }));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.envelope.scope, scopeA);
    assert.deepEqual(parsed.envelope.fence, fence());
    assert.equal(parsed.envelope.actionId, "allow");
    assert.equal(parsed.envelope.expiresAt, NOW + 60_000);
  }
});

test("retirement plan marks durable retirement first", () => {
  const plan = planNotificationRetirement(scopeA);
  assert.equal(plan.scopeKey, platformScopeKey(scopeA));
  assert.deepEqual([...plan.steps], ["mark-retired-durable", "cancel-visible", "clear-records"]);
  assert.deepEqual([...plan.categories].sort(), ["action-capability", "notifications"]);
});

test("executeNotificationRetirement runs steps strictly in order", async () => {
  const calls = [];
  const result = await executeNotificationRetirement(scopeA, {
    markRetired: () => {
      calls.push("mark");
    },
    cancelVisible: () => {
      calls.push("cancel");
    },
    clearRecords: () => {
      calls.push("clear");
    },
  });
  assert.deepEqual(calls, ["mark", "cancel", "clear"]);
  assert.deepEqual(result, { scopeKey: platformScopeKey(scopeA), completed: true, retired: true });
});

test("crash during logout (cancel throws) still leaves the scope durably retired", async () => {
  const calls = [];
  const durableRetired = new Set();
  const result = await executeNotificationRetirement(scopeA, {
    markRetired: () => {
      durableRetired.add(platformScopeKey(scopeA));
      calls.push("mark");
    },
    cancelVisible: () => {
      calls.push("cancel");
      throw new Error("process killed while cancelling");
    },
    clearRecords: () => {
      calls.push("clear");
    },
  });
  assert.deepEqual(calls, ["mark", "cancel"]); // clear never ran
  assert.equal(result.completed, false);
  assert.equal(result.failedStep, "cancel-visible");
  assert.equal(result.retired, true);
  // The durable marker from the FIRST step survives the crash: the scope is retired.
  assert.equal(durableRetired.has(platformScopeKey(scopeA)), true);
  // And the same marker now fences a stale action on the following boot.
  const boot = createPlatformNotificationRuntime({ knownRetiredScopeKeys: durableRetired, now: () => NOW });
  assert.deepEqual(boot.mayExecute(scopeA, fence(), scopeA, fence(), undefined), {
    decision: "drop",
    reason: "retired",
  });
});

test("mark failure is not reported as retired (fail closed, nothing promised)", async () => {
  const result = await executeNotificationRetirement(scopeA, {
    markRetired: () => {
      throw new Error("disk full");
    },
    cancelVisible: () => {
      throw new Error("must not run");
    },
    clearRecords: () => {
      throw new Error("must not run");
    },
  });
  assert.equal(result.completed, false);
  assert.equal(result.failedStep, "mark-retired-durable");
  assert.equal(result.retired, false);
});

test("runtime.runAction gates a business execution behind the policy", async () => {
  let ran = 0;
  const runtime = createPlatformNotificationRuntime({ now: () => NOW });
  const current = runtime.ingestEnvelope(envelope());
  assert.ok(current);
  // Current scope: the action executes.
  const allowed = await runtime.runAction(scopeA, fence(), current, async () => {
    ran += 1;
    return "done";
  });
  assert.deepEqual(allowed, { executed: true, value: "done" });
  assert.equal(ran, 1);
  // Stale scope: the action does not execute.
  const stale = await runtime.runAction(scopeB, fence(), current, async () => {
    ran += 1;
    return "done";
  });
  assert.deepEqual(stale, { executed: false, reason: "scope-mismatch" });
  assert.equal(ran, 1);
});

test("native notification runtime fences a retired session but allows other sessions and a fresh generation", async () => {
  const transitions = [];
  const runtime = createPlatformNotificationRuntime({ now: () => NOW, bridge: {
    bindScope: async (_, current) => { transitions.push(["bind", current.connectionGeneration]); return true; },
    unbindScope: async (_, current) => { transitions.push(["unbind", current.connectionGeneration]); },
    retireSession: async (_, current, sessionId) => { transitions.push(["retire", current.connectionGeneration, sessionId]); },
    record: async (record) => { transitions.push(["record", record.sessionId]); },
  } });
  const current = fence();
  const next = fence("boot-1", 2, 2);
  assert.equal(await runtime.bindScope(scopeA, current), true);
  const fromQueue = envelopeFromAction(envelope({ sessionId: "S" }));
  assert.equal(fromQueue.ok, true);
  assert.equal(fromQueue.envelope.sessionId, "S");
  let finish;
  const late = runtime.runAction(scopeA, current, fromQueue.envelope, () => new Promise((resolve) => { finish = resolve; }));
  const retirement = runtime.retireSession(scopeA, current, "S");
  assert.deepEqual(await runtime.runAction(scopeA, current, fromQueue.envelope, () => assert.fail("retired action executed")),
    { executed: false, reason: "retired" });
  finish("retired result");
  assert.deepEqual(await late, { executed: false, reason: "retired" });

  function record(sessionId) {
    return { recordId: `record-${sessionId}`, scopeKey: platformScopeKey(scopeA), sessionId,
      kind: "turn", actionIds: [], createdAt: NOW };
  }
  await assert.rejects(runtime.record(record("S"), scopeA, current), /retired/);
  await runtime.record(record("T"), scopeA, current);
  await retirement;
  await runtime.unbindScope(scopeA, current);
  assert.equal(await runtime.bindScope(scopeA, next), true);
  await runtime.record(record("S"), scopeA, next);
  assert.deepEqual(await runtime.runAction(scopeA, next, fromQueue.envelope, () => assert.fail("old action executed")),
    { executed: false, reason: "generation-mismatch" });
  assert.deepEqual(transitions, [["bind", 1], ["retire", 1, "S"], ["record", "T"], ["unbind", 1], ["bind", 2], ["record", "S"]]);
});

test("runtime.retire marks retired then refuses further records for the scope", async () => {
  const result = await createPlatformNotificationRuntime({ now: () => NOW }).retire(scopeA);
  assert.equal(result.retired, true);
  assert.equal(result.completed, true);
  const runtime = createPlatformNotificationRuntime({ now: () => NOW });
  await runtime.retire(scopeA);
  assert.equal(runtime.isRetired(scopeA), true);
  await assert.rejects(
    runtime.record(
      { recordId: "r", scopeKey: platformScopeKey(scopeA), kind: "approval", actionIds: ["allow"], createdAt: NOW },
      scopeA,
      fence(),
    ),
    /retired/,
  );
  assert.deepEqual(await runtime.listInbox(scopeA), []);
});

test("untagged / unscoped incoming action is dropped (invalid), never bound to the active account", () => {
  // Mirrors the native fence: an action with no scope/fence (legacy PendingIntent)
  // must not execute against the current account — it is rejected as invalid.
  const decision = mayExecute(scopeA, fence(), null, null, { now: NOW });
  assert.equal(decision.decision, "drop");
  assert.equal(decision.reason, "invalid");
});

// The real JS headless entrypoint (apps/mobile/index.ts) runs this decision before it keeps the
// keepalive promise, so a stale/untagged task can never bring up current-account business.
test("JS headless task start: missing, unknown and unconfigured markers release the task", () => {
  assert.deepEqual(decideHeadlessStartFromTaskData({}), { proceed: false, reason: "unconfigured" });
  assert.deepEqual(decideHeadlessStartFromTaskData({ platformMarker: "other", platformConfigured: true }), { proceed: false, reason: "unconfigured" });
  assert.deepEqual(decideHeadlessStartFromTaskData({ platformMarker: "UNCONFIGURED" }), { proceed: false, reason: "unconfigured" });
});

test("JS headless task start: configured install fences untagged/unreadable/future tasks", () => {
  assert.deepEqual(decideHeadlessStartFromTaskData(null), { proceed: false, reason: "invalid" });
  assert.deepEqual(decideHeadlessStartFromTaskData({ platformMarker: "UNREADABLE", platformConfigured: true }),
    { proceed: false, reason: "marker-unreadable" });
  assert.deepEqual(decideHeadlessStartFromTaskData({ platformMarker: "FUTURE" }), { proceed: false, reason: "future-schema" });
  // Configured, but the service did not tag the task: it must not be re-attributed to whoever is
  // the current account (C-09 stale-task rule).
  assert.deepEqual(decideHeadlessStartFromTaskData({ platformMarker: "CONFIGURED" }),
    { proceed: false, reason: "untagged-when-configured" });
  assert.deepEqual(decideHeadlessStartFromTaskData({ platformMarker: "CONFIGURED", platformScopeJson: "{not json" }),
    { proceed: false, reason: "untagged-when-configured" });
});

test("JS headless task start: a tagged-but-stale-boot task never proceeds", () => {
  const tagged = {
    platformMarker: "CONFIGURED",
    platformScopeJson: JSON.stringify(scopeA),
    platformFenceJson: JSON.stringify(fence()),
  };
  assert.deepEqual(decideHeadlessStartFromTaskData(tagged), { proceed: false, reason: "stale-boot" });
  assert.deepEqual(decideHeadlessStartFromTaskData({ ...tagged, platformBindingFresh: true }),
    { proceed: true, reason: "current" });
});

test("native notification bridge forwards title/body/conceal and falls back safely when omitted or blank", async () => {
  const shown = [];
  const recorded = [];
  let failShow = false;
  globalThis.__platformNotificationNative = {
    showNotification: async (payload) => {
      if (failShow) throw new Error("channel disabled");
      shown.push(payload);
    },
    platformNotificationsRecord: async (_scope, _fence, payload) => {
      recorded.push(payload);
      return true;
    },
  };
  const bridge = createNativePlatformNotificationBridge();
  const runtime = createPlatformNotificationRuntime({ bridge, now: () => NOW });
  const base = {
    recordId: "rec_source",
    scopeKey: platformScopeKey(scopeA),
    kind: "approval",
    sessionId: "sess_1",
    pendingId: "p_1",
    actionIds: [],
    createdAt: NOW,
    expiresAt: NOW + 60_000,
  };

  await runtime.record(
    { ...base, title: "Mac mini · 待审批", body: "打开应用处理", conceal: false },
    scopeA,
    fence(),
    true,
  );
  await runtime.record(
    { ...base, recordId: "rec_default" },
    scopeA,
    fence(),
    true,
  );
  await runtime.record(
    { ...base, recordId: "rec_blank", title: "   ", body: "", conceal: false },
    scopeA,
    fence(),
    true,
  );
  assert.equal(shown.length, 3);
  assert.equal(shown[0].title, "Mac mini · 待审批");
  assert.equal(shown[0].body, "打开应用处理");
  assert.equal(shown[0].conceal, false);
  assert.equal(shown[1].title, "Cetus");
  assert.equal(shown[1].body, "会话有更新，打开应用查看");
  assert.equal(shown[1].conceal, true);
  assert.equal(shown[2].title, "Cetus");
  assert.equal(shown[2].body, "会话有更新，打开应用查看");
  assert.equal(shown[2].conceal, false);
  assert.equal(recorded.length, 0);

  // Suppressed alert records shell-only metadata without calling showNotification.
  await runtime.record(
    { ...base, recordId: "rec_suppressed", title: "Mac mini · 回合已完成", body: "打开应用查看", conceal: false },
    scopeA,
    fence(),
    false,
  );
  assert.equal(shown.length, 3);
  assert.equal(recorded.length, 1);
  assert.equal("title" in recorded[0], false);
  assert.equal("body" in recorded[0], false);
  assert.equal("conceal" in recorded[0], false);

  // Fallback shell-only record when showNotification rejects.
  failShow = true;
  await runtime.record(
    { ...base, recordId: "rec_fallback", title: "Mac mini · 待审批", body: "打开应用处理", conceal: false },
    scopeA,
    fence(),
    true,
  );
  assert.equal(recorded.length, 2);
  assert.equal(recorded[1].recordId, "rec_fallback");
  assert.equal("title" in recorded[1], false);
});

