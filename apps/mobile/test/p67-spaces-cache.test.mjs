/**
 * P7 review follow-ups (L-F6 App part, L-F9): the offline Bot cache records which spaces a cached topic holds and
 * retires that topic's history and title when a space disappears, changes revision or is denied; a refused
 * `bot/history` clears the topic on screen; the main topic never binds a space.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { BOT_SPACE_UNAVAILABLE_TEXT } from "../src/store/bot-store.ts";
import { BotCache } from "../src/store/bot-cache.ts";
import { createTaskHarness, waitFor } from "./support/bot-task-harness.mjs";
import { SPACES_CAPS, SPACES_MARKERS, SPACE_PERSONAL, SPACE_TECH, newSpacesState, spacesNode } from "./support/bot-spaces-node.mjs";

const spacesOf = h => h.store.spaces.getSnapshot();
const sends = h => h.rpcCalls.filter(c => c.method === "bot/turn/send");

async function openSpaces(t, state = newSpacesState()) {
  const h = await createTaskHarness(t, {
    caps: SPACES_CAPS,
    markers: SPACES_MARKERS,
    handle: spacesNode(state),
    history: threadId => state.messages[threadId] ?? [],
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected" && h.store.getSnapshot().active.historyLoaded);
  await waitFor(() => spacesOf(h).loaded);
  await h.store.refreshThreads();
  return { h, state };
}

async function send(h, text) {
  const res = await h.store.sendMessage(text);
  assert.equal(res.ok, true, JSON.stringify(res));
  await waitFor(() => h.store.getSnapshot().active.inFlightRequest === null && h.store.getSnapshot().active.streaming === null);
  return res;
}

/** Send a temporary-space message on the main topic and wait until its history and space record are cached. */
async function cacheMainWithSpace(h, spaceId = SPACE_PERSONAL) {
  assert.equal(h.store.spaces.choose(spaceId).value.mode, "temporary");
  const res = await send(h, "个人内容");
  await waitFor(() => (h.cache.getThreadSpaces(h.nodeId, h.botId).thr_main ?? []).some(s => s.spaceId === spaceId));
  await h.store.reconnectActive();
  await waitFor(() => h.cache.getActiveHistory(h.nodeId, h.botId)?.messages.some(m => m.messageId === `user:${res.turnId}`));
  await waitFor(() => spacesOf(h).loaded && h.store.getSnapshot().active.connectionState === "connected");
  await h.store.refreshThreads();
  await waitFor(() => h.cache.getActiveThreads(h.nodeId, h.botId)?.threads.length === 2);
  return res;
}

test("the main topic never offers binding, even while empty; only a temporary choice", async t => {
  const state = newSpacesState({ messages: { thr_main: [] } });
  const { h } = await openSpaces(t, state);
  assert.equal(h.store.getSnapshot().active.messages.length, 0);
  assert.equal(h.store.spaces.bindable("thr_main"), false);
  assert.equal(h.store.spaces.choose(SPACE_PERSONAL).value.mode, "temporary");
  const created = await h.store.createThread("新话题");
  await waitFor(() => spacesOf(h).threadId === created.threadId && spacesOf(h).loaded);
  assert.equal(h.store.spaces.bindable(created.threadId), true);
  assert.equal(h.store.spaces.choose(SPACE_PERSONAL).value.mode, "bind");
});

test("cached topics record their spaces; a space that disappears retires the topic's history and title", async t => {
  const { h, state } = await openSpaces(t);
  await cacheMainWithSpace(h);
  assert.deepEqual(h.cache.getThreadSpaces(h.nodeId, h.botId).thr_main, [{ spaceId: SPACE_PERSONAL, revision: 1 }]);
  state.items = state.items.filter(item => item.spaceId !== SPACE_PERSONAL);
  await h.store.spaces.list();
  assert.equal(h.cache.getActiveHistory(h.nodeId, h.botId), null, "main history removed");
  assert.deepEqual(h.cache.getActiveThreads(h.nodeId, h.botId).threads.map(th => th.threadId), ["thr_second"], "title removed");
  assert.deepEqual(h.cache.getThreadSpaces(h.nodeId, h.botId), {});
  await h.cache.flush();
  const reloaded = new BotCache(h.storage);
  await reloaded.init(h.session);
  assert.equal(reloaded.getActiveHistory(h.nodeId, h.botId), null, "offline open after a restart shows nothing of it");
  assert.equal(JSON.stringify(h.storage.map.get("dsh-mobile.bot.cache.v1") ?? "").includes("个人内容"), false);
});

test("a changed space revision retires the cached topic; an unchanged list keeps it", async t => {
  const { h, state } = await openSpaces(t);
  await cacheMainWithSpace(h, SPACE_TECH);
  await h.store.spaces.list();
  assert.ok(h.cache.getActiveHistory(h.nodeId, h.botId), "same revision keeps the cache");
  state.items.find(item => item.spaceId === SPACE_TECH).revision = 2;
  await h.store.spaces.list();
  assert.equal(h.cache.getActiveHistory(h.nodeId, h.botId), null);
});

test("a scope-level denial retires the cached space topics", async t => {
  const { h, state } = await openSpaces(t);
  await cacheMainWithSpace(h);
  state.denied = true;
  assert.equal((await h.store.spaces.loadMemory("global")).code, "permission/denied");
  assert.equal(h.cache.getActiveHistory(h.nodeId, h.botId), null);
  assert.deepEqual(h.cache.getActiveThreads(h.nodeId, h.botId).threads.map(th => th.threadId), ["thr_second"]);
});

test("logout and account switch clear the cached topics and their space records", async t => {
  const { h } = await openSpaces(t);
  await cacheMainWithSpace(h);
  h.store.invalidate();
  assert.equal(h.cache.getActiveHistory(h.nodeId, h.botId), null);
  assert.deepEqual(h.cache.getThreadSpaces(h.nodeId, h.botId), {});
  assert.deepEqual(h.cache.getSnapshot().bots, []);
});

test("a refused bot/history clears the topic's in-memory messages and says the space is unavailable", async t => {
  const state = newSpacesState({ messages: {
    thr_main: [{ messageId: "user:turn_old", role: "user", text: "旧消息", createdAt: 1_000 }],
    thr_second: [{ messageId: "user:turn_s", role: "user", text: "个人空间旧内容", createdAt: 1_000 }],
  } });
  const { h } = await openSpaces(t, state);
  assert.equal(await h.store.selectThread("thr_second"), true);
  await waitFor(() => h.store.getSnapshot().active.messages.some(m => m.text === "个人空间旧内容"));
  assert.equal(await h.store.selectThread("thr_main"), true);
  state.denyHistory = new Set(["thr_second"]);
  assert.equal(await h.store.selectThread("thr_second"), false);
  const active = h.store.getSnapshot().active;
  assert.equal(active.activeThreadId, "thr_second");
  assert.deepEqual(active.messages, []);
  assert.equal(active.lastError, BOT_SPACE_UNAVAILABLE_TEXT);
  assert.equal(spacesOf(h).items.length, 0, "space caches wiped too");

  // The in-memory topic cache no longer offers the old messages when coming back.
  state.denyHistory = new Set();
  await h.store.selectThread("thr_main");
  state.denyHistory = new Set(["thr_second"]);
  const switching = h.store.selectThread("thr_second");
  assert.equal(h.store.getSnapshot().active.messages.some(m => m.text === "个人空间旧内容"), false);
  await switching;
  assert.equal(sends(h).length, 0);
});

test("a refused main-topic history on (re)connect clears the cached main messages", async t => {
  const { h, state } = await openSpaces(t);
  await cacheMainWithSpace(h);
  state.denyHistory = new Set(["thr_main"]);
  await h.store.reconnectActive();
  await waitFor(() => h.store.getSnapshot().active.lastError === BOT_SPACE_UNAVAILABLE_TEXT);
  assert.deepEqual(h.store.getSnapshot().active.messages, []);
  assert.equal(h.cache.getActiveHistory(h.nodeId, h.botId), null);
});

test("BotCache keeps valid space records across a reload and fails closed on corrupt ones", async () => {
  const session = {
    platformId: "plat", platformOrigin: "https://p.example.com", accountId: "acc_1", loginSessionId: "ls_1",
    deviceId: "dev_1", deviceKeyFingerprint: "f".repeat(64), username: "u", displayName: "U", role: "user",
    accessExpiresAt: Date.now() + 60_000, absoluteExpiresAt: Date.now() + 60_000,
  };
  const map = new Map();
  const storage = { map, async get(k) { return map.get(k) ?? null; }, async set(k, v) { map.set(k, v); }, async delete(k) { map.delete(k); } };
  const cache = new BotCache(storage);
  await cache.init(session);
  const registration = { registrationId: "reg_1", epoch: 1 };
  cache.confirmRegistration(registration);
  const scope = { ...session, registrationId: "reg_1", registrationEpoch: 1, nodeId: "bn_" + "a".repeat(32), botId: "mybot", botGrantEpoch: 1 };
  cache.recordHistory(scope, [{ messageId: "user:t1", role: "user", text: "个人", createdAt: 1 }], false, undefined, "thr_main");
  cache.recordThreadSpace(scope, "thr_main", SPACE_PERSONAL, 0);
  await cache.flush();
  const again = new BotCache(storage);
  await again.init(session);
  assert.deepEqual(again.getThreadSpaces(scope.nodeId, scope.botId), { thr_main: [{ spaceId: SPACE_PERSONAL, revision: 0 }] });
  assert.deepEqual(again.reconcileThreadSpaces(scope.nodeId, scope.botId, [{ spaceId: SPACE_PERSONAL, revision: 4 }]), [], "unknown revision adopts");
  assert.deepEqual(again.getThreadSpaces(scope.nodeId, scope.botId).thr_main, [{ spaceId: SPACE_PERSONAL, revision: 4 }]);
  await again.flush();

  const raw = JSON.parse(map.get("dsh-mobile.bot.cache.v1"));
  raw.bots[0].threadSpaces = { thr_main: [{ spaceId: "bad id", revision: 1 }] };
  map.set("dsh-mobile.bot.cache.v1", JSON.stringify(raw));
  const corrupt = new BotCache(storage);
  await corrupt.init(session);
  assert.equal(corrupt.getActiveHistory(scope.nodeId, scope.botId), null, "unreadable space record drops the guarded history");
});
