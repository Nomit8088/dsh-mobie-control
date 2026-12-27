import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { link, mkdtemp, mkdir, writeFile, rename, rm, realpath, readdir, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { observeDomainCatalog, scanDomainCatalog, scanDomainDiskIssues } from "../src/platform-domain-catalog.ts";

/** The identity an older build wrote: it hashed st_dev too. Default: a nearby
 * mount id so only the device number differs. */
function legacyCatalogId(root, overrides = {}) {
  const st = statSync(root, { bigint: true });
  return createHash("sha256").update(JSON.stringify([
    root, String(overrides.dev ?? (st.dev ^ 1n)), String(overrides.ino ?? st.ino), String(overrides.birthtimeNs ?? st.birthtimeNs),
  ])).digest("hex");
}

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bridge-domain-catalog-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "history"), dataDir = join(dir, "bridge");
  await Promise.all([mkdir(root), mkdir(dataDir)]);
  const listed = new Map();
  const list = async () => [...listed.values()];
  async function add(id, name) {
    const folder = join(root, "project", id);
    await mkdir(folder, { recursive: true });
    const path = join(folder, name);
    // Deliberately not valid zstd. Membership must not be reported as content validation.
    await writeFile(path, "fixture");
    listed.set(id, { header: { id }, location: { path } });
  }
  return { root, dataDir, list, add, listed, hostId: "isolated-host" };
}

test("compares every id and covers all physical generations, including coexisting copies", async t => {
  const f = await fixture(t);
  await f.add("opaque-a", "session.jsonl.zstd");
  await f.add("opaque-a", "session.v4.jsonl.zstd");
  await f.add("opaque-b", "session.v3.jsonl.zstd");
  const observation = await scanDomainCatalog(f.root, f.list);
  assert.deepEqual(observation.counts, { legacy: 1, v3: 1, v4: 1 });
  assert.deepEqual([observation.providerCount, observation.onDiskCount, observation.missing, observation.extra], [2, 2, 0, 0]);
  assert.deepEqual(observation.issues, []);
  assert.equal(observation.contentStatus, "unverified");
  assert.equal(observation.modeEligible, false);
  assert.ok(!JSON.stringify(observation).includes("opaque-a"));
  assert.deepEqual(await readdir(f.dataDir), []);
  f.listed.delete("opaque-a");
  f.listed.set("extra", { header: { id: "extra" } });
  const mismatch = await scanDomainCatalog(f.root, f.list);
  assert.deepEqual([mismatch.missing, mismatch.extra], [1, 1]);
  await assert.rejects(observeDomainCatalog(f), /inventory-mismatch/);
});

test("offline preflight shares disk checks without returning paths or comparing provider rows", async t => {
  const f = await fixture(t);
  await f.add("opaque-a", "session.v4.jsonl.zstd");
  assert.deepEqual(await scanDomainDiskIssues(f.root), []);
  await f.add("opaque-b", "session.v99.jsonl.zstd");
  assert.deepEqual(await scanDomainDiskIssues(f.root), ["no-artifact", "unsupported-artifact"]);
  await assert.rejects(scanDomainDiskIssues(join(f.root, "PRIVATE_PATH")), { message: "domain-catalog/source-unavailable" });
  assert.deepEqual(await readdir(f.dataDir), []);
});

test("external addition and deletion each advance the durable observation, including return to old bytes", async t => {
  const f = await fixture(t);
  await f.add("a", "session.jsonl.zstd");
  const first = await observeDomainCatalog(f);
  assert.equal(first.revision, 1);
  assert.equal((await observeDomainCatalog(f)).revision, 1);
  await f.add("b", "session.v3.jsonl.zstd");
  assert.equal((await observeDomainCatalog(f)).revision, 2);
  await rm(join(f.root, "project", "b"), { recursive: true });
  f.listed.delete("b");
  const third = await observeDomainCatalog(f);
  assert.equal(third.revision, 3);
  assert.equal(third.observation.fingerprint, first.observation.fingerprint);
  await assert.rejects(observeDomainCatalog({ ...f, minimumRevision: 4 }), /revision-rollback/);
  await assert.rejects(observeDomainCatalog({ ...f, hostId: "different" }), /binding-changed/);
  await assert.rejects(observeDomainCatalog({ ...f, dataDir: join(f.root, "project") }), /sidecar-in-history/);
  await rm(join(f.dataDir, "platform-domain-catalog.sqlite"));
  await assert.rejects(observeDomainCatalog({ ...f, minimumRevision: 3 }), /revision-rollback/);
});

test("fixed owner marker contributes to the fingerprint without becoming a session", async t => {
  const f = await fixture(t);
  const first = await observeDomainCatalog(f);
  await writeFile(join(f.root, ".cetus-fixed-owner.v1"), "fixture");
  const marked = await observeDomainCatalog(f);
  assert.equal(marked.revision, first.revision + 1);
  assert.equal(marked.observation.onDiskCount, 0);
  await mkdir(join(f.root, ".cetus-fixed-owner.v2"));
  await writeFile(join(f.root, ".cetus-fixed-owner.v2", "unexpected"), "fixture");
  await assert.rejects(observeDomainCatalog(f), /unknown-session-entry/);
});

test("future sidecar schema fails closed with its contents intact", async t => {
  const f = await fixture(t);
  const file = join(f.dataDir, "platform-domain-catalog.sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA user_version=2; CREATE TABLE future(id INTEGER)");
    await assert.rejects(observeDomainCatalog(f), /unsupported-sidecar-schema/);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 2);
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema").all().map(r => r.name), ["future"]);
  } finally { db.close(); }
});

// Explicit, read-only installed-host probe. Select this single test with --test-name-pattern.
// Metadata may drift while the real host is active; report it independently of ID coverage.
test("installed read-only physical catalog", { skip: !process.env.DSH_CATALOG_RUNTIME }, async () => {
  assert.ok(process.permission && process.execArgv.includes("--permission"));
  assert.ok(!process.permission.has("fs.write"));
  assert.ok(![...process.execArgv, process.env.NODE_OPTIONS ?? ""].some(x => x.includes("--allow-fs-write")));
  const load = pkg => import(pathToFileURL(join(process.env.DSH_CATALOG_RUNTIME, "node_modules", "@deepseek-ai", pkg, "lib", "index.js")).href);
  const { Context } = await load("cordis");
  const jsonl = await load("dsh-session-persistence-jsonl");
  const ctx = new Context();
  try {
    const root = join(homedir(), ".dsh", "sessions");
    const plugin = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root });
    await plugin.await();
    const { providerCount, onDiskCount, missing, extra, counts, issues } = await scanDomainCatalog(root, () => ctx.get("sessionPersistence").list());
    console.log(JSON.stringify({ providerCount, onDiskCount, missing, extra, counts, issues }));
    assert.deepEqual([missing, extra], [0, 0]);
    assert.deepEqual(issues.filter(issue => issue !== "disk-changed"), []);
  } finally { await ctx.fiber.dispose(); }
});

test("concurrent observer cannot commit an obsolete revision", async t => {
  const f = await fixture(t);
  await f.add("a", "session.v4.jsonl");
  await observeDomainCatalog(f);
  await f.add("b", "session.v3.jsonl");
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const stale = observeDomainCatalog({ ...f, list: async () => { entered.resolve(); await release.promise; return f.list(); } });
  await entered.promise;
  try { assert.equal((await observeDomainCatalog(f)).revision, 2); }
  finally { release.resolve(); }
  await assert.rejects(stale, /stale-observation/);
  assert.equal((await observeDomainCatalog(f)).revision, 2);
});

test("in-flight change, future generations, missing provider path and errors block without leaking contents", async t => {
  const f = await fixture(t);
  await f.add("a", "session.v3.jsonl.zstd");
  await assert.rejects(observeDomainCatalog({ ...f, list: async () => {
    await f.add("b", "session.v4.jsonl.zstd"); return f.list();
  } }), /disk-changed/);
  await assert.rejects(observeDomainCatalog({ ...f, list: async () => [{ header: { id: "a" } }] }), /unmatched-location/);
  await assert.rejects(scanDomainCatalog(f.root, async () => { throw Error("PRIVATE_CONTENT"); }), { message: "domain-catalog/source-unavailable" });
  await f.add("c", "session.v99.jsonl.zstd");
  await assert.rejects(observeDomainCatalog(f), /unsupported-artifact/);
});

test("a cursor written under a legacy mount id migrates instead of blocking", async t => {
  const f = await fixture(t);
  await f.add("a", "session.jsonl.zstd");
  const first = await observeDomainCatalog(f);
  const file = join(f.dataDir, "platform-domain-catalog.sqlite");
  const legacy = legacyCatalogId(f.root);
  let db = new DatabaseSync(file);
  try { db.prepare("UPDATE cursor SET domain=?").run(legacy); } finally { db.close(); }
  const migrated = await observeDomainCatalog(f);
  assert.equal(migrated.observation.domain, first.observation.domain);
  assert.equal(migrated.revision, first.revision);
  db = new DatabaseSync(file);
  try { assert.equal(db.prepare("SELECT domain FROM cursor").get().domain, first.observation.domain); } finally { db.close(); }
});

test("a cursor for a different directory still blocks", async t => {
  const f = await fixture(t);
  await f.add("a", "session.jsonl.zstd");
  await observeDomainCatalog(f);
  const file = join(f.dataDir, "platform-domain-catalog.sqlite");
  const st = statSync(f.root, { bigint: true });
  const db = new DatabaseSync(file);
  try { db.prepare("UPDATE cursor SET domain=?").run(legacyCatalogId(f.root, { ino: st.ino + 1n })); } finally { db.close(); }
  await assert.rejects(observeDomainCatalog(f), /binding-changed/);
});

const nativeLog = "session.v4.jsonl.zstd";
const tempSuffix = ".85c3f791cdb0.tmp";
const posix = { skip: process.platform === "win32" };

test("POSIX interrupted publication counts one native log, preserves both links and requires the provider's final path", posix, async t => {
  const f = await fixture(t);
  await f.add("a", nativeLog);
  const path = f.listed.get("a").location.path;
  const tmp = path + tempSuffix;
  await link(path, tmp);
  await writeFile(join(f.root, "project", "a", "session.lock"), "");
  const before = statSync(path, { bigint: true });
  const first = await observeDomainCatalog(f);
  assert.deepEqual(first.observation.counts, { legacy: 0, v3: 0, v4: 1 });
  assert.equal(first.observation.onDiskCount, 1);
  assert.equal(first.observation.contentStatus, "unverified");
  assert.equal((await observeDomainCatalog(f)).revision, first.revision);
  assert.ok(!JSON.stringify(first).includes(tempSuffix));
  for (const name of [path, tmp]) {
    const st = statSync(name, { bigint: true });
    assert.deepEqual([st.ino, st.ctimeNs, st.nlink], [before.ino, before.ctimeNs, 2n]);
  }
  for (const row of [{ header: { id: "a" }, location: { path: tmp } }, { header: { id: "other" }, location: { path } }]) {
    await assert.rejects(observeDomainCatalog({ ...f, list: async () => [row] }), /unmatched-location/);
  }
  await assert.rejects(observeDomainCatalog({ ...f, list: async () => [] }), /inventory-mismatch/);
  await link(path, join(f.root, ".cetus-fixed-owner.v1"));
  await assert.rejects(observeDomainCatalog(f), /aliased-owner-marker/);
});

test("POSIX cleanup between scans rejects the mixed observation and the next stable scan recovers", posix, async t => {
  const f = await fixture(t);
  await f.add("a", nativeLog);
  const path = f.listed.get("a").location.path;
  const temp = path + tempSuffix;
  await link(path, temp);
  const first = await observeDomainCatalog(f);
  await assert.rejects(observeDomainCatalog({ ...f, list: async () => {
    assert.equal(await realpath(temp), join(f.root, "project", "a", nativeLog + tempSuffix));
    assert.equal(statSync(temp).ino, statSync(path).ino);
    await rm(temp);
    return f.list();
  } }), /blocked\/disk-changed$/);
  const stable = await observeDomainCatalog(f);
  assert.equal(stable.revision, first.revision + 1);
  assert.deepEqual(stable.observation.issues, []);
  assert.equal(statSync(path).nlink, 1);
});

test("POSIX temporary name is fingerprinted across both scans, and a new external alias blocks", posix, async t => {
  const f = await fixture(t);
  await f.add("a", nativeLog);
  const path = f.listed.get("a").location.path;
  await link(path, path + tempSuffix);
  const first = await observeDomainCatalog(f);
  await assert.rejects(observeDomainCatalog({ ...f, list: async () => {
    await rename(path + tempSuffix, path + ".000000000000.tmp");
    return f.list();
  } }), /disk-changed/);
  const second = await observeDomainCatalog(f);
  assert.equal(second.revision, first.revision + 1);
  await assert.rejects(observeDomainCatalog({ ...f, list: async () => {
    await link(path, join(f.dataDir, "external"));
    return f.list();
  } }), /aliased-artifact/);
});

test("POSIX only accepts an exact native temporary hard link pair in one session directory", posix, async t => {
  for (const [name, suffix] of [
    ["session.v3.jsonl.zstd", tempSuffix], ["session.jsonl.zstd", tempSuffix], ["session.v4.jsonl", tempSuffix],
    [nativeLog, ".85C3F791CDB0.tmp"], [nativeLog, ".85c3f791cdb.tmp"], [nativeLog, ".85c3f791cdb00.tmp"],
    [nativeLog, ".85c3f791cdbg.tmp"], [nativeLog, tempSuffix + ".bak"],
  ]) {
    const f = await fixture(t);
    await f.add("a", name);
    const path = f.listed.get("a").location.path;
    await link(path, path + suffix);
    await assert.rejects(observeDomainCatalog(f), /blocked/, name + suffix);
  }
  for (const kind of ["orphan", "empty", "copy", "symlink", "directory", "multiple", "other-domain", "other-session",
    "different-inodes", "other-generation", "lock"]) {
    const f = await fixture(t);
    await f.add("a", nativeLog);
    const path = f.listed.get("a").location.path;
    const tmp = path + tempSuffix;
    switch (kind) {
      case "orphan": await rename(path, tmp); break;
      case "empty": await writeFile(path, ""); await link(path, tmp); break;
      case "copy": await writeFile(tmp, "fixture"); break;
      case "symlink": await symlink(path, tmp); break;
      case "directory": await mkdir(tmp); break;
      case "multiple": await link(path, tmp); await link(path, path + ".0123456789ab.tmp"); break;
      case "other-domain": await link(path, join(f.dataDir, nativeLog + tempSuffix)); break;
      case "other-session": await f.add("b", nativeLog); await link(path, f.listed.get("b").location.path + tempSuffix); break;
      case "different-inodes":
        await writeFile(tmp, "fixture");
        await link(path, join(f.dataDir, "external-log"));
        await link(tmp, join(f.dataDir, "external-temp"));
        break;
      case "other-generation": await f.add("a", "session.v3.jsonl.zstd"); await link(path, tmp); break;
      case "lock": await link(path, tmp); await link(path, join(f.root, "project", "a", "session.lock")); break;
    }
    await assert.rejects(observeDomainCatalog(f), /blocked/, kind);
  }
});

test("POSIX session.lock lease file alongside logs does not block catalog observation", async t => {
  const f = await fixture(t);
  await f.add("a", "session.v4.jsonl.zstd");
  await writeFile(join(f.root, "project", "a", "session.lock"), "");
  const observed = await observeDomainCatalog(f);
  assert.equal(observed.revision, 1);
  assert.deepEqual(observed.observation.counts, { legacy: 0, v3: 0, v4: 1 });
  assert.deepEqual(observed.observation.issues, []);

  // A bare session.lock without any log artifact still blocks as no-artifact.
  await mkdir(join(f.root, "project", "orphan"), { recursive: true });
  await writeFile(join(f.root, "project", "orphan", "session.lock"), "");
  await assert.rejects(observeDomainCatalog(f), /no-artifact/);

  // Non-regular session.lock directory fails closed as aliased-artifact.
  await rm(join(f.root, "project", "orphan"), { recursive: true, force: true });
  await rm(join(f.root, "project", "a", "session.lock"), { recursive: true, force: true });
  await mkdir(join(f.root, "project", "a", "session.lock"));
  await assert.rejects(observeDomainCatalog(f), /aliased-artifact/);
});
