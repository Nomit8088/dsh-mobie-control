// Exclusive admission: only the confirmed exclusive owner is admitted; admin
// has no implicit business permission; initial-mode-unconfirmed is blocked; a
// per-login revocation wins even for a still-in-window lease; and the gate is
// fail-closed on untrusted time, halted trust, expired policy and moved epochs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideAdmission, PlatformAdmissionGate } from "../src/platform-admission.ts";
import { AuthorityStore } from "../src/platform-authority.ts";

const HOST = "h_" + "a".repeat(32);
const OWNER = "acc_" + "o".repeat(22);
const REG = "reg_" + "r".repeat(22);
const DEV = "d_" + "e".repeat(32);
const LOGIN = "ls_" + "l".repeat(22);
const FPR = "f".repeat(64);
const NOW = Date.now();

function trustedTime(now = NOW) {
  return { now, lastTrustedNow: now, trusted: true };
}

function principal(overrides = {}) {
  return {
    schemaVersion: 1,
    accountId: OWNER,
    hostId: HOST,
    registrationId: REG,
    deviceId: DEV,
    loginSessionId: LOGIN,
    leaseId: "lease_" + "s".repeat(22),
    bindingId: "b_" + "d".repeat(32),
    deviceKeyFingerprint: FPR,
    authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 },
    policyRevision: 1,
    ...overrides,
  };
}

function epoch(overrides = {}) {
  return { account: 1, host: 1, registration: 1, membership: 1, grant: 1, ...overrides };
}

function exclusivePolicy(overrides = {}) {
  return {
    schemaVersion: 1,
    hostId: HOST,
    policyRevision: 1,
    mode: "exclusive",
    hostEpoch: 1,
    hostStatus: "enabled",
    hostApproval: "approved",
    exclusiveOwnerAccountId: OWNER,
    issuedAt: NOW - 1000,
    expiresAt: NOW + 12 * 3600 * 1000,
    members: [{ accountId: OWNER, status: "enabled", membershipEpoch: 1 }],
    phoneGrants: [{ accountId: OWNER, hostId: HOST, registrationId: REG, deviceId: DEV, status: "enabled", grantEpoch: 1 }],
    subjectEpochs: [{
      accountId: OWNER, hostId: HOST, registrationId: REG, deviceId: DEV,
      authEpoch: epoch(), accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved",
    }],
    revokedLoginSessions: [],
    ...overrides,
  };
}

function decide(policy, pr = principal(), extra = {}) {
  // providerVerified defaults to true here so the non-A-05 assertions isolate the
  // other checks; the explicit fail-closed-provider case below opts out.
  return decideAdmission({ policy, principal: pr, time: trustedTime(), providerVerified: true, ...extra });
}

test("exclusive owner is admitted; a different account is denied", () => {
  assert.deepEqual(decide(exclusivePolicy(), principal()), { admit: true });
  assert.equal(decide(exclusivePolicy(), principal({ accountId: "acc_" + "x".repeat(22) })).code, "permission/denied");
});

test("admin/other member has NO implicit business permission", () => {
  const admin = principal({ accountId: "acc_" + "z".repeat(22), role: "admin" });
  assert.equal(decide(exclusivePolicy(), admin).code, "permission/denied");
});

test("shared mode and unconfirmed initial mode block all business access", () => {
  assert.equal(decide(exclusivePolicy({ mode: "shared" }), principal()).code, "instance/mode-blocked");
  assert.equal(decide(null, principal()).code, "instance/mode-blocked");
});

test("unavailable coordination or incomplete inventory blocks admission", () => {
  assert.equal(decide(exclusivePolicy(), principal(), { coordinationAvailable: false }).code, "authority/unavailable");
  assert.equal(decide(exclusivePolicy(), principal(), { inventoryComplete: false }).code, "authority/unavailable");
});

test("fail-closed: untrusted time and halted trust deny admission", () => {
  assert.equal(decideAdmission({ policy: exclusivePolicy(), principal: principal(), time: { now: NOW, lastTrustedNow: NOW, trusted: false } }).code, "authority/unavailable");
  assert.equal(decideAdmission({ policy: exclusivePolicy(), principal: principal() }).code, "authority/unavailable");
  assert.equal(decide(exclusivePolicy(), principal(), { trustHalted: true }).code, "authority/unavailable");
});

test("fail-closed: expired policy window blocks admission", () => {
  assert.equal(decide(exclusivePolicy({ issuedAt: NOW - 1000, expiresAt: NOW - 1 }), principal()).code, "instance/mode-blocked");
});

test("fail-closed: disabled member, revoked grant, bumped epoch all deny", () => {
  const disabled = exclusivePolicy({ members: [{ accountId: OWNER, status: "disabled", membershipEpoch: 1 }] });
  assert.equal(decide(disabled, principal()).code, "permission/denied");
  const noGrant = exclusivePolicy({ phoneGrants: [{ accountId: OWNER, hostId: HOST, registrationId: REG, deviceId: DEV, status: "revoked", grantEpoch: 1 }] });
  assert.equal(decide(noGrant, principal()).code, "permission/denied");
  const bumped = exclusivePolicy({ hostEpoch: 2 });
  assert.equal(decide(bumped, principal()).code, "permission/denied");
});

test("fail-closed: a login revocation present in the policy denies", () => {
  const revoked = exclusivePolicy({
    revokedLoginSessions: [{ schemaVersion: 1, hostId: HOST, accountId: OWNER, loginSessionId: LOGIN, operationId: "op_" + "r".repeat(22), revokedAt: NOW, maxIssuedLeaseExpiresAt: NOW + 3600_000, retainUntil: NOW + 7200_000 }],
  });
  assert.equal(decide(revoked, principal()).code, "permission/denied");
});

test("gate.recheck denies a login that was revoked after handshake", () => {
  const dir = mkdtempSync(join(tmpdir(), "admission-"));
  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId: HOST });
  authority.load();
  authority.mutate((draft) => {
    draft.policy = exclusivePolicy();
    draft.policyRevision = 1;
  });
  const gate = new PlatformAdmissionGate({ authority, hostId: HOST, time: () => trustedTime(), halted: () => false, verified: () => true });
  assert.deepEqual(gate.recheck(principal()), { admit: true });
  authority.mutate((draft) => {
    draft.revokedLoginSessions = [{ schemaVersion: 1, hostId: HOST, accountId: OWNER, loginSessionId: LOGIN, operationId: "op_" + "r".repeat(22), revokedAt: NOW, maxIssuedLeaseExpiresAt: NOW + 3600_000, retainUntil: NOW + 7200_000 }];
  });
  assert.equal(gate.recheck(principal()).code, "permission/denied");
});

test("gate.recheck denies when a higher applied policy moved the owner", () => {
  const dir = mkdtempSync(join(tmpdir(), "admission2-"));
  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId: HOST });
  authority.load();
  authority.mutate((draft) => {
    draft.policy = exclusivePolicy({ exclusiveOwnerAccountId: "acc_" + "q".repeat(22) });
  });
  const gate = new PlatformAdmissionGate({ authority, hostId: HOST, time: () => trustedTime(), halted: () => false, verified: () => true });
  assert.equal(gate.recheck(principal()).code, "permission/denied");
});

test("gate fails closed when trust is halted or time is untrusted", () => {
  const dir = mkdtempSync(join(tmpdir(), "admission3-"));
  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId: HOST });
  authority.load();
  authority.mutate((draft) => {
    draft.policy = exclusivePolicy();
  });
  const halted = new PlatformAdmissionGate({ authority, hostId: HOST, time: () => trustedTime(), halted: () => true, verified: () => true });
  assert.equal(halted.admit(principal()).code, "authority/unavailable");
  const untrusted = new PlatformAdmissionGate({ authority, hostId: HOST, time: () => ({ now: NOW, lastTrustedNow: NOW, trusted: false }), halted: () => false, verified: () => true });
  assert.equal(untrusted.admit(principal()).code, "authority/unavailable");
});

test("fail-closed: absent a verified provider, admission is denied regardless of policy", () => {
  // Pure decision: a perfectly valid exclusive owner is still blocked when no
  // verified durable provider (A-05) exists.
  assert.equal(decideAdmission({ policy: exclusivePolicy(), principal: principal(), time: trustedTime(), providerVerified: false }).code, "authority/unavailable");
  assert.equal(decideAdmission({ policy: exclusivePolicy(), principal: principal(), time: trustedTime() }).code, "authority/unavailable");
  // Gate: a running control loop (no `verified` provider wired) is likewise denied.
  const dir = mkdtempSync(join(tmpdir(), "admission4-"));
  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId: HOST });
  authority.load();
  authority.mutate((draft) => { draft.policy = exclusivePolicy(); draft.policyRevision = 1; });
  const gate = new PlatformAdmissionGate({ authority, hostId: HOST, time: () => trustedTime(), halted: () => false });
  assert.equal(gate.admit(principal()).code, "authority/unavailable");
  assert.equal(gate.recheck(principal()).code, "authority/unavailable");
});
