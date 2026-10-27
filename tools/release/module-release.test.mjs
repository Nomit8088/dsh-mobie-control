import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MODULES, inspectModule, updateVersion, prepareRelease, main } from "./module-release.mjs";

function put(root, path, text) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); }
function json(root, path, value) { put(root, path, JSON.stringify(value, null, 2) + "\n"); }
function fixture(t, { native = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "dsh-module-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, info] of Object.entries(MODULES)) {
    const v = name === "app" ? "0.5.2" : name === "bridge" ? "0.1.0" : "0.0.0";
    json(root, `${info.dir}/package.json`, { name: info.package, version: v, scripts: { test: "node --test" } });
    put(root, `${info.dir}/${name === "app" ? "src/version.ts" : "src/types.ts"}`, `export const ${info.constant} = "${v}";\n`);
  }
  json(root, "apps/mobile/app.json", { expo: { version: "0.5.2", android: { versionCode: 7 } } });
  if (native) put(root, "apps/mobile/android/app/build.gradle", 'android {\n defaultConfig {\n  versionCode 7\n  versionName "0.5.2"\n }\n}\n');
  return root;
}
function runGit(root, args) {
  // Every Git mutation in this file is confined to the temporary fixture.
  return execFileSync("git", ["-C", root, "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", "-c", "core.hooksPath=.git/no-hooks", "-c", "user.name=Release Fixture", "-c", "user.email=release@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function commitFixture(root) {
  runGit(root, ["init", "--template="]);
  runGit(root, ["add", "."]);
  runGit(root, ["commit", "-m", "fixture"]);
  return runGit(root, ["rev-parse", "HEAD"]);
}
function snapshot(root) {
  const files = {};
  const walk = (dir, prefix = "") => {
    for (const name of readdirSync(dir)) {
      if (name === ".git") continue;
      const path = join(dir, name), rel = prefix + name;
      if (statSync(path).isDirectory()) walk(path, rel + "/");
      else files[rel] = readFileSync(path, "utf8");
    }
  };
  walk(root); return files;
}

test("list/check expose independent versions and shared protocol build order without writing", (t) => {
  const root = fixture(t, { native: true }), before = snapshot(root), output = [];
  assert.equal(main(["check", "--json"], { root, log: (line) => output.push(line) }), 0);
  const rows = JSON.parse(output[0]);
  assert.deepEqual(rows.map((r) => r.tag), ["bridge/v0.1.0", "app/v0.5.2", "gateway/v0.0.0"]);
  assert.ok(rows.every((r) => r.buildOrder[0].includes("protocol")));
  assert.equal(main(["list", "app"], { root, log() {} }), 0);
  assert.deepEqual(snapshot(root), before);
});

test("conflicting package, Expo and fallback versions fail check with no repair side effects", (t) => {
  const root = fixture(t);
  json(root, "apps/mobile/package.json", { name: "@dsh-mobile/mobile", version: "0.1.0" });
  const before = snapshot(root), output = [];
  assert.equal(main(["check", "app", "--json"], { root, log: (line) => output.push(line) }), 1);
  assert.equal(JSON.parse(output[0])[0].errors.length, 2);
  assert.throws(() => updateVersion(root, "app", "0.6.0", { androidVersionCode: 8, write: true }), /differs/);
  assert.deepEqual(snapshot(root), before);
});

test("bridge runtime version conflict is detected", (t) => {
  const root = fixture(t);
  put(root, "packages/dsh-mobile-bridge/src/types.ts", 'export const BRIDGE_VERSION = "1.0.0";\n');
  assert.equal(inspectModule(root, "bridge").ok, false);
});

test("stale compiled runtime versions are detected until the product is rebuilt", (t) => {
  const root = fixture(t);
  const path = "packages/dsh-mobile-bridge/lib/types.js";
  put(root, path, 'export const BRIDGE_VERSION = "0.1.0";\n');
  updateVersion(root, "bridge", "0.2.0", { write: true });
  const state = inspectModule(root, "bridge");
  assert.equal(state.ok, false);
  assert.match(state.errors.join("\n"), /lib\/types.js/);
  assert.throws(() => prepareRelease(root, "bridge"), /differs/);
  put(root, path, 'export const BRIDGE_VERSION = "0.2.0";\n');
  assert.equal(inspectModule(root, "bridge").ok, true);
});

test("version defaults to preview and updates only the selected module on --write", (t) => {
  const root = fixture(t), before = snapshot(root);
  const preview = updateVersion(root, "bridge", "0.2.0");
  assert.equal(preview.written, false);
  assert.deepEqual(snapshot(root), before);
  const result = updateVersion(root, "bridge", "0.2.0", { write: true });
  assert.equal(result.tag, "bridge/v0.2.0");
  assert.equal(inspectModule(root, "bridge").ok, true);
  assert.equal(inspectModule(root, "bridge").version, "0.2.0");
  const after = snapshot(root);
  assert.deepEqual(Object.keys(after).filter((key) => before[key] !== after[key]).sort(), result.changes.sort());
  assert.equal(inspectModule(root, "app").version, "0.5.2");
});

test("App update synchronizes all three tracked version sources and needs explicit increasing code", (t) => {
  const root = fixture(t), before = snapshot(root);
  for (const code of [undefined, 7, 6, 0, "08", "8x", 2_100_000_001]) {
    assert.throws(() => updateVersion(root, "app", "0.6.0", { androidVersionCode: code, write: true }), /version-code|versionCode/);
  }
  assert.deepEqual(snapshot(root), before);
  const result = updateVersion(root, "app", "0.6.0", { androidVersionCode: 8, write: true });
  assert.equal(result.changes.length, 3);
  const state = inspectModule(root, "app");
  assert.equal(state.ok, true); assert.equal(state.version, "0.6.0"); assert.equal(state.versionCode, 8);
});

test("same App versionName rebuild is allowed only with increasing Android code", (t) => {
  const root = fixture(t);
  updateVersion(root, "app", "0.5.2", { androidVersionCode: 8, write: true });
  assert.equal(inspectModule(root, "app").versionCode, 8);
});

test("generated Android stale literals fail check and prepare until prebuild updates them", (t) => {
  const root = fixture(t, { native: true });
  const nativePath = "apps/mobile/android/app/build.gradle", originalNative = readFileSync(join(root, nativePath), "utf8");
  const updated = updateVersion(root, "app", "0.6.0", { androidVersionCode: 8, write: true });
  assert.equal(readFileSync(join(root, nativePath), "utf8"), originalNative);
  assert.ok(updated.next[0].includes("prebuild"));
  const state = inspectModule(root, "app");
  assert.equal(state.ok, false); assert.ok(state.errors.some((v) => v.includes("versionCode")));
  assert.throws(() => prepareRelease(root, "app"), /differs/);
  put(root, nativePath, originalNative.replace("versionCode 7", "versionCode 8").replace('"0.5.2"', '"0.6.0"'));
  assert.equal(inspectModule(root, "app").ok, true);
});

test("custom generated Gradle version expressions require review instead of passing silently", (t) => {
  const root = fixture(t, { native: true });
  put(root, "apps/mobile/android/app/build.gradle", 'versionCode getCode()\nversionName "0.5.2"\n');
  assert.match(inspectModule(root, "app").errors.join("\n"), /not plain unique literals/);
});

test("invalid versions and downgrades are rejected before any files change", (t) => {
  const root = fixture(t), before = snapshot(root);
  for (const value of ["0.1.0", "0.0.9", "01.2.3", "1.0.0-beta", "1.2", "../1.2.3"]) {
    assert.throws(() => updateVersion(root, "bridge", value, { write: true }));
  }
  assert.throws(() => updateVersion(root, "gateway", "0.1.0", { androidVersionCode: 8, write: true }), /only valid for app/);
  assert.deepEqual(snapshot(root), before);
});

test("prepare validates clean matching HEAD and only prints manual tag instructions", (t) => {
  const root = fixture(t), commit = commitFixture(root), before = snapshot(root);
  const result = prepareRelease(root, "bridge");
  assert.equal(result.commit, commit); assert.equal(result.checks, "not-run");
  assert.match(result.tagCommand, new RegExp(`git tag -a bridge/v0.1.0 ${commit}`));
  assert.deepEqual(snapshot(root), before);
  assert.equal(runGit(root, ["tag", "--list"]), "");
  assert.equal(runGit(root, ["status", "--porcelain"]), "");
  assert.equal(runGit(root, ["rev-parse", "HEAD"]), commit);
});

test("prepare rejects uncommitted tracked metadata and untracked files", (t) => {
  const root = fixture(t); commitFixture(root);
  put(root, "review-needed.txt", "untracked\n");
  assert.throws(() => prepareRelease(root, "gateway"), /clean commit/);
  rmSync(join(root, "review-needed.txt"));
  put(root, "packages/gateway/package.json", readFileSync(join(root, "packages/gateway/package.json"), "utf8") + "\n");
  assert.throws(() => prepareRelease(root, "gateway"), /clean commit/);
});

test("prepare rejects a different target commit even if its module version is unchanged", (t) => {
  const root = fixture(t), old = commitFixture(root);
  put(root, "other.txt", "new commit\n"); runGit(root, ["add", "."]); runGit(root, ["commit", "-m", "second"]);
  assert.throws(() => prepareRelease(root, "bridge", { ref: old }), /checked-out HEAD/);
  assert.throws(() => prepareRelease(root, "bridge", { ref: "--help" }));
});

test("prepare rejects target commit's conflicting metadata", (t) => {
  const root = fixture(t);
  put(root, "packages/gateway/src/types.ts", 'export const GATEWAY_VERSION = "0.1.0";\n');
  commitFixture(root);
  assert.throws(() => prepareRelease(root, "gateway"), /differs/);
});

test("existing lightweight and annotated release tags are never replaced", (t) => {
  const root = fixture(t); commitFixture(root);
  runGit(root, ["tag", "bridge/v0.1.0"]);
  runGit(root, ["tag", "-a", "gateway/v0.0.0", "-m", "fixture"]);
  assert.throws(() => prepareRelease(root, "bridge"), /Tag already exists/);
  assert.throws(() => prepareRelease(root, "gateway"), /Tag already exists/);
  assert.equal(runGit(root, ["tag", "--list"]).split("\n").length, 2);
});

test("other product tag does not block independently preparing App", (t) => {
  const root = fixture(t); commitFixture(root);
  runGit(root, ["tag", "bridge/v0.1.0"]);
  assert.equal(prepareRelease(root, "app").tag, "app/v0.5.2");
});

test("prepare outside a Git repository reports failure and creates no repository", (t) => {
  const root = fixture(t), before = snapshot(root);
  assert.throws(() => prepareRelease(root, "gateway"), /Git preflight/);
  assert.deepEqual(snapshot(root), before);
});

test("CLI rejects unknown flags, inappropriate options and extra arguments", (t) => {
  const root = fixture(t), before = snapshot(root), opts = { root, log() {} };
  for (const args of [["check", "--write"], ["check", "--ref", "HEAD"], ["prepare"], ["version", "bridge"], ["check", "app", "extra"], ["check", "--unknown"], ["list", "--json", "--json"], ["check", "--android-version-code", "8"], ["version", "bridge", "0.2.0", "--android-version-code", "8"], ["list", "protocol"]]) {
    assert.throws(() => main(args, opts), args.join(" "));
  }
  assert.deepEqual(snapshot(root), before);
});

test("executable CLI runs from another working directory and defaults to its own repository", () => {
  const script = fileURLToPath(new URL("./module-release.mjs", import.meta.url));
  const text = execFileSync(process.execPath, [script, "--help"], { cwd: tmpdir(), encoding: "utf8" });
  assert.match(text, /Build order: shared protocol/);
  assert.match(text, /--android-version-code/);
});
