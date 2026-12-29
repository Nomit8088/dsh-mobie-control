import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  BOT_CAP_CORE, BOT_CAP_CTEAM_CONNECTION, BOT_CAP_GITLAB_CONNECTION, BOT_CAP_SKILLS, DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode, computeBotBindingId, encodeBotFrame, parseBotServerFrame,
} from "@dsh-mobile/protocol";
import { WebSocket } from "ws";
import { BotAppConnections } from "../lib/app-connections.js";
import { createAppConnectorTools } from "../lib/capabilities/app-connections.js";
import {
  BotAppHandshakeClient, createBotRuntimeServer, generateBotEd25519KeyPair, nodeSha256Hex,
  projectUserBotDescriptor, signBotEnvelope,
} from "../lib/index.js";
import { BotLedger } from "../lib/ledger.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

const platformId = "plat_phase2_connector_fixture";
const platformOrigin = "https://platform.example.com";
const nodeId = "bn_0123456789abcdef0123456789abcdef";
const gitlabHost = "gitlab.example.test";
const cteamHost = "cteam.example.test";
const gitlabUrl = `https://${gitlabHost}/team-forge`;
const cteamUrl = `https://${cteamHost}`;
const gitlabToken = "gitlab-secret-for-fixture";
const cteamToken = "cteam-secret-for-fixture";
const userId = "engineer.one";
const version = { account: 2, node: 3, registration: 1, botGrant: 1 };
const signal = new AbortController().signal;
const key = Buffer.alloc(32, 17);
const publicIp = "93.184.215.14";
const privateIp = "10.12.0.2";
const projectAction = { action: "get_project", projectId: "group/cetus" };
const searchAction = { action: "search_work_items", query: "work" };

const openApi = {
  probeQuery: "fixture-check",
  search: {
    method: "POST", segments: ["fixtures", "search"], userId: "body",
    query: { in: "body", name: "keyword" }, limit: { in: "body", name: "count" }, items: ["rows"],
  },
  detail: {
    method: "GET", segments: ["fixtures", "detail", "{id}"], userId: "query",
    uuid: { in: "path", name: "id" }, item: ["row"],
  },
  fields: { uuid: ["uuid"], code: ["code"], title: ["title"] },
};

const makeId = prefix => `${prefix}_${b64urlEncode(randomBytes(16))}`;
const gitlabConnect = { action: "connect", baseUrl: gitlabUrl, accessToken: gitlabToken };
const cteamConnect = { action: "connect", accessToken: cteamToken, userId };
const mockItem = { uuid: "0123456789abcdef0123456789abcdef", code: "FIX-1", title: "Work item" };

function configFor(dataDir) {
  return {
    platformId, platformOrigin, nodeId, dataDir,
    gitlab: { enabled: true },
    cteam: { enabled: true, baseUrl: cteamUrl, openApi },
    intranetHostAllowlist: [{ host: cteamHost, allowedConnectors: ["cteam"] }],
  };
}

function mockReply(call) {
  if (call.host === gitlabHost && call.path === "/team-forge/api/v4/user" && call.method === "GET") {
    return { id: 1, username: "forge-user" };
  }
  if (call.host === gitlabHost && call.path === "/team-forge/api/v4/projects/group%2Fcetus" && call.method === "GET") {
    return { id: 17, name: "Cetus" };
  }
  if (call.host === cteamHost && call.path === "/fixtures/search" && call.method === "POST") {
    return { rows: [mockItem] };
  }
  return undefined;
}

async function startMock(t) {
  const calls = [];
  let held;
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const call = {
        host: req.headers.host, path: req.url, method: req.method, headers: req.headers,
        body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined,
      };
      calls.push(call);
      const reply = mockReply(call);
      if (held?.matches(call)) {
        const pending = held;
        held = undefined;
        res.once("close", pending.closed);
        pending.entered(call);
        await pending.release;
      }
      if (res.destroyed) return;
      if (reply === undefined) res.writeHead(404).end();
      else res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
    } catch {
      res.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    if (server.listening) return new Promise(resolve => server.close(resolve));
  });
  await once(server, "listening");
  const network = {
    resolve: async host => {
      assert.ok([cteamHost, gitlabHost].includes(host));
      return [{ address: host === cteamHost ? privateIp : publicIp, family: 4 }];
    },
    dial(url, opts, onResponse) {
      assert.equal(url.protocol, "https:");
      assert.equal(opts.servername, url.hostname);
      assert.equal(opts.rejectUnauthorized, true);
      opts.lookup(url.hostname, {}, (err, address, family) => {
        assert.equal(err, null);
        assert.equal(address, url.hostname === cteamHost ? privateIp : publicIp);
        assert.equal(family, 4);
      });
      return request({
        hostname: "127.0.0.1", port: server.address().port, path: url.pathname + url.search,
        method: opts.method, headers: { ...opts.headers, host: url.hostname }, signal: opts.signal,
      }, onResponse);
    },
  };
  function hold(matches) {
    assert.equal(held, undefined);
    const entered = Promise.withResolvers();
    const closed = Promise.withResolvers();
    const release = Promise.withResolvers();
    held = { matches, entered: entered.resolve, closed: closed.resolve, release: release.promise };
    t.after(release.resolve);
    return { entered: entered.promise, closed: closed.promise, release: release.resolve };
  }
  return { calls, network, hold };
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-p2-app-connections-"));
  const path = join(dir, "ledger.sqlite");
  const mock = await startMock(t);
  const config = configFor(dir);
  const accountId = makeId("acc");
  const otherAccountId = makeId("acc");
  const permissions = { connectors: true, enterpriseConnectors: true, intranetConnectors: true };
  const actor = { nodeId, accountId, botId: "bot_first", authEpoch: version, permissions: () => permissions };
  const otherBot = { ...actor, botId: "bot_second" };
  const otherAccount = { ...actor, accountId: otherAccountId, permissions: () => ({ connectors: true }) };
  let ledger;
  let service;
  function open() {
    ledger = new BotLedger(path);
    service = new BotAppConnections(config, ledger.appConnections, ledger.skills, 10, key, mock.network);
  }
  async function close() {
    await service.close();
    ledger.close();
  }
  open();
  t.after(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir, path, actor, otherBot, otherAccount, permissions, mock, config,
    get service() { return service; },
    get cleanupStore() { return ledger.appConnections; },
    async reopen() { await close(); open(); },
    stored(table, account = accountId) {
      const db = new DatabaseSync(path, { readOnly: true });
      try { return db.prepare(`SELECT revision, sealed FROM ${table} WHERE account_id = ?`).get(account); }
      finally { db.close(); }
    },
  };
}

test("GitLab connection rows are encrypted, account isolated, revision fenced, and bound to account and node epochs", { timeout: 6_000 }, async t => {
  const fx = await fixture(t);
  const { actor, otherBot, otherAccount, mock } = fx;
  const { connection } = await fx.service.gitlab(actor, { ...gitlabConnect, alias: "Team forge" });
  assert.equal(connection.botEnabled, true);
  assert.equal(connection.state, "connected");
  assert.doesNotMatch(JSON.stringify(connection), /gitlab-secret/);
  assert.equal(mock.calls[0].headers["private-token"], gitlabToken);
  assert.deepEqual(await fx.service.gitlab(otherAccount, { action: "list" }), { action: "list", connections: [] });
  const row = fx.stored("gitlab_connections");
  assert.equal(row.revision, connection.revision);
  assert.match(row.sealed, /^[\w-]+$/);
  assert.doesNotMatch(Buffer.from(row.sealed, "base64url").toString("utf8"), /gitlab-secret|Team forge|team-forge/);

  await fx.reopen();
  assert.equal(readFileSync(fx.path).includes(Buffer.from(gitlabToken)), false);
  assert.deepEqual((await fx.service.gitlab(otherBot, { action: "list" })).connections, [connection]);
  const { instanceId, revision } = connection;
  await assert.rejects(fx.service.gitlab(actor, { action: "toggle", instanceId, revision, botEnabled: false }), { code: "capability/unavailable" });
  assert.equal(fx.stored("gitlab_connections").revision, revision);
  assert.equal(fx.service.status(actor, "gitlab").status, "connected");
  assert.equal(fx.service.status(otherBot, "gitlab").status, "connected");

  for (const field of ["account", "node"]) {
    const changed = { ...otherBot, authEpoch: { ...version, [field]: version[field] + 1 } };
    const { connection: stale } = await fx.service.gitlab(changed, { action: "view", instanceId });
    assert.equal(stale.state, "reauthorize");
    assert.equal(stale.botEnabled, false);
    await assert.rejects(fx.service.useGitlab(changed, projectAction, signal), { code: "connector/not-connected" });
  }
  assert.equal(mock.calls.length, 1);
  assert.equal((await fx.service.useGitlab(otherBot, projectAction, signal)).items[0].id, 17);
  const { connection: rotated } = await fx.service.gitlab(actor, { ...gitlabConnect, accessToken: "rotated-fixture-token" });
  assert.equal(rotated.instanceId, instanceId);
  assert.equal(rotated.botEnabled, true);
  await assert.rejects(fx.service.gitlab(otherBot, { action: "disconnect", instanceId, revision }), { code: "connector/conflict" });
  assert.equal((await fx.service.gitlab(otherBot, { action: "test", instanceId })).connection.botEnabled, true);
  assert.equal(mock.calls.at(-1).headers["private-token"], "rotated-fixture-token");
  assert.notEqual(fx.stored("gitlab_connections").sealed, row.sealed);
});

test("CTeam connection, tools and calls require enterprise and approved intranet access", { timeout: 6_000 }, async t => {
  const { actor, otherBot, otherAccount, service, mock } = await fixture(t);
  const ordinary = { ...actor, permissions: () => ({ connectors: true, intranetConnectors: true }) };
  const publicOnly = { ...actor, permissions: () => ({ connectors: true, enterpriseConnectors: true }) };
  for (const action of [{ action: "view" }, { action: "test" }, cteamConnect]) {
    await assert.rejects(service.cteam(ordinary, action), { code: "capability/unavailable" });
  }
  await assert.rejects(service.cteam(publicOnly, cteamConnect), { code: "connector/target-blocked" });
  assert.equal(mock.calls.length, 0);
  const { connection } = await service.cteam(actor, cteamConnect);
  assert.equal(connection.userId, userId);
  assert.doesNotMatch(JSON.stringify(connection), /cteam-secret/);
  assert.deepEqual(mock.calls[0].body, { userId, keyword: "fixture-check", count: 1 });
  assert.equal(mock.calls[0].headers["x-devops-access-token"], cteamToken);
  assert.equal(service.status(ordinary, "cteam"), undefined);
  assert.equal(service.status(otherAccount, "cteam"), undefined);
  await assert.rejects(service.useCteam(ordinary, searchAction, signal), { code: "capability/unavailable" });
  assert.equal(mock.calls.length, 1);
  const tools = current => createAppConnectorTools({ connectors: service, actor: current, unattended: false, signal });
  assert.equal(tools(ordinary).bot_cteam_read, undefined);
  assert.equal(tools(otherAccount).bot_cteam_read, undefined);
  assert.equal(tools(otherBot).bot_cteam_read.id, "bot_cteam_read");
  await assert.rejects(service.cteam(actor, { action: "toggle", revision: connection.revision, botEnabled: false }), { code: "capability/unavailable" });
  assert.equal(tools(actor).bot_cteam_read.id, "bot_cteam_read");
  const result = await service.useCteam(otherBot, searchAction, signal);
  assert.equal(result.items[0].code, mockItem.code);
});

test("legacy encrypted GitLab, CTeam and Obsidian grants migrate once without replaying old permissions", async t => {
  const fx = await fixture(t);
  const { actor, otherBot } = fx;
  const scope = JSON.stringify([platformId, platformOrigin, nodeId]);
  const legacy = { token: gitlabToken, accountEpoch: version.account, nodeEpoch: version.node,
    intranet: false, disabledBots: [actor.botId], botGenerations: { [actor.botId]: "legacy" }, generation: "previous" };
  const records = {
    gitlab: [{ ...legacy, instanceId: "a".repeat(32), baseUrl: gitlabUrl, alias: null }],
    cteam: { ...legacy, baseUrl: cteamUrl, userId },
    obsidian: { ...legacy, remoteUrl: "https://example.test/vault.git", branch: "main", notesSubdir: null, skillsSubdir: null, writePolicy: "always_ask" },
  };
  for (const [kind, value] of Object.entries(records)) fx.cleanupStore.write(kind, actor.accountId, scope, key, 0, value);
  const service = new BotAppConnections({ ...fx.config, obsidian: { enabled: true } }, fx.cleanupStore, {}, 10, key, fx.mock.network);
  t.after(() => service.close());
  for (const kind of Object.keys(records)) {
    assert.throws(() => fx.cleanupStore.read(kind, actor.accountId, scope, Buffer.alloc(32)), { code: "connector/not-connected" });
    assert.equal(fx.stored(`${kind}_connections`).revision, 1);
    const instanceId = records.gitlab[0].instanceId;
    const view = async actor => (await service[kind](actor, { action: "view", instanceId })).connection;
    assert.equal((await view(actor)).botEnabled, true);
    assert.equal((await view(otherBot)).botEnabled, true);
    assert.equal((await view(otherBot)).revision, 2);
    await assert.rejects(service[kind](actor, { action: "toggle", instanceId, revision: 2, botEnabled: true }), { code: "capability/unavailable" });
    const { value, revision } = fx.cleanupStore.read(kind, actor.accountId, scope, key);
    assert.equal(revision, 2);
    const item = Array.isArray(value) ? value[0] : value;
    assert.equal(item.token, gitlabToken);
    assert.equal(item.disabledBots, undefined);
    assert.equal(item.botGenerations, undefined);
    assert.notEqual(item.generation, "previous");
    if (kind === "obsidian") assert.equal(item.writePolicy, "always_ask");
  }
  assert.deepEqual(fx.mock.calls, []);
});

test("disconnect fences an in-flight GitLab result and clears the account credential", { timeout: 6_000 }, async t => {
  const fx = await fixture(t);
  const { actor, otherBot, service, mock } = fx;
  const { connection } = await service.gitlab(actor, gitlabConnect);
  const pending = mock.hold(call => call.path.includes("/projects/"));
  const reading = assert.rejects(service.useGitlab(otherBot, projectAction, signal), { code: "connector/conflict" });
  await pending.entered;
  const { instanceId, revision } = connection;
  assert.deepEqual(await service.gitlab(actor, { action: "disconnect", instanceId, revision }), { action: "disconnect", connection: null });
  pending.release();
  await reading;
  assert.equal(fx.stored("gitlab_connections").sealed, null);
  assert.equal(fx.stored("gitlab_connections").revision, revision + 1);
  await assert.rejects(service.useGitlab(otherBot, projectAction, signal), { code: "connector/not-connected" });
});

test("enterprise and account revocations cancel only affected requests and erase their credentials", { timeout: 6_000 }, async t => {
  const fx = await fixture(t);
  const { actor, otherBot, service, mock, permissions } = fx;
  await service.gitlab(actor, gitlabConnect);
  const { connection } = await service.cteam(actor, cteamConnect);
  const row = fx.stored("cteam_connections");
  assert.match(row.sealed, /^[\w-]+$/);
  assert.doesNotMatch(Buffer.from(row.sealed, "base64url").toString(), /cteam-secret|engineer.one/);
  const first = mock.hold(call => call.body?.keyword === "work");
  const using = assert.rejects(service.useCteam(otherBot, searchAction, signal), { code: "permission/denied" });
  await first.entered;
  const second = mock.hold(call => call.body?.keyword === openApi.probeQuery);
  const testing = assert.rejects(service.cteam(actor, { action: "test" }), { code: "permission/denied" });
  await second.entered;
  permissions.enterpriseConnectors = false;
  await service.revoke(actor.accountId, "enterprise");
  await Promise.all([using, testing, first.closed, second.closed]);
  first.release();
  second.release();
  const revoked = fx.stored("cteam_connections");
  assert.equal(revoked.sealed, null);
  assert.equal(revoked.revision, connection.revision + 1);
  assert.equal(service.status(actor, "cteam"), undefined);
  assert.equal((await service.useGitlab(actor, projectAction, signal)).items[0].id, 17);
  permissions.enterpriseConnectors = true;
  assert.equal((await service.cteam(actor, { action: "view" })).connection, null);
  await assert.rejects(service.useCteam(otherBot, searchAction, signal), { code: "connector/not-connected" });

  const gitlab = mock.hold(call => call.host === gitlabHost && call.path.includes("/projects/"));
  const gitlabRead = assert.rejects(service.useGitlab(otherBot, projectAction, signal), { code: "permission/denied" });
  await gitlab.entered;
  permissions.connectors = false;
  await service.revoke(actor.accountId, "all");
  await Promise.all([gitlabRead, gitlab.closed]);
  gitlab.release();
  assert.equal(fx.stored("gitlab_connections").sealed, null);
  assert.equal(service.status(actor, "gitlab"), undefined);
  await assert.rejects(service.gitlab(actor, { action: "list" }), { code: "capability/unavailable" });
});

async function connectClient(t, url, appClient,
  caps = [BOT_CAP_CORE, BOT_CAP_GITLAB_CONNECTION, BOT_CAP_CTEAM_CONNECTION, BOT_CAP_SKILLS]) {
  const ws = new WebSocket(url);
  t.after(() => { ws.terminate(); });
  await once(ws, "open");
  function exchange(frame, match) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error(`No matching WebSocket reply to ${frame.t}`)), 4_000);
      const onClose = () => finish(new Error("WebSocket closed before the reply"));
      function onMessage(raw) {
        try {
          const response = parseBotServerFrame(raw.toString("utf8"));
          if (response && match(response)) finish(undefined, response);
        } catch (error) {
          finish(error);
        }
      }
      function finish(error, reply) {
        clearTimeout(timeout);
        ws.off("message", onMessage);
        ws.off("close", onClose);
        if (error) reject(error);
        else resolve(reply);
      }
      ws.on("message", onMessage);
      ws.once("close", onClose);
      ws.send(encodeBotFrame(frame), error => { if (error) finish(error); });
    });
  }
  const offer = appClient.createOffer(caps);
  const challenge = await exchange(offer, frame => ["bot/challenge", "bot/rejected"].includes(frame.t));
  assert.equal(challenge.t, "bot/challenge", JSON.stringify(challenge));
  const hello = appClient.respondToChallenge(challenge);
  assert.equal(hello.ok, true, JSON.stringify(hello));
  const accepted = await exchange(hello.hello, frame => ["bot/accepted", "bot/rejected"].includes(frame.t));
  assert.equal(accepted.t, "bot/accepted", JSON.stringify(accepted));
  let sequence = 0;
  return {
    context: accepted.context,
    rpc(method, args) {
      const id = `connector_${++sequence}`;
      return exchange({ t: "req", id, method, args }, frame => frame.t === "res" && frame.id === id);
    },
  };
}

async function startRuntime(t, network) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-p2-connector-ws-"));
  const now = Date.now();
  const expiresAt = now + 60_000;
  const accountId = makeId("acc");
  const botId = "bot_connector_fixture";
  const registrationId = makeId("reg");
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const gateway = generateBotEd25519KeyPair();
  const device = generateBotEd25519KeyPair();
  const node = generateBotEd25519KeyPair();
  const deviceKeyFingerprint = device.fingerprint;
  const model = "mock/connector-test";
  const identity = { nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint };
  const time = () => ({ now, lastTrustedNow: now, trusted: true });
  const runtime = createBotRuntimeServer({
    config: { ...configFor(dir), listenHost: "127.0.0.1", listenPort: 0, models: [{ id: model }], systemPrompt: "Test" },
    nodeKeyPair: node, getTime: time, connectorEncryptionKey: key, connectorNetwork: network,
    modelResolver: () => assert.fail("A language model is not needed for connection RPC"),
  });
  t.after(async () => {
    await runtime.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const command = {
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId: makeId("op"), revision: 1, issuedAt: now, expiresAt,
    change: { type: "upsert", displayName: "Connector test", avatar: null },
  };
  const personalBot = runtime.ledger.beginPersonalOperation(command, "fixture");
  runtime.engine.loadPersonalBot(personalBot);
  runtime.ledger.finishPersonalOperation({
    operationId: command.operationId, botId, revision: 1, status: "applied", error: null,
    descriptor: projectUserBotDescriptor(personalBot, [model], ["core"]),
  });
  runtime.ledger.advanceTrustedClock(now, now);
  runtime.ledger.saveTrustState(botTrustState(platformId, gateway.publicKeyB64Url, now), now);
  const sign = (purpose, payload) => signBotEnvelope({
    schemaVersion: 1, purpose, issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gateway.publicKeyB64Url), payload,
  }, gateway.privateKey);
  let policyRevision = 0;
  function apply(enterpriseConnectors) {
    policyRevision++;
    return runtime.admission.applySignedPolicy(sign("bot-policy", {
      schemaVersion: 1, nodeId, policyRevision, nodeEpoch: version.node, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: now - 1_000, expiresAt,
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: [model], capabilityPacks: ["core"] }],
      accountPolicies: [{
        accountId, status: "enabled",
        permissions: { search: false, browser: false, schedules: false, connectors: true, enterpriseConnectors, intranetConnectors: true },
        allowedModels: [model], defaultModel: model, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision,
      }],
      grants: [{ botId, accountId, role: "user", status: "enabled", grantEpoch: version.botGrant }],
      subjectEpochs: [{
        ...identity, devicePublicKey: device.publicKeyB64Url, authEpoch: version,
        accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved",
      }],
      revokedLoginSessions: [],
    }));
  }
  function makeClient() {
    const leaseId = makeId("lease");
    const binding = {
      schemaVersion: 1, ...identity, platformId, platformOrigin, leaseId, expiresAt,
      bindingId: computeBotBindingId({ ...identity, platformId, platformOrigin }, nodeSha256Hex),
      transport: "public-wss", socketUrl: "wss://bot.example.com/bot/v1", tlsSpkiSha256B64: null,
      nodePublicKey: node.publicKeyB64Url, nodeKeyFingerprint: node.fingerprint,
      definitionRevision: 1, grantEpoch: version.botGrant,
    };
    const lease = sign("bot-lease", {
      schemaVersion: 1, ...identity, leaseId, policyRevision, authEpoch: version,
      loginSessionId: makeId("ls"), issuedAt: now - 1_000, expiresAt, loginAbsoluteExpiresAt: expiresAt,
    });
    return new BotAppHandshakeClient({ binding, lease, deviceKeyPair: device, time });
  }
  return { runtime, apply, makeClient };
}

test("queued connector cleanup survives opening the ledger again and fences stale grants", async t => {
  const fx = await fixture(t);
  await fx.service.cteam(fx.actor, cteamConnect);
  fx.cleanupStore.queueCleanup(fx.actor.accountId, "enterprise");
  await fx.reopen();
  // Even if the caller has permission again, the old credential remains retired.
  assert.equal(fx.service.status(fx.actor, "cteam"), undefined);
  await assert.rejects(fx.service.cteam(fx.actor, { action: "view" }), { code: "capability/unavailable" });
  await fx.service.drainCleanups();
  assert.deepEqual(fx.cleanupStore.pendingCleanups(), []);
  assert.equal(fx.stored("cteam_connections").sealed, null);
  assert.equal((await fx.service.cteam(fx.actor, { action: "view" })).connection, null);
});

test("WebSocket negotiates CTeam only for enterprise grants and rejects a live RPC after revocation", { timeout: 10_000 }, async t => {
  const mock = await startMock(t);
  const { runtime, apply, makeClient } = await startRuntime(t, mock.network);
  apply(false);
  const { url } = await runtime.start();
  const cteamMethod = "bot/cteam/connection";
  const gitlabMethod = "bot/gitlab/connection";
  const ordinary = await connectClient(t, url, makeClient());
  runtime.ledger.skills.upsert(ordinary.context.accountId, {
    source: "manual", slug: "enterprise-task", name: "Enterprise task", description: "Enterprise instructions",
    requiredConnectors: ["cteam"], tags: [], content: "# Enterprise task\nInspect an authorized work item.",
  });
  assert.deepEqual((await ordinary.rpc("bot/skill/list", {})).value.skills, []);
  assert.ok(ordinary.context.negotiatedCaps.includes(BOT_CAP_GITLAB_CONNECTION));
  assert.ok(!ordinary.context.negotiatedCaps.includes(BOT_CAP_CTEAM_CONNECTION));
  assert.equal(ordinary.context.cteamConnection, undefined);
  assert.equal((await ordinary.rpc(cteamMethod, { action: "view" })).error.code, "capability/unavailable");
  assert.equal((await ordinary.rpc(cteamMethod, cteamConnect)).error.code, "capability/unavailable");
  assert.deepEqual((await ordinary.rpc(gitlabMethod, { action: "list" })).value.connections, []);
  assert.equal(mock.calls.length, 0);

  apply(true);
  assert.equal((await ordinary.rpc(cteamMethod, { action: "view" })).error.code, "capability/unavailable");
  const enterprise = await connectClient(t, url, makeClient());
  assert.ok(enterprise.context.negotiatedCaps.includes(BOT_CAP_CTEAM_CONNECTION));
  assert.equal(enterprise.context.cteamConnection, true);
  const connected = await enterprise.rpc(cteamMethod, cteamConnect);
  assert.equal(connected.ok, true, JSON.stringify(connected));
  assert.equal(connected.value.connection.userId, userId);
  assert.doesNotMatch(JSON.stringify(connected), /cteam-secret/);
  const toggle = await enterprise.rpc(cteamMethod, { action: "toggle", revision: connected.value.connection.revision, botEnabled: false });
  assert.equal(toggle.error.code, "capability/unavailable");
  assert.deepEqual((await enterprise.rpc(cteamMethod, { action: "view" })).value.connection, connected.value.connection);
  assert.deepEqual((await enterprise.rpc("bot/skill/list", {})).value.skills.map(skill => skill.slug), ["enterprise-task"]);
  const legacy = await connectClient(t, url, makeClient(), [BOT_CAP_CORE, BOT_CAP_SKILLS]);
  assert.equal(legacy.context.cteamConnection, undefined);
  assert.deepEqual((await legacy.rpc("bot/skill/list", {})).value.skills, []);

  const held = mock.hold(call => call.host === cteamHost);
  const testing = enterprise.rpc(cteamMethod, { action: "test" });
  await held.entered;
  const diff = apply(false);
  assert.deepEqual(diff.enterpriseConnectorsDisabledAccounts, [enterprise.context.accountId]);
  assert.deepEqual(runtime.ledger.appConnections.pendingCleanups(enterprise.context.accountId).map(row => row.target), ["enterprise"]);
  const cancelled = await testing;
  assert.equal(cancelled.error.code, "capability/unavailable");
  await held.closed;
  held.release();
  const later = await connectClient(t, url, makeClient());
  assert.ok(!later.context.negotiatedCaps.includes(BOT_CAP_CTEAM_CONNECTION));
  assert.equal(later.context.skills.privateCount, 0);
  assert.equal((await later.rpc(cteamMethod, { action: "view" })).error.code, "capability/unavailable");
  assert.equal(mock.calls.length, 2);
});
