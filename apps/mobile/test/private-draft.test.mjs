import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_ATTACHMENTS, BOT_CAP_CORE, BOT_CAP_THREADS, encodeBotFrame } from "@dsh-mobile/protocol";
import { createTaskHarness, waitFor } from "./support/bot-task-harness.mjs";
import { PrivateDrafts, privateSendState } from "../src/chat/private-draft.ts";
import { decodeQuotes, encodeQuotes } from "../src/chat/quote-cards.ts";
import { createSpeechInput } from "../src/speech/runtime.ts";
import { SPACES_DENIED_TEXT } from "../src/store/bot-spaces.ts";

const file = (id = "one", name = "note.md") => ({ localId: id, name, kind: "file", byteLength: 1, uri: `file:///cache/${id}` });
const reference = (fileName = "note.md", mimeType = "text/markdown") => ({
  attachmentId: "a1", fileName, mimeType, bytes: 1, sha256: "a".repeat(64),
});
const source = { kind: "assistant", text: "同一段", messageId: "m1", start: 5, end: 8, truncated: true };

function fixture(t) {
  const listeners = new Set();
  const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  const active = { owner: "account:grant1", connectionState: "connected", connectionSerial: 9, activeThreadId: "A",
    space: "home", contextId: "context1", attachmentMimeTypes: ["text/markdown", "image/jpeg"],
    modelCatalog: ["text", "vision"], selectedModel: "text", imageModels: ["vision"],
    context: { negotiatedCaps: [BOT_CAP_ATTACHMENTS], limits: { maxAttachmentBytes: 10, maxAttachmentChunkBytes: 4 } } };
  const released = [], sent = [], uploads = [];
  const change = patch => { Object.assign(active, patch); for (const listener of listeners) listener(); };
  const scope = () => active.connectionState === "connected" ?
    JSON.stringify([active.owner, active.activeThreadId, active.space, active.contextId]) : null;
  const store = {
    subscribe, privateDraftScope: scope, privateDraftOwner: () => active.connectionState === "connected" ? active.owner : null,
    spaces: { subscribe, sendTarget: () => undefined, getSnapshot: () => ({ error: active.spaceError,
      threadRoutes: active.routes ?? {}, loaded: Boolean(active.items), items: active.items ?? [] }) }, getSnapshot: () => ({ active }),
    tryCoordQuery: () => false,
    uploadAttachment: async input => { uploads.push(input); return reference(input.fileName, input.mimeType); },
    sendMessage: async (text, options) => { sent.push({ text, ...options }); return { ok: true, status: "started" }; },
  };
  const io = { pick: async () => ({ attachments: [file()] }), read: async () => new Uint8Array([1]),
    release: item => released.push(item.localId) };
  const drafts = new PrivateDrafts(store, io);
  const dispose = drafts.mount();
  t.after(dispose);
  return { active, store, drafts, sent, released, io, uploads, scope, change, dispose };
}

test("streamed quotes adopt only the terminal's explicit message identity and keep the original text snapshot", async t => {
  const h = await createTaskHarness(t, { history: () => [{ role: "assistant", messageId: "turn:history", text: "原文", createdAt: 123 }],
    caps: [BOT_CAP_CORE, BOT_CAP_THREADS], markers: {} });
  const { store } = h;
  await store.openBot(h.nodeId, h.botId);
  const push = frame => [...h.activeSockets][0].send(encodeBotFrame(frame));
  const drafts = new PrivateDrafts(store, { release() {} });
  t.after(drafts.mount());
  const scope = store.privateDraftScope();
  const excerpt = { kind: "assistant", text: "原文", start: 0, end: 2 };
  assert.equal(drafts.quote(scope, { ...excerpt, messageId: "turn:history" }), "added");
  push({ t: "bot/turn/terminal", turnId: "history", requestId: "req_history", threadId: "thr_main", seq: 1,
    status: "completed", text: "原文", assistantMessageId: "msg_other", finishedAt: Date.now() });
  await waitFor(() => store.getSnapshot().active.completedTurnId === "history");
  assert.equal(drafts.current().quotes[0].messageId, "turn:history");
  const turn = { turnId: "turn_live", threadId: "thr_main" };
  push({ ...turn, t: "bot/turn/delta", seq: 1, kind: "text", delta: "原文", at: Date.now() });
  await waitFor(() => store.getSnapshot().active.streaming?.text === "原文");
  drafts.edit(scope, "自己的文字");
  assert.equal(drafts.quote(scope, { ...excerpt, messageId: "turn:turn_live" }), "added");
  const { revision } = drafts.current();
  push({ ...turn, t: "bot/turn/terminal", requestId: "req_live", seq: 2, status: "completed", text: "原文补充",
    assistantMessageId: "msg_final", finishedAt: Date.now() });
  await waitFor(() => store.getSnapshot().active.completedTurnId === turn.turnId);
  assert.deepEqual(drafts.current().quotes[1], { ...excerpt, messageId: "msg_final" });
  assert.equal(drafts.current().revision, revision);
  assert.equal(drafts.current().text, "自己的文字");
  assert.equal(drafts.quote(scope, { ...excerpt, messageId: "msg_final" }), "duplicate");
  assert.equal(drafts.quote(scope, { ...excerpt, messageId: "msg_other" }), "added");
});

test("private references bind source ranges without decoding typed text or losing selection and attachments", async t => {
  const { drafts, scope, sent } = fixture(t);
  const typed = encodeQuotes("原稿", [source]);
  drafts.edit(scope(), typed);
  drafts.select(scope(), { start: 1, end: 4 });
  await drafts.attach(scope(), "files");
  assert.deepEqual(drafts.current().quotes, []);
  assert.equal(drafts.quote(scope(), source), "added");
  assert.equal(drafts.quote(scope(), { ...source, text: "另一段" }), "duplicate");
  assert.equal(drafts.quote(scope(), { ...source, messageId: "m2" }), "added");
  assert.equal(drafts.quote(scope(), { ...source, start: 9, end: 12 }), "added");
  assert.equal(drafts.quote(scope(), { ...source, start: -1 }), "invalid");
  assert.equal(drafts.fillEmpty(scope(), "不要替换"), false);
  drafts.removeQuote(scope(), drafts.current().quotes[1]);
  assert.deepEqual(drafts.current().selection, { start: 1, end: 4 });
  assert.equal(drafts.current().text, typed);
  assert.equal(drafts.current().attachments.length, 1);
  await drafts.send(scope());
  assert.equal(sent.length, 1);
  assert.equal(sent[0].expectedConnectionSerial, 9);
  assert.equal(sent[0].expectedScope, scope());
  assert.equal(sent[0].text, encodeQuotes(typed, [source, source]));
  assert.equal(decodeQuotes(sent[0].text).quotes[0].messageId, undefined);
  assert.equal(drafts.hasContent(), false);
});

test("topic, space and context partitions restore in memory, revoke, delete and logout retire them", async t => {
  const { drafts, change, scope, released } = fixture(t);
  const a = scope();
  drafts.fillEmpty(a, "我的草稿"); drafts.select(a, { start: 1, end: 2 }); drafts.quote(a, source);
  await drafts.attach(a, "files");
  const old = drafts.current();
  change({ activeThreadId: "B" });
  assert.equal(drafts.hasContent(), false);
  assert.equal(drafts.quote(a, source), "invalid");
  drafts.edit(scope(), "B");
  change({ activeThreadId: "A", space: "work" });
  assert.equal(drafts.hasContent(), false);
  change({ space: "home", contextId: "context2" });
  assert.equal(drafts.hasContent(), false);
  change({ contextId: "context1" });
  assert.equal(drafts.current(), old);
  change({ connectionState: "reconnecting" });
  assert.equal(drafts.hasContent(), false);
  change({ connectionState: "connected", connectionSerial: 10 });
  assert.equal(drafts.current(), old);
  drafts.dropThread("A");
  assert.deepEqual(released, ["one"]);
  assert.equal(drafts.hasContent(), false);
  change({ activeThreadId: "B" });
  assert.equal(drafts.current().text, "B");
  change({ owner: "account:grant2" }); change({ owner: "account:grant1" });
  assert.equal(drafts.hasContent(), false);
  drafts.edit(scope(), "私密"); change({ spaceError: SPACES_DENIED_TEXT }); change({ spaceError: null });
  assert.equal(drafts.hasContent(), false);
  drafts.edit(scope(), "私密"); change({ connectionState: "revoked" }); change({ connectionState: "connected" });
  assert.equal(drafts.hasContent(), false);
});

test("V3 returning from another screen restores drafts and reading only after the original authorization is current", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 200 });
  for (const mode of ["return", "grant", "login", "expired", "timeout", "revoke", "deleted", "differentOwner"]) {
    const { store, active, change, scope, io, released, dispose } = fixture(t);
    dispose();
    let visible = true, login = 1, grant = 1;
    active.context = { ...active.context, leaseExpiresAt: Date.now() + 600, policyExpiresAt: Date.now() + 1200, authEpoch: { botGrant: grant } };
    if (mode === "timeout") active.context.leaseExpiresAt = active.context.policyExpiresAt = Date.now() + 600_000;
    active.nodeId = "node"; active.botId = "bot";
    store.getSnapshot = () => ({ active: visible ? active : null, personal: {scope:login}, directoryStatus:"ready",
      bots: [{nodeId:"node",bot:{botId:"bot"},grantEpoch:grant}] });
    const old = new PrivateDrafts(store, io, "route");
    const leave = old.mount();
    const key = scope();
    old.edit(key, "半段草稿"); old.select(key,{start:1,end:3}); old.quote(key,source);
    await old.attach(key,"files");
    leave();
    old.positions.set(key, { anchors:[{ row:{key:"m1"},top:38 }], following:false, hasNewBody:false });
    visible = false; change({});
    assert.equal(old.hasContent(),false);
    if (mode === "grant") grant++;
    if (mode === "login") login++;
    if (mode === "expired") t.mock.timers.tick(601);
    if (mode === "timeout") t.mock.timers.tick(300_001);
    change({});
    const next = new PrivateDrafts(store, io, "route");
    const close = next.mount();
    assert.equal(next.hasContent(),false);
    visible = true;
    if (mode === "revoke") change({connectionState:"revoked"});
    if (mode === "differentOwner") change({owner:"new-owner"});
    change({connectionState:"connected",connectionSerial:12});
    if (mode === "deleted") next.dropThread("A");
    if (mode === "return") {
      assert.equal(next.current().text,"半段草稿");
      assert.deepEqual(next.current().selection,{start:1,end:3});
      assert.equal(next.current().quotes[0].messageId,"m1");
      assert.equal(next.current().attachments.length,1);
      assert.equal(next.positions.get(key).anchors[0].top,38);
      assert.deepEqual(released,[]);
    } else {
      assert.equal(next.hasContent(), false);
      assert.equal(next.positions.size,0);
      assert.deepEqual(released,["one"]);
    }
    change({connectionState:"revoked"});
    close();
  }
});

test("late picks cannot attach on A→B→A, reconnect, edit-undo, revoke, page exit or deletion", async t => {
  for (const move of [
    ({ change }) => { change({ activeThreadId: "B" }); change({ activeThreadId: "A" }); },
    ({ change }) => change({ connectionSerial: 10 }),
    ({ drafts, scope }) => { drafts.edit(scope(), "changed"); drafts.edit(scope(), ""); },
    ({ change }) => change({ connectionState: "revoked" }),
    ({ drafts }) => drafts.dropThread("A"),
    ({ dispose }) => dispose(),
  ]) {
    const ctx = fixture(t);
    const pick = Promise.withResolvers();
    ctx.io.pick = () => pick.promise;
    const result = ctx.drafts.attach(ctx.scope(), "files");
    move(ctx);
    pick.resolve({ attachments: [file()] }); await result;
    assert.deepEqual(ctx.released, ["one"]);
    assert.deepEqual(ctx.uploads, []);
    assert.deepEqual(ctx.drafts.current().attachments, []);
  }
});

test("removing a space or changing its policy retires inactive drafts and cached attachments only in that space", async t => {
  for (const items of [[], [{ spaceId: "home", revision: 2 }]]) {
    const { change, scope, drafts, released } = fixture(t);
    change({ routes: { A: { spaceId: "home", contextId: "context1" } }, items: [{ spaceId: "home", revision: 1 }] });
    drafts.edit(scope(), "受限内容");
    await drafts.attach(scope(), "files");
    change({ activeThreadId: "B" });
    drafts.edit(scope(), "仍可见");
    change({ items });
    assert.deepEqual(released, ["one"]);
    assert.equal(drafts.current().text, "仍可见");
    change({ activeThreadId: "A", items: [{ spaceId: "home", revision: 1 }] });
    assert.equal(drafts.hasContent(), false);
  }
});

test("policy expiry retires drafts and aborts active upload without another store event", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 200 });
  const { drafts, scope, active, change, store, released } = fixture(t);
  change({ context: { ...active.context, leaseExpiresAt: 800, policyExpiresAt: 215 } });
  drafts.edit(scope(), "待清除");
  const upload = Promise.withResolvers(), started = Promise.withResolvers();
  store.uploadAttachment = input => { started.resolve(input); return upload.promise; };
  const task = drafts.attach(scope(), "files");
  const { signal } = await started.promise;
  t.mock.timers.tick(15);
  assert.equal(signal.aborted, true);
  upload.resolve(reference()); await task;
  assert.deepEqual(released, ["one"]);
  assert.equal(drafts.hasContent(), false);
});

test("interrupted upload only marks the original draft, late progress and commit cannot replace retry", async t => {
  const { drafts, change, scope, store, sent, released } = fixture(t);
  const upload = Promise.withResolvers(), started = Promise.withResolvers();
  store.uploadAttachment = input => { started.resolve(input); return upload.promise; };
  const result = drafts.attach(scope(), "files");
  const input = await started.promise;
  drafts.edit(scope(), "上传时继续写"); input.onProgress(1, 2);
  assert.equal(drafts.current().attachments[0].upload.progress, 0.5);
  await drafts.send(scope()); assert.equal(sent.length, 0);
  change({ activeThreadId: "B" });
  assert.equal(input.signal.aborted, true);
  assert.equal(drafts.hasContent(), false);
  drafts.edit(scope(), "新话题");
  change({ activeThreadId: "A" });
  assert.equal(drafts.current().attachments[0].upload.status, "failed");
  store.uploadAttachment = async () => ({ ...reference(), attachmentId: "fresh" });
  await drafts.attach(scope(), { retry: "one" });
  input.onProgress(1, 1); upload.resolve(reference()); await result;
  assert.equal(drafts.current().attachments[0].ref.attachmentId, "fresh");
  assert.equal(drafts.current().text, "上传时继续写");
  drafts.removeAttachment(scope(), "one");
  assert.deepEqual(released, ["one"]);
});

test("mime, count and size reject before upload, permission denial and cancellation keep drafts", async t => {
  const { drafts, io, scope, uploads, sent } = fixture(t);
  drafts.edit(scope(), "保留输入");
  for (const picked of [{ attachments: [] }, { attachments: [], error: "denied" },
    { attachments: Array.from({ length: 5 }, (_, i) => file(String(i))) }]) {
    io.pick = async () => picked;
    await drafts.attach(scope(), "library");
    assert.equal(drafts.current().text, "保留输入");
    assert.equal(drafts.current().picking, false);
  }
  io.pick = async () => ({ attachments: [file("bin", "app.apk"), { ...file(), byteLength: 11 }] });
  await drafts.attach(scope(), "files");
  assert.equal(uploads.length, 0);
  assert.deepEqual(drafts.current().attachments.map(a => a.upload.status), ["failed", "failed"]);
  await drafts.send(scope());
  assert.equal(sent.length, 0);
});

test("removing a file during byte read aborts that upload only and cannot revive removed attachments", async t => {
  const { drafts, io, uploads, scope, released } = fixture(t);
  const read = Promise.withResolvers(), reading = Promise.withResolvers();
  io.pick = async () => ({ attachments: [file(), file("two", "two.md"), file("three", "three.md")] });
  io.read = draft => {
    if (draft.localId === "one") { reading.resolve(); return read.promise; }
    return Promise.resolve(new Uint8Array([2]));
  };
  const picking = drafts.attach(scope(), "files");
  await reading.promise;
  drafts.removeAttachment(scope(), "one"); drafts.removeAttachment(scope(), "two");
  read.resolve(new Uint8Array([1]));
  await picking;
  assert.deepEqual(released, ["one", "two"]);
  assert.deepEqual(uploads.map(item => item.fileName), ["three.md"]);
  assert.deepEqual(drafts.current().attachments.map(item => item.draft.localId), ["three"]);
});

test("only ready attachments send, image override is explicit and an expired upload can be retried", async t => {
  const { drafts, store, scope, io, uploads, sent } = fixture(t);
  io.pick = async () => ({ attachments: [file("photo", "photo.jpeg")] });
  await drafts.attach(scope(), "library");
  await drafts.send(scope());
  assert.equal(sent.length, 0);
  const send = store.sendMessage;
  store.sendMessage = async () => ({ ok: false, code: "attachment/expired", message: "过期" });
  await drafts.send(scope(), "vision");
  assert.equal(drafts.current().attachments[0].upload.status, "failed");
  store.sendMessage = send;
  await drafts.attach(scope(), { retry: "photo" });
  await drafts.send(scope(), "vision");
  assert.equal(uploads.length, 2);
  assert.equal(sent[0].modelOverride, "vision");
  assert.equal(sent[0].attachments[0].fileName, "photo.jpeg");
  assert.equal(sent[0].text, "");
});

test("removing the last pending file immediately enables a text-only send despite a slow upload cancellation", async t => {
  const { drafts, scope, store, sent } = fixture(t);
  const upload = Promise.withResolvers(), started = Promise.withResolvers();
  store.uploadAttachment = input => { started.resolve(input); return upload.promise; };
  const task = drafts.attach(scope(), "files");
  const { signal } = await started.promise;
  drafts.edit(scope(), "单独发送这段");
  drafts.removeAttachment(scope(), "one");
  assert.equal(signal.aborted, true);
  await drafts.send(scope());
  assert.equal(sent[0].text, "单独发送这段");
  assert.deepEqual(sent[0].attachments, []);
  upload.resolve(reference()); await task;
  assert.equal(drafts.hasContent(), false);
});

test("one frozen send clears only unchanged parts of its original topic, preserving edits back to the same text", async t => {
  const { drafts, store, change, scope, released } = fixture(t);
  const ack = Promise.withResolvers();
  let calls = 0;
  store.sendMessage = () => { calls++; return ack.promise; };
  drafts.edit(scope(), "正文"); drafts.quote(scope(), source); await drafts.attach(scope(), "files");
  const sending = drafts.send(scope());
  await drafts.send(scope()); assert.equal(calls, 1);
  drafts.edit(scope(), "追加"); drafts.edit(scope(), "正文");
  drafts.quote(scope(), { ...source, messageId: "new" });
  change({ activeThreadId: "B" }); drafts.edit(scope(), "保留这条");
  ack.resolve({ ok: true, status: "started" }); await sending;
  assert.equal(drafts.current().text, "保留这条");
  change({ activeThreadId: "A" });
  assert.equal(drafts.current().text, "正文");
  assert.deepEqual(drafts.current().quotes.map(q => q.messageId), ["new"]);
  assert.deepEqual(released, ["one"]);
});

test("failed storage or unknown request preserves editable content, active turn blocks send but not editing", async t => {
  const { drafts, store, change, scope, sent } = fixture(t);
  for (const inFlightRequest of [{ outcome: "sending" }, { outcome: "unknown" }, { outcome: "dispatched" }]) {
    change({ inFlightRequest });
    drafts.edit(scope(), inFlightRequest.outcome); await drafts.send(scope());
    assert.equal(drafts.current().text, inFlightRequest.outcome);
  }
  assert.equal(sent.length, 0);
  change({ inFlightRequest: null });
  for (const code of ["storage/unavailable", "turn/result-unknown"]) {
    store.sendMessage = async () => ({ ok: false, code, message: "待处理" });
    assert.equal(await drafts.send(scope()), "待处理");
    assert.equal(drafts.current().text, "dispatched");
  }
  let taken = 0;
  store.takeUnsentDraft = () => { taken++; return { text: encodeQuotes("恢复", [source]), attachments: [reference()] }; };
  assert.equal(drafts.restore(scope()), false);
  assert.equal(taken, 0);
  drafts.edit(scope(), "");
  assert.equal(drafts.restore(scope()), true);
  assert.equal(drafts.current().quotes[0].messageId, undefined);
  assert.equal(drafts.current().attachments[0].draft.uri, undefined);
});

test("encoded length counts quote envelope, 64001 UTF-16 units stay editable, quote alone can send", async t => {
  const { drafts, scope, sent } = fixture(t);
  const length = 64_000 - encodeQuotes("x", [source]).length + 1;
  assert.equal(drafts.quote(scope(), { ...source, text: "长".repeat(64_000), start: 0, end: 64_000 }), "invalid");
  drafts.quote(scope(), source);
  drafts.edit(scope(), "文".repeat(length + 1));
  await drafts.send(scope());
  assert.equal(sent.length, 0);
  assert.equal(drafts.current().text.length, length + 1);
  drafts.edit(scope(), "文".repeat(length));
  await drafts.send(scope());
  assert.equal(sent[0].text.length, 64_000);
  drafts.quote(scope(), source);
  await drafts.send(scope());
  assert.equal(sent[1].text, encodeQuotes("", [source]));
  assert.equal(privateSendState(drafts.current(), 0, true, true, false).canSend, false);
});

test("real speech session fences edits, topic switches, background and revocation; final result never sends", async t => {
  const { drafts, scope, sent, change } = fixture(t);
  let emit, requestId;
  const input = createSpeechInput({ capabilities: async () => ({ available: true }), requestPermission: async () => "granted",
    subscribe: listener => { emit = listener; return () => {}; }, cancel: async () => {}, stop: async () => {},
    start: async id => { requestId = id; emit({ kind: "listening", requestId }); } });
  const start = async () => {
    const original = scope(), page = drafts.page();
    const session = input.createSession({ readDraft: () => drafts.speechTarget(original, page),
      applyDraft: text => drafts.edit(original, text) });
    t.after(drafts.bindSpeech(session));
    await session.start();
    return session;
  };
  const result = () => emit({ kind: "result", requestId, text: "听写" });
  drafts.edit(scope(), "起始");
  const first = await start(); await drafts.send(scope()); await first.stop(); result();
  assert.equal(drafts.current().text, "起始 听写");
  await start(); drafts.edit(scope(), "新内容"); result();
  assert.equal(drafts.current().text, "新内容");
  const background = await start(); background.setForeground(false); result();
  assert.equal(drafts.current().text, "新内容");
  await start(); change({ activeThreadId: "B" }); result();
  assert.equal(drafts.hasContent(), false);
  await start(); drafts.dropThread("B"); result();
  assert.equal(drafts.hasContent(), false);
  await start(); change({ connectionState: "revoked" }); result();
  assert.equal(drafts.hasContent(), false);
  assert.deepEqual(sent, []);
});

test("1800 tool progress updates publish no editor changes, same-topic typing still notifies", t => {
  const { drafts, scope, change } = fixture(t);
  let updates = 0;
  t.after(drafts.subscribe(() => { updates++; }));
  for (let seq = 0; seq < 1800; seq++) change({ streaming: { turnId: "one", tools: [{ seq }] } });
  assert.equal(updates, 0);
  drafts.edit(scope(), "草稿");
  assert.equal(updates, 1);
});
