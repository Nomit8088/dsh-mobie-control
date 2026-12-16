// P7 transfer → P6 Notion writer end to end: the real BotSpaceTransfers state machine on a temporary
// ledger, the knowledge service as trusted root source and writer, the in-memory Notion upstream.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BotLedger, BotSpaceRouter, BotSpaceTransfers, redactTransferText } from "../lib/index.js";
import { IDS, serviceFixture } from "./knowledge-service-fixture.mjs";

const EXCERPT = "排查方法：先看网关日志 ZQXKBEXC，再按顺序重启。";

async function setup(t, { records = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-kb-transfer-"));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const f = await serviceFixture(t, { obsidian: false,
    extra: records ? { transferRecords: { get: id => ledger.spaceTransfers.get(id) } } : {} });
  // Personal space: Notion with write. Development space: egress allowed.
  f.grants.spaces[IDS.dev].resources = [];
  const router = new BotSpaceRouter({ store: ledger.spaces, threads: ledger.threads,
    policy: (accountId, botId) => accountId === IDS.accountId && botId === IDS.botId ? f.derive() : undefined });
  const thread = ledger.threads.createThread(IDS.botId, IDS.accountId, "研发");
  const state = { loggedIn: true };
  const actor = () => state.loggedIn ? { platformId: IDS.platformId, nodeId: IDS.nodeId, accountId: IDS.accountId, botId: IDS.botId,
    threadId: thread.threadId, sessionId: "login_kb_1", private: true, capability: true, connectors: true } : undefined;
  router.bindThread(actor, IDS.dev);
  ledger.threads.indexHistoryMessages(IDS.botId, IDS.accountId, thread.threadId, [
    { messageId: "msg_kb_1", role: "user", content: `${EXCERPT}\n内部地址 10.2.3.4 与 https://ops.example.com`, createdAt: 1 },
  ], 1, { spaceId: IDS.dev, contextId: thread.threadId });
  const transfers = new BotSpaceTransfers({ store: ledger.spaceTransfers, router, threads: ledger.threads,
    now: () => f.clock.now, targetRoots: target => f.service.transferRoots(target) });
  await f.apply();
  await f.connectNotion(["root-a"]);
  const approve = async (rootRef = "root-a") => {
    const prepared = transfers.prepare(actor, { sourceRefs: [{ messageId: "msg_kb_1" }], toSpaceId: IDS.personal,
      targetRef: { libraryId: IDS.notionLib, rootRef }, title: "排查方法" });
    const confirmed = transfers.confirm(actor, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
    return { prepared, approvedRef: confirmed.approvedRef };
  };
  return { f, ledger, transfers, actor, state, approve };
}

for (const records of [true, false]) {
  test(`approved transfer writes exactly the preview once (${records ? "transfer records" : "unique target"})`, async t => {
    const { f, transfers, actor, approve } = await setup(t, { records });
    const { prepared, approvedRef } = await approve();
    assert.equal(prepared.preview.text, redactTransferText(`${EXCERPT}\n内部地址 10.2.3.4 与 https://ops.example.com`));
    const written = await transfers.consume(actor, approvedRef, f.service.transferWriter());
    assert.equal(written.state, "written");
    assert.deepEqual(f.notion.calls.create, [{ parentId: "root-a", title: prepared.preview.title, text: prepared.preview.text }]);
    assert.ok(!JSON.stringify(f.notion.calls.create).match(/10\.2\.3\.4|ops\.example/));
    await assert.rejects(transfers.consume(actor, approvedRef, f.service.transferWriter()), /already used/);
    assert.equal(f.notion.calls.create.length, 1);
  });
}

test("target root deselected or connection revoked after approval: invalidated, nothing written, no other library", async t => {
  const { f, transfers, actor, approve } = await setup(t);
  const first = await approve();
  const view = (await f.call("bot/knowledge/list", IDS.personal)).items[0];
  await f.call("bot/knowledge/roots/select", IDS.personal, { libraryId: IDS.notionLib, rootIds: ["root-b"], expectedRevision: view.revision });
  await assert.rejects(transfers.consume(actor, first.approvedRef, f.service.transferWriter()), { code: "permission/denied" });
  assert.equal(transfers.store.byApprovedRef(first.approvedRef).state, "invalidated");

  // Root `root-b` is bound now; revoke the upstream connection after approval.
  const second = await approve("root-b");
  await f.call("bot/knowledge/connection", IDS.personal, { libraryId: IDS.notionLib, action: "disconnect" });
  await assert.rejects(transfers.consume(actor, second.approvedRef, f.service.transferWriter()), { code: "permission/denied" });
  assert.equal(f.notion.calls.create.length, 0);
  // Nothing falls back: no roots, no writer target.
  assert.equal(f.service.transferRoots({ platformId: IDS.platformId, nodeId: IDS.nodeId, accountId: IDS.accountId, botId: IDS.botId,
    spaceId: IDS.personal, libraryId: IDS.notionLib }), undefined);
});
