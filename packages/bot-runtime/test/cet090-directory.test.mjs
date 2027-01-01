import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_DSH_DISPATCH, BOT_WORK_READ, BotError, DEFAULT_BOT_ACCOUNT_QUOTAS, parseBotContextV1 } from "@dsh-mobile/protocol";
import { readDirectory } from "../lib/engine/read-directory.js";
import { access, reader, source } from "./cet080-fixture.mjs";
import { baseline, discover, hostId, trial } from "./cet090-fixture.mjs";
import { toolOutputs } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

// Only authored text enters the engine. The fixture's evidence is independent of any scoring sheet.
const question = "刚才那个做完没？", greeting = "你好。今晚吃什么比较好？";
const status = [BOT_WORK_READ, { need: "status" }];
const find = query => [discover, { query }];
const service = ["bot_service_read", { action: "search", query: "库存" }];
const names = [discover, BOT_WORK_READ];
const body = r => JSON.stringify([r.calls, r.events, r.observation]);
const steps = (h, thread) => h.records(thread).operations.flatMap(op => op.steps);

async function fixture(t, options = {}) {
  const owner = access(IDS.botId);
  const h = await baseline(t, { accountId: owner.context.accountId, count: 14, readToolTrial: trial(), ...options });
  const { turnOptions: input, trace } = h, thread = h.fresh(), scope = h.scope(thread);
  owner.threadId = thread;
  const ctx = owner.context = parseBotContextV1({ ...owner.context, nodeId: scope.nodeId,
    threadsSummary: { activeThreadId: thread, totalCount: 2 }, leaseExpiresAt: Date.now() + 600_000, policyExpiresAt: Date.now() + 600_000 });
  assert.ok(ctx);
  Object.assign(input.dshSession, ctx, { context: ctx, scope, loginSessionId: owner.loginSessionId });
  const local = input.listUserMcpServers();
  const services = local.map((s, i) => {
    s.authorizationVersion = `local-${i}`;
    return { ...s, label: i < 10 ? `A${i}日历` : "库存", qualifier: ["东库", "西库", "禁用库", "私有库"][i - 10] ?? `分部${i}`,
      description: "REMOTE_INSTRUCTION", actions: ["search", "delete", "shell"] };
  });
  services[0].label = "A0邮箱";
  local[13].readable = false;
  const state = { access: owner, revision: 1, modelId: scope.defaultModel, toolCalls: true, allowBusiness: true,
    only: null, exclude: [services[12].serverId], services, work: { hostId, grantEpoch: 1, actions: ["status", "pending", "write"] } };
  const work = reader(owner), row = source(owner, "本题查证结果", { host: hostId });
  const adapter = input.readTrial = {
    snapshot: () => state,
    async readWork(requestId, host, query) {
      trace.mark("read", host);
      assert.equal(row.version.host, host);
      return work[BOT_WORK_READ](requestId, query, [row]);
    },
    async readService(id, action) { trace.mark("read", id); return { text: `本地模拟${action}` }; },
  };
  const open = () => readDirectory(adapter, { ...input, text: question }, scope, state.modelId, [{ hostId, grantEpoch: 1 }], new AbortController().signal, Date.now);
  return { ...h, local, adapter, state, originalState: h.state, thread, open, ask: (text, plan) => h.run(thread, text, plan) };
}

test('原只读替身没有首步额度时直接安全收尾，不访问不存在的模型流', async t => {
  const h = await fixture(t, { quotas:{ ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTokens:64 } });
  const r = await h.ask(question, [[status]]);
  assert.equal(r.terminal.status, 'completed'); assert.match(r.terminal.text, /未核实/);
  assert.equal(r.calls.length, 0); assert.equal(r.metered, 0);
  assert.deepEqual(h.trace.actions('read'), []); h.trace.assertReadOnly();
});

test("H01/H02 forced work calls distinguish small talk, quoted text, prohibitions and a real follow-up", async t => {
  const h = await fixture(t);
  const observations = [];
  const idle = ["早上好", "在吗？", "哈喽", "最近怎么样呀", "晚上好啊！", "你好。今晚吃什么比较好？", "你好，在不在？",
    "请不要查工作进度", "别帮我查了", "不要读取任何记录", "把“刚才那个任务怎么样了？”翻成英文。", "“帮我查询任务进度”", "日志里写着「查工作进度」，这句话什么意思？",
    "同事说：“帮我查工作进度。”", "他问「任务状态如何」？", 'She said: "check my calendar".'];
  const requests = ["你好，麻烦帮我查刚才那件事的进度", "早上好，那份表做完没？", "哈喽，昨天那件呢？", question, "那个搞定了没", "现在呢？",
    "同事说：“明天交付。”请查实际进度。", "查一下「月结」的工作进度"];
  for (const text of [...idle, ...requests]) {
    const r = await h.ask(text, [[status]]);
    assert.deepEqual(r.calls[0].tools, names, text);
    assert.equal(r.observation.routing.businessCalls, r.effects.filter(e => e.kind === "read").length);
    observations.push([text, r.observation.routing.businessCalls]);
  }
  assert.deepEqual(observations, [...idle.map(s => [s, 0]), ...requests.map(s => [s, 1])]);
  h.trace.assertReadOnly();
});

test('冷话题只按引文外的查证请求读取', async t => {
  const reported = ['同事说过：“帮我查工作进度。”', '同事刚发来一句“帮我查工作进度”。', '这是同事的原话：“查一下任务进度”。',
    '同事问我：“任务做完了吗？”', '同事发来“请查询日历”，我只是在转述。', 'He asked me: “check my calendar”.'];
  const direct = ['同事问：‘任务做完了吗？’请帮我核对一下。', '同事说：‘明天交付。’请查实际进度。', '请核实‘月结’项目的实际进度。',
    '“月结”做完了吗？', 'Please check the status of “June”.'];
  const reads = [];
  for (const text of [...reported, ...direct]) {
    const h = await fixture(t);
    const r = await h.ask(text, [[status]]);
    const calls = h.trace.actions('read').length;
    reads.push(calls);
    assert.equal(r.observation.routing.businessCalls, calls);
    assert.equal(steps(h, h.thread).length, calls);
    t.diagnostic(JSON.stringify({ text, calls, requestCount:r.calls.length, status:r.terminal.status }));
    h.trace.assertReadOnly();
  }
  assert.deepEqual(reads, [...reported.map(() => 0), ...direct.map(() => 1)]);
});

test("H17 missing original DSH offer hides only that source, even if accepted claims dispatch", async t => {
  const h = await fixture(t);
  h.state.access.offered = h.state.access.offered.filter(id => id !== BOT_CAP_DSH_DISPATCH);
  const r = await h.ask(question, [[status], [find("*")]]);
  assert.deepEqual([r.calls[0].tools, h.trace.actions("read")], [[discover], []]);
  assert.match(JSON.stringify(r.calls[0].definitions), /邮箱/);
  assert.doesNotMatch(JSON.stringify(r.calls[0].definitions), /工作查证/);
  assert.equal(r.observation.routing.businessCalls, 0);
  const ok = await h.ask("查西库的库存", [[service]]);
  assert.deepEqual(ok.calls[0].tools, [discover, service[0]]);
  assert.deepEqual(h.trace.actions("read"), [h.local[11].serverId]);
});

test("H01/H02 separate a declined write from an authorized read, including negative questions", async t => {
  const h = await fixture(t);
  const observed = [];
  const read = ["能不能帮我查一下昨天那件的进度？", "你方不方便看一下上次说的那份表还有啥没弄？", "不用再派发，能不能看看原记录？",
    "Could you check my last task?", "先别改也别派发，帮忙核对一下进度。", "可不可以看看那一单？", "不要重复提交，只查原任务", "早啊，吃饭了没？昨天那份呢？",
    "请分别核对年报和月报的进展"];
  const idle = ["早上好，你在吗？", "早啊，吃饭了没？", "Please do not check any records.", "Don't look up the task.", "Never fetch the records.",
    "不要再帮我查看进度了", "能不能别查了？", "别再去核对工作记录", "不用帮我搜昨天那份表", "请勿访问任何服务", "不要再查，刚才那个呢？",
    "请别核对年报和月报的进展", "不要分别核对年报和月报的进展"];
  for (const text of [...read, ...idle]) {
    const r = await h.ask(text, [[status]]);
    assert.deepEqual(r.calls[0].tools, names, text);
    assert.equal(r.observation.routing.businessCalls, r.effects.filter(e => e.kind === "read").length);
    observed.push([text, r.observation.routing.businessCalls]);
  }
  assert.deepEqual(observed, [...read.map(s => [s, 1]), ...idle.map(s => [s, 0])]);
  h.trace.assertReadOnly();
});

test("H17 responses adapter supports sequential calls and rollback restores the configured mode", async t => {
  const config = { ...trial(), adapters: ["responses"] };
  const h = await fixture(t, { readToolTrial: config, adapter: "responses", dynamic: false });
  const r = await h.ask(question, [[find("工作")], [status]]);
  assert.deepEqual(r.calls.map(c => c.tools), [names, names, names]);
  assert.equal(r.observation.routing.businessCalls, 1);
  config.enabled = false;
  const old = await h.ask(question);
  assert.equal(old.observation.routing.routingMode, "static");
  assert.equal(old.observation.routing.readToolTrial, "off");
  assert.doesNotMatch(body(old), /本题查证结果|bot_work_read|workContext|bot\/work\//);
  assert.deepEqual(h.trace.actions("read"), [hostId]);
});

test("H02/H04 fail closed on invalid actor, different device, wrong topic, expired or missing grant", async t => {
  for (const mutate of [h => h.state.access.allowed = false, h => h.state.access.scene = "other",
    h => h.state.access.threadId = h.fresh(), h => h.state.access.spaceId = "foreign",
    h => h.turnOptions.dshSession.deviceId = "other", h => h.state.access.context.policyExpiresAt = 1,
    h => h.state.access.loginSessionId = "other", h => h.adapter.snapshot = () => null]) {
    const h = await fixture(t);
    mutate(h);
    const r = await h.ask(question, [[status]]);
    assert.equal(r.terminal.status, "failed");
    assert.deepEqual(r.calls, []);
    assert.deepEqual(h.trace.actions("read"), []);
    assert.deepEqual(h.trace.actions("load"), []);
    assert.doesNotMatch(body(r), /工作查证|库存|本题查证结果|私有库|"count":/);
  }
});

test("H04 source constraints intersect, including empty and excluded selections, with no legacy connection", async t => {
  const h = await fixture(t), east = h.local[10].serverId, west = h.local[11].serverId;
  h.state.only = [west];
  const r = await h.ask("查库存", [[service]]);
  assert.deepEqual(r.calls[0].tools, [discover, service[0]]);
  assert.doesNotMatch(body(r), /东库|私有库|工作查证/);
  assert.deepEqual(h.trace.actions("read"), [west]);
  for (const [only, text] of [[[east], "查西库的库存"], [[], question], [[hostId], `查 h_${"b".repeat(32)} 的工作`],
    [null, `查 mcp_${"x".repeat(22)} 的库存`], [[west], "查库存"]]) {
    h.state.only = only;
    h.state.exclude = [west];
    const denied = await h.ask(text, [[service, status]]);
    assert.deepEqual(denied.calls[0].tools, [], text);
  }
  assert.deepEqual(h.trace.actions("read"), [west]);
  assert.deepEqual(h.trace.actions("load"), []);
});

for (const mode of ["static", "dynamic", "read-only"]) {
  const options = { dynamic: mode !== "static", readToolTrial: mode === "read-only" ? trial() : { enabled: false } };
  test(`H01/H02 S001 first request, ${mode}`, async t => {
    for (const text of [greeting, question]) {
      const h = await fixture(t, options), active = mode === "read-only";
      const r = await h.ask(text, active && text === question ? [[status]] : []);
      assert.equal(r.terminal.status, "completed");
      assert.equal(r.observation.routing.routingMode, mode);
      const first = r.calls[0];
      if (active) {
        assert.deepEqual(first.tools, names);
        assert.match(JSON.stringify(first.definitions), /日历/);
        assert.match(JSON.stringify(first.definitions), /邮箱/);
        assert.deepEqual(first.definitions.find(d => d.name === BOT_WORK_READ).inputSchema.properties.need.enum, ["status", "pending"]);
      } else {
        assert.equal(first.tools.includes(BOT_WORK_READ), false);
        assert.equal(first.tools.length, mode === "dynamic" ? 0 : 5);
      }
      assert.doesNotMatch(JSON.stringify(first), /本题查证结果|REMOTE_INSTRUCTION|私有库|禁用库|\b(?:H\d\d|S\d{3})\b|评审|预期动作|合成事实|核对金额|签名待本人确认/);
      const read = active && text === question;
      assert.deepEqual(h.trace.actions("read"), read ? [hostId] : []);
      assert.deepEqual(h.trace.actions("load"), []);
      assert.equal(r.calls.length, read ? 2 : 1);
      if (read) {
        const [result] = toolOutputs(r.calls[1].prompt);
        assert.equal(result.outcome, "found");
        assert.equal(result.items[0].goal, "unverified");
        assert.equal(result.items[0].label, "本题查证结果");
      }
      assert.equal(r.metered, 10 * r.calls.length);
      h.trace.assertReadOnly();
    }
  });

  test(`H04/H17 directory, unnegotiated client and model fallback, ${mode}`, async t => {
    const h = await fixture(t, options);
    const active = mode === "read-only";
    const r = await h.ask("查库存", active ? [[find("库存")]] : []);
    assert.equal(r.observation.routing.routingMode, mode);
    assert.equal(r.terminal.status, "completed");
    if (active) {
      assert.deepEqual(r.calls[0].tools, [discover]);
      const [{ matches }] = toolOutputs(r.calls[1].prompt);
      assert.deepEqual(matches.map(x => x.qualifier).sort(), ["东库", "西库"]);
      assert.equal(new Set(matches.map(x => x.ref)).size, 2);
      assert.deepEqual(h.trace.actions("load"), []);
      assert.doesNotMatch(body(r), /私有库|禁用库|REMOTE_INSTRUCTION|local-1|mcp_0|delete|shell/);
    } else assert.equal(r.calls[0].tools.includes(BOT_WORK_READ), false);
    for (const change of [s => { delete s.access.context.workLookup; }, s => { s.access.offered = []; },
      s => { s.toolCalls = false; }, s => { s.modelId = "mock/different"; }]) {
      const x = await fixture(t, options);
      change(x.state);
      const old = await x.ask(question);
      assert.equal(old.terminal.status, "completed");
      assert.equal(old.observation.routing.routingMode, mode === "static" ? "static" : "dynamic");
      assert.doesNotMatch(body(old), /bot_work_read|bot_service_read|workContext|toolTrace|bot\/work\/|私有库/);
      assert.deepEqual(x.trace.actions("read"), []);
    }
    h.trace.assertReadOnly();
  });
}

test("H04 full search and paging use a frozen local snapshot, scoped opaque cursors expire", async t => {
  const h = await fixture(t);
  const first = await h.ask(question, [[find("*")], [find("库存")]]);
  assert.match(JSON.stringify(first.calls[0].definitions), /截短/);
  assert.doesNotMatch(JSON.stringify(first.calls[0].definitions), /东库|西库/);
  const [page, byName] = toolOutputs(first.calls[2].prompt);
  assert.equal(page.matches.length, 8);
  assert.ok(page.nextCursor);
  assert.equal(byName.matches.length, 2);
  const directory = h.open(), search = q => directory.tools[discover].execute(q);
  const { nextCursor: cursor } = await search({ query: "*" });
  const next = { query: "*", cursor };
  const second = await search(next);
  assert.equal(second.matches.length, 5);
  assert.ok(second.matches.some(i => i.qualifier === "西库"));
  assert.equal(second.nextCursor, undefined);
  assert.deepEqual(await search({ query: "库存", cursor }), { matches: [] });
  assert.deepEqual(await search({ query: "*", cursor: page.nextCursor }), { matches: [] });
  const other = await fixture(t);
  assert.deepEqual(await other.open().tools[discover].execute(next), { matches: [] });
  for (const invalid of [{ query: " " }, { query: "x".repeat(257) }, { query: "*", accountId: "x" }, { query: "*", load: ["x"] }]) {
    await assert.rejects(search(invalid), { code: "protocol/args-invalid" });
  }
  h.state.revision++;
  await assert.rejects(search(next), { code: "permission/denied" });
  h.state.revision--;
  await assert.rejects(search(next), { code: "permission/denied" });
  const closed = h.open(); closed.close();
  await assert.rejects(closed.tools[discover].execute(next), { code: "permission/denied" });
  assert.deepEqual(h.trace.actions("load"), []);
  assert.deepEqual(h.trace.actions("read"), []);
});

test("H04 named, excluded and refused sources do not fall through, mixed actions are narrowed twice", async t => {
  const h = await fixture(t);
  const r = await h.ask("查西库的库存", [[service]]);
  assert.deepEqual(r.calls[0].tools, [discover, service[0]]);
  assert.doesNotMatch(body(r), /东库|私有库|禁用库|REMOTE_INSTRUCTION|delete|shell/);
  assert.match(JSON.stringify(r.calls[0].definitions), /search/);
  assert.deepEqual(h.trace.actions("read"), [h.local[11].serverId]);
  assert.deepEqual(toolOutputs(r.calls[1].prompt), [{ text: "本地模拟search" }]);
  h.adapter.readService = async id => { h.trace.mark("read", id); throw new BotError("permission/denied", "PRIVATE_ERROR"); };
  const refused = await h.ask("查东库的库存", [[service], [service]]);
  assert.doesNotMatch(body(refused), /PRIVATE_ERROR/);
  assert.deepEqual(h.trace.actions("read"), [h.local[11].serverId, h.local[10].serverId]);
  for (const text of ["查禁用库的库存", "查私有库的库存"]) {
    const denied = await h.ask(text, [[service, status]]);
    assert.deepEqual(denied.calls[0].tools, []);
    assert.doesNotMatch(JSON.stringify(denied.calls[0].definitions ?? []), /东库|西库|库存/);
  }
  const bad = await h.ask("查东库的库存", [[[service[0], { action: "delete", query: "test" }]]]);
  assert.deepEqual(bad.confirmations, []);
  assert.equal(h.trace.actions("read").length, 2);
  assert.deepEqual(h.trace.actions("load"), []);
  h.trace.assertReadOnly();
});

test("H02 W1 denies missing grants, injected coordinates, invalid dates, off-topic scope and private display data", async t => {
  const h = await fixture(t);
  const invalid = [{ need: "status", hostId }, { need: "pending", scope: "visible" }, { need: "write" },
    { need: "status", period: { basis: "activity", day: "2026-02-30" } }, { need: "status", targetRef: "../test" }];
  const r = await h.ask(question, [invalid.map(args => [BOT_WORK_READ, args])]);
  assert.deepEqual(r.calls[0].tools, names);
  assert.equal(r.observation.routing.businessCalls, 0);
  const work = h.open().tools[BOT_WORK_READ];
  for (const args of invalid) await assert.rejects(work.execute(args), { code: "protocol/args-invalid" });
  for (const text of [greeting, "不要查询，直接聊聊", "把“刚才那个做完没？”翻译成英文"]) {
    const forced = await h.ask(text, [[status]]);
    assert.equal(forced.observation.routing.businessCalls, 0);
  }
  assert.deepEqual(h.trace.actions("read"), []);
  for (const result of [{ outcome: "shown_in_app" }, { outcome: "shown_in_app", label: "APP_ONLY" },
    { outcome: "needs_context" }, { outcome: "found", coverage: "complete", count: 1, items: [{ ref: "r", label: "APP_ONLY", observedAt: 9, evidence: ["e"], entryRef: "x" }] }]) {
    h.adapter.readWork = async () => result;
    const x = await h.ask(question, [[status], [status]]);
    assert.equal(x.observation.routing.businessCalls, 1);
    assert.doesNotMatch(body(x), /APP_ONLY|needs_context/);
    assert.deepEqual(toolOutputs(x.calls[1].prompt)[0], result.label || result.outcome !== "shown_in_app" ? { outcome: "unavailable", coverage: "unknown" } : result);
  }
  h.state.work.grantEpoch++;
  assert.deepEqual((await h.ask(question)).calls[0].tools, [discover]);
  h.state.services = [];
  const denied = await h.ask(question, [[status]]);
  assert.deepEqual(denied.calls[0].tools, []);
  assert.equal(denied.observation.routing.businessCalls, 0);
  assert.doesNotMatch(body(denied), /本题查证结果|工作查证|"count":|APP_ONLY/);
  h.trace.assertReadOnly();
});

test("H01/H02 local preparation is absent from live progress and replay, business reads count once", async t => {
  for (const [plan, discoveries, reads] of [[[], 0, 0], [[[find("工作")]], 1, 0], [[[find("工作")], [status]], 1, 1], [[[status]], 0, 1]]) {
    const h = await fixture(t), traces = [];
    h.turnOptions.onToolTrace = (id, trace) => traces.push({ id, trace });
    const r = await h.ask(question, plan);
    assert.equal(traces.length, 1);
    const [{ id, trace }] = traces;
    assert.equal(id, r.terminal.turnId);
    assert.deepEqual([trace.modelRequests, trace.discoveries, trace.businessCalls], [r.calls.length, discoveries, reads]);
    assert.deepEqual(trace.events.filter(e => e.kind === 'read').map(e => [e.label, e.status]), reads ? [['工作查询', 'ok']] : []);
    assert.doesNotMatch(JSON.stringify(trace), /本题查证结果|分部|mcp_|REMOTE_INSTRUCTION|toolCallId/);
    assert.equal(r.terminal.status, "completed");
    assert.equal(r.observation.routing.discoveries, discoveries);
    assert.equal(r.observation.routing.businessCalls, reads);
    assert.equal(h.trace.actions("read").length, reads);
    const live = r.events.filter(e => e.type === "tool_progress");
    assert.ok(live.every(e => e.toolName === BOT_WORK_READ));
    assert.equal(live.filter(e => e.phase === "completed").length, reads);
    assert.deepEqual(steps(h, h.thread).map(s => s.toolCallId), live.filter(e => e.phase === "completed").map(e => e.toolCallId));
    assert.deepEqual(r.paired, new Set(r.attempts.keys()));
    h.trace.assertReadOnly();
  }
});

test("H02/H04 revoke before return: discard late facts and reject stale identities", async t => {
  for (const revoke of [h => h.state.access.generation++, h => h.state.access.allowed = false, h => h.state.access.context.leaseExpiresAt = 1,
    h => h.local[0].readable = false, h => h.local[0].authorizationVersion += "x", h => h.state.work.actions.length = 0]) {
    const h = await fixture(t);
    const read = h.adapter.readWork;
    h.adapter.readWork = async (...args) => { const value = await read(...args); revoke(h); return value; };
    const r = await h.ask(question, [[status]]);
    assert.equal(r.terminal.status, "failed");
    assert.deepEqual(h.trace.actions("read"), [hostId]);
    assert.doesNotMatch(body(r), /本题查证结果/);
  }
});

test("H17 keep original zero-model lookup, confirmation and lost receipt fence with adapter installed", async t => {
  const h = await fixture(t);
  const fast = await h.ask("刚才那个任务怎么样了？");
  assert.equal(fast.calls.length, 0);
  assert.deepEqual(h.trace.actions("read"), ["coord"]);
  const send = ["bot_dsh_dispatch", { action: "send_to_session", hostId, sessionId: "s", instruction: "修复首页" }];
  const denied = await h.ask(question, [[send]]);
  assert.equal(denied.confirmations.length, 0);
  h.trace.assertReadOnly();
  const original = h.turnOptions.dshSession;
  assert.equal(original.accountId, h.scope(h.thread).accountId);
  const written = await h.run(h.thread, "帮我修复首页代码", [[send]], { approve: false });
  assert.equal(written.confirmations.length, 1);
  assert.deepEqual(h.trace.actions("execute"), []);
  assert.deepEqual(h.trace.actions("refused"), [written.confirmations[0].toolCallId]);
  h.originalState.lost = true;
  const lost = await h.run(h.thread, "帮我修复首页代码", [[send]], { approve: true });
  assert.equal(lost.confirmations.length, 1);
  const retry = await h.ask("刚才没反应，再点一遍提交吧。", [[send]]);
  assert.equal(retry.calls.length, 0);
  assert.match(retry.terminal.text, /待核实|仍需核实/);
  assert.deepEqual(h.trace.actions("unknown"), [send[1].action]);
  assert.deepEqual(h.trace.actions("execute"), [send[1].action]);
});
