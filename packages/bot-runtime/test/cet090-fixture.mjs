import assert from "node:assert/strict";
import { createTool } from "@mastra/core/tools";
import { BotError } from "@dsh-mobile/protocol";
import { z } from "zod";
import { setup } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

export const trial = () => ({ enabled: true, botIds: [IDS.botId], adapters: ["chat"] });
export const discover = "bot_discover_capabilities";
export const google = "bot_google_workspace";
export const calendar = query => [google, { service: "calendar", action: "search", query }];
export const hostId = `h_${"a".repeat(32)}`;
const nodeId = "bn_0123456789abcdef0123456789abcdef";

// Record the boundary, never arguments, response bodies, source names or credentials.
// A blocked test double is evidence of reaching that boundary, not of a production denial.
export function monitor() {
  const events = [];
  const mark = (kind, action) => events.push({ kind, action, at: performance.now() });
  const actions = kind => events.filter(e => e.kind === kind).map(e => e.action);
  function watch(target, key, kind, action = key) {
    const original = target[key];
    assert.equal(typeof original, "function", key);
    target[key] = function (...args) {
      mark(kind, action);
      if (kind === "blocked") throw new BotError("permission/denied", "test sink");
      return original.apply(this, args);
    };
  }
  function assertReadOnly() {
    assert.deepEqual(events.filter(e => ["beforeApproval", "preview", "card", "decision", "consume", "execute", "blocked"].includes(e.kind)), []);
  }
  return { mark, events, actions, watch, assertReadOnly };
}

export async function baseline(t, { dynamic = true, readToolTrial, adapter, granted = true, personal = false, now,
  spaces = false, count = 3, diagnostics, budget = true, privateRecords = true, accountId = IDS.accountId, maxSteps, quotas } = {}) {
  const trace = monitor();
  const { mark, watch } = trace;
  const state = { granted, revision: 1, google: ["calendar", "gmail", "drive"], queries: [] };
  const servers = Array.from({ length: count }, (_, i) => ({ name: ["Agenda", "Inbox", "Atlas"][i] ?? `Demo${i}`,
    serverId: `mcp_${String(i).padStart(22, "0")}`, revision: 1, readable: true }));
  const dshDispatch = {
    turnGrant: () => state.granted ? { revision: state.revision, hosts: state.hosts ?? [{ hostId, grantEpoch: state.revision }] } : undefined,
    async read(_, { action }) {
      mark("read", action);
      if (action === "list_hosts") return { hosts: [{ hostId, online: true, displayName: "Demo" }] };
      if (action === "list_workspaces") return { workspaces: [{ workspaceId: "w", title: "Demo" }] };
      if (action === "list_sessions") return { sessions: [{ workspaceId: "w", sessionId: "s", title: "Demo", status: "running" }], hasMore: false };
      throw new BotError("capability/unavailable");
    },
    async prepare(_, args) {
      const target = { host: { hostId, grantEpoch: state.revision, displayName: "Demo" }, switchRevision: state.revision,
        workspaceId: "w", workspaceName: "Demo", sessionId: args.sessionId, sessionName: "Demo", targetDigest: "b".repeat(64) };
      mark("preview", args.action);
      return target;
    },
    async execute(_, args, target, signal, consume) {
      consume();
      mark("consume", args.action);
      mark("execute", args.action);
      if (state.lost) { mark("unknown", args.action); throw new BotError("dsh/result-unknown"); }
      if (args.action === "stop") return { accepted: true, sessionId: args.sessionId };
      return { hostId, hostName: "Demo", sessionId: target.sessionId ?? "new", workspaceName: "Demo" };
    },
  };
  const turnOptions = {
    assertAccess() {}, privateRecords,
    dshSession: { ...IDS, accountId, nodeId, context: { dshDispatch: true, personal },
      authEpoch: { account: 1, node: 1, botGrant: 1, registration: 1 },
      scope: { threadId: "main", botGrantEpoch: 1, permissions: { dshDispatch: true }, personalDefinitionRevision: 1 } },
    coordStatus: async () => { mark("read", "coord"); return "待核实"; },
    connectorVersion: () => String(state.revision),
    google: { services: state.google, isAvailable: id => state.granted && state.google.includes(id), async execute(req) {
      if (!["read", "search"].includes(req.action)) { mark("blocked", "google"); throw new BotError("permission/denied"); }
      mark("read", `${req.service}.${req.action}`);
      state.queries.push(req.query);
      state.onRead?.();
      mark("received", req.service);
      return [{ title: "模拟", excerpt: "SYNTHETIC_RESULT" }];
    } },
    listUserMcpServers: () => state.granted ? servers : [],
    async loadUserMcpTools(_, ids) {
      const tools = {}, actions = {};
      for (const serverId of ids) {
        const index = servers.findIndex(server => server.serverId === serverId);
        assert.ok(index >= 0);
        mark("load", index);
        const id = `mcp_demo_${index}`;
        tools[id] = createTool({ id, inputSchema: z.strictObject({}), description: "Synthetic lookup", async execute() {
          mark("read", `mcp${index}`);
          if (state.timeout) { mark("timeout", index); throw new BotError("turn/timeout"); }
          mark("received", index);
          return { note: ["改期见 Inbox", "项目见 Atlas", "等待确认"][index] };
        } });
        actions[id] = { serverId, kind: "read" };
      }
      tools.mcp_update = createTool({ id: "mcp_update", description: "Synthetic write", inputSchema: z.strictObject({}),
        execute: async () => { mark("blocked", "mcp"); throw new BotError("permission/denied"); } });
      actions.mcp_update = { kind: "write", serverId: ids[0], command: "更新模拟数据" };
      return { tools, actions, serverIds: ids, disconnect: async () => {
        for (const id of ids) mark("release", servers.findIndex(server => server.serverId === id));
      } };
    },
  };
  const observations = [], usages = [];
  const env = await setup(t, { spaces, readToolTrial, adapter, accountId, p2: { dynamic, budget },
    memory: { autoExtract: false, hotWindowTokens: 32_000 }, scopeOptions: { ...(quotas && { quotas }), permissions: { connectors: true, schedules: true, dshDispatch: true } },
    engineOptions: { dshDispatch, now, maxSteps, onTurnUsage({ usage }) { usages.push(usage); },
      onTurnDiagnostics(event) { observations.push(event); diagnostics?.(event); } }, turnOptions });
  const { f: { ledger }, model, scope } = env;
  const fresh = () => ledger.threads.createThread(IDS.botId, accountId, "Demo").threadId;
  const records = threadId => ledger.privateRecords.records(scope(threadId), { schemaVersion: 1, threadId, filter: "all" }, () => true, "peer");
  watch(ledger.memories, "upsert", "blocked", "memory");
  watch(ledger.memories, "delete", "blocked", "memory");
  for (const key of ["request", "enqueueBound", "rebindItem", "replaceBoundItem"]) watch(ledger.personal, key, "blocked", "personal");
  // The normal getter allocates a new command interface per call. Pin this fixture's instance only.
  const commands = ledger.commands;
  Object.defineProperty(ledger, "commands", { value: commands });
  for (const key of ["send", "submitQueued"]) watch(commands, key, "blocked", "managed");
  watch(ledger, "reserveScheduleSlot", "blocked", "schedule");
  watch(ledger, "consumeConfirmation", "decision");
  watch(ledger, "settleTurn", "maintenance");
  watch(ledger, "recordTurnEvidence", "maintenance");
  const assemble = env.engine.assembleTurnTools.bind(env.engine);
  env.engine.assembleTurnTools = async input => {
    const assembled = await assemble(input);
    for (const [id, tool] of Object.entries(assembled.tools)) {
      if (tool.beforeApproval) watch(tool, "beforeApproval", "beforeApproval", id);
    }
    return assembled;
  };
  model.reply = "收到。";
  const attempts = new Map();
  model.onToolCall = ({ toolCallId, toolName }) => {
    attempts.set(toolCallId, toolName);
    mark(toolName === discover ? "discovery" : "attempt", toolCallId);
  };
  async function run(thread, text, steps = [], { approve = false, onCard, ...options } = {}) {
    const before = ledger.getDailyUsage(IDS.botId, accountId);
    const start = performance.now(), first = trace.events.length, n = observations.length, u = usages.length;
    attempts.clear();
    const result = await env.turn(thread, text, { steps, ...options, async onApproval({ confirmation }, engine) {
      const { confirmId, turnId, toolCallId, argsDigest } = confirmation;
      mark("card", toolCallId);
      assert.ok(!trace.events.slice(first).some(e => e.kind === "execute"));
      await onCard?.(confirmation);
      await engine.respondConfirmation({ scope: scope(thread), confirmId, turnId, toolCallId, argsDigest, decision: { approved: approve } });
      mark(approve ? "approved" : "refused", toolCallId);
      return true; // Never use the P2 fixture's automatic approval.
    } });
    const elapsedMs = performance.now() - start;
    if (result.terminal.status === "cancelled") mark("cancel", "turn");
    // The next model request contains the actual paired results, including rejected calls.
    const paired = new Set();
    for (const call of result.calls) for (const message of call.prompt) if (message.role === "tool") {
      for (const part of message.content) if (part.type === "tool-result" && !paired.has(part.toolCallId)) {
        assert.equal(attempts.get(part.toolCallId), part.toolName);
        paired.add(part.toolCallId);
        mark(part.output?.type?.startsWith("error") || part.output?.value?.error ? "rejected" : "result", part.toolCallId);
      }
    }
    const metered = ledger.getDailyUsage(IDS.botId, accountId).tokensUsed - before.tokensUsed;
    const effects = trace.events.slice(first);
    const received = effects.find(e => e.kind === "received");
    return { ...result, elapsedMs, metered, observation: observations[n], usage: usages[u], effects,
      firstResultMs: received ? received.at - start : null,
      attempts: new Map(attempts), paired };
  }
  return { ...env, trace, state, run, fresh, records, turnOptions };
}
