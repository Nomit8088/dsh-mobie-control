import assert from "node:assert/strict";
import test from "node:test";
import { CAP_ATTACHMENT } from "@dsh-mobile/protocol";
import { connectShared, fixture, HISTORY, ok } from "./platform-business-harness.mjs";

const caps = ["workspace/list", "session/create", "session/list", "session/history", "session/send", "skill/list",
  "control/catalog", "session/settings/get", "session/settings/update", "command/list", "command/execute", CAP_ATTACHMENT];
const selected = { provider: "provider", model: "test-model", reasoningEffort: "high" };
const settings = (sessionId, model) => ({ sessionId, blank: true, running: false, ...(model && { model }) });
const image = { localId: "u_image01", kind: "image", name: "pic.jpg", mediaType: "image/jpeg", byteLength: 2, uri: "file:///cache/pic.jpg" };
const file = { localId: "u_file001", kind: "file", name: "memo.txt", byteLength: 2, uri: "file:///cache/memo.txt" };
const empty = { text: "", attachments: [] };
const failure = code => ({ ok: false, error: { code } });

function dataStore() {
  const data = new Map();
  return { get: async key => data.get(key) ?? null, set: async (key, value) => { data.set(key, value); }, delete: async key => { data.delete(key); } };
}

async function opened(t, { identity = fixture({ shared: true }), database = dataStore(), rpc, accountOptions } = {}) {
  const result = await connectShared(t, identity, { settings: database, accountOptions, rpc: request => {
    const custom = rpc?.(request);
    if (custom !== undefined) return custom;
    switch (request.method) {
      case "host/info": return ok({ caps });
      case "workspace/list": return ok({ items: [{ workspaceId: "w", title: "Project", sessionCount: 0 }] });
      case "session/list": return ok({ items: [] });
      case "session/history": return ok(HISTORY);
      case "session/create": return ok({ sessionId: "new" });
      default: throw new Error(request.method);
    }
  } });
  result.store.selectWorkspace("w");
  const target = result.store.newSessionTarget();
  assert.ok(target);
  const save = draft => result.store.saveNewSessionDraft(target, draft);
  return { ...result, identity, database, target, save, read: () => result.store.loadNewSessionDraft(target),
    options: { save, accepted: () => save(null), readAttachment: async () => Uint8Array.of(1, 2) } };
}

test("new-session draft remains writable after disconnect and opens on the same binding and workspace", async (t) => {
  const first = await opened(t);
  await first.save({ text: "连接中输入", attachments: [image], skill: "review-code", model: selected });
  first.store.disconnect();
  const offline = { ...(await first.read()), text: "连接中输入，断线后继续写" };
  await first.save(offline);
  const second = await opened(t, first);
  assert.deepEqual(await second.read(), offline);
  second.store.selectWorkspace(null);
  assert.equal(await second.store.loadNewSessionDraft(second.store.newSessionTarget()), null);
  assert.equal(second.store.canAccessNewSessionDraft({ ...second.target, loginSessionId: "another-login" }), false);
  second.store.noteDraftHostDenied(second.target.scope.hostId);
  await assert.rejects(second.read(), { code: "permission/denied" });
});

test("first send applies model, skill, and attachment before refreshing the formerly blank session", async (t) => {
  const calls = [];
  let accepted = false;
  const draft = { text: "请看附件", skill: "review-code", attachments: [image], model: selected };
  const result = await opened(t, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "session/list": return ok({ items: accepted ? [{ sessionId: "new", workspaceId: "w" }] : [] });
      case "control/catalog": return ok({ models: [{ ...selected, id: "test", label: "Test", reasoningEfforts: ["high"] }], presets: [], permissions: [],
        canSelectModel: true, canSelectPreset: false, canSelectPermission: false, canManageWorkspaces: false });
      case "skill/list": return ok({ skills: [{ name: "review-code", description: "Review code" }] });
      case "session/settings/get": return ok(settings(args.sessionId));
      case "session/settings/update": return ok(settings(args.sessionId, args.model));
      case "attachment/begin": return ok({ received: 0, nextIndex: 0, chunkBytes: 10 });
      case "attachment/chunk": return ok({ nextIndex: 1 });
      case "attachment/commit": return ok({ attachmentId: "image-1", kind: "image", name: "pic.jpg", byteLength: 2, expiresAt: 100 });
      case "session/send": accepted = true; return ok({ accepted: true });
    }
  } });
  assert.equal((await result.store.loadNewSessionModels(result.target)).models[0].label, "Test");
  await result.save(draft);
  assert.equal(await result.store.sendNewSessionDraft(result.target, draft, result.options), "opened");
  assert.equal(await result.read(), null);
  const first = calls.findIndex(x => x.method === "session/create");
  assert.deepEqual(calls.slice(first).map(x => x.method), ["session/create", "skill/list", "session/settings/get", "session/settings/update",
    "attachment/begin", "attachment/chunk", "attachment/commit", "session/send", "session/list", "workspace/list", "session/history"]);
  assert.equal(calls[first].args.workspaceId, "w");
  assert.deepEqual(calls.find(x => x.method === "session/settings/update").args.model, selected);
  assert.deepEqual(calls.find(x => x.method === "skill/list").args, { sessionId: "new" });
  assert.deepEqual(calls.find(x => x.method === "session/send").args.content, [
    { type: "text", text: "/review-code\n请看附件" }, { type: "image", attachmentId: "image-1" },
  ]);
});

test("failed second upload retains the created session and reuses the first attachment commit", async (t) => {
  const calls = [];
  let failFile = true;
  let imageCommitted = false;
  const result = await opened(t, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "attachment/begin":
        if (args.uploadId === file.localId && failFile) return failure("authority/unavailable");
        if (args.uploadId === image.localId && imageCommitted) return failure("attachment/conflict");
        return ok({ received: 0, nextIndex: 0, chunkBytes: 10 });
      case "attachment/chunk": return ok({ nextIndex: 1 });
      case "attachment/commit": {
        const isImage = args.uploadId === image.localId;
        if (isImage) imageCommitted = true;
        return ok({ attachmentId: args.uploadId + "-receipt", kind: isImage ? "image" : "file", name: "ready", byteLength: 2, expiresAt: 100 });
      }
      case "session/send": return ok({ accepted: true });
    }
  } });
  const draft = { ...empty, attachments: [image, file] };
  await assert.rejects(result.store.sendNewSessionDraft(result.target, draft, result.options), { code: "authority/unavailable" });
  const resumed = await result.read();
  assert.equal(resumed.sessionId, "new");
  assert.deepEqual(resumed.attachments, [image, file]);
  assert.equal(resumed.pending, undefined);
  failFile = false;
  assert.equal(await result.store.sendNewSessionDraft(result.target, resumed, result.options), "sent");
  assert.equal(calls.filter(x => x.method === "session/create").length, 1);
  assert.equal(calls.filter(x => x.method === "attachment/chunk" && x.args.uploadId === image.localId).length, 1);
  assert.equal(calls.filter(x => x.method === "session/send").length, 1);
  assert.equal(await result.read(), null);
});

test("shared first send consults the original operation after a lost acknowledgement and does not resend", async (t) => {
  const calls = [];
  let original;
  const rpc = ({ method, args }) => {
    calls.push({ method, args });
    if (method === "session/send") {
      original = args.operationId;
      return failure("operation/unknown");
    }
    if (method === "session/operation/get") return ok({ operationId: args.operationId, status: "committed", sessionId: "new" });
  };
  const first = await opened(t, { rpc });
  const draft = { ...empty, text: "first" };
  await assert.rejects(first.store.sendNewSessionDraft(first.target, draft, first.options), { code: "operation/unknown" });
  first.store.disconnect();
  const second = await opened(t, { identity: first.identity, database: first.database, rpc });
  const resumed = await second.read();
  assert.deepEqual(resumed.pending, { kind: "send", operationId: original });
  await assert.rejects(second.store.sendNewSessionDraft(second.target, resumed, second.options), { code: "operation/unknown" });
  assert.equal(await second.store.checkNewSessionOperation(second.target, resumed, second.save, second.options.accepted), "sent");
  assert.equal(await second.read(), null);
  assert.deepEqual(calls.find(x => x.method === "session/operation/get").args, { operationId: original });
  assert.equal(calls.filter(x => x.method === "session/send").length, 1);
});

test("a new-session command is confirmed explicitly and preserves unsent text", async (t) => {
  const calls = [];
  const result = await opened(t, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    if (method === "command/list") return ok({ commands: [{ name: "context", description: "Show context" }] });
    if (method === "command/execute") return ok({ kind: "success", text: "Command result" });
  } });
  const draft = { ...empty, text: "正文还没发" };
  await assert.rejects(result.store.listNewSessionSkills(result.target), { code: "permission/denied" });
  const prepared = await result.store.prepareNewSession(result.target, draft, result.save);
  assert.deepEqual(await result.store.listNewSessionCommands(result.target, prepared.sessionId), [{ name: "context", description: "Show context" }]);
  assert.equal(calls.some(x => x.method === "command/execute"), false);
  await assert.rejects(result.store.executeNewSessionCommand(result.target, prepared, "missing", undefined, result.save), { code: "permission/denied" });
  assert.deepEqual(await result.store.executeNewSessionCommand(result.target, prepared, "context", " sample ", result.save),
    { kind: "success", text: "Command result" });
  assert.deepEqual(await result.read(), { ...draft, sessionId: "new" });
  assert.equal(calls.filter(x => x.method === "session/create").length, 1);
  assert.equal(calls.find(x => x.method === "command/execute").args.args, "sample");
  assert.equal(calls.some(x => x.method === "session/send"), false);
});

test("first send passes agentPreset on session/create and applies permission via session/settings/update", async (t) => {
  const calls = [];
  let createdPreset;
  const result = await opened(t, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "session/list": return ok({ items: [] });
      case "session/create":
        createdPreset = args.agentPreset;
        return ok({ sessionId: "new" });
      case "session/settings/get":
        return ok({ sessionId: args.sessionId, blank: true, running: false, preset: createdPreset, permission: "read-only" });
      case "session/settings/update":
        return ok({ sessionId: args.sessionId, blank: true, running: false, preset: createdPreset, permission: args.permission });
      case "session/send":
        return ok({ accepted: true });
    }
  } });
  const draft = { text: "使用权限与预设", attachments: [], preset: "reviewer", permission: "workspace-write" };
  await result.save(draft);
  assert.equal(await result.store.sendNewSessionDraft(result.target, draft, result.options), "sent");
  const createCall = calls.find(x => x.method === "session/create");
  assert.equal(createCall.args.agentPreset, "reviewer");
  const updateCall = calls.find(x => x.method === "session/settings/update");
  assert.deepEqual(updateCall.args.permission, "workspace-write");
  assert.equal("preset" in updateCall.args, false);
});
