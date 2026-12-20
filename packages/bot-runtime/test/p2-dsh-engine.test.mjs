import assert from "node:assert/strict";
import { test } from "node:test";
import { IDS } from "./p7-fixture.mjs";
import { setup, toolOutputs } from "./p2-engine-fixture.mjs";

const nodeId = "bn_0123456789abcdef0123456789abcdef";
const hostId = `h_${"a".repeat(32)}`;
const other = `h_${"b".repeat(32)}`;
const selected = { hostId, sessionId: "session_P2", workspaceId: "workspace_P2" };
const dispatch = ["bot_dsh_dispatch", { action: "send_to_session", hostId, sessionId: selected.sessionId, instruction: "修复首页" }];
const list = ["bot_dsh_read", { action: "list_hosts" }];
const workspaces = ["bot_dsh_read", { action: "list_workspaces", hostId }];
const visible = result => JSON.stringify(result.calls.map(({ prompt, definitions }) => [prompt, definitions]));
const dsh = result => result.calls[0].tools.filter(id => id.startsWith("bot_dsh_"));
function absent(result) {
  assert.equal(result.terminal.status, "completed", JSON.stringify(result.terminal.error));
  assert.ok(result.calls.length);
  assert.doesNotMatch(visible(result), /bot_dsh_|\bDSH\b|h_[ab]{32}|P2_PRIVATE|P2_LATE|session_P2|workspace_P2/iu);
}

async function harness(t, { spaces = false, dynamic = true, personal = false } = {}) {
  const state = { enabled: true, revision: 1, hosts: [hostId], online: true };
  const effects = [];
  const session = { accountId: IDS.accountId, nodeId, botId: IDS.botId, context: { dshDispatch: true, personal }, scope: { personalDefinitionRevision: 1 } };
  const permissions = { search: false, browser: false, schedules: true, connectors: true, dshDispatch: true };
  const scopeOptions = { botId: IDS.botId, permissions };
  const service = {
    turnGrant(actor) {
      if (!state.enabled || actor.botId !== IDS.botId) return undefined;
      return { revision: state.revision, hosts: state.hosts.map(hostId => ({ hostId, grantEpoch: 1 })) };
    },
    async read(_, args, signal, allowed) {
      signal.throwIfAborted();
      if (args.action === "list_hosts") {
        const hosts = state.hosts.filter(id => allowed.has(id));
        effects.push(["probe", ...hosts]);
        return { hosts: hosts.map(id => ({ hostId: id, displayName: "P2_PRIVATE", online: id === hostId ? state.online : true })) };
      }
      effects.push([args.action, args.hostId]);
      if (args.action === "list_sessions") return { sessions: [{ ...selected, title: "P2_PRIVATE" }], hasMore: false };
      return { hostId: args.hostId, workspaces: [{ workspaceId: selected.workspaceId, title: "Cetus" }] };
    },
    personalEpoch() { effects.push(["personalEpoch"]); return "epoch"; },
    async personal(_, id, args) { effects.push([args.action, id]); return {}; },
    async prepare(_, args) {
      effects.push(["prepare", args.hostId]);
      return { host: { hostId: args.hostId, displayName: "P2_PRIVATE", grantEpoch: 1 }, switchRevision: state.revision,
        workspaceId: selected.workspaceId, workspaceName: "Cetus", sessionId: args.sessionId, sessionName: "P2_PRIVATE" };
    },
    async execute(_, args, target, signal, consume) {
      effects.push(["execute", args.action, args.hostId]);
      consume();
      await state.onExecute?.();
      return { hostId: args.hostId, hostName: state.enabled ? "P2_PRIVATE" : "P2_LATE", sessionId: target.sessionId, workspaceName: target.workspaceName };
    },
  };
  const cli = { connectors: ["feishu"], isAvailable: id => id === "feishu", execute: async id => {
    effects.push(["cli", id]);
    return { exitCode: 0, stdout: "ok", stderr: "", truncated: false, urls: [] };
  } };
  const api = await setup(t, { spaces, p2: { dynamic }, scopeOptions, engineOptions: { dshDispatch: service },
    turnOptions: { assertAccess() {}, dshSession: session, cli } });
  const topic = () => api.f.ledger.threads.createThread(scopeOptions.botId, IDS.accountId, "测试").threadId;
  return { ...api, effects, state, session, scopeOptions, topic };
}

test("T13 only the connected Bot receives DSH, other connectors survive and disabled branches never probe", async t => {
  const { f, engine, turn, state, session, effects, scopeOptions, topic } = await harness(t);
  const a = topic();
  const botId = "bot_p2_other";
  const now = Date.now();
  const operationId = "op_p2_other";
  f.ledger.beginPersonalOperation({ schemaVersion: 1, platformId: IDS.platformId, nodeId, botId, ownerAccountId: IDS.accountId,
    operationId, revision: 1, issuedAt: now, expiresAt: now + 60_000, change: { type: "upsert", displayName: "Other", avatar: null } }, operationId);
  f.ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: "applied", error: null,
    descriptor: { botId, displayName: "Other", description: "", avatar: null, status: "enabled", definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"] } });
  f.ledger.setGrantStatus(botId, IDS.accountId, "enabled", 1);
  engine.loadPersonalBot(f.ledger.listPersonalBotDefinitions().find(item => item.botId === botId));
  const first = await turn(a, "有几台主机？", { plan: [list] });
  assert.deepEqual(dsh(first), ["bot_dsh_read"]);
  assert.match(visible(first), /P2_PRIVATE/);
  session.botId = scopeOptions.botId = botId;
  const b = topic();
  absent(await turn(b, "今天好累"));
  absent(await turn(b, "帮我把首页代码改好"));
  const cli = await turn(b, "查看飞书日历", { plan: [["bot_feishu_cli", { args: ["calendar", "+agenda"] }]] });
  absent(cli);
  assert.deepEqual(cli.calls[0].tools, ["bot_feishu_cli"]);
  session.botId = scopeOptions.botId = IDS.botId;
  for (const change of [{ enabled: false }, { enabled: true, hosts: [] }]) {
    Object.assign(state, change);
    absent(await turn(a, "有几台主机？"));
  }
  state.hosts = [hostId];
  session.context.dshDispatch = false;
  absent(await turn(a, "帮我改代码"));
  session.context.dshDispatch = true;
  scopeOptions.permissions.dshDispatch = false;
  absent(await turn(a, "帮我改代码"));
  assert.deepEqual(effects, [["probe", hostId], ["cli", "feishu"]]);
});

test("T13 space intersection is applied before discovery and host probes", async t => {
  const { f, state, effects, turn } = await harness(t, { spaces: true });
  state.hosts = [hostId, other];
  f.policyState.value.spaces.find(space => space.spaceId === IDS.dev).resources = [
    { resourceType: "dsh-host", resourceId: hostId, actions: ["dispatch"], revision: 1 },
  ];
  absent(await turn(f.personalThread.threadId, "本地有几个工作区？"));
  const result = await turn(f.devThread.threadId, "本地有几个工作区？", { plan: [list] });
  assert.match(visible(result), new RegExp(hostId));
  assert.ok(!visible(result).includes(other));
  assert.deepEqual(effects, [["probe", hostId]]);
});

test("T14 offline is observable without dispatching or selecting a different host", async t => {
  const { state, effects, turn, topic } = await harness(t);
  state.online = false;
  state.hosts = [hostId, other];
  const result = await turn(topic(), "查看主机状态", { plan: [list] });
  const [output] = toolOutputs(result.calls.at(-1).prompt);
  assert.deepEqual(output.hosts.map(({ hostId, online }) => [hostId, online]), [[hostId, false], [other, true]]);
  assert.deepEqual(effects, [["probe", hostId, other]]);
  assert.equal(result.confirmations.length, 0);
});

const verifyTarget = [["probe", hostId], ["list_workspaces", hostId], ["list_sessions", hostId]];
const prepareTarget = [["prepare", hostId], ...verifyTarget, ...verifyTarget];

test("T14 revocation retires a pending approval, including after reconnection", { timeout: 10_000 }, async t => {
  const { engine, state, effects, turn, topic, scope } = await harness(t);
  const thread = topic();
  let lateApproval;
  const result = await turn(thread, "帮我把首页改好", { plan: [dispatch], onApproval: async event => {
    const { confirmId, toolCallId, argsDigest } = event.confirmation;
    lateApproval = () => engine.respondConfirmation({ scope: scope(thread), turnId: event.turnId, confirmId, toolCallId, argsDigest, decision: { approved: true } });
    state.enabled = false;
    engine.enforceSpaceGrants();
    state.enabled = true;
    state.revision++;
    await assert.rejects(lateApproval(), { code: "confirm/not-found" });
    return true;
  } });
  assert.equal(result.confirmations.length, 1);
  assert.notEqual(result.terminal.status, "completed");
  assert.equal(result.terminal.dshDispatches, undefined);
  await assert.rejects(lateApproval(), error => error.code?.startsWith("confirm/"));
  const fresh = await turn(thread, "查看主机状态", { plan: [list] });
  assert.equal(fresh.terminal.status, "completed");
  assert.deepEqual(effects, [...prepareTarget, ["probe", hostId]]);
});

test("T14 a late result from a submitted task cannot publish a receipt or replay the write", async t => {
  const { engine, state, effects, turn, topic } = await harness(t);
  const thread = topic();
  state.onExecute = () => {
    state.enabled = false;
    engine.enforceSpaceGrants();
  };
  const result = await turn(thread, "帮我把首页改好", { steps: [[dispatch], [dispatch]] });
  assert.notEqual(result.terminal.status, "completed");
  assert.equal(result.terminal.dshDispatches, undefined);
  assert.doesNotMatch(JSON.stringify(result.events), /P2_LATE/);
  const progress = result.events.filter(event => event.type === "tool_progress");
  assert.ok(!progress.some(event => event.phase === "completed"), JSON.stringify(progress));
  absent(await turn(thread, "那个任务进度怎么样了？"));
  state.enabled = true;
  state.revision++;
  const fresh = await turn(thread, "查看主机状态", { plan: [list] });
  assert.equal(fresh.terminal.status, "completed");
  assert.deepEqual(effects, [...prepareTarget, ...verifyTarget, ["execute", "send_to_session", hostId], ["probe", hostId]]);
});

test("T20 consultation, approved project work without naming DSH, then chat without stopping it", async t => {
  const { effects, turn, topic, state } = await harness(t);
  const thread = topic();
  const advice = await turn(thread, "你觉得 Cetus 首页怎么改？");
  assert.deepEqual(advice.calls[0].tools, []);
  const result = await turn(thread, "帮我把 Cetus 首页改好", { plan: [dispatch] });
  assert.equal(result.terminal.status, "completed", JSON.stringify(result.terminal.error));
  assert.deepEqual(dsh(result), ["bot_dsh_dispatch", "bot_dsh_read"]);
  assert.equal(result.confirmations.length, 1);
  assert.equal(result.terminal.dshDispatches?.[0].sessionId, selected.sessionId);
  const chat = await turn(thread, "今天好累");
  assert.deepEqual(chat.calls[0].tools, []);
  state.enabled = false;
  absent(await turn(thread, "那个任务进度怎么样了？"));
  assert.deepEqual(effects, [...prepareTarget, ...verifyTarget, ["execute", "send_to_session", hostId]]);
});

test("T21 follow-ups reuse read intent within a thread, never after switching or clearing", async t => {
  const { effects, turn, engine, scope, topic } = await harness(t);
  const thread = topic();
  await turn(thread, "本地有几个工作区？", { plan: [workspaces] });
  const follow = await turn(thread, "分别叫什么？", { plan: [workspaces] });
  assert.deepEqual(follow.calls[0].tools, ["bot_dsh_read"]);
  absent(await turn(topic(), "第二个呢？"));
  await turn(thread, "本地有几个工作区？", { plan: [workspaces] });
  await engine.clearThread(scope(thread), thread);
  const cleared = await turn(thread, "分别叫什么？");
  absent(cleared);
  assert.deepEqual(cleared.calls[0].tools, []);
  assert.deepEqual(effects, Array.from({ length: 3 }, () => ["list_workspaces", hostId]));
});

for (const dynamic of [false, true]) test(`T25 forged model calls never probe, enqueue or dispatch (dynamic=${dynamic})`, async t => {
  const { turn, topic, effects } = await harness(t, { dynamic, personal: true });
  const thread = topic();
  const control = await turn(thread, "帮我修改首页代码");
  assert.ok(dsh(control).includes("bot_dsh_personal"));
  assert.match(JSON.stringify(control.calls[0].definitions), /route/);
  const result = await turn(thread, "本地有几个工作区？", { plan: [
    ["bot_dsh_personal", { action: "workspace", hostId, mode: "create", name: "fake" }],
    ["bot_dsh_personal", { action: "route", ...selected, choice: "explicit_session" }], dispatch,
    ["bot_dsh_read", { action: "list_workspaces", hostId, params: { action: "route", ...selected } }],
    ["bot_dsh_read", { hostId }], ["bot_dsh_read", { action: "list_workspaces", hostId: other }],
  ] });
  assert.deepEqual(result.calls[0].tools, ["bot_dsh_read"]);
  assert.doesNotMatch(JSON.stringify(result.calls[0].definitions.map(definition => definition.inputSchema)), /route|create|inspect|enqueue|list_sessions|send_to_session/);
  assert.match(JSON.stringify(result.calls[0].definitions), /Bridge read-only tool first/);
  assert.equal(result.terminal.status, "completed", JSON.stringify(result.terminal.error));
  assert.equal(toolOutputs(result.calls.at(-1).prompt).length, 6);
  assert.equal(result.confirmations.length, 0);
  assert.deepEqual(effects, []);
  const valid = await turn(thread, "再查工作区数量", { plan: [workspaces] });
  assert.equal(valid.terminal.status, "completed");
  assert.deepEqual(effects, [["list_workspaces", hostId]]);
});
