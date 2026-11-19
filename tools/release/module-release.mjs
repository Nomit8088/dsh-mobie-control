#!/usr/bin/env node
/** Local release metadata only. Never commits, tags, pushes, signs, uploads or deploys. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const MODULES = Object.freeze({
  bridge: { dir: "packages/dsh-mobile-bridge", package: "@dsh-mobile/bridge", constant: "BRIDGE_VERSION" },
  app: { dir: "apps/mobile", package: "@dsh-mobile/mobile", constant: "APP_VERSION_FALLBACK" },
  gateway: { dir: "packages/gateway", package: "@dsh-mobile/gateway", constant: "GATEWAY_VERSION" },
});
const SOURCE_FILE = { bridge: "src/types.ts", app: "src/version.ts", gateway: "src/types.ts" };
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const MAX_ANDROID_CODE = 2_100_000_000;
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function moduleInfo(name) {
  if (!Object.hasOwn(MODULES, name)) throw new Error("Unknown module; choose bridge, app or gateway");
  return MODULES[name];
}
function version(value) {
  if (typeof value !== "string" || !SEMVER.test(value) || value.split(".").some((v) => !Number.isSafeInteger(Number(v)))) {
    throw new Error("Version must be a stable X.Y.Z without leading zeros");
  }
  return value;
}
function compare(a, b) {
  const left = version(a).split(".").map(Number), right = version(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  return 0;
}
function constantValue(text, name) {
  const regex = new RegExp(`export const ${name} = ["']([^"']+)["'];`, "g");
  const matches = [...text.matchAll(regex)];
  if (matches.length !== 1) throw new Error(`Expected one literal ${name} version source`);
  return matches[0][1];
}
function androidVersions(text) {
  // Only accept the generated Expo defaultConfig's plain literals. Custom rules
  // need an explicit review instead of guessing which version Gradle will use.
  const codes = [...text.matchAll(/^\s*versionCode\s+(\d+)\s*$/gm)];
  const names = [...text.matchAll(/^\s*versionName\s+["']([^"']+)["']\s*$/gm)];
  if (codes.length !== 1 || names.length !== 1) throw new Error("Generated Android version rules are not plain unique literals; review android/app/build.gradle");
  return { version: names[0][1], versionCode: Number(codes[0][1]) };
}
function readLocal(root, path) { return readFileSync(join(root, path), "utf8"); }
function git(root, args, optional = false) {
  try { return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); }
  catch (error) { if (optional && error.status === 1) return null; throw new Error(`Git preflight failed (${args[0]}): ${error.stderr?.toString().trim() || error.message}`); }
}

/** No writes and no importing/executing target source. A reader can be commit-backed. */
export function inspectModule(root, name, { read = (path) => readLocal(root, path), native = true } = {}) {
  const info = moduleInfo(name);
  const packagePath = `${info.dir}/package.json`;
  const pkg = JSON.parse(read(packagePath));
  const errors = [];
  if (pkg.name !== info.package) errors.push(`Package name must be ${info.package}`);
  try { version(pkg.version); } catch (error) { errors.push(error.message); }
  const sources = [{ path: packagePath, version: pkg.version }];
  const sourcePath = `${info.dir}/${SOURCE_FILE[name]}`;
  const runtimeVersion = constantValue(read(sourcePath), info.constant);
  sources.push({ path: sourcePath, version: runtimeVersion });
  if (name !== "app") {
    const compiledPath = `${info.dir}/lib/types.js`;
    if (existsSync(join(root, compiledPath))) {
      sources.push({ path: compiledPath, version: constantValue(read(compiledPath), info.constant) });
    }
  }
  let versionCode;
  if (name === "app") {
    const configPath = `${info.dir}/app.json`;
    const config = JSON.parse(read(configPath));
    versionCode = config.expo.android.versionCode;
    sources.push({ path: configPath, version: config.expo.version, versionCode });
    if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > MAX_ANDROID_CODE) errors.push("Android versionCode must be a positive integer <= 2100000000");
    const nativePath = `${info.dir}/android/app/build.gradle`;
    if (native && existsSync(join(root, nativePath))) {
      try { sources.push({ path: nativePath, ...androidVersions(readLocal(root, nativePath)) }); }
      catch (error) { errors.push(error.message); }
    }
  }
  for (const source of sources) {
    if (source.version !== pkg.version) errors.push(`${source.path}: version ${source.version} differs from package ${pkg.version}`);
    if (source.versionCode !== undefined && source.versionCode !== versionCode) errors.push(`${source.path}: versionCode ${source.versionCode} differs from app.json ${versionCode}; run App prebuild before building an APK`);
  }
  return {
    module: name, package: info.package, version: pkg.version,
    ...(versionCode === undefined ? {} : { versionCode }), tag: `${name}/v${pkg.version}`,
    sources, errors, ok: errors.length === 0,
    buildOrder: ["@dsh-mobile/protocol (shared internal package)", info.package],
    commands: [`pnpm --filter ${info.package} build`, `pnpm --filter ${info.package} typecheck`, `pnpm --filter ${info.package} test`],
  };
}
function requireValid(state) {
  if (!state.ok) throw new Error(state.errors.join("\n"));
}

/** Preview by default. --write changes tracked version sources, never native generated files. */
export function updateVersion(root, name, nextVersion, { androidVersionCode, write = false } = {}) {
  const info = moduleInfo(name);
  const current = inspectModule(root, name);
  requireValid(current);
  version(nextVersion);
  if (compare(nextVersion, current.version) < 0 || (name !== "app" && nextVersion === current.version)) throw new Error("New version must increase (App may reuse versionName with a higher versionCode)");
  let nextCode;
  if (name === "app") {
    if (!/^[1-9]\d*$/.test(String(androidVersionCode ?? ""))) throw new Error("App updates require explicit --android-version-code N");
    nextCode = Number(androidVersionCode);
    if (!Number.isSafeInteger(nextCode) || nextCode > MAX_ANDROID_CODE || nextCode <= current.versionCode) throw new Error("Android versionCode must strictly increase and be <= 2100000000");
  } else if (androidVersionCode !== undefined) throw new Error("--android-version-code is only valid for app");
  const changes = [];
  const add = (path, transform) => {
    const before = readLocal(root, path), after = transform(before);
    if (before !== after) changes.push({ path, before, after });
  };
  add(`${info.dir}/package.json`, (text) => {
    const value = JSON.parse(text); value.version = nextVersion; return JSON.stringify(value, null, 2) + "\n";
  });
  add(`${info.dir}/${SOURCE_FILE[name]}`, (text) => text.replace(new RegExp(`(export const ${info.constant} = ["'])[^"']+(["'];)`), (_match, prefix, suffix) => prefix + nextVersion + suffix));
  if (name === "app") add(`${info.dir}/app.json`, (text) => {
    const value = JSON.parse(text); value.expo.version = nextVersion; value.expo.android.versionCode = nextCode; return JSON.stringify(value, null, 2) + "\n";
  });
  // Validate every replacement and original before the first write.
  for (const change of changes) if (readLocal(root, change.path) !== change.before) throw new Error(`Concurrent modification: ${change.path}`);
  if (write) for (const change of changes) writeFileSync(join(root, change.path), change.after);
  return {
    module: name, written: write, from: current.version, to: nextVersion,
    ...(nextCode === undefined ? {} : { versionCode: nextCode }), tag: `${name}/v${nextVersion}`,
    changes: changes.map(({ path }) => path),
    next: name === "app"
      ? ["Run pnpm --filter @dsh-mobile/mobile prebuild to synchronize generated Android versions, then check/build/test. Existing APKs remain old until rebuilt and inspected.", "Review changes, commit them, then run release:prepare against the matching clean commit."]
      : ["Build the shared protocol before the module; review generated lib changes and run typecheck/test.", "Review changes, commit them, then run release:prepare against the matching clean commit."],
  };
}

/** Read-only preflight. Plans explicitly distinguish validation from execution. */
export function prepareRelease(root, name, { ref = "HEAD" } = {}) {
  const state = inspectModule(root, name);
  requireValid(state);
  const commit = git(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
  const head = git(root, ["rev-parse", "--verify", "HEAD"]);
  if (commit !== head) throw new Error("Tag target must be the checked-out HEAD commit; check out the intended ref first");
  if (git(root, ["status", "--porcelain=v1", "--untracked-files=normal"])) throw new Error("Release preparation requires a clean commit, including untracked files. Review and commit changes first");
  const committed = inspectModule(root, name, { native: false, read: (path) => git(root, ["show", `${commit}:${path}`]) });
  requireValid(committed);
  if (committed.version !== state.version || committed.versionCode !== state.versionCode) throw new Error("Target commit version does not match working tree version");
  if (git(root, ["show-ref", "--verify", "--quiet", `refs/tags/${state.tag}`], true) !== null) throw new Error(`Tag already exists: ${state.tag}; choose a new version rather than replacing it`);
  return {
    ...state, commit, ref, checks: "not-run", prepared: true,
    instructions: [
      "Run the listed build/typecheck/test commands locally. Preparation validates metadata/Git only; it does not certify an APK or execute these commands.",
      "Review and commit any generated outputs. Rerun prepare after checks; create the tag only on the matching version's clean commit.",
      "The tag command below is manual; this tool never creates commits/tags, pushes or deploys.",
    ],
    tagCommand: `git tag -a ${state.tag} ${commit} -m "${state.tag}"`,
    ...(name === "app" ? { apkCheck: "Inspect the rebuilt APK versionName/versionCode with aapt2 before using the offline publish.mjs signer and the Gateway Web release console." } : {}),
  };
}

export function main(argv, { root = DEFAULT_ROOT, log = console.log } = {}) {
  const args = [], options = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) { args.push(token); continue; }
    const name = token.slice(2);
    if (!["json", "write", "help", "ref", "android-version-code"].includes(name)) throw new Error(`Unknown option: ${token}`);
    if (Object.hasOwn(options, name)) throw new Error(`Duplicate option: ${token}`);
    if (["json", "write", "help"].includes(name)) options[name] = true;
    else { const next = argv[++i]; if (!next || next.startsWith("--")) throw new Error(`${token} requires a value`); options[name] = next; }
  }
  if (options.help || args.length === 0) {
    log("Usage: node tools/release/module-release.mjs list|check [bridge|app|gateway] [--json]\n" +
      "       ... version MODULE X.Y.Z [--android-version-code N] [--write] [--json]\n" +
      "       ... prepare MODULE [--ref HEAD] [--json]\n" +
      "Version previews changes by default; --write updates version sources only. App requires an increasing explicit Android code; run prebuild afterward.\n" +
      "Prepare is read-only and requires a clean matching HEAD commit and unused tag. Build order: shared protocol, then selected product. No Git mutations or deployment.");
    return 0;
  }
  const [command, name, nextVersion] = args;
  if (!["list", "check", "version", "prepare"].includes(command)) throw new Error("Unknown command: " + command);
  const count = command === "version" ? 3 : command === "prepare" ? 2 : (name ? 2 : 1);
  if (args.length !== count) throw new Error("Unexpected or missing positional arguments");
  if (options.write && command !== "version") throw new Error("--write is only valid for version");
  if (options.ref !== undefined && command !== "prepare") throw new Error("--ref is only valid for prepare");
  if (options["android-version-code"] !== undefined && command !== "version") throw new Error("--android-version-code is only valid for version app");
  let result, code = 0;
  if (command === "version") result = updateVersion(root, name, nextVersion, { androidVersionCode: options["android-version-code"], write: options.write });
  else if (command === "prepare") result = prepareRelease(root, name, { ref: options.ref });
  else {
    result = (name ? [name] : Object.keys(MODULES)).map((item) => inspectModule(root, item));
    if (result.some((item) => !item.ok)) code = 1;
  }
  if (options.json || !Array.isArray(result)) log(JSON.stringify(result, null, 2));
  else for (const item of result) {
    log(`${item.ok ? "OK" : "CONFLICT"} ${item.module} ${item.version}${item.versionCode === undefined ? "" : ` (Android ${item.versionCode})`} -> ${item.tag}`);
    log(`  Build order: ${item.buildOrder.join(" -> ")}`);
    for (const error of item.errors) log("  " + error);
  }
  return code;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { console.error("module-release: " + error.message); process.exitCode = 1; }
}
