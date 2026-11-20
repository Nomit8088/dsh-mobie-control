import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { platformShareTargetBytes, platformSigningBytes } from "@dsh-mobile/protocol";
import { AuthorityStore } from "../src/platform-authority.ts";
import { PlatformControlClient } from "../src/platform-control.ts";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";
import { PlatformSessionService, platformSessionHostRequestId } from "../src/platform-session-service.ts";

const id = (prefix, n) => `${prefix}${Buffer.alloc(16, n).toString("base64url")}`;
const op = (n) => id("bop_", n);
const account = (n) => id("acc_", n);
const HOST = `h_${"1".repeat(32)}`;
const ISSUER = "plat_fixture";
const ORIGIN = "https://gateway.fixture.example.com";
const NOW = 1_780_000_000_000;
const time = () => ({ now: NOW, lastTrustedNow: NOW, trusted: true });

function policy(revision, mode, enabled = [1, 2, 3]) {
  return { schemaVersion: 1, hostId: HOST, policyRevision: revision, mode, hostEpoch: 1, hostStatus: "enabled",
    hostApproval: "approved", exclusiveOwnerAccountId: mode === "exclusive" ? account(1) : null,
    issuedAt: NOW - 1000, expiresAt: NOW + 600_000,
    members: [1, 2, 3].map((n) => ({ accountId: account(n), status: enabled.includes(n) ? "enabled" : "disabled",
      membershipEpoch: enabled.includes(n) ? 1 : 2 })),
    phoneGrants: [], subjectEpochs: [], revokedLoginSessions: [] };
}

function fixture(t, initial = policy(1, "shared")) {
  const dir = mkdtempSync(join(tmpdir(), "bridge-session-fixture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "sessions");
  mkdirSync(root);
  const filePath = join(dir, "authority.json");
  const open = (fault) => {
    const authority = new AuthorityStore({ filePath, hostId: HOST, fault });
    authority.load({ freshOk: true });
    return authority;
  };
  const authority = open();
  if (initial) authority.mutate((draft) => { draft.policy = initial; draft.policyRevision = initial.policyRevision; });
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const kid = sha256Hex(publicKey);
  const keyset = { schemaVersion: 1, issuer: ISSUER, version: 1, issuedAt: NOW - 1000, expiresAt: NOW + 3_600_000,
    keys: [{ algorithm: "Ed25519", kid, publicKey: publicKey.toString("base64url"),
      purposes: ["business-lease", "host-policy", "session-share-receipt"], notBefore: NOW - 1000, expiresAt: NOW + 3_600_000 }] };
  const envelope = (purpose, payload) => {
    const unsigned = { schemaVersion: 1, issuer: ISSUER, audience: { kind: "host", hostId: HOST }, kid, purpose, payload };
    return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), keys.privateKey).toString("base64url") };
  };
  const actor = (n, validate = () => true) => {
    const body = { schemaVersion: 1, hostId: HOST, accountId: account(n), deviceId: `d_${String(n).repeat(32)}`,
      registrationId: id("reg_", n), leaseId: id("lease_", n), loginSessionId: id("ls_", n),
      deviceKeyFingerprint: "a".repeat(64), authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 },
      policyRevision: initial?.policyRevision ?? 1 };
    return { principal: { ...body, bindingId: `b_${String(n).repeat(32)}` }, validate,
      lease: envelope("business-lease", { ...body, issuedAt: NOW, expiresAt: NOW + 600_000, loginAbsoluteExpiresAt: NOW + 600_000 }) };
  };
  const inventory = new Map();
  const records = new Map();
  const put = (sessionId) => inventory.set(sessionId, { sessionId, workspaceId: "fixture-project", createdAt: NOW });
  const fence = { allWritersFenced: true, completeInventory: true, root };
  let fenced = false;
  const adapter = { kind: "coordinated-test", root, acquireCreationFence() {
    assert.equal(fenced, false);
    fenced = true;
    return { scope: { ...fence, watermark: "fixture-1", sessions: [...inventory.values()],
      creationEvidence: (intent) => records.get(`${intent.actor.accountId}:${intent.operationId}`)?.(intent) ?? null },
    release() { fenced = false; } };
  } };
  const useEvidence = (who, operationId, sessionId, changes = {}) => records.set(`${who.principal.accountId}:${operationId}`, (intent) => ({
    kind: "host-record", completed: true, provenance: "new", sessionId, operationId, hostId: HOST,
    creatorAccountId: who.principal.accountId, requestDigest: intent.requestDigest, sourceSessionId: intent.sourceSessionId,
    requestId: "host-fixture-request", ...changes,
  }));
  const retired = [];
  const receiptRequests = [];
  let overrideReceipt;
  const receipt = (request, replacements = {}) => envelope("session-share-receipt", {
    schemaVersion: 1, hostId: HOST, ownerAccountId: request.ownerLease.payload.accountId, operationId: request.operationId,
    sessionId: request.sessionId, expectedAclRevision: request.expectedAclRevision,
    sharedWithDigest: sha256Hex(platformShareTargetBytes(request.sharedWithAccountIds)),
    nonce: Buffer.alloc(32, receiptRequests.length).toString("base64url"), issuedAt: NOW - 1000, expiresAt: NOW + 1000, ...replacements,
  });
  const service = (store = authority, overrides = {}) => new PlatformSessionService({ authority: store,
    sessionRoot: root, adapter, now: () => NOW, onRecipientRetired: (...args) => retired.push(args),
    receiptVerification: () => ({ issuer: ISSUER, keyset, time: time(), verify: verifyEd25519 }),
    requestShareReceipt: async (args) => { receiptRequests.push(args); return overrideReceipt ? overrideReceipt(args) : receipt(args); },
    ...overrides,
  });
  return { dir, root, authority, open, actor, put, adapter, fence, isFenced: () => fenced, useEvidence, envelope, keyset, service,
    receipt, receiptRequests, retired, overrideReceipt: (fn) => { overrideReceipt = fn; } };
}

async function create(f, service, actor, operationId, sessionId) {
  return service.create(actor, { kind: "create", operationId, input: { requestedId: "not-returned" } }, () => {
    f.put(sessionId);
    f.useEvidence(actor, operationId, sessionId);
    return { id: sessionId };
  });
}

const errorCode = (code) => ({ code });

test("create and fork reconcile only trusted original evidence, reserve candidates, and survive reload", async (t) => {
  const f = fixture(t);
  const first = f.service();
  const owner = f.actor(1);
  const peer = f.actor(2);
  const { sessionId, status } = await create(f, first, owner, op(1), "returned-id");
  assert.equal(status, "committed");
  assert.equal(sessionId, "returned-id");
  assert.equal(first.view(owner, "not-returned"), null);
  assert.equal(first.view(peer, "returned-id"), null);

  let calls = 0;
  const args = { kind: "fork", sourceSessionId: "returned-id", operationId: op(2), input: { sequence: 2 } };
  const fork = await first.create(owner, args, () => {
    calls++;
    f.put("fork-returned");
    f.useEvidence(owner, op(2), "fork-returned", { requestDigest: "0".repeat(64) });
    return { id: "fork-returned" };
  });
  assert.equal(fork.status, "unknown");
  assert.equal(fork.sessionId, null);
  assert.equal(first.view(owner, "fork-returned"), null);
  assert.deepEqual(first.reportUnassigned().sessions.map(({ sessionId, status }) => [sessionId, status]), [["fork-returned", "unknown"]]);
  assert.throws(() => first.withOwnerAssignment({ operationId: id("op_", 7), sessionId: "fork-returned", ownerAccountId: account(2),
    expectedAclRevision: 1, baseAppliedRevision: 1, requestedBy: account(3) }, (apply) => f.authority.mutate(apply)), errorCode("revision/conflict"));

  const restarted = f.service(f.open());
  const unexpected = () => { calls++; throw new Error("duplicate dispatch"); };
  assert.deepEqual(await restarted.create(owner, args, unexpected), fork);
  await assert.rejects(restarted.create(owner, { ...args, input: { sequence: 3 } }, unexpected), errorCode("operation/conflict"));
  await assert.rejects(restarted.create(peer, args, unexpected), errorCode("resource/not-found"));
  assert.equal(calls, 1);
  assert.equal(restarted.reconcileCreation(owner, op(2)).status, "unknown");
  f.useEvidence(owner, op(2), "fork-returned", { provenance: "safe-empty-reuse" });
  assert.equal(restarted.reconcileCreation(owner, op(2)).status, "committed");
  assert.deepEqual(restarted.getAccess(owner, "fork-returned").sharedWith, []);
  assert.equal(restarted.operation(peer, op(2)), null);
  assert.equal(restarted.operation(owner, op(2)).requestId, "host-fixture-request");
});

test("an uncertain legacy fork keeps its original recoverable and hides the unclaimed output", async (t) => {
  const f = fixture(t, policy(1, "exclusive", [1]));
  const owner = f.actor(1);
  f.put("legacy-source");
  const service = f.service();
  const args = { kind: "fork", operationId: op(1), sourceSessionId: "legacy-source", input: {} };
  const first = await service.create(owner, args, () => {
    f.put("unclaimed-result");
    throw Error("host response lost");
  });
  assert.equal(first.status, "unknown");
  assert.equal(service.view(owner, "unclaimed-result"), null);
  const reopened = f.service(f.open());
  assert.deepEqual(await reopened.create(owner, args, () => assert.fail("host was called twice")), first);
  f.useEvidence(owner, op(1), "unclaimed-result");
  assert.equal(reopened.reconcileCreation(owner, op(1)).sessionId, "unclaimed-result");
  assert.equal(reopened.getAccess(owner, "unclaimed-result").ownerAccountId, account(1));
});

test("creation collisions preserve the existing object and the fork source across reload", async (t) => {
  for (const candidate of ["owned-target", "source"]) {
    const f = fixture(t);
    const owner = f.actor(1);
    const peer = f.actor(2);
    const service = f.service();
    await create(f, service, owner, op(1), "owned-target");
    await create(f, service, owner, op(2), "source");
    await service.setAccess(owner, { sessionId: "source", operationId: op(3), expectedRevision: 1, sharedWith: [account(2)] });
    const args = { kind: "fork", operationId: op(1), sourceSessionId: "source", input: {} };
    const before = service.getAccess(owner, candidate);
    let calls = 0;
    const result = await service.create(peer, args, () => {
      calls++;
      f.useEvidence(peer, op(1), candidate, { provenance: "safe-empty-reuse" });
      return { sessionId: candidate, requestId: candidate };
    });
    assert.equal(result.status, "unknown");
    assert.equal(result.sessionId, null);
    assert.equal(result.requestId, null);
    const reopened = f.open();
    const recovered = f.service(reopened);
    assert.deepEqual(recovered.getAccess(owner, candidate), before);
    assert.equal(recovered.getAccess(peer, "source").ownerAccountId, account(1));
    assert.deepEqual(recovered.reconcileCreation(peer, op(1)), result);
    assert.deepEqual(await recovered.create(peer, args, () => { calls++; }), result);
    assert.equal(calls, 1);
    assert.deepEqual(recovered.reportUnassigned().sessions, []);
    const beforeAssignment = reopened.current;
    assert.throws(() => recovered.withOwnerAssignment({ operationId: id("op_", 7), sessionId: candidate, ownerAccountId: account(2),
      expectedAclRevision: before.accessRevision, baseAppliedRevision: 1, requestedBy: account(3) }, (update) => reopened.mutate(update)),
    errorCode("revision/conflict"));
    assert.deepEqual(reopened.current, beforeAssignment);
  }
});

test("an unknown creation reports only unassigned or new candidate rows", async (t) => {
  const f = fixture(t);
  const owner = f.actor(1);
  const service = f.service();
  await create(f, service, owner, op(1), "owned-target");
  f.put("desktop-before");
  const result = await service.create(owner, { kind: "create", operationId: op(2), input: {} }, () => {
    f.put("possible-new-output");
    throw Error("host response lost");
  });
  assert.equal(result.status, "unknown");
  const reopened = f.open();
  const recovered = f.service(reopened);
  assert.equal(recovered.getAccess(owner, "owned-target").ownerAccountId, account(1));
  assert.deepEqual(recovered.reportUnassigned().sessions.map(({ sessionId, status, aclRevision }) => [sessionId, status, aclRevision]),
    [["desktop-before", "unassigned", 1], ["possible-new-output", "unknown", null]]);
  const beforeAssignment = reopened.current;
  assert.throws(() => recovered.withOwnerAssignment({ operationId: id("op_", 7), sessionId: "possible-new-output", ownerAccountId: account(2),
    expectedAclRevision: 1, baseAppliedRevision: 1, requestedBy: account(3) }, (update) => reopened.mutate(update)), errorCode("revision/conflict"));
  assert.deepEqual(reopened.current, beforeAssignment);
});

test("host attach error retains only the trusted extractor's candidate for later proof", async (t) => {
  const f = fixture(t);
  const owner = f.actor(1);
  const service = f.service();
  const trusted = Object.assign(Error("attach failed"), { details: { sessionId: "failed-candidate" } });
  const args = { kind: "create", operationId: op(1), input: {} };
  const unknown = await service.create(owner, args, () => {
    f.put("failed-candidate");
    throw trusted;
  }, undefined, (error) => error === trusted ? error.details.sessionId : null);
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.sessionId, null);
  const restart = f.open();
  assert.equal(restart.current.sessions.operations[0].sessionId, "failed-candidate");
  const reopened = f.service(restart);
  assert.equal(reopened.reconcileCreation(owner, op(1)).status, "unknown");
  f.useEvidence(owner, op(1), "failed-candidate");
  assert.equal(reopened.reconcileCreation(owner, op(1)).sessionId, "failed-candidate");
  assert.deepEqual(reopened.getAccess(owner, "failed-candidate").sharedWith, []);
});

test("unclassified host errors retain no candidate without the trusted extractor", async (t) => {
  const f = fixture(t);
  const owner = f.actor(1);
  const service = f.service();
  const unknown = await service.create(owner, { kind: "create", operationId: op(1), input: {} }, () => {
    throw Object.assign(Error("unclassified"), { sessionId: "forged-candidate", details: { sessionId: "another-candidate" } });
  });
  assert.equal(unknown.status, "unknown");
  assert.equal(f.open().current.sessions.operations[0].sessionId, null);
});

test("a creation interrupted before the dispatch marker never calls the host", async (t) => {
  for (const stage of ["intent", "dispatch"]) {
    const f = fixture(t);
    const owner = f.actor(1);
    let writes = 0;
    const interrupted = f.open({ beforeRename() {
      if (++writes === (stage === "intent" ? 1 : 3)) throw Error("simulated interruption");
    } });
    await assert.rejects(f.service(interrupted).create(owner, { kind: "create", operationId: op(1), input: {} },
      () => assert.fail("host called before durable dispatch marker")), { code: "authority/unavailable" });
    const recovered = f.service(f.open());
    if (stage === "intent") assert.equal(recovered.operation(owner, op(1)), null);
    else {
      assert.equal(recovered.operation(owner, op(1)).status, "intent");
      assert.equal(recovered.reconcileCreation(owner, op(1)).status, "failed");
    }
  }
});

test("creation commit interruptions after dispatch return the original ID and never redispatch", async (t) => {
  for (const phase of ["record", "acl"]) {
    const f = fixture(t);
    const owner = f.actor(1);
    let writesAfterHost = 0;
    let calls = 0;
    const failing = f.open({ beforeRename() {
      if (calls && ++writesAfterHost === (phase === "record" ? 1 : 3)) throw Error("simulated interruption");
    } });
    const args = { kind: "create", operationId: op(1), input: {} };
    await assert.rejects(f.service(failing).create(owner, args, () => {
      calls++;
      f.put("host-created");
      f.useEvidence(owner, op(1), "host-created");
      return { sessionId: "host-created" };
    }), { code: "authority/unavailable", operationId: op(1) });
    assert.notEqual(failing.unavailable, undefined);
    const recovered = f.service(f.open());
    assert.equal(recovered.view(owner, "host-created"), null);
    const unknown = await recovered.create(owner, args, () => { calls++; });
    assert.equal(unknown.status, "unknown");
    assert.equal(unknown.sessionId, null);
    assert.equal(calls, 1);
    assert.equal(recovered.reconcileCreation(owner, op(1)).sessionId, "host-created");
  }
});

test("interruptions after rename block mismatched media and preserve fully witnessed creation", async (t) => {
  for (const rename of [5, 7, 8]) {
    const f = fixture(t);
    const owner = f.actor(1);
    let writes = 0;
    let calls = 0;
    const interrupted = f.open({ afterRename() {
      if (++writes === rename) throw Error("simulated interruption after rename");
    } });
    const service = f.service(interrupted);
    const args = { kind: "create", operationId: op(1), input: {} };
    await assert.rejects(service.create(owner, args, () => {
      calls++;
      f.put("host-created");
      f.useEvidence(owner, op(1), "host-created");
      return { sessionId: "host-created" };
    }), { code: "authority/unavailable", operationId: op(1) });
    assert.equal(service.view(owner, "host-created"), null);
    assert.equal(calls, 1);
    if (rename !== 8) assert.throws(() => f.open(), /rollback witness digest mismatch/);
    else {
      const recovered = f.service(f.open());
      assert.equal(recovered.operation(owner, op(1)).status, "committed");
      assert.equal(recovered.getAccess(owner, "host-created").ownerAccountId, account(1));
      assert.equal((await recovered.create(owner, args, () => assert.fail("witnessed original was dispatched again"))).sessionId, "host-created");
    }
  }
});

test("business ledger settles known failures, keeps unknown, and checks resource authorization before replay", async (t) => {
  const f = fixture(t);
  const service = f.service();
  const owner = f.actor(1);
  const peer = f.actor(2);
  await create(f, service, owner, op(1), "source");
  let calls = 0;
  const args = { operationId: op(2), sessionId: "source", action: "session.send", input: { text: "transient" } };
  const failure = await service.run(owner, args, () => { calls++; throw new Error("known failure"); }, { error: () => "operation/conflict" });
  assert.equal(failure.status, "failed");
  assert.equal(failure.error, "operation/conflict");
  const restart = f.service(f.open());
  assert.deepEqual(await restart.run(owner, args, () => { calls++; }), failure);
  await assert.rejects(restart.run(peer, args, () => { calls++; }), errorCode("resource/not-found"));
  assert.equal(calls, 1);
  assert.equal((await restart.run(owner, { ...args, operationId: op(3) }, () => { throw new Error("transport timeout"); })).status, "unknown");
  assert.equal(restart.operation(owner, op(3)).status, "unknown");
  assert.equal(restart.getAccess(owner, "source").ownerAccountId, account(1));
});

test("downstream send keys preserve actor scope and the ledger retains the original owner", async (t) => {
  const f = fixture(t);
  const owner = f.actor(1);
  const peer = f.actor(2);
  const service = f.service();
  await create(f, service, owner, op(1), "source");
  await service.setAccess(owner, { sessionId: "source", operationId: op(2), expectedRevision: 1, sharedWith: [account(2)] });
  const args = { operationId: op(3), sessionId: "source", action: "session.send", input: { text: "same input" } };
  const committed = [];
  const calls = new Set();
  for (const actor of [owner, peer]) {
    committed.push(await service.run(actor, args, () => {
      const hostRequestId = platformSessionHostRequestId(actor.principal, args.operationId);
      assert.equal(calls.has(hostRequestId), false);
      calls.add(hostRequestId);
      return { requestId: hostRequestId };
    }));
  }
  assert.equal(committed.every((result) => result.status === "committed" && calls.has(result.requestId)), true);
  const reopened = f.open();
  const recovered = f.service(reopened);
  for (const [index, actor] of [owner, peer].entries()) {
    assert.deepEqual(await recovered.run(actor, args, () => assert.fail("original replay called host")), committed[index]);
    await assert.rejects(recovered.run(actor, { ...args, input: { text: "different" } }, () => assert.fail("digest conflict called host")), errorCode("operation/conflict"));
    const row = reopened.current.sessions.operations.find((row) => row.operationId === args.operationId && row.actor.accountId === actor.principal.accountId);
    assert.equal(row.hostRequestId, committed[index].requestId);
    assert.equal(row.ownerAccountId, account(1));
    assert.equal(reopened.current.audit.some(({ event, operationId, detail }) => event === "session.operation.committed"
      && operationId === args.operationId && detail.actorAccountId === actor.principal.accountId
      && detail.ownerAccountId === account(1) && detail.hostRequestId === row.hostRequestId), true);
  }
});

test("an unknown pending answer can settle only its original operation using exact evidence", async (t) => {
  const f = fixture(t);
  const service = f.service();
  const owner = f.actor(1);
  const peer = f.actor(2);
  await create(f, service, owner, op(1), "source");
  const payload = { answers: [{ id: "question", selected: ["abc"], custom: "private answer" }] };
  const original = { operationId: op(2), sessionId: "source", action: "question/respond", input: { pendingId: "p_fixture", payload } };
  const evidence = { submitted: true, settleState: "settled" };
  let submitted = 0;
  assert.equal((await service.run(owner, original, () => { submitted++; }, { result: () => "unknown" })).status, "unknown");
  assert.equal((await service.run(owner, { ...original, operationId: op(3) }, () => { throw Error("uncertain"); })).status, "unknown");
  assert.equal(JSON.stringify(f.authority.current).includes("private answer"), false);
  const restarted = f.service(f.open());
  assert.equal(restarted.reconcileBusiness(peer, op(2), () => assert.fail("unauthorized evidence lookup")), null);
  assert.equal(restarted.reconcileBusiness(owner, op(2), ({ matchesPayload }) => {
    assert.equal(matchesPayload({ answers: [] }), false);
    return evidence;
  }).status, "unknown");
  assert.equal(restarted.reconcileBusiness(owner, op(3), ({ operationId }) => operationId === op(2) ? evidence : undefined).status, "unknown");
  assert.equal(restarted.reconcileBusiness(owner, op(2), ({ deviceId, bindingId, pendingId, kind, operationId, matchesPayload }) => {
    assert.deepEqual({ deviceId, bindingId, pendingId, kind, operationId }, {
      deviceId: owner.principal.deviceId, bindingId: owner.principal.bindingId, pendingId: "p_fixture", kind: "question", operationId: op(2),
    });
    assert.equal(matchesPayload(payload), true);
    return evidence;
  }).status, "committed");
  const recovered = f.service(f.open());
  assert.equal(recovered.reconcileBusiness(owner, op(2), () => assert.fail("terminal evidence lookup")).status, "committed");
  assert.equal((await recovered.run(owner, original, () => { submitted++; })).status, "committed");
  assert.equal(submitted, 1);
});

test("sharing commits ACL, nonce, receipt and actor audit together and retires only affected grants", async (t) => {
  const f = fixture(t);
  const owner = f.actor(1);
  const peer = f.actor(2);
  const other = f.actor(3);
  const service = f.service();
  await create(f, service, owner, op(1), "source");
  const args = { operationId: op(2), sessionId: "source", expectedRevision: 1, sharedWith: [account(3), account(2)] };
  let responseFence;
  const shared = await service.setAccess(owner, args, (check) => { responseFence = check; });
  assert.equal(shared.accessRevision, 2);
  assert.equal(responseFence(), true);
  assert.equal(service.getAccess(peer, "source").canManageSharing, false);
  assert.equal(f.authority.current.sessions.consumedShareNonces.length, 1);
  assert.equal(f.authority.current.sessions.shares[0].actor.registrationId, owner.principal.registrationId);
  assert.equal(f.authority.current.audit.at(-1).detail.actorAccountId, account(1));
  const peerVersion = service.versionFor(peer, "source");
  const otherRevision = service.listRevision(other);
  await assert.rejects(service.setAccess(peer, { ...args, operationId: op(5), sharedWith: [account(3)] }), errorCode("permission/denied"));

  const restarted = f.service(f.open());
  assert.deepEqual(await restarted.setAccess(owner, { ...args, sharedWith: [account(2), account(3)] }), shared);
  assert.equal(f.receiptRequests.length, 1);
  await assert.rejects(restarted.setAccess(owner, { ...args, sharedWith: [] }), errorCode("operation/conflict"));
  await assert.rejects(restarted.setAccess(owner, { ...args, operationId: op(4), sharedWith: [] }), errorCode("revision/conflict"));

  f.overrideReceipt((request) => f.receipt(request, { nonce: Buffer.alloc(32, 1).toString("base64url") }));
  await assert.rejects(restarted.setAccess(owner, { ...args, operationId: op(3), expectedRevision: 2, sharedWith: [account(2)] }), errorCode("auth/replay"));
  f.overrideReceipt(undefined);
  const removed = await restarted.setAccess(owner, { ...args, operationId: op(3), expectedRevision: 2, sharedWith: [account(2)] });
  assert.equal(removed.accessRevision, 3);
  assert.equal(restarted.versionFor(peer, "source"), peerVersion);
  assert.equal(restarted.view(other, "source"), null);
  assert.notEqual(restarted.listRevision(other), otherRevision);
  assert.deepEqual(f.retired, [["source", account(3)]]);

  const saved = f.open();
  const savedService = f.service(saved);
  let authorized = true;
  const liveOwner = f.actor(1, () => authorized);
  const beforeReplay = saved.current;
  const requestsBefore = f.receiptRequests.length;
  assert.deepEqual(await savedService.setAccess(liveOwner, args, (check) => { responseFence = check; }), shared);
  assert.equal(responseFence(), true);
  assert.equal(savedService.getAccess(liveOwner, "source").accessRevision, 3);
  assert.deepEqual(saved.current, beforeReplay);
  assert.equal(f.receiptRequests.length, requestsBefore);
  assert.deepEqual(f.retired, [["source", account(3)]]);
  authorized = false;
  assert.equal(responseFence(), false);
  await assert.rejects(savedService.setAccess(liveOwner, args), errorCode("permission/denied"));
});

test("a failed share commit leaves the ACL, receipt, nonce, and audit unchanged", async (t) => {
  const f = fixture(t);
  const owner = f.actor(1);
  await create(f, f.service(), owner, op(1), "source");
  const args = { operationId: op(2), sessionId: "source", expectedRevision: 1, sharedWith: [account(2)] };
  const before = f.authority.current;
  const failing = f.open({ beforeRename() { throw Error("simulated pre-rename failure"); } });
  await assert.rejects(f.service(failing).setAccess(owner, args));
  const reopened = f.open();
  assert.equal(reopened.unavailable, undefined);
  assert.deepEqual(reopened.current.sessions, before.sessions);
  assert.deepEqual(reopened.current.audit, before.audit);
  const savedReceipt = f.receipt(f.receiptRequests[0]);
  f.overrideReceipt(() => savedReceipt);
  const result = await f.service(reopened).setAccess(owner, args);
  assert.equal(result.accessRevision, 2);
  assert.equal(reopened.current.sessions.consumedShareNonces.length, 1);
  assert.equal(reopened.current.sessions.shares.length, 1);
});

function controlDelivery(f, { n, cursor = n, type, payload, prior, proposal }) {
  const operationId = id("op_", n);
  const desiredRevision = proposal.policyRevision;
  const operation = type ? { schemaVersion: 1, operationId, type, payload,
    status: "pending_sync", requestedBy: account(3), requestedAt: NOW, updatedAt: NOW,
    expectedRevision: desiredRevision - 1, desiredRevision, resultRevision: null,
    controlCursor: cursor, payloadHash: "a".repeat(64), lastReconciledAt: null, error: null } : undefined;
  return { cursor, operationId, desiredRevision, baseAppliedRevision: prior, kind: operation ? "operation" : "policy",
    operation, snapshot: f.envelope("host-policy", proposal) };
}

function controlClient(f, sessions, serve) {
  const challenge = { schemaVersion: 1, challengeId: id("ch_", 1), nonce: Buffer.alloc(32).toString("base64url"),
    purpose: "host-control-ack", issuer: ISSUER, audience: { kind: "platform", platformId: ISSUER }, subject: null,
    loginSessionId: null, leaseId: null, bindingId: null, origin: ORIGIN, method: "POST", path: "/api/v1/bridge/control-acks",
    bodyDigest: "a".repeat(64), connectionNonce: null, issuedAt: NOW - 1000, expiresAt: NOW + 1000 };
  const transport = { origin: ORIGIN, async send(req) {
    if (req.path === "/api/v1/auth/challenges") return { status: 201, json: () => challenge };
    return { status: 200, json: () => serve(JSON.parse(req.body)) };
  } };
  return new PlatformControlClient({ hostId: HOST, authority: f.authority, sessions, transport, time,
    signer: { fingerprint: "0".repeat(64), publicKey: "0".repeat(43), sign: () => new Uint8Array(64) },
    trust: { keyset: f.keyset, platformId: ISSUER, recordSignedLifetime: () => true, halt() {} }, verify: verifyEd25519 });
}

test("frozen control applies conversion and assignment CAS in one authority commit", async (t) => {
  const f = fixture(t, policy(1, "exclusive", [1]));
  const service = f.service();
  const owner = f.actor(1);
  const mode = (mode, revision, enabled, n, prior) => controlDelivery(f, { n, type: "instance.mode.set", prior,
    payload: { hostId: HOST, mode, exclusiveOwnerAccountId: mode === "shared" ? null : account(1) }, proposal: policy(revision, mode, enabled) });
  const assignment = (revision, n, aclRevision) => controlDelivery(f, { n, prior: 2, type: "session.owner.assign",
    payload: { hostId: HOST, sessionId: "desktop-new", ownerAccountId: account(2), expectedAclRevision: aclRevision },
    proposal: policy(revision, "shared") });
  f.put("desktop-old");
  let delivery = mode("shared", 2, [1, 2, 3], 1, 1);
  let rejectAck = true;
  const control = controlClient(f, service, (ack) => {
    if (ack.status === "applied" && delivery.operation.type === "instance.mode.set") {
      assert.equal(f.authority.current.policy.mode, "shared");
      assert.equal(service.getAccess(owner, "desktop-old").ownerAccountId, account(1));
      assert.equal(f.isFenced(), false);
    }
    return { ack, delivery: rejectAck ? null : delivery, operation: null };
  });
  await assert.rejects(control.applyAndAck(delivery), /ACK frozen proposal mismatch/);
  assert.equal(f.authority.current.policyRevision, 2);
  assert.equal(f.authority.current.controlCursor, 0);
  assert.equal(f.open().current.sessions.catalog.length, 1);
  rejectAck = false;
  assert.equal((await control.applyAndAck(delivery)).ack.status, "applied");
  assert.equal(f.authority.current.controlCursor, 1);

  f.put("desktop-new");
  assert.deepEqual(service.reportUnassigned().sessions.map(({ sessionId, aclRevision }) => [sessionId, aclRevision]), [["desktop-new", 1]]);
  delivery = assignment(3, 2, 2);
  assert.equal((await control.applyAndAck(delivery)).ack.error, "revision/conflict");
  assert.equal(f.authority.current.policyRevision, 2);
  delivery = assignment(4, 3, 1);
  assert.equal((await control.applyAndAck(delivery)).ack.status, "applied");
  assert.equal(service.getAccess(f.actor(2), "desktop-new").ownerAccountId, account(2));
  assert.equal(f.open().current.policyRevision, 4);
  delivery = mode("exclusive", 5, [1], 4, 4);
  assert.equal((await control.applyAndAck(delivery)).ack.error, "instance/mode-blocked");
  assert.equal(f.authority.current.policy.mode, "shared");
});

test("initial shared and explicit conversion require same-root complete all-writer evidence", async (t) => {
  const f = fixture(t, null);
  const service = f.service();
  let delivery = controlDelivery(f, { n: 1, prior: 0, proposal: policy(1, "shared") });
  const control = controlClient(f, service, (ack) => ({ ack, delivery, operation: null }));
  f.fence.allWritersFenced = false;
  assert.equal((await control.applyAndAck(delivery)).ack.error, "authority/unavailable");
  assert.equal(f.authority.current.policy, null);
  f.fence.allWritersFenced = true;
  f.fence.root = f.dir;
  delivery = controlDelivery(f, { n: 2, prior: 0, proposal: policy(2, "shared") });
  assert.equal((await control.applyAndAck(delivery)).ack.error, "authority/unavailable");
  assert.equal(f.authority.current.policy, null);

  f.fence.root = f.root;
  let durableCommitsFenced = 0;
  const reopened = f.open({ beforeRename() { if (f.isFenced()) durableCommitsFenced++; } });
  const initialControl = controlClient({ ...f, authority: reopened }, f.service(reopened), (ack) => ({ ack, delivery, operation: null }));
  delivery = controlDelivery(f, { n: 3, prior: 0, proposal: policy(3, "shared") });
  assert.equal((await initialControl.applyAndAck(delivery)).ack.status, "applied");
  assert.equal(reopened.current.policy.mode, "shared");
  assert.equal(durableCommitsFenced, 2); // Snapshot and witness, before polling-cursor finalization.
});

test("legacy callback and invalid acquisition adapters cannot start a conversion commit", async (t) => {
  for (const behavior of ["thenable", "rejected", "double-callback", "callback-then-throw", "late-callback"]) {
    const f = fixture(t, policy(1, "exclusive", [1]));
    f.put("existing-session");
    const before = f.authority.current;
    let legacyCalls = 0;
    let mutations = 0;
    let acknowledgments = 0;
    const lease = f.adapter.acquireCreationFence();
    lease.release();
    let adapter = { kind: "coordinated-test", root: f.root, withCreationFence(apply) {
      legacyCalls++;
      if (behavior === "late-callback") { queueMicrotask(() => apply(lease.scope)); return; }
      apply(lease.scope);
      if (behavior === "double-callback") apply(lease.scope);
      else throw Error("adapter threw after callback");
    } };
    if (behavior === "thenable" || behavior === "rejected") adapter = { kind: "coordinated-test", root: f.root, acquireCreationFence() {
      const { scope } = lease;
      if (behavior === "rejected") return Promise.reject(Error("asynchronous acquisition"));
      return { scope, release: () => assert.fail("invalid acquisition was accepted"), then: () => assert.fail("thenable was invoked") };
    } };
    const service = f.service(f.authority, { adapter });
    const delivery = controlDelivery(f, { n: 1, type: "instance.mode.set", prior: 1,
      payload: { hostId: HOST, mode: "shared", exclusiveOwnerAccountId: null }, proposal: policy(2, "shared") });
    const control = controlClient(f, service, (ack) => {
      assert.equal(ack.status, "blocked");
      assert.equal(ack.error, "authority/unavailable");
      acknowledgments++;
      return { ack, delivery, operation: null };
    });
    assert.throws(() => service.withConversion(policy(2, "shared"), delivery.operationId, (update) => {
      mutations++;
      return f.authority.mutate(update);
    }), errorCode("authority/unavailable"));
    assert.deepEqual(f.open().current, before);
    assert.equal((await control.applyAndAck(delivery)).ack.status, "blocked");
    const after = f.open().current;
    assert.deepEqual(after.policy, before.policy);
    assert.deepEqual(after.sessions, before.sessions);
    assert.equal(after.audit.some((row) => row.event === "session.mode.apply"), false);
    assert.equal(after.operationResults[delivery.operationId]?.status, "blocked");
    assert.equal(legacyCalls, 0);
    assert.equal(mutations, 0);
    assert.equal(acknowledgments, 1);
  }
});
