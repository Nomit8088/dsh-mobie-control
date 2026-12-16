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
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_TASK_INTERACTIONS,
  BOT_CAP_THREADS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  botMainThreadId,
  computeBotBindingId,
  encodeBotFrame,
  parseBotContextV1,
  parseBotServerFrame,
  parseBotTaskEventsResponse,
  parseBotTaskGetResponse,
  parseBotTaskListResponse,
} from "@dsh-mobile/protocol";
import { TaskJournal, taskHash } from "@dsh-mobile/protocol/task-journal";
import {
  BotAdmissionController,
  BotAppHandshakeClient,
  BotLedger,
  BotWssServer,
  createBotRuntimeServer,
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

const INTERACTION_VIEW_CAPS = [
  BOT_CAP_CORE,
  BOT_CAP_THREADS,
  BOT_CAP_SKILLS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_TASK_INTERACTIONS,
];
const ALL_TASK_CAPS = [...INTERACTION_VIEW_CAPS, BOT_CAP_TASKS_EXECUTE];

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
    platformId: "plat_p4c",
    nodeId: "bn_0123456789abcdef0123456789abcdef",
    accountId: "acc_owner1",
    botId: "bot_p4c",
    spaceId: "space_dev1",
    threadId: "main:bot_p4c:acc_owner1",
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
    [hostA.hostId, { hostName: "Mac Studio A", grantEpoch: 5, switchRevision: 1, online: true }],
    [hostB.hostId, { hostName: "Linux Box B", grantEpoch: 3, switchRevision: 1, online: true }],
  ]);
  const directory = [hostA, hostB];
  const messages = new Map();
  const clock = { time: 100_000, allowed: true, discoverCalls: 0 };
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
  put("m1", "Inspect build status and report findings.");
  put("m2", "Follow-up clarification.", { supersedes: "m1" });

  const sources = {
    assertAccess() { if (!clock.allowed) throw new Error("revoked"); },
    async readMessage(id) { return messages.get(id) ?? null; },
    matchesSnapshot(items, target) {
      return items.every(m => isDeepStrictEqual(m, messages.get(m.messageId)))
        && directory.some(c => isDeepStrictEqual(c, target));
    },
    async discover(filter) {
      clock.discoverCalls++;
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

  const viewCtx = ({
    tasksViewSupported = true,
    taskInteractionsSupported = true,
    canExecute = true,
    readPendingHints,
  } = {}) => ({
    tasksViewSupported,
    taskInteractionsSupported,
    canExecute,
    resolveHost: id => hosts.get(id) ?? null,
    ...(readPendingHints ? { readPendingHints } : {}),
  });

  const rpc = (method, args, { actor = scope, view = viewCtx() } = {}) =>
    service.handle(actor, `bot/task/${method}`, args, sources, view);

  let opCounter = 0;
  const nextOp = prefix => `${prefix}_${++opCounter}`;

  const prepareTask = async ({ hostId = hostA.hostId, workspaceId, sessionId, actions = ["inspect"], messageIds = ["m1"] } = {}) => {
    const resolved = await rpc("resolve", {
      hostId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(sessionId ? { sessionId } : {}),
      messageIds,
    });
    const routeId = resolved.routes[0].routeId;
    const built = await rpc("context/build", { operationId: nextOp("bld"), routeId, messageIds });
    const prepared = await rpc("prepare", {
      operationId: nextOp("prep"), routeId, contextId: built.contextId, actions,
    });
    return { routeId, contextId: built.contextId, ...prepared };
  };

  const confirmTask = async (prepared, decision = "allow") => rpc("confirm", {
    operationId: nextOp("conf"),
    taskId: prepared.taskId,
    previewId: prepared.previewId,
    digest: prepared.digest,
    decision,
  });

  return {
    db, service, journal, commands, scope, hostA, hostB, hosts, directory, messages, clock, sources,
    put, viewCtx, rpc, prepareTask, confirmTask, nextOp,
  };
}

async function createWssFixture(t, { taskWrites = false, maxEventsPerTask } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bot-p4c-offline-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledgerPath = join(dir, "ledger.sqlite");
  const clock = { now: Date.now() };
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_p4c";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_p4c";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const hostA = "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const hostB = "h_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const spaceId = `space_${randomBytes(16).toString("hex")}`;
  const threadId = botMainThreadId(botId, accountId);

  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, clock.now).keyset;
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };

  const bindingId = computeBotBindingId(
    {
      platformId, platformOrigin, nodeId, botId, accountId,
      registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint,
    },
    nodeSha256Hex,
  );
  const binding = {
    schemaVersion: 1, platformId, platformOrigin, nodeId, botId, accountId,
    registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint,
    bindingId, transport: "public-wss", socketUrl: "wss://bots.example.com/bot/v1",
    tlsSpkiSha256B64: null, nodePublicKey: nodeKey.publicKeyB64Url,
    nodeKeyFingerprint: nodeKey.fingerprint, definitionRevision: 1, grantEpoch: 1,
    leaseId, expiresAt: clock.now + 3_600_000,
  };
  const signedLease = signBotEnvelope({
    schemaVersion: 1, purpose: "bot-lease", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, botId, accountId, registrationId,
      deviceId, leaseId, loginSessionId, deviceKeyFingerprint: deviceKey.fingerprint,
      authEpoch, policyRevision: 1, issuedAt: clock.now - 1_000,
      expiresAt: clock.now + 3_600_000, loginAbsoluteExpiresAt: clock.now + 86_400_000,
    },
  }, gatewayKey.privateKey);

  const signedPolicy = signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, policyRevision: 1, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: clock.now - 1_000, expiresAt: clock.now + 3_600_000,
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] }],
      accountPolicies: [{
        accountId, status: "enabled",
        permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
        allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
        dshHosts: [
          {
            hostId: hostA, displayName: "Dev Mac A", displayAlias: "Studio A",
            tailnetEndpoint: "wss://host-a.ts.net:3780/mobile/bot-v1",
            tlsSpkiSha256B64: "A".repeat(43), grantEpoch: 5,
          },
          {
            hostId: hostB, displayName: "Linux Box B", displayAlias: "Box B",
            tailnetEndpoint: "wss://host-b.ts.net:3780/mobile/bot-v1",
            tlsSpkiSha256B64: "B".repeat(42) + "A", grantEpoch: 3,
          },
        ],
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

  const config = validateBotRuntimeConfig({
    nodeId, platformId, platformOrigin, dataDir: dir, listenPort: 0,
    models: [{ id: "mock/a", inputModalities: ["text"] }],
    bots: [{ botId, displayName: "P4C Bot", ownerAccountId: accountId }],
    dshDispatch: { enabled: true, taskWrites },
    skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] },
  });

  const ledger = new BotLedger(ledgerPath, { now: () => clock.now });
  t.after(() => ledger.close());
  if (maxEventsPerTask !== undefined) {
    ledger.tasks.maxEventsPerTask = maxEventsPerTask;
  }
  const seedCmd = {
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1,
    issuedAt: clock.now, expiresAt: clock.now + 60_000,
    change: { type: "upsert", displayName: "P4C Bot", avatar: null },
  };
  const botDef = ledger.beginPersonalOperation(seedCmd, "fixture");
  ledger.finishPersonalOperation({
    operationId: seedCmd.operationId, botId, revision: 1, status: "applied",
    descriptor: projectUserBotDescriptor(botDef, ["mock/a"], ["core"]), error: null,
  });
  ledger.setDshDispatchEnabled(botId, accountId, true);

  const admission = new BotAdmissionController({
    config, nodeKeyPair: nodeKey, ledger,
    getNodeCapabilities: () => ({
      webSearch: false, webRead: false, browser: false, schedules: false,
      googleConnector: false, dshDispatch: true,
    }),
    getTime: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }),
    getKeyset: () => keyset,
    getSignedPolicy: () => signedPolicy,
    managedSkillsEnabled: true,
    getSkillContext: () => ({ maxPrivateSkills: 5, publicCount: 0, privateCount: 0 }),
  });

  const texts = new Map();
  const engine = {
    readTaskText: (actorScope, id) => texts.get(`${actorScope.accountId}:${actorScope.threadId}:${id}`) ?? null,
  };

  const counters = { discover: 0, send: 0, status: 0, dial: 0, isHostOnlineCalls: 0 };
  const fakeSync = { getTrustedTime: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }) };
  const dshDispatch = new BotDshDispatch({
    admission, ledger, nodeKeyPair: nodeKey,
    dial: async () => { counters.dial++; throw new Error("unexpected Tailnet dial"); },
    issueLease: async () => { throw new Error("unexpected v1 lease"); },
    taskSync: () => fakeSync,
    taskWrites,
    taskActions: dshTaskActions(config),
  });
  dshDispatch.discoverTasks = async () => {
    counters.discover++;
    throw new Error("read/recovery RPC must never call discoverTasks");
  };

  const hostOnline = new Map([
    [hostA, true],
    [hostB, true],
  ]);
  const pendingReaderCalls = [];
  let pendingHandler = async () => null;

  const server = new BotWssServer({
    admission, engine, ledger, sandbox: {}, host: "127.0.0.1", port: 0, now: () => clock.now,
    dshDispatch,
    dshTaskWrites: taskWrites,
    isHostOnline: id => {
      counters.isHostOnlineCalls++;
      return hostOnline.get(id);
    },
    createTaskPendingReader: () => async target => {
      pendingReaderCalls.push({ hostId: target.hostId, taskId: target.taskId, sessionId: target.sessionId });
      return await pendingHandler(target);
    },
    ...(taskWrites ? {
      createTaskCall: () => async () => {
        counters.send++;
        throw new Error("unexpected send call");
      },
      createTaskLookup: () => async () => {
        counters.status++;
        throw new Error("unexpected status call");
      },
    } : {}),
  });
  const { url } = await server.listen();
  t.after(async () => { dshDispatch.close(); await server.close(); });

  const scope = {
    platformId, nodeId, accountId, botId, threadId, spaceId, deviceId,
    deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
  };

  const seedRunningTask = async ({ hostId, grantEpoch, workspaceId, sessionId, title }) => {
    const msgId = `m_${randomBytes(4).toString("hex")}`;
    const text = `Inspect repository on ${title}.`;
    texts.set(`${accountId}:${threadId}:${msgId}`, text);
    ledger.rememberTaskInput(scope, msgId, text);
    const rev = ledger.getDshDispatchSettings(botId, accountId).revision;
    const candidate = {
      hostId, projectId: "demo", versionFamily: "default", workspaceId, sessionId,
      title, registered: true, archived: false, online: true, running: false,
      environmentRevision: 0, catalogRevision: 0, grantEpoch, policyRevision: 1,
      switchRevision: rev, enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [],
      connectorRevisions: {}, expiresAt: clock.now + 600_000,
    };
    const setupSources = {
      assertAccess() {},
      async readMessage(id) {
        const raw = texts.get(`${accountId}:${threadId}:${id}`) ?? null;
        return raw ? ledger.taskInput(scope, id, raw) : null;
      },
      matchesSnapshot(items, target) {
        return items.every(m => isDeepStrictEqual(m, ledger.taskInput(scope, m.messageId, texts.get(`${accountId}:${threadId}:${m.messageId}`))))
          && isDeepStrictEqual(target, candidate);
      },
      async discover() { return [candidate]; },
    };
    const r = await ledger.tasks.handle(scope, "bot/task/resolve", { hostId, messageIds: [msgId] }, setupSources);
    const routeId = r.routes[0].routeId;
    const b = await ledger.tasks.handle(scope, "bot/task/context/build", { operationId: `b_${msgId}`, routeId, messageIds: [msgId] }, setupSources);
    const p = await ledger.tasks.handle(scope, "bot/task/prepare", {
      operationId: `p_${msgId}`, routeId, contextId: b.contextId, actions: ["inspect"],
    }, setupSources);
    await ledger.tasks.handle(scope, "bot/task/confirm", {
      operationId: `c_${msgId}`, taskId: p.taskId, previewId: p.previewId, digest: p.digest, decision: "allow",
    }, setupSources);
    const receipt = await ledger.commands.send(scope, p.taskId, setupSources, async command => ({
      requestId: ledger.tasks.journal.status(command).requestId,
      phase: "running",
      sessionId,
      turnId: `turn_${msgId}`,
      sourceSeq: 2,
    }));
    return { taskId: p.taskId, contextId: b.contextId, sessionId, requestId: receipt.requestId };
  };

  const client = () => new BotAppHandshakeClient({
    binding,
    lease: signedLease,
    deviceKeyPair: deviceKey,
    time: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }),
  });

  return {
    url, dir, clock, ledger, server, scope, botId, accountId, threadId, hostA, hostB,
    hostOnline, counters, pendingReaderCalls, client, seedRunningTask,
    setPendingHandler(fn) { pendingHandler = fn; },
  };
}

test("P4-C host-offline vs node-offline over WSS: Host A offline marks hostOnline=false, forces canExecute/canReconcileStatus=false, sets verificationReason=host_offline, skips readPendingHints with read-time expiry preserved, while Host B stays online & interactive; Host A recovery restores online + readPendingHints with 0 send/status calls", async t => {
  const f = await createWssFixture(t, { taskWrites: true });
  const taskA = await f.seedRunningTask({
    hostId: f.hostA, grantEpoch: 5, workspaceId: "ws_a", sessionId: "sess_a1", title: "Host A Task",
  });
  const taskB = await f.seedRunningTask({
    hostId: f.hostB, grantEpoch: 3, workspaceId: "ws_b", sessionId: "sess_b1", title: "Host B Task",
  });

  // Seed a live approval hint on Host A (expiring in 10s) and a live question hint on Host B.
  const hintA = {
    taskId: taskA.taskId,
    sessionId: taskA.sessionId,
    kind: "approval",
    interactionKey: "ik_hostA_1",
    state: "open",
    expiresAt: f.clock.now + 10_000,
  };
  const hintB = {
    taskId: taskB.taskId,
    sessionId: taskB.sessionId,
    kind: "question",
    interactionKey: "ik_hostB_1",
    state: "open",
    expiresAt: f.clock.now + 60_000,
  };
  f.ledger.tasks.syncPendingHints(f.scope, taskA.taskId, [hintA]);
  f.ledger.tasks.syncPendingHints(f.scope, taskB.taskId, [hintB]);

  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(f.client(), ALL_TASK_CAPS);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.equal(acc.context.tasksView, true);
  assert.equal(acc.context.taskInteractions, true);
  assert.equal(acc.context.tasksExecute, true);

  // 1) Take Host A offline while Host B remains online and Node WSS stays connected.
  f.hostOnline.set(f.hostA, false);
  f.hostOnline.set(f.hostB, true);
  f.setPendingHandler(async target => {
    assert.notEqual(target.hostId, f.hostA, "readPendingHints MUST NOT be called when Host A is offline");
    return [hintB];
  });

  // bot/task/list distinguishes Host A offline from Host B online cleanly.
  const listRes = await ws.rpc("bot/task/list", { threadId: f.threadId });
  assert.equal(listRes.ok, true, JSON.stringify(listRes));
  assert.ok(parseBotTaskListResponse(listRes.value));
  const itemA = listRes.value.items.find(i => i.taskId === taskA.taskId);
  const itemB = listRes.value.items.find(i => i.taskId === taskB.taskId);
  assert.ok(itemA && itemB);

  assert.equal(itemA.target.hostOnline, false);
  assert.equal(itemA.state, "waiting_approval", "host offline must never claim task stopped/completed");
  assert.equal(itemA.canExecute, false);
  assert.equal(itemA.canReconcileStatus, false);
  assert.equal(itemA.verificationReason, "host_offline");
  assert.equal(itemA.needsVerification, false);

  assert.equal(itemB.target.hostOnline, true);
  assert.equal(itemB.state, "waiting_answer");
  assert.equal(itemB.canExecute, true);
  assert.equal(itemB.canReconcileStatus, true);
  assert.equal(itemB.verificationReason, undefined);

  // bot/task/get on Host A skips readPendingHints, preserves stored hints, and marks host_offline.
  const callsBeforeGetA = f.pendingReaderCalls.length;
  const getAOffline = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: taskA.taskId });
  assert.equal(getAOffline.ok, true, JSON.stringify(getAOffline));
  assert.ok(parseBotTaskGetResponse(getAOffline.value));
  assert.equal(f.pendingReaderCalls.length, callsBeforeGetA, "Host A offline must skip readPendingHints");
  assert.equal(getAOffline.value.task.target.hostOnline, false);
  assert.equal(getAOffline.value.task.state, "waiting_approval");
  assert.equal(getAOffline.value.task.canExecute, false);
  assert.equal(getAOffline.value.task.canReconcileStatus, false);
  assert.equal(getAOffline.value.task.verificationReason, "host_offline");
  assert.deepEqual(getAOffline.value.pendingHints, [hintA]);

  // bot/task/get on Host B while Host A is offline still invokes readPendingHints and stays interactive.
  const getBOnline = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: taskB.taskId });
  assert.equal(getBOnline.ok, true, JSON.stringify(getBOnline));
  assert.ok(parseBotTaskGetResponse(getBOnline.value));
  assert.equal(f.pendingReaderCalls.filter(c => c.hostId === f.hostB).length, 1);
  assert.equal(f.pendingReaderCalls.filter(c => c.hostId === f.hostA).length, 0);
  assert.equal(getBOnline.value.task.target.hostOnline, true);
  assert.equal(getBOnline.value.task.state, "waiting_answer");
  assert.equal(getBOnline.value.task.canExecute, true);
  assert.equal(getBOnline.value.task.canReconcileStatus, true);
  assert.equal(getBOnline.value.task.verificationReason, undefined);
  assert.deepEqual(getBOnline.value.pendingHints, [hintB]);

  // 2) Advance clock past hintA.expiresAt while Host A is STILL offline:
  //    readPendingHints is STILL skipped, read-time expiry re-check transitions stored hint to 'expired',
  //    and task stays 'running' (NEVER stopped/completed!) with verificationReason='host_offline'.
  f.clock.now = hintA.expiresAt + 1_000;
  const getAExpiredWhileOffline = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: taskA.taskId });
  assert.equal(getAExpiredWhileOffline.ok, true, JSON.stringify(getAExpiredWhileOffline));
  assert.ok(parseBotTaskGetResponse(getAExpiredWhileOffline.value));
  assert.equal(f.pendingReaderCalls.filter(c => c.hostId === f.hostA).length, 0);
  assert.equal(getAExpiredWhileOffline.value.pendingHints[0].state, "expired");
  assert.equal(getAExpiredWhileOffline.value.task.state, "running");
  assert.equal(getAExpiredWhileOffline.value.task.target.hostOnline, false);
  assert.equal(getAExpiredWhileOffline.value.task.canExecute, false);
  assert.equal(getAExpiredWhileOffline.value.task.canReconcileStatus, false);
  assert.equal(getAExpiredWhileOffline.value.task.verificationReason, "host_offline");

  // 3) Bring Host A back online: restores hostOnline=true, interactive flags, and readPendingHints with ZERO send/status calls!
  f.hostOnline.set(f.hostA, true);
  const freshHintA = {
    taskId: taskA.taskId,
    sessionId: taskA.sessionId,
    kind: "question",
    interactionKey: "ik_hostA_recovered_2",
    state: "open",
    expiresAt: f.clock.now + 60_000,
  };
  f.setPendingHandler(async target => (target.hostId === f.hostA ? [freshHintA] : [hintB]));

  const getARecovered = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: taskA.taskId });
  assert.equal(getARecovered.ok, true, JSON.stringify(getARecovered));
  assert.ok(parseBotTaskGetResponse(getARecovered.value));
  assert.equal(f.pendingReaderCalls.filter(c => c.hostId === f.hostA).length, 1, "coming back online must restore readPendingHints");
  assert.equal(getARecovered.value.task.target.hostOnline, true);
  assert.equal(getARecovered.value.task.state, "waiting_answer");
  assert.equal(getARecovered.value.task.canExecute, true);
  assert.equal(getARecovered.value.task.canReconcileStatus, true);
  assert.equal(getARecovered.value.task.verificationReason, undefined);
  assert.ok(getARecovered.value.pendingHints.some(h => h.interactionKey === "ik_hostA_recovered_2" && h.state === "open"));

  const listRecovered = await ws.rpc("bot/task/list", { threadId: f.threadId, hostId: f.hostA });
  assert.equal(listRecovered.ok, true);
  assert.equal(listRecovered.value.items[0].target.hostOnline, true);
  assert.equal(listRecovered.value.items[0].canExecute, true);
  assert.equal(listRecovered.value.items[0].canReconcileStatus, true);
  assert.equal(listRecovered.value.items[0].verificationReason, undefined);

  assert.equal(f.counters.send, 0, "host-offline and recovery views must NEVER trigger send");
  assert.equal(f.counters.status, 0, "host-offline and recovery views must NEVER trigger status");
  assert.equal(f.counters.discover, 0, "read/recovery views must NEVER trigger discover");
  assert.equal(f.counters.dial, 0, "cached isHostOnline check must NEVER dial Tailnet");
  assert.ok(f.counters.isHostOnlineCalls > 0);
});

test("P4-C createBotRuntimeServer pass-through: wires optional isHostOnline cleanly with default taskWrites=false and zero background dials", async t => {
  const dir = mkdtempSync(join(tmpdir(), "bot-p4c-runtime-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_p4c_rt";
  const platformOrigin = "https://platform.example.com";
  const nodeId = `bn_${nodeKey.fingerprint.slice(0, 32)}`;
  const hostA = "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const botId = "bot_p4c_rt";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const spaceId = `space_${randomBytes(16).toString("hex")}`;
  const threadId = botMainThreadId(botId, accountId);
  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, now).keyset;
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };

  const signedPolicy = signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, policyRevision: 1, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: now - 1_000, expiresAt: now + 3_600_000,
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] }],
      accountPolicies: [{
        accountId, status: "enabled",
        permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
        allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
        dshHosts: [{
          hostId: hostA, displayName: "Prod Mac", displayAlias: null,
          tailnetEndpoint: "wss://host-a.ts.net:3780/mobile/bot-v1",
          tlsSpkiSha256B64: "A".repeat(43), grantEpoch: 5,
        }],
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

  let hostAOnline = false;
  let dialCalls = 0;
  const runtime = createBotRuntimeServer({
    // Deliberately omit `taskWrites` to prove default remains OFF (false).
    config: validateBotRuntimeConfig({
      nodeId, platformId, platformOrigin, dataDir: dir, listenPort: 0,
      models: [{ id: "mock/a", inputModalities: ["text"] }],
      bots: [{ botId, displayName: "P4C RT Bot", ownerAccountId: accountId }],
      dshDispatch: { enabled: true },
      skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] },
    }),
    nodeKeyPair: nodeKey,
    getTime: () => ({ now, trusted: true, lastTrustedNow: now }),
    getKeyset: () => keyset,
    getSignedPolicy: () => signedPolicy,
    dshDialer: async () => { dialCalls++; throw new Error("must not dial while host offline"); },
    isHostOnline: id => (id === hostA ? hostAOnline : undefined),
    platformSync: { enabled: true, autoStart: false },
  });
  t.after(async () => { await runtime.stop(); });

  const seedDefCmd = {
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1,
    issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "P4C RT Bot", avatar: null },
  };
  const def = runtime.ledger.beginPersonalOperation(seedDefCmd, "fixture");
  runtime.ledger.finishPersonalOperation({
    operationId: seedDefCmd.operationId, botId, revision: 1, status: "applied",
    descriptor: projectUserBotDescriptor(def, ["mock/a"], ["core"]), error: null,
  });
  runtime.ledger.setDshDispatchEnabled(botId, accountId, true);

  const scope = {
    platformId, nodeId, accountId, botId, threadId, spaceId, deviceId,
    deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
  };
  runtime.ledger.rememberTaskInput(scope, "m_rt_1", "Inspect repo");
  const rev = runtime.ledger.getDshDispatchSettings(botId, accountId).revision;
  const seedSources = {
    assertAccess() {},
    async readMessage(id) { return id === "m_rt_1" ? runtime.ledger.taskInput(scope, id, "Inspect repo") : null; },
    async discover() {
      return [{
        hostId: hostA, projectId: "demo", versionFamily: "default", workspaceId: "ws_rt", sessionId: "sess_rt_1",
        title: "RT WS", registered: true, archived: false, online: true, running: false,
        environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: rev,
        enforceableActions: ["inspect"], skillIds: [], connectorRevisions: {}, expiresAt: now + 300_000,
      }];
    },
  };
  const r0 = await runtime.ledger.tasks.handle(scope, "bot/task/resolve", { hostId: hostA, messageIds: ["m_rt_1"] }, seedSources);
  const b0 = await runtime.ledger.tasks.handle(scope, "bot/task/context/build", { operationId: "rt_b1", routeId: r0.routes[0].routeId, messageIds: ["m_rt_1"] }, seedSources);
  const p0 = await runtime.ledger.tasks.handle(scope, "bot/task/prepare", { operationId: "rt_p1", routeId: r0.routes[0].routeId, contextId: b0.contextId, actions: ["inspect"] }, seedSources);
  await runtime.ledger.tasks.handle(scope, "bot/task/confirm", {
    operationId: "rt_c1", taskId: p0.taskId, previewId: p0.previewId, digest: p0.digest, decision: "allow",
  }, seedSources);

  const { url } = await runtime.start();
  const bindingId = computeBotBindingId(
    { platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint },
    nodeSha256Hex,
  );
  const appClient = new BotAppHandshakeClient({
    binding: {
      schemaVersion: 1, platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId,
      deviceKeyFingerprint: deviceKey.fingerprint, bindingId, transport: "public-wss",
      socketUrl: "wss://bots.example.com/bot/v1", tlsSpkiSha256B64: null,
      nodePublicKey: nodeKey.publicKeyB64Url, nodeKeyFingerprint: nodeKey.fingerprint,
      definitionRevision: 1, grantEpoch: 1, leaseId, expiresAt: now + 3_600_000,
    },
    lease: signBotEnvelope({
      schemaVersion: 1, purpose: "bot-lease", issuer: platformId, audience: { kind: "bot-node", nodeId },
      kid: botKid(gatewayKey.publicKeyB64Url),
      payload: {
        schemaVersion: 1, nodeId, botId, accountId, registrationId, deviceId, leaseId, loginSessionId,
        deviceKeyFingerprint: deviceKey.fingerprint, authEpoch, policyRevision: 1,
        issuedAt: now - 1_000, expiresAt: now + 3_600_000, loginAbsoluteExpiresAt: now + 86_400_000,
      },
    }, gatewayKey.privateKey),
    deviceKeyPair: deviceKey,
    time: () => ({ now, trusted: true, lastTrustedNow: now }),
  });

  const ws = connectWs(url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(appClient, ALL_TASK_CAPS);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.ok(parseBotContextV1(acc.context));
  assert.equal(acc.context.tasksView, true);
  assert.equal(acc.context.taskInteractions, true);
  assert.equal(acc.context.tasksExecute, undefined, "dshDispatch.taskWrites must stay default OFF");

  // While offline: hostOnline=false, verificationReason=host_offline, zero dials!
  const getOffline = await ws.rpc("bot/task/get", { threadId, taskId: p0.taskId });
  assert.equal(getOffline.ok, true, JSON.stringify(getOffline));
  assert.ok(parseBotTaskGetResponse(getOffline.value));
  assert.equal(getOffline.value.task.target.hostOnline, false);
  assert.equal(getOffline.value.task.verificationReason, "host_offline");
  assert.equal(getOffline.value.task.canExecute, false);
  assert.equal(getOffline.value.task.canReconcileStatus, false);
  assert.equal(dialCalls, 0);

  // Flip online: hostOnline=true, default write-off shows write_disabled on authorized task.
  hostAOnline = true;
  const listOnline = await ws.rpc("bot/task/list", { threadId });
  assert.equal(listOnline.ok, true);
  assert.equal(listOnline.value.items[0].target.hostOnline, true);
  assert.equal(listOnline.value.items[0].verificationReason, "write_disabled");
  assert.equal(listOnline.value.items[0].canExecute, false);
  assert.equal(dialCalls, 0);
});

test("P4-C projectTaskDetail host-offline matrix: covers all 9 active states, preserves higher-priority verificationReasons, and never marks terminal states as host_offline", async t => {
  const f = createDirectServiceFixture(t);
  const setHostAOnline = online => {
    f.hosts.set(f.hostA.hostId, { hostName: "Mac Studio A", grantEpoch: 5, switchRevision: 1, ...(online !== undefined ? { online } : {}) });
  };
  const addSession = sessionId => {
    f.directory.push({ ...f.hostA, sessionId });
    return sessionId;
  };

  // 1) confirming
  const tConfirming = await f.prepareTask({ sessionId: addSession("sess_confirming") });
  // 2) authorized
  const tAuthorized = await f.prepareTask({ sessionId: addSession("sess_authorized") });
  await f.confirmTask(tAuthorized, "allow");
  // 3) binding (unbound workspace -> bound receipt)
  const unboundCandidate = { ...f.hostA, workspaceId: "ws_unbound_a" };
  delete unboundCandidate.sessionId;
  f.directory.push(unboundCandidate);
  const tBinding = await f.prepareTask({ workspaceId: "ws_unbound_a" });
  await f.confirmTask(tBinding, "allow");
  await assert.rejects(f.commands.send(tBinding.taskId, async () => { throw new Error("lost"); }), { code: "dsh/result-unknown" });
  const bindCmd = (await f.rpc("get", { taskId: tBinding.taskId })).commands[0];
  await f.commands.status(
    { taskId: tBinding.taskId, commandId: bindCmd.commandId, requestId: bindCmd.requestId },
    async () => ({ requestId: bindCmd.requestId, phase: "bound", sessionId: "sess_bound_1" }),
  );
  // 4) queued
  const sidQueued = addSession("sess_queued");
  const tQueued = await f.prepareTask({ sessionId: sidQueued });
  await f.confirmTask(tQueued, "allow");
  await f.commands.send(tQueued.taskId, async command => ({
    requestId: f.journal.status(command).requestId, phase: "queued", sessionId: sidQueued, sourceSeq: 1,
  }));
  // 5) running
  const sidRunning = addSession("sess_running");
  const tRunning = await f.prepareTask({ sessionId: sidRunning });
  await f.confirmTask(tRunning, "allow");
  await f.commands.send(tRunning.taskId, async command => ({
    requestId: f.journal.status(command).requestId, phase: "running", sessionId: sidRunning, turnId: "t_run", sourceSeq: 2,
  }));
  // 6) waiting_answer
  const sidWaitAnswer = addSession("sess_wait_answer");
  const tWaitAnswer = await f.prepareTask({ sessionId: sidWaitAnswer });
  await f.confirmTask(tWaitAnswer, "allow");
  await f.commands.send(tWaitAnswer.taskId, async command => ({
    requestId: f.journal.status(command).requestId, phase: "running", sessionId: sidWaitAnswer, turnId: "t_wa", sourceSeq: 2,
  }));
  f.service.syncPendingHints(f.scope, tWaitAnswer.taskId, [{
    taskId: tWaitAnswer.taskId, sessionId: sidWaitAnswer, kind: "question", interactionKey: "ik_q_m", state: "open",
  }], f.sources);
  // 7) waiting_approval
  const sidWaitApproval = addSession("sess_wait_approval");
  const tWaitApproval = await f.prepareTask({ sessionId: sidWaitApproval });
  await f.confirmTask(tWaitApproval, "allow");
  await f.commands.send(tWaitApproval.taskId, async command => ({
    requestId: f.journal.status(command).requestId, phase: "running", sessionId: sidWaitApproval, turnId: "t_wap", sourceSeq: 2,
  }));
  f.service.syncPendingHints(f.scope, tWaitApproval.taskId, [{
    taskId: tWaitApproval.taskId, sessionId: sidWaitApproval, kind: "approval", interactionKey: "ik_a_m", state: "open",
  }], f.sources);
  // 8a) verifying (receipt_unknown)
  const sidReceiptUnknown = addSession("sess_receipt_unknown");
  const tReceiptUnknown = await f.prepareTask({ sessionId: sidReceiptUnknown });
  await f.confirmTask(tReceiptUnknown, "allow");
  await assert.rejects(f.commands.send(tReceiptUnknown.taskId, async () => { throw new Error("drop"); }), { code: "dsh/result-unknown" });
  // 8b) verifying (missing_coordinates)
  const unboundMissing = { ...f.hostA, workspaceId: "ws_missing_a" };
  delete unboundMissing.sessionId;
  f.directory.push(unboundMissing);
  const tMissingCoord = await f.prepareTask({ workspaceId: "ws_missing_a" });
  await f.confirmTask(tMissingCoord, "allow");
  await assert.rejects(f.commands.send(tMissingCoord.taskId, async () => { throw new Error("drop"); }), { code: "dsh/result-unknown" });
  const mcCmd = (await f.rpc("get", { taskId: tMissingCoord.taskId })).commands[0];
  await f.commands.status(
    { taskId: tMissingCoord.taskId, commandId: mcCmd.commandId, requestId: mcCmd.requestId },
    async () => ({ requestId: mcCmd.requestId, phase: "bound", sessionId: "sess_mc_1" }),
  );
  f.db.prepare("DELETE FROM task_binding_proofs WHERE command_id=?").run(mcCmd.commandId);
  // 9) review_required
  const sidReview = addSession("sess_review");
  const tReview = await f.prepareTask({ sessionId: sidReview });
  await f.confirmTask(tReview, "allow");
  const reviewBefore = await f.rpc("get", { taskId: tReview.taskId });
  await f.rpc("message", {
    operationId: f.nextOp("msg"), taskId: tReview.taskId, expectedRevision: reviewBefore.task.revision, messageIds: ["m2"],
  });
  // Terminal: completed, failed, cancelled, detached, denied
  const sidCompleted = addSession("sess_completed");
  const tCompleted = await f.prepareTask({ sessionId: sidCompleted });
  await f.confirmTask(tCompleted, "allow");
  await f.commands.send(tCompleted.taskId, async command => ({
    requestId: f.journal.status(command).requestId, phase: "completed", sessionId: sidCompleted, turnId: "t_done", sourceSeq: 5,
  }));
  const sidFailed = addSession("sess_failed");
  const tFailed = await f.prepareTask({ sessionId: sidFailed });
  await f.confirmTask(tFailed, "allow");
  await f.commands.send(tFailed.taskId, async command => ({
    requestId: f.journal.status(command).requestId, phase: "failed", sessionId: sidFailed, turnId: "t_fail", sourceSeq: 3,
  }));
  const sidCancelled = addSession("sess_cancelled");
  const tCancelled = await f.prepareTask({ sessionId: sidCancelled });
  await f.confirmTask(tCancelled, "allow");
  await f.commands.send(tCancelled.taskId, async command => ({
    requestId: f.journal.status(command).requestId, phase: "cancelled", sessionId: sidCancelled, sourceSeq: 2,
  }));
  const tDetached = await f.prepareTask({ sessionId: addSession("sess_detached") });
  await f.confirmTask(tDetached, "allow");
  await f.rpc("detach", {
    operationId: f.nextOp("det"), taskId: tDetached.taskId, expectedRevision: (await f.rpc("get", { taskId: tDetached.taskId })).task.revision,
  });
  const tDenied = await f.prepareTask({ sessionId: addSession("sess_denied") });
  await f.confirmTask(tDenied, "deny");

  // 8c) verifying (in_flight_check) while Host A is offline
  const sidInFlight = addSession("sess_inflight");
  const tInFlight = await f.prepareTask({ sessionId: sidInFlight });
  await f.confirmTask(tInFlight, "allow");
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const inFlightPromise = f.commands.send(tInFlight.taskId, async () => {
    entered.resolve();
    await release.promise;
    throw new Error("drop");
  });
  await entered.promise;

  // Flip Host A offline and inspect EVERY state!
  setHostAOnline(false);

  const expectActiveOffline = async (taskId, expectedState, expectedReason, opts = {}) => {
    const res = await f.rpc("get", { taskId }, { view: f.viewCtx({ canExecute: opts.canExecute ?? true }) });
    assert.ok(parseBotTaskGetResponse(res));
    assert.equal(res.task.state, expectedState, `task ${taskId} expected state ${expectedState}`);
    assert.equal(res.task.target.hostOnline, false);
    assert.equal(res.task.canExecute, false, `${expectedState} must force canExecute=false while host offline`);
    assert.equal(res.task.canReconcileStatus, false, `${expectedState} must force canReconcileStatus=false while host offline`);
    assert.equal(res.task.verificationReason, expectedReason, `${expectedState} verificationReason`);
  };

  await expectActiveOffline(tConfirming.taskId, "confirming", "host_offline");
  await expectActiveOffline(tAuthorized.taskId, "authorized", "host_offline");
  await expectActiveOffline(tAuthorized.taskId, "authorized", "host_offline", { canExecute: false });
  await expectActiveOffline(tBinding.taskId, "binding", "host_offline");
  await expectActiveOffline(tBinding.taskId, "binding", "host_offline", { canExecute: false });
  await expectActiveOffline(tQueued.taskId, "queued", "host_offline");
  await expectActiveOffline(tRunning.taskId, "running", "host_offline");
  await expectActiveOffline(tWaitAnswer.taskId, "waiting_answer", "host_offline");
  await expectActiveOffline(tWaitApproval.taskId, "waiting_approval", "host_offline");
  await expectActiveOffline(tInFlight.taskId, "verifying", "in_flight_check");
  await expectActiveOffline(tReceiptUnknown.taskId, "verifying", "receipt_unknown");
  await expectActiveOffline(tMissingCoord.taskId, "verifying", "missing_coordinates");
  await expectActiveOffline(tReview.taskId, "review_required", "context_review_required");

  // Release in-flight check cleanly
  release.resolve();
  await assert.rejects(inFlightPromise, { code: "dsh/result-unknown" });

  // Terminal/closed tasks keep their terminal state and verificationReason=undefined even while host offline
  for (const [taskId, expectedState] of [
    [tCompleted.taskId, "completed"],
    [tFailed.taskId, "failed"],
    [tCancelled.taskId, "cancelled"],
    [tDetached.taskId, "detached"],
    [tDenied.taskId, "denied"],
  ]) {
    const termRes = await f.rpc("get", { taskId });
    assert.ok(parseBotTaskGetResponse(termRes));
    assert.equal(termRes.task.state, expectedState);
    assert.equal(termRes.task.target.hostOnline, false);
    assert.equal(termRes.task.verificationReason, undefined);
    assert.equal(termRes.task.canExecute, false);
    assert.equal(termRes.task.canReconcileStatus, false);
  }

  // Expired task preserves grant_expired even while host offline
  f.clock.time = tConfirming.expiresAt + 1_000;
  const expiredRes = await f.rpc("get", { taskId: tConfirming.taskId });
  assert.equal(expiredRes.task.state, "expired");
  assert.equal(expiredRes.task.target.hostOnline, false);
  assert.equal(expiredRes.task.verificationReason, "grant_expired");
  assert.equal(expiredRes.task.canExecute, false);
  assert.equal(expiredRes.task.canReconcileStatus, false);
});

test("P4-C reconnect event catchup after disconnect/pruning: incremental afterSeq, stale non-zero cursor resetRequired=true, full recovery via afterSeq=0, and seq independence from host sourceSeq", async t => {
  const f = await createWssFixture(t, { taskWrites: false, maxEventsPerTask: 4 });
  const taskA = await f.seedRunningTask({
    hostId: f.hostA, grantEpoch: 5, workspaceId: "ws_a", sessionId: "sess_a1", title: "Catchup Task",
  });

  // Connect WS #1 and read initial events (prepare=1, confirm=2, command_recorded=3, command_receipt=4)
  const ws1 = connectWs(f.url);
  t.after(() => ws1.close());
  await ws1.waitOpen();
  const acc1 = await ws1.handshake(f.client(), INTERACTION_VIEW_CAPS);
  assert.equal(acc1.t, "bot/accepted");

  const initial = await ws1.rpc("bot/task/events", { threadId: f.threadId, taskId: taskA.taskId, afterSeq: 0 });
  assert.equal(initial.ok, true, JSON.stringify(initial));
  assert.ok(parseBotTaskEventsResponse(initial.value));
  assert.equal(initial.value.resetRequired, false);
  assert.deepEqual(initial.value.events.map(e => e.seq), [1, 2, 3, 4]);
  const cursorBeforeDisconnect = initial.value.nextSeq; // 4
  ws1.close();

  // While disconnected, append 2 events with out-of-order / arbitrary host sourceSeq values (still within retention window for afterSeq=4!)
  const d1 = f.ledger.tasks.appendDedupedEvent(f.scope, taskA.taskId, "hostA:evt:alpha", {
    kind: "command_receipt",
    source: "dsh",
    summary: "宿主报告进度 A",
    sessionId: taskA.sessionId,
    phase: "running",
    sourceSeq: 500,
    state: "running",
  });
  const d2 = f.ledger.tasks.appendDedupedEvent(f.scope, taskA.taskId, "hostA:evt:beta", {
    kind: "command_receipt",
    source: "dsh",
    summary: "宿主报告进度 B",
    sessionId: taskA.sessionId,
    phase: "running",
    sourceSeq: 7, // smaller than 500 — proves Bot task seq is completely independent of host sourceSeq!
    state: "running",
  });
  assert.deepEqual(d1, { appended: true, seq: 5 });
  assert.deepEqual(d2, { appended: true, seq: 6 });

  // Reconnect WS #2: incremental catchup from cursorBeforeDisconnect=4 succeeds (retained window is [3, 4, 5, 6], firstRetainedSeq-1 = 2 <= 4).
  const ws2 = connectWs(f.url);
  t.after(() => ws2.close());
  await ws2.waitOpen();
  assert.equal((await ws2.handshake(f.client(), INTERACTION_VIEW_CAPS)).t, "bot/accepted");

  const incremental = await ws2.rpc("bot/task/events", {
    threadId: f.threadId,
    taskId: taskA.taskId,
    afterSeq: cursorBeforeDisconnect,
  });
  assert.equal(incremental.ok, true, JSON.stringify(incremental));
  assert.ok(parseBotTaskEventsResponse(incremental.value));
  assert.equal(incremental.value.resetRequired, false);
  assert.deepEqual(incremental.value.events.map(e => [e.seq, e.sourceSeq]), [
    [5, 500],
    [6, 7],
  ]);
  assert.equal(incremental.value.nextSeq, 6);
  assert.equal(incremental.value.hasMore, false);
  ws2.close();

  // Disconnect again and append 4 more events with varied sourceSeq (0, 9999, 1, undefined) to prune past cursor=4!
  const d3 = f.ledger.tasks.appendDedupedEvent(f.scope, taskA.taskId, "hostA:evt:gamma", {
    kind: "command_receipt", source: "dsh", summary: "进度 C", sessionId: taskA.sessionId, phase: "running", sourceSeq: 0, state: "running",
  });
  const d4 = f.ledger.tasks.appendDedupedEvent(f.scope, taskA.taskId, "hostA:evt:delta", {
    kind: "command_receipt", source: "dsh", summary: "进度 D", sessionId: taskA.sessionId, phase: "running", sourceSeq: 9999, state: "running",
  });
  const d5 = f.ledger.tasks.appendDedupedEvent(f.scope, taskA.taskId, "hostA:evt:epsilon", {
    kind: "command_receipt", source: "dsh", summary: "进度 E", sessionId: taskA.sessionId, phase: "running", sourceSeq: 1, state: "running",
  });
  const d6 = f.ledger.tasks.appendDedupedEvent(f.scope, taskA.taskId, "hostA:evt:zeta", {
    kind: "pending_opened", source: "dsh", summary: "宿主发起了交互提问", sessionId: taskA.sessionId, interactionKey: "ik_evt_z", pendingKind: "question", state: "waiting_answer",
  });
  assert.deepEqual([d3.seq, d4.seq, d5.seq, d6.seq], [7, 8, 9, 10]);

  // Take Host A offline while Node stays online — event catchup must still work purely from Node ledger!
  f.hostOnline.set(f.hostA, false);

  const ws3 = connectWs(f.url);
  t.after(() => ws3.close());
  await ws3.waitOpen();
  assert.equal((await ws3.handshake(f.client(), INTERACTION_VIEW_CAPS)).t, "bot/accepted");

  // Retained window is now [7, 8, 9, 10], firstRetainedSeq=7.
  // Stale non-zero cursor=4 (< firstRetainedSeq - 1 = 6) MUST return resetRequired=true!
  const stale = await ws3.rpc("bot/task/events", {
    threadId: f.threadId,
    taskId: taskA.taskId,
    afterSeq: cursorBeforeDisconnect,
  });
  assert.equal(stale.ok, true, JSON.stringify(stale));
  assert.ok(parseBotTaskEventsResponse(stale.value));
  assert.equal(stale.value.resetRequired, true);
  assert.deepEqual(stale.value.events, []);
  assert.equal(stale.value.nextSeq, 10);
  assert.equal(stale.value.hasMore, false);

  // Full recovery via afterSeq=0 returns the full retained window [7, 8, 9, 10] with monotonic seq independent of sourceSeq.
  const recovered = await ws3.rpc("bot/task/events", {
    threadId: f.threadId,
    taskId: taskA.taskId,
    afterSeq: 0,
  });
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.ok(parseBotTaskEventsResponse(recovered.value));
  assert.equal(recovered.value.resetRequired, false);
  assert.deepEqual(recovered.value.events.map(e => [e.seq, e.sourceSeq]), [
    [7, 0],
    [8, 9999],
    [9, 1],
    [10, undefined],
  ]);
  assert.equal(recovered.value.nextSeq, 10);

  assert.equal(f.counters.discover, 0);
  assert.equal(f.counters.dial, 0);
});

test("P4-C P5 single-writer event seam (appendDedupedEvent): preserves task_events schema, deduplicates replays, prevents resurrection after maxEventsPerTask pruning, advances monotonically on distinct keys, and fails closed on invalid input/scope", async t => {
  const f = createDirectServiceFixture(t, { maxEventsPerTask: 3 });

  // 1) Verify task_events table schema is 100% unchanged: (owner, task_id, seq, kind, data)
  const columns = f.db.prepare("PRAGMA table_info(task_events)").all().map(c => ({
    name: c.name, type: c.type, notnull: c.notnull, pk: c.pk,
  }));
  assert.deepEqual(columns, [
    { name: "owner", type: "TEXT", notnull: 1, pk: 1 },
    { name: "task_id", type: "TEXT", notnull: 1, pk: 2 },
    { name: "seq", type: "INTEGER", notnull: 1, pk: 3 },
    { name: "kind", type: "TEXT", notnull: 1, pk: 0 },
    { name: "data", type: "TEXT", notnull: 1, pk: 0 },
  ]);

  const task1 = await f.prepareTask({ hostId: f.hostA.hostId });
  await f.confirmTask(task1, "allow");
  const task2 = await f.prepareTask({ hostId: f.hostB.hostId });
  await f.confirmTask(task2, "allow");
  // task1 currently has seq [1: task_prepared, 2: task_confirmed]

  // 2) First write for sourceKey_1 appends at seq=3 and persists eventSource dedup record.
  const first = f.service.appendDedupedEvent(
    f.scope,
    task1.taskId,
    "p5:dsh:hostA:evt:1",
    {
      kind: "command_receipt",
      source: "dsh",
      summary: "事件 1",
      sessionId: f.hostA.sessionId,
      phase: "running",
      sourceSeq: 42,
      state: "running",
    },
    f.sources,
  );
  assert.deepEqual(first, { appended: true, seq: 3 });

  // Verify dedup record stored in task_records(owner, 'eventSource', taskHash([taskId, sourceKey]))
  const expectedRecordId = taskHash([task1.taskId, "p5:dsh:hostA:evt:1"]);
  const dedupRow = f.db.prepare("SELECT data FROM task_records WHERE kind='eventSource' AND id=?").get(expectedRecordId);
  assert.ok(dedupRow);
  assert.deepEqual(JSON.parse(String(dedupRow.data)), { seq: 3, taskId: task1.taskId });

  // 3) Repeated replay of the same sourceKey is 100% idempotent (0 duplicate events)
  for (let i = 0; i < 3; i++) {
    const replay = f.service.appendDedupedEvent(
      f.scope,
      task1.taskId,
      "p5:dsh:hostA:evt:1",
      {
        kind: "command_receipt",
        source: "dsh",
        summary: "重复重放事件 1",
        sessionId: f.hostA.sessionId,
        phase: "running",
        sourceSeq: 42,
        state: "running",
      },
      f.sources,
    );
    assert.deepEqual(replay, { appended: false, seq: 3 });
  }
  let rows = f.db.prepare("SELECT seq FROM task_events WHERE task_id=? ORDER BY seq ASC").all(task1.taskId);
  assert.deepEqual(rows.map(r => r.seq), [1, 2, 3]);

  // 4) Append 3 more distinct sourceKeys so maxEventsPerTask=3 PRUNES seq=1, 2, 3!
  assert.deepEqual(
    f.service.appendDedupedEvent(f.scope, task1.taskId, "p5:dsh:hostA:evt:2", {
      kind: "command_receipt", source: "dsh", summary: "事件 2", sessionId: f.hostA.sessionId, phase: "running", sourceSeq: 43, state: "running",
    }, f.sources),
    { appended: true, seq: 4 },
  );
  assert.deepEqual(
    f.service.appendDedupedEvent(f.scope, task1.taskId, "p5:dsh:hostA:evt:3", {
      kind: "command_receipt", source: "dsh", summary: "事件 3", sessionId: f.hostA.sessionId, phase: "running", sourceSeq: 44, state: "running",
    }, f.sources),
    { appended: true, seq: 5 },
  );
  assert.deepEqual(
    f.service.appendDedupedEvent(f.scope, task1.taskId, "p5:dsh:hostA:evt:4", {
      kind: "command_receipt", source: "dsh", summary: "事件 4", sessionId: f.hostA.sessionId, phase: "running", sourceSeq: 45, state: "running",
    }, f.sources),
    { appended: true, seq: 6 },
  );

  // Confirm seq=3 has actually been pruned from task_events!
  rows = f.db.prepare("SELECT seq FROM task_events WHERE task_id=? ORDER BY seq ASC").all(task1.taskId);
  assert.deepEqual(rows.map(r => r.seq), [4, 5, 6]);

  // 5) Replay the PRUNED sourceKey ("p5:dsh:hostA:evt:1"): MUST return { appended: false, seq: 3 } and NEVER resurrect!
  const prunedReplay = f.service.appendDedupedEvent(
    f.scope,
    task1.taskId,
    "p5:dsh:hostA:evt:1",
    {
      kind: "command_receipt",
      source: "dsh",
      summary: "已裁剪旧事实重放",
      sessionId: f.hostA.sessionId,
      phase: "running",
      sourceSeq: 42,
      state: "running",
    },
    f.sources,
  );
  assert.deepEqual(prunedReplay, { appended: false, seq: 3 });
  rows = f.db.prepare("SELECT seq FROM task_events WHERE task_id=? ORDER BY seq ASC").all(task1.taskId);
  assert.deepEqual(rows.map(r => r.seq), [4, 5, 6], "pruned sourceKey must never resurrect into task_events");

  // 6) Distinct sourceKey appends monotonically at lastSeq + 1 (= 7)
  const nextDistinct = f.service.appendDedupedEvent(
    f.scope,
    task1.taskId,
    "p5:dsh:hostA:evt:5",
    {
      kind: "command_receipt",
      source: "dsh",
      summary: "事件 5",
      sessionId: f.hostA.sessionId,
      phase: "completed",
      sourceSeq: 10, // independent of monotonic Bot task seq=7
      state: "completed",
    },
    f.sources,
  );
  assert.deepEqual(nextDistinct, { appended: true, seq: 7 });
  const eventsRes = await f.rpc("events", { taskId: task1.taskId, afterSeq: 0 });
  assert.ok(parseBotTaskEventsResponse(eventsRes));
  assert.deepEqual(eventsRes.events.map(e => e.seq), [5, 6, 7]);
  assert.equal(eventsRes.events[2].sourceSeq, 10);

  // 7) Same sourceKey on a DIFFERENT taskId is isolated (deduped per taskId, not globally)
  const sameKeyOtherTask = f.service.appendDedupedEvent(
    f.scope,
    task2.taskId,
    "p5:dsh:hostA:evt:1",
    { kind: "command_receipt", source: "dsh", summary: "任务2事件", state: "running" },
    f.sources,
  );
  assert.deepEqual(sameKeyOtherTask, { appended: true, seq: 3 });

  // 8) Validation & fail-closed security checks (with atomic rollback on invalid draft!)
  const validDraft = { kind: "command_receipt", source: "dsh", summary: "ok" };
  assert.throws(() => f.service.appendDedupedEvent(f.scope, task1.taskId, "", validDraft, f.sources), { code: "protocol/args-invalid" });
  assert.throws(() => f.service.appendDedupedEvent(f.scope, task1.taskId, "   ", validDraft, f.sources), { code: "protocol/args-invalid" });
  assert.throws(() => f.service.appendDedupedEvent(f.scope, task1.taskId, "k".repeat(257), validDraft, f.sources), { code: "protocol/args-invalid" });
  assert.throws(() => f.service.appendDedupedEvent(f.scope, "bad task id!", "valid_key", validDraft, f.sources), { code: "protocol/args-invalid" });
  assert.throws(
    () => f.service.appendDedupedEvent(f.scope, task1.taskId, "bad_draft_key", { kind: "not_a_kind", source: "dsh", summary: "bad" }, f.sources),
    { code: "protocol/args-invalid" },
  );
  // Confirm invalid draft rolled back atomically (neither task_events nor eventSource written)
  assert.equal(
    f.db.prepare("SELECT 1 FROM task_records WHERE kind='eventSource' AND id=?").get(taskHash([task1.taskId, "bad_draft_key"])),
    undefined,
  );
  assert.deepEqual(
    f.db.prepare("SELECT seq FROM task_events WHERE task_id=? ORDER BY seq ASC").all(task1.taskId).map(r => r.seq),
    [5, 6, 7],
  );

  // Scope isolation & assertAccess fence
  assert.throws(
    () => f.service.appendDedupedEvent({ ...f.scope, accountId: "acc_other" }, task1.taskId, "k_cross", validDraft, f.sources),
    { code: "permission/denied" },
  );
  assert.throws(
    () => f.service.appendDedupedEvent(f.scope, "task_nonexistent", "k_missing", validDraft, f.sources),
    { code: "permission/denied" },
  );
  f.clock.allowed = false;
  assert.throws(
    () => f.service.appendDedupedEvent(f.scope, task1.taskId, "k_revoked", validDraft, f.sources),
    /revoked/,
  );
});
