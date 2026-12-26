import assert from "node:assert/strict";
import test from "node:test";
import { BridgeError, CAP_SESSION_RESUME, encodeFrame, parseInboundFrame } from "@dsh-mobile/protocol";
import { prepareSessionResume } from "../../../apps/mobile/src/protocol/session-resume.ts";
import { Bridge } from "../src/bridge.ts";
import { SessionService } from "../src/sessions.ts";

const event = (seq, text = "x".repeat(2048)) => ({ type: "event", event: { type: "assistant/message", seq, time: seq, data: { text } } });
const args = { sessionId: "s1", assistantStream: true, maxMessages: 40 };

function fixture(t, mode = "exclusive", snapshotMaxBytes = 192 * 1024) {
  const state = {
    allowed: true, acl: 1, calls: [], frames: [], live: [],
    snapshot: { cursor: 40, records: Array.from({ length: 40 }, (_, i) => event(i + 1)), hasMore: false, projections: {} },
  };
  const controller = {
    async *follow(request) {
      state.calls.push(request);
      state.onFollow?.();
      yield { type: "snapshot", ...state.snapshot };
      yield* state.live;
    },
  };
  const bridge = new Bridge({ sessionController: controller, get: () => undefined }, { dataDir: ".tmp/unused-session-resume" });
  bridge.store = { current: { version: 3 } };
  bridge.sessions = new SessionService(controller, { snapshotMaxBytes });
  t.after(() => bridge.sessions.dispose());
  bridge.platformPlane = {
    admission: { recheckConnection: () => ({ admit: state.allowed, code: "auth/binding-revoked" }) },
    sessions: { versionFor: () => state.acl },
  };
  const principal = { accountId: "owner" };
  const connection = {
    id: "phone", platformPrincipal: principal, platformAuthorization: { mode, principal },
    negotiatedCapabilities: bridge.platformCapabilities(mode === "shared"),
    capturePublicationGuard: () => () => { if (!state.allowed) throw new BridgeError("auth/binding-revoked"); },
    send(frame) { state.frames.push(frame); return true; },
  };
  const request = async (method, params = {}) => {
    const frame = parseInboundFrame(JSON.stringify({ t: "req", id: "p1", method, args: params }), connection.negotiatedCapabilities);
    return JSON.parse(encodeFrame(await bridge.handleRequest(connection, frame)));
  };
  const subscribe = (extra = {}) => request("session/subscribe", { ...args, ...extra });
  return { state, connection, request, subscribe, sessions: bridge.sessions };
}

test("reopening 40 messages reauthorizes and follows with a fresh stream, sending only new records", async t => {
  const { state, request, subscribe } = fixture(t);
  const { caps } = (await request("host/info")).value;
  assert.ok(caps.includes(CAP_SESSION_RESUME));
  const first = await subscribe();
  assert.deepEqual(first.value.snapshot, state.snapshot);
  const offer = prepareSessionResume(caps, "s1", first.value.snapshot.records);
  await request("session/unsubscribe", { subId: first.value.subId });
  Object.assign(state.snapshot, { header: { title: "updated" }, projections: { inbox: ["new"] }, hasMore: true,
    assistantStream: { revision: 3, activeAttempt: { attemptId: "a", startedAfterSeq: 40, turn: 2, step: 1, nextIndex: 1, stream: ["live"] } } });
  const same = await subscribe(offer.args);
  assert.notEqual(same.value.subId, first.value.subId);
  assert.deepEqual(same.value.snapshot.records, []);
  assert.deepEqual(offer.restore(same.value), state.snapshot);
  await request("session/unsubscribe", { subId: same.value.subId });
  assert.deepEqual(state.frames.splice(0).map(f => f.subId), [first.value.subId, same.value.subId]);
  state.snapshot.records.push(event(41));
  state.snapshot.cursor = 41;
  delete state.snapshot.assistantStream;
  state.live = [event(42), { type: "assistant-stream", frame: { type: "start", revision: 4, startedAfterSeq: 42, attemptId: "b", turn: 3, step: 1 } }];
  const appended = await subscribe(offer.args);
  assert.deepEqual(appended.value.snapshot.records, [event(41)]);
  assert.deepEqual(offer.restore(appended.value), state.snapshot);
  assert.deepEqual(state.calls, Array(3).fill({ address: { kind: "session", sessionId: "s1" }, assistantStream: true, maxMessages: 40 }));
  assert.equal(state.frames.length, 0);
  await new Promise(setImmediate);
  assert.deepEqual(state.frames.map(f => [f.t, f.subId]), ["event", "assistant", "sub_end"].map(type => [type, appended.value.subId]));
  const bytes = [first, same, appended].map(frame => Buffer.byteLength(JSON.stringify(frame)));
  t.diagnostic(`Synthetic JSON response bytes (full / unchanged / one appended): ${bytes.join(" / ")}`);
  assert.ok(bytes[1] < bytes[0] / 100 && bytes[2] < bytes[0] / 20);
});

test("unnegotiated, invalid, reordered, changed and shifted prefixes all return the full window", async t => {
  const { connection, state, request, subscribe } = fixture(t);
  const { records } = state.snapshot;
  const offer = prepareSessionResume(connection.negotiatedCapabilities, "s1", records);
  const full = async extra => {
    const { value } = await subscribe(extra);
    assert.equal(Object.hasOwn(value, "resumedDigest"), false);
    assert.deepEqual(value.snapshot, state.snapshot);
  };
  await full();
  await full({ resume: { ...offer.args.resume, count: -1 } });
  for (const changed of [records.toReversed(), records.with(11, event(12, "same cursor, edited content")), records.slice(1)]) {
    state.snapshot.records = changed;
    await full(offer.args);
  }
  state.snapshot.records = records;
  connection.negotiatedCapabilities = ["session/subscribe"];
  assert.ok(!(await request("host/info")).value.caps.includes(CAP_SESSION_RESUME));
  await full(offer.args);
});

test("budgeted shared snapshots compare only the actually delivered records and enforce the current ACL", async t => {
  const { connection, state, subscribe, sessions } = fixture(t, "shared", 16 * 1024);
  const first = (await subscribe()).value;
  assert.ok(first.snapshot.records.length > 0 && first.snapshot.records.length < 40 && first.snapshot.hasMore);
  const offer = prepareSessionResume(connection.negotiatedCapabilities, "s1", first.snapshot.records);
  const resumed = (await subscribe(offer.args)).value;
  assert.deepEqual(resumed.snapshot.records, []);
  assert.deepEqual(offer.restore(resumed), first.snapshot);
  sessions.closeConnection(connection.id);
  state.onFollow = () => { state.acl++; };
  assert.equal((await subscribe(offer.args)).error.code, "session/not-found");
  assert.deepEqual(sessions.activeSubscriptionIds(), []);
  state.allowed = false;
  assert.equal((await subscribe(offer.args)).error.code, "auth/role-forbidden");
  assert.equal(state.calls.length, 3);
});
