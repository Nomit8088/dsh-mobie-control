import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { platformBindingIdFromDigest, platformBindingIdInput } from "@dsh-mobile/protocol";
import { PLATFORM_RECENT_STORAGE_KEY, PlatformRecentSessions } from "../src/store/platform-recent.ts";

const NOW = 1_760_000_000_000;
const OWNER = {
  platformOrigin: "https://gateway.fixture.example.com", platformId: "fixture",
  accountId: `acc_${"A".repeat(22)}`, loginSessionId: `ls_${"L".repeat(22)}`,
  deviceId: `d_${"b".repeat(32)}`, deviceKeyFingerprint: "c".repeat(64),
};
const REGISTRATION = { registrationId: `reg_${"R".repeat(22)}`, epoch: 3 };
const HOST_ID = `h_${"d".repeat(32)}`;

function scope(hostId = HOST_ID, registrationId = REGISTRATION.registrationId) {
  const subject = { ...OWNER, hostId, registrationId };
  const bindingId = platformBindingIdFromDigest(createHash("sha256").update(platformBindingIdInput(subject)).digest("hex"));
  return { schemaVersion: 1, accountId: OWNER.accountId, hostId, registrationId, bindingId };
}

function memory(initial = null) {
  let raw = initial;
  return {
    snapshot: () => raw,
    async get() { return raw; },
    async set(key, value) {
      assert.equal(key, PLATFORM_RECENT_STORAGE_KEY);
      assert.ok(Buffer.byteLength(value, "utf8") <= 512 * 1024);
      raw = value;
    },
    async delete() { raw = null; },
  };
}

function legacyHost(binding = scope()) {
  return JSON.stringify({ version: 1, owner: JSON.stringify([OWNER.platformOrigin, OWNER.platformId, OWNER.accountId,
    OWNER.deviceId, OWNER.deviceKeyFingerprint, OWNER.loginSessionId]), preferredHostId: HOST_ID,
    hosts: [{ scope: binding, registrationEpoch: REGISTRATION.epoch, displayName: "mac mini",
      sessions: [{ sessionId: "S", openedAt: NOW, title: "Cached title" }] }] });
}

function event(seq, type, data) {
  return { type: "event", event: { type, seq, time: NOW + seq, data } };
}

test("ephemeral reading and editing stay in memory and expire with access, registration and login", async () => {
  const storage = memory();
  const cache = new PlatformRecentSessions(storage, () => NOW);
  await cache.init(OWNER);
  const binding = scope();
  const get = () => cache.readerFor(HOST_ID, "S", binding.bindingId);
  const open = epoch => {
    cache.confirmRegistration({ ...REGISTRATION, epoch });
    cache.recordConnection(binding, "电脑", true);
    cache.reconcileLists(binding, [{ sessionId: "S" }], []);
  };
  open(REGISTRATION.epoch);
  const reader = get();
  reader.offset = 200;
  reader.draft = { saved: "", text: "ephemeral-value" };
  cache.recordOpened(binding, { sessionId: "S" });
  await setImmediate();
  assert.doesNotMatch(storage.snapshot(), /ephemeral-value/);
  assert.equal(get(), reader);
  assert.equal(cache.readerFor(HOST_ID, "S", "wrong-binding"), undefined);
  cache.forgetSession(binding, "S");
  assert.equal(get(), undefined);
  open(REGISTRATION.epoch);
  assert.deepEqual(get(), { offset: 0 });
  get().offset = 300;
  open(REGISTRATION.epoch + 1);
  assert.deepEqual(get(), { offset: 0 });
  cache.setSession({ ...OWNER, loginSessionId: `ls_${"M".repeat(22)}` });
  assert.equal(get(), undefined);
});

async function openCache(storage = memory()) {
  const cache = new PlatformRecentSessions(storage, () => NOW);
  await cache.init(OWNER);
  cache.confirmRegistration(REGISTRATION);
  return cache;
}

test("离线目录只显示实际同步时间，重连和仅更新工作区不推进时间，换绑定不能复用", async () => {
  const storage = memory();
  let now = NOW;
  const cache = new PlatformRecentSessions(storage, () => now);
  await cache.init(OWNER);
  cache.confirmRegistration(REGISTRATION);
  const binding = scope();
  cache.recordConnection(binding, "Mac", true);
  assert.equal(cache.getSnapshot().hosts[0].listSyncedAt, undefined);
  cache.reconcileLists(binding, [], []);
  now += 60000;
  cache.recordConnection(binding, "Mac mini", true);
  cache.reconcileLists(binding, null, []);
  await setImmediate();
  const restored = await openCache(storage);
  assert.equal(restored.getSnapshot().hosts[0].listSyncedAt, NOW);
  restored.confirmRegistration({ ...REGISTRATION, epoch: REGISTRATION.epoch + 1 });
  restored.recordConnection(binding, "Mac", true);
  assert.equal(restored.getSnapshot().hosts[0].listSyncedAt, undefined);
});

test("a sixth reader evicts the least recently used position and edit, not the last one revisited", async () => {
  const cache = await openCache();
  const binding = scope();
  cache.recordConnection(binding, "Computer", true);
  cache.reconcileLists(binding, ["A", "B", "C", "D", "E", "F"].map(sessionId => ({ sessionId })), []);
  const reader = id => cache.readerFor(HOST_ID, id, binding.bindingId);
  for (const id of ["A", "B", "C", "D", "E"]) {
    reader(id).offset = 400;
    reader(id).draft = { saved: "", text: id, limit: 4000, rich: false };
  }
  const first = reader("A");
  reader("F");
  assert.deepEqual(reader("B"), { offset: 0 });
  assert.equal(reader("A"), first);
  assert.equal(first.draft.text, "A");
});

test("migrates v1 without inventing cached lists or history and clears rehydration mismatches", async () => {
  const storage = memory(legacyHost());
  const cache = new PlatformRecentSessions(storage);
  await cache.init(OWNER);
  const [host] = cache.getSnapshot().hosts;
  assert.deepEqual(host.sessions, [{ sessionId: "S", openedAt: NOW, title: "Cached title" }]);
  assert.equal(host.sessionList, null);
  assert.equal(host.workspaces, null);
  assert.equal(cache.getHistory(HOST_ID, "S"), null);
  assert.deepEqual(cache.getCachedScope(HOST_ID), scope());
  assert.equal(JSON.parse(storage.snapshot()).version, 2);
  assert.equal(cache.isCacheTarget(HOST_ID, "S", scope().bindingId), true);
  assert.equal(cache.isCacheTarget(HOST_ID, "S", `b_${"f".repeat(32)}`), false);

  const wrongLogin = new PlatformRecentSessions(storage);
  await wrongLogin.init({ ...OWNER, loginSessionId: "different" });
  assert.deepEqual(wrongLogin.getSnapshot().hosts, []);
  assert.equal(storage.snapshot(), null);

  const wrongBinding = memory(legacyHost({ ...scope(), bindingId: `b_${"f".repeat(32)}` }));
  const other = new PlatformRecentSessions(wrongBinding);
  await other.init(OWNER);
  assert.deepEqual(other.getSnapshot().hosts, []);
  assert.equal(wrongBinding.snapshot(), null);
});

test("only retains the bounded read-only conversation projection and clears it on a registration change", async () => {
  const storage = memory();
  const cache = await openCache(storage);
  const binding = scope();
  const other = scope(`h_${"e".repeat(32)}`);
  const session = { sessionId: "S", title: "Title", workspaceId: "W", updatedAt: NOW, pinned: true, running: true, credential: "session-credential" };
  const workspace = { workspaceId: "W", title: "Workspace", sessionCount: 1, path: "/private/workspace" };
  const page = {
    hasMore: false,
    records: [
      event(1, "user/message", { message: { source: { kind: "runtime-context" }, content: "injected-runtime" } }),
      event(2, "user/message", { message: { source: { kind: "user" }, content: [
        { type: "text", text: "hello" }, { type: "image", attachment: { data: "attachment-bytes" } },
      ] } }),
      event(3, "tool/call", { callId: "tool-id", name: "bash", args: { secret: "tool-secret" } }),
      event(4, "assistant/message", { message: { content: [
        { type: "thinking", text: "private-reasoning" }, { type: "text", text: "world" },
      ] } }),
    ],
  };
  for (const host of [binding, other]) {
    cache.recordConnection(host, "Computer", true);
    cache.reconcileLists(host, [session], [workspace]);
    cache.recordOpened(host, session);
    cache.recordHistory(host, "S", page);
  }
  await setImmediate();
  for (const excluded of ["session-credential", "running", "/private/workspace", "injected-runtime", "attachment-bytes",
    "tool-secret", "private-reasoning"]) assert.ok(!storage.snapshot().includes(excluded), excluded);

  const restored = await openCache(storage);
  assert.deepEqual(restored.getHistory(HOST_ID, "S", binding.bindingId), {
    savedAt: NOW, partial: false, messages: [
      { role: "user", text: "hello", time: NOW + 2 }, { role: "assistant", text: "world", time: NOW + 4 },
    ],
  });
  assert.equal(restored.getHistory(HOST_ID, "S", other.bindingId), null);
  assert.deepEqual(restored.getSnapshot().hosts.find(host => host.hostId === HOST_ID).sessionList,
    [{ sessionId: "S", title: "Title", workspaceId: "W", updatedAt: NOW, pinned: true }]);
  restored.reconcileLists(binding, [{ ...session, pinned: false }], [workspace]);
  const unpinned = restored.getSnapshot().hosts.find(host => host.hostId === HOST_ID);
  assert.equal(unpinned.sessionList[0].pinned, undefined);
  assert.equal(unpinned.sessions[0].pinned, undefined);
  restored.reconcileLists(binding, [], [workspace]);
  assert.equal(restored.isCacheTarget(HOST_ID, "S"), false);
  assert.notEqual(restored.getHistory(other.hostId, "S"), null);

  restored.confirmRegistration({ ...REGISTRATION, epoch: 4 });
  assert.equal(restored.getCachedScope(other.hostId), null);
  assert.equal(restored.getHistory(other.hostId, "S"), null);
  await setImmediate();
  assert.equal(storage.snapshot(), null);
});

test("remembers each computer's workspace across cold starts and refreshes", async () => {
  const storage = memory();
  const cache = await openCache(storage);
  const first = scope();
  const second = scope(`h_${"e".repeat(32)}`);
  const registry = ["W1", "W2"].map(workspaceId => ({ workspaceId, title: workspaceId, sessionCount: 0 }));
  for (const host of [first, second]) {
    cache.recordConnection(host, "Computer", true);
    cache.reconcileLists(host, [], registry);
  }
  cache.setPreferredWorkspace(first, "W1");
  cache.setPreferredWorkspace(second, "W2");
  await setImmediate();

  const restored = new PlatformRecentSessions(storage);
  await restored.init(OWNER);
  const preference = hostId => restored.getSnapshot().hosts.find(host => host.hostId === hostId)?.preferredWorkspaceId;
  assert.equal(preference(first.hostId), "W1");
  assert.equal(preference(second.hostId), "W2");
  restored.setPreferredWorkspace(first, null);
  assert.equal(preference(first.hostId), undefined);
  restored.setPreferredWorkspace({ ...second, bindingId: first.bindingId }, "W1");
  restored.confirmRegistration(REGISTRATION);
  restored.recordConnection(second, "Renamed", true);
  restored.reconcileLists(second, [], registry);
  assert.equal(preference(second.hostId), "W2");
  restored.reconcileLists(second, [], registry.slice(0, 1));
  assert.equal(preference(second.hostId), undefined);
});

test("CET-084 recent workspace selections survive restart only under the same grant and live registry", async () => {
  const storage = memory();
  let now = NOW;
  const cache = new PlatformRecentSessions(storage, () => ++now);
  await cache.init(OWNER);
  cache.confirmRegistration(REGISTRATION);
  const first = scope(), second = scope(`h_${"e".repeat(32)}`);
  const registry = Array.from({ length: 13 }, (_, i) => ({ workspaceId: `w${i}`, title: "同名", sessionCount: i }));
  for (const host of [first, second]) {
    cache.recordConnection(host, "电脑", true);
    cache.reconcileLists(host, [], registry);
  }
  for (const row of registry) cache.setPreferredWorkspace(first, row.workspaceId);
  cache.setPreferredWorkspace(second, "w1");
  const secondSelection = now;
  cache.setPreferredWorkspace(first, "w1");
  const firstSelection = now;
  cache.setPreferredWorkspace(first, "w2", false);
  cache.setPreferredWorkspace(first, null);
  cache.setPreferredWorkspace({ ...second, bindingId: first.bindingId }, "w2");
  cache.recordConnection(first, "改名", true);
  await setImmediate();
  const restored = await openCache(storage);
  const recent = scope => restored.getSnapshot().hosts.find(item => item.hostId === scope.hostId)?.recentWorkspaces;
  assert.equal(recent(first).length, 12);
  assert.equal(new Set(recent(first).map(row => row.workspaceId)).size, 12);
  assert.ok(firstSelection > secondSelection);
  assert.deepEqual(recent(first)[0], { workspaceId: "w1", selectedAt: firstSelection });
  assert.deepEqual(recent(second), [{ workspaceId: "w1", selectedAt: secondSelection }]);
  restored.reconcileLists(first, [], registry.slice(2));
  assert.equal(recent(first).length, 11);
  assert.equal(recent(second).length, 1);
  restored.confirmRegistration({ ...REGISTRATION, epoch: 4 });
  assert.equal(recent(second), undefined);
});

test("bounds multibyte lists, recent windows and encrypted record size across computers", async () => {
  const storage = memory();
  const cache = await openCache(storage);
  const rows = Array.from({ length: 120 }, (_, i) => ({ sessionId: `S${i}`, title: "测试".repeat(300) }));
  const registry = Array.from({ length: 120 }, (_, i) => ({ workspaceId: `W${i}`, title: "工作区".repeat(300), sessionCount: 1 }));
  const page = { hasMore: false, records: Array.from({ length: 65 }, (_, i) => event(i, "assistant/message", { content: `${i}-${"🧩".repeat(14000)}` })) };
  for (let i = 1; i <= 7; i++) {
    const binding = scope(`h_${i.toString().repeat(32)}`);
    cache.recordConnection(binding, "Computer", true);
    cache.reconcileLists(binding, rows, registry);
    for (const row of rows.slice(0, 6)) cache.recordHistory(binding, row.sessionId, page);
  }
  await setImmediate();
  const raw = storage.snapshot();
  assert.ok(Buffer.byteLength(raw, "utf8") <= 512 * 1024);
  const latestHost = cache.getSnapshot().hosts[0];
  assert.equal(latestHost.hostId, `h_${"7".repeat(32)}`);
  assert.equal(cache.getSnapshot().hosts.length, 6);
  assert.equal(latestHost.listPartial, true);
  assert.ok(latestHost.sessionList.length < rows.length);
  assert.ok(latestHost.workspaces.length < registry.length);
  const history = cache.getHistory(latestHost.hostId, "S5");
  assert.ok(history.partial);
  assert.ok(history.messages.length > 0 && history.messages.length <= 60);
  const last = history.messages.at(-1);
  assert.match(last.text, /^64-/);
  assert.ok(last.text.length <= 32 * 1024);
  assert.equal(last.truncated, true);
  assert.equal(last.truncatedBy, "cache");
  assert.ok(Buffer.byteLength(JSON.stringify(last.text), "utf8") <= 48 * 1024);
  assert.doesNotMatch(last.text, /[\uD800-\uDBFF]$/);

  const restored = await openCache(storage);
  assert.deepEqual(restored.getSnapshot(), cache.getSnapshot());
  assert.deepEqual(restored.getHistory(latestHost.hostId, "S5"), history);
});

test("retains long messages inside the expanded budget and distinguishes cache vs source truncation", async () => {
  const storage = memory();
  const cache = await openCache(storage);
  const binding = scope();
  const longOk = "长".repeat(10_000);
  const sourceClipped = "源".repeat(500);
  const cacheClippedZh = "缓".repeat(20_000);
  const cacheClippedAscii = "a".repeat(40_000);
  cache.recordConnection(binding, "Computer", true);
  cache.reconcileLists(binding, [{ sessionId: "S" }], []);
  cache.recordHistory(binding, "S", {
    hasMore: false,
    records: [
      event(1, "assistant/message", { content: longOk }),
      { ...event(2, "assistant/message", { content: sourceClipped }), truncated: true },
      event(3, "assistant/message", { content: cacheClippedZh }),
      event(4, "assistant/message", { content: cacheClippedAscii }),
    ],
  });
  await setImmediate();
  const history = cache.getHistory(binding.hostId, "S");
  assert.equal(history.messages.length, 4);
  assert.equal(history.messages[0].text.length, 10_000);
  assert.equal(history.messages[0].truncated, undefined);
  assert.equal(history.messages[0].truncatedBy, undefined);
  assert.equal(history.messages[1].truncated, true);
  assert.equal(history.messages[1].truncatedBy, "source");
  assert.equal(history.messages[2].truncated, true);
  assert.equal(history.messages[2].truncatedBy, "cache");
  assert.ok(Buffer.byteLength(JSON.stringify(history.messages[2].text), "utf8") <= 48 * 1024);
  assert.equal(history.messages[3].truncated, true);
  assert.equal(history.messages[3].truncatedBy, "cache");
  assert.equal(history.messages[3].text.length, 32 * 1024);

  // Legacy v2 record carrying only truncated: true keeps truncatedBy unset.
  const legacyRaw = JSON.parse(storage.snapshot());
  legacyRaw.hosts[0].histories[0].messages = [{ role: "assistant", text: "旧记录", truncated: true }];
  await storage.set(PLATFORM_RECENT_STORAGE_KEY, JSON.stringify(legacyRaw));
  const restored = await openCache(storage);
  assert.deepEqual(restored.getHistory(binding.hostId, "S").messages, [
    { role: "assistant", text: "旧记录", truncated: true },
  ]);
});

test("an in-flight initial read cannot republish a newly denied registration or changed login", async () => {
  for (const invalidate of [cache => cache.confirmRegistration(null), cache => cache.setSession({ ...OWNER, loginSessionId: "next" })]) {
    const storage = memory(legacyHost());
    let finish;
    const raw = storage.snapshot();
    storage.get = () => new Promise(resolve => { finish = () => resolve(raw); });
    const cache = new PlatformRecentSessions(storage);
    const reading = cache.init(OWNER);
    invalidate(cache);
    finish();
    await reading;
    await setImmediate();
    assert.deepEqual(cache.getSnapshot().hosts, []);
    assert.equal(storage.snapshot(), null);
  }
});
