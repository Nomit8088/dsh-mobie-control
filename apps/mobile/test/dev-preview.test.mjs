import assert from "node:assert/strict";
import test from "node:test";
import {
  bridgeOriginFromSocketUrl,
  buildScreenshotDraftPrompt,
  detectNativeDevPreviewSupport,
  extractPreviewDisplayPath,
  isAllowedDevPreviewNavigation,
  parseManualDevPreviewInput,
} from "../src/dev-preview/policy.ts";

test("bridgeOriginFromSocketUrl derives pinned HTTPS origin strictly from wss:// URL", () => {
  assert.equal(bridgeOriginFromSocketUrl("wss://100.64.0.10:3780/mobile/v3"), "https://100.64.0.10:3780");
  assert.equal(bridgeOriginFromSocketUrl("wss://[fd7a:115c:a1e0::1]:3780/mobile/v3"), "https://[fd7a:115c:a1e0::1]:3780");
  assert.throws(() => bridgeOriginFromSocketUrl("ws://100.64.0.10:3780/mobile/v3"));
  assert.throws(() => bridgeOriginFromSocketUrl("http://127.0.0.1:3780/mobile/v3"));
});

test("isAllowedDevPreviewNavigation confines WebView strictly to the session local loopback origin", () => {
  const localOrigin = "http://127.0.0.1:48123";
  assert.equal(isAllowedDevPreviewNavigation("http://127.0.0.1:48123/", localOrigin), true);
  assert.equal(isAllowedDevPreviewNavigation("http://127.0.0.1:48123/login?next=%2Fhome#top", localOrigin), true);
  assert.equal(isAllowedDevPreviewNavigation("http://127.0.0.1:48123/__cetus_preview_auth?nonce=abc&next=%2F", localOrigin), true);

  for (const blocked of [
    "http://127.0.0.1:48124/",
    "http://localhost:48123/",
    "https://127.0.0.1:48123/",
    "https://example.com/",
    "http://100.64.0.10:3780/mobile/v3",
    "file:///etc/passwd",
    "content://media/external/images/media/1",
    "intent://scan/#Intent;end",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "about:blank",
    "http://user:pass@127.0.0.1:48123/",
  ]) {
    assert.equal(isAllowedDevPreviewNavigation(blocked, localOrigin), false, `should block ${blocked}`);
  }
});

test("extractPreviewDisplayPath hides bootstrap auth route and internal local port", () => {
  const localOrigin = "http://127.0.0.1:48123";
  assert.equal(extractPreviewDisplayPath("http://127.0.0.1:48123/dashboard?tab=2", localOrigin), "/dashboard?tab=2");
  assert.equal(
    extractPreviewDisplayPath("http://127.0.0.1:48123/__cetus_preview_auth?nonce=secret&next=%2Flogin", localOrigin),
    "/login",
  );
  assert.equal(
    extractPreviewDisplayPath("http://127.0.0.1:48123/__cetus_preview_auth?nonce=secret&next=%2F%2Fevil.com", localOrigin),
    "/",
  );
  assert.equal(extractPreviewDisplayPath("https://evil.example/x", localOrigin), "/");
});

test("parseManualDevPreviewInput validates port bounds and normalizes paths", () => {
  assert.deepEqual(parseManualDevPreviewInput("5173", ""), { ok: true, port: 5173, path: "/" });
  assert.deepEqual(parseManualDevPreviewInput("3000", "login?tab=1"), { ok: true, port: 3000, path: "/login?tab=1" });
  assert.equal(parseManualDevPreviewInput("80", "/").ok, false);
  assert.equal(parseManualDevPreviewInput("70000", "/").ok, false);
  assert.equal(parseManualDevPreviewInput("abc", "/").ok, false);
  assert.equal(parseManualDevPreviewInput("5173", "/../secret").ok, false);
  assert.equal(parseManualDevPreviewInput("5173", "//evil.com").ok, false);
});

test("buildScreenshotDraftPrompt inserts context without exceeding draft limit", () => {
  assert.deepEqual(buildScreenshotDraftPrompt("", { port: 5173, path: "/login" }, 4000), {
    text: "这是当前预览页面截图（:5173/login）：",
    truncated: false,
  });
  assert.deepEqual(buildScreenshotDraftPrompt("按钮位置偏右了", { port: 3000, path: "/" }, 4000), {
    text: "按钮位置偏右了\n\n[预览页面截图 :3000/]",
    truncated: false,
  });
  const longText = "a".repeat(3995);
  assert.deepEqual(buildScreenshotDraftPrompt(longText, { port: 3000, path: "/page" }, 4000), {
    text: longText,
    truncated: true,
  });
});

test("detectNativeDevPreviewSupport cleanly detects older APKs missing native methods", () => {
  assert.deepEqual(detectNativeDevPreviewSupport(null), {
    proxySupported: false,
    screenshotSupported: false,
  });
  assert.deepEqual(detectNativeDevPreviewSupport({}), {
    proxySupported: false,
    screenshotSupported: false,
  });
  assert.deepEqual(
    detectNativeDevPreviewSupport({
      devPreviewStart: async () => ({ localSessionId: "lp_1", localOrigin: "http://127.0.0.1:12345", bootstrapUrl: "", port: 12345 }),
      devPreviewStop: async () => true,
      captureDevPreviewScreenshot: async () => ({ uri: "file:///shot.jpg", width: 100, height: 100, byteLength: 1000, mediaType: "image/jpeg" }),
    }),
    {
      proxySupported: true,
      screenshotSupported: true,
    },
  );
});
