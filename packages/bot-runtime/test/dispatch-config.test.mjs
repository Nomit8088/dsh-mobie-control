import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
  BOT_DISPATCH_DISCLOSURE,
  BotError,
  computeDispatchBindingDigest,
  parseBotDispatchConfigResult,
  parseDispatchRecordsTasks,
  platformCanonicalJson,
} from "@dsh-mobile/protocol";
import { nodeSha256Hex } from "../lib/admission.js";
import { BotLedger } from "../lib/ledger.js";
import { DispatchConfigService } from "../lib/dispatch-config-service.js";
import { verifyPersonalHumanSource } from "../lib/personal-queue.js";
import { validateBotRuntimeConfig } from "../lib/config.js";

const sha256 = v => nodeSha256Hex(Buffer.from(v));
const ACC_A = "acc_QQQQQQQQQQQQQQQQQQQQQQ";
const ACC_B = "acc_gggggggggggggggggggggg";
const BOT_A = "bot_alpha";
const NODE_A = "bn_11111111111111111111111111111111";
const HOST_1 = "h_11111111111111111111111111111111";
const HOST_2 = "h_22222222222222222222222222222222";
const THREAD = "th_main_001";
const opId = n => `op_${Buffer.from(sha256(`op:${n}`).slice(0, 32), "hex").toString("base64url")}`;

function makeSession(overrides = {}) {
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
    ...overrides,
  };
}

function makeFakeDsh(options = {}) {
  const calls = { read: 0, catalog: 0, open: 0, send: 0, inspect: 0, personal: 0 };
  const hosts = options.hosts ?? [
    { hostId: HOST_1, displayName: "Mac Mini", displayAlias: null, grantEpoch: 1, tailnetEndpoint: "wss://h1.ts.net/mobile/bot-v1", tlsSpkiSha256B64: "Q".repeat(43) },
    { hostId: HOST_2, displayName: "Linux Box", displayAlias: null, grantEpoch: 1, tailnetEndpoint: "wss://h2.ts.net/mobile/bot-v1", tlsSpkiSha256B64: "A".repeat(43) },
  ];
  let catalogRev = "a".repeat(64);
  let configRev = "b".repeat(64);
  let policyRev = 1;
  let switchRev = 1;
  let nextSess = 1;
  let openHook;
  let sendHook;
  let inspectReply;
  let busy = false;
  let efforts = ["low", "medium", "high"];
  let defaultEffort = "medium";
  let effortSupport = "selectable";
  let host1Revoked = false;

  const dsh = {
    calls,
    supportsDispatchConfig: true,
    setCatalogDrift(cRev, cfgRev) { catalogRev = cRev; configRev = cfgRev; },
    setEffortMeta(e, d, s) { efforts = e; defaultEffort = d; effortSupport = s; },
    setBusy(v) { busy = v; },
    setPolicyRev(v) { policyRev = v; },
    setSwitchRev(v) { switchRev = v; },
    setHost1Revoked(v) { host1Revoked = v; },
    onOpen(fn) { openHook = fn; },
    onSend(fn) { sendHook = fn; },
    setInspectReply(fn) { inspectReply = fn; },
    authorizedHosts() { return host1Revoked ? hosts.filter(h => h.hostId !== HOST_1) : hosts; },
    canSee(_s, hostId) { return dsh.authorizedHosts().some(h => h.hostId === hostId); },
    usable() { return dsh.authorizedHosts().length > 0; },
    switchRevision() { return { enabled: true, revision: switchRev }; },
    resolveTimelineSpaceId() { return "space_11111111111111111111111111111111"; },
    personalEpoch(_s, hostId) { return sha256(platformCanonicalJson([hostId, policyRev, switchRev])); },
    async read(_s, req) {
      calls.read++;
      if (req.action === "list_workspaces") {
        return { hostId: req.hostId, workspaces: [{ workspaceId: "ws_1", title: "Cetus" }] };
      }
      if (req.action === "list_sessions") {
        return { hostId: req.hostId, sessions: [{ sessionId: "sess_existing", title: "现有会话", workspaceId: "ws_1", status: "idle" }], hasMore: false };
      }
      throw new Error(`unexpected read ${req.action}`);
    },
    async configCatalog(_s, args) {
      calls.catalog++;
      return {
        catalog: {
          catalogRevision: catalogRev,
          configRevision: configRev,
          models: [
            { provider: "openai", model: "gpt-5", name: "GPT-5", efforts, ...(defaultEffort ? { defaultEffort } : {}), effortSupport },
            { provider: "local", model: "plain", name: "Plain", efforts: [], effortSupport: "unsupported" },
          ],
          selected: args.target.mode === "continue"
            ? { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "medium" }
            : (effortSupport === "unsupported"
              ? { provider: "openai", model: "gpt-5", effortMode: "unsupported" }
              : { provider: "openai", model: "gpt-5", effortMode: "default", effectiveDefault: defaultEffort }),
          origin: args.target.mode === "continue" ? "session" : "host_default",
          partial: false,
          busy,
          expiresAt: 1_000_000,
        },
        policyRevision: policyRev,
        grantEpoch: 1,
        switchRevision: switchRev,
      };
    },
    async configOpen(_s, args) {
      calls.open++;
      if (openHook) return openHook(args);
      const sessionId = `sess_new_${nextSess++}`;
      return { dispatchId: args.bound.dispatchId, sessionId, workspaceId: args.bound.target.workspaceId, revision: 1, boundConfigRevision: "c".repeat(64) };
    },
    async configSend(_s, args) {
      calls.send++;
      if (sendHook) return sendHook(args);
      return { dispatchId: args.bound.dispatchId, sessionId: args.sessionId, sendRequestId: args.bound.sendRequestId, applied: args.bound.choice, accepted: true, revision: 2 };
    },
    async configInspect(_s, _hostId, _route, args) {
      calls.inspect++;
      if (inspectReply) return inspectReply(args);
      return { delivery: "accepted", sessionId: args.sessionId ?? "sess_existing", revision: 3, verification: "pending", observedAt: 20_000 };
    },
    async personal(_s, _hostId, req) {
      calls.personal++;
      if (req.action === "observe") {
        return { observation: { state: "idle", cursor: "cur_1", nativePending: false } };
      }
      return { accepted: true };
    },
  };
  return dsh;
}

function setup(nowBox) {
  const getNow = nowBox ? () => nowBox.now : () => {
    const d = Date.now();
    return d < 1_000_000_000 ? d : 10_000;
  };
  const dir = mkdtempSync(join(tmpdir(), "cetus-dc-rt-"));
  const dbPath = join(dir, "ledger.sqlite");
  let ledger = new BotLedger(dbPath, { now: getNow });
  const dsh = makeFakeDsh();
  ledger.personal.attach(dsh);
  const policy = { policyRevision: 1, expiresAt: 5_000_000 };
  const userMessages = new Map([
    ["msg_plain", { text: "  保留前导空格\n第二行  ", hasAttachments: false, isQuoteEnvelope: false, sourceKind: "user", revision: 1 }],
    ["msg_attach", { text: "带附件消息", hasAttachments: true, isQuoteEnvelope: false, sourceKind: "user", revision: 1 }],
    ["msg_quote", { text: "[引用] 模型改写", hasAttachments: false, isQuoteEnvelope: true, sourceKind: "user", revision: 1 }],
    ["msg_bot", { text: "助手总结", hasAttachments: false, isQuoteEnvelope: false, sourceKind: "assistant", revision: 1 }],
  ]);
  const admission = {
    checkRuntimeAccess: () => ({ allowed: true, policy }),
    getBotConfig: () => ({ ownerAccountId: ACC_A }),
  };
  const service = new DispatchConfigService({
    ledger,
    dsh,
    admission,
    now: getNow,
    readUserMessage: (_scope, _turnId, messageId) => userMessages.get(messageId) ?? null,
    accountDispatchConfigEnabled: acc => acc === ACC_A,
  });
  const reopen = () => {
    const prev = ledger;
    prev.close();
    ledger = new BotLedger(dbPath, { now: getNow });
    ledger.dispatchConfig.recover(getNow());
    ledger.personal.attach(dsh);
    return new DispatchConfigService({
      ledger,
      dsh,
      admission,
      now: getNow,
      readUserMessage: (_scope, _turnId, messageId) => userMessages.get(messageId) ?? null,
      accountDispatchConfigEnabled: acc => acc === ACC_A,
    });
  };
  const cleanup = () => {
    try { ledger.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  };
  return { getLedger: () => ledger, dsh, service, policy, reopen, cleanup, session: makeSession() };
}

test("config defaults to authorized private chat, honors explicit opt-outs and enforces prerequisites", () => {
  const base = {
    nodeId: NODE_A,
    platformId: "plat_1",
    platformOrigin: "https://example.test",
    dataDir: "/tmp/cetus-cfg-test",
  };
  const defaults = validateBotRuntimeConfig(base);
  assert.deepEqual(defaults.privateChat, { records: true, approval: true, replyActions: true, detachedGitlab: true, dispatchConfig: true });
  assert.deepEqual(defaults.dshDispatch, { enabled: true, personalQueue: true });
  assert.deepEqual(validateBotRuntimeConfig(defaults), defaults);
  assert.equal(base.privateChat, undefined);
  const off = validateBotRuntimeConfig({ ...base, privateChat: { records: false } });
  assert.deepEqual(off.privateChat, { records: false, approval: false, replyActions: false, detachedGitlab: false, dispatchConfig: false });
  const restricted = validateBotRuntimeConfig({ ...base, privateChat: { accountIds: [], approval: false } });
  assert.deepEqual(restricted.privateChat, { accountIds: [], records: true, approval: false, replyActions: true, detachedGitlab: false, dispatchConfig: false });
  const noDispatch = validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: false } });
  assert.equal(noDispatch.privateChat.dispatchConfig, false);
  assert.equal(noDispatch.dshDispatch.personalQueue, false);
  const limited = validateBotRuntimeConfig({ ...base, dshDispatch: { personalQueue: false }, privateChat: { dispatchConfig: false, detachedGitlab: false } });
  assert.deepEqual(limited.dshDispatch, { enabled: true, personalQueue: false });
  assert.equal(limited.privateChat.dispatchConfig, false);
  assert.equal(limited.privateChat.detachedGitlab, false);
  for (const patch of [{ accountIds: null }, { records: null }, { dispatchConfig: 1 }, { approval: "true" }]) {
    assert.throws(() => validateBotRuntimeConfig({ ...base, privateChat: patch }), { code: 'protocol/args-invalid' });
  }
  assert.throws(() => validateBotRuntimeConfig({
    ...base,
    dshDispatch: { enabled: false },
    privateChat: { accountIds: [ACC_A], records: true, approval: true, dispatchConfig: true },
  }));
  assert.throws(() => validateBotRuntimeConfig({
    ...base,
    dshDispatch: { enabled: true },
    privateChat: { accountIds: [ACC_A], records: true, approval: false, dispatchConfig: true },
  }));
  assert.doesNotThrow(() => validateBotRuntimeConfig({
    ...base,
    dshDispatch: { enabled: true },
    privateChat: { accountIds: [ACC_A], records: true, approval: true, dispatchConfig: true },
  }));
  assert.equal(BOT_DISPATCH_DISCLOSURE, "该电脑会话后续也沿用此配置，不改变电脑默认值和小鲸的对话模型");
});

test("C07-C08: origin rejects untrusted sources, revise cascades without extending expiry, confirm is atomic & idempotent", async () => {
  const env = setup();
  try {
    const { service, dsh, session } = env;
    const signal = AbortSignal.timeout(5000);

    // Reject attachments, quotes, and assistant sources
    for (const id of ["msg_attach", "msg_quote", "msg_bot"]) {
      await assert.rejects(() => service.rpc(session, "bot/dispatch/origin", {
        schemaVersion: 1, threadId: THREAD, operationId: opId(`bad_${id}`), kind: "message", turnId: "t1", userMessageId: id,
      }, signal));
    }
    assert.equal(verifyPersonalHumanSource("[引用] 改写").ok, false);
    assert.equal(verifyPersonalHumanSource("  保留空格\n换行 ").ok, true);

    // Valid verbatim user message origin
    const orig = await service.rpc(session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("orig_1"), kind: "message", turnId: "t1", userMessageId: "msg_plain",
    }, signal);
    assert.equal(orig.originRevision, 1);

    // Navigate host -> workspace -> targets
    const hosts = await service.rpc(session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: orig.originRef }, signal);
    assert.equal(hosts.items.length, 2);
    const wss = await service.rpc(session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, parentOptionId: HOST_1 }, signal);
    const tgts = await service.rpc(session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, parentOptionId: wss.items[0].optionId }, signal);
    const createOrd = tgts.items.find(i => i.kind === "target" && i.mode === "create" && i.route === "ordinary");
    assert.ok(createOrd);

    // Prepare preview (zero side effects!)
    const prep = await service.rpc(session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("prep_1"), originRef: orig.originRef, originRevision: orig.originRevision,
      targetRef: createOrd.targetRef, optionsRevision: tgts.revision,
    }, signal);
    assert.equal(prep.kind, "preview");
    assert.equal(prep.preview.instruction, "  保留前导空格\n第二行  ");
    assert.equal(dsh.calls.open, 0);
    assert.equal(dsh.calls.send, 0);
    const initialExpiry = prep.preview.expiresAt;

    // Revise to invalid effort disables confirm and NEVER extends expiry
    const revBad = await service.rpc(session, "bot/dispatch/revise", {
      schemaVersion: 1, threadId: THREAD, previewId: prep.preview.previewId, operationId: opId("rev_bad"),
      expectedRevision: prep.preview.revision,
      pick: { provider: "openai", model: "gpt-5", choice: { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "ultra" } },
    }, signal);
    assert.equal(revBad.preview.ready, false);
    assert.equal(revBad.preview.reasonCode, "effort_invalid");
    assert.equal(revBad.preview.expiresAt, initialExpiry);

    // Revise to valid explicit effort
    const revOk = await service.rpc(session, "bot/dispatch/revise", {
      schemaVersion: 1, threadId: THREAD, previewId: prep.preview.previewId, operationId: opId("rev_ok"),
      expectedRevision: revBad.preview.revision,
      pick: { provider: "openai", model: "gpt-5", choice: { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "high" } },
    }, signal);
    assert.equal(revOk.preview.ready, true);
    assert.ok(revOk.preview.expiresAt <= initialExpiry);

    // Confirm and replay same operationId -> single open + single send
    const c1 = await service.rpc(session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prep.preview.previewId, confirmId: prep.preview.confirmId,
      operationId: opId("cfm_1"), expectedRevision: revOk.preview.revision,
      bindingDigest: revOk.preview.bindingDigest, choice: revOk.preview.choice, scope: "session",
    }, signal);
    const c2 = await service.rpc(session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prep.preview.previewId, confirmId: prep.preview.confirmId,
      operationId: opId("cfm_1"), expectedRevision: revOk.preview.revision,
      bindingDigest: revOk.preview.bindingDigest, choice: revOk.preview.choice, scope: "session",
    }, signal);
    assert.equal(c1.dispatchId, c2.dispatchId);
    assert.equal(c1.attemptId, c2.attemptId);
    assert.equal(dsh.calls.open, 1);
    assert.equal(dsh.calls.send, 1);

    // Lookup finds recorded task
    const look = service.lookup(session, { schemaVersion: 1, threadId: THREAD, namespace: "confirm", operationId: opId("cfm_1") });
    assert.equal(look.state, "recorded");
    assert.equal(look.ref.kind, "task");
    assert.equal(look.ref.dispatchId, c1.dispatchId);

    // Dismiss after claim returns already_claimed and preserves intent
    const dis = await service.rpc(session, "bot/dispatch/dismiss", {
      schemaVersion: 1, threadId: THREAD, previewId: prep.preview.previewId, operationId: opId("dis_after"), expectedRevision: revOk.preview.revision,
    }, signal);
    assert.equal(dis.state, "already_claimed");
    assert.equal(dis.dispatchId, c1.dispatchId);

    // Strict succeeded gate: lone header / missing evidence stays turn_end
    dsh.setInspectReply(() => ({
      delivery: "accepted", sessionId: c1.task.boundSessionId, revision: 4,
      verification: "unknown", executionEnded: true, observedAt: 30_000,
    }));
    const ins1 = await service.rpc(session, "bot/dispatch/inspect", {
      schemaVersion: 1, threadId: THREAD, dispatchId: c1.dispatchId, attemptId: c1.attemptId,
    }, signal);
    assert.equal(ins1.task.result, "turn_end");

    // With accepted + matched + runId + actual evidence + turnOutcome: "completed" + file coordinate -> succeeded + resolvable file
    dsh.setInspectReply(() => ({
      delivery: "accepted", sessionId: c1.task.boundSessionId, revision: 5,
      verification: "matched", executionEnded: true, turnOutcome: "completed", runId: "run_1", observedAt: 31_000,
      actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 4, eventKind: "assistant/message", choice: revOk.preview.choice }],
      files: [{ seq: 5, index: 0, name: "report.md" }],
    }));
    const ins2 = await service.rpc(session, "bot/dispatch/inspect", {
      schemaVersion: 1, threadId: THREAD, dispatchId: c1.dispatchId, attemptId: c1.attemptId,
    }, signal);
    assert.equal(ins2.task.result, "succeeded");
    assert.equal(ins2.task.files.length, 1);

    const fileRes = await service.rpc(session, "bot/private/resolve", {
      schemaVersion: 1, threadId: THREAD, kind: "file", ref: ins2.task.files[0].ref, dispatchId: c1.dispatchId, attemptId: c1.attemptId,
    }, signal);
    assert.equal(fileRes.name, "report.md");

    // Revoking host permission blocks file & workbench resolution
    dsh.setHost1Revoked(true);
    await assert.rejects(() => service.rpc(session, "bot/private/resolve", {
      schemaVersion: 1, threadId: THREAD, kind: "file", ref: ins2.task.files[0].ref, dispatchId: c1.dispatchId, attemptId: c1.attemptId,
    }, signal));

    // Records projection validates cleanly
    const tasks = service.tasksForRecords(session, { threadId: THREAD });
    assert.ok(parseDispatchRecordsTasks(tasks));
    assert.equal(tasks.length, 1);
  } finally {
    env.cleanup();
  }
});

test("C08/C10: lost send response marks unknown, survives restart, and keeps resource occupancy locked", async () => {
  const env = setup();
  try {
    const signal = AbortSignal.timeout(5000);
    env.dsh.onSend(() => { throw new BotError("dsh/result-unknown"); });
    const orig = await env.service.rpc(env.session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("crash_o"), kind: "message", turnId: "t1", userMessageId: "msg_plain",
    }, signal);
    const wss = await env.service.rpc(env.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, parentOptionId: HOST_1 }, signal);
    const tgts = await env.service.rpc(env.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, parentOptionId: wss.items[0].optionId }, signal);
    const cont = tgts.items.find(i => i.kind === "target" && i.mode === "continue" && i.route === "ordinary");
    const prep = await env.service.rpc(env.session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("crash_p"), originRef: orig.originRef, originRevision: orig.originRevision,
      targetRef: cont.targetRef, optionsRevision: tgts.revision,
    }, signal);
    const c = await env.service.rpc(env.session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prep.preview.previewId, confirmId: prep.preview.confirmId,
      operationId: opId("crash_c"), expectedRevision: prep.preview.revision, bindingDigest: prep.preview.bindingDigest,
      choice: prep.preview.choice, scope: "session",
    }, signal);
    assert.equal(c.task.delivery, "unknown");
    assert.equal(env.dsh.calls.send, 1);

    // Simulate process restart and confirm occupancy remains locked on sess_existing
    const service2 = env.reopen();
    assert.equal(env.getLedger().dispatchConfig.isResourceOccupied(HOST_1, "ws_1", "sess_existing"), true);

    const orig2 = await service2.rpc(env.session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("crash_o2"), kind: "message", turnId: "t2", userMessageId: "msg_plain",
    }, signal);
    const wss2 = await service2.rpc(env.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: orig2.originRef, parentOptionId: HOST_1 }, signal);
    const tgts2 = await service2.rpc(env.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: orig2.originRef, parentOptionId: wss2.items[0].optionId }, signal);
    const cont2 = tgts2.items.find(i => i.kind === "target" && i.mode === "continue" && i.route === "ordinary");
    await assert.rejects(() => service2.rpc(env.session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("crash_p2"), originRef: orig2.originRef, originRevision: orig2.originRevision,
      targetRef: cont2.targetRef, optionsRevision: tgts2.revision,
    }, signal), { code: "turn/busy" });
    assert.equal(env.dsh.calls.send, 1); // Never auto-resent!
  } finally {
    env.cleanup();
  }
});

test("S128 independent confirmations and the 51st unresolved create stay fenced after binding and restart", async t => {
  const clock = { now: 10000 }, env = setup(clock), { session, dsh } = env;
  t.after(env.cleanup);
  const signal = AbortSignal.timeout(10000);
  const topic = { threadId: THREAD };
  const rpc = (name, args) => env.service.rpc(session, `bot/dispatch/${name}`, { schemaVersion: 1, ...topic, ...args }, signal);
  const build = async (hostId, k) => {
    const o = await rpc("origin", { operationId: opId(`o_${k}`), kind: "message", turnId: `turn_${k}`, userMessageId: "msg_plain" });
    const options = await rpc("options", { originRef: o.originRef, parentOptionId: `${hostId}::ws_1` });
    const target = options.items.find(i => i.kind === "target" && i.mode === "create" && i.route === "ordinary");
    const { preview: p } = await rpc("prepare", { operationId: opId(`p_${k}`), originRef: o.originRef,
      originRevision: o.originRevision, targetRef: target.targetRef, optionsRevision: options.revision });
    return { previewId: p.previewId, confirmId: p.confirmId, operationId: opId(`c_${k}`), expectedRevision: p.revision,
      bindingDigest: p.bindingDigest, choice: p.choice, scope: "session" };
  };
  const a = await build(HOST_1, "one"), b = await build(HOST_1, "two");
  assert.notEqual(a.confirmId,b.confirmId);
  const gate = Promise.withResolvers(), sending = Promise.withResolvers();
  dsh.onSend(async args => { sending.resolve(args); await gate.promise; throw new BotError("dsh/result-unknown"); });
  const first = rpc("confirm", a);
  const sent = await sending.promise;
  try {
    await assert.rejects(rpc("confirm", b), { code: "turn/busy" });
    assert.deepEqual([dsh.calls.open,dsh.calls.send], [1,1]);
  } finally { gate.resolve(); }
  const lost = await first;
  assert.equal(lost.task.delivery,"unknown");
  assert.equal(lost.task.boundSessionId,sent.sessionId);
  dsh.onSend(undefined);
  for (let i=0;i<50;i++) {
    clock.now++;
    const other = await rpc("confirm", await build(HOST_2, i));
    env.getLedger().dispatchConfig.updateIntentPhase(session,other.dispatchId,{result:"turn_end"},clock.now);
  }
  assert.equal(env.getLedger().dispatchConfig.listTasksForTopic(session,topic,50).some(r=>r.attemptId===lost.attemptId),false);
  env.service = env.reopen();
  const before = { ...dsh.calls };
  const choice = { target: { hostId: HOST_1, workspaceId:"ws_1", route:"ordinary", mode:"create" },
    hostName:"Linux Box", workspaceName:"Cetus", instruction:"重试" };
  const found = await env.service.presentVerified(session,topic,"retry","user:retry",choice,signal);
  assert.equal(found.status,"existing_task");
  assert.equal(found.attemptId,lost.attemptId);
  assert.equal(env.service.latestPendingPreview(session,topic)?.previewId, b.previewId);
  await assert.rejects(rpc("confirm", b), { code: "turn/busy" });
  assert.deepEqual(dsh.calls,before);
  const inspected = [];
  dsh.setInspectReply(args => { inspected.push(args.sendRequestId); return { delivery:"accepted", verification:"pending", sessionId: sent.sessionId, revision:4, observedAt:clock.now, executionEnded:true }; });
  const verify = () => env.service.verifyDelivery(session,topic,lost.dispatchId,lost.attemptId,signal);
  dsh.setHost1Revoked(true);
  await verify();
  assert.deepEqual(inspected,[]);
  dsh.setHost1Revoked(false);
  await verify();
  assert.deepEqual(inspected,[sent.bound.sendRequestId]);
  assert.deepEqual([dsh.calls.open,dsh.calls.send],[before.open,before.send]);
  assert.ok((await build(HOST_1,"new")).previewId);
});

test("C11-C12: personal queue pure inspect has zero side effects, legacy unbound pauses, recheck does not duplicate session/item", async () => {
  const clock = { now: 10_000 };
  const env = setup(clock);
  try {
    const signal = AbortSignal.timeout(5000);
    const ledger = env.getLedger();

    // Pure read-only inspect on nonexistent queue creates zero rows and makes zero Host calls
    const empty = await env.service.rpc(env.session, "bot/dispatch/personal/inspect", {
      schemaVersion: 1, threadId: THREAD, hostId: HOST_1, sessionId: "sess_existing",
    }, signal);
    assert.equal(empty.items.length, 0);
    assert.equal(empty.queueRevision, 1);
    assert.equal(env.dsh.calls.personal, 0);

    // Direct entry -> prepare -> confirm (requires secondCheckConfirmed!) -> enqueueBound
    const orig = await env.service.rpc(env.session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("pq_o"), kind: "direct", text: "  直接输入\n保留换行  ",
    }, signal);
    const wss = await env.service.rpc(env.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, parentOptionId: HOST_1 }, signal);
    const tgts = await env.service.rpc(env.session, "bot/dispatch/options", { schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, parentOptionId: wss.items[0].optionId }, signal);
    const pqCreate = tgts.items.find(i => i.kind === "target" && i.mode === "create" && i.route === "personal");
    const prep = await env.service.rpc(env.session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("pq_p"), originRef: orig.originRef, originRevision: orig.originRevision,
      targetRef: pqCreate.targetRef, optionsRevision: tgts.revision,
    }, signal);
    assert.equal(prep.preview.needsSecondCheck, true);

    // Without secondCheckConfirmed -> rejected
    await assert.rejects(() => env.service.rpc(env.session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prep.preview.previewId, confirmId: prep.preview.confirmId,
      operationId: opId("pq_c_fail"), expectedRevision: prep.preview.revision, bindingDigest: prep.preview.bindingDigest,
      choice: prep.preview.choice, scope: "session",
    }, signal));

    const c1 = await env.service.rpc(env.session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prep.preview.previewId, confirmId: prep.preview.confirmId,
      operationId: opId("pq_c_ok"), expectedRevision: prep.preview.revision, bindingDigest: prep.preview.bindingDigest,
      choice: prep.preview.choice, scope: "session", secondCheckConfirmed: true,
    }, signal);
    assert.equal(c1.task.delivery, "queued");
    assert.equal(env.dsh.calls.open, 1);

    const inspected1 = await env.service.rpc(env.session, "bot/dispatch/personal/inspect", {
      schemaVersion: 1, threadId: THREAD, hostId: HOST_1, sessionId: c1.task.boundSessionId,
    }, signal);
    assert.equal(inspected1.items.length, 1);
    assert.equal(inspected1.items[0].text, "  直接输入\n保留换行  ");
    assert.equal(env.dsh.calls.personal, 0); // ZERO poll/observe/ack!

    // Drift configRevision -> consumer pauses head cleanly instead of sending
    env.dsh.setCatalogDrift("d".repeat(64), "e".repeat(64));
    clock.now = 11_000;
    await ledger.personal.tick();
    const inspected2 = await env.service.rpc(env.session, "bot/dispatch/personal/inspect", {
      schemaVersion: 1, threadId: THREAD, hostId: HOST_1, sessionId: c1.task.boundSessionId,
    }, signal);
    assert.equal(inspected2.paused, true);
    assert.equal(env.dsh.calls.send, 0);

    // Recheck rebinds existing item WITHOUT opening a second session or duplicating item
    const reOrig = await env.service.rpc(env.session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("pq_re_o"), kind: "recheck",
      dispatchId: c1.dispatchId, attemptId: c1.attemptId, queueRevision: inspected2.queueRevision,
    }, signal);
    const rePrep = await env.service.rpc(env.session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("pq_re_p"), originRef: reOrig.originRef, originRevision: reOrig.originRevision,
    }, signal);
    assert.equal(rePrep.kind, "preview");
    const reC = await env.service.rpc(env.session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: rePrep.preview.previewId, confirmId: rePrep.preview.confirmId,
      operationId: opId("pq_re_c"), expectedRevision: rePrep.preview.revision, bindingDigest: rePrep.preview.bindingDigest,
      choice: rePrep.preview.choice, scope: "session", secondCheckConfirmed: true,
    }, signal);
    assert.equal(reC.task.boundSessionId, c1.task.boundSessionId);
    assert.equal(env.dsh.calls.open, 1); // NO second session created!
    const inspected3 = await env.service.rpc(env.session, "bot/dispatch/personal/inspect", {
      schemaVersion: 1, threadId: THREAD, hostId: HOST_1, sessionId: c1.task.boundSessionId,
    }, signal);
    assert.equal(inspected3.items.length, 1); // NO duplicate queue item!

    // Remove waiting item competes cleanly and preserves created session
    const removed = ledger.personal.removeWaitingItem(env.session, HOST_1, c1.task.boundSessionId, inspected3.items[0].itemId, inspected3.queueRevision);
    assert.equal(removed.removed, true);
    const inspected4 = await env.service.rpc(env.session, "bot/dispatch/personal/inspect", {
      schemaVersion: 1, threadId: THREAD, hostId: HOST_1, sessionId: c1.task.boundSessionId,
    }, signal);
    assert.equal(inspected4.items.length, 0);

    // Unbound legacy queue item pauses automatically with config_required
    await ledger.personal.request(env.session, { action: "enqueue", hostId: HOST_1, sessionId: "sess_legacy", id: sha256("leg_1"), text: "旧队项" });
    assert.equal(ledger.personal.pauseLegacyUnbound(env.session, HOST_1, "sess_legacy"), 1);
    const legacyInspected = await env.service.rpc(env.session, "bot/dispatch/personal/inspect", {
      schemaVersion: 1, threadId: THREAD, hostId: HOST_1, sessionId: "sess_legacy",
    }, signal);
    assert.equal(legacyInspected.paused, true);
    assert.equal(legacyInspected.items[0].legacyUnbound, true);
    assert.equal(legacyInspected.items[0].reasonCode, "config_required");
  } finally {
    env.cleanup();
  }
});

test("Round 2 regressions: terminal outcomes, monotonic guard, no changed->inspect loop, options pagination, pending coord, and dequeue source recheck", async () => {
  const clock = { now: 10_000 };
  const env = setup(clock);
  try {
    const signal = AbortSignal.timeout(5000);
    const ledger = env.getLedger();
    let changedEvents = 0;
    ledger.dispatchConfig.onTaskChanged = () => { changedEvents++; };

    // 1. Options pagination across > limit sessions (must return nextCursor and accept page-2 targetRef)
    const origRead = env.dsh.read;
    env.dsh.read = async (_s, req) => {
      if (req.action === "list_workspaces") {
        return { hostId: req.hostId, workspaces: [{ workspaceId: "ws_1", title: "Cetus" }] };
      }
      if (req.action === "list_sessions") {
        return {
          hostId: req.hostId,
          sessions: [
            { sessionId: "sess_1", title: "S1", workspaceId: "ws_1", status: "idle" },
            { sessionId: "sess_2", title: "S2", workspaceId: "ws_1", status: "idle" },
            { sessionId: "sess_3", title: "S3", workspaceId: "ws_1", status: "idle" },
          ],
          hasMore: false,
        };
      }
      return origRead(_s, req);
    };
    const orig = await env.service.rpc(env.session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_pg_o"), kind: "direct", text: "分页核对",
    }, signal);
    const p1 = await env.service.rpc(env.session, "bot/dispatch/options", {
      schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, parentOptionId: `${HOST_1}::ws_1`, limit: 2,
    }, signal);
    assert.equal(p1.items.length, 2);
    assert.ok(p1.nextCursor);
    const p2 = await env.service.rpc(env.session, "bot/dispatch/options", {
      schemaVersion: 1, threadId: THREAD, originRef: orig.originRef, parentOptionId: `${HOST_1}::ws_1`, limit: 2, cursor: p1.nextCursor,
    }, signal);
    assert.equal(p2.items.length, 2);
    assert.ok(p2.nextCursor);
    const p2Target = p2.items[0];
    const prepP2 = await env.service.rpc(env.session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_pg_p"), originRef: orig.originRef, originRevision: orig.originRevision,
      targetRef: p2Target.targetRef, optionsRevision: p2.revision,
    }, signal);
    assert.equal(prepP2.kind, "preview");

    // 2. Confirm -> inspect failed -> late succeeded/running must NOT overwrite failed; repeated inspect emits NO revision churn
    const cFail = await env.service.rpc(env.session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prepP2.preview.previewId, confirmId: prepP2.preview.confirmId,
      operationId: opId("r2_fail_c"), expectedRevision: prepP2.preview.revision, bindingDigest: prepP2.preview.bindingDigest,
      choice: prepP2.preview.choice, scope: "session", secondCheckConfirmed: true,
    }, signal);
    env.dsh.setInspectReply(() => ({
      delivery: "accepted", sessionId: cFail.task.boundSessionId, revision: 6,
      verification: "matched", executionEnded: true, turnOutcome: "failed", runId: "run_f", observedAt: 40_000,
      actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 4, eventKind: "assistant/message", choice: prepP2.preview.choice }],
    }));
    const insFail = await env.service.rpc(env.session, "bot/dispatch/inspect", {
      schemaVersion: 1, threadId: THREAD, dispatchId: cFail.dispatchId, attemptId: cFail.attemptId,
    }, signal);
    assert.equal(insFail.task.result, "failed");
    assert.equal(insFail.task.verification, "matched");
    const revAfterFail = insFail.task.revision;
    const eventsAfterFail = changedEvents;

    // Repeated identical inspect does NOT bump revision or emit changed
    const insFailRepeat = await env.service.rpc(env.session, "bot/dispatch/inspect", {
      schemaVersion: 1, threadId: THREAD, dispatchId: cFail.dispatchId, attemptId: cFail.attemptId,
    }, signal);
    assert.equal(insFailRepeat.task.revision, revAfterFail);
    assert.equal(changedEvents, eventsAfterFail);

    // Late "completed" reply CANNOT overwrite terminal "failed"
    env.dsh.setInspectReply(() => ({
      delivery: "accepted", sessionId: cFail.task.boundSessionId, revision: 7,
      verification: "matched", executionEnded: true, turnOutcome: "completed", runId: "run_f", observedAt: 41_000,
      actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 4, eventKind: "assistant/message", choice: prepP2.preview.choice }],
    }));
    const insLate = await env.service.rpc(env.session, "bot/dispatch/inspect", {
      schemaVersion: 1, threadId: THREAD, dispatchId: cFail.dispatchId, attemptId: cFail.attemptId,
    }, signal);
    assert.equal(insLate.task.result, "failed");

    // 3. Cancelled outcome stays cancelled (never succeeded)
    const origCan = await env.service.rpc(env.session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_can_o"), kind: "direct", text: "取消核对",
    }, signal);
    const tgtsCan = await env.service.rpc(env.session, "bot/dispatch/options", {
      schemaVersion: 1, threadId: THREAD, originRef: origCan.originRef, parentOptionId: `${HOST_1}::ws_1`,
    }, signal);
    const ordCan = tgtsCan.items.find(i => i.kind === "target" && i.route === "ordinary" && i.mode === "create");
    const prepCan = await env.service.rpc(env.session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_can_p"), originRef: origCan.originRef, originRevision: origCan.originRevision,
      targetRef: ordCan.targetRef, optionsRevision: tgtsCan.revision,
    }, signal);
    const cCan = await env.service.rpc(env.session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prepCan.preview.previewId, confirmId: prepCan.preview.confirmId,
      operationId: opId("r2_can_c"), expectedRevision: prepCan.preview.revision, bindingDigest: prepCan.preview.bindingDigest,
      choice: prepCan.preview.choice, scope: "session", secondCheckConfirmed: true,
    }, signal);
    env.dsh.setInspectReply(() => ({
      delivery: "accepted", sessionId: cCan.task.boundSessionId, revision: 8,
      verification: "matched", executionEnded: true, turnOutcome: "cancelled", runId: "run_c", observedAt: 42_000,
      actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 4, eventKind: "assistant/message", choice: prepCan.preview.choice }],
    }));
    const insCan = await env.service.rpc(env.session, "bot/dispatch/inspect", {
      schemaVersion: 1, threadId: THREAD, dispatchId: cCan.dispatchId, attemptId: cCan.attemptId,
    }, signal);
    assert.equal(insCan.task.result, "cancelled");

    // 4. Missing turnOutcome on executionEnded stays turn_end (never succeeded)
    env.dsh.setInspectReply(args => ({
      delivery: "accepted", sessionId: args.sessionId, revision: 9,
      verification: "matched", executionEnded: true, runId: "run_unknown", observedAt: 43_000,
      actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 4, eventKind: "assistant/message", choice: prepUnk.preview.choice }],
    }));
    const origUnk = await env.service.rpc(env.session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_unk_o"), kind: "direct", text: "缺终态核对",
    }, signal);
    const tgtsUnk = await env.service.rpc(env.session, "bot/dispatch/options", {
      schemaVersion: 1, threadId: THREAD, originRef: origUnk.originRef, parentOptionId: `${HOST_1}::ws_1`,
    }, signal);
    const ordUnk = tgtsUnk.items.find(i => i.kind === "target" && i.route === "ordinary" && i.mode === "create");
    const prepUnk = await env.service.rpc(env.session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_unk_p"), originRef: origUnk.originRef, originRevision: origUnk.originRevision,
      targetRef: ordUnk.targetRef, optionsRevision: tgtsUnk.revision,
    }, signal);
    const cUnk = await env.service.rpc(env.session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prepUnk.preview.previewId, confirmId: prepUnk.preview.confirmId,
      operationId: opId("r2_unk_c"), expectedRevision: prepUnk.preview.revision, bindingDigest: prepUnk.preview.bindingDigest,
      choice: prepUnk.preview.choice, scope: "session", secondCheckConfirmed: true,
    }, signal);
    const insUnk = await env.service.rpc(env.session, "bot/dispatch/inspect", {
      schemaVersion: 1, threadId: THREAD, dispatchId: cUnk.dispatchId, attemptId: cUnk.attemptId,
    }, signal);
    assert.equal(insUnk.task.result, "turn_end");

    // 5. Personal create uses post-create boundConfigRevision (NOT pre-create default configRevision)
    const origPq = await env.service.rpc(env.session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_pq_o"), kind: "direct", text: "新建个人会话基准",
    }, signal);
    const tgtsPq = await env.service.rpc(env.session, "bot/dispatch/options", {
      schemaVersion: 1, threadId: THREAD, originRef: origPq.originRef, parentOptionId: `${HOST_1}::ws_1`,
    }, signal);
    const pqCreate = tgtsPq.items.find(i => i.kind === "target" && i.route === "personal" && i.mode === "create");
    const prepPq = await env.service.rpc(env.session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_pq_p"), originRef: origPq.originRef, originRevision: origPq.originRevision,
      targetRef: pqCreate.targetRef, optionsRevision: tgtsPq.revision,
    }, signal);
    const boundRev = "c".repeat(64); // Matches fake configOpen's boundConfigRevision
    env.dsh.configCatalog = async (_s, args) => ({
      catalog: {
        catalogRevision: "a".repeat(64),
        configRevision: args.target.mode === "create" ? "b".repeat(64) : boundRev,
        models: [
          { provider: "openai", model: "gpt-5", name: "GPT-5", efforts: ["low", "medium", "high"], defaultEffort: "medium", effortSupport: "selectable" },
        ],
        selected: args.target.mode === "continue"
          ? { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "medium" }
          : { provider: "openai", model: "gpt-5", effortMode: "default", effectiveDefault: "medium" },
        origin: args.target.mode === "continue" ? "session" : "host_default",
        partial: false,
        busy: false,
        expiresAt: 1_000_000,
      },
      policyRevision: 1,
      grantEpoch: 1,
      switchRevision: 1,
    });
    const sendBefore = env.dsh.calls.send;
    const cPq = await env.service.rpc(env.session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prepPq.preview.previewId, confirmId: prepPq.preview.confirmId,
      operationId: opId("r2_pq_c"), expectedRevision: prepPq.preview.revision, bindingDigest: prepPq.preview.bindingDigest,
      choice: prepPq.preview.choice, scope: "session", secondCheckConfirmed: true,
    }, signal);
    assert.equal(cPq.task.delivery, "queued");
    clock.now = 11_000;
    await ledger.personal.tick();
    assert.equal(env.dsh.calls.send, sendBefore + 1);

    // 6. Real drift AFTER personal create MUST still pause with config_drifted (zero sends!)
    const origPq2 = await env.service.rpc(env.session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_pq2_o"), kind: "direct", text: "漂移后必须暂停",
    }, signal);
    const tgtsPq2 = await env.service.rpc(env.session, "bot/dispatch/options", {
      schemaVersion: 1, threadId: THREAD, originRef: origPq2.originRef, parentOptionId: `${HOST_1}::ws_1`,
    }, signal);
    const pqCreate2 = tgtsPq2.items.find(i => i.kind === "target" && i.route === "personal" && i.mode === "create");
    const prepPq2 = await env.service.rpc(env.session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("r2_pq2_p"), originRef: origPq2.originRef, originRevision: origPq2.originRevision,
      targetRef: pqCreate2.targetRef, optionsRevision: tgtsPq2.revision,
    }, signal);
    const cPq2 = await env.service.rpc(env.session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: prepPq2.preview.previewId, confirmId: prepPq2.preview.confirmId,
      operationId: opId("r2_pq2_c"), expectedRevision: prepPq2.preview.revision, bindingDigest: prepPq2.preview.bindingDigest,
      choice: prepPq2.preview.choice, scope: "session", secondCheckConfirmed: true,
    }, signal);
    env.dsh.configCatalog = async (_s, args) => ({
      catalog: {
        catalogRevision: "a".repeat(64),
        configRevision: args.target.mode === "create" ? "b".repeat(64) : "f".repeat(64),
        models: [
          { provider: "openai", model: "gpt-5", name: "GPT-5", efforts: ["low", "medium", "high"], defaultEffort: "medium", effortSupport: "selectable" },
        ],
        selected: { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "medium" },
        origin: "session",
        partial: false,
        busy: false,
        expiresAt: 1_000_000,
      },
      policyRevision: 1,
      grantEpoch: 1,
      switchRevision: 1,
    });
    const sendBeforeDrift = env.dsh.calls.send;
    clock.now = 12_500;
    await ledger.personal.tick();
    const qDrift = await env.service.rpc(env.session, "bot/dispatch/personal/inspect", {
      schemaVersion: 1, threadId: THREAD, hostId: HOST_1, sessionId: cPq2.task.boundSessionId,
    }, signal);
    assert.equal(qDrift.paused, true);
    assert.equal(qDrift.items[0].reasonCode, "config_drifted");
    assert.equal(env.dsh.calls.send, sendBeforeDrift);
  } finally {
    env.cleanup();
  }
});

test("Round 2 Issue 4 & 5: CoordLedger pending dispatch wired into confirm/dismiss, plan cancel blocked when occupied, and dequeue re-verifies authentic user source", async () => {
  const clock = { now: 10_000 };
  const dir = mkdtempSync(join(tmpdir(), "cetus-dc-r2-"));
  const dbPath = join(dir, "ledger.sqlite");
  const ledger = new BotLedger(dbPath, { now: () => clock.now });
  const dsh = makeFakeDsh();
  ledger.personal.attach(dsh);
  try {
    const signal = AbortSignal.timeout(5000);
    const spaceId = "space_11111111111111111111111111111111";
    const coordScope = { nodeId: NODE_A, botId: BOT_A, accountId: ACC_A, spaceId, threadId: THREAD };
    const auth = { hostId: HOST_1, grantEpoch: 1, switchRevision: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1 };
    const plan = ledger.coord.createPlan([
      {
        source: { ...coordScope, route: "ordinary", requestId: "req_plan_1", sourceMessageId: "user:turn_p1", auth },
        fact: { revision: 0, kind: "progress", delivery: "prepared", summary: "计划待确认", at: 10_000 },
        label: "步骤一",
      },
    ]);
    // Simulate active pending_dispatch row via CoordLedger.detach (requires turn row in turn_intents)
    ledger.beginTurnIntent({
      botId: BOT_A, accountId: ACC_A, requestId: "req_det_1", turnId: "turn_det_1",
      threadId: THREAD, argsDigest: sha256("det"), now: 10_000,
    });
    const pendingAction = {
      confirmId: "cfm_det_001",
      turnId: "turn_det_1",
      toolCallId: "tc_1",
      requestId: "req_det_1",
      threadId: THREAD,
      sourceMessageId: "user:turn_det_1",
      argsDigest: sha256("args_det"),
      text: "  执行待办\n保留换行  ",
      authorization: sha256("auth"),
      createdAt: 10_000,
      expiresAt: 600_000,
      settlement: { status: "completed", model: "m1" },
      catalog: { hostId: HOST_1, revision: 1, targets: [] },
      target: { hostId: HOST_1, workspaceId: "ws_1" },
      request: { action: "create_and_send", hostId: HOST_1, workspaceId: "ws_1", instruction: "  执行待办\n保留换行  " },
      preview: { title: "新建派发", summary: "Mac · Cetus", hostId: HOST_1, hostName: "Mac Mini", workspaceName: "Cetus", action: "create_and_send", instruction: "  执行待办\n保留换行  " },
    };
    ledger.coord.detach(coordScope, auth, pendingAction, () => {});
    const pendingInfo = ledger.coord.getPendingDispatchForConfig({ nodeId: NODE_A, botId: BOT_A, accountId: ACC_A, threadId: THREAD }, "cfm_det_001", 10_000);
    assert.ok(pendingInfo);
    assert.deepEqual(pendingInfo.auth, { ...auth, workspaceId: "ws_1" });
    assert.equal(pendingInfo.instruction, "  执行待办\n保留换行  ");

    const userMsgState = new Map([
      ["user:turn_u1", { text: "  本人原文\n两行  ", hasAttachments: false, isQuoteEnvelope: false, sourceKind: "user", revision: 10_000 }],
    ]);
    const policy = { policyRevision: 1, expiresAt: 5_000_000 };
    const service = new DispatchConfigService({
      ledger,
      dsh,
      admission: { checkRuntimeAccess: () => ({ allowed: true, policy }), getBotConfig: () => ({ ownerAccountId: ACC_A }) },
      now: () => clock.now,
      readUserMessage: (_s, turnId, msgId) => (msgId === `user:${turnId}` ? userMsgState.get(msgId) ?? null : null),
      readPendingDispatch: (sess, threadId, confirmId) =>
        ledger.coord.getPendingDispatchForConfig({ nodeId: sess.nodeId, botId: sess.botId, accountId: sess.accountId, threadId }, confirmId, clock.now),
      settlePendingDispatch: (confirmId, outcome, now) => ledger.coord.settlePendingDispatchForConfig(confirmId, outcome, now),
      accountDispatchConfigEnabled: acc => acc === ACC_A,
    });
    const session = makeSession();

    // Pending dispatch flows through origin(pending) -> prepare -> confirm and settles pending_dispatch!
    const rpc = (name,args) => service.rpc(session,`bot/dispatch/${name}`,{schemaVersion:1,threadId:THREAD,...args},signal);
    const denied = (name, args) => assert.rejects(rpc(name, args), { code: "permission/denied" });
    const pOrig = await service.rpc(session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("pend_o"), kind: "pending", confirmId: "cfm_det_001",
    }, signal);
    // An origin and even a previously issued target on another host cannot renew the original grant.
    const chooseOther = async key => {
      const options = await rpc("options", { ...key, parentOptionId: `${HOST_2}::ws_1` });
      const target = options.items.find(item => item.route === "ordinary" && item.mode === "create");
      return { targetRef: target.targetRef, optionsRevision: options.revision };
    };
    const origin = { originRef: pOrig.originRef, originRevision: pOrig.originRevision };
    const other = await chooseOther({ originRef: pOrig.originRef });
    const host = dsh.authorizedHosts()[0];
    const unchanged = { ...dsh.calls };
    for (const field of ["account", "node", "botGrant", "grant", "switch", "visibility"]) {
      if (field === "grant") host.grantEpoch++;
      else if (field === "switch") dsh.setSwitchRev(2);
      else if (field === "visibility") dsh.setHost1Revoked(true);
      else session.authEpoch[field]++;
      await denied("origin", { operationId: opId(`denied_o_${field}`), kind: "pending", confirmId: pendingInfo.confirmId });
      await denied("prepare", { ...origin, operationId: opId(`denied_p_${field}`) });
      await denied("prepare", { ...origin, ...other, operationId: opId(`denied_new_${field}`) });
      assert.equal(ledger.dispatchConfig.getLatestPendingPreview(session, { threadId: THREAD }, clock.now), null);
      assert.deepEqual(ledger.dispatchConfig.listTasksForTopic(session, { threadId: THREAD }, 5), []);
      assert.deepEqual(ledger.coord.getPendingDispatchForConfig(coordScope, pendingInfo.confirmId, clock.now), pendingInfo);
      assert.deepEqual(dsh.calls, unchanged);
      if (field === "grant") host.grantEpoch--;
      else if (field === "switch") dsh.setSwitchRev(1);
      else if (field === "visibility") dsh.setHost1Revoked(false);
      else session.authEpoch[field]--;
    }
    const pPrep = await service.rpc(session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("pend_p"), originRef: pOrig.originRef, originRevision: pOrig.originRevision,
    }, signal);
    assert.equal(pPrep.kind, "preview");
    assert.ok(pPrep.preview.confirmId.startsWith("cfm_"));
    assert.notEqual(pPrep.preview.confirmId, "cfm_det_001");
    assert.equal(pPrep.preview.instruction, "  执行待办\n保留换行  ");
    assert.doesNotMatch(JSON.stringify([pOrig, pPrep]), /accountEpoch|nodeEpoch|botGrantEpoch|grantEpoch|loginSessionId/);
    const route = await chooseOther({ previewId: pPrep.preview.previewId });
    const revised = await rpc("revise", { previewId: pPrep.preview.previewId, expectedRevision: pPrep.preview.revision,
      operationId: opId("pend_other"), ...route });
    assert.equal(revised.preview.target.hostId, HOST_2);
    const { previewId, revision: expectedRevision, pick, confirmId, bindingDigest, choice } = revised.preview;
    const sameCalls = { ...dsh.calls };
    dsh.setHost1Revoked(true);
    await denied("preview", { previewId });
    await denied("revise", { previewId, expectedRevision, pick, operationId: opId("pend_changed") });
    await denied("confirm", { previewId, expectedRevision, confirmId, bindingDigest, choice, scope: "session", operationId: opId("pend_lost") });
    assert.deepEqual(dsh.calls, sameCalls);
    assert.equal(dsh.calls.open + dsh.calls.send, 0);
    assert.deepEqual(ledger.dispatchConfig.getPreview(session, previewId).preview, revised.preview);
    assert.deepEqual(ledger.coord.getPendingDispatchForConfig(coordScope, pendingInfo.confirmId, clock.now), pendingInfo);
    dsh.setHost1Revoked(false);
    const pConf = await service.rpc(session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId, confirmId, operationId: opId("pend_c"), expectedRevision, bindingDigest, choice, scope: "session",
    }, signal);
    assert.equal(pConf.task.delivery, "accepted");
    assert.deepEqual([dsh.calls.open, dsh.calls.send], [1, 1]);
    assert.notEqual(pendingInfo.source.requestId,pConf.task.sendRequestId);
    const promoted = ledger.coord.following(session).find(i => i.configAttempt === pConf.attemptId);
    assert.equal(promoted.requestId,pConf.task.sendRequestId);
    // Once settled, pending_dispatch is no longer readable as pending
    assert.equal(ledger.coord.getPendingDispatchForConfig({ nodeId: NODE_A, botId: BOT_A, accountId: ACC_A, threadId: THREAD }, "cfm_det_001", 10_000), null);

    // A converted pending card has two numbers. Even on loss only the one sent to the Bridge may be inspected.
    const lostCard = { ...pendingAction, confirmId: "cfm_det_002", turnId: "turn_det_2", requestId: "req_det_2", sourceMessageId: "user:turn_det_2" };
    ledger.coord.detach(coordScope,auth,lostCard,()=>{});
    const reserved = ledger.coord.getPendingDispatchForConfig(coordScope,lostCard.confirmId,clock.now).source.requestId;
    const lostOrigin = await rpc("origin",{kind:"pending",confirmId:lostCard.confirmId,operationId:opId("lost_o")});
    const {preview: lostPreview} = await rpc("prepare",{originRef:lostOrigin.originRef,originRevision:lostOrigin.originRevision,operationId:opId("lost_p")});
    let actual;
    const inspected = [];
    dsh.onSend(({bound})=>{ actual=bound.sendRequestId; throw new BotError("dsh/result-unknown"); });
    const lost = await rpc("confirm",{previewId:lostPreview.previewId,confirmId:lostPreview.confirmId,operationId:opId("lost_c"),
      expectedRevision:lostPreview.revision,bindingDigest:lostPreview.bindingDigest,choice:lostPreview.choice,scope:"session"});
    assert.equal(lost.task.delivery,"unknown");
    assert.notEqual(actual,reserved);
    assert.equal(ledger.coord.unsettled(coordScope),undefined);
    assert.equal(ledger.dispatchConfig.unsettled(session,{threadId:THREAD}).sendRequestId,actual);
    dsh.setInspectReply(args=>{ inspected.push(args.sendRequestId); return { delivery:"accepted",sessionId:args.sessionId,revision:4,verification:"pending",observedAt:clock.now,sessionBusy:true }; });
    const before = [dsh.calls.open,dsh.calls.send];
    const status = await service.verifyDelivery(session,{threadId:THREAD},lost.dispatchId,lost.attemptId,signal);
    assert.match(status,/已受理.*执行中/);
    assert.deepEqual(inspected,[actual]);
    const recovered = ledger.dispatchConfig.unsettledForTopic(session,{threadId:THREAD},undefined,true);
    assert.deepEqual(recovered.map(i=>i.sendRequestId),[actual]);
    const follow = await service.verifyDelivery(session,{threadId:THREAD},lost.dispatchId,lost.attemptId,signal);
    assert.match(follow,/已受理.*执行中/);
    assert.ok(inspected.every(id=>id===actual));
    assert.deepEqual([dsh.calls.open,dsh.calls.send],before);
    dsh.onSend(undefined);
    dsh.setInspectReply(undefined);

    // Plan cancel refuses when dispatch_occupancy is held for plan item
    const planItemId = plan.itemIds[0];
    const planView = { ...coordScope, visible: () => true };
    const planBefore = ledger.coord.plan(planView, plan.goalId, 10_000);
    const planRow = planBefore.items.find(i => i.itemId === planItemId);
    ledger.coord.hasDispatchOccupancy = id => id === planItemId;
    const cancelRes = ledger.coord.cancelPlanItem(planView, plan.goalId, planItemId, "op_cancel_occ", planRow.revision, 10_000);
    assert.equal(cancelRes.state, "unknown");

    // Dequeue re-verification pauses personal queue when persisted user message is recalled/missing
    const uOrig = await service.rpc(session, "bot/dispatch/origin", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("u_o"), kind: "message", turnId: "turn_u1", userMessageId: "user:turn_u1",
    }, signal);
    const uTgts = await service.rpc(session, "bot/dispatch/options", {
      schemaVersion: 1, threadId: THREAD, originRef: uOrig.originRef, parentOptionId: `${HOST_1}::ws_1`,
    }, signal);
    const pqCont = uTgts.items.find(i => i.kind === "target" && i.route === "personal" && i.mode === "continue");
    const uPrep = await service.rpc(session, "bot/dispatch/prepare", {
      schemaVersion: 1, threadId: THREAD, operationId: opId("u_p"), originRef: uOrig.originRef, originRevision: uOrig.originRevision,
      targetRef: pqCont.targetRef, optionsRevision: uTgts.revision,
    }, signal);
    const uConf = await service.rpc(session, "bot/dispatch/confirm", {
      schemaVersion: 1, threadId: THREAD, previewId: uPrep.preview.previewId, confirmId: uPrep.preview.confirmId,
      operationId: opId("u_c"), expectedRevision: uPrep.preview.revision, bindingDigest: uPrep.preview.bindingDigest,
      choice: uPrep.preview.choice, scope: "session", secondCheckConfirmed: true,
    }, signal);
    assert.equal(uConf.task.delivery, "queued");
    // Recall the persisted user message before queue head runs
    userMsgState.delete("user:turn_u1");
    const sendBeforeRecall = dsh.calls.send;
    clock.now = 11_000;
    await ledger.personal.tick();
    const afterRecall = await service.rpc(session, "bot/dispatch/personal/inspect", {
      schemaVersion: 1, threadId: THREAD, hostId: HOST_1, sessionId: uConf.task.boundSessionId,
    }, signal);
    assert.equal(afterRecall.paused, true);
    assert.equal(afterRecall.items[0].reasonCode, "source_invalid");
    assert.equal(dsh.calls.send, sendBeforeRecall);
  } finally {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
