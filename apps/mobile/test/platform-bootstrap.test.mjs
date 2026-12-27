import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { resolvePlatformOrigin } from "../src/contracts/platform-transport.ts";

// Exercise the bundled entry point with real origin validation and no Android runtime.
const source = readFileSync(new URL("../src/bootstrap.ts", import.meta.url), "utf8");
const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText, ["exports", "require", "process"]);

function boot(origin, issuer) {
  const calls = [];
  const mocks = {
    resolvePlatformOrigin,
    PendingNotificationDeduplicator: class { clearAll() {} },
    createNativeTransport() { calls.push("transport"); },
    createNativeCrypto: () => ({ ensureIdentity: async () => { calls.push("identity"); return {}; } }),
    getNativeModule: () => ({}), resolveAppVersion: () => "test", createSecureStore: () => ({}),
    initPrivateChatSettings: async () => {}, createNativeTailnet: () => ({}), randomUUID: () => "boot",
    createNativePlatformNotificationBridge: () => ({}),
    createPlatformNotificationRuntime: () => ({ init: async () => { calls.push("notifications"); throw new Error("sensitive native failure"); } }),
  };
  const exports = {};
  load(exports, () => mocks, { env: { EXPO_PUBLIC_PLATFORM_ORIGIN: origin, EXPO_PUBLIC_PLATFORM_ID: issuer } });
  return { calls, initialize: exports.createAppDependencies };
}

test("missing or invalid platform configuration fails before device and network initialization", async () => {
  for (const [origin, issuer, message] of [
    [undefined, "issuer", /缺少平台地址或平台标识/],
    ["https://platform.example.com", "  ", /缺少平台地址或平台标识/],
    ["http://127.0.0.1:8080", "issuer", /平台地址无效/],
    ["https://platform.example.com/path", "issuer", /平台地址无效/],
  ]) {
    const { calls, initialize } = boot(origin, issuer);
    await assert.rejects(initialize(), message);
    assert.deepEqual(calls, []);
  }
});

test("valid configuration with a failed platform service never yields partial dependencies or a raw error", async () => {
  const { calls, initialize } = boot("https://platform.example.com", "issuer");
  await assert.rejects(initialize(), { message: "平台服务初始化失败，请检查设备安全存储后重试" });
  assert.deepEqual(calls, ["transport", "identity", "notifications"]);
});
