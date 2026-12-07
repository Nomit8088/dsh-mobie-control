import test from "node:test";
import assert from "node:assert/strict";
import { ControlStateMachine, ComputerError } from "../lib/index.js";

test("control-state: mutual exclusion between bot_active, human_takeover, and estop", async () => {
  const transitions = [];
  const cleanups = [];
  const sm = new ControlStateMachine({
    onStateChange: (next, prev, reason) => transitions.push({ next, prev, reason }),
    onEmergencyCleanup: (reason) => cleanups.push(reason),
  });

  assert.equal(sm.mode, "idle");
  assert.equal(sm.canAcceptRemoteInput(), false);

  const lease = await sm.beginBotAction(() => ({
    screenLocked: false,
    tccReady: true,
    hidIdleSeconds: 10,
    humanIdleSeconds: 10,
    humanActive: false,
  }));
  assert.equal(sm.mode, "bot_active");
  lease.release();
  assert.equal(sm.mode, "idle");

  sm.requestTakeover("admin-1");
  assert.equal(sm.mode, "human_takeover");
  assert.equal(sm.canAcceptRemoteInput(), true);

  await assert.rejects(
    () =>
      sm.beginBotAction(() => ({
        screenLocked: false,
        tccReady: true,
        hidIdleSeconds: 30,
      })),
    (err) => err instanceof ComputerError && err.code === "computer/takeover-active",
  );

  sm.triggerEstop("user-red-button");
  assert.equal(sm.mode, "estop");
  assert.equal(sm.canAcceptRemoteInput(), false);
  assert.deepEqual(cleanups, ["user-red-button"]);

  await assert.rejects(
    () =>
      sm.beginBotAction(() => ({
        screenLocked: false,
        tccReady: true,
        hidIdleSeconds: 30,
      })),
    (err) => err instanceof ComputerError && err.code === "computer/unavailable",
  );

  sm.releaseTakeover("admin-1");
  assert.equal(sm.mode, "idle");
  assert.ok(transitions.some((t) => t.next === "bot_active"));
  assert.ok(transitions.some((t) => t.next === "human_takeover"));
  assert.ok(transitions.some((t) => t.next === "estop"));
  sm.dispose();
});

test("control-state: screen-locked and missing TCC fail closed", async () => {
  const sm = new ControlStateMachine();

  await assert.rejects(
    () =>
      sm.beginBotAction(() => ({
        screenLocked: true,
        tccReady: true,
        hidIdleSeconds: 60,
      })),
    (err) => err instanceof ComputerError && err.code === "computer/screen-locked",
  );

  await assert.rejects(
    () =>
      sm.beginBotAction(() => ({
        screenLocked: false,
        tccReady: false,
        hidIdleSeconds: 60,
      })),
    (err) => err instanceof ComputerError && err.code === "computer/permission-missing",
  );
  sm.dispose();
});

test("control-state: HID active yields and resumes when user becomes idle, or times out with computer/host-busy", async () => {
  let fakeNow = 1_000;
  const states = [];
  const sm = new ControlStateMachine({
    hidYieldSeconds: 3,
    hidWaitTimeoutMs: 1_000,
    hidPollIntervalMs: 250,
    now: () => fakeNow,
    sleep: async (ms) => {
      fakeNow += ms;
    },
    onStateChange: (next) => states.push(next),
  });

  // Case 1: busy for 2 polls, then idle -> resumes into bot_active.
  let poll = 0;
  const lease = await sm.beginBotAction(() => {
    poll += 1;
    return {
      screenLocked: false,
      tccReady: true,
      hidIdleSeconds: poll < 3 ? 0.5 : 4.2,
      humanIdleSeconds: poll < 3 ? 0.5 : 4.2,
      humanActive: poll < 3,
    };
  });
  assert.equal(sm.mode, "bot_active");
  assert.ok(states.includes("yielding"));
  lease.release();
  assert.equal(sm.mode, "idle");

  // Case 2: stays busy beyond hidWaitTimeoutMs -> throws computer/host-busy and resets to idle.
  await assert.rejects(
    () =>
      sm.beginBotAction(() => ({
        screenLocked: false,
        tccReady: true,
        hidIdleSeconds: 0.2,
        humanIdleSeconds: 0.2,
        humanActive: true,
      })),
    (err) => err instanceof ComputerError && err.code === "computer/host-busy",
  );
  assert.equal(sm.mode, "idle");
  sm.dispose();
});

test("control-state: 30s single-use tickets expire, resist replay, and revoke by authEpoch", () => {
  let fakeNow = 10_000;
  const revokedBatches = [];
  const sm = new ControlStateMachine({
    ticketTtlMs: 30_000,
    now: () => fakeNow,
    onRevokeStreams: (ids, reason) => revokedBatches.push({ ids: [...ids], reason }),
  });

  const t1 = sm.issueStreamTicket({
    accountId: "acc_admin",
    deviceId: "dev_1",
    registrationId: "reg_1",
    authEpoch: { account: 1, node: 2, registration: 3, botGrant: 4 },
  });
  assert.equal(t1.expiresAt, 40_000);

  // Valid first consumption succeeds.
  const s1 = sm.consumeStreamTicket(t1.sessionId, t1.ticket);
  assert.equal(s1.accountId, "acc_admin");

  // Replay fails immediately.
  assert.throws(
    () => sm.consumeStreamTicket(t1.sessionId, t1.ticket),
    (err) => err instanceof ComputerError && err.code === "computer/auth-failed",
  );

  // Wrong ticket invalidates pending ticket (single-use even on failure).
  const tWrong = sm.issueStreamTicket({
    accountId: "acc_admin",
    deviceId: "dev_1",
    registrationId: "reg_1",
    authEpoch: { account: 1, node: 2, registration: 3, botGrant: 4 },
  });
  assert.throws(
    () => sm.consumeStreamTicket(tWrong.sessionId, "wrong-ticket-value"),
    (err) => err instanceof ComputerError && err.code === "computer/auth-failed",
  );
  assert.throws(
    () => sm.consumeStreamTicket(tWrong.sessionId, tWrong.ticket),
    (err) => err instanceof ComputerError && err.code === "computer/auth-failed",
  );

  // Expired ticket fails after 30s.
  const tExp = sm.issueStreamTicket({
    accountId: "acc_admin",
    deviceId: "dev_1",
    registrationId: "reg_1",
    authEpoch: { account: 1, node: 2, registration: 3, botGrant: 4 },
  });
  fakeNow += 30_001;
  assert.throws(
    () => sm.consumeStreamTicket(tExp.sessionId, tExp.ticket),
    (err) => err instanceof ComputerError && err.code === "computer/auth-failed",
  );

  // Fresh epoch session survives stale-epoch revocation while old epoch session is revoked.
  const t2 = sm.issueStreamTicket({
    accountId: "acc_admin",
    deviceId: "dev_2",
    registrationId: "reg_2",
    authEpoch: { account: 2, node: 2, registration: 3, botGrant: 4 },
  });
  const s2 = sm.consumeStreamTicket(t2.sessionId, t2.ticket);

  const kicked = sm.revokeStaleAuthEpoch(
    { account: 2, node: 2, registration: 3, botGrant: 4 },
    { accountId: "acc_admin", reason: "account-epoch-bumped" },
  );
  assert.deepEqual(kicked, [s1.sessionId]);
  assert.deepEqual(
    sm.getActiveSessions().map((s) => s.sessionId),
    [s2.sessionId],
  );
  assert.equal(revokedBatches.length, 1);
  assert.deepEqual(revokedBatches[0], { ids: [s1.sessionId], reason: "account-epoch-bumped" });
  sm.dispose();
});

test("control-state: bridge disconnect grace cancels on quick reconnect and revokes all on expiry", async () => {
  const revoked = [];
  const cleanups = [];
  const sm = new ControlStateMachine({
    bridgeDisconnectGraceMs: 80,
    onRevokeStreams: (ids, reason) => revoked.push({ ids: [...ids], reason }),
    onEmergencyCleanup: (reason) => cleanups.push(reason),
  });

  sm.onBridgeConnected();
  const t = sm.issueStreamTicket({
    accountId: "acc_admin",
    deviceId: "dev_1",
    registrationId: "reg_1",
    authEpoch: "v1",
  });
  const session = sm.consumeStreamTicket(t.sessionId, t.ticket);
  sm.requestTakeover("acc_admin");

  // Brief disconnect + reconnect within grace preserves stream & takeover.
  sm.onBridgeDisconnected();
  await new Promise((r) => setTimeout(r, 25));
  sm.onBridgeConnected();
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(revoked.length, 0);
  assert.equal(sm.mode, "human_takeover");
  assert.equal(sm.getActiveSessions().length, 1);

  // Prolonged disconnect past grace revokes all streams, exits takeover, and triggers cleanup.
  sm.onBridgeDisconnected();
  await new Promise((r) => setTimeout(r, 130));
  assert.equal(sm.mode, "idle");
  assert.equal(sm.getActiveSessions().length, 0);
  assert.equal(revoked.length, 1);
  assert.deepEqual(revoked[0].ids, [session.sessionId]);
  assert.equal(cleanups.length, 1);
  sm.dispose();
});
