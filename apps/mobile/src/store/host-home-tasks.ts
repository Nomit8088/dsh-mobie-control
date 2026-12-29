import {
  CAP_PENDING_INTERACTION_KEY, CAP_SESSION_TIMELINE_OVERVIEW, TIMELINE_OVERVIEW_LIMIT,
  isSessionTimelineOverviewArgs, isSessionTimelineOverviewValue, isSessionTimelineValue,
  type HostNotificationEvent, type PendingItem, type SessionTimelineOverviewItem,
} from "@dsh-mobile/protocol";
import { classifyApprovalRisk } from "../chat/approval-risk.ts";
import { businessRecord, PlatformBusinessRpcError, type PlatformBusinessRpcView } from "../protocol/platform-client.ts";
import { taskModel } from "../ui/codex/TimelineModel.ts";
import { parsePending, sessionSummary } from "./platform-business/parsers.ts";
import {
  badFrame, isNonAnswerableSettlement, pendingKey, type PlatformBusinessState, type PlatformBusinessSession,
  type PlatformHostOverview, type PlatformHostOverviewPendingItem, type PlatformHostOverviewRunningItem,
} from "./platform-business/types.ts";

type Guard = { signal: AbortSignal; isCurrent(): boolean };

/** One bounded snapshot per read. Never use a broader method to recover a refused page. */
export async function overviewSessions(rpc: PlatformBusinessRpcView, caps: readonly string[], guard: Guard) {
  if (!caps.includes("session/list/page")) {
    if (!caps.includes("session/list")) return null;
    const response = await rpc.request("session/list", {}, guard);
    if (!Array.isArray(response?.items)) throw badFrame();
    return response.items.map(parseSession);
  }
  const sessions = new Map<string, PlatformBusinessSession>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let total: number | undefined;
  let restarted = false;
  for (;;) {
    try {
      const page = await rpc.request("session/list/page", { limit: 100, ...(cursor && { cursor }) }, guard);
      if (!Array.isArray(page?.items) || page.items.length > 100 || !Number.isSafeInteger(page.total) || page.total < 0
        || (total !== undefined && total !== page.total) || typeof page.hasMore !== "boolean") throw badFrame();
      total = page.total;
      for (const item of page.items) {
        const session = parseSession(item);
        if (sessions.has(session.sessionId)) throw badFrame();
        sessions.set(session.sessionId, session);
      }
      if (sessions.size > total || page.hasMore !== (sessions.size < total)) throw badFrame();
      if (!page.hasMore) {
        if (page.nextCursor !== undefined) throw badFrame();
        return [...sessions.values()];
      }
      cursor = page.nextCursor;
      if (!page.items.length || typeof cursor !== "string" || !cursor || cursor.length > 128 || cursors.has(cursor)) throw badFrame();
      cursors.add(cursor);
    } catch (error) {
      if (!cursor || restarted || !(error instanceof PlatformBusinessRpcError) || error.code !== "protocol/args-invalid"
        || error.details?.restart !== true) throw error;
      restarted = true;
      cursor = undefined;
      total = undefined;
      sessions.clear();
      cursors.clear();
    }
  }
}

function parseSession(value: unknown): PlatformBusinessSession {
  const row = businessRecord(value);
  if (!row) throw badFrame();
  return sessionSummary(row);
}

export async function overviewProgress(rpc: PlatformBusinessRpcView, caps: readonly string[], sessions: readonly PlatformBusinessSession[], guard: Guard) {
  if (!caps.includes(CAP_SESSION_TIMELINE_OVERVIEW) || !caps.includes("session/timeline/get")) return [];
  const sessionIds = sessions.filter(session => !session.archived)
    .sort((a, b) => Number(b.running === true) - Number(a.running === true) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, TIMELINE_OVERVIEW_LIMIT).map(row => row.sessionId);
  if (!isSessionTimelineOverviewArgs({ sessionIds })) return [];
  const response = await rpc.request(CAP_SESSION_TIMELINE_OVERVIEW, { sessionIds }, guard);
  if (!isSessionTimelineOverviewValue(response, sessionIds)) throw badFrame();
  return response.items;
}

export function timelineProgress(sessionId: string, view: unknown): SessionTimelineOverviewItem | undefined {
  if (!isSessionTimelineValue(view) || view.sessionId !== sessionId || !view.enabled || !view.activeTreeId || view.error !== null) return;
  const tree = view.trees.find(item => item.id === view.activeTreeId);
  if (!tree) return;
  const { rows, status, progress, completed, total } = taskModel(tree);
  const step = rows.find(row => !row.group && row.status === status)?.task.title;
  if (!total || !step || status === "done" || status === "retired") return;
  return { sessionId, treeId: tree.id, status, step, progressBps: Math.min(9999, Math.round(progress * 10000)), completed, total };
}

export function summarizeOverviewPending(item: PendingItem): string {
  // The command, diff and raw arguments stay on the original card.
  const title = item.kind === "approval" ? item.displayReason?.trim() || `允许使用 ${item.toolName || "工具"}？`
    : businessRecord(item.questions[0])?.question;
  const clean = typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
  return clean.length > 120 ? `${clean.slice(0, 119)}…` : clean || "等待回答";
}

interface OverviewInput {
  hostId: string;
  bindingId: string;
  policyRevision?: number;
  checkedAt: number;
  sessions: readonly PlatformBusinessSession[];
  decisions?: readonly unknown[];
  caps: readonly string[];
  settlements?: PlatformBusinessState["pendingSettlements"];
  recentTurns?: readonly HostNotificationEvent[];
  measurements?: readonly SessionTimelineOverviewItem[];
}

export function hostOverview(input: OverviewInput): PlatformHostOverview {
  const { hostId, bindingId, policyRevision, checkedAt, decisions, settlements, caps } = input;
  const sessions = new Map(input.sessions.filter(row => !row.archived).map(row => [row.sessionId, row]));
  const pending = new Map<string, PlatformHostOverviewPendingItem>();
  const keysAvailable = caps.includes(CAP_PENDING_INTERACTION_KEY);
  for (const value of decisions ?? []) {
    const item = parsePending(value);
    if (!item || !item.answerable || (item.expiresAt !== undefined && item.expiresAt <= checkedAt)) continue;
    const session = sessions.get(item.sessionId);
    if (!session) continue;
    const key = pendingKey(item);
    const receipt = settlements?.[key];
    if ((receipt && isNonAnswerableSettlement(receipt.status)) || (pending.get(key)?.createdAt ?? -1) >= item.createdAt) continue;
    pending.set(key, { hostId, sessionId: item.sessionId, sessionTitle: session.title, workspaceId: session.workspaceId,
      kind: item.kind, pendingId: item.pendingId, summary: summarizeOverviewPending(item), createdAt: item.createdAt,
      ...(keysAvailable && item.interactionKey ? { interactionKey: item.interactionKey } : {}),
      ...(item.expiresAt !== undefined && { expiresAt: item.expiresAt }),
      ...(item.kind === "approval" && { toolName: item.toolName, risk: classifyApprovalRisk(item) }),
    });
  }
  for (const row of Object.values(settlements ?? {})) {
    const session = sessions.get(row.sessionId);
    if (!session || !["submitting", "submitted", "queued", "closed-unconfirmed", "conflict"].includes(row.status)) continue;
    pending.set(row.key, { hostId, sessionId: row.sessionId, sessionTitle: session.title, workspaceId: session.workspaceId,
      kind: row.kind, pendingId: row.pendingId, summary: row.detail, createdAt: row.updatedAt, status: "check",
      ...(keysAvailable && row.interactionKey ? { interactionKey: row.interactionKey } : {}),
    });
  }
  const pendingItems = [...pending.values()].sort((a, b) => b.createdAt - a.createdAt);
  const runningSessions: PlatformHostOverviewRunningItem[] = [];
  const pausedSessions: PlatformHostOverviewRunningItem[] = [];
  const waitingSessions: PlatformHostOverviewRunningItem[] = [];
  const measurements = new Map(input.measurements?.map(item => [item.sessionId, item]));
  for (const session of sessions.values()) {
    const progress = measurements.get(session.sessionId);
    const row = { hostId, sessionId: session.sessionId, sessionTitle: session.title, workspaceId: session.workspaceId,
      updatedAt: session.updatedAt, ...progress };
    if (progress?.status === "paused") pausedSessions.push(row);
    else if (progress?.status === "pending" || progress?.status === "blocked") waitingSessions.push(row);
    else if (session.running === true) runningSessions.push(row);
  }
  runningSessions.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const recentTurns = input.recentTurns?.filter(event => sessions.has(event.sessionId))
    .map(event => ({ ...event, sessionTitle: sessions.get(event.sessionId)?.title }));
  // A complete unarchived session list still cannot prove coverage of all results and paused tasks.
  return { bindingId, policyRevision, checkedAt, partial: true,
    ...(decisions && { pending: pendingItems.length }), pendingItems,
    ...(input.sessions.every(row => row.running !== undefined) && { running: runningSessions.length }),
    runningSessions, waitingSessions, pausedSessions, recentTurns };
}

export function activeHostOverview(state: PlatformBusinessState, now = Date.now()): PlatformHostOverview | undefined {
  const { active, sessions, caps, policyRevision } = state;
  if (!active || !sessions || state.archivedFilter === "only") return;
  const current = state.mode === "exclusive" && caps.includes("session/timeline/get") && state.sessionId
    ? timelineProgress(state.sessionId, state.timeline) : undefined;
  return hostOverview({ hostId: active.hostId, bindingId: active.bindingId, policyRevision, checkedAt: now, sessions, caps,
    decisions: caps.includes("pending/list") ? state.pending : undefined, settlements: state.pendingSettlements,
    recentTurns: state.recentTurns, measurements: current ? [current] : [] });
}
