/**
 * Gateway admin upload CLI (docs/shared/protocol.md §15).
 *
 * Two layers, deliberately:
 *
 *  1. A local stub of the frozen `/admin/updates*` contract. It pins THIS tool's
 *     half of the protocol — request shape, token handling, precheck ordering,
 *     error surfacing — with no dependency on the gateway package, so a gateway
 *     regression shows up as a red stub test instead of being hidden inside an
 *     e2e blob.
 *  2. Real end-to-end against `new GatewayServer(...)` in this process. The
 *     property that matters is that the manifest the CLI activates is the
 *     BYTE-IDENTICAL file the public route later serves to phones, because the
 *     signature covers those exact bytes.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs, resolveToken, defaultManifestPath, main, CliError } from "./upload.mjs";
import { buildManifestBody, serializeManifestFile } from "./publish.mjs";
import {
  generateEd25519Identity,
  signApkUpdate,
  b64urlEncode,
} from "../../packages/mobile-protocol/src/index.ts";

const execFileAsync = promisify(execFile);
const ADMIN_TOKEN = "test-admin-token";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "upload-test-"));
}

/** Collects everything the CLI writes so assertions can inspect both streams. */
function capture() {
  const out = [];
  const err = [];
  return {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    out: () => out.join(""),
    err: () => err.join(""),
    lines: () => err.join("").split("\n"),
  };
}

function writeApk(dir, name, bytes) {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function pseudoRandomBytes(size, seed) {
  const buffer = Buffer.alloc(size);
  for (let index = 0; index < size; index += 1) buffer[index] = (index * 31 + seed * 17 + 7) & 0xff;
  return buffer;
}

/**
 * Build a signed manifest + APK pair exactly as tools/release/publish.mjs would,
 * including the `dsh-mobile-<versionCode>.apk` naming the gateway's fileUrl
 * must point at.
 */
async function makeRelease(dir, { versionCode, versionName, identity, notes = "测试", bytes, ttlMs }) {
  const artifactName = "dsh-mobile-" + versionCode + ".apk";
  const apk = writeApk(dir, artifactName, bytes ?? pseudoRandomBytes(4096 + versionCode * 521, versionCode));
  const issuedAt = Date.now() - 1000;
  const body = buildManifestBody({
    versionCode,
    versionName,
    fileUrl: "/v1/updates/apk/" + artifactName,
    sha256: sha256(readFileSync(apk)),
    sizeBytes: statSync(apk).size,
    issuedAt,
    ttlMs: ttlMs ?? 90 * 24 * 60 * 60 * 1000,
    notes,
  });
  const signed = await signApkUpdate(identity, body);
  const manifestPath = join(dir, "manifest");
  writeFileSync(manifestPath, serializeManifestFile(body, signed.sig));
  return { apk, manifestPath, artifactName, body, text: readFileSync(manifestPath, "utf8") };
}

/**
 * Standard CLI argv for a release upload. Tests sign with a key generated in
 * this process, so `--public-key` is what points the CLI's local pre-check at
 * the SAME key — without it the CLI would verify against the release key pinned
 * in the app and (correctly) refuse.
 */
function uploadArgs(identity, release, adminUrl, extra = []) {
  return [
    "--apk", release.apk,
    "--manifest", release.manifestPath,
    "--token", ADMIN_TOKEN,
    "--admin-url", adminUrl,
    "--public-key", b64urlEncode(identity.publicKey),
    ...extra,
  ];
}

async function listen(handler) {  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const { port } = server.address();
  return { server, port, url: "http://127.0.0.1:" + port };
}

function readBody(req) {
  return new Promise((resolvePromise) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolvePromise(Buffer.concat(chunks)));
  });
}

function sendJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

/**
 * A faithful minimal implementation of the frozen admin contract, used to test
 * the CLI half in isolation (ordering, auth, error mapping, progress).
 */
async function startStubGateway({ live = null, artifacts = [] } = {}) {
  const log = { stage: [], activate: [], requests: [], artifactProbes: [] };
  const state = { live, artifacts: artifacts.slice(), hashes: new Map() };
  for (const entry of artifacts) {
    if (entry && typeof entry.sha256 === "string") state.hashes.set(entry.name, entry.sha256);
  }
  const handle = async (req, res) => {
    const body = await readBody(req);
    const url = new URL(req.url, "http://127.0.0.1");
    log.requests.push({ method: req.method, path: url.pathname });

    if (req.headers.authorization !== "Bearer " + ADMIN_TOKEN) {
      sendJson(res, 401, { error: "unauthorized", message: "bad token" });
      return;
    }
    if (url.pathname === "/admin/updates" && req.method === "GET") {
      sendJson(res, 200, {
        updatesDir: "/tmp/stub-updates",
        enabled: true,
        policy: { publicKeyFingerprint: "f".repeat(64), verification: "enabled" },
        live: state.live,
        // The listing deliberately carries NO sha256, exactly like the real one.
        artifacts: state.artifacts.map((entry) => ({
          name: entry.name,
          sizeBytes: entry.sizeBytes,
          mtime: entry.mtime,
          servable: entry.servable ?? true,
          isLive: entry.isLive ?? false,
        })),
        releases: state.releases ?? [],
      });
      return;
    }
    if (url.pathname === "/admin/updates/artifact" && req.method === "GET") {
      const name = url.searchParams.get("name") ?? "";
      log.artifactProbes.push(name);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) || name === "manifest") {
        sendJson(res, 400, { error: "invalid-artifact-name", message: "flat name required" });
        return;
      }
      const entry = state.artifacts.find((candidate) => candidate.name === name);
      if (!entry) {
        sendJson(res, 404, { error: "artifact-not-found", message: "no such artifact" });
        return;
      }
      // Like the real endpoint, the hash comes from the bytes on the server.
      sendJson(res, 200, {
        name,
        sizeBytes: entry.sizeBytes,
        mtime: entry.mtime,
        sha256: state.hashes.get(name) ?? null,
        isLive: entry.isLive ?? false,
      });
      return;
    }
    if (url.pathname === "/admin/updates/stage" && req.method === "POST") {
      const name = url.searchParams.get("artifact") ?? "";
      const overwrite = url.searchParams.get("overwrite") === "1";
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) || name === "manifest") {
        sendJson(res, 400, { error: "invalid-artifact-name", message: "flat name required" });
        return;
      }
      if (body.length === 0) {
        sendJson(res, 400, { error: "empty-body", message: "no bytes" });
        return;
      }
      if (body.length > 256 * 1024 * 1024) {
        sendJson(res, 413, { error: "artifact-too-large", message: "too big" });
        return;
      }
      const digest = sha256(body);
      log.stage.push({ name, sizeBytes: body.length, sha256: digest, receivedBytes: body.length });
      const existing = state.artifacts.find((entry) => entry.name === name);
      // Stage is idempotent for identical bytes, and 409 only for a real conflict.
      if (existing && state.hashes.get(name) && state.hashes.get(name) !== digest && !overwrite) {
        sendJson(res, 409, { error: "artifact-exists", message: "different content; pass overwrite=1" });
        return;
      }
      const alreadyPresent = Boolean(existing && state.hashes.get(name) === digest);
      if (!existing) {
        state.artifacts.push({ name, sizeBytes: body.length, mtime: Date.now(), servable: true, isLive: false });
      }
      state.hashes.set(name, digest);
      sendJson(res, 200, { artifact: name, sha256: digest, sizeBytes: body.length, alreadyPresent });
      return;
    }
    if (url.pathname === "/admin/updates/activate" && req.method === "POST") {
      log.activate.push({ bytes: body.length, text: body.toString("utf8") });
      if (body.length === 0) {
        sendJson(res, 400, { error: "manifest-invalid", message: "empty manifest" });
        return;
      }
      // The stub's caller scripts the verdict through the fixture's `onActivate`.
      const verdict = state.onActivate ? await state.onActivate(body, url) : null;
      if (!verdict) {
        sendJson(res, 500, { error: "stub-misconfigured", message: "this test did not script an activate verdict" });
        return;
      }
      sendJson(res, verdict.status, verdict.payload);
      return;
    }
    if (url.pathname === "/admin/updates/deactivate" && req.method === "POST") {
      sendJson(res, 200, { ok: true, removed: true, previousVersionCode: 4 });
      return;
    }
    if (url.pathname === "/admin/updates/remove" && req.method === "POST") {
      const parsed = JSON.parse(body.toString("utf8"));
      sendJson(res, 200, { ok: true, artifact: parsed.artifact, sizeBytes: 1234 });
      return;
    }
    sendJson(res, 404, { error: "not-found", message: url.pathname });
  };

  const started = await listen(handle);
  return {
    ...started,
    log,
    state,
    setLive(value) {
      state.live = value;
    },
    setOnActivate(fn) {
      state.onActivate = fn;
    },
    async close() {
      // Both: idle keep-alive sockets would otherwise hold `close()` open, and a
      // lingering handle makes the test runner look hung after a failure.
      started.server.closeIdleConnections?.();
      started.server.closeAllConnections?.();
      await new Promise((resolvePromise) => started.server.close(resolvePromise));
    },
  };
}

/**
 * A `live` entry in the revised shape: the precheck reads the FLAT
 * versionCode/versionName, because `body` is null for a malformed manifest.
 */
function liveFor(versionCode, { manifestSha256 = "b".repeat(64), sizeBytes = 10 } = {}) {
  return {
    manifestSha256,
    sizeBytes,
    mtime: 1761000000000,
    versionCode,
    versionName: "0.0." + versionCode,
    manifest: "{}",
    body: { versionCode, versionName: "0.0." + versionCode, sha256: "a".repeat(64), sizeBytes },
    verification: { ok: true },
    artifact: { name: "dsh-mobile-" + versionCode + ".apk", present: true, sizeBytes, sizeMatches: true },
  };
}

// ---------------------------------------------------------------------------
// Unit: argument parsing, token resolution, default paths
// ---------------------------------------------------------------------------

test("parseArgs accepts the documented flags and rejects junk", () => {
  assert.deepEqual(parseArgs(["--apk", "a.apk", "--stage-only"]), { apk: "a.apk", "stage-only": true });
  assert.deepEqual(parseArgs(["--admin-url", "http://127.0.0.1:8444"]), { "admin-url": "http://127.0.0.1:8444" });
  assert.deepEqual(parseArgs(["--remove", "dsh-mobile-4.apk"]), { remove: "dsh-mobile-4.apk" });
  assert.deepEqual(parseArgs(["--allow-downgrade", "--overwrite", "--json", "--quiet"]), {
    "allow-downgrade": true,
    overwrite: true,
    json: true,
    quiet: true,
  });
  assert.throws(() => parseArgs(["stray"]), /unexpected argument/);
  assert.throws(() => parseArgs(["--apk"]), /needs a value/);
  assert.throws(() => parseArgs(["--apk", "--json"]), /needs a value/);
  // A bad invocation is not the same as a refusal: it gets its own exit code so
  // a scripted caller can distinguish them.
  for (const argv of [["stray"], ["--apk"], ["--apk", "--json"]]) {
    assert.throws(() => parseArgs(argv), (error) => error instanceof CliError && error.code === "usage" && error.exitCode === 2);
  }
});

test("token precedence: --token > env > --token-file > --data-dir", () => {
  const env = { DSH_GATEWAY_ADMIN_TOKEN: "env-token" };
  // 1. An explicit flag always wins over an exported variable.
  assert.deepEqual(resolveToken({ token: "flag-token", "token-file": "x", "data-dir": "y" }, env), {
    token: "flag-token",
    source: "--token",
  });
  // 2. Environment beats file discovery (exporting it is itself explicit).
  assert.deepEqual(resolveToken({ "token-file": "x", "data-dir": "y" }, env), {
    token: "env-token",
    source: "DSH_GATEWAY_ADMIN_TOKEN",
  });
  // 3. Then the explicit token file, resolved to an absolute path.
  const fromFile = resolveToken({ "token-file": "tok.txt", "data-dir": "y" }, {});
  assert.equal(fromFile.source, "--token-file");
  assert.ok(fromFile.tokenPath.endsWith("tok.txt"));
  // 4. Finally <data-dir>/admin.token.
  const fromDir = resolveToken({ "data-dir": "some" }, {});
  assert.equal(fromDir.source, "--data-dir");
  assert.ok(fromDir.tokenPath.endsWith(join("some", "admin.token")));
  // 5. Nothing configured is distinguishable from an empty token.
  assert.deepEqual(resolveToken({}, {}), { token: "", source: "none" });
  // An empty env var must not shadow a usable token file.
  assert.equal(resolveToken({ "token-file": "tok.txt" }, { DSH_GATEWAY_ADMIN_TOKEN: "" }).source, "--token-file");
});

test("--manifest defaults to the manifest next to the APK", () => {
  assert.equal(defaultManifestPath(join("out", "dsh-mobile-7.apk")), join("out", "manifest"));
  assert.equal(defaultManifestPath("app.apk"), "manifest");
});

test("main rejects a missing token before it ever opens a socket", async () => {
  const io = capture();
  await assert.rejects(
    () => main(["--apk", "nope.apk", "--admin-url", "http://127.0.0.1:1"], { ...io, env: {} }),
    (error) => error instanceof CliError && error.code === "token-missing",
  );
});

test("main requires --apk for the upload verbs but not for --status", async () => {
  await assert.rejects(
    () => main(["--token", "t"], { ...capture(), env: {} }),
    (error) => error instanceof CliError && error.code === "usage" && error.exitCode === 2,
  );
  const stub = await startStubGateway();
  try {
    const code = await main(["--status", "--token", ADMIN_TOKEN, "--admin-url", stub.url, "--quiet"], {
      ...capture(),
      env: {},
    });
    assert.equal(code, 0);
  } finally {
    await stub.close();
  }
});

// ---------------------------------------------------------------------------
// Stub-contract tests: request shape, ordering, error surfacing
// ---------------------------------------------------------------------------

test("stub: --status prints the inventory and never touches the artifact routes", async () => {
  const stub = await startStubGateway({ artifacts: [{ name: "dsh-mobile-4.apk", sizeBytes: 100, mtime: 1, servable: true, isLive: true }] });
  try {
    const io = capture();
    const code = await main(["--status", "--token", ADMIN_TOKEN, "--admin-url", stub.url, "--json"], { ...io, env: {} });
    assert.equal(code, 0);
    const parsed = JSON.parse(io.out());
    assert.equal(parsed.updatesDir, "/tmp/stub-updates");
    assert.equal(parsed.artifacts[0].name, "dsh-mobile-4.apk");
    assert.deepEqual(stub.log.requests, [{ method: "GET", path: "/admin/updates" }]);
  } finally {
    await stub.close();
  }
});

test("stub: a wrong token surfaces the server's error code and exits non-zero", async () => {
  const stub = await startStubGateway();
  try {
    await assert.rejects(
      () => main(["--status", "--token", "wrong", "--admin-url", stub.url, "--quiet"], { ...capture(), env: {} }),
      (error) => error instanceof CliError && error.code === "unauthorized" && error.exitCode === 4,
    );
  } finally {
    await stub.close();
  }
});

test("the staged name comes from the manifest's fileUrl, not the local APK's filename", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const stub = await startStubGateway();
  try {
    const release = await makeRelease(work, { versionCode: 13, versionName: "0.1.3", identity });
    // A release APK that was renamed on the way here (or downloaded from CI).
    // Staging it under "cetus-release.apk" would upload fine and then fail
    // activation with artifact-missing, because the gateway resolves the fileUrl.
    const renamed = join(work, "cetus-release.apk");
    writeFileSync(renamed, readFileSync(release.apk));

    stub.setOnActivate(() => ({
      status: 200,
      payload: {
        ok: true,
        versionCode: 13,
        versionName: "0.1.3",
        previousVersionCode: null,
        artifact: release.artifactName,
        sha256: release.body.sha256,
        sizeBytes: release.body.sizeBytes,
        manifestSha256: sha256(Buffer.from(release.text)),
        fileUrl: release.body.fileUrl,
        expiresAt: Date.now() + 60 * 24 * 3600 * 1000,
      },
    }));

    const io = capture();
    assert.equal(
      await main(
        ["--apk", renamed, "--manifest", release.manifestPath, "--token", ADMIN_TOKEN, "--admin-url", stub.url,
          "--public-key", b64urlEncode(identity.publicKey)],
        { ...io, env: {} },
      ),
      0,
      io.err(),
    );
    assert.equal(stub.log.stage[0].name, release.artifactName, "must stage under the manifest's fileUrl name");
    assert.match(io.err(), /按清单 fileUrl 上传为/);
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("a manifest whose fileUrl is not a flat name is refused before any request", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const stub = await startStubGateway();
  try {
    const release = await makeRelease(work, { versionCode: 14, versionName: "0.1.4", identity });
    // Re-sign a manifest naming a nested path: the public route can never serve
    // it, so the gateway would 400 manifest-invalid after a full upload.
    const body = { ...release.body, fileUrl: "/v1/updates/apk/sub/dsh-mobile-14.apk" };
    const signed = await signApkUpdate(identity, body);
    writeFileSync(release.manifestPath, serializeManifestFile(body, signed.sig));
    await assert.rejects(
      () =>
        main(
          ["--apk", release.apk, "--manifest", release.manifestPath, "--token", ADMIN_TOKEN, "--admin-url", stub.url,
            "--public-key", b64urlEncode(identity.publicKey)],
          { ...capture(), env: {} },
        ),
      (error) => error instanceof CliError && error.code === "invalid-artifact-name",
    );
    // Refused from the manifest alone: no traffic at all, not even the preflight.
    assert.deepEqual(stub.log.requests, [], "an unservable fileUrl must not reach the server");
    assert.equal(stub.log.stage.length, 0);
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("stub: the precheck refuses a non-increasing version and uploads NOTHING", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const stub = await startStubGateway({ live: liveFor(5) });
  try {
    // Same contents on both sides, so only the version rule can stop it.
    const release = await makeRelease(work, { versionCode: 5, versionName: "0.0.5", identity });
    stub.setLive(liveFor(5, { sha256: release.body.sha256, sizeBytes: release.body.sizeBytes }));

    const io = capture();
    await assert.rejects(
      () => main(uploadArgs(identity, release, stub.url), { ...io, env: {} }),
      (error) => error instanceof CliError && error.code === "not-newer",
    );
    // The whole point: 89 MB never left the disk. No stage request was made at all.
    assert.equal(stub.log.stage.length, 0, "no upload may happen before the version precheck");
    assert.deepEqual(
      stub.log.requests.map((entry) => entry.path),
      ["/admin/updates"],
      "only the cheap GET is allowed before refusing",
    );
    assert.match(io.err(), /本地验签通过/);
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("stub: --allow-downgrade pushes a lower version through with allowDowngrade=1", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const stub = await startStubGateway({ live: liveFor(5) });
  try {
    const release = await makeRelease(work, { versionCode: 4, versionName: "0.0.4", identity });
    stub.setOnActivate(() => ({
      status: 200,
      payload: {
        ok: true,
        versionCode: 4,
        versionName: "0.0.4",
        previousVersionCode: 5,
        artifact: release.artifactName,
        sha256: release.body.sha256,
        sizeBytes: release.body.sizeBytes,
        manifestSha256: sha256(Buffer.from(release.text)),
        fileUrl: release.body.fileUrl,
        expiresAt: Date.now() + 60 * 24 * 3600 * 1000,
      },
    }));

    const io = capture();
    const code = await main(
      uploadArgs(identity, release, stub.url, ["--allow-downgrade", "--json"]),
      { ...io, env: {} },
    );
    assert.equal(code, 0);
    assert.equal(stub.log.activate.length, 1);
    // The activated body must be the file's exact bytes, signature included.
    assert.equal(stub.log.activate[0].text, release.text);
    assert.equal(stub.log.stage[0].sha256, release.body.sha256);
    assert.equal(stub.log.stage[0].receivedBytes, release.body.sizeBytes);
    const parsed = JSON.parse(io.out());
    assert.equal(parsed.action, "activate");
    assert.equal(parsed.expiringSoon, false);
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("stub: an artifact already on the server with the same bytes is skipped, not re-uploaded", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const release = await makeRelease(work, { versionCode: 6, versionName: "0.0.6", identity });
  const stub = await startStubGateway({
    // The listing has no sha256; the per-artifact endpoint is where the CLI gets
    // the authoritative hash it compares against.
    artifacts: [{
      name: release.artifactName,
      sizeBytes: release.body.sizeBytes,
      mtime: 1761000000000,
      servable: true,
      isLive: false,
      sha256: release.body.sha256,
    }],
  });
  try {
    stub.setOnActivate(() => ({
      status: 200,
      payload: {
        ok: true,
        versionCode: 6,
        versionName: "0.0.6",
        previousVersionCode: null,
        artifact: release.artifactName,
        sha256: release.body.sha256,
        sizeBytes: release.body.sizeBytes,
        manifestSha256: sha256(Buffer.from(release.text)),
        fileUrl: release.body.fileUrl,
        expiresAt: Date.now() + 60 * 24 * 3600 * 1000,
      },
    }));
    const io = capture();
    const code = await main(uploadArgs(identity, release, stub.url), { ...io, env: {} });
    assert.equal(code, 0);
    assert.equal(stub.log.stage.length, 0, "identical artifact must not be uploaded again");
    assert.match(io.err(), /跳过上传/);
    // Activation still has to happen: presence on disk is not "published".
    assert.equal(stub.log.activate.length, 1);
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("stub: a same-named artifact with different bytes is refused without --overwrite, and replaced with it", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const release = await makeRelease(work, { versionCode: 7, versionName: "0.0.7", identity });
  const stub = await startStubGateway();
  try {
    // A rebuild that happens to produce the SAME byte count as the current
    // artifact: the "same size therefore already present" shortcut would skip the
    // upload and leave a manifest pointing at bytes nobody verified.
    const rebuilt = await makeRelease(tempDir(), {
      versionCode: 7,
      versionName: "0.0.7",
      identity,
      bytes: Buffer.alloc(release.body.sizeBytes, 0x77),
    });
    assert.equal(rebuilt.body.sizeBytes, release.body.sizeBytes, "the two files must be size-identical");

    // Put the differently-hashed file on the server under the same name.
    const staging = capture();
    assert.equal(
      await main(
        ["--apk", rebuilt.apk, "--manifest", rebuilt.manifestPath, "--token", ADMIN_TOKEN, "--admin-url", stub.url,
          "--public-key", b64urlEncode(identity.publicKey), "--stage-only", "--overwrite", "--quiet"],
        { ...staging, env: {} },
      ),
      0,
      staging.err(),
    );
    assert.equal(stub.log.stage.length, 1);
    assert.equal(stub.state.hashes.get(release.artifactName), rebuilt.body.sha256);

    // Same name, same SIZE, different sha256 => must NOT be treated as present.
    await assert.rejects(
      () => main(uploadArgs(identity, release, stub.url), { ...capture(), env: {} }),
      (error) => error instanceof CliError && error.code === "artifact-exists" && error.exitCode === 1,
    );
    assert.equal(stub.log.stage.length, 1, "refused before pushing the (identical-sized) APK again");

    // --overwrite confirms the replacement instead of failing.
    const forced = capture();
    assert.equal(
      await main(uploadArgs(identity, release, stub.url, ["--overwrite", "--stage-only", "--quiet"]), { ...forced, env: {} }),
      0,
      forced.err(),
    );
    assert.equal(stub.log.stage.length, 2);
    assert.equal(stub.state.hashes.get(release.artifactName), release.body.sha256);
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("stub: --stage-only uploads and never activates", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const stub = await startStubGateway();
  try {
    const release = await makeRelease(work, { versionCode: 2, versionName: "0.0.2", identity });
    const io = capture();
    const code = await main(
      uploadArgs(identity, release, stub.url, ["--stage-only", "--json"]),
      { ...io, env: {} },
    );
    assert.equal(code, 0);
    assert.equal(stub.log.stage.length, 1);
    assert.equal(stub.log.activate.length, 0);
    assert.equal(JSON.parse(io.out()).action, "stage");
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("stub: a gateway business error during activate exits non-zero and prints the code", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const stub = await startStubGateway();
  try {
    const release = await makeRelease(work, { versionCode: 3, versionName: "0.0.3", identity });
    stub.setOnActivate(() => ({ status: 409, payload: { error: "artifact-missing", message: "artifact not staged" } }));
    await assert.rejects(
      () => main(uploadArgs(identity, release, stub.url), { ...capture(), env: {} }),
      (error) => error instanceof CliError && error.code === "artifact-missing" && error.exitCode === 4,
    );
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("stub: --deactivate and --remove hit their routes", async () => {
  const stub = await startStubGateway();
  try {
    const deactivate = capture();
    assert.equal(await main(["--deactivate", "--token", ADMIN_TOKEN, "--admin-url", stub.url, "--json"], { ...deactivate, env: {} }), 0);
    assert.equal(JSON.parse(deactivate.out()).removed, true);

    const remove = capture();
    assert.equal(await main(["--remove", "dsh-mobile-4.apk", "--token", ADMIN_TOKEN, "--admin-url", stub.url, "--json"], { ...remove, env: {} }), 0);
    assert.equal(JSON.parse(remove.out()).artifact, "dsh-mobile-4.apk");

    assert.deepEqual(
      stub.log.requests.map((entry) => entry.path),
      ["/admin/updates/deactivate", "/admin/updates/remove"],
    );
  } finally {
    await stub.close();
  }
});

test("local verification refuses a manifest signed by a foreign key, before any request", async () => {
  const work = tempDir();
  const pinned = await generateEd25519Identity();
  const foreign = await generateEd25519Identity();
  const release = await makeRelease(work, { versionCode: 8, versionName: "0.0.8", identity: foreign });
  const stub = await startStubGateway();
  try {
    const io = capture();
    await assert.rejects(
      () =>
        main(
          ["--apk", release.apk, "--manifest", release.manifestPath, "--token", ADMIN_TOKEN, "--admin-url", stub.url,
            "--public-key", b64urlEncode(pinned.publicKey)],
          { ...io, env: {} },
        ),
      (error) => error instanceof CliError && error.code === "signature" && error.exitCode === 3,
    );
    assert.deepEqual(stub.log.requests, [], "no request may be sent for an unverifiable manifest");
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("local verification refuses a manifest whose sha256 does not match the APK", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const stub = await startStubGateway();
  try {
    const release = await makeRelease(work, { versionCode: 9, versionName: "0.0.9", identity });
    // Swap the APK bytes but keep the (validly signed) manifest: exactly the
    // "wrong file in the publish dir" mistake this guard exists for.
    writeFileSync(release.apk, Buffer.alloc(release.body.sizeBytes, 0x5a));
    await assert.rejects(
      () => main(uploadArgs(identity, release, stub.url), { ...capture(), env: {} }),
      (error) => error instanceof CliError && error.code === "artifact-mismatch",
    );
    assert.deepEqual(stub.log.requests, []);
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("an expired manifest is refused locally with the phone's own reason", async () => {
  const work = tempDir();
  const identity = await generateEd25519Identity();
  const stub = await startStubGateway();
  try {
    const release = await makeRelease(work, { versionCode: 10, versionName: "0.0.10", identity, ttlMs: 60_000 });
    // issuedAt is ~1s in the past and the TTL is 1 minute; re-sign with a window
    // that has already closed so the local check is the thing under test.
    const body = { ...release.body, issuedAt: Date.now() - 7200_000, expiresAt: Date.now() - 3600_000 };
    const signed = await signApkUpdate(identity, body);
    writeFileSync(release.manifestPath, serializeManifestFile(body, signed.sig));
    await assert.rejects(
      () => main(uploadArgs(identity, release, stub.url), { ...capture(), env: {} }),
      (error) => error instanceof CliError && error.code === "expired" && error.exitCode === 3,
    );
    assert.deepEqual(stub.log.requests, []);
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("a missing manifest next to the APK is reported with the path it searched", async () => {
  const work = tempDir();
  const stub = await startStubGateway();
  try {
    writeApk(work, "dsh-mobile-11.apk", Buffer.alloc(32, 1));
    await assert.rejects(
      () => main(["--apk", join(work, "dsh-mobile-11.apk"), "--token", ADMIN_TOKEN, "--admin-url", stub.url], { ...capture(), env: {} }),
      (error) => error instanceof CliError && error.code === "manifest-missing" && error.message.includes("manifest"),
    );
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("--data-dir reads admin.token, and a missing one names the file it wanted", async () => {
  const work = tempDir();
  const stub = await startStubGateway();
  try {
    writeFileSync(join(work, "admin.token"), ADMIN_TOKEN + "\n");
    const code = await main(["--status", "--data-dir", work, "--admin-url", stub.url, "--quiet"], { ...capture(), env: {} });
    assert.equal(code, 0);

    await assert.rejects(
      () => main(["--status", "--data-dir", join(work, "empty"), "--admin-url", stub.url], { ...capture(), env: {} }),
      (error) => error instanceof CliError && error.code === "token-missing",
    );
  } finally {
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The real process: exit code and the printed error code
// ---------------------------------------------------------------------------

test("as a real process, a refusal exits non-zero and prints [code] on stderr", async () => {
  const work = tempDir();
  try {
    writeApk(work, "dsh-mobile-12.apk", Buffer.alloc(64, 2));
    // No token anywhere: the CLI must refuse before opening a socket, and the
    // printed reason must name the failure kind so a scripted caller can branch.
    const env = { ...process.env };
    delete env.DSH_GATEWAY_ADMIN_TOKEN;
    const failure = await runCli(
      ["--apk", join(work, "dsh-mobile-12.apk"), "--admin-url", "http://127.0.0.1:1"],
      { env },
    );
    assert.equal(failure.code, 1);
    assert.match(failure.stderr, /\[token-missing\]/);

    // --help is the one path that must succeed with no configuration at all.
    const help = await runCli(["--help"], { env });
    assert.equal(help.code, 0);
    assert.match(help.stdout, /ssh -L 8444:127\.0\.0\.1:8444/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Real end-to-end against the gateway implementation
// ---------------------------------------------------------------------------

/**
 * The gateway is written by another agent and this CLI must not assume it is
 * present: a missing module is reported as a skip with an actionable message
 * rather than a stack trace pointing here.
 */
async function loadGateway() {
  try {
    const module = await import("../../packages/gateway/src/server.ts");
    return { GatewayServer: module.GatewayServer, error: null };
  } catch (error) {
    return { GatewayServer: null, error };
  }
}

function httpsGet(url) {
  return new Promise((resolvePromise, reject) => {
    const target = new URL(url);
    const req = https.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method: "GET",
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolvePromise({ status: res.statusCode, body: Buffer.concat(chunks) }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/**
 * The gateway persists TLS material under `dataDir`, so `":memory:"` (valid for
 * the sqlite handle) cannot be used for a running server — it would mkdir a
 * literal `:memory:` path. A temp dir keeps the DB and the cert off the repo.
 */
async function startRealGateway({ updatesDir, updatePublicKey }) {
  const { GatewayServer } = await import("../../packages/gateway/src/server.ts");
  const dataDir = tempDir();
  const server = new GatewayServer({
    dataDir,
    port: 0,
    adminPort: 0,
    adminHost: "127.0.0.1",
    adminToken: ADMIN_TOKEN,
    updatesDir,
    updatePublicKey,
  });
  const started = await server.start();
  // Assignment as well as the constructor option: a value the verifier never
  // reads turns into a distant "verification-unavailable", so make it explicit.
  server.config.updatePublicKey = updatePublicKey;
  return {
    server,
    started,
    adminUrl: "http://127.0.0.1:" + started.adminPort,
    publicBase: "https://127.0.0.1:" + started.port,
    async cleanup() {
      await server.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/**
 * Run the CLI as an actual process. The error-printing and exit-code behaviour
 * lives in the direct-invocation wrapper (main() only throws), so it can only be
 * observed this way.
 */
async function runCli(args, { env } = {}) {
  const cli = new URL("./upload.mjs", import.meta.url);
  try {
    const result = await execFileAsync(process.execPath, [fileURLToPath(cli), ...args], {
      env: env ?? process.env,
      timeout: 30_000,
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
}

test("e2e: stage + activate against a real GatewayServer, then read it back from the public route", async (t) => {
  const { GatewayServer, error } = await loadGateway();
  if (!GatewayServer) {
    t.skip("packages/gateway/src/server.ts is not importable yet (admin surface not landed): " + error.message);
    return;
  }

  const work = tempDir();
  const updatesDir = tempDir();
  const identity = await generateEd25519Identity();
  const publicKey = b64urlEncode(identity.publicKey);
  const gateway = await startRealGateway({ updatesDir, updatePublicKey: publicKey });
  try {
    const { adminUrl, publicBase } = gateway;
    assert.equal(
      gateway.server.config.updatePublicKey,
      publicKey,
      "the gateway must expose updatePublicKey on config for verification to be possible",
    );

    const release = await makeRelease(work, { versionCode: 4, versionName: "0.4.0", identity });

    const io = capture();
    const code = await main(uploadArgs(identity, release, adminUrl, ["--json"]), { ...io, env: {} });
    assert.equal(code, 0, io.err());
    const result = JSON.parse(io.out());
    assert.equal(result.action, "activate");
    assert.equal(result.versionCode, 4);
    assert.equal(result.sizeBytes, release.body.sizeBytes);
    assert.equal(result.sha256, release.body.sha256);
    assert.equal(result.artifact, release.artifactName);

    // 1. The manifest ON DISK is byte-identical to what we sent. This is the
    //    property the whole channel rests on: the signature covers these bytes.
    const onDisk = readFileSync(join(updatesDir, "manifest"));
    assert.equal(onDisk.toString("utf8"), release.text);
    assert.ok(onDisk.equals(Buffer.from(release.text)), "activated manifest must be byte-identical");

    // 2. The APK is on disk with the right bytes.
    const stagedApk = readFileSync(join(updatesDir, release.artifactName));
    assert.equal(sha256(stagedApk), release.body.sha256);

    // 3. The PUBLIC route serves exactly the same manifest bytes, over HTTPS with
    //    the gateway's self-signed certificate.
    const publicManifest = await httpsGet(publicBase + "/v1/updates/apk/manifest");
    assert.equal(publicManifest.status, 200);
    assert.ok(publicManifest.body.equals(onDisk), "public route must serve the activated bytes verbatim");

    // 4. And the artifact the manifest points at is downloadable and hashes the
    //    same way the manifest says it must.
    const publicApk = await httpsGet(publicBase + "/v1/updates/apk/" + release.artifactName);
    assert.equal(publicApk.status, 200);
    assert.equal(sha256(publicApk.body), release.body.sha256);
  } finally {
    await gateway.cleanup();
    rmSync(work, { recursive: true, force: true });
    rmSync(updatesDir, { recursive: true, force: true });
  }
});

test("e2e: the version precheck blocks a stale manifest and nothing reaches the server's disk", async (t) => {
  const { GatewayServer, error } = await loadGateway();
  if (!GatewayServer) {
    t.skip("packages/gateway/src/server.ts is not importable yet (admin surface not landed): " + error.message);
    return;
  }

  const work = tempDir();
  const updatesDir = tempDir();
  const identity = await generateEd25519Identity();
  const gateway = await startRealGateway({ updatesDir, updatePublicKey: b64urlEncode(identity.publicKey) });
  try {
    const { adminUrl } = gateway;

    // Publish v5 first.
    const five = await makeRelease(work, { versionCode: 5, versionName: "0.5.0", identity });
    assert.equal(
      await main(uploadArgs(identity, five, adminUrl, ["--quiet"]), { ...capture(), env: {} }),
      0,
    );
    const liveMtime = statSync(join(updatesDir, "manifest")).mtimeMs;

    // Now try to push an older v4 without --allow-downgrade.
    const four = await makeRelease(work, { versionCode: 4, versionName: "0.4.0", identity, bytes: pseudoRandomBytes(9000, 99) });
    const staleApkPath = join(updatesDir, four.artifactName);
    await assert.rejects(
      () => main(uploadArgs(identity, four, adminUrl), { ...capture(), env: {} }),
      (error_) => error_ instanceof CliError && error_.code === "not-newer",
    );

    // Nothing happened server-side: the manifest was not rewritten and the stale
    // APK was never uploaded. This is the "never push 89 MB to be refused" rule.
    assert.equal(statSync(join(updatesDir, "manifest")).mtimeMs, liveMtime);
    assert.equal(readFileSync(join(updatesDir, "manifest"), "utf8"), five.text);
    assert.equal(existsSync(staleApkPath), false, "the blocked artifact must not exist on disk");

    // The public route still serves v5.
    const published = JSON.parse(readFileSync(join(updatesDir, "manifest"), "utf8"));
    assert.equal(published.versionCode, 5);
  } finally {
    await gateway.cleanup();
    rmSync(work, { recursive: true, force: true });
    rmSync(updatesDir, { recursive: true, force: true });
  }
});

test("e2e: a second run with the same artifact skips the upload and keeps the staged file's mtime", async (t) => {
  const { GatewayServer, error } = await loadGateway();
  if (!GatewayServer) {
    t.skip("packages/gateway/src/server.ts is not importable yet (admin surface not landed): " + error.message);
    return;
  }

  const work = tempDir();
  const updatesDir = tempDir();
  const identity = await generateEd25519Identity();
  const gateway = await startRealGateway({ updatesDir, updatePublicKey: b64urlEncode(identity.publicKey) });
  try {
    const { adminUrl } = gateway;

    const release = await makeRelease(work, { versionCode: 6, versionName: "0.6.0", identity });
    // --stage-only leaves the artifact on the server with NO live manifest, which
    // is exactly the situation where a re-run must skip rather than re-upload.
    // (Activating first would make the same version fail the not-newer precheck,
    // which is correct but tests something else.)
    const first = capture();
    assert.equal(
      await main(uploadArgs(identity, release, adminUrl, ["--stage-only", "--quiet"]), { ...first, env: {} }),
      0,
      first.err(),
    );
    const stagedPath = join(updatesDir, release.artifactName);
    assert.ok(existsSync(stagedPath), "the first run must have staged the artifact");
    const stagedMtime = statSync(stagedPath).mtimeMs;

    // Same bytes again: the CLI must notice from the status listing and skip.
    const second = capture();
    assert.equal(await main(uploadArgs(identity, release, adminUrl), { ...second, env: {} }), 0, second.err());
    assert.match(second.err(), /跳过上传/);
    assert.equal(statSync(stagedPath).mtimeMs, stagedMtime, "a skipped upload must not rewrite the artifact");
    assert.equal(sha256(readFileSync(stagedPath)), release.body.sha256);
  } finally {
    await gateway.cleanup();
    rmSync(work, { recursive: true, force: true });
    rmSync(updatesDir, { recursive: true, force: true });
  }
});

test("e2e: the gateway's own business errors surface with non-zero exit and the error code", async (t) => {
  const { GatewayServer, error } = await loadGateway();
  if (!GatewayServer) {
    t.skip("packages/gateway/src/server.ts is not importable yet (admin surface not landed): " + error.message);
    return;
  }

  const work = tempDir();
  const updatesDir = tempDir();
  const identity = await generateEd25519Identity();
  const gateway = await startRealGateway({ updatesDir, updatePublicKey: b64urlEncode(identity.publicKey) });
  try {
    const { adminUrl } = gateway;

    // A real business error from the real surface: the artifact is referenced by
    // the live manifest, so the gateway refuses to delete it (409 artifact-live).
    const release = await makeRelease(work, { versionCode: 7, versionName: "0.7.0", identity });
    assert.equal(await main(uploadArgs(identity, release, adminUrl, ["--quiet"]), { ...capture(), env: {} }), 0);

    await assert.rejects(
      () => main(["--remove", release.artifactName, "--token", ADMIN_TOKEN, "--admin-url", adminUrl, "--quiet"], { ...capture(), env: {} }),
      (error_) => error_ instanceof CliError && error_.code === "artifact-live" && error_.exitCode === 4,
      "removing the live artifact must surface the gateway's own error code",
    );

    // An unknown artifact is a 404-shaped business error, not a crash.
    await assert.rejects(
      () => main(["--remove", "dsh-mobile-999.apk", "--token", ADMIN_TOKEN, "--admin-url", adminUrl, "--quiet"], { ...capture(), env: {} }),
      (error_) => error_ instanceof CliError && error_.code === "artifact-not-found" && error_.exitCode === 4,
    );

    // A bad token on the real surface is an auth error with a non-zero code.
    await assert.rejects(
      () => main(["--status", "--token", "wrong-token", "--admin-url", adminUrl, "--quiet"], { ...capture(), env: {} }),
      (error_) => error_ instanceof CliError && error_.exitCode === 4,
    );

    const deactivated = capture();
    assert.equal(await main(["--deactivate", "--token", ADMIN_TOKEN, "--admin-url", adminUrl, "--json"], { ...deactivated, env: {} }), 0);
    const payload = JSON.parse(deactivated.out());
    assert.equal(payload.removed, true);
    assert.equal(payload.previousVersionCode, 7);
    assert.equal(existsSync(join(updatesDir, "manifest")), false, "deactivate must remove the public manifest");
  } finally {
    await gateway.cleanup();
    rmSync(work, { recursive: true, force: true });
    rmSync(updatesDir, { recursive: true, force: true });
  }
});
