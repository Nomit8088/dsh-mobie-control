import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  DEFAULT_NOTIFICATION_DND,
  NOTIFICATION_PREFS_KEY_PREFIX,
  NOTIFICATION_PREFS_LIMITS,
  botTargetKey,
  createNotificationPrefsStore,
  evaluateDndDecision,
  groupTargetKey,
  hostTargetKey,
  isQuietHoursActive,
  notificationPrefsStorageKey,
  parseNotificationPrefs,
} from "../src/store/notification-prefs.ts";

function createMemoryStore() {
  const map = new Map();
  const calls = [];
  return {
    map,
    calls,
    async get(key) {
      calls.push({ op: "get", key });
      return map.has(key) ? map.get(key) : null;
    },
    async set(key, value) {
      calls.push({ op: "set", key, value });
      map.set(key, value);
    },
    async delete(key) {
      calls.push({ op: "delete", key });
      map.delete(key);
    },
    async keys(prefix = "") {
      return [...map.keys()].filter((k) => k.startsWith(prefix));
    },
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function localDate(hours, minutes) {
  return new Date(2026, 11, 22, hours, minutes, 0, 0);
}

const ORIGIN_A = "https://platform-a.example.com";
const ORIGIN_B = "https://platform-b.example.com";
const ACC_ALICE = "acc_alice";
const ACC_BOB = "acc_bob";

test("storage key hashes [platformOrigin, accountId] with SHA-256 and target keys follow spec", () => {
  const scope = { platformOrigin: ORIGIN_A, accountId: ACC_ALICE };
  const expectedDigest = bytesToHex(
    sha256(new TextEncoder().encode(JSON.stringify([ORIGIN_A, ACC_ALICE]))),
  );
  assert.equal(notificationPrefsStorageKey(scope), `${NOTIFICATION_PREFS_KEY_PREFIX}${expectedDigest}`);
  assert.notEqual(
    notificationPrefsStorageKey({ platformOrigin: ORIGIN_B, accountId: ACC_ALICE }),
    notificationPrefsStorageKey(scope),
  );
  assert.notEqual(
    notificationPrefsStorageKey({ platformOrigin: ORIGIN_A, accountId: ACC_BOB }),
    notificationPrefsStorageKey(scope),
  );
  assert.throws(() => notificationPrefsStorageKey({ platformOrigin: "", accountId: ACC_ALICE }));
  assert.throws(() => notificationPrefsStorageKey({ platformOrigin: ORIGIN_A, accountId: "bad\u0000id" }));

  assert.equal(hostTargetKey("h_1"), "host:h_1");
  assert.equal(botTargetKey("bn_1", "coder"), "bot:bn_1:coder");
  assert.equal(groupTargetKey("bn_1", "g_1", false), "group:bn_1:g_1");
  assert.equal(groupTargetKey("bn_1", "g_1", true), "shared:bn_1:g_1");
  assert.throws(() => hostTargetKey(""));
  assert.throws(() => botTargetKey("bn_1", "bad\nid"));
  assert.throws(() => groupTargetKey("", "g_1", true));
});

test("defaults, persistence, and corrupt JSON recovery work cleanly", async () => {
  const storage = createMemoryStore();
  let clock = 1_000;
  const store = createNotificationPrefsStore(storage, { now: () => clock });

  assert.equal(store.getSnapshot().privacyMode, "source");
  assert.deepEqual(store.getSnapshot().dnd, DEFAULT_NOTIFICATION_DND);
  assert.equal(store.getSnapshot().scope, null);

  // Mutations while logged out are ignored.
  store.setPrivacyMode("hidden");
  store.recordUnread(hostTargetKey("h_1"));
  assert.equal(store.getSnapshot().privacyMode, "source");
  assert.deepEqual(store.getSnapshot().unread, {});

  const scope = { platformOrigin: ORIGIN_A, accountId: ACC_ALICE };
  await store.setScope(scope);
  store.setPrivacyMode("hidden");
  store.updateDnd({ enabled: true, quietHoursEnabled: true, startMinute: 9 * 60, endMinute: 18 * 60, allowUrgentBypass: false });
  store.setTargetMuted(groupTargetKey("bn_1", "g_shared", true), { muted: true, allowMention: true });
  clock = 2_000;
  store.recordUnread(hostTargetKey("h_1"), { urgent: true, seq: 5 });
  clock = 3_000;
  store.recordUnread(hostTargetKey("h_1"), { urgent: false, seq: 6 });
  await store.flush();

  const reloaded = createNotificationPrefsStore(storage, { now: () => 5_000 });
  const snap = await reloaded.setScope(scope);
  assert.equal(snap.loaded, true);
  assert.equal(snap.privacyMode, "hidden");
  assert.deepEqual(snap.dnd, {
    enabled: true,
    quietHoursEnabled: true,
    startMinute: 9 * 60,
    endMinute: 18 * 60,
    allowUrgentBypass: false,
  });
  assert.deepEqual(snap.mutedTargets[groupTargetKey("bn_1", "g_shared", true)], {
    muted: true,
    allowMention: true,
  });
  assert.deepEqual(snap.unread[hostTargetKey("h_1")], {
    count: 2,
    urgentCount: 1,
    lastEventAt: 3_000,
    lastReadAt: 0,
  });

  // Corrupt or wrong-version storage falls back safely to defaults.
  assert.equal(parseNotificationPrefs("{not-json").privacyMode, "source");
  assert.deepEqual(parseNotificationPrefs(JSON.stringify({ version: 2, privacyMode: "hidden" })).privacyMode, "source");
  assert.deepEqual(parseNotificationPrefs("x".repeat(NOTIFICATION_PREFS_LIMITS.maxRecordChars + 1)).unread, {});
  const clamped = parseNotificationPrefs(JSON.stringify({
    version: 1,
    privacyMode: "source",
    unread: {
      "host:h_1": { count: 1, urgentCount: 99, lastEventAt: 10, lastReadAt: 0 },
      "invalid-prefix": { count: 5, urgentCount: 0, lastEventAt: 10, lastReadAt: 0 },
    },
  }));
  assert.equal(clamped.unread["host:h_1"]?.urgentCount, 1);
  assert.equal(clamped.unread["invalid-prefix"], undefined);
});

test("account switch and setScope(null) isolate memory immediately and block stale async reads/writes", async () => {
  const aliceRead = createDeferred();
  const aliceWrite = createDeferred();
  const map = new Map();
  const keyAlice = notificationPrefsStorageKey({ platformOrigin: ORIGIN_A, accountId: ACC_ALICE });
  const keyBob = notificationPrefsStorageKey({ platformOrigin: ORIGIN_A, accountId: ACC_BOB });

  map.set(keyBob, JSON.stringify({
    version: 1,
    privacyMode: "source",
    dnd: DEFAULT_NOTIFICATION_DND,
    mutedTargets: {},
    unread: {
      "host:bob_host": { count: 3, urgentCount: 1, lastEventAt: 500, lastReadAt: 0 },
    },
  }));

  const setLog = [];
  const slowStorage = {
    async get(key) {
      if (key === keyAlice) return aliceRead.promise;
      return map.get(key) ?? null;
    },
    async set(key, value) {
      setLog.push({ key, value });
      if (key === keyAlice) {
        await aliceWrite.promise;
      }
      map.set(key, value);
    },
    async delete(key) {
      map.delete(key);
    },
    async keys() {
      return [...map.keys()];
    },
  };

  const store = createNotificationPrefsStore(slowStorage, { now: () => 1_000 });
  const notifications = [];
  store.subscribe(() => notifications.push(store.getSnapshot()));

  // Start slow Alice load, then switch to Bob before Alice load resolves.
  const aliceLoad = store.setScope({ platformOrigin: ORIGIN_A, accountId: ACC_ALICE });
  store.setPrivacyMode("hidden");
  store.recordUnread(hostTargetKey("alice_host"), { urgent: true });
  assert.equal(store.getSnapshot().privacyMode, "hidden");

  const bobLoad = store.setScope({ platformOrigin: ORIGIN_A, accountId: ACC_BOB });
  // Memory resets synchronously on scope switch before Bob finishes loading.
  assert.equal(store.getSnapshot().privacyMode, "source");
  assert.deepEqual(store.getSnapshot().unread, {});

  await bobLoad;
  assert.equal(store.getSnapshot().scope?.accountId, ACC_BOB);
  assert.equal(store.getSnapshot().unread["host:bob_host"]?.count, 3);
  assert.equal(store.getSnapshot().unread["host:alice_host"], undefined);

  // Now resolve stale Alice read — must NOT pollute Bob's snapshot or write Alice's dirty mutation.
  aliceRead.resolve(JSON.stringify({
    version: 1,
    privacyMode: "hidden",
    dnd: { ...DEFAULT_NOTIFICATION_DND, enabled: true },
    mutedTargets: {},
    unread: {
      "host:alice_old": { count: 9, urgentCount: 4, lastEventAt: 999, lastReadAt: 0 },
    },
  }));
  await aliceLoad;
  assert.equal(store.getSnapshot().scope?.accountId, ACC_BOB);
  assert.equal(store.getSnapshot().privacyMode, "source");
  assert.equal(store.getSnapshot().dnd.enabled, false);
  assert.equal(store.getSnapshot().unread["host:alice_old"], undefined);
  assert.equal(setLog.filter((entry) => entry.key === keyAlice).length, 0);

  // Queued Alice write started just before clearScope must never execute after scope changes away.
  const bobWriteKey = setLog.length;
  store.clearScope();
  assert.equal(store.getSnapshot().scope, null);
  assert.deepEqual(store.getSnapshot().unread, {});
  assert.equal(setLog.length, bobWriteKey);

  // Pre-load mutation on Alice merges properly with disk when Alice stays active.
  const freshStorage = createMemoryStore();
  const aliceRead2 = createDeferred();
  const mergeStorage = {
    async get(key) {
      if (key === keyAlice) return aliceRead2.promise;
      return freshStorage.get(key);
    },
    async set(key, value) {
      return freshStorage.set(key, value);
    },
    async delete(key) {
      return freshStorage.delete(key);
    },
    async keys(prefix) {
      return freshStorage.keys(prefix);
    },
  };
  const mergeStore = createNotificationPrefsStore(mergeStorage, { now: () => 2_000 });
  const load2 = mergeStore.setScope({ platformOrigin: ORIGIN_A, accountId: ACC_ALICE });
  mergeStore.setPrivacyMode("hidden");
  aliceRead2.resolve(JSON.stringify({
    version: 1,
    privacyMode: "source",
    dnd: DEFAULT_NOTIFICATION_DND,
    mutedTargets: { "bot:bn_1:b1": { muted: true } },
    unread: {},
  }));
  const merged = await load2;
  await mergeStore.flush();
  assert.equal(merged.privacyMode, "hidden");
  assert.deepEqual(merged.mutedTargets["bot:bn_1:b1"], { muted: true });
  assert.equal(JSON.parse(freshStorage.map.get(keyAlice)).privacyMode, "hidden");

  aliceWrite.resolve();
  assert.ok(notifications.length > 0);
});

test("unread markRead, seq watermark, decrementUrgent, pruneTargets, and 256-entry eviction", async () => {
  const storage = createMemoryStore();
  let clock = 1_000;
  const store = createNotificationPrefsStore(storage, { now: () => clock });
  await store.setScope({ platformOrigin: ORIGIN_A, accountId: ACC_ALICE });

  const h1 = hostTargetKey("h_1");
  store.recordUnread(h1, { urgent: true, at: 1_000, seq: 10 });
  store.recordUnread(h1, { urgent: true, at: 1_100, seq: 11 });
  assert.deepEqual(store.getSnapshot().unread[h1], {
    count: 2,
    urgentCount: 2,
    lastEventAt: 1_100,
    lastReadAt: 0,
  });

  store.decrementUrgent(h1);
  assert.equal(store.getSnapshot().unread[h1]?.urgentCount, 1);
  assert.equal(store.getSnapshot().unread[h1]?.count, 2);
  store.decrementUrgent(h1);
  store.decrementUrgent(h1);
  assert.equal(store.getSnapshot().unread[h1]?.urgentCount, 0);

  store.markRead(h1, { at: 2_000, seq: 15 });
  assert.deepEqual(store.getSnapshot().unread[h1], {
    count: 0,
    urgentCount: 0,
    lastEventAt: 1_100,
    lastReadAt: 2_000,
    lastReadSeq: 15,
  });

  // Events at or below lastReadSeq are ignored; newer seq resumes counting.
  store.recordUnread(h1, { at: 2_100, seq: 15 });
  store.recordUnread(h1, { at: 2_100, seq: 12 });
  assert.equal(store.getSnapshot().unread[h1]?.count, 0);
  store.recordUnread(h1, { at: 2_200, seq: 16 });
  assert.equal(store.getSnapshot().unread[h1]?.count, 1);

  // Eviction: read entries are evicted before unread ones; oldest unread evicted next.
  const storeEvict = createNotificationPrefsStore(createMemoryStore(), { now: () => 50_000 });
  await storeEvict.setScope({ platformOrigin: ORIGIN_A, accountId: ACC_ALICE });
  const oldestRead = hostTargetKey("read_oldest");
  const newerRead = hostTargetKey("read_newer");
  storeEvict.markRead(oldestRead, { at: 100 });
  storeEvict.markRead(newerRead, { at: 200 });
  for (let i = 0; i < 254; i++) {
    storeEvict.recordUnread(hostTargetKey(`u_${i}`), { at: 1_000 + i });
  }
  assert.equal(Object.keys(storeEvict.getSnapshot().unread).length, 256);

  // Adding entry #257 must evict `read_oldest` first.
  storeEvict.recordUnread(hostTargetKey("u_new_1"), { at: 9_000 });
  assert.equal(Object.keys(storeEvict.getSnapshot().unread).length, 256);
  assert.equal(storeEvict.getSnapshot().unread[oldestRead], undefined);
  assert.ok(storeEvict.getSnapshot().unread[newerRead]);

  // Adding entry #258 must evict `read_newer` next.
  storeEvict.recordUnread(hostTargetKey("u_new_2"), { at: 9_100 });
  assert.equal(storeEvict.getSnapshot().unread[newerRead], undefined);

  // Adding entry #259 (all unread now) must evict oldest unread `u_0`.
  storeEvict.recordUnread(hostTargetKey("u_new_3"), { at: 9_200 });
  assert.equal(storeEvict.getSnapshot().unread[hostTargetKey("u_0")], undefined);
  assert.ok(storeEvict.getSnapshot().unread[hostTargetKey("u_1")]);

  // Muted targets also cap at 256.
  for (let i = 0; i < 260; i++) {
    storeEvict.setTargetMuted(botTargetKey("bn_1", `b_${i}`), { muted: true });
  }
  assert.equal(Object.keys(storeEvict.getSnapshot().mutedTargets).length, 256);
  assert.equal(storeEvict.getSnapshot().mutedTargets[botTargetKey("bn_1", "b_0")], undefined);
  assert.ok(storeEvict.getSnapshot().mutedTargets[botTargetKey("bn_1", "b_259")]);

  // Unmuting removes the rule.
  storeEvict.setTargetMuted(botTargetKey("bn_1", "b_259"), { muted: false });
  assert.equal(storeEvict.getSnapshot().mutedTargets[botTargetKey("bn_1", "b_259")], undefined);

  // pruneTargets keeps only allowed keys in both unread and mutedTargets.
  const keepKey = botTargetKey("bn_1", "b_258");
  const keepUnread = hostTargetKey("u_new_3");
  storeEvict.pruneTargets([keepKey, keepUnread]);
  assert.deepEqual(Object.keys(storeEvict.getSnapshot().mutedTargets), [keepKey]);
  assert.deepEqual(Object.keys(storeEvict.getSnapshot().unread), [keepUnread]);
});

test("isQuietHoursActive handles normal and cross-midnight local windows", () => {
  const normal = {
    enabled: false,
    quietHoursEnabled: true,
    startMinute: 9 * 60,
    endMinute: 18 * 60,
    allowUrgentBypass: true,
  };
  assert.equal(isQuietHoursActive(normal, localDate(8, 59)), false);
  assert.equal(isQuietHoursActive(normal, localDate(9, 0)), true);
  assert.equal(isQuietHoursActive(normal, localDate(17, 59)), true);
  assert.equal(isQuietHoursActive(normal, localDate(18, 0)), false);

  const overnight = {
    enabled: false,
    quietHoursEnabled: true,
    startMinute: 23 * 60,
    endMinute: 7 * 60,
    allowUrgentBypass: true,
  };
  assert.equal(isQuietHoursActive(overnight, localDate(22, 59)), false);
  assert.equal(isQuietHoursActive(overnight, localDate(23, 0)), true);
  assert.equal(isQuietHoursActive(overnight, localDate(0, 30)), true);
  assert.equal(isQuietHoursActive(overnight, localDate(6, 59)), true);
  assert.equal(isQuietHoursActive(overnight, localDate(7, 0)), false);
  assert.equal(isQuietHoursActive({ ...overnight, quietHoursEnabled: false }, localDate(23, 30)), false);
  assert.equal(isQuietHoursActive({ ...overnight, startMinute: 600, endMinute: 600 }, localDate(10, 0)), false);
});

test("evaluateDndDecision enforces global DND, quiet hours, urgent bypass, and shared-group mention bypass", () => {
  const sharedKey = groupTargetKey("bn_1", "g_team", true);
  const botKey = botTargetKey("bn_1", "coder");
  const basePrefs = {
    dnd: { ...DEFAULT_NOTIFICATION_DND },
    mutedTargets: {
      [sharedKey]: { muted: true, allowMention: true },
      [botKey]: { muted: true, allowMention: true },
    },
  };

  // Global DND blocks normal, allows urgent when allowUrgentBypass=true, blocks urgent when false.
  assert.deepEqual(
    evaluateDndDecision(
      { ...basePrefs, dnd: { ...basePrefs.dnd, enabled: true, allowUrgentBypass: true } },
      hostTargetKey("h_1"),
      { urgent: false, now: localDate(12, 0) },
    ),
    { muted: true, reason: "global-dnd" },
  );
  assert.deepEqual(
    evaluateDndDecision(
      { ...basePrefs, dnd: { ...basePrefs.dnd, enabled: true, allowUrgentBypass: true } },
      hostTargetKey("h_1"),
      { urgent: true, now: localDate(12, 0) },
    ),
    { muted: false },
  );
  assert.deepEqual(
    evaluateDndDecision(
      { ...basePrefs, dnd: { ...basePrefs.dnd, enabled: true, allowUrgentBypass: false } },
      hostTargetKey("h_1"),
      { urgent: true, now: localDate(12, 0) },
    ),
    { muted: true, reason: "global-dnd" },
  );

  // Quiet hours obey allowUrgentBypass.
  const quietPrefs = {
    ...basePrefs,
    dnd: { enabled: false, quietHoursEnabled: true, startMinute: 23 * 60, endMinute: 7 * 60, allowUrgentBypass: true },
  };
  assert.deepEqual(
    evaluateDndDecision(quietPrefs, hostTargetKey("h_1"), { urgent: false, now: localDate(23, 30) }),
    { muted: true, reason: "quiet-hours" },
  );
  assert.deepEqual(
    evaluateDndDecision(quietPrefs, hostTargetKey("h_1"), { urgent: true, now: localDate(23, 30) }),
    { muted: false },
  );
  assert.deepEqual(
    evaluateDndDecision(quietPrefs, hostTargetKey("h_1"), { urgent: false, now: localDate(12, 0) }),
    { muted: false },
  );

  // Shared group mute allows @me when allowMention=true, blocks non-mention.
  assert.deepEqual(
    evaluateDndDecision(basePrefs, sharedKey, { urgent: false, mentioned: true, now: localDate(12, 0) }),
    { muted: false },
  );
  assert.deepEqual(
    evaluateDndDecision(basePrefs, sharedKey, { urgent: false, mentioned: false, now: localDate(12, 0) }),
    { muted: true, reason: "target-muted" },
  );
  assert.deepEqual(
    evaluateDndDecision(
      { ...basePrefs, mutedTargets: { [sharedKey]: { muted: true, allowMention: false } } },
      sharedKey,
      { urgent: false, mentioned: true, now: localDate(12, 0) },
    ),
    { muted: true, reason: "target-muted" },
  );

  // Non-shared target mute ignores allowMention.
  assert.deepEqual(
    evaluateDndDecision(basePrefs, botKey, { urgent: false, mentioned: true, now: localDate(12, 0) }),
    { muted: true, reason: "target-muted" },
  );

  // Global DND still blocks muted shared group @me (non-urgent).
  assert.deepEqual(
    evaluateDndDecision(
      { ...basePrefs, dnd: { ...basePrefs.dnd, enabled: true } },
      sharedKey,
      { urgent: false, mentioned: true, now: localDate(12, 0) },
    ),
    { muted: true, reason: "global-dnd" },
  );

  // Explicit target mute stays muted even when global urgent bypass is enabled.
  assert.deepEqual(
    evaluateDndDecision(
      { ...basePrefs, dnd: { ...basePrefs.dnd, enabled: true, allowUrgentBypass: true } },
      botKey,
      { urgent: true, now: localDate(12, 0) },
    ),
    { muted: true, reason: "target-muted" },
  );
});
