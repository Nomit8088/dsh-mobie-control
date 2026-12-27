/**
 * Live queue fold (protocol §5.13): the follow stream carries no projection
 * frames, so the reducer folds durable `agent/inbox/spliced` events into the
 * snapshot's `inbox` baseline. Without it a queued send never showed up, a
 * steered row kept its "send now" button and a claimed row stayed forever.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createChatReducer } from "../src/chat/index.ts";
import { applyInboxSplice, rawInbox } from "../src/chat/queue.ts";
import { event, snapshot, userMessage } from "../../../tools/reducer-fixtures/build.mjs";

const message = (id, text) => ({ id, role: "user", content: [{ type: "text", text }], source: { kind: "user", rpcId: "r_" + id } });
const splice = (seq, data) => event("agent/inbox/spliced", seq, 1000 + seq, data);
const ids = (reducer) => {
  const queue = reducer.getState().queue;
  return queue?.status === "ready" ? queue.items.map((item) => `${item.target}:${item.id}`) : queue?.status;
};

function open(inbox = { "next-turn": [], "next-step": [] }, cursor = 3) {
  const reducer = createChatReducer("S");
  reducer.applySnapshot(snapshot({
    cursor,
    records: [userMessage(1, 100, "first")],
    projections: { asOfSeq: cursor, values: { inbox } },
  }), "S");
  return reducer;
}

test("a late empty RC1 projection cannot roll back the first live inbox splice", () => {
  const reducer = createChatReducer("S");
  const projections = { asOfSeq: -1, values: { inbox: { "next-turn": [], "next-step": [] } } };
  reducer.applySnapshot(snapshot({ cursor: -1, projections }), "S");
  assert.equal(reducer.getHistoryBeforeSeq(), 0);
  reducer.applyEvent(splice(0, { target: "next-turn", start: 0, inserted: [message("m1", "first")] }));
  assert.deepEqual(ids(reducer), ["next-turn:m1"]);
  reducer.applyProjections({ kind: "sequenced", ...projections });
  assert.deepEqual(ids(reducer), ["next-turn:m1"]);
});

test("a queued send, its steer and its claim each update the queue live", () => {
  const reducer = open();
  const m = message("m1", "追加的消息");
  reducer.applyEvent(splice(4, { target: "next-turn", start: 0, inserted: [m] }));
  assert.deepEqual(ids(reducer), ["next-turn:m1"]);

  // Steer: the host removes the row from next-turn, then appends it to next-step.
  reducer.applyEvent(splice(5, { target: "next-turn", start: 0, removedCount: 1, inserted: [] }));
  reducer.applyEvent(splice(6, { target: "next-step", start: 0, inserted: [m] }));
  assert.deepEqual(ids(reducer), ["next-step:m1"]);

  // Claim at the step boundary empties the queue; the user row comes from user/message.
  reducer.applyEvent(splice(7, { target: "next-step", start: 0, removedCount: 1, inserted: [] }));
  reducer.applyEvent(userMessage(8, 108, "追加的消息"));
  assert.deepEqual(ids(reducer), []);
  assert.equal(reducer.getState().items.some((item) => item.kind === "user" && item.text === "追加的消息"), true);
});

test("snapshot records are never folded twice into the baseline", () => {
  const m = message("m1", "已在基线");
  const reducer = createChatReducer("S");
  reducer.applySnapshot(snapshot({
    cursor: 2,
    records: [userMessage(1, 100, "first"), splice(2, { target: "next-turn", start: 0, inserted: [m] })],
    projections: { asOfSeq: 2, values: { inbox: { "next-turn": [m], "next-step": [] } } },
  }), "S");
  assert.deepEqual(ids(reducer), ["next-turn:m1"]);
});

test("a projection read older than the live fold cannot resurrect a claimed row", () => {
  const m = message("m1", "x");
  const reducer = open({ "next-turn": [m], "next-step": [] });
  reducer.applyEvent(splice(4, { target: "next-turn", start: 0, removedCount: 1, inserted: [] }));
  assert.deepEqual(ids(reducer), []);
  reducer.applyProjections({ kind: "sequenced", asOfSeq: 3, values: { inbox: { "next-turn": [m], "next-step": [] } } });
  assert.deepEqual(ids(reducer), []);
  // A newer read replaces the fold, and live splices at or below its cut are skipped.
  const n = message("m2", "y");
  reducer.applyProjections({ kind: "sequenced", asOfSeq: 6, values: { inbox: { "next-turn": [n], "next-step": [] } } });
  reducer.applyEvent(splice(5, { target: "next-turn", start: 0, inserted: [message("m3", "z")] }));
  reducer.applyEvent(splice(6, { target: "next-turn", start: 0, removedCount: 1, inserted: [] }));
  assert.deepEqual(ids(reducer), ["next-turn:m2"]);
  reducer.applyEvent(splice(7, { target: "next-turn", start: 1, inserted: [message("m4", "w")] }));
  assert.deepEqual(ids(reducer), ["next-turn:m2", "next-turn:m4"]);
});

test("an unappliable splice turns the queue unknown instead of guessing", () => {
  const reducer = open();
  reducer.applyEvent(splice(4, { target: "next-turn", start: 0, removedCount: 1, inserted: [] }));
  assert.equal(ids(reducer), "unknown");
  // Without a baseline later splices stay unknown until an authoritative read.
  reducer.applyEvent(splice(5, { target: "next-turn", start: 0, inserted: [message("m1", "x")] }));
  assert.equal(ids(reducer), "unknown");
  reducer.applyProjections({ kind: "sequenced", asOfSeq: 5, values: { inbox: { "next-turn": [message("m1", "x")], "next-step": [] } } });
  assert.deepEqual(ids(reducer), ["next-turn:m1"]);
});

test("the splice fold mirrors the DSH projection rules", () => {
  const base = rawInbox({ "next-turn": [message("a", "a")], "next-step": [] });
  assert.equal(rawInbox({ "next-turn": [] }), undefined);
  assert.equal(applyInboxSplice(base, { target: "elsewhere", start: 0, inserted: [] }), undefined);
  assert.equal(applyInboxSplice(base, { target: "next-turn", start: 2, inserted: [] }), undefined);
  assert.equal(applyInboxSplice(base, { target: "next-step", start: 0, inserted: [message("a", "dup")] }), undefined);
  assert.deepEqual(applyInboxSplice(base, { target: "next-turn", start: 0, inserted: [message("b", "b")] })?.["next-turn"].map((m) => m.id), ["b", "a"]);
});
