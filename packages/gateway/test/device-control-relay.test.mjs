import test from "node:test";
import assert from "node:assert/strict";
import {
  GatewayRouter,
  RELAY_PHONE_FRAME_MAX_BYTES,
  RELAY_HOST_FRAME_MAX_BYTES,
  RELAY_UPLINK_FRAME_MAX_BYTES,
  RELAY_BUFFER_MAX_BYTES,
} from "../src/router.ts";

function socket() {
  return {
    readyState: 1,
    bufferedAmount: 0,
    sent: [],
    closed: [],
    callbacks: [],
    failSend: false,
    send(text, callback) {
      if (this.failSend) throw new Error("socket send failed");
      this.sent.push(text);
      if (callback) this.callbacks.push(callback);
    },
    close(code, reason) {
      this.closed.push({ code, reason });
      this.readyState = 3;
    },
  };
}

function fixture() {
  const router = new GatewayRouter();
  const phone = socket();
  const host = socket();
  const uplink = {
    ws: host, hostId: "host:one", hostName: "Host", platform: "win32",
    hostPubKey: "test", caps: ["device-control/v2"], authSynced: true,
    connectedAt: Date.now(), lastPingAt: Date.now(),
  };
  router.registerUplink(uplink);
  const link = router.createLink({
    hostId: uplink.hostId, deviceId: "device:one", bindingId: "binding:one",
    authEpoch: 1, phoneWs: phone, uplink, gatewayId: "gateway:one",
  });
  phone.sent.length = 0;
  host.sent.length = 0;
  return { router, phone, host, uplink, link };
}

function frameWithBytes(bytes) {
  const base = { t: "test", value: "" };
  base.value = "x".repeat(bytes - Buffer.byteLength(JSON.stringify(base)));
  assert.equal(Buffer.byteLength(JSON.stringify(base)), bytes);
  return base;
}

function assertClosed(f, code, reason) {
  assert.equal(f.router.getLink(f.link.linkId), undefined);
  assert.deepEqual(f.phone.closed, [{ code, reason }]);
}

test("relay preserves control requests/events without deciding phone authorization", () => {
  const f = fixture();
  const request = {
    t: "req", id: "rpc:1", method: "device/control/execute",
    args: { taskId: "task:1", taskGeneration: 1, operationId: "op:1", operation: "ui.observe", input: {} },
  };
  assert.equal(f.router.forwardToPhone(f.link.linkId, request), true);
  assert.deepEqual(JSON.parse(f.phone.sent[0]), request);
  const event = { t: "device/control/event", taskId: "task:1", generation: 1, seq: 1, event: { type: "changed", state: "waiting_authorization" } };
  assert.equal(f.router.forwardToHost(f.link.linkId, event), true);
  assert.deepEqual(JSON.parse(f.host.sent[0]), { t: "link/frame", linkId: f.link.linkId, frame: event });
  assert.equal(f.router.activeLinkCount(), 1);
});

test("64 KiB artifact chunks fit both directions unchanged", () => {
  const f = fixture();
  const chunk = { t: "res", id: "rpc:2", ok: true, value: { offset: 0, data: Buffer.alloc(64 * 1024, 7).toString("base64") } };
  assert.equal(f.router.forwardToHost(f.link.linkId, chunk), true);
  assert.equal(f.router.forwardToPhone(f.link.linkId, chunk), true);
  assert.deepEqual(JSON.parse(f.host.sent[0]).frame, chunk);
  assert.deepEqual(JSON.parse(f.phone.sent[0]), chunk);
});

test("phone 256 KiB inner boundary allows the envelope outside its budget", () => {
  const f = fixture();
  const frame = frameWithBytes(RELAY_PHONE_FRAME_MAX_BYTES);
  assert.equal(f.router.forwardToHost(f.link.linkId, frame), true);
  assert.ok(Buffer.byteLength(f.host.sent[0]) > RELAY_PHONE_FRAME_MAX_BYTES);
  assert.ok(Buffer.byteLength(f.host.sent[0]) <= RELAY_UPLINK_FRAME_MAX_BYTES);
  assert.deepEqual(JSON.parse(f.host.sent[0]).frame, frame);
  assert.equal(f.router.forwardToHost(f.link.linkId, frameWithBytes(RELAY_PHONE_FRAME_MAX_BYTES + 1)), false);
  assertClosed(f, 4007, "phone-frame-too-large");
  assert.equal(f.host.sent.filter((text) => JSON.parse(text).t === "link/frame").length, 1);
});

test("host 1 MiB boundary is forwarded, larger inner frames close only their link", () => {
  const f = fixture();
  const frame = frameWithBytes(RELAY_HOST_FRAME_MAX_BYTES);
  assert.equal(f.router.forwardToPhone(f.link.linkId, frame), true);
  assert.deepEqual(JSON.parse(f.phone.sent[0]), frame);
  assert.equal(f.router.forwardToPhone(f.link.linkId, frameWithBytes(RELAY_HOST_FRAME_MAX_BYTES + 1)), false);
  assertClosed(f, 4007, "host-frame-too-large");
  assert.equal(f.host.readyState, 1);
  assert.equal(f.phone.sent.length, 1);
});

test("limits count UTF-8 bytes rather than character count", () => {
  const f = fixture();
  const frame = { t: "test", value: "界".repeat(Math.floor(RELAY_PHONE_FRAME_MAX_BYTES / 2)) };
  assert.ok(JSON.stringify(frame).length < RELAY_PHONE_FRAME_MAX_BYTES);
  assert.equal(f.router.forwardToHost(f.link.linkId, frame), false);
  assertClosed(f, 4007, "phone-frame-too-large");
});

test("host JSON text is forwarded byte-for-byte without double encoding", () => {
  const f = fixture();
  const text = '{ "t": "res", "id": "rpc:3", "ok": true, "value": {"notice":"允许"} }';
  assert.equal(f.router.forwardToPhone(f.link.linkId, text), true);
  assert.equal(f.phone.sent[0], text);
});

for (const direction of ["host", "phone"]) {
  test(`${direction} backpressure includes the next frame and permits the exact queue boundary`, () => {
    const f = fixture();
    const frame = { t: "res", id: "rpc:4", ok: true, value: {} };
    const receiver = direction === "host" ? f.host : f.phone;
    const forward = direction === "host" ? f.router.forwardToHost.bind(f.router) : f.router.forwardToPhone.bind(f.router);
    const wire = JSON.stringify(direction === "host" ? { t: "link/frame", linkId: f.link.linkId, frame } : frame);
    receiver.bufferedAmount = RELAY_BUFFER_MAX_BYTES - Buffer.byteLength(wire);
    assert.equal(forward(f.link.linkId, frame), true);
    receiver.bufferedAmount += 1;
    assert.equal(forward(f.link.linkId, frame), false);
    assertClosed(f, 4006, "relay-backpressure");
    // Close notifications are either small enough to fit or omitted; they cannot grow the queue over its cap.
    if (direction === "host") assert.equal(f.host.sent.filter((text) => JSON.parse(text).t === "link/frame").length, 1);
  });

  test(`${direction} synchronous send errors close the link without escaping`, () => {
    const f = fixture();
    const receiver = direction === "host" ? f.host : f.phone;
    const forward = direction === "host" ? f.router.forwardToHost.bind(f.router) : f.router.forwardToPhone.bind(f.router);
    receiver.failSend = true;
    assert.equal(forward(f.link.linkId, { t: "test" }), false);
    assertClosed(f, 4012, "relay-send-failed");
  });

  test(`${direction} asynchronous send errors invalidate the link`, () => {
    const f = fixture();
    const receiver = direction === "host" ? f.host : f.phone;
    const forward = direction === "host" ? f.router.forwardToHost.bind(f.router) : f.router.forwardToPhone.bind(f.router);
    assert.equal(forward(f.link.linkId, { t: "test" }), true);
    receiver.callbacks[0](new Error("late send failure"));
    assertClosed(f, 4012, "relay-send-failed");
    assert.equal(forward(f.link.linkId, { t: "test" }), false);
  });
}

test("an already disconnected endpoint closes the link in either direction", () => {
  for (const endpoint of ["host", "phone"]) {
    for (const direction of ["host", "phone"]) {
      const f = fixture();
      f[endpoint].readyState = 3;
      const forward = direction === "host" ? f.router.forwardToHost.bind(f.router) : f.router.forwardToPhone.bind(f.router);
      assert.equal(forward(f.link.linkId, { t: "test" }), false);
      assert.equal(f.router.activeLinkCount(), 0);
      assert.equal(f.phone.sent.length, 0);
    }
  }
});

test("rejected link does not terminate a different phone sharing the uplink", () => {
  const f = fixture();
  const other = socket();
  const second = f.router.createLink({
    hostId: f.uplink.hostId, deviceId: "device:two", bindingId: "binding:two",
    authEpoch: 1, phoneWs: other, uplink: f.uplink, gatewayId: "gateway:one",
  });
  other.sent.length = 0;
  assert.equal(f.router.forwardToHost(f.link.linkId, frameWithBytes(RELAY_PHONE_FRAME_MAX_BYTES + 1)), false);
  assert.equal(f.router.forwardToPhone(second.linkId, { t: "test" }), true);
  assert.equal(f.router.getLink(second.linkId), second);
  assert.equal(other.closed.length, 0);
  assert.equal(f.host.readyState, 1);
});

test("unserializable frames fail closed instead of throwing into unrelated relay handling", () => {
  const f = fixture();
  const circular = { t: "test" };
  circular.self = circular;
  assert.equal(f.router.forwardToHost(f.link.linkId, circular), false);
  assertClosed(f, 4007, "invalid-relay-frame");
});
