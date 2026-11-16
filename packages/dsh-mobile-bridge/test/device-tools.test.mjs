/**
 * Device tool channel (protocol §5.12) — host-side registration and dispatch
 * contract:
 *  - the registered set is read-only by default and grows by exactly one tool
 *    when the write surface is opted in;
 *  - every registered definition carries the *compiled* raw JSON Schema subset
 *    the DSH tool registry validates (the author-DSL shape must be refused);
 *  - the `tools/pre-execute` adapter delegates with `next()` for every tool it
 *    does not gate, and returns `{kind:'ask'}` for `device_fs_write`;
 *  - an oversized `fs.write` payload is refused before any frame is sent;
 *  - result/`res` frames are bound to the connection that received the call;
 *  - settle / clearConnection / dispose release the pending bookkeeping.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { DEVICE_TOOL_RESULT_MAX_BYTES } from "@dsh-mobile/protocol";
import { preExecuteAdapter } from "../src/bridge.ts";
import {
  assertSupportedSchemaLike,
  base64RawBytes,
  DeviceToolChannel,
  DEVICE_RESULT_LIMIT,
  DEVICE_TOOL_SPECS,
} from "../src/device-tools.ts";

const READ_TOOL_NAMES = ["device_fs_list", "device_fs_read", "device_media_recent", "device_calendar_upcoming"];
const WRITE_TOOL_NAME = "device_fs_write";
const BINDING_ID = "b1";
const AUTH_EPOCH = 3;

/* ------------------------------------------------------------------ *
 * Independent schema-subset checker (deliberately not the module's own
 * assertSupportedSchemaLike, so the invariant test fails on its own terms
 * if the shipped schemas regress to the author-DSL shape).
 * ------------------------------------------------------------------ */
const SCHEMA_TYPES = ["object", "array", "string", "number", "integer", "boolean", "null"];
const SCALAR_TYPES = ["string", "number", "integer", "boolean", "null"];
const ALLOWED_KEYS = new Set(["type", "oneOf", "properties", "required", "additionalProperties", "items", "enum", "const", "description", "title", "default", "examples"]);
const KEYWORD_TYPES = { properties: ["object"], required: ["object"], additionalProperties: ["object"], items: ["array"], enum: SCALAR_TYPES, const: SCALAR_TYPES };

function schemaViolations(node, path = "schema") {
  const violations = [];
  if (typeof node !== "object" || node === null || Array.isArray(node)) return [path + " must be a schema object"];
  for (const key of Object.keys(node)) if (!ALLOWED_KEYS.has(key)) violations.push(path + "." + key + " is not a supported keyword");
  if (Object.hasOwn(node, "description") && typeof node.description !== "string") violations.push(path + ".description must be a string");
  const hasType = Object.hasOwn(node, "type");
  const hasOneOf = Object.hasOwn(node, "oneOf");
  if (hasType && hasOneOf) {
    violations.push(path + " cannot declare both type and oneOf");
    return violations;
  }
  if (!hasType && !hasOneOf) {
    for (const key of Object.keys(KEYWORD_TYPES)) if (Object.hasOwn(node, key)) violations.push(path + "." + key + " requires type or oneOf");
    return violations;
  }
  if (hasOneOf) {
    if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) violations.push(path + ".oneOf must be an array of at least two schemas");
    else node.oneOf.forEach((entry, index) => violations.push(...schemaViolations(entry, path + ".oneOf[" + index + "]")));
    return violations;
  }
  if (!SCHEMA_TYPES.includes(node.type)) {
    violations.push(path + ".type must be one of " + SCHEMA_TYPES.join("/"));
    return violations;
  }
  for (const [key, types] of Object.entries(KEYWORD_TYPES)) {
    if (Object.hasOwn(node, key) && !types.includes(node.type)) violations.push(path + "." + key + ' is not supported on type "' + node.type + '"');
  }
  if (node.type === "object") {
    const properties = Object.hasOwn(node, "properties") ? node.properties : undefined;
    if (properties !== undefined) {
      if (typeof properties !== "object" || properties === null || Array.isArray(properties)) violations.push(path + ".properties must be an object of schemas");
      else for (const [name, child] of Object.entries(properties)) violations.push(...schemaViolations(child, path + ".properties." + name));
    }
    if (Object.hasOwn(node, "required")) {
      if (!Array.isArray(node.required) || node.required.some((entry) => typeof entry !== "string")) violations.push(path + ".required must be an array of strings");
      else {
        for (const name of node.required) {
          if (properties === undefined || !Object.hasOwn(properties, name)) violations.push(path + '.required names "' + name + '" which is not in properties');
        }
      }
    }
    if (Object.hasOwn(node, "additionalProperties") && typeof node.additionalProperties !== "boolean") violations.push(path + ".additionalProperties must be a boolean");
  }
  if (node.type === "array" && Object.hasOwn(node, "items")) violations.push(...schemaViolations(node.items, path + ".items"));
  return violations;
}

/* ------------------------------------------------------------------ *
 * Harness
 * ------------------------------------------------------------------ */
function makeTools() {
  const definitions = [];
  return {
    definitions,
    register(definition) {
      definitions.push(definition);
      return () => {};
    },
  };
}

function makeStore(grants = []) {
  const data = {
    bindings: {
      [BINDING_ID]: {
        bindingId: BINDING_ID,
        deviceId: "dev1",
        hostId: "h1",
        role: "operator",
        authEpoch: AUTH_EPOCH,
        certificateExpiresAt: 0,
        authMode: "host-local",
        createdAt: 1,
      },
    },
    deviceGrants: Object.fromEntries(
      grants.map((grant, index) => {
        const grantId = "dg_" + index;
        return [
          grantId,
          {
            grantId,
            bindingId: BINDING_ID,
            deviceId: "dev1",
            toolId: grant.toolId,
            scope: grant.scope,
            grantedAt: 1,
            grantedBy: "phone",
            authEpoch: AUTH_EPOCH,
          },
        ];
      }),
    ),
  };
  return { current: data, mutate: async (mutator) => mutator(data) };
}

function makeConnection(id, frames) {
  return {
    id,
    deviceId: "dev1",
    bindingId: BINDING_ID,
    authEpoch: AUTH_EPOCH,
    send: (frame) => {
      frames.push(frame);
      return true;
    },
  };
}

function makeChannel({ writeEnabled, grants = [], frames = [] } = {}) {
  const tools = makeTools();
  let gate;
  const channel = new DeviceToolChannel({
    tools,
    store: makeStore(grants),
    writeEnabled,
    authorize: () => ({ ok: true }),
    registerPreExecute: (handler) => {
      gate = handler;
    },
    log: () => {},
  });
  return { channel, tools, frames, gate: () => gate, definitionNamed: (name) => tools.definitions.find((definition) => definition.name === name) };
}

/** Dispatch one read call and return the pending promise plus its call id. */
async function dispatchRead(channel, harness, { connectionId = "c1", path = "/DCIM/a.jpg", toolId = "fs.read" } = {}) {
  const connection = makeConnection(connectionId, harness.frames);
  await channel.setCapabilities(connection, [{ id: toolId, v: 1, state: "granted" }]);
  const definition = harness.definitionNamed("device_fs_read");
  const pending = definition.execute({ deviceId: "dev1", path, offset: 0 }, { signal: new AbortController().signal });
  pending.catch(() => {});
  assert.equal(harness.frames.length, 1, "exactly one device/tool/call frame");
  return { pending, callId: harness.frames[0].args.callId, requestId: harness.frames[0].id, connection };
}

/* ------------------------------------------------------------------ *
 * Registration
 * ------------------------------------------------------------------ */
test("registers the four read tools by default, the write tool only when enabled", () => {
  assert.equal(makeChannel({}).tools.definitions.length, 4);
  assert.equal(makeChannel({ writeEnabled: false }).tools.definitions.length, 4);
  assert.deepEqual(makeChannel({}).tools.definitions.map((definition) => definition.name), READ_TOOL_NAMES);
  assert.deepEqual(makeChannel({ writeEnabled: false }).tools.definitions.map((definition) => definition.name), READ_TOOL_NAMES);

  const enabled = makeChannel({ writeEnabled: true });
  assert.equal(enabled.tools.definitions.length, 5);
  assert.deepEqual(enabled.tools.definitions.map((definition) => definition.name), [...READ_TOOL_NAMES, WRITE_TOOL_NAME]);
});

test("DEVICE_TOOL_SPECS marks exactly fs.write as write-risk", () => {
  assert.equal(DEVICE_TOOL_SPECS.length, 5);
  assert.deepEqual(
    DEVICE_TOOL_SPECS.map((spec) => [spec.toolId, spec.risk]),
    [
      ["fs.list", "read"],
      ["fs.read", "read"],
      ["media.search", "read"],
      ["calendar.read", "read"],
      ["fs.write", "write"],
    ],
  );
});

test("construction propagates a registry failure so start() can degrade", () => {
  // bridge.ts wraps `new DeviceToolChannel(...)` in try/catch and continues
  // start() with deviceTools=undefined. That guard is only meaningful if a
  // failing registration surfaces from the constructor instead of leaving a
  // half-registered tool set behind.
  const tools = {
    register() {
      throw new Error("registry refused the definition");
    },
  };
  assert.throws(
    () => new DeviceToolChannel({ tools, store: makeStore(), authorize: () => ({ ok: true }) }),
    /registry refused the definition/,
  );
});

/* ------------------------------------------------------------------ *
 * Compiled raw schema
 * ------------------------------------------------------------------ */
test("every registered definition carries the compiled raw schema subset", () => {
  const { tools } = makeChannel({ writeEnabled: true });
  for (const definition of tools.definitions) {
    assert.deepEqual(schemaViolations(definition.parameters), [], definition.name + ".parameters");
    assert.deepEqual(schemaViolations(definition.output.schema), [], definition.name + ".output.schema");
    assert.doesNotThrow(() => assertSupportedSchemaLike(definition.parameters, definition.name + ".parameters"));
    assert.doesNotThrow(() => assertSupportedSchemaLike(definition.output.schema, definition.name + ".output.schema"));
    // No trace of the author DSL remains.
    const encoded = JSON.stringify(definition.parameters) + JSON.stringify(definition.output.schema);
    assert.ok(!encoded.includes('"json"'), definition.name + ": type json must be compiled to {}");
    assert.ok(!/"required":true/.test(encoded), definition.name + ": property-level required must be hoisted");
    assert.equal(definition.output.schema.additionalProperties, false);
    assert.deepEqual(definition.output.schema.required, ["ok"]);
  }
});

test("the compiled shapes are byte-for-byte what defineTool produces", () => {
  const { definitionNamed } = makeChannel({ writeEnabled: true });

  const list = definitionNamed("device_fs_list");
  assert.deepEqual(list.parameters, {
    type: "object",
    properties: {
      root: { type: "string", description: "Authorized root path, e.g. /DCIM (must match a granted fs.list scope)" },
      max: { type: "integer", description: "Maximum entries to return (default 50, cap 200)" },
      deviceId: { type: "string", description: "Exact paired phone deviceId; never inferred from connection recency" },
    },
    required: ["root", "deviceId"],
  });
  assert.deepEqual(list.output.schema, {
    type: "object",
    additionalProperties: false,
    properties: { ok: { type: "boolean" }, entries: {} },
    required: ["ok"],
  });

  const write = definitionNamed(WRITE_TOOL_NAME);
  assert.deepEqual(write.parameters.required, ["path", "data", "deviceId"]);
  assert.deepEqual(write.parameters.properties.append, { type: "boolean", description: "Append instead of overwrite (default false)" });
  assert.deepEqual(write.output.schema.properties.written, {});
});

test("the subset check rejects the retired author-DSL shape", () => {
  // The exact shape the previous revision registered (rejected by the real
  // registry with `unsupported JSON schema: …`).
  const oldOutput = {
    type: "object",
    additionalProperties: false,
    properties: { ok: { type: "boolean", required: true }, entries: { type: "json" } },
  };
  const oldParameters = { root: { type: "string", required: true }, max: { type: "integer" } };

  assert.throws(() => assertSupportedSchemaLike(oldOutput), /unsupported JSON schema/);
  assert.throws(() => assertSupportedSchemaLike(oldParameters), /unsupported JSON schema/);
  // …and the independent checker used above agrees, so that test is a real guard.
  assert.ok(schemaViolations(oldOutput).length > 0);
  assert.ok(schemaViolations(oldParameters).length > 0);
});

/* ------------------------------------------------------------------ *
 * pre-execute waterfall
 * ------------------------------------------------------------------ */
test("pre-execute delegates with next() for every tool it does not gate", () => {
  const harness = makeChannel({ writeEnabled: true });
  const listener = preExecuteAdapter(harness.gate());
  let nextCalls = 0;
  const next = () => {
    nextCalls += 1;
    return { kind: "allow" };
  };

  assert.deepEqual(listener({ name: "read_file", arguments: { path: "/x" } }, next), { kind: "allow" });
  assert.deepEqual(listener({ name: "device_fs_read", arguments: { path: "/x" } }, next), { kind: "allow" });
  assert.deepEqual(listener({ name: "device_fs_list", arguments: {} }, next), { kind: "allow" });
  assert.equal(nextCalls, 3);
  // A listener that returns undefined vetoes the rest of the waterfall and then
  // breaks the caller's `gate.kind` read: the adapter must never do that.
  assert.notEqual(listener({ name: "some_other_plugin_tool", arguments: {} }, next), undefined);
});

test("pre-execute asks for device_fs_write and does not consult next", () => {
  const harness = makeChannel({ writeEnabled: true });
  const listener = preExecuteAdapter(harness.gate());
  let nextCalls = 0;
  const result = listener({ name: WRITE_TOOL_NAME, arguments: { path: "/DCIM/a.jpg" } }, () => {
    nextCalls += 1;
    return { kind: "allow" };
  });
  assert.equal(nextCalls, 0);
  assert.equal(result.kind, "ask");
  assert.match(result.reason, /DCIM\/a\.jpg/);
  assert.match(result.displayReason, /DCIM\/a\.jpg/);
});

/* ------------------------------------------------------------------ *
 * Payload pre-check
 * ------------------------------------------------------------------ */
test("DEVICE_RESULT_LIMIT is the shared raw-byte budget", () => {
  assert.equal(DEVICE_RESULT_LIMIT, DEVICE_TOOL_RESULT_MAX_BYTES);
  assert.equal(DEVICE_TOOL_RESULT_MAX_BYTES, 180 * 1024);
});

test("base64RawBytes recovers the exact raw size", () => {
  assert.equal(base64RawBytes(Buffer.alloc(180 * 1024).toString("base64")), 180 * 1024);
  assert.equal(base64RawBytes(Buffer.alloc(5).toString("base64")), 5); // padded input
  assert.equal(base64RawBytes(""), 0);
});

test("fs.write refuses an oversized payload before sending any frame", async () => {
  const harness = makeChannel({ writeEnabled: true, grants: [{ toolId: "fs.write", scope: "fs.write:/" }] });
  const connection = makeConnection("c1", harness.frames);
  await harness.channel.setCapabilities(connection, [{ id: "fs.write", v: 1, state: "granted" }]);
  const write = harness.definitionNamed(WRITE_TOOL_NAME);

  await assert.rejects(
    () => write.execute({ path: "/DCIM/a.jpg", data: "A".repeat(300_000) }, { signal: new AbortController().signal }),
    (error) => error.code === "device/too-large" && error.details.limit === DEVICE_RESULT_LIMIT && error.details.bytes > DEVICE_RESULT_LIMIT,
  );
  assert.equal(harness.frames.length, 0, "no device/tool/call frame may leave for an oversized write");
  assert.equal(harness.channel.pendingCount, 0);
  assert.equal(harness.channel.acceptedCount, 0);
});

test("legacy fs.write fails closed even when payload fits the raw-byte budget", async () => {
  const harness = makeChannel({ writeEnabled: true, grants: [{ toolId: "fs.write", scope: "fs.write:/" }] });
  const connection = makeConnection("c1", harness.frames);
  await harness.channel.setCapabilities(connection, [{ id: "fs.write", v: 1, state: "granted" }]);
  const write = harness.definitionNamed(WRITE_TOOL_NAME);
  await assert.rejects(write.execute(
    { deviceId: "dev1", path: "/DCIM/a.jpg", data: Buffer.alloc(DEVICE_TOOL_RESULT_MAX_BYTES).toString("base64") },
    { signal: new AbortController().signal },
  ), { code: "device/owner-unavailable" });
  assert.equal(harness.frames.length, 0);
});

/* ------------------------------------------------------------------ *
 * Connection binding
 * ------------------------------------------------------------------ */
test("result and res frames from another connection are ignored", async () => {
  const harness = makeChannel({ grants: [{ toolId: "fs.read", scope: "fs.read:/" }] });
  const { channel } = harness;
  const { pending, callId, requestId } = await dispatchRead(channel, harness);
  assert.equal(channel.pendingCount, 1);
  assert.equal(channel.acceptedCount, 1);

  // Same callId, different connection: never settles.
  channel.onResult({ t: "device/tool/result", callId, ok: true, value: { ok: true, bytes: "AAAA" } }, "c2");
  assert.equal(channel.pendingCount, 1);

  // Same request id, different connection: never marks accepted / never fails.
  channel.onClientRes({ t: "res", id: requestId, ok: false, error: { code: "device/denied", message: "no" } }, "c2");
  assert.equal(channel.acceptedCount, 1);
  assert.equal(channel.pendingCount, 1);

  // The owning connection settles it and clears both maps.
  channel.onResult({ t: "device/tool/result", callId, ok: true, value: { ok: true, bytes: "AAAA" } }, "c1");
  assert.deepEqual(await pending, { ok: true, bytes: "AAAA" });
  assert.equal(channel.pendingCount, 0);
  assert.equal(channel.acceptedCount, 0);
});

/* ------------------------------------------------------------------ *
 * Bookkeeping cleanup
 * ------------------------------------------------------------------ */
test("a fast-refused res settles the call and clears acceptedById", async () => {
  const harness = makeChannel({ grants: [{ toolId: "fs.read", scope: "fs.read:/" }] });
  const { pending, requestId } = await dispatchRead(harness.channel, harness);

  harness.channel.onClientRes({ t: "res", id: requestId, ok: false, error: { code: "device/denied", message: "denied on phone" } }, "c1");
  await assert.rejects(() => pending, (error) => error.code === "device/denied");
  assert.equal(harness.channel.acceptedCount, 0);
  assert.equal(harness.channel.pendingCount, 0);
});

test("an accepted res keeps the call pending but releases its req bookkeeping", async () => {
  const harness = makeChannel({ grants: [{ toolId: "fs.read", scope: "fs.read:/" }] });
  const { channel } = harness;
  const { pending, callId, requestId } = await dispatchRead(channel, harness);

  channel.onClientRes({ t: "res", id: requestId, ok: true }, "c1");
  assert.equal(channel.acceptedCount, 0);
  assert.equal(channel.pendingCount, 1);

  channel.onResult({ t: "device/tool/result", callId, ok: true, value: { ok: true, bytes: "AAAA" } }, "c1");
  await pending;
  assert.equal(channel.pendingCount, 0);
});

test("clearConnection fails that connection's calls and drops its accepted entries", async () => {
  const harness = makeChannel({ grants: [{ toolId: "fs.read", scope: "fs.read:/" }] });
  const { channel } = harness;
  const { pending } = await dispatchRead(channel, harness);
  assert.equal(channel.acceptedCount, 1);

  channel.clearConnection("c1");
  await assert.rejects(() => pending, (error) => error.code === "device/offline");
  assert.equal(channel.pendingCount, 0);
  assert.equal(channel.acceptedCount, 0);
});

test("dispose rejects outstanding calls and empties every map", async () => {
  const harness = makeChannel({ grants: [{ toolId: "fs.read", scope: "fs.read:/" }] });
  const { channel } = harness;
  const { pending } = await dispatchRead(channel, harness);

  channel.dispose();
  await assert.rejects(() => pending, (error) => error.code === "device/unavailable");
  assert.equal(channel.pendingCount, 0);
  assert.equal(channel.acceptedCount, 0);
});

test("a replayed result frame for a settled call is idempotently ignored", async () => {
  const harness = makeChannel({ grants: [{ toolId: "fs.read", scope: "fs.read:/" }] });
  const { channel } = harness;
  const { pending, callId } = await dispatchRead(channel, harness);

  channel.onResult({ t: "device/tool/result", callId, ok: true, value: { ok: true, bytes: "AAAA" } }, "c1");
  assert.deepEqual(await pending, { ok: true, bytes: "AAAA" });
  assert.equal(channel.pendingCount, 0);
  // Replay: nothing pending under that callId any more, so no second settlement.
  channel.onResult({ t: "device/tool/result", callId, ok: false, error: { code: "internal/upstream-error" } }, "c1");
  assert.equal(channel.pendingCount, 0);
  assert.equal(channel.acceptedCount, 0);
});
