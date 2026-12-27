import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { CAP_SESSION_RESUME } from "@dsh-mobile/protocol";
import { page, snapshot, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
import { connectShared, fixture, ok } from "./platform-business-harness.mjs";
import { readingTarget, resumedEdit } from "../src/store/platform-session-recovery.ts";
import { SessionWindows } from "../src/store/platform-business/session-windows.ts";

const caps = ["session/list", "session/history", "session/subscribe", "session/send"];
const list = (...ids) => ok({ items: ids.map(sessionId => ({ sessionId })) });
const full = (subId, text, hasMore = false) => ok({ subId, snapshot: snapshot({ cursor: 1, records: [userMessage(1, 100, text)], hasMore }) });

async function connect(t, reply, resume = true) {
  const calls = [];
  const result = await connectShared(t, fixture({ shared: true }), { rpc: frame => {
    calls.push(frame);
    if (frame.method === "host/info") return ok({ caps: resume ? [...caps, CAP_SESSION_RESUME] : caps });
    if (frame.method === "session/list" && calls.length === 2) return list("A", "B", "C", "D");
    if (frame.method === "session/unsubscribe") return ok({});
    return reply(frame, calls.length);
  } });
  const diagnostics = [];
  result.account.recordConnectionDiagnostic = entry => diagnostics.push(entry);
  return { ...result, calls, diagnostics };
}

test("an empty RC1 subscription starts before event zero", async t => {
  const replies = [full("old", "old text"), ...["empty", "current"].map(subId => ok({ subId,
    snapshot: snapshot({ cursor: -1, projections: { asOfSeq: -1, values: {} } }),
  }))];
  const { store, calls, transport } = await connect(t, () => replies.shift());
  await store.openHistory("A");
  store.closeSelection();
  const reopening = store.openHistory("A");
  assert.equal(store.getSnapshot().previewChat.items[0].text, "old text");
  await reopening;
  assert.equal(store.getSnapshot().previewChat, undefined);
  assert.deepEqual(store.getSnapshot().history, page([]));
  assert.deepEqual(store.getSnapshot().chat.items, []);
  await store.loadOlderHistory();
  assert.equal(calls.some(row => row.method === "session/history"), false);
  store.closeSelection();
  await store.openHistory("A");
  assert.deepEqual(calls.filter(row => row.method === "session/subscribe").map(row => row.args.resume?.count), [undefined, 1, undefined]);
  assert.equal(store.getSnapshot().chat.cursor, -1);
  assert.equal(store.getSnapshot().chat.lastSeq, -1);
  assert.equal(store.getSnapshot().chat.projectionAsOfSeq, -1);
  for (const seq of [0, 0, 1]) transport.sockets[0].push({ t: "event", sessionId: "A", subId: "current", seq,
    event: userMessage(seq, 100 + seq, `message ${seq}`) });
  await t.waitFor(() => assert.equal(store.getSnapshot().chat.lastSeq, 1));
  const { history, chat } = store.getSnapshot();
  assert.deepEqual(history.records.map(row => row.event.seq), [0, 1]);
  assert.deepEqual(chat.items.map(row => row.text), ["message 0", "message 1"]);
  assert.equal(chat.resyncRequired, 0);
});

test("only a complete empty snapshot can use cursor -1 and event coordinates stay nonnegative", async t => {
  let opening;
  const { store, calls } = await connect(t, () => ok({ subId: "invalid", snapshot: opening }));
  const invalid = [
    { cursor: -2 }, { cursor: -0.5 }, { cursor: -1, hasMore: true },
    { cursor: -1, records: [userMessage(0, 100, "ahead")] },
    { cursor: 0, records: [userMessage(-1, 100, "negative")] },
    { cursor: 0, records: [userMessage(1, 100, "ahead")] },
  ];
  for (const row of invalid) {
    opening = snapshot(row);
    await assert.rejects(store.openHistory("A"), { code: "protocol/bad-frame" });
    assert.equal(store.getSnapshot().history, null);
  }
  assert.equal(calls.filter(row => row.method === "session/unsubscribe").length, invalid.length);
});

test("A → B → A renders text before the round trip, reuses authenticated pages and never enables writes early", async t => {
  const release = Promise.withResolvers();
  const { store, transport, calls, diagnostics } = await connect(t, async ({ method, args }, count) => {
    if (method === "session/history") return ok(page([userMessage(0, 88, "更早")], false));
    if (method === "session/list") return list("B", "A");
    assert.equal(method, "session/subscribe");
    if (!args.resume) return full(`sub-${count}`, args.sessionId, true);
    await release.promise;
    return ok({ subId: "sub-new", resumedDigest: args.resume.digest, snapshot: snapshot({ records: [], cursor: 1, hasMore: true }) });
  });
  await store.openHistory("A");
  const identity = store.getSnapshot().active;
  await store.loadOlderHistory();
  store.closeSelection();
  await store.listSessions();
  await store.openHistory("B");
  const reopening = store.openHistory("A");
  const warm = store.getSnapshot();
  assert.equal(warm.active, identity);
  assert.deepEqual(warm.previewChat.items.map(i => i.text), ["更早", "A"]);
  assert.equal(warm.history, null);
  assert.equal(warm.chat, null);
  assert.equal(warm.following, false);
  await assert.rejects(store.sendMessage("must not send"));
  release.resolve();
  await reopening;
  const current = store.getSnapshot();
  assert.equal(current.previewChat, undefined);
  assert.equal(current.following, true);
  assert.deepEqual(current.chat.items.map(i => i.text), ["更早", "A"]);
  assert.equal(current.chat.hasMore, false);
  assert.equal(calls.filter(row => row.method === "session/history").length, 1);
  assert.equal(calls.filter(row => row.method === "session/send").length, 0);
  assert.equal(transport.sockets.length, 1);
  assert.equal(diagnostics.at(-1).outcome, "resumed");
  assert.equal(diagnostics.at(-1).warm, true);
});

test("a late directory or A subscription cannot block B, release B, or replace it", async t => {
  const first = Promise.withResolvers();
  const refresh = Promise.withResolvers();
  const { store, calls } = await connect(t, ({ method, args }) => method === "session/list" ? refresh.promise :
    args.sessionId === "A" ? first.promise : full("sub-B", "B"));
  const listing = store.listSessions(true);
  const waiting = assert.rejects(store.openHistory("A"));
  await setImmediate();
  store.closeSelection();
  const next = store.openHistory("B");
  await setImmediate();
  assert.equal(store.getSnapshot().chat?.items[0]?.text, "B");
  first.resolve(full("sub-A", "A"));
  refresh.resolve(list("A"));
  await Promise.all([waiting, next, listing]);
  await setImmediate();
  assert.deepEqual(calls.filter(row => row.method === "session/unsubscribe").map(row => row.args.subId), ["sub-A"]);
  assert.equal(store.getSnapshot().sessionId, "B");
  assert.equal(store.getSnapshot().following, true);
});

test("a superseded opening cannot erase the next opening's buffered events", async t => {
  const a = Promise.withResolvers();
  const b = Promise.withResolvers();
  const { store, transport } = await connect(t, ({ args }) => args.sessionId === "A" ? a.promise : b.promise);
  const waiting = assert.rejects(store.openHistory("A"));
  const opening = store.openHistory("B");
  a.resolve(full("sub-A", "old"));
  await waiting;
  transport.sockets[0].push({ t: "event", sessionId: "B", subId: "sub-B", seq: 2, event: userMessage(2, 101, "live") });
  b.resolve(full("sub-B", "new"));
  await opening;
  assert.deepEqual(store.getSnapshot().history.records.map(row => row.event.seq), [1, 2]);
});

test("older hosts receive no resume hint, full snapshots replace cached text and discard stale pages", async t => {
  const { store, calls } = await connect(t, ({ method }, count) => method === "session/history" ? ok(page([userMessage(0, 80, "old")], false)) : full(`sub-${count}`, `text-${count}`, true), false);
  await store.openHistory("A");
  await store.loadOlderHistory();
  store.closeSelection();
  const opening = store.openHistory("A");
  assert.equal(store.getSnapshot().previewChat.items[0]?.text, "old");
  await opening;
  assert.equal(calls.some(row => "resume" in row.args), false);
  assert.equal(store.getSnapshot().chat.items.length, 1);
  assert.equal(store.getSnapshot().chat.hasMore, true);
});

test("bad digest and revocation fence off preview and release the host subscription", async t => {
  const { store, transport, calls } = await connect(t, ({ args }, count) => args.resume
    ? ok({ subId: "forged", resumedDigest: "0".repeat(64), snapshot: snapshot({ cursor: 1, records: [], hasMore: false }) })
    : full(`sub-${count}`, "secret"));
  await store.openHistory("A");
  store.closeSelection();
  await assert.rejects(store.openHistory("A"), { code: "protocol/bad-frame" });
  assert.equal(store.getSnapshot().previewChat, undefined);
  assert.equal(store.getSnapshot().history, null);
  assert.ok(calls.some(row => row.args.subId === "forged"));
  await store.openHistory("A");
  store.closeSelection();
  const rejected = assert.rejects(store.openHistory("A"));
  assert.equal(store.getSnapshot().previewChat.items[0].text, "secret");
  transport.sockets[0].push({ t: "session/access/revoked", sessionId: "A" });
  await rejected;
  assert.equal(store.getSnapshot().previewChat, undefined);
  assert.equal(store.getSnapshot().sessionId, null);
  await assert.rejects(store.openHistory("A"));
});

test("recent windows are bounded, exclude non-text features, and forget stale directory and connection scopes", () => {
  const windows = new SessionWindows();
  for (const id of ["A", "B", "C", "D"]) {
    windows.open(id, page([userMessage(1, 100, id)], true), false);
    windows.remember({ sessionId: id, items: [{ kind: "tool", data: "secret" }, { kind: "user", text: id, attachments: [{}], seq: 1 }], streaming: {}, queue: {} });
  }
  assert.equal(windows.get("A"), undefined);
  assert.equal(windows.get("B").preview.items.length, 1);
  assert.equal(windows.get("B").preview.items[0].attachments, undefined);
  assert.equal(windows.get("B").preview.streaming, undefined);
  assert.equal(windows.get("B").preview.queue, undefined);
  windows.retain(new Set(["D"]));
  assert.equal(windows.get("B"), undefined);
  windows.open("large", page([userMessage(0, 100, "x".repeat(600_000))], false), false);
  assert.equal(windows.get("large"), undefined);
  windows.clear();
  assert.equal(windows.get("D"), undefined);
});

test("reader uses the same offset, anchors on new messages and never restores acknowledged sends", () => {
  const reader = { offset: 555, newest: "a", anchor: "b", draft: { saved: "draft", text: "draft" } };
  assert.deepEqual(readingTarget(reader, [{ key: "a" }, { key: "b" }]), { offset: 555 });
  assert.deepEqual(readingTarget(reader, [{ key: "new" }, { key: "a" }, { key: "b" }]), { index: 2 });
  assert.equal(readingTarget({ ...reader, offset: 0 }, [{ key: "a" }]), undefined);
  assert.equal(resumedEdit(reader, ""), undefined);
  reader.draft.text = "offline";
  assert.deepEqual(resumedEdit(reader, "draft"), { text: "offline", conflict: false });
  assert.deepEqual(resumedEdit(reader, "changed"), { text: "offline", conflict: true });
});
