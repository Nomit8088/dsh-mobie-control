/**
 * Regression guards for the two silent failures that keep the Web
 * configuration page from appearing:
 *
 *   1. A `default` export shadows the named ones. `cordis-plugin-loader`'s
 *      `unwrapExports()` resolves a plugin as `module.default ?? module`, so a
 *      default object hides `Config` from `dsh-settings`; the Host then serves
 *      no namespace and `whileServed()` never registers the page.
 *   2. A field that is not `.volatile()` is dropped by `volatileForm()`, so it
 *      disappears from the form without any error.
 *
 * Both failures are invisible in a normal boot, which is why they are asserted
 * against the real entry module instead of a fixture.
 */
import test from "node:test";
import assert from "node:assert/strict";

const ENTRY = new URL("../src/index.ts", import.meta.url).href;

test("apply returns the async cleanup Cordis collects, without a dispose event listener", async (t) => {
  const { Bridge } = await import(new URL("../src/bridge.ts", import.meta.url).href);
  const { apply } = await import(ENTRY);
  const calls = [];
  t.mock.method(Bridge.prototype, "start", async function () { calls.push("started"); });
  t.mock.method(Bridge.prototype, "stop", async function () { await Promise.resolve(); calls.push("stopped"); });
  const dispose = await apply({ sessionController: {}, get() {}, on() { throw new Error("dispose is not a lifecycle event"); } });
  assert.deepEqual(calls, ["started"]);
  assert.equal(typeof dispose, "function");
  await dispose();
  assert.deepEqual(calls, ["started", "stopped"]);
});

test("apply closes partial startup and propagates the failure to Cordis", async (t) => {
  const { Bridge } = await import(new URL("../src/bridge.ts", import.meta.url).href);
  const { apply } = await import(ENTRY);
  const failure = new Error("fixture startup failure");
  let stopped = false;
  t.mock.method(Bridge.prototype, "start", async function () { throw failure; });
  t.mock.method(Bridge.prototype, "stop", async function () { stopped = true; });
  await assert.rejects(apply({ sessionController: {}, get() {} }), (error) => error === failure);
  assert.equal(stopped, true);
});

/** Fields the Plugins page is expected to edit. */
const EDITABLE = [
  "port",
  "adminPort",
  "hostName",
  "maxMessages",
  "outboundMaxBytes",
  "defaultWorkspacePath",
  "ensureDefaultWorkspace",
];

/** Fields deliberately left config-file-only (infrastructure). */
const NOT_EDITABLE = [
  "host",
  "adminHost",
  "dataDir",
  "dshVersion",
  "pairTtlMs",
  "gatewayUrl",
  "gatewayPin",
  "gatewayWorkerCredential",
  "gatewayEnabled",
];

test("entry module exports no default, so Config is not shadowed", async () => {
  const namespace = await import(ENTRY);
  assert.equal(namespace.default, undefined, "a default export would shadow Config in cordis-plugin-loader");
  for (const key of ["name", "inject", "apply", "Config"]) {
    assert.ok(key in namespace, `named export ${key} is required`);
  }
  assert.equal(namespace.name, "dsh-mobile-bridge");
});

test("Config is a schemastery schema that settings can project", async () => {
  const { Config } = await import(ENTRY);
  assert.equal(typeof Config, "function");
  assert.equal(typeof Config.toJSON, "function", "dsh-settings requires a schema with toJSON()");
  assert.equal(typeof Config.dict, "object", "an object schema must expose its field schemas");
  for (const field of EDITABLE.concat(NOT_EDITABLE)) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(Config.dict, field),
      `Config must accept "${field}" or a profile patch setting it stops loading`,
    );
  }
});

test("every field meant for the Web page is declared volatile", async () => {
  const { Config } = await import(ENTRY);
  for (const field of EDITABLE) {
    assert.equal(
      Config.dict[field]?.meta?.volatile,
      true,
      `"${field}" must be .volatile() or dsh-settings drops it from the form`,
    );
  }
  for (const field of NOT_EDITABLE) {
    assert.notEqual(
      Config.dict[field]?.meta?.volatile,
      true,
      `"${field}" is infrastructure and must stay config-file-only`,
    );
  }
});

test("Config carries the documented defaults", async () => {
  const { Config } = await import(ENTRY);
  assert.equal(Config.dict.port.meta.default, 3780);
  assert.equal(Config.dict.adminPort.meta.default, 3781);
  assert.equal(Config.dict.maxMessages.meta.default, 50);
  assert.equal(Config.dict.ensureDefaultWorkspace.meta.default, false);
  // The snapshot/history byte budget defaults to the protocol's 1 MiB frame
  // limit; a missing default would leave the budget undefined at runtime.
  assert.equal(Config.dict.outboundMaxBytes.meta.default, 1024 * 1024);
});

test("volatile config accessors are unwrapped before the bridge reads them", async () => {
  const { readConfigField, plainBridgeConfig } = await import(new URL("../src/types.ts", import.meta.url).href);
  // schemastery projects a `.volatile()` field as `{ get() }`; reading it as a
  // value yields an object, which is how a configured port silently stops
  // binding. Assert both the helper and the snapshot path.
  const accessor = (value) => ({ get: () => value });
  assert.equal(readConfigField(accessor(3799)), 3799);
  assert.equal(readConfigField(0), 0, "a falsy plain value must survive");
  assert.equal(readConfigField(false), false);
  assert.equal(readConfigField(undefined), undefined);

  const resolved = { port: accessor(3799), adminPort: accessor(3781), hostName: "desk", host: undefined };
  const plain = plainBridgeConfig(resolved);
  assert.deepEqual(plain, { port: 3799, adminPort: 3781, hostName: "desk" });
  assert.equal(typeof plain.port, "number");
});

// ---------------------------------------------------------------------------
// Gateway uplink: a missing worker credential must fail loudly
//
// Regression: a bridge config carrying gatewayEnabled+gatewayUrl+gatewayPin but
// forgetting gatewayWorkerCredential used to start the uplink anyway. The hello
// shipped `workerCredential: ""`, the gateway answered `4003 malformed-hello`
// (its field-presence check runs BEFORE the credential comparison), and the
// client reconnected forever — the log looked like a protocol bug instead of a
// one-line config omission.
// ---------------------------------------------------------------------------

test("uplink refuses to start without a worker credential and says why", async () => {
  const { GatewayUplinkClient } = await import(new URL("../src/gateway-uplink.ts", import.meta.url).href);
  const logs = [];
  const client = new GatewayUplinkClient({
    gatewayUrl: "wss://127.0.0.1:1",
    gatewayPin: "pin",
    workerCredential: undefined,
    transport: {
      hostId: "h_test",
      hostName: "pc",
      hostDescriptor: { platform: "win32", dshVersion: "x", bridgeVersion: "0.1.0" },
      hostIdentity: { publicKey: new Uint8Array(32) },
      caps: [],
    },
    getSyncBindings: () => [],
    log: (level, message) => logs.push(level + ": " + message),
  });
  try {
    client.start();
    const errors = logs.filter((line) => line.startsWith("error:"));
    assert.equal(errors.length, 1, "exactly one actionable error must be logged");
    assert.match(errors[0], /gatewayWorkerCredential/);
    assert.match(errors[0], /malformed-hello/, "the message must name the symptom being prevented");
    // No connection attempt: retrying cannot invent a credential.
    assert.equal(client.isUplinkConnected(), false);
    assert.equal(logs.filter((line) => line.includes("connected to gateway")).length, 0);
  } finally {
    client.close();
  }
});

test("uplink still starts when a credential is present", async () => {
  const { GatewayUplinkClient } = await import(new URL("../src/gateway-uplink.ts", import.meta.url).href);
  const logs = [];
  const client = new GatewayUplinkClient({
    gatewayUrl: "wss://127.0.0.1:1",
    gatewayPin: "pin",
    workerCredential: "a-real-credential",
    transport: {
      hostId: "h_test",
      hostName: "pc",
      hostDescriptor: { platform: "win32", dshVersion: "x", bridgeVersion: "0.1.0" },
      hostIdentity: { publicKey: new Uint8Array(32) },
      caps: [],
    },
    getSyncBindings: () => [],
    log: (level, message) => logs.push(level + ": " + message),
  });
  try {
    client.start();
    // The guard must not fire when a credential exists. `close()` disposes the
    // reconnector before it can schedule another attempt, so nothing leaks.
    assert.equal(logs.filter((line) => /gatewayWorkerCredential is not configured/.test(line)).length, 0);
  } finally {
    client.close();
  }
});
