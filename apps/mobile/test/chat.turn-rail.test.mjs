import test from "node:test";
import assert from "node:assert/strict";
import { activeChatTurn, chatTurnMarks } from "../src/chat/turn-rail.ts";

const user = (key, text) => ({ key, kind: "item", item: { kind: "user", text } });
const assistant = (key) => ({ key, kind: "item", item: { kind: "assistant", text: "reply" } });

test("user rows become newest-first turn marks and the live bottom is included", () => {
  const marks = chatTurnMarks([
    assistant("a2"),
    user("u2", "  second   question that is quite long enough to trim "),
    assistant("a1"),
    user("u1", "first"),
  ]);
  assert.deepEqual(marks.map((mark) => [mark.key, mark.index, mark.label]), [
    ["latest", 0, "最新消息"],
    ["u2", 1, "second question that is …"],
    ["u1", 3, "first"],
  ]);
});

test("a user row already at the bottom is the newest mark", () => {
  const marks = chatTurnMarks([user("u", ""), assistant("a")]);
  assert.equal(marks[0]?.key, "u");
  assert.equal(marks[0]?.label, "用户消息");
  assert.equal(marks.length, 1);
});

test("the active mark is the turn containing the newest visible row", () => {
  const marks = chatTurnMarks([assistant("a2"), user("u2", "new"), user("u1", "old")]);
  assert.equal(activeChatTurn(marks, 0, true)?.key, "latest");
  assert.equal(activeChatTurn(marks, 0, false)?.key, "latest");
  assert.equal(activeChatTurn(marks, 2, false)?.key, "u1");
  assert.equal(activeChatTurn([], 0, false), null);
});
