// Regression: an `instance.mode.set` (the operation that grants business
// admission) MUST be ACKed as `blocked` — never applied — when there is no
// verified durable provider (A-05). A merely-running control loop is not
// evidence. This is the fail-closed default the production wiring relies on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PlatformControlClient } from "../src/platform-control.ts";
import { AuthorityStore } from "../src/platform-authority.ts";

const HOST = "h_" + "1".repeat(32);
const OWNER = "acc_" + Buffer.alloc(16, 1).toString("base64url");
const OP = "op_" + Buffer.alloc(16, 2).toString("base64url");
const NOW = Date.now();

function modeDelivery() {
  return {
    cursor: 1,
    operationId: OP,
    desiredRevision: 2,
    baseAppliedRevision: 0,
    kind: "operation",
    operation: {
      schemaVersion: 1,
      operationId: OP,
      type: "instance.mode.set",
      payload: { hostId: HOST, mode: "exclusive", exclusiveOwnerAccountId: OWNER },
      status: "pending_sync",
      requestedBy: OWNER,
      requestedAt: NOW,
      updatedAt: NOW,
      expectedRevision: 1,
      desiredRevision: 2,
      resultRevision: null,
      controlCursor: 1,
      payloadHash: "a".repeat(64),
      lastReconciledAt: null,
      error: null,
    },
  };
}

/** A transport that only serves the ACK POST; no snapshot is returned. */
function fakeTransport() {
  const sent = [];
  const now = Date.now();
  const challenge = {
    schemaVersion: 1,
    challengeId: "ch_" + Buffer.alloc(16).toString("base64url"),
    nonce: Buffer.alloc(32).toString("base64url"),
    purpose: "host-control-ack",
    issuer: "plat_fixture",
    audience: { kind: "platform", platformId: "plat_fixture" },
    subject: null,
    loginSessionId: null,
    leaseId: null,
    bindingId: null,
    origin: "https://gateway.fixture.example.com",
    method: "POST",
    path: "/api/v1/bridge/control-acks",
    bodyDigest: "a".repeat(64),
    connectionNonce: null,
    issuedAt: now - 1000,
    expiresAt: now + 30_000,
  };
  return {
    origin: "https://gateway.fixture.example.com",
    sent,
    async send(request) {
      sent.push(request);
      if (request.path === "/api/v1/auth/challenges") {
        // The control client fetches a fully-shaped challenge before signing.
        return { status: 201, headers: {}, text: "", json: () => challenge };
      }
      return { status: 200, headers: {}, text: "", json: () => ({ delivery: null, ack: JSON.parse(request.body), operation: null }) };
    },
  };
}

function makeClient(dir, canApplyMode) {
  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId: HOST });
  authority.load({ freshOk: true });
  const transport = fakeTransport();
  const client = new PlatformControlClient({
    hostId: HOST,
    transport,
    signer: { fingerprint: "0".repeat(64), publicKey: "0".repeat(43), sign: () => new Uint8Array(64) },
    authority,
    trust: { keyset: null, halt() {} },
    time: () => ({ now: NOW, lastTrustedNow: NOW, trusted: true }),
    verify: () => false,
    canApplyMode,
  });
  return { authority, client };
}

test("mode.set is blocked (never applied) without a verified durable provider", async () => {
  const dir = mkdtempSync(join(tmpdir(), "control-block-"));
  const { authority, client } = makeClient(dir, () => false);
  const delivery = modeDelivery();
  const { ack } = await client.applyAndAck(delivery);
  assert.equal(ack.status, "blocked");
  assert.equal(ack.error, "authority/unavailable");
  assert.equal(ack.resultRevision, null);
  const stored = authority.operationResult(OP);
  assert.equal(stored.status, "blocked");
  // No policy / owner was advanced: business admission stays impossible.
  assert.equal(authority.current.policyRevision, 0);
  assert.equal(authority.current.policy, null);
});

test("mode.set is blocked (never applied) when the center delivers no signed target snapshot (C-02)", async () => {
  // Even with a verified provider, a bare revision bump is not a complete host
  // authority. `applied` requires the durable mode+owner+policy commit that only
  // the signed proposal snapshot can supply (the real gateway freezes it into the
  // delivery), so this delivery must be terminally blocked instead of ACKed.
  const dir = mkdtempSync(join(tmpdir(), "control-apply-"));
  const { authority, client } = makeClient(dir, () => true);
  const { ack } = await client.applyAndAck(modeDelivery());
  assert.equal(ack.status, "blocked");
  assert.equal(ack.error, "revision/conflict");
  assert.equal(ack.resultRevision, null);
  assert.equal(authority.current.policyRevision, 0);
  assert.equal(authority.current.policy, null);
});
