import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inputFixture } from "./fixtures/task-input.mjs";

function workspace(t) {
  const directory = fs.mkdtempSync(join(tmpdir(), "input-recovery-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("lost association response survives a host restart without another upload or dispatch", t => {
  const dir = workspace(t);
  const f = inputFixture(dir);
  const uploads = t.mock.method(f.store, "chunk");
  const dispatch = t.mock.fn(() => true);
  const input = f.stage();
  f.store.prepareCommand(f.authority, input);
  assert.ok(dispatch());
  f.store.associateCommand(f.authority, input);
  f.store.dispose();
  const g = inputFixture(dir);
  t.after(() => g.store.dispose());
  const lookup = t.mock.method(g.store, "receiptEvidence");
  for (let i = 0; i < 2; i++) {
    const rows = g.store.receiptEvidence(g.authority, g.query);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].evidence, "associated");
    assert.equal(rows[0].digest, f.ref.digest);
    assert.equal(rows[0].cleanup, "released");
  }
  assert.throws(() => g.store.prepareCommand(g.authority, input));
  assert.deepEqual([uploads, dispatch, lookup].map(fn => fn.mock.callCount()), [1, 1, 2]);
  console.log("upload, dispatch, lookup", [uploads, dispatch, lookup].map(fn => fn.mock.callCount()));
});

test("revoked bytes with a failed unlink remain charged without blocking another account's reads", t => {
  const dir = workspace(t);
  const f = inputFixture(dir, { maxActiveGroups: 2 });
  t.after(() => f.store.dispose());
  f.stage();
  const peer = { ...f.authority, recheck: () => ({ ...f.binding, accountId: "peer" }) };
  const upload = t.mock.method(f.store, "chunk");
  f.store.chunk(peer, f.chunk);
  const original = fs.unlinkSync;
  const unlink = t.mock.method(fs, "unlinkSync", path => {
    if (String(path).startsWith(dir) && String(path).endsWith(".part")) throw new Error("synthetic failure");
    return original(path);
  });
  syncBuiltinESMExports();
  try {
    f.store.revokeAccount(f.binding.accountId);
    assert.equal(f.store.inspect(f.authority, f.ref.referenceId), null);
    assert.equal(f.store.inspect(peer, f.ref.referenceId)?.state, "verified");
    assert.throws(() => f.store.chunk(peer, { ...f.chunk, referenceId: "third" }));
    assert.ok(unlink.mock.callCount() > 0);
    console.log("peer upload attempts, cleanup attempts", upload.mock.callCount(), unlink.mock.callCount());
  } finally {
    unlink.mock.restore();
    syncBuiltinESMExports();
  }
});
