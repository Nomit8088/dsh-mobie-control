import assert from "node:assert/strict";
import test from "node:test";
import { recentTurnLabels } from "../src/ui/codex/home-sessions.ts";

const now = 1_800_000_000_000;
const windowMs = 15 * 60 * 1_000;

function turn(sessionId, age, outcome) {
  return { sessionId, at: now - age, outcome };
}

test("recent turn labels stay within the visible sessions and expire at 15 minutes", () => {
  const result = recentTurnLabels([
    turn("outside-workspace", 1, "succeeded"),
    turn("too-old", windowMs, "succeeded"),
    turn("future", -1, "succeeded"),
    turn("almost-expired", windowMs - 1, "unknown"),
  ], new Set(["too-old", "future", "almost-expired"]), now);

  assert.deepEqual([...result.labels], [["almost-expired", "本轮已结束，结果未知"]]);
  assert.equal(result.expiresAt, now + 1);
  assert.equal(recentTurnLabels([turn("almost-expired", windowMs - 1, "unknown")], new Set(["almost-expired"]), now + 1).labels.size, 0);
});

test("only the latest outcome across up to three distinct sessions is labeled", () => {
  const events = [
    turn("one", 1_000, "succeeded"),
    turn("four", 400, "cancelled"),
    turn("two", 200, "error"),
    turn("one", 100, "failed"),
    turn("three", 300, "interrupted"),
  ];
  const result = recentTurnLabels(events, new Set(["three", "four", "one", "two"]), now);
  assert.deepEqual([...result.labels], [["one", "本轮失败"], ["two", "本轮出错"], ["three", "本轮已中断"]]);
  assert.equal(result.expiresAt, now + windowMs - 300);
  assert.equal(events[0].at, now - 1_000);
});
