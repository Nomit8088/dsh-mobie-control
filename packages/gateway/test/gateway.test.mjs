import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, symlinkSync, lstatSync, closeSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import https from "node:https";
import http from "node:http";
import {
  GatewayServer, GatewayDb, getOrCreateGatewayTls, loadOrCreateAdminToken,
  removeLegacyWorkerCredential,
} from "../src/index.ts";

const legacyTables = ["hosts", "devices", "bindings", "device_sessions", "join_codes"];
const manifest = '{ "versionCode": 42, "signature": "exact bytes retained" }\n';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "gateway-distribution-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tables(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name);
}

/** A disposable previous-release schema, including populated foreign keys. */
function legacyFixture(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE gateway_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO gateway_meta VALUES ('gateway_id', 'gw_existing'), ('retired_key', 'retired-secret');
    CREATE TABLE hosts (host_id TEXT PRIMARY KEY, public_key TEXT, worker_credential TEXT);
    CREATE TABLE devices (device_id TEXT PRIMARY KEY, public_key TEXT);
    CREATE TABLE bindings (host_id TEXT REFERENCES hosts(host_id), device_id TEXT REFERENCES devices(device_id), secret TEXT);
    CREATE TABLE device_sessions (session_id TEXT PRIMARY KEY, device_id TEXT REFERENCES devices(device_id), token TEXT);
    CREATE TABLE join_codes (code TEXT PRIMARY KEY, secret TEXT);
    INSERT INTO hosts VALUES ('host_old', 'host-public-key', 'retired-worker-secret');
    INSERT INTO devices VALUES ('device_old', 'device-public-key');
    INSERT INTO bindings VALUES ('host_old', 'device_old', 'retired-binding-secret');
    INSERT INTO device_sessions VALUES ('session_old', 'device_old', 'retired-bearer-secret');
    INSERT INTO join_codes VALUES ('join_old', 'retired-join-secret');
    CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT, subject TEXT, detail TEXT);
    CREATE TABLE update_releases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version_code INTEGER NOT NULL, version_name TEXT NOT NULL, artifact TEXT NOT NULL,
      sha256 TEXT NOT NULL, size_bytes INTEGER NOT NULL, manifest_sha256 TEXT NOT NULL,
      manifest_text TEXT NOT NULL, file_url TEXT NOT NULL, expires_at INTEGER NOT NULL,
      activated_at INTEGER NOT NULL, deactivated_at INTEGER, actor TEXT
    );
  `);
  db.prepare("INSERT INTO audit (at, kind, actor, subject, detail) VALUES (?, ?, ?, ?, ?)").run(Date.now(), "device-auth", "device_old", "host_old", "retired-bearer-secret");
  db.prepare("INSERT INTO audit (at, kind, actor, subject, detail) VALUES (?, ?, ?, ?, ?)").run(Date.now(), "update-activated", "admin", "release.apk", "release-audit-kept");
  db.prepare(`INSERT INTO update_releases (
    version_code,version_name,artifact,sha256,size_bytes,manifest_sha256,manifest_text,file_url,expires_at,activated_at,deactivated_at,actor
  ) VALUES (42,'0.4.2','release.apk','abc123',7,'manifest-hash',?,'https://updates.example/v1/updates/apk/release.apk',9999999999999,123456789,NULL,'admin')`).run(manifest);
  const ledger = db.prepare("SELECT * FROM update_releases").all();
  db.close();
  return ledger;
}

function request(url, { method = "GET", headers = {}, body } = {}) {
  const transport = url.startsWith("https:") ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(url, { method, headers, rejectUnauthorized: false, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode, json: () => text ? JSON.parse(text) : {}, text });
      });
      res.on("error", reject);
    });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      reject(new Error("retired WebSocket unexpectedly accepted"));
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("request timed out")));
    req.end(body);
  });
}

async function startServer(t, config) {
  const server = new GatewayServer({ port: 0, adminPort: 0, host: "127.0.0.1", ...config });
  t.after(() => server.close());
  const info = await server.start();
  return { server, info, base: `https://127.0.0.1:${info.port}`, admin: `http://127.0.0.1:${info.adminPort}` };
}

test("distribution-only database has no identity, enrollment or session tables", () => {
  const db = new GatewayDb(":memory:");
  try {
    assert.deepEqual(tables(db.db), ["audit", "gateway_meta", "update_releases"]);
    const id = db.getGatewayId();
    assert.match(id, /^gw_[a-f0-9]{16}$/);
    assert.equal(db.getGatewayId(), id);
    assert.equal(db.db.prepare("SELECT value FROM gateway_meta WHERE key='distribution_schema'").get().value, "1");
  } finally { db.close(); }
});

test("legacy migration drops secrets transactionally and preserves releases, artifacts and operator identity across reopen", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gateway-distribution-"));
  const dbPath = join(dir, "gateway.sqlite");
  const ledger = legacyFixture(dbPath);
  const updatesDir = join(dir, "updates");
  mkdirSync(updatesDir);
  writeFileSync(join(updatesDir, "release.apk"), "apkdata");
  writeFileSync(join(updatesDir, "manifest.json"), manifest);
  const token = await loadOrCreateAdminToken(dir);
  const tls = await getOrCreateGatewayTls(dir);
  writeFileSync(join(dir, "worker.credential"), "retired-worker-secret");
  writeFileSync(join(dir, "worker.credential.tmp"), "retired-worker-temp-secret");
  const cert = readFileSync(join(dir, "gateway.cert"));
  const key = readFileSync(join(dir, "gateway.key"));
  const server = new GatewayServer({ port: 0, adminPort: 0, host: "127.0.0.1", dataDir: dir });
  t.after(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const info = await server.start();
  const base = `https://127.0.0.1:${info.port}`;
  const admin = `http://127.0.0.1:${info.adminPort}`;
  assert.equal(info.gatewayId, "gw_existing");
  assert.equal(info.adminToken, token.value);
  assert.equal(info.spkiFingerprint, tls.spkiFingerprint);
  assert.equal("workerCredential" in info, false);
  assert.deepEqual(tables(server.db.db), ["audit", "gateway_meta", "update_releases"]);
  assert.deepEqual(server.db.db.prepare("SELECT * FROM update_releases").all(), ledger);
  assert.deepEqual(server.db.listAudit().map((a) => a.kind), ["update-activated"]);
  assert.deepEqual(server.db.db.prepare("SELECT key FROM gateway_meta ORDER BY key").all().map((r) => r.key), ["distribution_schema", "gateway_id"]);
  for (const name of ["worker.credential", "worker.credential.tmp"]) assert.equal(existsSync(join(dir, name)), false);
  assert.deepEqual(readFileSync(join(dir, "gateway.cert")), cert);
  assert.deepEqual(readFileSync(join(dir, "gateway.key")), key);
  assert.equal(readFileSync(join(dir, "admin.token"), "utf8").trim(), token.value);
  assert.equal(readFileSync(join(updatesDir, "manifest.json"), "utf8"), manifest);
  assert.equal(readFileSync(join(updatesDir, "release.apk"), "utf8"), "apkdata");
  assert.deepEqual((await request(base + "/health")).json(), { status: "ok", gatewayId: "gw_existing", service: "apk-distribution", updatesEnabled: true });
  const status = await request(admin + "/admin/status", { headers: { Authorization: `Bearer ${token.value}` } });
  assert.equal(status.status, 200);
  assert.equal(status.json().latestRelease.manifestText, manifest);
  for (const field of ["uplinks", "links", "hosts", "devices", "workerCredential"]) assert.equal(field in status.json(), false);
  const reopened = new GatewayDb(dbPath);
  try {
    assert.equal(reopened.getGatewayId(), "gw_existing");
    assert.deepEqual(reopened.db.prepare("SELECT * FROM update_releases").all(), ledger);
    assert.equal(reopened.listAudit().length, 1);
    assert.deepEqual(tables(reopened.db), ["audit", "gateway_meta", "update_releases"]);
  } finally { reopened.close(); }
  assert.equal((await getOrCreateGatewayTls(dir)).spkiFingerprint, tls.spkiFingerprint);
  assert.equal((await loadOrCreateAdminToken(dir)).value, token.value);
});

test("a failing migration rolls back dropped tables, release data and schema marker", (t) => {
  const path = join(temp(t), "gateway.sqlite");
  const ledger = legacyFixture(path);
  const before = new DatabaseSync(path);
  before.exec("CREATE TRIGGER migration_failure BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'fixture-migration-abort'); END;");
  before.close();
  assert.throws(() => new GatewayDb(path), /fixture-migration-abort/);
  const after = new DatabaseSync(path);
  try {
    for (const name of legacyTables) {
      assert.ok(tables(after).includes(name));
      assert.equal(after.prepare(`SELECT count(*) AS n FROM ${name}`).get().n, 1);
    }
    assert.deepEqual(after.prepare("SELECT * FROM update_releases").all(), ledger);
    assert.equal(after.prepare("SELECT count(*) AS n FROM audit").get().n, 2);
    assert.equal(after.prepare("SELECT value FROM gateway_meta WHERE key='distribution_schema'").get(), undefined);
    assert.equal(after.prepare("SELECT value FROM gateway_meta WHERE key='retired_key'").get().value, "retired-secret");
    after.exec("DROP TRIGGER migration_failure");
  } finally { after.close(); }
  const retried = new GatewayDb(path);
  try { assert.deepEqual(tables(retried.db), ["audit", "gateway_meta", "update_releases"]); }
  finally { retried.close(); }
});

test("legacy worker cleanup is idempotent and limited to fixed root entries", async (t) => {
  const dir = temp(t);
  mkdirSync(join(dir, "updates"));
  writeFileSync(join(dir, "updates", "worker.credential"), "artifact-kept");
  writeFileSync(join(dir, "worker.credential.backup"), "unrelated-kept");
  writeFileSync(join(dir, "worker.credential"), "retired");
  writeFileSync(join(dir, "worker.credential.tmp"), "retired-tmp");
  await removeLegacyWorkerCredential(dir);
  await removeLegacyWorkerCredential(dir);
  assert.equal(readFileSync(join(dir, "updates", "worker.credential"), "utf8"), "artifact-kept");
  assert.equal(readFileSync(join(dir, "worker.credential.backup"), "utf8"), "unrelated-kept");
  mkdirSync(join(dir, "worker.credential"));
  writeFileSync(join(dir, "worker.credential", "keep"), "directory-kept");
  await assert.rejects(removeLegacyWorkerCredential(dir), /legacy-worker-credential-not-file/);
  assert.equal(readFileSync(join(dir, "worker.credential", "keep"), "utf8"), "directory-kept");
});

test("legacy worker cleanup unlinks symlinks without touching their target", async (t) => {
  const dir = temp(t);
  const external = join(temp(t), "keep-secret");
  writeFileSync(external, "target-kept");
  try { symlinkSync(external, join(dir, "worker.credential"), "file"); }
  catch (error) {
    if (error.code === "EPERM" || error.code === "EACCES") return t.skip("file symlink privilege unavailable");
    throw error;
  }
  assert.equal(lstatSync(join(dir, "worker.credential")).isSymbolicLink(), true);
  await removeLegacyWorkerCredential(dir);
  assert.equal(existsSync(join(dir, "worker.credential")), false);
  assert.equal(readFileSync(external, "utf8"), "target-kept");
});

test("retired HTTP and WebSocket routes fail closed and cannot create auth state", async (t) => {
  const { server, base, admin, info } = await startServer(t, { dataDir: ":memory:", adminToken: "test-admin-token", tls: await getOrCreateGatewayTls(temp(t)) });
  for (const [path, method] of [
    ["/v1/auth/challenge", "GET"], ["/v1/auth/session", "POST"],
    ["/v1/hosts", "GET"], ["/v1/join", "POST"],
    ["/v1/uplink", "GET"], ["/v1/connect", "GET"],
  ]) {
    for (const headers of [{}, { Authorization: "Bearer retired-device-token", "X-Worker-Credential": "retired-worker" }]) {
      const res = await request(base + path, { method, headers, body: method === "POST" ? "{}" : undefined });
      assert.equal(res.status, 404, path);
      assert.equal(res.json().error, "not-found");
    }
  }
  for (const path of ["/v1/uplink", "/v1/connect", "/health", "/v1/updates/apk/manifest"]) {
    const res = await request(base + path, { headers: {
      Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
    } });
    assert.equal(res.status, 404, `upgrade ${path}`);
  }
  const auth = { Authorization: `Bearer ${info.adminToken}` };
  for (const path of ["/admin/join-code", "/admin/revoke-binding", "/admin/revoke-device", "/admin/revoke-host"]) {
    assert.equal((await request(admin + path, { method: "POST", headers: auth, body: "{}" })).status, 404, path);
    assert.equal((await request(base + path, { method: "POST", headers: auth, body: "{}" })).status, 404, `public ${path}`);
  }
  for (const headers of [{}, { Authorization: "Bearer wrong-token" }]) {
    assert.equal((await request(admin + "/admin/status", { headers })).status, 401);
    assert.equal((await request(admin + "/admin/audit", { headers })).status, 401);
  }
  assert.deepEqual((await request(base + "/health")).json(), { status: "ok", gatewayId: info.gatewayId, service: "apk-distribution", updatesEnabled: false });
  assert.deepEqual(tables(server.db.db), ["audit", "gateway_meta", "update_releases"]);
  assert.equal(server.db.listAudit().length, 0);
  assert.equal((await request(admin + "/admin/audit", { headers: auth })).status, 200);
});

test("CLI status/help expose distribution only and retired commands never open a DB", (t) => {
  const dir = temp(t);
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const invoke = (...args) => {
    const out = join(dir, 'cli.out');
    const err = join(dir, 'cli.err');
    const stdout = openSync(out, 'w');
    const stderr = openSync(err, 'w');
    try {
      const result = spawnSync(process.execPath, [cli, ...args], { stdio: ['ignore', stdout, stderr], timeout: 15000 });
      if (result.error) throw result.error;
      return { status: result.status, stdout: readFileSync(out, 'utf8'), stderr: readFileSync(err, 'utf8') };
    } finally { closeSync(stdout); closeSync(stderr); }
  };
  const help = invoke("--help");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /APK distribution/);
  // Retired top-level commands stay gone; platform-trust-revoke is the trust-key operator command.
  assert.doesNotMatch(help.stdout, /join-code|(?<![-\w])revoke|worker|relay|uplink/);
  for (const args of [["join-code"], ["revoke"], ["revoke-device", "device_old"], ["revoke-host", "host_old"], ["rotate-worker-credential"], ["start", "--worker-credential", "old-secret"]]) {
    const dataDir = join(dir, "must-not-open");
    const result = invoke(...args, "--data-dir", dataDir);
    assert.notEqual(result.status, 0, args.join(" "));
    assert.equal(existsSync(dataDir), false, args.join(" "));
  }
  const dbPath = join(dir, "gateway.sqlite");
  legacyFixture(dbPath);
  const status = invoke("status", "--data-dir", dir);
  assert.equal(status.status, 0, status.stderr);
  const body = JSON.parse(status.stdout);
  assert.equal(body.gatewayId, "gw_existing");
  assert.equal(body.service, "apk-distribution");
  assert.equal(body.latestRelease.manifestText, manifest);
  assert.doesNotMatch(status.stdout, /uplinks|links|host_old|device_old|retired-/);
  const audit = invoke("audit", "--data-dir", dir, "--kind", "update-activated");
  assert.equal(audit.status, 0, audit.stderr);
  assert.match(audit.stdout, /release-audit-kept/);
  assert.doesNotMatch(audit.stdout, /retired-/);
});
