/**
 * Dedicated tests for the M1-B3 standalone `task/input/chunk` staging adapter.
 *
 * Everything runs against a synthetic temporary directory and an injected
 * authority seam. No real DSH session, profile, Gateway or network is touched.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync as entries,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BOT_TASK_EXPORT_CHUNK_BYTES,
  BOT_TASK_EXPORT_MAX_BYTES,
  BridgeError,
  parseBotTaskInputAttachments,
  parseBotTaskInputChunkRequest,
  parseBotTaskInputChunkResponse,
} from "@dsh-mobile/protocol";
import {
  TASK_INPUT_HOST_ADMISSION,
  TASK_INPUT_STAGING_LIMITS,
  TaskInputStagingStore,
} from "../lib/task-input-staging.js";

const readdirSync = dir => entries(dir).filter(name => name !== ".owner.sqlite" && name !== ".receipts.sqlite");
const NOW = 1_700_000_000_000;
const hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const tokenRe = /^[\w.:@+-]{1,256}$/;

function bindingOf(overrides = {}) {
  return {
    platformId: "platform_1", accountId: "acct_1", nodeId: "node_1", botId: "bot_1",
    spaceId: "space_1", taskId: "task_1", sessionId: "session_1", bindingRevision: 1,
    ...overrides,
  };
}

function referenceOf(content, overrides = {}) {
  return {
    referenceId: "ref_1", digest: hex(content), bytes: content.length,
    name: "design.md", mime: "text/markdown",
    destinationTaskId: "task_1", destinationBindingRevision: 1, spaceId: "space_1",
    expiresAt: NOW + 60_000,
    ...overrides,
  };
}

/** One synthetic authority whose recheck/now/reference can be steered per test. */
function authorityFor(binding, references = [], state = {}) {
  const s = { calls: 0, now: NOW, fail: null, ...state };
  const refs = new Map(references.map(r => [r.referenceId, r]));
  return {
    state: s,
    refs,
    obj: {
      recheck() {
        s.calls += 1;
        if (s.fail) throw new BridgeError(s.fail);
        return binding;
      },
      reference(id) { return refs.get(id) ?? null; },
      now() { return s.now; },
    },
  };
}

function newStore(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-b3-input-"));
  let store;
  t.after(() => store?.dispose());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reopen = () => store = new TaskInputStagingStore({ directory: dir });
  store = new TaskInputStagingStore({ directory: dir, ...options });
  return { dir, store, reopen };
}

function reqOf(content, overrides = {}) {
  return {
    taskId: "task_1", bindingRevision: 1, referenceId: "ref_1",
    digest: hex(content), bytes: content.length, offset: 0, data: b64(content),
    ...overrides,
  };
}

/** A request chunk whose digest/bytes always describe the full file. */
function partReq(full, start, end, overrides = {}) {
  return { ...reqOf(full), offset: start, data: b64(full.subarray(start, end)), ...overrides };
}

function assertBridgeCode(fn, code) {
  assert.throws(fn, err => err instanceof BridgeError && err.code === code,
    `expected BridgeError(${code})`);
}

test("protocol boundary: request limit parsing rejects chunk/bytes/shape violations", () => {
  const content = Buffer.from("abc");
  const good = reqOf(content);
  assert.deepEqual(parseBotTaskInputChunkRequest(good), good);
  const tooBig = Buffer.alloc(BOT_TASK_EXPORT_CHUNK_BYTES + 1, 1).toString("base64");
  const bad = [
    { ...good, path: "/tmp/x" }, { ...good, sessionId: "session_1" }, { ...good, data: "" },
    { ...good, data: "not base64!" }, { ...good, offset: -1 }, { ...good, offset: content.length },
    { ...good, bytes: 0 }, { ...good, bytes: BOT_TASK_EXPORT_MAX_BYTES + 1 },
    { ...good, digest: good.digest.toUpperCase() }, { ...good, referenceId: "ref/1" },
    { ...good, bindingRevision: 0 },
  ];
  for (const value of bad) assert.equal(parseBotTaskInputChunkRequest(value), null, JSON.stringify(value).slice(0, 120));
  assert.equal(parseBotTaskInputChunkRequest({ ...good, bytes: BOT_TASK_EXPORT_CHUNK_BYTES + 1, data: tooBig }), null);
  assert.ok(parseBotTaskInputChunkRequest({ ...good, bytes: BOT_TASK_EXPORT_MAX_BYTES }));
  assert.equal(parseBotTaskInputChunkRequest({ ...good, bytes: BOT_TASK_EXPORT_MAX_BYTES + 1 }), null);
});

test("adapter rejects protocol-invalid chunk requests before writing staging", (t) => {
  const content = Buffer.from("0123456789");
  const { dir, store } = newStore(t);
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  for (const bad of [
    { ...reqOf(content), path: "/x" }, { ...reqOf(content), data: "" },
    { ...reqOf(content), offset: -1 }, { ...reqOf(content), bytes: 0 },
    { ...reqOf(content), digest: "A".repeat(64) }, { ...reqOf(content), referenceId: "ref/1" },
  ]) {
    assertBridgeCode(() => store.chunk(auth.obj, bad), "protocol/args-invalid");
  }
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(store.inspect(auth.obj, "ref_1"), null);
});

test("happy path: contiguous chunks advance nextOffset and only the complete digest is verified", (t) => {
  const content = Buffer.from("cetus-b3 fixed snapshot bytes\n");
  const { dir, store } = newStore(t, { newAttachmentRef: () => "ia_vector_1" });
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  const cut = 10;
  const first = store.chunk(auth.obj, partReq(content, 0, cut));
  assert.deepEqual(first, { nextOffset: cut, verified: false });
  assert.equal(parseBotTaskInputChunkResponse(first)?.verified, false);
  assert.equal("attachmentRef" in first, false);
  const view = store.inspect(auth.obj, "ref_1");
  assert.equal(view?.state, "staging");
  assert.equal(view?.nextOffset, cut);
  assert.equal(view?.attachmentRef, undefined);

  const second = store.chunk(auth.obj, partReq(content, cut, content.length));
  assert.deepEqual(second, { nextOffset: content.length, verified: true, attachmentRef: "ia_vector_1" });
  assert.equal(parseBotTaskInputChunkResponse(second)?.verified, true);
  assert.equal(tokenRe.test(second.attachmentRef), true);
  const after = store.inspect(auth.obj, "ref_1");
  assert.equal(after?.state, "verified");
  assert.equal(after?.consumedAt, undefined);
  assert.equal(after?.consumedCommandId, undefined);
  // response/view never leaks the staging directory or a path
  assert.equal(JSON.stringify(second).includes(dir), false);
  assert.equal(JSON.stringify(after).includes(dir), false);
  assert.equal(readdirSync(dir).length, 1);
});

test("exactly the chunk limit is accepted; one more raw byte is not", (t) => {
  const max = Buffer.alloc(BOT_TASK_EXPORT_CHUNK_BYTES, 0x61);
  const { store } = newStore(t);
  const auth = authorityFor(bindingOf(), [referenceOf(max)]);
  const res = store.chunk(auth.obj, reqOf(max));
  assert.equal(res.nextOffset, BOT_TASK_EXPORT_CHUNK_BYTES);
  assert.equal(res.verified, true);
  const oneMore = Buffer.alloc(BOT_TASK_EXPORT_CHUNK_BYTES + 1, 0x61);
  assert.equal(parseBotTaskInputChunkRequest(reqOf(oneMore)), null);
});

test("order: offset must equal nextOffset; a gap is refused and clearing releases the resumable prefix", (t) => {
  const content = Buffer.from("abcdefghijklmnopqrst");
  const { dir, store } = newStore(t);
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  store.chunk(auth.obj, partReq(content, 0, 5));
  assertBridgeCode(
    () => store.chunk(auth.obj, partReq(content, 7, 12)),
    "protocol/args-invalid",
  );
  assert.equal(store.inspect(auth.obj, "ref_1"), null);
  assert.deepEqual(readdirSync(dir), []);
});

test("replay: identical chunk is idempotent before and after verified; different replay is a conflict", (t) => {
  const content = Buffer.from("replay-me-please-0123456789");
  const { dir, store } = newStore(t, { newAttachmentRef: (() => { let n = 0; return () => `ia_replay_${++n}`; })() });
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  const firstReq = partReq(content, 0, 8);
  assert.deepEqual(store.chunk(auth.obj, firstReq), { nextOffset: 8, verified: false });
  assert.deepEqual(store.chunk(auth.obj, firstReq), { nextOffset: 8, verified: false });
  const rest = partReq(content, 8, content.length);
  const done = store.chunk(auth.obj, rest);
  assert.equal(done.verified, true);
  assert.deepEqual(store.chunk(auth.obj, firstReq), done);
  assert.deepEqual(store.chunk(auth.obj, rest), done);
  assert.equal(store.inspect(auth.obj, "ref_1")?.state, "verified");

  const bad = { ...firstReq, data: b64(Buffer.from("WRONG!!!")) };
  assertBridgeCode(() => store.chunk(auth.obj, bad), "file/conflict");
  assert.equal(store.inspect(auth.obj, "ref_1"), null);
  assert.deepEqual(readdirSync(dir), []);
});

test("digest mismatch: full bytes that do not hash to digest never become verified", (t) => {
  const content = Buffer.from("fixed-bytes");
  const wrong = { ...referenceOf(content), digest: hex(Buffer.from("other-bytes")) };
  const { dir, store } = newStore(t);
  const auth = authorityFor(bindingOf(), [wrong]);
  assertBridgeCode(() => store.chunk(auth.obj, reqOf(content, { digest: wrong.digest })), "file/conflict");
  assert.equal(store.inspect(auth.obj, "ref_1"), null);
  assert.deepEqual(readdirSync(dir), []);
});

test("reference equality: changed digest/bytes or foreign destination is denied", (t) => {
  const content = Buffer.from("same-bytes");
  const { store } = newStore(t);
  const base = referenceOf(content);
  for (const changed of [
    { ...base, digest: "b".repeat(64) }, { ...base, bytes: content.length + 1 },
    { ...base, destinationTaskId: "task_other" }, { ...base, destinationBindingRevision: 2 },
    { ...base, spaceId: "space_other" },
  ]) {
    const auth = authorityFor(bindingOf(), [changed]);
    assertBridgeCode(() => store.chunk(auth.obj, reqOf(content)), "permission/denied");
  }
  const auth = authorityFor(bindingOf(), []);
  assertBridgeCode(() => store.chunk(auth.obj, reqOf(content)), "permission/denied");
});

test("original target binding: wrong taskId or bindingRevision invalidates; old revision is not reused", (t) => {
  const content = Buffer.from("binding-target-bytes");
  const { store } = newStore(t);
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  assertBridgeCode(() => store.chunk(auth.obj, reqOf(content, { taskId: "task_other" })), "permission/denied");
  assertBridgeCode(() => store.chunk(auth.obj, reqOf(content, { bindingRevision: 2 })), "permission/denied");

  const ok = store.chunk(auth.obj, partReq(content, 0, 4));
  assert.equal(ok.nextOffset, 4);
  // new binding revision: the old authority snapshot is refused and its staging is cleaned by the host-side revoke.
  const binding2 = bindingOf({ bindingRevision: 2 });
  const auth2 = authorityFor(binding2, [referenceOf(content, { destinationBindingRevision: 2 })]);
  assertBridgeCode(() => store.chunk(auth2.obj, partReq(content, 0, 4, { bindingRevision: 1 })), "permission/denied");
  assert.equal(store.revokeAccount("acct_1"), 1);
  assert.equal(store.inspect(auth.obj, "ref_1"), null);
});

test("space isolation: the same reference id in another space is a separate record and cannot cross-read", (t) => {
  const content = Buffer.from("space-isolated-bytes");
  const { dir, store } = newStore(t);
  const a = authorityFor(bindingOf(), [referenceOf(content)]);
  const b = authorityFor(bindingOf({ spaceId: "space_2" }), [referenceOf(content, { spaceId: "space_2" })]);
  assert.equal(store.chunk(a.obj, partReq(content, 0, 5)).nextOffset, 5);
  assert.equal(store.inspect(a.obj, "ref_1")?.nextOffset, 5);
  assert.equal(store.inspect(b.obj, "ref_1"), null);
  assert.equal(store.chunk(b.obj, partReq(content, 0, 3)).nextOffset, 3);
  assert.equal(store.inspect(a.obj, "ref_1")?.nextOffset, 5);
  assert.equal(store.inspect(b.obj, "ref_1")?.nextOffset, 3);
  assert.equal(readdirSync(dir).length, 2);
  // a space-2 authority claiming a space-1 reference is refused (never compares only referenceId)
  const cross = authorityFor(bindingOf({ spaceId: "space_2" }), [referenceOf(content, { spaceId: "space_1" })]);
  assertBridgeCode(() => store.chunk(cross.obj, reqOf(content)), "permission/denied");
});

test("quota: adapter-local active groups and staged-byte cap answer transport/rate-limited", (t) => {
  const content = Buffer.from("quota-bytes-0000");
  const { store } = newStore(t, { maxActiveGroups: 1, maxStagedBytes: 100 });
  const auth = authorityFor(bindingOf(), [
    referenceOf(content), referenceOf(content, { referenceId: "ref_2" }),
  ]);
  assert.equal(store.chunk(auth.obj, partReq(content, 0, 2)).nextOffset, 2);
  assertBridgeCode(() => store.chunk(auth.obj, partReq(content, 0, 2, { referenceId: "ref_2" })), "transport/rate-limited");
  assert.equal(store.inspect(auth.obj, "ref_2"), null);

  const small = newStore(t, { maxStagedBytes: 4 });
  const auth2 = authorityFor(bindingOf(), [referenceOf(content)]);
  assertBridgeCode(() => small.store.chunk(auth2.obj, partReq(content, 0, 2)), "transport/rate-limited");
});

test("staging TTL: expire() releases bytes and a late chunk cannot continue a prior prefix", (t) => {
  const content = Buffer.from("ttl-staging-bytes");
  const { dir, store } = newStore(t, { ttlMs: 50 });
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  store.chunk(auth.obj, partReq(content, 0, 4));
  assert.equal(store.expire(NOW + 49), 0);
  assert.equal(store.expire(NOW + 50), 1);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(store.inspect(auth.obj, "ref_1"), null);
  // a fresh chunk after expiry may start again (nobody may resume old bytes at offset > 0)
  assertBridgeCode(() => store.chunk(auth.obj, partReq(content, 4, content.length)), "protocol/args-invalid");
});

test("reference expiry and lease reset: out-of-window requests never write", (t) => {
  const content = Buffer.from("expiry-bytes");
  const { dir, store } = newStore(t);
  const auth = authorityFor(bindingOf(), [referenceOf(content, { expiresAt: NOW })]);
  assertBridgeCode(() => store.chunk(auth.obj, reqOf(content)), "resource/not-found");
  assert.deepEqual(readdirSync(dir), []);
});

test("authority is rechecked before and after every chunk and a failed recheck clears staging", (t) => {
  const content = Buffer.from("recheck-bytes-xx");
  const { dir, store } = newStore(t);
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  store.chunk(auth.obj, partReq(content, 0, 3));
  assert.equal(auth.state.calls, 2);
  auth.state.fail = "permission/denied";
  assertBridgeCode(() => store.chunk(auth.obj, partReq(content, 3, content.length)), "permission/denied");
  assert.equal(store.inspect({ ...auth.obj, recheck: () => bindingOf() }, "ref_1"), null);
  assert.deepEqual(readdirSync(dir), []);
});

test("revocation: revokeAccount clears only that account and later chunks are denied", (t) => {
  const content = Buffer.from("revoke-bytes-xxx");
  const { dir, store } = newStore(t);
  const a = authorityFor(bindingOf(), [referenceOf(content)]);
  const b = authorityFor(bindingOf({ accountId: "acct_2" }), [referenceOf(content)]);
  store.chunk(a.obj, partReq(content, 0, 2));
  store.chunk(b.obj, partReq(content, 0, 2));
  assert.equal(store.revokeAccount("acct_1"), 1);
  assert.equal(store.inspect(a.obj, "ref_1"), null);
  assert.equal(store.inspect(b.obj, "ref_1")?.nextOffset, 2);
  assert.equal(readdirSync(dir).length, 1);
  a.state.fail = "permission/denied";
  assertBridgeCode(() => store.chunk(a.obj, partReq(content, 0, 2)), "permission/denied");
});

test("isolation: staging names are hashed, permissions private, symlink root refused, unknown files kept", (t) => {
  const content = Buffer.from("isolation-bytes");
  // Windows stat exposes the read-only attribute, not the requested POSIX mode.
  const open = t.mock.method(fs, "openSync");
  const chmod = t.mock.method(fs, "chmodSync");
  syncBuiltinESMExports();
  t.after(() => { open.mock.restore(); chmod.mock.restore(); syncBuiltinESMExports(); });
  const { dir, store, reopen } = newStore(t);
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  store.chunk(auth.obj, partReq(content, 0, 2));
  const names = readdirSync(dir);
  assert.equal(names.length, 1);
  assert.match(names[0], /^ti_[0-9a-f]{64}\.part$/);
  assert.equal(names[0].includes("ref_1"), false);
  assert.equal(names[0].includes("design"), false);
  const part = join(dir, names[0]);
  assert.ok(open.mock.calls.some(({ arguments: [file, flags, mode] }) => file === part && flags === "wx" && mode === 0o600));
  assert.ok(chmod.mock.calls.some(({ arguments: [path, mode] }) => path === dir && mode === 0o700));
  if (process.platform !== "win32") {
    assert.equal(lstatSync(part).mode & 0o777, 0o600);
    assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  }
  assert.equal(JSON.stringify(store.inspect(auth.obj, "ref_1")).includes(dir), false);

  writeFileSync(join(dir, "keep.txt"), "not ours");
  store.dispose();
  const fresh = reopen();
  assert.equal(existsSync(join(dir, "keep.txt")), true);
  assert.deepEqual(readdirSync(dir).filter(n => n !== "keep.txt"), []);
  fresh.dispose();

  const target = mkdtempSync(join(tmpdir(), "cetus-b3-input-target-"));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const link = join(target, "link");
  symlinkSync(target, link, "junction");
  assert.throws(() => new TaskInputStagingStore({ directory: link }), /real directory/);
});

test("crash cleanup: a reopened store removes leftover parts and restarts offsets at zero", (t) => {
  const content = Buffer.from("crash-cleanup-bytes");
  const { dir, store: first, reopen } = newStore(t);
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  first.chunk(auth.obj, partReq(content, 0, 5));
  assert.equal(readdirSync(dir).length, 1);
  assertBridgeCode(() => new TaskInputStagingStore({ directory: dir }), "operation/conflict");
  const orphan = join(dir, readdirSync(dir)[0]);
  first.dispose();
  writeFileSync(orphan, content.subarray(0, 5));
  const second = reopen();
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(second.inspect(auth.obj, "ref_1"), null);
  const redo = second.chunk(auth.obj, reqOf(content, { bytes: content.length }));
  assert.equal(redo.verified, true);
  assertBridgeCode(() => second.recover(), "operation/conflict");
  assert.equal(second.revokeAll(), 1);
  writeFileSync(orphan, content);
  assert.equal(second.recover().removed, 1);
  assert.deepEqual(readdirSync(dir), []);
});

test("command association: verified is not consumed; accepted command marks consumed idempotently", (t) => {
  const content = Buffer.from("command-association");
  const { store } = newStore(t, { newAttachmentRef: () => "ia_cmd_1" });
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  store.chunk(auth.obj, partReq(content, 0, 3));
  const view = store.inspect(auth.obj, "ref_1");
  assert.equal(view?.state, "staging");
  assert.equal(view?.consumedCommandId, undefined);

  const wire = [{
    referenceId: "ref_1", attachmentRef: "ia_cmd_1", digest: hex(content), bytes: content.length,
    name: "design.md", mime: "text/markdown",
  }];
  assert.deepEqual(parseBotTaskInputAttachments(wire), wire);
  // still staging: a verified-looking wire cannot be consumed before the full digest is verified
  assertBridgeCode(() => store.associateCommand(auth.obj, {
    taskId: "task_1", bindingRevision: 1, commandId: "cmd_1", requestId: "req_1", attachments: wire,
  }), "permission/denied");
  store.chunk(auth.obj, partReq(content, 3, content.length));
  assert.equal(store.inspect(auth.obj, "ref_1")?.state, "verified");
  assert.equal(store.inspect(auth.obj, "ref_1")?.consumedCommandId, undefined);
  assertBridgeCode(() => store.commandReceipts(auth.obj, { taskId: "task_1", bindingRevision: 1 }), "protocol/args-invalid");

  const consumed = store.associateCommand(auth.obj, {
    taskId: "task_1", bindingRevision: 1, commandId: "cmd_1", requestId: "req_1", attachments: wire,
  });
  assert.equal(consumed.length, 1);
  assert.deepEqual(consumed[0], {
    referenceId: "ref_1", state: "consumed", nextOffset: content.length, bytes: content.length,
    digest: hex(content), name: "design.md", mime: "text/markdown", attachmentRef: "ia_cmd_1",
    consumedCommandId: "cmd_1", consumedRequestId: "req_1", consumedAt: NOW,
  });
  const again = store.associateCommand(auth.obj, {
    taskId: "task_1", bindingRevision: 1, commandId: "cmd_1", requestId: "req_1", attachments: wire,
  });
  assert.deepEqual(again, consumed);
  assert.equal(store.commandReceipts(auth.obj, { taskId: "task_1", bindingRevision: 1, commandId: "cmd_1", requestId: "req_1" }).length, 1);
  assertBridgeCode(() => store.associateCommand(auth.obj, {
    taskId: "task_1", bindingRevision: 1, commandId: "cmd_2", requestId: "req_2", attachments: wire,
  }), "operation/conflict");
});

test("command association rejects foreign attachments, pre-verified records and too many entries", (t) => {
  const content = Buffer.from("command-rejects");
  const { store } = newStore(t, { newAttachmentRef: () => "ia_reject_1" });
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  store.chunk(auth.obj, partReq(content, 0, 3));
  // still staging -> cannot be consumed
  const early = [{
    referenceId: "ref_1", attachmentRef: "ia_reject_1", digest: hex(content), bytes: content.length,
    name: "design.md", mime: "text/markdown",
  }];
  assertBridgeCode(() => store.associateCommand(auth.obj, {
    taskId: "task_1", bindingRevision: 1, commandId: "cmd_1", requestId: "req_1", attachments: early,
  }), "permission/denied");
  store.chunk(auth.obj, partReq(content, 3, content.length));
  for (const wrong of [
    [{ ...early[0], attachmentRef: "ia_other" }], [{ ...early[0], digest: "c".repeat(64) }],
    [{ ...early[0], name: "other.md" }], [{ ...early[0], referenceId: "ref_other" }],
  ]) {
    assertBridgeCode(() => store.associateCommand(auth.obj, {
      taskId: "task_1", bindingRevision: 1, commandId: "cmd_1", requestId: "req_1", attachments: wrong,
    }), "permission/denied");
  }
  const tooMany = Array.from({ length: 9 }, (_, i) => ({
    ...early[0], referenceId: `ref_${i}`, attachmentRef: `ia_${i}`,
  }));
  assert.equal(parseBotTaskInputAttachments(tooMany), null);
  assertBridgeCode(() => store.associateCommand(auth.obj, {
    taskId: "task_1", bindingRevision: 1, commandId: "cmd_1", requestId: "req_1", attachments: tooMany,
  }), "protocol/args-invalid");
});

test("host admission stays unavailable and never derives consumption from verified", () => {
  assert.equal(TASK_INPUT_HOST_ADMISSION.status, "unavailable");
  assert.equal(TASK_INPUT_HOST_ADMISSION.evidence.transportValidation, "proven-by-adapter");
  assert.notEqual(TASK_INPUT_HOST_ADMISSION.evidence.acceptance, "proven");
  assert.notEqual(TASK_INPUT_HOST_ADMISSION.evidence.inputInclusion, "proven");
  assert.equal(TASK_INPUT_HOST_ADMISSION.evidence.actualReading, "unproven");
  assert.equal(Object.isFrozen(TASK_INPUT_HOST_ADMISSION), true);
  assert.equal(TASK_INPUT_STAGING_LIMITS.maxReferencesPerInput, 8);
});

// ---------------------------------------------------------------------------
// I4: failure scope, association order and consumed-receipt lifetime.
// ---------------------------------------------------------------------------

test("I4 connection-level recheck failure clears only that authority's own subject, never another account's staging", (t) => {
  const content = Buffer.from("cross-subject-isolation-bytes");
  const { dir, store } = newStore(t);
  const authA = authorityFor(bindingOf({ accountId: "acct_a" }), [referenceOf(content, { referenceId: "ref_a" })]);
  const authB = authorityFor(bindingOf({ accountId: "acct_b" }), [referenceOf(content, { referenceId: "ref_b" })]);
  const authC = authorityFor(bindingOf({ accountId: "acct_c" }), []);
  assert.equal(store.chunk(authA.obj, partReq(content, 0, 5, { referenceId: "ref_a" })).nextOffset, 5);
  assert.equal(store.chunk(authB.obj, partReq(content, 0, 5, { referenceId: "ref_b" })).nextOffset, 5);

  authB.state.fail = "permission/denied";
  assertBridgeCode(() => store.chunk(authB.obj, partReq(content, 5, 9, { referenceId: "ref_b" })), "permission/denied");
  // B's own subject is cleared; A's bytes, offset and file are untouched.
  assert.equal(store.inspect(authorityFor(bindingOf({ accountId: "acct_b" }), [referenceOf(content, { referenceId: "ref_b" })]).obj, "ref_b"), null);
  assert.equal(store.inspect(authA.obj, "ref_a")?.nextOffset, 5);
  assert.equal(readdirSync(dir).length, 1);

  // A fresh authority object that never proved a binding cannot clear anyone's staging.
  authC.state.fail = "permission/denied";
  assertBridgeCode(() => store.chunk(authC.obj, partReq(content, 0, 2)), "permission/denied");
  assert.equal(store.inspect(authA.obj, "ref_a")?.nextOffset, 5);
  assert.equal(readdirSync(dir).length, 1);

  assert.equal(store.chunk(authA.obj, partReq(content, 5, content.length, { referenceId: "ref_a" })).verified, true);
  assert.equal(store.inspect(authA.obj, "ref_a")?.state, "verified");
});

test("I4 accepted association freezes the set and its order; reordered replay conflicts and receipts keep input order", (t) => {
  const a = Buffer.from("order-a-bytes");
  const b = Buffer.from("order-b-bytes");
  const { store } = newStore(t, { newAttachmentRef: (() => { let n = 0; return () => `ia_order_${++n}`; })() });
  const auth = authorityFor(bindingOf(), [
    referenceOf(a, { referenceId: "ref_a", name: "a.bin" }),
    referenceOf(b, { referenceId: "ref_b", name: "b.bin" }),
  ]);
  // Insert b before a: record insertion order differs from the accepted attachment order.
  assert.equal(store.chunk(auth.obj, partReq(b, 0, b.length, { referenceId: "ref_b" })).verified, true);
  assert.equal(store.chunk(auth.obj, partReq(a, 0, a.length, { referenceId: "ref_a" })).verified, true);
  const wire = (id) => {
    const v = store.inspect(auth.obj, id);
    return { referenceId: id, attachmentRef: v.attachmentRef, digest: v.digest, bytes: v.bytes, name: v.name, mime: v.mime };
  };
  const input = (ids) => ({ taskId: "task_1", bindingRevision: 1, commandId: "cmd_order", requestId: "req_order", attachments: ids.map(wire) });
  const query = { taskId: "task_1", bindingRevision: 1, commandId: "cmd_order", requestId: "req_order" };
  const consumed = store.associateCommand(auth.obj, input(["ref_a", "ref_b"]));
  assert.deepEqual(consumed.map((v) => v.referenceId), ["ref_a", "ref_b"]);
  assert.deepEqual(store.commandReceipts(auth.obj, query).map((v) => v.referenceId), ["ref_a", "ref_b"],
    "receipts keep the accepted order, not the insertion order");
  const fixed = store.commandReceipts(auth.obj, query);
  assertBridgeCode(() => store.associateCommand(auth.obj, input(["ref_b", "ref_a"])), "operation/conflict");
  assertBridgeCode(() => store.associateCommand(auth.obj, input(["ref_a"])), "operation/conflict");
  assert.deepEqual(store.commandReceipts(auth.obj, query), fixed);
  assert.deepEqual(store.associateCommand(auth.obj, input(["ref_a", "ref_b"])), consumed, "canonical replay is idempotent");
});

test("I4 staging expiry never erases a consumed receipt but still drops live staging", (t) => {
  const content = Buffer.from("consumed-receipt-expiry");
  const { store } = newStore(t, { ttlMs: 100 });
  const auth = authorityFor(bindingOf(), [referenceOf(content, { expiresAt: NOW + 60_000 })]);
  assert.equal(store.chunk(auth.obj, reqOf(content)).verified, true);
  const wire = [{
    referenceId: "ref_1", attachmentRef: store.inspect(auth.obj, "ref_1").attachmentRef, digest: hex(content),
    bytes: content.length, name: "design.md", mime: "text/markdown",
  }];
  store.associateCommand(auth.obj, { taskId: "task_1", bindingRevision: 1, commandId: "cmd_exp", requestId: "req_exp", attachments: wire });
  const query = { taskId: "task_1", bindingRevision: 1, commandId: "cmd_exp", requestId: "req_exp" };
  assert.equal(store.commandReceipts(auth.obj, query).length, 1);

  const other = Buffer.from("another-staging-bytes");
  const auth2 = authorityFor(bindingOf(), [referenceOf(other, { referenceId: "ref_2" })]);
  assert.equal(store.chunk(auth2.obj, partReq(other, 0, 4, { referenceId: "ref_2" })).nextOffset, 4);

  assert.equal(store.expire(NOW + 100), 1, "only the live staging record expires");
  assert.equal(store.commandReceipts(auth.obj, query).length, 1, "consumed receipt remains");
  assert.equal(store.inspect(auth2.obj, "ref_2"), null);
  assert.equal(store.expire(NOW + 1_000_000), 0, "consumed is not expiry-eligible");
  assert.equal(store.commandReceipts(auth.obj, query).length, 1);
});

test("I4 partial expiry refuses the whole association atomically and leaves no consumed receipt", (t) => {
  const a = Buffer.from("partial-expire-a");
  const b = Buffer.from("partial-expire-b");
  const { store } = newStore(t);
  const auth = authorityFor(bindingOf(), [
    referenceOf(a, { referenceId: "ref_ea", expiresAt: NOW + 1_000 }),
    referenceOf(b, { referenceId: "ref_eb", expiresAt: NOW + 60_000 }),
  ]);
  assert.equal(store.chunk(auth.obj, partReq(a, 0, a.length, { referenceId: "ref_ea" })).verified, true);
  assert.equal(store.chunk(auth.obj, partReq(b, 0, b.length, { referenceId: "ref_eb" })).verified, true);
  const wire = (id) => {
    const v = store.inspect(auth.obj, id);
    return { referenceId: id, attachmentRef: v.attachmentRef, digest: v.digest, bytes: v.bytes, name: v.name, mime: v.mime };
  };
  auth.state.now = NOW + 5_000;
  assertBridgeCode(() => store.associateCommand(auth.obj, {
    taskId: "task_1", bindingRevision: 1, commandId: "cmd_pe", requestId: "req_pe",
    attachments: ["ref_ea", "ref_eb"].map(wire),
  }), "resource/not-found");
  assert.equal(store.commandReceipts(auth.obj, { taskId: "task_1", bindingRevision: 1, commandId: "cmd_pe", requestId: "req_pe" }).length, 0);
  assert.equal(store.inspect(auth.obj, "ref_ea").state, "verified");
  assert.equal(store.expire(NOW + 5_000), 1);
  assert.equal(store.inspect(auth.obj, "ref_ea"), null);
  assert.equal(store.inspect(auth.obj, "ref_eb").state, "verified");
});

test("I4 host reopen loses staging state: no receipt, no fake consumption, no reused attachmentRef", (t) => {
  const content = Buffer.from("host-reopen-bytes");
  let n = 0;
  const { dir, store: first, reopen } = newStore(t, { newAttachmentRef: () => `ia_reopen_${++n}` });
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  assert.equal(first.chunk(auth.obj, reqOf(content)).verified, true);
  const wire = [{
    referenceId: "ref_1", attachmentRef: "ia_reopen_1", digest: hex(content), bytes: content.length,
    name: "design.md", mime: "text/markdown",
  }];
  first.associateCommand(auth.obj, { taskId: "task_1", bindingRevision: 1, commandId: "cmd_r", requestId: "req_r", attachments: wire });
  const query = { taskId: "task_1", bindingRevision: 1, commandId: "cmd_r", requestId: "req_r" };
  assert.equal(first.commandReceipts(auth.obj, query).length, 1);

  first.dispose();
  const reopened = reopen();
  assert.deepEqual(reopened.commandReceipts(auth.obj, query), []);
  assert.equal(reopened.inspect(auth.obj, "ref_1"), null);
  assertBridgeCode(() => reopened.associateCommand(auth.obj, {
    taskId: "task_1", bindingRevision: 1, commandId: "cmd_r", requestId: "req_r", attachments: wire,
  }), "permission/denied");
  assert.equal(reopened.commandReceipts(auth.obj, query).length, 0);
  assert.equal(readdirSync(dir).length, 0);
});

test("I4 interleaved chunks of two accounts keep independent offsets, and cross-account cleanup removes only its target", (t) => {
  const content = Buffer.from("interleaved-cross-account-bytes");
  const { dir, store } = newStore(t);
  const authA = authorityFor(bindingOf({ accountId: "acct_a" }), [referenceOf(content, { referenceId: "ref_a" })]);
  const authB = authorityFor(bindingOf({ accountId: "acct_b" }), [referenceOf(content, { referenceId: "ref_b" })]);
  assert.equal(store.chunk(authA.obj, partReq(content, 0, 4, { referenceId: "ref_a" })).nextOffset, 4);
  assert.equal(store.chunk(authB.obj, partReq(content, 0, 4, { referenceId: "ref_b" })).nextOffset, 4);
  assert.equal(store.chunk(authA.obj, partReq(content, 4, 8, { referenceId: "ref_a" })).nextOffset, 8);
  assert.equal(store.chunk(authB.obj, partReq(content, 4, 8, { referenceId: "ref_b" })).nextOffset, 8);
  assert.equal(store.inspect(authA.obj, "ref_a")?.nextOffset, 8);
  assert.equal(store.inspect(authB.obj, "ref_b")?.nextOffset, 8);
  assert.equal(readdirSync(dir).length, 2);
  assert.equal(store.revokeAccount("acct_a"), 1);
  assert.equal(store.inspect(authA.obj, "ref_a"), null);
  assert.equal(store.inspect(authB.obj, "ref_b")?.nextOffset, 8);
  assert.equal(readdirSync(dir).length, 1);
});

test("I4 consumed receipt past TTL releases bytes and its quota slot but stays queryable by the original three ids", (t) => {
  const a = Buffer.from("tombstone-a-bytes");
  const b = Buffer.from("tombstone-b-bytes");
  const c = Buffer.from("tombstone-c-bytes");
  let n = 0;
  const { dir, store } = newStore(t, { maxActiveGroups: 2, ttlMs: 100, newAttachmentRef: () => `ia_tomb_${++n}` });
  const auth = authorityFor(bindingOf(), [
    referenceOf(a, { referenceId: "ref_ta" }), referenceOf(b, { referenceId: "ref_tb" }), referenceOf(c, { referenceId: "ref_tc" }),
  ]);
  const wire = (id) => {
    const v = store.inspect(auth.obj, id);
    return { referenceId: id, attachmentRef: v.attachmentRef, digest: v.digest, bytes: v.bytes, name: v.name, mime: v.mime };
  };
  const input = (i, id) => ({ taskId: "task_1", bindingRevision: 1, commandId: `cmd_t${i}`, requestId: `req_t${i}`, attachments: [wire(id)] });
  const query = (i) => ({ taskId: "task_1", bindingRevision: 1, commandId: `cmd_t${i}`, requestId: `req_t${i}` });
  assert.equal(store.chunk(auth.obj, partReq(a, 0, a.length, { referenceId: "ref_ta" })).verified, true);
  assert.equal(store.chunk(auth.obj, partReq(b, 0, b.length, { referenceId: "ref_tb" })).verified, true);
  const first = store.associateCommand(auth.obj, input(0, "ref_ta"));
  store.associateCommand(auth.obj, input(1, "ref_tb"));
  const replayInput = input(0, "ref_ta");
  // Both groups are consumed and still hold bytes inside the TTL: the group cap is reached.
  assertBridgeCode(() => store.chunk(auth.obj, partReq(c, 0, c.length, { referenceId: "ref_tc" })), "transport/rate-limited");
  assert.equal(readdirSync(dir).length, 2);

  auth.state.now = NOW + 1_000;
  assert.equal(store.expire(NOW + 1_000), 0, "no record is removed");
  assert.equal(readdirSync(dir).length, 0, "consumed bytes are released at TTL");
  assert.deepEqual(store.commandReceipts(auth.obj, query(0)), first, "receipt survives as a byte-free tombstone");
  assert.equal(store.commandReceipts(auth.obj, query(1)).length, 1);
  assert.deepEqual(store.associateCommand(auth.obj, replayInput), first, "replay of the frozen set returns the same receipt");
  // A chunk naming a released record cannot be compared and must not erase the receipt.
  assertBridgeCode(() => store.chunk(auth.obj, partReq(a, 0, a.length, { referenceId: "ref_ta" })), "resource/not-found");
  assert.deepEqual(store.commandReceipts(auth.obj, query(0)), first);
  // Tombstones no longer count against the group cap.
  assert.equal(store.chunk(auth.obj, partReq(c, 0, c.length, { referenceId: "ref_tc" })).verified, true);
  assert.equal(readdirSync(dir).length, 1);
});

test("I4 a failed replay chunk never erases a consumed receipt", (t) => {
  const content = Buffer.from("consumed-replay-bytes");
  const { dir, store } = newStore(t, { newAttachmentRef: () => "ia_keep_1" });
  const auth = authorityFor(bindingOf(), [referenceOf(content)]);
  assert.equal(store.chunk(auth.obj, reqOf(content)).verified, true);
  const wire = [{ referenceId: "ref_1", attachmentRef: "ia_keep_1", digest: hex(content), bytes: content.length, name: "design.md", mime: "text/markdown" }];
  const consumed = store.associateCommand(auth.obj, { taskId: "task_1", bindingRevision: 1, commandId: "cmd_k", requestId: "req_k", attachments: wire });
  const query = { taskId: "task_1", bindingRevision: 1, commandId: "cmd_k", requestId: "req_k" };
  assertBridgeCode(() => store.chunk(auth.obj, partReq(content, 0, 5, { data: b64(Buffer.from("XXXXX")) })), "file/conflict");
  assertBridgeCode(() => store.chunk(auth.obj, reqOf(content, { digest: hex(Buffer.from("other")) })), "permission/denied");
  assert.deepEqual(store.commandReceipts(auth.obj, query), consumed, "receipt is unchanged");
  assert.equal(readdirSync(dir).length, 1);
  assert.deepEqual(store.chunk(auth.obj, reqOf(content)), { nextOffset: content.length, verified: true, attachmentRef: "ia_keep_1" });
  assert.equal(store.inspect(auth.obj, "ref_1").state, "consumed");
});
