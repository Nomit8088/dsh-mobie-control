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

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ENTRY = new URL("../src/index.ts", import.meta.url).href;

function profile(t, version = '0.4.0-rc.1', name = '@deepseek-ai/dsh') {
  const root = mkdtempSync(join(tmpdir(), 'bridge-entry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const installAnchor = join(root, 'package.json');
  writeFileSync(installAnchor, JSON.stringify({ name, version }));
  return key => key === 'profileContext' ? { installAnchor } : undefined;
}

test('direct load rejects absent, foreign and unsupported hosts despite configured dshVersion', async t => {
  const { Bridge } = await import('../src/bridge.ts');
  const { apply } = await import(ENTRY);
  const start = t.mock.method(Bridge.prototype, 'start', async () => {});
  for (const get of [() => undefined, profile(t, '0.3.0-rc.4'), profile(t, '0.4.0'), profile(t, '0.4.0-rc.2'), profile(t, '0.4.0-rc.1+local'), profile(t, '0.4.0-rc.1', 'other')]) {
    await assert.rejects(apply({ get }, { dshVersion: '0.4.0-rc.1' }), /unsupported DSH host/);
  }
  assert.equal(start.mock.callCount(), 0);
});

test("apply returns the async cleanup Cordis collects, without a dispose event listener", async (t) => {
  const { Bridge } = await import(new URL("../src/bridge.ts", import.meta.url).href);
  const { apply } = await import(ENTRY);
  const calls = [];
  t.mock.method(Bridge.prototype, "start", async function () { calls.push("started"); });
  t.mock.method(Bridge.prototype, "stop", async function () { await Promise.resolve(); calls.push("stopped"); });
  const fs = (await import('node:fs')).default;
  const original = fs.realpathSync;
  const dispose = await apply({ sessionController: {}, get: profile(t), on() { throw new Error("dispose is not a lifecycle event"); } });
  assert.equal(fs.realpathSync, original);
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
  await assert.rejects(apply({ sessionController: {}, get: profile(t) }), (error) => error === failure);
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
  "dispatchConfigEnabled",
  "dispatchConfigMandatory",
];

/** Fields deliberately left config-file-only (infrastructure). */
const NOT_EDITABLE = [
  "host",
  "adminHost",
  "dataDir",
  "dshVersion",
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
  assert.equal(Config.dict.dispatchConfigEnabled.meta.default, true);
  assert.equal(Config.dict.dispatchConfigMandatory.meta.default, false);
  // The snapshot/history byte budget defaults to the protocol's 1 MiB frame
  // limit; a missing default would leave the budget undefined at runtime.
  assert.equal(Config.dict.outboundMaxBytes.meta.default, 1024 * 1024);
});

test("bundled and direct loads preserve each dispatch switch without granting personal authority", async t => {
  const { Config, apply } = await import('../lib/index.js');
  const { Bridge } = await import('../lib/bridge.js');
  const started = [];
  t.mock.method(Bridge.prototype, 'start', async function () { started.push(this.config); });
  t.mock.method(Bridge.prototype, 'stop', async () => {});
  const ctx = { sessionController: {}, get: profile(t) };
  for (const values of [{}, { dispatchConfigEnabled: false }, { dispatchConfigMandatory: true },
    { dispatchConfigEnabled: false, dispatchConfigMandatory: true }]) {
    for (const options of [values, Config({ ...values })]) {
      const dispose = await apply(ctx, options);
      const config = started.pop();
      assert.equal(config.dispatchConfigEnabled, values.dispatchConfigEnabled ?? true);
      assert.equal(config.dispatchConfigMandatory, values.dispatchConfigMandatory ?? false);
      assert.equal(config.personalBot, undefined);
      await dispose();
    }
  }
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
