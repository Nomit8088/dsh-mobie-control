import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { holdRestoreGuard } from "../../../deploy/bot-runtime/restore-point.mjs";
import { openManagedLedger, openPersonalNode, assertManagedDataDir } from "../src/personal-node.ts";
import { generatePersonalTls } from "../src/personal-server.ts";

const input = { name: "个人助手", providerId: "ollama", baseUrl: "http://127.0.0.1:11434/v1",
  defaultModel: "ollama/chat", allowedModels: ["ollama/chat", "ollama/alternate"] };
const listener = { host: "192.168.1.12", port: 4321, fingerprint: Buffer.alloc(32, 1).toString("base64url") };
const unavailable = { code: "storage/unavailable" };
const conflict = { code: "operation/conflict" };
const tls = generatePersonalTls();

function fixture(t) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), "bot-personal-")));
  const opened = [];
  t.after(() => {
    for (const node of opened) node.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const events = { keys: 0, catalog: ["chat", "alternate"], requests: 0 };
  const opts = {
    dataDir,
    generateTls: async () => {
      events.keys++;
      return tls;
    },
    fetch: async () => {
      events.requests++;
      return Response.json({ data: events.catalog.map(id => ({ id })) });
    },
  };
  async function open(overrides = {}) {
    const node = await openPersonalNode({ ...opts, ...overrides });
    opened.push(node);
    return node;
  }
  return { dataDir, events, open };
}

test("initialization persists one identity before model checks and reopens without a provider call", async t => {
  const { open, events, dataDir } = fixture(t);
  const node = await open();
  assert.equal(node.ready, false);
  assert.equal(node.keys.identity.kind, "bot");
  assert.equal(node.keys.identity.targetId, node.nodeId);
  assert.equal(node.keys.ownerRef, node.ownerId);
  assert.equal(node.mainThreadId, `main:${node.botId}:${node.ownerId}`);
  assert.throws(() => node.config);
  events.catalog = [];
  await assert.rejects(node.configure(input), { code: "turn/model-not-allowed" });
  assert.equal(node.ready, false);
  node.close();
  const resumed = await open();
  assert.equal(resumed.botId, node.botId);
  assert.equal(resumed.ownerId, node.ownerId);
  assert.equal(resumed.nodeId, node.nodeId);
  events.catalog = ["chat"];
  const config = await resumed.configure(input);
  assert.equal(config.policyRev, 1);
  assert.equal(config.definitionRev, 1);
  assert.equal(resumed.ready, true);
  assert.deepEqual(await resumed.models(1), ["ollama/chat"]);
  await assert.rejects(resumed.resolveModel("ollama/alternate", 1), { code: "turn/model-not-allowed" });
  const model = await resumed.resolveModel("ollama/chat", 1);
  assert.equal(model.id, "ollama/chat");
  assert.equal(model.url, input.baseUrl);
  assert.equal(model.api, "chat");
  assert.throws(() => assertManagedDataDir(dataDir));
  resumed.close();
  const requests = events.requests;
  events.catalog = [];
  const offline = await open();
  assert.equal(events.keys, 1);
  assert.equal(events.requests, requests);
  assert.deepEqual(offline.config, config);
  assert.equal(offline.mainThreadId, node.mainThreadId);
  await assert.rejects(offline.models(1));
  assert.deepEqual(offline.keys.store.list(), []);
});

test("listener selection is independent of model policy and cannot follow an unapproved address", async t => {
  const { open } = fixture(t);
  const node = await open();
  assert.equal(node.listener, undefined);
  await node.configure(input);
  for (const patch of [{ host: "0.0.0.0" }, { host: "127.0.0.1" }, { port: 0 }, { port: 65536 }, { fingerprint: "short" }, { extra: true }]) {
    assert.throws(() => node.rememberListener({ ...listener, ...patch }));
  }
  node.rememberListener(listener);
  assert.equal(node.config.policyRev, 1);
  await node.configure({ ...input, maxDailyTurns: 20 }, 1);
  assert.equal(node.config.definitionRev, 1);
  assert.equal(node.config.policyRev, 2);
  await assert.rejects(node.configure(input, 1), conflict);
  assert.throws(() => node.recheck(1));
  await node.configure({ ...input, name: "新名字" }, 2);
  assert.equal(node.config.definitionRev, 2);
  node.close();
  const next = await open();
  assert.deepEqual(next.listener, listener);
  assert.equal(next.config.policyRev, 3);
  next.rememberListener(undefined);
  next.close();
  assert.equal((await open()).listener, undefined);
});

test("late checks cannot win a configuration race or overwrite listener changes", async t => {
  const { open } = fixture(t);
  let resume;
  const delayed = new Promise(resolve => { resume = resolve; });
  let calls = 0;
  const node = await open({ fetch: async () => {
    if (++calls === 2) await delayed;
    return Response.json({ data: [{ id: "chat" }] });
  } });
  await node.configure(input);
  const late = node.configure({ ...input, name: "迟到" }, 1);
  node.rememberListener(listener);
  await node.configure({ ...input, name: "当前" }, 1);
  resume();
  await assert.rejects(late, conflict);
  assert.equal(node.config.name, "当前");
  assert.deepEqual(node.listener, listener);
  node.close();
  assert.throws(() => node.recheck(), unavailable);
});

test("personal startup excludes concurrent managed recovery, managed data, and other node owners", async t => {
  const { dataDir, open, events } = fixture(t);
  const lock = holdRestoreGuard(dataDir);
  try { await assert.rejects(open()); } finally { lock.release(); }
  assert.equal(events.keys, 0);
  const node = await open();
  await assert.rejects(open());
  assert.throws(() => holdRestoreGuard(dataDir));
  node.close();
  assert.throws(() => assertManagedDataDir(dataDir));
  for (const file of ["ledger.sqlite", "mastra.sqlite", "bots.json", ".restore-lock", ".restore-journal.json"]) {
    const other = fixture(t);
    writeFileSync(join(other.dataDir, file), "unrelated", { mode: 0o600 });
    await assert.rejects(other.open(), unavailable);
    assert.equal(other.events.keys, 0);
    assert.deepEqual(readdirSync(other.dataDir), [file]);
  }
});

test("missing keys, config and databases never recreate a node or open another owner's history", async t => {
  const { open, dataDir, events } = fixture(t);
  const node = await open();
  await node.configure(input);
  node.close();
  for (const name of ["personal", "personal/identity.json", "personal-node.sqlite", "ledger.sqlite", "mastra.sqlite", ".restore-lock.sqlite"]) {
    const path = join(dataDir, name);
    renameSync(path, `${path}.missing`);
    await assert.rejects(open(), unavailable);
    renameSync(`${path}.missing`, path);
  }
  assert.equal(events.keys, 1);
  const db = new DatabaseSync(join(dataDir, "ledger.sqlite"));
  try { db.exec("DELETE FROM cetus_personal_owner"); } finally { db.close(); }
  await assert.rejects(open(), unavailable);
});

test("neither nesting nor copying only a personal database can turn it into managed storage", async t => {
  const { open, dataDir } = fixture(t);
  const node = await open();
  const nested = join(dataDir, "child");
  assert.throws(() => assertManagedDataDir(nested), unavailable);
  await assert.rejects(open({ dataDir: nested }), unavailable);
  assert.equal(existsSync(nested), false);
  node.close();
  for (const name of ["ledger.sqlite", "mastra.sqlite"]) {
    const managed = fixture(t);
    copyFileSync(join(dataDir, name), join(managed.dataDir, name));
    let entered = false;
    assert.throws(() => openManagedLedger(managed.dataDir, () => { entered = true; }), unavailable);
    assert.equal(entered, false);
    await assert.rejects(managed.open({ dataDir: join(managed.dataDir, "nested") }), unavailable);
  }
  const normal = fixture(t);
  assert.equal(openManagedLedger(normal.dataDir, () => "managed"), "managed");
});

test("provider credentials stay local, policy checks fail closed and changing signed settings blocks startup", async t => {
  const { open, dataDir } = fixture(t);
  const key = "synthetic-sensitive-key";
  const node = await open({ env: { TEST_KEY: key } });
  await node.configure({ ...input, baseUrl: "https://model.example.org/v1", apiKeyEnv: "TEST_KEY" });
  assert.equal((await node.resolveModel(input.defaultModel, 1)).apiKey, key);
  await assert.rejects(node.models(undefined), { code: "permission/denied" });
  await assert.rejects(node.resolveModel(input.defaultModel, 2), { code: "permission/denied" });
  assert.equal(JSON.stringify(node).includes(key), false);
  node.close();
  const settings = join(dataDir, "personal-node.sqlite");
  assert.equal(readFileSync(settings).includes(key), false);
  const db = new DatabaseSync(settings);
  try { db.exec("UPDATE node SET payload=replace(payload,'model.example.org','other.example.org')"); }
  finally { db.close(); }
  await assert.rejects(open(), unavailable);
});

test("a personal directory is refused by the managed deployment entry before creating any connector keys", async t => {
  const { open, dataDir } = fixture(t);
  (await open()).close();
  const before = readdirSync(dataDir);
  const tmp = fixture(t).dataDir;
  const configPath = join(tmp, "bots.json");
  const stderr = join(tmp, "stderr");
  writeFileSync(configPath, JSON.stringify({ dataDir, platformId: "test", platformOrigin: "https://platform.example.org",
    nodeId: `bn_${"a".repeat(32)}`, models: [{ id: "probe/text" }] }));
  const fd = openSync(stderr, "wx", 0o600);
  const entry = fileURLToPath(new URL("../../../deploy/bot-runtime/entrypoint.mjs", import.meta.url));
  try {
    const child = spawnSync(process.execPath, [entry], { stdio: ["ignore", "ignore", fd], timeout: 15000,
      env: { PATH: process.env.PATH, HOME: tmp, BOT_CONFIG_PATH: configPath, BOT_DATA_DIR: dataDir,
        BOT_NODE_KEY_PATH: join(tmp, "absent.pem"), BOT_AUTO_INIT_KEY: "0" } });
    assert.equal(child.status, 1, child.error?.message);
  } finally { closeSync(fd); }
  assert.match(readFileSync(stderr, "utf8"), /storage\/unavailable/);
  assert.deepEqual(readdirSync(dataDir), before);
});

test("history databases can use WAL, but swapping database roles cannot pass the owner check", async t => {
  const { open, dataDir } = fixture(t);
  const node = await open();
  const ledger = join(dataDir, "ledger.sqlite");
  const messages = join(dataDir, "mastra.sqlite");
  for (const path of [ledger, messages]) {
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA journal_mode=WAL; CREATE TABLE test_topic(id INTEGER PRIMARY KEY)");
      node.recheck();
    } finally { db.close(); }
  }
  node.close();
  (await open()).close();
  copyFileSync(messages, ledger);
  await assert.rejects(open(), unavailable);
});

test("losing restore authority invalidates pending work until the node is reopened", async t => {
  const { open, dataDir } = fixture(t);
  const node = await open();
  const journal = join(dataDir, ".restore-journal.json");
  writeFileSync(journal, "{}", { flag: "wx", mode: 0o600 });
  assert.throws(() => node.recheck(), unavailable);
  rmSync(journal);
  assert.throws(() => node.recheck(), unavailable);
  node.close();
  (await open()).recheck();
});
