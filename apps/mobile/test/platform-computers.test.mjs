import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { PlatformComputers, computerDisplayStorageKey, computerPresentation } from "../src/store/platform-computers.ts";

const hostA = `h_${"1".repeat(32)}`;
const hostB = `h_${"2".repeat(32)}`;
const owner = {
  platformId: "fixture", platformOrigin: "https://cetus.example", accountId: "account-a", loginSessionId: "login-a", deviceKeyFingerprint: "phone",
};
const computer = (hostId, status = "enabled") => ({ hostId, displayName: "同名电脑", status, approval: "approved", mode: "shared", pendingModeOperationId: null });
const rows = [computer(hostA), computer(hostB)];
const ok = (value) => ({ ok: true, value });
const failed = { ok: false, error: "network", recoverable: false };

function fixture({ login = owner, values = new Map(), list = () => ok(rows), read } = {}) {
  const verified = [];
  const store = new PlatformComputers({
    account: { getAuthorizedSession: () => login, listInstances: async () => list() },
    storage: {
      get: async (key) => read ? read(key) : values.get(key) ?? null,
      set: async (key, value) => { values.set(key, value); },
      delete: async (key) => { values.delete(key); },
    },
    onListVerified: (allowed) => verified.push(allowed),
  });
  store.syncSession();
  store.setForeground(true);
  return {
    store, verified, values,
    setLogin(next) { login = next; store.syncSession(); },
    async load() { await store.refresh(); await setImmediate(); },
    display: (hostId) => computerPresentation(store.getSnapshot(), hostId),
  };
}

test("computer discovery distinguishes first load, failed refresh, restricted rows and an authoritative empty result", async (t) => {
  let response = ok(rows);
  const env = fixture({ list: () => response });
  t.after(() => env.store.setForeground(false));
  assert.equal(env.store.getSnapshot().rows, null);
  assert.equal(env.store.getSnapshot().refreshing, true);
  await env.load();
  assert.deepEqual(env.verified, [[hostA, hostB]]);
  response = failed;
  await env.load();
  assert.deepEqual(env.store.getSnapshot().rows, rows);
  assert.equal(env.store.getSnapshot().failure, failed);
  assert.deepEqual(env.verified, [[hostA, hostB]], "network failure must not retire connections or history");
  response = ok([computer(hostA, "disabled")]);
  await env.load();
  assert.equal(env.store.getSnapshot().rows[0].status, "disabled");
  assert.deepEqual(env.verified.at(-1), []);
  response = ok([]);
  await env.load();
  assert.deepEqual(env.store.getSnapshot().rows, []);
  assert.equal(env.store.getSnapshot().failure, null);
});

test("same-name computers are keyed by ID and edits survive a process restart and a new login for the same account", async (t) => {
  const first = fixture();
  t.after(() => first.store.setForeground(false));
  await first.load();
  assert.deepEqual(await Promise.all([
    first.store.savePreference(hostA, { displayNameOverride: "  开发桌面  " }, owner.loginSessionId),
    first.store.savePreference(hostA, { iconKey: "server" }, owner.loginSessionId),
  ]), [true, true]);
  assert.deepEqual(first.display(hostA), { originalName: "同名电脑", title: "开发桌面", displayNameOverride: "开发桌面", iconKey: "server" });
  assert.equal(first.display(hostB).title, "同名电脑");
  assert.equal(first.display(hostB).iconKey, "monitor");
  first.store.setForeground(false);

  const sameAccount = { ...owner, loginSessionId: "login-a2" };
  const restarted = fixture({ login: sameAccount, values: first.values });
  t.after(() => restarted.store.setForeground(false));
  await restarted.load();
  assert.equal(restarted.display(hostA).title, "开发桌面");
  assert.equal(restarted.display(hostA).iconKey, "server");
  assert.equal(await restarted.store.savePreference(hostA, { displayNameOverride: "迟到写入" }, owner.loginSessionId), false);
  assert.equal(await restarted.store.savePreference(hostA, { displayNameOverride: "    " }, sameAccount.loginSessionId), true);
  assert.equal(restarted.display(hostA).title, "同名电脑");
  assert.equal(restarted.display(hostA).iconKey, "server");

  for (const login of [{ ...owner, accountId: "account-b" }, { ...owner, platformOrigin: "https://other.example" }, { ...owner, platformId: "other" }]) {
    const foreign = fixture({ login, values: first.values });
    t.after(() => foreign.store.setForeground(false));
    await foreign.load();
    assert.equal(foreign.display(hostA).title, "同名电脑");
    assert.equal(foreign.display(hostA).iconKey, "monitor");
  }
});

test("stored display values have bounded aliases, an icon fallback and version-safe writes", async (t) => {
  const keyA = computerDisplayStorageKey(owner, hostA);
  const keyB = computerDisplayStorageKey(owner, hostB);
  const future = JSON.stringify({ version: 2, displayNameOverride: "未来资料", iconKey: "server" });
  const env = fixture({ values: new Map([
    [keyA, JSON.stringify({ version: 1, displayNameOverride: "a".repeat(33), iconKey: "legacy" })], [keyB, future],
  ]) });
  t.after(() => env.store.setForeground(false));
  await env.load();
  assert.equal(env.display(hostA).title, "同名电脑");
  assert.equal(env.display(hostA).iconKey, "monitor");
  assert.equal(await env.store.savePreference(hostA, { displayNameOverride: "🐋".repeat(32) }, owner.loginSessionId), true);
  assert.equal(await env.store.savePreference(hostA, { displayNameOverride: "🐋".repeat(33) }, owner.loginSessionId), false);
  assert.equal(await env.store.savePreference(hostA, { iconKey: "invalid" }, owner.loginSessionId), false);
  assert.equal(env.store.getSnapshot().preferences.get(hostB), null);
  assert.equal(await env.store.savePreference(hostB, { iconKey: "grid" }, owner.loginSessionId), false);
  assert.equal(env.values.get(keyB), future);
});

test("late discovery, preference reads and host denials cannot leak across logins or phone registrations", async (t) => {
  const oldDiscovery = Promise.withResolvers();
  let list = oldDiscovery.promise;
  const oldPreference = Promise.withResolvers();
  let reads = 0;
  const env = fixture({ list: () => list, read: () => ++reads === 1 ? oldPreference.promise : null });
  t.after(() => env.store.setForeground(false));
  const pending = env.store.refresh();
  await setImmediate();
  env.store.loadPreferences([hostA]);
  const other = { ...owner, loginSessionId: "login-b", accountId: "account-b" };
  list = ok([computer(hostA)]);
  env.setLogin(other);
  await env.load();
  env.store.confirmRegistration({ registrationId: "phone-b", epoch: 1 });
  oldDiscovery.resolve(ok(rows));
  oldPreference.resolve(JSON.stringify({ version: 1, displayNameOverride: "旧账号", iconKey: "server" }));
  await pending;
  await setImmediate();
  assert.deepEqual(env.store.getSnapshot().rows, [computer(hostA)]);
  assert.deepEqual(env.verified, [[hostA]]);
  assert.equal(env.display(hostA).title, "同名电脑");
  const failure = { code: "permission/denied", detail: "missing-phone-grant", stage: "activate" };
  env.store.noteHostAccess({ hostId: hostA, registrationId: "phone-b", session: owner, failure });
  env.store.noteHostAccess({ hostId: hostA, registrationId: "phone-a", session: other, failure });
  assert.equal(env.store.getSnapshot().denied.size, 0);
  env.store.noteHostAccess({ hostId: hostA, registrationId: "phone-b", session: other, failure });
  assert.equal(env.store.getSnapshot().denied.get(hostA), failure);
  env.store.confirmRegistration({ registrationId: "phone-b", epoch: 2 });
  assert.equal(env.store.getSnapshot().denied.size, 0);
});
