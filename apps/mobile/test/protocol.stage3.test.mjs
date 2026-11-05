/** Stage 3 App façade exercised through signed hello and the real RPC transport. */
import assert from "node:assert/strict";
import test from "node:test";
import { BRIDGE_CAPABILITIES, CAP_PLUGIN_INTERACTIONS, SCHEDULE_CAPABILITIES } from "@dsh-mobile/protocol";
import { createAppClient } from "../src/protocol/app-client.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { FakeTransport, createFakeBridge, silent, sleep, wireError } from "./protocol.fake-peer.mjs";

const extensions = [...SCHEDULE_CAPABILITIES, CAP_PLUGIN_INTERACTIONS];
const legacyCaps = BRIDGE_CAPABILITIES.filter(cap => !extensions.includes(cap));
const record = { id: "reminder-1", title: "Daily check", prompt: "Check the build", scheduledAt: "2026-11-06T01:00:00Z", kind: "daily", time: "09:00:00", timeZone: "Asia/Shanghai" };
const identity = { sessionId: "schedule-session", id: record.id };
const cas = { ...identity, expected: record, expectedStatus: "active" };
const entry = { ...record, sessionId: identity.sessionId, status: "active" };
const history = { id: record.id, records: [{ scheduledAt: record.scheduledAt, deliveredAt: "2026-11-06T01:00:01Z", messageId: "message-1", prompt: record.prompt }], earlierRecordsUnavailable: false, earlierRecordsPruned: true, retention: { days: 30, records: 200 }, nextBefore: "message-1" };
const runArgs = { ...cas, requestId: "manual-run-1" };
const runValue = { id: record.id, requestId: runArgs.requestId, outcome: "accepted", messageId: "manual-message", deliveredAt: "2026-11-05T03:00:00Z" };
const view = { viewId: "view-1", token: "view-token", expiresAt: Date.now() + 60_000, pluginId: "test-plugin", title: "Choose action", actions: [{ actionId: "apply", label: "Apply", fields: [{ id: "name", label: "Name", type: "text" }] }] };
const invokeArgs = { sessionId: "plugin-session", viewId: view.viewId, token: view.token, actionId: "apply", requestId: "plugin-request-1", values: { name: "Alice", enabled: true, tags: ["a", "b"] } };
const cancelArgs = { sessionId: invokeArgs.sessionId, viewId: view.viewId, token: view.token };
const scheduleCalls = [
  ["schedule/catalog", client => client.scheduleCatalog(), {}, { schedules: [entry] }],
  ["schedule/get", client => client.scheduleGet(identity), identity, { schedule: entry }],
  ["schedule/history", client => client.scheduleHistory({ ...identity, limit: 10, before: "message-next" }), { ...identity, limit: 10, before: "message-next" }, history],
  ["schedule/update", client => client.scheduleUpdate({ ...cas, title: "Edited", change: { kind: "daily", daily: { time: "10:00:00", time_zone: "Asia/Shanghai" } } }), { ...cas, title: "Edited", change: { kind: "daily", daily: { time: "10:00:00", time_zone: "Asia/Shanghai" } } }, { schedule: { ...entry, title: "Edited", time: "10:00:00" } }],
  ["schedule/delete", client => client.scheduleDelete(cas), cas, { id: record.id, deleted: true }],
  ["schedule/pause", client => client.schedulePause(cas), cas, { id: record.id, changed: true, record, status: "paused" }],
  ["schedule/resume", client => client.scheduleResume({ ...cas, expectedStatus: "paused" }), { ...cas, expectedStatus: "paused" }, { id: record.id, changed: true, record, status: "active" }],
  ["schedule/run", client => client.scheduleRun(runArgs), runArgs, runValue],
];
const pluginCalls = [
  ["plugin/interactions/list", client => client.pluginInteractions(invokeArgs.sessionId), { sessionId: invokeArgs.sessionId }, { views: [view] }],
  ["plugin/interactions/invoke", client => client.invokePluginInteraction(invokeArgs), invokeArgs, { status: "completed", effects: [{ type: "insert", text: "Draft only" }, { type: "refresh" }] }],
  ["plugin/interactions/cancel", client => client.cancelPluginInteraction(cancelArgs), cancelArgs, { cancelled: true }],
];
const plain = value => JSON.parse(JSON.stringify(value));
const observe = promise => promise.then(value => ({ value }), error => ({ error }));
const flush = () => new Promise(resolve => setImmediate(resolve));

async function harness(t, options = {}) {
  const transport = new FakeTransport(), crypto = createNodeCrypto(), device = await crypto.ensureIdentity();
  const caps = [...legacyCaps, ...(options.caps ?? extensions)];
  const challengeCaps = options.challengeCaps ?? extensions;
  const bridge = await createFakeBridge(transport, {
    expectedDevice: device, caps,
    limits: { reqTimeoutMs: 200, ...(options.limits ?? {}) },
    challengeMutator: frame => ({ ...frame, caps: [...legacyCaps, ...challengeCaps] }),
    ...(options.bridgeOptions ?? {}),
  });
  const binding = await bridge.hostBinding({ deviceId: device.deviceId, devicePubKey: device.publicKeyB64url });
  const map = new Map(), events = [];
  const store = { async get(key) { return map.get(key) ?? null; }, async set(key, value) { map.set(key, value); }, async delete(key) { map.delete(key); }, async keys(prefix = "") { return [...map.keys()].filter(key => key.startsWith(prefix)); } };
  const client = createAppClient({ transport, crypto, store, appVersion: "0.0.1", platform: "test", backoff: { minMs: 5, maxMs: 10 }, events: {
    onPhase: value => events.push(value), onEvent() {}, onAssistant() {}, onSubEnd() {}, onApproval() {}, onQuestion() {}, onInteractionClosed() {}, onBindingRevoked() {}, onResyncRequired() {}, onAssistantRebaseline() {},
  } });
  t.after(() => client.disconnect());
  if (options.connect !== false) await client.connectHost(binding);
  return { client, bridge, transport, crypto, device, binding, events };
}

async function unsupported(client, calls) {
  for (const [, call] of calls) await assert.rejects(() => call(client), error => error.code === "control/unsupported" && error.retryable === false);
}

test("stage3: old host hello omits optional extensions and all eleven methods fail before dispatch", async t => {
  const h = await harness(t, { caps: [], challengeCaps: [] });
  assert.equal(h.bridge.helloProofOk, true, "uses real device proof verification");
  assert.equal(h.bridge.challengeCount, 1);
  assert.ok(extensions.every(cap => !h.bridge.hellos[0].caps.includes(cap)));
  assert.ok(extensions.every(cap => !h.client.capabilities.includes(cap)));
  const count = h.bridge.reqs.length;
  await unsupported(h.client, [...scheduleCalls, ...pluginCalls]);
  assert.equal(h.bridge.reqs.length, count);
  assert.equal(h.client.phase.kind, "ready", "missing optional methods keeps legacy host connected");
  assert.deepEqual(await h.client.refreshSessions(), []);
});

test("stage3: hello offers only challenged extensions and server acceptance can narrow them", async t => {
  const h = await harness(t, { challengeCaps: ["schedule/read", "schedule/run"], caps: ["schedule/read"] });
  assert.deepEqual(h.bridge.hellos[0].caps.filter(cap => extensions.includes(cap)), ["schedule/read", "schedule/run"]);
  assert.deepEqual(h.client.capabilities.filter(cap => extensions.includes(cap)), ["schedule/read"]);
  h.bridge.on("schedule/catalog", () => ({ schedules: [] }));
  assert.deepEqual(await h.client.scheduleCatalog(), { schedules: [] });
  await unsupported(h.client, [scheduleCalls[7], pluginCalls[0]]);
  assert.equal(h.bridge.reqsFor("schedule/run").length, 0);
  assert.equal(h.bridge.reqsFor("plugin/interactions/list").length, 0);
});

test("stage3: hello cannot enable extensions absent from challenge and client offer", async t => {
  const h = await harness(t, { challengeCaps: [] });
  assert.ok(extensions.every(cap => !h.bridge.hellos[0].caps.includes(cap)));
  assert.ok(extensions.every(cap => !h.client.capabilities.includes(cap)), "façade must expose negotiated caps, not raw hello claims");
  const count = h.bridge.reqs.length;
  await unsupported(h.client, [...scheduleCalls, ...pluginCalls]);
  assert.equal(h.bridge.reqs.length, count);
});

test("stage3: all schedule façade methods carry exact host identity, CAS, timezone and requestId", async t => {
  const h = await harness(t);
  assert.deepEqual(h.bridge.hellos[0].caps.filter(cap => extensions.includes(cap)), [CAP_PLUGIN_INTERACTIONS, ...SCHEDULE_CAPABILITIES]);
  for (const [method, call, args, value] of scheduleCalls) {
    h.bridge.on(method, () => value);
    assert.deepEqual(await call(h.client), value, method);
    assert.deepEqual(h.bridge.reqsFor(method).map(req => req.args), [args], method);
  }
  assert.equal(h.bridge.reqsFor("session/create").length, 0, "manual delivery stays in original schedule session");
  assert.equal(h.bridge.reqsFor("session/send").length, 0);
});

test("stage3: schedule read decoders discard unknown fields at every public layer", async t => {
  const h = await harness(t);
  const extra = { privateHostPath: "do-not-publish" };
  h.bridge.on("schedule/catalog", () => ({ schedules: [{ ...entry, ...extra, lastDelivery: { ...history.records[0], ...extra } }], ...extra }));
  const value = await h.client.scheduleCatalog();
  assert.deepEqual(value, { schedules: [{ ...entry, lastDelivery: { scheduledAt: history.records[0].scheduledAt, deliveredAt: history.records[0].deliveredAt, messageId: history.records[0].messageId } }] });
  h.bridge.on("schedule/get", () => ({ schedule: { ...entry, ...extra }, ...extra }));
  assert.deepEqual(await h.client.scheduleGet(identity), { schedule: entry });
  h.bridge.on("schedule/history", () => ({ ...history, ...extra, retention: { ...history.retention, ...extra }, records: history.records.map(row => ({ ...row, ...extra })) }));
  assert.deepEqual(await h.client.scheduleHistory(identity), history);
});

test("stage3: malformed responses reject rather than publish success or fabricated delivery", async t => {
  const h = await harness(t);
  const invalid = [
    [scheduleCalls[0], { schedules: [{ ...entry, status: "enabled" }] }],
    [scheduleCalls[1], { schedule: { ...entry, timeZone: "Bad/Zone" } }],
    [scheduleCalls[2], { ...history, records: [{ ...history.records[0], deliveredAt: "not-a-time" }] }],
    [scheduleCalls[3], { schedule: null }],
    [scheduleCalls[4], { id: record.id, deleted: false }],
    [scheduleCalls[5], { id: record.id, changed: "true", record, status: "paused" }],
    [scheduleCalls[6], { id: record.id, changed: true, record, status: "running" }],
    [scheduleCalls[7], { id: record.id, requestId: runArgs.requestId, outcome: "accepted" }],
    [scheduleCalls[7], { ...runValue, outcome: "unknown" }],
    [pluginCalls[0], { views: [{ ...view, token: "" }] }],
    [pluginCalls[1], { status: "unknown", effects: [{ type: "insert", text: "must not reach draft" }] }],
    [pluginCalls[2], { cancelled: false }],
  ];
  for (const [[method, call], value] of invalid) {
    h.bridge.on(method, () => value);
    let published = false;
    await assert.rejects(async () => { await call(h.client); published = true; }, error => ["schedule/invalid-params", "plugin/invalid-params", "protocol/bad-frame"].includes(error.code), method);
    assert.equal(published, false, method);
  }
});

test("stage3: invalid mutation args reject locally without consuming a host operation", async t => {
  const h = await harness(t), count = h.bridge.reqs.length;
  for (const call of [
    () => h.client.scheduleUpdate({ ...cas, expected: entry, title: "Edited" }),
    () => h.client.schedulePause({ ...cas, expectedStatus: "enabled" }),
    () => h.client.scheduleRun({ ...runArgs, requestId: "" }),
    () => h.client.scheduleHistory({ ...identity, limit: 101 }),
    () => h.client.invokePluginInteraction({ ...invokeArgs, values: { bad: { nested: true } } }),
    () => h.client.cancelPluginInteraction({ ...cancelArgs, token: "" }),
  ]) await assert.rejects(call);
  assert.equal(h.bridge.reqs.length, count);
});

test("stage3: each schedule write sends once even when host marks failure retryable", async t => {
  const h = await harness(t);
  for (const [method, call] of scheduleCalls.slice(3)) {
    h.bridge.on(method, () => ({ __error: wireError("schedule/result-unknown", "Check actual state", true) }));
    await assert.rejects(() => call(h.client), error => error.code === "schedule/result-unknown");
    assert.equal(h.bridge.reqsFor(method).length, 1, method);
  }
  await sleep(30);
  for (const [method] of scheduleCalls.slice(3)) assert.equal(h.bridge.reqsFor(method).length, 1, method);
});

test("stage3: unknown schedule run and plugin invoke return no invented effects and are not retried", async t => {
  const h = await harness(t);
  h.bridge.on("schedule/run", () => ({ id: record.id, requestId: runArgs.requestId, outcome: "unknown" }));
  h.bridge.on("plugin/interactions/invoke", () => ({ status: "unknown", effects: [] }));
  assert.deepEqual(await h.client.scheduleRun(runArgs), { id: record.id, requestId: runArgs.requestId, outcome: "unknown" });
  assert.deepEqual(await h.client.invokePluginInteraction(invokeArgs), { status: "unknown", effects: [] });
  await sleep(30);
  assert.equal(h.bridge.reqsFor("schedule/run").length, 1);
  assert.equal(h.bridge.reqsFor("plugin/interactions/invoke").length, 1);
});

test("stage3: plugin list/invoke/cancel bind their own session and exact values independently of open chat", async t => {
  const h = await harness(t);
  await h.client.openSession("other-chat-session");
  for (const [method, call, args, value] of pluginCalls) {
    h.bridge.on(method, () => value);
    assert.deepEqual(await call(h.client), value, method);
    assert.deepEqual(plain(h.bridge.reqsFor(method)[0].args), args, method);
  }
  assert.equal(h.client.activeSessionId, "other-chat-session");
  assert.equal(h.bridge.reqsFor("session/send").length, 0, "insert effect is returned to UI, not sent as prompt");
});

test("stage3: timeout after dispatch is unknown and a late run acknowledgment cannot settle or replay it", async t => {
  const h = await harness(t, { limits: { reqTimeoutMs: 25 } });
  h.bridge.on("schedule/run", silent());
  let published = 0;
  const pending = observe(h.client.scheduleRun(runArgs).then(value => { published++; return value; }));
  const request = await h.bridge.waitForReq("schedule/run");
  await sleep(50); // Keep the test alive while the unref'ed RPC deadline expires.
  const result = await pending;
  assert.equal(result.error?.code, "transport/timeout");
  assert.equal(result.error?.details?.dispatchState, "unknown");
  h.transport.emit({ t: "res", id: request.id, ok: true, value: runValue });
  await flush();
  assert.equal(published, 0);
  assert.equal(h.bridge.reqsFor("schedule/run").length, 1);
});

test("stage3: switching hosts rejects old reads and writes, ignores old socket responses, and never replays", async t => {
  const h = await harness(t);
  for (const method of ["schedule/get", "schedule/run", "plugin/interactions/invoke"]) h.bridge.on(method, silent());
  let published = 0;
  const calls = [h.client.scheduleGet(identity), h.client.scheduleRun(runArgs), h.client.invokePluginInteraction(invokeArgs)]
    .map(promise => observe(promise.then(value => { published++; return value; })));
  const requests = await Promise.all([h.bridge.waitForReq("schedule/get"), h.bridge.waitForReq("schedule/run"), h.bridge.waitForReq("plugin/interactions/invoke")]);
  const oldSocket = h.transport.active, oldSealer = h.transport.sealer;
  const other = await createFakeBridge(h.transport, { expectedDevice: h.device, hostBootId: "hb_otherstage3", caps: [...legacyCaps, ...extensions], challengeMutator: frame => ({ ...frame, caps: extensions }) });
  const otherBinding = await other.hostBinding({ deviceId: h.device.deviceId, devicePubKey: h.device.publicKeyB64url });
  await h.client.connectHost(otherBinding);
  for (const result of await Promise.all(calls)) assert.ok(result.error, "old connection result must reject");
  const oldValues = [{ schedule: entry }, runValue, { status: "completed", effects: [{ type: "insert", text: "stale draft" }] }];
  for (let i = 0; i < requests.length; i++) {
    const text = JSON.stringify({ t: "res", id: requests[i].id, ok: true, value: oldValues[i] });
    oldSocket.handlers.onText(oldSealer ? oldSealer.seal(text) : text);
  }
  await flush();
  assert.equal(published, 0);
  assert.equal(h.client.currentHost.hostId, other.hostId);
  assert.equal(h.client.phase.kind, "ready");
  assert.equal(other.reqs.filter(req => req.method.startsWith("schedule/") || req.method.startsWith("plugin/interactions/")).length, 0, "new host must not receive old requests");
  other.on("schedule/get", () => ({ schedule: { ...entry, title: "New host value" } }));
  assert.equal((await h.client.scheduleGet(identity)).schedule.title, "New host value");
  assert.equal(published, 0);
});
