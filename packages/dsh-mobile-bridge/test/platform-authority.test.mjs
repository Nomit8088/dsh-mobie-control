// Durable authority store: all-or-nothing commit, high-water, crash/restart,
// future-schema-before-write, corrupt-file rejection. No signing involved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthorityStore, AuthoritySchemaError, AuthorityCommitError } from "../src/platform-authority.ts";

const HOST = "h_" + "a".repeat(32);

function tmpFile() {
  const dir = mkdtempSync(join(tmpdir(), "authority-"));
  return join(dir, "authority.json");
}

test("fresh initialize persists an empty snapshot that reloads", () => {
  const filePath = tmpFile();
  const store = new AuthorityStore({ filePath, hostId: HOST });
  store.load();
  store.initializeFresh();
  assert.equal(store.current.controlCursor, 0);
  assert.equal(store.current.policy, null);
  assert.ok(existsSync(filePath));
  const again = new AuthorityStore({ filePath, hostId: HOST });
  again.load();
  assert.equal(again.current.hostId, HOST);
});

test("mutate is all-or-nothing: only publishes after a durable write", () => {
  const filePath = tmpFile();
  const store = new AuthorityStore({ filePath, hostId: HOST });
  store.load();
  store.mutate((draft) => {
    draft.controlCursor = 4;
  });
  assert.equal(store.current.controlCursor, 4);
  const reloaded = new AuthorityStore({ filePath, hostId: HOST });
  reloaded.load();
  assert.equal(reloaded.current.controlCursor, 4, "cursor high-water survives restart");
});

test("a failing commit leaves both memory and file untouched (no publish, no ACK path)", () => {
  const filePath = tmpFile();
  let armed = false;
  const store = new AuthorityStore({
    filePath,
    hostId: HOST,
    fault: {
      beforeRename: () => {
        if (armed) throw new Error("injected crash before rename");
      },
    },
  });
  store.load();
  store.mutate((draft) => {
    draft.controlCursor = 1;
  });
  const before = readFileSync(filePath, "utf8");
  armed = true;
  assert.throws(
    () => store.mutate((draft) => {
      draft.controlCursor = 9;
    }),
    (error) => error instanceof AuthorityCommitError,
  );
  assert.equal(store.current.controlCursor, 1, "in-memory state not advanced on failed commit");
  assert.equal(readFileSync(filePath, "utf8"), before, "on-disk state not advanced on failed commit");
  armed = false;
});

test("future schema is rejected before any write; file is left byte-identical", () => {
  const filePath = tmpFile();
  const future = { schemaVersion: 99, hostId: HOST, policy: null, policyRevision: 0, revokedLoginSessions: [], controlCursor: 0, operationResults: {}, audit: [] };
  writeFileSync(filePath, JSON.stringify(future), "utf8");
  const before = readFileSync(filePath, "utf8");
  const store = new AuthorityStore({ filePath, hostId: HOST });
  assert.throws(() => store.load(), AuthoritySchemaError);
  assert.equal(readFileSync(filePath, "utf8"), before, "future schema rejected before write");
});

test("corrupt authority file is a hard error, never a silent fresh bootstrap", () => {
  const filePath = tmpFile();
  writeFileSync(filePath, "{ not json", "utf8");
  const store = new AuthorityStore({ filePath, hostId: HOST });
  assert.throws(() => store.load(), AuthorityCommitError);
});

test("initializeFresh writes the file and a mismatched hostId is rejected", () => {
  const filePath = tmpFile();
  const store = new AuthorityStore({ filePath, hostId: HOST });
  store.initializeFresh();
  assert.ok(existsSync(filePath));
  const other = new AuthorityStore({ filePath, hostId: "h_" + "b".repeat(32) });
  assert.throws(() => other.load(), AuthoritySchemaError);
});

// --- Rollback witness: fail-closed absence + post-rename fence -----------------

test("a post-rename commit failure leaves new bytes on disk but reload fails closed (witness not advanced)", () => {
  const filePath = tmpFile();
  let armed = false;
  const store = new AuthorityStore({
    filePath,
    hostId: HOST,
    fault: {
      afterRename: () => {
        if (armed) throw new Error("injected crash after rename");
      },
    },
  });
  store.load();
  store.mutate((draft) => {
    draft.controlCursor = 1;
  });
  armed = true;
  assert.throws(
    () => store.mutate((draft) => {
      draft.controlCursor = 9;
    }),
    (error) => error instanceof AuthorityCommitError,
  );
  assert.equal(store.current.controlCursor, 1, "in-memory state not advanced on failed commit");
  // The rename DID land: the main file now holds cursor 9 while the witness still
  // describes cursor 1 (it was never advanced). A subsequent boot must refuse to
  // trust the newer bytes rather than silently accept a torn commit.
  assert.match(readFileSync(filePath, "utf8"), /"controlCursor":9/);
  const reloaded = new AuthorityStore({ filePath, hostId: HOST });
  assert.throws(() => reloaded.load(), AuthorityCommitError);
});

test("a snapshot present without a rollback witness fails closed (no silent trust)", () => {
  const filePath = tmpFile();
  const witnessPath = `${filePath}.witness`;
  const store = new AuthorityStore({ filePath, hostId: HOST });
  store.initializeFresh();
  assert.ok(existsSync(witnessPath));
  rmSync(witnessPath);
  const reloaded = new AuthorityStore({ filePath, hostId: HOST });
  assert.throws(
    () => reloaded.load(),
    (error) => error instanceof AuthorityCommitError && /witness/.test(error.message),
  );
});

test("a missing snapshot with a witness present is an error, not a fresh boot", () => {
  const filePath = tmpFile();
  const store = new AuthorityStore({ filePath, hostId: HOST });
  store.initializeFresh();
  rmSync(filePath);
  const reloaded = new AuthorityStore({ filePath, hostId: HOST });
  assert.throws(
    () => reloaded.load({ freshOk: true }),
    (error) => error instanceof AuthorityCommitError && /witness/.test(error.message),
  );
});

test("first boot with no snapshot and no witness creates an empty snapshot AND a witness", () => {
  const filePath = tmpFile();
  const witnessPath = `${filePath}.witness`;
  const store = new AuthorityStore({ filePath, hostId: HOST });
  store.load({ freshOk: true });
  assert.equal(store.current.controlCursor, 0);
  assert.ok(existsSync(filePath));
  assert.ok(existsSync(witnessPath), "fresh boot must persist a rollback witness, not erase absence");
});
