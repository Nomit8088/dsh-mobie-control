/** HTTP regressions for local binding management on both Bridge surfaces. */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";

import { registerWebPages, WEB_PAGES_PATH } from "../src/web-pages.ts";
import { AdminServer } from "../src/admin.ts";

const NOW = 1_760_000_000_000;

function fakeDeps(overrides = {}) {
  const calls = { revoke: [] };
  const state = {
    items: [
      {
        bindingId: "b_aaaaaaaaaaaaaaaaaaaaaaaaaa",
        deviceId: "d_1111111111111111111111111111",
        deviceName: "Pixel 8 Pro",
        platform: "android",
        role: "operator",
        authEpoch: 1,
        createdAt: NOW - 86_400_000,
        certificateExpiresAt: NOW + 86_400_000,
        revokedAt: null,
      },
    ],
  };
  const deps = {
    bindings: () => ({ hostId: "h_host", items: state.items }),
    revoke: async (input) => {
      calls.revoke.push(input);
      return { revoked: true };
    },
    hostInfo: () => ({ host: { hostId: "h_host" } }),
    log: () => {},
    ...overrides,
  };
  return { deps, calls, state };
}

/**
 * Start the pages behind a configurable session gate. `authorize` mirrors
 * `connection.authorizeIndex`; `isAuthed` mirrors `connection.isAuthenticated`.
 */
async function startPages({
  authorize = () => true,
  isAuthed,
  deps = fakeDeps().deps,
  secure = false,
} = {}) {
  const seen = { authorize: [], secure: [] };
  let handler;
  const dispose = registerWebPages({
    webServer: {
      register: (options) => {
        assert.equal(options.kind, "prefix");
        assert.equal(options.path, WEB_PAGES_PATH);
        handler = options.handler;
        return () => {
          handler = undefined;
        };
      },
    },
    connection: {
      ...(isAuthed === undefined ? {} : { isAuthenticated: (req, isSecure) => isAuthed(req, isSecure) }),
      authorizeIndex: (req, res, isSecure) => {
        seen.authorize.push(req.url);
        seen.secure.push(isSecure);
        return authorize(req, res, isSecure);
      },
      authenticatedUrl: (base) => base + "/?token=T",
    },
    deps,
    secure,
  });
  assert.equal(typeof handler, "function", "registerWebPages must register a handler");

  const server = createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  return {
    base: "http://127.0.0.1:" + port,
    seen,
    async close() {
      dispose();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function get(base, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(base + path, { headers: { accept: "text/html", ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

function post(base, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest(
      base + path,
      { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload), ...headers } },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

test("the bare prefix redirects to the bindings page", async () => {
  const app = await startPages();
  try {
    for (const path of [WEB_PAGES_PATH, WEB_PAGES_PATH + "/"]) {
      const res = await get(app.base, path);
      assert.equal(res.status, 302);
      assert.equal(res.headers.location, WEB_PAGES_PATH + "/bindings");
    }
  } finally {
    await app.close();
  }
});

test("every page is gated by the DSH browser session", async () => {
  const app = await startPages({
    authorize: (req, res) => {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("auth required");
      return false;
    },
  });
  try {
    for (const path of ["/pair", "/bindings", "/info", "/pair/new?format=json"]) {
      const res = await get(app.base, WEB_PAGES_PATH + path, { accept: "application/json" });
      assert.equal(res.status, 401, path + " must not be served without the session");
      assert.match(res.body, /auth required/);
    }
    assert.equal(app.seen.authorize.length, 4, "the gate runs before any page work");
  } finally {
    await app.close();
  }
});

test("an existing session cookie is enough, without re-authorizing", async () => {
  // This is the normal case: the configuration page links here and the browser
  // already holds the GUI's cookie.
  const app = await startPages({
    isAuthed: () => true,
    authorize: () => {
      throw new Error("authorizeIndex must not run when isAuthenticated already succeeded");
    },
  });
  try {
    const res = await get(app.base, WEB_PAGES_PATH + "/bindings");
    assert.equal(res.status, 200);
    assert.equal(app.seen.authorize.length, 0);
  } finally {
    await app.close();
  }
});

test("a refusal always produces a response, never a hung socket", async () => {
  // Two very different guards are both legitimate here:
  //   - real DSH's `authorizeIndex` writes its own 401 before returning false;
  //   - a guard that only returns false writes nothing.
  // `admit` must not depend on which one it got.
  const writes401 = await startPages({
    isAuthed: () => false,
    authorize: (req, res) => {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("authentication required\n");
      return false;
    },
  });
  try {
    const res = await get(await Promise.resolve(writes401.base), WEB_PAGES_PATH + "/bindings");
    assert.equal(res.status, 401, "the guard's own refusal is passed through untouched");
    assert.match(res.body, /authentication required/);

    // A JSON caller never gets redirected.
    const json = await get(writes401.base, WEB_PAGES_PATH + "/info", { accept: "application/json" });
    assert.equal(json.status, 401);
  } finally {
    await writes401.close();
  }

  const silent = await startPages({ isAuthed: () => false, authorize: () => false });
  try {
    const html = await get(silent.base, WEB_PAGES_PATH + "/bindings");
    assert.ok([303, 401].includes(html.status), "an HTML navigation gets an answer, not a hang: " + html.status);
    const json = await get(silent.base, WEB_PAGES_PATH + "/info", { accept: "application/json" });
    assert.equal(json.status, 401, "a silent guard still yields a 401 for non-HTML callers");
  } finally {
    await silent.close();
  }
});

test("the Secure flag follows the listener protocol, not a header", async () => {
  for (const secure of [true, false]) {
    const app = await startPages({ secure });
    try {
      await get(app.base, WEB_PAGES_PATH + "/bindings");
      assert.deepEqual(app.seen.secure, [secure], "the session guard must learn the listener's own protocol");
    } finally {
      await app.close();
    }
  }
});

test("retired Web pairing endpoints return 404 for browsers and JSON clients", async () => {
  const app = await startPages();
  try {
    for (const path of ["/pair", "/pair/new"]) {
      for (const result of [
        await get(app.base, WEB_PAGES_PATH + path),
        await get(app.base, WEB_PAGES_PATH + path + "?format=json"),
        await post(app.base, WEB_PAGES_PATH + path, {}),
      ]) {
        assert.equal(result.status, 404);
        assert.deepEqual(JSON.parse(result.body), { error: "not found" });
      }
    }
  } finally {
    await app.close();
  }
});

test("the device page lists bindings and keeps the two-step revoke", async () => {
  const { deps } = fakeDeps();
  const app = await startPages({ deps });
  try {
    const res = await get(app.base, WEB_PAGES_PATH + "/bindings");
    assert.equal(res.status, 200);
    assert.match(res.body, /Pixel 8 Pro/);
    assert.match(res.body, /d_111111…/, "device ids are truncated to 8 chars in display");
    assert.match(res.body, /id="confirm-mask"/);
    assert.match(res.body, /我已知晓该操作不可撤销/);
    assert.match(res.body, /id="confirm-input"/);
    assert.match(res.body, /"revokePath":"\/mobile-bridge\/revoke"/);
    assert.match(res.body, /"adminToken":null/);
    assert.doesNotMatch(res.body, /\?token=|\/mobile-bridge\/pair|qrcode/i);
  } finally {
    await app.close();
  }
});

test("bindings JSON stays available for tooling", async () => {
  const { deps } = fakeDeps();
  const app = await startPages({ deps });
  try {
    const list = await get(app.base, WEB_PAGES_PATH + "/bindings?format=json", { accept: "application/json" });
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(list.body).items.length, 1);
  } finally {
    await app.close();
  }
});

test("revoke enforces the server-side confirmation", async () => {
  const { deps, calls } = fakeDeps();
  const app = await startPages({ deps });
  try {
    const ok = await post(app.base, WEB_PAGES_PATH + "/revoke", {
      bindingId: "b_aaaaaaaaaaaaaaaaaaaaaaaaaa",
      confirm: "Pixel 8 Pro",
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), { revoked: true });
    assert.equal(calls.revoke.length, 1);

    const bad = await post(app.base, WEB_PAGES_PATH + "/revoke", {
      bindingId: "b_aaaaaaaaaaaaaaaaaaaaaaaaaa",
      confirm: "Some Other Device",
    });
    assert.equal(bad.status, 400);
    assert.match(JSON.parse(bad.body).error, /confirm/);
    assert.equal(calls.revoke.length, 1, "a mismatched confirm must not reach the bridge");
  } finally {
    await app.close();
  }
});

test("loopback admin serves bindings at browser entry points and retires pairing routes", async () => {
  const { deps, calls } = fakeDeps();
  const token = "T".repeat(43);
  const admin = new AdminServer({ ...deps, token: () => token });
  await admin.start("127.0.0.1", 0);
  try {
    const base = new URL(admin.url).origin;
    const auth = { authorization: `Bearer ${token}` };
    const unauthenticated = await get(base, "/admin");
    assert.equal(unauthenticated.status, 401);
    assert.ok(!unauthenticated.body.includes(token));

    for (const path of ["/", "/admin", new URL(admin.browserUrl).pathname]) {
      const result = await get(base, path + "?token=" + token);
      assert.equal(result.status, 200);
      assert.match(result.headers["content-type"], /text\/html/);
      assert.match(result.body, /Pixel 8 Pro/);
      assert.match(result.body, /"revokePath":"\/admin\/revoke"/);
      assert.doesNotMatch(result.body, /\/admin\/pair|qrcode/i);
    }

    for (const path of ["/admin/pair", "/admin/pair/new"]) {
      for (const result of [
        await get(base, path, auth),
        await get(base, path + "?format=json", auth),
        await post(base, path, {}, auth),
      ]) {
        assert.equal(result.status, 404);
        assert.deepEqual(JSON.parse(result.body), { error: "not found" });
      }
    }
    assert.equal((await post(base, "/admin", {}, auth)).status, 404);
    assert.equal((await post(base, "/", {}, auth)).status, 404);
    assert.equal((await get(base, "/admin?format=json", auth)).status, 404);
    assert.equal((await get(base, "/?format=json", auth)).status, 404);

    const listing = await get(base, "/admin/bindings?format=json", auth);
    assert.equal(listing.status, 200);
    assert.deepEqual(JSON.parse(listing.body), deps.bindings());
    const revoke = await post(base, "/admin/revoke", {
      bindingId: "b_aaaaaaaaaaaaaaaaaaaaaaaaaa",
      confirm: "Pixel 8 Pro",
    }, auth);
    assert.equal(revoke.status, 200);
    assert.deepEqual(JSON.parse(revoke.body), { revoked: true });
    assert.equal(calls.revoke.length, 1);
  } finally {
    await admin.stop();
  }
});

test("local account status and initialization still respond with JSON on both surfaces", async () => {
  const initialization = { displayName: "Local owner", hostId: "h_host", confirm: true };
  const status = { hostId: "h_host", initialized: false };
  const initialized = { hostId: "h_host", initialized: true };
  const { deps } = fakeDeps({
    accountStatus: () => status,
    initializeAccount: async (input) => {
      assert.deepEqual(input, initialization);
      return initialized;
    },
  });
  const app = await startPages({ deps });
  const token = "T".repeat(43);
  const admin = new AdminServer({ ...deps, token: () => token });
  try {
    await admin.start("127.0.0.1", 0);
    for (const [base, headers] of [
      [app.base + WEB_PAGES_PATH, {}],
      [admin.url, { authorization: `Bearer ${token}` }],
    ]) {
      const account = await get(base, "/account", headers);
      assert.equal(account.status, 200);
      assert.match(account.headers["content-type"], /application\/json/);
      assert.deepEqual(JSON.parse(account.body), status);
      const setup = await post(base, "/account/initialize", initialization, headers);
      assert.equal(setup.status, 200);
      assert.deepEqual(JSON.parse(setup.body), initialized);
    }
  } finally {
    await admin.stop();
    await app.close();
  }
});

test("unknown paths under the prefix answer 404 instead of the SPA fallback", async () => {
  const app = await startPages();
  try {
    const res = await get(app.base, WEB_PAGES_PATH + "/nope");
    assert.equal(res.status, 404);
    assert.equal(JSON.parse(res.body).error, "not found");
  } finally {
    await app.close();
  }
});

test("disposing the registration releases the prefix", async () => {
  let handler;
  const dispose = registerWebPages({
    webServer: {
      register: (options) => {
        handler = options.handler;
        return () => {
          handler = undefined;
        };
      },
    },
    connection: { authorizeIndex: () => true },
    deps: fakeDeps().deps,
    secure: false,
  });
  assert.equal(typeof handler, "function");
  dispose();
  assert.equal(handler, undefined, "shutdown must free the route for a restart");
});

/**
 * Regression: the first version passed `{ register }` / `{ authorizeIndex }`
 * wrappers into `registerWebPages`. Both are prototype methods reading private
 * state off `this` (`this.exact` / `this.prefixes` / `this.secret`), so the
 * detached call threw "Cannot read properties of undefined (reading 'has')" —
 * and because the bridge caught and logged it, the pages silently never
 * appeared. A duck-typed stub cannot catch that; this test uses real methods
 * on a real instance whose `this` genuinely matters.
 */
test("register and the session gate are invoked bound to their service", () => {
  const calls = [];
  class FakeWebServer {
    constructor() {
      this.exact = new Map();
      this.prefixes = new Map();
    }
    register(route) {
      // Touching `this.prefixes` reproduces the real dependency on `this`.
      const table = route.kind === "exact" ? this.exact : this.prefixes;
      if (table.has(route.path)) throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`);
      table.set(route.path, route);
      calls.push(route.path);
      return () => table.delete(route.path);
    }
  }
  class FakeConnection {
    constructor() {
      this.secret = "s3cret";
    }
    isAuthenticated() {
      calls.push("isAuthenticated:" + this.secret);
      return false;
    }
    authorizeIndex(request) {
      calls.push("authorize:" + this.secret + ":" + request.url);
      return true;
    }
  }
  const server = new FakeWebServer();
  const connection = new FakeConnection();
  const dispose = registerWebPages({
    webServer: server,
    connection,
    deps: fakeDeps().deps,
    secure: false,
  });
  assert.deepEqual(calls, [WEB_PAGES_PATH], "the prefix is claimed on the passed service");
  assert.ok(server.prefixes.has(WEB_PAGES_PATH));

  // Drive one request through the registered handler to prove the gate is bound too.
  const route = server.prefixes.get(WEB_PAGES_PATH);
  let status;
  route.handler({ url: "/mobile-bridge/info?format=json", method: "GET", headers: {} }, {
    headersSent: false,
    writeHead(code) {
      status = code;
      return this;
    },
    end() {},
  });
  assert.equal(status, 200);
  assert.ok(
    calls.includes("authorize:s3cret:/mobile-bridge/info?format=json"),
    "authorizeIndex must run with its own `this`, or the session check is skipped",
  );
  dispose();
  assert.equal(server.prefixes.has(WEB_PAGES_PATH), false);
});
