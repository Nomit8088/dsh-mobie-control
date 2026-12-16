/**
 * Pure-TS state types and projection helpers for managed Bot Tasks (`bot/v1/tasks*`).
 *
 * Zero React Native imports so `node --test` and UI consumers can import directly.
 */
import type {
  BotContextV1,
  BotTaskAction,
  BotTaskBusinessState,
  BotTaskCommandPhase,
  BotTaskCommandView,
  BotTaskEventItem,
  BotTaskEvidenceMessage,
  BotTaskFileRefView,
  BotTaskListFilter,
  BotTaskPendingHintView,
  BotTaskStatusReceipt,
  BotTaskView,
} from "@dsh-mobile/protocol";
import { supportsBotTasksExecute, supportsBotTasksView } from "../transport/bot-connection.ts";
import type { BotConnectionState } from "./bot-store.ts";
import type { BotTaskLocalDraft, BotTaskLocalDraftStatus } from "./bot-task-cache.ts";
import type { BotTaskFilesViewState } from "./bot-task-files.ts";
import type { BotTaskQueueViewState } from "./bot-task-queue.ts";

export type { BotTaskLocalDraft, BotTaskLocalDraftStatus };

export type BotTaskDegradedReason =
  | "none"
  | "old_node"
  | "write_disabled"
  | "offline"
  | "revoked"
  | "no_permission";

export interface BotTaskEvidenceState {
  readonly contextId: string;
  readonly contextRevision: number;
  readonly digest: string;
  readonly items: readonly BotTaskEvidenceMessage[];
  readonly deniedActions: readonly BotTaskAction[];
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface BotTaskEventsState {
  readonly taskId: string;
  readonly revision: number;
  readonly events: readonly BotTaskEventItem[];
  readonly nextSeq: number;
  readonly hasMore: boolean;
  readonly resetRequired: boolean;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface BotTaskDetailState {
  readonly taskId: string;
  readonly task: BotTaskView;
  readonly commands: readonly BotTaskCommandView[];
  readonly pendingHints: readonly BotTaskPendingHintView[];
  readonly files: readonly BotTaskFileRefView[];
  readonly syncedAt: number;
  readonly loading: boolean;
  readonly reconciling: boolean;
  readonly reconcileMessage: string | null;
  readonly error: string | null;
  readonly evidence: BotTaskEvidenceState | null;
  readonly events: BotTaskEventsState | null;
}

export interface BotTaskKnownHost {
  readonly hostId: string;
  readonly label: string;
}

export interface BotTasksSessionState {
  readonly supported: boolean;
  readonly baseSupported: boolean;
  readonly executeSupported: boolean;
  readonly degradedReason: BotTaskDegradedReason;
  readonly snapshotSource: "live" | "cache" | "none";
  readonly scopeKey: string | null;
  readonly hostFilter: string | null;
  readonly stateFilter: BotTaskListFilter;
  readonly knownHosts: readonly BotTaskKnownHost[];
  readonly items: readonly BotTaskView[];
  readonly summaryItems: readonly BotTaskView[];
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly loaded: boolean;
  readonly syncedAt: number | null;
  readonly error: string | null;
  readonly selectedTaskId: string | null;
  readonly detail: BotTaskDetailState | null;
  readonly localDrafts: Readonly<Record<string, BotTaskLocalDraft>>;
  /** P4-D file panel of the open detail (exports, busy flags, phone copies). Snapshot metadata is `detail.files`. */
  readonly files?: BotTaskFilesViewState | null;
  /** P5 node-held follow-ups of the open detail (`bot/task/queue/*`); see `currentTaskQueueState`. */
  readonly queue?: BotTaskQueueViewState | null;
}

export interface ReconciledTaskCommandResult {
  readonly task: BotTaskView;
  readonly commands: readonly BotTaskCommandView[];
  readonly matched: boolean;
  readonly consistent: boolean;
}

/**
 * Deterministic scope key binding a task view strictly to the current
 * node, bot, account, registration, device, binding, managed skill space,
 * thread, and all four `authEpoch` dimensions.
 */
export function botTaskScopeKey(context: BotContextV1, threadId: string): string {
  return JSON.stringify([
    context.nodeId,
    context.botId,
    context.accountId,
    context.registrationId,
    context.deviceId,
    context.bindingId,
    context.managedSkillSpaceId ?? "",
    threadId,
    context.authEpoch.account,
    context.authEpoch.node,
    context.authEpoch.registration,
    context.authEpoch.botGrant,
  ]);
}

export function deriveTaskDegradedReason(input: {
  readonly context: BotContextV1 | null;
  readonly connectionState: BotConnectionState;
  readonly offlineReadOnly: boolean;
}): BotTaskDegradedReason {
  if (input.connectionState === "revoked") return "revoked";
  if (input.connectionState === "offline" || input.connectionState === "reconnecting" || input.offlineReadOnly) {
    return "offline";
  }
  const ctx = input.context;
  if (!ctx) return "no_permission";
  if (input.connectionState === "error") return "offline";
  if (supportsBotTasksView(ctx)) {
    return supportsBotTasksExecute(ctx) ? "none" : "write_disabled";
  }
  if (ctx.dshDispatch === true || ctx.tasks === true) {
    return "old_node";
  }
  return "no_permission";
}

export function createEmptyBotTasksState(
  input?: Partial<
    Pick<
      BotTasksSessionState,
      "supported" | "baseSupported" | "executeSupported" | "degradedReason" | "snapshotSource" | "scopeKey" | "hostFilter" | "stateFilter" | "localDrafts"
    >
  >,
): BotTasksSessionState {
  return {
    supported: input?.supported ?? false,
    baseSupported: input?.baseSupported ?? false,
    executeSupported: input?.executeSupported ?? false,
    degradedReason: input?.degradedReason ?? "no_permission",
    snapshotSource: input?.snapshotSource ?? "none",
    scopeKey: input?.scopeKey ?? null,
    hostFilter: input?.hostFilter ?? null,
    stateFilter: input?.stateFilter ?? "all",
    knownHosts: [],
    items: [],
    summaryItems: [],
    nextCursor: null,
    loading: false,
    loadingMore: false,
    loaded: false,
    syncedAt: null,
    error: null,
    selectedTaskId: null,
    detail: null,
    localDrafts: input?.localDrafts ?? {},
  };
}

/** Updates a matching `taskId` in place (or prepends if absent) so list and detail share the same `BotTaskView`. */
export function mergeTaskViewIntoList(
  items: readonly BotTaskView[],
  updated: BotTaskView,
): readonly BotTaskView[] {
  const idx = items.findIndex(item => item.taskId === updated.taskId);
  if (idx < 0) return [updated, ...items];
  return items.map((item, i) => (i === idx ? updated : item));
}

/** Deduplicates by `seq`, keeps latest payload for identical `seq`, and sorts ascending by `seq`. */
export function mergeTaskEvents(
  existing: readonly BotTaskEventItem[],
  incoming: readonly BotTaskEventItem[],
): readonly BotTaskEventItem[] {
  const bySeq = new Map<number, BotTaskEventItem>();
  for (const item of existing) {
    bySeq.set(item.seq, item);
  }
  for (const item of incoming) {
    bySeq.set(item.seq, item);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Deduplicates evidence messages by `messageId` while preserving order. */
export function mergeEvidenceMessages(
  existing: readonly BotTaskEvidenceMessage[],
  incoming: readonly BotTaskEvidenceMessage[],
): readonly BotTaskEvidenceMessage[] {
  const out: BotTaskEvidenceMessage[] = [];
  const indexById = new Map<string, number>();
  for (const item of existing) {
    const prevIdx = indexById.get(item.messageId);
    if (prevIdx !== undefined) {
      out[prevIdx] = item;
    } else {
      indexById.set(item.messageId, out.length);
      out.push(item);
    }
  }
  for (const item of incoming) {
    const prevIdx = indexById.get(item.messageId);
    if (prevIdx !== undefined) {
      out[prevIdx] = item;
    } else {
      indexById.set(item.messageId, out.length);
      out.push(item);
    }
  }
  return out;
}

const COMMAND_PHASE_RANK: Readonly<Record<BotTaskCommandPhase, number>> = {
  unknown: 0,
  bound: 1,
  accepted: 1,
  queued: 2,
  running: 3,
  completed: 4,
  failed: 4,
  cancelled: 4,
};

function isTerminalCommandPhase(phase: BotTaskCommandPhase): boolean {
  return COMMAND_PHASE_RANK[phase] === 4;
}

/** Reject unsolicited refusal evidence before it can enter a live view or its offline cache. */
export function hasTaskRefusal(result: unknown): boolean {
  const hasReceipt = (value: unknown) => !!value && typeof value === "object" && "refusal" in value;
  const hasItem = (value: unknown) => !!value && typeof value === "object" && (
    ("latestCommand" in value && hasReceipt(value.latestCommand)) || ("original" in value && hasReceipt(value.original))
  );
  if (!result || typeof result !== "object") return false;
  return hasReceipt(result) || ("receipt" in result && hasReceipt(result.receipt))
    || ("task" in result && hasItem(result.task)) || ("item" in result && hasItem(result.item))
    || ("commands" in result && Array.isArray(result.commands) && result.commands.some(hasReceipt))
    || ("items" in result && Array.isArray(result.items) && result.items.some(hasItem));
}

/** Only a validated pre-turn refusal proves that the host never started this command. */
export function describeTaskRefusal(receipt?: BotTaskStatusReceipt): string | null {
  if (receipt?.phase !== "cancelled" || receipt.turnId !== undefined || !receipt.sourceSeq || !receipt.sessionId) return null;
  switch (receipt.refusal) {
    case "busy": return "资源已被占用，本次未执行。如需再次发起，请重新确认。";
    case "unverified": return "资源核验未通过，本次未执行。如需再次发起，请重新确认。";
    default: return null;
  }
}

export function isTerminalTaskState(state: BotTaskBusinessState): boolean {
  return state === "completed"
    || state === "failed"
    || state === "cancelled"
    || state === "denied"
    || state === "detached"
    || state === "expired";
}

function deriveTaskStateFromCommandPhase(
  currentState: BotTaskBusinessState,
  phase: BotTaskCommandPhase,
): BotTaskBusinessState {
  if (isTerminalTaskState(currentState)) return currentState;
  switch (phase) {
    case "unknown":
    case "accepted":
      return "verifying";
    case "bound":
      return "binding";
    case "queued":
      return "queued";
    case "running":
      return currentState === "waiting_answer" || currentState === "waiting_approval" ? currentState : "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

/**
 * Applies a verified `bot/task/status` receipt to a task and its command list.
 *
 * Invariants:
 *  - `completed` stays `completed` and `failed` stays `failed` (never regressed or overwritten);
 *  - `unknown` keeps `needsVerification: true` and `verificationReason: "receipt_unknown"` for non-terminal commands;
 *  - Enforces `requestId`, `kind`, `sessionId`, `turnId`, and `sourceSeq` consistency.
 */
export function reconcileTaskCommandView(
  task: BotTaskView,
  commands: readonly BotTaskCommandView[],
  commandId: string,
  receipt: BotTaskStatusReceipt,
  syncedAt: number,
): ReconciledTaskCommandResult {
  const cmdIndex = commands.findIndex(c => c.commandId === commandId);
  const existing = cmdIndex >= 0
    ? commands[cmdIndex]
    : (task.latestCommand?.commandId === commandId ? task.latestCommand : undefined);

  if (!existing || existing.requestId !== receipt.requestId) {
    return { task, commands, matched: false, consistent: false };
  }

  const nextSyncedAt = Math.max(task.syncedAt, syncedAt);
  const isLatest = task.latestCommand?.commandId === commandId;
  const replaceCommand = (updated: BotTaskCommandView): readonly BotTaskCommandView[] =>
    cmdIndex >= 0 ? commands.map((c, i) => (i === cmdIndex ? updated : c)) : commands;

  if (receipt.phase === "unknown") {
    if (isTerminalCommandPhase(existing.phase)) {
      return {
        task: nextSyncedAt === task.syncedAt ? task : { ...task, syncedAt: nextSyncedAt },
        commands,
        matched: true,
        consistent: true,
      };
    }
    const updatedCmd: BotTaskCommandView = {
      ...existing,
      needsVerification: true,
      verificationReason: "receipt_unknown",
    };
    const nextCommands = replaceCommand(updatedCmd);
    const nextTask: BotTaskView = isLatest
      ? {
          ...task,
          state: isTerminalTaskState(task.state) ? task.state : "verifying",
          latestCommand: updatedCmd,
          needsVerification: true,
          verificationReason: "receipt_unknown",
          syncedAt: nextSyncedAt,
        }
      : {
          ...task,
          syncedAt: nextSyncedAt,
        };
    return { task: nextTask, commands: nextCommands, matched: true, consistent: true };
  }

  const kindMatches = (existing.kind === "bind") === (receipt.phase === "bound");
  const sessionMatches = existing.sessionId === undefined
    || receipt.sessionId === undefined
    || existing.sessionId === receipt.sessionId;
  const priorRank = COMMAND_PHASE_RANK[existing.phase];
  const nextRank = COMMAND_PHASE_RANK[receipt.phase];

  if (isTerminalCommandPhase(existing.phase)) {
    const samePhase = existing.phase === receipt.phase;
    const exactTurn = receipt.turnId === existing.turnId;
    const exactSeq = receipt.sourceSeq === existing.sourceSeq;
    const consistent = kindMatches && sessionMatches && samePhase && exactTurn && exactSeq
      && existing.refusal === receipt.refusal;
    return {
      task: nextSyncedAt === task.syncedAt ? task : { ...task, syncedAt: nextSyncedAt },
      commands,
      matched: true,
      consistent,
    };
  }

  // Matches TaskJournal.record: once turnId is bound, every subsequent receipt (including cancelled) must match it.
  const turnMatches = existing.turnId === undefined || receipt.turnId === existing.turnId;
  const seqSameButPhaseChanged = existing.sourceSeq !== undefined
    && receipt.sourceSeq !== undefined
    && existing.sourceSeq === receipt.sourceSeq
    && existing.phase !== receipt.phase;
  const seqRegressed = existing.sourceSeq !== undefined
    && receipt.sourceSeq !== undefined
    && receipt.sourceSeq < existing.sourceSeq;
  const seqDroppedOnAdvance = existing.sourceSeq !== undefined
    && receipt.sourceSeq === undefined
    && nextRank > priorRank;

  const conflictsWithAcceptance = receipt.refusal !== undefined && existing.phase !== "unknown";
  if (!kindMatches || !sessionMatches || !turnMatches || seqSameButPhaseChanged || seqDroppedOnAdvance || conflictsWithAcceptance) {
    const flaggedCmd: BotTaskCommandView = {
      ...existing,
      needsVerification: true,
      verificationReason: "receipt_unknown",
    };
    const nextCommands = replaceCommand(flaggedCmd);
    const nextTask: BotTaskView = isLatest
      ? {
          ...task,
          state: isTerminalTaskState(task.state) ? task.state : "verifying",
          latestCommand: flaggedCmd,
          needsVerification: true,
          verificationReason: "receipt_unknown",
          syncedAt: nextSyncedAt,
        }
      : {
          ...task,
          syncedAt: nextSyncedAt,
        };
    return { task: nextTask, commands: nextCommands, matched: true, consistent: false };
  }

  if (priorRank > nextRank || seqRegressed) {
    return {
      task: nextSyncedAt === task.syncedAt ? task : { ...task, syncedAt: nextSyncedAt },
      commands,
      matched: true,
      consistent: true,
    };
  }

  const nextSessionId = receipt.sessionId ?? existing.sessionId;
  const nextTurnId = receipt.turnId ?? existing.turnId;
  const nextSourceSeq = receipt.sourceSeq ?? existing.sourceSeq;
  // `accepted` confirms receipt only, not host execution progress (matches TaskService).
  const stillUnverified = receipt.phase === "accepted";
  const updatedCmd: BotTaskCommandView = {
    commandId: existing.commandId,
    requestId: existing.requestId,
    kind: existing.kind,
    revision: existing.revision,
    phase: receipt.phase,
    ...(receipt.refusal ? { refusal: receipt.refusal } : {}),
    ...(nextSessionId !== undefined ? { sessionId: nextSessionId } : {}),
    ...(nextTurnId !== undefined ? { turnId: nextTurnId } : {}),
    ...(nextSourceSeq !== undefined ? { sourceSeq: nextSourceSeq } : {}),
    needsVerification: stillUnverified,
    ...(stillUnverified ? { verificationReason: "receipt_unknown" as const } : {}),
  };
  const nextCommands = replaceCommand(updatedCmd);

  let nextTask: BotTaskView;
  if (isLatest) {
    if (stillUnverified) {
      nextTask = {
        ...task,
        state: isTerminalTaskState(task.state) ? task.state : "verifying",
        latestCommand: updatedCmd,
        needsVerification: true,
        verificationReason: "receipt_unknown",
        syncedAt: nextSyncedAt,
      };
    } else {
      const keepTaskReason = task.verificationReason === "context_review_required"
        || task.verificationReason === "grant_expired";
      const { verificationReason: _dropReason, ...taskBase } = task;
      nextTask = {
        ...taskBase,
        state: deriveTaskStateFromCommandPhase(task.state, receipt.phase),
        latestCommand: updatedCmd,
        needsVerification: keepTaskReason ? task.needsVerification : false,
        ...(keepTaskReason && task.verificationReason ? { verificationReason: task.verificationReason } : {}),
        syncedAt: nextSyncedAt,
      };
    }
  } else {
    nextTask = {
      ...task,
      syncedAt: nextSyncedAt,
    };
  }

  return { task: nextTask, commands: nextCommands, matched: true, consistent: true };
}
