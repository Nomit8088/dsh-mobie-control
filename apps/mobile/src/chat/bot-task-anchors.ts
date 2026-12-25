/**
 * Pure task-card anchoring helper for Bot private chat (`CET-066`).
 *
 * Resolves each dispatched task below the LAST non-receipt assistant reply of its originating
 * turn using only server-authenticated links:
 *   1. `turnIdFor(message)` (populated from live `bot/turn/terminal` or server `BotHistoryItem.turnId`);
 *   2. `privateOperations` whose `source.sourceKind === "assistant"` binds `(turnId -> sourceMessageId)`
 *      within the exact current `threadId`.
 *
 * Never infers `turnId` from message text or ID prefixes. Falls back to `task.source.sourceMessageId`
 * strictly when no assistant reply exists yet for that turn.
 */
import type { BotPrivateOperation, DispatchWireTask } from "@dsh-mobile/protocol";
import type { BotChatMessage } from "../store/bot-store.ts";

export interface ResolveTaskAnchorsInput {
  readonly messages: readonly BotChatMessage[];
  readonly locatedMessages: ReadonlyMap<string, BotChatMessage>;
  readonly tasks: readonly DispatchWireTask[];
  readonly privateOperations?: readonly BotPrivateOperation[];
  readonly threadId: string | null;
  readonly turnIdFor: (message: BotChatMessage) => string | undefined;
}

export interface ResolvedTaskAnchors {
  readonly byMessageId: Map<string, DispatchWireTask[]>;
  readonly unanchored: DispatchWireTask[];
}

export function resolveTaskAnchors(input: ResolveTaskAnchorsInput): ResolvedTaskAnchors {
  const byMessageId = new Map<string, DispatchWireTask[]>();
  const unanchored: DispatchWireTask[] = [];
  if (!input.tasks.length || !input.threadId) return { byMessageId, unanchored };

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

  const ordered = [...input.tasks].sort((a, b) => a.updatedAt - b.updatedAt);
  for (const task of ordered) {
    if (input.threadId && task.source.threadId !== input.threadId) continue;
    const turnAssistant = task.source.turnId ? assistantByTurn.get(task.source.turnId) : undefined;
    const anchorId = turnAssistant && input.locatedMessages.has(turnAssistant)
      ? turnAssistant
      : input.locatedMessages.has(task.source.sourceMessageId)
        ? task.source.sourceMessageId
        : undefined;
    if (anchorId) {
      const list = byMessageId.get(anchorId);
      if (list) list.push(task);
      else byMessageId.set(anchorId, [task]);
    } else {
      unanchored.push(task);
    }
  }

  return { byMessageId, unanchored };
}
