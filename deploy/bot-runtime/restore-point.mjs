#!/usr/bin/env node
// Stopped-writer restore point for one Bot node. `backup-sqlite.mjs` stays the online, per-database snapshot;
// it is consistent inside each file only and is not a restore point. This tool requires every runtime writer to be
// stopped, holds an exclusive SQLite lock on each database while it copies the whole data directory, and
// records a SHA-256 manifest with the configuration and program versions. Restores are journaled inside the data
// directory, so an interrupted restore can be resumed and the entrypoint refuses to start until it completes.
//
// Durability boundary: every state file and journal transition is written to a temporary file, fsynced, renamed,
// and the parent directory is fsynced before the next state is entered. That ordering makes a SIGKILL and a
// power loss that preserves fsynced data recoverable; a filesystem that drops already-fsynced data is not modeled.
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync,
  realpathSync, renameSync, rmSync, rmdirSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connectorKeyFiles, CONNECTOR_KEY_VARS, DEFAULT_CONNECTOR_KEY, readConnectorKey } from "./connector-keys.mjs";

export const RESTORE_POINT_KIND = "cetus-bot-restore-point";
export const RESTORE_JOURNAL = ".restore-journal.json";
export const RESTORE_LOCK = ".restore-lock.sqlite";
const SCHEMA_VERSION = 1;
const DATABASES = ["ledger.sqlite", "mastra.sqlite", "knowledge.sqlite"];
const DIRECTORIES = ["task-files", "managed-skills", "knowledge-git"];
export const REQUIRED_COMPONENTS = [...DATABASES, ...DIRECTORIES];
/** Credentials are never copied. The restore point keeps only a digest so a restore can prove the same key is in place. */
const CREDENTIALS = [DEFAULT_CONNECTOR_KEY];
const SIDE_FILES = ["-wal", "-shm", "-journal"];
const TOOL_STATE = /^\.(?:restore-journal\.json(?:\.[0-9a-f]+)?|restore-staging-.*|pre-restore-.*|restore-lock(?:\..*)?)$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[a-zA-Z0-9_-]+$/;

export class RestorePointError extends Error {
  constructor(code, message) { super(`${code}: ${message}`); this.code = code; }
}
const fail = (code, message) => { throw new RestorePointError(code, message); };
const sha256 = data => createHash("sha256").update(data).digest("hex");
const canonical = value => JSON.stringify(sortKeys(value));
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(k => [k, sortKeys(value[k])]));
  return value;
}
const fileMode = stat => stat.mode & 0o7777;

function defaultRuntimeVersion() {
  const pkg = fileURLToPath(new URL("../../packages/bot-runtime/package.json", import.meta.url));
  return existsSync(pkg) ? JSON.parse(readFileSync(pkg, "utf8")).version : null;
}

/** fsync helpers: critical writes must survive a power loss, not merely a process exit. */
function fsyncFile(path) {
  let fd;
  try { fd = openSync(path, "r+"); } catch { fd = openSync(path, "r"); }
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function fsyncDirectory(path) {
  let fd;
  try { fd = openSync(path, "r"); }
  catch (error) { if (["EINVAL", "ENOTSUP", "EISDIR", "EPERM", "EACCES", "EBADF"].includes(error.code)) return; throw error; }
  try { fsyncSync(fd); }
  catch (error) { if (!["EINVAL", "ENOTSUP", "EPERM", "EBADF"].includes(error.code)) throw error; }
  finally { closeSync(fd); }
}
function writeDurable(path, data, mode) {
  writeFileSync(path, data, { mode, flag: "wx" });
  fsyncFile(path);
}
/** Fsync every directory below root, bottom-up, so renamed entries inside them are durable too. */
function fsyncTree(root) {
  const dirs = [root];
  const walk = rel => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      const path = rel ? `${rel}/${name}` : name;
      if (lstatSync(join(root, path)).isDirectory()) { dirs.push(join(root, path)); walk(path); }
    }
  };
  walk("");
  for (const dir of dirs.reverse()) fsyncDirectory(dir);
}

const isWithin = (parent, child) => {
  const rel = relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};
/** Resolve symlinks in the existing prefix of a path that may not exist yet. */
function realpathFor(path) {
  const absolute = resolve(path);
  const tail = [];
  let current = absolute;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    tail.unshift(basename(current));
    current = parent;
  }
  let real = current;
  try { real = realpathSync(current); } catch { /* keep the lexical path when the prefix is unreadable */ }
  return resolve(real, ...tail);
}
function pathsOverlap(a, b) {
  const realA = realpathFor(a), realB = realpathFor(b);
  return isWithin(realA, realB) || isWithin(realB, realA);
}

/** Describes one path without following links. Sockets, FIFOs and devices are refused rather than skipped. */
function describe(root, path) {
  const stat = lstatSync(join(root, path));
  if (stat.isSymbolicLink()) return { path, type: "symlink", target: readlinkSync(join(root, path)) };
  if (stat.isDirectory()) return { path, type: "dir", mode: fileMode(stat) };
  if (stat.isFile()) {
    const data = readFileSync(join(root, path));
    return { path, type: "file", mode: fileMode(stat), bytes: data.length, sha256: sha256(data) };
  }
  fail("restore-point/unsupported-file", `${path} is not a file, directory or symbolic link`);
}
/** Lists the given top-level names (default: every child) and everything below them, in a stable order. */
function listTree(root, names = readdirSync(root).sort()) {
  const out = [];
  const walk = path => {
    const entry = describe(root, path);
    out.push(entry);
    if (entry.type === "dir") for (const name of readdirSync(join(root, path)).sort()) walk(`${path}/${name}`);
  };
  for (const name of names) walk(name);
  return out;
}

/**
 * Reads a database without touching it. `immutable=1` prevents SQLite from creating `-wal`/`-shm` files or
 * taking write locks next to the restore point, which is what makes verification byte-for-byte read-only.
 */
function sqliteFacts(path) {
  const db = new DatabaseSync(`${pathToFileURL(path).href}?immutable=1`, { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").all().map(r => r.integrity_check).join("; ");
    const userVersion = db.prepare("PRAGMA user_version").get().user_version;
    const schema = db.prepare("SELECT type, name, coalesce(sql, '') AS sql FROM sqlite_schema ORDER BY type, name").all()
      .map(r => `${r.type}\u0000${r.name}\u0000${r.sql}`).join("\n");
    return { integrity, userVersion, schemaDigest: sha256(schema) };
  } finally { db.close(); }
}

/**
 * Takes the exclusive lock of one database and checkpoints its WAL. A runtime that has used the database keeps a
 * shared lock while it runs, so this fails with SQLITE_BUSY instead of waiting. The lock persists until close().
 */
function lockDatabase(path) {
  for (const suffix of ["-journal"]) {
    if (existsSync(path + suffix)) fail("restore-point/hot-journal", `${basename(path)}${suffix} exists; open the database with its program first`);
  }
  let db;
  try {
    db = new DatabaseSync(path);
    db.exec("PRAGMA busy_timeout = 0");
    db.prepare("PRAGMA locking_mode = EXCLUSIVE").get();
    db.exec("BEGIN EXCLUSIVE");
    db.prepare("SELECT count(*) FROM sqlite_schema").get();
    db.exec("COMMIT");
    const checkpoint = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (checkpoint && checkpoint.busy !== 0) fail("restore-point/writer-active", `${basename(path)} checkpoint is busy`);
    return db;
  } catch (error) {
    try { db?.close(); } catch { /* already closed */ }
    if (error instanceof RestorePointError) throw error;
    fail("restore-point/writer-active", `${basename(path)} is in use by another connection (${error.message}); stop bot-runtime first`);
  }
}

// Snapshot the selected roles, never local file names or key contents. A key stored among
// normal data entries would otherwise be copied into the point and replaced on restore.
export function externalCredentialFacts(dataDir, env = process.env) {
  return connectorKeyFiles(env).map(({ name, path }) => {
    try {
      const stat = lstatSync(path);
      if (stat.isFile() && stat.nlink === 1 && !pathsOverlap(dataDir, path)) {
        return { name, present: true, sha256: sha256(readConnectorKey(path)) };
      }
    } catch { /* File-system diagnostics can contain private paths. */ }
    fail("restore-point/credential-invalid", `${name} requires a readable independent connector key outside the data directory`);
  });
}

function credentialFacts(dataDir, env) {
  // Keep the existing raw-byte digest so points made before external roles were supported still match.
  const path = join(dataDir, DEFAULT_CONNECTOR_KEY);
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st && (!st.isFile() || st.nlink !== 1)) fail("restore-point/credential-invalid", "invalid local connector key file");
  return [{ name: DEFAULT_CONNECTOR_KEY, present: Boolean(st), ...(st && { sha256: sha256(readFileSync(path)) }) },
    ...externalCredentialFacts(dataDir, env)];
}

function configFacts(configPath) {
  if (!configPath) fail("restore-point/config-missing", "--config is required");
  if (!existsSync(configPath)) fail("restore-point/config-missing", `${basename(configPath)} not found`);
  const data = readFileSync(configPath);
  let parsed;
  try { parsed = JSON.parse(data.toString("utf8")); } catch { fail("restore-point/config-invalid", "config is not JSON"); }
  if (typeof parsed?.nodeId !== "string" || !parsed.nodeId) fail("restore-point/config-invalid", "config has no nodeId");
  return { data, file: { name: basename(configPath), bytes: data.length, sha256: sha256(data) }, nodeId: parsed.nodeId, platformId: parsed.platformId ?? null };
}

/** Top-level data entries that belong to the restore point: everything except credentials, SQLite side files and tool state. */
function dataEntries(dataDir) {
  return readdirSync(dataDir).sort().filter(name => !CREDENTIALS.includes(name) && !TOOL_STATE.test(name)
    && !SIDE_FILES.some(s => DATABASES.some(db => name === db + s)));
}
function sideFileNames(dataDir) {
  return DATABASES.flatMap(db => SIDE_FILES.map(s => db + s)).filter(name => existsSync(join(dataDir, name)));
}

function assertSafeRelativePath(path) {
  if (typeof path !== "string" || !path || path.includes("\0") || path.includes("\\")
    || path.startsWith("/") || path.split("/").some(segment => segment === "" || segment === "." || segment === "..")) {
    fail("restore-point/integrity", `unsafe path in restore point: ${String(path)}`);
  }
  return path;
}
function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) fail("restore-point/not-a-restore-point", "manifest is not an object");
  if (manifest.kind !== RESTORE_POINT_KIND || manifest.schemaVersion !== SCHEMA_VERSION) fail("restore-point/not-a-restore-point", "manifest kind or schema is not a stopped-writer restore point");
  if (typeof manifest.id !== "string" || !SAFE_ID.test(manifest.id)) fail("restore-point/integrity", "invalid restore point id");
  if (!manifest.node || typeof manifest.node.nodeId !== "string" || !manifest.node.nodeId) fail("restore-point/integrity", "manifest has no nodeId");
  if (!manifest.versions || typeof manifest.versions.runtime !== "string" || !manifest.versions.runtime) fail("restore-point/version-unknown", "manifest has no runtime version");
  const config = manifest.config;
  if (!config || typeof config.name !== "string" || !config.name || config.name === "." || config.name === ".."
    || config.name.includes("/") || config.name.includes("\\") || !SHA256_HEX.test(config.sha256) || typeof config.bytes !== "number") {
    fail("restore-point/integrity", "invalid config record in manifest");
  }
  if (!Array.isArray(manifest.components) || !Array.isArray(manifest.files)) fail("restore-point/integrity", "manifest lists are missing");
  const records = manifest.credentials;
  if (!Array.isArray(records) || records[0]?.name !== DEFAULT_CONNECTOR_KEY) fail("restore-point/integrity", "manifest credentials are missing");
  const names = new Set();
  for (const row of records) {
    const local = row?.name === DEFAULT_CONNECTOR_KEY;
    const absent = local && row.present === false && row.sha256 === undefined;
    if (!row || names.has(row.name) || (!local && !CONNECTOR_KEY_VARS.includes(row.name))
      || (!absent && (row.present !== true || typeof row.sha256 !== "string" || !SHA256_HEX.test(row.sha256)))) {
      fail("restore-point/integrity", "invalid credential record");
    }
    names.add(row.name);
  }
  const components = new Map();
  for (const component of manifest.components) {
    if (!component || typeof component.name !== "string" || !REQUIRED_COMPONENTS.includes(component.name)
      || components.has(component.name) || typeof component.present !== "boolean") {
      fail("restore-point/integrity", "invalid component record in manifest");
    }
    const expectedKind = DATABASES.includes(component.name) ? "sqlite" : "directory";
    if (component.kind !== expectedKind) fail("restore-point/integrity", `${component.name} has the wrong kind`);
    if (!component.present && component.declaredAbsent !== true) fail("restore-point/missing-component", `${component.name} absent without declaration`);
    components.set(component.name, component);
  }
  for (const name of REQUIRED_COMPONENTS) if (!components.has(name)) fail("restore-point/missing-component", `${name} is not recorded`);
  if (!components.get("ledger.sqlite").present) fail("restore-point/missing-component", "ledger.sqlite is always required");
  const seen = new Set();
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== "object") fail("restore-point/integrity", "invalid file record in manifest");
    assertSafeRelativePath(entry.path);
    if (seen.has(entry.path)) fail("restore-point/integrity", `duplicate path in manifest: ${entry.path}`);
    seen.add(entry.path);
    const top = entry.path.split("/")[0];
    if (CREDENTIALS.includes(top) || TOOL_STATE.test(top)) fail("restore-point/integrity", `reserved path in manifest: ${entry.path}`);
    const component = components.get(top);
    if (component && !component.present) fail("restore-point/missing-component", `${top} is declared absent but has files`);
    if (!["file", "dir", "symlink"].includes(entry.type)) fail("restore-point/integrity", `invalid type for ${entry.path}`);
    if (entry.type === "file" && (typeof entry.bytes !== "number" || !SHA256_HEX.test(entry.sha256))) fail("restore-point/integrity", `invalid file record for ${entry.path}`);
    if (entry.type === "symlink" && typeof entry.target !== "string") fail("restore-point/integrity", `invalid symlink record for ${entry.path}`);
    if (entry.type !== "symlink" && typeof entry.mode !== "number") fail("restore-point/integrity", `missing mode for ${entry.path}`);
  }
  return { manifest, components };
}

export async function createBotRestorePoint(options) {
  const dataDir = resolve(options.dataDir);
  const outputDir = resolve(options.outputDir);
  const hook = options.onStep ?? (() => {});
  const allowAbsent = new Set(options.allowAbsent ?? []);
  for (const name of allowAbsent) if (!REQUIRED_COMPONENTS.includes(name)) fail("restore-point/args-invalid", `unknown component ${name}`);
  if (!existsSync(dataDir) || !lstatSync(dataDir).isDirectory()) fail("restore-point/data-missing", "data directory not found");
  if (existsSync(outputDir)) fail("restore-point/output-exists", "output directory already exists");
  if (pathsOverlap(dataDir, outputDir)) fail("restore-point/args-invalid", "output must be outside the data directory");
  const config = configFacts(options.configPath && resolve(options.configPath));
  // Shared restore lock for the whole copy: no restore can start, and none may be running.
  assertJournalFinished(dataDir);
  const restoreLock = acquireRestoreLock(dataDir, "shared", hook);
  try {
    assertJournalFinished(dataDir);
    return await createLocked({ options, dataDir, outputDir, hook, allowAbsent, config, restoreLock });
  } finally { restoreLock.release(); }
}

async function createLocked({ options, dataDir, outputDir, hook, allowAbsent, config, restoreLock }) {

  const components = [];
  for (const name of REQUIRED_COMPONENTS) {
    const present = existsSync(join(dataDir, name));
    if (!present && !allowAbsent.has(name)) fail("restore-point/missing-component", `${name} is missing; pass it in allowAbsent only if this node never used it`);
    const kind = DATABASES.includes(name) ? "sqlite" : "directory";
    if (present && !(kind === "sqlite" ? lstatSync(join(dataDir, name)).isFile() : lstatSync(join(dataDir, name)).isDirectory())) fail("restore-point/unsupported-file", `${name} has the wrong type`);
    components.push({ name, kind, present, ...(present ? {} : { declaredAbsent: true }) });
  }
  if (!components.find(c => c.name === "ledger.sqlite").present) fail("restore-point/missing-component", "ledger.sqlite is always required");

  const locks = [];
  const partial = join(dirname(outputDir), `.${basename(outputDir)}.partial-${randomBytes(6).toString("hex")}`);
  try {
    for (const c of components) if (c.kind === "sqlite" && c.present) locks.push(lockDatabase(join(dataDir, c.name)));
    hook("locked");
    const credentials = credentialFacts(dataDir, options.env);
    const before = listTree(dataDir, dataEntries(dataDir));
    mkdirSync(join(partial, "data"), { recursive: true, mode: 0o700 });
    mkdirSync(join(partial, "config"), { mode: 0o700 });
    for (const entry of before) {
      const target = join(partial, "data", entry.path);
      if (entry.type === "dir") mkdirSync(target, { recursive: true, mode: 0o700 });
      else if (entry.type === "symlink") symlinkSync(entry.target, target);
      else {
        const data = readFileSync(join(dataDir, entry.path));
        if (sha256(data) !== entry.sha256) fail("restore-point/source-changed", `${entry.path} changed during the copy`);
        writeDurable(target, data, 0o600);
        hook("copied", entry.path);
      }
    }
    for (const entry of before) if (entry.type !== "symlink") chmodSync(join(partial, "data", entry.path), entry.mode);
    writeDurable(join(partial, "config", config.file.name), config.data, 0o600);
    const after = listTree(dataDir, dataEntries(dataDir));
    if (canonical(after) !== canonical(before)) fail("restore-point/source-changed", "the data directory changed while the restore point was taken");
    hook("verified-source");

    for (const c of components) {
      if (!c.present) continue;
      if (c.kind === "sqlite") {
        const facts = sqliteFacts(join(partial, "data", c.name));
        if (facts.integrity !== "ok") fail("restore-point/integrity", `${c.name}: ${facts.integrity}`);
        Object.assign(c, facts);
      } else {
        const files = before.filter(e => e.path.startsWith(`${c.name}/`));
        c.entries = files.length;
        c.treeDigest = sha256(canonical(files));
      }
    }
    // SQLite reads above are immutable; a clean copy must not contain side files.
    for (const e of listTree(join(partial, "data"))) {
      if (SIDE_FILES.some(s => DATABASES.some(db => e.path === db + s))) rmSync(join(partial, "data", e.path));
    }
    const copied = listTree(join(partial, "data"));
    if (canonical(copied) !== canonical(before)) fail("restore-point/integrity", "copied tree differs from the source");

    const manifest = {
      kind: RESTORE_POINT_KIND, schemaVersion: SCHEMA_VERSION, class: "stopped-writer-restore-point",
      id: options.id ?? `rp_${randomBytes(12).toString("hex")}`,
      createdAt: new Date(options.now ?? Date.now()).toISOString(),
      node: { nodeId: config.nodeId, platformId: config.platformId },
      versions: {
        runtime: options.runtimeVersion ?? defaultRuntimeVersion(),
        runtimeBuild: options.runtimeBuild ?? process.env.BOT_RUNTIME_VERSION ?? null,
        node: process.version,
        sqlite: (() => { const db = new DatabaseSync(":memory:"); try { return db.prepare("SELECT sqlite_version() AS v").get().v; } finally { db.close(); } })(),
      },
      components, config: config.file, credentials, files: before,
    };
    if (!manifest.versions.runtime) fail("restore-point/version-unknown", "runtime version could not be determined; pass runtimeVersion");
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    writeDurable(join(partial, "manifest.json"), text, 0o600);
    hook("manifest");
    writeDurable(join(partial, "COMPLETE"), `${sha256(text)}\n`, 0o600);
    fsyncTree(partial);
    fsyncDirectory(dirname(outputDir));
    if (canonical(credentialFacts(dataDir, options.env)) !== canonical(credentials)) fail("restore-point/source-changed", "connector credentials changed during the copy");
    restoreLock.check();
    renameSync(partial, outputDir);
    fsyncDirectory(dirname(outputDir));
    hook("complete");
    return { outputDir, manifest, manifestSha256: sha256(text) };
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  } finally {
    for (const db of locks) db.close();
  }
}

/** Full verification: marker, manifest digest, every file hash, no extra or missing files, SQLite integrity. Read-only. */
export function verifyBotRestorePoint(restorePoint) {
  const dir = resolve(restorePoint);
  const manifestPath = join(dir, "manifest.json");
  let manifestStat;
  try { manifestStat = lstatSync(manifestPath); } catch { fail("restore-point/not-a-restore-point", "manifest.json missing"); }
  if (!manifestStat.isFile()) fail("restore-point/not-a-restore-point", "manifest.json is not a regular file");
  const text = readFileSync(manifestPath, "utf8");
  let manifest;
  try { manifest = JSON.parse(text); } catch { fail("restore-point/integrity", "manifest is not JSON"); }
  // An online `backup-sqlite.mjs` snapshot has a manifest but is not a restore point.
  if (manifest?.kind !== RESTORE_POINT_KIND || manifest.schemaVersion !== SCHEMA_VERSION) fail("restore-point/not-a-restore-point", "manifest kind or schema is not a stopped-writer restore point");
  const completePath = join(dir, "COMPLETE");
  let completeStat;
  try { completeStat = lstatSync(completePath); } catch { fail("restore-point/incomplete", "COMPLETE marker missing"); }
  if (!completeStat.isFile()) fail("restore-point/incomplete", "COMPLETE marker is not a regular file");
  if (readFileSync(completePath, "utf8").trim() !== sha256(text)) fail("restore-point/integrity", "manifest digest does not match COMPLETE");
  // A restore point contains exactly these entries; nested restore points or dropped copies are refused.
  const topLevel = readdirSync(dir).sort();
  const extraTop = topLevel.filter(name => !["data", "config", "manifest.json", "COMPLETE"].includes(name));
  if (extraTop.length) fail("restore-point/integrity", `unexpected entries in restore point: ${extraTop.slice(0, 3).join(", ")}`);
  const dataPath = join(dir, "data"), configDir = join(dir, "config");
  let dataStat, configStat;
  try { dataStat = lstatSync(dataPath); configStat = lstatSync(configDir); }
  catch { fail("restore-point/integrity", "restore point data or config directory is missing"); }
  if (!dataStat.isDirectory() || !configStat.isDirectory()) fail("restore-point/integrity", "restore point data or config directory is missing");
  const { components } = validateManifest(manifest);
  const configEntries = readdirSync(configDir).sort();
  if (configEntries.length !== 1 || configEntries[0] !== manifest.config.name) fail("restore-point/integrity", "config copy is missing or extra files are present");
  for (const name of REQUIRED_COMPONENTS) {
    const c = components.get(name);
    if (c.present !== existsSync(join(dataPath, name))) fail("restore-point/missing-component", `${name} presence differs from the manifest`);
    if (c.present) {
      const stat = lstatSync(join(dataPath, name));
      if (c.kind === "sqlite" ? !stat.isFile() : !stat.isDirectory()) fail("restore-point/integrity", `${name} has the wrong type`);
    }
  }
  // Side files are refused, never deleted: verification is read-only and leaves the bytes and directory unchanged.
  for (const c of manifest.components.filter(c => c.present && c.kind === "sqlite")) {
    for (const suffix of SIDE_FILES) {
      if (existsSync(join(dataPath, c.name + suffix))) fail("restore-point/integrity", `${c.name}${suffix} exists in the restore point`);
    }
  }
  const actual = listTree(dataPath);
  if (canonical(actual) !== canonical(manifest.files)) {
    const want = new Map(manifest.files.map(f => [f.path, canonical(f)]));
    const have = new Map(actual.map(f => [f.path, canonical(f)]));
    const missing = [...want.keys()].filter(p => !have.has(p));
    const extra = [...have.keys()].filter(p => !want.has(p));
    const changed = [...want.keys()].filter(p => have.has(p) && have.get(p) !== want.get(p));
    fail(missing.length ? "restore-point/missing-file" : "restore-point/integrity", `missing ${missing.length}, extra ${extra.length}, changed ${changed.length}: ${[...missing, ...extra, ...changed].slice(0, 3).join(", ")}`);
  }
  for (const c of manifest.components) {
    if (!c.present) continue;
    if (c.kind === "sqlite") {
      const facts = sqliteFacts(join(dataPath, c.name));
      if (facts.integrity !== "ok" || facts.userVersion !== c.userVersion || facts.schemaDigest !== c.schemaDigest) fail("restore-point/integrity", `${c.name} integrity or schema differs`);
    } else if (sha256(canonical(manifest.files.filter(e => e.path.startsWith(`${c.name}/`)))) !== c.treeDigest) fail("restore-point/integrity", `${c.name} tree digest differs`);
  }
  const config = join(configDir, manifest.config.name);
  if (!lstatSync(config).isFile() || sha256(readFileSync(config)) !== manifest.config.sha256) fail("restore-point/integrity", "config copy differs");
  return { manifest, manifestSha256: sha256(text) };
}

function readJournal(dataDir) {
  const path = join(dataDir, RESTORE_JOURNAL);
  let stat;
  try { stat = lstatSync(path); } catch (error) { if (error.code === "ENOENT") return null; fail("restore/journal-invalid", "restore journal cannot be inspected"); }
  if (!stat.isFile()) fail("restore/journal-invalid", "restore journal is not a regular file; inspect it by hand");
  let parsed;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); }
  catch { fail("restore/journal-invalid", "restore journal is unreadable; inspect it by hand"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.state !== "string") fail("restore/journal-invalid", "restore journal is malformed; inspect it by hand");
  if (parsed.state === "complete") {
    if (typeof parsed.restorePointId !== "string" || typeof parsed.manifestSha256 !== "string" || !SHA256_HEX.test(parsed.manifestSha256)
      || typeof parsed.configPath !== "string" || typeof parsed.restoreConfig !== "boolean" || typeof parsed.staging !== "string"
      || typeof parsed.preRestore !== "string" || typeof parsed.startedAt !== "string" || typeof parsed.completedAt !== "string") {
      fail("restore/journal-invalid", "completed restore journal is incomplete or malformed; inspect it by hand");
    }
  }
  return parsed;
}
function writeJournal(dataDir, journal) {
  const path = join(dataDir, RESTORE_JOURNAL), temp = `${path}.${randomBytes(4).toString("hex")}`;
  writeDurable(temp, `${JSON.stringify(journal, null, 2)}\n`, 0o600);
  renameSync(temp, path);
  fsyncDirectory(dataDir);
}
/*
 * Restore lock. `.restore-lock.sqlite` is an empty SQLite file that is only ever locked, never written or deleted.
 * SQLite takes POSIX advisory record locks on it, which the kernel drops when the holder exits, is killed or the
 * machine loses power. That replaces the earlier `.restore-lock/owner.json` directory, whose stale-lock takeover
 * judged liveness by PID: a reused PID, a holder in another PID namespace, a lost owner file or two contenders
 * renaming the same stale directory could each let two restores run. Nothing here reads a PID or steals a lock.
 *
 * - restore holds the lock exclusively; create, the entrypoint guard and the runtime hold it shared, so a restore
 *   never overlaps a create or a started runtime, and neither can start during a restore.
 * - Before every move inside the data directory the exclusive holder proves the path still names the file it
 *   locks and the directory it started in (`check()`); a replaced data directory or lock file stops it.
 * - An unfinished journal without the lock file means the lock file was removed by hand; that is refused instead of
 *   creating a fresh lock that a paused holder of the removed file would not see.
 * - The lock file must not be opened by any other code in a holder process: closing any descriptor of a file drops
 *   that process's POSIX locks on it. SQLite keeps its own descriptors open while its locks are held.
 */
export const LEGACY_RESTORE_LOCK = ".restore-lock";
function fileIdentity(path) {
  try { const s = statSync(path); return `${s.dev}:${s.ino}`; } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
function assertNoLegacyLock(dir) {
  if (existsSync(join(dir, LEGACY_RESTORE_LOCK))) {
    fail("restore/in-progress", `${LEGACY_RESTORE_LOCK}/ from an earlier restore tool exists; make sure no restore-point.mjs is running anywhere on this data directory, then remove it by hand`);
  }
}
function lockBusy(error) {
  return /locked|busy/i.test(String(error?.message)) || ["SQLITE_BUSY", "SQLITE_LOCKED"].includes(error?.code) || [5, 6].includes(error?.errcode);
}
function openLockDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 0");
  return db;
}
/** Takes the restore lock without waiting. mode "exclusive" for restore, "shared" for create and the runtime. */
function acquireRestoreLock(dataDir, mode, hook = () => {}) {
  const dir = resolve(dataDir);
  const lockPath = join(dir, RESTORE_LOCK);
  hook("lock-acquiring", mode);
  assertNoLegacyLock(dir);
  const dirId = fileIdentity(dir);
  if (!dirId || !statSync(dir).isDirectory()) fail("restore/data-missing", "data directory not found");
  let lockStat;
  try { lockStat = lstatSync(lockPath); } catch (error) { if (error.code !== "ENOENT") throw error; }
  if (lockStat && !lockStat.isFile()) fail("restore/lock-invalid", `${RESTORE_LOCK} is not a regular file; inspect it by hand`);
  if (!lockStat) {
    // Read before creating the lock: a journal can only be unfinished if an earlier restore created the lock file.
    // No mode may create a fresh lock file then, or a later restore could lock it beside a paused holder.
    const journal = readJournal(dir);
    if (journal && journal.state !== "complete") fail("restore/lock-missing", `${RESTORE_LOCK} is missing while restore ${journal.restorePointId} is ${journal.state}; it was removed by hand. Make sure no restore-point.mjs is running, then create an empty ${RESTORE_LOCK} file and rerun`);
  }
  let db;
  try {
    db = openLockDatabase(lockPath);
    // MEMORY: no journal file next to the lock, nothing is ever written.
    db.prepare("PRAGMA journal_mode = MEMORY").get();
    if (mode === "exclusive") db.exec("BEGIN EXCLUSIVE");
    else { db.exec("BEGIN"); db.prepare("SELECT count(*) FROM sqlite_schema").get(); }
  } catch (error) {
    try { db?.close(); } catch { /* already closed */ }
    if (lockBusy(error)) fail("restore/in-progress", mode === "exclusive"
      ? "another restore, a create or a running bot-runtime holds the restore lock of this data directory"
      : "a restore holds the restore lock of this data directory; wait for restore-point.mjs restore to finish or rerun it");
    throw error;
  }
  const lockId = fileIdentity(lockPath);
  const lock = {
    mode, dir, path: lockPath,
    /** Proves the lock still guards this data directory. Called before every move by the exclusive holder. */
    check() {
      if (fileIdentity(dir) !== dirId) fail("restore/lock-lost", "the data directory was replaced while the restore held its lock; stop and inspect it by hand");
      if (fileIdentity(lockPath) !== lockId) fail("restore/lock-lost", `${RESTORE_LOCK} was removed or replaced while held; stop and inspect it by hand`);
      assertNoLegacyLock(dir);
      if (mode !== "exclusive") return;
      // Same inode still locked: a fresh connection in this process conflicts with our own lock. If it gets the
      // lock, the path names a file nobody (including us) holds.
      let probe;
      try {
        probe = openLockDatabase(lockPath);
        probe.prepare("PRAGMA journal_mode = MEMORY").get();
        probe.exec("BEGIN EXCLUSIVE");
      } catch (error) {
        if (lockBusy(error)) return;
        throw error;
      } finally { try { probe?.close(); } catch { /* already closed */ } }
      fail("restore/lock-lost", `${RESTORE_LOCK} is no longer locked by this restore; stop and inspect it by hand`);
    },
    release() { try { db.exec("ROLLBACK"); } catch { /* nothing open */ } db.close(); },
  };
  try {
    lock.check();
    hook("lock-acquired", mode);
  } catch (error) { lock.release(); throw error; }
  return lock;
}

function assertJournalFinished(dir) {
  const journal = readJournal(dir);
  if (journal && journal.state !== "complete") fail("restore/in-progress", `restore ${journal.restorePointId} is ${journal.state}; rerun restore-point.mjs restore with the same restore point`);
}

/**
 * Entrypoint guard for the runtime's whole lifetime: refuses an unfinished restore or a restore in progress and then
 * keeps the restore lock shared, so no restore can start while this process runs. The lock is dropped with the
 * process; `release()` drops it earlier. Creates the data directory if it does not exist yet.
 */
export function holdRestoreGuard(dataDir, { onStep } = {}) {
  const dir = resolve(dataDir);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Checked before and after taking the lock: an unfinished restore is reported as such, not as a lock problem.
  assertJournalFinished(dir);
  const lock = acquireRestoreLock(dir, "shared", onStep);
  try { assertJournalFinished(dir); } catch (error) { lock.release(); throw error; }
  return lock;
}

/** One-shot check: an unfinished restore or a live restore process must be cleared before the runtime may open data. */
export function assertNoPendingRestore(dataDir) {
  const dir = resolve(dataDir);
  assertJournalFinished(dir);
  if (!existsSync(dir)) return;
  holdRestoreGuard(dir).release();
}

function validateResumeJournal(journal, { manifest, manifestSha256, configPath }) {
  if (!["staging", "aside", "moving-in"].includes(journal.state)) fail("restore/journal-invalid", `unknown restore state ${String(journal.state)}`);
  if (typeof journal.restorePointId !== "string" || typeof journal.manifestSha256 !== "string" || !SHA256_HEX.test(journal.manifestSha256)
    || typeof journal.configPath !== "string" || typeof journal.restoreConfig !== "boolean" || typeof journal.startedAt !== "string") {
    fail("restore/journal-invalid", "restore journal is incomplete or malformed");
  }
  if (journal.manifestSha256 !== manifestSha256) fail("restore/in-progress", `another restore (${journal.restorePointId}) is unfinished`);
  if (journal.restorePointId !== manifest.id) fail("restore/journal-invalid", "restore point id changed");
  const staging = journal.staging, preRestore = journal.preRestore;
  if (typeof staging !== "string" || typeof preRestore !== "string" || !staging.startsWith(".restore-staging-")) fail("restore/journal-invalid", "restore staging path is invalid");
  const attempt = staging.slice(".restore-staging-".length);
  if (!SAFE_ID.test(attempt) || staging !== `.restore-staging-${attempt}` || preRestore !== `.pre-restore-${attempt}` || !attempt.startsWith(`${manifest.id}-`)) {
    fail("restore/journal-invalid", "restore paths or state changed");
  }
  if (resolve(journal.configPath) !== configPath) fail("restore/journal-invalid", "restore config path changed");
  for (const flag of ["asideFresh", "movingInFresh"]) if (journal[flag] !== undefined && typeof journal[flag] !== "boolean") fail("restore/journal-invalid", `restore journal ${flag} is invalid`);
}

function quarantineTopLevel(dataDir, pre, name, move) {
  mkdirSync(pre, { recursive: true, mode: 0o700 });
  const destination = join(pre, `.reappeared-${randomBytes(6).toString("hex")}-${name}`);
  move(join(dataDir, name), destination);
  fsyncDirectory(dataDir);
  fsyncDirectory(pre);
}
function buildStaging({ staging, manifest, source, hook, label, lock }) {
  lock.check();
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { mode: 0o700 });
  for (const entry of manifest.files) {
    const target = join(staging, entry.path);
    if (entry.type === "dir") mkdirSync(target, { recursive: true, mode: 0o700 });
    else if (entry.type === "symlink") symlinkSync(entry.target, target);
    else {
      const data = readFileSync(join(source, entry.path));
      if (sha256(data) !== entry.sha256) fail("restore/integrity", `${entry.path} changed in the restore point`);
      writeDurable(target, data, 0o600);
      hook(label, entry.path);
    }
  }
  for (const entry of manifest.files) if (entry.type !== "symlink") chmodSync(join(staging, entry.path), entry.mode);
  fsyncTree(staging);
  if (canonical(listTree(staging)) !== canonical(manifest.files)) fail("restore/integrity", "staged tree differs from the manifest");
}

/**
 * Restores a verified restore point into a stopped node's data directory. Existing entries are moved, not deleted,
 * to `.pre-restore-<id>/`. Every step is journaled; rerunning with the same restore point resumes after an
 * interruption. Credentials stay in place and must match the recorded digest. Configuration must match unless
 * `restoreConfig` is set for this call, in which case the recorded copy replaces it and the current file is kept.
 */
export async function restoreBotRestorePoint(options) {
  const dataDir = resolve(options.dataDir);
  const restorePoint = resolve(options.restorePoint);
  if (pathsOverlap(restorePoint, dataDir)) fail("restore/args-invalid", "restore point and data directory must not contain each other");
  const { manifest, manifestSha256 } = verifyBotRestorePoint(restorePoint);
  const source = join(restorePoint, "data");
  const runtimeVersion = options.runtimeVersion ?? defaultRuntimeVersion();
  if (runtimeVersion !== manifest.versions.runtime) fail("restore/version-mismatch", `restore point is for runtime ${manifest.versions.runtime}, target program is ${runtimeVersion}`);
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const configPath = resolve(options.configPath ?? fail("restore/config-missing", "--config is required"));
  const hook = options.onStep ?? (() => {});
  const lock = acquireRestoreLock(dataDir, "exclusive", hook);
  // Every rename, journal write and removal inside the data directory first proves the lock still guards it.
  const move = (from, to) => { lock.check(); renameSync(from, to); };
  const saveJournal = value => { lock.check(); writeJournal(dataDir, value); };
  try {
    let journal = readJournal(dataDir);
    const resuming = Boolean(journal && journal.state !== "complete");
    if (resuming) validateResumeJournal(journal, { manifest, manifestSha256, configPath });
    const current = configFacts(configPath);
    if (current.nodeId !== manifest.node.nodeId) fail("restore/node-mismatch", "restore point belongs to a different nodeId");
    // restoreConfig is a per-invocation permission: resuming does not silently carry an earlier flag.
    if (current.file.sha256 !== manifest.config.sha256 && !options.restoreConfig) fail("restore/config-mismatch", "config differs from the restore point; review it or pass restoreConfig");
    const checkCredentials = () => {
      if (canonical(credentialFacts(dataDir, options.env)) !== canonical(manifest.credentials)) fail("restore/credential-mismatch", "connector credentials differ from the restore point");
    };
    checkCredentials();
    const assertStopped = () => { for (const name of DATABASES) if (existsSync(join(dataDir, name))) lockDatabase(join(dataDir, name)).close(); };
    if (!resuming) {
      assertStopped();
      const attempt = `${manifest.id}-${randomBytes(4).toString("hex")}`;
      journal = { restorePointId: manifest.id, manifestSha256, state: "staging", startedAt: new Date(options.now ?? Date.now()).toISOString(),
        configPath, restoreConfig: Boolean(options.restoreConfig), staging: `.restore-staging-${attempt}`, preRestore: `.pre-restore-${attempt}` };
      saveJournal(journal);
      try { assertStopped(); }
      catch (error) { lock.check(); rmSync(join(dataDir, RESTORE_JOURNAL), { force: true }); fsyncDirectory(dataDir); throw error; }
    } else {
      assertStopped();
    }
    hook("journal", journal.state);
    const staging = join(dataDir, journal.staging), pre = join(dataDir, journal.preRestore);
    const advance = state => {
      journal = { ...journal, state,
        ...(state === "aside" ? { asideFresh: true } : {}),
        ...(state === "moving-in" ? { movingInFresh: true } : {}),
        ...(state === "complete" ? { completedAt: new Date(options.now ?? Date.now()).toISOString() } : {}) };
      saveJournal(journal);
      hook(state);
    };

    if (journal.state === "staging") {
      buildStaging({ staging, manifest, source, hook, label: "staged", lock });
      hook("stage-ready");
      // A runtime that raced in while the staging tree was being written is caught before any live entry moves.
      assertStopped();
      mkdirSync(pre, { recursive: true, mode: 0o700 });
      fsyncDirectory(dataDir);
      advance("aside");
    }

    if (journal.state === "aside") {
      checkCredentials();
      const freshAside = journal.asideFresh === true;
      if (freshAside) { journal = { ...journal, asideFresh: false }; saveJournal(journal); }
      assertStopped();
      mkdirSync(pre, { recursive: true, mode: 0o700 });
      // Nothing has been moved in yet, so every remaining data entry is pre-restore state (resumable).
      for (const name of [...dataEntries(dataDir), ...sideFileNames(dataDir)]) {
        if (!existsSync(join(dataDir, name))) continue;
        if (existsSync(join(pre, name))) {
          // A runtime that started during the move window recreated this name; fail the first pass so the
          // operator stops it, then preserve the reappeared entry on the next pass.
          if (freshAside) fail("restore/integrity", `${name} reappeared during the first move-aside pass; stop the runtime and rerun the same restore point`);
          quarantineTopLevel(dataDir, pre, name, move);
          continue;
        }
        move(join(dataDir, name), join(pre, name));
        hook("moved-aside", name);
      }
      fsyncDirectory(dataDir);
      fsyncDirectory(pre);
      advance("moving-in");
    }

    if (journal.state === "moving-in") {
      const freshMovingIn = journal.movingInFresh === true;
      if (freshMovingIn) { journal = { ...journal, movingInFresh: false }; saveJournal(journal); }
      assertStopped();
      // Rebuild the full staging tree from the verified restore point: this makes a partially moved-in or
      // cleared staging directory idempotent, and lets a recreated runtime entry be quarantined rather than
      // overwritten.
      buildStaging({ staging, manifest, source, hook, label: "restaged", lock });
      const expectedTop = new Map();
      for (const entry of manifest.files) {
        const top = entry.path.split("/")[0];
        if (!expectedTop.has(top)) expectedTop.set(top, []);
        expectedTop.get(top).push(entry);
      }
      for (const name of [...expectedTop.keys()].sort()) {
        const actual = existsSync(join(dataDir, name)) ? listTree(dataDir, [name]) : [];
        if (canonical(actual) === canonical(expectedTop.get(name))) {
          lock.check();
          rmSync(join(staging, name), { recursive: true, force: true });
          continue;
        }
        if (existsSync(join(dataDir, name))) {
          assertStopped();
          if (freshMovingIn) fail("restore/integrity", `${name} appeared during the first move-in pass; stop the runtime and rerun the same restore point`);
          quarantineTopLevel(dataDir, pre, name, move);
        }
        move(join(staging, name), join(dataDir, name));
        hook("moved-in", name);
      }
      // Catch a runtime that opened an already-restored database during the move-in window.
      assertStopped();
      const extras = [...dataEntries(dataDir), ...sideFileNames(dataDir)].filter(name => !expectedTop.has(name) && existsSync(join(dataDir, name)));
      for (const name of extras) {
        const side = SIDE_FILES.some(suffix => DATABASES.some(db => name === db + suffix));
        if (freshMovingIn && !side) fail("restore/integrity", `${name} appeared during the first move-in pass; stop the runtime and rerun the same restore point`);
        quarantineTopLevel(dataDir, pre, name, move);
      }
      fsyncDirectory(dataDir);
      fsyncDirectory(pre);
      if (existsSync(staging)) {
        if (readdirSync(staging).length) fail("restore/integrity", "staging directory was not drained");
        lock.check();
        rmdirSync(staging);
        fsyncDirectory(dataDir);
        hook("staging-removed");
      }
      if (canonical(listTree(dataDir, dataEntries(dataDir))) !== canonical(manifest.files)) fail("restore/integrity", "restored data directory differs from the manifest");
      const currentConfig = readFileSync(journal.configPath);
      if (sha256(currentConfig) !== manifest.config.sha256) {
        if (!options.restoreConfig) fail("restore/config-mismatch", "config differs from the restore point; review it or pass restoreConfig");
        const keep = `${journal.configPath}.${journal.preRestore.slice(1)}`;
        if (!existsSync(keep)) {
          writeDurable(keep, currentConfig, 0o600);
          fsyncDirectory(dirname(journal.configPath));
        }
        hook("config-kept");
        const temp = `${keep}.tmp`;
        if (existsSync(temp)) rmSync(temp, { force: true });
        const configData = readFileSync(join(restorePoint, "config", manifest.config.name));
        if (sha256(configData) !== manifest.config.sha256) fail("restore-point/integrity", "config copy changed during the restore");
        writeDurable(temp, configData, 0o600);
        fsyncDirectory(dirname(journal.configPath));
        hook("config-ready");
        move(temp, journal.configPath);
        fsyncDirectory(dirname(journal.configPath));
        hook("config-replaced");
      }
      checkCredentials();
      advance("complete");
    }
    return { restorePointId: manifest.id, preRestore: pre, journal };
  } finally {
    try { hook("lock-release", "exclusive"); } finally { lock.release(); }
  }
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  const args = { command };
  const flags = { "--data-dir": "dataDir", "--output-dir": "outputDir", "--config": "configPath", "--restore-point": "restorePoint", "--runtime-version": "runtimeVersion" };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flags[flag] && rest[i + 1]) args[flags[flag]] = rest[++i];
    else if (flag === "--allow-absent" && rest[i + 1]) args.allowAbsent = rest[++i].split(",").filter(Boolean);
    else if (flag === "--restore-config") args.restoreConfig = true;
    else if (flag === "--help" || flag === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${flag}`);
  }
  return args;
}

const USAGE = `Usage (bot-runtime must be stopped):
  node deploy/bot-runtime/restore-point.mjs create  --data-dir <dir> --config <bots.json> --output-dir <dir> [--allow-absent knowledge.sqlite,...] [--runtime-version <v>]
  node deploy/bot-runtime/restore-point.mjs verify  --restore-point <dir>
  node deploy/bot-runtime/restore-point.mjs restore --restore-point <dir> --data-dir <dir> --config <bots.json> [--restore-config] [--runtime-version <v>]
For create and restore, supply the node's BOT_CONNECTOR_ENCRYPTION_KEY_FILE and BOT_GOOGLE_ENCRYPTION_KEY_FILE when configured.
`;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  const run = {
    create: () => args.dataDir && args.outputDir && args.configPath && createBotRestorePoint(args).then(r => ({ outputDir: r.outputDir, id: r.manifest.id, manifestSha256: r.manifestSha256 })),
    verify: () => args.restorePoint && Promise.resolve(verifyBotRestorePoint(args.restorePoint)).then(r => ({ id: r.manifest.id, manifestSha256: r.manifestSha256, versions: r.manifest.versions })),
    restore: () => args.restorePoint && args.dataDir && args.configPath && restoreBotRestorePoint(args).then(r => ({ restorePointId: r.restorePointId, state: r.journal.state, preRestore: basename(r.preRestore) })),
  }[args.command];
  const pending = !args.help && run?.();
  if (!pending) { process.stdout.write(USAGE); process.exit(args.help ? 0 : 1); }
  pending.then(result => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)).catch(error => {
    process.stderr.write(`Restore point ${args.command} failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
