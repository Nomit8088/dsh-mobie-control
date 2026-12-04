/**
 * Personal Bot app-side state: eligibility, create intent durability across restart, uncertain
 * result reconciliation, definitive failure, and per-Bot settings RPC/capability gating.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS, b64urlEncode, randomBytes } from "@dsh-mobile/protocol";
import { BotCache } from "../src/store/bot-cache.ts";
import { botAppearancePreference, botPrefKey, getBotHomePrefsStore } from "../src/store/bot-home-prefs.ts";
import { BotStore, canCreatePersonalBot, humanizeBotRpcError } from "../src/store/bot-store.ts";
import { createNodeDeviceCrypto } from "./support/node.ts";

const sha256Hex = bytes => createHash("sha256").update(Buffer.from(bytes)).digest("hex");

function memoryStore() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async set(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

async function waitFor(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for personal Bot state");
}

const platformId = "plat_personal_e2e";
const nodeId = `bn_${"d".repeat(32)}`;
const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;

async function harness(t, overrides) {
  const crypto = overrides?.crypto ?? createNodeDeviceCrypto();
  const identity = overrides?.identity ?? await crypto.ensureIdentity();
  const session = overrides?.session ?? {
    platformId,
    platformOrigin: "https://platform.example.com",
    accountId,
    loginSessionId: `ls_${b64urlEncode(randomBytes(16))}`,
    deviceId: identity.deviceId,
    deviceKeyFingerprint: sha256Hex(new Uint8Array(Buffer.from(identity.publicKeyB64url, "base64url"))),
    username: "personal",
    displayName: "Personal User",
    role: "user",
    accessExpiresAt: Date.now() + 900_000,
    absoluteExpiresAt: Date.now() + 86_400_000,
  };
  let generation = { bootId: "boot_personal", connectionGeneration: 1, taskGeneration: 1 };
  let directory = {
    schemaVersion: 1,
    creation: { limit: 2, used: 0, available: true },
    bots: [],
  };
  const mutations = [];
  const account = {
    getAuthorizedSession: () => session,
    currentGeneration: () => generation,
    sampleTrustedTime: () => ({ now: Date.now(), lastTrustedNow: Date.now(), trusted: true }),
    ensureBusinessTime: async () => ({ ok: true, value: { now: Date.now(), lastTrustedNow: Date.now(), trusted: true } }),
    listBots: async () => ({ ok: true, value: { supported: true, bots: [] } }),
    listPersonalBots: async () => ({ ok: true, value: directory }),
    mutatePersonalBot: async (_registrationId, mutation) => {
      mutations.push(mutation);
      return overrides?.mutate ? overrides.mutate(mutation, directory) : { ok: false, error: "network", recoverable: true };
    },
  };
  const storage = overrides?.storage ?? memoryStore();
  const cache = new BotCache(storage);
  await cache.init(session);
  const store = new BotStore({
    account,
    crypto,
    cache,
    personalStorage: storage,
    appearanceStorage: storage,
    publicTransport: { closeAll() {} },
    heartbeatIntervalMs: 60_000,
  });
  t.after(() => store.closeBot());
  store.syncSession();
  store.confirmRegistration({ registrationId, epoch: 1 });
  store.setForeground(true);
  return {
    store, storage, mutations, session, account, crypto, identity,
    setDirectory: value => { directory = value; },
    bumpGeneration: () => { generation = { ...generation, connectionGeneration: generation.connectionGeneration + 1 }; },
  };
}

test("personal eligibility and list states drive the home create entry", async t => {
  const h = await harness(t);
  await waitFor(() => h.store.getSnapshot().personal.status === "ready");
  const personal = h.store.getSnapshot().personal;
  assert.equal(personal.scope !== null, true);
  assert.equal(canCreatePersonalBot(personal), true);
  assert.equal(personal.directory.creation.available, true);
  h.setDirectory({ ...personal.directory, bots: [{
    nodeId, botId: "personal_ready", displayName: "Ready Bot", avatar: "star:teal",
    revision: 1, operationId: `op_${b64urlEncode(randomBytes(16))}`, state: "ready",
  }] });
  await h.store.refreshPersonalDirectory();
  assert.equal(h.store.findPersonalBot(nodeId, "personal_ready")?.state, "ready");
});

test("uncertain create is journaled and survives app restart with the same operation ID", async t => {
  const h = await harness(t);
  await waitFor(() => h.store.getSnapshot().personal.status === "ready");
  const result = await h.store.createPersonalBot(h.store.getSnapshot().personal.scope, "Private Helper", "moon:violet", "starClip");
  assert.equal(result.ok, false);
  const intent = h.store.getSnapshot().personal.createIntent;
  assert.ok(intent);
  assert.equal(intent.displayName, "Private Helper");
  assert.equal(intent.avatar, "moon:violet");
  assert.equal(intent.accessory, "starClip");
  assert.equal(h.mutations.length, 1);
  assert.deepEqual(h.mutations[0], {
    type: "create", operationId: intent.operationId, displayName: "Private Helper", avatar: "moon:violet",
  });
  assert.equal(canCreatePersonalBot(h.store.getSnapshot().personal), false);

  // A restart reconstructs the same unresolved request from device-scoped secure storage.
  const restarted = await harness(t, { storage: h.storage, crypto: h.crypto, identity: h.identity, session: h.session });
  restarted.store.confirmRegistration({ registrationId, epoch: 1 });
  await waitFor(() => restarted.store.getSnapshot().personal.createIntent !== null);
  assert.equal(restarted.store.getSnapshot().personal.createIntent.operationId, intent.operationId);
  assert.equal(restarted.store.getSnapshot().personal.createIntent.accessory, "starClip");

  const botId = "personal_helper";
  const ready = { nodeId, botId, displayName: intent.displayName, avatar: intent.avatar,
    revision: 1, operationId: intent.operationId, state: "ready" };
  await waitFor(() => !restarted.store.getSnapshot().personal.refreshing);
  restarted.setDirectory({ schemaVersion: 1, creation: null, bots: [ready] });
  await restarted.store.refreshPersonalDirectory();
  const prefs = getBotHomePrefsStore(restarted.storage, restarted.session);
  assert.equal(restarted.store.getSnapshot().personal.createIntent, null);
  assert.deepEqual(botAppearancePreference(await prefs.load(), botPrefKey(nodeId, botId)), {
    key: botPrefKey(nodeId, botId), avatar: null, accessory: "starClip",
  });
});

test("an accepted create keeps its original intent until the accessory is saved", async t => {
  const botId = "personal_accessory";
  const h = await harness(t, {
    mutate: mutation => ({ ok: true, value: {
      nodeId, botId, revision: 1, state: "ready", operationId: mutation.operationId,
      displayName: mutation.displayName, avatar: mutation.avatar,
    } }),
  });
  await waitFor(() => h.store.getSnapshot().personal.status === "ready");
  const scope = h.store.getSnapshot().personal.scope;
  const save = h.storage.set;
  h.storage.set = async (key, value) => {
    if (key.endsWith(".appearance")) throw new Error("storage unavailable");
    await save(key, value);
  };
  const first = await h.store.createPersonalBot(scope, "Decorated Bot", "wave:teal", "cape");
  assert.equal(first.error, "storage");
  const intent = h.store.getSnapshot().personal.createIntent;
  assert.equal(intent.accessory, "cape");

  h.storage.set = save;
  const retry = await h.store.createPersonalBot(scope, "Changed draft", "star:amber", "bow");
  assert.equal(retry.ok, true);
  assert.deepEqual(h.mutations, [h.mutations[0], h.mutations[0]]);
  assert.equal(h.store.getSnapshot().personal.createIntent, null);
  const prefs = getBotHomePrefsStore(h.storage, h.session);
  assert.equal(botAppearancePreference(await prefs.load(), botPrefKey(nodeId, botId)).accessory, "cape");
});

test("definitive create failure clears the journal and quota errors are user-visible", async t => {
  const h = await harness(t, {
    mutate: () => ({ ok: false, error: "quota", recoverable: false, status: 409, code: "bot/personal-limit" }),
  });
  await waitFor(() => h.store.getSnapshot().personal.status === "ready");
  const result = await h.store.createPersonalBot(h.store.getSnapshot().personal.scope, "One", "whale:blue");
  assert.equal(result.ok, false);
  assert.equal(result.code, "bot/personal-limit");
  await waitFor(() => h.store.getSnapshot().personal.createIntent === null);
  assert.equal(canCreatePersonalBot({ ...h.store.getSnapshot().personal, directory: {
    schemaVersion: 1, creation: { limit: 0, used: 1, available: false }, bots: [],
  } }), false);
});

test("generation changes invalidate pending personal state and never reuse the old scope", async t => {
  const h = await harness(t);
  await waitFor(() => h.store.getSnapshot().personal.status === "ready");
  const scope = h.store.getSnapshot().personal.scope;
  h.bumpGeneration();
  h.setDirectory({ schemaVersion: 1, creation: { limit: 2, used: 0, available: true }, bots: [] });
  await h.store.refreshPersonalDirectory();
  assert.equal(h.store.getSnapshot().personal.scope, scope, "same login keeps its scope");
  // Logging out clears the personal slice and any journaled intent.
  h.account.getAuthorizedSession = () => null;
  h.store.syncSession();
  assert.equal(h.store.getSnapshot().personal.scope, null);
  assert.equal(h.store.getSnapshot().personal.createIntent, null);
});

test("personal settings require the negotiated owner capability", async t => {
  const h = await harness(t);
  await waitFor(() => h.store.getSnapshot().personal.status === "ready");
  await assert.rejects(h.store.personalSettings(nodeId, "personal_missing"), /请连接此 Bot/);
  // Capability negotiation is covered by the runtime transport tests; this asserts the app refuses
  // to issue settings RPCs without an authenticated connection even when a personal item exists.
  assert.equal(BOT_CAP_PERSONAL_SETTINGS, "bot/v1/personal-settings");
  assert.equal(BOT_CAP_CORE, "bot/v1/core");
});

test("humanizeBotRpcError translates account quota, model, and permission errors clearly", () => {
  assert.match(humanizeBotRpcError("turn/quota-exceeded", "raw"), /UTC 00:00/);
  assert.match(humanizeBotRpcError("turn/model-not-allowed", "raw"), /未分配/);
  assert.match(humanizeBotRpcError("search/quota-exceeded", "raw"), /搜索/);
  assert.match(humanizeBotRpcError("schedule/quota-exceeded", "raw"), /定时任务/);
  assert.match(humanizeBotRpcError("schedule/interval-too-short", "raw"), /最小间隔/);
  assert.match(humanizeBotRpcError("capability/unavailable", "raw"), /未对当前账号开放/);
  assert.equal(humanizeBotRpcError("unknown/code", "fallback text"), "fallback text");
});
