import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { CLOSE_CODES } from "@dsh-mobile/protocol";
import { PlatformConnections } from "../src/transport/platform-connections.ts";
import { fakeTransport, fixture as businessFixture, makeStore } from "./platform-business-harness.mjs";

const subject = {
  platformId: "fixture", platformOrigin: "https://platform.example", loginSessionId: "login", accountId: `acc_${"a".repeat(22)}`,
  hostId: `h_${"1".repeat(32)}`, registrationId: `reg_${"a".repeat(22)}`, registrationEpoch: 1,
  deviceId: `d_${"1".repeat(32)}`, deviceKeyFingerprint: "1".repeat(64),
};
const other = { ...subject, hostId: `h_${"2".repeat(32)}` };
const cancelled = { ok: false, code: "cancelled" };

function fixture() {
  const openings = [];
  const connections = new PlatformConnections({
    open(candidate, controller, isCurrent, { onText, onClosed }) {
      const wait = Promise.withResolvers();
      const outbound = [];
      const scope = { ...candidate, bindingId: `b_${candidate.hostId.slice(2)}` };
      const accepted = { socket: { send: message => outbound.push(JSON.parse(message)), close: onClosed }, context: { scope }, lease: {} };
      const stop = () => wait.resolve(cancelled);
      controller.signal.addEventListener("abort", stop, { once: true });
      const open = () => wait.resolve({ ok: true, accepted, expiresAt: Date.now() + 10_000, authorized: isCurrent });
      const receive = frame => onText(JSON.stringify(frame));
      openings.push({ candidate, outbound, open, receive, onClosed, aborted: () => controller.signal.aborted });
      return wait.promise;
    },
    current: () => true, cancelled: () => cancelled, bootId: () => "boot", now: Date.now,
  });
  return { openings, connections };
}

test("foreground, overview and background coalesce one dial and release independently", async t => {
  const { openings, connections } = fixture();
  t.after(() => connections.invalidate(() => true));
  const frames = [];
  const foreground = new AbortController();
  const front = connections.acquire(subject, { onFrame: frame => frames.push(frame) }, foreground.signal);
  const background = connections.acquire(subject);
  const anotherComputer = connections.acquire(other);
  await setImmediate();
  assert.equal(openings.length, 2);
  openings.forEach(opening => opening.open());
  const frontResult = await front.ready;
  assert.equal(frontResult.ok, true);
  assert.equal((await background.ready).connection, frontResult.connection);
  const otherResult = await anotherComputer.ready;
  assert.notEqual(frontResult.connection.identity.connectionGeneration, otherResult.connection.identity.connectionGeneration);
  const frame = { t: "notice" };
  openings[0].receive(frame);
  assert.deepEqual(frames, [frame]);
  foreground.abort();
  assert.equal(openings[0].aborted(), false);
  openings[0].receive(frame);
  assert.deepEqual(frames, [frame]);
  background.release();
  assert.equal(openings[0].aborted(), true);
  assert.equal(openings[1].aborted(), false);
});

test("cancelling a foreground RPC view leaves the underlying socket and other requests active", async t => {
  const { openings, connections } = fixture();
  t.after(() => connections.invalidate(() => true));
  const acquired = connections.acquire(subject);
  await setImmediate();
  openings[0].open();
  const { connection } = await acquired.ready;
  const view = connection.rpc.view(() => true);
  const foreground = view.request("host/info", {});
  const background = connection.rpc.request("host/info", {});
  view.close();
  await assert.rejects(foreground, { code: "authority/unavailable" });
  assert.notEqual(openings[0].outbound[0].id, openings[0].outbound[1].id);
  openings[0].receive({ t: "res", id: openings[0].outbound[1].id, ok: true, value: { caps: [] } });
  assert.deepEqual(await background, { caps: [] });
  assert.equal(openings[0].aborted(), false);
});

test("revoking one binding fences its current holders and an in-flight open", async t => {
  const { openings, connections } = fixture();
  t.after(() => connections.invalidate(() => true));
  const closed = [];
  const front = connections.acquire(subject, { onClosed: () => closed.push("front") });
  const background = connections.acquire(subject, { onClosed: () => closed.push("background") });
  const independent = connections.acquire(other);
  await setImmediate();
  openings[1].open();
  connections.invalidate(candidate => candidate.hostId === subject.hostId);
  assert.deepEqual(await front.ready, cancelled);
  assert.deepEqual(await background.ready, cancelled);
  assert.deepEqual(closed, ["front", "background"]);
  assert.equal(openings[0].aborted(), true);
  assert.equal((await independent.ready).connection.isCurrent(), true);
});

test("the authenticated socket exposes its own path probe and only sanitized close categories", async t => {
  const f = businessFixture();
  const transport = fakeTransport(f);
  const open = transport.openSocket;
  const { store, account } = makeStore(f, { transport });
  t.after(() => store.invalidateConnections());
  const closes = [];
  account.recordConnectionDiagnostic = item => { if (item.path === "mobile/v3 close") closes.push(item); };
  for (const [code, reason] of [
    [CLOSE_CODES.idleTimeout, "idle"], [CLOSE_CODES.revoked, "auth"], [CLOSE_CODES.versionUnsupported, "protocol"],
    ["ERR_TRANSPORT", "network"], ["ERR_UNEXPECTED_BINARY_FRAME", "protocol"], ["ERR_PRIVATE_VALUE", "unknown"], [4999, "unknown"],
  ]) {
    const probeTailnetPath = async () => ({ path: "unknown" });
    let events;
    transport.openSocket = (url, pin, callbacks) => {
      events = callbacks;
      return { ...open(url, pin, callbacks), probeTailnetPath };
    };
    assert.deepEqual(await store.connect({ hostId: f.verifiedBinding.hostId, registrationId: f.registrationId }), { ok: true });
    assert.strictEqual(store.getTailnetProbe(), probeTailnetPath);
    if (typeof code === "string") events.onError("private exception", code);
    else events.onClose(code, "private close reason");
    events.onClose(1006, "late close");
    assert.equal(store.getTailnetProbe(), undefined);
    assert.deepEqual(closes.splice(0), [{ path: "mobile/v3 close", durationMs: 0, reason }]);
  }
});
