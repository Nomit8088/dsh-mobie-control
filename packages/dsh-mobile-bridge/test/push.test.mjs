import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import {
  PLATFORM_BRIDGE_PUSH_EVENTS_PATH as eventsPath, PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH as recipientsPath,
  PLATFORM_PUSH_CAPABILITIES_PATH as capabilitiesPath, makePushEventId, parsePushEventRequest,
} from "@dsh-mobile/protocol";
import { BridgePushReporter, hostPushEventId } from "../src/push.ts";
import { NotificationService } from "../src/notifications.ts";

const hostId = "h_" + "a".repeat(32);
const recipient = (byte) => ({ accountId: "acc_" + Buffer.alloc(16, byte).toString("base64url"),
  registrationId: "reg_" + Buffer.alloc(16, byte).toString("base64url"), subscriptionId: "ps_" + Buffer.alloc(24, byte).toString("base64url") });
const first = recipient(1), second = recipient(2), addedLater = recipient(3);

function fixture(t, { enabled = true } = {}) {
  const start = 1_790_000_000_000;
  let now = start;
  let current = true;
  let resultStatus = 200;
  let beforeEventProof;
  let roster = [first, second];
  const online = new Set();
  const allowed = new Set([first.accountId, second.accountId, addedLater.accountId]);
  const sent = [];
  const requests = [];
  const reporter = new BridgePushReporter({
    hostId, now: () => now, currentPolicyRevision: () => 3, pendingCurrent: () => current,
    signer: { publicKey: "unused", fingerprint: "f".repeat(64), sign: () => new Uint8Array(64) },
    transport: { origin: "https://test.example.test", async send(request) {
      const response = (data, status = 200) => ({ status, text: "", headers: {}, json: () => data });
      requests.push(request.path);
      if (request.path === capabilitiesPath) return response({ schemaVersion: 1, capabilities: enabled ? ["push/v1"] : [], providers: enabled ? ["fcm"] : [] });
      const body = JSON.parse(request.body);
      if (request.path === "/api/v1/auth/challenges") {
        assert.equal(body.hostId, hostId);
        assert.equal(body.publicKey, null);
        if (body.path === eventsPath && beforeEventProof) {
          const hook = beforeEventProof;
          beforeEventProof = undefined;
          await hook();
        }
        return response({ schemaVersion: 1, challengeId: "ch_" + Buffer.alloc(16).toString("base64url"),
          nonce: Buffer.alloc(32).toString("base64url"), purpose: "host-control", issuer: "test",
          audience: { kind: "platform", platformId: "test" }, subject: null, loginSessionId: null, leaseId: null,
          bindingId: null, origin: "https://test.example.test", method: "POST", path: body.path, bodyDigest: body.bodyDigest,
          connectionNonce: null, issuedAt: now, expiresAt: now + 10_000 }, 201);
      }
      const proof = JSON.parse(Buffer.from(request.headers["X-Platform-Proof"], "base64url"));
      assert.equal(proof.purpose, "host-proof");
      assert.equal(proof.issuer, hostId);
      if (request.path === recipientsPath) return response({ schemaVersion: 1, policyRevision: 3, recipients: roster });
      assert.equal(request.path, eventsPath);
      assert.deepEqual(parsePushEventRequest(body), body);
      sent.push(body);
      if (resultStatus !== 200) return response({}, resultStatus);
      return response({ schemaVersion: 1, eventId: body.eventId, ...(body.action === "revoke" ? { state: "revoked" } :
        { state: "recorded", authorizationRevision: body.authorization.revision, queued: 1, accepted: 0, invalidated: 0 }) });
    } },
    authorize(_event, candidates) {
      return { checkedAt: now, policyExpiresAt: start + 100_000, policyRevision: 3, aclRevision: 4,
        subscriptionIds: candidates.filter(row => allowed.has(row.accountId) && !online.has(row.registrationId)).map(row => row.subscriptionId) };
    },
  });
  t.after(() => reporter.dispose());
  const pendingId = "p_scope";
  const event = { eventId: hostPushEventId(hostId, "approval/request", "root", pendingId),
    kind: "approval/request", sessionId: "root", pendingId, occurredAt: start, expiresAt: start + 60_000 };
  return { reporter, event, online, allowed, sent, requests, setCurrent(value) { current = value; }, setRoster(rows) { roster = rows; },
    setStatus(status) { resultStatus = status; }, onEventProof(hook) { beforeEventProof = hook; }, advance(ms) { now += ms; reporter.start(); } };
}

test("turn's stable independent-push identity survives different boots without changing existing cursors", async () => {
  const seen = [];
  const session = { id: "root", header: { id: "root" }, firstLiveSeq: 20 };
  const event = { type: "turn/end", seq: 20, time: 1000, data: { turn: 3, reason: { kind: "completed" } } };
  for (const hostBootId of ["boot1", "boot2"]) {
    const notification = new NotificationService({ hostId, hostBootId, authorize: () => true, onLiveTurn: item => seen.push(item) });
    notification.onSessionEvent(session, { ...event, seq: 19 });
    notification.onSessionEvent(session, event);
    notification.onSessionEvent(session, event);
    notification.dispose();
  }
  assert.deepEqual(seen.map(item => item.id), ["boot1:1", "boot2:1"]);
  const pushId = await makePushEventId(hostId, "session/turn-ended", session.id, event.seq);
  assert.deepEqual(seen.map(item => item.pushEventId), [pushId, pushId]);
});

test("Gateway without push support gets no signed discovery or live event submission", async t => {
  const f = fixture(t, { enabled: false });
  f.reporter.start();
  await setImmediate();
  f.reporter.enqueue(f.event, new Set());
  assert.equal(f.reporter.available, false);
  assert.deepEqual(f.requests, [capabilitiesPath]);
});

test("ready-at-origin stays suppressed; later ready and ACL changes replace authorization on the same event", async t => {
  const f = fixture(t);
  f.reporter.start();
  await setImmediate();
  assert.equal(f.reporter.available, true);
  f.reporter.enqueue(f.event, new Set([first.registrationId]));
  await setImmediate();
  assert.deepEqual(f.sent[0].authorization.subscriptionIds, [second.subscriptionId]);
  assert.ok(f.sent[0].authorization.expiresAt - f.sent[0].authorization.checkedAt <= 30_000);
  f.online.add(second.registrationId);
  f.setRoster([first, second, addedLater]);
  f.reporter.recheck();
  await setImmediate();
  assert.deepEqual(f.sent[1].authorization.subscriptionIds, []);
  assert.equal(f.sent[1].eventId, f.sent[0].eventId);
  assert.equal(f.sent[1].authorization.revision, f.sent[0].authorization.revision + 1);
  f.online.clear();
  f.allowed.delete(second.accountId);
  f.reporter.recheck("root");
  await setImmediate();
  assert.deepEqual(f.sent[2].authorization.subscriptionIds, []);
  f.setCurrent(false);
  f.reporter.revoke(f.event.eventId);
  await setImmediate();
  assert.equal(f.sent[3].action, "revoke");
  assert.equal(f.sent[3].eventId, f.event.eventId);
});

test("scope changes during proof challenge prevent publication and a retry recomputes recipients", async t => {
  const f = fixture(t);
  f.reporter.start();
  await setImmediate();
  f.onEventProof(() => { f.online.add(first.registrationId); });
  f.reporter.enqueue(f.event, new Set());
  await setImmediate();
  assert.deepEqual(f.sent, []);
  f.advance(500);
  await setImmediate();
  assert.deepEqual(f.sent[0].authorization.subscriptionIds, [second.subscriptionId]);
  f.setStatus(503);
  f.reporter.recheck();
  await setImmediate();
  f.allowed.delete(second.accountId);
  f.advance(500);
  await setImmediate();
  assert.deepEqual(f.sent[2].authorization.subscriptionIds, []);
});

test("a submitted interaction sends a tombstone on expiry using the original event identity", async t => {
  const f = fixture(t);
  f.reporter.start();
  await setImmediate();
  f.reporter.enqueue(f.event, new Set());
  await setImmediate();
  f.advance(60_000);
  await setImmediate();
  assert.deepEqual(f.sent.map(row => [row.action, row.eventId, row.expiresAt]), [
    ["publish", f.event.eventId, f.event.expiresAt], ["revoke", f.event.eventId, f.event.expiresAt],
  ]);
});

test("an interaction closed while event proof is in flight cannot publish", async t => {
  const f = fixture(t);
  f.reporter.start();
  await setImmediate();
  f.onEventProof(() => { f.setCurrent(false); f.reporter.revoke(f.event.eventId); });
  f.reporter.enqueue(f.event, new Set());
  await setImmediate();
  assert.deepEqual(f.sent, []);
});

test("webhook-only gateway activates push discovery and authorizes account recipients with online status", async t => {
  const start = 1_790_000_000_000;
  let now = start;
  const sent = [];
  const capHeaders = [];
  const onlineAccounts = new Set();
  const allowedAccounts = new Set([first.accountId, second.accountId]);
  const reporter = new BridgePushReporter({
    hostId, now: () => now, currentPolicyRevision: () => 3, pendingCurrent: () => true,
    signer: { publicKey: "unused", fingerprint: "f".repeat(64), sign: () => new Uint8Array(64) },
    transport: { origin: "https://test.example.test", async send(request) {
      const response = (data, status = 200) => ({ status, text: "", headers: {}, json: () => data });
      if (request.path === capabilitiesPath) {
        capHeaders.push(request.headers);
        return response({ schemaVersion: 1, capabilities: ["push/v1"], providers: ["webhook"] });
      }
      const body = JSON.parse(request.body);
      if (request.path === "/api/v1/auth/challenges") {
        return response({ schemaVersion: 1, challengeId: "ch_" + Buffer.alloc(16).toString("base64url"),
          nonce: Buffer.alloc(32).toString("base64url"), purpose: "host-control", issuer: "test",
          audience: { kind: "platform", platformId: "test" }, subject: null, loginSessionId: null, leaseId: null,
          bindingId: null, origin: "https://test.example.test", method: "POST", path: body.path, bodyDigest: body.bodyDigest,
          connectionNonce: null, issuedAt: now, expiresAt: now + 10_000 }, 201);
      }
      if (request.path === recipientsPath) {
        return response({ schemaVersion: 1, policyRevision: 3, recipients: [], accountRecipients: [{ accountId: first.accountId }, { accountId: second.accountId }] });
      }
      sent.push(body);
      return response({ schemaVersion: 1, eventId: body.eventId, ...(body.action === "revoke" ? { state: "revoked" } :
        { state: "recorded", authorizationRevision: body.authorization.revision, queued: 1, accepted: 0, invalidated: 0 }) });
    } },
    authorize(_event, _candidates, accountCandidates) {
      return {
        checkedAt: now, policyExpiresAt: start + 100_000, policyRevision: 3, aclRevision: null,
        subscriptionIds: [],
        ...(accountCandidates !== undefined ? {
          accountAuthorizations: accountCandidates
            .filter(item => allowedAccounts.has(item.accountId))
            .map(item => ({ accountId: item.accountId, online: onlineAccounts.has(item.accountId) })),
        } : {}),
      };
    },
  });
  t.after(() => reporter.dispose());
  reporter.start();
  await setImmediate();
  assert.equal(reporter.available, true);
  assert.equal(capHeaders[0]?.["x-platform-push-version"], "2");
  const event = {
    eventId: hostPushEventId(hostId, "approval/request", "root", "p_wh"),
    kind: "approval/request", sessionId: "root", pendingId: "p_wh", occurredAt: start, expiresAt: start + 60_000,
  };
  reporter.enqueue(event, new Set(), new Set([first.accountId]));
  await setImmediate();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].authorization.subscriptionIds, []);
  assert.deepEqual(sent[0].authorization.accountAuthorizations, [
    { accountId: first.accountId, online: true },
    { accountId: second.accountId, online: false },
  ]);
  allowedAccounts.delete(second.accountId);
  reporter.recheck("root");
  await setImmediate();
  assert.deepEqual(sent[1].authorization.accountAuthorizations, [
    { accountId: first.accountId, online: true },
  ]);
});
