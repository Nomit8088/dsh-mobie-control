// P7 E08 store-level isolation: history, summaries, memories, routing and grants of two spaces.
// Every check pairs a legal own-space hit (exact IDs/content) with a zero-hit query from the other
// space, so an empty result alone never counts as proof. Synthetic data only, in a temp dir.
import assert from "node:assert/strict";
import test from "node:test";
import { BotSpaceRouter, isExplicitGlobalRequest } from "../lib/index.js";
import { authorizeKnowledge } from "../lib/knowledge-scope.js";
import { IDS, MARK, createActor, createPolicy, createTwoSpaceFixture } from "./p7-fixture.mjs";

const { botId, accountId } = IDS;
const GLOBAL_MARK = "ZQXGLOBAL7";
const NO_EVIDENCE_MARK = "ZQXNOEVID7";
const TEMP_MARK = "ZQXTEMPCTX7";
const SLOT = "p7.shared.slot";

const denied = error => error?.code === "permission/denied" && /scope\/denied/.test(error.message);
/** Store-level ownership refusals use the same wire code with a store-specific message. */
const refused = error => error?.code === "permission/denied";
const ids = hits => hits.map(hit => hit.messageId ?? hit.memoryId).sort();

/** Plants one item of every kind per space plus legacy rows, then returns their IDs. */
function seed(fx) {
  const { ledger, personalThread, devThread, view } = fx;
  const P = { spaceId: IDS.personal, contextId: personalThread.threadId };
  const D = { spaceId: IDS.dev, contextId: devThread.threadId };
  ledger.threads.indexHistoryMessages(botId, accountId, personalThread.threadId, [
    { messageId: "m_p_body", role: "user", content: `健身计划 ${MARK.personalBody} 每周三次`, createdAt: 10 },
    { messageId: "m_p_short", role: "user", content: `买一副 ${MARK.personalShort} 放家里`, createdAt: 11 },
  ], 11, P);
  ledger.threads.indexHistoryMessages(botId, accountId, devThread.threadId, [
    { messageId: "m_d_body", role: "user", content: `Kingeye 排查 ${MARK.devBody} 接口慢`, createdAt: 20 },
    { messageId: "m_d_short", role: "user", content: `下周 ${MARK.devShort} 发布`, createdAt: 21 },
  ], 21, D);
  // Legacy topic: indexed before P7, no space, holds both short words and both body markers' neighbours.
  const legacyThread = ledger.threads.createThread(botId, accountId, "旧话题");
  ledger.threads.indexHistoryMessages(botId, accountId, legacyThread.threadId, [
    { messageId: "m_legacy", role: "user", content: `旧记录 ${MARK.legacyBody} ${MARK.personalShort} ${MARK.devShort}`, createdAt: 5 },
  ], 5);
  ledger.threads.upsertSummary({ threadId: personalThread.threadId, botId, accountId, summaryText: `个人摘要 ${MARK.personalSummary}`,
    coveredMessageIds: ["m_p_body"], coveredUntilTs: 10, spaceId: IDS.personal });
  ledger.threads.upsertSummary({ threadId: devThread.threadId, botId, accountId, summaryText: `研发摘要 ${MARK.devSummary}`,
    coveredMessageIds: ["m_d_body"], coveredUntilTs: 20, spaceId: IDS.dev });
  ledger.threads.upsertSummary({ threadId: legacyThread.threadId, botId, accountId, summaryText: "旧摘要 ZQXLEGSUM7",
    coveredMessageIds: ["m_legacy"], coveredUntilTs: 5 });

  const sm = ledger.spaceMemory;
  const pMem = sm.saveSpace(view(IDS.personal), { content: `个人偏好 ${MARK.personalMemory} ${MARK.personalShort}`, category: "preference",
    pinned: true, actor: "user" }).item;
  const dMem = sm.saveSpace(view(IDS.dev), { content: `Kingeye 优先用 Mac mini ${MARK.devMemory} ${MARK.devShort}`, category: "preference",
    pinned: true, actor: "user" }).item;
  const pSlot = sm.saveSpace(view(IDS.personal), { key: SLOT, content: "个人槽位 ZQXPSLOT7", actor: "user" }).item;
  const dSlot = sm.saveSpace(view(IDS.dev), { key: SLOT, content: "研发槽位 ZQXDSLOT7", actor: "user" }).item;
  const global = sm.saveGlobal(accountId, { content: `回答用中文 ${GLOBAL_MARK}`, category: "preference", pinned: true, actor: "user" },
    { kind: "user_message", sourceId: "m_global_request", userText: `以后所有对话都用中文 ${GLOBAL_MARK}` }).item;
  // A global row without evidence, e.g. written by a bypassing path: must stay invisible.
  const noEvidence = sm.store.upsert({ scope: "account", accountId, content: `无证据 ${NO_EVIDENCE_MARK}`, category: "preference",
    pinned: true, actor: "user" }).item;
  // Legacy L1/L2 in the pre-P7 tables: unclassified, never read in space mode.
  const legacyAccount = ledger.memories.upsert({ scope: "account", accountId, content: `旧账号 ${MARK.legacyMemory} ${MARK.personalShort}`,
    category: "preference", pinned: true, actor: "user" }).item;
  const legacyBot = ledger.memories.upsert({ scope: "bot", accountId, botId, content: `旧 Bot ZQXLEGBOT7 ${MARK.devShort}`,
    category: "workflow", pinned: true, actor: "user" }).item;
  return { legacyThread, pMem, dMem, pSlot, dSlot, global, noEvidence, legacyAccount, legacyBot };
}

function withFixture(fn) {
  return async () => {
    const fx = createTwoSpaceFixture();
    try {
      await fn(fx, seed(fx));
    } finally {
      fx.close();
    }
  };
}

const search = (fx, query, space, extra = {}) => fx.ledger.threads.searchHistory({ botId, accountId, query, space, ...extra });

test("E08 FTS across the whole space (currentThreadOnly=false) stays inside the space", withFixture(fx => {
  assert.deepEqual(ids(search(fx, MARK.personalBody, { spaceId: IDS.personal })), ["m_p_body"]);
  assert.deepEqual(ids(search(fx, MARK.devBody, { spaceId: IDS.dev })), ["m_d_body"]);
  assert.equal(search(fx, MARK.personalBody, { spaceId: IDS.personal })[0].content, `健身计划 ${MARK.personalBody} 每周三次`);
  assert.deepEqual(search(fx, MARK.devBody, { spaceId: IDS.personal }), []);
  assert.deepEqual(search(fx, MARK.personalBody, { spaceId: IDS.dev }), []);
  // Both markers in one query: each space returns only its own row.
  const both = `${MARK.personalBody} ${MARK.devBody} ${MARK.legacyBody}`;
  assert.deepEqual(ids(search(fx, both, { spaceId: IDS.personal })), ["m_p_body"]);
  assert.deepEqual(ids(search(fx, both, { spaceId: IDS.dev })), ["m_d_body"]);
  // Titles and summaries are not part of the history index of any space.
  for (const marker of [MARK.personalTitle, MARK.devTitle, MARK.personalSummary, MARK.devSummary]) {
    assert.deepEqual(search(fx, marker, { spaceId: IDS.personal }), []);
    assert.deepEqual(search(fx, marker, { spaceId: IDS.dev }), []);
  }
}));

test("E08 current-context search returns only that context of that space", withFixture(fx => {
  const P = { spaceId: IDS.personal, contextId: fx.personalThread.threadId };
  const D = { spaceId: IDS.dev, contextId: fx.devThread.threadId };
  assert.deepEqual(ids(search(fx, MARK.personalBody, P)), ["m_p_body"]);
  assert.deepEqual(ids(search(fx, MARK.devBody, D)), ["m_d_body"]);
  assert.deepEqual(search(fx, MARK.devBody, P), []);
  assert.deepEqual(search(fx, MARK.personalBody, D), []);
  // Mismatched pairs (space of one topic, context of the other) never widen the search.
  assert.deepEqual(search(fx, MARK.personalBody, { spaceId: IDS.dev, contextId: fx.personalThread.threadId }), []);
  assert.deepEqual(search(fx, MARK.devBody, { spaceId: IDS.personal, contextId: fx.devThread.threadId }), []);
}));

test("E08 LIKE short-word fallback stays inside the space and skips legacy rows", withFixture(fx => {
  assert.deepEqual(ids(search(fx, MARK.personalShort, { spaceId: IDS.personal })), ["m_p_short"]);
  assert.deepEqual(ids(search(fx, MARK.devShort, { spaceId: IDS.dev })), ["m_d_short"]);
  assert.deepEqual(search(fx, MARK.devShort, { spaceId: IDS.personal }), []);
  assert.deepEqual(search(fx, MARK.personalShort, { spaceId: IDS.dev }), []);
  const both = `${MARK.personalShort} ${MARK.devShort}`;
  assert.deepEqual(ids(search(fx, both, { spaceId: IDS.personal })), ["m_p_short"]);
  assert.deepEqual(ids(search(fx, both, { spaceId: IDS.dev })), ["m_d_short"]);
}));

test("E08 legacy history is visible only through legacy paths; space rows never through them", withFixture((fx, s) => {
  // Legacy no-space API (old clients, nodes without spaces): legacy rows only.
  assert.deepEqual(ids(search(fx, MARK.legacyBody)), ["m_legacy"]);
  assert.deepEqual(ids(search(fx, `${MARK.personalShort} ${MARK.devShort}`)), ["m_legacy"]);
  assert.deepEqual(search(fx, MARK.personalBody), []);
  assert.deepEqual(search(fx, MARK.devBody), []);
  // Even when narrowed to a space topic by threadId, the legacy path cannot read its space rows.
  assert.deepEqual(search(fx, MARK.personalBody, undefined, { threadId: fx.personalThread.threadId }), []);
  // Legacy route of the old topic: one context, legacy rows only.
  const legacyCtx = { spaceId: null, contextId: s.legacyThread.threadId };
  assert.deepEqual(ids(search(fx, MARK.legacyBody, legacyCtx)), ["m_legacy"]);
  assert.deepEqual(search(fx, MARK.personalBody, { spaceId: null, contextId: fx.personalThread.threadId }), []);
  assert.throws(() => search(fx, MARK.legacyBody, { spaceId: null }), error => error?.code === "protocol/args-invalid");
  // Space mode never returns legacy rows, for both markers and short words.
  for (const spaceId of [IDS.personal, IDS.dev]) {
    assert.deepEqual(search(fx, MARK.legacyBody, { spaceId }), []);
    assert.ok(!ids(search(fx, `${MARK.personalShort} ${MARK.devShort}`, { spaceId })).includes("m_legacy"));
  }
  // A message ID keeps its first scope.
  assert.throws(() => fx.ledger.threads.indexHistoryMessages(botId, accountId, fx.devThread.threadId,
    [{ messageId: "m_p_body", role: "user", content: "relabel", createdAt: 99 }], 99,
    { spaceId: IDS.dev, contextId: fx.devThread.threadId }), refused);
  assert.throws(() => fx.ledger.threads.indexHistoryMessages(botId, accountId, s.legacyThread.threadId,
    [{ messageId: "m_legacy", role: "user", content: "relabel", createdAt: 99 }], 99,
    { spaceId: IDS.personal, contextId: s.legacyThread.threadId }), refused);
  assert.deepEqual(ids(search(fx, MARK.legacyBody)), ["m_legacy"]);
  assert.equal(fx.ledger.threads.getIndexedMessage(botId, accountId, "m_p_body").content, `健身计划 ${MARK.personalBody} 每周三次`);
}));

test("E08 summaries are returned only for the space they were written for", withFixture((fx, s) => {
  const { threads } = fx.ledger;
  assert.equal(threads.getSummary(botId, accountId, fx.personalThread.threadId, { spaceId: IDS.personal }).summaryText,
    `个人摘要 ${MARK.personalSummary}`);
  assert.equal(threads.getSummary(botId, accountId, fx.devThread.threadId, { spaceId: IDS.dev }).summaryText,
    `研发摘要 ${MARK.devSummary}`);
  assert.equal(threads.getSummary(botId, accountId, fx.personalThread.threadId, { spaceId: IDS.dev }), null);
  assert.equal(threads.getSummary(botId, accountId, fx.devThread.threadId, { spaceId: IDS.personal }), null);
  assert.equal(threads.getSummary(botId, accountId, fx.personalThread.threadId, { spaceId: null }), null);
  // The legacy no-space API returns legacy summaries only.
  assert.equal(threads.getSummary(botId, accountId, fx.personalThread.threadId), null);
  assert.equal(threads.getSummary(botId, accountId, fx.devThread.threadId), null);
  // Legacy summary: legacy filter and legacy no-filter API only.
  assert.equal(threads.getSummary(botId, accountId, s.legacyThread.threadId, { spaceId: IDS.personal }), null);
  assert.equal(threads.getSummary(botId, accountId, s.legacyThread.threadId, { spaceId: null }).summaryText, "旧摘要 ZQXLEGSUM7");
  assert.equal(threads.getSummary(botId, accountId, s.legacyThread.threadId).summaryText, "旧摘要 ZQXLEGSUM7");
}));

test("E08 spaceMemory.search is partitioned by space; legacy and unevidenced items stay hidden", withFixture((fx, s) => {
  const sm = fx.ledger.spaceMemory;
  const P = fx.view(IDS.personal);
  const D = fx.view(IDS.dev);
  assert.deepEqual(ids(sm.search(P, MARK.personalMemory)), [s.pMem.memoryId]);
  assert.equal(sm.search(P, MARK.personalMemory)[0].content, `个人偏好 ${MARK.personalMemory} ${MARK.personalShort}`);
  assert.deepEqual(ids(sm.search(D, MARK.devMemory)), [s.dMem.memoryId]);
  assert.deepEqual(sm.search(P, MARK.devMemory), []);
  assert.deepEqual(sm.search(D, MARK.personalMemory), []);
  // Short-word LIKE fallback on memories.
  assert.deepEqual(ids(sm.search(P, MARK.personalShort)), [s.pMem.memoryId]);
  assert.deepEqual(ids(sm.search(D, MARK.devShort)), [s.dMem.memoryId]);
  assert.deepEqual(sm.search(P, MARK.devShort), []);
  assert.deepEqual(sm.search(D, MARK.personalShort), []);
  // Evidenced global: visible from both spaces and the no-space view, gone without inheritance.
  assert.deepEqual(ids(sm.search(P, GLOBAL_MARK)), [s.global.memoryId]);
  assert.deepEqual(ids(sm.search(D, GLOBAL_MARK)), [s.global.memoryId]);
  assert.deepEqual(ids(sm.search({ ...P, spaceId: null }, GLOBAL_MARK)), [s.global.memoryId]);
  assert.deepEqual(sm.search(fx.view(IDS.personal, false), GLOBAL_MARK), []);
  assert.deepEqual(sm.search({ ...P, spaceId: null }, MARK.personalMemory), []);
  for (const view of [P, D, { ...P, spaceId: null }]) {
    assert.deepEqual(sm.search(view, NO_EVIDENCE_MARK), []);
    assert.deepEqual(sm.search(view, MARK.legacyMemory), []);
    assert.deepEqual(sm.search(view, "ZQXLEGBOT7"), []);
  }
  // Another account cannot see the owner's global or space items.
  const other = { accountId: IDS.otherAccountId, botId, spaceId: IDS.personal, includeGlobal: true };
  assert.deepEqual(sm.search(other, `${MARK.personalMemory} ${GLOBAL_MARK}`), []);
}));

test("E08 legacy memory APIs keep working and never return space memories", withFixture((fx, s) => {
  const { memories } = fx.ledger;
  assert.deepEqual(ids(memories.search({ scope: "all", accountId, botId, query: MARK.legacyMemory })), [s.legacyAccount.memoryId]);
  assert.deepEqual(ids(memories.search({ scope: "all", accountId, botId, query: "ZQXLEGBOT7" })), [s.legacyBot.memoryId]);
  for (const marker of [MARK.personalMemory, MARK.devMemory, GLOBAL_MARK, NO_EVIDENCE_MARK]) {
    assert.deepEqual(memories.search({ scope: "all", accountId, botId, query: marker }), []);
  }
  const legacyPrompt = JSON.stringify(memories.selectForPrompt({ botId, accountId, queryText: MARK.legacyMemory, inheritAccountMemory: true }));
  assert.ok(legacyPrompt.includes(MARK.legacyMemory) && legacyPrompt.includes("ZQXLEGBOT7"));
  for (const marker of [MARK.personalMemory, MARK.devMemory, GLOBAL_MARK, NO_EVIDENCE_MARK]) assert.ok(!legacyPrompt.includes(marker), marker);
}));

test("E08 selectForPrompt serializes only own-space and evidenced global items", withFixture((fx, s) => {
  const sm = fx.ledger.spaceMemory;
  const everything = [MARK.personalMemory, MARK.devMemory, MARK.legacyMemory, "ZQXLEGBOT7", GLOBAL_MARK, NO_EVIDENCE_MARK,
    "ZQXPSLOT7", "ZQXDSLOT7", MARK.personalShort, MARK.devShort].join(" ");
  const personal = JSON.stringify(sm.selectForPrompt(fx.view(IDS.personal), everything));
  const dev = JSON.stringify(sm.selectForPrompt(fx.view(IDS.dev), everything));
  for (const marker of [MARK.personalMemory, "ZQXPSLOT7", GLOBAL_MARK]) assert.ok(personal.includes(marker), `personal has ${marker}`);
  for (const marker of [MARK.devMemory, "ZQXDSLOT7", GLOBAL_MARK]) assert.ok(dev.includes(marker), `dev has ${marker}`);
  for (const marker of [MARK.devMemory, "ZQXDSLOT7", MARK.legacyMemory, "ZQXLEGBOT7", NO_EVIDENCE_MARK]) {
    assert.ok(!personal.includes(marker), `personal leaks ${marker}`);
  }
  for (const marker of [MARK.personalMemory, "ZQXPSLOT7", MARK.legacyMemory, "ZQXLEGBOT7", NO_EVIDENCE_MARK]) {
    assert.ok(!dev.includes(marker), `dev leaks ${marker}`);
  }
  assert.ok(!personal.includes("\u001f") && !dev.includes("\u001f"), "partition keys never reach the prompt");
  // No space: only the evidenced global preference; no inheritance: no global at all.
  const none = sm.selectForPrompt({ ...fx.view(IDS.personal), spaceId: null }, everything);
  assert.deepEqual(ids([...none.accountPinned, ...none.accountRecalled]), [s.global.memoryId]);
  assert.deepEqual([...none.botPinned, ...none.botRecalled], []);
  const noInherit = JSON.stringify(sm.selectForPrompt(fx.view(IDS.personal, false), everything));
  assert.ok(noInherit.includes(MARK.personalMemory) && !noInherit.includes(GLOBAL_MARK));
}));

test("E08 getVisible/deleteVisible cannot touch foreign-space, legacy or unevidenced items", withFixture((fx, s) => {
  const sm = fx.ledger.spaceMemory;
  const P = fx.view(IDS.personal);
  const D = fx.view(IDS.dev);
  assert.equal(sm.getVisible(P, "space", s.pMem.memoryId).content, s.pMem.content);
  assert.equal(sm.getVisible(P, "global", s.global.memoryId).content, s.global.content);
  assert.equal(sm.getVisible(D, "space", s.pMem.memoryId), null);
  assert.equal(sm.getVisible(P, "space", s.dMem.memoryId), null);
  assert.equal(sm.getVisible(P, "global", s.noEvidence.memoryId), null);
  assert.equal(sm.getVisible(P, "global", s.legacyAccount.memoryId), null);
  assert.equal(sm.getVisible(P, "space", s.legacyBot.memoryId), null);
  assert.equal(sm.getVisible({ ...P, spaceId: null }, "space", s.pMem.memoryId), null);
  assert.equal(sm.getVisible(fx.view(IDS.personal, false), "global", s.global.memoryId), null);
  for (const [view, level, memoryId] of [[D, "space", s.pMem.memoryId], [P, "space", s.dMem.memoryId], [P, "global", s.noEvidence.memoryId],
    [P, "global", s.legacyAccount.memoryId], [D, "space", s.legacyBot.memoryId], [P, "global", s.pMem.memoryId]]) {
    assert.deepEqual(sm.deleteVisible(view, level, memoryId, "user"), { deleted: false });
  }
  assert.ok(sm.store.getById("bot", accountId, s.pMem.memoryId, `${botId}\u001f${IDS.personal}`));
  assert.ok(sm.store.getById("bot", accountId, s.dMem.memoryId, `${botId}\u001f${IDS.dev}`));
  assert.ok(sm.store.getById("account", accountId, s.noEvidence.memoryId));
  assert.ok(fx.ledger.memories.getById("account", accountId, s.legacyAccount.memoryId));
  assert.ok(fx.ledger.memories.getById("bot", accountId, s.legacyBot.memoryId, botId));
  // Legal own-space delete works and leaves the other space alone.
  assert.equal(sm.deleteVisible(D, "space", s.dMem.memoryId, "user").deleted, true);
  assert.equal(sm.getVisible(D, "space", s.dMem.memoryId), null);
  assert.equal(sm.getVisible(P, "space", s.pMem.memoryId).memoryId, s.pMem.memoryId);
  // Saving with a foreign memoryId does not overwrite the other space's row.
  assert.throws(() => sm.saveSpace(D, { memoryId: s.pMem.memoryId, content: "hijack ZQXHIJACK7", actor: "user" }), refused);
  assert.equal(sm.getVisible(P, "space", s.pMem.memoryId).content, s.pMem.content);
  assert.throws(() => sm.saveGlobal(accountId, { memoryId: s.noEvidence.memoryId, content: "adopt", actor: "user" },
    { kind: "owner_classify", sourceId: "x" }), denied);
}));

test("E08 the same slot key in two spaces never overwrites or deletes across spaces", withFixture((fx, s) => {
  const sm = fx.ledger.spaceMemory;
  const P = fx.view(IDS.personal);
  const D = fx.view(IDS.dev);
  assert.notEqual(s.pSlot.memoryId, s.dSlot.memoryId);
  const updated = sm.saveSpace(D, { key: SLOT, content: "研发槽位已更新 ZQXDSLOT8", actor: "user" });
  assert.equal(updated.created, false);
  assert.equal(updated.item.memoryId, s.dSlot.memoryId);
  assert.equal(sm.getVisible(P, "space", s.pSlot.memoryId).content, "个人槽位 ZQXPSLOT7");
  assert.equal(sm.getVisible(D, "space", s.dSlot.memoryId).content, "研发槽位已更新 ZQXDSLOT8");
  assert.equal(sm.deleteVisible(D, "space", s.dSlot.memoryId, "user").deleted, true);
  assert.equal(sm.getVisible(P, "space", s.pSlot.memoryId).key, SLOT);
  assert.deepEqual(ids(sm.search(P, "ZQXPSLOT7")), [s.pSlot.memoryId]);
  assert.deepEqual(sm.search(D, "ZQXPSLOT7"), []);
}));

test("E08 temporary route into personal gets its own context and leaves the dev topic unchanged", withFixture(fx => {
  const { router, ledger } = fx;
  const before = ledger.threads.getThread(botId, accountId, fx.devThread.threadId);
  const route = router.route(fx.devActor.current, { spaceId: IDS.personal, messageId: "m_dev_asks_personal" });
  assert.equal(route.mode, "temporary");
  assert.equal(route.spaceId, IDS.personal);
  assert.equal(route.kind, "personal");
  assert.match(route.contextId, /^ctx_/);
  assert.notEqual(route.contextId, fx.devThread.threadId);
  assert.equal(route.displayThreadId, fx.devThread.threadId);
  // Idempotent per user message; another message opens another context; the same message cannot change space.
  assert.equal(router.route(fx.devActor.current, { spaceId: IDS.personal, messageId: "m_dev_asks_personal" }).contextId, route.contextId);
  assert.notEqual(router.route(fx.devActor.current, { spaceId: IDS.personal, messageId: "m_dev_asks_again" }).contextId, route.contextId);
  assert.throws(() => ledger.spaces.temporaryContext(botId, accountId, fx.devThread.threadId, "m_dev_asks_personal", IDS.dev), denied);
  // Primary space is stable.
  const devScope = ledger.spaces.threadScope(botId, accountId, fx.devThread.threadId);
  assert.deepEqual({ spaceId: devScope.spaceId, revision: devScope.revision }, { spaceId: IDS.dev, revision: 1 });
  assert.equal(Number.isSafeInteger(devScope.boundAt), true);
  const primary = router.route(fx.devActor.current);
  assert.equal(primary.mode, "primary");
  assert.equal(primary.spaceId, IDS.dev);
  assert.equal(primary.contextId, fx.devThread.threadId);
  // History of the temporary context: personal only, never the dev topic.
  ledger.threads.indexHistoryMessages(botId, accountId, route.contextId, [
    { messageId: "m_temp_user", role: "user", content: `明天练腿 ${TEMP_MARK}`, createdAt: 30 },
    { messageId: "m_temp_reply", role: "assistant", content: `已记录 ${TEMP_MARK}`, createdAt: 31 },
  ], 31, { spaceId: IDS.personal, contextId: route.contextId });
  assert.deepEqual(ids(search(fx, TEMP_MARK, { spaceId: IDS.personal })), ["m_temp_reply", "m_temp_user"]);
  assert.ok(search(fx, TEMP_MARK, { spaceId: IDS.personal }).every(hit => hit.threadId === route.contextId));
  assert.deepEqual(ids(search(fx, TEMP_MARK, { spaceId: IDS.personal, contextId: route.contextId })), ["m_temp_reply", "m_temp_user"]);
  assert.deepEqual(search(fx, TEMP_MARK, { spaceId: IDS.personal, contextId: fx.personalThread.threadId }), []);
  assert.deepEqual(search(fx, TEMP_MARK, { spaceId: IDS.dev }), []);
  assert.deepEqual(search(fx, TEMP_MARK, { spaceId: IDS.dev, contextId: fx.devThread.threadId }), []);
  assert.deepEqual(search(fx, TEMP_MARK), []);
  assert.deepEqual(search(fx, TEMP_MARK, undefined, { threadId: fx.devThread.threadId }), []);
  const after = ledger.threads.getThread(botId, accountId, fx.devThread.threadId);
  assert.equal(after.messageCount, before.messageCount);
  assert.equal(after.title, before.title);
  assert.equal(after.lastMessageAt, before.lastMessageAt);
}));

test("E08 temporary context history never auto-titles a default-titled display topic", withFixture(fx => {
  const { ledger, router } = fx;
  const topic = ledger.threads.createThread(botId, accountId);
  const actor = createActor(topic.threadId);
  router.bindThread(actor.current, IDS.dev);
  const route = router.route(actor.current, { spaceId: IDS.personal, messageId: "m_title_probe" });
  ledger.threads.indexHistoryMessages(botId, accountId, route.contextId, [
    { messageId: "m_title_probe", role: "user", content: `个人健身安排 ${TEMP_MARK}`, createdAt: 40 },
  ], 40, { spaceId: IDS.personal, contextId: route.contextId });
  assert.equal(ledger.threads.applyAutoTitle(botId, accountId, topic.threadId), null);
  const after = ledger.threads.getThread(botId, accountId, topic.threadId);
  assert.equal(after.title, topic.title);
  assert.equal(after.messageCount, 0);
  assert.deepEqual(ids(search(fx, TEMP_MARK, { spaceId: IDS.personal })), ["m_title_probe"]);
}));

function binding(spaceId, libraryId) {
  return { platformId: IDS.platformId, nodeId: IDS.nodeId, accountId, botId, spaceId, libraryId, provider: "obsidian",
    connectionId: `conn_${libraryId}`, connectionRevision: 1, policyRevision: 1, bindingRevision: 1, enabled: true, connected: true,
    actions: ["read"] };
}

test("E08 route.knowledge exposes only the routed space's bindings; P6 denies a dev library from personal", withFixture(fx => {
  fx.policyState.value = createPolicy({ bindings: [binding(IDS.personal, "lib_personal"), binding(IDS.dev, "lib_dev")] });
  const personal = fx.router.route(fx.personalActor.current);
  const dev = fx.router.route(fx.devActor.current);
  const temporary = fx.router.route(fx.devActor.current, { spaceId: IDS.personal, messageId: "m_knowledge" });
  for (const route of [personal, temporary]) {
    const session = route.knowledge();
    assert.equal(session.spaceId, IDS.personal);
    assert.deepEqual(session.bindings.map(item => item.libraryId), ["lib_personal"]);
    assert.ok(authorizeKnowledge(route.knowledge, "lib_personal", "obsidian", "read").key);
    assert.throws(() => authorizeKnowledge(route.knowledge, "lib_dev", "obsidian", "read"), /scope\/denied/);
  }
  assert.equal(temporary.knowledge().threadId, temporary.contextId);
  assert.deepEqual(dev.knowledge().bindings.map(item => item.libraryId), ["lib_dev"]);
  assert.ok(authorizeKnowledge(dev.knowledge, "lib_dev", "obsidian", "read").key);
  assert.throws(() => authorizeKnowledge(dev.knowledge, "lib_personal", "obsidian", "read"), /scope\/denied/);
  // A legacy topic has no knowledge session at all.
  const legacy = fx.router.route(createActor(fx.ledger.threads.listThreads(botId, accountId).find(t => t.title === "旧话题").threadId).current);
  assert.equal(legacy.mode, "legacy");
  assert.equal(legacy.knowledge(), undefined);
}));

test("E08 group threads, non-owner and non-private actors cannot reach the personal space", withFixture(fx => {
  const { router, ledger } = fx;
  const group = createActor("group:p7_team");
  assert.throws(() => router.route(group.current), denied);
  assert.throws(() => router.route(group.current, { spaceId: IDS.personal, messageId: "m_group" }), denied);
  assert.equal(router.allowedSpace(group.current(), IDS.personal), undefined);
  assert.equal(router.allowedSpace(group.current(), IDS.dev), undefined);

  const publicDev = createActor(fx.devThread.threadId, { private: false });
  assert.equal(router.allowedSpace(publicDev.current(), IDS.personal), undefined);
  // Every space serves only the owner in a private chat (current limit), not only the personal one.
  assert.equal(router.allowedSpace(publicDev.current(), IDS.dev), undefined);
  assert.throws(() => router.route(publicDev.current, { spaceId: IDS.personal, messageId: "m_public" }), denied);
  assert.throws(() => router.route(publicDev.current), denied);
  assert.throws(() => router.route(createActor(fx.personalThread.threadId, { private: false }).current), denied);

  // Non-owner account with its own policy for the same Bot (owner stays IDS.accountId).
  const otherPolicy = createPolicy({ accountId: IDS.otherAccountId });
  const otherRouter = new BotSpaceRouter({ store: ledger.spaces, threads: ledger.threads,
    policy: account => (account === IDS.otherAccountId ? otherPolicy : fx.policyState.value) });
  const otherThread = ledger.threads.createThread(botId, IDS.otherAccountId, "他人");
  const other = createActor(otherThread.threadId, { accountId: IDS.otherAccountId });
  assert.equal(otherRouter.allowedSpace(other.current(), IDS.personal), undefined);
  assert.deepEqual(otherRouter.listAllowed(other.current()).map(entry => entry.spaceId), []);
  assert.throws(() => otherRouter.bindThread(other.current, IDS.personal), denied);
  assert.throws(() => otherRouter.route(other.current, { spaceId: IDS.personal, messageId: "m_other" }), denied);
  assert.equal(ledger.spaces.threadScope(botId, IDS.otherAccountId, otherThread.threadId), null);
  // The owner still can (positive control).
  assert.deepEqual(router.listAllowed(fx.personalActor.current()).map(entry => entry.spaceId), [IDS.personal, IDS.dev]);
  // A non-empty unbound topic stays legacy and cannot be bound.
  const legacyThread = ledger.threads.listThreads(botId, accountId).find(t => t.title === "旧话题");
  assert.throws(() => router.bindThread(createActor(legacyThread.threadId).current, IDS.personal), denied);
}));

test("E08 grant.check fails after revision, removal, logout, session or account change", withFixture(fx => {
  const base = fx.policyState.value;
  const personalEntry = change => ({ ...base, spaces: base.spaces.map(e => (e.spaceId === IDS.personal ? { ...e, ...change } : e)) });
  // Each case mutates either the policy or the live actor of the route under test.
  const cases = [
    ["policy revision", () => { fx.policyState.value = { ...base, revision: 2 }; }],
    ["space revision", () => { fx.policyState.value = personalEntry({ revision: 2 }); }],
    ["space removed", () => { fx.policyState.value = { ...base, spaces: base.spaces.filter(e => e.spaceId !== IDS.personal) }; }],
    ["space disabled", () => { fx.policyState.value = personalEntry({ enabled: false }); }],
    ["policy gone", () => { fx.policyState.value = undefined; }],
    ["logout", actor => { actor.state.loggedIn = false; }],
    ["session change", actor => { actor.state.sessionId = "session_p7_next"; }],
    ["account change", actor => { actor.state.accountId = IDS.otherAccountId; }],
    ["no longer private", actor => { actor.state.private = false; }],
  ];
  const routes = [
    ["primary", fx.personalActor, undefined],
    ["temporary", fx.devActor, name => ({ spaceId: IDS.personal, messageId: `m_grant_${name.replace(/ /g, "_")}` })],
  ];
  for (const [name, mutate] of cases) {
    for (const [mode, actor, explicit] of routes) {
      const saved = { ...actor.state };
      const target = explicit?.(name);
      const route = fx.router.route(actor.current, target);
      assert.equal(route.mode, mode);
      assert.equal(route.spaceId, IDS.personal);
      route.grant.check();
      assert.equal(route.knowledge().spaceId, IDS.personal);
      mutate(actor);
      assert.throws(() => route.grant.check(), denied, `${name} (${mode})`);
      assert.equal(route.knowledge(), undefined, `${name} (${mode}) knowledge`);
      // Restoring the exact state makes the same route valid again: the denial came from this change.
      fx.policyState.value = base;
      Object.assign(actor.state, saved);
      route.grant.check();
    }
  }
}));

test("E08 global preference needs an explicit request or owner classification", withFixture((fx, s) => {
  for (const text of ["所有对话都用中文", "以后所有对话都用中文", "把这个设为全局偏好：回答简洁",
    "From now on, reply in English in all conversations."]) {
    assert.equal(isExplicitGlobalRequest(text), true, text);
  }
  for (const text of ["以后 Kingeye 优先用 Mac mini", "记住我喜欢用哑铃", "这个项目都用中文注释", "", "Prefer the Mac mini for Kingeye",
    "这个全局变量为什么是 undefined", "全局搜索功能坏了", "所有对话框都要加确认按钮", "Do you have any topics on Rust?", "所有对话记录在哪"]) {
    assert.equal(isExplicitGlobalRequest(text), false, text);
  }
  assert.equal(isExplicitGlobalRequest(undefined), false);
  const sm = fx.ledger.spaceMemory;
  const count = () => sm.store.countScope("account", accountId);
  const before = count();
  assert.throws(() => sm.saveGlobal(accountId, { content: "Kingeye 优先用 Mac mini ZQXREFUSE7", actor: "ai" },
    { kind: "user_message", sourceId: "m_space_pref", userText: "以后 Kingeye 优先用 Mac mini" }), denied);
  assert.throws(() => sm.saveGlobal(accountId, { content: "无来源 ZQXREFUSE7", actor: "user" },
    { kind: "user_message", sourceId: "", userText: "以后所有对话都用中文" }), denied);
  assert.throws(() => sm.saveGlobal(accountId, { content: "无来源 ZQXREFUSE7", actor: "user" }, { kind: "owner_classify", sourceId: "" }), denied);
  assert.equal(count(), before);
  for (const view of [fx.view(IDS.personal), fx.view(IDS.dev), { ...fx.view(IDS.dev), spaceId: null }]) {
    assert.deepEqual(sm.search(view, "ZQXREFUSE7"), []);
  }
  assert.deepEqual(sm.evidence(accountId, s.global.memoryId), { kind: "user_message", sourceId: "m_global_request", createdAt: sm.evidence(accountId, s.global.memoryId).createdAt });
  // A chat-turn global item stores the user's own sentence, not the proposed content.
  assert.equal(sm.getVisible(fx.view(IDS.dev), "global", s.global.memoryId).content, `以后所有对话都用中文 ${GLOBAL_MARK}`);
  // Global items are preferences or rules only.
  assert.throws(() => sm.saveGlobal(accountId, { content: "事实 ZQXREFUSE7", category: "fact", actor: "user" },
    { kind: "owner_classify", sourceId: "batch_owner_0" }), denied);
  assert.equal(count(), before);
  // Owner classification evidence is accepted.
  const classified = sm.saveGlobal(accountId, { content: "简洁回答 ZQXOWNER7", category: "preference", actor: "user" },
    { kind: "owner_classify", sourceId: "batch_owner_1" }).item;
  assert.equal(sm.evidence(accountId, classified.memoryId).kind, "owner_classify");
  assert.deepEqual(ids(sm.search(fx.view(IDS.dev), "ZQXOWNER7")), [classified.memoryId]);
}));
