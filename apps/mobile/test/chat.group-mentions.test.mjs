import assert from "node:assert/strict";
import test from "node:test";

import {
  activeMentionQuery, duplicateMentionNames, filterMentionCandidates, insertMention, insertMentionAt,
  insertMentionAtWithBindings, insertMentionWithBindings, mentionedBotIds, mentionResolutionError,
  resolveMentionTargets, shiftMentionBindings, splitMentionText,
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

test("CET-12: same-name mention resolution by text alone mis-selects the first Bot (reproduction)", () => {
  const first = { botId: "personal_first", displayName: "助手" };
  const second = { botId: "personal_second", displayName: "助手" };
  const inserted = insertMention("@", activeMentionQuery("@", 1), 1, second.displayName);
  // Legacy text-only matching always returns whichever Bot appears first in candidates.
  assert.deepEqual(mentionedBotIds(inserted.draft, [first, second]), [first.botId]);
  assert.deepEqual(mentionedBotIds(inserted.draft, [second, first]), [second.botId]);
});

test("CET-12: bound mention IDs survive reordering, renaming, and draft edits across both entry points", () => {
  const first = { botId: "personal_first", displayName: "助手", status: "active", ready: true };
  const second = { botId: "personal_second", displayName: "助手", status: "active", ready: true };
  assert.deepEqual([...duplicateMentionNames([first, second])], ["助手"]);

  // 1) Pick the second same-name Bot from the candidate list.
  const picked = insertMentionWithBindings("请@", [], activeMentionQuery("请@", 2), 2, second);
  assert.equal(picked.draft, "请@助手 ");
  assert.deepEqual(resolveMentionTargets(picked.draft, picked.bindings, [first, second], [first, second]).botIds, ["personal_second"]);
  // Swapping candidate order keeps the selected Bot.
  assert.deepEqual(resolveMentionTargets(picked.draft, picked.bindings, [second, first], [second, first]).botIds, ["personal_second"]);

  // 2) Long-press avatar for the first Bot in front of the second, preserving order.
  const both = insertMentionAtWithBindings(picked.draft, picked.bindings, 0, first);
  assert.equal(both.draft, "@助手 请@助手 ");
  assert.deepEqual(resolveMentionTargets(both.draft, both.bindings, [second, first], [second, first]).botIds, [
    "personal_first",
    "personal_second",
  ]);

  // 3) Rename the second Bot and edit text before & after the mentions.
  const prependedDraft = "紧急：" + both.draft;
  const afterPrepend = shiftMentionBindings(both.draft, prependedDraft, both.bindings);
  const editedDraft = prependedDraft + "请回复";
  const shifted = shiftMentionBindings(prependedDraft, editedDraft, afterPrepend);
  const renamed = [first, { ...second, displayName: "新助手" }];
  assert.deepEqual(resolveMentionTargets(editedDraft, shifted, renamed, renamed), {
    botIds: ["personal_first", "personal_second"],
    missing: [],
    ambiguous: [],
  });

  // 4) Deleting the first mention text drops only its binding.
  const trimmedDraft = "紧急：请@助手 请回复";
  const afterDelete = shiftMentionBindings(editedDraft, trimmedDraft, shifted);
  assert.deepEqual(resolveMentionTargets(trimmedDraft, afterDelete, renamed, renamed).botIds, ["personal_second"]);

  // 5) Deleting the space stripped by insertMention keeps subsequent bindings aligned.
  const withTrailing = insertMentionWithBindings("@ 先看", [], activeMentionQuery("@", 1), 1, second);
  assert.equal(withTrailing.draft, "@助手 先看");
  const chained = insertMentionWithBindings("a @ b", [{ botId: "personal_first", displayName: "助手", tokenText: "@助手", start: 0, end: 3 }],
    activeMentionQuery("a @ b", 3), 3, second);
  assert.equal(chained.draft, "a @助手 b");
  // Insert directly before an existing binding at cursor 0.
  const before = insertMentionAtWithBindings("@助手 ", [{ botId: "personal_second", displayName: "助手", tokenText: "@助手", start: 0, end: 3 }], 0, first);
  assert.equal(before.draft, "@助手 @助手 ");
  assert.deepEqual(resolveMentionTargets(before.draft, before.bindings, [second, first], [second, first]).botIds, [
    "personal_first",
    "personal_second",
  ]);
});

test("CET-12: deleting or disabling a bound Bot prompts to re-select without substituting a same-name peer", () => {
  const first = { botId: "personal_first", displayName: "助手", status: "active", ready: true };
  const second = { botId: "personal_second", displayName: "助手", status: "active", ready: true };
  const picked = insertMentionWithBindings("@", [], activeMentionQuery("@", 1), 1, second);

  // Deleted from group completely.
  const afterDelete = resolveMentionTargets(picked.draft, picked.bindings, [first], [first]);
  assert.deepEqual(afterDelete.botIds, []);
  assert.deepEqual(afterDelete.missing, [{ botId: "personal_second", displayName: "助手", reason: "removed" }]);
  assert.match(mentionResolutionError(afterDelete) ?? "", /重新选择/);

  // Present with status "removed".
  const removed = resolveMentionTargets(picked.draft, picked.bindings, [first], [first, { ...second, status: "removed", ready: false }]);
  assert.deepEqual(removed.botIds, []);
  assert.equal(removed.missing[0]?.reason, "removed");

  // Active but not ready.
  const unavailable = resolveMentionTargets(picked.draft, picked.bindings, [first], [first, { ...second, status: "active", ready: false }]);
  assert.deepEqual(unavailable.botIds, []);
  assert.equal(unavailable.missing[0]?.reason, "unavailable");
  assert.match(mentionResolutionError(unavailable) ?? "", /暂不可用|重新选择/);

  // Manually typed ambiguous @Name never silently picks the first Bot.
  const ambiguous = resolveMentionTargets("@助手 你好", [], [first, second], [first, second]);
  assert.deepEqual(ambiguous.botIds, []);
  assert.deepEqual(ambiguous.ambiguous, ["助手"]);
  assert.match(mentionResolutionError(ambiguous) ?? "", /重新选择/);

  // Manually typed unique @Name still resolves normally.
  const unique = resolveMentionTargets("@独特 你好", [], [{ botId: "bot_u", displayName: "独特" }, first, second], [first, second]);
  assert.deepEqual(unique, { botIds: ["bot_u"], missing: [], ambiguous: [] });
});
