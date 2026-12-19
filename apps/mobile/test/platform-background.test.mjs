import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { PlatformBackground } from "../src/store/platform-background.ts";

const identity = { platformId: "platform", platformOrigin: "https://local.example", accountId: "account", registrationId: "registration" };
const rows = ["A", "B", "C"].map(hostId => ({ hostId, canConnect: true, denied: false }));
const off = { enabled: false, running: false, status: "off", userStopped: false };
const running = { ...off, enabled: true, running: true, status: "running" };
const disabledByUser = { ...off, status: "stopped", reason: "userStopped", userStopped: true };

function fixture(t, initialService = off) {
  let admission = { identity, loginSessionId: "login", registrationEpoch: 1, overlayReady: true, hosts: rows };
  let system = initialService;
  let notify;
  const requests = [];
  const opens = [];
  const preferences = new Map([["A", { backgroundEnabled: true, reminders: null }], ["B", { backgroundEnabled: true, reminders: null }]]);
  const background = new PlatformBackground({
    admission: () => admission,
    legacyTurnResults: () => false,
    preferences: {
      read: async ({ hostId }) => preferences.get(hostId) ?? { backgroundEnabled: false, reminders: null },
      update: async ({ hostId }, patch) => {
        const value = { ...preferences.get(hostId), ...patch };
        preferences.set(hostId, value);
        return value;
      },
    },
    service: {
      async read() { return system; },
      subscribe(listener) { notify = listener; return () => {}; },
      async sync(intent) {
        requests.push(intent);
        if (!intent.enabled) return system = off;
        if (system.userStopped && !intent.userInitiated) return system;
        return system = running;
      },
    },
    hold(hostId, signal, onClosed) {
      const pending = Promise.withResolvers();
      opens.push({ hostId, signal, close: onClosed,
        fail: fields => pending.resolve({ ok: false, denied: false, ...fields }),
        ready: () => pending.resolve({ ok: true, identity: { ...identity, hostId, bindingId: hostId, connectionGeneration: opens.length } }),
      });
      return { ready: pending.promise, release() {} };
    },
  });
  const update = (patch) => { admission = { ...admission, ...patch }; background.schedule(); };
  t.after(() => { background.setForeground(false); admission = null; background.invalidate(); });
  return { background, update, requests, opens, observe: state => { system = state; notify(state); } };
}

test("background respects upgrade delay while pin failures stop independently", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { background, opens } = fixture(t);
  background.setForeground(true);
  await setImmediate();
  opens[0].fail({ retryAfterMs: 7000 });
  opens[1].fail({ stop: true });
  await setImmediate();
  t.mock.timers.tick(6999);
  await setImmediate();
  assert.equal(opens.length, 2);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(opens.map(open => open.hostId), ["A", "B", "A"]);
  assert.equal(background.getSnapshot().hosts.get("B").status, "restricted");
});

test("known phone network loss pauses new background holds without retiring a working socket", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { background, update, opens } = fixture(t);
  background.setForeground(true);
  update({ networkOffline: true });
  await setImmediate();
  assert.equal(opens.length, 0);
  update({ networkOffline: false });
  await setImmediate();
  opens[0].ready();
  opens[1].fail({ retryAfterMs: 7000 });
  await setImmediate();
  update({ networkOffline: true });
  await setImmediate();
  t.mock.timers.tick(8000);
  await setImmediate();
  assert.equal(opens.length, 2);
  assert.equal(opens[0].signal.aborted, false);
  update({ networkOffline: false });
  await setImmediate();
  assert.deepEqual(opens.map(open => open.hostId), ["A", "B", "B"]);
});

test("starts one service for two ready computers and retains retries while backgrounded", async t => {
  const { background, update, opens, requests, observe } = fixture(t);
  background.setForeground(true);
  await setImmediate();
  assert.deepEqual(opens.map(open => open.hostId), ["A", "B"]);
  assert.equal(background.getSnapshot().connectedCount, 0);
  assert.equal(requests.length, 0);
  opens.forEach(open => open.ready());
  await setImmediate();
  assert.equal(background.getSnapshot().service.running, true);
  assert.deepEqual(requests.at(-1).configuredCount, 2);
  assert.deepEqual(requests.at(-1).connectedCount, 2);

  background.setForeground(false);
  await setImmediate();
  opens[0].close();
  opens[1].close();
  await setImmediate();
  assert.equal(requests.at(-1).enabled, true);
  assert.equal(requests.at(-1).connectedCount, 0);
  assert.equal(requests.at(-1).anchor, null);
  assert.equal(background.getSnapshot().hosts.get("A").status, "reconnecting");

  observe(disabledByUser);
  await setImmediate();
  assert.equal(background.getSnapshot().hosts.get("A").status, "restricted");
  assert.equal(background.getSnapshot().enabledCount, 2);

  update({ hosts: rows.filter(row => row.hostId === "C") });
  await setImmediate();
  assert.equal(background.getSnapshot().enabledCount, 0);
  assert.equal(background.getSnapshot().hosts.has("A"), false);
});

test("resume requires current foreground intent and changed registration fences old accesses", async t => {
  const { background, update, opens, requests } = fixture(t, disabledByUser);
  background.setForeground(true);
  await setImmediate();
  assert.equal(opens.length, 0);
  const pending = background.resume();
  assert.equal(background.getSnapshot().resuming, true);
  assert.equal(await pending, true);
  await setImmediate();
  assert.equal(requests.some(request => request.enabled && request.userInitiated && request.appForeground === true && request.anchor == null), true);
  opens[0].ready();
  await setImmediate();
  assert.equal(requests.some(request => request.enabled && request.userInitiated), true);
  assert.equal(background.getSnapshot().connectedCount, 1);
  assert.equal(background.getSnapshot().resuming, false);
  const old = [...opens];
  update({ identity: { ...identity, registrationId: "changed" }, registrationEpoch: 2 });
  await setImmediate();
  assert.ok(old.every(open => open.signal.aborted));
  assert.equal(await background.updatePreferences({ ...identity, hostId: "B" }, { backgroundEnabled: false }), false);
  assert.equal(background.getSnapshot().identity.registrationId, "changed");
});

test("a temporary overlay failure leaves ready background hosts online and waits before dialing", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { background, update, opens, requests } = fixture(t);
  background.setForeground(true);
  await setImmediate();
  opens[0].ready();
  await setImmediate();
  background.setForeground(false);
  update({ overlayReady: false });
  await setImmediate();
  assert.equal(opens[0].signal.aborted, false);
  assert.equal(opens[1].signal.aborted, true);
  assert.equal(background.getSnapshot().hosts.get("A").status, "connected");
  assert.equal(requests.at(-1).connectedCount, 1);

  opens[0].close();
  await setImmediate();
  assert.equal(background.getSnapshot().hosts.get("A").status, "reconnecting");
  assert.equal(background.getSnapshot().service.running, true);
  t.mock.timers.tick(2_000);
  await setImmediate();
  assert.equal(opens.length, 2);

  update({ overlayReady: true });
  await setImmediate();
  assert.deepEqual(opens.slice(2).map(open => open.hostId), ["A", "B"]);
  opens[2].ready();
  opens[3].ready();
  await setImmediate();
  assert.equal(background.getSnapshot().hosts.get("A").status, "connected");
  assert.equal(background.getSnapshot().connectedCount, 2);
});

test("offline observations defer new dials while authenticated sockets stay connected", async t => {
  const { background, update, opens } = fixture(t);
  update({ hosts: rows.map(row => ({ ...row, offline: row.hostId === "B" })) });
  background.setForeground(true);
  await setImmediate();
  assert.deepEqual(opens.map(open => open.hostId), ["A"]);
  opens[0].ready();
  await setImmediate();

  update({ hosts: rows.map(row => ({ ...row, offline: row.hostId === "A" })) });
  await setImmediate();
  assert.deepEqual(opens.map(open => open.hostId), ["A", "B"]);
  assert.equal(opens[0].signal.aborted, false);
  assert.equal(background.getSnapshot().hosts.get("A").status, "connected");
});

test("turning off one computer releases only its background hold", async t => {
  const { background, opens, requests } = fixture(t);
  background.setForeground(true);
  await setImmediate();
  opens.forEach(open => open.ready());
  await setImmediate();
  assert.equal(background.getSnapshot().hosts.get("C").status, "off");
  assert.equal(await background.updatePreferences({ ...identity, hostId: "A" }, { backgroundEnabled: false }), true);
  await setImmediate();
  assert.equal(opens[0].signal.aborted, true);
  assert.equal(opens[1].signal.aborted, false);
  assert.equal(background.getSnapshot().hosts.get("A").status, "off");
  assert.equal(background.getSnapshot().hosts.get("B").status, "connected");
  assert.equal(requests.at(-1).connectedCount, 1);
  assert.equal(requests.at(-1).enabled, true);
});
