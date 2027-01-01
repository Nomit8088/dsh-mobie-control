import assert from "node:assert/strict";
import test from "node:test";
import * as p from "@dsh-mobile/protocol";
import { DISPATCH_CONFIG } from "../src/chat/private-chat-variant.ts";
import { readBotHomeSource } from "../src/store/bot-home-tasks.ts";
import { homeTaskSnapshot, hostTaskSource, runningPreview, taskSourceLabel } from "../src/store/home-tasks.ts";

const hostId = `h_${"a".repeat(32)}`, threadId = "main:b:acc", other = "t:b:acc:12345678";
const source = { threadId, turnId: "turn", requestId: "r", sourceKind: "user", sourceMessageId: "msg", sourceRevision: 1 };
const target = { hostId, workspaceId: "ws", route: "ordinary", mode: "continue", sessionId: "s" };
const choice = { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" };
const attempt = { source, target, dispatchId: "dp", attemptId: "a1", sendRequestId: `bot_${"0".repeat(32)}`, boundSessionId: "s",
  taskId: "task", runId: "run", revision: 1, title: "移动端导航适配", hostName: "Mac", workspaceName: "Cetus", origin: "session",
  statusText: "已受理", actualTruncated: false, requested: choice, delivery: "accepted", result: "running", verification: "matched",
  freshness: "current", updatedAt: 5000, files: [], canOpenWorkbench: true,
  progress: { treeId: "tree", sourceRevision: 2, observedAt: 3000, weightedProgress: 6400, stage: "检查断点" } };
const preview = { source, target, previewId: "pv", originRef: "o", confirmId: "cf", hostName: "Mac", workspaceName: "Cetus",
  instruction: "private instruction", instructionDigest: "d".repeat(64), bindingDigest: "b".repeat(64), scope: "session", revision: 1,
  expiresAt: 10_000, ready: true, choice, pick: { provider: "openai", model: "m1" },
  catalog: { catalogRevision: "a".repeat(64), configRevision: "b".repeat(64), partial: false, busy: false, origin: "session", expiresAt: 10_000,
    selected: { ...choice }, models: [{ provider: "openai", model: "m1", name: "M1", efforts: ["low"], defaultEffort: "low", effortSupport: "selectable" }] } };
const baseCaps = [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_PRIVATE_APPROVAL,
  p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_DISPATCH_CONFIG];
const topic = id => ({ threadId: id, title: id === other ? "日程管理" : "官网改版", isMain: id === threadId,
  pinned: false, archived: false, messageCount: 1, lastMessageAt: 500, createdAt: 100, updatedAt: 501 });
async function project({ turn = { turnId: "new-turn", threadId: other }, plans = false, alterPreview = {}, task = attempt,
  alterPlan = {}, calls = [], expandUntil } = {}) {
  const ctx = { accountId: "acc", botId: "b", nodeId: "n", authEpoch: { botGrant: 1 }, threadId, bindingId: "bind",
    leaseExpiresAt: 8000, policyExpiresAt: 7500, pendingConfirmations: [], ...(plans && { dispatchPlan: true }), negotiatedCaps: plans ? [...baseCaps, p.BOT_CAP_DISPATCH_PLAN] : baseCaps,
    threadsSummary: { activeThreadId: threadId, totalCount: 2 }, privateRecords: true, privateApproval: true, dshDispatch: true, dispatchConfig: true,
    activeTurn: { ...turn, requestId: "other", status: "running", startedAt: 1234 } };
  const rpc = async (method, args) => {
    calls.push([method, args]);
    if (method === "bot/thread/list") return { threads: [topic(threadId), topic(other), topic("t:b:acc:87654321"), topic("main:other:acc")] };
    assert.ok([threadId, other, "t:b:acc:87654321"].includes(args.threadId));
    if (method === "bot/private/records") return { schemaVersion: 1, serverTime: 5000, cards: [], operations: [], snapshotRevision: 1,
      tasks: args.threadId === threadId ? [task] : [] };
    if (plans && method === "bot/dispatch/plans") return { schemaVersion: 1, entries: args.threadId === threadId ? [
      { previewId: "pv", originRevision: 2, turnId: "turn", state: "pending" },
      { previewId: "wait", originRevision: 2, turnId: "turn", state: "waiting" }] : [] };
    if (plans && method === "bot/dispatch/plan") return { schemaVersion: 1, revision: 7, paused: false, turnId: args.turnId, items: [
      { previewId: "pv", title: "检查变更", dependsOn: [], state: "pending" },
      { previewId: "wait", title: "整理记录", dependsOn: ["pv"], state: "waiting" }], ...alterPlan };
    if (plans && method === "bot/dispatch/preview") return { schemaVersion: 1, preview: { ...preview,
      source: { ...preview.source, requestId: `plan-${args.previewId}` }, previewId: args.previewId, ...alterPreview } };
    assert.fail(`unexpected method ${method}`);
  };
  return readBotHomeSource({ conn: { context: ctx, rpc }, signal: new AbortController().signal, current: () => true, expandUntil,
    entry: { nodeId: "n", grantEpoch: 1, bot: { botId: "b", displayName: "小鲸" } }, now: () => 5001, checking: new Set() });
}
function direct(id, extra = {}) {
  return hostTaskSource({ hostId: id, label: "同名电脑", offline: false }, { checkedAt: 4000, bindingId: "binding",
    runningSessions: [{ sessionId: "s", sessionTitle: "同一执行", hostId: id, treeId: "tree", workspaceId: "ws", ...extra }],
    pendingItems: [{ kind: "approval", hostId: id, sessionId: "s", pendingId: "p", summary: "单独审批", createdAt: 4050 }] }, 5001);
}

test("V3 同执行归一，授权原行可定位；独立回复、不同主机同名会话和待办单列", { skip: !DISPATCH_CONFIG }, async () => {
  const { result, targets } = await project();
  const [dispatch, reply] = result.items;
  const { items } = homeTaskSnapshot([direct(hostId), direct("different-host"), result], 5001);
  assert.equal(items.length, 5);
  assert.equal(items.filter(row => row.todoKind === "approval").length, 2);
  assert.equal(items.filter(row => row.origin.kind === "host" && row.bucket === "running").length, 1);
  assert.ok(items.includes(dispatch) && items.includes(reply));
  assert.equal(dispatch.progressBps, 6400);
  assert.equal(taskSourceLabel(dispatch), "小鲸 → Mac");
  assert.equal(reply.title, "日程管理");
  assert.equal(reply.reply, true);
  assert.equal(targets.get(reply.key).origin.threadId, other);
  assert.equal(targets.get(reply.key).link.turnId, "new-turn");
  assert.equal(homeTaskSnapshot([direct(hostId), result], 8000).items.length, 2, "过期来源不能隐藏独立获权的主机任务");
  for (const extra of [{ workspaceId: "other" }, { treeId: "newer" }]) {
    assert.equal(homeTaskSnapshot([direct(hostId, extra), result], 5001).items.length, 4);
  }
  const sameTurn = await project({ turn: { turnId: "turn", threadId } });
  assert.equal(sameTurn.result.items.length, 1, "派发所属回合不重复计入独立回复");
});

test("V3 三行兼顾直接任务、派发和独立回复，剩余槽保留原序", { skip: !DISPATCH_CONFIG }, async () => {
  const { result: { items: [dispatch, reply] } } = await project();
  const [a, b, c] = ["a", "b", "c"].map(id => direct(id).items[1]);
  assert.deepEqual(runningPreview([a, b, c, dispatch, reply]), [a, dispatch, reply]);
  assert.deepEqual(runningPreview([a, b, c, dispatch]), [a, b, dispatch]);
  assert.deepEqual(runningPreview([a, b, c]), [a, b, c]);
  assert.deepEqual(runningPreview([reply]), [reply]);
});

test("V3 协商后才读未投递计划，跨请求按原回合归组，拒绝串题和旧预览", { skip: !DISPATCH_CONFIG }, async () => {
  const calls = [];
  const { result, targets } = await project({ plans: true, calls });
  assert.equal(calls.filter(([method]) => method === "bot/dispatch/plan").length, 1);
  assert.deepEqual(result.items.map(i => i.bucket), ["running", "todo", "waiting", "running"]);
  assert.deepEqual(result.items.slice(1, 3).map(i => i.title), ["检查变更", "整理记录"]);
  assert.equal(new Set(result.items.slice(0, 3).map(i => i.planKey)).size, 1);
  const link = targets.get(result.items[1].key).link;
  assert.equal(link.previewId, "pv");
  assert.equal(link.originRevision, 2);
  assert.equal(link.state, "pending");
  assert.equal(link.planRevision, 7);
  assert.equal(targets.get(result.items[2].key).link.state, "waiting");
  assert.doesNotMatch(JSON.stringify(result), /private instruction|bindingDigest|instructionDigest/);
  const expired = await project({ plans: true, alterPreview: { expiresAt: 3000 }, alterPlan: { paused: true } });
  assert.deepEqual(expired.result.items.map(row => row.state), ["执行中", "后续派发已暂停", "回复中"], "待派发授权期限独立于初始预览");
  const single = await project({ plans: true, alterPlan: { items: [] } });
  assert.deepEqual(single.result.items.map(row => row.bucket), ["running", "todo", "running"]);
  const retired = await project({ plans: true, alterPlan: { items: [{ previewId: "pv", title: "检查变更", dependsOn: [], state: "cancelled" }] } });
  assert.deepEqual(retired.result.items.map(row => row.bucket), ["running", "running"]);
  await assert.rejects(project({ plans: true, alterPreview: { source: { ...source, threadId: other } } }), { code: "protocol/bad-frame" });
});

test("V3 临近超时时仍保留当前及正在回复的话题，其他话题按部分可用处理", { skip: !DISPATCH_CONFIG }, async () => {
  const calls = [];
  const { result } = await project({ calls, expandUntil: 5001 });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.items.map(i => i.origin.threadId), [threadId, other]);
  assert.deepEqual(calls.filter(([method]) => method === "bot/private/records").map(([, args]) => args.threadId), [threadId, other]);
});
