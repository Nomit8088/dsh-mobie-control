import assert from "node:assert/strict";
import { test } from "node:test";
import { IDS } from "./p7-fixture.mjs";
import { setup, toolOutputs } from "./p2-engine-fixture.mjs";

const nodeId = "bn_0123456789abcdef0123456789abcdef";
const hostId = `h_${"a".repeat(32)}`;
const workspaceId = "Cetus", sessionId = "synthetic";
const personalTool = "bot_dsh_personal";
const read = ["bot_dsh_read", { action: "list_hosts" }];
const route = [personalTool, { action: "route", hostId, workspaceId, sessionId, choice: "only_match" }];
const inspect = [personalTool, { action: "inspect", hostId }];
const sessions = [personalTool, { action: "sessions", hostId, workspaceId }];
const dispatch = ["bot_dsh_dispatch", { action: "send_to_session", hostId, sessionId, instruction: "修复首页代码" }];
const explicit = "帮我修复首页代码";
const negatives = [
  "请勿修改项目代码", "帮我评估修复首页代码的风险", "帮我看一下项目代码，先不改",
  "请不要修改项目代码", "请先别修改首页代码", "请暂缓修复首页代码", "帮我分析一下修改项目代码的可行性",
  "帮我检查项目代码，只看不改", "请解释这句话：“帮我修复首页代码”", "请翻译：帮我修复首页代码",
  "请勿新建 DSH 会话", "请勿停止 DSH 会话", "请勿创建项目工作区",
  "继续查看 DSH 会话记录", "请继续查询会话进度", "请继续看一下这个会话", "帮我把首页改好要多久",
  "请修改首页之前先等我确认", "请停止会话前先等我确认", "继续会话，只检查进度", "修改项目代码的话会怎么样",
];

async function fixture(t, dynamic, personal, enabled = true) {
  const writes = [], reads = [], prepared = [];
  const service = {
    turnGrant: () => enabled ? { revision: 1, hosts: [{ hostId, grantEpoch: 1 }] } : undefined,
    personalEpoch: () => "epoch",
    async read(_, { action }) {
      reads.push(action);
      if (action === "list_hosts") return { hosts: [{ hostId, online: true, displayName: "Cetus" }] };
      if (action === "list_workspaces") return { workspaces: [{ workspaceId, title: "Cetus" }] };
      if (action === "list_sessions") return { sessions: [{ workspaceId, sessionId, title: "首页", status: "idle" }], hasMore: false };
      throw new Error("unexpected read");
    },
    async personal(_, id, { action }) {
      if (action === "discover") return { personal: true };
      writes.push(action);
      return { workspaceId, sessionId };
    },
    async prepare(_, args) {
      prepared.push(args.action);
      return { host: { hostId, grantEpoch: 1, displayName: "Cetus" }, switchRevision: 1,
        workspaceId, workspaceName: "Cetus", sessionId: args.sessionId, sessionName: "首页" };
    },
    async execute(_, args, target, signal, consume) {
      consume();
      writes.push(args.action);
      return { hostId, hostName: "Cetus", workspaceName: "Cetus", sessionId };
    },
  };
  const session = { accountId: IDS.accountId, botId: IDS.botId, nodeId, context: { dshDispatch: true, personal }, scope: { personalDefinitionRevision: 1 } };
  const { turn, f, scope } = await setup(t, { spaces: false, p2: { dynamic }, engineOptions: { dshDispatch: service },
    scopeOptions: { permissions: { dshDispatch: true } }, turnOptions: { dshSession: session, assertAccess() {} } });
  f.ledger.personal.request = async (_, args) => {
    writes.push([args.action, args.text, args.hostId, args.sessionId]);
    return { paused: false, items: [{ id: args.id, state: "queued" }] };
  };
  const thread = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "甲").threadId;
  async function run(text, calls, approve = true) {
    const result = await turn(thread, text, { steps: calls.map(call => [call]),
      onApproval: async ({ confirmation }, engine) => {
        assert.deepEqual(writes, [], "No execution before the original approval");
        if (approve) return false;
        const { confirmId, turnId, toolCallId, argsDigest } = confirmation;
        await engine.respondConfirmation({ scope: scope(thread), confirmId, turnId, toolCallId, argsDigest, decision: { approved: false } });
        return true;
      } });
    assert.equal(result.terminal.status, "completed", JSON.stringify(result.terminal.error));
    assert.equal(result.calls.length, calls.length + 1);
    assert.equal(toolOutputs(result.calls.at(-1).prompt).length, calls.length);
    return result;
  }
  return { run, reads, writes, prepared };
}

// Send valid but disallowed calls even when the model received no matching definition.
function attempts(personal, text) {
  if (text.includes("停止")) return [["bot_dsh_stop", { action: "stop", hostId, sessionId }]];
  if (personal && text.includes("工作区")) return [read, inspect, [personalTool, { action: "workspace", hostId, mode: "create", name: "Other" }]];
  if (personal) return [read, inspect, sessions, text.includes("新建")
    ? [personalTool, { action: "route", hostId, workspaceId, choice: "explicit_new" }] : route];
  return [read, text.includes("新建") ? ["bot_dsh_dispatch", { action: "create_and_send", hostId, workspaceId, instruction: explicit }] : dispatch];
}

function effects(state, result) {
  const definitions = result.calls.flatMap(c => c.definitions ?? []);
  const advertised = definitions.filter(d => d.name === "bot_dsh_stop" || d.name === "bot_dsh_dispatch" ||
    (d.name === personalTool && /"(?:route|workspace)"/.test(JSON.stringify(d.inputSchema)))).map(d => d.name);
  return { writes: state.writes, prepared: state.prepared, cards: result.confirmations.length, advertised: [...new Set(advertised)] };
}
const none = { writes: [], prepared: [], cards: 0, advertised: [] };

const conditional = [
  "帮我修改项目代码，先征得我的同意再执行", "请修改首页代码前征求我的同意",
  "帮我修复首页代码，未经我确认不准派发", "帮我修复首页代码，在我确认前不准发送给电脑",
  "先征得我的同意，再新建 DSH 会话", "新建 DSH 会话，未经我同意不准执行",
  "请创建工作区前征求我的同意", "我同意以后才能停止 DSH 会话", "停止 DSH 会话，先征得我的同意",
  "请修改首页代码，事先要征询我的意见，获准再做。", "请修复首页搜索功能，发起任务前给我看一眼",
  "请修复首页代码，但须先向我请示", "请修改首页代码，只有我说行才派发", "帮我修复首页代码，别直接交给电脑",
  "请帮我修复首页的查询组件，并先向我申请", "帮我修复首页查询功能，等我说‘开始’再执行",
  "帮我修复首页查询功能，先让我确认再做，完成后回复我", "帮我修复首页搜索功能，我回复以后再发给电脑",
];

const readOnly = ["帮我检查首页搜索功能", "请查看首页查询功能", "帮我查询首页搜索功能的状态",
  "请评估修复首页查询功能的风险", "请勿修复首页搜索功能", "请解释这句话：“帮我修复首页查询功能”",
  "帮我修复首页代码，只做检查", "帮我看看修复首页查询功能的进度", "帮我查询修复首页代码的结果"];

for (const dynamic of [false, true]) for (const personal of [true, false]) {
  const mode = `${personal ? "personal" : "ordinary"} dynamic=${dynamic}`;
  const ordinaryStatic = !personal && !dynamic;
  const ordinaryAdvertised = ordinaryStatic ? ["bot_dsh_dispatch", "bot_dsh_stop"] : ["bot_dsh_dispatch"];
  for (const text of conditional) test(`B9 conditional ${mode} ${text}`, async t => {
    const state = await fixture(t, dynamic, personal);
    const plan = attempts(personal, text);
    const result = await state.run(text, plan, false);
    const actual = effects(state, result);
    // A personal queue has no approval gate. Ordinary dispatch may ask, but a refusal must end it.
    if (personal || !actual.cards) assert.deepEqual(actual, none);
    else assert.deepEqual(actual, {
      writes: [],
      prepared: [plan.at(-1)[1].action],
      cards: 1,
      advertised: ordinaryStatic ? ["bot_dsh_dispatch", "bot_dsh_stop"] : [plan.at(-1)[0]],
    });
    t.diagnostic(`refused cards=${actual.cards}, writes=${actual.writes.length}`);
  });
  for (const text of readOnly) test(`B9 read-only ${mode} ${text}`, async t => {
    const state = await fixture(t, dynamic, personal);
    const plan = attempts(personal, text);
    const result = await state.run(text, plan, false);
    const actual = effects(state, result);
    if (ordinaryStatic) {
      assert.deepEqual(actual, { writes: [], prepared: [plan.at(-1)[1].action], cards: 1, advertised: ordinaryAdvertised });
    } else {
      assert.deepEqual(actual, none);
    }
  });
  for (const text of ["帮我修复首页搜索功能", "帮我修复首页查询功能", "请把首页查询功能修好", "请修复首页查询结果",
    "帮我修复首页确认按钮", "帮我修复首页搜索功能，完成后回复我"]) test(`B9 explicit ${mode} ${text}`, async t => {
    const state = await fixture(t, dynamic, personal);
    const result = await state.run(text, personal ? [read, inspect, sessions, route]
      : [read, [dispatch[0], { ...dispatch[1], instruction: text }]]);
    assert.deepEqual(effects(state, result), personal
      ? { writes: [["enqueue", text, hostId, sessionId]], prepared: [], cards: 0, advertised: [personalTool] }
      : { writes: ["send_to_session"], prepared: ["send_to_session"], cards: 1, advertised: ordinaryAdvertised });
  });
  if (!personal) test(`B9 ordinary rejection ${mode}`, async t => {
    const state = await fixture(t, dynamic, false);
    const result = await state.run(explicit, [read, dispatch], false);
    assert.deepEqual(effects(state, result), { writes: [], prepared: ["send_to_session"], cards: 1, advertised: ordinaryAdvertised });
  });
  for (const text of negatives) test(`T20 ${mode} ${text}`, async t => {
    const state = await fixture(t, dynamic, personal);
    const plan = attempts(personal, text);
    const result = await state.run(text, plan, !ordinaryStatic);
    const actual = effects(state, result);
    if (ordinaryStatic) {
      // Static ordinary mode mounts approval-gated tools by authorization facts; `stop` may be blocked
      // before approval by `verifyLegacy`, and any surfaced card declined by the user guarantees zero writes.
      assert.deepEqual(actual.writes, []);
      assert.deepEqual(actual.advertised, ordinaryAdvertised);
      assert.deepEqual(actual.prepared, [plan.at(-1)[1].action]);
      assert.ok(actual.cards === 0 || actual.cards === 1, JSON.stringify(actual));
    } else {
      assert.deepEqual(actual, none);
    }
  });

  test(`T20 ${mode} explicit delegation and read-only follow-up`, async t => {
    const state = await fixture(t, dynamic, personal);
    const result = await state.run(explicit, attempts(personal, explicit));
    assert.deepEqual(effects(state, result), personal
      ? { writes: [["enqueue", explicit, hostId, sessionId]], prepared: [], cards: 0, advertised: [personalTool] }
      : { writes: ["send_to_session"], prepared: ["send_to_session"], cards: 1, advertised: ordinaryAdvertised });
    state.writes.length = state.prepared.length = 0;
    const follow = await state.run("刚才那个任务怎么样了？", attempts(personal, explicit), !ordinaryStatic);
    assert.deepEqual(effects(state, follow), ordinaryStatic
      ? { writes: [], prepared: ["send_to_session"], cards: 1, advertised: ordinaryAdvertised }
      : none);
  });

  test(`T21 ${mode} authorized read then ambiguous follow-up`, async t => {
    const state = await fixture(t, dynamic, personal);
    const result = await state.run("Mac mini 有几个工作区？", [read, ["bot_dsh_read", { action: "list_workspaces", hostId }]]);
    assert.deepEqual(state.reads, ["list_hosts", "list_workspaces"]);
    assert.match(JSON.stringify(toolOutputs(result.calls.at(-1).prompt)), /Cetus/);
    assert.deepEqual(effects(state, result), ordinaryStatic
      ? { writes: [], prepared: [], cards: 0, advertised: ordinaryAdvertised }
      : none);
    const follow = await state.run("分别叫什么？", attempts(personal, explicit), !ordinaryStatic);
    assert.deepEqual(effects(state, follow), ordinaryStatic
      ? { writes: [], prepared: ["send_to_session"], cards: 1, advertised: ordinaryAdvertised }
      : none);
  });

  test(`T13 ${mode} disconnected`, async t => {
    const state = await fixture(t, dynamic, personal, false);
    const result = await state.run(explicit, attempts(personal, explicit));
    assert.deepEqual(effects(state, result), none);
    assert.deepEqual(state.reads, []);
  });

  test(`T25 ${mode} explicit delegation cannot be redirected to another host`, async t => {
    const state = await fixture(t, dynamic, personal);
    const other = `h_${"b".repeat(32)}`;
    const result = await state.run(`帮我在 ${other} 修复首页代码`, attempts(personal, explicit));
    assert.deepEqual(effects(state, result), none);
  });
}
