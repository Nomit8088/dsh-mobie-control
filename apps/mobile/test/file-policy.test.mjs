/**
 * File policy engine coverage (D2, 需求① 读写分离):
 *  - longest-prefix grant selection with strictest-wins;
 *  - read allows on ro grants, writes refuse;
 *  - writes need a live WriteTicket (needs-confirm → approve → consume);
 *  - revocation and expiry fail closed.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { FilePolicyEngine, selectGrant } from "../src/device/file-policy.ts";

function memoryStore() {
  const state = new Map();
  let grants = [];
  let tickets = [];
  let audit = [];
  return {
    state,
    get grants() {
      return grants;
    },
    async loadGrants() {
      return [...grants];
    },
    async saveGrants(next) {
      grants = [...next];
    },
    async loadTickets() {
      return [...tickets];
    },
    async saveTickets(next) {
      tickets = [...next];
    },
    async appendAudit(entry) {
      audit.push(entry);
    },
    async loadAudit(limit) {
      return audit.slice(-limit);
    },
  };
}

function grant(overrides = {}) {
  return {
    grantId: "g1",
    displayName: "DCIM",
    treeUri: "content://tree/primary:DCIM",
    mode: "ro",
    source: "saf",
    expiresAt: null,
    createdAt: 0,
    ...overrides,
  };
}

test("selectGrant: exact and nested coverage, separator boundaries", () => {
  const dcim = grant();
  const picked = selectGrant([dcim], "content://tree/primary:DCIM/Camera/x.jpg", 0);
  assert.equal("grant" in picked, true);
  const sibling = selectGrant([dcim], "content://tree/primary:DCIM-evil", 0);
  assert.equal("deny" in sibling && sibling.deny, "outside-root");
});

test("selectGrant: deepest root wins; ro wins over rw at equal depth", () => {
  const wide = grant({ grantId: "wide", treeUri: "content://tree/primary:", mode: "rw" });
  const deep = grant({ grantId: "deep", treeUri: "content://tree/primary:DCIM", mode: "ro" });
  const picked = selectGrant([wide, deep], "content://tree/primary:DCIM/a.jpg", 0);
  assert.equal("grant" in picked && picked.grant.grantId, "deep");
});

test("expired and revoked grants never cover", () => {
  assert.equal("deny" in selectGrant([grant({ expiresAt: 5 })], "content://tree/primary:DCIM/a", 10), true);
  assert.equal("deny" in selectGrant([grant({ revokedAt: 1 })], "content://tree/primary:DCIM/a", 10), true);
});

test("read resolves on an ro grant; write refuses read-only", async () => {
  const store = memoryStore();
  await store.saveGrants([grant()]);
  const engine = new FilePolicyEngine(store, () => 100);
  const read = await engine.resolveRead("content://tree/primary:DCIM/a.jpg");
  assert.equal(read.kind, "allow");
  const write = await engine.resolveWrite("content://tree/primary:DCIM/a.jpg", 12);
  assert.equal(write.kind, "deny");
  assert.equal(write.kind === "deny" && write.reason, "read-only");
});

test("write on rw grant requires a ticket: needs-confirm → approve → allow → consume", async () => {
  const store = memoryStore();
  await store.saveGrants([grant({ mode: "rw" })]);
  const engine = new FilePolicyEngine(store, () => 100);

  const first = await engine.resolveWrite("content://tree/primary:DCIM/notes/a.md", 12);
  assert.equal(first.kind, "needs-confirm");

  const ticket = await engine.approveWrite("g1", "content://tree/primary:DCIM/notes");
  const second = await engine.resolveWrite("content://tree/primary:DCIM/notes/a.md", 12);
  assert.equal(second.kind, "allow");
  assert.equal(second.kind === "allow" && second.viaTicket?.ticketId, ticket.ticketId);

  const consumed = await engine.consumeTicket(ticket.ticketId, "content://tree/primary:DCIM/notes/a.md");
  assert.deepEqual(consumed, { ok: true });
});

test("ticket scope is bounded: outside prefix and expiry deny", async () => {
  const store = memoryStore();
  await store.saveGrants([grant({ mode: "rw" })]);
  let now = 100;
  const engine = new FilePolicyEngine(store, () => now);
  const ticket = await engine.approveWrite("g1", "content://tree/primary:DCIM/notes");
  const outside = await engine.consumeTicket(ticket.ticketId, "content://tree/primary:DCIM/other/b.md");
  assert.equal(outside.ok, false);
  now = ticket.expiresAt + 1;
  const expired = await engine.consumeTicket(ticket.ticketId, "content://tree/primary:DCIM/notes/a.md");
  assert.equal(expired.ok, false);
  const resolveAfter = await engine.resolveWrite("content://tree/primary:DCIM/notes/a.md");
  assert.equal(resolveAfter.kind, "needs-confirm");
});

test("revoking a grant kills its outstanding tickets", async () => {
  const store = memoryStore();
  await store.saveGrants([grant({ mode: "rw" })]);
  const engine = new FilePolicyEngine(store, () => 100);
  await engine.approveWrite("g1", "content://tree/primary:DCIM");
  await engine.revokeGrant("g1");
  const decision = await engine.resolveWrite("content://tree/primary:DCIM/a.md");
  assert.equal(decision.kind, "deny");
});

test("re-granting the same root refreshes instead of duplicating", async () => {
  const store = memoryStore();
  const engine = new FilePolicyEngine(store, () => 100);
  await engine.addGrant({ displayName: "A", treeUri: "content://tree/primary:DCIM", mode: "ro", source: "saf", expiresAt: null });
  await engine.addGrant({ displayName: "A2", treeUri: "content://tree/primary:DCIM", mode: "rw", source: "saf", expiresAt: null });
  const grants = await engine.listGrants();
  assert.equal(grants.length, 1);
  assert.equal(grants[0].mode, "rw");
  assert.equal(grants[0].displayName, "A2");
});

test("audit records decisions without content", async () => {
  const store = memoryStore();
  await store.saveGrants([grant()]);
  const engine = new FilePolicyEngine(store, () => 100);
  await engine.resolveRead("content://tree/primary:DCIM/a.jpg");
  const log = await engine.recentAudit(10);
  assert.equal(log.length, 1);
  assert.equal(log[0].decision, "allow");
  assert.equal(log[0].op, "read");
});
