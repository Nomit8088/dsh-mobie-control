import assert from "node:assert/strict";
import test from "node:test";
import { draftKey, encodeDraft } from "../src/chat/draft.ts";
import { platformScopeKey } from "../src/store/platform-scope.ts";
import { connectShared, fixture, HISTORY, ok } from "./platform-business-harness.mjs";

function memoryStore({ beforeDelete } = {}) {
  const values = new Map();
  return {
    async get(key) { return values.get(key) ?? null; },
    async set(key, value) { values.set(key, value); },
    async delete(key) { await beforeDelete?.(key); values.delete(key); },
    async keys(prefix = "") { return [...values.keys()].filter(key => key.startsWith(prefix)); },
  };
}

function rpc({ method }) {
  switch (method) {
    case "host/info": return ok({ caps: ["session/list", "session/history", "session/send"] });
    case "session/list": return ok({ items: [{ sessionId: "S" }] });
    case "session/history": return ok(HISTORY);
    default: throw new Error(method);
  }
}

async function openChat(t, subject, settings, options = {}) {
  const context = await connectShared(t, subject, { settings, rpc, ...options });
  await context.store.openHistory("S");
  return context;
}

function keyFor(store) {
  return draftKey(platformScopeKey(store.getSnapshot().active), "S");
}

test("the latest keystroke and selected skill survive a dropped socket before the debounce", async (t) => {
  const subject = fixture({ shared: true });
  const settings = memoryStore();
  const first = await openChat(t, subject, settings);
  const owner = first.store.getSnapshot().active;
  const key = keyFor(first.store);
  await settings.set(key, encodeDraft({ text: "legacy", attachments: [{ attachmentId: "old-photo", kind: "image" }] }));
  assert.equal((await first.store.loadDraft())?.text, "legacy");
  const earlier = first.store.saveDraft("S", "evening", [], owner, undefined, 60_000);
  const latest = first.store.saveDraft("S", "evening walk", [
    { localId: "picked", kind: "image", byteLength: 12, name: "photo.png", attachmentId: "photo" },
    { localId: "unfinished", kind: "file", byteLength: 4, name: "document", uri: "file:///unfinished" },
  ], owner, "review-code", 60_000);
  first.store.disconnect();
  const second = await openChat(t, subject, settings);
  assert.notEqual(second.store.getSnapshot().active, owner);
  assert.deepEqual(await second.store.loadDraft(), {
    text: "evening walk", skill: "review-code", attachments: [{ attachmentId: "photo", kind: "image", name: "photo.png" }],
  });
  await Promise.all([earlier, latest]);
  assert.deepEqual(await settings.keys("platform-draft/"), [key]);
  await first.store.saveDraft("S", "late edit", [], owner);
  assert.equal((await second.store.loadDraft())?.text, "evening walk");
});

test("changing the account, host, binding, or login cannot read a scoped draft", async (t) => {
  const subject = fixture({ shared: true });
  const settings = memoryStore();
  const first = await openChat(t, subject, settings);
  await first.store.saveDraft("S", "this login only");
  first.store.disconnect();
  const otherAccount = await openChat(t, fixture({ shared: true }), settings);
  assert.equal(await otherAccount.store.loadDraft(), null);
  otherAccount.store.disconnect();
  const otherHost = await openChat(t, fixture({ shared: true, identity: subject.identity, hostId: `h_${"3".repeat(32)}` }), settings);
  assert.equal(await otherHost.store.loadDraft(), null);
  otherHost.store.disconnect();
  const reRegistered = fixture({ shared: true, identity: { ...subject.identity, registrationId: otherAccount.account.getScope().registrationId } });
  assert.notEqual(reRegistered.bindingId, subject.bindingId);
  const differentBinding = await openChat(t, reRegistered, settings);
  assert.equal(await differentBinding.store.loadDraft(), null);
  differentBinding.store.disconnect();
  const laterLogin = fixture({ shared: true, identity: { ...subject.identity, loginSessionId: otherAccount.account.getSession().loginSessionId } });
  assert.equal(laterLogin.bindingId, subject.bindingId);
  const second = await openChat(t, laterLogin, settings);
  assert.equal(await second.store.loadDraft(), null);
});

test("session access revocation fences staged saves and clears the old draft before regrant", async (t) => {
  const subject = fixture({ shared: true });
  const settings = memoryStore();
  const first = await openChat(t, subject, settings);
  const owner = first.store.getSnapshot().active;
  const key = keyFor(first.store);
  await first.store.saveDraft("S", "already persisted");
  const staged = first.store.saveDraft("S", "just before revocation", [], owner, undefined, 60_000);
  first.transport.sockets[0].push({ t: "session/access/revoked", sessionId: "S" });
  assert.equal(first.store.getSnapshot().sessionId, null);
  await staged;
  first.store.disconnect();
  const second = await openChat(t, subject, settings);
  assert.equal(await second.store.loadDraft(), null);
  assert.equal(await settings.get(key), null);
});

test("a send with no acknowledgement preserves its staged draft on reconnect", async (t) => {
  const subject = fixture({ shared: true });
  const settings = memoryStore();
  const received = Promise.withResolvers();
  const response = Promise.withResolvers();
  const first = await openChat(t, subject, settings, { rpc: frame => {
    if (frame.method !== "session/send") return rpc(frame);
    received.resolve();
    return response.promise;
  } });
  const owner = first.store.getSnapshot().active;
  const staged = first.store.saveDraft("S", "waiting for an answer", [], owner, undefined, 60_000);
  const unconfirmed = assert.rejects(first.store.sendMessage("waiting for an answer"), { code: "authority/unavailable" });
  await received.promise;
  first.store.disconnect();
  response.resolve(ok({ accepted: true }));
  await Promise.all([staged, unconfirmed]);
  const second = await openChat(t, subject, settings);
  assert.equal((await second.store.loadDraft())?.text, "waiting for an answer");
});

test("an acknowledged send clears only the preceding draft while the connection reopens", async (t) => {
  const subject = fixture({ shared: true });
  const received = Promise.withResolvers();
  const removing = Promise.withResolvers();
  const remove = Promise.withResolvers();
  const settings = memoryStore({ beforeDelete: async () => { removing.resolve(); await remove.promise; } });
  const first = await openChat(t, subject, settings, { rpc: frame => {
    if (frame.method !== "session/send") return rpc(frame);
    received.resolve(frame.id);
    return ok({ accepted: true });
  } });
  await first.store.saveDraft("S", "to be sent");
  const sent = first.store.sendMessage("to be sent");
  // Attach the rejection handler before closing the socket. Only a stale UI
  // completion is rejected, because the host response was already received.
  const stale = assert.rejects(sent, { code: "authority/unavailable" });
  const requestId = await received.promise;
  first.transport.sockets[0].push({ t: "res", id: requestId, ok: true, value: { accepted: true } });
  first.store.disconnect();
  await removing.promise;
  const second = await openChat(t, subject, settings);
  const restored = second.store.loadDraft();
  const newer = second.store.saveDraft("S", "next prompt");
  remove.resolve();
  await stale;
  assert.equal(await restored, null);
  await newer;
  assert.equal((await second.store.loadDraft())?.text, "next prompt");
});
