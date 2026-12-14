import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_THREADS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  botMainThreadId,
  checkTaskArgs,
  computeBotBindingId,
  encodeBotFrame,
  isTaskExecuteRpcMethod,
  parseBotServerFrame,
} from "@dsh-mobile/protocol";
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
import { createDshTaskCall, createDshTaskLookup } from "../lib/dsh-task-call.js";
import {
  ALL_DSH_TASK_ACTIONS,
  dshTaskActions,
  dshTaskWritesEnabled,
  validateBotRuntimeConfig,
} from "../lib/config.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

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

async function createTaskServerFixture(t, { taskWrites = false, callHandler, lookupHandler, discoveredItems } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bot-u5-rpc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_u5";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_u5";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const hostId = "h_0123456789abcdef0123456789abcdef";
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
  let grantEpoch = 5;
  let policyRev = 1;
  const buildPolicy = () => signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, policyRevision: policyRev++, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: now - 1_000, expiresAt: now + 3_600_000,
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] }],
      accountPolicies: [{
        accountId, status: "enabled",
        permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: dshEnabled },
        allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
        ...(dshEnabled ? {
          dshHosts: [{
            hostId, displayName: "Dev Mac", displayAlias: null, tailnetEndpoint: "wss://dev.ts.net:3780/mobile/bot-v1",
            tlsSpkiSha256B64: "A".repeat(43), grantEpoch,
          }],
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
    dshDispatch: { enabled: true, taskWrites },
    skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] },
  });

  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  t.after(() => ledger.close());
  const seedCmd = {
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1,
    issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "U5 Bot", avatar: null },
  };
  const botDef = ledger.beginPersonalOperation(seedCmd, "fixture");
  ledger.finishPersonalOperation({
    operationId: seedCmd.operationId, botId, revision: 1, status: "applied",
    descriptor: projectUserBotDescriptor(botDef, ["mock/a"], ["core"]), error: null,
  });
  ledger.setDshDispatchEnabled(botId, accountId, true);

  const admission = new BotAdmissionController({
    config, nodeKeyPair: nodeKey, ledger,
    getNodeCapabilities: () => ({ webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, dshDispatch: true }),
    getTime: () => ({ now, trusted: true, lastTrustedNow: now }),
    getKeyset: () => keyset,
    getSignedPolicy: () => currentPolicy,
    managedSkillsEnabled: true,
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

  const server = new BotWssServer({
    admission, engine, ledger, sandbox: {}, host: "127.0.0.1", port: 0, now: () => now,
    dshDispatch,
    dshTaskWrites: taskWrites,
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
  const { url } = await server.listen();
  t.after(async () => { dshDispatch.close(); await server.close(); });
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
    rememberMessage,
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

function appClientFor(f) {
  return new BotAppHandshakeClient({
    binding: f.binding,
    lease: f.signedLease,
    deviceKeyPair: f.deviceKey,
    time: () => ({ now: f.now, trusted: true, lastTrustedNow: f.now }),
  });
}

test("U5 protocol & config: BOT_CAP_TASKS_EXECUTE, checkTaskArgs and dshDispatch.taskActions validation", () => {
  assert.equal(BOT_CAP_TASKS_EXECUTE, "bot/v1/tasks-execute");
  assert.equal(isTaskExecuteRpcMethod("bot/task/send"), true);
  assert.equal(isTaskExecuteRpcMethod("bot/task/status"), true);
  assert.equal(isTaskExecuteRpcMethod("bot/task/confirm"), false);

  assert.equal(checkTaskArgs("bot/task/send", { threadId: "main", taskId: "task_1" }), true);
  assert.equal(checkTaskArgs("bot/task/send", { threadId: "group:g1", taskId: "task_1" }), false);
  assert.equal(checkTaskArgs("bot/task/send", { threadId: "main", taskId: "task_1", extra: "x" }), false);
  assert.equal(checkTaskArgs("bot/task/status", { threadId: "main", taskId: "task_1", commandId: "c".repeat(64), requestId: "task_" + "a".repeat(64) }), true);
  assert.equal(checkTaskArgs("bot/task/status", { threadId: "main", taskId: "task_1", commandId: "c".repeat(64) }), false);

  const base = {
    nodeId: "bn_0123456789abcdef0123456789abcdef", platformId: "plat_t",
    platformOrigin: "https://platform.example.com", dataDir: "/tmp/u5", listenPort: 0,
  };
  // Default off -> dshTaskWritesEnabled false.
  assert.equal(dshTaskWritesEnabled(validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true } })), false);
  // Under D8, omitting taskActions with taskWrites: true resolves all 5 native actions.
  const cfgAll = validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true, taskWrites: true } });
  assert.deepEqual(dshTaskActions(cfgAll), [...ALL_DSH_TASK_ACTIONS]);
  // Explicit subset is preserved; empty/duplicate/unknown rejected.
  const cfgSub = validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true, taskWrites: true, taskActions: ["inspect", "writeCode"] } });
  assert.deepEqual(dshTaskActions(cfgSub), ["inspect", "writeCode"]);
  for (const bad of [[], ["inspect", "inspect"], ["rm-rf"], "inspect"]) {
    assert.throws(() => validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true, taskWrites: true, taskActions: bad } }), { code: "protocol/args-invalid" });
  }
});

test("U5 default-off gate: with taskWrites=false, BOT_CAP_TASKS_EXECUTE is withheld and bot/task/send|status return capability/unavailable", async t => {
  const f = await createTaskServerFixture(t, { taskWrites: false });
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(appClientFor(f), [
    BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS,
    BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_EXECUTE,
  ]);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.equal(acc.context.tasks, true);
  assert.equal(acc.context.tasksExecute, undefined);
  assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE), false);

  const sendRes = await ws.rpc("bot/task/send", { threadId: f.threadId, taskId: "task_missing" });
  assert.equal(sendRes.ok, false);
  assert.equal(sendRes.error.code, "capability/unavailable");

  const statusRes = await ws.rpc("bot/task/status", {
    threadId: f.threadId, taskId: "task_missing", commandId: "a".repeat(64), requestId: "task_" + "b".repeat(64),
  });
  assert.equal(statusRes.ok, false);
  assert.equal(statusRes.error.code, "capability/unavailable");
});

test("U5 capability gate: even with taskWrites=true, client omitting BOT_CAP_TASKS_EXECUTE gets capability/unavailable", async t => {
  const f = await createTaskServerFixture(t, {
    taskWrites: true,
    callHandler: async () => assert.fail("should not call host"),
    lookupHandler: async () => assert.fail("should not lookup host"),
  });
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(appClientFor(f), [
    BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS,
    BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS,
  ]);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.equal(acc.context.tasks, true);
  assert.equal(acc.context.tasksExecute, undefined);

  const sendRes = await ws.rpc("bot/task/send", { threadId: f.threadId, taskId: "task_1" });
  assert.equal(sendRes.ok, false);
  assert.equal(sendRes.error.code, "capability/unavailable");
});

test("U5 production send caller: full WebSocket RPC flow resolve -> build -> prepare -> confirm -> bot/task/send -> repeat send -> bot/task/status", async t => {
  const calls = [];
  const lookups = [];
  const boundSessionId = "s_u5_bound_1";
  let f;
  let lastMessageCommand;
  let lastMessageRequestId;

  f = await createTaskServerFixture(t, {
    taskWrites: true,
    callHandler: async ({ command, payload, statusOnly }) => {
      calls.push({ kind: command.kind, statusOnly, actions: payload.actions });
      const requestId = f.ledger.commands.send ? `task_${nodeSha256Hex(Buffer.from(JSON.stringify([
        command.platformId, command.accountId, command.nodeId, command.botId, command.spaceId,
        command.hostId, command.taskId, command.commandId,
      ])))}` : "";
      const stored = f.ledger.tasks.journal.status(command);
      const reqId = stored.requestId;
      if (command.kind === "bind") {
        // Expose the newly bound session in discovery for recordBinding & subsequent message send.
        f.setCandidates([
          {
            hostId: f.hostId, projectId: "demo", versionFamily: "default", workspaceId: "ws_1",
            title: "Demo WS", registered: true, archived: false, online: true,
            environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: 1,
            enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [], connectorRevisions: {}, expiresAt: f.now + 300_000,
          },
          {
            hostId: f.hostId, projectId: "demo", versionFamily: "default", workspaceId: "ws_1", sessionId: boundSessionId,
            title: "Bound Session", registered: true, archived: false, online: true, running: false,
            environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: 1,
            enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [], connectorRevisions: {}, expiresAt: f.now + 300_000,
          },
        ]);
        return { requestId: reqId, phase: "bound", sessionId: boundSessionId };
      }
      lastMessageCommand = command;
      lastMessageRequestId = reqId;
      if (statusOnly) {
        return { requestId: reqId, phase: "running", sessionId: boundSessionId, turnId: "1", sourceSeq: 2 };
      }
      return { requestId: reqId, phase: "accepted", sessionId: boundSessionId };
    },
    lookupHandler: async ({ command, requestId, grantEpoch }) => {
      lookups.push({ commandId: command.commandId, requestId, grantEpoch });
      return { requestId, phase: "completed", sessionId: boundSessionId, turnId: "1", sourceSeq: 5 };
    },
  });

  f.rememberMessage("m1", "Fix the build and run bash tests");

  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(appClientFor(f), [
    BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS,
    BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_EXECUTE,
  ]);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.equal(acc.context.tasksExecute, true);
  assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE), true);

  // 1) Resolve -> Context build -> Prepare (with D8 writeCode + test) -> Confirm.
  const resv = await ws.rpc("bot/task/resolve", { threadId: f.threadId, messageIds: ["m1"] });
  assert.equal(resv.ok, true);
  const routeId = resv.value.routes[0].routeId;

  const built = await ws.rpc("bot/task/context/build", { threadId: f.threadId, operationId: "op_b1", routeId, messageIds: ["m1"] });
  assert.equal(built.ok, true);

  const prep = await ws.rpc("bot/task/prepare", {
    threadId: f.threadId, operationId: "op_p1", routeId, contextId: built.value.contextId, actions: ["writeCode", "test"],
  });
  assert.equal(prep.ok, true);

  const conf = await ws.rpc("bot/task/confirm", {
    threadId: f.threadId, operationId: "op_c1", taskId: prep.value.taskId,
    previewId: prep.value.previewId, digest: prep.value.digest, decision: "allow",
  });
  assert.equal(conf.ok, true);

  // 2) First `bot/task/send`: executes bind + message (write).
  const sent1 = await ws.rpc("bot/task/send", { threadId: f.threadId, taskId: prep.value.taskId });
  assert.equal(sent1.ok, true, JSON.stringify({ sent1, calls }));
  assert.equal(sent1.value.phase, "accepted");
  assert.equal(sent1.value.sessionId, boundSessionId);
  assert.deepEqual(calls.map(c => [c.kind, c.statusOnly]), [["bind", false], ["message", false]]);
  assert.deepEqual(calls[1].actions, ["writeCode", "test"]);

  // 3) Repeat `bot/task/send`: degrades to status-only (never resends write!).
  const sent2 = await ws.rpc("bot/task/send", { threadId: f.threadId, taskId: prep.value.taskId });
  assert.equal(sent2.ok, true);
  assert.equal(sent2.value.phase, "running");
  assert.deepEqual(calls.map(c => [c.kind, c.statusOnly]), [["bind", false], ["message", false], ["message", true]]);

  // 4) Independent read-only `bot/task/status`: uses digest-only lookup -> `completed`.
  const st = await ws.rpc("bot/task/status", {
    threadId: f.threadId,
    taskId: prep.value.taskId,
    commandId: lastMessageCommand.commandId,
    requestId: lastMessageRequestId,
  });
  assert.equal(st.ok, true);
  assert.deepEqual(st.value, { requestId: lastMessageRequestId, phase: "completed", sessionId: boundSessionId, turnId: "1", sourceSeq: 5 });
  assert.equal(lookups.length, 1);
  assert.equal(lookups[0].grantEpoch, 5);

  // R12: each fresh connection discovers a newer history catalog, without a cached workspace candidate.
  ws.close();
  const taskId = prep.value.taskId;
  const threadId = f.threadId;
  for (let round = 1; round <= 3; round++) {
    const messageId = `follow_${round}`;
    f.rememberMessage(messageId, `Inspect the build log for round ${round}`);
    f.setCandidates([{ ...resv.value.routes[0].target, sessionId: boundSessionId, running: false,
      catalogRevision: round, title: `Updated title ${round}` }]);
    const next = connectWs(f.url);
    t.after(() => next.close());
    await next.waitOpen();
    const handshake = await next.handshake(appClientFor(f), acc.context.negotiatedCaps);
    assert.equal(handshake.t, 'bot/accepted', JSON.stringify(handshake));
    const resolved = await next.rpc('bot/task/resolve', { threadId, taskId, messageIds: [messageId] });
    assert.equal(resolved.ok, true);
    const appended = await next.rpc('bot/task/message', { threadId, taskId, messageIds: [messageId],
      expectedRevision: resolved.value.revision, operationId: `op_${messageId}` });
    assert.equal(appended.ok, true, JSON.stringify(appended));
    const sent = await next.rpc('bot/task/send', { threadId, taskId });
    assert.equal(sent.value?.phase, 'accepted', JSON.stringify(sent));
    assert.equal(sent.value.sessionId, boundSessionId);
    next.close();
  }
  assert.deepEqual(calls.filter(c => !c.statusOnly).map(c => c.kind), ['bind', 'message', 'message', 'message', 'message']);
});

test("U5 mid-flight revocation aborts active bot/task/send via enforcePolicy() and preserves duringFirstCall lock", async t => {
  const entered = Promise.withResolvers();
  let aborted = false;
  let f;
  f = await createTaskServerFixture(t, {
    taskWrites: true,
    callHandler: async ({ signal }) => {
      entered.resolve();
      await new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(signal.reason ?? new Error("aborted"));
        }, { once: true });
      });
      return null;
    },
    lookupHandler: async () => null,
  });
  f.rememberMessage("m1", "Run long build");

  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(appClientFor(f), [
    BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS,
    BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_EXECUTE,
  ]);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));

  const resv = await ws.rpc("bot/task/resolve", { threadId: f.threadId, messageIds: ["m1"] });
  const built = await ws.rpc("bot/task/context/build", { threadId: f.threadId, operationId: "b1", routeId: resv.value.routes[0].routeId, messageIds: ["m1"] });
  const prep = await ws.rpc("bot/task/prepare", { threadId: f.threadId, operationId: "p1", routeId: resv.value.routes[0].routeId, contextId: built.value.contextId, actions: ["inspect"] });
  await ws.rpc("bot/task/confirm", { threadId: f.threadId, operationId: "c1", taskId: prep.value.taskId, previewId: prep.value.previewId, digest: prep.value.digest, decision: "allow" });

  // Fire `bot/task/send` and trigger `dshDispatch.enforcePolicy()` (toggle off) while in-flight.
  const sendPromise = ws.rpc("bot/task/send", { threadId: f.threadId, taskId: prep.value.taskId });
  await entered.promise;
  f.toggleOff();

  const sendRes = await sendPromise;
  assert.equal(aborted, true);
  assert.equal(sendRes.ok, false);
  assert.equal(sendRes.error.code, "permission/denied");

  // Re-enable toggle: TaskService's `duringFirstCall` guard kept the command in `unknown` so detach/revise stays blocked!
  f.ledger.setDshDispatchEnabled(f.scope.botId, f.scope.accountId, true);
  const detachRes = await ws.rpc("bot/task/detach", {
    threadId: f.threadId, operationId: "det_1", taskId: prep.value.taskId, expectedRevision: 2,
  });
  assert.equal(detachRes.ok, false);
});

test("R1 regression P1-5: multi-host single-host revocation & grantEpoch rotation abort in-flight bot/task/send, bot/task/status and discoverTasks while Host B remains granted", async t => {
  const dir = mkdtempSync(join(tmpdir(), "bot-p1-5-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();
  const platformId = "plat_p15";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_p15";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const hostA = "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const hostB = "h_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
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

  let hostAGrant = 5; // null = revoked
  let policyRev = 1;
  const buildPolicy = () => signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, policyRevision: policyRev++, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: now - 1_000, expiresAt: now + 3_600_000,
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] }],
      accountPolicies: [{
        accountId, status: "enabled",
        permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
        allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
        dshHosts: [
          ...(hostAGrant !== null ? [{
            hostId: hostA, displayName: "Host A", displayAlias: null,
            tailnetEndpoint: "wss://host-a.ts.net:3780/mobile/bot-v1", tlsSpkiSha256B64: "A".repeat(43), grantEpoch: hostAGrant,
          }] : []),
          {
            hostId: hostB, displayName: "Host B", displayAlias: null,
            tailnetEndpoint: "wss://host-b.ts.net:3780/mobile/bot-v1", tlsSpkiSha256B64: "B".repeat(42) + "A", grantEpoch: 3,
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

  let currentPolicy = buildPolicy();
  const config = validateBotRuntimeConfig({
    nodeId, platformId, platformOrigin, dataDir: dir, listenPort: 0,
    models: [{ id: "mock/a", inputModalities: ["text"] }],
    bots: [{ botId, displayName: "P15 Bot", ownerAccountId: accountId }],
    dshDispatch: { enabled: true, taskWrites: true },
    skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] },
  });
  const ledger = new BotLedger(join(dir, "ledger.sqlite"), { now: () => now });
  t.after(() => ledger.close());
  const seedCmd = {
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1, issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "P15 Bot", avatar: null },
  };
  const def = ledger.beginPersonalOperation(seedCmd, "fixture");
  ledger.finishPersonalOperation({
    operationId: seedCmd.operationId, botId, revision: 1, status: "applied",
    descriptor: projectUserBotDescriptor(def, ["mock/a"], ["core"]), error: null,
  });
  ledger.setDshDispatchEnabled(botId, accountId, true);

  const admission = new BotAdmissionController({
    config, nodeKeyPair: nodeKey, ledger,
    getNodeCapabilities: () => ({ webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, dshDispatch: true }),
    getTime: () => ({ now, trusted: true, lastTrustedNow: now }),
    getKeyset: () => keyset,
    getSignedPolicy: () => currentPolicy,
    managedSkillsEnabled: true,
    getSkillContext: () => ({ maxPrivateSkills: 5, publicCount: 0, privateCount: 0 }),
  });

  // Track hanging sync call for Host A inside real `createDshTaskCall` + `BotDshDispatch.trackTaskOperation`!
  let syncEntered = Promise.withResolvers();
  let syncAborted = false;
  let taskDirectoryCalls = 0;
  const fakeSync = {
    getTrustedTime: () => ({ now, trusted: true, lastTrustedNow: now }),
    async taskDirectory(_target, signal) {
      taskDirectoryCalls++;
      syncEntered.resolve();
      await new Promise((_res, rej) => {
        if (signal.aborted) { syncAborted = true; return rej(signal.reason ?? new Error("aborted")); }
        signal.addEventListener("abort", () => { syncAborted = true; rej(signal.reason ?? new Error("aborted")); }, { once: true });
      });
      throw new Error("unreachable");
    },
    async issueTaskLease() { throw new Error("unexpected"); },
  };

  const dshDispatch = new BotDshDispatch({
    admission, ledger, nodeKeyPair: nodeKey,
    dial: async () => { throw new Error("unexpected dial"); },
    issueLease: async () => { throw new Error("unexpected v1 lease"); },
    taskSync: () => fakeSync,
    taskWrites: true,
    taskActions: dshTaskActions(config),
  });
  const realDiscover = dshDispatch.discoverTasks.bind(dshDispatch);
  let useRealDiscover = false;
  dshDispatch.discoverTasks = async (session, scope, filter, authorize, signal) => {
    if (useRealDiscover) return realDiscover(session, scope, filter, authorize, signal);
    authorize();
    const rev = ledger.getDshDispatchSettings(session.botId, session.accountId).revision;
    return [
      ...(hostAGrant !== null ? [{
        hostId: hostA, projectId: "demo", versionFamily: "default", workspaceId: "ws_a",
        title: "WS A", registered: true, archived: false, online: true,
        environmentRevision: 0, catalogRevision: 0, grantEpoch: hostAGrant, policyRevision: 1, switchRevision: rev,
        enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [], connectorRevisions: {}, expiresAt: now + 300_000,
      }] : []),
    ];
  };

  const texts = new Map();
  const server = new BotWssServer({
    admission, engine: { readTaskText: (_s, id) => texts.get(id) ?? null }, ledger, sandbox: {},
    host: "127.0.0.1", port: 0, now: () => now,
    dshDispatch,
    dshTaskWrites: true,
    // Exact production wiring from index.ts!
    createTaskCall: ({ session, scope, authorize, signal }) => createDshTaskCall({
      sync: fakeSync, nodeKeyPair: nodeKey, dial: async () => { throw new Error("unexpected"); },
      scope, authorize, signal,
      verifyHostGrant: (hostId, grantEpoch) => {
        const current = dshDispatch.grantEpochForHost(session, hostId);
        if (current === undefined) throw new Error("should throw BotError");
        if (current !== grantEpoch) throw new Error("epoch mismatch");
      },
      trackOperation: dshDispatch.trackTaskOperation.bind(dshDispatch),
    }),
    createTaskLookup: ({ session, scope, authorize, signal }) => createDshTaskLookup({
      sync: fakeSync, nodeKeyPair: nodeKey, dial: async () => { throw new Error("unexpected"); },
      scope, authorize, signal,
      resolveGrantEpoch: hostId => dshDispatch.grantEpochForHost(session, hostId),
      trackOperation: dshDispatch.trackTaskOperation.bind(dshDispatch),
    }),
  });
  const { url } = await server.listen();
  t.after(async () => { dshDispatch.close(); await server.close(); });

  const ws = connectWs(url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const appClient = new BotAppHandshakeClient({ binding, lease: signedLease, deviceKeyPair: deviceKey, time: () => ({ now, trusted: true, lastTrustedNow: now }) });
  const acc = await ws.handshake(appClient, [
    BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS,
    BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_EXECUTE,
  ]);
  assert.equal(acc.t, "bot/accepted");

  const scope = { platformId, nodeId, accountId, botId, threadId, spaceId, deviceId, deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1 };
  texts.set("m1", "Deploy to Host A");
  ledger.rememberTaskInput(scope, "m1", "Deploy to Host A");

  const resv = await ws.rpc("bot/task/resolve", { threadId, messageIds: ["m1"] });
  const built = await ws.rpc("bot/task/context/build", { threadId, operationId: "b1", routeId: resv.value.routes[0].routeId, messageIds: ["m1"] });
  const prep = await ws.rpc("bot/task/prepare", { threadId, operationId: "p1", routeId: resv.value.routes[0].routeId, contextId: built.value.contextId, actions: ["writeCode"] });
  await ws.rpc("bot/task/confirm", { threadId, operationId: "c1", taskId: prep.value.taskId, previewId: prep.value.previewId, digest: prep.value.digest, decision: "allow" });

  // 1) Start `bot/task/send` targeting Host A. While in-flight, revoke ONLY Host A (Host B remains granted!).
  const sendP = ws.rpc("bot/task/send", { threadId, taskId: prep.value.taskId });
  await syncEntered.promise;
  hostAGrant = null;
  currentPolicy = buildPolicy();
  dshDispatch.enforcePolicy();

  const sendRes = await sendP;
  assert.equal(syncAborted, true, "Host A revocation must abort in-flight signal even when Host B stays granted");
  assert.equal(sendRes.ok, false);
  assert.equal(sendRes.error.code, "dsh/result-unknown");

  // 2) Re-grant Host A at the original epoch 5 so statusCommand passes, start `bot/task/status`, then rotate Host A epoch to 6 mid-flight!
  hostAGrant = 5;
  currentPolicy = buildPolicy();
  const cmdRow = ledger.tasks.db.prepare("SELECT command_id, request_id FROM task_commands LIMIT 1").get();
  assert.ok(cmdRow);
  syncEntered = Promise.withResolvers();
  syncAborted = false;
  const statusP = ws.rpc("bot/task/status", { threadId, taskId: prep.value.taskId, commandId: cmdRow.command_id, requestId: cmdRow.request_id });
  await syncEntered.promise;
  hostAGrant = 6;
  currentPolicy = buildPolicy();
  dshDispatch.enforcePolicy();

  const statusRes = await statusP;
  assert.equal(syncAborted, true, "Host A grantEpoch rotation must abort in-flight bot/task/status while Host B stays granted");
  assert.equal(statusRes.ok, false);
  assert.equal(statusRes.error.code, "dsh/result-unknown");

  // 3) Real `discoverTasks()` is ALSO tracked in `#active` and aborted immediately on Host A revocation!
  useRealDiscover = true;
  syncEntered = Promise.withResolvers();
  syncAborted = false;
  const discP = ws.rpc("bot/task/resolve", { threadId, messageIds: ["m1"], hostId: hostA });
  await syncEntered.promise;
  hostAGrant = null;
  currentPolicy = buildPolicy();
  dshDispatch.enforcePolicy();

  const discRes = await discP;
  assert.equal(syncAborted, true, "Real discoverTasks must abort immediately on Host A revocation");
  assert.equal(discRes.ok, false);
  assert.ok(taskDirectoryCalls >= 3);
});

test("R1 regression P1-6 & P2-2: managed task RPC errors sanitize raw Error/TimeoutError on wire and BotLedger forwards trusted clock to TaskService", async t => {
  // P2-2: Verify BotLedger forwards custom trusted clock into TaskService (not local Date.now).
  const dir = mkdtempSync(join(tmpdir(), "bot-p2-2-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const customClock = 1_850_000_000_000;
  const customLedger = new BotLedger(join(dir, "clock.sqlite"), { now: () => customClock });
  t.after(() => customLedger.close());
  const testScope = {
    platformId: "p", nodeId: "n", accountId: "a", botId: "b", threadId: "t", spaceId: "s",
    deviceId: "d", deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
  };
  customLedger.rememberTaskInput(testScope, "m_clk", "hello clock");
  const r = await customLedger.tasks.handle(testScope, "bot/task/resolve", { messageIds: ["m_clk"] }, {
    assertAccess() {},
    readMessage: async id => customLedger.taskInput(testScope, id, "hello clock"),
    matchesSnapshot: () => true,
    discover: async () => [{
      hostId: "h1", projectId: "demo", versionFamily: "default", workspaceId: "ws1", title: "WS1",
      registered: true, archived: false, online: true, environmentRevision: 0, catalogRevision: 0,
      grantEpoch: 1, policyRevision: 1, switchRevision: 1, enforceableActions: ["inspect"],
      skillIds: [], connectorRevisions: {}, expiresAt: customClock + 60_000,
    }],
  });
  const row = customLedger.tasks.db.prepare("SELECT data FROM task_records WHERE kind='route' AND id=?").get(r.routes[0].routeId);
  const routeData = row ? JSON.parse(row.data) : null;
  assert.ok(routeData && routeData.expiresAt >= customClock && routeData.expiresAt <= customClock + 60_000, `expected route expiry anchored to customClock ${customClock}, got ${routeData?.expiresAt}`);

  // P1-6: Raw SQLite/internal Errors and DOMException TimeoutError never leak raw messages on managed task RPCs!
  let mode = "sqlite";
  const f = await createTaskServerFixture(t, {
    taskWrites: true,
    callHandler: async () => {
      if (mode === "timeout") throw new DOMException("The operation was aborted due to timeout at /secret/internal", "TimeoutError");
      throw new Error("SQLITE_BUSY: /var/private/ledger.sqlite locked");
    },
    lookupHandler: async () => { throw new Error("should not reach"); },
  });
  f.rememberMessage("m1", "Trigger sanitized error");
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(appClientFor(f), [
    BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS,
    BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_EXECUTE,
  ]);
  assert.equal(acc.t, "bot/accepted");

  // Inject raw Error from discoverTasks during `bot/task/resolve`.
  const origDiscover = f.dshDispatch.discoverTasks;
  f.dshDispatch.discoverTasks = async () => { throw new Error("SQLITE_CORRUPT: /Users/secret/ledger.sqlite"); };
  const errResolve = await ws.rpc("bot/task/resolve", { threadId: f.threadId, messageIds: ["m1"] });
  assert.equal(errResolve.ok, false);
  assert.equal(errResolve.error.code, "internal/error");
  assert.equal(errResolve.error.message.includes("SQLITE"), false, `raw message leaked: ${errResolve.error.message}`);
  assert.equal(errResolve.error.message.includes("/Users/secret"), false);
  assert.equal(errResolve.error.details, undefined);

  // R2 N-10 / R3 N3-4: the curated payload-overflow text (thrown by `encodeTaskCommand`) reaches the wire unchanged,
  // while any other BotError message on the task RPC path is replaced by the code's default text.
  const { BotError: WireBotError } = await import("@dsh-mobile/protocol");
  f.dshDispatch.discoverTasks = async () => { throw new WireBotError("protocol/args-invalid", "任务完整载荷超出编码限制或包含不支持的字段"); };
  const curated = await ws.rpc("bot/task/resolve", { threadId: f.threadId, messageIds: ["m1"] });
  assert.equal(curated.ok, false);
  assert.equal(curated.error.code, "protocol/args-invalid");
  assert.equal(curated.error.message, "任务完整载荷超出编码限制或包含不支持的字段");
  f.dshDispatch.discoverTasks = async () => { throw new WireBotError("protocol/args-invalid", "internal detail /var/private/x.sqlite"); };
  const uncurated = await ws.rpc("bot/task/resolve", { threadId: f.threadId, messageIds: ["m1"] });
  assert.equal(uncurated.error.code, "protocol/args-invalid");
  assert.equal(uncurated.error.message.includes("/var/private"), false, `uncurated BotError message leaked: ${uncurated.error.message}`);
  assert.equal(uncurated.error.message, new WireBotError("protocol/args-invalid").message);

  // Restore discoverTasks, prepare+confirm, then trigger raw TimeoutError from createTaskCall factory!
  f.dshDispatch.discoverTasks = origDiscover;
  const resv = await ws.rpc("bot/task/resolve", { threadId: f.threadId, messageIds: ["m1"] });
  const built = await ws.rpc("bot/task/context/build", { threadId: f.threadId, operationId: "b1", routeId: resv.value.routes[0].routeId, messageIds: ["m1"] });
  const prep = await ws.rpc("bot/task/prepare", { threadId: f.threadId, operationId: "p1", routeId: resv.value.routes[0].routeId, contextId: built.value.contextId, actions: ["inspect"] });
  await ws.rpc("bot/task/confirm", { threadId: f.threadId, operationId: "c1", taskId: prep.value.taskId, previewId: prep.value.previewId, digest: prep.value.digest, decision: "allow" });

  // Simulate raw TimeoutError thrown directly by commands.send (bypassing TaskCommands catch, e.g. AbortSignal.timeout in trackTaskOperation).
  const origSend = f.ledger.commands.send;
  f.ledger.tasks.handle; // ensure initialized
  const origTrack = f.dshDispatch.trackTaskOperation.bind(f.dshDispatch);
  f.dshDispatch.trackTaskOperation = async () => {
    throw new DOMException("The operation was aborted due to timeout at /secret/socket", "TimeoutError");
  };
  const errTimeout = await ws.rpc("bot/task/send", { threadId: f.threadId, taskId: prep.value.taskId });
  assert.equal(errTimeout.ok, false);
  assert.equal(errTimeout.error.code, "dsh/result-unknown");
  assert.equal(errTimeout.error.message.includes("/secret/socket"), false, `raw timeout leaked: ${errTimeout.error.message}`);
  assert.equal(errTimeout.error.details, undefined);
  f.dshDispatch.trackTaskOperation = origTrack;
  assert.ok(origSend);
});
