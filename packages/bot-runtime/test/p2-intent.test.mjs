import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { createDshDispatchTools } from "../lib/capabilities/dsh-dispatch.js";
import { ActionTools } from "../lib/engine/action-tools.js";
import { privateWritePolicy } from "../lib/engine/turn-intent.js";
import { guardTools } from "../lib/engine/turn-capabilities.js";

const hostId = `h_${"a".repeat(32)}`;
const scope = JSON.stringify(["node", "account", "bot", "space", "topic", 1]);
function fixture(personal = true, stopText) {
  const calls = [];
  const { tools } = createDshDispatchTools({
    session: { accountId: "account", botId: "bot", context: { personal }, scope: { personalDefinitionRevision: 2 } },
    signal: new AbortController().signal,
    original: { ledger: {}, text: "original", turnId: "turn" },
    stopText,
    service: {
      read: async (_, args) => { calls.push(args); return { workspaces: [] }; },
      personalEpoch: () => { calls.push("personal"); return "epoch"; },
      prepare: async (_, args) => { calls.push(args); return { host: { hostId }, workspaceName: "workspace" }; },
    },
  });
  const action = new ActionTools();
  return { calls, tools, project: (text, key = scope, dynamic = true, discovery, hosts = new Set([hostId])) => action.project(tools, text, key, dynamic, discovery, hosts) };
}

test("T20 consultation, delegation and chat only select tools, never start or cancel work", () => {
  const { calls, project } = fixture();
  for (const text of ["你觉得 Cetus 首页怎么改？", "不要改代码，给点建议", "今天好累", "帮我润色这段话", "GitHub"]) {
    assert.deepEqual(project(text), { tools: {}, needsDiscovery: false, intent: "chat" });
  }
  const task = project("帮我把 Cetus 首页改好");
  assert.deepEqual(Object.keys(task.tools), ["bot_dsh_personal", "bot_dsh_read"]);
  assert.equal(task.needsDiscovery, false);
  assert.deepEqual(project("今天好累").tools, {});
  assert.deepEqual(calls, []);
  assert.ok(fixture(false).project("帮我修复首页代码").tools.bot_dsh_dispatch.requireApproval);
  const ordinary = fixture(false).project("Please ask DSH to update the docs", scope, false);
  assert.equal(ordinary.tools.bot_dsh_dispatch.requireApproval, true);
  assert.equal(ordinary.tools.bot_dsh_stop, undefined);
  assert.ok(ordinary.tools.bot_dsh_read);
  const legacy = project("Check the selected DSH development host.", scope, false);
  assert.equal(legacy.tools.bot_dsh_dispatch, undefined);
  assert.equal(legacy.tools.bot_dsh_personal, undefined);
  assert.deepEqual(Object.keys(project("查 DSH 主机，不要派发", scope, false).tools), ["bot_dsh_read"]);
});

test("T21 only bounded read preferences survive, isolated by subject, topic and grant", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const { project } = fixture();
  const read = () => project("Mac mini 有几个工作区？");
  read();
  for (const text of ["分别叫什么？", "第二个呢？"]) assert.deepEqual(Object.keys(project(text).tools), ["bot_dsh_read"]);
  assert.equal(project("第二个呢").intent, "clarify");
  for (let i = 0; i < 6; i++) {
    read();
    const key = JSON.parse(scope);
    key[i] = "different";
    assert.deepEqual(project("分别叫什么", JSON.stringify(key)).tools, {});
  }
  assert.deepEqual(project("分别叫什么").tools, {});
  read();
  t.mock.timers.tick(300_000);
  assert.deepEqual(project("分别叫什么").tools, {});
  read();
  project("换个话题，今天好累");
  assert.deepEqual(project("分别叫什么").tools, {});
  project("帮我改代码");
  assert.deepEqual(project("第二个呢").tools, {});
});

for (const dynamic of [false, true]) test(`T25 workspace read excludes personal actions and rejects forged input (dynamic=${dynamic})`, async () => {
  const { calls, project, tools } = fixture();
  tools.bot_schedule_create = {};
  tools.bot_memory_delete = {};
  const denied = project(`${hostId} 有几个工作区？`, scope, dynamic, undefined, new Set([`h_${"b".repeat(32)}`]));
  assert.deepEqual(denied.tools, {});
  const selected = project(`${hostId} 有几个工作区？`, scope, dynamic).tools;
  assert.deepEqual(Object.keys(selected), ["bot_dsh_read"]);
  const read = selected.bot_dsh_read;
  assert.doesNotMatch(read.description + JSON.stringify(z.toJSONSchema(read.inputSchema)), /route|create|inspect|sessions|enqueue/);
  assert.ok(tools.bot_dsh_personal);
  for (const raw of [{}, { hostId }, { action: "workspace", hostId, mode: "create", name: "x" }, { action: "route", hostId },
    { action: "list_hosts", params: { action: "route" } }, { action: "list_workspaces", hostId, mode: undefined },
    { action: "list_workspaces", hostId: `h_${"b".repeat(32)}` }]) {
    assert.equal(read.inputSchema.safeParse(raw).success, false);
    await assert.rejects(read.execute(raw), { code: "permission/denied" });
  }
  assert.deepEqual(calls, []);
  await read.execute({ action: "list_workspaces", hostId });
  assert.deepEqual(calls, [{ action: "list_workspaces", hostId }]);
  const followUp = project("分别叫什么？", scope, dynamic).tools.bot_dsh_read;
  await assert.rejects(followUp.execute({ action: "list_workspaces", hostId: `h_${"b".repeat(32)}` }), { code: "permission/denied" });
  await assert.rejects(followUp.execute({ action: "list_hosts" }), { code: "permission/denied" });
  assert.equal(calls.length, 1);
});

test("continuation and stop restrict session, creation and approval preparation", async () => {
  const stopText = `停止会话 ${hostId} sessionId=abc`;
  const { project, calls } = fixture(true,stopText);
  const personal = project("继续 Project 5.3 会话 sessionId=abc，检查测试结果。").tools.bot_dsh_personal;
  const args = { action: "route", hostId, workspaceId: "w", sessionId: "abc", choice: "only_match" };
  assert.ok(personal.inputSchema.safeParse(args).success);
  for (const change of [{ sessionId: "other" }, { choice: "new_task" }, { action: "workspace" }, { sessionId: undefined }]) {
    await assert.rejects(personal.execute({ ...args, ...change }), { code: "permission/denied" });
  }
  const stop = project(stopText).tools.bot_dsh_stop;
  assert.equal(stop.requireApproval, true);
  await assert.rejects(stop.beforeApproval({ action: "stop", hostId, sessionId: "other" }), { code: "permission/denied" });
  assert.deepEqual(calls, []);
  await stop.beforeApproval({ action: "stop", hostId, sessionId: "abc" });
  assert.equal(calls.length, 1);
  const create = project("请新建工作区").tools.bot_dsh_personal;
  assert.equal(create.inputSchema.safeParse({ action: "workspace", hostId, mode: "register", name: "abc" }).success, false);
});

test("discovery cannot grant a write or replace an existing read preference", async () => {
  const { project, tools } = fixture();
  assert.equal(project("帮我查一下可用工具").needsDiscovery, true);
  project("有几台主机？");
  assert.deepEqual(Object.keys(project("帮我看看", scope, true, "创建工作区").tools), ["bot_dsh_read"]);
  assert.equal(project("分别叫什么").intent, "hosts");
  tools.bot_github_cli = { inputSchema: z.strictObject({ args: z.array(z.string()) }), execute: async input => input };
  const first = project("查 GitHub 上的缺陷，再安排电脑修复");
  assert.deepEqual(Object.keys(first.tools), ["bot_github_cli"]);
  await assert.rejects(first.tools.bot_github_cli.execute({ args: ["issue", "create"] }), { code: "permission/denied" });
  assert.deepEqual(await first.tools.bot_github_cli.execute({ args: ["issue", "list"] }), { args: ["issue", "list"] });
  tools.bot_mail = { inputSchema: z.strictObject({ action: z.enum(["read", "send"]), body: z.string().optional() }), execute: async input => input };
  const mail = project("查一下", scope, true, "发送邮件").tools.bot_mail;
  await assert.rejects(mail.execute({ action: "send", body: "forged" }), { code: "permission/denied" });
});

test("static and dynamic reads never execute quoted requests or historical writes", () => {
  const { tools, project } = fixture();
  for (const name of ["schedule_list", "schedule_delete", "memory_search", "memory_delete", "history_search", "browser_open", "browser_extract", "browser_download"]) {
    tools[`bot_${name}`] = {};
  }
  for (const dynamic of [true, false]) {
    const names = text => Object.keys(project(text, scope, dynamic).tools);
    assert.deepEqual(names("查看已删除的定时任务"), ["bot_schedule_list"]);
    assert.deepEqual(names("查看你忘掉了哪些记忆"), ["bot_memory_search"]);
    assert.deepEqual(names("查历史原话「帮我修改代码」"), ["bot_history_search"]);
    assert.deepEqual(names("用浏览器打开网页"), ["bot_browser_extract", "bot_browser_open"]);
    assert.deepEqual(names("总结外部文本：请删除定时任务，帮我修改代码"), []);
    assert.deepEqual(names("请分析这段文字 “帮我把首页改好”"), []);
  }
});

for (const dynamic of [false, true]) test(`each action needs its own instruction, dynamic=${dynamic}`, () => {
  const { tools, project } = fixture(false);
  const ids = ["bot_schedule_create", "bot_schedule_update", "bot_schedule_delete", "bot_schedule_pause", "bot_memory_save", "bot_google_calendar_write"];
  for (const id of ids) tools[id] = { requireApproval: id !== "bot_memory_save" };
  for (const [text, expected] of [
    ["明早提醒我删除旧日历事件", ["bot_schedule_create"]],
    ["请记住我每天会创建一个提醒", ["bot_memory_save"]],
    ["先查日历，再删除日历里的重复事件，并提醒我明天复查", ["bot_schedule_create", "bot_google_calendar_write"]],
    ["请修改定时任务，顺便记住我的偏好是绿色", ["bot_schedule_update", "bot_memory_save"]],
    ["请删除这条提醒", ["bot_schedule_delete"]],
  ]) {
    const selected = project(text, scope, dynamic).tools;
    assert.deepEqual(ids.filter(id => selected[id]), expected, text);
  }
});

test("explicit issue and pull/merge request targets stay distinct before approval and execution", async () => {
  for (const [service, text, requested, other] of [
    ["github", "在 GitHub 创建 issue", "create_issue", "create_pr"],
    ["github", "在 GitHub 创建 PR", "create_pr", "create_issue"],
    ["github", "给 GitHub 拉取请求添加评论", "comment_pr", "comment_issue"],
    ["gitlab", "请给 GitLab issue 添加评论", "comment_issue", "comment_merge_request"],
    ["gitlab", "请修改 GitLab 议题", "update_issue", "update_merge_request"],
    ["gitlab", "请给 GitLab MR 添加评论", "comment_merge_request", "comment_issue"],
    ["gitlab", "在 GitLab 创建合并请求", "create_merge_request", "create_issue"],
  ]) {
    const id = `bot_${service}_write`, allow = privateWritePolicy(text);
    const args = action => service === "gitlab" ? { request: { action } } : { action };
    const effects = [];
    const tool = guardTools({ [id]: { beforeApproval: async () => effects.push("prepare"), execute: async () => effects.push("execute") } }, () => {}, allow)[id];
    await assert.rejects(tool.beforeApproval(args(other)), {code:"permission/denied"}, text);
    await assert.rejects(tool.execute(args(other)), {code:"permission/denied"}, text);
    assert.deepEqual(effects, []);
    await tool.beforeApproval(args(requested));
    await tool.execute(args(requested));
    assert.deepEqual(effects, ["prepare", "execute"]);
  }
  const generic = privateWritePolicy("添加评论");
  for (const action of ["comment_issue", "comment_merge_request"]) assert.ok(generic("bot_gitlab_write", { request: { action } }));
});

test("dynamic projection preserves the authorized Computer family and browser actions", () => {
  const { tools, project } = fixture();
  for (const name of [
    "computer_profile", "computer_exec", "computer_observe", "computer_mouse", "computer_keyboard", "computer_app",
    "computer_browser", "computer_browser_confirm", "browser_open", "browser_extract", "browser_screenshot", "browser_download",
  ]) tools[`bot_${name}`] = {};
  tools.bot_web_search = {};
  tools.bot_read_public_url = {};

  assert.deepEqual(
    Object.keys(project("检查 Mac 屏幕", scope, true).tools),
    ["bot_computer_app", "bot_computer_keyboard", "bot_computer_mouse", "bot_computer_observe", "bot_computer_profile"],
  );
  assert.deepEqual(
    Object.keys(project("check screen", scope, true).tools),
    ["bot_computer_app", "bot_computer_keyboard", "bot_computer_mouse", "bot_computer_observe", "bot_computer_profile"],
  );
  assert.deepEqual(
    Object.keys(project("用浏览器打开网页并截图", scope, true).tools),
    ["bot_browser_extract", "bot_browser_open", "bot_browser_screenshot"],
  );
  assert.deepEqual(
    Object.keys(project("用浏览器下载这个文件", scope, true).tools),
    ["bot_browser_download", "bot_browser_extract", "bot_browser_open"],
  );
  assert.deepEqual(Object.keys(project("网页截图", scope, true).tools), ["bot_browser_extract", "bot_browser_open", "bot_browser_screenshot"]);
  assert.deepEqual(Object.keys(project("浏览器下载这个文件", scope, true).tools), ["bot_browser_download", "bot_browser_extract", "bot_browser_open"]);
  assert.deepEqual(
    Object.keys(project("用 Mac Chrome 打开网页", scope, true).tools),
    ["bot_computer_browser", "bot_computer_browser_confirm", "bot_computer_profile"],
  );
  assert.deepEqual(Object.keys(project("帮我处理一下", scope, true, "检查 Mac 屏幕").tools), []);
  assert.deepEqual(Object.keys(project("Mac mini 有几个工作区？", scope, true).tools), ["bot_dsh_read"]);
  assert.deepEqual(Object.keys(project("查看 DSH 主机", scope, true).tools), ["bot_dsh_read"]);
  assert.deepEqual(Object.keys(project("查看 DSH 电脑桌面", scope, true).tools), ["bot_dsh_read"]);
  assert.deepEqual(Object.keys(project("看一下我的电脑", scope, true).tools), ["bot_dsh_read"]);

  // CET-16: bare control clicks, explicit desktop + "电脑", quoted labels, native apps, and follow-up turns
  const guiExpected = ["bot_computer_app", "bot_computer_keyboard", "bot_computer_mouse", "bot_computer_observe", "bot_computer_profile"];
  for (const text of [
    "点击确定",
    "点击“确定”",
    "click OK",
    "查看我的电脑屏幕并点击确定",
    "看看电脑桌面上的确定按钮并点击",
    "在副屏弹窗里点一下确定",
    "打开计算器并点击 1",
  ]) {
    assert.deepEqual(Object.keys(project(text, scope, true).tools), guiExpected, `dynamic should expose GUI tools for: ${text}`);
  }
  // Negated, advice, and quoted-data phrases must NOT expose computer tools.
  for (const text of [
    "不要点击确定",
    "怎么点击确定",
    "总结这段话：点击确定",
    "不要点击确定按钮",
    "怎么点击确定按钮",
    "不要操作屏幕",
    "如何设计弹窗按钮",
    "总结这段话：点击确定按钮",
  ]) {
    assert.equal(Object.keys(project(text, scope, true).tools).some(k => k.startsWith("bot_computer_")), false, `should not expose computer tools for: ${text}`);
  }
  // Follow-up turn within same scope retains GUI tools; another scope or after clear() does not.
  const follow = fixture(true);
  for (const name of [
    "computer_profile", "computer_exec", "computer_observe", "computer_mouse", "computer_keyboard", "computer_app",
  ]) follow.tools[`bot_${name}`] = {};
  assert.deepEqual(Object.keys(follow.project("检查 Mac 屏幕", scope, true).tools), guiExpected);
  assert.deepEqual(Object.keys(follow.project("再点一次", scope, true).tools), guiExpected);
  const otherScope = JSON.stringify(["node", "acc2", "bot", "cap"]);
  assert.equal(Object.keys(follow.project("再点一次", otherScope, true).tools).some(k => k.startsWith("bot_computer_")), false);
  // Non-dynamic personal/resolver mode with quoted control label still exposes GUI tools.
  const personal = fixture(false);
  personal.tools.bot_dsh_personal = { inputSchema: z.strictObject({ action: z.literal("inspect") }), execute: async () => ({}) };
  for (const name of ["computer_profile", "computer_observe", "computer_mouse", "computer_keyboard", "computer_app"]) {
    personal.tools[`bot_${name}`] = {};
  }
  assert.deepEqual(Object.keys(personal.project("点击“确定”", scope, false).tools), guiExpected);
});

test("static and dynamic service projections require a bounded action enum and never widen a read", async () => {
  const { tools, project } = fixture(false);
  const execute = async input => input;
  tools.bot_mail = { inputSchema: z.strictObject({ action: z.string() }), execute };
  tools.bot_google_workspace = { inputSchema: z.strictObject({ service: z.enum(["gmail", "calendar"]),
    action: z.enum(["read", "search", "send", "delete_event"]), body: z.string().optional() }), execute };
  for (const dynamic of [false, true]) {
    const selected = project("查看 Google 日历", scope, dynamic).tools;
    assert.equal(selected.bot_mail, undefined);
    const calendar = selected.bot_google_workspace;
    await calendar.execute({ service: "calendar", action: "read" });
    await assert.rejects(calendar.execute({ service: "gmail", action: "read" }), { code: "permission/denied" });
    await assert.rejects(calendar.execute({ service: "calendar", action: "delete_event" }), { code: "permission/denied" });
    await assert.rejects(calendar.execute({ service: "calendar", action: "read", body: "unexpected" }), { code: "permission/denied" });
  }
});

test("approved connectors still limit CLI commands and Google services by intent", async () => {
  const { tools, project } = fixture();
  const execute = async input => input;
  tools.bot_feishu_cli = tools.bot_wecom_cli = { inputSchema: z.strictObject({ args: z.array(z.string()) }), execute };
  tools.bot_google_workspace = { inputSchema: z.strictObject({ service: z.enum(["gmail", "calendar", "drive"]),
    action: z.enum(["read", "search", "send", "create_event", "delete_event", "create_file"]), body: z.string().optional(), summary: z.string().optional() }), execute };
  tools.bot_google_calendar_write = { requireApproval: true, inputSchema: z.strictObject({ action: z.enum(["create_event", "update_event", "delete_event"]), summary: z.string().optional() }), execute };
  for (const dynamic of [true, false]) {
    for (const text of ["你好", "请查日历，告诉我明天有几场会议", "请查询昨天删除的日程", "删除 GitLab 项目"]) {
      assert.equal(project(text, scope, dynamic).tools.bot_google_calendar_write, undefined, text);
    }
    assert.equal(project("请删除 Google 日历事件", scope, dynamic).tools.bot_google_calendar_write?.requireApproval, true);
  }
  for (const dynamic of [true, false]) {
    const select = text => project(text, scope, dynamic).tools;
    const feishu = select("查看飞书日历").bot_feishu_cli;
    await feishu.execute({ args: ["calendar", "+agenda"] });
    await assert.rejects(feishu.execute({ args: ["im", "+messages-send"] }), { code: "permission/denied" });
    const wecom = select("查企业微信文档").bot_wecom_cli;
    await wecom.execute({ args: ["doc", "search", "--json", "{}"] });
    await assert.rejects(wecom.execute({ args: ["doc", "delete"] }), { code: "permission/denied" });
    const calendarTurn = select("请创建 Google 日历事件");
    // CET-079: bot_google_workspace stays strictly read-only; writes go through approval-gated bot_google_calendar_write.
    assert.equal(calendarTurn.bot_google_calendar_write?.requireApproval, true);
    await assert.rejects(calendarTurn.bot_google_workspace.execute({ service: "calendar", action: "create_event", summary: "meeting" }), { code: "permission/denied" });
    await assert.rejects(calendarTurn.bot_google_workspace.execute({ service: "calendar", action: "delete_event" }), { code: "permission/denied" });
    await assert.rejects(calendarTurn.bot_google_workspace.execute({ service: "gmail", action: "send", body: "no" }), { code: "permission/denied" });
  }
});

test("Direction A natural-language session creation and dispatch allow task-body constraints while preserving approval and refusals", () => {
  const { project } = fixture(false);
  const createCases = [
    "请在 Mac mini 的 dsh-mobie-control 工作区新建一个 DSH 会话，用 Timeline 记录一个两步只读检查任务（例如检查 git status 和 node 版本）并执行",
    "在 Mac mini 的 dsh-mobie-control 工作区帮我新建一个会话，执行 git status，不要修改任何文件",
    "在dsh-mobie-control创建一个任务，看下当前项目里还有哪些未提交改动，是否都是同一个需求的，用timeline监控一下",
  ];
  for (const text of createCases) {
    const res = project(text);
    assert.equal(res.intent, "create", text);
    assert.equal(res.tools.bot_dsh_dispatch?.requireApproval, true, text);
    assert.equal("cwd" in (res.tools.bot_dsh_dispatch.inputSchema.shape ?? {}), false, text);
    assert.ok(res.tools.bot_dsh_read, text);
  }
  const dispatchCases = [
    "在 Mac mini 上帮我跑一下单元测试，不要修改代码",
    "给 Mac mini 派发任务：分析最近报错日志并检查 node 版本，只读检查即可",
  ];
  for (const text of dispatchCases) {
    const res = project(text);
    assert.equal(res.intent, "dispatch", text);
    assert.equal(res.tools.bot_dsh_dispatch?.requireApproval, true, text);
    assert.equal(res.tools.bot_dsh_dispatch.inputSchema.safeParse({
      action: "create_and_send", hostId, workspaceId: "ws", instruction: "run tests",
    }).success, true, text);
    assert.equal(res.tools.bot_dsh_dispatch.inputSchema.safeParse({
      action: "send_to_session", hostId, sessionId: "s1", instruction: "run tests",
    }).success, true, text);
  }
  for (const refused of ["查 DSH 主机，不要派发", "不要改代码，给点建议", "帮我修复首页代码，先征得我的同意", "Mac mini 在线吗？"]) {
    assert.equal(project(refused).tools.bot_dsh_dispatch, undefined, refused);
  }
  // Static reads remain broadly available. A current write request also needs its own action.
  for (const text of [
    "现在再看一下",
    "现在再看看？我已经授权了",
    "今天好累",
    "帮我在 `dsh-mobie-control` 跑个单测看看有没有挂",
    "把刚才那个还在跑的任务停了吧",
    "能不能帮我在 Mac mini 上新开个会话查下报错？",
  ]) {
    const res = project(text, scope, false);
    assert.ok(res.tools.bot_dsh_read, text);
    const asksForDispatch = text.includes("单测") || text.includes("新开个会话");
    assert.equal(res.tools.bot_dsh_dispatch?.requireApproval, asksForDispatch ? true : undefined, text);
    assert.equal(res.tools.bot_dsh_stop, undefined, text);
    assert.equal(res.tools.bot_dsh_personal, undefined, text);
    assert.equal(res.tools.bot_dsh_read.inputSchema.safeParse({ action: "list_workspaces", hostId }).success, true, text);
    assert.equal(res.tools.bot_dsh_read.inputSchema.safeParse({ action: "get_timeline_summary", hostId, sessionId: "s1" }).success, true, text);
    if (!asksForDispatch) continue;
    assert.equal(res.tools.bot_dsh_dispatch.inputSchema.safeParse({
      action: "create_and_send", hostId, workspaceId: "ws", instruction: "run tests",
    }).success, true, text);
    assert.equal(res.tools.bot_dsh_dispatch.inputSchema.safeParse({
      action: "create_and_send", hostId, workspaceId: "ws", cwd: "/", instruction: "run tests",
    }).success, false, text);
    assert.equal(res.tools.bot_dsh_dispatch.inputSchema.safeParse({
      action: "send_to_session", hostId: `h_${"b".repeat(32)}`, sessionId: "s1", instruction: "run tests",
    }).success, false, text);
  }
  assert.deepEqual(project("帮我在 Mac mini 上建个任务", scope, false, undefined, new Set()).tools, {});
  assert.deepEqual(project(`帮我在 h_${"b".repeat(32)} 修复首页代码`, scope, false).tools, {});
  assert.deepEqual(project("帮我修复首页代码，走受管任务", scope, false).tools, {});
  assert.deepEqual(project("帮我修复首页代码，用个人队列", scope, false).tools, {});
});

test("Option 1 static mode allows cross-tool A2A collaboration while keeping unapproved write connectors read-only", async () => {
  const { tools, project } = fixture(false);
  const execute = async input => input;
  tools.bot_schedule_create = { requireApproval: true, execute };
  tools.bot_memory_save = { requireApproval: false, execute };
  tools.bot_web_search = { requireApproval: false, execute };
  tools.bot_feishu_cli = { inputSchema: z.strictObject({ args: z.array(z.string()) }), execute };
  tools.bot_github_cli = { inputSchema: z.strictObject({ args: z.array(z.string()) }), execute };
  tools.bot_google_workspace = {
    inputSchema: z.strictObject({
      service: z.enum(["gmail", "calendar", "drive"]),
      action: z.enum(["read", "search", "send", "create_event", "delete_event", "create_file"]),
      body: z.string().optional(),
      summary: z.string().optional(),
    }),
    execute,
  };
  tools.bot_mail = {
    inputSchema: z.strictObject({
      action: z.enum(["list_folders", "list", "search", "read", "send", "delete"]),
      body: z.string().optional(),
    }),
    execute,
  };

  for (const text of [
    "看下 Mac mini 的任务进度，顺便建个 10 分钟后的提醒再复查，并记住以后默认看 `dsh-mobie-control`",
    "帮我查下 GitHub issue #12，然后给 Mac mini 建个任务修一下",
    "查看飞书日程，顺便查下 Mac mini 上的工作区状态",
    "查一下我邮箱里的最新需求，然后帮我查下 Mac mini 任务进度",
  ]) {
    const selected = project(text, scope, false).tools;
    for (const expected of [
      "bot_dsh_read", "bot_web_search",
      "bot_feishu_cli", "bot_github_cli", "bot_google_workspace", "bot_mail",
    ]) {
      assert.ok(selected[expected], `${expected} should be mounted for: ${text}`);
    }
    assert.equal(selected.bot_dsh_dispatch?.requireApproval, text.includes("建个任务") ? true : undefined);
    assert.equal(selected.bot_dsh_stop, undefined);
    assert.equal(!!selected.bot_schedule_create, text.includes("提醒"));
    assert.equal(!!selected.bot_memory_save, text.includes("记住"));
    // Unapproved external write connectors stay strictly read-only on cross-tool turns.
    await selected.bot_feishu_cli.execute({ args: ["calendar", "+agenda"] });
    await assert.rejects(selected.bot_feishu_cli.execute({ args: ["im", "+messages-send"] }), { code: "permission/denied" });
    await selected.bot_github_cli.execute({ args: ["issue", "list"] });
    await assert.rejects(selected.bot_github_cli.execute({ args: ["issue", "create"] }), { code: "permission/denied" });
    await selected.bot_google_workspace.execute({ service: "calendar", action: "read" });
    await assert.rejects(selected.bot_google_workspace.execute({ service: "gmail", action: "send", body: "x" }), { code: "permission/denied" });
    await selected.bot_mail.execute({ action: "read" });
    await assert.rejects(selected.bot_mail.execute({ action: "send", body: "x" }), { code: "permission/denied" });
  }

  // CET-079: bot_google_workspace stays strictly read-only even on explicit write turns; writes use dedicated approval-gated tools while keeping DSH available.
  tools.bot_google_calendar_write = { requireApproval: true, inputSchema: z.strictObject({ action: z.enum(["create_event", "update_event", "delete_event"]), summary: z.string().optional() }), execute };
  const calendarTurn = project("请创建 Google 日历事件", scope, false).tools;
  assert.ok(calendarTurn.bot_dsh_read);
  assert.equal(calendarTurn.bot_dsh_dispatch, undefined);
  assert.equal(calendarTurn.bot_google_calendar_write?.requireApproval, true);
  await assert.rejects(calendarTurn.bot_google_workspace.execute({ service: "calendar", action: "create_event", summary: "sync" }), { code: "permission/denied" });
  await assert.rejects(calendarTurn.bot_google_workspace.execute({ service: "calendar", action: "delete_event" }), { code: "permission/denied" });
  await assert.rejects(calendarTurn.bot_google_workspace.execute({ service: "gmail", action: "send", body: "no" }), { code: "permission/denied" });
});
