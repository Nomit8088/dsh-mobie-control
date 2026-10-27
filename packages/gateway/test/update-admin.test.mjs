/**
 * Adversarial verification of the loopback update-management plane (/admin/updates*).
 *
 * FROZEN CONTRACT under test (task-5). The management plane is
 * loopback 127.0.0.1:<adminPort> + `Authorization: Bearer <adminToken>`; the
 * public 8443 surface must NOT expose /admin/*. Every error body is
 * `{"error":"<code>","message":"..."}`. `updatesDir === ""` makes every
 * /admin/updates* endpoint answer 409 `updates-disabled`.
 *
 *   GET  /admin/updates
 *   POST /admin/updates/stage?artifact=<name>[&overwrite=1]   (streamed raw APK bytes)
 *   POST /admin/updates/activate[?allowDowngrade=1]           (raw manifest bytes)
 *   POST /admin/updates/deactivate
 *   POST /admin/updates/remove                                (JSON {"artifact":"x.apk"})
 *
 * STANCE: the implementation is presumed wrong until it survives these. Every
 * assertion names the contract clause it enforces. Nothing here is loosened to
 * make a red build green: a failing assertion is a finding, not an inconvenience.
 *
 * The two properties that matter most are NOT "does it store a file":
 *   - the manifest must reach the phone BYTE-FOR-BYTE, because the release
 *     signature covers the exact canonical JSON; any re-serialisation silently
 *     breaks verification on the device;
 *   - no attacker-controlled name may ever read or write outside `updatesDir`,
 *     and a rejected upload must leave no partial artifact and no temp litter.
 */
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  b64urlEncode,
  generateEd25519Identity,
  signApkUpdate,
  verifyApkUpdate,
} from "@dsh-mobile/protocol";
import { GatewayDb } from "../src/db.ts";
import { GatewayServer } from "../src/server.ts";
import { getOrCreateGatewayTls } from "../src/tls.ts";

// ---------------------------------------------------------------------------
// constants & small utilities
// ---------------------------------------------------------------------------

const ADMIN_TOKEN = "test-admin-token";
/** The injectable seam the contract requires: a small cap keeps these tests fast. */
const MAX_ARTIFACT_BYTES = 1024;

function tmpdirNew() {
  return mkdtempSync(join(tmpdir(), "gw-admin-"));
}

function sha256hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 2000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = predicate();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await delay(stepMs);
  }
}

/** Exact top-level contents of a directory, sorted. Used to prove "no litter". */
function dirEntries(dir) {
  return readdirSync(dir).sort();
}

function cleanup(...dirs) {
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

// ---------------------------------------------------------------------------
// release identities & manifest fixtures
// ---------------------------------------------------------------------------

let releaseKeyPromise = null;
function releaseKey() {
  if (!releaseKeyPromise) releaseKeyPromise = generateEd25519Identity();
  return releaseKeyPromise;
}

let otherKeyPromise = null;
function otherKey() {
  if (!otherKeyPromise) otherKeyPromise = generateEd25519Identity();
  return otherKeyPromise;
}

async function releasePublicKeyB64() {
  return b64urlEncode((await releaseKey()).publicKey);
}

const MANIFEST_VERSION = "dshmobile/update-apk/v1";

/**
 * Build a signed manifest. Overrides are applied to the SIGNED body, so a
 * mismatch between the manifest and the real artifact is a legitimate signed
 * manifest with a lie inside it — exactly the case the gateway must catch.
 */
async function buildManifest(options) {
  const {
    identity,
    artifact,
    artifactBytes,
    versionCode,
    versionName,
    issuedAt,
    expiresAt,
    notes,
    sha256Override,
    sizeBytesOverride,
    fileUrlOverride,
    extra,
  } = options;
  const body = {
    v: MANIFEST_VERSION,
    kind: "apk-update",
    versionCode,
    versionName: versionName ?? "0.0." + versionCode,
    fileUrl: fileUrlOverride ?? "/v1/updates/apk/" + artifact,
    sha256: sha256Override ?? sha256hex(artifactBytes),
    sizeBytes: sizeBytesOverride ?? artifactBytes.length,
    issuedAt: issuedAt ?? Date.now() - 60_000,
    expiresAt: expiresAt ?? Date.now() + 3_600_000,
    notes: notes ?? "release notes 带中文 🙂",
  };
  const signed = await signApkUpdate(identity, body);
  // `extra` is spread AFTER signing: the signature stays valid over the canonical
  // body, so this is a structurally-invalid-but-signed manifest (400 case).
  const manifest = extra ? { ...signed, ...extra } : signed;
  return { body, signed: manifest, text: JSON.stringify(manifest) };
}

/**
 * Prove OUR OWN fixture is genuinely valid before asserting the server rejects
 * it. Without this, a rejected-manifest failure is ambiguous: it could be our
 * fixture at fault rather than the implementation. Uses the real verifier.
 */
async function assertFixtureValid(manifest, identity, currentVersionCode = 0) {
  const result = await verifyApkUpdate(identity.publicKey, manifest.signed, { currentVersionCode });
  assert.equal(
    result.ok,
    true,
    "test fixture must be a genuinely valid signed manifest, got " + JSON.stringify(result),
  );
}

/**
 * The mirror of assertFixtureValid for fixtures that are correctly signed but
 * deliberately stale: prove the REAL verifier rejects them, for the exact reason
 * the gateway is expected to report.
 */
async function assertFixtureRejected(manifest, identity, reason, currentVersionCode = 0) {
  const result = await verifyApkUpdate(identity.publicKey, manifest.signed, { currentVersionCode });
  assert.equal(
    result.ok,
    false,
    "test fixture must be rejected by the real verifier, got " + JSON.stringify(result),
  );
  assert.equal(result.reason, reason, "test fixture must be rejected for the expected reason");
}

/**
 * `GET /admin/updates` -> `live` exposes BOTH representations, and the amended
 * contract fixes their types:
 *   - `live.manifest` : the exact manifest text (byte-identity, like releases[].manifest)
 *   - `live.body`     : the parsed manifest object, or null when it does not parse
 *   - `live.versionCode` / `live.versionName` : flat, null when unparseable
 * Asserting each separately is what catches a re-serialisation: if the plane
 * rewrote the bytes, `manifest` would differ from what we sent.
 */
function assertLiveMatchesSent(live, rawText, label) {
  assert.equal(live.manifest, rawText, label + ": live.manifest must be the exact bytes sent");
  assert.deepEqual(live.body, JSON.parse(rawText), label + ": live.body must be the parsed manifest");
  assert.equal(live.manifestSha256, sha256hex(Buffer.from(rawText, "utf8")), label + ": manifestSha256");
}

// ---------------------------------------------------------------------------
// test seam: mounting UpdatesAdmin on a plain HTTP server
//
// The frozen contract is HTTP-level; the class is only the harness. The module
// is imported lazily so a missing/renamed export produces one clean failure per
// test instead of killing the whole file at load time.
// ---------------------------------------------------------------------------

let adminModulePromise = null;
function loadAdminModule() {
  if (!adminModulePromise) adminModulePromise = import("../src/update-admin.ts");
  return adminModulePromise;
}

async function loadUpdatesAdminCtor() {
  const mod = await loadAdminModule();
  const ctor = mod.UpdatesAdmin ?? mod.UpdateAdmin ?? mod.default;
  assert.equal(
    typeof ctor,
    "function",
    "contract: ../src/update-admin.ts must export the UpdatesAdmin class (exports seen: " +
      Object.keys(mod).join(", ") +
      ")",
  );
  return ctor;
}

const HANDLER_METHODS = ["handle", "handleRequest", "handleAdmin"];

function bindHandler(instance) {
  for (const name of HANDLER_METHODS) {
    if (typeof instance[name] === "function") return instance[name].bind(instance);
  }
  assert.fail(
    "test seam: UpdatesAdmin must expose a request handler (" + HANDLER_METHODS.join("/") + ")",
  );
}

/**
 * Mount an UpdatesAdmin on loopback and run `fn` against it.
 * options: { updatesDir, publicKey?, maxArtifactBytes?, db? }
 *   publicKey === null  -> construct with no verification key (unavailable)
 *   publicKey undefined -> the test release key (enabled)
 */
async function withAdmin(options, fn) {
  const Ctor = await loadUpdatesAdminCtor();
  const db = options.db ?? new GatewayDb(":memory:");
  // `undefined` means "use the key the app pins"; `null` and "" are the two
  // documented spellings for "cannot verify" (fail-closed).
  const publicKey =
    options.publicKey === undefined ? await releasePublicKeyB64() : options.publicKey;

  const instance = new Ctor({
    updatesDir: options.updatesDir,
    db,
    publicKey,
    adminToken: ADMIN_TOKEN,
    maxArtifactBytes: options.maxArtifactBytes,
  });
  const handler = bindHandler(instance);

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    Promise.resolve()
      .then(() => handler(req, res, url))
      .then((handled) => {
        if (handled === false && !res.writableEnded) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "fell-through" }));
        }
      })
      .catch((error) => {
        if (!res.writableEnded) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "harness-error", message: String(error && error.message) }));
        }
      });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn({ base: "http://127.0.0.1:" + port, port, admin: instance, db });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (!options.db) db.close();
  }
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

/** token: undefined -> admin token, null -> no Authorization header at all. */
function exchange(base, path, options = {}) {
  const isHttps = base.startsWith("https:");
  const doRequest = isHttps ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const headers = { ...(options.headers ?? {}) };
    if (options.token !== null) headers.Authorization = "Bearer " + (options.token ?? ADMIN_TOKEN);

    const bodyParts = options.body == null
      ? null
      : Array.isArray(options.body)
        ? options.body
        : [options.body];

    // HTTP-FRAMING TRAP (cost real debugging time — keep this note).
    // Node's http client only frames a body automatically for the methods it treats
    // as body-bearing (POST/PUT/PATCH...). DELETE is NOT one of them, so without an
    // explicit Content-Length its body bytes go out UNFRAMED straight after the
    // headers: the server answers the DELETE correctly, then parses the stray bytes
    // as the start of the NEXT request, fails, and Node closes the polluted
    // keep-alive connection with a bare 400 (no body) — which the client reads as
    // the response to the original request. So frame the body here, BEFORE the
    // request is constructed (mutating options.headers afterwards has no effect),
    // unless the caller deliberately chose the framing: the chunked-oversize case
    // sets Transfer-Encoding on purpose, and an explicit Content-Length is respected
    // so the "honest oversized Content-Length" case stays honest.
    if (bodyParts) {
      const framed = Object.keys(headers).some((name) => /^(content-length|transfer-encoding)$/i.test(name));
      if (!framed) {
        const total = bodyParts.reduce((sum, part) => sum + Buffer.byteLength(part), 0);
        headers["Content-Length"] = String(total);
      }
    }

    const req = doRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: options.method ?? "GET",
        headers,
        ...(isHttps ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            bytes,
            text: bytes.toString("utf8"),
            json: () => JSON.parse(bytes.toString("utf8")),
          });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (bodyParts) for (const part of bodyParts) req.write(part);
    req.end();
  });
}

function expectStatus(res, status, label) {
  assert.equal(res.status, status, label + ": expected " + status + ", got " + res.status + " body=" + res.text);
  return res;
}

function expectJson(res, status, label) {
  expectStatus(res, status, label);
  try {
    return JSON.parse(res.text);
  } catch {
    assert.fail(label + ": expected a JSON body, got: " + res.text);
  }
}

/** Contract: unified error body {"error":"<code>","message":"..."}. */
function expectError(res, status, code, label) {
  const body = expectJson(res, status, label);
  assert.equal(body.error, code, label + ': expected error "' + code + '", got ' + JSON.stringify(body));
  assert.equal(typeof body.message, "string", label + ': error body must carry a string "message"');
  assert.ok(body.message.length > 0, label + ": message must not be empty");
  return body;
}

function stageRaw(base, rawQuery, bytes, extraHeaders = {}) {
  return exchange(base, "/admin/updates/stage?" + rawQuery, {
    method: "POST",
    body: bytes,
    headers: extraHeaders,
  });
}

function activate(base, body, query = "") {
  return exchange(base, "/admin/updates/activate" + query, {
    method: "POST",
    body: Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8"),
  });
}

function removeArtifact(base, name) {
  return exchange(base, "/admin/updates/remove", {
    method: "POST",
    body: JSON.stringify({ artifact: name }),
    headers: { "Content-Type": "application/json" },
  });
}

function deactivate(base) {
  return exchange(base, "/admin/updates/deactivate", { method: "POST", body: Buffer.alloc(0) });
}

function getState(base, token) {
  return exchange(base, "/admin/updates", { token });
}

/** On-demand content identity lookup: GET /admin/updates/artifact?name=... */
function artifactInfo(base, rawQuery) {
  return exchange(base, "/admin/updates/artifact?" + rawQuery);
}

/** Every route on the management plane, for the auth / disabled cross-checks. */
const ADMIN_ENDPOINTS = [
  ["GET", "/admin/updates"],
  ["GET", "/admin/updates/artifact?name=x.apk"],
  ["POST", "/admin/updates/stage?artifact=x.apk"],
  ["POST", "/admin/updates/activate"],
  ["POST", "/admin/updates/deactivate"],
  ["POST", "/admin/updates/remove"],
];

// ===========================================================================
// 1. authentication & the disabled plane
// ===========================================================================

// Authentication is owned by the admin handler, which verifies the Bearer token
// before it ever delegates to UpdatesAdmin ("these routes never see an
// unauthenticated call"). A unit harness around UpdatesAdmin alone therefore
// cannot observe the 401 path — asserting it there would only test my own
// wrapper. The 401 requirements are exercised against the real request path in
// the full-stack section at the end of this file.

test("contract: an unconfigured updatesDir disables all five endpoints with 409 updates-disabled", async () => {
  await withAdmin({ updatesDir: "" }, async ({ base }) => {
    for (const [method, path] of ADMIN_ENDPOINTS) {
      const res = await exchange(base, path, { method, body: Buffer.alloc(0) });
      expectError(res, 409, "updates-disabled", method + " " + path + " with updatesDir=''");
    }
  });
});

// ===========================================================================
// 2. directory traversal / hostile artifact names
// ===========================================================================

test("contract: hostile artifact names are 400 invalid-artifact-name and never touch the outside decoy", async () => {
  const dir = tmpdirNew();
  const outside = tmpdirNew();
  try {
    const decoyPath = join(outside, "secret");
    const decoy = Buffer.from("DECOY-OUTSIDE-CONTENT", "utf8");
    writeFileSync(decoyPath, decoy);
    const decoyBefore = readFileSync(decoyPath);

    // Raw query fragments exactly as an attacker would send them.
    const hostile = [
      ["..%2fsecret", "encoded ../"],
      ["a/b", "literal separator"],
      ["%2e%2e", "encoded .."],
      ["..", "bare dot-dot"],
      ["..%2F..%2Fsecret", "double dot-dot"],
      ["%252e%252e", "double-encoded dot-dot"],
      ["..%5csecret", "encoded backslash"],
      ["C%3A%5CWindows%5Cwin.ini", "absolute windows path"],
      ["%2Fetc%2Fpasswd", "absolute posix path"],
      ["secret%00", "trailing NUL"],
      ["secret%00.apk", "embedded NUL"],
      ["a".repeat(200), "200-char name"],
      [".hidden", "leading dot"],
      ["manifest", "reserved name"],
      ["", "empty name"],
      ["-leading-dash.apk", "leading dash"],
      [".apk", "dot only"],
      ["a b.apk", "space"],
      ["a%2Fb.apk", "encoded separator"],
    ];

    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      for (const [name, label] of hostile) {
        const res = await stageRaw(base, "artifact=" + name, Buffer.from("PAYLOAD"));
        expectError(res, 400, "invalid-artifact-name", "stage artifact=" + label + " (" + name + ")");
        assert.notEqual(res.text.includes("DECOY-OUTSIDE"), true, "decoy content leaked for " + label);
      }
      // activate/remove must not accept a hostile name either.
      const removal = await removeArtifact(base, "../secret");
      assert.notEqual(removal.status, 200, "remove must not act on a traversal name");
    });

    assert.deepEqual(readFileSync(decoyPath), decoyBefore, "the outside decoy was modified");
    assert.equal(readFileSync(decoyPath).toString("utf8"), "DECOY-OUTSIDE-CONTENT", "decoy changed");
    assert.deepEqual(
      dirEntries(dir),
      [],
      "a rejected upload must leave nothing behind in updatesDir",
    );
    assert.deepEqual(dirEntries(outside), ["secret"], "no stray file may appear next to the update dir");
  } finally {
    cleanup(dir, outside);
  }
});

// ===========================================================================
// 3. size limits (maxArtifactBytes seam)
// ===========================================================================

test("contract: an honest oversized Content-Length is 413 artifact-too-large with no leftovers", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir, maxArtifactBytes: MAX_ARTIFACT_BYTES }, async ({ base }) => {
      const body = Buffer.alloc(MAX_ARTIFACT_BYTES + 1, 0x41);
      const res = await stageRaw(base, "artifact=big.apk", body, {
        "Content-Length": String(body.length),
        "Content-Type": "application/octet-stream",
      });
      expectError(res, 413, "artifact-too-large", "stage over maxArtifactBytes");
      assert.deepEqual(dirEntries(dir), [], "413 must leave no partial artifact and no temp file");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: an oversized chunked body (no Content-Length) is still 413 with no leftovers", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir, maxArtifactBytes: MAX_ARTIFACT_BYTES }, async ({ base }) => {
      // No Content-Length at all: the handler cannot trust a declared length and
      // must count the bytes it actually receives.
      const res = await stageRaw(
        base,
        "artifact=chunked.apk",
        [Buffer.alloc(600, 0x42), Buffer.alloc(600, 0x43)],
        { "Transfer-Encoding": "chunked", "Content-Type": "application/octet-stream" },
      );
      expectError(res, 413, "artifact-too-large", "chunked oversize stage");
      assert.deepEqual(dirEntries(dir), [], "chunked 413 must leave no partial artifact and no temp file");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a lying small Content-Length followed by more bytes never yields an oversized artifact", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir, maxArtifactBytes: MAX_ARTIFACT_BYTES }, async ({ port }) => {
      const payload = Buffer.alloc(MAX_ARTIFACT_BYTES * 4, 0x44);
      const head = Buffer.from(
        "POST /admin/updates/stage?artifact=liar.apk HTTP/1.1\r\n" +
          "Host: 127.0.0.1\r\n" +
          "Authorization: Bearer " + ADMIN_TOKEN + "\r\n" +
          "Content-Type: application/octet-stream\r\n" +
          "Content-Length: 8\r\n" +
          "Connection: close\r\n\r\n",
        "latin1",
      );
      const response = await new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1", () => {
          socket.write(head);
          socket.write(payload);
        });
        let data = Buffer.alloc(0);
        socket.on("data", (chunk) => {
          data = Buffer.concat([data, chunk]);
        });
        socket.on("end", () => resolve(data.toString("latin1")));
        socket.on("close", () => resolve(data.toString("latin1")));
        socket.on("error", reject);
        socket.setTimeout(5000, () => {
          socket.destroy();
          resolve(data.toString("latin1"));
        });
      });

      // Accepted/rejected status is a matter of HTTP framing here; the SAFETY
      // property is not, and it is what we assert: the plane must never retain
      // more bytes than maxArtifactBytes, and must never leave temp litter.
      await delay(200);
      const entries = dirEntries(dir);
      const litter = entries.filter((name) => /\.tmp|^tmp|\.part$|\.partial$|~$/i.test(name));
      assert.deepEqual(litter, [], "a lying Content-Length must not leave temp files: " + JSON.stringify(entries));
      for (const name of entries) {
        const info = readFileSync(join(dir, name));
        assert.equal(
          info.length <= MAX_ARTIFACT_BYTES,
          true,
          "no stored artifact may exceed maxArtifactBytes, but " + name + " is " + info.length + " bytes",
        );
      }
      assert.equal(response.includes("HTTP/1.1"), true, "the server produced an HTTP response");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a body exactly at maxArtifactBytes is accepted (the cap is inclusive)", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir, maxArtifactBytes: MAX_ARTIFACT_BYTES }, async ({ base }) => {
      const body = Buffer.alloc(MAX_ARTIFACT_BYTES, 0x45);
      const res = await stageRaw(base, "artifact=exact.apk", body);
      expectStatus(res, 200, "stage exactly at the cap");
      assert.deepEqual(readFileSync(join(dir, "exact.apk")), body, "stored bytes must be exact");
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 4. client abort mid-upload
// ===========================================================================

test("contract: a client abort mid-stage leaves no artifact and no temp residue", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir, maxArtifactBytes: 1024 * 1024 }, async ({ port }) => {
      await new Promise((resolve) => {
        const req = httpRequest({
          hostname: "127.0.0.1",
          port,
          path: "/admin/updates/stage?artifact=abort.apk",
          method: "POST",
          headers: {
            Authorization: "Bearer " + ADMIN_TOKEN,
            "Content-Type": "application/octet-stream",
            "Content-Length": String(64 * 1024),
          },
        });
        req.on("error", () => resolve());
        req.write(Buffer.alloc(4096, 0x46));
        setTimeout(() => {
          req.destroy();
          resolve();
        }, 60);
      });

      // Give the server a moment to observe the aborted stream and clean up.
      await delay(200);
      const entries = await waitFor(() => {
        const now = dirEntries(dir);
        return now.length === 0 ? "clean" : null;
      }, 1500);
      assert.equal(entries, "clean", "aborted upload left residue: " + JSON.stringify(dirEntries(dir)));
      assert.equal(existsSync(join(dir, "abort.apk")), false, "aborted upload must not create the artifact");
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 5. stage: idempotent / conflict / overwrite, byte identity
// ===========================================================================

test("contract: stage is idempotent on identical bytes, 409 artifact-exists on a different body", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const first = Buffer.from("PK\u0003\u0004 中文测试 🙂 payload", "utf8");

      const created = await stageRaw(base, "artifact=dsh.apk", first);
      const createdBody = expectJson(created, 200, "first stage");
      assert.equal(createdBody.artifact, "dsh.apk");
      assert.equal(createdBody.sha256, sha256hex(first));
      assert.equal(createdBody.sizeBytes, first.length);
      assert.equal(createdBody.alreadyPresent, false, "a fresh upload must not claim alreadyPresent");

      // Byte identity on disk, including the multi-byte characters.
      assert.deepEqual(readFileSync(join(dir, "dsh.apk")), first, "stored bytes must match the sent bytes");

      const again = await stageRaw(base, "artifact=dsh.apk", first);
      const againBody = expectJson(again, 200, "identical re-stage");
      assert.equal(againBody.alreadyPresent, true, "identical bytes must report alreadyPresent:true");
      assert.equal(againBody.sha256, sha256hex(first));
      assert.deepEqual(readFileSync(join(dir, "dsh.apk")), first);

      const different = Buffer.from("PK\u0003\u0004 different payload", "utf8");
      const conflict = await stageRaw(base, "artifact=dsh.apk", different);
      expectError(conflict, 409, "artifact-exists", "stage different bytes under the same name");
      assert.deepEqual(readFileSync(join(dir, "dsh.apk")), first, "a 409 must not overwrite");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: stage?overwrite=1 replaces the artifact and reports the new digest", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const first = Buffer.alloc(64, 0x47);
      const second = Buffer.from("replacement 内容", "utf8");
      expectStatus(await stageRaw(base, "artifact=ow.apk", first), 200, "initial stage");

      const overwritten = await stageRaw(base, "artifact=ow.apk&overwrite=1", second);
      const body = expectJson(overwritten, 200, "overwrite stage");
      assert.equal(body.artifact, "ow.apk");
      assert.equal(body.sha256, sha256hex(second), "overwrite must report the new digest");
      assert.equal(body.sizeBytes, second.length);
      assert.equal(typeof body.alreadyPresent, "boolean");
      assert.deepEqual(readFileSync(join(dir, "ow.apk")), second, "overwrite must replace the bytes exactly");
      assert.deepEqual(dirEntries(dir), ["ow.apk"], "overwrite must not leave temp files");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: an empty stage body is 400 empty-body and creates nothing", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const res = await stageRaw(base, "artifact=empty.apk", Buffer.alloc(0));
      expectError(res, 400, "empty-body", "stage with an empty body");
      assert.deepEqual(dirEntries(dir), [], "an empty body must not create a file");
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 6. activate: structure, byte identity, public byte identity
// ===========================================================================

test("contract: activate stores the manifest byte-for-byte and reports the documented shape", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 apk bytes 中文", "utf8");
      expectStatus(await stageRaw(base, "artifact=dsh-9.apk", apk), 200, "stage for activate");

      const manifest = await buildManifest({
        identity,
        artifact: "dsh-9.apk",
        artifactBytes: apk,
        versionCode: 9,
      });
      await assertFixtureValid(manifest, identity);
      // Odd whitespace on purpose: any re-serialisation destroys the signed bytes.
      const rawText = "  " + manifest.text + "\n";
      const rawBytes = Buffer.from(rawText, "utf8");

      const activated = await activate(base, rawBytes);
      const body = expectJson(activated, 200, "activate");
      assert.equal(body.ok, true);
      assert.equal(body.versionCode, 9);
      assert.equal(body.versionName, "0.0.9");
      assert.equal(body.artifact, "dsh-9.apk");
      assert.equal(body.sha256, sha256hex(apk));
      assert.equal(body.sizeBytes, apk.length);
      assert.equal(body.manifestSha256, sha256hex(rawBytes));
      assert.equal(body.fileUrl, "/v1/updates/apk/dsh-9.apk");
      assert.equal(typeof body.expiresAt, "number");
      assert.ok(
        body.previousVersionCode === 0 || body.previousVersionCode === null,
        "with nothing live, previousVersionCode must be 0 or null, got " + JSON.stringify(body.previousVersionCode),
      );

      // BYTE IDENTITY: this is the property that keeps device verification working.
      const stored = readFileSync(join(dir, "manifest"));
      assert.deepEqual(stored, rawBytes, "the manifest on disk must be the exact bytes we sent");
      assert.equal(stored.toString("utf8"), rawText, "no re-serialisation is permitted");

      const state = expectJson(await getState(base), 200, "GET after activate");
      assertLiveMatchesSent(state.live, rawText, "after activate");
      assert.equal(state.live.verification.ok, true, "a manifest we just verified must report ok");
      assert.equal(state.live.versionCode, 9, "live.versionCode must be the activated build number");
      assert.equal(state.live.versionName, "0.0.9");
      assert.equal(state.live.sizeBytes, rawBytes.length, "live.sizeBytes describes the manifest file");
      assert.equal(typeof state.live.mtime, "number");
      assert.equal(state.live.artifact.name, "dsh-9.apk");
      assert.equal(state.live.artifact.present, true);
      assert.equal(state.live.artifact.sizeMatches, true);

      const release = state.releases.find((entry) => entry.versionCode === 9);
      assert.ok(release, "the activation must be recorded as a release");
      assert.equal(release.artifact, "dsh-9.apk");
      assert.equal(release.sha256, sha256hex(apk));
      assert.equal(release.sizeBytes, apk.length);
      assert.equal(release.manifestSha256, sha256hex(rawBytes));
      assert.equal(release.fileUrl, "/v1/updates/apk/dsh-9.apk");
      assert.equal(release.deactivatedAt, null);
      assert.equal(typeof release.activatedAt, "number");
      assert.equal(typeof release.expiresAt, "number");
      assert.equal(typeof release.actor, "string");
      assert.equal(release.manifest, rawText, "releases[].manifest must be the original text, not re-encoded JSON");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: GET /admin/updates reports the documented top-level shape and a real key fingerprint", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const body = expectJson(await getState(base), 200, "GET /admin/updates");
      assert.equal(body.updatesDir, dir);
      assert.equal(body.enabled, true);
      assert.equal(body.live, null);
      assert.deepEqual(body.artifacts, []);
      assert.deepEqual(body.releases, []);
      assert.equal(body.policy.verification, "enabled");
      assert.match(body.policy.publicKeyFingerprint, /^[0-9a-f]{64}$/, "fingerprint must be sha256 hex");

      const raw = (await releaseKey()).publicKey;
      const candidateRaw = sha256hex(Buffer.from(raw));
      const candidateB64 = sha256hex(Buffer.from(b64urlEncode(raw), "utf8"));
      assert.equal(
        body.policy.publicKeyFingerprint,
        candidateRaw,
        "contract says the fingerprint is <sha256 hex> of the pinned update key; " +
          "observed=" + body.policy.publicKeyFingerprint +
          " sha256(raw)=" + candidateRaw +
          " sha256(b64url)=" + candidateB64,
      );
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: the fingerprint tracks the configured key (not a constant)", async () => {
  const dirA = tmpdirNew();
  const dirB = tmpdirNew();
  try {
    const a = (await withAdmin({ updatesDir: dirA }, (ctx) =>
      getState(ctx.base).then((res) => res.json()),
    ));
    const other = await otherKey();
    const b = await withAdmin({ updatesDir: dirB, publicKey: b64urlEncode(other.publicKey) }, (ctx) =>
      getState(ctx.base).then((res) => res.json()),
    );
    assert.notEqual(
      a.policy.publicKeyFingerprint,
      b.policy.publicKeyFingerprint,
      "two different update keys must not share a fingerprint",
    );
  } finally {
    cleanup(dirA, dirB);
  }
});

test("contract: /admin/updates is read-only — a non-GET/HEAD method is 405 and writes nothing", async () => {
  // docs/shared/protocol.md §15.4.5 lists `method-not-allowed | 405`. The point of the
  // assertion is not just the status: a method that *looks* like a write must not
  // become one, so the directory is compared before and after.
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      // A baseline file makes "nothing was written" a meaningful comparison.
      const baseline = Buffer.from("PK\u0003\u0004 untouched", "utf8");
      expectStatus(await stageRaw(base, "artifact=keep.apk", baseline), 200, "stage baseline");
      const before = dirEntries(dir);
      const beforeBytes = readFileSync(join(dir, "keep.apk"));

      // Every non-GET/HEAD method carries a body, so the "a body-bearing write
      // attempt must not become a write" path is covered for all of them. (The
      // helper frames the body explicitly — see the HTTP-framing note in
      // exchange(); an unframed DELETE body would poison the keep-alive connection
      // and produce a bare 400 that has nothing to do with this endpoint.)
      for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
        const res = await exchange(base, "/admin/updates", { method, body: Buffer.from('{"artifact":"evil.apk"}') });
        expectError(res, 405, "method-not-allowed", method + " /admin/updates");
      }

      assert.deepEqual(dirEntries(dir), before, "a rejected method must not change the directory");
      assert.deepEqual(readFileSync(join(dir, "keep.apk")), beforeBytes, "a rejected method must not rewrite files");

      // The read itself still works, so the 405 is about the method only.
      expectStatus(await exchange(base, "/admin/updates"), 200, "GET /admin/updates still works");
      expectStatus(await exchange(base, "/admin/updates", { method: "HEAD" }), 200, "HEAD /admin/updates still works");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a manifest larger than 64 KiB is 400 manifest-too-large", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const big = Buffer.alloc(64 * 1024 + 1, 0x7b); // 64 KiB + 1
      const res = await activate(base, big);
      expectError(res, 400, "manifest-too-large", "activate with an oversized manifest");
      assert.equal(existsSync(join(dir, "manifest")), false, "a rejected manifest must not be written");
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 7. activate: structure rejects (400 manifest-invalid)
// ===========================================================================

test("contract: structurally invalid manifests are 400 manifest-invalid and never published", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 body", "utf8");
      expectStatus(await stageRaw(base, "artifact=s.apk", apk), 200, "stage for structural cases");

      const cases = [];

      // Not JSON at all.
      cases.push(["not json", "this is not json at all"]);
      cases.push(["json array", "[]"]);
      cases.push(["json null", "null"]);

      // Extra field: signature still valid over the canonical body, but the shape is wrong.
      const withExtra = await buildManifest({
        identity,
        artifact: "s.apk",
        artifactBytes: apk,
        versionCode: 100,
        extra: { unexpected: "field" },
      });
      cases.push(["extra field", withExtra.text]);

      // fileUrl must be a single-segment path relative to the gateway origin.
      const deepUrl = await buildManifest({
        identity,
        artifact: "s.apk",
        artifactBytes: apk,
        versionCode: 101,
        fileUrlOverride: "/v1/updates/apk/nested/s.apk",
      });
      await assertFixtureValid(deepUrl, identity);
      cases.push(["fileUrl with a nested path", deepUrl.text]);

      const traversalUrl = await buildManifest({
        identity,
        artifact: "s.apk",
        artifactBytes: apk,
        versionCode: 102,
        fileUrlOverride: "/v1/updates/apk/..%2fsecret",
      });
      await assertFixtureValid(traversalUrl, identity);
      cases.push(["fileUrl traversal", traversalUrl.text]);

      for (const [label, text] of cases) {
        const res = await activate(base, text);
        expectError(res, 400, "manifest-invalid", "activate with " + label);
      }
      assert.equal(existsSync(join(dir, "manifest")), false, "no rejected manifest may be published");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a manifest whose format discriminator is wrong is 400 manifest-invalid, not an undocumented 409", async () => {
  // The frozen contract enumerates activate's 409 codes exhaustively
  // (artifact-missing / artifact-mismatch / signature / expired / not-yet-valid /
  // not-newer / verification-unavailable) and puts structural problems in 400
  // manifest-invalid. A manifest whose `v`/`kind` discriminator does not match the
  // frozen format tag is a structural problem: it is not a JSON syntax error, an
  // unexpected field, or a bad fileUrl, but it is exactly the same class of
  // "this is not a manifest we understand". It must not surface as a 409 code the
  // contract does not define.
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 discriminator", "utf8");
      expectStatus(await stageRaw(base, "artifact=disc.apk", apk), 200, "stage");

      const variants = [];
      const wrongV = await buildManifest({
        identity,
        artifact: "disc.apk",
        artifactBytes: apk,
        versionCode: 110,
      });
      wrongV.signed.v = "dshmobile/update-apk/v2";
      variants.push(["unknown v tag", JSON.stringify(wrongV.signed)]);

      const wrongKind = await buildManifest({
        identity,
        artifact: "disc.apk",
        artifactBytes: apk,
        versionCode: 111,
      });
      wrongKind.signed.kind = "not-an-apk-update";
      variants.push(["unknown kind tag", JSON.stringify(wrongKind.signed)]);

      for (const [label, text] of variants) {
        const res = await activate(base, text);
        expectError(res, 400, "manifest-invalid", "activate with an " + label);
      }
      assert.equal(existsSync(join(dir, "manifest")), false, "no rejected manifest may be published");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a zero-byte body is 400 empty-body on every POST endpoint (amended contract)", async () => {
  // CONTRACT AMENDMENT (task-5 revision, agreed with the Lead): `empty-body` is a
  // single condition — "you sent nothing" — shared by stage / activate / remove,
  // rather than one code per endpoint. Asserting all three keeps that sharing
  // honest; if any endpoint drifts back to its own code this fails.
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const stage = await stageRaw(base, "artifact=empty.apk", Buffer.alloc(0));
      expectError(stage, 400, "empty-body", "stage with an empty body");

      const act = await activate(base, Buffer.alloc(0));
      expectError(act, 400, "empty-body", "activate with an empty body");

      const rem = await exchange(base, "/admin/updates/remove", {
        method: "POST",
        body: Buffer.alloc(0),
      });
      expectError(rem, 400, "empty-body", "remove with an empty body");

      assert.deepEqual(dirEntries(dir), [], "a zero-byte body must never create or publish anything");
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 8. activate: artifact presence & consistency (409)
// ===========================================================================

test("contract: activate against a missing artifact is 409 artifact-missing", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 ghost", "utf8");
      const manifest = await buildManifest({
        identity,
        artifact: "ghost.apk",
        artifactBytes: apk,
        versionCode: 10,
      });
      await assertFixtureValid(manifest, identity);

      const res = await activate(base, manifest.text);
      expectError(res, 409, "artifact-missing", "activate a manifest whose artifact was never staged");
      assert.equal(existsSync(join(dir, "manifest")), false, "a rejected manifest must not be published");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a post-signing APK mutation is 409 artifact-mismatch (sha256)", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 original bytes", "utf8");
      expectStatus(await stageRaw(base, "artifact=t.apk", apk), 200, "stage original");
      const manifest = await buildManifest({
        identity,
        artifact: "t.apk",
        artifactBytes: apk,
        versionCode: 11,
      });
      await assertFixtureValid(manifest, identity);

      // Flip exactly one byte on disk AFTER the manifest was signed.
      const tampered = Buffer.from(apk);
      tampered[4] = tampered[4] ^ 0x01;
      writeFileSync(join(dir, "t.apk"), tampered);

      const res = await activate(base, manifest.text);
      expectError(res, 409, "artifact-mismatch", "activate after a one-byte APK mutation");
      assert.equal(existsSync(join(dir, "manifest")), false, "a mismatch must not publish");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a wrong sizeBytes is 409 artifact-mismatch", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 size check", "utf8");
      expectStatus(await stageRaw(base, "artifact=z.apk", apk), 200, "stage");
      const manifest = await buildManifest({
        identity,
        artifact: "z.apk",
        artifactBytes: apk,
        versionCode: 12,
        sizeBytesOverride: apk.length + 1,
      });
      await assertFixtureValid(manifest, identity);

      const res = await activate(base, manifest.text);
      expectError(res, 409, "artifact-mismatch", "activate with a sizeBytes lie");
      assert.equal(existsSync(join(dir, "manifest")), false);
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 9. activate: signature & time window (409), real verifyApkUpdate
// ===========================================================================

test("contract: a tampered signature is 409 signature", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 sig", "utf8");
      expectStatus(await stageRaw(base, "artifact=sig.apk", apk), 200, "stage");
      const manifest = await buildManifest({
        identity,
        artifact: "sig.apk",
        artifactBytes: apk,
        versionCode: 13,
      });
      await assertFixtureValid(manifest, identity);

      const sig = manifest.signed.sig.sig;
      const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
      const tampered = JSON.stringify({ ...manifest.signed, sig: { alg: "Ed25519", sig: flipped } });

      const res = await activate(base, tampered);
      expectError(res, 409, "signature", "activate with a flipped signature byte");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a manifest signed by a different key is 409 signature", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const impostor = await otherKey();
      const apk = Buffer.from("PK\u0003\u0004 impostor", "utf8");
      expectStatus(await stageRaw(base, "artifact=imp.apk", apk), 200, "stage");

      const manifest = await buildManifest({
        identity: impostor,
        artifact: "imp.apk",
        artifactBytes: apk,
        versionCode: 14,
      });
      // Genuinely valid under the impostor key...
      await assertFixtureValid(manifest, impostor);
      // ...and must be rejected under the pinned release key.
      const check = await verifyApkUpdate((await releaseKey()).publicKey, manifest.signed, {
        currentVersionCode: 0,
      });
      assert.equal(check.ok, false, "fixture must not verify under the release key");
      assert.equal(check.reason, "signature");

      const res = await activate(base, manifest.text);
      expectError(res, 409, "signature", "activate with a foreign signing key");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: an expired manifest is 409 expired", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 expired", "utf8");
      expectStatus(await stageRaw(base, "artifact=exp.apk", apk), 200, "stage");
      const now = Date.now();
      const manifest = await buildManifest({
        identity,
        artifact: "exp.apk",
        artifactBytes: apk,
        versionCode: 15,
        issuedAt: now - 7_200_000,
        expiresAt: now - 60_000,
      });
      // Still a correctly signed manifest; only the window has passed.
      await assertFixtureRejected(manifest, identity, "expired");

      const res = await activate(base, manifest.text);
      expectError(res, 409, "expired", "activate an expired manifest");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a manifest issued far in the future is 409 not-yet-valid", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 future", "utf8");
      expectStatus(await stageRaw(base, "artifact=fut.apk", apk), 200, "stage");
      const now = Date.now();
      const manifest = await buildManifest({
        identity,
        artifact: "fut.apk",
        artifactBytes: apk,
        versionCode: 16,
        issuedAt: now + 30 * 60 * 1000,
        expiresAt: now + 60 * 60 * 1000,
      });
      // Correctly signed and inside its window's shape, but not valid YET.
      await assertFixtureRejected(manifest, identity, "not-yet-valid");

      const res = await activate(base, manifest.text);
      expectError(res, 409, "not-yet-valid", "activate a manifest issued 30 minutes in the future");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: without a usable verification key the plane says verification-unavailable", async () => {
  // Both documented spellings must fail closed. `null` is the one that used to
  // silently fall back to the pinned release key (`null ?? DEFAULT`), so it is
  // asserted explicitly rather than folded into the empty-string case.
  for (const [label, publicKey] of [["null", null], ["empty string", ""]]) {
    const dir = tmpdirNew();
    try {
      await withAdmin({ updatesDir: dir, publicKey }, async ({ base }) => {
        const state = expectJson(await getState(base), 200, "GET with publicKey=" + label);
        assert.equal(state.policy.verification, "unavailable", "publicKey=" + label + " must not verify");
        assert.ok(
          state.policy.publicKeyFingerprint === null || state.policy.publicKeyFingerprint === "",
          "publicKey=" + label + ": no key means no fingerprint, got " +
            JSON.stringify(state.policy.publicKeyFingerprint),
        );

        const identity = await releaseKey();
        const apk = Buffer.from("PK\u0003\u0004 nokey", "utf8");
        expectStatus(await stageRaw(base, "artifact=nokey.apk", apk), 200, "stage");

        // A perfectly valid manifest must still be refused: the gateway cannot
        // check it, and shipping unchecked bytes to phones is the failure mode.
        const manifest = await buildManifest({
          identity,
          artifact: "nokey.apk",
          artifactBytes: apk,
          versionCode: 17,
        });
        await assertFixtureValid(manifest, identity);

        const res = await activate(base, manifest.text);
        expectError(res, 409, "verification-unavailable", "activate with publicKey=" + label);
        assert.equal(existsSync(join(dir, "manifest")), false, "must not publish unverifiable bytes");
      });
    } finally {
      cleanup(dir);
    }
  }
});

test("contract: a hand-written manifest that does not parse is reported, not hidden", async () => {
  // This is why `live.versionCode` / `live.versionName` exist as flat fields:
  // `live.body` is null when the manifest is unparseable, and a consumer that had
  // to reach through `body` would need `?.` on every read.
  const dir = tmpdirNew();
  try {
    const broken = "{ this is not json at all";
    writeFileSync(join(dir, "manifest"), broken, "utf8");

    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const state = expectJson(await getState(base), 200, "GET with a broken manifest");
      assert.ok(state.live, "a broken manifest file must still be reported as live");
      assert.equal(state.live.manifest, broken, "live.manifest must be the exact bytes, even when unparseable");
      assert.equal(state.live.manifestSha256, sha256hex(Buffer.from(broken, "utf8")));
      assert.equal(state.live.body, null, "an unparseable manifest has no parsed body");
      assert.equal(state.live.versionCode, null, "the flat versionCode must be null, not undefined");
      assert.equal(state.live.versionName, null);
      assert.equal(state.live.verification.ok, false, "a broken manifest must not verify");
      assert.equal(state.live.verification.reason, "malformed");
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 10. version policy
// ===========================================================================

test("contract: a lower versionCode is 409 not-newer, and allowDowngrade=1 honours the explicit override", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 vc", "utf8");
      expectStatus(await stageRaw(base, "artifact=vc.apk", apk), 200, "stage");

      const v4 = await buildManifest({ identity, artifact: "vc.apk", artifactBytes: apk, versionCode: 4 });
      await assertFixtureValid(v4, identity);
      const activated4 = expectJson(await activate(base, v4.text), 200, "activate vc4");
      assert.equal(activated4.versionCode, 4);

      const v3 = await buildManifest({ identity, artifact: "vc.apk", artifactBytes: apk, versionCode: 3 });
      await assertFixtureValid(v3, identity);

      const refused = await activate(base, v3.text);
      expectError(refused, 409, "not-newer", "activate vc3 while vc4 is live");

      const downgraded = expectJson(await activate(base, v3.text, "?allowDowngrade=1"), 200, "downgrade to vc3");
      assert.equal(downgraded.versionCode, 3);
      assert.equal(downgraded.previousVersionCode, 4, "previousVersionCode must report the replaced release");

      const state = expectJson(await getState(base), 200, "GET after downgrade");
      assert.equal(state.live.versionCode, 3, "live must now be vc3");
      assertLiveMatchesSent(state.live, v3.text, "after downgrade");
      assert.equal(state.live.verification.ok, true);

      // Equal versionCode is also not strictly newer.
      const v3b = await buildManifest({
        identity,
        artifact: "vc.apk",
        artifactBytes: apk,
        versionCode: 3,
        notes: "same version, different notes",
      });
      await assertFixtureValid(v3b, identity);
      expectError(await activate(base, v3b.text), 409, "not-newer", "re-activate the same versionCode");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: with no live release, any valid versionCode activates (including a low one)", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 free", "utf8");
      expectStatus(await stageRaw(base, "artifact=free.apk", apk), 200, "stage");

      const v9 = await buildManifest({ identity, artifact: "free.apk", artifactBytes: apk, versionCode: 9 });
      expectStatus(await activate(base, v9.text), 200, "activate vc9");
      expectStatus(await deactivate(base), 200, "deactivate");

      const v1 = await buildManifest({ identity, artifact: "free.apk", artifactBytes: apk, versionCode: 1 });
      await assertFixtureValid(v1, identity);
      const res = expectJson(await activate(base, v1.text), 200, "activate vc1 with no live release");
      assert.equal(res.versionCode, 1);
      assert.ok(
        res.previousVersionCode === 0 || res.previousVersionCode === null,
        "nothing was live, so nothing was replaced, got " + JSON.stringify(res.previousVersionCode),
      );
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: versionCode 0 is structurally legal but can never become an update (409 not-newer)", async () => {
  // docs/shared/protocol.md §15.4.3: structure requires only a NON-NEGATIVE integer, so 0
  // is structurally valid — and still always `not-newer`, because no phone is older
  // than 0 and the rule is strictly-greater. `allowDowngrade=1` only lowers the
  // comparison base to 0, so it cannot rescue it either.
  //
  // This test exists to keep two different verdicts apart:
  //   structurally illegal (negative / non-integer) -> 400 manifest-invalid
  //   structurally legal but never an update (0)    -> 409 not-newer
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 vc-zero", "utf8");
      expectStatus(await stageRaw(base, "artifact=zero.apk", apk), 200, "stage");

      const v0 = await buildManifest({ identity, artifact: "zero.apk", artifactBytes: apk, versionCode: 0 });
      // Proof that 0 is structurally legal: the REAL verifier rejects it for the
      // version reason, never for `malformed`.
      await assertFixtureRejected(v0, identity, "not-newer");

      // 1) nothing live, no override.
      expectError(await activate(base, v0.text), 409, "not-newer", "vc0 with nothing live");
      assert.equal(existsSync(join(dir, "manifest")), false, "a refused vc0 must not be published");

      // 2) nothing live, explicit downgrade override — still not an update.
      expectError(
        await activate(base, v0.text, "?allowDowngrade=1"),
        409,
        "not-newer",
        "vc0 with allowDowngrade=1 and nothing live",
      );
      assert.equal(existsSync(join(dir, "manifest")), false, "a refused vc0 must not be published");

      // 3) and 4) the same two cases against a live vc4.
      const v4 = await buildManifest({ identity, artifact: "zero.apk", artifactBytes: apk, versionCode: 4 });
      await assertFixtureValid(v4, identity);
      expectStatus(await activate(base, v4.text), 200, "activate vc4");
      const liveText = readFileSync(join(dir, "manifest"), "utf8");

      expectError(await activate(base, v0.text), 409, "not-newer", "vc0 against a live vc4");
      expectError(
        await activate(base, v0.text, "?allowDowngrade=1"),
        409,
        "not-newer",
        "vc0 with allowDowngrade=1 against a live vc4",
      );

      assert.equal(readFileSync(join(dir, "manifest"), "utf8"), liveText, "the live manifest must be untouched");
      assert.equal(existsSync(join(dir, "zero.apk")), true, "the artifact itself must not be removed");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a negative or non-integer versionCode is 400 manifest-invalid (structure, not version)", async () => {
  // The companion to the vc0 case: truly invalid version numbers are a STRUCTURE
  // failure (400), never a 409 `not-newer`.
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 neg", "utf8");
      expectStatus(await stageRaw(base, "artifact=neg.apk", apk), 200, "stage");

      const cases = [
        ["negative", -1],
        ["float", 1.5],
        ["unsafe integer", Number.MAX_SAFE_INTEGER + 2],
        ["string", "4"],
        ["missing", undefined],
      ];
      for (const [label, versionCode] of cases) {
        const manifest = await buildManifest({
          identity,
          artifact: "neg.apk",
          artifactBytes: apk,
          versionCode: 4,
        });
        if (versionCode === undefined) delete manifest.signed.versionCode;
        else manifest.signed.versionCode = versionCode;
        const res = await activate(base, JSON.stringify(manifest.signed));
        expectError(res, 400, "manifest-invalid", "activate with a " + label + " versionCode");
      }
      assert.equal(existsSync(join(dir, "manifest")), false, "no rejected manifest may be published");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a rejected activation does not clobber the currently live manifest", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 live-safe", "utf8");
      expectStatus(await stageRaw(base, "artifact=safe.apk", apk), 200, "stage");

      const good = await buildManifest({ identity, artifact: "safe.apk", artifactBytes: apk, versionCode: 20 });
      expectStatus(await activate(base, good.text), 200, "activate good");

      const older = await buildManifest({ identity, artifact: "safe.apk", artifactBytes: apk, versionCode: 19 });
      expectError(await activate(base, older.text), 409, "not-newer", "refused downgrade");

      assert.equal(readFileSync(join(dir, "manifest"), "utf8"), good.text, "the live manifest must be untouched");
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 11. deactivate
// ===========================================================================

test("contract: deactivate removes the published manifest, is recorded, and is idempotent", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 deact", "utf8");
      expectStatus(await stageRaw(base, "artifact=deact.apk", apk), 200, "stage");
      const manifest = await buildManifest({
        identity,
        artifact: "deact.apk",
        artifactBytes: apk,
        versionCode: 30,
      });
      expectStatus(await activate(base, manifest.text), 200, "activate");

      const first = expectJson(await deactivate(base), 200, "deactivate");
      assert.equal(first.ok, true);
      assert.equal(first.removed, true, "the manifest existed, so removed must be true");
      assert.equal(first.previousVersionCode, 30);
      assert.equal(existsSync(join(dir, "manifest")), false, "deactivate must delete the published manifest");

      const state = expectJson(await getState(base), 200, "GET after deactivate");
      assert.equal(state.live, null, "live must be null once deactivated");
      const release = state.releases.find((entry) => entry.versionCode === 30);
      assert.ok(release, "the release row must survive deactivation");
      assert.notEqual(release.deactivatedAt, null, "deactivatedAt must be set");
      assert.equal(typeof release.deactivatedAt, "number");

      const second = expectJson(await deactivate(base), 200, "idempotent deactivate");
      assert.equal(second.ok, true);
      assert.equal(second.removed, false, "nothing left to remove");
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 12. remove
// ===========================================================================

test("contract: remove refuses a live artifact, then succeeds after deactivation; unknown is 404", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 removable", "utf8");
      expectStatus(await stageRaw(base, "artifact=rm.apk", apk), 200, "stage");
      const manifest = await buildManifest({
        identity,
        artifact: "rm.apk",
        artifactBytes: apk,
        versionCode: 40,
      });
      expectStatus(await activate(base, manifest.text), 200, "activate");

      expectError(await removeArtifact(base, "rm.apk"), 409, "artifact-live", "remove the live artifact");
      assert.equal(existsSync(join(dir, "rm.apk")), true, "a refused remove must not delete the file");

      expectStatus(await deactivate(base), 200, "deactivate");

      const removed = expectJson(await removeArtifact(base, "rm.apk"), 200, "remove after deactivate");
      assert.equal(removed.ok, true);
      assert.equal(removed.artifact, "rm.apk");
      assert.equal(removed.sizeBytes, apk.length);
      assert.equal(existsSync(join(dir, "rm.apk")), false, "remove must delete the file");

      expectError(await removeArtifact(base, "never-existed.apk"), 404, "artifact-not-found", "remove unknown");
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 12b. GET /admin/updates/artifact — on-demand content identity
//
// Publishing preflight: "do you already have these exact bytes?" so an operator
// does not re-upload ~90 MB. The digest must be computed from the file on demand —
// a cached or size-derived answer would happily report a different build as
// "already present".
// ===========================================================================

test("contract: the artifact lookup reports exact content identity and tracks isLive", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const first = Buffer.from("PK\u0003\u0004 preflight 中文", "utf8");
      expectStatus(await stageRaw(base, "artifact=pre.apk", first), 200, "stage");

      const before = expectJson(await artifactInfo(base, "name=pre.apk"), 200, "lookup before activate");
      assert.equal(before.name, "pre.apk");
      assert.equal(before.sizeBytes, first.length);
      assert.equal(before.sha256, sha256hex(first), "sha256 must be the real content digest");
      assert.equal(typeof before.mtime, "number");
      assert.equal(before.isLive, false, "nothing is live yet");

      const manifest = await buildManifest({
        identity,
        artifact: "pre.apk",
        artifactBytes: first,
        versionCode: 200,
      });
      expectStatus(await activate(base, manifest.text), 200, "activate");

      const after = expectJson(await artifactInfo(base, "name=pre.apk"), 200, "lookup after activate");
      assert.equal(after.isLive, true, "the artifact named by the live manifest must be flagged");
      assert.equal(after.sha256, sha256hex(first), "activating must not change the content digest");

      // Replace the bytes: the digest MUST follow. A cached value, or one derived
      // from the (unchanged) size, would still report the old digest here.
      const second = Buffer.from("PK\u0003\u0004 replaced bytes entirely", "utf8");
      expectStatus(await stageRaw(base, "artifact=pre.apk&overwrite=1", second), 200, "overwrite");
      const replaced = expectJson(await artifactInfo(base, "name=pre.apk"), 200, "lookup after overwrite");
      assert.equal(replaced.sha256, sha256hex(second), "sha256 must follow the replaced bytes");
      assert.notEqual(replaced.sha256, before.sha256, "a cached digest would not have changed");
      assert.equal(replaced.sizeBytes, second.length);
      assert.equal(replaced.isLive, true, "the live manifest still names this artifact");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: the artifact lookup distinguishes equal-sized files by content, not size", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const a = Buffer.alloc(64, 0x61);
      const b = Buffer.alloc(64, 0x62);
      assert.equal(a.length, b.length, "the fixture must be same-sized to be meaningful");
      expectStatus(await stageRaw(base, "artifact=size-a.apk", a), 200, "stage a");
      expectStatus(await stageRaw(base, "artifact=size-b.apk", b), 200, "stage b");

      const infoA = expectJson(await artifactInfo(base, "name=size-a.apk"), 200, "lookup a");
      const infoB = expectJson(await artifactInfo(base, "name=size-b.apk"), 200, "lookup b");
      assert.equal(infoA.sizeBytes, infoB.sizeBytes, "the two published files really are the same size");
      assert.notEqual(infoA.sha256, infoB.sha256, "equal size must never imply equal content");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: the artifact lookup rejects hostile names, 404s unknown ones, and refuses non-GET", async () => {
  const dir = tmpdirNew();
  const outside = tmpdirNew();
  try {
    writeFileSync(join(outside, "secret"), "DECOY-OUTSIDE-CONTENT");
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const hostile = [
        "..%2fsecret",
        "a/b",
        "%2e%2e",
        "..",
        ".hidden",
        "manifest",
        "a".repeat(200),
        "",
        "a b.apk",
        "-dash.apk",
        "%2Fetc%2Fpasswd",
      ];
      for (const raw of hostile) {
        const res = await artifactInfo(base, "name=" + raw);
        expectError(res, 400, "invalid-artifact-name", "artifact lookup for " + JSON.stringify(raw));
        assert.equal(res.text.includes("DECOY-OUTSIDE"), false, "must never read outside updatesDir");
      }

      // A missing `name` parameter is a bad name, not a server error.
      expectError(await exchange(base, "/admin/updates/artifact"), 400, "invalid-artifact-name", "no name param");

      expectError(await artifactInfo(base, "name=absent.apk"), 404, "artifact-not-found", "unknown artifact");

      // A directory squatting a valid-looking name is not a published artifact.
      mkdirSync(join(dir, "squat.apk"));
      expectError(await artifactInfo(base, "name=squat.apk"), 404, "artifact-not-found", "directory squatter");

      // Read-only endpoint: anything but GET is a method error.
      for (const method of ["POST", "DELETE", "PUT"]) {
        expectError(
          await exchange(base, "/admin/updates/artifact?name=absent.apk", { method, body: Buffer.alloc(0) }),
          405,
          "method-not-allowed",
          method + " to the artifact lookup",
        );
      }
    });
    assert.equal(
      readFileSync(join(outside, "secret"), "utf8"),
      "DECOY-OUTSIDE-CONTENT",
      "the outside decoy must be untouched",
    );
  } finally {
    cleanup(dir, outside);
  }
});

// ===========================================================================
// 13. on-disk reconciliation ("scp era" files and hand-written manifests)
// ===========================================================================

test("contract: files dropped into updatesDir by hand are reconciled into artifacts[]", async () => {
  const dir = tmpdirNew();
  try {
    const dropped = Buffer.from("PK\u0003\u0004 dropped by scp", "utf8");
    writeFileSync(join(dir, "manual-1.apk"), dropped);
    // A name the public route can never serve must not be advertised as servable.
    writeFileSync(join(dir, "weird name.apk"), Buffer.from("nope", "utf8"));
    mkdirSync(join(dir, "nested.apk"));

    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const state = expectJson(await getState(base), 200, "GET with hand-dropped files");
      const byName = new Map(state.artifacts.map((entry) => [entry.name, entry]));

      const manual = byName.get("manual-1.apk");
      assert.ok(manual, "a manually dropped APK must appear in artifacts[], saw " + JSON.stringify(state.artifacts));
      assert.equal(manual.sizeBytes, dropped.length);
      assert.equal(typeof manual.mtime, "number");
      assert.equal(manual.servable, true, "a valid dropped APK must be servable");
      assert.equal(manual.isLive, false, "nothing is live yet");

      assert.equal(
        byName.has("manifest"),
        false,
        "the reserved `manifest` file is not an artifact and must not be listed",
      );
      const weird = byName.get("weird name.apk");
      if (weird) {
        assert.equal(weird.servable, false, "a name the public route rejects cannot be servable");
      }
      const nested = byName.get("nested.apk");
      if (nested) {
        assert.equal(nested.servable, false, "a directory is not a servable artifact");
      }
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: a hand-written manifest is reported as live with verification ok", async () => {
  const dir = tmpdirNew();
  try {
    const identity = await releaseKey();
    const apk = Buffer.from("PK\u0003\u0004 handwritten", "utf8");
    writeFileSync(join(dir, "hand.apk"), apk);
    const manifest = await buildManifest({
      identity,
      artifact: "hand.apk",
      artifactBytes: apk,
      versionCode: 50,
    });
    // Odd whitespace preserves the byte-identity requirement for hand-written files too.
    const rawText = "  " + manifest.text + "\n";
    const rawBytes = Buffer.from(rawText, "utf8");
    writeFileSync(join(dir, "manifest"), rawBytes);

    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const state = expectJson(await getState(base), 200, "GET with a hand-written manifest");
      assert.ok(state.live, "a hand-written manifest must be reported as live");
      assert.equal(state.live.verification.ok, true, "a valid hand-written manifest must verify");
      assertLiveMatchesSent(state.live, rawText, "hand-written manifest");
      assert.equal(state.live.versionCode, 50, "the flat versionCode must be populated");
      assert.equal(state.live.versionName, "0.0.50");
      assert.equal(state.live.artifact.name, "hand.apk");
      assert.equal(state.live.artifact.present, true);
      assert.equal(state.live.artifact.sizeBytes, apk.length);
      assert.equal(state.live.artifact.sizeMatches, true);
      assert.equal(state.live.sizeBytes, rawBytes.length);
      assert.equal(typeof state.live.mtime, "number");

      const entry = state.artifacts.find((artifact) => artifact.name === "hand.apk");
      assert.ok(entry);
      assert.equal(entry.isLive, true, "the live artifact must be flagged isLive");
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: deleting an artifact referenced by the live manifest is reported, not hidden", async () => {
  const dir = tmpdirNew();
  try {
    const identity = await releaseKey();
    const apk = Buffer.from("PK\u0003\u0004 vanish", "utf8");
    writeFileSync(join(dir, "vanish.apk"), apk);
    const manifest = await buildManifest({
      identity,
      artifact: "vanish.apk",
      artifactBytes: apk,
      versionCode: 51,
    });
    writeFileSync(join(dir, "manifest"), manifest.text, "utf8");

    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const before = expectJson(await getState(base), 200, "GET before deletion");
      assert.equal(before.live.artifact.present, true);

      rmSync(join(dir, "vanish.apk"));

      const after = expectJson(await getState(base), 200, "GET after deletion");
      assert.equal(after.live.artifact.present, false, "a missing artifact must be reported as not present");
      assert.equal(after.live.artifact.sizeMatches, false, "a missing artifact cannot match its size");
      assert.equal(
        after.artifacts.some((artifact) => artifact.name === "vanish.apk"),
        false,
        "the deleted artifact must disappear from artifacts[]",
      );
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 14. concurrency
// ===========================================================================

test("contract: concurrent activations serialise — no torn manifest and no impossible ordering", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 concurrent", "utf8");
      expectStatus(await stageRaw(base, "artifact=conc.apk", apk), 200, "stage");

      const v5 = await buildManifest({ identity, artifact: "conc.apk", artifactBytes: apk, versionCode: 5 });
      const v6 = await buildManifest({ identity, artifact: "conc.apk", artifactBytes: apk, versionCode: 6 });
      await assertFixtureValid(v5, identity);
      await assertFixtureValid(v6, identity);

      const [r5, r6] = await Promise.all([
        activate(base, v5.text),
        activate(base, v6.text),
      ]);

      // The two bodies must differ so we can prove no interleaved write happened.
      assert.notEqual(v5.text, v6.text);

      const stored = readFileSync(join(dir, "manifest"), "utf8");
      assert.equal(
        stored === v5.text || stored === v6.text,
        true,
        "the manifest on disk must be exactly one of the two submitted bodies (no torn write)",
      );

      // Only two serialisations are legal, and BOTH end with vc6 live:
      //   (v5 then v6): vc5 activates with nothing live (200), then vc6 > vc5 (200);
      //   (v6 then v5): vc6 activates (200), then vc5 < vc6 is 409 not-newer.
      // So vc6 must always win. If a lost-update race let vc5 land last, the file
      // and the version history would disagree — that is the defect we are hunting.
      assert.equal(r6.status, 200, "vc6 is the highest candidate and must always be accepted, got " + r6.text);

      const stored2 = readFileSync(join(dir, "manifest"), "utf8");
      assert.equal(stored2, v6.text, "vc6 must be the surviving manifest on disk");
      if (r5.status !== 200) {
        expectError(r5, 409, "not-newer", "concurrent vc5 losing to a live vc6");
      }

      const state = expectJson(await getState(base), 200, "GET after concurrent activates");
      assert.ok(state.live, "exactly one release must be live");
      assert.equal(state.live.versionCode, 6, "the surviving live release must be vc6");
      assert.equal(state.live.verification.ok, true, "the surviving manifest must be verifiable");
      assertLiveMatchesSent(state.live, stored2, "after concurrent activates");

      const activeReleases = state.releases.filter((entry) => entry.deactivatedAt === null);
      assert.equal(
        activeReleases.length,
        1,
        "exactly one release may be active, saw " + JSON.stringify(activeReleases.map((r) => r.versionCode)),
      );
    });
  } finally {
    cleanup(dir);
  }
});

test("contract: concurrent stage of the same name yields exactly one winner and an intact file", async () => {
  const dir = tmpdirNew();
  try {
    await withAdmin({ updatesDir: dir }, async ({ base }) => {
      const a = Buffer.alloc(512, 0x48);
      const b = Buffer.alloc(512, 0x49);

      const [ra, rb] = await Promise.all([
        stageRaw(base, "artifact=race.apk", a),
        stageRaw(base, "artifact=race.apk", b),
      ]);
      const statuses = [ra.status, rb.status].sort();
      assert.deepEqual(
        statuses,
        [200, 409],
        "with differing bytes exactly one stage may win and the other must be 409: " +
          JSON.stringify([ra, rb].map((r) => ({ status: r.status, body: r.text }))),
      );
      const loser = ra.status === 409 ? ra : rb;
      expectError(loser, 409, "artifact-exists", "the losing concurrent stage");

      const stored = readFileSync(join(dir, "race.apk"));
      assert.equal(
        stored.equals(a) || stored.equals(b),
        true,
        "the stored artifact must be exactly one of the two bodies (no interleaved write)",
      );
      assert.deepEqual(dirEntries(dir), ["race.apk"], "a concurrent stage must not leave temp files");

      // The winner's own response must describe the file that actually landed.
      const winner = ra.status === 200 ? ra : rb;
      const winnerBody = expectJson(winner, 200, "the winning concurrent stage");
      assert.equal(winnerBody.sha256, sha256hex(stored), "the winner must report the stored digest");
      assert.equal(winnerBody.sizeBytes, stored.length);
    });
  } finally {
    cleanup(dir);
  }
});

// ===========================================================================
// 15. audit trail
// ===========================================================================

test("contract: accepted and rejected admin operations are audited", async () => {
  const dir = tmpdirNew();
  const db = new GatewayDb(":memory:");
  try {
    await withAdmin({ updatesDir: dir, db }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 audited", "utf8");

      expectStatus(await stageRaw(base, "artifact=audit.apk", apk), 200, "stage");
      const manifest = await buildManifest({
        identity,
        artifact: "audit.apk",
        artifactBytes: apk,
        versionCode: 60,
      });
      expectStatus(await activate(base, manifest.text), 200, "activate");
      expectStatus(await deactivate(base), 200, "deactivate");
      expectStatus(await removeArtifact(base, "audit.apk"), 200, "remove");

      // A rejected path, with a deterministic error code.
      expectError(
        await stageRaw(base, "artifact=..%2fescape", Buffer.from("x")),
        400,
        "invalid-artifact-name",
        "rejected stage for audit",
      );

      const rows = db.listAudit({ limit: 500 });
      const kinds = new Set(rows.map((row) => row.kind));
      for (const kind of ["update-staged", "update-activated", "update-deactivated", "update-removed"]) {
        assert.equal(kinds.has(kind), true, "audit must record " + kind + ", saw " + [...kinds].join(", "));
      }

      const rejected = rows.filter((row) => row.kind === "update-rejected");
      assert.ok(rejected.length >= 1, "a rejected admin request must be audited as update-rejected");
      assert.equal(
        rejected.some((row) => row.subject === "invalid-artifact-name"),
        true,
        "update-rejected subject must be the error code, saw " + JSON.stringify(rejected.map((r) => r.subject)),
      );
    });
  } finally {
    db.close();
    cleanup(dir);
  }
});

test("contract: a rejected signature/version path is audited with its error code", async () => {
  const dir = tmpdirNew();
  const db = new GatewayDb(":memory:");
  try {
    await withAdmin({ updatesDir: dir, db }, async ({ base }) => {
      const identity = await releaseKey();
      const apk = Buffer.from("PK\u0003\u0004 audited2", "utf8");
      expectStatus(await stageRaw(base, "artifact=a2.apk", apk), 200, "stage");
      const v4 = await buildManifest({ identity, artifact: "a2.apk", artifactBytes: apk, versionCode: 4 });
      expectStatus(await activate(base, v4.text), 200, "activate vc4");
      const v3 = await buildManifest({ identity, artifact: "a2.apk", artifactBytes: apk, versionCode: 3 });
      expectError(await activate(base, v3.text), 409, "not-newer", "refused downgrade");

      const rows = db.listAudit({ limit: 500 }).filter((row) => row.kind === "update-rejected");
      assert.equal(
        rows.some((row) => row.subject === "not-newer"),
        true,
        "a not-newer rejection must be audited with subject=not-newer, saw " + JSON.stringify(rows.map((r) => r.subject)),
      );
    });
  } finally {
    db.close();
    cleanup(dir);
  }
});

// ===========================================================================
// 16. full-stack wiring (GatewayServer): admin loopback plane + public surface
// ===========================================================================

let tlsPromise = null;
function tlsMaterial() {
  if (!tlsPromise) {
    const dir = tmpdirNew();
    tlsPromise = getOrCreateGatewayTls(dir);
  }
  return tlsPromise;
}

async function withGatewayServer(config, fn) {
  const tls = await tlsMaterial();
  const server = new GatewayServer({ ...config, tls });
  const started = await server.start();
  try {
    await fn({
      ...started,
      publicBase: "https://127.0.0.1:" + started.port,
      adminBase: "http://127.0.0.1:" + started.adminPort,
      server,
    });
  } finally {
    await server.close();
  }
}

test("full stack: every /admin/updates* endpoint rejects a missing or wrong token with 401", async () => {
  const dir = tmpdirNew();
  try {
    const publicKey = await releasePublicKeyB64();
    await withGatewayServer(
      {
        dataDir: ":memory:",
        port: 0,
        adminPort: 0,
        adminToken: ADMIN_TOKEN,
        updatesDir: dir,
        updatePublicKey: publicKey,
      },
      async ({ adminBase }) => {
        for (const [method, path] of ADMIN_ENDPOINTS) {
          const anonymous = await exchange(adminBase, path, { method, token: null, body: Buffer.alloc(0) });
          expectStatus(anonymous, 401, method + " " + path + " without a token");
          const anonymousBody = anonymous.json();
          assert.equal(
            typeof anonymousBody.error,
            "string",
            method + " " + path + ": 401 must carry an error code",
          );
          assert.equal(
            typeof anonymousBody.message,
            "string",
            method + " " + path + ": 401 must carry a message",
          );

          // NB: a trailing space cannot be used as a "wrong token" here — Node's
          // HTTP parser strips trailing OWS from a header value before the app
          // ever sees it, so such a case would assert a property of the parser.
          for (const token of ["wrong-token", "", "test-admin-token-x", "TEST-ADMIN-TOKEN", "Bearer " + ADMIN_TOKEN]) {
            const res = await exchange(adminBase, path, { method, token, body: Buffer.alloc(0) });
            expectStatus(res, 401, method + " " + path + " token=" + JSON.stringify(token));
          }
        }
      },
    );
  } finally {
    cleanup(dir);
  }
});

test("full stack: updatesDir='' disables every /admin/updates* endpoint with 409 updates-disabled", async () => {
  await withGatewayServer(
    {
      dataDir: ":memory:",
      port: 0,
      adminPort: 0,
      adminToken: ADMIN_TOKEN,
      updatesDir: "",
      updatePublicKey: await releasePublicKeyB64(),
    },
    async ({ adminBase }) => {
      for (const [method, path] of ADMIN_ENDPOINTS) {
        const res = await exchange(adminBase, path, { method, body: Buffer.alloc(0) });
        expectError(res, 409, "updates-disabled", method + " " + path + " with updatesDir=''");
      }
    },
  );
});

test("full stack: the admin plane is authenticated on the loopback port and absent from the public port", async () => {
  const dir = tmpdirNew();
  try {
    const publicKey = await releasePublicKeyB64();
    await withGatewayServer(
      {
        dataDir: ":memory:",
        port: 0,
        adminPort: 0,
        adminToken: ADMIN_TOKEN,
        updatesDir: dir,
        updatePublicKey: publicKey,
      },
      async ({ publicBase, adminBase, adminToken }) => {
        assert.equal(adminToken, ADMIN_TOKEN, "the configured admin token must be honoured");

        const authed = await exchange(adminBase, "/admin/updates");
        expectStatus(authed, 200, "GET /admin/updates with the configured token");
        const body = authed.json();
        assert.equal(body.enabled, true);
        assert.equal(body.updatesDir, dir);

        // Note: _token null_ so no Authorization header is sent at all.
        const anonymous = await exchange(adminBase, "/admin/updates", { token: null });
        expectStatus(anonymous, 401, "GET /admin/updates without a token");

        const wrong = await exchange(adminBase, "/admin/updates", { token: "not-the-token" });
        expectStatus(wrong, 401, "GET /admin/updates with a wrong token");

        // The public TLS surface must not expose the management plane at all.
        const publicAdmin = await exchange(publicBase, "/admin/updates");
        expectStatus(publicAdmin, 404, "GET /admin/updates on the public port");
        assert.equal(
          publicAdmin.text.includes(dir),
          false,
          "the public surface must not leak updatesDir: " + publicAdmin.text,
        );
        assert.equal(
          publicAdmin.text.includes("artifacts"),
          false,
          "the public surface must not serve the admin payload: " + publicAdmin.text,
        );
      },
    );
  } finally {
    cleanup(dir);
  }
});

test("full stack: a staged+activated manifest is served byte-identically on the public route", async () => {
  const dir = tmpdirNew();
  try {
    const publicKey = await releasePublicKeyB64();
    await withGatewayServer(
      {
        dataDir: ":memory:",
        port: 0,
        adminPort: 0,
        adminToken: ADMIN_TOKEN,
        updatesDir: dir,
        updatePublicKey: publicKey,
      },
      async ({ publicBase, adminBase }) => {
        const identity = await releaseKey();
        const apk = Buffer.from("PK\u0003\u0004 public route", "utf8");
        expectStatus(await stageRaw(adminBase, "artifact=pub-7.apk", apk), 200, "stage via admin port");

        const manifest = await buildManifest({
          identity,
          artifact: "pub-7.apk",
          artifactBytes: apk,
          versionCode: 70,
        });
        await assertFixtureValid(manifest, identity);
        const rawText = "  " + manifest.text + "\n";
        const rawBytes = Buffer.from(rawText, "utf8");
        expectStatus(await activate(adminBase, rawBytes), 200, "activate via admin port");

        const served = await exchange(publicBase, "/v1/updates/apk/manifest");
        expectStatus(served, 200, "public manifest route");
        assert.deepEqual(served.bytes, rawBytes, "the public route must serve the exact signed bytes");

        const apkServed = await exchange(publicBase, "/v1/updates/apk/pub-7.apk");
        expectStatus(apkServed, 200, "public APK route");
        assert.deepEqual(apkServed.bytes, apk, "the public APK route must serve the exact uploaded bytes");
      },
    );
  } finally {
    cleanup(dir);
  }
});

test("full stack: deactivate makes the public manifest route answer 404 not-published", async () => {
  const dir = tmpdirNew();
  try {
    const publicKey = await releasePublicKeyB64();
    await withGatewayServer(
      {
        dataDir: ":memory:",
        port: 0,
        adminPort: 0,
        adminToken: ADMIN_TOKEN,
        updatesDir: dir,
        updatePublicKey: publicKey,
      },
      async ({ publicBase, adminBase }) => {
        const identity = await releaseKey();
        const apk = Buffer.from("PK\u0003\u0004 gone", "utf8");
        expectStatus(await stageRaw(adminBase, "artifact=g.apk", apk), 200, "stage");
        const manifest = await buildManifest({ identity, artifact: "g.apk", artifactBytes: apk, versionCode: 80 });
        expectStatus(await activate(adminBase, manifest.text), 200, "activate");
        expectStatus(await exchange(publicBase, "/v1/updates/apk/manifest"), 200, "public manifest before");

        expectStatus(await deactivate(adminBase), 200, "deactivate");

        const after = await exchange(publicBase, "/v1/updates/apk/manifest");
        expectStatus(after, 404, "public manifest after deactivate");
        assert.equal(after.json().error, "not-published", "the public route must say not-published");
      },
    );
  } finally {
    cleanup(dir);
  }
});
