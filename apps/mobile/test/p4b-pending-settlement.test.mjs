/**
 * Cetus P4-B comprehensive test suite:
 * - Exact supplementary text preservation & strict question answer validation (P0-04)
 * - Unique pending settlement state machine in PlatformBusinessStore (no fake success, double-tap block,
 *   desktop-first external settlement, conflict/expired/unknown/vanished honest reconciliation, no free-text fallback)
 * - Cross-host pending hint correlation (`correlateTaskPendingHint`) & old-host degradation
 * - Dual-path zero-content notification deduplication & cancellation (`PendingNotificationDeduplicator`)
 * - Capability gating (`BOT_CAP_TASK_INTERACTIONS` / `supportsBotTaskInteractions`)
 * - UI wiring (`QuestionRequestCard`, `SessionPendingCard`, `BotTaskCenterModal` pending hints section)
 */
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";

import {
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_TASK_INTERACTIONS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_VIEW,
  CAP_PLATFORM_SESSION_ACCESS,
  CAP_PENDING_INTERACTION_KEY,
  isPushEventId,
  parsePlatformCanonicalWire,
  pendingInteractionNotificationKey,
  platformBindingIdFromDigest,
  platformBindingIdInput,
  platformCanonicalJson,
  platformSigningBytes,
  pushEventIdentityBytes,
} from "@dsh-mobile/protocol";
import { BOT_CLIENT_CAPS, supportsBotTaskInteractions } from "../src/transport/bot-connection.ts";
import { buildQuestionAnswers, isQuestionDraftAnswerable, validateQuestionAnswers } from "../src/store/logic.ts";
import { parsePending } from "../src/store/platform-business/parsers.ts";
import { pendingKey, PlatformBusinessStore } from "../src/store/platform-business.ts";
import { PendingOperations } from "../src/store/pending-operations.ts";
import { connectExclusive, connectShared, fixture, pendingStorage } from "./platform-business-harness.mjs";
import { openBotDshReceipt } from "../src/store/bot-dsh-view.ts";
import { PlatformBusinessRpcError } from "../src/protocol/platform-client.ts";
import { failureLabel } from "../src/screens/platform-chat/helpers.ts";
import {
  correlateTaskPendingHint,
  PendingNotificationDeduplicator,
} from "../src/store/pending-correlation.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";

import { AuthorityStore } from "../../../packages/dsh-mobile-bridge/src/platform-authority.ts";
import { PlatformHandshakeSession } from "../../../packages/dsh-mobile-bridge/src/platform-handshake.ts";
import { PlatformTrustStore } from "../../../packages/dsh-mobile-bridge/src/platform-trust.ts";
import { sha256Hex, verifyEd25519 } from "../../../packages/dsh-mobile-bridge/src/platform-http.ts";
import { trustBundleFor } from "../../../packages/dsh-mobile-bridge/test/trust-fixture.mjs";

const ORIGIN = "https://gateway.p4b.example.com";
const SOCKET_URL = "wss://gateway.p4b.ts.net/mobile/v3";
const PLATFORM = "plat_p4b";
const HOST_MAC = `h_${"a".repeat(32)}`;
const HOST_WIN = `h_${"b".repeat(32)}`;
const SPACE_ID = `space_${"c".repeat(32)}`;
const DAY = 24 * 3600 * 1000;
const DIGEST = "a".repeat(64);
const ok = (value) => ({ ok: true, value });
const rpcErr = (code) => ({ ok: false, error: { code } });
const HISTORY = { records: [], hasMore: false };
const id = (prefix) => `${prefix}${randomBytes(16).toString("base64url")}`;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest();

function keypair() {
  const pair = generateKeyPairSync("ed25519");
  const raw = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  return { pair, raw, b64: raw.toString("base64url"), fingerprint: sha256Hex(raw) };
}

function signEnvelope(unsigned, privateKey) {
  return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), privateKey).toString("base64url") };
}

function makeFixture(hostId = HOST_MAC, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "p4b-mobile-"));
  const platform = keypair();
  const host = keypair();
  const device = keypair();
  let now = options.now ?? Date.now();
  const accountId = id("acc_");
  const registrationId = id("reg_");
  const deviceId = `d_${"2".repeat(32)}`;
  const leaseId = id("lease_");
  const loginSessionId = id("ls_");
  const bindingId = platformBindingIdFromDigest(
    sha256(platformBindingIdInput({
      platformId: PLATFORM,
      platformOrigin: ORIGIN,
      accountId,
      hostId,
      registrationId,
      deviceId,
      deviceKeyFingerprint: device.fingerprint,
    })).toString("hex"),
  );
  const authEpoch = { account: 1, host: 1, registration: 1, membership: 1, grant: 1 };
  const policy = {
    schemaVersion: 1,
    hostId,
    policyRevision: 5,
    mode: "shared",
    hostEpoch: 1,
    hostStatus: "enabled",
    hostApproval: "approved",
    exclusiveOwnerAccountId: null,
    issuedAt: now - 1000,
    expiresAt: now + 12 * 3600 * 1000,
    members: [{ accountId, status: "enabled", membershipEpoch: 1 }],
    phoneGrants: [{ accountId, hostId, registrationId, deviceId, status: "enabled", grantEpoch: 1 }],
    subjectEpochs: [{
      accountId,
      hostId,
      registrationId,
      deviceId,
      authEpoch,
      accountStatus: "active",
      registrationStatus: "enabled",
      registrationApproval: "approved",
    }],
    revokedLoginSessions: [],
  };
  const leasePayload = {
    schemaVersion: 1,
    accountId,
    hostId,
    registrationId,
    deviceId,
    leaseId,
    loginSessionId,
    deviceKeyFingerprint: device.fingerprint,
    authEpoch,
    policyRevision: 5,
    issuedAt: now,
    expiresAt: now + DAY,
    loginAbsoluteExpiresAt: now + 2 * DAY,
  };
  const leaseEnvelope = signEnvelope({
    schemaVersion: 1,
    purpose: "business-lease",
    issuer: PLATFORM,
    audience: { kind: "host", hostId },
    kid: platform.fingerprint,
    payload: leasePayload,
  }, platform.pair.privateKey);

  const trust = new PlatformTrustStore({ filePath: join(dir, "trust.json"), origin: ORIGIN, platformId: PLATFORM });
  trust.load();
  assert.equal(trust.bootstrap(trustBundleFor(PLATFORM, platform.b64), verifyEd25519).ok, true);
  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId });
  authority.load({ freshOk: true });
  authority.mutate((draft) => {
    draft.policy = policy;
    draft.policyRevision = policy.policyRevision;
  });
  const binding = {
    bindingId,
    deviceId,
    devicePublicKey: device.b64,
    deviceKeyFingerprint: device.fingerprint,
    certificateExpiresAt: now + 2 * DAY,
    accountId,
    registrationId,
  };
  const newHandshake = () => new PlatformHandshakeSession({
    hostId,
    hostSigner: {
      fingerprint: host.fingerprint,
      publicKey: host.b64,
      sign: (m) => new Uint8Array(sign(null, m, host.pair.privateKey)),
    },
    trust,
    authority,
    sharedVerified: () => true,
    resolveBinding: (a) => (a === bindingId ? binding : undefined),
    time: () => ({ now, lastTrustedNow: now - 1000, trusted: true }),
    verify: verifyEd25519,
    origin: ORIGIN,
    now: () => now,
  });
  const pinBytes = randomBytes(32);
  const verifiedBinding = {
    platformId: PLATFORM,
    platformOrigin: ORIGIN,
    accountId,
    hostId,
    registrationId,
    deviceId,
    deviceKeyFingerprint: device.fingerprint,
    bindingId,
    socketUrl: SOCKET_URL,
    tlsSpkiSha256B64: pinBytes.toString("base64"),
    hostPublicKey: host.b64,
    hostKeyFingerprint: host.fingerprint,
    expiresAt: now + 2 * DAY,
  };
  return {
    hostId,
    newHandshake,
    trust,
    leaseEnvelope,
    leasePayload,
    verifiedBinding,
    accountId,
    registrationId,
    deviceId,
    deviceFingerprint: device.fingerprint,
    devicePublicKey: device.b64,
    loginSessionId,
    devicePair: device.pair,
    getNow: () => now,
    setNow: (next) => { now = next; },
  };
}

async function connectStore(t, f, { rpc, onPendingReminderClosed } = {}) {
  let scope = null;
  const generation = { bootId: "boot-p4b", connectionGeneration: 0, taskGeneration: 0 };
  const account = {
    getSession: () => ({
      accountId: f.accountId,
      deviceId: f.deviceId,
      deviceKeyFingerprint: f.deviceFingerprint,
      loginSessionId: f.loginSessionId,
    }),
    getAuthorizedSession: () => account.getSession(),
    getScope: () => scope,
    getDeviceId: () => f.deviceId,
    getDeviceKeyFingerprint: () => f.deviceFingerprint,
    currentGeneration: () => generation,
    getTrust: () => ({ keyset: f.trust.keyset }),
    getEffectiveKeyset: () => f.trust.keyset,
    sampleTrustedTime: () => ({ now: f.getNow(), lastTrustedNow: f.getNow() - 1000, trusted: true }),
    ensureBusinessTime: async () => ({ ok: true, value: "reused" }),
    recordConnectionDiagnostic: () => {},
    getBusinessBinding: async () => ({ ok: true, value: f.verifiedBinding }),
    prepareBusinessConnect: async () => ({ ok: true, value: {
      binding: f.verifiedBinding, activation: { signedLease: f.leaseEnvelope, lease: f.leasePayload }, presence: null,
    } }),
    acceptScope: async (next) => {
      scope = next;
      return { ok: true, value: undefined };
    },
  };
  const sockets = [];
  const transport = {
    kind: "android",
    async request() {
      throw new Error("unexpected HTTPS request");
    },
    openSocket(_url, _spki, handlers) {
      const handshake = f.newHandshake();
      const state = { closed: false, sent: [], push: (frame) => handlers.onText(JSON.stringify(frame)) };
      sockets.push(state);
      const socket = {
        send(text) {
          state.sent.push(text);
          const decoded = parsePlatformCanonicalWire(Buffer.from(text, "utf8"));
          assert.equal(decoded.ok, true, `noncanonical wire frame: ${text}`);
          const frame = decoded.value;
          queueMicrotask(async () => {
            if (state.closed) return;
            try {
              if (frame.t === "platform/offer") {
                const step = await handshake.offer(frame, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
                assert.equal(step.ok, true);
                if (!state.closed) handlers.onText(platformCanonicalJson(step.frame));
                return;
              }
              if (frame.t === "platform/hello") {
                const step = handshake.hello(frame);
                assert.equal(step.ok, true);
                if (!state.closed) handlers.onText(platformCanonicalJson(step.frame));
                return;
              }
              if (frame.t === "req") {
                const result = await rpc(frame);
                if (!state.closed) state.push({ t: "res", id: frame.id, ...result });
              }
            } catch (error) {
              handlers.onError(String(error));
            }
          });
        },
        close() {
          state.closed = true;
          handlers.onClose(1000, "closed");
        },
      };
      queueMicrotask(() => { if (!state.closed) handlers.onOpen?.(); });
      return socket;
    },
  };
  const store = new PlatformBusinessStore({
    account,
    pendingOperations: new PendingOperations(pendingStorage()),
    platformId: PLATFORM,
    platformOrigin: ORIGIN,
    transport,
    onPendingReminderClosed,
    crypto: {
      ensureIdentity: async () => ({ deviceId: f.deviceId, publicKeyB64url: f.devicePublicKey }),
      getIdentity: async () => ({ deviceId: f.deviceId, publicKeyB64url: f.devicePublicKey }),
      deleteIdentity: async () => {},
      signText: async (context) =>
        Buffer.from(sign(null, Buffer.from(context, "utf8"), f.devicePair.privateKey)).toString("base64url"),
      verifyText: async () => false,
      randomBytes: async (length) => new Uint8Array(randomBytes(length)),
    },
  });
  t.after(() => store.disconnect());
  const connected = await store.connect({ hostId: f.hostId, registrationId: f.registrationId });
  assert.deepEqual(connected, { ok: true });
  await store.loadCapabilities();
  await store.listSessions();
  return { store, socket: sockets[0] };
}

const approvalKey = (pendingId, sessionId = "S") => pendingKey({ kind: "approval", pendingId, sessionId });
const questionKey = (pendingId, sessionId = "S") => pendingKey({ kind: "question", pendingId, sessionId });

function makeApprovalItem(overrides = {}) {
  const now = overrides.createdAt ?? Date.now();
  return {
    kind: "approval",
    pendingId: "ap_1",
    interactionKey: "ik_ap_1",
    sessionId: "S",
    agentId: "agent_1",
    toolName: "bash",
    commandText: "pnpm test",
    createdAt: now,
    expiresAt: now + 300_000,
    answerable: true,
    ...overrides,
  };
}

function makeQuestionItem(overrides = {}) {
  const now = overrides.createdAt ?? Date.now();
  return {
    kind: "question",
    pendingId: "q_1",
    interactionKey: "ik_q_1",
    sessionId: "S",
    agentId: "agent_1",
    callId: "call_q_1",
    phase: "open",
    answerPath: "waterfall",
    questions: [
      {
        id: "q1",
        question: "选择部署环境",
        options: [{ label: "staging" }, { label: "canary" }],
        multiSelect: false,
        allowCustom: true,
      },
    ],
    createdAt: now,
    expiresAt: now + 300_000,
    answerable: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Capability negotiation: BOT_CAP_TASK_INTERACTIONS
// ---------------------------------------------------------------------------

test("BOT_CLIENT_CAPS advertises BOT_CAP_TASK_INTERACTIONS and supportsBotTaskInteractions enforces strict double-check", () => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_TASK_INTERACTIONS));

  const fullContext = {
    tasks: true,
    tasksView: true,
    taskInteractions: true,
    dshDispatch: true,
    managedSkillSpaceId: SPACE_ID,
    negotiatedCaps: [BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASK_INTERACTIONS, BOT_CAP_DSH_DISPATCH],
  };

  assert.equal(supportsBotTaskInteractions(fullContext), true);
  assert.equal(supportsBotTaskInteractions(null), false);
  assert.equal(supportsBotTaskInteractions(undefined), false);
  // Missing handshake marker even if capability echoed (older node guard)
  assert.equal(supportsBotTaskInteractions({ ...fullContext, taskInteractions: undefined }), false);
  // Missing negotiated capability
  assert.equal(supportsBotTaskInteractions({
    ...fullContext,
    negotiatedCaps: [BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_DSH_DISPATCH],
  }), false);
  // Missing tasksView prerequisite
  assert.equal(supportsBotTaskInteractions({ ...fullContext, tasksView: undefined }), false);
});

// ---------------------------------------------------------------------------
// 2. Exact supplementary text & strict question answer validation (P0-04)
// ---------------------------------------------------------------------------

test("buildQuestionAnswers preserves exact whitespace/code blocks when preserveWhitespace is true while keeping default trim", () => {
  const questions = [
    {
      id: "q1",
      question: "请提供补充配置",
      options: [{ label: "使用模板" }, { label: "自定义" }],
      multiSelect: false,
      allowCustom: true,
    },
    {
      id: "q2",
      question: "空白不应写入 custom",
      options: [{ label: "保留默认" }],
      multiSelect: false,
      allowCustom: true,
    },
  ];
  const rawCode = "  ```ts\n    const indent = '  exact  ';\n  ```  \n";
  const drafts = {
    q1: { selected: ["自定义"], custom: rawCode },
    q2: { selected: ["保留默认"], custom: "   \n\t  " },
  };

  // Default 2-arg behavior preserves trim() for backward compatibility.
  const trimmed = buildQuestionAnswers(questions, drafts);
  assert.deepEqual(trimmed, [
    { id: "q1", selected: ["自定义"], custom: rawCode.trim() },
    { id: "q2", selected: ["保留默认"] },
  ]);

  // preserveWhitespace: true keeps exact leading/trailing spaces, indentation, and newlines!
  const exact = buildQuestionAnswers(questions, drafts, { preserveWhitespace: true });
  assert.deepEqual(exact, [
    { id: "q1", selected: ["自定义"], custom: rawCode },
    { id: "q2", selected: ["保留默认"] },
  ]);
  assert.equal(exact[0].custom, rawCode);
});

test("validateQuestionAnswers enforces 1-to-1 IDs, valid option labels, single-select cap, and allowCustom rules", () => {
  const questions = [
    {
      id: "env",
      question: "选择环境",
      options: [{ label: "dev" }, { label: "staging" }],
      multiSelect: false,
      allowCustom: false,
    },
    {
      id: "scopes",
      question: "选择模块",
      options: [{ label: "api" }, { label: "ui" }, { label: "worker" }],
      multiSelect: true,
      allowCustom: true,
    },
    {
      id: "note",
      question: "补充说明",
    },
  ];

  // Valid answers including whitespace-preserved custom text and optionless question
  assert.deepEqual(
    validateQuestionAnswers(questions, [
      { id: "env", selected: ["staging"] },
      { id: "scopes", selected: ["api", "ui"], custom: "  keep indent\n  line 2  " },
      { id: "note", selected: [], custom: "  exact note  " },
    ]),
    { ok: true },
  );

  // Stale / fabricated option label rejected
  const staleOpt = validateQuestionAnswers(questions, [
    { id: "env", selected: ["prod"] },
    { id: "scopes", selected: ["api"] },
    { id: "note", selected: [], custom: "ok" },
  ]);
  assert.equal(staleOpt.ok, false);

  // Multi-select on single-select question rejected
  const multiOnSingle = validateQuestionAnswers(questions, [
    { id: "env", selected: ["dev", "staging"] },
    { id: "scopes", selected: ["api"] },
    { id: "note", selected: [], custom: "ok" },
  ]);
  assert.equal(multiOnSingle.ok, false);

  // Duplicate option label rejected
  const dupOpt = validateQuestionAnswers(questions, [
    { id: "env", selected: ["dev"] },
    { id: "scopes", selected: ["api", "api"] },
    { id: "note", selected: [], custom: "ok" },
  ]);
  assert.equal(dupOpt.ok, false);

  // Missing question ID rejected
  const missingId = validateQuestionAnswers(questions, [
    { id: "env", selected: ["dev"] },
    { id: "scopes", selected: ["api"] },
  ]);
  assert.equal(missingId.ok, false);

  // Extra / unknown question ID rejected
  const extraId = validateQuestionAnswers(questions, [
    { id: "env", selected: ["dev"] },
    { id: "scopes", selected: ["api"] },
    { id: "note", selected: [], custom: "ok" },
    { id: "ghost", selected: [] },
  ]);
  assert.equal(extraId.ok, false);

  // Duplicate question ID rejected
  const dupId = validateQuestionAnswers(questions, [
    { id: "env", selected: ["dev"] },
    { id: "env", selected: ["staging"] },
    { id: "scopes", selected: ["api"] },
  ]);
  assert.equal(dupId.ok, false);

  // Custom text disallowed when allowCustom === false
  const disallowedCustom = validateQuestionAnswers(questions, [
    { id: "env", selected: ["dev"], custom: "forbidden" },
    { id: "scopes", selected: ["api"] },
    { id: "note", selected: [], custom: "ok" },
  ]);
  assert.equal(disallowedCustom.ok, false);

  // Whitespace-only custom text rejected
  const blankCustom = validateQuestionAnswers(questions, [
    { id: "env", selected: ["dev"] },
    { id: "scopes", selected: ["api"] },
    { id: "note", selected: [], custom: "   \n  " },
  ]);
  assert.equal(blankCustom.ok, false);

  // Empty answer (no selection, no custom) rejected
  const emptyAns = validateQuestionAnswers(questions, [
    { id: "env", selected: ["dev"] },
    { id: "scopes", selected: [] },
    { id: "note", selected: [], custom: "ok" },
  ]);
  assert.equal(emptyAns.ok, false);
});

test("parsePending preserves valid interactionKey and rejects malformed non-string or blank interactionKey", () => {
  const validApproval = parsePending(makeApprovalItem({ interactionKey: "ik_ok_1" }));
  assert.equal(validApproval?.interactionKey, "ik_ok_1");

  const validQuestion = parsePending(makeQuestionItem({ interactionKey: "ik_q_ok" }));
  assert.equal(validQuestion?.interactionKey, "ik_q_ok");

  // Legacy host without interactionKey still accepted
  const legacyItem = makeApprovalItem();
  delete legacyItem.interactionKey;
  assert.equal(parsePending(legacyItem)?.interactionKey, undefined);

  // Malformed interactionKey values rejected -> null
  for (const badKey of ["", "   ", 123, null, {}, []]) {
    assert.equal(parsePending(makeApprovalItem({ interactionKey: badKey })), null);
    assert.equal(parsePending(makeQuestionItem({ interactionKey: badKey })), null);
  }
});

// ---------------------------------------------------------------------------
// 3. PlatformBusinessStore unique settlement state machine
// ---------------------------------------------------------------------------

test("respondPending: submitted & queued keep card non-answerable until interaction/closed(settled) arrives", async (t) => {
  const f = makeFixture(HOST_MAC);
  const closedReminders = [];
  let respondResult = { submitted: true, settleState: "submitted" };
  let liveList = [makeApprovalItem(), makeQuestionItem({ phase: "continued", answerPath: "answer" })];
  const rpcs = [];
  const { store, socket } = await connectStore(t, f, {
    onPendingReminderClosed: (hostId, reminderId, meta) => {
      closedReminders.push({ hostId, reminderId, meta });
    },
    rpc: ({ method, args }) => {
      rpcs.push({ method, args });
      switch (method) {
        case "host/info":
          return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval", "question"] });
        case "session/list":
          return ok({ items: [{ sessionId: "S" }] });
        case "session/history":
          return ok(HISTORY);
        case "pending/list":
          return ok({ revision: 1, items: liveList });
        case "approval/respond":
        case "question/respond":
          return ok(respondResult);
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });

  await store.openHistory("S");
  await store.refreshPending();
  assert.equal(store.getSnapshot().pending.length, 2);

  // 1) Approval returns settleState: "submitted" -> card stays visible, answerable: false, NOT settled!
  const apRes = await store.respondPending("S", "ap_1", { kind: "approval", value: "allowed-once" });
  assert.equal(apRes.settleState, "submitted");
  const apCard = store.getSnapshot().pending.find((row) => row.pendingId === "ap_1");
  assert.ok(apCard, "submitted approval must stay in pending list until confirmed settled");
  assert.equal(apCard.answerable, false);
  const apSettlement = store.getSnapshot().pendingSettlements[approvalKey("ap_1")];
  assert.equal(apSettlement.status, "submitted");
  assert.equal(apSettlement.interactionKey, "ik_ap_1");
  assert.match(apSettlement.detail, /等待电脑端结算确认/);

  // Refresh while host still lists it must preserve answerable: false overlay!
  await store.refreshPending();
  assert.equal(store.getSnapshot().pending.find((row) => row.pendingId === "ap_1")?.answerable, false);
  assert.equal(store.getSnapshot().pendingSettlements[approvalKey("ap_1")].status, "submitted");

  // Second tap on submitted card blocked locally with interaction/conflict (no 2nd RPC!)
  const rpcCountBeforeSecondTap = rpcs.filter((r) => r.method === "approval/respond").length;
  await assert.rejects(
    store.respondPending("S", "ap_1", { kind: "approval", value: "allowed-once" }),
    { code: "interaction/conflict" },
  );
  assert.equal(rpcs.filter((r) => r.method === "approval/respond").length, rpcCountBeforeSecondTap);

  // Now interaction/closed(settled) arrives -> card removed, status becomes settled, reminder closed!
  socket.push({
    t: "interaction/closed",
    kind: "approval",
    pendingId: "ap_1",
    interactionKey: "ik_ap_1",
    reason: "settled",
    at: f.getNow() + 50,
  });
  assert.equal(store.getSnapshot().pending.find((row) => row.pendingId === "ap_1"), undefined);
  assert.equal(store.getSnapshot().pendingSettlements[approvalKey("ap_1")].status, "settled");
  const expectedApReminderId = "pe_" + sha256(pushEventIdentityBytes(HOST_MAC, "approval/request", "S", "ap_1")).toString("hex");
  assert.equal(isPushEventId(expectedApReminderId), true);
  assert.deepEqual(closedReminders, [{
    hostId: HOST_MAC,
    reminderId: expectedApReminderId,
    meta: { interactionKey: "ik_ap_1", sessionId: "S", pendingId: "ap_1" },
  }]);

  // 2) Question returns settleState: "queued" -> card stays visible, answerable: false, status: "queued"
  respondResult = { submitted: true, settleState: "queued" };
  const exactCustom = "  keep leading\n  and trailing  ";
  const qRes = await store.respondPending("S", "q_1", {
    kind: "question",
    answers: [{ id: "q1", selected: ["canary"], custom: exactCustom }],
  });
  assert.equal(qRes.settleState, "queued");
  const qRpc = rpcs.find((r) => r.method === "question/respond");
  assert.equal(qRpc.args.answers[0].custom, exactCustom);
  assert.equal(store.getSnapshot().pending.find((row) => row.pendingId === "q_1")?.answerable, false);
  assert.equal(store.getSnapshot().pendingSettlements[questionKey("q_1")].status, "queued");

  // If queued item vanishes from pending/list WITHOUT interaction/closed -> closed-unconfirmed (NEVER settled!)
  liveList = [];
  await store.refreshPending();
  assert.equal(store.getSnapshot().pending.length, 0);
  const vanished = store.getSnapshot().pendingSettlements[questionKey("q_1")];
  assert.equal(vanished.status, "closed-unconfirmed");
  assert.match(vanished.detail, /状态待核实/);
});

test("respondPending: concurrent double-tap sends exactly 1 RPC and rejects 2nd with interaction/conflict", async (t) => {
  const f = makeFixture(HOST_MAC);
  let respondCalls = 0;
  let resolveRpc;
  const { store } = await connectStore(t, f, {
    rpc: ({ method }) => {
      switch (method) {
        case "host/info":
          return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval"] });
        case "session/list":
          return ok({ items: [{ sessionId: "S" }] });
        case "session/history":
          return ok(HISTORY);
        case "pending/list":
          return ok({ revision: 1, items: [makeApprovalItem()] });
        case "approval/respond":
          respondCalls += 1;
          return new Promise((resolve) => { resolveRpc = resolve; });
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });

  await store.openHistory("S");
  await store.refreshPending();

  const first = store.respondPending("S", "ap_1", { kind: "approval", value: "allowed-once" });
  const second = store.respondPending("S", "ap_1", { kind: "approval", value: "allowed-once" });

  await assert.rejects(second, { code: "interaction/conflict" });
  assert.equal(store.getSnapshot().pendingSettlements[approvalKey("ap_1")].status, "submitting");

  // Wait for first request to reach handler
  while (!resolveRpc) await new Promise((r) => setImmediate(r));
  resolveRpc(ok({ submitted: true, settleState: "settled" }));
  const res = await first;
  assert.equal(res.settleState, "settled");
  assert.equal(respondCalls, 1);
  assert.equal(store.getSnapshot().pending.length, 0);
  assert.equal(store.getSnapshot().pendingSettlements[approvalKey("ap_1")].status, "settled");
});

test("desktop-first interaction/closed(settled, external: true) settles honestly and blocks late phone tap", async (t) => {
  const f = makeFixture(HOST_MAC);
  const closedReminders = [];
  let respondCalls = 0;
  const { store, socket } = await connectStore(t, f, {
    onPendingReminderClosed: (hostId, reminderId, meta) => {
      closedReminders.push({ hostId, reminderId, meta });
    },
    rpc: ({ method }) => {
      switch (method) {
        case "host/info":
          return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval"] });
        case "session/list":
          return ok({ items: [{ sessionId: "S" }] });
        case "session/history":
          return ok(HISTORY);
        case "pending/list":
          return ok({ revision: 1, items: [makeApprovalItem()] });
        case "approval/respond":
          respondCalls += 1;
          return ok({ submitted: true, settleState: "settled" });
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });

  await store.openHistory("S");
  await store.refreshPending();

  socket.push({
    t: "interaction/closed",
    kind: "approval",
    pendingId: "ap_1",
    interactionKey: "ik_ap_1",
    reason: "settled",
    external: true,
    at: f.getNow() + 100,
  });

  assert.equal(store.getSnapshot().pending.length, 0);
  const settlement = store.getSnapshot().pendingSettlements[approvalKey("ap_1")];
  assert.equal(settlement.status, "external");
  assert.match(settlement.detail, /已在其他端/);
  const expectedReminderId = "pe_" + sha256(pushEventIdentityBytes(HOST_MAC, "approval/request", "S", "ap_1")).toString("hex");
  assert.deepEqual(closedReminders, [{
    hostId: HOST_MAC,
    reminderId: expectedReminderId,
    meta: { interactionKey: "ik_ap_1", sessionId: "S", pendingId: "ap_1" },
  }]);

  // Late phone tap is rejected without sending any RPC!
  await assert.rejects(
    store.respondPending("S", "ap_1", { kind: "approval", value: "allowed-once" }),
    { code: "interaction/conflict" },
  );
  assert.equal(respondCalls, 0);
});

test("respondPending handles conflict, expired, unavailable, operation/unknown, invalid answers, and expired local items without free-text fallback", async (t) => {
  const f = makeFixture(HOST_MAC);
  const methodsCalled = [];
  let listItems = [];
  let respondError = null;
  const { store } = await connectStore(t, f, {
    rpc: ({ method }) => {
      methodsCalled.push(method);
      switch (method) {
        case "host/info":
          return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval", "question", "session/send"] });
        case "session/list":
          return ok({ items: [{ sessionId: "S" }] });
        case "session/history":
          return ok(HISTORY);
        case "pending/list":
          return ok({ revision: 1, items: listItems });
        case "approval/respond":
        case "question/respond":
          return rpcErr(respondError);
        case "session/send":
          throw new Error("FORBIDDEN: pending answer must never fall back to session/send!");
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });

  await store.openHistory("S");

  // 1) Locally expired approval is refused BEFORE sending RPC
  listItems = [makeApprovalItem({ pendingId: "ap_exp_local", interactionKey: "ik_exp_local", expiresAt: f.getNow() - 1 })];
  await store.refreshPending();
  const callsBeforeExpired = methodsCalled.length;
  await assert.rejects(
    store.respondPending("S", "ap_exp_local", { kind: "approval", value: "allowed-once" }),
    { code: "interaction/expired" },
  );
  assert.equal(methodsCalled.length, callsBeforeExpired, "expired approval must NOT call RPC");
  assert.equal(store.getSnapshot().pendingSettlements[approvalKey("ap_exp_local")].status, "expired");

  // 2) Fabricated option label on question rejected BEFORE sending RPC
  listItems = [makeQuestionItem({ pendingId: "q_bad", interactionKey: "ik_q_bad" })];
  await store.refreshPending();
  const callsBeforeBadQ = methodsCalled.length;
  await assert.rejects(
    store.respondPending("S", "q_bad", { kind: "question", answers: [{ id: "q1", selected: ["fabricated"] }] }),
    { code: "protocol/args-invalid" },
  );
  assert.equal(methodsCalled.length, callsBeforeBadQ, "invalid question answer must NOT call RPC");

  // 3) Server errors: conflict, expired, unavailable, operation/unknown
  const cases = [
    ["ap_c", "interaction/conflict", "conflict", true],
    ["ap_e", "interaction/expired", "expired", true],
    ["ap_u", "interaction/unavailable", "closed-unconfirmed", true],
    ["ap_unk", "operation/unknown", "closed-unconfirmed", false],
  ];
  for (const [pendingId, errorCode, expectedStatus, expectRefresh] of cases) {
    listItems = [makeApprovalItem({ pendingId, interactionKey: `ik_${pendingId}` })];
    await store.refreshPending();
    respondError = errorCode;
    const listCallsBefore = methodsCalled.filter((m) => m === "pending/list").length;
    await assert.rejects(
      store.respondPending("S", pendingId, { kind: "approval", value: "allowed-once" }),
      { code: errorCode },
    );
    await new Promise((r) => setImmediate(r));
    assert.equal(store.getSnapshot().pendingSettlements[approvalKey(pendingId)].status, expectedStatus);
    if (expectRefresh) {
      assert.ok(
        methodsCalled.filter((m) => m === "pending/list").length > listCallsBefore,
        `expected read-only pending/list refresh after ${errorCode}`,
      );
    }
  }
  assert.equal(methodsCalled.includes("session/send"), false);
});

test("pendingSettlements are wiped on session revocation and disconnect", async (t) => {
  const f = makeFixture(HOST_MAC);
  const { store, socket } = await connectStore(t, f, {
    rpc: ({ method }) => {
      switch (method) {
        case "host/info":
          return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval"] });
        case "session/list":
          return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
        case "session/history":
          return ok(HISTORY);
        case "pending/list":
          return ok({
            revision: 1,
            items: [
              makeApprovalItem({ pendingId: "ap_s", sessionId: "S", interactionKey: "ik_s" }),
              makeApprovalItem({ pendingId: "ap_t", sessionId: "T", interactionKey: "ik_t" }),
            ],
          });
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });

  await store.openHistory("S");
  await store.refreshPending();
  socket.push({ t: "interaction/closed", kind: "approval", pendingId: "ap_s", interactionKey: "ik_s", reason: "settled", at: f.getNow() });
  socket.push({ t: "interaction/closed", kind: "approval", pendingId: "ap_t", interactionKey: "ik_t", reason: "settled", at: f.getNow() });
  assert.ok(store.getSnapshot().pendingSettlements[approvalKey("ap_s")]);
  assert.ok(store.getSnapshot().pendingSettlements[approvalKey("ap_t", "T")]);

  // Revoking session S wipes only S's settlements
  socket.push({ t: "session/access/revoked", sessionId: "S" });
  assert.equal(store.getSnapshot().pendingSettlements[approvalKey("ap_s")], undefined);
  assert.ok(store.getSnapshot().pendingSettlements[approvalKey("ap_t", "T")]);

  // Disconnect wipes everything
  store.disconnect();
  assert.deepEqual(store.getSnapshot().pendingSettlements, {});
});

// ---------------------------------------------------------------------------
// 4. Cross-host correlation (`correlateTaskPendingHint`)
// ---------------------------------------------------------------------------

test("correlateTaskPendingHint isolates simultaneous Mac + Windows pending items and enforces all guards", () => {
  const now = 1_760_000_100_000;
  const macPending = makeApprovalItem({
    pendingId: "ap_mac",
    sessionId: "sess_shared",
    interactionKey: "ik_mac_01",
    expiresAt: now + 60_000,
  });
  const winPending = makeApprovalItem({
    pendingId: "ap_win",
    sessionId: "sess_shared",
    interactionKey: "ik_win_02",
    expiresAt: now + 60_000,
  });
  const macHint = {
    taskId: "task_mac",
    sessionId: "sess_shared",
    kind: "approval",
    interactionKey: "ik_mac_01",
    state: "open",
    expiresAt: now + 60_000,
  };
  const winHint = {
    taskId: "task_win",
    sessionId: "sess_shared",
    kind: "approval",
    interactionKey: "ik_win_02",
    state: "open",
    expiresAt: now + 60_000,
  };
  const caps = ["pending/list", CAP_PENDING_INTERACTION_KEY];

  // Mac hint matches ONLY Mac's live pending item (even when both hosts share sessionId "sess_shared")
  const macMatched = correlateTaskPendingHint({
    hostId: HOST_MAC,
    connectedHostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: macHint,
    hostConnected: true,
    hostCaps: caps,
    pendingItems: [macPending],
    settlements: {},
    now,
  });
  assert.equal(macMatched.status, "matched");
  assert.equal(macMatched.item.pendingId, "ap_mac");

  // Windows hint MUST NOT correlate against Mac's connected host or Mac's pendingItems!
  const crossHostMismatch = correlateTaskPendingHint({
    hostId: HOST_WIN,
    connectedHostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: winHint,
    hostConnected: true,
    hostCaps: caps,
    pendingItems: [macPending],
    settlements: {},
    now,
  });
  assert.equal(crossHostMismatch.status, "offline");

  const wrongKeyOnSameHost = correlateTaskPendingHint({
    hostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: winHint,
    hostConnected: true,
    hostCaps: caps,
    pendingItems: [macPending],
    settlements: {},
    now,
  });
  assert.equal(wrongKeyOnSameHost.status, "stale");

  // Windows hint correlates cleanly on Windows host
  const winMatched = correlateTaskPendingHint({
    hostId: HOST_WIN,
    connectedHostId: HOST_WIN,
    sessionId: "sess_shared",
    hint: winHint,
    hostConnected: true,
    hostCaps: caps,
    pendingItems: [winPending],
    settlements: {},
    now,
  });
  assert.equal(winMatched.status, "matched");
  assert.equal(winMatched.item.pendingId, "ap_win");

  // Offline host -> offline
  const offline = correlateTaskPendingHint({
    hostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: macHint,
    hostConnected: false,
    hostCaps: caps,
    pendingItems: [macPending],
    settlements: {},
    now,
  });
  assert.equal(offline.status, "offline");

  // Old host without CAP_PENDING_INTERACTION_KEY -> old_host_fallback (NEVER guesses by sessionId!)
  const oldHost = correlateTaskPendingHint({
    hostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: macHint,
    hostConnected: true,
    hostCaps: ["pending/list"],
    pendingItems: [macPending],
    settlements: {},
    now,
  });
  assert.equal(oldHost.status, "old_host_fallback");

  // Already settled desktop-first (external) -> settled with external record
  const desktopFirst = correlateTaskPendingHint({
    hostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: macHint,
    hostConnected: true,
    hostCaps: caps,
    pendingItems: [],
    settlements: {
      "approval:ap_mac": {
        key: "approval:ap_mac",
        pendingId: "ap_mac",
        sessionId: "sess_shared",
        kind: "approval",
        interactionKey: "ik_mac_01",
        status: "external",
        detail: "已在其他端（如电脑端）处理",
        updatedAt: now - 10,
      },
    },
    now,
  });
  assert.equal(desktopFirst.status, "settled");
  assert.equal(desktopFirst.settlement.status, "external");

  // Closed hint state -> closed
  const closedHint = correlateTaskPendingHint({
    hostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: { ...macHint, state: "cancelled" },
    hostConnected: true,
    hostCaps: caps,
    pendingItems: [macPending],
    settlements: {},
    now,
  });
  assert.equal(closedHint.status, "closed");
  assert.equal(closedHint.state, "cancelled");

  // Expired hint -> expired
  const expiredHint = correlateTaskPendingHint({
    hostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: { ...macHint, expiresAt: now - 1 },
    hostConnected: true,
    hostCaps: caps,
    pendingItems: [macPending],
    settlements: {},
    now,
  });
  assert.equal(expiredHint.status, "expired");

  // Expired live item -> expired
  const expiredItem = correlateTaskPendingHint({
    hostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: macHint,
    hostConnected: true,
    hostCaps: caps,
    pendingItems: [{ ...macPending, expiresAt: now }],
    settlements: {},
    now,
  });
  assert.equal(expiredItem.status, "expired");

  // Non-answerable / in-flight live item -> in_progress
  const inProgress = correlateTaskPendingHint({
    hostId: HOST_MAC,
    sessionId: "sess_shared",
    hint: macHint,
    hostConnected: true,
    hostCaps: caps,
    pendingItems: [{ ...macPending, answerable: false }],
    settlements: {
      "approval:ap_mac": {
        key: "approval:ap_mac",
        pendingId: "ap_mac",
        sessionId: "sess_shared",
        kind: "approval",
        interactionKey: "ik_mac_01",
        status: "submitted",
        detail: "已提交，等待电脑端结算确认…",
        updatedAt: now - 5,
      },
    },
    now,
  });
  assert.equal(inProgress.status, "in_progress");
  assert.equal(inProgress.settlement?.status, "submitted");
});

// ---------------------------------------------------------------------------
// 5. Dual-path zero-content notification deduplication
// ---------------------------------------------------------------------------

test("PendingNotificationDeduplicator deduplicates workbench + bot_task, cancels on desktop-first close, suppresses legacy bot_task, and wipes on clearAll", () => {
  const dedup = new PendingNotificationDeduplicator();
  const expectedKey = pendingInteractionNotificationKey(HOST_MAC, "sess_1", "ik_99");

  // 1) Workbench arrives first -> notifies once with canonical zero-content key
  const first = dedup.shouldNotify({
    source: "workbench",
    hostId: HOST_MAC,
    sessionId: "sess_1",
    kind: "approval",
    interactionKey: "ik_99",
    hasInteractionKeyCap: true,
  });
  assert.deepEqual(first, { notify: true, notificationKey: expectedKey });

  // Bot task hint with same interactionKey -> suppressed as duplicate!
  const dupFromBot = dedup.shouldNotify({
    source: "bot_task",
    hostId: HOST_MAC,
    sessionId: "sess_1",
    kind: "approval",
    interactionKey: "ik_99",
    hasInteractionKeyCap: true,
  });
  assert.deepEqual(dupFromBot, { notify: false, notificationKey: expectedKey, reason: "duplicate" });

  // Reverse order on another host (Windows): bot_task arrives first, workbench second -> notifies once!
  const winKey = pendingInteractionNotificationKey(HOST_WIN, "sess_1", "ik_99");
  const winFirst = dedup.shouldNotify({
    source: "bot_task",
    hostId: HOST_WIN,
    sessionId: "sess_1",
    kind: "question",
    interactionKey: "ik_99",
    hasInteractionKeyCap: true,
  });
  assert.deepEqual(winFirst, { notify: true, notificationKey: winKey });
  const winDup = dedup.shouldNotify({
    source: "workbench",
    hostId: HOST_WIN,
    sessionId: "sess_1",
    kind: "question",
    interactionKey: "ik_99",
    hasInteractionKeyCap: true,
  });
  assert.deepEqual(winDup, { notify: false, notificationKey: winKey, reason: "duplicate" });

  // 2) Desktop-first close cancels previously emitted notification immediately and blocks late arrival
  const cancelRes = dedup.markClosed({ hostId: HOST_MAC, sessionId: "sess_1", interactionKey: "ik_99" });
  assert.deepEqual(cancelRes, { cancelNotificationKey: expectedKey });
  // Second close is idempotent
  assert.deepEqual(
    dedup.markClosed({ hostId: HOST_MAC, sessionId: "sess_1", interactionKey: "ik_99" }),
    { cancelNotificationKey: null },
  );
  // Late notification after close is suppressed
  assert.deepEqual(
    dedup.shouldNotify({
      source: "bot_task",
      hostId: HOST_MAC,
      sessionId: "sess_1",
      kind: "approval",
      interactionKey: "ik_99",
      hasInteractionKeyCap: true,
    }),
    { notify: false, notificationKey: expectedKey, reason: "closed" },
  );

  // 3) Old host / missing capability or missing interactionKey -> suppresses bot_task completely, keeps workbench
  assert.deepEqual(
    dedup.shouldNotify({
      source: "bot_task",
      hostId: HOST_MAC,
      sessionId: "sess_old",
      kind: "approval",
      interactionKey: "ik_old",
      hasInteractionKeyCap: false,
    }),
    { notify: false, notificationKey: null, reason: "legacy_bot_suppressed" },
  );
  assert.deepEqual(
    dedup.shouldNotify({
      source: "bot_task",
      hostId: HOST_MAC,
      sessionId: "sess_old",
      kind: "approval",
      hasInteractionKeyCap: true,
    }),
    { notify: false, notificationKey: null, reason: "legacy_bot_suppressed" },
  );
  assert.deepEqual(
    dedup.shouldNotify({
      source: "workbench",
      hostId: HOST_MAC,
      sessionId: "sess_old",
      kind: "approval",
      hasInteractionKeyCap: false,
    }),
    { notify: true, notificationKey: null },
  );

  // 4) Logout / account switch wipes all state cleanly
  dedup.clearAll();
  const afterClear = dedup.shouldNotify({
    source: "workbench",
    hostId: HOST_MAC,
    sessionId: "sess_1",
    kind: "approval",
    interactionKey: "ik_99",
    hasInteractionKeyCap: true,
  });
  assert.deepEqual(afterClear, { notify: true, notificationKey: expectedKey });
});

// ---------------------------------------------------------------------------
// 6. UI Wiring: QuestionRequestCard, SessionPendingCard, BotTaskCenterModal
// ---------------------------------------------------------------------------

test("QuestionRequestCard passes preserveWhitespace: true when building question answers", () => {
  const src = readFileSync(new URL("../src/ui/codex/QuestionRequestCard.tsx", import.meta.url), "utf8");
  assert.match(src, /buildQuestionAnswers\(\s*questions\s*,\s*drafts\s*,\s*\{\s*preserveWhitespace:\s*true\s*\}\s*\)/);
});

const modalUrl = new URL("../src/ui/codex/BotTaskCenterModal.tsx", import.meta.url).href;
const pendingCardUrl = new URL("../src/screens/platform-chat/SessionPendingCard.tsx", import.meta.url).href;
const uiStubs = {
  react: "export const useEffect = () => {};",
  "react/jsx-runtime": "export const Fragment = 'Fragment'; export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
  "react-native": "export const ActivityIndicator = 'ActivityIndicator', BackHandler = { addEventListener: () => ({ remove() {} }) },"
    + " Keyboard = { dismiss() {} }, Pressable = 'Pressable', ScrollView = 'ScrollView', StyleSheet = { create: s => s }, Text = 'Text', View = 'View';",
  "../hooks/useScreenInsets.ts": "export const useScreenInsets = () => ({ top: 0, bottom: 0, left: 0, right: 0 });",
  "./icons.tsx": "export const AlertCircleIcon = 'AlertCircleIcon', ChevronRightIcon = 'ChevronRightIcon', LaptopIcon = 'LaptopIcon', RefreshIcon = 'RefreshIcon';",
  "./Motion.tsx": "export const BusyIndicator = 'BusyIndicator';",
  "./Primitives.tsx": "export const ActionButton = 'ActionButton', Card = 'Card', Hint = 'Hint', Pill = 'Pill', text = (size, opts) => ({ fontSize: size, ...opts });",
  "./tokens.ts": "export const { metrics, colors } = globalThis.__p4bUiPalette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;",
  "./TopBar.tsx": "export const TopBar = 'TopBar', TopBarBackButton = 'TopBarBackButton', TopBarTitle = 'TopBarTitle';",
  "../../ui/codex/ApprovalRequestCard.tsx": "export const ApprovalRequestCard = 'ApprovalRequestCard';",
  "../../ui/codex/icons.tsx": "export const AlertCircleIcon='AlertCircleIcon', ClockIcon='ClockIcon', SuccessIcon='SuccessIcon';",
  "../../ui/codex/Motion.tsx": "export const BusyIndicator='BusyIndicator';",
  "../../ui/codex/QuestionRequestCard.tsx": "export const QuestionRequestCard = 'QuestionRequestCard';",
  "../../ui/codex/Primitives.tsx": "export const text = (size, opts) => ({ fontSize: size, ...opts });",
  "../../ui/codex/tokens.ts": "export const { metrics, colors } = globalThis.__p4bUiPalette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;",
  "./helpers.ts": "export const isTurnRunning = () => false;",
};
globalThis.__p4bUiPalette = { colors: codexColors("dark"), metrics };
const stubPrefix = "cetus-p4b-ui-test:";
const uiHooks = registerHooks({
  resolve(specifier, context, next) {
    if ((context.parentURL === modalUrl || context.parentURL === pendingCardUrl) && Object.hasOwn(uiStubs, specifier)) {
      return { url: stubPrefix + specifier, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(stubPrefix)) {
      return { format: "module", shortCircuit: true, source: uiStubs[url.slice(stubPrefix.length)] };
    }
    if (url !== modalUrl && url !== pendingCardUrl) return next(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
  },
});
const { BotTaskCenterOverlay } = await import(modalUrl);
const { SessionPendingCard, pendingRespondToast, pendingTone } = await import(pendingCardUrl);
uiHooks.deregister();

const kids = (node) => [node?.props?.children].flat(Infinity).filter((c) => c && typeof c === "object");
const allNodes = (node) => [node, ...kids(node).flatMap(allNodes)];
const allRenderedText = (node) => allNodes(node)
  .flatMap((n) => {
    if (n.type === "Text" || n.type === "Hint") return [[n.props?.children].flat(Infinity).join("")];
    if (n.type === "ActionButton") return [String(n.props?.label ?? "")];
    return [];
  })
  .join("\n");

test("SessionPendingCard returns honest toasts based on settleState and disables card while in-flight", async () => {
  for (const status of ["submitted", "submitting", "queued", "external"]) assert.equal(pendingTone(status), "info");
  for (const status of [undefined, "expired", "closed-unconfirmed", "failed", "revoked", "conflict"]) assert.equal(pendingTone(status), "warn");
  assert.equal(pendingTone("settled"), "success");
  assert.equal(pendingRespondToast("approval", { submitted: true, settleState: "settled" }), "审批已由电脑端确认");
  assert.equal(pendingRespondToast("question", { submitted: true, settleState: "settled" }), "答复已由电脑端确认");
  assert.equal(pendingRespondToast("question", { submitted: true, settleState: "queued" }), "答复已进入电脑端后续队列，等待结算");
  const submittedToast = pendingRespondToast("approval", { submitted: true, settleState: "submitted" });
  assert.equal(submittedToast, "已提交，等待电脑端结算确认");
  assert.doesNotMatch(submittedToast, /已批准/);

  // Verify live SessionPendingCard inspects pendingSettlements and passes honest toast from run()
  const item = makeApprovalItem();
  const key = pendingKey(item);
  let snapshot = { pending: [item], pendingSettlements: {} };
  let toastResult = null;
  const business = {
    getSnapshot: () => snapshot,
    respondPending: async () => {
      snapshot = {
        pending: [{ ...item, answerable: false }],
        pendingSettlements: {
          [key]: {
            key,
            pendingId: item.pendingId,
            sessionId: item.sessionId,
            kind: "approval",
            interactionKey: item.interactionKey,
            status: "submitted",
            detail: "已提交，等待电脑端结算确认…",
            updatedAt: 1_760_000_000_000,
          },
        },
      };
      return { submitted: true, settleState: "submitted" };
    },
  };
  let pendingWork;
  const card = SessionPendingCard({
    item,
    busy: false,
    business,
    sessionId: "S",
    run: (work) => { pendingWork = work(); },
    pendingApproval: null,
    setPendingApproval: () => {},
  });
  assert.equal(card.props.answerable, true);
  card.props.onRespond("allowed-once");
  toastResult = await pendingWork;
  assert.equal(toastResult, "已提交，等待电脑端结算确认");

  // Re-render while submitted -> card must be disabled AND display settlement detail status hint!
  const cardInFlight = SessionPendingCard({
    item: snapshot.pending[0],
    busy: false,
    business,
    sessionId: "S",
    run: () => {},
    pendingApproval: null,
    setPendingApproval: () => {},
  });
  const approvalCardNode = allNodes(cardInFlight).find((n) => n.type === "ApprovalRequestCard");
  assert.ok(approvalCardNode);
  assert.equal(approvalCardNode.props.answerable, false);
  assert.equal(approvalCardNode.props.busy, true);
  assert.equal(approvalCardNode.props.statusLabel, "待确认");
  assert.equal(card.type, cardInFlight.type, "a receipt must not unmount the card and reset the user's local answer");
  assert.ok(allNodes(cardInFlight).some(n => n.type === "ClockIcon"));
  assert.ok(!allNodes(cardInFlight).some(n => n.type === "SuccessIcon"));
  assert.match(allRenderedText(cardInFlight), /已提交，等待电脑端结算确认/);
});

test("BotTaskCenterOverlay Task Detail renders 待处理交互 section with all 6 states, /mobile/v3 note, and strict actionable-only primary CTA", () => {
  const fixedNow = 1_760_000_100_000;
  const baseTask = {
    taskId: "task_p4b",
    originThreadId: "main:bot_1:acc_1",
    spaceId: SPACE_ID,
    revision: 2,
    bindingRevision: 1,
    lastSeq: 4,
    state: "waiting_approval",
    recordState: "authorized",
    title: "回归验证任务",
    target: {
      hostId: HOST_MAC,
      hostName: "Mac mini",
      projectId: "proj_1",
      versionFamily: "4.5",
      workspaceId: "ws_1",
      sessionId: "sess_1",
      title: "回归验证任务",
      hostOnline: true,
    },
    actions: ["inspect", "test"],
    deniedActions: ["publishMR"],
    contextId: "ctx_1",
    contextDigest: DIGEST,
    contextRevision: 1,
    needsVerification: false,
    canExecute: true,
    canReconcileStatus: false,
    updatedAt: fixedNow - 10_000,
    syncedAt: fixedNow,
    expiresAt: fixedNow + 300_000,
  };
  const hints = [
    { taskId: "task_p4b", sessionId: "sess_1", kind: "approval", interactionKey: "ik_1", state: "open", expiresAt: fixedNow + 200_000 },
    { taskId: "task_p4b", sessionId: "sess_1", kind: "question", interactionKey: "ik_2", state: "continued" },
    { taskId: "task_p4b", sessionId: "sess_1", kind: "approval", interactionKey: "ik_3", state: "settled" },
    { taskId: "task_p4b", sessionId: "sess_1", kind: "approval", interactionKey: "ik_4", state: "expired" },
    { taskId: "task_p4b", sessionId: "sess_1", kind: "question", interactionKey: "ik_5", state: "cancelled" },
    { taskId: "task_p4b", sessionId: "sess_1", kind: "approval", interactionKey: "ik_6", state: "revoked" },
  ];
  const makeProps = ({
    task = baseTask,
    connectionState = "connected",
    offlineReadOnly = false,
    workbench = null,
    taskInteractionsSupported = true,
    onOpenWorkbench = () => {},
  } = {}) => ({
    visible: true,
    botTitle: "我的助手",
    connectionState,
    offlineReadOnly,
    taskInteractionsSupported,
    workbench,
    now: fixedNow,
    tasks: {
      supported: true,
      baseSupported: true,
      executeSupported: true,
      degradedReason: offlineReadOnly ? "offline" : "none",
      scopeKey: "scope_1",
      hostFilter: null,
      stateFilter: "all",
      knownHosts: [],
      items: [task],
      summaryItems: [task],
      nextCursor: null,
      loading: false,
      loadingMore: false,
      loaded: true,
      syncedAt: fixedNow,
      error: null,
      selectedTaskId: task.taskId,
      detail: {
        taskId: task.taskId,
        task,
        commands: [],
        pendingHints: hints,
        files: [],
        syncedAt: fixedNow,
        loading: false,
        reconciling: false,
        reconcileMessage: null,
        error: null,
        evidence: null,
        events: null,
      },
    },
    onClose: () => {},
    onReconnect: () => {},
    onRefreshList: () => {},
    onLoadMoreList: () => {},
    onChangeFilter: () => {},
    onSelectTask: () => {},
    onCloseDetail: () => {},
    onRefreshDetail: () => {},
    onLoadMoreEvidence: () => {},
    onLoadMoreEvents: () => {},
    onReconcileStatus: () => {},
    onOpenWorkbench,
  });

  // 1) Online & bound: renders all 6 states, kind labels, expiry, /mobile/v3 note,
  //    primary CTA ONLY for the 2 live actionable hints (open + continued), secondary "查看原会话" for the 4 terminal hints!
  let openedCall = null;
  const onlineTree = BotTaskCenterOverlay(makeProps({
    onOpenWorkbench: (receipt, opts) => { openedCall = { receipt, opts }; },
  }));
  const rendered = allRenderedText(onlineTree);
  assert.match(rendered, /待处理交互/);
  assert.match(rendered, /\/mobile\/v3/);
  assert.match(rendered, /审批/);
  assert.match(rendered, /提问/);
  for (const label of ["等待处理", "后续回答", "已结算", "已过期", "已取消", "已撤销"]) {
    assert.ok(rendered.includes(label), `missing pending hint state label: ${label}`);
  }
  assert.match(rendered, /截止时间：/);
  // Must NEVER offer inline approve/reject/answer buttons inside Bot Task Detail!
  assert.doesNotMatch(rendered, /允许一次/);
  assert.doesNotMatch(rendered, /提交回答/);

  const primaryJumpButtons = allNodes(onlineTree).filter(
    (n) => n.type === "ActionButton" && n.props?.label === "前往原工作台核对并处理",
  );
  const secondaryViewButtons = allNodes(onlineTree).filter(
    (n) => n.type === "ActionButton" && n.props?.label === "查看原会话",
  );
  assert.equal(primaryJumpButtons.length, 2, "only live open/continued hints may render primary CTA");
  assert.equal(secondaryViewButtons.length, 4, "terminal hints must render only secondary read-only button");
  assert.equal(primaryJumpButtons[0].props.disabled, false);
  primaryJumpButtons[0].props.onPress();
  assert.deepEqual(openedCall, {
    receipt: {
      hostId: HOST_MAC,
      hostName: "Mac mini",
      workspaceName: "回归验证任务",
      sessionId: "sess_1",
    },
    opts: { interactionKey: "ik_1" },
  });

  // 2) Offline -> ZERO primary CTA rendered; secondary buttons disabled
  const offlineTree = BotTaskCenterOverlay(makeProps({ connectionState: "offline", offlineReadOnly: true }));
  assert.equal(
    allNodes(offlineTree).filter((n) => n.type === "ActionButton" && n.props?.label === "前往原工作台核对并处理").length,
    0,
  );
  const offlineSecondary = allNodes(offlineTree).filter((n) => n.type === "ActionButton" && n.props?.label === "查看原会话");
  assert.equal(offlineSecondary.length, 6);
  assert.ok(offlineSecondary.every((btn) => btn.props.disabled === true));

  // 3) Unbound task (no target.sessionId) -> ZERO primary CTA or jump buttons rendered
  const unboundTask = { ...baseTask, target: { ...baseTask.target, sessionId: undefined } };
  const unboundTree = BotTaskCenterOverlay(makeProps({ task: unboundTask }));
  assert.equal(
    allNodes(unboundTree).filter((n) => n.type === "ActionButton" && n.props?.label === "前往原工作台核对并处理").length,
    0,
  );

  // 4) Live workbench correlation: old host fallback shows explicit message & hides primary CTA;
  //    desktop-first external settlement shows "已在其他端处理" & hides primary CTA
  const oldHostTree = BotTaskCenterOverlay(makeProps({
    workbench: {
      active: { hostId: HOST_MAC },
      caps: ["pending/list"],
      pending: [],
      pendingSettlements: {},
    },
  }));
  assert.match(allRenderedText(oldHostTree), /当前主机版本不支持交互键关联，请前往原工作台核对/);
  assert.equal(
    allNodes(oldHostTree).filter((n) => n.type === "ActionButton" && n.props?.label === "前往原工作台核对并处理").length,
    0,
  );

  const desktopSettledTree = BotTaskCenterOverlay(makeProps({
    workbench: {
      active: { hostId: HOST_MAC },
      caps: ["pending/list", CAP_PENDING_INTERACTION_KEY],
      pending: [makeQuestionItem({ pendingId: "q_live", sessionId: "sess_1", interactionKey: "ik_2", expiresAt: fixedNow + 200_000 })],
      pendingSettlements: {
        "approval:ap_ext": {
          key: "approval:ap_ext",
          pendingId: "ap_ext",
          sessionId: "sess_1",
          kind: "approval",
          interactionKey: "ik_1",
          status: "external",
          detail: "已在其他端（如电脑端）处理",
          updatedAt: fixedNow - 100,
        },
      },
    },
  }));
  assert.match(allRenderedText(desktopSettledTree), /已在其他端处理/);
  // Only ik_2 (live matched question) gets primary CTA; ik_1 (external settled) does NOT!
  assert.equal(
    allNodes(desktopSettledTree).filter((n) => n.type === "ActionButton" && n.props?.label === "前往原工作台核对并处理").length,
    1,
  );
});

// ---------------------------------------------------------------------------
// 7. P4-B Independent Review Regressions (P0-2, P1-1, P1-2, P1-4, P1-5, P2-4, P2-6, P3-2)
// ---------------------------------------------------------------------------

test("P1-1: SessionPendingCard rejectWithReason refuses to inject free-text follow-up unless settled and not external", async () => {
  const item = makeApprovalItem();
  const key = pendingKey(item);

  // Case A: settleState === "submitted" -> MUST NOT call sendMessage!
  let sendCalls = 0;
  let snapA = { pending: [item], pendingSettlements: {} };
  const bizA = {
    getSnapshot: () => snapA,
    respondPending: async () => {
      snapA = {
        pending: [{ ...item, answerable: false }],
        pendingSettlements: {
          [key]: { key, pendingId: item.pendingId, sessionId: "S", kind: "approval", interactionKey: item.interactionKey, status: "submitted", detail: "已提交，等待电脑端结算确认…", updatedAt: 1 },
        },
      };
      return { submitted: true, settleState: "submitted" };
    },
    sendMessage: async () => { sendCalls += 1; },
  };
  let workA;
  const cardA = SessionPendingCard({
    item, busy: false, business: bizA, sessionId: "S", run: (w) => { workA = w(); },
    pendingApproval: null, setPendingApproval: () => {}, canRejectWithReason: true,
  });
  cardA.props.onRejectWithReason("不要运行该命令");
  const toastA = await workA;
  assert.equal(sendCalls, 0, "must NOT send rejection follow-up when settleState is submitted");
  assert.match(toastA, /待确认拒绝后再补充说明/);

  // Case B: raced desktop-first external settlement -> MUST NOT call sendMessage!
  let sendCallsB = 0;
  let snapB = { pending: [item], pendingSettlements: {} };
  const bizB = {
    getSnapshot: () => snapB,
    respondPending: async () => {
      snapB = {
        pending: [],
        pendingSettlements: {
          [key]: { key, pendingId: item.pendingId, sessionId: "S", kind: "approval", interactionKey: item.interactionKey, status: "external", detail: "已在其他端（如电脑端）处理", updatedAt: 1 },
        },
      };
      return { submitted: true, settleState: "settled" };
    },
    sendMessage: async () => { sendCallsB += 1; },
  };
  let workB;
  const cardB = SessionPendingCard({
    item, busy: false, business: bizB, sessionId: "S", run: (w) => { workB = w(); },
    pendingApproval: null, setPendingApproval: () => {}, canRejectWithReason: true,
  });
  cardB.props.onRejectWithReason("取消");
  const toastB = await workB;
  assert.equal(sendCallsB, 0, "must NOT send rejection follow-up when externally settled on desktop");
  assert.equal(toastB, "已在其他端（如电脑端）处理");

  // Case C: confirmed settled (non-external) -> DOES send follow-up!
  let sendCallsC = 0;
  let snapC = { pending: [item], pendingSettlements: {} };
  const bizC = {
    getSnapshot: () => snapC,
    respondPending: async () => {
      snapC = {
        pending: [],
        pendingSettlements: {
          [key]: { key, pendingId: item.pendingId, sessionId: "S", kind: "approval", interactionKey: item.interactionKey, status: "settled", detail: "电脑端已确认结算", updatedAt: 1 },
        },
      };
      return { submitted: true, settleState: "settled" };
    },
    sendMessage: async () => { sendCallsC += 1; },
  };
  let workC;
  const cardC = SessionPendingCard({
    item, busy: false, business: bizC, sessionId: "S", run: (w) => { workC = w(); },
    pendingApproval: null, setPendingApproval: () => {}, canRejectWithReason: true,
  });
  cardC.props.onRejectWithReason("改用只读方案");
  const toastC = await workC;
  assert.equal(sendCallsC, 1);
  assert.equal(toastC, "已拒绝审批并发送说明");
});

test("P1-2: refreshPending() and approval/request push NEVER re-enable cards disabled by operation/unknown, conflict, expired, or revoked", async (t) => {
  const f = makeFixture(HOST_MAC);
  let respondError = "operation/unknown";
  let currentItem = makeApprovalItem({ pendingId: "ap_unk", interactionKey: "ik_unk" });
  let respondRpcCount = 0;
  const { store, socket } = await connectStore(t, f, {
    rpc: ({ method }) => {
      switch (method) {
        case "host/info":
          return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval"] });
        case "session/list":
          return ok({ items: [{ sessionId: "S" }] });
        case "session/history":
          return ok(HISTORY);
        case "pending/list":
          return ok({ revision: 2, items: [{ ...currentItem, answerable: true }] });
        case "approval/respond":
          respondRpcCount += 1;
          return rpcErr(respondError);
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });

  await store.openHistory("S");
  for (const [pendingId, errCode, expectedStatus, secondTapCode] of [
    ["ap_unk", "operation/unknown", "closed-unconfirmed", "interaction/unavailable"],
    ["ap_conf", "interaction/conflict", "conflict", "interaction/conflict"],
    ["ap_exp", "interaction/expired", "expired", "interaction/expired"],
    ["ap_rev", "interaction/revoked", "revoked", "interaction/revoked"],
  ]) {
    currentItem = makeApprovalItem({ pendingId, interactionKey: `ik_${pendingId}` });
    respondError = errCode;
    await store.refreshPending();
    await assert.rejects(
      store.respondPending("S", pendingId, { kind: "approval", value: "allowed-once" }),
      { code: errCode },
    );
    assert.equal(store.getSnapshot().pendingSettlements[approvalKey(pendingId)].status, expectedStatus);

    // Host returns answerable: true on refreshPending() -> MUST remain answerable: false!
    await store.refreshPending();
    assert.equal(
      store.getSnapshot().pending.find((row) => row.pendingId === pendingId)?.answerable,
      false,
      `refreshPending must not re-enable card after ${errCode}`,
    );

    // Host pushes fresh approval/request with answerable: true -> MUST remain answerable: false!
    socket.push({ t: "approval/request", ...currentItem, answerable: true });
    assert.equal(
      store.getSnapshot().pending.find((row) => row.pendingId === pendingId)?.answerable,
      false,
      `receivePush must not re-enable card after ${errCode}`,
    );

    // Second tap must be blocked locally without sending another RPC!
    const before = respondRpcCount;
    await assert.rejects(
      store.respondPending("S", pendingId, { kind: "approval", value: "allowed-once" }),
      { code: secondTapCode },
    );
    assert.equal(respondRpcCount, before);

    // SessionPendingCard must also keep cardAnswerable === false!
    const rendered = SessionPendingCard({
      item: { ...currentItem, answerable: true },
      busy: false,
      business: store,
      sessionId: "S",
      run: () => {},
      pendingApproval: null,
      setPendingApproval: () => {},
    });
    const cardNode = allNodes(rendered).find((n) => n.type === "ApprovalRequestCard");
    assert.equal(cardNode.props.answerable, false);
  }
});

test("P1-4: pendingRespondToast handles expired/revoked/conflict/failed/closed-unconfirmed, mid-RPC close preserves terminal status, and failureLabel maps all interaction/* codes", async (t) => {
  // 1) Direct pendingRespondToast checks
  for (const [status, detail] of [
    ["expired", "该待办已过期"],
    ["revoked", "权限已撤销"],
    ["conflict", "该请求已被处理或发生冲突，已刷新原会话状态"],
    ["closed-unconfirmed", "结果待核实，未自动重发，请刷新原会话"],
    ["failed", "处理失败"],
  ]) {
    const toast = pendingRespondToast(
      "approval",
      { submitted: true, settleState: "submitted" },
      { key: "approval:p", pendingId: "p", sessionId: "S", kind: "approval", status, detail, updatedAt: 1 },
    );
    assert.equal(toast, detail);
    assert.doesNotMatch(toast, /已提交/);
  }

  // 2) Mid-RPC interaction/closed(expired) and interaction/closed(revoked) must not be overwritten by late RPC response
  const f = makeFixture(HOST_MAC);
  let resolveRpc;
  let activeItem = makeApprovalItem({ pendingId: "ap_race_exp", interactionKey: "ik_race_exp" });
  const { store, socket } = await connectStore(t, f, {
    rpc: ({ method }) => {
      switch (method) {
        case "host/info":
          return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval"] });
        case "session/list":
          return ok({ items: [{ sessionId: "S" }] });
        case "session/history":
          return ok(HISTORY);
        case "pending/list":
          return ok({ revision: 1, items: [activeItem] });
        case "approval/respond":
          return new Promise((resolve) => { resolveRpc = resolve; });
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });
  await store.openHistory("S");
  await store.refreshPending();
  const inFlight = store.respondPending("S", "ap_race_exp", { kind: "approval", value: "allowed-once" });
  while (!resolveRpc) await new Promise((r) => setImmediate(r));
  // interaction/closed(expired) arrives BEFORE RPC response
  socket.push({
    t: "interaction/closed",
    kind: "approval",
    pendingId: "ap_race_exp",
    sessionId: "S",
    interactionKey: "ik_race_exp",
    reason: "expired",
    at: f.getNow() + 10,
  });
  resolveRpc(ok({ submitted: true, settleState: "settled" }));
  const rpcVal = await inFlight;
  const finalSettlement = store.getSnapshot().pendingSettlements[approvalKey("ap_race_exp")];
  assert.equal(finalSettlement.status, "expired");
  assert.equal(pendingRespondToast("approval", rpcVal, finalSettlement), "该待办已过期");

  // 3) failureLabel maps every interaction/* code explicitly (never falling back)
  for (const code of [
    "interaction/conflict",
    "interaction/expired",
    "interaction/revoked",
    "interaction/unavailable",
    "interaction/unknown-pending",
    "interaction/answer-path-mismatch",
  ]) {
    const label = failureLabel(new PlatformBusinessRpcError(code), "FALLBACK");
    assert.notEqual(label, "FALLBACK", `failureLabel missing explicit mapping for ${code}`);
    assert.ok(label.length > 0);
  }
});

test("P0-2 & P2-4: background session interaction/closed uses frame.sessionId (never open session), emits real pe_<sha256> eventId, and empty sessionId never wildcard-matches", async (t) => {
  const f = makeFixture(HOST_MAC);
  const closedEvents = [];
  const { store, socket } = await connectStore(t, f, {
    onPendingReminderClosed: (hostId, reminderId, meta) => {
      closedEvents.push({ hostId, reminderId, meta });
    },
    rpc: ({ method }) => {
      switch (method) {
        case "host/info":
          return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval"] });
        case "session/list":
          return ok({ items: [{ sessionId: "OPEN_S" }, { sessionId: "BG_T" }] });
        case "session/history":
          return ok(HISTORY);
        case "pending/list":
          return ok({ revision: 1, items: [] });
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });

  await store.openHistory("OPEN_S");

  // 1) Background session close carrying frame.sessionId = "BG_T" must attribute to "BG_T", NOT "OPEN_S"
  socket.push({
    t: "interaction/closed",
    kind: "question",
    pendingId: "q_bg",
    sessionId: "BG_T",
    interactionKey: "ik_bg",
    reason: "settled",
    external: true,
    at: f.getNow(),
  });
  const bgSettlement = store.getSnapshot().pendingSettlements[questionKey("q_bg", "BG_T")];
  assert.equal(bgSettlement.sessionId, "BG_T");
  assert.equal(bgSettlement.status, "external");
  const expectedBgPushId = "pe_" + sha256(pushEventIdentityBytes(HOST_MAC, "question/request", "BG_T", "q_bg")).toString("hex");
  assert.deepEqual(closedEvents, [{
    hostId: HOST_MAC,
    reminderId: expectedBgPushId,
    meta: { interactionKey: "ik_bg", sessionId: "BG_T", pendingId: "q_bg" },
  }]);

  // 2) Legacy close without frame.sessionId and without prior item must NOT steal OPEN_S or emit bogus push ID
  socket.push({
    t: "interaction/closed",
    kind: "approval",
    pendingId: "ap_legacy_nosess",
    interactionKey: "ik_legacy_nosess",
    reason: "settled",
    at: f.getNow(),
  });
  const legacySettlement = store.getSnapshot().pendingSettlements[approvalKey("ap_legacy_nosess", "")];
  assert.equal(legacySettlement.sessionId, "");
  assert.equal(closedEvents.length, 1, "must not call onPendingReminderClosed without valid sessionId/pe_ id");

  // 3) P2-4: correlateTaskPendingHint NEVER treats record.sessionId === "" as a wildcard across sessions
  const liveItem = makeApprovalItem({ pendingId: "ap_live", sessionId: "OPEN_S", interactionKey: "ik_legacy_nosess" });
  const corr = correlateTaskPendingHint({
    hostId: HOST_MAC,
    sessionId: "OPEN_S",
    hint: { taskId: "t1", sessionId: "OPEN_S", kind: "approval", interactionKey: "ik_legacy_nosess", state: "open" },
    hostConnected: true,
    hostCaps: ["pending/list", CAP_PENDING_INTERACTION_KEY],
    pendingItems: [liveItem],
    settlements: store.getSnapshot().pendingSettlements,
    now: f.getNow(),
  });
  assert.equal(corr.status, "matched", "empty sessionId settlement must not wildcard-match OPEN_S");
});

test("P0-2: openBotDshReceipt forwards interactionKey to focus matching pending card only when host supports CAP_PENDING_INTERACTION_KEY", async (t) => {
  const f = makeFixture(HOST_MAC);
  let caps = ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval"];
  const pending = makeApprovalItem({ pendingId: "ap_focus", sessionId: "S", interactionKey: "ik_focus" });
  const { store } = await connectStore(t, f, {
    rpc: ({ method }) => {
      switch (method) {
        case "host/info": return ok({ caps });
        case "session/list": return ok({ items: [{ sessionId: "S" }] });
        case "session/history": return ok(HISTORY);
        case "pending/list": return ok({ revision: 1, items: [pending] });
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });
  const receipt = { hostId: HOST_MAC, hostName: "Mac mini", workspaceName: "WS", sessionId: "S" };
  const opened = await openBotDshReceipt(store, receipt, f.registrationId, () => true, { interactionKey: "ik_focus" });
  assert.equal(opened, "opened");
  assert.deepEqual(store.getSnapshot().pendingFocus, { kind: "approval", pendingId: "ap_focus", sessionId: "S" });

  // Without CAP_PENDING_INTERACTION_KEY, must NOT guess pendingFocus by sessionId alone
  caps = ["session/list", "session/history", "pending/list", "approval"];
  await store.loadCapabilities();
  store.closeSelection();
  const openedOld = await openBotDshReceipt(store, receipt, f.registrationId, () => true, { interactionKey: "ik_focus" });
  assert.equal(openedOld, "opened");
  assert.equal(store.getSnapshot().pendingFocus, null);
});

test("P0-2: production wiring in bootstrap.ts, BotChatScreen.tsx, and AppNavigator.tsx connects dedup, correlation, and interactionKey jump", () => {
  const bootstrapSrc = readFileSync(new URL("../src/bootstrap.ts", import.meta.url), "utf8");
  assert.match(bootstrapSrc, /PendingNotificationDeduplicator/);
  assert.match(bootstrapSrc, /pendingNotificationDedup\.markClosed/);
  assert.match(bootstrapSrc, /pendingNotificationDedup\.clearAll\(\)/);
  assert.match(bootstrapSrc, /isPushEventId\(reminderId\)/);

  const botChatSrc = readFileSync(new URL("../src/screens/BotChatScreen.tsx", import.meta.url), "utf8");
  assert.match(botChatSrc, /supportsBotTaskInteractions/);
  assert.match(botChatSrc, /taskInteractionsSupported=\{taskInteractionsSupported\}/);
  assert.match(botChatSrc, /workbench=\{businessSnapshot\}/);
  assert.match(botChatSrc, /onOpenDshReceipt\(receipt,\s*options\)/);

  const navSrc = readFileSync(new URL("../src/screens/AppNavigator.tsx", import.meta.url), "utf8");
  assert.match(navSrc, /openBotDshReceipt\(business,\s*receipt,\s*registrationId,\s*isCurrent,\s*options\)/);
});

test("P2-6: buildQuestionAnswers drops custom when disallowed and isQuestionDraftAnswerable validates option labels", () => {
  const closedQ = {
    id: "q1",
    question: "仅限选项",
    options: [{ label: "A" }, { label: "B" }],
    multiSelect: false,
    allowCustom: false,
  };
  const answers = buildQuestionAnswers([closedQ], { q1: { selected: ["A"], custom: "injected" } }, { preserveWhitespace: true });
  assert.deepEqual(answers, [{ id: "q1", selected: ["A"] }]);
  assert.equal(isQuestionDraftAnswerable(closedQ, { selected: ["A"], custom: "" }), true);
  assert.equal(isQuestionDraftAnswerable(closedQ, { selected: ["FABRICATED"], custom: "" }), false);
  assert.equal(isQuestionDraftAnswerable(closedQ, { selected: ["A", "B"], custom: "" }), false);
  const optionlessQ = { id: "q2", question: "输入文本" };
  assert.equal(isQuestionDraftAnswerable(optionlessQ, { selected: ["FABRICATED"], custom: "" }), false);
  assert.equal(isQuestionDraftAnswerable(optionlessQ, { selected: [], custom: "valid" }), true);
});

test("P3-2: listSessions(hide/only) and refreshPending preserve pendingSettlements for hidden archived sessions while show/retire/disconnect prune them", async (t) => {
  const f = makeFixture(HOST_MAC);
  let archivedList = [{ sessionId: "ARCH", archived: true }];
  let activeList = [{ sessionId: "ACT" }];
  const { store, socket } = await connectStore(t, f, {
    rpc: ({ method, args }) => {
      switch (method) {
        case "host/info":
          return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "approval"] });
        case "session/list":
          if (args.archived === "show") return ok({ items: [...activeList, ...archivedList] });
          if (args.archived === "only") return ok({ items: archivedList });
          return ok({ items: activeList });
        case "session/history":
          return ok(HISTORY);
        case "pending/list":
          return ok({ revision: 1, items: [] });
      }
      throw new Error(`unexpected rpc: ${method}`);
    },
  });

  // Record a settlement on ARCH via interaction/closed
  socket.push({
    t: "interaction/closed",
    kind: "approval",
    pendingId: "ap_arch",
    sessionId: "ARCH",
    interactionKey: "ik_arch",
    reason: "settled",
    external: true,
    at: f.getNow(),
  });
  assert.ok(store.getSnapshot().pendingSettlements[approvalKey("ap_arch", "ARCH")]);

  // listSessions with default archivedFilter === "hide" MUST NOT delete ARCH's settlement!
  await store.listSessions();
  assert.ok(store.getSnapshot().pendingSettlements[approvalKey("ap_arch", "ARCH")], "hide filter must preserve archived session settlement");

  // refreshPending while ARCH is hidden MUST NOT delete ARCH's settlement!
  await store.refreshPending();
  assert.ok(store.getSnapshot().pendingSettlements[approvalKey("ap_arch", "ARCH")], "refreshPending must preserve archived session settlement");

  // Switching to "show" when ARCH is still listed keeps it; once ARCH is genuinely removed from "show", it is pruned!
  await store.setArchivedFilter("show");
  assert.ok(store.getSnapshot().pendingSettlements[approvalKey("ap_arch", "ARCH")]);
  archivedList = [];
  await store.listSessions();
  assert.equal(store.getSnapshot().pendingSettlements[approvalKey("ap_arch", "ARCH")], undefined);
});

test("E03 two questions in one session: desktop closes one, phone submits the exact answer to the other only", async t => {
  const f = makeFixture(HOST_MAC);
  const responses = [];
  const questions = [{ id: "compat", question: "兼容策略", options: [{ label: "A" }, { label: "B" }], multiSelect: false, allowCustom: true }];
  let items = [makeQuestionItem({ questions }), makeQuestionItem({ pendingId: "q_2", interactionKey: "ik_q_2", callId: "other", questions })];
  const { store, socket } = await connectStore(t, f, {
    rpc: ({ method, args }) => {
      switch (method) {
        case "host/info": return ok({ caps: ["session/list", "session/history", "pending/list", CAP_PENDING_INTERACTION_KEY, "question"] });
        case "session/list": return ok({ items: [{ sessionId: "S" }] });
        case "session/history": return ok(HISTORY);
        case "pending/list": return ok({ revision: 1, items });
        case "question/respond":
          responses.push(args);
          return ok({ submitted: true, settleState: "queued" });
        default: throw new Error(`unexpected rpc: ${method}`);
      }
    },
  });
  await store.openHistory("S");
  await store.refreshPending();
  assert.equal(store.getSnapshot().pending.length, 2);
  items = items.slice(0, 1);
  socket.push({ t: "interaction/closed", sessionId: "S", kind: "question", pendingId: "q_2", interactionKey: "ik_q_2",
    reason: "settled", external: true, at: f.getNow() + 100 });
  const answers = buildQuestionAnswers(questions, { compat: { selected: ["B"], custom: "B，保留兼容" } }, { preserveWhitespace: true });
  await assert.rejects(store.respondPending("S", "q_2", { kind: "question", answers }), { code: "interaction/conflict" });
  assert.equal(responses.length, 0);
  await store.respondPending("S", "q_1", { kind: "question", answers });
  assert.equal(responses.length, 1);
  assert.equal(responses[0].sessionId, "S");
  assert.equal(responses[0].pendingId, "q_1");
  assert.deepEqual(responses[0].answers, [{ id: "compat", selected: ["B"], custom: "B，保留兼容" }]);
});

function recoveryFixture(t, shared = true) {
  const storage = pendingStorage();
  const f = fixture({ shared });
  const calls = [];
  const evidence = { status: "committed", sessionId: "S", requestId: null, messageId: null, sequence: null, error: null };
  const approval = makeApprovalItem({ createdAt: f.now, commandText: "private-command", diffText: "private-diff", reason: "private-reason" });
  const scenario = {
    f, storage, calls, approval, evidence, sessions: [{ sessionId: "S" }], items: [approval],
    caps: ["session/list", "session/history", "pending/list", CAP_PLATFORM_SESSION_ACCESS, CAP_PENDING_INTERACTION_KEY],
    result: () => rpcErr("session/not-found"),
    respond: () => rpcErr("operation/unknown"),
    async boot() {
      const pendingOperations = new PendingOperations(storage);
      const rpc = ({ method, args }) => {
        calls.push({ method, args });
        if (method === "host/info") return ok({ caps: scenario.caps });
        if (method === "session/list") return ok({ items: scenario.sessions });
        if (method === "session/history") return ok(HISTORY);
        if (method === "pending/list") return ok({ items: scenario.items });
        if (method === "session/operation/get") return scenario.result(args.operationId);
        if (method === "approval/respond" || method === "question/respond") return scenario.respond(args);
        throw new Error(`unexpected request ${method}`);
      };
      const result = await (shared ? connectShared : connectExclusive)(t, f, { rpc, pendingOperations,
        accountOptions: { bootId: id("boot-") } });
      await result.store.openHistory("S");
      await result.store.refreshPending();
      return { ...result, pendingOperations, answer: () => result.store.respondPending("S", approval.pendingId,
        { kind: "approval", value: "allowed-once" }) };
    },
  };
  return scenario;
}

test("CET-031: restarted shared approvals reserve before dispatch and settle only from an exact original operation", async t => {
  const s = recoveryFixture(t);
  let atDispatch;
  s.respond = () => { atDispatch = [...s.storage.rows]; return rpcErr("transport/request-timeout"); };
  const first = await s.boot();
  await assert.rejects(first.answer(), { code: "transport/request-timeout" });
  first.store.disconnect();
  const operationId = s.calls.find(call => call.method === "approval/respond").args.operationId;
  assert.equal(atDispatch.length, 1);
  const [[key, raw]] = atDispatch;
  assert.ok(key.length <= 200);
  assert.deepEqual(JSON.parse(raw), { operationId, pendingId: "ap_1", interactionKey: "ik_ap_1", kind: "approval", sessionId: "S", updatedAt: s.f.now });
  for (const value of [s.f.accountId, s.f.loginSessionId, s.f.registrationId, s.f.bindingId, "private-", "allowed-once"]) {
    assert.equal((key + raw).includes(value), false);
  }
  const second = await s.boot();
  const snapshot = () => second.store.getSnapshot();
  const status = () => snapshot().pendingSettlements[approvalKey("ap_1")].status;
  assert.equal(status(), "closed-unconfirmed");
  assert.equal(snapshot().pending[0].answerable, false);
  await assert.rejects(second.answer(), { code: "interaction/unavailable" });
  const overview = await second.store.readHostOverview({ hostId: s.f.verifiedBinding.hostId, registrationId: s.f.registrationId,
    signal: new AbortController().signal });
  assert.equal(overview.pendingItems[0].status, "check");
  assert.equal(JSON.stringify(overview).includes(operationId), false);
  s.items = [];
  for (const patch of [{ operationId: id("bop_") }, { sessionId: "other" }, { status: "unknown" }, { status: "intent" },
    { status: "failed" }, { messageId: "different-business" }, { error: "operation/conflict" }, { pendingId: "unexpected" }]) {
    s.result = () => ok({ ...s.evidence, operationId, ...patch });
    await second.store.refreshPending();
    assert.equal(status(), "closed-unconfirmed");
    assert.equal(s.storage.rows.size, 1);
  }
  s.result = () => ok({ ...s.evidence, operationId });
  await second.store.refreshPending();
  assert.equal(status(), "settled");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.storage.rows.size, 0);
  const queries = s.calls.filter(call => call.method === "session/operation/get");
  assert.equal(queries.length, 10);
  for (const row of queries) assert.deepEqual(row.args, { operationId });
  assert.equal(s.calls.filter(call => call.method.endsWith("/respond")).length, 1);
});

test("CET-031: queued questions persist no answer, unsupported and exclusive hosts retain their locks without querying", async t => {
  for (const shared of [false, true]) {
    const s = recoveryFixture(t, shared);
    if (shared) s.caps = s.caps.filter(cap => cap !== CAP_PLATFORM_SESSION_ACCESS);
    s.items = [makeQuestionItem({ createdAt: s.f.now, callId: "private-call" })];
    s.respond = () => ok({ submitted: true, settleState: "queued" });
    const first = await s.boot();
    const answer = { kind: "question", answers: [{ id: "q1", selected: ["canary"], custom: "private-answer" }] };
    await first.store.respondPending("S", "q_1", answer);
    assert.equal(s.storage.rows.size, 1);
    assert.doesNotMatch(JSON.stringify([...s.storage.rows]), /private-|canary|选择部署环境/);
    first.store.disconnect();
    const second = await s.boot();
    const receipt = second.store.getSnapshot().pendingSettlements[questionKey("q_1")];
    assert.equal(receipt.status, "closed-unconfirmed");
    assert.match(receipt.detail, /电脑端核实/);
    await assert.rejects(second.store.respondPending("S", "q_1", answer), { code: "interaction/unavailable" });
    assert.equal(s.calls.filter(call => call.method === "session/operation/get").length, 0);
    assert.equal(s.calls.filter(call => call.method.endsWith("/respond")).length, 1);
    second.transport.sockets[0].push({ t: "interaction/closed", sessionId: "S", pendingId: "q_1", interactionKey: "ik_q_1",
      kind: "question", reason: "settled", external: true, at: s.f.now });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.storage.rows.size, 0);
    assert.equal(second.store.getSnapshot().pendingSettlements[questionKey("q_1")].status, "external");
  }
});

test("CET-031: a revoked or unlisted session cannot recover a pending operation or publish its late proof", async t => {
  const s = recoveryFixture(t);
  const first = await s.boot();
  await assert.rejects(first.answer(), { code: "operation/unknown" });
  first.store.disconnect();
  s.sessions = [{ sessionId: "other" }];
  const other = await connectShared(t, s.f, { pendingOperations: new PendingOperations(s.storage), rpc: ({ method }) => {
    if (method === "host/info") return ok({ caps: s.caps });
    if (method === "session/list") return ok({ items: s.sessions });
    if (method === "pending/list") return ok({ items: [] });
    throw new Error(method);
  } });
  await other.store.refreshPending();
  assert.deepEqual(other.store.getSnapshot().pendingSettlements, {});
  assert.equal(s.storage.rows.size, 1);
  other.store.disconnect();
  s.sessions = [{ sessionId: "S" }];
  const second = await s.boot();
  const started = Promise.withResolvers();
  const result = Promise.withResolvers();
  s.result = operationId => { started.resolve(operationId); return result.promise; };
  const refresh = second.store.refreshPending();
  const operationId = await started.promise;
  second.transport.sockets[0].push({ t: "session/access/revoked", sessionId: "S" });
  result.resolve(ok({ ...s.evidence, operationId }));
  await refresh;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(second.store.getSnapshot().pendingSettlements, {});
  assert.equal(s.storage.rows.size, 0);
});

test("CET-031: damaged or unwritable secure storage blocks dispatch, retirement clears only its scope", async t => {
  const s = recoveryFixture(t);
  const set = s.storage.set;
  s.storage.set = async () => { throw new Error("storage write failed"); };
  const first = await s.boot();
  await assert.rejects(first.answer(), { code: "interaction/storage" });
  assert.equal(s.calls.some(call => call.method.endsWith("/respond")), false);
  s.storage.set = set;
  await assert.rejects(first.answer(), { code: "operation/unknown" });
  const scope = first.store.getSnapshot().active;
  first.store.disconnect();
  const [key] = s.storage.rows.keys();
  s.storage.rows.set(key, "malformed");
  const second = await s.boot();
  assert.equal(second.store.getSnapshot().pending[0].answerable, false);
  await assert.rejects(second.answer(), { code: "interaction/storage" });
  assert.equal(s.calls.filter(call => call.method.endsWith("/respond")).length, 1);
  await second.pendingOperations.retireScope({ ...scope, accountId: id("acc_") });
  assert.equal(s.storage.rows.size, 1);
  await second.pendingOperations.retireScope(scope);
  assert.equal(s.storage.rows.size, 0);
  s.storage.rows.set(key, "malformed");
  s.storage.rows.set("unrelated", "preserve");
  await second.pendingOperations.retireLogin();
  assert.deepEqual([...s.storage.rows], [["unrelated", "preserve"]]);
});

test("CET-031: a replacement interaction or conflicting answer cannot settle or unlock the original approval", async t => {
  const s = recoveryFixture(t);
  const first = await s.boot();
  await assert.rejects(first.answer(), { code: "operation/unknown" });
  first.store.disconnect();
  s.items = [{ ...s.approval, interactionKey: "replacement" }];
  s.result = operationId => ok({ ...s.evidence, operationId });
  const second = await s.boot();
  const status = () => second.store.getSnapshot().pendingSettlements[approvalKey("ap_1")].status;
  assert.equal(status(), "closed-unconfirmed");
  assert.equal(s.calls.some(call => call.method === "session/operation/get"), false);
  second.transport.sockets[0].push({ t: "interaction/closed", sessionId: "S", kind: "approval", pendingId: "ap_1",
    interactionKey: "replacement", reason: "settled", at: s.f.now });
  assert.equal(status(), "closed-unconfirmed");
  s.items = [s.approval];
  s.result = operationId => ok({ ...s.evidence, operationId, status: "failed", error: "operation/conflict" });
  await second.store.refreshPending();
  assert.equal(status(), "conflict");
  await assert.rejects(second.answer(), { code: "interaction/conflict" });
  assert.equal(s.calls.filter(call => call.method.endsWith("/respond")).length, 1);
  assert.equal(s.storage.rows.size, 1);
});
