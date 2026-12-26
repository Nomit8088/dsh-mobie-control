// node packages/bot-runtime/test/p2-cost.mjs [--baseline] [--samples=5] > report.json
// Baseline uses the tracked pre-P2 runtime with the same installed dependencies and protocol.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { BOT_MCP_MAX_SERVERS, DEFAULT_BOT_ACCOUNT_QUOTAS } from "@dsh-mobile/protocol";
import { estimateTextTokens } from "../lib/memory-guard.js";

const baseline = process.argv.includes("--baseline");
const revision = "989afa3918ffcd6cde701757107e9f8d82ac84e5";
if (baseline) {
  const { registerHooks } = await import("node:module");
  assert.ok(registerHooks, "Replaying the Git snapshot requires Node 22.15+ or 23.5+");
  const root = new URL("../lib/", import.meta.url).href;
  registerHooks({ load(url, context, next) {
    if (!url.startsWith(root) || !url.endsWith(".js")) return next(url, context);
    const source = execFileSync("git", ["--no-lazy-fetch", "show", `${revision}:packages/bot-runtime/lib/${url.slice(root.length)}`]);
    return { format: "module", shortCircuit: true, source };
  } });
}
const { MastraEngine, BotLedger, validateBotRuntimeConfig } = await import("../lib/index.js");
const nodeId = "bn_0123456789abcdef0123456789abcdef";
const platformId = "platform_cost", botId = "bot_cost", accountId = "acc_cost", modelId = "mock/cost";
const hostId = `h_${"a".repeat(32)}`;
const text = "今天好累";
const servers = Array.from({ length: BOT_MCP_MAX_SERVERS }, (_, i) => {
  const serverId = `mcp_${String(i).padStart(22, "0")}`;
  return { serverId, name: `Atlas${100 + i}`, revision: 1, toolNames: ["lookup"], requirement: `mcp:${serverId}` };
});
const scenarios = [
  { name: "blank", text },
  { name: "schedules", text, schedules: true },
  { name: "chat", text, schedules: true, dsh: true },
  { name: "delegate", text: "帮我把 Cetus 首页改好", schedules: true, dsh: true, plan: [
    ["bot_dsh_read", { action: "list_hosts" }],
    ["bot_dsh_personal", { action: "inspect", hostId }],
    ["bot_dsh_personal", { action: "sessions", hostId, workspaceId: "Cetus" }],
    ["bot_dsh_personal", { action: "route", hostId, workspaceId: "Cetus", sessionId: "synthetic", choice: "only_match" }],
  ] },
  { name: "approval", text: "帮我新建 DSH 会话，修改 Cetus 首页", dsh: true, plan: [
    ["bot_dsh_read", { action: "list_hosts" }],
    ["bot_dsh_dispatch", { action: "create_and_send", hostId, workspaceId: "Cetus", instruction: "帮我把 Cetus 首页改好" }],
  ] },
  { name: "skill", text, skill: true },
  { name: "connected", text, mcp: true },
  { name: "multiMcp", text: "请用 MCP 服务 Atlas100 查询最新数据", mcp: true, plan: [["mcp_atlas100_lookup"]] },
  { name: "discoverMcp", text: "帮我查一下库存", mcp: true, plan: [["mcp_atlas100_lookup"]] },
  { name: "followUp", previous: ["列出定时任务"], text: "再查一次定时任务", schedules: true, plan: [["bot_schedule_list"]] },
  { name: "ambiguous", text: "帮我查一下最近的新消息", mcp: true, schedules: true },
  { name: "memory", text, memory: true },
  { name: "longHistory", previous: ["花生过敏，不能吃花生。", "Cetus 首页开发说明。".repeat(320)], text: "换个话题，晚餐吃什么？" },
];

function scriptedModel(version, state) {
  return {
    specificationVersion: version, provider: "local", modelId, supportedUrls: {},
    async doGenerate() { throw new Error("Unexpected non-streaming model call"); },
    async doStream({ prompt, tools = [] }) {
      const { scenario, calls } = state;
      const [wanted, args = {}] = scenario.plan?.[calls.length] ?? [];
      const call = wanted && tools.some(tool => tool.name === wanted);
      const output = call ? { type: "tool-call", toolName: wanted, input: JSON.stringify(args), toolCallId: `call_${state.turnId}_${calls.length}` }
        : wanted || scenario.name === "ambiguous" ? "请明确要查询的目标。" : "好的。";
      calls.push(structuredClone({ messages: prompt, tools, output }));
      const chunks = call ? [output] : [ { type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: output }, { type: "text-end", id: "r" } ];
      const reason = call ? "tool-calls" : "stop";
      const v3 = version === "v3";
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.enqueue({ type: "finish", finishReason: v3 ? { unified: reason, raw: reason } : reason,
          usage: v3 ? { inputTokens: {}, outputTokens: {} } : {} });
        controller.close();
      } }) };
    },
  };
}

async function sample(version, mode, scenario) {
  const dataDir = mkdtempSync(join(tmpdir(), "p2-cost-"));
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  const state = { scenario };
  ledger.personal.request = async (_actor, { id, text }) => {
    assert.equal(text, scenario.text);
    state.writes++;
    state.executions++;
    return { paused: false, items: [{ id, state: "queued" }] };
  };
  const api = version === "v2" ? "chat" : "responses";
  const config = validateBotRuntimeConfig({ nodeId, platformId, platformOrigin: "https://platform.invalid", dataDir,
    providers: { mock: { providerId: "mock", api } }, models: [{ id: modelId }], memory: { autoExtract: false } });
  const dynamic = mode === "dynamic" || mode === "full";
  if (dynamic && scenario.name === "ambiguous") state.scenario = { ...scenario, plan: [["bot_discover_capabilities", { query: "查最近的邮件" }]] };
  if (dynamic && scenario.name === "discoverMcp") state.scenario = { ...scenario, plan: [
    ["bot_discover_capabilities", { query: "查 Atlas100 库存" }], ...scenario.plan,
  ] };
  const model = scriptedModel(version, state);
  const engine = new MastraEngine({ config, ledger, modelResolver: () => model,
    p2: { dynamic, persona: mode === "full", budget: mode === "full", stablePrefix: mode === "full" },
    skillManager: scenario.skill ? { getPromptCatalog: () => [{ slug: "rest", name: "休息", description: "今天好累时的休息建议" }] } : undefined,
    dshDispatch: { usable: () => true, turnGrant: () => ({ revision: 1, hosts: [{ hostId, grantEpoch: 1 }] }),
      read: async (_, { action }) => {
        state.executions++;
        if (action === "list_workspaces") return { workspaces: [{ workspaceId: "Cetus", title: "Cetus" }] };
        if (action === "list_sessions") return { sessions: [{ workspaceId: "Cetus", sessionId: "synthetic", title: "首页", status: "idle" }], hasMore: false };
        // B7 保留原样。当前节点需要明确在线证据才能复核目标。
        return { hosts: [{ hostId, displayName: "Cetus", workspaceId: "Cetus", ...(!baseline && { online: true }) }] };
      },
      personalEpoch: () => "synthetic",
      personal: async (_, _host, { action }) => {
        assert.equal(action, "discover");
        state.executions++;
        return { personal: true };
      },
      prepare: async () => ({ host: { hostId, grantEpoch: 1, displayName: "Cetus" }, switchRevision: 1, workspaceId: "Cetus", workspaceName: "Cetus" }),
      execute: async (_session, _request, _target, _signal, approve) => {
        approve();
        state.writes++;
        state.executions++;
        return { hostId, hostName: "Cetus", workspaceName: "Cetus", sessionId: "synthetic" };
      } },
  });
  const issuedAt = Date.now(), operationId = "op_cost", displayName = "基米";
  try {
    ledger.beginPersonalOperation({ schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
      operationId, revision: 1, issuedAt, expiresAt: issuedAt + 60_000, change: { type: "upsert", displayName, avatar: null } }, operationId);
    ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: "applied", error: null,
      descriptor: { botId, displayName, description: "", avatar: null, status: "enabled", definitionRevision: 1,
        allowedModels: [], capabilityPacks: ["core"] } });
    ledger.setGrantStatus(botId, accountId, "enabled", 1);
    ledger.setPersonalSettingsProfile(botId, accountId, {
      expectedRevision: ledger.getPersonalSettingsProfile(botId, accountId).revision, memoryEnabled: true, inheritAccountMemory: true,
    });
    if (scenario.memory) ledger.memories.upsert({ scope: "account", accountId, actor: "user", pinned: true, content: "今天好累时喜欢温牛奶" });
    await engine.start();
    async function run(threadId, text, turnId) {
      const scope = { nodeId, botId, accountId, threadId, botGrantEpoch: 1, personalDefinitionRevision: 1,
        allowedModels: [modelId], defaultModel: modelId, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, capabilityPacks: ["core"],
        permissions: { search: false, browser: false, schedules: !!scenario.schedules, dshDispatch: !!scenario.dsh, connectors: !!scenario.mcp } };
      Object.assign(state, { calls: [], discovered: [], executions: 0, writes: 0, turnId, discoverySteps: [] });
      const started = performance.now();
      let firstMs, terminal;
      for await (const event of engine.sendTurnStream({ scope, turnId, requestId: `req_${turnId}`, threadId, text,
        signal: new AbortController().signal, assertAccess: () => {},
        dshSession: scenario.dsh ? { nodeId, botId, accountId, scope, context: { personal: scenario.name !== "approval", dshDispatch: true } } : undefined,
        connectorStatuses: scenario.mcp ? [{ id: "gitlab", label: "DENIED_GITLAB", status: "disabled_for_bot" }] : [],
        listUserMcpServers: () => scenario.mcp ? servers : [],
        loadUserMcpTools: async (_, ids) => {
          state.discoverySteps.push(state.calls.length);
          const selected = servers.filter(server => !ids || ids.includes(server.serverId));
          const tools = {};
          const actions = {};
          for (const { name, serverId } of selected) {
            state.discovered.push(name);
            const id = `mcp_${name.toLowerCase()}_lookup`;
            actions[id] = { serverId, kind: "read" };
            tools[id] = createTool({ id, description: `[MCP: ${name}] Lookup stock`, inputSchema: z.object({}),
              execute: async () => { state.executions++; return { stock: 12 }; } });
          }
          return { tools, actions, serverIds: selected.map(server => server.serverId), disconnect: async () => {} };
        },
      })) {
        if (event.type === "confirm_request") {
          const { confirmId, toolCallId, argsDigest, toolName } = event.confirmation;
          assert.equal(toolName, "bot_dsh_dispatch");
          await engine.respondConfirmation({ scope, confirmId, turnId, toolCallId, argsDigest, decision: { approved: true } });
        }
        if (event.type === "delta" && event.kind === "text" && event.delta) firstMs ??= performance.now() - started;
        terminal = event;
      }
      assert.equal(terminal?.status, "completed", JSON.stringify(terminal));
      assert.equal(state.writes, Number(scenario.name === "delegate" || scenario.name === "approval"));
      assert.ok(firstMs !== undefined && state.calls.length);
      return { calls: state.calls, firstMs, discovered: state.discovered, discoverySteps: state.discoverySteps, executions: state.executions };
    }
    const rows = [];
    for (const cache of ["cold", "warm"]) {
      const { threadId } = ledger.threads.createThread(botId, accountId, "采样");
      for (const [i, previous] of (scenario.previous ?? []).entries()) await run(threadId, previous, `turn_previous_${i}_${cache}`);
      const result = await run(threadId, scenario.text, `turn_sample_${cache}`);
      const request = JSON.stringify(result.calls);
      if (!baseline) assert.ok(!request.includes("DENIED_GITLAB"));
      if (scenario.mcp) {
        const lookup = scenario.name === "multiMcp" || scenario.name === "discoverMcp";
        const expected = baseline ? servers.map(s => s.name) : scenario.name === "connected" ? [] : scenario.name === "multiMcp" ? ["Atlas100"]
          : dynamic ? lookup ? ["Atlas100"] : [] : servers.map(s => s.name);
        assert.deepEqual(result.discovered, expected);
        assert.deepEqual(result.discoverySteps, !expected.length ? [] : [dynamic && scenario.name === "discoverMcp" ? 1 : 0]);
        if (lookup) assert.match(JSON.stringify(result.calls.at(-1).messages.at(-1)), /"stock":12/);
      }
      if (dynamic && scenario.text === text) assert.ok(result.calls.every(c => !c.tools.some(t => /^(mcp_|bot_dsh_|bot_schedule_)/.test(t.name))));
      if (scenario.memory) assert.match(request, /温牛奶/);
      if (scenario.previous) assert.ok(request.includes(scenario.previous[0]));
      if (scenario.name === "longHistory") assert.equal(request.includes("Cetus 首页开发说明。".repeat(100)), mode !== "full");
      const plan = state.scenario.plan ?? [];
      // 当前个人路由另有两次目标扫描（每次四读）；普通内联审批自 9edd024 移除冗余 verifyLegacy 后为两次执行。
      const expectedExecutions = { delegate: baseline ? 7 : 15, approval: 2, multiMcp: 1, discoverMcp: 1 };
      const success = result.calls.length === plan.length + 1 && plan.every(([name], i) => {
        const call = result.calls[i].output;
        return call.toolName === name && result.calls[i + 1].messages.some(message => message.role === "tool" &&
          message.content.some(part => part.toolCallId === call.toolCallId && part.type === "tool-result" &&
            !part.output?.type?.startsWith("error") && !part.output?.value?.error));
      }) && result.executions === (expectedExecutions[scenario.name] ?? 0);
      if (!success) console.error(version, mode, scenario.name, JSON.stringify(result.calls.at(-1).messages.at(-1)));
      const extraClarifications = Number(scenario.name !== "ambiguous" && result.calls.at(-1).output === "请明确要查询的目标。");
      rows.push({ version, api, mode, name: scenario.name, cache, success, extraClarifications, ...result });
    }
    return rows;
  } finally {
    try { await engine.stop(); } finally { ledger.close(); rmSync(dataDir, { recursive: true, force: true }); }
  }
}

// Python is optional. Disable tiktoken's cache-miss download before resolving the encoding.
function tokenizer(strings) {
  const python = spawnSync("python3", ["-c", `
import json, sys, tiktoken, tiktoken.load
def offline(*args, **kwargs):
    raise RuntimeError('offline')
tiktoken.load.read_file = offline
enc = tiktoken.get_encoding('o200k_base')
print(json.dumps([len(enc.encode_ordinary(s)) for s in json.load(sys.stdin)]))
`], { input: JSON.stringify(strings), encoding: "utf8" });
  if (python.status !== 0) return { name: "estimateTextTokens", count: estimateTextTokens };
  const counts = JSON.parse(python.stdout);
  const byString = new Map(strings.map((s, i) => [s, counts[i]]));
  return { name: "o200k_base", count: s => byString.get(s) };
}

function parts({ messages, tools, output }) {
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\n");
  const material = messages.filter(m => m.role !== "system").flatMap(m => m.content)
    .map(part => typeof part === "string" ? part : part.type === "text" ? part.text : JSON.stringify(part)).join("\n");
  return { system, material, tools: JSON.stringify(tools), input: JSON.stringify({ messages, tools }),
    output: typeof output === "string" ? output : JSON.stringify(output) };
}

const samples = Number(process.argv.find(arg => arg.startsWith("--samples="))?.split("=")[1] ?? 1);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
const rows = [];
for (const version of ["v2", "v3"]) {
  for (const mode of baseline ? ["baseline"] : ["static", "dynamic", "full"]) {
    for (const scenario of scenarios) {
      for (let i = 0; i < samples; i++) rows.push(...await sample(version, mode, scenario));
    }
  }
}
const tokenizerUsed = tokenizer([...new Set(rows.flatMap(row => row.calls.flatMap(call => Object.values(parts(call)))))]);
function measure(call) {
  const fields = parts(call);
  const tokens = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, tokenizerUsed.count(v)]));
  assert.ok(tokens.system && tokens.material && tokens.input && tokens.output);
  return { ...tokens, envelope: tokens.input - tokens.system - tokens.material - tokens.tools,
    inputBytes: Buffer.byteLength(fields.input), toolsBytes: Buffer.byteLength(fields.tools), toolCount: call.tools.length };
}
const results = rows.map(({ calls, ...row }) => {
  const steps = calls.map(measure);
  const total = Object.fromEntries(Object.keys(steps[0]).map(k => [k, steps.reduce((sum, step) => sum + step[k], 0)]));
  const first = steps[0];
  const inputTarget = ({ delegate: 1500, approval: 1500, multiMcp: 1000, followUp: 1000,
    discoverMcp: 800, ambiguous: 800, memory: 900, longHistory: 2700 })[row.name] ?? 500;
  const overBy = Math.max(0, first.input - inputTarget);
  const reasons = [];
  if (overBy && first.toolCount) reasons.push("tool definitions");
  if (overBy && first.system + first.envelope > inputTarget) reasons.push("system and envelope");
  if (overBy && first.material > 100) reasons.push("history or material");
  if (overBy && !reasons.length) reasons.push("combined input");
  const requestTarget = ["delegate", "approval"].includes(row.name) ? 3 : ["multiMcp", "followUp"].includes(row.name) ? 2 : null;
  if (requestTarget && steps.length > requestTarget) reasons.push("host, workspace and session checks before queueing");
  return { ...row, requests: steps.length, inputTarget, overBy, requestTarget, reasons, steps, total };
});
const groups = Object.groupBy(results, r => [r.version, r.mode, r.cache, r.name].join("/"));
const summary = Object.entries(groups).map(([group, values]) => {
  const times = values.map(v => v.firstMs).sort((a, b) => a - b);
  const mean = key => values.reduce((sum, row) => sum + Number(row[key]), 0) / values.length;
  return { group, firstMsP50: times[Math.ceil(samples * .5) - 1], firstMsP95: times[Math.ceil(samples * .95) - 1],
    scriptedSuccessRate: mean("success"), extraClarifications: mean("extraClarifications"), requests: mean("requests") };
});
console.log(JSON.stringify({ runtime: baseline ? revision : "working lib", node: process.version, modelId, samples,
  tokenizer: tokenizerUsed.name, providerUsage: null, providerCacheHitRate: null, providerCost: null,
  cache: "cold = first sample on isolated engine, warm = repeat on same engine in fresh thread, no provider cache",
  envelope: "serialized input minus system, non-system material and tool estimates, includes token boundary effects",
  summary, results }, null, 2));
if (results.some(row => !row.success)) process.exitCode = 1;
