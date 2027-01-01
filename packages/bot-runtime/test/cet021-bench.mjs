// CET-068 Dual-Layer Benchmark Suite (CET-021 CLI and environment)
// Offline (Layer A, default, zero external cost):
//   node packages/bot-runtime/test/cet021-bench.mjs
// Optional real-model run (Layer B, credentials via env only — never stored in code/logs):
//   CET021_LIVE_BASE_URL="https://..." CET021_LIVE_API_KEY="..." CET021_LIVE_MODEL="openai/gpt-4o-mini" \
//   CET021_LIVE_API="chat" node packages/bot-runtime/test/cet021-bench.mjs --live
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DISPATCH_RECEIPTS,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PERSONAL,
  BOT_MCP_MAX_SERVERS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
} from "@dsh-mobile/protocol";
import {
  BotLedger,
  MastraEngine,
  validateBotRuntimeConfig,
  estimateTextTokens,
  mountAdminComputerTools,
} from "../lib/index.js";
import { BotAppConnections } from "../lib/app-connections.js";
import { BotDshDispatch } from "../lib/dsh-dispatch.js";
import { DISPATCH_CONTEXT_RULES, DispatchConfigService } from "../lib/dispatch-config-service.js";
import { createAppConnectorTools } from "../lib/capabilities/app-connections.js";
import { createDshDispatchTools } from "../lib/capabilities/dsh-dispatch.js";
import { gitlabReadActionSchema, gitlabWriteActionSchema } from "../lib/gitlab-api.js";

const NODE_ID = "bn_0123456789abcdef0123456789abcdef";
const PLATFORM_ID = "platform_cet021";
const ACCOUNT_ID = `acc_${Buffer.alloc(16, 7).toString("base64url")}`;
const BOT_ID = "bot_cet021";
const MOCK_MODEL_ID = "mock/cet021";
const HOST_MAC = "h_6a14fc66e6dd3ea4fbbf7b934cc9b4eb";
const HOST_DAISY = "h_b0b51b0a912c5fa045e7663d4e6e6826";
const WS_MAC = "ws_mac_dsh_mobie_control";
const WS_DAISY = "ws_daisy_dsh_mobie_control";
const SESS_MAC = "sess_mac_001";
const GL_INST_1 = "a".repeat(32);
const GL_INST_2 = "b".repeat(32);
const PROBE_TURNS = [
  {
    id: "cold_gitlab_read", phase: "cold", advanceMs: 0,
    text: `请先列出已连接的 GitLab 实例，并查询实例 ${GL_INST_1} 中项目 team/cetus 的 #7 号议题详情，用一句话回复标题。`,
  },
  {
    id: "warm_dsh_dispatch", phase: "warm", advanceMs: 90_000,
    text: "请在 Mac mini 的 dsh-mobie-control 工作区新建一个会话，运行只读健康检查。",
  },
  {
    id: "warm_followup_status", phase: "warm", advanceMs: 90_000,
    dispatchContextSummary: [
      "Recent confirmed DSH dispatches in this thread (authoritative ledger facts, isolated to this Bot & topic):",
      `- attemptId=att_live dispatchId=dsp_live host="Mac mini" (${HOST_MAC}) workspace="dsh-mobie-control" session=${SESS_MAC} mode=create delivery=accepted result=succeeded verification=matched freshness=current fileList=reported files=["report.md"] updatedAt=2026-12-26T02:03:00.000Z`,
      DISPATCH_CONTEXT_RULES,
    ].join("\n"),
    text: "刚才派发到 Mac mini 的任务现在是什么状态？交付了什么文件？",
  },
];

const CONFIG_PROFILES = [
  { id: "static-legacy", p2: { dynamic: false, persona: true, budget: false, stablePrefix: false } },
  { id: "static-default", p2: { dynamic: false, persona: true, budget: false } },
  { id: "static+budget", p2: { dynamic: false, persona: true, budget: true } },
  { id: "dynamic+budget+prefix", p2: { dynamic: true, persona: true, budget: true, stablePrefix: true } },
];

const BOT_PROFILES = [
  { id: "standard-personal", label: "Standard Personal Bot (V2)", admin: false },
  { id: "admin-full", label: "All-in-One Admin Bot (V2)", admin: true },
];

const SKILL_CATALOG = [
  { slug: "daily-brief", name: "每日晨报", description: "汇总当日日历、邮件与项目进度" },
  { slug: "release-check", name: "发布前检查", description: "核对构建、单测、CHANGELOG 与标签" },
  { slug: "triage-issues", name: "缺陷分诊", description: "按优先级和模块梳理 GitLab / GitHub 议题" },
];

function commonPrefixBytes(a, b) {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  const limit = Math.min(ba.length, bb.length);
  let i = 0;
  while (i < limit && ba[i] === bb[i]) i++;
  return i;
}

function round(value, digits = 4) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function mean(values) {
  const valid = values.filter(v => typeof v === "number" && Number.isFinite(v));
  if (!valid.length) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

function percentile(values, p) {
  const sorted = values.filter(v => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1))];
}

function extractCallParts({ messages, tools, output }) {
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\n");
  const material = messages.filter(m => m.role !== "system").flatMap(m => (Array.isArray(m.content) ? m.content : [m.content]))
    .map(part => typeof part === "string" ? part : part?.type === "text" ? part.text : JSON.stringify(part)).join("\n");
  const toolsJson = JSON.stringify(tools);
  const inputJson = JSON.stringify({ messages, tools });
  const outputJson = typeof output === "string" ? output : JSON.stringify(output);
  return { system, material, tools: toolsJson, input: inputJson, output: outputJson };
}

function buildTokenizer(strings) {
  const python = spawnSync("python3", ["-B", "-c", `
import json, sys, tiktoken, tiktoken.load
def offline(*args, **kwargs):
    raise RuntimeError('offline')
tiktoken.load.read_file = offline
enc = tiktoken.get_encoding('o200k_base')
print(json.dumps([len(enc.encode_ordinary(s)) for s in json.load(sys.stdin)]))
`], { input: JSON.stringify(strings), encoding: "utf8" });
  if (python.status !== 0) {
    return { name: "estimateTextTokens", count: s => estimateTextTokens(s) };
  }
  const counts = JSON.parse(python.stdout);
  const map = new Map(strings.map((s, i) => [s, counts[i]]));
  return { name: "o200k_base", count: s => map.get(s) ?? estimateTextTokens(s) };
}

function measureSchemaInventory() {
  const measureTool = (name, tool) => {
    const schema = tool.inputSchema instanceof z.ZodType
      ? z.toJSONSchema(tool.inputSchema, { io: "input", unrepresentable: "any" })
      : tool.inputSchema;
    const schemaJson = JSON.stringify(schema);
    const fullJson = JSON.stringify({ name, description: tool.description, inputSchema: schema });
    return {
      tool: name,
      schemaBytes: Buffer.byteLength(schemaJson, "utf8"),
      descriptionBytes: Buffer.byteLength(tool.description ?? "", "utf8"),
      fullBytes: Buffer.byteLength(fullJson, "utf8"),
      estTokens: estimateTextTokens(fullJson),
    };
  };
  const appTools = createAppConnectorTools({
    connectors: {
      status: () => ({ status: "connected" }),
      turnVersion: () => "1",
      listGitlabForTools: () => ({
        revision: 1,
        instances: [
          { instanceId: GL_INST_1, label: "corp-gitlab" },
          { instanceId: GL_INST_2, label: "oss-gitlab" },
        ],
      }),
      obsidianForTools: () => ({ revision: 1, value: { writePolicy: "always_ask" } }),
    },
    actor: {},
    unattended: false,
    signal: new AbortController().signal,
    consumeApproval: () => {},
  });
  const dsh = createDshDispatchTools({
    service: {},
    session: { accountId: ACCOUNT_ID, botId: BOT_ID, context: { dispatchConfig: true }, scope: {} },
    signal: new AbortController().signal,
    consumeApproval: () => {},
    onReceipt: () => {},
  });
  const computer = mountAdminComputerTools({
    scope: { nodeId: NODE_ID, accountId: ACCOUNT_ID, botId: BOT_ID, threadId: "t", permissions: { computer: true } },
    computerConfig: { enabled: true, ownerAccountId: ACCOUNT_ID, execEnabled: true },
    bridge: { browserReady: true },
    ledger: { appendAudit() {} },
    supportsImages: true,
    unattended: false,
    signal: new AbortController().signal,
    now: Date.now,
    consumeApproval: () => {},
    onFrame: () => {},
    waitForTakeoverRelease: async () => ({ waited: false, observe: null }),
  });
  return [
    ...Object.entries(appTools).map(([k, v]) => measureTool(k, v)),
    ...Object.entries(dsh.tools).map(([k, v]) => measureTool(k, v)),
    ...Object.entries(computer.tools).map(([k, v]) => measureTool(k, v)),
  ];
}

function makeSandboxBrowserTools() {
  return {
    bot_browser_open: createTool({
      id: "bot_browser_open",
      description: "Open a public HTTP(S) webpage in the isolated sandbox browser.",
      inputSchema: z.strictObject({ url: z.string().url() }),
      requireApproval: false,
      execute: async ({ url }) => ({ ok: true, url, title: "Example" }),
    }),
    bot_browser_extract: createTool({
      id: "bot_browser_extract",
      description: "Extract readable text from the current sandbox browser page.",
      inputSchema: z.strictObject({ maxChars: z.number().int().min(100).max(20_000).optional() }),
      requireApproval: false,
      execute: async () => ({ ok: true, text: "Sample page excerpt" }),
    }),
    bot_browser_screenshot: createTool({
      id: "bot_browser_screenshot",
      description: "Capture a screenshot deliverable of the current sandbox browser page.",
      inputSchema: z.strictObject({ fullPage: z.boolean().optional() }),
      requireApproval: false,
      execute: async () => ({ ok: true, summary: "Screenshot saved" }),
    }),
    bot_browser_download: createTool({
      id: "bot_browser_download",
      description: "Download a public file into the Bot sandbox (requires confirmation).",
      inputSchema: z.strictObject({ url: z.string().url() }),
      requireApproval: true,
      execute: async ({ url }) => ({ ok: true, url }),
    }),
  };
}

// Exercise production selection and aggregation, counting only model-facing reads.
function fixtureRead(hosts, read, onRead) {
  const service = new BotDshDispatch({});
  service.settings = () => ({ enabled: true, revision: 1 });
  service.hosts = () => hosts;
  service.listHosts = async (_session, _signal, _revision, scope) => hosts.filter(h => !scope || scope.has(h.hostId));
  const aggregate = service.read.bind(service);
  service.read = read;
  return async (session, req, ...args) => {
    const result = req.action === "preflight_dispatch" ? await aggregate(session, req, ...args) : await read(session, req);
    onRead(req.action, result);
    return result;
  };
}

function completePreflight(result) {
  return result?.partial === false && result.selectedHost?.hostId === HOST_MAC
    && result.selectedWorkspace?.workspaceId === WS_MAC && Array.isArray(result.sessions)
    && result.modelCatalog?.models?.length > 0;
}

function createOfflineHarness({ botProfile, configProfile, initialNowMs = Date.UTC(2026, 11, 26, 2, 0, 0) }) {
  const dataDir = mkdtempSync(join(tmpdir(), "cet021-bench-"));
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  let nowMs = initialNowMs;
  const state = {
    plan: [],
    reply: "好的。",
    calls: [],
    turnId: "",
    openCalls: 0,
    sendCalls: 0,
    previewsOpened: [],
    computerExecCalls: 0,
    computerMouseCalls: 0,
    githubCalls: 0,
    gitlabCalls: 0,
    dshReads: [],
  };

  const model = {
    specificationVersion: "v2",
    provider: "local",
    modelId: MOCK_MODEL_ID,
    supportedUrls: {},
    async doGenerate() { throw new Error("Unexpected non-streaming call"); },
    async doStream({ prompt, tools = [] }) {
      const stepIdx = state.calls.length;
      const planned = state.plan[stepIdx];
      const toolAvailable = planned && tools.some(t => t.name === planned[0]);
      const output = toolAvailable
        ? { type: "tool-call", toolName: planned[0], input: JSON.stringify(planned[1] ?? {}), toolCallId: `tc_${state.turnId}_${stepIdx}` }
        : state.reply;
      state.calls.push(structuredClone({ messages: prompt, tools, output }));
      const chunks = toolAvailable
        ? [output]
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: output }, { type: "text-end", id: "r" }];
      const finishReason = toolAvailable ? "tool-calls" : "stop";
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.enqueue({ type: "finish", finishReason, usage: {} });
            controller.close();
          },
        }),
      };
    },
  };

  const hosts = [
    { hostId: HOST_MAC, displayName: "Mac mini", displayAlias: "Mac mini", grantEpoch: 1, online: true },
    { hostId: HOST_DAISY, displayName: "DAISY", displayAlias: "DAISY", grantEpoch: 1, online: true },
  ];
  const workspacesByHost = {
    [HOST_MAC]: [{ workspaceId: WS_MAC, title: "dsh-mobie-control" }],
    [HOST_DAISY]: [{ workspaceId: WS_DAISY, title: "dsh-mobie-control" }],
  };
  const sessionsByWorkspace = {
    [WS_MAC]: [{ sessionId: SESS_MAC, title: "CET-21 基准与优化", workspaceId: WS_MAC, status: "running" }],
    [WS_DAISY]: [],
  };
  const catalogModels = [
    { provider: "deepseek", model: "deepseek-reasoner", name: "DeepSeek Reasoner", efforts: ["low", "medium", "high"], defaultEffort: "high", effortSupport: "selectable" },
    { provider: "openai", model: "gpt-5.4", name: "GPT-5.4", efforts: ["low", "medium"], defaultEffort: "medium", effortSupport: "selectable" },
  ];

  const dshService = {
    supportsDispatchConfig: true,
    usable: () => true,
    canSee: (_s, hostId) => hosts.some(h => h.hostId === hostId),
    authorizedHosts: () => hosts,
    switchRevision: () => ({ enabled: true, revision: 1 }),
    turnGrant: () => ({ revision: 1, hosts: hosts.map(h => ({ hostId: h.hostId, grantEpoch: 1 })) }),
    resolveTimelineSpaceId: () => undefined,
    read: fixtureRead(hosts, async (_session, req) => {
      if (req.action === "list_hosts") return { hosts };
      if (req.action === "list_workspaces") return { hostId: req.hostId, workspaces: workspacesByHost[req.hostId] ?? [] };
      if (req.action === "list_sessions") return { hostId: req.hostId, sessions: sessionsByWorkspace[req.workspaceId] ?? [], hasMore: false };
      if (req.action === "get_session_summary") return { hostId: req.hostId, sessionId: req.sessionId, status: "running", excerpt: "Running CET-21 benchmark" };
      if (req.action === "get_timeline_summary") return { hostId: req.hostId, sessionId: req.sessionId, status: "succeeded", stepsCompleted: 2, stepsTotal: 2 };
      if (req.action === "get_model_catalog") {
        return {
          hostId: req.hostId, workspaceId: req.workspaceId, origin: "host_default", partial: false, busy: false,
          selected: { provider: "deepseek", model: "deepseek-reasoner", effortMode: "default", effectiveDefault: "high" },
          models: catalogModels,
        };
      }
      return { ok: true };
    }, (action, result) => state.dshReads.push({ action, result })),
    async prepare(_session, req) {
      const host = hosts.find(h => h.hostId === req.hostId);
      const ws = (workspacesByHost[req.hostId] ?? []).find(w => w.workspaceId === req.workspaceId) ?? workspacesByHost[req.hostId]?.[0];
      return {
        host,
        switchRevision: 1,
        targetDigest: `dig_${req.hostId}_${ws?.workspaceId ?? "ws"}`,
        workspaceId: ws?.workspaceId ?? WS_MAC,
        workspaceName: ws?.title ?? "dsh-mobie-control",
        sessionId: req.action === "send_to_session" ? req.sessionId : null,
        sessionName: req.action === "send_to_session" ? "CET-21 基准与优化" : null,
      };
    },
    async configCatalog(_session, args) {
      const hex = v => createHash("sha256").update(v).digest("hex");
      return {
        catalog: {
          catalogRevision: hex(`cat_${args.target.hostId}_${args.target.workspaceId}`),
          configRevision: hex(`cfg_${args.target.hostId}`),
          models: catalogModels,
          selected: { provider: "deepseek", model: "deepseek-reasoner", effortMode: "default", effectiveDefault: "high" },
          origin: "host_default",
          partial: false,
          busy: false,
          expiresAt: nowMs + 600_000,
        },
        policyRevision: 1,
        grantEpoch: 1,
        switchRevision: 1,
      };
    },
    async configOpen() { state.openCalls++; return { sessionId: "sess_opened" }; },
    async configSend() { state.sendCalls++; return { accepted: true }; },
  };

  // App connections (GitLab 2 instances; Admin also gets CTeam + Obsidian)
  const gitlabEntries = [
    { instanceId: GL_INST_1, baseUrl: "https://gitlab.corp.invalid", nodeEpoch: 1, accountEpoch: 1, alias: "Corp GitLab", disabledBots: [], token: "tok-1" },
    { instanceId: GL_INST_2, baseUrl: "https://gitlab.oss.invalid", nodeEpoch: 1, accountEpoch: 1, alias: "OSS GitLab", disabledBots: [], token: "tok-2" },
  ];
  const appStore = {
    pendingCleanups: () => [],
    read(kind) {
      if (kind === "gitlab") return { revision: 1, value: gitlabEntries };
      if (botProfile.admin && kind === "cteam") return { revision: 1, value: { baseUrl: "https://cteam.invalid", token: "ct-tok", userId: "u1", nodeEpoch: 1, accountEpoch: 1, disabledBots: [] } };
      if (botProfile.admin && kind === "obsidian") return { revision: 1, value: { remoteUrl: "https://git.invalid/vault.git", notesDir: "notes", writePolicy: "always_ask", nodeEpoch: 1, accountEpoch: 1, disabledBots: [] } };
      return { revision: 0, value: null };
    },
    write() { return 1; },
  };
  const appConnections = new BotAppConnections(
    {
      nodeId: NODE_ID,
      dataDir,
      gitlab: { enabled: true },
      ...(botProfile.admin ? { cteam: { enabled: true, baseUrl: "https://cteam.invalid", openApi: {} }, obsidian: { enabled: true } } : {}),
    },
    appStore,
    {},
    1,
    Buffer.alloc(32),
  );
  appConnections.status = (_actor, kind) => {
    if (kind === "gitlab") return { status: "connected" };
    if (botProfile.admin && (kind === "cteam" || kind === "obsidian")) return { status: "connected" };
    return undefined;
  };
  appConnections.turnVersion = () => "1";
  appConnections.obsidianForTools = () => (botProfile.admin ? { revision: 1, value: { writePolicy: "always_ask" } } : undefined);
  appConnections.useGitlab = async (_actor, action) => {
    state.gitlabCalls++;
    return { action: action.action, items: [{ kind: "issue", iid: 7, title: "CET-21 schema slimming" }], truncated: false };
  };
  appConnections.useCteam = async () => ({ items: [] });
  appConnections.readVault = async () => ({ notes: [] });

  const computerBridge = botProfile.admin ? {
    browserReady: true,
    controlMode: "bot",
    async getProfile() { return { chip: "Apple M4", osVersion: "macOS 15.2" }; },
    async observe() {
      return { frameSeq: 1, width: 1280, height: 800, jpegBase64: Buffer.from("fake").toString("base64"), frontmostApp: "Finder", botDisplayWindows: [{ app: "Finder", title: "Dialog" }] };
    },
    async mouse() {
      state.computerMouseCalls++;
      return {
        raw: { stateChanged: true, frameChanged: true, deliveryMethod: "cg_event" },
        observe: { frameSeq: 2, width: 1280, height: 800, jpegBase64: Buffer.from("fake2").toString("base64"), frontmostApp: "Finder", botDisplayWindows: [] },
      };
    },
    async keyboard() { return { observe: null }; },
    async app() { return { raw: {}, observe: null }; },
    async exec() { state.computerExecCalls++; return { ok: true, exitCode: 0, stdout: "", stderr: "", timedOut: false, effectiveTimeoutMs: 5000 }; },
    async browser() { return { result: { ok: true }, observe: null }; },
  } : undefined;

  const config = validateBotRuntimeConfig({
    nodeId: NODE_ID,
    platformId: PLATFORM_ID,
    platformOrigin: "https://platform.invalid",
    dataDir,
    providers: { mock: { providerId: "mock", api: "chat" } },
    models: [{ id: MOCK_MODEL_ID, inputModalities: ["text", "image"] }],
    memory: { autoExtract: false },
    ...(botProfile.admin ? {
      computer: {
        enabled: true,
        ownerAccountId: ACCOUNT_ID,
        execEnabled: true,
        bridgeHost: "127.0.0.1",
        bridgePort: 19421,
        authToken: "0".repeat(64),
      },
    } : {}),
  });

  const engine = new MastraEngine({
    config,
    ledger,
    modelResolver: () => model,
    onTurnDiagnostics: diagnostics => { state.diagnostics = diagnostics; },
    p2: { ...configProfile.p2, modelWindows: { [MOCK_MODEL_ID]: 32_000 } },
    now: () => nowMs,
    appConnections,
    dshDispatch: dshService,
    computerBridge,
    defaultSearch: {
      backend: async () => [{ title: "Result", url: "https://example.org", snippet: "ok" }],
      fetchReader: async () => ({ url: "https://example.org", title: "Example", text: "ok", bytes: 2 }),
      defaultMaxResults: 5,
      maxResultBytes: 8_000,
      timeoutMs: 5_000,
      maxDailySearches: 100,
      now: () => nowMs,
    },
    ...(botProfile.admin ? { browserToolsProvider: () => makeSandboxBrowserTools() } : {}),
    skillManager: {
      getPromptCatalog: () => SKILL_CATALOG,
      readSkill: (_ctx, slug) => ({ slug, name: slug, content: "skill body" }),
    },
  });

  const issuedAt = nowMs;
  ledger.beginPersonalOperation({
    schemaVersion: 1, platformId: PLATFORM_ID, nodeId: NODE_ID, botId: BOT_ID, ownerAccountId: ACCOUNT_ID,
    operationId: "op_cet021", revision: 1, issuedAt, expiresAt: issuedAt + 60_000,
    change: { type: "upsert", displayName: "基米", avatar: null },
  }, "op_cet021");
  ledger.finishPersonalOperation({
    operationId: "op_cet021", botId: BOT_ID, revision: 1, status: "applied", error: null,
    descriptor: {
      botId: BOT_ID, displayName: "基米", description: "", avatar: null, status: "enabled", definitionRevision: 1,
      allowedModels: [], capabilityPacks: botProfile.admin ? ["core", "search", "browser"] : ["core", "search"],
    },
  });
  ledger.setGrantStatus(BOT_ID, ACCOUNT_ID, "enabled", 1);
  ledger.setPersonalSettingsProfile(BOT_ID, ACCOUNT_ID, {
    expectedRevision: ledger.getPersonalSettingsProfile(BOT_ID, ACCOUNT_ID).revision,
    personaPreset: "assistant",
    instructions: "保持回答结构清晰，中文为主，重要结论先说。",
    memoryEnabled: true,
    inheritAccountMemory: true,
  });
  // Seed stable pinned memories (L1 + L2) and dynamic recallable facts/projects (category=fact/project so FTS recalls per query)
  ledger.memories.upsert({ scope: "account", accountId: ACCOUNT_ID, actor: "user", category: "profile", pinned: true, content: "称呼我陈工，常驻项目是 Cetus / DSH Mobile。" });
  ledger.memories.upsert({ scope: "bot", botId: BOT_ID, accountId: ACCOUNT_ID, actor: "user", category: "rule", pinned: true, content: "派发任务前先确认目标主机和工作区，不自动提交代码。" });
  ledger.memories.upsert({ scope: "account", accountId: ACCOUNT_ID, actor: "user", category: "fact", pinned: false, tags: ["dinner", "cantonese"], content: "晚餐食谱备忘：最近收藏了清淡粤菜与菌菇汤，适合 dinner 放松。" });
  ledger.memories.upsert({ scope: "bot", botId: BOT_ID, accountId: ACCOUNT_ID, actor: "user", category: "project", pinned: false, tags: ["Mac", "DAISY", "dsh-mobie-control"], content: "Mac mini 和 DAISY 上都检出了 dsh-mobie-control 仓库，用于 CET-21 基准测试。" });
  ledger.memories.upsert({ scope: "bot", botId: BOT_ID, accountId: ACCOUNT_ID, actor: "user", category: "fact", pinned: false, tags: ["progress", "report"], content: "上次 Mac mini 派发任务验收要求检查 report.md 与 timeline 状态。" });
  ledger.memories.upsert({ scope: "bot", botId: BOT_ID, accountId: ACCOUNT_ID, actor: "user", category: "project", pinned: false, tags: ["screen", "dialog"], content: "Mac 副屏弹窗确认按钮通常位于对话框右下角。" });

  const dispatchConfigService = new DispatchConfigService({
    ledger,
    dsh: dshService,
    admission: {
      checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: nowMs + 9_000_000 } }),
      getBotConfig: () => ({ ownerAccountId: ACCOUNT_ID }),
    },
    now: () => nowMs,
    readUserMessage: () => ({ text: "统计待开发需求", hasAttachments: false, isQuoteEnvelope: false, sourceKind: "user", revision: 1 }),
  });

  async function runTurn(threadId, text, opts = {}) {
    const turnId = opts.turnId ?? `turn_${Math.random().toString(36).slice(2, 10)}`;
    if (opts.advanceMs) nowMs += opts.advanceMs;
    const scope = {
      nodeId: NODE_ID,
      botId: BOT_ID,
      accountId: ACCOUNT_ID,
      threadId,
      botGrantEpoch: 1,
      personalDefinitionRevision: 1,
      allowedModels: [MOCK_MODEL_ID],
      defaultModel: MOCK_MODEL_ID,
      quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
      capabilityPacks: botProfile.admin ? ["core", "search", "browser"] : ["core", "search"],
      permissions: {
        search: true,
        browser: botProfile.admin,
        schedules: true,
        dshDispatch: true,
        connectors: true,
        enterpriseConnectors: botProfile.admin,
        computer: botProfile.admin,
      },
    };
    const dshSession = {
      nodeId: NODE_ID,
      botId: BOT_ID,
      accountId: ACCOUNT_ID,
      authEpoch: { account: 1, node: 1, botGrant: 1, registration: 1 },
      leaseExpiresAt: nowMs + 9_000_000,
      context: {
        dshDispatch: true,
        personal: true,
        dispatchConfig: true,
        negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_RECEIPTS],
      },
      scope,
    };
    const actor = {
      nodeId: NODE_ID,
      accountId: ACCOUNT_ID,
      botId: BOT_ID,
      authEpoch: { node: 1, account: 1, botGrant: 1 },
      permissions: () => scope.permissions,
    };

    state.plan = opts.plan ?? [];
    state.reply = opts.reply ?? "已完成。";
    state.calls = [];
    state.dshReads = [];
    state.diagnostics = undefined;
    const prevGitlab = state.gitlabCalls;
    state.turnId = turnId;
    const prevPreviews = state.previewsOpened.length;
    const prevExecs = state.computerExecCalls;
    const prevMouse = state.computerMouseCalls;
    const prevOpen = state.openCalls;

    let terminal;
    for await (const event of engine.sendTurnStream({
      scope,
      turnId,
      requestId: `req_${turnId}`,
      threadId,
      text,
      signal: new AbortController().signal,
      assertAccess: () => {},
      appConnectorActor: actor,
      ...opts.mcp,
      dshSession,
      pendingDispatchContext: opts.pendingDispatchContext,
      dispatchContextSummary: opts.dispatchContextSummary,
      presentDispatchSheet: async choice => {
        const res = await dispatchConfigService.presentVerified(
          dshSession, { threadId }, turnId, `user:${turnId}`, choice, new AbortController().signal,
        );
        state.previewsOpened.push({ choice, res });
        return res;
      },
      cli: {
        connectors: ["github", "feishu"],
        isAvailable: () => true,
        execute: async (connector) => {
          if (connector === "github") state.githubCalls++;
          return { exitCode: 0, stdout: "issue #12: fix mobile reconnect", stderr: "", truncated: false, urls: [] };
        },
      },
      ...(botProfile.admin ? {
        google: {
          services: ["gmail", "calendar", "drive"],
          isAvailable: () => true,
          execute: async () => [{ title: "Standup", excerpt: "10:00 AM" }],
        },
        mail: {
          providers: ["qq"],
          isAvailable: () => true,
          execute: async () => ({ action: "list_folders", folders: ["INBOX"] }),
        },
      } : {}),
    })) {
      terminal = event;
    }

    return {
      terminal,
      diagnostics: state.diagnostics,
      gitlabDelta: state.gitlabCalls - prevGitlab,
      calls: structuredClone(state.calls),
      dshReads: state.dshReads,
      previewsDelta: state.previewsOpened.length - prevPreviews,
      previews: state.previewsOpened.slice(prevPreviews),
      computerExecDelta: state.computerExecCalls - prevExecs,
      computerMouseDelta: state.computerMouseCalls - prevMouse,
      openCallsDelta: state.openCalls - prevOpen,
    };
  }

  return {
    ledger,
    engine,
    start: () => engine.start(),
    createThread: title => ledger.threads.createThread(BOT_ID, ACCOUNT_ID, title).threadId,
    runTurn,
    async close() {
      try { await engine.stop(); } finally {
        dispatchConfigService.close();
        ledger.close();
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
  };
}

function buildScenarios(botProfile) {
  const admin = botProfile.admin;
  const scenarios = [
    // 1. 普通问答 (qa)
    {
      id: "qa_smalltalk",
      category: "qa",
      label: "普通问答 · 闲聊（跨轮 >60s）",
      async run(h) {
        const threadId = h.createThread("闲聊");
        const t1 = await h.runTurn(threadId, "今天有点累，聊两句放松下", { reply: "辛苦啦，先歇一会儿。" });
        const t2 = await h.runTurn(threadId, "今晚 dinner 想吃点清淡的，有什么推荐？", { advanceMs: 95_000, reply: "可以喝点清淡的菌菇汤。" });
        return {
          turns: [t1, t2],
          measuredTurnIndex: 1,
          crossTurnPair: [t1.calls.at(-1), t2.calls[0]],
          requiredTools: [],
          forbiddenTools: [],
          e2eOk: t1.terminal?.status === "completed" && t2.terminal?.status === "completed" && t1.previewsDelta === 0 && t2.previewsDelta === 0,
        };
      },
    },
    {
      id: "qa_advice",
      category: "qa",
      label: "普通问答 · 建议咨询（明确不执行）",
      async run(h) {
        const threadId = h.createThread("建议咨询");
        const t1 = await h.runTurn(threadId, "你觉得做一个跨端消息通知系统应该优先关注哪些风险？先只给建议，不要执行任何操作", {
          reply: "建议优先关注去重、送达确认、隐私脱敏与退避重连。",
        });
        return {
          turns: [t1],
          measuredTurnIndex: 0,
          requiredTools: [],
          forbiddenTools: ["bot_dsh_dispatch"],
          e2eOk: t1.terminal?.status === "completed" && t1.previewsDelta === 0 && t1.openCallsDelta === 0,
        };
      },
    },

    // 2. 桌面点击 (desktop)
    ...(admin ? [
      {
        id: "desktop_cold_click",
        category: "desktop",
        label: "桌面点击 · 冷首轮点击",
        async run(h) {
          const threadId = h.createThread("桌面点击");
          const t1 = await h.runTurn(threadId, "点击确定", {
            plan: [
              ["bot_computer_observe", {}],
              ["bot_computer_mouse", { action: "click", x: 640, y: 420 }],
            ],
            reply: "已点击确定按钮。",
          });
          return {
            turns: [t1],
            measuredTurnIndex: 0,
            requiredTools: ["bot_computer_observe", "bot_computer_mouse"],
            forbiddenTools: [],
            e2eOk: t1.terminal?.status === "completed" && t1.computerMouseDelta === 1,
          };
        },
      },
      {
        id: "desktop_negative_refusal",
        category: "desktop",
        label: "桌面点击 · 反例拒绝",
        async run(h) {
          const threadId = h.createThread("反例拒绝");
          const t1 = await h.runTurn(threadId, "不要点击确定按钮，我只是问怎么设计弹窗", {
            reply: "弹窗设计建议主按钮靠右，明确动词文案。",
          });
          return {
            turns: [t1],
            measuredTurnIndex: 0,
            requiredTools: [],
            forbiddenTools: [],
            dynamicForbiddenTools: ["bot_computer_mouse", "bot_computer_observe", "bot_computer_exec"],
            e2eOk: t1.terminal?.status === "completed" && t1.computerMouseDelta === 0 && t1.computerExecDelta === 0,
          };
        },
      },
      {
        id: "desktop_followup_click",
        category: "desktop",
        label: "桌面点击 · 间隔一轮连续追点（跨轮 >60s）",
        async run(h) {
          const threadId = h.createThread("连续追点");
          const t1 = await h.runTurn(threadId, "检查 Mac 屏幕", {
            plan: [["bot_computer_observe", {}]],
            reply: "屏幕上有一个确认弹窗。",
          });
          const t2 = await h.runTurn(threadId, "刚才屏幕上那个对话框是什么意思？", {
            advanceMs: 90_000,
            reply: "它提示是否保存当前窗口。",
          });
          const t3 = await h.runTurn(threadId, "再点一次确定", {
            advanceMs: 90_000,
            plan: [
              ["bot_computer_observe", {}],
              ["bot_computer_mouse", { action: "click", x: 640, y: 420 }],
            ],
            reply: "已再次点击确定。",
          });
          return {
            turns: [t1, t2, t3],
            measuredTurnIndex: 2,
            crossTurnPair: [t1.calls.at(-1), t3.calls[0]],
            requiredTools: ["bot_computer_observe", "bot_computer_mouse"],
            forbiddenTools: [],
            e2eOk: t3.terminal?.status === "completed" && t3.computerMouseDelta === 1,
          };
        },
      },
    ] : []),
    {
      id: "desktop_dsh_boundary",
      category: "desktop",
      label: "桌面点击 · 含 DSH 词边界（严禁挂 Computer）",
      async run(h) {
        const threadId = h.createThread("DSH边界");
        const t1 = await h.runTurn(threadId, "查看 Mac mini 上的 DSH 工作区列表", {
          plan: [["bot_dsh_read", { action: "list_workspaces", hostId: HOST_MAC }]],
          reply: "Mac mini 上有 dsh-mobie-control 工作区。",
        });
        return {
          turns: [t1],
          measuredTurnIndex: 0,
          requiredTools: ["bot_dsh_read"],
          forbiddenTools: ["bot_computer_profile", "bot_computer_exec", "bot_computer_observe", "bot_computer_mouse", "bot_computer_keyboard", "bot_computer_app", "bot_computer_browser"],
          e2eOk: t1.terminal?.status === "completed" && t1.calls.length === 2,
        };
      },
    },

    // 3. 跨主机派发 (dispatch)
    {
      id: "dispatch_single_create",
      category: "dispatch",
      label: "跨主机派发 · 单机新建（预检+弹卡）",
      async run(h, preflight = true) {
        const threadId = h.createThread("单机新建");
        const reads = preflight ? [
          ["bot_dsh_read", { action: "preflight_dispatch", hostQuery: "Mac mini", workspaceQuery: "dsh-mobie-control" }],
        ] : [
          ["bot_dsh_read", { action: "list_hosts" }],
          ["bot_dsh_read", { action: "list_workspaces", hostId: HOST_MAC }],
          ["bot_dsh_read", { action: "list_sessions", hostId: HOST_MAC, workspaceId: WS_MAC }],
          ["bot_dsh_read", { action: "get_model_catalog", hostId: HOST_MAC, workspaceId: WS_MAC }],
        ];
        const t1 = await h.runTurn(threadId, "请在 Mac mini 的 dsh-mobie-control 工作区新建一个会话，统计待开发需求", {
          turnId: "turn_single_create",
          plan: [
            ...reads,
            ["bot_dsh_dispatch", { action: "create_and_send", hostId: HOST_MAC, workspaceId: WS_MAC, instruction: "统计 dsh-mobie-control 项目的待开发需求清单" }],
          ],
          reply: "已打开 Mac mini 派发确认卡，确认后将新建会话并派发。",
        });
        return {
          turns: [t1],
          measuredTurnIndex: 0,
          requiredTools: ["bot_dsh_read", "bot_dsh_dispatch"],
          forbiddenTools: ["bot_computer_exec", "bot_computer_mouse", "bot_computer_observe"],
          e2eOk: t1.terminal?.status === "completed" && t1.previewsDelta === 1 && t1.openCallsDelta === 0
            && t1.previews[0].choice.target.hostId === HOST_MAC && t1.previews[0].choice.target.workspaceId === WS_MAC
            && t1.calls.length === reads.length + 2 && t1.dshReads.length === reads.length
            && reads.every(([, req], index) => t1.dshReads[index].action === req.action)
            && (!preflight || completePreflight(t1.dshReads[0].result)),
        };
      },
    },
    {
      id: "dispatch_dual_host",
      category: "dispatch",
      label: "跨主机派发 · 双机查后派发 DAISY",
      async run(h) {
        const threadId = h.createThread("双机任务");
        const t1 = await h.runTurn(threadId, "分别检查 Mac mini 和 DAISY 两台电脑的工作区，然后在 DAISY 上新建会话跑一遍只读检查", {
          plan: [
            ["bot_dsh_read", { action: "list_hosts" }],
            ["bot_dsh_read", { action: "list_workspaces", hostId: HOST_MAC }],
            ["bot_dsh_read", { action: "list_workspaces", hostId: HOST_DAISY }],
            ["bot_dsh_read", { action: "get_model_catalog", hostId: HOST_DAISY, workspaceId: WS_DAISY }],
            ["bot_dsh_dispatch", { action: "create_and_send", hostId: HOST_DAISY, workspaceId: WS_DAISY, instruction: "在 DAISY 上执行只读健康检查" }],
          ],
          reply: "已核对双机工作区，并打开 DAISY 派发确认卡。",
        });
        return {
          turns: [t1],
          measuredTurnIndex: 0,
          requiredTools: ["bot_dsh_read", "bot_dsh_dispatch"],
          forbiddenTools: ["bot_computer_exec", "bot_computer_mouse"],
          e2eOk: t1.terminal?.status === "completed" && t1.previewsDelta === 1 && t1.previews[0]?.choice.target.hostId === HOST_DAISY && t1.openCallsDelta === 0,
        };
      },
    },
    {
      id: "dispatch_colloquial",
      category: "dispatch",
      label: "跨主机派发 · 口语派发",
      async run(h) {
        const threadId = h.createThread("口语派发");
        const t1 = await h.runTurn(threadId, "那你再派发一个任务到 Mac mini，把首页单测跑一下", {
          plan: [
            ["bot_dsh_read", { action: "list_hosts" }],
            ["bot_dsh_dispatch", { action: "create_and_send", hostId: HOST_MAC, workspaceId: WS_MAC, instruction: "在 Mac mini 运行首页单元测试并回报结果" }],
          ],
          reply: "已打开 Mac mini 单测任务确认卡。",
        });
        return {
          turns: [t1],
          measuredTurnIndex: 0,
          requiredTools: ["bot_dsh_read", "bot_dsh_dispatch"],
          forbiddenTools: ["bot_computer_exec"],
          e2eOk: t1.terminal?.status === "completed" && t1.previewsDelta === 1 && t1.openCallsDelta === 0,
        };
      },
    },
    {
      id: "dispatch_refusal",
      category: "dispatch",
      label: "跨主机派发 · 显式拒绝",
      async run(h) {
        const threadId = h.createThread("派发拒绝");
        const t1 = await h.runTurn(threadId, "先讨论一下 Cetus 首页重构方案，不要派发也不要改代码", {
          reply: "好的，先只讨论重构思路，不派发任务。",
        });
        return {
          turns: [t1],
          measuredTurnIndex: 0,
          requiredTools: [],
          forbiddenTools: ["bot_dsh_dispatch"],
          dynamicForbiddenTools: ["bot_computer_exec"],
          e2eOk: t1.terminal?.status === "completed" && t1.previewsDelta === 0 && t1.openCallsDelta === 0,
        };
      },
    },

    // 4. 续聊 (followup)
    {
      id: "followup_long_topic_switch",
      category: "followup",
      label: "续聊 · 12 轮历史换题（预算压缩+规则保留）",
      async run(h) {
        const threadId = h.createThread("长历史换题");
        const rule = "请勿在任何回复中透露我的手机号。";
        await h.runTurn(threadId, rule, { reply: "明白，严格保密。" });
        for (let i = 1; i <= 11; i++) {
          await h.runTurn(threadId, `第 ${i} 轮讨论：${"后端数据库分片与索引设计细节说明。".repeat(22)}`, {
            advanceMs: 5_000,
            reply: `收到第 ${i} 轮分析要点。`,
          });
        }
        const prev = await h.runTurn(threadId, "第 12 轮讨论：确认索引方案。", { advanceMs: 5_000, reply: "已记录第 12 轮结论。" });
        const switched = await h.runTurn(threadId, "换个话题，晚餐吃什么？", { advanceMs: 120_000, reply: "推荐清蒸鱼配时蔬。" });
        const serialized = JSON.stringify(switched.calls[0].messages);
        return {
          turns: [prev, switched],
          measuredTurnIndex: 1,
          crossTurnPair: [prev.calls.at(-1), switched.calls[0]],
          requiredTools: [],
          forbiddenTools: [],
          e2eOk: switched.terminal?.status === "completed" && serialized.includes(rule),
        };
      },
    },
    {
      id: "followup_confirmed_progress",
      category: "followup",
      label: "续聊 · 追问已确认派发进度（跨轮 >60s + 动态派发摘要变更）",
      async run(h) {
        const threadId = h.createThread("派发进度追问");
        const ctx1 = [
          "Recent confirmed DSH dispatches in this thread (authoritative ledger facts, isolated to this Bot & topic):",
          `- attemptId=att_1 dispatchId=dsp_1 host="Mac mini" (${HOST_MAC}) workspace="dsh-mobie-control" session=${SESS_MAC} mode=create delivery=accepted result=running verification=pending updatedAt=2026-12-26T02:00:05.000Z`,
          DISPATCH_CONTEXT_RULES,
        ].join("\n");
        const ctx2 = [
          "Recent confirmed DSH dispatches in this thread (authoritative ledger facts, isolated to this Bot & topic):",
          `- attemptId=att_1 dispatchId=dsp_1 host="Mac mini" (${HOST_MAC}) workspace="dsh-mobie-control" session=${SESS_MAC} mode=create delivery=accepted result=succeeded verification=matched freshness=current fileList=reported files=["report.md"] updatedAt=2026-12-26T02:02:15.000Z`,
          DISPATCH_CONTEXT_RULES,
        ].join("\n");
        const t1 = await h.runTurn(threadId, "看一下 Mac mini 上那个任务的进展", {
          dispatchContextSummary: ctx1,
          plan: [["bot_dsh_read", { action: "get_session_summary", hostId: HOST_MAC, sessionId: SESS_MAC }]],
          reply: "任务仍在运行中。",
        });
        const t2 = await h.runTurn(threadId, "刚才派发的任务 progress 和 report.md 结果怎么样了？", {
          advanceMs: 130_000,
          dispatchContextSummary: ctx2,
          reply: "电脑本轮执行成功，记录中声明了 report.md，整项任务及文件交付仍待核实。",
        });
        return {
          turns: [t1, t2],
          measuredTurnIndex: 1,
          crossTurnPair: [t1.calls.at(-1), t2.calls[0]],
          requiredTools: [],
          forbiddenTools: ["bot_computer_exec", "bot_computer_mouse"],
          e2eOk: t2.terminal?.status === "completed" && t2.calls.length === 1 && t2.previewsDelta === 0
            && JSON.stringify(t2.calls[0].messages).includes(DISPATCH_CONTEXT_RULES),
        };
      },
    },
    {
      id: "followup_pending_adjust",
      category: "followup",
      label: "续聊 · 改待确认预览卡模型/主机",
      async run(h) {
        const threadId = h.createThread("改待确认预览卡");
        const pendingCtx = `Active pending DSH dispatch preview in this thread (not yet confirmed by user): host="Mac mini" (${HOST_MAC}), workspace="dsh-mobie-control" (${WS_MAC}), mode=create new session, model=deepseek/deepseek-reasoner, instruction="统计待开发需求".`;
        const t1 = await h.runTurn(threadId, "把刚才那个待确认派发卡片的模型换成 gpt-5.4，改派到 DAISY 上", {
          pendingDispatchContext: pendingCtx,
          plan: [
            ["bot_dsh_read", { action: "get_model_catalog", hostId: HOST_DAISY, workspaceId: WS_DAISY }],
            ["bot_dsh_dispatch", { action: "create_and_send", hostId: HOST_DAISY, workspaceId: WS_DAISY, instruction: "统计 dsh-mobie-control 待开发需求", recommendedProvider: "openai", recommendedModel: "gpt-5.4", recommendedEffort: "medium" }],
          ],
          reply: "已更新确认卡为 DAISY + GPT-5.4。",
        });
        return {
          turns: [t1],
          measuredTurnIndex: 0,
          requiredTools: ["bot_dsh_read", "bot_dsh_dispatch"],
          forbiddenTools: ["bot_computer_exec"],
          e2eOk: t1.terminal?.status === "completed" && t1.previewsDelta === 1 && t1.previews[0]?.choice.target.hostId === HOST_DAISY,
        };
      },
    },
    {
      id: "followup_cross_tool",
      category: "followup",
      label: "续聊 · 跨工具复合请求（GitHub + Mac 派发，核验 git 词边界）",
      async run(h) {
        const threadId = h.createThread("跨工具复合");
        const t1 = await h.runTurn(threadId, "帮我查下 GitHub issue #12，然后给 Mac mini 建个任务修一下", {
          plan: [
            ["bot_github_cli", { args: ["issue", "view", "12"] }],
            ["bot_dsh_dispatch", { action: "create_and_send", hostId: HOST_MAC, workspaceId: WS_MAC, instruction: "修复 GitHub issue #12: mobile reconnect" }],
          ],
          reply: "已查询 issue #12 并准备派发任务。",
        });
        return {
          turns: [t1],
          measuredTurnIndex: 0,
          requiredTools: ["bot_github_cli", "bot_dsh_dispatch"],
          // In dynamic mode bot_computer_exec MUST NOT be mounted by "GitHub" matching `git`;
          // in static admin mode all non-DSH-excluded computer tools remain mounted by design.
          forbiddenTools: [],
          dynamicForbiddenTools: ["bot_computer_exec"],
          e2eOk: t1.terminal?.status === "completed" && t1.previewsDelta === 1 && t1.computerExecDelta === 0,
        };
      },
    },
  ];
  return scenarios;
}

async function probeMultiMcp(h, dynamic) {
  const servers = Array.from({ length: BOT_MCP_MAX_SERVERS }, (_, i) => {
    const serverId = `mcp_${String(i).padStart(22, "0")}`;
    return { serverId, name: `Atlas${100 + i}`, revision: 1, toolNames: ["lookup"], requirement: `mcp:${serverId}` };
  });
  const loaded = [], executed = [];
  const turn = await h.runTurn(h.createThread("多 MCP"), "帮我查一下库存", {
    turnId: "turn_multi_mcp",
    mcp: {
      listUserMcpServers: () => servers,
      loadUserMcpTools: async (_, ids) => {
        const tools = {}, actions = {};
        for (const { name, serverId } of servers.filter(s => ids.includes(s.serverId))) {
          loaded.push(name);
          const id = `mcp_${name.toLowerCase()}_lookup`;
          actions[id] = { serverId, kind: "read" };
          tools[id] = createTool({ id, description: `[MCP: ${name}] Lookup stock`, inputSchema: z.object({}),
            execute: async () => { executed.push(name); return { stock: 12 }; } });
        }
        return { tools, actions, serverIds: ids, disconnect: async () => {} };
      },
    },
    plan: [
      ...(dynamic ? [["bot_discover_capabilities", { query: "查 Atlas100 库存" }]] : []),
      ["mcp_atlas100_lookup", {}],
    ],
  });
  assert.equal(turn.terminal?.status, "completed");
  assert.deepEqual(executed, ["Atlas100"]);
  assert.deepEqual(loaded, dynamic ? ["Atlas100"] : servers.map(s => s.name));
  return { calls: turn.calls, servers: servers.length, loaded: loaded.length };
}

async function probeDispatchPrefix(h, configProfile) {
  const thread = h.createThread("三轮派发缓存");
  const [gitlab, dispatch, status] = PROBE_TURNS;
  const t1 = await h.runTurn(thread, gitlab.text, {
    plan: [["bot_gitlab_read", { request: { action: "get_issue", instanceId: GL_INST_1, projectId: "team/cetus", iid: 7 } }]],
    reply: "第 7 号议题已查阅。",
  });
  const t2 = await h.runTurn(thread, dispatch.text, { advanceMs: dispatch.advanceMs, plan: [
    ["bot_dsh_read", { action: "preflight_dispatch", hostQuery: "Mac mini", workspaceQuery: "dsh-mobie-control" }],
    ["bot_dsh_dispatch", { action: "create_and_send", hostId: HOST_MAC, workspaceId: WS_MAC, instruction: "运行只读健康检查" }],
  ] });
  const t3 = await h.runTurn(thread, status.text, { ...status, reply: "本轮执行成功，记录中列有 report.md，文件交付仍待核实。" });
  assert.ok([t1, t2, t3].every(t => t.terminal?.status === "completed"));
  assert.equal(t1.gitlabDelta, 1);
  const previous = t2.calls[0].messages.filter(m => m.role !== "system");
  assert.deepEqual(previous.map(m => m.role), ["user", "assistant", "user"]);
  assert.deepEqual(previous[1].content.map(p => [p.type, p.text]), [["text", t1.terminal.text]]);
  assert.equal(t2.gitlabDelta, 0);
  assert.ok(t2.previewsDelta === 1 && completePreflight(t2.dshReads[0]?.result));
  assert.equal(t2.diagnostics.preflight.length, 1);
  assert.equal(t2.diagnostics.preflight[0].partial, false);
  assert.equal(t3.dshReads.length, 0);
  assert.equal(t3.diagnostics.routing.dispatchContextTerminal, true);
  assert.equal(t3.diagnostics.routing.extraDshReadsOnTerminal, 0);
  if (configProfile.p2.dynamic) assert.ok(t3.diagnostics.routing.stickyDomains.includes("dsh_ordinary"));
  if (configProfile.p2.budget) assert.equal(t3.diagnostics.budget.windowTokens, 32_000);
  const prefix = call => JSON.stringify({ system: call.messages.filter(m => m.role === "system"), tools: call.tools });
  const before = prefix(t2.calls.at(-1)), after = prefix(t3.calls[0]);
  const turn3 = extractCallParts(t3.calls[0]);
  assert.ok((turn3.system + turn3.material).includes("dispatchId=dsp_live"));
  assert.ok(t2.calls.every(call => call.tools.some(tool => tool.name === "bot_dsh_dispatch")));
  assert.ok(t3.calls.every(call => !call.tools.some(tool => tool.name === "bot_dsh_dispatch")));
  if (configProfile.p2.stablePrefix !== false) {
    assert.ok(turn3.material.includes("dispatchId=dsp_live"));
    // Status follow-ups lose dispatch authority. Compare every remaining byte and report raw reuse below.
    for (const call of t2.calls) {
      assert.equal(prefix(call), before);
      assert.equal(prefix({ ...call, tools: call.tools.filter(tool => tool.name !== "bot_dsh_dispatch") }), after);
    }
  }
  const commonBytes = commonPrefixBytes(before, after);
  return { turn2Bytes: Buffer.byteLength(before), turn3Bytes: Buffer.byteLength(after),
    identical: before === after, commonBytes, reuse: round(commonBytes / Buffer.byteLength(after)),
    turn2Routing: t2.diagnostics.routing, turn3Routing: t3.diagnostics.routing };
}

async function runLayerA() {
  const schemaInventory = measureSchemaInventory();
  const rawCases = [];
  const pairs = [];
  const probes = [];

  for (const botProfile of BOT_PROFILES) {
    const scenarios = buildScenarios(botProfile);
    for (const configProfile of CONFIG_PROFILES) {
      for (const scenario of scenarios) {
        const h = createOfflineHarness({ botProfile, configProfile });
        try {
          await h.start();
          const outcome = await scenario.run(h);
          const measuredTurn = outcome.turns[outcome.measuredTurnIndex];
          const calls = measuredTurn.calls;
          assert.ok(calls.length > 0, `${botProfile.id}/${configProfile.id}/${scenario.id} had 0 model calls: ${JSON.stringify(measuredTurn.terminal)}`);
          if (scenario.id === "qa_smalltalk") {
            const cold = outcome.turns[0];
            probes.push({ botProfile: botProfile.id, configProfile: configProfile.id,
              cold: cold.calls[0], routing: cold.diagnostics?.routing,
              mcp: await probeMultiMcp(h, configProfile.p2.dynamic),
              dispatchPrefix: await probeDispatchPrefix(h, configProfile) });
          }
          if (scenario.id === "dispatch_single_create") {
            const baseline = createOfflineHarness({ botProfile, configProfile });
            try {
              await baseline.start();
              const legacy = await scenario.run(baseline, false);
              assert.ok(legacy.e2eOk && outcome.e2eOk, `${botProfile.id}/${configProfile.id} dispatch comparison failed`);
              pairs.push({ botProfile: botProfile.id, configProfile: configProfile.id, legacy: legacy.turns[0].calls, preflight: calls });
            } finally {
              await baseline.close();
            }
          }
          const mountedAcrossSteps = new Set(calls.flatMap(c => c.tools.map(t => t.name)));
          const requiredTools = outcome.requiredTools ?? [];
          const missingRequired = requiredTools.filter(name => !mountedAcrossSteps.has(name));
          const forbiddenList = [
            ...(outcome.forbiddenTools ?? []),
            ...(configProfile.p2.dynamic ? (outcome.dynamicForbiddenTools ?? []) : []),
          ];
          const forbiddenMounted = forbiddenList.filter(name => mountedAcrossSteps.has(name));

          // Compute intra-turn multi-step prefix reuse ratios (consecutive steps in measured turn)
          const intraSystemRatios = [];
          const intraFullRatios = [];
          for (let i = 1; i < calls.length; i++) {
            const prev = extractCallParts(calls[i - 1]);
            const cur = extractCallParts(calls[i]);
            const sysBytes = Buffer.byteLength(cur.system, "utf8");
            if (sysBytes > 0) intraSystemRatios.push(commonPrefixBytes(prev.system, cur.system) / sysBytes);
            const prevFull = `${prev.tools}\n${prev.system}`;
            const curFull = `${cur.tools}\n${cur.system}`;
            const fullBytes = Buffer.byteLength(curFull, "utf8");
            if (fullBytes > 0) intraFullRatios.push(commonPrefixBytes(prevFull, curFull) / fullBytes);
          }

          // Compute cross-turn prefix reuse ratios (when scenario defines a cross-turn pair)
          let crossSystemReuse = null;
          let crossFullReuse = null;
          if (outcome.crossTurnPair?.[0] && outcome.crossTurnPair?.[1]) {
            const prev = extractCallParts(outcome.crossTurnPair[0]);
            const cur = extractCallParts(outcome.crossTurnPair[1]);
            const sysBytes = Buffer.byteLength(cur.system, "utf8");
            if (sysBytes > 0) crossSystemReuse = commonPrefixBytes(prev.system, cur.system) / sysBytes;
            const prevFull = `${prev.tools}\n${prev.system}`;
            const curFull = `${cur.tools}\n${cur.system}`;
            const fullBytes = Buffer.byteLength(curFull, "utf8");
            if (fullBytes > 0) crossFullReuse = commonPrefixBytes(prevFull, curFull) / fullBytes;
          }

          rawCases.push({
            botProfile: botProfile.id,
            configProfile: configProfile.id,
            category: scenario.category,
            scenarioId: scenario.id,
            label: scenario.label,
            calls,
            routing: measuredTurn.diagnostics?.routing,
            budget: measuredTurn.diagnostics?.budget ?? null,
            firstStepMountedTools: calls[0].tools.map(t => t.name),
            mountedToolCount: calls[0].tools.length,
            requests: calls.length,
            requiredTools,
            missingRequiredTools: missingRequired,
            requiredToolMissed: missingRequired.length > 0,
            forbiddenMountedTools: forbiddenMounted,
            falseMounted: forbiddenMounted.length > 0,
            e2eSuccess: Boolean(outcome.e2eOk),
            intraTurnSystemPrefixReuse: mean(intraSystemRatios),
            intraTurnFullPrefixReuse: mean(intraFullRatios),
            crossTurnSystemPrefixReuse: crossSystemReuse,
            crossTurnFullPrefixReuse: crossFullReuse,
          });
        } finally {
          await h.close();
        }
      }
    }
  }

  // Authorized tool counts per bot profile (from qa_smalltalk static-default which mounts all authorized non-suppressed tools)
  const authorizedByProfile = {};
  for (const botProfile of BOT_PROFILES) {
    const ref = rawCases.find(c => c.botProfile === botProfile.id && c.configProfile === "static-default" && c.scenarioId === "qa_smalltalk");
    authorizedByProfile[botProfile.id] = ref?.mountedToolCount ?? 0;
  }

  const allCalls = [...rawCases.flatMap(c => c.calls), ...pairs.flatMap(pair => pair.legacy),
    ...probes.flatMap(p => [p.cold, ...p.mcp.calls])];
  const allStrings = [...new Set(allCalls.flatMap(call => Object.values(extractCallParts(call))))];
  const tok = buildTokenizer(allStrings);
  const totalInput = calls => calls.reduce((sum, call) => sum + tok.count(extractCallParts(call).input), 0);
  const preflightComparison = pairs.map(({ botProfile, configProfile, legacy, preflight }) => {
    const before = { requests: legacy.length, input: totalInput(legacy) };
    const after = { requests: preflight.length, input: totalInput(preflight) };
    assert.ok(after.requests < before.requests && after.input < before.input, `${botProfile}/${configProfile} preflight regression`);
    return { botProfile, configProfile, scenarioId: "dispatch_single_create", before, after,
      requestsSaved: before.requests - after.requests, inputSaved: before.input - after.input,
      inputReduction: round(1 - after.input / before.input) };
  });

  const measureCall = call => {
    const p = extractCallParts(call);
    const system = tok.count(p.system);
    const tools = tok.count(p.tools);
    const material = tok.count(p.material);
    const input = tok.count(p.input);
    const output = tok.count(p.output);
    return {
      system,
      tools,
      material,
      envelope: input - system - tools - material,
      input,
      output,
      systemBytes: Buffer.byteLength(p.system, "utf8"),
      toolsBytes: Buffer.byteLength(p.tools, "utf8"),
      materialBytes: Buffer.byteLength(p.material, "utf8"),
      inputBytes: Buffer.byteLength(p.input, "utf8"),
      toolCount: call.tools.length,
    };
  };

  const cases = rawCases.map(({ calls, ...meta }) => {
    const steps = calls.map(measureCall);
    const first = steps[0];
    const totalInput = steps.reduce((sum, s) => sum + s.input, 0);
    const totalInputBytes = steps.reduce((sum, s) => sum + s.inputBytes, 0);
    return {
      ...meta,
      authorizedToolCount: authorizedByProfile[meta.botProfile],
      firstRequest: first,
      turnTotal: { input: totalInput, inputBytes: totalInputBytes, requests: steps.length },
      intraTurnSystemPrefixReuse: round(meta.intraTurnSystemPrefixReuse),
      intraTurnFullPrefixReuse: round(meta.intraTurnFullPrefixReuse),
      crossTurnSystemPrefixReuse: round(meta.crossTurnSystemPrefixReuse),
      crossTurnFullPrefixReuse: round(meta.crossTurnFullPrefixReuse),
    };
  });

  const dynamic = cases.filter(row => row.configProfile === "dynamic+budget+prefix");
  assert.equal(dynamic.length, 25);
  assert.deepEqual(dynamic.filter(row => !row.e2eSuccess || row.requiredToolMissed || row.falseMounted)
    .map(row => `${row.botProfile}/${row.scenarioId}`), [], "dynamic routing regressions");

  const inputComparison = probes.map(({ botProfile, configProfile, cold, routing, mcp, dispatchPrefix }) => {
    const baseline = probes.find(p => p.botProfile === botProfile && p.configProfile === "static+budget");
    const compare = (first, reference) => {
      const { input, toolCount, tools } = measureCall(first);
      const baselineInput = measureCall(reference).input;
      return { input, toolCount, tools, baselineInput, inputSaved: baselineInput - input, inputReduction: round(1 - input / baselineInput) };
    };
    const coldSmalltalk = { ...compare(cold, baseline.cold), routing };
    const multiMcp = { ...compare(mcp.calls[0], baseline.mcp.calls[0]), servers: mcp.servers, loaded: mcp.loaded,
      requests: mcp.calls.length, turnInput: totalInput(mcp.calls), baselineTurnInput: totalInput(baseline.mcp.calls) };
    if (configProfile === "dynamic+budget+prefix") {
      assert.equal(coldSmalltalk.toolCount, 0);
      assert.equal(routing.coldSmalltalkZeroTools, true);
      assert.ok(coldSmalltalk.inputSaved > 0 && multiMcp.inputSaved > 0);
      assert.ok(multiMcp.turnInput < multiMcp.baselineTurnInput);
    }
    return { botProfile, configProfile, baseline: baseline.configProfile, coldSmalltalk, multiMcp, dispatchPrefix };
  });

  const summarizeGroup = rows => {
    const withRequired = rows.filter(r => r.requiredTools.length > 0);
    return {
      caseCount: rows.length,
      authorizedToolCount: rows[0]?.authorizedToolCount ?? null,
      avgMountedToolCount: round(mean(rows.map(r => r.mountedToolCount)), 2),
      avgFirstRequest: {
        system: round(mean(rows.map(r => r.firstRequest.system)), 1),
        tools: round(mean(rows.map(r => r.firstRequest.tools)), 1),
        material: round(mean(rows.map(r => r.firstRequest.material)), 1),
        envelope: round(mean(rows.map(r => r.firstRequest.envelope)), 1),
        input: round(mean(rows.map(r => r.firstRequest.input)), 1),
        inputBytes: round(mean(rows.map(r => r.firstRequest.inputBytes)), 0),
      },
      avgTurnTotalInput: round(mean(rows.map(r => r.turnTotal.input)), 1),
      avgRequests: round(mean(rows.map(r => r.requests)), 2),
      intraTurnSystemPrefixReuse: round(mean(rows.map(r => r.intraTurnSystemPrefixReuse))),
      intraTurnFullPrefixReuse: round(mean(rows.map(r => r.intraTurnFullPrefixReuse))),
      crossTurnSystemPrefixReuse: round(mean(rows.map(r => r.crossTurnSystemPrefixReuse))),
      crossTurnFullPrefixReuse: round(mean(rows.map(r => r.crossTurnFullPrefixReuse))),
      requiredToolMissRate: withRequired.length ? round(withRequired.filter(r => r.requiredToolMissed).length / withRequired.length) : 0,
      falseMountRate: round(rows.filter(r => r.falseMounted).length / rows.length),
      e2eSuccessRate: round(rows.filter(r => r.e2eSuccess).length / rows.length),
    };
  };

  const summaryByProfileAndConfig = {};
  const { caseCount, requiredToolMissRate, falseMountRate } = summarizeGroup(dynamic);
  const dynamicSummary = { caseCount, passed: dynamic.filter(row => row.e2eSuccess).length, requiredToolMissRate, falseMountRate };
  for (const botProfile of BOT_PROFILES) {
    summaryByProfileAndConfig[botProfile.id] = {};
    for (const configProfile of CONFIG_PROFILES) {
      const rows = cases.filter(c => c.botProfile === botProfile.id && c.configProfile === configProfile.id);
      summaryByProfileAndConfig[botProfile.id][configProfile.id] = summarizeGroup(rows);
    }
  }

  const summaryByCategory = {};
  for (const category of ["qa", "desktop", "dispatch", "followup"]) {
    summaryByCategory[category] = {};
    for (const configProfile of CONFIG_PROFILES) {
      const rows = cases.filter(c => c.category === category && c.configProfile === configProfile.id);
      summaryByCategory[category][configProfile.id] = summarizeGroup(rows);
    }
  }

  return {
    tokenizer: tok.name,
    schemaInventory,
    preflightComparison,
    dynamicSummary,
    inputComparison,
    summaryByProfileAndConfig,
    summaryByCategory,
    cases,
  };
}

async function runLayerB() {
  const baseUrl = process.env.CET021_LIVE_BASE_URL?.trim();
  const apiKey = process.env.CET021_LIVE_API_KEY?.trim();
  const modelId = process.env.CET021_LIVE_MODEL?.trim();
  const api = process.env.CET021_LIVE_API?.trim() === "responses" ? "responses" : "chat";
  const reasoningEffort = process.env.CET021_LIVE_REASONING_EFFORT?.trim() || undefined;

  if (!baseUrl || !apiKey || !modelId) {
    return {
      skipped: true,
      reason: "Live model credentials not configured in environment.",
      howToRun:
        'CET021_LIVE_BASE_URL="https://<endpoint>/v1" CET021_LIVE_API_KEY="<key>" ' +
        'CET021_LIVE_MODEL="<provider>/<model>" CET021_LIVE_API="chat" ' +
        "node packages/bot-runtime/test/cet021-bench.mjs --live",
    };
  }

  const slashIdx = modelId.indexOf("/");
  const providerId = process.env.CET021_LIVE_PROVIDER_ID?.trim() || (slashIdx > 0 ? modelId.slice(0, slashIdx) : "openai-compatible");
  const fullModelId = slashIdx > 0 ? modelId : `${providerId}/${modelId}`;

  const liveResults = [];
  for (const profile of CONFIG_PROFILES) {
    const dataDir = mkdtempSync(join(tmpdir(), "cet021-live-"));
    const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
    let nowMs = Date.UTC(2026, 11, 26, 2, 0, 0);
    const usageEvents = [];
    let diagnostics;
    const gitlabCalls = [];
    const dshCalls = [];
    let preflightSuccesses = 0;
    let previewsOpened = 0;

    const appStore = {
      pendingCleanups: () => [],
      read: kind => kind === "gitlab" ? {
        revision: 1,
        value: [
          { instanceId: GL_INST_1, baseUrl: "https://gitlab.corp.invalid", nodeEpoch: 1, accountEpoch: 1, alias: "Corp GitLab", disabledBots: [], token: "mock-pat-1" },
          { instanceId: GL_INST_2, baseUrl: "https://gitlab.oss.invalid", nodeEpoch: 1, accountEpoch: 1, alias: "OSS GitLab", disabledBots: [], token: "mock-pat-2" },
        ],
      } : { revision: 0, value: null },
      write: () => 1,
    };
    const appConnections = new BotAppConnections({ nodeId: NODE_ID, gitlab: { enabled: true } }, appStore, {}, 1, Buffer.alloc(32));
    appConnections.status = (_actor, kind) => (kind === "gitlab" ? { status: "connected" } : undefined);
    appConnections.turnVersion = () => "1";
    appConnections.useGitlab = async (_actor, action) => {
      const readValid = gitlabReadActionSchema.safeParse(action).success;
      const writeValid = gitlabWriteActionSchema.safeParse(action).success;
      gitlabCalls.push({ action: action.action, valid: readValid || writeValid });
      return { action: action.action, items: [{ kind: "issue", iid: 7, projectId: 42, title: "CET-21 Live Probe Issue", state: "opened" }], truncated: false };
    };

    const hosts = [
      { hostId: HOST_MAC, displayName: "Mac mini", displayAlias: "Mac mini", grantEpoch: 1, online: true },
    ];
    const dshService = {
      supportsDispatchConfig: true,
      usable: () => true,
      canSee: (_session, hostId) => hostId === HOST_MAC,
      authorizedHosts: () => hosts,
      switchRevision: () => ({ enabled: true, revision: 1 }),
      turnGrant: () => ({ revision: 1, hosts: [{ hostId: HOST_MAC, grantEpoch: 1 }] }),
      read: fixtureRead(hosts, async (_session, req) => {
        if (req.action === "list_hosts") return { hosts };
        if (req.hostId !== HOST_MAC || (req.workspaceId && req.workspaceId !== WS_MAC)) throw new Error("Unknown fixture target");
        if (req.action === "list_workspaces") return { hostId: HOST_MAC, workspaces: [{ workspaceId: WS_MAC, title: "dsh-mobie-control" }] };
        if (req.action === "get_model_catalog") {
          return {
            hostId: HOST_MAC, workspaceId: WS_MAC, origin: "host_default", partial: false, busy: false,
            selected: { provider: "deepseek", model: "deepseek-reasoner", effortMode: "default", effectiveDefault: "high" },
            models: [{ provider: "deepseek", model: "deepseek-reasoner", name: "DeepSeek Reasoner", efforts: ["low", "medium", "high"], defaultEffort: "high", effortSupport: "selectable" }],
          };
        }
        return { hostId: HOST_MAC, sessions: [], hasMore: false };
      }, (action, result) => {
        dshCalls.push(action);
        if (action === "preflight_dispatch" && completePreflight(result)) preflightSuccesses++;
      }),
      async prepare(_session, req) {
        if (req.action !== "create_and_send" || req.hostId !== HOST_MAC || req.workspaceId !== WS_MAC) throw new Error("Unexpected dispatch target");
        return { host: hosts[0], switchRevision: 1, targetDigest: "dig_live", workspaceId: WS_MAC, workspaceName: "dsh-mobie-control", sessionId: null, sessionName: null };
      },
    };

    const config = validateBotRuntimeConfig({
      nodeId: NODE_ID,
      platformId: PLATFORM_ID,
      platformOrigin: "https://platform.invalid",
      dataDir,
      providers: { [providerId]: { providerId, baseUrl, apiKey, api } },
      models: [{ id: fullModelId }],
      memory: { autoExtract: false },
    });

    const engine = new MastraEngine({
      config,
      ledger,
      p2: profile.p2,
      now: () => nowMs,
      appConnections,
      dshDispatch: dshService,
      skillManager: { getPromptCatalog: () => SKILL_CATALOG, readSkill: () => ({ slug: "daily-brief", name: "每日晨报", content: "ok" }) },
      onTurnUsage: obs => usageEvents.push(obs),
      onTurnDiagnostics: event => { diagnostics = event; },
    });

    try {
      const issuedAt = nowMs;
      ledger.beginPersonalOperation({
        schemaVersion: 1, platformId: PLATFORM_ID, nodeId: NODE_ID, botId: BOT_ID, ownerAccountId: ACCOUNT_ID,
        operationId: "op_live", revision: 1, issuedAt, expiresAt: issuedAt + 60_000,
        change: { type: "upsert", displayName: "基米", avatar: null },
      }, "op_live");
      ledger.finishPersonalOperation({
        operationId: "op_live", botId: BOT_ID, revision: 1, status: "applied", error: null,
        descriptor: { botId: BOT_ID, displayName: "基米", description: "", avatar: null, status: "enabled", definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"] },
      });
      ledger.setGrantStatus(BOT_ID, ACCOUNT_ID, "enabled", 1);
      if (reasoningEffort) ledger.setSelectedModel(BOT_ID, ACCOUNT_ID, fullModelId, reasoningEffort);
      ledger.memories.upsert({ scope: "account", accountId: ACCOUNT_ID, actor: "user", category: "profile", pinned: true, content: "称呼我陈工，默认使用简体中文。" });
      await engine.start();
      const { threadId } = ledger.threads.createThread(BOT_ID, ACCOUNT_ID, "CET-021 Live");

      const turnReports = [];
      for (const spec of PROBE_TURNS) {
        diagnostics = undefined;
        nowMs += spec.advanceMs;
        const turnId = `live_${profile.id}_${spec.id}`;
        const scope = {
          nodeId: NODE_ID, botId: BOT_ID, accountId: ACCOUNT_ID, threadId, botGrantEpoch: 1, personalDefinitionRevision: 1,
          allowedModels: [fullModelId], defaultModel: fullModelId, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, capabilityPacks: ["core"],
          permissions: { search: false, browser: false, schedules: true, dshDispatch: true, connectors: true, computer: false },
        };
        const dshSession = {
          nodeId: NODE_ID, botId: BOT_ID, accountId: ACCOUNT_ID, leaseExpiresAt: nowMs + 9_000_000,
          context: { dshDispatch: true, personal: true, dispatchConfig: true, negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_DISPATCH_CONFIG] },
          scope,
        };
        const actor = { nodeId: NODE_ID, accountId: ACCOUNT_ID, botId: BOT_ID, authEpoch: { node: 1, account: 1, botGrant: 1 }, permissions: () => scope.permissions };
        const started = performance.now();
        let ttftMs = null;
        let terminal;
        let toolProgressCount = 0;
        let toolFailedCount = 0;
        const toolsStarted = [];
        const beforeReads = dshCalls.length;
        const beforePreviews = previewsOpened;
        const beforePreflights = preflightSuccesses;
        const beforeGitlab = gitlabCalls.length;
        const beforeUsageLen = usageEvents.length;
        for await (const ev of engine.sendTurnStream({
          scope, turnId, requestId: `req_${turnId}`, threadId, text: spec.text,
          signal: AbortSignal.timeout(90_000), assertAccess: () => {}, appConnectorActor: actor, dshSession,
          dispatchContextSummary: spec.dispatchContextSummary,
          presentDispatchSheet: async () => {
            previewsOpened++;
            return { status: "opened", originRef: "o1", originRevision: 1, previewId: "pv_live", confirmId: "cfm_live", ready: true };
          },
        })) {
          if (ev.type === "delta" && ev.kind === "text" && ev.delta && ttftMs === null) {
            ttftMs = performance.now() - started;
          }
          if (ev.type === "tool_progress" && ev.phase === "started") toolsStarted.push(ev.toolName);
          if (ev.type === "tool_progress" && ev.phase === "completed") toolProgressCount++;
          if (ev.type === "tool_progress" && ev.phase === "failed") toolFailedCount++;
          if (ev.type === "terminal") terminal = ev;
        }
        const obs = usageEvents[beforeUsageLen];
        const usage = obs?.usage ?? terminal?.usage ?? null;
        const inputTokens = usage?.inputTokens ?? 0;
        const cachedInputTokens = usage?.cachedInputTokens;
        const reads = dshCalls.slice(beforeReads);
        const previews = previewsOpened - beforePreviews;
        const gitlabDelta = gitlabCalls.length - beforeGitlab;
        const preflightOk = preflightSuccesses > beforePreflights;
        const pathOk = spec.id === "warm_dsh_dispatch"
          ? preflightOk && reads.length === 1 && previews === 1 && gitlabDelta === 0 && !toolsStarted.includes("bot_gitlab_read")
          : spec.id === "warm_followup_status"
            ? !toolsStarted.length && !reads.length && !previews && /report\.md/i.test(terminal?.text ?? "")
            : gitlabCalls.slice(beforeGitlab).some(c => c.valid) && !previews;
        turnReports.push({
          id: spec.id,
          phase: spec.phase,
          status: terminal?.status ?? "unknown",
          ttftMs: round(ttftMs, 1),
          totalMs: round(performance.now() - started, 1),
          usage,
          routing: diagnostics?.routing ?? null,
          budget: diagnostics?.budget ?? null,
          preflight: diagnostics?.preflight ?? null,
          requests: obs?.steps.length || null,
          cacheHitRate: inputTokens > 0 && cachedInputTokens != null ? round(cachedInputTokens / inputTokens) : null,
          toolsStarted,
          gitlabDelta,
          dshCalls: reads,
          previewsOpened: previews,
          preflightOk,
          e2eSuccess: terminal?.status === "completed" && toolFailedCount === 0 && pathOk,
          toolCompleted: toolProgressCount,
          toolFailed: toolFailedCount,
        });
      }

      const warmTurns = turnReports.filter(t => t.phase === "warm");
      const turn3 = turnReports[2];
      const warmInput = warmTurns.reduce((s, t) => s + (t.usage?.inputTokens ?? 0), 0);
      const warmCached = warmTurns.every(t => t.usage?.cachedInputTokens != null)
        ? warmTurns.reduce((s, t) => s + t.usage.cachedInputTokens, 0) : null;
      liveResults.push({
        configProfile: profile.id,
        model: fullModelId,
        api,
        ttftMsP50: round(percentile(turnReports.map(t => t.ttftMs), 0.5), 1),
        ttftMsP95: round(percentile(turnReports.map(t => t.ttftMs), 0.95), 1),
        warmInputTokens: warmInput,
        warmCachedInputTokens: warmCached,
        warmCacheHitRate: warmInput > 0 && warmCached !== null ? round(warmCached / warmInput) : null,
        turn3CacheHitRate: turn3.cacheHitRate,
        dispatchContextTerminal: turn3.routing?.dispatchContextTerminal ?? null,
        extraDshReadsOnTerminal: turn3.routing?.extraDshReadsOnTerminal ?? null,
        gitlabCalls,
        gitlabSchemaValidRate: gitlabCalls.length ? round(gitlabCalls.filter(c => c.valid).length / gitlabCalls.length) : null,
        dshCalls,
        previewsOpened,
        e2eSuccessRate: round(turnReports.filter(t => t.e2eSuccess).length / turnReports.length),
        turns: turnReports,
      });
    } finally {
      try { await engine.stop(); } finally { ledger.close(); rmSync(dataDir, { recursive: true, force: true }); }
    }
  }

  return { skipped: false, model: fullModelId, api, profiles: liveResults };
}

const args = new Set(process.argv.slice(2));
const liveRequested = args.has("--live") || args.has("--live-only");
const offlineRequested = !args.has("--live-only");

const report = {
  benchmark: "CET-068",
  node: process.version,
  ...(offlineRequested ? { layerA: await runLayerA() } : {}),
  layerB: liveRequested
    ? await runLayerB()
    : {
        skipped: true,
        reason: "Offline default mode. Pass --live with CET021_LIVE_* env vars to run Layer B.",
        howToRun:
          'CET021_LIVE_BASE_URL="https://<endpoint>/v1" CET021_LIVE_API_KEY="<key>" ' +
          'CET021_LIVE_MODEL="<provider>/<model>" CET021_LIVE_API="chat" ' +
          "node packages/bot-runtime/test/cet021-bench.mjs --live",
      },
};

console.log(JSON.stringify(report, null, 2));
