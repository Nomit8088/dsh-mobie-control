/**
 * Pure-TS presentation for P6 knowledge libraries: state labels with reasons and last sync time, and which
 * actions a library offers. Zero React Native imports.
 */
import {
  isBotKnowledgeRef, isBotSpaceId, type BotContextV1, type BotKnowledgeCatalogItem, type BotKnowledgeLibraryView,
  type BotKnowledgeState, type BotKnowledgeStatusResponse, type BotKnowledgeTemplate,
} from "@dsh-mobile/protocol";
import { KNOWLEDGE_REASON_TEXT } from "../../store/bot-knowledge.ts";
import { formatLocalDateTime } from "./bot-ui-helpers.ts";
import type { BotTaskTone } from "./bot-task-view.ts";

export type KnowledgeLibraryAction = "connect" | "roots" | "disconnect" | "sync" | "query" | "template";

export interface KnowledgeLibraryPresentation {
  readonly title: string;
  readonly label: string;
  readonly tone: BotTaskTone;
  readonly detail: string | null;
  readonly roots: string | null;
  readonly actions: readonly KnowledgeLibraryAction[];
  readonly accessibilityLabel: string;
}

export const KNOWLEDGE_STATE_LABELS: Readonly<Record<BotKnowledgeState, string>> = {
  unconnected: "未连接",
  awaiting_roots: "待选根页",
  ready: "就绪",
  stale: "可能过期",
  conflict: "冲突",
  revoked: "已撤权",
  error: "错误",
};

const STATE_TONE: Readonly<Record<BotKnowledgeState, BotTaskTone>> = {
  unconnected: "muted",
  awaiting_roots: "warn",
  ready: "online",
  stale: "warn",
  conflict: "danger",
  revoked: "danger",
  error: "danger",
};

const STATE_DETAIL: Readonly<Record<BotKnowledgeState, string>> = {
  unconnected: "尚未连接，Bot 不会读取或写入此库。",
  awaiting_roots: "已授权，请选择允许访问的根页；不会默认开放整个工作区。",
  ready: "最近一次校验成功。",
  stale: "节点暂时无法连接上游，只能读取上次同步的内容。",
  conflict: "本地副本与远端不一致，已停止同步，请在电脑上处理。",
  revoked: "上游或策略授权已失效，当前不可读取。",
  error: "发生未知错误，当前不可读取。",
};

export const KNOWLEDGE_TEMPLATE_LABELS: Readonly<Record<BotKnowledgeTemplate, string>> = {
  inbox: "收集箱",
  ideas: "灵感",
  learning: "学习",
  plans: "计划",
};

export const NOTION_MCP_NOT_DEDICATED_TEXT =
  "「连接应用」里的 Notion MCP 预设按你的整个 Notion 账号授权，不能替代这里的专属连接，也不能限定到所选根页。个人空间的知识库请在此连接并选择根页。";

export function knowledgeProviderLabel(provider: BotKnowledgeLibraryView["provider"]): string {
  return provider === "notion" ? "Notion" : "Obsidian";
}

export function describeKnowledgeLibrary(view: BotKnowledgeLibraryView): KnowledgeLibraryPresentation {
  const label = KNOWLEDGE_STATE_LABELS[view.state];
  const reason = view.reason ? KNOWLEDGE_REASON_TEXT[view.reason] : null;
  const synced = view.lastSyncedAt !== undefined ? `最后同步 ${formatLocalDateTime(view.lastSyncedAt)}` : null;
  const detail = [reason ?? STATE_DETAIL[view.state], synced].filter(Boolean).join(" · ") || null;
  const notion = view.provider === "notion";
  const can = (action: string) => view.actions.includes(action as never);
  const actions: KnowledgeLibraryAction[] = [];
  switch (view.state) {
    case "unconnected":
    case "revoked":
      if (notion) actions.push("connect");
      break;
    case "awaiting_roots":
      if (notion) actions.push("roots", "disconnect");
      break;
    case "ready":
    case "stale":
      if (can("read")) actions.push("query");
      if (notion) {
        actions.push("roots");
        if (can("write")) actions.push("template");
        actions.push("disconnect");
      } else if (can("sync")) {
        actions.push("sync");
      }
      break;
    case "conflict":
      if (!notion && can("sync")) actions.push("sync");
      break;
    case "error":
      if (notion) actions.push("disconnect");
      break;
  }
  const roots = view.roots && view.roots.length > 0 ? `根页：${view.roots.map(root => root.title || root.rootId).join("、")}` : null;
  const title = `${knowledgeProviderLabel(view.provider)} · ${view.libraryId}`;
  return {
    title,
    label,
    tone: STATE_TONE[view.state],
    detail,
    roots,
    actions,
    accessibilityLabel: `${title}，${label}${detail ? `，${detail}` : ""}`,
  };
}

export const KNOWLEDGE_ACTION_LABELS: Readonly<Record<KnowledgeLibraryAction, string>> = {
  connect: "连接 Notion",
  roots: "选择根页",
  disconnect: "断开",
  sync: "立即同步",
  query: "查询",
  template: "初始化模板",
};

export interface KnowledgeNoteRef { spaceId: string; libraryId: string; ref: string }
export interface KnowledgeCard {
  item: BotKnowledgeCatalogItem;
  title: string;
  views: BotKnowledgeLibraryView[];
}

/** A catalog entry alone grants no access. Keep each selected space's own view, even for the same library. */
export function knowledgeCards(items: readonly BotKnowledgeCatalogItem[], views: readonly BotKnowledgeLibraryView[], preferred?: string) {
  return items.map((item): KnowledgeCard => {
    const matches = views.filter(view => view.libraryId === item.libraryId && view.provider === item.provider);
    matches.sort((a, b) => Number(b.spaceId === preferred) - Number(a.spaceId === preferred));
    const duplicate = items.some(other => other.libraryId !== item.libraryId && other.label === item.label);
    return { item, title: duplicate ? `${item.label} · ${item.libraryId}` : item.label, views: matches };
  });
}

export function readableKnowledge(view?: BotKnowledgeLibraryView): view is BotKnowledgeLibraryView {
  return !!view && view.actions.includes("read") && (view.state === "ready" || (view.provider === "obsidian" && view.state === "stale"));
}

export function canPullKnowledge(view: BotKnowledgeLibraryView, status: BotKnowledgeStatusResponse, host: BotKnowledgeStatusResponse["hosts"][number]) {
  return view.provider === "obsidian" && view.state === "ready" && view.actions.includes("read") && view.actions.includes("sync")
    && view.actions.includes("manage") && view.actions.includes("write")
    && !!status.botCommit && status.botCommit === status.remoteCommit && host.state === "behind";
}

export function knowledgeNoteKey({ spaceId, libraryId, ref }: KnowledgeNoteRef) {
  return JSON.stringify([spaceId, libraryId, ref]);
}

export function knowledgeFavoritesKey(platform: { platformId: string | null; platformOrigin: string }, context: BotContextV1) {
  return "knowledge.favorites.v1." + JSON.stringify([platform.platformOrigin, platform.platformId, context.accountId,
    context.registrationId, context.nodeId, context.botId]);
}

/** Secure storage contains only coordinates. The node must authorize a new read before we show a title. */
export function readKnowledgeFavorites(raw: string | null): KnowledgeNoteRef[] {
  if (!raw) return [];
  const rows: unknown = JSON.parse(raw);
  if (!Array.isArray(rows)) throw new Error("Invalid knowledge favorites");
  return rows.map(row => {
    if (!row || !isBotSpaceId(row.spaceId) || !isBotSpaceId(row.libraryId) || !isBotKnowledgeRef(row.ref)) {
      throw new Error("Invalid knowledge reference");
    }
    return { spaceId: row.spaceId, libraryId: row.libraryId, ref: row.ref };
  });
}
