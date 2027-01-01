import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { createDshDispatchTools } from "../lib/capabilities/dsh-dispatch.js";
import { ActionTools } from "../lib/engine/action-tools.js";

const hostId = `h_${"a".repeat(32)}`;
const other = `h_${"b".repeat(32)}`;
const scope = JSON.stringify(["node", "account", "bot", "space", "thread", 1]);
function fixture() {
  const { tools } = createDshDispatchTools({ service: {}, session: { context: {}, scope: {} }, signal: new AbortController().signal });
  const router = new ActionTools();
  Object.assign(tools, {
    bot_github_cli: { inputSchema: z.strictObject({ args: z.array(z.string()) }), execute: async x => x },
    bot_mail: { inputSchema: z.strictObject({ action: z.enum(["read", "send"]), body: z.string().optional() }), execute: async x => x },
    bot_google_workspace: { inputSchema: z.strictObject({ service: z.enum(["calendar", "gmail"]), action: z.enum(["read", "send", "create_event"]) }), execute: async x => x },
    bot_gitlab_read: {}, bot_web_search: {}, bot_read_public_url: {}, bot_schedule_list: {}, bot_schedule_create: { requireApproval: true },
    bot_computer_exec: {}, bot_computer_mouse: {}, bot_computer_observe: {}, bot_computer_profile: {},
  });
  const project = (text, context = {}, key = scope, hosts = new Set([hostId])) => router.project(tools, text, key, true, undefined, hosts, context);
  return { router, tools, project };
}

test("P3 cold chat, multi-host work, pending changes and cross-tool cards keep host and approval fences", async () => {
  for (const [text, context] of [
    ["分别检查 Mac mini 和 DAISY 两台电脑的工作区，然后在 DAISY 上新建会话跑一遍只读检查"],
    ["把刚才那个待确认派发卡片的模型换成 gpt-5.4，改派到 DAISY 上", { pendingDispatchContext: "pending" }],
    ["帮我查下 GitHub issue #12，然后给 Mac mini 建个任务修一下"],
    ["帮我查下 GitHub issue #12，然后给 Mac mini 建个任务运行测试"],
  ]) {
    const { project } = fixture();
    const cold = project("今晚吃什么？");
    assert.equal(cold.coldSmalltalkZeroTools, true);
    assert.deepEqual(cold.tools, {});
    const { tools, stickyDomains } = project(text, context);
    assert.ok(stickyDomains.includes("dsh_ordinary"));
    assert.ok(tools.bot_dsh_read);
    assert.ok(!Object.keys(tools).some(id => id.startsWith("bot_computer_")));
    const dispatch = tools.bot_dsh_dispatch;
    assert.equal(dispatch.requireApproval, true);
    const args = { action: "create_and_send", hostId, workspaceId: "w", instruction: "test" };
    assert.ok(dispatch.inputSchema.safeParse(args).success);
    for (const patch of [{ hostId: other }, { cwd: "/" }]) {
      await assert.rejects(dispatch.beforeApproval({ ...args, ...patch }), { code: "permission/denied" });
    }
    if (text.includes("GitHub")) await assert.rejects(tools.bot_github_cli.execute({ args: ["issue", "create"] }), { code: "permission/denied" });
  }
});

test("P3 GitLab, dispatch and terminal followup reuse the same definitions without carrying credentials or writes", async () => {
  const { project } = fixture();
  assert.ok(project("检查 Mac 屏幕").tools.bot_computer_mouse);
  const click = project("再点一次运行");
  assert.ok(click.tools.bot_computer_mouse);
  assert.equal(click.tools.bot_computer_exec, undefined);
  project("查询 GitLab 议题");
  const first = project("请在 Mac mini 工作区新建一个会话，运行只读健康检查。");
  const second = project("刚才派发到 Mac mini 的任务现在是什么状态？交付了什么文件？", { dispatchContextSummary: "terminal" });
  assert.deepEqual(Object.keys(first.tools), ["bot_dsh_dispatch", "bot_dsh_read", "bot_gitlab_read"]);
  const definitions = result => Object.entries(result.tools).map(([id, t]) => [id, t.description, t.inputSchema && z.toJSONSchema(t.inputSchema, { io: "input" })]);
  assert.deepEqual(definitions(second), definitions(first).filter(([id]) => id !== "bot_dsh_dispatch"));
  assert.equal(second.tools.bot_dsh_dispatch, undefined);
  for (const action of ["get_session_summary", "get_timeline_summary"]) {
    assert.ok(second.tools.bot_dsh_read.inputSchema.safeParse({ action, hostId, sessionId: "abc" }).success);
  }
  for (const text of ["先讨论，暂不派发", "只读检查，不要派发", "先改成只读", "不要新建会话", "先征求我的同意再派发", "等我同意", "请勿修改项目代码"]) {
    assert.equal(project(text, { pendingDispatchContext: "pending" }).tools.bot_dsh_dispatch, undefined, text);
  }
  assert.equal(project("再看看", {}, scope, new Set()).tools.bot_dsh_read, undefined);
  const mixed = project("查看邮箱和 Google 日历，联网查资料，顺便建个提醒");
  assert.ok(mixed.tools.bot_schedule_create && mixed.tools.bot_web_search && mixed.tools.bot_google_workspace && mixed.tools.bot_mail);
  const follow = project("接着处理");
  await assert.rejects(follow.tools.bot_mail.execute({ action: "send" }), { code: "permission/denied" });
  await assert.rejects(follow.tools.bot_google_workspace.execute({ service: "calendar", action: "create_event" }), { code: "permission/denied" });
  assert.equal(project("暂不创建提醒").tools.bot_schedule_create, undefined);
});

test("A progress question cannot reopen dispatch or stop a task through a pending card", () => {
  const { router, tools, project } = fixture();
  const question = "新建会话的任务做到哪里了";
  assert.ok(project("请新建会话运行测试").tools.bot_dsh_dispatch);
  for (const result of [project(question, { pendingDispatchContext: "pending" }),
    router.project(tools, question, scope, false, undefined, new Set([hostId]))]) {
    assert.ok(result.tools.bot_dsh_read);
    assert.equal(result.tools.bot_dsh_dispatch, undefined);
    assert.equal(result.tools.bot_dsh_stop, undefined);
  }
});

test("P3 domain hints expire independently and cannot cross a topic, grant, owner or clear", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const { router, project } = fixture();
  const seed = () => {
    project("联网查 GitLab 资料");
    router.rememberMcp(scope, "private-server");
    assert.deepEqual(router.preload(scope, "再看看"), { web: true, mcpServerId: "private-server" });
    assert.deepEqual(project("再看看").stickyDomains, ["gitlab", "mcp", "web"]);
  };
  for (let i = 0; i < 6; i++) {
    seed();
    const changed = JSON.parse(scope);
    changed[i] = "different";
    assert.deepEqual(project("再看看", {}, JSON.stringify(changed)).stickyDomains, []);
  }
  seed();
  router.clear("node", "account", "bot");
  assert.deepEqual(project("再看看").stickyDomains, []);
  seed();
  project("换个话题");
  assert.deepEqual(project("再看看").stickyDomains, []);
  seed();
  t.mock.timers.tick(300_000);
  assert.deepEqual(project("再看看").stickyDomains, []);
  assert.deepEqual(router.preload(scope, "再看看"), { web: false });
});
