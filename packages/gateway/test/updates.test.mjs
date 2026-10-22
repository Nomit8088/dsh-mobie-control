/**
 * Public APK update distribution (docs/protocol.md §15).
 *
 * The two properties that matter here are not "does it serve files" but:
 *  - the manifest is returned BYTE-FOR-BYTE, because the release signature was
 *    made over the exact canonical JSON; any re-serialization breaks verification
 *    on the phone;
 *  - no name shape can make the handler read outside the publish directory.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UpdateRoutes } from "../src/updates.ts";
import { GatewayDb } from "../src/db.ts";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "gw-updates-"));
}

/** Minimal db stand-in: the routes only ever record audit lines. */
function fakeDb() {
  const audits = [];
  return { audits, recordAudit(kind, actor, subject, detail) { audits.push({ kind, subject }); } };
}

async function withServer(updatesDir, run) {
  const handler = new UpdateRoutes({ updatesDir, db: fakeDb() });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void handler.handle(req, res, url.pathname).then((handled) => {
      if (handled) return;
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "fell-through" }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function get(url, method = "GET") {
  const response = await fetch(url, { method });
  const body = method === "HEAD" ? "" : await response.text();
  return {
    status: response.status,
    body,
    headers: {
      type: response.headers.get("content-type"),
      length: response.headers.get("content-length"),
      cache: response.headers.get("cache-control"),
      nosniff: response.headers.get("x-content-type-options"),
    },
  };
}

const MANIFEST_TEXT = JSON.stringify({
  v: "dshmobile/update-apk/v1",
  kind: "apk-update",
  versionCode: 7,
  versionName: "0.1.7",
  fileUrl: "/v1/updates/apk/dsh-mobile-7.apk",
  sha256: "b".repeat(64),
  sizeBytes: 88_000_000,
  issuedAt: 1_760_000_000_000,
  expiresAt: 1_760_604_800_000,
  notes: "带空格与 中文 的发布说明",
});

test("the manifest is served byte-for-byte, exactly as signed", async () => {
  const dir = tempDir();
  try {
    // Odd whitespace on purpose: a handler that re-parsed and re-stringified the
    // JSON would normalise it away and silently break the phone's signature check.
    writeFileSync(join(dir, "manifest"), "  " + MANIFEST_TEXT + "\n");
    await withServer(dir, async (base) => {
      const res = await get(base + "/v1/updates/apk/manifest");
      assert.equal(res.status, 200);
      assert.equal(res.body, "  " + MANIFEST_TEXT + "\n");
      assert.equal(res.headers.type, "application/json; charset=utf-8");
      assert.equal(res.headers.length, String(Buffer.byteLength("  " + MANIFEST_TEXT + "\n")));
      assert.equal(res.headers.cache, "no-cache");
      assert.equal(res.headers.nosniff, "nosniff");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an artifact is served with the APK media type and a long cache", async () => {
  const dir = tempDir();
  try {
    const apk = Buffer.alloc(4096, 0x5a);
    writeFileSync(join(dir, "dsh-mobile-7.apk"), apk);
    await withServer(dir, async (base) => {
      const res = await get(base + "/v1/updates/apk/dsh-mobile-7.apk");
      assert.equal(res.status, 200);
      assert.equal(res.headers.type, "application/vnd.android.package-archive");
      assert.equal(res.headers.length, "4096");
      assert.equal(res.headers.cache, "public, max-age=86400");
      assert.equal(Buffer.from(res.body, "latin1").equals(apk), true);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nothing published yields 404, and unknown paths still fall through", async () => {
  const dir = tempDir();
  try {
    await withServer(dir, async (base) => {
      const missing = await get(base + "/v1/updates/apk/manifest");
      assert.equal(missing.status, 404);
      assert.deepEqual(JSON.parse(missing.body), { error: "not-published" });
      // Not an update path at all: the caller must be able to keep routing.
      const other = await get(base + "/health");
      assert.equal(other.status, 404);
      assert.deepEqual(JSON.parse(other.body), { error: "fell-through" });
      // A non-APK update subpath is answered here, not passed on.
      const wrong = await get(base + "/v1/updates/js/manifest");
      assert.equal(wrong.status, 404);
      assert.deepEqual(JSON.parse(wrong.body), { error: "not-published" });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every traversal shape is refused before the filesystem is consulted", async () => {
  const dir = tempDir();
  const outside = tempDir();
  try {
    writeFileSync(join(outside, "secret"), "TOP-SECRET");
    writeFileSync(join(dir, "manifest"), MANIFEST_TEXT);
    // These arrive at the artifact branch as ONE path segment and are rejected by
    // the name pattern (400) before the filesystem is consulted.
    const rejected = [
      "/v1/updates/apk/..%2fsecret",        // decodes to `../secret` inside one segment
      "/v1/updates/apk/....//secret",
      "/v1/updates/apk/%252e%252e/secret",   // double escape still holds a separator
      "/v1/updates/apk/sub/secret",
      "/v1/updates/apk/%2e%2e%5csecret",     // encoded backslash
      "/v1/updates/apk/" + "a".repeat(200),
      "/v1/updates/apk/.hidden",
      "/v1/updates/apk/secret%00",
      "/v1/updates/apk/%",                    // malformed escape
    ];
    // These are normalised away by the URL layer (WHATWG treats `%2e%2e` and `\`
    // as dot segments for special schemes), so the handler never sees an artifact
    // path. The requirement is the same either way: nothing outside is ever served.
    const normalised = [
      "/v1/updates/apk/../secret",
      "/v1/updates/apk/%2e%2e/secret",
      "/v1/updates/apk/..\\secret",
    ];
    await withServer(dir, async (base) => {
      for (const path of rejected) {
        const res = await get(base + path);
        assert.notEqual(res.body, "TOP-SECRET", `LEAKED via ${path}`);
        assert.equal(res.status, 400, `expected 400 for ${path}, got ${res.status}`);
        assert.deepEqual(JSON.parse(res.body), { error: "invalid-artifact-name" }, path);
      }
      for (const path of normalised) {
        const res = await get(base + path);
        assert.notEqual(res.body, "TOP-SECRET", `LEAKED via ${path}`);
        assert.notEqual(res.status, 200, `must not serve anything for ${path}`);
      }
      // The publish dir itself must never be listable/served as a file.
      assert.notEqual((await get(base + "/v1/updates/apk/")).status, 200);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a symlink pointing outside the publish directory is not served", async (t) => {
  const dir = tempDir();
  const outside = tempDir();
  try {
    const target = join(outside, "real.apk");
    writeFileSync(target, "OUTSIDE-PAYLOAD");
    try {
      symlinkSync(target, join(dir, "linked.apk"));
    } catch (error) {
      // Creating a symlink needs elevation on Windows (and is unavailable in some
      // sandboxes). The behaviour under test is the handler's `lstat` check, which
      // is exercised on Linux/CI; skipping here is honest, failing is not.
      if (error && (error.code === "EPERM" || error.code === "EACCES" || error.code === "ENOTSUP")) {
        t.skip("cannot create symlinks in this environment (" + error.code + ")");
        return;
      }
      throw error;
    }
    await withServer(dir, async (base) => {
      const res = await get(base + "/v1/updates/apk/linked.apk");
      assert.notEqual(res.body, "OUTSIDE-PAYLOAD");
      assert.equal(res.status, 404);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a directory is never treated as an artifact", async () => {
  const dir = tempDir();
  try {
    mkdirSync(join(dir, "nested.apk"));
    await withServer(dir, async (base) => {
      assert.equal((await get(base + "/v1/updates/apk/nested.apk")).status, 404);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HEAD answers with headers and no body", async () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, "dsh-mobile-7.apk"), Buffer.alloc(1234, 7));
    await withServer(dir, async (base) => {
      const res = await get(base + "/v1/updates/apk/dsh-mobile-7.apk", "HEAD");
      assert.equal(res.status, 200);
      assert.equal(res.body, "");
      assert.equal(res.headers.length, "1234");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST is not handled here at all (read-only endpoints)", async () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, "manifest"), MANIFEST_TEXT);
    await withServer(dir, async (base) => {
      const res = await fetch(base + "/v1/updates/apk/manifest", { method: "POST", body: "{}" });
      assert.equal(res.status, 404);
      assert.equal(await res.text(), JSON.stringify({ error: "fell-through" }));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unconfigured publish directory says so instead of reading the CWD", async () => {
  // Guards the :memory: dataDir case: a relative default would resolve against the
  // process CWD and could serve whatever happens to be there.
  await withServer("", async (base) => {
    const res = await get(base + "/v1/updates/apk/manifest");
    assert.equal(res.status, 404);
    assert.deepEqual(JSON.parse(res.body), { error: "updates-disabled" });
  });
});

test("rate limiting uses its own bucket and audits the rejection", async () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, "manifest"), MANIFEST_TEXT);
    const db = fakeDb();
    const { RateLimiter } = await import("../src/rate-limit.ts");
    const handler = new UpdateRoutes({ updatesDir: dir, db, limiter: new RateLimiter(2, 60_000) });
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      void handler.handle(req, res, url.pathname);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      const results = [];
      for (let i = 0; i < 4; i += 1) results.push((await get(`http://127.0.0.1:${port}/v1/updates/apk/manifest`)).status);
      assert.deepEqual(results.slice(0, 2), [200, 200]);
      assert.equal(results[2], 429);
      assert.equal(db.audits.length, 2, "only the rejections are audited");
      assert.equal(db.audits[0].subject, "/v1/updates/apk/manifest");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
