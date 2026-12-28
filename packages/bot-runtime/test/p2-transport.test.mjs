import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BOT_CAP_CLI_CONNECTORS, BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_CORE, BOT_CAP_TURN_SOURCES, DEFAULT_BOT_ACCOUNT_QUOTAS, computeBotBindingId,
} from "@dsh-mobile/protocol";
import {
  BotAppHandshakeClient, createBotRuntimeServer, generateBotEd25519KeyPair, nodeSha256Hex,
  projectUserBotDescriptor, signBotEnvelope,
} from "../lib/index.js";
import { connectWs, MODEL, scriptedModel } from "./p7-transport-fixture.mjs";
import { botKid, botTrustState } from "./trust-helper.mjs";

const id = prefix => `${prefix}_${randomBytes(16).toString("base64url")}`;
const tool = "bot_feishu_cli";
const args = ["im", "+messages-search", "--query", "fixture"];
const link = "https://example.feishu.cn/docx/fixture42";

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), "bot-p2-transport-"));
  const now = Date.now();
  const getTime = () => ({ now, lastTrustedNow: now, trusted: true });
  const gateway = generateBotEd25519KeyPair(), node = generateBotEd25519KeyPair();
  const platformId = "plat_p2_transport", platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
  const accounts = [0, 1].map(() => ({ accountId: id("acc"), registrationId: id("reg"),
    deviceId: `d_${randomBytes(16).toString("hex")}`, deviceKey: generateBotEd25519KeyPair() }));
  const peers = accounts.flatMap((account, n) => ["a", "b"].map(suffix => ({ ...account, botId: `bot_p2_${n}_${suffix}` })));
  const subject = ({ botId, accountId, registrationId, deviceId, deviceKey }) =>
    ({ nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint });
  const signed = (purpose, payload) => signBotEnvelope({ schemaVersion: 1, purpose, issuer: platformId,
    audience: { kind: "bot-node", nodeId }, kid: botKid(gateway.publicKeyB64Url),
    payload: { schemaVersion: 1, nodeId, policyRevision: 1, issuedAt: now - 1000, expiresAt: now + 3600_000, ...payload },
  }, gateway.privateKey);
  const model = scriptedModel();
  const stream = model.doStream;
  model.doStream = async options => {
    const result = await stream(options);
    model.calls.at(-1).definitions = structuredClone(options.tools ?? []);
    return result;
  };
  const spawns = [];
  const runtime = createBotRuntimeServer({
    config: { nodeId, platformId, platformOrigin, dataDir, listenHost: "127.0.0.1", listenPort: 0, models: [{ id: MODEL }] },
    nodeKeyPair: node, getTime, modelResolver: () => model,
    cli: { feishu: { bin: "/fixture/lark-cli", appId: "cli_fixture", appSecret: "fixture-secret" }, spawn(spec) {
      spawns.push(spec.args);
      const [command, action] = spec.args;
      const stdout = command !== "auth" ? link : action === "status"
        ? JSON.stringify({ identities: { user: { userName: "FixtureAccount" } } })
        : JSON.stringify({ verification_url: "https://accounts.feishu.cn/oauth/v2/authorize?user_code=ABCD",
          device_code: "device-code-fixture", expires_in: 600 });
      return { done: Promise.resolve({ code: action === "qrcode" ? 1 : 0, stdout, stderr: "", truncated: false }), kill() {} };
    } },
  });
  t.after(async () => {
    try { await runtime.stop(); } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });
  for (const { botId, accountId } of peers) {
    const operationId = id("op");
    const definition = runtime.ledger.beginPersonalOperation({ schemaVersion: 1, platformId, nodeId, botId,
      ownerAccountId: accountId, operationId, revision: 1, issuedAt: now, expiresAt: now + 60_000,
      change: { type: "upsert", displayName: botId, avatar: null } }, operationId);
    runtime.engine.loadPersonalBot(definition);
    runtime.ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: "applied", error: null,
      descriptor: projectUserBotDescriptor(definition, [MODEL], ["core"]) });
  }
  runtime.ledger.advanceTrustedClock(now, now);
  runtime.ledger.saveTrustState(botTrustState(platformId, gateway.publicKeyB64Url, now), now);
  runtime.admission.applySignedPolicy(signed("bot-policy", {
    nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved", revokedLoginSessions: [],
    bots: peers.map(({ botId }) => ({ botId, status: "enabled", definitionRevision: 1, allowedModels: [MODEL], capabilityPacks: ["core"] })),
    accountPolicies: accounts.map(({ accountId }) => ({ accountId, status: "enabled", policyRevision: 1,
      permissions: { search: false, browser: false, schedules: false, connectors: true },
      allowedModels: [MODEL], defaultModel: MODEL, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS })),
    grants: peers.map(({ botId, accountId }) => ({ botId, accountId, role: "user", status: "enabled", grantEpoch: 1 })),
    subjectEpochs: peers.map(peer => ({ ...subject(peer), devicePublicKey: peer.deviceKey.publicKeyB64Url, authEpoch,
      accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved" })),
  }));
  const { url } = await runtime.start();
  async function open(peer, sources) {
    const leaseId = id("lease");
    const coords = { platformId, platformOrigin, ...subject(peer) };
    const binding = { ...coords, schemaVersion: 1, bindingId: computeBotBindingId(coords, nodeSha256Hex),
      transport: "public-wss", socketUrl: "wss://bots.example.com/bot/v1", tlsSpkiSha256B64: null,
      nodePublicKey: node.publicKeyB64Url, nodeKeyFingerprint: node.fingerprint, definitionRevision: 1,
      grantEpoch: 1, leaseId, expiresAt: now + 3600_000 };
    const lease = signed("bot-lease", { ...subject(peer), leaseId, loginSessionId: id("ls"), authEpoch, loginAbsoluteExpiresAt: now + 86_400_000 });
    const client = new BotAppHandshakeClient({ binding, lease, deviceKeyPair: peer.deviceKey, time: getTime });
    const ws = connectWs(url);
    t.after(() => ws.close());
    await ws.waitOpen();
    const accepted = await ws.handshake(client, [BOT_CAP_CORE, BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_CLI_CONNECTORS, ...(sources ? [BOT_CAP_TURN_SOURCES] : [])]);
    assert.equal(accepted.t, "bot/accepted", JSON.stringify(accepted));
    assert.equal(Boolean(accepted.context.turnSources), sources);
    assert.deepEqual(accepted.context.cliConnectors, { feishu: true });
    return ws;
  }
  return { open, peers, spawns, model };
}

async function cli(ws, action, fields = {}) {
  const result = await ws.rpc("bot/cli/connection", { action, ...(action === "status" ? {} : { connector: "feishu" }), ...fields });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

async function accessRpc(ws, args) {
  const result = await ws.rpc("bot/connector/access", { schemaVersion: 1, ...args });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

test("T15 turnSources only controls presentation across two Bots and an unconnected account", async t => {
  const { open, peers, spawns, model } = await fixture(t);
  const a = await open(peers[0], false);
  const prevStart = await accessRpc(a, {
    action: "preview", target: { app: "feishu", instance: "default" }, expectedRevision: 1,
    change: { kind: "service", policy: { service: "im", actions: ["search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
  });
  const opStart = `op_${Buffer.alloc(16, 7).toString("base64url")}`;
  await accessRpc(a, { action: "apply", previewId: prevStart.previewId, expectedRevision: prevStart.revision, operationId: opStart });
  const { attemptId } = await cli(a, "start", { changeOperationId: opStart });
  assert.equal((await cli(a, "status", { attemptId })).state, "connected");
  const b = await open(peers[1], false);
  const listed = await accessRpc(b, { action: "list", view: "apps" });
  const fsRev = listed.items.find(i => i.target.app === "feishu")?.revision ?? 1;
  const prevBlock = await accessRpc(b, {
    action: "preview", target: { app: "feishu", instance: "default" }, expectedRevision: fsRev,
    change: { kind: "exception", service: "*", botId: peers[1].botId, blocked: true },
  });
  await accessRpc(b, { action: "apply", previewId: prevBlock.previewId, expectedRevision: prevBlock.revision, operationId: `op_${Buffer.alloc(16, 8).toString("base64url")}` });
  a.close();
  b.close();
  spawns.length = 0;
  const definitions = new Map();
  for (const sources of [false, true]) {
    for (const [index, peer] of peers.entries()) {
      const enabled = index === 0;
      const ws = await open(peer, sources);
      const { connection } = await cli(ws, "view");
      if (index >= 2) assert.equal(connection, null);
      else {
        assert.equal(connection.state, "connected");
        assert.equal(connection.enabledForBot, enabled);
      }
      const before = model.calls.length;
      // Attempt the same tool call even when absent to catch stale execution mappings.
      model.plan.push([tool, { args }]);
      const turn = await ws.rpc("bot/turn/send", { requestId: id("req"), text: "帮我查飞书消息里的 fixture" });
      assert.equal(turn.ok, true, JSON.stringify(turn));
      const terminal = await ws.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === turn.value.turnId);
      assert.equal(terminal.status, "completed", JSON.stringify(terminal));
      const calls = model.calls.slice(before).filter(call => call.kind === "stream");
      assert.ok(calls.length);
      assert.equal(calls[0].tools.includes(tool), enabled, `${peer.botId}, sources=${sources}: ${calls[0].tools}`);
      if (sources) assert.deepEqual(calls[0].definitions, definitions.get(peer.botId));
      else definitions.set(peer.botId, calls[0].definitions);
      if (enabled) assert.ok(calls.some(call => call.afterTool && JSON.stringify(call.prompt).includes(link)));
      else for (const call of calls) {
        assert.ok(!call.tools.includes(tool));
        const system = call.prompt.filter(m => m.role === "system");
        assert.doesNotMatch(JSON.stringify([system, call.definitions]), /飞书|feishu|lark-cli|FixtureAccount/i);
        assert.ok(!JSON.stringify(call.prompt).includes(link));
      }
      assert.deepEqual(spawns.splice(0), enabled ? [args] : []);
      assert.equal(terminal.sources?.some(source => source.kind === "feishu" && source.url === link) ?? false, enabled && sources);
      ws.close();
    }
  }
});
