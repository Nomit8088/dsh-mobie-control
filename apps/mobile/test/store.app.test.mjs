/**
 * Store integration tests with the fake AppClient
 * (`node --test apps/mobile/test/store.*.test.mjs`).
 *
 * Covers: init/connect, session open + event routing, create/send/stop,
 * queue vs steer copy, retry with the same requestId, pending centre states,
 * host-switch transient cleanup, revocation handling, foreground hooks,
 * self-check PASS/FAIL rows (never fabricated), pairing flow and the chat
 * back-navigation invariants (chat always has a parent route to return to).
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(options = {}) {
  const deps = createFakeDeps(options);
  const store = createAppStore(deps);
  return { deps, store };
}

async function bootstrapped(options = {}) {
  const context = setup(options);
  await context.store.getState().init();
  await flush();
  return context;
}

function approvalFrame(overrides = {}) {
  return {
    t: "approval/request",
    pendingId: "p_1",
    sessionId: "s_1",
    agentId: "a_1",
    toolName: "bash",
    callId: "call_1",
    displayReason: "运行测试",
    createdAt: 1_760_000_000_000,
    answerable: true,
    ...overrides,
  };
}

function questionFrame(overrides = {}) {
  return {
    t: "question/request",
    pendingId: "q_1",
    sessionId: "s_1",
    agentId: "a_1",
    callId: "call_2",
    phase: "open",
    answerPath: "waterfall",
    questions: [{ id: "q1", question: "选哪组？", options: [{ label: "单元" }], multiSelect: false, allowCustom: true }],
    createdAt: 1_760_000_000_000,
    answerable: true,
    ...overrides,
  };
}

function pairingUri({ hostId = "h_0123456789abcdef0123456789abcdef", exp = Date.now() + 60_000 } = {}) {
  const params = new URLSearchParams();
  params.set("v", "mobile/v2");
  params.set("u", "wss://192.168.1.8:3780/mobile/v2");
  params.set("h", hostId);
  params.set("hn", "书房 PC");
  params.set("hk", "B".repeat(43));
  params.set("fp", "A".repeat(43));
  params.set("c", "K7Q2-M4XZ");
  params.set("exp", String(exp));
  return "dshmobile://pair/v2?" + params.toString();
}

test("init loads hosts, connects the current host and refreshes sessions", async () => {
  const host = makeFakeHost();
  const { store, deps } = await bootstrapped({
    hosts: [host],
    sessions: [makeFakeSession({ sessionId: "s_1" })],
  });
  const state = store.getState();
  assert.equal(state.ready, true);
  assert.equal(state.currentHostId, host.hostId);
  assert.equal(state.phase.kind, "ready");
  assert.equal(state.hosts.length, 1);
  assert.equal(state.hosts[0].online, true);
  assert.equal(state.sessions.length, 1);
  assert.ok(deps.client.calls.some((call) => call.method === "connectHost"));
  store.getState().dispose();
});

test("bootError is surfaced instead of crashing when host store fails", async () => {
  const deps = createFakeDeps();
  deps.hostStore.list = async () => {
    throw new Error("secure store unavailable");
  };
  const store = createAppStore(deps);
  await store.getState().init();
  assert.equal(store.getState().ready, true);
  assert.match(store.getState().bootError ?? "", /secure store unavailable/);
  store.getState().dispose();
});

test("openSession applies the snapshot and routes events only for the active session", async () => {
  const { store, deps } = await bootstrapped({
    hosts: [makeFakeHost()],
    sessions: [makeFakeSession({ sessionId: "s_1" }), makeFakeSession({ sessionId: "s_2" })],
  });
  await store.getState().openSession("s_1", "构建会话");
  let state = store.getState();
  assert.equal(state.activeSessionId, "s_1");
  assert.equal(state.chat?.sessionId, "s_1");
  assert.equal(state.chat?.items.length, 2);
  assert.deepEqual(state.routes[state.routes.length - 1], { name: "chat", sessionId: "s_1", title: "构建会话" });

  deps.client.emitEvent("s_1", { type: "user/message", seq: 3, time: 1, data: {} });
  assert.equal(store.getState().chat?.items.length, 3);

  deps.client.emitEvent("s_2", { type: "user/message", seq: 1, time: 1, data: {} });
  assert.equal(store.getState().chat?.items.length, 3);

  await store.getState().closeSession();
  state = store.getState();
  assert.equal(state.activeSessionId, null);
  assert.equal(state.chat, null);
  assert.ok(deps.client.calls.some((call) => call.method === "closeSession"));
  store.getState().dispose();
});

test("opening a session from the control surface pushes chat on top of it", async () => {
  const { store } = await bootstrapped({
    hosts: [makeFakeHost()],
    sessions: [makeFakeSession({ sessionId: "s_1" })],
  });
  // Regression: openSession() used to replaceTop() the root route, leaving
  // ["chat"] as the whole stack. Back then had nothing to pop, so the user was
  // stuck on the (now empty) chat page.
  assert.deepEqual(store.getState().routes, [{ name: "hosts" }]);
  await store.getState().openSession("s_1", "构建会话");
  const routes = store.getState().routes;
  assert.equal(routes.length, 2);
  assert.equal(routes[0].name, "hosts");
  assert.deepEqual(routes[1], { name: "chat", sessionId: "s_1", title: "构建会话" });

  store.getState().leaveChat();
  assert.deepEqual(store.getState().routes, [{ name: "hosts" }]);
  assert.equal(store.getState().activeSessionId, null);
  store.getState().dispose();
});

test("chat can always be left, even from a stale single-route chat stack", async () => {
  const { store, deps } = await bootstrapped({
    hosts: [makeFakeHost()],
    sessions: [makeFakeSession({ sessionId: "s_1" })],
  });
  await store.getState().openSession("s_1");
  // Simulate the corrupted stack the old replaceTop() produced.
  store.getState().resetTo({ name: "chat", sessionId: "s_1" });
  assert.equal(store.getState().routes.length, 1);
  store.getState().leaveChat();
  assert.deepEqual(store.getState().routes, [{ name: "sessions" }]);
  assert.equal(store.getState().activeSessionId, null);
  assert.ok(deps.client.calls.some((call) => call.method === "closeSession"));

  // And the same recovery through the generic back() action.
  await store.getState().openSession("s_1");
  store.getState().resetTo({ name: "chat", sessionId: "s_1" });
  store.getState().back();
  assert.deepEqual(store.getState().routes, [{ name: "sessions" }]);
  assert.equal(store.getState().activeSessionId, null);
  store.getState().dispose();
});

test("back() from chat releases the subscription but never pops past the root", async () => {
  const { store, deps } = await bootstrapped({
    hosts: [makeFakeHost()],
    sessions: [makeFakeSession({ sessionId: "s_1" })],
  });
  await store.getState().openSession("s_1");
  store.getState().back();
  assert.deepEqual(store.getState().routes, [{ name: "hosts" }]);
  assert.equal(store.getState().activeSessionId, null);
  assert.ok(deps.client.calls.some((call) => call.method === "closeSession"));
  // Root: back() is a no-op, never an exception or an empty stack.
  store.getState().back();
  assert.deepEqual(store.getState().routes, [{ name: "hosts" }]);
  store.getState().dispose();
});

test("switching sessions keeps the control surface a single route", async () => {
  const { store } = await bootstrapped({
    hosts: [makeFakeHost()],
    sessions: [makeFakeSession({ sessionId: "s_1" }), makeFakeSession({ sessionId: "s_2" })],
  });
  await store.getState().openSession("s_1", "会话一");
  const afterFirst = store.getState().routes.length;
  await store.getState().openSession("s_2", "会话二");
  const state = store.getState();
  assert.equal(state.activeSessionId, "s_2");
  // Re-opening a session from the control surface must not stack screens:
  // the user stays on the same screen and Back never appears to do nothing.
  assert.equal(state.routes.length, afterFirst);
  assert.deepEqual(state.routes[state.routes.length - 1], { name: "chat", sessionId: "s_2", title: "会话二" });
  store.getState().dispose();
});

test("send queue vs steer and retry reuses the same requestId", async () => {
  const { store, deps } = await bootstrapped({
    hosts: [makeFakeHost()],
    sessions: [makeFakeSession({ sessionId: "s_1" })],
  });
  await store.getState().openSession("s_1");

  assert.equal(await store.getState().sendChatMessage("  你好  ", "queue"), true);
  let sends = deps.client.calls.filter((call) => call.method === "sendMessage");
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].args, {
    sessionId: "s_1",
    text: "你好",
    mode: "queue",
    requestId: sends[0].args.requestId,
  });
  const firstRequestId = sends[0].args.requestId;
  assert.match(store.getState().sendHint ?? "", /队列/);

  // Failed send keeps the attempt; explicit retry reuses the same requestId.
  deps.client.setFailSend(new Error("ECONNRESET"));
  assert.equal(await store.getState().sendChatMessage("再试一次", "steer"), false);
  stateAfterFail = store.getState();
  assert.match(stateAfterFail.sendError ?? "", /ECONNRESET/);
  assert.equal(stateAfterFail.lastSendAttempt?.mode, "steer");
  const retryId = stateAfterFail.lastSendAttempt?.requestId;
  assert.ok(retryId);
  deps.client.setFailSend(undefined);
  assert.equal(await store.getState().retryLastSend(), true);
  sends = deps.client.calls.filter((call) => call.method === "sendMessage");
  const retryCall = sends[sends.length - 1];
  assert.equal(retryCall.args.requestId, retryId);
  assert.equal(retryCall.args.text, "再试一次");
  assert.notEqual(retryId, firstRequestId);
  store.getState().dispose();
});

let stateAfterFail;

test("createSession opens a local draft; first send creates and opens the host session", async () => {
  const { store, deps } = await bootstrapped({ hosts: [makeFakeHost()], sessions: [] });
  assert.equal(await store.getState().createSession(), true);
  assert.equal(deps.client.calls.some((call) => call.method === "createSession"), false);
  assert.equal(store.getState().activeSessionId, null);
  assert.equal(store.getState().routes.at(-1).name, "draft");
  assert.equal(await store.getState().sendChatMessage("first message", "queue"), true);
  await flush();
  assert.ok(deps.client.calls.some((call) => call.method === "createSession"));
  const state = store.getState();
  assert.equal(state.sessions.length, 1);
  assert.equal(state.activeSessionId, "s_created_1");
  assert.equal(state.routes[state.routes.length - 1].name, "chat");
  store.getState().dispose();
});

test("stopSession keeps the streaming/pending state until the computer confirms", async () => {
  const { store, deps } = await bootstrapped({ hosts: [makeFakeHost()], sessions: [makeFakeSession({ sessionId: "s_1" })] });
  await store.getState().openSession("s_1");
  await store.getState().stopCurrentSession();
  assert.equal(store.getState().stopping, true);
  assert.ok(deps.client.calls.some((call) => call.method === "stopSession"));
  // No local optimistic deletion: the chat window is untouched.
  assert.equal(store.getState().activeSessionId, "s_1");
  store.getState().clearStopping();
  assert.equal(store.getState().stopping, false);
  store.getState().dispose();
});

test("pending centre: pushed approval -> submitted is not success -> settled", async () => {
  const { store, deps } = await bootstrapped({ hosts: [makeFakeHost()], sessions: [makeFakeSession({ sessionId: "s_1" })] });
  deps.client.emitApproval(approvalFrame());
  await flush();
  let card = store.getState().pending.p_1;
  assert.ok(card);
  assert.equal(card.status, "pending");
  assert.equal(card.approval.toolName, "bash");

  await store.getState().respondApproval("p_1", "allowed-once");
  card = store.getState().pending.p_1;
  assert.equal(card.status, "submitted");
  assert.equal(card.outcomeText, undefined);
  assert.match(card.statusDetail, /等待电脑端确认/);
  assert.deepEqual(deps.client.calls.find((call) => call.method === "answerApproval").args, {
    pendingId: "p_1",
    value: "allowed-once",
  });

  deps.client.emitClosed({
    t: "interaction/closed",
    pendingId: "p_1",
    kind: "approval",
    reason: "settled",
    outcome: { value: "allowed-once" },
    outcomeSource: "durable",
    at: 2,
  });
  card = store.getState().pending.p_1;
  assert.equal(card.status, "settled");
  assert.match(card.outcomeText, /允许一次/);
  store.getState().dispose();
});

test("closed-unconfirmed is displayed as unknown result (never allowed/rejected)", async () => {
  const { store, deps } = await bootstrapped({ hosts: [makeFakeHost()], sessions: [makeFakeSession({ sessionId: "s_1" })] });
  deps.client.emitApproval(approvalFrame());
  deps.client.emitClosed({
    t: "interaction/closed",
    pendingId: "p_1",
    kind: "approval",
    reason: "closed-unconfirmed",
    external: true,
    at: 3,
  });
  const card = store.getState().pending.p_1;
  assert.equal(card.status, "closed-unconfirmed");
  assert.equal(card.outcomeText, undefined);
  assert.match(card.statusDetail, /结果未知/);
  store.getState().dispose();
});

test("questions: phase/answer path kept and answers submitted through the client", async () => {
  const { store, deps } = await bootstrapped({ hosts: [makeFakeHost()], sessions: [makeFakeSession({ sessionId: "s_1" })] });
  deps.client.emitQuestion(questionFrame({ phase: "continued", answerPath: "answer" }));
  await flush();
  const card = store.getState().pending.q_1;
  assert.equal(card.question.phase, "continued");
  assert.equal(card.question.answerPath, "answer");

  await store.getState().respondQuestion("q_1", [{ id: "q1", selected: ["单元"] }]);
  assert.equal(store.getState().pending.q_1.status, "submitted");
  const call = deps.client.calls.find((item) => item.method === "answerQuestion");
  assert.deepEqual(call.args, { pendingId: "q_1", answers: [{ id: "q1", selected: ["单元"] }] });
  store.getState().dispose();
});

test("refreshPending merges list revisions and invalidates vanished active cards", async () => {
  const { store, deps } = await bootstrapped({ hosts: [makeFakeHost()], sessions: [makeFakeSession({ sessionId: "s_1" })] });
  deps.client.setPending(
    [
      {
        kind: "approval",
        pendingId: "p_1",
        sessionId: "s_1",
        agentId: "a_1",
        toolName: "bash",
        createdAt: 1,
        answerable: true,
      },
    ],
    2,
  );
  await store.getState().refreshPending();
  assert.ok(store.getState().pending.p_1);
  assert.equal(store.getState().pendingRevision, 2);

  deps.client.setPending([], 3);
  await store.getState().refreshPending();
  assert.equal(store.getState().pending.p_1.status, "invalid");
  assert.equal(store.getState().pendingRevision, 3);
  store.getState().dispose();
});

test("host switch clears chat/pending/subscription transients", async () => {
  const hostA = makeFakeHost({ hostId: "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", hostName: "A" });
  const hostB = makeFakeHost({ hostId: "h_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", hostName: "B", bindingId: "b_bbbb" });
  const { store, deps } = await bootstrapped({ hosts: [hostA, hostB], sessions: [makeFakeSession({ sessionId: "s_1" })] });
  assert.equal(store.getState().currentHostId, hostA.hostId);
  await store.getState().openSession("s_1");
  deps.client.emitApproval(approvalFrame());
  await flush();
  assert.equal(Object.keys(store.getState().pending).length, 1);
  // The fake shares one pending registry across hosts; make the next
  // pending/list empty so the assertion below only proves the store cleared
  // per-host transient state (the real client partitions by host).
  deps.client.setPending([], 99);

  await store.getState().selectHost(hostB.hostId);
  await flush();
  const state = store.getState();
  assert.equal(state.currentHostId, hostB.hostId);
  assert.equal(state.activeSessionId, null);
  assert.equal(state.chat, null);
  assert.deepEqual(state.pending, {});
  assert.equal(typeof state.pendingRevision, "number");
  assert.deepEqual(state.routes[state.routes.length - 1], { name: "sessions" });
  assert.ok(deps.client.calls.some((call) => call.method === "switchHost" && call.args === hostB.hostId));
  store.getState().dispose();
});

test("revocation clears credentials, marks the host and stops reconnecting", async () => {
  const host = makeFakeHost();
  const { store, deps } = await bootstrapped({ hosts: [host], sessions: [makeFakeSession({ sessionId: "s_1" })] });
  deps.client.emitRevoked({
    t: "binding/revoked",
    bindingId: host.bindingId,
    authEpoch: 2,
    reason: "binding-revoked",
    at: 4,
  });
  await flush();
  const state = store.getState();
  assert.equal(state.phase.kind, "revoked");
  assert.equal(state.currentHostId, null);
  const row = state.hosts.find((item) => item.binding.hostId === host.hostId);
  assert.equal(row?.revoked, true);
  assert.equal(await deps.hostStore.getCurrentHostId(), null);
  assert.equal(await deps.hostStore.get(host.hostId), null);
  assert.ok(deps.client.calls.some((call) => call.method === "disconnect" && call.args.stopReconnect === true));
  store.getState().dispose();
});

test("AppState foreground hook forwards to the client and retries", async () => {
  const { store, deps } = await bootstrapped({ hosts: [makeFakeHost()] });
  store.getState().setForeground(false);
  store.getState().setForeground(true);
  const calls = deps.client.calls.filter((call) => call.method === "setForeground");
  assert.deepEqual(calls.map((call) => call.args), [false, true]);
  assert.ok(deps.client.calls.some((call) => call.method === "retryNow"));
  store.getState().dispose();
});

test("runSelfCheck reports real PASS rows and optional send probe", async () => {
  const { store, deps } = await bootstrapped({
    hosts: [makeFakeHost()],
    sessions: [makeFakeSession({ sessionId: "s_1" })],
  });
  await store.getState().runSelfCheck({ includeSend: false });
  const state = store.getState();
  assert.equal(state.selfCheck.running, false);
  assert.equal(state.selfCheck.ok, true);
  const ids = state.selfCheck.results.map((step) => step.id);
  for (const id of ["binding", "connect", "session-list", "open-session", "pending-list"]) {
    assert.ok(ids.includes(id), `missing self-check step ${id}`);
  }
  assert.ok(!ids.includes("send"));
  assert.ok(state.selfCheck.results.every((step) => step.status === "pass"));
  // A temporary session subscription used by the check is closed again.
  assert.ok(deps.client.calls.some((call) => call.method === "closeSession"));

  await store.getState().runSelfCheck({ includeSend: true });
  const withSend = store.getState().selfCheck.results;
  assert.equal(withSend.find((step) => step.id === "send")?.status, "pass");
  assert.ok(deps.client.calls.some((call) => call.method === "sendMessage"));
  store.getState().dispose();
});

test("runSelfCheck marks failures honestly when the client refuses", async () => {
  const deps = createFakeDeps({ hosts: [makeFakeHost()], failConnect: new Error("tls pin mismatch") });
  const store = createAppStore(deps);
  await store.getState().init();
  await flush();
  await store.getState().runSelfCheck();
  const state = store.getState();
  assert.equal(state.selfCheck.ok, false);
  const connectStep = state.selfCheck.results.find((step) => step.id === "connect");
  assert.equal(connectStep?.status, "fail");
  assert.match(connectStep?.detail ?? "", /pin mismatch/);
  store.getState().dispose();
});

test("runSelftestSuite maps bootstrap rows (PASS/FAIL/SKIP) and navigates to settings", async () => {
  const deps = createFakeDeps({ hosts: [makeFakeHost()] });
  deps.runSelfTest = async () => [
    { id: "r1", status: "PASS", detail: "ok" },
    { id: "r2", status: "FAIL", detail: "boom" },
    { id: "r3", status: "SKIP", detail: "missing precondition" },
  ];
  const store = createAppStore(deps);
  await store.getState().init();
  await store.getState().runSelftestSuite({ mode: "basic" });
  const state = store.getState();
  assert.equal(state.selfCheck.running, false);
  assert.equal(state.selfCheck.ok, false);
  assert.deepEqual(
    state.selfCheck.results.map((step) => [step.id, step.status]),
    [
      ["r1", "pass"],
      ["r2", "fail"],
      ["r3", "skip"],
    ],
  );
  assert.equal(state.routes[state.routes.length - 1].name, "settings");
  store.getState().dispose();
});

test("runSelftestSuite without bootstrap self test reports SKIP (never PASS)", async () => {
  const { store } = await bootstrapped({ hosts: [makeFakeHost()] });
  await store.getState().runSelftestSuite();
  const results = store.getState().selfCheck.results;
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "skip");
  store.getState().dispose();
});

test("pairing flow: scan rejects non-selftest schemes, confirms then claims", async () => {
  const host = makeFakeHost({ hostId: "h_0123456789abcdef0123456789abcdef", hostName: "客厅 PC" });
  const { store, deps } = await bootstrapped({ hosts: [], currentHostId: null });

  await store.getState().scanPairingPayload("https://example.com/pair");
  assert.equal(store.getState().pairing.phase, "error");
  assert.match(store.getState().pairing.error.title, /网页链接/);

  await store.getState().scanPairingPayload(pairingUri({ exp: Date.now() + 60_000 }));
  assert.equal(store.getState().pairing.phase, "confirm");
  const draft = store.getState().pairing.draft;
  assert.equal(draft.hostName, "书房 PC");
  assert.equal(draft.identityPinned, true);
  assert.equal(draft.fingerprint, "A".repeat(43));

  await store.getState().confirmPairing();
  await flush();
  const state = store.getState();
  assert.equal(state.pairing.phase, "idle");
  assert.equal(state.currentHostId, host.hostId);
  assert.equal(state.phase.kind, "ready");
  assert.deepEqual(state.routes[state.routes.length - 1], { name: "sessions" });
  assert.equal((await deps.hostStore.list()).length, 1);
  assert.ok(deps.client.calls.some((call) => call.method === "connectHost"));
  store.getState().dispose();
});

test("pairing: expired code and manual fallback validation", async () => {
  const { store } = await bootstrapped({ hosts: [], currentHostId: null });
  await store.getState().scanPairingPayload(pairingUri({ exp: Date.now() - 1000 }));
  assert.equal(store.getState().pairing.phase, "error");
  assert.match(store.getState().pairing.error.title, /过期/);

  await store.getState().manualPairing({ wsUrl: "http://192.168.1.8:3780/mobile/v2", pairCode: "K7Q2-M4XZ" });
  assert.equal(store.getState().pairing.phase, "error");
  assert.match(store.getState().pairing.error.hint, /wss/);

  // The real PairingApi.manualTarget requires a TLS pin + hostId.
  await store.getState().manualPairing({ wsUrl: "wss://192.168.1.8:3780/mobile/v2", pairCode: "k7q2-m4xz" });
  assert.match(store.getState().pairing.error.title, /证书指纹/);

  await store.getState().manualPairing({
    wsUrl: "wss://192.168.1.8:3780/mobile/v2",
    pairCode: "k7q2-m4xz",
    tlsFp: "A".repeat(43),
  });
  assert.match(store.getState().pairing.error.title, /主机 ID/);

  await store.getState().manualPairing({
    wsUrl: "wss://192.168.1.8:3780/mobile/v2",
    pairCode: "k7q2-m4xz",
    hostId: "h_0123456789abcdef0123456789abcdef",
    tlsFp: "A".repeat(43),
  });
  assert.equal(store.getState().pairing.phase, "confirm");
  assert.equal(store.getState().pairing.draft.manual, true);
  // TLS is pinned, but the host key was not supplied so host identity is not pinned.
  assert.equal(store.getState().pairing.draft.identityPinned, false);

  await store.getState().manualPairing({
    wsUrl: "wss://192.168.1.8:3780/mobile/v2",
    pairCode: "k7q2-m4xz",
    hostId: "h_0123456789abcdef0123456789abcdef",
    hostPubKey: "B".repeat(43),
    tlsFp: "A".repeat(43),
  });
  assert.equal(store.getState().pairing.draft.identityPinned, true);
  store.getState().dispose();
});

test("navigation stack push/back/reset", async () => {
  const { store } = await bootstrapped({ hosts: [makeFakeHost()] });
  store.getState().navigate({ name: "settings" });
  assert.equal(store.getState().routes.length, 2);
  store.getState().back();
  assert.equal(store.getState().routes.length, 1);
  store.getState().back();
  assert.equal(store.getState().routes.length, 1);
  store.getState().resetTo({ name: "pending" });
  assert.deepEqual(store.getState().routes, [{ name: "pending" }]);
  store.getState().dispose();
});

test("forgetHost removes credentials and disconnects", async () => {
  const host = makeFakeHost();
  const { store, deps } = await bootstrapped({ hosts: [host] });
  await store.getState().forgetHost(host.hostId);
  const state = store.getState();
  assert.equal(state.currentHostId, null);
  assert.equal(state.hosts.length, 0);
  assert.equal(await deps.hostStore.get(host.hostId), null);
  assert.ok(deps.client.calls.some((call) => call.method === "disconnect"));
  store.getState().dispose();
});