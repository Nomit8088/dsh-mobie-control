import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { WebSocket } from "ws";
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_GROUPS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_MULTI_USER_GROUPS,
  BOT_CAP_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_THREADS,
  BOT_SHARED_GROUP_ANCHOR,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  botMainThreadId,
  computeBotBindingId,
  encodeBotFrame,
  parseBotContextV1,
  parseBotServerFrame,
  parseBotTaskContextReadResponse,
  parseBotTaskEventsResponse,
  parseBotTaskGetResponse,
  parseBotTaskListResponse,
} from "@dsh-mobile/protocol";
import { TaskJournal } from "@dsh-mobile/protocol/task-journal";
import {
  BotAdmissionController,
  BotAppHandshakeClient,
  BotLedger,
  BotWssServer,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  projectUserBotDescriptor,
  signBotEnvelope,
} from "../lib/index.js";
import { BotDshDispatch } from "../lib/dsh-dispatch.js";
import { ALL_DSH_TASK_ACTIONS, dshTaskActions, validateBotRuntimeConfig } from "../lib/config.js";
import { TaskCommands } from "../lib/task-command.js";
import { TaskService } from "../lib/task-service.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

const ALL_VIEW_CAPS = [
  BOT_CAP_CORE,
  BOT_CAP_THREADS,
  BOT_CAP_SKILLS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_VIEW,
];

const ALL_TASK_CAPS = [...ALL_VIEW_CAPS, BOT_CAP_TASKS_EXECUTE];

function connectWs(url) {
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

function createDirectServiceFixture(t, { maxEventsPerTask = 500 } = {}) {
  const scope = {
    platformId: "plat_p4a",
    nodeId: "bn_0123456789abcdef0123456789abcdef",
    accountId: "acc_owner1",
    botId: "bot_p4a",
    spaceId: "space_dev1",
    threadId: "main:bot_p4a:acc_owner1",
    deviceId: "d_0123456789abcdef0123456789abcdef",
    deviceEpoch: 1,
    accountEpoch: 1,
    nodeEpoch: 1,
    botGrantEpoch: 1,
  };
  const hostA = {
    hostId: "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    projectId: "proj_a",
    workspaceId: "ws_a",
    versionFamily: "4.5.x",
    sessionId: "sess_a1",
    title: "Host A Session",
    registered: true,
    archived: false,
    online: true,
    environmentRevision: 1,
    catalogRevision: 1,
    grantEpoch: 5,
    policyRevision: 1,
    switchRevision: 1,
    enforceableActions: ["inspect", "writeCode", "test"],
    connectorRevisions: {},
    skillIds: [],
  };
  const hostB = {
    hostId: "h_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    projectId: "proj_b",
    workspaceId: "ws_b",
    versionFamily: "4.5.x",
    sessionId: "sess_b1",
    title: "Host B Session",
    registered: true,
    archived: false,
    online: true,
    environmentRevision: 1,
    catalogRevision: 1,
    grantEpoch: 3,
    policyRevision: 1,
    switchRevision: 1,
    enforceableActions: ["inspect", "writeCode"],
    connectorRevisions: {},
    skillIds: [],
  };
  const hosts = new Map([
    [hostA.hostId, { hostName: "Mac Studio A", grantEpoch: 5, online: true }],
    [hostB.hostId, { hostName: "Linux Box B", grantEpoch: 3, online: true }],
  ]);
  const directory = [hostA, hostB];
  const messages = new Map();
  const clock = { time: 100_000, allowed: true, discoverCalls: 0, discoverError: null };
  const put = (messageId, text, extra = {}) => {
    messages.set(messageId, {
      messageId,
      threadId: scope.threadId,
      spaceId: scope.spaceId,
      sourceRevision: 1,
      source: "human",
      text,
      ...extra,
    });
  };
  put("m1", "只分析，不要改动代码。", { deniedActions: ["writeCode"] });
  put("m2", "继续检查编译日志。");

  const sources = {
    assertAccess() { if (!clock.allowed) throw new Error("revoked"); },
    async readMessage(id) { return messages.get(id) ?? null; },
    matchesSnapshot(items, target) {
      return items.every(m => isDeepStrictEqual(m, messages.get(m.messageId)))
        && directory.some(c => isDeepStrictEqual(c, target));
    },
    async discover(filter) {
      clock.discoverCalls++;
      if (clock.discoverError) throw clock.discoverError;
      return directory.filter(c =>
        (!filter.hostId || c.hostId === filter.hostId)
        && (!filter.workspaceId || c.workspaceId === filter.workspaceId)
        && (!filter.sessionId || c.sessionId === filter.sessionId));
    },
  };

  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const service = new TaskService({ db, now: () => clock.time, maxEventsPerTask });
  const journal = new TaskJournal(db);
  const rawCommands = new TaskCommands(journal, service);
  const commands = {
    send: (taskId, call) => rawCommands.send(scope, taskId, sources, call),
    status: (ref, lookup) => rawCommands.status(scope, ref, sources, lookup),
  };

  const viewCtx = ({ tasksViewSupported = true, canExecute = true } = {}) => ({
    tasksViewSupported,
    canExecute,
    resolveHost: id => hosts.get(id) ?? null,
  });

  const rpc = (method, args, { actor = scope, view = viewCtx() } = {}) =>
    service.handle(actor, `bot/task/${method}`, args, sources, view);

  let opCounter = 0;
  const nextOp = prefix => `${prefix}_${++opCounter}`;

  const prepareTask = async ({ hostId = hostA.hostId, messageIds = ["m1"], actions = ["inspect"], actor = scope } = {}) => {
    const resolved = await rpc("resolve", { hostId, messageIds }, { actor });
    const routeId = resolved.routes[0].routeId;
    const built = await rpc("context/build", { operationId: nextOp("bld"), routeId, messageIds }, { actor });
    const prepared = await rpc("prepare", {
      operationId: nextOp("prep"), routeId, contextId: built.contextId, actions,
    }, { actor });
    return { routeId, contextId: built.contextId, ...prepared };
  };

  const confirmTask = async (prepared, decision = "allow", actor = scope) => rpc("confirm", {
    operationId: nextOp("conf"),
    taskId: prepared.taskId,
    previewId: prepared.previewId,
    digest: prepared.digest,
    decision,
  }, { actor });

  return {
    db, service, journal, commands, scope, hostA, hostB, hosts, directory, messages, clock, sources,
    put, viewCtx, rpc, prepareTask, confirmTask, nextOp,
  };
}

async function createWssFixture(t, { taskWrites = false, dbPath, includeSharedGroup = false, callHandler, lookupHandler } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bot-p4a-views-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledgerPath = dbPath ?? join(dir, "ledger.sqlite");
  const clock = { now: Date.now() };
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();
  const otherDeviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_p4a";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_p4a";
  const otherBotId = "bot_p4a_other";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const otherAccountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const otherRegistrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const otherDeviceId = "d_fedcba9876543210fedcba9876543210";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const otherLeaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const groupLeaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const hostA = "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const hostB = "h_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const spaceId = `space_${randomBytes(16).toString("hex")}`;
  const otherSpaceId = `space_${randomBytes(16).toString("hex")}`;
  const threadId = botMainThreadId(botId, accountId);
  const otherThreadId = botMainThreadId(otherBotId, otherAccountId);

  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, clock.now).keyset;
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };

  const makeIdentity = ({ accId, regId, devId, devKey, lId, targetBotId = botId, groupScope }) => {
    const bId = computeBotBindingId(
      {
        platformId, platformOrigin, nodeId, botId: targetBotId, accountId: accId,
        registrationId: regId, deviceId: devId, deviceKeyFingerprint: devKey.fingerprint,
        ...(groupScope ? { groupScope } : {}),
      },
      nodeSha256Hex,
    );
    const binding = {
      schemaVersion: 1, platformId, platformOrigin, nodeId, botId: targetBotId, accountId: accId,
      registrationId: regId, deviceId: devId, deviceKeyFingerprint: devKey.fingerprint,
      bindingId: bId, transport: "public-wss", socketUrl: "wss://bots.example.com/bot/v1",
      tlsSpkiSha256B64: null, nodePublicKey: nodeKey.publicKeyB64Url,
      nodeKeyFingerprint: nodeKey.fingerprint, definitionRevision: 1, grantEpoch: 1,
      leaseId: lId, expiresAt: clock.now + 3_600_000,
      ...(groupScope ? { groupScope } : {}),
    };
    const signedLease = signBotEnvelope({
      schemaVersion: 1, purpose: "bot-lease", issuer: platformId, audience: { kind: "bot-node", nodeId },
      kid: botKid(gatewayKey.publicKeyB64Url),
      payload: {
        schemaVersion: 1, nodeId, botId: targetBotId, accountId: accId, registrationId: regId,
        deviceId: devId, leaseId: lId, loginSessionId, deviceKeyFingerprint: devKey.fingerprint,
        authEpoch, policyRevision: 1, issuedAt: clock.now - 1_000,
        expiresAt: clock.now + 3_600_000, loginAbsoluteExpiresAt: clock.now + 86_400_000,
        ...(groupScope ? { groupScope } : {}),
      },
    }, gatewayKey.privateKey);
    return { binding, signedLease, deviceKey: devKey };
  };

  const primary = makeIdentity({ accId: accountId, regId: registrationId, devId: deviceId, devKey: deviceKey, lId: leaseId });
  const otherAccount = makeIdentity({ accId: otherAccountId, regId: otherRegistrationId, devId: otherDeviceId, devKey: otherDeviceKey, lId: otherLeaseId, targetBotId: otherBotId });
  const sharedGroupId = `grp_${b64urlEncode(randomBytes(16))}`;
  const sharedGroupScope = { groupId: sharedGroupId, groupEpoch: 1, memberEpoch: 1 };
  const groupSession = makeIdentity({
    accId: accountId, regId: registrationId, devId: deviceId, devKey: deviceKey,
    lId: groupLeaseId, targetBotId: BOT_SHARED_GROUP_ANCHOR, groupScope: sharedGroupScope,
  });

  let hostAGrant = 5;
  let hostBGrant = 3;
  let policyRev = 1;
  const buildPolicy = () => signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, policyRevision: policyRev++, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: clock.now - 1_000, expiresAt: clock.now + 3_600_000,
      bots: [
        { botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] },
        { botId: otherBotId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] },
      ],
      accountPolicies: [
        {
          accountId, status: "enabled",
          permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true, multiUserGroups: true },
          allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
          dshHosts: [
            ...(hostAGrant !== null ? [{
              hostId: hostA, displayName: "Dev Mac A", displayAlias: "Alias Mac A",
              tailnetEndpoint: "wss://host-a.ts.net:3780/mobile/bot-v1",
              tlsSpkiSha256B64: "A".repeat(43), grantEpoch: hostAGrant,
            }] : []),
            ...(hostBGrant !== null ? [{
              hostId: hostB, displayName: "Build Box B", displayAlias: null,
              tailnetEndpoint: "wss://host-b.ts.net:3780/mobile/bot-v1",
              tlsSpkiSha256B64: "B".repeat(42) + "A", grantEpoch: hostBGrant,
            }] : []),
          ],
        },
        {
          accountId: otherAccountId, status: "enabled",
          permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
          allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
          dshHosts: [{
            hostId: hostA, displayName: "Dev Mac A", displayAlias: null,
            tailnetEndpoint: "wss://host-a.ts.net:3780/mobile/bot-v1",
            tlsSpkiSha256B64: "A".repeat(43), grantEpoch: hostAGrant ?? 5,
          }],
        },
      ],
      grants: [
        { botId, accountId, role: "user", status: "enabled", grantEpoch: 1 },
        { botId: otherBotId, accountId: otherAccountId, role: "user", status: "enabled", grantEpoch: 1 },
      ],
      subjectEpochs: [
        {
          nodeId, botId, accountId, registrationId, deviceId,
          devicePublicKey: deviceKey.publicKeyB64Url, deviceKeyFingerprint: deviceKey.fingerprint,
          authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved",
        },
        {
          nodeId, botId: BOT_SHARED_GROUP_ANCHOR, accountId, registrationId, deviceId,
          devicePublicKey: deviceKey.publicKeyB64Url, deviceKeyFingerprint: deviceKey.fingerprint,
          authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved",
        },
        {
          nodeId, botId: otherBotId, accountId: otherAccountId, registrationId: otherRegistrationId, deviceId: otherDeviceId,
          devicePublicKey: otherDeviceKey.publicKeyB64Url, deviceKeyFingerprint: otherDeviceKey.fingerprint,
          authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved",
        },
      ],
      revokedLoginSessions: [],
      ...(includeSharedGroup ? {
        sharedGroups: [{
          groupId: sharedGroupId, ownerAccountId: accountId, title: "Shared Group",
          groupEpoch: 1, membershipRevision: 1,
          members: [{ accountId, role: "owner", displayName: "Owner", accountEpoch: 1, memberEpoch: 1 }],
          botIds: [botId],
        }],
        sharedGroupsExpiresAt: clock.now + 20_000,
      } : {}),
    },
  }, gatewayKey.privateKey);

  let currentPolicy = buildPolicy();
  const config = validateBotRuntimeConfig({
    nodeId, platformId, platformOrigin, dataDir: dir, listenPort: 0,
    models: [{ id: "mock/a", inputModalities: ["text"] }],
    bots: [
      { botId, displayName: "P4A Bot", ownerAccountId: accountId },
      { botId: otherBotId, displayName: "Other Bot", ownerAccountId: otherAccountId },
    ],
    dshDispatch: { enabled: true, taskWrites },
    skills: {
      managedSpaces: [
        { spaceId, accountId, botId, resources: [] },
        { spaceId: otherSpaceId, accountId: otherAccountId, botId: otherBotId, resources: [] },
      ],
    },
  });

  const ledger = new BotLedger(ledgerPath, { now: () => clock.now });
  t.after(() => ledger.close());
  for (const [bId, ownerAcc, name] of [[botId, accountId, "P4A Bot"], [otherBotId, otherAccountId, "Other Bot"]]) {
    if (!ledger.getPersonalBotDefinition(bId)) {
      const seedCmd = {
        schemaVersion: 1, platformId, nodeId, botId: bId, ownerAccountId: ownerAcc,
        operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1,
        issuedAt: clock.now, expiresAt: clock.now + 60_000,
        change: { type: "upsert", displayName: name, avatar: null },
      };
      const botDef = ledger.beginPersonalOperation(seedCmd, "fixture");
      ledger.finishPersonalOperation({
        operationId: seedCmd.operationId, botId: bId, revision: 1, status: "applied",
        descriptor: projectUserBotDescriptor(botDef, ["mock/a"], ["core"]), error: null,
      });
    }
  }
  ledger.setDshDispatchEnabled(botId, accountId, true);
  ledger.setDshDispatchEnabled(otherBotId, otherAccountId, true);
  const secondThread = ledger.threads.createThread(botId, accountId, "Second Thread", undefined, clock.now);

  const admission = new BotAdmissionController({
    config, nodeKeyPair: nodeKey, ledger,
    getNodeCapabilities: () => ({ webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, dshDispatch: true, multiUserGroups: true }),
    getTime: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }),
    getKeyset: () => keyset,
    getSignedPolicy: () => currentPolicy,
    managedSkillsEnabled: true,
    getSkillContext: () => ({ maxPrivateSkills: 5, publicCount: 0, privateCount: 0 }),
  });

  const texts = new Map();
  const engine = {
    readTaskText: (actorScope, id) => texts.get(`${actorScope.accountId}:${actorScope.threadId}:${id}`) ?? null,
  };

  const counters = { discover: 0, createCall: 0, createLookup: 0 };
  let discoverError = null;
  let candidates = [
    {
      hostId: hostA, projectId: "demo", versionFamily: "default", workspaceId: "ws_a", sessionId: "sess_a1",
      title: "Host A WS", registered: true, archived: false, online: true, running: false,
      environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: 1,
      enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [], connectorRevisions: {}, expiresAt: clock.now + 300_000,
    },
    {
      hostId: hostB, projectId: "demo", versionFamily: "default", workspaceId: "ws_b", sessionId: "sess_b1",
      title: "Host B WS", registered: true, archived: false, online: true, running: false,
      environmentRevision: 0, catalogRevision: 0, grantEpoch: 3, policyRevision: 1, switchRevision: 1,
      enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [], connectorRevisions: {}, expiresAt: clock.now + 300_000,
    },
  ];

  const fakeSync = { getTrustedTime: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }) };
  const dshDispatch = new BotDshDispatch({
    admission, ledger, nodeKeyPair: nodeKey,
    dial: async () => { throw new Error("unexpected raw dial"); },
    issueLease: async () => { throw new Error("unexpected v1 lease"); },
    taskSync: () => fakeSync,
    taskWrites,
    taskActions: dshTaskActions(config),
  });
  dshDispatch.discoverTasks = async (session, _scope, filter, authorize) => {
    counters.discover++;
    authorize();
    if (discoverError) throw discoverError;
    const rev = ledger.getDshDispatchSettings(session.botId, session.accountId).revision;
    return candidates
      .filter(c => {
        if (c.hostId === hostA && hostAGrant === null) return false;
        if (c.hostId === hostB && hostBGrant === null) return false;
        if (filter.hostId && c.hostId !== filter.hostId) return false;
        if (filter.workspaceId && c.workspaceId !== filter.workspaceId) return false;
        if (filter.sessionId && c.sessionId !== filter.sessionId) return false;
        return true;
      })
      .map(c => ({
        ...c,
        grantEpoch: c.hostId === hostA ? hostAGrant : hostBGrant,
        switchRevision: rev,
      }));
  };

  const server = new BotWssServer({
    admission, engine, ledger, sandbox: {}, host: "127.0.0.1", port: 0, now: () => clock.now,
    dshDispatch,
    dshTaskWrites: taskWrites,
    ...(taskWrites ? {
      createTaskCall: ({ scope, authorize, signal }) => {
        counters.createCall++;
        return async (command, payload, statusOnly) => {
          authorize();
          signal.throwIfAborted();
          return callHandler({ command, payload, statusOnly, scope, signal });
        };
      },
      createTaskLookup: ({ session, scope, authorize, signal }) => {
        counters.createLookup++;
        return async (command, requestId) => {
          authorize();
          signal.throwIfAborted();
          return lookupHandler({ command, requestId, session, scope, signal });
        };
      },
    } : {}),
  });
  const { url } = await server.listen();
  t.after(async () => { dshDispatch.close(); await server.close(); });

  const scopeFor = ({ accId = accountId, thId = threadId, spId = spaceId, devId = deviceId } = {}) => ({
    platformId, nodeId, accountId: accId, botId, threadId: thId, spaceId: spId, deviceId: devId,
    deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
  });

  const rememberMessage = (id, text, opts = {}) => {
    const s = scopeFor(opts);
    texts.set(`${s.accountId}:${s.threadId}:${id}`, text);
    ledger.rememberTaskInput(s, id, text);
  };

  const clientFor = identity => new BotAppHandshakeClient({
    binding: identity.binding,
    lease: identity.signedLease,
    deviceKeyPair: identity.deviceKey,
    time: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }),
  });

  return {
    url, dir, ledgerPath, clock, ledger, dshDispatch, server, counters,
    platformId, nodeId, botId, accountId, otherAccountId, spaceId, otherSpaceId,
    threadId, secondThreadId: secondThread.threadId, otherThreadId,
    hostA, hostB, primary, otherAccount, groupSession,
    scopeFor, rememberMessage, clientFor, texts,
    setDiscoverError(err) { discoverError = err; },
    setCandidates(next) { candidates = next; },
    setHostAGrant(next) {
      hostAGrant = next;
      currentPolicy = buildPolicy();
      dshDispatch.enforcePolicy();
    },
    setHostBGrant(next) {
      hostBGrant = next;
      currentPolicy = buildPolicy();
      dshDispatch.enforcePolicy();
    },
  };
}

test("P4-A handshake: BOT_CAP_TASKS_VIEW and tasksView=true negotiate when taskWrites=false while BOT_CAP_TASKS_EXECUTE stays withheld", async t => {
  const f = await createWssFixture(t, { taskWrites: false });
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();

  const acc = await ws.handshake(f.clientFor(f.primary), ALL_TASK_CAPS);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.ok(parseBotContextV1(acc.context), "BotContextV1 must validate strictly");
  assert.equal(acc.context.tasks, true);
  assert.equal(acc.context.tasksView, true);
  assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASKS_VIEW), true);
  assert.equal(acc.context.tasksExecute, undefined);
  assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE), false);

  // bot/task/list works read-only with ZERO discover/call/lookup invocations.
  const listRes = await ws.rpc("bot/task/list", { threadId: f.threadId });
  assert.equal(listRes.ok, true, JSON.stringify(listRes));
  assert.ok(parseBotTaskListResponse(listRes.value));
  assert.deepEqual(listRes.value.items, []);

  // bot/task/status and bot/task/send remain strictly gated on taskWrites=true + BOT_CAP_TASKS_EXECUTE.
  const statusRes = await ws.rpc("bot/task/status", {
    threadId: f.threadId, taskId: "task_1", commandId: "a".repeat(64), requestId: `task_${"b".repeat(64)}`,
  });
  assert.equal(statusRes.ok, false);
  assert.equal(statusRes.error.code, "capability/unavailable");

  const sendRes = await ws.rpc("bot/task/send", { threadId: f.threadId, taskId: "task_1" });
  assert.equal(sendRes.ok, false);
  assert.equal(sendRes.error.code, "capability/unavailable");

  assert.equal(f.counters.discover, 0);
  assert.equal(f.counters.createCall, 0);
  assert.equal(f.counters.createLookup, 0);
});

test("P4-A capability gate: client omitting BOT_CAP_TASKS_VIEW gets capability/unavailable on view RPCs while P3 context/read without taskId still works", async t => {
  const f = await createWssFixture(t, { taskWrites: true });
  f.rememberMessage("m1", "Inspect the repo");

  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();

  // Omit BOT_CAP_TASKS_VIEW (P3 client offer).
  const p3Caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS, BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS];
  const acc = await ws.handshake(f.clientFor(f.primary), p3Caps);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.equal(acc.context.tasks, true);
  assert.equal(acc.context.tasksView, undefined);
  assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASKS_VIEW), false);

  // Create a real context + task via P3 RPCs.
  const resv = await ws.rpc("bot/task/resolve", { threadId: f.threadId, hostId: f.hostA, messageIds: ["m1"] });
  assert.equal(resv.ok, true);
  const routeId = resv.value.routes[0].routeId;
  const built = await ws.rpc("bot/task/context/build", { threadId: f.threadId, operationId: "b1", routeId, messageIds: ["m1"] });
  assert.equal(built.ok, true);
  const prep = await ws.rpc("bot/task/prepare", {
    threadId: f.threadId, operationId: "p1", routeId, contextId: built.value.contextId, actions: ["inspect"],
  });
  assert.equal(prep.ok, true);

  // P3 context/read WITHOUT taskId still works.
  const p3Read = await ws.rpc("bot/task/context/read", { threadId: f.threadId, contextId: built.value.contextId });
  assert.equal(p3Read.ok, true, JSON.stringify(p3Read));
  assert.equal(p3Read.value.items.length, 1);

  // All P4-A task view RPCs and taskId-scoped context/read must fail with capability/unavailable.
  for (const [method, args] of [
    ["bot/task/list", { threadId: f.threadId }],
    ["bot/task/get", { threadId: f.threadId, taskId: prep.value.taskId }],
    ["bot/task/events", { threadId: f.threadId, taskId: prep.value.taskId, afterSeq: 0 }],
    ["bot/task/context/read", { threadId: f.threadId, contextId: built.value.contextId, taskId: prep.value.taskId }],
  ]) {
    const res = await ws.rpc(method, args);
    assert.equal(res.ok, false, `${method} should fail without BOT_CAP_TASKS_VIEW`);
    assert.equal(res.error.code, "capability/unavailable", `${method} expected capability/unavailable`);
  }
});

test("P4-A projection accuracy: bot/task/get & list distinguish confirming, denied, authorized (write_disabled), verifying (in_flight_check / receipt_unknown / accepted / missing_coordinates), queued, running, completed, failed, cancelled, review_required, detached, expired and leak no internals", async t => {
  const f = createDirectServiceFixture(t);

  // 1) Confirming
  const tConfirming = await f.prepareTask({ hostId: f.hostA.hostId });
  f.clock.time += 100;
  let detail = await f.rpc("get", { taskId: tConfirming.taskId });
  assert.ok(parseBotTaskGetResponse(detail));
  assert.equal(detail.task.state, "confirming");
  assert.equal(detail.task.recordState, "confirming");
  assert.equal(detail.task.needsVerification, false);
  assert.equal(detail.task.canExecute, false);
  assert.equal(detail.task.canReconcileStatus, false);
  assert.deepEqual(detail.task.deniedActions, ["writeCode"]);
  assert.equal(detail.task.target.hostName, "Mac Studio A");
  assert.deepEqual(detail.commands, []);
  assert.deepEqual(detail.pendingHints, []);
  assert.deepEqual(detail.files, []);

  // 2) Denied
  await f.confirmTask(tConfirming, "deny");
  f.clock.time += 100;
  detail = await f.rpc("get", { taskId: tConfirming.taskId });
  assert.ok(parseBotTaskGetResponse(detail));
  assert.equal(detail.task.state, "denied");
  assert.equal(detail.task.recordState, "denied");
  assert.equal(detail.task.needsVerification, false);

  // 3) Authorized + write_disabled when canExecute=false
  const tAuth = await f.prepareTask({ hostId: f.hostA.hostId });
  await f.confirmTask(tAuth, "allow");
  f.clock.time += 100;
  const authReadOnly = await f.rpc("get", { taskId: tAuth.taskId }, { view: f.viewCtx({ canExecute: false }) });
  assert.ok(parseBotTaskGetResponse(authReadOnly));
  assert.equal(authReadOnly.task.state, "authorized");
  assert.equal(authReadOnly.task.needsVerification, false);
  assert.equal(authReadOnly.task.verificationReason, "write_disabled");
  assert.equal(authReadOnly.task.canExecute, false);
  assert.equal(authReadOnly.task.canReconcileStatus, false);

  const authExec = await f.rpc("get", { taskId: tAuth.taskId }, { view: f.viewCtx({ canExecute: true }) });
  assert.equal(authExec.task.state, "authorized");
  assert.equal(authExec.task.verificationReason, undefined);
  assert.equal(authExec.task.canExecute, true);
  assert.equal(authExec.task.canReconcileStatus, false);

  // 4) Verifying: in_flight_check while firstCall is active, then receipt_unknown on throw, then accepted -> queued -> running -> completed
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const inflightSend = f.commands.send(tAuth.taskId, async () => {
    entered.resolve();
    await resume.promise;
    throw new Error("network drop");
  });
  await entered.promise;

  // Mid-flight inspection: must project verifying + in_flight_check with ZERO discover calls.
  const discoverBefore = f.clock.discoverCalls;
  const inFlightView = await f.rpc("get", { taskId: tAuth.taskId });
  assert.equal(f.clock.discoverCalls, discoverBefore);
  assert.ok(parseBotTaskGetResponse(inFlightView));
  assert.equal(inFlightView.task.state, "verifying");
  assert.equal(inFlightView.task.needsVerification, true);
  assert.equal(inFlightView.task.verificationReason, "in_flight_check");
  assert.equal(inFlightView.commands.length, 1);
  assert.equal(inFlightView.commands[0].phase, "unknown");
  assert.equal(inFlightView.commands[0].needsVerification, true);
  assert.equal(inFlightView.commands[0].verificationReason, "in_flight_check");

  resume.resolve();
  await assert.rejects(inflightSend, { code: "dsh/result-unknown" });

  // After drop: firstCall released, receipt still unknown -> verifying + receipt_unknown
  const unknownView = await f.rpc("get", { taskId: tAuth.taskId });
  assert.ok(parseBotTaskGetResponse(unknownView));
  assert.equal(unknownView.task.state, "verifying");
  assert.equal(unknownView.task.needsVerification, true);
  assert.equal(unknownView.task.verificationReason, "receipt_unknown");
  assert.equal(unknownView.task.canReconcileStatus, true);

  const cmd = unknownView.commands[0];
  const ref = { taskId: tAuth.taskId, commandId: cmd.commandId, requestId: cmd.requestId };

  // Reconcile to accepted -> still verifying + receipt_unknown!
  await f.commands.status(ref, async () => ({ requestId: ref.requestId, phase: "accepted", sessionId: f.hostA.sessionId }));
  const acceptedView = await f.rpc("get", { taskId: tAuth.taskId });
  assert.ok(parseBotTaskGetResponse(acceptedView));
  assert.equal(acceptedView.task.state, "verifying");
  assert.equal(acceptedView.task.needsVerification, true);
  assert.equal(acceptedView.task.verificationReason, "receipt_unknown");
  assert.equal(acceptedView.commands[0].phase, "accepted");
  assert.equal(acceptedView.commands[0].needsVerification, true);

  // Reconcile to queued -> queued
  await f.commands.status(ref, async () => ({ requestId: ref.requestId, phase: "queued", sessionId: f.hostA.sessionId, sourceSeq: 1 }));
  const queuedView = await f.rpc("get", { taskId: tAuth.taskId });
  assert.ok(parseBotTaskGetResponse(queuedView));
  assert.equal(queuedView.task.state, "queued");
  assert.equal(queuedView.task.needsVerification, false);

  // Reconcile to running -> running
  await f.commands.status(ref, async () => ({
    requestId: ref.requestId, phase: "running", sessionId: f.hostA.sessionId, turnId: "t1", sourceSeq: 2,
  }));
  const runningView = await f.rpc("get", { taskId: tAuth.taskId });
  assert.ok(parseBotTaskGetResponse(runningView));
  assert.equal(runningView.task.state, "running");
  assert.equal(runningView.task.needsVerification, false);

  // Reconcile to completed -> completed
  await f.commands.status(ref, async () => ({
    requestId: ref.requestId, phase: "completed", sessionId: f.hostA.sessionId, turnId: "t1", sourceSeq: 5,
  }));
  const completedView = await f.rpc("get", { taskId: tAuth.taskId });
  assert.ok(parseBotTaskGetResponse(completedView));
  assert.equal(completedView.task.state, "completed");
  assert.equal(completedView.task.needsVerification, false);
  assert.equal(completedView.task.canExecute, false);
  assert.equal(completedView.task.canReconcileStatus, false);
  assert.equal(completedView.commands[0].turnId, "t1");
  assert.equal(completedView.commands[0].sourceSeq, 5);

  // Ensure internal fields NEVER leak onto wire payloads.
  const serialized = JSON.stringify(completedView);
  assert.equal(serialized.includes("progressDigest"), false);
  assert.equal(serialized.includes("grantId"), false);
  assert.equal(serialized.includes("previewId"), false);
  assert.equal(serialized.includes("payloadDigest"), false);

  // 5) Review-required via supersedes message, then detached
  f.put("m3", "纠正之前的要求。", { supersedes: "m1" });
  const msgRes = await f.rpc("message", {
    operationId: f.nextOp("msg"),
    taskId: tAuth.taskId,
    expectedRevision: completedView.task.revision,
    messageIds: ["m3"],
  });
  assert.equal(msgRes.state, "review-required");
  const reviewView = await f.rpc("get", { taskId: tAuth.taskId });
  assert.ok(parseBotTaskGetResponse(reviewView));
  assert.equal(reviewView.task.state, "review_required");
  assert.equal(reviewView.task.recordState, "review-required");
  assert.equal(reviewView.task.needsVerification, true);
  assert.equal(reviewView.task.verificationReason, "context_review_required");

  // Detach -> detached
  await f.rpc("detach", { operationId: f.nextOp("det"), taskId: tAuth.taskId, expectedRevision: reviewView.task.revision });
  const detachedView = await f.rpc("get", { taskId: tAuth.taskId });
  assert.ok(parseBotTaskGetResponse(detachedView));
  assert.equal(detachedView.task.state, "detached");
  assert.equal(detachedView.task.needsVerification, false);

  // 6) Failed task on Host B
  const tFail = await f.prepareTask({ hostId: f.hostB.hostId });
  await f.confirmTask(tFail, "allow");
  await f.commands.send(tFail.taskId, async command => {
    const reqId = f.journal.status(command).requestId;
    return { requestId: reqId, phase: "failed", sessionId: f.hostB.sessionId, turnId: "t_fail", sourceSeq: 3 };
  });
  const failedView = await f.rpc("get", { taskId: tFail.taskId });
  assert.ok(parseBotTaskGetResponse(failedView));
  assert.equal(failedView.task.state, "failed");
  assert.equal(failedView.task.needsVerification, false);

  // 7) Missing binding proof -> verifying + missing_coordinates
  const unboundHost = { ...f.hostB, workspaceId: "ws_unbound" };
  delete unboundHost.sessionId;
  f.directory.push(unboundHost);
  const resvUnbound = await f.rpc("resolve", { hostId: f.hostB.hostId, workspaceId: "ws_unbound", messageIds: ["m1"] });
  const routeUnbound = resvUnbound.routes[0].routeId;
  const builtUnbound = await f.rpc("context/build", { operationId: f.nextOp("bu"), routeId: routeUnbound, messageIds: ["m1"] });
  const prepUnbound = await f.rpc("prepare", {
    operationId: f.nextOp("pu"), routeId: routeUnbound, contextId: builtUnbound.contextId, actions: ["inspect"],
  });
  await f.confirmTask(prepUnbound, "allow");
  // Record bind receipt via status after interrupted first call, then delete proof to simulate missing_coordinates.
  await assert.rejects(f.commands.send(prepUnbound.taskId, async () => { throw new Error("lost"); }), { code: "dsh/result-unknown" });
  const bindCmd = (await f.rpc("get", { taskId: prepUnbound.taskId })).commands[0];
  await f.commands.status(
    { taskId: prepUnbound.taskId, commandId: bindCmd.commandId, requestId: bindCmd.requestId },
    async () => ({ requestId: bindCmd.requestId, phase: "bound", sessionId: "sess_new_1" }),
  );
  // Before proof deletion -> binding state.
  let bindView = await f.rpc("get", { taskId: prepUnbound.taskId });
  assert.equal(bindView.task.state, "binding");
  assert.equal(bindView.task.needsVerification, false);
  // Remove binding proof -> fails closed to verifying + missing_coordinates.
  f.db.prepare("DELETE FROM task_binding_proofs WHERE command_id=?").run(bindCmd.commandId);
  bindView = await f.rpc("get", { taskId: prepUnbound.taskId });
  assert.ok(parseBotTaskGetResponse(bindView));
  assert.equal(bindView.task.state, "verifying");
  assert.equal(bindView.task.needsVerification, true);
  assert.equal(bindView.task.verificationReason, "missing_coordinates");
});

test("P4-A events: monotonic seq, incremental afterSeq catchup, compaction pruning + resetRequired, byte-budget hasMore, and legacy P3 task synthesis without DB mutation", async t => {
  const f = createDirectServiceFixture(t, { maxEventsPerTask: 3 });

  const prep = await f.prepareTask({ hostId: f.hostA.hostId });
  f.clock.time += 10;
  await f.confirmTask(prep, "allow");
  f.clock.time += 10;
  await f.commands.send(prep.taskId, async command => ({
    requestId: f.journal.status(command).requestId,
    phase: "accepted",
    sessionId: f.hostA.sessionId,
  }));
  // Events so far:
  // 1: task_prepared, 2: task_confirmed, 3: command_recorded, 4: command_receipt(accepted), 5: verification_required
  // With maxEventsPerTask = 3, seq 1 and 2 are pruned; retained are [3, 4, 5].
  const discoverBefore = f.clock.discoverCalls;
  const rows = f.db.prepare("SELECT seq FROM task_events WHERE task_id=? ORDER BY seq ASC").all(prep.taskId);
  assert.deepEqual(rows.map(r => r.seq), [3, 4, 5]);

  // afterSeq=0 is a fresh/post-reset window read -> returns retained window [3, 4, 5] with resetRequired=false!
  const freshFrom0 = await f.rpc("events", { taskId: prep.taskId, afterSeq: 0 });
  assert.ok(parseBotTaskEventsResponse(freshFrom0));
  assert.equal(freshFrom0.resetRequired, false);
  assert.deepEqual(freshFrom0.events.map(e => e.seq), [3, 4, 5]);
  assert.equal(freshFrom0.nextSeq, 5);
  assert.equal(freshFrom0.hasMore, false);

  // afterSeq=1 is non-zero and behind retention (1 < firstRetainedSeq - 1 = 2) => resetRequired=true
  const behind1 = await f.rpc("events", { taskId: prep.taskId, afterSeq: 1 });
  assert.equal(behind1.resetRequired, true);
  assert.deepEqual(behind1.events, []);
  assert.equal(behind1.nextSeq, 5);

  // afterSeq=2 is exact boundary (firstRetainedSeq - 1 === 2) => returns [3, 4] with limit=2, hasMore=true
  const page1 = await f.rpc("events", { taskId: prep.taskId, afterSeq: 2, limit: 2 });
  assert.ok(parseBotTaskEventsResponse(page1));
  assert.equal(page1.resetRequired, false);
  assert.deepEqual(page1.events.map(e => e.seq), [3, 4]);
  assert.equal(page1.nextSeq, 4);
  assert.equal(page1.hasMore, true);

  // Incremental catchup from nextSeq=4 => returns [5], hasMore=false
  const page2 = await f.rpc("events", { taskId: prep.taskId, afterSeq: page1.nextSeq, limit: 2 });
  assert.ok(parseBotTaskEventsResponse(page2));
  assert.equal(page2.resetRequired, false);
  assert.deepEqual(page2.events.map(e => e.seq), [5]);
  assert.equal(page2.nextSeq, 5);
  assert.equal(page2.hasMore, false);

  // Already caught up (afterSeq=5) => empty, resetRequired=false
  const caughtUp = await f.rpc("events", { taskId: prep.taskId, afterSeq: 5 });
  assert.equal(caughtUp.resetRequired, false);
  assert.deepEqual(caughtUp.events, []);
  assert.equal(caughtUp.nextSeq, 5);

  // Ahead of lastSeq (afterSeq=6) => resetRequired=true
  const ahead = await f.rpc("events", { taskId: prep.taskId, afterSeq: 6 });
  assert.equal(ahead.resetRequired, true);
  assert.deepEqual(ahead.events, []);
  assert.equal(ahead.nextSeq, 5);
  assert.equal(f.clock.discoverCalls, discoverBefore, "events RPC must NEVER call discover");

  // Complete the command -> seq advances monotonically to 6 (never resets after pruning!)
  const cmd = (await f.rpc("get", { taskId: prep.taskId })).commands[0];
  await f.commands.status(
    { taskId: prep.taskId, commandId: cmd.commandId, requestId: cmd.requestId },
    async () => ({ requestId: cmd.requestId, phase: "completed", sessionId: f.hostA.sessionId, turnId: "t1", sourceSeq: 9 }),
  );
  const afterComplete = await f.rpc("events", { taskId: prep.taskId, afterSeq: 5 });
  assert.equal(afterComplete.resetRequired, false);
  assert.deepEqual(afterComplete.events.map(e => e.seq), [6]);
  assert.equal(afterComplete.events[0].kind, "command_receipt");
  assert.equal(afterComplete.events[0].phase, "completed");

  // Legacy P3 task with 0 rows in task_events: read synthesizes seq=1 WITHOUT mutating DB; later write appends seq=2 cleanly.
  const legacyPrep = await f.prepareTask({ hostId: f.hostB.hostId });
  f.db.prepare("DELETE FROM task_events WHERE task_id=?").run(legacyPrep.taskId);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM task_events WHERE task_id=?").get(legacyPrep.taskId).n, 0);

  const legacyRead = await f.rpc("events", { taskId: legacyPrep.taskId, afterSeq: 0 });
  assert.ok(parseBotTaskEventsResponse(legacyRead));
  assert.equal(legacyRead.resetRequired, false);
  assert.equal(legacyRead.events.length, 1);
  assert.equal(legacyRead.events[0].seq, 1);
  assert.equal(legacyRead.events[0].kind, "task_prepared");
  assert.equal(legacyRead.nextSeq, 1);
  // Still 0 rows in DB after read!
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM task_events WHERE task_id=?").get(legacyPrep.taskId).n, 0);

  // Now confirm the legacy task -> baseline seeded at seq=1, task_confirmed recorded at seq=2!
  await f.confirmTask(legacyPrep, "allow");
  const legacyDelta = await f.rpc("events", { taskId: legacyPrep.taskId, afterSeq: 1 });
  assert.ok(parseBotTaskEventsResponse(legacyDelta));
  assert.equal(legacyDelta.resetRequired, false);
  assert.deepEqual(legacyDelta.events.map(e => [e.seq, e.kind]), [[2, "task_confirmed"]]);

  // Byte-budget pagination on bot/task/events (<= 224 KiB per response with hasMore=true).
  const fBig = createDirectServiceFixture(t, { maxEventsPerTask: 100 });
  const bigTask = await fBig.prepareTask({ hostId: fBig.hostA.hostId });
  const ownerRow = fBig.db.prepare("SELECT owner FROM task_records WHERE kind='task' AND id=?").get(bigTask.taskId);
  fBig.db.prepare("DELETE FROM task_events WHERE task_id=?").run(bigTask.taskId);
  const bigSummary = "\u000b".repeat(512); // JSON-escaped to 3,072 bytes while length <= 512
  for (let seq = 1; seq <= 50; seq++) {
    const item = {
      taskId: bigTask.taskId,
      seq,
      kind: "command_receipt",
      source: "dsh",
      revision: 1,
      recordedAt: 100_000 + seq,
      summary: bigSummary,
      commandId: `${"c".repeat(250)}${String(seq).padStart(6, "0")}`,
      requestId: `${"r".repeat(250)}${String(seq).padStart(6, "0")}`,
      phase: "running",
      sessionId: "s".repeat(256),
      turnId: "t".repeat(256),
      sourceSeq: seq,
      contextId: "x".repeat(256),
      contextRevision: 1,
      state: "running",
    };
    fBig.db.prepare("INSERT INTO task_events(owner, task_id, seq, kind, data) VALUES(?,?,?,?,?)")
      .run(ownerRow.owner, bigTask.taskId, seq, item.kind, JSON.stringify(item));
  }
  const collected = [];
  let afterSeq = 0;
  let pages = 0;
  while (true) {
    pages++;
    const page = await fBig.rpc("events", { taskId: bigTask.taskId, afterSeq, limit: 50 });
    assert.ok(parseBotTaskEventsResponse(page));
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 256 * 1024);
    collected.push(...page.events.map(e => e.seq));
    afterSeq = page.nextSeq;
    if (!page.hasMore) break;
  }
  assert.ok(pages >= 2, "50 large events must split across >= 2 pages under 224 KiB byte budget");
  assert.deepEqual(collected, Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal(fBig.clock.discoverCalls, 3, "only initial prepareTask called discover; paged events called it 0 times");
});

test("P4-A list filtering, deterministic ordering, cursor invalidation on revision change, and 224 KiB byte-budget pagination", async t => {
  const f = createDirectServiceFixture(t);

  const t1 = await f.prepareTask({ hostId: f.hostA.hostId });
  f.clock.time += 100;
  const t2 = await f.prepareTask({ hostId: f.hostB.hostId });
  await f.confirmTask(t2, "allow");
  await f.commands.send(t2.taskId, async command => ({
    requestId: f.journal.status(command).requestId,
    phase: "completed",
    sessionId: f.hostB.sessionId,
    turnId: "turn_b",
    sourceSeq: 4,
  }));
  f.clock.time += 100;
  const t3 = await f.prepareTask({ hostId: f.hostA.hostId });
  await f.confirmTask(t3, "allow");

  const discoverBefore = f.clock.discoverCalls;

  // All tasks sorted by updatedAt desc: t3, t2, t1
  const all = await f.rpc("list", {});
  assert.ok(parseBotTaskListResponse(all));
  assert.deepEqual(all.items.map(i => i.taskId), [t3.taskId, t2.taskId, t1.taskId]);

  // Filter by hostId
  const onlyHostA = await f.rpc("list", { hostId: f.hostA.hostId });
  assert.deepEqual(onlyHostA.items.map(i => i.taskId), [t3.taskId, t1.taskId]);

  // Filter by state='active' excludes completed t2
  const activeOnly = await f.rpc("list", { state: "active" });
  assert.deepEqual(activeOnly.items.map(i => i.taskId), [t3.taskId, t1.taskId]);

  // Filter by exact state='completed'
  const completedOnly = await f.rpc("list", { state: "completed" });
  assert.deepEqual(completedOnly.items.map(i => i.taskId), [t2.taskId]);

  // Pagination + cursor invalidation on revision change
  const p1 = await f.rpc("list", { limit: 1 });
  assert.equal(p1.items.length, 1);
  assert.ok(p1.nextCursor);
  const p2 = await f.rpc("list", { limit: 1, cursor: p1.nextCursor });
  assert.equal(p2.items[0].taskId, t2.taskId);

  // Mutate t1 (confirm -> revision bumps) -> old cursor MUST fail with dsh/target-changed!
  await f.confirmTask(t1, "deny");
  await assert.rejects(f.rpc("list", { limit: 1, cursor: p1.nextCursor }), { code: "dsh/target-changed" });
  assert.equal(f.clock.discoverCalls, discoverBefore + 1); // confirm called discover once; list called it 0 times

  // 224 KiB byte-budget pagination on bot/task/list
  const fBig = createDirectServiceFixture(t);
  const longTitle = "任务标题".repeat(120); // 480 CJK chars = 1440 UTF-8 bytes (repeated in title + target.title)
  fBig.hosts.set(fBig.hostA.hostId, { hostName: "主机名称".repeat(60), grantEpoch: 5, online: true });
  const seedTask = await fBig.prepareTask({ hostId: fBig.hostA.hostId });
  const seedRow = fBig.db.prepare("SELECT owner, data FROM task_records WHERE kind='task' AND id=?").get(seedTask.taskId);
  const template = JSON.parse(String(seedRow.data));
  for (let i = 1; i <= 55; i++) {
    const id = `task_${"x".repeat(200)}_${String(i).padStart(3, "0")}`;
    const copy = {
      ...template,
      taskId: id,
      updatedAt: 200_000 + i,
      target: {
        ...template.target,
        projectId: "p".repeat(200),
        versionFamily: "v".repeat(200),
        workspaceId: "w".repeat(200),
        sessionId: "s".repeat(200),
        title: longTitle,
      },
    };
    fBig.db.prepare("INSERT INTO task_records VALUES(?,?,?,?)").run(seedRow.owner, "task", id, JSON.stringify(copy));
  }
  const seenIds = [];
  let cursor;
  let listPages = 0;
  let byteSplitObserved = false;
  do {
    listPages++;
    const page = await fBig.rpc("list", { limit: 50, ...(cursor ? { cursor } : {}) });
    assert.ok(parseBotTaskListResponse(page));
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 256 * 1024);
    if (page.nextCursor && page.items.length < 50) byteSplitObserved = true;
    seenIds.push(...page.items.map(item => item.taskId));
    cursor = page.nextCursor;
  } while (cursor);
  assert.ok(listPages >= 2);
  assert.equal(byteSplitObserved, true, "50 wide BotTaskView items must split under 224 KiB byte budget");
  assert.equal(seenIds.length, 56);
});

test("P4-A task-scoped bot/task/context/read: works with taskWrites=false, host offline/discover throwing, expired route, preserves exact UTF-8 & restrictions, paginates >224 KiB, and fails closed on modified/missing/secret/revoked", async t => {
  // 1) First run with taskWrites=true to create a recorded task with exact UTF-8 multi-page evidence (>224 KiB) + restrictions.
  const dir = mkdtempSync(join(tmpdir(), "bot-p4a-ctx-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "shared-ledger.sqlite");

  const exactSpecial = " \t> e\u0301\r\n```\nconst x = 1;\n```\n  保留首尾空格与换行。 \t\n";
  const ids = Array.from({ length: 9 }, (_, i) => `big_${i}`);
  const expectedTexts = new Map();
  expectedTexts.set(ids[0], exactSpecial);
  for (let i = 1; i < ids.length; i++) {
    expectedTexts.set(ids[i], `  line-${i}\r\n${"字".repeat(16_000)}\t\n`);
  }

  let taskId;
  let contextId;
  let contextDigest;
  let fWrite;
  {
    fWrite = await createWssFixture(t, { taskWrites: true, dbPath });
    for (const id of ids) fWrite.rememberMessage(id, expectedTexts.get(id));
    const ws = connectWs(fWrite.url);
    t.after(() => ws.close());
    await ws.waitOpen();
    const acc = await ws.handshake(fWrite.clientFor(fWrite.primary), ALL_TASK_CAPS);
    assert.equal(acc.t, "bot/accepted");

    const resv = await ws.rpc("bot/task/resolve", { threadId: fWrite.threadId, hostId: fWrite.hostA, messageIds: ids });
    assert.equal(resv.ok, true);
    const routeId = resv.value.routes[0].routeId;
    const built = await ws.rpc("bot/task/context/build", { threadId: fWrite.threadId, operationId: "b1", routeId, messageIds: ids });
    assert.equal(built.ok, true);
    const prep = await ws.rpc("bot/task/prepare", {
      threadId: fWrite.threadId, operationId: "p1", routeId, contextId: built.value.contextId, actions: ["inspect"],
    });
    assert.equal(prep.ok, true);
    const conf = await ws.rpc("bot/task/confirm", {
      threadId: fWrite.threadId, operationId: "c1", taskId: prep.value.taskId,
      previewId: prep.value.previewId, digest: prep.value.digest, decision: "allow",
    });
    assert.equal(conf.ok, true);
    taskId = prep.value.taskId;
    contextId = built.value.contextId;
    contextDigest = built.value.digest;
    ws.close();
    await fWrite.server.close();
  }

  // 2) Reopen with taskWrites=false, host discovery throwing (offline), and route expired!
  // Use the SAME identity/keys by reusing fWrite's ledger/admission pattern? Even simpler:
  // Test in-process on a fresh BotWssServer with taskWrites=false sharing the exact same scope/ledger!
  const fReadOnly = await createWssFixture(t, { taskWrites: false });
  // Create a task directly in fReadOnly.ledger.tasks via TaskService (or by temporarily enabling discover for setup, then disabling)
  for (const id of ids) fReadOnly.rememberMessage(id, expectedTexts.get(id));
  const fScope = fReadOnly.scopeFor();
  const setupSources = {
    assertAccess() {},
    async readMessage(id) {
      const text = fReadOnly.texts.get(`${fScope.accountId}:${fScope.threadId}:${id}`) ?? null;
      if (!text) return null;
      const base = fReadOnly.ledger.taskInput(fScope, id, text);
      return id === ids[0] ? { ...base, deniedActions: ["publishMR"] } : base;
    },
    async discover() {
      return [{
        hostId: fReadOnly.hostA, projectId: "demo", versionFamily: "default", workspaceId: "ws_a", sessionId: "sess_a1",
        title: "Host A WS", registered: true, archived: false, online: true, running: false,
        environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: 1,
        enforceableActions: ["inspect"], skillIds: [], connectorRevisions: {}, expiresAt: fReadOnly.clock.now + 10_000,
      }];
    },
  };
  const r0 = await fReadOnly.ledger.tasks.handle(fScope, "bot/task/resolve", { hostId: fReadOnly.hostA, messageIds: ids }, setupSources);
  const b0 = await fReadOnly.ledger.tasks.handle(fScope, "bot/task/context/build", { operationId: "ro_b1", routeId: r0.routes[0].routeId, messageIds: ids }, setupSources);
  const p0 = await fReadOnly.ledger.tasks.handle(fScope, "bot/task/prepare", {
    operationId: "ro_p1", routeId: r0.routes[0].routeId, contextId: b0.contextId, actions: ["inspect"],
  }, setupSources);
  await fReadOnly.ledger.tasks.handle(fScope, "bot/task/confirm", {
    operationId: "ro_c1", taskId: p0.taskId, previewId: p0.previewId, digest: p0.digest, decision: "allow",
  }, setupSources);
  // Seed a persisted task-level restriction to verify merged deniedActions.
  const ownerRow = fReadOnly.ledger.tasks.db.prepare("SELECT owner FROM task_records WHERE kind='task' AND id=?").get(p0.taskId);
  fReadOnly.ledger.tasks.db.prepare("INSERT INTO task_records VALUES(?,?,?,?)")
    .run(ownerRow.owner, "restrictions", p0.taskId, JSON.stringify(["writeCode"]));

  // Also test on direct TaskService fixture with exact deniedActions & secret-like behavior,
  // while on fReadOnly WSS server note readMessageSync reads engine.readTaskText + ledger.taskInput (without deniedActions on message).
  // Re-prepare a clean WSS task whose message digest matches ledger.taskInput exactly:
  const plainSources = {
    ...setupSources,
    async readMessage(id) {
      const text = fReadOnly.texts.get(`${fScope.accountId}:${fScope.threadId}:${id}`) ?? null;
      return text ? fReadOnly.ledger.taskInput(fScope, id, text) : null;
    },
  };
  const r1 = await fReadOnly.ledger.tasks.handle(fScope, "bot/task/resolve", { hostId: fReadOnly.hostA, messageIds: ids }, plainSources);
  const b1 = await fReadOnly.ledger.tasks.handle(fScope, "bot/task/context/build", { operationId: "ro_b2", routeId: r1.routes[0].routeId, messageIds: ids }, plainSources);
  const p1 = await fReadOnly.ledger.tasks.handle(fScope, "bot/task/prepare", {
    operationId: "ro_p2", routeId: r1.routes[0].routeId, contextId: b1.contextId, actions: ["inspect"],
  }, plainSources);
  fReadOnly.ledger.tasks.db.prepare("INSERT INTO task_records VALUES(?,?,?,?)")
    .run(ownerRow.owner, "restrictions", p1.taskId, JSON.stringify(["writeCode"]));

  // Make host discovery THROW (offline) and advance clock past route.expiresAt!
  fReadOnly.setDiscoverError(new Error("host unreachable / tailnet offline"));
  fReadOnly.clock.now += 600_000;

  const ws = connectWs(fReadOnly.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(fReadOnly.clientFor(fReadOnly.primary), ALL_TASK_CAPS);
  assert.equal(acc.t, "bot/accepted");
  assert.equal(acc.context.tasksView, true);
  assert.equal(acc.context.tasksExecute, undefined);

  // Paginate full >224 KiB evidence via task-scoped bot/task/context/read!
  const allMsgs = [];
  let cursor;
  let pages = 0;
  let deniedActions = [];
  do {
    pages++;
    const res = await ws.rpc("bot/task/context/read", {
      threadId: fReadOnly.threadId,
      contextId: b1.contextId,
      taskId: p1.taskId,
      limit: 50,
      ...(cursor ? { cursor } : {}),
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(parseBotTaskContextReadResponse(res.value));
    assert.ok(Buffer.byteLength(JSON.stringify(res.value)) < 256 * 1024);
    assert.equal(res.value.digest, b1.digest);
    assert.equal(res.value.revision, 1);
    deniedActions = res.value.deniedActions;
    allMsgs.push(...res.value.items);
    cursor = res.value.nextCursor;
  } while (cursor);

  assert.ok(pages >= 2, "Evidence >224 KiB must paginate cleanly");
  assert.equal(allMsgs.length, ids.length);
  assert.deepEqual(Buffer.from(allMsgs[0].text), Buffer.from(exactSpecial));
  for (let i = 0; i < ids.length; i++) {
    assert.equal(allMsgs[i].messageId, ids[i]);
    assert.deepEqual(Buffer.from(allMsgs[i].text), Buffer.from(expectedTexts.get(ids[i])));
  }
  assert.deepEqual(deniedActions, ["writeCode"]);
  assert.equal(fReadOnly.counters.discover, 0, "task-scoped context/read MUST NOT call discoverTasks");
  assert.equal(fReadOnly.counters.createCall, 0);
  assert.equal(fReadOnly.counters.createLookup, 0);

  // Fail closed when contextId does not match taskId
  const wrongCtx = await ws.rpc("bot/task/context/read", {
    threadId: fReadOnly.threadId, contextId: b0.contextId, taskId: p1.taskId,
  });
  assert.equal(wrongCtx.ok, false);
  assert.equal(wrongCtx.error.code, "dsh/target-changed");

  // Fail closed when original message is modified (untrusted text mismatch -> permission/denied;
  // re-recorded message with modified text/digest -> dsh/target-changed)
  fReadOnly.texts.set(`${fScope.accountId}:${fScope.threadId}:${ids[0]}`, exactSpecial.trim());
  const untrustedEdit = await ws.rpc("bot/task/context/read", {
    threadId: fReadOnly.threadId, contextId: b1.contextId, taskId: p1.taskId,
  });
  assert.equal(untrustedEdit.ok, false);
  assert.equal(untrustedEdit.error.code, "permission/denied");

  // Also verify modified message digest mismatch via TaskService directly (source returns edited text)
  const fDirectEdit = createDirectServiceFixture(t);
  const directTask = await fDirectEdit.prepareTask({ hostId: fDirectEdit.hostA.hostId });
  fDirectEdit.messages.get("m1").text = "只分析，不要改动代码。  ";
  await assert.rejects(
    fDirectEdit.rpc("context/read", { contextId: directTask.contextId, taskId: directTask.taskId }),
    { code: "dsh/target-changed" },
  );

  // Fail closed when message text contains a secret
  fReadOnly.texts.set(`${fScope.accountId}:${fScope.threadId}:${ids[0]}`, "token sk-1234567890abcdef1234567890");
  const secretMsg = await ws.rpc("bot/task/context/read", {
    threadId: fReadOnly.threadId, contextId: b1.contextId, taskId: p1.taskId,
  });
  assert.equal(secretMsg.ok, false);
  assert.equal(secretMsg.error.code, "permission/denied");

  // Fail closed when original message is missing
  fReadOnly.texts.delete(`${fScope.accountId}:${fScope.threadId}:${ids[0]}`);
  const missing = await ws.rpc("bot/task/context/read", {
    threadId: fReadOnly.threadId, contextId: b1.contextId, taskId: p1.taskId,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "permission/denied");

  // Restore original text, then revoke Host A -> fails closed with permission/denied!
  fReadOnly.texts.set(`${fScope.accountId}:${fScope.threadId}:${ids[0]}`, exactSpecial);
  fReadOnly.setHostAGrant(null);
  const revoked = await ws.rpc("bot/task/context/read", {
    threadId: fReadOnly.threadId, contextId: b1.contextId, taskId: p1.taskId,
  });
  assert.equal(revoked.ok, false);
  assert.equal(revoked.error.code, "permission/denied");

  assert.equal(fReadOnly.counters.discover, 0);
  // Reference check that setup variables were populated
  assert.ok(taskId && contextId && contextDigest);
});

test("P4-A multi-host isolation & security: single-host revocation and grantEpoch rotation immediately hide/reject Host A while Host B stays visible; cross-account, cross-thread, cross-space, and group-thread requests fail closed with ZERO host calls", async t => {
  const f = await createWssFixture(t, { taskWrites: true, includeSharedGroup: true });
  f.rememberMessage("mA", "Task on Host A");
  f.rememberMessage("mB", "Task on Host B");

  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(f.clientFor(f.primary), ALL_TASK_CAPS);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));

  // Create Task A on Host A (epoch 5) and Task B on Host B (epoch 3).
  const createOnHost = async (hostId, msgId, tag) => {
    const resv = await ws.rpc("bot/task/resolve", { threadId: f.threadId, hostId, messageIds: [msgId] });
    assert.equal(resv.ok, true, JSON.stringify(resv));
    const routeId = resv.value.routes[0].routeId;
    const built = await ws.rpc("bot/task/context/build", { threadId: f.threadId, operationId: `b_${tag}`, routeId, messageIds: [msgId] });
    assert.equal(built.ok, true);
    const prep = await ws.rpc("bot/task/prepare", {
      threadId: f.threadId, operationId: `p_${tag}`, routeId, contextId: built.value.contextId, actions: ["inspect"],
    });
    assert.equal(prep.ok, true);
    return { taskId: prep.value.taskId, contextId: built.value.contextId };
  };

  const taskA = await createOnHost(f.hostA, "mA", "a");
  const taskB = await createOnHost(f.hostB, "mB", "b");

  // Reset counters & make discover throw from now on — ZERO view RPCs may ever call discover/call/lookup!
  const discoverBaseline = f.counters.discover;
  f.setDiscoverError(new Error("view RPC must never call discoverTasks"));

  // Both Host A and Host B tasks are visible initially.
  const bothList = await ws.rpc("bot/task/list", { threadId: f.threadId });
  assert.equal(bothList.ok, true);
  assert.ok(parseBotTaskListResponse(bothList.value));
  assert.deepEqual(new Set(bothList.value.items.map(i => i.taskId)), new Set([taskA.taskId, taskB.taskId]));
  assert.equal(bothList.value.items.find(i => i.taskId === taskA.taskId).target.hostName, "Alias Mac A");
  assert.equal(bothList.value.items.find(i => i.taskId === taskB.taskId).target.hostName, "Build Box B");

  // 1) Cross-thread isolation (same account & bot, different threadId): list is empty, get/events/context/read fail closed!
  const otherThreadList = await ws.rpc("bot/task/list", { threadId: f.secondThreadId });
  assert.equal(otherThreadList.ok, true);
  assert.deepEqual(otherThreadList.value.items, []);
  for (const [method, args] of [
    ["bot/task/get", { threadId: f.secondThreadId, taskId: taskA.taskId }],
    ["bot/task/events", { threadId: f.secondThreadId, taskId: taskA.taskId, afterSeq: 0 }],
    ["bot/task/context/read", { threadId: f.secondThreadId, contextId: taskA.contextId, taskId: taskA.taskId }],
  ]) {
    const res = await ws.rpc(method, args);
    assert.equal(res.ok, false, `cross-thread ${method} must fail`);
    assert.equal(res.error.code, "permission/denied");
  }

  // 2) Cross-account / cross-space isolation
  const wsOther = connectWs(f.url);
  t.after(() => wsOther.close());
  await wsOther.waitOpen();
  const accOther = await wsOther.handshake(f.clientFor(f.otherAccount), ALL_TASK_CAPS);
  assert.equal(accOther.t, "bot/accepted", JSON.stringify(accOther));
  const otherAccList = await wsOther.rpc("bot/task/list", { threadId: f.otherThreadId });
  assert.equal(otherAccList.ok, true);
  assert.deepEqual(otherAccList.value.items, []);
  for (const [method, args] of [
    ["bot/task/get", { threadId: f.otherThreadId, taskId: taskA.taskId }],
    ["bot/task/events", { threadId: f.otherThreadId, taskId: taskA.taskId, afterSeq: 0 }],
    ["bot/task/context/read", { threadId: f.otherThreadId, contextId: taskA.contextId, taskId: taskA.taskId }],
  ]) {
    const res = await wsOther.rpc(method, args);
    assert.equal(res.ok, false, `cross-account ${method} must fail`);
    assert.equal(res.error.code, "permission/denied");
  }
  wsOther.close();

  // 3) Group threadId on private connection fails closed at frame parser (protocol/args-invalid)
  for (const [method, args] of [
    ["bot/task/list", { threadId: "group:g1" }],
    ["bot/task/get", { threadId: "group:g1", taskId: taskA.taskId }],
    ["bot/task/events", { threadId: "group:g1", taskId: taskA.taskId, afterSeq: 0 }],
    ["bot/task/context/read", { threadId: "group:g1", contextId: taskA.contextId, taskId: taskA.taskId }],
  ]) {
    const wsBad = connectWs(f.url);
    t.after(() => wsBad.close());
    await wsBad.waitOpen();
    const accBad = await wsBad.handshake(f.clientFor(f.primary), ALL_TASK_CAPS);
    assert.equal(accBad.t, "bot/accepted");
    wsBad.send({ t: "req", id: "bad_grp", method, args });
    const errFrame = await wsBad.waitForFrame(fr => fr.t === "error");
    assert.equal(errFrame.error.code, "protocol/args-invalid", `group threadId ${method} must fail`);
    wsBad.close();
  }

  // 4) Shared group session cannot negotiate BOT_CAP_TASKS_VIEW or call task view RPCs
  const wsGroup = connectWs(f.url);
  t.after(() => wsGroup.close());
  await wsGroup.waitOpen();
  const accGroup = await wsGroup.handshake(f.clientFor(f.groupSession), [
    BOT_CAP_CORE, BOT_CAP_GROUPS, BOT_CAP_MULTI_USER_GROUPS, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW,
  ]);
  assert.equal(accGroup.t, "bot/accepted", JSON.stringify(accGroup));
  assert.equal(accGroup.context.tasksView, undefined);
  const groupListRes = await wsGroup.rpc("bot/task/list", { threadId: f.threadId });
  assert.equal(groupListRes.ok, false);
  assert.equal(groupListRes.error.code, "group/forbidden");
  wsGroup.close();

  // 5) Rotate Host A grantEpoch from 5 -> 6 (Host B remains at 3):
  // Host A's epoch-5 task MUST disappear from list and fail get/events/context/read with permission/denied, while Host B stays visible!
  f.setHostAGrant(6);
  const afterRotateList = await ws.rpc("bot/task/list", { threadId: f.threadId });
  assert.equal(afterRotateList.ok, true);
  assert.deepEqual(afterRotateList.value.items.map(i => i.taskId), [taskB.taskId]);

  for (const [method, args] of [
    ["bot/task/get", { threadId: f.threadId, taskId: taskA.taskId }],
    ["bot/task/events", { threadId: f.threadId, taskId: taskA.taskId, afterSeq: 0 }],
    ["bot/task/context/read", { threadId: f.threadId, contextId: taskA.contextId, taskId: taskA.taskId }],
  ]) {
    const res = await ws.rpc(method, args);
    assert.equal(res.ok, false, `rotated-epoch Host A ${method} must fail`);
    assert.equal(res.error.code, "permission/denied");
  }

  // Host B remains fully readable!
  const hostBGet = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: taskB.taskId });
  assert.equal(hostBGet.ok, true);
  assert.ok(parseBotTaskGetResponse(hostBGet.value));
  const hostBEvents = await ws.rpc("bot/task/events", { threadId: f.threadId, taskId: taskB.taskId, afterSeq: 0 });
  assert.equal(hostBEvents.ok, true);
  assert.ok(parseBotTaskEventsResponse(hostBEvents.value));
  const hostBCtx = await ws.rpc("bot/task/context/read", { threadId: f.threadId, contextId: taskB.contextId, taskId: taskB.taskId });
  assert.equal(hostBCtx.ok, true);
  assert.ok(parseBotTaskContextReadResponse(hostBCtx.value));

  // 6) Revoke Host A completely (null) while Host B stays granted:
  f.setHostAGrant(null);
  const afterRevokeList = await ws.rpc("bot/task/list", { threadId: f.threadId });
  assert.equal(afterRevokeList.ok, true);
  assert.deepEqual(afterRevokeList.value.items.map(i => i.taskId), [taskB.taskId]);
  const revokedHostAList = await ws.rpc("bot/task/list", { threadId: f.threadId, hostId: f.hostA });
  assert.equal(revokedHostAList.ok, true);
  assert.deepEqual(revokedHostAList.value.items, []);

  for (const [method, args] of [
    ["bot/task/get", { threadId: f.threadId, taskId: taskA.taskId }],
    ["bot/task/events", { threadId: f.threadId, taskId: taskA.taskId, afterSeq: 0 }],
    ["bot/task/context/read", { threadId: f.threadId, contextId: taskA.contextId, taskId: taskA.taskId }],
  ]) {
    const res = await ws.rpc(method, args);
    assert.equal(res.ok, false, `revoked Host A ${method} must fail`);
    assert.equal(res.error.code, "permission/denied");
  }

  // Host B STILL works!
  assert.equal((await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: taskB.taskId })).ok, true);

  // Confirm ZERO calls to discoverTasks, createTaskCall, or createTaskLookup during all view/read operations!
  assert.equal(f.counters.discover, discoverBaseline);
  assert.equal(f.counters.createCall, 0);
  assert.equal(f.counters.createLookup, 0);
});

test("P4-A direct scope isolation: cross-account, cross-bot, cross-space, cross-thread, cross-device, and rotated epochs fail closed", async t => {
  const f = createDirectServiceFixture(t);
  const task = await f.prepareTask({ hostId: f.hostA.hostId });

  const mutations = [
    { accountId: "acc_other" },
    { botId: "bot_other" },
    { spaceId: "space_other" },
    { threadId: "main:bot_p4a:other" },
    { deviceId: "d_other" },
    { deviceEpoch: 2 },
    { accountEpoch: 2 },
    { nodeEpoch: 2 },
    { botGrantEpoch: 2 },
  ];

  for (const patch of mutations) {
    const otherScope = { ...f.scope, ...patch };
    const list = await f.rpc("list", {}, { actor: otherScope });
    assert.deepEqual(list.items, [], `list must hide task for ${JSON.stringify(patch)}`);
    await assert.rejects(f.rpc("get", { taskId: task.taskId }, { actor: otherScope }), { code: "permission/denied" });
    await assert.rejects(f.rpc("events", { taskId: task.taskId, afterSeq: 0 }, { actor: otherScope }), { code: "permission/denied" });
    await assert.rejects(
      f.rpc("context/read", { contextId: task.contextId, taskId: task.taskId }, { actor: otherScope }),
      { code: "permission/denied" },
    );
  }
});

test("P4-A edge projections: pre-turn cancelled, expired vs terminal-after-expiry, and full bind+message lifecycle events over WSS", async t => {
  // 1) Pre-turn cancelled (no turnId, with sourceSeq) & expired vs completed-after-expiry
  const f = createDirectServiceFixture(t);
  const tCancel = await f.prepareTask({ hostId: f.hostA.hostId });
  await f.confirmTask(tCancel, "allow");
  await f.commands.send(tCancel.taskId, async command => ({
    requestId: f.journal.status(command).requestId,
    phase: "cancelled",
    sessionId: f.hostA.sessionId,
    sourceSeq: 2,
  }));
  const cancelView = await f.rpc("get", { taskId: tCancel.taskId });
  assert.ok(parseBotTaskGetResponse(cancelView));
  assert.equal(cancelView.task.state, "cancelled");
  assert.equal(cancelView.task.needsVerification, false);
  assert.equal(cancelView.commands[0].turnId, undefined);
  assert.equal(cancelView.commands[0].sourceSeq, 2);

  const tDone = await f.prepareTask({ hostId: f.hostB.hostId });
  await f.confirmTask(tDone, "allow");
  await f.commands.send(tDone.taskId, async command => ({
    requestId: f.journal.status(command).requestId,
    phase: "completed",
    sessionId: f.hostB.sessionId,
    turnId: "turn_done",
    sourceSeq: 7,
  }));
  const tExpire = await f.prepareTask({ hostId: f.hostA.hostId });
  // Advance past expiresAt: confirming task becomes expired, while completed task remains completed!
  f.clock.time = tExpire.expiresAt + 1_000;
  const expiredView = await f.rpc("get", { taskId: tExpire.taskId });
  assert.equal(expiredView.task.state, "expired");
  assert.equal(expiredView.task.verificationReason, "grant_expired");
  assert.equal(expiredView.task.canExecute, false);

  const doneAfterExpiry = await f.rpc("get", { taskId: tDone.taskId });
  assert.equal(doneAfterExpiry.task.state, "completed");
  assert.equal(doneAfterExpiry.task.needsVerification, false);

  // 2) Full WSS bind + message lifecycle event audit (task_prepared -> task_confirmed -> command_recorded -> command_bound -> command_recorded -> command_receipt -> verification_required -> command_receipt(completed))
  const boundSessionId = "s_p4a_bound_1";
  let fWss;
  let msgCommand;
  let msgRequestId;
  fWss = await createWssFixture(t, {
    taskWrites: true,
    callHandler: async ({ command }) => {
      const reqId = fWss.ledger.tasks.journal.status(command).requestId;
      if (command.kind === "bind") {
        fWss.setCandidates([
          {
            hostId: fWss.hostA, projectId: "demo", versionFamily: "default", workspaceId: "ws_new",
            title: "New WS", registered: true, archived: false, online: true,
            environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: 1,
            enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [], connectorRevisions: {}, expiresAt: fWss.clock.now + 300_000,
          },
          {
            hostId: fWss.hostA, projectId: "demo", versionFamily: "default", workspaceId: "ws_new", sessionId: boundSessionId,
            title: "Bound WS", registered: true, archived: false, online: true, running: false,
            environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: 1,
            enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [], connectorRevisions: {}, expiresAt: fWss.clock.now + 300_000,
          },
        ]);
        return { requestId: reqId, phase: "bound", sessionId: boundSessionId };
      }
      msgCommand = command;
      msgRequestId = reqId;
      return { requestId: reqId, phase: "accepted", sessionId: boundSessionId };
    },
    lookupHandler: async ({ requestId }) => ({
      requestId, phase: "completed", sessionId: boundSessionId, turnId: "t_done", sourceSeq: 4,
    }),
  });
  fWss.setCandidates([{
    hostId: fWss.hostA, projectId: "demo", versionFamily: "default", workspaceId: "ws_new",
    title: "New WS", registered: true, archived: false, online: true,
    environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: 1,
    enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [], connectorRevisions: {}, expiresAt: fWss.clock.now + 300_000,
  }]);
  fWss.rememberMessage("m1", "Run full P4-A lifecycle");

  const ws = connectWs(fWss.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(fWss.clientFor(fWss.primary), ALL_TASK_CAPS);
  assert.equal(acc.t, "bot/accepted");
  assert.equal(acc.context.tasksView, true);
  assert.equal(acc.context.tasksExecute, true);

  const resv = await ws.rpc("bot/task/resolve", { threadId: fWss.threadId, hostId: fWss.hostA, messageIds: ["m1"] });
  const routeId = resv.value.routes[0].routeId;
  const built = await ws.rpc("bot/task/context/build", { threadId: fWss.threadId, operationId: "b1", routeId, messageIds: ["m1"] });
  const prep = await ws.rpc("bot/task/prepare", {
    threadId: fWss.threadId, operationId: "p1", routeId, contextId: built.value.contextId, actions: ["inspect"],
  });
  await ws.rpc("bot/task/confirm", {
    threadId: fWss.threadId, operationId: "c1", taskId: prep.value.taskId,
    previewId: prep.value.previewId, digest: prep.value.digest, decision: "allow",
  });
  const sent = await ws.rpc("bot/task/send", { threadId: fWss.threadId, taskId: prep.value.taskId });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(sent.value.phase, "accepted");

  // Reconcile to completed via bot/task/status
  const statusRes = await ws.rpc("bot/task/status", {
    threadId: fWss.threadId, taskId: prep.value.taskId,
    commandId: msgCommand.commandId, requestId: msgRequestId,
  });
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.value.phase, "completed");

  // Inspect final view & full monotonic event timeline with ZERO discover/call/lookup
  const dBefore = fWss.counters.discover;
  const cBefore = fWss.counters.createCall;
  const lBefore = fWss.counters.createLookup;

  const getRes = await ws.rpc("bot/task/get", { threadId: fWss.threadId, taskId: prep.value.taskId });
  assert.equal(getRes.ok, true);
  assert.ok(parseBotTaskGetResponse(getRes.value));
  assert.equal(getRes.value.task.state, "completed");
  assert.equal(getRes.value.task.target.sessionId, boundSessionId);
  assert.equal(getRes.value.commands.length, 2);
  assert.deepEqual(getRes.value.commands.map(c => [c.kind, c.phase]), [["bind", "bound"], ["message", "completed"]]);

  const evRes = await ws.rpc("bot/task/events", { threadId: fWss.threadId, taskId: prep.value.taskId, afterSeq: 0, limit: 50 });
  assert.equal(evRes.ok, true);
  assert.ok(parseBotTaskEventsResponse(evRes.value));
  assert.equal(evRes.value.resetRequired, false);
  assert.equal(evRes.value.hasMore, false);
  assert.deepEqual(evRes.value.events.map(e => e.seq), evRes.value.events.map((_, i) => i + 1));
  assert.deepEqual(evRes.value.events.map(e => e.kind), [
    "task_prepared",
    "task_confirmed",
    "command_recorded",
    "command_bound",
    "command_bound",
    "command_recorded",
    "command_receipt",
    "verification_required",
    "command_receipt",
  ]);
  assert.equal(evRes.value.nextSeq, getRes.value.task.lastSeq);
  assert.equal(fWss.counters.discover, dBefore);
  assert.equal(fWss.counters.createCall, cBefore);
  assert.equal(fWss.counters.createLookup, lBefore);
});

test("P4-A regression: superseded accepted command does not trap completed task in verifying", async t => {
  const f = createDirectServiceFixture(t);
  const prep = await f.prepareTask({ hostId: f.hostA.hostId });
  await f.confirmTask(prep, "allow");
  // First command ends at `accepted` (needsVerification on ctx1).
  await f.commands.send(prep.taskId, async command => ({
    requestId: f.journal.status(command).requestId,
    phase: "accepted",
    sessionId: f.hostA.sessionId,
  }));
  const beforeFollow = await f.rpc("get", { taskId: prep.taskId });
  assert.equal(beforeFollow.task.state, "verifying");
  assert.equal(beforeFollow.task.needsVerification, true);

  // User appends a follow-up message (ctx2) and sends a second command that reaches `completed`.
  f.put("m_follow_2", "继续分析并输出结论");
  await f.service.handle(
    f.scope,
    "bot/task/message",
    { operationId: "op_follow_2", taskId: prep.taskId, expectedRevision: beforeFollow.task.revision, messageIds: ["m_follow_2"] },
    f.sources,
  );
  await f.commands.send(prep.taskId, async command => ({
    requestId: f.journal.status(command).requestId,
    phase: "completed",
    sessionId: f.hostA.sessionId,
    turnId: "turn_ctx2",
    sourceSeq: 11,
  }));

  const afterComplete = await f.rpc("get", { taskId: prep.taskId });
  assert.ok(parseBotTaskGetResponse(afterComplete));
  assert.equal(afterComplete.task.state, "completed");
  assert.equal(afterComplete.task.needsVerification, false);
  assert.equal(afterComplete.task.canExecute, false);
  assert.equal(afterComplete.task.canReconcileStatus, false);
  assert.equal(afterComplete.task.latestCommand?.phase, "completed");
});

test("P4-A regression: Bot-level DSH dispatch toggle off/on (switchRevision rotation) revokes pre-toggle tasks from view RPCs", async t => {
  const fWss = await createWssFixture(t, { taskWrites: false });
  const ws = connectWs(fWss.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(fWss.clientFor(fWss.primary), [
    BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS,
    BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW,
  ]);
  assert.equal(acc.t, "bot/accepted");

  fWss.rememberMessage("m_sw_1", "switchRevision 旋转回归测试");
  const resv = await ws.rpc("bot/task/resolve", { threadId: fWss.threadId, hostId: fWss.hostA, messageIds: ["m_sw_1"] });
  const routeId = resv.value.routes[0].routeId;
  const built = await ws.rpc("bot/task/context/build", { threadId: fWss.threadId, operationId: "b_sw1", routeId, messageIds: ["m_sw_1"] });
  const prep = await ws.rpc("bot/task/prepare", {
    threadId: fWss.threadId, operationId: "p_sw1", routeId, contextId: built.value.contextId, actions: ["inspect"],
  });
  await ws.rpc("bot/task/confirm", {
    threadId: fWss.threadId, operationId: "c_sw1", taskId: prep.value.taskId,
    previewId: prep.value.previewId, digest: prep.value.digest, decision: "allow",
  });

  // Visible under original switchRevision
  const listBefore = await ws.rpc("bot/task/list", { threadId: fWss.threadId });
  assert.equal(listBefore.ok, true);
  assert.equal(listBefore.value.items.length, 1);

  // Toggle Bot DSH dispatch OFF -> assertAccess rejects immediately with permission/denied!
  fWss.ledger.setDshDispatchEnabled(fWss.botId, fWss.accountId, false);
  const listWhileOff = await ws.rpc("bot/task/list", { threadId: fWss.threadId });
  assert.equal(listWhileOff.ok, false);
  assert.equal(listWhileOff.error.code, "permission/denied");

  // Re-enable Bot DSH dispatch -> switchRevision rotated, so pre-revocation task stays revoked!
  fWss.ledger.setDshDispatchEnabled(fWss.botId, fWss.accountId, true);
  const listAfterReenable = await ws.rpc("bot/task/list", { threadId: fWss.threadId });
  assert.equal(listAfterReenable.ok, true);
  assert.equal(listAfterReenable.value.items.length, 0, "pre-revocation task must not reappear after switchRevision bump");

  const getAfter = await ws.rpc("bot/task/get", { threadId: fWss.threadId, taskId: prep.value.taskId });
  assert.equal(getAfter.ok, false);
  assert.equal(getAfter.error.code, "permission/denied");

  const eventsAfter = await ws.rpc("bot/task/events", { threadId: fWss.threadId, taskId: prep.value.taskId, afterSeq: 0 });
  assert.equal(eventsAfter.ok, false);
  assert.equal(eventsAfter.error.code, "permission/denied");

  const ctxAfter = await ws.rpc("bot/task/context/read", {
    threadId: fWss.threadId, taskId: prep.value.taskId, contextId: built.value.contextId,
  });
  assert.equal(ctxAfter.ok, false);
  assert.equal(ctxAfter.error.code, "permission/denied");
});
