import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { PendingFreshness } from "../src/pending-freshness.ts";
import { PendingManager } from "../src/pending.ts";

const approval = "approval/request";
const question = "user-questions/request";
const frame = (event, id, agentId = "root", request = { callId: id }) => ({ type: "waterfall", event, eventId: id, agentId, request });

function fixture(t, { replay = [], now } = {}) {
  const listeners = new Map(), reminders = [], pendingFrames = [];
  const freshness = new PendingFreshness({ getPendingRemoteEvents: () => replay }, (name, handler, options) => {
    assert.deepEqual(options, { prepend: true });
    listeners.set(name, handler);
  });
  const manager = new PendingManager({
    owner: {}, userQuestions: {}, sessions: {}, broadcast: item => pendingFrames.push(item), sendTo: () => {}, log: () => {},
    claimFreshRequest: item => freshness.claim(item), onReminder: (record, state, expiresAt) => reminders.push({ record, state, expiresAt }), now,
  });
  t.after(() => { freshness.disconnect(); manager.dispose(); });
  const ready = () => { freshness.beforeOpen(); freshness.onReady(); manager.onOwnerReady({ clientId: "owner", generation: 1 }); };
  const observe = (item, options = {}) => {
    const settled = Promise.withResolvers();
    const { origin = "ordinary", signal } = options;
    const agent = { id: item.agentId, session: { id: item.agentId, header: { id: item.agentId, origin } } };
    listeners.get(item.event)({ ...item.request, agent, signal }, () => settled.promise);
    return settled.resolve;
  };
  return { freshness, manager, reminders, pendingFrames, ready, observe };
}

test("RC1 observes both waterfalls before the host forwards them and always delegates", async () => {
  const handlers = new Map();
  const freshness = new PendingFreshness({ getPendingRemoteEvents: () => [] }, (event, fn, options) => {
    const chain = [() => {
      assert.equal(typeof freshness.claim(frame(event, event)), "function");
      return "forwarded";
    }];
    if (options?.prepend) chain.unshift(fn);
    else chain.push(fn);
    handlers.set(event, chain);
  });
  freshness.beforeOpen();
  freshness.onReady();
  for (const event of [approval, question]) {
    const [first, next] = handlers.get(event);
    const agent = { id: "root", session: { id: "root", header: { id: "root" } } };
    assert.equal(await first({ agent, callId: event }, next), "forwarded");
  }
});

test("owner backlog, duplicate event IDs, listing and socket recovery never raise fresh pending reminders", t => {
  const replay = frame(approval, "replayed");
  const live = frame(question, "new");
  const f = fixture(t, { replay: [{ event: approval, agentId: "root" }] });
  f.ready();
  f.manager.onWaterfall(replay);
  assert.equal(f.manager.list().items.length, 1);
  assert.equal(f.reminders.length, 0);
  f.observe(live);
  f.manager.onWaterfall(live);
  f.manager.onWaterfall(live);
  f.manager.sendSnapshotTo({ id: "mobile" });
  assert.deepEqual(f.reminders.map(item => item.state), ["opened"]);
  const { pendingId } = f.reminders[0].record;
  assert.equal(f.manager.reminderCurrent(pendingId), true);
  f.manager.onCancel(live.eventId);
  assert.equal(f.manager.reminderCurrent(pendingId), false);
  assert.deepEqual(f.reminders.map(item => item.state), ["opened", "closed"]);
  assert.equal(f.reminders[1].record.pendingId, pendingId);
  f.ready();
  f.manager.onWaterfall(live);
  assert.deepEqual(f.reminders.map(item => item.state), ["opened", "closed"]);
});

test("freshness requires an exact active root request in this stream generation", async t => {
  const f = fixture(t);
  const opening = frame(question, "during-open");
  f.freshness.beforeOpen();
  const settle = f.observe(opening);
  settle();
  await Promise.resolve();
  f.freshness.onReady();
  const identical = frame(question, "other", "root", opening.request);
  f.observe(identical);
  f.manager.onWaterfall(opening);
  assert.equal(f.reminders.length, 0);
  f.manager.onWaterfall(identical);
  assert.equal(f.reminders.length, 1);
  const delegated = frame(question, "child", "child-agent");
  f.observe(delegated, { origin: "subagent" });
  f.manager.onWaterfall(delegated);
  const aborted = frame(approval, "aborted");
  const abort = new AbortController();
  f.observe(aborted, { signal: abort.signal });
  abort.abort();
  f.manager.onWaterfall(aborted);
  assert.deepEqual(f.reminders.map(item => item.state), ["opened"]);
});

test("pending notification expiry closes the reminder and keeps the existing pending card authority", async t => {
  const now = Date.now();
  const f = fixture(t, { now: () => now });
  const event = frame(approval, "expiry", "root", { expiresAt: now + 10 });
  f.ready();
  f.observe(event);
  f.manager.onWaterfall(event);
  await setTimeout(25);
  assert.deepEqual(f.reminders.map(item => item.state), ["opened", "closed"]);
  assert.equal(f.manager.list().items.length, 1);
  assert.equal(f.manager.reminderCurrent(f.reminders[0].record.pendingId), false);
});
