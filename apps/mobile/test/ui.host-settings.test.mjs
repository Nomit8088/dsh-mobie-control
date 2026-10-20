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
