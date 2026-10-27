/**
 * Chat → home navigation invariants (需求2: 会话过程中无法返回首页).
 *
 * `node --test apps/mobile/test/store.navigation.test.mjs`
 *
 * These tests pin the *user-visible* invariant, not just "routes.length changed":
 * after a back press from the chat page the app must be on the **home surface**
 * (the control screen: `hosts` / `sessions`), the session subscription must be
 * released, and the home surface must be **operable** (no leftover `sending` /
 * `creatingSession` / `stopping` guard that makes the composer refuse input).
 *
 * The Android hardware-back semantics under test are taken verbatim from
 * `src/screens/AppNavigator.tsx` (the `hardwareBackPress` listener), and the
 * top-bar back affordance from `src/screens/ChatScreen.tsx` `handleBack()`.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";
import { createChatReducer } from "../src/chat/reducer.ts";
import { sendNewThreadCommand } from "../src/ui/codex/control-actions.ts";

const flush = (turns = 6) => new Promise((resolve) => setTimeout(resolve, turns));

async function bootstrapped(options = {}) {
  const deps = createFakeDeps({
    hosts: [makeFakeHost()],
    sessions: [makeFakeSession({ sessionId: "s_1" }), makeFakeSession({ sessionId: "s_2" })],
    ...options,
  });
  // The real chat reducer: "生成中" must mean a live streaming row, not a stub
  // the fake happens to model differently (protocol §5.3/§6.4).
  deps.createChatReducer = (sessionId) => createChatReducer(sessionId);
  const store = createAppStore(deps);
  await store.getState().init();
  await flush();
  return { deps, store };
}

/** Routes rendered by the control surface (`AppNavigator` cases "hosts"/"sessions"). */
const HOME_ROUTES = new Set(["hosts", "sessions"]);
const routeNames = (store) => store.getState().routes.map((route) => route.name);
const topRoute = (store) => store.getState().routes.at(-1)?.name;

/** The top bar chevron: `ChatScreen.handleBack()` → `store.leaveChat()`. */
function pressTopBarBack(store) {
  store.getState().leaveChat();
}

/**
 * Android hardware back, exactly as `AppNavigator.tsx` implements it:
 * chat on top → `leaveChat()`; otherwise pop if there is something to pop;
 * the key is only consumed when the routes actually changed.
 */
function pressHardwareBack(store) {
  const before = store.getState().routes;
  const top = before[before.length - 1];
  if (top?.name === "chat") {
    store.getState().leaveChat();
  } else if (before.length > 1) {
    store.getState().back();
  }
  return store.getState().routes !== before;
}

/** Everything the home surface reads to decide whether it accepts input. */
function homeOperable(store) {
  const state = store.getState();
  const online = state.phase.kind === "ready";
  return {
    online,
    sending: state.sending,
    creatingSession: state.creatingSession,
    // `CodexControlScreen.tsx:810`: disabled={!online || creatingSession || sending}
    composerDisabled: !online || state.creatingSession || state.sending,
    // `ui/codex/control-actions.ts:32`: returns "busy" and does nothing.
    startThreadWouldBeBusy: state.creatingSession || state.sending,
  };
}

/** A client method whose settlement the test controls. */
function hold(deps, method) {
  let release;
  const opened = new Promise((resolve) => { release = resolve; });
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const original = deps.client[method].bind(deps.client);
  deps.client[method] = async (...args) => {
    markStarted();
    await opened;
    return original(...args);
  };
  return { release: () => release(), started };
}

/**
 * Push a live streaming attempt so the screen really is "生成中"
 * (`ChatScreen` renders `<Badge label="生成中…">` from `chat.streaming`).
 * Frames follow protocol §6.4: `start` then numbered `chunk`s with increasing
 * `revision`.
 */
function startStreaming(deps, store) {
  const subId = store.getState().chatSubId ?? "sub";
  const sessionId = store.getState().activeSessionId ?? "s_1";
  deps.client.emitAssistantFrame({
    t: "assistant",
    subId,
    sessionId,
    frame: { type: "start", attemptId: "a1", revision: 1, startedAfterSeq: 0, turn: 1, step: 1 },
  });
  deps.client.emitAssistantFrame({
    t: "assistant",
    subId,
    sessionId,
    frame: { type: "chunk", attemptId: "a1", revision: 2, index: 0, time: 1_760_000_000_000, chunk: { text: "正在执行长任务…" } },
  });
}

function assertReachedHome(store, label) {
  assert.ok(HOME_ROUTES.has(topRoute(store)), `${label}: top route must be the home surface, got ${routeNames(store).join(">")}`);
  assert.equal(store.getState().activeSessionId, null, `${label}: the session subscription must be released`);
  const home = homeOperable(store);
  assert.equal(home.composerDisabled, false, `${label}: the home composer must accept input`);
  assert.equal(home.startThreadWouldBeBusy, false, `${label}: the home surface must not answer "busy"`);
}

// ---------------------------------------------------------------------------
// 1. The reported case: leave while the agent is generating.
// ---------------------------------------------------------------------------

test("back from chat while the agent is generating reaches an operable home surface", async () => {
  const { store, deps } = await bootstrapped();
  await store.getState().openSession("s_1", "长任务");
  startStreaming(deps, store);
  assert.equal(store.getState().chat?.streaming !== undefined, true, "precondition: the turn is streaming");

  pressTopBarBack(store);
  assertReachedHome(store, "top-bar back while generating");
  store.getState().dispose();
});

test("hardware back from chat while generating reaches an operable home surface", async () => {
  const { store, deps } = await bootstrapped();
  await store.getState().openSession("s_1", "长任务");
  startStreaming(deps, store);

  assert.equal(pressHardwareBack(store), true, "the key is ours to consume on chat");
  assertReachedHome(store, "hardware back while generating");
  store.getState().dispose();
});

// ---------------------------------------------------------------------------
// 2. Leave while a send is still in flight: the home surface must not inherit
//    the chat's `sending` guard (the composer would be disabled / "busy").
// ---------------------------------------------------------------------------

test("leaving chat mid-send does not leave the home surface blocked by `sending`", async () => {
  const { store, deps } = await bootstrapped();
  await store.getState().openSession("s_1", "会话一");
  const held = hold(deps, "sendMessage");
  const pending = store.getState().sendChatMessage("你好", "queue");
  await held.started;
  assert.equal(store.getState().sending, true, "precondition: the send is in flight");

  pressTopBarBack(store);
  assertReachedHome(store, "leave mid-send");

  // The in-flight send settling after the user is already home must not
  // re-disable the home composer.
  held.release();
  await pending;
  await flush();
  assertReachedHome(store, "mid-send leave, after the send settled");
  store.getState().dispose();
});

test("a chat send that fails after the user went home does not block the home surface", async () => {
  const { store, deps } = await bootstrapped();
  await store.getState().openSession("s_1", "会话一");
  const held = hold(deps, "sendMessage");
  const pending = store.getState().sendChatMessage("你好", "queue");
  await held.started;
  pressTopBarBack(store);
  deps.client.setFailSend(new Error("ECONNRESET"));
  held.release();
  assert.equal(await pending, false);
  await flush();

  assertReachedHome(store, "late send failure");
  // The stale failure must not be retryable against a session nobody is in.
  await store.getState().retryLastSend();
  assertReachedHome(store, "late send failure, after a retry attempt");
  store.getState().dispose();
});

// ---------------------------------------------------------------------------
// 3. A back press must never be consumed without producing an effect.
// ---------------------------------------------------------------------------

test("hardware back is never consumed on the home surface with no effect", async () => {
  const { store } = await bootstrapped();
  // Root route: the key belongs to the system (background the app).
  assert.equal(pressHardwareBack(store), false, "at the root the key must not be swallowed");
  assert.deepEqual(routeNames(store), ["hosts"]);
  store.getState().dispose();
});

test("every back press in the chat section changes the route, so the key is never swallowed silently", async () => {
  const { store, deps } = await bootstrapped();
  for (const [label, open, pressesToHome] of [
    ["from home", async () => { await store.getState().openSession("s_1"); }, 1],
    ["while generating", async () => { await store.getState().openSession("s_1"); startStreaming(deps, store); }, 1],
    ["with a pending approval", async () => {
      await store.getState().openSession("s_1");
      deps.client.emitApproval({
        t: "approval/request", pendingId: "p_1", sessionId: "s_1", agentId: "a_1",
        toolName: "bash", callId: "c_1", createdAt: 1_760_000_000_000, answerable: true,
      });
    }, 1],
    ["stop requested", async () => {
      await store.getState().openSession("s_1");
      void store.getState().stopCurrentSession();
    }, 1],
    // A route the chat itself opened pops back INTO the chat first, then home.
    ["chat child route (deliverable preview)", async () => {
      await store.getState().openSession("s_1");
      store.getState().navigate({ name: "file_preview", sessionId: "s_1", seq: 1, index: 0 });
    }, 2],
  ]) {
    const stackDepthBefore = store.getState().routes.length;
    await open();
    const onChat = routeNames(store);
    assert.equal(onChat.includes("chat"), true, `${label}: precondition — chat is on the stack`);
    for (let press = 1; press <= pressesToHome; press += 1) {
      const routesBefore = routeNames(store);
      assert.equal(pressHardwareBack(store), true, `${label}: press ${String(press)} must be consumed (it does something)`);
      assert.notDeepEqual(routeNames(store), routesBefore, `${label}: press ${String(press)} must change the route`);
    }
    assertReachedHome(store, label);
    assert.ok(stackDepthBefore <= store.getState().routes.length, `${label}: the stack must not grow`);
  }
  store.getState().dispose();
});

// ---------------------------------------------------------------------------
// 4. Stale / duplicated stacks still land on home in ONE press.
// ---------------------------------------------------------------------------

test("a stale single-route chat stack is recoverable to the home surface", async () => {
  const { store } = await bootstrapped();
  await store.getState().openSession("s_1");
  store.getState().resetTo({ name: "chat", sessionId: "s_1" });
  pressTopBarBack(store);
  assertReachedHome(store, "stale [chat]");
  store.getState().dispose();
});

// ---------------------------------------------------------------------------
// 5. Leaving the chat section from a chat child route (deliverable preview).
//
// `ChatScreen` lets the user open the deliverable preview while a session is
// open (`ChatScreen.tsx` `onOpenDeliverable` → `navigate({ name: "file_preview" })`),
// so the stack becomes [hosts, chat, file_preview]. `leaveChat()` used to bail
// out unless `chat` was *on top*, so the back affordance and ChatScreen's
// released-session effect became silent no-ops in exactly that state.
// ---------------------------------------------------------------------------

test("leaving the chat section works while a chat child route is on top", async () => {
  const { store } = await bootstrapped();
  await store.getState().openSession("s_1", "会话一");
  store.getState().navigate({ name: "file_preview", sessionId: "s_1", seq: 1, index: 0 });
  assert.deepEqual(routeNames(store), ["hosts", "chat", "file_preview"]);

  pressTopBarBack(store);
  assert.deepEqual(routeNames(store), ["hosts"], "one press must leave the whole chat section");
  assertReachedHome(store, "chat child route on top");
  store.getState().dispose();
});

test("a released session cannot strand the user on a chat child route", async () => {
  const { store, deps } = await bootstrapped();
  await store.getState().openSession("s_1");
  store.getState().navigate({ name: "file_preview", sessionId: "s_1", seq: 1, index: 0 });
  // Revocation/forget-host releases the session without touching the stack
  // (clearTransientForHostSwitch only nulls activeSessionId). ChatScreen reacts
  // with leaveChat(); that has to get the user out of the chat section.
  deps.client.emitRevoked({ t: "binding/revoked", reason: "test" });
  await flush();
  assert.equal(store.getState().activeSessionId, null);

  pressTopBarBack(store);
  // Revocation legitimately makes the *home surface* inoperable (it shows the
  // re-pair card), so this case only asserts that the user is out of the dead
  // chat section and on the control surface.
  assert.equal(topRoute(store), "hosts", `got ${routeNames(store).join(">")}`);
  store.getState().dispose();
});

// ---------------------------------------------------------------------------
// 6. Coming from the pending centre: home is two presses away (chat → centre →
//    home), and that is the intended contract — the pending centre is a real
//    surface with its own back button, not a modal to skip past.
// ---------------------------------------------------------------------------

test("back from a pending-centre session returns to the pending centre, then home", async () => {
  const { store, deps } = await bootstrapped();
  deps.client.emitApproval({
    t: "approval/request", pendingId: "p_1", sessionId: "s_1", agentId: "a_1",
    toolName: "bash", callId: "c_1", createdAt: 1_760_000_000_000, answerable: true,
  });
  store.getState().navigate({ name: "pending" });
  await store.getState().openPendingSession("p_1");
  assert.deepEqual(routeNames(store), ["hosts", "pending", "chat"]);

  assert.equal(pressHardwareBack(store), true);
  assert.deepEqual(routeNames(store), ["hosts", "pending"], "one press returns to the surface chat was opened from");
  assert.equal(store.getState().activeSessionId, null, "leaving chat still releases the subscription");

  assert.equal(pressHardwareBack(store), true);
  assertReachedHome(store, "second press from the pending centre");
  store.getState().dispose();
});

// ---------------------------------------------------------------------------
// 7. Store-side precondition for the residual UI trap (reported to the Lead).
//
// `ChatScreen` polls `refreshSessionSettings` every 5s while a session is open
// (`ChatScreen.tsx` metrics/settings effect), and `refreshSessionSettings` sets
// `controlsLoading: true` for the whole RPC (`store.ts`). The composer accessory
// (`DshSessionConfig`) turns that flag into `busy`, and both selection sheets
// refuse to close while busy (`DshControls.tsx` `onClose={() => { if (!busy) onClose(); }}`,
// `NativeSelectSheet.tsx` the same). Because those sheets are RN `Modal`s, the
// hardware back key is delivered to the modal only — so while the flag is set,
// back/scrim/X all do nothing. This test pins that the flag really does flap
// while the user is inside a session, which is what makes the trap reachable.
// ---------------------------------------------------------------------------

test("the settings poll the chat screen runs keeps `controlsLoading` set while reading", async () => {
  const { store, deps } = await bootstrapped();
  await store.getState().openSession("s_1", "长任务");
  // Let the subscribe-time settings read settle first: `refreshSessionSettings`
  // coalesces, and a second call while one is in flight returns immediately.
  await flush();
  const held = hold(deps, "sessionSettings");
  const refresh = store.getState().refreshSessionSettings();
  await held.started;
  assert.equal(store.getState().controlsLoading, true, "the sheet gate is closed while a settings read is in flight");

  // Leaving the chat must still work while that read is running: navigation
  // itself is never blocked by a control flag.
  pressTopBarBack(store);
  assert.equal(topRoute(store), "hosts");
  assert.equal(store.getState().activeSessionId, null);

  held.release();
  await refresh;
  await flush();
  assert.equal(store.getState().controlsLoading, false, "the flag settles; it must not stay stuck after the session is closed");
  store.getState().dispose();
});

test("leaving a session never leaves a control guard stuck on the home surface", async () => {
  const { store, deps } = await bootstrapped();
  await store.getState().openSession("s_1", "长任务");
  const held = hold(deps, "updateSessionSettings");
  const saving = store.getState().updateSessionSettings({ permission: "ask" });
  await held.started;
  assert.equal(store.getState().controlsSaving, true, "precondition: a settings write is in flight");

  pressTopBarBack(store);
  held.release();
  await saving;
  await flush();

  const state = store.getState();
  assert.equal(topRoute(store), "hosts");
  assert.equal(state.controlsSaving, false, "`controlsSaving` must not survive the session it belonged to");
  assert.equal(state.sending, false);
  assert.equal(state.creatingSession, false);
  store.getState().dispose();
});

// ---------------------------------------------------------------------------
// 8. The home surface really accepts a new thread right after leaving.
// ---------------------------------------------------------------------------

test("the home surface accepts a new thread immediately after leaving a generating chat", async () => {
  const { store, deps } = await bootstrapped();
  await store.getState().openSession("s_1", "长任务");
  startStreaming(deps, store);
  pressTopBarBack(store);

  const result = await sendNewThreadCommand("新指令", {
    getState: () => ({ ...store.getState(), routeName: topRoute(store) ?? "hosts" }),
    createSession: () => store.getState().createSession(),
    sendChatMessage: (message, mode, attachments) => store.getState().sendChatMessage(message, mode, attachments),
  });
  assert.equal(result, "sent", `the home composer must be usable, got "${result}"`);
  store.getState().dispose();
});
