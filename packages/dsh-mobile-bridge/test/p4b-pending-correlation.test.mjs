import { afterTaskHandles, coordinates, taskContext, taskEnvironments, taskReadWorkspaces, taskRegistry, taskSession, taskWorkspace } from "./fixtures/task-environment.mjs";
import assert from "node:assert/strict";
import { randomBytes, sign, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BOT_DSH_PATH,
  BOT_TASK_PATH,
  BRIDGE_CAPABILITIES,
  CAP_PENDING_INTERACTION_KEY,
  botTaskProofSigningBytes,
  botTaskSigningBytes,
  parseBotTaskPendingResponse,
  platformSigningBytes,
} from "@dsh-mobile/protocol";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { Bridge } from "../src/bridge.ts";
import { PendingManager } from "../src/pending.ts";
import { PlatformPlane } from "../src/platform-plane.ts";
import { CordisTaskHost } from "../src/task-cordis-host.ts";
import { fixture, id, issuer, listener, nonce, origin, rpc, send } from "./bot-dsh-fixture.mjs";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";
import { trustBundleFor } from "./trust-fixture.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const denied = (err) => err?.code === "permission/denied";

function createPendingHarness(options = {}) {
  let currentNow = options.startNow ?? 1_700_000_000_000;
  const frames = [];
  const sent = [];
  let ownerOk = true;
  const manager = new PendingManager({
    activeAgent: id => ({id,session:{id}}),
    owner: { respond: options.ownerImpl ?? (async () => ({ ok: ownerOk })) },
    userQuestions: { answer: options.answerImpl ?? (() => true) },
    sessions: {
      projections: async () => ({ kind: "sequenced", asOfSeq: 10, values: { userQuestions: { active: [], settled: [] } } }),
      resolveAgent: async () => ({ id: "s1" }),
      page: options.pageImpl ?? (async () => ({ records: [], hasMore: false })),
    },
    broadcast: (frame, sessionId) => frames.push({ frame, sessionId }),
    sendTo: (connection, frame) => sent.push({ connection, frame }),
    log: () => undefined,
    now: () => currentNow,
    cancelGraceMs: options.cancelGraceMs ?? 15,
  });
  return {
    manager,
    frames,
    sent,
    now: () => currentNow,
    advance(ms) { currentNow += ms; },
    setNow(ts) { currentNow = ts; },
    setOwnerOk(v) { ownerOk = v; },
  };
}

async function createTaskPlaneFixture(t, { taskDiscovery = true, taskWrites = false, taskInteractions = true } = {}) {
  const base = await fixture(t, false, false);
  const dataDir = mkdtempSync(join(tmpdir(), "bridge-p4b-plane-"));
  let trustedNow = base.now;
  let trusted = true;
  let verified = true;
  class P4bPlane extends PlatformPlane {
    hasDomainAuthority() { return verified; }
    time() { return { now: trustedNow, lastTrustedNow: base.now - 5000, trusted }; }
  }
  const plane = new P4bPlane({
    hostId: base.hostId,
    hostName: "P4B-Fixture",
    hostIdentity: {
      publicKey: base.host.raw,
      privateKey: base.host.privateKey.export({ type: "pkcs8", format: "der" }),
    },
    origin: "https://gateway.bot-dsh.example.com",
    platformId: issuer,
    dataDir,
    dshVersion: "fixture",
    bridgeVersion: "fixture",
    taskDiscovery,
    taskWrites,
    taskInteractions,
  });
  t.after(async () => {
    await plane.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  plane.trust.load();
  assert.equal(plane.trust.bootstrap(trustBundleFor(issuer, base.gateway.b64), verifyEd25519).ok, true);
  plane.authority.load({ freshOk: true });
  plane.healthy = true;
  const policy = base.plane.authority.effectivePolicy();
  plane.authority.mutate((draft) => {
    draft.policy = structuredClone(policy);
    draft.policyRevision = policy.policyRevision;
  });

  const pin = randomBytes(32);
  const wsOrigin = "wss://fixture.ts.net:8877";
  await plane.reportBusinessEndpoint(
    { socketUrl: wsOrigin + "/mobile/v3", tlsSpkiSha256B64: pin.toString("base64") },
    wsOrigin + BOT_DSH_PATH,
  );
  plane.hasCoordinatedTestAuthority = () => true;

  const actor = {
    platformId: issuer,
    nodeId: base.lease().payload.nodeId,
    accountId: base.accountId,
    threadId: "main",
    botId: "demo",
    spaceId: "space",
    deviceId: "device",
    deviceEpoch: 1,
    accountEpoch: base.authEpoch.account,
    nodeEpoch: base.authEpoch.node,
    botGrantEpoch: 1,
  };

  function makeTaskOffer(requestedCaps, {
    taskId = "task_1",
    scope = actor,
    capabilities,
    purpose,
    patch = {},
  } = {}) {
    const { signature: _sig, ...legacy } = base.lease(patch);
    const isDiscover = purpose === "discover" || (purpose === undefined && requestedCaps[0] === "task/discover");
    const caps = capabilities ?? (isDiscover ? ["task/discover"] : [...new Set(requestedCaps)]);
    const unsigned = {
      ...legacy,
      purpose: "bot-task-lease",
      payload: {
        ...legacy.payload,
        policyRevision: plane.authority.effectivePolicy().policyRevision,
        tlsSpkiSha256B64: pin.toString("base64url"),
        tailnetEndpoint: wsOrigin + BOT_TASK_PATH,
        capabilities: caps,
        requestedCaps,
        ...(isDiscover ? { purpose: "discover" } : { purpose: "task", taskId }),
        scopeDigest: taskHash(scope),
      },
    };
    return {
      t: "platform/task-offer",
      schemaVersion: 2,
      connectionNonce: nonce(),
      lease: {
        ...unsigned,
        signature: sign(null, botTaskSigningBytes(unsigned), base.gateway.privateKey).toString("base64url"),
      },
    };
  }

  return {
    ...base,
    plane,
    pin,
    wsOrigin,
    actor,
    makeTaskOffer,
    setTime(ts) { trustedNow = ts; },
    setTrusted(v) { trusted = v; },
    setVerified(v) { verified = v; },
  };
}

async function openTaskSocket(t, f, onRequest, offer) {
  const { open } = await listener(t, f, { tasks: true, onRequest });
  const socket = await open(BOT_TASK_PATH);
  const challenge = await send(socket, offer);
  assert.equal(challenge.t, "platform/task-challenge", JSON.stringify(challenge));
  const digest = taskHash(offer);
  assert.equal(
    verify(null, botTaskProofSigningBytes("host-proof", digest, challenge.nonce), f.host.publicKey, Buffer.from(challenge.hostProof, "base64url")),
    true,
  );
  const proof = sign(null, botTaskProofSigningBytes("bot-node-proof", digest, challenge.nonce), f.node.privateKey);
  const accepted = await send(socket, { t: "platform/task-hello", schemaVersion: 2, botNodeProof: proof.toString("base64url") });
  assert.deepEqual(accepted, { t: "platform/task-accepted", schemaVersion: 2 });
  return socket;
}

test("unique non-reusable interactionKey emitted across /mobile/v3 approval/question frames, pending/list, external settlement, revocation, and retirement", async (t) => {
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_PENDING_INTERACTION_KEY));
  let decidedAudit = { id: "audit-ext-1", outcome: "rejected" };
  const h = createPendingHarness({
    cancelGraceMs: 10,
    pageImpl: async () => ({
      records: [{ type: "event", event: { type: "approval/decided", seq: 41, time: h.now(), data: decidedAudit } }],
      hasMore: false,
    }),
  });
  t.after(() => h.manager.dispose());

  // 1. Approval occurrence #1 -> desktop-first/external settlement.
  h.manager.onSessionEvent("s1", { type: "approval/asked", seq: 40, time: h.now(), data: { id: "audit-ext-1", toolName: "bash", callId: "call-1" } });
  h.manager.onWaterfall({
    type: "waterfall",
    event: "approval/request",
    eventId: "evt-a1",
    agentId: "s1",
    request: { toolName: "bash", callId: "call-1", reason: "secret reason", displayReason: "run rm", expiresAt: h.now() + 60_000 },
  });
  const a1Frame = h.frames.find((x) => x.frame.t === "approval/request")?.frame;
  assert.ok(a1Frame);
  assert.match(a1Frame.interactionKey, /^ik_[0-9a-f-]{36}$/);
  assert.notEqual(a1Frame.interactionKey, a1Frame.pendingId);

  const a1Listed = h.manager.list().items[0];
  assert.equal(a1Listed.interactionKey, a1Frame.interactionKey);
  assert.equal(a1Listed.pendingId, a1Frame.pendingId);

  // Redelivery of same live eventId preserves pendingId and interactionKey.
  h.manager.onWaterfall({
    type: "waterfall",
    event: "approval/request",
    eventId: "evt-a1",
    agentId: "s1",
    request: { toolName: "bash", callId: "call-1" },
  });
  assert.equal(h.manager.list().items.length, 1);
  assert.equal(h.manager.list().items[0].interactionKey, a1Frame.interactionKey);

  // External settlement via desktop cancels waterfall; durable approval/decided settles it with same interactionKey.
  h.manager.onCancel("evt-a1");
  await sleep(60);
  const a1Closed = h.frames.find((x) => x.frame.t === "interaction/closed" && x.frame.pendingId === a1Frame.pendingId)?.frame;
  assert.ok(a1Closed);
  assert.equal(a1Closed.reason, "settled");
  assert.equal(a1Closed.external, true);
  assert.equal(a1Closed.interactionKey, a1Frame.interactionKey);
  assert.equal(a1Closed.sessionId, "s1");

  // 2. New approval occurrence #2 (even reusing same eventId/callId/sessionId after close) mints a brand-new interactionKey.
  h.manager.onWaterfall({
    type: "waterfall",
    event: "approval/request",
    eventId: "evt-a1",
    agentId: "s1",
    request: { toolName: "bash", callId: "call-1", expiresAt: h.now() + 10_000 },
  });
  const a2Item = h.manager.list().items[0];
  assert.match(a2Item.interactionKey, /^ik_[0-9a-f-]{36}$/);
  assert.notEqual(a2Item.interactionKey, a1Frame.interactionKey, "interactionKey must NEVER be reused after close");
  assert.notEqual(a2Item.pendingId, a1Frame.pendingId);

  // 3. Binding revocation + device revocation emit interactionKey on direct and broadcast interaction/closed frames.
  const connRevoked = { id: "conn-revoked", send: () => true };
  h.manager.onDeviceRevoked("dev-other", [connRevoked]);
  const directDeviceClose = h.sent.find((x) => x.connection.id === "conn-revoked")?.frame;
  assert.ok(directDeviceClose);
  assert.equal(directDeviceClose.t, "interaction/closed");
  assert.equal(directDeviceClose.reason, "revoked");
  assert.equal(directDeviceClose.interactionKey, a2Item.interactionKey);
  assert.equal(directDeviceClose.sessionId, "s1");

  const connBinding = { id: "conn-binding", send: () => true };
  h.manager.onBindingRevoked("b-other", [connBinding]);
  const directBindingClose = h.sent.find((x) => x.connection.id === "conn-binding")?.frame;
  assert.ok(directBindingClose);
  assert.equal(directBindingClose.reason, "revoked");
  assert.equal(directBindingClose.interactionKey, a2Item.interactionKey);
  assert.equal(directBindingClose.sessionId, "s1");

  // Shared-mode audience tracking + retireSession preserves interactionKey and sessionId.
  const sharedConn = { id: "conn-shared", send: () => true };
  h.manager.list(sharedConn, (sid) => sid === "s1");
  h.manager.retireSession("conn-shared", "s1");
  const retiredClose = h.sent.find((x) => x.connection.id === "conn-shared")?.frame;
  assert.ok(retiredClose);
  assert.equal(retiredClose.t, "interaction/closed");
  assert.equal(retiredClose.reason, "revoked");
  assert.equal(retiredClose.pendingId, a2Item.pendingId);
  assert.equal(retiredClose.interactionKey, a2Item.interactionKey);
  assert.equal(retiredClose.sessionId, "s1");

  // Answering and revoking that binding closes the record with interactionKey and sessionId.
  await h.manager.respond("d1", "b1", a2Item.pendingId, "approval", { value: "allowed-once" });
  h.manager.onBindingRevoked("b1", []);
  const a2Closed = h.frames.find((x) => x.frame.t === "interaction/closed" && x.frame.pendingId === a2Item.pendingId)?.frame;
  assert.ok(a2Closed);
  assert.equal(a2Closed.reason, "revoked");
  assert.equal(a2Closed.interactionKey, a2Item.interactionKey);
  assert.equal(a2Closed.sessionId, "s1");

  // 4. Timed question: open -> continued keeps same interactionKey -> settled keeps same interactionKey.
  h.manager.onWaterfall({
    type: "waterfall",
    event: "user-questions/request",
    eventId: "evt-q1",
    agentId: "s1",
    request: {
      questions: [{ id: "q1", question: "Secret prompt?", options: [{ label: "A" }, { label: "B" }] }],
      wait: { callId: "call-q1", timed: true },
    },
  });
  const q1Open = h.frames.find((x) => x.frame.t === "question/request" && x.frame.phase === "open")?.frame;
  assert.ok(q1Open);
  assert.match(q1Open.interactionKey, /^ik_[0-9a-f-]{36}$/);
  assert.notEqual(q1Open.interactionKey, q1Open.pendingId);
  assert.equal(h.manager.list().items[0].interactionKey, q1Open.interactionKey);

  h.manager.onSessionEvent("s1", {
    type: "tool/result",
    seq: 50,
    time: h.now(),
    data: { message: { toolCallId: "call-q1", content: [{ type: "text", text: JSON.stringify({ pending: true, callId: "call-q1" }) }] } },
  });
  const q1Continued = h.frames.find((x) => x.frame.t === "question/request" && x.frame.phase === "continued")?.frame;
  assert.ok(q1Continued);
  assert.equal(q1Continued.pendingId, q1Open.pendingId);
  assert.equal(q1Continued.interactionKey, q1Open.interactionKey);

  h.manager.onSessionEvent("s1", {
    type: "user/message",
    seq: 51,
    time: h.now(),
    data: {
      source: { kind: "user-question-reply", callId: "call-q1" },
      content: [{ type: "text", text: JSON.stringify({ answers: [{ id: "q1", selected: ["A"] }] }) }],
    },
  });
  const q1Closed = h.frames.find((x) => x.frame.t === "interaction/closed" && x.frame.pendingId === q1Open.pendingId)?.frame;
  assert.ok(q1Closed);
  assert.equal(q1Closed.reason, "settled");
  assert.equal(q1Closed.interactionKey, q1Open.interactionKey);
  assert.equal(q1Closed.sessionId, "s1");
});

test("taskPendingHints projects exact session only, maps all live/retained states, strips sensitive fields, and caps at 64 newest", (t) => {
  const h = createPendingHarness({ startNow: 1_700_000_000_000 });
  t.after(() => h.manager.dispose());

  // Seed a pending on another session s2 that must NEVER leak into s1.
  h.manager.onWaterfall({
    type: "waterfall",
    event: "approval/request",
    eventId: "evt-s2",
    agentId: "s2",
    request: { toolName: "bash", command: "cat /etc/shadow", reason: "s2-secret" },
  });

  // Live approval with expiresAt in the future -> open, then expired when clock advances.
  const exp = h.now() + 5_000;
  h.manager.onSessionEvent("s1", {
    type: "tool/call",
    seq: 1,
    time: h.now(),
    data: { name: "bash", callId: "c-exp", arguments: JSON.stringify({ command: "echo TOP_SECRET_CMD", diff: "--- a/secret\n+++ b/secret" }) },
  });
  h.manager.onWaterfall({
    type: "waterfall",
    event: "approval/request",
    eventId: "evt-exp",
    agentId: "s1",
    request: { toolName: "bash", callId: "c-exp", reason: "SECRET_REASON", displayReason: "SECRET_DISPLAY", expiresAt: exp },
  });
  const liveApproval = h.manager.list().items.find((i) => i.sessionId === "s1");
  assert.ok(liveApproval);

  const openRes = h.manager.taskPendingHints("task_1", "s1");
  assert.deepEqual(parseBotTaskPendingResponse(openRes), openRes);
  assert.equal(openRes.hints.length, 1);
  assert.deepEqual(openRes.hints[0], {
    taskId: "task_1",
    sessionId: "s1",
    kind: "approval",
    interactionKey: liveApproval.interactionKey,
    state: "open",
    expiresAt: exp,
  });
  const wireText = JSON.stringify(openRes);
  for (const forbidden of [liveApproval.pendingId, "TOP_SECRET_CMD", "SECRET_REASON", "SECRET_DISPLAY", "bash", "s2-secret", "s2", "diff"]) {
    assert.equal(wireText.includes(forbidden), false, `wire response must not contain ${forbidden}`);
  }

  // Advance clock past expiresAt -> live record immediately projects as "expired".
  h.setNow(exp);
  const expiredRes = h.manager.taskPendingHints("task_1", "s1");
  assert.equal(expiredRes.hints[0].state, "expired");
  assert.equal(expiredRes.hints[0].interactionKey, liveApproval.interactionKey);

  // Verify every closedReason mapping in retained records.
  const reasons = [
    ["settled", "settled"],
    ["expired", "expired"],
    ["revoked", "revoked"],
    ["cancelled", "cancelled"],
    ["turn-ended", "cancelled"],
    ["host-restarted", "cancelled"],
    ["bridge-restarted", "cancelled"],
    ["failed", "cancelled"],
    ["closed-unconfirmed", "cancelled"],
  ];
  const expectedByKey = new Map();
  for (let i = 0; i < reasons.length; i++) {
    const [closedReason, expectedState] = reasons[i];
    h.advance(100);
    h.manager.onWaterfall({
      type: "waterfall",
      event: "approval/request",
      eventId: `evt-reason-${i}`,
      agentId: "s1",
      request: { toolName: "bash", reason: `reason-${i}` },
    });
    const rec = [...h.manager.live.values()].find((r) => r.eventId === `evt-reason-${i}`);
    h.manager.close(rec, closedReason, { external: false });
    expectedByKey.set(rec.interactionKey, expectedState);
  }
  const mapped = h.manager.taskPendingHints("task_1", "s1");
  for (const [key, expectedState] of expectedByKey) {
    const found = mapped.hints.find((hint) => hint.interactionKey === key);
    assert.ok(found, `missing hint for ${key}`);
    assert.equal(found.state, expectedState);
  }

  // Verify 64-hint cap with live prioritized before retained (newest retained first).
  for (let i = 0; i < 70; i++) {
    h.advance(10);
    h.manager.onWaterfall({
      type: "waterfall",
      event: "approval/request",
      eventId: `evt-cap-${i}`,
      agentId: "s1",
      request: { toolName: "bash" },
    });
    const rec = [...h.manager.live.values()].find((r) => r.eventId === `evt-cap-${i}`);
    h.manager.close(rec, "settled", { external: false });
  }
  const capped = h.manager.taskPendingHints("task_1", "s1");
  assert.deepEqual(parseBotTaskPendingResponse(capped), capped);
  assert.equal(capped.hints.length, 64);
  assert.equal(capped.hints[0].interactionKey, liveApproval.interactionKey, "live records must be prioritized ahead of retained");
  const newestRetained = [...h.manager.retained.values()].at(-1);
  assert.equal(capped.hints[1].interactionKey, newestRetained.interactionKey, "retained records must be sorted newest first");
});

test("PlatformPlane taskInteractions gates task/pending independently of taskWrites (default OFF)", async (t) => {
  // 1. Default taskInteractions=false rejects task/pending and omits it from botTaskCapabilities.
  const disabled = await createTaskPlaneFixture(t, { taskDiscovery: true, taskWrites: false, taskInteractions: false });
  let capsDisabled;
  disabled.plane.control.registerHost = async (req) => { capsDisabled = req.botTaskCapabilities; return {}; };
  await disabled.plane.registerHost();
  assert.deepEqual(capsDisabled, ["task/discover"]);
  assert.equal(disabled.plane.createBotDshHandshake(true).offer(disabled.makeTaskOffer(["task/pending"])).code, "permission/denied");

  // 2. taskDiscovery=true, taskWrites=false, taskInteractions=true advertises task/pending, accepts task/pending lease, rejects all writes and v1.
  const ro = await createTaskPlaneFixture(t, { taskDiscovery: true, taskWrites: false, taskInteractions: true });
  let capsRo;
  ro.plane.control.registerHost = async (req) => { capsRo = req.botTaskCapabilities; return {}; };
  await ro.plane.registerHost();
  assert.deepEqual(capsRo, ["task/discover", "task/pending"]);

  assert.equal(ro.plane.createBotDshHandshake(true).offer(ro.makeTaskOffer(["task/pending"])).t, "platform/task-challenge");
  assert.equal(ro.plane.createBotDshHandshake(true).offer(ro.makeTaskOffer(["task/discover"])).t, "platform/task-challenge");
  for (const writeMethod of ["task/bind", "task/submit", "task/status", "task/context/put"]) {
    assert.equal(ro.plane.createBotDshHandshake(true).offer(ro.makeTaskOffer([writeMethod])).code, "permission/denied", writeMethod);
  }
  assert.equal(
    ro.plane.createBotDshHandshake(true).offer(ro.makeTaskOffer(["task/pending", "task/status"])).code,
    "permission/denied",
    "compound lease must be rejected",
  );
  assert.equal(ro.plane.createBotDshHandshake(false).offer(ro.offer()).code, "permission/denied", "v1 stays excluded in task mode");
});

test("rolling-upgrade Gateway compatibility: HTTP 400 on task/pending retries without task/pending, downgrades taskInteractionsActive, and recovers once Gateway upgrades", async (t) => {
  // 1. Real PlatformControlClient transport: pre-P4-B Gateway rejects "task/pending" with HTTP 400 request/invalid.
  for (const taskWrites of [false, true]) {
    const f = await createTaskPlaneFixture(t, { taskDiscovery: true, taskWrites, taskInteractions: true });
    let gatewaySupportsPending = false;
    const attempts = [];
    const response = (status, body) => ({ status, text: JSON.stringify(body), headers: {}, json: () => body });
    f.plane.control.transport = {
      origin,
      async send(req) {
        if (req.path === "/api/v1/auth/challenges") {
          const { bodyDigest, path } = JSON.parse(req.body);
          return response(201, {
            schemaVersion: 1, challengeId: id("ch_"), nonce: nonce(), purpose: "host-register", issuer: f.hostId,
            audience: { kind: "platform", platformId: issuer }, subject: null, loginSessionId: null, leaseId: null, bindingId: null,
            origin, method: "POST", path, bodyDigest, connectionNonce: null, issuedAt: f.now - 100, expiresAt: f.now + 10_000,
          });
        }
        const body = JSON.parse(req.body);
        const proof = JSON.parse(Buffer.from(req.headers["X-Platform-Proof"], "base64url").toString());
        assert.equal(proof.payload.challenge.bodyDigest, sha256Hex(req.body));
        assert.equal(verify(null, platformSigningBytes(proof), f.host.publicKey, Buffer.from(proof.signature, "base64url")), true);
        attempts.push({ caps: body.botTaskCapabilities, challengeId: proof.payload.challenge.challengeId, endpoint: body.botTaskEndpoint });
        if (!gatewaySupportsPending && body.botTaskCapabilities?.includes("task/pending")) {
          return response(400, { error: "request/invalid" });
        }
        return response(202, { approval: "approved", hostId: f.hostId });
      },
    };

    const reg = await f.plane.registerHost();
    assert.equal(reg.approval, "approved");
    assert.equal(attempts.length, 2, "must retry once without task/pending");
    assert.notEqual(attempts[0].challengeId, attempts[1].challengeId, "retry must carry a fresh host proof");
    const expectedBase = taskWrites
      ? ["task/discover", "task/bind", "task/submit", "task/status", "task/context/put"]
      : ["task/discover"];
    assert.deepEqual(attempts[0].caps, [...expectedBase, "task/pending"]);
    assert.deepEqual(attempts[1].caps, expectedBase);
    assert.equal(attempts[1].endpoint, f.wsOrigin + BOT_TASK_PATH);

    // After downgrade, taskLeaseValid refuses task/pending while keeping task/discover (and writes if enabled) working.
    assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer(["task/pending"])).code, "permission/denied");
    assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer(["task/discover"])).t, "platform/task-challenge");
    if (taskWrites) {
      assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer(["task/submit"])).t, "platform/task-challenge");
    }

    // Once Gateway upgrades to P4-B, a subsequent registerHost re-enables task/pending cleanly.
    gatewaySupportsPending = true;
    const upgraded = await f.plane.registerHost();
    assert.equal(upgraded.approval, "approved");
    assert.deepEqual(attempts[2].caps, [...expectedBase, "task/pending"]);
    assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer(["task/pending"])).t, "platform/task-challenge");
  }

  // 2. Standalone taskInteractions=true (without taskDiscovery/taskWrites): retry omits botTaskEndpoint/botTaskCapabilities instead of sending [].
  const solo = await createTaskPlaneFixture(t, { taskDiscovery: false, taskWrites: false, taskInteractions: true });
  const soloBodies = [];
  solo.plane.control.registerHost = async (req) => {
    soloBodies.push(req);
    if (req.botTaskCapabilities?.includes("task/pending")) {
      throw new Error('control: host registration failed (400) {"error":"request/invalid"}');
    }
    return { approval: "approved", hostId: solo.hostId };
  };
  assert.equal((await solo.plane.registerHost()).approval, "approved");
  assert.equal(soloBodies.length, 2);
  assert.deepEqual(soloBodies[0].botTaskCapabilities, ["task/pending"]);
  assert.equal("botTaskCapabilities" in soloBodies[1], false);
  assert.equal("botTaskEndpoint" in soloBodies[1], false);
  assert.equal(solo.plane.createBotDshHandshake(true).offer(solo.makeTaskOffer(["task/pending"])).code, "permission/denied");

  // 3. Non-400 errors (e.g. HTTP 503) must NOT retry or downgrade taskInteractionsActive.
  const transient = await createTaskPlaneFixture(t, { taskDiscovery: true, taskWrites: false, taskInteractions: true });
  let calls = 0;
  transient.plane.control.registerHost = async () => {
    calls += 1;
    throw new Error("control: host registration failed (503) unavailable");
  };
  await assert.rejects(transient.plane.registerHost(), /\(503\)/);
  assert.equal(calls, 1);
  assert.equal(transient.plane.createBotDshHandshake(true).offer(transient.makeTaskOffer(["task/pending"])).t, "platform/task-challenge");
});

test("TLS /mobile/bot-v2 task/pending works with taskWrites=false, tracks open->continued->settled/expired/revoked, and strictly rejects approval/question respond", { timeout: 10_000 }, async (t) => {
  const f = await createTaskPlaneFixture(t, { taskDiscovery: true, taskWrites: false, taskInteractions: true });
  const h = createPendingHarness({ startNow: f.now });
  t.after(() => h.manager.dispose());

  const bridge = new Bridge(
    { get: () => undefined },
    {},
    {
      taskWrites: false,
      now: () => f.plane.time().now,
      taskBindingVerifier: (actor, taskId, sessionId) =>
        actor.accountId === f.actor.accountId && actor.nodeId === f.actor.nodeId && taskId === "task_1" && sessionId === "s1",
    },
  );
  bridge.workspaces = taskReadWorkspaces;
  bridge.pending = h.manager;

  const socket = await openTaskSocket(
    t,
    f,
    (scope, frame) => {
      assert.equal(scope.taskWrites, false);
      return bridge.handleTaskRequest(scope, frame);
    },
    f.makeTaskOffer(["task/pending"], { taskId: "task_1" }),
  );

  const validArgs = { taskId: "task_1", sessionId: "s1", bindingRevision: 1, scope: f.actor };

  // Initially empty hints.
  const emptyRes = await rpc(socket, "task/pending", validArgs);
  assert.equal(emptyRes.ok, true, JSON.stringify(emptyRes));
  assert.deepEqual(parseBotTaskPendingResponse(emptyRes.value), emptyRes.value);
  assert.deepEqual(emptyRes.value.hints, []);

  // Open a timed question on s1 AND an unrelated approval on s_other (must never leak).
  h.manager.onWaterfall({
    type: "waterfall",
    event: "approval/request",
    eventId: "evt-other",
    agentId: "s_other",
    request: { toolName: "bash", reason: "other-session-secret" },
  });
  h.manager.onWaterfall({
    type: "waterfall",
    event: "user-questions/request",
    eventId: "evt-q-live",
    agentId: "s1",
    request: {
      questions: [{ id: "q1", question: "NEVER_LEAK_QUESTION_TEXT", options: [{ label: "Yes" }] }],
      wait: { callId: "call-q-live", timed: true },
    },
  });
  const v3Question = h.manager.list().items.find((i) => i.sessionId === "s1");
  assert.ok(v3Question);

  // State: open.
  const rOpen = await rpc(socket, "task/pending", validArgs);
  assert.equal(rOpen.ok, true);
  assert.equal(rOpen.value.hints.length, 1);
  assert.deepEqual(rOpen.value.hints[0], {
    taskId: "task_1",
    sessionId: "s1",
    kind: "question",
    interactionKey: v3Question.interactionKey,
    state: "open",
  });
  assert.equal(JSON.stringify(rOpen.value).includes("NEVER_LEAK_QUESTION_TEXT"), false);
  assert.equal(JSON.stringify(rOpen.value).includes(v3Question.pendingId), false);
  assert.equal(JSON.stringify(rOpen.value).includes("s_other"), false);

  // State: open -> continued.
  h.manager.onSessionEvent("s1", {
    type: "tool/result",
    seq: 10,
    time: h.now(),
    data: { message: { toolCallId: "call-q-live", content: [{ type: "text", text: JSON.stringify({ pending: true, callId: "call-q-live" }) }] } },
  });
  const rContinued = await rpc(socket, "task/pending", validArgs);
  assert.equal(rContinued.ok, true);
  assert.equal(rContinued.value.hints[0].interactionKey, v3Question.interactionKey);
  assert.equal(rContinued.value.hints[0].state, "continued");

  // State: continued -> settled.
  h.manager.onSessionEvent("s1", {
    type: "user/message",
    seq: 11,
    time: h.now(),
    data: {
      source: { kind: "user-question-reply", callId: "call-q-live" },
      content: [{ type: "text", text: JSON.stringify({ answers: [{ id: "q1", selected: ["Yes"] }] }) }],
    },
  });
  const rSettled = await rpc(socket, "task/pending", validArgs);
  assert.equal(rSettled.ok, true);
  assert.equal(rSettled.value.hints[0].interactionKey, v3Question.interactionKey);
  assert.equal(rSettled.value.hints[0].state, "settled");

  // Approval -> expired & revoked transitions.
  const expAt = h.now() + 2_000;
  h.manager.onWaterfall({
    type: "waterfall",
    event: "approval/request",
    eventId: "evt-a-exp",
    agentId: "s1",
    request: { toolName: "bash", command: "SECRET_RM", expiresAt: expAt },
  });
  const aExp = h.manager.list().items.find((i) => i.sessionId === "s1");
  h.setNow(expAt);
  const rExp = await rpc(socket, "task/pending", validArgs);
  assert.equal(rExp.ok, true);
  assert.equal(rExp.value.hints.find((x) => x.interactionKey === aExp.interactionKey)?.state, "expired");

  h.manager.onWaterfall({
    type: "waterfall",
    event: "approval/request",
    eventId: "evt-a-rev",
    agentId: "s1",
    request: { toolName: "bash" },
  });
  const aRev = h.manager.list().items.find((i) => i.sessionId === "s1" && i.pendingId !== aExp.pendingId);
  await h.manager.respond("d1", "b1", aRev.pendingId, "approval", { value: "allowed-once" });
  h.manager.onBindingRevoked("b1", []);
  const rRev = await rpc(socket, "task/pending", validArgs);
  assert.equal(rRev.ok, true);
  assert.equal(rRev.value.hints.find((x) => x.interactionKey === aRev.interactionKey)?.state, "revoked");

  // approval/respond and question/respond MUST stay strictly rejected on /mobile/bot-v2!
  for (const forbidden of ["approval/respond", "question/respond", "pending/list", "task/submit", "task/bind", "task/status"]) {
    const res = await rpc(socket, forbidden, forbidden === "approval/respond"
      ? { pendingId: aExp.pendingId, value: "allowed-once" }
      : forbidden === "question/respond"
        ? { pendingId: v3Question.pendingId, answers: [{ id: "q1", selected: ["Yes"] }] }
        : validArgs);
    assert.equal(res.ok, false, `${forbidden} must be rejected on /mobile/bot-v2`);
    assert.equal(res.error.code, "permission/denied", forbidden);
  }

  // Strict arg validation on task/pending over the wire.
  const badWireArgs = [
    { ...validArgs, taskId: "task_other" },
    { ...validArgs, sessionId: "bad session id" },
    { ...validArgs, bindingRevision: 0 },
    { ...validArgs, bindingRevision: "1" },
    { ...validArgs, extra: true },
    { taskId: "task_1", sessionId: "s1", scope: f.actor },
    { ...validArgs, scope: { ...f.actor, deviceId: "tampered" } },
    { ...validArgs, scope: { ...f.actor, threadId: "group:1" } },
  ];
  for (const input of badWireArgs) {
    const res = await rpc(socket, "task/pending", input);
    assert.equal(res.ok, false, JSON.stringify(input));
    assert.equal(res.error.code, "permission/denied");
  }

  // Non-canonical / non-plain args rejected directly by handleTaskRequest.
  const pendingLease = f.makeTaskOffer(["task/pending"], { taskId: "task_1" }).lease;
  const directScope = { taskWrites: false, accountId: f.actor.accountId, nodeId: f.actor.nodeId, taskLease: pendingLease, authorize() {} };
  for (const bad of [null, [], { ...validArgs, bindingRevision: -1 }, { ...validArgs, bindingRevision: 1.5 }, Object.assign(Object.create({ inherited: 1 }), validArgs)]) {
    await assert.rejects(
      bridge.handleTaskRequest(directScope, { id: "bad", method: "task/pending", args: bad }),
      denied,
    );
  }
});

test("Bridge.capabilities() advertises CAP_PENDING_INTERACTION_KEY and Bridge.startPlatformPlane wires taskInteractions when taskModeActive & pending exist", async (t) => {
  const f = await createTaskPlaneFixture(t, { taskDiscovery: true, taskWrites: false, taskInteractions: true });
  const h = createPendingHarness({ startNow: f.now });
  t.after(() => h.manager.dispose());

  // Verify exclusive and shared capabilities both advertise pending/interaction-key.
  const capBridge = new Bridge({ get: () => undefined }, {});
  assert.ok(capBridge.capabilities().includes(CAP_PENDING_INTERACTION_KEY));
  assert.ok(capBridge.platformCapabilities(false).includes(CAP_PENDING_INTERACTION_KEY));
  assert.ok(capBridge.platformCapabilities(true).includes(CAP_PENDING_INTERACTION_KEY));

  // Verify Bridge with platformTaskDiscoveryEnabled=true & platformTaskWritesEnabled omitted (default OFF)
  // constructs PlatformPlane with taskInteractions=true and taskWrites=false.
  const dir = mkdtempSync(join(tmpdir(), "bridge-p4b-start-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  const roBridge = new Bridge(
    { get: () => undefined, logger: { info() {}, warn() {}, error() {} } },
    {
      dataDir: dir,
      platformOrigin: "https://gateway.bot-dsh.example.com",
      platformId: issuer,
      platformControlEnabled: false,
      platformTaskDiscoveryEnabled: true,
    },
    {
      transport: {
        origin: "https://gateway.bot-dsh.example.com",
        async send() { return { status: 503, text: "{}", headers: {}, json: () => ({}) }; },
      },
      now: () => f.now,
    },
  );
  roBridge.hostId = f.hostId;
  roBridge.hostName = "RO-Host";
  roBridge.hostIdentity = {
    publicKey: f.host.raw,
    privateKey: f.host.privateKey.export({ type: "pkcs8", format: "der" }),
  };
  roBridge.pending = h.manager;
  const plane = await roBridge.startPlatformPlane();
  assert.ok(plane);
  t.after(() => plane.stop());
  assert.equal(plane.taskDiscovery, true);
  assert.equal(plane.taskWrites, false, "taskWrites must stay default OFF");
  assert.equal(plane.taskInteractions, true, "taskInteractions must be enabled when taskModeActive && pending exists");
});

test("handleTaskRequest rejects approval/respond and question/respond even when taskWrites=true, and enforces post-call scope.authorize()", async (t) => {
  const f = await createTaskPlaneFixture(t, { taskDiscovery: true, taskWrites: true, taskInteractions: true });
  const h = createPendingHarness({ startNow: f.now });
  t.after(() => h.manager.dispose());

  const adapter = { async run() { return { requestId: "r", phase: "accepted", sessionId: "s1" }; } };
  const bridge = new Bridge(
    { get: () => undefined },
    {},
    {
      taskWrites: true,
      now: () => f.plane.time().now,
      taskBindingVerifier: (_actor, taskId, sessionId) => taskId === "task_1" && sessionId === "s1",
    },
    undefined,
    adapter,
  );
  bridge.workspaces = taskReadWorkspaces;
  bridge.pending = h.manager;

  // approval/respond and question/respond rejected even with taskWrites=true and task/submit lease.
  const submitLease = f.makeTaskOffer(["task/submit"], { taskId: "task_1" }).lease;
  for (const method of ["approval/respond", "question/respond"]) {
    await assert.rejects(
      bridge.handleTaskRequest(
        { taskWrites: true, accountId: f.actor.accountId, nodeId: f.actor.nodeId, taskLease: submitLease, authorize() {} },
        { id: "req", method, args: { pendingId: "p_1", value: "allowed-once", answers: [] } },
      ),
      denied,
    );
  }

  // task/pending rejected when lease requestedCaps is task/submit or discover.
  const validArgs = { taskId: "task_1", sessionId: "s1", bindingRevision: 1, scope: f.actor };
  for (const wrongLease of [submitLease, f.makeTaskOffer(["task/discover"]).lease]) {
    await assert.rejects(
      bridge.handleTaskRequest(
        { taskWrites: true, accountId: f.actor.accountId, nodeId: f.actor.nodeId, taskLease: wrongLease, authorize() {} },
        { id: "req", method: "task/pending", args: validArgs },
      ),
      denied,
    );
  }

  // Post-compute scope.authorize() revokes before returning hints.
  const pendingLease = f.makeTaskOffer(["task/pending"], { taskId: "task_1" }).lease;
  let checks = 0;
  await assert.rejects(
    bridge.handleTaskRequest(
      {
        taskWrites: false,
        accountId: f.actor.accountId,
        nodeId: f.actor.nodeId,
        taskLease: pendingLease,
        authorize() { if (++checks === 2) throw new Error("revoked-mid-call"); },
      },
      { id: "req", method: "task/pending", args: validArgs },
    ),
    /revoked-mid-call/,
  );
  assert.equal(checks, 2);
});

test("task/pending fails closed when neither cordisTaskHost nor taskBindingVerifier authorizes the session", async (t) => {
  const f = await createTaskPlaneFixture(t, { taskDiscovery: true, taskWrites: false, taskInteractions: true });
  const h = createPendingHarness({ startNow: f.now });
  t.after(() => h.manager.dispose());
  h.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-fc", agentId: "s1", request: { toolName: "bash" } });

  const pendingLease = f.makeTaskOffer(["task/pending"], { taskId: "task_1" }).lease;
  const scope = { taskWrites: false, accountId: f.actor.accountId, nodeId: f.actor.nodeId, taskLease: pendingLease, authorize() {} };
  const frame = { id: "req", method: "task/pending", args: { taskId: "task_1", sessionId: "s1", bindingRevision: 1, scope: f.actor } };

  // No cordisTaskHost and no taskBindingVerifier -> fail closed!
  const noVerifier = new Bridge({ get: () => undefined }, {}, { taskWrites: false, now: () => f.now });
  noVerifier.workspaces = taskReadWorkspaces;
  noVerifier.pending = h.manager;
  await assert.rejects(noVerifier.handleTaskRequest(scope, frame), denied);

  // Verifier returning false or non-boolean truthy value -> fail closed!
  for (const returnVal of [false, 1, "yes", undefined]) {
    const badVerifier = new Bridge({ get: () => undefined }, {}, { taskWrites: false, now: () => f.now, taskBindingVerifier: () => returnVal });
    badVerifier.workspaces = taskReadWorkspaces;
    badVerifier.pending = h.manager;
    await assert.rejects(badVerifier.handleTaskRequest(scope, frame), denied);
  }
});

test("CordisTaskHost binding gate isolates task/pending to active non-withdrawn bound/resumed sessions only", async (t) => {
  const f = await createTaskPlaneFixture(t, { taskDiscovery: true, taskWrites: false, taskInteractions: true });
  const dir = mkdtempSync(join(tmpdir(), "bridge-p4b-cordis-"));
  const h = createPendingHarness({ startNow: f.now });
  afterTaskHandles(t, () => {
    h.manager.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  const wsSessions = ["s_private", "s_resumed"];
  const agents = new Map();
  function attach(id) {
    const events = [];
    const session = { ...taskSession(id), id, inheritedEventCount: 0, get seq() { return events.length; }, snapshotEvents: () => structuredClone(events) };
    agents.set(id, { id, session, events, status: "idle", inbox: { nextTurn: [], nextStep: [] } });
  }
  wsSessions.forEach(attach);
  let liveGrant = 8;
  const host = new CordisTaskHost({
    host: taskContext({get:id=>agents.get(id)?.session}),
    taskEnvironments, agents: () => agents,
    dbPath: join(dir, "task-host.sqlite"),
    hostId: f.hostId,
    sessionController: {
      async create({ sessionId }) {
        wsSessions.push(sessionId);
        attach(sessionId);
        return { sessionId };
      },
      async prompt({ sessionId, requestId, content }) {
        const agent = agents.get(sessionId);
        const list = agent.events;
        const append = (type, data) => list.push({ type, seq: list.length, time: f.now, data });
        const message = { id: `m_${list.length}`, role: "user", source: { kind: "user", rpcId: requestId }, content };
        append("agent/inbox/spliced", { target: "next-turn", start: 0, inserted: [message] });
        append("turn/start", { turn: 1 });
        append("agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
        append("user/message", message);
        agent.status = "running";
        return { accepted: true };
      },
      async cancel() { return { accepted: true }; },
    },
    sessions: () => ({
      get: sid => agents.get(sid)?.session,
      async flush(session) { return agents.get(session.id)?.session === session; },
    }),
    workspaceRegistry: () => taskRegistry([taskWorkspace('ws1',wsSessions)]),
    authorityReady: () => true,
    time: () => ({ now: f.now, trusted: true }),
    grant: (acc, node) => (acc === f.actor.accountId && node === f.actor.nodeId ? liveGrant : undefined),
    controlPollAgeMs: () => 50,
  });
  t.after(() => host.close());
  await host.recover();

  // Bind task_1 -> s_bound_1 and task_2 -> s_bound_2 via CordisTaskHost.run, plus resume s_resumed under task_1.
  const bindPayload = (scope) => ({
    scope,
    target: { ...coordinates, hostId: f.hostId, workspaceId: "ws1", grantEpoch: 8 },
    actions: ["inspect"],
    expiresAt: f.now + 60_000,
  });
  const bindCmd = (taskId, cmdId, payload) => ({
    platformId: f.actor.platformId,
    accountId: f.actor.accountId,
    nodeId: f.actor.nodeId,
    botId: f.actor.botId,
    spaceId: f.actor.spaceId,
    hostId: f.hostId,
    taskId,
    commandId: cmdId,
    kind: "bind",
    revision: 0,
    payloadDigest: taskHash(payload),
  });
  const p1 = bindPayload(f.actor);
  const r1 = await host.run(bindCmd("task_1", "cmd_b1", p1), p1, false, () => {}, f.actor);
  const sBound1 = r1.sessionId;
  assert.ok(sBound1);

  const p2 = bindPayload(f.actor);
  const r2 = await host.run(bindCmd("task_2", "cmd_b2", p2), p2, false, () => {}, f.actor);
  const sBound2 = r2.sessionId;
  assert.ok(sBound2);

  // Resume existing native session s_resumed under task_1.
  const resumePayload = {
    scope: f.actor,
    target: { ...coordinates, hostId: f.hostId, workspaceId: "ws1", sessionId: "s_resumed", grantEpoch: 8 },
    actions: ["inspect"],
    expiresAt: f.now + 60_000,
    messages: [{ messageId: "m1", text: "resume existing session" }],
  };
  const resumeCmd = {
    platformId: f.actor.platformId,
    accountId: f.actor.accountId,
    nodeId: f.actor.nodeId,
    botId: f.actor.botId,
    spaceId: f.actor.spaceId,
    hostId: f.hostId,
    taskId: "task_1",
    commandId: "cmd_r1",
    kind: "message",
    revision: 0,
    payloadDigest: taskHash(resumePayload),
  };
  const rr = await host.run(resumeCmd, resumePayload, false, () => {}, f.actor);
  assert.equal(rr.phase, "accepted");

  // Seed one approval per session.
  for (const sid of [sBound1, sBound2, "s_private", "s_resumed"]) {
    h.manager.onWaterfall({
      type: "waterfall",
      event: "approval/request",
      eventId: `evt-${sid}`,
      agentId: sid,
      request: { toolName: "bash" },
    });
  }

  // Attach cordisTaskHost and pending to Bridge; call handleTaskRequest with taskWrites=false!
  const bridge = new Bridge({ get: () => undefined }, {}, { taskWrites: false, now: () => f.now });
  bridge.workspaces = taskReadWorkspaces;
  bridge.pending = h.manager;
  bridge.cordisTaskHost = host;

  const callPending = (taskId, sessionId, actor = f.actor) =>
    bridge.handleTaskRequest(
      {
        taskWrites: false,
        accountId: actor.accountId,
        nodeId: actor.nodeId,
        taskLease: f.makeTaskOffer(["task/pending"], { taskId, scope: actor }).lease,
        authorize() {},
      },
      { id: "req", method: "task/pending", args: { taskId, sessionId, bindingRevision: 1, scope: actor } },
    );

  // task_1 can query its bound session and its resumed native session.
  const okBound = await callPending("task_1", sBound1);
  assert.equal(okBound.ok, true);
  assert.equal(okBound.value.hints.length, 1);
  assert.equal(okBound.value.hints[0].sessionId, sBound1);

  const okResumed = await callPending("task_1", "s_resumed");
  assert.equal(okResumed.ok, true);
  assert.equal(okResumed.value.hints.length, 1);
  assert.equal(okResumed.value.hints[0].sessionId, "s_resumed");

  // Cross-task and wrong-actor queries are authority failures. A session this task never bound is a target that
  // does not exist for it: non-destructive dsh/target-changed (P4-D review P0-1).
  const targetGone = (err) => err?.code === "dsh/target-changed";
  await assert.rejects(callPending("task_1", sBound2), denied);
  await assert.rejects(callPending("task_1", "s_private"), targetGone);
  await assert.rejects(callPending("task_2", sBound1), denied);
  await assert.rejects(callPending("task_1", sBound1, { ...f.actor, deviceId: "other-device" }), denied);

  // [P3-1] Losing workspace membership on a bound session immediately stops task/pending (target changed).
  const boundIdx = wsSessions.indexOf(sBound1);
  assert.ok(boundIdx >= 0);
  wsSessions.splice(boundIdx, 1);
  await assert.rejects(callPending("task_1", sBound1), targetGone);
  wsSessions.push(sBound1);
  assert.equal((await callPending("task_1", sBound1)).ok, true);

  // After grant revocation + reconcileGrants, bound sessions become withdrawn and MUST be denied.
  liveGrant = undefined;
  await host.reconcileGrants();
  await assert.rejects(callPending("task_1", sBound1), denied);
  await assert.rejects(callPending("task_1", "s_resumed"), denied);
});
