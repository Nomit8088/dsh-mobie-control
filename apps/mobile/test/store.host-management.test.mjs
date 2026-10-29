import test from "node:test";
import assert from "node:assert/strict";
import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost } from "../src/store/fake-client.ts";
import { createHostStore } from "../src/store/host-store.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const hosts = () => ["a", "b", "c"].map((hostId) => makeFakeHost({ hostId, bindingId: `binding-${hostId}`, hostName: hostId }));
function storage() {
  const values = new Map();
  return { values, async get(key) { return values.get(key) ?? null; }, async set(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); }, async keys(prefix = "") { return [...values.keys()].filter((key) => key.startsWith(prefix)); } };
}
function notificationRuntime() {
  return { snapshot: () => ({ supported: true, permissionGranted: false, backgroundRunning: false, hosts: [] }),
    subscribe: () => () => undefined, subscribeNavigation: () => () => undefined,
    async start() {}, async refreshHosts() {}, async resumeHost() {},
    setForeground() {}, setVisibleSession() {}, dispose() {} };
}
async function fixture(t, input = hosts(), notifications) {
  const kv = storage();
  const hostStore = createHostStore(kv);
  for (const host of input) await hostStore.upsert(host);
  await hostStore.setCurrentHostId(input[0]?.hostId ?? null);
  const deps = createFakeDeps({ hosts: input });
  deps.hostStore = hostStore;
  if (notifications !== undefined) deps.notifications = notifications;
  const store = createAppStore(deps);
  await store.getState().init(); await tick();
  t.after(() => store.getState().dispose());
  return { kv, deps, store, state: () => store.getState() };
}
const ids = (state) => state.hosts.map((row) => row.binding.hostId);
const binding = (state, hostId = "a") => state.hosts.find((row) => row.binding.hostId === hostId)?.binding;

async function pair(state, store, deps, host) {
  deps.pairing.claim = async () => ({ host });
  store.setState({ pairing: { phase: "confirm", draft: { targetUri: "dsh-mobile://pair?test", hostId: host.hostId } } });
  await state().confirmPairing();
}

test("legacy bindings default to visible and hiding every computer preserves connection, full collection and notifications", async (t) => {
  const { deps, state } = await fixture(t);
  assert.ok(state().hosts.every((row) => row.binding.hidden === undefined));
  const current = state().currentHostId;
  const phase = state().phase;
  const before = deps.client.calls.length;
  for (const hostId of ids(state())) assert.equal(await state().setHostVisibility(hostId, false), true);
  assert.deepEqual(ids(state()), ["a", "b", "c"]);
  assert.ok(state().hosts.every((row) => row.binding.hidden === true));
  assert.equal(state().currentHostId, current);
  assert.deepEqual(state().phase, phase);
  assert.equal(deps.client.calls.length, before, "visibility never dials, disconnects, or refreshes a business session");
  assert.equal(await deps.hostStore.getCurrentHostId(), current);
  assert.equal((await deps.hostStore.list()).length, 3, "hidden computers remain in the pairing/notification source");
  assert.equal(await state().setHostVisibility("missing", true), false);
  assert.equal(await state().setHostVisibility("a", true), true);
  assert.equal(binding(state()).hidden, false);
});

test("visibility, notes and computer order survive a new store and newly paired computers append", async (t) => {
  const { kv, deps, state } = await fixture(t);
  await state().setHostVisibility("a", false);
  await state().renameHost("a", "my desktop");
  await state().reorderHost("c", "a");
  state().dispose();
  deps.hostStore = createHostStore(kv);
  const reopened = createAppStore(deps);
  t.after(() => reopened.getState().dispose());
  await reopened.getState().init(); await tick();
  assert.deepEqual(ids(reopened.getState()), ["c", "a", "b"]);
  assert.equal(binding(reopened.getState()).hidden, true);
  assert.equal(binding(reopened.getState()).hostName, "my desktop");
  assert.equal(reopened.getState().currentHostId, "a", "hidden current computer still restores normally");
  await pair(() => reopened.getState(), reopened, deps, makeFakeHost({ hostId: "d", bindingId: "binding-d" }));
  assert.deepEqual(ids(reopened.getState()), ["c", "a", "b", "d"]);
  assert.equal(binding(reopened.getState(), "d").hidden, false);
  assert.deepEqual((await deps.hostStore.list()).map((host) => host.hostId), ids(reopened.getState()));
});

test("a failed visibility write leaves UI and persisted preferences intact and does not poison later writes", async (t) => {
  const { deps, kv, state } = await fixture(t);
  const save = kv.set.bind(kv);
  let fail = true;
  kv.set = async (key, value) => {
    if (fail && key === "h/a" && JSON.parse(value).hidden === true) throw new Error("storage unavailable");
    return save(key, value);
  };
  assert.equal(await state().setHostVisibility("a", false), false);
  assert.equal(binding(state()).hidden, undefined);
  assert.equal((await deps.hostStore.get("a")).hidden, undefined);
  assert.match(state().toast.text, /保存电脑显示设置失败/);
  fail = false;
  assert.equal(await state().setHostVisibility("a", false), true);
  assert.equal((await deps.hostStore.get("a")).hidden, true);
});

test("concurrent notes, visibility and stale ready-client metadata merge without losing local properties", async (t) => {
  const { deps, kv, state } = await fixture(t);
  const gate = deferred(); const started = deferred();
  const save = kv.set.bind(kv);
  kv.set = async (key, value) => {
    if (key === "h/a" && JSON.parse(value).hostName === "first note") { started.resolve(); await gate.promise; }
    return save(key, value);
  };
  const rename = state().renameHost("a", "first note");
  await started.promise;
  const hide = state().setHostVisibility("a", false);
  deps.client.emitPhase({ ...state().phase, generation: state().phase.generation + 1 });
  gate.resolve();
  assert.equal(await rename, true); assert.equal(await hide, true); await tick();
  const saved = await deps.hostStore.get("a");
  assert.equal(saved.hostName, "first note"); assert.equal(saved.hidden, true);
  assert.ok(saved.lastSeenAt > 0);
  assert.equal(binding(state()).hostName, saved.hostName);
  assert.equal(binding(state()).hidden, true);
});

test("failed reorder restores only ordering and keeps concurrently edited or forgotten rows", async (t) => {
  const { deps, state } = await fixture(t);
  const gate = deferred();
  deps.hostStore.reorder = () => gate.promise;
  const move = state().reorderHost("c", "a"); await tick();
  assert.deepEqual(ids(state()), ["c", "a", "b"]);
  await state().renameHost("a", "new note");
  await state().setHostVisibility("a", false);
  await state().forgetHost("b");
  gate.reject(new Error("order unavailable"));
  assert.equal(await move, false);
  assert.deepEqual(ids(state()), ["a", "c"], "rollback cannot restore a deleted computer");
  assert.equal(binding(state()).hostName, "new note");
  assert.equal(binding(state()).hidden, true);
  assert.equal(await deps.hostStore.get("b"), null);
});

test("queued reorder requests preserve invocation order and renamed bindings", async (t) => {
  const { deps, state } = await fixture(t);
  const first = state().reorderHost("c", "a");
  const second = state().reorderHost("b", "c");
  const name = state().renameHost("a", "edited");
  assert.deepEqual(await Promise.all([first, second, name]), [true, true, true]);
  assert.deepEqual(ids(state()), ["b", "c", "a"]);
  assert.deepEqual((await deps.hostStore.list()).map((host) => host.hostId), ids(state()));
  assert.equal(binding(state()).hostName, "edited");
});

test("an earlier failed reorder cannot roll back a later queued successful reorder", async (t) => {
  const { deps, state } = await fixture(t);
  const gate = deferred(); const started = deferred();
  const reorder = deps.hostStore.reorder.bind(deps.hostStore);
  let count = 0;
  deps.hostStore.reorder = async (ids) => { if (++count === 1) { started.resolve(); await gate.promise; } return reorder(ids); };
  const first = state().reorderHost("c", "a"); await started.promise;
  const second = state().reorderHost("b", "a");
  await state().setHostVisibility("a", false);
  gate.reject(new Error("first save failed"));
  assert.equal(await first, false); assert.equal(await second, true);
  assert.deepEqual(ids(state()), ["b", "a", "c"]);
  assert.deepEqual((await deps.hostStore.list()).map((host) => host.hostId), ids(state()));
  assert.equal(binding(state()).hidden, true);
});

test("a failed old reorder reconciles new pairing identities and order from storage", async (t) => {
  for (const addition of [false, true]) {
    const { deps, store, state } = await fixture(t);
    const gate = deferred(); const started = deferred();
    deps.hostStore.reorder = async () => { started.resolve(); await gate.promise; };
    const moving = state().reorderHost("c", "a"); await started.promise;
    const hostId = addition ? "d" : "b";
    await pair(state, store, deps, makeFakeHost({ hostId, bindingId: "new-binding" }));
    await state().setHostVisibility(hostId, false);
    const savedOrder = (await deps.hostStore.list()).map((host) => host.hostId);
    gate.reject(new Error("paired set changed"));
    assert.equal(await moving, false);
    assert.deepEqual(ids(state()), savedOrder, "an old ID snapshot cannot reorder a replacement pairing set");
    assert.equal(binding(state(), hostId).bindingId, "new-binding");
    assert.equal(binding(state(), hostId).hidden, true);
  }
});

test("a held preference patch cannot recreate forgotten credentials or overwrite replacement pairing", async (t) => {
  for (const replacement of [false, true]) {
    const { deps, state } = await fixture(t);
    const gate = deferred(); const started = deferred();
    const update = deps.hostStore.update.bind(deps.hostStore);
    deps.hostStore.update = async (...args) => { started.resolve(); await gate.promise; return update(...args); };
    const old = state().setHostVisibility("b", false);
    await started.promise;
    if (replacement) {
      await deps.hostStore.upsert(makeFakeHost({ hostId: "b", bindingId: "new-binding", hostName: "fresh" }));
      await state().refreshHosts();
    } else await state().forgetHost("b");
    gate.resolve();
    assert.equal(await old, false);
    const stored = await deps.hostStore.get("b");
    if (replacement) {
      assert.equal(stored.bindingId, "new-binding"); assert.equal(stored.hostName, "fresh");
      assert.equal(stored.hidden, undefined); assert.equal(binding(state(), "b").bindingId, "new-binding");
    } else { assert.equal(stored, null); assert.equal(binding(state(), "b"), undefined); }
  }
});

test("a late forget checks binding identity atomically and cannot delete or deselect a new pairing", async (t) => {
  const { deps, store, state } = await fixture(t);
  const gate = deferred(); const started = deferred();
  const remove = deps.hostStore.remove.bind(deps.hostStore);
  deps.hostStore.remove = async (...args) => { started.resolve(); await gate.promise; return remove(...args); };
  const forgetting = state().forgetHost("b"); await started.promise;
  const replacement = makeFakeHost({ hostId: "b", bindingId: "repaired-b", hostName: "new" });
  await pair(state, store, deps, replacement);
  gate.resolve(); await forgetting;
  assert.equal((await deps.hostStore.get("b")).bindingId, "repaired-b");
  assert.equal(binding(state(), "b").bindingId, "repaired-b");
  assert.equal(state().currentHostId, "b");
  assert.equal(await deps.hostStore.getCurrentHostId(), "b");
});

test("re-pairing the same identity preserves note, visibility and position but uses new QR endpoints", async (t) => {
  const { deps, store, state } = await fixture(t);
  await state().renameHost("b", "local note"); await state().setHostVisibility("b", false);
  await state().setHostGateway("b", { url: "wss://old-gateway.example", pin: "A".repeat(43) });
  await pair(state, store, deps, makeFakeHost({ hostId: "b", bindingId: "new-b", hostName: "QR name", wsUrl: "wss://new-lan.example/mobile/v1", gatewayUrl: "wss://new-gateway.example", gatewayPin: "B".repeat(43) }));
  const saved = await deps.hostStore.get("b");
  assert.equal(saved.bindingId, "new-b"); assert.equal(saved.hidden, true); assert.equal(saved.hostName, "local note");
  assert.equal(saved.wsUrl, "wss://new-lan.example/mobile/v1"); assert.equal(saved.gatewayUrl, "wss://new-gateway.example");
  assert.equal(saved.gatewayPin, "B".repeat(43));
  assert.deepEqual(ids(state()), ["a", "b", "c"]);
  assert.equal(binding(state(), "b").hidden, true);
  await pair(state, store, deps, makeFakeHost({ hostId: "b", bindingId: "changed-identity", hostPubKey: "Z".repeat(43), hostName: "different identity" }));
  assert.equal(binding(state(), "b").hostName, "different identity");
  assert.equal(binding(state(), "b").hidden, false);
});

test("a transport change completing after a host switch or re-pair cannot reconnect the replacement", async (t) => {
  for (const repairing of [false, true]) {
    const input = hosts(); input[0] = { ...input[0], gatewayUrl: "wss://gateway.example", gatewayPin: "A".repeat(43) };
    const { deps, store, state } = await fixture(t, input);
    const gate = deferred(); const started = deferred();
    const disconnect = deps.client.disconnect.bind(deps.client);
    deps.client.disconnect = async (options) => {
      await disconnect(options);
      if (options?.reason === "preferred-transport") { started.resolve(); await gate.promise; }
    };
    const changing = state().setPreferredTransport("a", "relay"); await started.promise;
    if (repairing) await pair(state, store, deps, makeFakeHost({ hostId: "a", bindingId: "new-a" }));
    else await state().selectHost("b");
    const before = deps.client.calls.length; const toast = state().toast;
    gate.resolve();
    assert.equal(await changing, false);
    await tick();
    assert.equal(deps.client.calls.length, before, "old disconnect completion cannot reconnect the newly selected binding");
    assert.deepEqual(state().toast, toast);
    assert.equal(state().currentHostId, repairing ? "a" : "b");
    if (repairing) assert.equal(binding(state()).bindingId, "new-a");
  }
});

test("a transport metadata refresh cannot toast success after its binding was replaced", async (t) => {
  const runtime = notificationRuntime();
  const { deps, store, state } = await fixture(t, hosts(), runtime);
  const gate = deferred(); const started = deferred(); let hold = true;
  runtime.refreshHosts = async () => { if (hold) { hold = false; started.resolve(); await gate.promise; } };
  const changing = state().setPreferredTransport("b", "lan"); await started.promise;
  await pair(state, store, deps, makeFakeHost({ hostId: "b", bindingId: "new-b" }));
  const toast = state().toast;
  gate.resolve(); assert.equal(await changing, false);
  assert.deepEqual(state().toast, toast);
});

test("a pairing paused at notification refresh cannot connect a forgotten or deselected binding", async (t) => {
  for (const forgetting of [false, true]) {
    const runtime = notificationRuntime();
    const { deps, store, state } = await fixture(t, hosts(), runtime);
    const gate = deferred(); const started = deferred(); let hold = true;
    runtime.refreshHosts = async () => { if (hold) { hold = false; started.resolve(); await gate.promise; } };
    const pairing = pair(state, store, deps, makeFakeHost({ hostId: "b", bindingId: "new-b" }));
    await started.promise;
    if (forgetting) await state().forgetHost("b");
    else await state().selectHost("a");
    const before = deps.client.calls.length; const route = state().routes; const toast = state().toast;
    gate.resolve(); await pairing; await tick();
    assert.equal(deps.client.calls.length, before, "old pairing cannot dial or reload after losing the current binding");
    assert.deepEqual(state().routes, route);
    assert.deepEqual(state().toast, toast);
    assert.equal(state().currentHostId, forgetting ? null : "a");
    if (forgetting) { assert.equal(state().phase.kind, "offline"); assert.equal(await deps.hostStore.get("b"), null); }
  }
});

test("real secure host storage serializes index changes and rejects stale exact-binding updates and removals", async () => {
  const kv = storage(); const saved = createHostStore(kv); const input = hosts();
  await Promise.all(input.map((host) => saved.upsert(host)));
  assert.deepEqual((await saved.list()).map((host) => host.hostId), ["a", "b", "c"]);
  await Promise.all([saved.update("a", "binding-a", { hidden: true }), saved.update("a", "binding-a", { hostName: "merged" })]);
  assert.equal((await saved.get("a")).hidden, true);
  assert.equal((await saved.get("a")).hostName, "merged");
  await saved.upsert(makeFakeHost({ hostId: "a", bindingId: "new-a" }), true);
  assert.equal(await saved.update("a", "binding-a", { hidden: false }), null);
  await assert.rejects(saved.remove("a", "binding-a"), (error) => error.code === "host/binding-changed");
  assert.equal((await saved.get("a")).bindingId, "new-a");
  await saved.remove("a", "new-a");
  assert.equal(await saved.update("a", "new-a", { hostName: "must not recreate" }), null);
  assert.deepEqual((await createHostStore(kv).list()).map((host) => host.hostId), ["b", "c"]);
});

test("fake fixtures retain explicit hidden values and exact-binding update/remove semantics", async () => {
  const host = makeFakeHost({ hostId: "fake", hidden: true });
  assert.equal(host.hidden, true);
  const deps = createFakeDeps({ hosts: [host] });
  assert.equal(await deps.hostStore.update("fake", "foreign", { hidden: false }), null);
  await assert.rejects(deps.hostStore.remove("fake", "foreign"), (error) => error.code === "host/binding-changed");
  assert.equal((await deps.hostStore.get("fake")).hidden, true);
});
