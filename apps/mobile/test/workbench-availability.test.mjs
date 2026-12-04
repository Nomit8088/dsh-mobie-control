import test from "node:test";
import assert from "node:assert/strict";
import { PlatformOverlay } from "../src/agent/platform-overlay.ts";
import { createWorkbenchAvailability } from "../src/store/workbench-availability.ts";

const accountId = "my-account";
const host = { hostId: "workstation", status: "enabled", approval: "approved", mode: "shared", pendingModeOperationId: null };
const mine = { accountId, hostId: host.hostId };
const login = { accountId, loginSessionId: "login" };

function observable(initial) {
  let value = initial;
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    set(next) { value = next; for (const listener of listeners) listener(); },
  };
}

function fixture(scope = null) {
  const session = observable(login);
  const computers = observable({ rows: null });
  const business = observable({ active: null });
  const cache = observable(null);
  const availability = createWorkbenchAvailability({
    account: { getAuthorizedSession: session.getSnapshot, subscribeSession: session.subscribe, getScope: () => scope },
    computers, business, recent: { subscribe: cache.subscribe, hasCachedHost: (owner, allowed) => cache.getSnapshot() === owner && allowed(host.hostId) },
  });
  return { availability, session, computers, business, cache, setScope(value) { scope = value; } };
}

test("discoverable restricted hosts stay in the directory while the shared state keeps overlay off", () => {
  const { availability, computers } = fixture();
  const overlay = new PlatformOverlay({}, {}, { overlayRequired: availability.getSnapshot() });
  const seen = [];
  const unsubscribe = availability.subscribe(() => {
    const available = availability.getSnapshot();
    seen.push(available);
    overlay.setOverlayRequired(available);
  });
  for (const patch of [
    { status: "disabled" }, { approval: "pending" }, { mode: null }, { pendingModeOperationId: "pending" },
    { mode: "exclusive", exclusiveOwnerAccountId: "another-user" },
  ]) {
    computers.set({ rows: [{ ...host, ...patch }] });
    assert.equal(availability.getSnapshot(), false);
    assert.equal(overlay.isOverlayRequired(), false);
    assert.equal(computers.getSnapshot().rows.length, 1);
  }
  computers.set({ rows: [host] });
  assert.equal(availability.getSnapshot(), true);
  assert.equal(overlay.isOverlayRequired(), true);
  computers.set({ rows: [host], refreshing: true });
  computers.set({ rows: [{ ...host, status: "revoked" }] });
  assert.equal(overlay.isOverlayRequired(), false);
  unsubscribe();
  computers.set({ rows: [host] });
  assert.deepEqual(seen, [true, false]);
});

test("current-login cache and live or saved scope bridge discovery and retire on loss of access", () => {
  const f = fixture(mine);
  assert.equal(f.availability.getSnapshot(), true);
  const seen = [];
  f.availability.subscribe(() => seen.push(f.availability.getSnapshot()));
  f.computers.set({ rows: [] });
  assert.equal(f.availability.getSnapshot(), false);
  f.setScope(null);
  f.computers.set({ rows: null });
  f.cache.set(login);
  assert.equal(f.availability.getSnapshot(), true);
  f.session.set({ ...login, loginSessionId: "new-login" });
  assert.equal(f.availability.getSnapshot(), false);
  f.setScope(mine);
  f.business.set({ active: mine });
  assert.equal(f.availability.getSnapshot(), true);
  f.computers.set({ rows: [{ ...host, approval: "rejected" }] });
  assert.equal(f.availability.getSnapshot(), false);
  f.session.set(null);
  f.computers.set({ rows: [host] });
  assert.equal(f.availability.getSnapshot(), false);
  assert.deepEqual(seen, [false, true, false, true, false]);
});
