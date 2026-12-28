import assert from "node:assert/strict";
import test from "node:test";
import { fakeTransport, fixture, makeStore } from "./platform-business-harness.mjs";
import { diagnosticLines, failureLabel, foregroundFailureDelay, networkRetryCanWake } from "../src/ui/codex/platform-account-view.ts";
import { observeDefaultNetwork } from "../src/native/default-network.ts";
import { recoveryDraftText } from "../src/store/platform-session-recovery.ts";

function setup(t, options = {}) {
  const f = fixture();
  const transport = fakeTransport(f);
  const open = transport.openSocket;
  const stats = { issued: 0, dialed: 0, sent: 0, diagnostics: [], routes: [] };
  let now = 0;
  t.mock.method(performance, "now", () => now);
  transport.openSocket = (url, pin, callbacks) => {
    stats.routes.push({ url, pin });
    if (++stats.dialed > (options.failures ?? 1)) return open(url, pin, callbacks);
    const reject = () => callbacks.onError("private-data", options.code ?? "ERR_BRIDGE_UNAVAILABLE", {
      httpStatus: options.httpStatus ?? 503, retryAfterMs: options.delay ?? 7000, authorityRefreshing: true,
    });
    queueMicrotask(() => options.afterOffer ? callbacks.onOpen() : reject());
    return { close() {}, send() { stats.sent++; reject(); } };
  };
  const registration = { registrationId: f.registrationId, epoch: 1 };
  const { store, account } = makeStore(f, { transport, verifiedRegistration: () => registration });
  account.recordConnectionDiagnostic = item => stats.diagnostics.push(item);
  account.prepareBusinessConnect = async () => {
    stats.issued++;
    return { ok: true, value: { binding: f.verifiedBinding, activation: { lease: f.leasePayload, signedLease: f.leaseEnvelope } } };
  };
  account.canRetryBusinessLease = () => true;
  const target = { hostId: f.verifiedBinding.hostId, registrationId: f.registrationId };
  const connect = () => store.connect(target);
  t.after(() => store.invalidateConnections());
  return { f, store, account, registration, target, stats, connect, advance(ms) { now += ms; } };
}

test("only an explicit pre-offer 503 can reuse a lease and suppress duplicate foreground and background issuance", async t => {
  const { store, target, stats, connect, advance } = setup(t, { failures: 2 });
  const failure = await connect();
  assert.equal(failure.status, 503);
  assert.equal(foregroundFailureDelay(42, failure), 7000);
  assert.equal(failureLabel(failure, "", true), "电脑正在恢复平台连接");
  advance(2000);
  const hold = store.holdBackground(target.hostId, target.registrationId, new AbortController().signal, () => {});
  assert.equal((await hold.ready).retryAfterMs, 5000);
  assert.equal((await connect()).retryAfterMs, 5000);
  assert.equal(stats.dialed, 1);
  advance(5000);
  assert.equal((await connect()).status, 503);
  advance(7000);
  assert.deepEqual(await connect(), { ok: true });
  assert.equal(stats.issued, 1);
  assert.equal(stats.sent, 0);
  const lines = diagnosticLines(stats.diagnostics.map(connection => ({ connection, durationMs: 0, at: 0 })));
  assert.ok(lines.some(s => /电脑正在刷新授权.*HTTP 503，7000 ms/.test(s)));
  assert.ok(lines.some(s => /复用未发送租约.*503 累计 2 次.*恢复用时 14000 ms/.test(s)));
  assert.doesNotMatch(lines.join(" "), /private-data|lease_|reg_/);
});

for (const [name, options, change] of [
  ["error after sending offer", { afterOffer: true }],
  ["U04 an HTTP 404 at the original Bridge", { httpStatus: 404, code: "ERR_BRIDGE_ENDPOINT_NOT_FOUND" }],
  ["U04 a pin mismatch even with a 503 hint", { code: "ERR_TLS_PIN_MISMATCH" }],
  ["missing upgrade evidence", { httpStatus: 0 }],
  ["expired retry window", {}, h => h.advance(30_000)],
  ["expired local lease", {}, h => { h.account.canRetryBusinessLease = () => false; }],
  ["changed generation", {}, h => h.account.bumpConnection()],
  ["new registration epoch", {}, h => h.registration.epoch++],
  ["lost host access", {}, h => h.store.reconcileHosts([])],
  ["retired login", {}, h => h.store.invalidateConnections()],
]) test(`discard preflight on ${name}`, async t => {
  const h = setup(t, options);
  assert.equal((await h.connect()).ok, false);
  assert.equal(h.stats.sent, options.afterOffer ? 1 : 0);
  h.advance(7000);
  change?.(h);
  assert.deepEqual(await h.connect(), { ok: true });
  assert.equal(h.stats.issued, 2);
  const expected = { url: h.f.verifiedBinding.socketUrl, pin: h.f.pinBytes.toString("base64url") };
  assert.deepEqual(h.stats.routes, [expected, expected]);
});

test("a changed registration never inherits the previous registration's backoff", async t => {
  const h = setup(t);
  assert.equal((await h.connect()).status, 503);
  h.registration.epoch++;
  assert.deepEqual(await h.connect(), { ok: true });
  assert.equal(h.stats.issued, 2);
  assert.equal(h.stats.dialed, 2);
});

test("invalid retry hints use five seconds, transient errors back off and hard failures stop", async t => {
  const { connect } = setup(t, { delay: -1000 });
  assert.equal((await connect()).retryAfterMs, 5000);
  const error = { ok: false, error: "connection-unavailable", stage: "ws" };
  assert.equal(foregroundFailureDelay(9, { ...error, code: "ERR_BRIDGE_UNAVAILABLE" }), 5000);
  assert.equal(foregroundFailureDelay(9, { ...error, code: "ERR_TRANSPORT" }), 60_000);
  for (const code of ["ERR_TLS_PIN_MISMATCH", "ERR_BRIDGE_ENDPOINT_NOT_FOUND", "permission/denied", "auth/binding-revoked"]) {
    assert.equal(foregroundFailureDelay(0, { ...error, code, recoverable: true }), null);
  }
});

test("a generation change during trusted time synchronization precludes a second dial", async t => {
  const h = setup(t);
  assert.equal((await h.connect()).status, 503);
  h.advance(7000);
  h.account.ensureBusinessTime = async () => { h.account.bumpConnection(); return { ok: true, value: "synced" }; };
  assert.equal((await h.connect()).code, "stale-generation");
  assert.equal(h.stats.dialed, 1);
});

test("a late first preflight cannot dial or carry a retry into a new generation", async t => {
  const h = setup(t, { failures: 0 });
  const prepare = h.account.prepareBusinessConnect;
  h.account.prepareBusinessConnect = async () => {
    const prepared = await prepare();
    h.account.bumpConnection();
    return prepared;
  };
  assert.equal((await h.connect()).code, "stale-generation");
  assert.equal(h.stats.dialed, 0);
  h.account.prepareBusinessConnect = prepare;
  assert.deepEqual(await h.connect(), { ok: true });
  assert.equal(h.stats.issued, 2);
  assert.equal(h.stats.dialed, 1);
});

test("offline text survives automatic recovery only for the same session selection and registration", () => {
  const target = { sessionId: "a", bindingId: "b" };
  const draft = { target, text: "still editing", epoch: 2 };
  assert.equal(recoveryDraftText(target, 2, draft), draft.text);
  assert.equal(recoveryDraftText({ ...target }, 2, draft), "");
  assert.equal(recoveryDraftText(target, 3, draft), "");
  assert.equal(recoveryDraftText(null, 2, draft), "");
  assert.equal(recoveryDraftText(target, 2, null), "");
});

test("network notifications re-read default availability and preserve compatibility with missing facts", () => {
  const old = observeDefaultNetwork({});
  assert.equal(old.getSnapshot(), "unknown");
  old.subscribe(() => assert.fail())();
  let facts = {};
  let notify;
  const network = observeDefaultNetwork({
    getDefaultNetworkStatus() { return facts; },
    addListener(name, callback) {
      assert.equal(name, "onDefaultNetworkChanged");
      notify = callback;
      return { remove() { notify = undefined; } };
    },
  });
  const states = [];
  const remove = network.subscribe(() => states.push(network.getSnapshot()));
  assert.equal(network.getSnapshot(), "unknown");
  facts = { networkAvailable: false };
  notify();
  facts = { networkAvailable: true, networkBlocked: true };
  notify();
  facts = { networkAvailable: true };
  notify();
  assert.deepEqual(states, ["offline", "offline", "online"]);
  remove();
  assert.equal(notify, undefined);
});

test("only ordinary network errors can wake early when the phone regains connectivity", () => {
  const failure = { ok: false, error: "connection-unavailable", stage: "ws" };
  assert.equal(networkRetryCanWake({ ...failure, code: "ERR_TRANSPORT" }), true);
  assert.equal(networkRetryCanWake({ ...failure, error: "network", code: "network", recoverable: true }), true);
  for (const code of ["rate/limited", "ERR_BRIDGE_UNAVAILABLE", "ERR_TLS_PIN_MISMATCH", "permission/denied", "auth/binding-revoked"]) {
    assert.equal(networkRetryCanWake({ ...failure, code, recoverable: true }), false);
  }
  for (const status of [403, 429, 503]) assert.equal(networkRetryCanWake({ ...failure, status }), false);
  assert.equal(networkRetryCanWake({ ...failure, retryAfterMs: 5000 }), false);
});
