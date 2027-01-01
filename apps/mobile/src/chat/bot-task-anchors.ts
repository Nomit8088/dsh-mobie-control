/**
 * Pure task-card anchoring helper for Bot private chat (`CET-066`).
 *
 * Resolves each dispatched task below the LAST non-receipt assistant reply of its originating
 * turn using only server-authenticated links:
 *   1. `turnIdFor(message)` (populated from live `bot/turn/terminal` or server `BotHistoryItem.turnId`);
 *   2. `privateOperations` whose `source.sourceKind === "assistant"` binds `(turnId -> sourceMessageId)`
 *      within the exact current `threadId`.
 *
 * Without an authenticated reply, keep the task in the drawer until its original anchor arrives.
 */
import type { BotPrivateOperation, DispatchPlan, DispatchPreview, DispatchWireTask } from "@dsh-mobile/protocol";
import type { BotChatMessage } from "../store/bot-store.ts";
import type { DispatchControllerState, DispatchSheetState } from "../store/private-dispatch.ts";

export interface ResolveTaskAnchorsInput {
  readonly messages: readonly BotChatMessage[];
  readonly locatedMessages: ReadonlyMap<string, BotChatMessage>;
  readonly tasks: readonly DispatchWireTask[];
  readonly sheet?: DispatchSheetState;
  readonly privateOperations?: readonly BotPrivateOperation[];
  readonly threadId: string | null;
  readonly turnIdFor: (message: BotChatMessage) => string | undefined;
}

export interface ResolvedTaskAnchors {
  readonly byMessageId: Map<string, DispatchWireTask[]>;
  readonly unanchored: DispatchWireTask[];
  readonly turnByMessageId: Map<string, string>;
  readonly pendingMessageId?: string;
}

/** A submitted row and its receipt represent one execution. Never coalesce two hosts by session name. */
export interface DispatchVisibility {
  readonly hosts?: ReadonlySet<string> | null;
  readonly threadId: string;
  readonly spaceId?: string;
}

export function visibleDispatch(row: DispatchWireTask | DispatchPreview, scope: DispatchVisibility): boolean {
  return !!scope.hosts?.has(row.target.hostId) && row.source.threadId === scope.threadId && row.source.spaceId === scope.spaceId;
}

export function visiblePlan(plan: DispatchPlan, snapshot: DispatchControllerState, scope: DispatchVisibility): boolean {
  return !!scope.hosts?.size && plan.items.every(item => {
    if (item.state === "expired" || item.state === "cancelled") return true;
    const preview = snapshot.previews[item.previewId];
    const task = item.attemptId ? snapshot.tasks[item.attemptId] : undefined;
    if (preview && (preview.source.turnId !== plan.turnId || !visibleDispatch(preview, scope))) return false;
    if (!task) return !!preview;
    return task.dispatchId === item.dispatchId && task.attemptId === item.attemptId && task.source.turnId === plan.turnId
      && visibleDispatch(task, scope) && (!preview || preview.target.hostId === task.target.hostId);
  });
}

export function dispatchTaskCount(tasks: readonly DispatchWireTask[], snapshot: DispatchControllerState | null, scope: DispatchVisibility): number {
  const keys = new Set<string>();
  for (const task of tasks) {
    if (visibleDispatch(task, scope) && (task.freshness !== "current" || (task.result !== "cancelled" && task.result !== "succeeded"))) {
      keys.add(JSON.stringify([task.dispatchId, task.attemptId]));
    }
  }
  if (!snapshot) return keys.size;
  for (const plan of Object.values(snapshot.plans)) {
    if (!visiblePlan(plan, snapshot, scope)) continue;
    for (const item of plan.items) {
      if (item.state === "pending" || item.state === "waiting") keys.add(item.previewId);
      if (item.dispatchId && item.attemptId && !snapshot.tasks[item.attemptId]) keys.add(JSON.stringify([item.dispatchId, item.attemptId]));
    }
  }
  const preview = snapshot.sheet.preview;
  if (preview && !snapshot.sheet.plan && visibleDispatch(preview, scope)) keys.add(preview.previewId);
  return keys.size;
}

export function resolveTaskAnchors(input: ResolveTaskAnchorsInput): ResolvedTaskAnchors {
  const byMessageId = new Map<string, DispatchWireTask[]>();
  const turnByMessageId = new Map<string, string>();
  const unanchored: DispatchWireTask[] = [];
  if (!input.threadId) return { byMessageId, unanchored, turnByMessageId };

  // Authenticated assistant messageId -> turnId from `bot/private/records` operations in this exact topic.
  const opTurnByMessageId = new Map<string, string>();
  if (input.threadId && input.privateOperations?.length) {
    for (const op of input.privateOperations) {
      if (op.source.threadId !== input.threadId) continue;
      if (op.source.sourceKind !== "assistant") continue;
      if (!input.locatedMessages.has(op.source.sourceMessageId)) continue;
      if (!opTurnByMessageId.has(op.source.sourceMessageId)) {
        opTurnByMessageId.set(op.source.sourceMessageId, op.source.turnId);
      }
    }
  }

  // Chronological pass so a turn with multiple assistant messages anchors at the bottom (last reply),
  // while skipping controlled follow-up receipt messages so the original card never drifts downward.
  const assistantByTurn = new Map<string, string>();
  for (const m of input.messages) {
    if (m.role !== "assistant" || m.dispatchReceipt) continue;
    const tId = input.turnIdFor(m) ?? opTurnByMessageId.get(m.messageId);
    if (tId && input.locatedMessages.has(m.messageId)) {
      assistantByTurn.set(tId, m.messageId);
    }
  }

  for (const [turnId, messageId] of assistantByTurn) turnByMessageId.set(messageId, turnId);
  const pending = input.sheet?.preview?.source;
  const pendingMessageId = pending?.threadId === input.threadId ? assistantByTurn.get(pending.turnId) : undefined;
  // Live revisions change updatedAt. Keep non-plan siblings in stable order across updates.
  const ordered = [...input.tasks].sort((a, b) => a.attemptId.localeCompare(b.attemptId));
  for (const task of ordered) {
    if (input.threadId && task.source.threadId !== input.threadId) continue;
    const turnAssistant = task.source.turnId ? assistantByTurn.get(task.source.turnId) : undefined;
    const anchorId = turnAssistant;
    if (anchorId) {
      const list = byMessageId.get(anchorId);
      if (list) list.push(task);
      else byMessageId.set(anchorId, [task]);
    } else {
      unanchored.push(task);
    }
  }

  return { byMessageId, unanchored, turnByMessageId, pendingMessageId };
}
