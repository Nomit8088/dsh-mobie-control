/**
 * Controlled re-negotiation after a Gateway space policy save: the open connection only negotiates spaces in its
 * handshake, so the store re-dials the same Bot with backoff (at most the configured attempts) until spaces are
 * negotiated and the saved revision is listed, waiting for a running turn to finish first.
 * R3: before every dial it also waits for any other dial to settle and checks again, so a policy already in effect
 * (manual reconnect, revision listed on the open connection, revoked space gone) is never re-dialed.
 * R3 follow-up: a check answer counts only if the same connection is still live and idle when it returns, the dial
 * starts in that same step, and an unreadable list never confirms anything.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { newSpacePolicyDraft } from "../src/store/bot-space-policy.ts";
import { supportsBotSpaces } from "../src/transport/bot-connection.ts";
import { createTaskHarness, waitFor } from "./support/bot-task-harness.mjs";
import { LIB_OBSIDIAN, SPACES_CAPS, SPACES_MARKERS, SPACE_PERSONAL, SPACE_TECH, deferred, newSpacesState, spacesNode } from "./support/bot-spaces-node.mjs";

const DELAYS = [25, 25, 25];

async function open(t, { negotiated = false, state = newSpacesState(), clock } = {}) {
  const h = await createTaskHarness(t, {
    caps: SPACES_CAPS,
    markers: negotiated ? SPACES_MARKERS : {},
    handle: spacesNode(state),
    history: threadId => state.messages[threadId] ?? [],
    storeOptions: { spacesReconnectDelaysMs: DELAYS, ...(clock ? { spacesReconnectSleep: clock.sleep } : {}) },
  });
  const saves = [];
  h.account.listBotSpacePolicies = async () => ({ ok: true, value: { policyRevision: 1, items: [] } });
  h.account.setBotSpacePolicy = async input => {
    saves.push(input);
    return { ok: true, value: { spaceId: input.spaceId, revision: input.expectedRevision + 1, policyRevision: saves.length + 1 } };
  };
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected" && h.store.getSnapshot().active.historyLoaded);
  await h.store.spacePolicies.open({ nodeId: h.nodeId, botId: h.botId });
  return { h, state, saves };
}

const negotiated = h => supportsBotSpaces(h.store.getSnapshot().active?.context);

test("a save on a connection without spaces re-dials once the node offers them", async t => {
  const { h, saves } = await open(t);
  assert.equal(negotiated(h), false);
  const offers = h.observedOffers.length;
  h.setMarkers(SPACES_MARKERS);
  const saved = await h.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  assert.equal(saved.ok, true);
  assert.equal(saves.length, 1);
  assert.equal(await h.store.pendingSpacesReconnect(), "negotiated");
  assert.equal(h.observedOffers.length, offers + 1, "exactly one re-dial");
  assert.equal(negotiated(h), true);
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
});

test("retries with backoff at most three times while the node still does not offer spaces", async t => {
  const { h } = await open(t);
  const offers = h.observedOffers.length;
  const started = Date.now();
  await h.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  assert.equal(await h.store.pendingSpacesReconnect(), "exhausted");
  assert.equal(h.observedOffers.length, offers + 3);
  assert.ok(Date.now() - started >= DELAYS.reduce((a, b) => a + b, 0), "waits between attempts");
  assert.equal(h.store.getSnapshot().active.connectionState, "connected", "plain chat stays connected");
});

test("never interrupts a running turn: the re-dial waits for the terminal", async t => {
  const state = newSpacesState();
  const gate = deferred();
  state.holdTerminal = gate.promise;
  const { h } = await open(t, { state });
  const sending = h.store.sendMessage("长任务");
  await waitFor(() => h.store.getSnapshot().active.streaming !== null);
  const offers = h.observedOffers.length;
  h.setMarkers(SPACES_MARKERS);
  await h.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(h.observedOffers.length, offers, "no re-dial while the turn runs");
  assert.notEqual(h.store.getSnapshot().active.streaming, null);
  gate.resolve();
  assert.equal((await sending).ok, true);
  assert.equal(await h.store.pendingSpacesReconnect(), "negotiated");
  assert.equal(h.observedOffers.length, offers + 1);
  assert.ok(h.store.getSnapshot().active.messages.some(m => m.role === "assistant" && m.text === "好的"), "turn completed normally");
});

test("an already negotiated connection re-dials only when the saved revision is not listed yet", async t => {
  const state = newSpacesState();
  const { h } = await open(t, { negotiated: true, state });
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
  let offers = h.observedOffers.length;
  // Revision 1 is already listed: nothing to do.
  await h.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  assert.equal(await h.store.pendingSpacesReconnect(), "skipped");
  assert.equal(h.observedOffers.length, offers);

  // Revision 2 is listed only on a new connection (the node applies the re-signed policy at handshake).
  const [oldSocket] = [...h.activeSockets];
  const node = spacesNode(state);
  h.setHandler((frame, ok, err, ws) => {
    if (frame.method === "bot/space/list" && ws !== oldSocket) state.items.find(item => item.spaceId === SPACE_PERSONAL).revision = 2;
    return node(frame, ok, err, ws);
  });
  offers = h.observedOffers.length;
  await h.store.spacePolicies.save({ ...newSpacePolicyDraft("personal", SPACE_PERSONAL), expectedRevision: 1 });
  assert.equal(await h.store.pendingSpacesReconnect(), "negotiated");
  assert.equal(h.observedOffers.length, offers + 1);
});

test("closing the Bot or logging out cancels the pending re-dial", async t => {
  const { h } = await open(t);
  await h.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  const offers = h.observedOffers.length;
  h.store.closeBot();
  assert.equal(await h.store.pendingSpacesReconnect(), "cancelled");
  assert.equal(h.observedOffers.length, offers);

  const { h: h2 } = await open(t);
  const offers2 = h2.observedOffers.length;
  await h2.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  h2.store.invalidate();
  assert.equal(await h2.store.pendingSpacesReconnect(), "cancelled");
  assert.equal(h2.observedOffers.length, offers2);
});

/**
 * Controlled backoff clock: each wait of the re-dial flow parks here until the test releases it, so the order of
 * "timer fires", "manual dial", "policy reaches the node" and "RPC in flight" is fixed by the test, not by load.
 */
function manualClock() {
  const waits = [];
  let auto = false;
  return {
    sleep: () => auto ? Promise.resolve() : new Promise(resolve => { waits.push(resolve); }),
    parked: () => waits.length,
    async fire() {
      await waitFor(() => waits.length > 0);
      waits.shift()();
    },
    /** Release this and every later wait immediately (so an unfixed flow runs to its end instead of hanging). */
    drain() {
      auto = true;
      while (waits.length) waits.shift()();
    },
  };
}

function countConnects(h) {
  const calls = { n: 0 };
  const connect = h.account.connectBot;
  h.account.connectBot = async input => { calls.n++; return connect(input); };
  return calls;
}

test("R3: a manual reconnect that already negotiated spaces leaves the pending re-dial nothing to do", async t => {
  const clock = manualClock();
  const { h } = await open(t, { clock });
  const offers = h.observedOffers.length;
  h.setMarkers(SPACES_MARKERS);
  await h.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  await waitFor(() => clock.parked() === 1);
  // The user taps 重连 (or any other path re-dials) before the backoff timer fires.
  await h.store.reconnectActive();
  assert.equal(negotiated(h), true);
  assert.equal(h.observedOffers.length, offers + 1);
  await clock.fire();
  clock.drain();
  assert.equal(await h.store.pendingSpacesReconnect(), "skipped", "policy already in effect: no second dial");
  assert.equal(h.observedOffers.length, offers + 1, "exactly one dial in total");
  assert.equal(h.store.getSnapshot().active.connectionState, "connected");
});

test("R3: a dial still in progress when the timer fires is awaited, not torn down", async t => {
  const clock = manualClock();
  const { h } = await open(t, { clock });
  const held = deferred();
  const connect = h.account.connectBot;
  let first = true;
  h.account.connectBot = async input => {
    if (first) { first = false; await held.promise; }
    return connect(input);
  };
  const connects = countConnects(h);
  h.setMarkers(SPACES_MARKERS);
  await h.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  await waitFor(() => clock.parked() === 1);
  const manual = h.store.reconnectActive();
  await waitFor(() => connects.n === 1 && h.store.getSnapshot().active.connectionState === "reconnecting");
  await clock.fire();
  clock.drain();
  held.resolve();
  await manual;
  assert.equal(await h.store.pendingSpacesReconnect(), "skipped");
  assert.equal(connects.n, 1, "the backoff flow did not start a second dial over the manual one");
  assert.equal(negotiated(h), true);
  assert.equal(h.store.getSnapshot().active.connectionState, "connected");
});

test("R3: a revocation save is satisfied once the node stops listing the space; no re-dial", async t => {
  const clock = manualClock();
  const state = newSpacesState();
  const { h } = await open(t, { negotiated: true, state, clock });
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
  const offers = h.observedOffers.length;
  await h.store.spacePolicies.save({ ...newSpacePolicyDraft("personal", SPACE_PERSONAL), expectedRevision: 1, enabled: false });
  await waitFor(() => clock.parked() === 1);
  // The node applies the re-signed policy on the open connection (no handshake needed for a revocation).
  state.items = state.items.filter(item => item.spaceId !== SPACE_PERSONAL);
  await clock.fire();
  clock.drain();
  assert.equal(await h.store.pendingSpacesReconnect(), "skipped");
  assert.equal(h.observedOffers.length, offers, "no dial for a revocation the node already applied");
});

test("R3: a re-dial no longer needed does not cancel a knowledge sync in flight", async t => {
  const clock = manualClock();
  const state = newSpacesState();
  const { h } = await open(t, { negotiated: true, state, clock });
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
  assert.equal((await h.store.knowledge.list(SPACE_TECH)).ok, true);
  const offers = h.observedOffers.length;
  const release = deferred();
  state.hold = { method: "bot/knowledge/sync", release: release.promise };
  const syncing = h.store.knowledge.sync(SPACE_TECH, LIB_OBSIDIAN);
  await waitFor(() => state.hold === null, 4_000);
  await h.store.spacePolicies.save({ ...newSpacePolicyDraft("personal", SPACE_PERSONAL), expectedRevision: 1 });
  await waitFor(() => clock.parked() === 1);
  // The node receives the re-signed revision 2 and lists it on the open connection.
  state.items.find(item => item.spaceId === SPACE_PERSONAL).revision = 2;
  await clock.fire();
  clock.drain();
  assert.equal(await h.store.pendingSpacesReconnect(), "skipped");
  release.resolve();
  const synced = await syncing;
  assert.equal(synced.ok, true, JSON.stringify(synced));
  assert.equal(synced.value.status, "updated");
  assert.equal(h.observedOffers.length, offers);
});

test("R3: logout while the flow waits for another dial to settle cancels it without dialing", async t => {
  const clock = manualClock();
  const { h } = await open(t, { clock });
  const held = deferred();
  const connect = h.account.connectBot;
  let first = true;
  h.account.connectBot = async input => {
    if (first) { first = false; await held.promise; }
    return connect(input);
  };
  const connects = countConnects(h);
  h.setMarkers(SPACES_MARKERS);
  await h.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  await waitFor(() => clock.parked() === 1);
  const manual = h.store.reconnectActive();
  await waitFor(() => connects.n === 1);
  await clock.fire();
  clock.drain();
  h.store.invalidate();
  held.resolve();
  await manual;
  assert.equal(await h.store.pendingSpacesReconnect(), "cancelled");
  assert.equal(connects.n, 1);
  assert.equal(h.store.getSnapshot().active, null);
});

test("R3: a revocation the node has not applied yet is not taken as in effect; backoff still runs to its limit", async t => {
  const state = newSpacesState();
  const { h } = await open(t, { negotiated: true, state });
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
  const offers = h.observedOffers.length;
  await h.store.spacePolicies.save({ ...newSpacePolicyDraft("personal", SPACE_PERSONAL), expectedRevision: 1, enabled: false });
  assert.equal(await h.store.pendingSpacesReconnect(), "exhausted");
  assert.equal(h.observedOffers.length, offers + 3);
  assert.equal(h.store.getSnapshot().active.connectionState, "connected");
});

test("R3: a registration change while the re-dial is parked cancels it", async t => {
  const clock = manualClock();
  const { h } = await open(t, { clock });
  h.setMarkers(SPACES_MARKERS);
  await h.store.spacePolicies.save(newSpacePolicyDraft("personal", SPACE_PERSONAL));
  await waitFor(() => clock.parked() === 1);
  const registration = h.store.registrationId();
  h.store.confirmRegistration({ registrationId: registration, epoch: 999 });
  await clock.fire();
  clock.drain();
  assert.equal(await h.store.pendingSpacesReconnect(), "cancelled");
});

/**
 * Hold the App's next `bot/space/list` reply on the current connection: the node answers normally, the App sees the
 * answer only when the test releases it. Install after the flow parked, so the immediate first look is not held.
 */
function holdNextList(h) {
  const conn = h.store["connection"];
  const rpc = conn.rpc;
  const held = { entered: deferred(), release: deferred() };
  let armed = true;
  conn.rpc = (method, args) => {
    if (method !== "bot/space/list" || !armed) return rpc.call(conn, method, args);
    armed = false;
    held.entered.resolve();
    return rpc.call(conn, method, args).then(async value => { await held.release.promise; return value; });
  };
  return held;
}

/** Event-loop barrier (no timer): every promise continuation queued so far has run when it resolves. */
const drainMicrotasks = () => new Promise(resolve => setImmediate(resolve));

test("R3 follow-up: a turn that starts while the re-check is in flight is not interrupted; the needed dial runs after its terminal", async t => {
  const clock = manualClock();
  const state = newSpacesState();
  const { h } = await open(t, { negotiated: true, state, clock });
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
  const connects = countConnects(h);
  // Revision 2 appears only on a new connection, so a dial is genuinely needed.
  const [oldSocket] = [...h.activeSockets];
  const node = spacesNode(state);
  h.setHandler((frame, ok, err, ws) => {
    if (frame.method === "bot/space/list" && ws !== oldSocket) state.items.find(item => item.spaceId === SPACE_PERSONAL).revision = 2;
    return node(frame, ok, err, ws);
  });
  await h.store.spacePolicies.save({ ...newSpacePolicyDraft("personal", SPACE_PERSONAL), expectedRevision: 1 });
  await waitFor(() => clock.parked() === 1);
  const list = holdNextList(h);
  await clock.fire();
  await list.entered.promise;
  const gate = deferred();
  state.holdTerminal = gate.promise;
  const sending = h.store.sendMessage("长任务");
  await waitFor(() => h.store.getSnapshot().active.streaming !== null);
  // The stale "pending" answer arrives while the turn runs.
  list.release.resolve();
  await drainMicrotasks();
  assert.equal(connects.n, 0, "no dial while the turn runs");
  let dialsAtTerminal = null;
  const stop = h.store.subscribe(() => {
    if (dialsAtTerminal === null && h.store.getSnapshot().active?.streaming === null) dialsAtTerminal = connects.n;
  });
  gate.resolve();
  clock.drain();
  assert.equal((await sending).ok, true);
  assert.equal(await h.store.pendingSpacesReconnect(), "negotiated", "the needed re-dial still happens");
  stop();
  assert.equal(dialsAtTerminal, 0, "the dial came after the terminal");
  assert.equal(connects.n, 1, "exactly one dial");
  assert.ok(h.store.getSnapshot().active.messages.some(m => m.role === "assistant" && m.text === "好的"), "turn completed normally");
  assert.equal(h.store.getSnapshot().active.connectionState, "connected");
});

test("R3 follow-up: a manual dial that starts while the re-check is in flight is not doubled; the answer is re-judged on the new connection", async t => {
  const clock = manualClock();
  const state = newSpacesState();
  const { h } = await open(t, { negotiated: true, state, clock });
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
  await h.store.spacePolicies.save({ ...newSpacePolicyDraft("personal", SPACE_PERSONAL), expectedRevision: 1 });
  await waitFor(() => clock.parked() === 1);
  const list = holdNextList(h);
  await clock.fire();
  await list.entered.promise;
  const held = deferred();
  const connect = h.account.connectBot;
  let first = true;
  h.account.connectBot = async input => {
    if (first) { first = false; await held.promise; }
    return connect(input);
  };
  const connects = countConnects(h);
  const manual = h.store.reconnectActive();
  await waitFor(() => connects.n >= 1);
  await drainMicrotasks();
  assert.equal(connects.n, 1, "the replaced connection's in-flight check does not start a dial");
  assert.equal(h.store.getSnapshot().active.connectionState, "reconnecting", "the manual dial is still the one in progress");
  // The old connection's "pending" answer (revision 1) arrives after it was replaced.
  list.release.resolve();
  await drainMicrotasks();
  assert.equal(connects.n, 1, "no second dial over the manual one");
  // The node has the new revision by the time the manual dial completes.
  state.items.find(item => item.spaceId === SPACE_PERSONAL).revision = 2;
  held.resolve();
  clock.drain();
  await manual;
  assert.equal(await h.store.pendingSpacesReconnect(), "skipped", "judged on the new connection: already in effect");
  assert.equal(connects.n, 1);
  assert.equal(negotiated(h), true);
  assert.equal(h.store.getSnapshot().active.connectionState, "connected");
});

function replyList(h, state, replies) {
  const node = spacesNode(state);
  const seen = [];
  h.setHandler((frame, ok, err, ws) => {
    if (frame.method !== "bot/space/list") return node(frame, ok, err, ws);
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    seen.push(reply);
    if (reply === "valid") return node(frame, ok, err, ws);
    if (reply === "error") { err("transport/internal", "node error"); return true; }
    ok(reply);
    return true;
  });
  return seen;
}

test("R3 follow-up: an unreadable list never confirms a revocation; bounded re-checks, no dial, outcome unverified", async t => {
  const clock = manualClock();
  const state = newSpacesState();
  const { h } = await open(t, { negotiated: true, state, clock });
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
  const offers = h.observedOffers.length;
  state.items = state.items.filter(item => item.spaceId !== SPACE_PERSONAL);
  const seen = replyList(h, state, [{ items: "bad" }]);
  clock.drain();
  const outcome = await h.store.reconnectForSpaces(h.nodeId, h.botId, { spaceId: SPACE_PERSONAL, revision: 2, enabled: false });
  assert.equal(outcome, "unverified");
  assert.equal(seen.length, 1 + DELAYS.length, "one immediate look and one per delay, then stop");
  assert.equal(h.observedOffers.length, offers, "an unreadable answer is no reason to dial");
  // A node error on the same connection is not a confirmation either.
  replyList(h, state, ["error"]);
  assert.equal(await h.store.reconnectForSpaces(h.nodeId, h.botId, { spaceId: SPACE_PERSONAL, revision: 2, enabled: false }), "unverified");
  assert.equal(h.observedOffers.length, offers);
  assert.equal(h.store.getSnapshot().active.connectionState, "connected");
});

test("R3 follow-up: a valid empty list confirms a revocation; an unreadable answer first does not block the next valid one", async t => {
  const clock = manualClock();
  const state = newSpacesState();
  const { h } = await open(t, { negotiated: true, state, clock });
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
  const offers = h.observedOffers.length;
  state.items = [];
  replyList(h, state, ["valid"]);
  assert.equal(await h.store.reconnectForSpaces(h.nodeId, h.botId, { spaceId: SPACE_PERSONAL, revision: 2, enabled: false }), "skipped");
  const seen = replyList(h, state, [{ items: "bad" }, "valid"]);
  const flow = h.store.reconnectForSpaces(h.nodeId, h.botId, { spaceId: SPACE_PERSONAL, revision: 2, enabled: false });
  let early = null;
  void flow.then(outcome => { early = outcome; });
  await waitFor(() => clock.parked() === 1 || early !== null);
  assert.equal(early, null, "an unreadable first answer does not end the flow");
  await clock.fire();
  assert.equal(await flow, "skipped");
  assert.deepEqual(seen.map(reply => reply === "valid" ? "valid" : "invalid"), ["invalid", "valid"]);
  // An enabled save is not confirmed by a valid list that lacks the space: a dial is still needed.
  replyList(h, state, ["valid"]);
  clock.drain();
  assert.equal(await h.store.reconnectForSpaces(h.nodeId, h.botId, { spaceId: SPACE_PERSONAL, revision: 2, enabled: true }), "exhausted");
  assert.equal(h.observedOffers.length, offers + DELAYS.length);
});
