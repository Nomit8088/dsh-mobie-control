import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_CORE, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW, BOT_CAP_DSH_DISPATCH, BOT_CAP_SPACES,
  BOT_CAP_THREADS, BOT_COORD_TOPICS_CHANGED, BOT_COORD_TOPICS_RESET, encodeBotFrame } from "@dsh-mobile/protocol";
import { createTaskHarness, HOST_1, HOST_2, waitFor } from "./support/bot-task-harness.mjs";
import { newSpacesState, SPACE_TECH } from "./support/bot-spaces-node.mjs";

const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_COORD_VIEW];
const markers = { dshDispatch: true, coordView: true };
const main = { threadId: "thr_main", title: "主话题", isMain: true, archived: false, pinned: false,
  createdAt: 1, updatedAt: 1, lastMessageAt: null, messageCount: 0 };
const item = { itemId: "item", route: "ordinary", revision: 3, updatedAt: 100,
  execution: "running", delivery: "accepted", pending: "none", freshness: "current" };
const event = { eventId: "event", itemId: "item", seq: 1, kind: "progress", occurredAt: 2, revision: 3 };
const question = "刚刚让你安排的表格适配做完了吗？";

test("H01/H02 S001 新题口语与问候未命中 App 快查，明确任务可快查", async t => {
  const { store, rpcCalls } = await fixture(t);
  const n = rpcCalls.length;
  for (const text of ["刚才那个做完没？", "你好。今晚吃什么比较好？", "把“刚才那个任务怎么样了？”翻成英文。"]) {
    assert.equal(store.tryCoordQuery(text), false);
  }
  assert.equal(rpcCalls.length, n);
  assert.equal(store.tryCoordQuery("刚才那个任务怎么样了？"), true);
  await waitFor(() => rpcCalls.slice(n).some(c => c.method === "bot/coord/list"));
});

async function fixture(t, { old = false, spaces = false, waitForAccess = true } = {}) {
  const data = { topics: [], hosts: [{ hostId: HOST_1, displayName: "甲", displayAlias: null, online: true }] };
  const h = await createTaskHarness(t, {
    caps: old ? caps : [...caps, BOT_CAP_COORD_TOPICS, ...(spaces ? [BOT_CAP_SPACES] : [])],
    markers: old ? markers : { ...markers, coordTopics: true, ...(spaces && { spaces: true }), threadsSummary: { activeThreadId: main.threadId, totalCount: 2 } },
    handle({ method, args }, reply, fail, ws) {
      if (data.override?.(method, args, reply, fail)) return true;
      switch (method) {
        case "bot/dsh/connection": reply({ botEnabled: true, hosts: data.hosts }); break;
        case "bot/space/list": reply({ items: newSpacesState().items }); break;
        case "bot/thread/list": reply({ threads: [main, ...data.topics] }); break;
        case "bot/thread/update": data.topics = [{ ...topic, ...args }]; reply({ thread: data.topics[0] }); break;
        case "bot/thread/delete": data.topics = []; reply({ deleted: true, threadId: args.threadId }); break;
        case "bot/coord/watch": reply({ enabled: args.enabled }); break;
        case "bot/coord/list": {
          const goals = !args.across ? [] : args.topicThreadId ? data.topics.length ? [goal] : [] : args.filter === "pending" ? [goal] : data.goals;
          reply({ goals, syncedAt: 100 }); break;
        }
        case "bot/coord/topic": reply({ goalId: args.goalId, originThreadId: goal.originThreadId, revision: 1,
          ...(data.topics.length && { topicThreadId: topic.threadId, archived: data.topics[0].archived }) }); break;
        case "bot/coord/get": reply({ goal, items: [item], lastSeq: 1, syncedAt: 100 }); break;
        case "bot/coord/events": reply({ goalId: goal.goalId, events: [event], nextSeq: 1, hasMore: false, resetRequired: false }); break;
        case "bot/turn/send":
          reply({ turnId: "turn1", status: "started" });
          ws.send(encodeBotFrame({ t: "bot/turn/started", threadId: args.threadId, requestId: args.requestId, turnId: "turn1",
            seq: 1, model: "deepseek-chat", startedAt: Date.now() })); break;
        default: return false;
      }
      return true;
    },
  });
  const { store } = h;
  const goal = { goalId: "goal1", title: "表格适配", originThreadId: `t:${h.botId}:${h.accountId}:ordinary`, revision: 3, updatedAt: 100, hold: false };
  data.goals = [goal, { ...goal, goalId: "goal2", title: "首页回归", completedAt: 80 }];
  const topic = { ...main, isMain: false, title: goal.title, threadId: `t:${h.botId}:${h.accountId}:ct_${"a".repeat(32)}` };
  const active = () => store.getSnapshot().active;
  // The initial grant also starts a topics-only refresh, which deliberately leaves threadsLoading false.
  const initialThreads = t.mock.method(store, "refreshThreads");
  await store.openBot(h.nodeId, h.botId);
  assert.equal(active().connectionState, "connected");
  if (waitForAccess) await store.dshConnection(active().context, { action: "list" });
  await waitFor(() => store.coord.getSnapshot()?.busy === false && !active().threadsLoading);
  await Promise.all(initialThreads.mock.calls.map(call => call.result));
  initialThreads.mock.restore();
  const view = () => store.coordCenter.getSnapshot();
  const query = async text => {
    assert.equal(store.tryCoordQuery(text), true);
    await waitFor(() => view()?.busy === false);
    assert.equal(view().error, undefined);
    return view();
  };
  return { ...h, data, active, view, query, topic, goal };
}

test("T09/T12 旧端保留原卡和聊天，不显示任务话题或请求跨话题能力", async t => {
  const { store, active, data, rpcCalls, topic } = await fixture(t, { old: true });
  data.topics = [topic];
  await store.refreshThreads();
  assert.equal(store.tryCoordQuery(question), false);
  await store.openCoordCenter();
  await store.openCoordTopic(topic.threadId);
  assert.deepEqual(active().threads, [main]);
  assert.equal(await store.selectThread(topic.threadId), false);
  assert.equal(rpcCalls.some(c => c.args.across || c.method === "bot/coord/topic"), false);
});

test("T09 原聊天流中后台只合并独立话题，不改焦点、历史、附件、订阅或离线缓存", async t => {
  const { store, active, data, rpcCalls, activeSockets, cache, nodeId, botId, topic, goal } = await fixture(t);
  assert.equal((await store.sendMessage("普通消息")).ok, true);
  await waitFor(() => active().streaming?.turnId === "turn1");
  const before = active(), n = rpcCalls.length;
  data.topics = [topic];
  [...activeSockets][0].send(encodeBotFrame({ t: "bot/coord/changed", goalId: goal.goalId, revision: 3, lastSeq: 1 }));
  await waitFor(() => active().threads.some(t => t.threadId === topic.threadId));
  for (const field of ["activeThreadId", "messages", "historyCursor", "streaming", "inFlightRequest", "pendingConfirmations"]) {
    assert.equal(active()[field], before[field], field);
  }
  assert.equal(await store.selectThread(topic.threadId), false);
  assert.equal(await store.refreshPushThread(topic.threadId, () => true), false);
  await assert.rejects(store.clearThread(topic.threadId));
  await assert.rejects(store.updateThread({ threadId: topic.threadId, title: "改名" }));
  assert.equal(rpcCalls.slice(n).every(c => ["bot/thread/list", "bot/coord/list"].includes(c.method)), true);
  await store.refreshThreads();
  await cache.flush();
  assert.deepEqual(cache.getActiveThreads(nodeId, botId).threads.map(t => t.threadId), [main.threadId]);
});

test("T09 签名跨话题跟进查原事件，歧义列候选，待办按授权筛选，昨天按当地日历和整体终态计数", async t => {
  const { store, active, data, rpcCalls, view, query, topic, goal } = await fixture(t);
  data.topics = [topic];
  await store.refreshThreads();
  const before = active(), n = rpcCalls.length;
  await store.openCoordCenter();
  assert.deepEqual(view().goals, data.goals);
  const detail = await query(question);
  assert.equal(detail.link.topicThreadId, topic.threadId);
  assert.deepEqual(detail.detail.events, [event]);
  assert.match(detail.answer, /运行中/);
  assert.equal(rpcCalls.filter(c => ["bot/coord/get", "bot/coord/events"].includes(c.method)).every(c => c.args.threadId === goal.originThreadId), true);
  const ambiguous = await query("之前那个项目现在进展怎么样？");
  assert.deepEqual(ambiguous.goals, data.goals);
  assert.equal(ambiguous.detail, undefined);
  assert.match(ambiguous.answer, /选择|哪一/);
  assert.deepEqual((await query("还有哪些任务需要我确认？")).goals, [goal]);
  const yesterday = new Date(); yesterday.setHours(0, 0, 0, 0);
  const until = +yesterday; yesterday.setDate(yesterday.getDate() - 1);
  const counts = await query("昨天安排的几个任务完成了几个？");
  assert.match(counts.answer, /2.*1.*待核实/);
  assert.equal(rpcCalls.at(-1).args.since, +yesterday);
  assert.equal(rpcCalls.at(-1).args.until, until);
  assert.deepEqual(active().messages, before.messages);
  assert.equal(active().activeThreadId, before.activeThreadId);
  assert.ok(rpcCalls.slice(n).every(c => ["bot/coord/list", "bot/coord/topic", "bot/coord/get", "bot/coord/events"].includes(c.method)));
  assert.equal(rpcCalls.filter(c => c.method === "bot/coord/get").length, 1);
});

test("T09 普通聊天、混合写与引用内容不被进度追问截获", async t => {
  const { store, rpcCalls } = await fixture(t);
  const before = rpcCalls.length;
  for (const text of ["今天天气怎么样？", "帮我写个项目进度报告", "表格适配做完了吗？没完成就继续做", "先批准再看看任务进度",
    "项目进展怎么样？顺便再安排个任务", "翻译：刚才那个任务怎么样了？", "任务做完了吗，帮我发布", "我今天好累", "我的快递到哪了？",
    "请执行测试任务", "修复首页任务进度到哪了？没做完就继续", "先批准再查首页任务进展到哪了", "批准修复首页任务做完了吗",
    "不要问修复首页的任务做完了吗", "我不是问修复首页的任务做到哪了", "执行测试并部署的任务做完了吗", "重跑测试任务进度到哪了",
    "别查首页任务怎么样了", "定时任务进度如何？", "我不想查修复首页任务做得咋样了", "日历任务进展如何？"]) {
    assert.equal(store.tryCoordQuery(text), false, text);
  }
  assert.equal(rpcCalls.length, before);
});

test("T09 含动作的历史任务进展问句只查脱敏标题，肯定和否定问法均不重派", async t => {
  const { data, query, goal, rpcCalls } = await fixture(t);
  const n = rpcCalls.length;
  for (const [text, title] of [
    ["修复首页任务进度到哪了", "首页"], ["修复首页的任务进展到哪了", "首页"],
    ["执行测试任务做完了吗？", "测试"], ["刚才让你修复首页的任务做到哪了？", "首页"],
    ["修复首页的任务进展怎样了", "首页"], ["请用普通派发修复首页的任务做到哪一步了", "首页"],
    ["修复 Cetus 首页的任务做得咋样了", "Cetus 首页"],
    ...["做好了没", "修好了没", "搞定了没", "完成了没有呀", "，完成了没"].map(ending => [`修复 Cetus 首页的任务${ending}`, "Cetus 首页"]),
    ["之前让你修复首页的任务还没完成吗？", "首页"], ["刚才安排的表格适配是否已经做完？", "表格适配"],
  ]) {
    goal.title = title;
    const answer = await query(text);
    assert.equal(answer.detail?.goal.title, title, text);
    assert.match(answer.answer, /运行中/);
  }
  goal.title = "执行测试任务";
  data.goals.push({ ...goal, goalId: "short", title: "测试" });
  assert.equal((await query("执行测试任务做完了吗？")).detail.goal.goalId, goal.goalId);
  data.goals.push({ ...goal, goalId: "duplicate" });
  assert.equal((await query("执行测试任务做完了吗？")).goals.length, 2);
  assert.equal(rpcCalls.slice(n).every(c => ["bot/coord/list", "bot/coord/topic", "bot/coord/get", "bot/coord/events"].includes(c.method)), true);
});

test("T10 归档查看不写，显式恢复同一任务，删除清关联，合法无关联仍在发起处读", async t => {
  const { store, active, data, rpcCalls, view, topic, goal } = await fixture(t);
  data.topics = [{ ...topic, archived: true }];
  await store.refreshThreads({ includeArchived: true });
  await store.openCoordTopic(topic.threadId);
  assert.equal(view().link.archived, true);
  assert.equal(rpcCalls.some(c => c.method === "bot/thread/update"), false);
  await store.updateThread({ threadId: topic.threadId, archived: false });
  assert.equal(view().link.archived, false);
  await store.deleteThread(topic.threadId);
  assert.equal(view(), null);
  assert.deepEqual(active().threads, [main]);
  await store.openCoordTopic(goal.originThreadId, goal.goalId);
  assert.equal(view().link.topicThreadId, undefined);
  assert.deepEqual(view().detail.events, [event]);
  assert.equal(rpcCalls.some(c => ["bot/turn/send", "bot/thread/create", "bot/dispatch/decide"].includes(c.method)), false);
});

test("T12/T14 关闭连接、换话题、切后台、换登录时迟到的详情和列表不复活", async t => {
  for (const change of ["disable", "switch", "background", "login"]) {
    const { store, data, active, view, replaceLogin, topic, goal } = await fixture(t);
    data.topics = [topic];
    await store.refreshThreads();
    let lateList, lateGoal;
    data.override = (method, _args, reply) => {
      if (method === "bot/thread/list") { lateList = () => reply({ threads: [main, topic] }); return true; }
      if (method === "bot/coord/get") { lateGoal = () => reply({ goal, items: [item], lastSeq: 1, syncedAt: 100 }); return true; }
    };
    const pendingList = store.refreshThreads(), pendingGoal = store.openCoordTopic(topic.threadId);
    await waitFor(() => lateList && lateGoal);
    if (change === "disable") { data.hosts = []; await store.dshConnection(active().context, { action: "list" }); }
    if (change === "switch") await store.selectThread("thr_second");
    if (change === "background") store.setForeground(false);
    if (change === "login") { replaceLogin(); store.syncSession(); }
    lateList(); lateGoal();
    await Promise.all([pendingList, pendingGoal]);
    assert.equal(view(), null, change);
    assert.equal(active()?.threads.some(t => t.threadId === topic.threadId) ?? false, false, change);
    if (change !== "switch") assert.equal(store.tryCoordQuery(question), false, change);
  }
});

test("T09 授权未加载时纯追问只提示，不调用模型或探测，已选空间立即隐藏摘要和查询", async t => {
  const { store, data, active, view, rpcCalls, topic } = await fixture(t, { spaces: true, waitForAccess: false });
  const n = rpcCalls.length;
  assert.equal(store.tryCoordQuery(question), true);
  assert.ok(view().error);
  assert.equal(store.tryCoordQuery("说个笑话"), false);
  assert.equal(rpcCalls.length, n);
  data.topics = [topic];
  await store.dshConnection(active().context, { action: "list" });
  assert.equal(view(), null);
  await waitFor(() => active().threads.some(t => t.threadId === topic.threadId));
  await store.openCoordCenter();
  assert.equal(view().goals.length, 2);
  await store.spaces.list();
  assert.equal(store.spaces.choose(SPACE_TECH).ok, true);
  assert.equal(view(), null);
  assert.deepEqual(active().threads, [main]);
  const after = rpcCalls.length;
  assert.equal(store.tryCoordQuery(question), false);
  await store.openCoordTopic(topic.threadId);
  assert.equal(rpcCalls.length, after);
});

test("T09 按游标核对同名目标，后页有候选时不猜，重复游标与跨账号来源整页丢弃", async t => {
  const { store, data, view, query, goal, rpcCalls } = await fixture(t);
  const second = { ...goal, goalId: "same-title" };
  data.override = (method, args, reply) => {
    if (method !== "bot/coord/list" || !args.across) return;
    reply({ goals: [args.cursor ? second : goal], syncedAt: 1, ...(!args.cursor && { nextCursor: "two" }) });
    return true;
  };
  assert.deepEqual((await query(question)).goals, [goal, second]);
  assert.equal(rpcCalls.some(c => c.method === "bot/coord/get"), false);
  data.override = (method, args, reply) => {
    if (method !== "bot/coord/list" || !args.across) return;
    reply({ goals: args.cursor ? [] : [goal], syncedAt: 1, nextCursor: "two" });
    return true;
  };
  await store.openCoordCenter();
  assert.ok(view().error);
  assert.deepEqual(view().goals, []);
  data.override = undefined;
  data.goals.push({ ...second, title: "不可见标题", originThreadId: "main:secret:other" });
  await store.openCoordCenter();
  assert.ok(view().error);
  assert.deepEqual(view().goals, []);
  assert.doesNotMatch(JSON.stringify(view()), /不可见|secret/);
});

test("T09/T12 列表、直达和详情拒绝异账号、错误关联、其他主机及越权回执，错误一致且无标识", async t => {
  const { store, active, data, view, rpcCalls, topic, goal } = await fixture(t);
  const foreign = { ...topic, threadId: `t:other:other:ct_${"a".repeat(32)}`, title: "不可见标题" };
  data.topics = [topic, foreign];
  await store.refreshThreads();
  assert.deepEqual(active().threads, [main, topic]);
  const n = rpcCalls.length;
  await store.openCoordTopic(foreign.threadId);
  assert.equal(rpcCalls.length, n);
  const denied = view();
  assert.ok(denied.error);
  for (const bad of ["source", "goal", "topic", "host", "permission"]) {
    data.override = (method, args, reply, fail) => {
      if (method === "bot/coord/topic" && bad === "source") reply({ goalId: args.goalId, originThreadId: main.threadId, revision: 1 });
      else if (method === "bot/coord/topic" && bad === "topic") reply({ goalId: args.goalId, originThreadId: goal.originThreadId,
        revision: 1, topicThreadId: foreign.threadId, archived: false });
      else if (method === "bot/coord/get" && bad === "goal") reply({ goal: { ...goal, goalId: "wrong" }, items: [], lastSeq: 0, syncedAt: 100 });
      else if (method === "bot/coord/get" && bad === "host") reply({ goal, items: [{ ...item, receipt: {
        hostId: HOST_2, hostName: "不可见", workspaceName: "不可见", sessionId: "secret" } }], lastSeq: 0, syncedAt: 100 });
      else if (method === "bot/coord/get" && bad === "permission") fail("permission/denied", "不可见");
      else return;
      return true;
    };
    await store.openCoordTopic(goal.originThreadId, goal.goalId);
    assert.deepEqual(view(), denied, bad);
  }
  assert.equal(rpcCalls.slice(n).some(c => c.method === "bot/coord/watch"), false);
});

test("T09/T10 对端归档复核原详情，删除和撤权立即清空，不重开已关闭的面板", async t => {
  const { store, data, active, view, topic, activeSockets, rpcCalls } = await fixture(t);
  const reset = () => [...activeSockets][0].send(encodeBotFrame({ t: "bot/coord/changed", goalId: BOT_COORD_TOPICS_RESET, revision: 0, lastSeq: 0 }));
  data.topics = [topic];
  await store.refreshThreads({ includeArchived: true });
  await store.openCoordTopic(topic.threadId);
  assert.equal(view().link.archived, false);
  const n = rpcCalls.length;
  data.topics = [{ ...topic, archived: true }];
  reset();
  await waitFor(() => view()?.link?.archived === true);
  assert.deepEqual(view().detail.events, [event]);
  data.topics = [];
  reset();
  await waitFor(() => !view() && active().threads.length === 1);
  data.topics = [topic];
  await store.refreshThreads();
  await store.openCoordTopic(topic.threadId);
  let late;
  data.override = (method, _args, reply) => {
    if (method !== "bot/dsh/connection") return;
    late = () => reply({ botEnabled: true, hosts: data.hosts }); return true;
  };
  reset();
  await waitFor(() => late);
  assert.equal(view().detail, undefined);
  assert.deepEqual(active().threads, [main]);
  store.closeCoordCenter();
  late();
  await waitFor(() => active().threads.length === 2);
  assert.equal(view(), null);
  assert.equal(rpcCalls.slice(n).some(c => ["bot/turn/send", "bot/coord/watch", "bot/dispatch/decide"].includes(c.method)), false);
  data.override = undefined;
  await store.openCoordCenter();
  data.hosts = [];
  reset();
  await waitFor(() => !store.supportsCoordTopics());
  assert.equal(view(), null);
  assert.equal(store.coord.getSnapshot(), null);
  assert.deepEqual(active().threads, [main]);
});

test("CET-074 关闭派发时先到的话题失效通知不能覆盖关闭回执或恢复旧权限", async t => {
  const { store, data, active, view, topic, activeSockets, rpcCalls } = await fixture(t);
  data.topics = [topic];
  await store.refreshThreads();
  await store.openCoordTopic(topic.threadId);
  assert.ok(view()?.detail);
  const start = rpcCalls.length;
  let finish;
  data.override = (method, args, reply) => {
    if (method !== "bot/dsh/connection" || args.action !== "toggle") return;
    finish = () => reply({ botEnabled: false, hosts: data.hosts });
    return true;
  };
  const disabling = store.dshConnection(active().context, { action: "toggle", botEnabled: false });
  await waitFor(() => finish);
  // A policy update can reach the watch before the RPC returns. Drain the same socket before delivering the receipt.
  [...activeSockets][0].send(encodeBotFrame({ t: "bot/coord/changed", goalId: BOT_COORD_TOPICS_RESET, revision: 0, lastSeq: 0 }));
  await store.connection.rpc("bot/thread/list", {});
  const hidden = !store.supportsCoordTopics() && !view() && !store.coord.getSnapshot();
  finish();
  assert.equal((await disabling).botEnabled, false);
  assert.ok(hidden);
  assert.equal(active().dshAccess.hosts.size, 0);
  assert.deepEqual(active().threads, [main]);
  assert.deepEqual(rpcCalls.slice(start).filter(c => c.method === "bot/dsh/connection").map(c => c.args),
    [{ action: "toggle", botEnabled: false }]);
});

test("CET-074 派发关闭回执不符时不报成功、不重放，重新核权后才能恢复话题", async t => {
  const { store, data, active, topic, rpcCalls } = await fixture(t);
  data.topics = [topic];
  await store.refreshThreads();
  const context = active().context;
  const start = rpcCalls.length;
  // This node still reports enabled, contrary to the requested change.
  await assert.rejects(store.dshConnection(context, { action: "toggle", botEnabled: false }), /Invalid DSH connection response/);
  assert.equal(store.supportsCoordTopics(), false);
  assert.equal(store.coord.getSnapshot(), null);
  assert.deepEqual(active().threads, [main]);
  assert.equal((await store.dshConnection(context, { action: "list" })).botEnabled, true);
  assert.equal(store.supportsCoordTopics(), true);
  assert.deepEqual(rpcCalls.slice(start).filter(c => c.method === "bot/dsh/connection").map(c => c.args.action), ["toggle", "list"]);
});

test("T12/T14 空间授权丢失、恢复被拒、断线均移除已展示的详情和摘要", async t => {
  for (const reason of ["space", "denied", "offline"]) {
    const { store, data, active, view, topic, dropSockets } = await fixture(t, { spaces: true });
    data.topics = [topic];
    await store.refreshThreads();
    await store.openCoordTopic(topic.threadId);
    assert.ok(view().detail);
    if (reason === "space") {
      store.spaces.markScopeDenied();
      assert.equal(store.supportsCoordTopics(), false);
    } else if (reason === "offline") {
      dropSockets();
      await waitFor(() => active().connectionState !== "connected");
    } else {
      data.override = (method, _args, _reply, fail) => {
        if (method !== "bot/thread/update") return;
        fail("permission/denied", "不可见标题"); return true;
      };
      await assert.rejects(store.updateThread({ threadId: topic.threadId, archived: false }), error => !error.message.includes("不可见"));
    }
    assert.equal(view(), null, reason);
    assert.deepEqual(active().threads, [main], reason);
  }
});

test("T07/T09 本轮结束、离线与缺少昨日记录均不推断整体完成", async t => {
  const { data, query, goal } = await fixture(t);
  data.goals = [goal];
  let freshness = "current";
  data.override = (method, _args, reply) => {
    if (method !== "bot/coord/get") return;
    reply({ goal, items: [{ ...item, freshness, execution: "succeeded" }], lastSeq: 0, syncedAt: 100 });
    return true;
  };
  assert.match((await query("刚才那个任务怎么样了？")).answer, /待核实/);
  freshness = "offline";
  assert.match((await query(question)).answer, /离线.*待核实/);
  data.goals = [];
  assert.match((await query("昨天安排的几个任务完成了几个？")).answer, /无法确认/);
});

test("T09/T10 从中心点开不接收倒退修订，恢复隐藏的归档后补入同一话题", async t => {
  const { store, data, active, view, topic, goal } = await fixture(t);
  await store.openCoordCenter();
  data.override = (method, _args, reply) => {
    if (method !== "bot/coord/get") return;
    reply({ goal: { ...goal, revision: 2 }, items: [], lastSeq: 0, syncedAt: 100 });
    return true;
  };
  await store.openCoordTopic(goal.originThreadId, goal.goalId);
  assert.ok(view().error);
  assert.equal(view().detail, undefined);
  data.override = undefined;
  data.topics = [{ ...topic, archived: true }];
  await store.openCoordTopic(goal.originThreadId, goal.goalId);
  assert.equal(view().link.archived, true);
  assert.deepEqual(active().threads, [main]);
  await store.updateThread({ threadId: topic.threadId, archived: false });
  assert.deepEqual(active().threads, [main, topic]);
  assert.equal(view().link.archived, false);
});

test("T14 原卡先被拒即清空面板和摘要，旧授权回包不恢复或循环注册 watch", async t => {
  const { store, data, active, view, topic, rpcCalls } = await fixture(t);
  data.topics = [topic];
  await store.refreshThreads();
  await store.openCoordTopic(topic.threadId);
  assert.ok(view().detail);
  const n = rpcCalls.length;
  let late;
  data.override = (method, args, reply, fail) => {
    if (method === "bot/dsh/connection") late = () => reply({ botEnabled: true, hosts: data.hosts });
    else if (method === "bot/coord/list" && !args.across) fail("permission/denied", "denied");
    else return;
    return true;
  };
  const pending = store.dshConnection(active().context, { action: "list" });
  await waitFor(() => late);
  await store.coord.refresh();
  late();
  await Promise.allSettled([pending]);
  assert.equal(store.supportsCoordTopics(), false);
  assert.equal(view(), null);
  assert.equal(store.coord.getSnapshot(), null);
  assert.deepEqual(active().threads, [main]);
  await store.refreshThreads();
  assert.equal(rpcCalls.slice(n).filter(c => c.method === "bot/coord/watch" && c.args.enabled).length, 0);
});

test("T10 恢复回包丢失后只读查证原话题，不重试写入", async t => {
  const { store, data, active, view, topic, rpcCalls } = await fixture(t);
  data.topics = [{ ...topic, archived: true }];
  await store.refreshThreads({ includeArchived: true });
  await store.openCoordTopic(topic.threadId);
  const n = rpcCalls.length;
  data.override = (method, _args, _reply, fail) => {
    if (method !== "bot/thread/update") return;
    data.topics = [topic];
    fail("transport/internal", "未收到恢复回包"); return true;
  };
  await store.updateThread({ threadId: topic.threadId, archived: false });
  assert.equal(view().link.archived, false);
  assert.deepEqual(active().threads, [main, topic]);
  assert.deepEqual(rpcCalls.slice(n).filter(c => !["bot/coord/list", "bot/coord/topic", "bot/thread/list", "bot/coord/get", "bot/coord/events"].includes(c.method)), [
    { method: "bot/thread/update", args: { threadId: topic.threadId, archived: false } },
  ]);
});

test("T09 普通进展和跨话题失效均刷新已开面板，不重探主机、换订阅或重开已关面板", async t => {
  const { store, data, view, goal, topic, activeSockets, rpcCalls } = await fixture(t);
  const push = (goalId = BOT_COORD_TOPICS_CHANGED, revision = 0, lastSeq = 0) => [...activeSockets][0]
    .send(encodeBotFrame({ t: "bot/coord/changed", goalId, revision, lastSeq }));
  data.topics = [topic];
  await store.refreshThreads();
  await store.openCoordCenter();
  const n = rpcCalls.length;
  data.goals = [goal];
  push();
  await waitFor(() => view()?.goals.length === 1);
  await store.openCoordTopic(topic.threadId);
  const closed = [];
  const unsub = store.coordCenter.subscribe(() => { if (!view()) closed.push(true); });
  goal.revision++;
  push(goal.goalId, goal.revision, 1);
  await waitFor(() => view()?.detail?.goal.revision === goal.revision);
  data.topics = [{ ...topic, pinned: true, archived: true }];
  push();
  await waitFor(() => view()?.link?.archived === true);
  unsub();
  assert.deepEqual(closed, []);
  store.closeCoordCenter();
  push();
  await store.refreshThreads();
  assert.equal(view(), null);
  assert.equal(rpcCalls.slice(n).some(c => ["bot/coord/watch", "bot/dispatch/decide", "bot/dsh/connection", "bot/turn/send"].includes(c.method)), false);
});

test("T14 受限话题被拒不探主机，返回可用普通话题只核权一次，明确停用后切题不恢复", async t => {
  const { store, data, active, rpcCalls, goal } = await fixture(t);
  data.override = (method, args, _reply, fail) => {
    if (method !== "bot/coord/list" || args.threadId === main.threadId) return;
    fail("permission/denied", "不可读"); return true;
  };
  const n = rpcCalls.length;
  await store.selectThread(goal.originThreadId);
  await waitFor(() => store.coord.getSnapshot() === null);
  assert.equal(store.supportsCoordTopics(), false);
  await store.selectThread("thr_second");
  assert.equal(rpcCalls.slice(n).filter(c => c.method === "bot/dsh/connection").length, 0);
  await store.selectThread(main.threadId);
  await waitFor(() => store.supportsCoordTopics() && store.coord.getSnapshot()?.busy === false);
  assert.equal(rpcCalls.slice(n).filter(c => c.method === "bot/dsh/connection").length, 1);
  data.hosts = [];
  await store.dshConnection(active().context, { action: "list" });
  const m = rpcCalls.length;
  await store.selectThread(goal.originThreadId);
  await store.selectThread(main.threadId);
  assert.equal(store.supportsCoordTopics(), false);
  assert.deepEqual(rpcCalls.slice(m).filter(c => c.method === "bot/dsh/connection" || (c.method === "bot/coord/watch" && c.args.enabled)), []);
});
