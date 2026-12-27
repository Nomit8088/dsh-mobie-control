import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { platformBindingIdFromDigest, platformBindingIdInput } from "@dsh-mobile/protocol";
import {
  OFFLINE_OUTBOX_LIMITS,
  PLATFORM_OFFLINE_OUTBOX_STORAGE_KEY,
  PlatformOfflineOutbox,
} from "../src/store/platform-outbox.ts";

const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");

function memoryStore() {
  const data = new Map();
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => {
      data.set(key, value);
    },
    delete: async (key) => {
      data.delete(key);
    },
  };
}

function makeOwner(suffix = "A") {
  const b64_16 = `${suffix}`.repeat(22);
  return {
    platformOrigin: "https://platform.example.com",
    platformId: "plat_main",
    accountId: `acc_${b64_16}`,
    deviceId: `d_${"2".repeat(32)}`,
    deviceKeyFingerprint: "a".repeat(64),
    loginSessionId: `ls_${b64_16}`,
  };
}

function makeScope(owner, hostHex = "1", regSuffix = "R") {
  const hostId = `h_${hostHex.repeat(32)}`;
  const registrationId = `reg_${regSuffix.repeat(22)}`;
  const bindingId = platformBindingIdFromDigest(
    sha256Hex(
      platformBindingIdInput({
        platformId: owner.platformId,
        platformOrigin: owner.platformOrigin,
        accountId: owner.accountId,
        hostId,
        registrationId,
        deviceId: owner.deviceId,
        deviceKeyFingerprint: owner.deviceKeyFingerprint,
      }),
    ),
  );
  return { schemaVersion: 1, accountId: owner.accountId, hostId, registrationId, bindingId };
}

test("PlatformOfflineOutbox persists, edits, removes, and isolates entries by scope and session", async () => {
  const store = memoryStore();
  let now = 1_760_000_000_000;
  const owner = makeOwner("A");
  const scope1 = makeScope(owner, "1", "R");
  const scope2 = makeScope(owner, "2", "R");

  const outbox = new PlatformOfflineOutbox(store, () => ++now);
  await outbox.init(owner);
  outbox.confirmRegistration({ registrationId: scope1.registrationId, epoch: 3 });

  const added = outbox.enqueue(scope1, "s_1", "  第一条离线消息  ");
  assert.equal(added.ok, true);
  assert.equal(added.value.text, "第一条离线消息");

  const added2 = outbox.enqueue(scope1, "s_2", "另一个会话");
  assert.equal(added2.ok, true);
  const addedHost2 = outbox.enqueue(scope2, "s_1", "另一台电脑");
  assert.equal(addedHost2.ok, true);

  assert.equal(outbox.getItems(scope1, "s_1").length, 1);
  assert.equal(outbox.getItems(scope1, "s_2").length, 1);
  assert.equal(outbox.getItems(scope2, "s_1").length, 1);

  const edited = outbox.update(scope1, "s_1", added.value.id, "修改后的消息");
  assert.equal(edited.ok, true);
  assert.equal(outbox.getItems(scope1, "s_1")[0].text, "修改后的消息");
  await outbox.flush();

  // Reload in a new instance under same owner & registration
  const reloaded = new PlatformOfflineOutbox(store, () => ++now);
  await reloaded.init(owner);
  assert.equal(reloaded.getItems(scope1, "s_1").length, 1);
  assert.equal(reloaded.getItems(scope1, "s_1")[0].text, "修改后的消息");

  // Reload under a different login session sees nothing and clears stale data
  const otherLogin = { ...owner, loginSessionId: `ls_${"Z".repeat(22)}` };
  const otherOutbox = new PlatformOfflineOutbox(store, () => ++now);
  await otherOutbox.init(otherLogin);
  assert.equal(otherOutbox.getItems(scope1, "s_1").length, 0);
});

test("local reordering preserves the original drafts across restart and rejects stale or cross-scope moves", async () => {
  const store = memoryStore();
  const owner = makeOwner(), scope = makeScope(owner);
  const outbox = new PlatformOfflineOutbox(store);
  await outbox.init(owner);
  const [a, b, c] = ["A", "B", "C"].map(text => outbox.enqueue(scope, "s", text, 4).value);
  const other = outbox.enqueue(scope, "other", "D", 4).value;
  assert.equal(outbox.move(scope, "s", a.id, c.id), true);
  assert.deepEqual(outbox.getItems(scope, "s"), [b, c, a]);
  assert.equal(outbox.move(scope, "s", c.id, b.id), true);
  const revision = outbox.getSnapshot().revision;
  assert.equal(outbox.move(scope, "s", a.id, other.id), false);
  assert.equal(outbox.move(scope, "s", c.id, c.id), false);
  assert.equal(outbox.move(makeScope(owner, "2"), "s", a.id, b.id), false);
  assert.equal(outbox.getSnapshot().revision, revision);
  await outbox.flush();
  const reloaded = new PlatformOfflineOutbox(store);
  await reloaded.init(owner);
  assert.deepEqual(reloaded.getItems(scope, "s"), [c, b, a]);
  assert.deepEqual(reloaded.getItems(scope, "other"), [other]);
  reloaded.confirmRegistration({ registrationId: scope.registrationId, epoch: 5 });
  assert.equal(reloaded.move(scope, "s", a.id, b.id), false);
});

test("PlatformOfflineOutbox enforces bounds and retires cleanly on registration, host, session, and logout changes", async () => {
  const store = memoryStore();
  let now = 1_760_000_000_000;
  const owner = makeOwner("B");
  const scope1 = makeScope(owner, "1", "R");
  const scope2 = makeScope(owner, "2", "R");

  const outbox = new PlatformOfflineOutbox(store, () => ++now);
  await outbox.init(owner);
  // Cold offline enqueue with explicit registrationEpoch before confirmRegistration
  assert.equal(outbox.enqueue(scope1, "s_1", "   ", 5).ok, false);
  assert.equal(outbox.enqueue(scope1, "s_1", "x".repeat(OFFLINE_OUTBOX_LIMITS.maxTextChars + 1), 5).reason, "too-long");

  const r1 = outbox.enqueue(scope1, "s_1", "msg1", 5);
  const r2 = outbox.enqueue(scope1, "s_2", "msg2", 5);
  const r3 = outbox.enqueue(scope2, "s_1", "msg3", 5);
  assert.equal(r1.ok && r2.ok && r3.ok, true);

  // Single session revocation
  outbox.forgetSession(scope1, "s_1");
  assert.equal(outbox.getItems(scope1, "s_1").length, 0);
  assert.equal(outbox.getItems(scope1, "s_2").length, 1);

  // Host reconciliation drops removed hosts
  outbox.reconcileHosts([scope1.hostId]);
  assert.equal(outbox.getItems(scope2, "s_1").length, 0);
  assert.equal(outbox.getItems(scope1, "s_2").length, 1);

  // Registration epoch bump purges stale entries
  outbox.confirmRegistration({ registrationId: scope1.registrationId, epoch: 6 });
  assert.equal(outbox.getItems(scope1, "s_2").length, 0);

  // Enqueue again under epoch 6 then retireLogin clears encrypted store durably
  assert.equal(outbox.enqueue(scope1, "s_2", "fresh").ok, true);
  await outbox.flush();
  assert.ok(store.data.has(PLATFORM_OFFLINE_OUTBOX_STORAGE_KEY));
  await outbox.retireLogin();
  assert.equal(store.data.has(PLATFORM_OFFLINE_OUTBOX_STORAGE_KEY), false);
  assert.equal(outbox.getItems(scope1, "s_2").length, 0);
});
