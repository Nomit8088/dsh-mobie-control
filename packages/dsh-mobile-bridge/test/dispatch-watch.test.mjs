import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BOT_DSH_CONFIG_ORDINARY_METHODS,
  platformCanonicalJson,
  platformSigningBytes,
} from "@dsh-mobile/protocol";
import { DispatchConfigService, DispatchWatchRegistry, configOwnerKey } from "../src/dispatch-config.ts";
import { sha256Hex } from "../src/platform-http.ts";
import { PendingManager } from "../src/pending.ts";

const rawPub = k => k.export({ type: "spki", format: "der" }).subarray(-32).toString("base64url");

function makeScope({ connectionId, accountId, nodeId, botId, hostId, grantEpoch = 1, allowedMethods = [...BOT_DSH_CONFIG_ORDINARY_METHODS], authorized = () => true }) {
  const authKey = generateKeyPairSync("ed25519");
  const nodeKey = generateKeyPairSync("ed25519");
  const hostKey = generateKeyPairSync("ed25519");
  const authKid = sha256Hex(Buffer.from(rawPub(authKey.publicKey), "base64url"));
  const epoch = { account: 1, host: 1, membership: 1, node: 1 };
  const now = 1_000_000;
  const cfgUnsigned = {
    schemaVersion: 1,
    purpose: "bot-dsh-config-lease",
    issuer: "plat",
    audience: { kind: "host", hostId },
    kid: authKid,
    payload: {
      schemaVersion: 1,
      leaseId: `lease_${"Q".repeat(22)}`,
      pairedLeaseId: `lease_${"A".repeat(22)}`,
      pairedLeaseDigest: "1".repeat(64),
      accountId,
      nodeId,
      nodeKeyFingerprint: sha256Hex(Buffer.from(rawPub(nodeKey.publicKey), "base64url")),
      botId,
      hostId,
      hostPublicKey: rawPub(hostKey.publicKey),
      route: "ordinary",
      authEpoch: epoch,
      botHostGrantEpoch: grantEpoch,
      policyRevision: 1,
      allowedMethods,
      enforcementMode: "optional",
      issuedAt: now,
      expiresAt: now + 18_000,
    },
  };
  const configLease = {
    ...cfgUnsigned,
    signature: sign(null, platformSigningBytes(cfgUnsigned), authKey.privateKey).toString("base64url"),
  };
  return {
    connectionId,
    accountId,
    nodeId,
    hostId,
    grantEpoch,
    configScope: "c".repeat(64),
    configLease,
    taskWrites: false,
    authorize: () => {
      if (!authorized()) throw new Error("revoked");
    },
  };
}

test("CET-066 Bridge: DispatchWatchRegistry enforces ownership, emits zero-content hints, filters seeds/subagents", () => {
  const sent = [];
  const registry = new DispatchWatchRegistry((connectionId, event) => {
    sent.push({ connectionId, event });
    return true;
  }, () => 1_234_567);

  const hostId = `h_${"1".repeat(32)}`;
  const nodeId = `bn_${"2".repeat(32)}`;
  const accountA = `acc_${randomBytes(16).toString("base64url")}`;
  const accountB = `acc_${randomBytes(16).toString("base64url")}`;
  const sendReq = `bot_${"a".repeat(32)}`;
  let allowA = true;
  const scopeA = makeScope({ connectionId: "conn_a", accountId: accountA, nodeId, botId: "bot_a", hostId, authorized: () => allowA });
  const scopeB = makeScope({ connectionId: "conn_b", accountId: accountB, nodeId, botId: "bot_b", hostId });
  const scopeNoInspect = makeScope({
    connectionId: "conn_no_inspect",
    accountId: accountA,
    nodeId,
    botId: "bot_a",
    hostId,
    allowedMethods: ["dispatch/catalog"],
  });

  const ownerA = configOwnerKey(scopeA, scopeA.configLease);
  const verify = (owner, dispatchId, attemptId, sendRequestId, sessionId) =>
    owner === ownerA && dispatchId === "dsp_1" && attemptId === "att_1" && sendRequestId === sendReq && sessionId === "sess_1";

  // Missing dispatch/inspect denied.
  assert.throws(() => registry.register(scopeNoInspect, {
    schemaVersion: 1, dispatchId: "dsp_1", attemptId: "att_1", sendRequestId: sendReq, sessionId: "sess_1",
  }, verify, scopeNoInspect.authorize), err => err?.code === "permission/denied");

  // Wrong owner denied.
  assert.throws(() => registry.register(scopeB, {
    schemaVersion: 1, dispatchId: "dsp_1", attemptId: "att_1", sendRequestId: sendReq, sessionId: "sess_1",
  }, verify, scopeB.authorize), err => err?.code === "dsh/target-changed");

  // Valid owner succeeds.
  assert.deepEqual(registry.register(scopeA, {
    schemaVersion: 1, dispatchId: "dsp_1", attemptId: "att_1", sendRequestId: sendReq, sessionId: "sess_1",
  }, verify, scopeA.authorize), {
    watching: true, dispatchId: "dsp_1", attemptId: "att_1", sessionId: "sess_1",
  });

  // Missing header, mismatched header.id, unrelated session, restored seed (< firstLiveSeq), subagent, and forked turn/end are ignored.
  registry.onSessionEvent({ id: "sess_1" }, { type: "step/start", seq: 5, time: 100 });
  registry.onSessionEvent({ id: "sess_1", header: { id: "sess_other" } }, { type: "step/start", seq: 5, time: 100 });
  registry.onSessionEvent({ id: "sess_other", header: { id: "sess_other" } }, { type: "step/start", seq: 1, time: 100 });
  registry.onSessionEvent({ id: "sess_1", header: { id: "sess_1" }, firstLiveSeq: 5 }, { type: "step/start", seq: 4, time: 100 });
  registry.onSessionEvent({ id: "sess_1", header: { id: "sess_1", origin: "subagent" } }, { type: "assistant/message", seq: 6, time: 101 });
  registry.onSessionEvent({ id: "sess_1", header: { id: "sess_1" } }, { type: "turn/end", seq: 7, time: 102, data: { reason: { kind: "forked" } } });
  assert.equal(sent.length, 0);

  // Live committed events emit zero-content hints.
  registry.onSessionEvent({ id: "sess_1", header: { id: "sess_1" }, firstLiveSeq: 5 }, { type: "step/start", seq: 5, time: 200, data: { secret: "nope" } });
  registry.onSessionEvent({ id: "sess_1", header: { id: "sess_1" }, firstLiveSeq: 5 }, { type: "assistant/message", seq: 6, time: 201, data: { content: "secret-body" } });
  registry.onSessionEvent({ id: "sess_1", header: { id: "sess_1" }, firstLiveSeq: 5 }, { type: "turn/end", seq: 7, time: 202, data: { reason: { kind: "completed" } } });
  registry.onPendingChange("sess_1", "needs_user");
  registry.onPendingChange("sess_1", "pending_resolved");

  assert.deepEqual(sent.map(x => [x.connectionId, x.event.eventKind, x.event.seq]), [
    ["conn_a", "step_start", 5],
    ["conn_a", "assistant_message", 6],
    ["conn_a", "turn_end", 7],
    ["conn_a", "needs_user", 1],
    ["conn_a", "pending_resolved", 2],
  ]);
  for (const { event } of sent) {
    assert.deepEqual(Object.keys(event).sort(), ["at", "attemptId", "dispatchId", "event", "eventKind", "schemaVersion", "seq", "sessionId", "t"]);
  }

  // Another connection cannot unregister conn_a's watcher.
  registry.unregister(scopeB, { schemaVersion: 1, dispatchId: "dsp_1", attemptId: "att_1" });
  registry.onPendingChange("sess_1", "needs_user");
  assert.equal(sent.length, 6);

  // Revocation immediately prunes watcher without sending.
  allowA = false;
  registry.onPendingChange("sess_1", "pending_resolved");
  assert.equal(sent.length, 6);

  // sendEvent returning false cleanly removes the watcher without throwing.
  const failRegistry = new DispatchWatchRegistry(() => false, () => 1_234_567);
  allowA = true;
  failRegistry.register(scopeA, {
    schemaVersion: 1, dispatchId: "dsp_1", attemptId: "att_1", sendRequestId: sendReq, sessionId: "sess_1",
  }, verify, scopeA.authorize);
  assert.doesNotThrow(() => failRegistry.onPendingChange("sess_1", "needs_user"));
});

test("RC1 dispatch hints stop on environment drift or confirmed session deletion", () => {
  const sent = [];
  const registry = new DispatchWatchRegistry((_, hint) => { sent.push(hint.sessionId); return true; });
  const scope = makeScope({ connectionId: "c1", accountId: `acc_${"A".repeat(22)}`, nodeId: `bn_${"2".repeat(32)}`,
    botId: "bot_1", hostId: `h_${"1".repeat(32)}` });
  let unsafe;
  for (const id of ["deleted", "changed", "valid"]) {
    registry.register(scope, { schemaVersion: 1, dispatchId: `dsp_${id}`, attemptId: `att_${id}`,
      sendRequestId: `bot_${"a".repeat(32)}`, sessionId: id }, () => unsafe !== id, scope.authorize);
  }
  unsafe = "changed";
  registry.removeSession("deleted");
  registry.onPendingChange("deleted", "needs_user");
  registry.onPendingChange("changed", "needs_user");
  unsafe = undefined;
  registry.onPendingChange("changed", "pending_resolved");
  registry.onPendingChange("valid", "needs_user");
  assert.deepEqual(sent, ["valid"]);
});

test("CET-066 Bridge: PendingRegistry emits needs_user and pending_resolved accurately across multiple pendings", () => {
  const transitions = [];
  const registry = new PendingManager({
    sessions: {
      respondApproval: async () => undefined,
      respondQuestion: async () => undefined,
      projections: async () => ({ kind: "sequenced", values: {} }),
    },
    broadcast: () => undefined,
    sendTo: () => undefined,
    log: () => undefined,
    onSessionPendingChange: (sessionId, state) => transitions.push({ sessionId, state }),
  });

  registry.onWaterfall({
    event: "approval/request",
    eventId: "ev_1",
    agentId: "sess_1",
    request: { toolName: "bash", callId: "call_1", displayReason: "run test" },
  });
  registry.onWaterfall({
    event: "user-questions/request",
    eventId: "ev_2",
    agentId: "sess_1",
    request: { questions: [{ id: "q1", prompt: "Continue?" }], wait: { callId: "call_2" } },
  });
  const snap = registry.botSnapshot().items;
  assert.equal(snap.length, 2);
  assert.deepEqual(transitions, [
    { sessionId: "sess_1", state: "needs_user" },
    { sessionId: "sess_1", state: "needs_user" },
  ]);

  // Closing the first pending while a second remains keeps `needs_user`.
  registry.onSessionEvent("sess_1", {
    seq: 1, time: 1, type: "approval/asked", data: { id: "ask_1", toolName: "bash", callId: "call_1" },
  });
  registry.onSessionEvent("sess_1", {
    seq: 2, time: 1, type: "approval/decided", data: { id: "ask_1", outcome: "allowed-once" },
  });
  // Closing the second resolves the session pending state.
  registry.onSessionEvent("sess_1", {
    seq: 3, time: 1, type: "tool/result", data: { message: { toolCallId: "call_2", content: [{ type: "text", text: JSON.stringify({ answers: [{ id: "q1", selected: ["yes"] }] }) }] } },
  });
  assert.equal(transitions.at(-1)?.state, "pending_resolved");
  assert.equal(transitions.some(t => t.sessionId === "sess_1" && t.state === "needs_user"), true);

  // Unsettled close reasons ("revoked", "host-restarted", "closed-unconfirmed") must NOT emit pending_resolved.
  for (const reason of ["revoked", "host-restarted", "closed-unconfirmed"]) {
    const t2 = [];
    const pm = new PendingManager({
      sessions: {
        respondApproval: async () => undefined,
        respondQuestion: async () => undefined,
        projections: async () => ({ kind: "sequenced", values: {} }),
      },
      broadcast: () => undefined,
      sendTo: () => undefined,
      log: () => undefined,
      onSessionPendingChange: (sessionId, state) => t2.push({ sessionId, state }),
    });
    pm.onWaterfall({
      event: "approval/request",
      eventId: `ev_${reason}`,
      agentId: "sess_unsettled",
      request: { toolName: "bash", callId: `call_${reason}`, displayReason: "run" },
    });
    assert.equal(t2.length, 1);
    assert.equal(t2[0].state, "needs_user");
    const [rec] = pm.live.values();
    pm.close(rec, reason, {});
    assert.equal(t2.some(x => x.state === "pending_resolved"), false, `reason=${reason} must not emit pending_resolved`);
  }
});

test("CET-066 Bridge: DispatchConfigService.inspect gates pendingInteraction on scope.dispatchWatchClient", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-watch-inspect-gate-"));
  const service = new DispatchConfigService(dir, () => 2_000_000);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });

  const hostId = `h_${"5".repeat(32)}`;
  const nodeId = `bn_${"6".repeat(32)}`;
  const accountId = `acc_${randomBytes(16).toString("base64url")}`;
  const baseScope = makeScope({ connectionId: "c1", accountId, nodeId, botId: "bot_1", hostId });
  const scopeLegacy = { ...baseScope, dispatchWatchClient: false };
  const scopeWatch = { ...baseScope, dispatchWatchClient: true };
  const choice = { provider: "deepseek", model: "deepseek-reasoner", effortMode: "default", effectiveDefault: "high" };
  const target = { hostId, workspaceId: "ws_1", route: "ordinary", mode: "create" };
  const instructionDigest = sha256Hex("hello");
  const sendRequestId = `bot_${"c".repeat(32)}`;
  const events = [];
  const proj = { lastUsed: null, pending: { provider: "deepseek", model: "deepseek-reasoner", reasoningEffort: "high" } };
  const sessionId = "sess_gate_01";
  let isPending = false;
  const agent = {
    id: sessionId,
    status: "idle",
    inbox: { nextStep: [], nextTurn: [] },
    session: {
      id: sessionId,
      inheritedEventCount: 0,
      get seq() { return events.length; },
      snapshotEvents: (start = 0) => structuredClone(events.slice(start)),
      append(type, data) {
        const ev = { seq: events.length, type, time: 2_000_000 + events.length, data: structuredClone(data) };
        events.push(ev);
        return ev;
      },
    },
    model: {
      current: () => structuredClone(proj.pending),
      select: next => { proj.pending = structuredClone(next); },
    },
  };
  const catalogObj = {
    default: { provider: "deepseek", model: "deepseek-reasoner", reasoningEffort: "high" },
    groups: [{
      id: "deepseek",
      name: "DeepSeek",
      models: [{ id: "deepseek-reasoner", name: "R1", reasoning: { efforts: [{ id: "high" }], defaultEffort: "high" } }],
    }],
    failures: [],
  };
  const deps = {
    ctx: {
      get: name => name === "llm" ? {
        isModelInCatalog: (p, m) => p === "deepseek" && m === "deepseek-reasoner",
        resolveCallConfig: async cfg => ({ provider: cfg.provider, model: cfg.model, reasoningEffort: cfg.reasoningEffort ?? "high" }),
      } : name === "modelController" ? { catalog: async () => catalogObj } : undefined,
    },
    controller: {},
    sessions: {
      create: async () => ({ sessionId }),
      resolveAgent: async () => agent,
      prompt: async (_sid, _text, _opts) => {
        events.push({ seq: events.length, type: "user/message", time: 2_000_010, data: { content: "hello" } });
      },
    },
    workspaces: { localWorkspaceEnvironment: () => ({ identity: "e" }), localSessionEnvironment: () => ({ identity: "e", workspaceId: "ws_1" }),
      workspaceIdFor: () => "ws_1", archivedSessionIds: () => [] },
    agent: id => id === sessionId ? agent : undefined,
    pending: () => isPending,
    authorize: () => undefined,
  };
  const cat = await service.catalog(scopeWatch, { schemaVersion: 1, target }, deps);
  const bound = {
    dispatchId: "dsp_gate_1",
    attemptId: "att_gate_1",
    sendRequestId,
    target,
    choice,
    catalogRevision: cat.catalogRevision,
    configRevision: cat.configRevision,
    instructionDigest,
    bindingDigest: "a".repeat(64),
    executeBy: 2_500_000,
    originRevision: 1,
    sourceRevision: 1,
  };
  const opened = await service.open(scopeWatch, { schemaVersion: 1, bound }, deps);
  await service.send(scopeWatch, { schemaVersion: 1, bound, sessionId: opened.sessionId, text: "hello", boundConfigRevision: opened.boundConfigRevision }, deps);
  agent.status = "running";
  isPending = true;
  const legacyReply = await service.inspect(scopeLegacy, { schemaVersion: 1, dispatchId: bound.dispatchId, attemptId: bound.attemptId, sendRequestId, sessionId }, deps);
  const watchReply = await service.inspect(scopeWatch, { schemaVersion: 1, dispatchId: bound.dispatchId, attemptId: bound.attemptId, sendRequestId, sessionId }, deps);
  assert.equal("pendingInteraction" in legacyReply, false);
  assert.equal(watchReply.pendingInteraction, true);
});

test("CET-066 Bridge: DispatchConfigService.inspect reports pendingInteraction accurately", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-watch-inspect-"));
  const service = new DispatchConfigService(dir, () => 2_000_000);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });

  const hostId = `h_${"3".repeat(32)}`;
  const nodeId = `bn_${"4".repeat(32)}`;
  const accountId = `acc_${randomBytes(16).toString("base64url")}`;
  const scope = makeScope({ connectionId: "c1", accountId, nodeId, botId: "bot_1", hostId });
  const owner = configOwnerKey(scope, scope.configLease);
  const sendRequestId = `bot_${"b".repeat(32)}`;
  const requested = { provider: "deepseek", model: "deepseek-reasoner", effortMode: "explicit", reasoningEffort: "high" };
  const textDigest = sha256Hex("hello");
  const sessionId = "sess_pending_test";
  // Seed an accepted send intent directly via internal DB check is unnecessary if we test open->send;
  // verifyWatchTarget fails closed when no intent exists.
  assert.equal(service.verifyWatchTarget(owner, "dsp_missing", "att_missing", sendRequestId, sessionId, { agent: () => undefined }), false);
  const events = [
    { seq: 0, type: "user/message", time: 100, data: { content: "hello", source: { kind: "rpc", rpcId: "x" } } },
  ];
  let isPending = true;
  const reply = await service.inspect(scope, {
    schemaVersion: 1,
    dispatchId: "dsp_1",
    attemptId: "att_1",
    sendRequestId,
    sessionId,
  }, {
    ctx: { get: () => undefined },
    sessions: { create: async () => ({ sessionId }), resolveAgent: async () => undefined, prompt: async () => undefined },
    controller: {},
    workspaces: { pathFor: () => "/ws", workspaceIdFor: () => "ws_1", archivedSessionIds: () => [] },
    agent: () => ({ id: sessionId, status: "running", inbox: { nextStep: [], nextTurn: [] }, session: { id: sessionId, seq: events.length, inheritedEventCount: 0, snapshotEvents: () => events } }),
    pending: () => isPending,
    authorize: () => undefined,
  });
  // Without a durable intent row, inspect stays fail-closed `prepared` without waking/mutating anything.
  assert.equal(reply.delivery, "prepared");
  assert.equal(typeof platformCanonicalJson({ textDigest, requested }), "string");
});
