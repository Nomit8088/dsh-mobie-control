import assert from "node:assert/strict";
import test from "node:test";
import {
  BRIDGE_CAPABILITIES,
  CAP_DEV_PREVIEW,
  DEV_PREVIEW_LIMITS,
  DEV_PREVIEW_PATH_PREFIX,
  DEV_PREVIEW_TOKEN_HEADER,
  isValidDevPreviewId,
  isValidDevPreviewPort,
  isValidDevPreviewToken,
  normalizeDevPreviewPath,
  parseDevPreviewCloseArgs,
  parseDevPreviewCloseValue,
  parseDevPreviewOpenArgs,
  parseDevPreviewOpenValue,
  parseDevPreviewPortsArgs,
  parseDevPreviewPortsValue,
  parseDevPreviewRenewArgs,
  parseDevPreviewRenewValue,
} from "../lib/index.js";

test("dev-preview capability and constants are exported", () => {
  assert.equal(CAP_DEV_PREVIEW, "dev-preview/v1");
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_DEV_PREVIEW));
  assert.equal(DEV_PREVIEW_PATH_PREFIX, "/mobile/v3/dev-preview/");
  assert.equal(DEV_PREVIEW_TOKEN_HEADER, "x-cetus-preview-token");
});

test("port, id, token, and path validators reject unsafe values", () => {
  assert.equal(isValidDevPreviewPort(3000), true);
  assert.equal(isValidDevPreviewPort(1024), true);
  assert.equal(isValidDevPreviewPort(65535), true);
  assert.equal(isValidDevPreviewPort(1023), false);
  assert.equal(isValidDevPreviewPort(80), false);
  assert.equal(isValidDevPreviewPort(65536), false);
  assert.equal(isValidDevPreviewPort(3000.5), false);

  assert.equal(isValidDevPreviewId("dp_0123456789abcdef"), true);
  assert.equal(isValidDevPreviewId("dp_short"), false);
  assert.equal(isValidDevPreviewId("../dp_0123456789abcdef"), false);

  assert.equal(isValidDevPreviewToken("a".repeat(43)), true);
  assert.equal(isValidDevPreviewToken("short"), false);
  assert.equal(isValidDevPreviewToken("a".repeat(43) + "!"), false);

  assert.equal(normalizeDevPreviewPath(undefined), "/");
  assert.equal(normalizeDevPreviewPath(""), "/");
  assert.equal(normalizeDevPreviewPath("/"), "/");
  assert.equal(normalizeDevPreviewPath("/login?next=%2Fdashboard"), "/login?next=%2Fdashboard");
  for (const bad of [
    "http://evil.example/",
    "//evil.example/",
    "/a//b",
    "/../etc/passwd",
    "/%2e%2e/secret",
    "/%2fsecret",
    "/a\\b",
    "/page#hash",
    "/bad\r\nheader",
    "/with space",
  ]) {
    assert.throws(() => normalizeDevPreviewPath(bad), `should reject ${JSON.stringify(bad)}`);
  }
});

test("dev-preview RPC args and value parsers enforce strict schemas", () => {
  assert.deepEqual(parseDevPreviewPortsArgs({ sessionId: "s_1" }), { sessionId: "s_1" });
  assert.throws(() => parseDevPreviewPortsArgs({ sessionId: "s_1", extra: true }));

  const portsVal = parseDevPreviewPortsValue({
    candidates: [{ port: 5173, host: "127.0.0.1", status: 200, server: "Vite" }],
    allowedRanges: [{ min: 3000, max: 3999 }, { min: 5000, max: 5999 }],
  });
  assert.equal(portsVal.candidates.length, 1);
  assert.throws(() =>
    parseDevPreviewPortsValue({
      candidates: [{ port: 80, host: "127.0.0.1" }],
      allowedRanges: [],
    }),
  );
  assert.throws(() =>
    parseDevPreviewPortsValue({
      candidates: [{ port: 5173, host: "100.64.0.1" }],
      allowedRanges: [],
    }),
  );

  assert.deepEqual(parseDevPreviewOpenArgs({ sessionId: "s_1", port: 5173, path: "/app" }), {
    sessionId: "s_1",
    port: 5173,
    path: "/app",
  });
  assert.throws(() => parseDevPreviewOpenArgs({ sessionId: "s_1", port: 443 }));
  assert.throws(() => parseDevPreviewOpenArgs({ sessionId: "s_1", port: 5173, path: "//evil.com" }));

  const openVal = parseDevPreviewOpenValue({
    previewId: "dp_0123456789abcdef",
    token: "t".repeat(43),
    port: 5173,
    initialPath: "/app",
    expiresAt: Date.now() + DEV_PREVIEW_LIMITS.sessionTtlMs,
    renewAfterMs: DEV_PREVIEW_LIMITS.renewAfterMs,
  });
  assert.equal(openVal.port, 5173);
  assert.throws(() =>
    parseDevPreviewOpenValue({
      previewId: "dp_0123456789abcdef",
      token: "short",
      port: 5173,
      initialPath: "/",
      expiresAt: Date.now() + 1000,
      renewAfterMs: 500,
    }),
  );

  assert.deepEqual(parseDevPreviewRenewArgs({ previewId: "dp_0123456789abcdef" }), {
    previewId: "dp_0123456789abcdef",
  });
  assert.deepEqual(
    parseDevPreviewRenewValue({
      previewId: "dp_0123456789abcdef",
      expiresAt: 1_760_000_000_000,
      renewAfterMs: 240_000,
    }),
    {
      previewId: "dp_0123456789abcdef",
      expiresAt: 1_760_000_000_000,
      renewAfterMs: 240_000,
    },
  );
  assert.deepEqual(parseDevPreviewCloseArgs({ previewId: "dp_0123456789abcdef" }), {
    previewId: "dp_0123456789abcdef",
  });
  assert.deepEqual(parseDevPreviewCloseValue({ closed: true }), { closed: true });
});
