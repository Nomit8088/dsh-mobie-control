import test from "node:test";
import assert from "node:assert/strict";
import { createDiagnosticsRuntime } from "../src/diagnostics/runtime.ts";
import { utf8Bytes } from "../src/diagnostics/sanitize.ts";
import { DIAGNOSTIC_MAX_BYTES, DIAGNOSTIC_RESULT_CODES } from "../src/contracts/diagnostics.ts";

const secret = "PRIVATE-host-identifier-token-https://192.0.2.19/path";
const prepare = async () => ({ supported: true, schemaVersion: 1, maxBytes: DIAGNOSTIC_MAX_BYTES });
const decode = preview => JSON.parse(preview.json);

test("projects each source through scalar allowlists without invoking getters or toJSON", async () => {
  let inspected = 0;
  const app = { version: "0.5.3", buildVersionCode: 8, platform: "android", hostname: secret, toJSON() { throw Error(secret); } };
  Object.defineProperty(app, "token", { get() { inspected++; return secret; } });
  Object.defineProperty(app, "versionName", { get() { inspected++; return secret; } });
  const system = { apiLevel: 35, manufacturer: "xiaomi", deviceLocked: false, serial: secret, model: secret, ip: secret };
  Object.defineProperty(system, "powerSaveMode", { get() { inspected++; return true; } });
  const runtime = createDiagnosticsRuntime({
    getFacts: () => ({ app, connection: { phase: "ready", generation: 3, pairedCount: 2, readyCount: 1, pendingCount: 0, hostId: secret, wsUrl: secret }, history: secret }),
    readSources: {
      system: () => system,
      notifications: () => ({ supported: true, enabledHostCount: 2, channels: { [secret]: true }, error: secret }),
      control: () => ({ taskCount: 3, sourceCount: 2, operations: [{ result: { nodes: secret, input: secret } }], rawLogs: secret }),
    },
  });
  const preview = await runtime.collect();
  const value = decode(preview);
  assert.equal(preview.json.includes(secret), false);
  assert.equal(inspected, 0);
  assert.deepEqual(value.facts.app, { version: "0.5.3", buildVersionCode: 8, platform: "android" });
  assert.deepEqual(value.facts.system, { apiLevel: 35, manufacturer: "xiaomi", deviceLocked: false });
  assert.deepEqual(value.facts.notifications, { supported: true, enabledHostCount: 2 });
  assert.deepEqual(value.facts.control, { sourceCount: 2, taskCount: 3 });
  assert.equal(preview.summary.availableSources, 4);
  assert.equal(preview.summary.bytes, Buffer.byteLength(preview.json));
});

test("rejects malformed strings, inherited fields, nonnumeric and unbounded metadata", async () => {
  const runtime = createDiagnosticsRuntime({ getFacts: () => ({
    app: { version: secret, buildVersionCode: Infinity, platform: secret },
    connection: Object.assign(Object.create({ phase: "ready" }), { generation: -1, pairedCount: 1.5, readyCount: Number.MAX_SAFE_INTEGER }),
  }), readSources: { system: () => ({ manufacturer: secret, apiLevel: "35", backgroundRestricted: "false" }), control: () => null } });
  const bundle = decode(await runtime.collect());
  assert.deepEqual(bundle.facts, { app: {}, connection: {}, system: {}, notifications: {}, control: {} });
  assert.deepEqual(bundle.sources, { runtime: "invalid", system: "invalid", notifications: "unavailable", control: "invalid" });
});

test("accepts only fixed event enums and bounds its ring without storing caller objects", async () => {
  let time = 1000;
  const runtime = createDiagnosticsRuntime({ eventCapacity: 3, now: () => time });
  const event = { category: "rpc", code: "settled", resultCode: "timeout", stage: "awaiting-response", durationMs: 15, queueCount: 2, inFlight: 1, dispatchState: "unknown", outcome: "failure", args: secret, message: secret };
  assert.equal(runtime.record({ category: secret, code: "settled" }), false);
  assert.equal(runtime.record({ category: "rpc", code: secret }), false);
  assert.equal(runtime.record(event), true);
  event.resultCode = secret; event.durationMs = -1;
  for (let i = 0; i < 5; i++) { time++; runtime.record({ category: "control", code: "operation", effect: "unknown", verification: "not_checked", stage: secret, generation: 2, result: secret }); }
  const bundle = decode(await runtime.collect());
  assert.equal(bundle.events.length, 3);
  assert.equal(bundle.droppedEvents, 3);
  assert.deepEqual(bundle.events.map(item => item.sequence), [4, 5, 6]);
  assert.equal(bundle.events[0].elapsedMs, 3);
  assert.equal(bundle.events[0].generation, 2);
  assert.equal(bundle.events[0].stage, undefined);
  assert.equal(JSON.stringify(bundle).includes(secret), false);
  runtime.clearEvents();
  assert.equal(decode(await runtime.collect()).events.length, 0);
});

test("supports every RPC outcome and drops unknown result codes and timing fields", async () => {
  const runtime = createDiagnosticsRuntime();
  for (const resultCode of DIAGNOSTIC_RESULT_CODES) runtime.record({ category: "rpc", code: "settled", resultCode });
  runtime.record({ category: "rpc", code: "settled", resultCode: secret, durationMs: Infinity, queueCount: -1, inFlight: 1.2 });
  const events = decode(await runtime.collect()).events;
  assert.deepEqual(events.slice(0, -1).map(e => e.resultCode), DIAGNOSTIC_RESULT_CODES);
  assert.deepEqual(Object.keys(events.at(-1)), ["sequence", "elapsedMs", "category", "code"]);
});

test("sources time out independently, share collection and cap hung native calls", async () => {
  let hangs = 0, release;
  const runtime = createDiagnosticsRuntime({ sourceTimeoutMs: 10,
    getFacts: () => ({ app: { version: "0.5.3" } }),
    readSources: { system: () => { hangs++; return new Promise(resolve => { release = resolve; }); }, notifications: async () => { throw Error(secret); }, control: () => ({ taskCount: 1 }) },
  });
  const first = runtime.collect();
  assert.equal(first, runtime.collect());
  const bundle = decode(await first);
  assert.deepEqual(bundle.sources, { runtime: "available", system: "timeout", notifications: "error", control: "available" });
  assert.equal(bundle.facts.control.taskCount, 1);
  await runtime.collect();
  assert.equal(hangs, 1);
  release({ apiLevel: 35, token: secret });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(bundle.facts.system.apiLevel, undefined, "late source cannot mutate a previously reviewed preview");
});

test("export requires an authenticated preview and reports no path or native error text", async () => {
  const calls = [];
  const runtime = createDiagnosticsRuntime({ native: { prepare, async export(json) { calls.push(json); return { status: "saved", uri: secret, path: secret }; } } });
  const preview = await runtime.collect();
  assert.deepEqual(await runtime.availability(), { supported: true, reason: "ready" });
  assert.deepEqual(await runtime.export({ ...preview, json: secret }), { status: "error" });
  assert.deepEqual(await runtime.export(preview), { status: "saved" });
  assert.deepEqual(calls, [preview.json]);
  assert.ok(Object.isFrozen(preview)); assert.ok(Object.isFrozen(preview.summary));
  const other = createDiagnosticsRuntime({ native: { prepare, async export() { throw Error(secret); } } });
  assert.deepEqual(await other.export(await other.collect()), { status: "error" });
});

test("old APK, false capability, wrong schema and prepare failures degrade explicitly", async () => {
  for (const native of [undefined, { prepare: async () => ({ supported: false, schemaVersion: 1, maxBytes: DIAGNOSTIC_MAX_BYTES }) }, { prepare: async () => ({ supported: true, schemaVersion: 2, maxBytes: DIAGNOSTIC_MAX_BYTES }) }, { prepare: async () => { throw Error(secret); } }]) {
    let exports = 0;
    const runtime = createDiagnosticsRuntime({ native: native && { ...native, export: async () => { exports++; return { status: "saved" }; } } });
    assert.equal((await runtime.availability()).supported, false);
    assert.deepEqual(await runtime.export(await runtime.collect()), { status: "unavailable" });
    assert.equal(exports, 0);
  }
  const hung = createDiagnosticsRuntime({ sourceTimeoutMs: 5, native: { prepare: () => new Promise(() => {}), export: async () => ({ status: "saved" }) } });
  assert.deepEqual(await hung.availability(), { supported: false, reason: "timeout" });
});

test("maximum ring stays within UTF-8 write budget and disposal disables export", async () => {
  const runtime = createDiagnosticsRuntime({ native: { prepare, export: async () => ({ status: "saved" }) } });
  for (let i = 0; i < 300; i++) runtime.record({ category: "rpc", code: "settled", scope: "background", stage: "awaiting-response", phase: "authenticating", resultCode: "remote_error", dispatchState: "unknown", effect: "not_started", verification: "not_checked", outcome: "failure", durationMs: 86_400_000, queueCount: 1_000_000, inFlight: 1_000_000, count: 1_000_000, generation: Number.MAX_SAFE_INTEGER });
  const preview = await runtime.collect();
  assert.ok(preview.summary.bytes <= DIAGNOSTIC_MAX_BYTES);
  assert.ok(preview.summary.eventCount <= 200);
  assert.equal(preview.summary.eventCount + preview.summary.droppedEvents, 300);
  assert.equal(utf8Bytes("plain😀中文"), Buffer.byteLength("plain😀中文"));
  runtime.dispose();
  assert.equal(runtime.record({ category: "rpc", code: "settled" }), false);
  assert.deepEqual(await runtime.export(preview), { status: "unavailable" });
  assert.equal(decode(await runtime.collect()).events.length, 0);
});
