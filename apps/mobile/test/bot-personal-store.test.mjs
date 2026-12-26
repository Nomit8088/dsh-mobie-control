/**
 * Personal Bot app-side state: eligibility, create intent durability across restart, uncertain
 * result reconciliation, definitive failure, and per-Bot settings RPC/capability gating.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import {
  BOT_CAP_AGENT_PROFILE, BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS, BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS,
  BotError, b64urlEncode, parseBotPersonalSettingsSetArgs, randomBytes,
} from "@dsh-mobile/protocol";
import { BotCache } from "../src/store/bot-cache.ts";
import { botAppearancePreference, botPrefKey, getBotHomePrefsStore } from "../src/store/bot-home-prefs.ts";
import { BotStore, canCreatePersonalBot, humanizeBotRpcError } from "../src/store/bot-store.ts";
import { botCreateOptions, homeCreateButtonLabel, showsHomeCreateButton } from "../src/ui/codex/bot-create-view.ts";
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
  t.after(() => { store.setForeground(false); store.closeBot(); });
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
  const result = await h.store.createPersonalBot(h.store.getSnapshot().personal.scope, "Private Helper", "moon:violet", "starClip", "仅在内存");
  assert.equal(result.ok, false);
  const intent = h.store.getSnapshot().personal.createIntent;
  assert.ok(intent);
  assert.equal(intent.displayName, "Private Helper");
  assert.equal(intent.avatar, "moon:violet");
  assert.equal(intent.accessory, "starClip");
  assert.equal(intent.instructions, "仅在内存");
  assert.equal([...h.storage.map.values()].some(value => value.includes("仅在内存")), false);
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
  assert.equal(restarted.store.getSnapshot().personal.createIntent.instructions, undefined);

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

test("an accepted create with blank instructions retries the local accessory without creating or connecting again", async t => {
  const botId = "personal_accessory";
  const h = await harness(t, {
    mutate(mutation, directory) {
      const item = { nodeId, botId, revision: 1, state: "preparing", operationId: mutation.operationId,
        displayName: mutation.displayName, avatar: mutation.avatar };
      directory.bots = [item];
      return { ok: true, value: item };
    },
  });
  await waitFor(() => h.store.getSnapshot().personal.status === "ready");
  const scope = h.store.getSnapshot().personal.scope;
  const save = h.storage.set;
  h.storage.set = async (key, value) => {
    if (key.endsWith(".appearance")) throw new Error("storage unavailable");
    await save(key, value);
  };
  const first = await h.store.createPersonalBot(scope, "Decorated Bot", "wave:teal", "cape");
  assert.equal(first.ok, true);
  const intent = h.store.getSnapshot().personal.createIntent;
  assert.equal(intent.accessory, "cape");
  assert.equal(intent.target.botId, botId);
  assert.equal(homeCreateButtonLabel(botCreateOptions(h.store.getSnapshot().personal, null)), "继续保存装饰");
  await waitFor(() => !h.store.getSnapshot().personal.refreshing);
  assert.equal([...h.storage.map.keys()].some(key => key.includes("personal.create")), false);

  h.storage.set = save;
  assert.equal((await h.store.createPersonalBot(scope, "Changed draft", "star:amber", "bow")).ok, false);
  const retry = await h.store.saveCreatedBotSettings(scope, intent.operationId, new AbortController().signal, () => true);
  assert.equal(retry.botId, botId);
  assert.equal(h.mutations.length, 1);
  assert.equal(h.store.getSnapshot().active, null);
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

const botId = "personal_created";
const prompt = "先给结论。\n说话温和。";

async function creation(t, { state = "ready", unknown, instructions = prompt, accessory = null, storage } = {}) {
  let item;
  const h = await harness(t, { storage, mutate(mutation, directory) {
    item = { nodeId, botId, state, revision: 1, displayName: mutation.displayName, avatar: mutation.avatar, operationId: mutation.operationId };
    if (unknown) return unknown(mutation, item);
    directory.bots = [item];
    directory.creation = { limit: 1, used: 1, available: false };
    return { ok: true, value: item };
  } });
  const { store } = h;
  await waitFor(() => store.getSnapshot().personal.status === "ready");
  const { scope } = store.getSnapshot().personal;
  const result = await store.createPersonalBot(scope, " Whale ", "whale:blue", accessory, instructions);
  await waitFor(() => !store.getSnapshot().personal.refreshing);
  const calls = [];
  const settings = { revision: 6, instructions: "", personaPreset: "expert", memoryEnabled: false, disabledSkillIds: ["note"] };
  h.account.listBots = async () => ({ ok: true, value: { supported: true, bots: [{
    nodeId, nodeDisplayName: "Node", grantEpoch: 2, role: "user", presence: "online", presenceValidForMs: 30_000,
    bot: { botId, displayName: "Whale", avatar: "whale:blue", description: "", capabilityPacks: ["core"],
      status: "enabled", definitionRevision: 1, allowedModels: ["deepseek-chat"] },
  }] } });
  const fixture = {
    ...h, scope, item, result, calls, settings,
    caps: [BOT_CAP_CORE, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_AGENT_PROFILE],
    save: (signal = new AbortController().signal, current = () => true) => store.saveCreatedBotSettings(scope, item.operationId, signal, current),
    receive: async next => {
      h.setDirectory({ schemaVersion: 1, creation: null, bots: [next] });
      await store.refreshPersonalDirectory();
    },
  };
  // Keep the real openBot, authorization checks and settings parsers, substituting the network dial only.
  store.dialActiveBot = async () => {
    const active = store.getSnapshot().active;
    assert.deepEqual([active.nodeId, active.botId], [nodeId, botId]);
    const context = { nodeId, botId, accountId, registrationId, authEpoch: { registration: 1, botGrant: 2 },
      negotiatedCaps: fixture.caps, agentProfile: fixture.caps.includes(BOT_CAP_AGENT_PROFILE) };
    store.connection = { context, generation: h.account.currentGeneration(), isOpen: () => true, close() {}, setHeartbeatEnabled() {},
      async rpc(method, payload) {
        calls.push([method, payload]);
        if (method === "bot/personal/settings/get") {
          await fixture.onRead?.();
          return settings;
        }
        assert.equal(method, "bot/personal/settings/set");
        assert.deepEqual(parseBotPersonalSettingsSetArgs(payload), payload);
        if (fixture.onWrite) return fixture.onWrite(payload);
        return { ...settings, revision: settings.revision + 1, instructions: payload.instructions };
      },
    };
    store.updateActive(a => ({ ...a, context, connectionState: "connected", offlineReadOnly: false }));
  };
  return fixture;
}

test("blank instructions do not create a second step or change the create request", async t => {
  const h = await creation(t, { instructions: "  \n\t" });
  assert.equal(h.result.ok, true);
  assert.deepEqual(h.mutations, [{ type: "create", operationId: h.item.operationId, displayName: "Whale", avatar: "whale:blue" }]);
  assert.equal(h.store.getSnapshot().personal.createIntent, null);
  assert.equal(await h.save(), "stale");
  assert.deepEqual(h.calls, []);
});

test("create waits for its own ready Bot then patches only instructions at the fresh settings revision", async t => {
  const h = await creation(t, { state: "preparing", accessory: "bow" });
  const pending = h.store.getSnapshot().personal;
  assert.equal(canCreatePersonalBot(pending), false);
  assert.equal(showsHomeCreateButton(botCreateOptions(pending, null)), true);
  assert.equal(homeCreateButtonLabel(botCreateOptions(pending, null)), "继续保存性格提示");
  assert.deepEqual(h.mutations, [{ type: "create", operationId: h.item.operationId, displayName: "Whale", avatar: "whale:blue" }]);
  const save = h.save();
  assert.equal(await h.save(), "stale");
  assert.equal((await h.store.createPersonalBot(h.scope, "Other", "wave:teal")).ok, false);
  assert.equal(h.store.getSnapshot().active, null);
  await h.receive({ ...h.item, state: "ready" });
  assert.equal((await save).botId, botId);
  assert.deepEqual(h.calls, [["bot/personal/settings/get", {}], ["bot/personal/settings/set", { expectedRevision: 6, instructions: prompt }]]);
  assert.equal(h.mutations.length, 1);
  assert.equal(h.store.getSnapshot().personal.createIntent, null);
});

test("lost create receipt reconciles by operation ID only and preserves the memory-only draft", async t => {
  const h = await creation(t, { unknown: () => ({ ok: false, error: "invalid-response", recoverable: false }) });
  await h.receive({ ...h.item, botId: "other", operationId: "other" });
  assert.equal(h.store.getSnapshot().personal.createIntent.target, undefined);
  await h.receive(h.item);
  assert.equal(h.store.getSnapshot().personal.createIntent.target.botId, botId);
  assert.equal((await h.save()).botId, botId);
  assert.equal(h.calls[1][1].instructions, prompt);
  assert.equal(h.mutations.length, 1);
});

test("a mismatched receipt cannot retarget the prompt and continuing the original request keeps its payload", async t => {
  const h = await creation(t, { unknown: (_, item) => ({ ok: true, value: { ...item, operationId: "other", botId: "other" } }) });
  assert.equal(h.result.error, "invalid-response");
  assert.equal(await h.save(), "stale");
  await h.store.createPersonalBot(h.scope, "other", "wave:teal", "cape", "other instructions");
  assert.deepEqual(h.mutations[1], h.mutations[0]);
  assert.equal(h.store.getSnapshot().personal.createIntent.instructions, prompt);
  assert.deepEqual(h.calls, []);
});

test("settings conflict retains the draft and explicit retry uses the new revision without another create", async t => {
  const h = await creation(t);
  h.onWrite = () => { throw new BotError("personal/settings-conflict"); };
  assert.equal(await h.save(), "conflict");
  assert.equal(h.store.getSnapshot().personal.createIntent.instructions, prompt);
  h.settings.revision = 9;
  h.onWrite = null;
  h.store.updateCreatedBotInstructions(h.scope, h.item.operationId, "新稿");
  assert.equal((await h.save()).botId, botId);
  assert.deepEqual(h.calls.slice(-2), [["bot/personal/settings/get", {}], ["bot/personal/settings/set", { expectedRevision: 9, instructions: "新稿" }]]);
  assert.equal(h.mutations.length, 1);
});

test("lost settings acknowledgement is verified by rereading, without repeating an applied write", async t => {
  const h = await creation(t);
  h.onWrite = () => { h.settings.revision++; h.settings.instructions = prompt; throw new Error("offline"); };
  assert.equal(await h.save(), "unknown");
  assert.equal(h.store.getSnapshot().personal.createIntent.instructions, prompt);
  assert.equal((await h.save()).botId, botId);
  assert.deepEqual(h.calls.map(([method]) => method.split("/").pop()), ["get", "set", "get"]);
  assert.equal(h.mutations.length, 1);
});

test("a failed local decoration write after acceptance only retries the decoration and instructions", async t => {
  const storage = memoryStore();
  const set = storage.set;
  storage.set = async (key, value) => {
    if (key.endsWith(".appearance")) throw new Error("full");
    await set(key, value);
  };
  const h = await creation(t, { storage, accessory: "bow" });
  assert.equal(h.result.ok, true);
  assert.equal(h.store.getSnapshot().personal.createIntent.target.retryAccessory, true);
  assert.equal(await h.save(), "accessory");
  assert.deepEqual(h.calls, []);
  storage.set = set;
  assert.equal((await h.save()).botId, botId);
  assert.equal(h.mutations.length, 1);
  const prefs = getBotHomePrefsStore(storage, h.session);
  assert.equal(botAppearancePreference(await prefs.load(), botPrefKey(nodeId, botId)).accessory, "bow");
});

test("malformed settings acknowledgements retain the prompt, a changed Bot grant retires it", async t => {
  const h = await creation(t);
  h.onWrite = () => ({ revision: 7, instructions: "different" });
  assert.equal(await h.save(), "unknown");
  assert.equal(h.store.getSnapshot().personal.createIntent.instructions, prompt);
  h.onWrite = () => ({ revision: 6, instructions: prompt });
  assert.equal(await h.save(), "unknown");
  assert.equal(h.store.getSnapshot().personal.createIntent.target.grantEpoch, 2);
  const list = await h.account.listBots();
  list.value.bots[0].grantEpoch++;
  h.account.listBots = async () => list;
  await h.store.refreshDirectory();
  assert.equal(h.store.getSnapshot().personal.createIntent, null);
  assert.equal(await h.save(), "stale");
  assert.equal(h.mutations.length, 1);
});

test("a failed read retains the draft and retry never posts an empty override", async t => {
  const h = await creation(t);
  h.onRead = () => { throw new Error("offline"); };
  assert.equal(await h.save(), "offline");
  assert.equal(h.store.getSnapshot().personal.createIntent.instructions, prompt);
  h.store.updateCreatedBotInstructions(h.scope, h.item.operationId, "  ");
  assert.equal(await h.save(), "invalid");
  h.store.updateCreatedBotInstructions(h.scope, h.item.operationId, null);
  assert.equal(h.store.getSnapshot().personal.createIntent, null);
  assert.deepEqual(h.calls, [["bot/personal/settings/get", {}]]);
  assert.equal(h.mutations.length, 1);
});

test("a lagging or offline personal directory blocks settings but keeps the original Bot and draft", async t => {
  const h = await creation(t);
  const list = h.account.listPersonalBots;
  await h.receive({ ...h.item, botId: "different", operationId: "different" });
  assert.equal(await h.save(), "unavailable");
  h.account.listPersonalBots = async () => ({ ok: false, error: "network", recoverable: true });
  await h.store.refreshPersonalDirectory();
  assert.equal(await h.save(), "offline");
  assert.equal(h.store.getSnapshot().personal.createIntent.instructions, prompt);
  assert.equal(h.store.getSnapshot().personal.createIntent.target.botId, botId);
  assert.deepEqual(h.calls, []);
  h.account.listPersonalBots = list;
  await h.receive(h.item);
  assert.equal((await h.save()).botId, botId);
  assert.equal(h.mutations.length, 1);
});

test("a directory receipt that precedes a lost mutation response completes the same operation", async t => {
  const reply = Promise.withResolvers();
  const h = await harness(t, { mutate: () => reply.promise });
  await waitFor(() => h.store.getSnapshot().personal.status === "ready");
  const scope = h.store.getSnapshot().personal.scope;
  const creating = h.store.createPersonalBot(scope, "鲸", "whale:blue", null, prompt);
  await waitFor(() => h.mutations.length === 1);
  const item = { nodeId, botId, displayName: "鲸", avatar: "whale:blue", operationId: h.mutations[0].operationId, state: "ready", revision: 1 };
  h.setDirectory({ schemaVersion: 1, creation: null, bots: [item] });
  await h.store.refreshPersonalDirectory();
  reply.resolve({ ok: false, error: "network", recoverable: true });
  assert.deepEqual(await creating, { ok: true, value: item });
  assert.equal(h.store.getSnapshot().personal.createIntent.target.botId, botId);
  assert.equal(h.store.getSnapshot().personal.createIntent.instructions, prompt);
  assert.equal(h.mutations.length, 1);
});

test("legacy settings enforce the negotiated limit and unsupported nodes never receive a write", async t => {
  const h = await creation(t, { instructions: "字".repeat(BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS + 1) });
  h.caps = [BOT_CAP_CORE];
  assert.equal(await h.save(), "unsupported");
  h.caps.push(BOT_CAP_PERSONAL_SETTINGS);
  assert.equal(await h.save(), "too-long");
  assert.deepEqual(h.calls, []);
  h.store.updateCreatedBotInstructions(h.scope, h.item.operationId, "短稿");
  assert.equal((await h.save()).botId, botId);
  assert.deepEqual(h.calls[1][1], { expectedRevision: 6, instructions: "短稿" });
});

test("leaving during preparation cancels the attempt and returning can resume just the settings", async t => {
  const h = await creation(t, { state: "preparing" });
  const controller = new AbortController();
  const saving = h.save(controller.signal);
  controller.abort();
  assert.equal(await saving, "stale");
  await h.receive({ ...h.item, state: "ready" });
  assert.deepEqual(h.calls, []);
  assert.equal(h.store.getSnapshot().personal.createIntent.instructions, prompt);
  assert.equal((await h.save()).botId, botId);
  assert.equal(h.mutations.length, 1);
});

for (const change of ["route", "generation", "registration", "account", "logout", "disabled", "revoke"]) {
  test(`changing ${change} while reading prevents the settings write`, async t => {
    const h = await creation(t);
    let current = true;
    h.onRead = async () => {
      if (change === "route") current = false;
      if (change === "generation") h.bumpGeneration();
      if (change === "registration") h.store.confirmRegistration({ registrationId, epoch: 2 });
      if (change === "account") {
        h.account.getAuthorizedSession = () => ({ ...h.session, accountId: "other", loginSessionId: "new" });
        h.store.syncSession();
      }
      if (change === "logout") { h.account.getAuthorizedSession = () => null; h.store.syncSession(); }
      if (change === "disabled") await h.receive({ ...h.item, state: "disabled" });
      if (change === "revoke") h.store.handleRevoked(nodeId, botId, h.store.sessionGeneration, "grant_revoked");
    };
    assert.equal(typeof await h.save(undefined, () => current), "string");
    assert.deepEqual(h.calls, [["bot/personal/settings/get", {}]]);
    const draft = h.store.getSnapshot().personal.createIntent;
    if (change === "route" || change === "generation") assert.equal(draft.instructions, prompt);
    else assert.equal(draft, null);
  });
}

test("humanizeBotRpcError translates account quota, model, and permission errors clearly", () => {
  assert.match(humanizeBotRpcError("turn/quota-exceeded", "raw"), /UTC 00:00/);
  assert.match(humanizeBotRpcError("turn/model-not-allowed", "raw"), /未分配/);
  assert.match(humanizeBotRpcError("search/quota-exceeded", "raw"), /搜索/);
  assert.match(humanizeBotRpcError("schedule/quota-exceeded", "raw"), /定时任务/);
  assert.match(humanizeBotRpcError("schedule/interval-too-short", "raw"), /最小间隔/);
  assert.match(humanizeBotRpcError("capability/unavailable", "raw"), /未对当前账号开放/);
  assert.equal(humanizeBotRpcError("unknown/code", "fallback text"), "fallback text");
});
