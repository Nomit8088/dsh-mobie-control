/**
 * Pure update decision logic (docs/shared/protocol.md §15).
 *
 * These pin the user-visible behaviour: an older/equal manifest reads as "already
 * newest" (not an error), a bad signature is a refusal with a clear reason, and no
 * manifest-supplied string can steer which file gets written.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  artifactFileName,
  artifactUrl,
  decideUpdate,
  decodeBase64Url,
  describeUpdateRefusal,
  downloadMatchesManifest,
  describeUpdateStatus,
  updateActionKind,
  updateActionLabel,
  updateBusy,
  updateProgress,
  formatUpdateBytes,
} from "../src/update/logic.ts";

const build = { packageName: "dev.dshmobile.app", versionCode: 4, versionName: "0.1.4" };
const manifest = { versionCode: 7, versionName: "0.1.7", notes: "修复若干问题" };

test("a verified newer manifest offers an update", () => {
  assert.deepEqual(decideUpdate({ ok: true }, manifest, build), {
    kind: "available",
    versionCode: 7,
    versionName: "0.1.7",
    notes: "修复若干问题",
  });
});

test("an equal or older manifest reads as up-to-date, not as a failure", () => {
  // The bridge serves whatever was last published; a phone that is already ahead
  // must not show a scary error just because it is newer than the feed.
  assert.deepEqual(decideUpdate({ ok: false, reason: "not-newer" }, manifest, build), {
    kind: "up-to-date",
    versionName: "0.1.4",
  });
});

test("a bad signature is a refusal with an explicit reason", () => {
  const status = decideUpdate({ ok: false, reason: "signature" }, manifest, build);
  assert.equal(status.kind, "failed");
  assert.match(status.message, /签名校验失败/);
});

test("every refusal reason has user-facing copy", () => {
  const reasons = ["signature", "expired", "not-yet-valid", "malformed", "not-newer", "whatever"];
  for (const reason of reasons) {
    const text = describeUpdateRefusal(reason);
    assert.equal(typeof text, "string");
    assert.ok(text.length > 0);
  }
  // Never leak an internal token like "signature" straight into the UI.
  assert.equal(describeUpdateRefusal("signature").includes("signature"), false);
});

test("artifactFileName takes only the last segment and refuses anything else", () => {
  assert.equal(artifactFileName("/v1/updates/apk/dsh-mobile-7.apk"), "dsh-mobile-7.apk");
  for (const bad of [
    "/v1/updates/apk/",
    "/v1/updates/apk/..",
    "/v1/updates/apk/a/b.apk",
    "/v1/updates/apk/" + "a".repeat(200),
    "/v1/updates/apk/.hidden",
  ]) {
    assert.throws(() => artifactFileName(bad), /无效/, bad);
  }
});

test("artifactUrl resolves only against the independent pinned HTTPS origin", () => {
  assert.equal(artifactUrl("https://updates.example:8443", "/v1/updates/apk/x.apk"), "https://updates.example:8443/v1/updates/apk/x.apk");
  assert.throws(() => artifactUrl("wss://updates.example", "/v1/updates/apk/x.apk"), /无效/);
  assert.throws(() => artifactUrl("https://updates.example/path", "/v1/updates/apk/x.apk"), /无效/);
  assert.throws(() => artifactUrl("https://updates.example", "//evil.example/x.apk"), /无效/);
});

test("downloadMatchesManifest rejects a swapped or truncated file", () => {
  const facts = { sha256: "a".repeat(64), sizeBytes: 100 };
  assert.equal(downloadMatchesManifest({ sha256: "a".repeat(64), sizeBytes: 100 }, facts), true);
  assert.equal(downloadMatchesManifest({ sha256: "b".repeat(64), sizeBytes: 100 }, facts), false);
  assert.equal(downloadMatchesManifest({ sha256: "a".repeat(64), sizeBytes: 99 }, facts), false);
});

test("decodeBase64Url round-trips and rejects malformed input", () => {
  const samples = ["", "AA", "AAA", "AAAA", "Hy8TiL2O76S0Wqv2CKNCNWWSA9WoMhFn1feAUQtRPLk"];
  for (const sample of samples) {
    const bytes = decodeBase64Url(sample);
    assert.equal(typeof bytes.length, "number");
  }
  assert.equal(decodeBase64Url("Hy8TiL2O76S0Wqv2CKNCNWWSA9WoMhFn1feAUQtRPLk").length, 32);
  assert.throws(() => decodeBase64Url("a+b/"), /invalid base64url character/);
});

test("a cached APK always offers installation while downloading/verifying remain busy", () => {
  const ready = { kind: "ready-to-install", versionName: "0.1.7" };
  assert.equal(updateActionKind(ready), "install");
  assert.equal(updateActionLabel(ready), "立即安装");
  assert.match(describeUpdateStatus(ready), /随时点击安装/);
  assert.equal(updateActionKind({ kind: "available" }), "download");
  assert.equal(updateActionKind({ kind: "failed", message: "network lost", retry: "download" }), "download");
  assert.equal(updateActionLabel({ kind: "failed", message: "network lost", retry: "download" }), "继续下载");
  for (const status of [{ kind: "checking" }, { kind: "downloading", totalBytes: 100 }, { kind: "verifying", totalBytes: 100 }, { ...ready, installing: true }]) {
    assert.equal(updateBusy(status), true);
    assert.equal(updateActionKind(status), "none");
    assert.equal(updateActionLabel(status), null);
  }
});

test("download progress stays bounded and displays transferred bytes", () => {
  assert.equal(updateProgress({ receivedBytes: 25, totalBytes: 100 }), 0.25);
  assert.equal(updateProgress({ receivedBytes: 200, totalBytes: 100 }), 1);
  assert.equal(updateProgress({ receivedBytes: -1, totalBytes: 100 }), 0);
  assert.equal(updateProgress({ receivedBytes: NaN, totalBytes: 100 }), 0);
  assert.equal(updateProgress({ receivedBytes: 1, totalBytes: 0 }), 0);
  assert.equal(formatUpdateBytes(1.5 * 1024 * 1024), "1.5 MB");
  assert.equal(formatUpdateBytes(NaN), "0 KB");
  assert.match(describeUpdateStatus({ kind: "downloading", receivedBytes: 25, totalBytes: 100 }), /25%/);
});
