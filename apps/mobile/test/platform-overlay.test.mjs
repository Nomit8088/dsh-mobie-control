import test from "node:test";
import assert from "node:assert/strict";
import { PlatformOverlay } from "../src/agent/platform-overlay.ts";

const settle = () => new Promise(resolve => setImmediate(resolve));
const ok = value => ({ ok: true, value });
const hostname = "cetus-phone-abcdef12";
function fixture(t) {
  const session = { accountId: "account", deviceId: "device", deviceKeyFingerprint: "fp", loginSessionId: "login" };
  const phone = { ...session, registrationId: "registration", registrationEpoch: 1, status: "enabled", approval: "pending" };
  const running = { state: "running", hostname, tailscaleDeviceId: "n123", generation: 1 };
  const stopped = { state: "stopped", generation: 1 };
  const calls = [];
  let node = stopped;
  const account = {
    getSession: () => session,
    listRegistrations: async () => { calls.push("list"); return ok([phone]); },
    enrollOverlay: async () => { calls.push("enroll"); return ok({ authKey: "secret", hostname, expiresAt: Date.now() + 30_000 }); },
    reportOverlay: async (id, device, name) => {
      calls.push("report");
      assert.deepEqual([id, device, name], [phone.registrationId, running.tailscaleDeviceId, hostname]);
      Object.assign(phone, { overlayStatus: "enrolled", overlayHostname: hostname });
      return ok({ status: "enrolled" });
    },
  };
  const tailnet = {
    status: async () => node,
    startWithAuthKey: async (key, name) => { assert.deepEqual([key, name], ["secret", hostname]); calls.push("key-start"); return node = running; },
    start: async () => { calls.push("restore"); return node = running; },
    stop: async () => { calls.push("stop"); return node = stopped; },
  };
  const overlay = new PlatformOverlay(account, tailnet);
  t.after(() => overlay.setForeground(false));
  return { overlay, phone, account, tailnet, calls, running };
}

test("foreground polls until approval, reports once, then stops on loss and enrolls again", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { overlay, phone, calls } = fixture(t);
  const states = [];
  overlay.subscribe(() => states.push(overlay.getSnapshot()));
  overlay.setForeground(true);
  await settle();
  assert.deepEqual(calls, ["list", "stop"]);
  assert.equal(overlay.getSnapshot(), "pending");
  phone.approval = "approved";
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(overlay.getSnapshot(), "ready");
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(calls.filter(x => x === "report").length, 1);
  phone.status = "disabled";
  overlay.refresh(); await settle();
  assert.equal(calls.at(-1), "stop");
  assert.equal(overlay.getSnapshot(), "blocked");
  Object.assign(phone, { status: "enabled", overlayStatus: "revoked" });
  overlay.refresh(); await settle();
  assert.deepEqual(calls.slice(-4), ["list", "enroll", "key-start", "report"]);
  assert.deepEqual(states, ["pending", "enrolling", "reporting", "ready", "blocked", "enrolling", "reporting", "ready"]);
});

test("background cancels late credentials, resume retries and restores enrolled node", async t => {
  const { overlay, account, phone, calls } = fixture(t);
  phone.approval = "approved";
  const pending = Promise.withResolvers();
  account.enrollOverlay = () => pending.promise;
  overlay.setForeground(true); await settle();
  overlay.setForeground(false);
  pending.resolve(ok({ authKey: "old-key", hostname, expiresAt: Date.now() + 10_000 }));
  await settle();
  assert.equal(calls.includes("key-start"), false);
  Object.assign(phone, { overlayStatus: "enrolled", overlayHostname: hostname });
  overlay.setForeground(true); await settle();
  assert.deepEqual(calls.slice(-3), ["list", "restore", "report"]);
  assert.equal(overlay.getSnapshot(), "ready");
});

test("logout stops a late native start and fences reports", async t => {
  const { overlay, phone, tailnet, calls, running } = fixture(t);
  const start = Promise.withResolvers();
  phone.approval = "approved";
  tailnet.startWithAuthKey = () => start.promise;
  overlay.setForeground(true); await settle();
  overlay.invalidate(); await settle();
  start.resolve(running); await settle();
  assert.equal(calls.filter(x => x === "stop").length, 2);
  assert.equal(calls.includes("report"), false);
  assert.equal(overlay.getSnapshot(), "idle");
});

test("an expired or unavailable key is retried in foreground without exposing it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { overlay, phone, account, calls } = fixture(t);
  phone.approval = "approved";
  account.enrollOverlay = async () => ok({ authKey: "stale", hostname, expiresAt: 1 });
  overlay.setForeground(true); await settle();
  assert.equal(overlay.getSnapshot(), "retrying");
  t.mock.timers.tick(1999); await settle();
  assert.deepEqual(calls, ["list"]);
  t.mock.timers.tick(1); await settle();
  assert.deepEqual(calls, ["list", "list"]);
  overlay.setForeground(false);
  t.mock.timers.tick(60_000); await settle();
  assert.deepEqual(calls, ["list", "list"]);
});
