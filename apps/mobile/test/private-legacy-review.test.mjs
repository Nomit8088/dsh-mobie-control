import assert from "node:assert/strict";
import test from "node:test";
import * as p from "@dsh-mobile/protocol";

process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = "1";
const { createTaskHarness, waitFor } = await import("./support/bot-task-harness.mjs");
const { mount } = await import("./p5-loop-ui.mjs");
const threadId = "thr_main", turnId = "turn_mixed", confirmId = "cf_mixed";
const identity = { turnId, confirmId, toolCallId: "tool_1", argsDigest: "a".repeat(64) };

test("V3 私聊旧端电脑审批在 Store 复核命令完整性，不能批准缺失或截断内容，仍可拒绝", async t => {
  const h = await createTaskHarness(t, {
    caps: [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_COMPUTER, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_PRIVATE_APPROVAL, p.BOT_CAP_PRIVATE_LEGACY_LIVE],
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 2 }, privateRecords: true, privateApproval: true,
      computer: { enabled: true, daemonOnline: true, displayReady: true, screenLocked: false, tccReady: true, execEnabled: true,
        controlMode: "idle", display: { width: 1280, height: 800 } } },
  });
  const previews = [{}, { command: "" }, { command: "npm run…" }, { command: "npm run... " }, { bin: "npm", args: ["run", "test…"] },
    { command: "npm run test", cwd: "~/pro..." }, { command: "npm run test" }];
  const pendingConfirmations = previews.map((argsPreview, i) => ({ ...identity, confirmId: `cf_${i}`, toolCallId: `call_${i}`,
    toolName: "bot_computer_exec", title: "运行电脑命令", summary: "工作区测试", argsPreview,
    createdAt: Date.now(), expiresAt: Date.now() + 120000, legacyLive: true }));
  h.setHandler(({ method, args }, reply) => {
    if (method === "bot/private/records") reply({ schemaVersion: 1, snapshotRevision: 2, serverTime: Date.now(), tasks: [], cards: [], operations: [] });
    else if (method === "bot/turn/subscribe") reply({ turnId, active: true, gap: false, lastSeq: 2, pendingConfirmations });
    else if (method === "bot/confirm/respond") reply({ accepted: true, confirmId: args.confirmId });
    else return false;
    return true;
  });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  await waitFor(() => active()?.privateCards && active().threads.length === 2);
  [...h.activeSockets][0].send(JSON.stringify({ t: "bot/turn/started", requestId: "r1", startedAt: Date.now(), model: "deepseek-chat", threadId, turnId, seq: 1 }));
  await waitFor(() => active()?.streaming?.turnId === turnId);
  await h.store.reconnectActive();
  await waitFor(() => active()?.pendingConfirmations.length === previews.length);
  for (const c of pendingConfirmations.slice(0, -1)) {
    assert.equal(await h.store.respondConfirmation(c.confirmId, { approved: true }), false);
    assert.equal(await h.store.respondConfirmation(c.confirmId, { approved: false }), true);
  }
  assert.equal(await h.store.respondConfirmation(pendingConfirmations.at(-1).confirmId, { approved: true }), true);
  assert.deepEqual(h.rpcCalls.filter(call => call.method === "bot/confirm/respond").map(c => c.args.decision.approved),
    [false, false, false, false, false, false, true]);
});

for (const scenario of ["private", "legacy", "unnegotiated", "login changed", "lost reply"]) test(`R6 private subscriber accepts only proven legacy confirmations (${scenario})`, async t => {
  const caps = [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_PRIVATE_APPROVAL];
  if (scenario !== "unnegotiated") caps.push(p.BOT_CAP_PRIVATE_LEGACY_LIVE);
  const h = await createTaskHarness(t, { caps,
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 2 }, privateRecords: true, privateApproval: true } });
  const active = () => h.store.getSnapshot().active;
  const confirmation = { ...identity, toolName: "bot_browser_download", title: "下载", summary: "下载文件",
    argsPreview: { url: "https://example.org/files" }, createdAt: Date.now(), expiresAt: Date.now() + 120000,
    ...(scenario !== "private" && { legacyLive: true }) };
  let fail = false;
  h.setHandler(({ method }, reply, reject) => {
    if (method === "bot/private/records") reply(fail ? {} : { schemaVersion: 1, snapshotRevision: 2, serverTime: Date.now(), tasks: [], cards: [], operations: [] });
    else if (method === "bot/turn/subscribe") reply({ turnId, active: true, gap: false, lastSeq: 2, pendingConfirmations: [confirmation] });
    else if (method === "bot/confirm/respond" && scenario === "lost reply") reject("transport/internal", "reply lost");
    else if (method === "bot/confirm/respond") reply({ accepted: true, confirmId });
    else return false;
    return true;
  });
  await h.store.openBot(h.nodeId, h.botId);
  assert.ok(h.observedOffers[0].caps.includes(p.BOT_CAP_PRIVATE_LEGACY_LIVE));
  await waitFor(() => active()?.privateCards && active().threads.length === 2);
  const ws = [...h.activeSockets][0];
  ws.send(JSON.stringify({ t: "bot/turn/started", requestId: "r1", startedAt: Date.now(), model: "deepseek-chat", threadId, turnId, seq: 1 }));
  await waitFor(() => active()?.streaming?.turnId === turnId);
  await h.store.reconnectActive();
  await waitFor(() => active()?.pendingConfirmations.length === 1);
  assert.equal(h.store.isApprovalInThread(turnId, threadId), true);
  assert.equal(h.store.isApprovalInThread(turnId, "thr_other"), false);
  await h.store.refreshPrivateRecords();
  const ui = mount({ ...h, active, variant: true });
  const rows = () => ui.get("FlatList").props.data.filter(row => row.kind === "confirmation");
  assert.equal(rows().length, Number(["legacy", "login changed", "lost reply"].includes(scenario)));
  if (scenario === "lost reply") {
    assert.equal(await h.store.respondConfirmation(confirmId, { approved: false }), false);
    assert.ok(active().pendingConfirmations[0].error);
    assert.equal(await h.store.respondConfirmation(confirmId, { approved: true }), false);
  } else if (scenario === "login changed") {
    h.replaceLogin();
    assert.equal(await h.store.respondConfirmation(confirmId, { approved: false }), false);
  } else if (scenario === "legacy") {
    const list = ui.get("FlatList").props;
    const [item] = rows();
    const card = list.renderItem({ item, index: list.data.indexOf(item) }).props.children;
    assert.equal(card.type, "BotConfirmationCard");
    assert.equal(card.props.answerable, true);
    card.props.onRespond({ approved: false });
    await waitFor(() => active().pendingConfirmations.length === 0);
    assert.equal(rows().length, 0);
  } else {
    assert.equal(await h.store.respondConfirmation(confirmId, { approved: true }), false);
    fail = true;
    await h.store.refreshPrivateRecords();
    assert.equal(rows().length, 0);
    assert.equal(await h.store.respondConfirmation(confirmId, { approved: false }), false);
  }
  assert.deepEqual(h.rpcCalls.filter(call => call.method === "bot/confirm/respond").map(call => call.args),
    scenario === "legacy" || scenario === "lost reply" ? [{ ...identity, decision: { approved: false } }] : []);
});
