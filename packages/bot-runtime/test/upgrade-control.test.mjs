import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { UPGRADE_CAPABILITIES } from "@dsh-mobile/protocol";
import { BOT_RUNTIME_VERSION } from "../lib/index.js";
import { UpgradeControl } from "../lib/upgrade-control.js";
import { createSpaceTransportFixture } from "./p7-transport-fixture.mjs";

function fixture(t, initial = "isolated") {
  const dir = mkdtempSync(join(tmpdir(), "upgrade-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "gate"), secret = join(dir, "token");
  const token = randomBytes(32).toString("base64url");
  const gate = value => writeFileSync(file, value);
  gate(initial);
  writeFileSync(secret, `${token}\n`, { mode: 0o600 });
  let origin;
  const start = UpgradeControl.prototype.start;
  t.mock.method(UpgradeControl.prototype, "start", async function (hooks) {
    const address = await start.call(this, hooks, 0);
    origin = `http://127.0.0.1:${address.port}`;
  });
  const request = async (path = "status", body, headers) => {
    const res = await fetch(`${origin}/internal/upgrade/${path}`, {
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
    return { code: res.status, ...await res.json().catch(() => ({})) };
  };
  return { file, gate, request, token, secret };
}

const op = { operationId: `uop_${randomBytes(16).toString("base64url")}` };
const status = { busy: false, health: "healthy", actualReference: `sha256:${"a".repeat(64)}` };

test("the persistent isolation lock blocks resume and a serving restart throughout restore", async t => {
  const { file, gate, request } = fixture(t);
  const control = new UpgradeControl(file);
  t.after(() => control.close());
  const activate = t.mock.fn();
  await control.start({ sample: () => status, activate, quiesce: async () => {} });
  writeFileSync(join(file, '..', 'isolation.lock'), op.operationId);
  gate('serving');
  assert.equal((await request('resume', op)).code, 409);
  assert.equal(control.serving, false);
  assert.equal(activate.mock.callCount(), 0);
  assert.throws(() => new UpgradeControl(file), /Invalid upgrade gate/);
});

test("isolated boot has health but no business ingress, sync, model polling, schedule workers or dispatch until explicit release", async t => {
  const { file, gate, request } = fixture(t);
  const polling = t.mock.fn(() => () => {});
  const f = await createSpaceTransportFixture(t, { runtimeOptions: {
    upgradeGateFile: file, onServing: polling, platformSync: { enabled: true, runtimeVersion: "override" },
  } });
  const { runtime } = f;
  const origin = `http://127.0.0.1:${runtime.server.port}`;
  assert.equal((await fetch(`${origin}/healthz`)).status, 200);
  assert.equal(runtime.engine.mastra.scheduler, undefined);
  assert.equal((await fetch(`${origin}/oauth/google/callback?code=ignored`)).status, 503);
  assert.equal(await new Promise(resolve => {
    const ws = new WebSocket(f.url);
    ws.once("unexpected-response", (_req, res) => { res.resume(); resolve(res.statusCode); });
    ws.once("open", () => { ws.close(); resolve(101); });
  }), 503);
  await assert.rejects(runtime.engine.sendTurnStream({}).next(), { code: "turn/busy" });
  assert.equal(runtime.platformSync.isRunning, false);
  const sample = await request();
  assert.equal(sample.state, "isolated");
  assert.equal(sample.health, "healthy");
  assert.equal(sample.reported, false);
  assert.equal(sample.nodeId, f.nodeId);
  assert.equal(sample.authEpoch, 1);
  assert.equal(sample.databaseVersion, 1);
  assert.equal(sample.version, BOT_RUNTIME_VERSION);
  assert.match(sample.buildReference, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(sample.upgradeCapabilities, UPGRADE_CAPABILITIES["bot-runtime"]);
  assert.equal((await request("resume", op)).code, 409);
  const sync = t.mock.method(runtime.platformSync, "start", () => {});
  const workers = t.mock.method(runtime.engine, "startWorkers");
  gate("serving");
  assert.equal((await request()).state, "isolated");
  assert.equal(polling.mock.callCount(), 0);
  for (let n = 0; n < 2; n++) assert.equal((await request("resume", op)).state, "serving");
  for (const fn of [polling, workers, sync]) assert.equal(fn.mock.callCount(), 1);
  assert.equal((await fetch(`${origin}/internal/upgrade/status`)).status, 404);
  await f.connect();
});

test("unknown work never drains, failed startup never resumes, and missing markers close admission", async t => {
  const { file, gate, request } = fixture(t, "serving");
  const control = new UpgradeControl(file);
  t.after(() => control.close());
  const quiesce = t.mock.fn();
  await control.start({ sample: () => ({ ...status, busy: null }), activate: async () => {}, quiesce });
  gate("invalid");
  assert.equal(control.serving, false);
  gate("draining");
  assert.equal((await request("drain", { ...op, timeoutMs: 10 })).code, 409);
  assert.equal(quiesce.mock.callCount(), 0);
  gate("isolated");
  const candidate = new UpgradeControl(file);
  t.after(() => candidate.close());
  const activate = t.mock.fn(async () => { throw Error("startup"); });
  await candidate.start({ sample: () => status, activate, quiesce });
  gate("serving");
  assert.equal((await request("resume", op)).code, 500);
  assert.equal((await request()).state, "failed");
  assert.equal((await request("resume", op)).code, 409);
  assert.equal(activate.mock.callCount(), 1);
});

test("draining fences authenticated sockets, timeout preserves a live turn and permits recovery, idle shutdown is single flight", async t => {
  const { file, gate, request } = fixture(t, "serving");
  const stopped = t.mock.fn();
  const f = await createSpaceTransportFixture(t, { runtimeOptions: { upgradeGateFile: file, onServing: () => stopped } });
  const { client } = await f.connect();
  const model = Promise.withResolvers();
  f.model.gate = model.promise;
  const res = await client.rpc("bot/turn/send", { requestId: "req_fence", text: "等待放行" });
  assert.equal(res.ok, true, JSON.stringify(res));
  gate("draining");
  try {
    assert.equal((await client.rpc("bot/turn/send", { requestId: "req_before_post", text: "拒绝接流" })).error.code, "turn/busy");
    const busy = await request("drain", { ...op, timeoutMs: 50 });
    assert.equal(busy.code, 409);
    assert.equal(busy.state, "draining");
    assert.ok(busy.busyReasons.includes("chat"));
    assert.equal((await client.rpc("bot/turn/send", { requestId: "req_rejected", text: "新回合" })).error.code, "turn/busy");
    assert.equal((await request("resume", op)).code, 409);
    gate("serving");
    assert.equal((await request("resume", { operationId: "other" })).code, 409);
    assert.equal((await request("resume", op)).state, "serving");
  } finally { model.resolve(); }
  const terminal = await client.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === res.value.turnId, 30_000);
  assert.equal(terminal.status, "completed");
  assert.equal(stopped.mock.callCount(), 0);
  assert.equal((await f.turn(client, { text: "恢复准入" })).terminal.status, "completed");
  gate("draining");
  const drain = () => request("drain", { operationId: "next", timeoutMs: 5000 });
  const [a, b] = await Promise.all([drain(), drain()]);
  assert.deepEqual(a, b);
  assert.equal(a.code, 200);
  assert.equal(a.state, "drained");
  assert.equal(a.busy, false);
  assert.equal(f.runtime.server.listening, false);
  assert.equal(f.runtime.engine.started, false);
  assert.equal(stopped.mock.callCount(), 1);
  assert.deepEqual(await request(), a);
});

test("control rejects noncanonical secrets, forwarding headers, missing credentials, malformed commands and cross-operation races", async t => {
  const { file, gate, request, secret, token } = fixture(t, "serving");
  const control = new UpgradeControl(file);
  t.after(() => control.close());
  const held = Promise.withResolvers(), entered = Promise.withResolvers();
  await control.start({ sample: () => status, activate: async () => {}, quiesce() { entered.resolve(); return held.promise; } });
  for (const headers of [{ authorization: "" }, { authorization: `Bearer ${token.slice(0, -1)}x` },
    { forwarded: "" }, { "x-forwarded-for": "127.0.0.1" }, { "x-forwarded-host": "host" }, { origin: "https://example.test" }]) {
    assert.equal((await request("status", undefined, headers)).code, 403);
  }
  for (const body of [{}, { ...op, timeoutMs: -1 }, { ...op, timeoutMs: 300001 }, { ...op, extra: 1 }]) {
    assert.equal((await request("drain", body)).code, 400);
  }
  assert.equal((await request("drain", op)).code, 409);
  gate("draining");
  const started = request("drain", op);
  await entered.promise;
  assert.equal((await request()).state, "draining");
  assert.equal((await request("drain", { operationId: "other" })).code, 409);
  held.reject(new Error("stop failed"));
  assert.equal((await started).code, 503);
  assert.equal((await request()).state, "failed");
  gate("serving");
  assert.equal((await request("resume", op)).code, 409);
  writeFileSync(secret, token.slice(1));
  assert.throws(() => new UpgradeControl(file));
});

test("restarting during drain remains closed and cannot certify idle or resume the interrupted process", async t => {
  const { file, gate, request } = fixture(t, "draining");
  const control = new UpgradeControl(file);
  t.after(() => control.close());
  const activate = t.mock.fn();
  await control.start({ sample: () => status, activate, quiesce: assert.fail });
  assert.equal((await request()).state, "failed");
  assert.equal((await request("drain", op)).code, 409);
  gate("serving");
  assert.equal((await request("resume", op)).code, 409);
  assert.equal(activate.mock.callCount(), 0);
  gate("invalid");
  assert.throws(() => new UpgradeControl(file));
});
