/**
 * The in-GUI page surface (`src/web-pages.ts`).
 *
 * The regression this guards: the bridge used to expose the pairing QR only on
 * its own loopback listener, behind an admin token the operator had to find on
 * disk. Nothing in the GUI linked there, so enabling the plugin left no
 * discoverable way to scan the code. These tests drive the real route handler
 * with real `node:http` requests, so a broken link table, a missing gate, or a
 * token leaking into the document fails here instead of in a browser.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";

import { registerWebPages, WEB_PAGES_PATH, webLinks } from "../src/web-pages.ts";
import { loopbackLinks, renderBindingsHtml, renderPairingHtml } from "../src/admin-html.ts";

const NOW = 1_760_000_000_000;

function fakeDeps(overrides = {}) {
  const calls = { pair: [], revoke: [] };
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
    newPairing: async (ip) => {
      calls.pair.push(ip);
      return {
        code: "482913",
        expiresAt: NOW + 60_000,
        pairingUri: "dshmobile://pair/v2?v=2&u=wss%3A%2F%2F100.101.102.103%3A3780%2Fmobile%2Fv2&fp=FP",
        tailnetAddresses: ["100.101.102.103", "100.101.102.104"],
        qr: { u: "wss://100.101.102.103:3780/mobile/v2", h: "h_host", hn: "Desk", fp: "FP" },
      };
    },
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

function post(base, path, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest(
      base + path,
      { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } },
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

test("the bare prefix redirects to the pairing page, so a link can point at it", async () => {
  const app = await startPages();
  try {
    for (const path of [WEB_PAGES_PATH, WEB_PAGES_PATH + "/"]) {
      const res = await get(app.base, path);
      assert.equal(res.status, 302);
      assert.equal(res.headers.location, WEB_PAGES_PATH + "/pair");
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
    const res = await get(app.base, WEB_PAGES_PATH + "/pair");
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
    const res = await get(await Promise.resolve(writes401.base), WEB_PAGES_PATH + "/pair");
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
    const html = await get(silent.base, WEB_PAGES_PATH + "/pair");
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
      await get(app.base, WEB_PAGES_PATH + "/pair");
      assert.deepEqual(app.seen.secure, [secure], "the session guard must learn the listener's own protocol");
    } finally {
      await app.close();
    }
  }
});

test("the pairing page renders the QR, the code, and the IP picker", async () => {
  const { deps, calls } = fakeDeps();
  const app = await startPages({ deps });
  try {
    const res = await get(app.base, WEB_PAGES_PATH + "/pair");
    assert.equal(res.status, 200);
    assert.match(res.headers["content-type"], /text\/html/);
    assert.match(res.body, /DSH Mobile · 扫码配对/);
    assert.match(res.body, /id="qrcode"/);
    assert.match(res.body, /id="code-val">482913</);
    assert.match(res.body, /var QRCode;!function\(\)\{/, "the QR library is inlined, so the page works offline");
    assert.match(res.body, /"100\.101\.102\.103"/, "the tailnet address reaches the page");
    assert.deepEqual(calls.pair, [undefined]);
  } finally {
    await app.close();
  }
});

test("an ip override reaches the pairing manager", async () => {
  const { deps, calls } = fakeDeps();
  const app = await startPages({ deps });
  try {
    const res = await get(app.base, WEB_PAGES_PATH + "/pair?ip=100.101.102.104");
    assert.equal(res.status, 200);
    assert.deepEqual(calls.pair, ["100.101.102.104"]);
  } finally {
    await app.close();
  }
});

test("the web pages leak no admin token into the document", async () => {
  const app = await startPages();
  try {
    for (const path of ["/pair", "/bindings"]) {
      const res = await get(app.base, WEB_PAGES_PATH + path);
      assert.equal(res.status, 200);
      assert.doesNotMatch(res.body, /"adminToken":"T/, path + " must not embed a bearer token");
      assert.doesNotMatch(res.body, /\?token=/, path + " must not build token-bearing URLs");
      assert.match(res.body, /adminToken: null|adminToken":null/, "the page must record that it has no token");
    }
  } finally {
    await app.close();
  }
});

test("link tables are relative to the prefix, so a proxy mount keeps working", async () => {
  const links = webLinks();
  for (const [key, value] of Object.entries(links)) {
    assert.ok(value.startsWith(WEB_PAGES_PATH + "/"), key + " must be prefix-relative: " + value);
    assert.doesNotMatch(value, /^https?:/, key + " must not hard-code an origin");
  }
  const app = await startPages();
  try {
    const res = await get(app.base, WEB_PAGES_PATH + "/pair");
    for (const href of ["/mobile-bridge/bindings", "/mobile-bridge/pair/new?format=json"]) {
      assert.ok(res.body.includes(href), "pairing page must link to " + href);
    }
    const list = await get(app.base, WEB_PAGES_PATH + "/bindings");
    assert.ok(list.body.includes("/mobile-bridge/pair"), "device page must link back to the pairing page");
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
  } finally {
    await app.close();
  }
});

test("json pages stay available for tooling", async () => {
  const { deps, calls } = fakeDeps();
  const app = await startPages({ deps });
  try {
    const pair = await get(app.base, WEB_PAGES_PATH + "/pair/new?format=json", { accept: "application/json" });
    assert.equal(pair.status, 200);
    const parsed = JSON.parse(pair.body);
    assert.equal(parsed.code, "482913");
    assert.equal(parsed.qr.hn, "Desk");

    const list = await get(app.base, WEB_PAGES_PATH + "/bindings?format=json", { accept: "application/json" });
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(list.body).items.length, 1);
    assert.equal(calls.pair.length, 1);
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

// ---------------------------------------------------------------------------
// Both surfaces render the same markup; only the link table and the credential
// differ. These assertions keep the loopback admin page's contract intact.
// ---------------------------------------------------------------------------

test("loopback pages keep their token-bearing links unchanged", () => {
  const token = "T".repeat(43);
  const links = loopbackLinks(token);
  const encoded = encodeURIComponent(token);
  assert.equal(links.bindingsPage, "/admin/bindings?format=html&token=" + encoded);
  assert.equal(links.pairPage, "/admin/pair/new?format=html&token=" + encoded);
  assert.equal(links.revoke, "/admin/revoke");

  const html = renderBindingsHtml({ hostId: "h_x", items: [], adminToken: token });
  assert.ok(html.includes("/admin/pair/new?format=html&amp;token=" + encoded), "empty state still links to the pairing page");
});

test("a page with neither links nor a token fails loudly instead of rendering a dead link", () => {
  assert.throws(() => renderBindingsHtml({ hostId: "h_x", items: [] }), /links or an adminToken/);
  assert.throws(
    () =>
      renderPairingHtml({
        code: "1",
        expiresAt: NOW,
        pairingUri: "x",
        wsUrl: "wss://h/v1",
        hostName: "h",
        hostId: "h",
        tlsFp: "fp",
        tailnetAddresses: [],
        currentIp: "127.0.0.1",
      }),
    /links or an adminToken/,
  );
});
