import assert from "node:assert/strict";
import test from "node:test";
import {
  BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH,
  BOT_CAP_DISPATCH_CONFIG, BOT_CAP_PENDING_DISPATCH, BOT_CAP_SPACES, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW,
  BOT_CAP_PRIVATE_LEGACY_LIVE, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BotError,
} from "@dsh-mobile/protocol";
import { createTaskHarness, HOST_1, HOST_2, SPACE_1, SPACE_2, makeTaskView, makeEvent, waitFor } from "./support/bot-task-harness.mjs";
import { readBotHomeSource } from "../src/store/bot-home-tasks.ts";
import { homeTaskSnapshot } from "../src/store/home-tasks.ts";
import { PRIVATE_CHAT_V2, DISPATCH_CONFIG } from "../src/chat/private-chat-variant.ts";

const signal = () => new AbortController().signal;
const read = async h => {
  await h.store.refreshDirectory();
  return await h.store.readHomeTasks(signal());
};
const cmd = makeTaskView().latestCommand;
function task(taskId, state, phase = state) {
  return makeTaskView({ taskId, state, summary: state, expiresAt: Date.now() + 60_000,
    latestCommand: { ...cmd, phase, needsVerification: false }, needsVerification: false });
}
const binding = { confirmId: "confirm-1", toolCallId: "call-1", turnId: "turn-1", argsDigest: "a".repeat(64) };
const source = { turnId: binding.turnId, threadId: "thr_main", sourceKind: "user", sourceMessageId: "message", sourceRevision: 1, requestId: "req" };
const approval = { ...binding, mode: "detached", source, title: "发送评审纪要？", target: "项目组", impact: "发给五位成员",
  risk: "将发出邮件", revision: 1, decision: "pending", execution: "not_started", needsSecondCheck: true, allowTurnGrant: false,
  updatedAt: Date.now(), expiresAt: Date.now() + 300_000 };
const pending = { ...binding, expiresAt: approval.expiresAt, revision: 1, preview: { title: "目标任务", hostName: "Mac", workspaceName: "项目",
  hostId: HOST_1, action: "create_and_send", summary: "派发到电脑", instruction: "sensitive-payload" } };
const privateCaps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL];
const privateMarkers = { privateRecords: true, privateApproval: true, threadsSummary: { activeThreadId: source.threadId, totalCount: 2 } };
const records = (cards, extra = {}) => ({ schemaVersion: 1, serverTime: Date.now(), cards, operations: [], tasks: [], snapshotRevision: 2, ...extra });

test("CET-031 two granted Bots get separate leases and identical task IDs, no chat switch or write", async t => {
  const h = await createTaskHarness(t, { handleTask: (request, reply) => {
    assert.equal(request.method, "bot/task/list");
    reply(request.args.cursor ? { items: [task("finished", "completed"), task("unproved", "completed", "accepted")], syncedAt: 500 }
      : { items: [task("running", "running"), task("waiting", "queued"), task("broken", "failed")], nextCursor: "next", syncedAt: 490 });
  } });
  const [first] = (await h.account.listBots()).value.bots;
  const another = (botId, presence) => ({ ...first, presence, bot: { ...first.bot, botId } });
  h.account.listBots = async () => ({ ok: true, value: { supported: true, bots: [first, another("review", "online"), another("away", "offline")] } });
  await h.store.refreshDirectory();
  const updates = [];
  const [rows, also] = await Promise.all([h.store.readHomeTasks(signal(), rows => updates.push(rows)), h.store.readHomeTasks(signal())]);
  assert.deepEqual(rows, also);
  assert.deepEqual(rows.map(row => row.status), ["partial", "partial", "offline"]);
  assert.deepEqual(updates[0].map(row => row.status), ["loading", "loading", "offline"]);
  assert.deepEqual(h.observedOffers.map(frame => frame.binding.botId).sort(), ["research", "review"]);
  assert.equal(new Set(h.observedOffers.map(frame => frame.binding.leaseId)).size, 2);
  assert.equal(h.store.getSnapshot().active, null);
  assert.deepEqual(h.rpcCalls.map(call => call.method), Array(4).fill("bot/task/list"));
  const snapshot = homeTaskSnapshot(rows, Date.now());
  assert.equal(snapshot.items.length, 10);
  assert.deepEqual(snapshot.items.filter(item => item.bucket === "done").map(item => item.origin.taskId), ["finished", "finished"]);
  assert.equal(snapshot.items.filter(item => item.bucket === "running").length, 2);
  assert.equal(snapshot.items.filter(item => item.todoKind === "check").length, 4);
  assert.equal(snapshot.items.filter(item => item.bucket === "waiting").length, 2);
  const item = snapshot.items[0];
  assert.equal(h.store.prepareHomeTask({ ...item }), false, "a reconstructed row isn't a live reference");
  assert.equal(h.store.prepareHomeTask(item), true);
  assert.equal(h.store.prepareHomeTask(item), false, "double-tap");
  assert.equal(h.store.takeHomeTask(item.origin.nodeId, "away"), undefined);
  h.bumpGeneration();
  assert.equal(h.store.prepareHomeTask(item), false);
  await waitFor(() => h.activeSockets.size === 0);
});

test("CET-031 authorized managed detail is reopened by task + attempt and rejects a changed binding", async t => {
  let detail = task("task_1", "completed");
  const h = await createTaskHarness(t, { handleTask: ({ method }, reply, reject) => {
    switch (method) {
      case "bot/dsh/connection": return reply({ botEnabled: true, hosts: [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, online: true }] });
      case "bot/task/list": return reply({ items: [task("task_1", "completed")], syncedAt: 2000 });
      case "bot/task/get": return reply({ task: detail, commands: [detail.latestCommand], pendingHints: [], files: [], syncedAt: 2000 });
      case "bot/task/events": return reply({ taskId: detail.taskId, revision: 2, events: [makeEvent(1)], nextSeq: 1, hasMore: false, resetRequired: false, syncedAt: 2000 });
      case "bot/task/context/read": return reply({ items: [], digest: "a".repeat(64), revision: 1, deniedActions: [] });
      default: return reject("protocol/unknown-method", method);
    }
  } });
  const [row] = await read(h);
  assert.equal(h.store.prepareHomeTask(row.items[0]), true);
  const target = h.store.takeHomeTask(h.nodeId, h.botId);
  await h.store.openBot(h.nodeId, h.botId);
  assert.equal(await h.store.locateHomeTask(target, signal()), true);
  assert.equal(h.store.getSnapshot().active.tasks.detail.taskId, "task_1");
  h.store.closeTaskDetail();
  detail = { ...detail, bindingRevision: 2 };
  assert.equal(await h.store.locateHomeTask(target, signal()), false);
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);
  assert.ok(!h.rpcCalls.some(call => /send|respond|decide|status|command\/get/.test(call.method)));
});

test("CET-031 independent read doesn't retire an open chat, even on cancellation and logout", async t => {
  const h = await createTaskHarness(t, { handleTask: (_, reply) => reply({ items: [], syncedAt: 2000 }) });
  await h.store.refreshDirectory();
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active.tasks.loaded);
  const live = h.store.getSnapshot().active.context;
  let pendingRead;
  h.setTaskHandler((_, reply) => { pendingRead = () => reply({ items: [task("late", "running")], syncedAt: 2001 }); });
  const controller = new AbortController();
  const cancelled = h.store.readHomeTasks(controller.signal);
  await waitFor(() => !!pendingRead);
  controller.abort();
  assert.deepEqual(await cancelled, []);
  assert.equal(h.store.getSnapshot().active.context, live);
  await waitFor(() => h.activeSockets.size === 1);
  pendingRead = undefined;
  const obsolete = h.store.readHomeTasks(signal());
  await waitFor(() => !!pendingRead);
  h.replaceLogin();
  pendingRead();
  assert.deepEqual(await obsolete, []);
  assert.equal(h.store.homeTaskScope(), "");
});

test("CET-031 a mismatched space or stale cursor cannot leak earlier pages", async t => {
  const h = await createTaskHarness(t, { handleTask: ({ args }, reply) => reply(args.cursor
    ? { items: [makeTaskView({ spaceId: SPACE_2 })], syncedAt: 2000 }
    : { items: [makeTaskView()], nextCursor: "second", syncedAt: 2000 }) });
  const [badSpace] = await read(h);
  assert.equal(badSpace.status, "unavailable");
  assert.deepEqual(badSpace.items, []);
  h.setTaskHandler((_, reply) => reply({ items: [makeTaskView()], nextCursor: "stale", syncedAt: 2000 }));
  const [stale] = await read(h);
  assert.equal(stale.status, "unavailable");
  assert.deepEqual(stale.items, []);
  h.setGrantEpoch(9);
  const [changed] = await h.store.readHomeTasks(signal());
  assert.equal(changed.status, "unavailable");
  assert.equal(h.observedOffers.length, 2);
});

test("CET-031 private decisions use original card, no response, no automatic replay", { skip: !PRIVATE_CHAT_V2 }, async t => {
  let card = approval;
  const h = await createTaskHarness(t, { caps: privateCaps, markers: privateMarkers,
    handle(frame, reply) {
      if (frame.method === "bot/private/records") reply(records([approval, { ...approval, confirmId: "expired", expiresAt: 1 }]));
      else if (frame.method === "bot/private/card") reply({ schemaVersion: 1, card, details: [], complete: true });
      else return false;
      return true;
    },
  });
  const [row] = await read(h);
  assert.equal(row.items.length, 1);
  assert.equal(row.items[0].todoKind, "approval");
  assert.equal(h.store.prepareHomeTask(row.items[0]), true);
  const target = h.store.takeHomeTask(h.nodeId, h.botId);
  await h.store.openBot(h.nodeId, h.botId);
  assert.equal(await h.store.locateHomeTask(target, signal()), true);
  card = { ...approval, revision: 2, toolCallId: "another" };
  assert.equal(await h.store.locateHomeTask(target, signal()), false);
  assert.ok(!h.rpcCalls.some(call => /send|respond|decide/.test(call.method)));
});

test("CET-031 lost receipt stays locked through home and reconnect, using only original operation for lookup", { skip: !PRIVATE_CHAT_V2 }, async t => {
  const h = await createTaskHarness(t, { caps: privateCaps, markers: privateMarkers,
    handle({ method }, reply, reject) {
      if (method === "bot/private/records") reply(records([approval]));
      else if (method === "bot/private/card") reply({ schemaVersion: 1, card: approval, details: [], complete: true });
      else if (method === "bot/private/decide") reject("transport/internal", "missing receipt");
      else if (method === "bot/private/lookup") reply({ schemaVersion: 1, state: "unknown" });
      else return false;
      return true;
    },
  });
  const calls = method => h.rpcCalls.filter(call => call.method === method);
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.privateCards?.length);
  const { card } = await h.store.loadPrivateCard(approval.confirmId);
  await Promise.all([true, false].map(approved => h.store.decidePrivateCard(card, { approved })));
  await waitFor(() => calls("bot/private/lookup").length);
  h.store.closeBot();
  const [row] = await read(h);
  assert.equal(row.items[0].todoKind, "check");
  assert.equal(h.store.prepareHomeTask(row.items[0]), true);
  const target = h.store.takeHomeTask(h.nodeId, h.botId);
  await h.store.openBot(h.nodeId, h.botId);
  assert.equal(await h.store.locateHomeTask(target, signal()), true);
  const active = h.store.getSnapshot().active;
  assert.deepEqual(active.privateChecking, [card.confirmId]);
  assert.equal(await h.store.decidePrivateCard(active.privateCards[0], { approved: false }), false);
  assert.equal(calls("bot/private/decide").length, 1);
  assert.ok(calls("bot/private/lookup").length >= 2);
  assert.ok(calls("bot/private/lookup").every(call => call.args.operationId === calls("bot/private/decide")[0].args.operationId));
});

function projection(context, rpc, checking = []) {
  return readBotHomeSource({ conn: { context: { botId: "b", accountId: "acc", nodeId: "n", threadId: source.threadId,
    bindingId: "binding", authEpoch: { botGrant: 1 }, policyExpiresAt: 5000, leaseExpiresAt: 5000,
    pendingConfirmations: [], ...privateMarkers, ...context }, rpc }, now: () => 1_000, signal: signal(), current: () => true,
    checking: new Set(checking), entry: { nodeId: "n", bot: { botId: "b", displayName: "Bot" }, grantEpoch: 1 } });
}

test("CET-031 live and records share one request, no fallback across foreign topics or denied task pages", { skip: !PRIVATE_CHAT_V2 }, async () => {
  const context = { negotiatedCaps: [...privateCaps, BOT_CAP_PRIVATE_LEGACY_LIVE, BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW],
    dshDispatch: true, tasks: true, tasksView: true, managedSkillSpaceId: SPACE_1,
    activeTurn: { threadId: source.threadId, turnId: source.turnId, status: "awaiting_confirmation" },
    pendingConfirmations: [{ ...binding, legacyLive: true, toolName: "tool", title: "旧卡", summary: "说明", createdAt: 1, expiresAt: 4000 }] };
  const rpc = async (method, args) => {
    if (method === "bot/private/records") return records([{ ...approval, mode: "live" }]);
    if (method === "bot/task/list" && !args.cursor) return { items: [makeTaskView()], nextCursor: "more", syncedAt: 1000 };
    if (method === "bot/task/list" && args.cursor === "more") throw new BotError("permission/denied");
    assert.fail(method);
  };
  const { result, targets } = await projection(context, rpc);
  assert.deepEqual(result.items.map(item => item.title), [approval.title]);
  assert.equal(targets.get(result.items[0].key).link.kind, "card");
  await assert.rejects(projection({ ...context, threadId: "main:other:acc" }, rpc), { code: "permission/denied" });
});

test("CET-031 dedup requires the same original decision and keeps unresolved operations locked", { skip: !PRIVATE_CHAT_V2 }, async () => {
  const context = { negotiatedCaps: [...privateCaps, BOT_CAP_DSH_DISPATCH, BOT_CAP_PENDING_DISPATCH, BOT_CAP_SPACES],
    pendingDispatch: true, spaces: true, dshDispatch: true };
  const confirm = { ...approval, source: { ...source, spaceId: SPACE_1 } };
  const rpc = async method => {
    if (method === "bot/space/list") return { items: [{ spaceId: SPACE_1, kind: "personal", revision: 1, egress: false, labelRevision: 0 }] };
    if (method === "bot/private/records") return records([confirm, { ...confirm, confirmId: "other" }]);
    if (method === "bot/dispatch/pending") return { items: [pending] };
    assert.fail(method);
  };
  const { result } = await projection(context, rpc, [confirm.confirmId]);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].todoKind, "check");
  assert.equal(result.items[0].origin.spaceId, SPACE_1);
  assert.equal(result.items[1].todoKind, "approval");
  assert.doesNotMatch(JSON.stringify(result), /sensitive-payload|argsDigest/);
  await assert.rejects(projection(context, method => method === "bot/dispatch/pending"
    ? { items: [{ ...pending, turnId: "changed" }] } : rpc(method)), { code: "protocol/bad-frame" });
});

const attempt = { dispatchId: "dp", attemptId: "a1", sendRequestId: `bot_${"0".repeat(32)}`, source,
    target: { hostId: HOST_1, workspaceId: "w", route: "ordinary", mode: "continue", sessionId: "s" },
    boundSessionId: "s", taskId: "task", runId: "run", revision: 1, title: "同名", hostName: "Mac", workspaceName: "Cetus",
    origin: "session", statusText: "已受理", actualTruncated: false,
    requested: { provider: "openai", model: "model", effortMode: "explicit", reasoningEffort: "high" },
    delivery: "accepted", result: "running", verification: "matched", freshness: "current", updatedAt: 5000, files: [],
    canOpenWorkbench: true, progress: { treeId: "tree", sourceRevision: 2, observedAt: 3000, weightedProgress: 6400, leaves: { done: 3, total: 5 } } };

test("CET-031 dispatch inspection binds the original session and workspace before expanding the receipt", { skip: !DISPATCH_CONFIG }, async t => {
  let detail = attempt;
  const h = await createTaskHarness(t, { caps: [...privateCaps, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    markers: { ...privateMarkers, dshDispatch: true, dispatchConfig: true },
    handle({ method }, reply) {
      if (method === "bot/private/records") reply(records([], { tasks: [attempt] }));
      else if (method === "bot/dispatch/inspect") reply({ schemaVersion: 1, task: detail });
      else if (method === "bot/dsh/connection") reply({ botEnabled: true, hosts: [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, online: true }] });
      else return false;
      return true;
    },
  });
  const [row] = await read(h);
  assert.equal(row.items.length, 1);
  assert.equal(h.store.prepareHomeTask(row.items[0]), true);
  const target = h.store.takeHomeTask(h.nodeId, h.botId);
  await h.store.openBot(h.nodeId, h.botId);
  detail = { ...attempt, revision: 2, boundSessionId: "other", target: { ...attempt.target, sessionId: "other" } };
  assert.equal(await h.store.locateHomeTask(target, signal()), false);
  assert.deepEqual(h.store.privateDispatch.getSnapshot().expandedTaskIds, []);
  detail = { ...attempt, revision: 2 };
  assert.equal(await h.store.locateHomeTask(target, signal()), true);
  assert.deepEqual(h.store.privateDispatch.getSnapshot().expandedTaskIds, [attempt.attemptId]);
  assert.ok(!h.rpcCalls.some(call => /send|respond|decide|confirm|prepare/.test(call.method)));
});

test("B04 同连接撤权只退役指定电脑入口，切题、断线、换登录清除旧任务和文件", { skip: !DISPATCH_CONFIG }, async t => {
  const task = { ...attempt, workbenchRef: "wb_a1", files: [{ ref: "file", name: "report.md" }] };
  const tasks = [task, { ...task, attemptId: "a2", target: { ...task.target, hostId: HOST_2 } }];
  let hosts = [HOST_1, HOST_2], retry, current, denied = false;
  const h = await createTaskHarness(t, { caps: [...privateCaps, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    markers: { ...privateMarkers, dshDispatch: true, dispatchConfig: true }, handle({ method, args }, reply, reject) {
      if (method === "bot/private/records") reply(records([], { tasks: args.threadId === source.threadId ? tasks : [] }));
      else if (method === "bot/dsh/connection" && denied) reject("permission/denied", "当前账号无权访问");
      else if (method === "bot/dsh/connection") reply({ botEnabled: true, hosts: hosts.map(hostId => ({ hostId, displayName: "Mac", displayAlias: null, online: true })) });
      else if (method === "bot/private/resolve") reply({ schemaVersion: 1, kind: "file", hostId: HOST_1, sessionId: "s", name: "report.md", seq: 10, index: 0 });
      else return false;
      return true;
    } });
  const { store } = h, active = () => store.getSnapshot().active, rows = () => store.privateDispatch.getSnapshot().tasks;
  const readHosts = () => store.dshConnection(active().context, { action: "list" });
  await store.openBot(h.nodeId, h.botId);
  await waitFor(() => rows().a1 && active().threads.length === 2);
  await readHosts();
  store.setPrivateDispatchHandlers({ onOpenFile: (_, again, valid) => { retry = again; current = valid; } });
  await store.privateDispatch.resolveFile(task.dispatchId, task.attemptId, "file");
  assert.equal(current(), true);
  hosts = [HOST_2];
  await readHosts();
  await store.refreshPrivateRecords();
  assert.equal(rows().a1.canOpenWorkbench, false);
  assert.deepEqual(rows().a1.files, []);
  assert.deepEqual(rows().a2.files, task.files);
  hosts = [HOST_1, HOST_2];
  await readHosts();
  assert.deepEqual(rows().a1.files, []);
  await store.refreshPrivateRecords();
  assert.deepEqual(rows().a1.files, task.files);
  assert.equal(current(), false);
  await retry();
  assert.equal(h.rpcCalls.filter(c => c.method === "bot/private/resolve").length, 1);
  denied = true;
  await assert.rejects(readHosts(), { code: "permission/denied" });
  assert.deepEqual(rows().a1.files, []);
  assert.deepEqual(rows().a2.files, []);
  denied = false;
  await readHosts();
  assert.deepEqual(rows().a1.files, []);
  await store.selectThread("thr_second");
  assert.deepEqual(rows(), {});
  await store.selectThread(source.threadId);
  await store.refreshPrivateRecords();
  assert.ok(rows().a1);
  h.dropSockets();
  await waitFor(() => active().connectionState === "offline");
  assert.deepEqual(rows(), {});
  await store.reconnectActive();
  await store.refreshPrivateRecords();
  assert.ok(rows().a1);
  h.replaceLogin();
  store.syncSession();
  assert.deepEqual(rows(), {});
  assert.ok(h.rpcCalls.every(c => !/send|decide|confirm/.test(c.method)));
});

test("CET-031 / B04 普通派发只认本轮成功，等待核对，保留权重和明确暂停", { skip: !DISPATCH_CONFIG }, async () => {
  const tasks = [attempt, { ...attempt, attemptId: "a2", result: "turn_end" },
    { ...attempt, attemptId: "a3", result: "paused" }, { ...attempt, attemptId: "a4", result: "succeeded", evidenceRef: "evidence" },
    { ...attempt, attemptId: "a5", verification: "pending" }, { ...attempt, attemptId: "hidden", canOpenWorkbench: false }];
  const { result } = await projection({ negotiatedCaps: [...privateCaps, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    dshDispatch: true, dispatchConfig: true }, () => records([], { tasks: tasks.map(task => ({ ...task, statusText: "已完成（证据已核实）" })) }));
  assert.equal(new Set(result.items.map(item => item.key)).size, 5);
  assert.deepEqual(result.items.map(item => item.bucket), ["running", "todo", "paused", "todo", "running"]);
  assert.equal(result.items[3].todoKind, "check");
  assert.match(result.items[3].state, /本轮执行成功.*整项任务待核实/);
  assert.doesNotMatch(JSON.stringify(result), /已完成|证据已核实/);
  assert.deepEqual(result.items.map(item => item.progressBps), [6400, undefined, undefined, undefined, undefined]);
});

test("B04 旧节点跨页的取消、受理、断线和失败不采用旧状态文字或已结束步骤", { skip: !DISPATCH_CONFIG }, async () => {
  const context = { negotiatedCaps: [...privateCaps, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG], dshDispatch: true, dispatchConfig: true };
  const tasks = [{ result: "cancelled", statusText: "已取消，未投递" }, { result: "cancelled", delivery: "queued", statusText: "已入队，等待电脑受理" },
    { result: "pending" }, { result: "succeeded", freshness: "offline", evidenceRef: "e" }, { result: "failed" }, { result: "unknown" }]
    .map((fields, i) => ({ ...attempt, attemptId: `att_${i}`, statusText: "已完成", progress: { ...attempt.progress, stage: "旧步骤" }, ...fields }));
  const { result } = await projection(context, (_, args) => records([], args.cursor ? { tasks: tasks.slice(2) } : { tasks: tasks.slice(0, 2), nextCursor: "page2" }));
  assert.deepEqual(result.items.map(item => item.bucket), ["todo", "todo", "waiting", "todo", "todo", "todo"]);
  assert.deepEqual(result.items.map(item => item.state), ["电脑已受理 · 本轮已取消", "等待项已取消", "电脑已受理，等待执行", "状态待核实", "执行失败", "结果待核实"]);
  assert.doesNotMatch(JSON.stringify(result), /已完成|旧步骤|未投递|已入队/);
});

test("CET-031 across is scoped to an authorized Bot, ignores unrelated and unverified results", async () => {
  const goal = { goalId: "g", title: "结果", revision: 1, originThreadId: "t:b:acc:12345678", updatedAt: 100, completedAt: 100, hold: false };
  const context = { negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW],
    dshDispatch: true, coordView: true, coordTopics: true };
  const { result } = await projection(context, (method, args) => {
    assert.equal(method, "bot/coord/list");
    assert.equal(args.across, true);
    return { goals: [goal, { ...goal, goalId: "h", originThreadId: "t:other:acc:12345678" }], syncedAt: 1000 };
  });
  assert.deepEqual(result.items.map(item => item.origin.itemId), ["g"]);
  assert.equal(result.items[0].bucket, "done");
  assert.equal(result.status, "partial");
  const noCaps = await projection({ negotiatedCaps: context.negotiatedCaps, coordTopics: undefined }, method => assert.fail(method));
  assert.deepEqual(noCaps.result.items, []);
});
