/**
 * Store-level APK update flow (docs/protocol.md §15).
 *
 * The security-relevant claim these tests defend: a manifest the app cannot
 * authenticate NEVER produces a download or an install. So most cases below are
 * "should refuse" cases, and each asserts the native download was never called.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";
import {
  UPDATE_MANIFEST_VERSION,
  UPDATE_SIGNING_PUBLIC_KEY,
  apkUpdateContext,
  signApkUpdate,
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
    async requestManifest(url, pin) {
      calls.manifest.push({ url, pin });
      return { status, text: JSON.stringify(manifest ?? null), json: manifest ?? undefined };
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
function makeVerifier(identity) {
  return async (publicKeyB64url, context, signatureB64url) => {
    const { verifyText } = await import("@dsh-mobile/protocol");
    return verifyText(b64urlDecode(publicKeyB64url), context, signatureB64url);
  };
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

async function fixture({ manifest, update, verifyIdentity, hostOverrides } = {}) {
  const updateBridge = makeUpdateBridge({ manifest, ...(update ?? {}) });
  const deps = createFakeDeps({
    sessions: [makeFakeSession({ sessionId: "s_1", workspaceId: "w1" })],
    workspaces: [{ workspaceId: "w1", title: "alpha", path: "D:/projects/alpha", sessionCount: 1, createdAt: "x", updatedAt: "y" }],
    ...(hostOverrides ?? {}),
  });
  // Give the fake host a gateway so the update path has a pinned origin.
  const host = makeFakeHost({ gatewayUrl: "wss://114.132.184.78:8443", gatewayPin: "H".repeat(43) });
  deps.hostStore.list = async () => [host];
  deps.hostStore.getCurrentHostId = async () => host.hostId;
  const identity = verifyIdentity ?? (await generateEd25519Identity());
  const store = createAppStore({
    ...deps,
    update: updateBridge,
    verifyUpdateSignature: makeVerifier(identity),
  });
  await store.getState().init();
  await tick();
  return { store, updateBridge, identity, state: () => store.getState() };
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
  const { state, updateBridge } = await fixture({ manifest: tampered, verifyIdentity: identity });
  const status = await state().checkForUpdate();
  // Signed by a key the app does not pin, so the signature check fails first.
  assert.equal(status.kind, "failed");
  assert.equal(updateBridge.calls.download.length, 0);
  assert.equal(updateBridge.calls.install.length, 0);
});

test("no gateway configured means no update check at all", async () => {
  const identity = await generateEd25519Identity();
  const manifest = await manifestFor(identity);
  const deps = createFakeDeps({ sessions: [], workspaces: null });
  const host = makeFakeHost({});
  deps.hostStore.list = async () => [host];
  deps.hostStore.getCurrentHostId = async () => host.hostId;
  const updateBridge = makeUpdateBridge({ manifest });
  const store = createAppStore({ ...deps, update: updateBridge, verifyUpdateSignature: makeVerifier(identity) });
  await store.getState().init();
  await tick();
  const status = await store.getState().checkForUpdate();
  assert.equal(status.kind, "failed");
  assert.match(status.message, /未配置网关/);
  assert.equal(updateBridge.calls.manifest.length, 0, "never even ask an unpinned origin");
});

test("404 from the gateway is 'up to date', not an error", async () => {
  const identity = await generateEd25519Identity();
  const { state } = await fixture({ manifest: null, update: { status: 404 } });
  const status = await state().checkForUpdate();
  assert.equal(status.kind, "up-to-date");
});

test("a build without the update bridge reports unsupported instead of failing oddly", async () => {
  const deps = createFakeDeps({ sessions: [], workspaces: null });
  const store = createAppStore(deps);
  await store.getState().init();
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
  const deps = createFakeDeps({ sessions: [], workspaces: null });
  const host = makeFakeHost({ gatewayUrl: "wss://114.132.184.78:8443", gatewayPin: "H".repeat(43) });
  deps.hostStore.list = async () => [host];
  deps.hostStore.getCurrentHostId = async () => host.hostId;
  const updateBridge = makeUpdateBridge({
    manifest,
    download: { path: "/cache/updates/dsh-mobile-7.apk", sizeBytes: manifest.sizeBytes, sha256: manifest.sha256 },
  });
  const store = createAppStore({
    ...deps,
    update: updateBridge,
    // Approve everything: this test is about ordering + digest cross-check.
    verifyUpdateSignature: async () => true,
  });
  await store.getState().init();
  await tick();
  const ready = await store.getState().downloadAndInstallUpdate();
  assert.equal(ready.kind, "ready-to-install");
  assert.equal(updateBridge.calls.clear.length, 1, "leftovers cleared before downloading");
  assert.equal(updateBridge.calls.download.length, 1);
  assert.equal(updateBridge.calls.install.length, 1);
  assert.equal(updateBridge.calls.download[0].fileName, "dsh-mobile-7.apk");
  assert.equal(updateBridge.calls.download[0].expectedSha256, manifest.sha256);
  assert.equal(updateBridge.calls.download[0].url, "https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-7.apk");
});

test("a native download whose digest disagrees is never installed", async () => {
  const identity = await generateEd25519Identity();
  const manifest = await manifestFor(identity);
  const deps = createFakeDeps({ sessions: [], workspaces: null });
  const host = makeFakeHost({ gatewayUrl: "wss://114.132.184.78:8443", gatewayPin: "H".repeat(43) });
  deps.hostStore.list = async () => [host];
  deps.hostStore.getCurrentHostId = async () => host.hostId;
  const updateBridge = makeUpdateBridge({
    manifest,
    // Native reports a DIFFERENT digest (a regression or a swapped file).
    download: { path: "/cache/updates/x.apk", sizeBytes: manifest.sizeBytes, sha256: "f".repeat(64) },
  });
  const store = createAppStore({ ...deps, update: updateBridge, verifyUpdateSignature: async () => true });
  await store.getState().init();
  await tick();
  const status = await store.getState().downloadAndInstallUpdate();
  assert.equal(status.kind, "failed");
  assert.equal(updateBridge.calls.install.length, 0, "an unverified file must never reach the installer");
});
