/**
 * App platform transport policy tests (phase C, item 16).
 *
 * Covers the portable contract shared by the Node double and the Android PlatformApiTransport.kt:
 * strict single origin, no redirect (rejected BEFORE the body is read), trust endpoints never carry
 * a credential / cookie, generation fencing (before AND after the body), timeout / cancel, and the
 * response size cap.
 *
 * NOT covered here (needs Android A-04 / device): real system-CA chain validation, hostname + SNI
 * preservation, MagicDNS resolution inside the embedded Tailnet, network-switch cancellation and
 * cold-start replay. Those live in PlatformApiTransport.kt / PlatformTransportPolicy.kt.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";

import {
  PLATFORM_MAX_BODY_BYTES,
  PLATFORM_TRUST_KEYS_PATH,
  PLATFORM_TRUST_TIME_PATH,
  PlatformTransportError,
  assertPlatformApiRequest,
  buildPlatformHeaders,
  createPlatformGeneration,
  isPlatformTrustPath,
  platformGenerationMatches,
  platformOriginEquals,
  resolvePlatformOrigin,
} from "../src/contracts/platform-transport.ts";
import { createNodePlatformTransport } from "../src/transport/platform-node.ts";

const GEN = createPlatformGeneration("boot-transport", 0, 0);

function expectCode(fn, code) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof PlatformTransportError, "expected PlatformTransportError, got " + String(error));
    assert.equal(error.code, code);
    return;
  }
  assert.fail("expected a PlatformTransportError(" + code + ")");
}

async function startServer(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    origin: "http://127.0.0.1:" + String(port),
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// -------------------------------------------------------------------------------------------------
// Origin resolution
// -------------------------------------------------------------------------------------------------
test("origin: accepts a real https DNS FQDN and drops the default port", () => {
  const resolved = resolvePlatformOrigin("https://host.tailnet.example.com:443");
  assert.equal(resolved.origin, "https://host.tailnet.example.com");
  assert.equal(resolved.authenticatedHttps, true);
  assert.equal(resolved.loopback, false);
  // A trailing default port on a deeper label set is still normalised away.
  assert.equal(resolvePlatformOrigin("HTTPS://GW.Tailnet.example.com").origin, "https://gw.tailnet.example.com");
});

test("origin: rejects plaintext non-loopback, single-label https, and loopback unless explicitly allowed", () => {
  expectCode(() => resolvePlatformOrigin("http://gateway.example.com"), "insecure-transport");
  expectCode(() => resolvePlatformOrigin("https://gateway"), "insecure-transport");
  expectCode(() => resolvePlatformOrigin("http://127.0.0.1:8443"), "insecure-transport");
  // Loopback is only accepted with the explicit test override.
  const loop = resolvePlatformOrigin("http://127.0.0.1:8443", true);
  assert.equal(loop.loopback, true);
  assert.equal(loop.authenticatedHttps, true);
});

test("origin: rejects userinfo, query, fragment and non-bare paths", () => {
  expectCode(() => resolvePlatformOrigin("https://user:pass@gw.tailnet.example.com"), "insecure-transport");
  expectCode(() => resolvePlatformOrigin("https://gw.tailnet.example.com?x=1"), "insecure-transport");
  expectCode(() => resolvePlatformOrigin("https://gw.tailnet.example.com#frag"), "insecure-transport");
  expectCode(() => resolvePlatformOrigin("https://gw.tailnet.example.com/api"), "insecure-transport");
});

test("origin: platformOriginEquals compares normalised origins", () => {
  assert.equal(platformOriginEquals("https://gw.tailnet.example.com", "https://gw.tailnet.example.com:443"), true);
  assert.equal(platformOriginEquals("https://gw.tailnet.example.com", "https://other.tailnet.example.com"), false);
  assert.equal(platformOriginEquals("https://gw.tailnet.example.com", "not a url"), false);
});

// -------------------------------------------------------------------------------------------------
// Pure request validation
// -------------------------------------------------------------------------------------------------
const ORIGIN = "https://gw.tailnet.example.com";

test("request policy: trust endpoints must never carry a bearer credential", () => {
  expectCode(
    () =>
      assertPlatformApiRequest(
        { path: PLATFORM_TRUST_KEYS_PATH, method: "GET", generation: GEN, credential: { scheme: "bearer", token: "abc" } },
        ORIGIN,
      ),
    "credential-leak",
  );
  expectCode(
    () =>
      assertPlatformApiRequest(
        { path: PLATFORM_TRUST_TIME_PATH, method: "POST", body: "{}", generation: GEN, credential: { scheme: "bearer", token: "abc" } },
        ORIGIN,
      ),
    "credential-leak",
  );
});

test("request policy: a caller may not smuggle authorization/cookie/host through the header bag", () => {
  expectCode(
    () => assertPlatformApiRequest({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: GEN, headers: { authorization: "Bearer x" } }, ORIGIN),
    "credential-leak",
  );
  expectCode(
    () => assertPlatformApiRequest({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: GEN, headers: { cookie: "a=b" } }, ORIGIN),
    "credential-leak",
  );
  expectCode(
    () => assertPlatformApiRequest({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: GEN, headers: { host: "evil" } }, ORIGIN),
    "credential-leak",
  );
});

test("request policy: path/method/body/generation are validated", () => {
  expectCode(() => assertPlatformApiRequest({ path: "/evil", method: "GET", generation: GEN }, ORIGIN), "invalid-request");
  expectCode(() => assertPlatformApiRequest({ path: "/api/v1/auth/login", method: "GET", body: "{}", generation: GEN }, ORIGIN), "invalid-request");
  expectCode(() => assertPlatformApiRequest({ path: "/api/v1/auth/login", method: "POST", body: "a".repeat(PLATFORM_MAX_BODY_BYTES + 1), generation: GEN }, ORIGIN), "invalid-request");
  expectCode(() => assertPlatformApiRequest({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: { bootId: "", connectionGeneration: 0, taskGeneration: 0 } }, ORIGIN), "invalid-request");
  // A well-formed request does not throw.
  assertPlatformApiRequest({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: GEN, credential: { scheme: "bearer", token: "abc" } }, ORIGIN);
});

test("headers: bearer becomes an Authorization header; trust paths keep no cookie/authorization", () => {
  const normal = buildPlatformHeaders({
    path: "/api/v1/app/instances",
    method: "GET",
    generation: GEN,
    credential: { scheme: "bearer", token: "tok-123" },
  });
  assert.equal(normal["authorization"], "Bearer tok-123");
  assert.equal(normal["accept"], "application/json");
  assert.equal(normal["cookie"], undefined);

  const post = buildPlatformHeaders({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: GEN });
  assert.equal(post["content-type"], "application/json");
  assert.equal(post["authorization"], undefined);

  assert.equal(isPlatformTrustPath(PLATFORM_TRUST_KEYS_PATH), true);
  assert.equal(isPlatformTrustPath("/api/v1/auth/login"), false);
});

test("generation: matches only when all three fields are equal", () => {
  assert.equal(platformGenerationMatches(GEN, createPlatformGeneration("boot-transport", 0, 0)), true);
  assert.equal(platformGenerationMatches(GEN, createPlatformGeneration("boot-transport", 1, 0)), false);
  assert.equal(platformGenerationMatches(GEN, createPlatformGeneration("boot-transport", 0, 1)), false);
  assert.equal(platformGenerationMatches(GEN, createPlatformGeneration("other", 0, 0)), false);
});

// -------------------------------------------------------------------------------------------------
// Node transport behaviour
// -------------------------------------------------------------------------------------------------
test("node transport: rejects an insecure configured origin", () => {
  expectCode(() => createNodePlatformTransport({ origin: "http://gateway.example.com" }), "insecure-transport");
  expectCode(() => createNodePlatformTransport({ origin: "https://gateway" }), "insecure-transport");
});

test("node transport: a non-current generation is refused before any socket work", async () => {
  const server = await startServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  try {
    const transport = createNodePlatformTransport({ origin: server.origin, allowLoopback: true });
    transport.setGeneration(createPlatformGeneration("current", 0, 0));
    const stale = createPlatformGeneration("stale", 0, 0);
    await assert.rejects(
      transport.request({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: stale }),
      (error) => error instanceof PlatformTransportError && error.code === "generation-stale",
    );
  } finally {
    await server.close();
  }
});

test("node transport: any 3xx is rejected before the body is read and never followed", async () => {
  let secondHits = 0;
  const second = await startServer((req, res) => {
    secondHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ leaked: true }));
  });
  const redirector = await startServer((req, res) => {
    res.writeHead(302, { location: second.origin + "/api/v1/auth/login", "set-cookie": "sid=secret" });
    res.end("CANARY-BODY-THAT-MUST-NOT-BE-READ");
  });
  try {
    const transport = createNodePlatformTransport({ origin: redirector.origin, allowLoopback: true });
    await assert.rejects(
      transport.request({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: transport.currentGeneration() }),
      (error) => error instanceof PlatformTransportError && error.code === "redirect",
    );
    assert.equal(secondHits, 0, "the redirect target must never be contacted");
  } finally {
    await redirector.close();
    await second.close();
  }
});

test("node transport: header isolation — credential only on authenticated paths, never a cookie", async () => {
  const seen = [];
  const server = await startServer((req, res) => {
    seen.push({ path: req.url, headers: req.headers });
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  try {
    const transport = createNodePlatformTransport({ origin: server.origin, allowLoopback: true });
    const gen = transport.currentGeneration();

    await transport.request({ path: "/api/v1/app/instances", method: "GET", generation: gen, credential: { scheme: "bearer", token: "tok-abc" } });
    const authSeen = seen.at(-1);
    assert.equal(authSeen.headers["authorization"], "Bearer tok-abc");
    assert.equal(authSeen.headers["cookie"], undefined);
    assert.equal(authSeen.path, "/api/v1/app/instances");

    await transport.request({ path: PLATFORM_TRUST_KEYS_PATH, method: "GET", generation: gen });
    const trustSeen = seen.at(-1);
    assert.equal(trustSeen.headers["authorization"], undefined);
    assert.equal(trustSeen.headers["cookie"], undefined);
  } finally {
    await server.close();
  }
});

test("node transport: a response whose generation was superseded mid-flight is refused", async () => {
  const server = await startServer((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    }, 150);
  });
  try {
    const transport = createNodePlatformTransport({ origin: server.origin, allowLoopback: true });
    const g = transport.currentGeneration();
    const pending = transport.request({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: g });
    await sleep(20);
    transport.setGeneration(createPlatformGeneration("switched", 9, 9));
    await assert.rejects(pending, (error) => error instanceof PlatformTransportError && error.code === "generation-stale");
  } finally {
    await server.close();
  }
});

test("node transport: a slow server trips the request timeout", async () => {
  const server = await startServer(() => {
    /* never respond */
  });
  try {
    const transport = createNodePlatformTransport({ origin: server.origin, allowLoopback: true });
    await assert.rejects(
      transport.request({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: transport.currentGeneration(), timeoutMs: 60 }),
      (error) => error instanceof PlatformTransportError && error.code === "timeout",
    );
  } finally {
    await server.close();
  }
});

test("node transport: an aborted request reports cancelled", async () => {
  const server = await startServer(() => {
    /* never respond */
  });
  try {
    const transport = createNodePlatformTransport({ origin: server.origin, allowLoopback: true });
    const controller = new AbortController();
    const pending = transport.request({
      path: "/api/v1/auth/login",
      method: "POST",
      body: "{}",
      generation: transport.currentGeneration(),
      signal: controller.signal,
    });
    await sleep(20);
    controller.abort();
    await assert.rejects(pending, (error) => error instanceof PlatformTransportError && error.code === "cancelled");
  } finally {
    await server.close();
  }
});

test("node transport: an oversized response is refused", async () => {
  const server = await startServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("x".repeat(PLATFORM_MAX_BODY_BYTES + 2048));
  });
  try {
    const transport = createNodePlatformTransport({ origin: server.origin, allowLoopback: true });
    await assert.rejects(
      transport.request({ path: "/api/v1/auth/login", method: "POST", body: "{}", generation: transport.currentGeneration() }),
      (error) => error instanceof PlatformTransportError && error.code === "response-too-large",
    );
  } finally {
    await server.close();
  }
});

test("node transport: a non-/api/v1 path is rejected before send", async () => {
  const server = await startServer((req, res) => {
    res.writeHead(200);
    res.end("{}");
  });
  try {
    const transport = createNodePlatformTransport({ origin: server.origin, allowLoopback: true });
    await assert.rejects(
      transport.request({ path: "/admin", method: "GET", generation: transport.currentGeneration() }),
      (error) => error instanceof PlatformTransportError && error.code === "invalid-request",
    );
  } finally {
    await server.close();
  }
});
