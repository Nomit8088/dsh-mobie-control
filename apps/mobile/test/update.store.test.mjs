/**
 * Store-level APK update flow (docs/shared/protocol.md §15).
 *
 * The security-relevant claim these tests defend: a manifest the app cannot
 * authenticate NEVER produces a download or an install. So most cases below are
 * "should refuse" cases, and each asserts the native download was never called.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createAppStore } from "../src/store/store.ts";
import {
  UPDATE_MANIFEST_VERSION,
  signApkUpdate,
  verifyText,
} from "@dsh-mobile/protocol";
import { generateEd25519Identity } from "../../../packages/mobile-protocol/src/sign.ts";
import { b64urlDecode } from "../../../packages/mobile-protocol/src/util.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));

const BUILD = { packageName: "dev.dshmobile.app", versionCode: 4, versionName: "0.1.4" };
/**
 * A fake update bridge that records every call, so "was a download attempted?"
 * is an assertion rather than an inference.
 */
function makeUpdateBridge({ manifest, status = 200, download } = {}) {
  const calls = { manifest: [], download: [], install: [], clear: [] };
  return {
    calls,
    async getBuildInfo() {
      return BUILD;
    },
    async requestManifest(...args) {
      calls.manifest.push(args);
      return { status, json: manifest ?? undefined };
    },
    async downloadApk(input) {
      calls.download.push(input);
      if (download !== undefined) return download;
      return { path: "/cache/updates/x.apk", sizeBytes: manifest.sizeBytes, sha256: manifest.sha256 };
    },
    async installApk(path) {
      calls.install.push(path);
    },
    async clearDownloads() {
      calls.clear.push(true);
    },
  };
}

/** Verifier bound to the REAL release key path, so the trust chain is not faked. */
function makeVerifier() {
  return async (publicKeyB64url, context, signatureB64url) =>
    verifyText(b64urlDecode(publicKeyB64url), context, signatureB64url);
}

async function manifestFor(identity, overrides = {}) {
  const body = {
    v: UPDATE_MANIFEST_VERSION,
    kind: "apk-update",
    versionCode: 7,
    versionName: "0.1.7",
    fileUrl: "/v1/updates/apk/dsh-mobile-7.apk",
    sha256: "e".repeat(64),
    sizeBytes: 1024,
    issuedAt: Date.now() - 1000,
    expiresAt: Date.now() + 86_400_000,
    notes: "修复若干问题",
    ...overrides,
  };
  return signApkUpdate(identity, body);
}

function makeDeps(update, { verify } = {}) {
  return { update, verifyUpdateSignature: verify };
}

async function fixture({ manifest, update, verify } = {}) {
  const updateBridge = makeUpdateBridge({ manifest, ...(update ?? {}) });
  const deps = makeDeps(updateBridge, { verify: verify ?? makeVerifier() });
  const store = createAppStore(deps);
  await store.getState().initializeUpdates();
  await tick();
  return { store, updateBridge, state: () => store.getState() };
}

test("a manifest signed by a key the app does NOT pin is refused", async () => {
  // The app pins UPDATE_SIGNING_PUBLIC_KEY at build time. A feed signed by any
  // other key (an attacker, or a developer using the wrong secrets dir) must be
  // refused before any download. The matching positive path (a manifest signed by
  // the real pinned key) is covered in packages/mobile-protocol/test/update.test.mjs,
  // where the test can hold the pinned private key.
  const foreign = await generateEd25519Identity();
  const manifest = await manifestFor(foreign);
  const { state, updateBridge } = await fixture({ manifest });
  const status = await state().checkForUpdate();
  assert.equal(status.kind, "failed");
  assert.match(status.message, /签名校验失败/);
  assert.equal(updateBridge.calls.download.length, 0, "must never download an unauthenticated manifest");
});

test("a tampered manifest is refused and never downloaded", async () => {
  const identity = await generateEd25519Identity();
  const manifest = await manifestFor(identity, { versionCode: 9 });
  // Swap the artifact AFTER signing (classic compromised-gateway move).
  const tampered = { ...manifest, fileUrl: "/v1/updates/apk/evil.apk" };
  const { state, updateBridge } = await fixture({ manifest: tampered, verify: makeVerifier() });
  const status = await state().checkForUpdate();
  // Signed by a key the app does not pin, so the signature check fails first.
  assert.equal(status.kind, "failed");
  assert.equal(updateBridge.calls.download.length, 0);
  assert.equal(updateBridge.calls.install.length, 0);
});

test("checking asks the configured Gateway without a manual source", async () => {
  const manifest = await manifestFor(await generateEd25519Identity());
  const { state, updateBridge } = await fixture({ manifest, verify: async () => true });
  assert.equal((await state().checkForUpdate()).kind, "available");
  assert.deepEqual(updateBridge.calls.manifest, [[]]);
});

test("an equal or older Gateway release offers no download", async () => {
  const identity = await generateEd25519Identity();
  for (const versionCode of [BUILD.versionCode, BUILD.versionCode - 1]) {
    const manifest = await manifestFor(identity, { versionCode });
    const { state, updateBridge } = await fixture({ manifest, verify: async () => true });
    assert.equal((await state().checkForUpdate()).kind, "up-to-date");
    assert.equal((await state().downloadAndInstallUpdate()).kind, "up-to-date");
    assert.equal(updateBridge.calls.download.length, 0);
  }
});

test("an authenticated manifest outside the Gateway APK route is refused", async () => {
  const manifest = await manifestFor(await generateEd25519Identity(), { fileUrl: "/unrelated.apk" });
  const { state, updateBridge } = await fixture({ manifest, verify: async () => true });
  assert.equal((await state().checkForUpdate()).kind, "failed");
  assert.equal((await state().downloadAndInstallUpdate()).kind, "failed");
  assert.equal(updateBridge.calls.download.length, 0);
});

test("404 from the Gateway means no update is available", async () => {
  const { state } = await fixture({ manifest: null, update: { status: 404 } });
  const status = await state().checkForUpdate();
  assert.equal(status.kind, "up-to-date");
});

test("a build without the update bridge reports unsupported instead of failing oddly", async () => {
  const store = createAppStore({});
  await store.getState().initializeUpdates();
  await tick();
  assert.equal(store.getState().updateSupported, false);
  const status = await store.getState().checkForUpdate();
  assert.equal(status.kind, "failed");
  assert.match(status.message, /不支持在线更新/);
});

test("install is only reached after a verified download whose digest matches", async () => {
  // Drives the success path with an injected verifier that approves, to prove the
  // ORDER and the digest cross-check — the signature maths itself is covered in
  // the protocol package's update tests.
  const identity = await generateEd25519Identity();
  const manifest = await manifestFor(identity);
  const updateBridge = makeUpdateBridge({
    manifest,
    download: { path: "/cache/updates/dsh-mobile-7.apk", sizeBytes: manifest.sizeBytes, sha256: manifest.sha256 },
  });
  // Approve everything: this test is about ordering + digest cross-check.
  const store = createAppStore(makeDeps(updateBridge, { verify: async () => true }));
  await store.getState().initializeUpdates();
  await tick();
  const ready = await store.getState().downloadAndInstallUpdate();
  assert.equal(ready.kind, "ready-to-install");
  assert.equal(updateBridge.calls.clear.length, 0, "normal download preserves resumable partials");
  assert.equal(updateBridge.calls.download.length, 1);
  assert.equal(updateBridge.calls.install.length, 1);
  assert.deepEqual(updateBridge.calls.download[0], {
    fileUrl: manifest.fileUrl, expectedSha256: manifest.sha256, expectedSizeBytes: manifest.sizeBytes,
  });
});

test("a native download whose digest disagrees is never installed", async () => {
  const identity = await generateEd25519Identity();
  const manifest = await manifestFor(identity);
  const updateBridge = makeUpdateBridge({
    manifest,
    // Native reports a DIFFERENT digest (a regression or a swapped file).
    download: { path: "/cache/updates/x.apk", sizeBytes: manifest.sizeBytes, sha256: "f".repeat(64) },
  });
  const store = createAppStore(makeDeps(updateBridge, { verify: async () => true }));
  await store.getState().initializeUpdates();
  await tick();
  const status = await store.getState().downloadAndInstallUpdate();
  assert.equal(status.kind, "failed");
  assert.equal(updateBridge.calls.install.length, 0, "an unverified file must never reach the installer");
});

async function updateFlow(overrides = {}, verifyUpdateSignature = async () => true) {
  const manifest = await manifestFor(await generateEd25519Identity());
  const bridge = Object.assign(makeUpdateBridge({ manifest }), overrides);
  const deps = makeDeps(bridge, { verify: verifyUpdateSignature });
  const makeStore = () => createAppStore(deps);
  const store = makeStore();
  await store.getState().initializeUpdates();
  return { store, bridge, manifest, makeStore, deps };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function snapshotFor(input, extra = {}) {
  return { ...input, status: "downloading", receivedBytes: 512, totalBytes: input.expectedSizeBytes, bytesPerSecond: 256, ...extra };
}

function nativeEvents() {
  const listeners = new Set();
  let snapshot = null;
  return {
    subscribeDownloadState(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async getDownloadState() { return snapshot; },
    emit(value) { snapshot = value; for (const listener of listeners) listener(value); },
    listeners,
  };
}

test("optional native startup errors leave updates manually usable and retry observation on foreground", async () => {
  let buildReads = 0;
  let snapshotReads = 0;
  let subscriptions = 0;
  const events = nativeEvents();
  const bridge = Object.assign(makeUpdateBridge({ status: 404 }), {
    async getBuildInfo() {
      if (++buildReads === 1) throw new Error("build information temporarily unavailable");
      return BUILD;
    },
    getDownloadState() {
      if (++snapshotReads === 1) throw new Error("download snapshot temporarily unavailable");
      return events.getDownloadState();
    },
    subscribeDownloadState(listener) {
      if (++subscriptions === 1) throw new Error("update listener temporarily unavailable");
      return events.subscribeDownloadState(listener);
    },
  });
  const store = createAppStore({ ...makeDeps(bridge, { verify: makeVerifier() }), appVersion: "0.7.3" });
  assert.equal(store.getState().appVersion, "0.7.3");
  assert.equal(store.getState().updateSupported, true);
  await store.getState().initializeUpdates();
  assert.deepEqual([buildReads, snapshotReads, subscriptions], [1, 1, 1]);
  assert.equal(store.getState().appBuild, undefined);
  assert.equal(store.getState().updateStatus.kind, "idle");
  assert.deepEqual(bridge.calls, { manifest: [], download: [], install: [], clear: [] });
  assert.equal((await store.getState().checkForUpdate()).kind, "up-to-date");
  assert.equal(store.getState().appBuild, BUILD);
  store.getState().setForeground(false);
  store.getState().setForeground(true);
  await tick();
  assert.deepEqual([buildReads, snapshotReads, subscriptions], [2, 2, 2]);
  assert.equal(events.listeners.size, 1);
  store.getState().dispose();
  assert.equal(events.listeners.size, 0);
});

test("optional update initialization is shared and disposal discards pending native reads", async () => {
  const build = deferred();
  const snapshot = deferred();
  let buildReads = 0;
  let snapshotReads = 0;
  let subscriptions = 0;
  let unsubscriptions = 0;
  const bridge = Object.assign(makeUpdateBridge(), {
    getBuildInfo() { buildReads++; return build.promise; },
    getDownloadState() { snapshotReads++; return snapshot.promise; },
    subscribeDownloadState() {
      subscriptions++;
      return () => { unsubscriptions++; throw new Error("listener already removed by native module"); };
    },
  });
  const store = createAppStore(makeDeps(bridge, { verify: makeVerifier() }));
  const first = store.getState().initializeUpdates();
  assert.equal(store.getState().initializeUpdates(), first);
  await tick();
  assert.deepEqual([buildReads, snapshotReads, subscriptions], [1, 1, 1]);
  const beforeDisposal = store.getState();
  store.getState().dispose();
  store.getState().dispose();
  assert.equal(unsubscriptions, 1);
  build.resolve(BUILD);
  snapshot.resolve(snapshotFor({ fileUrl: "/v1/updates/apk/fixture.apk", expectedSha256: "a".repeat(64), expectedSizeBytes: 1024 }));
  await first;
  assert.equal(store.getState(), beforeDisposal);
  assert.deepEqual(bridge.calls, { manifest: [], download: [], install: [], clear: [] });
});

test("a foreground refresh supersedes an older startup download snapshot", async () => {
  const startup = deferred();
  let reads = 0;
  const bridge = Object.assign(makeUpdateBridge(), {
    getDownloadState: () => ++reads === 1 ? startup.promise : Promise.resolve(null),
  });
  const store = createAppStore(makeDeps(bridge, { verify: makeVerifier() }));
  const initialization = store.getState().initializeUpdates();
  await tick();
  store.getState().setForeground(false);
  store.getState().setForeground(true);
  await tick();
  assert.equal(reads, 2);
  startup.resolve(snapshotFor({ fileUrl: "/v1/updates/apk/fixture.apk", expectedSha256: "a".repeat(64), expectedSizeBytes: 1024 }));
  await initialization;
  assert.equal(store.getState().updateStatus.kind, "idle");
  store.getState().dispose();
});

test("dismissing installer keeps an offline-capable install action and never downloads twice", async () => {
  const { store, bridge } = await updateFlow();
  const state = () => store.getState();
  await state().downloadAndInstallUpdate();
  // No connection or gateway is required to reopen a cached installer.
  await state().checkForUpdate();
  assert.equal(state().updateStatus.kind, "ready-to-install", "checking cannot hide the cached installer");
  await state().installDownloadedUpdate();
  await state().downloadAndInstallUpdate();
  assert.equal(bridge.calls.install.length, 3);
  assert.equal(bridge.calls.download.length, 1);
  assert.equal(bridge.calls.manifest.length, 1);
  store.getState().dispose();
});

test("redownload preflight failures retain the old offline installer", async () => {
  let approve = true;
  const { store, bridge } = await updateFlow({}, async () => approve);
  await store.getState().downloadAndInstallUpdate();
  approve = false;
  let result = await store.getState().downloadAndInstallUpdate({ redownload: true });
  assert.equal(result.kind, "ready-to-install", "a rejected fresh manifest cannot hide the old artifact");
  assert.match(result.message, /仍可安装/);
  approve = true;
  bridge.requestManifest = async () => { throw new Error("network offline"); };
  result = await store.getState().downloadAndInstallUpdate({ redownload: true });
  assert.equal(result.kind, "ready-to-install", "a fetch error preserves the artifact");
  result = await store.getState().downloadAndInstallUpdate({ redownload: true });
  assert.equal(result.kind, "ready-to-install", "no gateway still permits the cached install");
  await store.getState().installDownloadedUpdate();
  assert.equal(bridge.calls.install.length, 2);
  assert.equal(bridge.calls.download.length, 1);
  assert.equal(bridge.calls.clear.length, 0);
  store.getState().dispose();
});

test("permission settings and installer failures retain the APK for another attempt", async () => {
  let fail = true;
  const { store, bridge } = await updateFlow({ async installApk(path) {
    if (fail) throw Object.assign(new Error("allow unknown sources"), { code: "ERR_UPDATE_INSTALL_PERMISSION" });
    bridge.calls.install.push(path);
  } });
  const first = await store.getState().downloadAndInstallUpdate();
  assert.equal(first.kind, "ready-to-install");
  assert.match(first.message, /允许安装/);
  fail = false;
  await store.getState().installDownloadedUpdate();
  assert.equal(bridge.calls.download.length, 1);
  assert.equal(bridge.calls.install.length, 1);
  assert.equal(store.getState().updateStatus.message, undefined);
  store.getState().dispose();
});

test("progress survives background/disconnection and completion does not launch a background installer", async () => {
  const events = nativeEvents();
  const pending = deferred();
  const { store, bridge, manifest } = await updateFlow(events);
  bridge.downloadApk = async (input) => { bridge.calls.download.push(input); return pending.promise; };
  const running = store.getState().downloadAndInstallUpdate();
  await tick();
  const input = bridge.calls.download[0];
  assert.ok(input);
  events.emit(snapshotFor(input));
  assert.equal(store.getState().updateStatus.receivedBytes, 512);
  assert.equal(store.getState().updateStatus.bytesPerSecond, 256);
  // A stale task cannot redirect progress from the authenticated artifact.
  events.emit(snapshotFor({ ...input, expectedSha256: "f".repeat(64) }, { receivedBytes: 12 }));
  assert.equal(store.getState().updateStatus.receivedBytes, 512);
  await store.getState().downloadAndInstallUpdate();
  await store.getState().checkForUpdate();
  assert.equal(bridge.calls.download.length, 1, "duplicate taps/checks must not replace the task");
  store.getState().setForeground(false);
  events.emit(snapshotFor(input, { status: "verifying", receivedBytes: manifest.sizeBytes }));
  assert.equal(store.getState().updateStatus.kind, "verifying");
  pending.resolve({ path: "/cache/update.apk", sizeBytes: manifest.sizeBytes, sha256: manifest.sha256 });
  await running;
  assert.equal(store.getState().updateStatus.kind, "ready-to-install");
  assert.equal(bridge.calls.install.length, 0);
  store.getState().setForeground(true);
  await tick();
  assert.equal(bridge.calls.install.length, 0, "returning to the app leaves installation to the user");
  await store.getState().installDownloadedUpdate();
  assert.equal(bridge.calls.install.length, 1);
  store.getState().dispose();
  assert.equal(events.listeners.size, 0);
});

test("a recreated store restores the native task and ready APK without a new manifest request", async () => {
  const events = nativeEvents();
  const { store, bridge, manifest, makeStore } = await updateFlow(events);
  const input = {
    fileUrl: manifest.fileUrl, expectedSha256: manifest.sha256, expectedSizeBytes: manifest.sizeBytes,
  };
  store.getState().dispose();
  events.emit(snapshotFor(input));
  const restored = makeStore();
  await restored.getState().initializeUpdates();
  assert.equal(restored.getState().updateStatus.receivedBytes, 512);
  events.emit(snapshotFor(input, { status: "ready", path: "/cache/update.apk", sha256: manifest.sha256, sizeBytes: manifest.sizeBytes, versionName: "0.1.7" }));
  assert.equal(restored.getState().updateStatus.kind, "ready-to-install");
  await restored.getState().installDownloadedUpdate();
  assert.equal(bridge.calls.install.length, 1);
  assert.equal(bridge.calls.manifest.length, 0);
  restored.getState().dispose();
});

test("network retry preserves partials and only explicit redownload clears them", async () => {
  const { store, bridge } = await updateFlow();
  const originalDownload = bridge.downloadApk;
  bridge.downloadApk = async () => { throw new Error("network lost"); };
  const failed = await store.getState().downloadAndInstallUpdate();
  assert.equal(failed.retry, "download");
  bridge.downloadApk = originalDownload;
  await store.getState().downloadAndInstallUpdate();
  assert.equal(bridge.calls.clear.length, 0);
  await store.getState().downloadAndInstallUpdate({ redownload: true });
  assert.equal(bridge.calls.clear.length, 1);
  assert.equal(bridge.calls.download.length, 2);
  assert.equal(bridge.calls.manifest.length, 3, "each transfer authenticates a fresh manifest");
  store.getState().dispose();
});

test("inconsistent native completion facts revoke an early ready event", async () => {
  const events = nativeEvents();
  const { store, bridge, manifest } = await updateFlow(events);
  bridge.downloadApk = async (input) => {
    events.emit(snapshotFor(input, { status: "ready", path: "/cache/update.apk", sha256: manifest.sha256, sizeBytes: manifest.sizeBytes }));
    return { path: "/cache/update.apk", sha256: "f".repeat(64), sizeBytes: manifest.sizeBytes };
  };
  const status = await store.getState().downloadAndInstallUpdate();
  assert.equal(status.kind, "failed");
  assert.equal(bridge.calls.install.length, 0);
  await store.getState().installDownloadedUpdate();
  assert.equal(bridge.calls.install.length, 0);
  store.getState().dispose();
});

test("invalidated cache returns to download instead of an unusable ready state", async () => {
  let fail = false;
  const events = nativeEvents();
  const { store, bridge } = await updateFlow({ ...events, async installApk() {
    if (fail) {
      events.emit(snapshotFor(bridge.calls.download[0], { status: "failed", message: "cached file changed", errorCode: "ERR_UPDATE_CACHE_MISSING" }));
      throw Object.assign(new Error("bad digest"), { code: "ERR_UPDATE_DIGEST_MISMATCH" });
    }
  } });
  await store.getState().downloadAndInstallUpdate();
  fail = true;
  const status = await store.getState().installDownloadedUpdate();
  assert.equal(status.kind, "failed");
  assert.equal(status.retry, "download");
  store.getState().dispose();
});

test("late progress cannot replace a newer ready snapshot", async () => {
  const events = nativeEvents();
  const { store, manifest } = await updateFlow(events);
  const input = { fileUrl: manifest.fileUrl, expectedSha256: manifest.sha256, expectedSizeBytes: manifest.sizeBytes };
  events.emit(snapshotFor(input, { eventSequence: 3, status: "ready", path: "/cache/update.apk", sha256: manifest.sha256, sizeBytes: manifest.sizeBytes }));
  events.emit(snapshotFor(input, { eventSequence: 2 }));
  assert.equal(store.getState().updateStatus.kind, "ready-to-install");
  store.getState().dispose();
});

test("disposing JS during download never launches an installer", async () => {
  const pending = deferred();
  const { store, bridge, manifest } = await updateFlow({ downloadApk: async () => pending.promise });
  const running = store.getState().downloadAndInstallUpdate();
  await tick();
  store.getState().dispose();
  pending.resolve({ path: "/cache/update.apk", sizeBytes: manifest.sizeBytes, sha256: manifest.sha256 });
  await running;
  assert.equal(bridge.calls.install.length, 0);
});
