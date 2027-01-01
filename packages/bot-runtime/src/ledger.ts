import { BotSpaceMemory } from "./space-memory.ts";
import { BotSpaceMigration, purgeSpaceMigrationJournal, type BotSpaceMigrationDeps } from "./space-migration.ts";
import { BotSpaceStore } from "./space-scope.ts";
import { BotSpaceLabels } from "./space-service.ts";
import { BotSpaceTransferStore } from "./space-transfer.ts";
import { TaskService, type TaskScope } from "./task-service.ts";
import { PersonalQueue } from "./personal-queue.ts";
import { DispatchConfigLedger } from "./dispatch-config-ledger.ts";
import { CoordLedger } from "./coord-ledger.ts";
import { PrivateLedger } from "./private-ledger.ts";
import { ReplyActionLedger } from "./reply-action-ledger.ts";
import { PersonalOpen } from "./personal-open.ts";
import { TaskFileStore, type TaskFileStoreOptions } from "./task-files.ts";
import { TaskCommands } from "./task-command.ts";
import { TaskJournal, taskHash } from "@dsh-mobile/protocol/task-journal";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  BOT_DEFAULT_LIMITS,
  BOT_REASONING_EFFORTS,
  BotError,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  checkBotPersonalLegacyInstructions,
  isBotConnectorHints,
  isBotMemoryChangeEvents,
  isBotThreadSuggestion,
  isBotPersonaPreset,
  isBotTurnSources,
  isBotAutoReviewSettings,
  isBotChatModelId,
  botCanonicalJson,
  parseBotComputerSettings,
  parseBotComputerSettingsSetArgs,
  parseBotDshDispatches,
  type BotAccountUsageItem,
  type BotComputerSettingsSetArgs,
  type BotComputerSettings,
  type BotHistoryItem,
  parseBotLoginRevocation,
  parseBotPersonalSettings,
  parseBotPersonalSettingsSetArgs,
  parseBotSigned,
  type BotGrantStatus,
  type BotLoginRevocation,
  type BotPendingConfirmation,
  type BotPersonaPreset,
  type BotPersonalCommand,
  type BotPersonalNodeAck,
  type BotPersonalSettings,
  type BotPersonalSettingsSetArgs,
  type BotReasoningEffort,
  type BotSigned,
  type BotTurnTerminalStatus,
  type BotTurnUsage,
  type DshTimelineBinding,
  parseTrustState,
  trustEffectiveKeyset,
  type TrustKeyset,
  type TrustState,
} from "@dsh-mobile/protocol";
import { BotGoogleStore } from "./google-store.ts";
import { ConnectorAccessStore } from "./connector-access-store.ts";
import { BotCliStore } from "./cli-store.ts";
import { BotMcpStore } from "./mcp-store.ts";
import { BotMailStore } from "./mail-store.ts";
import { BotAppConnectionStore } from "./app-connection-store.ts";
import { BotGroupStore } from "./group-store.ts";
import { BotMemoryStore } from "./memory-store.ts";
import { BotSkillStore } from "./skill-store.ts";
import { BotThreadStore } from "./thread-store.ts";
import { TimelineObserver, type TimelineSummaryReader } from "./timeline-observer.ts";

export interface BotDshDispatchAttemptRecord {
  readonly taskId: string;
  readonly attemptId: string;
  readonly requestId: string;
  readonly accountId: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly spaceId: string;
  readonly threadId: string;
  readonly hostId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly grantEpoch: number;
  readonly switchRevision: number;
  readonly bindingRevision: number;
  readonly createdAt: number;
}

export const TURN_NOT_DISPATCHED_ERROR_CODE = "turn/not-dispatched";

export type BotTurnIntentStatus =
  | "intent"
  | "dispatched"
  | BotTurnTerminalStatus;

export type BotScheduleLedgerStatus =
  | "pending"
  | "active"
  | "paused"
  | "revoked"
  | "deleted"
  | "completed";

export type BotConfirmationLedgerStatus =
  | "pending"
  | "approved"
  | "declined"
  | "expired"
  | "cancelled"
  | "revoked";

export interface BotTurnIntentRecord {
  readonly botId: string;
  readonly accountId: string;
  readonly requestId: string;
  readonly turnId: string;
  readonly threadId: string;
  readonly argsDigest: string;
  readonly status: BotTurnIntentStatus;
  readonly model: string | null;
  readonly usage: BotTurnUsage | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type BeginTurnIntentResult =
  | { readonly kind: "created"; readonly record: BotTurnIntentRecord; readonly tokenReservation?: number; readonly remainingDailyTokens?: number }
  | { readonly kind: "in_flight"; readonly record: BotTurnIntentRecord }
  | { readonly kind: "settled"; readonly record: BotTurnIntentRecord }
  | { readonly kind: "unknown"; readonly record: BotTurnIntentRecord }
  | { readonly kind: "conflict"; readonly record: BotTurnIntentRecord }
  | { readonly kind: "busy"; readonly activeTurnId: string };

export interface BotScheduleOwnerRow {
  readonly scheduleId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly agentId: string;
  readonly threadId: string;
  readonly resourceId: string;
  readonly name: string | null;
  readonly cron: string | null;
  readonly runAt: number | null;
  readonly status: BotScheduleLedgerStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type ScheduleTriggerGateResult =
  | { readonly allowed: true; readonly owner: BotScheduleOwnerRow }
  | { readonly allowed: false; readonly reason: string; readonly owner?: BotScheduleOwnerRow };

export interface AccountDailyUsageRow {
  readonly dayKey: string;
  readonly accountId: string;
  readonly turnsCount: number;
  readonly tokensUsed: number;
  readonly searchCalls: number;
  readonly browserPages: number;
  readonly updatedAt: number;
}

export interface BotDailyUsageRow extends AccountDailyUsageRow {
  readonly botId: string;
}

export interface PersonalBotDefinition {
  readonly botId: string;
  readonly platformId: string;
  readonly nodeId: string;
  readonly ownerAccountId: string;
  readonly operationId: string;
  readonly revision: number;
  readonly displayName: string;
  readonly avatar: string | null;
  readonly deleted: boolean;
  readonly ready: boolean;
}

export interface PersonalBotSettingsProfile {
  readonly revision: number;
  readonly instructions: string;
  readonly personaPreset: BotPersonaPreset;
  readonly memoryEnabled: boolean;
  readonly inheritAccountMemory: boolean;
  readonly disabledSkillIds: readonly string[];
}

export interface PersonalDailyUsage {
  readonly turnsCount: number;
  readonly tokensUsed: number;
  readonly searchCalls: number;
  readonly browserPages: number;
}

export interface BotBrowserEgressAuditEntry {
  readonly id?: number;
  readonly at: number;
  readonly nodeId: string;
  readonly botId: string | null;
  readonly accountId: string | null;
  readonly targetHost: string;
  readonly targetPort: number;
  readonly outcome: "allowed" | "blocked";
  readonly reason: string;
}

export interface BotConfirmationRow extends BotPendingConfirmation {
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly status: BotConfirmationLedgerStatus;
  readonly settledAt: number | null;
}

export interface BotAuditEntry {
  readonly id?: number;
  readonly at: number;
  readonly event: string;
  readonly nodeId: string;
  readonly botId: string | null;
  readonly accountId: string | null;
  readonly subject: string | null;
  readonly outcome: string;
}

export const DEFAULT_MAX_ACTIVE_SCHEDULES = DEFAULT_BOT_ACCOUNT_QUOTAS.maxActiveSchedules;
export const DEFAULT_MIN_SCHEDULE_INTERVAL_SEC = DEFAULT_BOT_ACCOUNT_QUOTAS.minScheduleIntervalSec;
const MAX_PER_TURN_TOKEN_RESERVATION = 16_384;

// ---------------------------------------------------------------------------
// Pure-TS 5/6-field cron minimum interval analyzer (no extra dependencies)
// ---------------------------------------------------------------------------

const MONTH_NAMES: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const DOW_NAMES: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

function parseCronField(
  raw: string,
  min: number,
  max: number,
  names?: Record<string, number>,
  normalizeSevenToZero = false,
): Set<number> | null {
  const out = new Set<number>();
  const parts = raw.trim().toLowerCase().split(",");
  if (parts.length === 0) return null;

  const parseValue = (token: string): number | null => {
    if (names && Object.hasOwn(names, token)) return names[token]!;
    if (!/^\d+$/.test(token)) return null;
    const n = Number(token);
    if (normalizeSevenToZero && n === 7) return 0;
    if (n < min || n > max) return null;
    return n;
  };

  for (const part of parts) {
    if (!part) return null;
    const slashParts = part.split("/");
    if (slashParts.length > 2) return null;
    const rangePart = slashParts[0]!;
    let step = 1;
    if (slashParts.length === 2) {
      if (!/^[1-9]\d*$/.test(slashParts[1]!)) return null;
      step = Number(slashParts[1]!);
    }

    if (rangePart === "*") {
      for (let v = min; v <= max; v += step) out.add(v);
      continue;
    }

    const dashIdx = rangePart.indexOf("-");
    if (dashIdx !== -1) {
      const start = parseValue(rangePart.slice(0, dashIdx));
      const end = parseValue(rangePart.slice(dashIdx + 1));
      if (start === null || end === null || end < start) return null;
      for (let v = start; v <= end; v += step) out.add(v);
      continue;
    }

    const single = parseValue(rangePart);
    if (single === null) return null;
    if (slashParts.length === 2) {
      for (let v = single; v <= max; v += step) out.add(v);
    } else {
      out.add(single);
    }
  }

  return out.size > 0 ? out : null;
}

function minSortedCyclicGap(values: Set<number>, period: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length <= 1) return period;
  let best = period;
  for (let i = 1; i < sorted.length; i++) {
    best = Math.min(best, sorted[i]! - sorted[i - 1]!);
  }
  best = Math.min(best, period - sorted[sorted.length - 1]! + sorted[0]!);
  return best;
}

/**
 * Computes the minimum recurrence interval in seconds for a 5-field (standard cron)
 * or 6-field (croner with seconds) cron expression. Returns `null` if invalid.
 */
export function computeCronMinIntervalSec(cron: string): number | null {
  if (typeof cron !== "string") return null;
  const trimmed = cron.trim();
  if (!trimmed) return null;
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5 && fields.length !== 6) return null;

  const hasSec = fields.length === 6;
  const secField = hasSec ? fields[0]! : "0";
  const minField = fields[hasSec ? 1 : 0]!;
  const hourField = fields[hasSec ? 2 : 1]!;
  const domField = fields[hasSec ? 3 : 2]!;
  const monthField = fields[hasSec ? 4 : 3]!;
  const dowField = fields[hasSec ? 5 : 4]!;

  const secs = parseCronField(secField, 0, 59);
  const mins = parseCronField(minField, 0, 59);
  const hours = parseCronField(hourField, 0, 23);
  const doms = parseCronField(domField, 1, 31);
  const months = parseCronField(monthField, 1, 12, MONTH_NAMES);
  const dows = parseCronField(dowField, 0, 6, DOW_NAMES, true);
  if (!secs || !mins || !hours || !doms || !months || !dows) return null;

  // Sub-minute recurrence (multiple seconds per minute)
  if (secs.size > 1) {
    return minSortedCyclicGap(secs, 60);
  }

  // Exact simulation of day-level / minute-level gaps across 32 days handles
  // cross-hour boundaries (e.g. `55 1 * * *` + `0 2 * * *` -> 5 min gap) and
  // dom/dow interactions accurately.
  const domWildcard = domField.trim() === "*";
  const dowWildcard = dowField.trim() === "*";
  const secVal = [...secs][0]!;
  const sortedMins = [...mins].sort((a, b) => a - b);
  const sortedHours = [...hours].sort((a, b) => a - b);

  // Collect matching epoch-seconds over up to 400 days until we gather at least 16 occurrences
  // (or 2 full active days to capture intra-day + midnight wrap-around gaps).
  const occurrences: number[] = [];
  const startDay = Date.UTC(2026, 0, 1);
  const maxDays = 400;
  let activeDaysSeen = 0;

  for (let d = 0; d < maxDays; d++) {
    const dt = new Date(startDay + d * 86_400_000);
    const month = dt.getUTCMonth() + 1;
    if (!months.has(month)) continue;
    const dom = dt.getUTCDate();
    const dow = dt.getUTCDay();
    const dayMatches =
      domWildcard && dowWildcard
        ? true
        : domWildcard
          ? dows.has(dow)
          : dowWildcard
            ? doms.has(dom)
            : doms.has(dom) || dows.has(dow);
    if (!dayMatches) continue;

    activeDaysSeen++;
    const dayBaseSec = Math.floor(dt.getTime() / 1000);
    for (const h of sortedHours) {
      for (const m of sortedMins) {
        occurrences.push(dayBaseSec + h * 3600 + m * 60 + secVal);
        if (occurrences.length >= 256 && activeDaysSeen >= 2) break;
      }
      if (occurrences.length >= 256 && activeDaysSeen >= 2) break;
    }
    if (occurrences.length >= 64 && activeDaysSeen >= 3) break;
  }

  if (occurrences.length < 2) {
    // Yearly or rarer schedule (>= 1 year)
    return 365 * 86_400;
  }

  let minGap = Number.POSITIVE_INFINITY;
  for (let i = 1; i < occurrences.length; i++) {
    const gap = occurrences[i]! - occurrences[i - 1]!;
    if (gap > 0 && gap < minGap) minGap = gap;
  }
  return Number.isFinite(minGap) ? minGap : null;
}

export function utcDayKey(timestampMs = Date.now()): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

function sanitizeAuditField(value: string | null | undefined, maxLen: number): string | null {
  if (value === undefined || value === null) return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

// Review preferences are optional. A damaged one must not reset command policy or block signed revocations.
function storedReviewPreference(raw: unknown): BotComputerSettings["autoReview"] {
  if (typeof raw !== "string") return;
  try {
    const value: unknown = JSON.parse(raw);
    // The ledger writes JSON.stringify. Requiring a round trip prevents a duplicate
    // mode or route from silently overriding manual confirmation or node routing.
    if (isBotAutoReviewSettings(value) && JSON.stringify(value) === raw.replace(/[ \r\n\t]/g, "")) return value;
  } catch { /* Treat unreadable preferences as manual. */ }
}

// ---------------------------------------------------------------------------
// Unified BotLedger backed by Node built-in `node:sqlite`
// ---------------------------------------------------------------------------

/**
 * Authoritative security & control ledger (`ledger.sqlite`) backed by Node
 * built-in `node:sqlite`. Physically separated from Mastra's `mastra.sqlite`
 * per ADR-3.
 */
export class BotLedger {
  readonly #db: DatabaseSync;
  readonly personal: PersonalQueue;
  readonly dispatchConfig: DispatchConfigLedger;
  readonly coord: CoordLedger;
  readonly personalOpen: PersonalOpen;
  readonly google: BotGoogleStore;
  readonly connectorAccess: ConnectorAccessStore;
  readonly cli: BotCliStore;
  readonly mcp: BotMcpStore;
  readonly mail: BotMailStore;
  readonly appConnections: BotAppConnectionStore;
  readonly groups: BotGroupStore;
  readonly memories: BotMemoryStore;
  readonly threads: BotThreadStore;
  readonly #taskNow?: () => number;
  #tasks?: TaskService;
  get tasks() { return this.#tasks ??= new TaskService({db:this.#db,...(this.#taskNow ? {now:this.#taskNow} : {})}); }
  get commands() { return new TaskCommands(new TaskJournal(this.#db),this.tasks); }

  checkUpgradeSchema() {
    this.#db.prepare("SELECT turn_id,thread_id,args_digest,status FROM turn_intents LIMIT 0").get();
    this.#db.prepare("SELECT schedule_id,resource_id,status FROM bot_schedules LIMIT 0").get();
    this.#db.prepare("SELECT bot_id,revision,ready,settings_revision FROM personal_bot_definitions LIMIT 0").get();
  }

  /** Read persisted work after a restart, without initializing optional task tables. */
  upgradeActivity() {
    const exists = (sql: string) => !!this.#db.prepare(sql).get();
    const hasTable = (name: string) => !!this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
    const plan = exists("SELECT 1 FROM coord_resource_claim");
    const commands = hasTable("task_commands");
    const task = this.personal.hasActiveJob || exists("SELECT 1 FROM pending_dispatch WHERE state='claimed'")
      || (commands && exists(`SELECT 1 FROM task_commands WHERE json_extract(receipt,'$.phase') IN ('accepted','queued','running')`))
      || (hasTable("task_records") && exists(`SELECT 1 FROM task_records WHERE kind IN ('firstCall','statusCheck') AND json_extract(data,'$.pid') IS NOT NULL`))
      || (hasTable("task_queue_items") && exists(`SELECT 1 FROM task_queue_items i JOIN task_queue_facts f USING(owner,item_id)
          WHERE f.revision=i.head AND json_extract(f.data,'$.state')='claimed'`))
      || (hasTable("task_file_snapshots") && exists("SELECT 1 FROM task_file_snapshots WHERE state IN ('pending','copying')"));
    const uncertain = !task && commands && exists(`SELECT 1 FROM task_commands
      WHERE coalesce(json_extract(receipt,'$.phase'),'unknown') NOT IN ('bound','completed','failed','cancelled')`);
    return { task, plan, uncertain };
  }
  #taskFiles?: TaskFileStore;
  /** P4-D snapshot store, present only after {@link enableTaskFiles}. */
  get taskFiles(): TaskFileStore | undefined { return this.#taskFiles; }
  /** Create the P4-D snapshot store on this ledger database (idempotent). Purges follow Bot/account deletion. */
  enableTaskFiles(options: Omit<TaskFileStoreOptions, "db" | "tasks">): TaskFileStore {
    return this.#taskFiles ??= new TaskFileStore({ ...options, db: this.#db, tasks: this.tasks,
      ...(options.now || !this.#taskNow ? {} : { now: this.#taskNow }) });
  }

  private taskSourceKey(scope: TaskScope, messageId: string) {
    const {platformId,nodeId,accountId,botId,spaceId,threadId} = scope;
    return taskHash([platformId,nodeId,accountId,botId,spaceId,threadId,messageId,scope.accountEpoch,scope.nodeEpoch,scope.botGrantEpoch]);
  }

  // No second copy of private history. A removed or transformed Mastra row cannot be reconstructed.
  rememberTaskInput(scope: TaskScope, messageId: string, text: string) {
    this.#db.prepare("INSERT INTO task_inputs VALUES (?,?)").run(this.taskSourceKey(scope,messageId),taskHash(text));
  }

  taskInput(scope: TaskScope, messageId: string, text: string | null) {
    if (!text || !text.trim()) return null;
    const row = this.#db.prepare("SELECT digest FROM task_inputs WHERE source_key=?").get(this.taskSourceKey(scope,messageId));
    if (row?.digest !== taskHash(text)) return null;
    return {messageId,threadId:scope.threadId,spaceId:scope.spaceId,source:"human" as const,sourceRevision:1,text};
  }

  registerTimelineProjection(input: { taskId: string; attemptId: string; sourceRef: string; binding: DshTimelineBinding }): void {
    this.#db.prepare(`INSERT INTO bot_dsh_timeline_projections(
      task_id,attempt_id,source_ref,account_id,node_id,bot_id,space_id,thread_id,host_id,workspace_id,session_id,tree_id,grant_epoch,policy_revision,binding_revision)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(task_id,attempt_id) DO UPDATE SET source_ref=excluded.source_ref,account_id=excluded.account_id,node_id=excluded.node_id,
      bot_id=excluded.bot_id,space_id=excluded.space_id,thread_id=excluded.thread_id,host_id=excluded.host_id,workspace_id=excluded.workspace_id,
      session_id=excluded.session_id,tree_id=excluded.tree_id,grant_epoch=excluded.grant_epoch,policy_revision=excluded.policy_revision,
      binding_revision=excluded.binding_revision`).run(
      input.taskId, input.attemptId, input.sourceRef, input.binding.accountId, input.binding.nodeId, input.binding.botId,
      input.binding.spaceId, input.binding.threadId, input.binding.hostId, input.binding.workspaceId, input.binding.sessionId,
      input.binding.treeId, input.binding.grantEpoch, input.binding.policyRevision, input.binding.bindingRevision);
  }

  isTimelineProjectionRegistered(input: { taskId: string; attemptId: string; sourceRef: string; binding: DshTimelineBinding }): boolean {
    return !!this.#db.prepare(`SELECT 1 FROM bot_dsh_timeline_projections WHERE task_id=? AND attempt_id=? AND source_ref=?
      AND account_id=? AND node_id=? AND bot_id=? AND space_id=? AND thread_id=? AND host_id=? AND workspace_id=? AND session_id=? AND tree_id=?
      AND grant_epoch=? AND policy_revision=? AND binding_revision=?`).get(
      input.taskId, input.attemptId, input.sourceRef, input.binding.accountId, input.binding.nodeId, input.binding.botId,
      input.binding.spaceId, input.binding.threadId, input.binding.hostId, input.binding.workspaceId, input.binding.sessionId,
      input.binding.treeId, input.binding.grantEpoch, input.binding.policyRevision, input.binding.bindingRevision);
  }

  recordDshDispatchAttemptInTx(
    input: Omit<BotDshDispatchAttemptRecord, "taskId" | "attemptId" | "bindingRevision" | "createdAt"> & {
      attemptId?: string;
      taskId?: string;
      createdAt?: number;
    },
  ): BotDshDispatchAttemptRecord {
    const createdAt = input.createdAt ?? Date.now();
    const attemptId = input.attemptId ?? `att_${randomBytes(16).toString("hex")}`;
    if (input.attemptId) {
      const prior = this.#db.prepare(`SELECT attempt_id,task_id,request_id,account_id,node_id,bot_id,space_id,thread_id,host_id,workspace_id,session_id,grant_epoch,switch_revision,binding_revision,created_at
        FROM bot_dsh_dispatch_attempts WHERE attempt_id=?`).get(input.attemptId) as Record<string, unknown> | undefined;
      if (prior) {
        if (String(prior.account_id) !== input.accountId || String(prior.node_id) !== input.nodeId
          || String(prior.bot_id) !== input.botId || String(prior.session_id) !== input.sessionId
          || String(prior.request_id) !== input.requestId || String(prior.host_id) !== input.hostId) {
          throw new BotError("private/conflict");
        }
        return {
          taskId: String(prior.task_id),
          attemptId: String(prior.attempt_id),
          requestId: String(prior.request_id),
          accountId: String(prior.account_id),
          nodeId: String(prior.node_id),
          botId: String(prior.bot_id),
          spaceId: String(prior.space_id),
          threadId: String(prior.thread_id),
          hostId: String(prior.host_id),
          workspaceId: String(prior.workspace_id),
          sessionId: String(prior.session_id),
          grantEpoch: Number(prior.grant_epoch),
          switchRevision: Number(prior.switch_revision),
          bindingRevision: Number(prior.binding_revision),
          createdAt: Number(prior.created_at),
        };
      }
    }
    const existing = this.#db.prepare(`SELECT task_id, MAX(binding_revision) AS max_rev FROM bot_dsh_dispatch_attempts
      WHERE account_id=? AND node_id=? AND bot_id=? AND space_id=? AND thread_id=? AND host_id=? AND session_id=?
      GROUP BY task_id ORDER BY MAX(created_at) DESC LIMIT 1`).get(
      input.accountId, input.nodeId, input.botId, input.spaceId, input.threadId, input.hostId, input.sessionId,
    ) as { task_id: string; max_rev: number } | undefined;
    const taskId = input.taskId ?? existing?.task_id ?? `task_${randomBytes(16).toString("hex")}`;
    const bindingRevision = (existing?.max_rev ?? 0) + 1;
    this.#db.prepare(`INSERT INTO bot_dsh_dispatch_attempts(
      attempt_id,task_id,request_id,account_id,node_id,bot_id,space_id,thread_id,host_id,workspace_id,session_id,grant_epoch,switch_revision,binding_revision,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      attemptId, taskId, input.requestId, input.accountId, input.nodeId, input.botId, input.spaceId, input.threadId,
      input.hostId, input.workspaceId, input.sessionId, input.grantEpoch, input.switchRevision, bindingRevision, createdAt,
    );
    return { ...input, taskId, attemptId, bindingRevision, createdAt };
  }

  recordDshDispatchAttempt(input: Omit<BotDshDispatchAttemptRecord, "taskId" | "attemptId" | "bindingRevision" | "createdAt"> & { createdAt?: number }): BotDshDispatchAttemptRecord {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const record = this.recordDshDispatchAttemptInTx(input);
      this.#db.exec("COMMIT");
      return record;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** An earlier request in the same session must not inherit the latest attempt or tree. */
  getDshAttemptByRequest(scope: {
    accountId: string; nodeId: string; botId: string; spaceId: string; threadId: string; hostId: string; sessionId: string;
    workspaceId: string; grantEpoch: number; switchRevision: number; requestId: string;
  }) {
    const matches = this.#db.prepare(`SELECT task_id,attempt_id,binding_revision FROM bot_dsh_dispatch_attempts
      WHERE account_id=? AND node_id=? AND bot_id=? AND space_id=? AND thread_id=? AND host_id=? AND session_id=?
      AND workspace_id=? AND grant_epoch=? AND switch_revision=? AND request_id=? LIMIT 2`).all(
      scope.accountId, scope.nodeId, scope.botId, scope.spaceId, scope.threadId, scope.hostId, scope.sessionId,
      scope.workspaceId, scope.grantEpoch, scope.switchRevision, scope.requestId);
    if (matches.length !== 1) return;
    const row = matches[0]!;
    return { taskId: String(row.task_id), attemptId: String(row.attempt_id), bindingRevision: Number(row.binding_revision) };
  }

  getLatestDshDispatchAttempt(scope: {
    accountId: string; nodeId: string; botId: string; spaceId: string; threadId: string; hostId: string; sessionId: string;
  }): BotDshDispatchAttemptRecord | null {
    const raw = this.#db.prepare(`SELECT attempt_id,task_id,request_id,account_id,node_id,bot_id,space_id,thread_id,host_id,workspace_id,session_id,grant_epoch,switch_revision,binding_revision,created_at
      FROM bot_dsh_dispatch_attempts
      WHERE account_id=? AND node_id=? AND bot_id=? AND space_id=? AND thread_id=? AND host_id=? AND session_id=?
      ORDER BY binding_revision DESC, created_at DESC LIMIT 1`).get(
      scope.accountId, scope.nodeId, scope.botId, scope.spaceId, scope.threadId, scope.hostId, scope.sessionId,
    ) as Record<string, unknown> | undefined;
    if (!raw) return null;
    return {
      taskId: String(raw.task_id),
      attemptId: String(raw.attempt_id),
      requestId: String(raw.request_id),
      accountId: String(raw.account_id),
      nodeId: String(raw.node_id),
      botId: String(raw.bot_id),
      spaceId: String(raw.space_id),
      threadId: String(raw.thread_id),
      hostId: String(raw.host_id),
      workspaceId: String(raw.workspace_id),
      sessionId: String(raw.session_id),
      grantEpoch: Number(raw.grant_epoch),
      switchRevision: Number(raw.switch_revision),
      bindingRevision: Number(raw.binding_revision),
      createdAt: Number(raw.created_at),
    };
  }

  findTimelineProjectionForAttempt(input: {
    taskId: string; attemptId: string; accountId: string; nodeId: string; botId: string; spaceId: string; threadId: string; hostId: string; sessionId: string;
  }): { taskId: string; attemptId: string; sourceRef: string; binding: DshTimelineBinding } | null {
    const raw = this.#db.prepare(`SELECT task_id,attempt_id,source_ref,account_id,node_id,bot_id,space_id,thread_id,host_id,workspace_id,session_id,tree_id,grant_epoch,policy_revision,binding_revision
      FROM bot_dsh_timeline_projections
      WHERE task_id=? AND attempt_id=? AND account_id=? AND node_id=? AND bot_id=? AND space_id=? AND thread_id=? AND host_id=? AND session_id=?`).get(
      input.taskId, input.attemptId, input.accountId, input.nodeId, input.botId, input.spaceId, input.threadId, input.hostId, input.sessionId,
    ) as Record<string, unknown> | undefined;
    if (!raw) return null;
    return {
      taskId: String(raw.task_id),
      attemptId: String(raw.attempt_id),
      sourceRef: String(raw.source_ref),
      binding: {
        accountId: String(raw.account_id),
        nodeId: String(raw.node_id),
        botId: String(raw.bot_id),
        spaceId: String(raw.space_id),
        threadId: String(raw.thread_id),
        hostId: String(raw.host_id),
        workspaceId: String(raw.workspace_id),
        sessionId: String(raw.session_id),
        treeId: String(raw.tree_id),
        grantEpoch: Number(raw.grant_epoch),
        policyRevision: Number(raw.policy_revision),
        bindingRevision: Number(raw.binding_revision),
      },
    };
  }

  createTimelineObserver(reader: TimelineSummaryReader, now?: () => number): TimelineObserver {
    return new TimelineObserver(this.#db, reader, now, {
      isRegistered: input => this.isTimelineProjectionRegistered(input),
    });
  }
  readonly skills: BotSkillStore;
  readonly privateRecords: PrivateLedger;
  readonly replyActions: ReplyActionLedger;
  #spaces?: BotSpaceStore;
  #spaceMemory?: BotSpaceMemory;
  #spaceTransfers?: BotSpaceTransferStore;
  #spaceLabels?: BotSpaceLabels;
  /** P7 cross-space transfer previews and single-use approvals (tables created on first use). */
  get spaceTransfers(): BotSpaceTransferStore { return this.#spaceTransfers ??= new BotSpaceTransferStore(this.#db); }
  /** P7 owner aliases for policy spaces; labels never widen policy (tables created on first use). */
  get spaceLabels(): BotSpaceLabels { return this.#spaceLabels ??= new BotSpaceLabels(this.#db); }
  /**
   * Drops a topic's P7 temporary contexts with their history and its pending transfers. With
   * `keepBinding: false` (topic deletion) the primary space binding is removed too.
   */
  forgetSpaceThread(botId: string, accountId: string, threadId: string, options: { readonly keepBinding: boolean }): void {
    for (const contextId of this.spaces.forgetContexts(botId, accountId, threadId)) {
      this.threads.clearContextHistory(botId, accountId, contextId);
    }
    this.spaceTransfers.forgetThread(botId, accountId, threadId);
    if (!options.keepBinding) this.spaces.forgetThread(botId, accountId, threadId);
  }
  /** P7 topic space bindings and temporary contexts (tables created on first use). */
  get spaces(): BotSpaceStore { return this.#spaces ??= new BotSpaceStore(this.#db, this.#taskNow); }
  /** Read-only projections must not bootstrap the space schema. */
  get spaceScopeReady(): boolean { return this.#spaces !== undefined; }
  /** P7 space and global memories, physically separate from legacy L1/L2 (tables created on first use). */
  get spaceMemory(): BotSpaceMemory { return this.#spaceMemory ??= new BotSpaceMemory(this.#db); }
  /** P7 owner-initiated classification of legacy memories, on this ledger's connection. */
  createSpaceMigration(deps: Omit<BotSpaceMigrationDeps, "now"> & { readonly now?: () => number }): BotSpaceMigration {
    return new BotSpaceMigration(this.#db, { ...deps, ...(deps.now ?? this.#taskNow ? { now: deps.now ?? this.#taskNow } : {}) });
  }
  /** Consistent online copy of the ledger, e.g. before a memory classification batch. */
  backupTo(path: string): void {
    this.#db.prepare("VACUUM INTO ?").run(path);
  }
  #closed = false;
  #onUsageChanged?: () => void;

  setOnUsageChanged(handler: (() => void) | undefined): void {
    this.#onUsageChanged = handler;
  }

  private notifyUsageChanged(): void {
    this.#onUsageChanged?.();
  }

  constructor(dbPath: string, options?: { readonly now?: () => number }) {
    this.#taskNow = options?.now;
    this.#db = new DatabaseSync(dbPath);
    // A simultaneous reopen can contend with the last connection's WAL checkpoint.
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.coord = new CoordLedger(this.#db);
    this.personal = new PersonalQueue(this.#db, this.#taskNow);
    this.dispatchConfig = new DispatchConfigLedger(this.#db, fn => this.runTransaction(fn));
    this.coord.hasDispatchOccupancy = planItemId => this.dispatchConfig.isOccupiedForPlan(planItemId);
    this.personalOpen = new PersonalOpen(this.#db);
    this.google = new BotGoogleStore(this.#db);
    this.connectorAccess = new ConnectorAccessStore(this.#db, fn => this.runTransaction(fn));
    this.cli = new BotCliStore(this.#db);
    this.mcp = new BotMcpStore(this.#db);
    this.mail = new BotMailStore(this.#db);
    this.appConnections = new BotAppConnectionStore(this.#db);
    this.groups = new BotGroupStore(this.#db);
    this.memories = new BotMemoryStore(this.#db);
    this.threads = new BotThreadStore(this.#db, (botId, accountId, threadId) => {
      this.coord.purge(botId, accountId, threadId);
      this.replyActions.purge(botId, accountId, threadId);
      this.privateRecords.purge(botId, accountId, threadId);
      this.dispatchConfig.purge(botId, accountId, undefined, threadId);
    }, (bot, account) => {
      const hidden = this.#db.prepare('SELECT threadId FROM coord_erasing WHERE botId=? AND accountId=?').all(bot, account)
        .map(row => String(row.threadId));
      if (hidden.length && this.#db.prepare("SELECT 1 FROM sqlite_master WHERE name='space_contexts'").get()) {
        for (const row of this.#db.prepare(`SELECT context_id FROM space_contexts c JOIN coord_erasing e
          ON e.botId=c.bot_id AND e.accountId=c.account_id AND e.threadId=c.display_thread_id
          WHERE c.bot_id=? AND c.account_id=?`).all(bot, account)) hidden.push(String(row.context_id));
      }
      return hidden;
    });
    this.skills = new BotSkillStore(this.#db);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS task_inputs (source_key TEXT PRIMARY KEY, digest TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS bot_dsh_timeline_projections (
        task_id TEXT NOT NULL, attempt_id TEXT NOT NULL, source_ref TEXT NOT NULL,
        account_id TEXT NOT NULL, node_id TEXT NOT NULL, bot_id TEXT NOT NULL, space_id TEXT NOT NULL, thread_id TEXT NOT NULL,
        host_id TEXT NOT NULL, workspace_id TEXT NOT NULL, session_id TEXT NOT NULL, tree_id TEXT NOT NULL,
        grant_epoch INTEGER NOT NULL, policy_revision INTEGER NOT NULL, binding_revision INTEGER NOT NULL,
        PRIMARY KEY(task_id, attempt_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bot_dsh_dispatch_attempts (
        attempt_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        host_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        grant_epoch INTEGER NOT NULL,
        switch_revision INTEGER NOT NULL,
        binding_revision INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS bot_dsh_dispatch_attempts_scope
        ON bot_dsh_dispatch_attempts(account_id, node_id, bot_id, space_id, thread_id, host_id, session_id, binding_revision DESC, created_at DESC);
      CREATE TABLE IF NOT EXISTS node_trust_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        signed_policy_json TEXT,
        policy_revision INTEGER,
        policy_expires_at INTEGER,
        last_trusted_now INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS consumed_challenges (
        challenge_id TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bot_grants (
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('enabled', 'disabled', 'revoked')),
        grant_epoch INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (bot_id, account_id)
      );

      CREATE TABLE IF NOT EXISTS turn_intents (
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        turn_id TEXT NOT NULL UNIQUE,
        thread_id TEXT NOT NULL,
        args_digest TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('intent', 'dispatched', 'completed', 'cancelled', 'failed', 'incomplete', 'unknown')
        ),
        model TEXT,
        usage_json TEXT,
        error_code TEXT,
        error_message TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (bot_id, account_id, request_id)
      );

      CREATE TABLE IF NOT EXISTS project_read_receipts (
        turn_id TEXT PRIMARY KEY REFERENCES turn_intents(turn_id) ON DELETE CASCADE,
        message_id TEXT NOT NULL REFERENCES thread_history_index(message_id) ON DELETE CASCADE,
        filter_digest TEXT NOT NULL, observed_at INTEGER NOT NULL,
        visible_count INTEGER NOT NULL CHECK(visible_count BETWEEN 0 AND 100)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS project_read_filter ON project_read_receipts(filter_digest,observed_at);

      CREATE INDEX IF NOT EXISTS idx_turn_intents_active
        ON turn_intents (bot_id, account_id, status);

      CREATE TABLE IF NOT EXISTS turn_evidence (
        turn_id TEXT PRIMARY KEY REFERENCES turn_intents(turn_id) ON DELETE CASCADE,
        message_id TEXT NOT NULL,
        evidence_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_turn_evidence_message ON turn_evidence (message_id);

      CREATE TABLE IF NOT EXISTS failed_turn_messages (
        turn_id TEXT PRIMARY KEY REFERENCES turn_intents(turn_id) ON DELETE CASCADE,
        message_id TEXT NOT NULL,
        text TEXT NOT NULL,
        error_code TEXT NOT NULL,
        error_message TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_failed_turn_messages_message ON failed_turn_messages (message_id);

      CREATE TABLE IF NOT EXISTS user_model_prefs (
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        model TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        reasoning_effort TEXT,
        PRIMARY KEY (bot_id, account_id)
      );

      CREATE TABLE IF NOT EXISTS account_daily_usage (
        day_key TEXT NOT NULL,
        account_id TEXT NOT NULL,
        turns_count INTEGER NOT NULL DEFAULT 0,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        search_calls INTEGER NOT NULL DEFAULT 0,
        browser_pages INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (day_key, account_id)
      );

      CREATE TABLE IF NOT EXISTS account_token_reservations (
        turn_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        day_key TEXT NOT NULL,
        tokens INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS personal_bot_definitions (
        bot_id TEXT PRIMARY KEY,
        platform_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        owner_account_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        display_name TEXT NOT NULL,
        avatar TEXT,
        deleted INTEGER NOT NULL,
        ready INTEGER NOT NULL DEFAULT 0,
        instructions TEXT NOT NULL DEFAULT '',
        settings_revision INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS personal_bot_operations (
        operation_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        platform_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        command_digest TEXT NOT NULL,
        result_json TEXT,
        acknowledged INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS bot_schedules (
        schedule_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        name TEXT,
        cron TEXT,
        run_at INTEGER,
        status TEXT NOT NULL CHECK (
          status IN ('pending', 'active', 'paused', 'revoked', 'deleted', 'completed')
        ),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_bot_schedules_owner
        ON bot_schedules (bot_id, account_id, status);

      CREATE TABLE IF NOT EXISTS confirmations (
        confirm_id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        tool_call_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        args_digest TEXT NOT NULL,
        args_preview_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('pending', 'approved', 'declined', 'expired', 'cancelled', 'revoked')
        ),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        settled_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_confirmations_owner
        ON confirmations (bot_id, account_id, status);
      CREATE INDEX IF NOT EXISTS idx_confirmations_turn
        ON confirmations (turn_id, status);

      CREATE INDEX IF NOT EXISTS idx_turn_intents_group_thread
        ON turn_intents (thread_id) WHERE thread_id GLOB 'group:*';
      CREATE TRIGGER IF NOT EXISTS bot_groups_purge_engine_records AFTER DELETE ON bot_groups BEGIN
        DELETE FROM confirmations WHERE turn_id IN (
          SELECT turn_id FROM turn_intents WHERE thread_id GLOB 'group:*' AND thread_id = 'group:' || old.group_id
        );
        DELETE FROM turn_intents WHERE thread_id GLOB 'group:*' AND thread_id = 'group:' || old.group_id;
      END;

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        event TEXT NOT NULL,
        node_id TEXT NOT NULL,
        bot_id TEXT,
        account_id TEXT,
        subject TEXT,
        outcome TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_log_at
        ON audit_log (at DESC);

      CREATE TABLE IF NOT EXISTS browser_egress_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        node_id TEXT NOT NULL,
        bot_id TEXT,
        account_id TEXT,
        target_host TEXT NOT NULL,
        target_port INTEGER NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'blocked')),
        reason TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_browser_egress_audit_at
        ON browser_egress_audit (at DESC);

      CREATE TABLE IF NOT EXISTS bot_computer_settings (
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        exec_policy TEXT NOT NULL DEFAULT 'smart' CHECK (exec_policy IN ('smart', 'auto_safe', 'always_ask')),
        auto_review_json TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (bot_id, account_id)
      );

      CREATE TABLE IF NOT EXISTS bot_dsh_dispatch_settings (
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        revision INTEGER NOT NULL,
        PRIMARY KEY (bot_id, account_id)
      );

      CREATE TABLE IF NOT EXISTS revoked_login_sessions (
        login_session_id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        revoked_at INTEGER NOT NULL,
        retain_until INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_revoked_login_sessions_retain
        ON revoked_login_sessions (retain_until);
    `);

    // NULL preserves the original browser policy. Command preferences never opt users in.
    const computerCols = this.#db.prepare("PRAGMA table_info(bot_computer_settings)").all() as Array<{ name: string }>;
    if (!computerCols.some(col => col.name === "auto_review_json")) {
      this.#db.exec("ALTER TABLE bot_computer_settings ADD COLUMN auto_review_json TEXT;");
    }

    // Older `user_model_prefs` tables lack the nullable reasoning effort (NULL = model default).
    const prefCols = this.#db.prepare("PRAGMA table_info(user_model_prefs)").all() as Array<{ name: string }>;
    if (!prefCols.some(col => col.name === "reasoning_effort")) {
      this.#db.exec("ALTER TABLE user_model_prefs ADD COLUMN reasoning_effort TEXT;");
    }

    // Smoothly migrate existing `confirmations` tables to persist optional `allow_turn_grant`.
    const confirmCols = this.#db.prepare("PRAGMA table_info(confirmations)").all() as Array<{ name: string }>;
    if (!confirmCols.some(col => col.name === "allow_turn_grant")) {
      this.#db.exec("ALTER TABLE confirmations ADD COLUMN allow_turn_grant INTEGER NOT NULL DEFAULT 0;");
    }

    // Smoothly migrate `personal_bot_definitions` with Phase 1 agent profile columns.
    const personalCols = this.#db.prepare("PRAGMA table_info(personal_bot_definitions)").all() as Array<{ name: string }>;
    const personalColNames = new Set(personalCols.map(col => col.name));
    if (!personalColNames.has("persona_preset")) {
      this.#db.exec("ALTER TABLE personal_bot_definitions ADD COLUMN persona_preset TEXT NOT NULL DEFAULT 'default';");
    }
    if (!personalColNames.has("memory_enabled")) {
      this.#db.exec("ALTER TABLE personal_bot_definitions ADD COLUMN memory_enabled INTEGER NOT NULL DEFAULT 1;");
    }
    if (!personalColNames.has("inherit_account_memory")) {
      this.#db.exec("ALTER TABLE personal_bot_definitions ADD COLUMN inherit_account_memory INTEGER NOT NULL DEFAULT 1;");
    }
    if (!personalColNames.has("disabled_skill_ids_json")) {
      this.#db.exec("ALTER TABLE personal_bot_definitions ADD COLUMN disabled_skill_ids_json TEXT NOT NULL DEFAULT '[]';");
    }

    // Smoothly migrate existing M1/M2 `node_trust_state` tables with M3 sync columns.
    const trustCols = this.#db.prepare("PRAGMA table_info(node_trust_state)").all() as Array<{ name: string }>;
    const trustColNames = new Set(trustCols.map(col => col.name));
    if (!trustColNames.has("bot_trust_state_json")) {
      this.#db.exec("ALTER TABLE node_trust_state ADD COLUMN bot_trust_state_json TEXT;");
    }
    // Pre-v15 single-key keyset columns; trust now lives in bot_trust_state_json only.
    for (const legacy of ["keyset_json", "platform_keyset_json"]) {
      if (trustColNames.has(legacy)) this.#db.exec(`ALTER TABLE node_trust_state DROP COLUMN ${legacy};`);
    }
    if (!trustColNames.has("control_cursor")) {
      this.#db.exec("ALTER TABLE node_trust_state ADD COLUMN control_cursor INTEGER NOT NULL DEFAULT 0;");
    }
    if (!trustColNames.has("last_report_revision")) {
      this.#db.exec("ALTER TABLE node_trust_state ADD COLUMN last_report_revision INTEGER NOT NULL DEFAULT 0;");
    }

    // Ensure singleton row exists
    this.privateRecords = new PrivateLedger(this.#db, fn => this.runTransaction(fn));
    this.replyActions = new ReplyActionLedger(this.#db, fn => this.runTransaction(fn));
    this.#db
      .prepare(`
        INSERT OR IGNORE INTO node_trust_state (id, last_trusted_now, updated_at)
        VALUES (1, 0, ?)
      `)
      .run(Date.now());
  }

  private runTransaction<T>(fn: () => T): T {
    if (this.#db.isTransaction) return this.coord.atomic(fn);
    this.#db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.#db.exec("COMMIT;");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK;");
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Personal Bot definitions, settings and sync results
  // -------------------------------------------------------------------------

  getPersonalBotDefinition(botId: string): PersonalBotDefinition | null {
    const row = this.#db.prepare(`
      SELECT bot_id AS botId, platform_id AS platformId, node_id AS nodeId,
        owner_account_id AS ownerAccountId, operation_id AS operationId,
        revision, display_name AS displayName, avatar, deleted, ready
      FROM personal_bot_definitions WHERE bot_id = ?
    `).get(botId) as (Omit<PersonalBotDefinition, "deleted" | "ready"> & { deleted: number; ready: number }) | undefined;
    return row ? { ...row, deleted: row.deleted === 1, ready: row.ready === 1 } : null;
  }

  listPersonalBotDefinitions(): PersonalBotDefinition[] {
    const rows = this.#db.prepare("SELECT bot_id FROM personal_bot_definitions").all() as Array<{ bot_id: string }>;
    return rows.flatMap(({ bot_id }) => {
      const definition = this.getPersonalBotDefinition(bot_id);
      return definition ? [definition] : [];
    });
  }

  beginPersonalOperation(
    command: BotPersonalCommand,
    commandDigest: string,
  ): PersonalBotDefinition | null {
    const { operationId, botId, platformId, nodeId, ownerAccountId, revision, change } = command;
    return this.runTransaction(() => {
      const previous = this.#db.prepare(`
        SELECT command_digest, result_json FROM personal_bot_operations WHERE operation_id = ?
      `).get(operationId) as { command_digest: string; result_json: string | null } | undefined;
      if (previous && previous.command_digest !== commandDigest) {
        throw new BotError("auth/invalid", "personal operation ID reused for a different command");
      }
      if (previous?.result_json) {
        this.#db.prepare("UPDATE personal_bot_operations SET acknowledged = 0 WHERE operation_id = ?")
          .run(operationId);
        return null;
      }
      if (!previous) {
        this.#db.prepare(`
          INSERT INTO personal_bot_operations (operation_id, bot_id, platform_id, node_id, command_digest)
          VALUES (?, ?, ?, ?, ?)
        `).run(operationId, botId, platformId, nodeId, commandDigest);
      }

      const fail = (error: NonNullable<BotPersonalNodeAck["error"]>) => {
        this.savePersonalOperationResult({ operationId, botId, revision, status: "failed", descriptor: null, error });
        return null;
      };
      const current = this.getPersonalBotDefinition(botId);
      if (current?.operationId === operationId) return current;
      if (current && (current.revision >= revision || current.ownerAccountId !== ownerAccountId ||
          current.platformId !== platformId || current.nodeId !== nodeId ||
          (current.deleted && change.type === "upsert"))) return fail("revision-conflict");

      const deleted = change.type === "delete";
      this.#db.prepare(`
        INSERT INTO personal_bot_definitions (
          bot_id, platform_id, node_id, owner_account_id, operation_id, revision, display_name, avatar, deleted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (bot_id) DO UPDATE SET
          operation_id = excluded.operation_id, revision = excluded.revision,
          display_name = excluded.display_name, avatar = excluded.avatar, deleted = excluded.deleted, ready = 0,
          instructions = CASE WHEN excluded.deleted = 1 THEN '' ELSE personal_bot_definitions.instructions END
      `).run(botId, platformId, nodeId, ownerAccountId, operationId, revision,
        change.type === "upsert" ? change.displayName : "", change.type === "upsert" ? change.avatar : null, deleted ? 1 : 0);
      if (deleted) this.groups.removeDeletedBotMemberships(nodeId, botId, undefined, current?.displayName);
      return this.getPersonalBotDefinition(botId);
    });
  }

  private savePersonalOperationResult(ack: BotPersonalNodeAck): void {
    this.#db.prepare(`
      UPDATE personal_bot_operations SET result_json = ?, acknowledged = 0
      WHERE operation_id = ? AND result_json IS NULL
    `).run(JSON.stringify(ack), ack.operationId);
  }

  finishPersonalOperation(ack: BotPersonalNodeAck): void {
    this.runTransaction(() => {
      if (ack.status === "applied") {
        const result = this.#db.prepare(`
          UPDATE personal_bot_definitions SET ready = 1 WHERE bot_id = ? AND operation_id = ? AND revision = ?
        `).run(ack.botId, ack.operationId, ack.revision);
        if (Number(result.changes) !== 1) throw new BotError("internal/error", "personal definition changed during activation");
      }
      this.savePersonalOperationResult(ack);
    });
  }

  listPersonalAcknowledgements(platformId: string, nodeId: string, limit: number): BotPersonalNodeAck[] {
    const rows = this.#db.prepare(`
      SELECT result_json FROM personal_bot_operations
      WHERE platform_id = ? AND node_id = ? AND acknowledged = 0 AND result_json IS NOT NULL
      ORDER BY rowid LIMIT ?
    `).all(platformId, nodeId, limit) as Array<{ result_json: string }>;
    return rows.map(row => JSON.parse(row.result_json) as BotPersonalNodeAck);
  }

  acknowledgePersonalOperations(acks: readonly BotPersonalNodeAck[]): void {
    if (acks.length === 0) return;
    this.runTransaction(() => {
      const update = this.#db.prepare("UPDATE personal_bot_operations SET acknowledged = 1 WHERE operation_id = ?");
      for (const ack of acks) update.run(ack.operationId);
    });
  }

  getSharedSpeakerPersona(botId: string, ownerAccountId: string): PersonalBotSettingsProfile["personaPreset"] {
    const row = this.#db.prepare(`
      SELECT persona_preset FROM personal_bot_definitions
      WHERE bot_id = ? AND owner_account_id = ? AND ready = 1 AND deleted = 0
    `).get(botId, ownerAccountId);
    return isBotPersonaPreset(row?.persona_preset) ? row.persona_preset : "default";
  }

  getPersonalSettings(botId: string, accountId: string): BotPersonalSettings {
    const settings = this.#db.prepare(`
      SELECT settings_revision AS revision, instructions FROM personal_bot_definitions
      WHERE bot_id = ? AND owner_account_id = ? AND ready = 1 AND deleted = 0
    `).get(botId, accountId) as unknown as BotPersonalSettings | undefined;
    if (!settings) throw new BotError("permission/denied", "personal Bot owner required");
    return { revision: settings.revision, instructions: settings.instructions };
  }

  getPersonalSettingsProfile(botId: string, accountId: string): PersonalBotSettingsProfile {
    const row = this.#db.prepare(`
      SELECT settings_revision, instructions, persona_preset, memory_enabled, inherit_account_memory, disabled_skill_ids_json
      FROM personal_bot_definitions
      WHERE bot_id = ? AND owner_account_id = ? AND ready = 1 AND deleted = 0
    `).get(botId, accountId) as
      | {
          settings_revision: number;
          instructions: string;
          persona_preset: string;
          memory_enabled: number;
          inherit_account_memory: number;
          disabled_skill_ids_json: string;
        }
      | undefined;
    if (!row) throw new BotError("permission/denied", "personal Bot owner required");
    let disabledSkillIds: string[] = [];
    try {
      const parsed = JSON.parse(row.disabled_skill_ids_json);
      if (Array.isArray(parsed)) disabledSkillIds = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      disabledSkillIds = [];
    }
    return {
      revision: row.settings_revision,
      instructions: row.instructions,
      personaPreset: isBotPersonaPreset(row.persona_preset) ? row.persona_preset : "default",
      memoryEnabled: row.memory_enabled !== 0,
      inheritAccountMemory: row.inherit_account_memory !== 0,
      disabledSkillIds,
    };
  }

  setPersonalSettings(botId: string, accountId: string, expectedRevision: number, instructions: string): BotPersonalSettings {
    if (!checkBotPersonalLegacyInstructions(instructions)) {
      throw new BotError("protocol/args-invalid", "invalid personal Bot settings");
    }
    const updated = parseBotPersonalSettings({ revision: expectedRevision + 1, instructions });
    if (!updated || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new BotError("protocol/args-invalid", "invalid personal Bot settings");
    }
    return this.runTransaction(() => {
      const current = this.getPersonalSettings(botId, accountId);
      if (current.revision !== expectedRevision) throw new BotError("personal/settings-conflict");
      this.#db.prepare("UPDATE personal_bot_definitions SET settings_revision = ?, instructions = ? WHERE bot_id = ?")
        .run(updated.revision, updated.instructions, botId);
      return { revision: updated.revision, instructions: updated.instructions };
    });
  }

  setPersonalSettingsProfile(
    botId: string,
    accountId: string,
    args: BotPersonalSettingsSetArgs,
  ): PersonalBotSettingsProfile {
    const parsedArgs = parseBotPersonalSettingsSetArgs(args);
    if (!parsedArgs) {
      throw new BotError("protocol/args-invalid", "invalid personal Bot profile settings");
    }
    return this.runTransaction(() => {
      const current = this.getPersonalSettingsProfile(botId, accountId);
      if (current.revision !== parsedArgs.expectedRevision) {
        throw new BotError("personal/settings-conflict");
      }
      const next: PersonalBotSettingsProfile = {
        revision: current.revision + 1,
        instructions: parsedArgs.instructions ?? current.instructions,
        personaPreset: parsedArgs.personaPreset ?? current.personaPreset,
        memoryEnabled: parsedArgs.memoryEnabled ?? current.memoryEnabled,
        inheritAccountMemory: parsedArgs.inheritAccountMemory ?? current.inheritAccountMemory,
        disabledSkillIds: parsedArgs.disabledSkillIds ?? current.disabledSkillIds,
      };
      const validated = parseBotPersonalSettings(next);
      if (!validated) {
        throw new BotError("protocol/args-invalid", "invalid personal Bot profile settings");
      }
      this.#db.prepare(`
        UPDATE personal_bot_definitions
        SET settings_revision = ?, instructions = ?, persona_preset = ?,
            memory_enabled = ?, inherit_account_memory = ?, disabled_skill_ids_json = ?
        WHERE bot_id = ? AND owner_account_id = ?
      `).run(
        next.revision,
        next.instructions,
        next.personaPreset,
        next.memoryEnabled ? 1 : 0,
        next.inheritAccountMemory ? 1 : 0,
        JSON.stringify(next.disabledSkillIds),
        botId,
        accountId,
      );
      return next;
    });
  }

  // -------------------------------------------------------------------------
  // Trust state, signed policy snapshot & monotonic trusted clock
  // -------------------------------------------------------------------------

  getTrustedClockHighWater(): number {
    const row = this.#db
      .prepare("SELECT last_trusted_now FROM node_trust_state WHERE id = 1")
      .get() as { last_trusted_now: number } | undefined;
    return row?.last_trusted_now ?? 0;
  }

  advanceTrustedClock(serverTimeMs: number, updatedAt = Date.now()): number {
    if (!Number.isSafeInteger(serverTimeMs) || serverTimeMs < 0) {
      throw new BotError("auth/time-untrusted", "invalid trusted timestamp");
    }
    return this.runTransaction(() => {
      const current = this.getTrustedClockHighWater();
      const next = Math.max(current, serverTimeMs);
      this.#db
        .prepare("UPDATE node_trust_state SET last_trusted_now = ?, updated_at = ? WHERE id = 1")
        .run(next, updatedAt);
      return next;
    });
  }

  /**
   * Unified platform trust (root-signed bundle state, DSH + Bot leaf keys). Rows written by the
   * pre-v15 single-key BotTrustState do not parse and are re-bootstrapped from the platform.
   */
  saveTrustState(state: TrustState, now = Date.now()): void {
    const parsed = parseTrustState(state);
    if (!parsed) throw new BotError("auth/invalid", "invalid TrustState");
    this.#db
      .prepare("UPDATE node_trust_state SET bot_trust_state_json = ?, updated_at = ? WHERE id = 1")
      .run(JSON.stringify(parsed), now);
  }

  getTrustState(): TrustState | null {
    const row = this.#db
      .prepare("SELECT bot_trust_state_json FROM node_trust_state WHERE id = 1")
      .get() as { bot_trust_state_json: string | null } | undefined;
    if (!row?.bot_trust_state_json) return null;
    try {
      return parseTrustState(JSON.parse(row.bot_trust_state_json));
    } catch {
      return null;
    }
  }

  /** Effective keyset (document + permanently revoked kids) for verifying Bot objects and signed time. */
  getKeyset(): TrustKeyset | null {
    const state = this.getTrustState();
    return state ? trustEffectiveKeyset(state) : null;
  }

  getControlCursor(): number {
    const row = this.#db
      .prepare("SELECT control_cursor FROM node_trust_state WHERE id = 1")
      .get() as { control_cursor: number } | undefined;
    return row?.control_cursor ?? 0;
  }

  setControlCursor(cursor: number, now = Date.now()): void {
    if (!Number.isSafeInteger(cursor) || cursor < 0) {
      throw new BotError("protocol/args-invalid", "invalid control cursor");
    }
    this.#db
      .prepare("UPDATE node_trust_state SET control_cursor = max(control_cursor, ?), updated_at = ? WHERE id = 1")
      .run(cursor, now);
  }

  getLastReportRevision(): number {
    const row = this.#db
      .prepare("SELECT last_report_revision FROM node_trust_state WHERE id = 1")
      .get() as { last_report_revision: number } | undefined;
    return row?.last_report_revision ?? 0;
  }

  setLastReportRevision(revision: number, now = Date.now()): void {
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new BotError("protocol/args-invalid", "invalid report revision");
    }
    this.#db
      .prepare("UPDATE node_trust_state SET last_report_revision = max(last_report_revision, ?), updated_at = ? WHERE id = 1")
      .run(revision, now);
  }

  recordLoginRevocation(revocation: BotLoginRevocation, now = Date.now(), controlCursor?: number): void {
    const parsed = parseBotLoginRevocation(revocation);
    if (!parsed) throw new BotError("auth/invalid", "invalid BotLoginRevocation");
    this.runTransaction(() => {
      this.#db
        .prepare(`
          INSERT INTO revoked_login_sessions (login_session_id, node_id, account_id, operation_id, revoked_at, retain_until)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(login_session_id) DO UPDATE SET
            retain_until = max(retain_until, excluded.retain_until),
            operation_id = excluded.operation_id
        `)
        .run(
          parsed.loginSessionId,
          parsed.nodeId,
          parsed.accountId,
          parsed.operationId,
          parsed.revokedAt,
          parsed.retainUntil,
        );
      if (controlCursor !== undefined) {
        this.#db
          .prepare("UPDATE node_trust_state SET control_cursor = max(control_cursor, ?), updated_at = ? WHERE id = 1")
          .run(controlCursor, now);
      }
    });
  }

  isLoginSessionRevoked(loginSessionId: string, now: number): boolean {
    const row = this.#db
      .prepare("SELECT retain_until FROM revoked_login_sessions WHERE login_session_id = ?")
      .get(loginSessionId) as { retain_until: number } | undefined;
    return row !== undefined && row.retain_until > now;
  }

  pruneExpiredLoginRevocations(now: number): number {
    const res = this.#db
      .prepare("DELETE FROM revoked_login_sessions WHERE retain_until <= ?")
      .run(now);
    return Number(res.changes);
  }

  saveSignedPolicy(
    signedPolicy: BotSigned<"bot-policy">,
    now = Date.now(),
    options: { allowRevisionReset?: boolean; controlCursor?: number; onSaved?: () => void } = {},
  ): void {
    const parsed = parseBotSigned(signedPolicy);
    if (!parsed || parsed.purpose !== "bot-policy") {
      throw new BotError("auth/invalid", "invalid signed bot-policy envelope");
    }
    const payload = parsed.payload;
    this.runTransaction(() => {
      const prev = this.#db
        .prepare("SELECT policy_revision FROM node_trust_state WHERE id = 1")
        .get() as { policy_revision: number | null } | undefined;
      if (
        !options.allowRevisionReset &&
        prev?.policy_revision != null &&
        payload.policyRevision < prev.policy_revision
      ) {
        throw new BotError("permission/denied", "policy revision rollback rejected");
      }
      const prior = this.getSignedPolicy()?.payload;
      const oldReview = prior?.localReview, newReview = payload.localReview;
      if (prior?.nodeEpoch === payload.nodeEpoch && oldReview && newReview && !options.allowRevisionReset
        && (newReview.revision < oldReview.revision || (newReview.revision === oldReview.revision
          && botCanonicalJson(newReview) !== botCanonicalJson(oldReview)))) {
        throw new BotError("permission/denied", "inconsistent local review revision");
      }

      if (options.controlCursor !== undefined) {
        this.#db
          .prepare(`
            UPDATE node_trust_state
            SET signed_policy_json = ?, policy_revision = ?, policy_expires_at = ?,
                control_cursor = max(control_cursor, ?), updated_at = ?
            WHERE id = 1
          `)
          .run(JSON.stringify(parsed), payload.policyRevision, payload.expiresAt, options.controlCursor, now);
      } else {
        this.#db
          .prepare(`
            UPDATE node_trust_state
            SET signed_policy_json = ?, policy_revision = ?, policy_expires_at = ?, updated_at = ?
            WHERE id = 1
          `)
          .run(JSON.stringify(parsed), payload.policyRevision, payload.expiresAt, now);
      }

      // Synchronize authoritative bot_grants mirror atomically with policy snapshot
      const seenKeys = new Set<string>();
      const upsertGrant = this.#db.prepare(`
        INSERT INTO bot_grants (bot_id, account_id, status, grant_epoch, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(bot_id, account_id) DO UPDATE SET
          status = excluded.status,
          grant_epoch = excluded.grant_epoch,
          updated_at = excluded.updated_at
      `);
      for (const grant of payload.grants) {
        seenKeys.add(`${grant.botId}\0${grant.accountId}`);
        const prev = this.getGrantStatus(grant.botId, grant.accountId);
        if (prev && (grant.status !== "enabled" || grant.grantEpoch !== prev.grantEpoch)) {
          this.clearBrowserReview(grant.botId, grant.accountId, now);
          this.privateRecords.purge(grant.botId, grant.accountId, undefined, now);
          this.replyActions.purge(grant.botId, grant.accountId);
        }
        upsertGrant.run(grant.botId, grant.accountId, grant.status, grant.grantEpoch, now);
      }

      // Any previously enabled grant omitted from the complete snapshot becomes revoked
      const existingGrants = this.#db
        .prepare("SELECT bot_id, account_id, status, grant_epoch FROM bot_grants")
        .all() as Array<{ bot_id: string; account_id: string; status: BotGrantStatus; grant_epoch: number }>;
      for (const row of existingGrants) {
        if (!seenKeys.has(`${row.bot_id}\0${row.account_id}`) && row.status !== "revoked") {
          this.clearBrowserReview(row.bot_id, row.account_id, now);
          this.privateRecords.purge(row.bot_id, row.account_id, undefined, now);
          this.replyActions.purge(row.bot_id, row.account_id);
          upsertGrant.run(row.bot_id, row.account_id, "revoked", row.grant_epoch + 1, now);
        }
      }

      // Removing a model or computer permission in a signed policy must not silently switch
      // a reviewer or reactivate the previous opt-in when the grant is restored later.
      const reviewers = this.#db.prepare(`SELECT bot_id, account_id, auto_review_json FROM bot_computer_settings
        WHERE auto_review_json IS NOT NULL`).all();
      const policies = new Map(payload.accountPolicies.map(policy => [policy.accountId, policy]));
      // A missed revision can contain removal followed by re-grant while the node was offline.
      const continuous = oldReview && newReview && prior?.nodeEpoch === payload.nodeEpoch
        && newReview.revision <= oldReview.revision + 1;
      const localAccounts = new Set(continuous ? newReview.accountIds : []);
      for (const { bot_id, account_id, auto_review_json } of reviewers) {
        const bot = String(bot_id), account = String(account_id);
        const policy = policies.get(account);
        const preference = storedReviewPreference(auto_review_json);
        const reviewer = preference?.reviewModelId;
        if (policy?.status !== "enabled" || !policy.permissions.computer || (reviewer && !policy.allowedModels.includes(reviewer))
          || (preference?.route === "node" && !localAccounts.has(account))) {
          this.clearBrowserReview(bot, account, now);
        }
      }

      const knownNames = new Map<string, string>();
      const personalRows = this.#db
        .prepare("SELECT bot_id, display_name FROM personal_bot_definitions WHERE node_id = ? AND trim(display_name) <> ''")
        .all(payload.nodeId) as Array<{ bot_id: string; display_name: string }>;
      for (const row of personalRows) knownNames.set(row.bot_id, row.display_name);
      this.groups.removeUnavailableBotMemberships(
        payload.nodeId,
        payload.bots.filter(bot => bot.status === "enabled").map(bot => bot.botId),
        now,
        knownNames,
      );
      if (payload.sharedGroups !== undefined) this.groups.applySharedGroups(payload.nodeId, payload.sharedGroups, now);

      // Synchronize login revocations carried in snapshot and prune expired entries
      const upsertRev = this.#db.prepare(`
        INSERT INTO revoked_login_sessions (login_session_id, node_id, account_id, operation_id, revoked_at, retain_until)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(login_session_id) DO UPDATE SET
          retain_until = max(retain_until, excluded.retain_until),
          operation_id = excluded.operation_id
      `);
      for (const rev of payload.revokedLoginSessions) {
        upsertRev.run(rev.loginSessionId, rev.nodeId, rev.accountId, rev.operationId, rev.revokedAt, rev.retainUntil);
      }
      this.#db.prepare("DELETE FROM revoked_login_sessions WHERE retain_until <= ?").run(now);
      options.onSaved?.();
    });
  }

  clearSignedPolicy(now = Date.now()): void {
    this.#db
      .prepare(`
        UPDATE node_trust_state
        SET signed_policy_json = NULL, policy_revision = NULL, policy_expires_at = NULL, updated_at = ?
        WHERE id = 1
      `)
      .run(now);
  }

  getSignedPolicy(): BotSigned<"bot-policy"> | null {
    const row = this.#db
      .prepare("SELECT signed_policy_json FROM node_trust_state WHERE id = 1")
      .get() as { signed_policy_json: string | null } | undefined;
    if (!row?.signed_policy_json) return null;
    try {
      const parsed = parseBotSigned(JSON.parse(row.signed_policy_json));
      return parsed && parsed.purpose === "bot-policy" ? parsed : null;
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Handshake single-use challenge store
  // -------------------------------------------------------------------------

  hasConsumedChallenge(challengeId: string): boolean {
    const row = this.#db
      .prepare("SELECT 1 AS found FROM consumed_challenges WHERE challenge_id = ?")
      .get(challengeId) as { found: number } | undefined;
    return row?.found === 1;
  }

  consumeChallenge(challengeId: string, expiresAt: number, now = Date.now()): boolean {
    const res = this.#db
      .prepare(`
        INSERT OR IGNORE INTO consumed_challenges (challenge_id, expires_at, consumed_at)
        VALUES (?, ?, ?)
      `)
      .run(challengeId, expiresAt, now);
    return Number(res.changes) === 1;
  }

  pruneExpiredChallenges(now = Date.now()): number {
    const res = this.#db
      .prepare("DELETE FROM consumed_challenges WHERE expires_at <= ?")
      .run(now);
    return Number(res.changes);
  }

  // -------------------------------------------------------------------------
  // Turn requestId idempotency, serial concurrency & crash recovery
  // -------------------------------------------------------------------------

  private mapTurnRow(row: {
    bot_id: string;
    account_id: string;
    request_id: string;
    turn_id: string;
    thread_id: string;
    args_digest: string;
    status: BotTurnIntentStatus;
    model: string | null;
    usage_json: string | null;
    error_code: string | null;
    error_message: string | null;
    created_at: number;
    updated_at: number;
  }): BotTurnIntentRecord {
    return {
      botId: row.bot_id,
      accountId: row.account_id,
      requestId: row.request_id,
      turnId: row.turn_id,
      threadId: row.thread_id,
      argsDigest: row.args_digest,
      status: row.status,
      model: row.model,
      usage: row.usage_json ? (JSON.parse(row.usage_json) as BotTurnUsage) : null,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  beginTurnIntent(input: {
    botId: string;
    accountId: string;
    requestId: string;
    turnId: string;
    threadId: string;
    argsDigest: string;
    model?: string | null;
    accountQuotas?: { maxDailyTurns: number; maxDailyTokens: number };
    quotaAccountId?: string;
    now?: number;
  }): BeginTurnIntentResult {
    const now = input.now ?? Date.now();
    return this.runTransaction(() => {
      const existing = this.#db
        .prepare(`
          SELECT * FROM turn_intents
          WHERE bot_id = ? AND account_id = ? AND request_id = ?
        `)
        .get(input.botId, input.accountId, input.requestId) as
        | Parameters<BotLedger["mapTurnRow"]>[0]
        | undefined;

      if (existing) {
        const record = this.mapTurnRow(existing);
        if (record.argsDigest !== input.argsDigest) {
          return { kind: "conflict", record };
        }
        if (record.status === "unknown") {
          return { kind: "unknown", record };
        }
        if (record.status === "intent" || record.status === "dispatched") {
          return { kind: "in_flight", record };
        }
        return { kind: "settled", record };
      }

      // Enforce single-user single-bot serial concurrency (= 1 active turn)
      const active = this.#db
        .prepare(`
          SELECT turn_id FROM turn_intents
          WHERE bot_id = ? AND account_id = ? AND status IN ('intent', 'dispatched')
          LIMIT 1
        `)
        .get(input.botId, input.accountId) as { turn_id: string } | undefined;
      if (active) {
        return { kind: "busy", activeTurnId: active.turn_id };
      }

      this.#db
        .prepare(`
          INSERT INTO turn_intents (
            bot_id, account_id, request_id, turn_id, thread_id, args_digest,
            status, model, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'intent', ?, ?, ?)
        `)
        .run(
          input.botId,
          input.accountId,
          input.requestId,
          input.turnId,
          input.threadId,
          input.argsDigest,
          input.model ?? null,
          now,
          now,
        );

      const reserved = input.accountQuotas
        ? this.reserveAccountTurn(input.quotaAccountId ?? input.accountId, input.turnId, input.accountQuotas, now)
        : undefined;
      if (reserved !== undefined) queueMicrotask(() => this.notifyUsageChanged());
      return {
        kind: "created",
        ...(reserved === undefined ? {} : { tokenReservation: reserved.reserved, remainingDailyTokens: reserved.available }),
        record: {
          botId: input.botId,
          accountId: input.accountId,
          requestId: input.requestId,
          turnId: input.turnId,
          threadId: input.threadId,
          argsDigest: input.argsDigest,
          status: "intent",
          model: input.model ?? null,
          usage: null,
          errorCode: null,
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
        },
      };
    });
  }

  markTurnDispatched(turnId: string, now = Date.now()): void {
    const res = this.#db
      .prepare(`
        UPDATE turn_intents
        SET status = 'dispatched', updated_at = ?
        WHERE turn_id = ? AND status = 'intent'
      `)
      .run(now, turnId);
    if (Number(res.changes) !== 1) {
      throw new BotError("turn/not-found", `turn ${turnId} is not in intent state`);
    }
  }

  settleTurn(
    turnId: string,
    status: BotTurnTerminalStatus,
    details: {
      usage?: BotTurnUsage;
      estimatedTokens?: number;
      errorCode?: string;
      errorMessage?: string;
    } = {},
    now = Date.now(),
  ): void {
    const reservation = this.#db.prepare(`
      SELECT account_id, day_key, tokens FROM account_token_reservations WHERE turn_id = ?
    `).get(turnId) as { account_id: string; day_key: string; tokens: number } | undefined;
    if (!reservation) {
      this.runTransaction(() => this.writeTurnSettlement(turnId, status, details, now));
      return;
    }
    this.runTransaction(() => {
      const result = this.#db.prepare("DELETE FROM account_token_reservations WHERE turn_id = ?").run(turnId);
      if (Number(result.changes) !== 1) return;
      const actualTokens = details.usage?.totalTokens ?? 0;
      const fallbackEstimate =
        typeof details.estimatedTokens === "number" && Number.isSafeInteger(details.estimatedTokens) && details.estimatedTokens >= 0
          ? details.estimatedTokens
          : reservation.tokens;
      const charge = Number.isSafeInteger(actualTokens) && actualTokens > 0
        ? actualTokens
        : status === "completed" || status === "cancelled" || status === "failed" || status === "incomplete"
          ? Math.min(fallbackEstimate, reservation.tokens)
          : reservation.tokens;
      const delta = charge - reservation.tokens;
      this.#db.prepare(`
        UPDATE account_daily_usage
        SET tokens_used = max(0, min(?, tokens_used + ?)), updated_at = ?
        WHERE day_key = ? AND account_id = ?
      `).run(Number.MAX_SAFE_INTEGER, delta, now, reservation.day_key, reservation.account_id);
      this.writeTurnSettlement(turnId, status, details, now);
    });
    if (this.#db.isTransaction) queueMicrotask(() => this.notifyUsageChanged());
    else this.notifyUsageChanged();
  }

  /** Only a completed, still indexed answer is usable. Erasing its topic removes the receipt. */
  projectReadReceipts(filter: string, now: number) {
    return this.#db.prepare(`SELECT DISTINCT r.observed_at AS at, r.visible_count AS count FROM project_read_receipts r
      JOIN turn_intents t USING(turn_id) WHERE r.filter_digest=? AND t.status='completed'
      AND r.observed_at BETWEEN ? AND ? ORDER BY r.observed_at DESC LIMIT 101`)
      .all(filter, now - 26 * 3600_000, now) as { at: number; count: number }[];
  }

  followsProjectRead(turnId: string, filter: string) {
    const last = this.#db.prepare(`SELECT r.filter_digest FROM turn_intents t
      JOIN turn_intents current ON current.turn_id=? AND current.thread_id=t.thread_id
        AND current.account_id=t.account_id AND current.bot_id=t.bot_id AND t.rowid<current.rowid
      LEFT JOIN project_read_receipts r ON r.turn_id=t.turn_id AND t.status='completed'
      ORDER BY t.rowid DESC LIMIT 1`).get(turnId);
    return last?.filter_digest === filter;
  }

  recordProjectRead(turnId: string, filter: string, at: number, count: number) {
    this.#db.prepare(`INSERT INTO project_read_receipts SELECT t.turn_id,h.message_id,?,?,? FROM turn_intents t
      JOIN thread_history_index h ON h.message_id='read:'||t.turn_id AND h.role='assistant'
      AND h.thread_id=t.thread_id AND h.account_id=t.account_id AND h.bot_id=t.bot_id
      WHERE t.turn_id=? AND t.status='dispatched'`).run(filter, at, count, turnId);
  }

  private writeTurnSettlement(
    turnId: string,
    status: BotTurnTerminalStatus,
    details: { usage?: BotTurnUsage; errorCode?: string; errorMessage?: string },
    now: number,
  ): void {
    this.privateRecords.finish(turnId, status, now);
    this.#db
      .prepare(`
        UPDATE turn_intents
        SET status = ?,
            usage_json = COALESCE(?, usage_json),
            error_code = COALESCE(?, error_code),
            error_message = COALESCE(?, error_message),
            updated_at = ?
        WHERE turn_id = ?
      `)
      .run(
        status,
        details.usage ? JSON.stringify(details.usage) : null,
        details.errorCode ?? null,
        details.errorMessage ? details.errorMessage.slice(0, 512) : null,
        now,
        turnId,
      );
  }

  /**
   * Startup crash reconciliation:
   * - Any previously `dispatched` turn becomes `unknown` (NEVER silently replayed).
   * - Any never-dispatched `intent` turn becomes `incomplete` with proof it never dispatched.
   */
  reconcileCrashedTurns(now = Date.now()): { unknownTurnIds: string[]; incompleteTurnIds: string[] } {
    return this.runTransaction(() => {
      // A ledger alone cannot establish whether Mastra removed a topic. Only orphaned
      // coordination entries without a thread or a deletion intent can be retired here.
      for (const { botId, accountId, threadId, mode } of this.coord.pendingErasures()) {
        if (mode || this.threads.getThread(botId, accountId, threadId)) continue;
        this.privateRecords.purge(botId, accountId, threadId, now);
        this.replyActions.purge(botId, accountId, threadId);
        this.coord.purge(botId, accountId, threadId);
        this.dispatchConfig.purge(botId, accountId, undefined, threadId);
      }
      this.coord.sweep(now, true);
      this.dispatchConfig.recoverInTx(now);
      this.privateRecords.recover(now);
      this.replyActions.recover();
      this.#db.prepare(`UPDATE confirmations SET status='expired',settled_at=? WHERE status='pending'
        AND turn_id IN (SELECT turn_id FROM turn_intents WHERE status IN ('intent','dispatched'))`).run(now);
      const dispatched = this.#db
        .prepare("SELECT turn_id FROM turn_intents WHERE status = 'dispatched'")
        .all() as Array<{ turn_id: string }>;
      const intents = this.#db
        .prepare("SELECT turn_id FROM turn_intents WHERE status = 'intent'")
        .all() as Array<{ turn_id: string }>;

      if (dispatched.length > 0) {
        this.#db
          .prepare(`
            UPDATE turn_intents
            SET status = 'unknown',
                error_code = 'turn/result-unknown',
                error_message = 'process restarted while turn was dispatched',
                updated_at = ?
            WHERE status = 'dispatched'
          `)
          .run(now);
      }

      if (intents.length > 0) {
        this.#db
          .prepare(`
            UPDATE turn_intents
            SET status = 'incomplete',
                error_code = ?,
                error_message = 'process restarted before turn dispatch',
                updated_at = ?
            WHERE status = 'intent'
          `)
          .run(TURN_NOT_DISPATCHED_ERROR_CODE, now);
      }

      // Charges were committed before dispatch. A restart retires their settlement handles.
      this.#db.prepare("DELETE FROM account_token_reservations").run();
      return {
        unknownTurnIds: dispatched.map(r => r.turn_id),
        incompleteTurnIds: intents.map(r => r.turn_id),
      };
    });
  }

  recordTurnEvidence(
    turnId: string,
    messageId: string,
    evidence: Pick<BotHistoryItem, "sources" | "connectorHints" | "memoryEvents" | "dshDispatches" | "threadSuggestion">,
  ): void {
    this.#db.prepare(`
      INSERT INTO turn_evidence (turn_id, message_id, evidence_json) VALUES (?, ?, ?)
      ON CONFLICT(turn_id) DO UPDATE SET message_id = excluded.message_id, evidence_json = excluded.evidence_json
    `).run(turnId, messageId, JSON.stringify(evidence));
  }

  readTurnEvidence(botId: string, accountId: string, threadId: string, messageIds: readonly string[]) {
    const evidence = new Map<string, Pick<BotHistoryItem, "sources" | "connectorHints" | "memoryEvents" | "dshDispatches" | "threadSuggestion">>();
    if (messageIds.length === 0) return evidence;
    const placeholders = messageIds.map(() => "?").join(", ");
    const rows = this.#db.prepare(`
      SELECT e.message_id, e.evidence_json
      FROM turn_evidence e JOIN turn_intents t ON t.turn_id = e.turn_id
      WHERE t.bot_id = ? AND t.account_id = ? AND t.thread_id = ? AND e.message_id IN (${placeholders})
    `).all(botId, accountId, threadId, ...messageIds) as Array<{ message_id: string; evidence_json: string }>;
    for (const row of rows) {
      const item = JSON.parse(row.evidence_json) as Record<string, unknown>;
      const dshDispatches = parseBotDshDispatches(item.dshDispatches);
      evidence.set(row.message_id, {
        ...(dshDispatches?.length ? { dshDispatches } : {}),
        ...(isBotTurnSources(item.sources) ? { sources: item.sources } : {}),
        ...(isBotConnectorHints(item.connectorHints) ? { connectorHints: item.connectorHints } : {}),
        ...(isBotMemoryChangeEvents(item.memoryEvents) ? { memoryEvents: item.memoryEvents } : {}),
        ...(isBotThreadSuggestion(item.threadSuggestion) ? { threadSuggestion: item.threadSuggestion } : {}),
      });
    }
    return evidence;
  }

  recordFailedTurnMessage(input: {
    readonly turnId: string;
    readonly messageId: string;
    readonly text: string;
    readonly errorCode: string;
    readonly errorMessage: string;
    readonly createdAt: number;
  }): void {
    const boundedText = input.text.slice(0, 64_000);
    if (!boundedText.trim()) return;
    this.#db.prepare(`
      INSERT INTO failed_turn_messages (turn_id, message_id, text, error_code, error_message, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(turn_id) DO UPDATE SET
        message_id = excluded.message_id,
        text = excluded.text,
        error_code = excluded.error_code,
        error_message = excluded.error_message,
        created_at = excluded.created_at
    `).run(
      input.turnId,
      input.messageId,
      boundedText,
      input.errorCode.slice(0, 64),
      input.errorMessage.slice(0, 300),
      input.createdAt,
    );
  }

  readFailedTurnMessages(botId: string, accountId: string, threadId: string, limit = 200): BotHistoryItem[] {
    const boundedLimit = Math.min(Math.max(1, limit), 200);
    const rows = this.#db.prepare(`
      SELECT f.message_id, f.text, f.error_code, f.error_message, f.created_at
      FROM failed_turn_messages f
      JOIN turn_intents t ON t.turn_id = f.turn_id
      WHERE t.bot_id = ? AND t.account_id = ? AND t.thread_id = ?
      ORDER BY f.created_at DESC, f.message_id DESC
      LIMIT ?
    `).all(botId, accountId, threadId, boundedLimit) as Array<{
      message_id: string;
      text: string;
      error_code: string;
      error_message: string;
      created_at: number;
    }>;
    return rows.reverse().map(row => ({
      messageId: row.message_id,
      role: "user" as const,
      text: row.text,
      createdAt: row.created_at,
      turnError: { code: row.error_code, message: row.error_message },
    }));
  }

  clearFailedTurnMessages(botId: string, accountId: string, threadId: string): void {
    this.#db.prepare(`
      DELETE FROM failed_turn_messages
      WHERE turn_id IN (
        SELECT turn_id FROM turn_intents WHERE bot_id = ? AND account_id = ? AND thread_id = ?
      )
    `).run(botId, accountId, threadId);
  }

  /** Use insertion order even when adjacent turns have the same millisecond timestamp. */
  previousCompletedTurn(turnId: string): string | undefined {
    const previous = this.#db.prepare(`SELECT p.turn_id, p.status, p.thread_id, t.thread_id AS topic
      FROM turn_intents t JOIN turn_intents p ON p.bot_id=t.bot_id AND p.account_id=t.account_id
      WHERE t.turn_id=? AND p.rowid<t.rowid ORDER BY p.rowid DESC LIMIT 1`).get(turnId);
    if (previous?.status === 'completed' && previous.thread_id === previous.topic) return String(previous.turn_id);
  }

  getTurnById(turnId: string): BotTurnIntentRecord | null {
    const row = this.#db
      .prepare("SELECT * FROM turn_intents WHERE turn_id = ?")
      .get(turnId) as Parameters<BotLedger["mapTurnRow"]>[0] | undefined;
    return row ? this.mapTurnRow(row) : null;
  }

  getTurnByRequestId(botId: string, accountId: string, requestId: string): BotTurnIntentRecord | null {
    const row = this.#db
      .prepare("SELECT * FROM turn_intents WHERE bot_id = ? AND account_id = ? AND request_id = ?")
      .get(botId, accountId, requestId) as Parameters<BotLedger["mapTurnRow"]>[0] | undefined;
    return row ? this.mapTurnRow(row) : null;
  }

  getActiveTurn(botId: string, accountId: string): BotTurnIntentRecord | null {
    const row = this.#db
      .prepare(`
        SELECT * FROM turn_intents
        WHERE bot_id = ? AND account_id = ? AND status IN ('intent', 'dispatched')
        ORDER BY created_at DESC LIMIT 1
      `)
      .get(botId, accountId) as Parameters<BotLedger["mapTurnRow"]>[0] | undefined;
    return row ? this.mapTurnRow(row) : null;
  }

  // -------------------------------------------------------------------------
  // User model preferences (strict allowedModels whitelist)
  // -------------------------------------------------------------------------

  setUserModel(
    botId: string,
    accountId: string,
    model: string,
    allowedModels: readonly string[],
    now = Date.now(),
    reasoningEffort?: BotReasoningEffort,
  ): string {
    if (!isBotChatModelId(model) || !allowedModels.includes(model)) {
      throw new BotError("turn/model-not-allowed", `model "${model}" is not allowed for bot ${botId}`);
    }
    if (reasoningEffort !== undefined && !(BOT_REASONING_EFFORTS as readonly string[]).includes(reasoningEffort)) {
      throw new BotError("protocol/args-invalid", "invalid reasoningEffort");
    }
    // The effort belongs to the model it was chosen for: omitting it stores NULL (model default).
    this.#db
      .prepare(`
        INSERT INTO user_model_prefs (bot_id, account_id, model, updated_at, reasoning_effort)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(bot_id, account_id) DO UPDATE SET
          model = excluded.model,
          updated_at = excluded.updated_at,
          reasoning_effort = excluded.reasoning_effort
      `)
      .run(botId, accountId, model, now, reasoningEffort ?? null);
    return model;
  }

  /** Stored model and reasoning effort; `null` when nothing is stored or the model is no longer allowed. */
  getUserModelSelection(
    botId: string,
    accountId: string,
    allowedModels?: readonly string[],
  ): { model: string; reasoningEffort: BotReasoningEffort | null } | null {
    const row = this.#db
      .prepare("SELECT model, reasoning_effort AS reasoningEffort FROM user_model_prefs WHERE bot_id = ? AND account_id = ?")
      .get(botId, accountId) as { model: string; reasoningEffort: string | null } | undefined;
    if (!row || !isBotChatModelId(row.model)) return null;
    if (allowedModels && !allowedModels.includes(row.model)) return null;
    const effort = row.reasoningEffort !== null && (BOT_REASONING_EFFORTS as readonly string[]).includes(row.reasoningEffort)
      ? row.reasoningEffort as BotReasoningEffort : null;
    return { model: row.model, reasoningEffort: effort };
  }

  getUserModel(botId: string, accountId: string, allowedModels?: readonly string[]): string | null {
    const row = this.#db
      .prepare("SELECT model FROM user_model_prefs WHERE bot_id = ? AND account_id = ?")
      .get(botId, accountId) as { model: string } | undefined;
    if (!row || !isBotChatModelId(row.model)) return null;
    if (allowedModels && !allowedModels.includes(row.model)) return null;
    return row.model;
  }

  // -------------------------------------------------------------------------
  // Unified account-level daily turn/token/search/browser usage (UTC day)
  // -------------------------------------------------------------------------

  getAccountDailyUsage(accountId: string, now = Date.now()): AccountDailyUsageRow {
    const dayKey = utcDayKey(now);
    const row = this.#db.prepare(`
      SELECT day_key, account_id, turns_count, tokens_used, search_calls, browser_pages, updated_at
      FROM account_daily_usage WHERE day_key = ? AND account_id = ?
    `).get(dayKey, accountId) as
      | {
          day_key: string;
          account_id: string;
          turns_count: number;
          tokens_used: number;
          search_calls: number;
          browser_pages: number;
          updated_at: number;
        }
      | undefined;
    if (!row) {
      return {
        dayKey,
        accountId,
        turnsCount: 0,
        tokensUsed: 0,
        searchCalls: 0,
        browserPages: 0,
        updatedAt: now,
      };
    }
    return {
      dayKey: row.day_key,
      accountId: row.account_id,
      turnsCount: row.turns_count,
      tokensUsed: row.tokens_used,
      searchCalls: row.search_calls,
      browserPages: row.browser_pages,
      updatedAt: row.updated_at,
    };
  }

  getPersonalDailyUsage(accountId: string, now = Date.now()): PersonalDailyUsage {
    const row = this.getAccountDailyUsage(accountId, now);
    return {
      turnsCount: row.turnsCount,
      tokensUsed: row.tokensUsed,
      searchCalls: row.searchCalls,
      browserPages: row.browserPages,
    };
  }

  listAccountDailyUsageForDay(dayKey = utcDayKey(Date.now()), now = Date.now()): BotAccountUsageItem[] {
    const usageRows = this.#db.prepare(`
      SELECT account_id, turns_count, tokens_used, search_calls, browser_pages, updated_at
      FROM account_daily_usage WHERE day_key = ?
      ORDER BY account_id
    `).all(dayKey) as Array<{
      account_id: string;
      turns_count: number;
      tokens_used: number;
      search_calls: number;
      browser_pages: number;
      updated_at: number;
    }>;
    const scheduleCounts = new Map<string, number>();
    const schedRows = this.#db.prepare(`
      SELECT account_id, COUNT(*) AS cnt FROM bot_schedules
      WHERE status IN ('pending', 'active')
      GROUP BY account_id
    `).all() as Array<{ account_id: string; cnt: number }>;
    for (const s of schedRows) {
      scheduleCounts.set(s.account_id, Number(s.cnt));
    }

    const byAccount = new Map<string, BotAccountUsageItem>();
    for (const row of usageRows) {
      byAccount.set(row.account_id, {
        accountId: row.account_id,
        turnsCount: row.turns_count,
        tokensUsed: row.tokens_used,
        searchCalls: row.search_calls,
        browserPages: row.browser_pages,
        activeSchedules: scheduleCounts.get(row.account_id) ?? 0,
        updatedAt: row.updated_at,
      });
    }
    for (const [accountId, cnt] of scheduleCounts) {
      if (!byAccount.has(accountId) && cnt > 0) {
        byAccount.set(accountId, {
          accountId,
          turnsCount: 0,
          tokensUsed: 0,
          searchCalls: 0,
          browserPages: 0,
          activeSchedules: cnt,
          updatedAt: now,
        });
      }
    }
    return [...byAccount.values()].sort((a, b) => a.accountId.localeCompare(b.accountId));
  }

  private reserveAccountTurn(
    accountId: string,
    turnId: string,
    quotas: { maxDailyTurns: number; maxDailyTokens: number },
    now: number,
  ): { reserved: number; available: number } {
    const current = this.getAccountDailyUsage(accountId, now);
    if (current.turnsCount >= quotas.maxDailyTurns) {
      throw new BotError("turn/quota-exceeded", "daily turn quota exceeded", {
        limit: quotas.maxDailyTurns,
        used: current.turnsCount,
      });
    }
    const available = quotas.maxDailyTokens - current.tokensUsed;
    if (available <= 0) {
      throw new BotError("turn/quota-exceeded", "daily token budget exceeded", {
        limit: quotas.maxDailyTokens,
        used: current.tokensUsed,
      });
    }

    const reserved = Math.min(available, MAX_PER_TURN_TOKEN_RESERVATION);
    const dayKey = utcDayKey(now);
    this.#db.prepare(`
      INSERT INTO account_daily_usage (day_key, account_id, turns_count, tokens_used, search_calls, browser_pages, updated_at)
      VALUES (?, ?, 1, ?, 0, 0, ?)
      ON CONFLICT (day_key, account_id) DO UPDATE SET
        turns_count = turns_count + 1,
        tokens_used = tokens_used + excluded.tokens_used,
        updated_at = excluded.updated_at
    `).run(dayKey, accountId, reserved, now);
    this.#db.prepare(`
      INSERT INTO account_token_reservations (turn_id, account_id, day_key, tokens) VALUES (?, ?, ?, ?)
    `).run(turnId, accountId, dayKey, reserved);
    return { reserved, available };
  }

  /** Account-level quota check & turn reservation for unattended schedule runs. */
  reserveUnattendedTurnQuota(
    accountId: string,
    quotas: { maxDailyTurns: number; maxDailyTokens: number },
    now = Date.now(),
  ): AccountDailyUsageRow {
    const dayKey = utcDayKey(now);
    const row = this.runTransaction(() => {
      const current = this.getAccountDailyUsage(accountId, now);
      if (current.turnsCount >= quotas.maxDailyTurns) {
        throw new BotError("turn/quota-exceeded", "daily turn quota exceeded", {
          limit: quotas.maxDailyTurns,
          used: current.turnsCount,
        });
      }
      if (current.tokensUsed >= quotas.maxDailyTokens) {
        throw new BotError("turn/quota-exceeded", "daily token budget exceeded", {
          limit: quotas.maxDailyTokens,
          used: current.tokensUsed,
        });
      }
      this.#db.prepare(`
        INSERT INTO account_daily_usage (day_key, account_id, turns_count, tokens_used, search_calls, browser_pages, updated_at)
        VALUES (?, ?, 1, 0, 0, 0, ?)
        ON CONFLICT (day_key, account_id) DO UPDATE SET
          turns_count = turns_count + 1,
          updated_at = excluded.updated_at
      `).run(dayKey, accountId, now);
      return this.getAccountDailyUsage(accountId, now);
    });
    return this.emitUsageAfter(row);
  }

  private emitUsageAfter<T>(value: T): T {
    this.notifyUsageChanged();
    return value;
  }

  getDailyUsage(botId: string, accountId: string, now = Date.now()): BotDailyUsageRow {
    const row = this.getAccountDailyUsage(accountId, now);
    return { ...row, botId };
  }

  checkAndReserveTurnQuota(
    botId: string,
    accountId: string,
    quotas: { maxDailyTurns: number; maxDailyTokens: number },
    now = Date.now(),
  ): BotDailyUsageRow {
    const row = this.reserveUnattendedTurnQuota(accountId, quotas, now);
    return { ...row, botId };
  }

  recordAccountTokenUsage(accountId: string, totalTokens: number, now = Date.now()): AccountDailyUsageRow {
    const delta = Math.max(0, Math.floor(totalTokens));
    const dayKey = utcDayKey(now);
    const row = this.runTransaction(() => {
      this.#db.prepare(`
        INSERT INTO account_daily_usage (day_key, account_id, turns_count, tokens_used, search_calls, browser_pages, updated_at)
        VALUES (?, ?, 0, ?, 0, 0, ?)
        ON CONFLICT (day_key, account_id) DO UPDATE SET
          tokens_used = min(?, tokens_used + excluded.tokens_used),
          updated_at = excluded.updated_at
      `).run(dayKey, accountId, delta, now, Number.MAX_SAFE_INTEGER);
      return this.getAccountDailyUsage(accountId, now);
    });
    return this.emitUsageAfter(row);
  }

  recordTokenUsage(botId: string, accountId: string, totalTokens: number, now = Date.now()): BotDailyUsageRow {
    const row = this.recordAccountTokenUsage(accountId, totalTokens, now);
    return { ...row, botId };
  }

  checkAndConsumeSearchQuota(
    botId: string,
    accountId: string,
    maxDailySearches: number,
    now = Date.now(),
  ): BotDailyUsageRow {
    const dayKey = utcDayKey(now);
    const row = this.runTransaction(() => {
      const current = this.getAccountDailyUsage(accountId, now);
      if (current.searchCalls >= maxDailySearches) {
        throw new BotError("search/quota-exceeded", "daily search quota exceeded", {
          limit: maxDailySearches,
          used: current.searchCalls,
        });
      }
      this.#db.prepare(`
        INSERT INTO account_daily_usage (day_key, account_id, turns_count, tokens_used, search_calls, browser_pages, updated_at)
        VALUES (?, ?, 0, 0, 1, 0, ?)
        ON CONFLICT (day_key, account_id) DO UPDATE SET
          search_calls = search_calls + 1,
          updated_at = excluded.updated_at
      `).run(dayKey, accountId, now);
      return { ...this.getAccountDailyUsage(accountId, now), botId };
    });
    return this.emitUsageAfter(row);
  }

  checkAndConsumeBrowserPageQuota(
    botId: string,
    accountId: string,
    maxDailyBrowserPages: number,
    now = Date.now(),
  ): BotDailyUsageRow {
    const dayKey = utcDayKey(now);
    const row = this.runTransaction(() => {
      const current = this.getAccountDailyUsage(accountId, now);
      if (current.browserPages >= maxDailyBrowserPages) {
        throw new BotError("turn/quota-exceeded", "browser/quota-exceeded: daily browser page quota exceeded", {
          browserCode: "browser/quota-exceeded",
          limit: maxDailyBrowserPages,
          used: current.browserPages,
        });
      }
      this.#db.prepare(`
        INSERT INTO account_daily_usage (day_key, account_id, turns_count, tokens_used, search_calls, browser_pages, updated_at)
        VALUES (?, ?, 0, 0, 0, 1, ?)
        ON CONFLICT (day_key, account_id) DO UPDATE SET
          browser_pages = browser_pages + 1,
          updated_at = excluded.updated_at
      `).run(dayKey, accountId, now);
      return { ...this.getAccountDailyUsage(accountId, now), botId };
    });
    return this.emitUsageAfter(row);
  }

  // -------------------------------------------------------------------------
  // Grants & authoritative schedule ownership table
  // -------------------------------------------------------------------------

  setGrantStatus(
    botId: string,
    accountId: string,
    status: BotGrantStatus,
    grantEpoch = 1,
    now = Date.now(),
  ): void {
    this.runTransaction(() => this.writeGrantStatus(botId, accountId, status, grantEpoch, now));
  }

  private writeGrantStatus(botId: string, accountId: string, status: BotGrantStatus, grantEpoch: number, now: number): void {
    const prev = this.getGrantStatus(botId, accountId);
    if (prev && (status !== "enabled" || grantEpoch !== prev.grantEpoch)) {
      this.clearBrowserReview(botId, accountId, now);
      this.privateRecords.purge(botId, accountId, undefined, now);
      this.replyActions.purge(botId, accountId);
    }
    this.#db
      .prepare(`
        INSERT INTO bot_grants (bot_id, account_id, status, grant_epoch, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(bot_id, account_id) DO UPDATE SET
          status = excluded.status,
          grant_epoch = excluded.grant_epoch,
          updated_at = excluded.updated_at
      `)
      .run(botId, accountId, status, grantEpoch, now);
    if (status !== "enabled") this.removeUserGroupMemberships(botId, accountId, now);
  }

  private removeUserGroupMemberships(botId: string, accountId: string, now: number): void {
    const personal = this.getPersonalBotDefinition(botId);
    const nodeId = personal?.nodeId ?? this.getSignedPolicy()?.payload.nodeId;
    this.groups.removeBotMemberships(botId, accountId, now, nodeId, personal?.displayName);
  }

  getGrantStatus(botId: string, accountId: string): { status: BotGrantStatus; grantEpoch: number } | null {
    const row = this.#db
      .prepare("SELECT status, grant_epoch FROM bot_grants WHERE bot_id = ? AND account_id = ?")
      .get(botId, accountId) as { status: BotGrantStatus; grant_epoch: number } | undefined;
    if (!row) return null;
    return { status: row.status, grantEpoch: row.grant_epoch };
  }

  private mapScheduleRow(row: {
    schedule_id: string;
    bot_id: string;
    account_id: string;
    agent_id: string;
    thread_id: string;
    resource_id: string;
    name: string | null;
    cron: string | null;
    run_at: number | null;
    status: BotScheduleLedgerStatus;
    created_at: number;
    updated_at: number;
  }): BotScheduleOwnerRow {
    return {
      scheduleId: row.schedule_id,
      botId: row.bot_id,
      accountId: row.account_id,
      agentId: row.agent_id,
      threadId: row.thread_id,
      resourceId: row.resource_id,
      name: row.name,
      cron: row.cron,
      runAt: row.run_at,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  validateCronCadence(cron: string, minScheduleIntervalSec = DEFAULT_MIN_SCHEDULE_INTERVAL_SEC): number {
    const intervalSec = computeCronMinIntervalSec(cron);
    if (intervalSec === null) {
      throw new BotError("schedule/invalid-params", `invalid cron expression: ${cron}`);
    }
    if (intervalSec < minScheduleIntervalSec) {
      throw new BotError(
        "schedule/interval-too-short",
        `cron interval (${intervalSec}s) is shorter than minimum allowed (${minScheduleIntervalSec}s)`,
        { intervalSec, minScheduleIntervalSec },
      );
    }
    return intervalSec;
  }

  /** Called inside the same transaction as the reservation. Pending creates and resumes share the account limit. */
  private checkScheduleCapacity(accountId: string, maxActive: number, scheduleId: string): void {
    const { cnt } = this.#db.prepare(`
      SELECT COUNT(*) AS cnt FROM bot_schedules
      WHERE account_id = ? AND status IN ('pending', 'active') AND schedule_id != ?
    `).get(accountId, scheduleId) as { cnt: number };
    if (cnt >= maxActive) {
      throw new BotError("schedule/quota-exceeded", `active schedule limit (${maxActive}) reached`, {
        limit: maxActive, active: cnt,
      });
    }
  }

  /**
   * Reserves an authoritative schedule slot in `ledger.sqlite` BEFORE creating
   * the row in Mastra (`mastra.sqlite`), enforcing active count and cadence quotas.
   */
  reserveScheduleSlot(input: {
    scheduleId: string;
    botId: string;
    accountId: string;
    agentId: string;
    threadId: string;
    resourceId: string;
    name?: string | null;
    cron?: string | null;
    runAt?: number | null;
    targetStatus?: "active" | "paused";
    maxActiveSchedules?: number;
    minScheduleIntervalSec?: number;
    now?: number;
  }): BotScheduleOwnerRow {
    const now = input.now ?? Date.now();
    const maxActive = input.maxActiveSchedules ?? DEFAULT_MAX_ACTIVE_SCHEDULES;
    const minIntervalSec = input.minScheduleIntervalSec ?? DEFAULT_MIN_SCHEDULE_INTERVAL_SEC;

    if (input.cron) {
      this.validateCronCadence(input.cron, minIntervalSec);
    }

    return this.runTransaction(() => {
      if ((input.targetStatus ?? "active") === "active") {
        this.checkScheduleCapacity(input.accountId, maxActive, input.scheduleId);
      }

      this.#db
        .prepare(`
          INSERT INTO bot_schedules (
            schedule_id, bot_id, account_id, agent_id, thread_id, resource_id,
            name, cron, run_at, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        `)
        .run(
          input.scheduleId,
          input.botId,
          input.accountId,
          input.agentId,
          input.threadId,
          input.resourceId,
          input.name ?? null,
          input.cron ?? null,
          input.runAt ?? null,
          now,
          now,
        );

      return {
        scheduleId: input.scheduleId,
        botId: input.botId,
        accountId: input.accountId,
        agentId: input.agentId,
        threadId: input.threadId,
        resourceId: input.resourceId,
        name: input.name ?? null,
        cron: input.cron ?? null,
        runAt: input.runAt ?? null,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      };
    });
  }

  registerSchedule(input: {
    scheduleId: string;
    botId: string;
    accountId: string;
    agentId: string;
    threadId: string;
    resourceId: string;
    name?: string | null;
    cron?: string | null;
    runAt?: number | null;
    status?: BotScheduleLedgerStatus;
    now?: number;
  }): void {
    const ts = input.now ?? Date.now();
    this.#db
      .prepare(`
        INSERT INTO bot_schedules (
          schedule_id, bot_id, account_id, agent_id, thread_id, resource_id,
          name, cron, run_at, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(schedule_id) DO UPDATE SET
          name = COALESCE(excluded.name, bot_schedules.name),
          cron = COALESCE(excluded.cron, bot_schedules.cron),
          run_at = COALESCE(excluded.run_at, bot_schedules.run_at),
          status = excluded.status,
          updated_at = excluded.updated_at
      `)
      .run(
        input.scheduleId,
        input.botId,
        input.accountId,
        input.agentId,
        input.threadId,
        input.resourceId,
        input.name ?? null,
        input.cron ?? null,
        input.runAt ?? null,
        input.status ?? "active",
        ts,
        ts,
      );
  }

  activateSchedule(
    scheduleId: string,
    targetStatus: "active" | "paused" | "completed" = "active",
    now = Date.now(),
    recovered?: { name?: string; cron?: string; runAt?: number },
  ): boolean {
    // A pending slot already holds capacity. After a crash, use the timer's acknowledged fields.
    const result = this.#db.prepare(`
      UPDATE bot_schedules SET status = ?, updated_at = ?, name = COALESCE(?, name),
        cron = COALESCE(?, cron), run_at = COALESCE(?, run_at)
      WHERE schedule_id = ? AND status = 'pending'
    `).run(targetStatus, now, recovered?.name ?? null, recovered?.cron ?? null, recovered?.runAt ?? null, scheduleId);
    if (!result.changes) return false;
    this.notifyUsageChanged();
    return true;
  }

  updateScheduleOwnership(
    scheduleId: string,
    botId: string,
    accountId: string,
    patch: { name?: string; cron?: string; runAt?: number; status?: "active" | "paused" | "pending" | "completed" },
    quotas: { maxActiveSchedules?: number; minScheduleIntervalSec?: number; now?: number; expectedStatus?: BotScheduleLedgerStatus } = {},
  ): BotScheduleOwnerRow {
    const now = quotas.now ?? Date.now();
    const maxActive = quotas.maxActiveSchedules ?? DEFAULT_MAX_ACTIVE_SCHEDULES;
    const minIntervalSec = quotas.minScheduleIntervalSec ?? DEFAULT_MIN_SCHEDULE_INTERVAL_SEC;

    if (patch.cron !== undefined) {
      this.validateCronCadence(patch.cron, minIntervalSec);
    }

    const row = this.runTransaction(() => {
      const owner = this.getScheduleOwner(scheduleId);
      if (!owner || owner.status === "deleted") {
        throw new BotError("schedule/not-found");
      }
      if (owner.botId !== botId || owner.accountId !== accountId || owner.status === "revoked" ||
          (quotas.expectedStatus !== undefined && owner.status !== quotas.expectedStatus)) {
        throw new BotError("schedule/forbidden");
      }

      if ((patch.status === "pending" || patch.status === "active") && owner.status !== "active") {
        this.checkScheduleCapacity(accountId, maxActive, scheduleId);
      }

      const nextName = patch.name !== undefined ? patch.name : owner.name;
      const nextCron = patch.cron !== undefined ? patch.cron : owner.cron;
      const nextRunAt = patch.runAt !== undefined ? patch.runAt : owner.runAt;
      const nextStatus = patch.status !== undefined ? patch.status : owner.status;

      this.#db
        .prepare(`
          UPDATE bot_schedules
          SET name = ?, cron = ?, run_at = ?, status = ?, updated_at = ?
          WHERE schedule_id = ?
        `)
        .run(nextName, nextCron, nextRunAt, nextStatus, now, scheduleId);

      return {
        ...owner,
        name: nextName,
        cron: nextCron,
        runAt: nextRunAt,
        status: nextStatus,
        updatedAt: now,
      };
    });
    return this.emitUsageAfter(row);
  }

  getScheduleOwner(scheduleId: string): BotScheduleOwnerRow | null {
    const row = this.#db
      .prepare("SELECT * FROM bot_schedules WHERE schedule_id = ?")
      .get(scheduleId) as Parameters<BotLedger["mapScheduleRow"]>[0] | undefined;
    return row ? this.mapScheduleRow(row) : null;
  }

  listSchedulesForUser(botId: string, accountId: string): BotScheduleOwnerRow[] {
    const rows = this.#db
      .prepare(`
        SELECT * FROM bot_schedules
        WHERE bot_id = ? AND account_id = ? AND status != 'deleted'
        ORDER BY created_at ASC
      `)
      .all(botId, accountId) as Array<Parameters<BotLedger["mapScheduleRow"]>[0]>;
    return rows.map(r => this.mapScheduleRow(r));
  }

  listPendingSchedules(): BotScheduleOwnerRow[] {
    const rows = this.#db
      .prepare("SELECT * FROM bot_schedules WHERE status = 'pending'")
      .all() as Array<Parameters<BotLedger["mapScheduleRow"]>[0]>;
    return rows.map(r => this.mapScheduleRow(r));
  }

  markScheduleStatus(scheduleId: string, status: BotScheduleLedgerStatus, now = Date.now(), expected?: BotScheduleLedgerStatus): boolean {
    const result = this.#db
      .prepare("UPDATE bot_schedules SET status = ?, updated_at = ? WHERE schedule_id = ? AND (? IS NULL OR status = ?)")
      .run(status, now, scheduleId, expected ?? null, expected ?? null);
    if (!result.changes) return false;
    this.notifyUsageChanged();
    return true;
  }

  suspendUserSchedules(botId: string, accountId: string, status: "paused" | "revoked" = "paused", now = Date.now()): string[] {
    const ids = this.runTransaction(() => {
      const rows = this.#db
        .prepare(`
          SELECT schedule_id FROM bot_schedules
          WHERE bot_id = ? AND account_id = ? AND status IN ('pending', 'active', 'paused')
        `)
        .all(botId, accountId) as Array<{ schedule_id: string }>;
      if (rows.length > 0) {
        this.#db
          .prepare(`
            UPDATE bot_schedules
            SET status = ?, updated_at = ?
            WHERE bot_id = ? AND account_id = ? AND status IN ('pending', 'active', 'paused')
          `)
          .run(status, now, botId, accountId);
      }
      return rows.map(r => r.schedule_id);
    });
    if (ids.length > 0) this.notifyUsageChanged();
    return ids;
  }

  suspendAccountSchedules(accountId: string, status: "paused" | "revoked" = "paused", now = Date.now()): string[] {
    const ids = this.runTransaction(() => {
      const rows = this.#db
        .prepare(`
          SELECT schedule_id FROM bot_schedules
          WHERE account_id = ? AND status IN ('pending', 'active', 'paused')
        `)
        .all(accountId) as Array<{ schedule_id: string }>;
      if (rows.length > 0) {
        this.#db
          .prepare(`
            UPDATE bot_schedules
            SET status = ?, updated_at = ?
            WHERE account_id = ? AND status IN ('pending', 'active', 'paused')
          `)
          .run(status, now, accountId);
      }
      return rows.map(r => r.schedule_id);
    });
    if (ids.length > 0) this.notifyUsageChanged();
    return ids;
  }

  revokeUserGrant(botId: string, accountId: string, nextGrantEpoch: number, now = Date.now()): void {
    this.runTransaction(() => {
      this.writeGrantStatus(botId, accountId, "revoked", nextGrantEpoch, now);
      this.#db
        .prepare(`
          UPDATE bot_schedules
          SET status = 'revoked', updated_at = ?
          WHERE bot_id = ? AND account_id = ? AND status IN ('pending', 'active', 'paused')
        `)
        .run(now, botId, accountId);
    });
    this.notifyUsageChanged();
  }

  checkScheduleTriggerAllowed(scheduleId: string, agentId?: string): ScheduleTriggerGateResult {
    const owner = this.getScheduleOwner(scheduleId);
    if (!owner) {
      return { allowed: false, reason: "schedule_not_registered_in_ledger" };
    }
    if (agentId !== undefined && owner.agentId !== agentId) {
      return { allowed: false, reason: "agent_id_mismatch", owner };
    }
    if (owner.status !== "active") {
      return { allowed: false, reason: `schedule_status_${owner.status}`, owner };
    }
    const grant = this.getGrantStatus(owner.botId, owner.accountId);
    if (!grant || grant.status !== "enabled") {
      return {
        allowed: false,
        reason: grant ? `grant_${grant.status}` : "grant_missing",
        owner,
      };
    }
    return { allowed: true, owner };
  }

  // -------------------------------------------------------------------------
  // Per-Bot Mac computer control settings (`bot_computer_settings`)
  // -------------------------------------------------------------------------

  private clearBrowserReview(botId: string, accountId: string, now: number): void {
    this.#db.prepare(`UPDATE bot_computer_settings SET auto_review_json = NULL,
      revision = revision + 1, updated_at = ? WHERE bot_id = ? AND account_id = ? AND auto_review_json IS NOT NULL`)
      .run(now, botId, accountId);
  }

  getBotComputerSettings(botId: string, accountId: string): BotComputerSettings {
    const row = this.#db
      .prepare(`
        SELECT enabled, exec_policy, auto_review_json, revision
        FROM bot_computer_settings
        WHERE bot_id = ? AND account_id = ?
      `)
      .get(botId, accountId) as { enabled: number; exec_policy: string; auto_review_json: string | null; revision: number } | undefined;
    if (!row) {
      return { enabled: true, execPolicy: "smart", revision: 1 };
    }
    const parsed = parseBotComputerSettings({
      enabled: row.enabled === 1,
      execPolicy: row.exec_policy,
      revision: row.revision,
    });
    if (!parsed) throw new BotError("protocol/args-invalid", "invalid stored computer settings");
    const autoReview = storedReviewPreference(row.auto_review_json);
    return autoReview ? { ...parsed, autoReview } : parsed;
  }

  setBotComputerSettings(
    botId: string,
    accountId: string,
    patch: BotComputerSettingsSetArgs,
    now = Date.now(),
  ): BotComputerSettings {
    const update = parseBotComputerSettingsSetArgs(patch);
    if (!update) throw new BotError("protocol/args-invalid", "invalid computer settings update");
    return this.runTransaction(() => {
      const current = this.getBotComputerSettings(botId, accountId);
      if (update.expectedRevision !== undefined && current.revision !== update.expectedRevision) {
        throw new BotError("personal/settings-conflict", "computer settings changed since they were loaded");
      }
      const autoReview = update.autoReview ?? current.autoReview;
      const next = parseBotComputerSettings({
        enabled: update.enabled ?? current.enabled,
        execPolicy: update.execPolicy ?? current.execPolicy,
        ...(autoReview ? { autoReview } : {}),
        revision: current.revision + 1,
      });
      if (!next) {
        throw new BotError("protocol/args-invalid", "invalid computer settings");
      }
      this.#db
        .prepare(`
          INSERT INTO bot_computer_settings (bot_id, account_id, enabled, exec_policy, auto_review_json, revision, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (bot_id, account_id) DO UPDATE SET
            enabled = excluded.enabled,
            exec_policy = excluded.exec_policy,
            auto_review_json = excluded.auto_review_json,
            revision = excluded.revision,
            updated_at = excluded.updated_at
        `)
        .run(botId, accountId, next.enabled ? 1 : 0, next.execPolicy,
          next.autoReview ? JSON.stringify(next.autoReview) : null, next.revision, now);
      return next;
    });
  }

  getDshDispatchSettings(botId: string, accountId: string): { enabled: boolean; revision: number } {
    const row = this.#db.prepare(`SELECT enabled, revision FROM bot_dsh_dispatch_settings WHERE bot_id = ? AND account_id = ?`)
      .get(botId, accountId) as { enabled: number; revision: number } | undefined;
    return { enabled: row?.enabled === 1, revision: row?.revision ?? 0 };
  }

  setDshDispatchEnabled(botId: string, accountId: string, enabled: boolean): void {
    this.runTransaction(() => {
      this.#db.prepare(`INSERT INTO bot_dsh_dispatch_settings (bot_id, account_id, enabled, revision) VALUES (?, ?, ?, 1)
        ON CONFLICT(bot_id, account_id) DO UPDATE SET enabled = excluded.enabled, revision = revision + 1
        WHERE enabled <> excluded.enabled`).run(botId, accountId, enabled ? 1 : 0);
      if (!enabled) this.coord.invalidateOwner(botId,accountId,this.#taskNow?.() ?? Date.now());
    });
  }

  // -------------------------------------------------------------------------
  // Confirmation card leases (strongly bound, single-use, TTL)
  // -------------------------------------------------------------------------

  private mapConfirmationRow(row: {
    confirm_id: string;
    node_id: string;
    bot_id: string;
    account_id: string;
    turn_id: string;
    tool_call_id: string;
    tool_name: string;
    title: string;
    summary: string;
    args_digest: string;
    args_preview_json: string;
    allow_turn_grant?: number;
    status: BotConfirmationLedgerStatus;
    created_at: number;
    expires_at: number;
    settled_at: number | null;
  }): BotConfirmationRow {
    return {
      confirmId: row.confirm_id,
      nodeId: row.node_id,
      botId: row.bot_id,
      accountId: row.account_id,
      turnId: row.turn_id,
      toolCallId: row.tool_call_id,
      toolName: row.tool_name,
      title: row.title,
      summary: row.summary,
      argsDigest: row.args_digest,
      argsPreview: JSON.parse(row.args_preview_json) as Record<string, unknown>,
      ...(row.allow_turn_grant === 1 ? { allowTurnGrant: true } : {}),
      status: row.status,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      settledAt: row.settled_at,
    };
  }

  createConfirmation(input: {
    confirmId: string;
    nodeId: string;
    botId: string;
    accountId: string;
    turnId: string;
    toolCallId: string;
    toolName: string;
    title: string;
    summary: string;
    argsDigest: string;
    argsPreview: Record<string, unknown>;
    allowTurnGrant?: boolean;
    ttlMs?: number;
    now?: number;
  }): BotConfirmationRow {
    const now = input.now ?? Date.now();
    const ttlMs = input.ttlMs ?? BOT_DEFAULT_LIMITS.confirmationTtlMs;
    const expiresAt = now + ttlMs;
    const allowTurnGrant = input.allowTurnGrant === true;
    this.#db
      .prepare(`
        INSERT INTO confirmations (
          confirm_id, node_id, bot_id, account_id, turn_id, tool_call_id, tool_name,
          title, summary, args_digest, args_preview_json, allow_turn_grant, status, created_at, expires_at, settled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL)
      `)
      .run(
        input.confirmId,
        input.nodeId,
        input.botId,
        input.accountId,
        input.turnId,
        input.toolCallId,
        input.toolName,
        input.title,
        input.summary,
        input.argsDigest,
        JSON.stringify(input.argsPreview),
        allowTurnGrant ? 1 : 0,
        now,
        expiresAt,
      );

    return {
      confirmId: input.confirmId,
      nodeId: input.nodeId,
      botId: input.botId,
      accountId: input.accountId,
      turnId: input.turnId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      title: input.title,
      summary: input.summary,
      argsDigest: input.argsDigest,
      argsPreview: input.argsPreview,
      ...(allowTurnGrant ? { allowTurnGrant: true } : {}),
      status: "pending",
      createdAt: now,
      expiresAt,
      settledAt: null,
    };
  }

  getConfirmation(confirmId: string): BotConfirmationRow | null {
    const row = this.#db
      .prepare("SELECT * FROM confirmations WHERE confirm_id = ?")
      .get(confirmId) as Parameters<BotLedger["mapConfirmationRow"]>[0] | undefined;
    return row ? this.mapConfirmationRow(row) : null;
  }

  /**
   * Atomically validates strong binding `(nodeId, botId, accountId, turnId, toolCallId, argsDigest)`,
   * enforces TTL and single-use consumption, and settles the confirmation lease.
   */
  consumeConfirmation(input: {
    confirmId: string;
    nodeId: string;
    botId: string;
    accountId: string;
    turnId: string;
    toolCallId: string;
    argsDigest: string;
    approved: boolean;
    grantScope?: "once" | "turn";
    now?: number;
  }): BotConfirmationRow {
    const now = input.now ?? Date.now();
    const outcome = this.runTransaction(
      ():
        | { readonly ok: true; readonly row: BotConfirmationRow }
        | { readonly ok: false; readonly code: "confirm/not-found" | "confirm/mismatch" | "confirm/expired" | "confirm/already-consumed" } => {
        const existing = this.getConfirmation(input.confirmId);
        if (!existing) {
          return { ok: false, code: "confirm/not-found" };
        }

        if (
          existing.nodeId !== input.nodeId ||
          existing.botId !== input.botId ||
          existing.accountId !== input.accountId ||
          existing.turnId !== input.turnId ||
          existing.toolCallId !== input.toolCallId ||
          existing.argsDigest !== input.argsDigest
        ) {
          return { ok: false, code: "confirm/mismatch" };
        }

        if (existing.status !== "pending") {
          return {
            ok: false,
            code: existing.status === "expired" ? "confirm/expired" : "confirm/already-consumed",
          };
        }

        if (now >= existing.expiresAt) {
          this.#db
            .prepare("UPDATE confirmations SET status = 'expired', settled_at = ? WHERE confirm_id = ?")
            .run(now, input.confirmId);
          this.privateRecords.liveDecision(input.confirmId, "expired", now);
          return { ok: false, code: "confirm/expired" };
        }

        const nextStatus: BotConfirmationLedgerStatus = input.approved ? "approved" : "declined";
        this.#db
          .prepare("UPDATE confirmations SET status = ?, settled_at = ? WHERE confirm_id = ? AND status = 'pending'")
          .run(nextStatus, now, input.confirmId);
        this.privateRecords.liveDecision(input.confirmId, nextStatus, now, input.grantScope);

        return { ok: true, row: { ...existing, status: nextStatus, settledAt: now } };
      },
    );

    if (!outcome.ok) {
      throw new BotError(outcome.code);
    }
    return outcome.row;
  }

  retireConfirmationsForTurn(
    turnId: string,
    reason: "cancelled" | "revoked" | "expired",
    now = Date.now(),
  ): BotConfirmationRow[] {
    return this.runTransaction(() => {
      const rows = this.#db
        .prepare("SELECT * FROM confirmations WHERE turn_id = ? AND status = 'pending'")
        .all(turnId) as Array<Parameters<BotLedger["mapConfirmationRow"]>[0]>;
      if (rows.length > 0) {
        this.#db
          .prepare("UPDATE confirmations SET status = ?, settled_at = ? WHERE turn_id = ? AND status = 'pending'")
          .run(reason, now, turnId);
        for (const row of rows) this.privateRecords.liveDecision(row.confirm_id, reason, now);
      }
      return rows.map(r => ({ ...this.mapConfirmationRow(r), status: reason, settledAt: now }));
    });
  }

  retireConfirmationsForUser(
    botId: string,
    accountId: string,
    reason: "cancelled" | "revoked" | "expired",
    now = Date.now(),
  ): BotConfirmationRow[] {
    return this.runTransaction(() => {
      const rows = this.#db
        .prepare("SELECT * FROM confirmations WHERE bot_id = ? AND account_id = ? AND status = 'pending'")
        .all(botId, accountId) as Array<Parameters<BotLedger["mapConfirmationRow"]>[0]>;
      if (rows.length > 0) {
        this.#db
          .prepare(`
            UPDATE confirmations
            SET status = ?, settled_at = ?
            WHERE bot_id = ? AND account_id = ? AND status = 'pending'
          `)
          .run(reason, now, botId, accountId);
        for (const row of rows) this.privateRecords.liveDecision(row.confirm_id, reason, now);
      }
      return rows.map(r => ({ ...this.mapConfirmationRow(r), status: reason, settledAt: now }));
    });
  }

  expireStaleConfirmations(now = Date.now()): BotConfirmationRow[] {
    return this.runTransaction(() => {
      const rows = this.#db
        .prepare("SELECT * FROM confirmations WHERE status = 'pending' AND expires_at <= ?")
        .all(now) as Array<Parameters<BotLedger["mapConfirmationRow"]>[0]>;
      if (rows.length > 0) {
        this.#db
          .prepare("UPDATE confirmations SET status = 'expired', settled_at = ? WHERE status = 'pending' AND expires_at <= ?")
          .run(now, now);
        for (const row of rows) this.privateRecords.liveDecision(row.confirm_id, "expired", now);
      }
      return rows.map(r => ({ ...this.mapConfirmationRow(r), status: "expired", settledAt: now }));
    });
  }

  listPendingConfirmations(botId: string, accountId: string, now = Date.now()): BotPendingConfirmation[] {
    this.expireStaleConfirmations(now);
    const rows = this.#db
      .prepare(`
        SELECT * FROM confirmations
        WHERE bot_id = ? AND account_id = ? AND status = 'pending' AND expires_at > ?
        ORDER BY created_at ASC
      `)
      .all(botId, accountId, now) as Array<Parameters<BotLedger["mapConfirmationRow"]>[0]>;
    return rows.map(r => {
      const c = this.mapConfirmationRow(r);
      return {
        confirmId: c.confirmId,
        turnId: c.turnId,
        toolCallId: c.toolCallId,
        toolName: c.toolName,
        title: c.title,
        summary: c.summary,
        argsDigest: c.argsDigest,
        argsPreview: c.argsPreview,
        ...(c.allowTurnGrant ? { allowTurnGrant: true } : {}),
        createdAt: c.createdAt,
        expiresAt: c.expiresAt,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Strictly sanitized audit log (never stores body, prompt, cookie, or key)
  // -------------------------------------------------------------------------

  appendAudit(entry: {
    at?: number;
    event: string;
    nodeId: string;
    botId?: string | null;
    accountId?: string | null;
    subject?: string | null;
    outcome: string;
  }): void {
    const at = entry.at ?? Date.now();
    const event = sanitizeAuditField(entry.event, 96) ?? "unknown";
    const nodeId = sanitizeAuditField(entry.nodeId, 96) ?? "unknown";
    const botId = sanitizeAuditField(entry.botId, 96);
    const accountId = sanitizeAuditField(entry.accountId, 96);
    const subject = sanitizeAuditField(entry.subject, 128);
    const outcome = sanitizeAuditField(entry.outcome, 128) ?? "unknown";
    this.#db
      .prepare(`
        INSERT INTO audit_log (at, event, node_id, bot_id, account_id, subject, outcome)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(at, event, nodeId, botId, accountId, subject, outcome);
  }

  listAudit(limit = 200): BotAuditEntry[] {
    const rows = this.#db
      .prepare("SELECT id, at, event, node_id, bot_id, account_id, subject, outcome FROM audit_log ORDER BY id DESC LIMIT ?")
      .all(Math.min(Math.max(1, limit), 1000)) as Array<{
      id: number;
      at: number;
      event: string;
      node_id: string;
      bot_id: string | null;
      account_id: string | null;
      subject: string | null;
      outcome: string;
    }>;
    return rows.map(r => ({
      id: r.id,
      at: r.at,
      event: r.event,
      nodeId: r.node_id,
      botId: r.bot_id,
      accountId: r.account_id,
      subject: r.subject,
      outcome: r.outcome,
    }));
  }

  /**
   * Records a strictly sanitized browser egress decision in `browser_egress_audit`
   * AND mirrors metadata to `audit_log`. NEVER stores URL paths, query parameters,
   * page bodies, form data, or cookies.
   */
  recordBrowserEgressAudit(entry: {
    at?: number;
    nodeId: string;
    botId?: string | null;
    accountId?: string | null;
    targetHost: string;
    targetPort: number;
    outcome: "allowed" | "blocked";
    reason: string;
  }): void {
    const at = entry.at ?? Date.now();
    const nodeId = sanitizeAuditField(entry.nodeId, 96) ?? "unknown";
    const botId = sanitizeAuditField(entry.botId, 96);
    const accountId = sanitizeAuditField(entry.accountId, 96);
    const rawHost = sanitizeAuditField(entry.targetHost, 253) ?? "<invalid>";
    const targetHost = rawHost.split(/[/?#\s]/, 1)[0] || "<invalid>";
    const targetPort =
      Number.isInteger(entry.targetPort) && entry.targetPort >= 0 && entry.targetPort <= 65535
        ? entry.targetPort
        : 0;
    const outcome = entry.outcome === "allowed" ? "allowed" : "blocked";
    const reason = sanitizeAuditField(entry.reason, 128) ?? outcome;

    this.#db
      .prepare(`
        INSERT INTO browser_egress_audit (at, node_id, bot_id, account_id, target_host, target_port, outcome, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(at, nodeId, botId, accountId, targetHost, targetPort, outcome, reason);

    this.appendAudit({
      at,
      event: "browser.egress",
      nodeId,
      botId,
      accountId,
      subject: `${targetHost}:${targetPort}`,
      outcome: `${outcome}:${reason}`,
    });
  }

  listBrowserEgressAudit(limit = 200): BotBrowserEgressAuditEntry[] {
    const rows = this.#db
      .prepare(`
        SELECT id, at, node_id, bot_id, account_id, target_host, target_port, outcome, reason
        FROM browser_egress_audit
        ORDER BY id DESC
        LIMIT ?
      `)
      .all(Math.min(Math.max(1, limit), 1000)) as Array<{
      id: number;
      at: number;
      node_id: string;
      bot_id: string | null;
      account_id: string | null;
      target_host: string;
      target_port: number;
      outcome: "allowed" | "blocked";
      reason: string;
    }>;
    return rows.map(r => ({
      id: r.id,
      at: r.at,
      nodeId: r.node_id,
      botId: r.bot_id,
      accountId: r.account_id,
      targetHost: r.target_host,
      targetPort: r.target_port,
      outcome: r.outcome,
      reason: r.reason,
    }));
  }

  // -------------------------------------------------------------------------
  // Purge user operational records (preserving sanitized audit trail)
  // -------------------------------------------------------------------------

  countActiveSchedulesForThread(botId: string, accountId: string, threadId: string): number {
    const row = this.#db
      .prepare(`
        SELECT COUNT(*) AS cnt FROM bot_schedules
        WHERE bot_id = ? AND account_id = ? AND thread_id = ? AND status IN ('pending', 'active')
      `)
      .get(botId, accountId, threadId) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  purgeUserRecords(botId: string, accountId: string, now = Date.now()): void {
    this.runTransaction(() => {
      this.personal.purge(botId, accountId);
      this.coord.purge(botId, accountId);
      this.privateRecords.purge(botId, accountId);
      this.dispatchConfig.purge(botId, accountId);
      this.personalOpen.purge(botId, accountId);
      this.removeUserGroupMemberships(botId, accountId, now);
      this.#db.prepare("DELETE FROM user_model_prefs WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
      this.#db.prepare("DELETE FROM bot_computer_settings WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
      this.#db.prepare("DELETE FROM bot_dsh_dispatch_settings WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
      this.#db.prepare("DELETE FROM managed_skill_choices WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
      // Account-level daily usage (account_daily_usage), L1 account_memories, and account_skills
      // are intentionally preserved across single-Bot deletions!
      this.#db.prepare("DELETE FROM turn_intents WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
      this.#db.prepare("DELETE FROM confirmations WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
      this.#db
        .prepare("UPDATE bot_schedules SET status = 'deleted', updated_at = ? WHERE bot_id = ? AND account_id = ?")
        .run(now, botId, accountId);
    });
    // Records are deleted synchronously; blob unlink failures are swept by TaskFileStore.cleanupBlobs().
    void this.#taskFiles?.purge(botId, accountId).catch(() => {});
    // Physically purge exact `(botId, accountId)` L2 memories & threads/summaries/history FTS
    this.memories.purgeBotMemories(botId, accountId);
    this.threads.purgeBotThreads(botId, accountId);
    this.spaceMemory.purgeBot(botId, accountId);
    this.spaces.purge(botId, accountId);
    this.spaceTransfers.purge(botId, accountId);
    this.spaceLabels.purge(botId, accountId);
    purgeSpaceMigrationJournal(this.#db, botId, accountId);
  }

  /**
   * Physically purges ALL account-scoped Personal Agent data (L1/L2 memories, threads/summaries/history,
   * private skills) for `accountId` when an account is deprovisioned or wiped.
   */
  purgeAccountRecords(accountId: string, now = Date.now()): void {
    this.personal.purge(null, accountId);
    this.coord.purge(null, accountId);
    this.privateRecords.purge(null, accountId);
    this.dispatchConfig.purge(null, accountId);
    this.personalOpen.purge(null, accountId);
    void this.#taskFiles?.purgeAccount(accountId).catch(() => {});
    this.memories.purgeAccountMemories(accountId);
    this.threads.purgeAccountThreads(accountId);
    this.spaceMemory.purgeAccount(accountId);
    this.spaces.purge(null, accountId);
    this.spaceTransfers.purge(null, accountId);
    this.spaceLabels.purge(null, accountId);
    purgeSpaceMigrationJournal(this.#db, null, accountId);
    this.skills.purgeAccountSkills(accountId);
    this.runTransaction(() => {
      this.#db.prepare("DELETE FROM managed_skill_choices WHERE account_id = ?").run(accountId);
      this.groups.purgeOwnedSingleAccountGroups(accountId);
      this.#db.prepare("DELETE FROM user_model_prefs WHERE account_id = ?").run(accountId);
      this.#db.prepare("DELETE FROM bot_computer_settings WHERE account_id = ?").run(accountId);
      this.#db.prepare("DELETE FROM bot_dsh_dispatch_settings WHERE account_id = ?").run(accountId);
      this.#db.prepare("DELETE FROM turn_intents WHERE account_id = ?").run(accountId);
      this.#db.prepare("DELETE FROM confirmations WHERE account_id = ?").run(accountId);
      this.#db
        .prepare("UPDATE bot_schedules SET status = 'deleted', updated_at = ? WHERE account_id = ?")
        .run(now, accountId);
    });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#db.close();
  }
}

// ---------------------------------------------------------------------------
// Mastra schedules.prepare fail-closed hook helper
// ---------------------------------------------------------------------------

export interface SchedulePrepareHookContext {
  readonly agentId: string;
  readonly schedule: {
    readonly id: string;
    readonly agentId: string;
    readonly threadId?: unknown;
    readonly resourceId?: unknown;
  };
  readonly trigger: {
    readonly kind: "cron" | "once" | "manual";
    readonly firedAt: Date;
  };
}

export interface SchedulePrepareDecisionEvent {
  readonly scheduleId: string;
  readonly agentId: string;
  readonly allowed: boolean;
  readonly reason: string;
  readonly accountId?: string;
  readonly botId?: string;
  readonly triggerKind: "cron" | "once" | "manual";
}

export function createLedgerSchedulePrepareHook(
  ledger: BotLedger,
  options: {
    nodeId?: string;
    onDecision?: (event: SchedulePrepareDecisionEvent) => void;
    isPolicyFresh?: () => boolean;
    checkScheduleAccess?: (botId: string, accountId: string) => { allowed: boolean; reason?: string };
    onUnauthorizedSchedule?: (scheduleId: string, owner?: BotScheduleOwnerRow) => void | Promise<void>;
  } = {},
) {
  return async (ctx: SchedulePrepareHookContext): Promise<{ threadId: string; resourceId: string } | null> => {
    const deny = (reason: string, owner?: BotScheduleOwnerRow): null => {
      options.onDecision?.({
        scheduleId: ctx.schedule.id,
        agentId: ctx.agentId,
        allowed: false,
        reason,
        accountId: owner?.accountId,
        botId: owner?.botId,
        triggerKind: ctx.trigger.kind,
      });
      if (options.nodeId) {
        ledger.appendAudit({
          event: "schedule.trigger",
          nodeId: options.nodeId,
          botId: owner?.botId ?? null,
          accountId: owner?.accountId ?? null,
          subject: ctx.schedule.id,
          outcome: `denied:${reason}`,
        });
      }
      if (options.onUnauthorizedSchedule) {
        void Promise.resolve(options.onUnauthorizedSchedule(ctx.schedule.id, owner)).catch(() => {});
      }
      return null;
    };

    if (options.isPolicyFresh && !options.isPolicyFresh()) {
      return deny("policy_expired");
    }

    const gate = ledger.checkScheduleTriggerAllowed(ctx.schedule.id, ctx.agentId);
    if (!gate.allowed) {
      return deny(gate.reason, gate.owner);
    }

    if (options.checkScheduleAccess) {
      const access = options.checkScheduleAccess(gate.owner.botId, gate.owner.accountId);
      if (!access.allowed) {
        return deny(access.reason ?? "policy_denied", gate.owner);
      }
    }

    if (
      (typeof ctx.schedule.threadId === "string" && ctx.schedule.threadId !== gate.owner.threadId) ||
      (typeof ctx.schedule.resourceId === "string" && ctx.schedule.resourceId !== gate.owner.resourceId)
    ) {
      return deny("schedule_scope_mismatch", gate.owner);
    }

    options.onDecision?.({
      scheduleId: ctx.schedule.id,
      agentId: ctx.agentId,
      allowed: true,
      reason: "authorized",
      accountId: gate.owner.accountId,
      botId: gate.owner.botId,
      triggerKind: ctx.trigger.kind,
    });
    if (options.nodeId) {
      ledger.appendAudit({
        event: "schedule.trigger",
        nodeId: options.nodeId,
        botId: gate.owner.botId,
        accountId: gate.owner.accountId,
        subject: ctx.schedule.id,
        outcome: "allowed",
      });
    }

    return {
      threadId: gate.owner.threadId,
      resourceId: gate.owner.resourceId,
    };
  };
}
