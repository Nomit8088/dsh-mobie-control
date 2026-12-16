// N3: node-side fixed-version task file references on real ledger storage (file SQLite, WAL, real blobs).
// Synthetic only: fake export reader and fake Bridge input host; no network, no real DSH session.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import {
  checkTaskArgs,
  parseBotTaskFileAttachPreviewResponse,
  parseBotTaskFileAttachResponse,
  parseBotTaskFileReferenceView,
  parseBotTaskInputAttachments,
  parseBotTaskInputChunkRequest,
} from "@dsh-mobile/protocol";
import { TaskJournal } from "@dsh-mobile/protocol/task-journal";
import { BotLedger } from "../lib/index.js";
import { encodeTaskCommand } from "../lib/task-command.js";
import {
  TASK_FILE_REFERENCE_MAX_LIVE_PER_TASK,
  TaskFileReferenceStore,
  taskFileReferenceCommand,
} from "../lib/task-file-refs.js";

const sha = buf => createHash("sha256").update(buf).digest("hex");
const HOST = "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const KEY = randomBytes(32);

function exportReader(files) {
  return {
    async list(t) {
      return { taskId: t.taskId, sessionId: t.sessionId, truncated: false, items: [...files.values()].map(f => ({
        source: { seq: f.seq, index: f.index }, sourceVersion: "v1", name: f.name, bytes: f.content.length, mime: "text/plain", eligible: true,
      })) };
    },
    async chunk(_t, req) {
      const f = [...files.values()].find(x => x.seq === req.source.seq && x.index === req.source.index);
      const data = f.content.subarray(req.offset, req.offset + req.length);
      const eof = req.offset + data.length === f.content.length;
      return { source: req.source, sourceVersion: "v1", offset: req.offset, length: data.length, bytes: f.content.length,
        data: data.toString("base64"), eof, ...(eof ? { digest: sha(f.content) } : {}) };
    },
  };
}

/** Fake Bridge `task/input/chunk` host with fault injection; keeps the bytes it accepted per reference. */
function inputHost({ proof = true } = {}) {
  const staged = new Map();
  const calls = { chunk: 0, proof: 0 };
  const hooks = { onChunk: null, receipt: null, proof: null };
  return {
    staged, calls, hooks,
    inputProof(target) {
      calls.proof++;
      if (hooks.proof) return hooks.proof(target);
      return proof ? { kind: "prompt-file-part", hostId: target.hostId, sessionId: target.sessionId, bindingRevision: target.bindingRevision } : null;
    },
    async chunk(target, request) {
      calls.chunk++;
      assert.ok(parseBotTaskInputChunkRequest(request), "node sends only valid chunk requests");
      assert.equal(request.taskId, target.taskId);
      assert.equal(request.bindingRevision, target.bindingRevision);
      await hooks.onChunk?.(request, calls.chunk);
      const buf = staged.get(request.referenceId) ?? Buffer.alloc(0);
      assert.equal(request.offset, buf.length, "contiguous offsets");
      const next = Buffer.concat([buf, Buffer.from(request.data, "base64")]);
      staged.set(request.referenceId, next);
      const done = next.length === request.bytes && sha(next) === request.digest;
      const receipt = { nextOffset: next.length, verified: done, ...(done ? { attachmentRef: `att_${request.referenceId.slice(3, 19)}` } : {}) };
      return hooks.receipt ? hooks.receipt(receipt, request) : receipt;
    },
  };
}

async function fixture(t, { referenceTtlMs } = {}) {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "bot-n3-refs-"));
  const dbPath = join(dir, "ledger.sqlite");
  const dataDir = join(dir, "data");
  const clock = { time: 1_000_000 };
  const now = () => clock.time;
  const ledger = new BotLedger(dbPath, { now });
  const files = ledger.enableTaskFiles({ dataDir, now, responseWaitMs: 5_000 });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 5000;");
  const open = () => new TaskFileReferenceStore({ db, tasks: ledger.tasks, files, now, confirmationKey: KEY, ...(referenceTtlMs ? { referenceTtlMs } : {}) });
  const refs = open();
  t.after(async () => { await files.close(); db.close(); ledger.close?.(); rmSync(dir, { recursive: true, force: true }); });

  const mkScope = (over = {}) => {
    const accountId = over.accountId ?? "acc_owner1";
    return { platformId: "plat_n3", nodeId: "bn_0123456789abcdef0123456789abcdef", accountId, botId: "bot_n3", spaceId: "space_dev1",
      threadId: `main:bot_n3:${accountId}`, deviceId: "d_0123456789abcdef0123456789abcdef", deviceEpoch: 1, accountEpoch: 1,
      nodeEpoch: 1, botGrantEpoch: 1, ...over };
  };
  const scope = mkScope();
  const host = { grantEpoch: 5, switchRevision: 1, allowed: true };
  const access = { allowed: true };
  const resolveHost = id => id === HOST && host.allowed ? { grantEpoch: host.grantEpoch, switchRevision: host.switchRevision, online: true } : null;
  const ctx = (actor = scope) => ({
    scope: actor, resolveHost,
    assertAccess() { if (!access.allowed) throw Object.assign(new Error("revoked"), { code: "permission/denied" }); },
  });
  const exportFiles = new Map();

  const candidate = sessionId => ({
    hostId: HOST, projectId: "proj", workspaceId: "ws", versionFamily: "4.5.x", ...(sessionId ? { sessionId } : {}), title: "WS",
    registered: true, archived: false, online: true, running: false, environmentRevision: 1, catalogRevision: 1, grantEpoch: 5,
    policyRevision: 1, switchRevision: 1, enforceableActions: ["inspect"], connectorRevisions: {}, skillIds: [],
  });
  const sourcesFor = (actor, sessionId) => {
    const messages = new Map([["m1", { messageId: "m1", threadId: actor.threadId, spaceId: actor.spaceId, sourceRevision: 1, source: "human", text: "Review the file." }]]);
    return { assertAccess() {}, async readMessage(id) { return messages.get(id) ?? null; }, matchesSnapshot: () => true,
      async discover() { return [candidate(sessionId)]; } };
  };
  const seedTask = async ({ actor = scope, sessionId = "sess_a1", decision = "allow" } = {}) => {
    const sources = sourcesFor(actor, sessionId);
    const op = p => `${p}${randomBytes(4).toString("hex")}`;
    const r = await ledger.tasks.handle(actor, "bot/task/resolve", { hostId: HOST, messageIds: ["m1"] }, sources);
    const b = await ledger.tasks.handle(actor, "bot/task/context/build", { operationId: op("b"), routeId: r.routes[0].routeId, messageIds: ["m1"] }, sources);
    const p = await ledger.tasks.handle(actor, "bot/task/prepare", { operationId: op("p"), routeId: r.routes[0].routeId, contextId: b.contextId, actions: ["inspect"] }, sources);
    if (decision) {
      await ledger.tasks.handle(actor, "bot/task/confirm", { operationId: op("c"), taskId: p.taskId, previewId: p.previewId, digest: p.digest, decision }, sources);
    }
    return p.taskId;
  };
  const revisionOf = (actor, taskId) => ledger.tasks.fileTarget(actor, taskId, resolveHost).bindingRevision;
  const snapshot = async (taskId, name, content, actor = scope) => {
    exportFiles.set(name, { seq: 10 + exportFiles.size, index: 0, name, content: Buffer.from(content) });
    const fctx = { ...ctx(actor), createReader: () => exportReader(exportFiles) };
    const ex = await files.exports(fctx, taskId);
    const item = ex.items.find(i => i.name === name);
    const snap = await files.snapshot(fctx, taskId, item.exportId);
    assert.equal(snap.file.state, "ready");
    return snap.file;
  };
  const issue = (file, destTaskId, actor = scope, store = refs) => {
    const args = { snapshotId: file.snapshotId, digest: file.digest, destinationTaskId: destTaskId, destinationBindingRevision: revisionOf(actor, destTaskId) };
    const preview = store.preview(ctx(actor), args);
    return { args, preview, attach: () => store.attach(ctx(actor), { ...args, confirmationId: preview.confirmationId }) };
  };
  const messageCommand = async (taskId, actor = scope) => {
    const sessionId = ledger.tasks.fileTarget(actor, taskId, resolveHost).sessionId;
    const grant = await ledger.tasks.authorized(actor, taskId, sourcesFor(actor, sessionId));
    return encodeTaskCommand(actor, grant, "message").command;
  };
  /** Every persistent fact a rejected call could touch: rows of all task/file tables, blobs, staging files. */
  const state = () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'task_%') ORDER BY name").all().map(r => r.name);
    const rows = Object.fromEntries(tables.map(name => [name, sha(Buffer.from(JSON.stringify(db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all())))]));
    const list = sub => existsSync(join(dataDir, "task-files", sub)) ? readdirSync(join(dataDir, "task-files", sub)).sort() : [];
    return { rows, blobs: list("blobs"), staging: list("staging") };
  };
  const count = (sql, ...p) => Number(Object.values(db.prepare(sql).get(...p))[0]);
  return { dir, dbPath, dataDir, clock, ledger, files, db, refs, open, mkScope, scope, host, access, resolveHost, ctx, seedTask,
    revisionOf, snapshot, issue, messageCommand, state, count, sourcesFor };
}

const rejects = async (fn, code) => assert.rejects(async () => fn(), e => { assert.equal(e.code, code, `${e.code} (${e.message})`); return true; });

test("N3 preview is read-only; attach issues once without bytes, quota, snapshot, task or event changes; same confirmation replays", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const file = await f.snapshot(source, "design.md", randomBytes(200 * 1024));
  const usage = f.files.usage(f.scope.accountId, f.scope.botId, f.scope.spaceId);
  const before = f.state();

  const { args, preview, attach } = f.issue(file, dest);
  assert.ok(parseBotTaskFileAttachPreviewResponse(preview));
  assert.deepEqual(preview.preview, { snapshotId: file.snapshotId, digest: file.digest, bytes: file.bytes, name: "design.md", mime: "text/plain",
    sourceTaskId: source, destinationTaskId: dest, destinationBindingRevision: args.destinationBindingRevision, spaceId: f.scope.spaceId });
  assert.deepEqual(f.state(), before, "preview writes nothing");

  const attached = attach();
  assert.ok(parseBotTaskFileAttachResponse(attached));
  const ref = attached.reference;
  assert.equal(ref.state, "issued");
  assert.equal(ref.attachmentRef, undefined);
  assert.equal(ref.consumedCommandId, undefined);
  const after = f.state();
  for (const [table, hash] of Object.entries(before.rows)) {
    if (table !== "task_file_references") assert.equal(after.rows[table], hash, `${table} unchanged by attach`);
  }
  assert.deepEqual([after.blobs, after.staging], [before.blobs, before.staging]);
  assert.equal(f.files.usage(f.scope.accountId, f.scope.botId, f.scope.spaceId), usage, "issuing consumes no quota");
  assert.equal(f.count("SELECT COUNT(*) FROM task_file_references"), 1);

  // Replay (lost response): same confirmation → same reference, no second row, no revision bump.
  const replay = attach();
  assert.deepEqual(replay, attached);
  assert.equal(f.count("SELECT COUNT(*) FROM task_file_references"), 1);
  // A restarted store with the same storage still answers the replay from the row.
  assert.deepEqual(f.open().attach(f.ctx(), { ...args, confirmationId: preview.confirmationId }), attached);
  // Replay with a changed argument is a conflict, not a new reference.
  await rejects(() => f.refs.attach(f.ctx(), { ...args, digest: "0".repeat(64), confirmationId: preview.confirmationId }), "file/conflict");
  // A second explicit preview/attach is a second reference.
  const second = f.issue(file, dest).attach();
  assert.notEqual(second.reference.referenceId, ref.referenceId);
  assert.equal(f.count("SELECT COUNT(*) FROM task_file_references"), 2);
  const views = f.refs.referencesForTask(f.scope, dest, f.resolveHost);
  assert.equal(views.length, 2);
  assert.ok(views.every(v => parseBotTaskFileReferenceView(v)));
});

test("N3 account, thread, device and destination isolation reject with zero side effects", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const other = f.mkScope({ accountId: "acc_other2" });
  const otherDest = await f.seedTask({ actor: other, sessionId: "sess_c3" });
  const otherThread = f.mkScope({ threadId: "thr_side" });
  const otherDevice = f.mkScope({ deviceEpoch: 2 });
  const third = await f.seedTask({ sessionId: "sess_d4" });
  const file = await f.snapshot(source, "a.txt", "hello world");
  const { args, preview } = f.issue(file, dest);
  const before = f.state();
  for (const actor of [other, otherThread, otherDevice]) {
    await rejects(() => f.refs.preview(f.ctx(actor), args), "file/not-found");
    await rejects(() => f.refs.attach(f.ctx(actor), { ...args, confirmationId: preview.confirmationId }), "file/not-found");
  }
  // Own snapshot into another account's task: the task is not this owner's.
  await rejects(() => f.refs.preview(f.ctx(), { ...args, destinationTaskId: otherDest }), "permission/denied");
  // Confirmation for dest cannot be redirected to another of my tasks.
  await rejects(() => f.refs.attach(f.ctx(), { ...args, destinationTaskId: third, destinationBindingRevision: f.revisionOf(f.scope, third),
    confirmationId: preview.confirmationId }), "file/conflict");
  assert.deepEqual(f.state(), before, "no rejected call wrote anything");
  assert.equal(f.count("SELECT COUNT(*) FROM task_file_references"), 0);
  // Sending another account's reference id is not found.
  const ref = f.issue(file, dest).attach().reference;
  const host = inputHost();
  await rejects(() => f.refs.checkSend(f.ctx(other), otherDest, [ref.referenceId], host), "file/not-found");
  await rejects(() => f.refs.checkSend(f.ctx(), third, [ref.referenceId], host), "file/not-found");
  assert.equal(host.calls.chunk, 0);
});

test("N3 unbound first send, unconfirmed, denied, expired and stale-revision targets never issue", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const file = await f.snapshot(source, "a.txt", "payload");
  const unbound = await f.seedTask({ sessionId: null });
  const unconfirmed = await f.seedTask({ sessionId: "sess_u1", decision: null });
  const denied = await f.seedTask({ sessionId: "sess_u2", decision: "deny" });
  const before = f.state();
  for (const dest of [unbound, unconfirmed]) {
    await rejects(() => f.refs.preview(f.ctx(), { snapshotId: file.snapshotId, digest: file.digest, destinationTaskId: dest, destinationBindingRevision: 1 }),
      "dsh/target-changed");
  }
  await assert.rejects(async () => f.refs.preview(f.ctx(), { snapshotId: file.snapshotId, digest: file.digest, destinationTaskId: denied,
    destinationBindingRevision: 1 }));
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const rev = f.revisionOf(f.scope, dest);
  const stateAfterSeed = f.state();
  await rejects(() => f.refs.preview(f.ctx(), { snapshotId: file.snapshotId, digest: file.digest, destinationTaskId: dest, destinationBindingRevision: rev + 1 }),
    "dsh/target-changed");
  const { preview, args } = f.issue(file, dest);
  f.clock.time += 6 * 60_000; // past both the confirmation window and the 5 min task grant
  await rejects(() => f.refs.attach(f.ctx(), { ...args, confirmationId: preview.confirmationId }), "file/not-ready");
  await rejects(() => f.refs.preview(f.ctx(), args), "dsh/target-changed");
  assert.deepEqual(f.state(), stateAfterSeed, "no rejected call wrote anything");
  assert.equal(f.count("SELECT COUNT(*) FROM task_file_references"), 0);
  void before;
});

test("N3 changed digest, tampered confirmation, host grant change and revoked access are rejected with zero side effects", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const file = await f.snapshot(source, "a.txt", "payload-1");
  const { args, preview } = f.issue(file, dest);
  const before = f.state();
  await rejects(() => f.refs.preview(f.ctx(), { ...args, digest: sha(Buffer.from("other")) }), "file/conflict");
  await rejects(() => f.refs.attach(f.ctx(), { ...args, digest: sha(Buffer.from("other")), confirmationId: preview.confirmationId }), "file/conflict");
  const forged = preview.confirmationId.replace(/[0-9a-f]$/, c => (c === "0" ? "1" : "0"));
  await rejects(() => f.refs.attach(f.ctx(), { ...args, confirmationId: forged }), "file/conflict");
  const later = preview.confirmationId.replace(/^frc_(\d+)_/, (_, n) => `frc_${Number(n) + 600_000}_`);
  await rejects(() => f.refs.attach(f.ctx(), { ...args, confirmationId: later }), "file/conflict");
  await rejects(() => f.refs.attach(f.ctx(), { ...args, confirmationId: "frc_bad" }), "protocol/args-invalid");
  // A confirmation from another node key is not valid here.
  const foreign = new TaskFileReferenceStore({ db: f.db, tasks: f.ledger.tasks, files: f.files, now: () => f.clock.time });
  await rejects(() => foreign.attach(f.ctx(), { ...args, confirmationId: preview.confirmationId }), "file/conflict");
  f.host.grantEpoch = 6;
  await rejects(() => f.refs.preview(f.ctx(), args), "file/not-found");
  await rejects(() => f.refs.attach(f.ctx(), { ...args, confirmationId: preview.confirmationId }), "file/not-found");
  f.host.grantEpoch = 5;
  f.access.allowed = false;
  await rejects(() => f.refs.preview(f.ctx(), args), "permission/denied");
  await rejects(() => f.refs.attach(f.ctx(), { ...args, confirmationId: preview.confirmationId }), "permission/denied");
  f.access.allowed = true;
  assert.deepEqual(f.state(), before);
  // Snapshot deleted after issue: send-time check refuses and still writes nothing.
  const ref = f.issue(file, dest).attach().reference;
  await f.files.change(f.ctx(), { snapshotId: file.snapshotId, action: "delete" });
  const afterDelete = f.state();
  await rejects(() => f.refs.checkSend(f.ctx(), dest, [ref.referenceId], inputHost()), "file/not-found");
  assert.deepEqual(f.state(), afterDelete);
});

test("N3 limits: per-task live cap, per-input count/bytes, empty file and queue frames fail closed with zero side effects", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const file = await f.snapshot(source, "a.txt", "x");
  for (let i = 0; i < TASK_FILE_REFERENCE_MAX_LIVE_PER_TASK; i++) f.issue(file, dest).attach();
  const full = f.state();
  await rejects(() => f.issue(file, dest).attach(), "file/quota-exceeded");
  assert.deepEqual(f.state(), full);
  const ids = f.refs.referencesForTask(f.scope, dest, f.resolveHost).map(v => v.referenceId);
  await rejects(() => f.refs.checkSend(f.ctx(), dest, ids.slice(0, 9), inputHost()), "protocol/args-invalid");
  await rejects(() => f.refs.checkSend(f.ctx(), dest, [ids[0], ids[0]], inputHost()), "protocol/args-invalid");
  assert.deepEqual(f.state(), full);

  const g = await fixture(t);
  const s2 = await g.seedTask();
  const d2 = await g.seedTask({ sessionId: "sess_b2" });
  const big1 = await g.snapshot(s2, "big1.bin", randomBytes(8 * 1024 * 1024 + 1));
  const big2 = await g.snapshot(s2, "big2.bin", randomBytes(8 * 1024 * 1024));
  const r1 = g.issue(big1, d2).attach().reference.referenceId;
  const r2 = g.issue(big2, d2).attach().reference.referenceId;
  const before = g.state();
  await rejects(() => g.refs.checkSend(g.ctx(), d2, [r1, r2], inputHost()), "file/too-large");
  assert.deepEqual(g.state(), before);
  const empty = await g.snapshot(s2, "empty.txt", "");
  await rejects(() => g.issue(empty, d2), "file/type-denied");

  // Queue stage/submit never carry references; old send frames stay valid.
  assert.equal(checkTaskArgs("bot/task/queue/stage", { threadId: g.scope.threadId, operationId: "op1", taskId: d2, expectedRevision: 1,
    messageId: "m1", expiresAt: 5, fileReferenceIds: [r1] }), false);
  assert.equal(checkTaskArgs("bot/task/queue/submit", { threadId: g.scope.threadId, operationId: "op1", taskId: d2, itemId: "i1",
    expectedRevision: 1, fileReferenceIds: [r1] }), false);
  assert.equal(checkTaskArgs("bot/task/send", { threadId: g.scope.threadId, taskId: d2 }), true);
});

test("N3 default rejection holds: no host proof (or a proof for another session) refuses before any write; TaskService rejects attach RPCs", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const file = await f.snapshot(source, "a.txt", "payload");
  const ref = f.issue(file, dest).attach().reference;
  const before = f.state();
  await rejects(() => f.refs.checkSend(f.ctx(), dest, [ref.referenceId], undefined), "capability/unavailable");
  await rejects(() => f.refs.checkSend(f.ctx(), dest, [ref.referenceId], inputHost({ proof: false })), "capability/unavailable");
  const wrong = inputHost();
  wrong.hooks.proof = target => ({ kind: "prompt-file-part", hostId: target.hostId, sessionId: "sess_other", bindingRevision: target.bindingRevision });
  await rejects(() => f.refs.checkSend(f.ctx(), dest, [ref.referenceId], wrong), "capability/unavailable");
  const stale = inputHost();
  stale.hooks.proof = target => ({ kind: "prompt-file-part", hostId: target.hostId, sessionId: target.sessionId, bindingRevision: target.bindingRevision + 1 });
  await rejects(() => f.refs.checkSend(f.ctx(), dest, [ref.referenceId], stale), "capability/unavailable");
  assert.equal(wrong.calls.chunk + stale.calls.chunk, 0);
  // A successful check is itself read-only.
  const plan = f.refs.checkSend(f.ctx(), dest, [ref.referenceId], inputHost());
  assert.equal(plan.references.length, 1);
  assert.deepEqual(f.state(), before, "checkSend never writes, never creates a command");
  assert.equal(f.count("SELECT COUNT(*) FROM sqlite_master WHERE name='task_commands'") === 0
    || f.count("SELECT COUNT(*) FROM task_commands") === 0, true);
  // Current TaskService has no attach handler: the method is refused by argument validation, writing nothing.
  for (const method of ["bot/task/file/attach/preview", "bot/task/file/attach"]) {
    await assert.rejects(f.ledger.tasks.handle(f.scope, method, { snapshotId: file.snapshotId, digest: file.digest, destinationTaskId: dest,
      destinationBindingRevision: 1, ...(method.endsWith("attach") ? { confirmationId: "frc_x" } : {}) }, f.sourcesFor(f.scope, "sess_b2")));
  }
  assert.deepEqual(f.state(), before);
});

test("N3 original-command association is persistent and idempotent; other commands and journaled commands conflict", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const file = await f.snapshot(source, "a.txt", "payload");
  const ref = f.issue(file, dest).attach().reference;
  const command = await f.messageCommand(dest);
  const triple = taskFileReferenceCommand(command);
  // The helper derives the same requestId the real journal assigns.
  const scratch = new DatabaseSync(":memory:");
  const journal = new TaskJournal(scratch);
  assert.equal(journal.begin(command).receipt.requestId, triple.requestId);
  scratch.close();
  assert.throws(() => taskFileReferenceCommand({ ...command, kind: "bind" }), { code: "protocol/args-invalid" });

  const host = inputHost();
  const plan = f.refs.checkSend(f.ctx(), dest, [ref.referenceId], host);
  const first = f.refs.associate(f.ctx(), plan, triple);
  assert.equal(first[0].state, "staging");
  const stored = f.state();
  // Same plan + same three IDs (retry, double click, restart) → same association, no write.
  assert.deepEqual(f.refs.associate(f.ctx(), plan, triple), first);
  assert.deepEqual(f.open().associate(f.ctx(), plan, triple), first);
  assert.deepEqual(f.state(), stored);
  // Any other command or requestId is a conflict.
  await rejects(() => f.refs.associate(f.ctx(), plan, { ...triple, requestId: "task_other" }), "file/conflict");
  await rejects(() => f.refs.associate(f.ctx(), plan, { ...triple, commandId: "c".repeat(64) }), "file/conflict");
  assert.deepEqual(f.state(), stored);
  // A once-associated reference cannot be re-checked for a new send.
  await rejects(() => f.refs.checkSend(f.ctx(), dest, [ref.referenceId], host), "file/conflict");
  // Lost response: lookup by exactly the original three IDs; nothing else matches.
  assert.deepEqual(f.refs.byCommand(f.scope, triple, f.resolveHost).map(v => v.referenceId), [ref.referenceId]);
  assert.deepEqual(f.refs.byCommand(f.scope, { ...triple, requestId: "task_x" }, f.resolveHost), []);
  assert.deepEqual(f.refs.byCommand(f.scope, { ...triple, taskId: source }, f.resolveHost), []);
  assert.deepEqual(f.refs.byCommand(f.mkScope({ accountId: "acc_other2" }), triple, f.resolveHost), []);
  // A command already journaled without references can never be relabelled as carrying them.
  const ref2 = f.issue(file, dest).attach().reference;
  const plan2 = f.refs.checkSend(f.ctx(), dest, [ref2.referenceId], host);
  await rejects(() => f.refs.associate(f.ctx(), plan2, { ...triple, requestId: 'different' }), 'file/conflict');
  await rejects(() => f.refs.associate(f.ctx(), plan2, { ...triple, commandId: 'different' }), 'file/conflict');
  const other = { ...command, commandId: "d".repeat(64) };
  new TaskJournal(f.db).begin(other);
  const journaled = f.state();
  await rejects(() => f.refs.associate(f.ctx(), plan2, taskFileReferenceCommand(other)), "file/conflict");
  assert.deepEqual(f.state(), journaled);
  // Binding change between check and associate.
  f.host.switchRevision = 2;
  await rejects(() => f.refs.associate(f.ctx(), plan2, { ...triple, commandId: "e".repeat(64), requestId: "task_e" }), "permission/denied");
  assert.deepEqual(f.state(), journaled);
});

for (const scenario of ['lost', 'scope', 'partial', 'revoked', 'expired', 'changed-set', 'node-expired', 'late-proof']) test(`N3 to B3 staging and receipt isolation: ${scenario}`, async t => {
  const { TaskInputStagingStore } = await import('../../dsh-mobile-bridge/lib/task-input-staging.js');
  const f = await fixture(t, { referenceTtlMs: scenario === 'expired' ? 300_000 : 10_000 });
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: 'sess_b2' });
  const refs = [];
  for (const size of [300 * 1024, 27]) {
    refs.push({ ...f.issue(await f.snapshot(source, `${size}.bin`, randomBytes(size)), dest).attach().reference, spaceId: f.scope.spaceId });
  }
  const binding = { ...f.scope, workspaceId: 'ws', hostId: HOST, grantEpoch: 5, switchRevision: 1, sessionId: 'sess_b2', taskId: dest, bindingRevision: f.revisionOf(f.scope, dest) };
  const store = new TaskInputStagingStore({ directory: join(f.dir, 'bridge') });
  const auth = { now: () => f.clock.time, recheck: () => binding, reference: id => refs.find(r => r.referenceId === id) };
  const host = inputHost(); // synthetic admission only, real staging and digest verification
  let chunks = 0;
  host.chunk = async (_, request) => { chunks++; return store.chunk(auth, request); };
  const triple = taskFileReferenceCommand(await f.messageCommand(dest));
  const args = { taskId: dest, threadId: f.scope.threadId, fileReferenceIds: refs.map(r => r.referenceId) };
  assert.equal(checkTaskArgs('bot/task/send', args), true);
  assert.throws(() => f.refs.checkSend(f.ctx(), dest, undefined, host), { code: 'protocol/args-invalid' });
  f.refs.associate(f.ctx(), f.refs.checkSend(f.ctx(), dest, args.fileReferenceIds, host), triple);
  const attachments = await f.refs.stage(f.ctx(), triple, host);
  assert.equal(chunks, 4);
  const cmd = { ...triple, bindingRevision: binding.bindingRevision, attachments };
  if (scenario === 'lost') {
    store.prepareCommand(auth, cmd);
    assert.throws(() => store.prepareCommand(auth, cmd));
    store.associateCommand(auth, cmd);
    store.dispose();
    const reopened = new TaskInputStagingStore({ directory: join(f.dir, 'bridge') });
    const rows = reopened.receiptEvidence(auth, cmd);
    assert.deepEqual(rows.map(r => [r.referenceId, r.digest, r.bytes, r.evidence, r.cleanup]),
      attachments.map(a => [a.referenceId, a.digest, a.bytes, 'associated', 'released']));
    assert.deepEqual(f.open().byCommand(f.scope, triple, f.resolveHost).map(r => r.state), ['verified', 'verified']);
    // A synthetic admission acknowledgement is supplied separately. Lookup alone cannot consume anything.
    const proof = { ...triple, sessionId: binding.sessionId, bindingRevision: binding.bindingRevision,
      attachmentRefs: rows.map(r => r.attachmentRef) };
    assert.deepEqual(f.refs.consume(f.ctx(), triple, proof).map(r => r.state), ['consumed', 'consumed']);
    assert.equal(chunks, 4);
    reopened.dispose();
    return;
  }
  if (scenario === 'node-expired' || scenario === 'late-proof') {
    f.clock.time = refs[0].expiresAt;
    if (scenario === 'node-expired') await assert.rejects(f.refs.stage(f.ctx(), triple, host));
    else assert.throws(() => f.refs.consume(f.ctx(), triple, { ...triple, sessionId: binding.sessionId,
      bindingRevision: binding.bindingRevision, attachmentRefs: attachments.map(a => a.attachmentRef) }));
    assert.equal(chunks, 4);
    assert.ok(f.refs.byCommand(f.scope, triple, f.resolveHost).every(v => v.state !== 'consumed'));
    return;
  }
  if (scenario === 'scope' || scenario === 'changed-set') {
    assert.equal(store.associateCommand(auth, cmd).length, 2);
    if (scenario === 'changed-set') assert.throws(() => store.associateCommand(auth, { ...cmd, attachments: attachments.slice(1) }));
    for (const key of ['accountId', 'sessionId', 'spaceId', 'nodeId', 'botId', 'platformId']) {
      assert.deepEqual(store.commandReceipts({ ...auth, recheck: () => ({ ...binding, [key]: 'other' }) }, cmd), [], key);
    }
    assert.equal(store.commandReceipts(auth, cmd).length, 2);
  } else {
    if (scenario === 'partial') cmd.attachments[1].attachmentRef = 'wrong';
    if (scenario === 'expired') f.clock.time += 200_000;
    let checks = 0;
    if (scenario === 'revoked') auth.recheck = () => ++checks === 2 ? { ...binding, accountId: 'other' } : binding;
    assert.throws(() => store.associateCommand(auth, cmd));
    assert.deepEqual(store.commandReceipts(auth, cmd), []);
  }
  assert.deepEqual(f.refs.byCommand(f.scope, triple, f.resolveHost).map(v => v.state), ['verified', 'verified']);
});

test("N3 explicit staging verifies full bytes on the target, verified is not consumed, consumption needs exact host proof", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const body = randomBytes(300 * 1024);
  const a = await f.snapshot(source, "a.bin", body);
  const b = await f.snapshot(source, "b.txt", "small");
  const ra = f.issue(a, dest).attach().reference;
  const rb = f.issue(b, dest).attach().reference;
  const host = inputHost();
  const triple = taskFileReferenceCommand(await f.messageCommand(dest));
  f.refs.associate(f.ctx(), f.refs.checkSend(f.ctx(), dest, [rb.referenceId, ra.referenceId], host), triple);
  const attachments = await f.refs.stage(f.ctx(), triple, host);
  assert.ok(parseBotTaskInputAttachments(attachments));
  assert.deepEqual(attachments.map(x => x.referenceId), [rb.referenceId, ra.referenceId], "input order preserved");
  assert.equal(host.calls.chunk, 1 + 3);
  assert.ok(host.staged.get(ra.referenceId).equals(body));
  let views = f.refs.byCommand(f.scope, triple, f.resolveHost);
  assert.deepEqual(views.map(v => v.state), ["verified", "verified"]);
  assert.ok(views.every(v => v.attachmentRef && v.consumedCommandId === undefined));
  // Replay after a lost response: verified references are returned without resending.
  assert.deepEqual(await f.open().stage(f.ctx(), triple, host), attachments);
  assert.equal(host.calls.chunk, 4);
  const refs = attachments.map(x => x.attachmentRef);
  const proof = { ...triple, sessionId: "sess_b2", bindingRevision: f.revisionOf(f.scope, dest), attachmentRefs: refs };
  await rejects(() => f.refs.consume(f.ctx(), triple, { ...proof, attachmentRefs: refs.slice(0, 1) }), "file/conflict");
  await rejects(() => f.refs.consume(f.ctx(), triple, { ...proof, sessionId: "sess_x" }), "file/conflict");
  await rejects(() => f.refs.consume(f.ctx(), triple, { ...proof, requestId: "task_other" }), "file/conflict");
  await rejects(() => f.refs.consume(f.ctx(), { ...triple, requestId: "task_other" }, proof), "file/not-found");
  views = f.refs.byCommand(f.scope, triple, f.resolveHost);
  assert.deepEqual(views.map(v => v.state), ["verified", "verified"], "rejected proofs change nothing");
  await rejects(() => f.refs.consume(f.ctx(), triple, { ...proof, attachmentRefs: [...refs].reverse() }), "file/conflict");
  const consumed = f.refs.consume(f.ctx(), triple, proof);
  assert.ok(consumed.every(v => v.state === "consumed" && v.consumedCommandId === triple.commandId
    && v.consumedRequestId === triple.requestId && v.consumedAt === f.clock.time && parseBotTaskFileReferenceView(v)));
  const settled = f.state();
  assert.deepEqual(f.refs.consume(f.ctx(), triple, proof), consumed, "idempotent");
  assert.deepEqual(f.state(), settled);
  // Revoking afterwards never rewrites consumed evidence.
  assert.equal(f.refs.revokeUnauthorized(() => "revoked"), 0);
});

test("N3 staging counterexamples: tampered blob, bad receipts, revocation and binding change stop the command", async t => {
  const cases = [
    ["tampered blob", f => {
      const blob = join(f.dataDir, "task-files", "blobs", `${f.file.snapshotId}.bin`);
      writeFileSync(blob, randomBytes(f.file.bytes));
    }, "file/conflict", "digest_mismatch", 0],
    ["early verified", f => { f.input.hooks.receipt = (r, req) => ({ nextOffset: req.offset + 1, verified: true, attachmentRef: "att_early" }); }, "file/not-ready", "copy_failed", 1],
    ["skipped offset", f => { f.input.hooks.receipt = r => ({ ...r, nextOffset: r.nextOffset + 1 }); }, "file/not-ready", "copy_failed", 1],
    ["verified without ref", f => { f.input.hooks.receipt = r => ({ nextOffset: r.nextOffset, verified: r.verified }); }, "file/not-ready", "copy_failed", 2],
    ["access revoked mid-transfer", f => { f.input.hooks.onChunk = (_req, n) => { if (n === 1) f.access.allowed = false; }; }, "permission/denied", "revoked", 1],
    ["host grant changed mid-transfer", f => { f.input.hooks.onChunk = (_req, n) => { if (n === 1) f.host.grantEpoch = 9; }; }, "permission/denied", "revoked", 1],
    ["proof withdrawn", f => { f.input.hooks.proof = () => null; }, "file/not-ready", "copy_failed", 0],
  ];
  for (const [name, inject, code, reason, chunks] of cases) {
    await t.test(name, async t2 => {
      const f = await fixture(t2);
      const source = await f.seedTask();
      const dest = await f.seedTask({ sessionId: "sess_b2" });
      f.file = await f.snapshot(source, "a.bin", randomBytes(200 * 1024));
      const ref = f.issue(f.file, dest).attach().reference;
      f.input = inputHost();
      const triple = taskFileReferenceCommand(await f.messageCommand(dest));
      f.refs.associate(f.ctx(), f.refs.checkSend(f.ctx(), dest, [ref.referenceId], f.input), triple);
      inject(f);
      await rejects(() => f.refs.stage(f.ctx(), triple, f.input), code);
      assert.equal(f.input.calls.chunk, chunks, "no further chunk after a failed check");
      f.access.allowed = true;
      const [view] = f.refs.byCommand(f.scope, triple, () => ({ grantEpoch: 5, switchRevision: 1 }));
      assert.equal(view.state, reason === "revoked" ? "revoked" : "failed");
      assert.equal(view.reason, reason);
      assert.equal(view.attachmentRef, undefined);
      // No automatic retry: the same command cannot be staged again, and the reference cannot be resent.
      await assert.rejects(f.refs.stage(f.ctx(), triple, inputHost()));
    });
  }
});

test("N3 reference expiry and positive revocation; unknown authority changes nothing", async t => {
  const f = await fixture(t, { referenceTtlMs: 60_000 });
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const file = await f.snapshot(source, "a.txt", "payload");
  const r1 = f.issue(file, dest).attach().reference;
  assert.equal(r1.expiresAt, f.clock.time + 60_000);
  const before = f.state();
  assert.equal(f.refs.revokeUnauthorized(() => "unknown"), 0);
  assert.equal(f.refs.revokeUnauthorized(() => { throw new Error("no policy"); }), 0);
  assert.deepEqual(f.state(), before);
  f.clock.time += 61_000;
  const [lapsed] = f.refs.referencesForTask(f.scope, dest, f.resolveHost);
  assert.equal(lapsed.state, "expired");
  assert.equal(lapsed.reason, "expired");
  await rejects(() => f.refs.checkSend(f.ctx(), dest, [r1.referenceId], inputHost()), "file/not-ready");
  assert.equal(f.refs.prune(), 1);

  const g = await fixture(t);
  const s2 = await g.seedTask();
  const d2 = await g.seedTask({ sessionId: "sess_b2" });
  const f2 = await g.snapshot(s2, "a.txt", "payload");
  const r2 = g.issue(f2, d2).attach().reference;
  const seen = [];
  assert.equal(g.refs.revokeUnauthorized(s => { seen.push(s); return "revoked"; }), 1);
  assert.equal(seen[0].accountId, g.scope.accountId);
  assert.equal(seen[0].hostId, HOST);
  const [revoked] = g.refs.referencesForTask(g.scope, d2, g.resolveHost);
  assert.equal(revoked.state, "revoked");
  await rejects(() => g.refs.checkSend(g.ctx(), d2, [r2.referenceId], inputHost()), "file/not-ready");
  assert.equal(g.refs.purge("bot_n3", "acc_other2"), 0);
  assert.equal(g.refs.purge("bot_n3", g.scope.accountId), 1);
  g.issue(f2, d2).attach();
  assert.equal(g.refs.purgeAccount("acc_other2"), 0);
  assert.equal(g.refs.purgeAccount(g.scope.accountId), 1);
});

test("N3 concurrency on separate SQLite connections: one reference per confirmation, one winner per reference", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const file = await f.snapshot(source, "a.txt", "payload");
  const { args, preview } = f.issue(file, dest);
  const race = async (op, argsFor, n = 4) => {
    const barrier = new SharedArrayBuffer(8);
    const gate = new Int32Array(barrier);
    const workers = Array.from({ length: n }, (_, i) => new Worker(new URL("./n3-task-file-refs-worker.mjs", import.meta.url), {
      workerData: { dbPath: f.dbPath, dataDir: f.dataDir, now: f.clock.time, key: KEY.toString("hex"), scope: f.scope, hostId: HOST,
        grant: { grantEpoch: 5, switchRevision: 1 }, op, args: argsFor(i), barrier },
    }));
    const results = workers.map(w => new Promise((resolve, reject) => { w.once("message", resolve); w.once("error", reject); }));
    while (Atomics.load(gate, 1) < n) await new Promise(r => setTimeout(r, 5));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    return Promise.all(results);
  };
  const attached = await race("attach", () => ({ ...args, confirmationId: preview.confirmationId }));
  assert.ok(attached.every(r => r.ok), JSON.stringify(attached));
  assert.equal(new Set(attached.map(r => r.referenceId)).size, 1);
  assert.equal(f.count("SELECT COUNT(*) FROM task_file_references"), 1);

  const plan = f.refs.checkSend(f.ctx(), dest, [attached[0].referenceId], inputHost());
  const base = taskFileReferenceCommand(await f.messageCommand(dest));
  const associated = await race("associate", i => ({ plan, command: { ...base, requestId: `task_race${i}` } }));
  assert.equal(associated.filter(r => r.ok).length, 1, JSON.stringify(associated));
  assert.ok(associated.filter(r => !r.ok).every(r => r.code === "file/conflict"), JSON.stringify(associated));
  assert.equal(f.count("SELECT COUNT(*) FROM task_file_references WHERE command_id IS NOT NULL"), 1);
  assert.equal(f.count("SELECT revision FROM task_file_references"), 2, "exactly one transition");
});

// ---------------------------------------------------------------------------
// I4: association order, partial expiry, staging crash and host reopen.
// ---------------------------------------------------------------------------

test("I4 node same-three-ID set and order stay fixed: changed set or order conflicts with zero writes", async t => {
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const file = await f.snapshot(source, "a.bin", randomBytes(64));
  const ids = [0, 1, 2].map(() => f.issue(file, dest).attach().reference.referenceId);
  const host = inputHost();
  const triple = taskFileReferenceCommand(await f.messageCommand(dest));
  const plan = f.refs.checkSend(f.ctx(), dest, [ids[0], ids[1]], host);
  const swapped = f.refs.checkSend(f.ctx(), dest, [ids[1], ids[0]], host);
  const subset = f.refs.checkSend(f.ctx(), dest, [ids[0]], host);
  const changed = f.refs.checkSend(f.ctx(), dest, [ids[0], ids[2]], host);
  const first = f.refs.associate(f.ctx(), plan, triple);
  assert.deepEqual(first.map(v => v.referenceId), [ids[0], ids[1]]);
  assert.deepEqual(f.refs.associate(f.ctx(), plan, triple), first, "same plan + same triple is idempotent");
  const after = f.state();
  for (const other of [swapped, subset, changed]) {
    await rejects(() => f.refs.associate(f.ctx(), other, triple), "file/conflict");
  }
  assert.deepEqual(f.state(), after, "rejected set/order changes write nothing");
  assert.deepEqual(f.refs.byCommand(f.scope, triple, f.resolveHost).map(v => v.referenceId), [ids[0], ids[1]]);
  const attachments = await f.refs.stage(f.ctx(), triple, host);
  assert.deepEqual(attachments.map(a => a.referenceId), [ids[0], ids[1]], "stage keeps the accepted input order");
});

test("I4 node partial expiry blocks the whole verified set without consuming any", async t => {
  const f = await fixture(t, { referenceTtlMs: 60_000 });
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const file = await f.snapshot(source, "a.bin", randomBytes(32));
  const first = f.issue(file, dest).attach().reference;
  f.clock.time += 30_000;
  const second = f.issue(file, dest).attach().reference;
  const host = inputHost();
  const triple = taskFileReferenceCommand(await f.messageCommand(dest));
  f.refs.associate(f.ctx(), f.refs.checkSend(f.ctx(), dest, [first.referenceId, second.referenceId], host), triple);
  const attachments = await f.refs.stage(f.ctx(), triple, host);
  assert.equal(attachments.length, 2);
  f.clock.time += 30_000;
  assert.deepEqual(f.refs.byCommand(f.scope, triple, f.resolveHost).map(v => v.state), ["expired", "verified"]);
  const proof = { ...triple, sessionId: "sess_b2", bindingRevision: f.revisionOf(f.scope, dest),
    attachmentRefs: attachments.map(a => a.attachmentRef) };
  const before = f.state();
  await rejects(() => f.refs.consume(f.ctx(), triple, proof), "file/not-ready");
  assert.deepEqual(f.state(), before, "a refused consume writes nothing");
  assert.deepEqual(f.refs.byCommand(f.scope, triple, f.resolveHost).map(v => v.state), ["expired", "verified"]);
  assert.equal(f.refs.prune(), 1);
  assert.deepEqual(f.refs.byCommand(f.scope, triple, f.resolveHost).map(v => v.state), ["expired", "verified"]);
});

// Recreate the pre-crash disk image without leaving a competing live owner.
function restoreBridgeParts(store, directory) {
  const leftovers = readdirSync(directory).filter(n => n.endsWith(".part")).map(n => [n, readFileSync(join(directory, n))]);
  assert.throws(() => new store.constructor({ directory }), { code: "operation/conflict" });
  store.dispose();
  for (const [name, bytes] of leftovers) writeFileSync(join(directory, name), bytes);
}

test("I4 cross-adapter host reopen: bridge loses the record, original triple lookup is empty, no consumption is invented", async t => {
  const { TaskInputStagingStore } = await import('../../dsh-mobile-bridge/lib/task-input-staging.js');
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const refs = [];
  for (const size of [300 * 1024, 27]) {
    refs.push({ ...f.issue(await f.snapshot(source, `${size}.bin`, randomBytes(size)), dest).attach().reference, spaceId: f.scope.spaceId });
  }
  const binding = { ...f.scope, sessionId: "sess_b2", taskId: dest, bindingRevision: f.revisionOf(f.scope, dest) };
  const store = new TaskInputStagingStore({ directory: join(f.dir, "bridge") });
  const auth = { now: () => f.clock.time, recheck: () => binding, reference: id => refs.find(r => r.referenceId === id) };
  const host = inputHost();
  let chunks = 0;
  host.chunk = async (_, request) => { chunks++; return store.chunk(auth, request); };
  const triple = taskFileReferenceCommand(await f.messageCommand(dest));
  f.refs.associate(f.ctx(), f.refs.checkSend(f.ctx(), dest, refs.map(r => r.referenceId), host), triple);
  const attachments = await f.refs.stage(f.ctx(), triple, host);
  assert.equal(chunks, 4);
  assert.deepEqual(f.refs.byCommand(f.scope, triple, f.resolveHost).map(v => v.state), ["verified", "verified"]);

  restoreBridgeParts(store, join(f.dir, "bridge"));
  const reopened = new TaskInputStagingStore({ directory: join(f.dir, "bridge") });
  assert.deepEqual(reopened.commandReceipts(auth, { ...triple, bindingRevision: binding.bindingRevision }), []);
  assert.equal(reopened.inspect(auth, refs[0].referenceId), null);
  assert.equal(readdirSync(join(f.dir, "bridge")).filter(n => n !== ".owner.sqlite" && n !== ".receipts.sqlite").length, 0);
  assert.throws(() => reopened.associateCommand(auth, { ...triple, bindingRevision: binding.bindingRevision, attachments }),
    e => e.code === "permission/denied");
  assert.deepEqual(f.refs.byCommand(f.scope, triple, f.resolveHost).map(v => v.state), ["verified", "verified"]);
  assert.equal(f.refs.byCommand(f.scope, triple, f.resolveHost).some(v => v.state === "consumed"), false);
});

test("I4 cross-adapter staging crash: reopened directory drops partial bytes and the staging record, never verified", async t => {
  const { TaskInputStagingStore } = await import('../../dsh-mobile-bridge/lib/task-input-staging.js');
  const f = await fixture(t);
  const source = await f.seedTask();
  const dest = await f.seedTask({ sessionId: "sess_b2" });
  const body = randomBytes(300 * 1024);
  const ref = { ...f.issue(await f.snapshot(source, "crash.bin", body), dest).attach().reference, spaceId: f.scope.spaceId };
  const binding = { ...f.scope, sessionId: "sess_b2", taskId: dest, bindingRevision: f.revisionOf(f.scope, dest) };
  const auth = { now: () => f.clock.time, recheck: () => binding, reference: id => id === ref.referenceId ? ref : null };
  const store = new TaskInputStagingStore({ directory: join(f.dir, "bridge") });
  const triple = taskFileReferenceCommand(await f.messageCommand(dest));
  f.refs.associate(f.ctx(), f.refs.checkSend(f.ctx(), dest, [ref.referenceId], inputHost()), triple);
  const first = { taskId: dest, bindingRevision: binding.bindingRevision, referenceId: ref.referenceId,
    digest: ref.digest, bytes: ref.bytes, offset: 0, data: body.subarray(0, 1024).toString("base64") };
  assert.equal(store.chunk(auth, first).nextOffset, 1024);
  assert.equal(readdirSync(join(f.dir, "bridge")).filter(n => n !== ".owner.sqlite" && n !== ".receipts.sqlite").length, 1);
  restoreBridgeParts(store, join(f.dir, "bridge"));
  const reopened = new TaskInputStagingStore({ directory: join(f.dir, "bridge") });
  assert.equal(readdirSync(join(f.dir, "bridge")).filter(n => n !== ".owner.sqlite" && n !== ".receipts.sqlite").length, 0);
  assert.equal(reopened.inspect(auth, ref.referenceId), null);
  assert.deepEqual(reopened.commandReceipts(auth, { ...triple, bindingRevision: binding.bindingRevision }), []);
  assert.deepEqual(f.refs.byCommand(f.scope, triple, f.resolveHost).map(v => v.state), ["staging"]);
});
