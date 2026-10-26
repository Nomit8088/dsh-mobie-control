import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ACCOUNT_API_ORIGIN, ACCOUNT_SESSION_SETTING, createDeepSeekAccount } from "../src/agent/account.ts";

const ISSUER = "https://platform.deepseek.com";
const REDIRECT = "http://127.0.0.1:43123/oauth/callback";
const VERIFIER = Buffer.alloc(32, 1).toString("base64url");
const STATE = Buffer.alloc(32, 2).toString("base64url");
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const DEVICE = "82aef630-a78f-41d6-87c0-20da81fe893a";
const grant = (token = "test-account-grant") => ({ version: 1, issuer: ISSUER, token });
const initData = () => ({ authorize_url: ISSUER + "/dsh/authorize?ticket=fixture", authorize_id: "test-authorization", expires_in: 300 });
const exchangeData = () => ({ token: "test-account-grant", authorized_url: ISSUER + "/dsh/authorized?ticket=fixture" });
const envelope = (biz_data) => ({ code: 0, data: { biz_code: 0, biz_data } });
const response = (data) => new Response(JSON.stringify(envelope(data)), { headers: { "content-type": "application/json" } });
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
async function until(predicate) {
  for (let index = 0; index < 2000; index += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
  assert.fail("expected asynchronous phase was not reached");
}
function fixture(overrides = {}) {
  const values = new Map();
  const calls = [];
  const opened = [];
  const events = [];
  const hashInputs = [];
  const startedStates = [];
  let randomIndex = 0;
  const store = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => { values.set(key, value); events.push("set"); },
    delete: async (key) => { values.delete(key); events.push("delete"); },
    keys: async () => [...values.keys()],
  };
  const options = {
    store,
    callback: {
      start: async (state) => { startedStates.push(state); events.push("start"); return { redirectUri: REDIRECT }; },
      waitForCallback: async () => { events.push("wait"); return "fixture-code"; },
      cancel: async () => { events.push("cancel"); },
    },
    randomToken: async () => [VERIFIER, STATE][randomIndex++ % 2],
    sha256Base64url: async (value) => { hashInputs.push(value); return createHash("sha256").update(value).digest("base64url"); },
    deviceId: async () => DEVICE,
    openBrowser: async (url) => { opened.push(url); events.push("open"); },
    appVersion: "0.1.0",
    osVersion: "Android 16",
    ...overrides,
  };
  const handler = overrides.fetchImpl ?? (async (url) => response(url.endsWith("auth_init") ? initData() : url.endsWith("auth_exchange") ? exchangeData() : null));
  options.fetchImpl = async (url, request) => {
    calls.push({ url, ...request, parsedBody: request.body === undefined ? undefined : JSON.parse(request.body) });
    events.push(new URL(url).pathname.split("/").at(-1));
    return handler(url, request);
  };
  return { account: createDeepSeekAccount(options), values, calls, opened, events, hashInputs, startedStates, options, store };
}

// All requests in this suite are injected fakes; no account endpoints are contacted.
test("RN-free account factory performs DSH web PKCE contract and persists only issuer/token", async () => {
  const f = fixture();
  assert.equal(ACCOUNT_API_ORIGIN, "https://api.deepseek.com");
  assert.equal(await f.account.hasSession(), false);
  await f.account.signIn();
  assert.equal(await f.account.hasSession(), true);
  assert.equal(await f.account.getToken(), "test-account-grant");
  assert.deepEqual(JSON.parse(f.values.get(ACCOUNT_SESSION_SETTING)), grant());
  assert.deepEqual(f.hashInputs, [VERIFIER]);
  assert.deepEqual(f.startedStates, [STATE]);
  assert.deepEqual(f.opened, [initData().authorize_url]);
  assert.ok(f.events.indexOf("wait") < f.events.indexOf("open"));
  assert.deepEqual(f.calls.map((call) => call.url), [ISSUER + "/auth-api/v0/dsh/auth_init", ISSUER + "/auth-api/v0/dsh/auth_exchange"]);
  assert.deepEqual(f.calls[0].parsedBody, { code_challenge: CHALLENGE, code_challenge_method: "S256", state: STATE, redirect_uri: REDIRECT, locale: "zh_CN", login_source: "web" });
  assert.deepEqual(f.calls[1].parsedBody, { code: "fixture-code", code_verifier: VERIFIER, redirect_uri: REDIRECT, device_id: DEVICE, device_model: "android", os_version: "Android 16" });
  for (const call of f.calls) {
    assert.equal(call.redirect, "error");
    assert.equal(call.credentials, "omit");
    assert.equal(call.headers["x-client-platform"], "web");
    assert.equal(call.headers["x-client-bundle-id"], "");
    assert.equal(call.headers["x-client-version"], "0.1.0");
    assert.equal(call.headers["x-client-locale"], "zh_CN");
    assert.equal(call.headers["x-client-timezone-offset"], String(-new Date().getTimezoneOffset() * 60));
    assert.equal(call.headers.authorization, undefined);
    assert.equal(call.headers["x-dsh-auth-token"], undefined);
    assert.equal(call.signal instanceof AbortSignal, true);
  }
  assert.deepEqual(Object.keys(f.account).sort(), ["cancelSignIn", "getToken", "hasSession", "rejectToken", "signIn", "signOut"].sort());
});

test("session restore requires the fixed issuer, version and visible ASCII token", async () => {
  const f = fixture();
  for (const raw of ["not json", "null", JSON.stringify({ token: "x" }), JSON.stringify({ ...grant(), issuer: "https://evil.example" }), JSON.stringify({ ...grant(), version: 2 }), JSON.stringify(grant("bad\r\ntoken")), JSON.stringify(grant("")), JSON.stringify(grant("汉字"))]) {
    f.values.set(ACCOUNT_SESSION_SETTING, raw);
    assert.equal(await f.account.getToken(), null);
    assert.equal(await f.account.hasSession(), false);
  }
  f.values.set(ACCOUNT_SESSION_SETTING, JSON.stringify(grant()));
  assert.equal(await f.account.getToken(), "test-account-grant");
  assert.equal(f.calls.length, 0);
});

test("rejectToken deletes only a matching token and never clears a newer session", async () => {
  const f = fixture();
  f.values.set(ACCOUNT_SESSION_SETTING, JSON.stringify(grant("new-grant")));
  await f.account.rejectToken("old-grant");
  assert.equal(await f.account.getToken(), "new-grant");
  await f.account.rejectToken("new-grant");
  assert.equal(await f.account.getToken(), null);
  assert.equal(f.calls.length, 0);
});

test("signOut deletes locally before logout and does not restore after remote failure", async () => {
  const pending = deferred();
  const f = fixture({ fetchImpl: async () => pending.promise });
  f.values.set(ACCOUNT_SESSION_SETTING, JSON.stringify(grant()));
  const logout = f.account.signOut();
  await until(() => f.calls.length === 1);
  assert.equal(await f.account.getToken(), null);
  assert.equal(f.calls[0].url, ISSUER + "/auth-api/v0/users/logout");
  assert.equal(f.calls[0].headers["x-dsh-auth-token"], "test-account-grant");
  assert.equal(f.calls[0].body, undefined);
  pending.reject(new Error("private remote error"));
  await logout;
  assert.equal(await f.account.hasSession(), false);
  await f.account.signOut();
  assert.equal(f.calls.length, 1);
});

test("strict envelope rejects malformed JSON, API/business errors and missing fields without exposing bodies", async (t) => {
  for (const payload of ["not json secret", "null", "[]", '{}', '{"code":"0","data":{"biz_code":0,"biz_data":{}}}', JSON.stringify({ code: 1, msg: "secret", data: { biz_code: 0, biz_data: initData() } }), JSON.stringify({ code: 0, data: { biz_code: 1, biz_data: initData() } }), JSON.stringify({ code: 0, data: { biz_code: "0", biz_data: initData() } }), JSON.stringify({ code: 0, data: { biz_code: 0 } })]) {
    await t.test("rejects invalid envelope", async () => {
      const f = fixture({ fetchImpl: async () => new Response(payload) });
      await assert.rejects(f.account.signIn(), (error) => error.message === "account: protocol" && error.cause === undefined);
      assert.equal(await f.account.hasSession(), false);
      assert.equal(f.opened.length, 0);
    });
  }
});

test("init parser requires a nonempty authorization ID and positive finite expiry", async (t) => {
  for (const patch of [{ authorize_id: "" }, { authorize_id: 42 }, { expires_in: 0 }, { expires_in: -1 }, { expires_in: "300" }, { expires_in: null }]) {
    await t.test("rejects invalid initialization", async () => {
      const f = fixture({ fetchImpl: async () => response({ ...initData(), ...patch }) });
      await assert.rejects(f.account.signIn(), { message: "account: protocol" });
      assert.equal(await f.account.hasSession(), false);
    });
  }
});

test("authorize and authorized URLs require exact platform origin/path without credentials or fragments", async (t) => {
  for (const suffix of ["auth_init", "auth_exchange"]) {
    const path = suffix === "auth_init" ? "/dsh/authorize" : "/dsh/authorized";
    for (const badUrl of ["https://evil.example" + path, "http://platform.deepseek.com" + path, ISSUER + ":444" + path, ISSUER + path + "/", ISSUER + "/wrong", "https://user:pass@platform.deepseek.com" + path, ISSUER + path + "#secret", "/dsh/authorize", "not a url"]) {
      await t.test(suffix + " rejects unsafe destination", async () => {
        const f = fixture({ fetchImpl: async (url) => response(url.endsWith(suffix)
          ? { ...(suffix === "auth_init" ? initData() : exchangeData()), [suffix === "auth_init" ? "authorize_url" : "authorized_url"]: badUrl }
          : url.endsWith("auth_init") ? initData() : null) });
        await assert.rejects(f.account.signIn(), { message: "account: protocol" });
        assert.equal(await f.account.hasSession(), false);
        assert.equal(f.values.has(ACCOUNT_SESSION_SETTING), false);
      });
    }
  }
});

test("redirect URI must be a port-specific 127.0.0.1 callback with no query or fragment", async (t) => {
  for (const redirectUri of ["http://localhost:43123/oauth/callback", "http://127.0.0.1/oauth/callback", "https://127.0.0.1:43123/oauth/callback", "http://127.0.0.1:43123/other", REDIRECT + "?state=x", REDIRECT + "#x", "http://u:p@127.0.0.1:43123/oauth/callback", "https://evil.example/oauth/callback"]) {
    await t.test("rejects unsafe callback listener", async () => {
      const f = fixture({ callback: { start: async () => ({ redirectUri }), waitForCallback: async () => "code", cancel: async () => {} } });
      await assert.rejects(f.account.signIn(), { message: "account: protocol" });
      assert.equal(f.calls.length, 0);
    });
  }
});

test("rejects invalid randomness, PKCE, device IDs, callback code and exchanged token", async (t) => {
  const cases = [
    { randomToken: async () => "too-short" },
    { randomToken: async () => STATE }, // verifier and state must be independent
    { sha256Base64url: async () => "invalid-hash" },
    { deviceId: async () => "not-a-uuid" },
    { callback: { start: async () => ({ redirectUri: REDIRECT }), waitForCallback: async () => "", cancel: async () => {} } },
    ...["", "with space", "with\nnewline", "汉字"].map((token) => ({ fetchImpl: async (url) => response(url.endsWith("auth_init") ? initData() : url.endsWith("auth_exchange") ? { ...exchangeData(), token } : null) })),
  ];
  for (const options of cases) await t.test("rejects invalid protocol input", async () => {
    const f = fixture(options);
    await assert.rejects(f.account.signIn(), { message: "account: protocol" });
    assert.equal(await f.account.hasSession(), false);
  });
});

test("network/dependency/storage errors never leak sensitive response text, exceptions or URLs", async (t) => {
  const secret = "fixture-private-value https://secret.example/path";
  for (const options of [
    { fetchImpl: async () => { throw new Error(secret); } },
    { fetchImpl: async () => new Response(secret, { status: 500 }) },
    { openBrowser: async () => { throw new Error(secret); } },
    { deviceId: async () => { throw new Error(secret); } },
    { store: { get: async () => { throw new Error(secret); }, set: async () => { throw new Error(secret); }, delete: async () => { throw new Error(secret); }, keys: async () => [] } },
  ]) await t.test("uses only stable account error", async () => {
    const f = fixture(options);
    await assert.rejects(f.account.signIn(), (error) => /^account: (network|protocol|storage|service|browser)$/.test(error.message) && !String(error.stack).includes(secret) && error.cause === undefined);
  });
});

test("rejects oversized streamed and native text-only responses", async (t) => {
  for (const fetchImpl of [async () => new Response("x".repeat(65_537)), async () => ({ ok: true, text: async () => "汉".repeat(22_000) })]) {
    await t.test("response limit", async () => {
      const f = fixture({ fetchImpl });
      await assert.rejects(f.account.signIn(), { message: "account: protocol" });
    });
  }
});

test("rejects redirected responses even when an injected fetch ignores redirect:error", async () => {
  const f = fixture({ fetchImpl: async () => ({ ok: true, redirected: true, url: "https://evil.example", text: async () => JSON.stringify(envelope(initData())) }) });
  await assert.rejects(f.account.signIn(), { message: "account: protocol" });
  assert.equal(f.opened.length, 0);
});

test("cancel during browser wait sends auth_cancel and cannot establish a session", async () => {
  const callback = deferred();
  const f = fixture({ callback: { start: async () => ({ redirectUri: REDIRECT }), waitForCallback: () => callback.promise, cancel: async () => {} } });
  const signingIn = f.account.signIn();
  const rejected = assert.rejects(signingIn, { message: "account: cancelled" });
  await until(() => f.opened.length === 1);
  await f.account.cancelSignIn();
  await rejected;
  callback.resolve("late-code");
  await Promise.resolve();
  assert.equal(await f.account.hasSession(), false);
  const cancellation = f.calls.find((call) => call.url.endsWith("auth_cancel"));
  assert.deepEqual(cancellation.parsedBody, { authorize_id: "test-authorization", code_verifier: VERIFIER });
  assert.equal(f.calls.some((call) => call.url.endsWith("auth_exchange")), false);
});

test("cancelSignIn completes local cleanup without waiting for an unresponsive auth_cancel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const callback = deferred();
  const remote = deferred();
  let callbackClosed = false;
  const f = fixture({
    callback: {
      start: async () => ({ redirectUri: REDIRECT }),
      waitForCallback: () => callback.promise,
      cancel: async () => { callbackClosed = true; },
    },
    fetchImpl: async (url) => url.endsWith("auth_cancel") ? remote.promise : response(initData()),
  });
  const rejected = assert.rejects(f.account.signIn(), { message: "account: cancelled" });
  await until(() => f.opened.length === 1);
  let finished = false;
  const cancelling = f.account.cancelSignIn().then(() => { finished = true; });
  await until(() => finished);
  await Promise.all([cancelling, rejected]);
  assert.equal(callbackClosed, true);
  assert.equal(await f.account.hasSession(), false);
  const cancellation = f.calls.find((call) => call.url.endsWith("auth_cancel"));
  assert.ok(cancellation);
  assert.equal(cancellation.signal.aborted, false);
  callback.resolve("late-code");
  t.mock.timers.tick(30_000);
  await until(() => cancellation.signal.aborted);
  remote.resolve(response(null));
  assert.equal(await f.account.hasSession(), false);
});

test("signOut completes local deletion without waiting for an unresponsive logout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const remote = deferred();
  const f = fixture({ fetchImpl: () => remote.promise });
  f.values.set(ACCOUNT_SESSION_SETTING, JSON.stringify(grant()));
  let finished = false;
  const logout = f.account.signOut().then(() => { finished = true; });
  await until(() => finished);
  await logout;
  assert.equal(await f.account.getToken(), null);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, ISSUER + "/auth-api/v0/users/logout");
  assert.equal(f.calls[0].signal.aborted, false);
  t.mock.timers.tick(30_000);
  await until(() => f.calls[0].signal.aborted);
  remote.reject(new Error("private remote failure"));
  assert.equal(await f.account.hasSession(), false);
});

test("signOut also completes while an active attempt's remote cancellation is unresponsive", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const callback = deferred();
  const remote = deferred();
  let callbackClosed = false;
  const f = fixture({
    callback: {
      start: async () => ({ redirectUri: REDIRECT }),
      waitForCallback: () => callback.promise,
      cancel: async () => { callbackClosed = true; },
    },
    fetchImpl: async (url) => url.endsWith("auth_cancel") ? remote.promise : response(initData()),
  });
  const rejected = assert.rejects(f.account.signIn(), { message: "account: cancelled" });
  await until(() => f.opened.length === 1);
  let finished = false;
  const logout = f.account.signOut().then(() => { finished = true; });
  await until(() => finished);
  await Promise.all([logout, rejected]);
  assert.equal(callbackClosed, true);
  assert.equal(await f.account.hasSession(), false);
  const cancellation = f.calls.find((call) => call.url.endsWith("auth_cancel"));
  assert.ok(cancellation);
  assert.equal(cancellation.signal.aborted, false);
  callback.resolve("late-code");
  t.mock.timers.tick(30_000);
  await until(() => cancellation.signal.aborted);
  remote.resolve(response(null));
  assert.equal(f.calls.some((call) => call.url.endsWith("auth_exchange")), false);
});

test("cancel during non-cooperative exchange discards its late successful response", async () => {
  const exchange = deferred();
  const f = fixture({ fetchImpl: async (url) => url.endsWith("auth_exchange") ? exchange.promise : response(url.endsWith("auth_init") ? initData() : null) });
  const signingIn = f.account.signIn();
  const rejected = assert.rejects(signingIn, { message: "account: cancelled" });
  await until(() => f.calls.some((call) => call.url.endsWith("auth_exchange")));
  await f.account.cancelSignIn();
  await rejected;
  exchange.resolve(response(exchangeData()));
  await until(() => f.calls.some((call) => call.url.endsWith("auth_cancel")));
  assert.equal(await f.account.hasSession(), false);
  assert.equal(f.values.has(ACCOUNT_SESSION_SETTING), false);
});

test("signOut during exchange prevents a late response from signing back in", async () => {
  const exchange = deferred();
  const f = fixture({ fetchImpl: async (url) => url.endsWith("auth_exchange") ? exchange.promise : response(url.endsWith("auth_init") ? initData() : null) });
  const rejected = assert.rejects(f.account.signIn(), { message: "account: cancelled" });
  await until(() => f.calls.some((call) => call.url.endsWith("auth_exchange")));
  await f.account.signOut();
  exchange.resolve(response(exchangeData()));
  await rejected;
  assert.equal(await f.account.getToken(), null);
});

test("cancel during SecureStore write waits for rollback before reporting completion", async () => {
  const writing = deferred();
  const release = deferred();
  const f = fixture();
  f.options.store.set = async (key, value) => { writing.resolve(); await release.promise; f.values.set(key, value); };
  const rejected = assert.rejects(f.account.signIn(), { message: "account: cancelled" });
  await writing.promise;
  let finished = false;
  const cancelling = f.account.cancelSignIn().then(() => { finished = true; });
  await Promise.resolve();
  assert.equal(finished, false);
  release.resolve();
  await Promise.all([cancelling, rejected]);
  assert.equal(await f.account.hasSession(), false);
});

test("cancel after the secure write continuation still rolls back before completion", async () => {
  const f = fixture();
  let cancelling;
  f.options.store.set = async (key, value) => {
    f.values.set(key, value);
    queueMicrotask(() => queueMicrotask(() => { cancelling = f.account.cancelSignIn(); }));
  };
  const rejected = assert.rejects(f.account.signIn(), { message: "account: cancelled" });
  await until(() => cancelling !== undefined);
  await Promise.all([cancelling, rejected]);
  assert.equal(f.values.has(ACCOUNT_SESSION_SETTING), false);
});

test("a replacement attempt can commit while the older exchange is still unresolved", async () => {
  const oldExchange = deferred();
  let exchanges = 0;
  const f = fixture({ fetchImpl: async (url) => url.endsWith("auth_exchange")
    ? (++exchanges === 1 ? oldExchange.promise : response({ ...exchangeData(), token: "new-grant" }))
    : response(url.endsWith("auth_init") ? initData() : null) });
  const rejected = assert.rejects(f.account.signIn(), { message: "account: cancelled" });
  await until(() => exchanges === 1);
  await f.account.signIn();
  await rejected;
  oldExchange.resolve(response({ ...exchangeData(), token: "old-grant" }));
  assert.equal(await f.account.getToken(), "new-grant");
  await f.account.rejectToken("old-grant");
  assert.equal(await f.account.getToken(), "new-grant");
});

test("30-second request deadline works even when fetch ignores abort", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const never = deferred();
  const f = fixture({ fetchImpl: async () => never.promise });
  const rejected = assert.rejects(f.account.signIn(), { message: "account: timeout" });
  await until(() => f.calls.length === 1);
  t.mock.timers.tick(29_999);
  assert.equal(f.calls[0].signal.aborted, false);
  t.mock.timers.tick(1);
  await rejected;
  assert.equal(f.calls[0].signal.aborted, true);
  never.resolve(response(initData()));
  assert.equal(await f.account.hasSession(), false);
});

test("30-second request deadline covers a stalled response body", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const body = deferred();
  const f = fixture({ fetchImpl: async () => ({ ok: true, text: async () => body.promise }) });
  const rejected = assert.rejects(f.account.signIn(), { message: "account: timeout" });
  await until(() => f.calls.length === 1);
  t.mock.timers.tick(30_000);
  await rejected;
  body.resolve(JSON.stringify(envelope(initData())));
  assert.equal(await f.account.hasSession(), false);
});

test("request timeout cancels an unfinished response stream", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"code":')); },
    cancel() { cancelled = true; },
  });
  const f = fixture({ fetchImpl: async () => new Response(stream) });
  const rejected = assert.rejects(f.account.signIn(), { message: "account: timeout" });
  await until(() => stream.locked);
  t.mock.timers.tick(30_000);
  await rejected;
  assert.equal(cancelled, true);
});

test("five-minute overall TTL starts before async preparation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const random = deferred();
  const f = fixture({ randomToken: () => random.promise });
  const rejected = assert.rejects(f.account.signIn(), { message: "account: expired" });
  t.mock.timers.tick(300_000);
  await rejected;
  random.resolve(VERIFIER);
  assert.equal(f.calls.length, 0);
  assert.equal(await f.account.hasSession(), false);
});

test("server expires_in shortens but never extends the five-minute deadline", async (t) => {
  for (const [expires, lifetime] of [[1, 1000], [3600, 300_000]]) await t.test("bounded server TTL", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const callback = deferred();
    const f = fixture({ callback: { start: async () => ({ redirectUri: REDIRECT }), waitForCallback: () => callback.promise, cancel: async () => {} }, fetchImpl: async (url) => response(url.endsWith("auth_init") ? { ...initData(), expires_in: expires } : null) });
    const rejected = assert.rejects(f.account.signIn(), { message: "account: expired" });
    await until(() => f.opened.length === 1);
    context.mock.timers.tick(lifetime);
    await rejected;
    callback.resolve("too-late");
    assert.equal(await f.account.hasSession(), false);
  });
});

test("TTL also prevents committing an exchange result after browser time was consumed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const callback = deferred();
  const exchange = deferred();
  const f = fixture({ callback: { start: async () => ({ redirectUri: REDIRECT }), waitForCallback: () => callback.promise, cancel: async () => {} }, fetchImpl: async (url) => url.endsWith("auth_exchange") ? exchange.promise : response(url.endsWith("auth_init") ? initData() : null) });
  const rejected = assert.rejects(f.account.signIn(), { message: "account: expired" });
  await until(() => f.opened.length === 1);
  t.mock.timers.tick(299_000);
  callback.resolve("fixture-code");
  await until(() => f.calls.some((call) => call.url.endsWith("auth_exchange")));
  t.mock.timers.tick(1000);
  await rejected;
  exchange.resolve(response(exchangeData()));
  assert.equal(await f.account.hasSession(), false);
});

test("Android account requests identify Cetus so the authorization edge does not see the blocked okhttp default", async () => {
  const f = fixture({ fetchImpl: async (url, request) => {
    assert.equal(request.headers["user-agent"], "Cetus/0.1.0 (Android; DeepSeek Harness)");
    assert.equal(request.headers.accept, "application/json");
    return response(url.endsWith("auth_init") ? initData() : exchangeData());
  } });
  const phases = [];
  await f.account.signIn((phase) => phases.push(phase));
  assert.deepEqual(phases, ["preparing", "opening-browser", "waiting-browser", "exchanging", "saving"]);
  assert.deepEqual(f.opened, [initData().authorize_url]);
  assert.equal(await f.account.hasSession(), true);
});

test("HTTP blocking, rate limits and service outages stay distinct from network failures", async (t) => {
  for (const [status, contentType, code] of [
    [429, "text/html; charset=utf-8", "blocked"],
    [403, "application/json", "blocked"],
    [429, "application/json", "rate-limited"],
    [503, "text/html", "service"],
    [500, "application/json", "service"],
  ]) await t.test(`${status} ${contentType}`, async () => {
    const f = fixture({ fetchImpl: async () => new Response("private upstream details", { status, headers: { "content-type": contentType } }) });
    await assert.rejects(f.account.signIn(), { message: `account: ${code}` });
    assert.equal(f.opened.length, 0);
    assert.equal(await f.account.hasSession(), false);
    assert.ok(f.events.includes("cancel"));
    assert.equal(f.calls.length, 1);
  });
});

test("missing browser is reported after init and cancels the remote authorization", async () => {
  const f = fixture({ openBrowser: async () => { throw new Error("private browser failure"); } });
  await assert.rejects(f.account.signIn(), { message: "account: browser" });
  assert.equal(f.calls.some((call) => call.url.endsWith("auth_cancel")), true);
  assert.equal(f.calls.some((call) => call.url.endsWith("auth_exchange")), false);
  assert.equal(await f.account.hasSession(), false);
});

test("a failing progress observer cannot fail login", async () => {
  const f = fixture();
  await f.account.signIn(() => { throw new Error("UI observer failed"); });
  assert.equal(await f.account.hasSession(), true);
});
