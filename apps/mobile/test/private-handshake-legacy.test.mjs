import assert from "node:assert/strict";
import { test } from "node:test";
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL } from "@dsh-mobile/protocol";

process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = "0";
const { connectBotSession, supportsBotPrivateApproval, supportsBotPrivateRecords } = await import("../src/transport/bot-connection.ts");
const { createTaskHarness, sampleTrustedTime } = await import("./support/bot-task-harness.mjs");

test("A08 disabled variant omits private caps in the signed offer and ignores unsolicited markers", async t => {
  const threadId = "thr_main";
  const h = await createTaskHarness(t, {
    caps: [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL],
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 1 }, privateRecords: true, privateApproval: true },
  });
  const { value } = await h.account.connectBot(h);
  const handle = await connectBotSession({
    ...value, crypto: h.crypto, publicTransport: h.publicTransport, time: sampleTrustedTime,
    generation: h.account.currentGeneration(), isCurrent: () => true,
    onPush: () => assert.fail("unexpected push"), onClosed: () => {}, heartbeatIntervalMs: 0,
  });
  t.after(() => handle.close());
  for (const cap of [BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL]) assert.equal(h.observedOffers[0].caps.includes(cap), false);
  assert.equal(supportsBotPrivateRecords(handle.context), false);
  assert.equal(supportsBotPrivateApproval(handle.context), false);
  await assert.rejects(handle.rpc("bot/private/records", { schemaVersion: 1, threadId, filter: "all" }), { code: "capability/unavailable" });
  assert.deepEqual(h.rpcCalls, []);
});
