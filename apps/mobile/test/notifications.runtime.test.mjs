import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTick } from "node:timers/promises";
import { createNotificationRuntime } from "../src/native/notification-runtime.ts";

const NOW = 1_790_000_000_000;
const STORAGE = "notifications/preferences/v1";
const key = h => JSON.stringify([h.hostId, h.bindingId]);
const host = (id, binding = "binding-" + id) => ({ hostId: id, bindingId: binding, hostName: "电脑" + id, role: "operator", wsUrl: "wss://" + id, tlsFp: "pin", hostPubKey: "pub", authEpoch: 1, addedAt: 0, certificate: {} });
const rootA = host("a"), rootB = host("b");
const approval = (pending = "p1", commandText = "pnpm test") => ({ t: "approval/request", pendingId: pending, sessionId: "session-a", agentId: "session-a", callId: "call-1", toolName: "shell", commandText, reason: "执行测试", answerable: true, createdAt: NOW, expiresAt: NOW + 60_000 });
const asPending = p => ({ ...p, kind: p.t === "approval/request" ? "approval" : "question" });
const ended = (seq, outcome = "succeeded") => ({ t: "notification/event", event: { id: "boot:" + seq, cursor: { hostBootId: "boot", seq }, kind: "session/turn-ended", sessionId: "session-a", turn: seq, seq, at: NOW, outcome, reason: outcome === "succeeded" ? "completed" : "error" } });

async function fixture({ preferences = {}, permission = true, serviceRunning = true, primaryHost = rootA, controlRequests = [] } = {}) {
  let bindings = [rootA, rootB], actionListener, primaryEvents;
  let requests = controlRequests, controlListener;
  const storageData = new Map([[STORAGE, JSON.stringify(preferences)]]);
  const shown = [], cancelled = [], acknowledgements = [], queue = [], created = [], background = [], decisions = [], stopped = [];
  const state = { permission, serviceRunning, showFailures: 0 };
  function client(initial, emit) {
    const c = {
      currentHost: initial, phase: initial ? { kind: "ready", hostBootId: "boot", generation: 1, since: NOW } : { kind: "offline" },
      capabilities: ["notification/subscribe"], pending: [], connectCalls: [], disconnectCalls: [], subscriptions: [], approvalAnswers: [], questionAnswers: [],
      recovery: { cursor: { hostBootId: "boot", seq: 0 }, events: [], reset: true }, subscribeFailures: 0,
      setForeground(v) { c.foreground = v; }, setBackgroundEnabled(v) { c.backgroundEnabled = v; },
      async connectHost(h) { c.currentHost = h; c.connectCalls.push(h.hostId); c.phase = { kind: "ready", hostBootId: "boot", generation: (c.phase.generation ?? 0) + 1, since: NOW }; emit("onPhase", c.phase); return {}; },
      async disconnect(args) {
        c.disconnectCalls.push(args); c.phase = { kind: "offline" };
        // Real AppClient emits offline even if already offline. Bound emissions
        // here solely so a production feedback loop fails instead of hanging Node.
        if (c.disconnectCalls.length <= 8) emit("onPhase", c.phase);
      },
      async subscribeNotifications(cursor) { c.subscriptions.push(cursor); if (c.subscribeFailures-- > 0) throw new Error("transient RPC failure"); return c.recovery; },
      async unsubscribeNotifications() {},
      async refreshPending() { if (c.refreshOverride) return c.refreshOverride(); return { revision: 1, items: c.pending }; },
      async answerApproval(id, value) { c.approvalAnswers.push({ id, value }); return { settleState: "settled" }; },
      async answerQuestion(id, answers) { c.questionAnswers.push({ id, answers }); return { settleState: "settled" }; },
    };
    return c;
  }
  const primary = client(primaryHost, (name, value) => primaryEvents?.[name]?.(value));
  const presenter = {
    async syncBackgroundState(value) { background.push(value); return { enabled: value.enabled, running: value.enabled && state.serviceRunning }; },
    async notificationPermission() { return { granted: state.permission, canAskAgain: true }; },
    async requestNotificationPermission() { return { granted: state.permission, canAskAgain: true }; },
    async openNotificationSettings() {},
    async showNotification(value) { if (state.showFailures-- > 0) throw new Error("notification channel disabled"); shown.push(structuredClone(value)); }, async cancelNotification(id) { cancelled.push(id); },
    async drainNotificationActions() { return [...queue]; }, async ackNotificationActions(ids) { acknowledgements.push(...ids); for (let i = queue.length - 1; i >= 0; i--) if (ids.includes(queue[i].eventId)) queue.splice(i, 1); },
    subscribeActions(listener) { actionListener = listener; return () => { actionListener = undefined; }; },
  };
  const control = {
    async snapshot() { return { requests, sources: [{ sourceId: "local", displayName: "本地助手" }], tasks: [] }; },
    subscribe(listener) { controlListener = listener; return () => {}; },
    async decideRequest(value) { decisions.push(value); return { state: value.decision }; }, async stopTask(id) { stopped.push(id); },
  };
  const runtime = createNotificationRuntime({
    primary, subscribePrimary(listener) { primaryEvents = listener; return () => { primaryEvents = undefined; }; },
    createClient(events) { const c = client(null, (name, value) => events[name]?.(value)); c.events = events; created.push(c); return c; },
    storage: { async get(k) { return storageData.get(k) ?? null; }, async set(k, v) { storageData.set(k, v); } },
    hostStore: { async list() { return bindings; } }, presenter, control, now: () => NOW, offlineDelayMs: 1,
  });
  const flush = async () => { for (let i = 0; i < 8; i++) await nextTick(); };
  const emit = (name, value) => primaryEvents?.[name]?.(value);
  const action = (notification, actionId = "allow", patch = {}) => {
    const result = { eventId: "action-" + (acknowledgements.length + queue.length), id: notification.id, hostId: notification.hostId, bindingId: notification.bindingId, kind: notification.kind, sessionId: notification.sessionId, pendingId: notification.pendingId, actionId, createdAt: NOW, ...patch };
    // Preserve any explicit immutable display revision introduced by the native contract.
    for (const field of ["version", "revision", "notificationVersion", "actionVersion", "fingerprint"]) if (notification[field] !== undefined) result[field] = notification[field];
    return result;
  };
  await runtime.start(); await flush();
  return { runtime, primary, emit, created, state, shown, cancelled, acknowledgements, queue, background, decisions, stopped, storageData, flush, action,
    dispatch(a) { queue.push(a); actionListener?.(); }, wakeActions() { actionListener?.(); },
    async hosts(value) { bindings = value; await runtime.refreshHosts(); await flush(); },
    async controlRequests(value) { requests = value; controlListener?.(); await flush(); },
  };
}
function cleanup(t, f) { t.after(() => f.runtime.dispose()); }

test("platform notification drain acknowledges and dispatches only a valid scoped open", async t => {
  const f = await fixture(); cleanup(t, f);
  const scope = { schemaVersion: 1, accountId: "acc_0123456789abcdef", hostId: "h_" + "1".repeat(32),
    registrationId: "reg_0123456789abcdef", bindingId: "b_" + "2".repeat(32) };
  const fence = { bootId: "previous-process", connectionGeneration: 3, taskGeneration: 1 };
  const valid = { kind: "completion", id: "terminal", ...scope, scope, fence, bootSignature: "android-boot",
    expiresAt: NOW + 1000, accessRevision: 5, actionId: "open", sessionId: "S", createdAt: NOW };
  const results = [];
  f.runtime.subscribeNavigation((target) => results.push({ target, acked: [...f.acknowledgements] }));
  const invalid = [{ expiresAt: NOW }, { sessionId: undefined }, { bootSignature: undefined }, { actionId: "allow" },
    { fence: { ...fence, connectionGeneration: -1 } }, { hostId: rootA.hostId }];
  for (const [index, patch] of invalid.entries()) f.dispatch({ ...valid, ...patch, eventId: `invalid-${index}` });
  f.dispatch({ ...valid, eventId: "valid-platform-open" });
  await f.flush();
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].target, { platform: { scope, fence, sessionId: "S", accessRevision: 5, expiresAt: NOW + 1000 } });
  assert.ok(results[0].acked.includes("valid-platform-open"));
  assert.equal(f.queue.length, 0);
  assert.deepEqual(f.primary.approvalAnswers, []);
  assert.deepEqual(f.primary.questionAnswers, []);
});

test("hidden preview replaces content and removes approval actions", async t => {
  const f = await fixture(); cleanup(t, f);
  await f.runtime.setHostPreferences("a", { messages: true, hidePreview: true });
  const p = approval(); f.primary.pending = [asPending(p)]; f.emit("onApproval", p); await f.flush();
  const rendered = f.shown.at(-1);
  assert.equal(rendered.title, "Cetus");
  assert.equal(rendered.body, "有一条新通知，打开应用查看");
  assert.equal(rendered.conceal, true);
  assert.equal(rendered.actions, undefined);
  assert.equal(JSON.stringify(rendered).includes("pnpm test"), false);
  assert.equal(f.runtime.snapshot().hosts.find(h => h.hostId === "a").hidePreview, true);
});

test("preferences default off, bind to exact pairing and avoid a duplicate primary socket", async t => {
  const f = await fixture(); cleanup(t, f);
  assert.equal(f.created.length, 0);
  assert.ok(f.runtime.snapshot().hosts.every(h => !h.messages && !h.background));
  await f.runtime.setHostPreferences("a", { messages: true, background: true });
  assert.equal(f.created.length, 0);
  await f.runtime.setHostPreferences("b", { messages: true, background: true }); await f.flush();
  assert.equal(f.created.length, 1); assert.deepEqual(f.created[0].connectCalls, ["b"]);
  assert.equal(JSON.parse(f.storageData.get(STORAGE))[key(rootB)].background, true);
  await f.hosts([host("a", "replacement-binding"), rootB]);
  assert.equal(f.runtime.snapshot().hosts.find(h => h.hostId === "a").messages, false);
});

test("primary handoff disconnects its old secondary before retaining a single authoritative client", async t => {
  const f = await fixture({ preferences: { [key(rootA)]: { messages: true, background: true }, [key(rootB)]: { messages: true, background: true } } }); cleanup(t, f);
  const b = f.created.find(c => c.currentHost?.hostId === "b");
  f.primary.currentHost = rootB; f.primary.phase = { kind: "ready", hostBootId: "boot", generation: 2, since: NOW };
  f.emit("onPhase", f.primary.phase); await f.flush();
  assert.equal(b.disconnectCalls.length, 1);
  const active = f.created.filter(c => c.phase.kind === "ready");
  assert.deepEqual(active.map(c => c.currentHost.hostId), ["a"]);
  assert.ok(f.runtime.snapshot().hosts.every(h => h.connected));
});

test("a failed foreground service cannot keep a secondary connection alive in background", async t => {
  const f = await fixture({ serviceRunning: false, preferences: { [key(rootB)]: { messages: true, background: true } } }); cleanup(t, f);
  assert.equal(f.created.length, 1);
  f.runtime.setForeground(false); await f.flush();
  assert.equal(f.created[0].phase.kind, "offline");
  assert.equal(f.runtime.snapshot().backgroundRunning, false);
  assert.equal(f.created.length, 1, "failed service must not manufacture replacement background sockets");
});

test("manual suspension remains durable without a phase/reconcile feedback loop", async t => {
  const f = await fixture(); cleanup(t, f);
  await f.runtime.suspendHost("a"); await f.flush();
  assert.equal(f.primary.disconnectCalls.length, 1, "offline callbacks must not recursively disconnect the already stopped primary");
  f.runtime.setForeground(false); f.runtime.setForeground(true); await f.flush();
  assert.equal(f.primary.connectCalls.length, 0);
  assert.equal(JSON.parse(f.storageData.get(STORAGE))[key(rootA)].suspended, true);
});

test("background-disabled primary is stopped once and restored on foreground return", async t => {
  const f = await fixture(); cleanup(t, f);
  f.runtime.setForeground(false); await f.flush();
  assert.equal(f.primary.disconnectCalls.length, 1);
  f.runtime.setForeground(true); await f.flush();
  assert.deepEqual(f.primary.connectCalls, ["a"]);
});

test("terminal live duplicates alert once, recovery stays silent and cursor persists", async t => {
  const f = await fixture(); cleanup(t, f);
  f.primary.recovery = { cursor: { hostBootId: "boot", seq: 1 }, events: [ended(1).event], reset: false };
  await f.runtime.setHostPreferences("a", { messages: true });
  assert.equal(f.shown.filter(n => n.kind === "completion").length, 0);
  f.emit("onNotification", ended(1)); f.emit("onNotification", ended(2)); f.emit("onNotification", ended(2)); await f.flush();
  assert.equal(f.shown.filter(n => n.kind === "completion").length, 1);
  assert.deepEqual(JSON.parse(f.storageData.get(STORAGE))[key(rootA)].cursor, { hostBootId: "boot", seq: 2 });
});

test("transient subscription RPC failure can recover on the same live connection generation", async t => {
  const f = await fixture(); cleanup(t, f);
  f.primary.subscribeFailures = 1;
  await f.runtime.setHostPreferences("a", { messages: true });
  await f.runtime.refreshHosts(); await f.flush();
  assert.equal(f.primary.subscriptions.length, 2, "failed ready setup must not permanently mark the generation initialized");
});

test("pending settled elsewhere disappears and an already queued action cannot answer it", async t => {
  const f = await fixture(); cleanup(t, f); await f.runtime.setHostPreferences("a", { messages: true });
  const p = approval(); f.primary.pending = [asPending(p)]; f.emit("onApproval", p); await f.flush();
  const rendered = f.shown.at(-1), a = f.action(rendered);
  f.primary.pending = []; f.emit("onInteractionClosed", { pendingId: p.pendingId }); await f.flush();
  f.dispatch(a); await f.flush();
  assert.deepEqual(f.primary.approvalAnswers, []); assert.ok(f.cancelled.includes(rendered.id)); assert.ok(f.acknowledgements.includes(a.eventId));
});

test("approval changed after rendering is refused and still acknowledges the one-shot action", async t => {
  const f = await fixture(); cleanup(t, f); await f.runtime.setHostPreferences("a", { messages: true });
  const p = approval(); f.primary.pending = [asPending(p)]; f.emit("onApproval", p); await f.flush();
  const rendered = f.shown.at(-1);
  f.primary.pending = [asPending({ ...p, commandText: "rm important-file" })];
  const a = f.action(rendered); f.dispatch(a); await f.flush();
  assert.deepEqual(f.primary.approvalAnswers, []); assert.ok(f.shown.at(-1).body.includes("变化")); assert.ok(f.acknowledgements.includes(a.eventId));
});

test("an action captured before a notification update cannot authorize the replacement command", async t => {
  const f = await fixture(); cleanup(t, f); await f.runtime.setHostPreferences("a", { messages: true });
  const first = approval(); f.primary.pending = [asPending(first)]; f.emit("onApproval", first); await f.flush();
  const oldAction = f.action(f.shown.at(-1)); f.queue.push(oldAction);
  const next = { ...first, commandText: "delete an unrelated file" };
  f.primary.pending = [asPending(next)]; f.emit("onApproval", next); await f.flush();
  f.wakeActions(); await f.flush();
  assert.deepEqual(f.primary.approvalAnswers, [], "queued native actions must remain bound to the content the user actually saw");
  assert.ok(f.acknowledgements.includes(oldAction.eventId));
});

test("denied notification permission leaves host data available without posting notifications", async t => {
  const f = await fixture({ permission: false }); cleanup(t, f);
  await f.runtime.setHostPreferences("a", { messages: true });
  f.emit("onNotification", ended(2)); f.emit("onApproval", approval()); await f.flush();
  assert.equal(f.shown.length, 0); assert.equal(f.runtime.snapshot().permissionGranted, false);
});

test("cold navigation preserves host/binding/session and rejects actions from an obsolete pairing", async t => {
  const f = await fixture(); cleanup(t, f);
  f.dispatch({ eventId: "open-1", id: "old-completion", hostId: "b", bindingId: rootB.bindingId, kind: "completion", sessionId: "s-b", actionId: "open", createdAt: NOW }); await f.flush();
  const navigation = []; f.runtime.subscribeNavigation(v => navigation.push(v));
  assert.deepEqual(navigation, [{ hostId: "b", bindingId: rootB.bindingId, sessionId: "s-b", screen: "session" }]);
  f.dispatch({ eventId: "open-old", id: "old-completion", hostId: "b", bindingId: "deleted-binding", kind: "completion", sessionId: "s-b", actionId: "open", createdAt: NOW }); await f.flush();
  assert.equal(navigation.length, 1); assert.ok(f.acknowledgements.includes("open-old"));
});

test("native background stop persistently suspends every opted-in host and cannot restart on foreground", async t => {
  const f = await fixture({ preferences: { [key(rootA)]: { messages: true, background: true }, [key(rootB)]: { messages: true, background: true } } }); cleanup(t, f);
  f.dispatch({ eventId: "background-stop", id: "background-runtime", hostId: "", bindingId: "", kind: "background-stopped", actionId: "stopped", createdAt: NOW }); await f.flush();
  assert.ok(f.runtime.snapshot().hosts.every(h => h.suspended));
  assert.equal(f.runtime.snapshot().backgroundRunning, false);
  assert.ok(Object.values(JSON.parse(f.storageData.get(STORAGE))).every(h => h.suspended));
  f.runtime.setForeground(false); f.runtime.setForeground(true); await f.flush();
  assert.equal(f.primary.connectCalls.length, 0);
  assert.ok(f.created.every(c => c.phase.kind === "offline"));
  assert.ok(f.acknowledgements.includes("background-stop"));
});

test("a primary host switch during pending refresh cannot route an answer through the new host", async t => {
  const f = await fixture(); cleanup(t, f); await f.runtime.setHostPreferences("a", { messages: true });
  const p = approval(); f.primary.pending = [asPending(p)]; f.emit("onApproval", p); await f.flush();
  let release; const deferred = new Promise(resolve => { release = resolve; });
  f.primary.refreshOverride = () => deferred;
  f.dispatch(f.action(f.shown.at(-1))); await f.flush();
  f.primary.refreshOverride = undefined; f.primary.pending = [];
  f.primary.currentHost = rootB; f.primary.phase = { kind: "ready", hostBootId: "boot-b", generation: 2, since: NOW };
  f.emit("onPhase", f.primary.phase); await f.flush();
  release({ revision: 1, items: [asPending(p)] }); await f.flush();
  assert.deepEqual(f.primary.approvalAnswers, [], "captured Entry must be checked again after awaited refresh");
});

test("presenter failure during quick handling acknowledges the action without retaining a busy lock", async t => {
  const f = await fixture(); cleanup(t, f); await f.runtime.setHostPreferences("a", { messages: true });
  const p = approval(); f.primary.pending = [asPending(p)]; f.emit("onApproval", p); await f.flush();
  const a = f.action(f.shown.at(-1)); f.state.showFailures = 1;
  f.dispatch(a); await f.flush();
  assert.ok(f.acknowledgements.includes(a.eventId), "notification presentation failures must not strand durable inbox items");
  assert.equal(f.queue.length, 0);
});

test("phone request selection changes refuse stale approval, while native stop reconciles the exact task", async t => {
  const request = { requestId: "phone-r1", sourceId: "local", taskId: "phone-task", taskSummary: "查看相册", targetSummary: "相册", actions: ["read"], state: "pending", deadlineAt: new Date(NOW + 60000).toISOString(), selectionRevision: 1, needsSelection: false, resolvedResource: { resourceId: "photos", displayName: "照片", kind: "media", systemActions: ["read"] }, dataDestination: "本地助手" };
  const f = await fixture({ controlRequests: [request] }); cleanup(t, f);
  const rendered = f.shown.find(n => n.kind === "control"); assert.ok(rendered);
  const old = f.action(rendered);
  await f.controlRequests([{ ...request, selectionRevision: 2, selectionChanged: true }]);
  f.dispatch(old); await f.flush();
  assert.deepEqual(f.decisions, []); assert.ok(f.acknowledgements.includes(old.eventId));
  f.dispatch({ eventId: "phone-stop", id: "control:phone-task", hostId: "", bindingId: "", kind: "control-stopped", actionId: "stop", taskId: "phone-task", sourceId: "local", createdAt: NOW }); await f.flush();
  assert.deepEqual(f.stopped, ["phone-task"]); assert.ok(f.acknowledgements.includes("phone-stop"));
});

test("current simple approval and one-question choice submit exactly once with the displayed values", async t => {
  const f = await fixture(); cleanup(t, f); await f.runtime.setHostPreferences("a", { messages: true });
  const p = approval(); f.primary.pending = [asPending(p)]; f.emit("onApproval", p); await f.flush();
  const rendered = f.shown.at(-1), allow = f.action(rendered);
  f.dispatch(allow); f.dispatch({ ...allow, eventId: "duplicate-click" }); await f.flush();
  assert.deepEqual(f.primary.approvalAnswers, [{ id: "p1", value: "allowed-once" }]);
  const q = { t: "question/request", pendingId: "q1", sessionId: "session-a", agentId: "session-a", callId: "question-call", phase: "open", answerPath: "waterfall", answerable: true, createdAt: NOW, questions: [{ id: "environment", question: "部署到哪个环境？", options: [{ label: "开发" }, { label: "测试" }] }] };
  f.primary.pending = [asPending(q)]; f.emit("onQuestion", q); await f.flush();
  const choice = f.action(f.shown.at(-1), "choice:1"); f.dispatch(choice); await f.flush();
  assert.deepEqual(f.primary.questionAnswers, [{ id: "q1", answers: [{ id: "environment", selected: ["测试"] }] }]);
  assert.ok(f.acknowledgements.includes(choice.eventId));
});
