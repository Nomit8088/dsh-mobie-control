import assert from "node:assert/strict";
import test from "node:test";

import {
  createPlatformHostPreferences, platformHostPreferenceStorageKey, resolvePlatformHostReminders,
} from "../src/store/platform-host-preferences.ts";

const scope = {
  platformId: "test-platform", platformOrigin: "https://cetus.example", accountId: "account-a",
  registrationId: "registration-a", hostId: "host-a",
};
const defaults = { backgroundEnabled: false, reminders: null };

function fixture() {
  const values = new Map();
  const storage = {
    get: async key => values.get(key) ?? null,
    set: async (key, value) => { values.set(key, value); },
    delete: async key => { values.delete(key); },
    keys: async (prefix = "") => [...values.keys()].filter(key => key.startsWith(prefix)),
  };
  return { values, storage, store: createPlatformHostPreferences(storage) };
}

test("absent and background-only records use the caller's legacy reminder policy", async () => {
  const { store, values } = fixture();
  const absent = await store.read(scope);
  assert.deepEqual(absent, defaults);
  assert.deepEqual(resolvePlatformHostReminders(absent, false), { enabled: false, kinds: ["approval", "question"] });
  assert.deepEqual(resolvePlatformHostReminders(absent, true), { enabled: true, kinds: ["turn-result"] });
  assert.equal(values.size, 0);

  const backgroundOnly = await store.update(scope, { backgroundEnabled: true });
  assert.deepEqual(backgroundOnly, { backgroundEnabled: true, reminders: null });
  assert.deepEqual(resolvePlatformHostReminders(await store.read(scope), true), { enabled: true, kinds: ["turn-result"] });

  const reminders = { enabled: false, kinds: ["approval", "question"] };
  const disabled = await store.update(scope, { reminders });
  assert.deepEqual(resolvePlatformHostReminders(disabled, true), reminders);
  assert.deepEqual(JSON.parse(values.get(platformHostPreferenceStorageKey(scope))), {
    version: 1, backgroundEnabled: true, reminders,
  });
});

test("persisted preferences are isolated by platform, origin, account, registration and host", async () => {
  const { store, storage } = fixture();
  const reminders = { enabled: true, kinds: ["approval", "question", "turn-result"] };
  await store.update(scope, { backgroundEnabled: true, reminders });
  const reopened = createPlatformHostPreferences(storage);
  assert.deepEqual(await reopened.read(scope), { backgroundEnabled: true, reminders });
  const otherScopes = [
    { ...scope, platformId: "other-platform" },
    { ...scope, platformOrigin: "https://other.example" },
    { ...scope, accountId: "account-b" },
    { ...scope, registrationId: "registration-b" },
    { ...scope, hostId: "host-b" },
  ];
  assert.equal(new Set([scope, ...otherScopes].map(platformHostPreferenceStorageKey)).size, 6);
  for (const other of otherScopes) assert.deepEqual(await reopened.read(other), defaults);
  await assert.rejects(reopened.read({ ...scope, registrationId: "" }), /invalid.*scope/i);
});

test("per-host writes compose, wait for durable storage and recover after a failed write", async () => {
  const { store, storage } = fixture();
  const set = storage.set;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  storage.set = async (key, value) => {
    if (++calls === 1) {
      entered.resolve();
      await release.promise;
    }
    if (calls === 3) throw new Error("write failed");
    await set(key, value);
  };
  const reminders = { enabled: true, kinds: ["question"] };
  const first = store.update(scope, { backgroundEnabled: true });
  await entered.promise;
  const second = store.update(scope, { reminders });
  const duringWrites = store.read(scope);
  assert.equal(calls, 1);
  release.resolve();
  assert.deepEqual(await first, { backgroundEnabled: true, reminders: null });
  assert.deepEqual(await second, { backgroundEnabled: true, reminders });
  assert.deepEqual(await duringWrites, { backgroundEnabled: true, reminders });

  const failed = store.update(scope, { reminders: { enabled: false, kinds: [] } });
  const retry = store.update(scope, { backgroundEnabled: false });
  await assert.rejects(failed, /write failed/);
  assert.deepEqual(await retry, { backgroundEnabled: false, reminders });
});

test("malformed preferences and unknown versions cannot be read or overwritten", async () => {
  const { store, values } = fixture();
  const key = platformHostPreferenceStorageKey(scope);
  for (const raw of [
    '{"version":2,"newField":true}',
    '{"version":1,"backgroundEnabled":"true","reminders":null}',
    '{"version":1,"backgroundEnabled":true,"reminders":{"enabled":true,"kinds":["push"]}}',
    '{"version":1,"backgroundEnabled":true,"reminders":{"enabled":true,"kinds":["approval","approval"]}}',
    "broken JSON",
  ]) {
    values.set(key, raw);
    await assert.rejects(store.read(scope));
    await assert.rejects(store.update(scope, { backgroundEnabled: true }));
    assert.equal(values.get(key), raw);
  }
  values.delete(key);
  await assert.rejects(store.update(scope, { reminders: { enabled: true, kinds: ["push"] } }));
  assert.equal(values.has(key), false);
});
