import { createTool } from "@mastra/core/tools";
import { BotError } from "@dsh-mobile/protocol";
import { z } from "zod";
import type { BotToolMap } from "../capabilities/registry.ts";
import type { LoadedUserMcpTools, UserMcpServerSummary } from "../mcp-connections.ts";
import type { BotSendTurnInput } from "./types.ts";
import type { ActionTools } from "./action-tools.ts";
import { instructionOf, negated, readRequest, turnIntent, withheld, pendingConsent } from "./turn-intent.ts";

export function mcpReadRequest(text: string) {
  const request = instructionOf(text).trim();
  const head = request.split(/[，,。；;\n]/u)[0]!;
  const intent = turnIntent(request);
  if (!["ambiguous", "chat"].includes(intent) || /如何|怎么|翻译|解释|举例|评估|讨论|假设|如果|咨询|是否|能否|告诉我|\b(?:if|whether|how|explain)\b/iu.test(request)) return false;
  if (/排除|除外|除去|除了|跳过|\b(?:except|exclude|excluding)\b|(?:不|别|勿|禁止|无需|don['’]t|do not|never)[^，,。;；\n]{0,30}(?:查|看|读|搜|用|调|访问|read|query|look|use)/iu.test(request)) return false;
  return readRequest.test(head) || /\b(?:query|lookup|view)\b/iu.test(head);
}

export function selectWriteServer(servers: readonly UserMcpServerSummary[], text: string) {
  if (instructionOf(text) !== text || negated.test(text) || withheld(text) || pendingConsent(text) || readRequest.test(text) || /[?？]/u.test(text)) return;
  const matches = servers.filter(s => s.writeCommands?.includes(text.trim()));
  return matches.length === 1 ? matches[0] : undefined;
}

/** A server match only narrows the source. Apply the same local contract on
 * initial load, static fallback and reload, always using the original request. */
export function projectMcp(loaded: LoadedUserMcpTools, text: string, ids: readonly string[], discovery: boolean, stickyRead = false) {
  const read = stickyRead || mcpReadRequest(text);
  const tools: BotToolMap = {};
  const sources = new Set<string>();
  for (const [name, tool] of Object.entries(loaded.tools)) {
    const action = loaded.actions?.[name];
    if (!name.startsWith("mcp_") || !action || !ids.includes(action.serverId) || !loaded.serverIds?.includes(action.serverId)
      || (loaded.toolServerIds && loaded.toolServerIds[name] !== action.serverId)) continue;
    if (action.kind === "read" ? !read : action.kind !== "write" || read || discovery || negated.test(text) || withheld(text) || pendingConsent(text)
      || !action.command || action.command !== text.trim() || instructionOf(text) !== text) continue;
    tools[name] = tool;
    sources.add(action.serverId);
  }
  return { ...loaded, tools, serverIds: [...sources] };
}

export function readSources(servers: readonly UserMcpServerSummary[], text: string) {
  text = instructionOf(text);
  const matches = servers.filter(s => [s.name, s.serverId].some(key =>
    key.length >= 2 && new RegExp(`(?<![a-z0-9_-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9_-])`, "iu").test(text)));
  if (!mcpReadRequest(text)) return { candidates: [], named: matches.length > 0 };
  // Resolve explicit targets before filtering. A denied target cannot fall
  // through to another server, even if the model names it during discovery.
  const candidates = (matches.length ? matches : servers).filter(s => s.readable !== false);
  return { candidates, named: matches.length > 0, selected: matches.length === 1 ? candidates[0] : undefined };
}

type Dependencies = { google?: Pick<NonNullable<BotSendTurnInput["google"]>, "services">;
  mail?: Pick<NonNullable<BotSendTurnInput["mail"]>, "providers"> };
export function dependencyMounted(id: string, tools: BotToolMap, input: Dependencies, servers: readonly UserMcpServerSummary[]) {
  if (id === "dsh") return !!tools.bot_dsh_read;
  if (id === "google" || id.startsWith("google:")) return !!tools.bot_google_workspace &&
    !!input.google?.services.some(s => id === "google" || id === `google:${s}`);
  if (id === "mail" || id === "qq" || id.startsWith("mail:")) return !!tools.bot_mail &&
    !!input.mail?.providers.some(p => id === "mail" || id === p || id === `mail:${p}`);
  if (id === "mcp" || id.startsWith("mcp:")) return servers.some(s => id === "mcp" || s.requirement === id);
  if (id === "web") return !!tools.bot_read_public_url;
  if (id === "search") return !!tools.bot_web_search;
  if (id === "schedules") return !!tools.bot_schedule_list;
  if (id === "computer" || id === "browser") return Object.keys(tools).some(key => key.startsWith(`bot_${id}_`));
  return Object.hasOwn(tools, `bot_${id}_cli`) || Object.hasOwn(tools, `bot_${id}_read`);
}

const schema = z.strictObject({ query: z.string().trim().min(1).max(256) });
const summaries: Record<string, string> = {
  mail: "检索与阅读已连接邮箱", google_workspace: "查询已授权的应用资料", dsh_read: "查询获准的开发环境",
  history_search: "回查对话原文", memory_search: "查找相关记忆", web_search: "检索公开网页", schedule_list: "读取定时任务",
};

/** The index is local. Only the next step can load the chosen service. */
export function discovery(actions: ActionTools, candidates: BotToolMap, input: BotSendTurnInput, scope: string,
  servers: readonly UserMcpServerSummary[], check: () => void, hosts: ReadonlySet<string>, onDiscover?: () => void) {
  let pending: { tools: BotToolMap; server?: UserMcpServerSummary } | undefined;
  let cached: { query: string; capabilities: {id:string; description:string; actions:string[]}[] } | undefined;
  const tool = createTool({ id: "bot_discover_capabilities", requireApproval: false, inputSchema: schema,
    description: "按需求查询本地可用能力。只查询一次，无匹配或不明确时请澄清。",
    execute: async raw => {
      check();
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new BotError("protocol/args-invalid");
      onDiscover?.();
      const { query } = parsed.data;
      if (cached) return { capabilities: cached.query === query ? cached.capabilities : [] };
      const server = readSources(readSources(servers, input.text).candidates, query).selected;
      const tools: BotToolMap = server ? {} : actions.project(candidates, input.text, scope, true, query, hosts).tools;
      const capabilities = Object.entries(tools).slice(0, 3).map(([name, tool]) => {
        const id = name.replace(/^bot_/, "");
        const shape = tool.inputSchema as any;
        const values = shape.shape?.action?.options ?? shape.options?.flatMap((o: any) => o.shape?.action?.options ?? []);
        return { id, description: summaries[id] ?? `查询 ${id}`, actions: values?.length ? values : ["read"] };
      });
      if (server) capabilities.push({ id: "mcp", description: "按需加载获准的服务", actions: ["discover"] });
      cached = { query, capabilities };
      pending = { tools: Object.fromEntries(Object.entries(tools).slice(0, 3)), server };
      return { capabilities };
    },
  });
  return { tool, take() { const selected = pending; pending = undefined; return selected; } };
}

export function stableTools(tools: BotToolMap) {
  return Object.fromEntries(Object.keys(tools).sort().map(name => [name, tools[name]])) as BotToolMap;
}

/** Wrap beforeApproval as well as execute: resolving a target may itself contact a host. */
export function guardTools(tools: BotToolMap, check: () => void, allow?: (id: string, args?: unknown) => boolean,
  onExecuted?: (name: string, result: unknown) => void): BotToolMap {
  const guarded: BotToolMap = {};
  for (const [name, tool] of Object.entries(tools)) {
    if (allow && !allow(name)) continue;
    const copy = Object.assign(Object.create(Object.getPrototypeOf(tool)), tool);
    for (const key of ["beforeApproval", "execute"] as const) {
      const run = (tool as any)[key];
      if (run) copy[key] = async (...args: unknown[]) => {
        check();
        if (allow && !allow(name, args[0])) throw new BotError("permission/denied");
        const result = await run.apply(tool, args);
        check();
        if (key === 'execute') onExecuted?.(name, result);
        return result;
      };
    }
    guarded[name] = copy;
  }
  return guarded;
}
