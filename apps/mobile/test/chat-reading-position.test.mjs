import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
  CHAT_READING_LIMITS, chatReadingScopeKey, emptyChatReadingState, normalizeChatReadingState,
  getChatReadingRepository, chatRowAnchor, findChatReadingAnchor, planChatReadingRestore,
  isChatReadingRowExpanded, chatReadingHasNewContent,
} from "../src/chat/reading-position.ts";
import { buildChatRows } from "../src/chat/reducer.ts";

function memory() {
  const values = new Map();
  return { values, get: async (key) => values.get(key) ?? null,
    set: async (key, value) => { values.set(key, value); }, delete: async (key) => { values.delete(key); },
    keys: async () => [...values.keys()] };
}
const scope = (hostId = "host", bindingId = "binding", sessionId = "session") => ({ hostId, bindingId, sessionId });
const tool = (id, seq, status = "done") => ({ kind: "tool", id, seq, callId: id, toolName: "read", status });
const reply = (id, seq) => ({ kind: "assistant", id, seq, text: "private message body", time: 0 });
const reading = (anchor, patch = {}) => ({ ...emptyChatReadingState(), following: false, anchor, latestSeq: 100, ...patch });

test("scope keys isolate every host, binding and session without separator collisions", async () => {
  const store = memory();
  const repo = getChatReadingRepository(store);
  assert.equal(repo, getChatReadingRepository(store));
  const scopes = [scope(), scope("host2"), scope("host", "binding2"), scope("host", "binding", "session2"), scope("a:b", "c"), scope("a", "b:c")];
  assert.equal(new Set(scopes.map(chatReadingScopeKey)).size, scopes.length);
  await Promise.all(scopes.map((key, index) => repo.save(key, { ...emptyChatReadingState(), expandedRows: [`row-${index}`] })));
  for (const [index, key] of scopes.entries()) assert.deepEqual((await repo.get(key)).expandedRows, [`row-${index}`]);
});

test("durable anchor survives single tool becoming a group and older history merging a tool group", () => {
  const single = buildChatRows({ items: [tool("b", 2)] }, []);
  const anchor = chatRowAnchor(single[0]);
  const expanded = new Set(["tool-group:b"]);
  const merged = buildChatRows({ items: [tool("a", 1), tool("b", 2), tool("c", 3)] }, []);
  assert.equal(findChatReadingAnchor(merged, anchor), 0);
  assert.equal(isChatReadingRowExpanded(merged[0], expanded), true);
  assert.deepEqual(planChatReadingRestore(reading(anchor), merged, true, 0), { kind: "row", index: 0 });
  const pending = [{ key: "streaming", kind: "streaming", text: "private" }, { key: "pending:p", kind: "pending", card: { pendingId: "p" } }];
  assert.ok(pending.every((row) => chatRowAnchor(row) === null));
});

test("cold restore stops after three pages and exposes explicit continuation", () => {
  const anchor = chatRowAnchor(buildChatRows({ items: [reply("old", 10)] }, [])[0]);
  const rows = buildChatRows({ items: [reply("latest", 100)] }, []);
  for (let page = 0; page < CHAT_READING_LIMITS.autoPages; page++) {
    assert.deepEqual(planChatReadingRestore(reading(anchor), rows, true, page), { kind: "load" });
  }
  assert.deepEqual(planChatReadingRestore(reading(anchor), rows, true, 3), { kind: "paused" });
  assert.deepEqual(planChatReadingRestore(reading(anchor), rows, false, 0), { kind: "unavailable" });
  const compacted = buildChatRows({ items: [reply("before", 1), reply("after", 20)] }, []);
  assert.deepEqual(planChatReadingRestore(reading(anchor), compacted, true, 0), { kind: "unavailable" });
  assert.deepEqual(planChatReadingRestore(emptyChatReadingState(), rows, true, 0), { kind: "bottom" });
});

test("reading history flags new rows or stream changes, while older pagination and following stay quiet", () => {
  const state = reading({ rowKey: "item:assistant:old", itemId: "old", seq: 10 });
  assert.equal(chatReadingHasNewContent(state, 101), true);
  assert.equal(chatReadingHasNewContent(state, 100, true), true);
  assert.equal(chatReadingHasNewContent(state, 100), false);
  assert.equal(chatReadingHasNewContent(state, 99), false);
  assert.equal(chatReadingHasNewContent({ ...state, following: true }, 101, true), false);
});

test("persisted records whitelist metadata, validate corrupt values and cap expanded rows", async () => {
  const store = memory();
  const repo = getChatReadingRepository(store);
  const anchor = { rowKey: "item:assistant:old", itemId: "old", seq: 10, text: "secret anchor text" };
  await repo.save(scope(), { ...reading(anchor), text: "secret body", expandedRows: [...Array(80)].map((_, i) => `tool-group:${i}`) });
  const json = [...store.values.values()][0];
  assert.ok(!json.includes("secret"));
  const saved = await repo.get(scope());
  assert.equal(saved.expandedRows.length, 64);
  assert.deepEqual(saved.anchor, { rowKey: "item:assistant:old", itemId: "old", seq: 10 });
  assert.deepEqual(normalizeChatReadingState({ following: "false", anchor: { rowKey: "x", itemId: "y", seq: NaN }, latestSeq: -1, expandedRows: [null, "ok", "ok", ""] }),
    { following: true, anchor: null, latestSeq: null, expandedRows: ["ok"] });
  store.values.set("positions", "{bad JSON");
  assert.equal(await repo.get(scope()), null);
  await repo.save(scope(), emptyChatReadingState());
  assert.ok(await repo.get(scope()));
});

test("repository serializes concurrent writes, bounds sessions and evicts least recently saved", async () => {
  const store = memory();
  const repo = getChatReadingRepository(store);
  await Promise.all([...Array(70)].map((_, i) => repo.save(scope("host", "binding", `session${i}`), emptyChatReadingState())));
  assert.equal(JSON.parse(store.values.get("positions")).entries.length, 64);
  assert.equal(await repo.get(scope("host", "binding", "session0")), null);
  assert.ok(await repo.get(scope("host", "binding", "session69")));
  const expandedRows = [...Array(64)].map((_, i) => "界".repeat(500) + i);
  await Promise.all([...Array(3)].map((_, i) => repo.save(scope("host", "binding", `large${i}`), { ...emptyChatReadingState(), expandedRows })));
  const encoded = store.values.get("positions");
  assert.ok(Buffer.byteLength(encoded) <= CHAT_READING_LIMITS.bytes);
  assert.ok(await repo.get(scope("host", "binding", "large2")));
});

test("forget binding deletes its records and blocks late cleanup/debounce resurrection", async () => {
  const store = memory();
  const repo = getChatReadingRepository(store);
  const first = repo.save(scope(), reading(null));
  const other = repo.save(scope("host", "other-binding"), emptyChatReadingState());
  const removal = repo.removeBinding("host", "binding");
  const late = repo.save(scope(), reading(null));
  await Promise.all([first, other, removal, late]);
  assert.equal(await repo.get(scope()), null);
  assert.ok(await repo.get(scope("host", "other-binding")));
  const entries = JSON.parse(store.values.get("positions")).entries;
  assert.ok(entries.every((entry) => entry.scope.bindingId !== "binding"));
  await repo.removeBinding("host", "other-binding");
  assert.equal(store.values.size, 0);
});

test("a failed storage operation does not poison the serialization queue", async () => {
  const store = memory();
  const set = store.set;
  let fail = true;
  store.set = async (...args) => { if (fail) { fail = false; throw new Error("disk full"); } return set(...args); };
  const repo = getChatReadingRepository(store);
  await assert.rejects(repo.save(scope(), emptyChatReadingState()), /disk full/);
  await repo.save(scope(), emptyChatReadingState());
  assert.ok(await repo.get(scope()));
});

// Run the real lifecycle hook with a minimal React/native boundary. No RN layout is simulated.
const bridgeKey = "__chatReadingHookTest";
globalThis[bridgeKey] = {};
const stub = `
  const bridge = globalThis.${bridgeKey};
  export const useState = (...args) => bridge.runtime.useState(...args);
  export const useMemo = (...args) => bridge.runtime.useMemo(...args);
  export const useRef = (...args) => bridge.runtime.useRef(...args);
  export const useEffect = (...args) => bridge.runtime.useEffect(...args);
  export const AppState = { addEventListener(_name, listener) {
    bridge.listeners.add(listener); return { remove() { bridge.listeners.delete(listener); } };
  } };
`;
const hookBoundary = registerHooks({
  resolve(specifier, context, next) {
    if (["react", "react-native"].includes(specifier) && context.parentURL?.endsWith("useChatReadingPosition.ts")) {
      return { url: "data:text/javascript," + encodeURIComponent(stub), shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { useChatReadingPosition } = await import("../src/ui/hooks/useChatReadingPosition.ts");
hookBoundary.deregister();

function hookFixture(options) {
  const slots = [];
  let cursor = 0;
  let changed = true;
  let effects = [];
  const bridge = globalThis[bridgeKey];
  bridge.listeners = new Set();
  const same = (a, b) => a && b && a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
  bridge.runtime = {
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, (value) => {
        slots[index].value = typeof value === "function" ? value(slots[index].value) : value; changed = true;
      }];
    },
    useMemo(factory, deps) {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { value: factory(), deps };
      return slots[index].value;
    },
    useRef(value) { return this.useMemo(() => ({ current: value }), []); },
    useEffect(effect, deps) {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].deps, deps)) {
        const old = slots[index];
        slots[index] = { deps, cleanup: old?.cleanup };
        effects.push(() => { old?.cleanup?.(); slots[index].cleanup = effect(); });
      }
    },
  };
  const fixture = {
    options, value: null, scrolls: [],
    render() {
      let count = 0;
      do {
        if (count++ > 40) throw new Error("hook render loop");
        changed = false; cursor = 0; effects = [];
        fixture.value = useChatReadingPosition(fixture.options);
        fixture.value.listRef.current = {
          scrollToIndex: (value) => fixture.scrolls.push({ index: value.index }),
          scrollToOffset: (value) => fixture.scrolls.push({ offset: value.offset }),
        };
        for (const effect of effects) effect();
      } while (changed);
      return fixture.value;
    },
    async settle() { for (let i = 0; i < 4; i++) { await new Promise(setImmediate); fixture.render(); } },
    background() { for (const listener of bridge.listeners) listener("background"); },
    unmount() { for (const slot of slots) slot.cleanup?.(); },
  };
  fixture.render();
  return fixture;
}
function hookOptions(storage, rows) {
  return { scope: scope(), storage, rows, latestSeq: 100, streamToken: "none", historyReady: true,
    hasMore: true, loadingHistory: false, loadOlderHistory: async () => {}, online: true };
}

test("real reading hook bounds cold paging, pauses on no progress and retries explicitly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = memory();
  const anchor = { rowKey: "item:assistant:old", itemId: "old", seq: 1 };
  await getChatReadingRepository(store).save(scope(), reading(anchor));
  const options = hookOptions(store, buildChatRows({ items: [reply("latest", 100)] }, []));
  let pages = 0;
  let fixture;
  options.loadOlderHistory = async () => {
    pages++;
    fixture.options = { ...fixture.options, rows: buildChatRows({ items: [reply(`older${pages}`, 100 - pages), reply("latest", 100)] }, []) };
  };
  fixture = hookFixture(options);
  t.after(() => fixture.unmount());
  await fixture.settle();
  assert.equal(pages, 3);
  assert.equal(fixture.value.status, "paused");
  assert.deepEqual(fixture.scrolls, []);
  fixture.options.loadOlderHistory = async () => { pages++; };
  fixture.value.retryRestore(); fixture.render(); await fixture.settle();
  assert.equal(pages, 4);
  assert.equal(fixture.value.status, "paused");
});

test("real reading hook preserves history during updates and persists anchor/expansion on background", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = memory();
  const rows = buildChatRows({ items: [reply("old", 10), tool("a", 99), tool("b", 100)] }, []);
  const fixture = hookFixture(hookOptions(store, rows));
  t.after(() => fixture.unmount());
  await fixture.settle();
  assert.equal(fixture.value.status, "ready");
  fixture.value.onViewableItemsChanged({ viewableItems: [{ item: rows[1], index: 1, isViewable: true }] });
  fixture.value.onScroll({ nativeEvent: { contentOffset: { y: 300 } } }); fixture.render();
  const initialScrolls = fixture.scrolls.length;
  fixture.value.toggleRow(rows[0].key); fixture.render();
  fixture.options = { ...fixture.options, latestSeq: 101, rows: buildChatRows({ items: [reply("old", 10), tool("a", 99), tool("b", 100), reply("new", 101)] }, []) };
  fixture.render(); fixture.value.onContentSizeChange();
  assert.equal(fixture.value.following, false);
  assert.equal(fixture.value.unread, true);
  assert.equal(fixture.scrolls.length, initialScrolls);
  fixture.background(); await fixture.settle();
  const saved = await getChatReadingRepository(store).get(scope());
  assert.equal(saved.anchor.itemId, "old");
  assert.deepEqual(saved.expandedRows, ["tool-group:a"]);
  fixture.value.goToBottom(); fixture.render();
  assert.equal(fixture.value.following, true);
  assert.equal(fixture.value.unread, false);
  assert.deepEqual(fixture.scrolls.at(-1), { offset: 0 });
});

test("real reading hook restores a loaded anchor, bounds measurement failures and isolates scope changes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = memory();
  const rows = buildChatRows({ items: [reply("old", 10), reply("latest", 100)] }, []);
  await getChatReadingRepository(store).save(scope(), reading(chatRowAnchor(rows[1])));
  const fixture = hookFixture(hookOptions(store, rows));
  t.after(() => fixture.unmount());
  await fixture.settle();
  assert.deepEqual(fixture.scrolls, [{ index: 1 }]);
  for (let i = 0; i < 3; i++) {
    fixture.value.onScrollToIndexFailed({ index: 1, averageItemLength: 100, highestMeasuredFrameIndex: 0 });
    t.mock.timers.tick(140); fixture.render();
  }
  assert.equal(fixture.value.status, "retry");
  fixture.options = { ...fixture.options, scope: scope("other-host") };
  fixture.render(); await fixture.settle();
  assert.equal(fixture.value.status, "ready");
  assert.equal(fixture.value.following, true);
  assert.equal(fixture.value.expandedRows.size, 0);
});

test("forget orders already submitted saves before deletion and rejects saves submitted afterwards", async () => {
  const store = memory();
  const operations = [];
  const set = store.set;
  const remove = store.delete;
  store.set = async (...args) => { operations.push("save"); await set(...args); };
  store.delete = async (...args) => { operations.push("delete"); await remove(...args); };
  const repo = getChatReadingRepository(store);
  const save = repo.save(scope(), emptyChatReadingState());
  const forgotten = repo.removeBinding("host", "binding");
  const lateSave = repo.save(scope(), emptyChatReadingState());
  await Promise.all([save, forgotten, lateSave]);
  assert.deepEqual(operations, ["save", "delete"]);
});

test("real reading hook rejects a late hydration from the previous scope", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = memory();
  const rows = buildChatRows({ items: [reply("old", 10), reply("latest", 100)] }, []);
  await getChatReadingRepository(store).save(scope(), reading(chatRowAnchor(rows[1])));
  const get = store.get;
  let unblock;
  const blocked = new Promise((resolve) => { unblock = resolve; });
  let reads = 0;
  store.get = async (...args) => { if (reads++ === 0) await blocked; return get(...args); };
  const fixture = hookFixture(hookOptions(store, rows));
  t.after(() => fixture.unmount());
  await new Promise(setImmediate);
  fixture.options = { ...fixture.options, scope: scope("other-host") };
  fixture.render();
  unblock(); await fixture.settle();
  assert.equal(fixture.value.status, "ready");
  assert.equal(fixture.value.following, true);
  assert.deepEqual(fixture.scrolls, [{ offset: 0 }]);
});

test("real reading hook starts bounded recovery when reconnect replaces the loaded window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = memory();
  const rows = buildChatRows({ items: [reply("old", 10), reply("latest", 100)] }, []);
  await getChatReadingRepository(store).save(scope(), reading(chatRowAnchor(rows[1])));
  const fixture = hookFixture(hookOptions(store, rows));
  t.after(() => fixture.unmount());
  await fixture.settle(); t.mock.timers.tick(180); fixture.render();
  let calls = 0;
  fixture.options = { ...fixture.options, rows: buildChatRows({ items: [reply("latest", 100)] }, []),
    loadOlderHistory: async () => { calls++; } };
  fixture.render(); await fixture.settle();
  assert.equal(calls, 1);
  assert.equal(fixture.value.status, "paused");
  assert.equal(fixture.value.following, false);
});

test("manual scrolling during a slow restore takes precedence over late persisted state", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = memory();
  const rows = buildChatRows({ items: [reply("old", 10), reply("latest", 100)] }, []);
  await getChatReadingRepository(store).save(scope(), reading(chatRowAnchor(rows[1])));
  const get = store.get;
  let unblock;
  const blocked = new Promise((resolve) => { unblock = resolve; });
  store.get = async (...args) => { await blocked; return get(...args); };
  const fixture = hookFixture(hookOptions(store, rows));
  t.after(() => fixture.unmount());
  fixture.value.onViewableItemsChanged({ viewableItems: [{ item: rows[0], index: 0, isViewable: true }] });
  fixture.value.onScrollBeginDrag(); fixture.render();
  unblock(); await fixture.settle();
  assert.equal(fixture.value.status, "ready");
  assert.equal(fixture.value.following, false);
  assert.deepEqual(fixture.scrolls, []);
});
