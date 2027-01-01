// P456 WSS fixture, derived from the U5 task-send harness: synthetic Gateway policy, synthetic host callbacks,
// loopback listener and temp ledger only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { removeEngineFixtureDir } from "./engine-fixture-cleanup.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import {
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  botMainThreadId,
  computeBotBindingId,
  encodeBotFrame,
  parseBotServerFrame,
} from "@dsh-mobile/protocol";
import {
  BotAdmissionController,
  BotAppHandshakeClient,
  BotLedger,
  BotSandboxFs,
  BotWssServer,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  projectUserBotDescriptor,
  signBotEnvelope,
} from "../lib/index.js";
import { BotDshDispatch } from "../lib/dsh-dispatch.js";
import { ALL_DSH_TASK_ACTIONS, dshTaskActions, validateBotRuntimeConfig } from "../lib/config.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

export function connectWs(url) {
  const ws = new WebSocket(url);
  const queue = [];
  const waiters = [];
  let closed = false;
  ws.on("message", raw => {
    const frame = parseBotServerFrame(raw.toString("utf8"));
    const idx = waiters.findIndex(w => w.predicate(frame));
    if (idx !== -1) {
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(frame);
    } else {
      queue.push(frame);
    }
  });
  ws.on("close", () => {
    closed = true;
    for (const w of waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error("ws closed"));
    }
  });
  const open = new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  let seq = 0;
  return {
    ws,
    waitOpen: () => open,
    send: frame => ws.send(encodeBotFrame(frame)),
    waitForFrame(predicate, timeoutMs = 5_000) {
      const idx = queue.findIndex(predicate);
      if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
      if (closed) return Promise.reject(new Error("ws already closed"));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("frame timeout")), timeoutMs);
        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    async handshake(appClient, caps) {
      this.send(appClient.createOffer(caps));
      const ch = await this.waitForFrame(f => f.t === "bot/challenge" || f.t === "bot/rejected");
      if (ch.t === "bot/rejected") return ch;
      const resp = appClient.respondToChallenge(ch);
      assert.equal(resp.ok, true);
      this.send(resp.hello);
      return this.waitForFrame(f => f.t === "bot/accepted" || f.t === "bot/rejected");
    },
    async rpc(method, args = {}) {
      const id = `r_${++seq}`;
      this.send({ t: "req", id, method, args });
      return this.waitForFrame(f => f.t === "res" && f.id === id);
    },
    close() { if (!closed) ws.terminate(); },
  };
}

export async function createTaskServerFixture(t, { taskWrites = false, taskBindRefusalEnabled = false, taskQueue = false, personalQueue, callHandler, lookupHandler, discoveredItems, executionTargets = false, coordPublisher, browser = false, installDispatch, identity = {}, secondHost = false } = {}) {
  // Node runs after hooks in registration order. Release SQLite handles before removing their directory.
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const dir = mkdtempSync(join(tmpdir(), "bot-p456-rpc-"));
  cleanup.defer(() => removeEngineFixtureDir(dir));
  let now = Date.now();
  // Separate nodes may share one synthetic Gateway and phone. Bind each lease to its own node and Bot.
  const gatewayKey = identity.gatewayKey ?? generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = identity.deviceKey ?? generateBotEd25519KeyPair();

  const platformId = "plat_u5";
  const platformOrigin = "https://platform.example.com";
  const nodeId = identity.nodeId ?? "bn_0123456789abcdef0123456789abcdef";
  const botId = identity.botId ?? "bot_u5";
  const accountId = identity.accountId ?? `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = identity.registrationId ?? `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = identity.loginSessionId ?? `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const hostId = "h_0123456789abcdef0123456789abcdef";
  const secondHostId = `h_${'b'.repeat(32)}`;
  const spaceId = `space_${randomBytes(16).toString("hex")}`;
  const threadId = botMainThreadId(botId, accountId);

  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, now).keyset;
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
  const bindingId = computeBotBindingId(
    { platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint },
    nodeSha256Hex,
  );
  const binding = {
    schemaVersion: 1, platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId,
    deviceKeyFingerprint: deviceKey.fingerprint, bindingId, transport: "public-wss",
    socketUrl: "wss://bots.example.com/bot/v1", tlsSpkiSha256B64: null,
    nodePublicKey: nodeKey.publicKeyB64Url, nodeKeyFingerprint: nodeKey.fingerprint,
    definitionRevision: 1, grantEpoch: 1, leaseId, expiresAt: now + 3_600_000,
  };
  const signedLease = signBotEnvelope({
    schemaVersion: 1, purpose: "bot-lease", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, botId, accountId, registrationId, deviceId, leaseId, loginSessionId,
      deviceKeyFingerprint: deviceKey.fingerprint, authEpoch, policyRevision: 1,
      issuedAt: now - 1_000, expiresAt: now + 3_600_000, loginAbsoluteExpiresAt: now + 86_400_000,
    },
  }, gatewayKey.privateKey);

  let dshEnabled = true;
  let browserAllowed = browser;
  const capabilityPacks = browser ? ['core', 'browser'] : ['core'];
  let grantEpoch = 5;
  let policyRev = 1;
  const buildPolicy = () => signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, policyRevision: policyRev++, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: now - 1_000, expiresAt: now + 3_600_000,
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks }],
      accountPolicies: [{
        accountId, status: "enabled",
        permissions: { search: false, browser: browserAllowed, schedules: false, connectors: false, dshDispatch: dshEnabled },
        allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
        ...(dshEnabled ? {
          dshHosts: [{
            hostId, displayName: "Dev Mac", displayAlias: null, tailnetEndpoint: "wss://dev.ts.net:3780/mobile/bot-v1",
            tlsSpkiSha256B64: "A".repeat(43), grantEpoch,
          }, ...(secondHost ? [{ hostId: secondHostId, displayName: "Windows", displayAlias: null,
            tailnetEndpoint: "wss://windows.ts.net:3780/mobile/bot-v1", tlsSpkiSha256B64: Buffer.alloc(32, 1).toString('base64url'), grantEpoch }] : [])],
        } : {}),
      }],
      grants: [{ botId, accountId, role: "user", status: "enabled", grantEpoch: 1 }],
      subjectEpochs: [{
        nodeId, botId, accountId, registrationId, deviceId,
        devicePublicKey: deviceKey.publicKeyB64Url, deviceKeyFingerprint: deviceKey.fingerprint,
        authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved",
      }],
      revokedLoginSessions: [],
    },
  }, gatewayKey.privateKey);

  let currentPolicy = buildPolicy();
  const config = validateBotRuntimeConfig({
    nodeId, platformId, platformOrigin, dataDir: dir, listenPort: 0,
    models: [{ id: "mock/a", inputModalities: ["text"] }],
    bots: [{ botId, displayName: "U5 Bot", ownerAccountId: accountId }],
    ...(browser && { browser: { enabled: true }, privateChat: { accountIds: [accountId], records: true, approval: true } }),
    dshDispatch: { enabled: true, taskWrites, ...(personalQueue !== undefined ? { personalQueue } : {}), ...(taskQueue ? { taskQueue: true } : {}), ...(executionTargets ? { executionTargets } : {}) },
    skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] },
  });

  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  cleanup.defer(() => ledger.close());
  const seedCmd = {
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1,
    issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "U5 Bot", avatar: null },
  };
  const botDef = ledger.beginPersonalOperation(seedCmd, "fixture");
  ledger.finishPersonalOperation({
    operationId: seedCmd.operationId, botId, revision: 1, status: "applied",
    descriptor: projectUserBotDescriptor(botDef, ["mock/a"], capabilityPacks), error: null,
  });
  ledger.setDshDispatchEnabled(botId, accountId, true);
  if (browser) ledger.setGrantStatus(botId, accountId, 'enabled', authEpoch.botGrant);

  const admission = new BotAdmissionController({
    config, nodeKeyPair: nodeKey, ledger,
    getNodeCapabilities: () => ({ webSearch: false, webRead: false, browser, schedules: false, googleConnector: false, dshDispatch: true }),
    getTime: () => ({ now, trusted: true, lastTrustedNow: now }),
    getKeyset: () => keyset,
    getSignedPolicy: () => currentPolicy,
    managedSkillsEnabled: true, taskBindRefusalEnabled,
    getSkillContext: () => ({ maxPrivateSkills: 5, publicCount: 0, privateCount: 0 }),
  });

  const texts = new Map();
  const engine = { readTaskText: (_s, id) => texts.get(id) ?? null };

  const defaultCandidate = {
    hostId, projectId: "demo", versionFamily: "default", workspaceId: "ws_1",
    title: "Demo WS", registered: true, archived: false, online: true,
    environmentRevision: 0, catalogRevision: 0, grantEpoch, policyRevision: 1, switchRevision: 1,
    enforceableActions: taskWrites ? [...ALL_DSH_TASK_ACTIONS] : [],
    skillIds: [], connectorRevisions: {}, expiresAt: now + 300_000,
  };
  let candidates = discoveredItems ?? [defaultCandidate];

  const fakeSync = { getTrustedTime: () => ({ now, trusted: true, lastTrustedNow: now }) };
  const dshDispatch = new BotDshDispatch({
    admission, ledger, nodeKeyPair: nodeKey,
    dial: async () => { throw new Error("unexpected raw dial"); },
    issueLease: async () => { throw new Error("unexpected v1 lease"); },
    taskSync: () => fakeSync,
    taskWrites,
    taskActions: dshTaskActions(config),
  });
  // Override discoverTasks to supply controlled candidates with live switchRevision & grantEpoch.
  dshDispatch.discoverTasks = async (session, _scope, filter, authorize) => {
    authorize();
    const rev = ledger.getDshDispatchSettings(session.botId, session.accountId).revision;
    return candidates
      .filter(c => (!filter.workspaceId || c.workspaceId === filter.workspaceId) && (!filter.sessionId || c.sessionId === filter.sessionId))
      .map(c => ({ ...c, grantEpoch, switchRevision: rev }));
  };

  const sandbox = browser ? new BotSandboxFs(dir) : undefined;
  const dispatchConfig = installDispatch?.({ config, admission, ledger, dshDispatch, engine, cleanup, now, accountId, getServer: () => server });
  const server = new BotWssServer({
    admission, engine, ledger, sandbox: sandbox ?? {}, host: "127.0.0.1", port: 0, now: () => now,
    ...(dispatchConfig && { dispatchConfig, privateChat: config.privateChat }),
    coordPublisher,
    dshDispatch,
    dshTaskWrites: taskWrites,
    dshTaskQueue: taskQueue,
    ...(taskWrites ? {
      createTaskCall: ({ scope, authorize, signal }) => async (command, payload, statusOnly) => {
        authorize();
        signal.throwIfAborted();
        return callHandler({ command, payload, statusOnly, scope, signal });
      },
      createTaskLookup: ({ session, scope, authorize, signal }) => async (command, requestId) => {
        authorize();
        signal.throwIfAborted();
        return lookupHandler({ command, requestId, session, scope, signal, grantEpoch: dshDispatch.grantEpochForHost(session, command.hostId) });
      },
    } : {}),
  });
  cleanup.defer(() => dshDispatch.close());
  cleanup.defer(() => server.close());
  const { url } = await server.listen();
  const scope = {
    platformId, nodeId, accountId, botId, threadId, spaceId, deviceId,
    deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
  };
  const rememberMessage = (id, text) => {
    texts.set(id, text);
    ledger.rememberTaskInput(scope, id, text);
  };
  return {
    url, now, binding, signedLease, deviceKey, threadId, spaceId, scope, hostId, ledger, dshDispatch, server,
    identity: { gatewayKey, deviceKey, accountId, registrationId, loginSessionId }, secondHostId,
    advanceServerTime(ms) { now += ms; },
    async revokeSecondHost() {
      secondHost = false;
      currentPolicy = buildPolicy();
      await server.enforcePolicyNow();
    },
    rememberMessage, engine, config, cleanup, sandbox, capabilityPacks, dispatchConfig,
    async revokeBrowser() {
      browserAllowed = false;
      currentPolicy = buildPolicy();
      await server.enforcePolicyNow();
    },
    setCandidates(next) { candidates = next; },
    revokeDsh() {
      dshEnabled = false;
      currentPolicy = buildPolicy();
      dshDispatch.enforcePolicy();
    },
    toggleOff() {
      ledger.setDshDispatchEnabled(botId, accountId, false);
      dshDispatch.enforcePolicy();
    },
  };
}

export function appClientFor(f) {
  return new BotAppHandshakeClient({
    binding: f.binding,
    lease: f.signedLease,
    deviceKeyPair: f.deviceKey,
    time: () => ({ now: f.now, trusted: true, lastTrustedNow: f.now }),
  });
}
