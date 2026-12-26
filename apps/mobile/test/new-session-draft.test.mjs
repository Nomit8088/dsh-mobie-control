import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeNewSessionDraft, encodeNewSessionDraft, newSessionDraftKey, NewSessionDrafts,
} from "../src/chat/new-session-draft.ts";
import { createPlatformScope } from "../src/store/platform-scope.ts";

const target = {
  scope: createPlatformScope({
    accountId: `acc_${"a".repeat(22)}`,
    hostId: `h_${"b".repeat(32)}`,
    registrationId: `reg_${"c".repeat(22)}`,
    bindingId: `b_${"d".repeat(32)}`,
  }),
  loginSessionId: "login-session-1",
  workspaceId: "workspace-1",
  hostLabel: "主机",
  workspaceLabel: "工作区",
};
const image = {
  localId: "u_test_image", kind: "image", name: "截图.jpg", mediaType: "image/jpeg", byteLength: 125,
  uri: "file:///data/user/0/app/cache/ImageManipulator/picture.jpg", width: 20, height: 10,
};
const file = {
  localId: "u_test_file", kind: "file", name: "notes.txt", byteLength: 42,
  uri: "file:///data/user/0/app/cache/DocumentPicker/notes.txt",
};
const operationId = `bop_${"A".repeat(22)}`;
const draft = (text) => ({ text, attachments: [] });

function memoryStorage() {
  const values = new Map();
  return {
    async get(key) { return values.get(key) ?? null; },
    async set(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
    async keys(prefix = "") { return [...values.keys()].filter((key) => key.startsWith(prefix)); },
  };
}

test("the key is stable across reconnects and display label changes", async () => {
  const sameTarget = {
    ...target,
    scope: { ...target.scope, bootId: "boot-after", connectionGeneration: 4, taskGeneration: 6 },
    hostLabel: "renamed host", workspaceLabel: "renamed workspace",
  };
  const key = newSessionDraftKey(target);
  assert.equal(newSessionDraftKey(sameTarget), key);
  assert.match(key, /^dsh-mobile\.platform\.new-session-draft\.v1\.[A-Za-z0-9_-]{43}$/);
  assert.equal(key.includes(target.loginSessionId), false);

  const storage = memoryStorage();
  await new NewSessionDrafts(storage).save(target, draft("recover on reconnect"));
  assert.deepEqual(await new NewSessionDrafts(storage).load(sameTarget), draft("recover on reconnect"));
});

test("distinct account, login, host, registration, binding, and workspace targets isolate drafts", async () => {
  const alternatives = [
    { ...target, scope: { ...target.scope, accountId: `acc_${"e".repeat(22)}` } },
    { ...target, scope: { ...target.scope, hostId: `h_${"e".repeat(32)}` } },
    { ...target, scope: { ...target.scope, registrationId: `reg_${"e".repeat(22)}` } },
    { ...target, scope: { ...target.scope, bindingId: `b_${"e".repeat(32)}` } },
    { ...target, loginSessionId: "login-session-2" },
    { ...target, workspaceId: "workspace-2" },
    { ...target, workspaceId: null },
  ];
  const storage = memoryStorage();
  const first = new NewSessionDrafts(storage);
  await first.save(target, draft("original"));
  await Promise.all(alternatives.map((entry, index) => first.save(entry, draft(`target ${index}`))));
  assert.equal(new Set([target, ...alternatives].map(newSessionDraftKey)).size, 8);

  const reader = new NewSessionDrafts(storage);
  assert.deepEqual(await reader.load(target), draft("original"));
  for (const [index, entry] of alternatives.entries()) assert.deepEqual(await reader.load(entry), draft(`target ${index}`));
});

test("codec preserves local attachments, selected options, receipt, and all operation kinds", () => {
  const expected = {
    text: "  找找附件里的内容\n", attachments: [image, file],
    model: { provider: "codex", model: "gpt-6", reasoningEffort: "high" },
    preset: "coder", permission: "workspace-write", teamEnabled: true, skill: "review-code", sessionId: "session-created-on-host",
  };
  for (const kind of ["create", "send", "command"]) {
    const saved = { ...expected, pending: { kind, operationId } };
    const encoded = encodeNewSessionDraft({
      ...saved,
      attachments: [{ ...image, attachmentId: "server-image-id" }, { ...file, attachmentId: "server-file-id" }],
      model: { ...expected.model, label: "display only", reasoningEfforts: ["high"] },
    });
    assert.doesNotMatch(encoded, /attachmentId|server-(image|file)-id|display only/);
    assert.deepEqual(decodeNewSessionDraft(encoded), saved);
  }
  assert.deepEqual(decodeNewSessionDraft(encodeNewSessionDraft({ ...draft("off"), teamEnabled: false })), { ...draft("off"), teamEnabled: false });
  const beforeReceipt = { ...draft("starting"), pending: { kind: "create", operationId } };
  assert.deepEqual(decodeNewSessionDraft(encodeNewSessionDraft(beforeReceipt)), beforeReceipt);
});

test("codec rejects malformed fields, duplicate uploads, and unsupported persisted keys", () => {
  assert.equal(decodeNewSessionDraft(null), null);
  assert.equal(decodeNewSessionDraft("{"), null);
  const malformed = [
    [],
    { attachments: [] },
    { ...draft("x".repeat(4001)) },
    { ...draft("x"), attachments: [image, image] },
    { ...draft("x"), attachments: [{ ...file, localId: "bad" }] },
    { ...draft("x"), attachments: [{ ...file, uri: "https://example.test/notes.txt" }] },
    { ...draft("x"), attachments: [{ ...file, uri: "file://server/notes.txt" }] },
    { ...draft("x"), attachments: [{ ...file, uri: undefined }] },
    { ...draft("x"), attachments: [{ ...file, byteLength: 0 }] },
    { ...draft("x"), attachments: [{ ...image, width: 1.5 }] },
    { ...draft("x"), attachments: [{ ...image, mediaType: "image/svg+xml" }] },
    { ...draft("x"), model: { provider: " ", model: "model" } },
    { ...draft("x"), model: { provider: "one", model: "two", reasoningEffort: 2 } },
    { ...draft("x"), preset: "  coder  " },
    { ...draft("x"), preset: "coder\nline" },
    { ...draft("x"), permission: "custom" },
    { ...draft("x"), permission: "workspace write" },
    { ...draft("x"), teamEnabled: "true" },
    { ...draft("x"), teamEnabled: 1 },
    { ...draft("x"), teamEnabled: null },
    { ...draft("x"), skill: "../../skill" },
    { ...draft("x"), sessionId: "" },
    { ...draft("x"), pending: { kind: "model", operationId } },
    { ...draft("x"), pending: { kind: "send", operationId: "different-id" } },
  ];
  for (const value of malformed) {
    assert.equal(decodeNewSessionDraft(JSON.stringify(value)), null);
    assert.throws(() => encodeNewSessionDraft(value), TypeError);
  }
  assert.equal(decodeNewSessionDraft(JSON.stringify({ ...draft("x"), extra: true })), null);
  assert.equal(decodeNewSessionDraft(JSON.stringify({ text: "x", attachments: [{ ...file, attachmentId: "server-id" }] })), null);
});

test("save and clear serialize across targets and expose the latest edit before persistence", async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const storage = memoryStorage();
  const otherTarget = { ...target, workspaceId: null };
  const calls = [];
  const drafts = new NewSessionDrafts({
    ...storage,
    async set(key, value) {
      const { text } = decodeNewSessionDraft(value);
      calls.push([key, text]);
      if (text === "first") {
        started.resolve();
        await release.promise;
      }
      await storage.set(key, value);
    },
    async delete(key) {
      calls.push([key, "clear"]);
      await storage.delete(key);
    },
  });
  const first = drafts.save(target, draft("first"));
  await started.promise;
  const other = drafts.save(otherTarget, draft("other workspace"));
  const clear = drafts.clear(target);
  assert.equal(await drafts.load(target), null);
  const input = draft("last");
  const last = drafts.save(target, input);
  input.text = "mutated after save";
  assert.deepEqual(await drafts.load(target), draft("last"));
  const key = newSessionDraftKey(target);
  assert.deepEqual(calls, [[key, "first"]]);
  release.resolve();
  await Promise.all([first, other, clear, last]);
  assert.deepEqual(calls, [[key, "first"], [newSessionDraftKey(otherTarget), "other workspace"], [key, "clear"], [key, "last"]]);
  assert.deepEqual(await new NewSessionDrafts(storage).load(target), draft("last"));
});

test("rapid edits are visible immediately and are subsumed by the next durable operation record", async () => {
  const calls = [];
  const drafts = new NewSessionDrafts({ async set(_key, value) { calls.push(decodeNewSessionDraft(value)); } });
  const first = drafts.save(target, draft("一"), 250);
  const last = drafts.save(target, draft("二"), 250);
  assert.deepEqual(await drafts.load(target), draft("二"));
  assert.deepEqual(calls, []);
  const beforeCreate = { ...draft("二"), pending: { kind: "create", operationId } };
  await drafts.save(target, beforeCreate);
  await Promise.all([first, last]);
  assert.deepEqual(calls, [beforeCreate]);
});

test("failed writes and deletes retain their latest local result and the queue recovers", async () => {
  const storage = memoryStorage();
  await new NewSessionDrafts(storage).save(target, draft("old disk copy"));
  const drafts = new NewSessionDrafts({
    ...storage,
    async set(key, value) {
      if (decodeNewSessionDraft(value).text === "offline edit") throw new Error("write failed");
      await storage.set(key, value);
    },
    async delete() { throw new Error("delete failed"); },
  });
  await assert.rejects(drafts.save(target, draft("offline edit")), /write failed/);
  assert.deepEqual(await drafts.load(target), draft("offline edit"));
  await assert.rejects(drafts.clear(target), /delete failed/);
  assert.equal(await drafts.load(target), null);
  await drafts.save(target, draft("saved after recovery"));
  assert.deepEqual(await new NewSessionDrafts(storage).load(target), draft("saved after recovery"));
});

test("a pending disk read cannot replace a newer local clear", async () => {
  const read = Promise.withResolvers();
  const drafts = new NewSessionDrafts({ ...memoryStorage(), get: () => read.promise });
  const reading = drafts.load(target);
  await drafts.clear(target);
  read.resolve(encodeNewSessionDraft(draft("stale disk copy")));
  assert.equal(await reading, null);
});

test("a failed disk read reports the error unless a concurrent edit supplies the draft", async () => {
  const read = Promise.withResolvers();
  const drafts = new NewSessionDrafts({ ...memoryStorage(), get: () => read.promise });
  const reading = drafts.load(target);
  const otherTarget = { ...target, workspaceId: null };
  const otherReading = assert.rejects(drafts.load(otherTarget), /read failed/);
  await drafts.save(target, draft("edit during disk failure"));
  read.reject(new Error("read failed"));
  assert.deepEqual(await reading, draft("edit during disk failure"));
  await otherReading;
});

test("when no storage is provided, load, save, and clear work in memory", async () => {
  const drafts = new NewSessionDrafts();
  assert.equal(await drafts.load(target), null);
  await drafts.save(target, draft("offline"));
  assert.deepEqual(await drafts.load(target), draft("offline"));
  await drafts.clear(target);
  assert.equal(await drafts.load(target), null);
});
