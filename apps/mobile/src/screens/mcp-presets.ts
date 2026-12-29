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
    detailHint: "通过 Atlassian 官方远程 MCP 在授权范围内查询和更新 Jira、Confluence 等工作区内容。",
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

// Display aliases only. The service's original identifiers remain visible and authoritative.
const toolLabels: Record<McpPresetKey, Record<string, string>> = {
  notion: {
    search: "搜索页面与数据库", fetch: "读取页面内容", "create-pages": "创建页面", "update-page": "更新页面",
    "get-comments": "查看评论", "create-comment": "添加评论", "list-pages": "最近浏览的页面",
    "query-data-sources": "查询数据库记录", "create-database": "创建数据库", "update-data-source": "修改数据库属性",
    "create-view": "新建数据库视图", "update-view": "编辑数据库视图", "delete-pages": "删除页面",
    "restore-pages": "恢复已删除页面", "move-pages": "移动页面", "duplicate-page": "复制页面",
    "list-page-backlinks": "查看反向链接", "get-self": "查看当前账号", "get-users": "查询成员",
    "get-groups": "查询权限组", "get-teams": "查看团队空间", "query-meeting-notes": "查询会议纪要",
    "create-meeting-note": "新建会议纪要", "get-data-source-property": "查看属性结构", "create-folder": "创建文件夹",
    "update-folder": "修改文件夹", "delete-databases": "删除数据库", "update-comment": "修改评论",
    "delete-comment": "删除评论", "set-comment-reaction": "设置评论表情", "set-discussion-resolved": "设置讨论解决状态",
    "get-version-changes": "查看改动记录", "view-version": "查看历史版本", "restore-version": "恢复历史版本",
    "get-file-content": "读取附件内容", "get-file-download-urls": "获取附件下载地址", "create-file-upload": "准备上传文件",
    "create-attachment": "添加附件", "download-attachment": "下载附件", "update-page-favorites": "更新收藏",
    "get-sidebar-tabs": "查看侧边栏", "update-sidebar-tabs": "更新侧边栏", "get-context": "获取工作区上下文",
    "get-async-task": "查看异步任务", "memory-search": "搜索记忆", "calendar-list-events": "查询日程",
    "calendar-list-calendars": "查询日历", "calendar-create-events": "创建日程", "calendar-update-events": "修改日程",
    "calendar-cancel-events": "取消日程", "calendar-list-contacts": "查询联系人", "calendar-list-coworkers-events": "查询同事日程",
    "calendar-list-calendar-resources": "查询会议室", "create-suggested-edit": "提交修改建议", "get-suggested-edit": "查看修改建议",
    "resolve-suggested-edit": "处理修改建议", "link-meeting-note-to-calendar-event": "关联日程与纪要",
    "get-enabled-skills": "查询已启用技能", "upload-skill": "上传技能", "download-skill": "下载技能",
    "update-skill-settings": "更改技能设置", "convert-page-to-skill": "从页面创建技能", "convert-to-meetings-database": "转换为会议数据库",
    "get-tool-access": "检查工具权限", "get-setup-guide": "查看设置指南", "complete-mcp-setup": "完成连接设置",
  },
  context7: { "resolve-library-id": "查找库标识", "query-docs": "查询开发文档", "get-library-docs": "读取库文档" },
  deepwiki: { read_wiki_structure: "读取文档目录", read_wiki_contents: "读取文档内容", ask_question: "查询仓库资料" },
  atlassian: { search: "搜索工单与文档", fetch: "读取工单与文档", getJiraIssue: "读取 Jira 工单", createJiraIssue: "创建 Jira 工单", getConfluencePage: "读取 Confluence 页面" },
  linear: { list_issues: "查询议题", get_issue: "查看议题", create_issue: "创建议题", update_issue: "更新议题", list_projects: "查看项目列表" },
  vercel: { list_projects: "查看项目列表", list_deployments: "查看部署列表", get_deployment: "查看部署详情", get_deployment_build_logs: "读取构建日志" },
  cloudflare: { search: "搜索接口", execute: "执行代码", workers_list: "查看 Workers 列表", kv_namespaces_list: "查看 KV 命名空间" },
  sentry: { search_issues: "搜索问题", get_issue_details: "查看问题详情", search_events: "搜索事件", find_projects: "查找项目" },
  supabase: { list_projects: "查看项目列表", list_tables: "查看数据表", execute_sql: "执行 SQL", list_edge_functions: "查看边缘函数", search_docs: "搜索文档" },
};

export function mcpToolLabel(preset: McpPresetKey | undefined, name: string): string | undefined {
  if (!preset) return undefined;
  const key = preset === "notion" ? name.replace(/^notion[-_]/u, "").replaceAll("_", "-") : name;
  return Object.hasOwn(toolLabels[preset], key) ? toolLabels[preset][key] : undefined;
}
