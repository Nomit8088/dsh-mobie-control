import type { BotAppConnector } from "../store/bot-store.ts";

export const BOT_APP_CONNECTOR_CATALOG = {
  gitlab: {
    title: "GitLab",
    subtitle: "访问项目、议题和合并请求",
    group: "开发",
    keywords: "gitlab git 仓库 代码 issue merge request mr 实例",
  },
  cteam: {
    title: "CTeam",
    subtitle: "搜索和查看获授权的团队工作项",
    group: "办公效率",
    keywords: "cteam 团队 协作",
  },
  obsidian: {
    title: "Obsidian",
    subtitle: "从 Git 仓库同步笔记和 Skills",
    group: "办公效率",
    keywords: "obsidian vault git 知识库 笔记 skills markdown",
  },
} as const satisfies Record<BotAppConnector, { title: string; subtitle: string; group: string; keywords: string }>;

const CONNECTORS = ["gitlab", "obsidian", "cteam"] as const;

export function isBotAppConnector(value: unknown): value is BotAppConnector {
  return CONNECTORS.some(kind => kind === value);
}

export function visibleBotAppConnectors(cteamAuthorized: boolean): readonly BotAppConnector[] {
  return cteamAuthorized ? CONNECTORS : CONNECTORS.filter(kind => kind !== "cteam");
}
