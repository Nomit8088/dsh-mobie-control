import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gguf } from "./review/engines.mjs";

const exec = promisify(execFile);
const posix = { skip: !process.getuid && "POSIX host required" };
const hash = raw => createHash("sha256").update(raw).digest("hex");
const nodeId = "bn_" + "7".repeat(32);
const model = (name, digest = "1".repeat(64)) => ["--model", name, "--name", "Demo", "--version", "v1", "--sha256", digest];
const message = { role: "assistant", content: JSON.stringify({ decision: "manual", reason: "uncertain" }) };

// Executed as a standalone fixture binary. Never invoke an installed engine, registry or container.
async function fakeEngine() {
  const { createServer } = await import("node:http");
  const { appendFileSync, existsSync, readFileSync, writeFileSync } = await import("node:fs");
  const arg = key => process.argv[process.argv.indexOf(key) + 1];
  const ollama = process.argv[2] === "serve";
  const port = Number(ollama ? process.env.OLLAMA_HOST.split(":")[1] : arg("--port"));
  if (process.env.PRIVATE_TEST_SECRET || (ollama ? process.env.OLLAMA_NO_CLOUD !== "1"
    || process.env.OLLAMA_MODELS !== process.cwd() + "/models" : arg("--host") !== "127.0.0.1")) process.exit(42);
  const alias = arg("--alias");
  const message = { role: "assistant", content: '{"decision":"manual","reason":"uncertain"}' };
  const log = data => appendFileSync("events.log", JSON.stringify(data) + "\n");
  log({ event: "start", port });
  createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    log({ event: req.url, body });
    const reply = value => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    switch (req.url) {
      case "/api/tags":
        if (existsSync("exit-on-probe")) process.exit(1);
        return reply({ models: existsSync("models/tag") ? [JSON.parse(readFileSync("models/tag"))] : [] });
      case "/api/pull":
        writeFileSync("models/tag", JSON.stringify({ name: body.model, digest: "1".repeat(64) }));
        return reply({ status: "success" });
      case "/api/generate": return reply({ model: body.model, done: true });
      case "/api/chat": return reply({ model: body.model, done: true, done_reason: "stop", message });
      case "/health": return reply({ status: "ok" });
      case "/props": return reply({ model_path: arg("--model") });
      case "/v1/models": return reply({ data: [{ id: alias }] });
      case "/v1/chat/completions": return reply({ model: alias,
        choices: [{ index: 0, message, finish_reason: alias === "broken" ? "length" : "stop" }] });
      default: res.writeHead(404).end();
    }
  }).listen(port, "127.0.0.1");
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return String(server.address().port);
}

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), "review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "review-"));
  const state = join(root, "private");
  const cfg = join(root, "cfg");
  mkdirSync(cfg, { mode: 0o700 });
  const bot = join(cfg, "bots.json");
  const config = join(cfg, "review.json");
  const token = join(cfg, "review.token");
  const binary = join(root, "fake.mjs");
  const configure = data => writeFileSync(bot, JSON.stringify({ nodeId, ...data }), { mode: 0o600 });
  configure({});
  writeFileSync(binary, `#!/usr/bin/env node\nawait (${fakeEngine.toString()})();\n`, { mode: 0o700 });
  const probe = createServer();
  const port = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  const run = async (...args) => {
    const shell = fileURLToPath(new URL("review.sh", import.meta.url));
    const { stdout, stderr } = await exec("/bin/sh", [shell, ...args], { timeout: 20_000,
      env: { ...process.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, PRIVATE_TEST_SECRET: "must-not-leak",
        CETUS_REVIEW_DIR: state, BOT_CONFIG_PATH: bot } });
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  };
  const fail = (expected, ...args) => assert.rejects(run(...args), error => {
    assert.equal(error.code, 1, error.message);
    assert.equal(error.stdout, "");
    assert.doesNotMatch(error.stderr, /must-not-leak|private-key|127\.0\.0\.1|\/tmp\//);
    if (expected) assert.equal(JSON.parse(error.stderr).error, expected);
    return true;
  });
  t.after(async () => {
    if (existsSync(join(state, "host.sock"))) await run("stop");
    rmSync(root, { recursive: true, force: true });
  });
  const events = key => readFileSync(join(state, key, "events.log"), "utf8").trim().split("\n").map(JSON.parse);
  const install = ["install", "--target", "loopback", "--port", port];
  return { root, state, cfg, bot, config, token, configure, binary, run, fail, events, install, port };
}

test("GGUF streams a pinned HTTPS response once, cleans interrupted transfers and checks the cache", async t => {
  const dir = temporary(t);
  const source = "https://artifact.invalid/model";
  const sha = hash("fixture");
  const fetch = t.mock.method(globalThis, "fetch", (_, options) => {
    assert.equal(options.redirect, "error");
    return new Response("fixture");
  });
  await assert.rejects(gguf(dir, sha, "http://artifact.invalid/model"));
  await assert.rejects(gguf(dir, hash("wrong"), source), /verification-failed/);
  fetch.mock.mockImplementationOnce(() => new Response(new ReadableStream({ start(controller) { controller.error(new Error("private-key")); } })));
  await assert.rejects(gguf(dir, sha, source), /download-failed/);
  assert.deepEqual(readdirSync(dir), []);
  const file = await gguf(dir, sha, source);
  assert.equal(readFileSync(file, "utf8"), "fixture");
  if (process.getuid) {
    assert.equal(await gguf(dir, sha, source), file);
    writeFileSync(file, "changed");
    await assert.rejects(gguf(dir, sha, source), /verification-failed/);
  }
  assert.equal(fetch.mock.callCount(), 3);
});

test("managed Ollama pins a private manifest, does not repull, changes residency and survives restart", posix, async t => {
  const f = await fixture(t);
  const install = [...f.install, "--engine", "ollama", "--binary", f.binary, ...model("review:v1")];
  assert.deepEqual(await f.run("status"), { state: "absent" });
  assert.equal(existsSync(f.state), false);
  const before = readFileSync(f.bot);
  const first = await f.run(...install);
  assert.equal(first.ownership, "managed");
  assert.equal(first.ownedEngines, 1);
  assert.equal(first.state, "ready");
  assert.ok(first.sampledAt > 0);
  const { key } = first.models[0];
  const expected = "lr_" + hash(JSON.stringify([nodeId, "ollama", "loopback", Number(f.port), "review:v1", "v1", "1".repeat(64)])).slice(0, 32);
  assert.equal(key, expected);
  assert.deepEqual(JSON.parse(readFileSync(f.config)), {
    schemaVersion: 1, nodeId, engine: "ollama", target: "loopback", port: Number(f.port),
    models: [{ key, name: "Demo", version: "v1", model: "review:v1", sha256: "1".repeat(64) }],
  });
  const secret = readFileSync(f.token, "utf8");
  assert.match(secret, /^[a-f0-9]{64}\n$/);
  for (const path of [f.config, f.token]) assert.equal(statSync(path).mode & 0o777, 0o600);
  const inode = statSync(f.config).ino;
  assert.deepEqual((await f.run(...install)).models, first.models);
  await f.run("start");
  assert.equal((await f.run("status")).state, "ready");
  assert.equal(f.events(key).filter(e => e.event === "/api/chat").length, 1);
  await f.run("start", "--keep-alive=-1", "--warmup");
  assert.equal(f.events(key).filter(e => e.event === "/api/chat").at(-1).body.keep_alive, "-1s");
  await f.run("start", "--keep-alive", "0");
  assert.equal(f.events(key).filter(e => e.event === "/api/generate").at(-1).body.keep_alive, "0s");
  assert.equal(statSync(f.config).ino, inode);
  await f.fail("ollama-verification-failed", "model", ...model("wrong:v2", "2".repeat(64)));
  assert.deepEqual((await f.run("status")).models, first.models);
  for (let i = 0; i < 2; i++) assert.equal((await f.run("stop")).state, "stopped");
  assert.equal((await f.run("status")).state, "stopped");
  assert.deepEqual((await f.run("start")).models, first.models);
  assert.equal(f.events(key).filter(e => e.event === "start").length, 2);
  const crash = join(f.state, key, "exit-on-probe");
  writeFileSync(crash, "");
  await f.fail("health-check-failed", "status");
  unlinkSync(crash);
  assert.deepEqual((await f.run("start")).models, first.models);
  assert.equal(f.events(key).filter(e => e.event === "start").length, 3);
  assert.equal(f.events(key).filter(e => e.event === "/api/pull").length, 1);
  assert.equal(readFileSync(f.token, "utf8"), secret);
  for (let i = 0; i < 2; i++) assert.equal((await f.run("uninstall")).state, "absent");
  assert.equal(existsSync(f.config) || existsSync(f.token), false);
  assert.ok(existsSync(join(f.state, key, "models/tag")));
  assert.deepEqual(readFileSync(f.bot), before);
});

test("llama.cpp stages a new GGUF and rejects a bad sample without replacing the old deployment", posix, async t => {
  const f = await fixture(t);
  const source = join(f.root, "input.gguf");
  const add = name => [...model(name, hash(name)), "--source", source];
  writeFileSync(source, "one");
  const first = await f.run(...f.install, "--engine", "llama.cpp", "--binary", f.binary, ...add("one"));
  const before = readFileSync(f.config);
  await f.fail("gguf-verification-failed", "model", ...add("two"));
  writeFileSync(source, "broken");
  await f.fail("sample-failed", "model", ...add("broken"));
  assert.deepEqual(readFileSync(f.config), before);
  assert.deepEqual((await f.run("status")).models, first.models);
  writeFileSync(source, "two");
  const next = await f.run("model", ...add("two"));
  assert.equal(next.ownedEngines, 2);
  assert.deepEqual(next.models[0], first.models[0]);
  assert.notEqual(next.models[0].key, next.models[1].key);
  assert.equal(f.events(first.models[0].key).filter(e => e.event === "/v1/chat/completions").length, 1);
  const retired = await f.run("model", "--remove", first.models[0].key);
  assert.deepEqual(retired.models, [next.models[1]]);
  assert.equal(retired.ownedEngines, 1);
  await f.run("stop");
  unlinkSync(source);
  assert.equal((await f.run("start", "--warmup")).state, "ready");
  await f.run("uninstall");
  assert.ok(existsSync(join(f.state, `${hash("two")}.gguf`)));
});

test("reuse requires isolation before any call and never pulls, unloads or stops a shared Ollama", posix, async t => {
  const f = await fixture(t);
  const calls = [];
  const item = { name: "review:v1", digest: "1".repeat(64) };
  const shared = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push({ path: req.url, body });
    const data = req.url === "/api/tags" ? { models: [item] } : { model: item.name, done: true, done_reason: "stop", message };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
  });
  const port = await listen(shared);
  t.after(() => shared.close());
  const install = [...f.install, "--engine", "ollama", "--reuse-port", port, ...model("review:v1")];
  await f.fail("confirm-isolated-reuse", ...install);
  install.push("--isolated");
  f.configure({ providers: { chat: { modelsUrl: `http://host.docker.internal:${port}/v1/models`, exposeToGateway: false } } });
  await f.fail("chat-endpoint-overlap", ...install);
  f.configure({ models: [{ id: "other/review:v1@128k" }] });
  await f.fail("chat-model-overlap", ...install);
  assert.deepEqual(calls, []);
  f.configure({});
  item.remote_host = "https://cloud.invalid";
  await f.fail("missing-or-unverified-shared-model", ...install);
  delete item.remote_host;
  assert.equal((await f.run(...install)).ownership, "shared");
  await f.fail("invalid-options", "start", "--keep-alive", "1");
  await f.fail("missing-or-unverified-shared-model", "model", ...model("other:v2"));
  item.digest = "2".repeat(64);
  await f.fail("health-check-failed", "status");
  await f.run("uninstall");
  assert.ok(shared.listening);
  assert.ok(calls.every(c => ["/api/chat", "/api/tags"].includes(c.path) && !c.body.includes("keep_alive")));
  assert.equal(calls.filter(c => c.path === "/api/chat").length, 1);
});

test("refuse unsafe bindings, ownership drift, foreign tokens, file links, contention and untrusted executables", posix, async t => {
  const f = await fixture(t);
  const install = [...f.install, "--engine", "ollama", "--binary", f.binary, ...model("review:v1")];
  await f.fail("unsafe-listener", ...install, "--bind", "0.0.0.0");
  writeFileSync(f.token, "private-key", { mode: 0o600 });
  await f.fail("unowned-installation", ...install);
  await f.fail("unowned-installation", "uninstall");
  assert.equal(readFileSync(f.token, "utf8"), "private-key");
  unlinkSync(f.token);
  symlinkSync(f.bot, f.config);
  await f.fail("unowned-installation", ...install);
  unlinkSync(f.config);
  chmodSync(f.binary, 0o777);
  await f.fail("unsafe-binary", ...install);
  chmodSync(f.binary, 0o700);
  await f.run(...install);
  const lock = join(f.state, ".review.lock");
  mkdirSync(lock);
  await f.fail("busy-or-lock-unavailable", "stop");
  rmSync(lock, { recursive: true });
  const other = join(f.root, "other");
  linkSync(f.token, other);
  await f.fail("unsafe-file", "uninstall");
  unlinkSync(other);
  chmodSync(f.token, 0o644);
  await f.fail("unsafe-file", "status");
  chmodSync(f.token, 0o600);
  f.configure({ nodeId: "bn_" + "8".repeat(32) });
  await f.fail("node-mismatch", "status");
  f.configure({});
  writeFileSync(f.binary, "replaced");
  await f.fail("binary-changed", "start");
  writeFileSync(f.config, "{}");
  await f.fail("installation-changed", "uninstall");
  assert.equal(readFileSync(f.config, "utf8"), "{}");
  await f.run("stop");
});
