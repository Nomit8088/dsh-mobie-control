import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PERSONAL,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_THREADS,
  BOT_DSH_CONFIG_PERSONAL_METHODS,
  platformCanonicalJson,
} from "@dsh-mobile/protocol";
import { nodeSha256Hex } from "../lib/admission.js";
import { DispatchConfigService } from "../lib/dispatch-config-service.js";
import { BotLedger } from "../lib/ledger.js";
import {
  DispatchConfigService as BridgeDispatchConfig,
  personalConfigOwnerKey,
} from "../../dsh-mobile-bridge/lib/dispatch-config.js";
import { PersonalHost } from "../../dsh-mobile-bridge/lib/personal-host.js";
import { dispatchWorkspaces } from "./dispatch-config-round.fixture.mjs";

const sha256 = v => nodeSha256Hex(Buffer.from(v));
const ACC_A = "acc_QQQQQQQQQQQQQQQQQQQQQQ";
const BOT_A = "bot_alpha";
const NODE_A = "bn_11111111111111111111111111111111";
const HOST_1 = "h_11111111111111111111111111111111";
const THREAD = "th_main_001";
const opId = tag => `op_${Buffer.from(sha256(tag).slice(0, 32), "hex").toString("base64url")}`;

function makeSession() {
  return {
    nodeId: NODE_A,
    botId: BOT_A,
    accountId: ACC_A,
    registrationId: "reg_QQQQQQQQQQQQQQQQQQQQQQ",
    deviceId: "dev_1",
    loginSessionId: "login_1",
    deviceKeyFingerprint: "f".repeat(43),
    leaseId: "lease_1",
    bindingId: "bind_1",
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: 10_000_000,
    loginAbsoluteExpiresAt: 10_000_000,
    scope: {
      nodeId: NODE_A,
      botId: BOT_A,
      accountId: ACC_A,
      threadId: THREAD,
      botGrantEpoch: 1,
      personalDefinitionRevision: 1,
      accountPolicyRevision: 1,
      allowedModels: ["m1"],
      defaultModel: "m1",
      permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
      capabilityPacks: ["core"],
      quotas: { maxDailyTokens: 1000, maxDailyTurns: 10, maxDailySearches: 0, maxDailyBrowserPages: 0, maxBrowserMinutesPerTurn: 0, maxActiveSchedules: 0, minScheduleIntervalSec: 60 },
    },
    context: {
      botId: BOT_A,
      threadId: THREAD,
      authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
      negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_DISPATCH_CONFIG],
      capabilityPacks: ["core"],
      modelCatalog: ["m1"],
      selectedModel: "m1",
      activeTurn: null,
      pendingConfirmations: [],
      dshDispatch: true,
      personal: true,
      privateRecords: true,
      privateApproval: true,
      dispatchConfig: true,
    },
  };
}

async function setupQueueFixture(t, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-r4-pqueue-"));
  const bridgeDir = join(dir, "bridge");
  mkdirSync(join(bridgeDir, "ws_1"), { recursive: true });
  const nowBox = { now: 10_000 };
  const ledgerPath = join(dir, "ledger.sqlite");
  let ledger = new BotLedger(ledgerPath, { now: () => nowBox.now });
  const now = () => nowBox.now;
  const events = [];
  const promptCalls = [];
  const wsDir = realpathSync.native(join(bridgeDir, "ws_1"));
  const sessionObj = {
    id: "sess_a",
    seq: 0,
    inheritedEventCount: 0,
    header: { cwd: wsDir },
    append(type, data) {
      const ev = { seq: sessionObj.seq++, type, data, time: nowBox.now };
      events.push(ev);
      return ev;
    },
    listEvents: () => [...events],
    snapshotEvents: () => [...events],
    getEvent: seq => events[seq],
  };
  let currentModel = { provider: "openai", model: "gpt-5", reasoningEffort: "medium" };
  let inspectFail = false;
  let inspectForceIncomplete = false;
  let hostRevoked = false;
  const agent = {
    id: "sess_a",
    status: "idle",
    session: sessionObj,
    inbox: { nextTurn: [], nextStep: [] },
    model: {
      current: () => ({ ...currentModel }),
      select(sel) { currentModel = { ...sel }; sessionObj.append("model/selection", { ...sel }); },
    },
  };
  let bridgeCfg = new BridgeDispatchConfig(bridgeDir, now);
  let personalHost = new PersonalHost(bridgeDir);
  const ownerIdentity = JSON.stringify([ACC_A, NODE_A, HOST_1, 1]);
  const ownerKey = personalConfigOwnerKey(ACC_A, NODE_A, BOT_A, HOST_1, 1);
  const scope = {
    accountId: ACC_A, nodeId: NODE_A, hostId: HOST_1, grantEpoch: 1,
    authorize() { if (hostRevoked) throw new Error("permission/denied"); },
    trustedNow: now, leaseRemainingMs: () => 600_000,
    configScope: "cfg_scope_1",
    configLease: { payload: { botId: BOT_A, hostId: HOST_1, route: "personal", botHostGrantEpoch: 1, allowedMethods: [...BOT_DSH_CONFIG_PERSONAL_METHODS] } },
  };
  const workspaces = dispatchWorkspaces([["ws_1", sessionObj]]);
  const controller = {
    list: async () => ({ items: [{ sessionId: "sess_a", running: agent.status === "running", projections: { values: { workingDirectory: wsDir } } }] }),
    projections: async () => ({ kind: "sequenced", asOfSeq: sessionObj.seq - 1, values: { workingDirectory: wsDir, modelSelection: { next: currentModel }, sessionListMetadata: { blank: false } } }),
    state: async () => ({ active: true, running: agent.status === "running", cursor: sessionObj.seq - 1, queue: [...agent.inbox.nextTurn, ...agent.inbox.nextStep], pendingInput: [] }),
  };
  const modelController = {
    catalog: async () => ({
      default: { provider: "openai", model: "gpt-5", reasoningEffort: "medium" },
      groups: [{ id: "openai", models: [
        { id: "gpt-5", name: "GPT-5", reasoning: { efforts: ["low", "medium", "high"], defaultEffort: "medium" } },
        { id: "gpt-5-mini", name: "GPT-5 Mini", reasoning: { efforts: ["low", "medium"], defaultEffort: "low" } },
      ] }],
      failures: [],
    }),
  };
  const sessions = {
    resolveAgent: async id => { if (id !== "sess_a") throw new Error("missing"); return agent; },
    prompt: async req => {
      promptCalls.push(req);
      const msg = { id: `m_${promptCalls.length}`, role: "user", content: req.content, source: { kind: "user", rpcId: req.requestId } };
      sessionObj.append("agent/inbox/spliced", { target: "next-turn", start: 0, inserted: [msg] });
      agent.inbox.nextTurn.push(msg);
      return { accepted: true };
    },
    cancel: async () => {},
    create: async () => { throw new Error("unexpected create"); },
  };
  const personalDeps = () => ({
    sessions, controller, workspaces,
    agent: id => (id === "sess_a" ? agent : undefined),
    agents: () => [agent],
    jobs: () => [],
    pending: () => false,
    approval: () => true,
    flush: async () => true,
    lookupConfigIntent: (sendRequestId, sessionId, identity) => bridgeCfg.lookupPersonalIntent(ownerKey, sessionId, sendRequestId, identity),
    authorize() { if (hostRevoked) throw new Error("permission/denied"); },
  });
  const cfgDeps = {
    ctx: { get: name => name === "modelController" ? modelController : undefined }, sessions, controller, workspaces,
    agent: id => (id === "sess_a" ? agent : undefined),
    pending: () => false, jobs: () => [], flush: async () => true, approval: () => true,
    readPersonalCursor: async (_s, sessionId) => {
      const r = await personalHost.control(ownerIdentity, { botId: BOT_A, hostId: HOST_1 }, { botId: BOT_A, action: "observe", sessionId }, personalDeps());
      return "observation" in r ? r.observation.cursor : undefined;
    },
    authorize() { if (hostRevoked) throw new Error("permission/denied"); }, now,
  };
  const finishTurn = (turnNum, reasonKind, headerOverride) => {
    const msg = agent.inbox.nextTurn.shift();
    assert.ok(msg);
    agent.status = "running";
    sessionObj.append("turn/start", { turn: turnNum });
    sessionObj.append("agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
    sessionObj.append("user/message", msg);
    if (!inspectForceIncomplete) {
      sessionObj.append("step/start", { turn: turnNum, step: 1 });
      sessionObj.append("request/header", { header: { config: headerOverride ?? agent.model.current() } });
      sessionObj.append("assistant/message", { turn: turnNum, step: 1 });
    }
    sessionObj.append("turn/end", { turn: turnNum, reason: { kind: reasonKind } });
    agent.status = "idle";
  };

  const makeDsh = () => ({
    supportsDispatchConfig: true,
    authorizedHosts: () => hostRevoked ? [] : [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, grantEpoch: 1 }],
    canSee: (_s, h) => !hostRevoked && h === HOST_1,
    usable: () => !hostRevoked,
    switchRevision: () => ({ enabled: true, revision: 1 }),
    resolveTimelineSpaceId: () => "space_11111111111111111111111111111111",
    personalEpoch: (_s, h) => sha256(platformCanonicalJson([h, 1, 1])),
    read: async (_s, q) => q.action === "list_workspaces"
      ? { workspaces: [{ workspaceId: "ws_1", title: "Work" }] }
      : { sessions: [{ sessionId: "sess_a", title: "A" }] },
    configCatalog: async (_s, args) => ({ catalog: await bridgeCfg.catalog(scope, args, cfgDeps), policyRevision: 1, grantEpoch: 1, switchRevision: 1 }),
    configOpen: (_s, args) => bridgeCfg.open(scope, args, cfgDeps),
    configSend: (_s, args) => bridgeCfg.send(scope, args, cfgDeps),
    configInspect: async (_s, _h, _r, args) => {
      if (inspectFail) throw new Error("host offline");
      return bridgeCfg.inspect(scope, args, cfgDeps);
    },
    personal: async (_s, _h, req) => {
      const { botId: _b, ...body } = req;
      return personalHost.control(ownerIdentity, { botId: BOT_A, hostId: HOST_1 }, { botId: BOT_A, ...body }, personalDeps());
    },
  });

  const admission = { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: 5_000_000 } }), getBotConfig: () => ({ ownerAccountId: ACC_A }) };
  let dsh = makeDsh();
  ledger.personal.attach(dsh);
  let service = new DispatchConfigService({ ledger, dsh, admission, now, accountDispatchConfigEnabled: a => a === ACC_A, ...opts });
  const session = makeSession();
  const rpc = (m, args) => service.rpc(session, `bot/dispatch/${m}`, { schemaVersion: 1, threadId: THREAD, ...args }, AbortSignal.timeout(5000));
  const tick = async () => { nowBox.now += 1600; await ledger.personal.tick(); };
  const enqueueDirect = async (tag, text) => {
    const o = await rpc("origin", { kind: "direct", text, operationId: opId(`${tag}_o`) });
    const ws = await rpc("options", { originRef: o.originRef, parentOptionId: HOST_1 });
    const page = await rpc("options", { originRef: o.originRef, parentOptionId: ws.items[0].optionId });
    const target = page.items.find(i => i.route === "personal" && i.mode === "continue" && i.sessionId === "sess_a");
    const { preview } = await rpc("prepare", { originRef: o.originRef, originRevision: o.originRevision, targetRef: target.targetRef, optionsRevision: page.revision, operationId: opId(`${tag}_p`) });
    return rpc("confirm", { previewId: preview.previewId, confirmId: preview.confirmId, expectedRevision: preview.revision, bindingDigest: preview.bindingDigest, choice: preview.choice, scope: "session", secondCheckConfirmed: true, operationId: opId(`${tag}_c`) });
  };
  const restart = () => {
    bridgeCfg.close();
    personalHost.close();
    bridgeCfg = new BridgeDispatchConfig(bridgeDir, now);
    personalHost = new PersonalHost(bridgeDir);
    ledger.close();
    ledger = new BotLedger(ledgerPath, { now });
    ledger.dispatchConfig.recover(now());
    dsh = makeDsh();
    ledger.personal.attach(dsh);
    service = new DispatchConfigService({ ledger, dsh, admission, now, accountDispatchConfigEnabled: a => a === ACC_A, ...opts });
  };

  t.after(() => {
    try { bridgeCfg.close(); } catch {}
    try { personalHost.close(); } catch {}
    try { ledger.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    get ledger() { return ledger; },
    get service() { return service; },
    rpc, tick, enqueueDirect, finishTurn, restart,
    session, agent, sessionObj, events, promptCalls, nowBox,
    setInspectFail: v => { inspectFail = v; },
    setIncomplete: v => { inspectForceIncomplete = v; },
    setRevoked: v => { hostRevoked = v; },
    setModel: sel => { currentModel = { ...sel }; },
  };
}

for (const preload of [false, true]) {
  for (const manualInspect of [true, false]) {
    test(`Round 4 Issues 1 & 2: preload=${preload} manualInspect=${manualInspect} sends both unchanged-config items and auto-reconciles without turn/busy`, async t => {
      const fx = await setupQueueFixture(t);
      const initial = fx.agent.model.current();
      const first = await fx.enqueueDirect("one", "First prompt");
      if (preload) {
        assert.equal((await fx.enqueueDirect("two", "Second prompt")).task.delivery, "queued");
      }
      await fx.tick();
      assert.equal(fx.promptCalls.length, 1);

      fx.finishTurn(1, "completed");
      if (manualInspect) {
        await fx.rpc("inspect", { dispatchId: first.dispatchId, attemptId: first.attemptId });
      }
      await fx.tick();
      assert.deepEqual(fx.agent.model.current(), initial);
      assert.equal(fx.events.filter(e => e.type === "model/selection").length, 0);
      assert.equal(fx.events.filter(e => e.type === "request/header").length, 1);

      if (!preload) {
        const stored1 = fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, first.dispatchId);
        assert.equal(stored1.result, "succeeded");
        const qBefore = await fx.rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
        assert.equal(qBefore.items.length, 0);
        assert.equal(qBefore.paused, false);
        assert.equal((await fx.enqueueDirect("two", "Second prompt")).task.delivery, "queued");
      }

      await fx.tick();
      await fx.tick();
      const qAfter = await fx.rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
      assert.equal(fx.promptCalls.length, 2);
      assert.equal(qAfter.paused, false);
      const tasks = fx.ledger.dispatchConfig.listTasksForTopic(fx.session, { threadId: THREAD });
      assert.equal(tasks.find(x => x.dispatchId === first.dispatchId).result, "succeeded");
    });
  }
}

test("Round 4 Issue 1 safety: real drift, A->B->A (model/selection & request/header), malformed header, and revoked host still pause", async t => {
  // Case A: A -> B -> A via model/selection events
  {
    const fx = await setupQueueFixture(t);
    await fx.enqueueDirect("aba_m1", "Item 1");
    await fx.enqueueDirect("aba_m2", "Item 2");
    await fx.tick();
    fx.finishTurn(1, "completed");
    fx.agent.model.select({ provider: "openai", model: "gpt-5-mini", reasoningEffort: "low" });
    fx.agent.model.select({ provider: "openai", model: "gpt-5", reasoningEffort: "medium" });
    await fx.tick();
    await fx.tick();
    const q = await fx.rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
    assert.equal(q.paused, true);
    assert.equal(q.reason, "config_drifted");
    assert.equal(fx.promptCalls.length, 1);
  }
  // Case B: A -> B -> A via foreign request/header events (zero model/selection events!)
  {
    const fx = await setupQueueFixture(t);
    await fx.enqueueDirect("aba_h1", "Item 1");
    await fx.enqueueDirect("aba_h2", "Item 2");
    await fx.tick();
    fx.finishTurn(1, "completed", { provider: "openai", model: "gpt-5-mini", reasoningEffort: "low" });
    fx.sessionObj.append("request/header", { header: { config: { provider: "openai", model: "gpt-5", reasoningEffort: "medium" } } });
    await fx.tick();
    await fx.tick();
    const q = await fx.rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
    assert.equal(q.paused, true);
    assert.equal(q.reason, "config_drifted");
    assert.equal(fx.promptCalls.length, 1);
  }
  // Case C: malformed request/header fails closed
  {
    const fx = await setupQueueFixture(t);
    await fx.enqueueDirect("bad_h1", "Item 1");
    await fx.enqueueDirect("bad_h2", "Item 2");
    await fx.tick();
    fx.finishTurn(1, "completed", { provider: "bad value!" });
    await fx.tick();
    await fx.tick();
    const q = await fx.rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
    assert.equal(q.paused, true);
    assert.equal(q.reason, "config_drifted");
    assert.equal(fx.promptCalls.length, 1);
  }
  // Case D: revoked host denies send
  {
    const fx = await setupQueueFixture(t);
    await fx.enqueueDirect("rev_1", "Item 1");
    await fx.enqueueDirect("rev_2", "Item 2");
    await fx.tick();
    fx.finishTurn(1, "completed");
    await fx.tick();
    fx.setRevoked(true);
    await fx.tick();
    assert.equal(fx.promptCalls.length, 1);
  }
});

test("Round 4 Issue 2 safety: offline inspect keeps occupancy locked & retries after restart; incomplete evidence settles as turn_end; failed/cancelled pause and settle", async t => {
  // Offline during auto-inspect -> occupancy stays locked until host returns, even across cold restart!
  {
    const fx = await setupQueueFixture(t);
    const first = await fx.enqueueDirect("off_1", "Item 1");
    await fx.tick();
    assert.equal(fx.promptCalls.length, 1);
    fx.setInspectFail(true);
    fx.finishTurn(1, "completed");
    await fx.tick(); // pops item 1, saves outbox, inspect fails -> freshness=offline, occupancy locked!
    const mid = fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, first.dispatchId);
    assert.equal(mid.freshness, "offline");
    assert.equal(mid.result, "running");
    // Host is offline: attempting second item must still be blocked or never fake succeeded!
    fx.restart();
    fx.setInspectFail(false);
    fx.nowBox.now += 6_000;
    await fx.ledger.personal.tick(); // outbox retry reconciles after cold restart!
    const settled = fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, first.dispatchId);
    assert.equal(settled.result, "succeeded");
    assert.equal(settled.freshness, "current");
    assert.equal((await fx.enqueueDirect("off_2", "Item 2")).task.delivery, "queued");
  }
  // Incomplete evidence (no request/header) settles honestly as turn_end, NEVER succeeded
  {
    const fx = await setupQueueFixture(t);
    const first = await fx.enqueueDirect("inc_1", "Item 1");
    await fx.tick();
    fx.setIncomplete(true);
    fx.finishTurn(1, "completed");
    await fx.tick();
    const settled = fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, first.dispatchId);
    assert.equal(settled.result, "turn_end");
    assert.notEqual(settled.result, "succeeded");
  }
  // Failed & cancelled auto-settle without manual inspect and keep queue paused
  {
    const fx = await setupQueueFixture(t);
    const f1 = await fx.enqueueDirect("fail_1", "Fail me");
    await fx.tick();
    fx.finishTurn(1, "error");
    await fx.tick();
    const q1 = await fx.rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
    assert.equal(q1.paused, true);
    assert.equal(fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, f1.dispatchId).result, "failed");

    await fx.ledger.personal.request(fx.session, { action: "resume", hostId: HOST_1, sessionId: "sess_a", revision: q1.queueRevision });
    const c1 = await fx.enqueueDirect("can_1", "Cancel me");
    await fx.tick();
    fx.finishTurn(2, "aborted");
    await fx.tick();
    const q2 = await fx.rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
    assert.equal(q2.paused, true);
    assert.equal(fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, c1.dispatchId).result, "cancelled");
  }
});

test("Round 4 Issues 3 & 4: cross-page target revision & ordinary <-> personal revise obey protocol invariants and hide forbidden personal targets", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-r4-routes-"));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"), { now: () => 10_000 });
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  let liveHumanOk = true;
  const session = makeSession();
  const dsh = {
    supportsDispatchConfig: true,
    authorizedHosts: () => [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, grantEpoch: 1 }],
    canSee: (_s, h) => h === HOST_1,
    usable: () => true,
    switchRevision: () => ({ enabled: true, revision: 1 }),
    read: async (_s, q) => q.action === "list_workspaces"
      ? { workspaces: [{ workspaceId: "ws_1", title: "Work" }] }
      : { sessions: Array.from({ length: 16 }, (_, i) => ({ sessionId: `sess_${i}`, title: `Session ${i}` })) },
    configCatalog: async (_s, args) => ({
      catalog: {
        catalogRevision: "a".repeat(64),
        configRevision: args.target.route === "personal" ? "c".repeat(64) : "b".repeat(64),
        models: [{ provider: "openai", model: "m1", name: "M1", efforts: ["low", "high"], defaultEffort: "low", effortSupport: "selectable" }],
        selected: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" },
        origin: args.target.mode === "create" ? "host_default" : "session",
        partial: false, busy: false, expiresAt: 2_000_000,
      },
      policyRevision: 1, grantEpoch: 1, switchRevision: 1,
    }),
  };
  ledger.personal.attach(dsh);
  const service = new DispatchConfigService({
    ledger, dsh, now: () => 10_000,
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: 5_000_000 } }), getBotConfig: () => ({ ownerAccountId: ACC_A }) },
    accountDispatchConfigEnabled: a => a === ACC_A,
    readUserMessage: () => liveHumanOk ? { text: "Check", hasAttachments: false, isQuoteEnvelope: false, sourceKind: "user", revision: 1 } : null,
    readPendingDispatch: () => ({
      confirmId: "cfm_pend_1",
      auth: { hostId: HOST_1, workspaceId: "ws_1", grantEpoch: 1, switchRevision: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1 },
      source: { threadId: THREAD, requestId: "req_1", turnId: "t_1", sourceMessageId: "assistant:t_1", sourceKind: "assistant", sourceRevision: 1 },
      target: { hostId: HOST_1, workspaceId: "ws_1", route: "ordinary", mode: "create" },
      hostName: "Mac", workspaceName: "Work", instruction: "Assistant pending", expiresAt: 500_000,
    }),
  });
  const rpc = (m, args) => service.rpc(session, `bot/dispatch/${m}`, { schemaVersion: 1, threadId: THREAD, ...args }, AbortSignal.timeout(5000));

  // Pagination: selecting page-1 target with page-1 revision succeeds even after fetching page 2
  const o = await rpc("origin", { kind: "direct", text: "Check", operationId: opId("rt_o") });
  const ws = await rpc("options", { originRef: o.originRef, parentOptionId: HOST_1 });
  const p1 = await rpc("options", { originRef: o.originRef, parentOptionId: ws.items[0].optionId });
  assert.ok(p1.nextCursor);
  const p2 = await rpc("options", { originRef: o.originRef, parentOptionId: ws.items[0].optionId, cursor: p1.nextCursor, expectedRevision: p1.revision });
  assert.notEqual(p1.revision, p2.revision);
  const ordCreate = p1.items.find(i => i.mode === "create" && i.route === "ordinary");
  await assert.rejects(
    rpc("prepare", { originRef: o.originRef, originRevision: o.originRevision, targetRef: ordCreate.targetRef, optionsRevision: p2.revision, operationId: opId("rt_bad") }),
    { code: "dsh/target-changed" },
  );
  const { preview: pv1 } = await rpc("prepare", { originRef: o.originRef, originRevision: o.originRevision, targetRef: ordCreate.targetRef, optionsRevision: p1.revision, operationId: opId("rt_p1") });
  assert.equal(pv1.target.route, "ordinary");
  assert.equal("humanSource" in pv1, false);
  assert.equal("executeBy" in pv1, false);

  // ordinary -> personal
  const rWs = await rpc("options", { previewId: pv1.previewId, parentOptionId: HOST_1 });
  const rPage = await rpc("options", { previewId: pv1.previewId, parentOptionId: rWs.items[0].optionId });
  const persCont = rPage.items.find(i => i.mode === "continue" && i.route === "personal");
  const { preview: pv2 } = await rpc("revise", {
    previewId: pv1.previewId, expectedRevision: pv1.revision, operationId: opId("rt_o2p"),
    targetRef: persCont.targetRef, optionsRevision: rPage.revision,
  });
  assert.equal(pv2.target.route, "personal");
  assert.ok(pv2.humanSource);
  assert.ok(pv2.executeBy);
  assert.equal(pv2.needsSecondCheck, true);

  // personal -> ordinary
  const ordCont = rPage.items.find(i => i.mode === "continue" && i.route === "ordinary");
  const { preview: pv3 } = await rpc("revise", {
    previewId: pv1.previewId, expectedRevision: pv2.revision, operationId: opId("rt_p2o"),
    targetRef: ordCont.targetRef, optionsRevision: rPage.revision,
  });
  assert.equal(pv3.target.route, "ordinary");
  assert.equal("humanSource" in pv3, false);
  assert.equal("executeBy" in pv3, false);

  // Pending origin without humanSource MUST hide personal targets in options and reject revise to personal
  const op = await rpc("origin", { kind: "pending", confirmId: "cfm_pend_1", operationId: opId("pend_o") });
  const { preview: pvp } = await rpc("prepare", { originRef: op.originRef, originRevision: op.originRevision, operationId: opId("pend_p") });
  const pWs = await rpc("options", { previewId: pvp.previewId, parentOptionId: HOST_1 });
  const pTargets = await rpc("options", { previewId: pvp.previewId, parentOptionId: pWs.items[0].optionId });
  assert.equal(pTargets.items.some(i => i.route === "personal"), false);
  // Attempting to reuse a personal targetRef from the other preview fails closed and leaves pvp untouched!
  await assert.rejects(
    rpc("revise", { previewId: pvp.previewId, expectedRevision: pvp.revision, operationId: opId("pend_bad"), targetRef: persCont.targetRef, optionsRevision: rPage.revision }),
    { code: "dsh/target-changed" },
  );
  const stillPvp = await rpc("preview", { previewId: pvp.previewId });
  assert.equal(stillPvp.preview.revision, pvp.revision);
  assert.equal(stillPvp.preview.target.route, "ordinary");

  // Message-origin preview: withdrawing live human message blocks ordinary -> personal revise and keeps prior revision intact
  const om = await rpc("origin", { kind: "message", turnId: "t_msg_1", userMessageId: "user:t_msg_1", operationId: opId("msg_o") });
  const omWs = await rpc("options", { originRef: om.originRef, parentOptionId: HOST_1 });
  const omT = await rpc("options", { originRef: om.originRef, parentOptionId: omWs.items[0].optionId });
  const omOrd = omT.items.find(i => i.route === "ordinary" && i.mode === "create");
  const { preview: pvm } = await rpc("prepare", { originRef: om.originRef, originRevision: om.originRevision, targetRef: omOrd.targetRef, optionsRevision: omT.revision, operationId: opId("msg_p") });
  const omResWs = await rpc("options", { previewId: pvm.previewId, parentOptionId: HOST_1 });
  const omResT = await rpc("options", { previewId: pvm.previewId, parentOptionId: omResWs.items[0].optionId });
  const omPers = omResT.items.find(i => i.route === "personal" && i.mode === "continue");
  liveHumanOk = false;
  await assert.rejects(
    rpc("revise", { previewId: pvm.previewId, expectedRevision: pvm.revision, operationId: opId("msg_bad_p"), targetRef: omPers.targetRef, optionsRevision: omResT.revision }),
    { code: "private/stale" },
  );
  const stillPvm = await rpc("preview", { previewId: pvm.previewId });
  assert.equal(stillPvm.preview.revision, pvm.revision);
  assert.equal(stillPvm.preview.target.route, "ordinary");
});
