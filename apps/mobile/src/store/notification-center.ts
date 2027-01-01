/**
 * Unified pure-TS notification hub (CET-19: D1, D2, D4, D6 replay aggregation).
 *
 * Implements the 6-step decision pipeline:
 *  1. Deduplication (605s in-memory sliding window + optional native `claimEventId`).
 *  2. Exact active-surface suppression when foregrounded (same Bot different topic pops!).
 *  3. Silent handling for `bot/task-milestone` (no banner, no sound/alert, no unread bump).
 *  4. Unread accounting (`prefs.recordUnread`), revocation (`revoke`), and surface auto-read.
 *  5. Replay silence & urgent aggregation (`ingestReplayBatch` / `replay: true`).
 *  6. DND evaluation & routing (foreground banner folding by `targetKey` or background alert).
 *
 * Security invariants:
 *  - Zero message-body ingestion or concatenation; `formatDesensitizedNotification` accepts
 *    only `(privacyMode, sourceLabel, kind)` and emits bounded, control-stripped text.
 *  - Zero React Native imports so `node --test` exercises every path directly.
 */
import type { NotificationDestination } from "./notification-navigation.ts";
import {
  botTargetKey,
  evaluateDndDecision,
  groupTargetKey,
  hostTargetKey,
  type NotificationDndReason,
  type NotificationPrefsStore,
  type NotificationPrivacyMode,
} from "./notification-prefs.ts";

export const NOTIFICATION_DEDUP_WINDOW_MS = 605_000;
export const NOTIFICATION_DEDUP_MAX_SIZE = 2_048;
export const NOTIFICATION_MAX_BANNERS = 20;
export const NOTIFICATION_MAX_SOURCE_LABEL_CHARS = 64;

const HIDDEN_PRESENTATION: DesensitizedNotificationPresentation = Object.freeze({
  title: "Cetus",
  body: "有一条新通知",
  kindLabel: "新通知",
  conceal: true,
});

const STRIP_CONTROL_AND_BIDI_RE = /[\p{Cc}\p{Cf}\p{Cs}]/gu;
const LINE_BREAK_OR_TAB_RE = /[\r\n\t]+/g;
const MULTI_SPACE_RE = / {2,}/g;

export type NotificationDomain = "dsh" | "bot" | "bot-group";

export type NotificationKind =
  | "approval"
  | "question"
  | "turn-result"
  | "bot/turn-ended"
  | "bot/confirm-request"
  | "bot/schedule-fired"
  | "bot/task-milestone"
  | "bot/task-attention"
  | "bot/task-result"
  | "bot/group-message"
  | "bot/group-mention"
  | "bot/group-confirm-request";

export type ActiveSurface =
  | { readonly kind: "home" }
  | { readonly kind: "dsh"; readonly hostId: string; readonly sessionId: string }
  | { readonly kind: "bot"; readonly nodeId: string; readonly botId: string; readonly threadId?: string }
  | { readonly kind: "bot-group"; readonly nodeId: string; readonly groupId: string; readonly shared: boolean }
  | { readonly kind: "other" };

export type NotificationSignalSource = "app-events" | "bot-ws" | "dsh-ws" | "fcm";

export interface NotificationSignal {
  readonly eventId: string;
  readonly domain: NotificationDomain;
  readonly kind: NotificationKind;
  readonly targetKey: string;
  readonly sourceLabel: string;
  readonly urgent: boolean;
  readonly occurredAt: number;
  readonly expiresAt?: number;
  readonly replay?: boolean;
  readonly mentioned?: boolean;
  readonly seq?: number;
  readonly source?: NotificationSignalSource;
  /** Only set by the authenticated, negotiated private card WS path. */
  readonly privateApproval?: true;
  /** True when native Kotlin already claimed `eventId` in its 605s ledger before emitting foreground FCM. */
  readonly alreadyClaimedByNative?: true;
  readonly destination: NotificationDestination;
}

export interface NotificationBannerItem {
  readonly id: string;
  readonly eventId: string;
  readonly targetKey: string;
  readonly domain: NotificationDomain;
  readonly kind: NotificationKind;
  readonly urgent: boolean;
  readonly title: string;
  readonly subtitle: string;
  readonly kindLabel: string;
  readonly count: number;
  readonly occurredAt: number;
  readonly expiresAt?: number;
  readonly destination: NotificationDestination;
  readonly aggregated?: boolean;
}

export interface DesensitizedNotificationPresentation {
  readonly title: string;
  readonly body: string;
  readonly kindLabel: string;
  readonly conceal: boolean;
}

export interface NotificationCenterSnapshot {
  readonly banners: readonly NotificationBannerItem[];
  readonly activeSurface: ActiveSurface;
  readonly appForeground: boolean;
}

export type IngestResult =
  | { readonly action: "dropped"; readonly reason: "invalid" | "duplicate" }
  | { readonly action: "suppressed"; readonly reason: "active-surface" }
  | { readonly action: "silent"; readonly reason: "silent-kind" }
  | { readonly action: "replayed"; readonly muted: boolean; readonly reason?: NotificationDndReason }
  | { readonly action: "muted"; readonly reason?: NotificationDndReason }
  | { readonly action: "banner"; readonly banner: NotificationBannerItem }
  | { readonly action: "background-alert"; readonly presentation: DesensitizedNotificationPresentation };

export interface ReplayBatchResult {
  readonly total: number;
  readonly duplicates: number;
  readonly suppressed: number;
  readonly silent: number;
  readonly unreadAdded: number;
  readonly aggregatedCount: number;
  readonly banner: NotificationBannerItem | null;
}

export interface BackgroundAlertMeta {
  readonly aggregated?: boolean;
  readonly aggregatedCount?: number;
  readonly silent?: boolean;
}

export interface NotificationCenterOptions {
  readonly prefs: NotificationPrefsStore;
  readonly now?: () => number;
  readonly dedupWindowMs?: number;
  readonly maxDedupEntries?: number;
  readonly maxBanners?: number;
  /** Optional native atomic deduplication hook (e.g. `CetusPushNotifications.claimOnlineEvent`). */
  readonly claimEventId?: (eventId: string, targetKey?: string) => boolean;
  readonly cancelBackgroundAlert?: (eventId: string, targetKey: string) => Promise<boolean>;
  /** Optional background alert sink invoked with desensitized presentation only. */
  readonly onBackgroundAlert?: (
    presentation: DesensitizedNotificationPresentation,
    signal: NotificationSignal,
    meta?: BackgroundAlertMeta,
  ) => void;
  readonly initialAppForeground?: boolean;
  readonly initialActiveSurface?: ActiveSurface;
}

export interface NotificationCenter {
  subscribe(listener: () => void): () => void;
  getSnapshot(): NotificationCenterSnapshot;
  /** Called before routing. Failed locations stay unread until the user leaves the Bot. */
  deferApprovalRead(targetKey: string): void;
  setActiveSurface(surface: ActiveSurface): void;
  setAppForeground(foreground: boolean): void;
  ingest(signal: NotificationSignal): IngestResult;
  ingestReplayBatch(signals: readonly NotificationSignal[]): ReplayBatchResult;
  revoke(eventId: string, targetKey?: string): boolean;
  isRevoked(eventId: string, targetKey: string): boolean;
  dismissBanner(id: string): void;
  dismissTargetBanners(targetKey: string): void;
  clearAll(): void;
}

const KIND_LABELS: Readonly<Record<NotificationKind, string>> = Object.freeze({
  approval: "待审批",
  question: "有新提问",
  "turn-result": "回复已完成",
  "bot/turn-ended": "回复已完成",
  "bot/confirm-request": "待确认操作",
  "bot/schedule-fired": "定时简报",
  "bot/task-milestone": "任务进展",
  "bot/task-attention": "任务需要关注",
  "bot/task-result": "任务有新结果",
  "bot/group-message": "群聊新消息",
  "bot/group-mention": "有人 @ 了你",
  "bot/group-confirm-request": "待确认操作",
});

function sanitizeSourceLabel(raw: string): string {
  if (typeof raw !== "string") return "Cetus";
  const cleaned = raw
    .replace(LINE_BREAK_OR_TAB_RE, " ")
    .replace(STRIP_CONTROL_AND_BIDI_RE, "")
    .replace(MULTI_SPACE_RE, " ")
    .trim();
  if (!cleaned) return "Cetus";
  const codePoints = Array.from(cleaned);
  if (codePoints.length <= NOTIFICATION_MAX_SOURCE_LABEL_CHARS) return cleaned;
  return codePoints.slice(0, NOTIFICATION_MAX_SOURCE_LABEL_CHARS).join("").trimEnd() || "Cetus";
}

/**
 * Formats a zero-body notification presentation according to privacy mode (D2):
 *  - `"hidden"`: fixed generic text (`Cetus` / `有一条新通知`, `conceal: true`).
 *  - `"source"`: sanitized source label (<= 64 chars, control/bidi stripped) + enum kind label.
 */
export function formatDesensitizedNotification(
  privacyMode: NotificationPrivacyMode,
  sourceLabel: string,
  kind: NotificationKind,
): DesensitizedNotificationPresentation {
  if (privacyMode === "hidden") {
    return HIDDEN_PRESENTATION;
  }
  const title = sanitizeSourceLabel(sourceLabel);
  const kindLabel = Object.prototype.hasOwnProperty.call(KIND_LABELS, kind)
    ? KIND_LABELS[kind]
    : "新通知";
  return {
    title,
    body: kindLabel,
    kindLabel,
    conceal: false,
  };
}

function formatAggregatedPresentation(
  privacyMode: NotificationPrivacyMode,
  count: number,
): DesensitizedNotificationPresentation {
  if (privacyMode === "hidden") {
    return HIDDEN_PRESENTATION;
  }
  return {
    title: `有 ${count} 项待审批/确认待处理`,
    body: "点击查看待处理事项",
    kindLabel: "待处理",
    conceal: false,
  };
}

function surfaceTargetKey(surface: ActiveSurface): string | null {
  switch (surface.kind) {
    case "dsh":
      return hostTargetKey(surface.hostId);
    case "bot":
      return botTargetKey(surface.nodeId, surface.botId);
    case "bot-group":
      return groupTargetKey(surface.nodeId, surface.groupId, surface.shared);
    case "home":
    case "other":
      return null;
  }
}

function matchesActiveSurface(surface: ActiveSurface, destination: NotificationDestination): boolean {
  switch (surface.kind) {
    case "dsh":
      return (
        (destination.kind === "dsh-session" || destination.kind === "dsh-pending")
        && surface.hostId === destination.hostId
        && surface.sessionId === destination.sessionId
      );
    case "bot":
      return (
        (destination.kind === "bot-chat" || destination.kind === "bot-confirm")
        && surface.nodeId === destination.nodeId
        && surface.botId === destination.botId
        && surface.threadId === destination.threadId
      );
    case "bot-group":
      return (
        destination.kind === "bot-group"
        && surface.nodeId === destination.nodeId
        && surface.groupId === destination.groupId
        && surface.shared === destination.shared
      );
    case "home":
    case "other":
      return false;
  }
}

function isSilentKind(kind: NotificationKind): boolean {
  return kind === "bot/task-milestone";
}

interface TrackedBanner {
  item: NotificationBannerItem;
  signals: NotificationSignal[];
}

export function createNotificationCenter(options: NotificationCenterOptions): NotificationCenter {
  const { prefs, claimEventId, onBackgroundAlert } = options;
  const now = options.now ?? Date.now;
  const dedupWindowMs = options.dedupWindowMs ?? NOTIFICATION_DEDUP_WINDOW_MS;
  const maxDedupEntries = options.maxDedupEntries ?? NOTIFICATION_DEDUP_MAX_SIZE;
  const maxBanners = options.maxBanners ?? NOTIFICATION_MAX_BANNERS;

  const listeners = new Set<() => void>();
  const seenEvents = new Map<string, number>();
  // A close can arrive before either delivery path, or while a replay batch is buffered.
  const revoked = new Set<string>();
  const revokeKey = (eventId: string, targetKey = "") => `${targetKey}\0${eventId}`;
  const isRevoked = (eventId: string, targetKey: string) => revoked.has(revokeKey(eventId, targetKey))
    || revoked.has(revokeKey(eventId));
  const backgroundBatches = new Set<NotificationSignal[]>();
  const activeUrgentEvents = new Map<string, string>();
  let trackedBanners: TrackedBanner[] = [];
  let deferredKey: string | undefined;
  let activeSurface: ActiveSurface = options.initialActiveSurface ?? { kind: "other" };
  let appForeground = options.initialAppForeground ?? true;

  let snapshot: NotificationCenterSnapshot = {
    banners: [],
    activeSurface,
    appForeground,
  };

  const emit = () => {
    snapshot = {
      banners: trackedBanners.map((entry) => entry.item),
      activeSurface,
      appForeground,
    };
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Keep listeners isolated.
      }
    }
  };

  const pruneSeenEvents = (nowMs: number): void => {
    for (const [eventId, seenAt] of seenEvents) {
      if (nowMs - seenAt > dedupWindowMs) {
        seenEvents.delete(eventId);
        activeUrgentEvents.delete(eventId);
      } else {
        // Map preserves insertion order; stop once we hit an unexpired entry if monotonic.
        break;
      }
    }
    while (seenEvents.size > maxDedupEntries) {
      const oldest = seenEvents.keys().next().value;
      if (oldest === undefined) break;
      seenEvents.delete(oldest);
      activeUrgentEvents.delete(oldest);
    }
  };

  const tryClaimEventId = (eventId: string, nowMs: number, targetKey?: string, skipNativeClaim?: boolean): boolean => {
    if (typeof eventId !== "string" || eventId.trim().length === 0) return false;
    pruneSeenEvents(nowMs);
    if (seenEvents.has(eventId)) return false;
    if (claimEventId && !skipNativeClaim) {
      let allowed = true;
      try {
        allowed = claimEventId(eventId, targetKey);
      } catch {
        allowed = true;
      }
      if (!allowed) {
        seenEvents.set(eventId, nowMs);
        pruneSeenEvents(nowMs);
        return false;
      }
    }
    seenEvents.set(eventId, nowMs);
    pruneSeenEvents(nowMs);
    return true;
  };

  const forgetUrgentByTarget = (targetKey: string): void => {
    for (const [eventId, recordedTarget] of activeUrgentEvents) {
      if (recordedTarget === targetKey) {
        activeUrgentEvents.delete(eventId);
      }
    }
  };

  const clearTargetBannersInternal = (targetKey: string): boolean => {
    const before = trackedBanners.length;
    trackedBanners = trackedBanners.filter((entry) => entry.item.targetKey !== targetKey);
    forgetUrgentByTarget(targetKey);
    return trackedBanners.length !== before;
  };

  const clearMatchingSurfaceOnForeground = (nowMs: number, resuming = false): void => {
    if (!appForeground) return;
    const targetKey = surfaceTargetKey(activeSurface);
    if (!targetKey || targetKey === deferredKey) return;
    // Native tap resolution can finish after AppState's foreground callback.
    if (resuming && activeSurface.kind === "bot" && (prefs.getSnapshot().unread[targetKey]?.urgentCount ?? 0) > 0) return;
    clearTargetBannersInternal(targetKey);
    prefs.markRead(targetKey, { at: nowMs });
  };

  const capBannerQueue = (): void => {
    while (trackedBanners.length > maxBanners) {
      let dropIdx = -1;
      for (let i = trackedBanners.length - 1; i >= 0; i--) {
        if (!trackedBanners[i]!.item.urgent) {
          dropIdx = i;
          break;
        }
      }
      if (dropIdx < 0) dropIdx = trackedBanners.length - 1;
      trackedBanners.splice(dropIdx, 1);
    }
  };

  const pushOrFoldBanner = (
    signal: NotificationSignal,
    presentation: DesensitizedNotificationPresentation,
  ): NotificationBannerItem => {
    const existingIdx = trackedBanners.findIndex(
      (entry) => !entry.item.aggregated && entry.item.targetKey === signal.targetKey,
    );
    if (existingIdx >= 0) {
      const existing = trackedBanners[existingIdx]!;
      const keepUrgentMeta = existing.item.urgent && !signal.urgent;
      const merged: NotificationBannerItem = {
        id: existing.item.id,
        eventId: keepUrgentMeta ? existing.item.eventId : signal.eventId,
        targetKey: signal.targetKey,
        domain: keepUrgentMeta ? existing.item.domain : signal.domain,
        kind: keepUrgentMeta ? existing.item.kind : signal.kind,
        urgent: existing.item.urgent || signal.urgent,
        title: presentation.title,
        subtitle: keepUrgentMeta ? existing.item.subtitle : presentation.body,
        kindLabel: keepUrgentMeta ? existing.item.kindLabel : presentation.kindLabel,
        count: existing.item.count + 1,
        occurredAt: Math.max(existing.item.occurredAt, signal.occurredAt),
        expiresAt: keepUrgentMeta ? existing.item.expiresAt : signal.expiresAt,
        destination: keepUrgentMeta ? existing.item.destination : signal.destination,
      };
      trackedBanners.splice(existingIdx, 1);
      trackedBanners.unshift({ item: merged, signals: [...existing.signals, signal] });
      capBannerQueue();
      emit();
      return merged;
    }

    const item: NotificationBannerItem = {
      id: signal.eventId,
      eventId: signal.eventId,
      targetKey: signal.targetKey,
      domain: signal.domain,
      kind: signal.kind,
      urgent: signal.urgent,
      title: presentation.title,
      subtitle: presentation.body,
      kindLabel: presentation.kindLabel,
      count: 1,
      occurredAt: signal.occurredAt,
      expiresAt: signal.expiresAt,
      destination: signal.destination,
    };
    trackedBanners.unshift({ item, signals: [signal] });
    capBannerQueue();
    emit();
    return item;
  };

  const pushAggregatedBanner = (
    candidates: readonly NotificationSignal[],
    presentation: DesensitizedNotificationPresentation,
  ): NotificationBannerItem => {
    const first = candidates[0]!;
    const latestOccurredAt = candidates.reduce((max, item) => Math.max(max, item.occurredAt), first.occurredAt);
    const aggId = `agg:${first.eventId}`;
    const item: NotificationBannerItem = {
      id: aggId,
      eventId: first.eventId,
      targetKey: first.targetKey,
      domain: first.domain,
      kind: first.kind,
      urgent: true,
      title: presentation.title,
      subtitle: presentation.body,
      kindLabel: presentation.kindLabel,
      count: candidates.length,
      occurredAt: latestOccurredAt,
      expiresAt: first.expiresAt,
      destination: first.destination,
      aggregated: true,
    };
    trackedBanners.unshift({ item, signals: [...candidates] });
    capBannerQueue();
    emit();
    return item;
  };

  const notifyBackgroundAlert = (
    presentation: DesensitizedNotificationPresentation,
    signal: NotificationSignal,
    meta?: BackgroundAlertMeta,
  ): void => {
    if (!onBackgroundAlert) return;
    try {
      onBackgroundAlert(presentation, signal, meta);
    } catch {
      // Keep notification center state isolated from alert sink errors.
    }
  };

  const processSignalSteps1To4 = (
    signal: NotificationSignal,
    nowMs: number,
  ):
    | { readonly passed: false; readonly result: IngestResult }
    | { readonly passed: true } => {
    // Step 1: validate + deduplicate (605s sliding window + optional native ledger).
    if (typeof signal.eventId !== "string" || signal.eventId.trim().length === 0) {
      return { passed: false, result: { action: "dropped", reason: "invalid" } };
    }
    if (isRevoked(signal.eventId, signal.targetKey)) {
      return { passed: false, result: { action: "dropped", reason: "duplicate" } };
    }
    if (!tryClaimEventId(signal.eventId, nowMs, signal.targetKey, signal.alreadyClaimedByNative)) {
      // Foreground FCM carries only the Bot key. Enrich its existing banner when the
      // authenticated WS event arrives second, without a second alert or unread bump.
      if (signal.destination.kind === "bot-confirm" && signal.destination.threadId) {
        const existing = trackedBanners.find(entry => entry.item.eventId === signal.eventId
          && entry.item.targetKey === signal.targetKey && entry.item.kind === "bot/confirm-request"
          && entry.item.destination.kind === "bot-chat");
        if (existing) {
          existing.item = { ...existing.item, destination: signal.destination, expiresAt: signal.expiresAt ?? existing.item.expiresAt };
          existing.signals = existing.signals.map(item => item.eventId === signal.eventId ? signal : item);
          emit();
        }
      }
      return { passed: false, result: { action: "dropped", reason: "duplicate" } };
    }

    // Step 2: exact same-surface suppression when App is in the foreground.
    if (appForeground && matchesActiveSurface(activeSurface, signal.destination)) {
      return { passed: false, result: { action: "suppressed", reason: "active-surface" } };
    }

    // Step 3: silent kinds never pop banners, trigger background alerts, or bump unread.
    if (isSilentKind(signal.kind)) {
      return { passed: false, result: { action: "silent", reason: "silent-kind" } };
    }

    // Step 4: unread accumulation (and track active urgent event for exact revoke decrement).
    prefs.recordUnread(signal.targetKey, {
      urgent: signal.urgent,
      at: signal.occurredAt,
      ...(signal.seq !== undefined ? { seq: signal.seq } : {}),
    });
    if (signal.urgent) {
      activeUrgentEvents.set(signal.eventId, signal.targetKey);
    }

    return { passed: true };
  };

  const ingest = (signal: NotificationSignal): IngestResult => {
    const nowMs = now();
    const pre = processSignalSteps1To4(signal, nowMs);
    if (!pre.passed) return pre.result;

    const currentPrefs = prefs.getSnapshot();
    const dnd = evaluateDndDecision(currentPrefs, signal.targetKey, {
      urgent: signal.urgent,
      mentioned: signal.mentioned,
      now: nowMs,
    });

    // Step 5: single replay events only accumulate unread silently.
    if (signal.replay === true) {
      return {
        action: "replayed",
        muted: dnd.muted,
        ...(dnd.reason ? { reason: dnd.reason } : {}),
      };
    }

    // Step 6: DND gate + foreground/background routing.
    if (dnd.muted) {
      return {
        action: "muted",
        ...(dnd.reason ? { reason: dnd.reason } : {}),
      };
    }

    const presentation = formatDesensitizedNotification(
      currentPrefs.privacyMode,
      signal.sourceLabel,
      signal.kind,
    );

    if (appForeground) {
      const banner = pushOrFoldBanner(signal, presentation);
      return { action: "banner", banner };
    }

    notifyBackgroundAlert(presentation, signal);
    return { action: "background-alert", presentation };
  };

  const ingestReplayBatch = (signals: readonly NotificationSignal[]): ReplayBatchResult => {
    const nowMs = now();
    let duplicates = 0;
    let suppressed = 0;
    let silent = 0;
    let unreadAdded = 0;
    const urgentCandidates: NotificationSignal[] = [];

    for (const rawSignal of signals) {
      const signal: NotificationSignal = rawSignal.replay === true ? rawSignal : { ...rawSignal, replay: true };
      const pre = processSignalSteps1To4(signal, nowMs);
      if (!pre.passed) {
        if (pre.result.action === "dropped" && pre.result.reason === "duplicate") duplicates++;
        else if (pre.result.action === "suppressed") suppressed++;
        else if (pre.result.action === "silent") silent++;
        continue;
      }

      unreadAdded++;
      if (!signal.urgent) continue;
      if (signal.expiresAt !== undefined && signal.expiresAt <= nowMs) continue;

      const dnd = evaluateDndDecision(prefs.getSnapshot(), signal.targetKey, {
        urgent: true,
        mentioned: signal.mentioned,
        now: nowMs,
      });
      if (dnd.muted) continue;

      urgentCandidates.push(signal);
    }

    let banner: NotificationBannerItem | null = null;
    if (urgentCandidates.length > 0) {
      const privacyMode = prefs.getSnapshot().privacyMode;
      const presentation = formatAggregatedPresentation(privacyMode, urgentCandidates.length);
      if (appForeground) {
        banner = pushAggregatedBanner(urgentCandidates, presentation);
      } else {
        if (options.cancelBackgroundAlert && urgentCandidates.length > 1) {
          backgroundBatches.add(urgentCandidates);
          if (backgroundBatches.size > maxBanners) backgroundBatches.delete(backgroundBatches.values().next().value!);
        }
        notifyBackgroundAlert(presentation, urgentCandidates[0]!, {
          aggregated: true,
          aggregatedCount: urgentCandidates.length,
        });
      }
    }

    return {
      total: signals.length,
      duplicates,
      suppressed,
      silent,
      unreadAdded,
      aggregatedCount: urgentCandidates.length,
      banner,
    };
  };

  const cancelAlert = async (eventId: string, targetKey: string): Promise<void> => {
    if (!options.cancelBackgroundAlert) return;
    const batch = [...backgroundBatches].find(items => items.some(s => s.eventId === eventId && s.targetKey === targetKey));
    // A replay has one system entry. Replace it silently only if it was still on screen.
    const previous = batch?.[0];
    if (batch) backgroundBatches.delete(batch);
    const scope = prefs.getSnapshot().scope;
    const cancelled = await options.cancelBackgroundAlert(previous?.eventId ?? eventId, previous?.targetKey ?? targetKey);
    if (!batch || !cancelled || scope !== prefs.getSnapshot().scope || appForeground) return;
    const current = prefs.getSnapshot();
    const nowMs = now();
    const remaining = batch.filter(s => !isRevoked(s.eventId, s.targetKey) && (s.expiresAt ?? Infinity) > nowMs
      && !evaluateDndDecision(current, s.targetKey, { urgent: true, mentioned: s.mentioned, now: nowMs }).muted);
    if (!remaining.length) return;
    if (remaining.length > 1) backgroundBatches.add(remaining);
    notifyBackgroundAlert(formatAggregatedPresentation(current.privacyMode, remaining.length), remaining[0]!, {
      aggregated: true, aggregatedCount: remaining.length, silent: true,
    });
  };

  const revoke = (eventId: string, targetKey?: string): boolean => {
    if (typeof eventId !== "string" || eventId.length === 0) return false;
    const trackedUrgentTarget = activeUrgentEvents.get(eventId);
    if (targetKey && trackedUrgentTarget && trackedUrgentTarget !== targetKey) return false;
    const target = targetKey ?? trackedUrgentTarget;
    if (isRevoked(eventId, target ?? "")) return false;
    revoked.add(revokeKey(eventId, target));
    if (revoked.size > maxDedupEntries) revoked.delete(revoked.keys().next().value!);
    if (target) void cancelAlert(eventId, target).catch(() => undefined);
    let changed = false;
    if (trackedUrgentTarget !== undefined) {
      activeUrgentEvents.delete(eventId);
      prefs.decrementUrgent(targetKey ?? trackedUrgentTarget);
      changed = true;
    }

    const nextBanners: TrackedBanner[] = [];
    for (const entry of trackedBanners) {
      const matchIndex = entry.signals.findIndex(signal => signal.eventId === eventId && (!target || signal.targetKey === target));
      if (matchIndex < 0) {
        nextBanners.push(entry);
        continue;
      }
      changed = true;
      const remaining = entry.signals.filter((signal) => signal.eventId !== eventId);
      if (remaining.length === 0) continue;

      if (entry.item.aggregated) {
        const privacyMode = prefs.getSnapshot().privacyMode;
        const presentation = formatAggregatedPresentation(privacyMode, remaining.length);
        const first = remaining[0]!;
        const latestOccurredAt = remaining.reduce((max, item) => Math.max(max, item.occurredAt), first.occurredAt);
        nextBanners.push({
          signals: remaining,
          item: {
            id: entry.item.id,
            eventId: first.eventId,
            targetKey: first.targetKey,
            domain: first.domain,
            kind: first.kind,
            urgent: true,
            title: presentation.title,
            subtitle: presentation.body,
            kindLabel: presentation.kindLabel,
            count: remaining.length,
            occurredAt: latestOccurredAt,
            expiresAt: first.expiresAt,
            destination: first.destination,
            aggregated: true,
          },
        });
      } else {
        const privacyMode = prefs.getSnapshot().privacyMode;
        const representative = remaining.find((s) => s.urgent) ?? remaining[remaining.length - 1]!;
        const latest = remaining[remaining.length - 1]!;
        const presentation = formatDesensitizedNotification(
          privacyMode,
          latest.sourceLabel,
          representative.kind,
        );
        nextBanners.push({
          signals: remaining,
          item: {
            id: entry.item.id,
            eventId: representative.eventId,
            targetKey: representative.targetKey,
            domain: representative.domain,
            kind: representative.kind,
            urgent: remaining.some((s) => s.urgent),
            title: presentation.title,
            subtitle: presentation.body,
            kindLabel: presentation.kindLabel,
            count: remaining.length,
            occurredAt: remaining.reduce((max, item) => Math.max(max, item.occurredAt), remaining[0]!.occurredAt),
            expiresAt: representative.expiresAt,
            destination: representative.destination,
          },
        });
      }
    }

    trackedBanners = nextBanners;
    emit();
    return changed;
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
    deferApprovalRead(targetKey) {
      deferredKey = targetKey;
    },
    setActiveSurface(surface) {
      if (deferredKey && surfaceTargetKey(activeSurface) === deferredKey && surfaceTargetKey(surface) !== deferredKey) {
        deferredKey = undefined;
      }
      activeSurface = surface;
      clearMatchingSurfaceOnForeground(now());
      emit();
    },
    setAppForeground(foreground) {
      appForeground = foreground;
      if (foreground) {
        clearMatchingSurfaceOnForeground(now(), true);
      }
      emit();
    },
    ingest,
    ingestReplayBatch,
    revoke,
    isRevoked,
    dismissBanner(id) {
      const next = trackedBanners.filter((entry) => entry.item.id !== id);
      if (next.length !== trackedBanners.length) {
        trackedBanners = next;
        emit();
      }
    },
    dismissTargetBanners(targetKey) {
      if (deferredKey === targetKey) deferredKey = undefined;
      if (clearTargetBannersInternal(targetKey)) {
        emit();
      }
    },
    clearAll() {
      deferredKey = undefined;
      seenEvents.clear();
      revoked.clear();
      backgroundBatches.clear();
      activeUrgentEvents.clear();
      trackedBanners = [];
      emit();
    },
  };
}
