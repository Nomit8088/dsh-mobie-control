import assert from "node:assert/strict";
import { randomBytes, sign, verify } from "node:crypto";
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
  BOT_CAP_TASK_INTERACTIONS,
  BOT_CAP_THREADS,
  BOT_SHARED_GROUP_ANCHOR,
  BOT_TASK_PATH,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_BOT_NODE_TASK_LEASES_PATH,
  b64urlEncode,
  botMainThreadId,
  botTaskProofSigningBytes,
  botTaskSigningBytes,
  computeBotBindingId,
  encodeBotFrame,
  parseBotContextV1,
  parseBotServerFrame,
  parseBotTaskEventsResponse,
  parseBotTaskGetResponse,
  parseBotTaskHello,
  parseBotTaskListResponse,
  parseBotTaskOffer,
  trustKeyWindows,
} from "@dsh-mobile/protocol";
import { TaskJournal, taskHash } from "@dsh-mobile/protocol/task-journal";
import {
  BotAdmissionController,
  BotAppHandshakeClient,
  BotLedger,
  BotPlatformSync,
  BotWssServer,
  createBotRuntimeServer,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  projectUserBotDescriptor,
  signBotEnvelope,
} from "../lib/index.js";
import { BotDshDispatch } from "../lib/dsh-dispatch.js";
import { createDshTaskPendingReader } from "../lib/dsh-task-call.js";
import { requestDshTask } from "../lib/dsh-task-client.js";
import { ALL_DSH_TASK_ACTIONS, dshTaskActions, validateBotRuntimeConfig } from "../lib/config.js";
import { TaskCommands } from "../lib/task-command.js";
import { TaskService } from "../lib/task-service.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

const VIEW_ONLY_CAPS = [
  BOT_CAP_CORE,
  BOT_CAP_THREADS,
  BOT_CAP_SKILLS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_VIEW,
];

const INTERACTION_VIEW_CAPS = [...VIEW_ONLY_CAPS, BOT_CAP_TASK_INTERACTIONS];
const ALL_CAPS_WITH_INTERACTIONS = [...INTERACTION_VIEW_CAPS, BOT_CAP_TASKS_EXECUTE];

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

function createDirectServiceFixture(t) {
  const scope = {
    platformId: "plat_p4b",
    nodeId: "bn_0123456789abcdef0123456789abcdef",
    accountId: "acc_owner1",
    botId: "bot_p4b",
    spaceId: "space_dev1",
    threadId: "main:bot_p4b:acc_owner1",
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
    title: "Host B Unbound WS",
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
  const clock = { time: 100_000, allowed: true };
  messages.set("m1", {
    messageId: "m1",
    threadId: scope.threadId,
    spaceId: scope.spaceId,
    sourceRevision: 1,
    source: "human",
    text: "Inspect build status and report findings.",
  });

  const sources = {
    assertAccess() { if (!clock.allowed) throw new Error("revoked"); },
    async readMessage(id) { return messages.get(id) ?? null; },
    matchesSnapshot(items, target) {
      return items.every(m => isDeepStrictEqual(m, messages.get(m.messageId)))
        && directory.some(c => isDeepStrictEqual(c, target));
    },
    async discover(filter) {
      return directory.filter(c =>
        (!filter.hostId || c.hostId === filter.hostId)
        && (!filter.workspaceId || c.workspaceId === filter.workspaceId)
        && (!filter.sessionId || c.sessionId === filter.sessionId));
    },
  };

  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const service = new TaskService({ db, now: () => clock.time });
  const journal = new TaskJournal(db);
  const rawCommands = new TaskCommands(journal, service);
  const commands = {
    send: (taskId, call) => rawCommands.send(scope, taskId, sources, call),
    status: (ref, lookup) => rawCommands.status(scope, ref, sources, lookup),
  };

  const viewCtx = ({
    tasksViewSupported = true,
    taskInteractionsSupported = true,
    canExecute = false,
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

  const prepareAndConfirm = async ({ hostId = hostA.hostId, actions = ["inspect"] } = {}) => {
    const resolved = await rpc("resolve", { hostId, messageIds: ["m1"] });
    const routeId = resolved.routes[0].routeId;
    const built = await rpc("context/build", { operationId: nextOp("bld"), routeId, messageIds: ["m1"] });
    const prepared = await rpc("prepare", {
      operationId: nextOp("prep"), routeId, contextId: built.contextId, actions,
    });
    await rpc("confirm", {
      operationId: nextOp("conf"),
      taskId: prepared.taskId,
      previewId: prepared.previewId,
      digest: prepared.digest,
      decision: "allow",
    });
    return { routeId, contextId: built.contextId, ...prepared };
  };

  return { db, service, journal, commands, scope, hostA, hostB, hosts, clock, sources, viewCtx, rpc, prepareAndConfirm, nextOp };
}

async function createWssFixture(t, { taskWrites = false, includeSharedGroup = false, pendingReader } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bot-p4b-interactions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledgerPath = join(dir, "ledger.sqlite");
  const clock = { now: Date.now() };
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_p4b";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_p4b";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const groupLeaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const hostA = "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const spaceId = `space_${randomBytes(16).toString("hex")}`;
  const threadId = botMainThreadId(botId, accountId);

  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, clock.now).keyset;
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };

  const makeIdentity = ({ targetBotId = botId, lId = leaseId, groupScope } = {}) => {
    const bId = computeBotBindingId(
      {
        platformId, platformOrigin, nodeId, botId: targetBotId, accountId,
        registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint,
        ...(groupScope ? { groupScope } : {}),
      },
      nodeSha256Hex,
    );
    const binding = {
      schemaVersion: 1, platformId, platformOrigin, nodeId, botId: targetBotId, accountId,
      registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint,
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
        schemaVersion: 1, nodeId, botId: targetBotId, accountId, registrationId,
        deviceId, leaseId: lId, loginSessionId, deviceKeyFingerprint: deviceKey.fingerprint,
        authEpoch, policyRevision: 1, issuedAt: clock.now - 1_000,
        expiresAt: clock.now + 3_600_000, loginAbsoluteExpiresAt: clock.now + 86_400_000,
        ...(groupScope ? { groupScope } : {}),
      },
    }, gatewayKey.privateKey);
    return { binding, signedLease, deviceKey };
  };

  const primary = makeIdentity();
  const sharedGroupId = `grp_${b64urlEncode(randomBytes(16))}`;
  const sharedGroupScope = { groupId: sharedGroupId, groupEpoch: 1, memberEpoch: 1 };
  const groupSession = makeIdentity({ targetBotId: BOT_SHARED_GROUP_ANCHOR, lId: groupLeaseId, groupScope: sharedGroupScope });

  let hostAGrant = 5;
  let policyRev = 1;
  const buildPolicy = () => signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, policyRevision: policyRev++, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: clock.now - 1_000, expiresAt: clock.now + 3_600_000,
      bots: [
        { botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] },
      ],
      accountPolicies: [
        {
          accountId, status: "enabled",
          permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true, multiUserGroups: true },
          allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
          dshHosts: hostAGrant !== null ? [{
            hostId: hostA, displayName: "Dev Mac A", displayAlias: "Studio A",
            tailnetEndpoint: "wss://host-a.ts.net:3780/mobile/bot-v1",
            tlsSpkiSha256B64: "A".repeat(43), grantEpoch: hostAGrant,
          }] : [],
        },
      ],
      grants: [
        { botId, accountId, role: "user", status: "enabled", grantEpoch: 1 },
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
    bots: [{ botId, displayName: "P4B Bot", ownerAccountId: accountId }],
    dshDispatch: { enabled: true, taskWrites },
    skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] },
  });

  const ledger = new BotLedger(ledgerPath, { now: () => clock.now });
  t.after(() => ledger.close());
  const seedCmd = {
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1,
    issuedAt: clock.now, expiresAt: clock.now + 60_000,
    change: { type: "upsert", displayName: "P4B Bot", avatar: null },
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
      googleConnector: false, dshDispatch: true, multiUserGroups: true,
    }),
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

  const fakeSync = { getTrustedTime: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }) };
  const dshDispatch = new BotDshDispatch({
    admission, ledger, nodeKeyPair: nodeKey,
    dial: async () => { throw new Error("unexpected raw dial"); },
    issueLease: async () => { throw new Error("unexpected v1 lease"); },
    taskSync: () => fakeSync,
    taskWrites,
    taskActions: dshTaskActions(config),
  });

  const pendingReaderCalls = [];
  let activePendingReader = pendingReader ?? null;
  const server = new BotWssServer({
    admission, engine, ledger, sandbox: {}, host: "127.0.0.1", port: 0, now: () => clock.now,
    dshDispatch,
    dshTaskWrites: taskWrites,
    createTaskPendingReader: ({ session, scope, authorize, signal }) => async target => {
      pendingReaderCalls.push({ target, signal, sessionBotId: session.botId, scopeThreadId: scope.threadId });
      if (!activePendingReader) return null;
      return await activePendingReader({ session, scope, authorize, signal, target });
    },
  });
  const { url } = await server.listen();
  t.after(async () => { dshDispatch.close(); await server.close(); });

  const scope = {
    platformId, nodeId, accountId, botId, threadId, spaceId, deviceId,
    deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
  };

  const seedAuthorizedTask = async (sessionId = "sess_a1") => {
    const msgId = `m_${randomBytes(4).toString("hex")}`;
    const text = "Check repository tests without modifying files.";
    texts.set(`${accountId}:${threadId}:${msgId}`, text);
    ledger.rememberTaskInput(scope, msgId, text);
    const rev = ledger.getDshDispatchSettings(botId, accountId).revision;
    const setupSources = {
      assertAccess() {},
      async readMessage(id) {
        const raw = texts.get(`${accountId}:${threadId}:${id}`) ?? null;
        return raw ? ledger.taskInput(scope, id, raw) : null;
      },
      async discover() {
        return [{
          hostId: hostA, projectId: "demo", versionFamily: "default", workspaceId: "ws_a",
          ...(sessionId ? { sessionId } : {}),
          title: "Host A WS", registered: true, archived: false, online: true, running: false,
          environmentRevision: 0, catalogRevision: 0, grantEpoch: hostAGrant, policyRevision: 1,
          switchRevision: rev, enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [],
          connectorRevisions: {}, expiresAt: clock.now + 600_000,
        }];
      },
    };
    const r = await ledger.tasks.handle(scope, "bot/task/resolve", { hostId: hostA, messageIds: [msgId] }, setupSources);
    const routeId = r.routes[0].routeId;
    const b = await ledger.tasks.handle(scope, "bot/task/context/build", { operationId: `b_${msgId}`, routeId, messageIds: [msgId] }, setupSources);
    const p = await ledger.tasks.handle(scope, "bot/task/prepare", {
      operationId: `p_${msgId}`, routeId, contextId: b.contextId, actions: ["inspect"],
    }, setupSources);
    await ledger.tasks.handle(scope, "bot/task/confirm", {
      operationId: `c_${msgId}`, taskId: p.taskId, previewId: p.previewId, digest: p.digest, decision: "allow",
    }, setupSources);
    return { taskId: p.taskId, contextId: b.contextId, sessionId };
  };

  const clientFor = identity => new BotAppHandshakeClient({
    binding: identity.binding,
    lease: identity.signedLease,
    deviceKeyPair: identity.deviceKey,
    time: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }),
  });

  return {
    url, clock, ledger, dshDispatch, server, scope, botId, accountId, threadId, hostA,
    primary, groupSession, pendingReaderCalls, clientFor, seedAuthorizedTask,
    setPendingReader(fn) { activePendingReader = fn; },
    setHostAGrant(next) {
      hostAGrant = next;
      currentPolicy = buildPolicy();
      dshDispatch.enforcePolicy();
    },
  };
}

test("P4-B handshake: negotiates BOT_CAP_TASK_INTERACTIONS + taskInteractions=true with taskWrites=false, requires tasksView, excludes shared groups, preserves backward compatibility, and rejects approval/question respond RPCs", async t => {
  const f = await createWssFixture(t, { taskWrites: false, includeSharedGroup: true });
  const seeded = await f.seedAuthorizedTask("sess_a1");

  // Pre-seed an open approval hint directly so we can verify legacy clients receive pendingHints: []
  f.ledger.tasks.syncPendingHints(f.scope, seeded.taskId, [{
    taskId: seeded.taskId,
    sessionId: "sess_a1",
    kind: "approval",
    interactionKey: "ik_preseeded_1",
    state: "open",
    expiresAt: f.clock.now + 120_000,
  }]);

  // 1) Modern client with BOT_CAP_TASK_INTERACTIONS while taskWrites=false
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(f.clientFor(f.primary), ALL_CAPS_WITH_INTERACTIONS);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.ok(parseBotContextV1(acc.context), "BotContextV1 with taskInteractions must validate");
  assert.equal(acc.context.tasks, true);
  assert.equal(acc.context.tasksView, true);
  assert.equal(acc.context.taskInteractions, true);
  assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASK_INTERACTIONS), true);
  assert.equal(acc.context.tasksExecute, undefined);
  assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE), false);

  // Never accept approval/respond or question/respond RPCs on bot-runtime
  for (const forbidden of [
    "approval/respond",
    "question/respond",
    "bot/task/approval/respond",
    "bot/task/question/respond",
  ]) {
    const wsBad = connectWs(f.url);
    t.after(() => wsBad.close());
    await wsBad.waitOpen();
    const a = await wsBad.handshake(f.clientFor(f.primary), INTERACTION_VIEW_CAPS);
    assert.equal(a.t, "bot/accepted");
    wsBad.send({ t: "req", id: "forbid_1", method: forbidden, args: { threadId: f.threadId, taskId: seeded.taskId } });
    const errFrame = await wsBad.waitForFrame(fr => fr.t === "error" || (fr.t === "res" && fr.id === "forbid_1"));
    assert.equal(errFrame.t === "error" || errFrame.ok === false, true, `${forbidden} must be rejected`);
    wsBad.close();
  }

  // 2) Client offering BOT_CAP_TASK_INTERACTIONS WITHOUT BOT_CAP_TASKS_VIEW must NOT receive taskInteractions
  const wsNoView = connectWs(f.url);
  t.after(() => wsNoView.close());
  await wsNoView.waitOpen();
  const noViewAcc = await wsNoView.handshake(f.clientFor(f.primary), [
    BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS,
    BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASK_INTERACTIONS,
  ]);
  assert.equal(noViewAcc.t, "bot/accepted");
  assert.ok(parseBotContextV1(noViewAcc.context));
  assert.equal(noViewAcc.context.tasksView, undefined);
  assert.equal(noViewAcc.context.taskInteractions, undefined);
  assert.equal(noViewAcc.context.negotiatedCaps.includes(BOT_CAP_TASK_INTERACTIONS), false);
  wsNoView.close();

  // 3) Shared group session cannot negotiate BOT_CAP_TASK_INTERACTIONS
  const wsGroup = connectWs(f.url);
  t.after(() => wsGroup.close());
  await wsGroup.waitOpen();
  const grpAcc = await wsGroup.handshake(f.clientFor(f.groupSession), [
    BOT_CAP_CORE, BOT_CAP_GROUPS, BOT_CAP_MULTI_USER_GROUPS,
    BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASK_INTERACTIONS,
  ]);
  assert.equal(grpAcc.t, "bot/accepted");
  assert.equal(grpAcc.context.taskInteractions, undefined);
  assert.equal(grpAcc.context.negotiatedCaps.includes(BOT_CAP_TASK_INTERACTIONS), false);
  wsGroup.close();

  // 4) Backward compatibility: P4-A client omitting BOT_CAP_TASK_INTERACTIONS receives pendingHints: [] and never invokes reader
  const wsLegacy = connectWs(f.url);
  t.after(() => wsLegacy.close());
  await wsLegacy.waitOpen();
  const legacyAcc = await wsLegacy.handshake(f.clientFor(f.primary), VIEW_ONLY_CAPS);
  assert.equal(legacyAcc.t, "bot/accepted");
  assert.equal(legacyAcc.context.tasksView, true);
  assert.equal(legacyAcc.context.taskInteractions, undefined);
  assert.equal(legacyAcc.context.negotiatedCaps.includes(BOT_CAP_TASK_INTERACTIONS), false);

  f.setPendingReader(async () => {
    throw new Error("legacy client without BOT_CAP_TASK_INTERACTIONS must not call pending reader");
  });
  const legacyGet = await wsLegacy.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  assert.equal(legacyGet.ok, true, JSON.stringify(legacyGet));
  assert.ok(parseBotTaskGetResponse(legacyGet.value));
  assert.deepEqual(legacyGet.value.pendingHints, []);
  assert.equal(f.pendingReaderCalls.length, 0);

  // P2-2: P4-A client reading bot/task/events receives events with interactionKey & pendingKind stripped,
  // while P4-B client reading the same task sees full interactionKey & pendingKind.
  const legacyEvents = await wsLegacy.rpc("bot/task/events", { threadId: f.threadId, taskId: seeded.taskId, afterSeq: 0 });
  assert.equal(legacyEvents.ok, true, JSON.stringify(legacyEvents));
  assert.ok(parseBotTaskEventsResponse(legacyEvents.value));
  const legacyPendingEvt = legacyEvents.value.events.find(e => e.kind === "pending_opened");
  assert.ok(legacyPendingEvt, "pending_opened event must exist in timeline");
  assert.equal(Object.hasOwn(legacyPendingEvt, "interactionKey"), false, "P4-A client must not receive interactionKey");
  assert.equal(Object.hasOwn(legacyPendingEvt, "pendingKind"), false, "P4-A client must not receive pendingKind");

  const modernEvents = await ws.rpc("bot/task/events", { threadId: f.threadId, taskId: seeded.taskId, afterSeq: 0 });
  assert.equal(modernEvents.ok, true);
  const modernPendingEvt = modernEvents.value.events.find(e => e.kind === "pending_opened");
  assert.equal(modernPendingEvt.interactionKey, "ik_preseeded_1");
  assert.equal(modernPendingEvt.pendingKind, "approval");

  wsLegacy.close();
});

test("P4-B syncPendingHints & projection: waiting_approval/waiting_answer, idempotent polling, pending_opened/pending_closed events, read-time expiry, monotonic non-reusable interactionKeys, zero-body strictness, and 64-hint cap", async t => {
  const f = createDirectServiceFixture(t);
  const task = await f.prepareAndConfirm({ hostId: f.hostA.hostId });
  const sid = f.hostA.sessionId;

  // Move task command into running phase so we can observe transitions running <-> waiting_* <-> running.
  await f.commands.send(task.taskId, async command => ({
    requestId: f.journal.status(command).requestId,
    phase: "running",
    sessionId: sid,
    turnId: "turn_1",
    sourceSeq: 2,
  }));

  // 1) Strict zero-content & coordinate validation rejects pendingId / sensitive bodies / wrong ids / duplicates
  const badPayloads = [
    [{ taskId: task.taskId, sessionId: sid, kind: "approval", interactionKey: "ik_bad_1", state: "open", pendingId: "p_secret" }],
    [{ taskId: task.taskId, sessionId: sid, kind: "approval", interactionKey: "ik_bad_2", state: "open", commandText: "rm -rf /" }],
    [{ taskId: task.taskId, sessionId: sid, kind: "question", interactionKey: "ik_bad_3", state: "open", questions: [] }],
    [{ taskId: "task_other", sessionId: sid, kind: "approval", interactionKey: "ik_bad_4", state: "open" }],
    [{ taskId: task.taskId, sessionId: "sess_other", kind: "approval", interactionKey: "ik_bad_5", state: "open" }],
    [
      { taskId: task.taskId, sessionId: sid, kind: "approval", interactionKey: "ik_dup", state: "open" },
      { taskId: task.taskId, sessionId: sid, kind: "approval", interactionKey: "ik_dup", state: "open" },
    ],
  ];
  for (const payload of badPayloads) {
    assert.throws(
      () => f.service.syncPendingHints(f.scope, task.taskId, payload, f.sources),
      { code: "protocol/args-invalid" },
    );
  }

  // Unbound task (no sessionId) fails closed
  const unbound = await f.prepareAndConfirm({ hostId: f.hostB.hostId });
  assert.throws(
    () => f.service.syncPendingHints(f.scope, unbound.taskId, [], f.sources),
    { code: "dsh/target-changed" },
  );

  // 2) Open question -> waiting_answer + pending_opened event
  f.clock.time += 100;
  const qHint = {
    taskId: task.taskId,
    sessionId: sid,
    kind: "question",
    interactionKey: "ik_q1",
    state: "open",
    expiresAt: f.clock.time + 10_000,
  };
  const syncedQ = f.service.syncPendingHints(f.scope, task.taskId, [qHint], f.sources);
  assert.deepEqual(syncedQ, [qHint]);

  let detail = await f.rpc("get", { taskId: task.taskId });
  assert.ok(parseBotTaskGetResponse(detail));
  assert.equal(detail.task.state, "waiting_answer");
  assert.equal(detail.task.summary, "等待回答提问，请前往原工作台核对原问题");
  assert.deepEqual(detail.pendingHints, [qHint]);

  let ev = await f.rpc("events", { taskId: task.taskId, afterSeq: 0 });
  assert.ok(parseBotTaskEventsResponse(ev));
  const lastAfterQ = ev.events[ev.events.length - 1];
  assert.equal(lastAfterQ.kind, "pending_opened");
  assert.equal(lastAfterQ.source, "dsh");
  assert.equal(lastAfterQ.interactionKey, "ik_q1");
  assert.equal(lastAfterQ.pendingKind, "question");
  assert.equal(lastAfterQ.state, "waiting_answer");
  assert.equal(lastAfterQ.summary, "宿主发起了交互提问");
  const seqAfterQ = ev.nextSeq;

  // 3) Repeated identical snapshot is 100% idempotent (0 new events)
  f.clock.time += 100;
  f.service.syncPendingHints(f.scope, task.taskId, [qHint], f.sources);
  ev = await f.rpc("events", { taskId: task.taskId, afterSeq: seqAfterQ });
  assert.deepEqual(ev.events, []);
  assert.equal(ev.nextSeq, seqAfterQ);

  // Transition open -> continued is still live and appends 0 duplicate pending_opened events
  const qContinued = { ...qHint, state: "continued" };
  f.service.syncPendingHints(f.scope, task.taskId, [qContinued], f.sources);
  ev = await f.rpc("events", { taskId: task.taskId, afterSeq: seqAfterQ });
  assert.deepEqual(ev.events, []);

  // 4) Open approval alongside question -> approval takes precedence -> waiting_approval + pending_opened
  f.clock.time += 100;
  const aHint = {
    taskId: task.taskId,
    sessionId: sid,
    kind: "approval",
    interactionKey: "ik_a1",
    state: "open",
    expiresAt: f.clock.time + 5_000,
  };
  f.service.syncPendingHints(f.scope, task.taskId, [qContinued, aHint], f.sources);
  detail = await f.rpc("get", { taskId: task.taskId });
  assert.ok(parseBotTaskGetResponse(detail));
  assert.equal(detail.task.state, "waiting_approval");
  assert.equal(detail.task.summary, "等待审批，请前往原工作台或待办卡核对");
  assert.equal(detail.pendingHints.length, 2);

  ev = await f.rpc("events", { taskId: task.taskId, afterSeq: seqAfterQ });
  assert.equal(ev.events.length, 1);
  assert.equal(ev.events[0].kind, "pending_opened");
  assert.equal(ev.events[0].interactionKey, "ik_a1");
  assert.equal(ev.events[0].pendingKind, "approval");
  assert.equal(ev.events[0].state, "waiting_approval");
  assert.equal(ev.events[0].summary, "宿主发起了审批请求");
  const seqAfterA = ev.nextSeq;

  // Verify zero sensitive keys in persisted SQLite record
  const rawStored = f.db.prepare("SELECT data FROM task_records WHERE kind='pendingHints' AND id=?").get(task.taskId);
  assert.ok(rawStored);
  assert.equal(String(rawStored.data).includes("pendingId"), false);
  assert.equal(String(rawStored.data).includes("commandText"), false);

  // 5) Read-time expiry re-evaluation: advance clock past aHint.expiresAt (still before qContinued.expiresAt)
  // WITHOUT calling syncPendingHints: aHint must project as 'expired' (NEVER 'open'), so task drops to waiting_answer!
  f.clock.time = aHint.expiresAt;
  detail = await f.rpc("get", { taskId: task.taskId });
  assert.ok(parseBotTaskGetResponse(detail));
  const projectedA = detail.pendingHints.find(h => h.interactionKey === "ik_a1");
  assert.equal(projectedA.state, "expired", "expired open hint must project as expired on read");
  assert.equal(detail.task.state, "waiting_answer");

  // 6) Syncing settled for ik_q1 and letting ik_a1 materialize as expired (even if stale open arrives!)
  const aStaleExtended = { ...aHint, state: "open", expiresAt: f.clock.time + 99_000 };
  const qSettled = { ...qContinued, state: "settled" };
  f.service.syncPendingHints(f.scope, task.taskId, [qSettled, aStaleExtended], f.sources);
  ev = await f.rpc("events", { taskId: task.taskId, afterSeq: seqAfterA });
  assert.equal(ev.events.length, 2);
  assert.deepEqual(ev.events.map(e => [e.kind, e.interactionKey, e.pendingKind]), [
    ["pending_closed", "ik_q1", "question"],
    ["pending_closed", "ik_a1", "approval"],
  ]);
  assert.match(ev.events[0].summary, /已处理/);
  assert.match(ev.events[1].summary, /已过期/);
  const seqAfterClosed = ev.nextSeq;

  detail = await f.rpc("get", { taskId: task.taskId });
  assert.equal(detail.task.state, "running");
  assert.equal(detail.pendingHints.find(h => h.interactionKey === "ik_q1").state, "settled");
  assert.equal(detail.pendingHints.find(h => h.interactionKey === "ik_a1").state, "expired");

  // 7) MONOTONIC NON-REUSABLE interactionKey RULE:
  // Stale incoming open/continued hints with already-closed interactionKeys MUST NOT reopen them and emit 0 events!
  f.clock.time += 100;
  f.service.syncPendingHints(f.scope, task.taskId, [
    { taskId: task.taskId, sessionId: sid, kind: "question", interactionKey: "ik_q1", state: "open", expiresAt: f.clock.time + 60_000 },
    { taskId: task.taskId, sessionId: sid, kind: "approval", interactionKey: "ik_a1", state: "continued", expiresAt: f.clock.time + 60_000 },
  ], f.sources);
  detail = await f.rpc("get", { taskId: task.taskId });
  assert.equal(detail.task.state, "running");
  assert.equal(detail.pendingHints.find(h => h.interactionKey === "ik_q1").state, "settled");
  assert.equal(detail.pendingHints.find(h => h.interactionKey === "ik_a1").state, "expired");
  ev = await f.rpc("events", { taskId: task.taskId, afterSeq: seqAfterClosed });
  assert.deepEqual(ev.events, []);

  // 8) Vanished open hint from authoritative empty snapshot -> emits pending_closed and stays non-reopenable!
  f.clock.time += 100;
  const vanishHint = {
    taskId: task.taskId, sessionId: sid, kind: "approval", interactionKey: "ik_vanish",
    state: "open", expiresAt: f.clock.time + 60_000,
  };
  f.service.syncPendingHints(f.scope, task.taskId, [vanishHint], f.sources);
  detail = await f.rpc("get", { taskId: task.taskId });
  assert.equal(detail.task.state, "waiting_approval");

  f.clock.time += 100;
  f.service.syncPendingHints(f.scope, task.taskId, [], f.sources);
  detail = await f.rpc("get", { taskId: task.taskId });
  assert.equal(detail.task.state, "running");
  assert.equal(detail.pendingHints.find(h => h.interactionKey === "ik_vanish").state, "cancelled");
  assert.notEqual(detail.pendingHints.find(h => h.interactionKey === "ik_vanish").state, "settled");
  ev = await f.rpc("events", { taskId: task.taskId, afterSeq: seqAfterClosed });
  assert.deepEqual(ev.events.map(e => [e.kind, e.interactionKey]), [
    ["pending_opened", "ik_vanish"],
    ["pending_closed", "ik_vanish"],
  ]);
  const seqAfterVanish = ev.nextSeq;

  // Stale open for vanished key cannot reopen it
  f.service.syncPendingHints(f.scope, task.taskId, [vanishHint], f.sources);
  detail = await f.rpc("get", { taskId: task.taskId });
  assert.equal(detail.task.state, "running");
  assert.equal(detail.pendingHints.find(h => h.interactionKey === "ik_vanish").state, "cancelled");
  assert.deepEqual((await f.rpc("events", { taskId: task.taskId, afterSeq: seqAfterVanish })).events, []);

  // 9) Revoked and cancelled terminal states also cannot be reopened
  for (const [key, termState] of [["ik_rev", "revoked"], ["ik_can", "cancelled"]]) {
    f.clock.time += 10;
    const openH = { taskId: task.taskId, sessionId: sid, kind: "question", interactionKey: key, state: "open", expiresAt: f.clock.time + 30_000 };
    f.service.syncPendingHints(f.scope, task.taskId, [openH], f.sources);
    f.service.syncPendingHints(f.scope, task.taskId, [{ ...openH, state: termState }], f.sources);
    f.service.syncPendingHints(f.scope, task.taskId, [openH], f.sources);
    const d = await f.rpc("get", { taskId: task.taskId });
    assert.equal(d.pendingHints.find(h => h.interactionKey === key).state, termState);
  }

  // 10) 64-hint retention cap: retains all live hints + most recent closed hints, strictly <= 64
  for (let i = 0; i < 70; i++) {
    f.clock.time += 1;
    const key = `ik_bulk_${String(i).padStart(3, "0")}`;
    f.service.syncPendingHints(f.scope, task.taskId, [{
      taskId: task.taskId, sessionId: sid, kind: "question", interactionKey: key, state: "settled",
    }], f.sources);
  }
  const liveAfterBulk = {
    taskId: task.taskId, sessionId: sid, kind: "approval", interactionKey: "ik_live_final",
    state: "open", expiresAt: f.clock.time + 60_000,
  };
  const retained = f.service.syncPendingHints(f.scope, task.taskId, [liveAfterBulk], f.sources);
  assert.equal(retained.length, 64);
  assert.equal(retained[0].interactionKey, "ik_live_final");
  assert.equal(retained[0].state, "open");
  assert.ok(retained.some(h => h.interactionKey === "ik_bulk_069"), "most recent closed hint retained");
  assert.equal(retained.some(h => h.interactionKey === "ik_bulk_000"), false, "oldest closed hints pruned past 64");

  detail = await f.rpc("get", { taskId: task.taskId });
  assert.ok(parseBotTaskGetResponse(detail));
  assert.equal(detail.pendingHints.length, 64);
  assert.equal(detail.task.state, "waiting_approval");

  // 11) Unverified command (verifying) and terminal command (completed) NEVER project waiting_approval even if a live hint exists
  const fVerify = createDirectServiceFixture(t);
  const tVerify = await fVerify.prepareAndConfirm({ hostId: fVerify.hostA.hostId });
  await fVerify.commands.send(tVerify.taskId, async command => ({
    requestId: fVerify.journal.status(command).requestId,
    phase: "accepted",
    sessionId: fVerify.hostA.sessionId,
  }));
  fVerify.service.syncPendingHints(fVerify.scope, tVerify.taskId, [{
    taskId: tVerify.taskId,
    sessionId: fVerify.hostA.sessionId,
    kind: "approval",
    interactionKey: "ik_during_verifying",
    state: "open",
    expiresAt: fVerify.clock.time + 60_000,
  }], fVerify.sources);
  const verifyDetail = await fVerify.rpc("get", { taskId: tVerify.taskId });
  assert.ok(parseBotTaskGetResponse(verifyDetail));
  assert.equal(verifyDetail.task.state, "verifying");
  assert.equal(verifyDetail.task.needsVerification, true);
  assert.equal(verifyDetail.pendingHints.length, 1);

  const cmd = detail.commands[0];
  await f.commands.status(
    { taskId: task.taskId, commandId: cmd.commandId, requestId: cmd.requestId },
    async () => ({ requestId: cmd.requestId, phase: "completed", sessionId: sid, turnId: "turn_1", sourceSeq: 9 }),
  );
  let terminalReaderCalls = 0;
  detail = await f.rpc("get", { taskId: task.taskId }, {
    view: f.viewCtx({
      readPendingHints: async () => {
        terminalReaderCalls++;
        return [];
      },
    }),
  });
  assert.equal(detail.task.state, "completed");
  assert.equal(terminalReaderCalls, 0, "P2-5: completed task must skip readPendingHints");
  const seqBeforeTerminalSync = detail.task.lastSeq;
  assert.throws(
    () => f.service.syncPendingHints(f.scope, task.taskId, [{
      taskId: task.taskId, sessionId: sid, kind: "approval", interactionKey: "ik_after_complete", state: "open",
    }], f.sources),
    { code: "dsh/target-changed" },
  );
  assert.equal((await f.rpc("events", { taskId: task.taskId, afterSeq: seqBeforeTerminalSync })).events.length, 0);

  // P2-5: expired task skips readPendingHints and rejects syncPendingHints without mutating hints/events
  const fExp = createDirectServiceFixture(t);
  const tExp = await fExp.prepareAndConfirm({ hostId: fExp.hostA.hostId });
  fExp.clock.time = tExp.expiresAt;
  let expiredReaderCalls = 0;
  const expDetail = await fExp.rpc("get", { taskId: tExp.taskId }, {
    view: fExp.viewCtx({
      readPendingHints: async () => {
        expiredReaderCalls++;
        return [{
          taskId: tExp.taskId, sessionId: fExp.hostA.sessionId, kind: "approval",
          interactionKey: "ik_after_expire", state: "open",
        }];
      },
    }),
  });
  assert.ok(parseBotTaskGetResponse(expDetail));
  assert.equal(expDetail.task.state, "expired");
  assert.equal(expiredReaderCalls, 0, "P2-5: expired task must skip readPendingHints");
  const seqBeforeExpiredSync = expDetail.task.lastSeq;
  assert.throws(
    () => fExp.service.syncPendingHints(fExp.scope, tExp.taskId, [{
      taskId: tExp.taskId, sessionId: fExp.hostA.sessionId, kind: "approval",
      interactionKey: "ik_after_expire", state: "open",
    }], fExp.sources),
    { code: "dsh/target-changed" },
  );
  assert.equal((await fExp.rpc("events", { taskId: tExp.taskId, afterSeq: seqBeforeExpiredSync })).events.length, 0);

  // 12) Scope isolation: another account/thread cannot syncPendingHints on this task
  assert.throws(
    () => f.service.syncPendingHints({ ...f.scope, accountId: "acc_other" }, task.taskId, [], f.sources),
    { code: "permission/denied" },
  );
});

test("P4-B WSS bot/task/get integration: live polling with taskWrites=false, offline/error degradation, malformed payload rejection, host revocation and switchRevision fencing never sync late hints", async t => {
  const f = await createWssFixture(t, { taskWrites: false });
  const seeded = await f.seedAuthorizedTask("sess_a1");

  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(f.clientFor(f.primary), INTERACTION_VIEW_CAPS);
  assert.equal(acc.t, "bot/accepted");
  assert.equal(acc.context.taskInteractions, true);
  assert.equal(acc.context.tasksExecute, undefined);

  // 1) Live poll returns open approval -> bot/task/get & bot/task/list project waiting_approval + pending_opened event
  const liveApproval = {
    taskId: seeded.taskId,
    sessionId: "sess_a1",
    kind: "approval",
    interactionKey: "ik_wss_1",
    state: "open",
    expiresAt: f.clock.now + 60_000,
  };
  f.setPendingReader(async ({ target }) => {
    assert.deepEqual(target, {
      taskId: seeded.taskId,
      hostId: f.hostA,
      sessionId: "sess_a1",
      bindingRevision: 1,
    });
    return [liveApproval];
  });

  const get1 = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  assert.equal(get1.ok, true, JSON.stringify(get1));
  assert.ok(parseBotTaskGetResponse(get1.value));
  assert.equal(get1.value.task.state, "waiting_approval");
  assert.equal(get1.value.task.summary, "等待审批，请前往原工作台或待办卡核对");
  assert.deepEqual(get1.value.pendingHints, [liveApproval]);

  // bot/task/list also reflects persisted waiting_approval state without extra host reads
  const callsBeforeList = f.pendingReaderCalls.length;
  const listRes = await ws.rpc("bot/task/list", { threadId: f.threadId, state: "waiting_approval" });
  assert.equal(listRes.ok, true);
  assert.ok(parseBotTaskListResponse(listRes.value));
  assert.equal(listRes.value.items.length, 1);
  assert.equal(listRes.value.items[0].taskId, seeded.taskId);
  assert.equal(f.pendingReaderCalls.length, callsBeforeList);

  const ev1 = await ws.rpc("bot/task/events", { threadId: f.threadId, taskId: seeded.taskId, afterSeq: 0 });
  assert.equal(ev1.ok, true);
  assert.ok(parseBotTaskEventsResponse(ev1.value));
  const seq1 = ev1.value.nextSeq;
  assert.equal(ev1.value.events[ev1.value.events.length - 1].kind, "pending_opened");

  // 2) Repeated poll with identical snapshot emits 0 duplicate events
  const get2 = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  assert.equal(get2.ok, true);
  const ev2 = await ws.rpc("bot/task/events", { threadId: f.threadId, taskId: seeded.taskId, afterSeq: seq1 });
  assert.deepEqual(ev2.value.events, []);

  // 3) Offline / throwing reader OR returning null OR malformed sensitive payload degrades gracefully without breaking bot/task/get
  for (const mode of ["throw", "null", "malformed"]) {
    f.setPendingReader(async () => {
      if (mode === "throw") throw new Error("tailnet host offline");
      if (mode === "null") return null;
      return [{ ...liveApproval, pendingId: "p_leaked", commandText: "cat /etc/passwd" }];
    });
    const degraded = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
    assert.equal(degraded.ok, true, `degraded mode ${mode} must not fail bot/task/get`);
    assert.ok(parseBotTaskGetResponse(degraded.value));
    assert.equal(degraded.value.task.state, "waiting_approval");
    assert.deepEqual(degraded.value.pendingHints, [liveApproval]);
    assert.equal(JSON.stringify(degraded.value).includes("p_leaked"), false);
  }

  // 4) Host revocation mid-flight while readPendingHints is pending:
  //    aborts signal, immediately rejects bot/task/get with permission/denied, and NEVER syncs late hints!
  const enteredRevoke = Promise.withResolvers();
  const releaseRevoke = Promise.withResolvers();
  let revokeSignalAborted = false;
  f.setPendingReader(async ({ signal }) => {
    signal.addEventListener("abort", () => { revokeSignalAborted = true; }, { once: true });
    enteredRevoke.resolve();
    await releaseRevoke.promise;
    return [{
      taskId: seeded.taskId,
      sessionId: "sess_a1",
      kind: "question",
      interactionKey: "ik_late_after_revoke",
      state: "open",
      expiresAt: f.clock.now + 60_000,
    }];
  });

  const inflightRevoke = ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  await enteredRevoke.promise;
  f.setHostAGrant(null);
  assert.equal(revokeSignalAborted, true, "enforcePolicy() must abort in-flight pending reader signal");
  releaseRevoke.resolve();

  const revokedRes = await inflightRevoke;
  assert.equal(revokedRes.ok, false);
  assert.equal(revokedRes.error.code, "permission/denied");

  // Restore grantEpoch=5 so we can verify late hint was NEVER persisted and NEVER appended an event!
  f.setHostAGrant(5);
  f.setPendingReader(async () => null);
  const afterRestore = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  assert.equal(afterRestore.ok, true);
  assert.equal(afterRestore.value.pendingHints.some(h => h.interactionKey === "ik_late_after_revoke"), false);
  const evAfterRevoke = await ws.rpc("bot/task/events", { threadId: f.threadId, taskId: seeded.taskId, afterSeq: seq1 });
  assert.deepEqual(evAfterRevoke.value.events, []);

  // 4b) grantEpoch rotation (5 -> 6) mid-flight also rejects bot/task/get with permission/denied and never syncs late hints
  const enteredRotate = Promise.withResolvers();
  const releaseRotate = Promise.withResolvers();
  let rotateSignalAborted = false;
  f.setPendingReader(async ({ signal }) => {
    signal.addEventListener("abort", () => { rotateSignalAborted = true; }, { once: true });
    enteredRotate.resolve();
    await releaseRotate.promise;
    return [{
      taskId: seeded.taskId,
      sessionId: "sess_a1",
      kind: "question",
      interactionKey: "ik_late_after_rotate",
      state: "open",
      expiresAt: f.clock.now + 60_000,
    }];
  });
  const inflightRotate = ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  await enteredRotate.promise;
  f.setHostAGrant(6);
  assert.equal(rotateSignalAborted, true, "grantEpoch rotation must abort in-flight pending reader signal");
  releaseRotate.resolve();
  const rotateRes = await inflightRotate;
  assert.equal(rotateRes.ok, false);
  assert.equal(rotateRes.error.code, "permission/denied");

  // Restore grantEpoch=5 and verify WSS settled transition + monotonic non-reopen
  f.setHostAGrant(5);
  f.setPendingReader(async () => [{ ...liveApproval, state: "settled" }]);
  const settledGet = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  assert.equal(settledGet.ok, true);
  assert.ok(parseBotTaskGetResponse(settledGet.value));
  assert.equal(settledGet.value.task.state, "authorized");
  assert.equal(settledGet.value.pendingHints.find(h => h.interactionKey === "ik_wss_1").state, "settled");
  assert.equal(settledGet.value.pendingHints.some(h => h.interactionKey === "ik_late_after_rotate"), false);
  const evAfterSettle = await ws.rpc("bot/task/events", { threadId: f.threadId, taskId: seeded.taskId, afterSeq: seq1 });
  assert.equal(evAfterSettle.value.events.length, 1);
  assert.equal(evAfterSettle.value.events[0].kind, "pending_closed");
  const seqAfterSettle = evAfterSettle.value.nextSeq;

  // Stale open replay of ik_wss_1 over WSS cannot reopen it
  f.setPendingReader(async () => [liveApproval]);
  const staleReplayGet = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  assert.equal(staleReplayGet.ok, true);
  assert.equal(staleReplayGet.value.task.state, "authorized");
  assert.equal(staleReplayGet.value.pendingHints.find(h => h.interactionKey === "ik_wss_1").state, "settled");
  assert.deepEqual((await ws.rpc("bot/task/events", { threadId: f.threadId, taskId: seeded.taskId, afterSeq: seqAfterSettle })).value.events, []);

  // 5) switchRevision change mid-flight while readPendingHints is pending:
  //    immediately rejects bot/task/get with permission/denied and NEVER syncs late hints!
  const enteredSwitch = Promise.withResolvers();
  const releaseSwitch = Promise.withResolvers();
  f.setPendingReader(async () => {
    enteredSwitch.resolve();
    await releaseSwitch.promise;
    return [{
      taskId: seeded.taskId,
      sessionId: "sess_a1",
      kind: "question",
      interactionKey: "ik_late_after_switch",
      state: "open",
      expiresAt: f.clock.now + 60_000,
    }];
  });

  const inflightSwitch = ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  await enteredSwitch.promise;
  // Toggle dispatch switch off -> on to bump switchRevision from 1 -> 3 while staying usable.
  f.ledger.setDshDispatchEnabled(f.botId, f.accountId, false);
  f.ledger.setDshDispatchEnabled(f.botId, f.accountId, true);
  f.dshDispatch.enforcePolicy();
  releaseSwitch.resolve();

  const switchRes = await inflightSwitch;
  assert.equal(switchRes.ok, false);
  assert.equal(switchRes.error.code, "permission/denied");

  // Subsequent bot/task/get on the old switchRevision=1 task ALSO fails closed with permission/denied!
  const staleSwitchRes = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId: seeded.taskId });
  assert.equal(staleSwitchRes.ok, false);
  assert.equal(staleSwitchRes.error.code, "permission/denied");

  // Verify DB directly: ik_late_after_switch was NEVER stored and 0 events appended!
  const storedRaw = f.ledger.tasks.db
    .prepare("SELECT data FROM task_records WHERE kind='pendingHints' AND id=?")
    .get(seeded.taskId);
  assert.equal(String(storedRaw.data).includes("ik_late_after_switch"), false);
  const extraEvents = f.ledger.tasks.db
    .prepare("SELECT seq FROM task_events WHERE task_id=? AND seq>?")
    .all(seeded.taskId, seqAfterSettle);
  assert.deepEqual(extraEvents, []);
});

test("P4-B P0-1 production wire & createBotRuntimeServer wiring: requestDshTask + createDshTaskPendingReader against mock /mobile/bot-v2 Bridge (taskWrites=false, old Bridge -> null, post-send error != dsh/result-unknown)", async t => {
  const issuer = "plat_p4b_prod";
  const platformOrigin = "https://platform.example.com";
  const nodeKeyPair = generateBotEd25519KeyPair();
  const hostKeyPair = generateBotEd25519KeyPair();
  const leafKeyPair = generateBotEd25519KeyPair();
  const deviceKeyPair = generateBotEd25519KeyPair();
  const nodeId = `bn_${nodeKeyPair.fingerprint.slice(0, 32)}`;
  const hostId = `h_${hostKeyPair.fingerprint.slice(0, 32)}`;
  const botId = "bot_p4b_prod";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const spaceId = `space_${randomBytes(16).toString("hex")}`;
  const threadId = botMainThreadId(botId, accountId);

  const now = 50_000;
  const botLeafKeyPair = generateBotEd25519KeyPair();
  const dshLeafKey = {
    ...trustKeyWindows(0),
    kid: leafKeyPair.fingerprint,
    algorithm: "Ed25519",
    publicKey: leafKeyPair.publicKeyB64Url,
    domain: "dsh",
    purposes: ["bot-task-lease", "bot-task-directory"],
  };
  const botLeafKey = {
    ...trustKeyWindows(0),
    kid: botLeafKeyPair.fingerprint,
    algorithm: "Ed25519",
    publicKey: botLeafKeyPair.publicKeyB64Url,
    domain: "bot",
    purposes: ["bot-policy", "bot-lease", "bot-login-revocation"],
  };
  const keyset = {
    issuer,
    schemaVersion: 2,
    version: 1,
    root: { kid: hostKeyPair.fingerprint, publicKey: hostKeyPair.publicKeyB64Url },
    keys: [dshLeafKey, botLeafKey],
    issuedAt: 0,
    expiresAt: now + 3_600_000,
    revokedKeys: [],
  };
  const endpoint = { tailnetEndpoint: `wss://host-prod.ts.net:8888${BOT_TASK_PATH}`, tlsSpkiSha256B64: "A".repeat(43) };
  const baseDirectory = caps => ({
    ...endpoint,
    schemaVersion: 1,
    accountId,
    hostId,
    nodeId,
    nodeKeyFingerprint: nodeKeyPair.fingerprint,
    hostPublicKey: hostKeyPair.publicKeyB64Url,
    authEpoch: { account: 1, host: 2, membership: 3, node: 1 },
    botHostGrantEpoch: 5,
    policyRevision: 1,
    issuedAt: now,
    expiresAt: now + 25_000,
    capabilities: caps,
  });

  const makeMockBridgeDial = (onPendingReq) => {
    const dialCalls = [];
    const dial = async actual => {
      dialCalls.push(actual);
      assert.deepEqual(actual, { ...endpoint, taskVersion: 2 });
      const nonce = randomBytes(32).toString("base64url");
      let offerDigest;
      let nextReply;
      let throwOnNext = null;
      return {
        send(text) {
          const frame = JSON.parse(text);
          if (parseBotTaskOffer(frame)) {
            assert.equal(frame.lease.payload.purpose, "task");
            assert.deepEqual(frame.lease.payload.requestedCaps, ["task/pending"]);
            offerDigest = nodeSha256Hex(Buffer.from(text));
            nextReply = {
              t: "platform/task-challenge",
              schemaVersion: 2,
              nonce,
              hostProof: sign(null, botTaskProofSigningBytes("host-proof", offerDigest, nonce), hostKeyPair.privateKey).toString("base64url"),
            };
          } else if (parseBotTaskHello(frame)) {
            assert.ok(verify(null, botTaskProofSigningBytes("bot-node-proof", offerDigest, nonce), nodeKeyPair.publicKey, Buffer.from(frame.botNodeProof, "base64url")));
            nextReply = { t: "platform/task-accepted", schemaVersion: 2 };
          } else {
            assert.equal(frame.method, "task/pending");
            // Enforce exact Bridge key contract (`bridge.ts:1136`): NO `command` field!
            assert.equal(Object.keys(frame.args).sort().join(","), "bindingRevision,scope,sessionId,taskId");
            assert.equal(Object.hasOwn(frame.args, "command"), false);
            const outcome = onPendingReq(frame);
            if (outcome?.throwError) {
              throwOnNext = outcome.throwError;
            } else {
              nextReply = { t: "res", id: frame.id, ok: true, value: outcome };
            }
          }
        },
        async next() {
          if (throwOnNext) throw throwOnNext;
          return JSON.stringify(nextReply);
        },
        close() {},
      };
    };
    return { dial, dialCalls };
  };

  const makeMockSync = (capabilities) => {
    const sync = new BotPlatformSync({
      config: { platformId: issuer, nodeId },
      ledger: { getKeyset: () => keyset },
      nodeKeyPair,
      admission: {},
    });
    sync.getTrustedTime = () => ({ now, trusted: true, lastTrustedNow: now });
    const stats = { directoryCalls: 0, leaseCalls: 0 };
    sync.authenticatedNodeRequest = async ({ path, body, reauthorize }) => {
      reauthorize();
      const dir = baseDirectory(capabilities);
      const isLease = path === PLATFORM_BOT_NODE_TASK_LEASES_PATH;
      if (isLease) stats.leaseCalls++;
      else stats.directoryCalls++;
      const unsigned = {
        schemaVersion: 1,
        issuer,
        kid: dshLeafKey.kid,
        ...(isLease
          ? {
              purpose: "bot-task-lease",
              audience: { kind: "host", hostId },
              payload: {
                ...dir,
                leaseId: `lease_${b64urlEncode(randomBytes(16))}`,
                requestedCaps: body.requestedCaps,
                purpose: body.purpose,
                ...(body.taskId ? { taskId: body.taskId } : {}),
                scopeDigest: body.scopeDigest,
              },
            }
          : {
              purpose: "bot-task-directory",
              audience: { kind: "node", nodeId },
              payload: dir,
            }),
      };
      return {
        status: 200,
        body: { ...unsigned, signature: sign(null, botTaskSigningBytes(unsigned), leafKeyPair.privateKey).toString("base64url") },
      };
    };
    return { sync, stats };
  };

  const scope = {
    platformId: issuer,
    nodeId,
    accountId,
    botId,
    spaceId,
    threadId,
    deviceId,
    deviceEpoch: 1,
    accountEpoch: 1,
    nodeEpoch: 1,
    botGrantEpoch: 1,
  };
  const target = { taskId: "task_wire_1", hostId, sessionId: "sess_wire_1", bindingRevision: 2 };
  const sampleHint = {
    taskId: target.taskId,
    sessionId: target.sessionId,
    kind: "approval",
    interactionKey: "ik_bridge_1",
    state: "open",
    expiresAt: now + 30_000,
  };

  // 1a) Direct createDshTaskPendingReader against mock Bridge supporting task/pending
  {
    const { sync, stats } = makeMockSync(["task/discover", "task/pending"]);
    const { dial, dialCalls } = makeMockBridgeDial(frame => {
      assert.equal(frame.args.taskId, target.taskId);
      assert.equal(frame.args.sessionId, target.sessionId);
      assert.equal(frame.args.bindingRevision, 2);
      return { taskId: target.taskId, sessionId: target.sessionId, revision: 1, hints: [sampleHint] };
    });
    const reader = createDshTaskPendingReader({
      sync,
      nodeKeyPair,
      dial,
      scope,
      authorize: () => {},
      signal: new AbortController().signal,
      resolveGrantEpoch: id => (id === hostId ? 5 : undefined),
    });
    const hints = await reader(target);
    assert.deepEqual(hints, [sampleHint]);
    assert.equal(stats.directoryCalls, 1);
    assert.equal(stats.leaseCalls, 1);
    assert.equal(dialCalls.length, 1);
  }

  // 1b) Old Bridge omitting "task/pending" returns null cleanly with 0 lease requests and 0 dials
  {
    const { sync, stats } = makeMockSync(["task/discover", "task/bind", "task/submit", "task/status", "task/context/put"]);
    const { dial, dialCalls } = makeMockBridgeDial(() => {
      throw new Error("old Bridge must never be dialed");
    });
    const reader = createDshTaskPendingReader({
      sync,
      nodeKeyPair,
      dial,
      scope,
      authorize: () => {},
      signal: new AbortController().signal,
      resolveGrantEpoch: id => (id === hostId ? 5 : undefined),
    });
    const hints = await reader(target);
    assert.equal(hints, null);
    assert.equal(stats.directoryCalls, 1);
    assert.equal(stats.leaseCalls, 0);
    assert.equal(dialCalls.length, 0);
  }

  // 1c) Post-send failure on task/pending NEVER maps to "dsh/result-unknown"
  {
    const { sync } = makeMockSync(["task/discover", "task/pending"]);
    const { dial } = makeMockBridgeDial(() => ({ throwError: new Error("socket reset after send") }));
    await assert.rejects(
      requestDshTask({
        sync,
        nodeKeyPair,
        dial,
        authorize: () => {},
        signal: new AbortController().signal,
        request: { accountId, hostId, grantEpoch: 5, scopeDigest: taskHash(scope), purpose: "task", taskId: target.taskId },
        method: "task/pending",
        args: { scope, taskId: target.taskId, sessionId: target.sessionId, bindingRevision: 1 },
      }),
      err => err.code === "dsh/host-offline" && err.code !== "dsh/result-unknown",
    );
    const reader = createDshTaskPendingReader({
      sync,
      nodeKeyPair,
      dial,
      scope,
      authorize: () => {},
      signal: new AbortController().signal,
      resolveGrantEpoch: () => 5,
    });
    assert.equal(await reader(target), null);
  }

  // 1d) requestDshTask rejects task/pending with unexpected command field or mismatched taskId
  {
    const { sync } = makeMockSync(["task/discover", "task/pending"]);
    const { dial } = makeMockBridgeDial(() => ({ taskId: target.taskId, sessionId: target.sessionId, revision: 1, hints: [] }));
    await assert.rejects(
      requestDshTask({
        sync, nodeKeyPair, dial, authorize: () => {}, signal: new AbortController().signal,
        request: { accountId, hostId, grantEpoch: 5, scopeDigest: taskHash(scope), purpose: "task", taskId: target.taskId },
        method: "task/pending",
        args: { scope, taskId: target.taskId, sessionId: target.sessionId, bindingRevision: 1, command: { taskId: target.taskId } },
      }),
      { code: "permission/denied" },
    );
    await assert.rejects(
      requestDshTask({
        sync, nodeKeyPair, dial, authorize: () => {}, signal: new AbortController().signal,
        request: { accountId, hostId, grantEpoch: 5, scopeDigest: taskHash(scope), purpose: "task", taskId: target.taskId },
        method: "task/pending",
        args: { scope, taskId: "task_other", sessionId: target.sessionId, bindingRevision: 1 },
      }),
      { code: "permission/denied" },
    );
  }

  // 2) Full createBotRuntimeServer() assembly with taskWrites: false wires createTaskPendingReader automatically!
  const dir = mkdtempSync(join(tmpdir(), "bot-p4b-runtime-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
  const signedPolicy = signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer, audience: { kind: "bot-node", nodeId },
    kid: botLeafKey.kid,
    payload: {
      schemaVersion: 1, nodeId, policyRevision: 1, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: now - 1_000, expiresAt: now + 3_600_000,
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] }],
      accountPolicies: [{
        accountId, status: "enabled",
        permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
        allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
        dshHosts: [{
          hostId, displayName: "Prod Mac", displayAlias: null,
          tailnetEndpoint: "wss://host-prod.ts.net:8888/mobile/bot-v1",
          tlsSpkiSha256B64: "A".repeat(43), grantEpoch: 5,
        }],
      }],
      grants: [{ botId, accountId, role: "user", status: "enabled", grantEpoch: 1 }],
      subjectEpochs: [{
        nodeId, botId, accountId, registrationId, deviceId,
        devicePublicKey: deviceKeyPair.publicKeyB64Url, deviceKeyFingerprint: deviceKeyPair.fingerprint,
        authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved",
      }],
      revokedLoginSessions: [],
    },
  }, botLeafKeyPair.privateKey);

  let runtimeTaskId;
  const { dial: runtimeDial, dialCalls: runtimeDialCalls } = makeMockBridgeDial(frame => {
    assert.equal(frame.args.taskId, runtimeTaskId);
    assert.equal(frame.args.sessionId, "sess_rt_1");
    assert.equal(frame.args.bindingRevision, 1);
    return {
      taskId: runtimeTaskId,
      sessionId: "sess_rt_1",
      revision: 1,
      hints: [{
        taskId: runtimeTaskId,
        sessionId: "sess_rt_1",
        kind: "approval",
        interactionKey: "ik_runtime_wired_1",
        state: "open",
        expiresAt: now + 60_000,
      }],
    };
  });

  const runtime = createBotRuntimeServer({
    config: validateBotRuntimeConfig({
      nodeId, platformId: issuer, platformOrigin, dataDir: dir, listenPort: 0,
      models: [{ id: "mock/a", inputModalities: ["text"] }],
      bots: [{ botId, displayName: "Prod Bot", ownerAccountId: accountId }],
      dshDispatch: { enabled: true, taskWrites: false },
      skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] },
    }),
    nodeKeyPair,
    getTime: () => ({ now, trusted: true, lastTrustedNow: now }),
    getKeyset: () => keyset,
    getSignedPolicy: () => signedPolicy,
    dshDialer: runtimeDial,
    platformSync: { enabled: true, autoStart: false },
  });
  t.after(async () => { await runtime.stop(); });

  // Stub Gateway HTTP on runtime.platformSync so directory + task/pending lease sign cleanly
  runtime.ledger.getKeyset = () => keyset;
  runtime.platformSync.getTrustedTime = () => ({ now, trusted: true, lastTrustedNow: now });
  runtime.platformSync.authenticatedNodeRequest = async ({ path, body, reauthorize }) => {
    reauthorize();
    const caps = ["task/discover", "task/pending"];
    const d = baseDirectory(caps);
    const isLease = path === PLATFORM_BOT_NODE_TASK_LEASES_PATH;
    const unsigned = {
      schemaVersion: 1, issuer, kid: dshLeafKey.kid,
      ...(isLease
        ? {
            purpose: "bot-task-lease", audience: { kind: "host", hostId },
            payload: {
              ...d, leaseId: `lease_${b64urlEncode(randomBytes(16))}`, requestedCaps: body.requestedCaps,
              purpose: body.purpose, ...(body.taskId ? { taskId: body.taskId } : {}), scopeDigest: body.scopeDigest,
            },
          }
        : { purpose: "bot-task-directory", audience: { kind: "node", nodeId }, payload: d }),
    };
    return {
      status: 200,
      body: { ...unsigned, signature: sign(null, botTaskSigningBytes(unsigned), leafKeyPair.privateKey).toString("base64url") },
    };
  };

  // Seed personal bot definition, enable dshDispatch toggle, and seed an authorized task
  const seedDefCmd = {
    schemaVersion: 1, platformId: issuer, nodeId, botId, ownerAccountId: accountId,
    operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1,
    issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "Prod Bot", avatar: null },
  };
  const def = runtime.ledger.beginPersonalOperation(seedDefCmd, "fixture");
  runtime.ledger.finishPersonalOperation({
    operationId: seedDefCmd.operationId, botId, revision: 1, status: "applied",
    descriptor: projectUserBotDescriptor(def, ["mock/a"], ["core"]), error: null,
  });
  runtime.ledger.setDshDispatchEnabled(botId, accountId, true);
  runtime.ledger.rememberTaskInput(scope, "m_rt_1", "Inspect runtime wiring");
  const rev = runtime.ledger.getDshDispatchSettings(botId, accountId).revision;
  const seedSources = {
    assertAccess() {},
    async readMessage(id) { return id === "m_rt_1" ? runtime.ledger.taskInput(scope, id, "Inspect runtime wiring") : null; },
    async discover() {
      return [{
        hostId, projectId: "demo", versionFamily: "default", workspaceId: "ws_rt", sessionId: "sess_rt_1",
        title: "Runtime WS", registered: true, archived: false, online: true, running: false,
        environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: rev,
        enforceableActions: ["inspect"], skillIds: [], connectorRevisions: {}, expiresAt: now + 300_000,
      }];
    },
  };
  const r0 = await runtime.ledger.tasks.handle(scope, "bot/task/resolve", { hostId, messageIds: ["m_rt_1"] }, seedSources);
  const b0 = await runtime.ledger.tasks.handle(scope, "bot/task/context/build", { operationId: "rt_b1", routeId: r0.routes[0].routeId, messageIds: ["m_rt_1"] }, seedSources);
  const p0 = await runtime.ledger.tasks.handle(scope, "bot/task/prepare", { operationId: "rt_p1", routeId: r0.routes[0].routeId, contextId: b0.contextId, actions: ["inspect"] }, seedSources);
  await runtime.ledger.tasks.handle(scope, "bot/task/confirm", {
    operationId: "rt_c1", taskId: p0.taskId, previewId: p0.previewId, digest: p0.digest, decision: "allow",
  }, seedSources);
  runtimeTaskId = p0.taskId;

  const { url } = await runtime.start();
  const bindingId = computeBotBindingId(
    { platformId: issuer, platformOrigin, nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint: deviceKeyPair.fingerprint },
    nodeSha256Hex,
  );
  const binding = {
    schemaVersion: 1, platformId: issuer, platformOrigin, nodeId, botId, accountId, registrationId, deviceId,
    deviceKeyFingerprint: deviceKeyPair.fingerprint, bindingId, transport: "public-wss",
    socketUrl: "wss://bots.example.com/bot/v1", tlsSpkiSha256B64: null,
    nodePublicKey: nodeKeyPair.publicKeyB64Url, nodeKeyFingerprint: nodeKeyPair.fingerprint,
    definitionRevision: 1, grantEpoch: 1, leaseId, expiresAt: now + 3_600_000,
  };
  const signedLease = signBotEnvelope({
    schemaVersion: 1, purpose: "bot-lease", issuer, audience: { kind: "bot-node", nodeId },
    kid: botLeafKey.kid,
    payload: {
      schemaVersion: 1, nodeId, botId, accountId, registrationId, deviceId, leaseId, loginSessionId,
      deviceKeyFingerprint: deviceKeyPair.fingerprint, authEpoch, policyRevision: 1,
      issuedAt: now - 1_000, expiresAt: now + 3_600_000, loginAbsoluteExpiresAt: now + 86_400_000,
    },
  }, botLeafKeyPair.privateKey);
  const appClient = new BotAppHandshakeClient({
    binding, lease: signedLease, deviceKeyPair,
    time: () => ({ now, trusted: true, lastTrustedNow: now }),
  });

  const ws = connectWs(url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(appClient, ALL_CAPS_WITH_INTERACTIONS);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.equal(acc.context.taskInteractions, true);
  assert.equal(acc.context.tasksExecute, undefined, "taskWrites=false must keep tasksExecute withheld");

  const getRes = await ws.rpc("bot/task/get", { threadId, taskId: runtimeTaskId });
  assert.equal(getRes.ok, true, JSON.stringify(getRes));
  assert.ok(parseBotTaskGetResponse(getRes.value));
  assert.equal(runtimeDialCalls.length, 1, "createBotRuntimeServer() must wire createTaskPendingReader -> dshDialer");
  assert.equal(getRes.value.task.state, "waiting_approval");
  assert.equal(getRes.value.pendingHints.length, 1);
  assert.equal(getRes.value.pendingHints[0].interactionKey, "ik_runtime_wired_1");
  assert.equal(getRes.value.pendingHints[0].state, "open");

  const evRes = await ws.rpc("bot/task/events", { threadId, taskId: runtimeTaskId, afterSeq: 0 });
  assert.equal(evRes.ok, true);
  const opened = evRes.value.events.find(e => e.kind === "pending_opened");
  assert.ok(opened);
  assert.equal(opened.interactionKey, "ik_runtime_wired_1");
  assert.equal(opened.pendingKind, "approval");
});
