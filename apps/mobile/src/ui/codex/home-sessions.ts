import type { HostNotificationEvent, NotificationOutcome } from "@dsh-mobile/protocol";
import type { OfflinePlatformSession, RecentPlatformHost } from "../../store/platform-recent.ts";

type CachedHomeRow = { kind: "group"; key: string; workspaceId: string | null; title: string; count: number }
  | { kind: "session"; key: string; session: OfflinePlatformSession };

export function cachedHomeRows(host: RecentPlatformHost, otherExpanded: boolean) {
  const workspaces = host.workspaces ?? [];
  const workspace = workspaces.find(row => row.workspaceId === host.preferredWorkspaceId);
  const ordered = new Map(host.sessionList?.map(row => [row.sessionId, row]));
  for (const session of host.sessions) if (!ordered.has(session.sessionId)) ordered.set(session.sessionId, session);

  const byWorkspace = new Map(workspaces.map(row => [row.workspaceId, [] as OfflinePlatformSession[]]));
  const other: OfflinePlatformSession[] = [];
  for (const session of ordered.values()) {
    (byWorkspace.get(session.workspaceId ?? "") ?? other).push(session);
  }
  const counts = new Map([...byWorkspace].map(([id, items]) => [id, items.length]));
  const sessionRow = (session: OfflinePlatformSession): CachedHomeRow => ({ kind: "session", key: `session:${session.sessionId}`, session });
  if (workspace || workspaces.length === 0) {
    const items = workspace ? byWorkspace.get(workspace.workspaceId) ?? [] : [...ordered.values()];
    return { workspace, counts, rows: items.map(sessionRow), total: items.length };
  }

  const rows: CachedHomeRow[] = [];
  for (const row of workspaces) {
    const count = counts.get(row.workspaceId) ?? 0;
    if (count) rows.push({ kind: "group", key: `workspace:${row.workspaceId}`, workspaceId: row.workspaceId,
      title: row.title || row.workspaceId, count });
  }
  if (other.length) {
    rows.push({ kind: "group", key: "other", workspaceId: null, title: "其他会话", count: other.length });
    if (otherExpanded) rows.push(...other.map(sessionRow));
  }
  return { workspace, counts, rows, total: ordered.size };
}

const RECENT_TURN_WINDOW_MS = 15 * 60 * 1_000;
const RECENT_TURN_LIMIT = 3;

export type RecentTurnBadgeTone = "success" | "danger" | "muted";

const turnOutcomeLabels: Record<NotificationOutcome, string> = {
  succeeded: "本轮已结束",
  failed: "本轮失败",
  error: "本轮出错",
  cancelled: "本轮已取消",
  interrupted: "本轮已中断",
  unknown: "本轮已结束，结果未知",
};

const turnOutcomeTones: Record<NotificationOutcome, RecentTurnBadgeTone> = {
  succeeded: "success",
  failed: "danger",
  error: "danger",
  cancelled: "muted",
  interrupted: "muted",
  unknown: "muted",
};

export function recentTurnTone(outcome: NotificationOutcome): RecentTurnBadgeTone {
  return turnOutcomeTones[outcome];
}

export function recentTurnLabels(events: readonly HostNotificationEvent[], sessionIds: ReadonlySet<string>, now: number) {
  const recent = events.filter(event => sessionIds.has(event.sessionId) && event.at <= now && now - event.at < RECENT_TURN_WINDOW_MS);
  recent.sort((left, right) => right.at - left.at);

  const labels = new Map<string, string>();
  const tones = new Map<string, RecentTurnBadgeTone>();
  let expiresAt: number | undefined;
  for (const event of recent) {
    if (labels.has(event.sessionId)) continue;
    labels.set(event.sessionId, turnOutcomeLabels[event.outcome]);
    tones.set(event.sessionId, recentTurnTone(event.outcome));
    expiresAt = event.at + RECENT_TURN_WINDOW_MS;
    if (labels.size === RECENT_TURN_LIMIT) break;
  }
  return { labels, tones, expiresAt };
}

/** Compact local timestamp for session rows ("刚刚", "N 分钟前", "HH:mm", "昨天 HH:mm", "M/D", "YYYY/M/D"). */
export function formatRelativeTime(timestamp: number | undefined, now: number): string | undefined {
  if (timestamp === undefined || !Number.isFinite(timestamp) || !Number.isFinite(now)) return undefined;
  const diff = now - timestamp;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const date = new Date(timestamp);
  const current = new Date(now);
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(current) - startOfDay(date)) / 86_400_000);
  if (dayDiff === 0) return clock;
  if (dayDiff === 1) return `昨天 ${clock}`;
  if (date.getFullYear() === current.getFullYear()) return `${date.getMonth() + 1}/${date.getDate()}`;
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}
