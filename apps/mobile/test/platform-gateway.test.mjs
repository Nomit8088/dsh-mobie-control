import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import { PLATFORM_APP_VERSION_REPORT_PATH } from "@dsh-mobile/protocol";
import { platformServices, startPlatform } from "../../../packages/gateway/src/platform-server.ts";
import { PlatformSigning } from "../../../packages/gateway/src/platform-signing.ts";
import { PlatformStore } from "../../../packages/gateway/src/platform-store.ts";
import { PlatformVersionInventory } from "../../../packages/gateway/src/platform-version.ts";
import { createPlatformAccountClient } from "../src/agent/platform-account.ts";
import { buildPlatformHeaders } from "../src/contracts/platform-transport.ts";
import { createNodeDeviceCrypto } from "../src/transport/node.ts";

const origin = "https://gateway.fixture.example.com";
const host = new URL(origin).host;

// The test transport replaces only the Serve hop. The target is a fixed local socket
// and the request retains the logical origin expected by B's real HTTP router.
function testTransport(port) {
  return {
    kind: "node", origin, authenticatedHttps: true,
    setGeneration() {},
    request(input) {
      return new Promise((resolve, reject) => {
        const req = request({ hostname: "127.0.0.1", port, path: input.path, method: input.method,
          headers: { ...buildPlatformHeaders(input), Host: host }, agent: false }, (res) => {
          const body = [];
          res.on("data", (chunk) => body.push(chunk));
          res.on("error", reject);
          res.on("end", () => resolve({ origin, status: res.statusCode, body: Buffer.concat(body).toString("utf8"),
            generation: input.generation }));
        });
        req.on("error", reject);
        req.setTimeout(5000, () => req.destroy(new Error("fixture request timed out")));
        req.end(input.body);
      });
    },
  };
}

function value(result) {
  assert.equal(result.ok, true, result.ok ? undefined : JSON.stringify(result));
  return result.value;
}

async function waitForVersion(inventory, query, version) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { items } = inventory.list(query);
    if (items.some((item) => item.version === version)) return items;
    await setTimeout(10);
  }
  assert.fail(`App lifecycle did not report version ${version}`);
}

test("App consumes Gateway trust, reports the installed build and supports registration, restore and logout", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dsh-platform-app-"));
  let service;
  let inspection;
  t.after(async () => {
    try { inspection?.close(); await service?.close(); } finally { await rm(root, { recursive: true, force: true }); }
  });
  const options = { dbPath: join(root, "state", "platform.sqlite"), witnessPath: join(root, "witness", "platform.sqlite"), origin };
  const { privateKey } = generateKeyPairSync("ed25519");
  const signingKey = privateKey.export({ format: "pem", type: "pkcs8" });
  const username = "fixture.mobile";
  const password = "isolated test password";
  const setup = new PlatformStore({ ...options, initialize: true });
  let platformId;
  try {
    new PlatformSigning(setup, signingKey).initialize();
    platformId = setup.issuer;
    const { auth } = platformServices(setup);
    const { token } = auth.bootstrap(username);
    await auth.completeCredential(token, password, "fixture");
  } finally { setup.close(); }
  service = await startPlatform({ ...options, signingKey, port: 0 });
  inspection = new PlatformStore(options);
  const inventory = new PlatformVersionInventory(inspection);
  const data = new Map();
  const store = { get: async (key) => data.get(key) ?? null,
    set: async (key, item) => { data.set(key, item); }, delete: async (key) => { data.delete(key); } };
  const crypto = createNodeDeviceCrypto();
  const clientOptions = { transport: testTransport(service.port), crypto, store, platformId };
  const client = createPlatformAccountClient({ ...clientOptions, installedVersion: { versionName: "1.2.3", versionCode: 42 } });
  value(await client.init());
  assert.deepEqual(inventory.list({ product: "app" }).items, []);
  assert.equal(value(await client.bootstrapTrustKeys()).keyset.issuer, platformId);
  assert.equal(value(await client.syncTime()).trusted, true);
  const login = value(await client.login({ username, password }));
  const deviceQuery = { product: "app", accountId: login.accountId, deviceId: login.deviceId };
  const unregistered = await waitForVersion(inventory, deviceQuery, "1.2.3");
  assert.equal(unregistered.length, 1);
  assert.deepEqual(unregistered[0], { product: "app", accountId: login.accountId, deviceId: login.deviceId,
    registrationId: null, hostId: null, hostContact: null, version: "1.2.3", versionCode: 42, status: "reported",
    lastReportedAt: unregistered[0].lastReportedAt, lastSeenAt: unregistered[0].lastReportedAt });
  assert.ok(unregistered[0].lastReportedAt > 0);
  const registration = value(await client.registerPhone());
  assert.equal(registration.approval, "pending");
  assert.deepEqual(inventory.list(deviceQuery).items, [{ ...unregistered[0], registrationId: registration.registrationId }]);
  assert.ok(value(await client.listRegistrations()).some((item) => item.registrationId === registration.registrationId));
  assert.deepEqual(value(await client.listInstances()), []);
  const refreshed = value(await client.refresh());
  assert.equal(refreshed.absoluteExpiresAt, login.absoluteExpiresAt);
  assert.equal(refreshed.loginSessionId, login.loginSessionId);
  assert.equal(refreshed.rotation, login.rotation + 1);
  const restored = createPlatformAccountClient({ ...clientOptions, installedVersion: { versionName: "1.2.4", versionCode: 43 } });
  value(await restored.init());
  assert.equal(restored.getSession()?.loginSessionId, login.loginSessionId);
  const registered = await waitForVersion(inventory, { ...deviceQuery, registrationId: registration.registrationId }, "1.2.4");
  assert.equal(registered.length, 1);
  assert.equal(registered[0].version, "1.2.4");
  assert.equal(registered[0].versionCode, 43);
  assert.ok(registered[0].lastReportedAt >= unregistered[0].lastReportedAt);
  const unsigned = await clientOptions.transport.request({ path: PLATFORM_APP_VERSION_REPORT_PATH, method: "POST",
    body: '{"versionName":"2.0.0","versionCode":44}', credential: { scheme: "bearer", token: refreshed.accessToken } });
  assert.equal(unsigned.status, 401);
  assert.deepEqual(inventory.list(deviceQuery).items, registered);
  assert.deepEqual(value(await restored.logout()), { serverRevoked: true, localRetired: true });
  assert.equal(restored.getSession(), null);
});
