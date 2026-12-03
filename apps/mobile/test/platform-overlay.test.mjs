import test from "node:test";
import assert from "node:assert/strict";
import { PlatformOverlay } from "../src/agent/platform-overlay.ts";

const settle = () => new Promise(resolve => setImmediate(resolve));
const ok = value => ({ ok: true, value });
const hostname = "cetus-phone-abcdef12";
function fixture(t, options = {}) {
  const session = { accountId: "account", deviceId: "device", deviceKeyFingerprint: "fp", loginSessionId: "login" };
  const phone = { ...session, registrationId: "registration", registrationEpoch: 1, status: "enabled", approval: "pending" };
  const running = { state: "running", online: true, hostname, tailscaleDeviceId: "n123", generation: 1 };
  const stopped = { state: "stopped", online: false, generation: 1 };
  const calls = [];
  let node = options.initialNode ?? stopped;
  let restartResult = running;
  const account = {
    getSession: () => session,
    listRegistrations: async () => { calls.push("list"); return ok([phone]); },
    enrollOverlay: async () => { calls.push("enroll"); return ok({ authKey: "secret", hostname, expiresAt: Date.now() + 30_000 }); },
    reportOverlay: async (id, device, name) => {
      calls.push("report");
      assert.deepEqual([id, device, name], [phone.registrationId, node.tailscaleDeviceId ?? running.tailscaleDeviceId, hostname]);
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
  if (options.withRestart) {
    tailnet.restart = async () => { calls.push("restart"); return node = restartResult; };
  }
  const overlay = new PlatformOverlay(account, tailnet, {
    ...(options.now ? { now: options.now } : {}),
    ...(options.offlineRestartDelayMs !== undefined ? { offlineRestartDelayMs: options.offlineRestartDelayMs } : {}),
    ...(options.restartCooldownMs !== undefined ? { restartCooldownMs: options.restartCooldownMs } : {}),
    onRegistrationChecked: options.onRegistrationChecked,
  });
  t.after(() => overlay.setForeground(false));
  return {
    overlay,
    phone,
    account,
    tailnet,
    calls,
    running,
    stopped,
    setNode: next => { node = next; },
    setRestartResult: next => { restartResult = next; },
  };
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

test("approved registration subscribers receive epochs even while the public phase stays approved", async t => {
  const { overlay, phone, calls } = fixture(t);
  overlay.setOverlayRequired(false);
  phone.approval = "approved";
  const seen = [];
  const unsubscribe = overlay.subscribeApprovedRegistration(() => seen.push(overlay.getApprovedRegistration()));
  overlay.setForeground(true);
  await settle();
  assert.equal(overlay.getSnapshot(), "approved");
  assert.deepEqual(seen, [{ registrationId: phone.registrationId, epoch: 1 }]);

  overlay.refresh();
  await settle();
  assert.equal(seen.length, 1, "unchanged approval retains the same snapshot");
  phone.registrationEpoch++;
  overlay.refresh();
  await settle();
  assert.equal(overlay.getSnapshot(), "approved");
  assert.deepEqual(seen.at(-1), { registrationId: phone.registrationId, epoch: 2 });
  phone.status = "disabled";
  overlay.refresh();
  await settle();
  assert.equal(seen.at(-1), null);
  assert.equal(overlay.getSnapshot(), "blocked");
  assert.ok(calls.every(call => call === "list"));
  unsubscribe();
});

test("only a ready overlay supplies a registration for business connection", async t => {
  const checked = [];
  const { overlay, phone, account } = fixture(t, { onRegistrationChecked: value => checked.push(value) });
  Object.assign(phone, { approval: "approved", overlayStatus: "enrolled", overlayHostname: hostname });
  assert.equal(overlay.getReadyRegistrationId(), null);
  overlay.setForeground(true);
  await settle();
  assert.equal(overlay.getReadyRegistrationId(), phone.registrationId);
  assert.deepEqual(checked.at(-1), { registrationId: phone.registrationId, epoch: 1 });

  account.listRegistrations = async () => ({ ok: false, error: "network" });
  overlay.refresh();
  await settle();
  assert.equal(overlay.getSnapshot(), "retrying");
  assert.equal(overlay.getReadyRegistrationId(), null);
  assert.deepEqual(checked.at(-1), { registrationId: phone.registrationId, epoch: 1 });

  account.listRegistrations = async () => ok([]);
  overlay.refresh();
  await settle();
  assert.equal(overlay.getSnapshot(), "unregistered");
  assert.equal(checked.at(-1), null);

  account.listRegistrations = async () => ({ ok: false, error: "network" });
  overlay.refresh();
  await settle();
  assert.equal(overlay.getSnapshot(), "unregistered");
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

test("running node with online=false or online=undefined never becomes ready, waits grace period, restarts with cooldown, and reports once online", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let nowMs = 1_000_000;
  const { overlay, phone, calls, setNode, setRestartResult } = fixture(t, {
    now: () => nowMs,
    offlineRestartDelayMs: 15_000,
    restartCooldownMs: 30_000,
    initialNode: { state: "running", online: false, hostname, tailscaleDeviceId: "n123", generation: 1 },
    withRestart: true,
  });
  Object.assign(phone, { approval: "approved", overlayStatus: "enrolled", overlayHostname: hostname });

  overlay.setForeground(true); await settle();
  assert.equal(overlay.getSnapshot(), "retrying");
  assert.deepEqual(calls, ["list"]);

  setNode({ state: "running", hostname, tailscaleDeviceId: "n123", generation: 1 });
  overlay.refresh(); await settle();
  assert.equal(overlay.getSnapshot(), "retrying");
  assert.equal(calls.includes("restart"), false);
  assert.equal(calls.includes("report"), false);

  setNode({ state: "running", online: false, hostname, tailscaleDeviceId: "n123", generation: 1 });
  nowMs += 14_000;
  overlay.refresh(); await settle();
  assert.equal(calls.includes("restart"), false);

  nowMs += 2_000;
  setRestartResult({ state: "running", online: false, hostname, tailscaleDeviceId: "n123", generation: 2 });
  overlay.refresh(); await settle();
  assert.equal(calls.filter(x => x === "restart").length, 1);
  assert.equal(overlay.getSnapshot(), "retrying");
  assert.equal(calls.includes("enroll"), false);

  nowMs += 20_000;
  overlay.refresh(); await settle();
  assert.equal(calls.filter(x => x === "restart").length, 1);

  nowMs += 15_000;
  setRestartResult({ state: "running", online: true, hostname, tailscaleDeviceId: "n123", generation: 3 });
  overlay.refresh(); await settle();
  assert.equal(calls.filter(x => x === "restart").length, 2);
  assert.equal(calls.filter(x => x === "report").length, 1);
  assert.equal(calls.includes("enroll"), false);
  assert.equal(overlay.getSnapshot(), "ready");
});

test("manual refresh({ recover: true }) restarts offline node immediately and respects 5s cooldown", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let nowMs = 2_000_000;
  const { overlay, phone, calls, setRestartResult } = fixture(t, {
    now: () => nowMs,
    initialNode: { state: "running", online: false, hostname, tailscaleDeviceId: "n123", generation: 1 },
    withRestart: true,
  });
  Object.assign(phone, { approval: "approved", overlayStatus: "enrolled", overlayHostname: hostname });

  overlay.setForeground(true); await settle();
  assert.equal(overlay.getSnapshot(), "retrying");
  assert.equal(calls.filter(x => x === "restart").length, 0);

  setRestartResult({ state: "running", online: false, hostname, tailscaleDeviceId: "n123", generation: 2 });
  overlay.refresh({ recover: true }); await settle();
  assert.equal(calls.filter(x => x === "restart").length, 1);
  assert.equal(overlay.getSnapshot(), "retrying");

  nowMs += 3_000;
  overlay.refresh({ recover: true }); await settle();
  assert.equal(calls.filter(x => x === "restart").length, 1);

  nowMs += 2_000;
  setRestartResult({ state: "running", online: true, hostname, tailscaleDeviceId: "n123", generation: 3 });
  overlay.refresh({ recover: true }); await settle();
  assert.equal(calls.filter(x => x === "restart").length, 2);
  assert.equal(calls.filter(x => x === "report").length, 1);
  assert.equal(overlay.getSnapshot(), "ready");
});

test("errored enrolled node recovers via restart and falls back to stop+start when restart is unavailable", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  {
    const { overlay, phone, calls, setRestartResult } = fixture(t, {
      initialNode: { state: "error", online: false, generation: 1 },
      withRestart: true,
    });
    Object.assign(phone, { approval: "approved", overlayStatus: "enrolled", overlayHostname: hostname });
    setRestartResult({ state: "running", online: true, hostname, tailscaleDeviceId: "n123", generation: 2 });

    overlay.setForeground(true); await settle();
    assert.equal(calls.filter(x => x === "restart").length, 1);
    assert.equal(calls.includes("enroll"), false);
    assert.equal(calls.filter(x => x === "report").length, 1);
    assert.equal(overlay.getSnapshot(), "ready");
  }
  {
    const { overlay, phone, calls } = fixture(t, {
      initialNode: { state: "error", online: false, generation: 1 },
      withRestart: false,
    });
    Object.assign(phone, { approval: "approved", overlayStatus: "enrolled", overlayHostname: hostname });

    overlay.setForeground(true); await settle();
    assert.deepEqual(calls, ["list", "stop", "restore", "report"]);
    assert.equal(calls.includes("enroll"), false);
    assert.equal(overlay.getSnapshot(), "ready");
  }
});

test("steady ready polling backs off to 60s foreground and 180s background", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { overlay, phone, calls, running } = fixture(t, { initialNode: undefined });
  Object.assign(phone, { approval: "approved", overlayStatus: "enrolled", overlayHostname: hostname });
  void running;

  overlay.setForeground(true);
  await settle();
  assert.equal(overlay.getSnapshot(), "ready");
  const countAtReady = calls.length;

  t.mock.timers.tick(59_999);
  await settle();
  assert.equal(calls.length, countAtReady);

  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls.length, countAtReady + 1);

  overlay.setBackgroundRetention(true);
  overlay.setForeground(false);
  await settle();
  const countBg = calls.length;

  t.mock.timers.tick(179_999);
  await settle();
  assert.equal(calls.length, countBg);

  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls.length, countBg + 1);
  overlay.setBackgroundRetention(false);
});
