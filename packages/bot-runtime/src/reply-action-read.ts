import { BotError } from "@dsh-mobile/protocol";
import type { AppConnectorAccess } from "./app-connector-access.ts";
import type { BotAppConnections } from "./app-connections.ts";
import { gitlabReadActionSchema, gitlabResultSchema } from "./gitlab-api.ts";
import { detectMemorySecret } from "./memory-guard.ts";

/** Only identifiers and revisions are kept alongside the original assistant message. */
export interface ReplyIssue {
  instanceId: string;
  revision: number;
  projectId: number | string;
  projectPath?: string;
  iid: number;
  issueId?: number;
  updatedAt?: string;
  messageDigest?: string;
}

export const replyReadLabels = { query: "查询需求", brief: "查看简报", plan: "制定计划" } as const;
export interface ReplyRead {
  kind: keyof typeof replyReadLabels;
  issue: ReplyIssue;
  operationId: string;
  originRef: string;
}

function snapshot(connections: BotAppConnections, actor: AppConnectorAccess) {
  try {
    if (actor.negotiated?.includes("gitlab") && actor.permissions().connectors) return connections.listGitlabForTools(actor);
  } catch { /* Suggestions are optional when authorization cannot be established. */ }
}

export function replyIssueAvailable(issue: ReplyIssue, connections: BotAppConnections, actor: AppConnectorAccess) {
  const current = snapshot(connections, actor);
  return !!current && current.revision === issue.revision && current.instances.some(item => item.instanceId === issue.instanceId);
}

/** Only a complete, authored request can bind the project, issue and instance. Never fetch the supplied URL. */
export function replyIssueRequest(text: string, connections: BotAppConnections, actor: AppConnectorAccess): ReplyIssue | undefined {
  const input = text.trim();
  if (input.length > 600 || /[\r\n]/u.test(input)) return;
  const target = /^(?:\/gitlab\s+|(?:请|麻烦)?(?:帮我)?(?:查询|查一下|查下|查看|看看|看一下)\s*(?:gitlab\s*)?(?:议题|需求|issue)?\s*)(.+?)\s*[。！!？?]?$/iu.exec(input)?.[1];
  if (!target) return;
  const link = /^(https:\/\/[a-z0-9.-]+(?::\d+)?\/[a-z0-9_.\/-]+)\/-\/issues\/([1-9]\d{0,15})$/iu.exec(target);
  if (link) {
    try {
      const bound = connections.resolveGitlabIssueLink(actor, link[1]!);
      const iid = Number(link[2]);
      if (bound?.projectId.includes("/") && gitlabReadActionSchema.safeParse({ action: "get_issue", projectId: bound.projectId, iid }).success) return { ...bound, iid };
    } catch { /* An unresolvable link cannot confer access. */ }
    return;
  }
  const ref = /^(?:([a-f0-9]{32})\s+)?(?:项目\s*)?([^\s#]+)\s*(?:议题|需求|issue)?\s*#([1-9]\d{0,15})$/iu.exec(target);
  if (!ref || !/gitlab/iu.test(input.slice(0, input.indexOf(target)))) return;
  const project = ref[2]!;
  const projectId = /^\d+$/.test(project) ? Number(project) : project;
  const iid = Number(ref[3]);
  if (!gitlabReadActionSchema.safeParse({ action: "get_issue", projectId, iid }).success) return;
  const current = snapshot(connections, actor);
  if (!current) return;
  const matches = current.instances.filter(item => !ref[1] || item.instanceId === ref[1]);
  if (matches.length === 1) return { instanceId: matches[0]!.instanceId, revision: current.revision, projectId, iid };
}

export function issueRequest({ instanceId, projectId, iid }: ReplyIssue) {
  return { action: "get_issue" as const, instanceId, projectId, iid };
}

export async function verifiedIssue(target: ReplyIssue, raw: unknown, connections: BotAppConnections,
  actor: AppConnectorAccess, signal: AbortSignal, assertAccess: () => void) {
  const parsed = gitlabResultSchema.safeParse(raw);
  if (!parsed.success || parsed.data.action !== "get_issue" || parsed.data.items.length !== 1 || parsed.data.truncated) return;
  const item = parsed.data.items[0]!;
  if (item.kind !== "issue" || item.iid !== target.iid || !item.projectId || item.projectId < 1 || !Number.isSafeInteger(item.projectId)
    || (typeof target.projectId === "number" && item.projectId !== target.projectId)
    || typeof item.id !== "number" || item.id < 1 || !Number.isSafeInteger(item.id) || !item.title?.trim()
    || !item.updatedAt || !Number.isFinite(Date.parse(item.updatedAt)) || !["opened", "closed"].includes(item.state ?? "")) return;
  const projectPath = typeof target.projectId === "string" ? target.projectId : target.projectPath;
  if (projectPath !== undefined) {
    try {
      assertAccess();
      if (!await connections.verifyGitlabProject(actor, target.instanceId, target.revision, signal, assertAccess,
        item.projectId, projectPath)) return;
    } catch {
      signal.throwIfAborted();
      assertAccess();
      return;
    }
  }
  const issue: ReplyIssue = { instanceId: target.instanceId, revision: target.revision, projectId: item.projectId,
    ...(projectPath !== undefined && { projectPath }),
    iid: item.iid, issueId: item.id, updatedAt: item.updatedAt };
  return { issue, item };
}

export async function readReplyIssue(kind: ReplyRead["kind"], target: ReplyIssue, connections: BotAppConnections,
  actor: AppConnectorAccess, signal: AbortSignal, assertAccess: () => void) {
  const check = () => {
    signal.throwIfAborted();
    assertAccess();
    if (!replyIssueAvailable(target, connections, actor)) throw new BotError("connector/conflict");
  };
  check();
  const result = await verifiedIssue(target, await connections.useGitlab(actor, issueRequest(target), signal), connections, actor, signal, check);
  check();
  if (!result || (kind !== "query" && (target.issueId !== result.issue.issueId || target.updatedAt !== result.issue.updatedAt))) {
    throw new BotError("private/stale");
  }
  const { issue, item } = result;
  const clean = (s: string | undefined) => s && !detectMemorySecret(s).rejected
    ? s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/@/g, "＠").trim() : "";
  const closed = item.state === "closed";
  const heading = `GitLab ${issue.projectId}#${issue.iid} · ${clean(item.title) || "标题已隐藏"}`;
  const details = clean(item.excerpt) || "暂无可展示的描述";
  const status = `${closed ? "已关闭" : "进行中"} · 更新于 ${issue.updatedAt}`;
  const text = kind === "query" ? `${heading}\n${status}\n\n描述摘录 · ${details}`
    : kind === "brief" ? `需求简报 · ${heading}\n${status}\n\n要点 · ${Array.from(details).slice(0, 300).join("")}${Array.from(details).length > 300 ? "…" : ""}\n\n建议 · ${closed ? "核对关闭原因和验收记录。" : "确认范围、负责人和验收条件。"}`
    : `建议计划 · ${heading}\n${status}\n\n${closed
      ? "1. 核对关闭原因和关联变更。\n2. 对照原需求复验并记录差异。\n3. 如仍有缺口，确认是否需要重新打开议题。"
      : `1. 确认需求范围，补齐验收条件。\n   参考 · ${Array.from(details).slice(0, 180).join("")}\n2. 梳理受影响模块和依赖，分解实现与测试任务。\n3. 按验收条件回归并记录结果，再确认能否关闭议题。`}`;
  return { issue, text };
}
