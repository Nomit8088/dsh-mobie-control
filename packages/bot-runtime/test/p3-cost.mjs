// node packages/bot-runtime/test/p3-cost.mjs [--b10 <已安装同版依赖的 dbc7794 仓库副本>]
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const baseline = process.argv[2] === "--b10";
const root = baseline ? pathToFileURL(resolve(process.argv[3], "packages/bot-runtime") + "/") : new URL("../", import.meta.url);
const load = path => import(new URL(path, root));
const fingerprint = path => createHash("sha256").update(readFileSync(new URL(path, root))).digest("hex");
const engineSha256 = fingerprint("lib/engine/mastra-engine.js");
if (baseline) assert.equal(engineSha256, "89eaacd794da1611d3d3d70978dd801cc000a85d990da6ec3a02f867a4ea9c8b");
const { toolOutputs } = await load("test/p2-engine-fixture.mjs");
const { MastraEngine, BotLedger, validateBotRuntimeConfig } = await load("lib/index.js");
const { DEFAULT_BOT_ACCOUNT_QUOTAS } = await load("../mobile-protocol/lib/index.js");
const { BotDshDispatch } = await load("lib/dsh-dispatch.js");
const { estimateTextTokens } = await load("lib/memory-guard.js");

const hostId = `h_${"a".repeat(32)}`, workspaceId = "Cetus", sessionId = "synthetic";
const host = { hostId, displayName: "Mac mini", grantEpoch: 1 };
const target = { sessionId, workspaceId, title: "首页" };
const older = { ...target, sessionId: "previous", title: "首页 v1.0" };
const resolver = "bot_resolve_execution_target";
const cases = ["p2", "p2Online", "single", "versions", "truncated", "offline", "disabled", "plan", "empty"];
const material = ["方案：将首页搜索拆成独立组件，保留原有测试。", "确认，按此方案执行"];

// 与 p2-cost.mjs 的 full / v2 / cold 对齐，包括请求 ID、脚本输出与本地账号配置。
const nodeId = "bn_0123456789abcdef0123456789abcdef", platformId = "platform_cost", modelId = "mock/cost";
const accountId = "acc_cost", botId = "bot_cost";
async function setup(service, executionTargets) {
  const dataDir = mkdtempSync(join(tmpdir(), "p3-cost-"));
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  const config = validateBotRuntimeConfig({ nodeId, platformId, platformOrigin: "https://platform.invalid", dataDir,
    providers: { mock: { providerId: "mock", api: "chat" } }, models: [{ id: modelId }], memory: { autoExtract: false } });
  const model = { specificationVersion: "v2", provider: "local", modelId, supportedUrls: {},
    async doGenerate() { assert.fail("unexpected non-streaming request"); } };
  const engine = new MastraEngine({ config, ledger, dshDispatch: service, executionTargets, modelResolver: () => model,
    p2: { dynamic: true, persona: true, budget: true, stablePrefix: true } });
  const issuedAt = Date.now(), operationId = "op_cost", displayName = "基米";
  ledger.beginPersonalOperation({ schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId, revision: 1, issuedAt, expiresAt: issuedAt + 60_000, change: { type: "upsert", displayName, avatar: null } }, operationId);
  ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: "applied", error: null,
    descriptor: { botId, displayName, description: "", avatar: null, status: "enabled", definitionRevision: 1,
      allowedModels: [], capabilityPacks: ["core"] } });
  ledger.setGrantStatus(botId, accountId, "enabled", 1);
  ledger.setPersonalSettingsProfile(botId, accountId, { expectedRevision: ledger.getPersonalSettingsProfile(botId, accountId).revision,
    memoryEnabled: true, inheritAccountMemory: true });
  await engine.start();
  const { threadId } = ledger.threads.createThread(botId, accountId, "采样");
  const scope = { nodeId, botId, accountId, threadId, botGrantEpoch: 1, personalDefinitionRevision: 1,
    allowedModels: [modelId], defaultModel: modelId, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, capabilityPacks: ["core"],
    permissions: { search: false, browser: false, schedules: true, dshDispatch: true, connectors: false } };
  async function turn(text, next, turnId = "turn_sample_cold") {
    const calls = [];
    model.doStream = async options => {
      const call = next(options);
      const chunks = call ? [{ type: "tool-call", toolName: call[0], input: JSON.stringify(call[1]), toolCallId: `call_${turnId}_${calls.length}` }]
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: model.reply }, { type: "text-end", id: "r" }];
      calls.push(structuredClone({ prompt: options.prompt, definitions: options.tools ?? [], tools: options.tools?.map(t => t.name) ?? [] }));
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.enqueue({ type: "finish", finishReason: call ? "tool-calls" : "stop", usage: {} });
        controller.close();
      } }) };
    };
    let terminal;
    for await (const event of engine.sendTurnStream({ scope, turnId, requestId: `req_${turnId}`, threadId, text,
      signal: new AbortController().signal, assertAccess() {}, connectorStatuses: [], listUserMcpServers: () => [],
      dshSession: { nodeId, botId, accountId, scope, context: { personal: true, dshDispatch: true } } })) {
      assert.notEqual(event.type, "confirm_request");
      terminal = event;
    }
    assert.equal(terminal.status, "completed", JSON.stringify(terminal.error));
    return calls;
  }
  return { ledger, model, turn, async close() {
    try { await engine.stop(); } finally { ledger.close(); rmSync(dataDir, { recursive: true, force: true }); }
  } };
}

// 在连接边界替换 Bridge，保留主机探测缓存、真实分页、摘要处理和发送前复核。
function fixture(name) {
  const reads = [], writes = [];
  const service = new BotDshDispatch({ ledger: { getDshDispatchSettings: () => ({ enabled: name !== "disabled", revision: 1 }) } });
  service.hosts = () => [host];
  service.personalEpoch = () => "synthetic";
  service.personal = async (_, id, request) => {
    if (request.action !== "discover") writes.push(request);
    assert.equal(request.action, "discover");
    assert.equal(id, hostId);
    reads.push("discover");
    return { personal: true };
  };
  // 旧 P2 夹具在服务层计数，list_hosts 未给在线证据。另加只补 online 的同输入对照。
  if (name.startsWith("p2")) service.read = async (_, { action }) => {
    reads.push(action);
    if (action === "list_workspaces") return { workspaces: [{ workspaceId, title: workspaceId }] };
    if (action === "list_sessions") return { sessions: [{ workspaceId, sessionId, title: "首页", status: "idle" }], hasMore: false };
    assert.equal(action, "list_hosts");
    return { hosts: [{ hostId, displayName: "Cetus", workspaceId, ...(name === "p2Online" && { online: true }) }] };
  };
  service.withHost = async (_, selected, revision, signal, run) => {
    assert.equal(selected.hostId, hostId);
    signal.throwIfAborted();
    if (name === "offline") { reads.push("probe"); throw new Error("offline"); }
    let page = 0, requested = false;
    const result = await run({ request: async (method, args) => {
      requested = true;
      reads.push(args.cursor ? `${method}+` : method);
      if (method === "workspace/list") return { items: [{ workspaceId, title: workspaceId, path: "/Cetus" }] };
      if (method === "pending/snapshot") return { items: [] };
      if (method === "session/history") return { records: name === "plan" ? material.map((content, i) => ({
        event: { type: i ? "user/message" : "assistant/message", data: { content } },
      })) : [] };
      if (method !== "session/list/page") { writes.push({ method }); assert.fail(method); }
      if (args.query) return { items: [target, older].filter(s => s.sessionId === args.query), hasMore: false };
      assert.equal(args.cursor, page ? `page_${page}` : undefined);
      page++;
      if (name === "truncated") return { items: [{ ...target, sessionId: `s_${page}` }], hasMore: true, nextCursor: `page_${page}` };
      if (name === "versions") return page === 1 ? { items: [older], hasMore: true, nextCursor: "page_1" }
        : { items: [{ ...target, title: "首页 v2.0" }], hasMore: false };
      return { items: [target], hasMore: false };
    } });
    if (!requested) reads.push("probe");
    return result;
  };
  return { service, reads, writes };
}

async function sample(mode, name) {
  const aggregate = mode === "on";
  const followUp = name === "plan" || name === "empty";
  const text = followUp ? "按刚才确认的方案开发吧" : "帮我把 Cetus 首页改好";
  const shouldQueue = name === "single" || (name === "plan" && !baseline) || (name === "p2" && baseline) || name === "p2Online";
  const { service, reads, writes } = fixture(name);
  const { ledger, model, turn, close } = await setup(service, aggregate);
  try {
    if (followUp) {
      // 同话题的历史关联不计入本轮请求，能否续接取决于原会话实际摘要。
      model.reply = "关联到首页会话。";
      await turn("帮我把 Cetus 首页改好", () => null, "turn_previous");
      ledger.recordTurnEvidence("turn_previous", "user:turn_previous", { dshDispatches: [
        { hostId, hostName: host.displayName, workspaceName: workspaceId, sessionId },
      ] });
      assert.deepEqual(reads, []);
    }
    ledger.personal.request = async (_, request) => {
      writes.push(request);
      return { paused: false, items: [{ id: request.id, state: "queued" }] };
    };
    let complete = null, clarification = false;
    const plan = [];
    const calls = await turn(text, options => {
      const last = toolOutputs(options.prompt).at(-1);
      let call;
      const personal = options.tools?.some(tool => tool.name === "bot_dsh_personal");
      if (!last && personal) call = aggregate ? [resolver, { ...(followUp ? {} : { project: workspaceId }), intent: text, preferContinuation: true }]
        : ["bot_dsh_read", { action: "list_hosts" }];
      else if (last?.candidates) {
        complete = last.complete;
        const candidate = last.candidates.find(c => c.continuation && c.online);
        if (complete && !last.requiresClarification && candidate) call = ["bot_dsh_personal", { action: "route", targetRef: candidate.targetRef }];
      } else if (last?.hosts?.[0]?.online || (name === "p2" && last?.hosts?.length)) call = ["bot_dsh_personal", { action: "inspect", hostId }];
      else if (last?.workspaces?.length) call = ["bot_dsh_personal", { action: "sessions", hostId, workspaceId }];
      else if (last?.sessions) {
        complete = !last.hasMore;
        if (complete && last.sessions.length === 1) call = ["bot_dsh_personal", { action: "route", hostId, workspaceId,
          sessionId: last.sessions[0].sessionId, choice: "only_match" }];
      }
      if (call) {
        plan.push(call[0]);
      } else {
        clarification = name !== "disabled" && !last?.registered;
        model.reply = clarification ? "请确认目标。" : last?.registered ? "已排队。" : "当前无法访问。";
      }
      return call;
    });
    assert.equal(calls.length, plan.length + 1);
    for (const [i, tool] of plan.entries()) assert.ok(calls[i].tools.includes(tool), `${mode}/${name} missing ${tool}`);
    const output = toolOutputs(calls.at(-1).prompt);
    assert.equal(output.length, plan.length);
    for (const value of output) assert.ok(!value.error, JSON.stringify(value));
    const failures = calls.at(-1).prompt.filter(m => m.role === "tool").flatMap(m => m.content)
      .filter(part => part.output?.type?.startsWith("error"));
    if (mode === "off" && (name === "empty" || name === "p2")) {
      assert.equal(failures.length, 1);
      assert.match(failures[0].output.value, /target changed/i);
    } else assert.deepEqual(failures, []);
    if (aggregate && name !== "disabled") assert.equal(output[0].requiresClarification, !shouldQueue);
    if (name === "disabled") {
      assert.doesNotMatch(JSON.stringify(calls), /bot_dsh_|bot_resolve_execution_target|Mac mini/);
      assert.deepEqual(reads, []);
    } else assert.equal(calls[0].tools.includes(resolver), aggregate);
    if (name === "single" || name === "p2Online" || (baseline && name === "p2")) assert.equal(calls.length, aggregate ? 3 : 5);
    if (followUp && !baseline) assert.ok(reads.includes("session/history"), `${mode}/${name} missing history`);
    if (shouldQueue) {
      assert.equal(output.at(-1).state, "queued");
      assert.equal(complete, true);
    }
    if (name === "versions") { assert.equal(complete, true); assert.ok(reads.includes("session/list/page+")); }
    if (name === "truncated") assert.equal(complete, false);
    assert.equal(clarification, !shouldQueue && name !== "disabled");
    assert.deepEqual(writes.map(({ action, hostId, sessionId, text }) => ({ action, hostId, sessionId, text })),
      shouldQueue ? [{ action: "enqueue", hostId, sessionId, text }] : []);
    const inputs = calls.map(({ prompt, definitions }) => JSON.stringify({ messages: prompt, tools: definitions }));
    return { mode, name, selected: writes[0]?.sessionId ?? null, complete, clarification, requests: calls.length,
      inputs, reads: reads.length, pagesAfterFirst: reads.filter(r => r.endsWith("+")).length,
      writes: writes.length, breakdown: Object.fromEntries([...new Set(reads)].map(r => [r, reads.filter(x => x === r).length])) };
  } finally { await close(); }
}

const rows = [];
for (const mode of baseline ? ["B10"] : ["off", "on"]) {
  for (const name of cases) rows.push(await sample(mode, name));
}
const strings = rows.flatMap(row => row.inputs);
const python = spawnSync("python3", ["-B", "-c", `
import json, sys, tiktoken, tiktoken.load
def offline(*args, **kwargs):
    raise RuntimeError('offline')
tiktoken.load.read_file = offline
enc = tiktoken.get_encoding('o200k_base')
print(json.dumps([len(enc.encode_ordinary(s)) for s in json.load(sys.stdin)]))
`], { input: JSON.stringify(strings), encoding: "utf8" });
const counts = python.status === 0 ? JSON.parse(python.stdout) : strings.map(estimateTextTokens);
console.log(JSON.stringify({ engineSha256, model: "scripted-v2", estimator: python.status === 0 ? "o200k_base" : "estimateTextTokens", providerUsage: null,
  reads: "p2/p2Online: service reads; others: simulated probes, discover and Bridge RPCs", writes: "simulated queue requests" }));
for (const row of rows) {
  const inputs = counts.splice(0, row.requests);
  const totalInput = inputs.reduce((a, b) => a + b);
  if (baseline && row.name === "p2" && python.status === 0) assert.equal(totalInput, 5591);
  console.log(JSON.stringify({ ...row, inputs, totalInput }));
}
