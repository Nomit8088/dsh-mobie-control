import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { TABLE_MESSAGES } from "@mastra/core/storage";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PERSONAL,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_THREADS,
  botResourceId,
  platformCanonicalJson,
} from "@dsh-mobile/protocol";
import { nodeSha256Hex } from "../lib/admission.js";
import { validateBotRuntimeConfig } from "../lib/config.js";
import { DispatchConfigService } from "../lib/dispatch-config-service.js";
import { DshTailnetRelayServer, openDshRelaySlot } from "../lib/dsh-transport.js";
import { MastraEngine } from "../lib/engine/mastra-engine.js";
import { BotLedger } from "../lib/ledger.js";
import { actionRpc } from "../lib/reply-action-service.js";
import { PrivateDispatchController } from "../../../apps/mobile/src/store/private-dispatch.ts";
import { PrivateRequests } from "../../../apps/mobile/src/store/private-requests.ts";
import { DISPATCH_CONFIG } from "../../../apps/mobile/src/chat/private-chat-variant.ts";

const sha256 = v => nodeSha256Hex(Buffer.from(v));
const ACC_A = "acc_QQQQQQQQQQQQQQQQQQQQQQ";
const ACC_B = "acc_gggggggggggggggggggggg";
const BOT_A = "bot_alpha";
const NODE_A = "bn_11111111111111111111111111111111";
const HOST_1 = "h_11111111111111111111111111111111";
const HOST_2 = "h_22222222222222222222222222222222";
const THREAD = "th_main_001";
const opId = tag => `op_${Buffer.from(sha256(tag).slice(0, 32), "hex").toString("base64url")}`;

function makeSession(overrides = {}) {
  const accountId = overrides.accountId ?? ACC_A;
  const authEpoch = overrides.authEpoch ?? { account: 1, node: 1, registration: 1, botGrant: 1 };
  const threadId = overrides.threadId ?? THREAD;
  return {
    nodeId: NODE_A,
    botId: BOT_A,
    accountId,
    registrationId: overrides.registrationId ?? "reg_QQQQQQQQQQQQQQQQQQQQQQ",
    deviceId: overrides.deviceId ?? "dev_1",
    loginSessionId: overrides.loginSessionId ?? "login_1",
    deviceKeyFingerprint: "f".repeat(43),
    leaseId: "lease_1",
    bindingId: "bind_1",
    authEpoch,
    leaseExpiresAt: 10_000_000,
    loginAbsoluteExpiresAt: 10_000_000,
    scope: {
      nodeId: NODE_A,
      botId: BOT_A,
      accountId,
      threadId,
      botGrantEpoch: authEpoch.botGrant,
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
      threadId,
      authEpoch,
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
      dispatchConfig: overrides.dispatchConfig ?? true,
    },
  };
}

function makeMemStore() {
  const data = new Map();
  return {
    async get(k) { return data.has(k) ? data.get(k) : null; },
    async set(k, v) { data.set(k, v); },
    async delete(k) { data.delete(k); },
  };
}

function createFakeDsh(options = {}) {
  const calls = { open: 0, send: 0, inspect: 0, personal: 0 };
  const hosts = options.hosts ?? [
    { hostId: HOST_1, displayName: "Mac Mini", displayAlias: null, grantEpoch: 1, tailnetEndpoint: "wss://h1.ts.net/mobile/bot-v1", tlsSpkiSha256B64: "Q".repeat(43) },
    { hostId: HOST_2, displayName: "Linux Box", displayAlias: null, grantEpoch: 1, tailnetEndpoint: "wss://h2.ts.net/mobile/bot-v1", tlsSpkiSha256B64: "A".repeat(43) },
  ];
  let revoked = new Set();
  let nextSess = 1;
  const createdSessions = [];
  let inspectFn;
  let sendFn;
  const dsh = {
    calls,
    supportsDispatchConfig: true,
    revokeHost(hostId) { revoked.add(hostId); },
    restoreHost(hostId) { revoked.delete(hostId); },
    setInspectReply(fn) { inspectFn = fn; },
    onSend(fn) { sendFn = fn; },
    authorizedHosts() { return hosts.filter(h => !revoked.has(h.hostId)); },
    canSee(_s, hostId) { return !revoked.has(hostId) && hosts.some(h => h.hostId === hostId); },
    usable() { return dsh.authorizedHosts().length > 0; },
    switchRevision() { return { enabled: true, revision: 1 }; },
    resolveTimelineSpaceId() { return "space_11111111111111111111111111111111"; },
    personalEpoch(_s, hostId) { return sha256(platformCanonicalJson([hostId, 1, 1])); },
    async read(_s, req) {
      if (req.action === "list_workspaces") {
        return { hostId: req.hostId, workspaces: [{ workspaceId: "ws_1", title: `WS-${req.hostId.slice(2, 6)}` }] };
      }
      if (req.action === "list_sessions") {
        return {
          hostId: req.hostId,
          sessions: [
            { sessionId: "sess_existing", title: "现有会话", workspaceId: "ws_1", status: "idle" },
            ...createdSessions.filter(s => s.hostId === req.hostId && s.workspaceId === req.workspaceId),
          ],
          hasMore: false,
        };
      }
      throw new Error(`unexpected read ${req.action}`);
    },
    async configCatalog(_s, args) {
      return {
        catalog: {
          catalogRevision: "a".repeat(64),
          configRevision: "b".repeat(64),
          models: [
            { provider: "openai", model: "gpt-5", name: "GPT-5", efforts: ["low", "medium", "high"], defaultEffort: "medium", effortSupport: "selectable" },
          ],
          selected: args.target.mode === "continue"
            ? { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "medium" }
            : { provider: "openai", model: "gpt-5", effortMode: "default", effectiveDefault: "medium" },
          origin: args.target.mode === "continue" ? "session" : "host_default",
          partial: false,
          busy: false,
          expiresAt: 2_000_000,
        },
        policyRevision: 1,
        grantEpoch: 1,
        switchRevision: 1,
      };
    },
    async configOpen(_s, args) {
      calls.open++;
      const sessionId = `sess_new_${nextSess++}`;
      createdSessions.push({ hostId: args.bound.target.hostId, workspaceId: args.bound.target.workspaceId, sessionId, title: `New-${sessionId}`, status: "idle" });
      return { dispatchId: args.bound.dispatchId, sessionId, workspaceId: args.bound.target.workspaceId, revision: 1, boundConfigRevision: "c".repeat(64) };
    },
    async configSend(_s, args) {
      calls.send++;
      if (sendFn) return sendFn(args);
      return { dispatchId: args.bound.dispatchId, sessionId: args.sessionId, sendRequestId: args.bound.sendRequestId, applied: args.bound.choice, accepted: true, revision: 2 };
    },
    async configInspect(_s, _hostId, _route, args) {
      calls.inspect++;
      if (inspectFn) return inspectFn(args);
      return {
        delivery: "accepted",
        sessionId: args.sessionId ?? "sess_existing",
        revision: 3,
        verification: "matched",
        runId: "run_1",
        actual: [{ step: 1, attempt: 1, headerSeq: 7, eventSeq: 8, eventKind: "assistant/message", choice: { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "high" } }],
        executionEnded: true,
        turnOutcome: "completed",
        observedAt: 20_000,
        files: [{ name: "report.md", seq: 11, index: 0 }],
      };
    },
    async personal(_s, _hostId, req) {
      calls.personal++;
      if (req.action === "observe") return { observation: { state: "idle", cursor: "cur_1", nativePending: false } };
      return { accepted: true };
    },
  };
  return dsh;
}

test("Round 2 Issue 5: MastraEngine.readDispatchOriginMessage verifies real SQLite TABLE_MESSAGES, turn_intents, and private_operations", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-dc-origin-"));
  const mastraDbPath = join(dir, "mastra.sqlite");
  const ledger = new BotLedger(join(dir, "ledger.sqlite"), { now: () => 10_000 });
  const mdb = new DatabaseSync(mastraDbPath);
  mdb.exec(`
    CREATE TABLE ${TABLE_MESSAGES} (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      "resourceId" TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      "createdAt" TEXT NOT NULL
    );
  `);
  const config = validateBotRuntimeConfig({
    nodeId: NODE_A,
    platformId: "plat_1",
    platformOrigin: "https://example.test",
    dataDir: dir,
    models: [{ id: "m1" }],
  });
  const engine = new MastraEngine({
    config,
    ledger,
    mastraDbPath,
    modelResolver: () => ({ specificationVersion: "v2", provider: "mock", modelId: "m1", supportedUrls: {} }),
  });
  t.after(async () => {
    await engine.stop();
    try { mdb.close(); } catch {}
    try { ledger.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  const scope = { nodeId: NODE_A, botId: BOT_A, accountId: ACC_A, threadId: THREAD, botGrantEpoch: 1 };
  const resource = botResourceId(BOT_A, ACC_A);
  const insertMsg = (id, role, content, createdAt = "2026-12-23T00:00:05.000Z") => {
    mdb.prepare(`INSERT INTO ${TABLE_MESSAGES}(id, thread_id, "resourceId", role, content, "createdAt") VALUES(?,?,?,?,?,?)`)
      .run(id, THREAD, resource, role, JSON.stringify(content), createdAt);
  };
  const beginTurn = (turnId, status = "completed") => {
    ledger.setGrantStatus(BOT_A, ACC_A, "enabled", 1, 1);
    ledger.beginTurnIntent({ ...scope, turnId, requestId: `req_${turnId}`, argsDigest: `d_${turnId}`, now: 1000 });
    if (status !== "running") ledger.settleTurn(turnId, status, {}, 2000);
  };

  // 1. Valid plain user message preserving leading/trailing spaces and newlines verbatim
  beginTurn("t_plain");
  insertMsg("user:t_plain", "user", { format: 2, parts: [{ type: "text", text: "  第一行\n第二行  " }] });
  const ok = engine.readDispatchOriginMessage(scope, "t_plain", "user:t_plain");
  assert.ok(ok);
  assert.equal(ok.sourceKind, "user");
  assert.equal(ok.text, "  第一行\n第二行  ");
  assert.equal(ok.hasAttachments, false);
  assert.equal(ok.isQuoteEnvelope, false);
  assert.ok(ok.revision > 1);

  // 2. Mismatched turnId/userMessageId or cross-account
  assert.equal(engine.readDispatchOriginMessage(scope, "t_plain", "user:t_other"), null);
  assert.equal(engine.readDispatchOriginMessage({ ...scope, accountId: ACC_B }, "t_plain", "user:t_plain"), null);

  // 3. Cancelled (recalled) turn rejected
  beginTurn("t_cancel", "cancelled");
  insertMsg("user:t_cancel", "user", { format: 2, parts: [{ type: "text", text: "已撤回" }] });
  assert.equal(engine.readDispatchOriginMessage(scope, "t_cancel", "user:t_cancel"), null);

  // 4. Non-user role rejected
  beginTurn("t_asst");
  insertMsg("user:t_asst", "assistant", { format: 2, parts: [{ type: "text", text: "助手输出" }] });
  assert.equal(engine.readDispatchOriginMessage(scope, "t_asst", "user:t_asst")?.sourceKind, "assistant");

  // 5. Attachment part & metadata attachment flagged
  beginTurn("t_att");
  insertMsg("user:t_att", "user", { format: 2, parts: [{ type: "text", text: "看图" }, { type: "file", mimeType: "image/png" }] });
  assert.equal(engine.readDispatchOriginMessage(scope, "t_att", "user:t_att")?.hasAttachments, true);
  beginTurn("t_att2");
  insertMsg("user:t_att2", "user", { format: 2, experimental_attachments: [{ name: "a.txt" }], parts: [{ type: "text", text: "附件" }] });
  assert.equal(engine.readDispatchOriginMessage(scope, "t_att2", "user:t_att2")?.hasAttachments, true);

  // 6. Quote envelope part, metadata.quote, and Chinese prefix flagged
  beginTurn("t_quote1");
  insertMsg("user:t_quote1", "user", { format: 2, metadata: { quote: { id: "m1" } }, parts: [{ type: "text", text: "继续" }] });
  assert.equal(engine.readDispatchOriginMessage(scope, "t_quote1", "user:t_quote1")?.isQuoteEnvelope, true);
  beginTurn("t_quote2");
  insertMsg("user:t_quote2", "user", { format: 2, parts: [{ type: "text", text: "【引用】帮我做" }] });
  assert.equal(engine.readDispatchOriginMessage(scope, "t_quote2", "user:t_quote2")?.isQuoteEnvelope, true);

  // 7. Reply-action synthetic turn in private_operations rejected as sourceKind="action"
  beginTurn("t_action", "running");
  assert.ok(ledger.privateRecords.begin(scope, "t_action", "req_t_action", 3000, undefined, "orig_ref_1"));
  ledger.settleTurn("t_action", "completed", {}, 3500);
  insertMsg("user:t_action", "user", { format: 2, parts: [{ type: "text", text: "已选择" }] });
  assert.equal(engine.readDispatchOriginMessage(scope, "t_action", "user:t_action")?.sourceKind, "action");
});

test("Round 2 Issue 4: actionRpc offers and invokes kind='dispatch' only for verified plain user messages when enabled", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-dc-action-"));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"), { now: () => 10_000 });
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const dsh = createFakeDsh();
  ledger.personal.attach(dsh);
  const scope = { nodeId: NODE_A, botId: BOT_A, accountId: ACC_A, threadId: THREAD, botGrantEpoch: 1 };
  ledger.setGrantStatus(BOT_A, ACC_A, "enabled", 1, 1);
  ledger.beginTurnIntent({ ...scope, turnId: "t1", requestId: "r1", argsDigest: "d1", now: 2 });
  const op = ledger.privateRecords.begin(scope, "t1", "r1", 3);
  ledger.replyActions.track(scope, op);
  ledger.threads.indexHistoryMessages(BOT_A, ACC_A, THREAD, [{ messageId: "asst_1", role: "assistant", content: "已处理", createdAt: 5 }], 5);
  ledger.privateRecords.bindAssistant("t1", "asst_1", 5);
  ledger.replyActions.bind(scope, "t1", "asst_1");
  ledger.settleTurn("t1", "completed", {}, 6);

  const msgs = new Map([["user:t1", { text: "帮我检查日志", hasAttachments: false, isQuoteEnvelope: false, sourceKind: "user", revision: 9 }]]);
  const admission = { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: 5_000_000 } }), getBotConfig: () => ({ ownerAccountId: ACC_A }) };
  const dispatchConfig = new DispatchConfigService({
    ledger, dsh, admission, now: () => 10_000,
    readUserMessage: (_s, _t, id) => msgs.get(id) ?? null,
    accountDispatchConfigEnabled: a => a === ACC_A,
  });
  const callAction = (session, input) => actionRpc(
    { ledger, engine: { readReplyText: () => "已处理" }, admission },
    session,
    input,
    {
      scope: { ...scope, personalDefinitionRevision: 1, accountPolicyRevision: 1, permissions: { dshDispatch: true, connectors: false } },
      signal: new AbortController().signal,
      actor: { negotiated: [], permissions: () => ({ connectors: false }) },
      connectionId: "conn_1",
      subject: ACC_A,
      approval: true,
      dispatchConfig,
      visible: () => true,
      assertAccess() {},
      startRead: async () => {},
      consumed() {},
      withdrawn() {},
      now: () => 10_000,
    },
  );

  // Disabled session does NOT offer dispatch
  const offList = await callAction(makeSession({ dispatchConfig: false }), { schemaVersion: 1, threadId: THREAD, displayGeneration: 1 });
  assert.equal(offList.items.some(i => i.kind === "dispatch"), false);

  // Attachment/quote message does NOT offer dispatch
  msgs.set("user:t1", { text: "附件", hasAttachments: true, isQuoteEnvelope: false, sourceKind: "user", revision: 9 });
  const attList = await callAction(makeSession({ dispatchConfig: true }), { schemaVersion: 1, threadId: THREAD, displayGeneration: 2 });
  assert.equal(attList.items.some(i => i.kind === "dispatch"), false);

  // Valid plain message offers and invokes kind="dispatch"
  msgs.set("user:t1", { text: "帮我检查日志", hasAttachments: false, isQuoteEnvelope: false, sourceKind: "user", revision: 9 });
  const onList = await callAction(makeSession({ dispatchConfig: true }), { schemaVersion: 1, threadId: THREAD, displayGeneration: 3 });
  const dispatchOffer = onList.items.find(i => i.kind === "dispatch");
  assert.ok(dispatchOffer);
  const res = await callAction(makeSession({ dispatchConfig: true }), {
    schemaVersion: 1, threadId: THREAD, requestId: "req_click_1",
    actionId: dispatchOffer.actionId, sourceMessageId: dispatchOffer.source.sourceMessageId, setRevision: onList.setRevision,
  });
  assert.equal(res.kind, "dispatch");
  assert.ok(res.originRef);
  assert.equal(res.originRevision, 1);
});

test("Round 2 relay fail-closed: DshTailnetRelayServer never advertises configAdvertised", async t => {
  const token = Buffer.alloc(32, 7).toString("base64url");
  const relay = new DshTailnetRelayServer({ host: "127.0.0.1", port: 0, authToken: token });
  const { port } = await relay.listen();
  const slotAc = new AbortController();
  t.after(async () => { slotAc.abort(); await relay.close(); });
  const slot = await openDshRelaySlot({ port, authToken: token }, slotAc.signal);
  // Respond ready to the dial frame
  const readyLoop = (async () => {
    const req = await slot.next(slotAc.signal);
    assert.ok(req.includes("h1.ts.net"));
    slot.send("ready");
  })();
  const dialSocket = await relay.dial({ tailnetEndpoint: "wss://h1.ts.net/mobile/bot-v1", tlsSpkiSha256B64: "Q".repeat(43) }, AbortSignal.timeout(5000));
  await readyLoop;
  assert.equal(dialSocket.configAdvertised, false);
  assert.equal(dialSocket.observeAdvertised, false);
  assert.equal(dialSocket.timelineAdvertised, false);
  dialSocket.close();
});

test("Round 2 E2E: PrivateDispatchController -> DispatchConfigService across two clients, two hosts, pagination, personal queue restart/revoke/reconfirm, file & workbench resolve", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-dc-e2e-"));
  const dbPath = join(dir, "ledger.sqlite");
  const clock = { now: 10_000 };
  let ledger = new BotLedger(dbPath, { now: () => clock.now });
  const dsh = createFakeDsh();
  ledger.personal.attach(dsh);
  const policy = { policyRevision: 1, expiresAt: 5_000_000 };
  const admission = { checkRuntimeAccess: () => ({ allowed: true, policy }), getBotConfig: () => ({ ownerAccountId: ACC_A }) };
  let service = new DispatchConfigService({
    ledger, dsh, admission, now: () => clock.now,
    readUserMessage: (_s, _t, id) => id === "user:t1" ? { text: "  生成报告\n保留换行  ", hasAttachments: false, isQuoteEnvelope: false, sourceKind: "user", revision: 2 } : null,
    accountDispatchConfigEnabled: a => a === ACC_A,
  });
  t.after(() => {
    try { ledger.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  const makeClient = (deviceId, loginSessionId) => {
    const session = makeSession({ deviceId, loginSessionId });
    const reqs = new PrivateRequests(makeMemStore());
    const openedFiles = [];
    let retryFile;
    const openedWorkbenches = [];
    const errors = [];
    const conn = {
      context: { ...session.context, threadsSummary: { activeThreadId: THREAD, totalCount: 1 }, leaseExpiresAt: session.leaseExpiresAt, policyExpiresAt: policy.expiresAt },
      isOpen: () => true,
      async rpc(method, args) {
        return service.rpc(session, method, args, new AbortController().signal);
      },
    };
    const ctrl = new PrivateDispatchController({
      requests: reqs,
      getConnection: () => conn,
      getOwnerKeys: () => ({ scope: sha256(loginSessionId), login: sha256(deviceId) }),
      getTopic: () => ({ threadId: THREAD }),
      now: () => clock.now,
      onOpenFile: (coord, retry) => { openedFiles.push(coord); retryFile = retry; },
      onOpenWorkbench: coord => openedWorkbenches.push(coord),
      onError: message => errors.push(message),
    });
    return { session, ctrl, openedFiles, openedWorkbenches, errors, get retryFile() { return retryFile; } };
  };

  const clientA = makeClient("dev_A", "login_A");
  const clientB = makeClient("dev_B", "login_B");

  // 1. Pagination: limit=1 across 2 hosts returns nextCursor; loadMoreOptions fetches HOST_2
  const orig = await service.rpc(clientA.session, "bot/dispatch/origin", {
    schemaVersion: 1, threadId: THREAD, operationId: opId("p_orig"), kind: "message", turnId: "t1", userMessageId: "user:t1",
  }, new AbortController().signal);
  const page1 = await service.rpc(clientA.session, "bot/dispatch/options", {
    schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, limit: 1,
  }, new AbortController().signal);
  assert.equal(page1.items.length, 1);
  assert.ok(page1.nextCursor);
  const page2 = await service.rpc(clientA.session, "bot/dispatch/options", {
    schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, limit: 1, cursor: page1.nextCursor, expectedRevision: page1.revision,
  }, new AbortController().signal);
  assert.equal(page2.items.length, 1);
  assert.notEqual(page2.items[0].optionId, page1.items[0].optionId);

  // 2. Ordinary flow: when three-flag enabled drive PrivateDispatchController directly; when default-off verify fail-closed AND test full server RPC flow.
  if (DISPATCH_CONFIG) {
    await clientA.ctrl.openFromOrigin({ kind: "message", turnId: "t1", userMessageId: "user:t1" });
    const hostOpt = clientA.ctrl.getSnapshot().sheet.options.find(o => o.optionId === HOST_1);
    assert.ok(hostOpt);
    await clientA.ctrl.selectOption(hostOpt);
    const wsOpt = clientA.ctrl.getSnapshot().sheet.options[0];
    await clientA.ctrl.selectOption(wsOpt);
    const ordTarget = clientA.ctrl.getSnapshot().sheet.options.find(o => o.kind === "target" && o.route === "ordinary" && o.mode === "create");
    assert.ok(ordTarget);
    await clientA.ctrl.selectOption(ordTarget);
    const pv = clientA.ctrl.getSnapshot().sheet.preview;
    assert.ok(pv);
    assert.equal(pv.instruction, "  生成报告\n保留换行  ");
    assert.equal(dsh.calls.open, 0);
    assert.equal(dsh.calls.send, 0);
    await clientA.ctrl.reviseModel(pv.catalog.models[0], { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "high" });
    const task1 = await clientA.ctrl.confirm();
    assert.ok(task1);
    assert.equal(dsh.calls.open, 1);
    assert.equal(dsh.calls.send, 1);
    const inspected1 = await clientA.ctrl.inspectTask(task1.dispatchId, task1.attemptId);
    assert.equal(inspected1.result, "succeeded");
    assert.equal(inspected1.files.length, 1);
    await clientA.ctrl.resolveFile(task1.dispatchId, task1.attemptId, inspected1.files[0].ref);
    await clientA.ctrl.resolveWorkbench(task1.attemptId, inspected1.workbenchRef);
    assert.equal(clientA.openedFiles.length, 1);
    assert.equal(clientA.openedFiles[0].seq, 11);
    assert.equal(clientA.openedWorkbenches.length, 1);
    assert.equal(clientA.openedWorkbenches[0].hostId, HOST_1);
    dsh.setInspectReply(() => ({ delivery: "accepted", sessionId: task1.boundSessionId, revision: 2, verification: "pending", observedAt: 15_000 }));
    const afterLate = await clientA.ctrl.inspectTask(task1.dispatchId, task1.attemptId);
    assert.equal(afterLate.result, "succeeded");
    const ref = inspected1.files[0].ref;
    assert.equal(afterLate.files[0].ref,ref);
    await clientA.retryFile(); // The original viewer has been superseded by a refreshed task.
    assert.equal(clientA.openedFiles.length,1);
    await clientA.ctrl.resolveFile(task1.dispatchId,task1.attemptId,ref);
    assert.equal(clientA.openedFiles.length,2);
    dsh.revokeHost(HOST_1);
    await assert.rejects(service.rpc(clientA.session, "bot/private/resolve", {
      schemaVersion: 1, threadId: THREAD, kind: "file", ref, dispatchId: task1.dispatchId, attemptId: task1.attemptId,
    }, new AbortController().signal), { code: "permission/denied" });
    await clientA.retryFile();
    assert.equal(clientA.openedFiles.length, 2);
    assert.equal(clientA.errors.length, 1);
    assert.match(clientA.errors[0], /授权/);
    await assert.rejects(clientA.ctrl.resolveFile(task1.dispatchId, task1.attemptId, ref), { code: "private/stale" });
    // HOST_2 is still available. It cannot make HOST_1's old receipt actionable.
    const receipt = () => service.tasksForRecords(clientB.session, { threadId: THREAD }).find(t => t.attemptId === task1.attemptId);
    assert.deepEqual(receipt().files, []);
    assert.equal(receipt().canOpenWorkbench, false);
    assert.equal(receipt().workbenchRef, undefined);
    await assert.rejects(service.rpc(clientB.session, "bot/private/resolve", {
      schemaVersion: 1, threadId: THREAD, kind: "workbench", ref: inspected1.workbenchRef, attemptId: task1.attemptId,
    }, new AbortController().signal), { code: "permission/denied" });
    dsh.restoreHost(HOST_1);
    assert.equal(receipt().files[0].ref, ref);
    await clientA.retryFile();
    assert.equal(clientA.openedFiles.length, 2);
    clientA.ctrl.ingestTasks([receipt()]);
    await clientA.retryFile();
    assert.equal(clientA.openedFiles.length, 2);
    await clientA.ctrl.resolveFile(task1.dispatchId,task1.attemptId,ref);
    assert.equal(clientA.openedFiles.length, 3);
  } else {
    // Default-off client fails closed without calling server.
    await clientA.ctrl.openFromOrigin({ kind: "message", turnId: "t1", userMessageId: "user:t1" });
    assert.equal(clientA.ctrl.getSnapshot().sheet.options.length, 0);
    assert.equal(dsh.calls.open, 0);
    // Drive full ordinary RPC flow on server directly.
    const oOrd = await service.rpc(clientA.session, "bot/dispatch/origin", { schemaVersion: 1, threadId: THREAD, operationId: opId("ord_o"), kind: "message", turnId: "t1", userMessageId: "user:t1" }, new AbortController().signal);
    const wsOrd = await service.rpc(clientA.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: oOrd.originRef, parentOptionId: HOST_1 }, new AbortController().signal);
    const tOrd = await service.rpc(clientA.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: oOrd.originRef, parentOptionId: wsOrd.items[0].optionId }, new AbortController().signal);
    const ordRef = tOrd.items.find(i => i.kind === "target" && i.route === "ordinary" && i.mode === "create");
    const pOrd = await service.rpc(clientA.session, "bot/dispatch/prepare", { schemaVersion: 1, threadId: THREAD, operationId: opId("ord_p"), originRef: oOrd.originRef, originRevision: oOrd.originRevision, targetRef: ordRef.targetRef, optionsRevision: tOrd.revision }, new AbortController().signal);
    assert.equal(pOrd.preview.instruction, "  生成报告\n保留换行  ");
    assert.equal(dsh.calls.open, 0);
    const revOrd = await service.rpc(clientA.session, "bot/dispatch/revise", { schemaVersion: 1, threadId: THREAD, previewId: pOrd.preview.previewId, operationId: opId("ord_r"), expectedRevision: pOrd.preview.revision, pick: { provider: "openai", model: "gpt-5", choice: { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "high" } } }, new AbortController().signal);
    const cOrd = await service.rpc(clientA.session, "bot/dispatch/confirm", { schemaVersion: 1, threadId: THREAD, previewId: revOrd.preview.previewId, confirmId: revOrd.preview.confirmId, operationId: opId("ord_c"), expectedRevision: revOrd.preview.revision, bindingDigest: revOrd.preview.bindingDigest, choice: revOrd.preview.choice, scope: "session" }, new AbortController().signal);
    assert.equal(dsh.calls.open, 1);
    assert.equal(dsh.calls.send, 1);
    const inspOrd = await service.rpc(clientA.session, "bot/dispatch/inspect", { schemaVersion: 1, threadId: THREAD, dispatchId: cOrd.dispatchId, attemptId: cOrd.attemptId }, new AbortController().signal);
    assert.equal(inspOrd.task.result, "succeeded");
    assert.equal(inspOrd.task.files.length, 1);
    const fileCoord = await service.rpc(clientA.session, "bot/private/resolve", { schemaVersion: 1, threadId: THREAD, kind: "file", ref: inspOrd.task.files[0].ref, dispatchId: cOrd.dispatchId, attemptId: cOrd.attemptId }, new AbortController().signal);
    assert.equal(fileCoord.seq, 11);
    const wbCoord = await service.rpc(clientA.session, "bot/private/resolve", { schemaVersion: 1, threadId: THREAD, kind: "workbench", ref: inspOrd.task.workbenchRef, attemptId: cOrd.attemptId }, new AbortController().signal);
    assert.equal(wbCoord.hostId, HOST_1);
    dsh.setInspectReply(() => ({ delivery: "accepted", sessionId: cOrd.task.boundSessionId, revision: 2, verification: "pending", observedAt: 15_000 }));
    const lateOrd = await service.rpc(clientA.session, "bot/dispatch/inspect", { schemaVersion: 1, threadId: THREAD, dispatchId: cOrd.dispatchId, attemptId: cOrd.attemptId }, new AbortController().signal);
    assert.equal(lateOrd.task.result, "succeeded");
    dsh.revokeHost(HOST_1);
    await assert.rejects(service.rpc(clientA.session, "bot/private/resolve", { schemaVersion: 1, threadId: THREAD, kind: "file", ref: inspOrd.task.files[0].ref, dispatchId: cOrd.dispatchId, attemptId: cOrd.attemptId }, new AbortController().signal), { code: "permission/denied" });
    dsh.restoreHost(HOST_1);
  }

  // 3. Concurrent two-client confirm on same pending coord confirmId -> at-most-once open & send
  const confirmId = "cfm_race_1";
  const pendingRow = {
    confirmId,
    auth: { hostId: HOST_2, workspaceId: "ws_1", grantEpoch: 1, switchRevision: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1 },
    source: { threadId: THREAD, requestId: "req_p", turnId: "t_p", sourceMessageId: "user:t_p", sourceKind: "user", sourceRevision: 1 },
    target: { hostId: HOST_2, workspaceId: "ws_1", route: "ordinary", mode: "create" },
    hostName: "Linux Box",
    workspaceName: "WS-2222",
    instruction: "并发测试任务",
    expiresAt: 500_000,
  };
  let pendingClaimed = 0;
  const raceService = new DispatchConfigService({
    ledger, dsh, admission, now: () => clock.now,
    readPendingDispatch: () => pendingClaimed ? null : pendingRow,
    settlePendingDispatch: (_id, outcome) => { if (outcome === "claimed") pendingClaimed++; },
    accountDispatchConfigEnabled: a => a === ACC_A,
  });
  const oA = await raceService.rpc(clientA.session, "bot/dispatch/origin", { schemaVersion: 1, threadId: THREAD, operationId: opId("rc_oA"), kind: "pending", confirmId }, new AbortController().signal);
  const oB = await raceService.rpc(clientB.session, "bot/dispatch/origin", { schemaVersion: 1, threadId: THREAD, operationId: opId("rc_oB"), kind: "pending", confirmId }, new AbortController().signal);
  const pA = await raceService.rpc(clientA.session, "bot/dispatch/prepare", { schemaVersion: 1, threadId: THREAD, operationId: opId("rc_pA"), originRef: oA.originRef, originRevision: oA.originRevision }, new AbortController().signal);
  const pB = await raceService.rpc(clientB.session, "bot/dispatch/prepare", { schemaVersion: 1, threadId: THREAD, operationId: opId("rc_pB"), originRef: oB.originRef, originRevision: oB.originRevision }, new AbortController().signal);
  const opensBeforeRace = dsh.calls.open;
  const sendsBeforeRace = dsh.calls.send;
  const results = await Promise.allSettled([
    raceService.rpc(clientA.session, "bot/dispatch/confirm", { schemaVersion: 1, threadId: THREAD, previewId: pA.preview.previewId, confirmId: pA.preview.confirmId, operationId: opId("rc_cA"), expectedRevision: pA.preview.revision, bindingDigest: pA.preview.bindingDigest, choice: pA.preview.choice, scope: "session" }, new AbortController().signal),
    raceService.rpc(clientB.session, "bot/dispatch/confirm", { schemaVersion: 1, threadId: THREAD, previewId: pB.preview.previewId, confirmId: pB.preview.confirmId, operationId: opId("rc_cB"), expectedRevision: pB.preview.revision, bindingDigest: pB.preview.bindingDigest, choice: pB.preview.choice, scope: "session" }, new AbortController().signal),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(dsh.calls.open - opensBeforeRace, 1);
  assert.equal(dsh.calls.send - sendsBeforeRace, 1);

  // 4. Personal queue restart + revoke blocks send + restore + reconfirm + next item runs after first completes
  const po1 = await service.rpc(clientA.session, "bot/dispatch/origin", { schemaVersion: 1, threadId: THREAD, operationId: opId("pq1_o"), kind: "direct", text: "第一项个人任务" }, new AbortController().signal);
  const pws1 = await service.rpc(clientA.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: po1.originRef, parentOptionId: HOST_1 }, new AbortController().signal);
  const ptOpts1 = await service.rpc(clientA.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: po1.originRef, parentOptionId: pws1.items[0].optionId }, new AbortController().signal);
  const perTarget = ptOpts1.items.find(o => o.kind === "target" && o.route === "personal" && o.mode === "create");
  const pp1 = await service.rpc(clientA.session, "bot/dispatch/prepare", { schemaVersion: 1, threadId: THREAD, operationId: opId("pq1_p"), originRef: po1.originRef, originRevision: po1.originRevision, targetRef: perTarget.targetRef, optionsRevision: ptOpts1.revision }, new AbortController().signal);
  const pc1 = await service.rpc(clientA.session, "bot/dispatch/confirm", { schemaVersion: 1, threadId: THREAD, previewId: pp1.preview.previewId, confirmId: pp1.preview.confirmId, operationId: opId("pq1_c"), expectedRevision: pp1.preview.revision, bindingDigest: pp1.preview.bindingDigest, choice: pp1.preview.choice, scope: "session", secondCheckConfirmed: true }, new AbortController().signal);
  const pt1 = pc1.task;
  assert.equal(pt1.delivery, "queued");
  const sendsBeforeRevoke = dsh.calls.send;
  // Simulate restart
  ledger.close();
  ledger = new BotLedger(dbPath, { now: () => clock.now });
  ledger.dispatchConfig.recover(clock.now);
  ledger.personal.attach(dsh);
  service = new DispatchConfigService({ ledger, dsh, admission, now: () => clock.now, accountDispatchConfigEnabled: a => a === ACC_A });
  // Revoke HOST_1 before queue tick -> MUST NOT send!
  dsh.revokeHost(HOST_1);
  clock.now = 11_000;
  await ledger.personal.tick(clientA.session, HOST_1, pt1.boundSessionId);
  assert.equal(dsh.calls.send, sendsBeforeRevoke);
  // Restore HOST_1, reconfirm paused item, then tick -> sends exactly once!
  dsh.restoreHost(HOST_1);
  const ro1 = await service.rpc(clientA.session, "bot/dispatch/origin", { schemaVersion: 1, threadId: THREAD, operationId: opId("pq1_ro"), kind: "recheck", dispatchId: pt1.dispatchId, attemptId: pt1.attemptId }, new AbortController().signal);
  const rp1 = await service.rpc(clientA.session, "bot/dispatch/prepare", { schemaVersion: 1, threadId: THREAD, operationId: opId("pq1_rp"), originRef: ro1.originRef, originRevision: ro1.originRevision }, new AbortController().signal);
  const rc1 = await service.rpc(clientA.session, "bot/dispatch/confirm", { schemaVersion: 1, threadId: THREAD, previewId: rp1.preview.previewId, confirmId: rp1.preview.confirmId, operationId: opId("pq1_rc"), expectedRevision: rp1.preview.revision, bindingDigest: rp1.preview.bindingDigest, choice: rp1.preview.choice, scope: "session", secondCheckConfirmed: true }, new AbortController().signal);
  clock.now = 12_500;
  await ledger.personal.tick(clientA.session, HOST_1, pt1.boundSessionId);
  assert.equal(dsh.calls.send, sendsBeforeRevoke + 1);
  // Enqueue second item on the same session: blocked while first is active, allowed after first completes via inspect.
  const o2 = await service.rpc(clientA.session, "bot/dispatch/origin", { schemaVersion: 1, threadId: THREAD, operationId: opId("pq2_o"), kind: "direct", text: "第二项个人任务" }, new AbortController().signal);
  const opts2 = await service.rpc(clientA.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: o2.originRef, parentOptionId: `${HOST_1}::ws_1` }, new AbortController().signal);
  const contTarget = opts2.items.find(i => i.kind === "target" && i.route === "personal" && i.mode === "continue" && i.sessionId === pt1.boundSessionId);
  assert.ok(contTarget);
  const p2 = await service.rpc(clientA.session, "bot/dispatch/prepare", { schemaVersion: 1, threadId: THREAD, operationId: opId("pq2_p"), originRef: o2.originRef, originRevision: o2.originRevision, targetRef: contTarget.targetRef, optionsRevision: opts2.revision }, new AbortController().signal);
  // While rc1 is still running (unverified completion), confirm MUST fail closed with turn/busy
  await assert.rejects(
    service.rpc(clientA.session, "bot/dispatch/confirm", { schemaVersion: 1, threadId: THREAD, previewId: p2.preview.previewId, confirmId: p2.preview.confirmId, operationId: opId("pq2_c_busy"), expectedRevision: p2.preview.revision, bindingDigest: p2.preview.bindingDigest, choice: p2.preview.choice, scope: "session", secondCheckConfirmed: true }, new AbortController().signal),
    { code: "turn/busy" },
  );
  // Complete rc1 via read-only inspect, then confirm & tick p2 -> sends exactly once more
  dsh.setInspectReply(args => ({
    delivery: "accepted",
    sessionId: args.sessionId ?? pt1.boundSessionId,
    revision: 4,
    verification: "matched",
    runId: "run_pq1",
    actual: [{ step: 1, attempt: 1, headerSeq: 1, eventSeq: 2, eventKind: "assistant/message", choice: pt1.requested }],
    executionEnded: true,
    turnOutcome: "completed",
    observedAt: 13_000,
  }));
  const rc1Done = await service.rpc(clientA.session, "bot/dispatch/inspect", { schemaVersion: 1, threadId: THREAD, dispatchId: rc1.dispatchId, attemptId: rc1.attemptId }, new AbortController().signal);
  assert.equal(rc1Done.task.result, "succeeded");
  await service.rpc(clientA.session, "bot/dispatch/confirm", { schemaVersion: 1, threadId: THREAD, previewId: p2.preview.previewId, confirmId: p2.preview.confirmId, operationId: opId("pq2_c"), expectedRevision: p2.preview.revision, bindingDigest: p2.preview.bindingDigest, choice: p2.preview.choice, scope: "session", secondCheckConfirmed: true }, new AbortController().signal);
  // Report rc1 completion in observe (matching requestId + completedId) so reconcile pops rc1 and dispatches p2 cleanly.
  const origPersonal = dsh.personal.bind(dsh);
  dsh.personal = async (s, h, req) => req.action === "observe"
    ? { observation: { state: "completed", cursor: "cur_2", nativePending: false, ...(req.requestId ? { requestId: req.requestId, completedId: req.requestId } : {}) } }
    : origPersonal(s, h, req);
  clock.now = 14_000;
  await ledger.personal.tick();
  clock.now = 15_500;
  await ledger.personal.tick();
  assert.equal(dsh.calls.send, sendsBeforeRevoke + 2);
});
