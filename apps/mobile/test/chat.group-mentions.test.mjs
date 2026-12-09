import assert from "node:assert/strict";
import test from "node:test";

import {
  activeMentionQuery, filterMentionCandidates, insertMention, insertMentionAt, mentionedBotIds, splitMentionText,
} from "../src/chat/group-mentions.ts";

const bots = [
  { botId: "bot_a", displayName: "日常助手" },
  { botId: "bot_b", displayName: "故障机器人" },
  { botId: "bot_c", displayName: "日常" },
];

test("typing @ opens a query that ends at whitespace and filters by name", () => {
  assert.deepEqual(activeMentionQuery("你好@", 3), { start: 2, query: "" });
  assert.deepEqual(activeMentionQuery("你好@日常", 5), { start: 2, query: "日常" });
  assert.equal(activeMentionQuery("@日常 你好", 6), null);
  assert.equal(activeMentionQuery("没有提及", 4), null);
  assert.deepEqual(filterMentionCandidates(bots, "日常").map(bot => bot.botId), ["bot_a", "bot_c"]);
  assert.equal(filterMentionCandidates(bots, "").length, 3);
});

test("picking a Bot replaces the query with an inline @Name and moves the cursor after it", () => {
  const draft = "请@日 看看";
  const query = activeMentionQuery(draft, 3);
  assert.deepEqual(insertMention(draft, query, 3, "日常助手"), { draft: "请@日常助手 看看", cursor: 7 });
});

test("mentions come from the @Name tokens left in the text, longest name first, in order", () => {
  assert.deepEqual(mentionedBotIds("@故障机器人 和 @日常助手 你们好 @故障机器人", bots), ["bot_b", "bot_a"]);
  assert.deepEqual(mentionedBotIds("@日常 在吗", bots), ["bot_c"]);
  assert.deepEqual(mentionedBotIds("邮箱 a@b.com", bots), []);
  assert.deepEqual(splitMentionText("嗨 @日常助手 你好", bots), [
    { text: "嗨 ", mention: false }, { text: "@日常助手", mention: true }, { text: " 你好", mention: false },
  ]);
});

test("a long press on a Bot avatar inserts @Name at the cursor", () => {
  assert.deepEqual(insertMentionAt("", 0, "日常助手"), { draft: "@日常助手 ", cursor: 6 });
  assert.deepEqual(insertMentionAt("你好 在吗", 3, "日常助手"), { draft: "你好 @日常助手 在吗", cursor: 9 });
  assert.deepEqual(insertMentionAt("你好", 99, "日常"), { draft: "你好@日常 ", cursor: 6 });
});
