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
