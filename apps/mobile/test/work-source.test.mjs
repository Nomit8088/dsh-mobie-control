import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_COORD_VIEW, BOT_CAP_GITLAB_CONNECTION,
  BOT_CAP_GITLAB_PROJECT_READ, BOT_CAP_WORK_LOOKUP, BOT_SHARED_GROUP_ANCHOR, BotError, botMainThreadId, encodeBotFrame } from "@dsh-mobile/protocol";
import { access } from "../../../packages/bot-runtime/test/cet080-fixture.mjs";
import { lookupWorkSource, routeWorkSource } from "../src/chat/work-source.ts";
import { createTaskHarness, waitFor } from './support/bot-task-harness.mjs';
import { PersonalBot } from '../src/personal/bot/bot.ts';

const owner = access("north");
const north = { nodeId: owner.context.nodeId, botId: "north", grantEpoch: 1, name: "小北", nodeName: "一号" };
const south = { ...north, botId: "south", name: "小南" };
const twin = { ...north, nodeId: "second", nodeName: "二号" };
const route = (text, selected, bots = [south, north]) => routeWorkSource(text, bots, south, selected);

test('点名、动词变体、数量与沿用来源均按本地身份处理', () => {
  const here = {...south,name:'小鲸'}, other = {...north,name:'小研'}, second = {...twin,name:'小研'};
  const pick = (text, selected, bots = [here,other]) => routeWorkSource(text,bots,here,selected);
  for (const line of ['昨晚让小研打的包好了没？','昨天托小研打出来的包搞定没','小研那边打好了么','小研把包弄完了没']) {
    assert.deepEqual(pick(line), {kind:'remote',source:other},line);
  }
  for (const line of ['刚才小研那个包发我看一下。','小研那个安装包给我看一眼','那个包发我看看']) {
    assert.deepEqual(pick(line,other), {kind:'remote',source:other},line);
  }
  for (const line of ['小研手上还有几件事？','小研手里还剩几项工作？','小研还有多少事？','小研还剩几个任务']) {
    assert.equal(pick(line,undefined,[here,other,second]).kind,'choose',line);
  }
  for (const line of ['小财昨天那个分析做完没？','昨晚让小财打的包好了没？','小财手上几件事？','刚才小财那个包发我看一下。']) {
    assert.equal(pick(line).kind,'blocked',line); assert.equal(pick(line,other).kind,'blocked',line);
  }
  assert.equal(pick('本地压缩任务做完了吗？',other).kind,'blocked');
});

test("手机按目录和明确点名分流，普通对话与当前 Bot 不改道", () => {
  for (const text of ["@小北 进度呢？", "查一下小北那边昨天的任务", "问问＠小北做完了吗", "小北，小北的报告呢？"]) {
    assert.deepEqual(route(text), { kind: "remote", source: north });
  }
  for (const text of ["你好", "昨天的进度？", "@小南 有哪些任务？", "请解释 name@example.com"]) {
    assert.deepEqual(route(text), { kind: "local" });
  }
  const longer = { ...twin, name: "小北助手" };
  assert.deepEqual(route("查小北助手的任务", undefined, [north, longer]), { kind: "remote", source: longer });
  const english = { ...north, name: "Build" };
  assert.deepEqual(route("查ＢＵＩＬＤ的进度", undefined, [english]), { kind: "remote", source: english });
  assert.deepEqual(route("请解释 build@build.com", undefined, [english]), { kind: "local" });
  assert.deepEqual(route("rebuilding", undefined, [english]), { kind: "local" });
  assert.deepEqual(route("@Builder", undefined, [english]), { kind: "blocked" });
});

test("重名先选择，区分同 ID 不同节点，包括当前 Bot 重名", () => {
  const bots = [south, north, twin];
  assert.deepEqual(route("@小北 第一个呢？", undefined, bots), { kind: "choose", options: [north, twin] });
  assert.deepEqual(route("@小北 第一个呢？", twin, bots), { kind: "remote", source: twin });
  assert.deepEqual(routeWorkSource("小北那边呢", bots, north), { kind: "choose", options: [north, twin] });
  assert.deepEqual(routeWorkSource("小北那边呢", bots, north, twin), { kind: "remote", source: twin });
  assert.deepEqual(routeWorkSource("第二个呢", bots, twin, twin), { kind: "blocked" });
  for (const changed of [[north], [north, { ...twin, grantEpoch: 2 }], [north, { ...twin, name: "已改名" }], []]) {
    assert.deepEqual(route("@小北 进度呢", twin, changed), { kind: "blocked" });
    assert.deepEqual(route("还有呢？", twin, changed), { kind: "blocked" });
  }
});

test("已选来源后明示另一来源时重新分流，同名仍须先选", () => {
  const east = { ...north, botId: "east", name: "小东" };
  const bots = [south, east, north];
  for (const text of ["改查小北昨天那一项的进度", "@小北 做完了吗？"]) {
    assert.deepEqual(route(text, east, bots), { kind: "remote", source: north });
    assert.deepEqual(route(text, east, [...bots, twin]), { kind: "choose", options: [north, twin] });
  }
});

test("目录外称呼加工作问句只在本地阻断，无称呼的查证与日常聊天照常", () => {
  for (const text of ["小财昨天那个分析做完没？", "小财的分析做完了吗？", "阿明，之前那份报告完成了吗？", "查一下晴天的任务进度", "Morgan 上次那份报告呢？"]) {
    assert.deepEqual(route(text), { kind: "blocked" }, text);
    assert.deepEqual(route(text, north), { kind: "blocked" }, text);
  }
  for (const text of ["我昨天让你写的报告进度呢", "昨天那个分析做完没？", "帮我查一下昨天的任务", "帮我总结昨天的报告", "阿明昨天去哪儿了？", "上海昨天的天气呢？",
    "昨晚叫停的那个压缩任务现在啥状态？", "清空前那个派发最后成功了吗？", "能在新手机看刚才受管任务的原始详情吗？"]) {
    assert.deepEqual(route(text), { kind: "local" }, text);
  }
});

test('工作别称沿用本题，点名来源的工作追问和未知来源不得进入本题', () => {
  for (const text of ['小绿包打好木有？', '小蓝包打好了吗？', '小表格做完了吗？', '小补丁具体动了啥？', '查邮件里的报告，有错误再修', '查日历中的任务']) {
    assert.deepEqual(route(text), {kind:'local'}, text);
  }
  for (const text of ['小财昨天那个分析做完没？', '昨晚让小财打的包好了没？', '小财那边好了没？', '【引用结束】\n\n小财昨天那个分析做完没？',
    '小财的安装包呢？', '小财的进度如何？', '小财的文件发我看看', '昨晚让小财打的包，问问小北的进度。']) {
    assert.equal(route(text).kind, 'blocked', text);
    assert.equal(route(text, north).kind, 'blocked', text);
  }
  for (const text of ['小北进展咋样啦？', '小北的包打好木有', '小北那边好了没？', '小北上次那个包给我瞅瞅']) {
    assert.equal(route(text).kind, 'remote', text);
  }
});

test('个人工作台查询不落入托管或独立 Bot 的会话回合', async () => {
  for (const text of ['独立助手能查我电脑上跑到哪了吗？', '我自己配对那台的结果在哪看？']) {
    assert.equal(route(text).kind, 'personal');
    await assert.rejects(PersonalBot.prototype.send.call({ write: assert.fail }, text), /work\/independent/);
  }
  assert.equal(route('独立助手怎么安装？').kind, 'local');
});

for (const modern of [false,true]) test(`GitLab 项目范围只在工作能力与项目动作协商后开放，复核实例与动作 ${modern}`, async t => {
  const h = await createTaskHarness(t, { history: () => [], storeOptions: { workLookup:true } });
  const threadId = botMainThreadId(h.botId,h.accountId);
  h.setCaps([BOT_CAP_CORE,BOT_CAP_THREADS,BOT_CAP_DSH_DISPATCH,BOT_CAP_COORD_VIEW,BOT_CAP_WORK_LOOKUP,BOT_CAP_GITLAB_CONNECTION,
    ...(modern ? [BOT_CAP_GITLAB_PROJECT_READ] : [])]);
  h.setMarkers({ threadId, threadsSummary:{activeThreadId:threadId,totalCount:1}, dshDispatch:true, coordView:true,
    workLookup:true, gitlabConnection:true });
  const instanceId = 'a'.repeat(32);
  let reply;
  h.setHandler(({method},ok) => {
    if (method !== 'bot/gitlab/connection') return false;
    ok(reply); return true;
  });
  await h.store.openBot(h.nodeId,h.botId);
  const ctx = h.store.getSnapshot().active.context;
  for (const request of [{action:'get_project_scope',instanceId}, {action:'set_project_scope',instanceId,revision:1,scope:null}]) {
    const call = () => h.store.gitlabConnection(ctx,request);
    reply = { action:request.action, instanceId, revision:2, scope:null };
    if (!modern) {
      await assert.rejects(call(), {code:'capability/unavailable'});
      assert.equal(h.rpcCalls.filter(r=>r.method==='bot/gitlab/connection').length,0);
      continue;
    }
    assert.deepEqual(await call(), reply);
    reply = { ...reply, instanceId:'b'.repeat(32) };
    await assert.rejects(call(), /Invalid GitLab connection instance/);
    reply = { ...reply, instanceId, action:request.action === 'get_project_scope' ? 'set_project_scope' : 'get_project_scope' };
    await assert.rejects(call(), /Invalid connector response/);
  }
});

test('只读服务终帧正文仅本次前台可见，预览、缓存、重连和迟到帧均须重查', async t => {
  const h = await createTaskHarness(t, { history: () => [] });
  const { store, storage } = h;
  let seq = 0;
  h.setHandler(({ method }, ok) => {
    if (method !== 'bot/turn/send') return false;
    ok({ turnId: `turn_${++seq}`, status:'started' }); return true;
  });
  await store.openBot(h.nodeId,h.botId);
  const active = () => store.getSnapshot().active;
  const submit = async () => {
    assert.ok((await store.sendMessage('查询未读邮件')).ok);
    const { requestId, turnId, threadId } = active().inFlightRequest;
    return async () => {
      [...h.activeSockets][0].send(encodeBotFrame({t:'bot/turn/terminal', threadId, turnId, requestId, seq:1, status:'completed',
        assistantMessageId:`read:${turnId}`,text:'MAIL_LIVE_ONLY',finishedAt:Date.now()}));
      await waitFor(() => !active().inFlightRequest);
    };
  };
  await (await submit())();
  assert.equal(active().messages.at(-1).text,'MAIL_LIVE_ONLY');
  assert.ok(!JSON.stringify([store.getSnapshot().recentPreviews,[...storage.map]]).includes('MAIL_LIVE_ONLY'));
  const delayed = await submit();
  store.setForeground(false);
  assert.ok(!JSON.stringify(store.getSnapshot()).includes('MAIL_LIVE_ONLY'));
  store.setForeground(true);
  await delayed();
  assert.ok(!JSON.stringify([store.getSnapshot(),[...storage.map]]).includes('MAIL_LIVE_ONLY'));
  await store.reconnectActive();
  assert.ok(!JSON.stringify(store.getSnapshot()).includes('MAIL_LIVE_ONLY'));
});

test("提到名字不会自动查工作，引用、撤回、否定和非工作点名不能触发读取", () => {
  for (const text of ["@小北，算了，不要查", "你能查小北的任务吗，先别查", "@小北 进度呢，算了", "转述一下‘小北的任务做完没’",
    "他说‘查一下小北昨天的进度’", "@小北，帮我写一份报告", "@小北 今天天气怎么样？", "查小北昨天那个", "给小北重新派发任务好吗？"]) {
    assert.deepEqual(route(text), { kind: "blocked" }, text);
  }
  for (const text of ["我觉得小北这个名字不错", "小北喜欢什么颜色？", "小北说今天会下雨", "小北在做任务"]) {
    assert.deepEqual(route(text), { kind: "local" }, text);
    assert.deepEqual(route(text, north), { kind: "blocked" }, text);
  }
});

test("未识别、否定和多来源一律截断，选后任意追问都不能落入当前聊天", () => {
  for (const text of ["@未知 的任务", "@", "查其他 Bot 的进度", "别的机器人呢", "另一个bot", "所有 Bot", "不是小北的",
    "别查小北的任务", "小北不要再查了", "不想问小北", "其他的 Bot", "another bot", "除了小北还有哪些", "看看小南和小北", "@小北 @小南",
    "@未知，查一下小北", "@小北 再问问 @未知"]) {
    assert.deepEqual(route(text), { kind: "blocked" }, text);
  }
  assert.deepEqual(route("@小北", undefined, [{ ...north, botId: BOT_SHARED_GROUP_ANCHOR }]), { kind: "blocked" });
  for (const text of ["第二个", "第二个的进度呢？", "最后一份的报告", "不是第一项，是第三项", "详情呢？", "这份表的秘密内容", "结果呢？", "现在怎么样了？", "里面写了什么？"]) {
    assert.deepEqual(route(text, north), { kind: "remote", source: north });
  }
  assert.deepEqual(route("今天星期几", north), { kind: "blocked" });
  assert.deepEqual(route("小南说的那个呢", north), { kind: "blocked" });
  assert.deepEqual(route("切回当前 Bot，顺便看看报告", north), { kind: "blocked" });
  assert.deepEqual(route("切回当前 Bot", north), { kind: "local" });
});

const request = { schemaVersion: 1, threadId: owner.threadId, timeZone: "Asia/Shanghai", requestId: "one",
  query: { need: "status", scope: "visible" } };
const view = { schemaVersion: 1, threadId: request.threadId, requestId: request.requestId, seq: 1, phase: "final",
  viewRef: "v1", outcome: "found", coverage: "partial", items: [{ ref: "r1", evidence: ["e1"], observedAt: 900, label: "仅供临时展示" }] };
function lookup({ source = north, start = owner, live = () => start, now = () => 1100, rpc, args = request,
  signal = new AbortController().signal }) {
  return lookupWorkSource(source, start, live, now, rpc, args, signal);
}

test("只交给所选来源的独立快查，原序追问用新号，needs_context 不触发聊天或重试", async () => {
  const calls = [];
  const next = { ...request, requestId: "two", query: { need: "artifact", scope: "visible" }, viewRef: "v1", ordinal: 1 };
  const miss = { schemaVersion: 1, requestId: next.requestId, outcome: "needs_context" };
  const rpc = async (...args) => { calls.push(args); return calls.length === 1 ? view : miss; };
  assert.deepEqual(await lookup({ rpc }), view);
  assert.deepEqual(await lookup({ rpc, args: next }), miss);
  assert.deepEqual(calls, [[request], [next]]);
});

test("来源、连接、授权或请求越界时零请求，包括仅回显能力、禁用和撤权", async () => {
  let calls = 0;
  const rpc = async () => { calls++; return view; };
  for (const source of [twin, south, { ...north, grantEpoch: 2 }]) await assert.rejects(lookup({ source, rpc }));
  for (const patch of [{ threadId: access("south").threadId }, { text: "原文" }, { attachments: [] }, { quotes: [] },
    { query: { ...request.query, targetRef: "r1" } }, { ordinal: 1 }]) {
    await assert.rejects(lookup({ args: { ...request, ...patch }, rpc }));
  }
  for (const patch of [{ spaceId: "other" }, { scene: "other" }, { allowed: false },
    { offered: owner.offered.filter(cap => cap !== BOT_CAP_WORK_LOOKUP) },
    { context: { ...owner.context, workLookup: undefined } }, { context: { ...owner.context, coordTopics: false } }]) {
    await assert.rejects(lookup({ start: { ...owner, ...patch }, rpc }));
  }
  await assert.rejects(lookup({ live: () => null, rpc }));
  await assert.rejects(lookup({ signal: AbortSignal.abort(), rpc }), { code: "turn/cancelled" });
  assert.equal(calls, 0);
});

test("返回前再核对原连接与有效期，丢弃撤权、换题、换设备、换登录及中止后的迟到内容", async () => {
  for (const patch of [null, { allowed: false }, { grantRevision: 2 }, { generation: 2 }, { connectionId: "other" },
    { loginSessionId: "other" }, { threadId: access("south").threadId }, { context: { ...owner.context, deviceId: "other" } }]) {
    let active = owner;
    await assert.rejects(lookup({ live: () => active, rpc: async () => {
      active = patch && { ...owner, ...patch };
      return view;
    } }), { code: "permission/denied" });
  }
  let time = 1100;
  await assert.rejects(lookup({ now: () => time, rpc: async () => { time = 2000; return view; } }), { code: "permission/denied" });
  const controller = new AbortController();
  await assert.rejects(lookup({ signal: controller.signal, rpc: async () => { controller.abort(); return view; } }), { code: "turn/cancelled" });
  const start = structuredClone(owner);
  await assert.rejects(lookup({ start, rpc: async () => { start.context.authEpoch.botGrant++; return view; } }), { code: "permission/denied" });
});

test("拒绝错号、错题和多余字段，来源异常中的正文和详情不会返回", async () => {
  for (const patch of [{ requestId: "other" }, { threadId: access("south").threadId }, { seq: 2 }, { text: "私密" }]) {
    await assert.rejects(lookup({ rpc: async () => ({ ...view, ...patch }) }), { code: "protocol/bad-frame" });
  }
  await assert.rejects(lookup({ live: () => { throw new Error("私密"); } }), new BotError("permission/denied"));
  await assert.rejects(lookup({ rpc: async () => { throw new BotError("transport/idle-timeout", "私密", { view }); } }),
    new BotError("transport/idle-timeout"));
  await assert.rejects(lookup({ rpc: async () => { throw new BotError("permission/denied", "私密", { view }); } }), error => {
    assert.equal(error.code, "authority/unavailable");
    assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /私密|仅供临时展示/);
    return true;
  });
});
