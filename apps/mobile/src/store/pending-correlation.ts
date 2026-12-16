/**
 * Pure-TS pending interaction correlation and zero-content notification deduplication (P4-B).
 *
 * Security & architecture invariants:
 * - Zero React Native imports so `node --test` verifies every branch directly.
 * - Bot task hints NEVER answer approvals or questions over `/bot/v1` or `/mobile/bot-v2`:
 *   correlation only verifies a live, online, non-expired `/mobile/v3` `PendingItem`
 *   using the host-minted `interactionKey` (never guessing by `sessionId` alone).
 * - Notification deduplication stores ONLY canonical zero-content keys
 *   (`pendingInteractionNotificationKey(hostId, sessionId, interactionKey)`) — never
 *   prompts, tool names, command text, diffs, or option labels.
 */
import {
  CAP_PENDING_INTERACTION_KEY,
  pendingInteractionNotificationKey,
  type BotTaskPendingHintState,
  type BotTaskPendingHintView,
  type PendingItem,
} from "@dsh-mobile/protocol";
import { pendingKey, type PendingSettlementRecord, type PendingSettlementStatus } from "./platform-business/types.ts";

export interface CorrelateTaskPendingHintInput {
  readonly hostId: string;
  readonly sessionId: string;
  readonly hint: BotTaskPendingHintView;
  readonly hostConnected: boolean;
  readonly hostCaps: readonly string[];
  readonly pendingItems: readonly PendingItem[];
  readonly settlements: Readonly<Record<string, PendingSettlementRecord>>;
  readonly now: number;
  /** Optional currently connected host ID to enforce strict host isolation across Mac/Windows hosts. */
  readonly connectedHostId?: string;
}

export type TaskPendingCorrelationResult =
  | { readonly status: "offline"; readonly reason: string }
  | { readonly status: "old_host_fallback"; readonly reason: string }
  | { readonly status: "settled"; readonly settlement: PendingSettlementRecord; readonly reason: string }
  | {
      readonly status: "closed";
      readonly state: Exclude<BotTaskPendingHintState, "open" | "continued">;
      readonly reason: string;
    }
  | { readonly status: "expired"; readonly reason: string }
  | { readonly status: "stale"; readonly reason: string }
  | { readonly status: "matched"; readonly item: PendingItem }
  | { readonly status: "in_progress"; readonly item: PendingItem; readonly settlement?: PendingSettlementRecord };

const TERMINAL_SETTLEMENT_STATUSES: ReadonlySet<PendingSettlementStatus> = new Set([
  "settled",
  "external",
  "conflict",
  "expired",
  "revoked",
  "closed-unconfirmed",
]);

function isTerminalSettlementStatus(status: PendingSettlementStatus): boolean {
  return TERMINAL_SETTLEMENT_STATUSES.has(status);
}

function isInFlightSettlementStatus(status: PendingSettlementStatus): boolean {
  return status === "submitting" || status === "submitted" || status === "queued";
}

function describeTerminalSettlement(status: PendingSettlementStatus): string {
  switch (status) {
    case "external":
      return "已在其他端（如电脑端）处理";
    case "settled":
      return "电脑端已确认结算";
    case "conflict":
      return "该请求已被处理或发生冲突，请刷新原会话";
    case "expired":
      return "该待办已过期，不能继续沿用";
    case "revoked":
      return "权限已撤销";
    case "closed-unconfirmed":
      return "状态待核实，请查看原会话";
    default:
      return "该待办已结束";
  }
}

function describeClosedHintState(state: Exclude<BotTaskPendingHintState, "open" | "continued">): string {
  switch (state) {
    case "settled":
      return "该待办已结算";
    case "expired":
      return "该待办已过期，不能继续沿用";
    case "cancelled":
      return "该待办已取消";
    case "revoked":
      return "该待办授权已撤销";
  }
}

/**
 * Strictly correlates a read-only Bot task pending hint (`interactionKey`) against
 * the connected host's live `/mobile/v3` pending projection and settlement ledger.
 */
export function correlateTaskPendingHint(input: CorrelateTaskPendingHintInput): TaskPendingCorrelationResult {
  if (
    !input.hostConnected
    || typeof input.hostId !== "string"
    || input.hostId.length === 0
    || (input.connectedHostId !== undefined && input.connectedHostId !== input.hostId)
  ) {
    return {
      status: "offline",
      reason: "原主机未连接，暂无法核对或提交（审批需在线处理）",
    };
  }

  if (!input.hostCaps.includes(CAP_PENDING_INTERACTION_KEY)) {
    return {
      status: "old_host_fallback",
      reason: "当前主机暂不支持交互键关联，请前往原工作台核对",
    };
  }

  const { hint, sessionId, now } = input;
  if (
    typeof hint.interactionKey !== "string"
    || hint.interactionKey.trim().length === 0
    || hint.sessionId !== sessionId
  ) {
    return {
      status: "stale",
      reason: "问题或审批已失效，请刷新",
    };
  }

  // Check authoritative settlement history first (desktop-first external, settled, conflict, expired, revoked, unconfirmed).
  let matchedSettlement: PendingSettlementRecord | undefined;
  for (const record of Object.values(input.settlements)) {
    if (
      record.interactionKey === hint.interactionKey
      && record.kind === hint.kind
      && record.sessionId === hint.sessionId
    ) {
      matchedSettlement = record;
      break;
    }
  }
  if (matchedSettlement && isTerminalSettlementStatus(matchedSettlement.status)) {
    return {
      status: "settled",
      settlement: matchedSettlement,
      reason: matchedSettlement.detail || describeTerminalSettlement(matchedSettlement.status),
    };
  }

  if (hint.state !== "open" && hint.state !== "continued") {
    return {
      status: "closed",
      state: hint.state,
      reason: describeClosedHintState(hint.state),
    };
  }

  if (hint.expiresAt !== undefined && hint.expiresAt <= now) {
    return {
      status: "expired",
      reason: "该待办已过期，不能继续沿用",
    };
  }

  const matchedItem = input.pendingItems.find(
    (item) =>
      item.sessionId === sessionId
      && item.kind === hint.kind
      && item.interactionKey === hint.interactionKey,
  );
  if (!matchedItem) {
    return {
      status: "stale",
      reason: "问题或审批已失效，请刷新",
    };
  }

  const itemSettlement = matchedSettlement ?? input.settlements[pendingKey(matchedItem)];
  if (itemSettlement && isTerminalSettlementStatus(itemSettlement.status)) {
    return {
      status: "settled",
      settlement: itemSettlement,
      reason: itemSettlement.detail || describeTerminalSettlement(itemSettlement.status),
    };
  }

  if (matchedItem.expiresAt !== undefined && matchedItem.expiresAt <= now) {
    return {
      status: "expired",
      reason: "该待办已过期，不能继续沿用",
    };
  }

  if (matchedItem.answerable && !(itemSettlement && isInFlightSettlementStatus(itemSettlement.status))) {
    return {
      status: "matched",
      item: matchedItem,
    };
  }

  return {
    status: "in_progress",
    item: matchedItem,
    ...(itemSettlement ? { settlement: itemSettlement } : {}),
  };
}

export interface PendingNotificationInput {
  readonly source: "workbench" | "bot_task";
  readonly hostId: string;
  readonly sessionId: string;
  readonly kind: "approval" | "question";
  readonly interactionKey?: string;
  readonly hasInteractionKeyCap: boolean;
}

export type PendingNotificationDecision =
  | { readonly notify: true; readonly notificationKey: string | null }
  | {
      readonly notify: false;
      readonly notificationKey: string | null;
      readonly reason: "duplicate" | "closed" | "legacy_bot_suppressed";
    };

export interface PendingNotificationCloseInput {
  readonly hostId: string;
  readonly sessionId: string;
  readonly interactionKey?: string;
}

const MAX_TRACKED_NOTIFICATION_KEYS = 512;

/**
 * Dual-path zero-content notification deduplicator shared between workbench (`/mobile/v3`)
 * pushes and Bot task (`/bot/v1`) pending hints.
 */
export class PendingNotificationDeduplicator {
  private readonly emittedKeys = new Set<string>();
  private readonly closedKeys = new Set<string>();

  shouldNotify(input: PendingNotificationInput): PendingNotificationDecision {
    const validKey = typeof input.interactionKey === "string" && input.interactionKey.trim().length > 0;
    if (!input.hasInteractionKeyCap || !validKey) {
      if (input.source === "bot_task") {
        return { notify: false, notificationKey: null, reason: "legacy_bot_suppressed" };
      }
      return { notify: true, notificationKey: null };
    }

    const key = pendingInteractionNotificationKey(input.hostId, input.sessionId, input.interactionKey!);
    if (this.closedKeys.has(key)) {
      return { notify: false, notificationKey: key, reason: "closed" };
    }
    if (this.emittedKeys.has(key)) {
      return { notify: false, notificationKey: key, reason: "duplicate" };
    }
    this.addBounded(this.emittedKeys, key);
    return { notify: true, notificationKey: key };
  }

  markClosed(input: PendingNotificationCloseInput): { readonly cancelNotificationKey: string | null } {
    if (typeof input.interactionKey !== "string" || input.interactionKey.trim().length === 0) {
      return { cancelNotificationKey: null };
    }
    const key = pendingInteractionNotificationKey(input.hostId, input.sessionId, input.interactionKey);
    this.addBounded(this.closedKeys, key);
    const wasEmitted = this.emittedKeys.delete(key);
    return { cancelNotificationKey: wasEmitted ? key : null };
  }

  clearAll(): void {
    this.emittedKeys.clear();
    this.closedKeys.clear();
  }

  private addBounded(set: Set<string>, key: string): void {
    if (set.has(key)) return;
    if (set.size >= MAX_TRACKED_NOTIFICATION_KEYS) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    set.add(key);
  }
}
