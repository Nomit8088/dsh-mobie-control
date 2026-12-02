import assert from "node:assert/strict";
import test from "node:test";

import { snapshot, turnEnd, turnStart } from "../../../tools/reducer-fixtures/build.mjs";
import { createChatReducer } from "../src/chat/index.ts";
import { AVATAR_MOTION_CLIPS, chatAvatarAction } from "../src/ui/brand/avatar-motion.ts";
import {
  SESSION_AVATAR_LABELS,
  deriveSessionAvatarStatus,
  liveSessionAvatarCompletion,
  sessionAvatarFromChat,
  sessionAvatarRing,
} from "../src/ui/brand/session-avatar-status.ts";
import { codexColors } from "../src/ui/codex/palette.ts";

const live = { connection: "live", chat: null, history: null, running: false };
const tool = (seq, toolName, status = "running") => ({ kind: "tool", seq, toolName, status });
const turn = (seq, type, reason) => ({ event: { seq, type, data: { reason } } });
const notice = (seq, outcome, sessionId = "session") => ({ seq, outcome, sessionId });

function turnInProgress(chat) {
  return sessionAvatarFromChat({ ...live, running: true, chat: { turnBoundary: { seq: 4, running: true }, ...chat } });
}

test("avatar prefers live-user actions and newer work over an old outcome", () => {
  const expired = { pendingApproval: true, pendingQuestion: true, running: true, searching: true, thinking: true, lastOutcome: "failed" };
  for (const connection of ["connecting", "disconnected", "history"]) {
    assert.equal(deriveSessionAvatarStatus({ ...expired, connection }), connection);
  }
  assert.equal(deriveSessionAvatarStatus({ ...expired, connection: "live" }), "approval");
  assert.equal(deriveSessionAvatarStatus({ ...expired, connection: "live", pendingApproval: false }), "question");
  assert.equal(deriveSessionAvatarStatus({ connection: "live", running: true, lastOutcome: "failed" }), "processing");
  assert.equal(deriveSessionAvatarStatus({ connection: "live", searching: true }), "idle");
});

test("avatar reads only current active retrieval tools and visible reasoning", () => {
  const stream = { startedAfterSeq: 4, text: "", reasoningText: "Considering the answer" };
  assert.equal(turnInProgress({ items: [tool(5, "web_search")] }), "searching");
  assert.equal(turnInProgress({ items: [tool(3, "read"), tool(5, "grep", "done"), tool(6, "write")] }), "processing");
  assert.equal(turnInProgress({ items: [], streaming: stream }), "thinking");
  assert.equal(turnInProgress({ items: [], streaming: { ...stream, text: "Draft reply" } }), "processing");
  assert.equal(turnInProgress({ items: [], streaming: { ...stream, startedAfterSeq: 3 } }), "processing");
  assert.equal(turnInProgress({ items: [], streaming: { ...stream, retainedUntilStepEnd: true } }), "processing");
});

test("avatar uses the latest confirmed end outcome and rejects old or out-of-session notifications", () => {
  const completed = turn(4, "turn/end", { kind: "completed" });
  const history = { records: [completed] };
  const chat = { sessionId: "session", turnBoundary: { seq: 7, running: false } };
  const next = { ...live, history, chat };
  assert.equal(sessionAvatarFromChat({ ...live, history }), "completed");
  assert.equal(sessionAvatarFromChat({ ...next, recentTurn: notice(7, "error") }), "failed");
  assert.equal(sessionAvatarFromChat({ ...next, recentTurn: notice(7, "cancelled") }), "stopped");
  assert.equal(sessionAvatarFromChat({ ...next, recentTurn: notice(4, "succeeded") }), "idle");
  assert.equal(sessionAvatarFromChat({ ...next, recentTurn: notice(7, "cancelled", "other") }), "idle");
  const liveEnd = { ...chat, turnBoundary: { seq: 7, running: false, reason: { kind: "aborted", reason: { kind: "user" } } } };
  assert.equal(sessionAvatarFromChat({ ...next, chat: liveEnd }), "stopped");
  assert.equal(sessionAvatarFromChat({ ...next, chat: liveEnd, recentTurn: notice(7, "succeeded") }), "stopped");
  assert.equal(sessionAvatarFromChat({ ...next, chat: liveEnd, recentTurn: notice(8, "succeeded") }), "completed");
  assert.equal(sessionAvatarFromChat({ ...live, history: { records: [completed, turn(5, "turn/end", { kind: "forked" })] } }), "idle");
  assert.equal(sessionAvatarFromChat({ ...live, history: { records: [completed, turn(5, "turn/end", { kind: "interrupted" })] } }), "stopped");
});

test("a live turn settlement updates the avatar without a notification or history refresh", () => {
  const reducer = createChatReducer("session");
  reducer.applySnapshot(snapshot({ cursor: 1, records: [turnStart(1, 100, 1)] }), "session");
  const { turnBoundary } = reducer.getState();
  assert.equal(turnBoundary.running, true);
  reducer.applyEvent(turnEnd(2, 200, 1));
  assert.equal(sessionAvatarFromChat({ ...live, chat: reducer.getState() }), "completed");
  assert.equal(liveSessionAvatarCompletion(reducer.getState()), "2");
  reducer.applySnapshot(snapshot({ cursor: 2, records: [turnStart(1, 100, 1), turnEnd(2, 200, 1)] }), "session");
  assert.equal(liveSessionAvatarCompletion(reducer.getState()), null);
  const failed = { ...reducer.getState(), turnBoundary: { seq: 3, running: false, reason: { kind: "error" } } };
  assert.equal(liveSessionAvatarCompletion(failed), null);
});

test("motion reacts once on entering thinking or on a new successful turn", () => {
  const idle = { idle: true };
  const thinking = { idle: false, thinking: true };
  const success = { idle: true, completedTurnId: "one" };
  assert.equal(chatAvatarAction(idle, thinking), "think");
  assert.equal(chatAvatarAction(thinking, thinking), undefined);
  assert.equal(chatAvatarAction(thinking, idle), undefined);
  assert.equal(chatAvatarAction(thinking, success), "celebrate");
  assert.equal(chatAvatarAction(success, success), undefined);
  assert.equal(chatAvatarAction(success, { ...success, completedTurnId: "two" }), "celebrate");
});

test("avatar motions return to their resting pose and clear expression overlays", () => {
  for (const { duration, poses, expressions } of Object.values(AVATAR_MOTION_CLIPS)) {
    assert.deepEqual(poses[0], [0, 0, 0, 0, 1, 1]);
    assert.deepEqual(poses.at(-1), [duration, 0, 0, 0, 1, 1]);
    assert.ok(poses.every(([time], index) => index === 0 || time > poses[index - 1][0]));
    for (const frames of Object.values(expressions)) {
      assert.deepEqual(frames[0], [0, 0]);
      assert.deepEqual(frames.at(-1), [duration, 0]);
      assert.ok(frames.every(([time, opacity], index) =>
        (index === 0 || time > frames[index - 1][0]) && opacity >= 0 && opacity <= 1));
    }
  }
});

function luminance(hex) {
  const channels = hex.match(/[^#]{2}/g).map((channel) => parseInt(channel, 16) / 255);
  const linear = channels.map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

test("avatar status rings are distinct and have 3:1 contrast on both Cetus themes", () => {
  const statuses = Object.keys(SESSION_AVATAR_LABELS);
  for (const scheme of ["light", "dark"]) {
    const { bg, bgHeader } = codexColors(scheme);
    assert.equal(new Set(statuses.map((status) => sessionAvatarRing(status, scheme))).size, statuses.length);
    for (const status of statuses) {
      for (const background of [bg, bgHeader]) {
        const ringLight = luminance(sessionAvatarRing(status, scheme));
        const backgroundLight = luminance(background);
        const contrast = (Math.max(ringLight, backgroundLight) + 0.05) / (Math.min(ringLight, backgroundLight) + 0.05);
        assert.ok(contrast >= 3, `${scheme} ${status} against ${background}: ${contrast.toFixed(2)}`);
      }
    }
  }
});
