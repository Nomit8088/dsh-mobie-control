import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { platformServices, startPlatform } from "../../../packages/gateway/src/platform-server.ts";
import { PlatformSigning } from "../../../packages/gateway/src/platform-signing.ts";
import { PlatformStore } from "../../../packages/gateway/src/platform-store.ts";
import { createPlatformAccountClient } from "../src/agent/platform-account.ts";
import { buildPlatformHeaders } from "../src/contracts/platform-transport.ts";
import { createNodeDeviceCrypto } from "../src/transport/node.ts";

const origin = "https://gateway.fixture.ts.net";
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

test("App account client consumes B trust, device proof, registration, refresh and logout on real Gateway HTTP", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dsh-platform-app-"));
  let service;
  t.after(async () => {
    try { await service?.close(); } finally { await rm(root, { recursive: true, force: true }); }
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
  const data = new Map();
  const store = { get: async (key) => data.get(key) ?? null,
    set: async (key, item) => { data.set(key, item); }, delete: async (key) => { data.delete(key); } };
  const client = createPlatformAccountClient({ transport: testTransport(service.port), crypto: createNodeDeviceCrypto(), store, platformId });
  value(await client.init());
  assert.equal(value(await client.bootstrapTrustKeys()).keyset.issuer, platformId);
  assert.equal(value(await client.syncTime()).trusted, true);
  const login = value(await client.login({ username, password }));
  const registration = value(await client.registerPhone());
  assert.equal(registration.approval, "pending");
  assert.ok(value(await client.listRegistrations()).some((item) => item.registrationId === registration.registrationId));
  assert.deepEqual(value(await client.listInstances()), []);
  const refreshed = value(await client.refresh());
  assert.equal(refreshed.absoluteExpiresAt, login.absoluteExpiresAt);
  assert.equal(refreshed.loginSessionId, login.loginSessionId);
  assert.equal(refreshed.rotation, login.rotation + 1);
  assert.deepEqual(value(await client.logout()), { serverRevoked: true, localRetired: true });
  assert.equal(client.getSession(), null);
});
