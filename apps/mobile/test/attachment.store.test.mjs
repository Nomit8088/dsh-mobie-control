/**
 * Store attachment send/retry tests with the fake AppClient:
 * happy path (upload then content parts), attachments-only send, capability /
 * offline / limit rejections, upload-failure draft retention and idempotent
 * retry (same requestId, committed attachmentId reused without re-upload).
 *
 * Run with: node --test apps/mobile/test/attachment.store.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function imageDraft(overrides = {}) {
  return {
    localId: "u_storeimage001",
    kind: "image",
    name: "photo.jpg",
    mediaType: "image/jpeg",
    byteLength: 4,
    uri: "file:///cache/photo.jpg",
    width: 64,
    height: 64,
    ...overrides,
  };
}

function fileDraft(overrides = {}) {
  return {
    localId: "u_storefile0001",
    kind: "file",
    name: "notes.txt",
    byteLength: 6,
    uri: "file:///cache/notes.txt",
    ...overrides,
  };
}

async function setup(options = {}) {
  const deps = createFakeDeps({
    hosts: [makeFakeHost()],
    sessions: [makeFakeSession({ sessionId: "s_1" })],
    ...options,
  });
  // The bootstrap injects expo-file-system; tests inject deterministic bytes.
  deps.readAttachmentBytes = async (draft) => new Uint8Array(draft.byteLength).fill(7);
  const store = createAppStore(deps);
  await store.getState().init();
  await flush();
  await store.getState().openSession("s_1");
  await flush();
  return { deps, store };
}

function callsOf(deps, method) {
  return deps.client.calls.filter((call) => call.method === method);
}

test("sendChatMessage: uploads image then sends one content array with the attachment id", async () => {
  const { deps, store } = await setup();
  const draft = imageDraft();
  const ok = await store.getState().sendChatMessage("  看这张图  ", "queue", [draft]);
  assert.equal(ok, true);

  const uploads = callsOf(deps, "uploadAttachment");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].args.sessionId, "s_1");
  assert.equal(uploads[0].args.localId, draft.localId);
  assert.equal(uploads[0].args.kind, "image");
  assert.equal(uploads[0].args.mediaType, "image/jpeg");
  assert.equal(uploads[0].args.byteLength, 4);
  assert.equal(uploads[0].args.bytesLength, 4);

  const sends = callsOf(deps, "sendContent");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].args.sessionId, "s_1");
  assert.deepEqual(sends[0].args.content, [
    { type: "text", text: "看这张图" },
    { type: "image", attachmentId: "att_" + draft.localId },
  ]);
  assert.equal(sends[0].args.mode, "queue");
  assert.match(sends[0].args.requestId, /^r_[a-z0-9]+$/);

  const state = store.getState();
  assert.deepEqual(state.attachmentUploads, {});
  assert.equal(state.lastSendAttempt, undefined);
  assert.equal(state.sendError, undefined);
  assert.equal(state.sending, false);
  assert.match(state.sendHint ?? "", /队列/);
  store.getState().dispose();
});

test("sendChatMessage: attachments-only send is allowed (empty text)", async () => {
  const { deps, store } = await setup();
  const file = fileDraft();
  const ok = await store.getState().sendChatMessage("", "queue", [file]);
  assert.equal(ok, true);
  const sends = callsOf(deps, "sendContent");
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].args.content, [{ type: "file", attachmentId: "att_" + file.localId }]);
  assert.equal(store.getState().sending, false);
  store.getState().dispose();
});

test("sendChatMessage: text-only sends still use sendMessage (offline outbox path)", async () => {
  const { deps, store } = await setup();
  const ok = await store.getState().sendChatMessage("只有文字", "steer");
  assert.equal(ok, true);
  assert.equal(callsOf(deps, "sendMessage").length, 1);
  assert.equal(callsOf(deps, "sendContent").length, 0);
  assert.equal(callsOf(deps, "sendMessage")[0].args.text, "只有文字");
  store.getState().dispose();
});

test("sendChatMessage: upload failure keeps the draft state and retry reuses requestId", async () => {
  const { deps, store } = await setup({ failUpload: new Error("ECONNRESET 上传中断") });
  const draft = imageDraft({ localId: "u_retry0000001" });
  assert.equal(await store.getState().sendChatMessage("重试我", "steer", [draft]), false);

  let state = store.getState();
  assert.match(state.sendError ?? "", /ECONNRESET/);
  assert.ok(state.lastSendAttempt !== undefined);
  const requestId = state.lastSendAttempt.requestId;
  assert.equal(state.lastSendAttempt.mode, "steer");
  assert.equal(state.lastSendAttempt.attachments.length, 1);
  assert.equal(state.lastSendAttempt.attachments[0].attachmentId, undefined);
  assert.deepEqual(state.lastSendAttempt.content, [{ type: "text", text: "重试我" }]);
  assert.equal(state.attachmentUploads[draft.localId].status, "failed");
  assert.match(state.attachmentUploads[draft.localId].error ?? "", /ECONNRESET/);

  deps.client.setFailUpload(undefined);
  assert.equal(await store.getState().retryLastSend(), true);
  state = store.getState();
  assert.equal(state.lastSendAttempt, undefined);
  assert.deepEqual(state.attachmentUploads, {});
  assert.equal(callsOf(deps, "uploadAttachment").length, 2, "retry uploads the draft that never committed");
  const sends = callsOf(deps, "sendContent");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].args.requestId, requestId, "same requestId across the retry");
  assert.deepEqual(sends[0].args.content, [
    { type: "text", text: "重试我" },
    { type: "image", attachmentId: "att_u_retry0000001" },
  ]);
  store.getState().dispose();
});

test("sendChatMessage: prompt failure retry reuses the committed attachmentId (no re-upload)", async () => {
  const { deps, store } = await setup({ failSendContent: new Error("连接在发送时断开") });
  const draft = imageDraft({ localId: "u_retry0000002" });
  assert.equal(await store.getState().sendChatMessage("附件重试", "queue", [draft]), false);

  let state = store.getState();
  assert.ok(state.lastSendAttempt !== undefined);
  const requestId = state.lastSendAttempt.requestId;
  const committedId = state.lastSendAttempt.attachments[0].attachmentId;
  assert.equal(committedId, "att_u_retry0000002");
  assert.equal(state.attachmentUploads[draft.localId].status, "uploaded");
  assert.equal(state.attachmentUploads[draft.localId].attachmentId, committedId);
  const uploadCountBeforeRetry = callsOf(deps, "uploadAttachment").length;

  deps.client.setFailSendContent(undefined);
  assert.equal(await store.getState().retryLastSend(), true);
  state = store.getState();
  assert.equal(state.lastSendAttempt, undefined);
  assert.equal(callsOf(deps, "uploadAttachment").length, uploadCountBeforeRetry, "committed ids are never re-uploaded");
  const sends = callsOf(deps, "sendContent");
  assert.equal(sends.length, 2);
  assert.equal(sends[0].args.requestId, requestId);
  assert.equal(sends[1].args.requestId, requestId);
  assert.deepEqual(sends[1].args.content, sends[0].args.content);
  store.getState().dispose();
});

test("sendChatMessage: offline attachment send is rejected before any upload", async () => {
  const { deps, store } = await setup();
  deps.client.emitPhase({ kind: "offline" });
  await flush();
  assert.equal(store.getState().attachmentCapability, false);
  assert.equal(await store.getState().sendChatMessage("离线附件", "queue", [imageDraft()]), false);
  assert.match(store.getState().sendError ?? "", /附件需要先连接电脑/);
  assert.equal(callsOf(deps, "uploadAttachment").length, 0);
  assert.equal(callsOf(deps, "sendContent").length, 0);
  assert.equal(callsOf(deps, "sendMessage").length, 0);
  store.getState().dispose();
});

test("sendChatMessage: host without the attachment cap reports attachment/unavailable", async () => {
  const { deps, store } = await setup({ attachmentCapability: false });
  assert.equal(store.getState().phase.kind, "ready");
  assert.equal(store.getState().attachmentCapability, false);
  assert.equal(await store.getState().sendChatMessage("不支持附件", "queue", [imageDraft()]), false);
  assert.equal(store.getState().sendError, "当前电脑不支持附件发送");
  assert.equal(callsOf(deps, "uploadAttachment").length, 0);
  store.getState().dispose();
});

test("sendChatMessage: local maxCount and maxBytes reject before uploading", async () => {
  const { deps, store } = await setup({ attachmentLimits: { maxCount: 1, maxBytes: 5 } });
  const state = store.getState();
  assert.equal(state.attachmentCapability, true);
  assert.equal(state.attachmentLimits.maxCount, 1);
  assert.equal(state.attachmentLimits.maxBytes, 5);

  assert.equal(
    await store.getState().sendChatMessage("太多", "queue", [
      imageDraft({ localId: "u_limit00000001" }),
      imageDraft({ localId: "u_limit00000002" }),
    ]),
    false,
  );
  assert.match(store.getState().sendError ?? "", /最多还能添加 1 个附件/);

  assert.equal(
    await store.getState().sendChatMessage("太大", "queue", [fileDraft({ localId: "u_limit00000003", byteLength: 9 })]),
    false,
  );
  assert.match(store.getState().sendError ?? "", /文件超过大小上限/);
  assert.equal(callsOf(deps, "uploadAttachment").length, 0);
  assert.equal(callsOf(deps, "sendContent").length, 0);
  store.getState().dispose();
});

test("attachment surface reflects hello limits and is cleared on host switch", async () => {
  const hostA = makeFakeHost();
  const hostB = makeFakeHost({
    hostId: "h_ffffffffffffffffffffffffffffffff",
    hostName: "卧室 PC",
    bindingId: "b_ffeeddccbbaa99887766554433221100",
  });
  const deps = createFakeDeps({
    hosts: [hostA, hostB],
    sessions: [makeFakeSession({ sessionId: "s_1" })],
    attachmentLimits: { maxCount: 2, chunkBytes: 4096 },
    failSendContent: new Error("boom"),
  });
  deps.readAttachmentBytes = async (draft) => new Uint8Array(draft.byteLength).fill(7);
  const store = createAppStore(deps);
  await store.getState().init();
  await flush();
  await store.getState().openSession("s_1");
  await flush();

  assert.equal(store.getState().attachmentLimits.maxCount, 2);
  assert.equal(store.getState().attachmentLimits.chunkBytes, 4096);
  assert.equal(store.getState().attachmentCapability, true);
  await store.getState().sendChatMessage("y", "queue", [imageDraft({ localId: "u_switch0000002" })]);
  assert.ok(Object.keys(store.getState().attachmentUploads).length > 0);

  await store.getState().selectHost(hostB.hostId);
  await flush();
  assert.deepEqual(store.getState().attachmentUploads, {}, "host switch drops staged upload state");
  assert.equal(store.getState().attachmentCapability, true, "new ready host re-enables attachments");
  store.getState().dispose();
});
