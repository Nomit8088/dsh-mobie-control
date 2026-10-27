/**
 * Release publishing tool (docs/shared/protocol.md §15).
 *
 * The property that matters: what this tool writes must verify against the SAME
 * public key the app compiles in. A manifest that only "looks right" but fails on
 * phones is the worst possible failure mode for an update channel, so every test
 * below round-trips through the real verify path.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

import {
  buildManifestBody,
  serializeManifestFile,
  verifyManifestText,
  hashFile,
  readApkBadging,
  resolveVersionCode,
  parseArgs,
  main,
} from "./publish.mjs";
import {
  UPDATE_MANIFEST_VERSION,
  b64urlEncode,
  generateEd25519Identity,
} from "../../packages/mobile-protocol/src/index.ts";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "rel-test-"));
}

/** A key pair laid out exactly like the real secrets directory. */
async function makeSecrets(dir) {
  const identity = await generateEd25519Identity();
  const pub = b64urlEncode(identity.publicKey);
  writeFileSync(join(dir, "update-sign-public.txt"), pub + "\n");
  // signApkUpdate consumes a PKCS#8 private key; generateEd25519Identity gives one.
  writeFileSync(join(dir, "update-sign-private.b64url.txt"), b64urlEncode(identity.privateKey) + "\n");
  return { pub, identity };
}

function fakeApk(dir, name = "app.apk", bytes = 4096) {
  const path = join(dir, name);
  writeFileSync(path, Buffer.alloc(bytes, 0xab));
  return path;
}

test("buildManifestBody produces a valid, signable body", () => {
  const body = buildManifestBody({
    versionCode: 7,
    versionName: "0.1.7",
    fileUrl: "/v1/updates/apk/dsh-7.apk",
    sha256: "c".repeat(64),
    sizeBytes: 100,
    issuedAt: 1000,
    ttlMs: 2000,
    notes: "n",
  });
  assert.equal(body.v, UPDATE_MANIFEST_VERSION);
  assert.equal(body.kind, "apk-update");
  assert.equal(body.expiresAt, 3000);
});

test("buildManifestBody refuses inputs that would break the phone", () => {
  const good = {
    versionCode: 7,
    versionName: "0.1.7",
    fileUrl: "/v1/updates/apk/a.apk",
    sha256: "c".repeat(64),
    sizeBytes: 100,
    issuedAt: 1000,
    ttlMs: 2000,
  };
  const bad = [
    { versionCode: 0 },
    { versionCode: 1.5 },
    { versionCode: "7" },
    { versionName: "  " },
    { versionName: "" },
    { fileUrl: "https://x/a.apk" },
    { fileUrl: "//x/a.apk" },
    { fileUrl: "a.apk" },
    { sha256: "C".repeat(64) },
    { sha256: "z".repeat(64) },
    { sizeBytes: 0 },
    { ttlMs: 0 },
  ];
  for (const override of bad) {
    assert.throws(() => buildManifestBody({ ...good, ...override }), undefined, JSON.stringify(override));
  }
});

test("serializeManifestFile keeps the signed body canonical and appends sig", () => {
  const body = buildManifestBody({
    versionCode: 2,
    versionName: "0.0.2",
    fileUrl: "/v1/updates/apk/a.apk",
    sha256: "d".repeat(64),
    sizeBytes: 5,
    issuedAt: 1,
    ttlMs: 9,
    notes: "",
  });
  const text = serializeManifestFile(body, { alg: "Ed25519", sig: "AAA" });
  const parsed = JSON.parse(text);
  assert.equal(parsed.sig.alg, "Ed25519");
  // canonical order is preserved: v,kind,versionCode,...,notes then sig
  assert.deepEqual(
    Object.keys(parsed),
    ["v", "kind", "versionCode", "versionName", "fileUrl", "sha256", "sizeBytes", "issuedAt", "expiresAt", "notes", "sig"],
  );
  assert.ok(text.endsWith("\n"));
});

test("hashFile matches node's own sha256 for a binary file", async () => {
  const dir = tempDir();
  try {
    const path = join(dir, "b.bin");
    const data = Buffer.alloc(100_000);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 37 + 11) & 0xff;
    writeFileSync(path, data);
    assert.equal(await hashFile(path), createHash("sha256").update(data).digest("hex"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readApkBadging returns null when aapt2 is unavailable", () => {
  assert.equal(readApkBadging("/does/not/exist.apk", null), null);
  assert.equal(readApkBadging("/does/not/exist.apk", ""), null);
});

test("resolveVersionCode refuses any manifest/APK disagreement", () => {
  // A manifest higher than the installed APK => "update available" forever.
  // A manifest lower => the update is invisible. Both are caught here.
  assert.equal(resolveVersionCode({ badging: { versionCode: 7 }, explicit: undefined }), 7);
  assert.equal(resolveVersionCode({ badging: null, explicit: "7" }), 7);
  assert.equal(resolveVersionCode({ badging: { versionCode: 7 }, explicit: "7" }), 7);
  assert.throws(() => resolveVersionCode({ badging: { versionCode: 7 }, explicit: "8" }), /disagrees with the APK/);
  assert.throws(() => resolveVersionCode({ badging: { versionCode: 7 }, explicit: "6" }), /disagrees with the APK/);
  assert.throws(() => resolveVersionCode({ badging: null, explicit: undefined }), /could not read versionCode/);
  assert.throws(() => resolveVersionCode({ badging: null, explicit: "0" }), /positive integer/);
  assert.throws(() => resolveVersionCode({ badging: null, explicit: "1.5" }), /positive integer/);
  assert.throws(() => resolveVersionCode({ badging: null, explicit: "x" }), /positive integer/);
});

test("parseArgs handles flags, values and rejects junk", () => {
  assert.deepEqual(parseArgs(["--apk", "a.apk", "--no-copy"]), { apk: "a.apk", "no-copy": true });
  assert.deepEqual(parseArgs(["--ttl-days", "3"]), { "ttl-days": "3" });
  assert.throws(() => parseArgs(["stray"]), /unexpected argument/);
  assert.throws(() => parseArgs(["--notes"]), /needs a value/);
  assert.throws(() => parseArgs(["--notes", "--other"]), /needs a value/);
});

test("end-to-end: a published manifest verifies against the key the app pins", async () => {
  const work = tempDir();
  const secrets = tempDir();
  const out = tempDir();
  try {
    const { pub } = await makeSecrets(secrets);
    const apk = fakeApk(work, "release.apk", 8192);
    const code = await main(["--quiet", 
      "--apk", apk,
      "--secrets", secrets,
      "--out", out,
      "--version-code", "9",
      "--version-name", "0.1.9",
      "--notes", "测试发布",
      "--no-aapt",
      "--ttl-days", "30",
    ]);
    assert.equal(code, 0);

    const manifestPath = join(out, "manifest");
    assert.ok(existsSync(manifestPath), "manifest written");
    const artifact = join(out, "dsh-mobile-9.apk");
    assert.ok(existsSync(artifact), "artifact copied next to the manifest");

    const text = readFileSync(manifestPath, "utf8");
    const result = await verifyManifestText(text, pub);
    assert.deepEqual(result, { ok: true }, "phone-side verification must pass");

    const parsed = JSON.parse(text);
    assert.equal(parsed.versionCode, 9);
    assert.equal(parsed.versionName, "0.1.9");
    assert.equal(parsed.fileUrl, "/v1/updates/apk/dsh-mobile-9.apk");
    assert.equal(parsed.sizeBytes, 8192);
    assert.equal(parsed.notes, "测试发布");
    assert.equal(parsed.sha256, createHash("sha256").update(readFileSync(apk)).digest("hex"));
    assert.ok(parsed.expiresAt > parsed.issuedAt);
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(secrets, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("a manifest verifies only against the key that signed it", async () => {
  const work = tempDir();
  const secrets = tempDir();
  const otherSecrets = tempDir();
  const out = tempDir();
  try {
    const { pub } = await makeSecrets(secrets);
    const other = await makeSecrets(otherSecrets);
    const apk = fakeApk(work);
    await main(["--quiet", "--apk", apk, "--secrets", secrets, "--out", out, "--version-code", "3", "--version-name", "0.0.3", "--no-aapt"]);
    const text = readFileSync(join(out, "manifest"), "utf8");
    // The pinned key that signed it: must pass.
    assert.deepEqual(await verifyManifestText(text, pub), { ok: true });
    // A different key: the phone would refuse it (this is what stops a
    // compromised gateway or a mistaken key rotation from shipping a bad update).
    const foreign = await verifyManifestText(text, other.pub);
    assert.equal(foreign.ok, false);
    assert.equal(foreign.reason, "signature");
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(secrets, { recursive: true, force: true });
    rmSync(otherSecrets, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("tampering with a published manifest breaks verification", async () => {
  const work = tempDir();
  const secrets = tempDir();
  const out = tempDir();
  try {
    const { pub } = await makeSecrets(secrets);
    await main(["--quiet", 
      "--apk", fakeApk(work),
      "--secrets", secrets,
      "--out", out,
      "--version-code", "5",
      "--version-name", "0.0.5",
      "--no-aapt",
    ]);
    const path = join(out, "manifest");
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    // The classic gateway-compromise scenario: swap in a different artifact, keep
    // the signature.
    parsed.fileUrl = "/v1/updates/apk/evil.apk";
    writeFileSync(path, JSON.stringify(parsed) + "\n");
    const result = await verifyManifestText(readFileSync(path, "utf8"), pub);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "signature");
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(secrets, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("publishing refuses to guess a versionCode when aapt2 is unavailable", async () => {
  const work = tempDir();
  const secrets = tempDir();
  try {
    await makeSecrets(secrets);
    await assert.rejects(
      () => main(["--quiet", "--apk", fakeApk(work), "--secrets", secrets, "--out", tempDir()]),
      /could not read versionCode|aapt2/,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(secrets, { recursive: true, force: true });
  }
});

test("missing signing key is reported with the directory that was searched", async () => {
  const work = tempDir();
  try {
    await assert.rejects(
      () => main(["--quiet", "--apk", fakeApk(work), "--secrets", join(work, "nope"), "--version-code", "1", "--no-aapt"]),
      /signing key not found/,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("an artifact name that could escape the publish directory is rejected", async () => {
  const work = tempDir();
  const secrets = tempDir();
  const out = tempDir();
  try {
    await makeSecrets(secrets);
    for (const name of ["../evil.apk", "sub/evil.apk", "manifest", "a".repeat(200)]) {
      await assert.rejects(
        () =>
          main(["--quiet", 
            "--apk", fakeApk(work),
            "--secrets", secrets,
            "--out", out,
            "--version-code", "2",
            "--version-name", "0.0.2",
            "--artifact-name", name,
            "--no-aapt",
          ]),
        /artifact-name|flat file name/,
        name,
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(secrets, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});
