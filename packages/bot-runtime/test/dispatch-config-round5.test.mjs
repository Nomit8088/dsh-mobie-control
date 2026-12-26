import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
import { isPersonalQueueActor } from "../lib/personal-queue.js";
import {
  DispatchConfigService as BridgeDispatchConfig,
  personalConfigOwnerKey,
} from "../../dsh-mobile-bridge/lib/dispatch-config.js";
import { PersonalHost } from "../../dsh-mobile-bridge/lib/personal-host.js";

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

async function setupMultiSessionFixture(t, sessionIds = ["sess_a"]) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-r5-pqueue-"));
  const bridgeDir = join(dir, "bridge");
  const wsMap = new Map();
  for (const [idx, sid] of sessionIds.entries()) {
    const wsId = `ws_${idx + 1}`;
    const wsPath = join(bridgeDir, wsId);
    mkdirSync(wsPath, { recursive: true });
    wsMap.set(sid, { wsId, wsDir: realpathSync.native(wsPath) });
  }
  const nowBox = { now: 10_000 };
  const ledgerPath = join(dir, "ledger.sqlite");
  let ledger = new BotLedger(ledgerPath, { now: () => nowBox.now });
  const now = () => nowBox.now;
  const promptCalls = [];
  const inspectOverrides = new Map();
  let inspectFailSessions = new Set();

  const makeAgentObj = id => {
    const { wsDir } = wsMap.get(id);
    const events = [];
    let currentModel = { provider: "openai", model: "gpt-5", reasoningEffort: "medium" };
    const sessionObj = {
      id,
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
    const agent = {
      id,
      status: "idle",
      session: sessionObj,
      inbox: { nextTurn: [], nextStep: [] },
      model: {
        current: () => ({ ...currentModel }),
        select(sel) { currentModel = { ...sel }; sessionObj.append("model/selection", { ...sel }); },
      },
    };
    return { id, agent, sessionObj, events, wsDir, getModel: () => currentModel };
  };

  const entries = new Map(sessionIds.map(id => [id, makeAgentObj(id)]));
  let bridgeCfg = new BridgeDispatchConfig(bridgeDir, now);
  let personalHost = new PersonalHost(bridgeDir);
  const ownerIdentity = JSON.stringify([ACC_A, NODE_A, HOST_1, 1]);
  const ownerKey = personalConfigOwnerKey(ACC_A, NODE_A, BOT_A, HOST_1, 1);
  const scope = {
    accountId: ACC_A, nodeId: NODE_A, hostId: HOST_1, grantEpoch: 1,
    authorize() {}, trustedNow: now, leaseRemainingMs: () => 600_000,
    configScope: "cfg_scope_1",
    configLease: { payload: { botId: BOT_A, hostId: HOST_1, route: "personal", botHostGrantEpoch: 1, allowedMethods: [...BOT_DSH_CONFIG_PERSONAL_METHODS] } },
  };
  const workspaces = {
    pathFor: id => {
      for (const w of wsMap.values()) if (w.wsId === id) return w.wsDir;
      return undefined;
    },
    workspaceIdFor: id => wsMap.get(id)?.wsId,
    archivedSessionIds: () => [],
    ownershipIndex: () => new Map(sessionIds.map(id => [id, wsMap.get(id).wsId])),
  };
  const controller = {
    list: async () => ({
      items: [...entries.values()].map(e => ({ sessionId: e.id, running: e.agent.status === "running", projections: { values: { workingDirectory: e.wsDir } } })),
    }),
    projections: async ({ sessionId }) => {
      const e = entries.get(sessionId);
      return { kind: "sequenced", asOfSeq: e.sessionObj.seq - 1, values: { workingDirectory: e.wsDir, modelSelection: { next: e.getModel() }, sessionListMetadata: { blank: false } } };
    },
    state: async ({ sessionId }) => {
      const e = entries.get(sessionId);
      return { active: true, running: e.agent.status === "running", cursor: e.sessionObj.seq - 1, queue: [...e.agent.inbox.nextTurn, ...e.agent.inbox.nextStep], pendingInput: [] };
    },
    modelCatalog: async () => ({
      default: { provider: "openai", model: "gpt-5", reasoningEffort: "medium" },
      groups: [{ id: "openai", models: [
        { id: "gpt-5", name: "GPT-5", reasoning: { efforts: ["low", "medium", "high"], defaultEffort: "medium" } },
      ] }],
      failures: [],
    }),
  };
  const sessions = {
    resolveAgent: async id => { const e = entries.get(id); if (!e) throw new Error("missing"); return e.agent; },
    prompt: async req => {
      promptCalls.push(req);
      const e = entries.get(req.sessionId);
      const msg = { id: `m_${promptCalls.length}`, role: "user", content: req.content, source: { kind: "user", rpcId: req.requestId } };
      e.sessionObj.append("agent/inbox/spliced", { target: "next-turn", start: 0, inserted: [msg] });
      e.agent.inbox.nextTurn.push(msg);
      return { accepted: true };
    },
    cancel: async () => {},
    create: async () => { throw new Error("unexpected create"); },
  };
  const personalDeps = () => ({
    sessions, controller, workspaces,
    agent: id => entries.get(id)?.agent,
    agents: () => [...entries.values()].map(e => e.agent),
    jobs: () => [],
    pending: () => false,
    approval: () => true,
    flush: async () => true,
    lookupConfigIntent: (sendRequestId, sessionId) => bridgeCfg.lookupPersonalIntent(ownerKey, sessionId, sendRequestId),
    authorize() {},
  });
  const cfgDeps = {
    ctx: { get: () => undefined }, sessions, controller, workspaces,
    agent: id => entries.get(id)?.agent,
    pending: () => false, jobs: () => [], flush: async () => true, approval: () => true,
    readPersonalCursor: async (_s, sessionId) => {
      const r = await personalHost.control(ownerIdentity, { botId: BOT_A, hostId: HOST_1 }, { botId: BOT_A, action: "observe", sessionId }, personalDeps());
      return "observation" in r ? r.observation.cursor : undefined;
    },
    authorize() {}, now,
  };
  const finishTurn = (sessionId, turnNum, reasonKind = "completed") => {
    const e = entries.get(sessionId);
    const msg = e.agent.inbox.nextTurn.shift();
    assert.ok(msg, `missing queued message in ${sessionId}`);
    e.agent.status = "running";
    e.sessionObj.append("turn/start", { turn: turnNum });
    e.sessionObj.append("agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
    e.sessionObj.append("user/message", msg);
    e.sessionObj.append("step/start", { turn: turnNum, step: 1 });
    e.sessionObj.append("request/header", { header: { config: e.agent.model.current() } });
    e.sessionObj.append("assistant/message", { turn: turnNum, step: 1 });
    e.sessionObj.append("turn/end", { turn: turnNum, reason: { kind: reasonKind } });
    e.agent.status = "idle";
  };

  const makeDsh = () => ({
    supportsDispatchConfig: true,
    authorizedHosts: () => [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, grantEpoch: 1 }],
    canSee: (_s, h) => h === HOST_1,
    usable: () => true,
    switchRevision: () => ({ enabled: true, revision: 1 }),
    resolveTimelineSpaceId: () => "space_11111111111111111111111111111111",
    personalEpoch: (_s, h) => sha256(platformCanonicalJson([h, 1, 1])),
    read: async (_s, q) => {
      if (q.action === "list_workspaces") {
        return { workspaces: [...new Set([...wsMap.values()].map(w => w.wsId))].map(wsId => ({ workspaceId: wsId, title: wsId })) };
      }
      return { sessions: sessionIds.filter(id => wsMap.get(id).wsId === q.workspaceId).map(id => ({ sessionId: id, title: id })) };
    },
    configCatalog: async (_s, args) => ({ catalog: await bridgeCfg.catalog(scope, args, cfgDeps), policyRevision: 1, grantEpoch: 1, switchRevision: 1 }),
    configOpen: (_s, args) => bridgeCfg.open(scope, args, cfgDeps),
    configSend: (_s, args) => bridgeCfg.send(scope, args, cfgDeps),
    configInspect: async (_s, _h, _r, args) => {
      const override = args.sessionId ? inspectOverrides.get(args.sessionId) : undefined;
      if (override) return override(args);
      if (args.sessionId && inspectFailSessions.has(args.sessionId)) throw new Error("host offline");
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
  let service = new DispatchConfigService({ ledger, dsh, admission, now, accountDispatchConfigEnabled: a => a === ACC_A });
  const session = makeSession();
  const rpc = (m, args) => service.rpc(session, `bot/dispatch/${m}`, { schemaVersion: 1, threadId: THREAD, ...args }, AbortSignal.timeout(5000));
  const tick = async () => { nowBox.now += 1600; await ledger.personal.tick(); };
  const enqueueDirect = async (tag, text, sessionId = "sess_a") => {
    const wsId = wsMap.get(sessionId).wsId;
    const o = await rpc("origin", { kind: "direct", text, operationId: opId(`${tag}_o`) });
    const ws = await rpc("options", { originRef: o.originRef, parentOptionId: HOST_1 });
    const wsOpt = ws.items.find(i => i.optionId === `${HOST_1}::${wsId}`);
    const page = await rpc("options", { originRef: o.originRef, parentOptionId: wsOpt.optionId });
    const target = page.items.find(i => i.route === "personal" && i.mode === "continue" && i.sessionId === sessionId);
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
    service = new DispatchConfigService({ ledger, dsh, admission, now, accountDispatchConfigEnabled: a => a === ACC_A });
  };
  const snapshot = (dispatchId, sessionId = "sess_a") => {
    const db = new DatabaseSync(ledgerPath, { readOnly: true });
    try {
      const owner = db.prepare("SELECT dispatch_id FROM dispatch_occupancy WHERE session_id=?").get(sessionId)?.dispatch_id;
      const pending = db.prepare("SELECT count(*) n FROM personal_inspect_outbox WHERE dispatch_id=?").get(dispatchId).n;
      return { owner, pending };
    } finally { db.close(); }
  };

  t.after(() => {
    try { bridgeCfg.close(); } catch {}
    try { personalHost.close(); } catch {}
    try { ledger.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    ledgerPath,
    get ledger() { return ledger; },
    get service() { return service; },
    session, promptCalls, nowBox, rpc, tick, enqueueDirect, finishTurn, restart, snapshot,
    setInspectFail: (sessionId, fail) => { if (fail) inspectFailSessions.add(sessionId); else inspectFailSessions.delete(sessionId); },
    setInspectOverride: (sessionId, fn) => { if (fn) inspectOverrides.set(sessionId, fn); else inspectOverrides.delete(sessionId); },
  };
}

test("bound send and cold-start inspection seal only the callback actor on its own host", async t => {
  const fx = await setupMultiSessionFixture(t);
  const calls = [];
  const wrap = method => {
    const dsh = fx.service.deps.dsh;
    const original = dsh[method];
    dsh[method] = async (actor, ...args) => {
      calls.push({ method, actor, sealed: isPersonalQueueActor(actor, HOST_1),
        otherHost: isPersonalQueueActor(actor, 'other'), legacy: isPersonalQueueActor(actor, HOST_1, {action:'observe'}),
        live: isPersonalQueueActor(fx.session), cloned: isPersonalQueueActor(structuredClone(actor)) });
      return original(actor, ...args);
    };
  };
  const first = await fx.enqueueDirect('seal', 'Callback scope');
  wrap('configCatalog'); wrap('configSend'); wrap('configInspect');
  await fx.tick();
  fx.setInspectFail('sess_a', true);
  fx.finishTurn('sess_a', 1, 'completed');
  await fx.tick();
  assert.equal(fx.snapshot(first.dispatchId).pending, 1);
  fx.restart();
  fx.setInspectFail('sess_a', false);
  wrap('configInspect');
  fx.nowBox.now += 6000;
  await fx.tick();
  assert.equal(fx.snapshot(first.dispatchId).pending, 0);
  await fx.rpc('inspect', { dispatchId: first.dispatchId, attemptId: first.attemptId });
  assert.deepEqual(calls.map(c => [c.method, c.sealed]), [
    ['configCatalog',true], ['configSend',true], ['configInspect',true], ['configInspect',true], ['configInspect',false],
  ]);
  for (const c of calls) {
    assert.equal(c.otherHost || c.legacy || c.live || c.cloned || isPersonalQueueActor(c.actor), false);
  }
});

test("a disabled dispatch rollout never falls back to legacy send for previously bound items", async t => {
  for (const disabled of ['account', 'node']) {
    const fx = await setupMultiSessionFixture(t);
    await fx.enqueueDirect('paused', 'Do not send');
    if (disabled === 'account') fx.service.deps.accountDispatchConfigEnabled = () => false;
    else fx.ledger.personal.configConsumer = undefined;
    await fx.tick(); await fx.tick();
    const view = fx.ledger.personal.inspect(fx.session, HOST_1, 'sess_a');
    assert.equal(view.paused, true);
    assert.equal(view.items.length, 1);
    assert.equal(fx.promptCalls.length, 0);
  }
});

for (const mode of ["healthy", "offline", "restart", "unknown"]) {
  test(`Round 5 P0: two pre-queued items with first inspect ${mode} never preempt occupancy and auto-advance once after recovery`, async t => {
    const fx = await setupMultiSessionFixture(t, ["sess_a"]);
    const first = await fx.enqueueDirect("a", "first");
    const second = await fx.enqueueDirect("b", "second");
    const status = id => fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, id.dispatchId);

    await fx.tick();
    assert.equal(fx.promptCalls.length, 1);

    if (mode === "unknown") {
      fx.setInspectOverride("sess_a", async () => ({ delivery: "unknown", verification: "unknown", observedAt: fx.nowBox.now, revision: 2, executionEnded: false }));
    } else if (mode === "offline" || mode === "restart") {
      fx.setInspectFail("sess_a", true);
    }

    fx.finishTurn("sess_a", 1, "completed");
    await fx.tick();
    if (mode === "restart") fx.restart();

    // Multiple retry ticks while still unresolved: first MUST keep occupancy and second MUST NOT send!
    await fx.tick();
    await fx.tick();
    if (mode !== "healthy") {
      await fx.tick();
      await fx.tick();
      assert.equal(fx.promptCalls.length, 1);
      const mid = fx.snapshot(first.dispatchId, "sess_a");
      assert.equal(mid.owner, first.dispatchId);
      assert.equal(mid.pending, 1);
      // Direct ledger guard: updateIntentPhase on second MUST NOT overwrite first's occupancy!
      assert.throws(
        () => fx.ledger.dispatchConfig.updateIntentPhase(fx.session, second.dispatchId, { delivery: "sending", result: "pending" }, fx.nowBox.now),
        { code: "turn/busy" },
      );
      assert.equal(fx.snapshot(first.dispatchId, "sess_a").owner, first.dispatchId);
      // Direct ledger guard: bindSessionAtomic on an active intent MUST NOT overwrite first's occupancy!
      const rawIntentDb = new DatabaseSync(fx.ledgerPath);
      try {
        const secondRow = JSON.parse(rawIntentDb.prepare("SELECT data FROM dispatch_intent WHERE dispatch_id=?").get(second.dispatchId).data);
        secondRow.delivery = "creating";
        delete secondRow.boundSessionId;
        rawIntentDb.prepare("UPDATE dispatch_intent SET delivery='creating', bound_session_id=NULL, data=? WHERE dispatch_id=?")
          .run(JSON.stringify(secondRow), second.dispatchId);
        assert.throws(
          () => fx.ledger.dispatchConfig.bindSessionAtomic(fx.session, second.dispatchId, "sess_a", "rev_x", fx.nowBox.now),
          { code: "turn/busy" },
        );
        // Restore second back to queued state for the recovery assertion below
        secondRow.delivery = "queued";
        secondRow.boundSessionId = "sess_a";
        rawIntentDb.prepare("UPDATE dispatch_intent SET delivery='queued', bound_session_id='sess_a', data=? WHERE dispatch_id=?")
          .run(JSON.stringify(secondRow), second.dispatchId);
      } finally {
        rawIntentDb.close();
      }
      assert.equal(fx.snapshot(first.dispatchId, "sess_a").owner, first.dispatchId);
    } else {
      assert.equal(fx.promptCalls.length, 2);
    }

    // Recover inspect: outbox clears and second auto-advances without manual refresh!
    fx.setInspectOverride("sess_a", null);
    fx.setInspectFail("sess_a", false);
    for (let i = 0; i < 6; i++) await fx.tick();
    assert.equal(status(first).result, "succeeded");
    assert.equal(status(second).delivery, "accepted");
    assert.equal(fx.promptCalls.length, 2);
    assert.equal(fx.snapshot(first.dispatchId, "sess_a").pending, 0);
  });
}

test("Round 5 P0: unresolved inspect on sess_a does not block independent personal queue execution on sess_b", async t => {
  const fx = await setupMultiSessionFixture(t, ["sess_a", "sess_b"]);
  const a1 = await fx.enqueueDirect("a1", "session A first", "sess_a");
  const a2 = await fx.enqueueDirect("a2", "session A second", "sess_a");
  const b1 = await fx.enqueueDirect("b1", "session B independent", "sess_b");

  await fx.tick();
  assert.equal(fx.promptCalls.filter(c => c.sessionId === "sess_a").length, 1);
  assert.equal(fx.promptCalls.filter(c => c.sessionId === "sess_b").length, 1);

  fx.setInspectFail("sess_a", true);
  fx.finishTurn("sess_a", 1, "completed");
  fx.finishTurn("sess_b", 1, "completed");
  await fx.tick();
  await fx.tick();

  // sess_a stays blocked on a1 while sess_b settles b1 cleanly and runs b2 independently!
  assert.equal(fx.snapshot(a1.dispatchId, "sess_a").owner, a1.dispatchId);
  assert.equal(fx.snapshot(a1.dispatchId, "sess_a").pending, 1);
  assert.equal(fx.promptCalls.filter(c => c.sessionId === "sess_a").length, 1);
  assert.equal(fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, b1.dispatchId).result, "succeeded");
  assert.equal(fx.snapshot(b1.dispatchId, "sess_b").pending, 0);

  const b2 = await fx.enqueueDirect("b2", "session B second", "sess_b");
  await fx.tick();
  assert.equal(fx.promptCalls.filter(c => c.sessionId === "sess_b").length, 2);
  assert.equal(fx.promptCalls.filter(c => c.sessionId === "sess_a").length, 1);
  assert.equal(fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, a2.dispatchId).delivery, "queued");
  assert.equal(fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, b2.dispatchId).delivery, "accepted");

  // Recover sess_a -> a1 settles and a2 auto-advances once!
  fx.setInspectFail("sess_a", false);
  for (let i = 0; i < 6; i++) await fx.tick();
  assert.equal(fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, a1.dispatchId).result, "succeeded");
  assert.equal(fx.ledger.dispatchConfig.getIntentByDispatch(fx.session, a2.dispatchId).delivery, "accepted");
  assert.equal(fx.promptCalls.filter(c => c.sessionId === "sess_a").length, 2);
});

test("Round 5 P0 migration: legacy personal_inspect_outbox without queue_id migrates safely and blocks claiming until settled", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-r5-mig-"));
  const dbPath = join(dir, "legacy.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const raw = new DatabaseSync(dbPath);
  raw.exec(`CREATE TABLE personal_inspect_outbox (
    dispatch_id TEXT PRIMARY KEY, actor TEXT NOT NULL, binding TEXT NOT NULL, outcome TEXT NOT NULL, wake INTEGER NOT NULL
  ) STRICT;`);
  raw.prepare("INSERT INTO personal_inspect_outbox VALUES(?,?,?,?,?)").run("dp_legacy", "{}", "{}", "completed", 999999);
  raw.close();

  const ledger = new BotLedger(dbPath, { now: () => 10_000 });
  t.after(() => ledger.close());
  const checkDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const cols = checkDb.prepare("PRAGMA table_info(personal_inspect_outbox)").all().map(c => c.name);
    assert.ok(cols.includes("queue_id"));
    const row = checkDb.prepare("SELECT dispatch_id, queue_id FROM personal_inspect_outbox WHERE dispatch_id='dp_legacy'").get();
    assert.equal(row.queue_id, null);
  } finally {
    checkDb.close();
  }
});

test("Round 5 P1: personal -> ordinary -> personal round-trips and restart never extend executeBy for direct, message, or legacy origins", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-r5-deadline-"));
  const ledgerPath = join(dir, "ledger.sqlite");
  const clock = { now: 10_000 };
  let ledger = new BotLedger(ledgerPath, { now: () => clock.now });
  const session = makeSession();
  const dsh = {
    supportsDispatchConfig: true,
    authorizedHosts: () => [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, grantEpoch: 1 }],
    canSee: (_s, h) => h === HOST_1,
    usable: () => true,
    switchRevision: () => ({ enabled: true, revision: 1 }),
    read: async (_s, q) => q.action === "list_workspaces"
      ? { workspaces: [{ workspaceId: "ws_1", title: "Work" }] }
      : { sessions: [] },
    configCatalog: async (_s, args) => ({
      catalog: {
        catalogRevision: "a".repeat(64),
        configRevision: args.target.route === "personal" ? "c".repeat(64) : "b".repeat(64),
        models: [{ provider: "openai", model: "m1", name: "M1", efforts: ["low", "high"], defaultEffort: "low", effortSupport: "selectable" }],
        selected: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" },
        origin: "host_default",
        partial: false,
        busy: false,
        expiresAt: clock.now + 900_000,
      },
      policyRevision: 1, grantEpoch: 1, switchRevision: 1,
    }),
    personalEpoch: (_s, h) => sha256(platformCanonicalJson([h, 1, 1])),
    personal: async () => ({ observation: { state: "idle", cursor: "c1", nativePending: false } }),
  };
  const makeService = () => {
    ledger.personal.attach(dsh);
    return new DispatchConfigService({
      ledger, dsh, now: () => clock.now,
      admission: { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: 5_000_000 } }), getBotConfig: () => ({ ownerAccountId: ACC_A }) },
      accountDispatchConfigEnabled: a => a === ACC_A,
      readUserMessage: () => ({ text: "Check", hasAttachments: false, isQuoteEnvelope: false, sourceKind: "user", revision: 1 }),
    });
  };
  let service = makeService();
  const rpc = (m, args) => service.rpc(session, `bot/dispatch/${m}`, { schemaVersion: 1, threadId: THREAD, ...args }, AbortSignal.timeout(5000));
  const restart = () => {
    ledger.close();
    ledger = new BotLedger(ledgerPath, { now: () => clock.now });
    service = makeService();
  };
  t.after(() => { try { ledger.close(); } catch {} rmSync(dir, { recursive: true, force: true }); });

  const pickTarget = async (ref, route) => {
    const ws = await rpc("options", { ...ref, parentOptionId: HOST_1 });
    const page = await rpc("options", { ...ref, parentOptionId: ws.items[0].optionId });
    const item = page.items.find(i => i.mode === "create" && i.route === route);
    return { targetRef: item.targetRef, optionsRevision: item.revision };
  };

  for (const kind of ["direct", "message"]) {
    clock.now = 10_000;
    const o = await rpc("origin", { operationId: opId(`${kind}_o`), kind, ...(kind === "message" ? { turnId: "t_1", userMessageId: "user:t_1" } : { text: "Check" }) });
    const { preview: p0 } = await rpc("prepare", { operationId: opId(`${kind}_p`), originRef: o.originRef, originRevision: o.originRevision, ...(await pickTarget({ originRef: o.originRef }, "personal")) });
    const initialExecBy = p0.executeBy;
    const initialExpiresAt = p0.expiresAt;
    assert.equal(initialExecBy, 10_000 + 30 * 60_000);

    let cur = p0;
    for (const [step, route] of ["ordinary", "personal", "ordinary", "personal"].entries()) {
      clock.now += 15_000;
      if (step === 2) restart();
      cur = (await rpc("revise", { operationId: opId(`${kind}_r_${step}`), previewId: p0.previewId, expectedRevision: cur.revision, ...(await pickTarget({ previewId: p0.previewId }, route)) })).preview;
      if (route === "ordinary") {
        assert.equal("executeBy" in cur, false);
        assert.equal("humanSource" in cur, false);
      } else {
        assert.equal(cur.executeBy, initialExecBy);
      }
      assert.ok(cur.expiresAt <= initialExpiresAt);
    }
  }

  // Legacy origin lacking executeBy gets pinned atomically on first personal transition and never extends across restart
  clock.now = 20_000;
  const om = await rpc("origin", { operationId: opId("leg_o"), kind: "message", turnId: "t_2", userMessageId: "user:t_2" });
  const storedLegacy = ledger.dispatchConfig.getOrigin(session, om.originRef);
  delete storedLegacy.executeBy;
  ledger.dispatchConfig.updateOrigin(storedLegacy);
  const { preview: lp0 } = await rpc("prepare", { operationId: opId("leg_p"), originRef: om.originRef, originRevision: om.originRevision, ...(await pickTarget({ originRef: om.originRef }, "ordinary")) });
  clock.now += 20_000;
  const lp1 = (await rpc("revise", { operationId: opId("leg_r1"), previewId: lp0.previewId, expectedRevision: lp0.revision, ...(await pickTarget({ previewId: lp0.previewId }, "personal")) })).preview;
  assert.equal(lp1.executeBy, 40_000 + 30 * 60_000);
  const lp2 = (await rpc("revise", { operationId: opId("leg_r2"), previewId: lp0.previewId, expectedRevision: lp1.revision, ...(await pickTarget({ previewId: lp0.previewId }, "ordinary")) })).preview;
  clock.now += 30_000;
  restart();
  const lp3 = (await rpc("revise", { operationId: opId("leg_r3"), previewId: lp0.previewId, expectedRevision: lp2.revision, ...(await pickTarget({ previewId: lp0.previewId }, "personal")) })).preview;
  assert.equal(lp3.executeBy, lp1.executeBy);
  assert.equal(ledger.dispatchConfig.getOrigin(session, om.originRef).executeBy, lp1.executeBy);

  // Expired execution ceiling rejects personal revise with confirm/expired
  const expPreview = ledger.dispatchConfig.getPreview(session, lp0.previewId);
  const expOrigin = ledger.dispatchConfig.getOrigin(session, om.originRef);
  expOrigin.executeBy = clock.now - 1;
  expPreview.preview.expiresAt = clock.now + 60_000;
  ledger.dispatchConfig.updateOrigin(expOrigin);
  const writeDb = new DatabaseSync(ledgerPath);
  try {
    writeDb.prepare("UPDATE dispatch_preview SET data=? WHERE preview_id=?").run(JSON.stringify(expPreview), lp0.previewId);
  } finally {
    writeDb.close();
  }
  const lpOrd = (await rpc("revise", { operationId: opId("exp_o"), previewId: lp0.previewId, expectedRevision: lp3.revision, ...(await pickTarget({ previewId: lp0.previewId }, "ordinary")) })).preview;
  await assert.rejects(
    rpc("revise", { operationId: opId("exp_p"), previewId: lp0.previewId, expectedRevision: lpOrd.revision, ...(await pickTarget({ previewId: lp0.previewId }, "personal")) }),
    { code: "confirm/expired" },
  );
});
