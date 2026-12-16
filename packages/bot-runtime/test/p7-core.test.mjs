// P7 core regressions from the independent review (store downgrade path, partition and ID hardening).
import assert from "node:assert/strict";
import test from "node:test";
import { spaceMemoryPartition } from "../lib/index.js";
import { IDS, MARK, createActor, createTwoSpaceFixture } from "./p7-fixture.mjs";

test("a no-space summary read returns only legacy summaries, never a space summary", () => {
  const f = createTwoSpaceFixture();
  try {
    const { ledger } = f;
    const { botId, accountId } = IDS;
    const dev = f.devThread.threadId;
    const saved = ledger.threads.upsertSummary({ threadId: dev, botId, accountId, summaryText: `研发摘要 ${MARK.devSummary}`, coveredMessageIds: ["m1"],
      coveredUntilTs: 1, spaceId: IDS.dev });
    // The write returns the space summary it just stored.
    assert.match(saved?.summaryText ?? "", new RegExp(MARK.devSummary));
    // Positive control: the space filter finds it.
    assert.match(ledger.threads.getSummary(botId, accountId, dev, { spaceId: IDS.dev })?.summaryText ?? "", new RegExp(MARK.devSummary));
    assert.equal(ledger.threads.getSummary(botId, accountId, dev), null);
    assert.equal(ledger.threads.getSummary(botId, accountId, dev, { spaceId: IDS.personal }), null);
    const legacy = ledger.threads.createThread(botId, accountId, "旧话题").threadId;
    ledger.threads.upsertSummary({ threadId: legacy, botId, accountId, summaryText: `旧摘要 ${MARK.legacyBody}`, coveredMessageIds: [], coveredUntilTs: 0 });
    assert.match(ledger.threads.getSummary(botId, accountId, legacy)?.summaryText ?? "", new RegExp(MARK.legacyBody));
    assert.equal(ledger.threads.getSummary(botId, accountId, legacy, { spaceId: IDS.dev }), null);
  } finally {
    f.close();
  }
});

test("space partitions and routed IDs reject separator and control characters", () => {
  assert.equal(spaceMemoryPartition("bot_a", "space_b"), "bot_a\u001fspace_b");
  for (const [botId, spaceId] of [["bot\u001fx", "s"], ["bot", "s\u001fother"], ["", "s"], ["bot", ""]]) {
    assert.throws(() => spaceMemoryPartition(botId, spaceId), /invalid space memory partition/);
  }
  const f = createTwoSpaceFixture();
  try {
    // Positive control, then the same actor with a zero-width character in the session.
    assert.equal(f.router.route(f.devActor.current).spaceId, IDS.dev);
    const tampered = createActor(f.devThread.threadId, { sessionId: "session_p7\u200b" });
    assert.throws(() => f.router.route(tampered.current), /scope\/denied/);
    assert.throws(() => f.router.route(f.devActor.current, { spaceId: `${IDS.personal}\u0000`, messageId: "m1" }), /scope\/denied/);
  } finally {
    f.close();
  }
});
