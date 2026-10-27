#!/usr/bin/env node
/**
 * Publish a signed APK update for the gateway's public update routes
 * (docs/shared/protocol.md §15).
 *
 *   node tools/release/publish.mjs --apk <file.apk> [--version-name 0.1.7]
 *        [--notes "..."] [--out <dir>] [--ttl-days 90] [--artifact-name X]
 *        [--secrets <dir>] [--aapt <path>] [--version-code N] [--no-aapt]
 *        [--no-copy]
 *
 * What it produces in the publish dir:
 *   manifest          — the signed manifest, written verbatim as the gateway serves it
 *   <artifact>.apk    — the APK itself (flat name, no separators)
 *
 * Why the tool reads versionCode out of the APK instead of trusting a flag:
 * the phone compares its own build number against the manifest's. If the two ever
 * disagree with the actual APK, phones either loop on "update available" forever
 * (manifest higher than what installs) or never see the update (manifest lower).
 * `aapt2 dump badging` is the same source of truth `adb shell pm list packages`
 * reports after install, so this is the only way to keep them aligned.
 *
 * The private key lives OUTSIDE this repository (default
 * `%USERPROFILE%\dev-secrets\dsh-mobile\`, overridable with --secrets or
 * DSH_UPDATE_SECRETS_DIR). It is read only here, never copied into the publish dir.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, statSync, readdirSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Relative import into the protocol SOURCE, matching how the .ts tools under
// tools/ already reach packages/* (Node 24 strips the types). A bare
// `@dsh-mobile/protocol` specifier does NOT resolve from tools/release: no tool
// has a package.json dependency on it, and none of the existing tools import it
// by name (they are self-contained). This keeps one source of truth for the
// signing/verification code instead of a hand-copied subset.
import {
  UPDATE_MANIFEST_VERSION,
  serializeApkUpdateBody,
  signApkUpdate,
  verifyApkUpdate,
  b64urlDecode,
} from "../../packages/mobile-protocol/src/index.ts";

const DEFAULT_TTL_DAYS = 90;
const MANIFEST_FILE = "manifest";
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Pure: build the exact body that will be signed. Exported for unit tests. */
export function buildManifestBody(input) {
  const {
    versionCode,
    versionName,
    fileUrl,
    sha256,
    sizeBytes,
    issuedAt,
    ttlMs,
    notes = "",
  } = input;
  if (!Number.isSafeInteger(versionCode) || versionCode <= 0) throw new Error("versionCode must be a positive integer");
  if (typeof versionName !== "string" || versionName.trim().length === 0) throw new Error("versionName is required");
  if (typeof fileUrl !== "string" || !fileUrl.startsWith("/") || fileUrl.startsWith("//")) {
    throw new Error("fileUrl must be a rooted path, never an absolute URL");
  }
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("sha256 must be 64 lowercase hex chars");
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw new Error("sizeBytes must be a positive integer");
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new Error("ttlMs must be a positive integer");
  return {
    v: UPDATE_MANIFEST_VERSION,
    kind: "apk-update",
    versionCode,
    versionName: versionName.trim(),
    fileUrl,
    sha256,
    sizeBytes,
    issuedAt,
    expiresAt: issuedAt + ttlMs,
    notes,
  };
}

/**
 * Pure: the exact bytes to write. The signed body is emitted in canonical
 * fixed-order form and the signature envelope is appended after it, so a reader
 * that re-serializes (a proxy, a text editor, `jq`) cannot silently change what
 * was signed. The app canonicalizes from parsed fields, so this is belt-and-braces
 * for humans inspecting the file rather than a correctness requirement.
 */
export function serializeManifestFile(body, sig) {
  const canonical = JSON.parse(serializeApkUpdateBody(body));
  return JSON.stringify({ ...canonical, sig }) + "\n";
}

/**
 * Pure: parse a manifest file and verify it exactly as the phone will.
 * `expectations.currentVersionCode` is set one lower so "would a phone that is
 * one build behind accept this?" is the question actually answered.
 */
export async function verifyManifestText(text, publicKeyB64url, { now = Date.now() } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: "unparseable", detail: String(error && error.message) };
  }
  return verifyApkUpdate(
    b64urlDecode(publicKeyB64url),
    parsed,
    { currentVersionCode: parsed?.versionCode - 1, now },
  );
}

/**
 * Pure: keep the manifest and the actual APK from ever disagreeing.
 *
 * A manifest whose versionCode is higher than the APK that installs makes every
 * phone show "update available" forever; one lower means the update is invisible.
 * Both are field-only failures, so the disagreement is refused here, at publish
 * time, rather than discovered by users.
 */
export function resolveVersionCode({ badging, explicit }) {
  if (explicit === undefined) {
    if (badging === null) {
      throw new Error(
        "could not read versionCode from the APK (aapt2 not found). Set ANDROID_HOME, pass --aapt, " +
          "or pass --version-code explicitly. Guessing it would make every phone loop on this update.",
      );
    }
    return badging.versionCode;
  }
  const value = Number(explicit);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("--version-code must be a positive integer");
  if (badging !== null && badging.versionCode !== value) {
    throw new Error(
      "--version-code " + value + " disagrees with the APK (" + badging.versionCode + "). " +
        "Publishing that mismatch would make every phone loop on this update.",
    );
  }
  return value;
}

/** Stream a file through SHA-256 without holding an 88 MB buffer in memory. */
export function hashFile(path) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolvePromise(hash.digest("hex")));
  });
}

/**
 * Read versionCode/versionName out of the APK with aapt2.
 * Returns null when aapt2 cannot be located, so the caller can decide whether an
 * explicit --version-code is acceptable.
 */
export function readApkBadging(apkPath, aaptPath) {
  if (!aaptPath || !existsSync(aaptPath)) return null;
  let text;
  try {
    text = execFileSync(aaptPath, ["dump", "badging", apkPath], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    throw new Error(`aapt2 failed on ${basename(apkPath)}: ${error.message}`);
  }
  const match = /package: name='([^']*)' versionCode='(\d+)' versionName='([^']*)'/.exec(text);
  if (!match) throw new Error("aapt2 badging output has no package line; is this an APK?");
  return { package: match[1], versionCode: Number(match[2]), versionName: match[3] };
}

function findAapt() {
  const root = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!root) return null;
  const buildTools = join(root, "build-tools");
  if (!existsSync(buildTools)) return null;
  const versions = readdirSync(buildTools)
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .sort()
    .reverse();
  for (const version of versions) {
    const candidate = join(buildTools, version, "aapt2.exe");
    const unix = join(buildTools, version, "aapt2");
    if (existsSync(candidate)) return candidate;
    if (existsSync(unix)) return unix;
  }
  return null;
}

function secretsDir(explicit) {
  const fromEnv = process.env.DSH_UPDATE_SECRETS_DIR;
  const value = explicit || fromEnv || join(homedir(), "dev-secrets", "dsh-mobile");
  return resolve(value);
}

export function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) throw new Error("unexpected argument: " + token);
    const name = token.slice(2);
    if (["no-aapt", "no-copy", "help", "quiet"].includes(name)) {
      values[name] = true;
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) throw new Error("--" + name + " needs a value");
    values[name] = next;
    index += 1;
  }
  return values;
}

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      "usage: node tools/release/publish.mjs --apk <file.apk> [--version-name X] [--notes TEXT]\n" +
        "       [--out <publish-dir>] [--ttl-days N] [--artifact-name FILE] [--secrets <dir>]\n" +
        "       [--aapt <path>] [--version-code N] [--no-aapt] [--no-copy]\n" +
        "Signs an APK update manifest for the gateway's /v1/updates/apk routes.",
    );
    return 0;
  }
  if (!args.apk) throw new Error("--apk is required");
  const apkPath = resolve(args.apk);
  if (!existsSync(apkPath)) throw new Error("APK not found: " + apkPath);

  const sec = secretsDir(args.secrets);
  const privPath = join(sec, "update-sign-private.b64url.txt");
  const pubPath = join(sec, "update-sign-public.txt");
  if (!existsSync(privPath) || !existsSync(pubPath)) {
    throw new Error("signing key not found under " + sec + " (pass --secrets <dir>)");
  }
  const publicKeyB64url = readFileSync(pubPath, "utf8").trim();
  const identity = {
    // The public half is only carried so signApkUpdate sees a complete identity;
    // it is never used for signing and never written anywhere.
    publicKey: b64urlDecode(publicKeyB64url),
    privateKey: b64urlDecode(readFileSync(privPath, "utf8").trim()),
  };

  const aapt = args.aapt || findAapt();
  // parseArgs stores dashes verbatim, so the flag is args["no-aapt"]; reading
  // args.noAapt would be undefined and aapt2 would run anyway.
  const badging = args["no-aapt"] ? null : readApkBadging(apkPath, aapt);
  const versionCode = resolveVersionCode({ badging, explicit: args["version-code"] });
  const versionName = args["version-name"] || (badging && badging.versionName);
  if (!versionName) throw new Error("--version-name is required when aapt2 is not used");

  const sha256 = await hashFile(apkPath);
  const sizeBytes = statSync(apkPath).size;
  const artifactName = args["artifact-name"] || ("dsh-mobile-" + versionCode + ".apk");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(artifactName) || artifactName === MANIFEST_FILE) {
    throw new Error("--artifact-name must be a single flat file name (no separators) and not 'manifest'");
  }

  const ttlDays = args["ttl-days"] !== undefined ? Number(args["ttl-days"]) : DEFAULT_TTL_DAYS;
  const issuedAt = Date.now();
  const body = buildManifestBody({
    versionCode,
    versionName,
    fileUrl: "/v1/updates/apk/" + artifactName,
    sha256,
    sizeBytes,
    issuedAt,
    ttlMs: Math.round(ttlDays * 24 * 60 * 60 * 1000),
    notes: args.notes ?? "",
  });
  const signed = await signApkUpdate(identity, body);
  const text = serializeManifestFile(body, signed.sig);

  const outDir = resolve(args.out || join(process.cwd(), "dist", "updates"));
  mkdirSync(outDir, { recursive: true });
  const manifestPath = join(outDir, MANIFEST_FILE);
  writeFileSync(manifestPath, text, { mode: 0o644 });

  // Read it back and verify with the PUBLIC key before claiming success: a release
  // that phones will reject is caught here, not in the field.
  const check = await verifyManifestText(readFileSync(manifestPath, "utf8"), publicKeyB64url, {
    now: issuedAt + 1000,
  });
  if (!check.ok) {
    throw new Error("self-check failed: the manifest we just wrote does not verify (" + check.reason + ")");
  }

  let copied = false;
  if (!args["no-copy"]) {
    copyFileSync(apkPath, join(outDir, artifactName));
    copied = true;
  }

  // Quiet by default when driven as a library (tests); explain when run as a CLI.
  const say = args.quiet ? () => {} : (line) => console.log(line);
  say("published update manifest");
  say("  manifest     : " + manifestPath);
  say("  artifact     : " + artifactName + (copied ? "  (copied into " + outDir + ")" : "  (not copied, --no-copy)"));
  say("  versionCode  : " + String(versionCode) + (badging ? "  (from aapt2)" : "  (explicit)"));
  say("  versionName  : " + versionName);
  say("  sha256       : " + sha256);
  say("  sizeBytes    : " + String(sizeBytes) + "  (" + (sizeBytes / 1024 / 1024).toFixed(1) + " MB)");
  say("  expires      : " + new Date(body.expiresAt).toISOString());
  say("  self-verify  : OK against the pinned release key");
  say("");
  say("Next: upload BOTH files to the gateway publish dir, artifact FIRST (a manifest naming a");
  say("      missing artifact makes every phone 404 on download):");
  say("  1) " + join(outDir, artifactName));
  say("  2) " + manifestPath);
  say("  e.g. scp \"" + join(outDir, artifactName) + "\" \"" + manifestPath + "\" <gw>:/var/lib/dsh-gateway/updates/");
  say("  (the manifest is read per request; no gateway restart is needed after a swap)");
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error("publish failed: " + (error && error.message ? error.message : error));
      process.exit(1);
    });
}
