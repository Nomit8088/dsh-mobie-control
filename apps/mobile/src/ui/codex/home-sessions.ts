import type { HostNotificationEvent, NotificationOutcome } from "@dsh-mobile/protocol";

const RECENT_TURN_WINDOW_MS = 15 * 60 * 1_000;
const RECENT_TURN_LIMIT = 3;

const turnOutcomeLabels: Record<NotificationOutcome, string> = {
  succeeded: "本轮已结束",
  failed: "本轮失败",
  error: "本轮出错",
  cancelled: "本轮已取消",
  interrupted: "本轮已中断",
  unknown: "本轮已结束，结果未知",
};

export function recentTurnLabels(events: readonly HostNotificationEvent[], sessionIds: ReadonlySet<string>, now: number) {
  const recent = events.filter(event => sessionIds.has(event.sessionId) && event.at <= now && now - event.at < RECENT_TURN_WINDOW_MS);
  recent.sort((left, right) => right.at - left.at);

  const labels = new Map<string, string>();
  let expiresAt: number | undefined;
  for (const event of recent) {
    if (labels.has(event.sessionId)) continue;
    labels.set(event.sessionId, turnOutcomeLabels[event.outcome]);
    expiresAt = event.at + RECENT_TURN_WINDOW_MS;
    if (labels.size === RECENT_TURN_LIMIT) break;
  }
  return { labels, expiresAt };
}
