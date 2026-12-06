import type { BotMcpAuthMode } from "@dsh-mobile/protocol";
import type { ConnectorIconKind } from "../ui/codex/ConnectorIcon.tsx";

export type McpPresetKey =
  | "notion"
  | "atlassian"
  | "linear"
  | "vercel"
  | "cloudflare"
  | "sentry"
  | "supabase"
  | "context7"
  | "deepwiki";

export type McpPresetScreenId = `preset:${McpPresetKey}`;

export interface McpPresetEntry {
  readonly id: McpPresetScreenId;
  readonly key: McpPresetKey;
  readonly icon: ConnectorIconKind;
  readonly name: string;
  readonly url: string;
  readonly authMode: Extract<BotMcpAuthMode, "oauth" | "none">;
  readonly group: "办公效率" | "开发";
  readonly subtitle: string;
  readonly detailHint: string;
  readonly keywords: string;
}

export const MCP_PRESETS: readonly McpPresetEntry[] = [
  {
    id: "preset:notion",
    key: "notion",
    icon: "notion",
    name: "Notion",
    url: "https://mcp.notion.com/mcp",
    authMode: "oauth",
    group: "办公效率",
    subtitle: "检索、阅读与编辑笔记、知识库和数据库",
    detailHint: "连接 Notion 官方远程 MCP 后，Bot 可在授权范围内搜索页面、读写笔记并整理数据库。",
    keywords: "notion 笔记 知识库 文档 数据库 wiki",
  },
  {
    id: "preset:atlassian",
    key: "atlassian",
    icon: "atlassian",
    name: "Atlassian",
    url: "https://mcp.atlassian.com/v2/mcp",
    authMode: "oauth",
    group: "办公效率",
    subtitle: "统一读写 Jira 工单与 Confluence 团队文档",
    detailHint: "一次登录 Atlassian 官方远程 MCP，即可在全部 Bot 中查询和更新 Jira、Confluence 等工作区内容。",
    keywords: "atlassian jira confluence bitbucket 工单 文档 知识库",
  },
  {
    id: "preset:linear",
    key: "linear",
    icon: "linear",
    name: "Linear",
    url: "https://mcp.linear.app/mcp",
    authMode: "oauth",
    group: "开发",
    subtitle: "查询、创建与更新 Issue、项目和迭代",
    detailHint: "通过 Linear 官方远程 MCP 直接检索需求、创建和更新 Issue 以及跟踪项目进度。",
    keywords: "linear issue 任务 项目 研发 迭代",
  },
  {
    id: "preset:vercel",
    key: "vercel",
    icon: "vercel",
    name: "Vercel",
    url: "https://mcp.vercel.com",
    authMode: "oauth",
    group: "开发",
    subtitle: "查看项目部署状态、域名与构建日志",
    detailHint: "通过 Vercel 官方远程 MCP 查询项目列表、最新部署状态并排查构建与运行日志。",
    keywords: "vercel 部署 前端 nextjs 日志 项目",
  },
  {
    id: "preset:cloudflare",
    key: "cloudflare",
    icon: "cloudflare",
    name: "Cloudflare",
    url: "https://mcp.cloudflare.com/mcp",
    authMode: "oauth",
    group: "开发",
    subtitle: "管理 Workers、KV、R2、DNS 与运行日志",
    detailHint: "通过 Cloudflare 官方远程 MCP 查看和管理账号下的 Workers、KV、R2 与配置状态。",
    keywords: "cloudflare workers kv r2 dns 边缘 云",
  },
  {
    id: "preset:sentry",
    key: "sentry",
    icon: "sentry",
    name: "Sentry",
    url: "https://mcp.sentry.dev/mcp",
    authMode: "oauth",
    group: "开发",
    subtitle: "检索线上报错堆栈、Issue 与 Release 追踪",
    detailHint: "通过 Sentry 官方远程 MCP 检索报错 Issue、调用栈与版本监控指标，辅助排查故障。",
    keywords: "sentry 报错 异常 监控 堆栈 bug 日志",
  },
  {
    id: "preset:supabase",
    key: "supabase",
    icon: "supabase",
    name: "Supabase",
    url: "https://mcp.supabase.com/mcp",
    authMode: "oauth",
    group: "开发",
    subtitle: "查询数据库、边缘函数与项目文档",
    detailHint: "通过 Supabase 官方远程 MCP 管理项目、查询表结构与数据以及查看边缘函数。",
    keywords: "supabase postgres 数据库 sql 边缘函数",
  },
  {
    id: "preset:context7",
    key: "context7",
    icon: "context7",
    name: "Context7",
    url: "https://mcp.context7.com/mcp",
    authMode: "none",
    group: "开发",
    subtitle: "实时检索最新开源库与框架官方文档（免登录）",
    detailHint: "官方公开 MCP 服务，无需账号登录。一键启用后，Bot 可实时拉取最新开源框架 API 文档与示例。",
    keywords: "context7 文档 开源 库 api sdk 免登录",
  },
  {
    id: "preset:deepwiki",
    key: "deepwiki",
    icon: "deepwiki",
    name: "DeepWiki",
    url: "https://mcp.deepwiki.com/mcp",
    authMode: "none",
    group: "开发",
    subtitle: "直接阅读任意公开 GitHub 仓库的架构 Wiki（免登录）",
    detailHint: "官方公开 MCP 服务，无需账号登录。一键启用后，Bot 可直接阅读公开 GitHub 仓库结构与架构说明。",
    keywords: "deepwiki github wiki 源码 架构 仓库 免登录",
  },
];

export function normalizeMcpUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${pathname === "/" ? "" : pathname}`;
  } catch {
    return rawUrl.trim().toLowerCase().replace(/\/+$/u, "");
  }
}

export function isMcpPresetScreenId(value: string): value is McpPresetScreenId {
  return MCP_PRESETS.some(preset => preset.id === value);
}

export function findMcpPresetById(id: string): McpPresetEntry | undefined {
  return MCP_PRESETS.find(preset => preset.id === id);
}

export function findMcpPresetByUrl(url: string): McpPresetEntry | undefined {
  const normalized = normalizeMcpUrl(url);
  return MCP_PRESETS.find(preset => normalizeMcpUrl(preset.url) === normalized);
}
