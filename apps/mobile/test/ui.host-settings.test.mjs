/**
 * Unit tests for Host settings and Host detail routing.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost } from "../src/store/fake-client.ts";

test("navigating to host_settings and host_detail pushes route stack", () => {
  const deps = createFakeDeps();
  const store = createAppStore(deps);

  assert.equal(store.getState().routes.length, 1);
  assert.equal(store.getState().routes[0]?.name, "hosts");

  // Navigate to settings
  store.getState().navigate({ name: "settings" });
  assert.equal(store.getState().routes.length, 2);
  assert.equal(store.getState().routes[1]?.name, "settings");

  // Navigate to host_settings (computer list)
  store.getState().navigate({ name: "host_settings" });
  assert.equal(store.getState().routes.length, 3);
  assert.equal(store.getState().routes[2]?.name, "host_settings");

  // Navigate to host_detail for a specific computer
  store.getState().navigate({ name: "host_detail", hostId: "host_macbook" });
  assert.equal(store.getState().routes.length, 4);
  const top = store.getState().routes[3];
  assert.equal(top?.name, "host_detail");
  if (top?.name === "host_detail") {
    assert.equal(top.hostId, "host_macbook");
  }

  // Back pops to host_settings
  store.getState().back();
  assert.equal(store.getState().routes.length, 3);
  assert.equal(store.getState().routes[2]?.name, "host_settings");

  // Back pops to settings
  store.getState().back();
  assert.equal(store.getState().routes.length, 2);
  assert.equal(store.getState().routes[1]?.name, "settings");

  // Back pops to home
  store.getState().back();
  assert.equal(store.getState().routes.length, 1);
  assert.equal(store.getState().routes[0]?.name, "hosts");
});

test("renameHost updates host name, rejects empty strings and persists", async () => {
  const initialHost = makeFakeHost({ hostId: "h_1", hostName: "书房 PC" });
  const deps = createFakeDeps({ hosts: [initialHost] });
  const store = createAppStore(deps);
  await store.getState().init();

  assert.equal(store.getState().hosts.length, 1);
  assert.equal(store.getState().hosts[0]?.binding.hostName, "书房 PC");

  // Reject empty string
  const emptyOk = await store.getState().renameHost("h_1", "   ");
  assert.equal(emptyOk, false);
  assert.equal(store.getState().hosts[0]?.binding.hostName, "书房 PC");

  // Rename to valid new name
  const ok = await store.getState().renameHost("h_1", "主力开发机");
  assert.equal(ok, true);
  assert.equal(store.getState().hosts[0]?.binding.hostName, "主力开发机");

  // Verify persistence in hostStore
  const persisted = await deps.hostStore.get("h_1");
  assert.equal(persisted?.hostName, "主力开发机");
});

test("gateway presence can mark a non-current host online", async () => {
  const lan = makeFakeHost({ hostId: "h_1", hostName: "LAN" });
  const relay = makeFakeHost({
    hostId: "h_2",
    hostName: "Remote",
    gatewayUrl: "wss://10.0.0.2:8443",
    gatewayPin: "C".repeat(43),
  });
  const deps = createFakeDeps({
    hosts: [lan, relay],
    currentHostId: "h_1",
    gatewayPresence: [{ hostId: "h_2", online: true, lastSeenAt: 1_760_000_100_000 }],
  });
  const store = createAppStore(deps);
  await store.getState().init();
  await store.getState().refreshGatewayPresence();
  const remote = store.getState().hosts.find((row) => row.binding.hostId === "h_2");
  assert.equal(remote?.online, true);
  assert.equal(store.getState().currentHostId, "h_1");
});

test("setPreferredTransport persists lan/relay on the host binding", async () => {
  const host = makeFakeHost({
    hostId: "h_1",
    hostName: "书房 PC",
    gatewayUrl: "wss://10.0.0.2:8443",
    gatewayPin: "C".repeat(43),
  });
  const deps = createFakeDeps({ hosts: [host] });
  const store = createAppStore(deps);
  await store.getState().init();
  const ok = await store.getState().setPreferredTransport("h_1", "relay");
  assert.equal(ok, true);
  assert.equal(store.getState().hosts[0]?.binding.preferredTransport, "relay");
  const persisted = await deps.hostStore.get("h_1");
  assert.equal(persisted?.preferredTransport, "relay");
});

test("renameSession updates the session title", async () => {
  const host = makeFakeHost({ hostId: "h_1" });
  const deps = createFakeDeps({
    hosts: [host],
    sessions: [{ sessionId: "s_1", title: "旧标题" }],
  });
  const store = createAppStore(deps);
  await store.getState().init();
  store.setState({ sessions: [{ sessionId: "s_1", title: "旧标题" }], activeSessionId: "s_1", activeSessionTitle: "旧标题" });
  const ok = await store.getState().renameSession("s_1", "新标题");
  assert.equal(ok, true);
  assert.equal(store.getState().sessions[0]?.title, "新标题");
  assert.equal(store.getState().activeSessionTitle, "新标题");
  assert.ok(deps.client.calls.some((call) => call.method === "renameSession"));
});

// ---------------------------------------------------------------------------
// reorderHost (需求 1：设置页拖拽排序 + 首页同步)
// ---------------------------------------------------------------------------

/** The order both the chip rail and the drawer read, as host ids. */
function hostOrder(store) {
  return store.getState().hosts.map((row) => row.binding.hostId);
}

function threeHosts() {
  return [
    makeFakeHost({ hostId: "h_a", hostName: "书房 PC" }),
    makeFakeHost({ hostId: "h_b", hostName: "客厅 Mac" }),
    makeFakeHost({ hostId: "h_c", hostName: "公司工作站" }),
  ];
}

test("reorderHost persists the new order so a restart restores it", async () => {
  const deps = createFakeDeps({ hosts: threeHosts(), currentHostId: "h_b" });
  const store = createAppStore(deps);
  await store.getState().init();
  assert.deepEqual(hostOrder(store), ["h_a", "h_b", "h_c"]);

  const ok = await store.getState().reorderHost("h_c", "h_a");
  assert.equal(ok, true);
  // state.hosts moved…
  assert.deepEqual(hostOrder(store), ["h_c", "h_a", "h_b"]);
  // …and so did the persisted index, which is what store.init() reads on boot.
  const bindings = await deps.hostStore.list();
  assert.deepEqual(bindings.map((binding) => binding.hostId), ["h_c", "h_a", "h_b"]);

  // A fresh store over the same storage comes up in the new order.
  const reopened = createAppStore(deps);
  await reopened.getState().init();
  assert.deepEqual(hostOrder(reopened), ["h_c", "h_a", "h_b"]);
});

test("reorderHost with no anchor moves the computer to the end", async () => {
  const deps = createFakeDeps({ hosts: threeHosts(), currentHostId: "h_b" });
  const store = createAppStore(deps);
  await store.getState().init();

  assert.equal(await store.getState().reorderHost("h_a"), true);
  assert.deepEqual(hostOrder(store), ["h_b", "h_c", "h_a"]);
  assert.deepEqual((await deps.hostStore.list()).map((binding) => binding.hostId), ["h_b", "h_c", "h_a"]);
});

test("reordering the computer order never changes which computer is selected", async () => {
  const deps = createFakeDeps({ hosts: threeHosts(), currentHostId: "h_b" });
  const store = createAppStore(deps);
  await store.getState().init();

  await store.getState().reorderHost("h_b", "h_a");
  assert.equal(store.getState().currentHostId, "h_b");
  assert.equal(await deps.hostStore.getCurrentHostId(), "h_b");
  // The current computer is not force-pinned to the top either.
  assert.deepEqual(hostOrder(store), ["h_b", "h_a", "h_c"]);
});

test("reorderHost is a no-op for an unchanged order and writes nothing", async () => {
  const deps = createFakeDeps({ hosts: threeHosts(), currentHostId: "h_b" });
  const store = createAppStore(deps);
  await store.getState().init();
  const writesBefore = hostOrder(store);

  // Same slot, and the self-anchor the bridge treats as a no-op.
  assert.equal(await store.getState().reorderHost("h_a", "h_b"), false);
  assert.equal(await store.getState().reorderHost("h_b", "h_b"), false);
  // Already last: omitting the anchor appends to the slot it occupies.
  assert.equal(await store.getState().reorderHost("h_c"), false);
  // An unknown computer cannot be moved.
  assert.equal(await store.getState().reorderHost("h_missing", "h_a"), false);

  assert.deepEqual(hostOrder(store), writesBefore);
  assert.equal(store.getState().toast, undefined, "a no-op must not toast");
});

test("reorderHost rolls back the optimistic order and toasts on a storage failure", async () => {
  const deps = createFakeDeps({ hosts: threeHosts(), currentHostId: "h_b" });
  const failure = Object.assign(new Error("secure store unavailable"), { code: "storage/unavailable" });
  const original = deps.hostStore.reorder.bind(deps.hostStore);
  let attempted = null;
  deps.hostStore.reorder = async (hostIds) => {
    attempted = [...hostIds];
    throw failure;
  };
  const store = createAppStore(deps);
  await store.getState().init();

  const ok = await store.getState().reorderHost("h_c", "h_a");
  assert.equal(ok, false);
  assert.deepEqual(attempted, ["h_c", "h_a", "h_b"], "the complete new order is what gets written");
  // The UI must not keep an order the store refused.
  assert.deepEqual(hostOrder(store), ["h_a", "h_b", "h_c"]);
  assert.equal(store.getState().toast?.tone, "error");
  assert.match(store.getState().toast?.text ?? "", /保存电脑顺序失败/);
  assert.equal(await deps.hostStore.get("h_c") !== null, true, "the binding itself survived the rollback");

  deps.hostStore.reorder = original;
  assert.equal(await store.getState().reorderHost("h_c", "h_a"), true);
  assert.deepEqual(hostOrder(store), ["h_c", "h_a", "h_b"]);
});

test("reorderHost with a single computer reports no change", async () => {
  const deps = createFakeDeps({ hosts: [makeFakeHost({ hostId: "h_only" })] });
  const store = createAppStore(deps);
  await store.getState().init();

  assert.equal(await store.getState().reorderHost("h_only"), false);
  assert.equal(await store.getState().reorderHost("h_only", "h_only"), false);
  assert.deepEqual(hostOrder(store), ["h_only"]);
  assert.equal(store.getState().toast, undefined);
});

test("HostStore.reorder refuses an order that is not a permutation of the paired computers", async () => {
  const deps = createFakeDeps({ hosts: threeHosts(), currentHostId: "h_b" });
  const store = createAppStore(deps);
  await store.getState().init();

  // A dropped computer, an invented one, and a duplicated one must all be rejected
  // so a reorder can never lose a pairing.
  await assert.rejects(() => deps.hostStore.reorder(["h_a", "h_b"]), /电脑顺序/);
  await assert.rejects(() => deps.hostStore.reorder(["h_a", "h_b", "h_c", "h_d"]), /电脑顺序/);
  await assert.rejects(() => deps.hostStore.reorder(["h_a", "h_a", "h_c"]), /电脑顺序/);
  await assert.rejects(() => deps.hostStore.reorder([]), /电脑顺序/);
  // Rejected writes leave the stored order untouched.
  assert.deepEqual((await deps.hostStore.list()).map((b) => b.hostId), ["h_a", "h_b", "h_c"]);

  // A valid permutation is accepted.
  await deps.hostStore.reorder(["h_c", "h_b", "h_a"]);
  assert.deepEqual((await deps.hostStore.list()).map((b) => b.hostId), ["h_c", "h_b", "h_a"]);
});

test("reorderHost keeps every computer after forgetHost shrinks the list", async () => {
  const deps = createFakeDeps({ hosts: threeHosts(), currentHostId: "h_b" });
  const store = createAppStore(deps);
  await store.getState().init();

  await store.getState().forgetHost("h_a");
  assert.deepEqual(hostOrder(store), ["h_b", "h_c"]);
  // The order that reaches the store must match the shortened list exactly.
  assert.equal(await store.getState().reorderHost("h_c", "h_b"), true);
  assert.deepEqual(hostOrder(store), ["h_c", "h_b"]);
  assert.deepEqual((await deps.hostStore.list()).map((b) => b.hostId), ["h_c", "h_b"]);
  assert.equal(store.getState().currentHostId, "h_b");
});

