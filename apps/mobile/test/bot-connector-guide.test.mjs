import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_CLI_CONNECTORS, BOT_CAP_CORE, encodeBotFrame } from "@dsh-mobile/protocol";
import { connectorGuide, requestedConnector } from "../src/store/bot-connector-guide.ts";
import { createTaskHarness, waitFor } from "./support/bot-task-harness.mjs";

test("T19 only explicit requests qualify, ignoring knowledge, quotes, instructions and reminders", () => {
  for (const text of ["飞书是什么", "你能查飞书消息吗", "怎么查飞书消息", "不要查飞书消息", "‘看看我的飞书新消息’", "> 查飞书消息", "翻译：查飞书消息", "查飞书消息\n示例", "每天查飞书消息", "看看我的飞书新消息是什么意思？"])
    assert.equal(requestedConnector(text), null, text);
  for (const text of ["查飞书消息", "看看我的飞书新消息", "请帮我查一下飞书里最近的消息", "查看飞书未读消息。"])
    assert.deepEqual(requestedConnector(text), { connector: "feishu" }, text);
  assert.deepEqual(requestedConnector("看看我的 Gmail 邮件"), { connector: "google", service: "gmail" });
});

test("T19 only this phone's live completed send can supply the guide, regardless of old node hints", async t => {
  const h = await createTaskHarness(t, { caps: [BOT_CAP_CORE, BOT_CAP_CLI_CONNECTORS], markers: { cliConnectors: { feishu: true } },
    history: () => [{ messageId: "old", role: "assistant", text: "旧回复", createdAt: 10, connectorHints: ["feishu"] }] });
  let connection = null;
  h.setHandler(({ method }, reply) => {
    if (method === "bot/turn/send") reply({ turnId: "turn_a", status: "started" });
    else if (method === "bot/cli/connection") reply({ action: "view", connection });
    else return false;
    return true;
  });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  const push = (id, requestId) => [...h.activeSockets][0].send(encodeBotFrame({ t: "bot/turn/terminal", turnId: id, requestId,
    threadId: "thr_main", seq: 1, status: "completed", text: "完成", assistantMessageId: `msg_${id}`, finishedAt: Date.now(), connectorHints: ["github"] }));
  assert.equal(active().messages[0].connectorHints, undefined);
  push("scheduled", "req_schedule");
  await waitFor(() => active().completedTurnId === "scheduled");
  assert.equal(active().connectorRequest, null);
  assert.equal((await h.store.sendMessage("看看我的飞书新消息")).ok, true);
  push("turn_a", active().inFlightRequest.requestId);
  await waitFor(() => active().completedTurnId === "turn_a");
  const request = active().connectorRequest;
  assert.equal(request.connector, "feishu");
  assert.equal(request.messageId, "msg_turn_a");
  assert.equal(active().messages.at(-1).connectorHints, undefined);
  const guide = () => connectorGuide(h.store, request.context, request, new AbortController().signal);
  assert.equal(await guide(), "去连接");
  connection = { connector: "feishu", label: "test", revision: 1, state: "connected", enabledForBot: false };
  assert.equal(await guide(), null);
  connection.enabledForBot = true;
  assert.equal(await guide(), null);
  await h.store.reconnectActive();
  assert.equal(active().connectorRequest, null);
  assert.equal(await guide(), null);
  assert.equal(h.rpcCalls.filter(c => c.method === "bot/turn/send").length, 1);
  assert.deepEqual(h.rpcCalls.filter(c => c.method === "bot/cli/connection").map(c => c.args), Array(3).fill({ action: "view", connector: "feishu" }));
});

test("connector guide checks the account policy across pages without querying the current Bot", async () => {
  const calls = [];
  const context = { botId: "support" };
  const row = { target: { app: "google", instance: "default" }, service: "gmail", connection: "connected",
    policy: { actions: [] }, blocked: true, blockedBy: "both" };
  const store = {
    isCurrentGoogleConnection: () => true,
    isCurrentConnectorAccess: () => true,
    connectorAccess: async (_, input) => {
      calls.push(input);
      return { action: "list", snapshotRevision: "r", ...(input.cursor ? { items: [row] } : { items: [], nextCursor: "next" }) };
    },
  };
  const guide = () => connectorGuide(store, context, { connector: "google", service: "gmail" }, new AbortController().signal);
  assert.equal(await guide(), "连接设置");
  row.policy.actions = ["read"];
  assert.equal(await guide(), null);
  row.connection = "reauthorize";
  assert.equal(await guide(), "重新连接");
  assert.equal(calls.length, 6);
  assert.ok(calls.every(input => input.view === "apps" && !("botId" in input)));
});

test("T19 fail closed on missing marker, denial, stale and cancelled responses, generic settings on timeout", async () => {
  const request = { connector: "feishu" }, context = { cliConnectors: { feishu: true } };
  let granted = false, calls = 0, code;
  const store = { isCurrentCliConnection: () => granted, cliConnection: async () => {
    calls++;
    if (code) throw Object.assign(new Error(), { code });
    return { action: "view", connection: null };
  } };
  const controller = new AbortController();
  const read = (ctx = context) => connectorGuide(store, ctx, request, controller.signal);
  assert.equal(await read(), null);
  granted = true;
  assert.equal(await read({}), null);
  assert.equal(calls, 0);
  code = "permission/denied";
  assert.equal(await read(), null);
  code = "transport/idle-timeout";
  assert.equal(await read(), "连接设置");
  code = null;
  const stale = read();
  granted = false;
  assert.equal(await stale, null);
  granted = true;
  const cancelled = read();
  controller.abort();
  assert.equal(await cancelled, null);
});
