import assert from "node:assert/strict";
import { test } from "node:test";
import { setup, toolOutputs } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

const question = "查询 GitLab 的 #7 号议题，用一句话回复标题。";
const answer = "第 7 号议题的标题是修复晨报。";
const followup = "请在 Mac mini 的 dsh-mobie-control 工作区新建一个会话，运行只读健康检查。";
const nodeId = "bn_0123456789abcdef0123456789abcdef";
const instanceId = "a".repeat(32);
const read = ["bot_gitlab_read", { request: { action: "get_issue", instanceId, projectId: "hidden/project", iid: 7 } }];

async function fixture(t, p2, memory = {}) {
  const access = { revision: 1, reads: 0 };
  const appConnections = {
    status: (_, kind) => kind === "gitlab" ? { status: "connected" } : undefined,
    turnVersion: () => String(access.revision),
    listGitlabForTools: () => ({ instances: [{ instanceId, label: "Test GitLab" }] }),
    async useGitlab() {
      access.reads++;
      return { title: "修复晨报", description: "RAW_RESULT_" + "x".repeat(16_000) };
    },
  };
  const state = await setup(t, {
    spaces: false, p2, memory: { hotWindowTokens: 32_000, autoExtract: false, ...memory },
    engineOptions: { mastraDbPath: ":memory:", appConnections },
    turnOptions: { assertAccess() {}, appConnectorActor: { ...IDS, nodeId } },
    scopeOptions: { permissions: { connectors: true, schedules: true } },
  });
  const topic = () => state.f.ledger.threads.createThread(IDS.botId, IDS.accountId, "CET-071").threadId;
  return { ...state, access, topic, thread: topic() };
}

for (const p2 of [{ budget: false, stablePrefix: false }, { budget: false }, { budget: true }, { budget: true, dynamic: true }]) {
  test(`CET-071 GitLab to dispatch keeps only the final assistant text ${JSON.stringify(p2)}`, async t => {
    const { turn, engine, thread, model, access } = await fixture(t, p2);
    model.reply = answer;
    const first = await turn(thread, question, { plan: [read] });
    assert.equal(first.terminal.status, "completed");
    assert.equal(first.terminal.text, answer);
    assert.equal(first.calls.length, 2);
    assert.match(toolOutputs(first.calls[1].prompt)[0].description, /^RAW_RESULT_/);
    const recall = async () => (await engine.memory.recall({ threadId: thread })).messages;
    const stored = (await recall())[1];
    assert.equal(stored.id, first.terminal.assistantMessageId);
    assert.deepEqual(stored.content.parts.map(p => p.type), ["tool-invocation", "step-start", "text"]);
    model.reply = "收到第二个请求。";
    const second = await turn(thread, followup);
    assert.equal(second.terminal.status, "completed");
    assert.equal(second.calls.length, 1);
    const { prompt } = second.calls[0];
    assert.deepEqual(prompt.map(m => m.role), ["system", "user", "assistant", "user"]);
    assert.ok(prompt[1].content[0].text.includes(question));
    assert.deepEqual(prompt[2].content.map(p => [p.type, p.text]), [["text", answer]]);
    assert.ok(prompt[3].content.at(-1).text.includes(followup));
    assert.doesNotMatch(JSON.stringify(prompt), /RAW_RESULT_|hidden\/project|tool-call|tool-result|call_1_0|botHistoryScope|botToolContext/);
    assert.equal(access.reads, 1);
    assert.deepEqual((await recall())[1], stored);
  });
}

test("CET-071 a cited web answer survives without its query, source metadata, or result", async t => {
  const { turn, f, model } = await setup(t, {
    spaces: false, memory: { autoExtract: false, hotWindowTokens: 8_000 }, p2: { budget: false },
    engineOptions: { mastraDbPath: ":memory:", defaultSearch: {
      backend: async () => [{ title: "RAW_TITLE", url: "https://example.com/", snippet: "RAW_SNIPPET" }],
    } },
    scopeOptions: { permissions: { search: true }, capabilityPacks: ["core", "search"] },
  });
  const thread = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "Web").threadId;
  model.reply = "天气晴朗。";
  const first = await turn(thread, "联网搜索天气", { plan: [["bot_web_search", { query: "RAW_QUERY" }]] });
  assert.equal(first.terminal.status, "completed");
  assert.equal(first.terminal.sources[0].label, "RAW_TITLE");
  const second = await turn(thread, "换算成华氏温度");
  assert.equal(second.terminal.status, "completed");
  const { prompt } = second.calls[0];
  assert.deepEqual(prompt.map(m => m.role), ["system", "user", "assistant", "user"]);
  assert.equal(prompt[2].content[0].text, first.terminal.text);
  assert.doesNotMatch(JSON.stringify(prompt), /RAW_QUERY|RAW_TITLE|RAW_SNIPPET|example\.com/);
});

test("CET-071 approval boundaries keep the final answer without replaying the approved call", async t => {
  const { turn, model, thread, engine } = await fixture(t, { budget: true });
  model.reply = "定时任务已创建。";
  const first = await turn(thread, "创建定时任务", {
    plan: [["bot_schedule_create", { name: "daily", cron: "0 9 * * *", prompt: "PRIVATE_SCHEDULE" }]],
  });
  assert.equal(first.terminal.status, "completed");
  assert.equal(first.confirmations.length, 1);
  const { messages } = await engine.memory.recall({ threadId: thread });
  assert.deepEqual(messages.map(m => m.role), ["user", "assistant", "assistant"]);
  const second = await turn(thread, "刚才完成了吗？");
  assert.equal(second.terminal.status, "completed");
  const { prompt } = second.calls[0];
  assert.deepEqual(prompt.map(m => m.role), ["system", "user", "assistant", "user"]);
  assert.equal(prompt[2].content[0].text, first.terminal.text);
  assert.doesNotMatch(JSON.stringify(prompt), /PRIVATE_SCHEDULE|tool-result|call_1_0/);
  assert.equal(second.confirmations.length, 0);
});

test("CET-071 DSH answer is distinct from the approval, delivery payload and later milestone", async t => {
  const hostId = "h_" + "a".repeat(32);
  let revision = 1, sends = 0;
  const dshDispatch = {
    turnGrant: () => ({ revision, hosts: [{ hostId, grantEpoch: 1 }] }),
    prepare: async () => ({ host: { hostId, displayName: "PRIVATE_HOST", grantEpoch: 1 }, switchRevision: revision,
      workspaceId: "PRIVATE_WS", workspaceName: "Workspace", sessionId: "PRIVATE_SESSION", sessionName: "Session" }),
    async execute(_, args, target, signal, consume) {
      consume();
      sends++;
      return { hostId, hostName: "PRIVATE_HOST", sessionId: target.sessionId, workspaceName: target.workspaceName };
    },
  };
  const { turn, f, scope, engine, model } = await setup(t, {
    spaces: false, memory: { hotWindowTokens: 32_000, autoExtract: false }, p2: { dynamic: true, budget: true },
    engineOptions: { mastraDbPath: ":memory:", dshDispatch }, scopeOptions: { permissions: { dshDispatch: true } },
    turnOptions: { assertAccess() {}, dshSession: { ...IDS, nodeId, context: { dshDispatch: true } } },
  });
  const thread = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "DSH").threadId;
  model.reply = "首页修复任务已投递。";
  const first = await turn(thread, "帮我把首页改好", { plan: [["bot_dsh_dispatch", {
    action: "send_to_session", hostId, sessionId: "PRIVATE_SESSION", instruction: "修复首页",
  }]] });
  assert.equal(first.terminal.status, "completed");
  assert.equal(first.confirmations.length, 1);
  assert.equal(first.terminal.dshDispatches[0].sessionId, "PRIVATE_SESSION");
  await engine.appendDispatchReceiptMessage(scope(thread), { messageId: "drec:attempt:succeeded", text: "PRIVATE_MILESTONE", createdAt: Date.now() });
  assert.ok((await engine.memory.recall({ threadId: thread })).messages.some(m => m.id === "drec:attempt:succeeded"));
  model.reply = "收到。";
  const same = await turn(thread, "你好");
  const { prompt } = same.calls[0];
  assert.deepEqual(prompt.map(m => m.role), ["system", "user", "assistant", "user"]);
  assert.equal(prompt[2].content[0].text, first.terminal.text);
  assert.doesNotMatch(JSON.stringify(prompt), /PRIVATE_|tool-call|tool-result/);
  revision++;
  const changed = await turn(thread, "刚才的原话是什么");
  assert.doesNotMatch(JSON.stringify(changed.calls[0].prompt), /PRIVATE_|首页修复任务已投递/);
  assert.equal(sends, 1);
});

test("CET-071 authorized follow-ups still support a plain reply lookup and a direct memory write", async t => {
  const { turn, thread, model, access } = await fixture(t, { budget: false });
  model.reply = answer;
  await turn(thread, question, { plan: [read] });
  model.reply = "示例词是琥珀矿石。";
  await turn(thread, "给我一个示例词");
  model.reply = "已记住。";
  const save = await turn(thread, "记住我喜欢雾蓝色", { plan: [
    ["bot_memory_save", { scope: "bot", content: "我喜欢雾蓝色" }],
    ["bot_memory_save", { scope: "bot", content: "晨报的标识是雾蓝色" }],
  ] });
  assert.equal(toolOutputs(save.calls[1].prompt)[0].saved, true);
  const lookup = await turn(thread, "查一下示例和偏好", { plan: [
    ["bot_history_search", { query: "琥珀矿石" }], ["bot_memory_search", { query: "雾蓝色" }],
  ] });
  const outputs = toolOutputs(lookup.calls[1].prompt);
  assert.equal(outputs.find(o => o.matches)?.matches[0]?.excerpt, "示例词是琥珀矿石。");
  assert.deepEqual(outputs.find(o => o.items)?.items.map(item => item.content).sort(), ["我喜欢雾蓝色", "晨报的标识是雾蓝色"].sort());
  access.revision++;
  const after = await turn(thread, "查询偏好", { plan: [["bot_memory_search", { query: "雾蓝色" }]] });
  assert.deepEqual(toolOutputs(after.calls[1].prompt)[0].items.map(item => item.content), ["我喜欢雾蓝色"]);
  assert.doesNotMatch(JSON.stringify(after.calls[0].prompt), /晨报的标识/);
});

for (const budget of [false, true]) {
  test(`CET-071 another topic and a changed connection cannot recall a tool answer, budget=${budget}`, async t => {
    const { turn, model, topic, thread, access } = await fixture(t, { budget });
    model.reply = answer;
    const first = await turn(thread, question, { plan: [read] });
    assert.equal(first.terminal.status, "completed");
    model.reply = "收到。";
    const other = await turn(topic(), "请引用之前的原话");
    assert.equal(other.terminal.status, "completed");
    assert.doesNotMatch(JSON.stringify(other.calls[0].prompt), /修复晨报|#7|RAW_RESULT_/);
    model.reply = "补充引用的内容是修复晨报。";
    const quoted = await turn(thread, "再说一次标题");
    assert.ok(JSON.stringify(quoted.calls[0].prompt).includes(answer));
    access.revision++;
    model.reply = "当前没有授权。";
    const revoked = await turn(thread, "请引用之前的原话", { plan: [["bot_history_search", { query: "修复晨报" }]] });
    assert.equal(revoked.terminal.status, "completed");
    assert.deepEqual(toolOutputs(revoked.calls[1].prompt)[0].matches, []);
    assert.ok(JSON.stringify(revoked.calls[0].prompt).includes(question));
    assert.doesNotMatch(JSON.stringify(revoked.calls[0].prompt), /修复晨报|补充引用|RAW_RESULT_|hidden\/project/);
    assert.equal(access.reads, 1);
  });
}

test("CET-071 old unbound or incomplete tool turns never restore a derived answer", async t => {
  const { turn, model, topic, engine } = await fixture(t, { budget: true });
  for (const unbound of [true, false]) {
    const thread = topic();
    model.reply = answer;
    const first = await turn(thread, question, { plan: [read] });
    assert.equal(first.terminal.status, "completed");
    const { messages: [owner, reply] } = await engine.memory.recall({ threadId: thread });
    if (unbound) delete owner.content.metadata.botHistoryScope;
    else reply.content.parts[0].toolInvocation.state = "approval-requested";
    await engine.memory.saveMessages({ messages: [unbound ? owner : reply] });
    const saved = (await engine.memory.recall({ threadId: thread })).messages;
    if (unbound) assert.equal(saved[0].content.metadata.botHistoryScope, undefined);
    else assert.equal(saved[1].content.parts[0].toolInvocation.state, "approval-requested");
    const next = await turn(thread, "请引用之前的原话");
    assert.equal(next.terminal.status, "completed");
    assert.doesNotMatch(JSON.stringify(next.calls[0].prompt), /修复晨报|RAW_RESULT_|hidden\/project/);
  }
});

test("CET-071 space changes, temporary contexts and a new space revision exclude the previous answer", async t => {
  const { turn, f, model } = await setup(t, {
    p2: { budget: true }, memory: { autoExtract: false, hotWindowTokens: 32_000 }, engineOptions: { mastraDbPath: ":memory:" },
  });
  const thread = f.personalThread.threadId;
  model.reply = "PERSONAL_ANSWER";
  const first = await turn(thread, "定时任务列表", { plan: [["bot_schedule_list", {}]] });
  assert.equal(first.terminal.status, "completed");
  assert.equal(first.calls.length, 2);
  model.reply = "收到。";
  const recall = async (topic, options) => {
    const result = await turn(topic, "请引用之前原话", options);
    assert.equal(result.terminal.status, "completed");
    return JSON.stringify(result.calls[0].prompt);
  };
  assert.match(await recall(thread), /PERSONAL_ANSWER/);
  assert.doesNotMatch(await recall(f.devThread.threadId), /PERSONAL_ANSWER|定时任务列表/);
  assert.doesNotMatch(await recall(thread, { spaceTarget: { spaceId: IDS.dev, messageId: "user:space-cet071" } }), /PERSONAL_ANSWER|定时任务列表/);
  f.policyState.value.spaces.find(s => s.spaceId === IDS.personal).revision++;
  assert.doesNotMatch(await recall(thread), /PERSONAL_ANSWER/);
});

test("CET-071 legacy hot window cannot keep a tool answer without its question", async t => {
  const { turn, model, thread } = await fixture(t, { budget: false }, { hotWindowTokens: 256 });
  model.reply = answer + "长正文".repeat(150);
  const first = await turn(thread, question, { plan: [read] });
  assert.equal(first.terminal.status, "completed");
  const next = await turn(thread, "继续");
  assert.equal(next.terminal.status, "completed");
  assert.deepEqual(next.calls[0].prompt.map(m => m.role), ["system", "user"]);
  assert.doesNotMatch(JSON.stringify(next.calls[0].prompt), /修复晨报|#7|RAW_RESULT_/);
});

test("CET-071 budget compression accounts for the answer and drops the entire raw exchange", async t => {
  const { turn, model, thread } = await fixture(t, { budget: true });
  model.reply = answer + "长正文".repeat(1800) + "END_OF_ANSWER";
  const first = await turn(thread, question, { plan: [read] });
  assert.equal(first.terminal.status, "completed");
  model.reply = "好。";
  const next = await turn(thread, "继续");
  assert.equal(next.terminal.status, "completed");
  const { prompt } = next.calls[0];
  assert.deepEqual(prompt.map(m => m.role), ["system", "user"]);
  assert.ok(JSON.stringify(prompt).includes(answer));
  assert.doesNotMatch(JSON.stringify(prompt), /END_OF_ANSWER|RAW_RESULT_|hidden\/project/);
});
