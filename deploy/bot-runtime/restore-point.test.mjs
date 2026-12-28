// Stopped-writer restore point: coverage, integrity, refusal on missing items or live writers, interruption and resume.
// Synthetic node data only (temporary directory, random keys, fixture nodeId). No runtime, network or real credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync,
  symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { backupBotRuntimeDatabases } from "./backup-sqlite.mjs";
import {
  LEGACY_RESTORE_LOCK, REQUIRED_COMPONENTS, RESTORE_JOURNAL, RESTORE_LOCK, assertNoPendingRestore, holdRestoreGuard, createBotRestorePoint, restoreBotRestorePoint, verifyBotRestorePoint,
} from "./restore-point.mjs";

const TOOL = new URL("./restore-point.mjs", import.meta.url).href;
const VERSION = "0.0.0-fixture";
const code = c => ({ code: c });

// Windows stat reports writable files as 0666. Check the restored objects' actual
// DACL and reject any other principal with access, including inherited grants.
function assertPrivate(path, mode) {
  const info = lstatSync(path);
  assert.ok(mode === 0o700 ? info.isDirectory() : info.isFile());
  if (process.platform !== 'win32') return assert.equal(info.mode & 0o777, mode);
  const check = `
    $ErrorActionPreference = 'Stop'
    $self = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $acl = [System.IO.${info.isDirectory() ? 'Directory' : 'File'}]::GetAccessControl($env:CETUS_TEST_OBJECT)
    $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
    $allowed = $false
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -ne 'Allow') { continue }
      if ($rule.IdentityReference.Value -notin @($self, 'S-1-5-18', 'S-1-5-32-544')) { exit 2 }
      if ($rule.IdentityReference.Value -eq $self) { $allowed = $true }
    }
    if (-not $allowed) { exit 3 }`;
  const result = spawnSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', check], { env: { ...process.env, CETUS_TEST_OBJECT: path }, timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, 'Windows restore test requires a private NTFS temporary directory');
}
const NODE_ID = `bn_${"f".repeat(32)}`;
const CONFIG = { nodeId: NODE_ID, platformId: "platform-fixture", platformOrigin: "https://gateway.fixture.example.com",
  publicEndpoint: "wss://bots.fixture.example.com/bot/v1", dataDir: "/unused", models: [] };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "bot-restore-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const data = join(root, "data"), config = join(root, "etc", "bots.json");
  mkdirSync(data, { mode: 0o700 }); mkdirSync(join(root, "etc"));
  writeFileSync(config, JSON.stringify(CONFIG));
  writeFileSync(join(data, "connector-master.key"), `${randomBytes(32).toString("base64url")}\n`, { mode: 0o600 });
  for (const name of ["ledger.sqlite", "mastra.sqlite", "knowledge.sqlite"]) {
    const db = new DatabaseSync(join(data, name));
    db.exec("PRAGMA journal_mode=WAL; PRAGMA user_version=7; CREATE TABLE pair(seq INTEGER PRIMARY KEY, note TEXT);");
    db.prepare("INSERT INTO pair VALUES (1, ?)").run(`${name} v1`);
    db.close();
  }
  for (const [dir, files] of Object.entries({
    "task-files": { "blobs/snap_a.bin": "blob-a", "staging/.keep": "" },
    "managed-skills": { "review-commit/SKILL.md": "skill v1", "review-commit/manifest.yaml": "version: 1" },
    "knowledge-git": { "accounts/acc/obsidian/vault/note.md": "note v1", "accounts/acc/obsidian/vault/.git/HEAD": "ref: refs/heads/main\n" },
    "bots": { "demo/users/acc/attachments/a.txt": "attachment" },
  })) for (const [rel, body] of Object.entries(files)) { mkdirSync(join(data, dir, rel, ".."), { recursive: true, mode: 0o700 }); writeFileSync(join(data, dir, rel), body, { mode: 0o600 }); }
  symlinkSync("note.md", join(data, "knowledge-git/accounts/acc/obsidian/vault/alias.md"));
  chmodSync(join(data, "task-files/blobs"), 0o700);
  const read = name => { const db = new DatabaseSync(join(data, name), { readOnly: true }); try { return db.prepare("SELECT seq, note FROM pair ORDER BY seq").all().map(r => ({ ...r })); } finally { db.close(); } };
  const write = (name, seq, note) => { const db = new DatabaseSync(join(data, name)); try { db.prepare("INSERT INTO pair VALUES (?, ?)").run(seq, note); } finally { db.close(); } };
  return { root, data, config, read, write, out: label => join(root, "points", label), opts: { dataDir: data, configPath: config, runtimeVersion: VERSION } };
}

/** Auxiliary writer: keeps a connection open and commits one row per tick, reporting its last sequence number. */
async function startWriter(t, path, { wal = true, graceful = false } = {}) {
  const script = `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(${JSON.stringify(path)}); db.exec('${wal ? "PRAGMA journal_mode=WAL; " : ""}PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS beat(seq INTEGER PRIMARY KEY)');
    let seq = db.prepare('SELECT coalesce(max(seq),0) n FROM beat').get().n;
    process.stdout.write('ready\\n');
    const timer = setInterval(() => { db.prepare('INSERT INTO beat VALUES (?)').run(++seq); process.stdout.write(seq + '\\n'); }, 5);
    if (${graceful}) process.stdin.on('data', chunk => { if (String(chunk).includes('stop')) { clearInterval(timer); db.close(); process.exit(0); } });`;
  const child = spawn(process.execPath, ["-e", script], { stdio: [graceful ? "pipe" : "ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  let last = 0, buffer = "";
  const ready = new Promise(resolve => child.stdout.on("data", chunk => {
    buffer += chunk; const lines = buffer.split("\n"); buffer = lines.pop();
    for (const line of lines) if (line === "ready") resolve(); else last = Number(line);
  }));
  await ready;
  return {
    get seq() { return last; },
    alive: () => child.exitCode === null && child.signalCode === null,
    async progressed(from) { for (let i = 0; i < 200 && last <= from; i++) await delay(10); return last > from; },
    async stop() {
      if (graceful && child.stdin && child.exitCode === null && child.signalCode === null) {
        child.stdin.write("stop\n");
        await Promise.race([new Promise(r => child.once("close", r)), delay(5000)]);
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      } else child.kill("SIGKILL");
      await new Promise(r => child.exitCode !== null || child.signalCode ? r() : child.once("close", r));
    },
  };
}

/** Runs one tool call in a child process and SIGKILLs it at the named step. */
function killAt(fn, args, step, nth = 1) {
  const script = `
    import { writeSync } from 'node:fs';
    const m = await import(${JSON.stringify(TOOL)});
    const args = JSON.parse(process.argv[1]); let n = 0;
    args.onStep = name => {
      if (name === ${JSON.stringify(step)} && ++n === ${nth}) {
        writeSync(1, name + '#' + n);
        process.kill(process.pid, 'SIGKILL');
      }
    };
    await m.${fn}(args); process.exit(3);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(args)], { encoding: "utf8", timeout: 20_000 });
  assert.ifError(r.error);
  assert.equal(r.stdout, `${step}#${nth}`, r.stderr);
  // On Windows TerminateProcess returns 1 with no signal. Require the exact checkpoint above.
  if (process.platform === 'win32') assert.deepEqual([r.status, r.signal], [1, null], r.stderr);
  else assert.equal(r.signal, "SIGKILL", r.stderr);
}

function snapshotDir(dir) {
  const out = {};
  const walk = rel => { for (const name of readdirSync(join(dir, rel)).sort()) {
    const p = rel ? `${rel}/${name}` : name, st = statSync(join(dir, p), { throwIfNoEntry: false });
    if (!st) { out[p] = "dangling"; continue; }
    if (st.isDirectory()) walk(p); else out[p] = readFileSync(join(dir, p), "utf8");
  } };
  walk("");
  return out;
}

test("restore point covers every component, config and versions, and restores them as one batch", async t => {
  const f = fixture(t);
  const { manifest, outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a"), now: 1_700_000_000_000 });
  assert.equal(manifest.class, "stopped-writer-restore-point");
  assert.deepEqual(manifest.components.map(c => [c.name, c.present]), REQUIRED_COMPONENTS.map(n => [n, true]));
  for (const c of manifest.components.filter(c => c.kind === "sqlite")) assert.deepEqual([c.integrity, c.userVersion], ["ok", 7]);
  assert.equal(manifest.versions.runtime, VERSION);
  assert.ok(manifest.versions.node && manifest.versions.sqlite);
  assert.equal(manifest.node.nodeId, NODE_ID);
  assert.ok(manifest.files.some(e => e.path === "bots/demo/users/acc/attachments/a.txt"), "other data entries are captured too");
  assert.ok(manifest.files.some(e => e.type === "symlink" && e.target === "note.md"));
  assert.ok(!manifest.files.some(e => /connector-master\.key|-wal$|-shm$/.test(e.path)), "credentials and side files are never copied");
  assert.deepEqual(manifest.credentials.map(c => [c.name, c.present, c.sha256.length]), [["connector-master.key", true, 64]]);
  assert.equal(JSON.stringify(manifest).includes(readFileSync(join(f.data, "connector-master.key"), "utf8").trim()), false);
  assert.equal(verifyBotRestorePoint(outputDir).manifest.id, manifest.id);
  const point = snapshotDir(join(outputDir, "data"));

  // Post-point changes to every component.
  for (const name of ["ledger.sqlite", "mastra.sqlite", "knowledge.sqlite"]) f.write(name, 2, `${name} v2`);
  writeFileSync(join(f.data, "task-files/blobs/snap_b.bin"), "blob-b");
  writeFileSync(join(f.data, "managed-skills/review-commit/SKILL.md"), "skill v2");
  unlinkSync(join(f.data, "knowledge-git/accounts/acc/obsidian/vault/note.md"));
  writeFileSync(join(f.data, "late.txt"), "created after the restore point");
  const key = readFileSync(join(f.data, "connector-master.key"));

  const result = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
  assert.equal(result.journal.state, "complete");
  assert.doesNotThrow(() => assertNoPendingRestore(f.data));
  for (const name of ["ledger.sqlite", "mastra.sqlite", "knowledge.sqlite"]) assert.deepEqual(f.read(name), [{ seq: 1, note: `${name} v1` }]);
  const live = snapshotDir(f.data);
  for (const [p, body] of Object.entries(point)) assert.equal(live[p], body, p);
  assert.equal(existsSync(join(f.data, "late.txt")), false);
  assert.deepEqual(readFileSync(join(f.data, "connector-master.key")), key, "the key stays in place");
  assertPrivate(join(f.data, "task-files/blobs/snap_a.bin"), 0o600);
  assertPrivate(join(f.data, "task-files/blobs"), 0o700);
  // The pre-restore state is moved aside, not deleted.
  const pre = snapshotDir(result.preRestore);
  assert.equal(pre["late.txt"], "created after the restore point");
  assert.equal(pre["managed-skills/review-commit/SKILL.md"], "skill v2");
  { const db = new DatabaseSync(join(result.preRestore, "ledger.sqlite"), { readOnly: true }); assert.equal(db.prepare("SELECT count(*) n FROM pair").get().n, 2); db.close(); }
  // A second restore of the same point is allowed and keeps both pre-restore copies.
  const again = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
  assert.notEqual(again.preRestore, result.preRestore);
  assert.ok(existsSync(result.preRestore));
});

test("missing components are refused unless declared absent, and a declared absence is restored as absence", async t => {
  const f = fixture(t);
  rmSync(join(f.data, "knowledge-git"), { recursive: true });
  await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: f.out("x") }), code("restore-point/missing-component"));
  assert.equal(existsSync(f.out("x")), false);
  await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: f.out("x"), allowAbsent: ["ledger.sqlite"] }), code("restore-point/missing-component"));
  rmSync(join(f.data, "ledger.sqlite"));
  await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: f.out("x"), allowAbsent: ["ledger.sqlite", "knowledge-git"] }), code("restore-point/missing-component"));
  const g = fixture(t);
  rmSync(join(g.data, "knowledge-git"), { recursive: true });
  const { manifest, outputDir } = await createBotRestorePoint({ ...g.opts, outputDir: g.out("a"), allowAbsent: ["knowledge-git"] });
  assert.deepEqual(manifest.components.find(c => c.name === "knowledge-git"), { name: "knowledge-git", kind: "directory", present: false, declaredAbsent: true });
  mkdirSync(join(g.data, "knowledge-git/late"), { recursive: true });
  await restoreBotRestorePoint({ ...g.opts, restorePoint: outputDir });
  assert.equal(existsSync(join(g.data, "knowledge-git")), false);
  await assert.rejects(createBotRestorePoint({ ...g.opts, outputDir: g.out("b"), allowAbsent: ["bogus"] }), code("restore-point/args-invalid"));
  rmSync(g.config);
  await assert.rejects(createBotRestorePoint({ ...g.opts, outputDir: g.out("c"), allowAbsent: ["knowledge-git"] }), code("restore-point/config-missing"));
});

test("verification refuses tampering, missing or extra files, an unfinished copy and an online backup", async t => {
  const f = fixture(t);
  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  const fresh = async label => (await createBotRestorePoint({ ...f.opts, outputDir: f.out(label) })).outputDir;
  const cases = {
    "missing file": async d => unlinkSync(join(d, "data/managed-skills/review-commit/SKILL.md")),
    "missing component": async d => rmSync(join(d, "data/task-files"), { recursive: true }),
    "extra file": async d => writeFileSync(join(d, "data/task-files/blobs/extra.bin"), "x"),
    "changed byte": async d => appendFileSync(join(d, "data/knowledge-git/accounts/acc/obsidian/vault/note.md"), "!"),
    "changed database": async d => { const db = new DatabaseSync(join(d, "data/mastra.sqlite")); db.prepare("INSERT INTO pair VALUES (9,'x')").run(); db.close(); },
    "config": async d => writeFileSync(join(d, "config/bots.json"), "{}"),
    "manifest edit": async d => writeFileSync(join(d, "manifest.json"), readFileSync(join(d, "manifest.json"), "utf8").replace(VERSION, "9.9.9")),
    "no COMPLETE": async d => unlinkSync(join(d, "COMPLETE")),
  };
  const expected = { "missing file": "restore-point/missing-file", "missing component": "restore-point/missing-component", "no COMPLETE": "restore-point/incomplete" };
  for (const [label, mutate] of Object.entries(cases)) {
    const d = await fresh(label.replaceAll(" ", "-"));
    await mutate(d);
    assert.throws(() => verifyBotRestorePoint(d), code(expected[label] ?? "restore-point/integrity"), label);
    await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: d }), code(expected[label] ?? "restore-point/integrity"), label);
  }
  assert.doesNotThrow(() => verifyBotRestorePoint(outputDir));
  // The online snapshot is a degraded sample: consistent per database, never accepted as a restore point.
  const online = join(f.root, "online");
  await backupBotRuntimeDatabases({ dataDir: f.data, outputDir: online });
  assert.throws(() => verifyBotRestorePoint(online), code("restore-point/not-a-restore-point"));
  assert.equal(existsSync(join(f.data, RESTORE_JOURNAL)), false, "refused restores leave no journal");
});

test("a live writer blocks create and restore while it stays alive and keeps progressing", async t => {
  const f = fixture(t);
  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  for (const name of ["ledger.sqlite", "mastra.sqlite", "knowledge.sqlite"]) {
    const writer = await startWriter(t, join(f.data, name));
    const before = writer.seq;
    assert.ok(await writer.progressed(before), `${name} writer makes progress before the attempt`);
    await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: f.out(`busy-${name}`) }), code("restore-point/writer-active"));
    await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir }), code("restore-point/writer-active"));
    const after = writer.seq;
    assert.ok(writer.alive(), `${name} writer is still alive after both refusals`);
    assert.ok(await writer.progressed(after), `${name} writer keeps committing after both refusals`);
    assert.equal(existsSync(f.out(`busy-${name}`)), false);
    assert.equal(existsSync(join(f.data, RESTORE_JOURNAL)), false);
    assert.equal(readdirSync(f.data).some(n => n.startsWith(".pre-restore-") || n.startsWith(".restore-staging-")), false);
    await writer.stop();
  }
  // After the writers stop the same calls succeed.
  await createBotRestorePoint({ ...f.opts, outputDir: f.out("quiet") });
  await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
});

test("a source change during the copy is refused", async t => {
  const f = fixture(t);
  let changed = false;
  await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: f.out("a"), onStep(step) {
    if (step === "copied" && !changed) { changed = true; writeFileSync(join(f.data, "task-files/blobs/snap_late.bin"), "late"); }
  } }), code("restore-point/source-changed"));
  assert.equal(existsSync(f.out("a")), false);
  assert.deepEqual(readdirSync(join(f.root, "points")), [], "the partial directory is removed");
});

test("restore refuses another node, another key, changed config and another program version", async t => {
  const f = fixture(t);
  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir, runtimeVersion: "0.0.1" }), code("restore/version-mismatch"));
  const original = readFileSync(f.config, "utf8");
  writeFileSync(f.config, JSON.stringify({ ...CONFIG, nodeId: `bn_${"e".repeat(32)}` }));
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir }), code("restore/node-mismatch"));
  writeFileSync(f.config, JSON.stringify({ ...JSON.parse(original), listenPort: 9999 }));
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir }), code("restore/config-mismatch"));
  const key = readFileSync(join(f.data, "connector-master.key"));
  writeFileSync(join(f.data, "connector-master.key"), `${randomBytes(32).toString("base64url")}\n`);
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir, restoreConfig: true }), code("restore/credential-mismatch"));
  unlinkSync(join(f.data, "connector-master.key"));
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir, restoreConfig: true }), code("restore/credential-mismatch"));
  writeFileSync(join(f.data, "connector-master.key"), key, { mode: 0o600 });
  assert.equal(existsSync(join(f.data, RESTORE_JOURNAL)), false);
  // restoreConfig writes the recorded config and keeps the current file beside it.
  const changed = readFileSync(f.config, "utf8");
  const r = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir, restoreConfig: true });
  assert.equal(readFileSync(f.config, "utf8"), original);
  assert.equal(readFileSync(`${f.config}.${r.journal.preRestore.slice(1)}`, "utf8"), changed);
});

test("an interrupted create leaves no restore point and no change to the data", async t => {
  const f = fixture(t);
  const before = snapshotDir(f.data);
  for (const [step, nth] of [["locked", 1], ["copied", 3], ["manifest", 1]]) {
    killAt("createBotRestorePoint", { ...f.opts, outputDir: f.out(step) }, step, nth);
    assert.equal(existsSync(f.out(step)), false, step);
    const partial = existsSync(join(f.root, "points")) ? readdirSync(join(f.root, "points")).filter(n => n.startsWith(`.${step}.partial-`)) : [];
    // Killed while only holding the locks: nothing was written yet.
    assert.equal(partial.length, step === "locked" ? 0 : 1, step);
    if (partial.length) assert.throws(() => verifyBotRestorePoint(join(f.root, "points", partial[0])), e => ["restore-point/not-a-restore-point", "restore-point/incomplete"].includes(e.code), step);
    for (const n of ["ledger.sqlite", "mastra.sqlite", "knowledge.sqlite"]) assert.deepEqual(f.read(n), [{ seq: 1, note: `${n} v1` }]);
  }
  const after = snapshotDir(f.data);
  for (const [p, body] of Object.entries(before)) if (!/\.sqlite$/.test(p)) assert.equal(after[p], body, p);
  // A killed lock holder leaves nothing that blocks the next attempt.
  await createBotRestorePoint({ ...f.opts, outputDir: f.out("ok") });
});

test("an interrupted restore blocks start, resumes with the same restore point and refuses a different one", async t => {
  for (const [step, nth] of [["journal", 1], ["staged", 4], ["aside", 1], ["moved-aside", 3], ["moved-in", 2], ["moving-in", 1]]) {
    await t.test(`${step}#${nth}`, async t => {
      const f = fixture(t);
      const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
      const point = snapshotDir(join(outputDir, "data"));
      f.write("ledger.sqlite", 2, "after the point");
      writeFileSync(join(f.data, "late.txt"), "late");
      const other = (await createBotRestorePoint({ ...f.opts, outputDir: f.out("b") })).outputDir;
      killAt("restoreBotRestorePoint", { ...f.opts, restorePoint: outputDir }, step, nth);
      assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
      await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: other }), code("restore/in-progress"));
      const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
      assert.equal(done.journal.state, "complete");
      assert.doesNotThrow(() => assertNoPendingRestore(f.data));
      const live = snapshotDir(f.data);
      for (const [p, body] of Object.entries(point)) assert.equal(live[p], body, p);
      assert.equal(existsSync(join(f.data, "late.txt")), false);
      assert.deepEqual(f.read("ledger.sqlite"), [{ seq: 1, note: "ledger.sqlite v1" }]);
      const pre = snapshotDir(done.preRestore);
      assert.equal(pre["late.txt"], "late", "nothing from the pre-restore state is lost");
      assert.equal(readdirSync(f.data).filter(n => n.startsWith(".restore-staging-")).length, 0);
    });
  }
});

test("the entrypoint refuses to start while a restore is unfinished", async t => {
  const f = fixture(t);
  writeFileSync(join(f.data, RESTORE_JOURNAL), JSON.stringify({ restorePointId: "rp_x", state: "aside" }));
  const entry = fileURLToPath(new URL("./entrypoint.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 20_000,
    env: { PATH: process.env.PATH, HOME: f.root, BOT_CONFIG_PATH: f.config, BOT_DATA_DIR: f.data, BOT_NODE_KEY_PATH: join(f.root, "absent.pem") } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /restore\/in-progress/);
  assert.equal(existsSync(join(f.root, "absent.pem")), false);
});

for (const drift of ['key','config']) test(`Review resume must reject changed ${drift}`, async t=>{
  const f=fixture(t), restorePoint=f.out('point');
  await createBotRestorePoint({...f.opts,outputDir:restorePoint});
  const opts={...f.opts,restorePoint};
  await assert.rejects(restoreBotRestorePoint({...opts,onStep(step){if(step==='aside') throw new Error('cut');}}),/cut/);
  if(drift==='key') writeFileSync(join(f.data,'connector-master.key'),randomBytes(32).toString('base64url'));
  else writeFileSync(f.config,JSON.stringify({...CONFIG,nodeId:'another-node'}));
  await assert.rejects(restoreBotRestorePoint(opts),code(drift==='key'?'restore/credential-mismatch':'restore/node-mismatch'));
  assert.throws(()=>assertNoPendingRestore(f.data),code('restore/in-progress'));
});


// ---- F3: read-only verification, interruption windows, concurrency and runtime races ----
const TOOL_STATE = /^\.(?:restore-journal\.json|restore-staging-|pre-restore-|restore-lock)/;

/** Full directory fingerprint: bytes, entries, types, modes, mtimes and symlink targets. */
function inspectTree(dir) {
  const out = {};
  const walk = rel => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const path = rel ? `${rel}/${name}` : name, abs = join(dir, path), st = lstatSync(abs);
      if (st.isSymbolicLink()) out[path] = { type: "symlink", target: readlinkSync(abs), mode: st.mode & 0o7777 };
      else if (st.isDirectory()) { out[path] = { type: "dir", mode: st.mode & 0o7777, mtimeMs: st.mtimeMs }; walk(path); }
      else {
        const data = readFileSync(abs);
        out[path] = { type: "file", mode: st.mode & 0o7777, size: st.size, sha256: createHash("sha256").update(data).digest("hex"), mtimeMs: st.mtimeMs };
      }
    }
  };
  walk("");
  return out;
}
function withoutToolState(tree) {
  return Object.fromEntries(Object.entries(tree).filter(([path]) => !TOOL_STATE.test(path.split("/")[0])));
}

/** Runs a tool call in a child process and pauses inside the named step until release, so races can be injected. */
function spawnPausedTool(t, fn, args, { step, nth = 1 }) {
  const gate = mkdtempSync(join(tmpdir(), "bot-restore-gate-"));
  t.after(() => rmSync(gate, { recursive: true, force: true, maxRetries: 5 }));
  const marker = join(gate, "paused"), release = join(gate, "release");
  const script = `
    import { existsSync, writeFileSync } from "node:fs";
    const m = await import(${JSON.stringify(TOOL)});
    const args = JSON.parse(process.argv[1]);
    const marker = ${JSON.stringify(marker)}, release = ${JSON.stringify(release)};
    let n = 0, paused = false;
    args.onStep = name => {
      if (name === ${JSON.stringify(step)} && ++n === ${nth} && !paused) {
        paused = true;
        writeFileSync(marker, "paused");
        const view = new Int32Array(new SharedArrayBuffer(4));
        const deadline = Date.now() + 30000;
        while (!existsSync(release) && Date.now() < deadline) Atomics.wait(view, 0, 0, 20);
      }
    };
    try { await m.${fn}(args); process.stdout.write("done\\n"); process.exit(0); }
    catch (error) { process.stderr.write(String(error?.stack ?? error) + "\\n"); process.exit(1); }`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(args)], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { try { child.kill("SIGKILL"); } catch { /* already gone */ } });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const done = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr })));
  return {
    child, done,
    async paused() {
      for (let i = 0; i < 1500 && !existsSync(marker); i++) await delay(10);
      assert.ok(existsSync(marker), `tool did not reach ${step}: ${stderr}`);
    },
    release() { writeFileSync(release, "go"); },
  };
}

test("verification is read-only on success and on every tampered restore point", async t => {
  const f = fixture(t);
  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("clean") });
  const clean = inspectTree(outputDir);
  for (let i = 0; i < 3; i++) verifyBotRestorePoint(outputDir);
  assert.deepEqual(inspectTree(outputDir), clean, "a successful verify changes no bytes, entries or mtimes");

  const cases = {
    "empty-wal": async d => writeFileSync(join(d, "data/ledger.sqlite-wal"), ""),
    "nonempty-wal": async d => writeFileSync(join(d, "data/knowledge.sqlite-wal"), "wal"),
    "shm": async d => writeFileSync(join(d, "data/mastra.sqlite-shm"), "shm"),
    "journal": async d => writeFileSync(join(d, "data/ledger.sqlite-journal"), "journal"),
    "extra-file": async d => writeFileSync(join(d, "data/task-files/blobs/extra.bin"), "extra"),
    "missing-file": async d => unlinkSync(join(d, "data/task-files/blobs/snap_a.bin")),
    "changed-file": async d => appendFileSync(join(d, "data/knowledge-git/accounts/acc/obsidian/vault/note.md"), "!"),
    "nested-restore-point": async d => {
      const inner = await createBotRestorePoint({ ...f.opts, outputDir: f.out("inner") });
      cpSync(inner.outputDir, join(d, "nested"), { recursive: true });
      return inner.outputDir;
    },
  };
  for (const [label, mutate] of Object.entries(cases)) {
    const d = (await createBotRestorePoint({ ...f.opts, outputDir: f.out(label) })).outputDir;
    await mutate(d);
    const before = inspectTree(d);
    assert.throws(() => verifyBotRestorePoint(d), label === "missing-file" ? code("restore-point/missing-file") : code("restore-point/integrity"), label);
    assert.deepEqual(inspectTree(d), before, `${label}: verification must not clean, rewrite or delete anything`);
  }
  for (const side of ["ledger.sqlite-wal", "knowledge.sqlite-wal", "mastra.sqlite-shm", "ledger.sqlite-journal"]) {
    assert.equal(readdirSync(join(outputDir, "data")).includes(side), false, "the clean point still has no side files");
  }
});

test("business files whose names merely end in -wal or -shm are captured and never mistaken for SQLite side files", async t => {
  const f = fixture(t);
  const names = ["notes-wal", "config-shm", "task-files/blobs/lesson-wal", "task-files/blobs/not-ledger.sqlite-wal", "task-files/blobs/report-wal.sqlite-wal.bak"];
  for (const name of names) {
    mkdirSync(join(f.data, name, ".."), { recursive: true });
    writeFileSync(join(f.data, name), `business:${name}`);
  }
  const { manifest, outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  for (const name of names) assert.ok(manifest.files.some(entry => entry.path === name), `${name} is captured`);
  assert.ok(!manifest.files.some(entry => entry.path === "ledger.sqlite-wal"));
  const before = inspectTree(outputDir);
  verifyBotRestorePoint(outputDir);
  assert.deepEqual(inspectTree(outputDir), before);
  for (const name of names) unlinkSync(join(f.data, name));
  await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
  for (const name of names) assert.equal(readFileSync(join(f.data, name), "utf8"), `business:${name}`, `${name} survives restore`);
  const after = inspectTree(outputDir);
  verifyBotRestorePoint(outputDir);
  assert.deepEqual(inspectTree(outputDir), after, "verification after restoring these names is still read-only");
});

test("config replacement is permissioned per invocation and resumes around every config/staging window", async t => {
  for (const [step, configAlreadyReplaced] of [["config-kept", false], ["config-ready", false], ["config-replaced", true]]) {
    await t.test(step, async t => {
      const f = fixture(t);
      const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
      const original = readFileSync(f.config, "utf8");
      const changed = JSON.stringify({ ...JSON.parse(original), listenPort: 9999 });
      writeFileSync(f.config, changed);
      const args = { ...f.opts, restorePoint: outputDir, restoreConfig: true };
      killAt("restoreBotRestorePoint", args, step, 1);
      assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
      const journal = JSON.parse(readFileSync(join(f.data, RESTORE_JOURNAL), "utf8"));
      assert.equal(journal.state, "moving-in");
      assert.equal(journal.restoreConfig, true, "the journal records the permission that was actually granted");
      const pointBefore = inspectTree(outputDir);
      verifyBotRestorePoint(outputDir);
      assert.deepEqual(inspectTree(outputDir), pointBefore);
      if (!configAlreadyReplaced) {
        // Journal state cannot grant permission: each invocation needs the explicit flag again.
        await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir }), code("restore/config-mismatch"));
        assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
        assert.equal(readFileSync(f.config, "utf8"), changed, "a refused resume does not replace the config");
      }
      const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir, restoreConfig: true });
      assert.equal(done.journal.state, "complete");
      assert.doesNotThrow(() => assertNoPendingRestore(f.data));
      assert.equal(readFileSync(f.config, "utf8"), original);
      assert.equal(readFileSync(`${f.config}.${done.journal.preRestore.slice(1)}`, "utf8"), changed);
      assertPrivate(f.config, 0o600);
      assertPrivate(`${f.config}.${done.journal.preRestore.slice(1)}`, 0o600);
      assert.equal(existsSync(`${f.config}.${done.journal.preRestore.slice(1)}.tmp`), false, "no config temporary file is left behind");
    });
  }
});

test("a staging directory cleared before complete can be resumed with the same restore point", async t => {
  const f = fixture(t);
  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  f.write("ledger.sqlite", 2, "after the point");
  writeFileSync(join(f.data, "late.txt"), "late");
  killAt("restoreBotRestorePoint", { ...f.opts, restorePoint: outputDir }, "staging-removed", 1);
  assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
  assert.equal(readdirSync(f.data).some(name => name.startsWith(".restore-staging-")), false, "staging was already removed when the process died");
  const before = inspectTree(outputDir);
  verifyBotRestorePoint(outputDir);
  assert.deepEqual(inspectTree(outputDir), before);
  const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
  assert.equal(done.journal.state, "complete");
  assert.deepEqual(f.read("ledger.sqlite"), [{ seq: 1, note: "ledger.sqlite v1" }]);
  assert.equal(existsSync(join(f.data, "late.txt")), false);
  assert.equal(readdirSync(f.data).some(name => name.startsWith(".restore-staging-")), false);
});

test("resume refuses key or node drift while keeping the restore point, and continues after the drift is reverted", async t => {
  for (const [drift, expected] of [["key", "restore/credential-mismatch"], ["node", "restore/node-mismatch"]]) {
    await t.test(drift, async t => {
      const f = fixture(t);
      const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
      const key = readFileSync(join(f.data, "connector-master.key"));
      const config = readFileSync(f.config, "utf8");
      killAt("restoreBotRestorePoint", { ...f.opts, restorePoint: outputDir }, "aside", 1);
      if (drift === "key") writeFileSync(join(f.data, "connector-master.key"), `${randomBytes(32).toString("base64url")}\n`);
      else writeFileSync(f.config, JSON.stringify({ ...CONFIG, nodeId: `bn_${"d".repeat(32)}` }));
      const pointBefore = inspectTree(outputDir);
      await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir, restoreConfig: true }), code(expected));
      assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
      assert.deepEqual(inspectTree(outputDir), pointBefore);
      if (drift === "key") writeFileSync(join(f.data, "connector-master.key"), key, { mode: 0o600 });
      else writeFileSync(f.config, config);
      const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
      assert.equal(done.journal.state, "complete");
      assert.doesNotThrow(() => assertNoPendingRestore(f.data));
    });
  }
});

test("illegal journals block startup and restore without changing the restore point or data", async t => {
  const f = fixture(t);
  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  const journalPath = join(f.data, RESTORE_JOURNAL);
  const invalid = [
    ["invalid-json", "{not json", "restore/journal-invalid"],
    ["json-null", "null", "restore/journal-invalid"],
    ["json-array", "[]", "restore/journal-invalid"],
    ["state-type", JSON.stringify({ state: 5 }), "restore/journal-invalid"],
    ["fake-complete", JSON.stringify({ state: "complete" }), "restore/journal-invalid"],
    ["unknown-state", JSON.stringify({ state: "bogus" }), "restore/in-progress"],
  ];
  for (const [label, body, assertCode] of invalid) {
    writeFileSync(journalPath, body);
    const dataBefore = inspectTree(f.data), pointBefore = inspectTree(outputDir);
    assert.throws(() => assertNoPendingRestore(f.data), code(assertCode), label);
    await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir }), error => ["restore/journal-invalid", "restore/in-progress"].includes(error.code), label);
    assert.equal(readFileSync(journalPath, "utf8"), body, `${label}: journal is not rewritten`);
    assert.deepEqual(inspectTree(f.data), dataBefore, `${label}: data directory is not changed`);
    assert.deepEqual(inspectTree(outputDir), pointBefore, `${label}: restore point is not changed`);
  }
  // A symlinked journal is refused rather than followed or replaced.
  const outside = join(f.root, "outside-journal.json");
  writeFileSync(outside, "{}");
  rmSync(journalPath, { force: true });
  symlinkSync(outside, journalPath);
  assert.throws(() => assertNoPendingRestore(f.data), code("restore/journal-invalid"));
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir }), code("restore/journal-invalid"));
  assert.equal(lstatSync(journalPath).isSymbolicLink(), true);
  assert.equal(readFileSync(outside, "utf8"), "{}");
  rmSync(journalPath, { force: true });

  // A valid interrupted journal whose fields were edited is refused, and nothing outside the data directory is touched.
  for (const [label, mutate] of [
    ["staging-traversal", j => ({ ...j, staging: ".restore-staging-../../escape", preRestore: ".pre-restore-../../escape" })],
    ["pre-path", j => ({ ...j, preRestore: ".pre-restore-wrong" })],
    ["config-path", j => ({ ...j, configPath: join(f.root, "other.json") })],
    ["restore-config-type", j => ({ ...j, restoreConfig: "yes" })],
    ["manifest-sha", j => ({ ...j, manifestSha256: "0".repeat(64) })],
    ["bad-state", j => ({ ...j, state: "complete" })],
  ]) {
    const g = fixture(t);
    const point = (await createBotRestorePoint({ ...g.opts, outputDir: g.out("a") })).outputDir;
    killAt("restoreBotRestorePoint", { ...g.opts, restorePoint: point }, "aside", 1);
    const path = join(g.data, RESTORE_JOURNAL);
    const journal = JSON.parse(readFileSync(path, "utf8"));
    const edited = mutate(journal);
    writeFileSync(path, JSON.stringify(edited, null, 2));
    const businessBefore = withoutToolState(inspectTree(g.data));
    const pointBefore = inspectTree(point);
    await assert.rejects(restoreBotRestorePoint({ ...g.opts, restorePoint: point }), error => ["restore/journal-invalid", "restore/in-progress"].includes(error.code), label);
    assert.deepEqual(withoutToolState(inspectTree(g.data)), businessBefore, `${label}: business data is untouched`);
    assert.deepEqual(inspectTree(point), pointBefore, `${label}: restore point is untouched`);
    assert.equal(readFileSync(path, "utf8"), JSON.stringify(edited, null, 2));
    assert.throws(() => assertNoPendingRestore(g.data), error => ["restore/in-progress", "restore/journal-invalid"].includes(error.code));
  }
});

test("restore refuses restore points nested in data directories and data directories nested in restore points", async t => {
  const f = fixture(t);
  await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: join(f.data, "points", "a") }), code("restore-point/args-invalid"));
  assert.equal(existsSync(join(f.data, "points", "a")), false);
  mkdirSync(join(f.data, "inside"), { recursive: true });
  symlinkSync(join(f.data, "inside"), join(f.root, "alias-out"));
  await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: join(f.root, "alias-out", "point") }), code("restore-point/args-invalid"));
  assert.equal(existsSync(join(f.root, "alias-out", "point")), false);

  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  cpSync(outputDir, join(f.data, "backup"), { recursive: true });
  const dataBefore = inspectTree(f.data);
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: join(f.data, "backup") }), code("restore/args-invalid"));
  assert.equal(existsSync(join(f.data, RESTORE_JOURNAL)), false);
  assert.deepEqual(inspectTree(f.data), dataBefore, "an overlapping restore attempt writes nothing");
  const inside = join(outputDir, "data", "live");
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, dataDir: inside, restorePoint: outputDir }), code("restore/args-invalid"));
  assert.doesNotThrow(() => verifyBotRestorePoint(outputDir));

  const second = await createBotRestorePoint({ ...f.opts, outputDir: f.out("b") });
  cpSync(second.outputDir, join(outputDir, "nested"), { recursive: true });
  const nestedBefore = inspectTree(outputDir);
  assert.throws(() => verifyBotRestorePoint(outputDir), code("restore-point/integrity"), "a nested restore point inside the root is refused");
  assert.deepEqual(inspectTree(outputDir), nestedBefore, "refusing a nested point is read-only");
});

test("a second restore process is refused while the first holds the data directory, and the first completes", async t => {
  const f = fixture(t);
  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  f.write("ledger.sqlite", 2, "after the point");
  writeFileSync(join(f.data, "late.txt"), "late");
  const paused = spawnPausedTool(t, "restoreBotRestorePoint", { ...f.opts, restorePoint: outputDir }, { step: "stage-ready" });
  await paused.paused();
  const dataBefore = inspectTree(f.data);
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir }), code("restore/in-progress"));
  await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: f.out("during") }), code("restore/in-progress"));
  assert.equal(existsSync(f.out("during")), false, "a restore point is never taken from a half-restored data directory");
  assert.deepEqual(inspectTree(f.data), dataBefore, "the refused second restore does not touch the first one");
  // A runtime started while the restore is live is refused by the entrypoint guard and creates no key.
  const entry = fileURLToPath(new URL("./entrypoint.mjs", import.meta.url));
  const keyPath = join(f.root, "runtime-key.pem");
  const runtime = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 20_000,
    env: { PATH: process.env.PATH, HOME: f.root, BOT_CONFIG_PATH: f.config, BOT_DATA_DIR: f.data, BOT_NODE_KEY_PATH: keyPath } });
  assert.equal(runtime.status, 1);
  assert.match(runtime.stderr, /restore\/in-progress/);
  assert.equal(existsSync(keyPath), false);
  paused.release();
  const first = await paused.done;
  assert.equal(first.code, 0, first.stderr);
  // The lock file stays in place (deleting a lock file is itself a race) but is no longer held.
  assert.equal(lstatSync(join(f.data, RESTORE_LOCK)).size, 0, "the lock file is never written");
  assert.doesNotThrow(() => assertNoPendingRestore(f.data));
  assert.deepEqual(f.read("ledger.sqlite"), [{ seq: 1, note: "ledger.sqlite v1" }]);
});

test("an earlier tool's owner-file lock is never judged by PID or taken over; it is refused until removed by hand", async t => {
  const f = fixture(t);
  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  const lockDir = join(f.data, LEGACY_RESTORE_LOCK);
  for (const owner of [
    { pid: spawnSync(process.execPath, ["-e", "process.exit(0)"]).pid, token: "dead-or-other-namespace" },
    { pid: process.pid, token: "live-or-reused" },
    null, // owner.json lost
  ]) {
    mkdirSync(lockDir, { mode: 0o700 });
    if (owner) writeFileSync(join(lockDir, "owner.json"), JSON.stringify({ ...owner, startedAt: new Date(0).toISOString() }));
    const before = inspectTree(f.data);
    assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
    await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir }), code("restore/in-progress"));
    await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: f.out("during") }), code("restore/in-progress"));
    assert.deepEqual(inspectTree(f.data), before, "nothing moved, renamed or removed");
    rmSync(lockDir, { recursive: true });
  }
  assert.equal((await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir })).journal.state, "complete");
});

test("a runtime writer that races into staging or moving-in is refused; once stopped the same point resumes", async t => {
  await t.test("writer opens a live database during staging", async t => {
    const f = fixture(t);
    const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
    f.write("ledger.sqlite", 2, "after the point");
    const paused = spawnPausedTool(t, "restoreBotRestorePoint", { ...f.opts, restorePoint: outputDir }, { step: "stage-ready" });
    await paused.paused();
    const writer = await startWriter(t, join(f.data, "ledger.sqlite"));
    const before = writer.seq;
    assert.ok(await writer.progressed(before));
    paused.release();
    const failed = await paused.done;
    assert.notEqual(failed.code, 0);
    assert.match(failed.stderr, /restore-point\/writer-active/);
    assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
    assert.ok(writer.alive(), "the runtime writer is left alone");
    const after = writer.seq;
    assert.ok(await writer.progressed(after), "the runtime writer keeps writing after the refusal");
    const pointBefore = inspectTree(outputDir);
    verifyBotRestorePoint(outputDir);
    assert.deepEqual(inspectTree(outputDir), pointBefore);
    await writer.stop();
    const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
    assert.equal(done.journal.state, "complete");
    assert.deepEqual(f.read("ledger.sqlite"), [{ seq: 1, note: "ledger.sqlite v1" }]);
  });

  await t.test("runtime recreates a database while moving in", async t => {
    const f = fixture(t);
    const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
    f.write("ledger.sqlite", 2, "after the point");
    const paused = spawnPausedTool(t, "restoreBotRestorePoint", { ...f.opts, restorePoint: outputDir }, { step: "moving-in" });
    await paused.paused();
    const writer = await startWriter(t, join(f.data, "ledger.sqlite"));
    const before = writer.seq;
    assert.ok(await writer.progressed(before));
    paused.release();
    const failed = await paused.done;
    assert.notEqual(failed.code, 0);
    assert.match(failed.stderr, /restore-point\/writer-active/);
    assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
    await writer.stop();
    const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
    assert.equal(done.journal.state, "complete");
    assert.deepEqual(f.read("ledger.sqlite"), [{ seq: 1, note: "ledger.sqlite v1" }]);
    const reappeared = readdirSync(done.preRestore).filter(name => name.includes("reappeared") && name.endsWith("ledger.sqlite"));
    assert.equal(reappeared.length, 1, "the runtime-created database is preserved beside the pre-restore copy, not deleted");
    const { DatabaseSync: Db } = await import("node:sqlite");
    const db = new Db(join(done.preRestore, reappeared[0]), { readOnly: true });
    try { assert.ok(db.prepare("SELECT count(*) n FROM beat").get().n > 0); } finally { db.close(); }
    assert.equal(readdirSync(f.data).some(name => name.includes("reappeared")), false);
  });

  await t.test("an idle non-WAL writer that recreates a database is refused, then resumed after it stops", async t => {
    const f = fixture(t);
    const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
    f.write("ledger.sqlite", 2, "after the point");
    const paused = spawnPausedTool(t, "restoreBotRestorePoint", { ...f.opts, restorePoint: outputDir }, { step: "moving-in" });
    await paused.paused();
    const writer = await startWriter(t, join(f.data, "ledger.sqlite"), { wal: false, graceful: true });
    const before = writer.seq;
    assert.ok(await writer.progressed(before));
    paused.release();
    const failed = await paused.done;
    assert.notEqual(failed.code, 0, "the first moving-in pass must not silently relocate a database that appeared under it");
    assert.match(failed.stderr, /restore\/integrity|restore-point\/writer-active|restore-point\/hot-journal/);
    assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
    assert.ok(writer.alive(), "the writer is left alone");
    await writer.stop();
    const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
    assert.equal(done.journal.state, "complete");
    assert.deepEqual(f.read("ledger.sqlite"), [{ seq: 1, note: "ledger.sqlite v1" }]);
    const reappeared = readdirSync(done.preRestore).filter(name => name.includes("reappeared") && name.endsWith("ledger.sqlite"));
    assert.equal(reappeared.length, 1, "the non-WAL runtime database is preserved in the pre-restore directory");
  });

  await t.test("runtime mutates an already moved-in database, then stops", async t => {
    const f = fixture(t);
    const { outputDir, manifest } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
    f.write("ledger.sqlite", 2, "after the point");
    const tops = [...new Set(manifest.files.map(entry => entry.path.split("/")[0]))].sort();
    const paused = spawnPausedTool(t, "restoreBotRestorePoint", { ...f.opts, restorePoint: outputDir }, { step: "moved-in", nth: tops.indexOf("ledger.sqlite") + 1 });
    await paused.paused();
    const db = new DatabaseSync(join(f.data, "ledger.sqlite"));
    db.exec("CREATE TABLE IF NOT EXISTS raced(x); INSERT INTO raced VALUES (1);");
    db.close();
    paused.release();
    const failed = await paused.done;
    assert.notEqual(failed.code, 0);
    assert.match(failed.stderr, /restore\/integrity/);
    assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
    const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
    assert.equal(done.journal.state, "complete");
    assert.deepEqual(f.read("ledger.sqlite"), [{ seq: 1, note: "ledger.sqlite v1" }]);
    const reappeared = readdirSync(done.preRestore).filter(name => name.includes("reappeared") && name.endsWith("ledger.sqlite"));
    assert.equal(reappeared.length, 1, "the raced write is preserved in the pre-restore directory");
    const raced = new DatabaseSync(join(done.preRestore, reappeared[0]), { readOnly: true });
    try { assert.equal(raced.prepare("SELECT count(*) n FROM raced").get().n, 1); } finally { raced.close(); }
  });
});


test("local libSQL databases are covered and a live libSQL connection blocks create and restore", async t => {
  let available = true;
  try {
    const fromBot = createRequire(new URL("../../packages/bot-runtime/package.json", import.meta.url));
    createRequire(fromBot.resolve("@mastra/libsql"))("@libsql/client");
  } catch (error) {
    available = false;
    t.skip(`@libsql/client is not available in this environment: ${error.message}`);
  }
  if (!available) return;
  const botPackage = new URL("../../packages/bot-runtime/package.json", import.meta.url).href;
  const childScript = `
    import { createRequire } from "node:module";
    const fromBot = createRequire(new URL(${JSON.stringify(botPackage)}));
    const { createClient } = createRequire(fromBot.resolve("@mastra/libsql"))("@libsql/client");
    const client = createClient({ url: process.argv[1] });
    const mode = process.argv[2];
    if (mode === "create") {
      await client.execute("PRAGMA journal_mode=WAL");
      await client.execute("CREATE TABLE pair(seq INTEGER PRIMARY KEY, note TEXT)");
      await client.execute("PRAGMA user_version=7");
      await client.execute({ sql: "INSERT INTO pair VALUES (1, ?)", args: ["ledger.sqlite v1"] });
      await client.close();
    } else if (mode === "read") {
      const rows = await client.execute("SELECT seq, note FROM pair ORDER BY seq");
      process.stdout.write(JSON.stringify(rows.rows.map(row => [Number(row.seq), String(row.note)])));
      await client.close();
    } else if (mode === "writer") {
      await client.execute("PRAGMA journal_mode=WAL");
      await client.execute("CREATE TABLE IF NOT EXISTS beat(seq INTEGER PRIMARY KEY)");
      let seq = 0;
      process.stdout.write("ready\\n");
      setInterval(() => { client.execute({ sql: "INSERT INTO beat VALUES (?)", args: [++seq] }).catch(() => {}); }, 10);
    }`;
  const run = (mode, url) => spawnSync(process.execPath, ["--input-type=module", "-e", childScript, url, mode], { encoding: "utf8", timeout: 30_000 });
  const f = fixture(t);
  rmSync(join(f.data, "ledger.sqlite"), { force: true });
  const url = `file:${join(f.data, "ledger.sqlite")}`;
  const created = run("create", url);
  assert.equal(created.status, 0, created.stderr);
  const { outputDir, manifest } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
  const ledger = manifest.components.find(component => component.name === "ledger.sqlite");
  assert.deepEqual([ledger.integrity, ledger.userVersion], ["ok", 7], "the libSQL-written database is verified with the immutable reader");
  const before = inspectTree(outputDir);
  verifyBotRestorePoint(outputDir);
  assert.deepEqual(inspectTree(outputDir), before);

  // A live libSQL process (written in a separate process, like the real runtime) holds the database lock.
  const writer = spawn(process.execPath, ["--input-type=module", "-e", childScript, url, "writer"], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { try { writer.kill("SIGKILL"); } catch { /* already gone */ } });
  let ready = false, errors = "";
  writer.stdout.on("data", chunk => { if (String(chunk).includes("ready")) ready = true; });
  writer.stderr.on("data", chunk => { errors += chunk; });
  for (let i = 0; i < 1000 && !ready; i++) await delay(10);
  assert.ok(ready, `libSQL writer did not start: ${errors}`);
  await assert.rejects(createBotRestorePoint({ ...f.opts, outputDir: f.out("busy") }), code("restore-point/writer-active"));
  await assert.rejects(restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir }), code("restore-point/writer-active"));
  assert.equal(writer.exitCode, null, "the libSQL writer is still alive after both refusals");
  assert.equal(existsSync(f.out("busy")), false);
  assert.equal(existsSync(join(f.data, RESTORE_JOURNAL)), false, "refusing on a live libSQL connection leaves no journal");
  writer.kill("SIGKILL");
  await new Promise(resolve => writer.once("close", resolve));

  // Even after a killed libSQL writer leaves -wal/-shm behind, create still snapshots the database and a fresh
  // libSQL process can still read the source; then the same earlier point restores and a fresh libSQL process reads it.
  assert.ok(readdirSync(f.data).some(name => name === "ledger.sqlite-wal" || name === "ledger.sqlite-shm"), "the killed writer left libSQL side files");
  const afterKill = await createBotRestorePoint({ ...f.opts, outputDir: f.out("after-kill") });
  const afterKillLedger = afterKill.manifest.components.find(component => component.name === "ledger.sqlite");
  assert.deepEqual([afterKillLedger.integrity, afterKillLedger.userVersion], ["ok", 7]);
  const liveRead = run("read", url);
  assert.equal(liveRead.status, 0, liveRead.stderr);
  assert.deepEqual(JSON.parse(liveRead.stdout), [[1, "ledger.sqlite v1"]]);
  const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
  assert.equal(done.journal.state, "complete");
  const read = run("read", url);
  assert.equal(read.status, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), [[1, "ledger.sqlite v1"]]);
});

test("older journal states that a power loss could leave behind replay safely", async t => {
  for (const [killedStep, revertedState] of [["aside", "staging"], ["moving-in", "aside"], ["moved-in", "aside"]]) {
    await t.test(`${killedStep} -> ${revertedState}`, async t => {
      const f = fixture(t);
      const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("a") });
      f.write("ledger.sqlite", 2, "after the point");
      writeFileSync(join(f.data, "late.txt"), "late");
      killAt("restoreBotRestorePoint", { ...f.opts, restorePoint: outputDir }, killedStep, killedStep === "moved-in" ? 2 : 1);
      const path = join(f.data, RESTORE_JOURNAL);
      const journal = JSON.parse(readFileSync(path, "utf8"));
      // Model losing the newest journal rename while fsynced data/staging writes remain: rewrite only the state.
      writeFileSync(path, `${JSON.stringify({ ...journal, state: revertedState }, null, 2)}\n`);
      assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
      const pointBefore = inspectTree(outputDir);
      verifyBotRestorePoint(outputDir);
      assert.deepEqual(inspectTree(outputDir), pointBefore, "the interrupted point is still intact and never rewritten");
      const done = await restoreBotRestorePoint({ ...f.opts, restorePoint: outputDir });
      assert.equal(done.journal.state, "complete");
      assert.doesNotThrow(() => assertNoPendingRestore(f.data));
      assert.deepEqual(f.read("ledger.sqlite"), [{ seq: 1, note: "ledger.sqlite v1" }]);
      assert.equal(existsSync(join(f.data, "late.txt")), false);
      assert.ok(existsSync(join(done.preRestore, "late.txt")), "pre-restore data is preserved");
      assert.equal(readdirSync(f.data).some(name => name.startsWith(".restore-staging-")), false);
    });
  }
});

// ---- F4: multi-process mutual exclusion of restore, create and the runtime guard ----

/**
 * Process barrier shared by every child of one test. Each child records, in one append-only log:
 * - enter/exit of its exclusive section (onStep lock-acquired / lock-release), guarded by an O_EXCL directory, so a
 *   second process entering while another is inside records a violation;
 * - every rename that touches the data directory, so moves of two processes can be checked for interleaving.
 */
function barrier(t, dataDir) {
  const dir = mkdtempSync(join(tmpdir(), "bot-restore-barrier-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const log = join(dir, "events.log");
  writeFileSync(log, "");
  const events = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  return {
    dir, log, dataDir, events,
    violations: () => events().filter(e => e.event === "violation"),
    /** pid sequence of data renames with consecutive repeats collapsed: [A, B] is sequential, [A, B, A] interleaved. */
    moverRuns: () => events().filter(e => e.event === "rename").map(e => e.pid).filter((pid, i, all) => pid !== all[i - 1]),
    renamesBy: (pid, afterSeq = 0) => events().filter(e => e.event === "rename" && e.pid === pid && e.seq > afterSeq).length,
    /** A SIGKILLed holder never exits its section; the kernel already dropped its lock, the marker is cleared here. */
    clearDead: () => rmSync(join(dir, "active"), { recursive: true, force: true }),
  };
}

/**
 * Starts one tool call in a child process connected to a barrier. `pause` names steps at which the child waits for
 * `release(step)`; the child reports each pause in the log. Returns the child's exit, stdout and stderr.
 */
function spawnContender(t, b, fn, args, { pause = [], label = fn } = {}) {
  const script = `
    import fs from "node:fs";
    import { sep } from "node:path";
    import { syncBuiltinESMExports } from "node:module";
    const [argsText, barrierDir, dataDir, label, pauseText] = process.argv.slice(1);
    const log = barrierDir + "/events.log", active = barrierDir + "/active";
    const record = (event, extra = {}) => {
      const seq = process.hrtime.bigint().toString();
      fs.appendFileSync(log, JSON.stringify({ event, pid: process.pid, label, seq: Number(seq), ...extra }) + "\\n");
    };
    const realRename = fs.renameSync;
    const inData = p => String(p) === dataDir || String(p).startsWith(dataDir + sep);
    fs.renameSync = (from, to) => {
      // Journal temp files are bookkeeping; every other rename in the data directory moves data.
      if ((inData(from) || inData(to)) && !String(from).includes(".restore-journal.json.")) record("rename", { from: String(from).slice(dataDir.length), to: String(to).slice(dataDir.length) });
      return realRename(from, to);
    };
    syncBuiltinESMExports();
    const pauses = JSON.parse(pauseText);
    const sleep = new Int32Array(new SharedArrayBuffer(4));
    const counts = {};
    const args = JSON.parse(argsText);
    args.onStep = (name, detail) => {
      if (name === "lock-acquired" && detail === "exclusive") {
        try { fs.mkdirSync(active); record("enter"); } catch (error) { record("violation", { error: error.code }); }
      }
      if (name === "lock-release" && detail === "exclusive") { record("exit"); fs.rmSync(active, { recursive: true, force: true }); }
      counts[name] = (counts[name] ?? 0) + 1;
      const hit = pauses.find(p => p.step === name && (p.nth ?? 1) === counts[name]);
      if (hit) {
        record("paused", { step: name });
        const go = barrierDir + "/go-" + label + "-" + name, deadline = Date.now() + 30000;
        while (!fs.existsSync(go) && Date.now() < deadline) Atomics.wait(sleep, 0, 0, 5);
        record("resumed", { step: name });
      }
    };
    const m = await import(${JSON.stringify(TOOL)});
    try {
      const result = ${JSON.stringify(fn)} === "holdRestoreGuard" ? m.holdRestoreGuard(args.dataDir, { onStep: args.onStep }) : await m[${JSON.stringify(fn)}](args);
      if (${JSON.stringify(fn)} === "holdRestoreGuard") { record("guard-held"); setInterval(() => {}, 1000); }
      else { record("done"); process.exit(0); }
    } catch (error) { record("failed", { code: error?.code ?? null }); process.stderr.write(String(error?.message ?? error) + "\\n"); process.exit(1); }`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(args), b.dir, b.dataDir, label, JSON.stringify(pause)],
    { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform !== 'win32') child.kill('SIGCONT');
    child.kill('SIGKILL');
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const done = new Promise(resolve => child.once("close", (exit, signal) => resolve({ exit, signal, stderr })));
  const until = async (predicate, what) => {
    for (let i = 0; i < 3000; i++) { if (predicate()) return; if (child.exitCode !== null || child.signalCode) break; await delay(5); }
    assert.ok(predicate(), `${label} did not reach ${what}: ${stderr}`);
  };
  return {
    child, done, label, pid: child.pid,
    paused: step => until(() => b.events().some(e => e.pid === child.pid && e.event === "paused" && e.step === step), `pause at ${step}`),
    guardHeld: () => until(() => b.events().some(e => e.pid === child.pid && e.event === "guard-held"), "guard held"),
    release: step => writeFileSync(join(b.dir, `go-${label}-${step}`), "go"),
    pausedSeq: step => b.events().find(e => e.pid === child.pid && e.event === "paused" && e.step === step)?.seq,
  };
}
const failedWith = (b, pid) => b.events().find(e => e.pid === pid && e.event === "failed")?.code;

/** Original data, ignoring tool state: before a restore, after it, or split across the data dir and pre-restore. */
function originalView(dataDir, pre) {
  const live = withoutToolState(inspectTree(dataDir));
  const kept = pre && existsSync(pre) ? inspectTree(pre) : {};
  const strip = tree => Object.fromEntries(Object.entries(tree).map(([p, v]) => [p, v.type === "dir" ? { type: "dir", mode: v.mode } : { ...v, mtimeMs: undefined }]));
  return strip({ ...live, ...kept });
}
async function preparedRestore(t) {
  const f = fixture(t);
  const { outputDir } = await createBotRestorePoint({ ...f.opts, outputDir: f.out("point") });
  f.write("ledger.sqlite", 2, "after the point");
  writeFileSync(join(f.data, "late.txt"), "late");
  return { f, point: outputDir, pointTree: inspectTree(outputDir), args: { ...f.opts, restorePoint: outputDir } };
}
function assertRestored(f, point, pointTree) {
  assert.deepEqual(inspectTree(point), pointTree, "the restore point is unchanged");
  assert.doesNotThrow(() => verifyBotRestorePoint(point));
  assert.deepEqual(f.read("ledger.sqlite"), [{ seq: 1, note: "ledger.sqlite v1" }]);
  assert.doesNotThrow(() => assertNoPendingRestore(f.data));
}

test("contenders released together at the lock: at most one is ever inside, data moves never interleave", async t => {
  for (let round = 0; round < 3; round++) {
    await t.test(`round ${round}`, async t => {
      const { f, point, pointTree, args } = await preparedRestore(t);
      const b = barrier(t, f.data);
      const kids = Array.from({ length: 6 }, (_, i) => spawnContender(t, b, "restoreBotRestorePoint", args, { pause: [{ step: "lock-acquiring" }], label: `r${i}` }));
      for (const k of kids) await k.paused("lock-acquiring");
      for (const k of kids) k.release("lock-acquiring");
      const results = await Promise.all(kids.map(k => k.done));
      assert.deepEqual(b.violations(), [], "two processes were inside the exclusive section at once");
      const runs = b.moverRuns();
      assert.ok(runs.length >= 1, "the winner moved data");
      assert.equal(new Set(runs).size, runs.length, `data moves interleaved: ${runs.join(",")}`);
      assert.ok(results.some(r => r.exit === 0), "one contender completes");
      for (const [i, r] of results.entries()) if (r.exit !== 0) assert.equal(failedWith(b, kids[i].pid), "restore/in-progress", r.stderr);
      assertRestored(f, point, pointTree);
    });
  }
});

const pauseKind = process.platform === 'win32' ? 'the process barrier' : 'SIGSTOP';
test(`a holder stopped by ${pauseKind} keeps the lock: restore, create and the guard are refused without any change`, async t => {
  const { f, point, pointTree, args } = await preparedRestore(t);
  const b = barrier(t, f.data);
  const holder = spawnContender(t, b, "restoreBotRestorePoint", args, { pause: [{ step: "moved-aside", nth: 2 }], label: "holder" });
  await holder.paused("moved-aside");
  if (process.platform !== 'win32') holder.child.kill("SIGSTOP");
  const snapshot = inspectTree(f.data);
  const others = [
    spawnContender(t, b, "restoreBotRestorePoint", args, { label: "second" }),
    spawnContender(t, b, "createBotRestorePoint", { ...f.opts, outputDir: f.out("during") }, { label: "create" }),
    spawnContender(t, b, "holdRestoreGuard", { dataDir: f.data }, { label: "guard" }),
  ];
  for (const o of others) assert.equal((await o.done).exit, 1, o.label);
  assert.deepEqual(others.map(o => failedWith(b, o.pid)), ["restore/in-progress", "restore/in-progress", "restore/in-progress"]);
  assert.equal(existsSync(f.out("during")), false);
  assert.deepEqual(inspectTree(f.data), snapshot, "contenders moved, wrote or removed nothing");
  if (process.platform !== 'win32') holder.child.kill("SIGCONT");
  holder.release("moved-aside");
  assert.equal((await holder.done).exit, 0);
  assert.deepEqual(b.violations(), []);
  assert.deepEqual(b.moverRuns(), [holder.pid]);
  assertRestored(f, point, pointTree);
});

test("a SIGKILLed holder frees the lock without any PID judgment; the interrupted state is checkable and resumes", async t => {
  const { f, point, pointTree, args } = await preparedRestore(t);
  const original = originalView(f.data);
  const b = barrier(t, f.data);
  const holder = spawnContender(t, b, "restoreBotRestorePoint", args, { pause: [{ step: "moved-aside", nth: 3 }], label: "holder" });
  await holder.paused("moved-aside");
  holder.child.kill("SIGKILL");
  assert.equal((await holder.done).signal, "SIGKILL");
  b.clearDead();
  // Interrupted mid-move: the restore point is intact and the original data is all there, split between the data
  // directory and the pre-restore directory named by the journal.
  assert.deepEqual(inspectTree(point), pointTree);
  assert.doesNotThrow(() => verifyBotRestorePoint(point));
  const journal = JSON.parse(readFileSync(join(f.data, RESTORE_JOURNAL), "utf8"));
  assert.equal(journal.state, "aside");
  assert.deepEqual(originalView(f.data, join(f.data, journal.preRestore)), original, "no original byte is lost or changed");
  assert.throws(() => assertNoPendingRestore(f.data), code("restore/in-progress"));
  const resume = spawnContender(t, b, "restoreBotRestorePoint", args, { label: "resume" });
  assert.equal((await resume.done).exit, 0);
  assert.deepEqual(b.violations(), []);
  assert.deepEqual(b.moverRuns(), [holder.pid, resume.pid]);
  assertRestored(f, point, pointTree);
  const pre = snapshotDir(join(f.data, journal.preRestore));
  assert.equal(pre["late.txt"], "late");
});

// Windows may prevent the mutation itself while SQLite holds the lock. In that
// case prove the same holder still excludes a real contender and finishes alone.
async function mutationDenied(t, b, holder, step, args, change) {
  const before = inspectTree(b.dataDir);
  try { change(); return false; } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.diagnostic(`Windows refused ${error.syscall} on the live lock tree; no replacement occurred`);
  }
  assert.deepEqual(inspectTree(b.dataDir), before);
  const other = spawnContender(t, b, 'restoreBotRestorePoint', args, { label: 'second' });
  assert.equal((await other.done).exit, 1);
  assert.equal(failedWith(b, other.pid), 'restore/in-progress');
  assert.deepEqual(inspectTree(b.dataDir), before);
  holder.release(step);
  assert.equal((await holder.done).exit, 0);
  assert.deepEqual(b.violations(), []);
  assert.deepEqual(b.moverRuns(), [holder.pid]);
  return true;
}

test("removing the held lock cannot admit another writer or allow moves under a lost lock", async t => {
  const { f, point, pointTree, args } = await preparedRestore(t);
  const original = originalView(f.data);
  const b = barrier(t, f.data);
  const holder = spawnContender(t, b, "restoreBotRestorePoint", args, { pause: [{ step: "stage-ready" }], label: "holder" });
  await holder.paused("stage-ready");
  if (await mutationDenied(t, b, holder, 'stage-ready', args, () => rmSync(join(f.data, RESTORE_LOCK)))) {
    return assertRestored(f, point, pointTree);
  }
  const pausedAt = holder.pausedSeq("stage-ready");
  for (const [fn, a, label, expected] of [["restoreBotRestorePoint", args, "second", "restore/lock-missing"],
    ["holdRestoreGuard", { dataDir: f.data }, "guard", "restore/in-progress"],
    ["createBotRestorePoint", { ...f.opts, outputDir: f.out("during") }, "create", "restore/in-progress"]]) {
    const o = spawnContender(t, b, fn, a, { label });
    assert.equal((await o.done).exit, 1, label);
    assert.equal(failedWith(b, o.pid), expected, label);
  }
  assert.equal(existsSync(join(f.data, RESTORE_LOCK)), false, "no contender created a fresh lock file");
  holder.release("stage-ready");
  assert.equal((await holder.done).exit, 1);
  assert.equal(failedWith(b, holder.pid), "restore/lock-lost");
  assert.equal(b.renamesBy(holder.pid, pausedAt), 0, "the holder moved nothing after losing its lock");
  assert.deepEqual(originalView(f.data, join(f.data, JSON.parse(readFileSync(join(f.data, RESTORE_JOURNAL), "utf8")).preRestore)), original);
  // The operator confirms no restore runs and recreates the empty lock file; the same point then resumes.
  writeFileSync(join(f.data, RESTORE_LOCK), "");
  assert.equal((await restoreBotRestorePoint(args)).journal.state, "complete");
  assertRestored(f, point, pointTree);
});

test("attempting to replace the directory under a paused holder cannot redirect its writes", async t => {
  const { f, point, pointTree, args } = await preparedRestore(t);
  const b = barrier(t, f.data);
  const holder = spawnContender(t, b, "restoreBotRestorePoint", args, { pause: [{ step: "moved-aside", nth: 1 }], label: "holder" });
  await holder.paused("moved-aside");
  const pausedAt = holder.pausedSeq("moved-aside");
  const moved = `${f.data}.replaced`;
  if (await mutationDenied(t, b, holder, 'moved-aside', args, () => renameSync(f.data, moved))) {
    assert.equal(existsSync(moved), false);
    return assertRestored(f, point, pointTree);
  }
  cpSync(moved, f.data, { recursive: true, preserveTimestamps: true });
  const movedTree = inspectTree(moved);
  holder.release("moved-aside");
  assert.equal((await holder.done).exit, 1);
  assert.equal(failedWith(b, holder.pid), "restore/lock-lost");
  assert.equal(b.renamesBy(holder.pid, pausedAt), 0, "the holder's paths now name the new directory; it moved nothing there");
  assert.deepEqual(inspectTree(moved), movedTree, "the replaced directory is left exactly as the holder left it");
  // The copy is a separate data directory with its own lock file and the same resumable journal.
  assert.equal((await restoreBotRestorePoint(args)).journal.state, "complete");
  assertRestored(f, point, pointTree);
});

test("create and restore interleave only by refusal", async t => {
  await t.test("restore while a create holds the shared lock", async t => {
    const { f, point, pointTree, args } = await preparedRestore(t);
    const b = barrier(t, f.data);
    const create = spawnContender(t, b, "createBotRestorePoint", { ...f.opts, outputDir: f.out("c") }, { pause: [{ step: "locked" }], label: "create" });
    await create.paused("locked");
    const snapshot = inspectTree(f.data);
    const restore = spawnContender(t, b, "restoreBotRestorePoint", args, { label: "restore" });
    assert.equal((await restore.done).exit, 1);
    assert.equal(failedWith(b, restore.pid), "restore/in-progress");
    assert.deepEqual(inspectTree(f.data), snapshot);
    create.release("locked");
    assert.equal((await create.done).exit, 0);
    assert.doesNotThrow(() => verifyBotRestorePoint(f.out("c")));
    assert.equal((await restoreBotRestorePoint(args)).journal.state, "complete");
    assertRestored(f, point, pointTree);
  });
  await t.test("a create that passed its checks before a restore started is refused at the lock", async t => {
    const { f, point, pointTree, args } = await preparedRestore(t);
    const b = barrier(t, f.data);
    const create = spawnContender(t, b, "createBotRestorePoint", { ...f.opts, outputDir: f.out("c") }, { pause: [{ step: "lock-acquiring" }], label: "create" });
    await create.paused("lock-acquiring");
    const restore = spawnContender(t, b, "restoreBotRestorePoint", args, { pause: [{ step: "stage-ready" }], label: "restore" });
    await restore.paused("stage-ready");
    create.release("lock-acquiring");
    assert.equal((await create.done).exit, 1);
    assert.equal(failedWith(b, create.pid), "restore/in-progress");
    assert.equal(existsSync(f.out("c")), false, "no restore point from a half-restored directory");
    restore.release("stage-ready");
    assert.equal((await restore.done).exit, 0);
    assertRestored(f, point, pointTree);
  });
});

test("the runtime guard and restore interleave only by refusal", async t => {
  await t.test("a held guard (running runtime) refuses restore; after the runtime dies the restore runs", async t => {
    const { f, point, pointTree, args } = await preparedRestore(t);
    const b = barrier(t, f.data);
    const runtime = spawnContender(t, b, "holdRestoreGuard", { dataDir: f.data }, { label: "runtime" });
    await runtime.guardHeld();
    const snapshot = inspectTree(f.data);
    const restore = spawnContender(t, b, "restoreBotRestorePoint", args, { label: "restore" });
    assert.equal((await restore.done).exit, 1);
    assert.equal(failedWith(b, restore.pid), "restore/in-progress");
    assert.deepEqual(inspectTree(f.data), snapshot);
    runtime.child.kill("SIGKILL");
    await runtime.done;
    assert.equal((await restoreBotRestorePoint(args)).journal.state, "complete");
    assertRestored(f, point, pointTree);
  });
  await t.test("a restore that reached the lock after the guard is refused; a guard that reaches it after a restore is refused", async t => {
    const { f, point, pointTree, args } = await preparedRestore(t);
    const b = barrier(t, f.data);
    const restore = spawnContender(t, b, "restoreBotRestorePoint", args, { pause: [{ step: "lock-acquiring" }], label: "restore" });
    await restore.paused("lock-acquiring");
    const runtime = spawnContender(t, b, "holdRestoreGuard", { dataDir: f.data }, { label: "runtime" });
    await runtime.guardHeld();
    restore.release("lock-acquiring");
    assert.equal((await restore.done).exit, 1);
    assert.equal(failedWith(b, restore.pid), "restore/in-progress");
    runtime.child.kill("SIGKILL");
    await runtime.done;
    const second = spawnContender(t, b, "restoreBotRestorePoint", args, { pause: [{ step: "stage-ready" }], label: "second" });
    await second.paused("stage-ready");
    const late = spawnContender(t, b, "holdRestoreGuard", { dataDir: f.data }, { label: "late" });
    assert.equal((await late.done).exit, 1);
    assert.equal(failedWith(b, late.pid), "restore/in-progress");
    second.release("stage-ready");
    assert.equal((await second.done).exit, 0);
    assert.deepEqual(b.violations(), []);
    assertRestored(f, point, pointTree);
  });
  await t.test("failure during lock acquisition releases the guard immediately", async t => {
    const { f, args } = await preparedRestore(t);
    assert.throws(() => holdRestoreGuard(f.data, { onStep(name) {
      if (name === "lock-acquired") throw new Error("interrupted after acquisition");
    } }), /interrupted after acquisition/);
    assert.equal((await restoreBotRestorePoint(args)).journal.state, "complete");
  });
  await t.test("in-process: the guard keeps refusing restores until released", async t => {
    const { f, args } = await preparedRestore(t);
    const guard = holdRestoreGuard(f.data);
    await assert.rejects(restoreBotRestorePoint(args), code("restore/in-progress"));
    guard.release();
    assert.equal((await restoreBotRestorePoint(args)).journal.state, "complete");
  });
});

test("the lock file is tool state: never copied into a restore point, never moved by a restore", async t => {
  const { f, point, args } = await preparedRestore(t);
  const lockPath = join(f.data, RESTORE_LOCK);
  const before = lstatSync(lockPath);
  assert.ok(!JSON.parse(readFileSync(join(point, "manifest.json"), "utf8")).files.some(e => e.path.startsWith(".restore-lock")));
  await restoreBotRestorePoint(args);
  const after = lstatSync(lockPath);
  assert.deepEqual([after.dev, after.ino, after.size], [before.dev, before.ino, 0]);
  assert.equal(existsSync(`${lockPath}-journal`), false);
});
