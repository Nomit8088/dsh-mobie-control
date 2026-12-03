/** Phase 1 Codex UI helpers: font scaling, copy/share fallback, and system bar insets. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

import { metrics, scaledCodexFonts } from "../src/ui/codex/palette.ts";
import { copyOrShareText, NATIVE_CLIPBOARD_MAX_CHARS } from "../src/ui/codex/copy-text.ts";

const insetsUrl = new URL("../src/ui/hooks/useScreenInsets.ts", import.meta.url).href;
const stubPrefix = "codex-phase1-test:";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === insetsUrl) {
      if (specifier === "react") return { url: `${stubPrefix}react`, shortCircuit: true };
      if (specifier === "react-native") return { url: `${stubPrefix}rn`, shortCircuit: true };
      if (specifier.endsWith("dsh-mobile-native/index.ts")) return { url: `${stubPrefix}native`, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(stubPrefix)) return next(url, context);
    const kind = url.slice(stubPrefix.length);
    const sources = {
      react: "export const useEffect = () => {}; export const useState = (v) => [typeof v === 'function' ? v() : v, () => {}];",
      rn: "export const DeviceEventEmitter = { addListener: () => ({ remove() {} }) }; export const Dimensions = { addEventListener: () => ({ remove() {} }) }; export const StatusBar = { currentHeight: 24 };",
      native: "export const getNativeModule = () => ({});",
    };
    return { format: "module", shortCircuit: true, source: sources[kind] };
  },
});

const { landscapeSymmetricPadding, resolveScreenInsets } = await import(insetsUrl);
hooks.deregister();

test("scaledCodexFonts scales every font step smoothly and guards invalid factors", () => {
  assert.deepEqual(scaledCodexFonts(1), { ...metrics.font });

  const small = scaledCodexFonts(0.9);
  const standard = scaledCodexFonts(1);
  const large = scaledCodexFonts(1.18);
  const keys = Object.keys(metrics.font);

  for (const key of keys) {
    assert.ok(small[key] < standard[key], `expected small.${key} < standard.${key}`);
    assert.ok(standard[key] < large[key], `expected standard.${key} < large.${key}`);
    assert.equal(small[key] * 2, Math.round(small[key] * 2));
    assert.equal(large[key] * 2, Math.round(large[key] * 2));
  }

  for (const badFactor of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(scaledCodexFonts(badFactor), { ...metrics.font });
  }
});

test("copyOrShareText copies valid payloads, respects NUL/size bounds, and falls back to share", async () => {
  assert.equal(await copyOrShareText(""), "empty");

  const copiedCalls = [];
  const sharedCalls = [];
  const clipboard = {
    async copy(text, expiresAt) {
      copiedCalls.push({ text, expiresAt });
    },
  };
  const share = async (text) => {
    sharedCalls.push(text);
  };

  assert.equal(await copyOrShareText("hello world", { clipboard, share, now: () => 1000 }), "copied");
  assert.deepEqual(copiedCalls, [{ text: "hello world", expiresAt: 3500 }]);
  assert.deepEqual(sharedCalls, []);

  // Exceeding native clipboard limit skips clipboard.copy and falls back to share.
  const huge = "a".repeat(NATIVE_CLIPBOARD_MAX_CHARS + 1);
  assert.equal(await copyOrShareText(huge, { clipboard, share }), "shared");
  assert.equal(copiedCalls.length, 1);
  assert.equal(sharedCalls.length, 1);

  // Embedded NUL character skips clipboard.copy and falls back to share.
  assert.equal(await copyOrShareText("abc\u0000def", { clipboard, share }), "shared");
  assert.equal(copiedCalls.length, 1);
  assert.equal(sharedCalls.length, 2);

  // Clipboard rejection falls back to share.
  const failingClipboard = {
    async copy() {
      throw new Error("clipboard busy");
    },
  };
  assert.equal(await copyOrShareText("fallback text", { clipboard: failingClipboard, share }), "shared");
  assert.equal(sharedCalls[2], "fallback text");

  // Missing or throwing fallback reports failed.
  assert.equal(await copyOrShareText("no handler", {}), "failed");
  assert.equal(
    await copyOrShareText("both fail", {
      clipboard: failingClipboard,
      share: async () => {
        throw new Error("share cancelled");
      },
    }),
    "failed",
  );
});

test("resolveScreenInsets merges StatusBar height, native insets, and safe floors", () => {
  const edges = { left: 0, right: 0 };
  assert.deepEqual(resolveScreenInsets(undefined), { top: 24, bottom: 12, ...edges });
  assert.deepEqual(resolveScreenInsets(null), { top: 24, bottom: 12, ...edges });
  assert.deepEqual(resolveScreenInsets(36), { top: 36, bottom: 12, ...edges });
  assert.deepEqual(resolveScreenInsets(24, { top: 44, bottom: 28 }), { top: 44, bottom: 28, ...edges });
  assert.deepEqual(resolveScreenInsets(36, { top: 20, bottom: 4 }), { top: 36, bottom: 12, ...edges });
  assert.deepEqual(resolveScreenInsets(-10, { top: Number.NaN, bottom: -5 }), { top: 24, bottom: 12, ...edges });
  assert.deepEqual(resolveScreenInsets(24, { top: 30, bottom: 20, left: 48, right: 18 }), { top: 30, bottom: 20, left: 48, right: 18 });
  assert.deepEqual(resolveScreenInsets(24, { left: -1, right: Number.NaN }), { top: 24, bottom: 12, ...edges });
});

test("phone landscape drops the cached status height and keeps real cutout and navigation insets", () => {
  assert.deepEqual(resolveScreenInsets(40, { landscapeFullscreen: true, left: 38, bottom: 20 }), {
    top: 0, left: 38, right: 0, bottom: 20,
  });
  assert.deepEqual(resolveScreenInsets(40, { landscapeFullscreen: true, top: 8, right: 38 }), {
    top: 8, left: 0, right: 38, bottom: 12,
  });
  assert.deepEqual(resolveScreenInsets(40, { landscapeFullscreen: false, top: 24 }), {
    top: 40, left: 0, right: 0, bottom: 12,
  });
});

test("resolveScreenInsets keeps a side camera's span separate from the navigation bar", () => {
  assert.deepEqual(resolveScreenInsets(40, {
    landscapeFullscreen: true,
    left: 36,
    right: 48,
    bottom: 20,
    barLeft: 0,
    barRight: 48,
    cutoutLeft: 36,
    cutoutRight: 0,
    cutoutLeftSpanTop: 140,
    cutoutLeftSpanBottom: 180,
  }), {
    top: 0, left: 36, right: 48, bottom: 20,
    barLeft: 0, barRight: 48, cutoutLeft: 36, cutoutRight: 0,
    cutoutLeftSpanTop: 140, cutoutLeftSpanBottom: 180,
  });
  assert.deepEqual(resolveScreenInsets(0, {
    landscapeFullscreen: true,
    cutoutLeft: 20,
    cutoutLeftSpanTop: 10,
    cutoutLeftSpanBottom: 10,
  }).cutoutLeftSpanTop, undefined);
});

test("landscape chat ignores the camera and keeps a side navigation bar", () => {
  const center = resolveScreenInsets(0, {
    landscapeFullscreen: true,
    left: 36,
    right: 48,
    barLeft: 0,
    barRight: 48,
    cutoutLeft: 36,
    cutoutRight: 0,
    cutoutLeftSpanTop: 140,
    cutoutLeftSpanBottom: 180,
  });
  assert.deepEqual(landscapeSymmetricPadding(center), { paddingLeft: 0, paddingRight: 48 });
  const cameraOnly = resolveScreenInsets(0, {
    landscapeFullscreen: true,
    left: 36,
    cutoutLeft: 36,
    cutoutRight: 0,
    barLeft: 0,
    barRight: 0,
  });
  assert.deepEqual(landscapeSymmetricPadding(cameraOnly), { paddingLeft: 0, paddingRight: 0 });
  const legacy = resolveScreenInsets(40, { landscapeFullscreen: true, left: 38, bottom: 20 });
  assert.deepEqual(landscapeSymmetricPadding(legacy), { paddingLeft: 0, paddingRight: 0 });
});
