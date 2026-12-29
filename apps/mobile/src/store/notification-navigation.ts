/**
 * Pure-TS notification navigation coordinator implementing D3 5-level fallback across
 * all 6 target categories (DSH session, DSH pending card, Bot chat/topic/task topic,
 * Bot confirm card, personal group, shared collaboration group).
 *
 * Security invariants:
 *  - Re-checks `isScopeCurrent()` before and after every async adapter call so logout,
 *    account switches, or stale generations drop silently with zero toast/UI mutation.
 *  - Shared collaboration groups (`shared: true`) MUST NEVER open an offline cache,
 *    even if an adapter mistakenly reports `"offline-cache"`.
 *  - Zero React Native imports so `node --test` verifies every branch directly.
 */
import { botTargetKey, groupTargetKey, hostTargetKey } from "./notification-prefs.ts";

export interface DshSessionDestination {
  readonly kind: "dsh-session";
  readonly hostId: string;
  readonly sessionId: string;
}

export interface DshPendingDestination {
  readonly kind: "dsh-pending";
  readonly hostId: string;
  readonly sessionId: string;
  readonly pendingId: string;
  readonly pendingKind: "approval" | "question";
  readonly interactionKey?: string;
  readonly accessRevision?: number;
}

export interface BotChatDestination {
  readonly kind: "bot-chat";
  readonly nodeId: string;
  readonly botId: string;
  readonly threadId?: string;
  readonly taskId?: string;
}

export interface BotConfirmDestination {
  readonly kind: "bot-confirm";
  readonly nodeId: string;
  readonly botId: string;
  readonly confirmId: string;
  readonly threadId?: string;
  readonly taskId?: string;
}

/** Absence of a topic is the legacy list-only path. The screen must not pick a card. */
export interface ApprovalNavigation {
  readonly threadId?: string;
  readonly confirmId: string;
  readonly sequence: number;
  readonly isCurrent: () => boolean;
  readonly finish: (result: "visible" | "unavailable" | "cancelled") => void;
}

/** Keep the event subscription lifetime separate from the visible-card acknowledgement. */
export function approvalNavigation(
  destination: BotConfirmDestination,
  sequence: number,
  isCurrent: () => boolean,
  settle: (result: Parameters<ApprovalNavigation["finish"]>[0]) => void,
): ApprovalNavigation {
  let finished = false;
  return {
    threadId: destination.threadId,
    confirmId: destination.confirmId,
    sequence,
    isCurrent: () => !finished && isCurrent(),
    finish(result) {
      if (finished) return;
      finished = true;
      if (!isCurrent() || (result === "visible" && (!destination.threadId || !destination.confirmId))) {
        settle("cancelled");
      } else settle(result);
    },
  };
}

export interface PersonalGroupDestination {
  readonly kind: "bot-group";
  readonly nodeId: string;
  readonly groupId: string;
  readonly shared: false;
  readonly confirmId?: string;
}

export interface SharedGroupDestination {
  readonly kind: "bot-group";
  readonly nodeId: string;
  readonly groupId: string;
  readonly shared: true;
  readonly confirmId?: string;
}

export type NotificationDestination =
  | DshSessionDestination
  | DshPendingDestination
  | BotChatDestination
  | BotConfirmDestination
  | PersonalGroupDestination
  | SharedGroupDestination;

export interface NotificationToast {
  readonly text: string;
  readonly tone: "info" | "success" | "warn" | "error";
}

export type NotificationNavigationResult =
  | { readonly status: "dropped" }
  | { readonly status: "opened"; readonly toast?: NotificationToast }
  | { readonly status: "fallback-entity"; readonly toast: NotificationToast }
  | { readonly status: "opened-cache"; readonly toast: NotificationToast }
  | { readonly status: "offline-unavailable"; readonly toast: NotificationToast }
  | { readonly status: "denied"; readonly toast: NotificationToast };

export type DshNavigationOutcome =
  | "opened"
  | "pending-settled"
  | "pending-unknown"
  | "pending-expired"
  | "pending-readonly"
  | "pending-unavailable"
  | "session-missing"
  | "offline-cache"
  | "offline-unavailable"
  | "denied"
  | "dropped";

export type BotNavigationOutcome =
  | "opened"
  | "confirm-visible"
  | "confirm-settled"
  | "thread-missing"
  | "offline-cache"
  | "offline-unavailable"
  | "denied"
  | "dropped";

export type BotGroupNavigationOutcome =
  | "opened"
  | "confirm-settled"
  | "offline-cache"
  | "offline-unavailable"
  | "denied"
  | "dropped";

export interface NotificationNavigationAdapters {
  /** Must return `false` if logged out, switched account, or scope/generation invalidated. */
  readonly isScopeCurrent: () => boolean;
  readonly openDshSession: (destination: DshSessionDestination) => Promise<DshNavigationOutcome>;
  readonly openDshPending: (destination: DshPendingDestination) => Promise<DshNavigationOutcome>;
  readonly openBotChat: (destination: BotChatDestination) => Promise<BotNavigationOutcome>;
  readonly openBotConfirm: (destination: BotConfirmDestination) => Promise<BotNavigationOutcome>;
  readonly openBotGroup: (
    destination: PersonalGroupDestination | SharedGroupDestination,
  ) => Promise<BotGroupNavigationOutcome>;
  /** Optional fallback hook to navigate to the host overview when a DSH session is deleted. */
  readonly openDshHostHome?: (hostId: string) => Promise<void> | void;
  /** Optional fallback hook to navigate to the Bot main topic when a specific topic is deleted. */
  readonly openBotMainThread?: (nodeId: string, botId: string) => Promise<void> | void;
  /**
   * Optional offline cache opener for non-shared targets when the primary opener reports
   * `"offline-unavailable"`. Never invoked for shared collaboration groups.
   */
  readonly openOfflineCache?: (
    destination: Exclude<NotificationDestination, SharedGroupDestination>,
  ) => Promise<boolean>;
  /** Optional hook to return to home when entity access is revoked (Level 5). */
  readonly goHome?: () => Promise<void> | void;
  /** Optional toast presenter invoked for non-dropped results that carry a toast. */
  readonly showToast?: (toast: NotificationToast) => void;
  /** Optional callback fired when a target/cache/entity fallback opens successfully. */
  readonly onOpened?: (destination: NotificationDestination, result: NotificationNavigationResult) => void;
}

export const NOTIFICATION_NAV_MESSAGES = {
  dshPendingSettled: "该待审批/提问已处理或过期",
  botConfirmSettled: "该确认卡片已处理或过期",
  dshSessionDeleted: "原会话已删除，已打开对应电脑",
  botThreadDeleted: "原话题已删除，已打开主话题",
  offlineCacheOpened: "当前离线，已打开本机只读缓存",
  offlineNoCache: "当前离线，暂无可用的本机缓存",
  sharedGroupOffline: "节点离线，暂无法查看协作群",
  accessDenied: "当前无权访问该目标",
} as const;

export const pendingOpenMessages = {
  expired: "这笔请求已过期",
  unavailable: "暂时无法核实原请求",
  readonly: "当前没有答复权限",
  unknown: "原请求结果待核实，请勿重复提交",
} as const;

const DROPPED: NotificationNavigationResult = Object.freeze({ status: "dropped" });

export function targetKeyForDestination(destination: NotificationDestination): string {
  switch (destination.kind) {
    case "dsh-session":
    case "dsh-pending":
      return hostTargetKey(destination.hostId);
    case "bot-chat":
    case "bot-confirm":
      return botTargetKey(destination.nodeId, destination.botId);
    case "bot-group":
      return groupTargetKey(destination.nodeId, destination.groupId, destination.shared);
  }
}

function finalize(
  destination: NotificationDestination,
  result: NotificationNavigationResult,
  adapters: NotificationNavigationAdapters,
  confirmVisible = false,
): NotificationNavigationResult {
  if (result.status === "dropped" || !adapters.isScopeCurrent()) {
    return DROPPED;
  }
  const opened = result.status === "opened" || result.status === "opened-cache" || result.status === "fallback-entity";
  if (opened && (destination.kind !== "bot-confirm" || confirmVisible)) {
    try {
      adapters.onOpened?.(destination, result);
    } catch {
      // Keep navigation result intact if observer throws.
    }
  }
  if ("toast" in result && result.toast) {
    try {
      adapters.showToast?.(result.toast);
    } catch {
      // Keep navigation result intact if toast presenter throws.
    }
  }
  return result;
}

async function handleDenied(
  destination: NotificationDestination,
  adapters: NotificationNavigationAdapters,
): Promise<NotificationNavigationResult> {
  if (!adapters.isScopeCurrent()) return DROPPED;
  try {
    await adapters.goHome?.();
  } catch {
    // Still report access denied cleanly.
  }
  if (!adapters.isScopeCurrent()) return DROPPED;
  return finalize(
    destination,
    { status: "denied", toast: { text: NOTIFICATION_NAV_MESSAGES.accessDenied, tone: "warn" } },
    adapters,
  );
}

async function handleOfflineUnavailable(
  destination: NotificationDestination,
  adapters: NotificationNavigationAdapters,
): Promise<NotificationNavigationResult> {
  // Security boundary: shared collaboration groups never have offline caches.
  if (destination.kind === "bot-group" && destination.shared) {
    return finalize(
      destination,
      {
        status: "offline-unavailable",
        toast: { text: NOTIFICATION_NAV_MESSAGES.sharedGroupOffline, tone: "warn" },
      },
      adapters,
    );
  }

  if (adapters.openOfflineCache) {
    let opened = false;
    try {
      opened = await adapters.openOfflineCache(destination);
    } catch {
      opened = false;
    }
    if (!adapters.isScopeCurrent()) return DROPPED;
    if (opened) {
      return finalize(
        destination,
        {
          status: "opened-cache",
          toast: { text: NOTIFICATION_NAV_MESSAGES.offlineCacheOpened, tone: "warn" },
        },
        adapters,
      );
    }
  }

  return finalize(
    destination,
    {
      status: "offline-unavailable",
      toast: { text: NOTIFICATION_NAV_MESSAGES.offlineNoCache, tone: "warn" },
    },
    adapters,
  );
}

/**
 * Executes notification click navigation with D3 5-level fallback:
 *  1. Logged out / account switch / invalidated scope -> `{ status: "dropped" }` (silent).
 *  2. Settled approval/confirm card with valid session/topic -> `{ status: "opened", toast }`.
 *  3. Deleted session/topic with reachable host/Bot entity -> `{ status: "fallback-entity", toast }`.
 *  4. Offline host/personal Bot/personal group -> `{ status: "opened-cache", toast }`;
 *     offline shared group -> `{ status: "offline-unavailable", toast }` (never cached).
 *  5. Entity revoked / removed from group -> `{ status: "denied", toast }` on Home.
 */
export async function executeNotificationNavigation(
  destination: NotificationDestination,
  adapters: NotificationNavigationAdapters,
): Promise<NotificationNavigationResult> {
  // Level 1: pre-flight scope guard.
  if (!adapters.isScopeCurrent()) return DROPPED;

  let outcome: DshNavigationOutcome | BotNavigationOutcome | BotGroupNavigationOutcome;
  try {
    switch (destination.kind) {
      case "dsh-session":
        outcome = await adapters.openDshSession(destination);
        break;
      case "dsh-pending":
        outcome = await adapters.openDshPending(destination);
        break;
      case "bot-chat":
        outcome = await adapters.openBotChat(destination);
        break;
      case "bot-confirm":
        outcome = await adapters.openBotConfirm(destination);
        break;
      case "bot-group":
        outcome = await adapters.openBotGroup(destination);
        break;
    }
  } catch {
    if (!adapters.isScopeCurrent()) return DROPPED;
    return handleDenied(destination, adapters);
  }

  // Level 1: post-flight scope guard (fences late responses after logout / account switch).
  if (!adapters.isScopeCurrent() || outcome === "dropped") {
    return DROPPED;
  }

  switch (outcome) {
    case "confirm-visible":
      if (destination.kind !== "bot-confirm" || !destination.confirmId || !destination.threadId) return DROPPED;
      return finalize(destination, { status: "opened" }, adapters, true);

    case "opened":
      return finalize(destination, { status: "opened" }, adapters);

    case "pending-expired":
    case "pending-unavailable":
    case "pending-unknown":
    case "pending-readonly": {
      const message = outcome === "pending-expired" ? pendingOpenMessages.expired
        : outcome === "pending-unavailable" ? pendingOpenMessages.unavailable
        : outcome === "pending-readonly" ? pendingOpenMessages.readonly : pendingOpenMessages.unknown;
      return finalize(destination, { status: "opened", toast: { text: message, tone: "warn" } }, adapters);
    }

    // Level 2: pending approval/question or confirm card already settled, parent chat still valid.
    case "pending-settled":
      return finalize(
        destination,
        {
          status: "opened",
          toast: { text: NOTIFICATION_NAV_MESSAGES.dshPendingSettled, tone: "info" },
        },
        adapters,
      );

    case "confirm-settled":
      return finalize(
        destination,
        {
          status: "opened",
          toast: { text: NOTIFICATION_NAV_MESSAGES.botConfirmSettled, tone: "info" },
        },
        adapters,
      );

    // Level 3: single session/topic deleted, parent entity remains usable.
    case "session-missing": {
      if (destination.kind === "dsh-session" || destination.kind === "dsh-pending") {
        try {
          await adapters.openDshHostHome?.(destination.hostId);
        } catch {
          return handleDenied(destination, adapters);
        }
        if (!adapters.isScopeCurrent()) return DROPPED;
        return finalize(
          destination,
          {
            status: "fallback-entity",
            toast: { text: NOTIFICATION_NAV_MESSAGES.dshSessionDeleted, tone: "info" },
          },
          adapters,
        );
      }
      return handleDenied(destination, adapters);
    }

    case "thread-missing": {
      if (destination.kind === "bot-chat" || destination.kind === "bot-confirm") {
        try {
          await adapters.openBotMainThread?.(destination.nodeId, destination.botId);
        } catch {
          return handleDenied(destination, adapters);
        }
        if (!adapters.isScopeCurrent()) return DROPPED;
        return finalize(
          destination,
          {
            status: "fallback-entity",
            toast: { text: NOTIFICATION_NAV_MESSAGES.botThreadDeleted, tone: "info" },
          },
          adapters,
        );
      }
      return handleDenied(destination, adapters);
    }

    // Level 4: offline cache (strictly forbidden for shared collaboration groups).
    case "offline-cache":
      if (destination.kind === "bot-group" && destination.shared) {
        return finalize(
          destination,
          {
            status: "offline-unavailable",
            toast: { text: NOTIFICATION_NAV_MESSAGES.sharedGroupOffline, tone: "warn" },
          },
          adapters,
        );
      }
      return finalize(
        destination,
        {
          status: "opened-cache",
          toast: { text: NOTIFICATION_NAV_MESSAGES.offlineCacheOpened, tone: "warn" },
        },
        adapters,
      );

    case "offline-unavailable":
      return handleOfflineUnavailable(destination, adapters);

    // Level 5: entity revoked or user removed from group.
    case "denied":
      return handleDenied(destination, adapters);
  }
}

function isNonEmptyBoundedCoord(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);
}

/** Validates an event-stream native notification tap destination before JS navigation. */
export function parseEventNotificationDestination(raw: unknown): NotificationDestination | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  switch (obj.kind) {
    case "dsh-session":
      if (!isNonEmptyBoundedCoord(obj.hostId) || !isNonEmptyBoundedCoord(obj.sessionId)) return null;
      return { kind: "dsh-session", hostId: obj.hostId, sessionId: obj.sessionId };
    case "dsh-pending":
      if (
        !isNonEmptyBoundedCoord(obj.hostId) ||
        !isNonEmptyBoundedCoord(obj.sessionId) ||
        !isNonEmptyBoundedCoord(obj.pendingId) ||
        (obj.pendingKind !== "approval" && obj.pendingKind !== "question")
      ) return null;
      return {
        kind: "dsh-pending",
        hostId: obj.hostId,
        sessionId: obj.sessionId,
        pendingId: obj.pendingId,
        pendingKind: obj.pendingKind,
      };
    case "bot-chat":
      if (!isNonEmptyBoundedCoord(obj.nodeId) || !isNonEmptyBoundedCoord(obj.botId)) return null;
      if (obj.threadId !== undefined && !isNonEmptyBoundedCoord(obj.threadId)) return null;
      return {
        kind: "bot-chat",
        nodeId: obj.nodeId,
        botId: obj.botId,
        ...(obj.threadId !== undefined ? { threadId: obj.threadId } : {}),
      };
    case "bot-confirm":
      if (!isNonEmptyBoundedCoord(obj.nodeId) || !isNonEmptyBoundedCoord(obj.botId) || !isNonEmptyBoundedCoord(obj.confirmId)) return null;
      if (obj.threadId !== undefined && !isNonEmptyBoundedCoord(obj.threadId)) return null;
      return {
        kind: "bot-confirm",
        nodeId: obj.nodeId,
        botId: obj.botId,
        confirmId: obj.confirmId,
        ...(obj.threadId !== undefined ? { threadId: obj.threadId } : {}),
      };
    case "bot-group":
      if (!isNonEmptyBoundedCoord(obj.nodeId) || !isNonEmptyBoundedCoord(obj.groupId) || typeof obj.shared !== "boolean") return null;
      if (obj.confirmId !== undefined && (obj.shared || !isNonEmptyBoundedCoord(obj.confirmId))) return null;
      return {
        kind: "bot-group",
        nodeId: obj.nodeId,
        groupId: obj.groupId,
        shared: obj.shared,
        ...(obj.confirmId !== undefined ? { confirmId: obj.confirmId } : {}),
      };
    default:
      return null;
  }
}
