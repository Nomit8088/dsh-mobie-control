import { coordinates, taskEnvironments } from './fixtures/task-environment.mjs';
// M1-C wiring: Bridge composes the P5 resource adapter only from the synthetic test injection.
import os from "node:os";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { Bridge } from "../lib/bridge.js";
import { ALL_TASK_ACTIONS, CordisTaskHost } from "../lib/task-cordis-host.js";
import { createGitWorktreeObserver } from "../lib/task-resource-adapter.js";
import { GIT, createDsh, makeFence, makeTree } from "./task-resource-adapter.fixture.mjs";

const sha = text => createHash("sha256").update(text, "utf8").digest("hex");
const ctxOf = dsh => ({
  sessionController: dsh.sessionController,
  get(name) {
    if (name === "sessions") return dsh.sessionStore;
    if (name === "agents") return dsh.agentRegistry;
    if (name === "sessionPersistence") return dsh.sessionPersistence;
    if (name === "workspaceRegistry") return dsh.workspaceRegistry;
    return dsh.host.get(name);
  },
});

test("M1-C wiring: no injection composes nothing; a refused assembly throws", t => {
  const tree = makeTree(t, { withGit: false });
  const dsh = createDsh({ ws: tree.wt1 });
  for (const bridge of [new Bridge(ctxOf(dsh), { dataDir: join(tree.root, "d1") }), new Bridge(ctxOf(dsh), { dataDir: join(tree.root, "d2") }, { taskWrites: true })]) {
    assert.equal(bridge.composeTaskResourceClaims(() => undefined), undefined);
  }
  const bad = new Bridge(ctxOf(dsh), { dataDir: join(tree.root, "d3") }, {
    taskResources: { assembly: "synthetic-test", ledgerPath: tree.ledgerPath, machineId: "m", map: () => ({ version: 1, workspaces: {} }) },
  });
  assert.throws(() => bad.composeTaskResourceClaims(() => undefined), /only to synthetic tests/);
});

test("M1-C wiring: the composed adapter gates a CordisTaskHost through the Bridge's own DSH services", { skip: !GIT || process.platform !== "darwin" ? "requires git on macOS" : false }, async t => {
  const tree = makeTree(t);
  const dsh = createDsh({ ws: tree.wt1 });
  const fence = makeFence();
  const bridge = new Bridge(ctxOf(dsh), { dataDir: join(tree.root, "data") }, {
    taskResources: {
      assembly: "synthetic-test", ledgerPath: tree.ledgerPath, machineId: "mac-synthetic", fence: fence.fence,
      map: () => ({ version: 1, workspaces: { ws: { revision: 1, directory: tree.wt1, shared: [{ kind: "port", port: 40131 }] } } }),
      observers: [createGitWorktreeObserver({ git: GIT })],
    },
  });
  let hostRef;
  const adapter = bridge.composeTaskResourceClaims(() => hostRef);
  const state = { nowMs: 1_700_000_000_000 };
  const host = hostRef = new CordisTaskHost({
    host: dsh.host, sessionQuery: () => dsh.sessionQuery,
    taskEnvironments,
    resourceClaims: adapter.resourceClaims, dbPath: join(tree.root, "task-host.sqlite"), hostId: "h_w",
    sessionController: dsh.sessionController, sessions: () => dsh.sessionStore, agents: () => dsh.agentRegistry,
    sessionPersistence: () => dsh.sessionPersistence, workspaceRegistry: () => dsh.workspaceRegistry,
    grant: () => 3, controlPollAgeMs: () => 0, now: () => state.nowMs,
  });
  t.after(() => { host.close(); adapter.close(); });
  await host.recover();
  const actor = { platformId: "p", accountId: "a", nodeId: "n", botId: "b", spaceId: "s", threadId: "main", deviceId: "d",
    deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1 };
  const cmd = (taskId, kind, payload, revision = 1) => ({ platformId: "p", accountId: "a", nodeId: "n", botId: "b", spaceId: "s",
    hostId: "h_w", taskId, kind, commandId: taskHash([taskId, kind, payload.contextId]), revision, payloadDigest: taskHash(payload) });
  const bindPayload = { scope: actor, grantId: "g", actions: [...ALL_TASK_ACTIONS], contextId: "bind", contextDigest: sha("bind"),
    expiresAt: state.nowMs + 60_000, target: { ...coordinates, hostId: "h_w", workspaceId: "ws", grantEpoch: 3 } };
  const { sessionId } = await host.run(cmd("t", "bind", bindPayload), bindPayload, false, () => {}, actor);
  const message = (contextId, revision) => {
    const payload = { scope: actor, grantId: "g", actions: [...ALL_TASK_ACTIONS], contextId, contextDigest: sha(contextId),
      expiresAt: state.nowMs + 60_000, target: { ...coordinates, hostId: "h_w", workspaceId: "ws", sessionId, grantEpoch: 3 }, messages: [{ text: contextId }] };
    return [cmd("t", "message", payload, revision), payload];
  };
  // The Bridge-added in-process observer sees a direct owner turn in the same workspace.
  const direct = dsh.addSession("ws", "s_direct");
  direct.startDirect();
  const refused = await host.run(...message("m1", 1), false, () => {}, actor);
  assert.deepEqual([refused.phase, refused.refusal], ["cancelled", "busy"]);
  assert.equal(dsh.counts.prompts, 0);
  direct.cancel();
  const accepted = await host.run(...message("m2", 2), false, () => {}, actor);
  assert.equal(accepted.phase, "accepted");
  assert.equal(dsh.counts.prompts, 1);
  // runOf is linked to the host record: the run is visible as queued, so release is refused even with a fence.
  const [claim] = adapter.ledger.active();
  fence.descendants.set(claim.ownerRunId, "stopped");
  assert.equal(adapter.ledger.release(claim, "terminal").reason, "ownerRun");
});

test("M1-C wiring (static, built artifact): CordisTaskHost receives resourceClaims and stop closes the ledger", () => {
  const js = readFileSync(new URL("../lib/bridge.js", import.meta.url), "utf8");
  const construct = js.slice(js.indexOf("const taskResources = this.composeTaskResourceClaims"), js.indexOf("host.startLoops()"));
  assert.match(construct, /new CordisTaskHost\(\{\s*host: this.ctx,\s*sessionQuery: [^\n]+\s*\.\.\.\(taskResources \? \{ resourceClaims: taskResources\.resourceClaims \} : \{\}\)/);
  assert.match(construct, /hostRef = host;/);
  assert.match(js, /this\.cordisTaskHost = undefined;\s*this\.taskResourceAdapter\?\.close\(\);/);
  assert.match(js, /taskResources: _taskResources, \.\.\.planeTest/);
});

test("M1-H Bridge.start keeps the workbench and refuses configured writes without exclusive resources", async t => {
  const tree = makeTree(t, { withGit: false });
  const dsh = createDsh({ ws: tree.wt1 });
  const host = "100.64.0.42";
  const interfaces = t.mock.method(os, "networkInterfaces", () => ({ test: [{ internal: false, address: host }] }));
  syncBuiltinESMExports();
  t.after(() => { interfaces.mock.restore(); syncBuiltinESMExports(); });
  const listen = https.Server.prototype.listen;
  t.mock.method(https.Server.prototype, "listen", function (port, address, ready) {
    assert.equal(address, host);
    return listen.call(this, 0, "127.0.0.1", ready);
  });
  const bridge = new Bridge(ctxOf(dsh), {
    dataDir: join(tree.root, "start"), host, port: 0, adminPort: 0,
    platformId: "plat_test", platformOrigin: "https://gateway.example.invalid", platformControlEnabled: false,
    platformTaskWritesEnabled: true,
  }, { transport: { async send() { throw new Error("synthetic offline platform"); } } });
  t.mock.method(bridge, "startOwnerWithRetry", () => {});
  try {
    await bridge.start();
    assert.ok(bridge.boundBridgePort > 0);
    assert.ok(bridge.adminToken);
    assert.ok(!bridge.recentLogs.some(line => line.includes(bridge.adminToken) || line.includes('token=')));
    assert.ok(bridge.sessions);
    const status = await new Promise((resolve, reject) => {
      https.get({ host: "127.0.0.1", port: bridge.boundBridgePort, path: "/mobile/v3", rejectUnauthorized: false,
        headers: { Connection: "Upgrade", Upgrade: "websocket" } }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject);
    });
    assert.equal(status, 503, "workbench route remains mounted and requires its own platform authority");
    assert.ok(bridge.activeCordisTaskHost);
    assert.equal(bridge.taskResourceAdapter, undefined);
    assert.equal(bridge.platformPlane.createBotDshHandshake(true).taskWrites, false);
    assert.equal(bridge.activeTaskCommands, undefined);
    assert.deepEqual(bridge.activeCordisTaskHost.actions, []);
    assert.ok(bridge.recentLogs.some(line => line.includes("platformTaskWritesEnabled")));
    await assert.rejects(bridge.handleTaskRequest({ authorize() {}, taskWrites: true,
      taskLease: { payload: { purpose: "task", get requestedCaps() { assert.fail("must deny before parsing the lease"); } } } },
      { t: "req", id: "m", method: "task/message", args: {} }), { code: "permission/denied" });
    assert.deepEqual(dsh.counts, { created: 0, prompts: 0, actions: 0 });
  } finally { await bridge.stop(); }
});
